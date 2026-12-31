import * as React from 'react';

export type HostTheme = 'light' | 'dark';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Ownership-safe single `<style>` injection keyed by `data-plugin-css`.
 * Returns a disposer only when this invocation created the tag, preventing
 * co-mounted instances from removing a stylesheet they do not own.
 */
export function injectPluginStyles(
  pluginId: string,
  styleKey: string,
  cssText: string,
): (() => void) | null {
  if (typeof document === 'undefined' || !document.head) return null;
  const existing = typeof document.querySelector === 'function'
    ? document.querySelector(`style[data-plugin-css="${styleKey}"]`)
    : null;
  if (existing) return null;
  const style = document.createElement('style');
  style.dataset.plugin = pluginId;
  style.dataset.pluginCss = styleKey;
  style.textContent = cssText;
  document.head.appendChild(style);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    style.remove?.();
  };
}

export function detectHostTheme(): HostTheme {
  if (typeof document === 'undefined') return 'light';
  const body = document.body;
  if (body && typeof body.hasAttribute === 'function' && body.hasAttribute('data-ds-dark-theme')) {
    return 'dark';
  }
  const hasExplicitHostTheme = Boolean(document.documentElement?.dataset?.dsThemeSource);
  if (!hasExplicitHostTheme && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    if (window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
  }
  return 'light';
}

export function useHostTheme(): HostTheme {
  const [theme, setTheme] = React.useState<HostTheme>(() => detectHostTheme());

  React.useEffect(() => {
    const sync = () => {
      setTheme((prev) => {
        const next = detectHostTheme();
        return prev === next ? prev : next;
      });
    };
    sync();

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.body) {
      observer = new MutationObserver(sync);
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ['data-ds-dark-theme'],
      });
    }

    const mq = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
    if (mq) {
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', sync);
      else if (typeof (mq as { addListener?: (fn: () => void) => void }).addListener === 'function') {
        (mq as { addListener: (fn: () => void) => void }).addListener(sync);
      }
    }

    return () => {
      observer?.disconnect();
      if (mq) {
        if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', sync);
        else if (typeof (mq as { removeListener?: (fn: () => void) => void }).removeListener === 'function') {
          (mq as { removeListener: (fn: () => void) => void }).removeListener(sync);
        }
      }
    };
  }, []);

  return theme;
}

export function isImeEvent(
  event: { isComposing?: boolean; keyCode?: number; nativeEvent?: { isComposing?: boolean; keyCode?: number } } | null | undefined,
): boolean {
  if (!event) return false;
  return Boolean(event.isComposing)
    || event.keyCode === 229
    || Boolean(event.nativeEvent?.isComposing)
    || event.nativeEvent?.keyCode === 229;
}

/**
 * Modal focus containment: move focus in (honoring `initialFocusRef` or
 * `[data-modal-autofocus]` per CORP-DSH-DESIGN-043 §4.1), trap Tab/Shift+Tab,
 * route Escape through the shared Escape stack, and restore trigger focus on close/unmount.
 */
export function useModalFocus(
  active: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  initialFocusRef: React.RefObject<HTMLElement | null> | null | undefined,
  onEscape: () => void,
  options?: { escapePriority?: number },
): void {
  const onEscapeRef = React.useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEscapeLayer(
    active,
    () => {
      onEscapeRef.current();
      return true;
    },
    { priority: options?.escapePriority ?? 20 },
  );

  React.useEffect(() => {
    if (!active || typeof document === 'undefined') return undefined;
    const previous = typeof HTMLElement === 'function' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const containerEl = containerRef.current;
    const autoFocusCandidate = containerEl && typeof containerEl.querySelector === 'function'
      ? containerEl.querySelector<HTMLElement>('[data-modal-autofocus]')
      : null;
    const initial = initialFocusRef?.current ?? autoFocusCandidate ?? containerEl;
    initial?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeEvent(event)) return;
      if (event.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;
      const focusable = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || !container.contains(current))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || !container.contains(current))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (previous?.isConnected) previous.focus();
    };
  }, [active, containerRef, initialFocusRef]);
}

export type MotionPhase = 'open' | 'closing';

export interface AnimatedPresenceOptions {
  exitMs?: number;
  elementRef?: React.RefObject<HTMLElement | null>;
}

export interface AnimatedPresenceResult {
  mounted: boolean;
  phase: MotionPhase;
}

