/**
 * Safe binary attachment download & human-approved post-send recall sub-router.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

import { handleAttachmentCacheRoutes } from './attachment-cache-routes.mjs';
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

const remoteImageBlockedError = () => new MailError('INVALID_INPUT', { details: { reason: 'remote-image-blocked' } });

function parseIpv6Hextets(rawIp) {
  const ip = String(rawIp ?? '').trim().toLowerCase();
  if (!ip || ip.includes('%')) return null;
  let working = ip;
  let ipv4Tail = null;
  const lastColon = working.lastIndexOf(':');
  if (lastColon >= 0 && working.includes('.')) {
    const tail = working.slice(lastColon + 1);
    if (isIP(tail) !== 4) return null;
    const octets = tail.split('.').map((n) => Number.parseInt(n, 10));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    ipv4Tail = [((octets[0] << 8) | octets[1]) >>> 0, ((octets[2] << 8) | octets[3]) >>> 0];
    working = `${working.slice(0, lastColon)}:0:0`;
  }
  const halves = working.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const totalParts = left.length + right.length;
  if (halves.length === 1 && totalParts !== 8) return null;
  if (halves.length === 2 && totalParts >= 8) return null;
  const missing = halves.length === 2 ? 8 - totalParts : 0;
  const full = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (full.length !== 8) return null;
  const hextets = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/u.test(part)) return null;
    hextets.push(Number.parseInt(part, 16));
  }
  if (ipv4Tail) {
    hextets[6] = ipv4Tail[0];
    hextets[7] = ipv4Tail[1];
  }
  return hextets;
}

export function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp ?? '').trim().toLowerCase();
  if (!ip || ip.includes('%')) return true;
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
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    const h = parseIpv6Hextets(ip);
    if (!h) return true;
    // IPv4-mapped IPv6 (::ffff:a.b.c.d / ::ffff:xxxx:yyyy) delegates to IPv4 rules.
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
      const a = (h[6] >>> 8) & 0xff;
      const b = h[6] & 0xff;
      const c = (h[7] >>> 8) & 0xff;
      const d = h[7] & 0xff;
      return isPrivateOrReservedIp(`${a}.${b}.${c}.${d}`);
    }
    // Strictly allow only IPv6 global unicast 2000::/3 (blocks ::, ::1, ::127.0.0.1, NAT64 64:ff9b::/96,
    // ULA fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8, etc.).
    if ((h[0] & 0xe000) !== 0x2000) return true;
    // Block IANA special-purpose ranges inside 2000::/3.
    if (h[0] === 0x2001 && h[1] === 0x0000) return true; // Teredo
    if (h[0] === 0x2001 && h[1] === 0x0002 && h[2] === 0x0000) return true; // Benchmarking
    if (h[0] === 0x2001 && (h[1] & 0xfff0) === 0x0010) return true; // ORCHID
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true; // Documentation (RFC 3849)
    if (h[0] === 0x3fff && (h[1] & 0xf000) === 0x0000) return true; // Documentation (RFC 9637)
    if (h[0] === 0x2002) return true; // 6to4
    return false;
  }
  return true;
}

async function assertSafeRemoteImageUrl(rawUrl, lookupFn = dnsLookup) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '' || rawUrl.length > 2048) {
    throw remoteImageBlockedError();
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw remoteImageBlockedError();
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username !== '' || parsed.password !== '') {
    throw remoteImageBlockedError();
  }
  if (parsed.port !== '' && parsed.port !== '80' && parsed.port !== '443') {
    throw remoteImageBlockedError();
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
    throw remoteImageBlockedError();
  }
  const literalFamily = isIP(hostname);
  if (literalFamily !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw remoteImageBlockedError();
    }
    return { url: parsed, resolvedAddresses: [{ address: hostname, family: literalFamily }] };
  }
  let records;
  try {
    records = await lookupFn(hostname, { all: true, verbatim: true });
  } catch {
    throw remoteImageBlockedError();
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw remoteImageBlockedError();
  }
  const resolvedAddresses = [];
  for (const rec of records) {
    const address = typeof rec?.address === 'string' ? rec.address.trim() : '';
    const family = rec?.family === 4 || rec?.family === 6 ? rec.family : isIP(address);
    if (!address || (family !== 4 && family !== 6) || isPrivateOrReservedIp(address)) {
      throw remoteImageBlockedError();
    }
    resolvedAddresses.push({ address, family });
  }
  return { url: parsed, resolvedAddresses };
}

/**
 * Perform a single HTTP(S) GET pinned to pre-validated resolved IP addresses to eliminate
 * DNS rebinding between validation and connect. Re-verifies `socket.remoteAddress` on connect
 * and response, enforces streaming byte budget, and never forwards cookies/credentials.
 */
