import * as React from 'react';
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
  version: number;
}

export interface TodosPanelProps {
  store: MailSharedStore;
  onOpenMessage?: (folderId: string, messageId: string) => void;
}

export function TodosPanel({ store, onOpenMessage }: TodosPanelProps) {
  const [items, setItems] = React.useState<TodoItem[]>([]);
  const [statusFilter, setStatusFilter] = React.useState<'open' | 'done' | 'all'>('open');
  const [title, setTitle] = React.useState('');
  const [priority, setPriority] = React.useState<'high' | 'normal' | 'low'>('normal');
  const [dueDate, setDueDate] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');

  const loadTodos = React.useCallback(async () => {
    setErrorText('');
    const res = await store.apiFetch<{ items: TodoItem[] }>(`/todos?status=${encodeURIComponent(statusFilter)}`);
    if (res.ok) setItems(res.data.items);
    else setErrorText('加载待办列表失败');
  }, [statusFilter, store]);

  React.useEffect(() => {
    void loadTodos();
  }, [loadTodos]);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim()) {
      setErrorText('请输入待办标题');
      return;
    }
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<TodoItem>('/todos', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          priority,
          ...(dueDate.trim() ? { dueDate: dueDate.trim() } : {}),
        }),
      });
      if (res.ok) {
        setTitle('');
        setDueDate('');
        await loadTodos();
        store.announce('已创建待办');
      } else {
        setErrorText('创建待办失败，请检查日期格式（YYYY-MM-DD）');
      }
    } finally {
      setBusy(false);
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

  const handleDelete = async (todo: TodoItem) => {
    setBusy(true);
    try {
      const res = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, { method: 'DELETE' });
      if (res.ok) await loadTodos();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fmail-wb-scroll" data-testid="fmail-todos-panel">
      <section className="fmail-wb-card">
        <div className="fmail-wb-card-head">
          <h3 className="fmail-wb-card-title">邮件待办</h3>
          <div className="fmail-batch-actions">
            {(['open', 'done', 'all'] as const).map((st) => (
              <button
                key={st}
                type="button"
                className="fmail-prio-chip"
                data-active={statusFilter === st ? 'true' : 'false'}
                onClick={() => setStatusFilter(st)}
              >
                {st === 'open' ? '待办' : st === 'done' ? '已完成' : '全部'}
              </button>
            ))}
          </div>
        </div>

        <form className="fmail-wb-form" onSubmit={(e) => void handleCreate(e)}>
          <input
            className="fmail-wb-input"
            placeholder="新增待办事项…"
            aria-label="新增待办事项"
            value={title}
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
          <button type="submit" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busy}>
            添加
          </button>
        </form>

        {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

        {items.length === 0 ? (
          <p className="fmail-wb-item-meta">暂无符合条件的待办事项。</p>
        ) : (
          <ul className="fmail-wb-list" role="list">
            {items.map((todo) => (
              <li key={todo.id} className="fmail-wb-item">
                <div className="fmail-wb-item-main">
                  <span className="fmail-wb-item-title">{todo.title}</span>
                  <span className="fmail-wb-item-meta">
                    {[
                      todo.priority === 'high' ? '高优' : todo.priority === 'low' ? '低优' : '普通',
                      todo.dueDate ? `截止 ${todo.dueDate}` : '',
                      todo.messageSubject ? `关联：${todo.messageSubject}` : '',
                    ].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <div className="fmail-batch-actions">
                  {todo.messageId && todo.messageFolderId && onOpenMessage ? (
                    <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(todo.messageFolderId!, todo.messageId!)}>
                      原邮件
                    </button>
                  ) : null}
                  <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleToggle(todo)}>
                    {todo.status === 'done' ? '恢复' : '完成'}
                  </button>
                  <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleDelete(todo)}>
                    删除
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
