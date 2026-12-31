import type * as React from 'react';

export type HostTheme = 'light' | 'dark';

export declare function injectPluginStyles(
  pluginId: string,
  styleKey: string,
  cssText: string,
): (() => void) | null;
export declare function detectHostTheme(): HostTheme;
export declare function useHostTheme(): HostTheme;
export declare function isImeEvent(
  event: { isComposing?: boolean; keyCode?: number; nativeEvent?: { isComposing?: boolean; keyCode?: number } } | null | undefined,
): boolean;
export declare function useModalFocus(
  active: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  initialFocusRef: React.RefObject<HTMLElement | null> | null | undefined,
  onEscape: () => void,
  options?: { escapePriority?: number },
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
  boundarySelector?: string;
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

export declare const RESERVED_HOST_COMBOS: ReadonlySet<string>;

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
export declare function createEscapeStack(maxLayers?: number): EscapeStack;
export declare function useEscapeLayer(
  active: boolean,
  onEscape: () => boolean | void,
  options?: { priority?: number; stack?: EscapeStack },
): void;

export declare const NEXT_SESSION_HANDOFF_KEY: '__next__';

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
export declare function createSessionHandoffStore<TPayload extends Record<string, unknown> = Record<string, unknown>>(
  options?: SessionHandoffOptions,
): SessionHandoffStore<TPayload>;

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
export declare function writeComposerDraft(
  face: ComposerDraftFace | null | undefined,
  text: string,
  options?: WriteComposerDraftOptions,
): Promise<'draft' | 'clipboard' | 'unavailable'>;

export declare function createSingleErrorReader(
  errorMap: Readonly<Record<string, string>>,
  fallback?: string,
): (error: unknown) => { code: string; message: string; isProgramError: boolean };

export interface PluginErrorBoundaryProps {
  title?: string;
  children?: React.ReactNode;
}
export declare const PluginErrorBoundary: React.ComponentType<PluginErrorBoundaryProps>;
