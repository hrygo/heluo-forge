/**
 * Single confirmation gateway (`SendGate`) for controlled email submission (`040H §7.2, §8.2`).
 *
 * `POST /confirmations/:id/confirm` is the ONLY entry point that creates a send job
 * from a confirmation (`confirmation_id UNIQUE`).
 */
import { randomUUID } from 'node:crypto';

import { MailError } from '../transport/error-map.mjs';
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { appendAuditEvent } from './audit.mjs';
import { evaluateDraftDlp, readPolicyScanInfo, safeRedactExcerpt } from './dlp.mjs';
import { listDraftAttachments } from './draft-attachments.mjs';
import { getLockingJobId } from './drafts.mjs';
import { getProtectedPolicy } from './protected-recipients.mjs';
import { getSettings } from './settings.mjs';

const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
const DISPATCH_GRACE_MS = 60_000;

function safeParseArray(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function createSendJobRow(db, {
  accountId,
  draftId,
  revision,
  confirmationId = null,
  idempotencyKey,
  digest,
  ruleSetVersion,
  protectedVersion,
  nowMs,
}) {
  const settings = getSettings(db, accountId);
  const undoDelayMs = settings.undoDelayMs;
  const state = undoDelayMs > 0 ? 'pending_undo' : 'ready';
  const cancelBeforeMs = undoDelayMs > 0 ? nowMs + undoDelayMs : null;
  const dispatchBeforeMs = (cancelBeforeMs ?? nowMs) + DISPATCH_GRACE_MS;
  const nowIso = toIsoUtc(nowMs);
  const cancelBefore = cancelBeforeMs !== null ? toIsoUtc(cancelBeforeMs) : null;
  const dispatchBefore = toIsoUtc(dispatchBeforeMs);
  const jobId = `job_${randomUUID()}`;

  db.prepare(
    `INSERT INTO mail_send_job (
       job_id, account_id, draft_id, revision, confirmation_id, idempotency_key,
       digest, rule_set_version, protected_version, state,
       cancel_before, dispatch_before, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    jobId,
    accountId,
    draftId,
    revision,
    confirmationId,
    idempotencyKey,
    digest,
    ruleSetVersion,
    protectedVersion,
    state,
    cancelBefore,
    dispatchBefore,
    nowIso,
    nowIso,
  );

  appendAuditEvent(db, {
    at: nowIso,
    accountId,
    actorEvent: 'user',
    action: 'send_job.create',
    outcome: 'ok',
    jobId,
    draftId,
    digest: digest.slice(0, 23),
    ruleSetVersion,
  });

  return { sendJobId: jobId, state, cancelBefore };
}

/**
 * First submission entry (`POST /drafts/:id/send`).
 * Rejects any caller-supplied `confirmationId`.
 */
export function submitDraftSend(db, {
  accountId,
  draftId,
  expectedRevision,
  expectedDigest,
  idempotencyKey,
  confirmationId,
  policy,
  nowMs = Date.now(),
}) {
  if (confirmationId !== undefined) {
    throw new MailError('INVALID_INPUT', { details: { field: 'confirmationId' } });
  }
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedRevision' } });
  }
  if (typeof expectedDigest !== 'string' || !expectedDigest.startsWith('sha256:')) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedDigest' } });
  }
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '' || idempotencyKey.length > 128) {
    throw new MailError('INVALID_INPUT', { details: { field: 'idempotencyKey' } });
  }

  const nowIso = toIsoUtc(nowMs);
  const outcome = withImmediateTransaction(db, () => {
    const existingByKey = db.prepare(
      'SELECT job_id, draft_id, digest, state, cancel_before FROM mail_send_job WHERE account_id = ? AND idempotency_key = ?',
    ).get(accountId, idempotencyKey);
    if (existingByKey) {
      if (existingByKey.draft_id !== draftId || existingByKey.digest !== expectedDigest) {
        throw new MailError('STALE_REVISION');
      }
      return {
        kind: 'job',
        sendJobId: existingByKey.job_id,
        state: existingByKey.state,
        cancelBefore: existingByKey.cancel_before ?? null,
      };
    }

    const draft = db.prepare('SELECT * FROM mail_draft WHERE account_id = ? AND draft_id = ?').get(accountId, draftId);
    if (!draft) throw new MailError('NOT_FOUND');
    if (getLockingJobId(db, accountId, draftId) !== null) {
      throw new MailError('STALE_REVISION', { details: { reason: 'draft-locked' } });
    }
    if (draft.state !== 'active' || Number(draft.revision) !== expectedRevision || draft.draft_digest !== expectedDigest) {
      throw new MailError('STALE_REVISION');
    }

    const to = safeParseArray(draft.to_json);
    const cc = safeParseArray(draft.cc_json);
    const bcc = safeParseArray(draft.bcc_json);
    const allRecipients = [...to, ...cc, ...bcc];
    if (allRecipients.length === 0) {
      throw new MailError('INVALID_INPUT', { details: { field: 'to', reason: 'empty' } });
    }

    const protectedPolicy = getProtectedPolicy(db, accountId);
    if (!protectedPolicy.available) {
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'send.gate',
        outcome: 'denied',
        code: 'SAFETY_UNAVAILABLE',
        draftId,
        digest: draft.draft_digest.slice(0, 23),
      });
      return { throwError: new MailError('SAFETY_UNAVAILABLE') };
    }

    const draftAttachments = listDraftAttachments(db, { accountId, draftId, includeBlob: true });
    const dlp = evaluateDraftDlp({
      policy,
      subject: draft.subject,
      text: draft.text_body,
      html: typeof draft.html_body === 'string' ? draft.html_body : '',
      attachments: draftAttachments,
    });

    db.prepare(
      `INSERT INTO mail_dlp_eval (
         id, account_id, draft_id, revision, digest, rule_set_version, outcome, hit_codes_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `dlp_${randomUUID()}`,
      accountId,
      draftId,
      expectedRevision,
      draft.draft_digest,
      dlp.ruleSetVersion ?? 'unavailable',
      dlp.outcome,
      JSON.stringify(dlp.hitCodes),
      nowIso,
    );

    if (dlp.outcome === 'unavailable') {
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'send.dlp',
        outcome: 'denied',
        code: 'SAFETY_UNAVAILABLE',
        draftId,
        digest: draft.draft_digest.slice(0, 23),
        ruleSetVersion: dlp.ruleSetVersion,
      });
      return { throwError: new MailError('SAFETY_UNAVAILABLE') };
    }

    if (dlp.outcome === 'block') {
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'send.dlp',
        outcome: 'blocked',
        code: 'DLP_BLOCKED',
        draftId,
        digest: draft.draft_digest.slice(0, 23),
        count: dlp.hitCodes.length,
        ruleSetVersion: dlp.ruleSetVersion,
      });
      return { throwError: new MailError('DLP_BLOCKED', { details: { ruleIds: dlp.hitCodes } }) };
    }

    const protectedSet = new Set(protectedPolicy.recipients);
    const matchedProtected = allRecipients.filter((addr) => protectedSet.has(String(addr).toLowerCase()));
    const challenges = [];

    if (matchedProtected.length > 0) {
      challenges.push({
        kind: 'protected_recipients',
        matchedAddresses: matchedProtected.map((addr) => safeRedactExcerpt(policy, addr)),
        count: matchedProtected.length,
      });
    }
    if (dlp.outcome === 'confirm_required') {
      challenges.push({
        kind: 'dlp_confirm',
        ruleIds: dlp.hitCodes,
        redactedExcerpts: dlp.confirmFindings.map((f) => f.excerpt),
      });
    }

    if (challenges.length > 0) {
      const confId = `cnf_${randomUUID()}`;
      const expiresAt = toIsoUtc(nowMs + CONFIRMATION_TTL_MS);
      db.prepare(
        `INSERT INTO mail_send_confirmation (
           confirmation_id, account_id, draft_id, revision, digest,
           protected_version, rule_set_version, challenges_json, state, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'valid', ?, ?)`,
      ).run(
        confId,
        accountId,
        draftId,
        expectedRevision,
        draft.draft_digest,
        protectedPolicy.version,
        dlp.ruleSetVersion,
        JSON.stringify(challenges),
        expiresAt,
        nowIso,
      );
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'send.confirmation_created',
        outcome: 'pending',
        draftId,
        digest: draft.draft_digest.slice(0, 23),
        count: challenges.length,
        ruleSetVersion: dlp.ruleSetVersion,
      });
      return {
        kind: 'confirmation',
        confirmationId: confId,
        challenges,
        expiresAt,
      };
    }

    const job = createSendJobRow(db, {
      accountId,
      draftId,
      revision: expectedRevision,
      confirmationId: null,
      idempotencyKey,
      digest: draft.draft_digest,
      ruleSetVersion: dlp.ruleSetVersion,
      protectedVersion: protectedPolicy.version,
      nowMs,
    });
    return { kind: 'job', ...job };
  });
  if (outcome?.throwError) throw outcome.throwError;
  return outcome;
}

