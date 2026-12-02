import { randomBytes } from 'node:crypto';
import { IamError } from './errors.mjs';
import { ERROR_STATUS } from './error-contract.mjs';
import { bridgeRejection } from './bridge.mjs';
import { isModelId } from './model-options.mjs';

const REQUEST_HEADER = 'x-forge-iam-request';
const REQUEST_VALUE = '1';
const API_PREFIX = '/api/forge-iam';
const MAX_BODY_BYTES = 8 * 1024;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const isModelPreferenceAttemptId = (value) => typeof value === 'string' && value.length === 73
  && value.slice(36, 37) === '.' && UUID_V4.test(value.slice(0, 36)) && UUID_V4.test(value.slice(37));
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

function isModelPreferenceBinding(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && typeof value.principal === 'string' && value.principal.length > 0 && isNonEmptyString(value.baseURL)
    && (value.generation === null || isNonEmptyString(value.generation))
    && typeof value.sessionBinding === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value.sessionBinding);
}

function clientView(view) {
  // Promote the Host timing metadata at the browser response boundary.
  if (!Number.isFinite(view?.sampledAt)) return view;
  const snapshot = { ...view, sampledAt: view.sampledAt };
  if (Number.isFinite(view.sampledMonotonicAt)) snapshot.sampledMonotonicAt = view.sampledMonotonicAt;
  return snapshot;
}

function sendJson(res, status, body) {
  const response = Number.isFinite(body?.view?.sampledAt) ? { ...body, view: clientView(body.view) } : clientView(body);
  const payload = JSON.stringify(response);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(payload);
}

/**
 * The login window is named by the client that opened it, so the callback page
 * can tell a dedicated login window from a tab the person is also working in.
 * A name is not a credential: it only decides whether this page may close
 * itself, and it is cleared before any action runs.
 */
const LOGIN_WINDOW_NAME = 'dsh-iam-login';

/**
 * An ID token rejected for its time claims is most often a device clock that is
 * off, but a token whose `iat` or `exp` is missing or malformed fails the same
 * way. The person is still in the system browser when this page arrives, so
 * these three codes carry one fixed next step: check the clock first. It is a
 * constant that names no code and no detail, and nothing about the request
 * reaches the page.
 */
const CLOCK_ERROR_CODES = new Set(['IAM_ID_TOKEN_EXPIRED', 'IAM_ID_TOKEN_ISSUED_AT', 'IAM_ID_TOKEN_NOT_BEFORE']);
const CLOCK_NEXT_STEP = '身份令牌的时间校验未通过。常见原因是本机系统时间与企业认证服务器偏差过大，请先校准系统时间与时区，再回到河洛工作台重新登录；仍失败请联系管理员。';

