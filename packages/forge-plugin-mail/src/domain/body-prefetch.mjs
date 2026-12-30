/**
 * Low-priority non-blocking background progressive message body hydrator.
 *
 * Security & architecture invariants:
 * - Never blocks install, startup, `POST /sync`, or interactive reading (`AGENTS.md §4` P12).
 * - Runs strictly sequentially (`maxConcurrency = 1`) for `spam_state = 'clean'` rows only.
 * - Re-checks `isIamActive(accountId)`, transport availability, and epoch before each message.
 * - Persists `NOT_FOUND` (cloud-deleted) status in SQLite (`mail_message.remote_deleted_at`)
 *   via `message-hydration.mjs` so deleted mail is skipped across restarts and waves without
 *   scanning bounded in-memory Sets.
 * - Stops the current wave immediately on `SESSION_EXPIRED`, `AUTH_ACCOUNT_MISMATCH`,
 *   `TRANSPORT_UNAVAILABLE`, or `RATE_LIMITED`, propagating auth failures to `authController`.
 * - Hands off newly discovered attachments on clean mail to `attachmentStore.scheduleRegisterMessageAttachments`
 *   even when the email body is empty (`''`).
 */
import {
  hasHydratedBody,
  hydrateMessageBodyIfNeeded,
  isMessageRemoteDeleted,
  markMessageRemoteDeleted,
} from './message-hydration.mjs';
import { toIsoUtc } from '../store/sqlite.mjs';

const DEFAULT_MAX_PER_SYNC = 20;
const DEFAULT_MAX_QUEUE_SIZE = 100;
const DEFAULT_START_DELAY_MS = 1000;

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
  isConnected = null,
  attachmentStore = null,
  getConnectionSeq = null,
  onSessionExpired = null,
  onAccountMismatch = null,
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
  const pendingQueue = []; // Array<{ accountId: string, messageId: string, runEpoch: number }>
  const queuedKeys = new Set(); // `${accountId}\0${messageId}`

  function emitEvent(event) {
    if (typeof onEvent !== 'function') return;
    try {
      onEvent(event);
    } catch {
      // Telemetry observers must never break prefetch control flow.
    }
  }

  function dropQueuedMessage(accountId, messageId) {
    if (!accountId || !messageId) return;
    const key = `${accountId}\0${messageId}`;
    if (!queuedKeys.delete(key)) return;
    for (let i = pendingQueue.length - 1; i >= 0; i -= 1) {
      if (pendingQueue[i].accountId === accountId && pendingQueue[i].messageId === messageId) {
        pendingQueue.splice(i, 1);
      }
    }
    if (pendingQueue.length === 0 && !running) {
      clearScheduledTimer();
      settleIdleIfDone();
    }
  }

  function markRemoteDeleted(accountId, messageId) {
    if (disposed || typeof accountId !== 'string' || !accountId || typeof messageId !== 'string' || !messageId) return;
    dropQueuedMessage(accountId, messageId);
    try {
      markMessageRemoteDeleted(db, { accountId, messageId, nowIso: toIsoUtc(clock()) });
    } catch (err) {
      if (isProgrammingError(err)) throw err;
    }
  }

  function isRemoteDeleted(accountId, messageId) {
    if (disposed || typeof accountId !== 'string' || !accountId || typeof messageId !== 'string' || !messageId) return false;
    try {
      return isMessageRemoteDeleted(db, { accountId, messageId });
    } catch (err) {
      if (isProgrammingError(err)) throw err;
      return false;
    }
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
    if (!isIamActive(accountId)) return false;
    if (typeof isConnected === 'function' && !isConnected(accountId)) return false;
    return true;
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

  function abortAll() {
    globalEpoch += 1;
    pendingQueue.length = 0;
    queuedKeys.clear();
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
    const candidates = [];
    const seenCandidates = new Set();

    const tryPushCandidate = (msgId) => {
      if (typeof msgId !== 'string' || msgId === '') return;
      if (seenCandidates.has(msgId)) return;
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
             AND remote_deleted_at IS NULL
             AND server_mid != ''`,
        );
      } catch (err) {
        if (isProgrammingError(err)) throw err;
        return 0;
      }
      for (const id of messageIds) {
        if (candidates.length >= limit) break;
        if (typeof id !== 'string' || id === '') continue;
        if (seenCandidates.has(id)) continue;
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
      const scanLimit = Math.min(maxQueueSize * 2, limit + pendingQueue.length);
      try {
        const rows = db.prepare(
          `SELECT message_id
           FROM mail_message
           WHERE account_id = ?
             AND spam_state = 'clean'
             AND body_html_sanitized IS NULL
             AND body_text IS NULL
             AND remote_deleted_at IS NULL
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
      pendingQueue.push({ accountId, messageId: msgId, runEpoch: globalEpoch });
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

        if (task.runEpoch !== globalEpoch) {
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

        if (!row || row.spam_state !== 'clean' || !row.server_mid || row.remote_deleted_at !== null || hasHydratedBody(row)) {
          continue;
        }

        const connectionSeq = typeof getConnectionSeq === 'function' ? getConnectionSeq() : null;
        try {
          const canStillCommit = () => (
            !disposed
            && task.runEpoch === globalEpoch
            && isAdmitted(task.accountId)
          );
          const { row: updated, remoteDeleted, aborted } = await hydrateMessageBodyIfNeeded({
            db,
            accountId: task.accountId,
            row,
            transport,
            webmailOrigin: resolveWebmailOrigin(),
            errorPolicy: 'rethrow-all',
            shouldCommit: canStillCommit,
            onRemoteDeleted: (acct, mid) => dropQueuedMessage(acct, mid),
            clock,
          });
          if (aborted || !canStillCommit() || remoteDeleted) {
            continue;
          }
          if (updated && updated.spam_state === 'clean') {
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
          if (disposed || task.runEpoch !== globalEpoch) {
            continue;
          }
          const code = typeof err?.code === 'string' ? err.code : 'UNKNOWN';
          if (code === 'AUTH_ACCOUNT_MISMATCH') {
            dropAccountTasks(task.accountId);
            emitEvent({ type: 'body.prefetch.stopped', reason: code });
            onAccountMismatch?.();
            continue;
          }
          if (code === 'SESSION_EXPIRED') {
            dropAccountTasks(task.accountId);
            emitEvent({ type: 'body.prefetch.stopped', reason: code });
            if (err?.staleSession !== true) {
              onSessionExpired?.(
                Number.isInteger(connectionSeq) ? { expectedConnectionSeq: connectionSeq } : undefined,
              );
            }
            continue;
          }
          if (code === 'TRANSPORT_UNAVAILABLE' || code === 'RATE_LIMITED') {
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
    abortAll,
    dispose,
    waitForIdle,
  };
}
