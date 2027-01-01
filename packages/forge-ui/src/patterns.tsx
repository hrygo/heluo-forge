import * as React from 'react';
import { PluginErrorBoundary, useAnimatedPresence, useEscapeLayer, useFixedPopoverStyle, useHostTheme, useModalFocus } from './runtime.ts';

let fallbackIdCounter = 0;

function useStableId(prefix: string): string {
  if (typeof React.useId === 'function') {
    return `${prefix}-${React.useId().replace(/[:]/g, '')}`;
  }
  const ref = React.useRef<string | null>(null);
  if (ref.current === null) {
    fallbackIdCounter += 1;
    ref.current = `${prefix}-${fallbackIdCounter}`;
  }
  return ref.current;
}

export type BannerLevel = 'p1' | 'p2' | 'p3' | 'p4';

export interface BannerItem {
  id: string;
  level: BannerLevel;
  message: React.ReactNode;
  action?: React.ReactNode;
  dismissible?: boolean;
}

const BANNER_PRIORITY: Record<BannerLevel, number> = { p1: 1, p2: 2, p3: 3, p4: 4 };

export function UnifiedBannerSlot(props: {
  items: BannerItem[];
  onDismiss?: (id: string) => void;
  className?: string;
}) {
  const [index, setIndex] = React.useState(0);
  const [queueOpen, setQueueOpen] = React.useState(false);
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  useEscapeLayer(
    queueOpen,
    () => {
      setQueueOpen(false);
      return true;
    },
    { priority: 30 },
  );

  React.useEffect(() => {
    if (!queueOpen || typeof document === 'undefined') return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && event.target instanceof Node && !wrapRef.current.contains(event.target)) {
        setQueueOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [queueOpen]);
  const sorted = props.items.length > 0
    ? [...props.items].sort((a, b) => BANNER_PRIORITY[a.level] - BANNER_PRIORITY[b.level])
    : [];
  const topBannerId = sorted[0]?.id ?? null;
  React.useEffect(() => {
    setIndex(0);
  }, [topBannerId]);
  if (!sorted.length) return null;
  const safeIndex = index < sorted.length ? index : 0;
  const active = sorted[safeIndex];
  const remaining = sorted.length - 1;
  const canDismiss = Boolean(props.onDismiss && (active.dismissible ?? (active.level === 'p3' || active.level === 'p4')));
  const levelLabels: Record<BannerLevel, string> = { p1: '一级阻断', p2: '二级失败', p3: '三级降级', p4: '四级轻提示' };
  return React.createElement(
    'div',
    {
      ref: wrapRef,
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
              'aria-expanded': queueOpen,
              'aria-label': `展开其余 ${remaining} 条通知队列`,
              onClick: () => setQueueOpen((prev) => !prev),
            },
            `+${remaining} ▾`,
          )
        : null,
      canDismiss
        ? React.createElement(
            'button',
            {
              type: 'button',
              className: 'fui-btn',
              'data-variant': 'ghost',
              'aria-label': '关闭通知',
              onClick: () => props.onDismiss?.(active.id),
            },
            '×',
          )
        : null,
    ),
    remaining > 0 && queueOpen
      ? React.createElement(
          'div',
          {
            className: 'fui-banner-queue',
            role: 'region',
            'aria-label': '待查看通知队列',
          },
          sorted.map((item, idx) => {
            const itemCanDismiss = Boolean(props.onDismiss && (item.dismissible ?? (item.level === 'p3' || item.level === 'p4')));
            return React.createElement(
              'div',
              {
                key: item.id,
                className: 'fui-banner-queue-item',
                'data-active': idx === safeIndex ? 'true' : undefined,
                'data-level': item.level,
                role: 'group',
                'aria-label': levelLabels[item.level],
              },
              React.createElement(
                'button',
                {
                  type: 'button',
                  className: 'fui-banner-queue-select',
                  onClick: () => {
                    setIndex(idx);
                    setQueueOpen(false);
                  },
                },
                React.createElement('span', { className: 'fui-banner-queue-level' }, levelLabels[item.level]),
                React.createElement('span', { className: 'fui-banner-queue-msg' }, item.message),
              ),
              item.action ?? null,
              itemCanDismiss
                ? React.createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'fui-btn',
                      'data-variant': 'ghost',
                      'aria-label': '关闭该通知',
                      onClick: () => props.onDismiss?.(item.id),
                    },
                    '×',
                  )
                : null,
            );
          }),
        )
      : null,
  );
}

