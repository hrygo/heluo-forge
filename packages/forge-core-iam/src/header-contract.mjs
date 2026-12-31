/**
 * Header names and value rules shared by the request boundary, the transport and
 * configuration validation. Keeping them here prevents a fixed enterprise
 * header name from drifting between the three call sites.
 */

/**
 * Enterprise admission header carrying the exact Heluo release version.
 * Exact-match deployments register each active release's header value.
 */
export const CLIENT_HEADER = 'x-heluo-client';
export const SESSION_HEADER = 'x-deepseek-harness-session-id';
export const SESSION_ID_HEADER = 'x-session-id';
export const COMPACT_HEADER = 'x-deepseek-harness-compact';
export const USER_HEADER = 'x-deepseek-harness-user-id';

/** Native DeepSeek credentials that must never ride the enterprise channel. */
export const LEGACY_AUTH_HEADERS = Object.freeze(['x-dsh-auth-token', 'x-api-key']);

export const AUTHORIZATION_HEADER = 'authorization';

/** Every fixed request header this package writes or removes by name. */
export const ENTERPRISE_HEADERS = Object.freeze([
  CLIENT_HEADER, SESSION_HEADER, SESSION_ID_HEADER, COMPACT_HEADER, USER_HEADER,
]);

/** Names a configurable identity header must never shadow. */
export const RESERVED_REQUEST_HEADERS = Object.freeze([
  ...ENTERPRISE_HEADERS, ...LEGACY_AUTH_HEADERS, AUTHORIZATION_HEADER,
]);

// Header values the transport can actually send: visible ASCII without control
// characters. A value outside it is omitted rather than allowed to fail the
// whole request with an undici header error. Values are trimmed because HTTP
// trims field values anyway.
const SAFE_HEADER_VALUE = /^[\x20-\x7E]+$/u;
const MAX_HEADER_VALUE_LENGTH = 4096;

/**
 * Reduce a value to what the transport can send, or drop it entirely. A
 * missing, blank, non-ASCII/control-character or over-length value returns
 * undefined deliberately: values are never truncated, because a clipped audit
 * id is worse than an absent one. The caller omits that header instead of
 * failing the request (fail-local audit fields).
 */
export function headerValue(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text.length > 0 && text.length <= MAX_HEADER_VALUE_LENGTH && SAFE_HEADER_VALUE.test(text) ? text : undefined;
}

/**
 * Session ids are strings or safe integers; anything else (float, bigint,
 * object) is omitted rather than stringified into a misleading audit id.
 */
export function sessionHeaderValue(value) {
  if (typeof value === 'string') return headerValue(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return headerValue(String(value));
  return undefined;
}

/**
 * Normalise a Headers init to a Headers instance: Headers, a key/value record,
 * or an iterable of pairs. Malformed values are ignored so callers can fall back
 * to the incoming headers instead of failing the whole model call.
 * @param {unknown} value
 * @returns {Headers | undefined}
 */
export function normalizeHeaders(value) {
  if (value instanceof Headers) return new Headers(value);
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object') return undefined;
  try { return new Headers(value); } catch { return undefined; }
}
