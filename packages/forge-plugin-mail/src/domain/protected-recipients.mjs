/**
 * Protected recipient policy authority (`mail_protected_policy`).
 * No TTL, no automatic expiry. Corrupted or missing policy fails closed on send
 * and can only be restored via explicit IAM-protected `reset`.
 */
import { normalizeEmailAddress } from '../config.mjs';
import { MailError } from '../transport/error-map.mjs';
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { appendAuditEvent } from './audit.mjs';

export function getProtectedPolicy(db, accountId) {
  const row = db.prepare(
    'SELECT status, version, recipients_json, updated_at FROM mail_protected_policy WHERE account_id = ?',
  ).get(accountId);
  if (!row || row.status !== 'ready' || !Number.isSafeInteger(Number(row.version)) || Number(row.version) < 1) {
    return { available: false, status: 'corrupted', version: null, recipients: [] };
  }
  let recipients;
  try {
    recipients = JSON.parse(row.recipients_json);
  } catch {
    return { available: false, status: 'corrupted', version: null, recipients: [] };
  }
  if (!Array.isArray(recipients) || !recipients.every((item) => typeof item === 'string' && normalizeEmailAddress(item).ok)) {
    return { available: false, status: 'corrupted', version: null, recipients: [] };
  }
  return {
    available: true,
    status: 'ready',
    version: Number(row.version),
    recipients: recipients.map((addr) => addr.trim().toLowerCase()),
  };
}

export function updateProtectedPolicy(db, { accountId, expectedVersion, recipients, nowIso = toIsoUtc() }) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  if (!Array.isArray(recipients)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'recipients' } });
  }
  const normalized = [];
  const seen = new Set();
  for (const item of recipients) {
    const parsed = normalizeEmailAddress(item);
    if (!parsed.ok) {
      throw new MailError('INVALID_INPUT', { details: { field: 'recipients' } });
    }
    if (!seen.has(parsed.email)) {
      seen.add(parsed.email);
      normalized.push(parsed.email);
    }
  }
  normalized.sort();

  return withImmediateTransaction(db, () => {
    const current = getProtectedPolicy(db, accountId);
    if (!current.available) {
      throw new MailError('SAFETY_UNAVAILABLE');
    }
    if (current.version !== expectedVersion) {
      throw new MailError('STALE_REVISION');
    }
    const nextVersion = expectedVersion + 1;
    const res = db.prepare(
      `UPDATE mail_protected_policy
       SET version = ?, recipients_json = ?, updated_at = ?
       WHERE account_id = ? AND version = ? AND status = 'ready'`,
    ).run(nextVersion, JSON.stringify(normalized), nowIso, accountId, expectedVersion);
    if (Number(res.changes ?? 0) !== 1) {
      throw new MailError('STALE_REVISION');
    }

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'protected_policy.update',
      outcome: 'ok',
      count: normalized.length,
    });

    return { version: nextVersion, status: 'ready' };
  });
}

export function resetProtectedPolicy(db, { accountId, confirm, nowIso = toIsoUtc() }) {
  if (confirm !== true) {
    throw new MailError('INVALID_INPUT', { details: { field: 'confirm' } });
  }
  return withImmediateTransaction(db, () => {
    const row = db.prepare(
      'SELECT version FROM mail_protected_policy WHERE account_id = ?',
    ).get(accountId);
    const nextVersion = row && Number.isSafeInteger(Number(row.version)) && Number(row.version) >= 1
      ? Number(row.version) + 1
      : 1;
    db.prepare(
      `INSERT INTO mail_protected_policy (account_id, status, version, recipients_json, updated_at)
       VALUES (?, 'ready', ?, '[]', ?)
       ON CONFLICT(account_id) DO UPDATE SET
         status = 'ready',
         version = excluded.version,
         recipients_json = '[]',
         updated_at = excluded.updated_at`,
    ).run(accountId, nextVersion, nowIso);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'protected_policy.reset',
      outcome: 'ok',
      count: 0,
    });

    return { status: 'ready', version: nextVersion, recipients: [] };
  });
}
