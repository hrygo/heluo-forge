/**
 * Human-approved, UI-exclusive, single-shot post-send recall domain service.
 *
 * Security invariants (mirroring Zy-Mail `src/services/mail-recall.js`):
 * - Only `outbound`, `spam_state === 'clean'` messages with a valid `server_mid` can be recalled.
 * - Creating a recall request never contacts the mail server; only explicit user confirmation does.
 * - Confirming submits to `transport.recallMessage` ONCE outside DB transactions (never auto-retries).
 * - Network/timeout/ambiguous errors settle conservatively as `recall_unverified` (never `failed_known`).
 * - Audit events record closed-set metadata only (zero subject, body, email addresses).
 */
import { randomUUID } from 'node:crypto';

import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';

function safeParseRecipients(raw) {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatRecipientSummary(rawToJson) {
  const list = safeParseRecipients(rawToJson);
  if (list.length === 0) return null;
  const first = list[0];
  let label = '';
  if (typeof first === 'string') {
    const raw = first.trim();
    const lt = raw.lastIndexOf('<');
    const gt = raw.lastIndexOf('>');
    if (lt > 0 && gt > lt) {
      label = raw.slice(0, lt).trim().replace(/^["']|["']$/gu, '').trim() || raw.slice(lt + 1, gt).trim();
    } else if (lt === 0 && gt > lt) {
      label = raw.slice(1, gt).trim();
    } else {
      label = raw;
    }
  } else if (first && typeof first === 'object') {
    label = String(first.name || first.email || first.address || '').trim();
  }
  if (!label) return null;
  return list.length > 1 ? `${label} 等 ${list.length} 人` : label;
}

function formatRecallRow(row) {
  if (!row) return null;
  return {
    id: row.recall_id,
    messageId: row.message_id,
    state: row.state,
    recipientsResult: safeParseRecipients(row.recipients_result_json),
    errorCode: row.error_code ?? null,
    ...(row.message_subject != null ? { subject: String(row.message_subject) } : {}),
    ...(row.message_to_json != null ? { toSummary: formatRecipientSummary(row.message_to_json) } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getLatestRecallForMessage(db, { accountId, messageId }) {
  const row = db.prepare(
    `SELECT r.*, m.subject AS message_subject, m.to_json AS message_to_json
     FROM mail_recall_request r
     LEFT JOIN mail_message m ON m.account_id = r.account_id AND m.message_id = r.message_id
     WHERE r.account_id = ? AND r.message_id = ?
     ORDER BY r.updated_at DESC, r.rowid DESC
     LIMIT 1`,
  ).get(accountId, messageId);
  return formatRecallRow(row);
}

export function listRecallRequests(db, { accountId, messageId = null, limit = 20 }) {
  const safeLimit = Math.max(1, Math.min(100, Number.isSafeInteger(Number(limit)) ? Number(limit) : 20));
  const params = [accountId];
  let where = 'r.account_id = ?';
  if (messageId) {
    where += ' AND r.message_id = ?';
    params.push(String(messageId));
  }
  const rows = db.prepare(
    `SELECT r.*, m.subject AS message_subject, m.to_json AS message_to_json
     FROM mail_recall_request r
     LEFT JOIN mail_message m ON m.account_id = r.account_id AND m.message_id = r.message_id
     WHERE ${where}
     ORDER BY r.updated_at DESC, r.rowid DESC
     LIMIT ?`,
  ).all(...params, safeLimit);
  return rows.map(formatRecallRow);
}

export function createRecallRequest(db, { accountId, messageId, clock = () => Date.now() }) {
  const targetId = typeof messageId === 'string' ? messageId.trim() : '';
  if (!targetId) throw new MailError('INVALID_INPUT', { details: { field: 'messageId' } });
  const nowIso = toIsoUtc(clock());

  return withImmediateTransaction(db, () => {
    const msg = db.prepare(
      'SELECT message_id, server_mid, direction, spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, targetId);
    if (!msg) throw new MailError('NOT_FOUND');
    if (msg.spam_state !== 'clean') {
      throw new MailError('INVALID_INPUT', { details: { reason: 'spam-blocked' } });
    }
    if (msg.direction !== 'outbound') {
      throw new MailError('INVALID_INPUT', { details: { reason: 'not-outbound' } });
    }
    const serverMid = typeof msg.server_mid === 'string' ? msg.server_mid.trim() : '';
    if (!serverMid) {
      throw new MailError('INVALID_INPUT', { details: { reason: 'missing-server-mid' } });
    }

    const existing = db.prepare(
      `SELECT * FROM mail_recall_request
       WHERE account_id = ? AND message_id = ?
         AND state IN ('pending_approval', 'recalled', 'recall_unverified')
       ORDER BY updated_at DESC, rowid DESC
       LIMIT 1`,
    ).get(accountId, targetId);
    if (existing) {
      if (existing.state === 'pending_approval') {
        return formatRecallRow(existing);
      }
      throw new MailError('STALE_REVISION', { details: { reason: existing.state } });
    }

    const recallId = `rcl_${randomUUID().slice(0, 12)}`;
    db.prepare(
      `INSERT INTO mail_recall_request (
         recall_id, account_id, message_id, server_mid, state,
         recipients_result_json, error_code, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'pending_approval', '[]', NULL, ?, ?)`,
    ).run(recallId, accountId, targetId, serverMid, nowIso, nowIso);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'mail.recall.requested',
      outcome: 'pending',
    });

    const created = db.prepare(
      'SELECT * FROM mail_recall_request WHERE account_id = ? AND recall_id = ?',
    ).get(accountId, recallId);
    return formatRecallRow(created);
  });
}

const inFlightRecallConfirmIds = new Set();

export async function confirmRecallRequest(db, { accountId, recallId, transport, clock = () => Date.now() }) {
  const id = typeof recallId === 'string' ? recallId.trim() : '';
  if (!id) throw new MailError('INVALID_INPUT', { details: { field: 'recallId' } });
  const lockKey = `${accountId}:${id}`;

  const claimed = withImmediateTransaction(db, () => {
    if (inFlightRecallConfirmIds.has(lockKey)) {
      throw new MailError('STALE_REVISION', { details: { reason: 'submitting' } });
    }
    const row = db.prepare(
      'SELECT * FROM mail_recall_request WHERE account_id = ? AND recall_id = ?',
    ).get(accountId, id);
    if (!row) throw new MailError('NOT_FOUND');
    if (row.state !== 'pending_approval') {
      throw new MailError('STALE_REVISION', { details: { reason: row.state } });
    }
    if (
      !transport?.capabilities?.available
      || !transport?.capabilities?.supportsRecall
      || typeof transport.recallMessage !== 'function'
    ) {
      throw new MailError('TRANSPORT_UNAVAILABLE');
    }
    const claimIso = toIsoUtc(clock());
    const claimUpd = db.prepare(
      "UPDATE mail_recall_request SET state = 'submitting', updated_at = ? WHERE account_id = ? AND recall_id = ? AND state = 'pending_approval'",
    ).run(claimIso, accountId, id);
    if (Number(claimUpd.changes ?? 0) !== 1) {
      throw new MailError('STALE_REVISION', { details: { reason: 'submitting' } });
    }
    inFlightRecallConfirmIds.add(lockKey);
    return { recallId: row.recall_id, serverMid: row.server_mid };
  });

  // Single-shot remote call outside transaction — NEVER auto-retries.
  let result;
  try {
    result = await transport.recallMessage({ accountId, serverMid: claimed.serverMid });
  } catch (err) {
    result = { outcome: 'unknown', errorCode: typeof err?.code === 'string' ? err.code : 'RECALL_UNVERIFIED' };
  } finally {
    inFlightRecallConfirmIds.delete(lockKey);
  }

  const nowIso = toIsoUtc(clock());
  let nextState = 'recall_unverified';
  let errorCode = 'RECALL_UNVERIFIED';
  let recipientsResult = [];
  let auditAction = 'mail.recall.unverified';
  let auditOutcome = 'unknown';

  if (result?.outcome === 'recalled') {
    nextState = 'recalled';
    errorCode = null;
    recipientsResult = Array.isArray(result.recipients)
      ? result.recipients.slice(0, 200).map((item) => ({
        emailAddress: String(item?.emailAddress ?? ''),
        status: item?.status ?? 'unknown',
      }))
      : [];
    auditAction = 'mail.recall.confirmed';
    auditOutcome = 'ok';
  } else if (result?.outcome === 'rejected_known') {
    nextState = 'failed_known';
    errorCode = typeof result.errorCode === 'string' ? result.errorCode : 'TRANSPORT_UNAVAILABLE';
    auditAction = 'mail.recall.failed';
    auditOutcome = 'failed';
  }

  return withImmediateTransaction(db, () => {
    const upd = db.prepare(
      `UPDATE mail_recall_request
       SET state = ?, recipients_result_json = ?, error_code = ?, updated_at = ?
       WHERE account_id = ? AND recall_id = ? AND state = 'submitting'`,
    ).run(nextState, JSON.stringify(recipientsResult), errorCode, nowIso, accountId, claimed.recallId);
    if (Number(upd.changes ?? 0) !== 1) {
      throw new MailError('STALE_REVISION');
    }
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: auditAction,
      outcome: auditOutcome,
      code: errorCode,
      count: recipientsResult.length,
    });
    const updated = db.prepare(
      'SELECT * FROM mail_recall_request WHERE account_id = ? AND recall_id = ?',
    ).get(accountId, claimed.recallId);
    return formatRecallRow(updated);
  });
}

export function cancelRecallRequest(db, { accountId, recallId, clock = () => Date.now() }) {
  const id = typeof recallId === 'string' ? recallId.trim() : '';
  if (!id) throw new MailError('INVALID_INPUT', { details: { field: 'recallId' } });
  const nowIso = toIsoUtc(clock());

  return withImmediateTransaction(db, () => {
    const row = db.prepare(
      'SELECT * FROM mail_recall_request WHERE account_id = ? AND recall_id = ?',
    ).get(accountId, id);
    if (!row) throw new MailError('NOT_FOUND');
    if (row.state === 'submitting') {
      throw new MailError('STALE_REVISION', { details: { reason: 'submitting' } });
    }
    if (row.state !== 'pending_approval') {
      return formatRecallRow(row);
    }
    db.prepare(
      "UPDATE mail_recall_request SET state = 'cancelled', updated_at = ? WHERE account_id = ? AND recall_id = ?",
    ).run(nowIso, accountId, id);
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'mail.recall.cancelled',
      outcome: 'ok',
    });
    const updated = db.prepare(
      `SELECT r.*, m.subject AS message_subject, m.to_json AS message_to_json
       FROM mail_recall_request r
       LEFT JOIN mail_message m ON m.account_id = r.account_id AND m.message_id = r.message_id
       WHERE r.account_id = ? AND r.recall_id = ?`,
    ).get(accountId, id);
    return formatRecallRow(updated);
  });
}

/**
 * Read-only reconciliation check for `recall_unverified` requests.
 * NEVER re-invokes `transport.recallMessage`!
 */
export async function reconcileRecallRequest(db, { accountId, recallId, transport, clock = () => Date.now() }) {
  const id = typeof recallId === 'string' ? recallId.trim() : '';
  if (!id) throw new MailError('INVALID_INPUT', { details: { field: 'recallId' } });

  const row = db.prepare(
    'SELECT * FROM mail_recall_request WHERE account_id = ? AND recall_id = ?',
  ).get(accountId, id);
  if (!row) throw new MailError('NOT_FOUND');
  if (row.state !== 'recall_unverified') {
    return { ...formatRecallRow(row), checkedAt: toIsoUtc(clock()), verified: true };
  }

  let settledOutcome = null;
  let recipientsResult = [];
  if (typeof transport?.getRecallStatus === 'function') {
    try {
      const check = await transport.getRecallStatus({ accountId, serverMid: row.server_mid });
      if (check?.outcome === 'recalled') {
        settledOutcome = 'recalled';
        recipientsResult = Array.isArray(check.recipients)
          ? check.recipients.slice(0, 200).map((item) => ({
            emailAddress: String(item?.emailAddress ?? ''),
            status: item?.status ?? 'unknown',
          }))
          : [];
      } else if (check?.outcome === 'rejected_known' || check?.outcome === 'delivered') {
        settledOutcome = 'failed_known';
      }
    } catch (err) {
      if (err?.code === 'AUTH_ACCOUNT_MISMATCH' || err?.code === 'SESSION_EXPIRED') {
        throw err;
      }
      settledOutcome = null;
    }
  }

  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    if (settledOutcome === 'recalled') {
      const upd = db.prepare(
        `UPDATE mail_recall_request
         SET state = 'recalled', recipients_result_json = ?, error_code = NULL, updated_at = ?
         WHERE account_id = ? AND recall_id = ? AND state = 'recall_unverified'`,
      ).run(JSON.stringify(recipientsResult), nowIso, accountId, id);
      if (Number(upd.changes ?? 0) !== 1) {
        const current = db.prepare('SELECT * FROM mail_recall_request WHERE account_id = ? AND recall_id = ?').get(accountId, id);
        if (!current) throw new MailError('NOT_FOUND');
        return { ...formatRecallRow(current), checkedAt: nowIso, verified: false };
      }
    } else if (settledOutcome === 'failed_known') {
      const upd = db.prepare(
        `UPDATE mail_recall_request
         SET state = 'failed_known', error_code = 'RECALL_NOT_APPLIED', updated_at = ?
         WHERE account_id = ? AND recall_id = ? AND state = 'recall_unverified'`,
      ).run(nowIso, accountId, id);
      if (Number(upd.changes ?? 0) !== 1) {
        const current = db.prepare('SELECT * FROM mail_recall_request WHERE account_id = ? AND recall_id = ?').get(accountId, id);
        if (!current) throw new MailError('NOT_FOUND');
        return { ...formatRecallRow(current), checkedAt: nowIso, verified: false };
      }
    } else {
      db.prepare(
        `UPDATE mail_recall_request
         SET updated_at = ?
         WHERE account_id = ? AND recall_id = ? AND state = 'recall_unverified'`,
      ).run(nowIso, accountId, id);
    }
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'mail.recall.reconcile_checked',
      outcome: settledOutcome ?? 'unknown',
    });
    const updated = db.prepare(
      `SELECT r.*, m.subject AS message_subject, m.to_json AS message_to_json
       FROM mail_recall_request r
       LEFT JOIN mail_message m ON m.account_id = r.account_id AND m.message_id = r.message_id
       WHERE r.account_id = ? AND r.recall_id = ?`,
    ).get(accountId, id);
    return { ...formatRecallRow(updated), checkedAt: nowIso, verified: Boolean(settledOutcome) };
  });
}

