import * as React from 'react';
import { formatByteSize } from './format-utils.ts';
import { IconPaperclip, IconReply, IconSearch, IconSparkles } from './icons.tsx';
import { formatPriorityLabel } from './priority-labels.ts';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useModalFocus } from './use-modal-focus.ts';
import { useSegmentedIndicator } from './use-segmented-indicator.tsx';
import type { MailDetail, MailPriority, MailSharedStore, MailTriageState } from './types.ts';

type SearchScope = 'all' | 'mail' | 'todo' | 'knowledge';
type SearchSort = 'recent' | 'relevance';

interface SearchAttachmentSummary {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
}

interface GlobalSearchAppliedFilters {
  priority?: string | null;
  priorities?: string[];
  direction?: string | null;
  unreadOnly?: boolean;
  hasAttachment?: boolean;
  triageState?: string | null;
  sender?: string | null;
  since?: string | null;
  until?: string | null;
}

interface GlobalSearchResult {
  engine: string;
  appliedFilters?: GlobalSearchAppliedFilters;
  domainCounts?: { mail: number; todos: number; knowledge: number };
  mail: Array<{
    id: string;
    folderId: string;
    subject: string;
    from: { name: string; email: string };
    toSummary?: string;
    snippet?: string;
    excerpt?: string;
    receivedAt?: string;
    priority: string;
    hasAttachment?: boolean;
    attachmentCount?: number;
    attachments?: SearchAttachmentSummary[];
    direction?: string;
  }>;
  todos: Array<{ id: string; title: string; status: string; priority?: string; dueDate: string | null }>;
  knowledge: Array<{ id: string; title: string; kind: string; status: string; summary?: string; tags?: string[] }>;
}

