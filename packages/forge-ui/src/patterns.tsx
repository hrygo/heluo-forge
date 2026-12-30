import * as React from 'react';
import { PluginErrorBoundary, useAnimatedPresence, useFixedPopoverStyle, useHostTheme, useModalFocus } from './runtime.ts';

export type BannerLevel = 'p1' | 'p2' | 'p3' | 'p4';

export interface BannerItem {
  id: string;
  level: BannerLevel;
  message: React.ReactNode;
  action?: React.ReactNode;
}

const BANNER_PRIORITY: Record<BannerLevel, number> = { p1: 1, p2: 2, p3: 3, p4: 4 };

export function UnifiedBannerSlot(props: { items: BannerItem[]; className?: string }) {
  const [index, setIndex] = React.useState(0);
  if (!props.items.length) return null;
  const sorted = [...props.items].sort((a, b) => BANNER_PRIORITY[a.level] - BANNER_PRIORITY[b.level]);
  const safeIndex = index < sorted.length ? index : 0;
  const active = sorted[safeIndex];
  const remaining = sorted.length - 1;
  return React.createElement(
    'div',
    {
      className: ['fui-banner-slot', props.className].filter(Boolean).join(' '),
      'data-level': active.level,
      role: active.level === 'p1' || active.level === 'p2' ? 'alert' : 'status',
      'aria-live': 'polite',
    },
    React.createElement('span', { className: 'fui-banner-msg' }, active.message),
    React.createElement(
      'span',
      { className: 'fui-subtoolbar-group' },
      active.action ?? null,
      remaining > 0
        ? React.createElement(
            'button',
            {
              type: 'button',
              className: 'fui-btn',
              onClick: () => setIndex((prev) => (prev + 1) % sorted.length),
            },
            `+${remaining}`,
          )
        : null,
    ),
  );
}

export interface PluginPageShellProps {
  title?: React.ReactNode;
  topbarLeading?: React.ReactNode;
  topbarTrailing?: React.ReactNode;
  banners?: BannerItem[];
  className?: string;
  errorTitle?: string;
  children?: React.ReactNode;
}

export function PluginPageShell(props: PluginPageShellProps) {
  return React.createElement(
    PluginErrorBoundary,
    { title: props.errorTitle },
    React.createElement(
      'div',
      { className: ['fui-shell', props.className].filter(Boolean).join(' '), 'data-fui-scope': '' },
      props.title || props.topbarLeading || props.topbarTrailing
        ? React.createElement(
            'header',
            { className: 'fui-topbar' },
            React.createElement('div', { className: 'fui-subtoolbar-group' }, props.title ?? null, props.topbarLeading ?? null),
            React.createElement('div', { className: 'fui-subtoolbar-group' }, props.topbarTrailing ?? null),
          )
        : null,
      props.banners?.length ? React.createElement(UnifiedBannerSlot, { items: props.banners }) : null,
      props.children,
    ),
  );
}

export function SplitWorkbench(props: {
  activeView?: 'list' | 'detail';
  list: React.ReactNode;
  detail: React.ReactNode;
  className?: string;
}) {
  return React.createElement(
    'div',
    {
      className: ['fui-split', props.className].filter(Boolean).join(' '),
      'data-view': props.activeView ?? 'list',
    },
    React.createElement('section', { className: 'fui-split-list' }, props.list),
    React.createElement('main', { className: 'fui-split-detail' }, props.detail),
  );
}

