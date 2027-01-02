/**
 * 7 read-only DSH native tools for `@heluo/forge-plugin-mail`.
 *
 * Security & UX invariants:
 *   1. Strictly read-only: zero send, draft-write, approve, recall, delete, or OAB bulk-export tools.
 *   2. Live IAM verification precedes every call (fail-closed `IAM_DENIED`).
 *   3. Zero-prerequisite onboarding: unauthenticated calls return `needs_user_action` +
 *      `mail-auth-required` `presentationMeta` for the chat login onboarding card.
 *   4. `forge_mail_read_context` enforces `ContextEgressGate` (`spam_state === 'clean'`,
 *      Bidi stripping, 16384 UTF-16 budget, `ctx.policy.scanContent` fail-closed).
 *   5. Cold-hot description discipline (`CORP-DSH-ENG-006`): keeps total resident-context
 *      tokens strictly under the `1000` ceiling without weakening safety boundaries.
 */
import {
  buildDeterministicBriefing,
  getBriefingByRunId,
  getMessageBriefingInsight,
  listBriefings,
} from './domain/briefing-prep.mjs';
import { listCommitments } from './domain/commitments.mjs';
import { evaluateContextEgress, DLP_CONFIRM_REDACTED_PLACEHOLDER, scanToolItemsEgress, stripBidiControls } from './domain/context-egress.mjs';
import { computeReportSignals } from './domain/daily-view-model.mjs';
import { classifySenderDomain, extractSafeEntities, resolveInternalDomains } from './domain/entities.mjs';
import { extractPlainTextFromHtml } from './domain/html-sanitizer.mjs';
import { listKnowledgeCards } from './domain/knowledge.mjs';
import { hydrateMessageBodyIfNeeded } from './domain/message-hydration.mjs';
import { listPriorityRules } from './domain/priority-rules.mjs';
import { queryInboxUnreadStats } from './domain/unread.mjs';
import { getLatestRecallForMessage } from './domain/recall.mjs';
import { unifiedSearch } from './domain/search.mjs';
import { getSettings } from './domain/settings.mjs';
import { listAllTemplates } from './domain/templates.mjs';
import { buildTodaySnapshot, computeRepliedMessageIds } from './domain/today.mjs';
import { listTodos } from './domain/todos.mjs';
import { getMessageThread } from './domain/triage.mjs';
import MAIL_TOOL_NAMES_RAW from './shared/tool-names.json' with { type: 'json' };
import {
  createAbortError,
  isAbortError,
  throwIfAborted,
  ToolArgsError,
  validateJsonSchemaValue,
} from './tool-schema-validator.mjs';
import { queryActiveDraftCount, safeJsonArray, sanitizeAttachmentList } from './routes/helpers.mjs';

export const MAIL_TOOL_NAMES = Object.freeze([...MAIL_TOOL_NAMES_RAW]);

const NULLABLE_STRING = Object.freeze({ oneOf: [{ type: 'string' }, { type: 'null' }] });
const NULLABLE_INTEGER = Object.freeze({ oneOf: [{ type: 'integer' }, { type: 'null' }] });

const ERROR_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    ok: { type: 'boolean', const: false },
    status: { type: 'string', enum: ['needs_user_action', 'blocked'] },
    code: { type: 'string' },
    reason: { type: 'string' },
    email: NULLABLE_STRING,
    webmailHost: { type: 'string' },
    canStartAuth: { type: 'boolean' },
    messageId: { type: 'string' },
    folderId: { type: 'string' },
    subject: { type: 'string' },
    message: { type: 'string' },
  },
  required: ['ok', 'status', 'code', 'message'],
  additionalProperties: false,
});

function buildToolOutputSchema(successProperties, successRequired) {
  return Object.freeze({
    oneOf: [
      ERROR_OUTPUT_SCHEMA,
      {
        type: 'object',
        properties: {
          ok: { type: 'boolean', const: true },
          ...successProperties,
        },
        required: ['ok', ...successRequired],
      },
    ],
  });
}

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
  if (value.code === 'DLP_CONFIRM_REQUIRED') {
    return {
      kind: 'mail-dlp-confirm',
      code: 'DLP_CONFIRM_REQUIRED',
      message: String(value.message ?? '邮件正文命中敏感内容确认规则，请前往小原邮件工作台确认后再交接分析。'),
      messageId: value.messageId ? String(value.messageId) : '',
      folderId: value.folderId ? String(value.folderId) : '',
      subject: value.subject ? String(value.subject) : '',
    };
  }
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

function normalizeBriefingSignals(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  return [
    { key: 'risk_count', label: '风险提示', count: Number(raw.risk_count ?? 0) },
    { key: 'action_create_count', label: '建议新建', count: Number(raw.action_create_count ?? 0) },
    { key: 'action_relate_count', label: '关联既有', count: Number(raw.action_relate_count ?? 0) },
    { key: 'action_suggest_count', label: '待评估', count: Number(raw.action_suggest_count ?? 0) },
    { key: 'gap_count', label: '待补信息', count: Number(raw.gap_count ?? 0) },
  ].filter((item) => item.count > 0);
}

function countOverdueTodos(items, nowMs = Date.now()) {
  if (!Array.isArray(items) || items.length === 0) return 0;
  const d = new Date(nowMs);
  const todayYmd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return items.filter((item) => (
    item
    && item.status !== 'done'
    && item.status !== 'dismissed'
    && typeof item.dueDate === 'string'
    && /^\d{4}-\d{2}-\d{2}/.test(item.dueDate)
    && item.dueDate.slice(0, 10) < todayYmd
  )).length;
}