const useIsoLayoutEffect = typeof window !== 'undefined' && typeof React.useLayoutEffect === 'function'
  ? React.useLayoutEffect
  : React.useEffect;

/**
 * Zero-dependency mount/exit coordinator for animated overlays.
 * Derives `mounted = open || state` so stateless hook mocks stay synchronous,
 * and unmounts in 0ms under `prefers-reduced-motion: reduce` or headless envs.
 */
export function useAnimatedPresence(
  open: boolean,
  options: AnimatedPresenceOptions = {},
): AnimatedPresenceResult {
  const exitMs = options.exitMs ?? 120;
  const elementRef = options.elementRef;
  const [mounted, setMounted] = React.useState(open);

  useIsoLayoutEffect(() => {
    if (open) {
      if (!mounted) setMounted(true);
      return undefined;
    }
    if (!mounted) return undefined;

    const prefersReduced = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const el = elementRef?.current ?? null;
    if (prefersReduced || !el || typeof el.getAnimations !== 'function') {
      setMounted(false);
      return undefined;
    }

    let cancelled = false;
    let rafId: number | null = null;
    let timerId: number | null = null;
    const finish = () => {
      if (cancelled) return;
      cancelled = true;
      if (timerId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timerId);
        timerId = null;
      }
      setMounted(false);
    };

    const scheduleCheck = () => {
      if (cancelled) return;
      let animations: Animation[] = [];
      try {
        animations = el.getAnimations({ subtree: true });
      } catch {
        try {
          animations = el.getAnimations();
        } catch {
          animations = [];
        }
      }
      const active = animations.filter((anim) => anim.playState !== 'finished' && anim.playState !== 'idle');
      if (active.length === 0) {
        finish();
        return;
      }
      void Promise.allSettled(active.map((anim) => anim.finished)).then(() => finish());
      if (typeof window !== 'undefined') {
        timerId = window.setTimeout(finish, exitMs + 40);
      }
    };

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(scheduleCheck);
    } else if (typeof window !== 'undefined') {
      timerId = window.setTimeout(scheduleCheck, 0);
    } else {
      finish();
    }

    return () => {
      cancelled = true;
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      if (timerId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timerId);
      }
    };
  }, [elementRef, exitMs, mounted, open]);

  return {
    mounted: open || mounted,
    phase: open ? 'open' : 'closing',
  };
}

export type PopoverPlacement = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';

export interface FixedPopoverOptions {
  align?: 'left' | 'right';
  minWidth?: number;
  maxWidth?: number;
  maxHeight?: number;
  zIndex?: number;
  gap?: number;
  matchAnchorWidth?: boolean;
  boundarySelector?: string;
  popoverRef?: React.RefObject<HTMLElement | null>;
}

export interface FixedPopoverResult {
  style: React.CSSProperties | undefined;
  placement: PopoverPlacement;
}

const DEFAULT_SCOPE_BOUNDARY = '[data-fui-scope], .fui-scope, .fmail-root';

function isFixedContainingBlock(el: HTMLElement): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return false;
  const cs = window.getComputedStyle(el);
  if (!cs) return false;
  const style = cs as CSSStyleDeclaration & {
    backdropFilter?: string;
    webkitBackdropFilter?: string;
    translate?: string;
    rotate?: string;
    scale?: string;
    contentVisibility?: string;
  };
  const hasTransform = Boolean(style.transform && style.transform !== 'none');
  const hasTranslate = Boolean(style.translate && style.translate !== 'none');
  const hasRotate = Boolean(style.rotate && style.rotate !== 'none');
  const hasScale = Boolean(style.scale && style.scale !== 'none');
  const hasPerspective = Boolean(style.perspective && style.perspective !== 'none');
  const hasFilter = Boolean(style.filter && style.filter !== 'none');
  const hasBackdrop = Boolean(
    (style.backdropFilter && style.backdropFilter !== 'none')
    || (style.webkitBackdropFilter && style.webkitBackdropFilter !== 'none'),
  );
  // CSS `container-type: inline-size` / `size` does NOT establish a `position: fixed`
  // containing block in Chromium or per W3C CSS Containment Level 3.
  const contain = style.contain ?? '';
  const hasContain = /\b(layout|paint|strict|content)\b/u.test(contain);
  const contentVis = style.contentVisibility ?? '';
  const hasContentVis = contentVis === 'auto' || contentVis === 'hidden';
  const willChange = style.willChange ?? '';
  const hasWillChange = /\b(transform|translate|rotate|scale|perspective|filter|backdrop-filter)\b/u.test(willChange);
  return hasTransform || hasTranslate || hasRotate || hasScale || hasPerspective
    || hasFilter || hasBackdrop || hasContain || hasContentVis || hasWillChange;
}

