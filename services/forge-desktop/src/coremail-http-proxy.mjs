/**
 * Controlled Chromium-stack HTTP proxy for Coremail (`heluo-coremail-auth` IPC
 * and first-run mail reachability probing).
 *
 * Uses `electron.net.request({ redirect: 'manual', useSessionCookies: false })`
 * instead of `electron.net.fetch()` because Chromium's Fetch implementation
 * strips forbidden request headers (`Cookie`, `Referer`) that Coremail's JSON
 * endpoints require, while `net.request` runs on the same native Chromium TLS
 * and proxy stack without touching default-session cookies.
 */

import { createHash } from 'node:crypto';
import { mkdir, open, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

export const COREMAIL_HTTP_CODES = Object.freeze({
  NETWORK_ERROR: 'HTTP_NETWORK_ERROR',
  TIMEOUT: 'HTTP_TIMEOUT',
  ABORTED: 'HTTP_ABORTED',
  RESPONSE_TOO_LARGE: 'HTTP_RESPONSE_TOO_LARGE',
  ORIGIN_MISMATCH: 'HTTP_ORIGIN_MISMATCH',
  INVALID_REQUEST: 'HTTP_INVALID_REQUEST',
  UNAVAILABLE: 'HTTP_UNAVAILABLE',
});

export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
export const MIN_HTTP_TIMEOUT_MS = 1_000;
export const MAX_HTTP_TIMEOUT_MS = 30_000;
export const MAX_BINARY_TIMEOUT_MS = 60_000;
export const MAX_BINARY_REDIRECTS = 3;
export const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const MAX_TRS_PREFLIGHT_RESPONSE_BYTES = 64 * 1024;
export const MAX_STREAM_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;
export const DEFAULT_STREAM_STALL_TIMEOUT_MS = 30_000;
export const MIN_STREAM_STALL_TIMEOUT_MS = 1_000;
export const MAX_STREAM_STALL_TIMEOUT_MS = 120_000;
export const DEFAULT_STREAM_MAX_DURATION_MS = 30 * 60_000;
export const MIN_STREAM_MAX_DURATION_MS = 5_000;
export const MAX_STREAM_MAX_DURATION_MS = 60 * 60_000;
export const MIN_MAX_RESPONSE_BYTES = 1024;
export const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_BODY_BYTES = 26 * 1024 * 1024;

const MAX_NON200_BODY_BYTES = 16 * 1024;
const MAX_STREAM_HEAD_BYTES = 8 * 1024;
const STREAM_PROGRESS_INTERVAL_MS = 80;

const ALLOWED_API_HEADERS = new Set(['content-type', 'cookie', 'referer']);
// eslint-disable-next-line no-control-regex
const HEADER_INJECTION_RE = /[\r\n\u0000]/u;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u;
const DANGEROUS_ENCODED_PATH_RE = /%(?:2e|2f|5c|00|3b)/iu;
const FORBIDDEN_REDIRECT_EXT_RE = /\.(?:jsp|jspx|do|action|cgi|php|asp|aspx|html|htm)$/u;
const FORBIDDEN_REDIRECT_SEGMENT_SUBSTRING_RE = /(?:login|logout|auth|sso|reauth|signin|signout)/u;
const FORBIDDEN_REDIRECT_SEGMENT_PREFIX_RE = /^(?:index|main|cas|oauth|saml|session|admin|manage)(?:$|[^a-z0-9])/u;
const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
const COOKIE_VALUE_RE = /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/u;
const MAX_MERGED_COOKIE_BYTES = 32 * 1024;
const MAX_ACCUMULATED_SET_COOKIES = 64;

export const ALLOWED_API_PATHS = Object.freeze({
  JSON_RPC: '/coremail/s/json',
  READ_MESSAGE_JSP: '/coremail/XT5/jsp/readMessage.jsp',
  COMPOSE_JSP: '/coremail/common/mbox/compose.jsp',
});

export const ALLOWED_BINARY_PATHS = Object.freeze({
  MBOX_DATA: '/coremail/mbox-data',
  MESSAGE_DATA: '/coremail/s',
  TRS_VIEW: '/coremail/viewDownloadFile.jsp',
  TRS_DOWNLOAD: '/coremail/downloadFile.jsp',
});

export const ALLOWED_UPLOAD_PATHS = Object.freeze({
  DIRECT_DATA: '/coremail/XT5/jsp/upload.jsp',
});

function isAllowedUploadUrl(parsedUrl) {
  if (parsedUrl.hash !== '') return false;
  if (parsedUrl.pathname !== ALLOWED_UPLOAD_PATHS.DIRECT_DATA) return false;
  return getSingleNonEmptyParam(parsedUrl.searchParams, 'func') === 'directData'
    && getSingleNonEmptyParam(parsedUrl.searchParams, 'sid') !== null
    && getSingleNonEmptyParam(parsedUrl.searchParams, 'composeId') !== null;
}

function getSingleNonEmptyParam(searchParams, key) {
  const values = searchParams.getAll(key);
  if (values.length !== 1) return null;
  const val = values[0];
  return typeof val === 'string' && val.trim() !== '' ? val : null;
}

function isAllowedApiUrl(parsedUrl) {
  if (parsedUrl.hash !== '') return false;
  const { pathname, searchParams } = parsedUrl;
  if (pathname === ALLOWED_API_PATHS.JSON_RPC) {
    return getSingleNonEmptyParam(searchParams, 'func') !== null;
  }
  if (pathname === ALLOWED_API_PATHS.READ_MESSAGE_JSP) {
    return getSingleNonEmptyParam(searchParams, 'sid') !== null;
  }
  if (pathname === ALLOWED_API_PATHS.COMPOSE_JSP) {
    return getSingleNonEmptyParam(searchParams, 'func') === 'mbox:compose'
      && getSingleNonEmptyParam(searchParams, 'sid') !== null;
  }
  return false;
}

function isAllowedTrsPreflightUrl(parsedUrl) {
  if (parsedUrl.hash !== '') return false;
  if (parsedUrl.pathname !== ALLOWED_BINARY_PATHS.TRS_VIEW) return false;
  return getSingleNonEmptyParam(parsedUrl.searchParams, 'sid') !== null
    && getSingleNonEmptyParam(parsedUrl.searchParams, 'key') !== null
    && getSingleNonEmptyParam(parsedUrl.searchParams, 'code') !== null;
}

function isAllowedBinaryUrl(parsedUrl) {
  if (parsedUrl.hash !== '') return false;
  const { pathname, searchParams } = parsedUrl;
  if (pathname === ALLOWED_BINARY_PATHS.MBOX_DATA) {
    return getSingleNonEmptyParam(searchParams, 'sid') !== null
      && getSingleNonEmptyParam(searchParams, 'mid') !== null
      && getSingleNonEmptyParam(searchParams, 'part') !== null;
  }
  if (pathname === ALLOWED_BINARY_PATHS.MESSAGE_DATA) {
    return getSingleNonEmptyParam(searchParams, 'func') === 'mbox:getMessageData'
      && getSingleNonEmptyParam(searchParams, 'sid') !== null
      && getSingleNonEmptyParam(searchParams, 'mid') !== null
      && getSingleNonEmptyParam(searchParams, 'part') !== null;
  }
  if (pathname === ALLOWED_BINARY_PATHS.TRS_VIEW) {
    return getSingleNonEmptyParam(searchParams, 'sid') !== null
      && getSingleNonEmptyParam(searchParams, 'key') !== null
      && getSingleNonEmptyParam(searchParams, 'code') !== null;
  }
  if (pathname === ALLOWED_BINARY_PATHS.TRS_DOWNLOAD) {
    return getSingleNonEmptyParam(searchParams, 'key') !== null
      && getSingleNonEmptyParam(searchParams, 'code') !== null;
  }
  return false;
}

function isSafeBinaryRedirectUrl(parsedUrl, expectedOrigin) {
  if (!parsedUrl || expectedOrigin === null) return false;
  if (parsedUrl.protocol !== 'https:' || parsedUrl.origin !== expectedOrigin) return false;
  if (parsedUrl.username !== '' || parsedUrl.password !== '' || parsedUrl.hash !== '') return false;
  const rawPathname = parsedUrl.pathname;
  if (
    rawPathname.includes(';')
    || rawPathname.includes('//')
    || CONTROL_CHAR_RE.test(rawPathname)
    || DANGEROUS_ENCODED_PATH_RE.test(rawPathname)
  ) {
    return false;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return false;
  }
  if (
    decoded.includes(';')
    || decoded.includes('//')
    || decoded.includes('..')
    || decoded.includes('\\')
    || CONTROL_CHAR_RE.test(decoded)
    || !decoded.startsWith('/coremail/')
    || decoded === '/coremail/'
  ) {
    return false;
  }
  // Exact match on the 4 read-only binary whitelist routes (including single-value param checks).
  if (isAllowedBinaryUrl(parsedUrl)) return true;

  const loweredDecoded = decoded.toLowerCase();
  if (loweredDecoded === ALLOWED_BINARY_PATHS.MESSAGE_DATA) {
    return getSingleNonEmptyParam(parsedUrl.searchParams, 'func') === 'mbox:getMessageData';
  }
  if (loweredDecoded.startsWith('/coremail/s/')) return false;
  if (FORBIDDEN_REDIRECT_EXT_RE.test(loweredDecoded)) return false;

  const segments = loweredDecoded.split('/').slice(2).filter(Boolean);
  if (segments.length === 0) return false;
  for (const segment of segments) {
    if (
      FORBIDDEN_REDIRECT_SEGMENT_SUBSTRING_RE.test(segment)
      || FORBIDDEN_REDIRECT_SEGMENT_PREFIX_RE.test(segment)
    ) {
      return false;
    }
  }
  return true;
}

function cookieDomainMatches(cookieDomain, hostname) {
  const host = String(hostname ?? '').toLowerCase();
  const domain = String(cookieDomain ?? '').trim().toLowerCase().replace(/^\.+/u, '');
  if (!host || !domain) return false;
  return host === domain || host.endsWith(`.${domain}`);
}

function cookiePathMatches(cookiePath, pathname) {
  const path = String(cookiePath ?? '').trim();
  if (!path.startsWith('/')) return true;
  if (pathname === path) return true;
  return pathname.startsWith(path.endsWith('/') ? path : `${path}/`);
}

function mergeCookieHeader(existingCookie, setCookieValues, targetUrl, nowMs = Date.now()) {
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
  const targetHost = targetUrl?.hostname ?? '';
  const targetPath = targetUrl?.pathname ?? '/';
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
    let domainMatches = true;
    let pathMatches = true;
    for (let i = 1; i < parts.length; i += 1) {
      const attr = parts[i].trim();
      if (!attr) continue;
      const attrEq = attr.indexOf('=');
      const attrName = (attrEq >= 0 ? attr.slice(0, attrEq) : attr).trim().toLowerCase();
      const attrVal = attrEq >= 0 ? attr.slice(attrEq + 1).trim() : '';
      if (attrName === 'domain' && targetHost) {
        if (!cookieDomainMatches(attrVal, targetHost)) domainMatches = false;
      } else if (attrName === 'path' && attrVal) {
        if (!cookiePathMatches(attrVal, targetPath)) pathMatches = false;
      } else if (attrName === 'max-age') {
        if (/^-?\d+$/u.test(attrVal) && Number.parseInt(attrVal, 10) <= 0) {
          deleted = true;
        }
      } else if (attrName === 'expires' && attrVal) {
        const ts = Date.parse(attrVal);
        if (Number.isFinite(ts) && ts <= nowMs) {
          deleted = true;
        }
      }
    }
    if (!domainMatches || !pathMatches) continue;
    if (deleted) {
      entries.delete(name);
    } else {
      entries.set(name, val);
    }
  }
  const merged = [];
  let totalBytes = 0;
  for (const [name, val] of entries.entries()) {
    const chunk = `${name}=${val}`;
    const nextBytes = totalBytes + (merged.length > 0 ? 2 : 0) + Buffer.byteLength(chunk, 'utf8');
    if (nextBytes > MAX_MERGED_COOKIE_BYTES) break;
    merged.push(chunk);
    totalBytes = nextBytes;
  }
  return merged.join('; ');
}

