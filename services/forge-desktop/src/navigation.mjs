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

/** Only clipboard writes from a trusted main-frame document are eligible. */
export function permissionAllowed(permission, details, isTrustedPage) {
  return permission === 'clipboard-sanitized-write'
    && details?.isMainFrame === true
    && typeof details.requestingUrl === 'string'
    && isTrustedPage?.(details.requestingUrl) === true;
}
