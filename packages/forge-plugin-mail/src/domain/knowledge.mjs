/**
 * Account-scoped knowledge card workbench service (`draft -> confirmed -> archived`)
 * with optimistic locking (`expectedVersion`) and strict clean-mail sourcing.
 */
import { randomUUID } from 'node:crypto';

import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';

const VALID_KINDS = new Set(['fact', 'decision', 'contact_note', 'process', 'summary']);
const VALID_STATUSES = new Set(['draft', 'confirmed', 'archived']);
const VALID_PROVENANCES = new Set(['manual', 'ai_assisted']);

function normalizeTags(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 16) throw new MailError('INVALID_INPUT', { details: { field: 'tags' } });
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new MailError('INVALID_INPUT', { details: { field: 'tags' } });
    const val = item.trim();
    if (!val) continue;
    if (val.length > 32) throw new MailError('INVALID_INPUT', { details: { field: 'tags' } });
    if (!seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

function mapCardRow(row) {
  let tags = [];
  try {
    const parsed = JSON.parse(String(row.tags_json ?? '[]'));
    if (Array.isArray(parsed)) tags = parsed;
  } catch {
    tags = [];
  }
  return {
    id: row.card_id,
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    tags,
    sourceMessageId: row.source_message_id ?? null,
    sourceFolderId: row.source_folder_id ?? null,
    sourceSubject: row.source_subject ?? null,
    sourceFromName: row.source_from_name ?? null,
    sourceFromAddr: row.source_from_addr ?? null,
    sourceReceivedAt: row.source_received_at ?? null,
    status: row.status,
    provenance: row.provenance,
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function recordKnowledgeRevision(db, {
  accountId,
  cardId,
  version,
  kind,
  title,
  summary,
  tagsJson,
  status,
  changeAction,
  createdAt,
}) {
  db.prepare(
    `INSERT OR REPLACE INTO mail_knowledge_revision (
       account_id, card_id, version, kind, title, summary, tags_json, status, change_action, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(accountId, cardId, version, kind, title, summary, tagsJson, status, changeAction, createdAt);
}

function mapRevisionRow(row) {
  let tags = [];
  try {
    const parsed = JSON.parse(String(row.tags_json ?? '[]'));
    if (Array.isArray(parsed)) tags = parsed;
  } catch {
    tags = [];
  }
  return {
    version: Number(row.version),
    kind: row.kind,
    title: row.title,
    summary: row.summary,
    tags,
    status: row.status,
    changeAction: row.change_action,
    createdAt: row.created_at,
  };
}

export function listKnowledgeCardRevisions(db, { accountId, cardId, limit = 30 } = {}) {
  const card = db.prepare(
    'SELECT card_id, version FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?',
  ).get(accountId, cardId);
  if (!card) throw new MailError('NOT_FOUND');
  const safeLimit = Math.min(50, Math.max(1, Math.trunc(Number(limit) || 30)));
  const revisions = db.prepare(
    `SELECT version, kind, title, summary, tags_json, status, change_action, created_at
     FROM mail_knowledge_revision
     WHERE account_id = ? AND card_id = ?
     ORDER BY version DESC
     LIMIT ?`,
  ).all(accountId, cardId, safeLimit).map(mapRevisionRow);
  return {
    cardId: card.card_id,
    currentVersion: Number(card.version),
    revisions,
  };
}

export function listKnowledgeCards(db, { accountId, status = null, limit = 100 } = {}) {
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(Number(limit) || 100)));
  const params = [accountId];
  let where = 'k.account_id = ?';
  if (status && status !== 'all') {
    if (!VALID_STATUSES.has(status)) throw new MailError('INVALID_INPUT', { details: { field: 'status' } });
    where += ' AND k.status = ?';
    params.push(status);
  }
  params.push(safeLimit);
  return db.prepare(
    `SELECT k.*, m.folder_id AS source_folder_id,
            m.subject AS source_subject, m.from_name AS source_from_name,
            m.from_addr AS source_from_addr, m.received_at AS source_received_at
     FROM mail_knowledge_card k
     LEFT JOIN mail_message m
       ON m.account_id = k.account_id AND m.message_id = k.source_message_id
     WHERE ${where}
     ORDER BY CASE k.status WHEN 'confirmed' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, k.updated_at DESC, k.card_id DESC
     LIMIT ?`,
  ).all(...params).map(mapCardRow);
}

export function getKnowledgeCard(db, { accountId, cardId }) {
  const row = db.prepare(
    `SELECT k.*, m.folder_id AS source_folder_id,
            m.subject AS source_subject, m.from_name AS source_from_name,
            m.from_addr AS source_from_addr, m.received_at AS source_received_at
     FROM mail_knowledge_card k
     LEFT JOIN mail_message m
       ON m.account_id = k.account_id AND m.message_id = k.source_message_id
     WHERE k.account_id = ? AND k.card_id = ?`,
  ).get(accountId, cardId);
  if (!row) throw new MailError('NOT_FOUND');
  return mapCardRow(row);
}

export function createKnowledgeCard(db, {
  accountId,
  kind = 'summary',
  title,
  summary,
  tags = [],
  sourceMessageId = null,
  provenance = 'manual',
  clock = () => Date.now(),
}) {
  if (!VALID_KINDS.has(kind)) throw new MailError('INVALID_INPUT', { details: { field: 'kind' } });
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle || cleanTitle.length > 160) throw new MailError('INVALID_INPUT', { details: { field: 'title' } });
  const cleanSummary = typeof summary === 'string' ? summary.trim() : '';
  if (!cleanSummary || cleanSummary.length > 4000) throw new MailError('INVALID_INPUT', { details: { field: 'summary' } });
  if (!VALID_PROVENANCES.has(provenance)) throw new MailError('INVALID_INPUT', { details: { field: 'provenance' } });
  const cleanTags = normalizeTags(tags);
  const srcId = sourceMessageId ? String(sourceMessageId).trim() : null;
  const nowIso = toIsoUtc(clock());
  const cardId = `kc_${randomUUID().slice(0, 12)}`;

  return withImmediateTransaction(db, () => {
    if (srcId) {
      const msg = db.prepare(
        'SELECT message_id, spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
      ).get(accountId, srcId);
      if (!msg) throw new MailError('NOT_FOUND');
      if (msg.spam_state !== 'clean') throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
    }
    const cleanTagsJson = JSON.stringify(cleanTags);
    db.prepare(
      `INSERT INTO mail_knowledge_card (
         card_id, account_id, kind, title, summary, tags_json, source_message_id,
         status, provenance, version, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, 1, ?, ?)`,
    ).run(cardId, accountId, kind, cleanTitle, cleanSummary, cleanTagsJson, srcId, provenance, nowIso, nowIso);
    recordKnowledgeRevision(db, {
      accountId,
      cardId,
      version: 1,
      kind,
      title: cleanTitle,
      summary: cleanSummary,
      tagsJson: cleanTagsJson,
      status: 'draft',
      changeAction: 'create',
      createdAt: nowIso,
    });

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'knowledge.create',
      outcome: 'ok',
    });
    return mapCardRow(db.prepare('SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?').get(accountId, cardId));
  });
}

export function updateKnowledgeCard(db, { accountId, cardId, expectedVersion, patch, clock = () => Date.now() }) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new MailError('INVALID_INPUT');
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?',
    ).get(accountId, cardId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (existing.status === 'archived') throw new MailError('STALE_REVISION');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');

    const kind = patch.kind !== undefined ? patch.kind : existing.kind;
    if (!VALID_KINDS.has(kind)) throw new MailError('INVALID_INPUT', { details: { field: 'kind' } });
    const title = patch.title !== undefined ? String(patch.title ?? '').trim() : existing.title;
    if (!title || title.length > 160) throw new MailError('INVALID_INPUT', { details: { field: 'title' } });
    const summary = patch.summary !== undefined ? String(patch.summary ?? '').trim() : existing.summary;
    if (!summary || summary.length > 4000) throw new MailError('INVALID_INPUT', { details: { field: 'summary' } });
    const tagsJson = patch.tags !== undefined ? JSON.stringify(normalizeTags(patch.tags)) : existing.tags_json;

    const nextStatus = existing.status === 'confirmed' ? 'draft' : existing.status;
    const nextVersion = Number(existing.version) + 1;
    db.prepare(
      `UPDATE mail_knowledge_card
       SET kind = ?, title = ?, summary = ?, tags_json = ?, status = ?, version = ?, updated_at = ?
       WHERE account_id = ? AND card_id = ?`,
    ).run(kind, title, summary, tagsJson, nextStatus, nextVersion, nowIso, accountId, cardId);
    recordKnowledgeRevision(db, {
      accountId,
      cardId,
      version: nextVersion,
      kind,
      title,
      summary,
      tagsJson,
      status: nextStatus,
      changeAction: 'update',
      createdAt: nowIso,
    });

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: existing.status === 'confirmed' ? 'knowledge.update_demote_draft' : 'knowledge.update',
      outcome: 'ok',
    });
    return mapCardRow(db.prepare('SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?').get(accountId, cardId));
  });
}

export function transitionKnowledgeCardStatus(db, {
  accountId,
  cardId,
  expectedVersion,
  targetStatus,
  clock = () => Date.now(),
}) {
  if (!VALID_STATUSES.has(targetStatus) || targetStatus === 'draft') {
    throw new MailError('INVALID_INPUT', { details: { field: 'status' } });
  }
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?',
    ).get(accountId, cardId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');
    if (targetStatus === 'confirmed' && existing.status === 'archived') {
      throw new MailError('STALE_REVISION', { details: { reason: 'archived_cannot_confirm' } });
    }
    const nextVersion = Number(existing.version) + 1;
    db.prepare(
      `UPDATE mail_knowledge_card
       SET status = ?, version = ?, updated_at = ?
       WHERE account_id = ? AND card_id = ?`,
    ).run(targetStatus, nextVersion, nowIso, accountId, cardId);
    recordKnowledgeRevision(db, {
      accountId,
      cardId,
      version: nextVersion,
      kind: existing.kind,
      title: existing.title,
      summary: existing.summary,
      tagsJson: existing.tags_json,
      status: targetStatus,
      changeAction: targetStatus === 'confirmed' ? 'confirm' : 'archive',
      createdAt: nowIso,
    });

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: `knowledge.${targetStatus}`,
      outcome: 'ok',
    });
    return mapCardRow(db.prepare('SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?').get(accountId, cardId));
  });
}

export function restoreKnowledgeCard(db, {
  accountId,
  cardId,
  expectedVersion,
  targetStatus = 'draft',
  clock = () => Date.now(),
}) {
  if (targetStatus !== 'draft' && targetStatus !== 'confirmed') {
    throw new MailError('INVALID_INPUT', { details: { field: 'targetStatus' } });
  }
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?',
    ).get(accountId, cardId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');
    if (existing.status !== 'archived') {
      throw new MailError('STALE_REVISION', { details: { reason: 'not_archived' } });
    }
    const nextVersion = expectedVersion + 1;
    db.prepare(
      `UPDATE mail_knowledge_card
       SET status = ?, version = ?, updated_at = ?
       WHERE account_id = ? AND card_id = ? AND version = ?`,
    ).run(targetStatus, nextVersion, nowIso, accountId, cardId, expectedVersion);
    recordKnowledgeRevision(db, {
      accountId,
      cardId,
      version: nextVersion,
      kind: existing.kind,
      title: existing.title,
      summary: existing.summary,
      tagsJson: existing.tags_json,
      status: targetStatus,
      changeAction: 'restore',
      createdAt: nowIso,
    });

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'knowledge.restore',
      outcome: targetStatus,
    });
    return mapCardRow(db.prepare('SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?').get(accountId, cardId));
  });
}

export function demoteKnowledgeCard(db, {
  accountId,
  cardId,
  expectedVersion,
  clock = () => Date.now(),
}) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?',
    ).get(accountId, cardId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');
    if (existing.status !== 'confirmed') {
      throw new MailError('STALE_REVISION', { details: { reason: 'not_confirmed' } });
    }
    const nextVersion = expectedVersion + 1;
    db.prepare(
      `UPDATE mail_knowledge_card
       SET status = 'draft', version = ?, updated_at = ?
       WHERE account_id = ? AND card_id = ? AND version = ?`,
    ).run(nextVersion, nowIso, accountId, cardId, expectedVersion);
    recordKnowledgeRevision(db, {
      accountId,
      cardId,
      version: nextVersion,
      kind: existing.kind,
      title: existing.title,
      summary: existing.summary,
      tagsJson: existing.tags_json,
      status: 'draft',
      changeAction: 'update',
      createdAt: nowIso,
    });
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'knowledge.demote_draft',
      outcome: 'ok',
    });
    return mapCardRow(db.prepare('SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?').get(accountId, cardId));
  });
}

export function restoreKnowledgeRevision(db, {
  accountId,
  cardId,
  targetVersion,
  expectedVersion,
  clock = () => Date.now(),
}) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  if (!Number.isSafeInteger(targetVersion) || targetVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'targetVersion' } });
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?',
    ).get(accountId, cardId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');
    const rev = db.prepare(
      'SELECT * FROM mail_knowledge_revision WHERE account_id = ? AND card_id = ? AND version = ?',
    ).get(accountId, cardId, targetVersion);
    if (!rev) throw new MailError('NOT_FOUND');
    const nextVersion = expectedVersion + 1;
    db.prepare(
      `UPDATE mail_knowledge_card
       SET kind = ?, title = ?, summary = ?, tags_json = ?, status = 'draft', version = ?, updated_at = ?
       WHERE account_id = ? AND card_id = ? AND version = ?`,
    ).run(rev.kind, rev.title, rev.summary, rev.tags_json, nextVersion, nowIso, accountId, cardId, expectedVersion);
    recordKnowledgeRevision(db, {
      accountId,
      cardId,
      version: nextVersion,
      kind: rev.kind,
      title: rev.title,
      summary: rev.summary,
      tagsJson: rev.tags_json,
      status: 'draft',
      changeAction: 'restore',
      createdAt: nowIso,
    });
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'knowledge.restore_revision',
      outcome: 'ok',
    });
    return mapCardRow(db.prepare('SELECT * FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?').get(accountId, cardId));
  });
}

export function deleteKnowledgeCard(db, {
  accountId,
  cardId,
  expectedVersion,
  clock = () => Date.now(),
}) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT card_id, version FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?',
    ).get(accountId, cardId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');

    db.prepare('DELETE FROM mail_knowledge_revision WHERE account_id = ? AND card_id = ?').run(accountId, cardId);
    db.prepare('DELETE FROM mail_knowledge_card WHERE account_id = ? AND card_id = ?').run(accountId, cardId);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'knowledge.delete',
      outcome: 'ok',
    });
    return { deleted: true, id: cardId };
  });
}

export function createCardFromMessage(db, { accountId, messageId, kind = 'summary', clock = () => Date.now() }) {
  const row = db.prepare(
    'SELECT message_id, spam_state, subject, snippet, body_text FROM mail_message WHERE account_id = ? AND message_id = ?',
  ).get(accountId, messageId);
  if (!row) throw new MailError('NOT_FOUND');
  if (row.spam_state !== 'clean') throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
  const title = (row.subject || '来自邮件的摘要').slice(0, 160);
  const summary = (row.snippet || String(row.body_text ?? '').slice(0, 400) || row.subject || '待补充摘要').trim();
  return createKnowledgeCard(db, {
    accountId,
    kind,
    title,
    summary,
    tags: ['邮件提炼'],
    sourceMessageId: row.message_id,
    provenance: 'manual',
    clock,
  });
}
