/**
 * Deterministic mail priority rules engine (`CORP-DSH-DESIGN-040D §6.2`).
 *
 * Strictly zero LLM calls: evaluates spam state, enabled `fixed` rules (`ordinal ASC`,
 * enforcing `inTo` guard for P0), built-in action-verb / routine defaults, and `watch`
 * promotion (`P2 -> P1`). Supports CRUD, reorder, dry-run preview, and transactional
 * recalculation receipts with zero-body audit logging.
 */
import { createHash, randomUUID } from 'node:crypto';

import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';

export const ACTION_VERB_RE = /提交|确认|审批|回复|填写|报送|反馈|整改|完成|汇报|办理|落实|签署|核对/u;
export const ROUTINE_RE = /周报|月报|双周|工作总结|获奖.*名单|公示|通知公告|例会/iu;

const VALID_MODES = new Set(['fixed', 'watch']);
const VALID_PRIORITIES = new Set(['P0', 'P1', 'P2']);
const ALLOWED_MATCH_KEYS = new Set(['fromDomains', 'fromEmails', 'subjectKeywords', 'toOnly']);

function parseJsonArray(raw) {
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeEmailToken(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

function extractEmailDomain(addr) {
  const normalized = normalizeEmailToken(addr);
  const at = normalized.lastIndexOf('@');
  return at >= 0 ? normalized.slice(at + 1) : '';
}

function recipientContainsSelf(list, selfSet) {
  if (selfSet.size === 0) return false;
  for (const item of list) {
    const text = typeof item === 'string' ? item : (item?.email ?? item?.addr ?? '');
    const email = normalizeEmailToken(text);
    if (email && selfSet.has(email)) return true;
  }
  return false;
}

function normalizeStringList(raw, { lowercase = false, maxItems = 32, maxLen = 120 } = {}) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > maxItems) {
    throw new MailError('INVALID_INPUT', { details: { field: 'match' } });
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new MailError('INVALID_INPUT', { details: { field: 'match' } });
    const val = (lowercase ? item.trim().toLowerCase() : item.trim());
    if (!val) continue;
    if (val.length > maxLen) throw new MailError('INVALID_INPUT', { details: { field: 'match' } });
    if (!seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

export function normalizeRuleMatch(rawMatch) {
  if (!rawMatch || typeof rawMatch !== 'object' || Array.isArray(rawMatch)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'match' } });
  }
  for (const key of Object.keys(rawMatch)) {
    if (!ALLOWED_MATCH_KEYS.has(key)) throw new MailError('INVALID_INPUT', { details: { field: `match.${key}` } });
  }
  const fromDomains = normalizeStringList(rawMatch.fromDomains, { lowercase: true })
    .map((d) => d.replace(/^\.+/, ''));
  const fromEmails = normalizeStringList(rawMatch.fromEmails, { lowercase: true });
  const subjectKeywords = normalizeStringList(rawMatch.subjectKeywords, { lowercase: false });
  const toOnly = rawMatch.toOnly === true;
  if (fromDomains.length === 0 && fromEmails.length === 0 && subjectKeywords.length === 0) {
    throw new MailError('INVALID_INPUT', { details: { field: 'match' } });
  }
  return { fromDomains, fromEmails, subjectKeywords, toOnly };
}

function ruleMatchesMessage(rule, msg, inTo) {
  const match = rule.match;
  if (match.toOnly && !inTo) return false;
  const fromEmail = normalizeEmailToken(msg.fromAddr ?? msg.from_addr ?? '');
  const fromDomain = extractEmailDomain(fromEmail);
  const subject = String(msg.subject ?? '').toLowerCase();

  if (match.fromEmails.length > 0 && !match.fromEmails.includes(fromEmail)) return false;
  if (match.fromDomains.length > 0) {
    const domainHit = match.fromDomains.some((d) => fromDomain === d || fromDomain.endsWith(`.${d}`));
    if (!domainHit) return false;
  }
  if (match.subjectKeywords.length > 0) {
    const kwHit = match.subjectKeywords.some((kw) => subject.includes(kw.toLowerCase()));
    if (!kwHit) return false;
  }
  return true;
}

