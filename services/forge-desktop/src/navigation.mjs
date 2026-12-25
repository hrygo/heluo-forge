import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

/**
 * The address of an in-page navigation, when it is the shell's own page at
 * `pagePath` and nothing else; null for any other file, any other host or a
 * non-file address. The status page and the display picker send their signals
 * as such navigations, so this is what tells the shell's page from a look-alike.
 */
export function parseShellPageUrl(rawUrl, pagePath) {
  if (typeof pagePath !== 'string' || pagePath === '') return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'file:') return null;
  try {
    const expectedPath = resolve(pagePath);
    const expectedUrl = pathToFileURL(expectedPath);
    if (parsed.host !== expectedUrl.host) return null;
    const sameUrl = parsed.origin === expectedUrl.origin && parsed.pathname === expectedUrl.pathname;
    const samePath = resolve(fileURLToPath(parsed)) === expectedPath;
    if (!sameUrl && !samePath) return null;
  } catch {
    return null;
  }
  return parsed;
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
  if (url.hash === '' && callbacks.some((registered) => {
    const callback = parseWebTarget(registered);
    return callback !== null && callback.origin === url.origin && callback.pathname === url.pathname;
  })) return 'callback';
  return origins.includes(url.origin) ? 'origin' : null;
}

/** A trusted page's main frame: where a permission may be asked from at all. */
function trustedMainFrame(details, isTrustedPage) {
  return details?.isMainFrame === true
    && typeof details.requestingUrl === 'string'
    && isTrustedPage?.(details.requestingUrl) === true;
}

/** Only clipboard writes from a trusted main-frame document are eligible. */
export function permissionAllowed(permission, details, isTrustedPage) {
  return permission === 'clipboard-sanitized-write' && trustedMainFrame(details, isTrustedPage);
}

/**
 * Whether a `media` request asks for the screen rather than a camera or a
 * microphone. Chromium reports a display capture (`getDisplayMedia`) with an
 * empty `mediaTypes` list, and a camera or a microphone with what it asks for.
 * The permission *check* carries no list at all, so it can never tell them
 * apart: only the request handler grants a screen.
 */
export function isDisplayCaptureRequest(details) {
  return Array.isArray(details?.mediaTypes) && details.mediaTypes.length === 0;
}

/**
 * Whether a page may start a screen capture: only the screen is asked for, and
 * only from the frame the shell loaded on the origin it trusts — `isTrustedPage`
 * is the caller's judgement of that page. Whether a screen is then handed over
 * is the display handler's to decide (`display-capture.mjs`): it asks the person.
 */
export function displayCaptureAllowed(permission, details, isTrustedPage) {
  return permission === 'media' && isDisplayCaptureRequest(details) && trustedMainFrame(details, isTrustedPage);
}
