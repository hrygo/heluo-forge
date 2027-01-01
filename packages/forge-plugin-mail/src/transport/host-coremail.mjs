/**
 * Scheme P2 controlled Coremail transport adapter (`CORP-DSH-DESIGN-040K §5.2`, `040F §3`).
 *
 * Security invariants:
 * - Acquires tickets exclusively via private parent-child IPC `heluo-coremail-auth`.
 * - Persists `{ version: 1, sid, cookieString, auth, canonicalEmail, updatedAt }`
 *   exclusively via `session-store.mjs` (`ctx.credentials`), zero passwords, zero SQLite.
 * - Locks every outbound HTTP request Origin === `new URL(config.webmailUrl).origin`.
 * - Uses `redirect: 'manual'` for `probe`/`api` (strict zero-redirect; 3xx or login HTML -> `SESSION_EXPIRED`);
 *   controlled `binary` GET requests allow bounded same-origin non-login redirects inside the desktop proxy.
 *   Non-JSON / binary `suspect-auth` rejections are verified with a single-flight canonical JSON `ping`
 *   before silent renewal, falling back once to `mbox:getMessageData` for non-TRS parts when alive.
 * - Enforces concurrency cap, timeout, and response byte cap.
 * - On `api-rejected`, single-flight silent renewal replays ONLY idempotent reads once.
 * - `DeliveryPort` (`deliver`) NEVER auto-retries; timeout/disconnect/session-expired -> unknown.
 * - After interactive/silent auth returns a ticket, probes server mailbox email and
 *   refuses persistence + sends `clear-partition` on mismatch (`AUTH_ACCOUNT_MISMATCH`).
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { extractPlainTextFromHtml } from '../domain/html-sanitizer.mjs';
import { createAbortError, isAbortError, throwIfAborted } from '../tool-schema-validator.mjs';
import { PING_PAYLOAD } from './keepalive.mjs';

export const COREMAIL_CHANNEL = 'heluo-coremail-auth';
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_TRS_PREFLIGHT_BYTES = 64 * 1024;
export const DEFAULT_MAX_CONCURRENCY = 4;

const SESSION_REJECTION_CODES = new Set(['FA_INVALID_SESSION', 'S_INVALID_SESSION', 'FA_UNAUTHORIZED', 'FA_NEED_LOGIN']);
const REMOTE_NOT_FOUND_CODES = new Set(['FA_MAIL_NOT_FOUND', 'FA_ATTACH_NOT_FOUND', 'FA_PART_NOT_FOUND']);
const BARE_CST_DATE_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/u;
const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const COOKIE_VALUE_RE = /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/u;
// eslint-disable-next-line no-control-regex
const HEADER_INJECTION_RE = /[\r\n\u0000]/u;

function mergeCookieString(existingCookie, setCookieValues = [], nowMs = Date.now()) {
  const entries = new Map();
  if (typeof existingCookie === 'string' && existingCookie.trim() !== '') {
    for (const part of existingCookie.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const name = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      if (!COOKIE_NAME_RE.test(name) || !COOKIE_VALUE_RE.test(val)) continue;
      entries.set(name, val);
    }
  }
  for (const rawCookie of setCookieValues) {
    if (typeof rawCookie !== 'string' || HEADER_INJECTION_RE.test(rawCookie)) continue;
    const parts = rawCookie.split(';');
    const pair = parts[0].trim();
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const val = pair.slice(eq + 1).trim();
    if (!COOKIE_NAME_RE.test(name) || !COOKIE_VALUE_RE.test(val)) continue;
    let deleted = false;
    for (let i = 1; i < parts.length; i += 1) {
      const attr = parts[i].trim();
      if (!attr) continue;
      const attrEq = attr.indexOf('=');
      const attrName = (attrEq >= 0 ? attr.slice(0, attrEq) : attr).trim().toLowerCase();
      const attrVal = attrEq >= 0 ? attr.slice(attrEq + 1).trim() : '';
      if (attrName === 'max-age' && /^-?\d+$/u.test(attrVal) && Number.parseInt(attrVal, 10) <= 0) {
        deleted = true;
      } else if (attrName === 'expires' && attrVal) {
        const ts = Date.parse(attrVal);
        if (Number.isFinite(ts) && ts <= nowMs) deleted = true;
      }
    }
    if (deleted) {
      entries.delete(name);
    } else {
      entries.set(name, val);
    }
  }
  return [...entries.entries()].map(([name, val]) => `${name}=${val}`).join('; ');
}

export function parseCoremailAddress(raw) {
  if (raw && typeof raw === 'object') {
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const email = String(raw.email ?? raw.address ?? '').trim().toLowerCase();
    return { name, email };
  }
  if (typeof raw !== 'string') return { name: '', email: '' };
  const trimmed = raw.trim();
  if (!trimmed) return { name: '', email: '' };
  const lt = trimmed.lastIndexOf('<');
  const gt = trimmed.lastIndexOf('>');
  if (lt >= 0 && gt > lt) {
    const email = trimmed.slice(lt + 1, gt).trim().toLowerCase();
    let name = trimmed.slice(0, lt).trim();
    if (
      (name.startsWith('"') && name.endsWith('"') && name.length >= 2)
      || (name.startsWith("'") && name.endsWith("'") && name.length >= 2)
    ) {
      name = name.slice(1, -1).replace(/\\(["'])/gu, '$1').trim();
    }
    return { name, email };
  }
  if (trimmed.includes('@')) {
    return { name: '', email: trimmed.toLowerCase() };
  }
  return { name: trimmed, email: '' };
}

function formatCoremailAddress({ name, email }) {
  if (!email) return '';
  return name ? `${name} <${email}>` : email;
}

export function parseCoremailAddressList(raw) {
  const entries = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const parsed = parseCoremailAddress(item);
      if (parsed.email) entries.push(formatCoremailAddress(parsed));
    }
    return entries;
  }
  if (typeof raw !== 'string' || raw.trim() === '') return entries;
  let current = '';
  let quote = null;
  let angleDepth = 0;
  let escaped = false;
  for (const ch of raw) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== null) {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote !== null) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '<') {
      angleDepth += 1;
      current += ch;
      continue;
    }
    if (ch === '>' && angleDepth > 0) {
      angleDepth -= 1;
      current += ch;
      continue;
    }
    if ((ch === ',' || ch === ';') && angleDepth === 0) {
      const parsed = parseCoremailAddress(current);
      if (parsed.email) entries.push(formatCoremailAddress(parsed));
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = parseCoremailAddress(current);
  if (tail.email) entries.push(formatCoremailAddress(tail));
  return entries;
}

export function parseCoremailDate(raw, fallbackIso = null) {
  if (raw === null || raw === undefined || raw === '') return fallbackIso;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return new Date(raw).toISOString();
  }
  const text = String(raw).trim();
  if (!text) return fallbackIso;
  const bareMatch = BARE_CST_DATE_RE.exec(text);
  const ts = bareMatch
    ? Date.parse(`${bareMatch[1]}T${bareMatch[2]}+08:00`)
    : Date.parse(text);
  return Number.isFinite(ts) ? new Date(ts).toISOString() : fallbackIso;
}

export function extractWhitelistedHeaders(headers, hmid = null) {
  const lowered = new Map();
  if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
    for (const [k, v] of Object.entries(headers)) {
      lowered.set(k.toLowerCase(), v);
    }
  }
  const firstStr = (val) => {
    if (typeof val === 'string') return val.trim();
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim() !== '') return item.trim();
      }
    }
    return '';
  };
  const out = {};
  const messageId = firstStr(lowered.get('message-id')) || (typeof hmid === 'string' ? hmid.trim() : '');
  if (messageId) out['message-id'] = messageId;
  const inReplyTo = firstStr(lowered.get('in-reply-to'));
  if (inReplyTo) out['in-reply-to'] = inReplyTo;
  const rawRefs = lowered.get('references');
  const refs = [];
  if (Array.isArray(rawRefs)) {
    for (const item of rawRefs) {
      if (typeof item !== 'string') continue;
      for (const token of item.trim().split(/\s+/u)) {
        if (token) refs.push(token);
      }
    }
  } else if (typeof rawRefs === 'string' && rawRefs.trim() !== '') {
    for (const token of rawRefs.trim().split(/\s+/u)) {
      if (token) refs.push(token);
    }
  }
  if (refs.length > 0) out.references = refs;
  return out;
}

function mapCoremailFolderRole(folder, inheritedRole = null) {
  const numericId = Number(folder?.id ?? folder?.fid);
  const special = folder?.specialType;
  if (special === 1 || numericId === 1) return 'inbox';
  if (special === 3 || numericId === 3) return 'sent';
  if (special === 5 || numericId === 5 || numericId === 6) return 'spam';
  if (inheritedRole === 'inbox') return 'inbox';
  return 'other';
}

const INLINE_EXT_BY_MIME = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
  'image/x-icon': 'ico',
});

function normalizeContentId(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^<|>$/gu, '').trim();
  return cleaned ? cleaned.slice(0, 256) : '';
}

/**
 * Normalize Coremail XT5 attachment metadata from `attachments`, `inlineAttachments`,
 * and `trsAttachments` collections (read-only metadata only; zero binary download).
 */
export function normalizeCoremailAttachments(mail) {
  if (!mail || typeof mail !== 'object') return [];
  const out = [];
  const seenIds = new Set();
  const push = (entry) => {
    if (!entry) return;
    if (entry.id && seenIds.has(entry.id)) return;
    if (entry.id) seenIds.add(entry.id);
    out.push(entry);
  };
  for (const a of (Array.isArray(mail.attachments) ? mail.attachments : [])) {
    if (!a || typeof a !== 'object') continue;
    const id = a.id !== undefined && a.id !== null ? String(a.id) : '';
    const contentId = normalizeContentId(a.contentId ?? a.cid ?? a.contentID);
    push({
      id: id || `att_${out.length}`,
      fileName: String(a.filename || a.name || '未命名附件'),
      mimeType: String(a.contentType || 'application/octet-stream'),
      byteSize: Math.max(0, Number(a.contentLength ?? a.estimateSize ?? a.size ?? 0) || 0),
      isInline: false,
      kind: 'attachment',
      ...(contentId ? { contentId } : {}),
    });
  }
  for (const a of (Array.isArray(mail.inlineAttachments) ? mail.inlineAttachments : [])) {
    if (!a || typeof a !== 'object') continue;
    const id = a.id !== undefined && a.id !== null ? String(a.id) : '';
    const mimeType = String(a.contentType || 'application/octet-stream');
    const ext = INLINE_EXT_BY_MIME[mimeType.toLowerCase()] ?? '';
    const fallbackName = id ? `inline-${id}${ext ? `.${ext}` : ''}` : `inline-${out.length}`;
    const contentId = normalizeContentId(a.contentId ?? a.cid ?? a.contentID);
    push({
      id: id || `inl_${out.length}`,
      fileName: String(a.filename || a.name || fallbackName),
      mimeType,
      byteSize: Math.max(0, Number(a.contentLength ?? a.estimateSize ?? a.size ?? 0) || 0),
      isInline: true,
      kind: 'inline',
      ...(contentId ? { contentId } : {}),
    });
  }
  for (const a of (Array.isArray(mail.trsAttachments) ? mail.trsAttachments : [])) {
    if (!a || typeof a !== 'object') continue;
    const key = typeof a.key === 'string' ? a.key : '';
    const code = typeof a.code === 'string' ? a.code : '';
    const id = key ? `trs:key=${encodeURIComponent(key)}&code=${encodeURIComponent(code)}` : `trs_${out.length}`;
    push({
      id,
      fileName: String(a.name || a.filename || '超大附件'),
      mimeType: 'application/octet-stream',
      byteSize: Math.max(0, Number(a.size ?? a.contentLength ?? 0) || 0),
      isInline: false,
      kind: 'trs',
    });
  }
  return out;
}

