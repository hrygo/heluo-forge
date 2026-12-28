/**
 * Safe binary attachment download & human-approved post-send recall sub-router.
 */
import { appendAuditEvent } from '../domain/audit.mjs';
import {
  cancelRecallRequest,
  confirmRecallRequest,
  createRecallRequest,
  listRecallRequests,
} from '../domain/recall.mjs';
import { toIsoUtc } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import {
  assertOnlyKeys,
  parsePositiveIntParam,
  readJsonBody,
  safeDecodeParam,
  safeJsonArray,
  sanitizeAttachmentList,
  writeBinaryAttachment,
  writeJson,
} from './helpers.mjs';

export async function handleRecallAttachmentRoutes({
  req,
  res,
  method,
  pathname,
  rawUrl,
  db,
  accountId,
  transport,
  clock,
}) {
  // GET /messages/:id/attachments/:attachmentId/download
  const attMatch = /^\/messages\/([^/]+)\/attachments\/([^/]+)\/download$/u.exec(pathname);
  if (method === 'GET' && attMatch) {
    const messageId = safeDecodeParam(attMatch[1]);
    const attachmentId = safeDecodeParam(attMatch[2]);
    const inline = rawUrl.searchParams.get('inline') === '1';

    const row = db.prepare(
      'SELECT message_id, server_mid, spam_state, attachments_json FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row) throw new MailError('NOT_FOUND');
    if (row.spam_state !== 'clean') {
      throw new MailError('INVALID_INPUT', { details: { reason: 'spam-blocked' } });
    }
    const attachments = sanitizeAttachmentList(safeJsonArray(row.attachments_json));
    const meta = attachments.find((a) => a.id === attachmentId);
    if (!meta) throw new MailError('NOT_FOUND');

    if (
      !transport?.capabilities?.available
      || !transport?.capabilities?.supportsAttachmentDownload
      || typeof transport.downloadAttachment !== 'function'
    ) {
      throw new MailError('TRANSPORT_UNAVAILABLE');
    }

    const fetched = await transport.downloadAttachment({
      accountId,
      serverMid: row.server_mid,
      attachmentId: meta.id,
      kind: meta.kind,
    });
    const buffer = Buffer.isBuffer(fetched?.buffer) ? fetched.buffer : Buffer.from(fetched?.buffer ?? []);
    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'user',
      action: 'attachment.download',
      outcome: 'ok',
      count: buffer.byteLength,
    });
    writeBinaryAttachment(res, {
      buffer,
      contentType: fetched?.contentType || meta.mimeType,
      fileName: meta.fileName,
      inline,
    });
    return true;
  }

  // GET /recall-requests
  if (method === 'GET' && pathname === '/recall-requests') {
    const messageId = rawUrl.searchParams.get('messageId') || null;
    const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 20, min: 1, max: 100, field: 'limit' });
    writeJson(res, 200, { items: listRecallRequests(db, { accountId, messageId, limit }) });
    return true;
  }

  // POST /messages/:id/recall-requests
  const recallCreateMatch = /^\/messages\/([^/]+)\/recall-requests$/u.exec(pathname);
  if (method === 'POST' && recallCreateMatch) {
    const messageId = safeDecodeParam(recallCreateMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    const created = createRecallRequest(db, { accountId, messageId, clock });
    writeJson(res, 201, created);
    return true;
  }

  // POST /recall-requests/:id/confirm
  const recallConfirmMatch = /^\/recall-requests\/([^/]+)\/confirm$/u.exec(pathname);
  if (method === 'POST' && recallConfirmMatch) {
    const recallId = safeDecodeParam(recallConfirmMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    const settled = await confirmRecallRequest(db, { accountId, recallId, transport, clock });
    writeJson(res, settled.state === 'recall_unverified' ? 202 : 200, settled);
    return true;
  }

  // POST /recall-requests/:id/cancel
  const recallCancelMatch = /^\/recall-requests\/([^/]+)\/cancel$/u.exec(pathname);
  if (method === 'POST' && recallCancelMatch) {
    const recallId = safeDecodeParam(recallCancelMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    writeJson(res, 200, cancelRecallRequest(db, { accountId, recallId, clock }));
    return true;
  }

  return false;
}
