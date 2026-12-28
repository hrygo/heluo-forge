/**
 * Deterministic model-free daily briefing preprocessor & Stage 2 persistent
 * report store (`CORP-DSH-DESIGN-040J §3–§5`).
 *
 * Scans ONLY `direction = 'inbound' AND spam_state = 'clean'` messages inside the
 * requested window (or `ingest_seq > cursor_start_seq` for incremental runs),
 * enriches with same-`thread_id` peers (max 5), outbound reply signals, sender
 * frequency profile, Asia/Shanghai deadline extraction (including multi-source
 * conflict detection), and outstanding outbound commitments (independent of cursor
 * window so sent dispatches never disappear).
 */
import { createHash, randomUUID } from 'node:crypto';

import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';
import { cstTodayDate, listCommitments } from './commitments.mjs';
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

const CST_OFFSET_MS = 8 * 3_600_000;
const RISK_RE = /逾期|超时|风险|异常|阻塞|延期|故障|紧急|失败|违规|冲突/u;
const ISO_DATE_EXTRACT_RE = /\b(\d{4}-\d{2}-\d{2})\b/gu;
const CN_FULL_DATE_RE = /(\d{4})年(\d{1,2})月(\d{1,2})[日号]/gu;
const CN_SHORT_DATE_RE = /(?<!\d年)(\d{1,2})月(\d{1,2})[日号]/gu;
const DEPT_DEADLINE_RE = /部门要求|提前|内部截止|就紧/u;

function formatUtcDate(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function addCstDays(anchorMs, deltaDays) {
  const shifted = new Date(anchorMs + CST_OFFSET_MS + deltaDays * 86_400_000);
  return formatUtcDate(shifted);
}

function endOfCstMonth(anchorMs) {
  const shifted = new Date(anchorMs + CST_OFFSET_MS);
  const lastDay = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0));
  return formatUtcDate(lastDay);
}

function thisFridayCst(anchorMs) {
  const shifted = new Date(anchorMs + CST_OFFSET_MS);
  const dow = shifted.getUTCDay();
  const delta = dow === 0 ? -2 : 5 - dow;
  return delta >= 0 ? addCstDays(anchorMs, delta) : addCstDays(anchorMs, delta + 7);
}

function resolveShortChineseDate(month, day, anchorMs) {
  const shifted = new Date(anchorMs + CST_OFFSET_MS);
  const anchorYear = shifted.getUTCFullYear();
  const candidate = `${anchorYear}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (!isValidCalendarDate(candidate)) return null;
  const candidateMs = Date.parse(`${candidate}T00:00:00.000Z`);
  const anchorDayMs = Date.parse(`${formatUtcDate(shifted)}T00:00:00.000Z`);
  if ((anchorDayMs - candidateMs) / 86_400_000 > 180) {
    const nextYear = `${anchorYear + 1}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return isValidCalendarDate(nextYear) ? nextYear : null;
  }
  return candidate;
}

/**
 * Extract structured deadline sources with `role` ('department' vs 'original')
 * so `resolveDeadlineDisplay` can surface multi-source deadline conflicts.
 */
