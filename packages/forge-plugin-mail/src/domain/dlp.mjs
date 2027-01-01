/**
 * Fail-closed DLP adapter consuming the public `ctx.policy` service exclusively.
 *
 * Strictly consumes the public `ctx.policy` service without importing any
 * internal policy package subpath or duplicating any regex/severity tables.
 */

const VALID_POLICY_STATES = new Set(['verified', 'absent']);
const VALID_SKIP_REASONS = new Set(['binary-skipped', 'truncated', 'redaction-unknown']);

/**
 * Validate `ctx.policy.contentScanInfo()` and return normalized info or unavailable.
 */
export function readPolicyScanInfo(policy) {
  if (!policy || typeof policy.contentScanInfo !== 'function' || typeof policy.scanContent !== 'function') {
    return { available: false, state: 'unavailable', ruleSetVersion: null, maxPayloadBytes: null };
  }
  let info;
  try {
    info = policy.contentScanInfo();
  } catch {
    return { available: false, state: 'unavailable', ruleSetVersion: null, maxPayloadBytes: null };
  }
  if (!info || typeof info !== 'object') {
    return { available: false, state: 'unavailable', ruleSetVersion: null, maxPayloadBytes: null };
  }
  const { state, ruleSetVersion, maxPayloadBytes } = info;
  if (!VALID_POLICY_STATES.has(state)) {
    return { available: false, state: typeof state === 'string' ? state : 'unavailable', ruleSetVersion: null, maxPayloadBytes: null };
  }
  if (typeof ruleSetVersion !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(ruleSetVersion)) {
    return { available: false, state: 'unavailable', ruleSetVersion: null, maxPayloadBytes: null };
  }
  if (!Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes <= 0) {
    return { available: false, state: 'unavailable', ruleSetVersion: null, maxPayloadBytes: null };
  }
  return { available: true, state, ruleSetVersion, maxPayloadBytes };
}

const TEXT_SCAN_EXTENSIONS = new Set([
  '.txt', '.md', '.csv', '.json', '.xml', '.log', '.yml', '.yaml', '.ini', '.sql', '.js', '.ts', '.py', '.html', '.htm',
]);
const MAX_TEXT_ATTACHMENT_SCAN_BYTES = 256 * 1024;

function isTextScannableAttachment(att) {
  const mime = String(att?.mimeType ?? '').split(';', 1)[0].trim().toLowerCase();
  if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') return true;
  const name = String(att?.fileName ?? '').trim().toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot > 0 && TEXT_SCAN_EXTENSIONS.has(name.slice(dot));
}

/**
 * Evaluate a draft's subject, plain-text body, optional HTML text, and staged
 * attachment names/text payloads against `ctx.policy.scanContent`.
 * Fails closed (`SAFETY_UNAVAILABLE`) on missing service, `invalid`/`unavailable`
 * org policy, budget overrun, `skipped`, `truncated`, or thrown exception.
 *
 * @param {{
 *   policy: object | null,
 *   subject: string,
 *   text: string,
 *   html?: string,
 *   attachments?: Array<{ fileName: string, mimeType?: string, byteSize?: number, buffer?: Uint8Array | Buffer }>,
 * }} input
 */
