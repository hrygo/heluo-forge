import { isCoremailConnectTarget, parseWebTarget } from './navigation.mjs';
import { themeBackgroundColor } from './window-chrome.mjs';

const TITLE = '连接企业邮箱';
const DEFAULT_WIDTH = 560;
const DEFAULT_HEIGHT = 640;
const MIN_WIDTH = 440;
const MIN_HEIGHT = 480;
const PARTITION = 'heluo-coremail-connect';

const WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  devTools: false,
  partition: PARTITION,
});

function isAllowedConnectNavigation(targetUrl, expectedOrigin) {
  const parsed = parseWebTarget(targetUrl);
  if (parsed === null) return false;
  return parsed.origin === expectedOrigin && parsed.pathname === '/coremail/connect';
}

export function createDesktopCoremailConnect(electron, options = {}) {
  const { BrowserWindow, nativeTheme } = electron;
  const platform = options.platform ?? process.platform;
  const onEvent = options.onEvent ?? (() => {});
  let active = null;

  function closeActive(reason = 'cancelled') {
    const current = active;
    if (current === null) return;
    active = null;
    try {
      if (!current.window.isDestroyed()) current.window.close();
    } catch {}
    onEvent({ type: 'closed', reason });
  }

  function open({ owner, url }) {
    if (!isCoremailConnectTarget(url)) {
      onEvent({ type: 'rejected', reason: 'invalid-target' });
      return false;
    }
    const parsed = new URL(url);
    const expectedOrigin = parsed.origin;

    if (active !== null && !active.window.isDestroyed()) {
      if (active.url === url) {
        if (active.window.isMinimized()) active.window.restore();
        active.window.focus();
        return true;
      }
      closeActive('superseded');
    }

    const window = new BrowserWindow({
      parent: owner && !owner.isDestroyed?.() ? owner : undefined,
      modal: Boolean(owner && !owner.isDestroyed?.() && platform !== 'linux'),
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      show: false,
      title: TITLE,
      autoHideMenuBar: true,
      backgroundColor: themeBackgroundColor(Boolean(nativeTheme?.shouldUseDarkColors)),
      webPreferences: WEB_PREFERENCES,
    });

    active = { window, url, origin: expectedOrigin };
    const { webContents } = window;
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    webContents.on('will-navigate', (event, nextUrl) => {
      if (!isAllowedConnectNavigation(nextUrl, expectedOrigin)) {
        event.preventDefault();
        onEvent({ type: 'navigation-blocked' });
      }
    });
    webContents.on('will-redirect', (event, nextUrl) => {
      if (!isAllowedConnectNavigation(nextUrl, expectedOrigin)) {
        event.preventDefault();
        onEvent({ type: 'redirect-blocked' });
      }
    });
    webContents.on('did-navigate-in-page', (_event, nextUrl, isMainFrame) => {
      if (!isMainFrame || active?.window !== window) return;
      const parsedNext = parseWebTarget(nextUrl);
      if (parsedNext !== null && parsedNext.origin === expectedOrigin
          && parsedNext.pathname === '/coremail/connect'
          && parsedNext.hash === '#heluo-coremail-done') {
        closeActive('completed');
      }
    });
    window.once('ready-to-show', () => {
      if (active?.window === window && !window.isDestroyed()) {
        window.show();
      }
    });
    window.on('closed', () => {
      if (active?.window === window) {
        active = null;
        onEvent({ type: 'closed', reason: 'window-closed' });
      }
    });

    onEvent({ type: 'opened', origin: expectedOrigin });
    void window.loadURL(url).catch(() => {
      if (active?.window === window) closeActive('load-failed');
    });
    return true;
  }

  function cancel() {
    closeActive('cancelled');
  }

  return { open, cancel };
}
