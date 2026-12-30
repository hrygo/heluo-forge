/**
 * Private parent-child IPC channel between the desktop shell and the Host's
 * `@heluo/forge-plugin-mail` transport layer (`CORP-DSH-DESIGN-040K §5.1`).
 *
 * Mirrors `iam-channel.mjs`:
 * - Channel tag: `heluo-coremail-auth`
 * - Never exposed to renderer, browser pages, loopback HTTP, or `postMessage`.
 * - Enforces closed-set error codes and validates `accountHash` / `canonicalEmail` suffix.
 * - Also proxies controlled Coremail HTTP requests (`http-request` / `http-abort`)
 *   through the main process Chromium network stack (`electron.net.request`) with
 *   an isolated concurrency queue so auth popups and API/probe calls never block each other.
 */
import { COREMAIL_HTTP_CODES } from './coremail-http-proxy.mjs';

export const COREMAIL_CHANNEL = 'heluo-coremail-auth';
export { COREMAIL_HTTP_CODES };

export const COREMAIL_AUTH_CODES = Object.freeze({
  INTERACTIVE_REQUIRED: 'AUTH_INTERACTIVE_REQUIRED',
  CANCELLED: 'AUTH_CANCELLED',
  TIMEOUT: 'AUTH_TIMEOUT',
  ORIGIN_MISMATCH: 'AUTH_ORIGIN_MISMATCH',
  NETWORK_UNREACHABLE: 'AUTH_NETWORK_UNREACHABLE',
  UNAVAILABLE: 'AUTH_UNAVAILABLE',
  INVALID_REQUEST: 'AUTH_INVALID_REQUEST',
});

const VALID_ERROR_CODES = new Set(Object.values(COREMAIL_AUTH_CODES));
const VALID_HTTP_ERROR_CODES = new Set(Object.values(COREMAIL_HTTP_CODES));
const ACCOUNT_HASH_RE = /^[a-f0-9]{16}$/u;
const MAX_INFLIGHT_HTTP = 8;

export function isValidAccountHash(value) {
  return typeof value === 'string' && ACCOUNT_HASH_RE.test(value);
}
const MAX_ID_LENGTH = 128;
const VALID_MODES = new Set(['silent', 'interactive']);

function normalizeEmailForDomain(rawEmail, emailDomain) {
  if (typeof rawEmail !== 'string' || typeof emailDomain !== 'string') return null;
  const domain = emailDomain.trim().toLowerCase();
  const email = rawEmail.trim().toLowerCase();
  if (!domain || !email || /[\u0000-\u001f\u007f\s]/u.test(email)) return null;
  const parts = email.split('@');
  if (parts.length !== 2 || !parts[0] || parts[1] !== domain) return null;
  return email;
}

function normalizeErrorResult(result) {
  const code = VALID_ERROR_CODES.has(result?.code) ? result.code : COREMAIL_AUTH_CODES.UNAVAILABLE;
  return { ok: false, code };
}

function normalizeHttpErrorResult(result) {
  const code = VALID_HTTP_ERROR_CODES.has(result?.code) ? result.code : COREMAIL_HTTP_CODES.UNAVAILABLE;
  return { ok: false, code };
}

/**
 * Create the parent-process Coremail auth & HTTP proxy IPC channel handler.
 *
 * @param {{
 *   getEmailDomain?: () => string | null,
 *   maxInFlightHttp?: number,
 *   onEvent?: (event: { type: 'channel-error', code: string }) => void,
 * }} [options]
 */