const RECALL_MANUAL_RESOLUTIONS = new Set(['mark_delivered', 'mark_recalled']);

export function resolveRecallRequest(db, {
  accountId,
  recallId,
  resolution,
  confirm = false,
  clock = () => Date.now(),
}) {
  if (confirm !== true) {
    throw new MailError('INVALID_INPUT', { details: { field: 'confirm' } });
  }
  if (!RECALL_MANUAL_RESOLUTIONS.has(resolution)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'resolution' } });
  }
  const id = typeof recallId === 'string' ? recallId.trim() : '';
  if (!id) throw new MailError('INVALID_INPUT', { details: { field: 'recallId' } });
  const nowIso = toIsoUtc(clock());

  return withImmediateTransaction(db, () => {
    const row = db.prepare(
      'SELECT * FROM mail_recall_request WHERE account_id = ? AND recall_id = ?',
    ).get(accountId, id);
    if (!row) throw new MailError('NOT_FOUND');
    if (row.state !== 'recall_unverified') {
      throw new MailError('STALE_REVISION', { details: { reason: row.state } });
    }
    const nextState = resolution === 'mark_recalled' ? 'recalled' : 'failed_known';
    const nextErr = resolution === 'mark_recalled' ? null : 'USER_MARKED_DELIVERED';
    const upd = db.prepare(
      `UPDATE mail_recall_request
       SET state = ?, error_code = ?, updated_at = ?
       WHERE account_id = ? AND recall_id = ? AND state = 'recall_unverified'`,
    ).run(nextState, nextErr, nowIso, accountId, id);
    if (Number(upd.changes ?? 0) !== 1) throw new MailError('STALE_REVISION');
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'mail.recall.manual_resolve',
      outcome: resolution,
      code: nextErr,
    });
    const updated = db.prepare(
      `SELECT r.*, m.subject AS message_subject, m.to_json AS message_to_json
       FROM mail_recall_request r
       LEFT JOIN mail_message m ON m.account_id = r.account_id AND m.message_id = r.message_id
       WHERE r.account_id = ? AND r.recall_id = ?`,
    ).get(accountId, id);
    return formatRecallRow(updated);
  });
}

/**
 * Startup recovery: any recall row stuck in `'submitting'` after a process
 * crash transitions conservatively to `'recall_unverified'` so it is NEVER
 * auto-retried.
 */
export function recoverStuckRecallRequests(db, { clock = () => Date.now() } = {}) {
  const nowIso = toIsoUtc(clock());
  try {
    const res = db.prepare(
      `UPDATE mail_recall_request
       SET state = 'recall_unverified', error_code = 'RECALL_UNVERIFIED', updated_at = ?
       WHERE state = 'submitting'`,
    ).run(nowIso);
    return Number(res.changes ?? 0);
  } catch {
    return 0;
  }
}
