import * as React from 'react';
import { IconBriefing, IconSend, IconSparkles } from './icons.tsx';
import { formatPriorityLabel } from './priority-labels.ts';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useModalFocus } from './use-modal-focus.ts';
import type { MailCommitmentItem, MailSharedStore } from './types.ts';

interface BriefingAction {
  messageId: string;
  folderId: string;
  title: string;
  level: 'P0' | 'P1' | 'P2';
  priority: string;
  deadlineDisplay: { deadline: string | null; hasConflict: boolean; conflicts: Array<{ dates: string[] }> };
}

interface BriefingHistoryItem {
  runId: string;
  reportDate: string;
  batchSeq: number;
  status: 'ready' | 'empty' | 'failed';
  headline: string;
  counts: { total: number; p0: number; p1: number; p2: number };
  createdAt: string;
}

interface BriefingPreview {
  runId?: string;
  reportDate?: string;
  batchSeq?: number;
  mode: string;
  sinceHours: number;
  emptyWindow: boolean;
  headline: string;
  counts: { total: number; p0: number; p1: number; p2: number };
  signals: {
    risk_count: number;
    action_create_count: number;
    action_relate_count: number;
    action_suggest_count: number;
    gap_count: number;
  };
  promotedP2Risks: Array<{ id: string; folderId: string; subject: string; risk: string }>;
  actions: BriefingAction[];
  groups?: Array<{ key?: string; label?: string; count?: number; items?: Array<{ title?: string; subject?: string }> }>;
  connections?: Array<{ label?: string; summary?: string }>;
  outstandingCommitments?: MailCommitmentItem[];
}

export interface BriefingDrawerProps {
  open: boolean;
  store: MailSharedStore;
  onClose: () => void;
  onOpenMessage: (folderId: string, messageId: string) => void;
  onOpenWaiting?: () => void;
}

