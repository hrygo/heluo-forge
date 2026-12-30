/**
 * Unified local search across clean mail messages (FTS5 trigram with bounded LIKE
 * fallback), todos, and confirmed knowledge cards. Strictly scoped by `account_id`.
 *
 * Supports NFKC normalization and safe inline search operators:
 * `from:<val>`, `has:attachment`, `is:unread`, `is:read`, `p:p0|p1|p2`,
 * `dir:in|out`, `after:YYYY-MM-DD`, `before:YYYY-MM-DD`.
 */
import { ensureFtsTable } from '../store/migrations.mjs';
import { MailError } from '../transport/error-map.mjs';
import { isValidCalendarDate } from './daily-view-model.mjs';
import { computeRepliedMessageIds } from './today.mjs';

const VALID_SCOPES = new Set(['all', 'mail', 'todo', 'knowledge']);
const VALID_PRIORITIES = new Set(['P0', 'P1', 'P2']);
const VALID_DIRECTIONS = new Set(['inbound', 'outbound']);
const VALID_TRIAGE = new Set(['open', 'done', 'snoozed', 'archived']);
const OPERATOR_TOKEN_RE = /\b(from|has|is|p|priority|dir|after|before):([^\s]+)/giu;
const PRIORITY_OPERATOR_MAP = new Map([
  ['0', 'P0'],
  ['P0', 'P0'],
  ['紧急', 'P0'],
  ['1', 'P1'],
  ['P1', 'P1'],
  ['重要', 'P1'],
  ['2', 'P2'],
  ['P2', 'P2'],
  ['普通', 'P2'],
]);

export function escapeSqlLike(value) {
  return String(value ?? '').replace(/[\\%_]/gu, '\\$&');
}

/**
 * Normalize fullwidth characters/punctuation via NFKC and collapse redundant spaces.
 */
export function normalizeSearchText(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Parse inline structured search operators safely without losing free-text terms.
 */
export function parseSearchOperators(rawQuery) {
  const normalized = normalizeSearchText(rawQuery);
  const ops = {};
  const residual = normalized.replace(OPERATOR_TOKEN_RE, (full, rawKey, rawVal) => {
    const key = rawKey.toLowerCase();
    const val = rawVal.trim();
    if (key === 'from' && val) {
      ops.sender = val.toLowerCase();
      return ' ';
    }
    if (key === 'has' && val.toLowerCase() === 'attachment') {
      ops.hasAttachment = true;
      return ' ';
    }
    if (key === 'is') {
      const lower = val.toLowerCase();
      if (lower === 'unread') { ops.unreadOnly = true; return ' '; }
      if (lower === 'read') { ops.unreadOnly = false; return ' '; }
    }
    if (key === 'p' || key === 'priority') {
      const mapped = PRIORITY_OPERATOR_MAP.get(val.toUpperCase()) ?? PRIORITY_OPERATOR_MAP.get(val);
      if (mapped) { ops.priority = mapped; return ' '; }
    }
    if (key === 'dir') {
      const lower = val.toLowerCase();
      if (lower === 'in' || lower === 'inbound') { ops.direction = 'inbound'; return ' '; }
      if (lower === 'out' || lower === 'outbound') { ops.direction = 'outbound'; return ' '; }
    }
    if (key === 'after' && isValidCalendarDate(val)) {
      ops.since = val;
      return ' ';
    }
    if (key === 'before' && isValidCalendarDate(val)) {
      ops.until = val;
      return ' ';
    }
    return full;
  });
  return {
    freeText: residual.replace(/\s+/gu, ' ').trim(),
    operators: ops,
  };
}

function hasFtsTable(db) {
  const row = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mail_message_fts'",
  ).get();
  return Boolean(row);
}

/**
 * Quote a user query string safely as an FTS5 trigram literal phrase so special
 * syntax characters (`"`, `*`, `OR`, `-`) cannot trigger FTS parser errors.
 */
