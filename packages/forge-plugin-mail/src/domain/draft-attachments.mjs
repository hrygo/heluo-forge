/**
 * Account-scoped draft attachment staging (`mail_draft_attachment`) with
 * SHA-256 digest binding, CAS revision bump, and confirmation invalidation.
 */
import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';

import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';
import { computeDraftDigest } from './digest.mjs';

export const MAX_DRAFT_ATTACHMENTS = 20;
export const MAX_SINGLE_ATTACHMENT_BYTES = 26 * 1024 * 1024;
export const MAX_TOTAL_DRAFT_ATTACHMENT_BYTES = 26 * 1024 * 1024;

// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_CHAR_RE = /[\\/\u0000-\u001f\u007f<>:"|?*]/gu;

function safeParseJson(raw, fallback) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function sanitizeAttachmentFileName(rawName) {
  const raw = String(rawName ?? '').replace(UNSAFE_NAME_CHAR_RE, '_').trim();
  const base = basename(raw).replace(/^\.+/u, '').trim().slice(0, 200);
  if (!base || base === '.' || base === '..') {
    throw new MailError('INVALID_INPUT', { details: { field: 'fileName' } });
  }
  return base;
}

export function sanitizeAttachmentMimeType(rawMime) {
  const cleaned = String(rawMime ?? '').split(';', 1)[0].trim().toLowerCase();
  if (/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(cleaned) && cleaned.length <= 128) {
    return cleaned;
  }
  return 'application/octet-stream';
}

function getLockingJobId(db, accountId, draftId) {
  const row = db.prepare(
    `SELECT job_id AS jobId FROM mail_send_job
     WHERE account_id = ? AND draft_id = ?
       AND state IN ('pending_undo', 'ready', 'sending', 'sent', 'failed_known', 'sent_unknown')
     LIMIT 1`,
  ).get(accountId, draftId);
  return row?.jobId ?? null;
}

function formatAttachmentMeta(row) {
  return {
    attachmentId: row.attachment_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size ?? 0),
    sha256: row.sha256,
    sourceKind: row.source_kind,
    ...(row.source_message_id ? { sourceMessageId: row.source_message_id } : {}),
    ...(row.source_attachment_id ? { sourceAttachmentId: row.source_attachment_id } : {}),
    createdAt: row.created_at,
  };
}

export function listDraftAttachments(db, { accountId, draftId, includeBlob = false }) {
  const sql = includeBlob
    ? `SELECT attachment_id, file_name, mime_type, byte_size, sha256, source_kind,
              source_message_id, source_attachment_id, content_blob, created_at
       FROM mail_draft_attachment
       WHERE account_id = ? AND draft_id = ?
       ORDER BY created_at ASC, attachment_id ASC`
    : `SELECT attachment_id, file_name, mime_type, byte_size, sha256, source_kind,
              source_message_id, source_attachment_id, created_at
       FROM mail_draft_attachment
       WHERE account_id = ? AND draft_id = ?
       ORDER BY created_at ASC, attachment_id ASC`;
  const rows = db.prepare(sql).all(accountId, draftId);
  return rows.map((row) => ({
    ...formatAttachmentMeta(row),
    ...(includeBlob ? { buffer: Buffer.from(row.content_blob) } : {}),
  }));
}

export function getDraftAttachmentBlob(db, { accountId, draftId, attachmentId }) {
  const row = db.prepare(
    `SELECT attachment_id, file_name, mime_type, byte_size, sha256, content_blob
     FROM mail_draft_attachment
     WHERE account_id = ? AND draft_id = ? AND attachment_id = ?`,
  ).get(accountId, draftId, attachmentId);
  if (!row) throw new MailError('NOT_FOUND');
  return {
    attachmentId: row.attachment_id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size ?? 0),
    sha256: row.sha256,
    buffer: Buffer.from(row.content_blob),
  };
}

