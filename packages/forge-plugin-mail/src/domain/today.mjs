/**
 * Aggregated Today Focus 3-view snapshot (`今天` / `等待中` / `持续跟进`) combining
 * P0/P1 clean mail with replied signals, mutually-exclusive todo buckets,
 * pending send confirmations, outbound commitment receipts, latest priority receipt,
 * and deterministic briefing signals (`CORP-DSH-DESIGN-040D §2`).
 */
import { buildDeterministicBriefing } from './briefing-prep.mjs';
import { cstTodayDate, listCommitments } from './commitments.mjs';
import { getLatestRecalcReceipt } from './priority-rules.mjs';
import { listTodos } from './todos.mjs';
import { queryInboxUnreadStats } from './unread.mjs';

export function computeRepliedMessageIds(db, accountId, rows) {
  const candidates = rows.filter((r) => r && r.direction !== 'outbound' && r.threadId);
  if (candidates.length === 0) return new Set();
  const threadIds = [...new Set(candidates.map((r) => r.threadId))];
  const placeholders = threadIds.map(() => '?').join(',');
  const outRows = db.prepare(
    `SELECT thread_id AS threadId, MAX(received_at) AS latestOutboundAt
     FROM mail_message
     WHERE account_id = ?
       AND direction = 'outbound'
       AND spam_state = 'clean'
       AND thread_id IN (${placeholders})
     GROUP BY thread_id`,
  ).all(accountId, ...threadIds);
  const latestMap = new Map(outRows.map((o) => [o.threadId, String(o.latestOutboundAt ?? '')]));
  const repliedSet = new Set();
  for (const row of candidates) {
    const latestOut = latestMap.get(row.threadId);
    if (latestOut && latestOut >= String(row.receivedAt ?? '')) {
      repliedSet.add(row.id);
    }
  }
  return repliedSet;
}

