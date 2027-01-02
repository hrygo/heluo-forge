import * as React from 'react';
import { BriefingScheduleCard } from './BriefingScheduleCard.tsx';
import { IconBriefing, IconSparkles } from './icons.tsx';
import { formatPriorityLabel } from './priority-labels.ts';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useModalFocus } from './use-modal-focus.ts';
import { useSegmentedIndicator } from './use-segmented-indicator.tsx';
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

interface BriefingGroupMessage {
  mail_index?: number;
  id: string;
  folderId: string;
  subject?: string;
  summary?: string;
  level?: 'P0' | 'P1' | 'P2';
  risk?: string | null;
  evidence_gaps?: string[];
}

interface BriefingGroupsRecord {
  P0?: BriefingGroupMessage[];
  P1?: BriefingGroupMessage[];
  P2?: BriefingGroupMessage[];
}

interface LegacyBriefingGroup {
  key?: string;
  label?: string;
  count?: number;
  items?: Array<{ title?: string; subject?: string }>;
}

interface BriefingConnection {
  topic?: string;
  note?: string;
  mail_indices?: number[];
}

interface NormalizedBriefingGroup {
  key: string;
  level: 'P0' | 'P1' | 'P2' | null;
  label: string;
  count: number;
  items: BriefingGroupMessage[];
}

interface NormalizedBriefingConnection {
  topic: string;
  note: string;
  mail_indices: number[];
}

const BRIEFING_LEVELS: readonly ('P0' | 'P1' | 'P2')[] = ['P0', 'P1', 'P2'];

export function normalizeBriefingGroups(
  groups: BriefingGroupsRecord | LegacyBriefingGroup[] | null | undefined,
): NormalizedBriefingGroup[] {
  if (!groups) return [];
  if (Array.isArray(groups)) {
    return groups
      .filter((g): g is LegacyBriefingGroup => Boolean(g && typeof g === 'object'))
      .map((g, idx) => {
        const items: BriefingGroupMessage[] = Array.isArray(g.items)
          ? g.items.map((item, itemIdx) => ({
            id: `${String(g.key ?? idx)}_${itemIdx}`,
            folderId: '',
            subject: typeof item?.subject === 'string'
              ? item.subject
              : (typeof item?.title === 'string' ? item.title : '（无主题）'),
          }))
          : [];
        return {
          key: String(g.key ?? `legacy_${idx}`),
          level: null,
          label: typeof g.label === 'string' && g.label.trim() ? g.label.trim() : '主题分组',
          count: typeof g.count === 'number' && Number.isFinite(g.count) ? g.count : items.length,
          items,
        };
      })
      .filter((g) => g.count > 0 || g.items.length > 0);
  }
  if (typeof groups !== 'object') return [];
  const out: NormalizedBriefingGroup[] = [];
  for (const level of BRIEFING_LEVELS) {
    const rawItems = groups[level];
    if (!Array.isArray(rawItems) || rawItems.length === 0) continue;
    const items = rawItems.filter(
      (item): item is BriefingGroupMessage => Boolean(item && typeof item === 'object' && typeof item.id === 'string'),
    );
    if (items.length === 0) continue;
    out.push({
      key: level,
      level,
      label: formatPriorityLabel(level),
      count: items.length,
      items,
    });
  }
  return out;
}

export function normalizeBriefingConnections(
  connections: BriefingConnection[] | null | undefined,
): NormalizedBriefingConnection[] {
  if (!Array.isArray(connections)) return [];
  const out: NormalizedBriefingConnection[] = [];
  for (const conn of connections) {
    if (!conn || typeof conn !== 'object') continue;
    const topic = typeof conn.topic === 'string' ? conn.topic.trim() : '';
    const note = typeof conn.note === 'string' ? conn.note.trim() : '';
    const seen = new Set<number>();
    const mailIndices: number[] = [];
    if (Array.isArray(conn.mail_indices)) {
      for (const rawIdx of conn.mail_indices) {
        const num = Number(rawIdx);
        if (Number.isSafeInteger(num) && num >= 0 && !seen.has(num)) {
          seen.add(num);
          mailIndices.push(num);
        }
      }
      mailIndices.sort((a, b) => a - b);
    }
    if (!topic && !note && mailIndices.length === 0) continue;
    out.push({ topic, note, mail_indices: mailIndices });
  }
  return out;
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
  groups?: BriefingGroupsRecord | LegacyBriefingGroup[];
  connections?: BriefingConnection[];
  outstandingCommitments?: MailCommitmentItem[];
}