function getParentAcrossShadow(node: Element | null): HTMLElement | null {
  if (!node) return null;
  if (node.parentElement) return node.parentElement;
  const root = typeof node.getRootNode === 'function' ? node.getRootNode() : null;
  if (root && typeof (root as ShadowRoot).host === 'object' && (root as ShadowRoot).host) {
    return (root as ShadowRoot).host as HTMLElement;
  }
  return null;
}

function resolveClosestBoundary(el: HTMLElement, selector = DEFAULT_SCOPE_BOUNDARY): HTMLElement | null {
  if (typeof el.closest !== 'function') return null;
  const direct = el.closest(selector) as HTMLElement | null;
  if (direct) return direct;
  if (selector.includes(',')) {
    for (const part of selector.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const hit = el.closest(trimmed) as HTMLElement | null;
      if (hit) return hit;
    }
  }
  return null;
}

function resolveFixedContainingBlock(el: HTMLElement, selector = DEFAULT_SCOPE_BOUNDARY): HTMLElement | null {
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    let anc = getParentAcrossShadow(el);
    while (anc && anc !== document.documentElement) {
      if (isFixedContainingBlock(anc)) return anc;
      anc = getParentAcrossShadow(anc);
    }
    return null;
  }
  return resolveClosestBoundary(el, selector);
}

function resolvePluginBoundaryRect(el: HTMLElement, selector = DEFAULT_SCOPE_BOUNDARY): DOMRect | null {
  const boundary = resolveClosestBoundary(el, selector);
  if (!boundary || typeof boundary.getBoundingClientRect !== 'function') return null;
  const rect = boundary.getBoundingClientRect();
  return rect && (rect.width > 0 || rect.height > 0) ? rect : null;
}

/**
 * Compute containing-block-safe `position: fixed` coordinates and placement
 * for popovers so menus escape `overflow: hidden/auto` parents inside
 * container-queried or animated plugin roots without first-frame flash.
 */
