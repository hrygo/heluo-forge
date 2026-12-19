import { randomUUID } from 'node:crypto';

import { isCoremailConnectTarget, parseRequestTarget, parseWebTarget } from './navigation.mjs';
import { themeBackgroundColor } from './window-chrome.mjs';

const TITLE = '连接企业邮箱';
const WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  devTools: false,
});
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
const HOST_CHECK_MS = 3_000;
const HOST_TIMEOUT_MS = 2_000;

async function requestWindow({ workspace, url }, action, expectedStatus, signal) {
  try {
    // The workspace session authenticates the control request. The connect
    // address carries a short-lived capability and belongs only in its header.
    const endpoint = new URL(`/api/forge-coremail/client?window=${action}`, workspace.origin);
    const timeout = AbortSignal.timeout(HOST_TIMEOUT_MS);
    const response = await workspace.session.fetch(endpoint.href, {
      method: 'POST',
      credentials: 'include',
      redirect: 'error',
      headers: { 'x-forge-coremail-session': '1', 'x-forge-coremail-target': url },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    void response.body?.cancel().catch(() => {});
    return response.status === expectedStatus;
  } catch {
    return false;
  }
}

/** Only the managed local connect page may load in the modal. */
function isAllowedConnectNavigation(targetUrl, expectedOrigin) {
  const parsed = parseWebTarget(targetUrl);
  return parsed !== null && parsed.origin === expectedOrigin && parsed.pathname === '/coremail/connect';
}

/**
 * The shell's Coremail connection window. Each attempt runs in its own
 * in-memory Electron session, so the mailbox page can keep its own cookies and
 * nothing of them outlives the window; permissions, downloads and navigation
 * are refused unless they are the managed connect page itself.
 */
export function createDesktopCoremailConnect(electron, options = {}) {
  const { BrowserWindow, nativeTheme } = electron;
  const platform = options.platform ?? process.platform;
  const onEvent = options.onEvent ?? (() => {});
  let active = null;
  let pending = null;
  const cancellations = new Set();

  function restoreOwner(owner) {
    try {
      if (owner && !owner.isDestroyed?.()) owner.focus?.();
    } catch {
      // A window that can no longer take focus changes nothing about the modal.
    }
  }

  /** Turns a closed attempt's session into one that leaves nothing behind. */
  async function discard(attempt) {
    const { session } = attempt;
    if (!session) return;
    try {
      await session.closeAllConnections();
    } catch {
      // The window is already gone; its connections are too.
    }
    await Promise.allSettled([session.clearStorageData(), session.clearCache()]);
    try {
      session.webRequest?.onBeforeRequest?.(null);
      session.removeListener?.('will-download', attempt.denyDownload);
    } catch {
      // A session that is already torn down has nothing left to detach.
    }
  }

  function cancelHost(attempt) {
    const cancellation = requestWindow(attempt, 'cancel', 202);
    cancellations.add(cancellation);
    void cancellation.then(() => cancellations.delete(cancellation));
  }

  function close(attempt, reason, revoke = false) {
    if (active !== attempt) return;
    active = null;
    clearTimeout(attempt.checkTimer);
    attempt.controller.abort();
    if (revoke) cancelHost(attempt);
    try {
      if (attempt.window && !attempt.window.isDestroyed()) attempt.window.destroy();
    } catch {
      // Destroying the window is best effort; the attempt is over either way.
    }
    restoreOwner(attempt.owner);
    void discard(attempt);
    onEvent({ type: 'closed', reason });
  }

  function checkWhileOpen(attempt) {
    attempt.checkTimer = setTimeout(async () => {
      const verified = await requestWindow(attempt, 'verify', 200, attempt.controller.signal);
      if (active !== attempt) return;
      if (!attempt.workspace.isCurrent()) close(attempt, 'cancelled', true);
      else if (!verified) close(attempt, 'authorization-lost');
      else checkWhileOpen(attempt);
    }, HOST_CHECK_MS);
    attempt.checkTimer.unref?.();
  }

  async function verifyAndOpen(attempt) {
    const verified = await requestWindow(attempt, 'verify', 200, attempt.controller.signal);
    if (pending !== attempt) return;
    if (!verified) {
      pending = null;
      onEvent({ type: 'rejected', reason: 'authorization-unavailable' });
      return;
    }
    if (!attempt.workspace.isCurrent()) {
      pending = null;
      cancelHost(attempt);
      return;
    }
    if (active) close(active, 'superseded', true);
    if (pending !== attempt) return;
    pending = null;
    active = attempt;
    try {
      show(attempt);
      checkWhileOpen(attempt);
    } catch {
      close(attempt, 'window-unavailable');
    }
  }

  function open({ owner, url, workspace }) {
    if (!isCoremailConnectTarget(url)) {
      onEvent({ type: 'rejected', reason: 'invalid-target' });
      return false;
    }
    if (!workspace) return false;
    if (active?.url === url && active.workspace.isCurrent() && !active.window.isDestroyed()) {
      if (active.window.isMinimized()) active.window.restore();
      active.window.focus();
      return true;
    }
    if (pending?.url === url && pending.workspace.isCurrent()) return true;
    pending?.controller.abort();
    const attempt = { owner, url, workspace, controller: new AbortController() };
    pending = attempt;
    void verifyAndOpen(attempt);
    return true;
  }

  function show(attempt) {
    const { owner, url } = attempt;
    const expectedOrigin = new URL(url).origin;
    const session = electron.session.fromPartition(`forge-coremail-${randomUUID()}`, { cache: false });
    attempt.session = session;
    const denyDownload = (event) => {
      event.preventDefault();
      onEvent({ type: 'blocked', reason: 'download' });
    };
    attempt.denyDownload = denyDownload;
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler(() => false);
    session.setDevicePermissionHandler(() => false);
    session.on('will-download', denyDownload);
    session.webRequest.onBeforeRequest(({ url: requestUrl, resourceType }, reply) => {
      const mainFrame = resourceType === 'mainFrame';
      if (mainFrame || resourceType === 'subFrame') {
        const allowed = mainFrame ? isAllowedConnectNavigation(requestUrl, expectedOrigin) : requestUrl === 'about:blank';
        reply({ cancel: !allowed });
        if (!allowed) onEvent({ type: 'blocked', reason: 'request' });
        return;
      }
      // The connect page is served by this machine. Keep it from reaching any
      // other local service through a subresource, background request or
      // WebSocket; a socket counts as the http(s) origin it upgrades from.
      const parsed = parseRequestTarget(requestUrl);
      const local = parsed !== null && LOOPBACK.has(parsed.hostname);
      reply({ cancel: Boolean(local && parsed.origin !== expectedOrigin) });
    });

    const hasOwner = Boolean(owner && !owner.isDestroyed?.());
    if (!hasOwner) attempt.owner = null;
    const window = new BrowserWindow({
      parent: hasOwner ? owner : undefined,
      modal: hasOwner && platform !== 'linux',
      width: 560,
      height: 640,
      minWidth: 440,
      minHeight: 480,
      show: false,
      title: TITLE,
      autoHideMenuBar: true,
      backgroundColor: themeBackgroundColor({ dark: Boolean(nativeTheme?.shouldUseDarkColors) }),
      webPreferences: { ...WEB_PREFERENCES, session },
    });

    attempt.window = window;
    const { webContents } = window;
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    webContents.on('before-input-event', (event, input) => {
      if (input?.type !== 'keyDown' || input.key !== 'Escape' || input.isAutoRepeat || input.isComposing) return;
      event.preventDefault();
      close(attempt, 'cancelled', true);
    });
    for (const [eventName, reason] of [['will-frame-navigate', 'navigation'], ['will-redirect', 'redirect']]) {
      webContents.on(eventName, (event, nextUrl) => {
        if (isAllowedConnectNavigation(nextUrl ?? event?.url, expectedOrigin)) return;
        event.preventDefault();
        onEvent({ type: 'blocked', reason });
      });
    }
    webContents.on('did-navigate-in-page', (_event, nextUrl, isMainFrame) => {
      if (!isMainFrame || active !== attempt) return;
      const parsedNext = parseWebTarget(nextUrl);
      if (parsedNext !== null && parsedNext.origin === expectedOrigin
          && parsedNext.pathname === '/coremail/connect'
          && parsedNext.hash === '#heluo-coremail-done') {
        close(attempt, 'completed');
      }
    });
    webContents.on('did-fail-load', (_event, code, _description, _failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 || active !== attempt) return;
      const failure = typeof code === 'number' ? `NET_${code}` : 'PAGE_LOAD_FAILED';
      onEvent({ type: 'load-failed', code: failure });
      close(attempt, 'load-failed');
    });
    webContents.on('render-process-gone', () => {
      if (active !== attempt) return;
      onEvent({ type: 'load-failed', code: 'RENDERER_GONE' });
      close(attempt, 'crashed');
    });
    window.on('ready-to-show', () => {
      if (active === attempt && !window.isDestroyed()) window.show();
    });
    window.on('close', (event) => {
      event.preventDefault();
      close(attempt, 'window-closed', true);
    });
    window.on('closed', () => close(attempt, 'window-closed', true));

    onEvent({ type: 'opened', origin: expectedOrigin });
    void webContents.loadURL(url).catch((error) => {
      if (active !== attempt) return;
      const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'PAGE_LOAD_REJECTED';
      onEvent({ type: 'load-failed', code });
      close(attempt, 'load-failed');
    });
  }

  function cancel() {
    if (pending !== null) {
      const attempt = pending;
      pending = null;
      attempt.controller.abort();
      cancelHost(attempt);
    }
    if (active !== null) close(active, 'cancelled', true);
    return Promise.all(cancellations);
  }

  return { open, cancel };
}
