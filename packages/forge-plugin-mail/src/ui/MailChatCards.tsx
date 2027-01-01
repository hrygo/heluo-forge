import * as React from 'react';
import {
  IconBriefing,
  IconCard,
  IconCheckCircle,
  IconMail,
  IconPaperclip,
  IconSearch,
  IconShieldCheck,
  IconSunFocus,
} from './icons.tsx';
import { MailAuthOnboardingCard, type MailAuthOnboardingMeta } from './MailAuthOnboardingCard.tsx';
import { formatPriorityLabel } from './priority-labels.ts';
import { resolveMailAccess, type MailSharedStore } from './types.ts';

const MAIL_TOOL_NAME_SET = new Set([
  'forge_mail_status',
  'forge_mail_today',
  'forge_mail_search',
  'forge_mail_read_context',
  'forge_mail_briefing',
  'forge_mail_todos',
  'forge_mail_knowledge',
]);

export const MAIL_AUTH_TURN_KEY = 'forge-mail-auth';

const CARD_KIND_LABEL: Record<string, string> = {
  summary: '摘要',
  decision: '决策',
  fact: '事实',
  process: '流程',
  contact_note: '联系人备注',
};

const TODO_PRIORITY_LABEL: Record<string, string> = {
  high: '高优',
  normal: '普通',
  low: '低优',
};

const RECALL_STATUS_LABEL: Record<string, string> = {
  recalled: '已撤回',
  recall_unverified: '撤回待核验',
  failed: '撤回失败',
  failed_known: '撤回失败',
  pending_approval: '撤回待确认',
  submitting: '撤回中',
  cancelled: '已取消撤回',
};
export const MAIL_AUTH_CODES = new Set([
  'MAIL_NOT_LOGGED_IN',
  'SESSION_EXPIRED',
  'MAIL_ACCOUNT_MISMATCH',
  'MAIL_AUTHORIZING',
  'MAIL_UNAVAILABLE',
]);

function eventDataOf(event: unknown): Record<string, unknown> {
  if (!event || typeof event !== 'object') return {};
  const data = (event as { data?: unknown }).data;
  return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
}

export function mailAuthMetaOf(meta: unknown): MailAuthOnboardingMeta | null {
  if (!meta || typeof meta !== 'object') return null;
  const obj = meta as Record<string, unknown>;
  if (obj.kind !== 'mail-auth-required') return null;
  const code = typeof obj.code === 'string' ? obj.code : '';
  if (code && !MAIL_AUTH_CODES.has(code)) return null;
  return {
    kind: 'mail-auth-required',
    code: code || 'MAIL_NOT_LOGGED_IN',
    reason: typeof obj.reason === 'string' ? obj.reason : 'initial',
    email: typeof obj.email === 'string' ? obj.email : null,
    webmailHost: typeof obj.webmailHost === 'string' ? obj.webmailHost : '',
    canStartAuth: obj.canStartAuth === true,
    message: typeof obj.message === 'string' ? obj.message : '',
  };
}

function applyAuthTurnEvent(
  state: { turn: number; auth: MailAuthOnboardingMeta | null },
  event: unknown,
): { turn: number; auth: MailAuthOnboardingMeta | null } {
  const auth = mailAuthMetaOf(eventDataOf(event).meta);
  return auth === null ? state : { turn: state.turn, auth };
}

/**
 * Build a `uiConversation.events` node definition that aggregates
 * `mail-auth-required` tool results into `turn.data` and optionally notifies
 * a listener when any `forge_mail_*` tool finishes so summary badges stay fresh.
 */
export function createMailAuthTurnDefinition(onMailToolResult?: () => void) {
  return {
    kind: MAIL_AUTH_TURN_KEY,
    match(event: { type?: string; data?: { turn?: unknown; name?: unknown; toolName?: unknown } }) {
      const data = eventDataOf(event);
      if (event?.type !== 'tool/result') return null;
      const toolName = typeof data.toolName === 'string'
        ? data.toolName
        : (typeof data.name === 'string' ? data.name : '');
      if (onMailToolResult && toolName && MAIL_TOOL_NAME_SET.has(toolName)) {
        onMailToolResult();
      }
      if (typeof data.turn !== 'number' || !Number.isFinite(data.turn)) return null;
      return { id: String(data.turn), role: 'start' as const };
    },
    start(_context: unknown, match: { event: unknown }) {
      return applyAuthTurnEvent({ turn: Number(eventDataOf(match.event).turn), auth: null }, match.event);
    },
    update(context: { state?: { turn: number; auth: MailAuthOnboardingMeta | null } }, match: { event: unknown }) {
      return applyAuthTurnEvent(
        context.state ?? { turn: Number(eventDataOf(match.event).turn), auth: null },
        match.event,
      );
    },
    buildLocationData(
      context: { state?: { turn: number; auth: MailAuthOnboardingMeta | null } },
      scope: string,
      previous: { kind?: string; turn?: number; key?: string; value?: { auth?: MailAuthOnboardingMeta | null } } | null,
    ) {
      if (scope !== 'turn' || !context.state?.auth) return null;
      const value = { auth: context.state.auth };
      if (previous?.kind === 'turn' && previous.turn === context.state.turn
        && previous.key === MAIL_AUTH_TURN_KEY && previous.value?.auth === value.auth) {
        return previous;
      }
      return { kind: 'turn', turn: context.state.turn, key: MAIL_AUTH_TURN_KEY, value };
    },
  };
}

