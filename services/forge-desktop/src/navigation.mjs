export const DESKTOP_IAM_SIGN_IN_PATH = '/__heluo_desktop_iam__/sign-in';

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

export function isLoopbackLiteral(url) {
  return url.hostname === '127.0.0.1' || url.hostname === '[::1]';
}

export function isDesktopIamTarget(target) {
  return parseWebTarget(target)?.pathname === DESKTOP_IAM_SIGN_IN_PATH;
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
 *   - `external`: ordinary http(s) links, handed to the system browser;
 *   - `block`: everything else. `file:`, `data:`, `javascript:`, custom
 *     schemes and addresses with embedded credentials never reach a loader.
 */
export function classifyTarget(target, { origin } = {}) {
  const url = parseWebTarget(String(target));
  if (url === null || url.pathname === DESKTOP_IAM_SIGN_IN_PATH || isLegacyIamAuthorization(url)) return 'block';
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
  if (origins.includes(url.origin)) return 'origin';
  if (url.hash !== '') return null;
  return callbacks.some((registered) => {
    const callback = parseWebTarget(registered);
    return callback !== null && callback.origin === url.origin && callback.pathname === url.pathname;
  }) ? 'callback' : null;
}

/** Only clipboard writes from a trusted main-frame document are eligible. */
export function permissionAllowed(permission, details, isTrustedPage) {
  return permission === 'clipboard-sanitized-write'
    && details?.isMainFrame === true
    && typeof details.requestingUrl === 'string'
    && isTrustedPage?.(details.requestingUrl) === true;
}
