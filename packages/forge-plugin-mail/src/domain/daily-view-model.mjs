/**
 * Pure canonical view-model helpers for daily briefing (`CORP-DSH-DESIGN-040J §3.2`).
 *
 * Side-effect free (never mutates inputs) so WebUI drawer, Today workbench, and
 * native DSH chat briefing cards stay 100% consistent.
 */

const LEVEL_RANK = Object.freeze({ P0: 0, P1: 1, P2: 2 });
const DISPOSITION_RANK = Object.freeze({ create: 0, relate: 1, suggest: 2, needs_evidence: 3 });
const PRIORITY_RANK = Object.freeze({ high: 0, normal: 1, medium: 1, low: 2 });
const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/u;

export function isValidCalendarDate(raw) {
  if (typeof raw !== 'string') return false;
  const m = CALENDAR_DATE_RE.exec(raw.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export function extractPromotedP2Risks(messages = []) {
  const promoted = [];
  for (const msg of messages) {
    if (!msg || msg.level !== 'P2') continue;
    const risk = typeof msg.risk === 'string' ? msg.risk.trim() : '';
    if (!risk) continue;
    promoted.push({ ...msg, promoted_from_p2: true });
  }
  return promoted;
}

export function sortDailyActions(actions = []) {
  return actions
    .map((item, idx) => ({ ...item, index: typeof item?.index === 'number' ? item.index : idx, _origIdx: idx }))
    .sort((a, b) => {
      const levelDiff = (LEVEL_RANK[a.level] ?? 9) - (LEVEL_RANK[b.level] ?? 9);
      if (levelDiff !== 0) return levelDiff;

      const dispDiff = (DISPOSITION_RANK[a.disposition] ?? 9) - (DISPOSITION_RANK[b.disposition] ?? 9);
      if (dispDiff !== 0) return dispDiff;

      const prioDiff = (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
      if (prioDiff !== 0) return prioDiff;

      const aValid = isValidCalendarDate(a.deadline);
      const bValid = isValidCalendarDate(b.deadline);
      if (aValid && bValid) {
        const dDiff = a.deadline.trim().localeCompare(b.deadline.trim());
        if (dDiff !== 0) return dDiff;
      } else if (aValid !== bValid) {
        return aValid ? -1 : 1;
      }

      const aMailIdx = typeof a.mail_index === 'number' && Number.isFinite(a.mail_index) ? a.mail_index : Number.POSITIVE_INFINITY;
      const bMailIdx = typeof b.mail_index === 'number' && Number.isFinite(b.mail_index) ? b.mail_index : Number.POSITIVE_INFINITY;
      if (aMailIdx !== bMailIdx) return aMailIdx - bMailIdx;

      return a._origIdx - b._origIdx;
    })
    .map(({ _origIdx, ...rest }) => rest);
}

/**
 * Single-action deadline conflict detection grouped by `(role, applies_to)`.
 */
export function resolveDeadlineDisplay(action) {
  const sources = Array.isArray(action?.deadline_sources) ? action.deadline_sources : [];
  const groups = new Map();
  for (const src of sources) {
    if (!src || !isValidCalendarDate(src.date)) continue;
    const key = `${String(src.role ?? 'default')}::${String(src.applies_to ?? 'action')}`;
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(src.date.trim());
  }
  const conflicts = [];
  for (const [key, dateSet] of groups.entries()) {
    if (dateSet.size > 1) {
      const [role, appliesTo] = key.split('::');
      conflicts.push({ role, appliesTo, dates: [...dateSet].sort() });
    }
  }
  const primary = isValidCalendarDate(action?.deadline) ? action.deadline.trim() : null;
  return {
    deadline: primary,
    hasConflict: conflicts.length > 0,
    conflicts,
  };
}

export function attentionRank(msg) {
  if (typeof msg?.risk === 'string' && msg.risk.trim() !== '') return 0;
  if ((Array.isArray(msg?.evidence_gaps) && msg.evidence_gaps.length > 0) || msg?.action_state === 'unknown') return 1;
  return 2;
}

export function normalizeConnections(connections = []) {
  const seen = new Set();
  const out = [];
  for (const conn of connections) {
    if (!conn || typeof conn !== 'object') continue;
    const topic = typeof conn.topic === 'string' ? conn.topic.trim() : '';
    const note = typeof conn.note === 'string' ? conn.note.trim() : '';
    const mailIndices = [...new Set(
      (Array.isArray(conn.mail_indices) ? conn.mail_indices : [])
        .map((n) => Number(n))
        .filter((n) => Number.isSafeInteger(n) && n >= 0),
    )].sort((a, b) => a - b);
    if (!topic && !note) continue;
    const dedupKey = `${topic}|${note}|${mailIndices.join(',')}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push({ topic, note, mail_indices: mailIndices });
  }
  return out;
}

export function computeReportSignals({ messages = [], actions = [], counts = null } = {}) {
  const riskCount = messages.filter((m) => typeof m?.risk === 'string' && m.risk.trim() !== '').length;
  const actionCreateCount = actions.filter((a) => a?.disposition === 'create').length;
  const actionRelateCount = actions.filter((a) => a?.disposition === 'relate').length;
  const actionSuggestCount = actions.filter((a) => a?.disposition === 'suggest').length;
  const actionNeedsEvidenceCount = actions.filter((a) => a?.disposition === 'needs_evidence').length;
  const gapCount = messages.filter((m) => Array.isArray(m?.evidence_gaps) && m.evidence_gaps.length > 0).length;

  const p0 = counts?.p0 ?? messages.filter((m) => m?.level === 'P0').length;
  const p1 = counts?.p1 ?? messages.filter((m) => m?.level === 'P1').length;
  const total = messages.length;
  const headline = total === 0
    ? '本窗口无新增正常邮件'
    : `共研判 ${total} 封邮件：紧急 ${p0} 封、重要 ${p1} 封，识别 ${actionCreateCount + actionRelateCount + actionSuggestCount} 项行动、${riskCount} 项风险提示`;

  return {
    headline,
    signals: {
      risk_count: riskCount,
      action_create_count: actionCreateCount,
      action_relate_count: actionRelateCount,
      action_suggest_count: actionSuggestCount,
      action_needs_evidence_count: actionNeedsEvidenceCount,
      gap_count: gapCount,
    },
  };
}
