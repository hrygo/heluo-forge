/**
 * Deterministic model-free daily briefing preprocessor (`CORP-DSH-DESIGN-040J §3.1`).
 *
 * Scans ONLY `direction = 'inbound' AND spam_state = 'clean'` messages inside the
 * requested window, enriches with same-`thread_id` peers (max 5), outbound reply
 * signals, sender frequency profile, and regex-extracted real calendar deadlines.
 * Feeds `daily-view-model.mjs` so UI and chat briefing cards stay 100% deterministic.
 */
import {
  attentionRank,
  computeReportSignals,
  extractPromotedP2Risks,
  isValidCalendarDate,
  normalizeConnections,
  resolveDeadlineDisplay,
  sortDailyActions,
} from './daily-view-model.mjs';
import { ACTION_VERB_RE } from './priority-rules.mjs';

const RISK_RE = /逾期|超时|风险|异常|阻塞|延期|故障|紧急|失败|违规|冲突/u;
const ISO_DATE_EXTRACT_RE = /\b(\d{4}-\d{2}-\d{2})\b/gu;
const CN_DATE_EXTRACT_RE = /(\d{4})年(\d{1,2})月(\d{1,2})日/gu;

export function extractDeadlines(text) {
  const source = String(text ?? '');
  const found = [];
  const seen = new Set();
  for (const m of source.matchAll(ISO_DATE_EXTRACT_RE)) {
    const candidate = m[1];
    if (isValidCalendarDate(candidate) && !seen.has(candidate)) {
      seen.add(candidate);
      found.push(candidate);
    }
  }
  for (const m of source.matchAll(CN_DATE_EXTRACT_RE)) {
    const candidate = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    if (isValidCalendarDate(candidate) && !seen.has(candidate)) {
      seen.add(candidate);
      found.push(candidate);
    }
  }
  return found.sort();
}

export function prepareBriefingInput(db, { accountId, sinceHours = 24, nowMs = Date.now() }) {
  const safeHours = Math.min(168, Math.max(1, Math.trunc(Number(sinceHours) || 24)));
  const sinceIso = new Date(nowMs - safeHours * 3_600_000).toISOString();

  const inbound = db.prepare(
    `SELECT m.message_id AS id, m.folder_id AS folderId, m.thread_id AS threadId,
            m.from_name AS fromName, m.from_addr AS fromAddr,
            m.subject, m.snippet, m.body_text AS bodyText, m.received_at AS receivedAt,
            m.is_read AS isRead,
            COALESCE(t.priority, 'P2') AS priority,
            COALESCE(t.priority_source, 'system_default') AS prioritySource
     FROM mail_message m
     LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
     WHERE m.account_id = ?
       AND m.direction = 'inbound'
       AND m.spam_state = 'clean'
       AND m.received_at >= ?
     ORDER BY m.received_at DESC, m.message_id DESC`,
  ).all(accountId, sinceIso);

  if (inbound.length === 0) {
    return { sinceIso, sinceHours: safeHours, emptyWindow: true, items: [] };
  }

  const outboundThreads = new Set(
    db.prepare(
      `SELECT DISTINCT thread_id FROM mail_message
       WHERE account_id = ? AND direction = 'outbound' AND spam_state = 'clean'
         AND thread_id IS NOT NULL AND thread_id != '' AND received_at >= ?`,
    ).all(accountId, sinceIso).map((r) => r.thread_id),
  );

  const freqMap = new Map();
  for (const row of db.prepare(
    `SELECT from_addr AS fromAddr, COUNT(*) AS cnt
     FROM mail_message
     WHERE account_id = ? AND direction = 'inbound' AND spam_state = 'clean' AND from_addr IS NOT NULL
     GROUP BY from_addr`,
  ).all(accountId)) {
    freqMap.set(String(row.fromAddr).toLowerCase(), Number(row.cnt));
  }

  const peerStmt = db.prepare(
    `SELECT message_id AS id, subject, received_at AS receivedAt, direction
     FROM mail_message
     WHERE account_id = ? AND thread_id = ? AND message_id != ? AND spam_state = 'clean'
     ORDER BY received_at DESC
     LIMIT 5`,
  );

  const items = inbound.map((row, idx) => {
    const text = `${row.subject ?? ''}\n${row.snippet ?? ''}\n${String(row.bodyText ?? '').slice(0, 2000)}`;
    const deadlines = extractDeadlines(text);
    const hasRisk = RISK_RE.test(text);
    const hasActionVerb = ACTION_VERB_RE.test(text);
    const replied = Boolean(row.threadId && outboundThreads.has(row.threadId));
    const threadPeers = row.threadId ? peerStmt.all(accountId, row.threadId, row.id) : [];
    const senderEmail = String(row.fromAddr ?? '').toLowerCase();
    return {
      mail_index: idx,
      id: row.id,
      folderId: row.folderId,
      threadId: row.threadId ?? null,
      from: { name: row.fromName ?? '', email: senderEmail },
      senderCount: senderEmail ? (freqMap.get(senderEmail) ?? 1) : 0,
      subject: row.subject,
      snippet: row.snippet ?? '',
      receivedAt: row.receivedAt,
      isRead: row.isRead === 1,
      level: row.priority,
      prioritySource: row.prioritySource,
      replied,
      hasRisk,
      hasActionVerb,
      deadlines,
      threadPeers,
    };
  });

  return { sinceIso, sinceHours: safeHours, emptyWindow: false, items };
}

