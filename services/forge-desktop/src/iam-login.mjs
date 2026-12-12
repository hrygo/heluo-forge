import { createHash, randomUUID } from 'node:crypto';

import { windowBounds } from './iam-window-size.mjs';
import { isLegacyIamAuthorization, isLoopbackLiteral, parseWebTarget, permissionAllowed } from './navigation.mjs';
import { rendererGoneCode } from './renderer-health.mjs';
import { DARK_BACKGROUND, LIGHT_BACKGROUND, themeBackgroundColor } from './window-chrome.mjs';

const TITLE = '企业账号登录';
const TOOLBAR_HEIGHT = 52;
// The sign-in page keeps its own responsive layout: the viewport follows the
// window up to this width, is centred beyond it, and only shrinks (with a
// proportional zoom) below the floor. Both numbers are P0 candidates
// (PLAN-037 §3.3) and change only with that evidence.
const VIEWPORT_MAX_WIDTH = 1440;
const VIEWPORT_FLOOR_WIDTH = 1024;
const MIN_ZOOM = 0.8;
// What the toolbar calls the identity platform when the package names no other.
const DEFAULT_DISPLAY_NAME = '统一身份认证平台';
const HOST_TIMEOUT_MS = 30_000;
const CANCEL_TIMEOUT_MS = 5_000;
const API_PREFIX = '/api/forge-iam';
const REASONS = {
  timeout: '企业账号登录已超时，请重试。',
  blocked: '认证页面请求了当前应用未允许的地址或窗口。请重试，如仍失败请联系管理员。',
  failed: '企业账号登录未完成。请重试，如仍失败请联系管理员。',
  cancelUnconfirmed: '暂时无法确认上次登录已取消。请重试，如仍失败请重新打开小原 Work。',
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
const WEB_PREFERENCES = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  devTools: false,
});

