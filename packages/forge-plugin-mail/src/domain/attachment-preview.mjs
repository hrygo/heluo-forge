/**
 * Single authoritative attachment preview & size-guard contract shared between
 * Host binary attachment routes and the browser client bundle.
 * Pure ESM with zero Node-only imports.
 */

export const MAX_ATTACHMENT_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;
export const MAX_STRUCTURED_TEXT_PREVIEW_BYTES = 5 * 1024 * 1024;
export const MAX_OFFICE_PREVIEW_BYTES = 25 * 1024 * 1024;
export const MAX_MEDIA_PREVIEW_BYTES = 100 * 1024 * 1024;

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
export const DOC_MIME = 'application/msword';
export const XLS_MIME = 'application/vnd.ms-excel';
export const PPT_MIME = 'application/vnd.ms-powerpoint';

export const OFFICE_PREVIEW_MIMES = new Set([DOCX_MIME, XLSX_MIME, PPTX_MIME]);
export const LEGACY_OFFICE_PREVIEW_MIMES = new Set([DOC_MIME, XLS_MIME, PPT_MIME]);
export const ALL_OFFICE_PREVIEW_MIMES = new Set([...OFFICE_PREVIEW_MIMES, ...LEGACY_OFFICE_PREVIEW_MIMES]);

export const RASTER_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif',
]);

export const TEXT_PREVIEW_MIMES = new Set([
  'text/plain',
  'text/csv',
  'text/markdown',
  'text/xml',
  'text/yaml',
  'text/x-yaml',
  'text/tab-separated-values',
  'text/javascript',
  'text/css',
  'application/json',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
]);

export const INLINE_PREVIEW_MIMES = new Set([
  ...RASTER_IMAGE_MIMES,
  'application/pdf',
  ...TEXT_PREVIEW_MIMES,
]);

const FORBIDDEN_PREVIEW_MIMES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
]);

const MIME_ALIASES = new Map([
  ['image/jpg', 'image/jpeg'],
  ['image/pjpeg', 'image/jpeg'],
  ['image/x-png', 'image/png'],
  ['image/x-ms-bmp', 'image/bmp'],
  ['text/x-markdown', 'text/markdown'],
  ['text/x-csv', 'text/csv'],
  ['application/x-javascript', 'text/javascript'],
  ['application/javascript', 'text/javascript'],
  ['text/x-log', 'text/plain'],
]);

const MIME_BY_EXTENSION = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
  ['.avif', 'image/avif'],
  ['.pdf', 'application/pdf'],
  ['.doc', DOC_MIME],
  ['.xls', XLS_MIME],
  ['.ppt', PPT_MIME],
  ['.docx', DOCX_MIME],
  ['.xlsx', XLSX_MIME],
  ['.pptx', PPTX_MIME],
  ['.csv', 'text/csv'],
  ['.tsv', 'text/tab-separated-values'],
  ['.json', 'application/json'],
  ['.md', 'text/markdown'],
  ['.markdown', 'text/markdown'],
  ['.xml', 'text/xml'],
  ['.yml', 'text/yaml'],
  ['.yaml', 'text/yaml'],
  ['.txt', 'text/plain'],
  ['.log', 'text/plain'],
  ['.sql', 'text/plain'],
  ['.ini', 'text/plain'],
  ['.conf', 'text/plain'],
  ['.cfg', 'text/plain'],
  ['.properties', 'text/plain'],
  ['.toml', 'text/plain'],
  ['.sh', 'text/plain'],
  ['.py', 'text/plain'],
  ['.java', 'text/plain'],
  ['.js', 'text/plain'],
  ['.mjs', 'text/plain'],
  ['.cjs', 'text/plain'],
  ['.ts', 'text/plain'],
  ['.tsx', 'text/plain'],
  ['.jsx', 'text/plain'],
  ['.css', 'text/plain'],
  ['.diff', 'text/plain'],
  ['.patch', 'text/plain'],
]);

function extractLowerExt(fileName) {
  const name = String(fileName ?? '').trim().toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return '';
  return name.slice(dot);
}

