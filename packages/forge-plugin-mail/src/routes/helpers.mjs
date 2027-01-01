/**
 * Shared route helpers for `/mail/v1` sub-routers.
 */
import { INLINE_PREVIEW_MIMES } from '../domain/attachment-preview.mjs';
import { listCommitments } from '../domain/commitments.mjs';
import { buildDeterministicBriefing } from '../domain/briefing-prep.mjs';
import { countTodosByStatus } from '../domain/todos.mjs';
import { queryAuthoritativeInboxUnreadCount, queryInboxUnreadStats } from '../domain/unread.mjs';
import { toIsoUtc } from '../store/sqlite.mjs';
import {
  assertOnlyKeys,
  parseNonNegativeIntParam,
  parsePositiveIntParam,
  readJsonBody,
  safeDecodeParam,
  safeJsonArray,
  safeJsonObject,
  writeJson,
} from '../http-utils.mjs';

export {
  assertOnlyKeys,
  parseNonNegativeIntParam,
  parsePositiveIntParam,
  readJsonBody,
  safeDecodeParam,
  safeJsonArray,
  safeJsonObject,
  writeJson,
};

export const COMPLETE_EMAIL_RE = /^[^@\s<>]+@[^@\s<>]+\.[a-zA-Z]{2,}$/u;
export const VALID_ATTACHMENT_KINDS = new Set(['attachment', 'inline', 'trs']);
export { INLINE_PREVIEW_MIMES };

export function extractAddrToken(entry) {
  if (typeof entry !== 'string') return '';
  const trimmed = entry.trim();
  const lt = trimmed.lastIndexOf('<');
  const gt = trimmed.lastIndexOf('>');
  if (lt >= 0 && gt > lt) return trimmed.slice(lt + 1, gt).trim();
  return trimmed;
}

/**
 * Detect Coremail list-summary address arrays truncated mid-address or at the
 * ~240-byte summary ceiling before detail hydration supplied authoritative headers.
 */
export function looksTruncatedAddressList(list, headers) {
  if (!Array.isArray(list) || list.length === 0) return false;
  for (const entry of list) {
    const addr = extractAddrToken(entry);
    if (!COMPLETE_EMAIL_RE.test(addr)) return true;
  }
  const hasHeaders = headers && typeof headers === 'object' && Object.keys(headers).length > 0;
  return !hasHeaders && JSON.stringify(list).length >= 230;
}

export function escapeSqlLike(term) {
  return String(term).replace(/[\\%_]/gu, (ch) => `\\${ch}`);
}

