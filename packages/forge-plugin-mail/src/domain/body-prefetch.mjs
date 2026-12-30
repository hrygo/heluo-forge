/**
 * Low-priority non-blocking background progressive message body hydrator.
 *
 * Security & architecture invariants:
 * - Never blocks install, startup, `POST /sync`, or interactive reading (`AGENTS.md §4` P12).
 * - Runs strictly sequentially (`maxConcurrency = 1`) for `spam_state = 'clean'` rows only.
 * - Re-checks `isIamActive(accountId)`, transport availability, and epoch before each message.
 * - Records `NOT_FOUND` (cloud-deleted) message IDs per account in memory so background waves
 *   never loop against deleted cloud mail.
 * - Stops the current wave immediately on `SESSION_EXPIRED`, `AUTH_ACCOUNT_MISMATCH`,
 *   `TRANSPORT_UNAVAILABLE`, or `RATE_LIMITED`.
 * - Hands off newly discovered attachments on clean mail to `attachmentStore.scheduleRegisterMessageAttachments`.
 */
import { hasHydratedBody, hydrateMessageBodyIfNeeded } from './message-hydration.mjs';

const DEFAULT_MAX_PER_SYNC = 20;
const DEFAULT_MAX_QUEUE_SIZE = 100;
const DEFAULT_START_DELAY_MS = 1000;
const MAX_REMOTE_DELETED_PER_ACCOUNT = 2000;
const MAX_FALLBACK_SCAN_LIMIT = 500;

function isProgrammingError(error) {
  return error instanceof TypeError || error instanceof ReferenceError;
}