function bumpDraftRevisionAfterAttachmentChange(db, {
  accountId,
  employeeScope,
  row,
  expectedRevision,
  nowIso,
  auditAction,
}) {
  const to = safeParseJson(row.to_json, []);
  const cc = safeParseJson(row.cc_json, []);
  const bcc = safeParseJson(row.bcc_json, []);
  const thread = safeParseJson(row.thread_json, { inReplyTo: null, references: [] });
  const attachments = listDraftAttachments(db, { accountId, draftId: row.draft_id, includeBlob: false });
  const nextRevision = expectedRevision + 1;
  const html = typeof row.html_body === 'string' ? row.html_body : '';
  const draftDigest = computeDraftDigest({
    employeeScope,
    accountId,
    from: row.from_addr,
    to,
    cc,
    bcc,
    subject: row.subject,
    text: row.text_body,
    html,
    kind: row.kind,
    sourceMessageId: row.source_message_id ?? null,
    thread,
    attachments,
  });

  const snapshot = {
    draftId: row.draft_id,
    kind: row.kind,
    sourceMessageId: row.source_message_id ?? null,
    from: row.from_addr,
    to,
    cc,
    bcc,
    subject: row.subject,
    text: row.text_body,
    ...(html ? { html } : {}),
    thread,
    attachments: attachments.map(({ attachmentId, fileName, mimeType, byteSize, sha256, sourceKind }) => ({
      attachmentId,
      fileName,
      mimeType,
      byteSize,
      sha256,
      sourceKind,
    })),
  };

  const upd = db.prepare(
    `UPDATE mail_draft
     SET revision = ?, draft_digest = ?, updated_at = ?
     WHERE account_id = ? AND draft_id = ? AND revision = ? AND state = 'active'`,
  ).run(nextRevision, draftDigest, nowIso, accountId, row.draft_id, expectedRevision);
  if (Number(upd.changes ?? 0) !== 1) throw new MailError('STALE_REVISION');

  db.prepare(
    `INSERT INTO mail_draft_revision (account_id, draft_id, revision, digest, snapshot_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(accountId, row.draft_id, nextRevision, draftDigest, JSON.stringify(snapshot), nowIso);

  db.prepare(
    `UPDATE mail_send_confirmation SET state = 'cancelled'
     WHERE account_id = ? AND draft_id = ? AND state = 'valid'`,
  ).run(accountId, row.draft_id);

  // Zero-filename closed-set audit event.
  appendAuditEvent(db, {
    at: nowIso,
    accountId,
    actorEvent: 'user',
    action: auditAction,
    outcome: 'ok',
    draftId: row.draft_id,
    digest: draftDigest.slice(0, 23),
    count: attachments.length,
  });

  return { revision: nextRevision, draftDigest, attachments };
}

export function addDraftAttachment(db, {
  accountId,
  employeeScope,
  draftId,
  expectedRevision,
  fileName,
  mimeType,
  buffer,
  sourceKind = 'upload',
  sourceMessageId = null,
  sourceAttachmentId = null,
  nowIso = toIsoUtc(),
}) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedRevision' } });
  }
  const safeName = sanitizeAttachmentFileName(fileName);
  const safeMime = sanitizeAttachmentMimeType(mimeType);
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'file' } });
  }
  const payload = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (payload.byteLength === 0 || payload.byteLength > MAX_SINGLE_ATTACHMENT_BYTES) {
    throw new MailError('INVALID_INPUT', { details: { field: 'file', reason: 'size-limit' } });
  }
  if (sourceKind !== 'upload' && sourceKind !== 'forward_source') {
    throw new MailError('INVALID_INPUT', { details: { field: 'sourceKind' } });
  }

  return withImmediateTransaction(db, () => {
    const row = db.prepare('SELECT * FROM mail_draft WHERE account_id = ? AND draft_id = ?').get(accountId, draftId);
    if (!row) throw new MailError('NOT_FOUND');
    if (getLockingJobId(db, accountId, draftId) !== null) {
      throw new MailError('STALE_REVISION', { details: { reason: 'draft-locked' } });
    }
    if (row.state !== 'active' || Number(row.revision) !== expectedRevision) {
      throw new MailError('STALE_REVISION');
    }

    const stats = db.prepare(
      'SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS total FROM mail_draft_attachment WHERE account_id = ? AND draft_id = ?',
    ).get(accountId, draftId);
    if (Number(stats?.cnt ?? 0) >= MAX_DRAFT_ATTACHMENTS) {
      throw new MailError('INVALID_INPUT', { details: { field: 'attachments', reason: 'count-limit' } });
    }
    if (Number(stats?.total ?? 0) + payload.byteLength > MAX_TOTAL_DRAFT_ATTACHMENT_BYTES) {
      throw new MailError('INVALID_INPUT', { details: { field: 'attachments', reason: 'total-size-limit' } });
    }

    const attachmentId = `dat_${randomUUID()}`;
    const sha256 = `sha256:${createHash('sha256').update(payload).digest('hex')}`;
    db.prepare(
      `INSERT INTO mail_draft_attachment (
         attachment_id, account_id, draft_id, file_name, mime_type, byte_size, sha256,
         source_kind, source_message_id, source_attachment_id, content_blob, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      attachmentId,
      accountId,
      draftId,
      safeName,
      safeMime,
      payload.byteLength,
      sha256,
      sourceKind,
      sourceMessageId ? String(sourceMessageId) : null,
      sourceAttachmentId ? String(sourceAttachmentId) : null,
      payload,
      nowIso,
    );

    const updated = bumpDraftRevisionAfterAttachmentChange(db, {
      accountId,
      employeeScope,
      row,
      expectedRevision,
      nowIso,
      auditAction: 'draft.attachment_add',
    });
    const attachment = updated.attachments.find((item) => item.attachmentId === attachmentId);
    return { attachment, ...updated };
  });
}

export function removeDraftAttachment(db, {
  accountId,
  employeeScope,
  draftId,
  attachmentId,
  expectedRevision,
  nowIso = toIsoUtc(),
}) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedRevision' } });
  }
  return withImmediateTransaction(db, () => {
    const row = db.prepare('SELECT * FROM mail_draft WHERE account_id = ? AND draft_id = ?').get(accountId, draftId);
    if (!row) throw new MailError('NOT_FOUND');
    if (getLockingJobId(db, accountId, draftId) !== null) {
      throw new MailError('STALE_REVISION', { details: { reason: 'draft-locked' } });
    }
    if (row.state !== 'active' || Number(row.revision) !== expectedRevision) {
      throw new MailError('STALE_REVISION');
    }

    const del = db.prepare(
      'DELETE FROM mail_draft_attachment WHERE account_id = ? AND draft_id = ? AND attachment_id = ?',
    ).run(accountId, draftId, attachmentId);
    if (Number(del.changes ?? 0) !== 1) throw new MailError('NOT_FOUND');

    return bumpDraftRevisionAfterAttachmentChange(db, {
      accountId,
      employeeScope,
      row,
      expectedRevision,
      nowIso,
      auditAction: 'draft.attachment_remove',
    });
  });
}

export function deleteAllDraftAttachments(db, { accountId, draftId }) {
  db.prepare('DELETE FROM mail_draft_attachment WHERE account_id = ? AND draft_id = ?').run(accountId, draftId);
}
