/**
 * Compose, SendGate, SendJobs, Contacts, Protected Recipients & Settings sub-router.
 */
import { deleteContactBinding, listContactBindings, upsertContactBinding } from '../domain/contact-bindings.mjs';
import { suggestRecipients } from '../domain/contacts-ranking.mjs';
import {
  addDraftAttachment,
  getDraftAttachmentBlob,
  MAX_SINGLE_ATTACHMENT_BYTES,
  removeDraftAttachment,
} from '../domain/draft-attachments.mjs';
import { createDraft, getDraft, listDrafts, reviseDraft, softCancelDraft } from '../domain/drafts.mjs';
import { syncOabContacts } from '../domain/oab-sync.mjs';
import { getProtectedPolicy, resetProtectedPolicy, updateProtectedPolicy } from '../domain/protected-recipients.mjs';
import { ALL_SEND_JOB_STATES, cancelSendJob, getSendJob, listSendJobs, resolveSendJob } from '../domain/send-coordinator.mjs';

const VALID_SEND_JOB_STATE_SET = new Set(ALL_SEND_JOB_STATES);
import { cancelConfirmation, confirmSend, submitDraftSend } from '../domain/send-gate.mjs';
import { reconcileSendJob } from '../domain/sent-reconciler.mjs';
import { getSettings, updateSettings } from '../domain/settings.mjs';
import { readBinaryBody, readHeader } from '../http-utils.mjs';
import { toIsoUtc } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import {
  assertOnlyKeys,
  buildSafeContentDisposition,
  parseNonNegativeIntParam,
  parsePositiveIntParam,
  readJsonBody,
  safeDecodeParam,
  safeJsonArray,
  sanitizeAttachmentList,
  writeJson,
} from './helpers.mjs';