export function useFixedPopoverStyle(
  open: boolean,
  anchorRef: React.RefObject<HTMLElement | null>,
  {
    align = 'left',
    minWidth = 140,
    maxWidth = 320,
    maxHeight = 280,
    zIndex = 100,
    gap = 4,
    matchAnchorWidth = false,
    boundarySelector = DEFAULT_SCOPE_BOUNDARY,
    popoverRef,
  }: FixedPopoverOptions = {},
): FixedPopoverResult {
  const defaultPlacement: PopoverPlacement = `bottom-${align}`;
  const [state, setState] = React.useState<FixedPopoverResult>({
    style: undefined,
    placement: defaultPlacement,
  });

  useIsoLayoutEffect(() => {
    if (!open) {
      setState({ style: undefined, placement: defaultPlacement });
      return undefined;
    }
    const updatePosition = () => {
      const el = anchorRef.current;
      if (!el || typeof el.getBoundingClientRect !== 'function') {
        setState({ style: undefined, placement: defaultPlacement });
        return;
      }
      const rect = el.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        setState({ style: undefined, placement: defaultPlacement });
        return;
      }
      const fixedBlock = resolveFixedContainingBlock(el, boundarySelector);
      const blockRect = fixedBlock && typeof fixedBlock.getBoundingClientRect === 'function'
        ? fixedBlock.getBoundingClientRect()
        : null;
      const hasBlockRect = Boolean(blockRect && (blockRect.width > 0 || blockRect.height > 0));
      const offsetX = hasBlockRect ? blockRect!.left : 0;
      const offsetY = hasBlockRect ? blockRect!.top : 0;
      const containerWidth = hasBlockRect
        ? blockRect!.width
        : (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280);
      const containerHeight = hasBlockRect
        ? blockRect!.height
        : (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 760);

      const boundaryRect = resolvePluginBoundaryRect(el, boundarySelector);
      const minBoundX = boundaryRect ? boundaryRect.left - offsetX + 8 : 8;
      const maxBoundX = boundaryRect ? boundaryRect.right - offsetX - 8 : containerWidth - 8;
      const maxSpanWidth = Math.max(minWidth, maxBoundX - minBoundX);
      const maxAllowedWidth = Math.max(minWidth, Math.min(maxWidth, Math.min(containerWidth - 16, maxSpanWidth)));
      const matchedWidth = Math.min(Math.max(minWidth, rect.width), maxAllowedWidth);
      const popEl = popoverRef?.current ?? null;
      const popRect = !matchAnchorWidth && popEl && typeof popEl.getBoundingClientRect === 'function'
        ? popEl.getBoundingClientRect()
        : null;
      const unscaledPopWidth = popEl && Number.isFinite(popEl.offsetWidth) && popEl.offsetWidth > 0
        ? popEl.offsetWidth
        : (popRect && popRect.width > 0 ? popRect.width : 0);
      const effectiveWidth = matchAnchorWidth
        ? matchedWidth
        : (unscaledPopWidth > 0 ? Math.min(unscaledPopWidth, maxAllowedWidth) : Math.max(minWidth, Math.min(maxAllowedWidth, matchedWidth)));
      const rawLeft = align === 'right' ? rect.right - offsetX - effectiveWidth : rect.left - offsetX;
      const maxAllowedLeft = Math.max(minBoundX, maxBoundX - effectiveWidth);
      const relLeft = Math.max(minBoundX, Math.min(rawLeft, maxAllowedLeft));
      const relTop = rect.top - offsetY;
      const relBottom = rect.bottom - offsetY;
      const spaceBelow = Math.max(0, containerHeight - relBottom - 12);
      const spaceAbove = Math.max(0, relTop - 12);
      const openUpward = spaceBelow < 160 && spaceAbove > spaceBelow;
      const placement: PopoverPlacement = `${openUpward ? 'top' : 'bottom'}-${align}`;
      const availMaxHeight = Math.max(96, Math.min(maxHeight, openUpward ? spaceAbove : spaceBelow));

      setState({
        placement,
        style: {
          position: 'fixed',
          left: `${relLeft}px`,
          right: 'auto',
          ...(matchAnchorWidth
            ? { width: `${matchedWidth}px` }
            : { minWidth: `${minWidth}px`, maxWidth: `${maxAllowedWidth}px` }),
          marginTop: 0,
          ...(openUpward
            ? { top: 'auto', bottom: `${Math.max(8, containerHeight - relTop + gap)}px` }
            : { top: `${relBottom + gap}px`, bottom: 'auto' }),
          maxHeight: `${availMaxHeight}px`,
          zIndex,
        },
      });
    };

    updatePosition();
    const cleanups: Array<() => void> = [];
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', updatePosition);
      window.addEventListener('scroll', updatePosition, true);
      cleanups.push(() => {
        window.removeEventListener('resize', updatePosition);
        window.removeEventListener('scroll', updatePosition, true);
      });
    }

    const anchorEl = anchorRef.current;
    const popoverEl = popoverRef?.current ?? null;
    const fixedBlock = anchorEl ? resolveFixedContainingBlock(anchorEl, boundarySelector) : null;
    const rootEl = anchorEl ? resolveClosestBoundary(anchorEl, boundarySelector) : null;

    if (anchorEl && typeof document !== 'undefined' && typeof anchorEl.parentElement === 'object') {
      const animatedAncestors = new Set<HTMLElement>();
      let anc = anchorEl.parentElement;
      while (anc && anc !== document.documentElement) {
        let shouldListen = anc === fixedBlock || (typeof anc.classList?.contains === 'function' && anc.classList.contains('fmail-compose-panel'));
        if (!shouldListen && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          const cs = window.getComputedStyle(anc);
          if (cs && ((cs.transform && cs.transform !== 'none') || (cs.animationName && cs.animationName !== 'none'))) {
            shouldListen = true;
          }
        }
        if (shouldListen && typeof anc.addEventListener === 'function') {
          animatedAncestors.add(anc);
        }
        anc = anc.parentElement;
      }
      for (const node of animatedAncestors) {
        node.addEventListener('animationend', updatePosition);
        cleanups.push(() => node.removeEventListener('animationend', updatePosition));
      }
    }

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(updatePosition);
      const observed = new Set<Element>();
      for (const node of [anchorEl, popoverEl, fixedBlock, rootEl]) {
        if (node && !observed.has(node)) {
          observed.add(node);
          ro.observe(node);
        }
      }
      if (observed.size > 0) {
        cleanups.push(() => ro.disconnect());
      } else {
        ro.disconnect();
      }
    }

    return () => {
      for (const fn of cleanups) fn();
    };
  }, [align, anchorRef, boundarySelector, defaultPlacement, gap, matchAnchorWidth, maxHeight, maxWidth, minWidth, open, popoverRef, zIndex]);

  return open ? state : { style: undefined, placement: defaultPlacement };
}

