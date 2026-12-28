import * as React from 'react';
import { useModalFocus } from './use-modal-focus.ts';
import type { MailPriority, MailSharedStore } from './types.ts';

type SearchScope = 'all' | 'mail' | 'todo' | 'knowledge';

interface GlobalSearchResult {
  engine: string;
  mail: Array<{
    id: string;
    folderId: string;
    subject: string;
    from: { name: string; email: string };
    priority: string;
    hasAttachment?: boolean;
    direction?: string;
  }>;
  todos: Array<{ id: string; title: string; status: string; dueDate: string | null }>;
  knowledge: Array<{ id: string; title: string; kind: string; status: string }>;
}

interface FlatResultEntry {
  kind: 'mail' | 'todo' | 'knowledge';
  id: string;
  folderId?: string;
}

const MAX_RECENT_SEARCHES = 6;
let recentSearchesMemory: string[] = [];

export function clearRecentGlobalSearches(): void {
  recentSearchesMemory = [];
}

function recordRecentSearch(raw: string): string[] {
  const clean = raw.trim();
  if (!clean) return recentSearchesMemory;
  recentSearchesMemory = [clean, ...recentSearchesMemory.filter((item) => item !== clean)].slice(0, MAX_RECENT_SEARCHES);
  return recentSearchesMemory;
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
  const [scope, setScope] = React.useState<SearchScope>('all');
  const [unreadOnly, setUnreadOnly] = React.useState(false);
  const [hasAttachment, setHasAttachment] = React.useState(false);
  const [priority, setPriority] = React.useState<MailPriority | ''>('');
  const [direction, setDirection] = React.useState<'inbound' | 'outbound' | ''>('');
  const [showAdvanced, setShowAdvanced] = React.useState(false);
  const [sender, setSender] = React.useState('');
  const [since, setSince] = React.useState('');
  const [until, setUntil] = React.useState('');
  const [result, setResult] = React.useState<GlobalSearchResult | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [recentList, setRecentList] = React.useState<string[]>(recentSearchesMemory);

  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  useModalFocus(open, dialogRef, inputRef, onClose);

  React.useEffect(() => {
    if (open) setRecentList(recentSearchesMemory);
  }, [open]);

  const hasFilters = unreadOnly || hasAttachment || priority !== '' || direction !== '' || sender.trim() !== '' || since !== '' || until !== '';

  React.useEffect(() => {
    if (!open) return undefined;
    const trimmed = query.trim();
    if (!trimmed && !hasFilters) {
      setResult(null);
      setActiveIndex(0);
      return undefined;
    }
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ scope, limit: '12' });
        if (trimmed) params.set('q', trimmed);
        if (unreadOnly) params.set('unreadOnly', '1');
        if (hasAttachment) params.set('hasAttachment', '1');
        if (priority) params.set('priority', priority);
        if (direction) params.set('direction', direction);
        if (sender.trim()) params.set('sender', sender.trim());
        if (since) params.set('since', since);
        if (until) params.set('until', until);
        const res = await store.apiFetch<GlobalSearchResult>(`/search?${params.toString()}`);
        if (res.ok) {
          setResult(res.data);
          setActiveIndex(0);
          if (trimmed) setRecentList(recordRecentSearch(trimmed));
        }
      } finally {
        setLoading(false);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [direction, hasAttachment, hasFilters, open, priority, query, scope, sender, since, store, unreadOnly, until]);

  const flatEntries = React.useMemo<FlatResultEntry[]>(() => {
    if (!result) return [];
    const list: FlatResultEntry[] = [];
    for (const m of result.mail) list.push({ kind: 'mail', id: m.id, folderId: m.folderId });
    for (const t of result.todos) list.push({ kind: 'todo', id: t.id });
    for (const k of result.knowledge) list.push({ kind: 'knowledge', id: k.id });
    return list;
  }, [result]);

  const openEntry = (entry: FlatResultEntry | undefined) => {
    if (!entry) return;
    if (entry.kind === 'mail') onOpenMessage(entry.folderId ?? '', entry.id);
    else if (entry.kind === 'todo') onOpenTodos();
    else onOpenKnowledge();
    onClose();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if ((event.nativeEvent as KeyboardEvent | undefined)?.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' && flatEntries.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % flatEntries.length);
    } else if (event.key === 'ArrowUp' && flatEntries.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + flatEntries.length) % flatEntries.length);
    } else if (event.key === 'Enter' && flatEntries[activeIndex]) {
      const target = event.target as HTMLElement | null;
      if (target?.tagName?.toLowerCase() === 'button') return;
      event.preventDefault();
      openEntry(flatEntries[activeIndex]);
    }
  };

  if (!open) return null;

  let mailOffset = 0;
  const todoOffset = result ? result.mail.length : 0;
  const knowledgeOffset = result ? result.mail.length + result.todos.length : 0;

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
      <div
        className="fmail-modal fmail-search-modal"
        ref={dialogRef}
        tabIndex={-1}
        data-testid="fmail-global-search-modal"
        onKeyDown={handleKeyDown}
      >
        <div className="fmail-wb-card-head">
          <h3 className="fmail-wb-card-title">全局检索（邮件 · 待办 · 知识）</h3>
          <button type="button" className="fmail-btn fmail-btn-compact" onClick={onClose}>关闭</button>
        </div>

        <input
          ref={inputRef}
          type="search"
          className="fmail-wb-input"
          placeholder="输入关键词或语法（from: has:attachment is:unread p:p0 dir:in|out after: before:）…"
          aria-label="全局检索关键词"
          value={query}
          maxLength={100}
          onChange={(e) => setQuery(e.target.value)}
        />

        <div className="fmail-search-controls">
          <div className="fmail-workspace-tabs" role="tablist" aria-label="检索范围">
            {([
              ['all', '全部'],
              ['mail', '邮件'],
              ['todo', '待办'],
              ['knowledge', '知识'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={scope === key}
                className="fmail-workspace-tab"
                data-active={scope === key ? 'true' : 'false'}
                onClick={() => setScope(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="fmail-list-filter-pills" role="group" aria-label="快捷检索筛选">
            <button type="button" className="fmail-prio-chip" data-active={unreadOnly ? 'true' : 'false'} onClick={() => setUnreadOnly((v) => !v)}>未读</button>
            <button type="button" className="fmail-prio-chip" data-active={hasAttachment ? 'true' : 'false'} onClick={() => setHasAttachment((v) => !v)}>有附件</button>
            <button type="button" className="fmail-prio-chip" data-active={priority === 'P0' ? 'true' : 'false'} onClick={() => setPriority((v) => (v === 'P0' ? '' : 'P0'))}>P0</button>
            <button type="button" className="fmail-prio-chip" data-active={priority === 'P1' ? 'true' : 'false'} onClick={() => setPriority((v) => (v === 'P1' ? '' : 'P1'))}>P1</button>
            <button type="button" className="fmail-prio-chip" data-active={direction === 'inbound' ? 'true' : 'false'} onClick={() => setDirection((v) => (v === 'inbound' ? '' : 'inbound'))}>来信</button>
            <button type="button" className="fmail-prio-chip" data-active={direction === 'outbound' ? 'true' : 'false'} onClick={() => setDirection((v) => (v === 'outbound' ? '' : 'outbound'))}>已发送</button>
            <button type="button" className="fmail-inline-link" aria-expanded={showAdvanced} onClick={() => setShowAdvanced((v) => !v)}>
              {showAdvanced ? '收起高级' : '高级筛选'}
            </button>
          </div>
        </div>

        {showAdvanced ? (
          <div className="fmail-wb-form" data-testid="fmail-search-advanced">
            <input
              type="text"
              className="fmail-wb-input"
              placeholder="发件人关键词或邮箱"
              aria-label="发件人筛选"
              value={sender}
              onChange={(e) => setSender(e.target.value)}
            />
            <input
              type="date"
              className="fmail-wb-input"
              aria-label="开始日期"
              value={since}
              onChange={(e) => setSince(e.target.value)}
            />
            <input
              type="date"
              className="fmail-wb-input"
              aria-label="结束日期"
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          </div>
        ) : null}

        {!query.trim() && !hasFilters && recentList.length > 0 ? (
          <div className="fmail-list-filter-pills" aria-label="最近检索">
            <span className="fmail-wb-item-meta">最近：</span>
            {recentList.map((term) => (
              <button key={term} type="button" className="fmail-prio-chip" onClick={() => setQuery(term)}>
                {term}
              </button>
            ))}
          </div>
        ) : null}

        {loading ? <p className="fmail-wb-item-meta">检索中…</p> : null}
        {result ? (
          <div className="fmail-wb-scroll">
            <div className="fmail-wb-item-meta">
              检索引擎：{result.engine === 'fts5_trigram' ? 'FTS5 三元索引' : '受控 LIKE 回退'} · ↑↓ 选择 · Enter 打开
            </div>
            {result.mail.length > 0 ? (
              <ul className="fmail-wb-list" role="list">
                {result.mail.map((m, idx) => {
                  const isActive = activeIndex === mailOffset + idx;
                  return (
                    <li key={m.id} className="fmail-wb-item" data-active={isActive ? 'true' : 'false'}>
                      <div className="fmail-wb-item-main">
                        <span className="fmail-wb-item-title">
                          <span className="fmail-prio-badge" data-prio={m.priority}>{m.priority}</span>{' '}
                          {m.direction === 'outbound' ? <span className="fmail-badge">已发送</span> : null}{' '}
                          {m.subject || '（无主题）'}
                        </span>
                        <span className="fmail-wb-item-meta">
                          {m.from.name || m.from.email}
                          {m.hasAttachment ? ' · 含附件' : ''}
                        </span>
                      </div>
                      <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => { onOpenMessage(m.folderId, m.id); onClose(); }}>打开</button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {result.todos.length > 0 ? (
              <div className="fmail-wb-card">
                <div className="fmail-wb-card-head">
                  <strong className="fmail-wb-item-meta">匹配待办（{result.todos.length}）</strong>
                  <button type="button" className="fmail-inline-link" onClick={() => { onOpenTodos(); onClose(); }}>查看全部</button>
                </div>
                {result.todos.map((t, idx) => (
                  <div key={t.id} className="fmail-wb-item-meta" data-active={activeIndex === todoOffset + idx ? 'true' : 'false'}>
                    • {t.title}
                  </div>
                ))}
              </div>
            ) : null}
            {result.knowledge.length > 0 ? (
              <div className="fmail-wb-card">
                <div className="fmail-wb-card-head">
                  <strong className="fmail-wb-item-meta">匹配知识（{result.knowledge.length}）</strong>
                  <button type="button" className="fmail-inline-link" onClick={() => { onOpenKnowledge(); onClose(); }}>查看全部</button>
                </div>
                {result.knowledge.map((k, idx) => (
                  <div key={k.id} className="fmail-wb-item-meta" data-active={activeIndex === knowledgeOffset + idx ? 'true' : 'false'}>
                    • {k.title}
                  </div>
                ))}
              </div>
            ) : null}
            {result.mail.length === 0 && result.todos.length === 0 && result.knowledge.length === 0 ? (
              <p className="fmail-wb-item-meta">未找到匹配内容。</p>
            ) : null}
          </div>
        ) : (
          <p className="fmail-wb-item-meta">
            支持语法：from:发件人 has:attachment is:unread p:p0 dir:in|out after:YYYY-MM-DD before:YYYY-MM-DD（仅搜索已判定正常邮件、待办与知识卡片）。
          </p>
        )}
      </div>
    </div>
  );
}