function safeJsonArray(raw) {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function createBodyPrefetcher({
  db,
  getTransport,
  getMailConfig = null,
  isIamActive,
  attachmentStore = null,
  onEvent = null,
  maxPerSync = DEFAULT_MAX_PER_SYNC,
  maxQueueSize = DEFAULT_MAX_QUEUE_SIZE,
  startDelayMs = DEFAULT_START_DELAY_MS,
  clock = () => Date.now(),
}) {
  let disposed = false;
  let running = false;
  let timer = null;
  let globalEpoch = 0;
  let idleWaiters = [];
  const accountEpochs = new Map();
  const pendingQueue = []; // Array<{ accountId: string, messageId: string, epoch: number }>
  const queuedKeys = new Set(); // `${accountId}\0${messageId}`
  const remoteDeletedByAccount = new Map(); // accountId -> Set<messageId>

  function emitEvent(event) {
    if (typeof onEvent !== 'function') return;
    try {
      onEvent(event);
    } catch {
      // Telemetry observers must never break prefetch control flow.
    }
  }

  function getAccountEpoch(accountId) {
    return accountEpochs.get(accountId) ?? 0;
  }

  function getRemoteDeletedSet(accountId) {
    let set = remoteDeletedByAccount.get(accountId);
    if (!set) {
      set = new Set();
      remoteDeletedByAccount.set(accountId, set);
    }
    return set;
  }

  function markRemoteDeleted(accountId, messageId) {
    if (disposed || typeof accountId !== 'string' || !accountId || typeof messageId !== 'string' || !messageId) return;
    const set = getRemoteDeletedSet(accountId);
    if (set.has(messageId)) return;
    if (set.size >= MAX_REMOTE_DELETED_PER_ACCOUNT) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    set.add(messageId);
  }

  function isRemoteDeleted(accountId, messageId) {
    if (typeof accountId !== 'string' || !accountId || typeof messageId !== 'string' || !messageId) return false;
    return remoteDeletedByAccount.get(accountId)?.has(messageId) === true;
  }

  function resolveWebmailOrigin() {
    try {
      const rawUrl = getMailConfig?.()?.webmailUrl;
      return rawUrl ? new URL(rawUrl).origin : '';
    } catch {
      return '';
    }
  }

  function isAdmitted(accountId) {
    if (disposed || typeof accountId !== 'string' || accountId === '') return false;
    if (typeof isIamActive !== 'function') return false;
    return Boolean(isIamActive(accountId));
  }

  function settleIdleIfDone() {
    if (running || timer !== null || pendingQueue.length > 0) return;
    const waiters = idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  function clearScheduledTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function schedulePump() {
    if (disposed || running || timer !== null || pendingQueue.length === 0) return;
    const delay = Number.isFinite(startDelayMs) && startDelayMs > 0 ? Math.trunc(startDelayMs) : 0;
    timer = setTimeout(() => {
      timer = null;
      void runLoop();
    }, delay);
    timer.unref?.();
  }

  function dropAccountTasks(accountId) {
    for (let i = pendingQueue.length - 1; i >= 0; i -= 1) {
      if (pendingQueue[i].accountId !== accountId) continue;
      queuedKeys.delete(`${pendingQueue[i].accountId}\0${pendingQueue[i].messageId}`);
      pendingQueue.splice(i, 1);
    }
  }

  function abortAccount(accountId) {
    if (!accountId) return;
    accountEpochs.set(accountId, getAccountEpoch(accountId) + 1);
    dropAccountTasks(accountId);
    remoteDeletedByAccount.delete(accountId);
    settleIdleIfDone();
  }

  function abortAll() {
    globalEpoch += 1;
    pendingQueue.length = 0;
    queuedKeys.clear();
    remoteDeletedByAccount.clear();
    clearScheduledTimer();
    settleIdleIfDone();
  }

  function dispose() {
    disposed = true;
    abortAll();
  }

  function scheduleAfterSync({ accountId, messageIds = [] } = {}) {
    if (disposed || !isAdmitted(accountId)) return 0;
    const transport = getTransport?.();
    if (!transport?.capabilities?.available || typeof transport.readMessage !== 'function') {
      return 0;
    }

    const limit = Math.max(1, Math.min(maxQueueSize, Math.trunc(Number(maxPerSync) || DEFAULT_MAX_PER_SYNC)));
    const deletedSet = getRemoteDeletedSet(accountId);
    const epoch = getAccountEpoch(accountId);
    const candidates = [];
    const seenCandidates = new Set();

    const tryPushCandidate = (msgId) => {
      if (typeof msgId !== 'string' || msgId === '') return;
      if (seenCandidates.has(msgId) || deletedSet.has(msgId)) return;
      const key = `${accountId}\0${msgId}`;
      if (queuedKeys.has(key)) return;
      seenCandidates.add(msgId);
      candidates.push(msgId);
    };

    if (Array.isArray(messageIds) && messageIds.length > 0) {
      let checkUnhydratedStmt = null;
      try {
        checkUnhydratedStmt = db.prepare(
          `SELECT 1 FROM mail_message
           WHERE account_id = ? AND message_id = ?
             AND spam_state = 'clean'
             AND body_html_sanitized IS NULL
             AND body_text IS NULL
             AND server_mid IS NOT NULL
             AND server_mid != ''`,
        );
      } catch (err) {
        if (isProgrammingError(err)) throw err;
        return 0;
      }
      for (const id of messageIds) {
        if (candidates.length >= limit) break;
        if (typeof id !== 'string' || id === '') continue;
        if (seenCandidates.has(id) || deletedSet.has(id)) continue;
        if (queuedKeys.has(`${accountId}\0${id}`)) continue;
        try {
          if (!checkUnhydratedStmt.get(accountId, id)) continue;
        } catch (err) {
          if (isProgrammingError(err)) throw err;
          return 0;
        }
        tryPushCandidate(id);
      }
    }

    if (candidates.length < limit) {
      const scanLimit = Math.min(
        MAX_FALLBACK_SCAN_LIMIT,
        Math.max(limit * 2, limit + deletedSet.size + pendingQueue.length),
      );
      try {
        const rows = db.prepare(
          `SELECT message_id
           FROM mail_message
           WHERE account_id = ?
             AND spam_state = 'clean'
             AND body_html_sanitized IS NULL
             AND body_text IS NULL
             AND server_mid IS NOT NULL
             AND server_mid != ''
           ORDER BY received_at DESC, message_id ASC
           LIMIT ?`,
        ).all(accountId, scanLimit);
        for (const r of rows) {
          if (candidates.length >= limit) break;
          tryPushCandidate(r.message_id);
        }
      } catch (err) {
        if (isProgrammingError(err)) throw err;
        return 0;
      }
    }

    let enqueued = 0;
    for (const msgId of candidates) {
      if (pendingQueue.length >= maxQueueSize) break;
      const key = `${accountId}\0${msgId}`;
      if (queuedKeys.has(key)) continue;
      queuedKeys.add(key);
      pendingQueue.push({ accountId, messageId: msgId, epoch, runEpoch: globalEpoch });
      enqueued += 1;
    }

    if (enqueued > 0) schedulePump();
    return enqueued;
  }

  async function runLoop() {
    if (running || disposed) {
      settleIdleIfDone();
      return;
    }
    running = true;
    try {
      while (!disposed && pendingQueue.length > 0) {
        const task = pendingQueue.shift();
        if (!task) continue;
        queuedKeys.delete(`${task.accountId}\0${task.messageId}`);

        if (task.runEpoch !== globalEpoch || task.epoch !== getAccountEpoch(task.accountId)) {
          continue;
        }
        if (!isAdmitted(task.accountId)) {
          dropAccountTasks(task.accountId);
          emitEvent({ type: 'body.prefetch.stopped', reason: 'iam-inactive' });
          continue;
        }
        const transport = getTransport?.();
        if (!transport?.capabilities?.available || typeof transport.readMessage !== 'function') {
          dropAccountTasks(task.accountId);
          emitEvent({ type: 'body.prefetch.stopped', reason: 'transport-unavailable' });
          continue;
        }

        let row = null;
        try {
          row = db.prepare(
            'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
          ).get(task.accountId, task.messageId);
        } catch (err) {
          if (isProgrammingError(err)) throw err;
          dropAccountTasks(task.accountId);
          emitEvent({ type: 'body.prefetch.stopped', reason: 'db-unavailable' });
          continue;
        }

        if (!row || row.spam_state !== 'clean' || !row.server_mid || hasHydratedBody(row)) {
          continue;
        }

        try {
          const canStillCommit = () => (
            !disposed
            && task.runEpoch === globalEpoch
            && task.epoch === getAccountEpoch(task.accountId)
            && isAdmitted(task.accountId)
          );
          const { row: updated, bodyHydrated, aborted } = await hydrateMessageBodyIfNeeded({
            db,
            accountId: task.accountId,
            row,
            transport,
            webmailOrigin: resolveWebmailOrigin(),
            rethrowErrors: true,
            shouldCommit: canStillCommit,
            clock,
          });
          if (aborted || !canStillCommit()) {
            continue;
          }
          if (bodyHydrated && updated && updated.spam_state === 'clean') {
            const attachments = safeJsonArray(updated.attachments_json);
            if (attachments.length > 0) {
              attachmentStore?.scheduleRegisterMessageAttachments?.({
                accountId: task.accountId,
                messageId: updated.message_id,
                spamState: updated.spam_state,
                attachments,
              });
            }
          }
        } catch (err) {
          if (isProgrammingError(err)) {
            if (!disposed) {
              emitEvent({
                type: 'body.prefetch.error',
                classification: 'programming_error',
                errorName: err.name,
              });
            }
            if (typeof onEvent !== 'function') throw err;
            dropAccountTasks(task.accountId);
            continue;
          }
          if (disposed || task.runEpoch !== globalEpoch || task.epoch !== getAccountEpoch(task.accountId)) {
            continue;
          }
          const code = typeof err?.code === 'string' ? err.code : 'UNKNOWN';
          if (code === 'NOT_FOUND') {
            markRemoteDeleted(task.accountId, task.messageId);
            continue;
          }
          if (
            code === 'SESSION_EXPIRED'
            || code === 'AUTH_ACCOUNT_MISMATCH'
            || code === 'TRANSPORT_UNAVAILABLE'
            || code === 'RATE_LIMITED'
          ) {
            dropAccountTasks(task.accountId);
            emitEvent({ type: 'body.prefetch.stopped', reason: code });
            continue;
          }
          dropAccountTasks(task.accountId);
          emitEvent({ type: 'body.prefetch.stopped', reason: 'error', errorCode: code });
        }
      }
    } finally {
      running = false;
      if (!disposed && pendingQueue.length > 0) {
        schedulePump();
      } else {
        settleIdleIfDone();
      }
    }
  }

  function waitForIdle() {
    if (!running && timer === null && pendingQueue.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      idleWaiters.push(resolve);
    });
  }

  return {
    scheduleAfterSync,
    markRemoteDeleted,
    isRemoteDeleted,
    abortAccount,
    abortAll,
    dispose,
    waitForIdle,
    isRunning: () => running,
    pendingCount: () => pendingQueue.length,
  };
}