function flattenCoremailFolders(rawFolders, inheritedRole = null, out = [], depth = 0) {
  if (!Array.isArray(rawFolders)) return out;
  for (const f of rawFolders) {
    if (!f || typeof f !== 'object') continue;
    const role = mapCoremailFolderRole(f, inheritedRole);
    const id = String(f.id ?? f.fid);
    const totalCount = typeof f.stats?.messageCount === 'number'
      && Number.isFinite(f.stats.messageCount)
      && f.stats.messageCount >= 0
      ? Math.trunc(f.stats.messageCount)
      : undefined;
    out.push({
      id,
      name: String(f.name ?? id),
      role,
      depth,
      unreadCount: typeof f.stats?.unreadMessageCount === 'number' ? f.stats.unreadMessageCount : undefined,
      ...(totalCount !== undefined ? { totalCount } : {}),
    });
    if (Array.isArray(f.children) && f.children.length > 0) {
      flattenCoremailFolders(f.children, role === 'inbox' ? 'inbox' : null, out, depth + 1);
    }
  }
  return out;
}

function looksLikeLoginHtml(text, contentType) {
  if (!String(contentType ?? '').toLowerCase().includes('text/html')) return false;
  return /fakePassword|id=["']uid["']|sms-verify-wrap/iu.test(String(text ?? '').slice(0, 8192));
}

function classifyJsonBody(data) {
  if (!data || typeof data !== 'object') return { status: 'health-inconclusive' };
  const rawCode = typeof data.code === 'string'
    ? data.code
    : (typeof data.errorCode === 'string' ? data.errorCode : null);
  if (rawCode === 'S_OK') return { status: 'alive', data };
  if (rawCode && SESSION_REJECTION_CODES.has(rawCode)) {
    return { status: 'api-rejected', code: rawCode };
  }
  if (rawCode && REMOTE_NOT_FOUND_CODES.has(rawCode)) {
    return { status: 'not-found', code: rawCode };
  }
  return { status: 'health-inconclusive', code: rawCode };
}

/**
 * Create a parent-process IPC client speaking `heluo-coremail-auth`.
 */
export function createCoremailIpcClient(proc = process, { timeoutMs = 310_000, httpTimeoutMs = 65_000 } = {}) {
  const pending = new Map();
  let attached = false;

  const onMessage = (message) => {
    if (!message || typeof message !== 'object' || message.channel !== COREMAIL_CHANNEL) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    if (message.type === 'stream-download-progress') {
      if (typeof entry.onProgress === 'function') {
        try {
          entry.onProgress({
            receivedBytes: Math.max(0, Number(message.receivedBytes ?? 0) || 0),
            totalBytes: Number.isFinite(message.totalBytes) && message.totalBytes >= 0
              ? Math.trunc(message.totalBytes)
              : null,
          });
        } catch {
          // Progress handlers must never break IPC resolution.
        }
      }
      return;
    }
    pending.delete(message.id);
    clearTimeout(entry.timer);
    entry.cleanup?.();
    entry.resolve(message);
  };

  const onDisconnect = () => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.cleanup?.();
      entry.resolve({ ok: false, code: entry.disconnectCode });
    }
    pending.clear();
  };

  function ensureAttached() {
    if (attached || typeof proc?.on !== 'function') return;
    attached = true;
    proc.on('message', onMessage);
    proc.on('disconnect', onDisconnect);
  }

  function request(payload, {
    reqTimeoutMs = timeoutMs,
    unavailableCode = 'AUTH_UNAVAILABLE',
    timeoutCode = 'AUTH_TIMEOUT',
    abortCode = 'AUTH_CANCELLED',
    abortType = null,
    onProgress = null,
    signal,
  } = {}) {
    if (signal?.aborted) {
      return Promise.resolve({ ok: false, code: abortCode });
    }
    if (typeof proc?.send !== 'function' || proc.connected === false) {
      return Promise.resolve({ ok: false, code: unavailableCode });
    }
    ensureAttached();
    const id = `cm_${randomUUID()}`;
    const resolvedAbortType = abortType ?? (payload.type === 'http-request' ? 'http-abort' : (payload.type === 'stream-download' ? 'stream-download-abort' : null));
    return new Promise((resolve) => {
      const cleanup = () => {
        signal?.removeEventListener?.('abort', onAbort);
      };
      const sendAbort = () => {
        if (resolvedAbortType && typeof proc?.send === 'function' && proc.connected !== false) {
          try {
            proc.send({ channel: COREMAIL_CHANNEL, id, type: resolvedAbortType });
          } catch {
            // Ignore abort send errors on closing IPC.
          }
        }
      };
      const onAbort = () => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        cleanup();
        sendAbort();
        resolve({ ok: false, code: abortCode });
      };
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        cleanup();
        sendAbort();
        resolve({ ok: false, code: timeoutCode });
      }, reqTimeoutMs);
      timer.unref?.();
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      pending.set(id, { resolve, timer, cleanup, onProgress, disconnectCode: unavailableCode });
      try {
        proc.send({ ...payload, channel: COREMAIL_CHANNEL, id });
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        cleanup();
        resolve({ ok: false, code: unavailableCode });
      }
    });
  }

  return {
    authenticate({ mode, accountHash, canonicalEmail }) {
      return request({ type: 'authenticate', mode, accountHash, canonicalEmail });
    },
    abort(accountHash) {
      return request({ type: 'abort', accountHash });
    },
    clearPartition(accountHash) {
      return request({ type: 'clear-partition', accountHash });
    },
    httpRequest({ kind, method, url, headers, body, bodyBase64, timeoutMs: reqTimeout, maxResponseBytes }, { signal } = {}) {
      const effectiveTimeout = typeof reqTimeout === 'number' && Number.isFinite(reqTimeout) && reqTimeout > 0
        ? Math.min(Math.trunc(reqTimeout) + 5_000, httpTimeoutMs)
        : httpTimeoutMs;
      return request(
        {
          type: 'http-request',
          kind,
          method,
          url,
          ...(headers !== undefined ? { headers } : {}),
          ...(body !== undefined ? { body } : {}),
          ...(bodyBase64 !== undefined ? { bodyBase64 } : {}),
          ...(reqTimeout !== undefined ? { timeoutMs: reqTimeout } : {}),
          ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
        },
        {
          reqTimeoutMs: effectiveTimeout,
          unavailableCode: 'HTTP_UNAVAILABLE',
          timeoutCode: 'HTTP_TIMEOUT',
          abortCode: 'HTTP_ABORTED',
          signal,
        },
      );
    },
    streamDownload({
      accountHash,
      url,
      headers,
      relTempPath,
      stallTimeoutMs,
      maxDurationMs,
      maxResponseBytes,
    }, { signal, onProgress } = {}) {
      const effectiveTimeout = typeof maxDurationMs === 'number' && Number.isFinite(maxDurationMs) && maxDurationMs > 0
        ? Math.min(Math.trunc(maxDurationMs) + 10_000, 65 * 60_000)
        : 31 * 60_000;
      return request(
        {
          type: 'stream-download',
          accountHash,
          url,
          relTempPath,
          ...(headers !== undefined ? { headers } : {}),
          ...(stallTimeoutMs !== undefined ? { stallTimeoutMs } : {}),
          ...(maxDurationMs !== undefined ? { maxDurationMs } : {}),
          ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
        },
        {
          reqTimeoutMs: effectiveTimeout,
          unavailableCode: 'HTTP_UNAVAILABLE',
          timeoutCode: 'HTTP_TIMEOUT',
          abortCode: 'HTTP_ABORTED',
          abortType: 'stream-download-abort',
          onProgress,
          signal,
        },
      );
    },
    fileAction({ accountHash, action, relPath, suggestedName, confirmDangerous }) {
      return request(
        {
          type: 'file-action',
          accountHash,
          action,
          relPath,
          ...(typeof suggestedName === 'string' ? { suggestedName } : {}),
          ...(confirmDangerous === true ? { confirmDangerous: true } : {}),
        },
        {
          reqTimeoutMs: 120_000,
          unavailableCode: 'FILE_UNAVAILABLE',
          timeoutCode: 'FILE_ACTION_FAILED',
          abortCode: 'FILE_ACTION_FAILED',
        },
      );
    },
    dispose() {
      if (attached && typeof proc?.removeListener === 'function') {
        proc.removeListener('message', onMessage);
        proc.removeListener('disconnect', onDisconnect);
        attached = false;
      }
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.cleanup?.();
        entry.resolve({ ok: false, code: entry.disconnectCode === 'HTTP_UNAVAILABLE' ? 'HTTP_ABORTED' : 'AUTH_CANCELLED' });
      }
      pending.clear();
    },
  };
}

function normalizeInitHeaders(rawHeaders) {
  if (!rawHeaders) return undefined;
  const out = {};
  if (typeof rawHeaders.forEach === 'function') {
    rawHeaders.forEach((value, key) => {
      out[String(key).toLowerCase()] = String(value);
    });
    return out;
  }
  if (Array.isArray(rawHeaders)) {
    for (const pair of rawHeaders) {
      if (Array.isArray(pair) && pair.length >= 2) {
        out[String(pair[0]).toLowerCase()] = String(pair[1]);
      }
    }
    return out;
  }
  if (typeof rawHeaders === 'object') {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (value !== undefined) out[String(key).toLowerCase()] = String(value);
    }
    return out;
  }
  return undefined;
}

const RETIRED_BINARY_IPC_PATHS = new Set([
  '/coremail/mbox-data',
  '/coremail/downloadFile.jsp',
]);

function isTrsPreflightUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl));
    return parsed.pathname === '/coremail/viewDownloadFile.jsp';
  } catch {
    return false;
  }
}

function isRetiredBinaryIpcUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl));
    if (RETIRED_BINARY_IPC_PATHS.has(parsed.pathname)) return true;
    return parsed.pathname === '/coremail/s' && parsed.searchParams.get('func') === 'mbox:getMessageData';
  } catch {
    return false;
  }
}

/**
 * Create a Fetch-compatible adapter that routes Coremail probe, JSON API, and
 * lightweight TRS preflight (`viewDownloadFile.jsp`) requests over
 * `heluo-coremail-auth` IPC. Whole-body binary buffering is retired; binary
 * attachments must stream directly to disk via `ipcClient.streamDownload`.
 */
export function createCoremailIpcFetch(ipcClient, { maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES } = {}) {
  const coremailIpcFetch = async function coremailIpcFetch(url, init = {}) {
    const method = String(init?.method ?? 'GET').toUpperCase();
    if (method === 'GET' && isRetiredBinaryIpcUrl(url)) {
      const err = new Error('Coremail binary buffering is retired; use streamDownload');
      err.code = 'TRANSPORT_UNAVAILABLE';
      throw err;
    }
    const isTrsPreflight = method === 'GET' && isTrsPreflightUrl(url);
    const kind = isTrsPreflight ? 'trs-preflight' : (method === 'GET' ? 'probe' : 'api');
    const headers = kind === 'probe' ? undefined : normalizeInitHeaders(init?.headers);
    const body = kind === 'api' && typeof init?.body === 'string' ? init.body : undefined;
    const reqMaxBytes = isTrsPreflight ? MAX_TRS_PREFLIGHT_BYTES : maxResponseBytes;
    const reqTimeoutMs = isTrsPreflight ? 30_000 : undefined;
    const result = await ipcClient.httpRequest(
      {
        kind,
        method,
        url: String(url),
        headers,
        body,
        ...(reqTimeoutMs !== undefined ? { timeoutMs: reqTimeoutMs } : {}),
        maxResponseBytes: reqMaxBytes,
      },
      { signal: init?.signal },
    );
    if (!result?.ok) {
      const code = typeof result?.code === 'string' ? result.code : 'HTTP_UNAVAILABLE';
      if (code === 'HTTP_TIMEOUT' || code === 'HTTP_ABORTED') {
        const err = new Error(`Coremail IPC request ${code.toLowerCase()}`);
        err.name = 'AbortError';
        err.code = code;
        throw err;
      }
      const err = new Error(`Coremail IPC request failed (${code})`);
      err.code = code;
      throw err;
    }
    const status = Number.isInteger(result.status) ? result.status : 0;
    const respHeaders = new Headers(result.headers ?? {});
    const setCookies = Array.isArray(result.setCookies)
      ? result.setCookies.filter((item) => typeof item === 'string' && item !== '')
      : [];
    if (setCookies.length > 0) {
      Object.defineProperty(respHeaders, 'getSetCookie', {
        value: () => [...setCookies],
        configurable: true,
      });
    }
    const bodyText = typeof result.bodyText === 'string' ? result.bodyText : '';
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: respHeaders,
      text: async () => bodyText,
      body: { cancel: async () => {} },
    };
  };
  return coremailIpcFetch;
}

function hasSessionRejectionCode(text) {
  const snippet = String(text ?? '').slice(0, 4096);
  for (const code of SESSION_REJECTION_CODES) {
    if (snippet.includes(code)) return true;
  }
  return false;
}

function hasRemoteNotFoundCode(text) {
  const snippet = String(text ?? '').slice(0, 4096);
  for (const code of REMOTE_NOT_FOUND_CODES) {
    if (snippet.includes(code)) return true;
  }
  return false;
}

function parseBaseMediaType(contentType) {
  return String(contentType ?? '').split(';', 1)[0].trim().toLowerCase();
}

function hasAttachmentContentDisposition(cdLower) {
  return cdLower.includes('attachment') || cdLower.includes('filename=') || cdLower.includes('filename*=');
}

function isBareXmlMediaType(mediaType) {
  return mediaType === 'text/xml' || mediaType === 'application/xml';
}

function isCoremailXmlErrorPayload(text) {
  const snippet = String(text ?? '').slice(0, 4096);
  return hasSessionRejectionCode(snippet)
    || hasRemoteNotFoundCode(snippet)
    || /<result\b[^>]*>[\s\S]*?<code\b/iu.test(snippet)
    || /<code\b[^>]*>\s*(?:FA_|S_INVALID|S_ERROR|S_PARTIAL_OK)/iu.test(snippet);
}

function isCoremailJsonErrorCode(code) {
  return SESSION_REJECTION_CODES.has(code)
    || REMOTE_NOT_FOUND_CODES.has(code)
    || /^(?:FA_|S_)/u.test(code);
}

function sleepWithAbort(delayMs, signal) {
  const ms = Math.max(0, Math.trunc(Number(delayMs) || 0));
  if (signal?.aborted) {
    return Promise.reject(Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' }));
  }
  if (ms === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function extractSafeErrorCode(text) {
  const raw = String(text ?? '');
  if (!raw) return null;
  if (raw.length <= 65_536) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const candidate of [parsed.errorCode, parsed.code]) {
          if (typeof candidate === 'string' && /^[A-Z0-9_]{2,64}$/u.test(candidate)) {
            return candidate;
          }
        }
      }
    } catch {
      // Not JSON (e.g. HTML error page).
    }
  }
  const snippet = raw.slice(0, 4096);
  for (const code of REMOTE_NOT_FOUND_CODES) {
    if (snippet.includes(code)) return code;
  }
  for (const code of SESSION_REJECTION_CODES) {
    if (snippet.includes(code)) return code;
  }
  if (snippet.includes('S_PARTIAL_OK')) return 'S_PARTIAL_OK';
  return null;
}

/**
 * Create the scheme P2 controlled Coremail transport.
 */
const DEFAULT_SUPPORTS_BINARY = true;

