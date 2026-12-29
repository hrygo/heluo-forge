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
export const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const MAX_BINARY_RESPONSE_BYTES = 25 * 1024 * 1024;
export const MIN_MAX_RESPONSE_BYTES = 1024;
export const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;

const ALLOWED_API_HEADERS = new Set(['content-type', 'cookie', 'referer']);
// eslint-disable-next-line no-control-regex
const HEADER_INJECTION_RE = /[\r\n\u0000]/u;

const ALLOWED_API_PATHS = Object.freeze({
  JSON_RPC: '/coremail/s/json',
  READ_MESSAGE_JSP: '/coremail/XT5/jsp/readMessage.jsp',
  COMPOSE_JSP: '/coremail/common/mbox/compose.jsp',
});

const ALLOWED_BINARY_PATHS = Object.freeze({
  MBOX_DATA: '/coremail/mbox-data',
  TRS_VIEW: '/coremail/viewDownloadFile.jsp',
  TRS_DOWNLOAD: '/coremail/downloadFile.jsp',
});

function isAllowedApiUrl(parsedUrl) {
  if (parsedUrl.hash !== '') return false;
  const { pathname, searchParams } = parsedUrl;
  if (pathname === ALLOWED_API_PATHS.JSON_RPC) {
    const func = searchParams.get('func');
    return typeof func === 'string' && func.trim() !== '';
  }
  if (pathname === ALLOWED_API_PATHS.READ_MESSAGE_JSP) {
    const sid = searchParams.get('sid');
    return typeof sid === 'string' && sid.trim() !== '';
  }
  if (pathname === ALLOWED_API_PATHS.COMPOSE_JSP) {
    const func = searchParams.get('func');
    const sid = searchParams.get('sid');
    return func === 'mbox:compose' && typeof sid === 'string' && sid.trim() !== '';
  }
  return false;
}

