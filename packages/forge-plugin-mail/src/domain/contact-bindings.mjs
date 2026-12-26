/**
 * Explicit user contact name-to-email bindings (`ContactBindingAuthority`).
 * Scoped strictly to `account_id` with NFKC normalization and zero-body auditing.
 */
import { normalizeEmailAddress } from '../config.mjs';
import { MailError } from '../transport/error-map.mjs';
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { appendAuditEvent } from './audit.mjs';
import { clearContactsCache } from './contacts-ranking.mjs';

export function normalizeBindingName(displayName) {
  return String(displayName ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLowerCase();
}

export function listContactBindings(db, accountId) {
  return db.prepare(
    `SELECT normalized_name AS normalizedName,
            display_name AS displayName,
            email,
            updated_at AS updatedAt
     FROM mail_contact_binding
     WHERE account_id = ?
     ORDER BY normalized_name ASC`,
  ).all(accountId);
}

export function upsertContactBinding(db, { accountId, displayName, email, nowIso = toIsoUtc() }) {
  const cleanDisplay = String(displayName ?? '').trim();
  const normalizedName = normalizeBindingName(cleanDisplay);
  if (!normalizedName || normalizedName.length > 120) {
    throw new MailError('INVALID_INPUT', { details: { field: 'displayName' } });
  }
  const parsedEmail = normalizeEmailAddress(email);
  if (!parsedEmail.ok) {
    throw new MailError('INVALID_INPUT', { details: { field: 'email' } });
  }

  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT 1 FROM mail_contact_binding WHERE account_id = ? AND normalized_name = ?',
    ).get(accountId, normalizedName);
    const replaced = Boolean(existing);

    db.prepare(
      `INSERT INTO mail_contact_binding (account_id, normalized_name, display_name, email, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, normalized_name) DO UPDATE SET
         display_name = excluded.display_name,
         email = excluded.email,
         updated_at = excluded.updated_at`,
    ).run(accountId, normalizedName, cleanDisplay, parsedEmail.email, nowIso, nowIso);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: replaced ? 'contact_binding.replace' : 'contact_binding.create',
      outcome: 'ok',
      count: 1,
    });

    clearContactsCache(accountId);
    return {
      normalizedName,
      displayName: cleanDisplay,
      email: parsedEmail.email,
      replaced,
    };
  });
}

export function deleteContactBinding(db, { accountId, normalizedName, nowIso = toIsoUtc() }) {
  const key = normalizeBindingName(normalizedName);
  if (!key) {
    throw new MailError('INVALID_INPUT', { details: { field: 'normalizedName' } });
  }
  return withImmediateTransaction(db, () => {
    const res = db.prepare(
      'DELETE FROM mail_contact_binding WHERE account_id = ? AND normalized_name = ?',
    ).run(accountId, key);
    const deleted = Number(res.changes ?? 0) > 0;
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'contact_binding.delete',
      outcome: deleted ? 'ok' : 'not_found',
      count: deleted ? 1 : 0,
    });
    if (deleted) clearContactsCache(accountId);
    return { deleted };
  });
}
