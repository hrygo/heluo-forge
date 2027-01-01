import * as React from 'react';

export interface UseUndoCountdownOptions {
  /** Tick interval in milliseconds. Defaults to `100`. */
  intervalMs?: number;
  /** Fired at most once per unique `cancelBeforeIso` when the window expires. */
  onExpire?: () => void;
}

export interface UseUndoCountdownResult {
  /** Current epoch timestamp (ms), refreshed while the countdown is active. */
  nowMs: number;
  /** Parsed deadline timestamp (ms), or `NaN` when inactive or invalid. */
  cancelBeforeMs: number;
  /** Remaining milliseconds clamped to `>= 0`. */
  remainingMs: number;
  /** True while `active` and `nowMs < cancelBeforeMs`. */
  isActive: boolean;
  /** True when `active` and a valid deadline has expired. */
  isExpired: boolean;
}

/**
 * Shared countdown hook for the mail undo-send window.
 * Clears its timer on unmount, deactivation, or expiry and prevents duplicate
 * `onExpire` notifications for the same deadline string.
 */
export function useUndoCountdown(
  cancelBeforeIso: string | null | undefined,
  active: boolean,
  options: UseUndoCountdownOptions = {},
): UseUndoCountdownResult {
  const intervalMs = options.intervalMs ?? 100;
  const onExpireRef = React.useRef(options.onExpire);
  onExpireRef.current = options.onExpire;
  const expiredKeyRef = React.useRef<string | null>(null);

  const cancelBeforeMs = active && cancelBeforeIso ? Date.parse(cancelBeforeIso) : NaN;
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  React.useEffect(() => {
    if (!active || !Number.isFinite(cancelBeforeMs) || !cancelBeforeIso) {
      expiredKeyRef.current = null;
      return undefined;
    }
    const initNow = Date.now();
    setNowMs(initNow);
    if (initNow >= cancelBeforeMs) {
      if (expiredKeyRef.current !== cancelBeforeIso) {
        expiredKeyRef.current = cancelBeforeIso;
        onExpireRef.current?.();
      }
      return undefined;
    }
    expiredKeyRef.current = null;
    const timerHost = typeof window !== 'undefined' && typeof window.setInterval === 'function' && typeof window.clearInterval === 'function'
      ? window
      : globalThis;
    const timer = timerHost.setInterval(() => {
      const curr = Date.now();
      setNowMs(curr);
      if (curr >= cancelBeforeMs) {
        timerHost.clearInterval(timer);
        if (expiredKeyRef.current !== cancelBeforeIso) {
          expiredKeyRef.current = cancelBeforeIso;
          onExpireRef.current?.();
        }
      }
    }, intervalMs);
    return () => {
      timerHost.clearInterval(timer);
    };
  }, [active, cancelBeforeIso, cancelBeforeMs, intervalMs]);

  const valid = active && Number.isFinite(cancelBeforeMs);
  const remainingMs = valid ? Math.max(0, cancelBeforeMs - nowMs) : 0;
  return {
    nowMs,
    cancelBeforeMs,
    remainingMs,
    isActive: valid && remainingMs > 0,
    isExpired: valid && remainingMs === 0,
  };
}