function mapRuleRow(row) {
  let match = { fromDomains: [], fromEmails: [], subjectKeywords: [], toOnly: false };
  try {
    const parsed = JSON.parse(String(row.match_json ?? '{}'));
    if (parsed && typeof parsed === 'object') {
      match = {
        fromDomains: Array.isArray(parsed.fromDomains) ? parsed.fromDomains : [],
        fromEmails: Array.isArray(parsed.fromEmails) ? parsed.fromEmails : [],
        subjectKeywords: Array.isArray(parsed.subjectKeywords) ? parsed.subjectKeywords : [],
        toOnly: parsed.toOnly === true,
      };
    }
  } catch {
    // Keep empty match fallback.
  }
  return {
    id: row.rule_id,
    mode: row.mode,
    targetPriority: row.target_priority,
    ordinal: Number(row.ordinal),
    enabled: row.enabled === 1,
    match,
    label: row.label,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Compute deterministic priority for one message row given active rules and self addresses.
 */
export function evaluateMessagePriority(msg, { rules = [], selfEmails = [] } = {}) {
  const spamState = msg.spamState ?? msg.spam_state ?? 'unknown';
  if (spamState === 'spam') {
    return { priority: 'P2', source: 'spam', ruleId: null };
  }
  if (spamState !== 'clean') {
    return { priority: 'P2', source: 'unclassified', ruleId: null };
  }

  const selfSet = new Set(
    (Array.isArray(selfEmails) ? selfEmails : [selfEmails])
      .map(normalizeEmailToken)
      .filter(Boolean),
  );
  const toList = parseJsonArray(msg.to ?? msg.to_json ?? []);
  const inTo = recipientContainsSelf(toList, selfSet);
  const subject = String(msg.subject ?? '');
  const snippet = String(msg.snippet ?? '');
  const combined = `${subject}\n${snippet}`;

  const enabledRules = rules
    .filter((r) => r.enabled)
    .sort((a, b) => Number(a.ordinal) - Number(b.ordinal) || String(a.id).localeCompare(String(b.id)));

  // 1. Fixed rules in explicit ordinal order; guard P0 against Cc/broadcast messages.
  for (const rule of enabledRules) {
    if (rule.mode !== 'fixed') continue;
    if (!ruleMatchesMessage(rule, msg, inTo)) continue;
    if (rule.targetPriority === 'P0' && !inTo) continue;
    return { priority: rule.targetPriority, source: 'rule_fixed', ruleId: rule.id };
  }

  // 2. Built-in deterministic classification.
  let priority;
  let source;
  const hasActionVerb = ACTION_VERB_RE.test(combined);
  const isRoutine = ROUTINE_RE.test(subject);
  if (!hasActionVerb && isRoutine) {
    priority = 'P2';
    source = 'system_routine';
  } else if (inTo) {
    priority = 'P0';
    source = 'system_direct';
  } else {
    priority = 'P2';
    source = 'system_default';
  }

  // 3. Watch rules promote P2 -> P1 only.
  if (priority === 'P2') {
    for (const rule of enabledRules) {
      if (rule.mode !== 'watch') continue;
      if (!ruleMatchesMessage(rule, msg, inTo)) continue;
      return { priority: 'P1', source: 'priority_watch', ruleId: rule.id };
    }
  }
  return { priority, source, ruleId: null };
}

export function listPriorityRules(db, accountId) {
  const rows = db.prepare(
    `SELECT rule_id, mode, target_priority, ordinal, enabled, match_json, label, created_at, updated_at
     FROM mail_priority_rule
     WHERE account_id = ?
     ORDER BY mode ASC, ordinal ASC, rule_id ASC`,
  ).all(accountId);
  return rows.map(mapRuleRow);
}

export function computeRulesSnapshotHash(rules) {
  const canonical = JSON.stringify(
    rules.map((r) => ({
      id: r.id,
      mode: r.mode,
      targetPriority: r.targetPriority,
      ordinal: r.ordinal,
      enabled: r.enabled,
      match: r.match,
    })),
  );
  return `sha256:${createHash('sha256').update(canonical).digest('hex')}`;
}

export function createPriorityRule(db, { accountId, mode, targetPriority, enabled = true, match, label, clock = () => Date.now() }) {
  if (!VALID_MODES.has(mode)) throw new MailError('INVALID_INPUT', { details: { field: 'mode' } });
  const normalizedTarget = mode === 'watch' ? 'P1' : targetPriority;
  if (!VALID_PRIORITIES.has(normalizedTarget)) throw new MailError('INVALID_INPUT', { details: { field: 'targetPriority' } });
  const cleanLabel = typeof label === 'string' ? label.trim() : '';
  if (!cleanLabel || cleanLabel.length > 80) throw new MailError('INVALID_INPUT', { details: { field: 'label' } });
  const normalizedMatch = normalizeRuleMatch(match);
  const nowIso = toIsoUtc(clock());
  const ruleId = `pr_${randomUUID().slice(0, 12)}`;

  return withImmediateTransaction(db, () => {
    const maxRow = db.prepare(
      'SELECT COALESCE(MAX(ordinal), -1) AS m FROM mail_priority_rule WHERE account_id = ? AND mode = ?',
    ).get(accountId, mode);
    const ordinal = Number(maxRow?.m ?? -1) + 1;
    db.prepare(
      `INSERT INTO mail_priority_rule (
         rule_id, account_id, mode, target_priority, ordinal, enabled, match_json, label, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      ruleId,
      accountId,
      mode,
      normalizedTarget,
      ordinal,
      enabled ? 1 : 0,
      JSON.stringify(normalizedMatch),
      cleanLabel,
      nowIso,
      nowIso,
    );
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'priority_rule.create',
      outcome: 'ok',
    });
    const row = db.prepare('SELECT * FROM mail_priority_rule WHERE account_id = ? AND rule_id = ?').get(accountId, ruleId);
    return mapRuleRow(row);
  });
}

export function updatePriorityRule(db, { accountId, ruleId, patch, clock = () => Date.now() }) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new MailError('INVALID_INPUT');
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const row = db.prepare('SELECT * FROM mail_priority_rule WHERE account_id = ? AND rule_id = ?').get(accountId, ruleId);
    if (!row) throw new MailError('NOT_FOUND');

    const mode = patch.mode !== undefined ? patch.mode : row.mode;
    if (!VALID_MODES.has(mode)) throw new MailError('INVALID_INPUT', { details: { field: 'mode' } });
    const rawTarget = patch.targetPriority !== undefined ? patch.targetPriority : row.target_priority;
    const targetPriority = mode === 'watch' ? 'P1' : rawTarget;
    if (!VALID_PRIORITIES.has(targetPriority)) throw new MailError('INVALID_INPUT', { details: { field: 'targetPriority' } });
    const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : row.enabled === 1;
    const label = patch.label !== undefined ? String(patch.label ?? '').trim() : row.label;
    if (!label || label.length > 80) throw new MailError('INVALID_INPUT', { details: { field: 'label' } });
    const matchJson = patch.match !== undefined
      ? JSON.stringify(normalizeRuleMatch(patch.match))
      : row.match_json;

    db.prepare(
      `UPDATE mail_priority_rule
       SET mode = ?, target_priority = ?, enabled = ?, match_json = ?, label = ?, updated_at = ?
       WHERE account_id = ? AND rule_id = ?`,
    ).run(mode, targetPriority, enabled ? 1 : 0, matchJson, label, nowIso, accountId, ruleId);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'priority_rule.update',
      outcome: 'ok',
    });
    const updated = db.prepare('SELECT * FROM mail_priority_rule WHERE account_id = ? AND rule_id = ?').get(accountId, ruleId);
    return mapRuleRow(updated);
  });
}

export function deletePriorityRule(db, { accountId, ruleId, clock = () => Date.now() }) {
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const res = db.prepare('DELETE FROM mail_priority_rule WHERE account_id = ? AND rule_id = ?').run(accountId, ruleId);
    if (Number(res.changes ?? 0) === 0) throw new MailError('NOT_FOUND');
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'priority_rule.delete',
      outcome: 'ok',
    });
    return { deleted: true, id: ruleId };
  });
}

export function reorderPriorityRules(db, { accountId, mode, orderedIds, clock = () => Date.now() }) {
  if (!VALID_MODES.has(mode)) throw new MailError('INVALID_INPUT', { details: { field: 'mode' } });
  if (!Array.isArray(orderedIds) || orderedIds.length > 200) {
    throw new MailError('INVALID_INPUT', { details: { field: 'orderedIds' } });
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT rule_id FROM mail_priority_rule WHERE account_id = ? AND mode = ?',
    ).all(accountId, mode).map((r) => r.rule_id);
    const existingSet = new Set(existing);
    if (orderedIds.some((id) => typeof id !== 'string' || !existingSet.has(id))) {
      throw new MailError('INVALID_INPUT', { details: { field: 'orderedIds' } });
    }
    const ordered = [...new Set(orderedIds)];
    for (const id of existing) {
      if (!ordered.includes(id)) ordered.push(id);
    }
    const stmt = db.prepare(
      'UPDATE mail_priority_rule SET ordinal = ?, updated_at = ? WHERE account_id = ? AND rule_id = ?',
    );
    ordered.forEach((id, idx) => {
      stmt.run(idx, nowIso, accountId, id);
    });
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'priority_rule.reorder',
      outcome: 'ok',
      count: ordered.length,
    });
    return listPriorityRules(db, accountId);
  });
}

export function countRuleHits(db, accountId) {
  const rows = db.prepare(
    `SELECT t.priority_rule_id AS ruleId, COUNT(*) AS hitCount
     FROM mail_triage t
     JOIN mail_message m ON m.account_id = t.account_id AND m.message_id = t.message_id
     WHERE t.account_id = ?
       AND m.spam_state = 'clean'
       AND t.priority_source NOT IN ('manual', 'user_manual')
       AND t.priority_rule_id IS NOT NULL
     GROUP BY t.priority_rule_id`,
  ).all(accountId);
  const map = new Map();
  for (const row of rows) {
    map.set(row.ruleId, Number(row.hitCount ?? 0));
  }
  return map;
}

export function ensureMessageTriageRow(db, { accountId, messageRow, rules = null, selfEmails = [], nowIso = toIsoUtc() }) {
  const activeRules = rules ?? listPriorityRules(db, accountId);
  const verdict = evaluateMessagePriority(messageRow, { rules: activeRules, selfEmails });
  db.prepare(
    `INSERT INTO mail_triage (
       account_id, message_id, priority, priority_source, priority_rule_id, triage_state, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'open', ?)
     ON CONFLICT(account_id, message_id) DO UPDATE SET
       priority = excluded.priority,
       priority_source = excluded.priority_source,
       priority_rule_id = excluded.priority_rule_id,
       updated_at = excluded.updated_at
     WHERE mail_triage.priority_source NOT IN ('manual', 'user_manual')`,
  ).run(accountId, messageRow.message_id ?? messageRow.id, verdict.priority, verdict.source, verdict.ruleId, nowIso);
  return verdict;
}

function evaluateAccountRows(db, accountId, selfEmails) {
  const rules = listPriorityRules(db, accountId);
  const ruleSnapshotHash = computeRulesSnapshotHash(rules);
  const rows = db.prepare(
    `SELECT m.message_id, m.spam_state, m.from_addr, m.to_json, m.subject, m.snippet,
            t.priority AS current_priority, t.priority_source AS current_source, t.priority_rule_id AS current_rule_id
     FROM mail_message m
     LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
     WHERE m.account_id = ? AND m.spam_state = 'clean'
     ORDER BY m.received_at DESC, m.message_id DESC`,
  ).all(accountId);

  const changes = [];
  const breakdown = { P0: 0, P1: 0, P2: 0 };
  let skippedManualCount = 0;
  for (const row of rows) {
    if (row.current_source === 'manual' || row.current_source === 'user_manual') {
      skippedManualCount += 1;
      const kept = VALID_PRIORITIES.has(row.current_priority) ? row.current_priority : 'P2';
      breakdown[kept] += 1;
      continue;
    }
    const next = evaluateMessagePriority(row, { rules, selfEmails });
    breakdown[next.priority] += 1;
    const prevPriority = row.current_priority ?? null;
    const prevSource = row.current_source ?? null;
    const prevRuleId = row.current_rule_id ?? null;
    if (prevPriority !== next.priority || prevSource !== next.source || prevRuleId !== next.ruleId) {
      changes.push({
        messageId: row.message_id,
        subject: row.subject,
        fromPriority: prevPriority,
        toPriority: next.priority,
        source: next.source,
        ruleId: next.ruleId,
      });
    }
  }
  return { evaluatedCount: rows.length, skippedManualCount, changes, breakdown, ruleSnapshotHash };
}

export function previewPriorityRecalculation(db, accountId, selfEmails = []) {
  const result = evaluateAccountRows(db, accountId, selfEmails);
  return {
    dryRun: true,
    evaluatedCount: result.evaluatedCount,
    skippedManualCount: result.skippedManualCount,
    changedCount: result.changes.length,
    breakdown: result.breakdown,
    ruleSnapshotHash: result.ruleSnapshotHash,
    samples: result.changes.slice(0, 12).map((c) => ({
      messageId: c.messageId,
      subject: c.subject,
      fromPriority: c.fromPriority,
      toPriority: c.toPriority,
      source: c.source,
    })),
  };
}

export function applyPriorityRecalculation(db, accountId, selfEmails = [], clock = () => Date.now()) {
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const result = evaluateAccountRows(db, accountId, selfEmails);
    const upsert = db.prepare(
      `INSERT INTO mail_triage (
         account_id, message_id, priority, priority_source, priority_rule_id, triage_state, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'open', ?)
       ON CONFLICT(account_id, message_id) DO UPDATE SET
         priority = excluded.priority,
         priority_source = excluded.priority_source,
         priority_rule_id = excluded.priority_rule_id,
         updated_at = excluded.updated_at
       WHERE mail_triage.priority_source NOT IN ('manual', 'user_manual')`,
    );
    for (const change of result.changes) {
      upsert.run(accountId, change.messageId, change.toPriority, change.source, change.ruleId, nowIso);
    }
    const receiptId = `rcpt_${randomUUID().slice(0, 12)}`;
    db.prepare(
      `INSERT INTO mail_priority_history_receipt (
         receipt_id, account_id, evaluated_count, changed_count, rule_snapshot_hash, applied_at
       ) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(receiptId, accountId, result.evaluatedCount, result.changes.length, result.ruleSnapshotHash, nowIso);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'priority_rule.recalculate',
      outcome: 'ok',
      count: result.changes.length,
    });
    return {
      dryRun: false,
      receiptId,
      evaluatedCount: result.evaluatedCount,
      skippedManualCount: result.skippedManualCount,
      changedCount: result.changes.length,
      breakdown: result.breakdown,
      ruleSnapshotHash: result.ruleSnapshotHash,
      appliedAt: nowIso,
    };
  });
}

export function getLatestRecalcReceipt(db, accountId) {
  const row = db.prepare(
    `SELECT receipt_id AS receiptId, evaluated_count AS evaluatedCount, changed_count AS changedCount,
            rule_snapshot_hash AS ruleSnapshotHash, applied_at AS appliedAt
     FROM mail_priority_history_receipt
     WHERE account_id = ?
     ORDER BY applied_at DESC, receipt_id DESC
     LIMIT 1`,
  ).get(accountId);
  return row ?? null;
}
