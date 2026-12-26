/**
 * 8-state send coordinator with atomic undo race, `dispatch_before` sleep guard,
 * live pre-delivery recheck, `claim_token` write-back protection, and startup recovery
 * (`CORP-DSH-DESIGN-040H §8.3`).
 */
import { randomUUID } from 'node:crypto';

import { MailError } from '../transport/error-map.mjs';
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { appendAuditEvent } from './audit.mjs';
import { readPolicyScanInfo } from './dlp.mjs';
import { getProtectedPolicy } from './protected-recipients.mjs';

export function listSendJobs(db, { accountId, state = null, limit = 50, cursor = null }) {
  const safeLimit = Math.max(1, Math.min(100, Number.isSafeInteger(Number(limit)) ? Number(limit) : 50));
  const offset = cursor ? Math.max(0, Number.parseInt(String(cursor), 10) || 0) : 0;
  const params = [accountId];
  let where = 'account_id = ?';
  if (typeof state === 'string' && state !== '') {
    where += ' AND state = ?';
    params.push(state);
  }
  const rows = db.prepare(
    `SELECT job_id AS id, state, cancel_before AS cancelBefore, dispatch_before AS dispatchBefore,
            draft_id AS draftId, revision, error_code AS errorCode, updated_at AS updatedAt
     FROM mail_send_job
     WHERE ${where}
     ORDER BY updated_at DESC, job_id ASC
     LIMIT ? OFFSET ?`,
  ).all(...params, safeLimit + 1, offset);
  const hasMore = rows.length > safeLimit;
  const page = hasMore ? rows.slice(0, safeLimit) : rows;
  return {
    items: page.map((r) => ({
      id: r.id,
      state: r.state,
      cancelBefore: r.cancelBefore ?? null,
      dispatchBefore: r.dispatchBefore,
      draftId: r.draftId,
      revision: Number(r.revision),
      errorCode: r.errorCode ?? null,
      updatedAt: r.updatedAt,
    })),
    nextCursor: hasMore ? String(offset + safeLimit) : null,
  };
}

export function getSendJob(db, { accountId, jobId }) {
  const row = db.prepare(
    `SELECT job_id AS id, state, cancel_before AS cancelBefore, dispatch_before AS dispatchBefore,
            draft_id AS draftId, revision, digest, error_code AS errorCode,
            reconcile_checked_at AS reconcileCheckedAt, sent_at AS sentAt
     FROM mail_send_job
     WHERE account_id = ? AND job_id = ?`,
  ).get(accountId, jobId);
  if (!row) throw new MailError('NOT_FOUND');
  const evidence = db.prepare(
    'SELECT kind, observed_at AS observedAt FROM mail_sent_evidence WHERE account_id = ? AND job_id = ?',
  ).get(accountId, jobId);
  return {
    id: row.id,
    state: row.state,
    cancelBefore: row.cancelBefore ?? null,
    dispatchBefore: row.dispatchBefore,
    draftId: row.draftId,
    revision: Number(row.revision),
    digest: row.digest,
    errorCode: row.errorCode ?? null,
    sentAt: row.sentAt ?? null,
    reconcile: row.reconcileCheckedAt || evidence
      ? {
        checkedAt: row.reconcileCheckedAt ?? null,
        evidence: evidence?.kind ?? null,
      }
      : null,
  };
}

/**
 * Atomic cancel inside `pending_undo` window (`clock() < cancelBefore`).
 */
export function cancelSendJob(db, { accountId, jobId, clock = () => Date.now() }) {
  const nowMs = clock();
  const nowIso = toIsoUtc(nowMs);
  return withImmediateTransaction(db, () => {
    const row = db.prepare(
      'SELECT state, cancel_before, draft_id, digest FROM mail_send_job WHERE account_id = ? AND job_id = ?',
    ).get(accountId, jobId);
    if (!row) throw new MailError('NOT_FOUND');
    if (row.state !== 'pending_undo' || !row.cancel_before || nowMs >= Date.parse(row.cancel_before)) {
      throw new MailError('SEND_NOT_CANCELLABLE');
    }
    const upd = db.prepare(
      `UPDATE mail_send_job
       SET state = 'cancelled', updated_at = ?
       WHERE account_id = ? AND job_id = ? AND state = 'pending_undo'`,
    ).run(nowIso, accountId, jobId);
    if (Number(upd.changes ?? 0) !== 1) {
      throw new MailError('SEND_NOT_CANCELLABLE');
    }
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'send_job.cancel',
      outcome: 'ok',
      jobId,
      draftId: row.draft_id,
      digest: row.digest.slice(0, 23),
    });
    return { id: jobId, state: 'cancelled' };
  });
}

