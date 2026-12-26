/**
 * Zero-body closed-set audit sink (`mail_audit_event`).
 *
 * Writes ONLY closed-set metadata columns. Rejects unknown keys and never stores
 * subjects, bodies, email addresses, attachment names, phone numbers, or credentials.
 */
import { toIsoUtc } from '../store/sqlite.mjs';

const ALLOWED_KEYS = new Set([
  'at',
  'accountId',
  'actorEvent',
  'action',
  'outcome',
  'code',
  'jobId',
  'draftId',
  'digest',
  'count',
  'ruleSetVersion',
]);

const EMAIL_LIKE_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/u;

function assertSafeToken(name, value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  if (text.length > 160) {
    throw new Error(`MAIL_AUDIT_INVALID: field "${name}" exceeds metadata length limit`);
  }
  if (EMAIL_LIKE_RE.test(text)) {
    throw new Error(`MAIL_AUDIT_INVALID: field "${name}" must not contain email addresses`);
  }
  return text;
}

/**
 * Append a closed-set audit event in the caller's active database transaction.
 * Throws on any invalid input or write failure so the caller aborts the mutation.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} event
 */
export function appendAuditEvent(db, event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw new Error('MAIL_AUDIT_INVALID: event must be an object');
  }
  for (const key of Object.keys(event)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error(`MAIL_AUDIT_INVALID: disallowed audit field "${key}"`);
    }
  }
  const accountId = assertSafeToken('accountId', event.accountId);
  const actorEvent = assertSafeToken('actorEvent', event.actorEvent);
  const action = assertSafeToken('action', event.action);
  const outcome = assertSafeToken('outcome', event.outcome);
  if (!accountId || !actorEvent || !action || !outcome) {
    throw new Error('MAIL_AUDIT_INVALID: accountId, actorEvent, action, outcome are required');
  }
  const at = event.at === undefined || event.at === null ? toIsoUtc() : event.at;
  if (typeof at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(at)) {
    throw new Error('MAIL_AUDIT_INVALID: at must be an ISO-8601 UTC timestamp');
  }
  const code = assertSafeToken('code', event.code);
  const jobId = assertSafeToken('jobId', event.jobId);
  const draftId = assertSafeToken('draftId', event.draftId);
  const digest = assertSafeToken('digest', event.digest);
  const ruleSetVersion = assertSafeToken('ruleSetVersion', event.ruleSetVersion);
  const count = event.count === null || event.count === undefined ? null : Number(event.count);
  if (count !== null && (!Number.isSafeInteger(count) || count < 0)) {
    throw new Error('MAIL_AUDIT_INVALID: count must be a non-negative integer');
  }

  db.prepare(
    `INSERT INTO mail_audit_event (
       at, account_id, actor_event, action, outcome, code, job_id, draft_id, digest, count, rule_set_version
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(at, accountId, actorEvent, action, outcome, code, jobId, draftId, digest, count, ruleSetVersion);
}
