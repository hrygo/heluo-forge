/**
 * Shared single-source message body hydration helper reused by:
 *   - `GET /messages/:id`
 *   - `POST /messages/:id/handoff-draft`
 *   - `forge_mail_read_context`
 *   - `body-prefetch.mjs`
 *
 * Guarantees:
 * - Single-flight upstream `readMessage` deduplication per `(db, accountId, messageId)`.
 * - Atomic `withImmediateTransaction` commit re-reading latest `mail_message` row & `spam_state`
 *   so concurrent spam downgrades never leak rich HTML or plaintext into FTS.
 * - Persists empty string `''` when `readMessage` succeeds with an empty body so unhydrated
 *   (`NULL / NULL`) rows are cleanly distinguished from hydrated empty-body emails.
 * - Persists `remote_deleted_at` on `NOT_FOUND` so cloud-deleted status survives restarts
 *   and protects orphan local-only attachments from LRU eviction.
 */
import { extractPlainTextFromHtml, needsSanitizedHtmlUpgrade, sanitizeEmailHtml } from './html-sanitizer.mjs';
import { syncMessageFtsRow } from './search.mjs';
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { createAbortError, isAbortError, throwIfAborted } from '../tool-schema-validator.mjs';

const VALID_ATTACHMENT_KINDS = new Set(['attachment', 'inline', 'trs']);
const inFlightReadsByDb = new WeakMap();

function isProgrammingError(error) {
  return error instanceof TypeError || error instanceof ReferenceError;
}

function safeJsonArrayLocal(raw) {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeJsonObjectLocal(raw) {
  if (typeof raw !== 'string' || raw === '') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function sanitizeAttachmentListLocal(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const kind = VALID_ATTACHMENT_KINDS.has(item.kind) ? item.kind : (item.isInline ? 'inline' : 'attachment');
    const contentId = typeof item.contentId === 'string' && item.contentId.trim() !== ''
      ? item.contentId.trim().replace(/^<|>$/gu, '').slice(0, 256)
      : '';
    out.push({
      id: typeof item.id === 'string' && item.id !== '' ? item.id.slice(0, 256) : `att_${out.length}`,
      fileName: typeof item.fileName === 'string' && item.fileName !== '' ? item.fileName.slice(0, 256) : '未命名附件',
      mimeType: typeof item.mimeType === 'string' && item.mimeType !== '' ? item.mimeType.slice(0, 128) : 'application/octet-stream',
      byteSize: Math.max(0, Number(item.byteSize ?? 0) || 0),
      isInline: kind === 'inline' || item.isInline === true,
      kind,
      ...(contentId ? { contentId } : {}),
    });
  }
  return out;
}

/**
 * Returns true once a message body has been hydrated (including confirmed empty bodies
 * persisted as `''` to distinguish them from unhydrated `NULL / NULL` rows).
 */
export function hasHydratedBody(row) {
  if (!row || typeof row !== 'object') return false;
  return row.body_html_sanitized !== null || row.body_text !== null;
}

/**
 * Persist cloud-deleted marker (`remote_deleted_at`) for one message.
 */
export function markMessageRemoteDeleted(db, { accountId, messageId, nowIso = toIsoUtc() }) {
  if (!db || typeof accountId !== 'string' || !accountId || typeof messageId !== 'string' || !messageId) return false;
  const res = db.prepare(
    `UPDATE mail_message
     SET remote_deleted_at = COALESCE(remote_deleted_at, ?)
     WHERE account_id = ? AND message_id = ?`,
  ).run(nowIso, accountId, messageId);
  return Number(res.changes ?? 0) > 0;
}

/**
 * Read persisted cloud-deleted marker (`remote_deleted_at`) for one message.
 */
export function isMessageRemoteDeleted(db, { accountId, messageId }) {
  if (!db || typeof accountId !== 'string' || !accountId || typeof messageId !== 'string' || !messageId) return false;
  const row = db.prepare(
    'SELECT remote_deleted_at FROM mail_message WHERE account_id = ? AND message_id = ?',
  ).get(accountId, messageId);
  return Boolean(row && typeof row.remote_deleted_at === 'string' && row.remote_deleted_at !== '');
}

function waitWithCallerSignal(entry, signal) {
  if (!signal) return entry.promise;
  if (signal.aborted) return Promise.reject(createAbortError(signal.reason));
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (entry.waiters === 0) {
        entry.cleanup();
        entry.controller.abort(signal.reason);
      }
      reject(createAbortError(signal.reason));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        entry.waiters = Math.max(0, entry.waiters - 1);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        entry.waiters = Math.max(0, entry.waiters - 1);
        reject(err);
      },
    );
  });
}