export interface PluginPageShellProps {
  title?: React.ReactNode;
  topbarLeading?: React.ReactNode;
  topbarTrailing?: React.ReactNode;
  banners?: BannerItem[];
  onDismissBanner?: (id: string) => void;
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
      props.banners?.length
        ? React.createElement(UnifiedBannerSlot, { items: props.banners, onDismiss: props.onDismissBanner })
        : null,
      props.children,
    ),
  );
}

export interface SplitWorkbenchProps {
  activeView?: 'list' | 'detail';
  list: React.ReactNode;
  detail: React.ReactNode;
  onBack?: () => void;
  backLabel?: React.ReactNode;
  className?: string;
}

export function SplitWorkbench(props: SplitWorkbenchProps) {
  const view = props.activeView ?? 'list';
  return React.createElement(
    'div',
    {
      className: ['fui-split', props.className].filter(Boolean).join(' '),
      'data-view': view,
    },
    React.createElement('section', { className: 'fui-split-list' }, props.list),
    React.createElement(
      'main',
      { className: 'fui-split-detail' },
      props.onBack && view === 'detail'
        ? React.createElement(
            'div',
            { className: 'fui-split-back' },
            React.createElement(
              'button',
              { type: 'button', className: 'fui-btn', 'data-variant': 'ghost', onClick: props.onBack },
              props.backLabel ?? '返回列表',
            ),
          )
        : null,
      props.detail,
    ),
  );
}

export interface CanvasWorkbenchProps {
  size?: 'sm' | 'md' | 'lg';
  triagePane?: React.ReactNode;
  triageTitle?: React.ReactNode;
  triageOpen?: boolean;
  onTriageClose?: () => void;
  children?: React.ReactNode;
  className?: string;
}

export function CanvasWorkbench(props: CanvasWorkbenchProps) {
  return React.createElement(
    'div',
    { className: ['fui-canvas-wrap', props.className].filter(Boolean).join(' ') },
    React.createElement(
      'div',
      { className: 'fui-canvas', 'data-size': props.size ?? 'md' },
      props.children,
    ),
    props.triagePane ? React.createElement('aside', { className: 'fui-canvas-triage' }, props.triagePane) : null,
    props.triagePane && props.triageOpen && props.onTriageClose
      ? React.createElement(
          SideDrawer,
          {
            open: true,
            title: props.triageTitle ?? '侧栏详情',
            onClose: props.onTriageClose,
          },
          props.triagePane,
        )
      : null,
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

  useEscapeLayer(
    open,
    () => {
      setOpen(false);
      triggerRef.current?.focus();
      return true;
    },
    { priority: 30 },
  );

  React.useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && event.target && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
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
        'data-active': props.activeCount > 0 ? 'true' : undefined,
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
  const titleId = useStableId('drawer-title');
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
        'aria-labelledby': titleId,
        tabIndex: -1,
      },
      React.createElement(
        'header',
        { className: 'fui-topbar' },
        React.createElement('strong', { id: titleId }, props.title),
        React.createElement('button', { ref: closeRef, type: 'button', className: 'fui-btn', onClick: attemptClose }, '关闭'),
      ),
      props.children,
    ),
  );
}

export interface SkeletonListProps {
  rows?: number;
  showAvatar?: boolean;
  compact?: boolean;
  className?: string;
}

export function SkeletonList(props: SkeletonListProps) {
  const count = Math.max(1, Math.min(12, Math.trunc(props.rows ?? 3)));
  return React.createElement(
    'div',
    {
      className: ['fui-skeleton-list', props.className].filter(Boolean).join(' '),
      'data-compact': props.compact ? 'true' : undefined,
      'aria-hidden': 'true',
    },
    ...Array.from({ length: count }, (_, idx) =>
      React.createElement(
        'div',
        { key: idx, className: 'fui-skeleton-row' },
        props.showAvatar ? React.createElement('span', { className: 'fui-skeleton-avatar' }) : null,
        React.createElement(
          'div',
          { className: 'fui-skeleton-lines' },
          React.createElement('span', { className: 'fui-skeleton-line', 'data-width': 'primary' }),
          props.compact ? null : React.createElement('span', { className: 'fui-skeleton-line', 'data-width': 'secondary' }),
        ),
      ),
    ),
  );
}

export type WorkspaceStateKind = 'loading' | 'empty' | 'error' | 'degraded' | 'auth-required' | 'unavailable';

