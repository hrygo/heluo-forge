/**
 * The sessions the shell shows identity pages in, and the guard each window in
 * one of them keeps. `iam-login.mjs` signs in; `trusted-open.mjs` lends a kept
 * session to a plugin's authorization page.
 *
 * A sign-in may use a partition of its own, dropped with its browsing data when
 * the attempt ends, or the one persisted partition the shell keeps (`sessionReuse`):
 * its metadata (`iamOrigin`, `principal`) and promoted identity cookies survive
 * process restarts so plugins can reuse the session without re-entering
 * credentials. It is dropped immediately when the Host says the employee signed
 * out, changed account, or lost the client authentication the session was signed
 * in under — the Host's word, read from its stream of the session's state; the
 * shell adds no clock of its own.
 *
 * The handlers of a session are registered once and serve every window in it. A
 * window installs its own guard, found by the web contents a request belongs to;
 * a request that cannot be traced to a guard is refused.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { sessionEndOf, subscribeIamEvents } from './iam-events.mjs';
import { parseWebTarget } from './navigation.mjs';

/** The kept partition: persisted across restarts until explicit sign-out or account change. */
export const IAM_SESSION_PARTITION = 'persist:forge-iam-session';
export const IAM_SESSION_META_SCHEMA = 1;
/** Match the enterprise IAM server-side browser ticket TTL (7 days) when persisting session cookies. */
export const PERSISTED_COOKIE_TTL_SECONDS = 7 * 24 * 3600;

export function parseIamSessionMeta(text) {
  let record;
  try {
    record = JSON.parse(String(text));
  } catch {
    return null;
  }
  if (record === null || typeof record !== 'object' || record.schema !== IAM_SESSION_META_SCHEMA) return null;
  const parsed = parseWebTarget(record.iamOrigin);
  if (parsed === null || parsed.origin !== record.iamOrigin) return null;
  const principal = typeof record.principal === 'string' && record.principal !== '' ? record.principal : null;
  return { iamOrigin: parsed.origin, principal };
}

function createIamSessionMetaStore(path) {
  const usable = typeof path === 'string' && path !== '';
  return {
    exists() {
      return usable && existsSync(path);
    },
    load() {
      if (!usable) return null;
      try {
        return parseIamSessionMeta(readFileSync(path, 'utf8'));
      } catch {
        return null;
      }
    },
    save({ iamOrigin, principal = null }) {
      if (!usable || typeof iamOrigin !== 'string' || iamOrigin === '') return false;
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(
          temporary,
          `${JSON.stringify({ schema: IAM_SESSION_META_SCHEMA, iamOrigin, ...(principal ? { principal } : {}) })}\n`,
          { mode: 0o600 },
        );
        renameSync(temporary, path);
        return true;
      } catch {
        try {
          rmSync(temporary, { force: true });
        } catch {
          // Best-effort cleanup of temp file.
        }
        return false;
      }
    },
    clear() {
      if (!usable) return;
      try {
        rmSync(path, { force: true });
      } catch {
        // Best-effort removal.
      }
    },
  };
}

/**
 * Promote session-only cookies under `iamOrigin` to persistent cookies so they
 * survive process restarts in `persist:forge-iam-session`.
 */
async function persistSessionCookies(session, origin, { now, ttlSeconds, isCurrent }) {
  if (typeof session.cookies?.get !== 'function' || typeof session.cookies?.set !== 'function') return;
  let cookies;
  try {
    cookies = await session.cookies.get({ url: origin });
  } catch {
    return;
  }
  if (!Array.isArray(cookies) || !isCurrent()) return;
  const expirationDate = Math.floor(now() / 1000) + ttlSeconds;
  for (const cookie of cookies) {
    if (!isCurrent()) return;
    if (cookie === null || typeof cookie !== 'object') continue;
    if (cookie.session !== true && cookie.expirationDate !== undefined) continue;
    if (typeof cookie.name !== 'string' || cookie.name === '' || typeof cookie.value !== 'string') continue;
    const details = {
      url: origin,
      name: cookie.name,
      value: cookie.value,
      path: typeof cookie.path === 'string' && cookie.path !== '' ? cookie.path : '/',
      secure: Boolean(cookie.secure),
      httpOnly: Boolean(cookie.httpOnly),
      expirationDate,
      ...(cookie.hostOnly ? {} : (typeof cookie.domain === 'string' && cookie.domain !== '' ? { domain: cookie.domain } : {})),
      ...(typeof cookie.sameSite === 'string' && cookie.sameSite !== '' ? { sameSite: cookie.sameSite } : {}),
    };
    await session.cookies.set(details).catch(() => {});
  }
}