export interface InlineConfirmState<T = string> {
  armed: T | null;
  arm: (target: T) => void;
  disarm: () => void;
  isArmed: (target: T) => boolean;
}

/**
 * Shared auto-disarming inline confirmation controller:
 * arms a target for destructive action confirmation, auto-disarms after `timeoutMs`
 * or on Escape (IME-safe), and cleans up timers/listeners on disarm or unmount.
 */
export function useInlineConfirm<T = string>(timeoutMs = 6000): InlineConfirmState<T> {
  const [armed, setArmed] = React.useState<T | null>(null);

  const arm = React.useCallback((target: T) => {
    setArmed(target);
  }, []);

  const disarm = React.useCallback(() => {
    setArmed(null);
  }, []);

  const isArmed = React.useCallback((target: T) => {
    if (armed === null) return false;
    if (Object.is(armed, target)) return true;
    if (typeof armed === 'object' && typeof target === 'object' && target !== null) {
      const a = armed as Record<string, unknown>;
      const b = target as Record<string, unknown>;
      const aKeys = Object.keys(a);
      const bKeys = Object.keys(b);
      return aKeys.length === bKeys.length && aKeys.every((key) => Object.is(a[key], b[key]));
    }
    return false;
  }, [armed]);

  useEscapeLayer(
    armed !== null,
    () => {
      setArmed(null);
      return true;
    },
    { priority: 40 },
  );

  React.useEffect(() => {
    if (armed === null) return undefined;
    let timerId: number | null = null;
    if (timeoutMs > 0 && typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      timerId = window.setTimeout(() => setArmed(null), timeoutMs);
    }
    return () => {
      if (timerId !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
        window.clearTimeout(timerId);
      }
    };
  }, [armed, timeoutMs]);

  return { armed, arm, disarm, isArmed };
}

/** Host-reserved shortcuts and composer trigger keys forbidden from plugin hijacking (CORP-DSH-DESIGN-043 §3 S4 & §4.3). */
export const RESERVED_HOST_COMBOS: ReadonlySet<string> = new Set(['mod+k', 'mod+b', '@', '/']);

export interface HotkeyBinding {
  combo: string;
  handler: (event: KeyboardEvent) => void;
  allowInInput?: boolean;
  priority?: number;
}

export interface ScopedHotkeyOptions {
  enabled?: boolean;
  targetRef?: React.RefObject<HTMLElement | null>;
}

