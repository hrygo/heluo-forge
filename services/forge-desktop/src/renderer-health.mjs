/**
 * How a page's renderer process ending is answered, and how long a page that
 * stops answering is waited for. The state is kept here, apart from Electron:
 * the window controller feeds it the events it sees and carries out the
 * decision. The clock and the timers are injected, so a whole window of
 * crashes and a grace period can be read offline.
 *
 * A renderer that exits cleanly is normal — a same-origin navigation can swap
 * the process — and is not a crash. Every other ending is counted in a sliding
 * window: the first auto reloads wait and try again, and a renderer that keeps
 * ending within the window is left on the status page for the user instead of
 * being reloaded forever. An unresponsive page is waited for once; when the
 * grace period passes without a responsive event, the caller is told and may
 * ask again.
 *
 * Two endings bypass the retry budget and fall back at once, keeping their own
 * code: a renderer that could not launch (`launch-failed`) and one whose
 * integrity check failed (`integrity-failure`). Retrying either only burns the
 * budget and then misreports the cause as a generic crash loop, hiding the
 * guidance written for that cause.
 */

/** The stable code for a renderer ending, named after the Electron reason. */
const RENDERER_CODES = Object.freeze({
  crashed: 'RENDERER_CRASHED',
  oom: 'RENDERER_OOM',
  killed: 'RENDERER_KILLED',
  'abnormal-exit': 'RENDERER_ABNORMAL_EXIT',
  'launch-failed': 'RENDERER_LAUNCH_FAILED',
  'integrity-failure': 'RENDERER_INTEGRITY_FAILURE',
  'clean-exit': 'RENDERER_CLEAN_EXIT',
});

/** The code a renderer ending is shown and logged by. */
export function rendererGoneCode(reason) {
  return Object.hasOwn(RENDERER_CODES, reason) ? RENDERER_CODES[reason] : 'RENDERER_GONE';
}

/** The code of a renderer that ended too often in the window to be reloaded again. */
export const RENDERER_CRASH_LOOP = 'RENDERER_CRASH_LOOP';

/**
 * @param {{maxAutoReloads?: number, windowMs?: number, backoffMs?: number[],
 *   unresponsiveGraceMs?: number, now?: () => number, setTimer?: Function, clearTimer?: Function,
 *   onUnresponsiveTimeout?: () => void}} [options]
 *   `now` is in milliseconds; `onUnresponsiveTimeout` runs once per armed
 *   grace period, and only while the period is still waiting.
 * @returns {{onGone: Function, onUnresponsive: Function, onResponsive: Function,
 *   waitAgain: Function, reset: Function, dispose: Function, snapshot: Function}}
 */
export function createRendererHealth({
  maxAutoReloads = 2,
  windowMs = 60_000,
  backoffMs = [1_000, 3_000],
  unresponsiveGraceMs = 15_000,
  now = () => performance.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  onUnresponsiveTimeout = () => {},
} = {}) {
  const crashes = [];
  let graceTimer = null;
  let waiting = false;
  let disposed = false;

  function clearGrace() {
    if (graceTimer !== null) {
      clearTimer(graceTimer);
      graceTimer = null;
    }
    waiting = false;
  }

  /**
   * A renderer ended: whether it is normal, whether to reload it after a
   * backoff, or whether it has ended too often and must be left to the user.
   */
  function onGone(details) {
    const reason = typeof details?.reason === 'string' ? details.reason : null;
    const code = rendererGoneCode(reason);
    // The page is no longer unresponsive; a pending prompt belongs to a page
    // that has just ended.
    clearGrace();
    if (reason === 'clean-exit') return { action: 'ignore', code, reason };
    if (disposed) return { action: 'ignore', code, reason };
    const at = now();
    const cutoff = at - windowMs;
    while (crashes.length > 0 && crashes[0] <= cutoff) crashes.shift();
    crashes.push(at);
    const attempt = crashes.length;
    // A renderer that could not launch or failed its integrity check will not
    // come back on a reload: fall back at once with its own code, so the
    // guidance for that cause is what the user sees.
    if (reason === 'launch-failed' || reason === 'integrity-failure') {
      return { action: 'fallback', code, reasonCode: code, reason, attempt };
    }
    if (attempt > maxAutoReloads) {
      return { action: 'fallback', code: RENDERER_CRASH_LOOP, reasonCode: code, reason, attempt };
    }
    // `maxAutoReloads` can be larger than the backoff list: the last delay stands in.
    const delayMs = backoffMs.length === 0 ? 0 : backoffMs[Math.min(attempt - 1, backoffMs.length - 1)];
    return { action: 'reload', code, reason, attempt, delayMs };
  }

  /** Wait out the grace period after an unresponsive event; already waiting says nothing. */
  function onUnresponsive() {
    if (disposed || waiting) return false;
    waiting = true;
    const timer = setTimer(() => {
      graceTimer = null;
      if (!waiting || disposed) return;
      waiting = false;
      onUnresponsiveTimeout();
    }, unresponsiveGraceMs);
    timer?.unref?.();
    graceTimer = timer;
    return true;
  }

  /** The page answered again: end the wait; false when nothing was waiting. */
  function onResponsive() {
    if (!waiting) return false;
    clearGrace();
    return true;
  }

  /** The user chose to wait again: a new grace period, with the same one timeout. */
  function waitAgain() {
    clearGrace();
    return onUnresponsive();
  }

  /** A new start or a user's retry: earlier crashes no longer count. */
  function reset() {
    crashes.length = 0;
  }

  function dispose() {
    disposed = true;
    clearGrace();
    crashes.length = 0;
  }

  /** What the tests read: the crashes still in the window, and whether a grace period runs. */
  function snapshot() {
    return { crashes: crashes.length, waiting };
  }

  return { onGone, onUnresponsive, onResponsive, waitAgain, reset, dispose, snapshot };
}
