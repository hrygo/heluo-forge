import { authWindowChrome, createAuthLayout, toolbarChrome, toolbarLoading, toolbarStatus, TOOLBAR_URL, WEB_PREFERENCES } from './auth-frame.mjs';
import { createIsolatedIamSession } from './iam-session.mjs';
import { clientAreaOf, ownerWorkArea, windowBounds } from './iam-window-size.mjs';
import { isLegacyIamAuthorization, isLoopbackLiteral, parseWebTarget } from './navigation.mjs';
import { rendererGoneCode } from './renderer-health.mjs';
import { themeBackgroundColor } from './window-chrome.mjs';

const TITLE = '企业账号登录';
// What the toolbar calls the identity platform when the package names no other.
const DEFAULT_DISPLAY_NAME = '统一身份认证平台';
const HOST_TIMEOUT_MS = 30_000;
const CANCEL_TIMEOUT_MS = 5_000;
const PRINCIPAL_TIMEOUT_MS = 2_000;
const API_PREFIX = '/api/forge-iam';
const REASONS = {
  timeout: '企业账号登录已超时，请重试。',
  blocked: '认证页面请求了当前应用未允许的地址或窗口。请重试，如仍失败请联系管理员。',
  failed: '企业账号登录未完成。请重试，如仍失败请联系管理员。',
  cancelUnconfirmed: '暂时无法确认上次登录已取消。请重试，如仍失败请重新打开小原 Work。',
  released: '企业账号已退出登录或切换了账号，请重新登录。',
};
const CLOCK_NOTICE = '身份令牌的时间校验未通过。请先校准系统时间与时区，再重新登录。';
const HOST_LOGIN_NOTICES = new Map([
  ['IAM_CALLBACK_UNAVAILABLE', '登录回调暂不可用，请重试。'],
  ['IAM_CALLBACK_PORT_UNAVAILABLE', '登录回调端口被占用，暂时无法登录，请联系管理员。'],
  ['IAM_CALLBACK_BIND_FAILED', '登录回调地址无法启用，请联系管理员检查登录配置。'],
  ['IAM_CONFIG_INVALID', '企业登录设置有误，请联系管理员。'],
  ['IAM_UNCONFIGURED', '企业登录尚未配置，请联系管理员。'],
  ['IAM_DISCOVERY_FAILED', '无法获取企业登录服务配置（Discovery 失败），请检查网络连接或联系管理员。'],
  ['IAM_CREDENTIALS_UNAVAILABLE', '本机凭据存储不可用，暂时无法完成登录，请检查磁盘权限或联系管理员。'],
  ['IAM_DESKTOP_PRESENTATION_REQUIRED', '当前运行模式不支持桌面端内嵌登录，请重新打开小原 Work。'],
  ['IAM_EXCLUSIVE_CONFLICT', '检测到另一个服务实例正在使用同一企业登录配置，请关闭冲突进程后重试。'],
  ['IAM_ATTEMPT_CANCELLED', '本次登录已取消，请重试。'],
  ['IAM_CLIENT_AUTH_UNVERIFIED', '无法验证本机的企业登录凭据，请联系管理员核对本机预置的客户端密钥。'],
  ['IAM_CLIENT_AUTH_CHANGED', '客户端认证已变化，请重新登录。'],
  ['IAM_UNREACHABLE', '暂时无法连接登录服务，请稍后重试。'],
  ['IAM_ID_TOKEN_EXPIRED', CLOCK_NOTICE],
  ['IAM_ID_TOKEN_ISSUED_AT', CLOCK_NOTICE],
  ['IAM_ID_TOKEN_NOT_BEFORE', CLOCK_NOTICE],
]);
const SETTLED_HOST_STATES = new Set(['unconfigured', 'signed-out', 'ready', 'expired', 'unreachable', 'error']);

// Chromium blocks anchor navigation from a data document. The app-owned
// toolbar sends its one action as a same-document history event.

function oneParameter(url, name) {
  const values = url.searchParams.getAll(name);
  return values.length === 1 && values[0] !== '' ? values[0] : null;
}

function normalizeHttpOrigin(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const trimmed = value.trim();
  const parsed = parseWebTarget(trimmed);
  if (!parsed || parsed.protocol !== 'http:' || parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '' || parsed.origin !== trimmed) {
    return null;
  }
  return parsed.origin;
}