export function BriefingDrawer({ open, store, onClose, onOpenMessage, onOpenWaiting }: BriefingDrawerProps) {
  const [sinceHours, setSinceHours] = React.useState(24);
  const [history, setHistory] = React.useState<BriefingHistoryItem[]>([]);
  const [selectedRunId, setSelectedRunId] = React.useState<string>('live');
  const [data, setData] = React.useState<BriefingPreview | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const [convertingId, setConvertingId] = React.useState<string | null>(null);
  const [convertedIds, setConvertedIds] = React.useState<Set<string>>(() => new Set());
  const [errorText, setErrorText] = React.useState('');
  const [handoffFeedback, setHandoffFeedback] = React.useState<{
    outcome: 'draft' | 'clipboard' | 'unavailable';
    text: string;
    notice: string;
  } | null>(null);
  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const drawerRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const presence = useAnimatedPresence(open, { exitMs: 130, elementRef: backdropRef });

  useModalFocus(open, drawerRef, closeRef, onClose);

  const loadHistory = React.useCallback(async () => {
    const res = await store.apiFetch<{ items: BriefingHistoryItem[] }>('/briefings?limit=20');
    if (res.ok) setHistory(res.data.items ?? []);
  }, [store]);

  const loadPreview = React.useCallback(async (hours: number) => {
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<BriefingPreview>(`/briefing-preview?sinceHours=${hours}`);
      if (res.ok) setData(res.data);
      else setErrorText('生成晨报摘要失败');
    } finally {
      setLoading(false);
    }
  }, [store]);

  const loadRun = React.useCallback(async (runId: string) => {
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<BriefingPreview>(`/briefings/${encodeURIComponent(runId)}`);
      if (res.ok) setData(res.data);
      else setErrorText('加载历史晨报失败');
    } finally {
      setLoading(false);
    }
  }, [store]);

  React.useEffect(() => {
    if (!open) {
      setHandoffFeedback(null);
      return;
    }
    setHandoffFeedback(null);
    void loadHistory();
    if (selectedRunId === 'live') void loadPreview(sinceHours);
    else void loadRun(selectedRunId);
  }, [loadHistory, loadPreview, loadRun, open, selectedRunId, sinceHours]);

  if (!presence.mounted) return null;

  const latestRunId = history[0]?.runId ?? null;
  const isHistoricalArchive = selectedRunId !== 'live' && latestRunId !== null && selectedRunId !== latestRunId;

  const handleRunPersist = async () => {
    setRunning(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<BriefingPreview>('/briefings/run', {
        method: 'POST',
        body: JSON.stringify({ mode: 'incremental', sinceHours }),
      });
      if (res.ok && res.data.runId) {
        setData(res.data);
        setSelectedRunId(res.data.runId);
        await loadHistory();
        store.announce(res.data.emptyWindow ? '本增量窗口无新增正常邮件，已记录空窗口快照' : '已生成并归档新一期晨报');
      } else {
        setErrorText('归档新一期晨报失败');
      }
    } finally {
      setRunning(false);
    }
  };

  const handleConvertTodo = async (action: BriefingAction) => {
    if (convertingId || convertedIds.has(action.messageId)) return;
    setConvertingId(action.messageId);
    try {
      const res = await store.apiFetch('/todos', {
        method: 'POST',
        body: JSON.stringify({
          title: action.title.slice(0, 180),
          messageId: action.messageId,
          priority: action.level === 'P0' ? 'high' : action.level === 'P1' ? 'normal' : 'low',
          ...(action.deadlineDisplay.deadline ? { dueDate: action.deadlineDisplay.deadline } : {}),
          provenance: 'briefing',
        }),
      });
      if (res.ok) {
        setConvertedIds((prev) => {
          const next = new Set(prev);
          next.add(action.messageId);
          return next;
        });
        store.announce('已转为待办事项');
      } else {
        setErrorText('转为待办失败');
      }
    } finally {
      setConvertingId(null);
    }
  };

  const copyBriefingText = async (text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        setHandoffFeedback({ outcome: 'clipboard', text, notice: '已复制晨报摘要到剪贴板，请前往主对话粘贴。' });
        return;
      } catch {
        // Keep manual selection box visible.
      }
    }
    setHandoffFeedback({ outcome: 'unavailable', text, notice: '当前无法访问剪贴板，请选中下方文本手动复制。' });
  };

  const handleSendToChatDraft = async () => {
    if (!data) return;
    const summaryLines = [
      '请结合以下小原邮件晨报摘要帮我梳理今日优先行动：',
      data.headline,
      ...data.actions.slice(0, 6).map((a) => {
        const conflictDates = a.deadlineDisplay.hasConflict
          ? (a.deadlineDisplay.conflicts ?? []).flatMap((c) => c.dates ?? []).filter(Boolean).join(' / ')
          : '';
        const suffix = conflictDates
          ? `（多口径期限冲突：${conflictDates}）`
          : a.deadlineDisplay.deadline
            ? `（截止 ${a.deadlineDisplay.deadline}）`
            : '';
        return `- [${formatPriorityLabel(a.level)}] ${a.title}${suffix}`;
      }),
    ];
    if (data.promotedP2Risks.length > 0) {
      summaryLines.push('隐性风险提示：');
      for (const risk of data.promotedP2Risks.slice(0, 4)) {
        summaryLines.push(`- ${risk.subject || '（无主题）'}：${risk.risk}`);
      }
    }
    const openCommitments = data.outstandingCommitments ?? [];
    if (openCommitments.length > 0) {
      summaryLines.push('未闭环外发派单：');
      for (const item of openCommitments.slice(0, 4)) {
        summaryLines.push(`- ${item.title}（已回 ${item.counts.confirmed}/${item.counts.total}${item.deadlineDate ? ` · 截止 ${item.deadlineDate}` : ''}）`);
      }
    }
    const text = summaryLines.join('\n');
    const outcome = await store.handoffToChatDraft?.(text) ?? 'unavailable';
    const notice = outcome === 'draft'
      ? '已填入主对话输入框（不自动发送）。'
      : outcome === 'clipboard'
        ? '当前无法直接填入输入框，已复制晨报摘要到剪贴板，请前往主对话粘贴。'
        : '当前无法直接填入主对话输入框，请复制下方摘要文本后前往主对话粘贴。';
    setHandoffFeedback({ outcome, text, notice });
    store.announce(notice);
  };

  const commitments = data?.outstandingCommitments ?? [];

  return (
    <div
      ref={backdropRef}
      className="fmail-wb-drawer-backdrop"
      data-motion={presence.phase}
      role="dialog"
      aria-modal="true"
      aria-label="邮件晨报"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="fmail-wb-drawer" data-motion={presence.phase} ref={drawerRef} tabIndex={-1} data-testid="fmail-briefing-drawer">
        <div className="fmail-wb-drawer-head">
          <div className="fmail-wb-card-head fmail-wb-head-top">
            <div>
              <h3 className="fmail-wb-card-title fmail-wb-card-title-row">
                <IconBriefing size={16} />
                <span>邮件晨报</span>
              </h3>
              <p className="fmail-wb-item-meta">本地即时汇总，不消耗模型额度 · 自动排除垃圾与未判级邮件</p>
            </div>
            <button ref={closeRef} type="button" className="fmail-btn fmail-btn-compact" onClick={onClose}>关闭</button>
          </div>

          <div className="fmail-batch-actions">
            <div className="fmail-workspace-tabs" role="tablist" aria-label="晨报视图模式">
              <button
                type="button"
                role="tab"
                aria-selected={selectedRunId === 'live'}
                className="fmail-workspace-tab"
                data-active={selectedRunId === 'live' ? 'true' : 'false'}
                onClick={() => setSelectedRunId('live')}
              >
                实时窗口预览
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={selectedRunId !== 'live'}
                className="fmail-workspace-tab"
                data-active={selectedRunId !== 'live' ? 'true' : 'false'}
                disabled={history.length === 0}
                onClick={() => {
                  if (history[0]?.runId) setSelectedRunId(history[0].runId);
                }}
              >
                归档批次
              </button>
            </div>
            <select
              className="fmail-wb-select"
              aria-label="切换历史晨报"
              value={selectedRunId}
              onChange={(e) => setSelectedRunId(e.target.value)}
            >
              <option value="live">实时窗口预览</option>
              {history.map((item) => (
                <option key={item.runId} value={item.runId}>
                  {item.reportDate}{item.batchSeq > 1 ? `（第 ${item.batchSeq} 批）` : ''} · {item.status === 'empty' ? '空窗口' : `${item.counts.total} 封`}
                </option>
              ))}
            </select>
            <button type="button" className="fmail-btn" data-variant="accent" disabled={running} onClick={() => void handleRunPersist()}>
              <IconSparkles size={13} />
              <span>{running ? '生成中…' : '生成新一期晨报'}</span>
            </button>
            <button type="button" className="fmail-btn" disabled={!data || data.emptyWindow} onClick={() => void handleSendToChatDraft()}>
              <IconSend size={13} />
              <span>填入对话草稿深挖</span>
            </button>
          </div>

          <p className="fmail-wb-item-meta">
            {selectedRunId === 'live'
              ? '实时窗口仅按时间范围即时预览，不推进归档游标；点击「生成新一期晨报」才会按增量游标落档。'
              : '归档批次按增量游标记录新增邮件快照，避免重复统计。'}
          </p>

          {selectedRunId === 'live' ? (
            <div className="fmail-batch-actions">
              {([24, 72, 168] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  className="fmail-prio-chip"
                  data-active={sinceHours === h ? 'true' : 'false'}
                  onClick={() => setSinceHours(h)}
                >
                  近 {h} 小时
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="fmail-wb-drawer-body">

        {isHistoricalArchive ? (
          <div className="fmail-wb-conflict" role="status" data-testid="fmail-briefing-archive-banner">
            正在查看历史晨报归档（{data?.reportDate}{(data?.batchSeq ?? 1) > 1 ? ` 第 ${data?.batchSeq} 批` : ''}）· 非今日最新快照
          </div>
        ) : null}

        {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

        {handoffFeedback ? (
          <div className="fmail-wb-card fmail-briefing-handoff" role="status" aria-live="polite" data-testid="fmail-briefing-handoff-status">
            <div className="fmail-wb-item-head">
              <span className="fmail-wb-item-meta">{handoffFeedback.notice}</span>
              <div className="fmail-batch-actions">
                {handoffFeedback.outcome !== 'draft' ? (
                  <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => void copyBriefingText(handoffFeedback.text)}>
                    复制摘要
                  </button>
                ) : null}
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  data-variant="accent"
                  onClick={() => {
                    store.openChatView?.();
                    onClose();
                  }}
                >
                  前往主对话
                </button>
                <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => setHandoffFeedback(null)}>
                  收起
                </button>
              </div>
            </div>
            {handoffFeedback.outcome === 'unavailable' ? (
              <textarea
                readOnly
                className="fmail-wb-textarea"
                aria-label="待复制晨报摘要"
                value={handoffFeedback.text}
                onFocus={(e) => e.currentTarget.select?.()}
              />
            ) : null}
          </div>
        ) : null}

        {loading && !data ? (
          <div className="fmail-wb-loading" aria-busy="true" aria-label="正在整理晨报">
            <div className="fmail-skeleton-line fmail-skeleton-md" />
            <div className="fmail-skeleton-line" />
            <div className="fmail-skeleton-line fmail-skeleton-sm" />
          </div>
        ) : data?.emptyWindow ? (
          <p className="fmail-wb-item-meta">本窗口无新增正常邮件。</p>
        ) : data ? (
          <>
            <div className="fmail-wb-card">
              <strong>{data.headline}</strong>
              <div className="fmail-briefing-kpis" aria-label="晨报分级统计">
                <span className="fmail-briefing-kpi" data-tone={data.counts.p0 > 0 ? 'danger' : undefined}>紧急 {data.counts.p0}</span>
                <span className="fmail-briefing-kpi" data-tone={data.counts.p1 > 0 ? 'warn' : undefined}>重要 {data.counts.p1}</span>
                <span className="fmail-briefing-kpi">普通 {data.counts.p2}</span>
                <span className="fmail-briefing-kpi" data-tone={data.signals.risk_count > 0 ? 'danger' : undefined}>风险 {data.signals.risk_count}</span>
                <span className="fmail-briefing-kpi" data-tone={data.signals.gap_count > 0 ? 'warn' : undefined}>缺口 {data.signals.gap_count}</span>
              </div>
            </div>

            {data.promotedP2Risks.length > 0 ? (
              <div className="fmail-wb-conflict">
                <strong>普通邮件隐性风险提示（不重复计入总数）：</strong>
                <ul className="fmail-wb-list" role="list">
                  {data.promotedP2Risks.map((item) => (
                    <li key={item.id} className="fmail-wb-item">
                      <span className="fmail-wb-item-title">{item.subject || '（无主题）'}：{item.risk}</span>
                      <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(item.folderId, item.id)}>查看原邮件</button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <section className="fmail-wb-card" aria-label="排序后的行动项">
              <h4 className="fmail-wb-card-title">建议跟进行动（{data.actions.length}）</h4>
              {data.actions.length === 0 ? (
                <p className="fmail-wb-item-meta">当前窗口未提取到明确行动项。</p>
              ) : (
                <ul className="fmail-wb-list" role="list">
                  {data.actions.map((action) => (
                    <li key={action.messageId} className="fmail-wb-item">
                      <div className="fmail-wb-item-main">
                        <span className="fmail-wb-item-title">
                          <span className="fmail-prio-badge" data-prio={action.level}>{formatPriorityLabel(action.level)}</span>{' '}
                          {action.title}
                        </span>
                        <span className="fmail-wb-item-meta">
                          {action.deadlineDisplay.hasConflict
                            ? `检测到多口径期限冲突${(action.deadlineDisplay.conflicts ?? []).flatMap((c) => c.dates ?? []).filter(Boolean).length > 0 ? `（${(action.deadlineDisplay.conflicts ?? []).flatMap((c) => c.dates ?? []).filter(Boolean).join(' / ')}）` : ''}，请核对原邮件`
                            : action.deadlineDisplay.deadline
                              ? `截止 ${action.deadlineDisplay.deadline}`
                              : '未标注明确截止日'}
                        </span>
                      </div>
                      <div className="fmail-batch-actions">
                        <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(action.folderId, action.messageId)}>查看原邮件</button>
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          disabled={convertingId === action.messageId || convertedIds.has(action.messageId)}
                          onClick={() => void handleConvertTodo(action)}
                        >
                          {convertedIds.has(action.messageId) ? '已转待办' : convertingId === action.messageId ? '转换中…' : '转待办'}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {(Array.isArray(data.groups) && data.groups.length > 0) || (Array.isArray(data.connections) && data.connections.length > 0) ? (
              <details className="fmail-diag-drawer">
                <summary className="fmail-diag-summary">查看主题分组与跨邮件关联</summary>
                <div className="fmail-diag-body">
                  {(data.groups ?? []).map((g, idx) => (
                    <div key={g.key ?? idx} className="fmail-diag-row">
                      <span>{g.label ?? '主题分组'}</span>
                      <span>{typeof g.count === 'number' ? `${g.count} 封` : `${(g.items ?? []).length} 项`}</span>
                    </div>
                  ))}
                  {(data.connections ?? []).map((c, idx) => (
                    <div key={idx} className="fmail-diag-row">
                      <span>{c.label ?? '关联'}</span>
                      <span>{c.summary ?? ''}</span>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </>
        ) : null}

        {commitments.length > 0 ? (
          <section className="fmail-wb-card" aria-label="未闭环外发派单">
            <div className="fmail-wb-card-head">
              <h4 className="fmail-wb-card-title">未闭环外发派单（{commitments.length}）</h4>
              {onOpenWaiting ? (
                <button type="button" className="fmail-inline-link" onClick={() => { onClose(); onOpenWaiting(); }}>
                  前往等待中
                </button>
              ) : null}
            </div>
            <ul className="fmail-wb-list" role="list">
              {commitments.slice(0, 5).map((item) => (
                <li key={item.id} className="fmail-wb-item">
                  <div className="fmail-wb-item-main">
                    <span className="fmail-wb-item-title">{item.title}</span>
                    <span className="fmail-wb-item-meta">
                      已回 {item.counts.confirmed}/{item.counts.total}{item.deadlineDate ? ` · 截止 ${item.deadlineDate}` : ''}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
            {commitments.length > 5 ? (
              <p className="fmail-wb-item-meta">其余 {commitments.length - 5} 项请前往「等待中」查看。</p>
            ) : null}
          </section>
        ) : null}
        </div>
      </div>
    </div>
  );
}
