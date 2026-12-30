import type * as React from 'react';

export type HostTheme = 'light' | 'dark';

export declare function injectPluginStyles(
  pluginId: string,
  styleKey: string,
  cssText: string,
): (() => void) | null;
export declare function detectHostTheme(): HostTheme;
export declare function useHostTheme(): HostTheme;
export declare function isImeEvent(event: { isComposing?: boolean; keyCode?: number } | null | undefined): boolean;
export declare function useModalFocus(
  active: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  initialFocusRef: React.RefObject<HTMLElement | null>,
  onEscape: () => void,
): void;

export type MotionPhase = 'open' | 'closing';

export interface AnimatedPresenceOptions {
  exitMs?: number;
  elementRef?: React.RefObject<HTMLElement | null>;
}

export interface AnimatedPresenceResult {
  mounted: boolean;
  phase: MotionPhase;
}

export declare function useAnimatedPresence(
  open: boolean,
  options?: AnimatedPresenceOptions,
): AnimatedPresenceResult;

export type PopoverPlacement = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';

export interface FixedPopoverOptions {
  align?: 'left' | 'right';
  minWidth?: number;
  maxWidth?: number;
  maxHeight?: number;
  zIndex?: number;
  gap?: number;
  matchAnchorWidth?: boolean;
  popoverRef?: React.RefObject<HTMLElement | null>;
}

export interface FixedPopoverResult {
  style: React.CSSProperties | undefined;
  placement: PopoverPlacement;
}

export declare function useFixedPopoverStyle(
  open: boolean,
  anchorRef: React.RefObject<HTMLElement | null>,
  options?: FixedPopoverOptions,
): FixedPopoverResult;

export interface InlineConfirmState<T = string> {
  armed: T | null;
  arm: (target: T) => void;
  disarm: () => void;
  isArmed: (target: T) => boolean;
}

export declare function useInlineConfirm<T = string>(timeoutMs?: number): InlineConfirmState<T>;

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
export declare function useScopedHotkeys(
  bindings: HotkeyBinding[],
  options?: ScopedHotkeyOptions,
): void;

export declare function createSingleErrorReader(
  errorMap: Readonly<Record<string, string>>,
  fallback?: string,
): (error: unknown) => { code: string; message: string; isProgramError: boolean };

export interface PluginErrorBoundaryProps {
  title?: string;
  children?: React.ReactNode;
}
export declare const PluginErrorBoundary: React.ComponentType<PluginErrorBoundaryProps>;