export function createCoremailChannel({
  getEmailDomain = () => null,
  maxInFlightHttp = MAX_INFLIGHT_HTTP,
  onEvent = () => {},
} = {}) {
  let child = null;
  let binding = null;
  let handler = null;
  const inFlightHttp = new Map();

  function abortAllInFlightHttp() {
    for (const controller of inFlightHttp.values()) {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors during teardown.
      }
    }
    inFlightHttp.clear();
  }

  function send(handle, payload) {
    if (!handle?.connected) return;
    const tell = () => onEvent({ type: 'channel-error', code: 'IPC' });
    try {
      handle.send({ ...payload, channel: COREMAIL_CHANNEL }, (error) => {
        if (error) tell();
      });
    } catch {
      tell();
    }
  }

  async function receiveHttpRequest(message, handle) {
    const { id } = message;
    const replyType = 'http-request-result';
    if (handler === null || typeof handler.httpRequest !== 'function') {
      send(handle, { type: replyType, id, ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
      return;
    }
    if (inFlightHttp.has(id)) {
      send(handle, { type: replyType, id, ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });
      return;
    }
    if (inFlightHttp.size >= maxInFlightHttp) {
      send(handle, { type: replyType, id, ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
      return;
    }
    const controller = new AbortController();
    inFlightHttp.set(id, controller);
    try {
      const result = await handler.httpRequest({
        kind: message.kind,
        method: message.method,
        url: message.url,
        headers: message.headers,
        body: message.body,
        ...(typeof message.bodyBase64 === 'string' ? { bodyBase64: message.bodyBase64 } : {}),
        timeoutMs: message.timeoutMs,
        maxResponseBytes: message.maxResponseBytes,
      }, { signal: controller.signal });
      if (result?.ok === true && Number.isInteger(result.status)) {
        const reply = {
          type: replyType,
          id,
          ok: true,
          status: result.status,
          headers: result.headers && typeof result.headers === 'object' ? result.headers : {},
          bodyText: typeof result.bodyText === 'string' ? result.bodyText : '',
        };
        if (typeof result.bodyBase64 === 'string') {
          reply.bodyBase64 = result.bodyBase64;
        }
        if (Array.isArray(result.setCookies) && result.setCookies.length > 0) {
          reply.setCookies = result.setCookies.filter((item) => typeof item === 'string' && item !== '');
        }
        send(handle, reply);
      } else {
        send(handle, { type: replyType, id, ...normalizeHttpErrorResult(result) });
      }
    } catch {
      onEvent({ type: 'channel-error', code: 'HTTP_FAILED' });
      send(handle, { type: replyType, id, ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
    } finally {
      if (inFlightHttp.get(id) === controller) {
        inFlightHttp.delete(id);
      }
    }
  }

  async function receive(message, handle) {
    if (message === null || typeof message !== 'object' || message.channel !== COREMAIL_CHANNEL) return;
    if (typeof message.id !== 'string' || message.id === '' || message.id.length > MAX_ID_LENGTH) return;
    const { type, id } = message;

    if (type === 'http-abort') {
      const controller = inFlightHttp.get(id);
      if (controller) {
        try {
          controller.abort();
        } catch {
          // Ignore abort errors.
        }
      }
      return;
    }

    if (type === 'http-request') {
      await receiveHttpRequest(message, handle);
      return;
    }

    if (type !== 'authenticate' && type !== 'abort' && type !== 'clear-partition') return;

    const replyType = `${type}-result`;
    if (typeof message.accountHash !== 'string' || !ACCOUNT_HASH_RE.test(message.accountHash)) {
      send(handle, { type: replyType, id, ok: false, code: COREMAIL_AUTH_CODES.INVALID_REQUEST });
      return;
    }

    if (handler === null) {
      send(handle, { type: replyType, id, ok: false, code: COREMAIL_AUTH_CODES.UNAVAILABLE });
      return;
    }

    if (type === 'abort') {
      try {
        await handler.abort?.(message.accountHash);
        send(handle, { type: replyType, id, ok: true });
      } catch {
        send(handle, { type: replyType, id, ok: false, code: COREMAIL_AUTH_CODES.UNAVAILABLE });
      }
      return;
    }

    if (type === 'clear-partition') {
      try {
        await handler.clearPartition?.(message.accountHash);
        send(handle, { type: replyType, id, ok: true });
      } catch {
        send(handle, { type: replyType, id, ok: false, code: COREMAIL_AUTH_CODES.UNAVAILABLE });
      }
      return;
    }

    // type === 'authenticate'
    if (!VALID_MODES.has(message.mode)) {
      send(handle, { type: replyType, id, ok: false, code: COREMAIL_AUTH_CODES.INVALID_REQUEST });
      return;
    }
    let emailDomain = null;
    try {
      emailDomain = await getEmailDomain();
      if (!emailDomain && typeof handler.getEmailDomain === 'function') {
        emailDomain = await handler.getEmailDomain();
      }
    } catch {
      emailDomain = null;
    }
    if (!emailDomain) {
      onEvent({ type: 'channel-error', code: 'EMAIL_DOMAIN_UNAVAILABLE' });
      send(handle, { type: replyType, id, ok: false, code: COREMAIL_AUTH_CODES.UNAVAILABLE });
      return;
    }
    const canonicalEmail = normalizeEmailForDomain(message.canonicalEmail, emailDomain);
    if (!canonicalEmail) {
      onEvent({ type: 'channel-error', code: 'INVALID_EMAIL' });
      send(handle, { type: replyType, id, ok: false, code: COREMAIL_AUTH_CODES.INVALID_REQUEST });
      return;
    }

    try {
      const result = await handler.authenticate({
        mode: message.mode,
        accountHash: message.accountHash,
        canonicalEmail,
      });
      if (result?.ok === true && typeof result.sid === 'string' && result.sid.length > 0 && typeof result.cookieString === 'string' && result.cookieString.length > 0) {
        send(handle, {
          type: replyType,
          id,
          ok: true,
          sid: result.sid,
          cookieString: result.cookieString,
          auth: result.auth ?? null,
          finalUrl: typeof result.finalUrl === 'string' ? result.finalUrl : '',
        });
      } else {
        send(handle, { type: replyType, id, ...normalizeErrorResult(result) });
      }
    } catch {
      onEvent({ type: 'channel-error', code: 'AUTH_FAILED' });
      send(handle, { type: replyType, id, ok: false, code: COREMAIL_AUTH_CODES.UNAVAILABLE });
    }
  }

  return {
    serve(service) {
      handler = service && (typeof service.authenticate === 'function' || typeof service.httpRequest === 'function')
        ? service
        : null;
    },

    attach(handle) {
      if (!handle?.connected || child === handle) return;
      if (binding !== null) {
        abortAllInFlightHttp();
        binding.handle.removeListener?.('message', binding.onMessage);
        binding.handle.removeListener?.('disconnect', binding.onDisconnect);
        binding = null;
      }
      child = handle;
      const onMessage = (message) => {
        if (child === handle) void receive(message, handle);
      };
      const onDisconnect = () => {
        if (child !== handle) return;
        child = null;
        abortAllInFlightHttp();
        handle.removeListener?.('message', onMessage);
        handle.removeListener?.('disconnect', onDisconnect);
        if (binding?.handle === handle) binding = null;
      };
      binding = { handle, onMessage, onDisconnect };
      handle.once('disconnect', onDisconnect);
      handle.on('message', onMessage);
    },
  };
}
