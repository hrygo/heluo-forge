/**
 * Lazy, on-demand adapter over DSH Host `ctx.officeKit.convert()` (`dsh-office-kit`, baseline in `.dsh-version`).
 *
 * Security & P12 invariants:
 * - Zero startup probe or conversion work during plugin `apply()`.
 * - Never copies mail attachments into any DSH workspace; passes in-memory bytes via `source.read`.
 * - Verifies `%PDF` magic bytes on every converted buffer before returning to the HTTP route.
 * - Sanitizes `missingFonts` to bounded plain strings for user transparency.
 */
import { createAbortError } from '../tool-schema-validator.mjs';
import { MailError } from '../transport/error-map.mjs';
import { sniffBinaryMime } from './attachment-preview.mjs';

export const OFFICE_KIT_EXTENSIONS = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx']);

const MAX_MISSING_FONTS = 16;
const MAX_FONT_NAME_CHARS = 80;

function sanitizeMissingFonts(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    // Strip control chars and bound length so header/banner rendering stays safe.
    // eslint-disable-next-line no-control-regex
    const clean = item.replace(/[\u0000-\u001f\u007f]/gu, '').trim().slice(0, MAX_FONT_NAME_CHARS);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_MISSING_FONTS) break;
  }
  return out;
}

function mapOfficeKitError(err, signal) {
  if (err instanceof MailError) return err;
  if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') return err;
  if (signal?.aborted || (signal && err === signal.reason)) {
    return createAbortError(signal.reason ?? err);
  }
  const code = typeof err?.code === 'string' ? err.code.trim().toLowerCase() : '';
  switch (code) {
    case 'input-too-large':
    case 'output-too-large':
      return new MailError('INVALID_INPUT', { details: { reason: 'too-large-for-preview' } });
    case 'invalid-document':
    case 'invalid-output':
    case 'unsupported-format':
      return new MailError('INVALID_INPUT', { details: { reason: 'corrupt-document' } });
    case 'timeout':
      return new MailError('INVALID_INPUT', { details: { reason: 'parse-timeout' } });
    case 'unavailable':
    case 'busy':
    case 'source-changed':
    default:
      return new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'office-kit-unavailable' } });
  }
}

/**
 * Convert an in-memory Office attachment buffer to PDF using Host `officeKit.convert()`.
 *
 * @param {{ officeKit: any, accountId: string, messageId: string, attachmentId: string, extension: string, buffer: Uint8Array | Buffer, version: string, signal?: AbortSignal }} input
 * @returns {Promise<{ pdf: Buffer, missingFonts: string[], generation?: number, cacheKey?: string }>}
 */
export async function renderOfficeAttachmentToPdf({
  officeKit,
  accountId,
  messageId,
  attachmentId,
  extension,
  buffer,
  version,
  signal,
}) {
  const normExt = String(extension ?? '').trim().toLowerCase().replace(/^\./u, '');
  if (!OFFICE_KIT_EXTENSIONS.has(normExt)) {
    throw new MailError('INVALID_INPUT', { details: { reason: 'unsupported-preview-type' } });
  }
  if (signal?.aborted) {
    throw createAbortError(signal.reason);
  }
  if (!officeKit || typeof officeKit.convert !== 'function') {
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'office-kit-unavailable' } });
  }
  const sourceBytes = buffer instanceof Uint8Array ? buffer : Buffer.from(buffer ?? []);
  const sourceVersion = String(version ?? '1');

  let result;
  try {
    result = await officeKit.convert({
      extension: normExt,
      priority: 'foreground',
      source: {
        key: `forge-mail:${accountId}:${messageId}:${attachmentId}`,
        version: sourceVersion,
        bytes: sourceBytes.byteLength,
        read: async (upstream, maxBytes) => {
          upstream?.throwIfAborted?.();
          if (typeof maxBytes === 'number' && sourceBytes.byteLength > maxBytes) {
            throw new MailError('INVALID_INPUT', { details: { reason: 'too-large-for-preview' } });
          }
          return {
            bytes: Uint8Array.from(sourceBytes),
            version: sourceVersion,
          };
        },
      },
    }, signal);
  } catch (err) {
    throw mapOfficeKitError(err, signal);
  }

  const rawPdf = result?.pdf;
  const pdfBytes = rawPdf instanceof Uint8Array
    ? rawPdf
    : (rawPdf instanceof ArrayBuffer ? new Uint8Array(rawPdf) : null);
  if (!pdfBytes || pdfBytes.byteLength < 4 || sniffBinaryMime(pdfBytes) !== 'application/pdf') {
    throw new MailError('INVALID_INPUT', { details: { reason: 'corrupt-document' } });
  }

  return {
    pdf: Buffer.from(pdfBytes.buffer, pdfBytes.byteOffset, pdfBytes.byteLength),
    missingFonts: sanitizeMissingFonts(result?.missingFonts),
    ...(result?.generation !== undefined ? { generation: result.generation } : {}),
    ...(typeof result?.cacheKey === 'string' ? { cacheKey: result.cacheKey } : {}),
  };
}
