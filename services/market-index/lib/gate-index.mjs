// Pure-memory `index` gate kernel (CORP-DSH-DESIGN-044 §6.2).
// Enforces <= 2 MiB, no UTF-8 BOM, fatal UTF-8 decode, valid JSON, and strictEnterprise format-1 checks.
// Zero FS, zero child_process, never falls back to host `file://` URLs.

import { inspectMarketIndex } from '../index-format.mjs';
import { sortFindings } from './gate-report.mjs';

export const MAX_INDEX_BYTES = 2 * 1024 * 1024;

/**
 * Audit raw index bytes under strict enterprise format-1 rules.
 *
 * @param {Uint8Array} bytes raw UTF-8 index bytes
 * @param {{
 *   file?: string,
 *   base?: string,
 *   allowedRegistries: string[],
 *   allowedIconHosts?: string[],
 *   allowedHomepageHosts?: string[],
 *   allowRepository?: boolean,
 * }} options
 */
export function auditIndexBytes(bytes, options = {}) {
  const file = String(options.file ?? 'index.json').replaceAll('\\', '/');
  if (!(bytes instanceof Uint8Array)) {
    return sortFindings([{
      code: 'INDEX_INVALID_JSON',
      severity: 'error',
      file,
      message: 'index input must be raw bytes (Uint8Array)',
    }]);
  }
  if (bytes.byteLength > MAX_INDEX_BYTES) {
    return sortFindings([{
      code: 'INDEX_TOO_LARGE',
      severity: 'error',
      file,
      message: `index size ${bytes.byteLength} bytes exceeds the 2 MiB (${MAX_INDEX_BYTES} bytes) limit`,
    }]);
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return sortFindings([{
      code: 'INDEX_BOM_FORBIDDEN',
      severity: 'error',
      file,
      message: 'UTF-8 BOM (0xEF 0xBB 0xBF) is forbidden',
    }]);
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return sortFindings([{
      code: 'INDEX_INVALID_JSON',
      severity: 'error',
      file,
      message: 'index is not valid UTF-8',
    }]);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return sortFindings([{
      code: 'INDEX_INVALID_JSON',
      severity: 'error',
      file,
      message: `invalid JSON: ${error.message}`,
    }]);
  }

  const { findings } = inspectMarketIndex(value, options.base, {
    strictEnterprise: true,
    allowedRegistries: options.allowedRegistries,
    allowedIconHosts: options.allowedIconHosts,
    allowedHomepageHosts: options.allowedHomepageHosts,
    allowRepository: options.allowRepository === true,
  });

  return sortFindings(findings.map((finding) => ({
    code: finding.code,
    severity: finding.severity,
    file,
    message: `${finding.path}: ${finding.message}`,
  })));
}
