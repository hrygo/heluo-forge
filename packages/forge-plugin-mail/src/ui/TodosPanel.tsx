import * as React from 'react';
import { IconCheckCircle, IconPlus } from './icons.tsx';
import type { MailSharedStore } from './types.ts';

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
}

export function TodosPanel({ store, onOpenMessage }: TodosPanelProps) {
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

  const loadTodos = React.useCallback(async () => {
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<{ items: TodoItem[] }>(`/todos?status=${encodeURIComponent(statusFilter)}`);
      if (res.ok) setItems(res.data.items);
      else setErrorText('加载待办列表失败');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, store]);

  React.useEffect(() => {
    void loadTodos();
  }, [loadTodos]);

  const submitCreate = async () => {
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
        store.announce('已创建待办');
      } else {
        setErrorText('创建待办失败，请检查日期格式（YYYY-MM-DD）');
      }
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
    setBusy(true);
    try {
      const res = await store.apiFetch<TodoItem>(`/todos/${encodeURIComponent(todo.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: todo.version,
          status: todo.status === 'done' ? 'open' : 'done',
        }),
      });
      if (res.ok) await loadTodos();
      else setErrorText('更新待办失败，请刷新重试');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleWaiting = async (todo: TodoItem) => {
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
      if (res.ok) await loadTodos();
      else setErrorText('更新待办状态失败');
    } finally {
      setBusy(false);
    }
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
    if (!editingTodo) return;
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
        store.announce('已保存待办修改');
      } else {
        setErrorText(res.code === 'STALE_REVISION' ? '待办已在别处更新，请刷新重试' : '保存待办修改失败');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (todo: TodoItem) => {
    setBusy(true);
    try {
      const res = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, { method: 'DELETE' });
      if (res.ok) {
        setPendingDeleteId(null);
        await loadTodos();
        store.announce('已删除待办');
      } else {
        setErrorText('删除待办失败，请稍后重试');
      }
    } finally {
      setBusy(false);
    }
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
          ) : (
            <ul className="fmail-wb-list" role="list">
              {items.map((todo) => (
                <li key={todo.id} className="fmail-wb-item">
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
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
