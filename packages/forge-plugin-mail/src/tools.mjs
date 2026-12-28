/**
 * 7 read-only DSH native tools for `@heluo/forge-plugin-mail`.
 *
 * Security & UX invariants:
 *   1. Strictly read-only: zero send, draft-write, approve, recall, delete, or OAB bulk-export tools.
 *   2. Live IAM verification precedes every call (fail-closed `IAM_DENIED`).
 *   3. Zero-prerequisite onboarding: when the user mentions mail before logging in,
 *      tools immediately return `{ ok: false, status: 'needs_user_action', ... }` and a
 *      replay-safe `presentationMeta` (`kind: 'mail-auth-required'`) so the chat UI renders
 *      a one-click login card pre-bound to the IAM-matched corporate email.
 *   4. `forge_mail_read_context` enforces `ContextEgressGate` (`spam_state === 'clean'`,
 *      Bidi stripping, 16384 UTF-16 budget, `ctx.policy.scanContent` fail-closed).
 */
import { buildDeterministicBriefing } from './domain/briefing-prep.mjs';
import { evaluateContextEgress } from './domain/context-egress.mjs';
import { extractPlainTextFromHtml } from './domain/html-sanitizer.mjs';
import { listKnowledgeCards } from './domain/knowledge.mjs';
import { listPriorityRules } from './domain/priority-rules.mjs';
import { unifiedSearch } from './domain/search.mjs';
import { listTodos } from './domain/todos.mjs';
import { buildTodaySnapshot } from './domain/today.mjs';
import { getMessageThread } from './domain/triage.mjs';

export const MAIL_TOOL_NAMES = Object.freeze([
  'forge_mail_status',
  'forge_mail_today',
  'forge_mail_search',
  'forge_mail_read_context',
  'forge_mail_briefing',
  'forge_mail_todos',
  'forge_mail_knowledge',
]);

const OUTPUT_SCHEMA = Object.freeze({ type: 'object' });
const PREVIEW_LIMIT = 5;

function renderOutput(_args, value) {
  if (Array.isArray(value?.content)) return value.content;
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

function webmailHostOf(getMailConfig) {
  try {
    const cfg = getMailConfig?.();
    if (!cfg?.webmailUrl) return '';
    return new URL(cfg.webmailUrl).host;
  } catch {
    return '';
  }
}

function buildAuthRequiredResult({ auth, identity, webmailHost }) {
  const state = auth?.state ?? 'needs-login';
  const reason = auth?.reason ?? 'initial';
  const email = identity?.canonicalEmail ?? auth?.email ?? null;
  let code = 'MAIL_NOT_LOGGED_IN';
  let canStartAuth = true;
  let message = '企业邮箱尚未连接；界面已在回答下方展示「连接小原邮件」一键登录引导卡，请点击卡片完成登录，登录后即可继续处理你的邮件需求，无需手工配置服务器地址。';

  if (reason === 'session-expired') {
    code = 'SESSION_EXPIRED';
    message = '企业邮箱登录态已过期；请点击回答下方的登录引导卡重新验证，完成后继续处理你的邮件需求。';
  } else if (state === 'unavailable' && reason === 'account-mismatch') {
    code = 'MAIL_ACCOUNT_MISMATCH';
    message = '当前企业账号与已登录邮箱归属不一致；请点击回答下方的引导卡重新登录企业邮箱。';
  } else if (state === 'authorizing') {
    code = 'MAIL_AUTHORIZING';
    canStartAuth = false;
    message = '正在等待企业邮箱登录窗完成验证；完成后点击卡片中的「继续刚才的邮件查询」即可。';
  } else if (state === 'unavailable') {
    code = 'MAIL_UNAVAILABLE';
    canStartAuth = false;
    message = '企业邮箱连接服务暂不可用，请稍后重试或联系管理员核对企业配置。';
  }

  return {
    ok: false,
    status: 'needs_user_action',
    code,
    reason,
    email,
    webmailHost,
    canStartAuth,
    message,
  };
}

function authMetaOf(value) {
  if (!value || value.ok !== false) return null;
  if (value.status === 'needs_user_action') {
    return {
      kind: 'mail-auth-required',
      code: String(value.code ?? 'MAIL_NOT_LOGGED_IN'),
      reason: String(value.reason ?? 'initial'),
      email: value.email ? String(value.email) : null,
      webmailHost: String(value.webmailHost ?? ''),
      canStartAuth: value.canStartAuth === true,
      message: String(value.message ?? ''),
    };
  }
  return {
    kind: 'mail-error',
    code: String(value.code ?? 'MAIL_ERROR'),
    message: String(value.message ?? '操作未完成'),
  };
}

function queryQuickCounts(db, accountId, nowIso) {
  const unreadClean = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_message WHERE account_id = ? AND spam_state = 'clean' AND is_read = 0",
  ).get(accountId)?.c ?? 0);
  const activeDrafts = Number(db.prepare(
    `SELECT COUNT(*) AS c FROM mail_draft d
     WHERE d.account_id = ? AND d.state = 'active'
       AND NOT EXISTS (
         SELECT 1 FROM mail_send_job j
         WHERE j.account_id = d.account_id AND j.draft_id = d.draft_id
           AND j.state IN ('pending_undo', 'ready', 'sending', 'sent', 'failed_known', 'sent_unknown')
       )`,
  ).get(accountId)?.c ?? 0);
  const pendingSends = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_send_job WHERE account_id = ? AND state IN ('pending_undo', 'ready', 'sending', 'sent_unknown')",
  ).get(accountId)?.c ?? 0) + Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_send_confirmation WHERE account_id = ? AND state = 'valid' AND expires_at > ?",
  ).get(accountId, nowIso)?.c ?? 0);
  return { unreadClean, activeDrafts, pendingSends };
}

