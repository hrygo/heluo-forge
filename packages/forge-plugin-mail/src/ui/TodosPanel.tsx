import * as React from 'react';
import { AvatarBadge } from '@heluo/forge-ui/patterns';
import { useEscapeLayer } from '@heluo/forge-ui/runtime';
import { formatByteSize } from './format-utils.ts';
import { IconCheckCircle, IconPlus, IconReply, IconSparkles, IconX } from './icons.tsx';
import { decodeHtmlEntities } from './text-utils.ts';
import { useFixedPopoverStyle } from './use-fixed-popover-style.ts';
import { useSegmentedIndicator } from './use-segmented-indicator.tsx';
import type { MailDetail, MailSharedStore } from './types.ts';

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
  plannedFor: string | null;
  substeps?: Array<{ id: string; text: string; done: boolean }>;
  version: number;
}

interface OutstandingCommitment {
  id: string;
  title: string;
  sourceMessageId?: string | null;
  sourceFolderId?: string | null;
  deadlineDate?: string | null;
  nextFollowUpAt?: string | null;
  counts?: { total: number; confirmed: number; waived?: number; pendingConfirmation?: number };
  notes?: string;
}

interface TodoStatusCounts {
  open: number;
  waiting: number;
  done: number;
  dismissed: number;
  all: number;
}

export interface TodosPanelProps {
  store: MailSharedStore;
  focusTodoId?: string | null;
  syncVersion?: number;
  onOpenMessage?: (folderId: string, messageId: string) => void;
  onPlanChanged?: () => void;
  onHandoffToChat?: (message: MailDetail, forceNewSession?: boolean) => void;
  onComposeFollowUp?: (message: MailDetail) => void;
}

function getCstTodayDate(nowMs = Date.now()): string {
  return new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 10);
}

function formatMessageTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function extractMailExcerpt(msg: MailDetail): string {
  const raw = msg.bodyView?.kind === 'text'
    ? msg.bodyView.text
    : (msg.bodyView?.kind === 'html'
      ? decodeHtmlEntities(
        msg.bodyView.sanitizedHtml
          .replace(/<style[\s\S]*?<\/style>/giu, ' ')
          .replace(/<script[\s\S]*?<\/script>/giu, ' ')
          .replace(/<[^>]+>/gu, ' '),
      )
      : '');
  return raw.replace(/\s+/gu, ' ').trim().slice(0, 420);
}

function todoStatusBadge(todo: TodoItem): { label: string; tone?: 'ok' | 'warn' } {
  if (todo.status === 'done') return { label: '已完成', tone: 'ok' };
  if (todo.status === 'dismissed') return { label: '已忽略' };
  if (todo.lifecycleBucket === 'waiting') return { label: '等待他人反馈', tone: 'warn' };
  return { label: '处理中' };
}