/**
 * Sole confirmation consumption entry (`POST /confirmations/:id/confirm`).
 */
export function confirmSend(db, {
  accountId,
  confirmationId,
  expectedDigest,
  idempotencyKey,
  policy,
  nowMs = Date.now(),
}) {
  if (typeof expectedDigest !== 'string' || !expectedDigest.startsWith('sha256:')) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedDigest' } });
  }
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '' || idempotencyKey.length > 128) {
    throw new MailError('INVALID_INPUT', { details: { field: 'idempotencyKey' } });
  }
  const nowIso = toIsoUtc(nowMs);

  const outcome = withImmediateTransaction(db, () => {
    const existingByKey = db.prepare(
      'SELECT job_id, confirmation_id, digest, state, cancel_before FROM mail_send_job WHERE account_id = ? AND idempotency_key = ?',
    ).get(accountId, idempotencyKey);
    if (existingByKey) {
      if (existingByKey.confirmation_id !== confirmationId || existingByKey.digest !== expectedDigest) {
        throw new MailError('CONFIRMATION_STALE');
      }
      return {
        sendJobId: existingByKey.job_id,
        state: existingByKey.state,
        cancelBefore: existingByKey.cancel_before ?? null,
      };
    }

    const conf = db.prepare(
      'SELECT * FROM mail_send_confirmation WHERE account_id = ? AND confirmation_id = ?',
    ).get(accountId, confirmationId);
    if (!conf) throw new MailError('NOT_FOUND');

    if (conf.state !== 'valid') {
      throw new MailError('CONFIRMATION_STALE');
    }
    if (nowMs > Date.parse(conf.expires_at)) {
      db.prepare(
        "UPDATE mail_send_confirmation SET state = 'expired' WHERE account_id = ? AND confirmation_id = ?",
      ).run(accountId, confirmationId);
      return { throwError: new MailError('CONFIRMATION_STALE') };
    }
    if (conf.digest !== expectedDigest) {
      throw new MailError('CONFIRMATION_STALE');
    }

    const draft = db.prepare(
      'SELECT * FROM mail_draft WHERE account_id = ? AND draft_id = ?',
    ).get(accountId, conf.draft_id);
    if (!draft || draft.state !== 'active' || Number(draft.revision) !== Number(conf.revision) || draft.draft_digest !== conf.digest) {
      throw new MailError('CONFIRMATION_STALE');
    }
    if (getLockingJobId(db, accountId, conf.draft_id) !== null) {
      throw new MailError('CONFIRMATION_STALE');
    }

    const protectedPolicy = getProtectedPolicy(db, accountId);
    if (!protectedPolicy.available) throw new MailError('SAFETY_UNAVAILABLE');
    if (protectedPolicy.version !== Number(conf.protected_version)) {
      throw new MailError('CONFIRMATION_STALE');
    }

    const info = readPolicyScanInfo(policy);
    if (!info.available) throw new MailError('SAFETY_UNAVAILABLE');
    if (info.ruleSetVersion !== conf.rule_set_version) {
      throw new MailError('CONFIRMATION_STALE');
    }

    const upd = db.prepare(
      `UPDATE mail_send_confirmation
       SET state = 'consumed'
       WHERE account_id = ? AND confirmation_id = ? AND state = 'valid'`,
    ).run(accountId, confirmationId);
    if (Number(upd.changes ?? 0) !== 1) {
      throw new MailError('CONFIRMATION_STALE');
    }

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'send.confirmation_consumed',
      outcome: 'ok',
      draftId: conf.draft_id,
      digest: conf.digest.slice(0, 23),
      ruleSetVersion: conf.rule_set_version,
    });

    return createSendJobRow(db, {
      accountId,
      draftId: conf.draft_id,
      revision: Number(conf.revision),
      confirmationId,
      idempotencyKey,
      digest: conf.digest,
      ruleSetVersion: conf.rule_set_version,
      protectedVersion: Number(conf.protected_version),
      nowMs,
    });
  });
  if (outcome?.throwError) throw outcome.throwError;
  return outcome;
}

export function cancelConfirmation(db, { accountId, confirmationId, nowIso = toIsoUtc() }) {
  return withImmediateTransaction(db, () => {
    const conf = db.prepare(
      'SELECT state, draft_id, digest FROM mail_send_confirmation WHERE account_id = ? AND confirmation_id = ?',
    ).get(accountId, confirmationId);
    if (!conf) throw new MailError('NOT_FOUND');
    if (conf.state === 'valid') {
      db.prepare(
        "UPDATE mail_send_confirmation SET state = 'cancelled' WHERE account_id = ? AND confirmation_id = ?",
      ).run(accountId, confirmationId);
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'send.confirmation_cancelled',
        outcome: 'ok',
        draftId: conf.draft_id,
        digest: conf.digest.slice(0, 23),
      });
      return { state: 'cancelled' };
    }
    return { state: conf.state };
  });
}