/** Clear any leftover persisted IAM session when sessionReuse is disabled. */
export async function clearPersistedIamSession(electron, { metaPath = null } = {}) {
  const store = createIamSessionMetaStore(metaPath);
  if (!store.exists()) return false;
  store.clear();
  try {
    const session = electron.session.fromPartition(IAM_SESSION_PARTITION, { cache: false });
    await session.closeAllConnections().catch(() => {});
    await Promise.allSettled([session.clearStorageData(), session.clearCache()]);
  } catch {
    // Best-effort cleanup when policy turns off sessionReuse.
  }
  return true;
}

/**
 * The web contents a request came from, by id, or null when Electron names none.
 * A request detail carries the request's own numeric `id` beside them: it is not
 * looked at, and what names the contents is `webContents`, then `webContentsId`.
 */
export function requesterIdOf(details) {
  return details?.webContents?.id ?? details?.webContentsId ?? null;
}

const SUBRESOURCE_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:', 'data:', 'blob:']);

/** Split an IPv6 literal (without brackets) into its eight 16-bit groups, or null when it is not one. */
function ipv6Hextets(text) {
  let input = text;
  try {
    const lastColon = input.lastIndexOf(':');
    const last = input.slice(lastColon + 1);
    if (last.includes('.')) {
      const bytes = last.split('.').map(Number);
      if (bytes.length !== 4 || bytes.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
      input = `${input.slice(0, lastColon)}:${((bytes[0] << 8) | bytes[1]).toString(16)}:${((bytes[2] << 8) | bytes[3]).toString(16)}`;
    }
    const halves = input.split('::');
    if (halves.length > 2) return null;
    const parse = (part) => {
      if (part === '') return [];
      const groups = part.split(':');
      const values = [];
      for (const group of groups) {
        if (!/^[0-9a-f]{1,4}$/u.test(group)) return null;
        values.push(parseInt(group, 16));
      }
      return values;
    };
    const head = parse(halves[0]);
    const tail = halves.length === 2 ? parse(halves[1]) : [];
    if (head === null || tail === null) return null;
    if (halves.length === 1) return head.length === 8 ? head : null;
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    return [...head, ...Array(missing).fill(0), ...tail];
  } catch {
    return null;
  }
}

/** Whether an IPv6 literal (without brackets) names this host, unspecified, or a loopback IPv4-mapped address. */
function isLocalIpv6(text) {
  const groups = ipv6Hextets(text);
  if (groups === null) return false;
  if (groups.every((part) => part === 0)) return true;
  if (groups.slice(0, 7).every((part) => part === 0) && groups[7] === 1) return true;
  if (groups.slice(0, 5).every((part) => part === 0) && groups[5] === 0xffff) {
    const ipv4 = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
    return ipv4[0] === 127 || ipv4.every((part) => part === 0);
  }
  if (groups.slice(0, 6).every((part) => part === 0)) {
    const ipv4 = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
    return ipv4[0] === 127 || ipv4.every((part) => part === 0);
  }
  return false;
}

/** Whether a URL hostname names a local/loopback address, including aliases and IPv6 forms. */
function isLocalHostname(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/u, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.startsWith('[') && host.endsWith(']')) return isLocalIpv6(host.slice(1, -1));
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((part) => /^\d{1,3}$/u.test(part) && Number(part) <= 255)) {
    const first = Number(parts[0]);
    return first === 127 || first === 0;
  }
  return false;
}

/**
 * Whether a subresource request must be cancelled by the kept session's guard:
 * a target that cannot be parsed, carries credentials, uses a scheme outside the
 * explicit list, or reaches a local address that the window's own pages are not
 * served from. Everything uncertain is refused.
 */
function subresourceBlocked(url, loadOrigins) {
  let target;
  try {
    target = new URL(String(url));
  } catch {
    return true;
  }
  if (!SUBRESOURCE_PROTOCOLS.has(target.protocol)) return true;
  if (target.username !== '' || target.password !== '') return true;
  if (target.protocol === 'data:' || target.protocol === 'blob:') return false;
  if (!isLocalHostname(target.hostname)) return false;
  const origins = typeof loadOrigins === 'function' ? loadOrigins() : [];
  return !(Array.isArray(origins) && origins.includes(target.origin));
}

