/**
 * Mailbox read/sync/triage/quick-summary/handoff sub-router for `/mail/v1`.
 */
import { appendAuditEvent } from '../domain/audit.mjs';
import { evaluateContextEgress, stripBidiControls } from '../domain/context-egress.mjs';
import { evaluateDraftDlp } from '../domain/dlp.mjs';
import {
  extractPlainTextFromHtml,
  needsSanitizedHtmlUpgrade,
  needsStrictEnforcement,
  upgradeSanitizedEmailHtml,
} from '../domain/html-sanitizer.mjs';
import { getLatestRecallForMessage } from '../domain/recall.mjs';
import { hydrateMessageBodyIfNeeded, markMessageRemoteDeleted } from '../domain/message-hydration.mjs';
import { computeRepliedMessageIds } from '../domain/today.mjs';
import { batchOperateMessages, getMessageThread, undoMessageTriage, updateMessageTriage } from '../domain/triage.mjs';
import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import {
  assertOnlyKeys,
  escapeSqlLike,
  formatToSummary,
  looksTruncatedAddressList,
  parseNonNegativeIntParam,
  parsePositiveIntParam,
  queryInboxUnreadCount,
  queryQuickSummary,
  readJsonBody,
  safeDecodeParam,
  safeJsonArray,
  safeJsonObject,
  sanitizeAttachmentList,
  writeJson,
} from './helpers.mjs';