export function evaluateDraftDlp({ policy, subject, text, html = '', attachments = [] }) {
  const info = readPolicyScanInfo(policy);
  if (!info.available) {
    return {
      outcome: 'unavailable',
      code: 'SAFETY_UNAVAILABLE',
      ruleSetVersion: null,
      hitCodes: [],
      confirmFindings: [],
      softCounts: {},
    };
  }

  const subjectStr = String(subject ?? '');
  const textStr = String(text ?? '');
  const entries = [
    { field: 'subject', text: subjectStr },
    { field: 'text', text: textStr },
  ];
  const subjectBytes = Buffer.byteLength(subjectStr, 'utf8');
  const textBytes = Buffer.byteLength(textStr, 'utf8');
  let bodyMaxBytes = textBytes;
  if (typeof html === 'string' && html.trim() !== '') {
    entries.push({ field: 'html', text: html });
    bodyMaxBytes = Math.max(textBytes, Buffer.byteLength(html, 'utf8'));
  }
  let totalBytes = subjectBytes + bodyMaxBytes;
  const attList = Array.isArray(attachments) ? attachments : [];
  for (const att of attList) {
    const fname = String(att?.fileName ?? '');
    if (fname) {
      entries.push({ field: 'attachment_name', text: fname });
      totalBytes += Buffer.byteLength(fname, 'utf8');
    }
    const rawBuf = att?.buffer;
    const size = Number(att?.byteSize ?? rawBuf?.byteLength ?? 0);
    if (rawBuf && size > 0 && size <= MAX_TEXT_ATTACHMENT_SCAN_BYTES && isTextScannableAttachment(att)) {
      const decoded = Buffer.from(rawBuf).toString('utf8');
      entries.push({ field: 'attachment_text', text: decoded });
      totalBytes += Buffer.byteLength(decoded, 'utf8');
    }
  }
  if (totalBytes > info.maxPayloadBytes) {
    return {
      outcome: 'unavailable',
      code: 'SAFETY_UNAVAILABLE',
      ruleSetVersion: info.ruleSetVersion,
      hitCodes: ['payload-budget-exceeded'],
      confirmFindings: [],
      softCounts: {},
    };
  }

  let result;
  try {
    result = policy.scanContent(entries);
  } catch {
    return {
      outcome: 'unavailable',
      code: 'SAFETY_UNAVAILABLE',
      ruleSetVersion: info.ruleSetVersion,
      hitCodes: ['scan-exception'],
      confirmFindings: [],
      softCounts: {},
    };
  }

  if (!result || typeof result !== 'object' || !VALID_POLICY_STATES.has(result.state)) {
    return {
      outcome: 'unavailable',
      code: 'SAFETY_UNAVAILABLE',
      ruleSetVersion: info.ruleSetVersion,
      hitCodes: ['policy-unavailable'],
      confirmFindings: [],
      softCounts: {},
    };
  }

  if (
    result.ruleSetVersion !== undefined
    && (typeof result.ruleSetVersion !== 'string'
      || !/^sha256:[0-9a-f]{64}$/u.test(result.ruleSetVersion)
      || result.ruleSetVersion !== info.ruleSetVersion)
  ) {
    return {
      outcome: 'unavailable',
      code: 'SAFETY_UNAVAILABLE',
      ruleSetVersion: info.ruleSetVersion,
      hitCodes: ['policy-version-mismatch'],
      confirmFindings: [],
      softCounts: {},
    };
  }

  const skipped = Array.isArray(result.skipped) ? result.skipped : [];
  if (result.truncated === true || skipped.length > 0) {
    const reasons = skipped
      .map((item) => (VALID_SKIP_REASONS.has(item?.reason) ? item.reason : 'redaction-unknown'));
    if (result.truncated === true && !reasons.includes('truncated')) reasons.push('truncated');
    return {
      outcome: 'unavailable',
      code: 'SAFETY_UNAVAILABLE',
      ruleSetVersion: result.ruleSetVersion ?? info.ruleSetVersion,
      hitCodes: [...new Set(reasons)],
      confirmFindings: [],
      softCounts: {},
    };
  }

  const softCounts = {};
  for (const item of Array.isArray(result.soft) ? result.soft : []) {
    const rule = typeof item?.rule === 'string' ? item.rule : 'unknown';
    softCounts[rule] = (softCounts[rule] ?? 0) + 1;
  }

  const hard = Array.isArray(result.hard) ? result.hard : [];
  if (hard.length > 0) {
    return {
      outcome: 'block',
      code: 'DLP_BLOCKED',
      ruleSetVersion: result.ruleSetVersion ?? info.ruleSetVersion,
      hitCodes: [...new Set(hard.map((item) => String(item?.rule ?? 'unknown')))],
      confirmFindings: [],
      softCounts,
    };
  }

  const confirm = Array.isArray(result.confirm) ? result.confirm : [];
  if (confirm.length > 0) {
    const confirmFindings = confirm.map((item) => ({
      rule: String(item?.rule ?? 'unknown'),
      severity: 'confirm',
      field: String(item?.field ?? 'text'),
      excerpt: typeof item?.excerpt === 'string' ? item.excerpt : '***',
    }));
    return {
      outcome: 'confirm_required',
      code: 'DLP_CONFIRM_REQUIRED',
      ruleSetVersion: result.ruleSetVersion ?? info.ruleSetVersion,
      hitCodes: [...new Set(confirmFindings.map((item) => item.rule))],
      confirmFindings,
      softCounts,
    };
  }

  return {
    outcome: 'pass',
    code: null,
    ruleSetVersion: result.ruleSetVersion ?? info.ruleSetVersion,
    hitCodes: Object.keys(softCounts),
    confirmFindings: [],
    softCounts,
  };
}

/**
 * Redact a value via the shared policy service without duplicating redaction logic.
 */
export function safeRedactExcerpt(policy, value) {
  if (policy && typeof policy.redactExcerpt === 'function') {
    try {
      return String(policy.redactExcerpt(value));
    } catch {
      return '***';
    }
  }
  return '***';
}