export function extractDeadlineSources(text, anchorMs = Date.now()) {
  const source = String(text ?? '');
  const sources = [];
  const seenKey = new Set();
  const pushSource = (date, matchIndex) => {
    if (!date || !isValidCalendarDate(date)) return;
    const contextSlice = source.slice(Math.max(0, matchIndex - 10), Math.min(source.length, matchIndex + 10));
    const role = DEPT_DEADLINE_RE.test(contextSlice) ? 'department' : 'original';
    const key = `${role}:${date}`;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      sources.push({ role, applies_to: 'action', date });
    }
  };

  for (const m of source.matchAll(ISO_DATE_EXTRACT_RE)) pushSource(m[1], m.index ?? 0);
  for (const m of source.matchAll(CN_FULL_DATE_RE)) {
    pushSource(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`, m.index ?? 0);
  }
  for (const m of source.matchAll(CN_SHORT_DATE_RE)) {
    const resolved = resolveShortChineseDate(Number(m[1]), Number(m[2]), anchorMs);
    if (resolved) pushSource(resolved, m.index ?? 0);
  }
  if (source.includes('明天')) pushSource(addCstDays(anchorMs, 1), source.indexOf('明天'));
  if (source.includes('后天')) pushSource(addCstDays(anchorMs, 2), source.indexOf('后天'));
  if (source.includes('本周五')) pushSource(thisFridayCst(anchorMs), source.indexOf('本周五'));
  if (source.includes('月底')) pushSource(endOfCstMonth(anchorMs), source.indexOf('月底'));

  // Normalize conflicting department vs original roles into shared 'deadline' bucket
  // when both exist so `resolveDeadlineDisplay` surfaces the conflict explicitly.
  const hasDept = sources.some((s) => s.role === 'department');
  const hasOrig = sources.some((s) => s.role === 'original');
  if (hasDept && hasOrig) {
    const uniqueDates = [...new Set(sources.map((s) => s.date))].sort();
    if (uniqueDates.length > 1) {
      return uniqueDates.map((date) => ({ role: 'deadline', applies_to: 'action', date }));
    }
  }
  return sources.sort((a, b) => a.date.localeCompare(b.date));
}

export function extractDeadlines(text, anchorMs = Date.now()) {
  const unique = new Set(extractDeadlineSources(text, anchorMs).map((s) => s.date));
  return [...unique].sort();
}

function hydrateBriefingItems(db, accountId, inbound, sinceIso, nowMs) {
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

  return inbound.map((row, idx) => {
    const text = `${row.subject ?? ''}\n${row.snippet ?? ''}\n${String(row.bodyText ?? '').slice(0, 2000)}`;
    const deadlineSources = extractDeadlineSources(text, nowMs);
    const deadlines = [...new Set(deadlineSources.map((s) => s.date))].sort();
    const hasRisk = RISK_RE.test(text);
    const hasActionVerb = ACTION_VERB_RE.test(text);
    const replied = Boolean(row.threadId && outboundThreads.has(row.threadId));
    const threadPeers = row.threadId ? peerStmt.all(accountId, row.threadId, row.id) : [];
    const senderEmail = String(row.fromAddr ?? '').toLowerCase();
    return {
      mail_index: idx,
      ingestSeq: Number(row.ingestSeq ?? 0),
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
      deadlineSources,
      threadPeers,
    };
  });
}

export function prepareBriefingInput(db, { accountId, sinceHours = 24, nowMs = Date.now() }) {
  const safeHours = Math.min(168, Math.max(1, Math.trunc(Number(sinceHours) || 24)));
  const sinceIso = new Date(nowMs - safeHours * 3_600_000).toISOString();

  const inbound = db.prepare(
    `SELECT m.message_id AS id, m.ingest_seq AS ingestSeq, m.folder_id AS folderId, m.thread_id AS threadId,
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
    return { sinceIso, sinceHours: safeHours, emptyWindow: true, items: [], cursorStartSeq: null, cursorEndSeq: null };
  }

  const items = hydrateBriefingItems(db, accountId, inbound, sinceIso, nowMs);
  const seqs = items.map((i) => i.ingestSeq);
  return {
    sinceIso,
    sinceHours: safeHours,
    emptyWindow: false,
    items,
    cursorStartSeq: Math.min(...seqs),
    cursorEndSeq: Math.max(...seqs),
  };
}