export async function handleMailboxRoutes({
  req,
  res,
  method,
  pathname,
  rawUrl,
  db,
  accountId,
  transport,
  localOnly = false,
  networkOffline = false,
  attachmentStore = null,
  bodyPrefetcher = null,
  handoffConfirmGrants = null,
  connectionSeq = null,
  syncAccountMailbox,
  getPolicy,
  getMailConfig,
  clock,
}) {
  // POST /quick-summary (pure metadata summary for conversation overlay)
  if (method === 'POST' && pathname === '/quick-summary') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['q', 'filter', 'range', 'hasAttachment', 'p0ToOnly']));
    let q = '';
    if (body.q !== undefined && body.q !== null) {
      if (typeof body.q !== 'string') {
        throw new MailError('INVALID_INPUT', { details: { field: 'q' } });
      }
      q = body.q.trim();
      if (q.length > 64) {
        throw new MailError('INVALID_INPUT', { details: { field: 'q' } });
      }
    }
    let filter = 'all';
    if (body.filter !== undefined && body.filter !== null) {
      if (body.filter !== 'all' && body.filter !== 'unread' && body.filter !== 'urgent') {
        throw new MailError('INVALID_INPUT', { details: { field: 'filter' } });
      }
      filter = body.filter;
    }
    let range = 'all';
    if (body.range !== undefined && body.range !== null) {
      if (body.range !== 'all' && body.range !== 'today' && body.range !== '3d' && body.range !== '7d') {
        throw new MailError('INVALID_INPUT', { details: { field: 'range' } });
      }
      range = body.range;
    }
    let hasAttachment = false;
    if (body.hasAttachment !== undefined && body.hasAttachment !== null) {
      if (typeof body.hasAttachment !== 'boolean') {
        throw new MailError('INVALID_INPUT', { details: { field: 'hasAttachment' } });
      }
      hasAttachment = body.hasAttachment;
    }
    let p0ToOnly = false;
    if (body.p0ToOnly !== undefined && body.p0ToOnly !== null) {
      if (typeof body.p0ToOnly !== 'boolean') {
        throw new MailError('INVALID_INPUT', { details: { field: 'p0ToOnly' } });
      }
      p0ToOnly = body.p0ToOnly;
    }
    const nowMs = clock();
    writeJson(res, 200, queryQuickSummary(db, {
      accountId,
      q,
      filter,
      range,
      hasAttachment,
      p0ToOnly,
      nowIso: toIsoUtc(nowMs),
      nowMs,
    }));
    return true;
  }

  // POST /sync
  if (method === 'POST' && pathname === '/sync') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['folderId', 'cursor']));
    if (body.folderId !== undefined && body.folderId !== null && (typeof body.folderId !== 'string' || body.folderId.trim() === '')) {
      throw new MailError('INVALID_INPUT', { details: { field: 'folderId' } });
    }
    if (body.cursor !== undefined && body.cursor !== null && (typeof body.cursor !== 'string' || body.cursor.trim() === '' || body.cursor.trim().length > 64)) {
      throw new MailError('INVALID_INPUT', { details: { field: 'cursor' } });
    }
    const folderId = typeof body.folderId === 'string' ? body.folderId.trim() : null;
    const cursor = typeof body.cursor === 'string' ? body.cursor.trim() : null;
    if (cursor && !folderId) {
      throw new MailError('INVALID_INPUT', { details: { field: 'folderId' } });
    }
    const result = await syncAccountMailbox({ accountId, folderId, cursor });
    writeJson(res, 200, result);
    return true;
  }

  // GET /folders
  if (method === 'GET' && pathname === '/folders') {
    const rows = db.prepare(
      `SELECT f.folder_id AS id, f.display_name AS name, f.role,
              f.depth AS depth, f.sort_order AS sortOrder,
              f.unread_count AS unreadCount, f.total_count AS totalCount, f.sync_cursor AS syncCursor,
              (SELECT COUNT(*) FROM mail_message m WHERE m.account_id = f.account_id AND m.folder_id = f.folder_id) AS cachedCount
       FROM mail_folder f
       WHERE f.account_id = ?
       ORDER BY
         CASE
           WHEN f.role = 'inbox' THEN 0
           WHEN f.folder_id = '2' OR f.display_name = '草稿箱' THEN 1
           WHEN f.role = 'sent' THEN 2
           WHEN f.role = 'archive' THEN 3
           WHEN f.folder_id = '4' OR f.display_name = '已删除' THEN 5
           WHEN f.role = 'spam' THEN
             CASE WHEN f.folder_id = '6' OR f.display_name LIKE '%病毒%' THEN 7 ELSE 6 END
           ELSE 4
         END,
         f.sort_order ASC,
         f.display_name ASC`,
    ).all(accountId);
    writeJson(res, 200, {
      inboxUnreadCount: queryInboxUnreadCount(db, accountId),
      folders: rows.map((r) => ({
        id: r.id,
        name: r.name,
        role: r.role,
        depth: Math.max(0, Number(r.depth ?? 0) || 0),
        cachedCount: Number(r.cachedCount ?? 0),
        ...(r.unreadCount !== null && r.unreadCount !== undefined ? { unreadCount: Number(r.unreadCount) } : {}),
        ...(r.totalCount !== null && r.totalCount !== undefined ? { totalCount: Number(r.totalCount) } : {}),
        ...(r.syncCursor ? { syncCursor: String(r.syncCursor) } : {}),
      })),
    });
    return true;
  }

  // GET /messages
  if (method === 'GET' && pathname === '/messages') {
    const folder = rawUrl.searchParams.get('folder') ?? '';
    const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 50, min: 1, max: 100, field: 'limit' });
    const offset = parseNonNegativeIntParam(rawUrl.searchParams.get('cursor'), { fallback: 0, field: 'cursor' });
    const rawQ = rawUrl.searchParams.get('q') ?? '';
    const q = rawQ.trim();
    if (q.length > 64) {
      throw new MailError('INVALID_INPUT', { details: { field: 'q' } });
    }
    const unreadOnlyParam = rawUrl.searchParams.get('unreadOnly');
    const unreadOnly = unreadOnlyParam === '1' || unreadOnlyParam === 'true';
    const hasAttachmentParam = rawUrl.searchParams.get('hasAttachment');
    const hasAttachmentOnly = hasAttachmentParam === '1' || hasAttachmentParam === 'true';
    const rawPriorityFilter = (rawUrl.searchParams.get('priority') ?? '').trim();
    const validPriorities = new Set(['P0', 'P1', 'P2']);
    let priorityList = [];
    if (rawPriorityFilter !== '') {
      priorityList = [...new Set(rawPriorityFilter.split(',').map((s) => s.trim()).filter(Boolean))];
      if (priorityList.length === 0 || priorityList.some((p) => !validPriorities.has(p))) {
        throw new MailError('INVALID_INPUT', { details: { field: 'priority' } });
      }
    }
    const triageFilter = (rawUrl.searchParams.get('triageState') ?? '').trim();
    if (triageFilter !== '' && !new Set(['open', 'done', 'snoozed', 'archived']).has(triageFilter)) {
      throw new MailError('INVALID_INPUT', { details: { field: 'triageState' } });
    }
    const excludeArchivedParam = rawUrl.searchParams.get('excludeArchived');
    const excludeArchived = excludeArchivedParam === '1' || excludeArchivedParam === 'true';

    const params = [accountId];
    let where = 'm.account_id = ?';
    if (folder !== '') {
      where += ' AND m.folder_id = ?';
      params.push(folder);
    }
    if (q !== '') {
      const pattern = `%${escapeSqlLike(q)}%`;
      where += " AND (m.subject LIKE ? ESCAPE '\\' OR COALESCE(m.from_name, '') LIKE ? ESCAPE '\\' OR COALESCE(m.from_addr, '') LIKE ? ESCAPE '\\' OR m.to_json LIKE ? ESCAPE '\\' OR m.snippet LIKE ? ESCAPE '\\')";
      params.push(pattern, pattern, pattern, pattern, pattern);
    }
    if (unreadOnly) where += ' AND m.is_read = 0';
    if (hasAttachmentOnly) where += ' AND m.has_attachment = 1';
    if (priorityList.length === 1) {
      where += " AND COALESCE(t.priority, 'P2') = ?";
      params.push(priorityList[0]);
    } else if (priorityList.length > 1) {
      where += ` AND COALESCE(t.priority, 'P2') IN (${priorityList.map(() => '?').join(', ')})`;
      params.push(...priorityList);
    }
    if (triageFilter !== '') {
      where += " AND COALESCE(t.triage_state, 'open') = ?";
      params.push(triageFilter);
    } else if (excludeArchived) {
      where += " AND COALESCE(t.triage_state, 'open') != 'archived'";
    }
    const countRow = db.prepare(
      `SELECT COUNT(*) AS total
       FROM mail_message m
       LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
       WHERE ${where}`,
    ).get(...params);
    const rows = db.prepare(
      `SELECT m.message_id AS id, m.folder_id AS folderId, m.spam_state AS spamState,
              m.direction, m.is_read AS isRead, m.from_name AS fromName, m.from_addr AS fromAddr,
              m.to_json AS toJson, m.has_attachment AS hasAttachment,
              m.thread_id AS threadId,
              m.subject, m.snippet, m.received_at AS receivedAt,
              (m.body_html_sanitized IS NOT NULL) AS hasHtml,
              COALESCE(t.priority, 'P2') AS priority,
              COALESCE(t.priority_source, 'system_default') AS prioritySource,
              COALESCE(t.triage_state, 'open') AS triageState,
              t.snooze_until AS snoozeUntil,
              CASE
                WHEN m.thread_id IS NULL OR m.thread_id = '' THEN 1
                ELSE (SELECT COUNT(*) FROM mail_message m2 WHERE m2.account_id = m.account_id AND m2.thread_id = m.thread_id)
              END AS threadCount
       FROM mail_message m
       LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
       WHERE ${where}
       ORDER BY m.received_at DESC, m.message_id ASC
       LIMIT ? OFFSET ?`,
    ).all(...params, limit + 1, offset);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const repliedIds = computeRepliedMessageIds(db, accountId, page);
    writeJson(res, 200, {
      items: page.map((r) => ({
        id: r.id,
        folderId: r.folderId,
        spamState: r.spamState,
        direction: r.direction ?? 'inbound',
        isRead: r.isRead === 1,
        from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
        toSummary: formatToSummary(r.toJson),
        hasAttachment: r.hasAttachment === 1,
        subject: r.subject,
        snippet: r.snippet,
        receivedAt: r.receivedAt,
        hasHtml: r.hasHtml === 1,
        priority: r.priority,
        prioritySource: r.prioritySource,
        triageState: r.triageState,
        snoozeUntil: r.snoozeUntil ?? null,
        threadId: r.threadId ?? null,
        threadCount: Number(r.threadCount ?? 1),
        replied: repliedIds.has(r.id),
      })),
      totalCount: Number(countRow?.total ?? page.length),
      nextCursor: hasMore ? String(offset + limit) : null,
    });
    return true;
  }

  // POST /messages/batch
  if (method === 'POST' && pathname === '/messages/batch') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['messageIds', 'action', 'snoozeUntil']));
    const result = await batchOperateMessages(db, {
      accountId,
      messageIds: body.messageIds,
      action: body.action,
      snoozeUntil: body.snoozeUntil ?? null,
      transport,
      onRemoteDeleted: (acct, mid) => bodyPrefetcher?.markRemoteDeleted?.(acct, mid),
      clock,
    });
    writeJson(res, 200, result);
    return true;
  }

  // PATCH /messages/:id/triage
  const triageMatch = /^\/messages\/([^/]+)\/triage$/u.exec(pathname);
  if (method === 'PATCH' && triageMatch) {
    const messageId = safeDecodeParam(triageMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['state', 'snoozeUntil']));
    writeJson(res, 200, updateMessageTriage(db, {
      accountId,
      messageId,
      state: body.state,
      snoozeUntil: body.snoozeUntil ?? null,
      clock,
    }));
    return true;
  }

  // POST /messages/:id/triage/undo
  const triageUndoMatch = /^\/messages\/([^/]+)\/triage\/undo$/u.exec(pathname);
  if (method === 'POST' && triageUndoMatch) {
    const messageId = safeDecodeParam(triageUndoMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    writeJson(res, 200, undoMessageTriage(db, { accountId, messageId, clock }));
    return true;
  }

  // GET /resources/messages/:id — pure local, side-effect-free, DLP fail-closed endpoint for `dsh-resource://mail/*`
  const resMsgMatch = /^\/resources\/messages\/([^/]+)$/u.exec(pathname);
  if (method === 'GET' && resMsgMatch) {
    const messageId = safeDecodeParam(resMsgMatch[1]);
    const row = db.prepare(
      'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row || row.spam_state !== 'clean') throw new MailError('NOT_FOUND');

    const rawBody = row.body_text !== null
      ? row.body_text
      : (row.body_html_sanitized ? extractPlainTextFromHtml(row.body_html_sanitized) : (row.snippet ?? ''));
    const egress = evaluateContextEgress({
      policy: typeof getPolicy === 'function' ? getPolicy() : null,
      entries: [{
        id: row.message_id,
        spamState: row.spam_state,
        subject: row.subject,
        from: row.from_name ? `${row.from_name} <${row.from_addr ?? ''}>` : (row.from_addr ?? ''),
        receivedAt: row.received_at,
        text: rawBody,
      }],
      confirmDlp: false,
    });
    if (!egress.allowed) {
      appendAuditEvent(db, {
        at: toIsoUtc(clock()),
        accountId,
        actorEvent: 'system',
        action: 'resource.read',
        outcome: 'blocked',
        code: egress.code,
        ruleSetVersion: egress.ruleSetVersion ?? null,
      });
      throw new MailError(egress.code, {
        details: {
          reason: egress.reason ?? null,
          hitCodes: egress.hitCodes,
        },
      });
    }
    const triageRow = db.prepare(
      'SELECT priority, priority_source AS prioritySource, triage_state AS triageState, snooze_until AS snoozeUntil FROM mail_triage WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    const folderRow = db.prepare(
      'SELECT display_name FROM mail_folder WHERE account_id = ? AND folder_id = ?',
    ).get(accountId, row.folder_id);
    const repliedIds = computeRepliedMessageIds(db, accountId, [{
      id: row.message_id,
      threadId: row.thread_id,
      direction: row.direction,
      receivedAt: row.received_at,
    }]);
    const cleanAttachments = sanitizeAttachmentList(safeJsonArray(row.attachments_json));
    const isRemoteDeleted = typeof row.remote_deleted_at === 'string' && row.remote_deleted_at !== '';
    const bodyHydrated = row.body_html_sanitized !== null || row.body_text !== null;
    const bodyUnavailableReason = !bodyHydrated
      ? (isRemoteDeleted ? 'remote_deleted' : 'offline_uncached')
      : null;
    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'system',
      action: 'resource.read',
      outcome: 'ok',
      ruleSetVersion: egress.ruleSetVersion ?? null,
    });
    const cleanAddr = (a) => ({
      name: stripBidiControls(a?.name ?? ''),
      email: stripBidiControls(a?.email ?? ''),
    });
    writeJson(res, 200, {
      id: row.message_id,
      folderId: row.folder_id,
      folderName: folderRow?.display_name ? stripBidiControls(folderRow.display_name) : null,
      spamState: 'clean',
      direction: row.direction ?? 'inbound',
      isRead: row.is_read === 1,
      from: cleanAddr({ name: row.from_name ?? '', email: row.from_addr ?? '' }),
      to: safeJsonArray(row.to_json).map(cleanAddr),
      cc: safeJsonArray(row.cc_json).map(cleanAddr),
      subject: stripBidiControls(row.subject ?? ''),
      receivedAt: row.received_at,
      snippet: stripBidiControls(String(row.snippet ?? '')).slice(0, 200),
      bodyText: egress.text,
      bodyHydrated,
      bodyUnavailableReason,
      hasAttachment: Number(row.has_attachment ?? 0) === 1,
      attachmentCount: cleanAttachments.length,
      priority: triageRow?.priority ?? 'P2',
      prioritySource: triageRow?.prioritySource ?? 'system_default',
      triageState: triageRow?.triageState ?? 'open',
      snoozeUntil: triageRow?.snoozeUntil ?? null,
      threadId: row.thread_id ?? null,
      replied: repliedIds.has(row.message_id),
    });
    return true;
  }

  // GET /resources/messages/:id/thread — pure local, clean-only, DLP fail-closed
  const resThreadMatch = /^\/resources\/messages\/([^/]+)\/thread$/u.exec(pathname);
  if (method === 'GET' && resThreadMatch) {
    const messageId = safeDecodeParam(resThreadMatch[1]);
    const anchor = db.prepare(
      'SELECT spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!anchor || anchor.spam_state !== 'clean') throw new MailError('NOT_FOUND');
    const thread = getMessageThread(db, { accountId, messageId });
    const cleanItems = (thread.items ?? []).filter((item) => item.spamState === 'clean');
    const egress = evaluateContextEgress({
      policy: typeof getPolicy === 'function' ? getPolicy() : null,
      entries: cleanItems.map((item) => ({
        id: item.id,
        spamState: 'clean',
        subject: item.subject,
        from: item.from?.name ? `${item.from.name} <${item.from.email ?? ''}>` : (item.from?.email ?? ''),
        receivedAt: item.receivedAt,
        text: item.snippet ?? '',
      })),
      confirmDlp: false,
    });
    if (!egress.allowed) {
      appendAuditEvent(db, {
        at: toIsoUtc(clock()),
        accountId,
        actorEvent: 'system',
        action: 'resource.read',
        outcome: 'blocked',
        code: egress.code,
        ruleSetVersion: egress.ruleSetVersion ?? null,
      });
      throw new MailError(egress.code, { details: { reason: egress.reason ?? null, hitCodes: egress.hitCodes } });
    }
    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'system',
      action: 'resource.read',
      outcome: 'ok',
      ruleSetVersion: egress.ruleSetVersion ?? null,
    });
    writeJson(res, 200, {
      threadId: thread.threadId ?? null,
      items: cleanItems.map((item) => ({
        id: item.id,
        folderId: item.folderId,
        from: { name: stripBidiControls(item.from?.name ?? ''), email: stripBidiControls(item.from?.email ?? '') },
        subject: stripBidiControls(item.subject ?? ''),
        snippet: stripBidiControls(item.snippet ?? ''),
        receivedAt: item.receivedAt,
        isRead: item.isRead === true,
        spamState: 'clean',
        direction: item.direction ?? 'inbound',
        priority: item.priority ?? 'P2',
        triageState: item.triageState ?? 'open',
      })),
    });
    return true;
  }

  // GET /resources/messages/:id/attachments — pure local, side-effect-free, DLP fail-closed metadata
  const resAttMatch = /^\/resources\/messages\/([^/]+)\/attachments$/u.exec(pathname);
  if (method === 'GET' && resAttMatch) {
    const messageId = safeDecodeParam(resAttMatch[1]);
    const row = db.prepare(
      'SELECT message_id, spam_state, attachments_json FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row || row.spam_state !== 'clean') throw new MailError('NOT_FOUND');
    const cleanAttachments = sanitizeAttachmentList(safeJsonArray(row.attachments_json));
    if (cleanAttachments.length > 0) {
      const namesText = cleanAttachments.map((a) => stripBidiControls(a.fileName ?? '')).filter(Boolean).join('\n');
      const dlp = evaluateDraftDlp({
        policy: typeof getPolicy === 'function' ? getPolicy() : null,
        subject: '',
        text: namesText || 'attachment',
      });
      if (dlp.outcome === 'unavailable') {
        throw new MailError('SAFETY_UNAVAILABLE', { details: { hitCodes: dlp.hitCodes } });
      }
      if (dlp.outcome === 'block') {
        throw new MailError('DLP_BLOCKED', { details: { hitCodes: dlp.hitCodes } });
      }
      if (dlp.outcome === 'confirm_required') {
        throw new MailError('DLP_CONFIRM_REQUIRED', { details: { hitCodes: dlp.hitCodes } });
      }
    }
    const enriched = attachmentStore
      ? attachmentStore.getMessageAttachmentsWithCache({
        accountId,
        messageId: row.message_id,
        attachments: cleanAttachments,
      })
      : cleanAttachments;
    writeJson(res, 200, {
      spamBlocked: false,
      attachments: enriched.map((item) => ({
        id: item.id,
        fileName: stripBidiControls(item.fileName ?? '未命名附件'),
        mimeType: item.mimeType,
        byteSize: item.byteSize,
        isInline: item.isInline === true || item.kind === 'inline',
        kind: item.kind,
        remoteDeleted: item.remoteDeleted === true,
        cache: item.cache ? { status: item.cache.status } : { status: 'pending' },
      })),
    });
    return true;
  }

  // GET /messages/:id/thread
  const threadMatch = /^\/messages\/([^/]+)\/thread$/u.exec(pathname);
  if (method === 'GET' && threadMatch) {
    const messageId = safeDecodeParam(threadMatch[1]);
    writeJson(res, 200, getMessageThread(db, { accountId, messageId }));
    return true;
  }

  // POST /messages/:id/handoff-draft
  const handoffMatch = /^\/messages\/([^/]+)\/handoff-draft$/u.exec(pathname);
  if (method === 'POST' && handoffMatch) {
    const messageId = safeDecodeParam(handoffMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['confirmDlp', 'intent']));
    let row = db.prepare(
      'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row) throw new MailError('NOT_FOUND');
    let webmailOrigin = '';
    try {
      const rawUrlCfg = getMailConfig?.()?.webmailUrl;
      if (rawUrlCfg) webmailOrigin = new URL(rawUrlCfg).origin;
    } catch {
      webmailOrigin = '';
    }
    const hydration = await hydrateMessageBodyIfNeeded({
      db,
      accountId,
      row,
      transport,
      webmailOrigin,
      onRemoteDeleted: (acct, mid) => bodyPrefetcher?.markRemoteDeleted?.(acct, mid),
      clock,
    });
    row = hydration.row ?? row;
    const { bodyHydrated, snippetOnly } = hydration;
    const plainBody = row.body_text || (row.body_html_sanitized ? extractPlainTextFromHtml(row.body_html_sanitized) : row.snippet);
    const egress = evaluateContextEgress({
      policy: typeof getPolicy === 'function' ? getPolicy() : null,
      entries: [{
        id: row.message_id,
        spamState: row.spam_state,
        subject: row.subject,
        from: row.from_name ? `${row.from_name} <${row.from_addr ?? ''}>` : (row.from_addr ?? ''),
        receivedAt: row.received_at,
        text: plainBody ?? '',
      }],
      confirmDlp: body.confirmDlp === true,
    });
    if (!egress.allowed) {
      throw new MailError(egress.code, {
        details: {
          reason: egress.reason ?? null,
          hitCodes: egress.hitCodes,
          confirmFindings: egress.confirmFindings,
        },
      });
    }
    const shortPrompt = typeof body.intent === 'string' && body.intent.trim() !== ''
      ? body.intent.trim().slice(0, 160)
      : '请帮我总结这封邮件的关键信息、风险点与建议回复要点。';
    if (egress.confirmApplied === true) {
      handoffConfirmGrants?.grant({ accountId, messageId: row.message_id, connectionSeq });
    }
    const wireTitle = stripBidiControls(String(row.subject || '（无主题）'))
      .replace(/[\r\n]+/gu, ' ')
      .replace(/\[/gu, '(')
      .replace(/\]/gu, ')')
      .trim()
      .slice(0, 120) || '（无主题）';
    const mailRef = `forge-mail:msg:${row.message_id}`;
    const reference = {
      source: 'forge-mail',
      ref: mailRef,
      label: wireTitle,
      appearance: 'file',
      clipboardText: `邮件：${wireTitle}`,
    };
    const snippetNote = snippetOnly ? '（注：当前离线或未能获取正文全文，仅含邮件摘要）' : '';
    const prompt = `@[${wireTitle}](${mailRef}) ${shortPrompt}${snippetNote ? ` ${snippetNote}` : ''}`;
    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'user',
      action: 'message.handoff_draft',
      outcome: egress.confirmApplied ? 'confirmed' : 'ok',
      ruleSetVersion: egress.ruleSetVersion ?? null,
    });
    writeJson(res, 200, {
      prompt,
      shortPrompt,
      reference,
      truncated: egress.truncated,
      bodyHydrated,
      snippetOnly,
      ruleSetVersion: egress.ruleSetVersion,
    });
    return true;
  }

  // POST /messages/:id/read-state
  const readStateMatch = /^\/messages\/([^/]+)\/read-state$/u.exec(pathname);
  if (method === 'POST' && readStateMatch) {
    const messageId = safeDecodeParam(readStateMatch[1]);
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['isRead']));
    if (typeof body.isRead !== 'boolean') {
      throw new MailError('INVALID_INPUT', { details: { field: 'isRead' } });
    }
    const row = db.prepare(
      'SELECT message_id, folder_id, server_mid, is_read, remote_deleted_at FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row) throw new MailError('NOT_FOUND');
    const changed = (row.is_read === 1) !== body.isRead;
    const knownRemoteDeleted = typeof row.remote_deleted_at === 'string' && row.remote_deleted_at !== '';
    let remoteSynced = false;
    const nowIso = toIsoUtc(clock());
    if (row.server_mid && !knownRemoteDeleted) {
      if (
        !transport?.capabilities?.available
        || !transport.capabilities.supportsReadState
        || typeof transport.updateReadState !== 'function'
      ) {
        throw new MailError('TRANSPORT_UNAVAILABLE');
      }
      if (changed) {
        try {
          await transport.updateReadState({
            accountId,
            serverMid: row.server_mid,
            isRead: body.isRead,
          });
          remoteSynced = true;
        } catch (err) {
          if (err?.code === 'NOT_FOUND') {
            markMessageRemoteDeleted(db, { accountId, messageId, nowIso });
            bodyPrefetcher?.markRemoteDeleted?.(accountId, messageId);
            remoteSynced = false;
          } else {
            throw err;
          }
        }
      } else {
        remoteSynced = true;
      }
    }
    const result = withImmediateTransaction(db, () => {
      const upd = db.prepare(
        'UPDATE mail_message SET is_read = ?, updated_at = ? WHERE account_id = ? AND message_id = ? AND is_read != ?',
      ).run(body.isRead ? 1 : 0, nowIso, accountId, messageId, body.isRead ? 1 : 0);
      if (Number(upd.changes ?? 0) === 1) {
        const delta = body.isRead ? -1 : 1;
        db.prepare(
          `UPDATE mail_folder
           SET unread_count = CASE WHEN unread_count IS NULL THEN NULL ELSE MAX(0, unread_count + ?) END,
               updated_at = ?
           WHERE account_id = ? AND folder_id = ?`,
        ).run(delta, nowIso, accountId, row.folder_id);
      }
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: 'message.read_state',
        outcome: 'ok',
        count: body.isRead ? 1 : 0,
      });
      const folderRow = db.prepare(
        'SELECT unread_count AS unreadCount FROM mail_folder WHERE account_id = ? AND folder_id = ?',
      ).get(accountId, row.folder_id);
      return {
        id: messageId,
        isRead: body.isRead,
        folderId: row.folder_id,
        folderUnreadCount: folderRow?.unreadCount !== null && folderRow?.unreadCount !== undefined
          ? Number(folderRow.unreadCount)
          : null,
        inboxUnreadCount: queryInboxUnreadCount(db, accountId),
        remoteSynced,
      };
    });
    writeJson(res, 200, result);
    return true;
  }

  // GET /messages/:id
  const msgMatch = /^\/messages\/([^/]+)$/u.exec(pathname);
  if (method === 'GET' && msgMatch) {
    const messageId = safeDecodeParam(msgMatch[1]);
    let row = db.prepare(
      'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row) throw new MailError('NOT_FOUND');

    const existingTo = safeJsonArray(row.to_json);
    const existingCc = safeJsonArray(row.cc_json);
    const existingHeaders = safeJsonObject(row.raw_headers_whitelist_json);
    const needsAddressRepair = looksTruncatedAddressList(existingTo, existingHeaders)
      || looksTruncatedAddressList(existingCc, existingHeaders);
    let webmailOrigin = '';
    try {
      const rawUrlCfg = getMailConfig?.()?.webmailUrl;
      if (rawUrlCfg) webmailOrigin = new URL(rawUrlCfg).origin;
    } catch {
      webmailOrigin = '';
    }
    const needsBody = row.body_html_sanitized === null && row.body_text === null;
    const isRowRemoteDeleted = typeof row.remote_deleted_at === 'string' && row.remote_deleted_at !== '';
    let bodyHydrated = row.body_html_sanitized !== null || row.body_text !== null;
    let bodyUnavailableReason = null;
    let remoteDeleted = isRowRemoteDeleted;
    if (localOnly || networkOffline) {
      if (needsBody) {
        bodyUnavailableReason = isRowRemoteDeleted ? 'remote_deleted' : 'offline_uncached';
      }
    } else {
      const hydration = await hydrateMessageBodyIfNeeded({
        db,
        accountId,
        row,
        transport,
        webmailOrigin,
        forceAddressCheck: needsAddressRepair,
        forceRichUpgrade: true,
        errorPolicy: 'interactive',
        onRemoteDeleted: (acct, mid) => bodyPrefetcher?.markRemoteDeleted?.(acct, mid),
        clock,
      });
      row = hydration.row ?? row;
      bodyHydrated = hydration.bodyHydrated;
      bodyUnavailableReason = hydration.bodyUnavailableReason;
      remoteDeleted = hydration.remoteDeleted;
    }

    if (row.body_html_sanitized) {
      if (row.spam_state !== 'clean') {
        const shouldLock = row.spam_state === 'spam';
        if (
          needsSanitizedHtmlUpgrade(row.body_html_sanitized)
          || needsStrictEnforcement(row.body_html_sanitized, { spamLocked: shouldLock })
        ) {
          // Host invariant: non-clean messages NEVER serve rich HTML (clickable hrefs,
          // inline/remote image markers, or data: img CSP). Only `spam` locks body selection.
          const upgraded = upgradeSanitizedEmailHtml(row.body_html_sanitized, {
            spamLocked: shouldLock,
            markV3: true,
          });
          const nowIso = toIsoUtc(clock());
          db.prepare(
            `UPDATE mail_message
             SET body_html_sanitized = ?, updated_at = ?
             WHERE account_id = ? AND message_id = ?`,
          ).run(upgraded, nowIso, accountId, messageId);
          row = { ...row, body_html_sanitized: upgraded, updated_at: nowIso };
        }
      } else if (needsSanitizedHtmlUpgrade(row.body_html_sanitized)) {
        // Offline compatibility view for clean cached mail: never lock body
        // interaction and do not persist v3 marker so the next online read refreshes rich HTML.
        const compatHtml = upgradeSanitizedEmailHtml(row.body_html_sanitized, { spamLocked: false });
        row = { ...row, body_html_sanitized: compatHtml };
      }
    }

    const triageRow = db.prepare(
      'SELECT priority, priority_source AS prioritySource, triage_state AS triageState, snooze_until AS snoozeUntil, undo_expires_at AS undoExpiresAt FROM mail_triage WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);

    const repliedIds = computeRepliedMessageIds(db, accountId, [{
      id: row.message_id,
      threadId: row.thread_id,
      direction: row.direction,
      receivedAt: row.received_at,
    }]);
    const recall = row.direction === 'outbound'
      ? getLatestRecallForMessage(db, { accountId, messageId: row.message_id })
      : null;
    const bodyView = row.body_html_sanitized
      ? { kind: 'html', sanitizedHtml: row.body_html_sanitized }
      : {
        kind: 'text',
        text: row.body_text !== null
          ? row.body_text
          : ((bodyUnavailableReason === 'remote_deleted' || bodyUnavailableReason === 'offline_uncached') ? (row.snippet ?? '') : ''),
      };
    const cleanAttachments = sanitizeAttachmentList(safeJsonArray(row.attachments_json));
    const isRemoteDeleted = remoteDeleted || (typeof row.remote_deleted_at === 'string' && row.remote_deleted_at !== '');
    if (attachmentStore && row.spam_state === 'clean' && cleanAttachments.length > 0 && !isRemoteDeleted && !localOnly && !networkOffline) {
      attachmentStore.scheduleRegisterMessageAttachments({
        accountId,
        messageId: row.message_id,
        spamState: row.spam_state,
        attachments: cleanAttachments,
      });
    }
    const enrichedAttachments = attachmentStore && row.spam_state === 'clean'
      ? attachmentStore.getMessageAttachmentsWithCache({
        accountId,
        messageId: row.message_id,
        attachments: cleanAttachments,
      })
      : cleanAttachments;
    const folderRow = db.prepare(
      'SELECT display_name FROM mail_folder WHERE account_id = ? AND folder_id = ?',
    ).get(accountId, row.folder_id);
    writeJson(res, 200, {
      id: row.message_id,
      folderId: row.folder_id,
      folderName: folderRow?.display_name ?? null,
      spamState: row.spam_state,
      direction: row.direction ?? 'inbound',
      isRead: row.is_read === 1,
      headersWhitelist: safeJsonObject(row.raw_headers_whitelist_json),
      from: { name: row.from_name ?? '', email: row.from_addr ?? '' },
      to: safeJsonArray(row.to_json),
      cc: safeJsonArray(row.cc_json),
      subject: row.subject,
      receivedAt: row.received_at,
      bodyView,
      bodyHydrated,
      bodyUnavailableReason,
      hasAttachment: Number(row.has_attachment ?? 0) === 1,
      attachments: enrichedAttachments,
      priority: triageRow?.priority ?? 'P2',
      prioritySource: triageRow?.prioritySource ?? (row.spam_state === 'spam' ? 'spam' : 'system_default'),
      triageState: triageRow?.triageState ?? 'open',
      snoozeUntil: triageRow?.snoozeUntil ?? null,
      undoExpiresAt: triageRow?.undoExpiresAt ?? null,
      threadId: row.thread_id ?? null,
      replied: repliedIds.has(row.message_id),
      recall,
    });
    return true;
  }

  return false;
}