function diagnoseLoginTarget(result, { origin, allowMockIam, allowedHttpOrigin }) {
  if (result?.view?.loginPresentation !== 'desktop') {
    return { ok: false, code: 'PRESENTATION_INVALID' };
  }
  const authorization = parseWebTarget(result?.authorizationUrl);
  if (!authorization) {
    return { ok: false, code: 'AUTHORIZATION_URL_INVALID' };
  }
  if (authorization.origin === origin) {
    return { ok: false, code: 'AUTHORIZATION_SAME_ORIGIN' };
  }
  if (authorization.href.includes('#')) {
    return { ok: false, code: 'AUTHORIZATION_HAS_FRAGMENT' };
  }
  const matchesPinnedHttp = allowedHttpOrigin !== null && authorization.protocol === 'http:' && authorization.origin === allowedHttpOrigin;
  if (!(authorization.protocol === 'https:' || (allowMockIam && isLoopbackLiteral(authorization)) || matchesPinnedHttp)) {
    return { ok: false, code: 'AUTHORIZATION_INSECURE_HTTP' };
  }
  if (!isLegacyIamAuthorization(authorization)) {
    return { ok: false, code: 'AUTHORIZATION_PARAMS_INVALID' };
  }

  const callback = parseWebTarget(oneParameter(authorization, 'redirect_uri'));
  const state = oneParameter(authorization, 'state');
  if (!callback || !isLoopbackLiteral(callback) || callback.origin === authorization.origin
      || !callback.port || callback.pathname === '/' || /[?#]/u.test(callback.href) || !state) {
    return { ok: false, code: 'CALLBACK_INVALID' };
  }
  return { ok: true, target: { authorization, callback, state } };
}

function callbackMatches(url, { callback, state }) {
  if (url.origin !== callback.origin || url.pathname !== callback.pathname || url.href.includes('#')
      || oneParameter(url, 'state') !== state) return false;
  return ['code', 'error'].some((name) => oneParameter(url, name) !== null
    && !url.searchParams.has(name === 'code' ? 'error' : 'code'));
}

async function post(session, origin, action, timeout) {
  return session.fetch(new URL(`${API_PREFIX}/${action}`, origin).href, {
    method: 'POST',
    credentials: 'include',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      'x-forge-iam-request': '1',
      'x-forge-iam-desktop': '1',
    },
    body: '{}',
    signal: AbortSignal.timeout(timeout),
  });
}

async function cancelHost({ session, origin }) {
  try {
    const response = await post(session, origin, 'cancel', CANCEL_TIMEOUT_MS);
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const view = (await response.json())?.view;
    return SETTLED_HOST_STATES.has(view?.state) ? view : null;
  } catch {
    return null;
  }
}

async function readSignedInPrincipal(session, origin, timeoutMs) {
  try {
    const response = await session.fetch(new URL(`${API_PREFIX}/session`, origin).href, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      try {
        await response.body?.cancel?.();
      } catch {
        // The body of a failed reply is not read.
      }
      return null;
    }
    const subject = (await response.json())?.principal?.subject;
    return typeof subject === 'string' && subject !== '' ? subject : null;
  } catch {
    return null;
  }
}

/**
 * The enterprise sign-in of the shell. `onEvent` is told what came of an
 * attempt and little of where it went: `{ type: 'open' }` when the window is
 * made, `{ type: 'host-error', code }` when the Host refused the sign-in with
 * its own code, `{ type: 'target-ready', origin }` once a checked target is
 * about to load, and `{ type: 'finish', reason }` once, with the reason the
 * user is told. The authorization address, its query and a state never reach
 * it. `windowSize` is `{ load(), save({ width, height }) }` or null; a failed
 * save there never changes the attempt.
 *
 * `getKeptSession` gives the session the process keeps (`iam-session.mjs`) for
 * the attempt at hand, or null when none is kept. With one, the attempt is shown in it and nothing of it is
 * cleaned up at the end: the identity platform's cookie stays for the next
 * window, a later sign-in or a plugin's authorization page. The `finish` event
 * then says `kept`, and how many pages of the identity platform the view
 * committed (`iamPages`): none means the session was reused without a prompt.
 * When the kept session is dropped while the window is open, the attempt ends
 * as cancelled.
 */
