import * as React from 'react';
import type { MailListItem } from './types.ts';

export interface MailListProps {
  items: MailListItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  loading: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onSync?: () => void;
  syncing?: boolean;
  connected?: boolean;
}

function formatShortTime(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function MailList({
  items,
  selectedId,
  onSelect,
  loading,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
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
          <strong className="fmail-empty-title">当前文件夹暂无邮件</strong>
          <p className="fmail-empty-copy">
            {connected
              ? '新邮件不会自动出现，可以手动刷新同步。'
              : '连接邮箱后即可查看邮件。'}
          </p>
          {connected && onSync ? (
            <button type="button" className="fmail-btn" disabled={syncing} onClick={onSync}>
              {syncing ? '同步中…' : '刷新同步'}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const tabbableId = items.some((item) => item.id === selectedId) ? selectedId : items[0]?.id ?? null;

  return (
    <div className="fmail-list-scroll" ref={listRef}>
      <ul className="fmail-message-list" role="list" aria-label="邮件列表">
        {items.map((item) => {
          const selected = item.id === selectedId;
          const sender = item.from.name || item.from.email || '未知发件人';
          return (
            <li key={item.id}>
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
                    {!item.isRead ? <span className="fmail-unread-dot" aria-hidden="true" /> : null}
                    {sender}
                  </span>
                  <span className="fmail-list-time">{formatShortTime(item.receivedAt)}</span>
                </div>
                <div className="fmail-list-subject">{item.subject || '（无主题）'}</div>
                <div className="fmail-list-row-head">
                  <span className="fmail-list-snippet">{item.snippet || ' '}</span>
                  {item.spamState === 'spam' ? <span className="fmail-badge">垃圾邮件</span> : null}
                  {item.spamState === 'unknown' ? <span className="fmail-badge">未判级</span> : null}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {hasMore && onLoadMore ? (
        <div className="fmail-list-more">
          <button type="button" className="fmail-btn" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? '加载中…' : '加载更多'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
