import * as React from 'react';
import { IconCheckCircle, IconPlus, IconSparkles, IconX } from './icons.tsx';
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
  version: number;
}

export interface TodosPanelProps {
  store: MailSharedStore;
  onOpenMessage?: (folderId: string, messageId: string) => void;
  onPlanChanged?: () => void;
  onHandoffToChat?: (message: MailDetail) => void;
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
      ? msg.bodyView.sanitizedHtml
          .replace(/<style[\s\S]*?<\/style>/giu, ' ')
          .replace(/<script[\s\S]*?<\/script>/giu, ' ')
          .replace(/<[^>]+>/gu, ' ')
      : '');
  return raw.replace(/\s+/gu, ' ').trim().slice(0, 420);
}

export function TodosPanel({ store, onOpenMessage, onPlanChanged, onHandoffToChat }: TodosPanelProps) {
  const [items, setItems] = React.useState<TodoItem[]>([]);
  const [statusFilter, setStatusFilter] = React.useState<'open' | 'waiting' | 'done' | 'all'>('open');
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
  const [evidenceState, setEvidenceState] = React.useState<{
    todo: TodoItem;
    loading: boolean;
    message: MailDetail | null;
    error: string;
  } | null>(null);
  const evidenceReqSeqRef = React.useRef(0);
  const todosReqSeqRef = React.useRef(0);

  const todayDate = getCstTodayDate();

  React.useEffect(() => () => {
    todosReqSeqRef.current += 1;
    evidenceReqSeqRef.current += 1;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, []);

  const loadTodos = React.useCallback(async () => {
    const seq = ++todosReqSeqRef.current;
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<{ items: TodoItem[] }>(`/todos?status=${encodeURIComponent(statusFilter)}`);
      if (seq !== todosReqSeqRef.current) return;
      if (res.ok) setItems(res.data.items);
      else setErrorText('加载待办列表失败');
    } catch {
      if (seq === todosReqSeqRef.current) setErrorText('加载待办列表失败');
    } finally {
      if (seq === todosReqSeqRef.current) setLoading(false);
    }
  }, [statusFilter, store]);

  React.useEffect(() => {
    void loadTodos();
  }, [loadTodos]);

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
          store.announce('已完成待办，15 秒内可撤销');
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

  const openEvidence = async (todo: TodoItem) => {
    if (!todo.messageId) return;
    const seq = ++evidenceReqSeqRef.current;
    setEvidenceState({ todo, loading: true, message: null, error: '' });
    try {
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(todo.messageId)}`);
      if (seq !== evidenceReqSeqRef.current) return;
      if (res.ok) {
        setEvidenceState({ todo, loading: false, message: res.data, error: '' });
      } else {
        setEvidenceState({ todo, loading: false, message: null, error: '无法加载原邮件依据，可能已被删除或当前离线' });
      }
    } catch {
      if (seq !== evidenceReqSeqRef.current) return;
      setEvidenceState({ todo, loading: false, message: null, error: '加载原邮件依据失败，请稍后重试' });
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
        if (evidenceState?.todo.id === todo.id) closeEvidence();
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
    const isPlannedToday = todo.plannedFor === todayDate;
    return (
      <li
        key={todo.id}
        className={prio ? 'fmail-wb-item fmail-wb-item-prio' : 'fmail-wb-item'}
        data-prio={prio}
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
        <div className="fmail-wb-item-main">
          <span className="fmail-wb-item-title">
            {todo.title}{' '}
            {todo.lifecycleBucket === 'waiting' ? <span className="fmail-badge" data-tone="warn">等待中</span> : null}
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
              disabled={busy}
              onClick={() => void handlePlanToggle(todo)}
            >
              {isPlannedToday ? '移出今天' : '+ 加入今天'}
            </button>
          ) : null}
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
          ) : (
            <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => setPendingDeleteId(todo.id)}>
              删除
            </button>
          )}
        </div>
        </>
        )}
      </li>
    );
  };

  const overdueItems = items.filter((todo) => Boolean(todo.dueDate && todo.dueDate < todayDate));
  const todayItems = items.filter((todo) => !(todo.dueDate && todo.dueDate < todayDate) && (todo.dueDate === todayDate || todo.plannedFor === todayDate));
  const laterItems = items.filter((todo) => !(todo.dueDate && todo.dueDate < todayDate) && todo.dueDate !== todayDate && todo.plannedFor !== todayDate);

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
            <div className="fmail-workspace-tabs" role="tablist" aria-label="待办状态筛选">
              {([
                ['open', '待办（含等待）'],
                ['waiting', '仅等待中'],
                ['done', '已完成'],
                ['all', '全部'],
              ] as const).map(([st, label]) => (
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
                  {label}
                </button>
              ))}
            </div>
          </div>
        </header>

        <div className="fmail-todos-layout" data-has-evidence={evidenceState ? 'true' : 'false'}>
          <div className="fmail-todos-main">
            <section className="fmail-wb-card">
              <form className="fmail-form-row-stretch" onSubmit={handleCreate}>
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
              </form>

              {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

              {undoDone ? (
                <div className="fmail-undo-bar" role="status" data-testid="fmail-todo-undo-bar">
                  <span>已完成「{undoDone.title}」</span>
                  <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleUndoDone()}>
                    撤销（15 秒）
                  </button>
                </div>
              ) : null}

              {loading && items.length === 0 ? (
                <div className="fmail-wb-loading" aria-busy="true" aria-label="正在加载待办">
                  <div className="fmail-skeleton-line fmail-skeleton-md" />
                  <div className="fmail-skeleton-line fmail-skeleton-sm" />
                </div>
              ) : items.length === 0 ? (
                <div className="fmail-wb-empty">
                  <IconCheckCircle size={26} className="fmail-empty-icon" />
                  <span>暂无符合条件的待办事项</span>
                </div>
              ) : statusFilter === 'open' ? (
                <>
                  {overdueItems.length > 0 ? (
                    <div className="fmail-todos-group" data-testid="fmail-todos-group-overdue">
                      <div className="fmail-todos-group-head">
                        <span>已逾期</span>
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
                        <span>今日到期与排期</span>
                        <span className="fmail-badge" data-tone="warn">{todayItems.length}</span>
                      </div>
                      <ul className="fmail-wb-list" role="list">
                        {todayItems.map((todo) => renderTodoRow(todo, 'P1'))}
                      </ul>
                    </div>
                  ) : null}
                  {laterItems.length > 0 ? (
                    <div className="fmail-todos-group" data-testid="fmail-todos-group-later">
                      <div className="fmail-todos-group-head">
                        <span>外发跟进与后续</span>
                        <span className="fmail-badge">{laterItems.length}</span>
                      </div>
                      <ul className="fmail-wb-list" role="list">
                        {laterItems.map((todo) => renderTodoRow(todo))}
                      </ul>
                    </div>
                  ) : null}
                </>
              ) : (
                <ul className="fmail-wb-list" role="list">
                  {items.map((todo) => renderTodoRow(todo))}
                </ul>
              )}
            </section>
          </div>

          {evidenceState ? (
            <aside className="fmail-evidence-drawer" aria-label="原邮件依据" data-testid="fmail-todo-evidence-drawer">
              <div className="fmail-wb-card-head">
                <h4 className="fmail-wb-card-title">原邮件依据</h4>
                <button type="button" className="fmail-btn fmail-btn-icon fmail-btn-compact" aria-label="关闭原邮件依据" onClick={closeEvidence}>
                  <IconX size={13} />
                </button>
              </div>
              {evidenceState.loading ? (
                <p className="fmail-wb-item-meta">正在读取原邮件依据…</p>
              ) : evidenceState.error ? (
                <div className="fmail-danger-note" role="alert">{evidenceState.error}</div>
              ) : evidenceState.message ? (
                <>
                  <div className="fmail-wb-item-main">
                    <span className="fmail-wb-item-title">{evidenceState.message.subject || '（无主题）'}</span>
                    <span className="fmail-wb-item-meta">
                      {[
                        evidenceState.message.from?.name || evidenceState.message.from?.email || '未知发件人',
                        formatMessageTime(evidenceState.message.receivedAt),
                      ].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                  <p className="fmail-evidence-excerpt">{extractMailExcerpt(evidenceState.message) || '暂无正文摘要'}</p>
                  <div className="fmail-batch-actions">
                    {onOpenMessage ? (
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        onClick={() => onOpenMessage(evidenceState.message!.folderId || evidenceState.todo.messageFolderId || '', evidenceState.message!.id)}
                      >
                        打开完整邮件
                      </button>
                    ) : null}
                    {onHandoffToChat && evidenceState.message.spamState === 'clean' ? (
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        data-variant="accent"
                        onClick={() => onHandoffToChat(evidenceState.message!)}
                      >
                        <IconSparkles size={12} />
                        <span>交给小原</span>
                      </button>
                    ) : null}
                  </div>
                </>
              ) : null}
            </aside>
          ) : null}
        </div>
      </div>
    </div>
  );
}
