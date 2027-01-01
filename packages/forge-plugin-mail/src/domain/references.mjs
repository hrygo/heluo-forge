/**
 * Account-scoped `@` conversation reference search & submit-time fail-closed
 * DLP serialization (`DESIGN.md` / Stitch F17 & F20).
 *
 * Security invariants:
 * - Only `spam_state = 'clean'` emails, `status = 'open'` todos (excluding any
 *   non-clean source message), and `status = 'confirmed'` knowledge cards are
 *   searchable or serializable.
 * - Cross-account lookups uniformly return `404 NOT_FOUND`.
 * - Submit-time serialization ALWAYS runs `evaluateContextEgress` (fail-closed
 *   `ctx.policy.scanContent` with `confirmDlp: false`) and records a closed-set
 *   zero-body audit event.
 */
import { toIsoUtc } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';
import { evaluateContextEgress, stripBidiControls } from './context-egress.mjs';
import { extractPlainTextFromHtml } from './html-sanitizer.mjs';
import { hydrateMessageBodyIfNeeded } from './message-hydration.mjs';
import { escapeSqlLike, normalizeSearchText } from './search.mjs';

export const MAIL_REF_PREFIX = 'forge-mail:';

const VALID_KINDS = new Set(['all', 'message', 'todo', 'knowledge']);
const REF_PATTERN = /^forge-mail:(msg|todo|knowledge):([A-Za-z0-9._:@/-]{1,200})$/u;

const PRIORITY_BADGE_LABELS = Object.freeze({
  P0: '紧急',
  P1: '重要',
  P2: '普通',
});

/**
 * Parse a wire reference identifier (`forge-mail:<msg|todo|knowledge>:<id>`).
 */
export function parseMailReference(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = REF_PATTERN.exec(trimmed);
  if (!match) return null;
  const rawKind = match[1];
  const id = match[2];
  return {
    ref: trimmed,
    kind: rawKind === 'msg' ? 'message' : rawKind,
    wireKind: rawKind,
    id,
  };
}