function normalizeCombo(combo: string): string {
  return combo.trim().toLowerCase().replace(/\s+/g, '');
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = (el.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(el.isContentEditable);
}

function eventMatchesCombo(event: KeyboardEvent, combo: string): boolean {
  const parts = normalizeCombo(combo).split('+');
  const key = parts[parts.length - 1];
  const needsMod = parts.includes('mod');
  const needsShift = parts.includes('shift');
  const needsAlt = parts.includes('alt');
  const hasMod = Boolean(event.metaKey || event.ctrlKey);
  if (needsMod !== hasMod) return false;
  if (needsShift !== Boolean(event.shiftKey)) return false;
  if (needsAlt !== Boolean(event.altKey)) return false;
  return event.key.toLowerCase() === key;
}

export function useScopedHotkeys(
  bindings: HotkeyBinding[],
  options: ScopedHotkeyOptions = {},
): void {
  const enabled = options.enabled !== false;
  const bindingsRef = React.useRef(bindings);
  bindingsRef.current = bindings;

  React.useEffect(() => {
    if (!enabled || typeof document === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeEvent(event)) return;
      const scope = options.targetRef?.current;
      if (scope && event.target && typeof scope.contains === 'function' && !scope.contains(event.target as Node)) {
        return;
      }
      const editable = isEditableElement(event.target);
      const sorted = [...bindingsRef.current].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
      for (const binding of sorted) {
        const normalized = normalizeCombo(binding.combo);
        if (RESERVED_HOST_COMBOS.has(normalized)) continue;
        if (editable && !binding.allowInInput && normalized !== 'escape') continue;
        if (eventMatchesCombo(event, normalized)) {
          binding.handler(event);
          return;
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [enabled, options.targetRef]);
}

export interface EscapeStack {
  push: (handler: () => boolean | void, priority?: number) => () => void;
  dispatch: (event?: {
    isComposing?: boolean;
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean; keyCode?: number };
    key?: string;
    preventDefault?: () => void;
    stopPropagation?: () => void;
    stopImmediatePropagation?: () => void;
  }) => boolean;
  size: () => number;
}

/**
 * Bounded 5-layer Escape dismissal stack (CORP-DSH-DESIGN-043 §4.3):
 * pops only the topmost/highest-priority active layer (Lightbox -> Modal -> DrawerPopover -> Popover -> Drawer)
 * on each IME-safe `Escape` press without collapsing underlying surfaces simultaneously.
 */
export function createEscapeStack(maxLayers = 5): EscapeStack {
  const cap = Math.max(1, Math.trunc(maxLayers));
  let seq = 0;
  const entries: Array<{ id: number; priority: number; order: number; handler: () => boolean | void }> = [];

  return {
    push(handler, priority = 0) {
      seq += 1;
      const id = seq;
      if (entries.length >= cap) {
        entries.sort((a, b) => a.priority - b.priority || a.order - b.order);
        entries.shift();
      }
      entries.push({ id, priority, order: seq, handler });
      return () => {
        const idx = entries.findIndex((item) => item.id === id);
        if (idx >= 0) entries.splice(idx, 1);
      };
    },
    dispatch(event) {
      if (event) {
        if (isImeEvent(event)) return false;
        if (event.key !== undefined && event.key !== 'Escape') return false;
      }
      if (entries.length === 0) return false;
      const ordered = [...entries].sort((a, b) => b.priority - a.priority || b.order - a.order);
      for (const top of ordered) {
        const result = top.handler();
        if (result !== false) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          event?.stopImmediatePropagation?.();
          return true;
        }
      }
      return false;
    },
    size() {
      return entries.length;
    },
  };
}

const defaultEscapeStack = createEscapeStack(5);
const stackDocumentListeners = new WeakMap<EscapeStack, { doc: Document; count: number; listener: (event: KeyboardEvent) => void }>();

export function useEscapeLayer(
  active: boolean,
  onEscape: () => boolean | void,
  options: { priority?: number; stack?: EscapeStack } = {},
): void {
  const handlerRef = React.useRef(onEscape);
  handlerRef.current = onEscape;
  const priority = options.priority ?? 0;
  const stack = options.stack ?? defaultEscapeStack;

  React.useEffect(() => {
    if (!active) return undefined;
    const remove = stack.push(() => handlerRef.current(), priority);
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return remove;
    }
    const currentDoc = document;
    let entry = stackDocumentListeners.get(stack);
    if (!entry || entry.doc !== currentDoc) {
      if (entry && typeof entry.doc.removeEventListener === 'function') {
        entry.doc.removeEventListener('keydown', entry.listener, true);
      }
      const listener = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          stack.dispatch(event);
        }
      };
      entry = { doc: currentDoc, count: 0, listener };
      stackDocumentListeners.set(stack, entry);
    }
    if (entry.count === 0) {
      currentDoc.addEventListener('keydown', entry.listener, true);
    }
    entry.count += 1;
    const attachedEntry = entry;
    return () => {
      attachedEntry.count = Math.max(0, attachedEntry.count - 1);
      if (attachedEntry.count === 0 && typeof attachedEntry.doc.removeEventListener === 'function') {
        attachedEntry.doc.removeEventListener('keydown', attachedEntry.listener, true);
        if (stackDocumentListeners.get(stack) === attachedEntry) {
          stackDocumentListeners.delete(stack);
        }
      }
      remove();
    };
  }, [active, priority, stack]);
}

export const NEXT_SESSION_HANDOFF_KEY = '__next__';

export interface SessionHandoffOptions {
  ttlMs?: number;
  now?: () => number;
}

export interface SessionHandoffStore<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  register: (sessionIdOrNext: string | null | undefined, payload: TPayload) => TPayload;
  consume: (sessionId: string | null | undefined) => TPayload | null;
  peek: (sessionId: string | null | undefined) => TPayload | null;
  clear: (sessionId?: string) => void;
}

