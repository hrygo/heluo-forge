import type * as React from 'react';

export type BannerLevel = 'p1' | 'p2' | 'p3' | 'p4';
export interface BannerItem {
  id: string;
  level: BannerLevel;
  message: React.ReactNode;
  action?: React.ReactNode;
}
export declare function UnifiedBannerSlot(props: { items: BannerItem[]; className?: string }): React.ReactElement | null;

export interface PluginPageShellProps {
  title?: React.ReactNode;
  topbarLeading?: React.ReactNode;
  topbarTrailing?: React.ReactNode;
  banners?: BannerItem[];
  className?: string;
  errorTitle?: string;
  children?: React.ReactNode;
}
export declare function PluginPageShell(props: PluginPageShellProps): React.ReactElement;
export declare function SplitWorkbench(props: {
  activeView?: 'list' | 'detail';
  list: React.ReactNode;
  detail: React.ReactNode;
  className?: string;
}): React.ReactElement;
export declare function CanvasWorkbench(props: {
  size?: 'sm' | 'md' | 'lg';
  triagePane?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}): React.ReactElement;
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

export type WorkspaceStateKind = 'loading' | 'empty' | 'error' | 'degraded' | 'auth-required' | 'unavailable';
export declare function WorkspaceState(props: {
  kind: WorkspaceStateKind;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  requestId?: string | null;
}): React.ReactElement;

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
export declare function SandboxedHtmlFrame(props: {
  title: string;
  srcDoc: string;
  paperMode?: 'auto' | 'light' | 'dark';
  className?: string;
}): React.ReactElement;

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
