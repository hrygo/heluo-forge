import * as React from 'react';
import { IconCheck, IconCheckCircle, IconClock, IconListPlus, IconShieldCheck } from './icons.tsx';
import { resolveMailAccess, type MailSharedStore } from './types.ts';

export const MAIL_CREATE_TODO_ACTION = 'forge-mail.create-todo';

export interface CreateTodoCardDetails {
  title: string;
  messageId?: string | null;
  dueDate?: string | null;
  priority?: 'high' | 'normal' | 'low';
  waitingOn?: string;
  plannedFor?: string | null;
}

export interface ActionCardProposal {
  cardId: string;
  turn?: number;
  action: string;
  title: string;
  brief: string;
  details: Record<string, unknown>;
}

export interface ActionCardDecision {
  cardId: string;
  action: string;
  phase: string;
  data?: Record<string, unknown>;
}

export type ActionCardActResult =
  | { status: 'settled'; decision: ActionCardDecision }
  | { status: 'refused'; reason: string }
  | { status: 'unconfirmed'; reason?: string };

export interface MailActionCardBodyProps {
  proposal: ActionCardProposal;
  decision?: ActionCardDecision;
  sessionId?: string;
  summary?: React.ReactNode;
  fallback?: React.ReactNode;
  Folded?: React.ComponentType<{ text: string }>;
  act: (verb: string, payload?: unknown) => Promise<ActionCardActResult | undefined>;
  t?: (key: string, params?: Record<string, unknown>) => string;
  store?: MailSharedStore | null;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const PRIORITIES = new Set(['high', 'normal', 'low']);

function isRealCalendarDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

function parseClientDetails(raw: unknown): CreateTodoCardDetails | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  if (!title || title.length > 200) return null;

  let messageId: string | null | undefined;
  if (obj.messageId !== undefined && obj.messageId !== null && obj.messageId !== '') {
    if (typeof obj.messageId !== 'string') return null;
    const trimmed = obj.messageId.trim();
    if (!trimmed || trimmed.length > 128) return null;
    messageId = trimmed;
  } else if (obj.messageId === null) {
    messageId = null;
  }

  let dueDate: string | null | undefined;
  if (obj.dueDate !== undefined && obj.dueDate !== null && obj.dueDate !== '') {
    if (typeof obj.dueDate !== 'string') return null;
    const trimmed = obj.dueDate.trim();
    if (!isRealCalendarDate(trimmed)) return null;
    dueDate = trimmed;
  } else if (obj.dueDate === null) {
    dueDate = null;
  }

  let plannedFor: string | null | undefined;
  if (obj.plannedFor !== undefined && obj.plannedFor !== null && obj.plannedFor !== '') {
    if (typeof obj.plannedFor !== 'string') return null;
    const trimmed = obj.plannedFor.trim();
    if (!isRealCalendarDate(trimmed)) return null;
    plannedFor = trimmed;
  } else if (obj.plannedFor === null) {
    plannedFor = null;
  }

  let priority: 'high' | 'normal' | 'low' = 'normal';
  if (obj.priority !== undefined && obj.priority !== null && obj.priority !== '') {
    if (typeof obj.priority !== 'string' || !PRIORITIES.has(obj.priority)) return null;
    priority = obj.priority as 'high' | 'normal' | 'low';
  }

  let waitingOn = '';
  if (obj.waitingOn !== undefined && obj.waitingOn !== null) {
    if (typeof obj.waitingOn !== 'string') return null;
    waitingOn = obj.waitingOn.trim();
    if (waitingOn.length > 120) return null;
  }

  return {
    title,
    ...(messageId !== undefined ? { messageId } : {}),
    ...(dueDate !== undefined ? { dueDate } : {}),
    priority,
    ...(waitingOn ? { waitingOn } : {}),
    ...(plannedFor !== undefined ? { plannedFor } : {}),
  };
}

function formatPriorityText(priority: 'high' | 'normal' | 'low'): string {
  if (priority === 'high') return '高优';
  if (priority === 'low') return '低优';
  return '普通';
}

function formatTodoStatusBadge(status: unknown): { label: string; tone: 'ok' | 'warn' | 'muted' } {
  if (status === 'done') return { label: '已完成', tone: 'ok' };
  if (status === 'dismissed') return { label: '已忽略', tone: 'muted' };
  if (status === 'deleted') return { label: '已删除', tone: 'warn' };
  return { label: '待处理', tone: 'warn' };
}