export function buildTodaySnapshot(db, { accountId, nowMs = Date.now() }) {
  const nowIso = new Date(nowMs).toISOString();
  const todayDate = cstTodayDate(nowMs);

  const unreadStats = queryInboxUnreadStats(db, accountId);
  const inboxUnread = unreadStats.inboxUnread;
  const unreadClean = inboxUnread;

  const snoozedCount = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_triage WHERE account_id = ? AND triage_state = 'snoozed'",
  ).get(accountId)?.c ?? 0);

  const openTodos = listTodos(db, { accountId, status: 'open', limit: 200 });
  const openTodoCount = openTodos.length;

  const pendingConfRows = db.prepare(
    `SELECT confirmation_id AS confirmationId, draft_id AS draftId, expires_at AS expiresAt, challenges_json AS challengesJson
     FROM mail_send_confirmation
     WHERE account_id = ? AND state = 'valid' AND expires_at > ?
     ORDER BY expires_at ASC
     LIMIT 10`,
  ).all(accountId, nowIso);
  const pendingConfirmations = pendingConfRows.map((r) => {
    let challengeCount = 0;
    try {
      const parsed = JSON.parse(String(r.challengesJson ?? '[]'));
      if (Array.isArray(parsed)) challengeCount = parsed.length;
    } catch {
      challengeCount = 0;
    }
    return {
      confirmationId: r.confirmationId,
      draftId: r.draftId,
      expiresAt: r.expiresAt,
      challengeCount,
    };
  });

  const activeJobs = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_send_job WHERE account_id = ? AND state IN ('pending_undo', 'ready', 'sending', 'sent_unknown')",
  ).get(accountId)?.c ?? 0);

  const rawFocus = db.prepare(
    `SELECT m.message_id AS id, m.folder_id AS folderId, m.thread_id AS threadId, m.direction,
            m.subject, m.from_name AS fromName, m.from_addr AS fromAddr,
            m.snippet, m.received_at AS receivedAt, m.is_read AS isRead,
            COALESCE(t.priority, 'P2') AS priority,
            COALESCE(t.triage_state, 'open') AS triageState
     FROM mail_message m
     LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
     WHERE m.account_id = ?
       AND m.spam_state = 'clean'
       AND m.direction = 'inbound'
       AND COALESCE(t.triage_state, 'open') = 'open'
       AND COALESCE(t.priority, 'P2') IN ('P0', 'P1')
     ORDER BY CASE COALESCE(t.priority, 'P2') WHEN 'P0' THEN 0 ELSE 1 END,
              m.is_read ASC,
              m.received_at DESC
     LIMIT 10`,
  ).all(accountId);
  const repliedIds = computeRepliedMessageIds(db, accountId, rawFocus);

  const focusMessages = rawFocus.map((r) => ({
    id: r.id,
    folderId: r.folderId,
    subject: r.subject,
    from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
    snippet: r.snippet ?? '',
    receivedAt: r.receivedAt,
    isRead: r.isRead === 1,
    priority: r.priority,
    triageState: r.triageState,
    replied: repliedIds.has(r.id),
  }));

  const rawUnreadFallback = db.prepare(
    `SELECT m.message_id AS id, m.folder_id AS folderId, m.thread_id AS threadId, m.direction,
            m.subject, m.from_name AS fromName, m.from_addr AS fromAddr,
            m.snippet, m.received_at AS receivedAt, m.is_read AS isRead,
            COALESCE(t.priority, 'P2') AS priority,
            COALESCE(t.triage_state, 'open') AS triageState
     FROM mail_message m
     LEFT JOIN mail_folder f ON f.account_id = m.account_id AND f.folder_id = m.folder_id
     LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
     WHERE m.account_id = ?
       AND m.spam_state = 'clean'
       AND m.direction = 'inbound'
       AND m.is_read = 0
       AND (f.role = 'inbox' OR f.folder_id IS NULL)
       AND COALESCE(t.triage_state, 'open') = 'open'
     ORDER BY CASE COALESCE(t.priority, 'P2') WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END,
              m.received_at DESC
     LIMIT 16`,
  ).all(accountId);
  const focusIdSet = new Set(focusMessages.map((m) => m.id));
  const filteredUnreadFallback = rawUnreadFallback.filter((r) => !focusIdSet.has(r.id)).slice(0, 6);
  const unreadFallbackRepliedIds = computeRepliedMessageIds(db, accountId, filteredUnreadFallback);
  const todayUnreadMessages = filteredUnreadFallback.map((r) => ({
    id: r.id,
    folderId: r.folderId,
    subject: r.subject,
    from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
    snippet: r.snippet ?? '',
    receivedAt: r.receivedAt,
    isRead: r.isRead === 1,
    priority: r.priority,
    triageState: r.triageState,
    replied: unreadFallbackRepliedIds.has(r.id),
  }));

  // 3 mutually exclusive todo buckets (040D §2.1).
  const todayTodos = [];
  const waitingTodos = [];
  const followingTodos = [];
  for (const todo of openTodos) {
    const isSnoozedFuture = Boolean(todo.snoozedUntil && todo.snoozedUntil > nowIso);
    if (todo.lifecycleBucket === 'waiting') {
      waitingTodos.push(todo);
    } else if (
      !isSnoozedFuture && (
        (todo.dueDate && todo.dueDate <= todayDate)
        || todo.plannedFor === todayDate
        || (todo.snoozedUntil && todo.snoozedUntil <= nowIso)
      )
    ) {
      todayTodos.push(todo);
    } else {
      followingTodos.push(todo);
    }
  }

  const outstandingCommitments = listCommitments(db, { accountId, status: 'outstanding', nowMs });
  const urgentCommitments = outstandingCommitments.filter((c) =>
    c.reminderTier === 'overdue'
    || c.reminderTier === 'due_today'
    || c.reminderTier === 'd1'
    || c.reminderTier === 'd3'
    || c.reminderTier === 'd7',
  );

  const briefing = buildDeterministicBriefing(db, { accountId, sinceHours: 24, nowMs });

  const completedTodayRow = db.prepare(
    `SELECT COUNT(*) AS cnt
     FROM mail_todo
     WHERE account_id = ? AND status = 'done' AND substr(updated_at, 1, 10) = ?`,
  ).get(accountId, todayDate);
  const completedTodayCount = Number(completedTodayRow?.cnt ?? 0);

  return {
    generatedAt: nowIso,
    todayDate,
    counts: {
      inboxUnread,
      unreadClean,
      cachedInboxUnread: unreadStats.cachedInboxUnread,
      inboxHasMore: unreadStats.inboxHasMore,
      snoozedCount,
      openTodoCount,
      waitingTodoCount: waitingTodos.length,
      followingTodoCount: followingTodos.length,
      todayTodoCount: todayTodos.length,
      completedTodayCount,
      pendingSends: pendingConfirmations.length + activeJobs,
      outstandingCommitments: outstandingCommitments.length,
    },
    focusMessages,
    todayUnreadMessages,
    dueTodos: openTodos.slice(0, 8),
    pendingConfirmations,
    outstandingCommitments,
    views: {
      today: {
        focusMessages,
        unreadFallback: todayUnreadMessages,
        todos: todayTodos,
        urgentCommitments,
        pendingConfirmations,
      },
      waiting: {
        todos: waitingTodos,
        commitments: outstandingCommitments,
      },
      following: {
        todos: followingTodos,
      },
    },
    latestRecalcReceipt: getLatestRecalcReceipt(db, accountId),
    briefingSummary: {
      headline: briefing.headline,
      emptyWindow: briefing.emptyWindow,
      counts: briefing.counts,
      signals: briefing.signals,
    },
  };
}
