/**
 * Unified local search across clean mail messages (FTS5 trigram with bounded LIKE
 * fallback), todos, and confirmed knowledge cards. Strictly scoped by `account_id`.
 */
import { ensureFtsTable } from '../store/migrations.mjs';
import { MailError } from '../transport/error-map.mjs';

const VALID_SCOPES = new Set(['all', 'mail', 'todo', 'knowledge']);
const VALID_PRIORITIES = new Set(['P0', 'P1', 'P2']);

export function escapeSqlLike(value) {
  return String(value ?? '').replace(/[\\%_]/gu, '\\$&');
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

function searchMail(db, { accountId, q, priority, limit }) {
  const trimmed = q.trim();
  const useFts = trimmed.length >= 3 && hasFtsTable(db);
  let rows = [];
  let engine = 'like';

  if (useFts) {
    try {
      const params = [accountId, toFtsPhrase(trimmed)];
      let prioClause = '';
      if (priority) {
        prioClause = "AND COALESCE(t.priority, 'P2') = ?";
        params.push(priority);
      }
      params.push(limit);
      rows = db.prepare(
        `SELECT m.message_id AS id, m.folder_id AS folderId, m.subject,
                m.from_name AS fromName, m.from_addr AS fromAddr,
                m.snippet, m.received_at AS receivedAt, m.is_read AS isRead,
                COALESCE(t.priority, 'P2') AS priority,
                COALESCE(t.triage_state, 'open') AS triageState
         FROM mail_message_fts f
         JOIN mail_message m ON m.account_id = f.account_id AND m.message_id = f.message_id
         LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
         WHERE f.account_id = ?
           AND m.spam_state = 'clean'
           AND mail_message_fts MATCH ?
           ${prioClause}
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
    const params = [accountId];
    let where = "m.account_id = ? AND m.spam_state = 'clean'";
    if (trimmed !== '') {
      const pattern = `%${escapeSqlLike(trimmed)}%`;
      where += ` AND (m.subject LIKE ? ESCAPE '\\' OR COALESCE(m.from_name, '') LIKE ? ESCAPE '\\' OR COALESCE(m.from_addr, '') LIKE ? ESCAPE '\\' OR COALESCE(m.snippet, '') LIKE ? ESCAPE '\\' OR COALESCE(m.body_text, '') LIKE ? ESCAPE '\\')`;
      params.push(pattern, pattern, pattern, pattern, pattern);
    }
    if (priority) {
      where += " AND COALESCE(t.priority, 'P2') = ?";
      params.push(priority);
    }
    params.push(limit);
    rows = db.prepare(
      `SELECT m.message_id AS id, m.folder_id AS folderId, m.subject,
              m.from_name AS fromName, m.from_addr AS fromAddr,
              m.snippet, m.received_at AS receivedAt, m.is_read AS isRead,
              COALESCE(t.priority, 'P2') AS priority,
              COALESCE(t.triage_state, 'open') AS triageState
       FROM mail_message m
       LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
       WHERE ${where}
       ORDER BY m.received_at DESC, m.message_id DESC
       LIMIT ?`,
    ).all(...params);
  }

  return {
    engine,
    items: rows.map((r) => ({
      id: r.id,
      folderId: r.folderId,
      subject: r.subject,
      from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
      snippet: r.snippet ?? '',
      receivedAt: r.receivedAt,
      isRead: r.isRead === 1,
      priority: r.priority,
      triageState: r.triageState,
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
  confirmedKnowledgeOnly = false,
  limit = 20,
}) {
  if (!VALID_SCOPES.has(scope)) throw new MailError('INVALID_INPUT', { details: { field: 'scope' } });
  if (priority !== null && priority !== undefined && priority !== '' && !VALID_PRIORITIES.has(priority)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'priority' } });
  }
  if (typeof q !== 'string' || q.trim().length > 100) {
    throw new MailError('INVALID_INPUT', { details: { field: 'q' } });
  }
  const safeLimit = Math.min(50, Math.max(1, Math.trunc(Number(limit) || 20)));
  const normalizedPriority = priority && VALID_PRIORITIES.has(priority) ? priority : null;

  const mailRes = (scope === 'all' || scope === 'mail')
    ? searchMail(db, { accountId, q, priority: normalizedPriority, limit: safeLimit })
    : { engine: 'skipped', items: [] };
  const todos = (scope === 'all' || scope === 'todo')
    ? searchTodos(db, { accountId, q, limit: safeLimit })
    : [];
  const knowledge = (scope === 'all' || scope === 'knowledge')
    ? searchKnowledge(db, { accountId, q, confirmedOnly: confirmedKnowledgeOnly, limit: safeLimit })
    : [];

  return {
    q: q.trim(),
    scope,
    priority: normalizedPriority,
    engine: mailRes.engine,
    mail: mailRes.items,
    todos,
    knowledge,
  };
}