export interface WorkspaceStateProps {
  kind: WorkspaceStateKind;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  requestId?: string | null;
  skeletonRows?: number;
  className?: string;
}

export function WorkspaceState(props: WorkspaceStateProps) {
  const showSkeleton = props.kind === 'loading' && (props.skeletonRows ?? 3) > 0;
  return React.createElement(
    'div',
    {
      className: ['fui-workspace-state', props.className].filter(Boolean).join(' '),
      'data-state': props.kind,
      role: props.kind === 'error' ? 'alert' : 'status',
      'aria-busy': props.kind === 'loading' ? 'true' : undefined,
    },
    showSkeleton ? React.createElement(SkeletonList, { rows: props.skeletonRows ?? 3, compact: true }) : null,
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
  confirmer?: React.ReactNode;
  confirmVariant?: 'primary' | 'danger';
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
      React.createElement('p', { className: 'fui-modal-desc' }, props.actionSummary),
      React.createElement('p', { className: 'fui-diagnostic' }, props.impactScope),
      props.targetSummary ? React.createElement('p', { className: 'fui-diagnostic' }, props.targetSummary) : null,
      props.confirmer
        ? React.createElement('p', { className: 'fui-modal-meta' }, '确认人：', props.confirmer)
        : null,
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
          {
            type: 'button',
            className: 'fui-btn',
            'data-variant': props.confirmVariant ?? 'primary',
            disabled: blocked,
            onClick: props.onConfirm,
          },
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

export type SandboxedPaperMode = 'auto' | 'light' | 'dark';

export interface SandboxedHtmlFrameProps {
  title: string;
  srcDoc: string;
  paperMode?: SandboxedPaperMode;
  showPaperControls?: boolean;
  onPaperModeChange?: (mode: SandboxedPaperMode) => void;
  className?: string;
}

const PAPER_MODES: ReadonlyArray<{ value: SandboxedPaperMode; label: string }> = [
  { value: 'auto', label: '跟随主题' },
  { value: 'light', label: '浅色纸面' },
  { value: 'dark', label: '深色纸面' },
];

export function SandboxedHtmlFrame(props: SandboxedHtmlFrameProps) {
  const hostTheme = useHostTheme();
  const [internalMode, setInternalMode] = React.useState<SandboxedPaperMode>(props.paperMode ?? 'auto');
  const selectedMode = props.paperMode ?? internalMode;
  const resolvedMode = selectedMode !== 'auto' ? selectedMode : hostTheme;
  const patched = /<html(?:\s+[^>]*?)?>/iu.test(props.srcDoc)
    ? props.srcDoc.replace(/<html(?:\s+[^>]*?)?>/iu, `<html lang="zh-CN" data-fui-paper="${resolvedMode}">`)
    : `<!doctype html><html lang="zh-CN" data-fui-paper="${resolvedMode}"><head><meta charset="utf-8"></head><body>${props.srcDoc}</body></html>`;

  const iframeEl = React.createElement('iframe', {
    title: props.title,
    sandbox: '',
    referrerPolicy: 'no-referrer',
    srcDoc: patched,
    className: ['fui-sandbox-frame', props.className].filter(Boolean).join(' '),
    'data-paper-mode': resolvedMode,
  });

  if (!props.showPaperControls) return iframeEl;

  const selectMode = (next: SandboxedPaperMode) => {
    setInternalMode(next);
    props.onPaperModeChange?.(next);
  };

  return React.createElement(
    'div',
    { className: 'fui-sandbox-wrap' },
    React.createElement(
      'div',
      { className: 'fui-sandbox-toolbar', role: 'radiogroup', 'aria-label': '阅读纸面模式' },
      ...PAPER_MODES.map((opt) =>
        React.createElement(
          'button',
          {
            key: opt.value,
            type: 'button',
            role: 'radio',
            'aria-checked': selectedMode === opt.value,
            className: 'fui-pill',
            'data-selected': selectedMode === opt.value ? 'true' : 'false',
            onClick: () => selectMode(opt.value),
          },
          opt.label,
        ),
      ),
    ),
    iframeEl,
  );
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
  const titleId = useStableId('quick-title');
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
        'aria-labelledby': titleId,
        tabIndex: -1,
        style: { maxHeight: `${layout.maxHeight}px` },
      },
      React.createElement(
        'header',
        { className: 'fui-topbar' },
        React.createElement('strong', { id: titleId }, props.title),
        React.createElement('button', { ref: closeRef, type: 'button', className: 'fui-btn', onClick: props.onClose }, '收起'),
      ),
      props.children,
    ),
  );
}