function readMessageSingleFlight({ db, accountId, messageId, serverMid, transport, signal = null }) {
  throwIfAborted(signal);
  let map = inFlightReadsByDb.get(db);
  if (!map) {
    map = new Map();
    inFlightReadsByDb.set(db, map);
  }
  const key = `${accountId}\0${messageId}`;
  let entry = map.get(key);
  if (!entry || entry.transport !== transport || entry.serverMid !== serverMid) {
    const controller = new AbortController();
    const cleanup = () => {
      if (map.get(key) === nextEntry) {
        map.delete(key);
      }
    };
    const promise = Promise.resolve()
      .then(() => transport.readMessage({ accountId, serverMid, signal: controller.signal }))
      .finally(cleanup);
    const nextEntry = { transport, serverMid, controller, promise, waiters: 0, cleanup };
    map.set(key, nextEntry);
    entry = nextEntry;
  }
  entry.waiters += 1;
  return waitWithCallerSignal(entry, signal);
}

export async function hydrateMessageBodyIfNeeded({
  db,
  accountId,
  row,
  transport,
  webmailOrigin = '',
  forceAddressCheck = false,
  forceRichUpgrade = false,
  onRemoteDeleted = null,
  errorPolicy = 'swallow',
  shouldCommit = null,
  signal = null,
  clock = () => Date.now(),
}) {
  if (!row || typeof row !== 'object') {
    return {
      row: null,
      bodyHydrated: false,
      snippetOnly: true,
      remoteDeleted: false,
      bodyUnavailableReason: null,
    };
  }
  const needsBody = row.body_html_sanitized === null && row.body_text === null;
  if (typeof row.remote_deleted_at === 'string' && row.remote_deleted_at !== '') {
    const hydrated = hasHydratedBody(row);
    return {
      row,
      bodyHydrated: hydrated,
      snippetOnly: !hydrated,
      remoteDeleted: true,
      bodyUnavailableReason: needsBody ? 'remote_deleted' : null,
    };
  }

  const existingAttachments = safeJsonArrayLocal(row.attachments_json);
  const needsRichUpgrade = forceRichUpgrade && row.spam_state === 'clean' && needsSanitizedHtmlUpgrade(row.body_html_sanitized);
  const needsAttachments = Number(row.has_attachment ?? 0) === 1 && existingAttachments.length === 0;
  const shouldFetch = (needsBody || needsRichUpgrade || forceAddressCheck || needsAttachments)
    && Boolean(row.server_mid)
    && Boolean(transport?.capabilities?.available)
    && typeof transport?.readMessage === 'function';

  if (!shouldFetch) {
    const hydrated = hasHydratedBody(row);
    return {
      row,
      bodyHydrated: hydrated,
      snippetOnly: !hydrated,
      remoteDeleted: false,
      bodyUnavailableReason: null,
    };
  }

  let detail = null;
  try {
    throwIfAborted(signal);
    detail = await readMessageSingleFlight({
      db,
      accountId,
      messageId: row.message_id,
      serverMid: row.server_mid,
      transport,
      signal,
    });
    throwIfAborted(signal);
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) {
      throw createAbortError(signal?.reason ?? err);
    }
    if (isProgrammingError(err) || err?.code === 'AUTH_ACCOUNT_MISMATCH' || err?.code === 'SESSION_EXPIRED') {
      throw err;
    }
    if (err?.code === 'NOT_FOUND') {
      const canMark = typeof shouldCommit !== 'function' || shouldCommit();
      let updatedRow = row;
      if (canMark) {
        const deletedAt = toIsoUtc(clock());
        markMessageRemoteDeleted(db, { accountId, messageId: row.message_id, nowIso: deletedAt });
        onRemoteDeleted?.(accountId, row.message_id);
        updatedRow = { ...row, remote_deleted_at: row.remote_deleted_at || deletedAt };
      }
      const hydrated = hasHydratedBody(updatedRow);
      return {
        row: updatedRow,
        bodyHydrated: hydrated,
        snippetOnly: !hydrated,
        remoteDeleted: true,
        bodyUnavailableReason: needsBody ? 'remote_deleted' : null,
      };
    }
    if (
      errorPolicy === 'rethrow-all'
      || (errorPolicy === 'interactive' && (needsBody || err?.code !== 'TRANSPORT_UNAVAILABLE'))
    ) {
      throw err;
    }
    const hydrated = hasHydratedBody(row);
    return {
      row,
      bodyHydrated: hydrated,
      snippetOnly: !hydrated,
      remoteDeleted: false,
      bodyUnavailableReason: null,
    };
  }

  if (!detail || typeof detail !== 'object') {
    const hydrated = hasHydratedBody(row);
    return {
      row,
      bodyHydrated: hydrated,
      snippetOnly: !hydrated,
      remoteDeleted: false,
      bodyUnavailableReason: null,
    };
  }

  // Re-verify caller admission / epoch / DB lifecycle BEFORE committing to SQLite
  // so aborted or torn-down background tasks never persist stale data or hit closed DBs.
  if (typeof shouldCommit === 'function' && !shouldCommit()) {
    const hydrated = hasHydratedBody(row);
    return {
      row,
      bodyHydrated: hydrated,
      snippetOnly: !hydrated,
      remoteDeleted: false,
      bodyUnavailableReason: null,
      aborted: true,
    };
  }

  return withImmediateTransaction(db, () => {
    const latest = db.prepare(
      'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, row.message_id);
    if (!latest) {
      return {
        row: null,
        bodyHydrated: false,
        snippetOnly: true,
        remoteDeleted: false,
        bodyUnavailableReason: null,
        aborted: true,
      };
    }

    const latestTo = safeJsonArrayLocal(latest.to_json);
    const latestCc = safeJsonArrayLocal(latest.cc_json);
    const latestHeaders = safeJsonObjectLocal(latest.raw_headers_whitelist_json);
    const latestAttachments = safeJsonArrayLocal(latest.attachments_json);
    const nextAttachments = Array.isArray(detail.attachments)
      ? sanitizeAttachmentListLocal(detail.attachments)
      : latestAttachments;
    const rawHtml = typeof detail.bodyHtml === 'string' && detail.bodyHtml !== '' ? detail.bodyHtml : null;
    const sanitizedHtml = rawHtml
      ? sanitizeEmailHtml(rawHtml, {
        mode: latest.spam_state === 'clean' ? 'rich' : 'strict',
        spamLocked: latest.spam_state === 'spam',
        attachments: nextAttachments,
        webmailOrigin,
      })
      : latest.body_html_sanitized;
    let bodyText = typeof detail.bodyText === 'string' && detail.bodyText !== '' ? detail.bodyText : null;
    if (bodyText === null && rawHtml !== null) {
      bodyText = extractPlainTextFromHtml(rawHtml);
    }
    if (bodyText === null) bodyText = latest.body_text;
    // Distinguish confirmed empty-body emails (e.g. subject/attachment-only) from
    // unhydrated rows (`NULL / NULL`) so background prefetch converges cleanly.
    if (sanitizedHtml === null && bodyText === null) {
      bodyText = '';
    }

    const nextTo = Array.isArray(detail.to) && detail.to.length > 0 ? detail.to : latestTo;
    const nextCc = Array.isArray(detail.cc) && detail.cc.length > 0 ? detail.cc : latestCc;
    const nextHeaders = detail.headersWhitelist && typeof detail.headersWhitelist === 'object'
      && Object.keys(detail.headersWhitelist).length > 0
      ? detail.headersWhitelist
      : latestHeaders;
    const nextHasAttachment = (detail.hasAttachment || nextAttachments.length > 0 || Number(latest.has_attachment ?? 0) === 1) ? 1 : 0;
    const nextFromName = latest.from_name || (typeof detail.fromName === 'string' && detail.fromName !== '' ? detail.fromName : null);
    const nextFromAddr = latest.from_addr || (typeof detail.fromAddr === 'string' && detail.fromAddr !== '' ? detail.fromAddr.trim().toLowerCase() : null);
    const nextSentAt = latest.sent_at || (typeof detail.sentAt === 'string' && detail.sentAt !== '' ? detail.sentAt : null);

    const bodyChanged = sanitizedHtml !== latest.body_html_sanitized || bodyText !== latest.body_text;
    const toChanged = JSON.stringify(nextTo) !== JSON.stringify(latestTo);
    const ccChanged = JSON.stringify(nextCc) !== JSON.stringify(latestCc);
    const headersChanged = JSON.stringify(nextHeaders) !== JSON.stringify(latestHeaders);
    const attachmentsChanged = JSON.stringify(nextAttachments) !== JSON.stringify(latestAttachments)
      || nextHasAttachment !== Number(latest.has_attachment ?? 0);
    const remoteDeletedCleared = latest.remote_deleted_at !== null;

    let updated = latest;
    if (bodyChanged || toChanged || ccChanged || headersChanged || attachmentsChanged || remoteDeletedCleared) {
      const nowIso = toIsoUtc(clock());
      db.prepare(
        `UPDATE mail_message
         SET from_name = ?, from_addr = ?, to_json = ?, cc_json = ?, sent_at = ?,
             body_text = ?, body_html_sanitized = ?, raw_headers_whitelist_json = ?,
             has_attachment = ?, attachments_json = ?, remote_deleted_at = NULL, updated_at = ?
         WHERE account_id = ? AND message_id = ?`,
      ).run(
        nextFromName,
        nextFromAddr,
        JSON.stringify(nextTo),
        JSON.stringify(nextCc),
        nextSentAt,
        bodyText,
        sanitizedHtml,
        JSON.stringify(nextHeaders),
        nextHasAttachment,
        JSON.stringify(nextAttachments),
        nowIso,
        accountId,
        latest.message_id,
      );
      updated = {
        ...latest,
        from_name: nextFromName,
        from_addr: nextFromAddr,
        to_json: JSON.stringify(nextTo),
        cc_json: JSON.stringify(nextCc),
        sent_at: nextSentAt,
        body_text: bodyText,
        body_html_sanitized: sanitizedHtml,
        raw_headers_whitelist_json: JSON.stringify(nextHeaders),
        has_attachment: nextHasAttachment,
        attachments_json: JSON.stringify(nextAttachments),
        remote_deleted_at: null,
        updated_at: nowIso,
      };
      syncMessageFtsRow(db, updated);
    }

    const hydrated = hasHydratedBody(updated);
    return {
      row: updated,
      bodyHydrated: hydrated,
      snippetOnly: !hydrated,
      remoteDeleted: false,
      bodyUnavailableReason: null,
    };
  });
}