function formatIsoShort(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

function todayYmd(nowMs) {
  const dt = new Date(nowMs + 8 * 3600_000);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Search referenceable clean messages, open todos, and confirmed knowledge cards.
 */
export function searchMailReferences(db, {
  accountId,
  q = '',
  kind = 'all',
  limit = 12,
  clock = () => Date.now(),
} = {}) {
  const normalizedKind = typeof kind === 'string' && kind.trim() ? kind.trim().toLowerCase() : 'all';
  if (!VALID_KINDS.has(normalizedKind)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'kind' } });
  }
  const safeLimit = Math.min(20, Math.max(1, Math.trunc(Number(limit) || 12)));
  const cleanQuery = normalizeSearchText(q);
  const likePattern = cleanQuery ? `%${escapeSqlLike(cleanQuery)}%` : null;
  const today = todayYmd(clock());

  const messageCap = normalizedKind === 'message' ? safeLimit : Math.max(4, Math.ceil(safeLimit * 0.55));
  const todoCap = normalizedKind === 'todo' ? safeLimit : Math.max(2, Math.floor(safeLimit * 0.25));
  const knowledgeCap = normalizedKind === 'knowledge' ? safeLimit : Math.max(2, safeLimit - messageCap - todoCap);

  const items = [];

  if (normalizedKind === 'all' || normalizedKind === 'message') {
    const params = [accountId];
    let queryClause = '';
    if (likePattern) {
      queryClause = `AND (
        COALESCE(m.subject, '') LIKE ? ESCAPE '\\'
        OR COALESCE(m.from_name, '') LIKE ? ESCAPE '\\'
        OR COALESCE(m.from_addr, '') LIKE ? ESCAPE '\\'
        OR COALESCE(m.snippet, '') LIKE ? ESCAPE '\\'
      )`;
      params.push(likePattern, likePattern, likePattern, likePattern);
    }
    params.push(messageCap);
    const rows = db.prepare(
      `SELECT m.message_id, m.folder_id, m.subject, m.from_name, m.from_addr,
              m.received_at, m.has_attachment, m.is_read,
              COALESCE(t.priority, 'P2') AS priority,
              COALESCE(f.display_name, '') AS folder_name
       FROM mail_message m
       LEFT JOIN mail_triage t
         ON t.account_id = m.account_id AND t.message_id = m.message_id
       LEFT JOIN mail_folder f
         ON f.account_id = m.account_id AND f.folder_id = m.folder_id
       WHERE m.account_id = ?
         AND m.spam_state = 'clean'
         AND COALESCE(t.triage_state, 'open') != 'archived'
         ${queryClause}
       ORDER BY
         CASE COALESCE(t.priority, 'P2') WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END,
         m.received_at DESC
       LIMIT ?`,
    ).all(...params);

    for (const row of rows) {
      const sender = String(row.from_name || row.from_addr || '未知发件人').trim();
      const prio = PRIORITY_BADGE_LABELS[row.priority] ?? '普通';
      const metaParts = [formatIsoShort(row.received_at)];
      if (Number(row.has_attachment ?? 0) === 1) metaParts.push('含附件');
      if (row.folder_name) metaParts.push(String(row.folder_name));
      items.push({
        ref: `${MAIL_REF_PREFIX}msg:${row.message_id}`,
        kind: 'message',
        id: row.message_id,
        folderId: row.folder_id,
        title: String(row.subject || '（无主题）'),
        subtitle: sender,
        badge: prio === '普通' ? '邮件' : prio,
        categoryLabel: '邮件',
        meta: metaParts.filter(Boolean).join(' · '),
        hasAttachment: Number(row.has_attachment ?? 0) === 1,
        spamState: 'clean',
      });
    }
  }

  if (normalizedKind === 'all' || normalizedKind === 'todo') {
    const params = [accountId];
    let queryClause = '';
    if (likePattern) {
      queryClause = `AND (
        COALESCE(t.title, '') LIKE ? ESCAPE '\\'
        OR COALESCE(t.waiting_on, '') LIKE ? ESCAPE '\\'
        OR COALESCE(m.subject, '') LIKE ? ESCAPE '\\'
      )`;
      params.push(likePattern, likePattern, likePattern);
    }
    params.push(today, todoCap);
    const rows = db.prepare(
      `SELECT t.todo_id, t.title, t.due_date, t.priority, t.lifecycle_bucket,
              t.message_id, m.folder_id AS message_folder_id, m.subject AS message_subject
       FROM mail_todo t
       LEFT JOIN mail_message m
         ON m.account_id = t.account_id AND m.message_id = t.message_id
       WHERE t.account_id = ?
         AND t.status = 'open'
         AND (t.message_id IS NULL OR m.spam_state = 'clean')
         ${queryClause}
       ORDER BY
         CASE WHEN t.due_date IS NOT NULL AND t.due_date < ? THEN 0 ELSE 1 END,
         CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
         CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END,
         t.due_date ASC,
         t.updated_at DESC
       LIMIT ?`,
    ).all(...params);

    for (const row of rows) {
      const overdue = Boolean(row.due_date && row.due_date < today);
      const dueLabel = row.due_date
        ? (overdue ? `已逾期 · ${row.due_date}` : `截止 ${row.due_date}`)
        : '未设截止日';
      items.push({
        ref: `${MAIL_REF_PREFIX}todo:${row.todo_id}`,
        kind: 'todo',
        id: row.todo_id,
        ...(row.message_folder_id ? { folderId: row.message_folder_id } : {}),
        title: String(row.title || '未命名待办'),
        subtitle: row.message_subject ? `关联邮件：${row.message_subject}` : '关联邮件待办',
        badge: overdue ? '逾期' : '待办',
        categoryLabel: '待办',
        meta: dueLabel,
        spamState: 'clean',
      });
    }
  }

  if (normalizedKind === 'all' || normalizedKind === 'knowledge') {
    const params = [accountId];
    let queryClause = '';
    if (likePattern) {
      queryClause = `AND (
        COALESCE(k.title, '') LIKE ? ESCAPE '\\'
        OR COALESCE(k.summary, '') LIKE ? ESCAPE '\\'
        OR COALESCE(k.tags_json, '') LIKE ? ESCAPE '\\'
      )`;
      params.push(likePattern, likePattern, likePattern);
    }
    params.push(knowledgeCap);
    const rows = db.prepare(
      `SELECT k.card_id, k.title, k.summary, k.kind, k.source_message_id,
              m.subject AS source_subject, m.folder_id AS source_folder_id
       FROM mail_knowledge_card k
       LEFT JOIN mail_message m
         ON m.account_id = k.account_id AND m.message_id = k.source_message_id
       WHERE k.account_id = ?
         AND k.status = 'confirmed'
         AND (k.source_message_id IS NULL OR m.spam_state = 'clean')
         ${queryClause}
       ORDER BY k.updated_at DESC, k.card_id DESC
       LIMIT ?`,
    ).all(...params);

    for (const row of rows) {
      items.push({
        ref: `${MAIL_REF_PREFIX}knowledge:${row.card_id}`,
        kind: 'knowledge',
        id: row.card_id,
        ...(row.source_folder_id ? { folderId: row.source_folder_id } : {}),
        title: String(row.title || '未命名知识'),
        subtitle: row.source_subject ? `来源：${row.source_subject}` : '已确认知识',
        badge: '已确认知识',
        categoryLabel: '知识',
        meta: String(row.summary || '').slice(0, 60),
        spamState: 'clean',
      });
    }
  }

  return items.slice(0, safeLimit);
}