interface TodayPlanTodo {
  id: string;
  messageId: string | null;
  messageFolderId: string | null;
  title: string;
  dueDate: string | null;
  plannedFor: string | null;
  version: number;
}

interface TodayPlanSnapshot {
  todayDate: string;
  views?: {
    today?: { todos?: TodayPlanTodo[] };
    waiting?: { todos?: TodayPlanTodo[] };
    following?: { todos?: TodayPlanTodo[] };
  };
}

export interface BriefingDrawerProps {
  open: boolean;
  store: MailSharedStore;
  initialMode?: 'briefing' | 'plan';
  onClose: () => void;
  onOpenMessage: (folderId: string, messageId: string) => void;
  onOpenWaiting?: () => void;
  onPlanChanged?: () => void;
}

export function BriefingDrawer({ open, store, initialMode = 'briefing', onClose, onOpenMessage, onOpenWaiting, onPlanChanged }: BriefingDrawerProps) {
  const [drawerMode, setDrawerMode] = React.useState<'briefing' | 'plan'>(initialMode);
  const modeTabIndicator = useSegmentedIndicator<HTMLDivElement>(drawerMode);
  const prevOpenRef = React.useRef(false);
  const [sinceHours, setSinceHours] = React.useState(24);
  const [history, setHistory] = React.useState<BriefingHistoryItem[]>([]);
  const [selectedRunId, setSelectedRunId] = React.useState<string>('live');
  const [data, setData] = React.useState<BriefingPreview | null>(null);
  const [todayPlan, setTodayPlan] = React.useState<TodayPlanSnapshot | null>(null);
  const [loadingPlan, setLoadingPlan] = React.useState(false);
  const [planningId, setPlanningId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const [convertingId, setConvertingId] = React.useState<string | null>(null);
  const [convertedIds, setConvertedIds] = React.useState<Set<string>>(() => new Set());
  const [briefingError, setBriefingError] = React.useState('');
  const [planError, setPlanError] = React.useState('');
  const [handoffFeedback, setHandoffFeedback] = React.useState<{
    outcome: 'draft' | 'clipboard' | 'unavailable';
    text: string;
    notice: string;
  } | null>(null);
  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const drawerRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const historyReqSeqRef = React.useRef(0);
  const contentReqSeqRef = React.useRef(0);
  const planReqSeqRef = React.useRef(0);
  const skipRunFetchRef = React.useRef<string | null>(null);
  const presence = useAnimatedPresence(open, { exitMs: 130, elementRef: backdropRef });

  useModalFocus(open, drawerRef, closeRef, onClose);

  React.useEffect(() => () => {
    historyReqSeqRef.current += 1;
    contentReqSeqRef.current += 1;
    planReqSeqRef.current += 1;
  }, []);

  const loadHistory = React.useCallback(async () => {
    const seq = ++historyReqSeqRef.current;
    try {
      const res = await store.apiFetch<{ items: BriefingHistoryItem[] }>('/briefings?limit=20');
      if (seq !== historyReqSeqRef.current) return;
      if (res.ok) setHistory(res.data.items ?? []);
    } catch {
      // Ignore background history refresh failures so the active briefing stays usable.
    }
  }, [store]);

  const loadPreview = React.useCallback(async (hours: number) => {
    const seq = ++contentReqSeqRef.current;
    setLoading(true);
    setBriefingError('');
    try {
      const res = await store.apiFetch<BriefingPreview>(`/briefing-preview?sinceHours=${hours}`);
      if (seq !== contentReqSeqRef.current) return;
      if (res.ok) setData(res.data);
      else setBriefingError('生成晨报摘要失败');
    } catch {
      if (seq === contentReqSeqRef.current) setBriefingError('生成晨报摘要失败');
    } finally {
      if (seq === contentReqSeqRef.current) setLoading(false);
    }
  }, [store]);

  const loadRun = React.useCallback(async (runId: string) => {
    const seq = ++contentReqSeqRef.current;
    setLoading(true);
    setBriefingError('');
    try {
      const res = await store.apiFetch<BriefingPreview>(`/briefings/${encodeURIComponent(runId)}`);
      if (seq !== contentReqSeqRef.current) return;
      if (res.ok) setData(res.data);
      else setBriefingError('加载历史晨报失败');
    } catch {
      if (seq === contentReqSeqRef.current) setBriefingError('加载历史晨报失败');
    } finally {
      if (seq === contentReqSeqRef.current) setLoading(false);
    }
  }, [store]);

  const loadTodayPlan = React.useCallback(async () => {
    const seq = ++planReqSeqRef.current;
    setLoadingPlan(true);
    setPlanError('');
    try {
      const res = await store.apiFetch<TodayPlanSnapshot>('/today');
      if (seq !== planReqSeqRef.current) return;
      if (res.ok && res.data && typeof res.data.todayDate === 'string') {
        setTodayPlan(res.data);
      } else if (!res.ok) {
        setPlanError('加载今日待规划事项失败');
      }
    } catch {
      if (seq === planReqSeqRef.current) setPlanError('加载今日待规划事项失败');
    } finally {
      if (seq === planReqSeqRef.current) setLoadingPlan(false);
    }
  }, [store]);

  React.useEffect(() => {
    if (open && !prevOpenRef.current) {
      setDrawerMode(initialMode);
      setSelectedRunId('live');
      setConvertedIds(new Set());
      skipRunFetchRef.current = null;
    }
    prevOpenRef.current = open;
  }, [initialMode, open]);

  React.useEffect(() => {
    if (!open) {
      historyReqSeqRef.current += 1;
      contentReqSeqRef.current += 1;
      planReqSeqRef.current += 1;
      setLoading(false);
      setLoadingPlan(false);
      setHandoffFeedback(null);
      return;
    }
    setHandoffFeedback(null);
    void loadHistory();
    void loadTodayPlan();
    if (selectedRunId === 'live') {
      void loadPreview(sinceHours);
    } else if (skipRunFetchRef.current === selectedRunId) {
      skipRunFetchRef.current = null;
    } else {
      void loadRun(selectedRunId);
    }
  }, [loadHistory, loadPreview, loadRun, loadTodayPlan, open, selectedRunId, sinceHours]);

  if (!presence.mounted) return null;

  const latestRunId = history[0]?.runId ?? null;
  const isHistoricalArchive = selectedRunId !== 'live' && latestRunId !== null && selectedRunId !== latestRunId;

  const handleRunPersist = async () => {
    if (running) return;
    setRunning(true);
    setBriefingError('');
    try {
      const res = await store.apiFetch<BriefingPreview>('/briefings/run', {
        method: 'POST',
        body: JSON.stringify({ mode: 'incremental', sinceHours }),
      });
      if (res.ok && res.data.runId) {
        contentReqSeqRef.current += 1;
        skipRunFetchRef.current = res.data.runId;
        setLoading(false);
        setData(res.data);
        setSelectedRunId(res.data.runId);
        await loadHistory();
        store.announce(res.data.emptyWindow ? '本增量窗口无新增正常邮件，已记录空窗口快照' : '已生成并归档新一期晨报');
      } else {
        setBriefingError('归档新一期晨报失败');
      }
    } catch {
      setBriefingError('归档新一期晨报失败');
    } finally {
      setRunning(false);
    }
  };

  const handleConvertTodo = async (action: BriefingAction, planForToday = false) => {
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
          ...(planForToday && todayPlan?.todayDate ? { plannedFor: todayPlan.todayDate } : {}),
          provenance: 'briefing',
        }),
      });
      if (res.ok) {
        setConvertedIds((prev) => {
          const next = new Set(prev);
          next.add(action.messageId);
          return next;
        });
        await loadTodayPlan();
        onPlanChanged?.();
        store.announce(planForToday ? '已转待办并加入今天' : '已转为待办事项');
      } else {
        if (planForToday) setPlanError('转为待办失败');
        else setBriefingError('转为待办失败');
      }
    } catch {
      if (planForToday) setPlanError('转为待办失败');
      else setBriefingError('转为待办失败');
    } finally {
      setConvertingId(null);
    }
  };

  const handlePlanTodo = async (todo: TodayPlanTodo, plannedFor: string | null) => {
    if (planningId) return;
    setPlanningId(todo.id);
    setPlanError('');
    try {
      const res = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ expectedVersion: todo.version, plannedFor }),
      });
      if (res.ok) {
        await loadTodayPlan();
        onPlanChanged?.();
        store.announce(plannedFor ? '已加入今天' : '已移出今天');
      } else {
        setPlanError('更新今日排期失败，请稍后重试');
      }
    } catch {
      setPlanError('更新今日排期失败，请稍后重试');
    } finally {
      setPlanningId(null);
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

  const handleSendToChatDraft = async (forceNewSession = false) => {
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
    const firstAction = data.actions[0];
    let outcome: 'embedded' | 'session' | 'draft' | 'clipboard' | 'unavailable' = 'unavailable';
    if (typeof store.handoffToSession === 'function') {
      if (firstAction?.messageId) {
        const wireTitle = String(firstAction.title || data.headline || '晨报摘要')
          .replace(/[\r\n]+/gu, ' ')
          .replace(/\[/gu, '(')
          .replace(/\]/gu, ')')
          .trim()
          .slice(0, 120) || '晨报摘要';
        const mailRef = `forge-mail:msg:${firstAction.messageId}`;
        outcome = await store.handoffToSession({
          prompt: text,
          shortPrompt: '请结合所附邮件与上述晨报要点帮我梳理优先行动项。',
          reference: {
            source: 'forge-mail',
            ref: mailRef,
            label: wireTitle,
            appearance: 'file',
            clipboardText: `邮件：${wireTitle}`,
          },
          messageId: firstAction.messageId,
          ...(firstAction.folderId ? { folderId: firstAction.folderId } : {}),
          subject: firstAction.title || data.headline || '晨报摘要',
          spamState: 'clean',
          guidanceText: '已附带邮件引用并填入晨报摘要草稿 · 请确认后发送',
          mode: 'read',
          ...(forceNewSession ? { forceNewSession: true, sessionPolicy: 'new' as const } : {}),
        });
      } else {
        outcome = await store.handoffToSession({
          prompt: text,
          shortPrompt: '请结合上述晨报摘要帮我梳理今日优先行动。',
          guidanceText: '已填入晨报摘要草稿 · 请确认后发送',
          mode: 'read',
          ...(forceNewSession ? { forceNewSession: true, sessionPolicy: 'new' as const } : {}),
        });
      }
    } else {
      outcome = await store.handoffToChatDraft?.(text) ?? 'unavailable';
    }
    const notice = outcome === 'embedded'
      ? '已在右侧小原对话填入晨报摘要草稿（不自动发送）。'
      : outcome === 'session'
        ? '已在新对话填入晨报摘要草稿（不自动发送）。'
        : outcome === 'draft'
          ? '已填入主对话输入框（不自动发送）。'
          : outcome === 'clipboard'
            ? '当前无法直接填入输入框，已复制晨报摘要到剪贴板，请前往主对话粘贴。'
            : '当前无法直接填入主对话输入框，请复制下方摘要文本后前往主对话粘贴。';
    setHandoffFeedback({ outcome: outcome === 'session' || outcome === 'embedded' ? 'draft' : outcome, text, notice });
    store.announce(notice);
    if (outcome === 'embedded' || outcome === 'session') {
      onClose();
    }
  };

  const commitments = data?.outstandingCommitments ?? [];
  const plannedTodayTodos = todayPlan?.views?.today?.todos ?? [];
  const waitingTodos = todayPlan?.views?.waiting?.todos ?? [];
  const followingTodos = todayPlan?.views?.following?.todos ?? [];
  const planDateStr = todayPlan?.todayDate ?? '';
  const overdueLoadCount = planDateStr
    ? plannedTodayTodos.filter((t) => Boolean(t.dueDate && t.dueDate < planDateStr)).length
    : 0;
  const dueTodayLoadCount = planDateStr
    ? plannedTodayTodos.filter((t) => Boolean(t.dueDate && t.dueDate === planDateStr)).length
    : 0;
  const followingLoadCount = Math.max(0, plannedTodayTodos.length - overdueLoadCount - dueTodayLoadCount);
  const todayLoadCount = plannedTodayTodos.length;
  const capacityPct = Math.min(100, Math.round((todayLoadCount / 5) * 100));
  const remainingSeats = Math.max(0, 5 - todayLoadCount);
  const alreadyTodoMessageIds = new Set<string>([
    ...convertedIds,
    ...plannedTodayTodos.map((t) => t.messageId).filter((id): id is string => Boolean(id)),
    ...waitingTodos.map((t) => t.messageId).filter((id): id is string => Boolean(id)),
    ...followingTodos.map((t) => t.messageId).filter((id): id is string => Boolean(id)),
  ]);
  const candidateActions = (data?.actions ?? []).filter((a) => !alreadyTodoMessageIds.has(a.messageId));
  const plannedTodoIdSet = new Set(plannedTodayTodos.map((t) => t.id));
  const handleAdoptPromotedRisk = async (riskItem: { id: string; subject: string; risk: string }) => {
    if (convertingId || alreadyTodoMessageIds.has(riskItem.id)) return;
    setConvertingId(riskItem.id);
    try {
      const res = await store.apiFetch('/todos', {
        method: 'POST',
        body: JSON.stringify({
          title: (riskItem.subject || riskItem.risk || '跟进隐性风险邮件').slice(0, 180),
          messageId: riskItem.id,
          priority: 'high',
          ...(todayPlan?.todayDate ? { plannedFor: todayPlan.todayDate } : {}),
          provenance: 'briefing',
        }),
      });
      if (res.ok) {
        setConvertedIds((prev) => new Set([...prev, riskItem.id]));
        await loadTodayPlan();
        onPlanChanged?.();
        store.announce('已采纳为今日事项');
      } else {
        setBriefingError('采纳风险事项失败');
      }
    } catch {
      setBriefingError('采纳风险事项失败');
    } finally {
      setConvertingId(null);
    }
  };

  return (
    <div
      ref={backdropRef}
      className="fmail-wb-drawer-backdrop"
      data-motion={presence.phase}
      role="dialog"
      aria-modal="true"
      aria-label="晨报与规划"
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
                <span>晨报与规划</span>
              </h3>
              <p className="fmail-wb-item-meta">本地即时汇总，不消耗模型额度 · 自动排除垃圾与未判级邮件</p>
            </div>
            <button ref={closeRef} type="button" className="fmail-btn fmail-btn-compact" onClick={onClose}>关闭</button>
          </div>

          <div className="fmail-batch-actions">
            <div ref={modeTabIndicator.containerRef} className="fmail-workspace-tabs" role="tablist" aria-label="抽屉主视图" data-testid="fmail-briefing-mode-tabs">
              {modeTabIndicator.indicator}
              <button
                type="button"
                role="tab"
                aria-selected={drawerMode === 'briefing'}
                className="fmail-workspace-tab"
                data-active={drawerMode === 'briefing' ? 'true' : 'false'}
                onClick={() => setDrawerMode('briefing')}
              >
                晨报重点{data && !data.emptyWindow ? `（${data.counts.total}）` : ''}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerMode === 'plan'}
                className="fmail-workspace-tab"
                data-active={drawerMode === 'plan' ? 'true' : 'false'}
                onClick={() => {
                  setDrawerMode('plan');
                  void loadTodayPlan();
                }}
              >
                规划今天{todayPlan ? `（${todayLoadCount}/5）` : ''}
              </button>
            </div>
            {drawerMode === 'briefing' ? (
              <>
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
                  <IconBriefing size={13} />
                  <span>{running ? '生成中…' : '生成新一期晨报'}</span>
                </button>
                <button
                  type="button"
                  className="fmail-btn"
                  aria-label="问小原 · 解读晨报"
                  title="问小原 · 解读晨报"
                  disabled={!data || (data.emptyWindow && commitments.length === 0)}
                  onClick={(event) => void handleSendToChatDraft(Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                >
                  <IconSparkles size={13} />
                  <span>小原</span>
                </button>
              </>
            ) : null}
          </div>

          {drawerMode === 'briefing' ? (
            <>
              <p className="fmail-wb-item-meta">
                {selectedRunId === 'live'
                  ? '实时窗口仅按时间范围即时预览，不推进归档进度；点击「生成新一期晨报」才会按同步进度落档。'
                  : '归档批次按同步进度记录新增邮件快照，避免重复统计。'}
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
            </>
          ) : (
            <p className="fmail-wb-item-meta">
              将待办或晨报行动排入今日，建议健康上限为 5 项，超出仍可按需安排。
            </p>
          )}
        </div>

        <div className="fmail-wb-drawer-body">

        {drawerMode === 'plan' ? (
          <>
            <section className="fmail-wb-card" aria-label="今日承载容量" data-testid="fmail-briefing-capacity">
              <div className="fmail-wb-card-head">
                <h4 className="fmail-wb-card-title">今日已承载 {todayLoadCount} / 5</h4>
                <span className="fmail-badge" data-tone={todayLoadCount >= 5 ? 'warn' : 'ok'}>
                  {todayLoadCount >= 5 ? '已达建议上限' : `剩余 ${remainingSeats} 席位`}
                </span>
              </div>
              <div
                className="fmail-capacity-meter"
                data-tone={todayLoadCount >= 5 ? 'warn' : 'ok'}
                role="progressbar"
                aria-label="今日承载容量"
                aria-valuemin={0}
                aria-valuemax={5}
                aria-valuenow={todayLoadCount}
              >
                <span className="fmail-capacity-track" aria-hidden="true" style={{ width: '100%' }}>
                  <span className="fmail-capacity-fill" style={{ width: `${capacityPct}%` }} />
                </span>
              </div>
              <p className="fmail-wb-item-meta" data-testid="fmail-briefing-capacity-breakdown">
                已逾期 {overdueLoadCount} + 今日截止 {dueTodayLoadCount} + 持续跟进 {followingLoadCount} = {todayLoadCount} / 5
              </p>
              {todayLoadCount >= 5 ? (
                <div className="fmail-wb-conflict" role="status">
                  已达到每日建议承载 5 项；您仍可继续排入，或将非紧急项移出今天。
                </div>
              ) : null}
            </section>

            {planError ? <div className="fmail-danger-note" role="alert">{planError}</div> : null}

            <section className="fmail-wb-card" aria-label="已选入今天">
              <div className="fmail-wb-card-head">
                <h4 className="fmail-wb-card-title">已选入今天（{plannedTodayTodos.length}）</h4>
                <span className="fmail-wb-item-meta">剩余 {remainingSeats} 席位</span>
              </div>
              {plannedTodayTodos.length === 0 ? (
                <p className="fmail-wb-item-meta">今日尚未排入待办，可从下方待选工作池加入。</p>
              ) : (
                <ul className="fmail-wb-list" role="list">
                  {plannedTodayTodos.map((todo) => (
                    <li key={`today-${todo.id}`} className="fmail-wb-item">
                      <div className="fmail-wb-item-main">
                        <span className="fmail-wb-item-title">{todo.title}</span>
                        <span className="fmail-wb-item-meta">
                          {[todo.dueDate ? `截止 ${todo.dueDate}` : '', todo.plannedFor ? `计划 ${todo.plannedFor}` : ''].filter(Boolean).join(' · ') || '已到期'}
                        </span>
                      </div>
                      <div className="fmail-batch-actions">
                        {todo.messageId && todo.messageFolderId ? (
                          <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(todo.messageFolderId!, todo.messageId!)}>
                            查看原邮件
                          </button>
                        ) : null}
                        {todo.plannedFor && !(todo.dueDate && planDateStr && todo.dueDate <= planDateStr) ? (
                          <button
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            disabled={planningId === todo.id}
                            onClick={() => void handlePlanTodo(todo, null)}
                          >
                            移出今天
                          </button>
                        ) : (
                          <span className="fmail-badge" data-tone="accent">已在今天</span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="fmail-wb-card" aria-label="待选工作池">
              <h4 className="fmail-wb-card-title">待选工作池（持续跟进 {followingTodos.length} · 晨报行动 {candidateActions.length}）</h4>
              {loadingPlan && !todayPlan ? (
                <p className="fmail-wb-item-meta">正在加载待规划事项…</p>
              ) : followingTodos.length === 0 && candidateActions.length === 0 ? (
                <p className="fmail-wb-item-meta">当前没有待排期的持续跟进待办或未转晨报行动。</p>
              ) : (
                <ul className="fmail-wb-list" role="list">
                  {followingTodos.map((todo) => {
                    const alreadyPlanned = plannedTodoIdSet.has(todo.id);
                    return (
                    <li key={`plan-todo-${todo.id}`} className="fmail-wb-item">
                      <div className="fmail-wb-item-main">
                        <span className="fmail-wb-item-title">
                          {todo.title}
                          {alreadyPlanned ? <span className="fmail-badge" data-tone="ok"> 已在今天</span> : null}
                        </span>
                        <span className="fmail-wb-item-meta">{todo.dueDate ? `截止 ${todo.dueDate}` : '未设截止日'}</span>
                      </div>
                      <div className="fmail-batch-actions">
                        {todo.messageId && todo.messageFolderId ? (
                          <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(todo.messageFolderId!, todo.messageId!)}>
                            查看原邮件
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant="accent"
                          disabled={alreadyPlanned || planningId === todo.id || !todayPlan?.todayDate}
                          onClick={() => void handlePlanTodo(todo, todayPlan?.todayDate ?? null)}
                        >
                          {alreadyPlanned ? '已在今天' : '+ 加入今天'}
                        </button>
                      </div>
                    </li>
                    );
                  })}
                  {candidateActions.map((action) => (
                    <li key={`plan-act-${action.messageId}`} className="fmail-wb-item">
                      <div className="fmail-wb-item-main">
                        <span className="fmail-wb-item-title">
                          <span className="fmail-prio-badge" data-prio={action.level}>{formatPriorityLabel(action.level)}</span>{' '}
                          {action.title}
                        </span>
                        <span className="fmail-wb-item-meta">
                          {action.deadlineDisplay.deadline ? `晨报建议 · 截止 ${action.deadlineDisplay.deadline}` : '晨报建议行动'}
                        </span>
                      </div>
                      <div className="fmail-batch-actions">
                        <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(action.folderId, action.messageId)}>
                          查看原邮件
                        </button>
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant="accent"
                          disabled={convertingId === action.messageId || !todayPlan?.todayDate}
                          onClick={() => void handleConvertTodo(action, true)}
                        >
                          {convertingId === action.messageId ? '排入中…' : '转待办并加入今天'}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <div className="fmail-wb-plan-footer">
              <button type="button" className="fmail-btn" data-variant="primary" onClick={onClose}>
                完成规划
              </button>
            </div>
          </>
        ) : (
        <>

        {isHistoricalArchive ? (
          <div className="fmail-wb-conflict" role="status" data-testid="fmail-briefing-archive-banner">
            正在查看历史晨报归档（{data?.reportDate}{(data?.batchSeq ?? 1) > 1 ? ` 第 ${data?.batchSeq} 批` : ''}）· 非今日最新快照
          </div>
        ) : null}

        {briefingError ? <div className="fmail-danger-note" role="alert">{briefingError}</div> : null}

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
                {data.counts.p0 > 0 ? <span className="fmail-briefing-kpi" data-tone="danger">紧急 {data.counts.p0}</span> : null}
                {data.counts.p1 > 0 ? <span className="fmail-briefing-kpi" data-tone="warn">重要 {data.counts.p1}</span> : null}
                {data.counts.p2 > 0 ? <span className="fmail-briefing-kpi">普通 {data.counts.p2}</span> : null}
                {data.signals.risk_count > 0 ? <span className="fmail-briefing-kpi" data-tone="danger">风险 {data.signals.risk_count}</span> : null}
                {data.signals.gap_count > 0 ? <span className="fmail-briefing-kpi" data-tone="warn">缺口 {data.signals.gap_count}</span> : null}
              </div>
            </div>

            {data.promotedP2Risks.length > 0 ? (
              <div className="fmail-wb-conflict">
                <strong>普通邮件隐性风险提示（不重复计入总数）：</strong>
                <ul className="fmail-wb-list" role="list">
                  {data.promotedP2Risks.map((item) => (
                    <li key={item.id} className="fmail-wb-item">
                      <span className="fmail-wb-item-title">{item.subject || '（无主题）'}：{item.risk}</span>
                      <div className="fmail-batch-actions">
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant="accent"
                          disabled={convertingId === item.id || alreadyTodoMessageIds.has(item.id) || !todayPlan?.todayDate}
                          onClick={() => void handleAdoptPromotedRisk(item)}
                        >
                          {alreadyTodoMessageIds.has(item.id) ? '已采纳' : '+ 采纳为今天'}
                        </button>
                        <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(item.folderId, item.id)}>查看原邮件</button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {(() => {
              const visibleConns = normalizeBriefingConnections(data.connections);
              if (visibleConns.length === 0) return null;
              const normalizedGroups = normalizeBriefingGroups(data.groups);
              const mailByIndex = new Map<number, BriefingGroupMessage>();
              for (const group of normalizedGroups) {
                for (const item of group.items) {
                  if (typeof item.mail_index === 'number' && Number.isSafeInteger(item.mail_index) && item.mail_index >= 0) {
                    mailByIndex.set(item.mail_index, item);
                  }
                }
              }
              const firstIdx = visibleConns[0].mail_indices[0];
              const corrMsg = firstIdx !== undefined ? mailByIndex.get(firstIdx) : undefined;
              return (
                <div className="fmail-briefing-corr-banner" role="status" data-testid="fmail-briefing-corr-banner">
                  <strong>跨邮件关联（{visibleConns.length}）</strong>
                  <span>{visibleConns.map((c) => c.topic || c.note).filter(Boolean).slice(0, 2).join(' · ')}</span>
                  {corrMsg?.id && corrMsg?.folderId ? (
                    <button
                      type="button"
                      className="fmail-inline-link"
                      onClick={() => onOpenMessage(corrMsg.folderId, corrMsg.id)}
                    >
                      查看关联邮件 →
                    </button>
                  ) : null}
                </div>
              );
            })()}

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
                          disabled={convertingId === action.messageId || alreadyTodoMessageIds.has(action.messageId)}
                          onClick={() => void handleConvertTodo(action)}
                        >
                          {alreadyTodoMessageIds.has(action.messageId) ? '已转待办' : convertingId === action.messageId ? '转换中…' : '转待办'}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {(() => {
              const normalizedGroups = normalizeBriefingGroups(data.groups);
              const normalizedConnections = normalizeBriefingConnections(data.connections);
              const hasGroupedMessages = normalizedGroups.some((g) => g.items.length > 0 || g.count > 0);
              if (!hasGroupedMessages && normalizedConnections.length === 0) return null;
              const mailByIndex = new Map<number, BriefingGroupMessage>();
              for (const group of normalizedGroups) {
                for (const item of group.items) {
                  if (typeof item.mail_index === 'number' && Number.isSafeInteger(item.mail_index) && item.mail_index >= 0) {
                    mailByIndex.set(item.mail_index, item);
                  }
                }
              }
              return (
                <details className="fmail-diag-drawer" data-testid="fmail-briefing-groups-connections">
                  <summary className="fmail-diag-summary">查看主题分组与跨邮件关联</summary>
                  <div className="fmail-diag-body">
                    {normalizedGroups.map((group) => (
                      <div key={group.key} className="fmail-wb-card">
                        <div className="fmail-diag-row">
                          <span>
                            {group.level ? (
                              <span className="fmail-prio-badge" data-prio={group.level}>{group.label}</span>
                            ) : (
                              group.label
                            )}
                          </span>
                          <span>{group.count} 封</span>
                        </div>
                        {group.items.length > 0 ? (
                          <ul className="fmail-wb-list" role="list">
                            {group.items.slice(0, 5).map((item) => (
                              <li key={`${group.key}:${item.id}`} className="fmail-wb-item">
                                <div className="fmail-wb-item-main">
                                  <span className="fmail-wb-item-title">{item.subject || '（无主题）'}</span>
                                  {item.risk ? <span className="fmail-wb-item-meta">{item.risk}</span> : null}
                                </div>
                                {item.folderId ? (
                                  <button
                                    type="button"
                                    className="fmail-btn fmail-btn-compact"
                                    onClick={() => onOpenMessage(item.folderId, item.id)}
                                  >
                                    查看原邮件
                                  </button>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {group.items.length > 5 ? (
                          <p className="fmail-wb-item-meta">其余 {group.items.length - 5} 封</p>
                        ) : null}
                      </div>
                    ))}
                    {normalizedConnections.map((conn, idx) => {
                      const resolvedMessages = conn.mail_indices
                        .map((mailIdx) => mailByIndex.get(mailIdx))
                        .filter((msg): msg is BriefingGroupMessage => Boolean(msg && msg.folderId));
                      return (
                        <div key={`conn:${idx}`} className="fmail-wb-card">
                          <div className="fmail-diag-row">
                            <span>{conn.topic || '跨邮件关联'}</span>
                            <span>
                              {[
                                conn.note,
                                conn.mail_indices.length > 0 ? `涉及 ${conn.mail_indices.length} 封` : '',
                              ].filter(Boolean).join(' · ')}
                            </span>
                          </div>
                          {resolvedMessages.length > 0 ? (
                            <div className="fmail-batch-actions">
                              {resolvedMessages.slice(0, 4).map((msg) => (
                                <button
                                  key={`conn-msg:${idx}:${msg.id}`}
                                  type="button"
                                  className="fmail-btn fmail-btn-compact"
                                  onClick={() => onOpenMessage(msg.folderId, msg.id)}
                                >
                                  {msg.subject || '查看原邮件'}
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </details>
              );
            })()}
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
        <BriefingScheduleCard store={store} compact />
        </>
        )}
        </div>
      </div>
    </div>
  );
}
