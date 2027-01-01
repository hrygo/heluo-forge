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
export const HANDOFF_CONFIRM_GRANT_TTL_MS = 15 * 60 * 1000;
const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/gu;

export function stripBidiControls(text) {
  return String(text ?? '').replace(BIDI_CONTROL_RE, '');
}

/**
 * Format an ISO timestamp into readable local/Beijing time (`YYYY-MM-DD HH:mm`)
 * so egress metadata never exposes raw UTC ISO strings like `...T01:48:42.000Z`.
 */
export function formatEgressTimestamp(raw) {
  const cleaned = stripBidiControls(raw ?? '').trim();
  if (!cleaned) return '';
  const ms = Date.parse(cleaned);
  if (!Number.isFinite(ms)) return cleaned;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ms));
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    if (map.year && map.month && map.day && map.hour && map.minute) {
      const hour = map.hour === '24' ? '00' : map.hour;
      return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}`;
    }
  } catch {
    // Fallback below.
  }
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Short-lived single-account in-memory DLP confirmation grant registry.
 * Records explicit human approval from `POST /messages/:id/handoff-draft`
 * (`confirmDlp: true`) so sending the linked reference chip within the TTL
 * does not re-prompt, while automatically invalidating on `connectionSeq`
 * change (reconnect/sign-out/account switch) or expiry.
 */
export function createHandoffConfirmGrants({ clock = () => Date.now(), ttlMs = HANDOFF_CONFIRM_GRANT_TTL_MS } = {}) {
  const grants = new Map();
  const keyOf = (accountId, messageId) => `${String(accountId ?? '')}:${String(messageId ?? '')}`;
  const prune = (now) => {
    for (const [k, entry] of grants) {
      if (!entry || entry.expiresAt <= now) grants.delete(k);
    }
  };
  return {
    grant({ accountId, messageId, connectionSeq = null }) {
      if (!accountId || !messageId) return;
      const now = clock();
      prune(now);
      grants.set(keyOf(accountId, messageId), {
        connectionSeq,
        expiresAt: now + ttlMs,
      });
    },
    isGranted({ accountId, messageId, connectionSeq = null }) {
      if (!accountId || !messageId) return false;
      const now = clock();
      prune(now);
      const entry = grants.get(keyOf(accountId, messageId));
      if (!entry) return false;
      if (entry.expiresAt <= now) {
        grants.delete(keyOf(accountId, messageId));
        return false;
      }
      if (entry.connectionSeq !== connectionSeq) {
        grants.delete(keyOf(accountId, messageId));
        return false;
      }
      return true;
    },
    clear() {
      grants.clear();
    },
  };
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
    const receivedAt = formatEgressTimestamp(entry.receivedAt);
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

export const DLP_CONFIRM_REDACTED_PLACEHOLDER = '（内容命中安全确认规则，请前往小原邮件工作台查看）';

/**
 * Scan & sanitize a list of tool-returned items through `ctx.policy.scanContent`
 * (fail-closed) and `stripBidiControls`.
 *
 * Fast path: scans the joined batch once; if `allow`, returns sanitized items in O(1)
 * policy calls. Only when a batch triggers `block` or `confirm_required` does it
 * inspect items individually — dropping `block` entries and redacting `confirm_required`
 * entries so raw sensitive text never reaches the model.
 */
export function scanToolItemsEgress({
  policy,
  items,
  extractText,
  sanitizeItem = (item) => item,
  redactItem,
}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) {
    return { allowed: true, code: 'OK', items: [], blockedCount: 0, redactedCount: 0, ruleSetVersion: null };
  }
  const texts = list.map((item) => stripBidiControls(String(extractText(item) ?? '')).trim());
  const batchText = texts.filter(Boolean).join('\n\n').slice(0, CONTEXT_EGRESS_MAX_UTF16);
  const batchDlp = evaluateDraftDlp({ policy, subject: '', text: batchText || 'empty' });
  if (batchDlp.outcome === 'unavailable') {
    return {
      allowed: false,
      code: 'SAFETY_UNAVAILABLE',
      items: [],
      blockedCount: 0,
      redactedCount: 0,
      ruleSetVersion: batchDlp.ruleSetVersion ?? null,
    };
  }
  if (batchDlp.outcome === 'allow') {
    return {
      allowed: true,
      code: 'OK',
      items: list.map((item) => sanitizeItem(item)),
      blockedCount: 0,
      redactedCount: 0,
      ruleSetVersion: batchDlp.ruleSetVersion ?? null,
    };
  }
  const safeItems = [];
  let blockedCount = 0;
  let redactedCount = 0;
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const itemText = texts[i];
    const res = evaluateDraftDlp({ policy, subject: '', text: itemText || 'empty' });
    if (res.outcome === 'unavailable') {
      return {
        allowed: false,
        code: 'SAFETY_UNAVAILABLE',
        items: [],
        blockedCount,
        redactedCount,
        ruleSetVersion: res.ruleSetVersion ?? null,
      };
    }
    if (res.outcome === 'block') {
      blockedCount += 1;
      continue;
    }
    if (res.outcome === 'confirm_required') {
      redactedCount += 1;
      safeItems.push(typeof redactItem === 'function' ? redactItem(sanitizeItem(item)) : sanitizeItem(item));
      continue;
    }
    safeItems.push(sanitizeItem(item));
  }
  return {
    allowed: true,
    code: 'OK',
    items: safeItems,
    blockedCount,
    redactedCount,
    ruleSetVersion: batchDlp.ruleSetVersion ?? null,
  };
}