/**
 * Sniff binary magic bytes for safe raster images and PDF only.
 * Never returns SVG or HTML.
 *
 * @param {Uint8Array | ArrayBuffer | null | undefined} input
 * @returns {string | null}
 */
export function sniffBinaryMime(input) {
  if (!input) return null;
  const bytes = input instanceof Uint8Array
    ? input
    : input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : null;
  if (!bytes || bytes.length < 2) return null;

  if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return 'application/pdf';
  }
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 6
    && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }
  if (
    bytes.length >= 16
    && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === 'avif' || brand === 'avis') {
      return 'image/avif';
    }
  }
  return null;
}

/**
 * Guard against active markup (SVG / HTML) disguised as an image MIME or extension.
 *
 * @param {Uint8Array | ArrayBuffer | null | undefined} input
 * @returns {boolean}
 */
export function looksLikeActiveMarkup(input) {
  if (!input) return false;
  const bytes = input instanceof Uint8Array
    ? input
    : input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : null;
  if (!bytes || bytes.length === 0) return false;
  const sliceLen = Math.min(bytes.length, 512);
  let text = '';
  for (let i = 0; i < sliceLen; i += 1) {
    const code = bytes[i];
    if (code === 0) continue;
    text += String.fromCharCode(code);
  }
  const normalized = text.replace(/^\uFEFF/u, '').trimStart().toLowerCase();
  if (normalized.startsWith('<svg') || normalized.startsWith('<!doctype html') || normalized.startsWith('<html')) {
    return true;
  }
  if (normalized.startsWith('<?xml') && normalized.includes('<svg')) {
    return true;
  }
  return false;
}

/**
 * Infer a normalized attachment MIME type from declared Content-Type and filename.
 * Active markup MIMEs (`image/svg+xml`, `text/html`, `application/xhtml+xml`) are
 * preserved untouched so callers strictly treat them as non-previewable.
 *
 * @param {string} fileName
 * @param {string} [declaredMime]
 * @returns {string}
 */
export function inferAttachmentMime(fileName, declaredMime = '') {
  const rawBase = String(declaredMime ?? '').split(';', 1)[0].trim().toLowerCase();
  const normalized = MIME_ALIASES.get(rawBase) ?? rawBase;
  if (FORBIDDEN_PREVIEW_MIMES.has(normalized)) {
    return normalized;
  }
  if (normalized && normalized !== 'application/octet-stream' && normalized !== 'binary/octet-stream') {
    return normalized;
  }
  const ext = extractLowerExt(fileName);
  return MIME_BY_EXTENSION.get(ext) ?? 'application/octet-stream';
}

/**
 * Classify whether an attachment can be safely previewed inline and why not.
 *
 * @param {{ fileName?: string, mimeType?: string, byteSize?: number }} attachment
 * @returns {{ previewable: boolean, kind: 'image' | 'pdf' | 'doc' | 'xls' | 'ppt' | 'docx' | 'xlsx' | 'pptx' | 'csv' | 'markdown' | 'text' | 'none', mime: string, reason: null | 'exceeds_download_limit' | 'too_large_for_preview' | 'unsupported_type', supportsHighFidelity?: boolean, requiresOfficeKit?: boolean }}
 */
