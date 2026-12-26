/**
 * A plugin's authorization page, opened by the shell in the sign-in session the
 * process keeps (`iam-session.mjs`): the identity platform's cookie from the
 * shell's own sign-in is there, so the person is not asked again for the
 * account they just gave.
 *
 * What may be opened is decided before any window is made (`judgeTrustedOpen`):
 * the plugin and the origin of the address must be ones the employee package
 * registered, and the shell must have signed in itself in this process — that
 * is where the identity platform's origin comes from, never from the plugin.
 * The window then loads only that plugin's registered origins, the identity
 * platform, and the plugin's own callback; reaching the callback closes it. The
 * plugin gets the fact that a window opened and nothing else: no cookie, no
 * token, no handle to the session. The shell does not know the plugin's
 * protocol and never reads the one-time code.
 *
 * This is a convenience inside one trust domain, not an admission control: code
 * with the plugin's own privileges in the Host can say any plugin's name. What
 * the checks hold is the address a window goes to, a typo, and the meaning of
 * the audit trail.
 */
import { authWindowChrome, createAuthLayout, toolbarChrome, toolbarLoading, toolbarStatus, TOOLBAR_URL, WEB_PREFERENCES } from './auth-frame.mjs';
import { TRUSTED_OPEN } from './trusted-open-codes.mjs';
import { clientAreaOf, ownerWorkArea, windowBounds } from './iam-window-size.mjs';
import { isTrustedNavigation, parseWebTarget } from './navigation.mjs';
import { rendererGoneCode } from './renderer-health.mjs';
import { themeBackgroundColor } from './window-chrome.mjs';

export { TRUSTED_OPEN } from './trusted-open-codes.mjs';

const TITLE = '企业账号授权';
/** The toolbar's label on a page that is not the identity platform's own. */
const LABEL = '企业账号授权';
const MAX_URL_LENGTH = 8 * 1024;
const MAX_REASON_LENGTH = 64;
const MAX_PLUGIN_ID_LENGTH = 214;
const NOTICES = {
  failed: (code) => `企业账号授权未完成（${code}）。请重试，如仍失败请联系管理员。`,
  blocked: '授权页面请求了当前应用未允许的地址或窗口。请重试，如仍失败请联系管理员。',
  released: '企业账号已退出登录或切换了账号，本次授权已中止。需要时请重新发起。',
};

/**
 * Whether a trusted open may be made, and what the shell has to say about it.
 * Pure: the policy is `{ sessionReuse, trustedOpen }` as the package was read,
 * `iamOrigin` is the identity platform the shell last signed in to in this
 * process, or null. Judged in the order a caller can act on: the switch, the
 * request, the plugin, the address, the session.
 *
 * @returns {{ok: true, pluginId: string, url: string, origin: string, origins: string[], callbacks: string[]}
 *   | {ok: false, code: string}}
 */
export function judgeTrustedOpen(request, policy, iamOrigin) {
  if (policy?.sessionReuse !== true) return { ok: false, code: TRUSTED_OPEN.UNAVAILABLE };
  if (request === null || typeof request !== 'object' || Array.isArray(request)) {
    return { ok: false, code: TRUSTED_OPEN.REQUEST_INVALID };
  }
  const { pluginId, url, reason } = request;
  if (typeof pluginId !== 'string' || pluginId === '' || pluginId.length > MAX_PLUGIN_ID_LENGTH
    || (reason !== undefined && (typeof reason !== 'string' || reason.length > MAX_REASON_LENGTH))) {
    return { ok: false, code: TRUSTED_OPEN.REQUEST_INVALID };
  }
  const registered = policy.trustedOpen !== null && typeof policy.trustedOpen === 'object'
    && Object.hasOwn(policy.trustedOpen, pluginId) ? policy.trustedOpen[pluginId] : undefined;
  if (registered === undefined || registered === null || !Array.isArray(registered.origins) || !Array.isArray(registered.callbacks)) {
    return { ok: false, code: TRUSTED_OPEN.PLUGIN_UNKNOWN };
  }
  if (typeof url !== 'string' || url.length > MAX_URL_LENGTH) return { ok: false, code: TRUSTED_OPEN.URL_INVALID };
  const target = parseWebTarget(url);
  if (target === null) return { ok: false, code: TRUSTED_OPEN.URL_INVALID };
  if (!registered.origins.includes(target.origin)) return { ok: false, code: TRUSTED_OPEN.ORIGIN_NOT_ALLOWED };
  if (typeof iamOrigin !== 'string' || iamOrigin === '') return { ok: false, code: TRUSTED_OPEN.SESSION_UNAVAILABLE };
  // The identity platform's origin is the shell's own observation; a plugin that registered the
  // same origin gains nothing by it, so it is named once.
  return {
    ok: true, pluginId, url, origin: target.origin,
    origins: registered.origins.includes(iamOrigin) ? registered.origins : [...registered.origins, iamOrigin],
    callbacks: registered.callbacks,
  };
}