function queryQuickCounts(db, accountId, nowIso, nowMs) {
  const unreadStats = queryInboxUnreadStats(db, accountId);
  const inboxUnread = unreadStats.inboxUnread;
  const unreadClean = inboxUnread;
  const activeDrafts = queryActiveDraftCount(db, accountId);
  const pendingSends = Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_send_job WHERE account_id = ? AND state IN ('pending_undo', 'ready', 'sending', 'sent_unknown')",
  ).get(accountId)?.c ?? 0) + Number(db.prepare(
    "SELECT COUNT(*) AS c FROM mail_send_confirmation WHERE account_id = ? AND state = 'valid' AND expires_at > ?",
  ).get(accountId, nowIso)?.c ?? 0);
  const outstandingCommitments = listCommitments(db, { accountId, status: 'outstanding', nowMs }).length;
  return { inboxUnread, unreadClean, unreadSource: unreadStats.source, activeDrafts, pendingSends, outstandingCommitments };
}

/**
 * Construct the 2 consolidated read-only DSH native mail tool definitions.
 */
export function buildMailTools({
  db,
  authController,
  resolveIdentity,
  getPolicy,
  getDevopsWorkbench = () => null,
  getGiteeAdapter = () => null,
  getMailConfig,
  getTransport = () => null,
  ensureBinding,
  clock = () => Date.now(),
}) {
  async function gateAccess() {
    let raw = null;
    try {
      raw = await resolveIdentity?.();
    } catch (err) {
      if (err && typeof err === 'object' && err.code === 'IAM_DENIED') {
        raw = { ok: false };
      } else {
        throw err;
      }
    }
    // Support legacy unit-test stubs that return a bare identity object without `ok`.
    const identity = raw && typeof raw === 'object' && !('ok' in raw)
      ? { ok: true, ...raw }
      : raw;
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

  function policyOf() {
    return typeof getPolicy === 'function' ? getPolicy() : null;
  }

  function safetyUnavailableEnvelope() {
    return {
      ok: false,
      status: 'blocked',
      code: 'SAFETY_UNAVAILABLE',
      message: '内容安全策略暂不可用，已拒绝返回邮件摘要。',
    };
  }

  function cleanMsgSummaryItem(m) {
    return {
      ...m,
      subject: stripBidiControls(m?.subject ?? ''),
      snippet: stripBidiControls(m?.snippet ?? ''),
      from: m?.from ? { name: stripBidiControls(m.from.name ?? ''), email: stripBidiControls(m.from.email ?? '') } : { name: '', email: '' },
    };
  }

  function redactMsgSummaryItem(m) {
    return {
      ...m,
      subject: DLP_CONFIRM_REDACTED_PLACEHOLDER,
      snippet: DLP_CONFIRM_REDACTED_PLACEHOLDER,
      ...(Array.isArray(m?.attachments) ? { attachments: [] } : {}),
    };
  }

  function scanTodoItems(policy, items) {
    return scanToolItemsEgress({
      policy,
      items: items ?? [],
      extractText: (t) => [t?.title, t?.waitingOn].filter(Boolean).join('\n'),
      sanitizeItem: (t) => ({
        ...t,
        title: stripBidiControls(t?.title ?? ''),
        waitingOn: stripBidiControls(t?.waitingOn ?? ''),
      }),
      redactItem: (t) => ({
        ...t,
        title: DLP_CONFIRM_REDACTED_PLACEHOLDER,
        waitingOn: '',
      }),
    });
  }

  function scanCommitmentItems(policy, items) {
    return scanToolItemsEgress({
      policy,
      items: items ?? [],
      extractText: (c) => String(c?.title ?? ''),
      sanitizeItem: (c) => ({
        id: c.id,
        title: stripBidiControls(c.title ?? ''),
        deadlineDate: c.deadlineDate ?? null,
        reminderTier: c.reminderTier ?? null,
        ...(c.counts !== undefined ? { counts: c.counts } : {}),
        ...(c.canComplete !== undefined ? { canComplete: c.canComplete } : {}),
      }),
      redactItem: (c) => ({
        id: c.id,
        title: DLP_CONFIRM_REDACTED_PLACEHOLDER,
        deadlineDate: c.deadlineDate ?? null,
        reminderTier: c.reminderTier ?? null,
        ...(c.counts !== undefined ? { counts: c.counts } : {}),
        ...(c.canComplete !== undefined ? { canComplete: c.canComplete } : {}),
      }),
    });
  }

  function sanitizeBriefingEgress(payload, policy) {
    const actScan = scanToolItemsEgress({
      policy,
      items: payload.actions ?? [],
      extractText: (a) => [a?.title, a?.subject, a?.summary, a?.risk].filter(Boolean).join('\n'),
      sanitizeItem: (a) => ({
        ...a,
        title: stripBidiControls(a?.title ?? ''),
        ...(a?.summary !== undefined ? { summary: stripBidiControls(a.summary ?? '') } : {}),
        ...(a?.risk !== undefined ? { risk: stripBidiControls(a.risk ?? '') } : {}),
      }),
      redactItem: (a) => ({
        ...a,
        title: DLP_CONFIRM_REDACTED_PLACEHOLDER,
        ...(a?.summary !== undefined ? { summary: DLP_CONFIRM_REDACTED_PLACEHOLDER } : {}),
        ...(a?.risk !== undefined ? { risk: '' } : {}),
      }),
    });
    if (!actScan.allowed) return { allowed: false };
    const riskScan = scanToolItemsEgress({
      policy,
      items: payload.promotedP2Risks ?? [],
      extractText: (r) => [r?.title, r?.subject, r?.summary, r?.risk].filter(Boolean).join('\n'),
      sanitizeItem: (r) => ({
        ...r,
        ...(r?.title !== undefined ? { title: stripBidiControls(r.title ?? '') } : {}),
        ...(r?.subject !== undefined ? { subject: stripBidiControls(r.subject ?? '') } : {}),
      }),
      redactItem: (r) => ({
        ...r,
        title: DLP_CONFIRM_REDACTED_PLACEHOLDER,
        subject: DLP_CONFIRM_REDACTED_PLACEHOLDER,
      }),
    });
    if (!riskScan.allowed) return { allowed: false };
    const sanitizeGroup = (arr) => scanToolItemsEgress({
      policy,
      items: arr ?? [],
      extractText: (m) => [m?.subject, m?.summary, m?.risk].filter(Boolean).join('\n'),
      sanitizeItem: (m) => ({
        ...m,
        subject: stripBidiControls(m?.subject ?? ''),
        summary: stripBidiControls(m?.summary ?? ''),
        risk: stripBidiControls(m?.risk ?? ''),
      }),
      redactItem: (m) => ({
        ...m,
        subject: DLP_CONFIRM_REDACTED_PLACEHOLDER,
        summary: DLP_CONFIRM_REDACTED_PLACEHOLDER,
        risk: '',
      }),
    });
    const g0 = sanitizeGroup(payload.groups?.P0);
    const g1 = sanitizeGroup(payload.groups?.P1);
    const g2 = sanitizeGroup(payload.groups?.P2);
    if (!g0.allowed || !g1.allowed || !g2.allowed) return { allowed: false };
    const commitScan = scanCommitmentItems(policy, payload.outstandingCommitments ?? []);
    if (!commitScan.allowed) return { allowed: false };
    const connScan = scanToolItemsEgress({
      policy,
      items: payload.connections ?? [],
      extractText: (c) => [c?.topic, c?.note].filter(Boolean).join('\n'),
      sanitizeItem: (c) => ({
        ...c,
        topic: stripBidiControls(c?.topic ?? ''),
        note: stripBidiControls(c?.note ?? ''),
      }),
      redactItem: (c) => ({
        ...c,
        topic: DLP_CONFIRM_REDACTED_PLACEHOLDER,
        note: '',
      }),
    });
    if (!connScan.allowed) return { allowed: false };

    const cleanMessages = [...g0.items, ...g1.items, ...g2.items];
    const counts = {
      total: cleanMessages.length,
      p0: g0.items.length,
      p1: g1.items.length,
      p2: g2.items.length,
    };
    const derived = computeReportSignals({
      messages: cleanMessages,
      actions: actScan.items,
      counts,
    });
    let headline = stripBidiControls(derived.headline ?? '');
    if (payload.persistedRunId && typeof payload.headline === 'string' && payload.headline) {
      const headScan = scanToolItemsEgress({
        policy,
        items: [{ headline: payload.headline }],
        extractText: (h) => h.headline,
        sanitizeItem: (h) => ({ headline: stripBidiControls(h.headline) }),
        redactItem: () => ({ headline }),
      });
      if (!headScan.allowed) return { allowed: false };
      headline = headScan.items[0]?.headline ?? headline;
    }
    return {
      allowed: true,
      emptyWindow: counts.total === 0,
      headline,
      counts,
      signals: derived.signals,
      actions: actScan.items,
      promotedP2Risks: riskScan.items,
      groups: { P0: g0.items, P1: g1.items, P2: g2.items },
      connections: connScan.items,
      outstandingCommitments: commitScan.items,
    };
  }

  function buildQueryViewMeta(view, value) {
    if (view === 'status') {
      return {
        kind: 'mail-status',
        connected: true,
        email: String(value.email ?? ''),
        webmailHost: String(value.webmailHost ?? ''),
        unreadClean: Number(value.counts?.unreadClean ?? 0),
        activeDrafts: Number(value.counts?.activeDrafts ?? 0),
        pendingSends: Number(value.counts?.pendingSends ?? 0),
        outstandingCommitments: Number(value.counts?.outstandingCommitments ?? 0),
        hasSignature: value.hasSignature === true,
      };
    }
    if (view === 'today') {
      return {
        kind: 'mail-today',
        counts: value.counts,
        viewCounts: value.viewCounts && typeof value.viewCounts === 'object'
          ? {
              today: Number(value.viewCounts.today ?? 0),
              waiting: Number(value.viewCounts.waiting ?? 0),
              following: Number(value.viewCounts.following ?? 0),
            }
          : null,
        headline: String(value.briefingSummary?.headline ?? ''),
        items: (value.focusMessages ?? []).slice(0, PREVIEW_LIMIT).map((m) => ({
          id: m.id,
          folderId: m.folderId,
          subject: m.subject,
          sender: m.from?.name || m.from?.email || '',
          priority: m.priority,
          receivedAt: m.receivedAt,
          replied: m.replied === true,
        })),
        outstandingCommitments: Array.isArray(value.outstandingCommitments)
          ? value.outstandingCommitments.slice(0, PREVIEW_LIMIT).map((c) => ({
              id: c.id,
              title: c.title,
              deadlineDate: c.deadlineDate ?? null,
              reminderTier: c.reminderTier ?? null,
            }))
          : [],
      };
    }
    if (view === 'search') {
      return {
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
        todoItems: (value.todos ?? []).slice(0, PREVIEW_LIMIT).map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
          priority: t.priority,
          dueDate: t.dueDate,
          lifecycleBucket: t.lifecycleBucket,
          waitingOn: t.waitingOn,
          messageId: t.messageId,
          messageFolderId: t.messageFolderId,
        })),
        knowledgeItems: (value.knowledge ?? []).slice(0, PREVIEW_LIMIT).map((c) => ({
          id: c.id,
          title: c.title,
          kind: c.kind,
          tags: c.tags,
        })),
      };
    }
    if (view === 'briefing') {
      return {
        kind: 'mail-briefing',
        headline: String(value.headline ?? ''),
        emptyWindow: value.emptyWindow === true,
        persistedRunId: value.persistedRunId ? String(value.persistedRunId) : null,
        reportDate: value.reportDate ? String(value.reportDate) : null,
        batchSeq: value.batchSeq ? Number(value.batchSeq) : null,
        counts: value.counts,
        signals: normalizeBriefingSignals(value.signals),
        promotedRiskCount: (value.promotedP2Risks ?? []).length,
        promotedRisks: (value.promotedP2Risks ?? []).slice(0, 2).map((r) => String(r?.title ?? r?.subject ?? '')).filter(Boolean),
        topActions: (value.actions ?? []).slice(0, PREVIEW_LIMIT).map((a) => ({
          messageId: a.messageId,
          folderId: a.folderId,
          title: a.title,
          level: a.level,
          deadline: a.deadlineDisplay?.deadline ?? null,
          hasConflict: a.deadlineDisplay?.hasConflict === true,
        })),
      };
    }
    if (view === 'todos') {
      return {
        kind: 'mail-todos',
        total: (value.items ?? []).length,
        overdueCount: countOverdueTodos(value.items, clock()),
        items: (value.items ?? []).slice(0, PREVIEW_LIMIT).map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
          priority: t.priority,
          dueDate: t.dueDate,
          lifecycleBucket: t.lifecycleBucket,
          waitingOn: t.waitingOn,
          messageId: t.messageId,
          messageFolderId: t.messageFolderId,
        })),
      };
    }
    return {
      kind: 'mail-knowledge',
      cardCount: (value.cards ?? []).length,
      ruleCount: (value.rules ?? []).length,
      cards: (value.cards ?? []).slice(0, PREVIEW_LIMIT).map((c) => ({
        id: c.id,
        title: c.title,
        kind: c.kind,
        tags: c.tags,
      })),
      ...(Array.isArray(value.templates)
        ? {
            templates: value.templates.slice(0, 6).map((tpl) => ({
              id: String(tpl.id ?? ''),
              name: String(tpl.name ?? ''),
            })),
          }
        : {}),
    };
  }

  async function executeQueryView(args, access) {
    const view = args.view;
    if (view === 'status') {
      const nowMs = clock();
      const counts = queryQuickCounts(db, access.accountId, new Date(nowMs).toISOString(), nowMs);
      const settings = getSettings(db, access.accountId);
      return {
        ok: true,
        view,
        connected: true,
        email: access.identity.canonicalEmail,
        webmailHost: access.webmailHost,
        counts,
        hasSignature: Boolean(settings.signatureText),
        peers: {
          dop: Boolean(getDevopsWorkbench?.()),
          gitee: Boolean(getGiteeAdapter?.()),
        },
      };
    }
    if (view === 'today') {
      const nowMs = clock();
      const snap = buildTodaySnapshot(db, { accountId: access.accountId, nowMs });
      const policy = policyOf();
      const focusScan = scanToolItemsEgress({
        policy,
        items: snap.focusMessages,
        extractText: (m) => [m?.subject, m?.from?.name, m?.from?.email, m?.snippet].filter(Boolean).join('\n'),
        sanitizeItem: cleanMsgSummaryItem,
        redactItem: redactMsgSummaryItem,
      });
      if (!focusScan.allowed) return safetyUnavailableEnvelope();
      const unreadScan = scanToolItemsEgress({
        policy,
        items: snap.todayUnreadMessages ?? [],
        extractText: (m) => [m?.subject, m?.from?.name, m?.from?.email, m?.snippet].filter(Boolean).join('\n'),
        sanitizeItem: cleanMsgSummaryItem,
        redactItem: redactMsgSummaryItem,
      });
      if (!unreadScan.allowed) return safetyUnavailableEnvelope();
      const dueTodoScan = scanTodoItems(policy, snap.dueTodos);
      if (!dueTodoScan.allowed) return safetyUnavailableEnvelope();
      const todayTodoScan = scanTodoItems(policy, snap.views?.today?.todos);
      if (!todayTodoScan.allowed) return safetyUnavailableEnvelope();
      const waitingTodoScan = scanTodoItems(policy, snap.views?.waiting?.todos);
      if (!waitingTodoScan.allowed) return safetyUnavailableEnvelope();
      const followingTodoScan = scanTodoItems(policy, snap.views?.following?.todos);
      if (!followingTodoScan.allowed) return safetyUnavailableEnvelope();
      const allCommitScan = scanCommitmentItems(policy, snap.outstandingCommitments);
      if (!allCommitScan.allowed) return safetyUnavailableEnvelope();
      const urgentCommitments = allCommitScan.items.filter((c) => (
        c.reminderTier === 'overdue'
        || c.reminderTier === 'due_today'
        || c.reminderTier === 'd1'
        || c.reminderTier === 'd3'
        || c.reminderTier === 'd7'
      ));
      const rawBriefing = buildDeterministicBriefing(db, { accountId: access.accountId, sinceHours: 24, nowMs });
      const safeBriefing = sanitizeBriefingEgress(rawBriefing, policy);
      if (!safeBriefing.allowed) return safetyUnavailableEnvelope();
      return {
        ok: true,
        view,
        generatedAt: snap.generatedAt,
        todayDate: snap.todayDate,
        counts: {
          ...snap.counts,
          waitingTodoCount: waitingTodoScan.items.length,
          followingTodoCount: followingTodoScan.items.length,
          todayTodoCount: todayTodoScan.items.length,
          outstandingCommitments: allCommitScan.items.length,
        },
        focusMessages: focusScan.items,
        todayUnreadMessages: unreadScan.items,
        dueTodos: dueTodoScan.items,
        pendingConfirmations: snap.pendingConfirmations,
        outstandingCommitments: allCommitScan.items.slice(0, PREVIEW_LIMIT),
        views: {
          today: {
            focusMessages: focusScan.items,
            unreadFallback: unreadScan.items,
            todos: todayTodoScan.items,
            urgentCommitments,
            pendingConfirmations: snap.pendingConfirmations,
          },
          waiting: {
            todos: waitingTodoScan.items,
            commitments: allCommitScan.items,
          },
          following: {
            todos: followingTodoScan.items,
          },
        },
        viewCounts: {
          today:
            todayTodoScan.items.length
            + focusScan.items.length
            + urgentCommitments.length
            + snap.pendingConfirmations.length,
          waiting: waitingTodoScan.items.length + allCommitScan.items.length,
          following: followingTodoScan.items.length,
        },
        latestRecalcReceipt: snap.latestRecalcReceipt,
        briefingSummary: {
          headline: safeBriefing.headline,
          emptyWindow: safeBriefing.emptyWindow,
          counts: safeBriefing.counts,
          signals: safeBriefing.signals,
        },
      };
    }
    if (view === 'search') {
      const result = unifiedSearch(db, {
        accountId: access.accountId,
        q: typeof args?.q === 'string' ? args.q : '',
        scope: args?.scope ?? 'all',
        priority: args?.priority ?? null,
        direction: args?.direction ?? null,
        hasAttachment: args?.hasAttachment === true ? true : undefined,
        unreadOnly: typeof args?.unreadOnly === 'boolean' ? args.unreadOnly : undefined,
        sender: typeof args?.sender === 'string' ? args.sender : null,
        confirmedKnowledgeOnly: true,
        includeBodyExcerpt: false,
        limit: Math.min(20, Math.max(1, Number(args?.limit) || 10)),
      });
      const policy = policyOf();
      const mailScan = scanToolItemsEgress({
        policy,
        items: result.mail ?? [],
        extractText: (m) => [
          m?.subject,
          m?.from?.name,
          m?.from?.email,
          m?.snippet,
          ...(Array.isArray(m?.attachments) ? m.attachments.map((a) => a?.name ?? a?.fileName ?? '') : []),
        ].filter(Boolean).join('\n'),
        sanitizeItem: cleanMsgSummaryItem,
        redactItem: redactMsgSummaryItem,
      });
      if (!mailScan.allowed) return safetyUnavailableEnvelope();
      const todoScan = scanToolItemsEgress({
        policy,
        items: result.todos ?? [],
        extractText: (t) => [t?.title, t?.waitingOn].filter(Boolean).join('\n'),
        sanitizeItem: (t) => ({ ...t, title: stripBidiControls(t?.title ?? ''), waitingOn: stripBidiControls(t?.waitingOn ?? '') }),
        redactItem: (t) => ({ ...t, title: DLP_CONFIRM_REDACTED_PLACEHOLDER, waitingOn: '' }),
      });
      if (!todoScan.allowed) return safetyUnavailableEnvelope();
      const knowScan = scanToolItemsEgress({
        policy,
        items: result.knowledge ?? [],
        extractText: (c) => [c?.title, c?.content, c?.summary].filter(Boolean).join('\n'),
        sanitizeItem: (c) => ({ ...c, title: stripBidiControls(c?.title ?? '') }),
        redactItem: (c) => ({ ...c, title: DLP_CONFIRM_REDACTED_PLACEHOLDER, ...(c?.content !== undefined ? { content: DLP_CONFIRM_REDACTED_PLACEHOLDER } : {}), ...(c?.summary !== undefined ? { summary: DLP_CONFIRM_REDACTED_PLACEHOLDER } : {}) }),
      });
      if (!knowScan.allowed) return safetyUnavailableEnvelope();
      return {
        ok: true,
        view,
        ...result,
        mail: mailScan.items,
        todos: todoScan.items,
        knowledge: knowScan.items,
      };
    }
    if (view === 'briefing') {
      let payload;
      if (args?.sinceHours !== undefined) {
        const briefing = buildDeterministicBriefing(db, {
          accountId: access.accountId,
          sinceHours: args.sinceHours,
          nowMs: clock(),
        });
        payload = { ...briefing, mode: 'window_preview', persistedRunId: null, batchSeq: null };
      } else {
        const latest = listBriefings(db, { accountId: access.accountId, limit: 1 })[0] ?? null;
        if (latest) {
          const persisted = getBriefingByRunId(db, { accountId: access.accountId, runId: latest.runId });
          payload = {
            persistedRunId: latest.runId,
            reportDate: latest.reportDate,
            batchSeq: latest.batchSeq,
            ...persisted,
          };
        } else {
          const briefing = buildDeterministicBriefing(db, {
            accountId: access.accountId,
            sinceHours: 24,
            nowMs: clock(),
          });
          payload = { persistedRunId: null, batchSeq: null, ...briefing };
        }
      }
      const policy = policyOf();
      const safeBriefing = sanitizeBriefingEgress(payload, policy);
      if (!safeBriefing.allowed) return safetyUnavailableEnvelope();
      return {
        ok: true,
        view,
        ...(payload.mode !== undefined ? { mode: payload.mode } : {}),
        ...(payload.sinceIso !== undefined ? { sinceIso: payload.sinceIso } : {}),
        ...(payload.sinceHours !== undefined ? { sinceHours: payload.sinceHours } : {}),
        persistedRunId: payload.persistedRunId ?? null,
        reportDate: payload.reportDate ?? null,
        batchSeq: payload.batchSeq ?? null,
        emptyWindow: safeBriefing.emptyWindow,
        headline: safeBriefing.headline,
        counts: safeBriefing.counts,
        signals: safeBriefing.signals,
        actions: safeBriefing.actions,
        promotedP2Risks: safeBriefing.promotedP2Risks,
        groups: safeBriefing.groups,
        connections: safeBriefing.connections,
        outstandingCommitments: safeBriefing.outstandingCommitments,
      };
    }
    if (view === 'todos') {
      const items = listTodos(db, {
        accountId: access.accountId,
        status: args?.status ?? 'open',
        limit: Math.min(50, Math.max(1, Number(args?.limit) || 20)),
      });
      const scan = scanToolItemsEgress({
        policy: policyOf(),
        items,
        extractText: (t) => [t?.title, t?.waitingOn].filter(Boolean).join('\n'),
        sanitizeItem: (t) => ({ ...t, title: stripBidiControls(t?.title ?? ''), waitingOn: stripBidiControls(t?.waitingOn ?? '') }),
        redactItem: (t) => ({ ...t, title: DLP_CONFIRM_REDACTED_PLACEHOLDER, waitingOn: '' }),
      });
      if (!scan.allowed) return safetyUnavailableEnvelope();
      return { ok: true, view, items: scan.items };
    }
    const cards = listKnowledgeCards(db, {
      accountId: access.accountId,
      status: 'confirmed',
      limit: Math.min(50, Math.max(1, Number(args?.limit) || 20)),
    });
    const policy = policyOf();
    const cardScan = scanToolItemsEgress({
      policy,
      items: cards,
      extractText: (c) => [c?.title, c?.content, c?.summary].filter(Boolean).join('\n'),
      sanitizeItem: (c) => ({ ...c, title: stripBidiControls(c?.title ?? '') }),
      redactItem: (c) => ({
        ...c,
        title: DLP_CONFIRM_REDACTED_PLACEHOLDER,
        ...(c?.content !== undefined ? { content: DLP_CONFIRM_REDACTED_PLACEHOLDER } : {}),
        ...(c?.summary !== undefined ? { summary: DLP_CONFIRM_REDACTED_PLACEHOLDER } : {}),
      }),
    });
    if (!cardScan.allowed) return safetyUnavailableEnvelope();
    const rawRules = listPriorityRules(db, access.accountId).map((r) => ({
      id: r.id,
      label: r.label,
      mode: r.mode,
      targetPriority: r.targetPriority,
      enabled: r.enabled,
    }));
    const ruleScan = scanToolItemsEgress({
      policy,
      items: rawRules,
      extractText: (r) => String(r?.label ?? ''),
      sanitizeItem: (r) => ({ ...r, label: stripBidiControls(r.label ?? '') }),
      redactItem: (r) => ({ ...r, label: DLP_CONFIRM_REDACTED_PLACEHOLDER }),
    });
    if (!ruleScan.allowed) return safetyUnavailableEnvelope();
    const result = { ok: true, view, cards: cardScan.items, rules: ruleScan.items };
    if (args?.includeTemplates === true) {
      const allTpl = listAllTemplates(db, access.accountId);
      const tplScan = scanToolItemsEgress({
        policy,
        items: [...allTpl.builtin, ...allTpl.custom],
        extractText: (tpl) => [
          tpl?.name,
          tpl?.description,
          tpl?.subjectPrefix,
          tpl?.bodyTemplate,
          tpl?.subject,
          tpl?.body,
        ].filter(Boolean).join('\n'),
        sanitizeItem: (tpl) => ({
          ...tpl,
          name: stripBidiControls(tpl?.name ?? ''),
          ...(tpl?.description !== undefined ? { description: stripBidiControls(tpl.description ?? '') } : {}),
          ...(tpl?.subjectPrefix !== undefined ? { subjectPrefix: stripBidiControls(tpl.subjectPrefix ?? '') } : {}),
          ...(tpl?.bodyTemplate !== undefined ? { bodyTemplate: stripBidiControls(tpl.bodyTemplate ?? '') } : {}),
          ...(tpl?.subject !== undefined ? { subject: stripBidiControls(tpl.subject ?? '') } : {}),
          ...(tpl?.body !== undefined ? { body: stripBidiControls(tpl.body ?? '') } : {}),
        }),
        redactItem: (tpl) => ({
          ...tpl,
          name: DLP_CONFIRM_REDACTED_PLACEHOLDER,
          ...(tpl?.description !== undefined ? { description: DLP_CONFIRM_REDACTED_PLACEHOLDER } : {}),
          ...(tpl?.subjectPrefix !== undefined ? { subjectPrefix: DLP_CONFIRM_REDACTED_PLACEHOLDER } : {}),
          ...(tpl?.bodyTemplate !== undefined ? { bodyTemplate: DLP_CONFIRM_REDACTED_PLACEHOLDER } : {}),
          ...(tpl?.subject !== undefined ? { subject: DLP_CONFIRM_REDACTED_PLACEHOLDER } : {}),
          ...(tpl?.body !== undefined ? { body: DLP_CONFIRM_REDACTED_PLACEHOLDER } : {}),
        }),
      });
      if (!tplScan.allowed) return safetyUnavailableEnvelope();
      result.templates = tplScan.items;
    }
    return result;
  }

  const QUERY_VIEWS = ['status', 'today', 'search', 'briefing', 'todos', 'knowledge'];

  const rawDefs = [
    {
      name: 'forge_mail_query',
      timeoutMs: 15_000,
      description: 'Read-only XiaoYuan Mail query across views: status, today, search, briefing, todos, or knowledge (spam excluded; zero writes/sends).',
      parameters: {
        type: 'object',
        properties: {
          view: { type: 'string', enum: QUERY_VIEWS, description: 'Target view.' },
          q: { type: 'string', description: 'Query (search).' },
          scope: { type: 'string', enum: ['all', 'mail', 'todo', 'knowledge'], description: 'Scope (search).' },
          priority: { type: 'string', enum: ['P0', 'P1', 'P2'], description: 'Priority (search).' },
          direction: { type: 'string', enum: ['inbound', 'outbound'], description: 'Direction (search).' },
          hasAttachment: { type: 'boolean', description: 'Has attachment (search).' },
          unreadOnly: { type: 'boolean', description: 'Unread only (search).' },
          sender: { type: 'string', description: 'Sender (search).' },
          sinceHours: { type: 'integer', description: 'Hours 1-168 (briefing).' },
          status: { type: 'string', enum: ['all', 'open', 'waiting', 'done', 'dismissed'], description: 'Todo status (todos).' },
          includeTemplates: { type: 'boolean', description: 'Include templates (knowledge).' },
          limit: { type: 'integer', description: 'Max items 1-50 (search/todos/knowledge).' },
        },
        required: ['view'],
        additionalProperties: false,
      },
      output: {
        schema: buildToolOutputSchema({
          view: { type: 'string', enum: QUERY_VIEWS },
        }, ['view']),
        render: renderOutput,
        presentationMeta: (args, value) => authMetaOf(value) ?? buildQueryViewMeta(value?.view ?? args?.view ?? 'status', value ?? {}),
      },
      async execute(args) {
        const access = await gateAccess();
        if (!access.ok) return access.envelope;
        return executeQueryView(args, access);
      },
    },
    {
      name: 'forge_mail_read_context',
      timeoutMs: 30_000,
      description: 'Read DLP-checked clean message/thread text, attachments metadata, recallStatus, entities, senderDomain, and insight.',
      parameters: {
        type: 'object',
        properties: {
          messageId: { type: 'string' },
          includeThread: { type: 'boolean' },
        },
        required: ['messageId'],
        additionalProperties: false,
      },
      output: {
        schema: buildToolOutputSchema({
          messageId: { type: 'string' },
          folderId: { type: 'string' },
          subject: { type: 'string' },
          messageCount: { type: 'integer' },
          truncated: { type: 'boolean' },
          replied: { type: 'boolean' },
          bodyHydrated: { type: 'boolean' },
          snippetOnly: { type: 'boolean' },
          attachments: { type: 'array' },
          recallStatus: NULLABLE_STRING,
          entities: { type: 'array' },
          peers: { type: 'object', properties: { dop: { type: 'boolean' }, gitee: { type: 'boolean' } }, required: ['dop', 'gitee'] },
          text: { type: 'string' },
        }, ['messageId', 'folderId', 'subject', 'messageCount', 'truncated', 'replied', 'bodyHydrated', 'snippetOnly', 'attachments', 'entities', 'peers', 'text']),
        render: renderOutput,
        presentationMeta: (_args, value) => authMetaOf(value) ?? {
          kind: 'mail-context',
          messageId: String(value.messageId ?? ''),
          folderId: String(value.folderId ?? ''),
          subject: String(value.subject ?? ''),
          messageCount: Number(value.messageCount ?? 1),
          truncated: value.truncated === true,
          replied: value.replied === true,
          bodyHydrated: value.bodyHydrated === true,
          snippetOnly: value.snippetOnly === true,
          attachmentCount: Array.isArray(value.attachments) ? value.attachments.length : 0,
          attachments: Array.isArray(value.attachments)
            ? value.attachments.slice(0, PREVIEW_LIMIT).map((att) => ({
                name: String(att?.name ?? att?.filename ?? ''),
                sizeBytes: Number(att?.sizeBytes ?? att?.size ?? 0),
                isInline: att?.isInline === true,
              })).filter((att) => att.name)
            : [],
          briefingInsight: value.briefingInsight && typeof value.briefingInsight === 'object'
            ? {
                level: value.briefingInsight.level ? String(value.briefingInsight.level) : null,
                risk: value.briefingInsight.risk ? String(value.briefingInsight.risk) : '',
                summary: value.briefingInsight.summary ? String(value.briefingInsight.summary) : '',
              }
            : null,
          senderDomain: value.senderDomain ?? null,
          recallStatus: value.recallStatus ?? null,
          entities: Array.isArray(value.entities) ? value.entities.slice(0, PREVIEW_LIMIT) : [],
          peers: value.peers && typeof value.peers === 'object'
            ? { dop: value.peers.dop === true, gitee: value.peers.gitee === true }
            : { dop: false, gitee: false },
        },
      },
      async execute(args, exec) {
        const signal = exec?.signal ?? null;
        throwIfAborted(signal);
        const access = await gateAccess();
        if (!access.ok) return access.envelope;
        const messageId = typeof args?.messageId === 'string' ? args.messageId.trim() : '';
        if (!messageId) {
          return { ok: false, status: 'blocked', code: 'INVALID_INPUT', message: '缺少 messageId。' };
        }
        let entries = [];
        let anchorRow = null;
        let bodyHydrated = false;
        let snippetOnly = false;
        const transport = typeof getTransport === 'function' ? getTransport() : null;
        let webmailOrigin = '';
        try {
          const rawUrlCfg = getMailConfig?.()?.webmailUrl;
          if (rawUrlCfg) webmailOrigin = new URL(rawUrlCfg).origin;
        } catch {
          webmailOrigin = '';
        }
        try {
          anchorRow = db.prepare(
            'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
          ).get(access.accountId, messageId);
          if (!anchorRow) return { ok: false, status: 'blocked', code: 'NOT_FOUND', message: '未找到指定邮件。' };
          const anchorHydration = await hydrateMessageBodyIfNeeded({
            db,
            accountId: access.accountId,
            row: anchorRow,
            transport,
            webmailOrigin,
            signal,
            clock,
          });
          throwIfAborted(signal);
          anchorRow = anchorHydration.row ?? anchorRow;
          bodyHydrated = anchorHydration.bodyHydrated;
          snippetOnly = anchorHydration.snippetOnly;
          if (args?.includeThread === true) {
            const thread = getMessageThread(db, { accountId: access.accountId, messageId });
            let peerHydrationsUsed = 0;
            entries = [];
            for (const item of thread.items) {
              throwIfAborted(signal);
              if (item.spamState !== 'clean') continue;
              let row = db.prepare(
                'SELECT * FROM mail_message WHERE account_id = ? AND message_id = ?',
              ).get(access.accountId, item.id);
              if (row && item.id !== anchorRow.message_id && row.body_html_sanitized === null && row.body_text === null && peerHydrationsUsed < 3) {
                peerHydrationsUsed += 1;
                const peerHydration = await hydrateMessageBodyIfNeeded({
                  db,
                  accountId: access.accountId,
                  row,
                  transport,
                  webmailOrigin,
                  signal,
                  clock,
                });
                throwIfAborted(signal);
                row = peerHydration.row ?? row;
                if (peerHydration.snippetOnly) snippetOnly = true;
              } else if (row && row.body_html_sanitized === null && row.body_text === null) {
                snippetOnly = true;
              }
              entries.push({
                id: item.id,
                spamState: item.spamState,
                subject: item.subject,
                from: item.from.name ? `${item.from.name} <${item.from.email}>` : item.from.email,
                receivedAt: item.receivedAt,
                text: row?.body_text || (row?.body_html_sanitized ? extractPlainTextFromHtml(row.body_html_sanitized) : row?.snippet ?? ''),
              });
            }
          } else {
            entries = [{
              id: anchorRow.message_id,
              spamState: anchorRow.spam_state,
              subject: anchorRow.subject,
              from: anchorRow.from_name ? `${anchorRow.from_name} <${anchorRow.from_addr ?? ''}>` : (anchorRow.from_addr ?? ''),
              receivedAt: anchorRow.received_at,
              text: anchorRow.body_text || (anchorRow.body_html_sanitized ? extractPlainTextFromHtml(anchorRow.body_html_sanitized) : anchorRow.snippet ?? ''),
            }];
          }
        } catch (err) {
          if (isAbortError(err) || signal?.aborted) throw createAbortError(signal?.reason ?? err);
          if (err instanceof TypeError || err instanceof ReferenceError) throw err;
          if (err?.code === 'AUTH_ACCOUNT_MISMATCH') {
            authController?.markAccountMismatch?.();
          } else if (err?.code === 'SESSION_EXPIRED' && err?.staleSession !== true) {
            authController?.markSessionExpired?.();
          }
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
            ...(egress.code === 'DLP_CONFIRM_REQUIRED' ? {
              messageId,
              folderId: anchorRow.folder_id ?? '',
            } : {}),
            message: egress.code === 'DLP_CONFIRM_REQUIRED'
              ? '邮件正文命中敏感内容确认规则，请前往小原邮件工作台确认后再交接分析。'
              : egress.code === 'DLP_BLOCKED'
                ? '邮件正文命中内容安全阻断规则，已拒绝返回给模型。'
                : egress.code === 'SAFETY_UNAVAILABLE'
                  ? '内容安全策略暂不可用，已拒绝返回邮件正文。'
                  : '仅允许读取已判定正常的邮件内容。',
          };
        }
        const replied = computeRepliedMessageIds(db, access.accountId, [{
          id: anchorRow.message_id,
          threadId: anchorRow.thread_id,
          direction: anchorRow.direction,
          receivedAt: anchorRow.received_at,
        }]).has(anchorRow.message_id);
        const { entities } = extractSafeEntities(`${anchorRow.subject ?? ''}\n${egress.text}`, { spamState: anchorRow.spam_state });
        const userSettings = getSettings(db, access.accountId);
        const effectiveInternalDomains = resolveInternalDomains({
          mailConfig: getMailConfig?.(),
          accountEmail: access.identity.canonicalEmail,
          settingsInternalDomains: userSettings.internalDomains,
        });
        const senderDomain = classifySenderDomain(anchorRow.from_addr, effectiveInternalDomains);
        const briefingInsight = getMessageBriefingInsight(db, { accountId: access.accountId, messageId });
        const attachments = sanitizeAttachmentList(safeJsonArray(anchorRow.attachments_json));
        const recall = anchorRow.direction === 'outbound'
          ? getLatestRecallForMessage(db, { accountId: access.accountId, messageId })
          : null;
        const peers = {
          dop: Boolean(getDevopsWorkbench?.()),
          gitee: Boolean(getGiteeAdapter?.()),
        };
        return {
          ok: true,
          messageId,
          folderId: anchorRow.folder_id ?? '',
          subject: entries[0]?.subject ?? '',
          messageCount: entries.length,
          truncated: egress.truncated,
          replied,
          bodyHydrated,
          snippetOnly,
          attachments,
          recallStatus: recall?.state ?? null,
          entities,
          peers,
          senderDomain,
          briefingInsight,
          text: egress.text,
        };
      },
    },
  ];

  const EXCLUSIVE_TOOLS = new Set(['forge_mail_read_context']);
  return rawDefs.map((def) => {
    const validate = (args) => validateJsonSchemaValue(def.parameters, args, '');
    const originalExecute = def.execute;
    return {
      ...def,
      isConcurrencySafe: (args) => (
        !EXCLUSIVE_TOOLS.has(def.name) && validate(args).length === 0
      ),
      async execute(args, exec) {
        throwIfAborted(exec?.signal);
        const violations = validate(args);
        if (violations.length > 0) {
          throw new ToolArgsError(violations);
        }
        return originalExecute(args, exec);
      },
    };
  });
}
