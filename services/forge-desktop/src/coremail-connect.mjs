import { isCoremailConnectTarget, parseWebTarget } from './navigation.mjs';
import { themeBackgroundColor } from './window-chrome.mjs';

const TITLE = '连接企业邮箱';
const WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  devTools: false,
  partition: 'heluo-coremail-connect',
});

function isAllowedConnectNavigation(targetUrl, expectedOrigin) {
  const parsed = parseWebTarget(targetUrl);
  return parsed !== null && parsed.origin === expectedOrigin && parsed.pathname === '/coremail/connect';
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
    const expectedOrigin = new URL(url).origin;

    if (active !== null && !active.window.isDestroyed()) {
      if (active.url === url) {
        if (active.window.isMinimized()) active.window.restore();
        active.window.focus();
        return true;
      }
      closeActive('superseded');
    }

    const hasOwner = Boolean(owner && !owner.isDestroyed?.());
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
      webPreferences: WEB_PREFERENCES,
    });

    active = { window, url, origin: expectedOrigin };
    const { webContents } = window;
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const [eventName, type] of [['will-navigate', 'navigation-blocked'], ['will-redirect', 'redirect-blocked']]) {
      webContents.on(eventName, (event, nextUrl) => {
        if (!isAllowedConnectNavigation(nextUrl, expectedOrigin)) {
          event.preventDefault();
          onEvent({ type });
        }
      });
    }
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
      if (active?.window === window && !window.isDestroyed()) window.show();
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

  return { open, cancel: () => closeActive('cancelled') };
}