/**
 * Construct the 7 read-only DSH native mail tool definitions.
 */
export function buildMailTools({
  db,
  authController,
  resolveIdentity,
  getPolicy,
  getMailConfig,
  ensureBinding,
  clock = () => Date.now(),
}) {
  function gateAccess() {
    const identity = resolveIdentity();
    if (!identity?.ok) {
      return {
        ok: false,
        envelope: {
          ok: false,
          status: 'blocked',
          code: 'IAM_DENIED',
          message: '请先登录企业账号后再使用小原邮件。',
        },
      };
    }
    const auth = authController.getAuthSnapshot(identity);
    const webmailHost = webmailHostOf(getMailConfig);
    if (auth.state !== 'connected') {
      return {
        ok: false,
        envelope: buildAuthRequiredResult({ auth, identity, webmailHost }),
      };
    }
    const accountId = ensureBinding(identity);
    return { ok: true, identity, auth, accountId, webmailHost };
  }

  return [
    {
      name: 'forge_mail_status',
      description: 'Read XiaoYuan Mail connection state, IAM-matched enterprise email, unread count, draft count, and pending send count. Call this directly whenever the user asks about mail connection or before handling mail requests if status is unknown; if not signed in, the UI displays a one-click login onboarding card.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => authMetaOf(value) ?? {
          kind: 'mail-status',
          connected: true,
          email: String(value.email ?? ''),
          webmailHost: String(value.webmailHost ?? ''),
          unreadClean: Number(value.counts?.unreadClean ?? 0),
          activeDrafts: Number(value.counts?.activeDrafts ?? 0),
          pendingSends: Number(value.counts?.pendingSends ?? 0),
        },
      },
      async execute() {
        const access = gateAccess();
        if (!access.ok) return access.envelope;
        const counts = queryQuickCounts(db, access.accountId, new Date(clock()).toISOString());
        return {
          ok: true,
          connected: true,
          email: access.identity.canonicalEmail,
          webmailHost: access.webmailHost,
          counts,
        };
      },
    },
    {
      name: 'forge_mail_today',
      description: 'Read the Today Focus summary for XiaoYuan Mail: unread/snoozed/todo/pending-send counts, top P0/P1 clean messages (metadata only), top open todos, and deterministic briefing headline. If the mailbox is not signed in, returns a login onboarding signal automatically.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => authMetaOf(value) ?? {
          kind: 'mail-today',
          counts: value.counts,
          headline: String(value.briefingSummary?.headline ?? ''),
          items: (value.focusMessages ?? []).slice(0, PREVIEW_LIMIT).map((m) => ({
            id: m.id,
            folderId: m.folderId,
            subject: m.subject,
            sender: m.from?.name || m.from?.email || '',
            priority: m.priority,
            receivedAt: m.receivedAt,
          })),
        },
      },
      async execute() {
        const access = gateAccess();
        if (!access.ok) return access.envelope;
        const snap = buildTodaySnapshot(db, { accountId: access.accountId, nowMs: clock() });
        return { ok: true, ...snap };
      },
    },
    {
      name: 'forge_mail_search',
      description: 'Search XiaoYuan Mail clean messages (metadata and short snippet only), todos, and confirmed knowledge cards using FTS5 trigram / bounded LIKE fallback. Spam and unknown messages are always excluded. If not signed in, returns a login onboarding card automatically.',
      parameters: {
        type: 'object',
        properties: {
          q: { type: 'string', description: 'Search keyword (up to 100 chars).' },
          scope: { type: 'string', enum: ['all', 'mail', 'todo', 'knowledge'] },
          priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
          limit: { type: 'integer', description: 'Max results to return (clamped to 1-20, default 10).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => authMetaOf(value) ?? {
          kind: 'mail-search',
          q: String(value.q ?? ''),
          engine: String(value.engine ?? 'like'),
          mailCount: (value.mail ?? []).length,
          todoCount: (value.todos ?? []).length,
          knowledgeCount: (value.knowledge ?? []).length,
          items: (value.mail ?? []).slice(0, PREVIEW_LIMIT).map((m) => ({
            id: m.id,
            folderId: m.folderId,
            subject: m.subject,
            sender: m.from?.name || m.from?.email || '',
            priority: m.priority,
            receivedAt: m.receivedAt,
          })),
        },
      },
      async execute(args) {
        const access = gateAccess();
        if (!access.ok) return access.envelope;
        const result = unifiedSearch(db, {
          accountId: access.accountId,
          q: typeof args?.q === 'string' ? args.q : '',
          scope: args?.scope ?? 'all',
          priority: args?.priority ?? null,
          confirmedKnowledgeOnly: true,
          limit: Math.min(20, Math.max(1, Number(args?.limit) || 10)),
        });
        return { ok: true, ...result };
      },
    },
    {
      name: 'forge_mail_read_context',
      description: 'Read sanitized plain-text context for one clean message or its strict thread_id timeline. Enforces ContextEgressGate (spam excluded, Bidi controls stripped, 16384 UTF-16 budget, policy DLP fail-closed). Never returns attachments or raw HTML.',
      parameters: {
        type: 'object',
        properties: {
          messageId: { type: 'string', description: 'Message ID obtained from search/today/briefing.' },
          includeThread: { type: 'boolean', description: 'Include same thread_id peer messages.' },
        },
        required: ['messageId'],
        additionalProperties: false,
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => authMetaOf(value) ?? {
          kind: 'mail-context',
          messageId: String(value.messageId ?? ''),
          subject: String(value.subject ?? ''),
          messageCount: Number(value.messageCount ?? 1),
          truncated: value.truncated === true,
        },
      },
      async execute(args) {
        const access = gateAccess();
        if (!access.ok) return access.envelope;
        const messageId = typeof args?.messageId === 'string' ? args.messageId.trim() : '';
        if (!messageId) {
          return { ok: false, status: 'blocked', code: 'INVALID_INPUT', message: '缺少 messageId。' };
        }
        let entries = [];
        try {
          if (args?.includeThread === true) {
            const thread = getMessageThread(db, { accountId: access.accountId, messageId });
            entries = thread.items
              .filter((item) => item.spamState === 'clean')
              .map((item) => {
                const row = db.prepare(
                  'SELECT body_text, body_html_sanitized, snippet FROM mail_message WHERE account_id = ? AND message_id = ?',
                ).get(access.accountId, item.id);
                return {
                  id: item.id,
                  spamState: item.spamState,
                  subject: item.subject,
                  from: item.from.name ? `${item.from.name} <${item.from.email}>` : item.from.email,
                  receivedAt: item.receivedAt,
                  text: row?.body_text || (row?.body_html_sanitized ? extractPlainTextFromHtml(row.body_html_sanitized) : row?.snippet ?? ''),
                };
              });
          } else {
            const row = db.prepare(
              'SELECT message_id, spam_state, subject, from_name, from_addr, received_at, snippet, body_text, body_html_sanitized FROM mail_message WHERE account_id = ? AND message_id = ?',
            ).get(access.accountId, messageId);
            if (!row) return { ok: false, status: 'blocked', code: 'NOT_FOUND', message: '未找到指定邮件。' };
            entries = [{
              id: row.message_id,
              spamState: row.spam_state,
              subject: row.subject,
              from: row.from_name ? `${row.from_name} <${row.from_addr ?? ''}>` : (row.from_addr ?? ''),
              receivedAt: row.received_at,
              text: row.body_text || (row.body_html_sanitized ? extractPlainTextFromHtml(row.body_html_sanitized) : row.snippet ?? ''),
            }];
          }
        } catch (err) {
          return { ok: false, status: 'blocked', code: err?.code ?? 'NOT_FOUND', message: '无法读取指定邮件。' };
        }

        const egress = evaluateContextEgress({
          policy: typeof getPolicy === 'function' ? getPolicy() : null,
          entries,
          confirmDlp: false,
        });
        if (!egress.allowed) {
          return {
            ok: false,
            status: egress.code === 'DLP_CONFIRM_REQUIRED' ? 'needs_user_action' : 'blocked',
            code: egress.code,
            message: egress.code === 'DLP_CONFIRM_REQUIRED'
              ? '邮件正文命中敏感内容确认规则，请前往小原邮件工作台确认后再交接分析。'
              : egress.code === 'DLP_BLOCKED'
                ? '邮件正文命中内容安全阻断规则，已拒绝返回给模型。'
                : egress.code === 'SAFETY_UNAVAILABLE'
                  ? '内容安全策略暂不可用，已按 fail-closed 策略拒绝返回邮件正文。'
                  : '仅允许读取已判定正常的邮件内容。',
          };
        }
        return {
          ok: true,
          messageId,
          subject: entries[0]?.subject ?? '',
          messageCount: entries.length,
          truncated: egress.truncated,
          text: egress.text,
        };
      },
    },
    {
      name: 'forge_mail_briefing',
      description: 'Generate a deterministic daily mail briefing (zero extra LLM calls) with inverted-pyramid signals, promoted P2 risks, 6-level sorted action items, and deadline conflict flags. Only clean inbound messages are included. If not signed in, returns a login onboarding card automatically.',
      parameters: {
        type: 'object',
        properties: {
          sinceHours: { type: 'integer', description: 'Lookback window in hours (clamped to 1-168, default 24).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => authMetaOf(value) ?? {
          kind: 'mail-briefing',
          headline: String(value.headline ?? ''),
          emptyWindow: value.emptyWindow === true,
          counts: value.counts,
          signals: value.signals,
          promotedRiskCount: (value.promotedP2Risks ?? []).length,
          topActions: (value.actions ?? []).slice(0, PREVIEW_LIMIT).map((a) => ({
            messageId: a.messageId,
            folderId: a.folderId,
            title: a.title,
            level: a.level,
            deadline: a.deadlineDisplay?.deadline ?? null,
            hasConflict: a.deadlineDisplay?.hasConflict === true,
          })),
        },
      },
      async execute(args) {
        const access = gateAccess();
        if (!access.ok) return access.envelope;
        const briefing = buildDeterministicBriefing(db, {
          accountId: access.accountId,
          sinceHours: args?.sinceHours ?? 24,
          nowMs: clock(),
        });
        return { ok: true, ...briefing };
      },
    },
    {
      name: 'forge_mail_todos',
      description: 'List mail-linked todos for the current user account (read-only). Mutating todos stays inside the XiaoYuan Mail workbench.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['all', 'open', 'done', 'dismissed'] },
          limit: { type: 'integer', description: 'Max todos to return (clamped to 1-50, default 20).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => authMetaOf(value) ?? {
          kind: 'mail-todos',
          total: (value.items ?? []).length,
          items: (value.items ?? []).slice(0, PREVIEW_LIMIT).map((t) => ({
            id: t.id,
            title: t.title,
            status: t.status,
            priority: t.priority,
            dueDate: t.dueDate,
            messageId: t.messageId,
            messageFolderId: t.messageFolderId,
          })),
        },
      },
      async execute(args) {
        const access = gateAccess();
        if (!access.ok) return access.envelope;
        const items = listTodos(db, {
          accountId: access.accountId,
          status: args?.status ?? 'open',
          limit: Math.min(50, Math.max(1, Number(args?.limit) || 20)),
        });
        return { ok: true, items };
      },
    },
    {
      name: 'forge_mail_knowledge',
      description: 'List confirmed knowledge cards and active priority rule summaries for the current user account (read-only).',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'integer', description: 'Max knowledge cards to return (clamped to 1-50, default 20).' },
        },
        additionalProperties: false,
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => authMetaOf(value) ?? {
          kind: 'mail-knowledge',
          cardCount: (value.cards ?? []).length,
          ruleCount: (value.rules ?? []).length,
          cards: (value.cards ?? []).slice(0, PREVIEW_LIMIT).map((c) => ({
            id: c.id,
            title: c.title,
            kind: c.kind,
            tags: c.tags,
          })),
        },
      },
      async execute(args) {
        const access = gateAccess();
        if (!access.ok) return access.envelope;
        const cards = listKnowledgeCards(db, {
          accountId: access.accountId,
          status: 'confirmed',
          limit: Math.min(50, Math.max(1, Number(args?.limit) || 20)),
        });
        const rules = listPriorityRules(db, access.accountId).map((r) => ({
          id: r.id,
          label: r.label,
          mode: r.mode,
          targetPriority: r.targetPriority,
          enabled: r.enabled,
        }));
        return { ok: true, cards, rules };
      },
    },
  ];
}