export function classifyAttachmentPreview({ fileName = '', mimeType = '', byteSize = 0 } = {}) {
  const mime = inferAttachmentMime(fileName, mimeType);
  const ext = extractLowerExt(fileName);
  const size = Number.isFinite(byteSize) && byteSize > 0 ? byteSize : 0;
  if (size > MAX_ATTACHMENT_DOWNLOAD_BYTES) {
    return { previewable: false, kind: 'none', mime, reason: 'exceeds_download_limit' };
  }
  if (FORBIDDEN_PREVIEW_MIMES.has(mime)) {
    return { previewable: false, kind: 'none', mime, reason: 'unsupported_type' };
  }
  if (mime === DOCX_MIME || (ext === '.docx' && mime === 'application/zip')) {
    if (size > MAX_OFFICE_PREVIEW_BYTES) {
      return { previewable: false, kind: 'none', mime: DOCX_MIME, reason: 'too_large_for_preview' };
    }
    return { previewable: true, kind: 'docx', mime: DOCX_MIME, reason: null, supportsHighFidelity: true, requiresOfficeKit: false };
  }
  if (mime === XLSX_MIME || (ext === '.xlsx' && mime === 'application/zip')) {
    if (size > MAX_OFFICE_PREVIEW_BYTES) {
      return { previewable: false, kind: 'none', mime: XLSX_MIME, reason: 'too_large_for_preview' };
    }
    return { previewable: true, kind: 'xlsx', mime: XLSX_MIME, reason: null, supportsHighFidelity: true, requiresOfficeKit: false };
  }
  if (mime === PPTX_MIME || (ext === '.pptx' && mime === 'application/zip')) {
    if (size > MAX_OFFICE_PREVIEW_BYTES) {
      return { previewable: false, kind: 'none', mime: PPTX_MIME, reason: 'too_large_for_preview' };
    }
    return { previewable: true, kind: 'pptx', mime: PPTX_MIME, reason: null, supportsHighFidelity: true, requiresOfficeKit: false };
  }
  if (mime === DOC_MIME || (ext === '.doc' && (mime === 'application/x-cfb' || mime === 'application/octet-stream'))) {
    if (size > MAX_OFFICE_PREVIEW_BYTES) {
      return { previewable: false, kind: 'none', mime: DOC_MIME, reason: 'too_large_for_preview' };
    }
    return { previewable: true, kind: 'doc', mime: DOC_MIME, reason: null, supportsHighFidelity: true, requiresOfficeKit: true };
  }
  if (mime === XLS_MIME || (ext === '.xls' && (mime === 'application/x-cfb' || mime === 'application/octet-stream'))) {
    if (size > MAX_OFFICE_PREVIEW_BYTES) {
      return { previewable: false, kind: 'none', mime: XLS_MIME, reason: 'too_large_for_preview' };
    }
    return { previewable: true, kind: 'xls', mime: XLS_MIME, reason: null, supportsHighFidelity: true, requiresOfficeKit: true };
  }
  if (mime === PPT_MIME || (ext === '.ppt' && (mime === 'application/x-cfb' || mime === 'application/octet-stream'))) {
    if (size > MAX_OFFICE_PREVIEW_BYTES) {
      return { previewable: false, kind: 'none', mime: PPT_MIME, reason: 'too_large_for_preview' };
    }
    return { previewable: true, kind: 'ppt', mime: PPT_MIME, reason: null, supportsHighFidelity: true, requiresOfficeKit: true };
  }
  if (RASTER_IMAGE_MIMES.has(mime)) {
    if (size > MAX_MEDIA_PREVIEW_BYTES) {
      return { previewable: false, kind: 'none', mime, reason: 'too_large_for_preview' };
    }
    return { previewable: true, kind: 'image', mime, reason: null };
  }
  if (mime === 'application/pdf') {
    if (size > MAX_MEDIA_PREVIEW_BYTES) {
      return { previewable: false, kind: 'none', mime, reason: 'too_large_for_preview' };
    }
    return { previewable: true, kind: 'pdf', mime, reason: null };
  }
  if (mime === 'text/csv' || mime === 'text/tab-separated-values') {
    if (size > MAX_STRUCTURED_TEXT_PREVIEW_BYTES) {
      return { previewable: false, kind: 'none', mime, reason: 'too_large_for_preview' };
    }
    return { previewable: true, kind: 'csv', mime, reason: null };
  }
  if (mime === 'text/markdown') {
    if (size > MAX_TEXT_PREVIEW_BYTES) {
      return { previewable: false, kind: 'none', mime, reason: 'too_large_for_preview' };
    }
    return { previewable: true, kind: 'markdown', mime, reason: null };
  }
  if (TEXT_PREVIEW_MIMES.has(mime)) {
    if (size > MAX_TEXT_PREVIEW_BYTES) {
      return { previewable: true, kind: 'text', mime, reason: null, truncated: true };
    }
    return { previewable: true, kind: 'text', mime, reason: null };
  }
  return { previewable: false, kind: 'none', mime, reason: 'unsupported_type' };
}
