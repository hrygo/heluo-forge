import * as React from 'react';
import { AvatarBadge } from '@heluo/forge-ui/patterns';
import { isImeEvent, useEscapeLayer } from '@heluo/forge-ui/runtime';
import { EmptyMailboxIllustration, IconMailRead, IconMailUnread, IconPaperclip, IconSparkles } from './icons.tsx';
import { buildMailMessageMenuActions, type MailMenuAction } from './native-context-menu.ts';
import { formatPriorityLabel, isImportantPriority } from './priority-labels.ts';
import type { MailContextMenuDispatch, MailListItem, MailSharedStore } from './types.ts';

export interface HostContextMenuHookBindings {
  getTriggerProps?: (
    target: unknown,
    handlers?: Record<string, unknown>,
  ) => Record<string, unknown>;
}

export interface MailListProps {
  store?: MailSharedStore;
  useContextMenu?: () => HostContextMenuHookBindings;
  items: MailListItem[];
  selectedId: string | null;
  activeFolderRole?: string;
  searchQuery?: string;
  onSelect: (id: string) => void;
  onMenuAction?: MailContextMenuDispatch;
  supportsReadState?: boolean;
  togglingRead?: boolean;
  onToggleRead?: (item: MailListItem, nextIsRead: boolean) => void;
  selectedBatchIds?: string[];
  onToggleBatchId?: (id: string) => void;
  onSelectAllPage?: () => void;
  onClearBatch?: () => void;
  onBatchAction?: (action: 'mark_read' | 'mark_unread' | 'triage_done' | 'triage_archive') => void;
  batchBusy?: boolean;
  loading: boolean;
  totalCount?: number | null;
  totalCountLabel?: string;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  hasActiveFilter?: boolean;
  onClearFilters?: () => void;
  onSync?: () => void;
  syncing?: boolean;
  connected?: boolean;
  readOnly?: boolean;
  unreadReconcileBanner?: {
    loaded: number;
    total: number;
    canLoadMore: boolean;
    onLoadMore?: () => void;
    onSync?: () => void;
  } | null;
  emptyHint?: React.ReactNode;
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
  if (isYesterday) return '昨天';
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
  store,
  useContextMenu,
  items,
  selectedId,
  activeFolderRole,
  searchQuery = '',
  onSelect,
  onMenuAction,
  supportsReadState = false,
  togglingRead = false,
  onToggleRead,
  selectedBatchIds = [],
  onToggleBatchId,
  onSelectAllPage,
  onClearBatch,
  onBatchAction,
  batchBusy = false,
  loading,
  totalCount = null,
  totalCountLabel,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  hasActiveFilter = false,
  onClearFilters,
  onSync,
  syncing = false,
  connected = true,
  readOnly = false,
  unreadReconcileBanner = null,
  emptyHint = null,
}: MailListProps) {
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const prevSelectedIdRef = React.useRef<string | null>(null);
  const hostContextMenuBindings = typeof useContextMenu === 'function' ? useContextMenu() : null;
  const [fallbackMenu, setFallbackMenu] = React.useState<{
    item: MailListItem;
    x: number;
    y: number;
    expandedGroupId: string | null;
  } | null>(null);

  const fallbackMenuRef = React.useRef<HTMLDivElement | null>(null);
  const fallbackTriggerRef = React.useRef<HTMLElement | null>(null);

  useEscapeLayer(
    Boolean(fallbackMenu),
    () => {
      setFallbackMenu(null);
      const trigger = fallbackTriggerRef.current;
      fallbackTriggerRef.current = null;
      if (trigger?.isConnected) trigger.focus();
      return true;
    },
    { priority: 35 },
  );

  React.useEffect(() => {
    if (!fallbackMenu || typeof document === 'undefined') return undefined;
    const focusTimer = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
      ? window.setTimeout(() => {
          const firstItem = fallbackMenuRef.current?.querySelector?.('[role="menuitem"]') as HTMLElement | null;
          firstItem?.focus?.();
        }, 0)
      : null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeEvent(event)) return;
      if (event.key === 'ArrowRight') {
        const active = document.activeElement as HTMLElement | null;
        if (active?.getAttribute('aria-haspopup') === 'menu' && active.getAttribute('aria-expanded') === 'false') {
          event.preventDefault();
          active.click();
        }
        return;
      }
      if (event.key === 'ArrowLeft') {
        if (fallbackMenu.expandedGroupId) {
          event.preventDefault();
          setFallbackMenu((prev) => (prev ? { ...prev, expandedGroupId: null } : null));
        }
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        const itemsEls = Array.from(fallbackMenuRef.current?.querySelectorAll?.('[role="menuitem"]') ?? []) as HTMLElement[];
        if (itemsEls.length === 0) return;
        event.preventDefault();
        const curIdx = itemsEls.findIndex((el) => el === document.activeElement);
        const nextIdx = event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? itemsEls.length - 1
            : event.key === 'ArrowDown'
              ? (curIdx < 0 ? 0 : (curIdx + 1) % itemsEls.length)
              : (curIdx <= 0 ? itemsEls.length - 1 : curIdx - 1);
        itemsEls[nextIdx]?.focus?.();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as { closest?: (sel: string) => Element | null } | null;
      if (target && typeof target.closest === 'function' && target.closest('.fmail-context-menu')) return;
      fallbackTriggerRef.current = null;
      setFallbackMenu(null);
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('mousedown', onPointerDown, true);
    return () => {
      if (focusTimer !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(focusTimer);
      }
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('mousedown', onPointerDown, true);
    };
  }, [fallbackMenu]);

  const openItemContextMenu = React.useCallback((item: MailListItem, point: { x: number; y: number }) => {
    if (typeof document !== 'undefined' && typeof HTMLElement === 'function' && document.activeElement instanceof HTMLElement) {
      fallbackTriggerRef.current = document.activeElement;
    }
    if (store?.openMessageContextMenu?.(item, point)) {
      setFallbackMenu(null);
      return;
    }
    if (!onMenuAction || readOnly) return;
    const actions = buildMailMessageMenuActions({
      item,
      readOnly,
      supportsReadState,
      dispatch: onMenuAction,
    });
    if (actions.length === 0) return;
    const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 760;
    const clampedX = Math.max(8, Math.min(point.x, vw - 220));
    const clampedY = Math.max(8, Math.min(point.y, vh - 280));
    setFallbackMenu({ item, x: clampedX, y: clampedY, expandedGroupId: null });
  }, [onMenuAction, readOnly, store, supportsReadState]);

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

  const renderUnreadReconcileBanner = () => (unreadReconcileBanner ? (
    <div className="fmail-batch-bar" role="status" data-testid="fmail-unread-reconcile-banner">
      <span>已加载未读 {unreadReconcileBanner.loaded} 封，收件箱共 {unreadReconcileBanner.total} 封未读</span>
      <div className="fmail-batch-actions">
        {unreadReconcileBanner.canLoadMore && unreadReconcileBanner.onLoadMore ? (
          <button type="button" className="fmail-btn fmail-btn-compact" onClick={unreadReconcileBanner.onLoadMore}>
            加载更多
          </button>
        ) : null}
        {unreadReconcileBanner.onSync ? (
          <button type="button" className="fmail-btn fmail-btn-compact" disabled={syncing} onClick={unreadReconcileBanner.onSync}>
            刷新同步
          </button>
        ) : null}
      </div>
    </div>
  ) : null);

  if (items.length === 0) {
    return (
      <>
        <div className="fmail-list-scroll">
          {renderUnreadReconcileBanner()}
          <div className="fmail-empty fmail-empty-state">
            <EmptyMailboxIllustration size={52} className="fmail-empty-icon" />
            <strong className="fmail-empty-title">
              {hasActiveFilter ? '没有符合筛选条件的邮件' : '当前文件夹暂无邮件'}
            </strong>
            <p className="fmail-empty-copy">
              {hasActiveFilter
                ? '可调整关键词或清除筛选条件。'
                : connected
                  ? '可点击下方按钮刷新最新邮件。'
                  : readOnly
                    ? '本机只读模式下当前文件夹暂无已缓存邮件。'
                    : '连接邮箱后即可查看邮件。'}
            </p>
            {emptyHint}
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
        <div className="fmail-list-more">
          <span className="fmail-list-more-meta">
            <span data-testid="fmail-list-total-count">{totalCountLabel ?? '共 0 封'}</span>
          </span>
        </div>
      </>
    );
  }

  const tabbableId = items.some((item) => item.id === selectedId) ? selectedId : items[0]?.id ?? null;
  const showReadToggle = supportsReadState && typeof onToggleRead === 'function';
  const batchSet = new Set(selectedBatchIds);
  const pageBatchItems = items.slice(0, 50);
  const allPageSelected = pageBatchItems.length > 0 && pageBatchItems.every((item) => batchSet.has(item.id));
  const showBatchCheck = typeof onToggleBatchId === 'function';
  const resolvedTotal = typeof totalCount === 'number' && Number.isFinite(totalCount) && totalCount >= items.length
    ? totalCount
    : null;
  const loadedPages = Math.max(1, Math.ceil(items.length / 50));
  const totalPages = resolvedTotal !== null ? Math.max(loadedPages, Math.ceil(resolvedTotal / 50)) : loadedPages;
  const pagePrefix = resolvedTotal !== null ? `第 ${loadedPages} / ${totalPages} 页 · ` : `第 ${loadedPages} 页 · `;
  const totalLabel = totalCountLabel ?? (resolvedTotal !== null ? `共 ${resolvedTotal} 封` : `已加载 ${items.length} 封`);

  return (
    <>
    <div className="fmail-list-scroll" ref={listRef}>
      {renderUnreadReconcileBanner()}
      <ul className="fmail-message-list" role="list" aria-label="邮件列表">
        {items.map((item) => {
          const selected = item.id === selectedId;
          const isSentFolder = activeFolderRole === 'sent';
          const rawRecipient = item.toSummary || '收件人';
          const sender = isSentFolder && item.toSummary
            ? `致：${item.toSummary}`
            : (item.from.name || item.from.email || '未知发件人');
          const avatarName = isSentFolder && item.toSummary ? rawRecipient : sender;
          const avatarSeed = isSentFolder && item.toSummary ? rawRecipient : (item.from.email || sender);
          const readActionLabel = item.isRead ? '标为未读' : '标为已读';
          return (
            <li
              key={item.id}
              className="fmail-list-item"
              data-selected={selected ? 'true' : 'false'}
              data-unread={item.isRead ? 'false' : 'true'}
              data-prio={item.priority ?? 'P2'}
              data-has-read-toggle={showReadToggle ? 'true' : 'false'}
              data-batch-mode={selectedBatchIds.length > 0 ? 'true' : 'false'}
            >
              {showBatchCheck ? (
                <label className="fmail-list-check-slot" data-checked={batchSet.has(item.id) ? 'true' : 'false'}>
                  <input
                    type="checkbox"
                    className="fmail-list-check"
                    aria-label={`选择邮件：${item.subject || '（无主题）'}`}
                    tabIndex={item.id === tabbableId || batchSet.has(item.id) ? 0 : -1}
                    checked={batchSet.has(item.id)}
                    onClick={(event) => event.stopPropagation()}
                    onChange={() => onToggleBatchId?.(item.id)}
                  />
                </label>
              ) : null}
              {(() => {
                const useHostContextMenu = !readOnly && typeof hostContextMenuBindings?.getTriggerProps === 'function';
                const commonHandlers = {
                  tabIndex: item.id === tabbableId ? 0 : -1,
                  onClick: () => onSelect(item.id),
                };
                const triggerProps = useHostContextMenu
                  ? hostContextMenuBindings.getTriggerProps!(
                    () => ({
                      kind: 'forge-mail-message',
                      value: { item, readOnly, supportsReadState },
                    }),
                    commonHandlers,
                  )
                  : {
                    ...commonHandlers,
                    onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => {
                      if (readOnly) return;
                      event.preventDefault();
                      openItemContextMenu(item, { x: event.clientX, y: event.clientY });
                    },
                    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
                      if (isImeEvent(event)) return;
                      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                        event.preventDefault();
                        const rect = event.currentTarget.getBoundingClientRect?.();
                        openItemContextMenu(item, {
                          x: rect ? rect.left : 24,
                          y: rect ? rect.bottom : 24,
                        });
                      }
                    },
                  };
                return (
              <button
                type="button"
                className="fmail-list-row"
                aria-current={selected ? 'true' : undefined}
                data-selected={selected ? 'true' : 'false'}
                data-unread={item.isRead ? 'false' : 'true'}
                data-mail-row-id={item.id}
                {...triggerProps}
              >
                <div className="fmail-list-row-head">
                  <span className="fmail-list-sender">
                    <span
                      className="fmail-list-lead-slot"
                      data-checked={batchSet.has(item.id) ? 'true' : 'false'}
                      data-has-checkbox={showBatchCheck ? 'true' : 'false'}
                    >
                      <AvatarBadge
                        name={avatarName}
                        seed={avatarSeed}
                        size={20}
                        className="fmail-list-avatar"
                      />
                    </span>
                    {!item.isRead ? <span className="fmail-unread-dot" aria-hidden="true" /> : null}
                    <span className="fmail-list-sender-text">{highlightMatch(sender, searchQuery)}</span>
                  </span>
                  <span className="fmail-list-meta-right">
                    {item.hasAttachment ? (
                      <span role="img" aria-label="含附件" className="fmail-attach-icon">
                        <IconPaperclip size={13} />
                      </span>
                    ) : null}
                    <span className="fmail-list-time">{formatShortTime(item.receivedAt)}</span>
                  </span>
                </div>
                <div className="fmail-list-subject-row">
                  <span className="fmail-list-subject">
                    {highlightMatch(item.subject || '（无主题）', searchQuery)}
                  </span>
                  {typeof item.threadCount === 'number' && item.threadCount > 1 ? (
                    <span className="fmail-list-thread-count" aria-label={`往来 ${item.threadCount} 封`}>
                      {item.threadCount} 封
                    </span>
                  ) : null}
                </div>
                <div className="fmail-list-row-head">
                  <span className="fmail-list-snippet">
                    {item.snippet ? highlightMatch(item.snippet, searchQuery) : ' '}
                  </span>
                  {(() => {
                    const badges: Array<{ key: string; label: string; tone?: 'ok' | 'warn' | 'danger' | 'quiet'; testId?: string }> = [];
                    if (item.spamState === 'spam') badges.push({ key: 'spam', label: '垃圾邮件', tone: 'danger' });
                    if (item.spamState === 'unknown') badges.push({ key: 'unknown', label: '未判级', tone: 'warn' });
                    if (item.triageState === 'archived') badges.push({ key: 'archived', label: '已归档', tone: 'quiet', testId: 'fmail-list-archived-badge' });
                    if (item.triageState === 'snoozed') badges.push({ key: 'snoozed', label: '已延后', tone: 'warn', testId: 'fmail-list-snoozed-badge' });
                    if (item.triageState === 'done') badges.push({ key: 'done', label: '已完成', tone: 'quiet' });
                    if (item.replied) badges.push({ key: 'replied', label: '已回复', tone: 'quiet' });
                    const shown = badges.slice(0, 2);
                    const overflow = badges.length - shown.length;
                    return (
                      <>
                        {isImportantPriority(item.priority) ? (
                          <span className="fmail-prio-badge" data-prio={item.priority}>{formatPriorityLabel(item.priority)}</span>
                        ) : null}
                        {shown.map((b) => (
                          <span key={b.key} className="fmail-badge" data-tone={b.tone === 'quiet' ? undefined : b.tone} data-quiet={b.tone === 'quiet' ? 'true' : undefined} data-testid={b.testId}>{b.label}</span>
                        ))}
                        {overflow > 0 ? <span className="fmail-badge" title={badges.slice(2).map((b) => b.label).join('、')}>+{overflow}</span> : null}
                      </>
                    );
                  })()}
                </div>
              </button>
                );
              })()}
              {showReadToggle ? (
                <button
                  type="button"
                  className="fmail-list-read-toggle"
                  aria-label={`${readActionLabel}：${item.subject || '（无主题）'}`}
                  title={readActionLabel}
                  tabIndex={item.id === tabbableId ? 0 : -1}
                  disabled={togglingRead}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleRead?.(item, !item.isRead);
                  }}
                >
                  {item.isRead ? <IconMailUnread size={13} /> : <IconMailRead size={13} />}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
    {selectedBatchIds.length > 0 && onBatchAction ? (
      <div className="fmail-batch-bar fmail-floating-island" role="status" data-testid="fmail-batch-bar">
        <span className="fmail-floating-island-count">已选 {selectedBatchIds.length} 封</span>
        <div className="fmail-batch-actions">
          {onSelectAllPage ? (
            <button type="button" className="fmail-btn fmail-btn-compact" disabled={batchBusy} onClick={onSelectAllPage}>
              {allPageSelected ? '取消全选' : (items.length > 50 ? '全选前 50 封' : '本页全选')}
            </button>
          ) : null}
          {supportsReadState ? (
            <>
              <button type="button" className="fmail-btn fmail-btn-compact" disabled={batchBusy} onClick={() => onBatchAction('mark_read')}>已读</button>
              <button type="button" className="fmail-btn fmail-btn-compact" disabled={batchBusy} onClick={() => onBatchAction('mark_unread')}>未读</button>
            </>
          ) : null}
          <button type="button" className="fmail-btn fmail-btn-compact" disabled={batchBusy} onClick={() => onBatchAction('triage_done')}>已完成</button>
          <button type="button" className="fmail-btn fmail-btn-compact" disabled={batchBusy} onClick={() => onBatchAction('triage_archive')}>归档</button>
          {onClearBatch ? (
            <button type="button" className="fmail-btn fmail-btn-compact" aria-label="清除选择" onClick={onClearBatch}>×</button>
          ) : null}
        </div>
      </div>
    ) : null}
    <div className="fmail-list-more">
      <span className="fmail-list-more-meta">
        {pagePrefix}
        <span data-testid="fmail-list-total-count">{totalLabel}</span>
      </span>
      {hasMore && onLoadMore ? (
        <button type="button" className="fmail-btn fmail-btn-compact" disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? '加载中…' : '加载更多'}
        </button>
      ) : null}
    </div>
      {fallbackMenu && onMenuAction ? (
        <div
          ref={fallbackMenuRef}
          className="fmail-context-menu"
          role="menu"
          aria-label="邮件操作菜单"
          data-testid="fmail-context-menu"
          style={{ left: `${fallbackMenu.x}px`, top: `${fallbackMenu.y}px` }}
        >
          {buildMailMessageMenuActions({
            item: fallbackMenu.item,
            readOnly,
            supportsReadState,
            dispatch: (actionId, targetItem) => {
              setFallbackMenu(null);
              onMenuAction(actionId, targetItem);
            },
          }).map((action: MailMenuAction) => (
            <React.Fragment key={action.id}>
              {action.separatorBefore ? <div className="fmail-context-menu-sep" role="separator" /> : null}
              {action.children ? (
                <div>
                  <button
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={fallbackMenu.expandedGroupId === action.id}
                    className="fmail-context-menu-item"
                    onClick={() => setFallbackMenu((prev) => (prev ? {
                      ...prev,
                      expandedGroupId: prev.expandedGroupId === action.id ? null : action.id,
                    } : null))}
                  >
                    <span>{action.label === '小原' ? <><IconSparkles size={13} /> 小原</> : action.label}</span>
                    <span className="fmail-context-menu-hint">▸</span>
                  </button>
                  {fallbackMenu.expandedGroupId === action.id ? (
                    <div className="fmail-context-menu-submenu" role="menu">
                      {action.children.map((child) => (
                        <button
                          key={child.id}
                          type="button"
                          role="menuitem"
                          className="fmail-context-menu-item"
                          onClick={() => child.run?.()}
                        >
                          <span>{child.label}</span>
                          {child.badge ? <span className="fmail-context-menu-badge">{child.badge}</span> : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  className="fmail-context-menu-item"
                  onClick={() => action.run?.()}
                >
                  <span>{action.label}</span>
                  {action.shortcutHint ? <span className="fmail-context-menu-hint">{action.shortcutHint}</span> : null}
                </button>
              )}
            </React.Fragment>
          ))}
        </div>
      ) : null}
    </>
  );
}
