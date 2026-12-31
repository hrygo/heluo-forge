/**
 * Browser-safe idempotent email signature helpers (zero Node imports).
 */
export const SIGNATURE_DELIMITER = '\n\n-- \n';

const TEXT_SIGNATURE_MARKER_RE = /(?:^(?:[ \t]*\r?\n)*|(?:\r?\n){2})--[ \t]*\r?\n/u;

export function findSignatureMarkerInText(rawText) {
  const text = String(rawText ?? '');
  const exactIdx = text.indexOf(SIGNATURE_DELIMITER);
  if (exactIdx >= 0) {
    return { index: exactIdx, contentStart: exactIdx + SIGNATURE_DELIMITER.length };
  }
  const match = TEXT_SIGNATURE_MARKER_RE.exec(text);
  if (!match) return null;
  return { index: match.index, contentStart: match.index + match[0].length };
}

export function stripSignatureFromText(rawText) {
  const text = String(rawText ?? '');
  const marker = findSignatureMarkerInText(text);
  if (!marker) return text;
  const quoteMarkerIdx = text.indexOf('\n\n---------- ', marker.contentStart);
  if (quoteMarkerIdx >= 0) {
    return `${text.slice(0, marker.index)}${text.slice(quoteMarkerIdx)}`;
  }
  return text.slice(0, marker.index);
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

const HTML_SIGNATURE_OPEN_RE = /<div\b[^>]*data-mail-block="signature"[^>]*>/giu;
const HTML_DIV_TOKEN_RE = /<\/?div\b[^>]*>/giu;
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
  const input = String(rawHtml ?? '');
  if (!input.toLowerCase().includes('data-mail-block="signature"')) return input;
  let out = '';
  let cursor = 0;
  HTML_SIGNATURE_OPEN_RE.lastIndex = 0;
  let openMatch;
  while ((openMatch = HTML_SIGNATURE_OPEN_RE.exec(input)) !== null) {
    const start = openMatch.index;
    const openEnd = start + openMatch[0].length;
    if (start < cursor) continue;
    out += input.slice(cursor, start);
    if (/\/\s*>$/u.test(openMatch[0])) {
      cursor = openEnd;
      continue;
    }
    let depth = 1;
    HTML_DIV_TOKEN_RE.lastIndex = openEnd;
    let tok;
    let end = input.length;
    while ((tok = HTML_DIV_TOKEN_RE.exec(input)) !== null) {
      const raw = tok[0];
      if (raw.startsWith('</')) {
        depth -= 1;
        if (depth === 0) {
          end = tok.index + raw.length;
          break;
        }
      } else if (!/\/\s*>$/u.test(raw)) {
        depth += 1;
      }
    }
    cursor = end;
    HTML_SIGNATURE_OPEN_RE.lastIndex = end;
  }
  out += input.slice(cursor);
  return out;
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
