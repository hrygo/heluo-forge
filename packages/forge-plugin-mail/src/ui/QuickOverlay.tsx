import * as React from 'react';
import { resolveQuickOverlayLayout } from '@heluo/forge-ui/patterns';
import { MailAuthOnboardingCard } from './MailAuthOnboardingCard.tsx';
import { type MailSharedStore, type QuickSummaryItem, type QuickSummarySnapshot } from './types.ts';

export interface QuickOverlayProps {
  store: MailSharedStore;
  viewportHeight?: number;
}

const MAX_ITEMS_BY_TIER: Record<'normal' | 'compact' | 'minimal', number> = {
  normal: 8,
  compact: 5,
  minimal: 3,
};

function formatTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

/**
 * Non-blocking Stage 1.5 quick overlay (`shell.overlay`, order 80).
 * Strictly fail-closed on uninitialized `/bootstrap`, `iamDenied`, and `legacyConflict`.
 */
export function QuickOverlay({ store, viewportHeight }: QuickOverlayProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [pinned, setPinned] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [debouncedQuery, setDebouncedQuery] = React.useState('');
  const [summary, setSummary] = React.useState<QuickSummarySnapshot | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const [selectedIndex, setSelectedIndex] = React.useState(0);

  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  const fetchAbortRef = React.useRef<AbortController | null>(null);
  const reqSeqRef = React.useRef(0);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const conflictDetected = snap.bootstrap?.legacyConflict?.detected === true;
  const open = Boolean(snap.quickOverlayOpen);
  const visible = open && snap.initialized && snap.bootstrap !== null && !conflictDetected && !snap.iamDenied;
  const isConnected = snap.bootstrap?.auth.state === 'connected';

  // Reset state immediately on sign-out / conflict / close.
  React.useEffect(() => {
    if (!visible) {
      fetchAbortRef.current?.abort();
      fetchAbortRef.current = null;
      if (snap.iamDenied || conflictDetected) {
        setSummary(null);
        setQuery('');
        setDebouncedQuery('');
        setErrorText('');
        if (open) store.setQuickOverlayOpen?.(false);
      }
    }
  }, [conflictDetected, open, snap.iamDenied, store, visible]);

  React.useEffect(() => {
    if (!visible) return undefined;
    const trimmed = query.trim();
    if (trimmed === '') {
      setDebouncedQuery('');
      return undefined;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), 250);
    return () => window.clearTimeout(timer);
  }, [query, visible]);

  const loadSummary = React.useCallback(async (q: string) => {
    if (!isConnected || snap.offline) return;
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<QuickSummarySnapshot>('/quick-summary', {
        method: 'POST',
        body: JSON.stringify(q ? { q } : {}),
        signal: controller.signal,
      });
      if (controller.signal.aborted || seq !== reqSeqRef.current) return;
      if (res.ok) {
        setSummary(res.data);
        setSelectedIndex(0);
        store.setUnreadCount?.(res.data.counts.unreadClean);
        store.setActiveDraftCount?.(res.data.counts.activeDrafts);
      } else {
        setErrorText('暂时无法获取邮件速览');
      }
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [isConnected, snap.offline, store]);

  React.useEffect(() => {
    if (!visible || !isConnected || snap.offline) return undefined;
    void loadSummary(debouncedQuery);
    const intervalMs = (summary?.counts.activeJobs ?? 0) > 0 ? 5_000 : 60_000;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadSummary(debouncedQuery);
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
      fetchAbortRef.current?.abort();
    };
  }, [debouncedQuery, isConnected, loadSummary, snap.offline, summary?.counts.activeJobs, visible]);

  const height = viewportHeight ?? (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 760);
  const bannerCount = summary?.relayBanner ? 1 : 0;
  const layout = resolveQuickOverlayLayout(height, bannerCount);
  const visibleItems: QuickSummaryItem[] = (summary?.items ?? []).slice(0, MAX_ITEMS_BY_TIER[layout.tier]);

  const openItem = React.useCallback((item: QuickSummaryItem) => {
    store.requestNavigation?.({ view: 'mail', folderId: item.folderId, messageId: item.id });
    store.openMailPanel?.();
    if (!pinned) store.setQuickOverlayOpen?.(false);
  }, [pinned, store]);

  // Expanded-only scoped keydown handler (zero permanent global hotkey).
  React.useEffect(() => {
    if (!visible || typeof document === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') return;
      const insideCard = Boolean(cardRef.current && event.target && typeof cardRef.current.contains === 'function' && cardRef.current.contains(event.target as Node));
      if (!insideCard && isEditableTarget(event.target)) return;

      if (event.key === 'Escape') {
        if (query.trim() !== '') {
          event.preventDefault();
          setQuery('');
          return;
        }
        if (pinned && !insideCard) return;
        event.preventDefault();
        store.setQuickOverlayOpen?.(false);
        return;
      }
      if ((event.key === '/' && !isEditableTarget(event.target)) || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f' && insideCard)) {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (event.key === 'ArrowDown' && visibleItems.length > 0 && (insideCard || !isEditableTarget(event.target))) {
        event.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % visibleItems.length);
        return;
      }
      if (event.key === 'ArrowUp' && visibleItems.length > 0 && (insideCard || !isEditableTarget(event.target))) {
        event.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + visibleItems.length) % visibleItems.length);
        return;
      }
      if (event.key === 'Enter' && visibleItems[selectedIndex] && insideCard && event.target !== searchRef.current) {
        event.preventDefault();
        openItem(visibleItems[selectedIndex]);
        return;
      }
      if (!isEditableTarget(event.target) && event.key.toLowerCase() === 'p') {
        event.preventDefault();
        setPinned((prev) => !prev);
        return;
      }
      if (!isEditableTarget(event.target) && event.key.toLowerCase() === 'r') {
        event.preventDefault();
        void loadSummary(debouncedQuery);
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [debouncedQuery, loadSummary, openItem, pinned, query, selectedIndex, store, visible, visibleItems]);

  if (!visible) return null;

  return (
    <div
      className="fmail-quick-overlay-layer"
      data-pinned={pinned ? 'true' : 'false'}
      data-tier={layout.tier}
      data-testid="fmail-quick-overlay"
      onClick={(event) => {
        if (!pinned && event.target === event.currentTarget) {
          store.setQuickOverlayOpen?.(false);
        }
      }}
    >
      <div
        ref={cardRef}
        className="fmail-quick-overlay-card"
        role="dialog"
        aria-modal={pinned ? 'false' : 'true'}
        aria-label="小原邮件速览"
        style={{ maxHeight: `${layout.maxHeight}px` }}
      >
        <div className="fmail-quick-overlay-head">
          <h3 className="fmail-quick-overlay-title">小原邮件速览</h3>
          <div className="fmail-quick-overlay-tools">
            <button
              type="button"
              className="fmail-quick-btn"
              data-active={pinned ? 'true' : 'false'}
              aria-pressed={pinned}
              onClick={() => setPinned((prev) => !prev)}
            >
              {pinned ? '已固定' : '固定'}
            </button>
            <button
              type="button"
              className="fmail-quick-btn"
              onClick={() => {
                store.openMailPanel?.();
                if (!pinned) store.setQuickOverlayOpen?.(false);
              }}
            >
              打开面板
            </button>
            <button
              type="button"
              className="fmail-quick-btn"
              onClick={() => store.setQuickOverlayOpen?.(false)}
            >
              收起
            </button>
          </div>
        </div>

        {!isConnected ? (
          <div className="fmail-quick-empty">
            <MailAuthOnboardingCard
              store={store}
              compact
              meta={{
                reason: snap.bootstrap?.auth.reason,
                email: snap.bootstrap?.auth.email ?? null,
              }}
              onConnectedContinue={() => {
                if (!pinned) store.setQuickOverlayOpen?.(false);
              }}
            />
          </div>
        ) : (
          <>
            <div className="fmail-quick-search-wrap">
              <input
                ref={searchRef}
                type="search"
                className="fmail-quick-search"
                aria-label="搜索邮件主题或发件人"
                placeholder="筛选主题或发件人（/）"
                value={query}
                maxLength={64}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>

            {summary?.relayBanner ? (
              <div className="fmail-quick-relay" role="status">
                <span>{summary.relayBanner.label}</span>
                <button
                  type="button"
                  className="fmail-quick-btn"
                  onClick={() => {
                    store.requestNavigation?.({ view: 'mail', draftId: summary.relayBanner?.draftId });
                    store.openMailPanel?.();
                    if (!pinned) store.setQuickOverlayOpen?.(false);
                  }}
                >
                  前往处理
                </button>
              </div>
            ) : null}

            {errorText ? (
              <div className="fmail-quick-empty" role="alert">{errorText}</div>
            ) : loading && visibleItems.length === 0 ? (
              <div className="fmail-quick-empty">正在加载邮件速览…</div>
            ) : visibleItems.length === 0 ? (
              <div className="fmail-quick-empty">{query.trim() ? '未找到匹配邮件' : '暂无可展示邮件'}</div>
            ) : (
              <ul className="fmail-quick-list" role="list">
                {visibleItems.map((item, idx) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="fmail-quick-item"
                      data-unread={item.isRead ? 'false' : 'true'}
                      data-selected={idx === selectedIndex ? 'true' : 'false'}
                      onClick={() => openItem(item)}
                    >
                      <span className="fmail-quick-item-head">
                        <span>{item.from.name || item.from.email || '未知发件人'}</span>
                        <span>{formatTime(item.receivedAt)}</span>
                      </span>
                      <span className="fmail-quick-item-subject">{item.subject || '（无主题）'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