function formatSearchTime(iso: string | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
  const hhmm = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return hhmm;
  const sameYear = d.getFullYear() === now.getFullYear();
  if (sameYear) {
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${hhmm}`;
  }
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

const SEARCH_OP_TOKEN_RE = /(?:^|(?<=\s))(from|has|is|p|priority|dir|after|before|发件人|重要度|方向|日期后|日期前)[:：][^\s]+/giu;
const SEARCH_STANDALONE_OP_RE = /(?:^|(?<=\s))(含附件|未读)(?=\s|$)/gu;

function stripSearchOperators(raw: string): string {
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(SEARCH_STANDALONE_OP_RE, ' ')
    .replace(SEARCH_OP_TOKEN_RE, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function highlightSearchText(text: string, query: string): React.ReactNode {
  const needle = stripSearchOperators(query);
  if (!needle || !text) return text;
  const lower = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const idx = lower.indexOf(lowerNeedle, cursor);
    if (idx < 0) {
      parts.push(text.slice(cursor));
      break;
    }
    if (idx > cursor) parts.push(text.slice(cursor, idx));
    parts.push(<mark key={idx} className="fmail-match-mark">{text.slice(idx, idx + needle.length)}</mark>);
    cursor = idx + needle.length;
  }
  return parts;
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
  readOnly?: boolean;
  initialQuery?: string;
  onClose: () => void;
  onOpenMessage: (folderId: string, messageId: string) => void;
  onOpenTodos: (todoId?: string) => void;
  onOpenKnowledge: (cardId?: string) => void;
  onHandoffToChat?: (message: MailDetail, forceNewSession?: boolean) => void;
  onReply?: (messageId: string) => void;
}

export function GlobalSearchModal({
  open,
  store,
  readOnly = false,
  initialQuery = '',
  onClose,
  onOpenMessage,
  onOpenTodos,
  onOpenKnowledge,
  onHandoffToChat,
  onReply,
}: GlobalSearchModalProps) {
  const [query, setQuery] = React.useState('');
  const [scope, setScope] = React.useState<SearchScope>('all');
  const scopeTabIndicator = useSegmentedIndicator<HTMLDivElement>(scope);
  const [sort, setSort] = React.useState<SearchSort>('recent');
  const [unreadOnly, setUnreadOnly] = React.useState(false);
  const [hasAttachment, setHasAttachment] = React.useState(false);
  const [priorities, setPriorities] = React.useState<MailPriority[]>([]);
  const [direction, setDirection] = React.useState<'inbound' | 'outbound' | ''>('');
  const [triageState, setTriageState] = React.useState<MailTriageState | ''>('');
  const [showAdvanced, setShowAdvanced] = React.useState(false);
  const [sender, setSender] = React.useState('');
  const [since, setSince] = React.useState('');
  const [until, setUntil] = React.useState('');
  const [result, setResult] = React.useState<GlobalSearchResult | null>(null);
  const [errorText, setErrorText] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [debouncing, setDebouncing] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [handoffBusy, setHandoffBusy] = React.useState(false);
  const [handoffError, setHandoffError] = React.useState('');
  const [recentList, setRecentList] = React.useState<string[]>(recentSearchesMemory);
  const [previewDetail, setPreviewDetail] = React.useState<{
    messageId: string;
    ccSummary: string;
    paragraphs: string[];
  } | null>(null);
  const previewSeqRef = React.useRef(0);

  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const activeOptionRef = React.useRef<HTMLElement | null>(null);
  const handoffSeqRef = React.useRef(0);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });

  useModalFocus(open, dialogRef, inputRef, onClose);

  React.useEffect(() => {
    if (!open) {
      handoffSeqRef.current += 1;
      setHandoffBusy(false);
      setHandoffError('');
      setLoading(false);
      setDebouncing(false);
      return;
    }
    setRecentList(recentSearchesMemory);
    if (initialQuery.trim()) setQuery(initialQuery.trim());
  }, [initialQuery, open]);

  React.useEffect(() => {
    setHandoffError('');
  }, [activeIndex]);

  const effectiveScope: SearchScope = readOnly ? 'mail' : scope;
  const showMailFilters = effectiveScope === 'all' || effectiveScope === 'mail';
  const togglePriority = (level: MailPriority) => {
    setPriorities((prev) => (prev.includes(level) ? prev.filter((item) => item !== level) : [...prev, level]));
  };

  const activeTokens = React.useMemo<Array<{ key: string; label: string; remove: () => void }>>(() => {
    if (!showMailFilters) return [];
    const tokens: Array<{ key: string; label: string; remove: () => void }> = [];
    if (unreadOnly) tokens.push({ key: 'unread', label: '未读', remove: () => setUnreadOnly(false) });
    if (hasAttachment) tokens.push({ key: 'att', label: '含附件', remove: () => setHasAttachment(false) });
    if (priorities.length > 0) {
      tokens.push({
        key: 'prio',
        label: `重要度：${priorities.map((p) => formatPriorityLabel(p)).join(' / ')}`,
        remove: () => setPriorities([]),
      });
    }
    if (direction) tokens.push({ key: 'dir', label: direction === 'inbound' ? '方向：来信' : '方向：已发送', remove: () => setDirection('') });
    if (triageState) {
      const stateLabel = triageState === 'open' ? '待处理' : triageState === 'done' ? '已完成' : triageState === 'snoozed' ? '已延后' : '已归档';
      tokens.push({ key: 'triage', label: `状态：${stateLabel}`, remove: () => setTriageState('') });
    }
    if (sender.trim()) tokens.push({ key: 'sender', label: `发件人：${sender.trim()}`, remove: () => setSender('') });
    if (since) tokens.push({ key: 'since', label: `起始：${since}`, remove: () => setSince('') });
    if (until) tokens.push({ key: 'until', label: `截止：${until}`, remove: () => setUntil('') });
    return tokens;
  }, [direction, hasAttachment, priorities, sender, showMailFilters, since, triageState, unreadOnly, until]);
  const hasFilters = activeTokens.length > 0;

  React.useEffect(() => {
    if (!open) {
      setLoading(false);
      setDebouncing(false);
      return undefined;
    }
    const trimmed = query.trim();
    if (!trimmed && !hasFilters) {
      setResult(null);
      setErrorText('');
      setActiveIndex(0);
      setLoading(false);
      setDebouncing(false);
      return undefined;
    }
    if (since && until && since > until) {
      setResult(null);
      setErrorText('开始日期不能晚于结束日期');
      setActiveIndex(0);
      setLoading(false);
      setDebouncing(false);
      return undefined;
    }
    let cancelled = false;
    setDebouncing(true);
    const timer = window.setTimeout(async () => {
      setDebouncing(false);
      setLoading(true);
      setErrorText('');
      try {
        const params = new URLSearchParams({ scope: effectiveScope, limit: '12', sort });
        if (trimmed) params.set('q', trimmed);
        if (showMailFilters) {
          if (unreadOnly) params.set('unreadOnly', '1');
          if (hasAttachment) params.set('hasAttachment', '1');
          if (priorities.length === 1) params.set('priority', priorities[0]);
          if (priorities.length > 0) params.set('priorities', priorities.join(','));
          if (direction) params.set('direction', direction);
          if (triageState) params.set('triageState', triageState);
          if (sender.trim()) params.set('sender', sender.trim());
          if (since) params.set('since', since);
          if (until) params.set('until', until);
        }
        const res = await store.apiFetch<GlobalSearchResult>(`/search?${params.toString()}`);
        if (cancelled) return;
        if (res.ok) {
          setResult(res.data);
          setActiveIndex(0);
        } else {
          setResult(null);
          setErrorText('全局检索失败，请稍后重试');
        }
      } catch {
        if (!cancelled) {
          setResult(null);
          setErrorText('全局检索失败，请稍后重试');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      setDebouncing(false);
      window.clearTimeout(timer);
    };
  }, [direction, effectiveScope, hasAttachment, hasFilters, open, priorities, query, sender, showMailFilters, since, sort, store, triageState, unreadOnly, until]);

  React.useEffect(() => {
    if (open) activeOptionRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open]);

  const flatEntries = React.useMemo<FlatResultEntry[]>(() => {
    if (!result) return [];
    const list: FlatResultEntry[] = [];
    for (const m of result.mail) list.push({ kind: 'mail', id: m.id, folderId: m.folderId });
    if (!readOnly) {
      for (const t of result.todos) list.push({ kind: 'todo', id: t.id });
      for (const k of result.knowledge) list.push({ kind: 'knowledge', id: k.id });
    }
    return list;
  }, [readOnly, result]);

  const safeActiveIndex = flatEntries.length > 0 ? Math.min(activeIndex, flatEntries.length - 1) : 0;

  const openEntry = (entry: FlatResultEntry | undefined) => {
    if (!entry) return;
    if (query.trim()) setRecentList(recordRecentSearch(query));
    if (entry.kind === 'mail') onOpenMessage(entry.folderId ?? '', entry.id);
    else if (!readOnly && entry.kind === 'todo') onOpenTodos(entry.id);
    else if (!readOnly && entry.kind === 'knowledge') onOpenKnowledge(entry.id);
    onClose();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if ((event.nativeEvent as KeyboardEvent | undefined)?.isComposing || event.keyCode === 229) return;
    const target = event.target as (HTMLElement & { type?: string; closest?: (sel: string) => Element | null }) | null;
    const tag = target?.tagName?.toLowerCase() ?? '';
    const inAdvancedFilter = Boolean(target?.closest?.('[data-testid="fmail-search-advanced"]'));
    const inDateOrFilterInput = inAdvancedFilter || target?.type === 'date';
    if (event.key === 'ArrowDown' && flatEntries.length > 0) {
      if (inDateOrFilterInput) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % flatEntries.length);
    } else if (event.key === 'ArrowUp' && flatEntries.length > 0) {
      if (inDateOrFilterInput) return;
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + flatEntries.length) % flatEntries.length);
    } else if (event.key === 'Enter' && flatEntries[safeActiveIndex]) {
      if (tag === 'button' || inDateOrFilterInput || loading || debouncing) return;
      event.preventDefault();
      openEntry(flatEntries[safeActiveIndex]);
    }
  };

  const handleHandoffSelected = async (messageId: string, forceNewSession = false) => {
    if (!onHandoffToChat || readOnly || handoffBusy) return;
    const seq = ++handoffSeqRef.current;
    setHandoffBusy(true);
    setHandoffError('');
    try {
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(messageId)}`);
      if (seq !== handoffSeqRef.current) return;
      if (res.ok && res.data) {
        if (res.data.spamState !== 'clean') {
          setHandoffError('垃圾或未完成安全检查的邮件不可发送给小原');
          return;
        }
        onHandoffToChat(res.data, forceNewSession);
        onClose();
      } else {
        setHandoffError('加载原邮件详情失败，请稍后重试');
      }
    } catch {
      if (seq === handoffSeqRef.current) setHandoffError('加载原邮件详情失败，请稍后重试');
    } finally {
      if (seq === handoffSeqRef.current) setHandoffBusy(false);
    }
  };

  const mailOffset = 0;
  const todoOffset = result ? result.mail.length : 0;
  const knowledgeOffset = result ? result.mail.length + result.todos.length : 0;
  const activeEntry = flatEntries[safeActiveIndex] ?? null;
  const activeMail = result && activeEntry?.kind === 'mail'
    ? result.mail[safeActiveIndex - mailOffset] ?? null
    : null;
  const activeTodo = result && activeEntry?.kind === 'todo'
    ? result.todos[safeActiveIndex - todoOffset] ?? null
    : null;
  const activeKnowledge = result && activeEntry?.kind === 'knowledge'
    ? result.knowledge[safeActiveIndex - knowledgeOffset] ?? null
    : null;
  const activeMailId = activeMail?.id ?? null;

  React.useEffect(() => {
    setHandoffError('');
    if (!open || !activeMailId) {
      previewSeqRef.current += 1;
      setPreviewDetail(null);
      return undefined;
    }
    const seq = ++previewSeqRef.current;
    setPreviewDetail(null);
    void store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(activeMailId)}`)
      .then((res) => {
        if (seq !== previewSeqRef.current || !res.ok || !res.data || res.data.spamState !== 'clean') return;
        const ccList = Array.isArray(res.data.cc) ? res.data.cc : [];
        const ccLabels = ccList.map((entry) => {
          if (typeof entry === 'string') return entry.trim();
          if (entry && typeof entry === 'object') {
            const rec = entry as { name?: string; email?: string };
            return String(rec.name || rec.email || '').trim();
          }
          return '';
        }).filter(Boolean);
        const ccSummary = ccLabels.length > 3 ? `${ccLabels.slice(0, 3).join('、')} 等 ${ccLabels.length} 人` : ccLabels.join('、');
        const rawText = res.data.bodyView?.kind === 'text'
          ? res.data.bodyView.text
          : (res.data.bodyView?.kind === 'html'
            ? res.data.bodyView.sanitizedHtml
              .replace(/<style[\s\S]*?<\/style>/giu, ' ')
              .replace(/<script[\s\S]*?<\/script>/giu, ' ')
              .replace(/<br\s*\/?>/giu, '\n')
              .replace(/<\/(?:p|div|li|h[1-6])>/giu, '\n\n')
              .replace(/<[^>]+>/gu, '')
            : '');
        const paragraphs = rawText
          .split(/\n{2,}/u)
          .map((p) => p.replace(/\s+/gu, ' ').trim())
          .filter(Boolean)
          .slice(0, 4);
        setPreviewDetail({ messageId: activeMailId, ccSummary, paragraphs });
      })
      .catch(() => {});
    return () => {
      previewSeqRef.current += 1;
    };
  }, [activeMailId, open, store]);

  const appliedChips = React.useMemo<string[]>(() => {
    const af = result?.appliedFilters;
    if (!af) return [];
    const chips: string[] = [];
    if (Array.isArray(af.priorities) && af.priorities.length > 0) {
      chips.push(`重要度:${af.priorities.map((p) => formatPriorityLabel(p as MailPriority)).join('/')}`);
    } else if (af.priority) {
      chips.push(`重要度:${formatPriorityLabel(af.priority as MailPriority)}`);
    }
    if (af.unreadOnly === true) chips.push('未读');
    else if (af.unreadOnly === false) chips.push('已读');
    if (af.hasAttachment === true) chips.push('含附件');
    if (af.direction === 'inbound') chips.push('方向:来信');
    else if (af.direction === 'outbound') chips.push('方向:已发送');
    if (af.sender) chips.push(`发件人:${af.sender}`);
    if (af.since) chips.push(`起始:${af.since}`);
    if (af.until) chips.push(`截止:${af.until}`);
    return chips;
  }, [result?.appliedFilters]);

  if (!presence.mounted) return null;

  return (
    <div
      ref={backdropRef}
      className="fmail-modal-backdrop"
      data-align="top"
      data-motion={presence.phase}
      role="dialog"
      aria-modal="true"
      aria-label="全局检索"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="fmail-modal fmail-search-modal"
        data-motion={presence.phase}
        ref={dialogRef}
        tabIndex={-1}
        data-testid="fmail-global-search-modal"
        onKeyDown={handleKeyDown}
      >
        <div className="fmail-modal-head fmail-modal-head-stack">
          <div className="fmail-wb-card-head">
            <h3 className="fmail-wb-card-title fmail-wb-card-title-row">
              <IconSearch size={15} />
              <span>{readOnly ? '全局检索（本机邮件）' : '全局检索（邮件 · 待办 · 知识）'}</span>
            </h3>
            <div className="fmail-batch-actions">
              <span className="fmail-kbd">⇧⌘F / /</span>
              <span className="fmail-wb-item-meta">保留全局 ⌘K</span>
              <button type="button" className="fmail-btn fmail-btn-compact" onClick={onClose}>Esc 关闭</button>
            </div>
          </div>

          <div className="fmail-search-box">
            <IconSearch size={13} className="fmail-search-icon" />
            <input
              ref={inputRef}
              type="search"
              className="fmail-search-input"
              placeholder="搜索邮件、待办或知识…"
              aria-label="全局检索关键词"
              value={query}
              maxLength={100}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query ? (
              <button type="button" className="fmail-search-clear" aria-label="清空检索词" onClick={() => setQuery('')}>
                ×
              </button>
            ) : null}
          </div>

          <div className="fmail-search-controls">
            {!readOnly ? (
              <div ref={scopeTabIndicator.containerRef} className="fmail-workspace-tabs" role="tablist" aria-label="检索范围">
                {scopeTabIndicator.indicator}
                {(() => {
                  const mailCnt = result?.domainCounts?.mail ?? result?.mail.length ?? null;
                  const todoCnt = result?.domainCounts?.todos ?? result?.todos.length ?? null;
                  const kbCnt = result?.domainCounts?.knowledge ?? result?.knowledge.length ?? null;
                  const allCnt = mailCnt !== null && todoCnt !== null && kbCnt !== null ? mailCnt + todoCnt + kbCnt : null;
                  return ([
                    ['all', '全部', allCnt],
                    ['mail', '邮件', mailCnt],
                    ['todo', '待办', todoCnt],
                    ['knowledge', '知识', kbCnt],
                  ] as const).map(([key, label, cnt]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={scope === key}
                      className="fmail-workspace-tab"
                      data-active={scope === key ? 'true' : 'false'}
                      onClick={() => setScope(key)}
                    >
                      {cnt !== null ? `${label} ${cnt}` : label}
                    </button>
                  ));
                })()}
              </div>
            ) : null}
            {showMailFilters ? (
              <div className="fmail-list-filter-pills" role="group" aria-label="快捷检索筛选">
                <button type="button" className="fmail-prio-chip" data-active={unreadOnly ? 'true' : 'false'} onClick={() => setUnreadOnly((v) => !v)}>未读</button>
                <button type="button" className="fmail-prio-chip" data-active={hasAttachment ? 'true' : 'false'} onClick={() => setHasAttachment((v) => !v)}>含附件</button>
                <button type="button" className="fmail-prio-chip" data-active={priorities.includes('P0') ? 'true' : 'false'} onClick={() => togglePriority('P0')}>紧急</button>
                <button type="button" className="fmail-prio-chip" data-active={priorities.includes('P1') ? 'true' : 'false'} onClick={() => togglePriority('P1')}>重要</button>
                <button type="button" className="fmail-inline-link" aria-expanded={showAdvanced} onClick={() => setShowAdvanced((v) => !v)}>
                  {showAdvanced ? '收起条件' : '+ 添加条件'}
                </button>
                {(hasFilters || query.trim() !== '') ? (
                  <button
                    type="button"
                    className="fmail-inline-link"
                    onClick={() => {
                      setQuery('');
                      setUnreadOnly(false);
                      setHasAttachment(false);
                      setPriorities([]);
                      setDirection('');
                      setTriageState('');
                      setSender('');
                      setSince('');
                      setUntil('');
                    }}
                  >
                    清空筛选
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {activeTokens.length > 0 ? (
            <div className="fmail-search-token-bar" role="group" aria-label="已选筛选条件" data-testid="fmail-search-token-bar">
              {activeTokens.map((tok) => (
                <button
                  key={tok.key}
                  type="button"
                  className="fmail-search-token-chip"
                  aria-label={`移除筛选 ${tok.label}`}
                  onClick={tok.remove}
                >
                  <span>{tok.label}</span>
                  <span aria-hidden="true">×</span>
                </button>
              ))}
            </div>
          ) : null}

          {showMailFilters && showAdvanced ? (
            <div className="fmail-wb-form fmail-search-condition-builder" data-testid="fmail-search-advanced">
              <div className="fmail-list-filter-pills" role="group" aria-label="更多筛选条件">
                <button type="button" className="fmail-prio-chip" data-active={direction === 'inbound' ? 'true' : 'false'} onClick={() => setDirection((v) => (v === 'inbound' ? '' : 'inbound'))}>来信</button>
                <button type="button" className="fmail-prio-chip" data-active={direction === 'outbound' ? 'true' : 'false'} onClick={() => setDirection((v) => (v === 'outbound' ? '' : 'outbound'))}>已发送</button>
                <button type="button" className="fmail-prio-chip" data-active={triageState === 'open' ? 'true' : 'false'} onClick={() => setTriageState((v) => (v === 'open' ? '' : 'open'))}>待处理</button>
                <button type="button" className="fmail-prio-chip" data-active={triageState === 'archived' ? 'true' : 'false'} onClick={() => setTriageState((v) => (v === 'archived' ? '' : 'archived'))}>已归档</button>
              </div>
              <input
                type="text"
                className="fmail-wb-input"
                placeholder="发件人关键词或地址"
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
        </div>

        <div className="fmail-modal-body">

        {!query.trim() && !hasFilters && recentList.length > 0 ? (
          <div className="fmail-list-filter-pills" aria-label="最近检索">
            <span className="fmail-wb-item-meta">最近：</span>
            {recentList.map((term) => (
              <button key={term} type="button" className="fmail-prio-chip" onClick={() => setQuery(term)}>
                {term}
              </button>
            ))}
            <button
              type="button"
              className="fmail-inline-link"
              onClick={() => {
                clearRecentGlobalSearches();
                setRecentList([]);
              }}
            >
              清空历史
            </button>
          </div>
        ) : null}

        {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}
        {loading ? <p className="fmail-wb-item-meta">检索中…</p> : null}
        {result ? (
          <div className={flatEntries.length > 0 ? 'fmail-search-split' : ''}>
            <div className="fmail-wb-scroll fmail-search-results">
              <div className="fmail-search-result-head">
                <div className="fmail-batch-actions">
                  <span className="fmail-wb-item-meta">
                    {result.mail.length > 0
                      ? `共命中 ${result.domainCounts?.mail ?? result.mail.length} 封正常邮件`
                      : '仅检索正常邮件、待办与知识'}
                  </span>
                  {appliedChips.length > 0 ? (
                    <span className="fmail-wb-item-meta" data-testid="fmail-search-applied-filters">
                      · 已识别：{appliedChips.join('、')}
                    </span>
                  ) : null}
                </div>
                {showMailFilters ? (
                  <div className="fmail-batch-actions" role="group" aria-label="结果排序">
                    <button
                      type="button"
                      className="fmail-prio-chip"
                      data-active={sort === 'recent' ? 'true' : 'false'}
                      onClick={() => setSort('recent')}
                    >
                      按时间
                    </button>
                    <button
                      type="button"
                      className="fmail-prio-chip"
                      data-active={sort === 'relevance' ? 'true' : 'false'}
                      onClick={() => setSort('relevance')}
                    >
                      按相关度
                    </button>
                  </div>
                ) : null}
              </div>
              {!readOnly && result.todos.length > 0 ? (
                <div className="fmail-wb-card-head">
                  <strong className="fmail-wb-item-meta">匹配待办（{result.todos.length}）</strong>
                  <button type="button" className="fmail-inline-link" onClick={() => { onOpenTodos(); onClose(); }}>查看全部待办</button>
                </div>
              ) : null}
              {!readOnly && result.knowledge.length > 0 ? (
                <div className="fmail-wb-card-head">
                  <strong className="fmail-wb-item-meta">匹配知识（{result.knowledge.length}）</strong>
                  <button type="button" className="fmail-inline-link" onClick={() => { onOpenKnowledge(); onClose(); }}>查看全部知识</button>
                </div>
              ) : null}
              <div role="listbox" aria-label="检索结果">
              {result.mail.length > 0 ? (
                <ul className="fmail-wb-list" role="presentation">
                  {result.mail.map((m, idx) => {
                    const entryIdx = mailOffset + idx;
                    const isActive = safeActiveIndex === entryIdx;
                    const excerpt = m.excerpt || m.snippet || '';
                    const timeLabel = formatSearchTime(m.receivedAt);
                    const peerLabel = m.direction === 'outbound' && m.toSummary
                      ? `致：${m.toSummary}`
                      : (m.from.name || m.from.email);
                    return (
                      <li key={m.id} role="presentation">
                        <button
                          ref={isActive ? (el) => { activeOptionRef.current = el; } : undefined}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          className="fmail-wb-item fmail-wb-item-clickable"
                          data-active={isActive ? 'true' : 'false'}
                          onMouseEnter={() => setActiveIndex(entryIdx)}
                          onClick={() => openEntry({ kind: 'mail', id: m.id, folderId: m.folderId })}
                        >
                          <div className="fmail-wb-item-main">
                            <span className="fmail-wb-item-title">
                              {m.priority === 'P0' || m.priority === 'P1' ? (
                                <>
                                  <span className="fmail-prio-badge" data-prio={m.priority}>{formatPriorityLabel(m.priority)}</span>{' '}
                                </>
                              ) : null}
                              {m.direction === 'outbound' ? <span className="fmail-badge">已发送</span> : null}{' '}
                              {highlightSearchText(m.subject || '（无主题）', query)}
                            </span>
                            <span className="fmail-wb-item-meta">
                              {[peerLabel, timeLabel, m.hasAttachment ? '含附件' : ''].filter(Boolean).join(' · ')}
                            </span>
                            {excerpt ? (
                              <span className="fmail-wb-item-meta fmail-search-excerpt">
                                {highlightSearchText(excerpt, query)}
                              </span>
                            ) : null}
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {!readOnly && result.todos.length > 0 ? (
                <div className="fmail-wb-card" role="presentation">
                  <ul className="fmail-wb-list" role="presentation">
                    {result.todos.map((t, idx) => {
                      const entryIdx = todoOffset + idx;
                      const isActive = safeActiveIndex === entryIdx;
                      return (
                      <li key={t.id} role="presentation">
                        <button
                          ref={isActive ? (el) => { activeOptionRef.current = el; } : undefined}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          className="fmail-wb-item fmail-wb-item-clickable"
                          data-active={isActive ? 'true' : 'false'}
                          onMouseEnter={() => setActiveIndex(entryIdx)}
                          onClick={() => openEntry({ kind: 'todo', id: t.id })}
                        >
                          <div className="fmail-wb-item-main">
                            <span className="fmail-wb-item-title">{highlightSearchText(t.title, query)}</span>
                            {t.dueDate ? <span className="fmail-wb-item-meta">截止 {t.dueDate}</span> : null}
                          </div>
                        </button>
                      </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
              {!readOnly && result.knowledge.length > 0 ? (
                <div className="fmail-wb-card" role="presentation">
                  <ul className="fmail-wb-list" role="presentation">
                    {result.knowledge.map((k, idx) => {
                      const entryIdx = knowledgeOffset + idx;
                      const isActive = safeActiveIndex === entryIdx;
                      return (
                      <li key={k.id} role="presentation">
                        <button
                          ref={isActive ? (el) => { activeOptionRef.current = el; } : undefined}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          className="fmail-wb-item fmail-wb-item-clickable"
                          data-active={isActive ? 'true' : 'false'}
                          onMouseEnter={() => setActiveIndex(entryIdx)}
                          onClick={() => openEntry({ kind: 'knowledge', id: k.id })}
                        >
                          <div className="fmail-wb-item-main">
                            <span className="fmail-wb-item-title">{highlightSearchText(k.title, query)}</span>
                          </div>
                        </button>
                      </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
              </div>
              {result.mail.length >= 12 || result.todos.length >= 12 || result.knowledge.length >= 12 ? (
                <p className="fmail-wb-item-meta">结果已截断，每类最多展示前 12 条，可增加关键词或日期范围缩小检索。</p>
              ) : null}
              {result.mail.length === 0 && (readOnly || (result.todos.length === 0 && result.knowledge.length === 0)) ? (
                <p className="fmail-wb-item-meta">未找到匹配内容。</p>
              ) : null}
            </div>
            {flatEntries.length > 0 && activeEntry ? (
              <aside className="fmail-search-preview" data-testid="fmail-search-preview" aria-label="检索结果预览">
                {activeMail ? (
                  <>
                    <div className="fmail-batch-actions">
                      {activeMail.priority === 'P0' || activeMail.priority === 'P1' ? (
                        <span className="fmail-prio-badge" data-prio={activeMail.priority}>{formatPriorityLabel(activeMail.priority)}</span>
                      ) : null}
                      <span className="fmail-badge">{activeMail.direction === 'outbound' ? '已发送' : '来信'}</span>
                      {activeMail.hasAttachment ? <span className="fmail-badge">含附件</span> : null}
                    </div>
                    <h4 className="fmail-search-preview-title">
                      {highlightSearchText(activeMail.subject || '（无主题）', query)}
                    </h4>
                    <span className="fmail-wb-item-meta">
                      {[
                        activeMail.direction === 'outbound' && activeMail.toSummary
                          ? `致：${activeMail.toSummary}`
                          : (activeMail.from.name && activeMail.from.email && activeMail.from.name !== activeMail.from.email
                            ? `${activeMail.from.name} <${activeMail.from.email}>`
                            : (activeMail.from.name || activeMail.from.email)),
                        formatSearchTime(activeMail.receivedAt),
                      ].filter(Boolean).join(' · ')}
                    </span>
                    {previewDetail?.messageId === activeMail.id && previewDetail.ccSummary ? (
                      <span className="fmail-wb-item-meta">抄送：{previewDetail.ccSummary}</span>
                    ) : null}
                    {previewDetail?.messageId === activeMail.id && previewDetail.paragraphs.length > 0 ? (() => {
                      const needle = stripSearchOperators(query).toLowerCase();
                      const fallbackSnippet = (activeMail.excerpt || activeMail.snippet || '').trim();
                      const joinedParas = previewDetail.paragraphs.join('\n').toLowerCase();
                      const parasMatch = !needle || joinedParas.includes(needle);
                      const showSnippetFirst = Boolean(fallbackSnippet && !parasMatch);
                      return (
                        <div className="fmail-search-preview-body">
                          {showSnippetFirst ? <p>{highlightSearchText(fallbackSnippet, query)}</p> : null}
                          {previewDetail.paragraphs.map((para, pIdx) => (
                            showSnippetFirst && para === fallbackSnippet ? null : <p key={pIdx}>{highlightSearchText(para, query)}</p>
                          ))}
                        </div>
                      );
                    })() : (
                      <p className="fmail-search-preview-body">
                        {highlightSearchText(activeMail.excerpt || activeMail.snippet || '暂无摘要内容。', query)}
                      </p>
                    )}
                    {activeMail.attachments && activeMail.attachments.length > 0 ? (
                      <div className="fmail-search-attachments" data-testid="fmail-search-attachments">
                        <div className="fmail-wb-item-meta">
                          命中附件（{activeMail.attachmentCount ?? activeMail.attachments.length}）
                        </div>
                        <ul className="fmail-search-att-list" role="list">
                          {activeMail.attachments.map((att) => (
                            <li key={att.id} className="fmail-search-att-item">
                              <IconPaperclip size={12} />
                              <span>{att.name}</span>
                              {att.sizeBytes > 0 ? (
                                <span className="fmail-wb-item-meta">{formatByteSize(att.sizeBytes)}</span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {handoffError ? <div className="fmail-danger-note" role="alert">{handoffError}</div> : null}
                    <div className="fmail-batch-actions">
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        data-variant="accent"
                        onClick={() => openEntry({ kind: 'mail', id: activeMail.id, folderId: activeMail.folderId })}
                      >
                        定位原信
                      </button>
                      {!readOnly && onReply ? (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          onClick={() => {
                            onReply(activeMail.id);
                            onClose();
                          }}
                        >
                          <IconReply size={12} />
                          <span>回复</span>
                        </button>
                      ) : null}
                      {!readOnly && onHandoffToChat ? (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          aria-label="问小原 · 总结或拟稿"
                          title="问小原 · 总结或拟稿"
                          disabled={handoffBusy}
                          onClick={(event) => void handleHandoffSelected(activeMail.id, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                        >
                          <IconSparkles size={12} />
                          <span>{handoffBusy ? '检查中…' : '小原'}</span>
                        </button>
                      ) : null}
                    </div>
                  </>
                ) : activeTodo ? (
                  <>
                    <div className="fmail-batch-actions">
                      <span className="fmail-badge">待办</span>
                      {activeTodo.priority ? (
                        <span className="fmail-badge" data-tone={activeTodo.priority === 'high' ? 'warn' : undefined}>
                          {activeTodo.priority === 'high' ? '高优' : activeTodo.priority === 'low' ? '低优' : '普通'}
                        </span>
                      ) : null}
                      <span className="fmail-badge">
                        {activeTodo.status === 'done' ? '已完成' : activeTodo.status === 'dismissed' ? '已忽略' : '待处理'}
                      </span>
                    </div>
                    <h4 className="fmail-search-preview-title">{highlightSearchText(activeTodo.title, query)}</h4>
                    <span className="fmail-wb-item-meta">
                      {activeTodo.dueDate ? `截止日期：${activeTodo.dueDate}` : '未设置截止日期'}
                    </span>
                    <div className="fmail-batch-actions">
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        data-variant="accent"
                        onClick={() => openEntry({ kind: 'todo', id: activeTodo.id })}
                      >
                        前往待办查看
                      </button>
                    </div>
                  </>
                ) : activeKnowledge ? (
                  <>
                    <div className="fmail-batch-actions">
                      <span className="fmail-badge">知识</span>
                      <span className="fmail-badge">
                        {activeKnowledge.status === 'confirmed' ? '已确认' : activeKnowledge.status === 'archived' ? '已归档' : '草稿'}
                      </span>
                    </div>
                    <h4 className="fmail-search-preview-title">{highlightSearchText(activeKnowledge.title, query)}</h4>
                    {activeKnowledge.summary ? (
                      <p className="fmail-search-preview-body">{highlightSearchText(activeKnowledge.summary, query)}</p>
                    ) : (
                      <span className="fmail-wb-item-meta">在知识与规则工作台中查看完整内容与原信溯源。</span>
                    )}
                    {Array.isArray(activeKnowledge.tags) && activeKnowledge.tags.length > 0 ? (
                      <div className="fmail-wb-tags">
                        {activeKnowledge.tags.map((tag) => <span key={tag} className="fmail-wb-tag">{tag}</span>)}
                      </div>
                    ) : null}
                    <div className="fmail-batch-actions">
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        data-variant="accent"
                        onClick={() => openEntry({ kind: 'knowledge', id: activeKnowledge.id })}
                      >
                        前往知识库查看
                      </button>
                    </div>
                  </>
                ) : null}
              </aside>
            ) : null}
          </div>
        ) : (
          <p className="fmail-wb-item-meta">
            支持按主题、发件人、正文关键词检索，也可配合上方筛选快速缩小范围（仅检索正常邮件、待办与知识卡片）。
          </p>
        )}
        </div>
        <footer className="fmail-search-footer">
          <span className="fmail-wb-item-meta">↑ / ↓ 切换结果 · Enter 定位原信 · Esc 关闭</span>
          <span className="fmail-wb-item-meta">受企业账号安全校验保护 · 仅检索正常邮件</span>
        </footer>
      </div>
    </div>
  );
}