/**
 * Produce a complete deterministic briefing view-model with zero LLM invocation.
 */
export function buildDeterministicBriefing(db, { accountId, sinceHours = 24, nowMs = Date.now() }) {
  const prep = prepareBriefingInput(db, { accountId, sinceHours, nowMs });
  if (prep.emptyWindow) {
    const { headline, signals } = computeReportSignals({ messages: [], actions: [], counts: { p0: 0, p1: 0, p2: 0 } });
    return {
      mode: 'deterministic',
      sinceIso: prep.sinceIso,
      sinceHours: prep.sinceHours,
      emptyWindow: true,
      headline,
      counts: { total: 0, p0: 0, p1: 0, p2: 0 },
      signals,
      promotedP2Risks: [],
      actions: [],
      groups: { P0: [], P1: [], P2: [] },
      connections: [],
    };
  }

  const messages = prep.items.map((item) => {
    const risk = item.hasRisk ? `命中风险关键词（${item.subject || '无主题'}）` : '';
    const evidenceGaps = (!item.isRead && item.level === 'P0' && !item.replied)
      ? ['尚未回复或标记处理']
      : [];
    return {
      mail_index: item.mail_index,
      id: item.id,
      folderId: item.folderId,
      threadId: item.threadId,
      from: item.from,
      subject: item.subject,
      receivedAt: item.receivedAt,
      level: item.level,
      summary: item.snippet || item.subject || '（无主题）',
      risk,
      evidence_gaps: evidenceGaps,
      action_state: item.replied ? 'replied' : 'pending',
      deadlines: item.deadlines,
    };
  });

  const rawActions = [];
  for (const item of prep.items) {
    if (!item.hasActionVerb && item.deadlines.length === 0 && item.level !== 'P0') continue;
    const deadlineSources = item.deadlines.map((date) => ({
      role: 'mentioned',
      applies_to: 'action',
      date,
    }));
    const action = {
      mail_index: item.mail_index,
      messageId: item.id,
      folderId: item.folderId,
      title: item.subject || '跟进邮件事项',
      level: item.level,
      disposition: item.replied ? 'relate' : (item.level === 'P0' || item.deadlines.length > 0 ? 'create' : 'suggest'),
      priority: item.level === 'P0' ? 'high' : (item.level === 'P1' ? 'normal' : 'low'),
      deadline: item.deadlines[0] ?? null,
      deadline_sources: deadlineSources,
    };
    rawActions.push({
      ...action,
      deadlineDisplay: resolveDeadlineDisplay(action),
    });
  }

  const counts = {
    total: messages.length,
    p0: messages.filter((m) => m.level === 'P0').length,
    p1: messages.filter((m) => m.level === 'P1').length,
    p2: messages.filter((m) => m.level === 'P2').length,
  };

  const actions = sortDailyActions(rawActions);
  const promotedP2Risks = extractPromotedP2Risks(messages);
  const { headline, signals } = computeReportSignals({ messages, actions, counts });

  const threadGroups = new Map();
  for (const item of prep.items) {
    if (!item.threadId) continue;
    if (!threadGroups.has(item.threadId)) threadGroups.set(item.threadId, []);
    threadGroups.get(item.threadId).push(item.mail_index);
  }
  const connections = normalizeConnections(
    [...threadGroups.entries()]
      .filter(([, indices]) => indices.length > 1)
      .map(([threadId, mailIndices]) => ({
        topic: `同线索往来（${mailIndices.length} 封）`,
        note: `线索 ${threadId.slice(0, 12)}`,
        mail_indices: mailIndices,
      })),
  );

  const byRank = (lvl) => messages
    .filter((m) => m.level === lvl)
    .sort((a, b) => attentionRank(a) - attentionRank(b) || a.mail_index - b.mail_index);

  return {
    mode: 'deterministic',
    sinceIso: prep.sinceIso,
    sinceHours: prep.sinceHours,
    emptyWindow: false,
    headline,
    counts,
    signals,
    promotedP2Risks,
    actions,
    groups: {
      P0: byRank('P0'),
      P1: byRank('P1'),
      P2: byRank('P2'),
    },
    connections,
  };
}
