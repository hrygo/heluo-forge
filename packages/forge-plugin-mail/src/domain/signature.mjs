/**
 * Browser-safe idempotent email signature helpers (zero Node imports).
 */
export const SIGNATURE_DELIMITER = '\n\n-- \n';

export function stripSignatureFromText(rawText) {
  const text = String(rawText ?? '');
  const idx = text.indexOf(SIGNATURE_DELIMITER);
  if (idx < 0) return text;
  const quoteMarkerIdx = text.indexOf('\n\n---------- ', idx);
  if (quoteMarkerIdx >= 0) {
    return `${text.slice(0, idx)}${text.slice(quoteMarkerIdx)}`;
  }
  return text.slice(0, idx);
}

export function applySignatureToText(rawText, signatureText = '') {
  const cleanSig = String(signatureText ?? '').trim().slice(0, 2000);
  const base = stripSignatureFromText(rawText);
  if (!cleanSig) return base;
  const quoteMarkerIdx = base.indexOf('\n\n---------- ');
  if (quoteMarkerIdx >= 0) {
    const before = base.slice(0, quoteMarkerIdx).trimEnd();
    const quoted = base.slice(quoteMarkerIdx);
    return `${before}${SIGNATURE_DELIMITER}${cleanSig}${quoted}`;
  }
  const trimmedBase = base.trimEnd();
  return trimmedBase ? `${trimmedBase}${SIGNATURE_DELIMITER}${cleanSig}` : `${SIGNATURE_DELIMITER}${cleanSig}`;
}

const HTML_SIGNATURE_BLOCK_RE = /<div\b[^>]*data-mail-block="signature"[^>]*>[\s\S]*?<\/div>/giu;
const HTML_QUOTE_BLOCK_RE = /<blockquote\b[^>]*class="ReferenceQuote"[^>]*>/iu;

function escapeHtmlForSignature(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function stripSignatureFromHtml(rawHtml) {
  return String(rawHtml ?? '').replace(HTML_SIGNATURE_BLOCK_RE, '');
}

export function applySignatureToHtml(rawHtml, signatureText = '') {
  const cleanSig = String(signatureText ?? '').trim().slice(0, 2000);
  const base = stripSignatureFromHtml(rawHtml);
  if (!cleanSig) return base;
  const sigHtml = `<div data-mail-block="signature"><hr /><p>${escapeHtmlForSignature(cleanSig).replace(/\r?\n/gu, '<br />')}</p></div>`;
  const quoteMatch = HTML_QUOTE_BLOCK_RE.exec(base);
  if (quoteMatch) {
    const idx = quoteMatch.index;
    return `${base.slice(0, idx)}${sigHtml}${base.slice(idx)}`;
  }
  return `${base}${sigHtml}`;
}