export function createDesktopIamLogin(electron, { allowMockIam = false, allowedHttpOrigin = null, getAllowedHttpOrigin = null, getKeptSession = null, isDarkTheme = null, onEvent = () => {}, onDiagnostic = null, platform = process.platform, successDelayMs = 350, windowIcon = undefined, windowSize = null } = {}) {
  let active = null;
  let unconfirmedCancellation = null;

  function open({ owner, workspace, origin, displayName }) {
    if (active !== null) {
      const modal = active.modal;
      if (modal && !modal.isDestroyed()) modal.focus();
      return;
    }

    const finished = Promise.withResolvers();
    const attempt = { modal: null, done: null, finish };
    const keptSession = typeof getKeptSession === 'function' ? getKeptSession() : null;
    const startedAt = Date.now();
    let authSession;
    // The partition of the attempt's own, dropped when the attempt ends, and its guard's place in whichever session.
    let own = null;
    let lease = null;
    let contents;
    let timer;
    let iamPages = 0;
    let target;
    let reason;
    let notice;
    let requested = false;
    let lastNormalSize = null;
    let shown = false;
    let toolbarReady = Promise.resolve();
    let detachTheme = null;
    let signedInPrincipal = null;
    let successSettled = false;
    let recoverableError = false;
    let layout = null;
    const platformName = typeof displayName === 'string' && displayName.trim() !== '' ? displayName.trim() : DEFAULT_DISPLAY_NAME;
    const workspaceSession = workspace.session;
    const resolveDark = () => (typeof isDarkTheme === 'function' ? Boolean(isDarkTheme()) : Boolean(electron.nativeTheme?.shouldUseDarkColors));

    function rememberedSize() {
      try {
        return windowSize?.load?.() ?? null;
      } catch {
        return null;
      }
    }

    /** Keeps the last size the user chose; geometry from maximizing or full screen is not one. */
    function rememberSize() {
      const modal = attempt.modal;
      if (!modal || modal.isDestroyed() || !shown) return;
      if (modal.isMaximized?.() || modal.isMinimized?.() || modal.isFullScreen?.()) return;
      const size = modal.getSize();
      if (size[0] > 0 && size[1] > 0) lastNormalSize = { width: size[0], height: size[1] };
    }

    /** Writes the size the user last chose; a store failure is reported there and never blocks the sign-in. */
    function persistSize() {
      if (lastNormalSize === null) return;
      const size = lastNormalSize;
      lastNormalSize = null;
      try {
        windowSize?.save?.(size);
      } catch {
        // The store reports its own failures.
      }
    }

    /** Updates only the toolbar's read-only status slots; the sign-in page is never touched. */
    async function setStatus(label, site, options) {
      await toolbarReady;
      const modal = attempt.modal;
      if (!modal || modal.isDestroyed()) throw new Error('WINDOW_GONE');
      // The loaded toolbar always has both slots; a missing one means the page
      // is not the toolbar and the attempt cannot present itself truthfully.
      await toolbarStatus(modal.webContents, label, site, options);
    }

    function finish(outcome, message = REASONS[outcome], diagnostic = null) {
      if (reason !== undefined) return;
      reason = outcome;
      if (detachTheme !== null) {
        try {
          detachTheme();
        } catch {
          // Cleanup must never break the sign-in.
        }
        detachTheme = null;
      }
      // The window's guard goes first: nothing of what is still in flight may load.
      lease?.detach();
      if (outcome === 'success' && target && keptSession !== null) {
        keptSession.signedIn({
          iamOrigin: target.authorization.origin, workspaceSession, origin, principal: signedInPrincipal,
        });
      }
      onEvent(keptSession === null ? { type: 'finish', reason: outcome } : { type: 'finish', reason: outcome, kept: keptSession.kept, iamPages });
      notice = message;
      persistSize();
      clearTimeout(timer);
      if (diagnostic !== null && typeof onDiagnostic === 'function') {
        try {
          onDiagnostic({ ...diagnostic, durationMs: Date.now() - startedAt });
        } catch {
          // Diagnostic logging must never break login cleanup.
        }
      }
      finished.resolve();
      if (contents && !contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
      if (attempt.modal && !attempt.modal.isDestroyed()) attempt.modal.destroy();
    }

    function retryLoad() {
      if (reason !== undefined || !target || !recoverableError || !contents || contents.isDestroyed()) return;
      recoverableError = false;
      layout?.show();
      const transport = target.authorization.protocol === 'https:' ? 'https' : 'http';
      void setStatus(platformName, target.authorization.origin, { state: transport, loading: true, cancelText: '取消' }).catch(() => {});
      void contents.loadURL(target.authorization.href).catch((error) => {
        if (error?.code === 'ERR_ABORTED') return;
        const loadCode = typeof error?.code === 'string' && error.code !== '' ? error.code : 'PAGE_LOAD_REJECTED';
        showRecoverableLoadError(loadCode);
      });
    }

    function handleKeyInput(event, input) {
      if (input.type !== 'keyDown' || input.isAutoRepeat || input.isComposing) return;
      if (input.key === 'Escape' && !input.alt && !input.control && !input.meta && !input.shift) {
        event.preventDefault();
        finish('cancelled');
        return;
      }
      const isF5 = input.key === 'F5' && !input.alt && !input.control && !input.meta && !input.shift;
      const isAccelR = typeof input.key === 'string' && input.key.toLowerCase() === 'r'
        && !input.alt && !input.shift
        && (platform === 'darwin' ? (input.meta && !input.control) : (input.control && !input.meta));
      if (!isF5 && !isAccelR) return;
      event.preventDefault();
      if (recoverableError) {
        retryLoad();
      } else if (reason === undefined && target && contents && !contents.isDestroyed()) {
        contents.reload?.();
      }
    }

    function allowNavigation(rawUrl, mainFrame, method = 'GET') {
      if (reason !== undefined || !target) return false;
      if (!mainFrame && rawUrl === 'about:blank') return true;
      const url = parseWebTarget(rawUrl);
      if (url === null) return false;
      if (url.origin === target.authorization.origin) return true;
      return mainFrame && method === 'GET' && callbackMatches(url, target);
    }

    function guardNavigation(event) {
      if (allowNavigation(event.url, event.isMainFrame === true)) return;
      event.preventDefault();
      finish('blocked', REASONS.blocked, { stage: 'navigation-blocked', code: 'NAVIGATION_BLOCKED' });
    }

    async function succeedAfterCallback() {
      if (successSettled || reason !== undefined) return;
      successSettled = true;
      clearTimeout(timer);
      layout?.hide();
      void setStatus('登录成功，正在进入小原 Work…', '', { state: 'success', loading: false, cancelText: '关闭' }).catch(() => {});
      const principalPromise = keptSession !== null && signedInPrincipal === null
        ? readSignedInPrincipal(workspaceSession, origin, PRINCIPAL_TIMEOUT_MS)
        : Promise.resolve(null);
      const delayPromise = successDelayMs > 0
        ? new Promise((resolve) => {
          const delayTimer = setTimeout(resolve, successDelayMs);
          delayTimer.unref?.();
        })
        : Promise.resolve();
      const [subject] = await Promise.all([principalPromise, delayPromise]);
      if (reason !== undefined) return;
      if (subject !== null) signedInPrincipal = subject;
      finish('success');
      if (owner && !owner.isDestroyed()) owner.focus?.();
    }

    function recordDiagnostic(diagnostic) {
      if (diagnostic !== null && typeof onDiagnostic === 'function') {
        try {
          onDiagnostic({ ...diagnostic, durationMs: Date.now() - startedAt });
        } catch {
          // Diagnostic logging must never break login flows.
        }
      }
    }

    function showRecoverableLoadError(code) {
      if (reason !== undefined) return;
      if (!target || !layout) {
        finish('failed', `企业认证页面加载失败（${code}）。请检查网络或代理设置后重试，如仍失败请联系管理员。`, {
          stage: 'page-load',
          code,
        });
        return;
      }
      recoverableError = true;
      recordDiagnostic({ stage: 'page-load', code });
      layout.hide();
      void setStatus('认证页面加载失败', target.authorization.origin, {
        state: 'error',
        loading: false,
        cancelText: '关闭窗口',
        errorMessage: '请检查当前网络连接或代理设置后点击重试。',
        errorCode: code,
      }).catch(() => {
        finish('failed', `企业认证页面加载失败（${code}）。请检查网络或代理设置后重试，如仍失败请联系管理员。`, {
          stage: 'page-load',
          code,
        });
      });
    }

    function createModal() {
      // What the session's guards ask this window (iam-session.mjs).
      const guard = {
        allowNavigation,
        blocked: (code) => finish('blocked', REASONS.blocked, { stage: 'navigation-blocked', code }),
        released: () => finish('cancelled', REASONS.released),
        loadOrigins: () => (target ? [target.authorization.origin] : []),
      };
      // Shown in the session the process keeps when there is one, else in a partition of the attempt's own.
      if (keptSession !== null) authSession = keptSession.session;
      else {
        own = createIsolatedIamSession(electron);
        authSession = own.session;
        lease = own.attach(guard);
      }

      const area = ownerWorkArea(electron, owner, platform) ?? clientAreaOf(owner);
      const bounds = windowBounds({ workArea: area, saved: rememberedSize() });
      const initialDark = resolveDark();
      const backgroundColor = themeBackgroundColor({ dark: initialDark });
      const modalIcon = (platform === 'win32' || platform === 'linux') && typeof windowIcon === 'string' && windowIcon !== '' ? windowIcon : undefined;
      const modal = new electron.BrowserWindow({
        title: TITLE, parent: owner, modal: false, resizable: true, show: false,
        ...(modalIcon === undefined ? {} : { icon: modalIcon }),
        backgroundColor,
        ...authWindowChrome({ platform, dark: initialDark }),
        ...(bounds === null ? {} : {
          width: bounds.width,
          height: bounds.height,
          minWidth: bounds.minWidth,
          minHeight: bounds.minHeight,
          // Linux leaves placement to the window manager; the other platforms centre on the owner's display.
          ...(platform === 'linux' ? {} : { x: bounds.x, y: bounds.y }),
        }),
        autoHideMenuBar: true, webPreferences: WEB_PREFERENCES,
      });
      attempt.modal = modal;
      const onThemeUpdated = () => {
        if (!modal.isDestroyed() && reason === undefined) {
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
      let view = null;
      modal.on('closed', () => finish('cancelled'));
      modal.webContents.on('before-input-event', handleKeyInput);
      modal.webContents.on('will-navigate', (event) => event.preventDefault());
      modal.webContents.on('will-redirect', (event) => event.preventDefault());
      modal.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      modal.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (!isMainFrame) return;
        if (url === `${TOOLBAR_URL}#cancel`) {
          finish('cancelled');
          return;
        }
        if (url === `${TOOLBAR_URL}#reload`) {
          if (reason === undefined && target && !recoverableError && contents && !contents.isDestroyed()) {
            contents.reload?.();
          }
          return;
        }
        if (url === `${TOOLBAR_URL}#retry`) {
          retryLoad();
        }
      });
      view = new electron.WebContentsView({ webPreferences: { ...WEB_PREFERENCES, session: authSession } });
      view.setBackgroundColor?.(backgroundColor);
      contents = view.webContents;
      contents.on('before-input-event', handleKeyInput);
      modal.contentView.addChildView(view);
      lease ??= keptSession.attach(contents, guard);
      layout = createAuthLayout({ modal, view, contents, platform });
      const syncFrameState = (patch) => {
        if (!modal.isDestroyed() && reason === undefined) {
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
      modal.on('resize', () => {
        rememberSize();
        layout();
      });
      // Keep the empty WebContentsView collapsed during the preparing handshake so the shell skeleton stays visible.
      layout.hide();
      contents.on('will-frame-navigate', guardNavigation);
      contents.on('will-redirect', guardNavigation);
      contents.on('render-process-gone', (_event, details) => {
        // A clean exit is a process swap (an IdP redirect can do that), not a
        // failed sign-in: the replacement renderer carries on loading.
        if (details?.reason === 'clean-exit') return;
        const goneCode = rendererGoneCode(details?.reason);
        finish('failed', `企业认证页面异常退出（${goneCode}），请重试。`, {
          stage: 'page-load',
          code: goneCode,
        });
      });
      contents.on('did-start-loading', () => {
        if (reason === undefined && !recoverableError && !modal.isDestroyed()) {
          void toolbarLoading(modal.webContents, true).catch(() => {});
        }
      });
      contents.on('did-stop-loading', () => {
        if (reason === undefined && !modal.isDestroyed()) {
          void toolbarLoading(modal.webContents, false).catch(() => {});
        }
      });
      contents.on('did-fail-load', (_event, code, _description, _failedUrl, isMainFrame) => {
        if (isMainFrame && code !== -3) { // ERR_ABORTED can be a superseded load.
          const netCode = typeof code === 'number' ? `NET_${code}` : 'PAGE_LOAD_FAILED';
          showRecoverableLoadError(netCode);
        }
      });
      contents.on('did-navigate', (_event, url, status) => {
        // The committed page may have reset the view's zoom; lay it out again.
        layout.reset();
        layout();
        // IAM can use HTTP errors to render retryable login and MFA forms.
        const loaded = parseWebTarget(url);
        if (loaded?.origin === target?.authorization.origin) iamPages += 1;
        if (!target || !loaded || !callbackMatches(loaded, target)) return;
        if (status === 200) {
          void succeedAfterCallback();
        } else if (status >= 400) {
          // The Host page can contain instructions for recovering, such as
          // correcting the device clock. Keep it visible until dismissal.
          clearTimeout(timer);
          void setStatus('登录未完成，请按页面提示处理', '', { state: 'callback', loading: false, cancelText: '关闭窗口' }).catch(() => {});
        } else {
          const statusCode = `CALLBACK_HTTP_${status}`;
          finish('failed', `登录回调返回异常状态（${statusCode}），请重试，如仍失败请联系管理员。`, {
            stage: 'callback',
            code: statusCode,
            httpStatus: status,
          });
        }
      });
      contents.setWindowOpenHandler(() => {
        finish('blocked', REASONS.blocked, { stage: 'navigation-blocked', code: 'WINDOW_OPEN_BLOCKED' });
        return { action: 'deny' };
      });
      contents.on('did-finish-load', () => {
        layout.reset();
        layout();
        if (reason === undefined && target) contents.focus?.();
      });
      toolbarReady = modal.webContents.loadURL(TOOLBAR_URL).then(async () => {
        if (reason === undefined) {
          await toolbarChrome(modal.webContents, {
            platform,
            dark: resolveDark(),
            focused: true,
            maximized: Boolean(modal.isMaximized?.() || modal.isFullScreen?.()),
          });
          if (reason !== undefined || modal.isDestroyed()) return;
          modal.show();
          shown = true;
          modal.focus?.();
        }
      }, (error) => finish('failed', '企业登录窗口初始化失败，请重试，如仍失败请联系管理员。', {
        stage: 'toolbar-load',
        code: typeof error?.code === 'string' ? error.code : 'TOOLBAR_LOAD_FAILED',
      }));
    }

    async function run() {
      try {
        if (keptSession !== null) {
          const pending = keptSession.settled?.();
          if (pending) await pending;
        }
        if (reason !== undefined) return;
        createModal();
        if (unconfirmedCancellation) {
          // Host reuses a still-pending authorization. Confirm cancellation
          // before a new view can request fresh authorization.
          if (await cancelHost(unconfirmedCancellation) === null) {
            finish('cancelUnconfirmed');
            return;
          }
          unconfirmedCancellation = null;
          if (reason !== undefined) return;
        }
        requested = true;
        const response = await post(workspaceSession, origin, 'sign-in', HOST_TIMEOUT_MS);
        let result = null;
        let bodyInvalid = false;
        try {
          result = await response.json();
        } catch {
          bodyInvalid = true;
        }
        if (reason !== undefined) return;
        if (!response.ok) {
          onEvent({ type: 'host-error', code: typeof result?.error?.code === 'string' ? result.error.code : null });
          const errorCode = typeof result?.error?.code === 'string' && result.error.code !== '' ? result.error.code : `HTTP_${response.status}`;
          const mapped = HOST_LOGIN_NOTICES.get(errorCode);
          finish('failed', mapped ?? `企业账号登录未完成（${errorCode}）。请重试，如仍失败请联系管理员。`, {
            stage: 'host-sign-in-response',
            code: errorCode,
            httpStatus: response.status,
          });
          return;
        }
        if (bodyInvalid || result === null || typeof result !== 'object') {
          finish('failed', '企业账号登录未完成（HOST_INVALID_JSON）。请重试，如仍失败请联系管理员。', {
            stage: 'host-sign-in-response',
            code: 'HOST_INVALID_JSON',
            httpStatus: response.status,
          });
          return;
        }
        if (result?.view?.loginPresentation === 'desktop' && result.view.state === 'ready' && result.authorizationUrl === null) {
          signedInPrincipal = typeof result.view.principal === 'string' && result.view.principal !== '' ? result.view.principal : null;
          finish('success');
          return;
        }
        const pinnedHttpOrigin = normalizeHttpOrigin(typeof getAllowedHttpOrigin === 'function' ? getAllowedHttpOrigin() : allowedHttpOrigin);
        const checked = diagnoseLoginTarget(result, { origin, allowMockIam, allowedHttpOrigin: pinnedHttpOrigin });
        if (!checked.ok || !Number.isFinite(result.attemptExpiresAt)) {
          const validationCode = !checked.ok ? checked.code : 'ATTEMPT_EXPIRY_INVALID';
          finish('failed', `企业认证地址不符合壳内登录约束（${validationCode}），请联系管理员。`, {
            stage: 'target-validation',
            code: validationCode,
          });
          return;
        }
        target = checked.target;
        const remainingMs = result.attemptExpiresAt - Date.now();
        if (remainingMs <= 0) {
          finish('timeout');
          return;
        }
        timer = setTimeout(() => finish('timeout'), remainingMs);
        timer.unref?.();
        // Show the validated origin and transport before loading the page.
        const transport = target.authorization.protocol === 'https:' ? 'https' : 'http';
        try {
          await setStatus(platformName, target.authorization.origin, { state: transport, loading: true });
        } catch {
          finish('failed', '企业登录窗口初始化失败，请重试，如仍失败请联系管理员。', {
            stage: 'toolbar-load',
            code: 'TOOLBAR_STATUS_FAILED',
          });
          return;
        }
        if (reason !== undefined) return;
        onEvent({ type: 'target-ready', origin: target.authorization.origin });
        layout?.show();
        void contents.loadURL(target.authorization.href).catch((error) => {
          if (error?.code === 'ERR_ABORTED') return;
          const loadCode = typeof error?.code === 'string' && error.code !== '' ? error.code : 'PAGE_LOAD_REJECTED';
          showRecoverableLoadError(loadCode);
        });
        await finished.promise;
      } catch (error) {
        const isTimeout = error?.name === 'TimeoutError';
        const reqCode = isTimeout
          ? 'HOST_SIGN_IN_TIMEOUT'
          : (typeof error?.code === 'string' && error.code !== '' ? error.code : 'HOST_SIGN_IN_REQUEST_FAILED');
        const reqMessage = isTimeout
          ? '本地登录服务响应超时，请重试，如仍失败请联系管理员。'
          : `无法连接本地登录服务（${reqCode}）。请重试，如仍失败请联系管理员。`;
        finish('failed', reqMessage, {
          stage: 'host-sign-in-request',
          code: reqCode,
        });
      } finally {
        if (requested && reason !== 'success') {
          // A close while sign-in is in flight waits for that request before the
          // Host cancel. A new click cannot race this cancel against its attempt.
          const context = { session: workspaceSession, origin };
          const view = await cancelHost(context);
          unconfirmedCancellation = view === null ? context : null;
          if (reason === 'timeout' && view?.state === 'ready') notice = undefined;
          if (reason === 'timeout' && view?.state === 'error' && view.error !== 'IAM_ATTEMPT_EXPIRED') {
            notice = HOST_LOGIN_NOTICES.get(view.error) ?? REASONS.failed;
          }
        }
        lease?.detach();
        // A kept session is left as it is; the attempt's own is dropped with its browsing data.
        if (own !== null) await own.release();
        else if (keptSession !== null && reason !== 'success' && !keptSession.kept) {
          // This process never established a kept session: drop what an attempted
          // sign-in left in the partition, since no stream was watching it.
          await keptSession.discard();
        }
        active = null;
        const message = unconfirmedCancellation ? REASONS.cancelUnconfirmed : notice;
        if (message && !owner.isDestroyed()) {
          void electron.dialog.showMessageBox(owner, {
            type: 'warning', title: TITLE, message, buttons: ['确定'],
          }).catch(() => {});
        }
      }
    }

    active = attempt;
    onEvent({ type: 'open' });
    attempt.done = run();
  }

  function cancel() {
    active?.finish('cancelled');
    return active?.done;
  }

  return { open, cancel };
}
