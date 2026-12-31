import * as React from 'react';
import { resolveQuickOverlayLayout } from '@heluo/forge-ui/patterns';
import {
  IconBookRules,
  IconBriefing,
  IconCompose,
  IconDrafts,
  IconInbox,
  IconMail,
  IconPaperclip,
  IconPin,
  IconRefresh,
  IconX,
} from './icons.tsx';
import { MailAuthOnboardingCard } from './MailAuthOnboardingCard.tsx';
import { formatPriorityLabel } from './priority-labels.ts';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { resolveMailAccess, type MailSharedStore, type QuickSummaryItem, type QuickSummarySnapshot } from './types.ts';

const QUICK_FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const useQuickIsoLayoutEffect = typeof window !== 'undefined' && typeof React.useLayoutEffect === 'function'
  ? React.useLayoutEffect
  : React.useEffect;

export interface QuickOverlayProps {
  store: MailSharedStore;
  viewportHeight?: number;
}

const MAX_ITEMS_BY_TIER: Record<'normal' | 'compact' | 'minimal', number> = {
  normal: 8,
  compact: 5,
  minimal: 3,
};

const QUICK_PROMPTS: Array<{ key: string; label: string; prompt: string; kind: 'prompt' | 'handoff_selected' }> = [
  { key: '1', label: '梳理今日重点', prompt: '请梳理我今天小原邮件的紧急与重要来信和待处理事项。', kind: 'prompt' },
  { key: '2', label: '24 小时未读', prompt: '请读取小原邮件最近 24 小时的邮件晨报摘要并归纳风险与截止日。', kind: 'prompt' },
  { key: '3', label: '核对外发回执', prompt: '请核对我小原邮件中等待他人回复的外发派单回执进度。', kind: 'prompt' },
  { key: '4', label: '检索重要来信', prompt: '请检索我小原邮件中的紧急与重要未处理邮件。', kind: 'prompt' },
  { key: '5', label: '帮我起草回复', prompt: '', kind: 'handoff_selected' },
];

const TIER_LABELS: Record<'normal' | 'compact' | 'minimal', string> = {
  normal: '常规密度',
  compact: '紧凑密度',
  minimal: '极简密度',
};

function formatTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const date = new Date(ts);
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear()
    && date.getMonth() === yesterday.getMonth()
    && date.getDate() === yesterday.getDate()
  ) {
    return '昨天';
  }
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
}

