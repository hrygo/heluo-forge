import * as React from 'react';
import { AvatarBadge, WorkspaceState } from '@heluo/forge-ui/patterns';
import { formatPriorityLabel } from './priority-labels.ts';
import { decodeHtmlEntities } from './text-utils.ts';
import {
  EmptyTodayIllustration,
  IconAlertTriangle,
  IconRefresh,
  IconSparkles,
  IconSunFocus,
  IconTrackReceipt,
} from './icons.tsx';
import { useFixedPopoverStyle } from './use-fixed-popover-style.ts';
import { useInlineConfirm } from './use-inline-confirm.ts';
import { useSegmentedIndicator } from './use-segmented-indicator.tsx';
import type { MailCommitmentItem, MailDetail, MailSharedStore } from './types.ts';

interface TodoSubstep {
  id: string;
  text: string;
  done: boolean;
}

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
  substeps?: TodoSubstep[];
  version: number;
}

interface TodaySnapshot {
  generatedAt: string;
  todayDate: string;
  counts: {
    inboxUnread?: number;
    unreadClean: number;
    cachedInboxUnread?: number;
    inboxHasMore?: boolean;
    snoozedCount: number;
    openTodoCount: number;
    waitingTodoCount: number;
    followingTodoCount: number;
    todayTodoCount: number;
    completedTodayCount?: number;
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
  todayUnreadMessages?: TodaySnapshot['focusMessages'];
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
      unreadFallback?: TodaySnapshot['focusMessages'];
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
  briefingSummary: {
    headline: string;
    emptyWindow: boolean;
    signals?: {
      risk_count?: number;
      action_create_count?: number;
      action_relate_count?: number;
      action_suggest_count?: number;
    };
  };
}

export interface TodayWorkbenchProps {
  store: MailSharedStore;
  initialSubTab?: 'today' | 'waiting' | 'following';
  subTabNonce?: number;
  syncVersion?: number;
  highlightedCommitmentId?: string | null;
  onOpenMessage: (folderId: string, messageId: string) => void;
  onOpenDraft?: (draftId: string, context?: { commitmentId?: string }) => void;
  onOpenBriefing: () => void;
  onOpenPlan?: () => void;
  onOpenTodos: () => void;
  onGoMail?: () => void;
  onGoDrafts?: () => void;
  onHandoffToChat?: (message: MailDetail, forceNewSession?: boolean) => void;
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
  pending: '待回复',
  pending_confirmation: '待确认',
  confirmed: '已确认',
  waived: '豁免',
};

function formatUpdatedAt(iso: string | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const date = new Date(ts);
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear()
    && date.getMonth() === yesterday.getMonth()
    && date.getDate() === yesterday.getDate()
  ) {
    return '昨天';
  }
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
}

function waitingDaysLabel(sinceIso: string | null): string {
  if (!sinceIso) return '等待中';
  const diffDays = Math.max(0, Math.floor((Date.now() - Date.parse(sinceIso)) / 86_400_000));
  return diffDays === 0 ? '今日开始等待' : `已等待 ${diffDays} 天`;
}

function addIsoDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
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

function extractMailExcerpt(msg: MailDetail | null | undefined): string {
  if (!msg) return '';
  let raw = '';
  if (msg.bodyView?.kind === 'text') {
    raw = msg.bodyView.text ?? '';
  } else if (msg.bodyView?.kind === 'html') {
    raw = decodeHtmlEntities(
      (msg.bodyView.sanitizedHtml ?? '')
        .replace(/<style[\s\S]*?<\/style>/giu, ' ')
        .replace(/<script[\s\S]*?<\/script>/giu, ' ')
        .replace(/<[^>]+>/gu, ' '),
    );
  }
  const normalized = raw.replace(/\s+/gu, ' ').trim();
  return normalized.slice(0, 360);
}

type CockpitSelection = { kind: 'focus' | 'unread' | 'todo' | 'commitment'; id: string };

