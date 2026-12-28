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
