/**
 * System power and screen-lock event coordinator for the desktop shell.
 *
 * Isolates Electron `powerMonitor` subscription, sleep duration tracking,
 * debounce timers, and cleanup from Electron/OS primitives so all timing rules
 * can be verified deterministically with a fake clock in offline tests.
 */

const DEFAULT_PROBE_DELAY_MS = 3_000;
const DEFAULT_UPDATE_DELAY_MS = 12_000;

/**
 * Attach power/lock/shutdown listeners to `powerMonitor` when supported.
 *
 * Returns a `{ dispose() }` handle, or `null` when `powerMonitor` does not
 * expose `.on()` (e.g. headless test stand-ins that omit it).
 *
 * @param {{
 *   powerMonitor?: { on?: Function, off?: Function, removeListener?: Function } | null,
 *   log?: { info?: Function, debug?: Function },
 *   now?: () => number,
 *   setTimer?: (fn: Function, ms: number) => unknown,
 *   clearTimer?: (id: unknown) => void,
 *   onSuspend?: () => void,
 *   onResume?: (info: { sleepDurationMs: number }) => void,
 *   onResumeProbe?: (info: { sleepDurationMs: number }) => void,
 *   onResumeUpdateCheck?: () => void,
 *   onOsShutdown?: () => void,
 *   probeDelayMs?: number,
 *   updateDelayMs?: number,
 *   updateIntervalMs?: number,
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
  onResumeUpdateCheck,
  onOsShutdown,
  probeDelayMs = DEFAULT_PROBE_DELAY_MS,
  updateDelayMs = DEFAULT_UPDATE_DELAY_MS,
  updateIntervalMs,
} = {}) {
  if (typeof powerMonitor?.on !== 'function') return null;

  let disposed = false;
  let suspendedAt = null;
  let probeTimer = null;
  let updateTimer = null;

  function clearPendingTimers() {
    if (probeTimer !== null) {
      clearTimer(probeTimer);
      probeTimer = null;
    }
    if (updateTimer !== null) {
      clearTimer(updateTimer);
      updateTimer = null;
    }
  }

  function scheduleTimer(delayMs, callback, assign) {
    const timer = setTimer(() => {
      assign(null);
      if (!disposed) callback();
    }, delayMs);
    timer?.unref?.();
    assign(timer);
  }

  function handleSuspend() {
    if (disposed) return;
    suspendedAt = now();
    log?.info?.('power.suspend');
    clearPendingTimers();
    onSuspend?.();
  }

  function handleResume() {
    if (disposed) return;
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

  return { dispose };
}
