/**
 * Local attachment cache routes (`/mail/v1/messages/:id/attachments*` and
 * `/mail/v1/attachments/cache/*`).
 *
 * Every preview, download, system open, reveal, and save-as action reads strictly
 * from the account-scoped local attachment repository (`attachmentStore`).
 */
import { appendAuditEvent } from '../domain/audit.mjs';
import {
  INLINE_PREVIEW_MIMES,
  MAX_TEXT_PREVIEW_BYTES,
  TEXT_PREVIEW_MIMES,
} from '../domain/attachment-preview.mjs';
import { toIsoUtc } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import {
  assertOnlyKeys,
  buildSafeContentDisposition,
  readJsonBody,
  safeDecodeParam,
  safeJsonArray,
  sanitizeAttachmentList,
  writeJson,
} from './helpers.mjs';

function streamLocalAttachmentResponse(res, { stream, byteSize, mimeType, fileName, inline, release }) {
  // Trust `mimeType` strictly as computed by `attachmentStore` (magic-byte sniff +
  // active-markup downgrade to `application/octet-stream`); never re-infer from extension.
  const safeCandidate = String(mimeType ?? 'application/octet-stream').split(';', 1)[0].trim().toLowerCase();
  const isTextPreview = TEXT_PREVIEW_MIMES.has(safeCandidate);
  const withinInlineBudget = !isTextPreview || byteSize <= MAX_TEXT_PREVIEW_BYTES;
  const allowInline = inline && withinInlineBudget && INLINE_PREVIEW_MIMES.has(safeCandidate);
  const safeMime = allowInline ? safeCandidate : 'application/octet-stream';
  const emitTextCharset = allowInline && isTextPreview;
  const headers = {
    'content-type': emitTextCharset ? `${safeMime}; charset=utf-8` : safeMime,
    'content-length': String(byteSize),
    'content-disposition': buildSafeContentDisposition(allowInline ? 'inline' : 'attachment', fileName),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  };
  if (safeMime !== 'application/pdf') {
    headers['content-security-policy'] = "sandbox; default-src 'none'";
  }
  res.writeHead(200, headers);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    release();
  };
  res.once?.('close', cleanup);
  res.once?.('finish', cleanup);
  stream.once('error', () => {
    cleanup();
    try {
      res.destroy?.();
    } catch {
      // Ignore socket close failures.
    }
  });
  stream.pipe(res);
}

