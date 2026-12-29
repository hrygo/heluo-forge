/**
 * `ContextEgressGate` (`CORP-DSH-DESIGN-040E §3.3` & `040G §3.2`).
 *
 * Every mail text leaving the plugin toward a DSH Agent tool or main conversation
 * draft must pass through this fail-closed gate:
 *   1. Enforce `spam_state === 'clean'` (reject `spam` and `unknown`).
 *   2. Strip Unicode Bidi control characters.
 *   3. Enforce a hard `16384` UTF-16 code-unit budget with explicit `truncated`.
 *   4. Scan via `evaluateDraftDlp` (`ctx.policy.scanContent`, fail-closed).
 */
import { evaluateDraftDlp } from './dlp.mjs';

export const CONTEXT_EGRESS_MAX_UTF16 = 16_384;
const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/gu;

export function stripBidiControls(text) {
  return String(text ?? '').replace(BIDI_CONTROL_RE, '');
}

function truncateUtf16(text, maxUnits) {
  if (text.length <= maxUnits) return { text, truncated: false };
  let end = maxUnits;
  // Avoid splitting a surrogate pair.
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return { text: text.slice(0, end), truncated: true };
}

/**
 * Evaluate and sanitize one or more mail entries before egress to the model or chat draft.
 *
 * @param {{
 *   policy: object | null,
 *   entries: Array<{ id?: string, spamState: string, subject?: string, from?: string, receivedAt?: string, text?: string }>,
 *   confirmDlp?: boolean,
 *   maxUtf16?: number,
 * }} input
 */
export function evaluateContextEgress({
  policy,
  entries,
  confirmDlp = false,
  maxUtf16 = CONTEXT_EGRESS_MAX_UTF16,
}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { allowed: false, code: 'NOT_FOUND', hitCodes: [], confirmFindings: [] };
  }
  for (const entry of entries) {
    if (!entry || entry.spamState !== 'clean') {
      return {
        allowed: false,
        code: 'INVALID_INPUT',
        reason: 'spam-excluded',
        hitCodes: [],
        confirmFindings: [],
      };
    }
  }

  const budget = Math.max(256, Math.min(CONTEXT_EGRESS_MAX_UTF16, Math.trunc(Number(maxUtf16) || CONTEXT_EGRESS_MAX_UTF16)));
  const assembledParts = [];
  const subjectParts = [];
  for (const entry of entries) {
    const subject = stripBidiControls(entry.subject ?? '').trim();
    const from = stripBidiControls(entry.from ?? '').trim();
    const receivedAt = stripBidiControls(entry.receivedAt ?? '').trim();
    const body = stripBidiControls(entry.text ?? '').trim();
    if (subject) subjectParts.push(subject);
    const headerLines = [
      subject ? `主题：${subject}` : '',
      from ? `发件人：${from}` : '',
      receivedAt ? `时间：${receivedAt}` : '',
    ].filter(Boolean);
    assembledParts.push([...headerLines, body ? `\n${body}` : ''].join('\n').trim());
  }

  const joined = assembledParts.join('\n\n---\n\n');
  const bounded = truncateUtf16(joined, budget);
  const dlp = evaluateDraftDlp({
    policy,
    subject: subjectParts.join(' | ').slice(0, 512),
    text: bounded.text,
  });

  if (dlp.outcome === 'unavailable') {
    return {
      allowed: false,
      code: 'SAFETY_UNAVAILABLE',
      hitCodes: dlp.hitCodes,
      confirmFindings: [],
      ruleSetVersion: dlp.ruleSetVersion,
    };
  }
  if (dlp.outcome === 'block') {
    return {
      allowed: false,
      code: 'DLP_BLOCKED',
      hitCodes: dlp.hitCodes,
      confirmFindings: [],
      ruleSetVersion: dlp.ruleSetVersion,
    };
  }
  if (dlp.outcome === 'confirm_required' && !confirmDlp) {
    return {
      allowed: false,
      code: 'DLP_CONFIRM_REQUIRED',
      hitCodes: dlp.hitCodes,
      confirmFindings: dlp.confirmFindings,
      ruleSetVersion: dlp.ruleSetVersion,
    };
  }

  return {
    allowed: true,
    code: 'OK',
    text: bounded.text,
    truncated: bounded.truncated,
    ruleSetVersion: dlp.ruleSetVersion,
    confirmApplied: dlp.outcome === 'confirm_required' && confirmDlp,
  };
}