function toFtsPhrase(query) {
  return `"${String(query).replaceAll('"', '""')}"`;
}

/**
 * Keep `mail_message_fts` aligned with one message row. Only `spam_state === 'clean'`
 * messages are indexed; spam/unknown rows are purged immediately.
 */
export function syncMessageFtsRow(db, row) {
  if (!hasFtsTable(db)) {
    const ensured = ensureFtsTable(db);
    if (!ensured.available) return false;
  }
  const accountId = row.account_id ?? row.accountId;
  const messageId = row.message_id ?? row.messageId ?? row.id;
  const spamState = row.spam_state ?? row.spamState;
  try {
    db.prepare('DELETE FROM mail_message_fts WHERE account_id = ? AND message_id = ?').run(accountId, messageId);
    if (spamState !== 'clean') return true;
    db.prepare(
      `INSERT INTO mail_message_fts (account_id, message_id, subject, from_name, from_addr, snippet, body_text)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      accountId,
      messageId,
      String(row.subject ?? ''),
      String(row.from_name ?? row.fromName ?? ''),
      String(row.from_addr ?? row.fromAddr ?? ''),
      String(row.snippet ?? ''),
      String(row.body_text ?? row.bodyText ?? ''),
    );
    return true;
  } catch {
    return false;
  }
}

export function rebuildAccountFts(db, accountId) {
  const ensured = ensureFtsTable(db);
  if (!ensured.available) return { available: false, indexed: 0 };
  db.prepare('DELETE FROM mail_message_fts WHERE account_id = ?').run(accountId);
  const rows = db.prepare(
    `SELECT account_id, message_id, spam_state, subject, from_name, from_addr, snippet, body_text
     FROM mail_message
     WHERE account_id = ? AND spam_state = 'clean'`,
  ).all(accountId);
  const insert = db.prepare(
    `INSERT INTO mail_message_fts (account_id, message_id, subject, from_name, from_addr, snippet, body_text)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const row of rows) {
    insert.run(
      row.account_id,
      row.message_id,
      String(row.subject ?? ''),
      String(row.from_name ?? ''),
      String(row.from_addr ?? ''),
      String(row.snippet ?? ''),
      String(row.body_text ?? ''),
    );
  }
  return { available: true, indexed: rows.length };
}

function buildMailFilterClauses(filters) {
  const clauses = [];
  const params = [];
  if (filters.priority) {
    clauses.push("COALESCE(t.priority, 'P2') = ?");
    params.push(filters.priority);
  }
  if (filters.direction) {
    clauses.push('m.direction = ?');
    params.push(filters.direction);
  }
  if (filters.unreadOnly === true) {
    clauses.push('m.is_read = 0');
  } else if (filters.unreadOnly === false) {
    clauses.push('m.is_read = 1');
  }
  if (filters.hasAttachment === true) {
    clauses.push('m.has_attachment = 1');
  }
  if (filters.triageState) {
    clauses.push("COALESCE(t.triage_state, 'open') = ?");
    params.push(filters.triageState);
  }
  if (filters.sender) {
    const pattern = `%${escapeSqlLike(filters.sender)}%`;
    clauses.push("(COALESCE(m.from_name, '') LIKE ? ESCAPE '\\' OR COALESCE(m.from_addr, '') LIKE ? ESCAPE '\\')");
    params.push(pattern, pattern);
  }
  if (filters.since) {
    clauses.push('m.received_at >= ?');
    params.push(new Date(`${filters.since}T00:00:00+08:00`).toISOString());
  }
  if (filters.until) {
    clauses.push('m.received_at <= ?');
    params.push(new Date(`${filters.until}T23:59:59.999+08:00`).toISOString());
  }
  return { clauses, params };
}

function formatSearchToSummary(toJson) {
  let list = [];
  try {
    const parsed = JSON.parse(String(toJson ?? '[]'));
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    list = [];
  }
  if (list.length === 0) return '';
  const first = String(list[0] ?? '').trim();
  const lt = first.lastIndexOf('<');
  const gt = first.lastIndexOf('>');
  let label = first;
  if (lt > 0 && gt > lt) {
    label = first.slice(0, lt).trim().replace(/^["']|["']$/gu, '').trim() || first.slice(lt + 1, gt).trim();
  } else if (lt === 0 && gt > lt) {
    label = first.slice(1, gt).trim();
  }
  return list.length > 1 ? `${label} 等 ${list.length} 人` : label;
}

const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/gu;

/**
 * Produce a bounded, single-line hit excerpt prioritizing context around `query`.
 */
export function buildMatchExcerpt({ snippet = '', bodyText = '', query = '', maxChars = 140 }) {
  const limit = Math.max(4, Math.trunc(Number(maxChars) || 140));
  const clean = (raw) => String(raw ?? '')
    .replace(BIDI_CONTROL_RE, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const cleanSnippet = clean(snippet);
  const cleanBody = clean(bodyText);
  const needle = clean(query).toLowerCase();
  if (needle) {
    for (const candidate of [cleanBody, cleanSnippet]) {
      if (!candidate) continue;
      const idx = candidate.toLowerCase().indexOf(needle);
      if (idx >= 0) {
        if (needle.length >= limit) {
          return candidate.slice(idx, idx + limit).trim();
        }
        const avail = Math.max(0, limit - needle.length - 2);
        const half = Math.floor(avail / 2);
        const start = Math.max(0, idx - half);
        const end = Math.min(candidate.length, idx + needle.length + half);
        const prefix = start > 0 ? '…' : '';
        const suffix = end < candidate.length ? '…' : '';
        const out = `${prefix}${candidate.slice(start, end).trim()}${suffix}`;
        return out.length > limit ? `${out.slice(0, limit - 1).trim()}…` : out;
      }
    }
  }
  const fallback = cleanSnippet || cleanBody;
  if (!fallback) return '';
  return fallback.length > limit ? `${fallback.slice(0, limit - 1).trim()}…` : fallback;
}

function searchMail(db, { accountId, freeText, filters, limit, includeBodyExcerpt = true }) {
  const trimmed = freeText.trim();
  const useFts = trimmed.length >= 3 && hasFtsTable(db);
  let rows = [];
  let engine = 'like';
  const extra = buildMailFilterClauses(filters);
  const bodySelect = includeBodyExcerpt ? ', m.body_text AS bodyText' : '';

  if (useFts) {
    try {
      const sqlClauses = [
        'f.account_id = ?',
        "m.spam_state = 'clean'",
        'mail_message_fts MATCH ?',
        ...extra.clauses,
      ];
      const params = [accountId, toFtsPhrase(trimmed), ...extra.params, limit];
      rows = db.prepare(
        `SELECT m.message_id AS id, m.folder_id AS folderId, m.thread_id AS threadId,
                m.direction, m.has_attachment AS hasAttachment, m.subject,
                m.from_name AS fromName, m.from_addr AS fromAddr, m.to_json AS toJson,
                m.snippet${bodySelect}, m.received_at AS receivedAt, m.is_read AS isRead,
                COALESCE(t.priority, 'P2') AS priority,
                COALESCE(t.triage_state, 'open') AS triageState
         FROM mail_message_fts f
         JOIN mail_message m ON m.account_id = f.account_id AND m.message_id = f.message_id
         LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
         WHERE ${sqlClauses.join(' AND ')}
         ORDER BY m.received_at DESC, m.message_id DESC
         LIMIT ?`,
      ).all(...params);
      engine = 'fts5_trigram';
    } catch {
      rows = [];
      engine = 'like';
    }
  }

  if (engine === 'like') {
    const sqlClauses = ['m.account_id = ?', "m.spam_state = 'clean'"];
    const params = [accountId];
    if (trimmed !== '') {
      const pattern = `%${escapeSqlLike(trimmed)}%`;
      if (includeBodyExcerpt) {
        sqlClauses.push("(m.subject LIKE ? ESCAPE '\\' OR COALESCE(m.from_name, '') LIKE ? ESCAPE '\\' OR COALESCE(m.from_addr, '') LIKE ? ESCAPE '\\' OR COALESCE(m.snippet, '') LIKE ? ESCAPE '\\' OR COALESCE(m.body_text, '') LIKE ? ESCAPE '\\')");
        params.push(pattern, pattern, pattern, pattern, pattern);
      } else {
        sqlClauses.push("(m.subject LIKE ? ESCAPE '\\' OR COALESCE(m.from_name, '') LIKE ? ESCAPE '\\' OR COALESCE(m.from_addr, '') LIKE ? ESCAPE '\\' OR COALESCE(m.snippet, '') LIKE ? ESCAPE '\\')");
        params.push(pattern, pattern, pattern, pattern);
      }
    }
    sqlClauses.push(...extra.clauses);
    params.push(...extra.params, limit);
    rows = db.prepare(
      `SELECT m.message_id AS id, m.folder_id AS folderId, m.thread_id AS threadId,
              m.direction, m.has_attachment AS hasAttachment, m.subject,
              m.from_name AS fromName, m.from_addr AS fromAddr, m.to_json AS toJson,
              m.snippet${bodySelect}, m.received_at AS receivedAt, m.is_read AS isRead,
              COALESCE(t.priority, 'P2') AS priority,
              COALESCE(t.triage_state, 'open') AS triageState
       FROM mail_message m
       LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
       WHERE ${sqlClauses.join(' AND ')}
       ORDER BY m.received_at DESC, m.message_id DESC
       LIMIT ?`,
    ).all(...params);
  }

  const repliedIds = computeRepliedMessageIds(db, accountId, rows);
  return {
    engine,
    items: rows.map((r) => ({
      id: r.id,
      folderId: r.folderId,
      subject: r.subject,
      from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
      toSummary: formatSearchToSummary(r.toJson),
      snippet: r.snippet ?? '',
      ...(includeBodyExcerpt
        ? { excerpt: buildMatchExcerpt({ snippet: r.snippet, bodyText: r.bodyText, query: trimmed }) }
        : {}),
      receivedAt: r.receivedAt,
      isRead: r.isRead === 1,
      hasAttachment: r.hasAttachment === 1,
      direction: r.direction ?? 'inbound',
      priority: r.priority,
      triageState: r.triageState,
      replied: repliedIds.has(r.id),
    })),
  };
}

function searchTodos(db, { accountId, q, limit }) {
  const trimmed = q.trim();
  const params = [accountId];
  let where = 'account_id = ?';
  if (trimmed !== '') {
    where += " AND title LIKE ? ESCAPE '\\'";
    params.push(`%${escapeSqlLike(trimmed)}%`);
  }
  params.push(limit);
  return db.prepare(
    `SELECT todo_id AS id, message_id AS messageId, title, status, priority, due_date AS dueDate, updated_at AS updatedAt
     FROM mail_todo
     WHERE ${where}
     ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'done' THEN 1 ELSE 2 END, updated_at DESC
     LIMIT ?`,
  ).all(...params);
}

function searchKnowledge(db, { accountId, q, confirmedOnly = false, limit }) {
  const trimmed = q.trim();
  const params = [accountId];
  let where = 'account_id = ?';
  if (confirmedOnly) {
    where += " AND status = 'confirmed'";
  }
  if (trimmed !== '') {
    const pattern = `%${escapeSqlLike(trimmed)}%`;
    where += " AND (title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\')";
    params.push(pattern, pattern, pattern);
  }
  params.push(limit);
  return db.prepare(
    `SELECT card_id AS id, kind, title, summary, tags_json AS tagsJson, source_message_id AS sourceMessageId, status, updated_at AS updatedAt
     FROM mail_knowledge_card
     WHERE ${where}
     ORDER BY updated_at DESC, card_id DESC
     LIMIT ?`,
  ).all(...params).map((r) => {
    let tags = [];
    try {
      const parsed = JSON.parse(r.tagsJson ?? '[]');
      if (Array.isArray(parsed)) tags = parsed;
    } catch {
      tags = [];
    }
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      summary: r.summary,
      tags,
      sourceMessageId: r.sourceMessageId ?? null,
      status: r.status,
      updatedAt: r.updatedAt,
    };
  });
}

export function unifiedSearch(db, {
  accountId,
  q = '',
  scope = 'all',
  priority = null,
  direction = null,
  unreadOnly = undefined,
  hasAttachment = undefined,
  triageState = null,
  sender = null,
  since = null,
  until = null,
  confirmedKnowledgeOnly = false,
  includeBodyExcerpt = true,
  limit = 20,
}) {
  if (!VALID_SCOPES.has(scope)) throw new MailError('INVALID_INPUT', { details: { field: 'scope' } });
  if (priority !== null && priority !== undefined && priority !== '' && !VALID_PRIORITIES.has(priority)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'priority' } });
  }
  if (direction !== null && direction !== undefined && direction !== '' && !VALID_DIRECTIONS.has(direction)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'direction' } });
  }
  if (triageState !== null && triageState !== undefined && triageState !== '' && !VALID_TRIAGE.has(triageState)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'triageState' } });
  }
  if (since !== null && since !== undefined && since !== '' && !isValidCalendarDate(since)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'since' } });
  }
  if (until !== null && until !== undefined && until !== '' && !isValidCalendarDate(until)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'until' } });
  }
  if (typeof q !== 'string' || q.trim().length > 100) {
    throw new MailError('INVALID_INPUT', { details: { field: 'q' } });
  }
  const safeLimit = Math.min(50, Math.max(1, Math.trunc(Number(limit) || 20)));
  const { freeText, operators } = parseSearchOperators(q);

  const appliedFilters = {
    priority: (priority && VALID_PRIORITIES.has(priority)) ? priority : (operators.priority ?? null),
    direction: (direction && VALID_DIRECTIONS.has(direction)) ? direction : (operators.direction ?? null),
    unreadOnly: typeof unreadOnly === 'boolean' ? unreadOnly : operators.unreadOnly,
    hasAttachment: hasAttachment === true ? true : (operators.hasAttachment === true ? true : undefined),
    triageState: (triageState && VALID_TRIAGE.has(triageState)) ? triageState : null,
    sender: (typeof sender === 'string' && sender.trim() !== '')
      ? normalizeSearchText(sender).toLowerCase()
      : (operators.sender ?? null),
    since: (since && isValidCalendarDate(since)) ? since : (operators.since ?? null),
    until: (until && isValidCalendarDate(until)) ? until : (operators.until ?? null),
  };

  const mailRes = (scope === 'all' || scope === 'mail')
    ? searchMail(db, { accountId, freeText, filters: appliedFilters, limit: safeLimit, includeBodyExcerpt })
    : { engine: 'skipped', items: [] };
  const todos = (scope === 'all' || scope === 'todo')
    ? searchTodos(db, { accountId, q: freeText, limit: safeLimit })
    : [];
  const knowledge = (scope === 'all' || scope === 'knowledge')
    ? searchKnowledge(db, { accountId, q: freeText, confirmedOnly: confirmedKnowledgeOnly, limit: safeLimit })
    : [];

  return {
    q: q.trim(),
    scope,
    priority: appliedFilters.priority,
    appliedFilters,
    engine: mailRes.engine,
    mail: mailRes.items,
    todos,
    knowledge,
  };
}