export function TodayWorkbench({
  store,
  initialSubTab = 'today',
  subTabNonce = 0,
  syncVersion = 0,
  highlightedCommitmentId = null,
  onOpenMessage,
  onOpenDraft,
  onOpenBriefing,
  onOpenPlan,
  onOpenTodos,
  onGoMail,
  onGoDrafts,
  onHandoffToChat,
}: TodayWorkbenchProps) {
  const [subTab, setSubTab] = React.useState<'today' | 'waiting' | 'following'>(initialSubTab);
  const subTabIndicator = useSegmentedIndicator<HTMLDivElement>(subTab);
  const [storeSnap, setStoreSnap] = React.useState(() => (typeof store?.getSnapshot === 'function' ? store.getSnapshot() : null));
  const [data, setData] = React.useState<TodaySnapshot | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [handoffBusyId, setHandoffBusyId] = React.useState<string | null>(null);
  const handoffSeqRef = React.useRef(0);
  const [errorText, setErrorText] = React.useState('');
  const [snoozeOpenMsgId, setSnoozeOpenMsgId] = React.useState<string | null>(null);
  const [detailMailSnoozeOpen, setDetailMailSnoozeOpen] = React.useState(false);
  const [todoSnoozeOpen, setTodoSnoozeOpen] = React.useState(false);
  const [customSnoozeDate, setCustomSnoozeDate] = React.useState('');
  const [newSubstepText, setNewSubstepText] = React.useState('');
  const [lastTodoUndo, setLastTodoUndo] = React.useState<{ todoId: string; prevStatus: TodoItem['status']; version: number } | null>(null);
  const todoUndoTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const todoSnoozeBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const todoSnoozeMenuRef = React.useRef<HTMLDivElement | null>(null);
  const mailSnoozeBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const mailSnoozeMenuRef = React.useRef<HTMLDivElement | null>(null);
  const detailMailSnoozeBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const detailMailSnoozeMenuRef = React.useRef<HTMLDivElement | null>(null);
  const { style: todoSnoozeStyle, placement: todoSnoozePlacement } = useFixedPopoverStyle(
    todoSnoozeOpen,
    todoSnoozeBtnRef,
    { align: 'left', minWidth: 184, maxWidth: 260, zIndex: 100, gap: 4, popoverRef: todoSnoozeMenuRef },
  );
  const { style: mailSnoozeStyle, placement: mailSnoozePlacement } = useFixedPopoverStyle(
    Boolean(snoozeOpenMsgId),
    mailSnoozeBtnRef,
    { align: 'right', minWidth: 172, maxWidth: 240, zIndex: 100, gap: 4, popoverRef: mailSnoozeMenuRef },
  );
  const { style: detailMailSnoozeStyle, placement: detailMailSnoozePlacement } = useFixedPopoverStyle(
    detailMailSnoozeOpen,
    detailMailSnoozeBtnRef,
    { align: 'right', minWidth: 172, maxWidth: 240, zIndex: 100, gap: 4, popoverRef: detailMailSnoozeMenuRef },
  );
  const [triageUndo, setTriageUndo] = React.useState<{ messageId: string; label: string } | null>(null);
  const triageUndoTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const todayReqSeqRef = React.useRef(0);
  const cockpitDetailSeqRef = React.useRef(0);
  const todoEvidenceSeqRef = React.useRef(0);
  const [selectedCockpit, setSelectedCockpit] = React.useState<CockpitSelection | null>(null);
  const [cockpitDetail, setCockpitDetail] = React.useState<{
    id: string;
    loading: boolean;
    excerpt: string;
    error: string;
  } | null>(null);
  const [todoEvidence, setTodoEvidence] = React.useState<{
    messageId: string;
    spamState: string;
    excerpt: string;
  } | null>(null);
  const [newCmOpen, setNewCmOpen] = React.useState(false);
  const [cmTitle, setCmTitle] = React.useState('');
  const [cmRecipients, setCmRecipients] = React.useState('');
  const [cmDeadline, setCmDeadline] = React.useState('');
  const [cmNotes, setCmNotes] = React.useState('');
  const [editingCmId, setEditingCmId] = React.useState<string | null>(null);
  const [editCmTitle, setEditCmTitle] = React.useState('');
  const [editCmRecipients, setEditCmRecipients] = React.useState('');
  const [editCmDeadline, setEditCmDeadline] = React.useState('');
  const [editCmNotes, setEditCmNotes] = React.useState('');
  const pendingCmConfirm = useInlineConfirm<{ id: string; kind: 'cancel' | 'delete' }>(6000);

  React.useEffect(() => (
    typeof store?.subscribe === 'function' && typeof store?.getSnapshot === 'function'
      ? store.subscribe(() => setStoreSnap(store.getSnapshot()))
      : undefined
  ), [store]);

  React.useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab, subTabNonce]);

  React.useEffect(() => () => {
    todayReqSeqRef.current += 1;
    handoffSeqRef.current += 1;
    cockpitDetailSeqRef.current += 1;
    todoEvidenceSeqRef.current += 1;
    if (triageUndoTimerRef.current) clearTimeout(triageUndoTimerRef.current);
    if (todoUndoTimerRef.current) clearTimeout(todoUndoTimerRef.current);
  }, []);

  const effectiveCockpit = React.useMemo<CockpitSelection | null>(() => {
    if (!data) return null;
    const focus = data.focusMessages ?? [];
    const todos = data.views?.today?.todos ?? [];
    const cms = data.views?.today?.urgentCommitments ?? [];
    const unread = data.todayUnreadMessages ?? data.views?.today?.unreadFallback ?? [];
    if (selectedCockpit) {
      if (selectedCockpit.kind === 'focus' && focus.some((m) => m.id === selectedCockpit.id)) return selectedCockpit;
      if (selectedCockpit.kind === 'todo' && todos.some((t) => t.id === selectedCockpit.id)) return selectedCockpit;
      if (selectedCockpit.kind === 'commitment' && cms.some((c) => c.id === selectedCockpit.id)) return selectedCockpit;
      if (selectedCockpit.kind === 'unread' && unread.some((m) => m.id === selectedCockpit.id)) return selectedCockpit;
    }
    if (focus[0]) return { kind: 'focus', id: focus[0].id };
    if (todos[0]) return { kind: 'todo', id: todos[0].id };
    if (cms[0]) return { kind: 'commitment', id: cms[0].id };
    if (unread[0]) return { kind: 'unread', id: unread[0].id };
    return null;
  }, [data, selectedCockpit]);

  const cockpitMailId = subTab === 'today' && effectiveCockpit && (effectiveCockpit.kind === 'focus' || effectiveCockpit.kind === 'unread')
    ? effectiveCockpit.id
    : null;

  React.useEffect(() => {
    if (!cockpitMailId) {
      setCockpitDetail(null);
      return undefined;
    }
    const seq = ++cockpitDetailSeqRef.current;
    setCockpitDetail({ id: cockpitMailId, loading: true, excerpt: '', error: '' });
    void (async () => {
      try {
        const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(cockpitMailId)}`);
        if (seq !== cockpitDetailSeqRef.current) return;
        if (res.ok && res.data) {
          setCockpitDetail({ id: cockpitMailId, loading: false, excerpt: extractMailExcerpt(res.data), error: '' });
        } else {
          setCockpitDetail({ id: cockpitMailId, loading: false, excerpt: '', error: '加载正文摘要失败，可直接点击阅读' });
        }
      } catch {
        if (seq !== cockpitDetailSeqRef.current) return;
        setCockpitDetail({ id: cockpitMailId, loading: false, excerpt: '', error: '加载正文摘要失败，可直接点击阅读' });
      }
    })();
    return () => {
      cockpitDetailSeqRef.current += 1;
    };
  }, [cockpitMailId, store]);

  const cockpitTodoMessageId = React.useMemo(() => {
    if (subTab !== 'today' || effectiveCockpit?.kind !== 'todo' || !data) return null;
    const found = (data.views?.today?.todos ?? []).find((t) => t.id === effectiveCockpit.id);
    return found?.messageId ?? null;
  }, [data, effectiveCockpit, subTab]);

  React.useEffect(() => {
    if (!cockpitTodoMessageId) {
      setTodoEvidence(null);
      return undefined;
    }
    const seq = ++todoEvidenceSeqRef.current;
    void (async () => {
      try {
        const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(cockpitTodoMessageId)}`);
        if (seq !== todoEvidenceSeqRef.current) return;
        if (res.ok && res.data) {
          setTodoEvidence({
            messageId: cockpitTodoMessageId,
            spamState: res.data.spamState ?? 'unknown',
            excerpt: res.data.spamState === 'clean' ? extractMailExcerpt(res.data) : '',
          });
        } else {
          setTodoEvidence(null);
        }
      } catch {
        if (seq === todoEvidenceSeqRef.current) setTodoEvidence(null);
      }
    })();
    return () => {
      todoEvidenceSeqRef.current += 1;
    };
  }, [cockpitTodoMessageId, store]);

  const handleHandoffFocusMessage = async (messageId: string, forceNewSession = false) => {
    if (!onHandoffToChat || handoffBusyId === messageId) return;
    const seq = ++handoffSeqRef.current;
    setHandoffBusyId(messageId);
    try {
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(messageId)}`);
      if (seq !== handoffSeqRef.current) return;
      if (res.ok && res.data) {
        if (res.data.spamState !== 'clean') {
          store.announce('垃圾或未完成安全检查的邮件不可发送给小原');
          return;
        }
        onHandoffToChat(res.data, forceNewSession);
      } else {
        store.announce('加载原邮件失败，请稍后重试');
      }
    } catch {
      if (seq === handoffSeqRef.current) store.announce('加载原邮件失败，请稍后重试');
    } finally {
      if (seq === handoffSeqRef.current) setHandoffBusyId(null);
    }
  };

  const handleUndoFocusTriage = async (messageId: string) => {
    setBusyId(`undo_${messageId}`);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(messageId)}/triage/undo`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (triageUndoTimerRef.current) clearTimeout(triageUndoTimerRef.current);
      setTriageUndo(null);
      if (res.ok) {
        store.announce('已撤销状态变更');
        await loadToday();
      } else {
        store.announce('撤销窗口已过期');
      }
    } finally {
      setBusyId(null);
    }
  };

  const showTriageUndo = (messageId: string, label: string) => {
    if (triageUndoTimerRef.current) clearTimeout(triageUndoTimerRef.current);
    setTriageUndo({ messageId, label });
    triageUndoTimerRef.current = setTimeout(() => setTriageUndo(null), 15_000);
    if (typeof store.showToast === 'function') {
      store.showToast({
        kind: 'undo',
        message: label,
        actionLabel: '撤销',
        expiresAt: Date.now() + 15_000,
        onAction: () => {
          void handleUndoFocusTriage(messageId);
        },
      });
    }
  };

  const loadToday = React.useCallback(async () => {
    const seq = ++todayReqSeqRef.current;
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<TodaySnapshot>('/today');
      if (seq !== todayReqSeqRef.current) return;
      if (res.ok) setData(res.data);
      else setErrorText('加载今日聚焦失败');
    } catch {
      if (seq === todayReqSeqRef.current) setErrorText('加载今日聚焦失败');
    } finally {
      if (seq === todayReqSeqRef.current) setLoading(false);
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
        showTriageUndo(messageId, '已标为处理完成');
        store.announce('已标为处理完成（15 秒内可撤销）');
        await loadToday();
        void store.refreshBootstrap?.();
      } else {
        setErrorText('更新邮件状态失败');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleTodoPatch = async (todo: TodoItem, patch: Record<string, unknown>, message: string): Promise<boolean> => {
    if (busyId) return false;
    setBusyId(todo.id);
    try {
      const res = await store.apiFetch<TodoItem>(`/todos/${encodeURIComponent(todo.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ expectedVersion: todo.version, ...patch }),
      });
      if (res.ok) {
        if (patch.status === 'done' && todo.status !== 'done') {
          const nextVer = Number(res.data?.version ?? todo.version + 1);
          const undoInfo = { todoId: todo.id, prevStatus: todo.status, version: nextVer };
          if (todoUndoTimerRef.current) clearTimeout(todoUndoTimerRef.current);
          setLastTodoUndo(undoInfo);
          todoUndoTimerRef.current = setTimeout(() => setLastTodoUndo(null), 15_000);
          if (typeof store.showToast === 'function') {
            store.showToast({
              kind: 'undo',
              message,
              actionLabel: '撤销',
              expiresAt: Date.now() + 15_000,
              onAction: () => {
                void (async () => {
                  try {
                    const undoRes = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, {
                      method: 'PATCH',
                      body: JSON.stringify({ expectedVersion: nextVer, status: todo.status }),
                    });
                    if (undoRes.ok) {
                      if (todoUndoTimerRef.current) clearTimeout(todoUndoTimerRef.current);
                      setLastTodoUndo(null);
                      await loadToday();
                      void store.refreshBootstrap?.();
                    } else {
                      setErrorText('撤销待办失败，请刷新重试');
                    }
                  } catch {
                    setErrorText('撤销待办失败，请刷新重试');
                  }
                })();
              },
            });
          } else {
            store.announce(`${message}（15 秒内可撤销）`);
          }
        } else {
          store.announce(message);
        }
        await loadToday();
        void store.refreshBootstrap?.();
        return true;
      }
      setErrorText('更新待办失败，请刷新重试');
      return false;
    } catch {
      setErrorText('更新待办失败，请刷新重试');
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const cockpitKey = effectiveCockpit ? `${effectiveCockpit.kind}:${effectiveCockpit.id}` : '';
  React.useEffect(() => {
    setTodoSnoozeOpen(false);
    setDetailMailSnoozeOpen(false);
    setSnoozeOpenMsgId(null);
    setCustomSnoozeDate('');
    setNewSubstepText('');
  }, [cockpitKey]);

  React.useEffect(() => {
    if ((!todoSnoozeOpen && !snoozeOpenMsgId && !detailMailSnoozeOpen) || typeof document === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        setTodoSnoozeOpen(false);
        setSnoozeOpenMsgId(null);
        setDetailMailSnoozeOpen(false);
        return;
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey && (event.key === '1' || event.key === '2' || event.key === '3')) {
        const target = event.target as (HTMLElement & { tagName?: string; isContentEditable?: boolean }) | null;
        const tag = target?.tagName?.toUpperCase() ?? '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
        const presets = buildTodaySnoozePresets();
        const preset = presets[Number(event.key) - 1];
        if (!preset) return;
        event.preventDefault();
        if (snoozeOpenMsgId) {
          const msgId = snoozeOpenMsgId;
          setSnoozeOpenMsgId(null);
          void handleSnoozeFocusMessage(msgId, preset.iso);
        } else if (detailMailSnoozeOpen && effectiveCockpit && effectiveCockpit.kind === 'focus') {
          setDetailMailSnoozeOpen(false);
          void handleSnoozeFocusMessage(effectiveCockpit.id, preset.iso);
        } else if (todoSnoozeOpen && effectiveCockpit?.kind === 'todo') {
          const todo = (data?.views?.today?.todos ?? []).find((t) => t.id === effectiveCockpit.id);
          if (todo) {
            setTodoSnoozeOpen(false);
            void handleTodoPatch(todo, { snoozedUntil: preset.iso, plannedFor: null }, `已延后至 ${preset.label}`);
          }
        }
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (todoSnoozeOpen) {
        const insideTodo = (todoSnoozeMenuRef.current?.contains(target) ?? false) || (todoSnoozeBtnRef.current?.contains(target) ?? false);
        if (!insideTodo) setTodoSnoozeOpen(false);
      }
      if (snoozeOpenMsgId) {
        const insideMail = (mailSnoozeMenuRef.current?.contains(target) ?? false) || (mailSnoozeBtnRef.current?.contains(target) ?? false);
        if (!insideMail) setSnoozeOpenMsgId(null);
      }
      if (detailMailSnoozeOpen) {
        const insideDetail = (detailMailSnoozeMenuRef.current?.contains(target) ?? false) || (detailMailSnoozeBtnRef.current?.contains(target) ?? false);
        if (!insideDetail) setDetailMailSnoozeOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [data?.views?.today?.todos, detailMailSnoozeOpen, effectiveCockpit, snoozeOpenMsgId, todoSnoozeOpen]);

  React.useEffect(() => {
    if (!lastTodoUndo || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
        const target = event.target as (HTMLElement & { tagName?: string; isContentEditable?: boolean }) | null;
        const tag = target?.tagName?.toUpperCase() ?? '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
        event.preventDefault();
        const undo = lastTodoUndo;
        if (todoUndoTimerRef.current) clearTimeout(todoUndoTimerRef.current);
        setLastTodoUndo(null);
        void (async () => {
          try {
            const res = await store.apiFetch(`/todos/${encodeURIComponent(undo.todoId)}`, {
              method: 'PATCH',
              body: JSON.stringify({ expectedVersion: undo.version, status: undo.prevStatus }),
            });
            if (res.ok) {
              store.announce('已撤销待办完成');
              await loadToday();
              void store.refreshBootstrap?.();
            } else {
              setErrorText('撤销待办失败，请刷新重试');
            }
          } catch {
            setErrorText('撤销待办失败，请刷新重试');
          }
        })();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lastTodoUndo, loadToday, store]);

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
        onOpenDraft?.(res.data.draftId, { commitmentId: item.id });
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
        showTriageUndo(messageId, '已延后提醒');
        store.announce('已延后提醒（15 秒内可撤销）');
        await loadToday();
        void store.refreshBootstrap?.();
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

  const beginEditCommitment = (item: MailCommitmentItem) => {
    setEditingCmId(item.id);
    setEditCmTitle(item.title);
    setEditCmRecipients(item.receipts.map((r) => r.recipientEmail).join(', '));
    setEditCmDeadline(item.deadlineDate ?? '');
    setEditCmNotes(item.notes ?? '');
    pendingCmConfirm.disarm();
    setErrorText('');
  };

  const handleSaveCommitmentEdit = async (event: React.FormEvent, item: MailCommitmentItem) => {
    event.preventDefault();
    const recipients = editCmRecipients
      .split(/[,，;\n\s]+/u)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!editCmTitle.trim() || recipients.length === 0) {
      setErrorText('请填写派单标题与至少一位收件人邮箱');
      return;
    }
    setBusyId(`edit_${item.id}`);
    setErrorText('');
    try {
      const res = await store.apiFetch(`/commitments/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: item.version,
          title: editCmTitle.trim(),
          recipients: recipients.map((email) => ({ email })),
          deadlineDate: editCmDeadline || null,
          notes: editCmNotes.trim(),
        }),
      });
      if (res.ok) {
        setEditingCmId(null);
        store.announce('已更新派单信息');
        await loadToday();
      } else {
        setErrorText(res.code === 'STALE_REVISION' ? '派单已在别处更新，请刷新重试' : '更新派单失败，请检查邮箱格式');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCancelOrDeleteCommitment = async (item: MailCommitmentItem, kind: 'cancel' | 'delete') => {
    setBusyId(`${kind}_${item.id}`);
    setErrorText('');
    try {
      const res = kind === 'cancel'
        ? await store.apiFetch(`/commitments/${encodeURIComponent(item.id)}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ expectedVersion: item.version }),
        })
        : await store.apiFetch(`/commitments/${encodeURIComponent(item.id)}?expectedVersion=${encodeURIComponent(String(item.version))}`, {
          method: 'DELETE',
        });
      if (res.ok) {
        pendingCmConfirm.disarm();
        store.announce(kind === 'cancel' ? '已取消派单' : '已删除派单');
        await loadToday();
      } else {
        setErrorText(kind === 'cancel' ? '取消派单失败，请刷新重试' : '删除派单失败，请刷新重试');
      }
    } finally {
      setBusyId(null);
    }
  };

  const renderCommitmentsList = (
    list: MailCommitmentItem[],
    heading: string,
    cockpitSelection?: { selectedId: string | null; onSelect: (id: string) => void },
  ) => (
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
              onKeyDown={(e) => {
                if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229)) {
                  e.preventDefault();
                }
              }}
            />
            <input
              className="fmail-wb-input"
              aria-label="追踪收件人邮箱"
              placeholder="收件人邮箱（逗号或空格分隔）"
              value={cmRecipients}
              onChange={(e) => setCmRecipients(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229)) {
                  e.preventDefault();
                }
              }}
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
              onKeyDown={(e) => {
                if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229)) {
                  e.preventDefault();
                }
              }}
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
          {list.map((item) => {
            const isHighlighted = Boolean(highlightedCommitmentId && highlightedCommitmentId === item.id);
            const isEditing = editingCmId === item.id;
            const isCockpitSelected = Boolean(cockpitSelection && cockpitSelection.selectedId === item.id);
            const confirmKind = pendingCmConfirm.armed?.id === item.id ? pendingCmConfirm.armed.kind : null;
            return (
            <li
              key={item.id}
              className="fmail-wb-commitment"
              data-highlighted={isHighlighted ? 'true' : undefined}
              data-selected={isCockpitSelected ? 'true' : undefined}
              data-commitment-id={item.id}
            >
              {isEditing ? (
                <form className="fmail-wb-form fmail-wb-edit-form" onSubmit={(e) => void handleSaveCommitmentEdit(e, item)}>
                  <div className="fmail-form-grid">
                    <input
                      className="fmail-wb-input fmail-form-span-2"
                      aria-label="编辑派单标题"
                      value={editCmTitle}
                      onChange={(e) => setEditCmTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229)) {
                          e.preventDefault();
                        }
                      }}
                    />
                    <input
                      className="fmail-wb-input"
                      aria-label="编辑派单收件人邮箱"
                      value={editCmRecipients}
                      onChange={(e) => setEditCmRecipients(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229)) {
                          e.preventDefault();
                        }
                      }}
                    />
                    <input
                      type="date"
                      className="fmail-wb-input"
                      aria-label="编辑截止日期"
                      value={editCmDeadline}
                      onChange={(e) => setEditCmDeadline(e.target.value)}
                    />
                    <input
                      className="fmail-wb-input fmail-form-span-2"
                      aria-label="编辑派单备注"
                      value={editCmNotes}
                      onChange={(e) => setEditCmNotes(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229)) {
                          e.preventDefault();
                        }
                      }}
                    />
                  </div>
                  <div className="fmail-batch-actions">
                    <button type="submit" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busyId === `edit_${item.id}`}>
                      保存修改
                    </button>
                    <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => setEditingCmId(null)}>
                      取消
                    </button>
                  </div>
                </form>
              ) : (
              <>
              <div className="fmail-wb-item-head">
                <div
                  className={`fmail-wb-item-main${cockpitSelection ? ' fmail-wb-item-select' : ''}`}
                  role={cockpitSelection ? 'button' : undefined}
                  tabIndex={cockpitSelection ? 0 : undefined}
                  onClick={cockpitSelection ? () => cockpitSelection.onSelect(item.id) : undefined}
                  onKeyDown={cockpitSelection ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      cockpitSelection.onSelect(item.id);
                    }
                  } : undefined}
                >
                  <span className="fmail-wb-item-title">
                    <span className="fmail-tier-badge" data-tier={item.reminderTier}>{TIER_LABEL[item.reminderTier]}</span>{' '}
                    {item.title}
                    {isHighlighted ? <span className="fmail-badge" data-tone="ok"> 已返回原派单</span> : null}
                  </span>
                  <span className="fmail-wb-item-meta">
                    {[
                      item.deadlineDate ? `截止 ${item.deadlineDate}` : '未设截止',
                      item.nextFollowUpAt ? `下次跟进 ${item.nextFollowUpAt.slice(0, 10)}` : '',
                      `已回 ${item.counts.confirmed}/${item.counts.total}`,
                      item.counts.pendingConfirmation > 0 ? `待确认 ${item.counts.pendingConfirmation}` : '',
                    ].filter(Boolean).join(' · ')}
                  </span>
                  {item.notes ? (
                    <span className="fmail-wb-item-meta">备注：{item.notes}</span>
                  ) : null}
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
                    disabled={Boolean(busyId)}
                    onClick={() => beginEditCommitment(item)}
                  >
                    编辑
                  </button>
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
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-variant="ghost"
                    disabled={Boolean(busyId)}
                    onClick={() => pendingCmConfirm.arm({ id: item.id, kind: 'cancel' })}
                  >
                    取消派单
                  </button>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-variant="ghost"
                    disabled={Boolean(busyId)}
                    onClick={() => pendingCmConfirm.arm({ id: item.id, kind: 'delete' })}
                  >
                    删除
                  </button>
                </div>
              </div>
              {confirmKind ? (
                <div className="fmail-job-confirm" role="group" aria-label="派单操作二次确认">
                  <span>
                    {confirmKind === 'cancel'
                      ? '确认取消此派单？取消后将移出「等待中」，不影响已发邮件。'
                      : '确认删除此派单及关联回执记录？删除后不可恢复，不影响已发邮件。'}
                  </span>
                  <div className="fmail-batch-actions">
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      data-variant={confirmKind === 'delete' ? 'danger' : 'primary'}
                      disabled={busyId === `${confirmKind}_${item.id}`}
                      onClick={() => void handleCancelOrDeleteCommitment(item, confirmKind)}
                    >
                      {confirmKind === 'cancel' ? '确认取消派单' : '确认删除'}
                    </button>
                    <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => pendingCmConfirm.disarm()}>
                      返回
                    </button>
                  </div>
                </div>
              ) : null}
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
                      ) : (
                        <button
                          type="button"
                          className="fmail-inline-link"
                          disabled={busyId === rc.id}
                          onClick={() => void handleReceiptUpdate(item.id, rc.id, 'pending')}
                        >
                          退回待核
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              ) : null}
              </>
              )}
            </li>
          );
          })}
        </ul>
      )}
    </section>
  );

  const todayTodos = data?.views?.today?.todos ?? [];
  const waitingTodos = data?.views?.waiting?.todos ?? [];
  const followingTodos = data?.views?.following?.todos ?? [];
  const todayDateStr = data?.todayDate ?? '';
  const due3dUpper = todayDateStr ? addIsoDays(todayDateStr, 3) : '';
  const upcoming3dTodos = todayDateStr
    ? followingTodos.filter((t) => Boolean(t.dueDate && t.dueDate > todayDateStr && t.dueDate <= due3dUpper))
    : [];
  const unreadFallbackMessages = data?.todayUnreadMessages ?? data?.views?.today?.unreadFallback ?? [];
  const urgentCommitments = data?.views?.today?.urgentCommitments ?? [];
  const allCommitments = data?.views?.waiting?.commitments ?? data?.outstandingCommitments ?? [];
  const pendingConfirmations = data?.pendingConfirmations ?? [];
  const plannedTodayCount = todayTodos.filter((t) => t.plannedFor === data?.todayDate).length;

  const unreadCleanCount = data?.counts?.inboxUnread ?? data?.counts?.unreadClean ?? 0;
  const outstandingCount = data?.counts?.outstandingCommitments ?? 0;
  const openTodoCount = data?.counts?.openTodoCount ?? 0;
  const pendingSendsCount = data?.counts?.pendingSends ?? 0;
  const todayLoadCount = todayTodos.length;
  const todayCapacityPct = Math.min(100, Math.round((todayLoadCount / 5) * 100));
  const nonZeroSignals = ([
    unreadCleanCount > 0 ? { key: 'unread', label: '收件箱未读', value: unreadCleanCount, tone: 'accent', onClick: () => onGoMail?.() } : null,
    outstandingCount > 0 ? { key: 'waiting', label: '等待回执', value: outstandingCount, tone: 'warn', onClick: () => setSubTab('waiting') } : null,
    openTodoCount > 0 ? { key: 'todos', label: '活跃待办', value: openTodoCount, tone: 'accent', onClick: onOpenTodos } : null,
    pendingSendsCount > 0 ? { key: 'sends', label: '待处理发送', value: pendingSendsCount, tone: 'danger', onClick: () => onGoDrafts?.() } : null,
  ]).filter((item): item is { key: string; label: string; value: number; tone: string; onClick: () => void } => Boolean(item));
  const emptyTodayParts = [
    unreadCleanCount > 0 ? `待阅 ${unreadCleanCount} 封` : '',
    openTodoCount > 0 ? `待办池 ${openTodoCount} 件` : '',
  ].filter(Boolean);
  const briefingActionCount = (data?.briefingSummary?.signals?.action_create_count ?? 0)
    + (data?.briefingSummary?.signals?.action_relate_count ?? 0)
    + (data?.briefingSummary?.signals?.action_suggest_count ?? 0);
  const briefingRiskCount = data?.briefingSummary?.signals?.risk_count ?? 0;

  return (
    <div className="fmail-wb-scroll" data-testid="fmail-today-workbench">
      <div className="fmail-wb-inner">
        <header className="fmail-page-header">
          <div className="fmail-page-header-left">
            <span className="fmail-page-icon" aria-hidden="true"><IconSunFocus size={18} /></span>
            <div className="fmail-page-title-group">
              <h3 className="fmail-page-title">今日聚焦</h3>
              <p className="fmail-page-subtitle">
                {data?.briefingSummary?.headline
                  ? `近 24 小时研判：${data.briefingSummary.headline}`
                  : '汇总重点来信、外发派单回执与待处理任务'}
                {data?.generatedAt ? ` · 更新于 ${formatUpdatedAt(data.generatedAt)}` : ''}
                {(briefingActionCount > 0 || briefingRiskCount > 0) ? (
                  <>
                    {' · '}
                    <button type="button" className="fmail-inline-link" onClick={onOpenBriefing}>
                      查看 {briefingActionCount} 项行动 / {briefingRiskCount} 项风险
                    </button>
                  </>
                ) : null}
              </p>
            </div>
          </div>
          <div className="fmail-page-header-actions">
            <div ref={subTabIndicator.containerRef} className="fmail-workspace-tabs" role="tablist" aria-label="今日三视图切换">
              {subTabIndicator.indicator}
              {([
                ['today', data ? `今天 ${todayTodos.length + (data.focusMessages?.length ?? 0) + urgentCommitments.length + pendingConfirmations.length}` : '今天'],
                ['waiting', data ? `等待中 ${waitingTodos.length + allCommitments.length}` : '等待中'],
                ['following', data ? `持续跟进 ${data.counts?.followingTodoCount ?? followingTodos.length}` : '持续跟进'],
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
            <button type="button" className="fmail-btn fmail-btn-compact fmail-btn-toolbar" disabled={loading} onClick={() => void loadToday()}>
              <IconRefresh size={13} />
              <span>{loading ? '刷新中…' : '刷新'}</span>
            </button>
          </div>
        </header>

        {triageUndo && !storeSnap?.globalToastMounted ? (
          <div className="fmail-undo-bar" role="status" data-testid="fmail-today-triage-undo-bar">
            <span>{triageUndo.label}</span>
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              disabled={busyId === `undo_${triageUndo.messageId}`}
              onClick={() => void handleUndoFocusTriage(triageUndo.messageId)}
            >
              撤销（15 秒）
            </button>
          </div>
        ) : null}

        {errorText && data ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

        {!data && !loading && errorText ? (
          <WorkspaceState
            kind="error"
            title={errorText}
            description="请确认网络或企业邮箱连接后重试。"
            action={
              <button type="button" className="fmail-btn" data-variant="primary" onClick={() => void loadToday()}>
                重试
              </button>
            }
          />
        ) : null}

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

        {nonZeroSignals.length > 0 ? (
          <div className="fmail-today-signal-strip" role="group" aria-label="关键待办信号" data-testid="fmail-today-signal-strip">
            {nonZeroSignals.map((sig) => (
              <button
                key={sig.key}
                type="button"
                className="fmail-today-signal-pill"
                data-tone={sig.tone}
                onClick={sig.onClick}
              >
                <span>{sig.label}</span>
                <span className="fmail-today-signal-num">{sig.value}</span>
              </button>
            ))}
          </div>
        ) : null}

      {data && subTab === 'today' ? (() => {
        const focusMessages = data.focusMessages ?? [];
        const isTodayEmpty = focusMessages.length === 0 && todayTodos.length === 0 && urgentCommitments.length === 0 && pendingConfirmations.length === 0;
        const renderTodayTodosSection = (selectable: boolean) => (
          <section className="fmail-wb-card" aria-label="到期待办">
            <div className="fmail-wb-card-head">
              <div className="fmail-batch-actions">
                <h4 className="fmail-wb-card-title">今日与逾期待办</h4>
                <div
                  className="fmail-capacity-meter"
                  data-tone={todayLoadCount >= 5 ? 'warn' : 'ok'}
                  data-testid="fmail-today-capacity-meter"
                  title={`每日建议上限 5 项，含手动排期 ${plannedTodayCount} 项，超出可移回持续跟进`}
                  aria-label={`今日已承载 ${todayLoadCount} / 5，含手动排期 ${plannedTodayCount} 项，每日建议上限 5 项`}
                >
                  <span>今日已承载 {todayLoadCount} / 5（建议上限）</span>
                  <span className="fmail-capacity-track" aria-hidden="true">
                    <span className="fmail-capacity-fill" style={{ width: `${todayCapacityPct}%` }} />
                  </span>
                </div>
              </div>
              <button type="button" className="fmail-inline-link" onClick={onOpenTodos}>全部待办</button>
            </div>
            {todayTodos.length === 0 ? (
              <p className="fmail-wb-item-meta">今日暂无到期或已安排的待办。</p>
            ) : (
              <ul className="fmail-wb-list" role="list">
                {todayTodos.map((todo) => {
                  const isSelected = selectable && effectiveCockpit?.kind === 'todo' && effectiveCockpit.id === todo.id;
                  return (
                    <li key={todo.id} className="fmail-wb-item" data-selected={isSelected ? 'true' : undefined}>
                      <div
                        className={`fmail-wb-item-main${selectable ? ' fmail-wb-item-select' : ''}`}
                        role={selectable ? 'button' : undefined}
                        tabIndex={selectable ? 0 : undefined}
                        onClick={selectable ? () => setSelectedCockpit({ kind: 'todo', id: todo.id }) : undefined}
                        onKeyDown={selectable ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedCockpit({ kind: 'todo', id: todo.id });
                          }
                        } : undefined}
                      >
                        <span className="fmail-wb-item-title">{todo.title}</span>
                        <span className="fmail-wb-item-meta">
                          {[todo.dueDate ? `截止 ${todo.dueDate}` : '', todo.plannedFor ? `计划 ${todo.plannedFor}` : '', todo.messageSubject ? `关联：${todo.messageSubject}` : ''].filter(Boolean).join(' · ') || '已到期'}
                        </span>
                      </div>
                      <div className="fmail-batch-actions">
                        {todo.messageId && todo.messageFolderId ? (
                          <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(todo.messageFolderId!, todo.messageId!)}>
                            查看原邮件
                          </button>
                        ) : null}
                        {todo.plannedFor && !(todo.dueDate && todayDateStr && todo.dueDate <= todayDateStr) ? (
                          <button type="button" className="fmail-btn fmail-btn-compact" disabled={busyId === todo.id} onClick={() => void handleTodoPatch(todo, { plannedFor: null }, '已移回持续跟进')}>
                            移回持续跟进
                          </button>
                        ) : null}
                        <button type="button" className="fmail-btn fmail-btn-compact" disabled={busyId === todo.id} onClick={() => void handleTodoPatch(todo, { status: 'done' }, `已完成「${todo.title}」`)}>
                          完成
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
        const renderFallbackSections = (selectable: boolean) => (
          <>
            {upcoming3dTodos.length > 0 ? (
              <details className="fmail-today-fallback" data-testid="fmail-today-fallback-due3d">
                <summary>未来 3 天临期（{upcoming3dTodos.length}）</summary>
                <ul className="fmail-wb-list" role="list">
                  {upcoming3dTodos.map((todo) => (
                    <li key={`due3d-${todo.id}`} className="fmail-wb-item">
                      <div className="fmail-wb-item-main">
                        <span className="fmail-wb-item-title">{todo.title}</span>
                        <span className="fmail-wb-item-meta">{todo.dueDate ? `截止 ${todo.dueDate}` : '临期待办'}</span>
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
                          disabled={busyId === todo.id || !data?.todayDate}
                          onClick={() => void handleTodoPatch(todo, { plannedFor: data?.todayDate }, '已安排到今天')}
                        >
                          + 加入今天
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {unreadFallbackMessages.length > 0 ? (
              <details className="fmail-today-fallback" data-testid="fmail-today-fallback-unread">
                <summary>收件箱待阅来信（{unreadFallbackMessages.length}）</summary>
                <ul className="fmail-wb-list" role="list">
                  {unreadFallbackMessages.map((msg) => {
                    const isSelected = selectable && effectiveCockpit?.kind === 'unread' && effectiveCockpit.id === msg.id;
                    return (
                      <li key={`unread-${msg.id}`} className="fmail-wb-item" data-selected={isSelected ? 'true' : undefined}>
                        <div
                          className={`fmail-wb-item-main${selectable ? ' fmail-wb-item-select' : ''}`}
                          role={selectable ? 'button' : undefined}
                          tabIndex={selectable ? 0 : undefined}
                          onClick={selectable ? () => setSelectedCockpit({ kind: 'unread', id: msg.id }) : undefined}
                          onKeyDown={selectable ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedCockpit({ kind: 'unread', id: msg.id });
                            }
                          } : undefined}
                        >
                          <span className="fmail-wb-item-title">
                            {!msg.isRead ? <span className="fmail-unread-dot" aria-label="未读" /> : null}
                            {msg.subject || '（无主题）'}
                          </span>
                          <span className="fmail-wb-item-meta">
                            {[msg.from.name || msg.from.email || '未知发件人', formatUpdatedAt(msg.receivedAt)].filter(Boolean).join(' · ')}
                          </span>
                          {msg.snippet ? (
                            <span className="fmail-wb-item-meta fmail-search-excerpt">{msg.snippet}</span>
                          ) : null}
                        </div>
                        <div className="fmail-batch-actions">
                          <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(msg.folderId, msg.id)}>
                            阅读
                          </button>
                          {onHandoffToChat ? (
                            <button
                              type="button"
                              className="fmail-btn fmail-btn-compact"
                              aria-label="问小原 · 总结或拟稿"
                              title="问小原 · 总结或拟稿"
                              disabled={handoffBusyId === msg.id}
                              onClick={(event) => void handleHandoffFocusMessage(msg.id, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                            >
                              <IconSparkles size={12} />
                              <span>{handoffBusyId === msg.id ? '检查中…' : '小原'}</span>
                            </button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </details>
            ) : null}
          </>
        );

        if (isTodayEmpty) {
          return (
            <>
              <div className="fmail-wb-card fmail-wb-empty" data-testid="fmail-today-empty-state">
                <EmptyTodayIllustration size={52} />
                <strong>今日必办已清空</strong>
                {emptyTodayParts.length > 0 ? (
                  <>
                    <span>{emptyTodayParts.join(' · ')}</span>
                    <div className="fmail-batch-actions">
                      <button type="button" className="fmail-btn fmail-btn-compact" data-variant="accent" onClick={onOpenPlan ?? onOpenBriefing}>
                        去规划今天
                      </button>
                      {openTodoCount > 0 ? (
                        <button type="button" className="fmail-btn fmail-btn-compact" onClick={onOpenTodos}>
                          查看待办池
                        </button>
                      ) : null}
                      {unreadCleanCount > 0 ? (
                        <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onGoMail?.()}>
                          查看收发箱
                        </button>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <>
                    <span>当前无待处理来信与待办，可随时查看晨报回顾。</span>
                    <button type="button" className="fmail-btn fmail-btn-compact" onClick={onOpenBriefing}>
                      查看晨报
                    </button>
                  </>
                )}
              </div>
              {renderFallbackSections(false)}
            </>
          );
        }

        const selectedFocus = effectiveCockpit?.kind === 'focus'
          ? focusMessages.find((m) => m.id === effectiveCockpit.id) ?? null
          : null;
        const selectedUnread = effectiveCockpit?.kind === 'unread'
          ? unreadFallbackMessages.find((m) => m.id === effectiveCockpit.id) ?? null
          : null;
        const selectedMail = selectedFocus ?? selectedUnread;
        const selectedTodo = effectiveCockpit?.kind === 'todo'
          ? todayTodos.find((t) => t.id === effectiveCockpit.id) ?? null
          : null;
        const selectedCm = effectiveCockpit?.kind === 'commitment'
          ? urgentCommitments.find((c) => c.id === effectiveCockpit.id) ?? null
          : null;
        const activeDetail = selectedMail && cockpitDetail?.id === selectedMail.id ? cockpitDetail : null;

        return (
          <div className="fmail-today-cockpit" data-testid="fmail-today-cockpit">
            <div className="fmail-today-rail" data-testid="fmail-today-rail">
              {focusMessages.length > 0 ? (
              <section className="fmail-wb-card" aria-label="重点来信">
                <div className="fmail-wb-card-head">
                  <h4 className="fmail-wb-card-title">紧急与重要待处理</h4>
                  <button
                    type="button"
                    className="fmail-inline-link"
                    data-testid="fmail-today-go-plan"
                    onClick={onOpenPlan ?? onOpenBriefing}
                  >
                    去规划今天 →
                  </button>
                </div>
                <ul className="fmail-wb-list" role="list">
                    {focusMessages.map((msg) => {
                      const isSelected = effectiveCockpit?.kind === 'focus' && effectiveCockpit.id === msg.id;
                      return (
                        <li
                          key={msg.id}
                          className="fmail-wb-item fmail-wb-item-prio"
                          data-prio={msg.priority}
                          data-selected={isSelected ? 'true' : undefined}
                        >
                          <div
                            className="fmail-wb-item-main fmail-wb-item-select"
                            role="button"
                            tabIndex={0}
                            onClick={() => setSelectedCockpit({ kind: 'focus', id: msg.id })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedCockpit({ kind: 'focus', id: msg.id });
                              }
                            }}
                          >
                            <span className="fmail-wb-item-title">
                              {!msg.isRead ? <span className="fmail-unread-dot" aria-label="未读" /> : null}
                              <span className="fmail-prio-badge" data-prio={msg.priority}>{formatPriorityLabel(msg.priority)}</span>{' '}
                              {msg.subject || '（无主题）'}{' '}
                              {msg.replied ? <span className="fmail-badge" data-tone="ok">已回复</span> : null}
                            </span>
                            <span className="fmail-wb-item-meta fmail-today-sender-row">
                              <AvatarBadge name={msg.from.name || msg.from.email || '邮'} seed={msg.from.email || msg.from.name} size={18} />
                              <span>{[msg.from.name || msg.from.email || '未知发件人', formatUpdatedAt(msg.receivedAt)].filter(Boolean).join(' · ')}</span>
                            </span>
                            {msg.snippet ? (
                              <span className="fmail-wb-item-meta fmail-search-excerpt">{msg.snippet}</span>
                            ) : null}
                          </div>
                          <div className="fmail-batch-actions">
                            <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(msg.folderId, msg.id)}>
                              阅读
                            </button>
                            {onHandoffToChat ? (
                              <button
                                type="button"
                                className="fmail-btn fmail-btn-compact"
                                aria-label="问小原 · 总结或拟稿"
                                title="问小原 · 总结或拟稿"
                                disabled={handoffBusyId === msg.id}
                                onClick={(event) => void handleHandoffFocusMessage(msg.id, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                              >
                                <IconSparkles size={12} />
                                <span>{handoffBusyId === msg.id ? '检查中…' : '小原'}</span>
                              </button>
                            ) : null}
                            <div className="fmail-snooze-wrap">
                              <button
                                ref={snoozeOpenMsgId === msg.id ? mailSnoozeBtnRef : undefined}
                                type="button"
                                className="fmail-btn fmail-btn-compact"
                                disabled={busyId === msg.id}
                                aria-expanded={snoozeOpenMsgId === msg.id}
                                onClick={() => {
                                  setDetailMailSnoozeOpen(false);
                                  setSnoozeOpenMsgId((prev) => (prev === msg.id ? null : msg.id));
                                }}
                              >
                                延后
                              </button>
                              {snoozeOpenMsgId === msg.id ? (
                                <div
                                  ref={mailSnoozeMenuRef}
                                  className="fmail-snooze-popover"
                                  style={mailSnoozeStyle}
                                  data-placement={mailSnoozePlacement}
                                  role="menu"
                                  aria-label="选择延后时间"
                                >
                                  {buildTodaySnoozePresets().map((preset, idx) => (
                                    <button
                                      key={preset.key}
                                      type="button"
                                      role="menuitem"
                                      className="fmail-snooze-option"
                                      onClick={() => void handleSnoozeFocusMessage(msg.id, preset.iso)}
                                    >
                                      <span>{preset.label}</span>
                                      {idx < 3 ? <kbd className="fmail-snooze-kbd">{idx + 1}</kbd> : null}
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
                      );
                    })}
                </ul>
              </section>
              ) : null}

              {urgentCommitments.length > 0 ? renderCommitmentsList(urgentCommitments, '临期外发派单提醒', {
                selectedId: effectiveCockpit?.kind === 'commitment' ? effectiveCockpit.id : null,
                onSelect: (id) => setSelectedCockpit({ kind: 'commitment', id }),
              }) : null}

              {todayTodos.length > 0 ? renderTodayTodosSection(true) : null}
              {renderFallbackSections(true)}
              <div className="fmail-today-plan-strip" data-testid="fmail-today-plan-strip">
                <span className="fmail-wb-item-meta">
                  今日已承载 {todayLoadCount} / 5{data.counts?.completedTodayCount ? ` · 已完成 ${data.counts.completedTodayCount}` : ''}
                </span>
                <button
                  type="button"
                  className="fmail-inline-link"
                  onClick={onOpenPlan ?? onOpenBriefing}
                >
                  去规划今天 →
                </button>
              </div>
            </div>

            <aside className="fmail-today-detail" aria-label="今日事项详情" data-testid="fmail-today-detail">
              {(() => {
                const cockpitOrder: Array<{ kind: CockpitSelection['kind']; id: string }> = [
                  ...focusMessages.map((m) => ({ kind: 'focus' as const, id: m.id })),
                  ...urgentCommitments.map((c) => ({ kind: 'commitment' as const, id: c.id })),
                  ...todayTodos.map((t) => ({ kind: 'todo' as const, id: t.id })),
                  ...unreadFallbackMessages.map((m) => ({ kind: 'unread' as const, id: m.id })),
                ];
                const cockpitIdx = effectiveCockpit
                  ? cockpitOrder.findIndex((it) => it.kind === effectiveCockpit.kind && it.id === effectiveCockpit.id)
                  : -1;
                const progressDone = data.counts?.completedTodayCount ?? 0;
                const progressTotal = progressDone + todayTodos.length;
                if (cockpitOrder.length === 0) return null;
                return (
                  <div className="fmail-today-progress-meta" data-testid="fmail-today-progress-meta">
                    <span>{cockpitIdx >= 0 ? `${cockpitIdx + 1} / ${cockpitOrder.length}` : `1 / ${cockpitOrder.length}`}</span>
                    <span> · </span>
                    <span>今日进度 {progressDone}/{progressTotal}</span>
                  </div>
                );
              })()}
              {selectedMail ? (
                <>
                  <div className="fmail-wb-card-head">
                    <span className="fmail-wb-item-meta">
                      {selectedFocus ? '重点来信' : '待阅来信'}
                    </span>
                    {selectedFocus ? (
                      <span className="fmail-prio-badge" data-prio={selectedFocus.priority}>
                        {formatPriorityLabel(selectedFocus.priority)}
                      </span>
                    ) : null}
                  </div>
                  <h4 className="fmail-today-detail-title">{selectedMail.subject || '（无主题）'}</h4>
                  <p className="fmail-wb-item-meta">
                    {[selectedMail.from.name || selectedMail.from.email || '未知发件人', formatUpdatedAt(selectedMail.receivedAt)].filter(Boolean).join(' · ')}
                  </p>
                  {activeDetail?.loading ? (
                    <p className="fmail-wb-item-meta">正在加载正文摘要…</p>
                  ) : activeDetail?.error ? (
                    <p className="fmail-wb-item-meta">{activeDetail.error}</p>
                  ) : (
                    <p className="fmail-today-detail-excerpt">
                      {activeDetail?.excerpt || selectedMail.snippet || '暂无正文摘要，可点击下方阅读全文。'}
                    </p>
                  )}
                  <div className="fmail-batch-actions">
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      data-variant="accent"
                      onClick={() => onOpenMessage(selectedMail.folderId, selectedMail.id)}
                    >
                      阅读全文
                    </button>
                    {onHandoffToChat ? (
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        aria-label="问小原 · 总结或拟稿"
                        title="问小原 · 总结或拟稿"
                        disabled={handoffBusyId === selectedMail.id}
                        onClick={(event) => void handleHandoffFocusMessage(selectedMail.id, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                      >
                        <IconSparkles size={12} />
                        <span>{handoffBusyId === selectedMail.id ? '检查中…' : '小原'}</span>
                      </button>
                    ) : null}
                    {selectedFocus ? (
                      <>
                        <div className="fmail-snooze-wrap">
                          <button
                            ref={detailMailSnoozeBtnRef}
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            disabled={busyId === selectedFocus.id}
                            aria-haspopup="menu"
                            aria-expanded={detailMailSnoozeOpen}
                            onClick={() => {
                              setSnoozeOpenMsgId(null);
                              setDetailMailSnoozeOpen((prev) => !prev);
                            }}
                          >
                            延后
                          </button>
                          {detailMailSnoozeOpen ? (
                            <div
                              ref={detailMailSnoozeMenuRef}
                              className="fmail-snooze-popover"
                              style={detailMailSnoozeStyle}
                              data-placement={detailMailSnoozePlacement}
                              role="menu"
                              aria-label="选择延后时间"
                            >
                              {buildTodaySnoozePresets().map((preset, idx) => (
                                <button
                                  key={preset.key}
                                  type="button"
                                  role="menuitem"
                                  className="fmail-snooze-option"
                                  onClick={() => {
                                    setDetailMailSnoozeOpen(false);
                                    void handleSnoozeFocusMessage(selectedFocus.id, preset.iso);
                                  }}
                                >
                                  <span>{preset.label}</span>
                                  {idx < 3 ? <kbd className="fmail-snooze-kbd">{idx + 1}</kbd> : null}
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          disabled={busyId === selectedFocus.id}
                          onClick={() => void handleMarkMailDone(selectedFocus.id)}
                        >
                          已处理
                        </button>
                      </>
                    ) : null}
                  </div>
                </>
              ) : selectedTodo ? (
                (() => {
                  const substeps = selectedTodo.substeps ?? [];
                  const doneCount = substeps.filter((s) => s.done).length;
                  const todoSnoozePresets = buildTodaySnoozePresets();
                  const activeTodoEvidence = selectedTodo.messageId && todoEvidence?.messageId === selectedTodo.messageId
                    ? todoEvidence
                    : null;
                  const persistSubsteps = async (nextSteps: TodoSubstep[]) => {
                    return handleTodoPatch(selectedTodo, { substeps: nextSteps }, '已更新下一步清单');
                  };
                  return (
                    <>
                      <div className="fmail-wb-card-head">
                        <div className="fmail-batch-actions">
                          <span className="fmail-wb-item-meta">今日待办</span>
                          <span className="fmail-badge" data-tone={selectedTodo.priority === 'high' ? 'warn' : undefined}>
                            {selectedTodo.priority === 'high' ? '高优' : selectedTodo.priority === 'low' ? '低优' : '普通'}
                          </span>
                          {selectedTodo.dueDate ? (
                            <span className="fmail-badge" data-tone={todayDateStr && selectedTodo.dueDate < todayDateStr ? 'danger' : undefined}>
                              截止 {selectedTodo.dueDate}
                            </span>
                          ) : null}
                        </div>
                        {substeps.length > 0 ? (
                          <span className="fmail-badge" data-tone={doneCount === substeps.length ? 'ok' : undefined}>
                            {doneCount} / {substeps.length}
                          </span>
                        ) : null}
                      </div>
                      <h4 className="fmail-today-detail-title">{selectedTodo.title}</h4>
                      <p className="fmail-wb-item-meta">
                        {[
                          selectedTodo.dueDate ? `截止 ${selectedTodo.dueDate}` : '',
                          selectedTodo.plannedFor ? `计划 ${selectedTodo.plannedFor}` : '',
                          selectedTodo.messageSubject ? `关联来信：${selectedTodo.messageSubject}` : '',
                        ].filter(Boolean).join(' · ') || '已到期'}
                      </p>
                      <div className="fmail-batch-actions">
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant="accent"
                          disabled={busyId === selectedTodo.id}
                          onClick={() => void handleTodoPatch(selectedTodo, { status: 'done' }, `已完成「${selectedTodo.title}」`)}
                        >
                          完成此待办
                        </button>
                        <div className="fmail-snooze-wrap">
                          <button
                            ref={todoSnoozeBtnRef}
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            aria-haspopup="menu"
                            aria-expanded={todoSnoozeOpen}
                            onClick={() => setTodoSnoozeOpen((prev) => !prev)}
                          >
                            延后 ▾
                          </button>
                          {todoSnoozeOpen ? (
                            <div
                              ref={todoSnoozeMenuRef}
                              className="fmail-snooze-popover"
                              style={todoSnoozeStyle}
                              data-placement={todoSnoozePlacement}
                              role="menu"
                              aria-label="延后待办"
                            >
                              {todoSnoozePresets.map((preset, idx) => (
                                <button
                                  key={preset.key}
                                  type="button"
                                  role="menuitem"
                                  className="fmail-snooze-option"
                                  onClick={() => {
                                    setTodoSnoozeOpen(false);
                                    void handleTodoPatch(selectedTodo, { snoozedUntil: preset.iso, plannedFor: null }, `已延后至 ${preset.label}`);
                                  }}
                                >
                                  <span>{preset.key === '2h' ? '今天稍后（2 小时后）' : preset.key === 'tomorrow9' ? '明天上午 09:00' : preset.label}</span>
                                  {idx < 3 ? <kbd className="fmail-snooze-kbd">{idx + 1}</kbd> : null}
                                </button>
                              ))}
                              <div className="fmail-snooze-custom-row">
                                <input
                                  type="date"
                                  className="fmail-wb-input"
                                  aria-label="自定义延后日期"
                                  value={customSnoozeDate}
                                  onChange={(e) => setCustomSnoozeDate(e.target.value)}
                                />
                                <button
                                  type="button"
                                  className="fmail-btn fmail-btn-compact"
                                  disabled={!customSnoozeDate}
                                  onClick={() => {
                                    const targetIso = `${customSnoozeDate}T01:00:00.000Z`;
                                    setTodoSnoozeOpen(false);
                                    void handleTodoPatch(selectedTodo, { snoozedUntil: targetIso, plannedFor: null }, `已延后至 ${customSnoozeDate} 09:00`);
                                    setCustomSnoozeDate('');
                                  }}
                                >
                                  应用
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                        {selectedTodo.messageId && onHandoffToChat ? (
                          <button
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            aria-label="问小原 · 协助推进"
                            title="问小原 · 协助推进"
                            disabled={handoffBusyId === selectedTodo.messageId}
                            onClick={(event) => void handleHandoffFocusMessage(selectedTodo.messageId!, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                          >
                            <IconSparkles size={12} />
                            <span>小原</span>
                          </button>
                        ) : null}
                        {selectedTodo.plannedFor && !(selectedTodo.dueDate && todayDateStr && selectedTodo.dueDate <= todayDateStr) ? (
                          <button
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            disabled={busyId === selectedTodo.id}
                            onClick={() => void handleTodoPatch(selectedTodo, { plannedFor: null }, '已移回持续跟进')}
                          >
                            移回持续跟进
                          </button>
                        ) : null}
                      </div>

                      <div className="fmail-substeps-card" data-testid="fmail-todo-substeps">
                        <strong className="fmail-substeps-title">下一步清单</strong>
                        {substeps.length > 0 ? (
                          <ul className="fmail-substeps-list" role="list">
                            {substeps.map((step) => (
                              <li key={step.id} className="fmail-substep-row" data-done={step.done ? 'true' : undefined}>
                                <label className="fmail-substep-label">
                                  <input
                                    type="checkbox"
                                    checked={step.done}
                                    disabled={busyId === selectedTodo.id}
                                    onChange={() => persistSubsteps(substeps.map((s) => (s.id === step.id ? { ...s, done: !s.done } : s)))}
                                  />
                                  <span>{step.text}</span>
                                </label>
                                <button
                                  type="button"
                                  className="fmail-inline-link"
                                  disabled={busyId === selectedTodo.id}
                                  aria-label={`移除子步骤 ${step.text}`}
                                  onClick={() => persistSubsteps(substeps.filter((s) => s.id !== step.id))}
                                >
                                  移除
                                </button>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <span className="fmail-wb-item-meta">拆解具体行动步骤，完成后自动更新进度。</span>
                        )}
                        <form
                          className="fmail-substep-add-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            const clean = newSubstepText.trim();
                            if (!clean || Boolean(busyId)) return;
                            void persistSubsteps([...substeps, { id: `step_${Date.now()}`, text: clean, done: false }]).then((ok) => {
                              if (ok) setNewSubstepText('');
                            });
                          }}
                        >
                          <input
                            type="text"
                            className="fmail-wb-input"
                            aria-label="新增子步骤"
                            placeholder="+ 添加子步骤…"
                            disabled={Boolean(busyId)}
                            value={newSubstepText}
                            onChange={(e) => setNewSubstepText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                                e.preventDefault();
                              }
                            }}
                          />
                          <button type="submit" className="fmail-btn fmail-btn-compact" disabled={!newSubstepText.trim() || Boolean(busyId)}>
                            添加
                          </button>
                        </form>
                      </div>

                      {selectedTodo.messageId && selectedTodo.messageFolderId && (!activeTodoEvidence || activeTodoEvidence.spamState === 'clean') ? (
                        <div className="fmail-wb-card fmail-evidence-card" data-testid="fmail-todo-evidence-card">
                          <span className="fmail-wb-item-meta">关联原邮件依据</span>
                          <span className="fmail-wb-item-title">{selectedTodo.messageSubject || '原邮件'}</span>
                          {activeTodoEvidence?.excerpt ? (
                            <p className="fmail-wb-item-meta fmail-search-excerpt">{activeTodoEvidence.excerpt}</p>
                          ) : null}
                          <button
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            onClick={() => onOpenMessage(selectedTodo.messageFolderId!, selectedTodo.messageId!)}
                          >
                            打开原邮件
                          </button>
                        </div>
                      ) : null}
                    </>
                  );
                })()
              ) : selectedCm ? (
                <>
                  <div className="fmail-wb-card-head">
                    <span className="fmail-wb-item-meta">外发派单</span>
                    <span className="fmail-tier-badge" data-tier={selectedCm.reminderTier}>
                      {TIER_LABEL[selectedCm.reminderTier]}
                    </span>
                  </div>
                  <h4 className="fmail-today-detail-title">{selectedCm.title}</h4>
                  <div className="fmail-cm-boxes" aria-label="我的承诺与跟进计划" data-testid="fmail-cm-3box-summary">
                    <div className="fmail-cm-box">
                      <span className="fmail-cm-box-label">已确认</span>
                      <span className="fmail-cm-box-val">{selectedCm.counts.confirmed}</span>
                    </div>
                    <div className="fmail-cm-box">
                      <span className="fmail-cm-box-label">待回复</span>
                      <span className="fmail-cm-box-val">{Math.max(0, selectedCm.counts.total - selectedCm.counts.confirmed - (selectedCm.counts.waived ?? 0))}</span>
                    </div>
                    <div className="fmail-cm-box">
                      <span className="fmail-cm-box-label">截止计划</span>
                      <span className="fmail-cm-box-val">{selectedCm.deadlineDate ? selectedCm.deadlineDate.slice(5) : '未设'}</span>
                    </div>
                  </div>
                  <p className="fmail-wb-item-meta">
                    {[
                      selectedCm.deadlineDate ? `截止 ${selectedCm.deadlineDate}` : '未设截止',
                      selectedCm.nextFollowUpAt ? `下次跟进 ${selectedCm.nextFollowUpAt.slice(0, 10)}` : '',
                      `已回 ${selectedCm.counts.confirmed}/${selectedCm.counts.total}`,
                    ].filter(Boolean).join(' · ')}
                  </p>
                  {selectedCm.notes ? (
                    <p className="fmail-today-detail-excerpt">{selectedCm.notes}</p>
                  ) : null}
                  {selectedCm.receipts.length > 0 ? (
                    <div className="fmail-receipt-chips">
                      {selectedCm.receipts.map((rc) => (
                        <span key={rc.id} className="fmail-receipt-chip" data-status={rc.status}>
                          <span>{rc.recipientName || rc.recipientEmail} · {RECEIPT_LABEL[rc.status]}</span>
                          {rc.status !== 'confirmed' ? (
                            <button
                              type="button"
                              className="fmail-inline-link"
                              disabled={busyId === rc.id}
                              onClick={() => void handleReceiptUpdate(selectedCm.id, rc.id, 'confirmed')}
                            >
                              确认
                            </button>
                          ) : null}
                          {rc.status !== 'waived' && rc.status !== 'confirmed' ? (
                            <button
                              type="button"
                              className="fmail-inline-link"
                              disabled={busyId === rc.id}
                              onClick={() => void handleReceiptUpdate(selectedCm.id, rc.id, 'waived')}
                            >
                              免回
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="fmail-inline-link"
                              disabled={busyId === rc.id}
                              onClick={() => void handleReceiptUpdate(selectedCm.id, rc.id, 'pending')}
                            >
                              退回待核
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="fmail-batch-actions">
                    {selectedCm.sourceMessageId && selectedCm.sourceFolderId ? (
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        onClick={() => onOpenMessage(selectedCm.sourceFolderId!, selectedCm.sourceMessageId!)}
                      >
                        查看原邮件
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      disabled={busyId === `rec_${selectedCm.id}`}
                      onClick={() => void handleReconcileCommitment(selectedCm.id)}
                    >
                      自动核对回执
                    </button>
                    {!selectedCm.canComplete ? (
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        data-variant="accent"
                        disabled={busyId === `follow_${selectedCm.id}`}
                        onClick={() => void handleDraftFollowUp(selectedCm)}
                      >
                        催办草稿
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        data-variant="accent"
                        disabled={busyId === selectedCm.id}
                        onClick={() => void handleCompleteCommitment(selectedCm)}
                      >
                        结案
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <p className="fmail-wb-item-meta">选择左侧重点来信、待办或外发派单查看摘要与快捷操作。</p>
              )}
            </aside>
          </div>
        );
      })() : null}

      {data && subTab === 'waiting' ? (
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
                      {todo.messageId && todo.messageFolderId ? (
                        <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(todo.messageFolderId!, todo.messageId!)}>
                          查看原邮件
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        disabled={busyId === todo.id}
                        onClick={() => void handleTodoPatch(todo, { lifecycleBucket: 'active', waitingOn: '' }, '已转为处理中')}
                      >
                        转为处理中
                      </button>
                      <button type="button" className="fmail-btn fmail-btn-compact" disabled={busyId === todo.id} onClick={() => void handleTodoPatch(todo, { status: 'done' }, `已完成「${todo.title}」`)}>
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

      {data && subTab === 'following' ? (
        <section className="fmail-wb-card" aria-label="持续跟进待办">
          <div className="fmail-wb-card-head">
            <h4 className="fmail-wb-card-title">持续跟进（{followingTodos.length}）</h4>
            <button type="button" className="fmail-inline-link" onClick={onOpenTodos}>管理待办</button>
          </div>
          {followingTodos.length === 0 ? (
            <p className="fmail-wb-item-meta">暂无远期或未排期持续跟进项。</p>
          ) : (
            <ul className="fmail-wb-list" role="list">
              {followingTodos.map((todo) => (
                <li key={todo.id} className="fmail-wb-item">
                  <div className="fmail-wb-item-main">
                    <span className="fmail-wb-item-title">{todo.title}</span>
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
                      disabled={busyId === todo.id || !data?.todayDate}
                      onClick={() => void handleTodoPatch(todo, { plannedFor: data?.todayDate }, '已安排到今天')}
                    >
                      + 加入今天
                    </button>
                    <button type="button" className="fmail-btn fmail-btn-compact" disabled={busyId === todo.id} onClick={() => void handleTodoPatch(todo, { status: 'done' }, `已完成「${todo.title}」`)}>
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