/**
 * Cross-session subpage route & send-guidance handoff store (`CORP-DSH-ENG-003 P13`).
 * Preserves the full caller payload via generic object cloning (forbidding lossy
 * manual field allowlists) and supports both explicit `newSessionId` (`openWorkspace`)
 * and `__next__` fallback (`startSession`) channels with automatic TTL expiration.
 */
export function createSessionHandoffStore<TPayload extends Record<string, unknown> = Record<string, unknown>>(
  options: SessionHandoffOptions = {},
): SessionHandoffStore<TPayload> {
  const ttlMs = options.ttlMs ?? 5 * 60_000;
  const now = options.now ?? (() => Date.now());
  const records = new Map<string, { expiresAt: number; payload: TPayload }>();

  function prune(ts: number): void {
    for (const [key, entry] of records) {
      if (entry.expiresAt <= ts) records.delete(key);
    }
  }

  function normalizeKey(sessionIdOrNext: string | null | undefined): string {
    const clean = typeof sessionIdOrNext === 'string' ? sessionIdOrNext.trim() : '';
    return clean || NEXT_SESSION_HANDOFF_KEY;
  }

  return {
    register(sessionIdOrNext, payload) {
      const ts = now();
      prune(ts);
      const key = normalizeKey(sessionIdOrNext);
      const cloned = Object.freeze({ ...payload }) as TPayload;
      records.set(key, { expiresAt: ts + Math.max(1, ttlMs), payload: cloned });
      return cloned;
    },
    consume(sessionId) {
      const ts = now();
      prune(ts);
      const clean = typeof sessionId === 'string' ? sessionId.trim() : '';
      if (clean && records.has(clean)) {
        const hit = records.get(clean)!;
        records.delete(clean);
        return hit.payload;
      }
      if (records.has(NEXT_SESSION_HANDOFF_KEY)) {
        const fallback = records.get(NEXT_SESSION_HANDOFF_KEY)!;
        records.delete(NEXT_SESSION_HANDOFF_KEY);
        return fallback.payload;
      }
      return null;
    },
    peek(sessionId) {
      const ts = now();
      prune(ts);
      const clean = typeof sessionId === 'string' ? sessionId.trim() : '';
      if (clean && records.has(clean)) return records.get(clean)!.payload;
      return records.get(NEXT_SESSION_HANDOFF_KEY)?.payload ?? null;
    },
    clear(sessionId) {
      if (typeof sessionId === 'string' && sessionId.trim()) {
        records.delete(sessionId.trim());
      } else {
        records.clear();
      }
    },
  };
}

export interface ComposerDraftFace {
  setDraft?: (text: string) => unknown;
  persistDraft?: () => unknown;
  focus?: () => unknown;
  captureInsertion?: () => unknown;
  insertText?: (text: string, span: unknown) => boolean;
  requestDraftInitialization?: (payload: { prompt: string; whenDraftExists?: 'replace' | 'append' | 'keep' }) => unknown;
}

export interface WriteComposerDraftOptions {
  whenDraftExists?: 'replace' | 'append' | 'keep';
  clipboard?: { writeText?: (text: string) => Promise<void> } | null;
}

/**
 * Draft-only composer prefill helper (`CORP-DSH-DESIGN-043 §3 S4 / R7`):
 * writes into the active conversation composer input or clipboard fallback,
 * strictly never auto-submitting or auto-sending on the user's behalf.
 */
export async function writeComposerDraft(
  face: ComposerDraftFace | null | undefined,
  text: string,
  options: WriteComposerDraftOptions = {},
): Promise<'draft' | 'clipboard' | 'unavailable'> {
  const payload = String(text ?? '');
  if (!payload) return 'unavailable';
  const policy = options.whenDraftExists ?? 'replace';

  if (face) {
    try {
      if (typeof face.setDraft === 'function') {
        face.setDraft(payload);
        if (typeof face.persistDraft === 'function') face.persistDraft();
        if (typeof face.focus === 'function') face.focus();
        return 'draft';
      }
      if (typeof face.captureInsertion === 'function' && typeof face.insertText === 'function') {
        const span = face.captureInsertion();
        if (face.insertText(payload, span) === true) {
          if (typeof face.persistDraft === 'function') face.persistDraft();
          if (typeof face.focus === 'function') face.focus();
          return 'draft';
        }
      }
      if (typeof face.requestDraftInitialization === 'function') {
        const res = face.requestDraftInitialization({ prompt: payload, whenDraftExists: policy });
        if (res !== 'blocked') return 'draft';
      }
    } catch {
      // Fall through to clipboard fallback.
    }
  }

  const clip = options.clipboard !== undefined
    ? options.clipboard
    : (typeof navigator !== 'undefined' ? navigator.clipboard : null);
  if (clip && typeof clip.writeText === 'function') {
    try {
      await clip.writeText(payload);
      return 'clipboard';
    } catch {
      return 'unavailable';
    }
  }
  return 'unavailable';
}