// Chromium blocks anchor navigation from a data document. The app-owned
// toolbar sends its one action as a same-document history event.
const CANCEL_SCRIPT = "const c=()=>history.pushState(null,'','#cancel');document.getElementById('cancel').onclick=c;";
const CANCEL_SCRIPT_HASH = createHash('sha256').update(CANCEL_SCRIPT).digest('base64');
const TOOLBAR_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${CANCEL_SCRIPT_HASH}'">
<title>${TITLE}</title>
<style>
:root {
  color-scheme: light dark;
  --bg: ${LIGHT_BACKGROUND};
  --ink: #0E2A52;
  --muted: #48607E;
  --border: #D7E3F0;
  --pill-bg: #EFF5FB;
  --pill-border: #C0D6EC;
  --btn-bg: #F8FAFC;
  --btn-hover: #EEF4FA;
  --btn-active: #E2ECF6;
  --accent: #2563EB;
  --cyan: #00D2FE;
  --warn: #92400E;
  font: 13px/1.4 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: ${DARK_BACKGROUND};
    --ink: #F1F5F9;
    --muted: #94A3B8;
    --border: rgba(148, 163, 184, 0.18);
    --pill-bg: rgba(37, 99, 235, 0.14);
    --pill-border: rgba(56, 189, 248, 0.28);
    --btn-bg: rgba(30, 41, 59, 0.72);
    --btn-hover: rgba(51, 65, 85, 0.85);
    --btn-active: rgba(51, 65, 85, 1);
    --accent: #2563EB;
    --cyan: #38BDF8;
    --warn: #FBBF24;
  }
}
body {
  position: relative;
  box-sizing: border-box;
  margin: 0;
  padding: 0 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: ${TOOLBAR_HEIGHT}px;
  background: var(--bg);
  color: var(--ink);
  border-bottom: 1px solid var(--border);
  user-select: none;
}
.status {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  overflow: hidden;
}
.indicator {
  flex-shrink: 0;
  display: none;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  color: var(--accent);
}
body[data-state="preparing"] .indicator,
body[data-state="https"] .indicator { display: inline-flex; }
body:not([data-state="https"]) .lock-icon { display: none; }
body:not([data-state="preparing"]) .pulse-dot,
body:not([data-state="preparing"]) .shimmer-track { display: none; }
.transport {
  display: none;
  flex-shrink: 0;
  color: var(--warn);
  font-weight: 500;
}
body[data-state="http"] .transport { display: inline; }
.pulse-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  animation: pulse 1.4s ease-in-out infinite;
}
@keyframes pulse {
  0%, 100% { opacity: 0.35; transform: scale(0.9); }
  50% { opacity: 1; transform: scale(1.1); }
}
.label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.site {
  min-width: 0;
  font-size: 12px;
  line-height: 1.3;
  color: var(--muted);
  background: var(--pill-bg);
  border: 1px solid var(--pill-border);
  border-radius: 999px;
  padding: 2px 9px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.site:empty { display: none; }
button {
  flex-shrink: 0;
  white-space: nowrap;
  font: inherit;
  font-weight: 500;
  color: var(--ink);
  background: var(--btn-bg);
  padding: 5px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
button:hover { background: var(--btn-hover); }
button:active { background: var(--btn-active); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.shimmer-track {
  position: absolute;
  inset: auto 0 0;
  height: 2px;
  overflow: hidden;
}
.shimmer-bar {
  position: absolute;
  inset: 0 auto 0 0;
  width: 36%;
  border-radius: 999px;
  background: linear-gradient(90deg, transparent, var(--accent), var(--cyan), transparent);
  animation: heluoShimmer 1.5s ease-in-out infinite;
}
@keyframes heluoShimmer {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(380%); }
}
@media (prefers-reduced-motion: reduce) {
  .pulse-dot, .shimmer-bar { animation: none; }
}
</style>
<body data-state="preparing">
  <div class="status" role="status" aria-live="polite">
    <span class="indicator" aria-hidden="true">
      <span class="pulse-dot"></span>
      <svg class="lock-icon" width="14" height="14" viewBox="0 0 16 16" fill="none">
        <path d="M4.5 7V5a3.5 3.5 0 1 1 7 0v2M3.5 7h9a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
      </svg>
    </span>
    <span class="transport">未加密</span>
    <span class="label" id="label">正在准备企业登录</span>
    <span class="site" id="site"></span>
  </div>
  <button id="cancel" type="button" aria-keyshortcuts="Escape">取消登录</button>
  <div class="shimmer-track" aria-hidden="true"><div class="shimmer-bar"></div></div>
  <script>${CANCEL_SCRIPT}</script>
</body>
</html>`);

/** Writes the toolbar's read-only status slots; everything else in that page stays as loaded. */
function statusScript(label, site, { state, cancelText = null }) {
  return `(() => {
  const label = document.getElementById('label');
  const site = document.getElementById('site');
  if (label === null || site === null) return false;
  label.textContent = ${JSON.stringify(label)};
  site.textContent = ${JSON.stringify(site)};
  site.title = ${JSON.stringify(site)};
  if (document.body) document.body.dataset.state = ${JSON.stringify(state)};
  ${cancelText === null ? '' : `const cancel = document.getElementById('cancel'); if (cancel) cancel.textContent = ${JSON.stringify(cancelText)};`}
  return true;
})();`;
}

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

export function createDefaultHttpIamAdapter() {
  return {
    mode: 'dsh-http',
    async beginSignIn({ workspaceSession, origin }) {
      const response = await post(workspaceSession, origin, 'sign-in', HOST_TIMEOUT_MS);
      let result = null;
      let bodyInvalid = false;
      try {
        result = await response.json();
      } catch {
        bodyInvalid = true;
      }
      return { ok: response.ok, httpStatus: response.status, bodyInvalid, result };
    },
    async cancelSignIn({ workspaceSession, origin }) {
      return cancelHost({ session: workspaceSession, origin });
    },
  };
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
 */
export function createDesktopIamLogin(electron, { allowMockIam = false, allowedHttpOrigin = null, getAllowedHttpOrigin = null, authAdapter = createDefaultHttpIamAdapter(), onEvent = () => {}, onDiagnostic = null, platform = process.platform, windowSize = null } = {}) {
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
    const startedAt = Date.now();
    let authSession;
    let contents;
    let timer;
    let target;
    let reason;
    let notice;
    let requested = false;
    let lastNormalSize = null;
    let shown = false;
    let toolbarReady = Promise.resolve();
    let detachTheme = null;
    const platformName = typeof displayName === 'string' && displayName.trim() !== '' ? displayName.trim() : DEFAULT_DISPLAY_NAME;
    const workspaceSession = workspace.session;

    /** The display the owner is on, or the primary one where the platform keeps windows there. */
    function workAreaFor(owner) {
      try {
        if (platform !== 'linux' && typeof electron.screen?.getDisplayMatching === 'function') {
          const display = electron.screen.getDisplayMatching(owner.getBounds?.() ?? {});
          if (display?.workArea) return display.workArea;
        }
        return electron.screen?.getPrimaryDisplay?.().workArea ?? null;
      } catch {
        return null;
      }
    }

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
      const updated = await modal.webContents.executeJavaScript(statusScript(label, site, options));
      // The loaded toolbar always has both slots; a missing one means the page
      // is not the toolbar and the attempt cannot present itself truthfully.
      if (updated === false) throw new Error('TOOLBAR_SLOTS_MISSING');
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
      onEvent({ type: 'finish', reason: outcome });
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

    function cancelOnEscape(event, input) {
      if (input.type !== 'keyDown' || input.key !== 'Escape' || input.isAutoRepeat || input.isComposing
          || input.alt || input.control || input.meta || input.shift) return;
      event.preventDefault();
      finish('cancelled');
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

    function denyDownload(event) {
      event.preventDefault();
      finish('blocked', REASONS.blocked, { stage: 'navigation-blocked', code: 'DOWNLOAD_BLOCKED' });
    }

    function createModal() {
      authSession = electron.session.fromPartition(`forge-iam-${randomUUID()}`, { cache: false });
      authSession.setPermissionRequestHandler((_contents, permission, callback) => callback(permissionAllowed(permission)));
      authSession.setPermissionCheckHandler(() => permissionAllowed());
      authSession.setDevicePermissionHandler(() => false);
      authSession.on('will-download', denyDownload);
      authSession.webRequest.onBeforeRequest(({ url, method, resourceType }, reply) => {
        const mainFrame = resourceType === 'mainFrame';
        const subFrame = resourceType === 'subFrame';
        if (mainFrame || subFrame) {
          const allowed = allowNavigation(url, mainFrame, method);
          reply({ cancel: !allowed });
          if (!allowed) finish('blocked', REASONS.blocked, { stage: 'navigation-blocked', code: 'REQUEST_BLOCKED' });
          return;
        }
        const webUrl = parseWebTarget(url);
        // The IdP may serve its own media or CDN assets. Keep its renderer from
        // using a subresource or background request to reach local services.
        const local = webUrl && (isLoopbackLiteral(webUrl) || webUrl.hostname === 'localhost');
        reply({ cancel: Boolean(local && webUrl.origin !== target?.authorization.origin) });
      });

      const area = workAreaFor(owner) ?? (() => {
        const [width, height] = owner.getContentSize();
        return { x: 0, y: 0, width: Math.max(width, 640), height: Math.max(height, 480) };
      })();
      const bounds = windowBounds({ workArea: area, saved: rememberedSize() });
      const backgroundColor = themeBackgroundColor({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) });
      const modal = new electron.BrowserWindow({
        title: TITLE, parent: owner, modal: false, resizable: true, show: false,
        backgroundColor,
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
          modal.setBackgroundColor?.(themeBackgroundColor({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }));
        }
      };
      electron.nativeTheme?.on?.('updated', onThemeUpdated);
      detachTheme = () => electron.nativeTheme?.removeListener?.('updated', onThemeUpdated);
      modal.removeMenu?.();
      modal.on('closed', () => finish('cancelled'));
      modal.webContents.on('before-input-event', cancelOnEscape);
      modal.webContents.on('will-navigate', (event) => event.preventDefault());
      modal.webContents.on('will-redirect', (event) => event.preventDefault());
      modal.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      modal.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (isMainFrame && url === `${TOOLBAR_URL}#cancel`) finish('cancelled');
      });
      const view = new electron.WebContentsView({ webPreferences: { ...WEB_PREFERENCES, session: authSession } });
      contents = view.webContents;
      contents.on('before-input-event', cancelOnEscape);
      modal.contentView.addChildView(view);
      contents.setZoomMode?.('isolated');
      let lastZoom = null;
      const layout = () => {
        if (!modal || modal.isDestroyed()) return;
        const [width, height] = modal.getContentSize();
        if (!(width > 0) || !(height > 0)) return;
        const viewWidth = Math.min(width, VIEWPORT_MAX_WIDTH);
        const viewHeight = Math.max(0, height - TOOLBAR_HEIGHT);
        const bounds = { x: Math.floor((width - viewWidth) / 2), y: TOOLBAR_HEIGHT, width: viewWidth, height: viewHeight };
        const targetZoom = Math.min(1, Math.max(MIN_ZOOM, viewWidth / VIEWPORT_FLOOR_WIDTH));
        const needsZoom = viewHeight > 0 && (lastZoom === null || Math.abs(targetZoom - lastZoom) > 1e-6);
        const zoomOut = targetZoom < (lastZoom ?? contents.getZoomFactor?.() ?? 1);
        // Bounds and zoom can reach different frames. Keep the intermediate
        // viewport wide enough by zooming out first and zooming in last.
        if (needsZoom && zoomOut) contents.setZoomFactor?.(targetZoom);
        view.setBounds(bounds);
        if (needsZoom && !zoomOut) contents.setZoomFactor?.(targetZoom);
        if (needsZoom) lastZoom = targetZoom;
      };
      modal.on('resize', () => {
        rememberSize();
        layout();
      });
      layout();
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
      contents.on('did-fail-load', (_event, code, _description, _failedUrl, isMainFrame) => {
        if (isMainFrame && code !== -3) { // ERR_ABORTED can be a superseded load.
          const netCode = typeof code === 'number' ? `NET_${code}` : 'PAGE_LOAD_FAILED';
          finish('failed', `企业认证页面加载失败（${netCode}）。请检查网络或代理设置后重试，如仍失败请联系管理员。`, {
            stage: 'page-load',
            code: netCode,
          });
        }
      });
      contents.on('did-navigate', (_event, url, status) => {
        // The committed page may have reset the view's zoom; lay it out again.
        lastZoom = null;
        layout();
        // IAM can use HTTP errors to render retryable login and MFA forms.
        const loaded = parseWebTarget(url);
        if (!target || !loaded || !callbackMatches(loaded, target)) return;
        if (status === 200) {
          finish('success');
        } else if (status >= 400) {
          // The Host page can contain instructions for recovering, such as
          // correcting the device clock. Keep it visible until dismissal.
          clearTimeout(timer);
          void setStatus('本机回调', '', { state: 'callback', cancelText: '关闭窗口' }).catch(() => {});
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
        lastZoom = null;
        layout();
        if (reason === undefined && target) contents.focus?.();
      });
      toolbarReady = modal.webContents.loadURL(TOOLBAR_URL).then(() => {
        if (reason === undefined) {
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
        createModal();
        if (unconfirmedCancellation) {
          // Host reuses a still-pending authorization. Confirm cancellation
          // before a new view can request fresh authorization.
          if (await authAdapter.cancelSignIn(unconfirmedCancellation) === null) {
            finish('cancelUnconfirmed');
            return;
          }
          unconfirmedCancellation = null;
          if (reason !== undefined) return;
        }
        requested = true;
        const { ok, httpStatus, bodyInvalid, result } = await authAdapter.beginSignIn({ workspaceSession, origin });
        if (reason !== undefined) return;
        if (!ok) {
          onEvent({ type: 'host-error', code: typeof result?.error?.code === 'string' ? result.error.code : null });
          const errorCode = typeof result?.error?.code === 'string' && result.error.code !== '' ? result.error.code : `HTTP_${httpStatus}`;
          const mapped = HOST_LOGIN_NOTICES.get(errorCode);
          finish('failed', mapped ?? `企业账号登录未完成（${errorCode}）。请重试，如仍失败请联系管理员。`, {
            stage: 'host-sign-in-response',
            code: errorCode,
            httpStatus,
          });
          return;
        }
        if (bodyInvalid || result === null || typeof result !== 'object') {
          finish('failed', '企业账号登录未完成（HOST_INVALID_JSON）。请重试，如仍失败请联系管理员。', {
            stage: 'host-sign-in-response',
            code: 'HOST_INVALID_JSON',
            httpStatus,
          });
          return;
        }
        if (result?.view?.loginPresentation === 'desktop' && result.view.state === 'ready' && result.authorizationUrl === null) {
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
          await setStatus(platformName, target.authorization.origin, { state: transport });
        } catch {
          finish('failed', '企业登录窗口初始化失败，请重试，如仍失败请联系管理员。', {
            stage: 'toolbar-load',
            code: 'TOOLBAR_STATUS_FAILED',
          });
          return;
        }
        if (reason !== undefined) return;
        onEvent({ type: 'target-ready', origin: target.authorization.origin });
        void contents.loadURL(target.authorization.href).catch((error) => {
          if (error?.code === 'ERR_ABORTED') return;
          const loadCode = typeof error?.code === 'string' && error.code !== '' ? error.code : 'PAGE_LOAD_REJECTED';
          finish('failed', `企业认证页面加载失败（${loadCode}）。请检查网络或代理设置后重试，如仍失败请联系管理员。`, {
            stage: 'page-load',
            code: loadCode,
          });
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
          const context = { workspaceSession, origin };
          const view = await authAdapter.cancelSignIn(context);
          unconfirmedCancellation = view === null ? context : null;
          if (reason === 'timeout' && view?.state === 'ready') notice = undefined;
          if (reason === 'timeout' && view?.state === 'error' && view.error !== 'IAM_ATTEMPT_EXPIRED') {
            notice = HOST_LOGIN_NOTICES.get(view.error) ?? REASONS.failed;
          }
        }
        if (authSession) {
          await authSession.closeAllConnections().catch(() => {});
          await Promise.allSettled([authSession.clearStorageData(), authSession.clearCache()]);
          authSession.webRequest.onBeforeRequest(null);
          authSession.removeListener('will-download', denyDownload);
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