function sendHtml(res, status, title, body, { closeable = false, next } = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  // A single nonce-guarded script is the minimum needed to close the dedicated
  // login window; nothing else runs, and the failure page ships no script at all.
  const nonce = closeable ? randomBytes(16).toString('base64') : '';
  res.setHeader('content-security-policy', closeable
    ? `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-ancestors 'none'`
    : "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  res.setHeader('referrer-policy', 'no-referrer');
  // The callback runs in a separate browser page and cannot inherit Host CSS.
  // These are the corresponding light/dark DSH theme values, checked against
  // the target Host; they must be rechecked when the DSH theme changes.
  const success = status === 200;
  const symbol = success
    ? '<path d="m5 12 4.5 4.5L19 7"/>'
    : '<path d="M12 7v6m0 4h.01"/>';
  const badgeText = success ? '河洛 · 企业统一认证已完成' : '河洛 · 企业统一认证未完成';
  const instruction = next ?? (success ? '身份已核验，请关闭此页面，返回河洛继续工作。' : '回到河洛工作台后重新尝试登录。');
  const brandMark = `<span class="brand-badge"><svg class="brand-emblem" viewBox="0 0 320 320" aria-hidden="true"><defs><linearGradient id="heluoCbGrad" x1="15%" y1="90%" x2="85%" y2="10%"><stop offset="0%" stop-color="#003584"/><stop offset="40%" stop-color="#1D4ED8"/><stop offset="75%" stop-color="#2563EB"/><stop offset="100%" stop-color="#00D2FE"/></linearGradient></defs><g transform="translate(160,160) scale(0.04241491363092184,-0.04241491363092184) translate(-5153.5,23.5)" fill="url(#heluoCbGrad)"><path d="m3441 2750 c102 -64 184 -104 339 -165 183 -73 304 -108 500 -144 215 -41 361 -54 600 -54 312 1 562 35 1000 138 262 61 353 77 486 82 220 10 346 -26 531 -151 129 -87 153 -96 251 -96 125 0 279 40 579 151 103 38 185 17 259 -63 62 -67 85 -127 91 -233 5 -95 -14 -245 -43 -332 -25 -76 -109 -243 -153 -305 -41 -56 -41 -56 -113 -68 -349 -55 -696 -215 -1001 -463 -56 -45 -156 -127 -222 -182 -296 -247 -626 -406 -986 -474 -219 -42 -669 -70 -669 -42 0 5 37 24 82 41 121 47 265 122 335 175 78 58 187 176 232 249 157 260 147 604 -23 835 -136 183 -333 278 -656 316 -283 34 -489 79 -690 152 -157 57 -246 101 -384 193 -162 107 -292 240 -387 395 -60 99 -55 105 42 45z m864 -895 c126 -41 297 -76 500 -104 166 -24 249 -48 330 -96 148 -89 238 -228 260 -400 17 -136 -51 -313 -162 -424 -88 -87 -187 -135 -399 -196 -206 -58 -541 -176 -611 -214 -10 -6 -72 -35 -138 -66 -191 -89 -457 -252 -557 -342 -30 -26 -87 -75 -127 -108 -61 -51 -129 -125 -268 -296 -34 -41 -170 -280 -194 -341 -34 -86 -70 -207 -91 -303 -24 -113 -35 -390 -19 -490 44 -276 91 -408 229 -639 58 -95 89 -133 222 -267 85 -86 178 -175 205 -198 65 -56 41 -49 -140 39 -246 120 -477 305 -696 560 -71 82 -108 137 -191 280 -114 196 -167 325 -228 555 -168 629 -59 1290 303 1835 304 458 820 880 1392 1138 125 57 251 110 265 111 3 0 55 -15 115 -34z m-629 -2116 c-76 -161 -95 -231 -110 -409 -13 -158 -6 -256 29 -387 36 -138 78 -230 158 -350 130 -195 301 -345 517 -453 138 -69 177 -84 335 -125 140 -36 256 -49 430 -48 189 1 272 11 460 59 293 74 485 166 770 370 121 87 244 204 382 364 64 75 207 301 264 418 33 67 62 122 66 122 20 0 -32 -303 -82 -473 -27 -96 -117 -309 -169 -401 -196 -350 -497 -666 -836 -877 -330 -205 -724 -331 -1074 -346 -402 -16 -798 87 -1093 284 -196 131 -268 196 -376 339 -150 197 -195 291 -254 524 -25 96 -27 122 -27 300 0 148 4 212 17 266 19 80 76 249 111 327 22 50 142 250 176 294 30 39 184 206 226 246 50 46 138 107 142 98 1 -4 -26 -68 -62 -142z"/></g><path class="brand-eye" d="M 198 94 C 204 90 215 93 222 98 C 215 103 204 100 198 94 Z"/></svg><span class="brand-name">河洛</span></span>`;
  // Only a dedicated login window may close itself. The same page can also be
  // the tab the person is working in (the popup fallback navigates this tab),
  // so closing is opt-in by name, and a blocked close always leaves the manual
  // instruction visible instead of a button that does nothing.
  const closeMarkup = closeable
    ? `<button id="fiam-close" type="button" class="close">关闭此页</button>
      <p id="fiam-close-hint" class="hint" hidden>浏览器不允许本页自行关闭，请手动关闭此标签页。</p>`
    : '';
  const closeScript = closeable
    ? `
  <script nonce="${nonce}">
    (function () {
      var dedicated = false;
      try { dedicated = window.name === '${LOGIN_WINDOW_NAME}'; window.name = ''; } catch (error) { /* opaque name */ }
      var hint = document.getElementById('fiam-close-hint');
      var button = document.getElementById('fiam-close');
      function advise() { if (hint) hint.hidden = false; }
      function attempt() {
        // The button runs in the same page as the automatic close, so it must
        // obey the same rule: a tab this client did not open for login stays
        // open even when another page opened it by script.
        if (!dedicated) { advise(); return; }
        try { window.close(); } catch (error) { /* not closable */ }
        setTimeout(function () { if (!window.closed) advise(); }, 250);
      }
      if (button) button.addEventListener('click', attempt);
      if (dedicated) attempt();
    }());
  </script>`
    : '';
  res.end(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>河洛 · ${title}</title>
  <style>
    :root {
      color-scheme: light dark;
      --dsw-alias-bg-base: #f4f8fc;
      --dsw-alias-bg-layer-1: #ffffff;
      --dsw-alias-label-primary: #0e2a52;
      --dsw-alias-label-secondary: #48607e;
      --dsw-alias-border-l2: #d7e3f0;
      --dsw-alias-state-business-primary: #2563eb;
      --dsw-alias-state-success-primary: #059669;
      --dsw-alias-state-success-tertiary: #e6faed;
      --dsw-alias-state-error-primary: #dc2626;
      --dsw-radius-lg: 16px;
      --dsw-elevation-panel: 0 0 0 .5px #d7e3f0, 0 12px 32px -4px #0e2a5214, 0 4px 12px 0 #0e2a520a;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --dsw-alias-bg-base: #090e1a;
        --dsw-alias-bg-layer-1: #111827;
        --dsw-alias-label-primary: #f1f5f9;
        --dsw-alias-label-secondary: #94a3b8;
        --dsw-alias-border-l2: #94a3b82e;
        --dsw-alias-state-business-primary: #3b82f6;
        --dsw-alias-state-success-primary: #34d399;
        --dsw-alias-state-success-tertiary: #113025;
        --dsw-alias-state-error-primary: #f25a5a;
        --dsw-elevation-panel: 0 0 0 .5px #94a3b833, 0 12px 32px -4px #00000059, 0 4px 12px 0 #00000033;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; min-height: 100dvh;
      display: grid; place-items: center; padding: 24px;
      background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
      font: 14px/22px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Helvetica, Arial, sans-serif;
    }
    main {
      width: min(100%, 460px); padding: 32px 36px 32px;
      border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1);
      box-shadow: var(--dsw-elevation-panel);
    }
    .brand-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding-bottom: 18px; margin-bottom: 20px; border-bottom: 1px solid var(--dsw-alias-border-l2);
    }
    .brand-badge { display: inline-flex; align-items: center; gap: 8px; }
    .brand-emblem { width: 22px; height: 22px; display: block; flex: none; }
    .brand-eye { fill: var(--dsw-alias-bg-layer-1); }
    .brand-name { font-size: 14px; font-weight: 700; letter-spacing: .04em; color: var(--dsw-alias-label-primary); }
    .top {
      display: flex; align-items: center; gap: 12px;
    }
    .status {
      display: grid; place-items: center; width: 44px; height: 44px; border-radius: 50%; flex: none;
      background: var(--dsw-alias-state-success-tertiary); color: var(--dsw-alias-state-success-primary);
    }
    .status.error { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-state-error-primary); box-shadow: 0 0 0 1px var(--dsw-alias-border-l2); }
    .pill {
      display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px;
      font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary);
      border: 1px solid var(--dsw-alias-border-l2);
    }
    .status svg { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    h1 { margin: 20px 0 8px; font-size: 22px; line-height: 30px; letter-spacing: -.02em; }
    p { margin: 0; color: var(--dsw-alias-label-secondary); }
    .next {
      margin-top: 28px; padding: 14px 16px; border-radius: 10px;
      background: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent);
      border: 1px solid var(--dsw-alias-border-l2);
    }
    .next strong { display: block; margin-bottom: 4px; color: var(--dsw-alias-label-primary); font-size: 13px; }
    .next p { font-size: 13px; line-height: 20px; }
    .next .close {
      margin-top: 12px; padding: 7px 14px; border-radius: 8px; cursor: pointer;
      font: inherit; font-size: 13px; font-weight: 500;
      color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1);
      border: 1px solid var(--dsw-alias-border-l2);
    }
    .next .close:hover { border-color: var(--dsw-alias-label-secondary); }
    .next .hint { margin-top: 8px; }
    @media (max-width: 480px) { body { padding: 16px; } main { padding: 28px 24px; } }
  </style>
