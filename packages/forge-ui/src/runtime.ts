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

export function isImeEvent(event: { isComposing?: boolean; keyCode?: number } | null | undefined): boolean {
  if (!event) return false;
  return Boolean(event.isComposing) || event.keyCode === 229;
}

/**
 * Modal focus containment: move focus in, trap Tab/Shift+Tab, close on Escape
 * (with IME guard), and restore trigger focus on close/unmount.
 */
export function useModalFocus(
  active: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  initialFocusRef: React.RefObject<HTMLElement | null>,
  onEscape: () => void,
): void {
  const onEscapeRef = React.useRef(onEscape);
  onEscapeRef.current = onEscape;

  React.useEffect(() => {
    if (!active || typeof document === 'undefined') return undefined;
    const previous = typeof HTMLElement === 'function' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const initial = initialFocusRef.current ?? containerRef.current;
    initial?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeEvent(event)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onEscapeRef.current();
        return;
      }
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

const RESERVED_HOST_COMBOS = new Set(['mod+k', 'mod+b']);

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
