/**
 * Account-scoped mail todo domain service with optimistic locking (`expectedVersion`)
 * and zero-body audit logging.
 */
import { randomUUID } from 'node:crypto';

import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';

const VALID_STATUSES = new Set(['open', 'done', 'dismissed']);
const VALID_LIST_FILTERS = new Set(['open', 'waiting', 'done', 'dismissed', 'all']);
const VALID_LIFECYCLE_BUCKETS = new Set(['active', 'waiting']);
const VALID_PRIORITIES = new Set(['high', 'normal', 'low']);
const VALID_PROVENANCES = new Set(['manual', 'ai_assisted', 'briefing']);
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/u;

function isRealCalendarDate(str) {
  const m = DATE_RE.exec(str);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function normalizeOptionalDate(raw, fieldName) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') throw new MailError('INVALID_INPUT', { details: { field: fieldName } });
  const trimmed = raw.trim();
  if (!isRealCalendarDate(trimmed)) throw new MailError('INVALID_INPUT', { details: { field: fieldName } });
  return trimmed;
}

function normalizeSnoozedUntil(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string' || Number.isNaN(Date.parse(raw))) {
    throw new MailError('INVALID_INPUT', { details: { field: 'snoozedUntil' } });
  }
  return new Date(Date.parse(raw)).toISOString();
}

function normalizeWaitingOn(raw) {
  if (raw === null || raw === undefined) return '';
  if (typeof raw !== 'string') throw new MailError('INVALID_INPUT', { details: { field: 'waitingOn' } });
  return raw.trim().slice(0, 120);
}

function normalizeSubsteps(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) {
    throw new MailError('INVALID_INPUT', { details: { field: 'substeps' } });
  }
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      throw new MailError('INVALID_INPUT', { details: { field: 'substeps' } });
    }
    const text = typeof item.text === 'string' ? item.text.trim().slice(0, 200) : '';
    if (!text) continue;
    const rawId = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : `step_${randomUUID().slice(0, 8)}`;
    const id = seen.has(rawId) ? `step_${randomUUID().slice(0, 8)}` : rawId;
    seen.add(id);
    out.push({ id, text, done: item.done === true });
  }
  return out;
}

function parseSubstepsJson(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed
          .filter((item) => item && typeof item === 'object' && typeof item.text === 'string' && item.text.trim())
          .map((item) => ({
            id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `step_${String(item.text).length}`,
            text: item.text.trim().slice(0, 200),
            done: item.done === true,
          }))
      : [];
  } catch {
    return [];
  }
}

function mapTodoRow(row) {
  return {
    id: row.todo_id,
    messageId: row.message_id ?? null,
    messageSubject: row.message_subject ?? null,
    messageFolderId: row.message_folder_id ?? null,
    title: row.title,
    status: row.status,
    priority: row.priority,
    dueDate: row.due_date ?? null,
    lifecycleBucket: row.lifecycle_bucket === 'waiting' ? 'waiting' : 'active',
    waitingOn: row.waiting_on ?? '',
    waitingSince: row.waiting_since ?? null,
    plannedFor: row.planned_for ?? null,
    snoozedUntil: row.snoozed_until ?? null,
    substeps: parseSubstepsJson(row.substeps_json),
    provenance: row.provenance,
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function countTodosByStatus(db, accountId) {
  const row = db.prepare(
    `SELECT
       SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_cnt,
       SUM(CASE WHEN status = 'open' AND lifecycle_bucket = 'waiting' THEN 1 ELSE 0 END) AS waiting_cnt,
       SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done_cnt,
       SUM(CASE WHEN status = 'dismissed' THEN 1 ELSE 0 END) AS dismissed_cnt,
       COUNT(*) AS all_cnt
     FROM mail_todo
     WHERE account_id = ?`,
  ).get(accountId);
  return {
    open: Number(row?.open_cnt ?? 0),
    waiting: Number(row?.waiting_cnt ?? 0),
    done: Number(row?.done_cnt ?? 0),
    dismissed: Number(row?.dismissed_cnt ?? 0),
    all: Number(row?.all_cnt ?? 0),
  };
}

export function listTodos(db, { accountId, status = null, messageId = null, limit = 100 } = {}) {
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 100)));
  const params = [accountId];
  let where = 't.account_id = ?';
  if (messageId) {
    where += ' AND t.message_id = ?';
    params.push(String(messageId).trim());
  }
  if (status && status !== 'all') {
    if (!VALID_LIST_FILTERS.has(status)) throw new MailError('INVALID_INPUT', { details: { field: 'status' } });
    if (status === 'waiting') {
      where += " AND t.status = 'open' AND t.lifecycle_bucket = 'waiting'";
    } else {
      where += ' AND t.status = ?';
      params.push(status);
    }
  }
  params.push(safeLimit);
  const rows = db.prepare(
    `SELECT t.*, m.subject AS message_subject, m.folder_id AS message_folder_id
     FROM mail_todo t
     LEFT JOIN mail_message m ON m.account_id = t.account_id AND m.message_id = t.message_id
     WHERE ${where}
     ORDER BY
       CASE t.status WHEN 'open' THEN 0 WHEN 'done' THEN 1 ELSE 2 END,
       CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
       CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END,
       t.due_date ASC,
       t.updated_at DESC
     LIMIT ?`,
  ).all(...params);
  return rows.map(mapTodoRow);
}

