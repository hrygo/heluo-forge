import * as React from 'react';
import { useModalFocus } from './use-modal-focus.ts';
import type { MailSharedStore } from './types.ts';

interface GlobalSearchResult {
  engine: string;
  mail: Array<{ id: string; folderId: string; subject: string; from: { name: string; email: string }; priority: string }>;
  todos: Array<{ id: string; title: string; status: string; dueDate: string | null }>;
  knowledge: Array<{ id: string; title: string; kind: string; status: string }>;
}

export interface GlobalSearchModalProps {
  open: boolean;
  store: MailSharedStore;
  onClose: () => void;
  onOpenMessage: (folderId: string, messageId: string) => void;
  onOpenTodos: () => void;
  onOpenKnowledge: () => void;
}

export function GlobalSearchModal({
  open,
  store,
  onClose,
  onOpenMessage,
  onOpenTodos,
  onOpenKnowledge,
}: GlobalSearchModalProps) {
  const [query, setQuery] = React.useState('');
  const [result, setResult] = React.useState<GlobalSearchResult | null>(null);
  const [loading, setLoading] = React.useState(false);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  useModalFocus(open, dialogRef, inputRef, onClose);

  React.useEffect(() => {
    if (!open) return undefined;
    const trimmed = query.trim();
    if (!trimmed) {
      setResult(null);
      return undefined;
    }
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await store.apiFetch<GlobalSearchResult>(`/search?q=${encodeURIComponent(trimmed)}&scope=all&limit=12`);
        if (res.ok) setResult(res.data);
      } finally {
        setLoading(false);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [open, query, store]);

  if (!open) return null;

  return (
    <div
      className="fmail-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="全局检索"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="fmail-modal fmail-search-modal" ref={dialogRef} tabIndex={-1} data-testid="fmail-global-search-modal">
        <div className="fmail-wb-card-head">
          <h3 className="fmail-wb-card-title">全局检索（邮件 · 待办 · 知识）</h3>
          <button type="button" className="fmail-btn fmail-btn-compact" onClick={onClose}>关闭</button>
        </div>
        <input
          ref={inputRef}
          type="search"
          className="fmail-wb-input"
          placeholder="输入关键词（3 字以上启用 FTS5 三元索引）…"
          aria-label="全局检索关键词"
          value={query}
          maxLength={100}
          onChange={(e) => setQuery(e.target.value)}
        />
        {loading ? <p className="fmail-wb-item-meta">检索中…</p> : null}
        {result ? (
          <div className="fmail-wb-scroll">
            <div className="fmail-wb-item-meta">
              检索引擎：{result.engine === 'fts5_trigram' ? 'FTS5 三元索引' : '受控 LIKE 回退'}
            </div>
            {result.mail.length > 0 ? (
              <ul className="fmail-wb-list" role="list">
                {result.mail.map((m) => (
                  <li key={m.id} className="fmail-wb-item">
                    <div className="fmail-wb-item-main">
                      <span className="fmail-wb-item-title">
                        <span className="fmail-prio-badge" data-prio={m.priority}>{m.priority}</span> {m.subject || '（无主题）'}
                      </span>
                      <span className="fmail-wb-item-meta">{m.from.name || m.from.email}</span>
                    </div>
                    <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => { onOpenMessage(m.folderId, m.id); onClose(); }}>打开</button>
                  </li>
                ))}
              </ul>
            ) : null}
            {result.todos.length > 0 ? (
              <div className="fmail-wb-card">
                <div className="fmail-wb-card-head">
                  <strong className="fmail-wb-item-meta">匹配待办（{result.todos.length}）</strong>
                  <button type="button" className="fmail-inline-link" onClick={() => { onOpenTodos(); onClose(); }}>查看全部</button>
                </div>
                {result.todos.map((t) => <div key={t.id} className="fmail-wb-item-meta">• {t.title}</div>)}
              </div>
            ) : null}
            {result.knowledge.length > 0 ? (
              <div className="fmail-wb-card">
                <div className="fmail-wb-card-head">
                  <strong className="fmail-wb-item-meta">匹配知识（{result.knowledge.length}）</strong>
                  <button type="button" className="fmail-inline-link" onClick={() => { onOpenKnowledge(); onClose(); }}>查看全部</button>
                </div>
                {result.knowledge.map((k) => <div key={k.id} className="fmail-wb-item-meta">• {k.title}</div>)}
              </div>
            ) : null}
            {result.mail.length === 0 && result.todos.length === 0 && result.knowledge.length === 0 ? (
              <p className="fmail-wb-item-meta">未找到匹配内容。</p>
            ) : null}
          </div>
        ) : (
          <p className="fmail-wb-item-meta">搜索范围仅包含已判定正常的邮件、待办与知识卡片。</p>
        )}
      </div>
    </div>
  );
}
