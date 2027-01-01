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
import { deleteAllDraftAttachments, listDraftAttachments } from './draft-attachments.mjs';
import { getProtectedPolicy } from './protected-recipients.mjs';

function countRecipients(toJson, ccJson, bccJson) {
  let count = 0;
  for (const raw of [toJson, ccJson, bccJson]) {
    if (typeof raw !== 'string' || raw === '') continue;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) count += parsed.length;
    } catch {
      // Ignore malformed JSON summary count.
    }
  }
  return count;
}

export const ALL_SEND_JOB_STATES = Object.freeze([
  'pending_undo',
  'ready',
  'sending',
  'sent',
  'cancelled',
  'failed_known',
  'expired_unsent',
  'sent_unknown',
]);

// Matches listSendJobs ORDER BY priority and queryQuickSummary.activeJobs (single source of truth).
export const ACTIVE_SEND_JOB_STATES = Object.freeze([
  'pending_undo',
  'ready',
  'sending',
  'sent_unknown',
]);

export function listSendJobs(db, { accountId, state = null, activeOnly = false, limit = 50, cursor = null }) {
  const safeLimit = Math.max(1, Math.min(100, Number.isSafeInteger(Number(limit)) ? Number(limit) : 50));
  const offset = cursor ? Math.max(0, Number.parseInt(String(cursor), 10) || 0) : 0;
  const params = [accountId];
  let where = 'j.account_id = ?';
  if (typeof state === 'string' && state !== '') {
    where += ' AND j.state = ?';
    params.push(state);
  }
  if (activeOnly === true) {
    where += ` AND j.state IN (${ACTIVE_SEND_JOB_STATES.map(() => '?').join(', ')})`;
    params.push(...ACTIVE_SEND_JOB_STATES);
  }
  const rows = db.prepare(
    `SELECT j.job_id AS id, j.state, j.cancel_before AS cancelBefore, j.dispatch_before AS dispatchBefore,
            j.draft_id AS draftId, j.revision, j.error_code AS errorCode, j.updated_at AS updatedAt,
            d.subject AS subject, d.to_json AS toJson, d.cc_json AS ccJson, d.bcc_json AS bccJson
     FROM mail_send_job j
     LEFT JOIN mail_draft d ON d.account_id = j.account_id AND d.draft_id = j.draft_id
     WHERE ${where}
     ORDER BY
       CASE WHEN j.state IN ('pending_undo', 'ready', 'sending', 'sent_unknown') THEN 0 ELSE 1 END ASC,
       j.updated_at DESC,
       j.job_id ASC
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
      subject: typeof r.subject === 'string' ? r.subject : '',
      recipientCount: countRecipients(r.toJson, r.ccJson, r.bccJson),
    })),
    nextCursor: hasMore ? String(offset + safeLimit) : null,
  };
}

export function getSendJob(db, { accountId, jobId }) {
  const row = db.prepare(
    `SELECT j.job_id AS id, j.state, j.cancel_before AS cancelBefore, j.dispatch_before AS dispatchBefore,
            j.draft_id AS draftId, j.revision, j.digest, j.error_code AS errorCode,
            j.reconcile_checked_at AS reconcileCheckedAt, j.sent_at AS sentAt,
            d.subject AS subject, d.to_json AS toJson, d.cc_json AS ccJson, d.bcc_json AS bccJson
     FROM mail_send_job j
     LEFT JOIN mail_draft d ON d.account_id = j.account_id AND d.draft_id = j.draft_id
     WHERE j.account_id = ? AND j.job_id = ?`,
  ).get(accountId, jobId);
  if (!row) throw new MailError('NOT_FOUND');
  const evidence = db.prepare(
    'SELECT kind, server_message_id AS serverMessageId, observed_at AS observedAt FROM mail_sent_evidence WHERE account_id = ? AND job_id = ?',
  ).get(accountId, jobId);
  const sentRow = evidence?.serverMessageId
    ? db.prepare(
      `SELECT message_id AS messageId
       FROM mail_message
       WHERE account_id = ? AND server_mid = ? AND direction = 'outbound'
       LIMIT 1`,
    ).get(accountId, evidence.serverMessageId)
    : null;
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
    sentMessageId: sentRow?.messageId ?? null,
    subject: typeof row.subject === 'string' ? row.subject : '',
    recipientCount: countRecipients(row.toJson, row.ccJson, row.bccJson),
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

const MANUAL_RESOLUTIONS = new Set(['mark_sent', 'mark_failed', 'unlock_draft', 'retry_edit', 'discard_draft']);

/**
 * Explicit user-confirmed resolution for `sent_unknown` (or unlocking `failed_known`) jobs.
 * Never re-delivers automatically and never fabricates `mail_sent_evidence`.
 */
export function resolveSendJob(db, {
  accountId,
  jobId,
  resolution,
  confirm = false,
  clock = () => Date.now(),
}) {
  if (confirm !== true) {
    throw new MailError('INVALID_INPUT', { details: { field: 'confirm' } });
  }
  if (!MANUAL_RESOLUTIONS.has(resolution)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'resolution' } });
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const row = db.prepare(
      'SELECT * FROM mail_send_job WHERE account_id = ? AND job_id = ?',
    ).get(accountId, jobId);
    if (!row) throw new MailError('NOT_FOUND');

    const isUnknown = row.state === 'sent_unknown';
    const isFailedKnown = row.state === 'failed_known';
    if (!isUnknown && !(isFailedKnown && resolution !== 'mark_sent')) {
      throw new MailError('STALE_REVISION');
    }

    let draftUnlocked = false;
    let draftDiscarded = false;
    if (resolution === 'mark_sent') {
      const upd = db.prepare(
        `UPDATE mail_send_job
         SET state = 'sent', error_code = NULL, sent_at = COALESCE(sent_at, ?), updated_at = ?
         WHERE account_id = ? AND job_id = ? AND state = 'sent_unknown'`,
      ).run(nowIso, nowIso, accountId, jobId);
      if (Number(upd.changes ?? 0) !== 1) throw new MailError('STALE_REVISION');
      db.prepare(
        `UPDATE mail_send_confirmation SET state = 'cancelled'
         WHERE account_id = ? AND draft_id = ? AND state = 'valid'`,
      ).run(accountId, row.draft_id);
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'send_job.manual_resolve',
        outcome: 'manual_sent',
        jobId,
        draftId: row.draft_id,
        digest: row.digest.slice(0, 23),
      });
    } else if (resolution === 'mark_failed') {
      const upd = db.prepare(
        `UPDATE mail_send_job
         SET state = 'failed_known', error_code = 'USER_MARKED_FAILED', updated_at = ?
         WHERE account_id = ? AND job_id = ? AND state = 'sent_unknown'`,
      ).run(nowIso, accountId, jobId);
      if (Number(upd.changes ?? 0) !== 1) throw new MailError('STALE_REVISION');
      db.prepare(
        `UPDATE mail_send_confirmation SET state = 'cancelled'
         WHERE account_id = ? AND draft_id = ? AND state = 'valid'`,
      ).run(accountId, row.draft_id);
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'send_job.manual_resolve',
        outcome: 'manual_failed',
        code: 'USER_MARKED_FAILED',
        jobId,
        draftId: row.draft_id,
        digest: row.digest.slice(0, 23),
      });
    } else if (resolution === 'unlock_draft' || resolution === 'retry_edit') {
      const errorCode = resolution === 'retry_edit' ? 'MANUAL_RETRY_UNLOCK' : 'MANUAL_UNLOCK';
      const upd = db.prepare(
        `UPDATE mail_send_job
         SET state = 'cancelled', error_code = ?, updated_at = ?
         WHERE account_id = ? AND job_id = ? AND state IN ('sent_unknown', 'failed_known')`,
      ).run(errorCode, nowIso, accountId, jobId);
      if (Number(upd.changes ?? 0) !== 1) throw new MailError('STALE_REVISION');
      draftUnlocked = true;
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'send_job.manual_resolve',
        outcome: resolution,
        code: errorCode,
        jobId,
        draftId: row.draft_id,
        digest: row.digest.slice(0, 23),
      });
    } else if (resolution === 'discard_draft') {
      const upd = db.prepare(
        `UPDATE mail_send_job
         SET state = 'cancelled', error_code = 'MANUAL_DISCARD', updated_at = ?
         WHERE account_id = ? AND job_id = ? AND state IN ('sent_unknown', 'failed_known')`,
      ).run(nowIso, accountId, jobId);
      if (Number(upd.changes ?? 0) !== 1) throw new MailError('STALE_REVISION');
      draftUnlocked = true;

      const draftRow = db.prepare(
        'SELECT revision, state, draft_digest FROM mail_draft WHERE account_id = ? AND draft_id = ?',
      ).get(accountId, row.draft_id);
      if (draftRow && draftRow.state === 'active') {
        const nextRevision = Number(draftRow.revision) + 1;
        const dUpd = db.prepare(
          `UPDATE mail_draft SET state = 'cancelled', revision = ?, updated_at = ?
           WHERE account_id = ? AND draft_id = ? AND state = 'active'`,
        ).run(nextRevision, nowIso, accountId, row.draft_id);
        if (Number(dUpd.changes ?? 0) === 1) {
          db.prepare(
            `INSERT INTO mail_draft_revision (account_id, draft_id, revision, digest, snapshot_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          ).run(
            accountId,
            row.draft_id,
            nextRevision,
            draftRow.draft_digest,
            JSON.stringify({ state: 'cancelled', revision: nextRevision, reason: 'manual_discard' }),
            nowIso,
          );
          draftDiscarded = true;
        }
      }
      db.prepare(
        `UPDATE mail_send_confirmation SET state = 'cancelled'
         WHERE account_id = ? AND draft_id = ? AND state = 'valid'`,
      ).run(accountId, row.draft_id);
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'send_job.manual_resolve',
        outcome: 'manual_discard',
        code: 'MANUAL_DISCARD',
        jobId,
        draftId: row.draft_id,
        digest: row.digest.slice(0, 23),
      });
    }

    return {
      ...getSendJob(db, { accountId, jobId }),
      draftUnlocked,
      draftDiscarded,
    };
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
  isMailConnected = () => true,
  onSessionExpired = null,
  onAccountMismatch = null,
  clock = () => Date.now(),
}) {
  async function dispatchJob({ accountId, jobId }) {
    if (typeof isMailConnected === 'function' && !isMailConnected(accountId)) {
      return { action: 'deferred', reason: 'mail_not_connected' };
    }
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

      const expectedAtts = Array.isArray(snapshot.attachments) ? snapshot.attachments : [];
      let deliverySnapshot = snapshot;
      if (expectedAtts.length > 0) {
        const storedAtts = listDraftAttachments(db, { accountId, draftId: job.draft_id, includeBlob: true });
        const byId = new Map(storedAtts.map((item) => [item.attachmentId, item]));
        const hydrated = [];
        for (const meta of expectedAtts) {
          const matched = byId.get(meta.attachmentId);
          if (!matched || matched.sha256 !== meta.sha256) {
            return failKnown('STALE_REVISION');
          }
          hydrated.push({
            attachmentId: matched.attachmentId,
            fileName: matched.fileName,
            mimeType: matched.mimeType,
            byteSize: matched.byteSize,
            sha256: matched.sha256,
            buffer: matched.buffer,
          });
        }
        deliverySnapshot = { ...snapshot, attachments: hydrated };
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
        snapshot: deliverySnapshot,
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

  let hasFiredAuthCallback = false;
  if (deliveryResult?.errorCode === 'AUTH_ACCOUNT_MISMATCH' && typeof onAccountMismatch === 'function') {
    hasFiredAuthCallback = true;
    try { onAccountMismatch(); } catch { /* ignore */ }
  } else if (deliveryResult?.errorCode === 'SESSION_EXPIRED' && typeof onSessionExpired === 'function') {
    hasFiredAuthCallback = true;
    try { onSessionExpired(); } catch { /* ignore */ }
  }
  void hasFiredAuthCallback;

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
          deleteAllDraftAttachments(db, { accountId, draftId: claim.draftId });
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

  const scheduledTimers = new Map();
  let disposed = false;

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

  function cancelScheduledJob(jobId) {
    const timer = scheduledTimers.get(jobId);
    if (timer !== undefined) {
      clearTimeout(timer);
      scheduledTimers.delete(jobId);
    }
  }

  function scheduleJob({ accountId, jobId, cancelBefore = null }) {
    if (disposed || !accountId || !jobId || scheduledTimers.has(jobId)) return;
    const cancelMs = cancelBefore ? Date.parse(cancelBefore) : NaN;
    const delay = Number.isFinite(cancelMs) ? Math.max(0, cancelMs - clock()) + 20 : 0;
    const timer = setTimeout(() => {
      scheduledTimers.delete(jobId);
      if (disposed) return;
      if (Number.isFinite(cancelMs) && clock() < cancelMs) {
        scheduleJob({ accountId, jobId, cancelBefore });
        return;
      }
      void dispatchJob({ accountId, jobId }).catch(() => {});
    }, delay);
    if (typeof timer?.unref === 'function') timer.unref();
    scheduledTimers.set(jobId, timer);
  }

  function schedulePendingJobs({ accountId = null } = {}) {
    if (disposed) return 0;
    const params = [];
    let sql = "SELECT account_id, job_id, cancel_before FROM mail_send_job WHERE state IN ('pending_undo', 'ready')";
    if (accountId !== null) {
      sql += ' AND account_id = ?';
      params.push(accountId);
    }
    const rows = db.prepare(sql).all(...params);
    for (const row of rows) {
      scheduleJob({
        accountId: row.account_id,
        jobId: row.job_id,
        cancelBefore: row.cancel_before ?? null,
      });
    }
    return rows.length;
  }

  function pauseAll() {
    for (const timer of scheduledTimers.values()) {
      clearTimeout(timer);
    }
    scheduledTimers.clear();
  }

  function dispose() {
    disposed = true;
    pauseAll();
  }

  return { dispatchJob, processDueJobs, scheduleJob, schedulePendingJobs, cancelScheduledJob, pauseAll, dispose };
}
