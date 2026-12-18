/** Fixed plugin error codes (P5), failure sanitization for logs, and activation errors. */

export const ERROR_CODES = Object.freeze({
  HOST_CAPABILITY_UNAVAILABLE: 'WORKSPACE_RECENCY_HOST_CAPABILITY_UNAVAILABLE',
  REORDER_FAILED: 'WORKSPACE_RECENCY_REORDER_FAILED',
});

/** Upper bound for one sanitized failure message written to Host logs. */
export const MAX_FAILURE_MESSAGE_LENGTH = 160;
const MAX_FAILURE_NAME_LENGTH = 80;

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const LONG_HEX = /\b[0-9a-f]{16,}\b/giu;
const OPAQUE_ID = /\b(?=[A-Za-z0-9_-]{16,}\b)(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]+\b/gu;
const WINDOWS_PATH = /\b[A-Za-z]:[\\/][^\s"'`<>()[\]{}]*/gu;
const UNC_PATH = /\\\\[^\s"'`<>()[\]{}]+/gu;
const ABSOLUTE_PATH = /(^|[\s(=:'"`[,;])\/[^\s"'`<>()[\]{}]+/gu;
const RELATIVE_PATH = /(^|[\s(=:'"`[,;])(?:~|\.{1,2})?[^\s"'`<>()[\]{}]*[\\/][^\s"'`<>()[\]{}]*/gu;

function normalizeFailureName(value) {
  if (typeof value !== 'string') return 'Error';
  const text = value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim();
  if (text === '') return 'Error';
  return text.length > MAX_FAILURE_NAME_LENGTH ? text.slice(0, MAX_FAILURE_NAME_LENGTH) : text;
}

/**
 * Sanitize a failure message for Host logs: remove line breaks, paths and
 * opaque identifiers, collapse whitespace and bound the length.
 *
 * @param {unknown} value - raw host message candidate.
 * @returns {string} single-line text that carries no paths or session identifiers.
 */
export function sanitizeFailureMessage(value) {
  if (value === undefined || value === null) return '';
  let text = String(value)
    .replace(/[\r\n\t]+/gu, ' ')
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(UUID, '<id>')
    .replace(LONG_HEX, '<id>')
    .replace(WINDOWS_PATH, '<path>')
    .replace(UNC_PATH, '<path>')
    .replace(ABSOLUTE_PATH, '$1<path>')
    .replace(RELATIVE_PATH, '$1<path>')
    .replace(OPAQUE_ID, '<id>')
    .replace(/\s+/gu, ' ')
    .trim();
  if (text.length > MAX_FAILURE_MESSAGE_LENGTH) {
    text = `${text.slice(0, MAX_FAILURE_MESSAGE_LENGTH - 1)}…`;
  }
  return text;
}

/**
 * Turn any thrown value into the fixed failure record passed to the log sink.
 * Unknown exceptions stay identifiable by their `name`; only the message is
 * redacted and length-limited.
 *
 * @param {unknown} error - caught exception.
 * @param {string} code - one of {@link ERROR_CODES}.
 * @returns {{code: string, name: string, message: string}} sanitized failure record.
 */
export function describeFailure(error, code) {
  const name = normalizeFailureName(error?.name);
  let raw = '';
  if (typeof error?.message === 'string') raw = error.message;
  else if (typeof error === 'string') raw = error;
  else if (error !== null && typeof error !== 'object' && typeof error !== 'function') raw = String(error);
  return { code, name, message: sanitizeFailureMessage(raw) };
}

/** Host capability or activation failure raised by the plugin's own admission checks. */
export class WorkspaceRecencyError extends Error {
  /**
   * @param {string} code - one of {@link ERROR_CODES}.
   * @param {string} message - operator-readable reason, free of paths and session content.
   */
  constructor(code, message) {
    super(message);
    this.name = 'WorkspaceRecencyError';
    this.code = code;
  }
}
