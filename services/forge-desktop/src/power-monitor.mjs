/**
 * System power and screen-lock event coordinator for the desktop shell.
 *
 * Isolates Electron `powerMonitor` subscription, sleep duration tracking,
 * debounce timers, SSE/auth resume recovery coordination, and cleanup from
 * Electron/OS primitives so all timing rules can be verified deterministically
 * with a fake clock in offline tests.
 */

const DEFAULT_PROBE_DELAY_MS = 3_000;
const DEFAULT_UPDATE_DELAY_MS = 12_000;
const DEFAULT_SSE_RECOVER_BACKOFF_MS = [1_500, 3_000, 6_000, 12_000, 30_000];

/**
 * Attach power/lock/shutdown listeners to `powerMonitor` when supported.
 *
 * Returns a `{ dispose(), isSuspended(), retrySseRecovery() }` handle, or `null`
 * when `powerMonitor` does not expose `.on()` (e.g. headless test stand-ins that omit it).
 *
 * @param {{
 *   powerMonitor?: { on?: Function, off?: Function, removeListener?: Function } | null,
 *   log?: { info?: Function, debug?: Function, warn?: Function },
 *   now?: () => number,
 *   setTimer?: (fn: Function, ms: number) => unknown,
 *   clearTimer?: (id: unknown) => void,
 *   onSuspend?: () => void,
 *   onResume?: (info: { sleepDurationMs: number }) => void,
 *   onResumeProbe?: (info: { sleepDurationMs: number }) => void,
 *   onResumeSseRecover?: (info: { sleepDurationMs: number, attempt: number }) => Promise<boolean> | boolean,
 *   onResumeUpdateCheck?: () => void,
 *   onOsShutdown?: () => void,
 *   probeDelayMs?: number,
 *   updateDelayMs?: number,
 *   updateIntervalMs?: number,
 *   sseBackoffMs?: number[],
 * }} input
 */
export function createPowerMonitor({
  powerMonitor,
  log,
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  onSuspend,
  onResume,
  onResumeProbe,
  onResumeSseRecover,
  onResumeUpdateCheck,
  onOsShutdown,
  probeDelayMs = DEFAULT_PROBE_DELAY_MS,
  updateDelayMs = DEFAULT_UPDATE_DELAY_MS,
  updateIntervalMs,
  sseBackoffMs = DEFAULT_SSE_RECOVER_BACKOFF_MS,
} = {}) {
  if (typeof powerMonitor?.on !== 'function') return null;

  let disposed = false;
  let suspended = false;
  let suspendedAt = null;
  let probeTimer = null;
  let updateTimer = null;
  let sseTimer = null;
  let sseEpoch = 0;

  function clearPendingTimers() {
    if (probeTimer !== null) {
      clearTimer(probeTimer);
      probeTimer = null;
    }
    if (updateTimer !== null) {
      clearTimer(updateTimer);
      updateTimer = null;
    }
    if (sseTimer !== null) {
      clearTimer(sseTimer);
      sseTimer = null;
    }
    sseEpoch += 1;
  }

  function scheduleTimer(delayMs, callback, assign) {
    const timer = setTimer(() => {
      assign(null);
      if (!disposed) callback();
    }, delayMs);
    timer?.unref?.();
    assign(timer);
  }

  function scheduleSseRecovery(sleepDurationMs, attempt = 0) {
    if (disposed || suspended || typeof onResumeSseRecover !== 'function') return;
    const epoch = sseEpoch;
    const delayMs = sseBackoffMs[Math.min(attempt, sseBackoffMs.length - 1)] ?? 30_000;
    scheduleTimer(
      delayMs,
      () => {
        if (disposed || suspended || epoch !== sseEpoch) return;
        Promise.resolve(onResumeSseRecover({ sleepDurationMs, attempt }))
          .then((recovered) => {
            if (disposed || suspended || epoch !== sseEpoch) return;
            if (recovered !== true && attempt + 1 < sseBackoffMs.length) {
              scheduleSseRecovery(sleepDurationMs, attempt + 1);
            }
          })
          .catch(() => {
            if (disposed || suspended || epoch !== sseEpoch) return;
            if (attempt + 1 < sseBackoffMs.length) {
              scheduleSseRecovery(sleepDurationMs, attempt + 1);
            }
          });
      },
      (id) => { sseTimer = id; },
    );
  }

  function handleSuspend() {
    if (disposed) return;
    suspended = true;
    suspendedAt = now();
    log?.info?.('power.suspend');
    clearPendingTimers();
    onSuspend?.();
  }

  function handleResume() {
    if (disposed) return;
    suspended = false;
    const sleepDurationMs = suspendedAt !== null ? Math.max(0, now() - suspendedAt) : 0;
    suspendedAt = null;
    log?.info?.('power.resume', { sleepDurationMs });

    onResume?.({ sleepDurationMs });

    if (probeTimer !== null) {
      clearTimer(probeTimer);
      probeTimer = null;
    }
    if (typeof onResumeProbe === 'function') {
      scheduleTimer(
        probeDelayMs,
        () => onResumeProbe({ sleepDurationMs }),
        (id) => { probeTimer = id; },
      );
    }

    if (typeof onResumeSseRecover === 'function') {
      if (sseTimer !== null) {
        clearTimer(sseTimer);
        sseTimer = null;
      }
      sseEpoch += 1;
      scheduleSseRecovery(sleepDurationMs, 0);
    }

    if (
      typeof onResumeUpdateCheck === 'function'
      && Number.isFinite(updateIntervalMs)
      && updateIntervalMs > 0
      && sleepDurationMs >= updateIntervalMs
    ) {
      if (updateTimer !== null) {
        clearTimer(updateTimer);
        updateTimer = null;
      }
      scheduleTimer(
        updateDelayMs,
        () => onResumeUpdateCheck(),
        (id) => { updateTimer = id; },
      );
    }
  }

  function handleLockScreen() {
    if (disposed) return;
    log?.debug?.('power.lock');
  }

  function handleUnlockScreen() {
    if (disposed) return;
    log?.debug?.('power.unlock');
  }

  function handleShutdown() {
    if (disposed) return;
    log?.info?.('power.shutdown');
    onOsShutdown?.();
  }

  const listeners = [
    ['suspend', handleSuspend],
    ['resume', handleResume],
    ['lock-screen', handleLockScreen],
    ['unlock-screen', handleUnlockScreen],
    ['shutdown', handleShutdown],
  ];

  for (const [event, handler] of listeners) {
    powerMonitor.on(event, handler);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearPendingTimers();
    const detach = powerMonitor.off ?? powerMonitor.removeListener;
    if (typeof detach === 'function') {
      for (const [event, handler] of listeners) {
        detach.call(powerMonitor, event, handler);
      }
    }
  }

  return {
    dispose,
    isSuspended: () => suspended,
    retrySseRecovery: () => {
      if (!disposed && !suspended) {
        if (sseTimer !== null) {
          clearTimer(sseTimer);
          sseTimer = null;
        }
        sseEpoch += 1;
        scheduleSseRecovery(0, 0);
      }
    },
  };
}
