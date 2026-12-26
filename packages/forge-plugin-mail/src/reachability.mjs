/**
 * Mail plugin webmail reachability probe and lazy TTL cache.
 *
 * Architectural exception: unlike `dev`/`office` network-zone extensions,
 * `@heluo/forge-plugin-mail` gates its visibility across the entire user
 * journey on whether the configured `plugin.mail.webmailUrl` (provisioned
 * via `HELUO_RELEASE_CONFIG`) is directly reachable. Because the enterprise
 * webmail origin is publicly reachable, this enables public-network testing
 * while keeping the mail plugin completely invisible to unreachable users.
 */

export const DEFAULT_REACHABILITY_TIMEOUT_MS = 4000;
export const DEFAULT_REACHABLE_TTL_MS = 60_000;
export const DEFAULT_UNREACHABLE_TTL_MS = 15_000;

/**
 * Validate and extract the `https:` origin of a configured `webmailUrl`.
 * Returns `null` for missing, non-HTTPS, or credential-bearing URLs.
 *
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
export function normalizeWebmailProbeOrigin(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  return parsed.origin;
}

/**
 * Probe whether `webmailUrl` responds with any valid HTTP 1xx-5xx status.
 * Uses unauthenticated `GET <origin>/` with `redirect: 'manual'` and
 * `credentials: 'omit'`, cancels any response body immediately, and never throws.
 *
 * @param {unknown} webmailUrl
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<{ reachable: boolean, reason: 'ok' | 'unreachable' | 'config-missing', status?: number }>}
 */
export async function probeWebmailReachability(
  webmailUrl,
  { fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_REACHABILITY_TIMEOUT_MS } = {},
) {
  const origin = normalizeWebmailProbeOrigin(webmailUrl);
  if (origin === null) {
    return { reachable: false, reason: 'config-missing' };
  }
  if (typeof fetchImpl !== 'function') {
    return { reachable: false, reason: 'unreachable' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      controller.abort(Object.assign(new Error('webmail reachability probe timed out'), { name: 'TimeoutError' }));
    }
  }, Math.max(100, Number(timeoutMs) || DEFAULT_REACHABILITY_TIMEOUT_MS));
  timer.unref?.();

  try {
    const response = await fetchImpl(`${origin}/`, {
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      signal: controller.signal,
    });
    void response?.body?.cancel?.().catch(() => {});
    const status = Number(response?.status);
    if (Number.isInteger(status) && status >= 100 && status <= 599) {
      return { reachable: true, reason: 'ok', status };
    }
    return { reachable: false, reason: 'unreachable' };
  } catch {
    return { reachable: false, reason: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Lazy, single-flight, TTL-cached reachability monitor.
 * Never performs network I/O on construction (zero synchronous startup network calls).
 *
 * @param {{
 *   getWebmailUrl: () => string | null,
 *   probe?: (url: string) => Promise<{ reachable: boolean, reason?: string }>,
 *   reachableTtlMs?: number,
 *   unreachableTtlMs?: number,
 *   clock?: () => number,
 * }} options
 */
export function createReachabilityMonitor({
  getWebmailUrl,
  probe = probeWebmailReachability,
  reachableTtlMs = DEFAULT_REACHABLE_TTL_MS,
  unreachableTtlMs = DEFAULT_UNREACHABLE_TTL_MS,
  clock = () => Date.now(),
}) {
  let cached = null;
  let cachedUrl = null;
  let inFlight = null;
  let inFlightUrl = null;
  let generation = 0;

  async function check({ force = false } = {}) {
    const url = normalizeWebmailProbeOrigin(getWebmailUrl?.() ?? null);
    if (url === null) {
      cachedUrl = null;
      cached = Object.freeze({
        visible: false,
        reachable: false,
        reason: 'config-missing',
        checkedAt: clock(),
      });
      return cached;
    }

    const now = clock();
    if (!force && cached && cachedUrl === url) {
      const ttl = cached.reachable ? reachableTtlMs : unreachableTtlMs;
      if (now - cached.checkedAt < ttl) {
        return cached;
      }
    }

    if (!force && inFlight && inFlightUrl === url) {
      return inFlight;
    }

    const gen = ++generation;
    inFlightUrl = url;
    const run = Promise.resolve()
      .then(() => probe(url))
      .then((outcome) => {
        const reachable = outcome?.reachable === true;
        const reason = reachable
          ? 'ok'
          : (outcome?.reason === 'config-missing' ? 'config-missing' : 'unreachable');
        const snapshot = Object.freeze({
          visible: reachable,
          reachable,
          reason,
          checkedAt: clock(),
        });
        if (gen === generation) {
          cachedUrl = url;
          cached = snapshot;
        }
        return snapshot;
      })
      .catch(() => {
        const snapshot = Object.freeze({
          visible: false,
          reachable: false,
          reason: 'unreachable',
          checkedAt: clock(),
        });
        if (gen === generation) {
          cachedUrl = url;
          cached = snapshot;
        }
        return snapshot;
      })
      .finally(() => {
        if (inFlight === run) {
          inFlight = null;
          inFlightUrl = null;
        }
      });

    inFlight = run;
    return run;
  }

  return {
    check,
    getCached() {
      return cached;
    },
    reset() {
      generation += 1;
      cached = null;
      cachedUrl = null;
      inFlight = null;
      inFlightUrl = null;
    },
  };
}