export function fetchPinnedRemoteImage(targetUrl, {
  resolvedAddresses,
  signal,
  maxBytes = MAX_REMOTE_IMAGE_BYTES,
  requestImpl = null,
} = {}) {
  const parsed = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl));
  if (!Array.isArray(resolvedAddresses) || resolvedAddresses.length === 0) {
    return Promise.reject(remoteImageBlockedError());
  }
  const pinned = resolvedAddresses.map((entry) => {
    const address = typeof entry?.address === 'string' ? entry.address.trim() : '';
    const family = entry?.family === 4 || entry?.family === 6 ? entry.family : isIP(address);
    return { address, family };
  });
  if (pinned.some((entry) => !entry.address || (entry.family !== 4 && entry.family !== 6) || isPrivateOrReservedIp(entry.address))) {
    return Promise.reject(remoteImageBlockedError());
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/gu, '');
  const isHttps = parsed.protocol === 'https:';
  const reqFn = requestImpl ?? (isHttps ? httpsRequest : httpRequest);
  const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

  const pinnedLookup = (_reqHost, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    const options = typeof opts === 'function' ? {} : (opts ?? {});
    const requestedFamily = options.family === 4 || options.family === 6 ? options.family : 0;
    const matches = requestedFamily ? pinned.filter((entry) => entry.family === requestedFamily) : pinned;
    if (matches.length === 0) {
      callback(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));
      return;
    }
    if (options.all === true) {
      callback(null, matches.map((m) => ({ address: m.address, family: m.family })));
      return;
    }
    callback(null, matches[0].address, matches[0].family);
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const succeed = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const onAbort = () => {
      req?.destroy?.();
      fail(remoteImageBlockedError());
    };

    if (signal?.aborted) {
      fail(remoteImageBlockedError());
      return;
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      req = reqFn({
        protocol: parsed.protocol,
        hostname,
        port: parsed.port ? Number.parseInt(parsed.port, 10) : (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        lookup: pinnedLookup,
        ...(isHttps && isIP(hostname) === 0 ? { servername: hostname } : {}),
        headers: {
          'user-agent': 'XiaoYuan-Mail-ImageProxy/1.0',
          accept: 'image/*',
        },
        signal,
      }, (res) => {
        const remoteAddr = res.socket?.remoteAddress ?? req.socket?.remoteAddress;
        if (!remoteAddr || isPrivateOrReservedIp(remoteAddr)) {
          res.destroy?.();
          req?.destroy?.();
          fail(remoteImageBlockedError());
          return;
        }
        const status = Number(res.statusCode ?? 0);
        if (REDIRECT_STATUSES.has(status)) {
          const rawLoc = res.headers?.location;
          const location = Array.isArray(rawLoc) ? String(rawLoc[0] ?? '') : String(rawLoc ?? '');
          res.resume?.();
          succeed({ status, location, contentType: '', buffer: Buffer.alloc(0) });
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume?.();
          fail(remoteImageBlockedError());
          return;
        }
        const rawCt = res.headers?.['content-type'];
        const contentType = String(Array.isArray(rawCt) ? (rawCt[0] ?? '') : (rawCt ?? ''))
          .split(';', 1)[0]
          .trim()
          .toLowerCase();
        if (!ALLOWED_REMOTE_IMAGE_MIMES.has(contentType)) {
          res.resume?.();
          fail(remoteImageBlockedError());
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.byteLength;
          if (total > maxBytes) {
            res.destroy?.();
            req?.destroy?.();
            fail(remoteImageBlockedError());
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          succeed({ status, location: '', contentType, buffer: Buffer.concat(chunks, total) });
        });
        res.on('error', () => {
          fail(remoteImageBlockedError());
        });
      });
    } catch {
      fail(remoteImageBlockedError());
      return;
    }

    req.on?.('socket', (socket) => {
      const verifySocket = () => {
        if (socket?.remoteAddress && isPrivateOrReservedIp(socket.remoteAddress)) {
          req?.destroy?.();
          fail(remoteImageBlockedError());
        }
      };
      if (socket?.remoteAddress) verifySocket();
      socket?.on?.('connect', verifySocket);
    });
    req.on?.('error', () => {
      fail(remoteImageBlockedError());
    });
    req.end?.();
  });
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
  attachmentStore = null,
  remoteImageFetch = null,
  remoteImageLookup = dnsLookup,
  clock,
}) {
  if (await handleAttachmentCacheRoutes({
    req,
    res,
    method,
    pathname,
    rawUrl,
    db,
    accountId,
    attachmentStore,
    clock,
  })) {
    return true;
  }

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
    // Pre-validate URL & DNS once per hop and pin the validated IP(s) inside `fetchPinnedRemoteImage`
    // to eliminate DNS rebinding; unify all upstream/policy failures to `400 remote-image-blocked`
    // to avoid host/port reachability oracles.
    let target = await assertSafeRemoteImageUrl(rawUrl.searchParams.get('url') ?? '', remoteImageLookup);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    timer.unref?.();
    try {
      let finalMime = '';
      let finalBuffer = null;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        let status = 0;
        let location = '';
        if (typeof remoteImageFetch === 'function') {
          let upstream;
          try {
            upstream = await remoteImageFetch(target.url.href, {
              method: 'GET',
              redirect: 'manual',
              referrerPolicy: 'no-referrer',
              signal: controller.signal,
              resolvedAddresses: target.resolvedAddresses,
            });
          } catch {
            throw remoteImageBlockedError();
          }
          if (!upstream) throw remoteImageBlockedError();
          if (upstream.remoteAddress && isPrivateOrReservedIp(upstream.remoteAddress)) {
            await upstream.body?.cancel?.();
            throw remoteImageBlockedError();
          }
          status = Number(upstream.status ?? 0);
          if (REDIRECT_STATUSES.has(status)) {
            location = upstream.headers?.get?.('location') ?? '';
            await upstream.body?.cancel?.();
          } else {
            if (status < 200 || status >= 300) {
              await upstream.body?.cancel?.();
              throw remoteImageBlockedError();
            }
            const baseMime = String(upstream.headers?.get?.('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
            if (!ALLOWED_REMOTE_IMAGE_MIMES.has(baseMime)) {
              await upstream.body?.cancel?.();
              throw remoteImageBlockedError();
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
                  throw remoteImageBlockedError();
                }
                chunks.push(chunk);
              }
              buffer = Buffer.concat(chunks, total);
            } else {
              const ab = await upstream.arrayBuffer();
              if (ab.byteLength > MAX_REMOTE_IMAGE_BYTES) {
                throw remoteImageBlockedError();
              }
              buffer = Buffer.from(ab);
            }
            finalMime = baseMime;
            finalBuffer = buffer;
            break;
          }
        } else {
          const pinnedRes = await fetchPinnedRemoteImage(target.url, {
            resolvedAddresses: target.resolvedAddresses,
            signal: controller.signal,
            maxBytes: MAX_REMOTE_IMAGE_BYTES,
          });
          status = pinnedRes.status;
          if (REDIRECT_STATUSES.has(status)) {
            location = pinnedRes.location;
          } else {
            finalMime = pinnedRes.contentType;
            finalBuffer = pinnedRes.buffer;
            break;
          }
        }
        if (REDIRECT_STATUSES.has(status)) {
          if (!location || hop >= MAX_REDIRECTS) {
            throw remoteImageBlockedError();
          }
          let nextHref;
          try {
            nextHref = new URL(location, target.url).href;
          } catch {
            throw remoteImageBlockedError();
          }
          target = await assertSafeRemoteImageUrl(nextHref, remoteImageLookup);
        }
      }
      if (!finalMime || !finalBuffer) {
        throw remoteImageBlockedError();
      }
      res.writeHead(200, {
        'content-type': finalMime,
        'content-length': String(finalBuffer.byteLength),
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, max-age=300',
        'content-security-policy': "sandbox; default-src 'none'",
      });
      res.end(finalBuffer);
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