function parseHttpsOrigin(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function clampInteger(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.trunc(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function normalizeHeaders(rawHeaders, { kind, expectedOrigin }) {
  if (rawHeaders === undefined || rawHeaders === null) return { ok: true, headers: {} };
  if (typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    return { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST };
  }
  const entries = Object.entries(rawHeaders);
  if (kind === 'probe') {
    if (entries.length > 0) return { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST };
    return { ok: true, headers: {} };
  }
  const normalized = {};
  for (const [rawKey, rawVal] of entries) {
    const key = String(rawKey).trim().toLowerCase();
    if (!ALLOWED_API_HEADERS.has(key)) {
      return { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST };
    }
    if (typeof rawVal !== 'string' || HEADER_INJECTION_RE.test(rawVal)) {
      return { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST };
    }
    if (key === 'referer' && rawVal !== '') {
      const refOrigin = parseHttpsOrigin(rawVal);
      if (refOrigin === null || (expectedOrigin !== null && refOrigin !== expectedOrigin)) {
        return { ok: false, code: COREMAIL_HTTP_CODES.ORIGIN_MISMATCH };
      }
    }
    normalized[key] = rawVal;
  }
  return { ok: true, headers: normalized };
}

function pickResponseHeader(rawHeaders, name) {
  if (!rawHeaders || typeof rawHeaders !== 'object') return undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (key.toLowerCase() !== target) continue;
    if (Array.isArray(value)) return value.length > 0 ? String(value[0]) : undefined;
    if (typeof value === 'string') return value;
  }
  return undefined;
}

function pickResponseHeaderValues(rawHeaders, name) {
  if (!rawHeaders || typeof rawHeaders !== 'object') return [];
  const target = name.toLowerCase();
  const values = [];
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (key.toLowerCase() !== target) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item !== '') values.push(item);
      }
    } else if (typeof value === 'string' && value !== '') {
      values.push(value);
    }
  }
  return values;
}