export const mailAuthTurnDefinition = createMailAuthTurnDefinition();

export interface MailAuthTurnCardProps {
  store: MailSharedStore;
  turn?: { data?: { get?: (key: string) => unknown } };
}

export function MailAuthTurnCard({ store, turn }: MailAuthTurnCardProps) {
  const value = turn?.data && typeof turn.data.get === 'function' ? turn.data.get(MAIL_AUTH_TURN_KEY) : null;
  const auth = mailAuthMetaOf((value as { auth?: unknown } | null)?.auth);
  if (!auth) return null;
  return <MailAuthOnboardingCard store={store} meta={auth} showActionButton />;
}

function metaFromBlock(block: { meta?: unknown; content?: Array<{ type?: string; text?: string }> } | null | undefined): Record<string, unknown> | null {
  if (block?.meta && typeof block.meta === 'object') return block.meta as Record<string, unknown>;
  if (Array.isArray(block?.content)) {
    for (const part of block.content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        try {
          const parsed = JSON.parse(part.text);
          if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function openRightPaneOrFallback(
  store: MailSharedStore,
  mode: 'read' | 'reply',
  messageId: string,
  folderId?: string,
  sessionId?: string | null,
) {
  if (!messageId) return;
  const targetSessionId = (typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null)
    ?? store.getActiveSessionId?.()
    ?? null;
  const openedRight = store.openRightPane?.({
    mode,
    messageId,
    ...(folderId ? { folderId } : {}),
  }, targetSessionId);
  if (openedRight) return;
  store.requestNavigation?.(
    mode === 'reply'
      ? { view: 'mail', composeReplyMessageId: messageId }
      : { view: 'mail', messageId, ...(folderId ? { folderId } : {}) },
  );
  store.openMailPanel?.();
}

function normalizeSignalsForDisplay(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>;
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  return [
    { key: 'risk_count', label: '风险提示', count: Number(obj.risk_count ?? 0) },
    { key: 'action_create_count', label: '建议新建', count: Number(obj.action_create_count ?? 0) },
    { key: 'action_relate_count', label: '关联既有', count: Number(obj.action_relate_count ?? 0) },
    { key: 'action_suggest_count', label: '待评估', count: Number(obj.action_suggest_count ?? 0) },
    { key: 'gap_count', label: '待补信息', count: Number(obj.gap_count ?? 0) },
  ].filter((item) => item.count > 0);
}

function formatCardByteSize(bytes: unknown): string {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function MailBriefingCard({ store, meta, sessionId }: { store: MailSharedStore; meta: Record<string, unknown>; sessionId?: string | null }) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  const { isConnected } = resolveMailAccess(snap);
  const topActions = Array.isArray(meta.topActions) ? meta.topActions as Array<Record<string, unknown>> : [];
  const signals = normalizeSignalsForDisplay(meta.signals);
  const counts = meta.counts && typeof meta.counts === 'object' ? meta.counts as Record<string, unknown> : null;
  const promotedRiskCount = Number(meta.promotedRiskCount ?? 0);
  const promotedRisks = Array.isArray(meta.promotedRisks)
    ? meta.promotedRisks.filter((v): v is string => typeof v === 'string' && v.trim() !== '').slice(0, 2)
    : [];
  const reportDate = typeof meta.reportDate === 'string' && meta.reportDate ? meta.reportDate : '';
  const batchSeq = Number(meta.batchSeq ?? 0);
  const [confirmingId, setConfirmingId] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [convertedIds, setConvertedIds] = React.useState<Set<string>>(() => new Set());
  const [note, setNote] = React.useState('');

  const handleConfirmTodo = async (act: Record<string, unknown>) => {
    const messageId = String(act.messageId ?? '');
    if (!messageId || busyId) return;
    setBusyId(messageId);
    setNote('');
    try {
      const level = String(act.level ?? '');
      const res = await store.apiFetch('/todos', {
        method: 'POST',
        body: JSON.stringify({
          title: String(act.title ?? '跟进晨报事项').slice(0, 180),
          messageId,
          priority: level === 'P0' ? 'high' : level === 'P1' ? 'normal' : 'low',
          ...(act.deadline ? { dueDate: String(act.deadline) } : {}),
          provenance: 'briefing',
        }),
      });
      if (res.ok) {
        setConvertedIds((prev) => {
          const next = new Set(prev);
          next.add(messageId);
          return next;
        });
        setConfirmingId(null);
        setNote('已转为待办事项。');
      } else {
        setNote('转待办失败，请前往工作台重试。');
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fmail-chat-card">
      <div className="fmail-chat-card-head">
        <h4 className="fmail-chat-card-title fmail-wb-card-title-row"><IconBriefing size={14} /><span>邮件晨报摘要</span></h4>
        <div className="fmail-chat-card-actions">
          <span className="fmail-auth-pill">
            {meta.persistedRunId
              ? `归档批次${reportDate ? ` · ${reportDate}` : ''}${batchSeq > 0 ? ` #${batchSeq}` : ''}`
              : '本地即时汇总'}
          </span>
          {promotedRiskCount > 0 ? (
            <span className="fmail-auth-pill" data-tone="warn">风险提权 {promotedRiskCount}</span>
          ) : null}
          <button
            type="button"
            className="fmail-chat-btn"
            onClick={() => {
              store.requestNavigation?.({ view: 'today', openBriefing: true });
              store.openMailPanel?.();
            }}
          >
            打开晨报抽屉
          </button>
        </div>
      </div>
      <p className="fmail-chat-card-meta">{String(meta.headline ?? '')}</p>
      {promotedRisks.length > 0 ? (
        <p className="fmail-chat-card-meta" data-testid="fmail-briefing-promoted-risks">
          风险提权：{promotedRisks.join('、')}
        </p>
      ) : null}
      {counts || signals.length > 0 ? (
        <div className="fmail-chat-card-stats">
          {counts ? (
            <>
              {Number(counts.total ?? 0) > 0 ? <span>共 {Number(counts.total)} 封</span> : null}
              {Number(counts.p0 ?? 0) > 0 ? <span className="fmail-auth-pill" data-tone="danger">紧急 {Number(counts.p0)}</span> : null}
              {Number(counts.p1 ?? 0) > 0 ? <span className="fmail-auth-pill" data-tone="warn">重要 {Number(counts.p1)}</span> : null}
            </>
          ) : null}
          {signals.slice(0, 4).map((sig, idx) => (
            <span key={`sig:${String(sig.key ?? idx)}`} className="fmail-auth-pill">
              {String(sig.label ?? sig.title ?? sig.kind ?? '')}
              {sig.count !== undefined ? ` ${String(sig.count)}` : ''}
            </span>
          ))}
        </div>
      ) : null}
      {topActions.length > 0 ? (
        <ul className="fmail-chat-list" role="list">
          {topActions.map((act, idx) => {
            const msgId = String(act.messageId ?? '');
            const folderId = typeof act.folderId === 'string' ? act.folderId : undefined;
            const isConverted = Boolean(msgId && convertedIds.has(msgId));
            const isConfirming = Boolean(msgId && confirmingId === msgId);
            return (
              <li key={msgId || idx} className="fmail-chat-row-item">
                <button
                  type="button"
                  className="fmail-chat-row-btn"
                  onClick={() => openRightPaneOrFallback(store, 'read', msgId, folderId, sessionId)}
                >
                  <span className="fmail-chat-row-title">{String(act.title ?? '')}</span>
                  <span>{act.hasConflict ? '期限冲突' : String(act.deadline ?? (act.level ? formatPriorityLabel(String(act.level)) : ''))}</span>
                </button>
                {msgId ? (
                  isConverted ? (
                    <span className="fmail-auth-pill">已转待办</span>
                  ) : isConfirming ? (
                    <>
                      <button
                        type="button"
                        className="fmail-chat-btn"
                        data-variant="primary"
                        disabled={busyId === msgId}
                        onClick={() => void handleConfirmTodo(act)}
                      >
                        确认转待办
                      </button>
                      <button
                        type="button"
                        className="fmail-chat-btn"
                        disabled={busyId === msgId}
                        onClick={() => setConfirmingId(null)}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="fmail-chat-btn"
                      disabled={!isConnected}
                      title={!isConnected ? '重新验证邮箱后可用' : undefined}
                      onClick={() => setConfirmingId(msgId)}
                    >
                      转待办
                    </button>
                  )
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {note ? <p className="fmail-chat-card-meta" role="status">{note}</p> : null}
    </div>
  );
}

function formatEntityLookupFact(data: Record<string, unknown>): string {
  const parts = [
    data.title ?? data.name ?? data.subject,
    data.status ?? data.state,
    data.owner ?? data.assignee,
  ].filter((v) => typeof v === 'string' && v.trim() !== '').map((v) => String(v).trim());
  return parts.length > 0 ? parts.join(' · ') : '已查到关联记录（只读）。';
}

function MailContextCard({ store, meta, sessionId }: { store: MailSharedStore; meta: Record<string, unknown>; sessionId?: string | null }) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  const { isConnected } = resolveMailAccess(snap);
  const messageId = typeof meta.messageId === 'string' ? meta.messageId : '';
  const folderId = typeof meta.folderId === 'string' ? meta.folderId : undefined;
  const attachments = Array.isArray(meta.attachments) ? meta.attachments as Array<Record<string, unknown>> : [];
  const briefingInsight = meta.briefingInsight && typeof meta.briefingInsight === 'object'
    ? meta.briefingInsight as { level?: string | null; risk?: string; summary?: string }
    : null;
  const entities = Array.isArray(meta.entities) ? meta.entities as Array<Record<string, unknown>> : [];
  const peers = (meta.peers && typeof meta.peers === 'object') ? meta.peers as { dop?: boolean; gitee?: boolean } : {};
  const visibleEntities = entities.filter((ent) => (
    ent.kind === 'dop_req' ? peers.dop === true
      : ent.kind === 'gitee_ref' ? peers.gitee === true
        : false
  ));
  const [savingDraft, setSavingDraft] = React.useState(false);
  const [savedDraft, setSavedDraft] = React.useState(false);
  const [lookupBusyKey, setLookupBusyKey] = React.useState<string | null>(null);
  const [lookupFacts, setLookupFacts] = React.useState<Record<string, string>>({});
  const [note, setNote] = React.useState('');

  const handleSaveKnowledgeDraft = async () => {
    if (!messageId || savingDraft || savedDraft) return;
    setSavingDraft(true);
    setNote('');
    try {
      const res = await store.apiFetch('/knowledge/from-message', {
        method: 'POST',
        body: JSON.stringify({ messageId, kind: 'summary' }),
      });
      if (res.ok) {
        setSavedDraft(true);
        setNote('已存为知识卡片草稿（确认后进入检索）。');
      } else {
        setNote('保存知识草稿失败，请前往工作台重试。');
      }
    } finally {
      setSavingDraft(false);
    }
  };

  const handleLookupEntity = async (ent: Record<string, unknown>, key: string) => {
    if (!messageId || lookupBusyKey) return;
    setLookupBusyKey(key);
    setNote('');
    try {
      const res = ent.kind === 'dop_req'
        ? await store.apiFetch<Record<string, unknown>>('/entities/dop/lookup', {
          method: 'POST',
          body: JSON.stringify({ messageId, reqId: String(ent.value ?? '') }),
        })
        : await store.apiFetch<Record<string, unknown>>('/entities/gitee/lookup', {
          method: 'POST',
          body: JSON.stringify({ messageId, repo: ent.repo, number: ent.number, kind: 'auto' }),
        });
      if (res.ok) {
        setLookupFacts((prev) => ({ ...prev, [key]: formatEntityLookupFact(res.data) }));
      } else {
        setNote('关联条目查询暂不可用。');
      }
    } finally {
      setLookupBusyKey(null);
    }
  };

  return (
    <div className="fmail-chat-card">
      <div className="fmail-chat-card-head">
        <h4 className="fmail-chat-card-title">{String(meta.subject || '邮件上下文')}</h4>
        <div className="fmail-chat-card-actions">
          {messageId ? (
            <>
              <button
                type="button"
                className="fmail-chat-btn"
                disabled={!isConnected || savingDraft || savedDraft}
                title={!isConnected ? '重新验证邮箱后可用' : undefined}
                onClick={() => void handleSaveKnowledgeDraft()}
              >
                {savedDraft ? '已存为草稿' : savingDraft ? '保存中…' : '存为知识草稿'}
              </button>
              <button
                type="button"
                className="fmail-chat-btn"
                disabled={!isConnected}
                title={!isConnected ? '重新验证邮箱后可用' : undefined}
                onClick={() => openRightPaneOrFallback(store, 'reply', messageId, folderId, sessionId)}
              >
                起草回复
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="fmail-chat-btn"
            onClick={() => openRightPaneOrFallback(store, 'read', messageId, folderId, sessionId)}
          >
            查看原邮件
          </button>
        </div>
      </div>
      <p className="fmail-chat-card-meta">
        共 {Number(meta.messageCount ?? 1)} 封
        {meta.replied === true ? ' · 已回复' : ''}
        {Number(meta.attachmentCount ?? 0) > 0 ? ` · 附件 ${Number(meta.attachmentCount)}` : ''}
        {meta.recallStatus ? ` · ${RECALL_STATUS_LABEL[String(meta.recallStatus)] ?? '撤回处理中'}` : ''}
        {meta.snippetOnly === true ? ' · 仅摘要（暂未加载全文）' : ''}
        {meta.truncated ? ' · 正文已按安全预算截断' : ''}
      </p>
      {briefingInsight?.summary || briefingInsight?.risk ? (
        <p className="fmail-chat-card-meta">
          {briefingInsight.summary || briefingInsight.risk}
        </p>
      ) : null}
      {attachments.length > 0 ? (
        <div className="fmail-chat-card-actions" aria-label="邮件附件列表">
          {attachments.slice(0, 4).map((att, idx) => {
            const sizeLabel = formatCardByteSize(att.sizeBytes);
            return (
              <span key={`att:${idx}`} className="fmail-auth-pill fmail-wb-card-title-row">
                <IconPaperclip size={11} />
                <span>{String(att.name ?? '附件')}{sizeLabel ? ` (${sizeLabel})` : ''}</span>
              </span>
            );
          })}
        </div>
      ) : null}
      {(meta.senderDomain && typeof meta.senderDomain === 'object') || visibleEntities.length > 0 ? (
        <div className="fmail-chat-card-actions">
          {meta.senderDomain && typeof meta.senderDomain === 'object' ? (
            <span
              className="fmail-auth-pill"
              data-tone={(meta.senderDomain as { scope?: string }).scope === 'external' ? 'warn' : undefined}
            >
              {String((meta.senderDomain as { label?: string }).label ?? '')}
            </span>
          ) : null}
          {visibleEntities.map((ent, idx) => {
            const key = `${String(ent.kind ?? 'ent')}:${String(ent.value ?? idx)}`;
            return (
              <button
                key={key}
                type="button"
                className="fmail-chat-pill-btn"
                disabled={!isConnected || lookupBusyKey === key}
                title={!isConnected ? '重新验证邮箱后可用' : undefined}
                onClick={() => void handleLookupEntity(ent, key)}
              >
                {String(ent.value ?? ent.label ?? '')}
              </button>
            );
          })}
        </div>
      ) : null}
      {Object.keys(lookupFacts).length > 0 ? (
        <div className="fmail-chat-card-meta" role="status">
          {Object.entries(lookupFacts).map(([key, fact]) => (
            <div key={key}>{fact}</div>
          ))}
        </div>
      ) : null}
      {note ? <p className="fmail-chat-card-meta" role="status">{note}</p> : null}
    </div>
  );
}

export interface MailToolViewCardProps {
  store: MailSharedStore;
  block?: { meta?: unknown; content?: Array<{ type?: string; text?: string }> };
  phase?: string;
  showLoginButton?: boolean;
  sessionId?: string | null;
}

function MailDlpConfirmBody({ store, meta }: { store: MailSharedStore; meta: Record<string, unknown> }) {
  const [dismissed, setDismissed] = React.useState(false);
  const messageId = typeof meta.messageId === 'string' ? meta.messageId : '';
  const folderId = typeof meta.folderId === 'string' ? meta.folderId : undefined;
  const subject = typeof meta.subject === 'string' && meta.subject.trim() ? meta.subject.trim() : '';
  if (dismissed) {
    return <p className="fmail-chat-card-meta">已取消本次敏感内容交接</p>;
  }
  return (
    <>
      <div className="fmail-chat-card-head">
        <h4 className="fmail-chat-card-title fmail-wb-card-title-row">
          <IconShieldCheck size={14} />
          <span>敏感内容交接确认</span>
        </h4>
        <span className="fmail-auth-pill" data-tone="warn">需人工二次确认</span>
      </div>
      {subject ? <p className="fmail-chat-card-meta">主题：{subject}</p> : null}
      <p className="fmail-chat-card-note">
        {String(meta.message ?? '邮件正文命中敏感内容确认规则，请前往小原邮件工作台人工确认；确认后仅将脱敏摘要填入草稿箱，绝不会自动发送邮件。')}
      </p>
      <div className="fmail-chat-card-actions">
        <button
          type="button"
          className="fmail-chat-btn"
          onClick={() => {
            setDismissed(true);
            store.announce('已取消本次敏感内容交接');
          }}
        >
          取消
        </button>
        <button
          type="button"
          className="fmail-chat-btn"
          data-variant="primary"
          onClick={() => {
            if (messageId) {
              store.requestNavigation?.({ view: 'mail', messageId, ...(folderId ? { folderId } : {}) });
            } else {
              store.requestNavigation?.({ view: 'mail' });
            }
            store.openMailPanel?.();
          }}
        >
          打开工作台确认
        </button>
      </div>
    </>
  );
}

export function MailToolViewCard({ store, block, phase = 'result', showLoginButton = true, sessionId }: MailToolViewCardProps) {
  if (phase !== 'result') {
    return (
      <div className="fmail-chat-card">
        <p className="fmail-chat-card-meta">正在查询小原邮件…</p>
      </div>
    );
  }
  const meta = metaFromBlock(block);
  if (!meta) return null;

  const authMeta = mailAuthMetaOf(meta);
  if (authMeta) {
    return <MailAuthOnboardingCard store={store} meta={authMeta} showActionButton={showLoginButton} />;
  }

  const navigateMail = (item: { id?: string; messageId?: string; folderId?: string; messageFolderId?: string }) => {
    const id = item.messageId ?? item.id ?? '';
    const folderId = item.messageFolderId ?? item.folderId;
    openRightPaneOrFallback(store, 'read', id, folderId, sessionId);
  };

  if (meta.kind === 'mail-dlp-confirm') {
    return (
      <div className="fmail-chat-card" data-tone="warn" data-testid="fmail-dlp-confirm-card">
        <MailDlpConfirmBody store={store} meta={meta} />
      </div>
    );
  }

  if (meta.kind === 'mail-error') {
    return (
      <div className="fmail-chat-card">
        <h4 className="fmail-chat-card-title fmail-wb-card-title-row"><IconMail size={14} /><span>小原邮件</span></h4>
        <p className="fmail-chat-card-note">{String(meta.message ?? '请求未完成')}</p>
      </div>
    );
  }

  if (meta.kind === 'mail-status') {
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title fmail-wb-card-title-row"><IconMail size={14} /><span>小原邮件状态</span></h4>
          <div className="fmail-chat-card-actions">
            <span className="fmail-auth-pill">已连接</span>
            <button
              type="button"
              className="fmail-chat-btn"
              onClick={() => {
                store.requestNavigation?.({ view: 'mail' });
                store.openMailPanel?.();
              }}
            >
              打开工作台
            </button>
          </div>
        </div>
        <div className="fmail-chat-card-stats">
          <span>{String(meta.email ?? '')}</span>
          <button
            type="button"
            className="fmail-chat-pill-btn"
            onClick={() => {
              store.requestNavigation?.({ view: 'mail' });
              store.openMailPanel?.();
            }}
          >
            未读 {Number(meta.unreadClean ?? 0)}
          </button>
          <button
            type="button"
            className="fmail-chat-pill-btn"
            onClick={() => {
              store.requestNavigation?.({ view: 'mail', openDrafts: true });
              store.openMailPanel?.();
            }}
          >
            草稿 {Number(meta.activeDrafts ?? 0)}
          </button>
          <button
            type="button"
            className="fmail-chat-pill-btn"
            onClick={() => {
              store.requestNavigation?.({ view: 'mail', openDrafts: true });
              store.openMailPanel?.();
            }}
          >
            待发 {Number(meta.pendingSends ?? 0)}
          </button>
          {Number(meta.outstandingCommitments ?? 0) > 0 ? (
            <button
              type="button"
              className="fmail-chat-pill-btn"
              data-tone="warn"
              onClick={() => {
                store.requestNavigation?.({ view: 'today', todaySubTab: 'waiting' });
                store.openMailPanel?.();
              }}
            >
              等待回执 {Number(meta.outstandingCommitments)}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (meta.kind === 'mail-search') {
    const canWrite = resolveMailAccess(store.getSnapshot()).isConnected;
    const mailItems = Array.isArray(meta.items) ? meta.items as Array<Record<string, unknown>> : [];
    const todoItems = Array.isArray(meta.todoItems) ? meta.todoItems as Array<Record<string, unknown>> : [];
    const knowledgeItems = Array.isArray(meta.knowledgeItems) ? meta.knowledgeItems as Array<Record<string, unknown>> : [];
    const mailCount = Number(meta.mailCount ?? mailItems.length);
    const todoCount = Number(meta.todoCount ?? todoItems.length);
    const knowledgeCount = Number(meta.knowledgeCount ?? knowledgeItems.length);
    const hasAny = mailItems.length > 0 || todoItems.length > 0 || knowledgeItems.length > 0 || mailCount > 0 || todoCount > 0 || knowledgeCount > 0;
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title fmail-wb-card-title-row">
            <IconSearch size={14} />
            <span>邮件检索（{String(meta.q || '全部')}）</span>
          </h4>
          <div className="fmail-chat-card-actions">
            <button
              type="button"
              className="fmail-chat-btn"
              onClick={() => {
                store.requestNavigation?.({ view: 'mail' });
                store.openMailPanel?.();
              }}
            >
              打开工作台
            </button>
          </div>
        </div>
        <div className="fmail-chat-card-stats">
          <span>邮件 {mailCount}</span>
          <button
            type="button"
            className="fmail-chat-pill-btn"
            onClick={() => {
              store.requestNavigation?.({ view: 'todos' });
              store.openMailPanel?.();
            }}
          >
            待办 {todoCount}
          </button>
          <button
            type="button"
            className="fmail-chat-pill-btn"
            onClick={() => {
              store.requestNavigation?.({ view: 'knowledge' });
              store.openMailPanel?.();
            }}
          >
            知识 {knowledgeCount}
          </button>
        </div>
        {!hasAny ? (
          <p className="fmail-chat-card-meta">暂无匹配邮件、待办或知识卡片</p>
        ) : null}
        {mailItems.length > 0 ? (
          <ul className="fmail-chat-list" role="list">
            {mailItems.map((item, idx) => (
              <li key={String(item.id ?? idx)} className="fmail-chat-row-item">
                <button
                  type="button"
                  className="fmail-chat-row-btn"
                  onClick={() => navigateMail(item as { id?: string; folderId?: string })}
                >
                  <span className="fmail-chat-row-title">
                    {String(item.subject ?? '（无主题）')}
                    {item.sender ? ` · ${String(item.sender)}` : ''}
                  </span>
                  <span>{formatPriorityLabel(typeof item.priority === 'string' ? item.priority : undefined)}</span>
                </button>
                {item.id ? (
                  <button
                    type="button"
                    className="fmail-chat-btn"
                    disabled={!canWrite}
                    title={!canWrite ? '重新验证邮箱后可用' : undefined}
                    onClick={() => openRightPaneOrFallback(store, 'reply', String(item.id), typeof item.folderId === 'string' ? item.folderId : undefined, sessionId)}
                  >
                    起草回复
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {todoItems.length > 0 ? (
          <ul className="fmail-chat-list" role="list" aria-label="匹配待办">
            {todoItems.map((item, idx) => (
              <li key={`todo:${String(item.id ?? idx)}`} className="fmail-chat-row-item">
                <button
                  type="button"
                  className="fmail-chat-row-btn"
                  onClick={() => {
                    store.requestNavigation?.({
                      view: 'todos',
                      ...(item.id ? { todoId: String(item.id) } : {}),
                    });
                    store.openMailPanel?.();
                  }}
                >
                  <span className="fmail-chat-row-title">待办：{String(item.title ?? '')}</span>
                  <span>{item.waitingOn ? `等待 ${String(item.waitingOn)}` : String(item.dueDate ?? TODO_PRIORITY_LABEL[String(item.priority ?? '')] ?? '')}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {knowledgeItems.length > 0 ? (
          <ul className="fmail-chat-list" role="list" aria-label="匹配知识">
            {knowledgeItems.map((card, idx) => (
              <li key={`kb:${String(card.id ?? idx)}`} className="fmail-chat-row-item">
                <button
                  type="button"
                  className="fmail-chat-row-btn"
                  onClick={() => {
                    store.requestNavigation?.({
                      view: 'knowledge',
                      ...(card.id ? { cardId: String(card.id) } : {}),
                    });
                    store.openMailPanel?.();
                  }}
                >
                  <span className="fmail-chat-row-title">知识：{String(card.title ?? '')}</span>
                  <span>{CARD_KIND_LABEL[String(card.kind ?? '')] ?? String(card.kind ?? '')}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  if (meta.kind === 'mail-today') {
    const canWrite = resolveMailAccess(store.getSnapshot()).isConnected;
    const items = Array.isArray(meta.items) ? meta.items as Array<Record<string, unknown>> : [];
    const viewCounts = (meta.viewCounts && typeof meta.viewCounts === 'object')
      ? meta.viewCounts as Record<string, unknown>
      : null;
    const outstandingList = Array.isArray(meta.outstandingCommitments)
      ? meta.outstandingCommitments as Array<Record<string, unknown>>
      : [];
    const outstandingCount = Number((meta.counts as Record<string, unknown> | undefined)?.outstandingCommitments ?? outstandingList.length);
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title fmail-wb-card-title-row">
            <IconSunFocus size={14} />
            <span>今日聚焦邮件</span>
          </h4>
          <div className="fmail-chat-card-actions">
            {viewCounts ? (
              <>
                <button
                  type="button"
                  className="fmail-chat-pill-btn"
                  onClick={() => {
                    store.requestNavigation?.({ view: 'today', todaySubTab: 'today' });
                    store.openMailPanel?.();
                  }}
                >
                  今天 {Number(viewCounts.today ?? 0)}
                </button>
                <button
                  type="button"
                  className="fmail-chat-pill-btn"
                  onClick={() => {
                    store.requestNavigation?.({ view: 'today', todaySubTab: 'waiting' });
                    store.openMailPanel?.();
                  }}
                >
                  等待 {Number(viewCounts.waiting ?? outstandingCount)}
                </button>
                <button
                  type="button"
                  className="fmail-chat-pill-btn"
                  onClick={() => {
                    store.requestNavigation?.({ view: 'today', todaySubTab: 'following' });
                    store.openMailPanel?.();
                  }}
                >
                  持续跟进 {Number(viewCounts.following ?? 0)}
                </button>
              </>
            ) : outstandingCount > 0 ? (
              <button
                type="button"
                className="fmail-chat-pill-btn"
                data-tone="warn"
                onClick={() => {
                  store.requestNavigation?.({ view: 'today', todaySubTab: 'waiting' });
                  store.openMailPanel?.();
                }}
              >
                等待回执 {outstandingCount}
              </button>
            ) : null}
            <button
              type="button"
              className="fmail-chat-btn"
              onClick={() => {
                store.requestNavigation?.({ view: 'today' });
                store.openMailPanel?.();
              }}
            >
              打开工作台
            </button>
          </div>
        </div>
        {meta.headline ? <p className="fmail-chat-card-meta">{String(meta.headline)}</p> : null}
        {items.length > 0 ? (
          <ul className="fmail-chat-list" role="list">
            {items.map((item, idx) => (
              <li key={String(item.id ?? idx)} className="fmail-chat-row-item">
                <button
                  type="button"
                  className="fmail-chat-row-btn"
                  onClick={() => navigateMail(item as { id?: string; folderId?: string })}
                >
                  <span className="fmail-chat-row-title">
                    {String(item.subject ?? '（无主题）')}
                    {item.sender ? ` · ${String(item.sender)}` : ''}
                    {item.replied === true ? ' · 已回复' : ''}
                  </span>
                  <span>{formatPriorityLabel(typeof item.priority === 'string' ? item.priority : undefined)}</span>
                </button>
                {item.id ? (
                  <button
                    type="button"
                    className="fmail-chat-btn"
                    disabled={!canWrite}
                    title={!canWrite ? '重新验证邮箱后可用' : undefined}
                    onClick={() => openRightPaneOrFallback(store, 'reply', String(item.id), typeof item.folderId === 'string' ? item.folderId : undefined, sessionId)}
                  >
                    起草回复
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="fmail-chat-card-meta">暂无匹配邮件</p>
        )}
        {outstandingList.length > 0 ? (
          <ul className="fmail-chat-list" role="list" aria-label="等待回执派单">
            {outstandingList.map((c, idx) => (
              <li key={`cm:${String(c.id ?? idx)}`} className="fmail-chat-row-item">
                <button
                  type="button"
                  className="fmail-chat-row-btn"
                  onClick={() => {
                    store.requestNavigation?.({ view: 'today', todaySubTab: 'waiting' });
                    store.openMailPanel?.();
                  }}
                >
                  <span className="fmail-chat-row-title">派单：{String(c.title ?? '')}</span>
                  <span>{c.deadlineDate ? `截止 ${String(c.deadlineDate)}` : '待回执'}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  }

  if (meta.kind === 'mail-briefing') {
    return <MailBriefingCard store={store} meta={meta} sessionId={sessionId} />;
  }

  if (meta.kind === 'mail-todos') {
    const items = Array.isArray(meta.items) ? meta.items as Array<Record<string, unknown>> : [];
    const overdueCount = Number(meta.overdueCount ?? 0);
    const BUCKET_LABEL: Record<string, string> = { active: '处理中', today: '今天', waiting: '等待中', following: '持续跟进' };
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title fmail-wb-card-title-row"><IconCheckCircle size={14} /><span>邮件待办（{Number(meta.total ?? items.length)}）</span></h4>
          <div className="fmail-chat-card-actions">
            {overdueCount > 0 ? (
              <span className="fmail-auth-pill" data-tone="danger">逾期 {overdueCount}</span>
            ) : null}
            <button
              type="button"
              className="fmail-chat-btn"
              onClick={() => {
                store.requestNavigation?.({ view: 'todos' });
                store.openMailPanel?.();
              }}
            >
              管理待办
            </button>
          </div>
        </div>
        {items.length > 0 ? (
          <ul className="fmail-chat-list" role="list">
            {items.map((item, idx) => {
              const due = typeof item.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(item.dueDate) ? item.dueDate : '';
              const cstToday = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
              const isOverdue = Boolean(due && due < cstToday && item.status !== 'done');
              return (
              <li key={String(item.id ?? idx)} className="fmail-chat-row-item" data-overdue={isOverdue ? 'true' : undefined}>
                <button
                  type="button"
                  className="fmail-chat-row-btn"
                  onClick={() => {
                    store.requestNavigation?.({
                      view: 'todos',
                      ...(item.id ? { todoId: String(item.id) } : {}),
                    });
                    store.openMailPanel?.();
                  }}
                >
                  <span className="fmail-chat-row-title">
                    {isOverdue ? <span className="fmail-auth-pill" data-tone="danger">逾期</span> : null}{' '}
                    {String(item.title ?? '')}
                    {item.lifecycleBucket ? ` · ${BUCKET_LABEL[String(item.lifecycleBucket)] ?? String(item.lifecycleBucket)}` : ''}
                    {item.waitingOn ? `（等待 ${String(item.waitingOn)}）` : ''}
                  </span>
                  <span>{String(item.dueDate ?? TODO_PRIORITY_LABEL[String(item.priority ?? '')] ?? '')}</span>
                </button>
                {item.messageId ? (
                  <button
                    type="button"
                    className="fmail-chat-btn"
                    onClick={() => navigateMail(item as { messageId?: string; messageFolderId?: string })}
                  >
                    查看原邮件
                  </button>
                ) : null}
              </li>
              );
            })}
          </ul>
        ) : (
          <p className="fmail-chat-card-meta">暂无待办项</p>
        )}
      </div>
    );
  }

  if (meta.kind === 'mail-knowledge') {
    const cards = Array.isArray(meta.cards) ? meta.cards as Array<Record<string, unknown>> : [];
    const templates = Array.isArray(meta.templates) ? meta.templates as Array<Record<string, unknown>> : [];
    return (
      <div className="fmail-chat-card">
        <div className="fmail-chat-card-head">
          <h4 className="fmail-chat-card-title fmail-wb-card-title-row"><IconCard size={14} /><span>知识卡片（{Number(meta.cardCount ?? cards.length)}）</span></h4>
          <div className="fmail-chat-card-actions">
            <span className="fmail-chat-card-meta">规则 {Number(meta.ruleCount ?? 0)} 条</span>
            <button
              type="button"
              className="fmail-chat-btn"
              onClick={() => {
                store.requestNavigation?.({ view: 'knowledge' });
                store.openMailPanel?.();
              }}
            >
              打开知识库
            </button>
          </div>
        </div>
        {cards.length > 0 ? (
          <ul className="fmail-chat-list" role="list">
            {cards.map((card, idx) => (
              <li key={String(card.id ?? idx)} className="fmail-chat-row-item">
                <button
                  type="button"
                  className="fmail-chat-row-btn"
                  onClick={() => {
                    store.requestNavigation?.({
                      view: 'knowledge',
                      ...(card.id ? { cardId: String(card.id) } : {}),
                    });
                    store.openMailPanel?.();
                  }}
                >
                  <span className="fmail-chat-row-title">
                    {String(card.title ?? '')}
                    {Array.isArray(card.tags) && card.tags.length > 0 ? ` · ${card.tags.slice(0, 2).map((t) => `#${String(t)}`).join(' ')}` : ''}
                  </span>
                  <span>{CARD_KIND_LABEL[String(card.kind ?? '')] ?? String(card.kind ?? '')}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="fmail-chat-card-meta">暂无已确认知识卡片</p>
        )}
        {templates.length > 0 ? (
          <div className="fmail-chat-card-stats">
            {templates.slice(0, 4).map((tpl, idx) => (
              <span key={`tpl:${String(tpl.id ?? idx)}`} className="fmail-auth-pill">
                模板：{String(tpl.name ?? '')}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  if (meta.kind === 'mail-context') {
    return <MailContextCard store={store} meta={meta} sessionId={sessionId} />;
  }

  return null;
}
