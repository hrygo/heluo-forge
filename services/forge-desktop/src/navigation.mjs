export const DESKTOP_IAM_SIGN_IN_PATH = '/__heluo_desktop_iam__/sign-in';
export const COREMAIL_CONNECT_PATH = '/coremail/connect';

export function parseWebTarget(target) {
  if (typeof target !== 'string') return null;
  try {
    const url = new URL(target);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.username === '' && url.password === '' ? url : null;
  } catch {
    return null;
  }
}

const SOCKET_SCHEMES = new Map([['ws:', 'http:'], ['wss:', 'https:']]);

/**
 * The origin a subresource request belongs to. A WebSocket carries the
 * http(s) scheme it upgrades from, so `ws://127.0.0.1:30810` and
 * `http://127.0.0.1:30810` are one origin; any other scheme has none.
 */
export function parseRequestTarget(target) {
  if (typeof target !== 'string') return null;
  let url;
  try {
    url = new URL(target);
  } catch {
    return null;
  }
  // Credentials never change the destination, and refusing to parse them
  // would let a credentialed link slip past the local-service rule.
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    return { hostname: url.hostname, origin: url.origin };
  }
  const scheme = SOCKET_SCHEMES.get(url.protocol);
  return scheme === undefined ? null : { hostname: url.hostname, origin: `${scheme}//${url.host}` };
}

export function isLoopbackLiteral(url) {
  return url.hostname === '127.0.0.1' || url.hostname === '[::1]';
}

export function isDesktopIamTarget(target) {
  return parseWebTarget(target)?.pathname === DESKTOP_IAM_SIGN_IN_PATH;
}