/**
 * Execute a single controlled Coremail HTTP request through Electron's native
 * Chromium network stack (`electron.net.request`).
 *
 * Whole-body `kind: 'binary'` base64 buffering is retired in favor of
 * `executeCoremailStreamDownload(...)`. `kind: 'trs-preflight'` handles only
 * the lightweight `viewDownloadFile.jsp` GET handshake (<= 64 KB text).
 *
 * @param {{
 *   kind: 'probe' | 'api' | 'trs-preflight' | 'upload',
 *   method: 'GET' | 'POST',
 *   url: string,
 *   headers?: Record<string, string>,
 *   body?: string,
 *   bodyBase64?: string,
 *   timeoutMs?: number,
 *   maxResponseBytes?: number,
 * }} request
 * @param {{
 *   netModule: { request: Function },
 *   allowedOrigin?: string | null,
 *   requireAllowedOrigin?: boolean,
 *   signal?: AbortSignal,
 * }} options
 */
export function executeCoremailHttpRequest(request, {
  netModule,
  allowedOrigin = null,
  requireAllowedOrigin = true,
  signal,
} = {}) {
  if (!netModule || typeof netModule.request !== 'function') {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
  }
  if (!request || typeof request !== 'object') {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
  }

  const expectedOrigin = allowedOrigin === null ? null : parseHttpsOrigin(allowedOrigin);
  if (requireAllowedOrigin && expectedOrigin === null) {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
  }

  const { kind, method, url, body, bodyBase64 } = request;
  if (kind !== 'probe' && kind !== 'api' && kind !== 'trs-preflight' && kind !== 'upload') {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
  }
  if (
    (kind === 'probe' && method !== 'GET')
    || (kind === 'api' && method !== 'POST')
    || (kind === 'trs-preflight' && method !== 'GET')
    || (kind === 'upload' && method !== 'POST')
  ) {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
  }
  if (typeof url !== 'string' || url.trim() === '') {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
  }
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username !== '' || parsedUrl.password !== '') {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.ORIGIN_MISMATCH });
  }
  if (expectedOrigin !== null && parsedUrl.origin !== expectedOrigin) {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.ORIGIN_MISMATCH });
  }

  let uploadBuffer = null;
  if (kind === 'probe') {
    if (parsedUrl.pathname !== '/' || parsedUrl.search !== '' || parsedUrl.hash !== '') {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
    if (body !== undefined && body !== null && body !== '') {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
  } else if (kind === 'trs-preflight') {
    if (!isAllowedTrsPreflightUrl(parsedUrl)) {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
    if (body !== undefined && body !== null && body !== '') {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
  } else if (kind === 'upload') {
    if (!isAllowedUploadUrl(parsedUrl)) {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
    if (typeof bodyBase64 !== 'string' || bodyBase64.length === 0) {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
    const estBytes = Math.ceil((bodyBase64.length * 3) / 4);
    if (estBytes > MAX_UPLOAD_BODY_BYTES + 16) {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
    uploadBuffer = Buffer.from(bodyBase64, 'base64');
    if (uploadBuffer.byteLength === 0 || uploadBuffer.byteLength > MAX_UPLOAD_BODY_BYTES) {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
  } else {
    if (!isAllowedApiUrl(parsedUrl)) {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
    if (body !== undefined && body !== null) {
      if (typeof body !== 'string' || Buffer.byteLength(body, 'utf8') > MAX_REQUEST_BODY_BYTES) {
        return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
      }
    }
  }

  const headerCheck = normalizeHeaders(request.headers, { kind, expectedOrigin });
  if (!headerCheck.ok) {
    return Promise.resolve({ ok: false, code: headerCheck.code });
  }
  if (kind === 'upload') {
    const ct = headerCheck.headers['content-type'] ?? '';
    if (!/^multipart\/form-data;\s*boundary=[A-Za-z0-9'()+_,\-./:=?]{1,70}$/iu.test(ct)) {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
  }

  if (signal?.aborted) {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
  }

  const timeoutMs = clampInteger(
    request.timeoutMs,
    DEFAULT_HTTP_TIMEOUT_MS,
    MIN_HTTP_TIMEOUT_MS,
    (kind === 'trs-preflight' || kind === 'upload') ? MAX_BINARY_TIMEOUT_MS : MAX_HTTP_TIMEOUT_MS,
  );
  const maxResponseBytes = clampInteger(
    request.maxResponseBytes,
    kind === 'trs-preflight' ? MAX_TRS_PREFLIGHT_RESPONSE_BYTES : DEFAULT_MAX_RESPONSE_BYTES,
    MIN_MAX_RESPONSE_BYTES,
    kind === 'trs-preflight' ? MAX_TRS_PREFLIGHT_RESPONSE_BYTES : DEFAULT_MAX_RESPONSE_BYTES,
  );

  return new Promise((resolve) => {
    let settled = false;
    let currentReq = null;
    let currentHeaders = { ...headerCheck.headers };
    let hops = 0;
    const visited = new Set([parsedUrl.href]);
    const accumulatedSetCookies = [];

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
    };

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(payload);
    };

    const safeAbort = (targetReq = currentReq) => {
      try {
        targetReq?.abort?.();
      } catch {
        // Ignore abort errors after settlement.
      }
    };

    const onAbort = () => {
      finish({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
      safeAbort();
    };

    const timer = setTimeout(() => {
      finish({ ok: false, code: COREMAIL_HTTP_CODES.TIMEOUT });
      safeAbort();
    }, timeoutMs);
    timer.unref?.();

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const sendHop = (hopUrl) => {
      if (settled) return;
      let hopSettled = false;
      let req;
      try {
        req = netModule.request({
          method,
          url: hopUrl.href,
          redirect: 'manual',
          useSessionCookies: false,
        });
      } catch {
        finish({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
        return;
      }
      currentReq = req;

      for (const [key, value] of Object.entries(currentHeaders)) {
        try {
          req.setHeader(key, value);
        } catch {
          hopSettled = true;
          finish({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
          safeAbort(req);
          return;
        }
      }

      // With `redirect: 'manual'`, Electron fires `redirect` instead of `response`
      // for 3xx replies. Only `kind === 'trs-preflight'` may follow bounded same-origin
      // non-login redirects; `probe`, `api`, and `upload` strictly return 3xx unfollowed.
      req.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
        if (settled || hopSettled) return;
        if (
          kind === 'trs-preflight'
          && hops < MAX_BINARY_REDIRECTS
          && typeof redirectUrl === 'string'
          && redirectUrl.trim() !== ''
        ) {
          let nextUrl = null;
          try {
            nextUrl = new URL(redirectUrl, hopUrl);
          } catch {
            nextUrl = null;
          }
          if (nextUrl && !visited.has(nextUrl.href) && isSafeBinaryRedirectUrl(nextUrl, expectedOrigin)) {
            const hopSetCookies = pickResponseHeaderValues(responseHeaders, 'set-cookie');
            if (hopSetCookies.length > 0) {
              const remainingSlots = Math.max(0, MAX_ACCUMULATED_SET_COOKIES - accumulatedSetCookies.length);
              if (remainingSlots > 0) {
                accumulatedSetCookies.push(...hopSetCookies.slice(0, remainingSlots));
              }
              const mergedCookie = mergeCookieHeader(currentHeaders.cookie, hopSetCookies, nextUrl);
              if (mergedCookie) {
                currentHeaders = { ...currentHeaders, cookie: mergedCookie };
              } else if ('cookie' in currentHeaders) {
                const { cookie: _dropped, ...restHeaders } = currentHeaders;
                currentHeaders = restHeaders;
              }
            }
            hopSettled = true;
            safeAbort(req);
            visited.add(nextUrl.href);
            hops += 1;
            sendHop(nextUrl);
            return;
          }
        }
        hopSettled = true;
        const headers = typeof redirectUrl === 'string' && redirectUrl !== ''
          ? { location: redirectUrl }
          : {};
        finish({
          ok: true,
          status: Number.isInteger(statusCode) ? statusCode : 302,
          headers,
          bodyText: '',
          ...(hops > 0 ? { redirectHops: hops } : {}),
        });
        safeAbort(req);
      });

      req.on('response', (response) => {
        if (settled || hopSettled) return;
        const status = Number.isInteger(response?.statusCode) ? response.statusCode : 0;
        const contentType = pickResponseHeader(response?.headers, 'content-type');
        const contentDisposition = pickResponseHeader(response?.headers, 'content-disposition');
        const location = pickResponseHeader(response?.headers, 'location');
        const setCookies = kind === 'trs-preflight' ? pickResponseHeaderValues(response?.headers, 'set-cookie') : [];
        const outHeaders = {
          ...(contentType !== undefined ? { 'content-type': contentType } : {}),
          ...(contentDisposition !== undefined ? { 'content-disposition': contentDisposition } : {}),
          ...(location !== undefined ? { location } : {}),
        };

        // Reachability probes only inspect HTTP status; abort body transfer immediately.
        if (kind === 'probe') {
          hopSettled = true;
          finish({ ok: true, status, headers: outHeaders, bodyText: '' });
          safeAbort(req);
          return;
        }

        const contentLengthHeader = pickResponseHeader(response?.headers, 'content-length');
        if (typeof contentLengthHeader === 'string' && /^\d+$/u.test(contentLengthHeader.trim())) {
          const declaredBytes = Number.parseInt(contentLengthHeader.trim(), 10);
          if (Number.isSafeInteger(declaredBytes) && declaredBytes > maxResponseBytes) {
            hopSettled = true;
            finish({ ok: false, code: COREMAIL_HTTP_CODES.RESPONSE_TOO_LARGE });
            safeAbort(req);
            return;
          }
        }

        const chunks = [];
        let totalBytes = 0;

        response.on('data', (chunk) => {
          if (settled || hopSettled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > maxResponseBytes) {
            hopSettled = true;
            finish({ ok: false, code: COREMAIL_HTTP_CODES.RESPONSE_TOO_LARGE });
            safeAbort(req);
            return;
          }
          chunks.push(buf);
        });

        response.on('end', () => {
          if (settled || hopSettled) return;
          hopSettled = true;
          const payload = Buffer.concat(chunks, totalBytes);
          const combinedSetCookies = kind === 'trs-preflight' && (accumulatedSetCookies.length > 0 || setCookies.length > 0)
            ? [...accumulatedSetCookies, ...setCookies]
            : [];
          finish({
            ok: true,
            status,
            headers: outHeaders,
            ...(combinedSetCookies.length > 0 ? { setCookies: combinedSetCookies } : {}),
            ...(hops > 0 ? { redirectHops: hops } : {}),
            bodyText: payload.toString('utf8'),
          });
        });

        response.on('error', () => {
          if (settled || hopSettled) return;
          hopSettled = true;
          finish({ ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR });
        });
      });

      req.on('error', () => {
        if (settled || hopSettled) return;
        hopSettled = true;
        finish({ ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR });
      });

      req.on('abort', () => {
        if (settled || hopSettled) return;
        hopSettled = true;
        finish({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
      });

      try {
        if (kind === 'upload' && uploadBuffer) {
          req.write(uploadBuffer);
        } else if (kind === 'api' && typeof body === 'string' && body.length > 0) {
          req.write(body);
        }
        req.end();
      } catch {
        if (!hopSettled) {
          hopSettled = true;
          finish({ ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR });
        }
      }
    };

    sendHop(parsedUrl);
  });
}

async function writeAllBuffer(fileHandle, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesWritten } = await fileHandle.write(buffer, offset, buffer.length - offset);
    if (!Number.isInteger(bytesWritten) || bytesWritten <= 0) {
      throw new Error('short write');
    }
    offset += bytesWritten;
  }
}

/**
 * Stream a controlled Coremail binary attachment GET directly to disk inside
 * the Electron main process, eliminating whole-file base64 IPC buffering.
 *
 * Non-200 responses never create `destFilePath` and return up to 16 KB of
 * `bodyText`. On any error, timeout, abort, or size overrun, any created temp
 * file is closed and unlinked before the returned promise resolves.
 *
 * @param {{
 *   url: string,
 *   headers?: Record<string, string>,
 *   destFilePath: string,
 *   stallTimeoutMs?: number,
 *   maxDurationMs?: number,
 *   maxResponseBytes?: number,
 * }} request
 * @param {{
 *   netModule: { request: Function },
 *   allowedOrigin?: string | null,
 *   requireAllowedOrigin?: boolean,
 *   signal?: AbortSignal,
 *   onProgress?: (progress: { receivedBytes: number, totalBytes: number | null }) => void,
 * }} options
 */
export function executeCoremailStreamDownload(request, {
  netModule,
  allowedOrigin = null,
  requireAllowedOrigin = true,
  signal,
  onProgress,
} = {}) {
  if (!netModule || typeof netModule.request !== 'function') {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
  }
  if (!request || typeof request !== 'object') {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
  }

  const expectedOrigin = allowedOrigin === null ? null : parseHttpsOrigin(allowedOrigin);
  if (requireAllowedOrigin && expectedOrigin === null) {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
  }

  const { url, destFilePath } = request;
  if (typeof url !== 'string' || url.trim() === '' || typeof destFilePath !== 'string' || destFilePath.trim() === '') {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
  }
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username !== '' || parsedUrl.password !== '') {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.ORIGIN_MISMATCH });
  }
  if (expectedOrigin !== null && parsedUrl.origin !== expectedOrigin) {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.ORIGIN_MISMATCH });
  }
  if (!isAllowedBinaryUrl(parsedUrl)) {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
  }

  const headerCheck = normalizeHeaders(request.headers, { kind: 'binary', expectedOrigin });
  if (!headerCheck.ok) {
    return Promise.resolve({ ok: false, code: headerCheck.code });
  }
  if (signal?.aborted) {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
  }

  const stallTimeoutMs = clampInteger(
    request.stallTimeoutMs,
    DEFAULT_STREAM_STALL_TIMEOUT_MS,
    MIN_STREAM_STALL_TIMEOUT_MS,
    MAX_STREAM_STALL_TIMEOUT_MS,
  );
  const maxDurationMs = clampInteger(
    request.maxDurationMs,
    DEFAULT_STREAM_MAX_DURATION_MS,
    MIN_STREAM_MAX_DURATION_MS,
    MAX_STREAM_MAX_DURATION_MS,
  );
  const maxResponseBytes = clampInteger(
    request.maxResponseBytes,
    MAX_STREAM_DOWNLOAD_BYTES,
    MIN_MAX_RESPONSE_BYTES,
    MAX_STREAM_DOWNLOAD_BYTES,
  );

  return new Promise((resolve) => {
    let settled = false;
    let currentReq = null;
    let currentHeaders = { ...headerCheck.headers };
    let hops = 0;
    const visited = new Set([parsedUrl.href]);
    const accumulatedSetCookies = [];

    let fileHandle = null;
    let fileCreated = false;
    let writeChain = Promise.resolve();
    let stallTimer = null;

    const clearTimers = () => {
      if (stallTimer !== null) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      clearTimeout(totalTimer);
      signal?.removeEventListener?.('abort', onAbort);
    };

    const safeAbort = (targetReq = currentReq) => {
      try {
        targetReq?.abort?.();
      } catch {
        // Ignore abort errors after settlement.
      }
    };

    const closeAndRemoveTemp = async () => {
      const fh = fileHandle;
      fileHandle = null;
      if (fh) {
        try {
          await fh.close();
        } catch {
          // Best-effort handle close before unlink.
        }
      }
      if (fileCreated) {
        fileCreated = false;
        try {
          await rm(destFilePath, { force: true });
        } catch {
          // Best-effort temp cleanup.
        }
      }
    };

    const finishSuccess = (payload) => {
      if (settled) return;
      settled = true;
      clearTimers();
      resolve(payload);
    };

    const failWithCleanup = (payload, targetReq = currentReq) => {
      if (settled) return;
      settled = true;
      clearTimers();
      safeAbort(targetReq);
      void writeChain
        .catch(() => {})
        .then(() => closeAndRemoveTemp())
        .then(() => resolve(payload));
    };

    const resetStallTimer = () => {
      if (settled) return;
      if (stallTimer !== null) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.TIMEOUT });
      }, stallTimeoutMs);
      stallTimer.unref?.();
    };

    const onAbort = () => {
      failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
    };

    const totalTimer = setTimeout(() => {
      failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.TIMEOUT });
    }, maxDurationMs);
    totalTimer.unref?.();
    resetStallTimer();

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const sendHop = (hopUrl) => {
      if (settled) return;
      let hopSettled = false;
      let req;
      try {
        req = netModule.request({
          method: 'GET',
          url: hopUrl.href,
          redirect: 'manual',
          useSessionCookies: false,
        });
      } catch {
        failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
        return;
      }
      currentReq = req;
      resetStallTimer();

      for (const [key, value] of Object.entries(currentHeaders)) {
        try {
          req.setHeader(key, value);
        } catch {
          hopSettled = true;
          failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST }, req);
          return;
        }
      }

      req.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
        if (settled || hopSettled) return;
        if (
          hops < MAX_BINARY_REDIRECTS
          && typeof redirectUrl === 'string'
          && redirectUrl.trim() !== ''
        ) {
          let nextUrl = null;
          try {
            nextUrl = new URL(redirectUrl, hopUrl);
          } catch {
            nextUrl = null;
          }
          if (nextUrl && !visited.has(nextUrl.href) && isSafeBinaryRedirectUrl(nextUrl, expectedOrigin)) {
            const hopSetCookies = pickResponseHeaderValues(responseHeaders, 'set-cookie');
            if (hopSetCookies.length > 0) {
              const remainingSlots = Math.max(0, MAX_ACCUMULATED_SET_COOKIES - accumulatedSetCookies.length);
              if (remainingSlots > 0) {
                accumulatedSetCookies.push(...hopSetCookies.slice(0, remainingSlots));
              }
              const mergedCookie = mergeCookieHeader(currentHeaders.cookie, hopSetCookies, nextUrl);
              if (mergedCookie) {
                currentHeaders = { ...currentHeaders, cookie: mergedCookie };
              } else if ('cookie' in currentHeaders) {
                const { cookie: _dropped, ...restHeaders } = currentHeaders;
                currentHeaders = restHeaders;
              }
            }
            hopSettled = true;
            safeAbort(req);
            visited.add(nextUrl.href);
            hops += 1;
            sendHop(nextUrl);
            return;
          }
        }
        hopSettled = true;
        const headers = typeof redirectUrl === 'string' && redirectUrl !== ''
          ? { location: redirectUrl }
          : {};
        finishSuccess({
          ok: true,
          status: Number.isInteger(statusCode) ? statusCode : 302,
          headers,
          streamed: false,
          bodyText: '',
          ...(hops > 0 ? { redirectHops: hops } : {}),
        });
        safeAbort(req);
      });

      req.on('response', (response) => {
        if (settled || hopSettled) return;
        resetStallTimer();
        const status = Number.isInteger(response?.statusCode) ? response.statusCode : 0;
        const contentType = pickResponseHeader(response?.headers, 'content-type');
        const contentDisposition = pickResponseHeader(response?.headers, 'content-disposition');
        const location = pickResponseHeader(response?.headers, 'location');
        const setCookies = pickResponseHeaderValues(response?.headers, 'set-cookie');
        const combinedSetCookies = accumulatedSetCookies.length > 0 || setCookies.length > 0
          ? [...accumulatedSetCookies, ...setCookies]
          : [];
        const outHeaders = {
          ...(contentType !== undefined ? { 'content-type': contentType } : {}),
          ...(contentDisposition !== undefined ? { 'content-disposition': contentDisposition } : {}),
          ...(location !== undefined ? { location } : {}),
        };

        if (status !== 200) {
          const errChunks = [];
          let errBytes = 0;
          let errTruncated = false;
          const finishNon200 = () => {
            if (settled || hopSettled) return;
            hopSettled = true;
            finishSuccess({
              ok: true,
              status,
              headers: outHeaders,
              ...(combinedSetCookies.length > 0 ? { setCookies: combinedSetCookies } : {}),
              ...(hops > 0 ? { redirectHops: hops } : {}),
              streamed: false,
              bodyText: Buffer.concat(errChunks, errBytes).toString('utf8'),
            });
          };
          response.on('data', (chunk) => {
            if (settled || hopSettled || errTruncated) return;
            resetStallTimer();
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            const remaining = MAX_NON200_BODY_BYTES - errBytes;
            if (remaining <= 0) {
              errTruncated = true;
              safeAbort(req);
              finishNon200();
              return;
            }
            const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
            errChunks.push(slice);
            errBytes += slice.length;
            if (buf.length > remaining) {
              errTruncated = true;
              safeAbort(req);
              finishNon200();
            }
          });
          response.on('end', finishNon200);
          response.on('error', () => {
            if (settled || hopSettled) return;
            hopSettled = true;
            failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR }, req);
          });
          return;
        }

        const contentLengthHeader = pickResponseHeader(response?.headers, 'content-length');
        let declaredBytes = null;
        if (typeof contentLengthHeader === 'string' && /^\d+$/u.test(contentLengthHeader.trim())) {
          const parsedLen = Number.parseInt(contentLengthHeader.trim(), 10);
          if (Number.isSafeInteger(parsedLen) && parsedLen >= 0) {
            declaredBytes = parsedLen;
            if (declaredBytes > maxResponseBytes) {
              hopSettled = true;
              failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.RESPONSE_TOO_LARGE }, req);
              return;
            }
          }
        }

        const sha256Hash = createHash('sha256');
        const headChunks = [];
        let headBytes = 0;
        let totalBytes = 0;
        let lastProgressAt = 0;
        let openFailed = false;

        response.pause?.();
        writeChain = writeChain.then(async () => {
          if (settled || hopSettled) return;
          try {
            await mkdir(dirname(destFilePath), { recursive: true });
            if (settled || hopSettled) return;
            const fh = await open(destFilePath, 'wx', 0o600);
            fileCreated = true;
            fileHandle = fh;
            if (settled || hopSettled) {
              await closeAndRemoveTemp();
              return;
            }
            response.resume?.();
          } catch {
            openFailed = true;
            hopSettled = true;
            failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE }, req);
          }
        });

        response.on('data', (chunk) => {
          if (settled || hopSettled || openFailed) return;
          resetStallTimer();
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > maxResponseBytes) {
            hopSettled = true;
            failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.RESPONSE_TOO_LARGE }, req);
            return;
          }
          sha256Hash.update(buf);
          if (headBytes < MAX_STREAM_HEAD_BYTES) {
            const take = Math.min(buf.length, MAX_STREAM_HEAD_BYTES - headBytes);
            headChunks.push(Buffer.from(buf.subarray(0, take)));
            headBytes += take;
          }
          if (fileHandle) response.pause?.();
          writeChain = writeChain.then(async () => {
            if (settled || openFailed || !fileHandle) return;
            try {
              await writeAllBuffer(fileHandle, buf);
              if (!settled && !openFailed) response.resume?.();
            } catch {
              openFailed = true;
              hopSettled = true;
              failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE }, req);
            }
          });
          if (typeof onProgress === 'function') {
            const nowMs = Date.now();
            if (nowMs - lastProgressAt >= STREAM_PROGRESS_INTERVAL_MS) {
              lastProgressAt = nowMs;
              try {
                onProgress({ receivedBytes: totalBytes, totalBytes: declaredBytes });
              } catch {
                // Progress listeners must never abort the stream.
              }
            }
          }
        });

        response.on('end', () => {
          if (settled || hopSettled || openFailed) return;
          writeChain = writeChain.then(async () => {
            if (settled || hopSettled || openFailed) return;
            hopSettled = true;
            const fh = fileHandle;
            fileHandle = null;
            try {
              if (fh) await fh.close();
            } catch {
              failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE }, req);
              return;
            }
            if (typeof onProgress === 'function') {
              try {
                onProgress({ receivedBytes: totalBytes, totalBytes: declaredBytes ?? totalBytes });
              } catch {
                // Ignore progress callback failures.
              }
            }
            finishSuccess({
              ok: true,
              status: 200,
              headers: outHeaders,
              ...(combinedSetCookies.length > 0 ? { setCookies: combinedSetCookies } : {}),
              ...(hops > 0 ? { redirectHops: hops } : {}),
              streamed: true,
              byteSize: totalBytes,
              sha256: `sha256:${sha256Hash.digest('hex')}`,
              headBase64: Buffer.concat(headChunks, headBytes).toString('base64'),
            });
          });
        });

        response.on('error', () => {
          if (settled || hopSettled) return;
          hopSettled = true;
          failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR }, req);
        });
      });

      req.on('error', () => {
        if (settled || hopSettled) return;
        hopSettled = true;
        failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR }, req);
      });

      req.on('abort', () => {
        if (settled || hopSettled) return;
        hopSettled = true;
        failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED }, req);
      });

      try {
        req.end();
      } catch {
        if (!hopSettled) {
          hopSettled = true;
          failWithCleanup({ ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR }, req);
        }
      }
    };

    sendHop(parsedUrl);
  });
}