export interface FloatingBatchBarProps {
  selectedCount: number;
  unit?: string;
  actions: React.ReactNode;
  onClearSelection: () => void;
  clearLabel?: string;
  className?: string;
}

/** Elevated floating multi-select action island (CORP-DSH-DESIGN-046). */
export function FloatingBatchBar(props: FloatingBatchBarProps) {
  const barRef = React.useRef<HTMLDivElement | null>(null);
  const open = props.selectedCount > 0;
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: barRef });
  if (!presence.mounted) return null;
  const unit = props.unit ?? '项';
  return React.createElement(
    'div',
    {
      ref: barRef,
      className: ['fui-batch-bar', props.className].filter(Boolean).join(' '),
      'data-motion': presence.phase,
      role: 'region',
      'aria-label': '批量操作',
    },
    React.createElement('span', { className: 'fui-count' }, `已选 ${props.selectedCount} ${unit}`),
    React.createElement('div', { className: 'fui-subtoolbar-group' }, props.actions),
    React.createElement(
      'button',
      { type: 'button', className: 'fui-btn', 'data-variant': 'ghost', onClick: props.onClearSelection },
      props.clearLabel ?? '取消选择',
    ),
  );
}

export interface ActionToastProps {
  open: boolean;
  tone?: 'neutral' | 'success' | 'warn' | 'danger' | 'pending';
  message: React.ReactNode;
  undoLabel?: string;
  onUndo?: () => void;
  onDismiss?: () => void;
  className?: string;
}

/**
 * S6 transient action feedback with optional 1-click Undo (`CORP-DSH-DESIGN-043 §3 S6`
 * & `CORP-DSH-DESIGN-046 §5.1.2`). Strictly suppresses `'pending'` state toasts.
 */
export function ActionToast(props: ActionToastProps) {
  const toastRef = React.useRef<HTMLDivElement | null>(null);
  const effectiveOpen = Boolean(props.open && props.tone !== 'pending');
  const presence = useAnimatedPresence(effectiveOpen, { exitMs: 110, elementRef: toastRef });
  if (!presence.mounted) return null;
  const tone = props.tone && props.tone !== 'pending' ? props.tone : 'neutral';
  return React.createElement(
    'div',
    {
      ref: toastRef,
      className: ['fui-toast-card', props.className].filter(Boolean).join(' '),
      'data-tone': tone,
      'data-motion': presence.phase,
      role: tone === 'danger' ? 'alert' : 'status',
      'aria-live': 'polite',
    },
    React.createElement('span', { className: 'fui-banner-msg' }, props.message),
    React.createElement(
      'span',
      { className: 'fui-subtoolbar-group' },
      props.onUndo
        ? React.createElement(
            'button',
            { type: 'button', className: 'fui-btn', onClick: props.onUndo },
            props.undoLabel ?? '撤销',
          )
        : null,
      props.onDismiss
        ? React.createElement(
            'button',
            { type: 'button', className: 'fui-btn', 'data-variant': 'ghost', 'aria-label': '关闭提示', onClick: props.onDismiss },
            '×',
          )
        : null,
    ),
  );
}

export interface MetricInlineItem {
  id: string;
  label: React.ReactNode;
  value: number | null | undefined;
  unit?: string;
  tone?: 'neutral' | 'accent' | 'success' | 'warn' | 'danger';
  hideWhenZero?: boolean;
}

/**
 * Compact honest metric strip (`CORP-DSH-DESIGN-046 §6.4`): replaces giant all-zero
 * stat cards with tabular inline metrics, omitting `hideWhenZero` items when 0
 * and never fabricating `0` for `null`/`undefined`.
 */
export function MetricInlineStrip(props: { items: MetricInlineItem[]; className?: string }) {
  const visible = props.items.filter((item) => !(item.hideWhenZero && item.value === 0));
  if (visible.length === 0) return null;
  return React.createElement(
    'div',
    { className: ['fui-metric-strip', props.className].filter(Boolean).join(' ') },
    ...visible.map((item) =>
      React.createElement(
        'span',
        {
          key: item.id,
          className: 'fui-metric-item',
          'data-tone': item.tone ?? 'neutral',
        },
        React.createElement('span', null, item.label),
        React.createElement(CountText, {
          value: item.value,
          unit: item.unit,
          className: 'fui-metric-value',
        }),
      ),
    ),
  );
}