function buildViewModelFromItems(db, { accountId, items, sinceIso, sinceHours, nowMs }) {
  const outstandingCommitments = listCommitments(db, { accountId, status: 'outstanding', nowMs });
  if (items.length === 0) {
    const { headline, signals } = computeReportSignals({ messages: [], actions: [], counts: { p0: 0, p1: 0, p2: 0 } });
    return {
      mode: 'deterministic',
      sinceIso,
      sinceHours,
      emptyWindow: true,
      headline,
      counts: { total: 0, p0: 0, p1: 0, p2: 0 },
      signals,
      promotedP2Risks: [],
      actions: [],
      groups: { P0: [], P1: [], P2: [] },
      connections: [],
      outstandingCommitments,
    };
  }

  const messages = items.map((item) => {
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
  for (const item of items) {
    if (!item.hasActionVerb && item.deadlines.length === 0 && item.level !== 'P0') continue;
    const action = {
      mail_index: item.mail_index,
      messageId: item.id,
      folderId: item.folderId,
      title: item.subject || '跟进邮件事项',
      level: item.level,
      disposition: item.replied ? 'relate' : (item.level === 'P0' || item.deadlines.length > 0 ? 'create' : 'suggest'),
      priority: item.level === 'P0' ? 'high' : (item.level === 'P1' ? 'normal' : 'low'),
      deadline: item.deadlines[0] ?? null,
      deadline_sources: item.deadlineSources,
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
  for (const item of items) {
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
    sinceIso,
    sinceHours,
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
    outstandingCommitments,
  };
}

/**
 * Produce a complete deterministic briefing view-model with zero LLM invocation.
 */
export function buildDeterministicBriefing(db, { accountId, sinceHours = 24, nowMs = Date.now() }) {
  const prep = prepareBriefingInput(db, { accountId, sinceHours, nowMs });
  return buildViewModelFromItems(db, {
    accountId,
    items: prep.items,
    sinceIso: prep.sinceIso,
    sinceHours: prep.sinceHours,
    nowMs,
  });
}

function hydrateReportRow(row) {
  let payload = {};
  let counts = { total: 0, p0: 0, p1: 0, p2: 0 };
  try {
    payload = JSON.parse(String(row.payload_json ?? '{}'));
  } catch {
    payload = {};
  }
  try {
    counts = JSON.parse(String(row.counts_json ?? '{}'));
  } catch {
    counts = { total: 0, p0: 0, p1: 0, p2: 0 };
  }
  return {
    runId: row.run_id,
    reportDate: row.report_date,
    batchSeq: Number(row.batch_seq),
    status: row.status,
    cursorStartSeq: row.cursor_start_seq === null ? null : Number(row.cursor_start_seq),
    cursorEndSeq: row.cursor_end_seq === null ? null : Number(row.cursor_end_seq),
    reportHash: row.report_hash,
    headline: row.headline,
    counts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...payload,
  };
}

/**
 * Atomically run and persist a Stage 2 daily briefing snapshot (`mail_daily_report`
 * + `mail_daily_report_email`). Empty windows persist `status = 'empty'` cleanly
 * and advance nothing past observed cursor bounds.
 */
export function runAndPersistBriefing(db, {
  accountId,
  mode = 'incremental',
  sinceHours = 24,
  clock = () => Date.now(),
}) {
  if (mode !== 'incremental' && mode !== 'window') {
    throw new MailError('INVALID_INPUT', { details: { field: 'mode' } });
  }
  const safeHours = Math.min(168, Math.max(1, Math.trunc(Number(sinceHours) || 24)));
  const nowMs = clock();
  const nowIso = toIsoUtc(nowMs);
  const reportDate = cstTodayDate(nowMs);

  return withImmediateTransaction(db, () => {
    const prevBatch = Number(db.prepare(
      'SELECT COALESCE(MAX(batch_seq), 0) AS b FROM mail_daily_report WHERE account_id = ? AND report_date = ?',
    ).get(accountId, reportDate)?.b ?? 0);
    const batchSeq = prevBatch + 1;

    let cursorStartSeq = 0;
    let inbound = [];
    const sinceIso = new Date(nowMs - safeHours * 3_600_000).toISOString();

    if (mode === 'incremental') {
      const prevCursor = db.prepare(
        `SELECT MAX(cursor_end_seq) AS c FROM mail_daily_report
         WHERE account_id = ? AND status IN ('ready', 'empty')`,
      ).get(accountId);
      cursorStartSeq = Number(prevCursor?.c ?? 0);
      inbound = db.prepare(
        `SELECT m.message_id AS id, m.ingest_seq AS ingestSeq, m.folder_id AS folderId, m.thread_id AS threadId,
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
           AND m.ingest_seq > ?
         ORDER BY m.received_at DESC, m.message_id DESC`,
      ).all(accountId, cursorStartSeq);
    } else {
      inbound = db.prepare(
        `SELECT m.message_id AS id, m.ingest_seq AS ingestSeq, m.folder_id AS folderId, m.thread_id AS threadId,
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
    }

    const items = inbound.length > 0 ? hydrateBriefingItems(db, accountId, inbound, sinceIso, nowMs) : [];
    const maxIngestSeq = items.length > 0 ? Math.max(...items.map((i) => i.ingestSeq)) : cursorStartSeq;
    const viewModel = buildViewModelFromItems(db, {
      accountId,
      items,
      sinceIso,
      sinceHours: safeHours,
      nowMs,
    });
    const status = viewModel.emptyWindow ? 'empty' : 'ready';
    const payloadJson = JSON.stringify(viewModel);
    const reportHash = `sha256:${createHash('sha256').update(payloadJson).digest('hex')}`;
    const runId = `br_${randomUUID().slice(0, 12)}`;

    db.prepare(
      `INSERT INTO mail_daily_report (
         run_id, account_id, report_date, batch_seq, status,
         cursor_start_seq, cursor_end_seq, report_hash, headline,
         counts_json, payload_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      runId, accountId, reportDate, batchSeq, status,
      cursorStartSeq, maxIngestSeq, reportHash, viewModel.headline,
      JSON.stringify(viewModel.counts), payloadJson, nowIso, nowIso,
    );

    const insertEmail = db.prepare(
      `INSERT INTO mail_daily_report_email (
         run_id, account_id, message_id, level, has_risk, has_gap, summary_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const allMsgs = [...viewModel.groups.P0, ...viewModel.groups.P1, ...viewModel.groups.P2];
    for (const msg of allMsgs) {
      insertEmail.run(
        runId, accountId, msg.id, msg.level,
        msg.risk ? 1 : 0,
        (msg.evidence_gaps?.length ?? 0) > 0 ? 1 : 0,
        JSON.stringify({
          summary: msg.summary,
          risk: msg.risk,
          evidenceGaps: msg.evidence_gaps ?? [],
          deadlines: msg.deadlines ?? [],
        }),
      );
    }

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'briefing.run',
      outcome: 'ok',
      count: allMsgs.length,
    });

    return hydrateReportRow(
      db.prepare('SELECT * FROM mail_daily_report WHERE account_id = ? AND run_id = ?').get(accountId, runId),
    );
  });
}

export function listBriefings(db, { accountId, limit = 30 } = {}) {
  const safeLimit = Math.min(100, Math.max(1, Math.trunc(Number(limit) || 30)));
  return db.prepare(
    `SELECT run_id, report_date, batch_seq, status, cursor_start_seq, cursor_end_seq,
            headline, counts_json, created_at
     FROM mail_daily_report
     WHERE account_id = ?
     ORDER BY report_date DESC, batch_seq DESC
     LIMIT ?`,
  ).all(accountId, safeLimit).map((row) => {
    let counts = { total: 0, p0: 0, p1: 0, p2: 0 };
    try {
      counts = JSON.parse(String(row.counts_json ?? '{}'));
    } catch {
      counts = { total: 0, p0: 0, p1: 0, p2: 0 };
    }
    return {
      runId: row.run_id,
      reportDate: row.report_date,
      batchSeq: Number(row.batch_seq),
      status: row.status,
      cursorStartSeq: row.cursor_start_seq === null ? null : Number(row.cursor_start_seq),
      cursorEndSeq: row.cursor_end_seq === null ? null : Number(row.cursor_end_seq),
      headline: row.headline,
      counts,
      createdAt: row.created_at,
    };
  });
}

export function getBriefingByRunId(db, { accountId, runId }) {
  const row = db.prepare(
    'SELECT * FROM mail_daily_report WHERE account_id = ? AND run_id = ?',
  ).get(accountId, runId);
  if (!row) throw new MailError('NOT_FOUND');
  return hydrateReportRow(row);
}

/**
 * Strictly read-only lookup of the latest persisted briefing insight for one
 * clean message. Never triggers any model or background run.
 */
export function getMessageBriefingInsight(db, { accountId, messageId }) {
  const msg = db.prepare(
    'SELECT spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
  ).get(accountId, messageId);
  if (!msg || msg.spam_state !== 'clean') return { available: false };

  const row = db.prepare(
    `SELECT e.run_id, e.level, e.has_risk, e.has_gap, e.summary_json,
            r.report_date, r.batch_seq
     FROM mail_daily_report_email e
     JOIN mail_daily_report r ON r.account_id = e.account_id AND r.run_id = e.run_id
     WHERE e.account_id = ? AND e.message_id = ?
     ORDER BY r.report_date DESC, r.batch_seq DESC
     LIMIT 1`,
  ).get(accountId, messageId);
  if (!row) return { available: false };

  let summaryObj = {};
  try {
    summaryObj = JSON.parse(String(row.summary_json ?? '{}'));
  } catch {
    summaryObj = {};
  }
  return {
    available: true,
    runId: row.run_id,
    reportDate: row.report_date,
    batchSeq: Number(row.batch_seq),
    level: row.level,
    hasRisk: row.has_risk === 1,
    hasGap: row.has_gap === 1,
    summary: String(summaryObj.summary ?? ''),
    risk: String(summaryObj.risk ?? ''),
    evidenceGaps: Array.isArray(summaryObj.evidenceGaps) ? summaryObj.evidenceGaps : [],
    deadlines: Array.isArray(summaryObj.deadlines) ? summaryObj.deadlines : [],
  };
}
