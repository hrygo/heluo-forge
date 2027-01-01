/**
 * Local attachment cache routes (`/mail/v1/messages/:id/attachments*` and
 * `/mail/v1/attachments/cache/*`).
 *
 * Every preview, download, system open, reveal, and save-as action reads strictly
 * from the account-scoped local attachment repository (`attachmentStore`).
 */
import { createHash } from 'node:crypto';
import {
  buildDocumentPreview,
  decodeTextWithFallback,
  DocumentPreviewError,
} from '../domain/attachment-document-preview.mjs';
import {
  classifyAttachmentPreview,
  INLINE_PREVIEW_MIMES,
  MAX_OFFICE_PREVIEW_BYTES,
  MAX_STRUCTURED_TEXT_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  TEXT_PREVIEW_MIMES,
} from '../domain/attachment-preview.mjs';
import { appendAuditEvent } from '../domain/audit.mjs';
import { renderOfficeAttachmentToPdf } from '../domain/office-kit-preview.mjs';
import {
  buildZipArchiveAsync,
  MAX_ZIP_ARCHIVE_FILES,
  MAX_ZIP_ARCHIVE_TOTAL_BYTES,
  ZipCodecError,
} from '../domain/zip-codec.mjs';

const activeZipExportsByAccount = new Set();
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
  transport = null,
  attachmentStore,
  getOfficeKit = () => null,
  localOnly = false,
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

  // POST /messages/:id/attachments/archive
  const archiveMatch = /^\/messages\/([^/]+)\/attachments\/archive$/u.exec(pathname);
  if (method === 'POST' && archiveMatch) {
    const messageId = safeDecodeParam(archiveMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['attachmentIds']));
    const row = db.prepare(
      'SELECT message_id, spam_state, subject, attachments_json FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row) throw new MailError('NOT_FOUND');
    if (row.spam_state !== 'clean') {
      throw new MailError('INVALID_INPUT', { details: { reason: 'spam-blocked' } });
    }
    const allAttachments = sanitizeAttachmentList(safeJsonArray(row.attachments_json));
    let selected = [];
    if (body.attachmentIds !== undefined) {
      if (!Array.isArray(body.attachmentIds) || body.attachmentIds.length === 0) {
        throw new MailError('INVALID_INPUT', { details: { field: 'attachmentIds' } });
      }
      const seenIds = new Set();
      const byId = new Map(allAttachments.map((att) => [att.id, att]));
      for (const rawId of body.attachmentIds) {
        if (typeof rawId !== 'string' || !rawId || seenIds.has(rawId)) {
          throw new MailError('INVALID_INPUT', { details: { field: 'attachmentIds' } });
        }
        seenIds.add(rawId);
        const found = byId.get(rawId);
        if (!found) throw new MailError('NOT_FOUND');
        selected.push(found);
      }
    } else {
      selected = allAttachments.filter((att) => att.kind !== 'inline');
    }
    if (selected.length < 2) {
      throw new MailError('INVALID_INPUT', { details: { reason: 'insufficient-attachments' } });
    }
    if (selected.length > MAX_ZIP_ARCHIVE_FILES) {
      throw new MailError('INVALID_INPUT', { details: { reason: 'zip-count-limit' } });
    }
    let declaredSum = 0;
    for (const att of selected) {
      if (Number.isFinite(att.byteSize) && att.byteSize > 0) declaredSum += att.byteSize;
    }
    if (declaredSum > MAX_ZIP_ARCHIVE_TOTAL_BYTES) {
      throw new MailError('INVALID_INPUT', { details: { reason: 'zip-size-limit' } });
    }

    const entries = [];
    let actualTotalBytes = 0;
    for (const att of selected) {
      const remainingBytes = MAX_ZIP_ARCHIVE_TOTAL_BYTES - actualTotalBytes;
      if (remainingBytes <= 0) {
        throw new MailError('INVALID_INPUT', { details: { reason: 'zip-size-limit' } });
      }
      let loaded;
      try {
        loaded = await attachmentStore.readAttachmentBuffer({
          accountId,
          messageId,
          attachmentId: att.id,
          maxBytes: remainingBytes,
          priority: 'high',
          localOnly,
        });
      } catch (err) {
        if (err instanceof MailError && err.details?.reason === 'size-limit') {
          throw new MailError('INVALID_INPUT', { details: { reason: 'zip-size-limit' } });
        }
        throw err;
      }
      actualTotalBytes += loaded.byteSize;
      if (actualTotalBytes > MAX_ZIP_ARCHIVE_TOTAL_BYTES) {
        throw new MailError('INVALID_INPUT', { details: { reason: 'zip-size-limit' } });
      }
      entries.push({ name: att.fileName, data: loaded.buffer });
    }

    if (activeZipExportsByAccount.has(accountId)) {
      throw new MailError('RATE_LIMITED', { details: { reason: 'zip-export-in-flight' } });
    }
    let zipBuffer;
    activeZipExportsByAccount.add(accountId);
    try {
      zipBuffer = await buildZipArchiveAsync(entries, { now: new Date(clock()) });
    } catch (err) {
      if (err instanceof ZipCodecError && err.code === 'ZIP_TOO_LARGE') {
        throw new MailError('INVALID_INPUT', { details: { reason: 'zip-size-limit' } });
      }
      throw new MailError('INVALID_INPUT', { details: { reason: 'zip-build-failed' } });
    } finally {
      activeZipExportsByAccount.delete(accountId);
    }

    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'user',
      action: 'attachment.archive',
      outcome: 'ok',
      count: entries.length,
    });
    const cleanSubject = String(row.subject ?? '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\\/\u0000-\u001f\u007f<>:"|?*]/gu, '_')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 48);
    const archiveFileName = cleanSubject ? `${cleanSubject}-打包.zip` : '邮件附件打包.zip';
    res.writeHead(200, {
      'content-type': 'application/zip',
      'content-length': String(zipBuffer.byteLength),
      'content-disposition': buildSafeContentDisposition('attachment', archiveFileName),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'no-store',
    });
    res.end(zipBuffer);
    return true;
  }

  // GET /messages/:id/attachments/:attachmentId/preview
  const previewMatch = /^\/messages\/([^/]+)\/attachments\/([^/]+)\/preview$/u.exec(pathname);
  if (method === 'GET' && previewMatch) {
    const messageId = safeDecodeParam(previewMatch[1]);
    const attachmentId = safeDecodeParam(previewMatch[2]);
    const row = db.prepare(
      'SELECT message_id, spam_state, attachments_json FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row) throw new MailError('NOT_FOUND');
    if (row.spam_state !== 'clean') {
      throw new MailError('INVALID_INPUT', { details: { reason: 'spam-blocked' } });
    }
    const meta = sanitizeAttachmentList(safeJsonArray(row.attachments_json)).find((a) => a.id === attachmentId);
    if (!meta) throw new MailError('NOT_FOUND');
    const classification = classifyAttachmentPreview(meta);
    const previewMode = rawUrl.searchParams.get('mode') === 'high-fidelity' ? 'high-fidelity' : 'fast';
    const officeKit = typeof getOfficeKit === 'function' ? getOfficeKit() : null;
    const highFidelityAvailable = Boolean(officeKit && typeof officeKit.convert === 'function');
    if (classification.requiresOfficeKit || (previewMode === 'high-fidelity' && classification.supportsHighFidelity)) {
      if (!classification.previewable) {
        const reason = classification.reason === 'too_large_for_preview' || classification.reason === 'exceeds_download_limit'
          ? 'too-large-for-preview'
          : 'unsupported-preview-type';
        throw new MailError('INVALID_INPUT', { details: { reason } });
      }
      if (!highFidelityAvailable) {
        throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'office-kit-unavailable' } });
      }
      let loaded;
      try {
        loaded = await attachmentStore.readAttachmentBuffer({
          accountId,
          messageId,
          attachmentId,
          maxBytes: MAX_OFFICE_PREVIEW_BYTES,
          priority: 'high',
          localOnly,
        });
      } catch (err) {
        if (err instanceof MailError && err.details?.reason === 'size-limit') {
          throw new MailError('INVALID_INPUT', { details: { reason: 'too-large-for-preview' } });
        }
        throw err;
      }
      const abortController = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) abortController.abort();
      };
      res.once?.('close', onClose);
      try {
        const digest = createHash('sha256').update(loaded.buffer).digest('hex');
        const rendered = await renderOfficeAttachmentToPdf({
          officeKit,
          accountId,
          messageId,
          attachmentId,
          extension: classification.kind,
          buffer: loaded.buffer,
          version: digest,
          signal: abortController.signal,
        });
        if (abortController.signal.aborted || res.writableEnded) {
          return true;
        }
        appendAuditEvent(db, {
          at: toIsoUtc(clock()),
          accountId,
          actorEvent: 'user',
          action: 'attachment.preview',
          outcome: 'ok',
          count: rendered.pdf.byteLength,
        });
        const baseName = String(meta.fileName || 'preview').replace(/\.[^.]+$/u, '');
        const pdfName = `${baseName || 'preview'}.pdf`;
        res.writeHead(200, {
          'content-type': 'application/pdf',
          'content-length': String(rendered.pdf.byteLength),
          'content-disposition': buildSafeContentDisposition('inline', pdfName),
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
          'content-security-policy': "default-src 'none'; object-src 'self'; style-src 'unsafe-inline'",
          'x-fmail-preview-engine': 'office-kit',
          'x-fmail-missing-fonts': encodeURIComponent(JSON.stringify(rendered.missingFonts)),
        });
        res.end(rendered.pdf);
        return true;
      } catch (err) {
        if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || abortController.signal.aborted || res.writableEnded || res.destroyed) {
          return true;
        }
        throw err;
      } finally {
        res.off?.('close', onClose);
        res.removeListener?.('close', onClose);
      }
    }
    if (classification.kind === 'text' && classification.truncated) {
      const opened = await attachmentStore.acquireReadStream({
        accountId,
        messageId,
        attachmentId,
        priority: 'high',
        localOnly,
      });
      const chunks = [];
      let collected = 0;
      try {
        for await (const chunk of opened.stream) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          const remaining = MAX_TEXT_PREVIEW_BYTES - collected;
          if (remaining <= 0) break;
          if (buf.byteLength >= remaining) {
            chunks.push(buf.subarray(0, remaining));
            collected += remaining;
            opened.stream.destroy?.();
            break;
          }
          chunks.push(buf);
          collected += buf.byteLength;
        }
      } finally {
        opened.stream.destroy?.();
        opened.release();
      }
      let prefixBuf = Buffer.concat(chunks, collected);
      // Avoid bisecting a trailing multi-byte UTF-8 sequence at the 2 MB byte boundary.
      if (prefixBuf.byteLength > 0 && prefixBuf.byteLength >= MAX_TEXT_PREVIEW_BYTES) {
        let trim = 0;
        let idx = prefixBuf.byteLength - 1;
        while (idx >= 0 && trim < 3 && (prefixBuf[idx] & 0b1100_0000) === 0b1000_0000) {
          trim += 1;
          idx -= 1;
        }
        if (idx >= 0) {
          const lead = prefixBuf[idx];
          const expected = (lead & 0b1110_0000) === 0b1100_0000
            ? 2
            : (lead & 0b1111_0000) === 0b1110_0000
              ? 3
              : (lead & 0b1111_1000) === 0b1111_0000
                ? 4
                : 1;
          if (expected > 1 && trim + 1 < expected) {
            prefixBuf = prefixBuf.subarray(0, idx);
          }
        }
      }
      const text = decodeTextWithFallback(prefixBuf);
      appendAuditEvent(db, {
        at: toIsoUtc(clock()),
        accountId,
        actorEvent: 'user',
        action: 'attachment.preview',
        outcome: 'ok',
        count: prefixBuf.byteLength,
      });
      writeJson(res, 200, {
        preview: {
          kind: 'text',
          text,
          truncated: true,
          totalBytes: opened.byteSize,
        },
        fileName: meta.fileName,
        mimeType: opened.mimeType,
        byteSize: opened.byteSize,
      });
      return true;
    }
    const structuredKinds = new Set(['docx', 'xlsx', 'pptx', 'csv', 'markdown']);
    if (!classification.previewable || !structuredKinds.has(classification.kind)) {
      const reason = classification.reason === 'too_large_for_preview' || classification.reason === 'exceeds_download_limit'
        ? 'too-large-for-preview'
        : 'unsupported-preview-type';
      throw new MailError('INVALID_INPUT', { details: { reason } });
    }
    const formatCap = classification.kind === 'docx' || classification.kind === 'xlsx' || classification.kind === 'pptx'
      ? MAX_OFFICE_PREVIEW_BYTES
      : classification.kind === 'csv'
        ? MAX_STRUCTURED_TEXT_PREVIEW_BYTES
        : MAX_TEXT_PREVIEW_BYTES;

    let loaded;
    try {
      loaded = await attachmentStore.readAttachmentBuffer({
        accountId,
        messageId,
        attachmentId,
        maxBytes: formatCap,
        priority: 'high',
        localOnly,
      });
    } catch (err) {
      if (err instanceof MailError && err.details?.reason === 'size-limit') {
        throw new MailError('INVALID_INPUT', { details: { reason: 'too-large-for-preview' } });
      }
      throw err;
    }

    let preview;
    try {
      preview = buildDocumentPreview({
        kind: classification.kind,
        buffer: loaded.buffer,
        fileName: meta.fileName,
        mimeType: loaded.contentType,
      });
    } catch (err) {
      if (err instanceof DocumentPreviewError) {
        throw new MailError('INVALID_INPUT', { details: { reason: err.reason } });
      }
      throw new MailError('INVALID_INPUT', { details: { reason: 'corrupt-document' } });
    }

    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'user',
      action: 'attachment.preview',
      outcome: 'ok',
      count: loaded.byteSize,
    });
    writeJson(res, 200, {
      preview,
      fileName: meta.fileName,
      mimeType: loaded.contentType,
      byteSize: loaded.byteSize,
      ...(classification.supportsHighFidelity ? { highFidelityAvailable } : {}),
    });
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
      localOnly,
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
      localOnly,
      transport,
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