/**
 * Create a Fetch-compatible probe function backed by `electron.net.request`
 * for the first-run installer's `probeMailReachability` check.
 *
 * @param {{ netModule: { request: Function }, allowedOrigin?: string | null }} options
 */
export function createMailProbeFetch({ netModule, allowedOrigin = null } = {}) {
  if (!netModule || typeof netModule.request !== 'function') return undefined;
  return async function mailProbeFetch(url, init = {}) {
    const result = await executeCoremailHttpRequest(
      {
        kind: 'probe',
        method: 'GET',
        url: String(url),
        timeoutMs: 4_000,
      },
      {
        netModule,
        allowedOrigin,
        requireAllowedOrigin: allowedOrigin !== null,
        signal: init?.signal,
      },
    );
    if (!result.ok) {
      const error = new Error(result.code);
      if (result.code === COREMAIL_HTTP_CODES.TIMEOUT || result.code === COREMAIL_HTTP_CODES.ABORTED) {
        error.name = 'AbortError';
      }
      error.code = result.code;
      throw error;
    }
    return {
      status: result.status,
      ok: result.status >= 200 && result.status < 300,
      headers: new Headers(result.headers ?? {}),
      text: async () => result.bodyText ?? '',
      body: { cancel: async () => {} },
    };
  };
}