export async function handleComposeSendRoutes({
  req,
  res,
  method,
  pathname,
  rawUrl,
  db,
  accountId,
  identity,
  transport,
  attachmentStore = null,
  coordinator,
  getPolicy,
  clock,
}) {
  // GET /drafts
  if (method === 'GET' && pathname === '/drafts') {
    const state = rawUrl.searchParams.get('state');
    const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 50, min: 1, max: 100, field: 'limit' });
    const cursorRaw = rawUrl.searchParams.get('cursor');
    const cursor = cursorRaw === null ? null : String(parseNonNegativeIntParam(cursorRaw, { fallback: 0, field: 'cursor' }));
    writeJson(res, 200, listDrafts(db, { accountId, state, limit, cursor }));
    return true;
  }

  // POST /drafts
  if (method === 'POST' && pathname === '/drafts') {
    const body = await readJsonBody(req);
    const selfEmails = typeof transport?.getOwnerEmails === 'function'
      ? transport.getOwnerEmails({ accountId })
      : null;
    const created = createDraft(db, {
      accountId,
      employeeScope: identity.employeeScope,
      fromEmail: identity.canonicalEmail,
      selfEmails,
      signatureText: body?.includeSignature === false ? '' : getSettings(db, accountId).signatureText,
      input: body,
      nowIso: toIsoUtc(clock()),
    });
    writeJson(res, 201, created);
    return true;
  }

  // GET / PATCH /drafts/:id
  const draftMatch = /^\/drafts\/([^/]+)$/u.exec(pathname);
  if (method === 'GET' && draftMatch) {
    writeJson(res, 200, getDraft(db, { accountId, draftId: safeDecodeParam(draftMatch[1]) }));
    return true;
  }
  if (method === 'PATCH' && draftMatch) {
    const draftId = safeDecodeParam(draftMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedRevision', 'patch']));
    writeJson(res, 200, reviseDraft(db, {
      accountId,
      employeeScope: identity.employeeScope,
      draftId,
      expectedRevision: body.expectedRevision,
      patch: body.patch,
      nowIso: toIsoUtc(clock()),
    }));
    return true;
  }

  // POST /drafts/:id/cancel
  const draftCancelMatch = /^\/drafts\/([^/]+)\/cancel$/u.exec(pathname);
  if (method === 'POST' && draftCancelMatch) {
    const draftId = safeDecodeParam(draftCancelMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedRevision']));
    writeJson(res, 200, softCancelDraft(db, {
      accountId,
      draftId,
      expectedRevision: body.expectedRevision,
      nowIso: toIsoUtc(clock()),
    }));
    return true;
  }

  // POST /drafts/:id/attachments/from-message (forward clean source attachment)
  const draftAttFromMsgMatch = /^\/drafts\/([^/]+)\/attachments\/from-message$/u.exec(pathname);
  if (method === 'POST' && draftAttFromMsgMatch) {
    const draftId = safeDecodeParam(draftAttFromMsgMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedRevision', 'sourceMessageId', 'sourceAttachmentId']));
    const sourceMessageId = typeof body.sourceMessageId === 'string' ? body.sourceMessageId.trim() : '';
    const sourceAttachmentId = typeof body.sourceAttachmentId === 'string' ? body.sourceAttachmentId.trim() : '';
    if (!sourceMessageId || !sourceAttachmentId) {
      throw new MailError('INVALID_INPUT', { details: { field: 'sourceAttachmentId' } });
    }
    const msgRow = db.prepare(
      'SELECT message_id, server_mid, spam_state, attachments_json FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, sourceMessageId);
    if (!msgRow) throw new MailError('NOT_FOUND');
    if (msgRow.spam_state !== 'clean') {
      throw new MailError('INVALID_INPUT', { details: { field: 'sourceMessageId', reason: 'spam-blocked' } });
    }
    const meta = sanitizeAttachmentList(safeJsonArray(msgRow.attachments_json))
      .find((item) => item.id === sourceAttachmentId);
    if (!meta) throw new MailError('NOT_FOUND');
    let dl;
    if (attachmentStore && typeof attachmentStore.readAttachmentBuffer === 'function') {
      dl = await attachmentStore.readAttachmentBuffer({
        accountId,
        messageId: msgRow.message_id,
        attachmentId: meta.id,
        maxBytes: MAX_SINGLE_ATTACHMENT_BYTES,
        priority: 'high',
      });
    } else {
      if (typeof transport?.downloadAttachment !== 'function') {
        throw new MailError('TRANSPORT_UNAVAILABLE');
      }
      dl = await transport.downloadAttachment({
        accountId,
        serverMid: msgRow.server_mid,
        attachmentId: meta.id,
      });
    }
    const added = addDraftAttachment(db, {
      accountId,
      employeeScope: identity.employeeScope,
      draftId,
      expectedRevision: body.expectedRevision,
      fileName: meta.fileName,
      mimeType: dl?.contentType || meta.mimeType,
      buffer: dl.buffer,
      sourceKind: 'forward_source',
      sourceMessageId: msgRow.message_id,
      sourceAttachmentId: meta.id,
      nowIso: toIsoUtc(clock()),
    });
    writeJson(res, 201, added);
    return true;
  }

  // POST /drafts/:id/attachments (raw binary upload)
  const draftAttsMatch = /^\/drafts\/([^/]+)\/attachments$/u.exec(pathname);
  if (method === 'POST' && draftAttsMatch) {
    const draftId = safeDecodeParam(draftAttsMatch[1]);
    const expectedRevision = parsePositiveIntParam(rawUrl.searchParams.get('expectedRevision'), {
      fallback: 0,
      min: 1,
      max: 1_000_000,
      field: 'expectedRevision',
    });
    const rawFileName = readHeader(req, 'x-fmail-filename');
    const fileName = safeDecodeParam(rawFileName);
    const mimeType = readHeader(req, 'x-fmail-mime') || 'application/octet-stream';
    const buffer = await readBinaryBody(req);
    const added = addDraftAttachment(db, {
      accountId,
      employeeScope: identity.employeeScope,
      draftId,
      expectedRevision,
      fileName,
      mimeType,
      buffer,
      sourceKind: 'upload',
      nowIso: toIsoUtc(clock()),
    });
    writeJson(res, 201, added);
    return true;
  }

  // GET /drafts/:id/attachments/:attachmentId/download
  const draftAttDlMatch = /^\/drafts\/([^/]+)\/attachments\/([^/]+)\/download$/u.exec(pathname);
  if (method === 'GET' && draftAttDlMatch) {
    const draftId = safeDecodeParam(draftAttDlMatch[1]);
    const attachmentId = safeDecodeParam(draftAttDlMatch[2]);
    const blob = getDraftAttachmentBlob(db, { accountId, draftId, attachmentId });
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': String(blob.buffer.byteLength),
      'content-disposition': buildSafeContentDisposition('attachment', blob.fileName),
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    });
    res.end(blob.buffer);
    return true;
  }

  // DELETE /drafts/:id/attachments/:attachmentId
  const draftAttDelMatch = /^\/drafts\/([^/]+)\/attachments\/([^/]+)$/u.exec(pathname);
  if (method === 'DELETE' && draftAttDelMatch) {
    const draftId = safeDecodeParam(draftAttDelMatch[1]);
    const attachmentId = safeDecodeParam(draftAttDelMatch[2]);
    const expectedRevision = parsePositiveIntParam(rawUrl.searchParams.get('expectedRevision'), {
      fallback: 0,
      min: 1,
      max: 1_000_000,
      field: 'expectedRevision',
    });
    writeJson(res, 200, removeDraftAttachment(db, {
      accountId,
      employeeScope: identity.employeeScope,
      draftId,
      attachmentId,
      expectedRevision,
      nowIso: toIsoUtc(clock()),
    }));
    return true;
  }

  // POST /drafts/:id/send
  const draftSendMatch = /^\/drafts\/([^/]+)\/send$/u.exec(pathname);
  if (method === 'POST' && draftSendMatch) {
    const draftId = safeDecodeParam(draftSendMatch[1]);
    const body = await readJsonBody(req);
    if (Object.hasOwn(body, 'confirmationId')) {
      throw new MailError('INVALID_INPUT', { details: { field: 'confirmationId' } });
    }
    assertOnlyKeys(body, new Set(['expectedRevision', 'expectedDigest', 'idempotencyKey']));
    const result = submitDraftSend(db, {
      accountId,
      draftId,
      expectedRevision: body.expectedRevision,
      expectedDigest: body.expectedDigest,
      idempotencyKey: body.idempotencyKey,
      confirmationId: undefined,
      policy: typeof getPolicy === 'function' ? getPolicy() : null,
      nowMs: clock(),
    });
    if (result.kind === 'job') {
      coordinator?.scheduleJob?.({ accountId, jobId: result.sendJobId, cancelBefore: result.cancelBefore });
    }
    writeJson(res, result.kind === 'confirmation' ? 200 : 202, result);
    return true;
  }

  // POST /confirmations/:id/confirm
  const confConfirmMatch = /^\/confirmations\/([^/]+)\/confirm$/u.exec(pathname);
  if (method === 'POST' && confConfirmMatch) {
    const confirmationId = safeDecodeParam(confConfirmMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedDigest', 'idempotencyKey']));
    const job = confirmSend(db, {
      accountId,
      confirmationId,
      expectedDigest: body.expectedDigest,
      idempotencyKey: body.idempotencyKey,
      policy: typeof getPolicy === 'function' ? getPolicy() : null,
      nowMs: clock(),
    });
    coordinator?.scheduleJob?.({ accountId, jobId: job.sendJobId, cancelBefore: job.cancelBefore });
    writeJson(res, 202, job);
    return true;
  }

  // POST /confirmations/:id/cancel
  const confCancelMatch = /^\/confirmations\/([^/]+)\/cancel$/u.exec(pathname);
  if (method === 'POST' && confCancelMatch) {
    const confirmationId = safeDecodeParam(confCancelMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    writeJson(res, 200, cancelConfirmation(db, { accountId, confirmationId, nowIso: toIsoUtc(clock()) }));
    return true;
  }

  // GET /send-jobs
  if (method === 'GET' && pathname === '/send-jobs') {
    const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 50, min: 1, max: 100, field: 'limit' });
    const cursorRaw = rawUrl.searchParams.get('cursor');
    const cursor = cursorRaw === null ? null : String(parseNonNegativeIntParam(cursorRaw, { fallback: 0, field: 'cursor' }));
    const stateRaw = rawUrl.searchParams.get('state');
    const state = typeof stateRaw === 'string' && stateRaw !== '' ? stateRaw : null;
    if (state !== null && !VALID_SEND_JOB_STATE_SET.has(state)) {
      throw new MailError('INVALID_INPUT', { details: { field: 'state' } });
    }
    const activeOnlyParam = rawUrl.searchParams.get('activeOnly');
    const activeOnly = activeOnlyParam === '1' || activeOnlyParam === 'true';
    writeJson(res, 200, listSendJobs(db, {
      accountId,
      state,
      activeOnly,
      limit,
      cursor,
    }));
    return true;
  }

  // GET /send-jobs/:id
  const jobMatch = /^\/send-jobs\/([^/]+)$/u.exec(pathname);
  if (method === 'GET' && jobMatch) {
    const jobId = safeDecodeParam(jobMatch[1]);
    const snapshot = getSendJob(db, { accountId, jobId });
    if (snapshot.state === 'pending_undo' || snapshot.state === 'ready') {
      coordinator?.scheduleJob?.({ accountId, jobId, cancelBefore: snapshot.cancelBefore });
    }
    writeJson(res, snapshot.state === 'sent_unknown' ? 202 : 200, snapshot);
    return true;
  }

  // POST /send-jobs/:id/cancel
  const jobCancelMatch = /^\/send-jobs\/([^/]+)\/cancel$/u.exec(pathname);
  if (method === 'POST' && jobCancelMatch) {
    const jobId = safeDecodeParam(jobCancelMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    const cancelled = cancelSendJob(db, { accountId, jobId, clock });
    coordinator?.cancelScheduledJob?.(jobId);
    writeJson(res, 200, cancelled);
    return true;
  }

  // POST /send-jobs/:id/reconcile
  const jobReconcileMatch = /^\/send-jobs\/([^/]+)\/reconcile$/u.exec(pathname);
  if (method === 'POST' && jobReconcileMatch) {
    const jobId = safeDecodeParam(jobReconcileMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    const result = await reconcileSendJob({ db, accountId, jobId, transport, clock });
    writeJson(res, result.state === 'sent_unknown' ? 202 : 200, result);
    return true;
  }

  // POST /send-jobs/:id/resolve
  const jobResolveMatch = /^\/send-jobs\/([^/]+)\/resolve$/u.exec(pathname);
  if (method === 'POST' && jobResolveMatch) {
    const jobId = safeDecodeParam(jobResolveMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['resolution', 'confirm']));
    const result = resolveSendJob(db, {
      accountId,
      jobId,
      resolution: body.resolution,
      confirm: body.confirm,
      clock,
    });
    coordinator?.cancelScheduledJob?.(jobId);
    writeJson(res, 200, result);
    return true;
  }

  // GET /contacts/suggest
  if (method === 'GET' && pathname === '/contacts/suggest') {
    const query = rawUrl.searchParams.get('query') ?? '';
    const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 20, min: 1, max: 50, field: 'limit' });
    const contextRaw = rawUrl.searchParams.get('context') ?? '';
    const context = contextRaw ? contextRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const selfEmails = typeof transport?.getOwnerEmails === 'function'
      ? transport.getOwnerEmails({ accountId })
      : null;
    const result = suggestRecipients(db, {
      accountId,
      selfEmail: identity.canonicalEmail,
      selfEmails,
      query,
      limit,
      context,
      nowMs: clock(),
    });
    writeJson(res, 200, result, { 'cache-control': 'no-store' });
    return true;
  }

  // Contact bindings CRUD
  if (method === 'GET' && pathname === '/contact-bindings') {
    writeJson(res, 200, { bindings: listContactBindings(db, accountId) });
    return true;
  }
  if (method === 'PUT' && pathname === '/contact-bindings') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['displayName', 'email']));
    writeJson(res, 200, upsertContactBinding(db, {
      accountId,
      displayName: body.displayName,
      email: body.email,
      nowIso: toIsoUtc(clock()),
    }));
    return true;
  }
  const bindingDelMatch = /^\/contact-bindings\/([^/]+)$/u.exec(pathname);
  if (method === 'DELETE' && bindingDelMatch) {
    writeJson(res, 200, deleteContactBinding(db, {
      accountId,
      normalizedName: safeDecodeParam(bindingDelMatch[1]),
      nowIso: toIsoUtc(clock()),
    }));
    return true;
  }

  // POST /contacts/oab/sync
  if (method === 'POST' && pathname === '/contacts/oab/sync') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    const resOab = await syncOabContacts({ db, accountId, transport, nowIso: toIsoUtc(clock()) });
    if (!resOab.started) {
      throw new MailError(resOab.code === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'TRANSPORT_UNAVAILABLE');
    }
    writeJson(res, 200, resOab);
    return true;
  }

  // Protected recipients
  if (method === 'GET' && pathname === '/protected-recipients') {
    writeJson(res, 200, getProtectedPolicy(db, accountId));
    return true;
  }
  if (method === 'PUT' && pathname === '/protected-recipients') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion', 'recipients']));
    writeJson(res, 200, updateProtectedPolicy(db, {
      accountId,
      expectedVersion: body.expectedVersion,
      recipients: body.recipients,
      nowIso: toIsoUtc(clock()),
    }));
    return true;
  }
  if (method === 'POST' && pathname === '/protected-recipients/reset') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['confirm']));
    writeJson(res, 200, resetProtectedPolicy(db, {
      accountId,
      confirm: body.confirm,
      nowIso: toIsoUtc(clock()),
    }));
    return true;
  }

  // Settings
  if (method === 'GET' && pathname === '/settings') {
    writeJson(res, 200, getSettings(db, accountId));
    return true;
  }
  if (method === 'PATCH' && pathname === '/settings') {
    const body = await readJsonBody(req);
    writeJson(res, 200, updateSettings(db, { accountId, patch: body, nowIso: toIsoUtc(clock()) }));
    return true;
  }

  return false;
}