function isAllowedBinaryUrl(parsedUrl) {
  if (parsedUrl.hash !== '') return false;
  const { pathname, searchParams } = parsedUrl;
  if (pathname === ALLOWED_BINARY_PATHS.MBOX_DATA) {
    const sid = searchParams.get('sid');
    const mid = searchParams.get('mid');
    const part = searchParams.get('part');
    return typeof sid === 'string' && sid.trim() !== ''
      && typeof mid === 'string' && mid.trim() !== ''
      && typeof part === 'string' && part.trim() !== '';
  }
  if (pathname === ALLOWED_BINARY_PATHS.TRS_VIEW) {
    const sid = searchParams.get('sid');
    const key = searchParams.get('key');
    const code = searchParams.get('code');
    return typeof sid === 'string' && sid.trim() !== ''
      && typeof key === 'string' && key.trim() !== ''
      && typeof code === 'string' && code.trim() !== '';
  }
  if (pathname === ALLOWED_BINARY_PATHS.TRS_DOWNLOAD) {
    const key = searchParams.get('key');
    const code = searchParams.get('code');
    return typeof key === 'string' && key.trim() !== ''
      && typeof code === 'string' && code.trim() !== '';
  }
  return false;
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
 * @param {{
 *   kind: 'probe' | 'api' | 'binary',
 *   method: 'GET' | 'POST',
 *   url: string,
 *   headers?: Record<string, string>,
 *   body?: string,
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

  const { kind, method, url, body } = request;
  if (kind !== 'probe' && kind !== 'api' && kind !== 'binary') {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
  }
  if (
    (kind === 'probe' && method !== 'GET')
    || (kind === 'api' && method !== 'POST')
    || (kind === 'binary' && method !== 'GET')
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

  if (kind === 'probe') {
    if (parsedUrl.pathname !== '/' || parsedUrl.search !== '' || parsedUrl.hash !== '') {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
    if (body !== undefined && body !== null && body !== '') {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
  } else if (kind === 'binary') {
    if (!isAllowedBinaryUrl(parsedUrl)) {
      return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
    }
    if (body !== undefined && body !== null && body !== '') {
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

  if (signal?.aborted) {
    return Promise.resolve({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
  }

  const timeoutMs = clampInteger(
    request.timeoutMs,
    DEFAULT_HTTP_TIMEOUT_MS,
    MIN_HTTP_TIMEOUT_MS,
    kind === 'binary' ? MAX_BINARY_TIMEOUT_MS : MAX_HTTP_TIMEOUT_MS,
  );
  const maxResponseBytes = clampInteger(
    request.maxResponseBytes,
    kind === 'binary' ? MAX_BINARY_RESPONSE_BYTES : DEFAULT_MAX_RESPONSE_BYTES,
    MIN_MAX_RESPONSE_BYTES,
    kind === 'binary' ? MAX_BINARY_RESPONSE_BYTES : DEFAULT_MAX_RESPONSE_BYTES,
  );

  return new Promise((resolve) => {
    let settled = false;
    let req;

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

    const safeAbort = () => {
      try {
        req?.abort?.();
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

    try {
      req = netModule.request({
        method,
        url: parsedUrl.href,
        redirect: 'manual',
        useSessionCookies: false,
      });
    } catch {
      finish({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
      return;
    }

    for (const [key, value] of Object.entries(headerCheck.headers)) {
      try {
        req.setHeader(key, value);
      } catch {
        finish({ ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
        safeAbort();
        return;
      }
    }

    // With `redirect: 'manual'`, Electron fires `redirect` instead of `response`
    // for 3xx replies; capture status + location and abort so we never follow.
    req.on('redirect', (statusCode, _method, redirectUrl) => {
      const headers = typeof redirectUrl === 'string' && redirectUrl !== ''
        ? { location: redirectUrl }
        : {};
      finish({
        ok: true,
        status: Number.isInteger(statusCode) ? statusCode : 302,
        headers,
        bodyText: '',
      });
      safeAbort();
    });

    req.on('response', (response) => {
      const status = Number.isInteger(response?.statusCode) ? response.statusCode : 0;
      const contentType = pickResponseHeader(response?.headers, 'content-type');
      const contentDisposition = pickResponseHeader(response?.headers, 'content-disposition');
      const location = pickResponseHeader(response?.headers, 'location');
      const setCookies = kind === 'binary' ? pickResponseHeaderValues(response?.headers, 'set-cookie') : [];
      const outHeaders = {
        ...(contentType !== undefined ? { 'content-type': contentType } : {}),
        ...(contentDisposition !== undefined ? { 'content-disposition': contentDisposition } : {}),
        ...(location !== undefined ? { location } : {}),
      };

      // Reachability probes only inspect HTTP status; abort body transfer immediately.
      if (kind === 'probe') {
        finish({ ok: true, status, headers: outHeaders, bodyText: '' });
        safeAbort();
        return;
      }

      const chunks = [];
      let totalBytes = 0;

      response.on('data', (chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > maxResponseBytes) {
          finish({ ok: false, code: COREMAIL_HTTP_CODES.RESPONSE_TOO_LARGE });
          safeAbort();
          return;
        }
        chunks.push(buf);
      });

      response.on('end', () => {
        const payload = Buffer.concat(chunks, totalBytes);
        if (kind === 'binary') {
          finish({
            ok: true,
            status,
            headers: outHeaders,
            ...(setCookies.length > 0 ? { setCookies } : {}),
            bodyBase64: payload.toString('base64'),
          });
          return;
        }
        finish({
          ok: true,
          status,
          headers: outHeaders,
          bodyText: payload.toString('utf8'),
        });
      });

      response.on('error', () => {
        finish({ ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR });
      });
    });

    req.on('error', () => {
      finish({ ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR });
    });

    req.on('abort', () => {
      finish({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
    });

    try {
      if (kind === 'api' && typeof body === 'string' && body.length > 0) {
        req.write(body);
      }
      req.end();
    } catch {
      finish({ ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR });
    }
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
