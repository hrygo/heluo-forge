/**
 * Mail triage lifecycle, 15-second undo window, bounded batch operations (`<= 50`),
 * and strict `thread_id` conversation timeline (never merges by subject).
 */
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';
import { markMessageRemoteDeleted } from './message-hydration.mjs';

export const TRIAGE_UNDO_WINDOW_MS = 15_000;
export const MAX_BATCH_SIZE = 50;

const VALID_TRIAGE_STATES = new Set(['open', 'done', 'snoozed', 'archived']);
const VALID_BATCH_ACTIONS = new Set([
  'mark_read',
  'mark_unread',
  'triage_done',
  'triage_open',
  'triage_archive',
  'triage_snooze',
]);

function normalizeSnoozeUntil(raw, state) {
  if (state !== 'snoozed') return null;
  if (typeof raw !== 'string' || Number.isNaN(Date.parse(raw))) {
    throw new MailError('INVALID_INPUT', { details: { field: 'snoozeUntil' } });
  }
  return new Date(Date.parse(raw)).toISOString();
}

export function updateMessageTriage(db, { accountId, messageId, state, snoozeUntil = null, clock = () => Date.now() }) {
  if (!VALID_TRIAGE_STATES.has(state)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'state' } });
  }
  const normalizedSnooze = normalizeSnoozeUntil(snoozeUntil, state);
  const nowMs = clock();
  const nowIso = toIsoUtc(nowMs);
  const undoExpiresAt = toIsoUtc(nowMs + TRIAGE_UNDO_WINDOW_MS);

  return withImmediateTransaction(db, () => {
    const msg = db.prepare(
      'SELECT message_id, spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!msg) throw new MailError('NOT_FOUND');

    const prev = db.prepare(
      'SELECT triage_state, priority, priority_source FROM mail_triage WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    const previousState = prev?.triage_state ?? 'open';
    const priority = prev?.priority ?? 'P2';
    const prioritySource = prev?.priority_source ?? (msg.spam_state === 'spam' ? 'spam' : 'system_default');

    db.prepare(
      `INSERT INTO mail_triage (
         account_id, message_id, priority, priority_source, priority_rule_id,
         triage_state, previous_state, snooze_until, undo_expires_at, updated_at
       ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, message_id) DO UPDATE SET
         previous_state = ?,
         triage_state = ?,
         snooze_until = ?,
         undo_expires_at = ?,
         updated_at = ?`,
    ).run(
      accountId,
      messageId,
      priority,
      prioritySource,
      state,
      previousState,
      normalizedSnooze,
      undoExpiresAt,
      nowIso,
      previousState,
      state,
      normalizedSnooze,
      undoExpiresAt,
      nowIso,
    );

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: `triage.${state}`,
      outcome: 'ok',
    });

    return {
      id: messageId,
      triageState: state,
      previousState,
      snoozeUntil: normalizedSnooze,
      undoExpiresAt,
      updatedAt: nowIso,
    };
  });
}

export function undoMessageTriage(db, { accountId, messageId, clock = () => Date.now() }) {
  const nowMs = clock();
  const nowIso = toIsoUtc(nowMs);

  return withImmediateTransaction(db, () => {
    const row = db.prepare(
      'SELECT triage_state, previous_state, undo_expires_at FROM mail_triage WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row) throw new MailError('NOT_FOUND');
    if (!row.previous_state || !row.undo_expires_at || Date.parse(row.undo_expires_at) < nowMs) {
      throw new MailError('STALE_REVISION', { details: { reason: 'undo_expired' } });
    }
    db.prepare(
      `UPDATE mail_triage
       SET triage_state = ?, previous_state = NULL, snooze_until = NULL, undo_expires_at = NULL, updated_at = ?
       WHERE account_id = ? AND message_id = ?`,
    ).run(row.previous_state, nowIso, accountId, messageId);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'triage.undo',
      outcome: 'ok',
    });

    return {
      id: messageId,
      triageState: row.previous_state,
      snoozeUntil: null,
      undoExpiresAt: null,
      updatedAt: nowIso,
    };
  });
}

