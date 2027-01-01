/**
 * Bounded read-only reconciliation for `sent_unknown` jobs (`SentReconciler`).
 *
 * Strictly NEVER calls `DeliveryPort`.
 * Enforces single-in-flight per account, 5-minute cooldown, and 30s timeout.
 * Only strong unique evidence (`serverMessageId`) transitions `sent_unknown -> sent`.
 */
import { MailError } from '../transport/error-map.mjs';
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { appendAuditEvent } from './audit.mjs';

const COOLDOWN_MS = 5 * 60 * 1000;
const ERROR_COOLDOWN_MS = 30_000;
const RECONCILE_TIMEOUT_MS = 30_000;
const inFlightByDb = new WeakMap();

function getInFlightSet(db) {
  let set = inFlightByDb.get(db);
  if (!set) {
    set = new Set();
    inFlightByDb.set(db, set);
  }
  return set;
}

function withTimeout(promise, ms) {
  let timer;
  const timeoutPromise = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('RECONCILE_TIMEOUT')), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

export async function reconcileSendJob({
  db,
  accountId,
  jobId,
  transport,
  clock = () => Date.now(),
}) {
  const nowMs = clock();
  const checkedAt = toIsoUtc(nowMs);

  const job = db.prepare(
    'SELECT * FROM mail_send_job WHERE account_id = ? AND job_id = ?',
  ).get(accountId, jobId);
  if (!job) throw new MailError('NOT_FOUND');

  if (job.state === 'sent') {
    const ev = db.prepare(
      'SELECT kind, observed_at FROM mail_sent_evidence WHERE account_id = ? AND job_id = ?',
    ).get(accountId, jobId);
    return {
      state: 'sent',
      evidence: ev?.kind ?? null,
      checkedAt: ev?.observed_at ?? job.reconcile_checked_at ?? job.updated_at ?? checkedAt,
    };
  }
  if (job.state !== 'sent_unknown') {
    throw new MailError('STALE_REVISION');
  }
  if (job.reconcile_checked_at) {
    const elapsed = nowMs - Date.parse(job.reconcile_checked_at);
    const minWait = job.error_code === 'RECONCILE_LOOKUP_ERROR' ? ERROR_COOLDOWN_MS : COOLDOWN_MS;
    if (elapsed < minWait) {
      throw new MailError('RATE_LIMITED');
    }
  }
  const inFlightForDb = getInFlightSet(db);
  if (inFlightForDb.has(accountId)) {
    throw new MailError('RATE_LIMITED');
  }

  const attempt = db.prepare(
    'SELECT attempt_correlation_id FROM mail_send_attempt WHERE account_id = ? AND job_id = ?',
  ).get(accountId, jobId);

  inFlightForDb.add(accountId);
  try {
    let matchedServerMessageId = null;
    let unknownReason = 'not_found';
    const supportsLookup = Boolean(
      attempt?.attempt_correlation_id
      && transport?.capabilities?.supportsSentLookup === true
      && typeof transport.lookupSentByCorrelation === 'function',
    );
    if (!supportsLookup) {
      unknownReason = 'lookup_unsupported';
    } else {
      try {
        const res = await withTimeout(
          transport.lookupSentByCorrelation({
            accountId,
            attemptCorrelationId: attempt.attempt_correlation_id,
          }),
          RECONCILE_TIMEOUT_MS,
        );
        if (
          res?.uniqueMatch === true
          && typeof res.serverMessageId === 'string'
          && res.serverMessageId.trim() !== ''
        ) {
          matchedServerMessageId = res.serverMessageId.trim();
        } else {
          unknownReason = 'not_found';
        }
      } catch (err) {
        if (err?.code === 'SESSION_EXPIRED' || err?.code === 'AUTH_ACCOUNT_MISMATCH') {
          throw err;
        }
        // Timeout or transient error keeps `sent_unknown`; never derives "unsent".
        matchedServerMessageId = null;
        unknownReason = 'lookup_error';
      }
    }

    return withImmediateTransaction(db, () => {
      if (matchedServerMessageId !== null) {
        const upd = db.prepare(
          `UPDATE mail_send_job
           SET state = 'sent', error_code = NULL, sent_at = ?, reconcile_checked_at = ?, updated_at = ?
           WHERE account_id = ? AND job_id = ? AND state = 'sent_unknown'`,
        ).run(checkedAt, checkedAt, checkedAt, accountId, jobId);
        if (Number(upd.changes ?? 0) === 1) {
          db.prepare(
            `INSERT OR IGNORE INTO mail_sent_evidence (account_id, job_id, kind, server_message_id, observed_at)
             VALUES (?, ?, 'sent_lookup', ?, ?)`,
          ).run(accountId, jobId, matchedServerMessageId, checkedAt);
          appendAuditEvent(db, {
            at: checkedAt,
            accountId,
            actorEvent: 'user',
            action: 'send_job.reconcile',
            outcome: 'sent',
            jobId,
            draftId: job.draft_id,
            digest: job.digest.slice(0, 23),
          });
          return { state: 'sent', evidence: 'sent_lookup', checkedAt };
        }
        const latest = db.prepare('SELECT state FROM mail_send_job WHERE account_id = ? AND job_id = ?').get(accountId, jobId);
        return { state: latest?.state ?? job.state, evidence: null, checkedAt };
      }

      const nextErrCode = unknownReason === 'lookup_error' ? 'RECONCILE_LOOKUP_ERROR' : 'SENT_UNKNOWN';
      const upd = db.prepare(
        `UPDATE mail_send_job
         SET reconcile_checked_at = ?, error_code = ?, updated_at = ?
         WHERE account_id = ? AND job_id = ? AND state = 'sent_unknown'`,
      ).run(checkedAt, nextErrCode, checkedAt, accountId, jobId);
      if (Number(upd.changes ?? 0) !== 1) {
        const latest = db.prepare(
          'SELECT state, reconcile_checked_at, updated_at FROM mail_send_job WHERE account_id = ? AND job_id = ?',
        ).get(accountId, jobId);
        const ev = latest?.state === 'sent'
          ? db.prepare('SELECT kind, observed_at FROM mail_sent_evidence WHERE account_id = ? AND job_id = ?').get(accountId, jobId)
          : null;
        return {
          state: latest?.state ?? job.state,
          evidence: ev?.kind ?? null,
          checkedAt: ev?.observed_at ?? latest?.reconcile_checked_at ?? latest?.updated_at ?? checkedAt,
        };
      }
      appendAuditEvent(db, {
        at: checkedAt,
        accountId,
        actorEvent: 'user',
        action: 'send_job.reconcile',
        outcome: 'still_unknown',
        code: 'SENT_UNKNOWN',
        jobId,
        draftId: job.draft_id,
        digest: job.digest.slice(0, 23),
      });
      return { state: 'sent_unknown', reason: unknownReason, checkedAt };
    });
  } finally {
    inFlightForDb.delete(accountId);
  }
}
