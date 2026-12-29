import * as React from 'react';
import { formatPriorityLabel } from './priority-labels.ts';
import {
  IconAlertTriangle,
  IconBriefing,
  IconCheckCircle,
  IconHourglass,
  IconMail,
  IconRefresh,
  IconSend,
  IconSunFocus,
  IconTrackReceipt,
} from './icons.tsx';
import type { MailCommitmentItem, MailSharedStore } from './types.ts';

interface TodoItem {
  id: string;
  messageId: string | null;
  messageSubject: string | null;
  messageFolderId: string | null;
  title: string;
  status: 'open' | 'done' | 'dismissed';
  priority: 'high' | 'normal' | 'low';
  dueDate: string | null;
  lifecycleBucket: 'active' | 'waiting';
  waitingOn: string;
  waitingSince: string | null;
  plannedFor: string | null;
  snoozedUntil: string | null;
  version: number;
}

interface TodaySnapshot {
  generatedAt: string;
  todayDate: string;
  counts: {
    unreadClean: number;
    snoozedCount: number;
    openTodoCount: number;
    waitingTodoCount: number;
    followingTodoCount: number;
    todayTodoCount: number;
    pendingSends: number;
    outstandingCommitments: number;
  };
  focusMessages: Array<{
    id: string;
    folderId: string;
    subject: string;
    from: { name: string; email: string };
    snippet: string;
    receivedAt: string;
    isRead: boolean;
    priority: 'P0' | 'P1' | 'P2';
    replied?: boolean;
  }>;
  pendingConfirmations: Array<{
    confirmationId: string;
    draftId: string;
    expiresAt: string;
    challengeCount: number;
  }>;
  outstandingCommitments: MailCommitmentItem[];
  views: {
    today: {
      focusMessages: TodaySnapshot['focusMessages'];
      todos: TodoItem[];
      urgentCommitments: MailCommitmentItem[];
      pendingConfirmations: TodaySnapshot['pendingConfirmations'];
    };
    waiting: {
      todos: TodoItem[];
      commitments: MailCommitmentItem[];
    };
    following: {
      todos: TodoItem[];
    };
  };
  latestRecalcReceipt: { evaluatedCount: number; changedCount: number; appliedAt: string } | null;
  briefingSummary: { headline: string; emptyWindow: boolean };
}

export interface TodayWorkbenchProps {
  store: MailSharedStore;
  initialSubTab?: 'today' | 'waiting' | 'following';
  syncVersion?: number;
  onOpenMessage: (folderId: string, messageId: string) => void;
  onOpenDraft?: (draftId: string) => void;
  onOpenBriefing: () => void;
  onOpenTodos: () => void;
}

const TIER_LABEL: Record<MailCommitmentItem['reminderTier'], string> = {
  overdue: '已逾期',
  due_today: '今天到期',
  d1: '剩 1 天',
  d3: '近 3 天',
  d7: '近 7 天',
  scheduled: '远期',
  none: '无截止',
};

const RECEIPT_LABEL: Record<'pending' | 'pending_confirmation' | 'confirmed' | 'waived', string> = {
  pending: '未回',
  pending_confirmation: '待确权',
  confirmed: '已回',
  waived: '免回',
};