/**
 * The guards of a session: permissions stay denied, a download is refused and
 * ends the window that asked, a frame request goes out only when the window's
 * own guard allows it, and nothing but a frame reaches a local address unless
 * the window's own pages are served from it. `guardOf` finds the guard of the
 * web contents a request belongs to, or undefined. Returns what removes them.
 */
export function guardIamSession(session, guardOf) {
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.setDevicePermissionHandler(() => false);
  const denyDownload = (event, _item, contents) => {
    event.preventDefault();
    guardOf(contents?.id ?? null)?.blocked('DOWNLOAD_BLOCKED');
  };
  session.on('will-download', denyDownload);
  session.webRequest.onBeforeRequest((details, reply) => {
    const { url, method, resourceType } = details;
    const guard = guardOf(requesterIdOf(details));
    if (resourceType === 'mainFrame' || resourceType === 'subFrame') {
      const allowed = guard !== undefined && guard.allowNavigation(url, resourceType === 'mainFrame', method);
      reply({ cancel: !allowed });
      if (!allowed) guard?.blocked('REQUEST_BLOCKED');
      return;
    }
    // The IdP may serve its own media or CDN assets. Keep its renderer from
    // using a subresource or background request to reach local services.
    reply({ cancel: subresourceBlocked(url, () => guard?.loadOrigins()) });
  });
  return () => {
    session.webRequest.onBeforeRequest(null);
    session.removeListener('will-download', denyDownload);
  };
}

/**
 * A partition for one window, dropped with its browsing data when the window is
 * done: the sign-in's own when no session is kept. Its one guard is the guard of
 * every request in it, whichever contents the request came from.
 */
export function createIsolatedIamSession(electron) {
  const session = electron.session.fromPartition(`forge-iam-${randomUUID()}`, { cache: false });
  let guard;
  let unguard = guardIamSession(session, () => guard);
  return {
    session,
    attach(theGuard) {
      guard = theGuard;
      return { detach() {} };
    },
    async release() {
      unguard();
      guard = undefined;
      await session.closeAllConnections().catch(() => {});
      await Promise.allSettled([session.clearStorageData(), session.clearCache()]);
    },
  };
}

/**
 * The partition the process keeps (`sessionReuse`). One per process; made by the
 * shell and shared by the sign-in and the trusted open.
 *
 * A guard is `{ allowNavigation(url, isMainFrame, method), blocked(code),
 * released(), loadOrigins() }`: whether a frame of the window may load an
 * address; that the window tried to download, or to load what is not allowed,
 * which ends it as blocked; that the session it was shown in is dropped, which
 * ends it too; and the local origins its own pages come from, an array, empty
 * when none.
 *
 * @param {{session: object}} electron
 * @param {{onEvent?: (event: object) => void}} [options] told when the kept session is dropped, and why
 */
