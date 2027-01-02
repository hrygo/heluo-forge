import * as React from 'react';
import { resolveQuickOverlayLayout } from '@heluo/forge-ui/patterns';
import {
  IconBookRules,
  IconBriefing,
  IconClock,
  IconCompose,
  IconDrafts,
  IconFilter,
  IconInbox,
  IconMail,
  IconPaperclip,
  IconPin,
  IconRefresh,
  IconSearch,
  IconSparkles,
  IconSunFocus,
  IconTrackReceipt,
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

export interface QuickOverlayAnchorRect {
  left: number;
  bottom?: number;
  top?: number;
  maxHeight: number;
  placement: 'above' | 'below';
}

export interface QuickOverlayAnchorInput {
  anchorRect: { left: number; top: number; bottom: number; width: number; height: number } | null;
  viewportWidth: number;
  viewportHeight: number;
  containingBlockRect?: { left: number; top: number; width: number; height: number } | null;
  layoutMaxHeight: number;
  cardWidth?: number;
  previousPlacement?: 'above' | 'below';
}

function isQuickFixedContainingBlock(el: Element): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return false;
  const cs = window.getComputedStyle(el);
  if (!cs) return false;
  const hasTransform = Boolean(cs.transform && cs.transform !== 'none');
  const hasPerspective = Boolean(cs.perspective && cs.perspective !== 'none');
  const hasFilter = Boolean(cs.filter && cs.filter !== 'none');
  const hasBackdrop = Boolean(cs.backdropFilter && cs.backdropFilter !== 'none');
  const hasContain = Boolean(cs.contain && /\b(paint|layout|strict|content)\b/.test(cs.contain));
  const hasContentVis = Boolean(cs.contentVisibility && cs.contentVisibility === 'auto');
  const hasWillChange = Boolean(cs.willChange && /\b(transform|perspective|filter|backdrop-filter)\b/.test(cs.willChange));
  return hasTransform || hasPerspective || hasFilter || hasBackdrop || hasContain || hasContentVis || hasWillChange;
}

function findQuickFixedContainingBlock(el: Element | null): HTMLElement | null {
  if (!el || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function' || typeof document === 'undefined') {
    return null;
  }
  let anc = el.parentElement;
  while (anc && anc !== document.documentElement) {
    if (isQuickFixedContainingBlock(anc)) return anc;
    anc = anc.parentElement;
  }
  return null;
}

/**
 * Resolve the host chat composer frame containing the mail capsule so the
 * quick overlay left-aligns with the chat input box (matching dsh-mail),
 * falling back to the capsule element itself when no composer frame is found.
 */
export function measureQuickOverlayAnchorElementRect(
  capsuleEl: {
    getBoundingClientRect?: () => { left: number; top: number; bottom: number; width: number; height: number };
    parentElement?: {
      parentElement?: unknown;
      querySelector?: (selector: string) => unknown;
      getBoundingClientRect?: () => { left: number; top: number; bottom: number; width: number; height: number };
    } | null;
  } | null,
): { left: number; top: number; bottom: number; width: number; height: number } | null {
  if (!capsuleEl || typeof capsuleEl.getBoundingClientRect !== 'function') return null;
  const capsuleRect = capsuleEl.getBoundingClientRect();
  if (!capsuleRect || (capsuleRect.width === 0 && capsuleRect.height === 0)) return null;

  type AncestorLike = {
    parentElement?: AncestorLike | null;
    querySelector?: (selector: string) => unknown;
    getBoundingClientRect?: () => { left: number; top: number; bottom: number; width: number; height: number };
  };
  let curr = (capsuleEl.parentElement ?? null) as AncestorLike | null;
  let composerRect: { left: number; top: number; bottom: number; width: number; height: number } | null = null;
  let fallbackRect: { left: number; top: number; bottom: number; width: number; height: number } | null = null;
  for (let depth = 0; curr && depth < 8; depth += 1) {
    const hasEditor = typeof curr.querySelector === 'function'
      && Boolean(curr.querySelector('textarea, [contenteditable="true"], [role="textbox"]'));
    if (typeof curr.getBoundingClientRect === 'function') {
      const r = curr.getBoundingClientRect();
      if (r && r.width >= 260 && r.height >= 44 && r.height <= 460 && hasEditor) {
        composerRect = r;
        break;
      }
      if (!fallbackRect && r && r.width >= 320 && r.height >= 52 && r.height <= 340) {
        fallbackRect = r;
      }
    }
    curr = curr.parentElement ?? null;
  }
  return composerRect ?? fallbackRect ?? capsuleRect;
}

/**
 * Pure anchor geometry resolver for QuickOverlay (both unpinned & pinned):
 * - Offsets by the actual fixed containing block when ancestors establish one.
 * - Uses hysteresis on above/below flip so resizing or multiline composer growth never jitters.
 * - Clamps horizontal position cleanly inside the container with 12px breathing room.
 */
