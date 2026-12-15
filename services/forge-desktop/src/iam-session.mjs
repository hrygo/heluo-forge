/**
 * The sessions the shell shows identity pages in, and the guard each window in
 * one of them keeps. `iam-login.mjs` signs in; `trusted-open.mjs` lends a kept
 * session to a plugin's authorization page.
 *
 * A sign-in may use a partition of its own, dropped with its browsing data when
 * the attempt ends, or the one partition the process keeps (`sessionReuse`): one
 * in-memory session, so the cookie the identity platform set at a sign-in is
 * there for the next page that needs it. Nothing of it is written to disk (no
 * `persist:`), so it is gone with the process. It is dropped earlier when the
 * Host says the employee signed out, changed account, or lost the client
 * authentication the session was signed in under — the Host's word, read from its
 * stream of the session's state; the shell adds no clock of its own.
 *
 * The handlers of a session are registered once and serve every window in it. A
 * window installs its own guard, found by the web contents a request belongs to;
 * a request that cannot be traced to a guard is refused.
 */
import { randomUUID } from 'node:crypto';

import { sessionEndOf, subscribeIamEvents } from './iam-events.mjs';
import { isLoopbackLiteral, parseWebTarget, permissionAllowed } from './navigation.mjs';

/** The kept partition: in memory, the same one for the life of the process. */
export const IAM_SESSION_PARTITION = 'forge-iam-session';

/**
 * The web contents a request came from, by id, or null when Electron names none.
 * A request detail carries the request's own numeric `id` beside them: it is not
 * looked at, and what names the contents is `webContents`, then `webContentsId`.
 */
export function requesterIdOf(details) {
  return details?.webContents?.id ?? details?.webContentsId ?? null;
}

/**
 * The guards of a session: permissions stay denied, a download is refused and
 * ends the window that asked, a frame request goes out only when the window's
 * own guard allows it, and nothing but a frame reaches a local address unless
 * the window's own pages are served from it. `guardOf` finds the guard of the
 * web contents a request belongs to, or undefined. Returns what removes them.
 */
export function guardIamSession(session, guardOf) {
  session.setPermissionRequestHandler((_contents, permission, callback) => callback(permissionAllowed(permission)));
  session.setPermissionCheckHandler(() => permissionAllowed());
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
    const webUrl = parseWebTarget(url);
    // The IdP may serve its own media or CDN assets. Keep its renderer from
    // using a subresource or background request to reach local services.
    const local = webUrl && (isLoopbackLiteral(webUrl) || webUrl.hostname === 'localhost');
    reply({ cancel: Boolean(local && !guard?.loadOrigins().includes(webUrl.origin)) });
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
export function createIamSession(electron, { onEvent = () => {} } = {}) {
  const session = electron.session.fromPartition(IAM_SESSION_PARTITION, { cache: false });
  const guards = new Map();
  const guardOf = (id) => guards.get(id);
  guardIamSession(session, guardOf);
  let watch = null;
  // The identity platform the shell itself last signed in to, this process: the
  // one a trusted window may go to for a sign-in. Null until then, and after a release.
  let iamOrigin = null;
  // The employee the Host reported for the session that is kept, once it has.
  let principal = null;

  async function clear() {
    await session.closeAllConnections().catch(() => {});
    await Promise.allSettled([session.clearStorageData(), session.clearCache()]);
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

    /** The shell signed in: keep the identity platform it used, and read the Host's word on the session. */
    signedIn({ iamOrigin: platform, workspaceSession, origin }) {
      iamOrigin = platform;
      // The stream is read from where the sign-in was made; a Host that starts again is read again.
      if (watch === null) {
        watch = subscribeIamEvents(workspaceSession, origin, {
          onView: (view) => kept.observe(view),
          onError: (code) => onEvent({ type: 'stream-error', code }),
        });
      }
    },

    /** One view of the Host's stream: the kept session ends when the view says the employee's did. */
    observe(view) {
      if (iamOrigin === null) return undefined;
      const end = sessionEndOf(view, principal);
      if (end !== null) return kept.release(end);
      if (typeof view?.principal === 'string' && view.principal !== '') principal = view.principal;
      return undefined;
    },

    /** Drop the kept session and end every window shown in it. Nothing is kept again until the next sign-in. */
    async release(reason = 'released') {
      const shown = [...guards.values()];
      guards.clear();
      iamOrigin = null;
      principal = null;
      const reading = watch?.stop();
      watch = null;
      onEvent({ type: 'released', reason });
      for (const guard of shown) guard.released();
      await clear();
      await reading;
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
