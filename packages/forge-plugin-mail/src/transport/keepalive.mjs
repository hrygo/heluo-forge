/**
 * Low-frequency read-only `ping` keepalive with strict 3-state triage
 * (`CORP-DSH-DESIGN-040K §6`, `M2-A2`).
 *
 * - Default interval: `900s` (clamped to `300..3600s`).
 * - `alive`: keep active, reset backoff, update `lastVerifiedAt`.
 * - `request-error` / `health-inconclusive`: bounded backoff, NEVER refreshes or prompts login.
 * - `api-rejected`: triggers single-flight silent renewal via Host transport;
 *   if `AUTH_INTERACTIVE_REQUIRED`, marks `SESSION_EXPIRED` and stops keepalive.
 */

export const DEFAULT_KEEPALIVE_INTERVAL_SEC = 900;
export const MIN_KEEPALIVE_INTERVAL_SEC = 300;
export const MAX_KEEPALIVE_INTERVAL_SEC = 3600;
const MAX_BACKOFF_MULTIPLIER = 4;

export const PING_PAYLOAD = Object.freeze({
  fid: 1,
  start: 0,
  limit: 1,
  mode: 'count',
  returnTotal: true,
});

export function clampKeepaliveIntervalSec(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_KEEPALIVE_INTERVAL_SEC;
  return Math.max(MIN_KEEPALIVE_INTERVAL_SEC, Math.min(MAX_KEEPALIVE_INTERVAL_SEC, Math.trunc(n)));
}

/**
 * Create a keepalive runner controlled by IAM active state and explicit stop().
 */
export function createKeepaliveRunner({
  intervalSec = DEFAULT_KEEPALIVE_INTERVAL_SEC,
  ping,
  onAlive = () => {},
  onInconclusive = () => {},
  onApiRejected,
  onAccountMismatch = () => {},
  onSessionExpired = () => {},
  isActive = () => true,
  setTimer = (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimer = (t) => clearTimeout(t),
}) {
  const baseMs = clampKeepaliveIntervalSec(intervalSec) * 1000;
  let stopped = false;
  let timer = null;
  let backoffStep = 0;
  let inFlight = false;

  function scheduleNext(multiplier = 1) {
    if (stopped) return;
    if (timer) clearTimer(timer);
    timer = setTimer(() => {
      void runOnce();
    }, baseMs * multiplier);
  }

  async function runOnce() {
    if (stopped || inFlight) return { status: 'skipped' };
    if (!isActive()) {
      stop();
      return { status: 'stopped' };
    }
    inFlight = true;
    try {
      const outcome = await ping(PING_PAYLOAD);
      if (stopped) return { status: 'stopped' };
      const status = outcome?.status;

      if (status === 'alive') {
        backoffStep = 0;
        onAlive(outcome);
        scheduleNext(1);
        return { status: 'alive' };
      }

      if (status === 'api-rejected') {
        if (typeof onApiRejected !== 'function') {
          stop();
          onSessionExpired();
          return { status: 'session-expired' };
        }
        const renewed = await onApiRejected();
        if (stopped) return { status: 'stopped' };
        if (renewed?.ok === true) {
          backoffStep = 0;
          onAlive(renewed);
          scheduleNext(1);
          return { status: 'renewed' };
        }
        if (renewed?.code === 'AUTH_ACCOUNT_MISMATCH') {
          stop();
          onAccountMismatch();
          return { status: 'account-mismatch' };
        }
        if (renewed?.code === 'AUTH_INTERACTIVE_REQUIRED') {
          stop();
          onSessionExpired();
          return { status: 'session-expired' };
        }
        backoffStep = Math.min(backoffStep + 1, MAX_BACKOFF_MULTIPLIER);
        onInconclusive({ status: 'request-error' });
        scheduleNext(Math.max(1, backoffStep));
        return { status: 'inconclusive' };
      }

      // `request-error` or `health-inconclusive`: bounded backoff, NEVER refresh or popup.
      backoffStep = Math.min(backoffStep + 1, MAX_BACKOFF_MULTIPLIER);
      onInconclusive({ status: status === 'request-error' ? 'request-error' : 'health-inconclusive' });
      scheduleNext(Math.max(1, backoffStep));
      return { status: 'inconclusive' };
    } catch {
      if (stopped) return { status: 'stopped' };
      backoffStep = Math.min(backoffStep + 1, MAX_BACKOFF_MULTIPLIER);
      onInconclusive({ status: 'request-error' });
      scheduleNext(Math.max(1, backoffStep));
      return { status: 'inconclusive' };
    } finally {
      inFlight = false;
    }
  }

  function resume() {
    if (!stopped) return;
    stopped = false;
    backoffStep = 0;
    if (!inFlight) scheduleNext(1);
  }

  function stop() {
    stopped = true;
    if (timer) {
      clearTimer(timer);
      timer = null;
    }
  }

  return {
    start() {
      stopped = false;
      backoffStep = 0;
      if (!inFlight) scheduleNext(1);
    },
    resume,

    stop,
    runOnce,
    isStopped: () => stopped,
  };
}
