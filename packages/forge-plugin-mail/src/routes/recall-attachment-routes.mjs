/**
 * Safe binary attachment download & human-approved post-send recall sub-router.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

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

const MAX_REMOTE_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_REMOTE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/avif',
]);

export function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp ?? '').trim().toLowerCase();
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(ip.slice(7));
  }
  const family = isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true;
    if (ip.startsWith('ff')) return true;
    return false;
  }
  return true;
}

async function assertSafeRemoteImageUrl(rawUrl, lookupFn = dnsLookup) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '' || rawUrl.length > 2048) {
    throw new MailError('INVALID_INPUT', { details: { field: 'url' } });
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new MailError('INVALID_INPUT', { details: { field: 'url' } });
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username !== '' || parsed.password !== '') {
    throw new MailError('INVALID_INPUT', { details: { field: 'url' } });
  }
  if (parsed.port !== '' && parsed.port !== '80' && parsed.port !== '443') {
    throw new MailError('INVALID_INPUT', { details: { field: 'url' } });
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, '');
  if (
    !hostname
    || hostname === 'localhost'
    || hostname === 'ip6-localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')
    || hostname.endsWith('.arpa')
  ) {
    throw new MailError('INVALID_INPUT', { details: { reason: 'remote-image-blocked' } });
  }
  if (isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new MailError('INVALID_INPUT', { details: { reason: 'remote-image-blocked' } });
    }
    return parsed;
  }
  let records;
  try {
    records = await lookupFn(hostname, { all: true, verbatim: true });
  } catch {
    throw new MailError('TRANSPORT_UNAVAILABLE');
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new MailError('TRANSPORT_UNAVAILABLE');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec?.address)) {
      throw new MailError('INVALID_INPUT', { details: { reason: 'remote-image-blocked' } });
    }
  }
  return parsed;
}

export async function handleRecallAttachmentRoutes({
  req,
  res,
  method,
  pathname,
  rawUrl,
  db,
  accountId,
  transport,
  remoteImageFetch = globalThis.fetch,
  remoteImageLookup = dnsLookup,
  clock,
}) {
  // GET /messages/:id/remote-image?url=... (opt-in SSRF-guarded raster image proxy for clean mail only)
  const remoteImgMatch = /^\/messages\/([^/]+)\/remote-image$/u.exec(pathname);
  if (method === 'GET' && remoteImgMatch) {
    const messageId = safeDecodeParam(remoteImgMatch[1]);
    const row = db.prepare(
      'SELECT message_id, spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row) throw new MailError('NOT_FOUND');
    if (row.spam_state !== 'clean') {
      throw new MailError('INVALID_INPUT', { details: { reason: 'spam-blocked' } });
    }
    const MAX_REDIRECTS = 3;
    const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
    // Note: DNS lookup runs immediately before fetch (personal desktop client scale);
    // each redirect hop re-validates protocol, port, hostname, literal IP, and DNS.
    let currentUrl = await assertSafeRemoteImageUrl(rawUrl.searchParams.get('url') ?? '', remoteImageLookup);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    timer.unref?.();
    let upstream;
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        try {
          upstream = await remoteImageFetch(currentUrl.href, {
            method: 'GET',
            redirect: 'manual',
            referrerPolicy: 'no-referrer',
            signal: controller.signal,
          });
        } catch {
          throw new MailError('TRANSPORT_UNAVAILABLE');
        }
        if (upstream && REDIRECT_STATUSES.has(upstream.status)) {
          const location = upstream.headers?.get?.('location') ?? '';
          await upstream.body?.cancel?.();
          if (!location || hop >= MAX_REDIRECTS) {
            throw new MailError('TRANSPORT_UNAVAILABLE');
          }
          let nextHref;
          try {
            nextHref = new URL(location, currentUrl).href;
          } catch {
            throw new MailError('INVALID_INPUT', { details: { reason: 'remote-image-blocked' } });
          }
          currentUrl = await assertSafeRemoteImageUrl(nextHref, remoteImageLookup);
          continue;
        }
        break;
      }
      if (!upstream || upstream.status < 200 || upstream.status >= 300) {
        throw new MailError('TRANSPORT_UNAVAILABLE');
      }
      const baseMime = String(upstream.headers?.get?.('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
      if (!ALLOWED_REMOTE_IMAGE_MIMES.has(baseMime)) {
        throw new MailError('INVALID_INPUT', { details: { reason: 'remote-image-type-blocked' } });
      }
      const reader = upstream.body?.getReader?.();
      let buffer;
      if (reader) {
        const chunks = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
          total += chunk.byteLength;
          if (total > MAX_REMOTE_IMAGE_BYTES) {
            await reader.cancel?.();
            throw new MailError('INVALID_INPUT', { details: { reason: 'remote-image-too-large' } });
          }
          chunks.push(chunk);
        }
        buffer = Buffer.concat(chunks, total);
      } else {
        const ab = await upstream.arrayBuffer();
        if (ab.byteLength > MAX_REMOTE_IMAGE_BYTES) {
          throw new MailError('INVALID_INPUT', { details: { reason: 'remote-image-too-large' } });
        }
        buffer = Buffer.from(ab);
      }
      res.writeHead(200, {
        'content-type': baseMime,
        'content-length': String(buffer.byteLength),
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=300',
        'content-security-policy': "sandbox; default-src 'none'",
      });
      res.end(buffer);
      return true;
    } finally {
      clearTimeout(timer);
    }
  }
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