function formatUpdatedAt(iso: string | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function waitingDaysLabel(sinceIso: string | null): string {
  if (!sinceIso) return '等待中';
  const diffDays = Math.max(0, Math.floor((Date.now() - Date.parse(sinceIso)) / 86_400_000));
  return diffDays === 0 ? '今日开始等待' : `已等待 ${diffDays} 天`;
}

function buildTodaySnoozePresets(nowMs = Date.now()): Array<{ key: string; label: string; iso: string }> {
  const CST_MS = 8 * 3_600_000;
  const cstNow = new Date(nowMs + CST_MS);
  const y = cstNow.getUTCFullYear();
  const m = cstNow.getUTCMonth();
  const d = cstNow.getUTCDate();
  const dow = cstNow.getUTCDay();
  const toUtcIso = (year: number, month: number, day: number, hour: number, minute: number) =>
    new Date(Date.UTC(year, month, day, hour, minute) - CST_MS).toISOString();
  const today18 = toUtcIso(y, m, d, 18, 0);
  const presets = [{ key: '2h', label: '2 小时后', iso: new Date(nowMs + 2 * 3_600_000).toISOString() }];
  if (Date.parse(today18) > nowMs + 15 * 60_000) presets.push({ key: 'today18', label: '今天 18:00', iso: today18 });
  const daysToMon = dow === 0 ? 1 : 8 - dow;
  presets.push(
    { key: 'tomorrow9', label: '明天 09:00', iso: toUtcIso(y, m, d + 1, 9, 0) },
    { key: 'nextmon9', label: '下周一 09:00', iso: toUtcIso(y, m, d + daysToMon, 9, 0) },
  );
  return presets;
}

export function TodayWorkbench({
  store,
  initialSubTab = 'today',
  syncVersion = 0,
  onOpenMessage,
  onOpenDraft,
  onOpenBriefing,
  onOpenTodos,
}: TodayWorkbenchProps) {
  const [subTab, setSubTab] = React.useState<'today' | 'waiting' | 'following'>(initialSubTab);
  const [data, setData] = React.useState<TodaySnapshot | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [errorText, setErrorText] = React.useState('');
  const [snoozeOpenMsgId, setSnoozeOpenMsgId] = React.useState<string | null>(null);
  const [newCmOpen, setNewCmOpen] = React.useState(false);
  const [cmTitle, setCmTitle] = React.useState('');
  const [cmRecipients, setCmRecipients] = React.useState('');
  const [cmDeadline, setCmDeadline] = React.useState('');
  const [cmNotes, setCmNotes] = React.useState('');

  React.useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const loadToday = React.useCallback(async () => {
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<TodaySnapshot>('/today');
      if (res.ok) setData(res.data);
      else setErrorText('加载今日聚焦失败');
    } finally {
      setLoading(false);
    }
  }, [store]);

  React.useEffect(() => {
    void loadToday();
  }, [loadToday, syncVersion]);

  const handleMarkMailDone = async (messageId: string) => {
    setBusyId(messageId);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(messageId)}/triage`, {
        method: 'PATCH',
        body: JSON.stringify({ state: 'done' }),
      });
      if (res.ok) {
        store.announce('已标为处理完成');
        await loadToday();
      } else {
        setErrorText('更新邮件状态失败');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleTodoPatch = async (todo: TodoItem, patch: Record<string, unknown>, message: string) => {
    setBusyId(todo.id);
    try {
      const res = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ expectedVersion: todo.version, ...patch }),
      });
      if (res.ok) {
        store.announce(message);
        await loadToday();
      } else {
        setErrorText('更新待办失败，请刷新重试');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleReceiptUpdate = async (commitmentId: string, receiptId: string, status: 'confirmed' | 'waived' | 'pending') => {
    setBusyId(receiptId);
    try {
      const res = await store.apiFetch(`/commitments/${encodeURIComponent(commitmentId)}/receipts/${encodeURIComponent(receiptId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        store.announce('已更新回执状态');
        await loadToday();
      } else {
        setErrorText('更新回执状态失败');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCompleteCommitment = async (item: MailCommitmentItem) => {
    setBusyId(item.id);
    try {
      const res = await store.apiFetch(`/commitments/${encodeURIComponent(item.id)}/complete`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: item.version }),
      });
      if (res.ok) {
        store.announce('派单已结案');
        await loadToday();
      } else {
        setErrorText(res.code === 'INVALID_INPUT' ? '尚有未确认回执，无法结案' : '结案失败，请刷新重试');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDraftFollowUp = async (item: MailCommitmentItem) => {
    const pendingEmails = item.receipts
      .filter((r) => r.status === 'pending' || r.status === 'pending_confirmation')
      .map((r) => r.recipientEmail);
    if (pendingEmails.length === 0) return;
    setBusyId(`follow_${item.id}`);
    try {
      const res = await store.apiFetch<{ draftId: string }>('/drafts', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'new',
          to: pendingEmails,
          subject: `提醒：${item.title}`,
          text: `各位好，\n\n关于「${item.title}」${item.deadlineDate ? `（截止日期：${item.deadlineDate}）` : ''}，请尚未确认回执的同事抽空反馈进展，感谢配合。\n`,
        }),
      });
      if (res.ok) {
        store.announce('已生成催办草稿（需在发信前人工确认）');
        onOpenDraft?.(res.data.draftId);
      } else {
        setErrorText('生成催办草稿失败');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleSnoozeFocusMessage = async (messageId: string, snoozeUntil: string) => {
    setBusyId(messageId);
    setSnoozeOpenMsgId(null);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(messageId)}/triage`, {
        method: 'PATCH',
        body: JSON.stringify({ state: 'snoozed', snoozeUntil }),
      });
      if (res.ok) {
        store.announce('已延后提醒');
        await loadToday();
      } else {
        setErrorText('延后提醒失败');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleReconcileCommitment = async (commitmentId: string) => {
    setBusyId(`rec_${commitmentId}`);
    try {
      const res = await store.apiFetch<{ matched?: number; updated?: number }>(
        `/commitments/${encodeURIComponent(commitmentId)}/reconcile`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (res.ok) {
        store.announce('已完成回执自动核对');
        await loadToday();
      } else {
        setErrorText('自动核对回执失败');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateCommitment = async (event: React.FormEvent) => {
    event.preventDefault();
    const recipients = cmRecipients
      .split(/[,，;\n\s]+/u)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!cmTitle.trim() || recipients.length === 0) {
      setErrorText('请填写派单标题与至少一位收件人邮箱');
      return;
    }
    setBusyId('create_cm');
    setErrorText('');
    try {
      const res = await store.apiFetch('/commitments', {
        method: 'POST',
        body: JSON.stringify({
          title: cmTitle.trim(),
          recipients: recipients.map((email) => ({ email })),
          deadlineDate: cmDeadline || null,
          notes: cmNotes.trim(),
        }),
      });
      if (res.ok) {
        setCmTitle('');
        setCmRecipients('');
        setCmDeadline('');
        setCmNotes('');
        setNewCmOpen(false);
        store.announce('已创建派单追踪');
        await loadToday();
      } else {
        setErrorText('创建派单失败，请检查邮箱格式');
      }
    } finally {
      setBusyId(null);
    }
  };

  const renderCommitmentsList = (list: MailCommitmentItem[], heading: string) => (
    <section className="fmail-wb-card" aria-label={heading}>
      <div className="fmail-wb-card-head">
        <h4 className="fmail-wb-card-title fmail-wb-card-title-row">
          <IconTrackReceipt size={15} />
          <span>{heading}（{list.length}）</span>
        </h4>
        {heading === '外发派单与回执追踪' ? (
          <button
            type="button"
            className="fmail-btn fmail-btn-compact"
            onClick={() => setNewCmOpen((v) => !v)}
          >
            {newCmOpen ? '收起表单' : '新建派单追踪'}
          </button>
        ) : null}
      </div>
      {heading === '外发派单与回执追踪' && newCmOpen ? (
        <form className="fmail-wb-form fmail-wb-edit-form" onSubmit={(e) => void handleCreateCommitment(e)} data-testid="fmail-new-commitment-form">
          <div className="fmail-form-grid">
            <input
              className="fmail-wb-input fmail-form-span-2"
              aria-label="派单标题"
              placeholder="派单标题"
              value={cmTitle}
              onChange={(e) => setCmTitle(e.target.value)}
            />
            <input
              className="fmail-wb-input"
              aria-label="追踪收件人邮箱"
              placeholder="收件人邮箱（逗号或空格分隔）"
              value={cmRecipients}
              onChange={(e) => setCmRecipients(e.target.value)}
            />
            <input
              type="date"
              className="fmail-wb-input"
              aria-label="截止日期"
              value={cmDeadline}
              onChange={(e) => setCmDeadline(e.target.value)}
            />
            <input
              className="fmail-wb-input fmail-form-span-2"
              aria-label="派单备注"
              placeholder="可选备注"
              value={cmNotes}
              onChange={(e) => setCmNotes(e.target.value)}
            />
          </div>
          <div className="fmail-batch-actions">
            <button type="submit" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busyId === 'create_cm'}>
              创建追踪
            </button>
          </div>
        </form>
      ) : null}
      {list.length === 0 ? (
        <div className="fmail-wb-empty">
          <IconTrackReceipt size={24} className="fmail-empty-icon" />
          <span>当前无待追踪的外发派单</span>
        </div>
      ) : (
        <ul className="fmail-wb-list" role="list">
          {list.map((item) => (
            <li key={item.id} className="fmail-wb-commitment">
              <div className="fmail-wb-item-head">
                <div className="fmail-wb-item-main">
                  <span className="fmail-wb-item-title">
                    <span className="fmail-tier-badge" data-tier={item.reminderTier}>{TIER_LABEL[item.reminderTier]}</span>{' '}
                    {item.title}
                  </span>
                  <span className="fmail-wb-item-meta">
                    {[
                      item.deadlineDate ? `截止 ${item.deadlineDate}` : '未设截止',
                      `已回 ${item.counts.confirmed}/${item.counts.total}`,
                      item.counts.pendingConfirmation > 0 ? `待确权 ${item.counts.pendingConfirmation}` : '',
                    ].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <div className="fmail-batch-actions">
                  {item.sourceMessageId && item.sourceFolderId ? (
                    <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(item.sourceFolderId!, item.sourceMessageId!)}>
                      查看原邮件
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={busyId === `rec_${item.id}`}
                    onClick={() => void handleReconcileCommitment(item.id)}
                  >
                    自动核对回执
                  </button>
                  {!item.canComplete ? (
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      disabled={busyId === `follow_${item.id}`}
                      onClick={() => void handleDraftFollowUp(item)}
                    >
                      催办草稿
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-variant={item.canComplete ? 'accent' : undefined}
                    disabled={!item.canComplete || busyId === item.id}
                    title={item.canComplete ? '所有回执已闭环，可结案' : '须全部收件人回执确认或免回后方可结案'}
                    onClick={() => void handleCompleteCommitment(item)}
                  >
                    结案
                  </button>
                </div>
              </div>
              {item.receipts.length > 0 ? (
                <div className="fmail-receipt-chips">
                  {item.receipts.map((rc) => (
                    <span key={rc.id} className="fmail-receipt-chip" data-status={rc.status}>
                      <span>{rc.recipientName || rc.recipientEmail} · {RECEIPT_LABEL[rc.status]}</span>
                      {rc.status !== 'confirmed' ? (
                        <button
                          type="button"
                          className="fmail-inline-link"
                          disabled={busyId === rc.id}
                          onClick={() => void handleReceiptUpdate(item.id, rc.id, 'confirmed')}
                        >
                          确认
                        </button>
                      ) : null}
                      {rc.status !== 'waived' && rc.status !== 'confirmed' ? (
                        <button
                          type="button"
                          className="fmail-inline-link"
                          disabled={busyId === rc.id}
                          onClick={() => void handleReceiptUpdate(item.id, rc.id, 'waived')}
                        >
                          免回
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  const todayTodos = data?.views?.today?.todos ?? [];
  const waitingTodos = data?.views?.waiting?.todos ?? [];
  const followingTodos = data?.views?.following?.todos ?? [];
  const urgentCommitments = data?.views?.today?.urgentCommitments ?? [];
  const allCommitments = data?.views?.waiting?.commitments ?? data?.outstandingCommitments ?? [];
  const pendingConfirmations = data?.pendingConfirmations ?? [];
  const plannedTodayCount = todayTodos.filter((t) => t.plannedFor === data?.todayDate).length;

  const unreadCleanCount = data?.counts?.unreadClean ?? 0;
  const outstandingCount = data?.counts?.outstandingCommitments ?? 0;
  const openTodoCount = data?.counts?.openTodoCount ?? 0;
  const pendingSendsCount = data?.counts?.pendingSends ?? 0;

  return (
    <div className="fmail-wb-scroll" data-testid="fmail-today-workbench">
      <div className="fmail-wb-inner">
        <header className="fmail-page-header">
          <div className="fmail-page-header-left">
            <span className="fmail-page-icon" aria-hidden="true"><IconSunFocus size={18} /></span>
            <div className="fmail-page-title-group">
              <h3 className="fmail-page-title">今日聚焦</h3>
              <p className="fmail-page-subtitle">
                {data?.briefingSummary?.headline ?? '汇总重点来信、外发派单回执与待处理任务'}
                {data?.generatedAt ? ` · 更新于 ${formatUpdatedAt(data.generatedAt)}` : ''}
              </p>
            </div>
          </div>
          <div className="fmail-page-header-actions">
            <div className="fmail-workspace-tabs" role="tablist" aria-label="今日三视图切换">
              {([
                ['today', `今天 ${todayTodos.length + (data?.focusMessages?.length ?? 0)}`],
                ['waiting', `等待中 ${waitingTodos.length + allCommitments.length}`],
                ['following', `持续跟踪 ${followingTodos.length}`],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={subTab === key}
                  className="fmail-workspace-tab"
                  data-active={subTab === key ? 'true' : 'false'}
                  onClick={() => setSubTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button type="button" className="fmail-btn fmail-btn-compact fmail-btn-toolbar" onClick={onOpenBriefing}>
              <IconBriefing size={13} />
              <span>晨报</span>
            </button>
            <button type="button" className="fmail-btn fmail-btn-compact fmail-btn-toolbar" disabled={loading} onClick={() => void loadToday()}>
              <IconRefresh size={13} />
              <span>{loading ? '刷新中…' : '刷新'}</span>
            </button>
          </div>
        </header>

        {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

        {!data && loading ? (
          <div className="fmail-wb-loading" aria-busy="true" aria-label="正在加载今日聚焦">
            <div className="fmail-skeleton-line fmail-skeleton-md" />
            <div className="fmail-skeleton-line" />
            <div className="fmail-skeleton-line fmail-skeleton-sm" />
          </div>
        ) : null}

        {subTab === 'today' && pendingConfirmations.length > 0 ? (
          <section className="fmail-wb-card fmail-warning-banner" role="alert" data-testid="fmail-today-pending-confirmations">
            <div className="fmail-wb-card-head">
              <h4 className="fmail-wb-card-title fmail-wb-card-title-row">
                <IconAlertTriangle size={15} />
                <span>待人工确认发送（{pendingConfirmations.length}）</span>
              </h4>
            </div>
            <ul className="fmail-wb-list" role="list">
              {pendingConfirmations.map((c) => (
                <li key={c.confirmationId} className="fmail-wb-item">
                  <span className="fmail-wb-item-meta">
                    草稿待确认（{c.challengeCount} 项风险提示 · 有效期至 {formatUpdatedAt(c.expiresAt)}）
                  </span>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-variant="accent"
                    onClick={() => onOpenDraft?.(c.draftId)}
                  >
                    前往确认
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className="fmail-wb-grid">
          <div className="fmail-wb-stat">
            <div className="fmail-wb-stat-head">
              <span className="fmail-wb-stat-label">未读正常邮件</span>
              <IconMail size={14} />
            </div>
            <span className="fmail-wb-stat-value" data-tone={unreadCleanCount > 0 ? 'accent' : undefined}>{unreadCleanCount}</span>
          </div>
          <div className="fmail-wb-stat">
            <div className="fmail-wb-stat-head">
              <span className="fmail-wb-stat-label">等待回执派单</span>
              <IconHourglass size={14} />
            </div>
            <span className="fmail-wb-stat-value" data-tone={outstandingCount > 0 ? 'warn' : undefined}>{outstandingCount}</span>
          </div>
          <div className="fmail-wb-stat">
            <div className="fmail-wb-stat-head">
              <span className="fmail-wb-stat-label">活跃待办</span>
              <IconCheckCircle size={14} />
            </div>
            <span className="fmail-wb-stat-value" data-tone={openTodoCount > 0 ? 'accent' : undefined}>{openTodoCount}</span>
          </div>
          <div className="fmail-wb-stat">
            <div className="fmail-wb-stat-head">
              <span className="fmail-wb-stat-label">待处理发送</span>
              <IconSend size={14} />
            </div>
            <span className="fmail-wb-stat-value" data-tone={pendingSendsCount > 0 ? 'danger' : undefined}>{pendingSendsCount}</span>
          </div>
        </div>

      {subTab === 'today' ? (
        <>
          <section className="fmail-wb-card" aria-label="重点来信">
            <div className="fmail-wb-card-head">
              <h4 className="fmail-wb-card-title">紧急与重要待处理</h4>
            </div>
            {(data?.focusMessages ?? []).length === 0 ? (
              <p className="fmail-wb-item-meta">当前没有待处理的紧急或重要邮件。</p>
            ) : (
              <ul className="fmail-wb-list" role="list">
                {(data?.focusMessages ?? []).map((msg) => (
                  <li key={msg.id} className="fmail-wb-item">
                    <div className="fmail-wb-item-main">
                      <span className="fmail-wb-item-title">
                        <span className="fmail-prio-badge" data-prio={msg.priority}>{formatPriorityLabel(msg.priority)}</span>{' '}
                        {msg.subject || '（无主题）'}{' '}
                        {msg.replied ? <span className="fmail-badge" data-tone="ok">已回复</span> : null}
                      </span>
                      <span className="fmail-wb-item-meta">{msg.from.name || msg.from.email || '未知发件人'}</span>
                    </div>
                    <div className="fmail-batch-actions">
                      <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(msg.folderId, msg.id)}>
                        阅读
                      </button>
                      <div className="fmail-snooze-wrap">
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          disabled={busyId === msg.id}
                          aria-expanded={snoozeOpenMsgId === msg.id}
                          onClick={() => setSnoozeOpenMsgId((prev) => (prev === msg.id ? null : msg.id))}
                        >
                          延后
                        </button>
                        {snoozeOpenMsgId === msg.id ? (
                          <div className="fmail-snooze-popover" role="menu" aria-label="选择延后时间">
                            {buildTodaySnoozePresets().map((preset) => (
                              <button
                                key={preset.key}
                                type="button"
                                role="menuitem"
                                className="fmail-snooze-option"
                                onClick={() => void handleSnoozeFocusMessage(msg.id, preset.iso)}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        disabled={busyId === msg.id}
                        onClick={() => void handleMarkMailDone(msg.id)}
                      >
                        已处理
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {urgentCommitments.length > 0 ? renderCommitmentsList(urgentCommitments, '临期外发派单提醒') : null}

          <section className="fmail-wb-card" aria-label="到期待办">
            <div className="fmail-wb-card-head">
              <div className="fmail-batch-actions">
                <h4 className="fmail-wb-card-title">今日与逾期待办</h4>
                <span className="fmail-badge" data-tone={plannedTodayCount >= 5 ? 'warn' : undefined}>
                  今日已排期 {plannedTodayCount} / 5
                </span>
              </div>
              <button type="button" className="fmail-inline-link" onClick={onOpenTodos}>全部待办</button>
            </div>
            {todayTodos.length === 0 ? (
              <p className="fmail-wb-item-meta">今日暂无到期或已安排的待办。</p>
            ) : (
              <ul className="fmail-wb-list" role="list">
                {todayTodos.map((todo) => (
                  <li key={todo.id} className="fmail-wb-item">
                    <div className="fmail-wb-item-main">
                      <span className="fmail-wb-item-title">{todo.title}</span>
                      <span className="fmail-wb-item-meta">
                        {[todo.dueDate ? `截止 ${todo.dueDate}` : '', todo.plannedFor ? `计划 ${todo.plannedFor}` : ''].filter(Boolean).join(' · ') || '已到期'}
                      </span>
                    </div>
                    <div className="fmail-batch-actions">
                      <button type="button" className="fmail-btn fmail-btn-compact" disabled={busyId === todo.id} onClick={() => void handleTodoPatch(todo, { status: 'done' }, '已完成待办')}>
                        完成
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}

      {subTab === 'waiting' ? (
        <>
          {renderCommitmentsList(allCommitments, '外发派单与回执追踪')}
          <section className="fmail-wb-card" aria-label="等待中的待办">
            <div className="fmail-wb-card-head">
              <h4 className="fmail-wb-card-title">等待他人反馈的待办（{waitingTodos.length}）</h4>
            </div>
            {waitingTodos.length === 0 ? (
              <p className="fmail-wb-item-meta">暂无处于等待状态的待办。</p>
            ) : (
              <ul className="fmail-wb-list" role="list">
                {waitingTodos.map((todo) => (
                  <li key={todo.id} className="fmail-wb-item">
                    <div className="fmail-wb-item-main">
                      <span className="fmail-wb-item-title">{todo.title}</span>
                      <span className="fmail-wb-item-meta">
                        {[todo.waitingOn ? `等待：${todo.waitingOn}` : '', waitingDaysLabel(todo.waitingSince)].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                    <div className="fmail-batch-actions">
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        disabled={busyId === todo.id}
                        onClick={() => void handleTodoPatch(todo, { lifecycleBucket: 'active', waitingOn: '' }, '已转为处理中')}
                      >
                        转为处理中
                      </button>
                      <button type="button" className="fmail-btn fmail-btn-compact" disabled={busyId === todo.id} onClick={() => void handleTodoPatch(todo, { status: 'done' }, '已完成待办')}>
                        完成
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}

      {subTab === 'following' ? (
        <section className="fmail-wb-card" aria-label="持续跟踪待办">
          <div className="fmail-wb-card-head">
            <h4 className="fmail-wb-card-title">持续跟踪（{followingTodos.length}）</h4>
            <button type="button" className="fmail-inline-link" onClick={onOpenTodos}>管理待办</button>
          </div>
          {followingTodos.length === 0 ? (
            <p className="fmail-wb-item-meta">暂无远期或未排期跟踪项。</p>
          ) : (
            <ul className="fmail-wb-list" role="list">
              {followingTodos.map((todo) => (
                <li key={todo.id} className="fmail-wb-item">
                  <div className="fmail-wb-item-main">
                    <span className="fmail-wb-item-title">{todo.title}</span>
                    <span className="fmail-wb-item-meta">{todo.dueDate ? `截止 ${todo.dueDate}` : '未设截止日'}</span>
                  </div>
                  <div className="fmail-batch-actions">
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      disabled={busyId === todo.id || !data?.todayDate}
                      onClick={() => void handleTodoPatch(todo, { plannedFor: data?.todayDate }, '已安排到今天')}
                    >
                      安排今天
                    </button>
                    <button type="button" className="fmail-btn fmail-btn-compact" disabled={busyId === todo.id} onClick={() => void handleTodoPatch(todo, { status: 'done' }, '已完成待办')}>
                      完成
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

        {data?.latestRecalcReceipt ? (
          <footer className="fmail-wb-footer-meta" data-testid="fmail-today-recalc-receipt">
            最近规则重算：评估 {data.latestRecalcReceipt.evaluatedCount} 封 · 变更 {data.latestRecalcReceipt.changedCount} 封 · {formatUpdatedAt(data.latestRecalcReceipt.appliedAt)}
          </footer>
        ) : null}
      </div>
    </div>
  );
}