export async function handleAttachmentCacheRoutes({
  req,
  res,
  method,
  pathname,
  rawUrl,
  db,
  accountId,
  attachmentStore,
  clock,
}) {
  if (!attachmentStore) return false;

  // GET /attachments/cache/stats
  if (method === 'GET' && pathname === '/attachments/cache/stats') {
    writeJson(res, 200, attachmentStore.getAccountCacheStats(accountId));
    return true;
  }

  // POST /attachments/cache/clear
  if (method === 'POST' && pathname === '/attachments/cache/clear') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['confirm']));
    if (body.confirm !== true) {
      throw new MailError('INVALID_INPUT', { details: { field: 'confirm' } });
    }
    const cleared = attachmentStore.clearAccountCache(accountId);
    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'user',
      action: 'attachment.cache_clear',
      outcome: 'ok',
      count: cleared.clearedCount,
    });
    writeJson(res, 200, {
      ...cleared,
      stats: attachmentStore.getAccountCacheStats(accountId),
    });
    return true;
  }

  // GET /messages/:id/attachments
  const listMatch = /^\/messages\/([^/]+)\/attachments$/u.exec(pathname);
  if (method === 'GET' && listMatch) {
    const messageId = safeDecodeParam(listMatch[1]);
    const row = db.prepare(
      'SELECT message_id, spam_state, attachments_json FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row) throw new MailError('NOT_FOUND');
    const attachments = sanitizeAttachmentList(safeJsonArray(row.attachments_json));
    if (row.spam_state !== 'clean') {
      writeJson(res, 200, { attachments: [], spamBlocked: true });
      return true;
    }
    writeJson(res, 200, {
      attachments: attachmentStore.getMessageAttachmentsWithCache({
        accountId,
        messageId,
        attachments,
      }),
      spamBlocked: false,
    });
    return true;
  }

  // POST /messages/:id/attachments/:attachmentId/prepare
  const prepMatch = /^\/messages\/([^/]+)\/attachments\/([^/]+)\/prepare$/u.exec(pathname);
  if (method === 'POST' && prepMatch) {
    const messageId = safeDecodeParam(prepMatch[1]);
    const attachmentId = safeDecodeParam(prepMatch[2]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['wait']));
    if (body.wait !== undefined && typeof body.wait !== 'boolean') {
      throw new MailError('INVALID_INPUT', { details: { field: 'wait' } });
    }
    const wait = body.wait !== false;
    const outcome = await attachmentStore.prepareAttachment({
      accountId,
      messageId,
      attachmentId,
      priority: 'high',
      wait,
    });
    const row = db.prepare(
      'SELECT attachments_json FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    const meta = sanitizeAttachmentList(safeJsonArray(row?.attachments_json)).find((a) => a.id === attachmentId);
    writeJson(res, outcome.ready ? 200 : 202, {
      attachment: {
        ...(meta ?? { id: attachmentId, fileName: outcome.fileName }),
        cache: outcome.cache,
      },
    });
    return true;
  }

  // POST /messages/:id/attachments/:attachmentId/cancel
  const cancelMatch = /^\/messages\/([^/]+)\/attachments\/([^/]+)\/cancel$/u.exec(pathname);
  if (method === 'POST' && cancelMatch) {
    const messageId = safeDecodeParam(cancelMatch[1]);
    const attachmentId = safeDecodeParam(cancelMatch[2]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    writeJson(res, 200, attachmentStore.cancelDownload({ accountId, messageId, attachmentId }));
    return true;
  }

  // GET /messages/:id/attachments/:attachmentId/download
  const dlMatch = /^\/messages\/([^/]+)\/attachments\/([^/]+)\/download$/u.exec(pathname);
  if (method === 'GET' && dlMatch) {
    const messageId = safeDecodeParam(dlMatch[1]);
    const attachmentId = safeDecodeParam(dlMatch[2]);
    const inline = rawUrl.searchParams.get('inline') === '1';
    const lease = await attachmentStore.acquireReadStream({
      accountId,
      messageId,
      attachmentId,
      priority: 'high',
    });
    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'user',
      action: 'attachment.download',
      outcome: 'ok',
      count: lease.byteSize,
    });
    streamLocalAttachmentResponse(res, {
      stream: lease.stream,
      byteSize: lease.byteSize,
      mimeType: lease.mimeType,
      fileName: lease.fileName,
      inline,
      release: lease.release,
    });
    return true;
  }

  // POST /messages/:id/attachments/:attachmentId/open | /reveal | /save-as
  const actionMatch = /^\/messages\/([^/]+)\/attachments\/([^/]+)\/(open|reveal|save-as)$/u.exec(pathname);
  if (method === 'POST' && actionMatch) {
    const messageId = safeDecodeParam(actionMatch[1]);
    const attachmentId = safeDecodeParam(actionMatch[2]);
    const action = actionMatch[3];
    const body = await readJsonBody(req);
    if (action === 'open') {
      assertOnlyKeys(body, new Set(['confirmDangerous']));
      if (body.confirmDangerous !== undefined && typeof body.confirmDangerous !== 'boolean') {
        throw new MailError('INVALID_INPUT', { details: { field: 'confirmDangerous' } });
      }
    } else {
      assertOnlyKeys(body, new Set());
    }
    const result = await attachmentStore.performNativeFileAction({
      accountId,
      messageId,
      attachmentId,
      action,
      confirmDangerous: body.confirmDangerous === true,
    });
    if (action !== 'save-as' || result.cancelled !== true) {
      const auditAction = action === 'save-as' ? 'attachment.save_as' : `attachment.${action}`;
      appendAuditEvent(db, {
        at: toIsoUtc(clock()),
        accountId,
        actorEvent: 'user',
        action: auditAction,
        outcome: 'ok',
      });
    }
    writeJson(res, 200, result);
    return true;
  }

  return false;
}