export function TodosPanel({ store, focusTodoId = null, syncVersion = 0, onOpenMessage, onPlanChanged, onHandoffToChat, onComposeFollowUp }: TodosPanelProps) {
  const [storeSnap, setStoreSnap] = React.useState(() => (typeof store?.getSnapshot === 'function' ? store.getSnapshot() : null));
  const [items, setItems] = React.useState<TodoItem[]>([]);
  const [commitments, setCommitments] = React.useState<OutstandingCommitment[]>([]);
  const [counts, setCounts] = React.useState<TodoStatusCounts | null>(null);
  const [statusFilter, setStatusFilter] = React.useState<'open' | 'waiting' | 'done' | 'dismissed' | 'all'>('open');
  const statusTabIndicator = useSegmentedIndicator<HTMLDivElement>(statusFilter);
  const [priorityFilter, setPriorityFilter] = React.useState<'all' | 'high' | 'normal' | 'low'>('all');
  const [plannedFilter, setPlannedFilter] = React.useState<'all' | 'today' | 'unplanned'>('all');
  const [filterOpen, setFilterOpen] = React.useState(false);
  const filterWrapRef = React.useRef<HTMLDivElement | null>(null);
  const filterBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const filterMenuRef = React.useRef<HTMLDivElement | null>(null);
  const { style: filterStyle, placement: filterPlacement } = useFixedPopoverStyle(filterOpen, filterBtnRef, {
    align: 'right',
    minWidth: 240,
    maxWidth: 280,
    zIndex: 100,
    gap: 6,
    popoverRef: filterMenuRef,
  });
  const consumedFocusIdRef = React.useRef<string | null>(null);
  const [newSubstepText, setNewSubstepText] = React.useState('');
  const [createOpen, setCreateOpen] = React.useState(false);
  const [title, setTitle] = React.useState('');
  const [priority, setPriority] = React.useState<'high' | 'normal' | 'low'>('normal');
  const [dueDate, setDueDate] = React.useState('');
  const [waitingOn, setWaitingOn] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [pendingDeleteId, setPendingDeleteId] = React.useState<string | null>(null);
  const [editingTodo, setEditingTodo] = React.useState<TodoItem | null>(null);
  const [editTitle, setEditTitle] = React.useState('');
  const [editPriority, setEditPriority] = React.useState<'high' | 'normal' | 'low'>('normal');
  const [editDueDate, setEditDueDate] = React.useState('');
  const [editPlannedFor, setEditPlannedFor] = React.useState('');
  const [editWaitingOn, setEditWaitingOn] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const [undoDone, setUndoDone] = React.useState<{ id: string; title: string; version: number } | null>(null);
  const undoTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [evidenceState, setEvidenceState] = React.useState<(
    | { kind: 'todo'; todo: TodoItem; loading: boolean; message: MailDetail | null; error: string }
    | { kind: 'commitment'; commitment: OutstandingCommitment; loading: boolean; message: MailDetail | null; error: string }
  ) | null>(null);
  const evidenceReqSeqRef = React.useRef(0);
  const todosReqSeqRef = React.useRef(0);

  const todayDate = getCstTodayDate();

  React.useEffect(() => (
    typeof store?.subscribe === 'function' && typeof store?.getSnapshot === 'function'
      ? store.subscribe(() => setStoreSnap(store.getSnapshot()))
      : undefined
  ), [store]);

  React.useEffect(() => () => {
    todosReqSeqRef.current += 1;
    evidenceReqSeqRef.current += 1;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, []);

  useEscapeLayer(filterOpen, () => {
    setFilterOpen(false);
    filterBtnRef.current?.focus();
    return true;
  }, { priority: 30 });

  React.useEffect(() => {
    if (!filterOpen || typeof document === 'undefined') return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (filterWrapRef.current && event.target instanceof Node && !filterWrapRef.current.contains(event.target)) {
        setFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [filterOpen]);

  const loadTodos = React.useCallback(async () => {
    const seq = ++todosReqSeqRef.current;
    setLoading(true);
    setErrorText('');
    try {
      const [res, cmRes] = await Promise.all([
        store.apiFetch<{ items: TodoItem[]; counts?: TodoStatusCounts }>(`/todos?status=${encodeURIComponent(statusFilter)}`),
        store.apiFetch<{ items?: OutstandingCommitment[] }>('/commitments?status=outstanding').catch(() => null),
      ]);
      if (seq !== todosReqSeqRef.current) return;
      if (res.ok) {
        const nextItems = res.data.items;
        setItems(nextItems);
        if (res.data.counts) setCounts(res.data.counts);
        setEvidenceState((prev) => {
          if (!prev || prev.kind !== 'todo') return prev;
          const updated = nextItems.find((t) => t.id === prev.todo.id);
          return updated ? { ...prev, todo: updated } : prev;
        });
      } else {
        setErrorText('加载待办列表失败');
      }
      if (cmRes && cmRes.ok && Array.isArray(cmRes.data?.items)) {
        setCommitments(cmRes.data.items);
      } else {
        setCommitments([]);
      }
    } catch {
      if (seq === todosReqSeqRef.current) setErrorText('加载待办列表失败');
    } finally {
      if (seq === todosReqSeqRef.current) setLoading(false);
    }
  }, [statusFilter, store]);

  React.useEffect(() => {
    void loadTodos();
  }, [loadTodos, syncVersion]);

  React.useEffect(() => {
    if (!focusTodoId) {
      consumedFocusIdRef.current = null;
      return;
    }
    if (consumedFocusIdRef.current === focusTodoId) return;
    if (loading) return;
    const target = items.find((item) => item.id === focusTodoId);
    if (target) {
      consumedFocusIdRef.current = focusTodoId;
      if (target.messageId) void openEvidence(target);
    } else if (statusFilter === 'open') {
      setStatusFilter('all');
    } else {
      consumedFocusIdRef.current = focusTodoId;
    }
  }, [focusTodoId, items, loading, statusFilter]);

  const undoDoneHandlerRef = React.useRef<() => Promise<void>>(async () => {});
  React.useEffect(() => {
    if (!undoDone || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
        const target = event.target as (HTMLElement & { tagName?: string; isContentEditable?: boolean }) | null;
        const tag = target?.tagName?.toUpperCase() ?? '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
        event.preventDefault();
        void undoDoneHandlerRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [Boolean(undoDone)]);

  const submitCreate = async () => {
    if (busy) return;
    if (!title.trim()) {
      setErrorText('请输入待办标题');
      return;
    }
    setBusy(true);
    setErrorText('');
    try {
      const cleanWaiting = waitingOn.trim();
      const res = await store.apiFetch<TodoItem>('/todos', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          priority,
          ...(dueDate.trim() ? { dueDate: dueDate.trim() } : {}),
          ...(cleanWaiting ? { lifecycleBucket: 'waiting', waitingOn: cleanWaiting } : {}),
        }),
      });
      if (res.ok) {
        setTitle('');
        setDueDate('');
        setWaitingOn('');
        setCreateOpen(false);
        await loadTodos();
        onPlanChanged?.();
        store.announce('已创建待办');
      } else {
        setErrorText('创建待办失败，请检查日期格式（YYYY-MM-DD）');
      }
    } catch {
      setErrorText('创建待办失败，请检查日期格式（YYYY-MM-DD）');
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = (event: React.FormEvent) => {
    event.preventDefault();
    void submitCreate();
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
      event.preventDefault();
    }
  };

  const handleToggle = async (todo: TodoItem) => {
    if (busy) return;
    setBusy(true);
    setErrorText('');
    try {
      const nextStatus = todo.status === 'done' ? 'open' : 'done';
      const res = await store.apiFetch<TodoItem>(`/todos/${encodeURIComponent(todo.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: todo.version,
          status: nextStatus,
        }),
      });
      if (res.ok) {
        if (nextStatus === 'done') {
          if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
          const nextVersion = typeof res.data?.version === 'number' ? res.data.version : todo.version + 1;
          setUndoDone({ id: todo.id, title: todo.title, version: nextVersion });
          undoTimerRef.current = setTimeout(() => setUndoDone(null), 15_000);
          if (typeof store.showToast === 'function') {
            store.showToast({
              kind: 'undo',
              message: `已完成「${todo.title}」`,
              actionLabel: '撤销（15s）',
              expiresAt: Date.now() + 15_000,
              onAction: () => {
                void store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ expectedVersion: nextVersion, status: 'open' }),
                }).then(() => {
                  if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
                  setUndoDone(null);
                  void loadTodos();
                  onPlanChanged?.();
                });
              },
            });
          } else {
            store.announce('已完成待办，15 秒内可撤销');
          }
        } else {
          setUndoDone(null);
          store.announce('已恢复待办');
        }
        await loadTodos();
        onPlanChanged?.();
      } else {
        setErrorText('更新待办失败，请刷新重试');
      }
    } catch {
      setErrorText('更新待办失败，请刷新重试');
    } finally {
      setBusy(false);
    }
  };

  const handleUndoDone = async () => {
    if (busy || !undoDone) return;
    const target = undoDone;
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<TodoItem>(`/todos/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: target.version,
          status: 'open',
        }),
      });
      if (res.ok) {
        if (undoTimerRef.current) {
          clearTimeout(undoTimerRef.current);
          undoTimerRef.current = null;
        }
        setUndoDone(null);
        await loadTodos();
        onPlanChanged?.();
        store.announce('已撤销完成状态');
      } else {
        setErrorText('撤销失败，请刷新重试');
      }
    } catch {
      setErrorText('撤销失败，请刷新重试');
    } finally {
      setBusy(false);
    }
  };
  undoDoneHandlerRef.current = handleUndoDone;

  const handlePlanToggle = async (todo: TodoItem) => {
    if (busy) return;
    const isPlannedToday = todo.plannedFor === todayDate;
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<TodoItem>(`/todos/${encodeURIComponent(todo.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: todo.version,
          plannedFor: isPlannedToday ? null : todayDate,
        }),
      });
      if (res.ok) {
        await loadTodos();
        onPlanChanged?.();
        store.announce(isPlannedToday ? '已移出今天' : '已加入今天');
      } else {
        setErrorText('更新今日排期失败，请稍后重试');
      }
    } catch {
      setErrorText('更新今日排期失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleWaiting = async (todo: TodoItem) => {
    if (busy) return;
    setBusy(true);
    try {
      const toWaiting = todo.lifecycleBucket !== 'waiting';
      const res = await store.apiFetch<TodoItem>(`/todos/${encodeURIComponent(todo.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: todo.version,
          lifecycleBucket: toWaiting ? 'waiting' : 'active',
          waitingOn: toWaiting ? (todo.waitingOn || '相关同事') : '',
        }),
      });
      if (res.ok) {
        await loadTodos();
        onPlanChanged?.();
      } else {
        setErrorText('更新待办状态失败');
      }
    } catch {
      setErrorText('更新待办状态失败');
    } finally {
      setBusy(false);
    }
  };

  const handlePatchSubsteps = async (todo: TodoItem, nextSubsteps: Array<{ id: string; text: string; done: boolean }>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<TodoItem>(`/todos/${encodeURIComponent(todo.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ expectedVersion: todo.version, substeps: nextSubsteps }),
      });
      if (res.ok) {
        await loadTodos();
        onPlanChanged?.();
        return true;
      }
      setErrorText('更新子步骤失败，请刷新重试');
      return false;
    } catch {
      setErrorText('更新子步骤失败，请刷新重试');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const openEvidence = async (todo: TodoItem) => {
    if (!todo.messageId) return;
    if (evidenceState?.kind !== 'todo' || evidenceState.todo.id !== todo.id) setNewSubstepText('');
    const seq = ++evidenceReqSeqRef.current;
    setEvidenceState({ kind: 'todo', todo, loading: true, message: null, error: '' });
    try {
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(todo.messageId)}`);
      if (seq !== evidenceReqSeqRef.current) return;
      if (res.ok) {
        setEvidenceState({ kind: 'todo', todo, loading: false, message: res.data, error: '' });
      } else {
        setEvidenceState({ kind: 'todo', todo, loading: false, message: null, error: '无法加载原邮件依据，可能已被删除或当前离线' });
      }
    } catch {
      if (seq !== evidenceReqSeqRef.current) return;
      setEvidenceState({ kind: 'todo', todo, loading: false, message: null, error: '加载原邮件依据失败，请稍后重试' });
    }
  };

  const openCommitmentEvidence = async (commitment: OutstandingCommitment) => {
    const seq = ++evidenceReqSeqRef.current;
    if (!commitment.sourceMessageId) {
      setEvidenceState({ kind: 'commitment', commitment, loading: false, message: null, error: '' });
      return;
    }
    setEvidenceState({ kind: 'commitment', commitment, loading: true, message: null, error: '' });
    try {
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(commitment.sourceMessageId)}`);
      if (seq !== evidenceReqSeqRef.current) return;
      if (res.ok) {
        setEvidenceState({ kind: 'commitment', commitment, loading: false, message: res.data, error: '' });
      } else {
        setEvidenceState({ kind: 'commitment', commitment, loading: false, message: null, error: '无法加载原邮件依据，可能已被删除或当前离线' });
      }
    } catch {
      if (seq !== evidenceReqSeqRef.current) return;
      setEvidenceState({ kind: 'commitment', commitment, loading: false, message: null, error: '加载原邮件依据失败，请稍后重试' });
    }
  };

  const closeEvidence = () => {
    evidenceReqSeqRef.current += 1;
    setEvidenceState(null);
  };

  const beginEdit = (todo: TodoItem) => {
    setEditingTodo(todo);
    setEditTitle(todo.title);
    setEditPriority(todo.priority);
    setEditDueDate(todo.dueDate ?? '');
    setEditPlannedFor(todo.plannedFor ?? '');
    setEditWaitingOn(todo.waitingOn ?? '');
    setErrorText('');
  };

  const handleSaveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !editingTodo) return;
    if (!editTitle.trim()) {
      setErrorText('请输入待办标题');
      return;
    }
    const isoDateRe = /^\d{4}-\d{2}-\d{2}$/u;
    if (editDueDate.trim() && !isoDateRe.test(editDueDate.trim())) {
      setErrorText('截止日期格式须为 YYYY-MM-DD');
      return;
    }
    if (editPlannedFor.trim() && !isoDateRe.test(editPlannedFor.trim())) {
      setErrorText('计划日期格式须为 YYYY-MM-DD');
      return;
    }
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<TodoItem>(`/todos/${encodeURIComponent(editingTodo.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: editingTodo.version,
          title: editTitle.trim(),
          priority: editPriority,
          dueDate: editDueDate.trim() || null,
          plannedFor: editPlannedFor.trim() || null,
          waitingOn: editWaitingOn.trim(),
        }),
      });
      if (res.ok) {
        setEditingTodo(null);
        await loadTodos();
        onPlanChanged?.();
        store.announce('已保存待办修改');
      } else {
        setErrorText(res.code === 'STALE_REVISION' ? '待办已在别处更新，请刷新重试' : '保存待办修改失败');
      }
    } catch {
      setErrorText('保存待办修改失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (todo: TodoItem) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, { method: 'DELETE' });
      if (res.ok) {
        setPendingDeleteId(null);
        if (undoDone?.id === todo.id) {
          if (undoTimerRef.current) {
            clearTimeout(undoTimerRef.current);
            undoTimerRef.current = null;
          }
          setUndoDone(null);
        }
        if (evidenceState?.kind === 'todo' && evidenceState.todo.id === todo.id) closeEvidence();
        await loadTodos();
        onPlanChanged?.();
        store.announce('已删除待办');
      } else {
        setErrorText('删除待办失败，请稍后重试');
      }
    } catch {
      setErrorText('删除待办失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const renderTodoRow = (todo: TodoItem, prio?: 'P0' | 'P1') => {
    const isDueTodayOrOverdue = Boolean(todo.dueDate && todo.dueDate <= todayDate);
    const isPlannedToday = todo.plannedFor === todayDate;
    const isEvidenceActive = evidenceState?.kind === 'todo' && evidenceState.todo.id === todo.id;
    return (
      <li
        key={todo.id}
        className={prio ? 'fmail-wb-item fmail-wb-item-prio' : 'fmail-wb-item'}
        data-prio={prio}
        data-selected={isEvidenceActive ? 'true' : 'false'}
      >
        {editingTodo?.id === todo.id ? (
          <form className="fmail-wb-form fmail-wb-edit-form" onSubmit={(e) => void handleSaveEdit(e)}>
            <div className="fmail-form-row-stretch">
              <input
                className="fmail-wb-input fmail-wb-grow"
                aria-label="编辑待办标题"
                value={editTitle}
                onKeyDown={handleInputKeyDown}
                onChange={(e) => setEditTitle(e.target.value)}
              />
              <select
                className="fmail-wb-select"
                aria-label="编辑待办优先级"
                value={editPriority}
                onChange={(e) => setEditPriority(e.target.value as 'high' | 'normal' | 'low')}
              >
                <option value="high">高优</option>
                <option value="normal">普通</option>
                <option value="low">低优</option>
              </select>
            </div>
            <div className="fmail-form-row-stretch">
              <input
                type="date"
                className="fmail-wb-input"
                aria-label="编辑截止日期"
                value={editDueDate}
                onChange={(e) => setEditDueDate(e.target.value)}
              />
              <input
                type="date"
                className="fmail-wb-input"
                aria-label="编辑计划日期"
                value={editPlannedFor}
                onChange={(e) => setEditPlannedFor(e.target.value)}
              />
              <input
                className="fmail-wb-input fmail-wb-grow"
                aria-label="编辑等待对象"
                placeholder="等待对象（可选）"
                value={editWaitingOn}
                onKeyDown={handleInputKeyDown}
                onChange={(e) => setEditWaitingOn(e.target.value)}
              />
            </div>
            <div className="fmail-batch-actions">
              <button type="submit" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busy}>保存</button>
              <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => setEditingTodo(null)}>取消</button>
            </div>
          </form>
        ) : (
        <>
        <input
          type="checkbox"
          className="fmail-todo-round-check"
          aria-label={todo.status === 'done' ? `恢复待办：${todo.title}` : `完成待办：${todo.title}`}
          checked={todo.status === 'done'}
          disabled={busy || todo.status === 'dismissed'}
          onChange={() => void handleToggle(todo)}
        />
        <div
          className={todo.messageId ? 'fmail-wb-item-main fmail-todo-row-clickable' : 'fmail-wb-item-main'}
          role={todo.messageId ? 'button' : undefined}
          tabIndex={todo.messageId ? 0 : undefined}
          onClick={todo.messageId ? () => void openEvidence(todo) : undefined}
          onKeyDown={todo.messageId ? (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void openEvidence(todo);
            }
          } : undefined}
        >
          <span className="fmail-wb-item-title">
            {todo.title}{' '}
            {todo.lifecycleBucket === 'waiting' ? <span className="fmail-badge" data-tone="warn">等待中</span> : null}
            {isDueTodayOrOverdue && !isPlannedToday ? <span className="fmail-badge" data-tone="accent">已到期</span> : null}
          </span>
          <span className="fmail-wb-item-meta">
            {[
              todo.priority === 'high' ? '高优' : todo.priority === 'low' ? '低优' : '普通',
              todo.dueDate ? `截止 ${todo.dueDate}` : '',
              todo.plannedFor ? `计划 ${todo.plannedFor}` : '',
              todo.waitingOn ? `等待：${todo.waitingOn}` : '',
              todo.messageSubject ? `关联：${todo.messageSubject}` : '',
            ].filter(Boolean).join(' · ')}
          </span>
        </div>
        <div className="fmail-batch-actions">
          {todo.status === 'open' ? (
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              data-variant={isPlannedToday ? undefined : 'accent'}
              aria-label={isPlannedToday ? `已在今天，点击移出今天：${todo.title}` : `加入今天：${todo.title}`}
              disabled={busy}
              onClick={() => void handlePlanToggle(todo)}
            >
              {isPlannedToday ? '已在今天' : '+ 加入今天'}
            </button>
          ) : null}
          <span className="fmail-row-hover-actions">
            {todo.messageId ? (
              <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => void openEvidence(todo)}>
                依据
              </button>
            ) : null}
            {todo.messageId && todo.messageFolderId && onOpenMessage ? (
              <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(todo.messageFolderId!, todo.messageId!)}>
                查看原邮件
              </button>
            ) : null}
            <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => beginEdit(todo)}>
              编辑
            </button>
            {todo.status === 'open' ? (
              <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleToggleWaiting(todo)}>
                {todo.lifecycleBucket === 'waiting' ? '转处理中' : '标等待'}
              </button>
            ) : null}
            <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleToggle(todo)}>
              {todo.status === 'done' ? '恢复' : '完成'}
            </button>
            {pendingDeleteId !== todo.id ? (
              <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => setPendingDeleteId(todo.id)}>
                删除
              </button>
            ) : null}
          </span>
          {pendingDeleteId === todo.id ? (
            <>
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                data-variant="danger"
                disabled={busy}
                onClick={() => void handleDelete(todo)}
              >
                确认删除
              </button>
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                onClick={() => setPendingDeleteId(null)}
              >
                取消
              </button>
            </>
          ) : null}
        </div>
        </>
        )}
      </li>
    );
  };

  const filteredItems = items.filter((todo) => {
    if (priorityFilter !== 'all' && todo.priority !== priorityFilter) return false;
    const isInToday = todo.plannedFor === todayDate || Boolean(todo.dueDate && todo.dueDate <= todayDate);
    if (plannedFilter === 'today' && !isInToday) return false;
    if (plannedFilter === 'unplanned' && isInToday) return false;
    return true;
  });
  const filteredCommitments = commitments.filter((cm) => {
    if (priorityFilter !== 'all') return false;
    const isDueToday = Boolean(cm.deadlineDate && cm.deadlineDate <= todayDate);
    if (plannedFilter === 'today' && !isDueToday) return false;
    if (plannedFilter === 'unplanned' && isDueToday) return false;
    return true;
  });
  const overdueItems = filteredItems.filter((todo) => Boolean(todo.dueDate && todo.dueDate < todayDate));
  const todayItems = filteredItems.filter((todo) => !(todo.dueDate && todo.dueDate < todayDate) && (todo.dueDate === todayDate || todo.plannedFor === todayDate));
  const laterItems = filteredItems.filter((todo) => !(todo.dueDate && todo.dueDate < todayDate) && todo.dueDate !== todayDate && todo.plannedFor !== todayDate);
  const activeFilterCount = (priorityFilter !== 'all' ? 1 : 0) + (plannedFilter !== 'all' ? 1 : 0);

  const renderCommitmentRow = (cm: OutstandingCommitment) => {
    const isSelected = evidenceState?.kind === 'commitment' && evidenceState.commitment.id === cm.id;
    return (
      <li key={`cm-${cm.id}`} className="fmail-wb-item" data-selected={isSelected ? 'true' : 'false'}>
        <div
          className="fmail-wb-item-main fmail-todo-row-clickable"
          role="button"
          tabIndex={0}
          onClick={() => void openCommitmentEvidence(cm)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void openCommitmentEvidence(cm);
            }
          }}
        >
          <span className="fmail-wb-item-title">
            <span className="fmail-badge" data-tone="warn">外发跟进中</span>{' '}
            {cm.title}
          </span>
          <span className="fmail-wb-item-meta">
            {[
              cm.deadlineDate ? `截止 ${cm.deadlineDate}` : '',
              cm.nextFollowUpAt ? `下次跟进 ${cm.nextFollowUpAt.slice(0, 10)}` : '',
              cm.counts ? `已确认 ${cm.counts.confirmed}/${cm.counts.total}` : '',
            ].filter(Boolean).join(' · ') || '等待对方回执'}
          </span>
        </div>
        <div className="fmail-batch-actions">
          <button
            type="button"
            className="fmail-btn fmail-btn-compact"
            onClick={() => void openCommitmentEvidence(cm)}
          >
            依据
          </button>
          {cm.sourceMessageId && cm.sourceFolderId && onOpenMessage ? (
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              onClick={() => onOpenMessage(cm.sourceFolderId!, cm.sourceMessageId!)}
            >
              查看原邮件
            </button>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <div className="fmail-wb-scroll" data-testid="fmail-todos-panel">
      <div className="fmail-wb-inner">
        <header className="fmail-page-header">
          <div className="fmail-page-header-left">
            <span className="fmail-page-icon" aria-hidden="true"><IconCheckCircle size={18} /></span>
            <div className="fmail-page-title-group">
              <h3 className="fmail-page-title">邮件待办</h3>
              <p className="fmail-page-subtitle">集中跟进从邮件转入的待办与等待他人反馈事项</p>
            </div>
          </div>
          <div className="fmail-page-header-actions">
            <div ref={statusTabIndicator.containerRef} className="fmail-workspace-tabs" role="tablist" aria-label="待办状态筛选">
              {statusTabIndicator.indicator}
              {([
                ['open', '待办（含等待）'],
                ['waiting', '外发跟进'],
                ['done', '已完成'],
                ['dismissed', '已忽略'],
                ['all', '全部'],
              ] as const).map(([st, label]) => {
                const baseCount = counts ? counts[st] : (statusFilter === st ? items.length : null);
                const count = (st === 'waiting' || st === 'open' || st === 'all') && baseCount !== null
                  ? baseCount + commitments.length
                  : baseCount;
                return (
                  <button
                    key={st}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === st}
                    className="fmail-workspace-tab"
                    data-active={statusFilter === st ? 'true' : 'false'}
                    onClick={() => {
                      setPendingDeleteId(null);
                      setStatusFilter(st);
                    }}
                  >
                    {count !== null && count > 0 ? `${label}（${count}）` : label}
                  </button>
                );
              })}
            </div>
            <div className="fmail-more-wrap" ref={filterWrapRef}>
              <button
                ref={filterBtnRef}
                type="button"
                className="fmail-btn fmail-btn-compact"
                aria-expanded={filterOpen}
                onClick={() => setFilterOpen((prev) => !prev)}
              >
                {activeFilterCount > 0 ? `筛选（${activeFilterCount}）▾` : '筛选 ▾'}
              </button>
              {filterOpen ? (
                <div
                  ref={filterMenuRef}
                  className="fmail-more-menu fmail-todos-filter-menu"
                  style={filterStyle}
                  data-placement={filterPlacement}
                  role="group"
                  aria-label="待办筛选条件"
                >
                  <div className="fmail-wb-item-meta">优先级</div>
                  <div className="fmail-list-filter-pills">
                    {([['all', '全部'], ['high', '高优'], ['normal', '普通'], ['low', '低优']] as const).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        className="fmail-prio-chip"
                        data-active={priorityFilter === k ? 'true' : 'false'}
                        onClick={() => setPriorityFilter(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <div className="fmail-wb-item-meta">今日排期</div>
                  <div className="fmail-list-filter-pills">
                    {([['all', '全部'], ['today', '已在今天'], ['unplanned', '未排期']] as const).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        className="fmail-prio-chip"
                        data-active={plannedFilter === k ? 'true' : 'false'}
                        onClick={() => setPlannedFilter(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  {activeFilterCount > 0 ? (
                    <button
                      type="button"
                      className="fmail-inline-link"
                      onClick={() => {
                        setPriorityFilter('all');
                        setPlannedFilter('all');
                      }}
                    >
                      清空筛选
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              data-variant="accent"
              aria-expanded={createOpen}
              onClick={() => setCreateOpen((prev) => !prev)}
            >
              <IconPlus size={13} />
              <span>新建待办</span>
            </button>
          </div>
        </header>

        <div
          className="fmail-todos-layout"
          data-has-evidence={evidenceState ? 'true' : 'false'}
          data-has-items={filteredItems.length > 0 || ((statusFilter === 'open' || statusFilter === 'waiting' || statusFilter === 'all') && filteredCommitments.length > 0) ? 'true' : 'false'}
        >
          <div className="fmail-todos-main">
            <section className="fmail-wb-card">
              {createOpen ? (
                <form className="fmail-form-row-stretch" data-testid="fmail-todo-create-form" onSubmit={handleCreate}>
                  <input
                    className="fmail-wb-input fmail-wb-grow"
                    placeholder="新增待办事项…"
                    aria-label="新增待办事项"
                    value={title}
                    onKeyDown={handleInputKeyDown}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                  <select
                    className="fmail-wb-select"
                    aria-label="优先级"
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as 'high' | 'normal' | 'low')}
                  >
                    <option value="high">高优</option>
                    <option value="normal">普通</option>
                    <option value="low">低优</option>
                  </select>
                  <input
                    type="date"
                    className="fmail-wb-input"
                    aria-label="截止日期"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                  />
                  <input
                    className="fmail-wb-input"
                    placeholder="等待对象（可选）"
                    aria-label="等待对象"
                    value={waitingOn}
                    onKeyDown={handleInputKeyDown}
                    onChange={(e) => setWaitingOn(e.target.value)}
                  />
                  <button type="submit" className="fmail-btn" data-variant="accent" disabled={busy}>
                    <IconPlus size={13} />
                    <span>添加</span>
                  </button>
                  <button type="button" className="fmail-btn" onClick={() => setCreateOpen(false)}>取消</button>
                </form>
              ) : null}

              {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

              {undoDone && !storeSnap?.globalToastMounted ? (
                <div className="fmail-undo-bar" role="status" data-testid="fmail-todo-undo-bar">
                  <span>已完成「{undoDone.title}」</span>
                  <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleUndoDone()}>
                    撤销（15 秒）
                  </button>
                </div>
              ) : null}

              {loading && filteredItems.length === 0 ? (
                <div className="fmail-wb-loading" aria-busy="true" aria-label="正在加载待办">
                  <div className="fmail-skeleton-line fmail-skeleton-md" />
                  <div className="fmail-skeleton-line fmail-skeleton-sm" />
                </div>
              ) : filteredItems.length === 0 && !((statusFilter === 'open' || statusFilter === 'waiting' || statusFilter === 'all') && filteredCommitments.length > 0) ? (
                <div className="fmail-wb-empty">
                  <IconCheckCircle size={26} className="fmail-empty-icon" />
                  <span>暂无符合条件的待办事项</span>
                </div>
              ) : statusFilter === 'open' ? (
                <>
                  {overdueItems.length > 0 ? (
                    <div className="fmail-todos-group" data-testid="fmail-todos-group-overdue">
                      <div className="fmail-todos-group-head" data-tone="danger">
                        <span>已逾期（需优先跟进）</span>
                        <span className="fmail-badge" data-tone="danger">{overdueItems.length}</span>
                      </div>
                      <ul className="fmail-wb-list" role="list">
                        {overdueItems.map((todo) => renderTodoRow(todo, 'P0'))}
                      </ul>
                    </div>
                  ) : null}
                  {todayItems.length > 0 ? (
                    <div className="fmail-todos-group" data-testid="fmail-todos-group-today">
                      <div className="fmail-todos-group-head">
                        <span>今日到期</span>
                        <span className="fmail-badge" data-tone="warn">{todayItems.length}</span>
                      </div>
                      <ul className="fmail-wb-list" role="list">
                        {todayItems.map((todo) => renderTodoRow(todo, 'P1'))}
                      </ul>
                    </div>
                  ) : null}
                  {laterItems.length > 0 || filteredCommitments.length > 0 ? (
                    <div className="fmail-todos-group" data-testid="fmail-todos-group-later">
                      <div className="fmail-todos-group-head">
                        <span>外发跟进与后续</span>
                        <span className="fmail-badge">{laterItems.length + filteredCommitments.length}</span>
                      </div>
                      <ul className="fmail-wb-list" role="list">
                        {laterItems.map((todo) => renderTodoRow(todo))}
                        {filteredCommitments.map((cm) => renderCommitmentRow(cm))}
                      </ul>
                    </div>
                  ) : null}
                </>
              ) : (
                <ul className="fmail-wb-list" role="list">
                  {filteredItems.map((todo) => renderTodoRow(todo))}
                  {(statusFilter === 'waiting' || statusFilter === 'all') ? filteredCommitments.map((cm) => renderCommitmentRow(cm)) : null}
                </ul>
              )}
            </section>
          </div>

          {evidenceState ? (
            <aside className="fmail-evidence-drawer" aria-label={evidenceState.kind === 'commitment' ? '派单依据' : '原邮件依据'} data-testid="fmail-todo-evidence-drawer">
              <div className="fmail-wb-card-head">
                <div className="fmail-batch-actions">
                  <h4 className="fmail-wb-card-title">{evidenceState.kind === 'commitment' ? '派单依据' : '原邮件依据'}</h4>
                  <span className="fmail-badge" data-tone={evidenceState.kind === 'commitment' ? 'warn' : todoStatusBadge(evidenceState.todo).tone}>
                    {evidenceState.kind === 'commitment' ? '外发跟进中' : todoStatusBadge(evidenceState.todo).label}
                  </span>
                </div>
                <button type="button" className="fmail-btn fmail-btn-icon fmail-btn-compact" aria-label="关闭原邮件依据" onClick={closeEvidence}>
                  <IconX size={13} />
                </button>
              </div>
              {evidenceState.kind === 'commitment' ? (
                <div className="fmail-evidence-reminder" data-testid="fmail-commitment-evidence-card">
                  <div className="fmail-wb-item-title">{evidenceState.commitment.title}</div>
                  <span className="fmail-wb-item-meta">
                    {[
                      evidenceState.commitment.counts ? `已确认 ${evidenceState.commitment.counts.confirmed}/${evidenceState.commitment.counts.total}` : '',
                      evidenceState.commitment.deadlineDate ? `截止 ${evidenceState.commitment.deadlineDate}` : '未设截止日期',
                      evidenceState.commitment.nextFollowUpAt ? `下次跟进 ${evidenceState.commitment.nextFollowUpAt.slice(0, 10)}` : '',
                    ].filter(Boolean).join(' · ') || '等待对方回执'}
                  </span>
                  {evidenceState.commitment.notes ? (
                    <p className="fmail-evidence-excerpt">{evidenceState.commitment.notes}</p>
                  ) : null}
                </div>
              ) : (
                <div className="fmail-substeps-card" data-testid="fmail-todos-evidence-substeps">
                  <strong className="fmail-substeps-title">下一步清单</strong>
                  {(evidenceState.todo.substeps ?? []).length > 0 ? (
                    <ul className="fmail-substeps-list" role="list">
                      {(evidenceState.todo.substeps ?? []).map((step) => (
                        <li key={step.id} className="fmail-substep-row" data-done={step.done ? 'true' : undefined}>
                          <label className="fmail-substep-label">
                            <input
                              type="checkbox"
                              checked={step.done}
                              disabled={busy}
                              onChange={() => void handlePatchSubsteps(
                                evidenceState.todo,
                                (evidenceState.todo.substeps ?? []).map((s) => (s.id === step.id ? { ...s, done: !s.done } : s)),
                              )}
                            />
                            <span>{step.text}</span>
                          </label>
                          <button
                            type="button"
                            className="fmail-inline-link"
                            disabled={busy}
                            aria-label={`移除子步骤 ${step.text}`}
                            onClick={() => void handlePatchSubsteps(
                              evidenceState.todo,
                              (evidenceState.todo.substeps ?? []).filter((s) => s.id !== step.id),
                            )}
                          >
                            移除
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="fmail-wb-item-meta">暂无子步骤，可在此拆解行动清单。</span>
                  )}
                  <form
                    className="fmail-substep-add-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = newSubstepText.trim();
                      if (!clean || busy) return;
                      void handlePatchSubsteps(evidenceState.todo, [
                        ...(evidenceState.todo.substeps ?? []),
                        { id: `step_${Date.now()}`, text: clean, done: false },
                      ]).then((ok) => {
                        if (ok) setNewSubstepText('');
                      });
                    }}
                  >
                    <input
                      type="text"
                      className="fmail-wb-input"
                      aria-label="新增待办子步骤"
                      placeholder="+ 添加子步骤…"
                      value={newSubstepText}
                      onKeyDown={handleInputKeyDown}
                      onChange={(e) => setNewSubstepText(e.target.value)}
                    />
                    <button type="submit" className="fmail-btn fmail-btn-compact" disabled={!newSubstepText.trim() || busy}>
                      添加
                    </button>
                  </form>
                </div>
              )}
              {evidenceState.loading ? (
                <p className="fmail-wb-item-meta">正在读取原邮件依据…</p>
              ) : evidenceState.error ? (
                <div className="fmail-danger-note" role="alert">{evidenceState.error}</div>
              ) : evidenceState.message && evidenceState.message.spamState === 'clean' ? (() => {
                const msg = evidenceState.message;
                const isOutbound = msg.direction === 'outbound';
                const firstTo = msg.to?.[0];
                const firstToLabel = typeof firstTo === 'string'
                  ? firstTo.trim()
                  : (firstTo && typeof firstTo === 'object'
                    ? String((firstTo as { name?: string; email?: string }).name || (firstTo as { name?: string; email?: string }).email || '')
                    : '');
                const peerLabel = isOutbound && firstToLabel
                  ? `致：${firstToLabel}${msg.to && msg.to.length > 1 ? ` 等 ${msg.to.length} 人` : ''}`
                  : (msg.from?.name || msg.from?.email || '未知发件人');
                const atts = Array.isArray(msg.attachments) ? msg.attachments : [];
                const totalAttBytes = atts.reduce((sum, a) => sum + (Number.isFinite(Number(a.byteSize)) ? Number(a.byteSize) : 0), 0);
                return (
                  <>
                    <div className="fmail-evidence-peer">
                      <AvatarBadge name={peerLabel.replace(/^致：/u, '')} size={28} />
                      <div className="fmail-wb-item-main">
                        <span className="fmail-wb-item-title">{msg.subject || '（无主题）'}</span>
                        <span className="fmail-wb-item-meta">
                          {[
                            peerLabel,
                            formatMessageTime(msg.receivedAt),
                            atts.length > 0 ? `附件 ${atts.length} 个${totalAttBytes > 0 ? `（${formatByteSize(totalAttBytes)}）` : ''}` : '',
                          ].filter(Boolean).join(' · ')}
                        </span>
                      </div>
                    </div>
                    <p className="fmail-evidence-excerpt">{extractMailExcerpt(msg) || '暂无正文摘要'}</p>
                    {evidenceState.kind === 'todo' ? (
                      <div className="fmail-evidence-reminder" data-testid="fmail-todo-reminder-card">
                        <div className="fmail-wb-item-title">跟进提醒状态</div>
                        <span className="fmail-wb-item-meta">
                          {[
                            evidenceState.todo.lifecycleBucket === 'waiting'
                              ? `等待对象：${evidenceState.todo.waitingOn || '相关同事'}`
                              : '当前状态：推进处理中',
                            evidenceState.todo.dueDate ? `截止 ${evidenceState.todo.dueDate}` : '未设截止日期',
                            evidenceState.todo.plannedFor ? `已排期 ${evidenceState.todo.plannedFor}` : '',
                          ].filter(Boolean).join(' · ')}
                        </span>
                        <span className="fmail-wb-item-meta">收到对方回复后，可在原会话一键闭环对应待办。</span>
                        {onOpenMessage ? (
                          <button
                            type="button"
                            className="fmail-inline-link"
                            onClick={() => onOpenMessage(msg.folderId || evidenceState.todo.messageFolderId || '', msg.id)}
                          >
                            前往原邮件处理关联待办 →
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    <div className="fmail-batch-actions">
                      {onOpenMessage ? (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          onClick={() => onOpenMessage(
                            msg.folderId || (evidenceState.kind === 'todo' ? evidenceState.todo.messageFolderId : evidenceState.commitment.sourceFolderId) || '',
                            msg.id,
                          )}
                        >
                          打开原信
                        </button>
                      ) : null}
                      {onComposeFollowUp && msg.spamState === 'clean' ? (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant="primary"
                          onClick={() => onComposeFollowUp(msg)}
                        >
                          <IconReply size={12} />
                          <span>写信追问</span>
                        </button>
                      ) : null}
                      {onHandoffToChat && msg.spamState === 'clean' ? (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant="accent"
                          aria-label="问小原 · 协助推进"
                          title="问小原 · 协助推进"
                          onClick={(event) => onHandoffToChat(msg, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                        >
                          <IconSparkles size={12} />
                          <span>小原</span>
                        </button>
                      ) : null}
                    </div>
                  </>
                );
              })() : evidenceState.message ? (
                <p className="fmail-wb-item-meta">垃圾或未判级邮件不展示正文依据。</p>
              ) : evidenceState.kind === 'commitment' && !evidenceState.commitment.sourceMessageId ? (
                <p className="fmail-wb-item-meta">该外发派单暂无关联原邮件。</p>
              ) : null}
            </aside>
          ) : (filteredItems.length > 0 || ((statusFilter === 'open' || statusFilter === 'waiting' || statusFilter === 'all') && filteredCommitments.length > 0)) ? (
            <aside className="fmail-evidence-drawer fmail-evidence-placeholder" aria-label="原邮件依据引导">
              <div className="fmail-wb-card-title">原邮件依据与行动拆解</div>
              <p className="fmail-wb-item-meta">
                点击左侧任一待办或外发跟进项，可在此对照原信摘要、拆解下一步子清单，或唤起小原协助推进。
              </p>
            </aside>
          ) : null}
        </div>
      </div>
    </div>
  );
}
