import { createHash, randomUUID } from 'node:crypto';

import { isLegacyIamAuthorization, isLoopbackLiteral, parseWebTarget, permissionAllowed } from './navigation.mjs';

const TITLE = '企业账号登录';
const TOOLBAR_HEIGHT = 52;
const HOST_TIMEOUT_MS = 30_000;
const CANCEL_TIMEOUT_MS = 5_000;
const API_PREFIX = '/api/forge-iam';
const REASONS = {
  timeout: '企业账号登录已超时，请重试。',
  blocked: '认证页面请求了当前应用未允许的地址或窗口。请重试，如仍失败请联系管理员。',
  failed: '企业账号登录未完成。请重试，如仍失败请联系管理员。',
  cancelUnconfirmed: '暂时无法确认上次登录已取消。请重试，如仍失败请重新打开小原办公。',
};
const CLOCK_NOTICE = '身份令牌的时间校验未通过。请先校准系统时间与时区，再重新登录。';
const HOST_LOGIN_NOTICES = new Map([
  ['IAM_CALLBACK_UNAVAILABLE', '登录回调暂不可用，请重试。'],
  ['IAM_CALLBACK_PORT_UNAVAILABLE', '登录回调端口被占用，暂时无法登录，请联系管理员。'],
  ['IAM_CALLBACK_BIND_FAILED', '登录回调地址无法启用，请联系管理员检查登录配置。'],
  ['IAM_CONFIG_INVALID', '企业登录设置有误，请联系管理员。'],
  ['IAM_UNCONFIGURED', '企业登录尚未配置，请联系管理员。'],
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
const CANCEL_SCRIPT = "document.getElementById('cancel').onclick = () => history.pushState(null, '', '#cancel');";
const CANCEL_SCRIPT_HASH = createHash('sha256').update(CANCEL_SCRIPT).digest('base64');
const TOOLBAR_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${CANCEL_SCRIPT_HASH}'">
<title>${TITLE}</title>
<style>
:root { color-scheme: light dark; font: 14px system-ui, sans-serif }
body { box-sizing: border-box; margin: 0; padding: 0 16px; display: flex; align-items: center;
  justify-content: space-between; height: ${TOOLBAR_HEIGHT}px; border-bottom: 1px solid GrayText }
button { font: inherit; color: ButtonText; background: ButtonFace; padding: 6px 10px; border: 1px solid GrayText; border-radius: 6px }
</style>
<body><span>${TITLE}</span><button id="cancel" type="button">取消登录</button>
<script>${CANCEL_SCRIPT}</script></body>
</html>`);

function oneParameter(url, name) {
  const values = url.searchParams.getAll(name);
  return values.length === 1 && values[0] !== '' ? values[0] : null;
}

function loginTarget(result, { origin, allowMockIam }) {
  const authorization = parseWebTarget(result?.authorizationUrl);
  if (result?.view?.loginPresentation !== 'desktop' || !authorization
      || authorization.origin === origin || authorization.href.includes('#')
      || !(authorization.protocol === 'https:' || (allowMockIam && isLoopbackLiteral(authorization)))
      || !isLegacyIamAuthorization(authorization)) return null;

  const callback = parseWebTarget(oneParameter(authorization, 'redirect_uri'));
  const state = oneParameter(authorization, 'state');
  if (!callback || !isLoopbackLiteral(callback) || callback.origin === authorization.origin
      || !callback.port || callback.pathname === '/' || /[?#]/u.test(callback.href) || !state) return null;
  return { authorization, callback, state };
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

/**
 * The enterprise sign-in of the shell. `onEvent` is told what came of an
 * attempt and nothing of where it went: `{ type: 'open' }` when the window is
 * made, `{ type: 'host-error', code }` when the Host refused the sign-in with
 * its own code, and `{ type: 'finish', reason }` once, with the reason the
 * user is told. The authorization address never reaches it.
 */
export function createDesktopIamLogin(electron, { allowMockIam = false, onEvent = () => {} } = {}) {
  let active = null;
  let unconfirmedCancellation = null;

  function focus() {
    const modal = active?.modal;
    if (!modal || modal.isDestroyed()) return false;
    modal.focus();
    return true;
  }

  function open({ owner, workspace, origin }) {
    if (active !== null) {
      focus();
      return;
    }

    const finished = Promise.withResolvers();
    const attempt = { modal: null, done: null, finish };
    let authSession;
    let contents;
    let timer;
    let target;
    let reason;
    let notice;
    let requested = false;
    const workspaceSession = workspace.session;

    function finish(outcome, message = REASONS[outcome]) {
      if (reason !== undefined) return;
      reason = outcome;
      onEvent({ type: 'finish', reason: outcome });
      notice = message;
      clearTimeout(timer);
      finished.resolve();
      if (contents && !contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
      if (attempt.modal && !attempt.modal.isDestroyed()) attempt.modal.destroy();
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
      finish('blocked');
    }

    function denyDownload(event) {
      event.preventDefault();
      finish('blocked');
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
          if (!allowed) finish('blocked');
          return;
        }
        const webUrl = parseWebTarget(url);
        // The IdP may serve its own media or CDN assets. Keep its renderer from
        // using a subresource or background request to reach local services.
        const local = webUrl && (isLoopbackLiteral(webUrl) || webUrl.hostname === 'localhost');
        reply({ cancel: Boolean(local && webUrl.origin !== target?.authorization.origin) });
      });

      const [width, height] = owner.getContentSize();
      const modal = new electron.BrowserWindow({
        title: TITLE, parent: owner, modal: true, show: false,
        width: Math.min(760, width), height: Math.min(700, height),
        autoHideMenuBar: true, webPreferences: WEB_PREFERENCES,
      });
      attempt.modal = modal;
      modal.removeMenu?.();
      modal.on('closed', () => finish('cancelled'));
      modal.webContents.on('will-navigate', (event) => event.preventDefault());
      modal.webContents.on('will-redirect', (event) => event.preventDefault());
      modal.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      modal.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (isMainFrame && url === `${TOOLBAR_URL}#cancel`) finish('cancelled');
      });
      const view = new electron.WebContentsView({ webPreferences: { ...WEB_PREFERENCES, session: authSession } });
      contents = view.webContents;
      modal.contentView.addChildView(view);
      const layout = () => {
        const [width, height] = modal.getContentSize();
        view.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width, height: Math.max(0, height - TOOLBAR_HEIGHT) });
      };
      modal.on('resize', layout);
      layout();
      contents.on('will-frame-navigate', guardNavigation);
      contents.on('will-redirect', guardNavigation);
      contents.on('render-process-gone', () => finish('failed'));
      contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
        if (isMainFrame && code !== -3) finish('failed'); // ERR_ABORTED can be a superseded load.
      });
      contents.on('did-navigate', (_event, url, status) => {
        // IAM can use HTTP errors to render retryable login and MFA forms.
        const loaded = parseWebTarget(url);
        if (!target || !loaded || !callbackMatches(loaded, target)) return;
        if (status === 200) {
          finish('success');
        } else if (status >= 400) {
          // The Host page can contain instructions for recovering, such as
          // correcting the device clock. Keep it visible until dismissal.
          clearTimeout(timer);
        } else {
          finish('failed');
        }
      });
      contents.setWindowOpenHandler(() => {
        finish('blocked');
        return { action: 'deny' };
      });
      void modal.webContents.loadURL(TOOLBAR_URL).then(() => {
        if (reason === undefined) modal.show();
      }, () => finish('failed'));
    }

    async function run() {
      try {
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
        const result = await response.json();
        if (reason !== undefined) return;
        if (!response.ok) {
          onEvent({ type: 'host-error', code: typeof result?.error?.code === 'string' ? result.error.code : null });
          finish('failed', HOST_LOGIN_NOTICES.get(result?.error?.code));
          return;
        }
        if (result?.view?.loginPresentation === 'desktop' && result.view.state === 'ready' && result.authorizationUrl === null) {
          finish('success');
          return;
        }
        target = loginTarget(result, { origin, allowMockIam });
        if (!target || !Number.isFinite(result.attemptExpiresAt)) {
          finish('failed');
          return;
        }
        const remainingMs = result.attemptExpiresAt - Date.now();
        if (remainingMs <= 0) {
          finish('timeout');
          return;
        }
        timer = setTimeout(() => finish('timeout'), remainingMs);
        timer.unref?.();
        void contents.loadURL(target.authorization.href).catch((error) => {
          if (error?.code !== 'ERR_ABORTED') finish('failed');
        });
        await finished.promise;
      } catch {
        finish('failed');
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

  return { open, cancel, focus };
}
