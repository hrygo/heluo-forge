/**
 * Aggregated Today Focus snapshot combining P0/P1 clean mail, active todos,
 * snoozed/unread/send-job counts, latest priority receipt, and deterministic briefing signals.
 */
import { buildDeterministicBriefing } from './briefing-prep.mjs';
import { getLatestRecalcReceipt } from './priority-rules.mjs';
import { listTodos } from './todos.mjs';

export function buildTodaySnapshot(db, { accountId, nowMs = Date.now() }) {
  const nowIso = new Date(nowMs).toISOString();
  const unreadClean = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_message WHERE account_id = ? AND spam_state = 'clean' AND is_read = 0",
  ).get(accountId)?.c ?? 0);

  const snoozedCount = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_triage WHERE account_id = ? AND triage_state = 'snoozed'",
  ).get(accountId)?.c ?? 0);

  const openTodoCount = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_todo WHERE account_id = ? AND status = 'open'",
  ).get(accountId)?.c ?? 0);

  const pendingConfirmations = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_send_confirmation WHERE account_id = ? AND state = 'valid' AND expires_at > ?",
  ).get(accountId, nowIso)?.c ?? 0);

  const activeJobs = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_send_job WHERE account_id = ? AND state IN ('pending_undo', 'ready', 'sending', 'sent_unknown')",
  ).get(accountId)?.c ?? 0);

  const focusMessages = db.prepare(
    `SELECT m.message_id AS id, m.folder_id AS folderId, m.subject,
            m.from_name AS fromName, m.from_addr AS fromAddr,
            m.snippet, m.received_at AS receivedAt, m.is_read AS isRead,
            COALESCE(t.priority, 'P2') AS priority,
            COALESCE(t.triage_state, 'open') AS triageState
     FROM mail_message m
     LEFT JOIN mail_triage t ON t.account_id = m.account_id AND t.message_id = m.message_id
     WHERE m.account_id = ?
       AND m.spam_state = 'clean'
       AND COALESCE(t.triage_state, 'open') = 'open'
       AND COALESCE(t.priority, 'P2') IN ('P0', 'P1')
     ORDER BY CASE COALESCE(t.priority, 'P2') WHEN 'P0' THEN 0 ELSE 1 END,
              m.is_read ASC,
              m.received_at DESC
     LIMIT 10`,
  ).all(accountId).map((r) => ({
    id: r.id,
    folderId: r.folderId,
    subject: r.subject,
    from: { name: r.fromName ?? '', email: r.fromAddr ?? '' },
    snippet: r.snippet ?? '',
    receivedAt: r.receivedAt,
    isRead: r.isRead === 1,
    priority: r.priority,
    triageState: r.triageState,
  }));

  const dueTodos = listTodos(db, { accountId, status: 'open', limit: 8 });
  const briefing = buildDeterministicBriefing(db, { accountId, sinceHours: 24, nowMs });

  return {
    generatedAt: nowIso,
    counts: {
      unreadClean,
      snoozedCount,
      openTodoCount,
      pendingSends: pendingConfirmations + activeJobs,
    },
    focusMessages,
    dueTodos,
    latestRecalcReceipt: getLatestRecalcReceipt(db, accountId),
    briefingSummary: {
      headline: briefing.headline,
      emptyWindow: briefing.emptyWindow,
      counts: briefing.counts,
      signals: briefing.signals,
    },
  };
}