export function createTodo(db, {
  accountId,
  title,
  messageId = null,
  priority = 'normal',
  dueDate = null,
  lifecycleBucket = undefined,
  waitingOn = '',
  plannedFor = null,
  snoozedUntil = null,
  substeps = undefined,
  provenance = 'manual',
  clock = () => Date.now(),
}) {
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle || cleanTitle.length > 200) throw new MailError('INVALID_INPUT', { details: { field: 'title' } });
  if (!VALID_PRIORITIES.has(priority)) throw new MailError('INVALID_INPUT', { details: { field: 'priority' } });
  if (!VALID_PROVENANCES.has(provenance)) throw new MailError('INVALID_INPUT', { details: { field: 'provenance' } });
  const normalizedDue = normalizeOptionalDate(dueDate, 'dueDate');
  const normalizedPlanned = normalizeOptionalDate(plannedFor, 'plannedFor');
  const normalizedSnoozed = normalizeSnoozedUntil(snoozedUntil);
  const normalizedSubsteps = normalizeSubsteps(substeps);
  const cleanWaitingOn = normalizeWaitingOn(waitingOn);
  const bucket = lifecycleBucket !== undefined
    ? lifecycleBucket
    : (cleanWaitingOn ? 'waiting' : 'active');
  if (!VALID_LIFECYCLE_BUCKETS.has(bucket)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'lifecycleBucket' } });
  }
  const normalizedMsgId = messageId ? String(messageId).trim() : null;
  const nowIso = toIsoUtc(clock());
  const waitingSince = bucket === 'waiting' ? nowIso : null;
  const todoId = `todo_${randomUUID().slice(0, 12)}`;

  return withImmediateTransaction(db, () => {
    if (normalizedMsgId) {
      const msg = db.prepare(
        'SELECT message_id, spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
      ).get(accountId, normalizedMsgId);
      if (!msg) throw new MailError('NOT_FOUND');
      if (msg.spam_state !== 'clean') throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
    }
    db.prepare(
      `INSERT INTO mail_todo (
         todo_id, account_id, message_id, title, status, priority, due_date,
         lifecycle_bucket, waiting_on, waiting_since, planned_for, snoozed_until,
         substeps_json, provenance, version, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(
      todoId, accountId, normalizedMsgId, cleanTitle, priority, normalizedDue,
      bucket, cleanWaitingOn, waitingSince, normalizedPlanned, normalizedSnoozed,
      JSON.stringify(normalizedSubsteps), provenance, nowIso, nowIso,
    );

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'todo.create',
      outcome: 'ok',
    });

    const row = db.prepare(
      `SELECT t.*, m.subject AS message_subject, m.folder_id AS message_folder_id
       FROM mail_todo t
       LEFT JOIN mail_message m ON m.account_id = t.account_id AND m.message_id = t.message_id
       WHERE t.account_id = ? AND t.todo_id = ?`,
    ).get(accountId, todoId);
    return mapTodoRow(row);
  });
}

export function updateTodo(db, { accountId, todoId, expectedVersion, patch, clock = () => Date.now() }) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new MailError('INVALID_INPUT');
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM mail_todo WHERE account_id = ? AND todo_id = ?',
    ).get(accountId, todoId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');

    const title = patch.title !== undefined ? String(patch.title ?? '').trim() : existing.title;
    if (!title || title.length > 200) throw new MailError('INVALID_INPUT', { details: { field: 'title' } });
    const status = patch.status !== undefined ? patch.status : existing.status;
    if (!VALID_STATUSES.has(status)) throw new MailError('INVALID_INPUT', { details: { field: 'status' } });
    const priority = patch.priority !== undefined ? patch.priority : existing.priority;
    if (!VALID_PRIORITIES.has(priority)) throw new MailError('INVALID_INPUT', { details: { field: 'priority' } });
    const dueDate = patch.dueDate !== undefined ? normalizeOptionalDate(patch.dueDate, 'dueDate') : existing.due_date;
    const plannedFor = patch.plannedFor !== undefined ? normalizeOptionalDate(patch.plannedFor, 'plannedFor') : (existing.planned_for ?? null);
    const snoozedUntil = patch.snoozedUntil !== undefined ? normalizeSnoozedUntil(patch.snoozedUntil) : (existing.snoozed_until ?? null);
    const substepsJson = patch.substeps !== undefined
      ? JSON.stringify(normalizeSubsteps(patch.substeps))
      : (existing.substeps_json ?? '[]');
    const waitingOn = patch.waitingOn !== undefined ? normalizeWaitingOn(patch.waitingOn) : (existing.waiting_on ?? '');
    let lifecycleBucket = patch.lifecycleBucket !== undefined
      ? patch.lifecycleBucket
      : (patch.waitingOn !== undefined && waitingOn !== '' ? 'waiting' : (existing.lifecycle_bucket === 'waiting' ? 'waiting' : 'active'));
    if (!VALID_LIFECYCLE_BUCKETS.has(lifecycleBucket)) {
      throw new MailError('INVALID_INPUT', { details: { field: 'lifecycleBucket' } });
    }
    if (status === 'done' || status === 'dismissed') {
      lifecycleBucket = existing.lifecycle_bucket === 'waiting' ? 'waiting' : 'active';
    }
    const waitingSince = lifecycleBucket === 'waiting'
      ? (existing.waiting_since ?? nowIso)
      : null;

    const nextVersion = Number(existing.version) + 1;
    db.prepare(
      `UPDATE mail_todo
       SET title = ?, status = ?, priority = ?, due_date = ?,
           lifecycle_bucket = ?, waiting_on = ?, waiting_since = ?, planned_for = ?, snoozed_until = ?,
           substeps_json = ?, version = ?, updated_at = ?
       WHERE account_id = ? AND todo_id = ?`,
    ).run(
      title, status, priority, dueDate,
      lifecycleBucket, waitingOn, waitingSince, plannedFor, snoozedUntil,
      substepsJson, nextVersion, nowIso, accountId, todoId,
    );

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'todo.update',
      outcome: 'ok',
    });

    const row = db.prepare(
      `SELECT t.*, m.subject AS message_subject, m.folder_id AS message_folder_id
       FROM mail_todo t
       LEFT JOIN mail_message m ON m.account_id = t.account_id AND m.message_id = t.message_id
       WHERE t.account_id = ? AND t.todo_id = ?`,
    ).get(accountId, todoId);
    return mapTodoRow(row);
  });
}

export function deleteTodo(db, { accountId, todoId, clock = () => Date.now() }) {
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const res = db.prepare('DELETE FROM mail_todo WHERE account_id = ? AND todo_id = ?').run(accountId, todoId);
    if (Number(res.changes ?? 0) === 0) throw new MailError('NOT_FOUND');
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'todo.delete',
      outcome: 'ok',
    });
    return { deleted: true, id: todoId };
  });
}