export function resolveQuickOverlayAnchorRect(input: QuickOverlayAnchorInput): QuickOverlayAnchorRect | null {
  const {
    anchorRect,
    viewportWidth,
    viewportHeight,
    containingBlockRect,
    layoutMaxHeight,
    cardWidth: requestedWidth,
    previousPlacement = 'above',
  } = input;
  if (viewportWidth <= 720 || !anchorRect) return null;
  if (anchorRect.width === 0 && anchorRect.height === 0) return null;

  const hasBlock = Boolean(containingBlockRect && (containingBlockRect.width > 0 || containingBlockRect.height > 0));
  const offsetX = hasBlock ? containingBlockRect!.left : 0;
  const offsetY = hasBlock ? containingBlockRect!.top : 0;
  const containerWidth = hasBlock ? containingBlockRect!.width : viewportWidth;
  const containerHeight = hasBlock ? containingBlockRect!.height : viewportHeight;

  const cardWidth = Math.min(requestedWidth ?? 520, Math.max(240, containerWidth - 24));
  const relLeft = anchorRect.left - offsetX;
  const relTop = anchorRect.top - offsetY;
  const relBottom = anchorRect.bottom - offsetY;
  const left = Math.max(12, Math.min(relLeft, Math.max(12, containerWidth - cardWidth - 12)));

  const spaceAbove = Math.max(0, relTop - 16);
  const spaceBelow = Math.max(0, containerHeight - relBottom - 16);

  // Hysteresis avoids flipping back and forth near the threshold.
  let placement: 'above' | 'below' = previousPlacement;
  if (previousPlacement === 'below') {
    if (spaceAbove >= 248 || spaceAbove >= spaceBelow + 48) placement = 'above';
  } else if (spaceAbove < 200 && spaceBelow > spaceAbove + 48) {
    placement = 'below';
  }

  if (placement === 'above') {
    return {
      left,
      bottom: Math.max(12, containerHeight - relTop + 8),
      maxHeight: Math.min(layoutMaxHeight, Math.max(200, spaceAbove)),
      placement,
    };
  }
  return {
    left,
    top: Math.max(12, relBottom + 8),
    maxHeight: Math.min(layoutMaxHeight, Math.max(200, spaceBelow)),
    placement,
  };
}

function sameAnchorRect(a: QuickOverlayAnchorRect | null, b: QuickOverlayAnchorRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.left === b.left
    && a.top === b.top
    && a.bottom === b.bottom
    && a.maxHeight === b.maxHeight
    && a.placement === b.placement;
}

const MAX_ITEMS_BY_TIER: Record<'normal' | 'compact' | 'minimal', number> = {
  normal: 8,
  compact: 5,
  minimal: 3,
};

const QUICK_PROMPTS: Array<{
  key: string;
  label: string;
  desc: string;
  prompt: string;
  kind: 'prompt' | 'handoff_selected';
  icon: 'focus' | 'clock' | 'receipt' | 'filter' | 'compose';
}> = [
  { key: '1', label: '梳理今日重点', desc: '汇总高优来信及待办要点', prompt: '请梳理我今天小原邮件的紧急与重要来信和待处理事项。', kind: 'prompt', icon: 'focus' },
  { key: '2', label: '24 小时未读', desc: '提炼近 24 小时风险与截止日期', prompt: '请读取小原邮件最近 24 小时的邮件晨报摘要并归纳风险与截止日。', kind: 'prompt', icon: 'clock' },
  { key: '3', label: '核对外发回执', desc: '查看待他人确认回复的外发派单', prompt: '请核对我小原邮件中等待他人回复的外发派单回执进度。', kind: 'prompt', icon: 'receipt' },
  { key: '4', label: '检索重要来信', desc: '快速筛选未处理的高优先级邮件', prompt: '请检索我小原邮件中的紧急与重要未处理邮件。', kind: 'prompt', icon: 'filter' },
  { key: '5', label: '帮我起草回复', desc: '附带选中邮件引用安全拟稿', prompt: '', kind: 'handoff_selected', icon: 'compose' },
];