export function CanvasWorkbench(props: {
  size?: 'sm' | 'md' | 'lg';
  triagePane?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return React.createElement(
    'div',
    { className: ['fui-canvas-wrap', props.className].filter(Boolean).join(' ') },
    React.createElement(
      'div',
      { className: 'fui-canvas', 'data-size': props.size ?? 'md' },
      props.children,
    ),
    props.triagePane ? React.createElement('aside', { className: 'fui-canvas-triage' }, props.triagePane) : null,
  );
}

export function SubToolbar(props: {
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  batchBar?: React.ReactNode | null;
  className?: string;
}) {
  if (props.batchBar) {
    return React.createElement(
      'div',
      { className: ['fui-subtoolbar', props.className].filter(Boolean).join(' '), 'data-batch': 'true' },
      props.batchBar,
    );
  }
  return React.createElement(
    'div',
    { className: ['fui-subtoolbar', props.className].filter(Boolean).join(' ') },
    React.createElement('div', { className: 'fui-subtoolbar-group' }, props.leading ?? null),
    React.createElement('div', { className: 'fui-subtoolbar-group' }, props.trailing ?? null),
  );
}

export function FilterPopover(props: {
  label?: string;
  activeCount: number;
  onClear?: () => void;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const popoverRef = React.useRef<HTMLDivElement | null>(null);
  const popover = useFixedPopoverStyle(open, triggerRef, {
    align: 'right',
    minWidth: 220,
    maxWidth: 320,
    popoverRef,
  });

  React.useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && event.target && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.isComposing && event.keyCode !== 229 && event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return React.createElement(
    'div',
    { ref: wrapRef, className: 'fui-filter-wrap' },
    React.createElement(
      'button',
      {
        ref: triggerRef,
        type: 'button',
        className: 'fui-btn',
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        onClick: () => setOpen((prev) => !prev),
      },
      props.label ?? '筛选',
      props.activeCount > 0 ? ` (${props.activeCount})` : '',
    ),
    props.activeCount > 0 && props.onClear
      ? React.createElement(
          'button',
          {
            type: 'button',
            className: 'fui-btn',
            'aria-label': '清除筛选',
            onClick: props.onClear,
          },
          '×',
        )
      : null,
    open
      ? React.createElement(
          'div',
          {
            ref: popoverRef,
            className: 'fui-filter-popover',
            style: popover.style,
            'data-placement': popover.placement,
            role: 'dialog',
            'aria-label': props.label ?? '筛选条件',
          },
          props.children,
        )
      : null,
  );
}

export function SideDrawer(props: {
  open: boolean;
  title: React.ReactNode;
  width?: 'default' | 'wide';
  dirtyGuard?: () => boolean;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const drawerRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const presence = useAnimatedPresence(props.open, { exitMs: 130, elementRef: backdropRef });

  const attemptClose = () => {
    if (props.dirtyGuard && !props.dirtyGuard()) return;
    props.onClose();
  };

  useModalFocus(props.open, drawerRef, closeRef, attemptClose);

  if (!presence.mounted) return null;
  return React.createElement(
    'div',
    {
      ref: backdropRef,
      className: 'fui-drawer-backdrop',
      'data-motion': presence.phase,
      onClick: (event: React.MouseEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget) attemptClose();
      },
    },
    React.createElement(
      'div',
      {
        ref: drawerRef,
        className: 'fui-drawer',
        'data-width': props.width ?? 'default',
        'data-motion': presence.phase,
        role: 'dialog',
        'aria-modal': 'true',
        tabIndex: -1,
      },
      React.createElement(
        'header',
        { className: 'fui-topbar' },
        React.createElement('strong', null, props.title),
        React.createElement('button', { ref: closeRef, type: 'button', className: 'fui-btn', onClick: attemptClose }, '关闭'),
      ),
      props.children,
    ),
  );
}

export type WorkspaceStateKind = 'loading' | 'empty' | 'error' | 'degraded' | 'auth-required' | 'unavailable';

export function WorkspaceState(props: {
  kind: WorkspaceStateKind;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  requestId?: string | null;
}) {
  return React.createElement(
    'div',
    {
      className: 'fui-workspace-state',
      'data-state': props.kind,
      role: props.kind === 'error' ? 'alert' : 'status',
      'aria-busy': props.kind === 'loading' ? 'true' : undefined,
    },
    React.createElement('strong', null, props.title),
    props.description ? React.createElement('p', { className: 'fui-workspace-desc' }, props.description) : null,
    props.action ?? null,
    props.requestId
      ? React.createElement(
          'details',
          { className: 'fui-diagnostic' },
          React.createElement('summary', null, '诊断信息'),
          React.createElement('code', null, props.requestId),
        )
      : null,
  );
}

export interface CountTextProps {
  scope?: 'loaded' | 'matching' | 'total';
  value: number | null | undefined;
  unit?: string;
  className?: string;
  ariaLabel?: string;
}

/** Honest counter: never fabricates `0` when the authoritative count is unknown. */
export function CountText(props: CountTextProps) {
  const isKnown = typeof props.value === 'number' && Number.isFinite(props.value);
  const label = isKnown
    ? `${props.value}${props.unit ? ` ${props.unit}` : ''}`
    : '数量未知';
  return React.createElement(
    'span',
    {
      className: ['fui-count', props.className].filter(Boolean).join(' '),
      'data-scope': props.scope ?? 'total',
      'aria-label': props.ariaLabel,
    },
    label,
  );
}

export function StatusPill(props: {
  tone?: 'neutral' | 'accent' | 'success' | 'warn' | 'danger';
  label: React.ReactNode;
  className?: string;
}) {
  return React.createElement(
    'span',
    {
      className: ['fui-status-pill', props.className].filter(Boolean).join(' '),
      'data-tone': props.tone ?? 'neutral',
    },
    props.label,
  );
}

function hashAvatarSeed(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 6;
}

export interface AvatarBadgeProps {
  name?: string | null;
  seed?: string | null;
  className?: string;
  size?: number;
}

export function AvatarBadge(props: AvatarBadgeProps) {
  const display = (props.name ?? props.seed ?? '?').trim();
  const initial = [...display][0]?.toUpperCase() ?? '?';
  const hue = hashAvatarSeed((props.seed ?? display) || '?');
  const style = props.size ? { width: props.size, height: props.size } : undefined;
  return React.createElement(
    'span',
    {
      className: ['fui-avatar', props.className].filter(Boolean).join(' '),
      'data-hue': String(hue),
      'aria-hidden': 'true',
      style,
    },
    initial,
  );
}

export interface C3ConfirmModalProps {
  open: boolean;
  title: React.ReactNode;
  actionSummary: React.ReactNode;
  impactScope: React.ReactNode;
  targetSummary?: React.ReactNode;
  requireAcknowledgement?: boolean;
  acknowledgementLabel?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  submitting?: boolean;
  unknownStatus?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function C3ConfirmModal(props: C3ConfirmModalProps) {
  const [ack, setAck] = React.useState(false);
  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);
  const presence = useAnimatedPresence(props.open, { exitMs: 110, elementRef: backdropRef });

  React.useEffect(() => {
    if (!props.open) setAck(false);
  }, [props.open]);

  useModalFocus(props.open, dialogRef, cancelRef, props.onCancel);

  if (!presence.mounted) return null;
  const blocked = Boolean(props.submitting || (props.requireAcknowledgement && !ack));
  return React.createElement(
    'div',
    {
      ref: backdropRef,
      className: 'fui-modal-backdrop',
      'data-motion': presence.phase,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': typeof props.title === 'string' ? props.title : '确认高风险操作',
      onClick: (event: React.MouseEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget && !props.submitting) props.onCancel();
      },
    },
    React.createElement(
      'div',
      { ref: dialogRef, className: 'fui-modal', 'data-motion': presence.phase, tabIndex: -1 },
      React.createElement('h3', { className: 'fui-modal-title' }, props.title),
      React.createElement('p', null, props.actionSummary),
      React.createElement('p', { className: 'fui-diagnostic' }, props.impactScope),
      props.targetSummary ? React.createElement('p', { className: 'fui-diagnostic' }, props.targetSummary) : null,
      props.unknownStatus
        ? React.createElement('p', { role: 'status', className: 'fui-diagnostic' }, '操作结果尚待核验，请勿重复提交')
        : null,
      props.requireAcknowledgement
        ? React.createElement(
            'label',
            { className: 'fui-checkbox' },
            React.createElement('input', {
              type: 'checkbox',
              checked: ack,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => setAck(event.target.checked),
            }),
            React.createElement('span', null, props.acknowledgementLabel ?? '我已核对影响范围并确认执行'),
          )
        : null,
      React.createElement(
        'div',
        { className: 'fui-modal-actions' },
        React.createElement(
          'button',
          { ref: cancelRef, type: 'button', className: 'fui-btn', disabled: props.submitting, onClick: props.onCancel },
          props.cancelLabel ?? '取消',
        ),
        React.createElement(
          'button',
          { type: 'button', className: 'fui-btn', 'data-variant': 'primary', disabled: blocked, onClick: props.onConfirm },
          props.submitting ? '提交中…' : (props.confirmLabel ?? '确认执行'),
        ),
      ),
    ),
  );
}

export function SettingsCard(props: {
  title: React.ReactNode;
  trailing?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  return React.createElement(
    'section',
    { className: ['fui-settings-card', props.className].filter(Boolean).join(' ') },
    React.createElement(
      'div',
      { className: 'fui-settings-card-head' },
      React.createElement('h3', { className: 'fui-settings-card-title' }, props.title),
      props.trailing ?? null,
    ),
    props.children,
  );
}

export function DiagnosticDrawer(props: {
  summary?: string;
  details: React.ReactNode;
  className?: string;
}) {
  return React.createElement(
    'details',
    { className: ['fui-diagnostic', props.className].filter(Boolean).join(' ') },
    React.createElement('summary', null, props.summary ?? '技术诊断详情'),
    props.details,
  );
}

export function SandboxedHtmlFrame(props: {
  title: string;
  srcDoc: string;
  paperMode?: 'auto' | 'light' | 'dark';
  className?: string;
}) {
  const hostTheme = useHostTheme();
  const mode = props.paperMode && props.paperMode !== 'auto' ? props.paperMode : hostTheme;
  const patched = /<html(?:\s+[^>]*?)?>/iu.test(props.srcDoc)
    ? props.srcDoc.replace(/<html(?:\s+[^>]*?)?>/iu, `<html lang="zh-CN" data-fui-paper="${mode}">`)
    : props.srcDoc;
  return React.createElement('iframe', {
    title: props.title,
    sandbox: '',
    referrerPolicy: 'no-referrer',
    srcDoc: patched,
    className: ['fui-sandbox-frame', props.className].filter(Boolean).join(' '),
    'data-paper-mode': mode,
  });
}

export interface QuickOverlayLayout {
  tier: 'normal' | 'compact' | 'minimal';
  maxHeight: number;
  showSecondaryMeta: boolean;
  bannerBudget: number;
}

/** Three-tier height budget for S4 non-blocking composer overlays. */
export function resolveQuickOverlayLayout(availableHeight: number, bannerCount = 0): QuickOverlayLayout {
  const height = Number.isFinite(availableHeight) ? Math.max(240, availableHeight) : 720;
  const clampedBanners = Math.max(0, Math.min(2, Math.trunc(bannerCount)));
  if (height >= 680) {
    return {
      tier: 'normal',
      maxHeight: Math.min(540, height - 140 - clampedBanners * 36),
      showSecondaryMeta: true,
      bannerBudget: clampedBanners,
    };
  }
  if (height >= 520) {
    return {
      tier: 'compact',
      maxHeight: Math.min(380, height - 120 - clampedBanners * 32),
      showSecondaryMeta: false,
      bannerBudget: Math.min(1, clampedBanners),
    };
  }
  return {
    tier: 'minimal',
    maxHeight: Math.max(180, height - 96),
    showSecondaryMeta: false,
    bannerBudget: 0,
  };
}

export function ComposerCapsule(props: {
  label: React.ReactNode;
  count?: number | null;
  dotTone?: 'idle' | 'accent' | 'success' | 'warn' | 'danger';
  expanded?: boolean;
  onClick: () => void;
  className?: string;
}) {
  return React.createElement(
    'button',
    {
      type: 'button',
      className: ['fui-capsule', props.className].filter(Boolean).join(' '),
      'aria-expanded': props.expanded,
      onClick: props.onClick,
    },
    React.createElement('span', { className: 'fui-state-dot', 'data-tone': props.dotTone ?? 'idle', 'aria-hidden': 'true' }),
    React.createElement('span', null, props.label),
    typeof props.count === 'number' && props.count > 0
      ? React.createElement('span', { className: 'fui-count' }, String(props.count))
      : null,
  );
}

export function QuickOverlay(props: {
  open: boolean;
  availableHeight?: number;
  bannerCount?: number;
  title: React.ReactNode;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const layerRef = React.useRef<HTMLDivElement | null>(null);
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const presence = useAnimatedPresence(props.open, { exitMs: 110, elementRef: layerRef });
  useModalFocus(props.open, cardRef, closeRef, props.onClose);

  if (!presence.mounted) return null;
  const layout = resolveQuickOverlayLayout(props.availableHeight ?? 720, props.bannerCount ?? 0);
  return React.createElement(
    'div',
    { ref: layerRef, className: 'fui-quick-overlay-layer', 'data-tier': layout.tier, 'data-motion': presence.phase },
    React.createElement(
      'div',
      {
        ref: cardRef,
        className: 'fui-quick-overlay-card',
        'data-motion': presence.phase,
        role: 'dialog',
        'aria-modal': 'false',
        tabIndex: -1,
        style: { maxHeight: `${layout.maxHeight}px` },
      },
      React.createElement(
        'header',
        { className: 'fui-topbar' },
        React.createElement('strong', null, props.title),
        React.createElement('button', { ref: closeRef, type: 'button', className: 'fui-btn', onClick: props.onClose }, '收起'),
      ),
      props.children,
    ),
  );
}
