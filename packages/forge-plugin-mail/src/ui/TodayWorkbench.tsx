import * as React from 'react';
import type { MailSharedStore } from './types.ts';

interface TodaySnapshot {
  generatedAt: string;
  counts: {
    unreadClean: number;
    snoozedCount: number;
    openTodoCount: number;
    pendingSends: number;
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
  }>;
  dueTodos: Array<{
    id: string;
    title: string;
    priority: string;
    dueDate: string | null;
    messageId: string | null;
  }>;
  latestRecalcReceipt: { evaluatedCount: number; changedCount: number; appliedAt: string } | null;
  briefingSummary: { headline: string; emptyWindow: boolean };
}

export interface TodayWorkbenchProps {
  store: MailSharedStore;
  onOpenMessage: (folderId: string, messageId: string) => void;
  onOpenBriefing: () => void;
  onOpenTodos: () => void;
}

export function TodayWorkbench({ store, onOpenMessage, onOpenBriefing, onOpenTodos }: TodayWorkbenchProps) {
  const [data, setData] = React.useState<TodaySnapshot | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');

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
  }, [loadToday]);

  return (
    <div className="fmail-wb-scroll" data-testid="fmail-today-workbench">
      <div className="fmail-wb-card-head">
        <div>
          <h3 className="fmail-wb-card-title">今日聚焦</h3>
          <p className="fmail-wb-item-meta">{data?.briefingSummary.headline ?? '汇总重点来信、待办与待处理发送任务'}</p>
        </div>
        <div className="fmail-batch-actions">
          <button type="button" className="fmail-btn fmail-btn-compact" onClick={onOpenBriefing}>查看晨报摘要</button>
          <button type="button" className="fmail-btn fmail-btn-compact" disabled={loading} onClick={() => void loadToday()}>
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>
      </div>

      {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

      <div className="fmail-wb-grid">
        <div className="fmail-wb-stat">
          <span className="fmail-wb-stat-label">未读正常邮件</span>
          <span className="fmail-wb-stat-value">{data?.counts.unreadClean ?? 0}</span>
        </div>
        <div className="fmail-wb-stat">
          <span className="fmail-wb-stat-label">已延后</span>
          <span className="fmail-wb-stat-value">{data?.counts.snoozedCount ?? 0}</span>
        </div>
        <div className="fmail-wb-stat">
          <span className="fmail-wb-stat-label">活跃待办</span>
          <span className="fmail-wb-stat-value">{data?.counts.openTodoCount ?? 0}</span>
        </div>
        <div className="fmail-wb-stat">
          <span className="fmail-wb-stat-label">待处理发送</span>
          <span className="fmail-wb-stat-value">{data?.counts.pendingSends ?? 0}</span>
        </div>
      </div>

      <section className="fmail-wb-card" aria-label="重点来信">
        <div className="fmail-wb-card-head">
          <h4 className="fmail-wb-card-title">P0 / P1 重点待处理</h4>
        </div>
        {(data?.focusMessages ?? []).length === 0 ? (
          <p className="fmail-wb-item-meta">当前没有待处理的 P0 / P1 重点邮件。</p>
        ) : (
          <ul className="fmail-wb-list" role="list">
            {(data?.focusMessages ?? []).map((msg) => (
              <li key={msg.id} className="fmail-wb-item">
                <div className="fmail-wb-item-main">
                  <span className="fmail-wb-item-title">
                    <span className="fmail-prio-badge" data-prio={msg.priority}>{msg.priority}</span>{' '}
                    {msg.subject || '（无主题）'}
                  </span>
                  <span className="fmail-wb-item-meta">{msg.from.name || msg.from.email || '未知发件人'}</span>
                </div>
                <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(msg.folderId, msg.id)}>
                  阅读
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="fmail-wb-card" aria-label="活跃待办">
        <div className="fmail-wb-card-head">
          <h4 className="fmail-wb-card-title">待办事项</h4>
          <button type="button" className="fmail-inline-link" onClick={onOpenTodos}>全部待办</button>
        </div>
        {(data?.dueTodos ?? []).length === 0 ? (
          <p className="fmail-wb-item-meta">暂无未完成待办。</p>
        ) : (
          <ul className="fmail-wb-list" role="list">
            {(data?.dueTodos ?? []).map((todo) => (
              <li key={todo.id} className="fmail-wb-item">
                <div className="fmail-wb-item-main">
                  <span className="fmail-wb-item-title">{todo.title}</span>
                  <span className="fmail-wb-item-meta">{todo.dueDate ? `截止：${todo.dueDate}` : '未设截止日'}</span>
                </div>
                <span className="fmail-badge">{todo.priority}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