function avatarInitial(name: string): string {
  const clean = name.trim();
  return clean ? [...clean][0].toUpperCase() : '?';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

/**
 * 3-zone native quick overlay (`shell.overlay`, order 80):
 * - Zone 1: header metrics + Pin (P) + Refresh (R) + Close (Esc)
 * - Zone 2A: briefingHeadline strip + search + metadata-only list (zero snippet/body, ABS-05)
 * - Zone 2B: 5 quick-action prompt cards (keys 1-5; card 5 runs DLP-checked handoff-draft)
 * - Zone 3: 5-view native Dock (O/C/D/A/K)
 * Strictly fail-closed on uninitialized `/bootstrap`, `iamDenied`, and `legacyConflict`.
 */
export function QuickOverlay({ store, viewportHeight }: QuickOverlayProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [pinned, setPinned] = React.useState(false);
  const [filterMode, setFilterMode] = React.useState<'all' | 'unread' | 'urgent'>('all');
  const [windowHeight, setWindowHeight] = React.useState(() => (
    typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 760
  ));
  const [query, setQuery] = React.useState('');
  const [debouncedQuery, setDebouncedQuery] = React.useState('');
  const [summary, setSummary] = React.useState<QuickSummarySnapshot | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const [actionNote, setActionNote] = React.useState('');
  const [actionTarget, setActionTarget] = React.useState<QuickSummaryItem | null>(null);
  const [handoffDraftText, setHandoffDraftText] = React.useState('');
  const [selectedIndex, setSelectedIndex] = React.useState(0);
  const [minimalTab, setMinimalTab] = React.useState<'mail' | 'prompts'>('mail');

  const layerRef = React.useRef<HTMLDivElement | null>(null);
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  const fetchAbortRef = React.useRef<AbortController | null>(null);
  const reqSeqRef = React.useRef(0);
  const [anchorPos, setAnchorPos] = React.useState<{ left: number; bottom?: number; top?: number; maxHeight: number } | null>(null);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const conflictDetected = snap.bootstrap?.legacyConflict?.detected === true;
  const open = Boolean(snap.quickOverlayOpen);
  const visible = open && snap.initialized && snap.bootstrap !== null && !conflictDetected && !snap.iamDenied;
  const access = resolveMailAccess(snap);
  const isConnected = access.isConnected;
  const accountId = access.accountId;
  const prevAccountIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    const accountSwitched = prevAccountIdRef.current !== null && prevAccountIdRef.current !== accountId;
    prevAccountIdRef.current = accountId;
    if (!isConnected || accountSwitched) {
      setSummary(null);
      setQuery('');
      setDebouncedQuery('');
      setFilterMode('all');
      setErrorText('');
      setActionNote('');
      setActionTarget(null);
      setHandoffDraftText('');
    }
    if (!visible) {
      fetchAbortRef.current?.abort();
      fetchAbortRef.current = null;
      setActionNote('');
      setHandoffDraftText('');
      if ((snap.iamDenied || conflictDetected) && open) {
        store.setQuickOverlayOpen?.(false);
      }
    }
  }, [accountId, conflictDetected, isConnected, open, snap.iamDenied, store, visible]);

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

  const loadSummary = React.useCallback(async (q: string, filter: 'all' | 'unread' | 'urgent' = filterMode) => {
    if (!isConnected || snap.offline) return;
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorText('');
    try {
      const payload: Record<string, string> = {};
      if (q) payload.q = q;
      if (filter !== 'all') payload.filter = filter;
      const res = await store.apiFetch<QuickSummarySnapshot>('/quick-summary', {
        method: 'POST',
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (controller.signal.aborted || seq !== reqSeqRef.current) return;
      if (res.ok) {
        setSummary(res.data);
        setSelectedIndex(0);
        // Never overwrite the global sidebar unread badge from quick overlay summary.
        store.setActiveDraftCount?.(res.data.counts.activeDrafts);
        store.setSummaryCounts?.({
          priorityUnreadCount: res.data.counts.priorityUnread ?? 0,
          outstandingCommitmentsCount: res.data.counts.outstandingCommitments ?? 0,
          relayBanner: res.data.relayBanner ?? null,
        });
      } else {
        setErrorText('暂时无法获取邮件速览');
      }
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [filterMode, isConnected, snap.offline, store]);

  React.useEffect(() => {
    if (!visible || !isConnected || snap.offline) return undefined;
    void loadSummary(debouncedQuery, filterMode);
    const intervalMs = (summary?.counts.activeJobs ?? 0) > 0 ? 5_000 : 60_000;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadSummary(debouncedQuery, filterMode);
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
      fetchAbortRef.current?.abort();
    };
  }, [debouncedQuery, filterMode, isConnected, loadSummary, snap.offline, summary?.counts.activeJobs, visible]);

  React.useEffect(() => {
    if (viewportHeight !== undefined || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return undefined;
    }
    const onResize = () => {
      if (Number.isFinite(window.innerHeight)) setWindowHeight(window.innerHeight);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [viewportHeight]);

  const height = viewportHeight ?? windowHeight;
  const bannerCount = summary?.relayBanner ? 1 : 0;
  const layout = resolveQuickOverlayLayout(height, bannerCount);
  const presence = useAnimatedPresence(visible, { exitMs: 110, elementRef: layerRef });
  const visibleItems: QuickSummaryItem[] = (summary?.items ?? []).slice(0, MAX_ITEMS_BY_TIER[layout.tier]);

  // Anchor QuickOverlay directly above the composer capsule on desktop viewports so it never overlaps the host left sidebar.
  useQuickIsoLayoutEffect(() => {
    if (!visible || typeof document === 'undefined' || typeof document.querySelector !== 'function') {
      setAnchorPos(null);
      return undefined;
    }
    const updateAnchor = () => {
      const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280;
      const vh = viewportHeight ?? (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 760);
      if (vw <= 720) {
        setAnchorPos(null);
        return;
      }
      const anchorEl = document.querySelector('[data-fmail-capsule-anchor="true"]') as HTMLElement | null;
      if (!anchorEl || typeof anchorEl.getBoundingClientRect !== 'function') {
        setAnchorPos(null);
        return;
      }
      const rect = anchorEl.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        setAnchorPos(null);
        return;
      }
      const cardWidth = Math.min(440, vw - 24);
      const left = Math.max(12, Math.min(rect.left, Math.max(12, vw - cardWidth - 12)));
      const spaceAbove = rect.top - 24;
      const spaceBelow = vh - rect.bottom - 24;
      if (spaceAbove >= 260 || spaceAbove >= spaceBelow) {
        const bottom = Math.max(12, vh - rect.top + 8);
        setAnchorPos({ left, bottom, maxHeight: Math.min(layout.maxHeight, Math.max(220, spaceAbove)) });
      } else {
        const top = Math.max(12, rect.bottom + 8);
        setAnchorPos({ left, top, maxHeight: Math.min(layout.maxHeight, Math.max(220, spaceBelow)) });
      }
    };
    updateAnchor();
    const cleanups: Array<() => void> = [];
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', updateAnchor);
      cleanups.push(() => window.removeEventListener('resize', updateAnchor));
    }
    const anchorEl = document.querySelector('[data-fmail-capsule-anchor="true"]') as HTMLElement | null;
    if (anchorEl && typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(updateAnchor);
      ro.observe(anchorEl);
      cleanups.push(() => ro.disconnect());
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, [layout.maxHeight, viewportHeight, visible]);

  // Move focus into non-pinned QuickOverlay and restore previous focus when closed.
  React.useEffect(() => {
    if (!visible || pinned || typeof document === 'undefined') return undefined;
    const previous = typeof HTMLElement === 'function' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const initial = searchRef.current ?? cardRef.current;
    initial?.focus?.();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, [pinned, visible]);

  const openItem = React.useCallback((item: QuickSummaryItem) => {
    store.requestNavigation?.({ view: 'mail', folderId: item.folderId, messageId: item.id });
    store.openMailPanel?.();
    if (!pinned) store.setQuickOverlayOpen?.(false);
  }, [pinned, store]);

  const triggerDockAction = React.useCallback((key: 'O' | 'C' | 'D' | 'A' | 'K') => {
    if (key === 'O') {
      store.requestNavigation?.({ view: 'mail' });
    } else if (key === 'C') {
      store.requestNavigation?.({ view: 'mail', openComposeNew: true });
    } else if (key === 'D') {
      store.requestNavigation?.({ view: 'mail', openDrafts: true });
    } else if (key === 'A') {
      store.requestNavigation?.({ view: 'today', openBriefing: true });
    } else {
      store.requestNavigation?.({ view: 'knowledge' });
    }
    store.openMailPanel?.();
    if (!pinned) store.setQuickOverlayOpen?.(false);
  }, [pinned, store]);

  const copyHandoffText = React.useCallback(async (text: string) => {
    if (!text) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        setActionNote('已复制到剪贴板，请前往主对话粘贴');
        return;
      } catch {
        // Fall through to manual copy notice.
      }
    }
    setActionNote('当前无法访问剪贴板，请选中下方文本手动复制');
  }, []);

  const handoffItem = React.useCallback(async (target: QuickSummaryItem) => {
    setActionNote('');
    setActionTarget(null);
    setHandoffDraftText('');
    const res = await store.apiFetch<{ prompt: string }>(
      `/messages/${encodeURIComponent(target.id)}/handoff-draft`,
      {
        method: 'POST',
        body: JSON.stringify({
          confirmDlp: false,
          intent: '请帮我分析这封邮件的关键信息、风险点与建议回复要点，并起草一封得体的回复。',
        }),
      },
    );
    if (res.ok) {
      const outcome = typeof store.handoffToSession === 'function'
        ? await store.handoffToSession({
          prompt: res.data.prompt,
          messageId: target.id,
          ...(target.folderId ? { folderId: target.folderId } : {}),
          subject: target.subject || '（无主题）',
          spamState: 'clean',
          guidanceText: '已将脱敏邮件上下文填入对话草稿 · 请确认后发送',
          mode: 'read',
        })
        : await store.handoffToChatDraft?.(res.data.prompt) ?? 'unavailable';
      setActionNote(
        outcome === 'session'
          ? '已在新对话填入脱敏草稿（仅草稿，不自动发送）'
          : outcome === 'draft'
            ? '已将脱敏文本填入对话草稿（仅草稿，不自动发送）'
            : outcome === 'clipboard'
              ? '已复制脱敏交接稿到剪贴板，可前往主对话粘贴'
              : '当前未能直接填入对话，请复制下方脱敏文本后前往主对话粘贴',
      );
      if (outcome !== 'draft' && outcome !== 'session') setHandoffDraftText(res.data.prompt);
      if ((outcome === 'draft' || outcome === 'session') && !pinned) store.setQuickOverlayOpen?.(false);
    } else if (res.code === 'DLP_CONFIRM_REQUIRED') {
      setActionTarget(target);
      setActionNote('正文命中敏感确认规则，请前往小原邮件工作台人工确认');
    } else if (res.code === 'DLP_BLOCKED') {
      setActionNote('正文命中安全阻断规则，已拒绝交接');
    } else {
      setActionNote('安全交接失败或策略不可用，请前往工作台处理');
    }
  }, [pinned, store]);

  const runQuickPrompt = React.useCallback(async (card: (typeof QUICK_PROMPTS)[number]) => {
    setActionNote('');
    setActionTarget(null);
    setHandoffDraftText('');
    if (card.kind === 'prompt') {
      const outcome = await store.handoffToChatDraft?.(card.prompt) ?? 'unavailable';
      setActionNote(
        outcome === 'draft'
          ? '已填入主对话输入框，确认后发送'
          : outcome === 'clipboard'
            ? '已复制提问到剪贴板，可点击下方按钮前往主对话粘贴'
            : '当前未能直接填入主对话输入框，请复制下方内容后前往主对话提问',
      );
      if (outcome !== 'draft') setHandoffDraftText(card.prompt);
      if (outcome === 'draft' && !pinned) store.setQuickOverlayOpen?.(false);
      return;
    }
    const target = visibleItems[selectedIndex];
    if (!target) {
      setActionNote('请先选择一封邮件后再执行安全交接');
      return;
    }
    await handoffItem(target);
  }, [handoffItem, pinned, selectedIndex, store, visibleItems]);

  const togglePinned = React.useCallback(() => {
    setPinned((prev) => {
      const next = !prev;
      if (next) {
        setQuery('');
        setDebouncedQuery('');
      }
      return next;
    });
  }, []);

  // Expanded-only scoped keydown handler (zero permanent global hotkey).
  React.useEffect(() => {
    if (!visible || typeof document === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') return;
      const insideCard = Boolean(cardRef.current && event.target && typeof cardRef.current.contains === 'function' && cardRef.current.contains(event.target as Node));
      if (pinned && !insideCard) return;
      if (!insideCard && isEditableTarget(event.target)) return;

      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        store.requestNavigation?.({ view: 'mail', openGlobalSearch: true });
        store.openMailPanel?.();
        if (!pinned) store.setQuickOverlayOpen?.(false);
        return;
      }

      if (event.key === 'Escape') {
        if (query.trim() !== '') {
          event.preventDefault();
          event.stopPropagation();
          setQuery('');
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        store.setQuickOverlayOpen?.(false);
        return;
      }
      if (event.key === 'Tab' && !pinned && cardRef.current && typeof cardRef.current.querySelectorAll === 'function') {
        const focusable = Array.from(cardRef.current.querySelectorAll<HTMLElement>(QUICK_FOCUSABLE_SELECTOR));
        if (focusable.length === 0) {
          event.preventDefault();
          cardRef.current.focus?.();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const current = document.activeElement as Node | null;
        if (event.shiftKey && (current === first || !cardRef.current.contains(current))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (current === last || !cardRef.current.contains(current))) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (!pinned && ((event.key === '/' && !isEditableTarget(event.target)) || ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'f' && insideCard))) {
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
      if (event.key === 'Enter' && visibleItems[selectedIndex] && insideCard) {
        const isSearchTarget = event.target === searchRef.current;
        const tag = (event.target as { tagName?: string } | null)?.tagName?.toUpperCase() ?? '';
        if (!isSearchTarget && (tag === 'BUTTON' || tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || tag === 'A')) return;
        event.preventDefault();
        openItem(visibleItems[selectedIndex]);
        return;
      }
      if (isEditableTarget(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const lower = event.key.toLowerCase();
      if (lower === 'p') {
        event.preventDefault();
        togglePinned();
      } else if (lower === 'r') {
        event.preventDefault();
        void loadSummary(debouncedQuery);
      } else if (!pinned && isConnected && ['1', '2', '3', '4', '5'].includes(event.key)) {
        const card = QUICK_PROMPTS[Number(event.key) - 1];
        if (card) {
          event.preventDefault();
          void runQuickPrompt(card);
        }
      } else if (isConnected && lower === 'o') {
        event.preventDefault();
        triggerDockAction('O');
      } else if (isConnected && lower === 'c') {
        event.preventDefault();
        triggerDockAction('C');
      } else if (isConnected && lower === 'd') {
        event.preventDefault();
        triggerDockAction('D');
      } else if (isConnected && lower === 'a') {
        event.preventDefault();
        triggerDockAction('A');
      } else if (isConnected && lower === 'k') {
        event.preventDefault();
        triggerDockAction('K');
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [debouncedQuery, isConnected, loadSummary, openItem, pinned, query, runQuickPrompt, selectedIndex, store, togglePinned, triggerDockAction, visible, visibleItems]);

  if (!presence.mounted) return null;

  const isMinimal = layout.tier === 'minimal';
  const showMailZone = !isMinimal || pinned || minimalTab === 'mail';
  const showPromptZone = !isMinimal || minimalTab === 'prompts';
  const unreadClean = summary?.counts.inboxUnread ?? summary?.counts.unreadClean ?? 0;
  const activeDrafts = summary?.counts.activeDrafts ?? 0;
  const priorityUnread = summary?.counts.priorityUnread ?? 0;
  const outstandingCommitments = summary?.counts.outstandingCommitments ?? 0;
  const totalAvailableItems = summary?.totalMatching ?? summary?.items?.length ?? 0;
  const cardStyle: React.CSSProperties = pinned
    ? { maxHeight: `${layout.maxHeight}px` }
    : (anchorPos
      ? {
          position: 'fixed',
          left: `${anchorPos.left}px`,
          ...(typeof anchorPos.top === 'number'
            ? { top: `${anchorPos.top}px` }
            : { bottom: `${anchorPos.bottom ?? 12}px` }),
          maxHeight: `${anchorPos.maxHeight}px`,
        }
      : { maxHeight: `${layout.maxHeight}px` });

  return (
    <div
      ref={layerRef}
      className="fmail-quick-overlay-layer"
      data-pinned={pinned ? 'true' : 'false'}
      data-tier={layout.tier}
      data-motion={presence.phase}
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
        data-motion={presence.phase}
        role="dialog"
        aria-modal={pinned ? 'false' : 'true'}
        aria-label="小原邮件速览"
        tabIndex={-1}
        style={cardStyle}
      >
        {/* Zone 1: Header + live metrics + Pin / Refresh / Close */}
        <div className="fmail-quick-overlay-head">
          <div className="fmail-quick-head-left">
            <h3 className="fmail-quick-overlay-title"><IconMail size={14} /><span>小原邮件速览</span></h3>
            {pinned ? (
              <span className="fmail-quick-pinned-badge">已固定右侧</span>
            ) : null}
            {!pinned && isConnected && summary && (unreadClean > 0 || activeDrafts > 0 || priorityUnread > 0 || outstandingCommitments > 0) ? (
              <div className="fmail-quick-metrics" aria-label="实时指标">
                {unreadClean > 0 ? (
                  <span className="fmail-capsule-badge" title={`收件箱未读 ${unreadClean} 封`} aria-label={`收件箱未读 ${unreadClean} 封`}>
                    未读 {unreadClean}
                  </span>
                ) : null}
                {activeDrafts > 0 ? (
                  <span className="fmail-capsule-badge" data-tone="draft">草稿 {activeDrafts}</span>
                ) : null}
                {priorityUnread > 0 ? (
                  <span className="fmail-capsule-badge fmail-capsule-badge-danger">重点 {priorityUnread}</span>
                ) : null}
                {outstandingCommitments > 0 ? (
                  <span className="fmail-capsule-badge" data-tone="draft">待回执 {outstandingCommitments}</span>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="fmail-quick-overlay-tools">
            <button
              type="button"
              className="fmail-quick-btn fmail-quick-pin-btn"
              data-active={pinned ? 'true' : 'false'}
              aria-pressed={pinned}
              aria-label={pinned ? '取消固定速览' : '固定速览'}
              title={pinned ? '已固定右侧（P 取消）' : '固定右侧（P）'}
              onClick={togglePinned}
            >
              <IconPin size={13} />
              <span>{pinned ? '取消固定' : '固定'}</span>
            </button>
            {isConnected ? (
              <button
                type="button"
                className="fmail-quick-btn fmail-quick-btn-icon"
                aria-label="刷新速览"
                title={loading ? '正在刷新…' : '刷新速览（R）'}
                disabled={loading}
                aria-busy={loading || undefined}
                onClick={() => void loadSummary(debouncedQuery)}
              >
                <IconRefresh size={13} className={loading ? 'fmail-icon-spin' : undefined} />
              </button>
            ) : null}
            <button
              type="button"
              className="fmail-quick-btn fmail-quick-btn-icon"
              aria-label="收起速览"
              title="收起（Esc）"
              onClick={() => store.setQuickOverlayOpen?.(false)}
            >
              <IconX size={13} />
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
            {summary?.relayBanner ? (
              <div className="fmail-quick-relay" role="status">
                <span>{summary.relayBanner.label}</span>
                <button
                  type="button"
                  className="fmail-quick-btn"
                  onClick={() => {
                    if (summary.relayBanner?.kind === 'job') {
                      store.requestNavigation?.({ view: 'mail', openDrafts: true });
                    } else {
                      store.requestNavigation?.({ view: 'mail', draftId: summary.relayBanner?.draftId });
                    }
                    store.openMailPanel?.();
                    if (!pinned) store.setQuickOverlayOpen?.(false);
                  }}
                >
                  前往处理
                </button>
              </div>
            ) : null}

            {isMinimal && !pinned ? (
              <div className="fmail-quick-minimal-tabs" role="tablist" aria-label="紧凑模式视图切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={minimalTab === 'mail'}
                  className="fmail-quick-btn"
                  data-active={minimalTab === 'mail' ? 'true' : 'false'}
                  onClick={() => setMinimalTab('mail')}
                >
                  邮件
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={minimalTab === 'prompts'}
                  className="fmail-quick-btn"
                  data-active={minimalTab === 'prompts' ? 'true' : 'false'}
                  onClick={() => setMinimalTab('prompts')}
                >
                  快捷提问
                </button>
              </div>
            ) : null}

            {/* Zone 2A: briefingHeadline + filter/search + metadata-only email list */}
            {showMailZone ? (
              <div className="fmail-quick-zone-mail">
                <div className="fmail-quick-filter-bar" role="tablist" aria-label="速览筛选">
                  <div className="fmail-quick-filter-pills">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filterMode === 'all'}
                      className="fmail-quick-filter-pill"
                      data-active={filterMode === 'all' ? 'true' : 'false'}
                      onClick={() => setFilterMode('all')}
                    >
                      全部
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filterMode === 'unread'}
                      className="fmail-quick-filter-pill"
                      data-active={filterMode === 'unread' ? 'true' : 'false'}
                      onClick={() => setFilterMode('unread')}
                    >
                      未读{unreadClean > 0 ? ` ${unreadClean}` : ''}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filterMode === 'urgent'}
                      className="fmail-quick-filter-pill"
                      data-active={filterMode === 'urgent' ? 'true' : 'false'}
                      onClick={() => setFilterMode('urgent')}
                    >
                      紧急
                    </button>
                  </div>
                  {pinned ? <span className="fmail-quick-sync-note">与工作台同步</span> : null}
                </div>
                {!pinned ? (
                  <>
                    {summary?.briefingHeadline ? (
                      <div className="fmail-quick-headline" data-testid="fmail-quick-headline">
                        <span className="fmail-quick-headline-text">{summary.briefingHeadline}</span>
                        <button
                          type="button"
                          className="fmail-quick-headline-link"
                          onClick={() => {
                            store.requestNavigation?.({ view: 'mail' });
                            store.openMailPanel?.();
                            store.setQuickOverlayOpen?.(false);
                          }}
                        >
                          进工作台 ↗
                        </button>
                      </div>
                    ) : null}
                    <div className="fmail-quick-search-wrap">
                      <input
                        ref={searchRef}
                        type="search"
                        className="fmail-quick-search"
                        aria-label="搜索邮件主题或发件人"
                        placeholder="搜索发件人或主题…"
                        value={query}
                        maxLength={64}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      {query.trim().length === 0 ? (
                        <kbd className="fmail-quick-kbd fmail-quick-search-kbd">⇧⌘F</kbd>
                      ) : null}
                    </div>
                  </>
                ) : null}

                {errorText ? (
                  <div className="fmail-quick-empty" role="alert">{errorText}</div>
                ) : loading && visibleItems.length === 0 ? (
                  <div className="fmail-quick-empty">正在加载邮件速览…</div>
                ) : visibleItems.length === 0 ? (
                  <div className="fmail-quick-empty">{query.trim() ? '未找到匹配邮件' : '暂无可展示邮件'}</div>
                ) : (
                  <ul className="fmail-quick-list" role="list">
                    {visibleItems.map((item, idx) => {
                      const senderLabel = item.direction === 'outbound'
                        ? `致：${item.toSummary || '收件人'}`
                        : (item.from.name || item.from.email || '未知发件人');
                      return (
                        <li key={item.id} className="fmail-quick-item-row">
                          <button
                            type="button"
                            className="fmail-quick-item"
                            data-unread={item.isRead ? 'false' : 'true'}
                            data-selected={idx === selectedIndex ? 'true' : 'false'}
                            onClick={() => openItem(item)}
                          >
                            <span className="fmail-quick-avatar" aria-hidden="true">
                              {avatarInitial(item.direction === 'outbound' ? (item.toSummary || '收') : (item.from.name || item.from.email || '邮'))}
                            </span>
                            <span className="fmail-quick-item-content">
                              <span className="fmail-quick-item-head">
                                <span className="fmail-quick-item-subject">{item.subject || '（无主题）'}</span>
                                <span className="fmail-quick-item-time">{formatTime(item.receivedAt)}</span>
                              </span>
                              <span className="fmail-quick-item-sub">
                                <span className="fmail-quick-item-sender">
                                  {item.hasAttachment ? (
                                    <span className="fmail-quick-attach-icon" role="img" aria-label="含附件" title="含附件">
                                      <IconPaperclip size={16} />
                                    </span>
                                  ) : null}
                                  <span>{senderLabel}</span>
                                  {item.direction === 'outbound' ? (
                                    <span className="fmail-quick-replied">已发送</span>
                                  ) : null}
                                  {item.priority === 'P0' || item.priority === 'P1' ? (
                                    <span className="fmail-quick-prio" data-prio={item.priority}>· {formatPriorityLabel(item.priority)}</span>
                                  ) : null}
                                  {item.replied ? <span className="fmail-quick-replied">已回复</span> : null}
                                </span>
                              </span>
                            </span>
                          </button>
                          {isConnected ? (
                            <button
                              type="button"
                              className="fmail-quick-item-handoff"
                              aria-label="交给小原"
                              title="交给小原"
                              onClick={(event) => {
                                event.stopPropagation();
                                void handoffItem(item);
                              }}
                            >
                              ✦
                            </button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}

            {/* Zone 2B: 5 quick-action prompt cards (hidden in compact pinned rail) */}
            {!pinned && showPromptZone ? (
              <div className="fmail-quick-prompts" aria-label="快捷提问与安全交接">
                {QUICK_PROMPTS.map((card) => (
                  <button
                    key={card.key}
                    type="button"
                    className="fmail-quick-prompt-btn"
                    onClick={() => void runQuickPrompt(card)}
                  >
                    <span>{card.label}</span>
                  </button>
                ))}
                {actionNote ? (
                  <div className="fmail-quick-action-note" role="status">
                    <span>{actionNote}</span>
                    {actionTarget ? (
                      <div className="fmail-quick-handoff-actions">
                        <button
                          type="button"
                          className="fmail-quick-btn"
                          onClick={() => {
                            openItem(actionTarget);
                            setActionTarget(null);
                          }}
                        >
                          前往工作台确认
                        </button>
                      </div>
                    ) : null}
                    {handoffDraftText ? (
                      <div className="fmail-quick-handoff-box" data-testid="fmail-quick-handoff-fallback">
                        <textarea
                          readOnly
                          className="fmail-quick-handoff-text"
                          aria-label="待复制提问内容"
                          value={handoffDraftText}
                          onFocus={(e) => e.currentTarget.select?.()}
                        />
                        <div className="fmail-quick-handoff-actions">
                          <button type="button" className="fmail-quick-btn" onClick={() => void copyHandoffText(handoffDraftText)}>
                            复制文本
                          </button>
                          <button
                            type="button"
                            className="fmail-quick-btn"
                            onClick={() => {
                              store.openChatView?.();
                              if (!pinned) store.setQuickOverlayOpen?.(false);
                            }}
                          >
                            前往主对话
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Zone 3: Pinned footer or 5-view native Dock */}
            {pinned ? (
              <footer className="fmail-quick-pinned-footer">
                <span className="fmail-quick-density-meta">
                  {TIER_LABELS[layout.tier]} · 当前展示 {visibleItems.length} / {totalAvailableItems} 封
                </span>
                <button
                  type="button"
                  className="fmail-quick-headline-link"
                  onClick={() => {
                    store.requestNavigation?.({ view: 'mail' });
                    store.openMailPanel?.();
                  }}
                >
                  打开工作台 ↗
                </button>
              </footer>
            ) : (
              <nav className="fmail-quick-dock" aria-label="邮件工作台快捷导航">
                <button type="button" className="fmail-quick-dock-btn" title="收发箱（O）" onClick={() => triggerDockAction('O')}>
                  <IconInbox size={16} /><span>收发箱</span>
                </button>
                <button type="button" className="fmail-quick-dock-btn" title="写邮件（C）" onClick={() => triggerDockAction('C')}>
                  <IconCompose size={16} /><span>写邮件</span>
                </button>
                <button type="button" className="fmail-quick-dock-btn" title="草稿（D）" onClick={() => triggerDockAction('D')}>
                  <IconDrafts size={16} /><span>草稿</span>
                </button>
                <button type="button" className="fmail-quick-dock-btn" title="晨报（A）" onClick={() => triggerDockAction('A')}>
                  <IconBriefing size={16} /><span>晨报</span>
                </button>
                <button type="button" className="fmail-quick-dock-btn" title="知识（K）" onClick={() => triggerDockAction('K')}>
                  <IconBookRules size={16} /><span>知识</span>
                </button>
              </nav>
            )}
          </>
        )}
      </div>
    </div>
  );
}
