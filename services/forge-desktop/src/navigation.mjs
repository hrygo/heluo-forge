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

/** Only clipboard writes from a trusted main-frame document are eligible. */
export function permissionAllowed(permission, details, isTrustedPage) {
  return permission === 'clipboard-sanitized-write'
    && details?.isMainFrame === true
    && typeof details.requestingUrl === 'string'
    && isTrustedPage?.(details.requestingUrl) === true;
}
