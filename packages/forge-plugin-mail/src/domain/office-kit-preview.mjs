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
const MAX_CONCURRENT_CONVERSIONS = 2;
const CONVERSION_TIMEOUT_MS = 45_000;
const MAX_OUTPUT_PDF_BYTES = 50 * 1024 * 1024;

let activeConversions = 0;
const waitQueue = [];
const inFlightConversions = new Map();

function acquireConversionSlot(signal) {
  if (signal?.aborted) return Promise.reject(createAbortError(signal.reason));
  if (activeConversions < MAX_CONCURRENT_CONVERSIONS) {
    activeConversions += 1;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const entry = { resolve, reject, onAbort: null };
    entry.onAbort = () => {
      const idx = waitQueue.indexOf(entry);
      if (idx >= 0) waitQueue.splice(idx, 1);
      reject(createAbortError(signal?.reason));
    };
    signal?.addEventListener?.('abort', entry.onAbort, { once: true });
    waitQueue.push(entry);
  });
}

function releaseConversionSlot() {
  activeConversions = Math.max(0, activeConversions - 1);
  while (activeConversions < MAX_CONCURRENT_CONVERSIONS && waitQueue.length > 0) {
    const next = waitQueue.shift();
    if (!next) break;
    next.cleanup?.();
    activeConversions += 1;
    next.resolve();
  }
}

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
  const singleflightKey = `${accountId}:${messageId}:${attachmentId}:${normExt}:${sourceVersion}`;

  const runConversion = async () => {
    const ownedController = typeof AbortController === 'function' ? new AbortController() : null;
    let timedOut = false;
    const onParentAbort = () => ownedController?.abort(signal?.reason);
    if (signal && ownedController) {
      if (signal.aborted) ownedController.abort(signal.reason);
      else signal.addEventListener?.('abort', onParentAbort, { once: true });
    }
    const effectiveSignal = ownedController ? ownedController.signal : signal;
    const timer = setTimeout(() => {
      timedOut = true;
      ownedController?.abort(Object.assign(new Error('officeKit timeout'), { code: 'timeout' }));
    }, CONVERSION_TIMEOUT_MS);

    await acquireConversionSlot(effectiveSignal);
    try {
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
                bytes: sourceBytes,
                version: sourceVersion,
              };
            },
          },
        }, effectiveSignal);
      } catch (err) {
        if (timedOut) {
          throw new MailError('INVALID_INPUT', { details: { reason: 'parse-timeout' } });
        }
        throw mapOfficeKitError(err, effectiveSignal);
      }

      const rawPdf = result?.pdf;
      const pdfBytes = rawPdf instanceof Uint8Array
        ? rawPdf
        : (rawPdf instanceof ArrayBuffer ? new Uint8Array(rawPdf) : null);
      if (!pdfBytes || pdfBytes.byteLength < 4 || sniffBinaryMime(pdfBytes) !== 'application/pdf') {
        throw new MailError('INVALID_INPUT', { details: { reason: 'corrupt-document' } });
      }
      if (pdfBytes.byteLength > MAX_OUTPUT_PDF_BYTES) {
        throw new MailError('INVALID_INPUT', { details: { reason: 'too-large-for-preview' } });
      }

      return {
        pdf: Buffer.from(pdfBytes.buffer, pdfBytes.byteOffset, pdfBytes.byteLength),
        missingFonts: sanitizeMissingFonts(result?.missingFonts),
        ...(result?.generation !== undefined ? { generation: result.generation } : {}),
        ...(typeof result?.cacheKey === 'string' ? { cacheKey: result.cacheKey } : {}),
      };
    } finally {
      clearTimeout(timer);
      if (signal && ownedController) signal.removeEventListener?.('abort', onParentAbort);
      releaseConversionSlot();
    }
  };

  if (inFlightConversions.has(singleflightKey)) {
    return inFlightConversions.get(singleflightKey);
  }
  const promise = runConversion();
  inFlightConversions.set(singleflightKey, promise);
  try {
    return await promise;
  } finally {
    if (inFlightConversions.get(singleflightKey) === promise) {
      inFlightConversions.delete(singleflightKey);
    }
  }
}