export function createIamSession(electron, { onEvent = () => {}, metaPath = null, now = () => Date.now(), cookieTtlSeconds = PERSISTED_COOKIE_TTL_SECONDS } = {}) {
  const session = electron.session.fromPartition(IAM_SESSION_PARTITION, { cache: false });
  const guards = new Map();
  const guardOf = (id) => guards.get(id);
  guardIamSession(session, guardOf);
  const metaStore = createIamSessionMetaStore(metaPath);
  const restored = metaStore.load();
  let watch = null;
  // The identity platform the shell last signed in to: restored from disk on restart,
  // and cleared immediately when the Host reports sign-out or an account change.
  let iamOrigin = restored?.iamOrigin ?? null;
  // The employee the Host reported for the session that is kept, once it has.
  let principal = restored?.principal ?? null;
  // The release under way, if any: one flight shared by concurrent callers and
  // waited on before a new sign-in or window reuses the partition.
  let releaseFlight = null;
  let pendingSignIn = null;

  async function clear() {
    metaStore.clear();
    await session.closeAllConnections().catch(() => {});
    await Promise.allSettled([session.clearStorageData(), session.clearCache()]);
  }

  function stopWatch(entry) {
    if (entry === null) return undefined;
    try {
      const reading = entry.stop();
      if (reading && typeof reading.catch === 'function') void reading.catch(() => {});
      return reading;
    } catch {
      return undefined;
    }
  }

  function startWatch(workspaceSession, origin) {
    const entry = { workspaceSession, origin, stop: null };
    const subscription = subscribeIamEvents(workspaceSession, origin, {
      onView: (view) => {
        if (watch === entry) kept.observe(view);
      },
      onError: (code) => {
        if (watch === entry) onEvent({ type: 'stream-error', code });
      },
    });
    entry.stop = subscription.stop;
    return entry;
  }

  function ensureWatch(workspaceSession, origin) {
    if (watch !== null && watch.workspaceSession === workspaceSession && watch.origin === origin) return;
    if (watch !== null) {
      const previous = watch;
      watch = null;
      stopWatch(previous);
    }
    watch = startWatch(workspaceSession, origin);
  }

  function applySignedIn({ iamOrigin: platform, workspaceSession, origin, principal: signedInPrincipal = null }) {
    iamOrigin = platform;
    principal = typeof signedInPrincipal === 'string' && signedInPrincipal !== '' ? signedInPrincipal : null;
    metaStore.save({ iamOrigin, principal });
    void persistSessionCookies(session, platform, {
      now,
      ttlSeconds: cookieTtlSeconds,
      isCurrent: () => iamOrigin === platform && releaseFlight === null,
    });
    // The stream is read from where the sign-in was made; a Host that starts again is read again.
    ensureWatch(workspaceSession, origin);
  }

  const kept = {
    session,

    /** The window of these web contents is shown in the kept session under its own guard. */
    attach(contents, guard) {
      guards.set(contents.id, guard);
      return {
        detach() {
          if (guards.get(contents.id) === guard) guards.delete(contents.id);
        },
      };
    },

    /** The shell signed in: keep the identity platform and employee it used, and read the Host's word on the session. */
    signedIn(params) {
      if (releaseFlight !== null) {
        pendingSignIn = params;
        void releaseFlight.then(() => {
          if (pendingSignIn !== params) return;
          pendingSignIn = null;
          applySignedIn(params);
        });
        return;
      }
      applySignedIn(params);
    },

    /**
     * Bind the Host's IAM event stream to a restored session after restart so
     * sign-out or an account switch clears the persisted partition immediately.
     */
    attachHostWatch(workspaceSession, origin) {
      if (iamOrigin === null || releaseFlight !== null) return;
      ensureWatch(workspaceSession, origin);
    },

    /**
     * Detach the Host's IAM event stream when the local Host stops or fails,
     * keeping the persisted session metadata and cookies intact until the Host
     * comes back or the employee signs out.
     */
    detachHostWatch() {
      if (watch === null) return;
      const previous = watch;
      watch = null;
      stopWatch(previous);
    },

    /** One view of the Host's stream: the kept session ends when the view says the employee's did. */
    observe(view) {
      if (iamOrigin === null) return undefined;
      const end = sessionEndOf(view, principal);
      if (end !== null) return kept.release(end);
      if (typeof view?.principal === 'string' && view.principal !== '' && principal !== view.principal) {
        principal = view.principal;
        metaStore.save({ iamOrigin, principal });
      }
      return undefined;
    },

    /** The release cleanup under way, or null when the session is not being released. */
    settled() {
      return releaseFlight;
    },

    /** Clear the partition when no sign-in has been kept in it (an attempt that ended before succeeding). */
    async discard() {
      if (releaseFlight !== null) await releaseFlight;
      if (iamOrigin !== null) return;
      await clear();
    },

    /** Drop the kept session and end every window shown in it. Nothing is kept again until the next sign-in. */
    release(reason = 'released') {
      if (releaseFlight !== null) return releaseFlight;
      if (iamOrigin === null && principal === null && watch === null && guards.size === 0) return Promise.resolve();
      const shown = [...guards.values()];
      guards.clear();
      iamOrigin = null;
      principal = null;
      const reading = stopWatch(watch);
      watch = null;
      const flight = (async () => {
        try {
          onEvent({ type: 'released', reason });
        } catch {
          // An event sink failure must not skip ending windows or clearing the partition.
        }
        for (const guard of shown) {
          try {
            guard.released();
          } catch {
            // One window's failure must not skip the other windows or the cleanup below.
          }
        }
        try {
          await clear();
        } catch {
          // The partition is dropped as far as the Electron session allows.
        }
        if (reading !== undefined) {
          try {
            await reading;
          } catch {
            // A stopped stream that rejects does not keep the session.
          }
        }
      })().finally(() => {
        if (releaseFlight === flight) releaseFlight = null;
      });
      releaseFlight = flight;
      return flight;
    },

    /** The identity platform a trusted window may go to, or null when no session is kept. */
    get iamOrigin() {
      return iamOrigin;
    },

    /** Whether a sign-in of this process is being kept. */
    get kept() {
      return iamOrigin !== null;
    },
  };
  return kept;
}
