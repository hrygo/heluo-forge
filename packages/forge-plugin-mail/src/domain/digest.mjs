/**
 * RFC 8785 JCS canonicalization and authoritative `fmail-draft-digest-v1` digest.
 */
import { createHash } from 'node:crypto';

export const DRAFT_DIGEST_SCHEMA = 'fmail-draft-digest-v1';

/**
 * Serialize a JSON value according to RFC 8785 (JCS):
 * UTF-16 code unit key order, no extra whitespace, normalized numbers/strings.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalizeJcs(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('JCS cannot serialize non-finite numbers');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJcs(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJcs(value[key])}`).join(',')}}`;
  }
  throw new TypeError(`JCS cannot serialize type ${typeof value}`);
}

/**
 * Normalize a single mailbox address to lowercase trimmed form.
 */
export function normalizeMailbox(address) {
  return String(address ?? '').trim().toLowerCase();
}

/**
 * Normalize subject string to Unicode NFC.
 */
export function normalizeSubject(subject) {
  return String(subject ?? '').normalize('NFC');
}

/**
 * Normalize plain-text body to Unicode NFC with LF line endings.
 */
export function normalizeBodyText(text) {
  return String(text ?? '').replace(/\r\n?/gu, '\n').normalize('NFC');
}

/**
 * Compute authoritative `draftDigest = "sha256:" + lowercase(SHA-256(JCS(...)))`.
 *
 * @param {{
 *   employeeScope: string,
 *   accountId: string,
 *   from: string,
 *   to: string[],
 *   cc: string[],
 *   bcc: string[],
 *   subject: string,
 *   text: string,
 *   html?: string,
 *   kind: 'new' | 'reply' | 'reply_all' | 'forward',
 *   sourceMessageId?: string | null,
 *   thread?: { inReplyTo?: string | null, references?: string[] } | null,
 *   attachments?: Array<{ attachmentId: string, fileName: string, mimeType: string, byteSize: number, sha256: string }>,
 * }} input
 * @returns {string}
 */
export function computeDraftDigest(input) {
  const normalizedAttachments = Array.isArray(input.attachments)
    ? input.attachments
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        attachmentId: String(item.attachmentId ?? ''),
        fileName: String(item.fileName ?? ''),
        mimeType: String(item.mimeType ?? ''),
        byteSize: Number(item.byteSize ?? 0),
        sha256: String(item.sha256 ?? ''),
      }))
      .sort((a, b) => (a.attachmentId < b.attachmentId ? -1 : a.attachmentId > b.attachmentId ? 1 : 0))
    : [];
  const payload = {
    schema: DRAFT_DIGEST_SCHEMA,
    employeeScope: String(input.employeeScope ?? ''),
    accountId: String(input.accountId ?? ''),
    from: normalizeMailbox(input.from),
    to: (Array.isArray(input.to) ? input.to : []).map(normalizeMailbox),
    cc: (Array.isArray(input.cc) ? input.cc : []).map(normalizeMailbox),
    bcc: (Array.isArray(input.bcc) ? input.bcc : []).map(normalizeMailbox),
    subject: normalizeSubject(input.subject),
    text: normalizeBodyText(input.text),
    ...(typeof input.html === 'string' && input.html.trim() !== ''
      ? { html: normalizeBodyText(input.html) }
      : {}),
    kind: String(input.kind ?? 'new'),
    sourceMessageId: input.sourceMessageId ? String(input.sourceMessageId) : null,
    thread: {
      inReplyTo: input.thread?.inReplyTo ? String(input.thread.inReplyTo) : null,
      references: Array.isArray(input.thread?.references)
        ? input.thread.references.map((item) => String(item))
        : [],
    },
    attachments: normalizedAttachments,
  };
  const canonical = canonicalizeJcs(payload);
  return `sha256:${createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
}