/**
 * Single error unwrapper (`CORP-DSH-ENG-003 P5`): maps known business codes to
 * user-facing messages while keeping programming errors (`TypeError` /
 * `ReferenceError`) visible rather than swallowing them.
 */
export function createSingleErrorReader(
  errorMap: Readonly<Record<string, string>>,
  fallback = '操作未完成，请稍后重试',
): (error: unknown) => { code: string; message: string; isProgramError: boolean } {
  const table = Object.freeze(Object.assign(Object.create(null) as Record<string, string>, errorMap));
  return (error: unknown) => {
    if (error instanceof TypeError || error instanceof ReferenceError) {
      throw error;
    }
    if (typeof error === 'string') {
      return { code: error, message: table[error] ?? fallback, isProgramError: false };
    }
    if (error && typeof error === 'object') {
      const record = error as { code?: unknown; error?: { code?: unknown; message?: unknown }; message?: unknown };
      const rawCode = typeof record.code === 'string'
        ? record.code
        : typeof record.error?.code === 'string'
          ? record.error.code
          : 'UNKNOWN';
      const mapped = table[rawCode];
      if (mapped) return { code: rawCode, message: mapped, isProgramError: false };
      if (typeof record.error?.message === 'string' && record.error.message.trim()) {
        return { code: rawCode, message: record.error.message.trim(), isProgramError: false };
      }
      if (typeof record.message === 'string' && record.message.trim() && rawCode === 'UNKNOWN') {
        return { code: rawCode, message: fallback, isProgramError: false };
      }
      return { code: rawCode, message: fallback, isProgramError: false };
    }
    return { code: 'UNKNOWN', message: fallback, isProgramError: false };
  };
}

export interface PluginErrorBoundaryProps {
  title?: string;
  children?: React.ReactNode;
}

interface PluginErrorBoundaryState {
  hasError: boolean;
  diagnostic: string;
}

const ReactComponentBase = (
  typeof React.Component === 'function'
    ? React.Component
    : class FallbackReactBase {
        props: PluginErrorBoundaryProps;
        state: PluginErrorBoundaryState = { hasError: false, diagnostic: '' };
        constructor(props: PluginErrorBoundaryProps) {
          this.props = props;
        }
        setState(patch: Partial<PluginErrorBoundaryState>): void {
          this.state = { ...this.state, ...patch };
        }
      }
) as unknown as typeof React.Component;

export class PluginErrorBoundary extends ReactComponentBase<PluginErrorBoundaryProps, PluginErrorBoundaryState> {
  constructor(props: PluginErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, diagnostic: '' };
  }

  static getDerivedStateFromError(error: unknown): PluginErrorBoundaryState {
    const diagnostic = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? 'unknown');
    return { hasError: true, diagnostic };
  }

  override componentDidCatch(_error: unknown): void {
    // Error is already captured in state for collapsed user diagnostics.
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, diagnostic: '' });
  };

  override render(): React.ReactNode {
    if (!this.state.hasError) return this.props.children ?? null;
    return React.createElement(
      'div',
      { className: 'fui-error-boundary', role: 'alert' },
      React.createElement('p', { className: 'fui-error-boundary-title' }, this.props.title ?? '界面加载遇到问题，请重试'),
      React.createElement(
        'div',
        { className: 'fui-error-boundary-actions' },
        React.createElement(
          'button',
          { type: 'button', className: 'fui-btn', onClick: this.handleRetry },
          '重试',
        ),
      ),
      this.state.diagnostic
        ? React.createElement(
            'details',
            { className: 'fui-diagnostic' },
            React.createElement('summary', null, '查看技术详情'),
            React.createElement('pre', { className: 'fui-code' }, this.state.diagnostic),
          )
        : null,
    );
  }
}