export function createHostCoremailTransport({
  config,
  sessionStore,
  ipcClient,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  maxConcurrency = DEFAULT_MAX_CONCURRENCY,
  supportsFolderRole = true,
  supportsSentLookup = false,
  supportsOab = false,
  supportsReadState = true,
  supportsAttachmentDownload = undefined,
  supportsNativeFileActions = undefined,
  supportsRecall = true,
  downloadRetryDelaysMs = [400, 1000],
  onEvent = () => {},
  clock = () => Date.now(),
}) {
  const effectiveRetryDelays = Array.isArray(downloadRetryDelaysMs)
    ? downloadRetryDelaysMs.filter((n) => Number.isFinite(n) && n >= 0).map((n) => Math.trunc(n)).slice(0, 3)
    : [];
  const effectiveSupportsAttachmentDownload = typeof supportsAttachmentDownload === 'boolean'
    ? supportsAttachmentDownload
    : DEFAULT_SUPPORTS_BINARY;
  const effectiveSupportsNativeFileActions = typeof supportsNativeFileActions === 'boolean'
    ? supportsNativeFileActions
    : Boolean(ipcClient && typeof ipcClient.fileAction === 'function');
  const baseUrl = String(config?.webmailUrl ?? '').replace(/\/+$/u, '');
  const allowedOrigin = new URL(baseUrl).origin;
  const emailDomain = String(config?.emailDomain ?? '').trim().toLowerCase();

  let memorySession = null;
  let sessionEpoch = 0; // Incremented on reset() to invalidate in-flight auth/reads.
  let sessionVersion = 0; // Incremented on every memorySession mutation to prevent stale restoreSession overwrites.
  const abortEpochByAccount = new Map();
  const silentInFlightByKey = new Map();
  const activeDownloadControllers = new Set();

  function resolveBoundSession({ accountId, accountHash } = {}) {
    if (!memorySession) return null;
    if (typeof accountId === 'string' && accountId !== '' && `acc_${memorySession.accountHash}` !== accountId) {
      return null;
    }
    if (typeof accountHash === 'string' && accountHash !== '' && memorySession.accountHash !== accountHash) {
      return null;
    }
    return memorySession;
  }
  let activeRequests = 0;
  const highWaiters = [];
  const normalWaiters = [];
  const probeInFlightByKey = new Map();

  function acquireSlot(priority = 'normal') {
    if (activeRequests < maxConcurrency) {
      activeRequests += 1;
      return Promise.resolve();
    }
    const queue = priority === 'high' ? highWaiters : normalWaiters;
    // Slot ownership is handed directly in releaseSlot() without dropping activeRequests,
    // preventing a microtask race that could overshoot maxConcurrency.
    return new Promise((resolve) => queue.push(resolve));
  }

  function releaseSlot() {
    const next = highWaiters.shift() ?? normalWaiters.shift();
    if (next) {
      next();
      return;
    }
    activeRequests = Math.max(0, activeRequests - 1);
  }

  async function withSlot(fn, { priority = 'normal' } = {}) {
    await acquireSlot(priority);
    try {
      return await fn();
    } finally {
      releaseSlot();
    }
  }

  function probeSessionSingleFlight(session) {
    const epoch = sessionEpoch;
    const key = `${epoch}:${session.accountHash}:${session.sid}`;
    const existing = probeInFlightByKey.get(key);
    if (existing) return existing;
    const promise = rawCoremailPost('mbox:listMessages', PING_PAYLOAD, session)
      .finally(() => {
        if (probeInFlightByKey.get(key) === promise) {
          probeInFlightByKey.delete(key);
        }
      });
    probeInFlightByKey.set(key, promise);
    return promise;
  }

  function clearStaleMemorySession(session) {
    if (
      session
      && memorySession?.accountHash === session.accountHash
      && memorySession?.sid === session.sid
    ) {
      sessionVersion += 1;
      memorySession = null;
    }
  }

  function assertAllowedOrigin(url) {
    const parsed = new URL(url);
    if (parsed.origin !== allowedOrigin) {
      const err = new Error('origin mismatch');
      err.code = 'AUTH_ORIGIN_MISMATCH';
      throw err;
    }
  }

  async function readBoundedText(response) {
    const reader = response.body?.getReader?.();
    if (!reader) {
      const text = await response.text();
      if (Buffer.byteLength(text, 'utf8') > maxResponseBytes) {
        const err = new Error('response too large');
        err.code = 'TRANSPORT_UNAVAILABLE';
        throw err;
      }
      return text;
    }
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxResponseBytes) {
        await reader.cancel?.();
        const err = new Error('response too large');
        err.code = 'TRANSPORT_UNAVAILABLE';
        throw err;
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function rawCoremailRequest({
    path,
    queryParams = {},
    contentType = 'application/json',
    body = '{}',
    session,
    signal = null,
  }) {
    throwIfAborted(signal);
    if (!session?.sid || !session?.cookieString) {
      return { status: 'api-rejected', code: 'SESSION_EXPIRED' };
    }
    const params = new URLSearchParams();
    params.set('sid', session.sid);
    for (const [k, v] of Object.entries(queryParams)) {
      if (v !== undefined && v !== null) params.set(k, String(v));
    }
    const targetUrl = `${baseUrl}${path}?${params.toString()}`;
    assertAllowedOrigin(targetUrl);

    await acquireSlot('high');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    const onCallerAbort = () => {
      try { controller.abort(signal?.reason); } catch { /* ignore */ }
    };
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        releaseSlot();
        throw createAbortError(signal.reason);
      }
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    try {
      const response = await fetchImpl(targetUrl, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'content-type': contentType,
          cookie: session.cookieString,
          referer: `${baseUrl}/coremail/XT5/index.jsp?sid=${encodeURIComponent(session.sid)}`,
        },
        body,
        signal: controller.signal,
      });

      // Strictly refuse cross-origin 3xx redirects.
      if (response.status >= 300 && response.status < 400) {
        return { status: 'api-rejected', code: 'SESSION_EXPIRED' };
      }
      if (response.status === 401 || response.status === 403) {
        return { status: 'api-rejected', code: 'SESSION_EXPIRED' };
      }
      if (!response.ok) {
        let errorCode = null;
        try {
          if (typeof response.text === 'function') {
            const errText = await readBoundedText(response);
            errorCode = extractSafeErrorCode(errText);
          }
        } catch (error) {
          if (error instanceof TypeError || error instanceof ReferenceError) throw error;
          errorCode = null;
        }
        if (errorCode && SESSION_REJECTION_CODES.has(errorCode)) {
          return { status: 'api-rejected', code: errorCode, statusCode: response.status };
        }
        if (errorCode && REMOTE_NOT_FOUND_CODES.has(errorCode)) {
          return { status: 'not-found', errorCode, statusCode: response.status };
        }
        return {
          status: 'request-error',
          statusCode: response.status,
          ...(errorCode ? { errorCode } : {}),
        };
      }

      const contentTypeHeader = response.headers?.get?.('content-type') ?? '';
      const text = await readBoundedText(response);
      if (looksLikeLoginHtml(text, contentTypeHeader)) {
        return { status: 'api-rejected', code: 'SESSION_EXPIRED' };
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        return { status: 'health-inconclusive' };
      }
      return classifyJsonBody(data);
    } catch (error) {
      // P5: Keep programming defects visible; propagate caller aborts; map only transport failures.
      if (signal?.aborted || isAbortError(error)) {
        throw createAbortError(signal?.reason ?? error);
      }
      if (error instanceof TypeError || error instanceof ReferenceError) throw error;
      if (error?.code === 'AUTH_ORIGIN_MISMATCH') throw error;
      return { status: 'request-error' };
    } finally {
      signal?.removeEventListener?.('abort', onCallerAbort);
      clearTimeout(timer);
      releaseSlot();
    }
  }

  async function rawCoremailPost(func, body, session) {
    return rawCoremailRequest({
      path: '/coremail/s/json',
      queryParams: { func },
      contentType: 'application/json',
      body: JSON.stringify(body ?? {}),
      session,
    });
  }

  async function verifyMailboxOwner(candidateSession, expectedEmail) {
    const payloads = [
      { attrIds: ['email'], optionalAttrIds: ['primary_email', 'dn_email', 'user_at_domain', 'mainEmail', 'primaryEmail'] },
      { attrIds: ['email'] },
      { optionalAttrIds: ['email', 'primary_email', 'dn_email', 'user_at_domain'] },
    ];
    let res = null;
    for (const payload of payloads) {
      res = await rawCoremailPost('user:getAttrs', payload, candidateSession);
      if (res.status !== 'health-inconclusive') break;
    }
    if (!res || res.status !== 'alive') {
      onEvent({
        type: 'coremail.verify-owner',
        status: res?.status ?? 'health-inconclusive',
        statusCode: res?.statusCode ?? null,
        code: res?.code ?? null,
        hasEmail: false,
        mismatch: false,
      });
      return { ok: false, status: res?.status ?? 'health-inconclusive', code: res?.code ?? null };
    }
    const attrs = res.data?.var ?? res.data?.data ?? {};
    const candidates = [
      ['var.email', attrs?.email],
      ['var.primary_email', attrs?.primary_email],
      ['var.dn_email', attrs?.dn_email],
      ['var.dnemail', attrs?.dnemail],
      ['var.user_at_domain', attrs?.user_at_domain],
      ['var.mainEmail', attrs?.mainEmail],
      ['var.primaryEmail', attrs?.primaryEmail],
      ['data.email', res.data?.email],
    ];
    const expected = String(expectedEmail).trim().toLowerCase();
    const domainSuffix = emailDomain ? `@${emailDomain}` : '@';
    const presentFields = [];
    const ownerEmails = [];
    const ownerEmailSet = new Set();
    let matchedField = null;
    for (const [name, value] of candidates) {
      if (typeof value !== 'string') continue;
      const normalized = value.trim().toLowerCase();
      if (!normalized) continue;
      presentFields.push(name);
      if (normalized.endsWith(domainSuffix) && !ownerEmailSet.has(normalized)) {
        ownerEmailSet.add(normalized);
        ownerEmails.push(normalized);
      }
      if (normalized === expected && matchedField === null) {
        matchedField = name;
      }
    }
    if (matchedField === null) {
      onEvent({
        type: 'coremail.verify-owner',
        status: 'alive',
        hasEmail: presentFields.length > 0,
        field: presentFields[0] ?? null,
        fields: presentFields.join(','),
        mismatch: true,
      });
      return { ok: false, mismatch: true };
    }
    if (!ownerEmailSet.has(expected)) {
      ownerEmails.push(expected);
    }
    onEvent({
      type: 'coremail.verify-owner',
      status: 'alive',
      hasEmail: true,
      field: matchedField,
      mismatch: false,
    });
    return { ok: true, ownerEmails };
  }

  async function completeAndPersistAuth({ mode, accountHash, canonicalEmail }) {
    const epoch = sessionEpoch;
    const abortEpoch = mode === 'interactive' ? (abortEpochByAccount.get(accountHash) ?? 0) : 0;
    const isCancelled = () => epoch !== sessionEpoch
      || (mode === 'interactive' && (abortEpochByAccount.get(accountHash) ?? 0) !== abortEpoch);
    const normalizedEmail = String(canonicalEmail ?? '').trim().toLowerCase();
    if (!normalizedEmail.endsWith(`@${emailDomain}`)) {
      return { ok: false, code: 'AUTH_ACCOUNT_MISMATCH' };
    }
    const ticket = await ipcClient.authenticate({ mode, accountHash, canonicalEmail: normalizedEmail });
    if (isCancelled()) {
      return { ok: false, code: 'AUTH_CANCELLED' };
    }
    if (!ticket?.ok) {
      return { ok: false, code: ticket?.code ?? 'AUTH_UNAVAILABLE' };
    }
    if (ticket.finalUrl) {
      try {
        if (new URL(ticket.finalUrl).origin !== allowedOrigin) {
          await ipcClient.clearPartition?.(accountHash);
          return { ok: false, code: 'AUTH_ORIGIN_MISMATCH' };
        }
      } catch {
        await ipcClient.clearPartition?.(accountHash);
        return { ok: false, code: 'AUTH_ORIGIN_MISMATCH' };
      }
    }
    const candidate = {
      accountHash,
      sid: ticket.sid,
      cookieString: ticket.cookieString,
      auth: ticket.auth ?? null,
      canonicalEmail: normalizedEmail,
      updatedAt: new Date(clock()).toISOString(),
    };
    const verified = await verifyMailboxOwner(candidate, candidate.canonicalEmail);
    if (isCancelled()) {
      return { ok: false, code: 'AUTH_CANCELLED' };
    }
    if (verified.mismatch) {
      await ipcClient.clearPartition?.(accountHash);
      return { ok: false, code: 'AUTH_ACCOUNT_MISMATCH' };
    }
    if (!verified.ok) {
      return {
        ok: false,
        code: verified.status === 'request-error' ? 'AUTH_NETWORK_UNREACHABLE' : 'AUTH_UNAVAILABLE',
      };
    }
    if (Array.isArray(verified.ownerEmails) && verified.ownerEmails.length > 0) {
      candidate.ownerEmails = verified.ownerEmails;
    }
    const previousSession = mode === 'interactive' && memorySession?.accountHash === accountHash
      ? { ...memorySession }
      : null;
    const saved = await sessionStore.write(accountHash, candidate);
    if (isCancelled()) {
      if (saved.ok && epoch === sessionEpoch) {
        if (previousSession) {
          await sessionStore.write(accountHash, previousSession);
        } else {
          await sessionStore.remove?.(accountHash);
        }
      }
      return { ok: false, code: 'AUTH_CANCELLED' };
    }
    if (!saved.ok) {
      onEvent({ type: 'coremail.session-save', ok: false, reason: saved.reason ?? null });
      return { ok: false, code: 'AUTH_UNAVAILABLE' };
    }
    onEvent({ type: 'coremail.session-save', ok: true, reason: null });
    sessionVersion += 1;
    memorySession = { ...candidate };
    return { ok: true, verifiedAt: candidate.updatedAt };
  }

  async function renewSilentSingleFlight(accountHash, canonicalEmail) {
    const epoch = sessionEpoch;
    const key = `${epoch}:${accountHash}`;
    const existing = silentInFlightByKey.get(key);
    if (existing) return existing;
    const promise = completeAndPersistAuth({ mode: 'silent', accountHash, canonicalEmail })
      .finally(() => {
        if (silentInFlightByKey.get(key) === promise) {
          silentInFlightByKey.delete(key);
        }
      });
    silentInFlightByKey.set(key, promise);
    return promise;
  }

  function staleSessionExpiredError() {
    return Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED', staleSession: true });
  }

  function sessionExpiredError() {
    return Object.assign(new Error('session expired'), { code: 'SESSION_EXPIRED' });
  }

  function transportUnavailableError(retryable = false) {
    const err = Object.assign(new Error('transport unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
    if (retryable === true) err.retryable = true;
    return err;
  }

  function remoteNotFoundError() {
    return Object.assign(new Error('remote resource not found'), { code: 'NOT_FOUND', remoteNotFound: true });
  }

  async function runWithSessionRecovery({
    scope = {},
    runAttempt,
    needsCanonicalPing = false,
    onAliveAfterSuspect = null,
    signal = null,
  }) {
    throwIfAborted(signal);
    const epoch = sessionEpoch;
    let activeSession = resolveBoundSession(scope);
    if (!activeSession) {
      throw sessionExpiredError();
    }
    const expectedAccountId = scope.accountId || `acc_${activeSession.accountHash}`;

    const assertSameEpoch = () => {
      if (epoch !== sessionEpoch) throw staleSessionExpiredError();
    };
    const assertEpochAndBound = () => {
      assertSameEpoch();
      if (!resolveBoundSession({ accountId: expectedAccountId })) {
        throw sessionExpiredError();
      }
    };

    const handleAliveAfterSuspect = async (session, attemptOutcome) => {
      if (typeof onAliveAfterSuspect === 'function') {
        const fallback = await onAliveAfterSuspect(session, attemptOutcome);
        assertEpochAndBound();
        if (fallback !== undefined) return fallback;
      } else if (attemptOutcome?.remoteNotFoundCandidate === true) {
        throw remoteNotFoundError();
      }
      throw transportUnavailableError();
    };

    const confirmOrHandleSuspect = async (session, attemptOutcome, { clearOnRejected = false, throwTransportOnSuspect = false } = {}) => {
      if (needsCanonicalPing) {
        const probe = await probeSessionSingleFlight(session);
        assertSameEpoch();
        if (probe.status === 'alive') {
          return handleAliveAfterSuspect(session, attemptOutcome);
        }
        if (probe.status !== 'api-rejected') {
          throw transportUnavailableError();
        }
      }
      if (throwTransportOnSuspect) {
        throw transportUnavailableError();
      }
      if (clearOnRejected) {
        clearStaleMemorySession(session);
      }
      throw sessionExpiredError();
    };

    let first = await runAttempt(activeSession);
    assertEpochAndBound();
    if (first.status === 'ok') return first.value;
    if (first.status === 'not-found') throw remoteNotFoundError();
    if (first.status !== 'suspect-auth') throw transportUnavailableError(first.retryable === true);

    // If a concurrent login already rotated sid, retry once with the newer session first.
    const currentAfterFirst = resolveBoundSession({ accountId: expectedAccountId });
    if (!currentAfterFirst) throw sessionExpiredError();
    if (currentAfterFirst.sid !== activeSession.sid) {
      activeSession = currentAfterFirst;
      first = await runAttempt(activeSession);
      assertEpochAndBound();
      if (first.status === 'ok') return first.value;
      if (first.status === 'not-found') throw remoteNotFoundError();
      if (first.status !== 'suspect-auth') throw transportUnavailableError(first.retryable === true);
    }

    // Verify rejection via single-flight canonical JSON ping for non-JSON / binary endpoints.
    if (needsCanonicalPing) {
      const probe = await probeSessionSingleFlight(activeSession);
      assertSameEpoch();
      if (probe.status === 'alive') {
        return handleAliveAfterSuspect(activeSession, first);
      }
      if (probe.status !== 'api-rejected') {
        throw transportUnavailableError();
      }
    }

    const currentBeforeRenew = resolveBoundSession({ accountId: expectedAccountId });
    if (!currentBeforeRenew) {
      // Another concurrent call already cleared the expired session; never cascade silent auth windows.
      throw sessionExpiredError();
    }
    if (currentBeforeRenew.sid !== activeSession.sid) {
      const rotatedReplay = await runAttempt(currentBeforeRenew);
      assertEpochAndBound();
      if (rotatedReplay.status === 'ok') return rotatedReplay.value;
      if (rotatedReplay.status === 'not-found') throw remoteNotFoundError();
      if (rotatedReplay.status !== 'suspect-auth') throw transportUnavailableError();
      return confirmOrHandleSuspect(currentBeforeRenew, rotatedReplay, { clearOnRejected: true });
    }

    const renewed = await renewSilentSingleFlight(activeSession.accountHash, activeSession.canonicalEmail);
    throwIfAborted(signal);
    assertSameEpoch();
    if (!renewed.ok) {
      // A racing interactive login may have replaced the expired sid while silent renewal aborted/failed.
      const latest = resolveBoundSession({ accountId: expectedAccountId });
      if (latest && latest.sid !== activeSession.sid) {
        const latestReplay = await runAttempt(latest);
        assertEpochAndBound();
        if (latestReplay.status === 'ok') return latestReplay.value;
        if (latestReplay.status === 'not-found') throw remoteNotFoundError();
        if (latestReplay.status !== 'suspect-auth') throw transportUnavailableError();
        return confirmOrHandleSuspect(latest, latestReplay, { clearOnRejected: true });
      }
      if (renewed.code === 'AUTH_ACCOUNT_MISMATCH') {
        clearStaleMemorySession(activeSession);
        throw Object.assign(new Error('account mismatch'), { code: 'AUTH_ACCOUNT_MISMATCH' });
      }
      if (renewed.code === 'AUTH_INTERACTIVE_REQUIRED') {
        clearStaleMemorySession(activeSession);
        throw sessionExpiredError();
      }
      // Transient silent-auth errors (network/timeout/cancelled/unavailable) must not expire an active session.
      if (!latest) throw sessionExpiredError();
      throw transportUnavailableError();
    }

    const replaySession = resolveBoundSession({ accountId: expectedAccountId });
    if (!replaySession) throw sessionExpiredError();
    const replay = await runAttempt(replaySession);
    assertEpochAndBound();
    if (replay.status === 'ok') return replay.value;
    if (replay.status === 'not-found') throw remoteNotFoundError();
    if (replay.status !== 'suspect-auth') throw transportUnavailableError();
    return confirmOrHandleSuspect(replaySession, replay, { clearOnRejected: true });
  }

  async function readIdempotentRequest(requestSpec, scope = {}, { signal = null } = {}) {
    throwIfAborted(signal);
    const isNonJsonEndpoint = requestSpec.path !== '/coremail/s/json';
    return runWithSessionRecovery({
      scope,
      signal,
      needsCanonicalPing: isNonJsonEndpoint,
      runAttempt: async (session) => {
        const res = await rawCoremailRequest({ ...requestSpec, session, signal });
        if (res.status === 'alive') return { status: 'ok', value: res.data };
        if (res.status === 'not-found') return { status: 'not-found' };
        if (res.status === 'api-rejected') return { status: 'suspect-auth' };
        if (
          isNonJsonEndpoint
          && (
            res.status === 'health-inconclusive'
            || (res.status === 'request-error' && (res.statusCode === 500 || res.statusCode === 404))
          )
        ) {
          const remoteNotFoundCandidate = res.status === 'request-error'
            && (
              res.statusCode === 404
              || res.errorCode === 'S_PARTIAL_OK'
              || (res.errorCode ? REMOTE_NOT_FOUND_CODES.has(res.errorCode) : false)
            );
          return { status: 'suspect-auth', remoteNotFoundCandidate };
        }
        return { status: 'request-error' };
      },
    });
  }

  async function readIdempotent(func, body, scope = {}) {
    return readIdempotentRequest({
      path: '/coremail/s/json',
      queryParams: { func },
      contentType: 'application/json',
      body: JSON.stringify(body ?? {}),
    }, scope);
  }

  return {
    get capabilities() {
      return Object.freeze({
        available: true,
        supportsFolderRole,
        supportsSentLookup,
        supportsOab,
        supportsReadState,
        supportsAttachmentDownload: effectiveSupportsAttachmentDownload,
        supportsNativeFileActions: effectiveSupportsNativeFileActions,
        supportsRecall: Boolean(supportsRecall),
      });
    },

    async restoreSession(accountHash) {
      const epoch = sessionEpoch;
      const version = sessionVersion;
      const loaded = await sessionStore.read(accountHash);
      if (epoch !== sessionEpoch) return { status: 'absent', session: null };
      if (loaded.status !== 'ok' || !loaded.session) return loaded;
      // Never overwrite a fresher session persisted by a racing login/renewal.
      if (version === sessionVersion && memorySession === null) {
        sessionVersion += 1;
        memorySession = { accountHash, ...loaded.session };
      }
      return loaded;
    },

    async startInteractiveAuth({ accountHash, canonicalEmail }) {
      return completeAndPersistAuth({ mode: 'interactive', accountHash, canonicalEmail });
    },

    async abortAuth({ accountHash }) {
      abortEpochByAccount.set(accountHash, (abortEpochByAccount.get(accountHash) ?? 0) + 1);
      return ipcClient.abort(accountHash);
    },

    async renewSilent(accountHash, canonicalEmail) {
      return renewSilentSingleFlight(accountHash, canonicalEmail);
    },

    async ping(scope = {}) {
      const session = resolveBoundSession(scope);
      if (!session) return { status: 'api-rejected', code: 'SESSION_EXPIRED' };
      return rawCoremailPost('mbox:listMessages', PING_PAYLOAD, session);
    },

    clearMemorySession() {
      sessionVersion += 1;
      memorySession = null;
    },

    reset() {
      sessionEpoch += 1;
      sessionVersion += 1;
      memorySession = null;
      abortEpochByAccount.clear();
      silentInFlightByKey.clear();
      probeInFlightByKey.clear();
      for (const ctrl of activeDownloadControllers) {
        try {
          ctrl.abort();
        } catch {
          // Ignore abort listener failures during reset.
        }
      }
      activeDownloadControllers.clear();
    },

    async disconnect({ accountHash } = {}) {
      // Bump epochs and clear memory synchronously before awaiting IPC/keychain teardown.
      this.reset();
      if (accountHash) {
        abortEpochByAccount.set(accountHash, (abortEpochByAccount.get(accountHash) ?? 0) + 1);
        try {
          await ipcClient.abort(accountHash);
        } catch {
          // Best-effort abort during disconnect.
        }
        try {
          await sessionStore.remove(accountHash);
        } catch {
          // Best-effort persisted session removal.
        }
        try {
          await ipcClient.clearPartition(accountHash);
        } catch {
          // Best-effort webview partition cleanup.
        }
      }
    },

    getOwnerEmails(scope = {}) {
      const session = resolveBoundSession(scope);
      if (!session) return [];
      if (Array.isArray(session.ownerEmails) && session.ownerEmails.length > 0) {
        return [...session.ownerEmails];
      }
      return session.canonicalEmail ? [session.canonicalEmail] : [];
    },

    async syncFolders({ accountId } = {}) {
      const data = await readIdempotent('mbox:getAllFolders', { stats: true }, { accountId });
      const raw = Array.isArray(data?.var) ? data.var : [];
      return { folders: flattenCoremailFolders(raw) };
    },

    async syncMessages({ accountId, folderId, cursor = null, limit = 50 } = {}) {
      const normalizedFolderId = folderId === null || folderId === undefined ? '' : String(folderId).trim();
      if (!normalizedFolderId) {
        throw Object.assign(new Error('invalid folderId'), { code: 'INVALID_INPUT' });
      }
      const parsedStart = cursor === null || cursor === undefined || cursor === ''
        ? 0
        : Number.parseInt(String(cursor), 10);
      const start = Number.isSafeInteger(parsedStart) && parsedStart >= 0 ? parsedStart : 0;
      const pageLimit = Math.min(100, Math.max(1, Number.isSafeInteger(limit) ? limit : 50));
      const data = await readIdempotent('mbox:listMessages', {
        fid: /^\d+$/u.test(normalizedFolderId) ? Number(normalizedFolderId) : normalizedFolderId,
        start,
        limit: pageLimit,
        order: 'receivedDate',
        desc: true,
        summaryWindowSize: pageLimit,
        mode: 'count',
        returnTotal: true,
        skipLockedFolders: false,
        mboxa: '',
        topFirst: true,
        filter: {},
        filterFlags: {},
      }, { accountId });
      const raw = Array.isArray(data?.var) ? data.var : [];
      const total = typeof data?.total === 'number' && Number.isFinite(data.total) && data.total >= 0
        ? Math.trunc(data.total)
        : null;
      const fallbackIso = new Date(clock()).toISOString();
      const items = raw.map((m) => {
        const parsedFrom = parseCoremailAddress(m.from);
        const fromName = typeof m.fromName === 'string' && m.fromName.trim() !== ''
          ? m.fromName.trim()
          : parsedFrom.name;
        const receivedAt = parseCoremailDate(m.receivedDate, fallbackIso);
        const sentAt = parseCoremailDate(m.sentDate, null);
        return {
          serverMid: String(m.id ?? m.mid),
          folderId: normalizedFolderId,
          fromName,
          fromAddr: parsedFrom.email,
          to: parseCoremailAddressList(m.to),
          cc: parseCoremailAddressList(m.cc),
          subject: String(m.subject ?? ''),
          snippet: String(m.summary ?? ''),
          sentAt,
          receivedAt,
          isRead: Boolean(m.flags?.read),
          hasAttachment: Boolean(m.flags?.attached || m.flags?.linkAttached || m.flags?.inlineAttached),
          headersWhitelist: extractWhitelistedHeaders(m.headers, m.hmid),
          bodyText: typeof m.bodyText === 'string' ? m.bodyText : null,
          bodyHtml: typeof m.bodyHtml === 'string' ? m.bodyHtml : null,
        };
      });
      const nextCursor = raw.length === 0
        ? null
        : total !== null
          ? (start + raw.length < total ? String(start + raw.length) : null)
          : (raw.length >= pageLimit ? String(start + raw.length) : null);
      return { items, nextCursor, total };
    },

    async readMessage({ accountId, serverMid, signal = null } = {}) {
      throwIfAborted(signal);
      const normalizedMid = serverMid === null || serverMid === undefined ? '' : String(serverMid).trim();
      if (!normalizedMid) {
        throw Object.assign(new Error('invalid serverMid'), { code: 'INVALID_INPUT' });
      }
      const data = await readIdempotentRequest({
        path: '/coremail/XT5/jsp/readMessage.jsp',
        queryParams: {},
        contentType: 'application/x-www-form-urlencoded',
        body: new URLSearchParams({
          mid: normalizedMid,
          mode: 'html',
          showImages: 'true',
        }).toString(),
      }, { accountId }, { signal });
      const payload = data?.var;
      if (!payload || typeof payload !== 'object') return null;
      if (payload.mail && typeof payload.mail === 'object') {
        const mail = payload.mail;
        const mailInfo = payload.mailInfo && typeof payload.mailInfo === 'object' ? payload.mailInfo : {};
        const fromSource = Array.isArray(mail.from) ? mail.from[0] : (mail.from ?? mailInfo.from);
        const parsedFrom = parseCoremailAddress(fromSource);
        const rawHtml = typeof mail.mainPartData?.content === 'string'
          ? mail.mainPartData.content
          : typeof mail.html?.content === 'string'
            ? mail.html.content
            : typeof mail.bodyHtml === 'string'
              ? mail.bodyHtml
              : null;
        let bodyText = typeof mail.text?.content === 'string' && mail.text.content !== ''
          ? mail.text.content
          : typeof mail.bodyText === 'string' && mail.bodyText !== ''
            ? mail.bodyText
            : null;
        if (bodyText === null && rawHtml !== null && rawHtml !== '') {
          bodyText = extractPlainTextFromHtml(rawHtml);
        }
        const attachments = normalizeCoremailAttachments(mail);
        return {
          serverMid: normalizedMid,
          subject: String(mail.subject ?? mailInfo.subject ?? ''),
          fromName: parsedFrom.name,
          fromAddr: parsedFrom.email,
          to: parseCoremailAddressList(mail.to ?? mailInfo.to),
          cc: parseCoremailAddressList(mail.cc ?? mailInfo.cc),
          sentAt: parseCoremailDate(mailInfo.sentDate ?? mail.sentDate, null),
          receivedAt: parseCoremailDate(mailInfo.receivedDate ?? mail.receivedDate, null),
          isRead: Boolean(mailInfo.flags?.read),
          hasAttachment: Boolean(
            mailInfo.flags?.attached
            || mailInfo.flags?.linkAttached
            || mailInfo.flags?.inlineAttached
            || attachments.length > 0,
          ),
          attachments,
          headersWhitelist: extractWhitelistedHeaders(mail.headers, mailInfo.hmid),
          bodyHtml: rawHtml,
          bodyText,
        };
      }
      const fallbackHtml = typeof payload.bodyHtml === 'string' ? payload.bodyHtml : null;
      let fallbackText = typeof payload.bodyText === 'string' && payload.bodyText !== '' ? payload.bodyText : null;
      if (fallbackText === null && fallbackHtml !== null && fallbackHtml !== '') {
        fallbackText = extractPlainTextFromHtml(fallbackHtml);
      }
      const fallbackAttachments = Array.isArray(payload.attachments) ? payload.attachments : [];
      return {
        ...payload,
        hasAttachment: Boolean(payload.hasAttachment || fallbackAttachments.length > 0),
        attachments: fallbackAttachments,
        bodyHtml: fallbackHtml,
        bodyText: fallbackText,
      };
    },

    async updateReadState({ accountId, serverMid, isRead } = {}) {
      const normalizedMid = serverMid === null || serverMid === undefined ? '' : String(serverMid).trim();
      if (!normalizedMid || typeof isRead !== 'boolean') {
        throw Object.assign(new Error('invalid read-state input'), { code: 'INVALID_INPUT' });
      }
      await readIdempotent('mbox:updateMessageInfos', {
        mids: [normalizedMid],
        flags: { read: isRead },
      }, { accountId });
      return { ok: true };
    },

    /**
     * Stream an attachment directly to disk (Electron main-process `streamDownload`
     * IPC when available; Node streaming fallback for direct `fetchImpl` tests).
     * Reuses `runWithSessionRecovery` (canonical ping + single fallback to
     * `mbox:getMessageData` for non-TRS parts) and TRS two-step Cookie handoff.
     */
    async downloadAttachmentToFile({
      accountId,
      serverMid,
      attachmentId,
      destAccountDir,
      relTempPath,
      maxBytes = MAX_ATTACHMENT_BYTES,
      priority = 'normal',
      onProgress,
      signal,
    } = {}) {
      if (!effectiveSupportsAttachmentDownload) {
        throw Object.assign(new Error('attachment download unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      }
      const normalizedMid = typeof serverMid === 'string' ? serverMid.trim() : '';
      const normalizedAtt = typeof attachmentId === 'string' ? attachmentId.trim() : '';
      if (!normalizedMid || !normalizedAtt || !destAccountDir || !relTempPath) {
        throw Object.assign(new Error('invalid attachment input'), { code: 'INVALID_INPUT' });
      }
      if (signal?.aborted) {
        throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
      }
      const linkController = new AbortController();
      const onExternalAbort = () => linkController.abort();
      if (signal) signal.addEventListener('abort', onExternalAbort, { once: true });
      activeDownloadControllers.add(linkController);
      const effectiveSignal = linkController.signal;
      const boundedMaxBytes = Math.min(
        MAX_ATTACHMENT_BYTES,
        Math.max(1024, Number.isFinite(maxBytes) ? Math.trunc(maxBytes) : MAX_ATTACHMENT_BYTES),
      );
      const destFilePath = join(destAccountDir, relTempPath);
      const isTrs = normalizedAtt.startsWith('trs:');

      const classifyStreamedHead = async ({ status, bodyText, headBuffer, ctLower, cdLower }) => {
        if (status >= 300 && status < 400) return { status: 'suspect-auth' };
        if (status === 401 || status === 403) return { status: 'suspect-auth' };
        if (status !== 200) {
          const errText = bodyText || headBuffer.toString('utf8');
          await rm(destFilePath, { force: true }).catch(() => {});
          if (hasSessionRejectionCode(errText)) return { status: 'suspect-auth', statusCode: status };
          if (hasRemoteNotFoundCode(errText)) return { status: 'not-found', statusCode: status };
          if (!isTrs && (status === 404 || status === 500)) {
            return { status: 'suspect-auth', statusCode: status };
          }
          return { status: 'request-error', statusCode: status, retryable: status === 429 || status >= 500 };
        }
        const mediaType = parseBaseMediaType(ctLower);
        const hasAttachmentDisposition = hasAttachmentContentDisposition(cdLower);
        const headText = headBuffer.toString('utf8');
        if (isBareXmlMediaType(mediaType) && !hasAttachmentDisposition && isCoremailXmlErrorPayload(headText)) {
          await rm(destFilePath, { force: true }).catch(() => {});
          if (hasSessionRejectionCode(headText)) return { status: 'suspect-auth', statusCode: 200 };
          if (hasRemoteNotFoundCode(headText)) return { status: 'not-found', statusCode: 200 };
          return { status: 'request-error', statusCode: 200, retryable: false };
        }
        if (
          mediaType === 'text/x-json'
          || (mediaType === 'application/json' && !hasAttachmentDisposition)
        ) {
          let parsed = null;
          try {
            parsed = JSON.parse(headText);
          } catch {
            parsed = null;
          }
          const jsonCode = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (typeof parsed.code === 'string'
              ? parsed.code
              : (typeof parsed.errorCode === 'string' ? parsed.errorCode : null))
            : null;
          if (jsonCode && jsonCode !== 'S_OK' && isCoremailJsonErrorCode(jsonCode)) {
            await rm(destFilePath, { force: true }).catch(() => {});
            if (SESSION_REJECTION_CODES.has(jsonCode)) return { status: 'suspect-auth' };
            if (REMOTE_NOT_FOUND_CODES.has(jsonCode)) return { status: 'not-found' };
            return { status: 'request-error', retryable: false };
          }
        }
        if (mediaType === 'text/html') {
          if (looksLikeLoginHtml(headText, ctLower)) {
            await rm(destFilePath, { force: true }).catch(() => {});
            return { status: 'suspect-auth' };
          }
          if (!hasAttachmentDisposition && !isTrs) {
            await rm(destFilePath, { force: true }).catch(() => {});
            return { status: 'suspect-auth' };
          }
          if (!hasAttachmentDisposition && isTrs) {
            await rm(destFilePath, { force: true }).catch(() => {});
            return { status: 'request-error', retryable: false };
          }
        }
        return null;
      };

      const streamToTempOnce = async (session, targetUrl, headers) => {
        assertAllowedOrigin(targetUrl);
        return withSlot(async () => {
          if (effectiveSignal.aborted) {
            throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
          }
          if (ipcClient && typeof ipcClient.streamDownload === 'function') {
            let res;
            try {
              res = await ipcClient.streamDownload(
                {
                  accountHash: session.accountHash,
                  url: targetUrl,
                  headers,
                  relTempPath,
                  maxResponseBytes: boundedMaxBytes,
                },
                { signal: effectiveSignal, onProgress },
              );
            } catch (error) {
              if (error instanceof TypeError || error instanceof ReferenceError) throw error;
              await rm(destFilePath, { force: true }).catch(() => {});
              if (error?.code === 'HTTP_ABORTED' || effectiveSignal.aborted) {
                throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
              }
              return { status: 'request-error', retryable: true };
            }
            if (!res?.ok) {
              await rm(destFilePath, { force: true }).catch(() => {});
              const code = typeof res?.code === 'string' ? res.code : 'HTTP_UNAVAILABLE';
              if (code === 'HTTP_RESPONSE_TOO_LARGE') {
                throw Object.assign(new Error('attachment too large'), { code: 'INVALID_INPUT' });
              }
              if (code === 'HTTP_ABORTED' || effectiveSignal.aborted) {
                throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
              }
              return {
                status: 'request-error',
                retryable: code === 'HTTP_NETWORK_ERROR' || code === 'HTTP_TIMEOUT',
              };
            }
            const ct = String(res.headers?.['content-type'] ?? 'application/octet-stream');
            const cd = String(res.headers?.['content-disposition'] ?? '');
            const headBuffer = res.streamed === true && typeof res.headBase64 === 'string'
              ? Buffer.from(res.headBase64, 'base64')
              : Buffer.alloc(0);
            const rejected = await classifyStreamedHead({
              status: res.status,
              headers: res.headers,
              bodyText: typeof res.bodyText === 'string' ? res.bodyText : '',
              headBuffer,
              ctLower: ct.toLowerCase(),
              cdLower: cd.toLowerCase(),
            });
            if (rejected) return rejected;
            if (res.streamed !== true) {
              await rm(destFilePath, { force: true }).catch(() => {});
              return { status: 'request-error' };
            }
            return {
              status: 'ok',
              value: {
                byteSize: Math.max(0, Number(res.byteSize ?? 0) || 0),
                sha256: typeof res.sha256 === 'string' ? res.sha256 : '',
                contentType: ct,
                headBuffer,
              },
            };
          }

          // Node streaming fallback for direct `fetchImpl` tests (still streams to temp file).
          let fh = null;
          let created = false;
          const cleanupTemp = async () => {
            if (fh) {
              await fh.close().catch(() => {});
              fh = null;
            }
            if (created) {
              created = false;
              await rm(destFilePath, { force: true }).catch(() => {});
            }
          };
          try {
            const resp = await fetchImpl(targetUrl, {
              method: 'GET',
              redirect: 'manual',
              headers,
              signal: effectiveSignal,
            });
            const ct = String(resp.headers?.get?.('content-type') ?? 'application/octet-stream');
            const cd = String(resp.headers?.get?.('content-disposition') ?? '');
            const status = Number(resp.status ?? 0);
            if (status >= 300 && status < 400) return { status: 'suspect-auth' };
            if (status === 401 || status === 403) return { status: 'suspect-auth' };
            if (status !== 200) {
              const errText = await readBoundedText(resp).catch((error) => {
                if (error instanceof TypeError || error instanceof ReferenceError) throw error;
                return '';
              });
              if (hasSessionRejectionCode(errText)) return { status: 'suspect-auth', statusCode: status };
              if (hasRemoteNotFoundCode(errText)) return { status: 'not-found', statusCode: status };
              if (!isTrs && (status === 404 || status === 500)) {
                return { status: 'suspect-auth', statusCode: status };
              }
              return { status: 'request-error', statusCode: status, retryable: status === 429 || status >= 500 };
            }

            await mkdir(dirname(destFilePath), { recursive: true });
            fh = await open(destFilePath, 'wx', 0o600);
            created = true;
            const hash = createHash('sha256');
            const headChunks = [];
            let headBytes = 0;
            let total = 0;
            const writeChunk = async (buf) => {
              total += buf.byteLength;
              if (total > boundedMaxBytes) {
                throw Object.assign(new Error('attachment too large'), { code: 'INVALID_INPUT' });
              }
              hash.update(buf);
              if (headBytes < 8192) {
                const take = Math.min(buf.byteLength, 8192 - headBytes);
                headChunks.push(Buffer.from(buf.subarray(0, take)));
                headBytes += take;
              }
              let off = 0;
              while (off < buf.byteLength) {
                const { bytesWritten } = await fh.write(buf, off, buf.byteLength - off);
                if (!bytesWritten) throw new Error('short write');
                off += bytesWritten;
              }
              onProgress?.({ receivedBytes: total, totalBytes: null });
            };
            const reader = resp.body?.getReader?.();
            if (reader) {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
                await writeChunk(buf);
              }
            } else if (typeof resp.arrayBuffer === 'function') {
              const ab = await resp.arrayBuffer();
              await writeChunk(Buffer.from(ab));
            } else {
              throw Object.assign(new Error('binary transport unsupported'), { code: 'TRANSPORT_UNAVAILABLE' });
            }
            await fh.close();
            fh = null;
            const headBuffer = Buffer.concat(headChunks, headBytes);
            const rejected = await classifyStreamedHead({
              status: 200,
              headers: null,
              bodyText: '',
              headBuffer,
              ctLower: ct.toLowerCase(),
              cdLower: cd.toLowerCase(),
            });
            if (rejected) return rejected;
            return {
              status: 'ok',
              value: {
                byteSize: total,
                sha256: `sha256:${hash.digest('hex')}`,
                contentType: ct,
                headBuffer,
              },
            };
          } catch (error) {
            await cleanupTemp();
            if (error instanceof TypeError || error instanceof ReferenceError) throw error;
            if (error?.code === 'HTTP_RESPONSE_TOO_LARGE') {
              throw Object.assign(new Error('attachment too large'), { code: 'INVALID_INPUT' });
            }
            if (error?.code === 'HTTP_ABORTED' || error?.name === 'AbortError' || effectiveSignal.aborted) {
              throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
            }
            if (error?.code === 'INVALID_INPUT' || error?.code === 'TRANSPORT_UNAVAILABLE' || error?.code === 'AUTH_ORIGIN_MISMATCH') {
              throw error;
            }
            return { status: 'request-error', retryable: true };
          }
        }, { priority: priority === 'high' ? 'high' : 'normal' });
      };

      const runOnce = async (session, source = 'mbox-data') => {
        if (isTrs) {
          const params = new URLSearchParams(normalizedAtt.slice(4));
          const key = params.get('key') ?? '';
          const code = params.get('code') ?? '';
          if (!key || !code) {
            throw Object.assign(new Error('invalid trs attachment id'), { code: 'INVALID_INPUT' });
          }
          const viewUrl = `${baseUrl}/coremail/viewDownloadFile.jsp?sid=${encodeURIComponent(session.sid)}&key=${encodeURIComponent(key)}&code=${encodeURIComponent(code)}&locale=zh_CN`;
          assertAllowedOrigin(viewUrl);
          let viewOutcome;
          try {
            viewOutcome = await withSlot(async () => {
              const viewResp = await fetchImpl(viewUrl, {
                method: 'GET',
                redirect: 'manual',
                headers: {
                  cookie: session.cookieString,
                  referer: `${baseUrl}/coremail/XT5/index.jsp?sid=${encodeURIComponent(session.sid)}`,
                },
                signal: effectiveSignal,
              });
              if (viewResp.status >= 300 && viewResp.status < 400) return { status: 'suspect-auth' };
              if (viewResp.status === 401 || viewResp.status === 403) return { status: 'suspect-auth' };
              if (!viewResp.ok) return { status: 'request-error' };
              const viewText = await readBoundedText(viewResp);
              if (looksLikeLoginHtml(viewText, viewResp.headers?.get?.('content-type') ?? '')) {
                return { status: 'suspect-auth' };
              }
              const setCookies = typeof viewResp.headers?.getSetCookie === 'function'
                ? viewResp.headers.getSetCookie()
                : [viewResp.headers?.get?.('set-cookie')].filter(Boolean);
              return { status: 'ok', combinedCookies: mergeCookieString(session.cookieString, setCookies) };
            }, { priority: priority === 'high' ? 'high' : 'normal' });
          } catch (error) {
            if (error instanceof TypeError || error instanceof ReferenceError) throw error;
            if (error?.code === 'HTTP_ABORTED' || error?.name === 'AbortError' || effectiveSignal.aborted) {
              throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
            }
            return { status: 'request-error' };
          }
          if (viewOutcome.status !== 'ok') return viewOutcome;
          const dlUrl = `${baseUrl}/coremail/downloadFile.jsp?code=${encodeURIComponent(code)}&key=${encodeURIComponent(key)}&drct=`;
          return streamToTempOnce(session, dlUrl, {
            cookie: viewOutcome.combinedCookies,
            referer: viewUrl,
          });
        }

        const targetUrl = source === 'getMessageData'
          ? `${baseUrl}/coremail/s?func=mbox%3AgetMessageData&sid=${encodeURIComponent(session.sid)}&mid=${encodeURIComponent(normalizedMid)}&part=${encodeURIComponent(normalizedAtt)}`
          : `${baseUrl}/coremail/mbox-data?sid=${encodeURIComponent(session.sid)}&mid=${encodeURIComponent(normalizedMid)}&part=${encodeURIComponent(normalizedAtt)}`;
        return streamToTempOnce(session, targetUrl, {
          cookie: session.cookieString,
          referer: `${baseUrl}/coremail/XT5/index.jsp?sid=${encodeURIComponent(session.sid)}`,
        });
      };

      try {
        for (let attempt = 0; attempt <= effectiveRetryDelays.length; attempt += 1) {
          try {
            return await runWithSessionRecovery({
              scope: { accountId },
              signal: effectiveSignal,
              needsCanonicalPing: true,
              runAttempt: async (session) => {
                const firstOutcome = await runOnce(session, 'mbox-data');
                if (!isTrs && firstOutcome.status === 'request-error' && firstOutcome.retryable === true) {
                  const fbOutcome = await runOnce(session, 'getMessageData');
                  if (fbOutcome.status === 'ok' || fbOutcome.status === 'not-found' || fbOutcome.status === 'suspect-auth') {
                    return fbOutcome;
                  }
                  return fbOutcome;
                }
                return firstOutcome;
              },
              onAliveAfterSuspect: async (session) => {
                if (isTrs) return undefined;
                const fb = await runOnce(session, 'getMessageData');
                if (fb.status === 'ok') return fb.value;
                if (fb.status === 'not-found' || fb.statusCode === 404) {
                  throw remoteNotFoundError();
                }
                if (fb.status === 'request-error' && fb.retryable === true) {
                  throw transportUnavailableError(true);
                }
                if (Number(fb.statusCode ?? 0) >= 500) {
                  throw transportUnavailableError(true);
                }
                return undefined;
              },
            });
          } catch (err) {
            const canRetry = err?.code === 'TRANSPORT_UNAVAILABLE'
              && err?.retryable === true
              && attempt < effectiveRetryDelays.length
              && !effectiveSignal.aborted;
            if (!canRetry) throw err;
            await sleepWithAbort(effectiveRetryDelays[attempt], effectiveSignal);
          }
        }
        throw transportUnavailableError(false);
      } finally {
        activeDownloadControllers.delete(linkController);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
      }
    },

    async performFileAction({ accountId, action, relPath, suggestedName, confirmDangerous = false } = {}) {
      if (!effectiveSupportsNativeFileActions || !ipcClient || typeof ipcClient.fileAction !== 'function') {
        return { ok: false, code: 'FILE_UNAVAILABLE' };
      }
      // Local-first: OS file actions operate strictly on already-downloaded local files
      // under `mail-attachments/acc_<accountHash>/` (IAM admission is enforced by attachmentStore).
      // When a session is active in memory, require an exact account match; only allow
      // validated `acc_<16-hex>` fallback when no memory session is loaded.
      const normalizedAccountId = typeof accountId === 'string' ? accountId.trim() : '';
      let accountHash = null;
      if (memorySession) {
        if (`acc_${memorySession.accountHash}` !== normalizedAccountId) {
          return { ok: false, code: 'FILE_UNAVAILABLE' };
        }
        accountHash = memorySession.accountHash;
      } else {
        accountHash = /^acc_([0-9a-f]{16})$/u.exec(normalizedAccountId)?.[1] ?? null;
      }
      if (!accountHash) {
        return { ok: false, code: 'FILE_UNAVAILABLE' };
      }
      return ipcClient.fileAction({
        accountHash,
        action,
        relPath,
        suggestedName,
        confirmDangerous: confirmDangerous === true,
      });
    },

    /**
     * Single-shot post-send recall using Coremail XT5 `mbox:recallMessage2`.
     * NEVER auto-retries; any ambiguous failure returns `outcome: 'unknown'`.
     */
    async recallMessage({ accountId, serverMid } = {}) {
      if (!supportsRecall) {
        return { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
      }
      const session = resolveBoundSession({ accountId });
      if (!session) {
        return { outcome: 'rejected_known', errorCode: 'SESSION_EXPIRED' };
      }
      const rawMid = typeof serverMid === 'string' ? serverMid.trim() : '';
      if (!rawMid) {
        return { outcome: 'rejected_known', errorCode: 'INVALID_INPUT' };
      }
      const normalizedMid = rawMid.startsWith('1:') ? rawMid.slice(2) : rawMid;
      const res = await rawCoremailPost('mbox:recallMessage2', { mid: normalizedMid, mboxa: '' }, session);
      if (res.status === 'alive') {
        const resultMap = res.data?.var && typeof res.data.var === 'object' && !Array.isArray(res.data.var)
          ? res.data.var
          : {};
        const recipients = Object.entries(resultMap).map(([emailAddress, status]) => ({
          emailAddress,
          status,
        }));
        return { outcome: 'recalled', recipients };
      }
      return { outcome: 'unknown', errorCode: 'RECALL_UNVERIFIED' };
    },

    /**
     * DeliveryPort: two-step Coremail XT5 compose + optional multipart attachment
     * upload + single-shot deliver. NEVER auto-retries `deliver`!
     */
    async deliver({ accountId, draftSnapshot }) {
      const session = resolveBoundSession({ accountId });
      if (!session) {
        return { outcome: 'rejected_known', errorCode: 'SESSION_EXPIRED' };
      }
      // Step 1: allocate compose ID on Coremail JSON endpoint.
      const init = await rawCoremailPost('mbox:compose', {}, session);
      if (init.status === 'api-rejected') {
        return { outcome: 'rejected_known', errorCode: 'SESSION_EXPIRED' };
      }
      if (init.status !== 'alive') {
        return { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' };
      }
      const composeId = typeof init.data?.var === 'string' ? init.data.var.trim() : '';
      if (!composeId) {
        return { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' };
      }

      // Step 1.5: upload staged attachments sequentially via `upload.jsp?func=directData`.
      // Any upload failure happens BEFORE `deliver`, so returning `rejected_known` is exact.
      const uploadedRefs = [];
      const draftAttachments = Array.isArray(draftSnapshot?.attachments) ? draftSnapshot.attachments : [];
      for (const att of draftAttachments) {
        if (!att || (!Buffer.isBuffer(att.buffer) && !(att.buffer instanceof Uint8Array))) {
          return { outcome: 'rejected_known', errorCode: 'INVALID_INPUT' };
        }
        const safeBuf = Buffer.isBuffer(att.buffer) ? att.buffer : Buffer.from(att.buffer);
        const safeName = String(att.fileName ?? 'attachment').replace(/[\r\n"\\/\u0000-\u001f\u007f]/gu, '_').slice(0, 200) || 'attachment';
        const safeMime = String(att.mimeType ?? 'application/octet-stream').split(';', 1)[0].trim().toLowerCase();
        const contentType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(safeMime) ? safeMime : 'application/octet-stream';
        const boundary = `----HeluoMailBoundary${randomUUID().replace(/-/gu, '')}`;
        const multipartBody = buildMultipartUploadBody({
          boundary,
          fieldName: 'file',
          fileName: safeName,
          mimeType: contentType,
          buffer: safeBuf,
        });
        const uploadUrl = `${baseUrl}/coremail/XT5/jsp/upload.jsp?func=directData&sid=${encodeURIComponent(session.sid)}&composeId=${encodeURIComponent(composeId)}`;
        const uploadHeaders = {
          'content-type': `multipart/form-data; boundary=${boundary}`,
          cookie: session.cookieString,
          referer: `${baseUrl}/coremail/XT5/index.jsp?sid=${encodeURIComponent(session.sid)}`,
        };
        let uploadRaw = '';
        let uploadOk = false;
        try {
          if (ipcClient && typeof ipcClient.httpRequest === 'function') {
            const upRes = await ipcClient.httpRequest({
              kind: 'upload',
              method: 'POST',
              url: uploadUrl,
              headers: uploadHeaders,
              bodyBase64: multipartBody.toString('base64'),
              timeoutMs: 60_000,
              maxResponseBytes: DEFAULT_MAX_RESPONSE_BYTES,
            });
            if (upRes?.ok === true && upRes.status >= 200 && upRes.status < 300) {
              uploadRaw = String(upRes.bodyText ?? '');
              uploadOk = true;
            } else if (upRes && (upRes.status === 302 || upRes.status === 401 || upRes.status === 403)) {
              return { outcome: 'rejected_known', errorCode: 'SESSION_EXPIRED' };
            }
          } else {
            const upResp = await fetchImpl(uploadUrl, {
              method: 'POST',
              headers: uploadHeaders,
              body: multipartBody,
              redirect: 'manual',
            });
            if (upResp && upResp.ok) {
              uploadRaw = await upResp.text();
              uploadOk = true;
            } else if (upResp && (upResp.status === 302 || upResp.status === 401 || upResp.status === 403)) {
              return { outcome: 'rejected_known', errorCode: 'SESSION_EXPIRED' };
            }
          }
        } catch {
          return { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
        }
        if (!uploadOk) {
          return { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
        }
        let parsedUpload = null;
        try {
          parsedUpload = JSON.parse(uploadRaw);
        } catch {
          parsedUpload = null;
        }
        if (parsedUpload && typeof parsedUpload.code === 'string' && SESSION_REJECTION_CODES.has(parsedUpload.code)) {
          return { outcome: 'rejected_known', errorCode: 'SESSION_EXPIRED' };
        }
        const attId = typeof parsedUpload?.var?.attachmentId === 'string' ? parsedUpload.var.attachmentId.trim() : '';
        if (!parsedUpload || parsedUpload.code !== 'S_OK' || !attId) {
          return { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
        }
        uploadedRefs.push({
          id: attId,
          type: 'upload',
          name: typeof parsedUpload.var.fileName === 'string' && parsedUpload.var.fileName.trim()
            ? parsedUpload.var.fileName.trim()
            : safeName,
          size: Number.isFinite(Number(parsedUpload.var.size)) ? Number(parsedUpload.var.size) : safeBuf.byteLength,
        });
      }

      // Step 2: deliver via XT5 compose.jsp — single shot, never retry.
      const isHtml = typeof draftSnapshot?.html === 'string' && draftSnapshot.html.trim() !== '';
      const attrs = {
        to: draftSnapshot.to,
        ...(Array.isArray(draftSnapshot.cc) && draftSnapshot.cc.length > 0 ? { cc: draftSnapshot.cc } : {}),
        ...(Array.isArray(draftSnapshot.bcc) && draftSnapshot.bcc.length > 0 ? { bcc: draftSnapshot.bcc } : {}),
        subject: draftSnapshot.subject,
        content: isHtml ? draftSnapshot.html : draftSnapshot.text,
        isHtml,
        ...(uploadedRefs.length > 0 ? { attachments: uploadedRefs } : {}),
      };
      const res = await rawCoremailRequest({
        path: '/coremail/common/mbox/compose.jsp',
        queryParams: { func: 'mbox:compose' },
        contentType: 'application/json',
        body: JSON.stringify({
          action: 'deliver',
          id: composeId,
          returnInfo: true,
          attrs,
        }),
        session,
      });
      if (res.status === 'alive') {
        const serverMessageId = pickDeliveredMessageId(res.data, composeId);
        if (serverMessageId) {
          return { outcome: 'accepted', serverMessageId };
        }
        return { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' };
      }
      // Network error, timeout, 5xx, api-rejected, or unparseable response -> conservative unknown.
      return { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' };
    },
  };
}

export function buildMultipartUploadBody({ boundary, fieldName = 'file', fileName, mimeType, buffer }) {
  const safeField = String(fieldName).replace(/[\r\n"\\]/gu, '_');
  const safeFile = String(fileName).replace(/[\r\n"\\/\u0000-\u001f\u007f]/gu, '_');
  const head = Buffer.from(
    `--${boundary}\r\n`
    + `Content-Disposition: form-data; name="${safeField}"; filename="${safeFile}"\r\n`
    + `Content-Type: ${mimeType || 'application/octet-stream'}\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return Buffer.concat([head, buffer, tail]);
}

function pickDeliveredMessageId(data, composeId) {
  const candidates = [
    data?.savedSent?.mid,
    data?.var?.savedSent?.mid,
    data?.mid,
    data?.var?.mid,
  ];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === composeId) continue;
    return trimmed;
  }
  return '';
}
