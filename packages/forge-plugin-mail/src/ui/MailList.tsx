import * as React from 'react';
import type { MailListItem, MailPriority, MailTriageState } from './types.ts';

export interface MailListProps {
  items: MailListItem[];
  selectedId: string | null;
  activeFolderRole?: string;
  searchQuery?: string;
  onSelect: (id: string) => void;
  supportsReadState?: boolean;
  togglingRead?: boolean;
  onToggleRead?: (item: MailListItem, nextIsRead: boolean) => void;
  priorityFilter?: MailPriority | '';
  onPriorityFilterChange?: (value: MailPriority | '') => void;
  triageFilter?: MailTriageState | '';
  onTriageFilterChange?: (value: MailTriageState | '') => void;
  selectedBatchIds?: string[];
  onToggleBatchId?: (id: string) => void;
  onClearBatch?: () => void;
  onBatchAction?: (action: 'mark_read' | 'mark_unread' | 'triage_done' | 'triage_archive') => void;
  batchBusy?: boolean;
  loading: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  canLoadOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  hasActiveFilter?: boolean;
  onClearFilters?: () => void;
  onSync?: () => void;
  syncing?: boolean;
  connected?: boolean;
}

function formatShortTime(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  const hhmm = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return hhmm;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday = date.getFullYear() === yesterday.getFullYear()
    && date.getMonth() === yesterday.getMonth()
    && date.getDate() === yesterday.getDate();
  if (isYesterday) return `昨天 ${hhmm}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
  }
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
}

function highlightMatch(text: string, query: string): React.ReactNode {
  const needle = query.trim();
  if (!needle || !text) return text;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerNeedle, cursor);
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

export function MailList({
  items,
  selectedId,
  activeFolderRole,
  searchQuery = '',
  onSelect,
  supportsReadState = false,
  togglingRead = false,
  onToggleRead,
  priorityFilter = '',
  onPriorityFilterChange,
  triageFilter = '',
  onTriageFilterChange,
  selectedBatchIds = [],
  onToggleBatchId,
  onClearBatch,
  onBatchAction,
  batchBusy = false,
  loading,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  canLoadOlder = false,
  loadingOlder = false,
  onLoadOlder,
  hasActiveFilter = false,
  onClearFilters,
  onSync,
  syncing = false,
  connected = true,
}: MailListProps) {
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const prevSelectedIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!selectedId) {
      prevSelectedIdRef.current = null;
      return;
    }
    if (selectedId === prevSelectedIdRef.current) return;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-mail-row-id]') ?? []);
    const target = rows.find((row) => row.dataset.mailRowId === selectedId);
    if (!target) return;
    prevSelectedIdRef.current = selectedId;
    target.scrollIntoView?.({ block: 'nearest' });
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const listOwnsFocus = !active || active === document.body || Boolean(listRef.current?.contains(active));
    if (listOwnsFocus) {
      target.focus({ preventScroll: true });
    }
  }, [selectedId, items]);

  if (loading && items.length === 0) {
    return (
      <div className="fmail-list-scroll" aria-busy="true" aria-label="正在加载邮件">
        {[0, 1, 2, 3, 4].map((key) => (
          <div key={key} className="fmail-list-skeleton-row" aria-hidden="true">
            <div className="fmail-list-skeleton-head">
              <span className="fmail-skeleton-line" />
              <span className="fmail-skeleton-line fmail-skeleton-time" />
            </div>
            <div className="fmail-skeleton-line fmail-skeleton-subject" />
            <div className="fmail-skeleton-line fmail-skeleton-snippet" />
          </div>
        ))}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="fmail-list-scroll">
        <div className="fmail-empty fmail-empty-state">
          <strong className="fmail-empty-title">
            {hasActiveFilter ? '没有符合筛选条件的邮件' : '当前文件夹暂无邮件'}
          </strong>
          <p className="fmail-empty-copy">
            {hasActiveFilter
              ? '可调整关键词或清除筛选条件。'
              : connected
                ? '可点击下方按钮刷新最新邮件。'
                : '连接邮箱后即可查看邮件。'}
          </p>
          {hasActiveFilter && onClearFilters ? (
            <button type="button" className="fmail-btn" onClick={onClearFilters}>
              清除筛选
            </button>
          ) : connected && onSync ? (
            <button type="button" className="fmail-btn" disabled={syncing} onClick={onSync}>
              {syncing ? '同步中…' : '刷新同步'}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const tabbableId = items.some((item) => item.id === selectedId) ? selectedId : items[0]?.id ?? null;
  const showReadToggle = supportsReadState && typeof onToggleRead === 'function';
  const showFilters = typeof onPriorityFilterChange === 'function' || typeof onTriageFilterChange === 'function';
  const batchSet = new Set(selectedBatchIds);
  const showBatchCheck = typeof onToggleBatchId === 'function';

  return (
    <div className="fmail-list-scroll" ref={listRef}>
      {showFilters ? (
        <div className="fmail-prio-filters" role="group" aria-label="优先级与状态筛选">
          {(['P0', 'P1', 'P2'] as const).map((prio) => (
            <button
              key={prio}
              type="button"
              className="fmail-prio-chip"
              aria-pressed={priorityFilter === prio}
              data-active={priorityFilter === prio ? 'true' : 'false'}
              onClick={() => {
                onPriorityFilterChange?.(priorityFilter === prio ? '' : prio);
              }}
            >
              {prio}
            </button>
          ))}
          {onTriageFilterChange && activeFolderRole !== 'sent' ? (
            <>
              <button
                type="button"
                className="fmail-prio-chip"
                data-active={triageFilter === 'open' ? 'true' : 'false'}
                onClick={() => onTriageFilterChange(triageFilter === 'open' ? '' : 'open')}
              >
                待处理
              </button>
              <button
                type="button"
                className="fmail-prio-chip"
                data-active={triageFilter === 'snoozed' ? 'true' : 'false'}
                onClick={() => onTriageFilterChange(triageFilter === 'snoozed' ? '' : 'snoozed')}
              >
                延后
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {selectedBatchIds.length > 0 && onBatchAction ? (
        <div className="fmail-batch-bar" role="status" data-testid="fmail-batch-bar">
          <span>已选 {selectedBatchIds.length} 封</span>
          <div className="fmail-batch-actions">
            <button type="button" className="fmail-btn fmail-btn-compact" disabled={batchBusy} onClick={() => onBatchAction('mark_read')}>已读</button>
            <button type="button" className="fmail-btn fmail-btn-compact" disabled={batchBusy} onClick={() => onBatchAction('mark_unread')}>未读</button>
            <button type="button" className="fmail-btn fmail-btn-compact" disabled={batchBusy} onClick={() => onBatchAction('triage_done')}>已完成</button>
            <button type="button" className="fmail-btn fmail-btn-compact" disabled={batchBusy} onClick={() => onBatchAction('triage_archive')}>归档</button>
            {onClearBatch ? (
              <button type="button" className="fmail-btn fmail-btn-compact" onClick={onClearBatch}>取消</button>
            ) : null}
          </div>
        </div>
      ) : null}
      <ul className="fmail-message-list" role="list" aria-label="邮件列表">
        {items.map((item) => {
          const selected = item.id === selectedId;
          const isSentFolder = activeFolderRole === 'sent';
          const sender = isSentFolder && item.toSummary
            ? `致：${item.toSummary}`
            : (item.from.name || item.from.email || '未知发件人');
          const readActionLabel = item.isRead ? '标为未读' : '标为已读';
          return (
            <li
              key={item.id}
              className="fmail-list-item"
              data-selected={selected ? 'true' : 'false'}
              data-unread={item.isRead ? 'false' : 'true'}
              data-has-read-toggle={showReadToggle ? 'true' : 'false'}
            >
              <button
                type="button"
                className="fmail-list-row"
                aria-current={selected ? 'true' : undefined}
                data-selected={selected ? 'true' : 'false'}
                data-unread={item.isRead ? 'false' : 'true'}
                data-mail-row-id={item.id}
                tabIndex={item.id === tabbableId ? 0 : -1}
                onClick={() => onSelect(item.id)}
              >
                <div className="fmail-list-row-head">
                  <span className="fmail-list-sender">
                    {showBatchCheck ? (
                      <input
                        type="checkbox"
                        className="fmail-list-check"
                        aria-label={`选择邮件：${item.subject || '（无主题）'}`}
                        checked={batchSet.has(item.id)}
                        onClick={(event) => event.stopPropagation()}
                        onChange={() => onToggleBatchId?.(item.id)}
                      />
                    ) : null}
                    {!item.isRead ? <span className="fmail-unread-dot" aria-hidden="true" /> : null}
                    {item.priority === 'P0' || item.priority === 'P1' ? (
                      <span className="fmail-prio-badge" data-prio={item.priority}>{item.priority}</span>
                    ) : null}
                    <span className="fmail-list-sender-text">{highlightMatch(sender, searchQuery)}</span>
                  </span>
                  <span className="fmail-list-meta-right">
                    {item.hasAttachment ? (
                      <svg
                        className="fmail-attach-icon"
                        width="13"
                        height="13"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        role="img"
                        aria-label="含附件"
                      >
                        <path d="M10.5 4.5 5.4 9.6a1.8 1.8 0 0 0 2.5 2.5l5.3-5.3a3.1 3.1 0 0 0-4.4-4.4L3.5 7.7a4.4 4.4 0 0 0 6.2 6.2L13 10.6" />
                      </svg>
                    ) : null}
                    <span className="fmail-list-time">{formatShortTime(item.receivedAt)}</span>
                  </span>
                </div>
                <div className="fmail-list-subject">
                  {highlightMatch(item.subject || '（无主题）', searchQuery)}
                </div>
                <div className="fmail-list-row-head">
                  <span className="fmail-list-snippet">
                    {item.snippet ? highlightMatch(item.snippet, searchQuery) : ' '}
                  </span>
                  {item.replied ? <span className="fmail-badge" data-tone="ok">已回复</span> : null}
                  {item.spamState === 'spam' ? <span className="fmail-badge" data-tone="danger">垃圾邮件</span> : null}
                  {item.spamState === 'unknown' ? <span className="fmail-badge" data-tone="warn">未判级</span> : null}
                </div>
              </button>
              {showReadToggle ? (
                <button
                  type="button"
                  className="fmail-list-read-toggle"
                  aria-label={`${readActionLabel}：${item.subject || '（无主题）'}`}
                  title={readActionLabel}
                  disabled={togglingRead}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleRead?.(item, !item.isRead);
                  }}
                >
                  {item.isRead ? (
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="2" y="3.5" width="12" height="9" rx="1.5" />
                      <path d="m2.5 4.5 5.5 4 5.5-4" />
                    </svg>
                  ) : (
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m2 6.5 6-4 6 4v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5v-6Z" />
                      <path d="m2.5 6.8 5.5 3.7 5.5-3.7" />
                    </svg>
                  )}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="fmail-list-more">
        <span className="fmail-list-more-meta">已加载 {items.length} 封</span>
        {hasMore && onLoadMore ? (
          <button type="button" className="fmail-btn" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? '加载中…' : '加载更多'}
          </button>
        ) : canLoadOlder && onLoadOlder ? (
          <button type="button" className="fmail-btn" disabled={loadingOlder} onClick={onLoadOlder}>
            {loadingOlder ? '正在拉取…' : '加载更早邮件'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