</head>
<body>
  <main>
    <div class="brand-bar">${brandMark}<span class="pill">${badgeText}</span></div>
    <div class="top">
      <div class="status${success ? '' : ' error'}" aria-hidden="true"><svg viewBox="0 0 24 24">${symbol}</svg></div>
      <h1>${title}</h1>
    </div>
    <p>${body}</p>
    <div class="next"><strong>返回河洛工作台</strong><p>${instruction}</p>${closeMarkup}</div>
  </main>${closeScript}
</body>
</html>`);
}

function errorBody(error) {
  // Model-access codes describe what the person can do next, and the panel
  // repeats their text verbatim. Flattening them into IAM_INTERNAL made a
  // gateway rejection, a cancelled sync and a real outage indistinguishable
  // in the response the browser already has to act on.
  // 契约表是唯一真源：登记在 `ERROR_STATUS` 里的码原样透出，未登记的才归到
  // `IAM_INTERNAL`。按前缀白名单判断会把 `KEYCHAIN_UNAVAILABLE`、`PENDING_WRITE`
  // 这类已登记码压成"内部错误"，客户端既看不到真实原因也没法据此提示。
  const code = typeof error?.code === 'string' && Object.hasOwn(ERROR_STATUS, error.code)
    ? error.code : 'IAM_INTERNAL';
  return {
    error: {
      code,
      message: error instanceof IamError ? error.message : 'IAM operation failed',
      ...(error?.details?.missing ? { missing: error.details.missing } : {}),
    },
  };
}

/**
 * Read a small JSON body. The credential endpoint is the only consumer, and a
 * pasted key stays in memory: the buffer is bounded before parsing and never
 * logged.
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Reject without destroying the socket: the response still has to be
        // written, and resuming drains whatever the client is sending.
        fail(new IamError('IAM_REQUEST_TOO_LARGE', 'request body is too large'));
        req.resume?.();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new IamError('IAM_REQUEST_INVALID', 'request body must be JSON'));
      }
    });
    req.on('error', (error) => fail(error));
    // A client that disconnects before 'end' would otherwise leave the handler
    // awaiting this promise forever.
    req.on('close', () => fail(new IamError('IAM_REQUEST_INVALID', 'request was aborted')));
  });
}

function methodNotAllowed(res, allow) {
  res.setHeader('allow', allow);
  return sendJson(res, 405, { error: { code: 'IAM_METHOD_NOT_ALLOWED' } });
}

function expectedOriginOf(getOrigin) {
  if (typeof getOrigin !== 'function') return null;
  try {
    return new URL(getOrigin());
  } catch {
    // A configured resolver failing is not permission to accept any Host.
    return false;
  }
}

function hostMatches(req, expected) {
  if (expected === false) return false;
  if (expected === null) return true;
  const headers = req?.headers ?? {};
  const host = String(headers.host ?? '').toLowerCase();
  if (host !== expected.host.toLowerCase()) return false;
  const origin = headers.origin;
  if (origin && String(origin).toLowerCase() !== expected.origin.toLowerCase()) return false;
  return true;
}

function hasMutationHeader(req) {
  const headers = req?.headers ?? {};
  if (headers[REQUEST_HEADER] !== REQUEST_VALUE) return false;
  const contentType = String(headers['content-type'] ?? '').toLowerCase();
  if (!contentType.startsWith('application/json')) return false;
  const fetchSite = headers['sec-fetch-site'];
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  return true;
}

/**
 * Apply DSH Connection's browser/API authentication to the management API.
 * The custom header above proves same-origin intent, not identity, so an
 * unauthenticated caller must not reach the service. A composition without
 * `ctx.connection` fails closed instead of exposing the API.
 *
 * @param {object} req
 * @param {(() => object | undefined) | undefined} getConnection
 * @returns {401 | 403 | 503 | undefined}
 */
function connectionRejection(req, getConnection) {
  let connection;
  try {
    connection = typeof getConnection === 'function' ? getConnection() : undefined;
  } catch {
    connection = undefined;
  }
  try {
    if (!connection || typeof connection.requestRejection !== 'function') return 503;
    const result = connection.requestRejection({ headers: req?.headers ?? {} });
    if (result === undefined || result === 401 || result === 403) return result;
    // The Connection seam is synchronous. Only explicit undefined admits;
    // malformed values and async implementations are not an auth decision.
    if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {});
    return 503;
  } catch {
    return 503;
  }
}

/**
 * Same-origin API plus the OIDC loopback callback. Every API request must pass
 * DSH Connection's Host/Origin policy and browser/API authentication; the
 * custom header below only adds CSRF intent (a cross-site form cannot set it
 * without a preflight) and never substitutes for identity. The callback keeps
 * its own Host check and relies on state/PKCE instead: it opens in the system
 * browser, which holds no DSH browser cookie.
 *
 * @param {{ getView: Function, startSignIn: Function, signOut: Function, handleCallback: Function }} service
 * @param {{ callbackPath?: string, getOrigin?: () => string | undefined, getConnection?: () => object | undefined }} [options]
 */
export function createIamRoutes(service, { callbackPath = '/iam/callback', getOrigin, getConnection, getBridgeSecret } = {}) {
  return async function handle(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const expected = expectedOriginOf(getOrigin);

      if (url.pathname === callbackPath) {
        if (req.method !== 'GET') {
          res.setHeader('allow', 'GET');
          sendHtml(res, 405, '登录回调失败', '回调只接受 GET。');
          return;
        }
        if (!hostMatches(req, expected)) {
          sendHtml(res, 403, '登录回调失败', '回调来源不受信任。');
          return;
        }
        // Only the terminal attempt uses this signal to drain its own listener.
        const responseDone = Promise.withResolvers();
        if (typeof res.once === 'function' && !res.destroyed && !res.writableFinished) {
          res.once('finish', responseDone.resolve);
          res.once('close', responseDone.resolve);
        } else if (res.destroyed || res.writableFinished) {
          responseDone.resolve();
        }
        try {
          // Resolve origin-form requests against the trusted live origin, not
          // the synthetic localhost base used only for routing above.
          const callbackUrl = new URL(req.url ?? '/', expected?.origin || 'http://localhost');
          if (expected && callbackUrl.origin !== expected.origin) {
            sendHtml(res, 403, '登录回调失败', '回调来源不受信任。');
            return;
          }
          await service.handleCallback(callbackUrl.href, responseDone.promise);
          sendHtml(res, 200, '登录完成', '企业账号已完成登录；登录成功不代表模型访问已开通，回到应用后按界面提示继续。', { closeable: true });
        } catch (error) {
          const status = ERROR_STATUS[error?.code] ?? 500;
          // Codes and OAuth error names are not secrets and are what make a
          // failed exchange diagnosable. The page names neither, by contract;
          // the operator gets the pair on the server log instead. The one
          // thing it may add is the fixed clock next step for its own codes.
          const oauthError = typeof error?.details?.oauthError === 'string' ? error.details.oauthError : '';
          console.error('[heluo-iam] callback failed:', error?.code ?? 'unknown', oauthError);
          sendHtml(res, status, '登录失败', '企业账号登录未完成。', {
            next: CLOCK_ERROR_CODES.has(error?.code) ? CLOCK_NEXT_STEP : undefined,
          });
        } finally {
          if (typeof res.once !== 'function') responseDone.resolve();
        }
        return;
      }

      if (url.pathname === '/api/forge-iam/bridge/token') {
        // Exempt from the Connection guard on purpose: a local CLI cannot hold
        // a browser credential. Loopback plus the store-backed capability are
        // the whole admission rule, and the route only ever reads.
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        let secret;
        try {
          secret = await getBridgeSecret?.();
        } catch {
          secret = undefined;
        }
        const rejected = bridgeRejection(
          { socketAddress: req.socket?.remoteAddress, authorization: req.headers?.authorization },
          secret,
        );
        if (rejected) {
          const code = rejected === 401
            ? 'IAM_BRIDGE_UNAUTHORIZED'
            : rejected === 403 ? 'IAM_BRIDGE_FORBIDDEN' : 'IAM_CREDENTIALS_UNAVAILABLE';
          return sendJson(res, rejected, { error: { code } });
        }
        try {
          const token = typeof service.getAccessToken === 'function'
            ? await service.getAccessToken()
            : await service.resolveToken();
          const session = await service.getSession();
          return sendJson(res, 200, { token, expiresAt: session?.accessExpiresAt ?? null });
        } catch (error) {
          const status = ERROR_STATUS[error?.code] ?? 500;
          return sendJson(res, status, errorBody(error));
        }
      }

      if (url.pathname === API_PREFIX || url.pathname.startsWith(`${API_PREFIX}/`)) {
        const rejected = connectionRejection(req, getConnection);
        if (rejected) {
          return sendJson(res, rejected, {
            error: {
              code: rejected === 503 ? 'IAM_CONNECTION_UNAVAILABLE' : 'IAM_UNAUTHENTICATED',
            },
          });
        }
      }

      if (url.pathname === '/api/forge-iam/session') {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        try {
          // Identity only: no store sync and no refresh on this path.
          return sendJson(res, 200, await service.getSession());
        } catch (error) {
          const status = ERROR_STATUS[error?.code] ?? 500;
          return sendJson(res, status, errorBody(error));
        }
      }

      if (url.pathname === '/api/forge-iam/token') {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
        try {
          const token = typeof service.getAccessToken === 'function'
            ? await service.getAccessToken()
            : await service.resolveToken();
          const session = await service.getSession();
          return sendJson(res, 200, { token, expiresAt: session?.accessExpiresAt ?? null });
        } catch (error) {
          const status = ERROR_STATUS[error?.code] ?? 500;
          return sendJson(res, status, errorBody(error));
        }
      }

      if (url.pathname === '/api/forge-iam/events') {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        if (typeof service.watch !== 'function') {
          return sendJson(res, 501, { error: { code: 'IAM_NOT_IMPLEMENTED' } });
        }
        // Read-only state stream: the same non-sensitive view the polling route
        // returns, pushed when it changes. No token ever enters a frame.
        res.statusCode = 200;
        res.setHeader('content-type', 'text/event-stream; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        res.setHeader('x-content-type-options', 'nosniff');
        const controller = new AbortController();
        const abort = () => controller.abort();
        req.on?.('close', abort);
        try {
          for await (const view of service.watch(controller.signal)) {
            if (controller.signal.aborted) break;
            res.write(`data: ${JSON.stringify(clientView(view))}\n\n`);
          }
        } catch {
          // A dropped connection ends the stream; the client reconnects.
        } finally {
          req.off?.('close', abort);
          controller.abort();
          if (typeof res.end === 'function') res.end();
        }
        return;
      }

      if (url.pathname === '/api/forge-iam/view') {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
        if (typeof service.syncFromStore === 'function') {
          await service.syncFromStore().catch(() => {});
        }
        if (typeof service.loadGatewayCredential === 'function') {
          await service.loadGatewayCredential().catch(() => {});
        }
        return sendJson(res, 200, service.getView());
      }

      if (url.pathname === '/api/forge-iam/models') {
        if (req.method === 'GET') {
          try { return sendJson(res, 200, { ...(await service.refreshGatewayModels()), view: service.getView() }); }
          catch (error) { return sendJson(res, ERROR_STATUS[error?.code] ?? 500, errorBody(error)); }
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
          try {
            const body = await readJsonBody(req);
            if (body === null || typeof body !== 'object' || Array.isArray(body)) {
              return sendJson(res, 400, { error: { code: 'IAM_REQUEST_INVALID' } });
            }
            const { options, defaultModelId: requestedDefault, attemptId } = body;
            if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) {
              return sendJson(res, 400, { error: { code: 'IAM_REQUEST_INVALID' } });
            }
            const defaultModelId = typeof requestedDefault === 'string' ? requestedDefault.trim() : undefined;
            if (requestedDefault !== undefined && !defaultModelId) {
              return sendJson(res, 400, { error: { code: 'IAM_REQUEST_INVALID' } });
            }
            if (attemptId !== undefined && (!isModelPreferenceAttemptId(attemptId) || !defaultModelId || options !== undefined)) {
              return sendJson(res, 400, { error: { code: 'IAM_REQUEST_INVALID' } });
            }
            const nextOptions = options ?? (defaultModelId === undefined ? {} : undefined);
            const extra = defaultModelId !== undefined
              ? { defaultModelId, ...(attemptId === undefined ? {} : { attemptId }) } : undefined;
            const result = await service.updateModelOptions(nextOptions, extra);
            return sendJson(res, 200, { ...result, view: service.getView() });
          } catch (error) {
            return sendJson(res, ERROR_STATUS[error?.code] ?? 500, errorBody(error));
          }
        }
        return methodNotAllowed(res, 'GET, PUT, POST');
      }

      if (url.pathname === '/api/forge-iam/models/manual') {
        if (req.method === 'POST') {
          if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
          try {
            const body = await readJsonBody(req);
            const result = await service.updateManualModel({ action: body?.action, id: body?.id });
            return sendJson(res, 200, { ...result, view: service.getView() });
          } catch (error) {
            return sendJson(res, ERROR_STATUS[error?.code] ?? 500, errorBody(error));
          }
        }
        return methodNotAllowed(res, 'POST');
      }

      if (url.pathname === '/api/forge-iam/models/preference' || url.pathname === '/api/forge-iam/models/preference/check') {
        const checking = url.pathname.endsWith('/check');
        try {
          if (!checking && req.method === 'GET') return sendJson(res, 200, await service.readModelPreference());
          if (req.method !== 'POST') return methodNotAllowed(res, checking ? 'POST' : 'GET, POST');
          if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
          const body = await readJsonBody(req);
          if (checking && isModelPreferenceAttemptId(body?.attemptId)) {
            return sendJson(res, 200, await service.checkModelPreference(body.attemptId));
          }
          const defaultModelId = typeof body?.defaultModelId === 'string' ? body.defaultModelId.trim() : undefined;
          const expectedBinding = body?.expectedBinding;
          if (!checking && isModelId(defaultModelId) && (expectedBinding === undefined || isModelPreferenceBinding(expectedBinding))) {
            return sendJson(res, 200, service.issueModelPreference(defaultModelId, expectedBinding));
          }
          return sendJson(res, 400, { error: { code: 'IAM_REQUEST_INVALID' } });
        } catch (error) {
          return sendJson(res, ERROR_STATUS[error?.code] ?? 500, errorBody(error));
        }
      }

      if (url.pathname === '/api/forge-iam/ext-credentials') {
        if (req.method === 'GET') {
          try {
            const credentials = await service.listExtCredentials();
            return sendJson(res, 200, { credentials });
          } catch (error) {
            return sendJson(res, ERROR_STATUS[error?.code] ?? 500, errorBody(error));
          }
        }
        return methodNotAllowed(res, 'GET');
      }

      if (url.pathname.startsWith('/api/forge-iam/ext-credentials/')) {
        const extensionId = decodeURIComponent(url.pathname.slice('/api/forge-iam/ext-credentials/'.length));
        if (!extensionId || extensionId.includes('/')) {
          return sendJson(res, 400, { error: { code: 'IAM_EXT_CREDENTIAL_INVALID' } });
        }
        if (req.method === 'PUT') {
          if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
          try {
            const body = await readJsonBody(req);
            const token = typeof body?.token === 'string' ? body.token : '';
            const credential = await service.saveExtCredential({ extensionId, token });
            const credentials = await service.listExtCredentials();
            return sendJson(res, 200, { credential, credentials });
          } catch (error) {
            return sendJson(res, ERROR_STATUS[error?.code] ?? 500, errorBody(error));
          }
        }
        if (req.method === 'DELETE') {
          if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
          try {
            const credential = await service.clearExtCredential({ extensionId });
            const credentials = await service.listExtCredentials();
            return sendJson(res, 200, { credential, credentials });
          } catch (error) {
            return sendJson(res, ERROR_STATUS[error?.code] ?? 500, errorBody(error));
          }
        }
        return methodNotAllowed(res, 'PUT, DELETE');
      }

      if (url.pathname === '/api/forge-iam/credential') {
        if (req.method === 'GET') {
          try {
            if (typeof service.loadGatewayCredential === 'function') await service.loadGatewayCredential();
            return sendJson(res, 200, { credential: service.getView().gatewayCredential });
          } catch (error) {
            const status = ERROR_STATUS[error?.code] ?? 500;
            return sendJson(res, status, errorBody(error));
          }
        }
        if (req.method === 'PUT') {
          if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
          try {
            const body = await readJsonBody(req);
            const key = typeof body?.key === 'string' ? body.key.trim() : '';
            if (!key) return sendJson(res, 400, { error: { code: 'IAM_REQUEST_INVALID' } });
            const view = await service.saveGatewayCredential({
              key, deviceLabel: body.deviceLabel,
              ...(body.baseURL !== undefined ? { baseURL: body.baseURL } : {}),
              ...(body.expectedPrincipal !== undefined ? { expectedPrincipal: body.expectedPrincipal } : {}),
            });
            return sendJson(res, 200, { view });
          } catch (error) {
            const status = ERROR_STATUS[error?.code] ?? 500;
            // Never echo the submitted value, whatever the failure.
            return sendJson(res, status, errorBody(error));
          }
        }
        if (req.method === 'DELETE') {
          if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
          try {
            return sendJson(res, 200, { view: await service.clearGatewayCredential() });
          } catch (error) {
            const status = ERROR_STATUS[error?.code] ?? 500;
            return sendJson(res, status, errorBody(error));
          }
        }
        return methodNotAllowed(res, 'GET, PUT, DELETE');
      }

      if (url.pathname === '/api/forge-iam/sign-in') {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
        try {
          return sendJson(res, 200, await service.startSignIn());
        } catch (error) {
          const status = ERROR_STATUS[error?.code] ?? 500;
          return sendJson(res, status, errorBody(error));
        }
      }

      if (url.pathname === '/api/forge-iam/cancel') {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
        try {
          return sendJson(res, 200, { view: await service.cancelSignIn() });
        } catch (error) {
          const status = ERROR_STATUS[error?.code] ?? 500;
          return sendJson(res, status, errorBody(error));
        }
      }

      if (url.pathname === '/api/forge-iam/sign-out') {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
        if (!hasMutationHeader(req)) return sendJson(res, 403, { error: { code: 'IAM_REQUEST_HEADER_REQUIRED' } });
        try {
          const result = await service.signOut();
          // A local clear that happened is a completed sign-out; an unconfirmed
          // revocation stays a 200 with a view error the client must show.
          if (result?.view?.error === 'IAM_CREDENTIALS_CLEAR_FAILED') {
            return sendJson(res, 503, { ...result, logoutUrl: null, error: { code: 'IAM_CREDENTIALS_CLEAR_FAILED' } });
          }
          return sendJson(res, 200, result);
        } catch (error) {
          const status = ERROR_STATUS[error?.code] ?? 500;
          return sendJson(res, status, errorBody(error));
        }
      }

      return sendJson(res, 404, { error: { code: 'IAM_NOT_FOUND' } });
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, errorBody(error));
    }
  };
}