export async function batchOperateMessages(db, {
  accountId,
  messageIds,
  action,
  snoozeUntil = null,
  transport = null,
  onRemoteDeleted = null,
  clock = () => Date.now(),
}) {
  if (!VALID_BATCH_ACTIONS.has(action)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'action' } });
  }
  if (!Array.isArray(messageIds) || messageIds.length === 0 || messageIds.length > MAX_BATCH_SIZE) {
    throw new MailError('INVALID_INPUT', { details: { field: 'messageIds' } });
  }
  const uniqueIds = [...new Set(messageIds.map((id) => String(id ?? '').trim()).filter(Boolean))];
  if (uniqueIds.length === 0) {
    throw new MailError('INVALID_INPUT', { details: { field: 'messageIds' } });
  }
  const isTriageAction = action.startsWith('triage_');
  const targetState = isTriageAction
    ? (action === 'triage_done' ? 'done' : action === 'triage_open' ? 'open' : action === 'triage_archive' ? 'archived' : 'snoozed')
    : null;
  if (targetState === 'snoozed') normalizeSnoozeUntil(snoozeUntil, 'snoozed');
  if (
    !isTriageAction
    && (
      transport?.capabilities?.available === false
      || transport?.capabilities?.supportsReadState !== true
      || typeof transport.updateReadState !== 'function'
    )
  ) {
    throw new MailError('TRANSPORT_UNAVAILABLE');
  }

  const succeeded = [];
  const failed = [];
  const nowIso = toIsoUtc(clock());

  for (const id of uniqueIds) {
    const row = db.prepare(
      'SELECT message_id, server_mid, folder_id, is_read, spam_state, remote_deleted_at FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, id);
    if (!row) {
      failed.push({ id, code: 'NOT_FOUND' });
      continue;
    }
    if (isTriageAction) {
      try {
        updateMessageTriage(db, { accountId, messageId: id, state: targetState, snoozeUntil, clock });
        succeeded.push(id);
      } catch (err) {
        if (!(err instanceof MailError)) throw err;
        failed.push({ id, code: err.code });
      }
      continue;
    }

    const nextIsRead = action === 'mark_read';
    const knownRemoteDeleted = typeof row.remote_deleted_at === 'string' && row.remote_deleted_at !== '';
    const changed = (row.is_read === 1) !== nextIsRead;
    if (changed && row.server_mid && !knownRemoteDeleted) {
      try {
        await transport.updateReadState({
          accountId,
          folderId: row.folder_id,
          serverMid: row.server_mid,
          isRead: nextIsRead,
        });
      } catch (err) {
        if (err instanceof TypeError || err instanceof ReferenceError) throw err;
        if (err?.code === 'SESSION_EXPIRED' || err?.code === 'AUTH_ACCOUNT_MISMATCH') throw err;
        if (err?.code === 'NOT_FOUND') {
          markMessageRemoteDeleted(db, { accountId, messageId: id, nowIso });
          onRemoteDeleted?.(accountId, id);
        } else {
          failed.push({ id, code: err instanceof MailError ? err.code : (typeof err?.code === 'string' ? err.code : 'TRANSPORT_UNAVAILABLE') });
          continue;
        }
      }
    }
    withImmediateTransaction(db, () => {
      const upd = db.prepare(
        'UPDATE mail_message SET is_read = ?, updated_at = ? WHERE account_id = ? AND message_id = ? AND is_read != ?',
      ).run(nextIsRead ? 1 : 0, nowIso, accountId, id, nextIsRead ? 1 : 0);
      if (Number(upd.changes ?? 0) === 1) {
        const delta = nextIsRead ? -1 : 1;
        db.prepare(
          `UPDATE mail_folder
           SET unread_count = CASE WHEN unread_count IS NULL THEN NULL ELSE MAX(0, unread_count + ?) END,
               updated_at = ?
           WHERE account_id = ? AND folder_id = ?`,
        ).run(delta, nowIso, accountId, row.folder_id);
      }
    });
    succeeded.push(id);
  }

  withImmediateTransaction(db, () => {
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: `batch.${action}`,
      outcome: failed.length === 0 ? 'ok' : 'partial',
      count: succeeded.length,
    });
  });

  return { action, succeeded, failed };
}

/**
 * Return the strict `thread_id` timeline for one message inside the same account.
 * Never merges distinct messages by subject!
 */
export function getMessageThread(db, { accountId, messageId }) {
  const anchor = db.prepare(
    `SELECT m.message_id AS id, m.thread_id AS threadId, m.folder_id AS folderId,
            m.from_name AS fromName, m.from_addr AS fromAddr, m.subject,
            m.snippet, m.received_at AS receivedAt, m.is_read AS isRead,
            m.spam_state AS spamState, m.direction,
            COALESCE(t.priority, 'P2') AS priority,
            COALESCE(t.triage_state, 'open') AS triageState
     FROM mail_message m
     LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
     WHERE m.account_id = ? AND m.message_id = ?`,
  ).get(accountId, messageId);
  if (!anchor) throw new MailError('NOT_FOUND');

  if (!anchor.threadId) {
    return {
      threadId: null,
      items: [{
        id: anchor.id,
        folderId: anchor.folderId,
        from: { name: anchor.fromName ?? '', email: anchor.fromAddr ?? '' },
        subject: anchor.subject,
        snippet: anchor.snippet ?? '',
        receivedAt: anchor.receivedAt,
        isRead: anchor.isRead === 1,
        spamState: anchor.spamState,
        direction: anchor.direction,
        priority: anchor.priority,
        triageState: anchor.triageState,
      }],
    };
  }

  const rows = db.prepare(
    `SELECT m.message_id AS id, m.folder_id AS folderId,
            m.from_name AS fromName, m.from_addr AS fromAddr, m.subject,
            m.snippet, m.received_at AS receivedAt, m.is_read AS isRead,
            m.spam_state AS spamState, m.direction,
            COALESCE(t.priority, 'P2') AS priority,
            COALESCE(t.triage_state, 'open') AS triageState
     FROM mail_message m
     LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
     WHERE m.account_id = ? AND m.thread_id = ?
     ORDER BY m.received_at ASC, m.message_id ASC`,
  ).all(accountId, anchor.threadId);

  return {
    threadId: anchor.threadId,
    items: rows.map((r) => ({
      id: r.id,
      folderId: r.folderId,
      from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
      subject: r.subject,
      snippet: r.snippet ?? '',
      receivedAt: r.receivedAt,
      isRead: r.isRead === 1,
      spamState: r.spamState,
      direction: r.direction,
      priority: r.priority,
      triageState: r.triageState,
    })),
  };
}