export function formatToSummary(toJson) {
  const list = safeJsonArray(toJson);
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

export function queryInboxUnreadCount(db, accountId) {
  return queryAuthoritativeInboxUnreadCount(db, accountId);
}

export function queryActiveDraftCount(db, accountId) {
  const row = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_draft d
     WHERE d.account_id = ?
       AND d.state = 'active'
       AND NOT EXISTS (
         SELECT 1 FROM mail_send_job j
         WHERE j.account_id = d.account_id
           AND j.draft_id = d.draft_id
           AND j.state IN ('pending_undo', 'ready', 'sending', 'sent', 'failed_known', 'sent_unknown')
       )`,
  ).get(accountId);
  return Number(row?.count ?? 0);
}

export function sanitizeAttachmentList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const kind = VALID_ATTACHMENT_KINDS.has(item.kind) ? item.kind : (item.isInline ? 'inline' : 'attachment');
    const contentId = typeof item.contentId === 'string' && item.contentId.trim() !== ''
      ? item.contentId.trim().replace(/^<|>$/gu, '').slice(0, 256)
      : '';
    out.push({
      id: typeof item.id === 'string' && item.id !== '' ? item.id.slice(0, 256) : `att_${out.length}`,
      fileName: typeof item.fileName === 'string' && item.fileName !== '' ? item.fileName.slice(0, 256) : '未命名附件',
      mimeType: typeof item.mimeType === 'string' && item.mimeType !== '' ? item.mimeType.slice(0, 128) : 'application/octet-stream',
      byteSize: Math.max(0, Number(item.byteSize ?? 0) || 0),
      isInline: kind === 'inline' || item.isInline === true,
      kind,
      ...(contentId ? { contentId } : {}),
    });
  }
  return out;
}

export function queryCapsuleSummary(db, { accountId, nowIso, nowMs = Date.now() }) {
  const prioRow = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_message m
     LEFT JOIN mail_folder f ON f.account_id = m.account_id AND f.folder_id = m.folder_id
     LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
     WHERE m.account_id = ? AND m.spam_state = 'clean' AND m.direction = 'inbound' AND m.is_read = 0
       AND (f.role = 'inbox' OR f.folder_id IS NULL)
       AND COALESCE(t.priority, 'P2') IN ('P0', 'P1')`,
  ).get(accountId);
  const priorityUnread = Number(prioRow?.count ?? 0);
  const outstandingCommitments = listCommitments(db, { accountId, status: 'outstanding', nowMs }).length;
  const topJob = db.prepare(
    `SELECT j.job_id AS id, j.draft_id AS draftId, j.state, j.cancel_before AS cancelBefore,
            j.updated_at AS updatedAt, d.to_json AS draftToJson, d.subject AS draftSubject
     FROM mail_send_job j
     LEFT JOIN mail_draft d ON d.account_id = j.account_id AND d.draft_id = j.draft_id
     WHERE j.account_id = ? AND j.state IN ('pending_undo', 'ready', 'sending', 'sent_unknown')
     ORDER BY
       CASE j.state
         WHEN 'pending_undo' THEN 0
         WHEN 'sent_unknown' THEN 1
         ELSE 2
       END,
       j.updated_at DESC
     LIMIT 1`,
  ).get(accountId) ?? null;
  const settingsRow = db.prepare(
    'SELECT undo_delay_ms AS undoDelayMs FROM mail_settings WHERE account_id = ?',
  ).get(accountId);
  const undoWindowMs = Math.max(1000, Math.min(10_000, Number(settingsRow?.undoDelayMs ?? 4500) || 4500));
  let recipientSummary = '';
  if (topJob?.draftToJson) {
    try {
      const parsedTo = JSON.parse(String(topJob.draftToJson));
      if (Array.isArray(parsedTo) && parsedTo.length > 0) {
        const first = parsedTo[0];
        let firstLabel = '';
        if (typeof first === 'string') {
          const raw = first.trim();
          const lt = raw.lastIndexOf('<');
          const gt = raw.lastIndexOf('>');
          if (lt > 0 && gt > lt) {
            firstLabel = raw.slice(0, lt).trim().replace(/^["']|["']$/gu, '').trim() || raw.slice(lt + 1, gt).trim();
          } else if (lt === 0 && gt > lt) {
            firstLabel = raw.slice(1, gt).trim();
          } else {
            firstLabel = raw;
          }
        } else if (first && typeof first === 'object') {
          firstLabel = String(first.name || first.email || first.address || '').trim();
        }
        recipientSummary = firstLabel
          ? (parsedTo.length > 1 ? `${firstLabel} 等 ${parsedTo.length} 人` : firstLabel)
          : '';
      }
    } catch {
      recipientSummary = '';
    }
  }
  const topConf = db.prepare(
    `SELECT confirmation_id AS id, draft_id AS draftId, state, created_at AS updatedAt
     FROM mail_send_confirmation
     WHERE account_id = ? AND state = 'valid' AND expires_at > ?
     ORDER BY created_at DESC
     LIMIT 1`,
  ).get(accountId, nowIso) ?? null;
  const JOB_LABELS = {
    pending_undo: '待发送（可撤销）',
    ready: '准备投递',
    sending: '投递中',
    sent_unknown: '发送结果待确认',
  };
  let relayBanner = null;
  if (topJob && (topJob.state === 'pending_undo' || topJob.state === 'sent_unknown' || !topConf || topJob.updatedAt >= topConf.updatedAt)) {
    relayBanner = {
      kind: 'job',
      id: topJob.id,
      draftId: topJob.draftId,
      state: topJob.state,
      label: JOB_LABELS[topJob.state] ?? '发送处理中',
      cancelBefore: topJob.cancelBefore ?? null,
      recipientSummary: recipientSummary || null,
      undoWindowMs,
    };
  } else if (topConf) {
    relayBanner = {
      kind: 'confirmation',
      id: topConf.id,
      draftId: topConf.draftId,
      state: topConf.state,
      label: '待确认发送',
      cancelBefore: null,
      recipientSummary: null,
      undoWindowMs: null,
    };
  }
  return { priorityUnread, outstandingCommitments, relayBanner };
}

export function queryQuickSummary(db, {
  accountId,
  q = '',
  filter = 'all',
  range = 'all',
  hasAttachment = false,
  p0ToOnly = false,
  nowIso,
  nowMs = Date.now(),
}) {
  const unreadStats = queryInboxUnreadStats(db, accountId);
  const inboxUnread = unreadStats.inboxUnread;
  const unreadClean = inboxUnread;
  const { priorityUnread, outstandingCommitments, relayBanner } = queryCapsuleSummary(db, { accountId, nowIso, nowMs });
  const activeDrafts = queryActiveDraftCount(db, accountId);
  const openTodos = countTodosByStatus(db, accountId).open;

  const confRow = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_send_confirmation
     WHERE account_id = ? AND state = 'valid' AND expires_at > ?`,
  ).get(accountId, nowIso);
  const pendingConfirmations = Number(confRow?.count ?? 0);

  const jobCountRow = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_send_job
     WHERE account_id = ? AND state IN ('pending_undo', 'ready', 'sending', 'sent_unknown')`,
  ).get(accountId);
  const activeJobs = Number(jobCountRow?.count ?? 0);
  const briefingHeadline = buildDeterministicBriefing(db, { accountId, sinceHours: 24, nowMs }).headline;

  // Latest active unlocked draft metadata only (never return text/html_body).
  const latestDraftRow = db.prepare(
    `SELECT d.draft_id AS draftId, d.subject, d.to_json AS toJson
     FROM mail_draft d
     WHERE d.account_id = ?
       AND d.state = 'active'
       AND NOT EXISTS (
         SELECT 1 FROM mail_send_job j
         WHERE j.account_id = d.account_id
           AND j.draft_id = d.draft_id
           AND j.state IN ('pending_undo', 'ready', 'sending', 'sent', 'failed_known', 'sent_unknown')
       )
     ORDER BY d.updated_at DESC
     LIMIT 1`,
  ).get(accountId) ?? null;
  const latestDraft = latestDraftRow
    ? {
      draftId: String(latestDraftRow.draftId),
      subject: String(latestDraftRow.subject ?? ''),
      toSummary: formatToSummary(latestDraftRow.toJson),
    }
    : null;

  const trimmed = q.trim();
  const params = [accountId];
  let where = "m.account_id = ? AND m.spam_state = 'clean' AND m.direction = 'inbound'";
  if (filter === 'unread') {
    where += ' AND m.is_read = 0';
  } else if (filter === 'urgent') {
    where += " AND COALESCE(t.priority, 'P2') IN ('P0', 'P1')";
  }
  if (range === 'today') {
    const startOfDay = new Date(nowMs);
    startOfDay.setHours(0, 0, 0, 0);
    where += ' AND m.received_at >= ?';
    params.push(toIsoUtc(startOfDay.getTime()));
  } else if (range === '3d') {
    where += ' AND m.received_at >= ?';
    params.push(toIsoUtc(nowMs - 3 * 86_400_000));
  } else if (range === '7d') {
    where += ' AND m.received_at >= ?';
    params.push(toIsoUtc(nowMs - 7 * 86_400_000));
  }
  if (hasAttachment === true) {
    where += ' AND m.has_attachment = 1';
  }
  if (p0ToOnly === true) {
    where += " AND COALESCE(t.priority, 'P2') = 'P0'";
  }
  if (trimmed !== '') {
    const pattern = `%${escapeSqlLike(trimmed)}%`;
    where += " AND (m.subject LIKE ? ESCAPE '\\' OR COALESCE(m.from_name, '') LIKE ? ESCAPE '\\' OR COALESCE(m.from_addr, '') LIKE ? ESCAPE '\\')";
    params.push(pattern, pattern, pattern);
  }

  let totalMatching = 0;
  let rows = [];
  if (p0ToOnly === true) {
    const acctRow = db.prepare('SELECT mailbox_email AS email FROM account_binding WHERE account_id = ?').get(accountId);
    const selfEmail = String(acctRow?.email ?? '').trim().toLowerCase();
    const candidates = db.prepare(
      `SELECT m.message_id AS id, m.folder_id AS folderId, m.thread_id AS threadId,
              m.direction, m.is_read AS isRead, m.has_attachment AS hasAttachment,
              m.from_name AS fromName, m.from_addr AS fromAddr, m.to_json AS toJson,
              m.subject, m.received_at AS receivedAt,
              COALESCE(t.priority, 'P2') AS priority
       FROM mail_message m
       LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
       WHERE ${where}
       ORDER BY m.is_read ASC, m.received_at DESC, m.message_id DESC`,
    ).all(...params);
    const filtered = selfEmail
      ? candidates.filter((r) => safeJsonArray(r.toJson).some((entry) => extractAddrToken(entry).toLowerCase() === selfEmail))
      : [];
    totalMatching = filtered.length;
    rows = filtered.slice(0, 8);
  } else {
    const totalRow = db.prepare(
      `SELECT COUNT(*) AS count
       FROM mail_message m
       LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
       WHERE ${where}`,
    ).get(...params);
    totalMatching = Number(totalRow?.count ?? 0);

    rows = db.prepare(
      `SELECT m.message_id AS id, m.folder_id AS folderId, m.thread_id AS threadId,
              m.direction, m.is_read AS isRead, m.has_attachment AS hasAttachment,
              m.from_name AS fromName, m.from_addr AS fromAddr, m.to_json AS toJson,
              m.subject, m.received_at AS receivedAt,
              COALESCE(t.priority, 'P2') AS priority
       FROM mail_message m
       LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
       WHERE ${where}
       ORDER BY m.is_read ASC, m.received_at DESC, m.message_id DESC
       LIMIT 8`,
    ).all(...params);
  }

  // Check replied status without ever fetching/returning snippet or body.
  const inboundThreads = [...new Set(rows.filter((r) => r.direction !== 'outbound' && r.threadId).map((r) => r.threadId))];
  const latestOutboundByThread = new Map();
  if (inboundThreads.length > 0) {
    const ph = inboundThreads.map(() => '?').join(',');
    const outRows = db.prepare(
      `SELECT thread_id AS threadId, MAX(received_at) AS latestOutboundAt
       FROM mail_message
       WHERE account_id = ? AND direction = 'outbound' AND spam_state = 'clean' AND thread_id IN (${ph})
       GROUP BY thread_id`,
    ).all(accountId, ...inboundThreads);
    for (const o of outRows) latestOutboundByThread.set(o.threadId, String(o.latestOutboundAt ?? ''));
  }

  return {
    counts: {
      inboxUnread,
      unreadClean,
      cachedInboxUnread: unreadStats.cachedInboxUnread,
      unreadSource: unreadStats.source,
      inboxHasMore: unreadStats.inboxHasMore,
      priorityUnread,
      activeDrafts,
      openTodos,
      pendingConfirmations,
      activeJobs,
      outstandingCommitments,
    },
    briefingHeadline,
    relayBanner,
    latestDraft,
    totalMatching,
    // Strictly pure metadata items: NEVER include snippet, body_text, or body_html (ABS-05).
    items: rows.map((r) => {
      const latestOut = r.threadId ? latestOutboundByThread.get(r.threadId) : null;
      return {
        id: r.id,
        folderId: r.folderId,
        direction: r.direction ?? 'inbound',
        subject: r.subject,
        from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
        toSummary: formatToSummary(r.toJson),
        receivedAt: r.receivedAt,
        isRead: r.isRead === 1,
        priority: r.priority,
        hasAttachment: r.hasAttachment === 1,
        replied: Boolean(r.direction !== 'outbound' && latestOut && latestOut >= String(r.receivedAt ?? '')),
      };
    }),
  };
}

/**
 * Produce an RFC 5987-safe Content-Disposition header stripping control chars & path separators.
 */
export function buildSafeContentDisposition(disposition, rawFileName) {
  const safeMode = disposition === 'inline' ? 'inline' : 'attachment';
  // eslint-disable-next-line no-control-regex
  const cleaned = String(rawFileName ?? 'attachment')
    .replace(/[\u0000-\u001f\u007f/\\]/gu, '_')
    .replace(/["<>:|?*]/gu, '_')
    .trim()
    .slice(0, 180) || 'attachment';
  const asciiFallback = cleaned.replace(/[^\x20-\x7e]/gu, '_') || 'attachment';
  const encoded = encodeURIComponent(cleaned).replace(/['()*]/gu, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${safeMode}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