function renderPromptIcon(icon: (typeof QUICK_PROMPTS)[number]['icon'], size = 12) {
  if (icon === 'focus') return <IconSunFocus size={size} />;
  if (icon === 'clock') return <IconClock size={size} />;
  if (icon === 'receipt') return <IconTrackReceipt size={size} />;
  if (icon === 'filter') return <IconFilter size={size} />;
  return <IconCompose size={size} />;
}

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
  const [rangeMode, setRangeMode] = React.useState<'all' | 'today' | '3d' | '7d'>('all');
  const [hasAttachmentOnly, setHasAttachmentOnly] = React.useState(false);
  const [p0ToOnly, setP0ToOnly] = React.useState(false);

  const layerRef = React.useRef<HTMLDivElement | null>(null);
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  const fetchAbortRef = React.useRef<AbortController | null>(null);
  const reqSeqRef = React.useRef(0);
  const prevPlacementRef = React.useRef<'above' | 'below'>('above');
  const [anchorState, setAnchorState] = React.useState<{ rect: QuickOverlayAnchorRect | null; resolved: boolean }>({
    rect: null,
    resolved: false,
  });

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
      setRangeMode('all');
      setHasAttachmentOnly(false);
      setP0ToOnly(false);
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

  const loadSummary = React.useCallback(async (
    q: string,
    filter: 'all' | 'unread' | 'urgent' = filterMode,
    range: 'all' | 'today' | '3d' | '7d' = rangeMode,
    hasAttach: boolean = hasAttachmentOnly,
    p0Only: boolean = p0ToOnly,
  ) => {
    if (!isConnected || snap.offline) return;
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorText('');
    try {
      const payload: Record<string, string | boolean> = {};
      if (q) payload.q = q;
      if (filter !== 'all') payload.filter = filter;
      if (range !== 'all') payload.range = range;
      if (hasAttach) payload.hasAttachment = true;
      if (p0Only) payload.p0ToOnly = true;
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
  }, [filterMode, hasAttachmentOnly, isConnected, p0ToOnly, rangeMode, snap.offline, store]);

  React.useEffect(() => {
    if (!visible || !isConnected || snap.offline) return undefined;
    void loadSummary(debouncedQuery, filterMode, rangeMode, hasAttachmentOnly, p0ToOnly);
    const intervalMs = (summary?.counts.activeJobs ?? 0) > 0 ? 5_000 : 60_000;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadSummary(debouncedQuery, filterMode, rangeMode, hasAttachmentOnly, p0ToOnly);
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
      fetchAbortRef.current?.abort();
    };
  }, [debouncedQuery, filterMode, hasAttachmentOnly, isConnected, loadSummary, p0ToOnly, rangeMode, snap.offline, summary?.counts.activeJobs, visible]);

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
  const hasLatestDraftBanner = Boolean(
    summary?.latestDraft && summary.latestDraft.draftId !== summary?.relayBanner?.draftId,
  );
  const bannerCount = (summary?.relayBanner ? 1 : 0) + (hasLatestDraftBanner ? 1 : 0);
  const layout = resolveQuickOverlayLayout(height, bannerCount);
  const presence = useAnimatedPresence(visible, { exitMs: 110, elementRef: layerRef });
  const visibleItems: QuickSummaryItem[] = (summary?.items ?? []).slice(0, MAX_ITEMS_BY_TIER[layout.tier]);

  // Anchor QuickOverlay directly above the composer capsule in BOTH unpinned and pinned modes.
  // Tracks resize, capturing scroll, transitionend/animationend, ancestor layout resizes, and fixed containing block offsets.
  useQuickIsoLayoutEffect(() => {
    if (!visible || typeof document === 'undefined' || typeof document.querySelector !== 'function') {
      prevPlacementRef.current = 'above';
      setAnchorState({ rect: null, resolved: false });
      return undefined;
    }
    let rafId: number | null = null;
    const updateAnchor = () => {
      const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280;
      const vh = viewportHeight ?? (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 760);
      const anchorEl = document.querySelector('[data-fmail-capsule-anchor="true"]') as HTMLElement | null;
      const anchorRect = measureQuickOverlayAnchorElementRect(anchorEl);
      const fixedBlock = layerRef.current ? findQuickFixedContainingBlock(layerRef.current) : null;
      const containingBlockRect = fixedBlock && typeof fixedBlock.getBoundingClientRect === 'function'
        ? fixedBlock.getBoundingClientRect()
        : null;
      const next = resolveQuickOverlayAnchorRect({
        anchorRect,
        viewportWidth: vw,
        viewportHeight: vh,
        containingBlockRect,
        layoutMaxHeight: layout.maxHeight,
        cardWidth: Math.min(520, Math.max(240, vw - 24)),
        previousPlacement: prevPlacementRef.current,
      });
      if (next) prevPlacementRef.current = next.placement;
      setAnchorState((prev) => {
        if (prev.resolved && sameAnchorRect(prev.rect, next)) return prev;
        return { rect: next, resolved: true };
      });
    };
    const scheduleUpdate = () => {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        if (rafId !== null) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          updateAnchor();
        });
      } else {
        updateAnchor();
      }
    };
    updateAnchor();
    const cleanups: Array<() => void> = [];
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', scheduleUpdate);
      window.addEventListener('scroll', scheduleUpdate, true);
      cleanups.push(() => {
        window.removeEventListener('resize', scheduleUpdate);
        window.removeEventListener('scroll', scheduleUpdate, true);
      });
    }
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('transitionend', scheduleUpdate, true);
      document.addEventListener('animationend', scheduleUpdate, true);
      cleanups.push(() => {
        document.removeEventListener('transitionend', scheduleUpdate, true);
        document.removeEventListener('animationend', scheduleUpdate, true);
      });
    }
    const anchorEl = document.querySelector('[data-fmail-capsule-anchor="true"]') as HTMLElement | null;
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(scheduleUpdate);
      const observed = new Set<Element>();
      const tryObserve = (node: Element | null) => {
        if (node && !observed.has(node)) {
          observed.add(node);
          ro.observe(node);
        }
      };
      tryObserve(anchorEl);
      tryObserve(cardRef.current);
      tryObserve(document.documentElement);
      let anc = anchorEl?.parentElement ?? null;
      let depth = 0;
      while (anc && depth < 8) {
        tryObserve(anc);
        anc = anc.parentElement;
        depth += 1;
      }
      const fixedBlock = layerRef.current ? findQuickFixedContainingBlock(layerRef.current) : null;
      tryObserve(fixedBlock);
      if (observed.size > 0) {
        cleanups.push(() => ro.disconnect());
      } else {
        ro.disconnect();
      }
    }
    return () => {
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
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
    if (typeof store.openRightPane === 'function') {
      store.openRightPane({ mode: 'read', messageId: item.id, folderId: item.folderId });
    } else {
      store.requestNavigation?.({ view: 'mail', folderId: item.folderId, messageId: item.id });
      store.openMailPanel?.();
    }
    if (!pinned) store.setQuickOverlayOpen?.(false);
  }, [pinned, store]);

  const openReplyInline = React.useCallback((item: QuickSummaryItem) => {
    store.setLinkedContext?.({
      messageId: item.id,
      folderId: item.folderId,
      subject: item.subject,
      spamState: 'clean',
      fromEmail: item.from?.email ?? null,
    });
    if (typeof store.openRightPane === 'function') {
      store.openRightPane({ mode: 'reply', messageId: item.id, folderId: item.folderId });
    } else {
      store.requestNavigation?.({ view: 'mail', composeReplyMessageId: item.id });
      store.openMailPanel?.();
    }
    if (!pinned) store.setQuickOverlayOpen?.(false);
  }, [pinned, store]);

  const continueLatestDraft = React.useCallback((draftId: string, subject: string) => {
    if (typeof store.openRightPane === 'function') {
      store.openRightPane({ mode: 'compose', draftId, subject });
    } else {
      store.requestNavigation?.({ view: 'mail', draftId });
      store.openMailPanel?.();
    }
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

  const handoffItem = React.useCallback(async (target: QuickSummaryItem, forceNewSession = false) => {
    setActionNote('');
    setActionTarget(null);
    setHandoffDraftText('');
    const res = await store.apiFetch<{
      prompt: string;
      shortPrompt?: string;
      reference?: { source: string; ref: string; label: string; appearance?: 'session' | 'file' | 'folder'; clipboardText?: string };
    }>(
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
      const handoffPayload = {
        prompt: res.data.prompt,
        ...(res.data.shortPrompt ? { shortPrompt: res.data.shortPrompt } : {}),
        ...(res.data.reference ? { reference: res.data.reference } : {}),
      };
      const outcome = typeof store.handoffToSession === 'function'
        ? await store.handoffToSession({
          ...handoffPayload,
          messageId: target.id,
          ...(target.folderId ? { folderId: target.folderId } : {}),
          subject: target.subject || '（无主题）',
          spamState: 'clean',
          guidanceText: '已附带邮件引用并填入提问草稿 · 请确认后发送',
          mode: 'read',
          ...(forceNewSession ? { forceNewSession: true, sessionPolicy: 'new' as const } : {}),
        })
        : await store.handoffToChatDraft?.(handoffPayload) ?? 'unavailable';
      setActionNote(
        outcome === 'embedded'
          ? '已在右侧小原对话附带邮件引用并填入草稿（不自动发送）'
          : outcome === 'session'
            ? '已在新对话附带邮件引用并填入草稿（不自动发送）'
            : outcome === 'draft'
              ? '已附带邮件引用并填入对话草稿（不自动发送）'
              : outcome === 'clipboard'
                ? '已复制邮件引用提示语到剪贴板，可前往主对话粘贴'
                : '当前未能直接填入对话，请复制下方引用提示语后前往主对话粘贴',
      );
      if (outcome !== 'draft' && outcome !== 'session' && outcome !== 'embedded') setHandoffDraftText(res.data.prompt);
      if ((outcome === 'draft' || outcome === 'session' || outcome === 'embedded') && !pinned) store.setQuickOverlayOpen?.(false);
    } else if (res.code === 'DLP_CONFIRM_REQUIRED') {
      setActionTarget(target);
      setActionNote('正文命中敏感确认规则，请前往小原邮件工作台人工确认');
    } else if (res.code === 'DLP_BLOCKED') {
      setActionNote('正文命中安全阻断规则，已拒绝交接');
    } else {
      setActionNote('安全交接失败或策略不可用，请前往工作台处理');
    }
  }, [pinned, store]);

  const runQuickPrompt = React.useCallback(async (card: (typeof QUICK_PROMPTS)[number], forceNewSession = false) => {
    setActionNote('');
    setActionTarget(null);
    setHandoffDraftText('');
    if (card.kind === 'prompt') {
      const outcome = typeof store.handoffToSession === 'function'
        ? await store.handoffToSession({
          prompt: card.prompt,
          shortPrompt: card.prompt,
          source: 'quick-overlay',
          ...(forceNewSession ? { forceNewSession: true, sessionPolicy: 'new' as const } : {}),
        })
        : (await store.handoffToChatDraft?.(card.prompt) ?? 'unavailable');
      const okEmbedded = outcome === 'embedded' || outcome === 'session';
      setActionNote(
        okEmbedded
          ? '已在小原伴读栏中填入建议提问，确认后发送'
          : outcome === 'draft'
            ? '已填入主对话输入框，确认后发送'
            : outcome === 'clipboard'
              ? '已复制提问到剪贴板，可点击下方按钮前往主对话粘贴'
              : '当前未能直接填入主对话输入框，请复制下方内容后前往主对话提问',
      );
      if (!okEmbedded && outcome !== 'draft') setHandoffDraftText(card.prompt);
      if ((okEmbedded || outcome === 'draft') && !pinned) store.setQuickOverlayOpen?.(false);
      return;
    }
    const target = visibleItems[selectedIndex];
    if (!target) {
      setActionNote('请先选择一封邮件后再执行安全交接');
      return;
    }
    await handoffItem(target, forceNewSession);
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
        event.preventDefault();
        event.stopPropagation();
        if (query.trim() !== '') {
          setQuery('');
          return;
        }
        if (filterMode !== 'all' || rangeMode !== 'all' || hasAttachmentOnly || p0ToOnly) {
          setFilterMode('all');
          setRangeMode('all');
          setHasAttachmentOnly(false);
          setP0ToOnly(false);
          return;
        }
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
  }, [debouncedQuery, filterMode, hasAttachmentOnly, isConnected, loadSummary, openItem, p0ToOnly, pinned, query, rangeMode, runQuickPrompt, selectedIndex, store, togglePinned, triggerDockAction, visible, visibleItems]);

  if (!presence.mounted) return null;

  const anchorPos = anchorState.rect;
  // Derive effective density tier from the actual available anchor card height
  // (e.g., centered composer on DSH empty "新对话" screen has ~330px spaceAbove even at 1280x800).
  const effectiveTier: 'normal' | 'compact' | 'minimal' = pinned
    ? 'normal'
    : (anchorPos && anchorPos.maxHeight <= 310
      ? 'minimal'
      : (anchorPos && anchorPos.maxHeight <= 460 && layout.tier === 'normal'
        ? 'compact'
        : layout.tier));
  const isMinimal = effectiveTier === 'minimal';
  const isCompact = effectiveTier === 'compact';
  const showMailZone = pinned || (isMinimal ? minimalTab === 'mail' : true);
  const showPromptZone = !pinned && (isMinimal ? minimalTab === 'prompts' : true);
  const showExpandedPrompts = !pinned && isMinimal && minimalTab === 'prompts';
  const scopeRangeLabel = rangeMode === 'today' ? '今日' : rangeMode === '3d' ? '近 3 天' : rangeMode === '7d' ? '本周' : filterMode === 'unread' ? '未读' : '全部';
  const scopeFilterLabel = p0ToOnly ? '主送' : hasAttachmentOnly ? '含附件' : filterMode === 'urgent' ? '高优' : '全部';
  const unreadClean = summary?.counts.inboxUnread ?? summary?.counts.unreadClean ?? 0;
  const activeDrafts = summary?.counts.activeDrafts ?? 0;
  const priorityUnread = summary?.counts.priorityUnread ?? 0;
  const outstandingCommitments = summary?.counts.outstandingCommitments ?? 0;
  const openTodos = summary?.counts.openTodos ?? 0;
  const pendingConfirmations = summary?.counts.pendingConfirmations ?? 0;
  const hasAnyMetric = unreadClean > 0 || activeDrafts > 0 || priorityUnread > 0 || outstandingCommitments > 0 || openTodos > 0 || pendingConfirmations > 0;
  const hasActiveFilters = filterMode !== 'all' || rangeMode !== 'all' || hasAttachmentOnly || p0ToOnly;
  const isSyncing = Boolean(loading || snap.syncInFlight || snap.bootstrap?.sync?.inFlight);
  const liveStatusTone = snap.offline ? 'idle' : (!isConnected ? 'warn' : (isSyncing ? 'accent' : 'ok'));
  const liveStatusText = snap.offline ? '离线只读' : (!isConnected ? '需验证' : (isSyncing ? '同步中' : '刚刚同步'));
  const totalAvailableItems = summary?.totalMatching ?? summary?.items?.length ?? 0;
  const vwNow = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280;
  const awaitingAnchorMeasurement = typeof document !== 'undefined'
    && typeof document.querySelector === 'function'
    && vwNow > 720
    && !anchorState.resolved;
  const cardStyle: React.CSSProperties = anchorPos
    ? {
        position: 'fixed',
        left: `${anchorPos.left}px`,
        ...(typeof anchorPos.top === 'number'
          ? { top: `${anchorPos.top}px` }
          : { bottom: `${anchorPos.bottom ?? 12}px` }),
        maxHeight: `${anchorPos.maxHeight}px`,
      }
    : (awaitingAnchorMeasurement
      ? { maxHeight: `${layout.maxHeight}px`, visibility: 'hidden', pointerEvents: 'none' }
      : { maxHeight: `${layout.maxHeight}px` });

  return (
    <div
      ref={layerRef}
      className="fmail-quick-overlay-layer"
      data-pinned={pinned ? 'true' : 'false'}
      data-tier={effectiveTier}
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
        {/* Zone 1: Single-row macOS-style header with inline metrics + Pin / Refresh / Close */}
        <div className="fmail-quick-overlay-head">
          <div className="fmail-quick-head-left">
            <h3 className="fmail-quick-overlay-title"><IconMail size={14} /><span>小原邮件速览</span></h3>
            <span className="fmail-quick-live-status" data-tone={liveStatusTone}>
              <span className="fmail-capsule-dot" data-tone={liveStatusTone} aria-hidden="true" />
              <span>{liveStatusText}</span>
            </span>
            {pinned ? (
              <span className="fmail-quick-pinned-badge">已固定</span>
            ) : null}
          </div>
          <div className="fmail-quick-overlay-tools">
            <button
              type="button"
              className="fmail-quick-btn fmail-quick-btn-ghost fmail-quick-pin-btn"
              data-active={pinned ? 'true' : 'false'}
              aria-pressed={pinned}
              aria-label={pinned ? '取消固定速览' : '固定展开速览'}
              title={pinned ? '已固定展开（P 取消）' : '固定展开（P）'}
              onClick={togglePinned}
            >
              <IconPin size={13} />
              <span>{pinned ? '取消固定' : '固定展开'}</span>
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

        {!pinned && isConnected && summary && hasAnyMetric ? (
          <div className="fmail-quick-metrics-bar">
            <div className="fmail-quick-metrics" aria-label="实时指标">
              {unreadClean > 0 ? (
                <span className="fmail-capsule-badge" title={`收件箱未读 ${unreadClean} 封`} aria-label={`收件箱未读 ${unreadClean} 封`}>
                  未读 {unreadClean}
                </span>
              ) : null}
              {priorityUnread > 0 ? (
                <span className="fmail-capsule-badge fmail-capsule-badge-danger">重点 {priorityUnread}</span>
              ) : null}
              {activeDrafts > 0 ? (
                <span className="fmail-capsule-badge" data-tone="draft">草稿 {activeDrafts}</span>
              ) : null}
              {openTodos > 0 ? (
                <span className="fmail-capsule-badge">待办 {openTodos}</span>
              ) : null}
              {outstandingCommitments > 0 ? (
                <span className="fmail-capsule-badge" data-tone="draft">待回执 {outstandingCommitments}</span>
              ) : null}
              {pendingConfirmations > 0 ? (
                <span className="fmail-capsule-badge fmail-capsule-badge-danger">待确认 {pendingConfirmations}</span>
              ) : null}
            </div>
            <span className="fmail-quick-esc-hint">Esc 返回上一级</span>
          </div>
        ) : null}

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
                <span className="fmail-quick-relay-text">{summary.relayBanner.label}</span>
                <button
                  type="button"
                  className="fmail-quick-btn"
                  onClick={() => {
                    if (summary.relayBanner?.kind === 'confirmation' && summary.relayBanner?.draftId) {
                      continueLatestDraft(summary.relayBanner.draftId, summary.latestDraft?.subject || '');
                      return;
                    }
                    if (summary.relayBanner?.kind === 'job') {
                      store.requestNavigation?.({ view: 'mail', openDrafts: true });
                    } else {
                      store.requestNavigation?.({ view: 'mail', draftId: summary.relayBanner?.draftId });
                    }
                    store.openMailPanel?.();
                    if (!pinned) store.setQuickOverlayOpen?.(false);
                  }}
                >
                  {summary.relayBanner.kind === 'confirmation' && summary.relayBanner.draftId ? '原地继续' : '前往处理'}
                </button>
              </div>
            ) : null}

            {hasLatestDraftBanner && summary?.latestDraft ? (
              <div className="fmail-quick-relay" role="status" data-testid="fmail-quick-latest-draft">
                <span className="fmail-quick-relay-text">
                  待继续草稿：{summary.latestDraft.toSummary ? `${summary.latestDraft.toSummary} · ` : ''}{summary.latestDraft.subject || '（无主题）'}
                </span>
                <button
                  type="button"
                  className="fmail-quick-btn"
                  onClick={() => continueLatestDraft(summary.latestDraft!.draftId, summary.latestDraft!.subject)}
                >
                  原地继续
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

            {/* Zone 2A: Spotlight search + single-row segmented scope bar + aligned focus mail list */}
            {showMailZone ? (
              <div className="fmail-quick-zone-mail">
                {!pinned ? (
                  <div className="fmail-quick-search-wrap">
                    <span className="fmail-quick-search-icon" aria-hidden="true"><IconSearch size={13} /></span>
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
                ) : null}
                <div className="fmail-quick-scope-bar" aria-label="速览筛选">
                  <div className="fmail-quick-segmented" role="tablist" aria-label="范围与未读筛选">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filterMode === 'all' && rangeMode === 'all' && !hasAttachmentOnly && !p0ToOnly}
                      className="fmail-quick-seg-btn"
                      data-active={filterMode === 'all' && rangeMode === 'all' && !hasAttachmentOnly && !p0ToOnly ? 'true' : 'false'}
                      onClick={() => {
                        setFilterMode('all');
                        setRangeMode('all');
                        setHasAttachmentOnly(false);
                        setP0ToOnly(false);
                      }}
                    >
                      全部
                    </button>
                    <button
                      type="button"
                      className="fmail-quick-seg-btn"
                      aria-pressed={rangeMode === 'today'}
                      data-active={rangeMode === 'today' ? 'true' : 'false'}
                      onClick={() => setRangeMode((prev) => (prev === 'today' ? 'all' : 'today'))}
                    >
                      今日
                    </button>
                    <button
                      type="button"
                      className="fmail-quick-seg-btn"
                      aria-pressed={rangeMode === '3d'}
                      data-active={rangeMode === '3d' ? 'true' : 'false'}
                      onClick={() => setRangeMode((prev) => (prev === '3d' ? 'all' : '3d'))}
                    >
                      近 3 天
                    </button>
                    <button
                      type="button"
                      className="fmail-quick-seg-btn"
                      aria-pressed={rangeMode === '7d'}
                      data-active={rangeMode === '7d' ? 'true' : 'false'}
                      onClick={() => setRangeMode((prev) => (prev === '7d' ? 'all' : '7d'))}
                    >
                      本周
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={filterMode === 'unread'}
                      className="fmail-quick-seg-btn"
                      data-active={filterMode === 'unread' ? 'true' : 'false'}
                      onClick={() => setFilterMode((prev) => (prev === 'unread' ? 'all' : 'unread'))}
                    >
                      未读{unreadClean > 0 ? ` ${unreadClean}` : ''}
                    </button>
                  </div>
                  {!isMinimal ? (
                    <div className="fmail-quick-scope-right">
                      <div className="fmail-quick-segmented" aria-label="优先级与附件筛选">
                        <button
                          type="button"
                          className="fmail-quick-seg-btn"
                          aria-pressed={filterMode === 'urgent'}
                          data-active={filterMode === 'urgent' ? 'true' : 'false'}
                          onClick={() => setFilterMode((prev) => (prev === 'urgent' ? 'all' : 'urgent'))}
                        >
                          高优
                        </button>
                        <button
                          type="button"
                          className="fmail-quick-seg-btn"
                          aria-pressed={p0ToOnly}
                          data-active={p0ToOnly ? 'true' : 'false'}
                          onClick={() => setP0ToOnly((prev) => !prev)}
                        >
                          主送
                        </button>
                        <button
                          type="button"
                          className="fmail-quick-seg-btn"
                          aria-pressed={hasAttachmentOnly}
                          data-active={hasAttachmentOnly ? 'true' : 'false'}
                          onClick={() => setHasAttachmentOnly((prev) => !prev)}
                        >
                          含附件
                        </button>
                      </div>
                      {hasActiveFilters ? (
                        <button
                          type="button"
                          className="fmail-quick-headline-link"
                          onClick={() => {
                            setFilterMode('all');
                            setRangeMode('all');
                            setHasAttachmentOnly(false);
                            setP0ToOnly(false);
                          }}
                        >
                          重置
                        </button>
                      ) : null}
                      {pinned ? <span className="fmail-quick-sync-note">与工作台同步</span> : null}
                    </div>
                  ) : null}
                </div>
                {!pinned ? (
                  <div className="fmail-quick-headline" data-testid="fmail-quick-headline">
                    <span className="fmail-quick-headline-text" title={summary?.briefingHeadline || '待处理焦点邮件'}>
                      {summary?.briefingHeadline || '待处理焦点邮件'}
                    </span>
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
                        <li
                          key={item.id}
                          className="fmail-quick-item-row"
                          data-selected={idx === selectedIndex ? 'true' : 'false'}
                        >
                          <button
                            type="button"
                            className="fmail-quick-item"
                            data-unread={item.isRead ? 'false' : 'true'}
                            data-selected={idx === selectedIndex ? 'true' : 'false'}
                            onClick={() => openItem(item)}
                          >
                            <span className="fmail-quick-unread-slot" aria-hidden="true">
                              {!item.isRead ? <span className="fmail-quick-unread-dot" /> : null}
                            </span>
                            {item.priority === 'P0' || item.priority === 'P1' ? (
                              <span className="fmail-quick-prio" data-prio={item.priority}>{formatPriorityLabel(item.priority)}</span>
                            ) : null}
                            {item.hasAttachment ? (
                              <span className="fmail-quick-attach-icon" role="img" aria-label="含附件" title="含附件">
                                <IconPaperclip size={12} />
                              </span>
                            ) : null}
                            <span className="fmail-quick-item-sender" title={senderLabel}>{senderLabel}</span>
                            <span className="fmail-quick-item-subject" title={item.subject || '（无主题）'}>
                              {item.subject || '（无主题）'}
                            </span>
                            {item.direction === 'outbound' ? (
                              <span className="fmail-quick-replied">已发送</span>
                            ) : null}
                            {item.replied ? <span className="fmail-quick-replied">已回复</span> : null}
                            <span className="fmail-quick-item-time">{formatTime(item.receivedAt)}</span>
                          </button>
                          {isConnected ? (
                            <span className="fmail-quick-item-actions">
                              <button
                                type="button"
                                className="fmail-quick-item-handoff"
                                aria-label="问小原 · 总结或拟稿"
                                title="问小原 · 总结或拟稿"
                                onClick={(event) => {
                                  event?.stopPropagation?.();
                                  void handoffItem(item, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey));
                                }}
                              >
                                <IconSparkles size={11} />
                                <span>小原</span>
                              </button>
                              <button
                                type="button"
                                className="fmail-quick-item-reply"
                                aria-label="起草回复"
                                title="在右侧栏起草回复"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  openReplyInline(item);
                                }}
                              >
                                <IconCompose size={11} />
                                <span>拟稿</span>
                              </button>
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}

            {/* Zone 2B: Balanced 1 + 2x2 Bento quick-action grid (zero orphan pill wrapping) */}
            {showPromptZone ? (
              showExpandedPrompts ? (
                <div className="fmail-quick-prompt-grid" aria-label="快捷指令面板">
                  {QUICK_PROMPTS.map((card) => (
                    <button
                      key={card.key}
                      type="button"
                      className="fmail-quick-prompt-card"
                      onClick={(event) => void runQuickPrompt(card, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                    >
                      <span className="fmail-quick-prompt-card-icon" aria-hidden="true">
                        {renderPromptIcon(card.icon, 14)}
                      </span>
                      <span className="fmail-quick-prompt-card-body">
                        <span className="fmail-quick-prompt-card-title">{card.label}</span>
                        <span className="fmail-quick-prompt-card-desc">{card.desc}</span>
                      </span>
                      <kbd className="fmail-quick-kbd">{card.key}</kbd>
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
              ) : isCompact ? (
                <div className="fmail-quick-bento-wrap" aria-label="快捷提问与安全交接">
                  <div className="fmail-quick-bento-compact-row">
                    {QUICK_PROMPTS.map((card) => (
                      <button
                        key={card.key}
                        type="button"
                        className="fmail-quick-bento-card fmail-quick-bento-chip"
                        title={card.desc}
                        onClick={(event) => void runQuickPrompt(card, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                      >
                        <span className="fmail-quick-prompt-card-icon fmail-quick-bento-icon" aria-hidden="true">
                          {renderPromptIcon(card.icon, 12)}
                        </span>
                        <span className="fmail-quick-bento-title">{card.label}</span>
                        <kbd className="fmail-quick-kbd">{card.key}</kbd>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="fmail-quick-bento-wrap" aria-label="快捷提问与安全交接">
                  <div className="fmail-quick-bento-grid">
                    {QUICK_PROMPTS.map((card, index) => (
                      <button
                        key={card.key}
                        type="button"
                        className={index === 0 ? 'fmail-quick-bento-card fmail-quick-bento-card-hero' : 'fmail-quick-bento-card'}
                        onClick={(event) => void runQuickPrompt(card, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                      >
                        <span className="fmail-quick-prompt-card-icon fmail-quick-bento-icon" aria-hidden="true">
                          {renderPromptIcon(card.icon, 13)}
                        </span>
                        <span className="fmail-quick-bento-body">
                          <span className="fmail-quick-bento-title-row">
                            <span className="fmail-quick-bento-title">{card.label}</span>
                            {index === 0 ? (
                              <span className="fmail-quick-bento-scope">{scopeRangeLabel} · {scopeFilterLabel}</span>
                            ) : null}
                          </span>
                          {!isCompact ? <span className="fmail-quick-bento-desc">{card.desc}</span> : null}
                        </span>
                        <kbd className="fmail-quick-kbd">{card.key}</kbd>
                      </button>
                    ))}
                  </div>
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
              )
            ) : null}

            {/* Zone 3: Pinned footer or 5-view native Dock */}
            {pinned ? (
              <footer className="fmail-quick-pinned-footer">
                <span className="fmail-quick-density-meta">
                  {TIER_LABELS[layout.tier]} · 当前展示 {visibleItems.length} / {totalAvailableItems} 封
                </span>
                <div className="fmail-quick-overlay-tools">
                  <button
                    type="button"
                    className="fmail-quick-headline-link"
                    onClick={() => {
                      store.toggleRightPane?.();
                    }}
                  >
                    原地展开右侧工作台
                  </button>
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
                </div>
              </footer>
            ) : (
              <div className="fmail-quick-dock-wrap">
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
                {!isCompact ? (
                  <div className="fmail-quick-dock-pane-link">
                    <span>不离开当前对话</span>
                    <button
                      type="button"
                      className="fmail-quick-headline-link"
                      onClick={() => {
                        store.toggleRightPane?.();
                        store.setQuickOverlayOpen?.(false);
                      }}
                    >
                      原地展开右侧工作台
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