/**
 * Startup crash recovery:
 * - Leftover `sending` -> `sent_unknown` (never resent!)
 * - Leftover `pending_undo` / `ready` -> `expired_unsent` (never resent!)
 */
export function recoverOnStartup(db, { clock = () => Date.now() } = {}) {
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const sendingRows = db.prepare(
      "SELECT job_id, account_id, draft_id, digest FROM mail_send_job WHERE state = 'sending'",
    ).all();
    for (const row of sendingRows) {
      db.prepare(
        "UPDATE mail_send_job SET state = 'sent_unknown', error_code = 'SENT_UNKNOWN', updated_at = ? WHERE account_id = ? AND job_id = ? AND state = 'sending'",
      ).run(nowIso, row.account_id, row.job_id);
      db.prepare(
        "UPDATE mail_send_attempt SET outcome = 'unknown', updated_at = ? WHERE account_id = ? AND job_id = ? AND outcome = 'in_flight'",
      ).run(nowIso, row.account_id, row.job_id);
      appendAuditEvent(db, {
        at: nowIso,
        accountId: row.account_id,
        actorEvent: 'startup_recovery',
        action: 'send_job.recover_sending',
        outcome: 'unknown',
        code: 'SENT_UNKNOWN',
        jobId: row.job_id,
        draftId: row.draft_id,
        digest: row.digest.slice(0, 23),
      });
    }

    const unclaimedRows = db.prepare(
      "SELECT job_id, account_id, draft_id, digest FROM mail_send_job WHERE state IN ('pending_undo', 'ready')",
    ).all();
    for (const row of unclaimedRows) {
      db.prepare(
        "UPDATE mail_send_job SET state = 'expired_unsent', updated_at = ? WHERE account_id = ? AND job_id = ? AND state IN ('pending_undo', 'ready')",
      ).run(nowIso, row.account_id, row.job_id);
      appendAuditEvent(db, {
        at: nowIso,
        accountId: row.account_id,
        actorEvent: 'startup_recovery',
        action: 'send_job.recover_unclaimed',
        outcome: 'expired',
        jobId: row.job_id,
        draftId: row.draft_id,
        digest: row.digest.slice(0, 23),
      });
    }

    return {
      recoveredSending: sendingRows.length,
      expiredUnclaimed: unclaimedRows.length,
    };
  });
}

/**
 * Create a coordinator instance bound to DB, clock, delivery port, and live recheck hooks.
 */
