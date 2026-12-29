/**
 * Outbound dispatch commitment & per-recipient receipt tracking domain service.
 *
 * Keeps sent requests visible independently of briefing cursor windows, matches
 * direct replies / cross-thread References / delegate-CC candidates deterministically,
 * never auto-confirms delegate replies, and blocks overall completion until every
 * recipient receipt is confirmed or waived.
 */
import { randomUUID } from 'node:crypto';

import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';
import { isValidCalendarDate } from './daily-view-model.mjs';

const VALID_COMMITMENT_STATUSES = new Set(['active', 'waiting', 'completed', 'cancelled']);
const VALID_RECEIPT_STATUSES = new Set(['pending', 'pending_confirmation', 'confirmed', 'waived']);
const CST_OFFSET_MS = 8 * 3_600_000;

export function cstTodayDate(ms = Date.now()) {
  const shifted = new Date(ms + CST_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function dayEpochFromDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/**
 * Pure reminder tier using Asia/Shanghai (UTC+8) calendar date difference.
 */
export function computeReminderTier(deadlineDate, nowMs = Date.now()) {
  if (!deadlineDate || !isValidCalendarDate(deadlineDate)) return 'none';
  const today = cstTodayDate(nowMs);
  const diff = dayEpochFromDate(deadlineDate) - dayEpochFromDate(today);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'due_today';
  if (diff === 1) return 'd1';
  if (diff <= 3) return 'd3';
  if (diff <= 7) return 'd7';
  return 'scheduled';
}

function extractAddressEntry(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const match = /^(.*?)\s*<([^<>]+)>$/u.exec(trimmed);
    if (match) {
      const email = match[2].trim().toLowerCase();
      const name = match[1].trim().replace(/^["']|["']$/gu, '').trim();
      return email.includes('@') ? { email, name } : null;
    }
    const email = trimmed.toLowerCase();
    return email.includes('@') ? { email, name: '' } : null;
  }
  if (typeof raw === 'object') {
    const email = String(raw.email ?? raw.address ?? '').trim().toLowerCase();
    if (!email.includes('@')) return null;
    const name = String(raw.name ?? raw.displayName ?? '').trim();
    return { email, name };
  }
  return null;
}

function safeParseArray(raw) {
  try {
    const parsed = JSON.parse(String(raw ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeParseObject(raw) {
  try {
    const parsed = JSON.parse(String(raw ?? '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function extractEmailsFromJson(raw) {
  const out = new Set();
  for (const item of safeParseArray(raw)) {
    const parsed = extractAddressEntry(item);
    if (parsed) out.add(parsed.email);
  }
  return out;
}

function normalizeDeadlineDate(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') throw new MailError('INVALID_INPUT', { details: { field: 'deadlineDate' } });
  const trimmed = raw.trim();
  if (!isValidCalendarDate(trimmed)) throw new MailError('INVALID_INPUT', { details: { field: 'deadlineDate' } });
  return trimmed;
}

function normalizeNextFollowUpAt(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string' || Number.isNaN(Date.parse(raw))) {
    throw new MailError('INVALID_INPUT', { details: { field: 'nextFollowUpAt' } });
  }
  return new Date(Date.parse(raw)).toISOString();
}

function normalizeRecipients(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) throw new MailError('INVALID_INPUT', { details: { field: 'recipients' } });
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const parsed = extractAddressEntry(item);
    if (!parsed) throw new MailError('INVALID_INPUT', { details: { field: 'recipients' } });
    if (!seen.has(parsed.email)) {
      seen.add(parsed.email);
      out.push(parsed);
    }
  }
  return out;
}

function hydrateCommitment(db, row, nowMs) {
  const receipts = db.prepare(
    `SELECT r.*, m.subject AS receipt_subject, m.received_at AS receipt_received_at
     FROM mail_commitment_receipt r
     LEFT JOIN mail_message m ON m.account_id = r.account_id AND m.message_id = r.receipt_message_id
     WHERE r.account_id = ? AND r.commitment_id = ?
     ORDER BY r.recipient_email ASC`,
  ).all(row.account_id, row.commitment_id).map((r) => ({
    id: r.receipt_id,
    commitmentId: r.commitment_id,
    recipientEmail: r.recipient_email,
    recipientName: r.recipient_name ?? '',
    status: r.status,
    receiptMessageId: r.receipt_message_id ?? null,
    receiptSubject: r.receipt_subject ?? null,
    receiptReceivedAt: r.receipt_received_at ?? null,
    matchedBy: r.matched_by,
    note: r.note ?? '',
    updatedAt: r.updated_at,
  }));

  const counts = {
    total: receipts.length,
    confirmed: receipts.filter((r) => r.status === 'confirmed').length,
    pendingConfirmation: receipts.filter((r) => r.status === 'pending_confirmation').length,
    pending: receipts.filter((r) => r.status === 'pending').length,
    waived: receipts.filter((r) => r.status === 'waived').length,
  };
  const canComplete = counts.pending === 0 && counts.pendingConfirmation === 0;

  return {
    id: row.commitment_id,
    sourceMessageId: row.source_message_id ?? null,
    sourceSubject: row.source_subject ?? null,
    sourceFolderId: row.source_folder_id ?? null,
    title: row.title,
    status: row.status,
    deadlineDate: row.deadline_date ?? null,
    nextFollowUpAt: row.next_follow_up_at ?? null,
    notes: row.notes ?? '',
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    reminderTier: row.status === 'completed' || row.status === 'cancelled'
      ? 'none'
      : computeReminderTier(row.deadline_date, nowMs),
    receipts,
    counts,
    canComplete,
  };
}

/**
 * Reconcile inbound clean messages against pending receipts of one commitment.
 * - Direct reply (same thread_id or References match, from === recipient) -> confirmed.
 * - Delegate CC (same thread_id, from !== recipient, recipient in CC) -> pending_confirmation (NEVER auto-confirms).
 * - Cross-thread References match with recipient in CC/To -> pending_confirmation.
 * - Already confirmed / waived receipts are never downgraded.
 */
export function reconcileCommitmentReceipts(db, { accountId, commitmentId, clock = () => Date.now() }) {
  const nowMs = clock();
  const nowIso = toIsoUtc(nowMs);
  return withImmediateTransaction(db, () => {
    const row = db.prepare(
      `SELECT c.*, m.thread_id AS source_thread_id, m.server_mid AS source_server_mid,
              m.raw_headers_whitelist_json AS source_headers_json, m.received_at AS source_received_at
       FROM mail_commitment c
       LEFT JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.source_message_id
       WHERE c.account_id = ? AND c.commitment_id = ?`,
    ).get(accountId, commitmentId);
    if (!row) throw new MailError('NOT_FOUND');

    const receipts = db.prepare(
      'SELECT * FROM mail_commitment_receipt WHERE account_id = ? AND commitment_id = ?',
    ).all(accountId, commitmentId);

    if (!row.source_message_id || receipts.length === 0) {
      const full = db.prepare(
        `SELECT c.*, m.subject AS source_subject, m.folder_id AS source_folder_id
         FROM mail_commitment c
         LEFT JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.source_message_id
         WHERE c.account_id = ? AND c.commitment_id = ?`,
      ).get(accountId, commitmentId);
      return { commitment: hydrateCommitment(db, full, nowMs), updated: 0 };
    }

    const sourceHeaders = safeParseObject(row.source_headers_json);
    const refTokens = new Set();
    if (typeof sourceHeaders['message-id'] === 'string' && sourceHeaders['message-id'].trim()) {
      refTokens.add(sourceHeaders['message-id'].trim().toLowerCase());
    }
    if (typeof row.source_server_mid === 'string' && row.source_server_mid.trim()) {
      refTokens.add(row.source_server_mid.trim().toLowerCase());
    }

    const candidates = db.prepare(
      `SELECT message_id, thread_id, from_addr, to_json, cc_json, raw_headers_whitelist_json, received_at
       FROM mail_message
       WHERE account_id = ?
         AND direction = 'inbound'
         AND spam_state = 'clean'
         AND message_id != ?
         AND (? IS NULL OR received_at >= ?)
       ORDER BY received_at ASC, message_id ASC`,
    ).all(accountId, row.source_message_id, row.source_received_at ?? null, row.source_received_at ?? null);

    let updated = 0;
    const updateStmt = db.prepare(
      `UPDATE mail_commitment_receipt
       SET status = ?, receipt_message_id = ?, matched_by = ?, updated_at = ?
       WHERE account_id = ? AND receipt_id = ?`,
    );

    for (const receipt of receipts) {
      if (receipt.status === 'confirmed' || receipt.status === 'waived') continue;
      const targetEmail = String(receipt.recipient_email).toLowerCase();
      let best = null;

      for (const msg of candidates) {
        const fromEmail = String(msg.from_addr ?? '').trim().toLowerCase();
        const sameThread = Boolean(row.source_thread_id && msg.thread_id && msg.thread_id === row.source_thread_id);
        const msgHeaders = safeParseObject(msg.raw_headers_whitelist_json);
        const refsList = Array.isArray(msgHeaders.references) ? msgHeaders.references : [];
        const inReplyTo = typeof msgHeaders['in-reply-to'] === 'string' ? msgHeaders['in-reply-to'].trim().toLowerCase() : '';
        const hasRefMatch = refTokens.size > 0 && (
          (inReplyTo && refTokens.has(inReplyTo))
          || refsList.some((token) => refTokens.has(String(token ?? '').trim().toLowerCase()))
        );
        if (!sameThread && !hasRefMatch) continue;

        const ccEmails = extractEmailsFromJson(msg.cc_json);
        const toEmails = extractEmailsFromJson(msg.to_json);

        if (sameThread && fromEmail === targetEmail) {
          best = { status: 'confirmed', messageId: msg.message_id, matchedBy: 'direct_reply' };
          break;
        }
        if (!sameThread && hasRefMatch && fromEmail === targetEmail) {
          best = { status: 'confirmed', messageId: msg.message_id, matchedBy: 'references_thread' };
          break;
        }
        if (sameThread && ccEmails.has(targetEmail) && !best) {
          best = { status: 'pending_confirmation', messageId: msg.message_id, matchedBy: 'delegate_cc' };
        } else if (!sameThread && hasRefMatch && (ccEmails.has(targetEmail) || toEmails.has(targetEmail)) && !best) {
          best = { status: 'pending_confirmation', messageId: msg.message_id, matchedBy: 'references_thread' };
        }
      }

      if (best && (receipt.status !== best.status || receipt.receipt_message_id !== best.messageId || receipt.matched_by !== best.matchedBy)) {
        updateStmt.run(best.status, best.messageId, best.matchedBy, nowIso, accountId, receipt.receipt_id);
        updated += 1;
      }
    }

    const full = db.prepare(
      `SELECT c.*, m.subject AS source_subject, m.folder_id AS source_folder_id
       FROM mail_commitment c
       LEFT JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.source_message_id
       WHERE c.account_id = ? AND c.commitment_id = ?`,
    ).get(accountId, commitmentId);
    return { commitment: hydrateCommitment(db, full, nowMs), updated };
  });
}

export function createCommitment(db, {
  accountId,
  sourceMessageId = null,
  title,
  recipients = undefined,
  deadlineDate = null,
  nextFollowUpAt = null,
  notes = '',
  clock = () => Date.now(),
}) {
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle || cleanTitle.length > 200) throw new MailError('INVALID_INPUT', { details: { field: 'title' } });
  const normalizedDeadline = normalizeDeadlineDate(deadlineDate);
  const normalizedFollowUp = normalizeNextFollowUpAt(nextFollowUpAt);
  const cleanNotes = typeof notes === 'string' ? notes.trim().slice(0, 1000) : '';
  const srcId = sourceMessageId ? String(sourceMessageId).trim() : null;
  const nowMs = clock();
  const nowIso = toIsoUtc(nowMs);
  const commitmentId = `cm_${randomUUID().slice(0, 12)}`;

  return withImmediateTransaction(db, () => {
    let sourceMsg = null;
    if (srcId) {
      sourceMsg = db.prepare(
        'SELECT message_id, spam_state, to_json FROM mail_message WHERE account_id = ? AND message_id = ?',
      ).get(accountId, srcId);
      if (!sourceMsg) throw new MailError('NOT_FOUND');
      if (sourceMsg.spam_state !== 'clean') throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
    }

    let resolvedRecipients = normalizeRecipients(recipients);
    if (resolvedRecipients === null) {
      const binding = db.prepare('SELECT mailbox_email FROM account_binding WHERE account_id = ?').get(accountId);
      const selfEmail = String(binding?.mailbox_email ?? '').toLowerCase();
      resolvedRecipients = [];
      const seen = new Set();
      if (sourceMsg) {
        for (const item of safeParseArray(sourceMsg.to_json)) {
          const parsed = extractAddressEntry(item);
          if (parsed && parsed.email !== selfEmail && !seen.has(parsed.email)) {
            seen.add(parsed.email);
            resolvedRecipients.push(parsed);
          }
        }
      }
    }

    const initialStatus = resolvedRecipients.length > 0 ? 'waiting' : 'active';
    db.prepare(
      `INSERT INTO mail_commitment (
         commitment_id, account_id, source_message_id, title, status,
         deadline_date, next_follow_up_at, notes, version, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(commitmentId, accountId, srcId, cleanTitle, initialStatus, normalizedDeadline, normalizedFollowUp, cleanNotes, nowIso, nowIso);

    const insertReceipt = db.prepare(
      `INSERT INTO mail_commitment_receipt (
         receipt_id, account_id, commitment_id, recipient_email, recipient_name,
         status, receipt_message_id, matched_by, note, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, 'manual', '', ?)`,
    );
    for (const recipient of resolvedRecipients) {
      insertReceipt.run(`rc_${randomUUID().slice(0, 12)}`, accountId, commitmentId, recipient.email, recipient.name, nowIso);
    }

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'commitment.create',
      outcome: 'ok',
    });

    const reconciled = reconcileCommitmentReceipts(db, { accountId, commitmentId, clock });
    return reconciled.commitment;
  });
}

export function updateCommitmentReceipt(db, {
  accountId,
  commitmentId,
  receiptId,
  status,
  note = undefined,
  clock = () => Date.now(),
}) {
  if (!VALID_RECEIPT_STATUSES.has(status)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'status' } });
  }
  const nowMs = clock();
  const nowIso = toIsoUtc(nowMs);
  return withImmediateTransaction(db, () => {
    const parent = db.prepare(
      'SELECT status, version FROM mail_commitment WHERE account_id = ? AND commitment_id = ?',
    ).get(accountId, commitmentId);
    if (!parent) throw new MailError('NOT_FOUND');
    if (parent.status !== 'active' && parent.status !== 'waiting') {
      throw new MailError('STALE_REVISION');
    }
    const existing = db.prepare(
      'SELECT * FROM mail_commitment_receipt WHERE account_id = ? AND commitment_id = ? AND receipt_id = ?',
    ).get(accountId, commitmentId, receiptId);
    if (!existing) throw new MailError('NOT_FOUND');

    const nextNote = note !== undefined ? String(note ?? '').trim().slice(0, 400) : existing.note;
    db.prepare(
      `UPDATE mail_commitment_receipt
       SET status = ?, note = ?, matched_by = CASE WHEN ? = 'manual' THEN 'manual' ELSE matched_by END, updated_at = ?
       WHERE account_id = ? AND commitment_id = ? AND receipt_id = ?`,
    ).run(status, nextNote, status === 'pending' ? 'manual' : existing.matched_by, nowIso, accountId, commitmentId, receiptId);
    db.prepare(
      'UPDATE mail_commitment SET version = ?, updated_at = ? WHERE account_id = ? AND commitment_id = ?',
    ).run(Number(parent.version) + 1, nowIso, accountId, commitmentId);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'commitment.receipt.update',
      outcome: 'ok',
    });

    const full = db.prepare(
      `SELECT c.*, m.subject AS source_subject, m.folder_id AS source_folder_id
       FROM mail_commitment c
       LEFT JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.source_message_id
       WHERE c.account_id = ? AND c.commitment_id = ?`,
    ).get(accountId, commitmentId);
    return hydrateCommitment(db, full, nowMs);
  });
}

export function updateCommitment(db, {
  accountId,
  commitmentId,
  expectedVersion,
  patch = {},
  clock = () => Date.now(),
}) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'patch' } });
  }
  const nowMs = clock();
  const nowIso = toIsoUtc(nowMs);
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM mail_commitment WHERE account_id = ? AND commitment_id = ?',
    ).get(accountId, commitmentId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');
    if (existing.status !== 'active' && existing.status !== 'waiting') {
      throw new MailError('STALE_REVISION', { details: { reason: 'commitment_closed' } });
    }

    const nextTitle = Object.hasOwn(patch, 'title')
      ? String(patch.title ?? '').trim()
      : existing.title;
    if (!nextTitle || nextTitle.length > 200) {
      throw new MailError('INVALID_INPUT', { details: { field: 'title' } });
    }
    const nextDeadline = Object.hasOwn(patch, 'deadlineDate')
      ? normalizeDeadlineDate(patch.deadlineDate)
      : existing.deadline_date;
    const nextFollowUp = Object.hasOwn(patch, 'nextFollowUpAt')
      ? normalizeNextFollowUpAt(patch.nextFollowUpAt)
      : existing.next_follow_up_at;
    const nextNotes = Object.hasOwn(patch, 'notes')
      ? String(patch.notes ?? '').trim().slice(0, 1000)
      : existing.notes;

    let nextStatus = existing.status;
    if (Object.hasOwn(patch, 'recipients')) {
      const normalized = normalizeRecipients(patch.recipients);
      if (!normalized || normalized.length === 0) {
        throw new MailError('INVALID_INPUT', { details: { field: 'recipients' } });
      }
      const existingReceipts = db.prepare(
        'SELECT receipt_id, recipient_email FROM mail_commitment_receipt WHERE account_id = ? AND commitment_id = ?',
      ).all(accountId, commitmentId);
      const keepMap = new Map(existingReceipts.map((r) => [String(r.recipient_email).toLowerCase(), r.receipt_id]));
      const nextEmails = new Set(normalized.map((r) => r.email));

      const deleteStmt = db.prepare(
        'DELETE FROM mail_commitment_receipt WHERE account_id = ? AND commitment_id = ? AND receipt_id = ?',
      );
      for (const old of existingReceipts) {
        if (!nextEmails.has(String(old.recipient_email).toLowerCase())) {
          deleteStmt.run(accountId, commitmentId, old.receipt_id);
        }
      }
      const insertStmt = db.prepare(
        `INSERT INTO mail_commitment_receipt (
           receipt_id, account_id, commitment_id, recipient_email, recipient_name,
           status, receipt_message_id, matched_by, note, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, 'manual', '', ?)`,
      );
      for (const rec of normalized) {
        if (!keepMap.has(rec.email)) {
          insertStmt.run(`rc_${randomUUID().slice(0, 12)}`, accountId, commitmentId, rec.email, rec.name, nowIso);
        }
      }
      nextStatus = normalized.length > 0 ? 'waiting' : 'active';
    }

    db.prepare(
      `UPDATE mail_commitment
       SET title = ?, status = ?, deadline_date = ?, next_follow_up_at = ?, notes = ?, version = ?, updated_at = ?
       WHERE account_id = ? AND commitment_id = ? AND version = ?`,
    ).run(nextTitle, nextStatus, nextDeadline, nextFollowUp, nextNotes, expectedVersion + 1, nowIso, accountId, commitmentId, expectedVersion);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'commitment.update',
      outcome: 'ok',
    });

    const full = db.prepare(
      `SELECT c.*, m.subject AS source_subject, m.folder_id AS source_folder_id
       FROM mail_commitment c
       LEFT JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.source_message_id
       WHERE c.account_id = ? AND c.commitment_id = ?`,
    ).get(accountId, commitmentId);
    return hydrateCommitment(db, full, nowMs);
  });
}

export function cancelCommitment(db, {
  accountId,
  commitmentId,
  expectedVersion,
  clock = () => Date.now(),
}) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  const nowMs = clock();
  const nowIso = toIsoUtc(nowMs);
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM mail_commitment WHERE account_id = ? AND commitment_id = ?',
    ).get(accountId, commitmentId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');
    if (existing.status !== 'active' && existing.status !== 'waiting') {
      throw new MailError('STALE_REVISION', { details: { reason: 'commitment_closed' } });
    }
    db.prepare(
      `UPDATE mail_commitment
       SET status = 'cancelled', version = ?, updated_at = ?
       WHERE account_id = ? AND commitment_id = ? AND version = ?`,
    ).run(expectedVersion + 1, nowIso, accountId, commitmentId, expectedVersion);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'commitment.cancel',
      outcome: 'ok',
    });

    const full = db.prepare(
      `SELECT c.*, m.subject AS source_subject, m.folder_id AS source_folder_id
       FROM mail_commitment c
       LEFT JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.source_message_id
       WHERE c.account_id = ? AND c.commitment_id = ?`,
    ).get(accountId, commitmentId);
    return hydrateCommitment(db, full, nowMs);
  });
}

export function deleteCommitment(db, {
  accountId,
  commitmentId,
  expectedVersion,
  clock = () => Date.now(),
}) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  const nowIso = toIsoUtc(clock());
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT commitment_id, version FROM mail_commitment WHERE account_id = ? AND commitment_id = ?',
    ).get(accountId, commitmentId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');

    // Remove child receipt rows first to satisfy ON DELETE RESTRICT foreign keys.
    db.prepare('DELETE FROM mail_commitment_receipt WHERE account_id = ? AND commitment_id = ?').run(accountId, commitmentId);
    db.prepare('DELETE FROM mail_commitment WHERE account_id = ? AND commitment_id = ?').run(accountId, commitmentId);

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'commitment.delete',
      outcome: 'ok',
    });

    return { deleted: true, id: commitmentId };
  });
}

export function completeCommitment(db, { accountId, commitmentId, expectedVersion, clock = () => Date.now() }) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new MailError('INVALID_INPUT', { details: { field: 'expectedVersion' } });
  }
  const nowMs = clock();
  const nowIso = toIsoUtc(nowMs);
  return withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT * FROM mail_commitment WHERE account_id = ? AND commitment_id = ?',
    ).get(accountId, commitmentId);
    if (!existing) throw new MailError('NOT_FOUND');
    if (existing.status !== 'active' && existing.status !== 'waiting') throw new MailError('STALE_REVISION');
    if (Number(existing.version) !== expectedVersion) throw new MailError('STALE_REVISION');

    const openCount = Number(db.prepare(
      `SELECT COUNT(*) AS c FROM mail_commitment_receipt
       WHERE account_id = ? AND commitment_id = ? AND status IN ('pending', 'pending_confirmation')`,
    ).get(accountId, commitmentId)?.c ?? 0);
    if (openCount > 0) {
      throw new MailError('INVALID_INPUT', { details: { reason: 'receipts_incomplete', openCount } });
    }

    const upd = db.prepare(
      `UPDATE mail_commitment
       SET status = 'completed', version = ?, updated_at = ?
       WHERE account_id = ? AND commitment_id = ? AND version = ? AND status IN ('active', 'waiting')`,
    ).run(Number(existing.version) + 1, nowIso, accountId, commitmentId, expectedVersion);
    if (Number(upd.changes ?? 0) !== 1) throw new MailError('STALE_REVISION');

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'commitment.complete',
      outcome: 'ok',
    });

    const full = db.prepare(
      `SELECT c.*, m.subject AS source_subject, m.folder_id AS source_folder_id
       FROM mail_commitment c
       LEFT JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.source_message_id
       WHERE c.account_id = ? AND c.commitment_id = ?`,
    ).get(accountId, commitmentId);
    return hydrateCommitment(db, full, nowMs);
  });
}

export function listCommitments(db, { accountId, status = 'outstanding', nowMs = Date.now() } = {}) {
  const params = [accountId];
  let where = 'c.account_id = ?';
  if (status === 'outstanding') {
    where += " AND c.status IN ('active', 'waiting')";
  } else if (status !== 'all') {
    if (!VALID_COMMITMENT_STATUSES.has(status)) throw new MailError('INVALID_INPUT', { details: { field: 'status' } });
    where += ' AND c.status = ?';
    params.push(status);
  }
  const rows = db.prepare(
    `SELECT c.*, m.subject AS source_subject, m.folder_id AS source_folder_id
     FROM mail_commitment c
     LEFT JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.source_message_id
     WHERE ${where}
     ORDER BY
       CASE WHEN c.deadline_date IS NULL THEN 1 ELSE 0 END,
       c.deadline_date ASC,
       c.updated_at DESC`,
  ).all(...params);
  return rows.map((row) => hydrateCommitment(db, row, nowMs));
}
