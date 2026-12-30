import type * as React from 'react';

export type BannerLevel = 'p1' | 'p2' | 'p3' | 'p4';
export interface BannerItem {
  id: string;
  level: BannerLevel;
  message: React.ReactNode;
  action?: React.ReactNode;
  dismissible?: boolean;
}
export declare function UnifiedBannerSlot(props: {
  items: BannerItem[];
  onDismiss?: (id: string) => void;
  className?: string;
}): React.ReactElement | null;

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
export declare function PluginPageShell(props: PluginPageShellProps): React.ReactElement;

export interface SplitWorkbenchProps {
  activeView?: 'list' | 'detail';
  list: React.ReactNode;
  detail: React.ReactNode;
  onBack?: () => void;
  backLabel?: React.ReactNode;
  className?: string;
}
export declare function SplitWorkbench(props: SplitWorkbenchProps): React.ReactElement;

export interface CanvasWorkbenchProps {
  size?: 'sm' | 'md' | 'lg';
  triagePane?: React.ReactNode;
  triageTitle?: React.ReactNode;
  triageOpen?: boolean;
  onTriageClose?: () => void;
  children?: React.ReactNode;
  className?: string;
}
export declare function CanvasWorkbench(props: CanvasWorkbenchProps): React.ReactElement;

export declare function SubToolbar(props: {
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  batchBar?: React.ReactNode | null;
  className?: string;
}): React.ReactElement;
export declare function FilterPopover(props: {
  label?: string;
  activeCount: number;
  onClear?: () => void;
  children?: React.ReactNode;
}): React.ReactElement;
export declare function SideDrawer(props: {
  open: boolean;
  title: React.ReactNode;
  width?: 'default' | 'wide';
  dirtyGuard?: () => boolean;
  onClose: () => void;
  children?: React.ReactNode;
}): React.ReactElement | null;

export interface SkeletonListProps {
  rows?: number;
  showAvatar?: boolean;
  compact?: boolean;
  className?: string;
}
export declare function SkeletonList(props: SkeletonListProps): React.ReactElement;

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
export declare function WorkspaceState(props: WorkspaceStateProps): React.ReactElement;

export interface CountTextProps {
  scope?: 'loaded' | 'matching' | 'total';
  value: number | null | undefined;
  unit?: string;
  className?: string;
  ariaLabel?: string;
}
export declare function CountText(props: CountTextProps): React.ReactElement;
export declare function StatusPill(props: {
  tone?: 'neutral' | 'accent' | 'success' | 'warn' | 'danger';
  label: React.ReactNode;
  className?: string;
}): React.ReactElement;

export interface AvatarBadgeProps {
  name?: string | null;
  seed?: string | null;
  className?: string;
  size?: number;
}
export declare function AvatarBadge(props: AvatarBadgeProps): React.ReactElement;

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
export declare function C3ConfirmModal(props: C3ConfirmModalProps): React.ReactElement | null;
export declare function SettingsCard(props: {
  title: React.ReactNode;
  trailing?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}): React.ReactElement;
export declare function DiagnosticDrawer(props: {
  summary?: string;
  details: React.ReactNode;
  className?: string;
}): React.ReactElement;

export type SandboxedPaperMode = 'auto' | 'light' | 'dark';
export interface SandboxedHtmlFrameProps {
  title: string;
  srcDoc: string;
  paperMode?: SandboxedPaperMode;
  showPaperControls?: boolean;
  onPaperModeChange?: (mode: SandboxedPaperMode) => void;
  className?: string;
}
export declare function SandboxedHtmlFrame(props: SandboxedHtmlFrameProps): React.ReactElement;

export interface QuickOverlayLayout {
  tier: 'normal' | 'compact' | 'minimal';
  maxHeight: number;
  showSecondaryMeta: boolean;
  bannerBudget: number;
}
export declare function resolveQuickOverlayLayout(availableHeight: number, bannerCount?: number): QuickOverlayLayout;
export declare function ComposerCapsule(props: {
  label: React.ReactNode;
  count?: number | null;
  dotTone?: 'idle' | 'accent' | 'success' | 'warn' | 'danger';
  expanded?: boolean;
  onClick: () => void;
  className?: string;
}): React.ReactElement;
export declare function QuickOverlay(props: {
  open: boolean;
  availableHeight?: number;
  bannerCount?: number;
  title: React.ReactNode;
  onClose: () => void;
  children?: React.ReactNode;
}): React.ReactElement | null;

export interface FloatingBatchBarProps {
  selectedCount: number;
  unit?: string;
  actions: React.ReactNode;
  onClearSelection: () => void;
  clearLabel?: string;
  className?: string;
}
export declare function FloatingBatchBar(props: FloatingBatchBarProps): React.ReactElement | null;

export interface ActionToastProps {
  open: boolean;
  tone?: 'neutral' | 'success' | 'warn' | 'danger' | 'pending';
  message: React.ReactNode;
  undoLabel?: string;
  onUndo?: () => void;
  onDismiss?: () => void;
  className?: string;
}
export declare function ActionToast(props: ActionToastProps): React.ReactElement | null;

export interface MetricInlineItem {
  id: string;
  label: React.ReactNode;
  value: number | null | undefined;
  unit?: string;
  tone?: 'neutral' | 'accent' | 'success' | 'warn' | 'danger';
  hideWhenZero?: boolean;
}
export declare function MetricInlineStrip(props: {
  items: MetricInlineItem[];
  className?: string;
}): React.ReactElement | null;