/**
 * The trusted open of the shell. `open` is what the Host's channel calls; it
 * answers `{ opened: true, origin }` once the window is up and loading the
 * address, or `{ opened: false, code }`. `onEvent` is told `trusted-open` for
 * every ask and `trusted-open-finish` when a window ends: the plugin, the
 * origin, when, and how it came out — never a path, a query, a code or a state.
 *
 * @param {{BrowserWindow: Function, WebContentsView: Function, nativeTheme?: object, screen?: object, dialog: object}} electron
 * @param {{getPolicy: () => object|null, getKeptSession: () => object, owner: () => object, displayName: () => string|undefined,
 *   onEvent?: (event: object) => void, platform?: string, windowSize?: {load(): object|null}|null, now?: () => Date}} options
 *   `getKeptSession` is the session kept for the process; `getPolicy` and it are read per ask.
 */
export function createTrustedOpen(electron, { getPolicy, getKeptSession, owner, displayName, isDarkTheme = null, onEvent = () => {}, platform = process.platform, windowIcon = undefined, windowSize = null, now = () => new Date() }) {
  const openWindows = new Set();
  const resolveDark = () => (typeof isDarkTheme === 'function' ? Boolean(isDarkTheme()) : Boolean(electron.nativeTheme?.shouldUseDarkColors));
  const background = () => themeBackgroundColor({ dark: resolveDark() });
  const savedSize = () => {
    try {
      return windowSize?.load?.() ?? null;
    } catch {
      return null;
    }
  };
  const loadCode = (error) => (typeof error?.code === 'string' && error.code !== '' ? error.code : 'PAGE_LOAD_REJECTED');

  /** The window of one trusted open; resolves once its page is loading, rejects with a code when it cannot be. */
  function show(judged) {
    const { pluginId, url, origin, origins, callbacks } = judged;
    const kept = getKeptSession();
    if (kept === null || kept === undefined || typeof kept.iamOrigin !== 'string' || kept.iamOrigin === '') {
      throw TRUSTED_OPEN.SESSION_UNAVAILABLE;
    }
    const iamOrigin = kept.iamOrigin;
    const mainWindow = owner();
    if (mainWindow === null || mainWindow === undefined || mainWindow.isDestroyed?.() === true) {
      throw TRUSTED_OPEN.WINDOW_FAILED;
    }
    const policy = { origins, callbacks };
    const name = displayName()?.trim() || LABEL;
    const labelFor = (pageOrigin) => (pageOrigin === iamOrigin ? name : LABEL);
    const secure = new URL(url).protocol === 'https:';
    let modal = null;
    let contents = null;
    let result = null;
    let iamPages = 0;
    let lease = null;
    let detachTheme = null;

    function end(outcome, notice = null, code = null) {
      if (result !== null) return;
      result = outcome;
      lease?.detach();
      detachTheme?.();
      onEvent({ type: 'trusted-open-finish', pluginId, origin, result: outcome, iamPages, ...(code === null ? {} : { code }) });
      if (notice !== null && !mainWindow.isDestroyed()) {
        void electron.dialog.showMessageBox(mainWindow, { type: 'warning', title: TITLE, message: notice, buttons: ['确定'] }).catch(() => {});
      }
      if (contents && !contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
      if (modal !== null && !modal.isDestroyed()) modal.destroy();
    }

    /** The toolbar names the page the view committed; the identity platform's own pages carry its name. */
    async function showOrigin(committed) {
      const loaded = parseWebTarget(committed);
      if (loaded === null) return;
      const isIam = loaded.origin === iamOrigin;
      if (isIam) iamPages += 1;
      await toolbarStatus(modal.webContents, labelFor(loaded.origin), loaded.origin, {
        state: loaded.protocol === 'https:' ? 'https' : 'http', cancelText: '取消授权',
      });
    }

    // What the kept session's guards ask of this window (iam-session.mjs).
    const guard = {
      allowNavigation(rawUrl, isMainFrame, method = 'GET') {
        if (result !== null) return false;
        // A frame of its own may only be a page of a registered origin: never the callback, which is a navigation.
        if (!isMainFrame) {
          if (rawUrl === 'about:blank') return true;
          const frame = parseWebTarget(rawUrl);
          return frame !== null && policy.origins.includes(frame.origin);
        }
        const kind = isTrustedNavigation(rawUrl, policy);
        if (kind === 'origin') return true;
        return kind === 'callback' && method === 'GET';
      },
      blocked() {
        end('blocked', NOTICES.blocked);
      },
      released() {
        end('released', NOTICES.released);
      },
      loadOrigins: () => policy.origins,
    };
    const handleKeyInput = (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat || input.isComposing) return;
      if (input.key === 'Escape' && !input.alt && !input.control && !input.meta && !input.shift) {
        event.preventDefault();
        end('cancelled');
        return;
      }
      const isF5 = input.key === 'F5' && !input.alt && !input.control && !input.meta && !input.shift;
      const isAccelR = typeof input.key === 'string' && input.key.toLowerCase() === 'r'
        && !input.alt && !input.shift
        && (platform === 'darwin' ? (input.meta && !input.control) : (input.control && !input.meta));
      if (!isF5 && !isAccelR) return;
      event.preventDefault();
      if (result === null && contents && !contents.isDestroyed()) contents.reload?.();
    };
    const guardNavigation = (event) => {
      if (guard.allowNavigation(event.url, event.isMainFrame === true)) return;
      event.preventDefault();
      end('blocked', NOTICES.blocked);
    };

    const bounds = windowBounds({ workArea: ownerWorkArea(electron, mainWindow, platform) ?? clientAreaOf(mainWindow), saved: savedSize() });
    const initialDark = resolveDark();
    const modalIcon = (platform === 'win32' || platform === 'linux') && typeof windowIcon === 'string' && windowIcon !== '' ? windowIcon : undefined;
    modal = new electron.BrowserWindow({
      title: TITLE, parent: mainWindow, modal: false, resizable: true, show: false,
      ...(modalIcon === undefined ? {} : { icon: modalIcon }),
      backgroundColor: themeBackgroundColor({ dark: initialDark }),
      ...authWindowChrome({ platform, dark: initialDark }),
      ...(bounds === null ? {} : {
        width: bounds.width,
        height: bounds.height,
        minWidth: bounds.minWidth,
        minHeight: bounds.minHeight,
        ...(platform === 'linux' ? {} : { x: bounds.x, y: bounds.y }),
      }),
      autoHideMenuBar: true, webPreferences: WEB_PREFERENCES,
    });
    openWindows.add(modal);
    let view = null;
    const onThemeUpdated = () => {
      if (!modal.isDestroyed() && result === null) {
        const nextDark = resolveDark();
        const nextBg = themeBackgroundColor({ dark: nextDark });
        modal.setBackgroundColor?.(nextBg);
        view?.setBackgroundColor?.(nextBg);
        if (platform === 'win32') {
          const overlay = authWindowChrome({ platform, dark: nextDark }).titleBarOverlay;
          if (overlay) modal.setTitleBarOverlay?.(overlay);
        }
        void toolbarChrome(modal.webContents, { dark: nextDark }).catch(() => {});
      }
    };
    electron.nativeTheme?.on?.('updated', onThemeUpdated);
    detachTheme = () => electron.nativeTheme?.removeListener?.('updated', onThemeUpdated);
    modal.removeMenu?.();
    modal.on('closed', () => {
      openWindows.delete(modal);
      end('cancelled');
    });
    modal.webContents.on('before-input-event', handleKeyInput);
    modal.webContents.on('will-navigate', (event) => event.preventDefault());
    modal.webContents.on('will-redirect', (event) => event.preventDefault());
    modal.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    modal.webContents.on('did-navigate-in-page', (_event, committed, isMainFrame) => {
      if (!isMainFrame) return;
      if (committed === `${TOOLBAR_URL}#cancel`) {
        end('cancelled');
        return;
      }
      if (committed === `${TOOLBAR_URL}#reload` && result === null && contents && !contents.isDestroyed()) {
        contents.reload?.();
      }
    });
    view = new electron.WebContentsView({ webPreferences: { ...WEB_PREFERENCES, session: kept.session } });
    view.setBackgroundColor?.(themeBackgroundColor({ dark: initialDark }));
    contents = view.webContents;
    lease = kept.attach(contents, guard);
    contents.on('before-input-event', handleKeyInput);
    modal.contentView.addChildView(view);
    const layout = createAuthLayout({ modal, view, contents, platform });
    const syncFrameState = (patch) => {
      if (!modal.isDestroyed() && result === null) {
        void toolbarChrome(modal.webContents, patch).catch(() => {});
      }
    };
    const syncWindowState = () => {
      syncFrameState({ maximized: Boolean(modal.isMaximized?.() || modal.isFullScreen?.()) });
      layout();
    };
    modal.on('focus', () => syncFrameState({ focused: true }));
    modal.on('blur', () => syncFrameState({ focused: false }));
    modal.on('maximize', syncWindowState);
    modal.on('unmaximize', syncWindowState);
    modal.on('enter-full-screen', syncWindowState);
    modal.on('leave-full-screen', syncWindowState);
    modal.on('resize', layout);
    layout();
    contents.on('will-frame-navigate', guardNavigation);
    contents.on('will-redirect', guardNavigation);
    contents.on('render-process-gone', (_event, details) => {
      // A clean exit is a process swap (a redirect can do one), not a failed page.
      if (details?.reason === 'clean-exit') return;
      end('failed', NOTICES.failed(rendererGoneCode(details?.reason)), rendererGoneCode(details?.reason));
    });
    contents.on('did-start-loading', () => {
      if (result === null && !modal.isDestroyed()) {
        void toolbarLoading(modal.webContents, true).catch(() => {});
      }
    });
    contents.on('did-stop-loading', () => {
      if (result === null && !modal.isDestroyed()) {
        void toolbarLoading(modal.webContents, false).catch(() => {});
      }
    });
    contents.on('did-fail-load', (_event, code, _description, _failedUrl, isMainFrame) => {
      if (isMainFrame && code !== -3) { // ERR_ABORTED can be a superseded load.
        end('failed', NOTICES.failed(typeof code === 'number' ? `NET_${code}` : 'PAGE_LOAD_FAILED'), typeof code === 'number' ? `NET_${code}` : 'PAGE_LOAD_FAILED');
      }
    });
    contents.on('did-navigate', (_event, committed) => {
      // The committed page may have reset the view's zoom; lay it out again.
      layout.reset();
      layout();
      // The plugin's own server has the request, and so the code: the window has nothing left to do.
      if (isTrustedNavigation(committed, policy) === 'callback') {
        end('callback');
        return;
      }
      void showOrigin(committed).catch(() => end('failed', NOTICES.failed('TOOLBAR_STATUS_FAILED'), 'TOOLBAR_STATUS_FAILED'));
    });
    contents.setWindowOpenHandler(() => {
      end('blocked', NOTICES.blocked);
      return { action: 'deny' };
    });
    contents.on('did-finish-load', () => {
      layout.reset();
      layout();
      if (result === null) contents.focus?.();
    });

    const endedCode = () => (result === 'released' ? TRUSTED_OPEN.SESSION_UNAVAILABLE : TRUSTED_OPEN.WINDOW_FAILED);
    let toolbarReady;
    try {
      toolbarReady = modal.webContents.loadURL(TOOLBAR_URL);
    } catch (error) {
      toolbarReady = Promise.reject(error);
    }
    return Promise.resolve(toolbarReady)
      .then(async () => {
        if (result !== null) throw endedCode();
        await toolbarStatus(modal.webContents, labelFor(origin), origin, { state: secure ? 'https' : 'http', loading: true, platform, dark: resolveDark(), focused: true, maximized: Boolean(modal.isMaximized?.() || modal.isFullScreen?.()), cancelText: '取消授权' });
        if (result !== null) throw endedCode();
        modal.show();
        modal.focus?.();
        void contents.loadURL(url).catch((error) => {
          if (error?.code === 'ERR_ABORTED') return;
          end('failed', NOTICES.failed(loadCode(error)), loadCode(error));
        });
      })
      .catch((error) => {
        // The window could not be made ready: it ends, and the ask is refused with a fixed
        // code; what went wrong is in the finish event, never in the reply.
        if (result !== null) throw endedCode();
        end('failed', NOTICES.failed(TRUSTED_OPEN.WINDOW_FAILED), typeof error?.code === 'string' && error.code !== '' ? error.code : 'TOOLBAR_LOAD_FAILED');
        throw TRUSTED_OPEN.WINDOW_FAILED;
      });
  }

  return {
    /** Every ask, allowed or not, is one audit event; an allowed one opens a window in the kept session. */
    async open(request) {
      const policy = getPolicy();
      const pending = getKeptSession()?.settled?.();
      if (pending) await pending;
      // Asked before the package's policy is read, or with the switch off, there is no kept session: nothing to lend.
      const judged = judgeTrustedOpen(request, policy, getKeptSession()?.iamOrigin ?? null);
      onEvent({
        type: 'trusted-open', pluginId: typeof request?.pluginId === 'string' ? request.pluginId : null, at: now(),
        // The origin of the address as written, or null; never its path or query.
        origin: parseWebTarget(typeof request?.url === 'string' ? request.url : null)?.origin ?? null,
        result: judged.ok ? 'opened' : judged.code,
      });
      if (!judged.ok) return { opened: false, code: judged.code };
      try {
        await show(judged);
      } catch (code) {
        return { opened: false, code: typeof code === 'string' ? code : TRUSTED_OPEN.WINDOW_FAILED };
      }
      return { opened: true, origin: judged.origin };
    },

    /** The windows open now. */
    get size() {
      return openWindows.size;
    },
  };
}