function formatRefusedReason(reason: string | undefined): string {
  switch (reason) {
    case 'access-denied':
      return '当前企业身份或邮箱未就绪，请先连接小原邮件后重试。';
    case 'not-live-root':
      return '请在原主会话中操作此待办提议。';
    case 'closing':
      return '邮件服务正在重载，请稍后重试。';
    case 'unavailable':
      return '当前无法创建该邮件待办，请前往小原邮件工作台查看。';
    case 'unconfirmed':
      return '暂未确认待办创建结果，请刷新待办列表核对。';
    default:
      return '暂未完成待办创建，请稍后重试。';
  }
}

function formatFailedCode(errorCode: unknown): string {
  if (errorCode === 'NOT_FOUND') {
    return '未找到关联邮件（可能已被删除或移动），请前往小原邮件核对。';
  }
  if (errorCode === 'INVALID_INPUT') {
    return '关联邮件未通过正常邮件校验（如垃圾邮件或参数无效），未创建待办。';
  }
  return '创建本地邮件待办失败，请重试或前往小原邮件手工记录。';
}

/**
 * F24 action-card body registered against `dsh-client-ui-action-cards` (`forge-mail.create-todo`).
 * Strictly local todo creation only — never sends, replies, or mutates mail messages.
 */
export function MailActionCardBody({
  proposal,
  decision,
  fallback,
  Folded,
  act,
  store,
}: MailActionCardBodyProps) {
  const details = React.useMemo(() => parseClientDetails(proposal?.details), [proposal?.details]);
  const [pendingVerb, setPendingVerb] = React.useState<'create' | 'dismiss' | null>(null);
  const [errorText, setErrorText] = React.useState('');
  const [snap, setSnap] = React.useState(() => (typeof store?.getSnapshot === 'function' ? store.getSnapshot() : null));

  React.useEffect(() => {
    if (typeof store?.getSnapshot !== 'function' || typeof store?.subscribe !== 'function') {
      setSnap(null);
      return undefined;
    }
    setSnap(store.getSnapshot());
    return store.subscribe(() => setSnap(store.getSnapshot()));
  }, [store]);

  if (!details) {
    return <>{fallback ?? null}</>;
  }

  const access = snap ? resolveMailAccess(snap) : null;
  const degraded = Boolean(
    snap && (
      snap.iamDenied
      || snap.bootstrap?.legacyConflict?.detected === true
      || !access?.isConnected
    ),
  );
  const degradedMessage = snap?.iamDenied
    ? '当前企业身份未就绪，暂无法写入邮件待办。'
    : snap?.bootstrap?.legacyConflict?.detected === true
      ? '检测到旧版外部邮件扩展仍在运行，停用后可恢复待办提议操作。'
      : '邮箱未连接或处于本机只读模式，重新验证后可写入邮件待办。';

  const phase = decision?.phase;
  const data = decision?.data && typeof decision.data === 'object' ? decision.data : {};
  const isSettledCreated = phase === 'created' || phase === 'reconciled';
  const isDismissed = phase === 'dismissed';
  const isFailed = phase === 'failed';
  const todoId = typeof data.todoId === 'string' && data.todoId ? data.todoId : '';
  const todoStatusInfo = formatTodoStatusBadge(data.todoStatus);
  const busy = pendingVerb !== null;

  const pillText = isSettledCreated
    ? (phase === 'reconciled' ? '已对账' : '已记入待办')
    : isDismissed
      ? '已忽略'
      : isFailed
        ? '未创建'
        : '仅写入本地';

  const pillTone = isSettledCreated
    ? 'ok'
    : isFailed
      ? 'danger'
      : isDismissed
        ? 'muted'
        : 'warn';

  const handleAction = async (verb: 'create' | 'dismiss') => {
    if (busy) return;
    setPendingVerb(verb);
    setErrorText('');
    try {
      const result = await act(verb);
      if (!result) {
        setErrorText(formatRefusedReason(undefined));
      } else if (result.status === 'refused') {
        setErrorText(formatRefusedReason(result.reason));
      } else if (result.status === 'unconfirmed') {
        setErrorText(formatRefusedReason('unconfirmed'));
      } else if (result.status === 'settled' && result.decision.phase === 'failed') {
        setErrorText(formatFailedCode(result.decision.data?.errorCode));
      }
    } catch {
      setErrorText(formatRefusedReason(undefined));
    } finally {
      setPendingVerb(null);
    }
  };

  const handleViewTodos = () => {
    store?.requestNavigation?.({ view: 'todos', ...(todoId ? { todoId } : {}) });
    store?.openMailPanel?.();
  };

  return (
    <div
      className="fmail-chat-card fmail-action-card"
      data-testid="fmail-action-card"
      data-action={MAIL_CREATE_TODO_ACTION}
      data-phase={phase ?? 'proposed'}
    >
      <div className="fmail-chat-card-head">
        <div className="fmail-action-card-title-group">
          <span className="fmail-action-card-icon" aria-hidden="true">
            {isSettledCreated ? <IconCheckCircle size={15} /> : <IconListPlus size={15} />}
          </span>
          <div className="fmail-action-card-summary">
            <strong className="fmail-chat-card-title" data-testid="fmail-action-card-persisted-title">
              {details.title}
            </strong>
            {proposal.brief ? (
              Folded ? <Folded text={proposal.brief} /> : <p className="fmail-chat-card-meta">{proposal.brief}</p>
            ) : null}
          </div>
        </div>
        <span className="fmail-auth-pill" data-tone={pillTone}>{pillText}</span>
      </div>

      <div className="fmail-action-card-chips">
        <span className="fmail-action-chip" data-priority={details.priority ?? 'normal'}>
          优先级：{formatPriorityText(details.priority ?? 'normal')}
        </span>
        {details.dueDate ? (
          <span className="fmail-action-chip">
            <IconClock size={12} />
            <span>截止 {details.dueDate}</span>
          </span>
        ) : null}
        {details.plannedFor ? (
          <span className="fmail-action-chip">计划 {details.plannedFor}</span>
        ) : null}
        {details.waitingOn ? (
          <span className="fmail-action-chip">等待：{details.waitingOn}</span>
        ) : null}
      </div>

      {isSettledCreated ? (
        <>
          <p className="fmail-action-card-guard">
            <IconShieldCheck size={12} />
            <span>已通过企业身份与正常邮件校验 · 仅写本地待办，不触发发信</span>
          </p>
          <div className="fmail-action-card-receipt" data-testid="fmail-action-card-receipt">
            <div className="fmail-action-card-receipt-copy">
              <span className="fmail-action-card-receipt-title">
                {todoId ? `已记入本地待办（#${todoId}）` : '已记入本地待办'}
              </span>
              <span className="fmail-auth-pill" data-tone={todoStatusInfo.tone}>{todoStatusInfo.label}</span>
              <span className="fmail-chat-card-meta">已回告小原：仅同步编号与状态，正文不回流模型</span>
            </div>
            {store ? (
              <button
                type="button"
                className="fmail-chat-btn"
                data-testid="fmail-action-card-view-todos"
                onClick={handleViewTodos}
              >
                查看待办
              </button>
            ) : null}
          </div>
        </>
      ) : isDismissed ? (
        <p className="fmail-chat-card-meta fmail-action-card-dismissed" data-testid="fmail-action-card-dismissed">
          已忽略此提议
        </p>
      ) : (
        <>
          {degraded ? (
            <p className="fmail-action-card-error" role="status" data-testid="fmail-action-card-degraded">
              {degradedMessage}
            </p>
          ) : null}
          {errorText || isFailed ? (
            <p className="fmail-action-card-error" role="alert" data-testid="fmail-action-card-error">
              {errorText || formatFailedCode(data.errorCode)}
            </p>
          ) : null}
          <div className="fmail-action-card-footer">
            <p className="fmail-action-card-guard">
              <IconShieldCheck size={12} />
              <span>点击确认后将校验企业身份与关联邮件 · 仅写本地待办，不触发发信</span>
            </p>
            <div className="fmail-action-card-actions">
              <button
                type="button"
                className="fmail-chat-btn"
                data-testid="fmail-action-card-dismiss-btn"
                disabled={busy}
                onClick={() => void handleAction('dismiss')}
              >
                {pendingVerb === 'dismiss' ? '正在忽略…' : '暂不需要'}
              </button>
              {!degraded ? (
                <button
                  type="button"
                  className="fmail-chat-btn"
                  data-variant="primary"
                  data-testid="fmail-action-card-create-btn"
                  disabled={busy}
                  onClick={() => void handleAction('create')}
                >
                  <IconCheck size={12} />
                  <span>
                    {pendingVerb === 'create'
                      ? '正在记录…'
                      : (isFailed ? '重试创建' : '转为邮件待办')}
                  </span>
                </button>
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