/**
 * Resolve and DLP-scan one `@` mail reference right before conversation submission.
 * Always fails closed on DLP block, DLP confirmation requirement, or scanner outage.
 */
export async function serializeMailReference({
  db,
  accountId,
  ref,
  transport = null,
  localOnly = false,
  networkOffline = false,
  getMailConfig = () => null,
  getPolicy = () => null,
  bodyPrefetcher = null,
  handoffConfirmGrants = null,
  connectionSeq = null,
  clock = () => Date.now(),
}) {
  const parsed = parseMailReference(ref);
  if (!parsed) {
    throw new MailError('INVALID_INPUT', { details: { field: 'ref' } });
  }

  let title = '';
  let entries = [];
  let kindHeader = '';

  if (parsed.kind === 'message') {
    let row = db.prepare(
      'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, parsed.id);
    if (!row) throw new MailError('NOT_FOUND');
    if (row.spam_state !== 'clean') {
      throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
    }
    if (!localOnly && !networkOffline) {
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
        errorPolicy: 'best-effort',
        onRemoteDeleted: (acct, mid) => bodyPrefetcher?.markRemoteDeleted?.(acct, mid),
        clock,
      });
      row = hydration.row ?? row;
      if (row.spam_state !== 'clean') {
        throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
      }
    }
    const plainBody = row.body_text
      || (row.body_html_sanitized ? extractPlainTextFromHtml(row.body_html_sanitized) : row.snippet)
      || '';
    title = String(row.subject || '（无主题）');
    kindHeader = '[引用邮件]';
    entries = [{
      id: row.message_id,
      spamState: row.spam_state,
      subject: row.subject,
      from: row.from_name ? `${row.from_name} <${row.from_addr ?? ''}>` : (row.from_addr ?? ''),
      receivedAt: row.received_at,
      text: plainBody,
    }];
  } else if (parsed.kind === 'todo') {
    const row = db.prepare(
      `SELECT t.*, m.subject AS message_subject, m.spam_state AS message_spam_state
       FROM mail_todo t
       LEFT JOIN mail_message m
         ON m.account_id = t.account_id AND m.message_id = t.message_id
       WHERE t.account_id = ? AND t.todo_id = ?`,
    ).get(accountId, parsed.id);
    if (!row) throw new MailError('NOT_FOUND');
    if (row.message_id && row.message_spam_state && row.message_spam_state !== 'clean') {
      throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
    }
    title = String(row.title || '未命名待办');
    kindHeader = '[引用邮件待办]';
    const detailLines = [
      `状态：${row.status === 'open' ? '待处理' : row.status === 'done' ? '已完成' : '已忽略'}`,
      row.due_date ? `截止日期：${row.due_date}` : '',
      row.waiting_on ? `等待对象：${row.waiting_on}` : '',
      row.message_subject ? `原邮件主题：${row.message_subject}` : '',
    ].filter(Boolean).join('\n');
    entries = [{
      id: row.todo_id,
      spamState: 'clean',
      subject: title,
      text: detailLines || title,
    }];
  } else if (parsed.kind === 'knowledge') {
    const row = db.prepare(
      `SELECT k.*, m.subject AS source_subject, m.spam_state AS source_spam_state
       FROM mail_knowledge_card k
       LEFT JOIN mail_message m
         ON m.account_id = k.account_id AND m.message_id = k.source_message_id
       WHERE k.account_id = ? AND k.card_id = ?`,
    ).get(accountId, parsed.id);
    if (!row || row.status !== 'confirmed') throw new MailError('NOT_FOUND');
    if (row.source_message_id && row.source_spam_state && row.source_spam_state !== 'clean') {
      throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
    }
    title = String(row.title || '未命名知识');
    kindHeader = '[引用已确认邮件知识]';
    const bodyParts = [
      row.summary ? String(row.summary) : '',
      row.source_subject ? `来源邮件：${row.source_subject}` : '',
    ].filter(Boolean).join('\n\n');
    entries = [{
      id: row.card_id,
      spamState: 'clean',
      subject: title,
      text: bodyParts || title,
    }];
  }

  const confirmDlp = Boolean(
    parsed.kind === 'message'
    && handoffConfirmGrants?.isGranted({ accountId, messageId: parsed.id, connectionSeq }),
  );
  const egress = evaluateContextEgress({
    policy: typeof getPolicy === 'function' ? getPolicy() : null,
    entries,
    confirmDlp,
  });
  if (!egress.allowed) {
    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'user',
      action: 'reference.serialize',
      outcome: 'blocked',
      code: egress.code,
      ruleSetVersion: egress.ruleSetVersion ?? null,
    });
    throw new MailError(egress.code, {
      details: {
        reason: egress.reason ?? null,
        hitCodes: egress.hitCodes,
        confirmFindings: egress.confirmFindings,
      },
    });
  }

  appendAuditEvent(db, {
    at: toIsoUtc(clock()),
    accountId,
    actorEvent: 'user',
    action: 'reference.serialize',
    outcome: 'ok',
    ruleSetVersion: egress.ruleSetVersion ?? null,
  });

  const wireTitle = stripBidiControls(title).replace(/[\r\n]+/gu, ' ').replace(/\[/gu, '(').replace(/\]/gu, ')').trim().slice(0, 120) || '小原邮件引用';
  const safeBody = String(egress.text ?? '')
    .replace(/\[\/forge-mail\]/giu, '[/forge-mail ]')
    .replace(/@\[/gu, '@\u200B[');
  const formattedText = `@[${wireTitle}](${parsed.ref})\n${kindHeader}\n${safeBody}${egress.truncated ? '\n（内容已按安全预算截断）' : ''}\n[/forge-mail]`;
  return {
    ref: parsed.ref,
    kind: parsed.kind,
    id: parsed.id,
    title,
    text: formattedText,
    truncated: egress.truncated,
    ruleSetVersion: egress.ruleSetVersion ?? null,
  };
}