export function isCoremailConnectTarget(target) {
  const url = parseWebTarget(target);
  if (url === null || url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return false;
  // The managed connect page is one exact address: loopback with an explicit
  // port, that path, no query and the one-time hash the host issued.
  if (url.port === '' || url.search !== '') return false;
  if (url.pathname !== COREMAIL_CONNECT_PATH) return false;
  return /^#[a-f0-9]{64}$/u.test(url.hash);
}

export function isLegacyIamAuthorization(url) {
  const query = url.searchParams;
  const redirect = parseWebTarget(query.get('redirect_uri'));
  return redirect !== null && (isLoopbackLiteral(redirect) || redirect.hostname === 'localhost')
    && query.get('response_type') === 'code' && query.has('state') && query.has('nonce')
    && query.has('code_challenge') && query.get('code_challenge_method') === 'S256';
}

/**
 * What the shell does with an address the page wants to open:
 *
 *   - `load`: the local web profile itself, same origin as the launch address;
 *   - `coremail-connect`: the managed local Coremail setup page, opened inside
 *     the desktop shell's isolated modal instead of the external browser;
 *   - `external`: ordinary http(s) links, handed to the system browser;
 *   - `block`: everything else. `file:`, `data:`, `javascript:`, custom
 *     schemes and addresses with embedded credentials never reach a loader.
 */
export function classifyTarget(target, { origin } = {}) {
  const url = parseWebTarget(String(target));
  if (url === null || url.pathname === DESKTOP_IAM_SIGN_IN_PATH || isLegacyIamAuthorization(url)) return 'block';
  if (isCoremailConnectTarget(String(target))) return 'coremail-connect';
  return url.origin === origin ? 'load' : 'external';
}

/**
 * What a trusted open window may load as a main-frame GET. Such a window shows a
 * plugin's authorization page in the sign-in session, so it goes nowhere beyond
 * what the flow needs:
 *
 *   - `origin`: an address whose origin is one of `origins`, the plugin's partner
 *     site or the identity platform the shell itself signed in to; its path and
 *     fragment are the site's own;
 *   - `callback`: the plugin's own callback as the employee package registered it,
 *     by origin and path; its query is the protocol's and is not looked at, and a
 *     fragment is not the protocol;
 *   - `null`: everything else.
 *
 * An origin is matched whole: `https://corp.example` does not cover a subdomain,
 * and a callback is one address, not every port on the loopback.
 */
export function isTrustedNavigation(target, policy) {
  const { origins = [], callbacks = [] } = policy ?? {};
  const url = parseWebTarget(target);
  if (url === null) return null;
  if (url.hash === '' && callbacks.some((registered) => {
    const callback = parseWebTarget(registered);
    return callback !== null && callback.origin === url.origin && callback.pathname === url.pathname;
  })) return 'callback';
  return origins.includes(url.origin) ? 'origin' : null;
}

const COREMAIL_DOWNLOAD_PATTERNS = [
  /^\/(?:api\/dsh-mail\/app\/)?api\/attachments\/[^/]+\/download$/u,
  /^\/(?:api\/dsh-mail\/app\/)?api\/emails\/[^/]+\/attachments\/archive$/u,
  /^\/(?:api\/dsh-mail\/app\/)?api\/files\/content$/u,
];

/**
 * Only the 3 streaming Coremail download endpoints (direct or via the DSH
 * `/api/dsh-mail/app/` proxy prefix) on the trusted origin are permitted.
 */
export function isAllowedCoremailDownload(target, { trustedOrigin } = {}) {
  const url = parseWebTarget(target);
  if (url === null) return false;
  if (typeof trustedOrigin !== 'string' || trustedOrigin === '' || url.origin !== trustedOrigin) {
    return false;
  }
  return COREMAIL_DOWNLOAD_PATTERNS.some((pattern) => pattern.test(url.pathname));
}

const SANDBOX_EMAIL_SCHEMES = new Set(['about:blank', 'about:srcdoc']);

/**
 * Subframe navigation guard: allows same-origin workspace frames and
 * sandboxed email body documents (`about:blank`, `about:srcdoc`, `data:`, `blob:`)
 * while blocking cross-origin or privileged frame hijacks.
 */
export function isAllowedSubframeNavigation(target, { origin } = {}) {
  if (typeof target !== 'string' || target === '') return false;
  if (SANDBOX_EMAIL_SCHEMES.has(target) || target.startsWith('data:') || target.startsWith('blob:')) {
    return true;
  }
  const url = parseWebTarget(target);
  if (url === null) return false;
  return typeof origin === 'string' && origin !== '' && url.origin === origin;
}

function isDshMailPath(pathname) {
  return pathname === '/api/dsh-mail' || pathname.startsWith('/api/dsh-mail/');
}

function isDshWorkspaceFrame(requestingUrl, trustedOrigin) {
  if (typeof requestingUrl !== 'string' || typeof trustedOrigin !== 'string' || trustedOrigin === '') return false;
  const url = parseWebTarget(requestingUrl);
  if (url === null || url.origin !== trustedOrigin) return false;
  return url.pathname === '/api/dsh-mail/app' || url.pathname.startsWith('/api/dsh-mail/app/');
}

/**
 * Prevents `window.open` triggered from an embedded Coremail subframe (or
 * targeting `/api/dsh-mail/*`) from hijacking the main workbench via
 * `workspace.loadURL(url)`.
 */
export function isBlockedMailWindowOpen({ url, referrerUrl = '', trustedOrigin } = {}) {
  if (typeof referrerUrl === 'string' && referrerUrl !== '') {
    if (SANDBOX_EMAIL_SCHEMES.has(referrerUrl) || referrerUrl.startsWith('data:') || referrerUrl.startsWith('blob:')) {
      return true;
    }
    const parsedRef = parseWebTarget(referrerUrl);
    if (parsedRef !== null && isDshMailPath(parsedRef.pathname)) {
      return true;
    }
  }
  const parsedUrl = parseWebTarget(url);
  if (parsedUrl !== null && typeof trustedOrigin === 'string' && trustedOrigin !== ''
      && parsedUrl.origin === trustedOrigin && isDshMailPath(parsedUrl.pathname)) {
    return true;
  }
  return false;
}

/**
 * Only clipboard writes from a trusted main-frame document (or a verified
 * same-origin `/api/dsh-mail/app/` fusion workspace frame) are eligible.
 * Sandboxed email body frames (`about:blank`, `about:srcdoc`, `data:`, `blob:`)
 * are unconditionally denied.
 */
export function permissionAllowed(permission, details, isTrustedPage, { trustedOrigin } = {}) {
  if (permission !== 'clipboard-sanitized-write') return false;
  if (typeof details?.requestingUrl !== 'string') return false;
  if (details.isMainFrame === true) {
    return isTrustedPage?.(details.requestingUrl) === true;
  }
  if (typeof trustedOrigin === 'string' && trustedOrigin !== '') {
    return isDshWorkspaceFrame(details.requestingUrl, trustedOrigin);
  }
  return false;
}