export function createSendCoordinator({
  db,
  deliveryPort,
  getPolicy,
  isIamActive = () => true,
  clock = () => Date.now(),
}) {
  async function dispatchJob({ accountId, jobId }) {
    const claimNowMs = clock();
    const claimNowIso = toIsoUtc(claimNowMs);

    // Stage A: atomic claim transaction (no network call inside transaction).
    const claim = withImmediateTransaction(db, () => {
      const job = db.prepare(
        'SELECT * FROM mail_send_job WHERE account_id = ? AND job_id = ?',
      ).get(accountId, jobId);
      if (!job) return { action: 'skip', reason: 'not_found' };

      if (job.state === 'pending_undo') {
        if (job.cancel_before && claimNowMs < Date.parse(job.cancel_before)) {
          return { action: 'wait', cancelBefore: job.cancel_before };
        }
        db.prepare(
          "UPDATE mail_send_job SET state = 'ready', updated_at = ? WHERE account_id = ? AND job_id = ? AND state = 'pending_undo'",
        ).run(claimNowIso, accountId, jobId);
      } else if (job.state !== 'ready') {
        return { action: 'skip', state: job.state };
      }

      // Prevent post-sleep delayed delivery past `dispatch_before`.
      if (claimNowMs > Date.parse(job.dispatch_before)) {
        db.prepare(
          "UPDATE mail_send_job SET state = 'expired_unsent', updated_at = ? WHERE account_id = ? AND job_id = ?",
        ).run(claimNowIso, accountId, jobId);
        appendAuditEvent(db, {
          at: claimNowIso,
          accountId,
          actorEvent: 'coordinator',
          action: 'send_job.expire',
          outcome: 'expired',
          jobId,
          draftId: job.draft_id,
          digest: job.digest.slice(0, 23),
        });
        return { action: 'expired_unsent', state: 'expired_unsent' };
      }

      // Live pre-delivery recheck: IAM, active binding, protected policy version, policy rule version.
      const failKnown = (errorCode) => {
        db.prepare(
          "UPDATE mail_send_job SET state = 'failed_known', error_code = ?, updated_at = ? WHERE account_id = ? AND job_id = ?",
        ).run(errorCode, claimNowIso, accountId, jobId);
        appendAuditEvent(db, {
          at: claimNowIso,
          accountId,
          actorEvent: 'coordinator',
          action: 'send_job.recheck_failed',
          outcome: 'failed',
          code: errorCode,
          jobId,
          draftId: job.draft_id,
          digest: job.digest.slice(0, 23),
          ruleSetVersion: job.rule_set_version,
        });
        return { action: 'failed_known', state: 'failed_known', errorCode };
      };

      if (!isIamActive(accountId)) return failKnown('IAM_DENIED');

      const binding = db.prepare(
        'SELECT active FROM account_binding WHERE account_id = ?',
      ).get(accountId);
      if (!binding || binding.active !== 1) return failKnown('MAIL_NOT_BOUND');

      const protectedPolicy = getProtectedPolicy(db, accountId);
      if (!protectedPolicy.available) return failKnown('SAFETY_UNAVAILABLE');
      if (protectedPolicy.version !== Number(job.protected_version)) return failKnown('CONFIRMATION_STALE');

      const policy = typeof getPolicy === 'function' ? getPolicy() : null;
      const scanInfo = readPolicyScanInfo(policy);
      if (!scanInfo.available) return failKnown('SAFETY_UNAVAILABLE');
      if (scanInfo.ruleSetVersion !== job.rule_set_version) return failKnown('CONFIRMATION_STALE');

      const rev = db.prepare(
        'SELECT digest, snapshot_json FROM mail_draft_revision WHERE account_id = ? AND draft_id = ? AND revision = ?',
      ).get(accountId, job.draft_id, job.revision);
      if (!rev || rev.digest !== job.digest) return failKnown('STALE_REVISION');

      let snapshot;
      try {
        snapshot = JSON.parse(rev.snapshot_json);
      } catch {
        return failKnown('STALE_REVISION');
      }

      const claimToken = `clm_${randomUUID()}`;
      const attemptCorrelationId = `att_${randomUUID()}`;
      db.prepare(
        `INSERT INTO mail_send_attempt (
           account_id, job_id, attempt_no, claimed_at, claim_token, attempt_correlation_id, outcome, updated_at
         ) VALUES (?, ?, 1, ?, ?, ?, 'in_flight', ?)`,
      ).run(accountId, jobId, claimNowIso, claimToken, attemptCorrelationId, claimNowIso);
      db.prepare(
        "UPDATE mail_send_job SET state = 'sending', updated_at = ? WHERE account_id = ? AND job_id = ? AND state = 'ready'",
      ).run(claimNowIso, accountId, jobId);

      appendAuditEvent(db, {
        at: claimNowIso,
        accountId,
        actorEvent: 'coordinator',
        action: 'send_job.sending',
        outcome: 'in_flight',
        jobId,
        draftId: job.draft_id,
        digest: job.digest.slice(0, 23),
        ruleSetVersion: job.rule_set_version,
      });

      return {
        action: 'send',
        claimToken,
        attemptCorrelationId,
        draftId: job.draft_id,
        digest: job.digest,
        ruleSetVersion: job.rule_set_version,
        snapshot,
      };
    });

    if (claim.action !== 'send') return claim;

    // Stage B: single network delivery attempt outside DB transaction.
    let deliveryResult;
    try {
      const port = typeof deliveryPort === 'function' ? deliveryPort() : deliveryPort;
      if (!port || typeof port.deliver !== 'function') {
        deliveryResult = { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
      } else {
        deliveryResult = await port.deliver({
          accountId,
          draftSnapshot: claim.snapshot,
          attemptCorrelationId: claim.attemptCorrelationId,
        });
      }
    } catch (error) {
      if (error?.definiteNotSubmitted === true) {
        deliveryResult = {
          outcome: 'rejected_known',
          errorCode: typeof error.code === 'string' ? error.code : 'TRANSPORT_UNAVAILABLE',
        };
      } else {
        deliveryResult = { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' };
      }
    }

    const doneIso = toIsoUtc(clock());
    let attemptOutcome = 'unknown';
    let jobState = 'sent_unknown';
    let errorCode = 'SENT_UNKNOWN';
    let serverMessageId = null;

    if (deliveryResult?.outcome === 'accepted' && typeof deliveryResult.serverMessageId === 'string' && deliveryResult.serverMessageId !== '') {
      attemptOutcome = 'accepted';
      jobState = 'sent';
      errorCode = null;
      serverMessageId = deliveryResult.serverMessageId;
    } else if (deliveryResult?.outcome === 'rejected_known') {
      attemptOutcome = 'rejected_known';
      jobState = 'failed_known';
      errorCode = typeof deliveryResult.errorCode === 'string' ? deliveryResult.errorCode : 'TRANSPORT_UNAVAILABLE';
    }

    // Stage C: claim_token-protected atomic write-back.
    try {
      return withImmediateTransaction(db, () => {
        const attempt = db.prepare(
          'SELECT claim_token FROM mail_send_attempt WHERE account_id = ? AND job_id = ?',
        ).get(accountId, jobId);
        if (!attempt || attempt.claim_token !== claim.claimToken) {
          return { action: 'claim_mismatch', state: 'sent_unknown' };
        }
        const jobUpd = db.prepare(
          `UPDATE mail_send_job
           SET state = ?, error_code = ?, sent_at = ?, updated_at = ?
           WHERE account_id = ? AND job_id = ? AND state = 'sending'`,
        ).run(
          jobState,
          errorCode,
          jobState === 'sent' ? doneIso : null,
          doneIso,
          accountId,
          jobId,
        );
        if (Number(jobUpd.changes ?? 0) !== 1) {
          return { action: 'claim_mismatch', state: 'sent_unknown' };
        }
        db.prepare(
          'UPDATE mail_send_attempt SET outcome = ?, updated_at = ? WHERE account_id = ? AND job_id = ? AND claim_token = ?',
        ).run(attemptOutcome, doneIso, accountId, jobId, claim.claimToken);

        if (jobState === 'sent' && serverMessageId !== null) {
          db.prepare(
            `INSERT INTO mail_sent_evidence (account_id, job_id, kind, server_message_id, observed_at)
             VALUES (?, ?, 'server_ack', ?, ?)`,
          ).run(accountId, jobId, serverMessageId, doneIso);
        }

        appendAuditEvent(db, {
          at: doneIso,
          accountId,
          actorEvent: 'coordinator',
          action: 'send_job.settled',
          outcome: jobState,
          code: errorCode,
          jobId,
          draftId: claim.draftId,
          digest: claim.digest.slice(0, 23),
          ruleSetVersion: claim.ruleSetVersion,
        });

        return { action: 'settled', state: jobState, errorCode, serverMessageId };
      });
    } catch {
      // Never synthesize `sent` in memory after a failed write-back.
      return { action: 'writeback_failed', state: 'sent_unknown' };
    }
  }

  async function processDueJobs({ accountId = null } = {}) {
    const params = [];
    let sql = "SELECT account_id, job_id FROM mail_send_job WHERE state IN ('pending_undo', 'ready')";
    if (accountId !== null) {
      sql += ' AND account_id = ?';
      params.push(accountId);
    }
    const rows = db.prepare(sql).all(...params);
    const results = [];
    for (const row of rows) {
      results.push(await dispatchJob({ accountId: row.account_id, jobId: row.job_id }));
    }
    return results;
  }

  return { dispatchJob, processDueJobs };
}
