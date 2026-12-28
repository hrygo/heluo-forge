/**
 * Pure, Electron-free Coremail login rules: partition naming, Origin whitelist,
 * prefill-lock script, origin cookie filtering, DOM & protocol completion evaluation,
 * and auth hint parsing.
 */

const SESSION_COOKIE_NAMES = Object.freeze(new Set(['Coremail.sid', 'sid']));
const TWO_FACTOR_URL_RE = /#verify(?:$|[|?&])/u;

/**
 * Resolve partition name: persistent 30-day device-trust partition by default,
 * falling back to non-persistent memory partition when Linux encryption backend is unavailable.
 */
export function partitionNameForAccount(electron, accountHash, platform = process.platform) {
  const safeStorage = electron?.safeStorage;
  const encryptionUnavailable = platform === 'linux' && safeStorage?.isEncryptionAvailable?.() === false;
  return encryptionUnavailable
    ? `coremail-auth-mem-${accountHash}`
    : `persist:coremail-auth-${accountHash}`;
}

/**
 * Build the helper script that pre-fills & locks the Coremail username input,
 * focuses the password input once on initial lock, and ticks `input.j-authorize-device`.
 *
 * By default restricts itself to the top frame (`allowSubframe: false`). The desktop
 * main process passes `allowSubframe: true` ONLY for frames whose URL has already
 * passed exact `allowedOrigin` validation. Never reads or sends password values.
 */
export function buildPrefillLockScript(canonicalEmail, { allowSubframe = false } = {}) {
  const encodedEmail = JSON.stringify(String(canonicalEmail ?? '').trim().toLowerCase());
  const topGuard = allowSubframe ? '' : 'if (window.top !== window.self) return { matched: false, locked: false, valueUpdated: false, trustChecked: false, passwordFocused: false, selector: null };';
  return `(() => {
    try {
      ${topGuard}
      const email = ${encodedEmail};
      const selectors = ['#uid', 'input[name="uid"]', 'input[name="email"]', 'input#userName', 'input[name="userName"]'];
      const isExcluded = (el) => {
        const type = String(el.getAttribute('type') || '').toLowerCase();
        if (type === 'password' || type === 'hidden' || type === 'checkbox' || type === 'radio' || type === 'submit' || type === 'button') return true;
        const token = (String(el.id || '') + ' ' + String(el.name || '')).toLowerCase();
        return /sms|verify|captcha|otp/.test(token);
      };
      const isVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
        if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
        if (typeof el.getBoundingClientRect === 'function') {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }
        return true;
      };
      let uid = null;
      let matchedSelector = null;
      for (const sel of selectors) {
        const candidates = document.querySelectorAll(sel);
        for (const el of candidates) {
          if (isExcluded(el)) continue;
          if (!uid) {
            uid = el;
            matchedSelector = sel;
          }
          if (isVisible(el)) {
            uid = el;
            matchedSelector = sel;
            break;
          }
        }
        if (uid && isVisible(uid)) break;
      }
      const setNativeValue = (el, val) => {
        const proto = typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null;
        const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null;
        if (typeof setter === 'function') setter.call(el, val);
        else el.value = val;
      };
      const applyValue = (el, val) => {
        setNativeValue(el, val);
        if (typeof Event === 'function') {
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      };
      let locked = false;
      let valueUpdated = false;
      let newlyLocked = false;
      if (uid) {
        const wasLocked = uid.dataset.heluoLocked === '1';
        if (uid.value !== email) {
          applyValue(uid, email);
          valueUpdated = true;
        }
        uid.setAttribute('readonly', 'readonly');
        uid.setAttribute('aria-readonly', 'true');
        if (!wasLocked) {
          uid.dataset.heluoLocked = '1';
          newlyLocked = true;
          let restoring = false;
          const restore = () => {
            if (restoring) return;
            if (uid.value !== email) {
              restoring = true;
              try {
                applyValue(uid, email);
                if (uid.value !== email) setNativeValue(uid, email);
              } finally {
                restoring = false;
              }
            }
          };
          uid.addEventListener('input', restore, true);
          uid.addEventListener('change', restore, true);
          uid.addEventListener('paste', (e) => { e.preventDefault(); restore(); }, true);
          uid.addEventListener('drop', (e) => { e.preventDefault(); restore(); }, true);
          uid.addEventListener('keydown', (e) => {
            if (e.key === 'Tab' || e.key === 'Escape' || e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
            e.preventDefault();
          }, true);
        }
        locked = true;
      }
      let trustChecked = false;
      const trust = document.querySelector('input.j-authorize-device');
      if (trust) {
        const trustInit = trust.dataset ? trust.dataset.heluoTrustInit === '1' : Boolean(trust.__heluoTrustInit);
        if (!trustInit) {
          if (trust.dataset) trust.dataset.heluoTrustInit = '1';
          else trust.__heluoTrustInit = true;
          if (!trust.checked) {
            if (typeof trust.click === 'function') trust.click();
            if (!trust.checked) {
              trust.checked = true;
              if (typeof Event === 'function') {
                trust.dispatchEvent(new Event('input', { bubbles: true }));
                trust.dispatchEvent(new Event('change', { bubbles: true }));
              }
            }
          }
        }
        trustChecked = Boolean(trust.checked);
      }
      let passwordFocused = false;
      if (newlyLocked) {
        const active = document.activeElement;
        const activeToken = active ? (String(active.id || '') + ' ' + String(active.name || '')).toLowerCase() : '';
        const activeType = active && typeof active.getAttribute === 'function' ? String(active.getAttribute('type') || '').toLowerCase() : '';
        const alreadyTypingSecret = activeType === 'password' || /sms|verify|captcha|otp/.test(activeToken);
        if (!alreadyTypingSecret) {
          const pwd = document.querySelector('#fakePassword') || document.querySelector('input[type="password"]');
          if (pwd && typeof pwd.focus === 'function') {
            pwd.focus();
            passwordFocused = true;
          }
        }
      }
      return { matched: Boolean(uid), locked, valueUpdated, trustChecked, passwordFocused, selector: matchedSelector };
    } catch {
      return { matched: false, locked: false, valueUpdated: false, trustChecked: false, passwordFocused: false, selector: null, error: true };
    }
  })();`;
}

/**
 * DOM probe script checking visibility of 2FA, inbox containers, login form, and readyState.
 * Deliberately excludes generic `.j-wrap` to avoid JoyUI 2FA false positives (Zy-Mail ISS-013).
 */
export const LOGIN_STATE_PROBE_SCRIPT = `(() => {
  const visible = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    if (typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }
    return true;
  };
  return {
    hasTwoFactor: visible('.sms-verify-wrap') || visible('#smsCode') || visible('input[name="smsCode"]') || visible('input[name="verifyCode"]') || visible('.verify-code-wrap'),
    hasInbox: visible('#mailList') || visible('.maillist-container') || visible('.main-content'),
    hasLoginForm: visible('#fakePassword') || visible('#uid') || visible('input[name="uid"]') || visible('input[type="password"]'),
    readyState: typeof document.readyState === 'string' ? document.readyState : '',
  };
})();`;

function singleValidSidFromParams(params) {
  const values = params.getAll('sid');
  if (values.length !== 1 || !values[0] || /\s/u.test(values[0])) return null;
  return values[0];
}

/**
 * Extract valid `sid` parameter from a URL query string or hash fragment
 * (`#/mail?sid=...` or `#sid=...`).
 */
export function extractSid(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.searchParams.getAll('sid').length > 0) {
      return singleValidSidFromParams(parsed.searchParams);
    }
    if (parsed.hash && parsed.hash.length > 1) {
      const frag = parsed.hash.slice(1);
      const qIndex = frag.indexOf('?');
      const fragQuery = qIndex >= 0 ? frag.slice(qIndex + 1) : frag;
      if (fragQuery.includes('sid=')) {
        return singleValidSidFromParams(new URLSearchParams(fragQuery));
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function isTwoFactorUrl(rawUrl) {
  return TWO_FACTOR_URL_RE.test(String(rawUrl ?? ''));
}

export function cookieDomainMatches(cookieDomain, targetHost) {
  const cd = String(cookieDomain ?? '').trim().replace(/^\.+/u, '').toLowerCase();
  const th = String(targetHost ?? '').trim().toLowerCase();
  if (!cd || !th) return false;
  return th === cd || th.endsWith(`.${cd}`);
}

/**
 * Filter cookies to the exact Coremail origin, excluding expired cookies and
 * insecure-transport mismatches, deduplicating by cookie name.
 */
const COREMAIL_API_PATH = '/coremail/s/json';

function cookiePathRank(cookie) {
  const p = typeof cookie?.path === 'string' && cookie.path.startsWith('/') ? cookie.path : '/';
  const normalized = p.replace(/\/+$/u, '') || '/';
  // Tier 2: RFC 6265 path-match for the Coremail JSON API (`/`, `/coremail`, `/coremail/s`, `/coremail/s/json`).
  // Tier 1: sibling `/coremail/*` subpaths (e.g. `/coremail/XT5`, not sent to `/coremail/s/json`).
  // Tier 0: unrelated paths.
  let tier = 0;
  if (normalized === '/' || normalized === COREMAIL_API_PATH || COREMAIL_API_PATH.startsWith(`${normalized}/`)) {
    tier = 2;
  } else if (normalized.startsWith('/coremail/')) {
    tier = 1;
  }
  return { tier, length: normalized.length };
}

function isExactHostCookie(cookie, targetHost) {
  const dom = String(cookie?.domain ?? '').trim().toLowerCase();
  return dom === targetHost;
}

function shouldReplaceCookie(existing, candidate, targetHost) {
  const existPath = cookiePathRank(existing);
  const candPath = cookiePathRank(candidate);
  if (candPath.tier !== existPath.tier) return candPath.tier > existPath.tier;
  if (candPath.length !== existPath.length) return candPath.length > existPath.length;
  const existExact = isExactHostCookie(existing, targetHost);
  const candExact = isExactHostCookie(candidate, targetHost);
  if (candExact !== existExact) return candExact;
  const existExp = typeof existing?.expirationDate === 'number' && existing.expirationDate > 0 ? existing.expirationDate : null;
  const candExp = typeof candidate?.expirationDate === 'number' && candidate.expirationDate > 0 ? candidate.expirationDate : null;
  if (existExp !== null && candExp !== null && candExp !== existExp) return candExp > existExp;
  if (existExp !== candExp) return candExp === null;
  return false;
}

export function filterOriginCookies(
  cookies,
  allowedOrigin,
  nowEpochSecs = Math.floor(Date.now() / 1000),
  { fallbackDomain = null } = {},
) {
  if (!Array.isArray(cookies) || cookies.length === 0) return [];
  let parsed;
  try {
    parsed = new URL(allowedOrigin);
  } catch {
    return [];
  }
  const targetHost = parsed.hostname.toLowerCase();
  const isHttps = parsed.protocol === 'https:';
  const byName = new Map();
  for (const c of cookies) {
    const name = typeof c?.name === 'string' ? c.name.trim() : '';
    const value = typeof c?.value === 'string' ? c.value : '';
    if (!name) continue;
    const rawDomain = typeof c?.domain === 'string' && c.domain.trim() !== ''
      ? c.domain
      : (fallbackDomain ?? '');
    if (rawDomain && !cookieDomainMatches(rawDomain, targetHost)) continue;
    if (!rawDomain && fallbackDomain === null) continue;
    if (c?.secure === true && !isHttps) continue;
    const exp = typeof c?.expirationDate === 'number' ? c.expirationDate : null;
    if (exp !== null && exp > 0 && exp <= nowEpochSecs) continue;
    const normalized = {
      ...c,
      name,
      value,
      domain: rawDomain || targetHost,
    };
    const existing = byName.get(name);
    if (!existing || shouldReplaceCookie(existing, normalized, targetHost)) {
      byName.set(name, normalized);
    }
  }
  return [...byName.values()];
}

export function isSessionCookieName(name) {
  return SESSION_COOKIE_NAMES.has(String(name ?? '').trim());
}

/**
 * Extract `Coremail.sid` (preferred) or `sid` from valid, unexpired origin cookies.
 */
export function extractSidFromCookies(
  cookies,
  allowedOrigin,
  nowEpochSecs = Math.floor(Date.now() / 1000),
  options = {},
) {
  const valid = filterOriginCookies(cookies, allowedOrigin, nowEpochSecs, options);
  let fallback = null;
  for (const c of valid) {
    if (!c.value || /\s/u.test(c.value)) continue;
    if (c.name === 'Coremail.sid') return c.value;
    if (c.name === 'sid') fallback = c.value;
  }
  return fallback;
}

export function formatCookieHeaderFromCookies(
  cookies,
  allowedOrigin,
  nowEpochSecs = Math.floor(Date.now() / 1000),
  options = {},
) {
  const valid = filterOriginCookies(cookies, allowedOrigin, nowEpochSecs, options);
  return valid.map((c) => `${c.name}=${c.value}`).join('; ');
}

/**
 * Deterministic completion evaluation combining exact Origin, 2FA exclusion
 * (`.sms-verify-wrap` / SMS inputs / `#verify`), login-form exclusion, URL or
 * cookie `sid`, and cookie presence (`CORP-DSH-DESIGN-040K §4.1`, aligned with
 * Zy-Mail `auth_webview.rs` / `auth_flow.rs`).
 *
 * When inbox container is visible (`hasInbox === true`), authentication settles
 * immediately (`needsStability: false`). When `hasInbox !== true` (e.g. inbox
 * inside an iframe or renamed layout), completion falls back to protocol-level
 * signals (`sid` + non-login/non-2FA + `readyState === 'complete'`) and marks
 * `needsStability: true` so the caller waits for consecutive stable polls.
 */
export function evaluateCoremailCompletion({
  url,
  allowedOrigin,
  domState,
  cookies = null,
  nowEpochSecs = Math.floor(Date.now() / 1000),
  cookieOptions = {},
}) {
  let parsed;
  try {
    parsed = new URL(String(url ?? ''));
  } catch {
    return { status: 'pending' };
  }
  if (parsed.origin !== allowedOrigin) {
    return { status: 'origin_mismatch' };
  }
  if (domState?.hasTwoFactor === true || isTwoFactorUrl(parsed.href)) {
    return { status: 'two_factor' };
  }
  if (domState === null || domState === undefined) {
    return { status: 'pending' };
  }
  const hasInbox = domState.hasInbox === true;
  const hasLoginForm = domState.hasLoginForm === true;
  if (hasLoginForm && !hasInbox) {
    return { status: 'login_form' };
  }

  const urlSid = extractSid(parsed.href);
  const hasCookiesArg = Array.isArray(cookies);
  const cookieSid = hasCookiesArg
    ? extractSidFromCookies(cookies, allowedOrigin, nowEpochSecs, cookieOptions)
    : null;
  const sid = urlSid ?? cookieSid;
  if (!sid) {
    return { status: 'pending' };
  }
  if (hasInbox) {
    return {
      status: 'authenticated',
      sid,
      finalUrl: parsed.href,
      source: urlSid ? 'url' : 'cookie',
      needsStability: false,
    };
  }
  if (hasCookiesArg && !cookieSid) {
    return { status: 'pending' };
  }
  const readyState = typeof domState.readyState === 'string' ? domState.readyState : '';
  if (readyState !== 'complete') {
    return { status: 'pending' };
  }
  return {
    status: 'authenticated',
    sid,
    finalUrl: parsed.href,
    source: urlSid ? 'url' : 'cookie',
    needsStability: true,
  };
}

export function isAllowedRequestUrl(rawUrl, allowedOrigin) {
  if (rawUrl === 'about:blank') return true;
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === allowedOrigin && parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function extractAuthHint(cookieString) {
  const match = /(?:^|;\s*)(Coremail\.sid|coremail_auth|auth)=([^;]+)/iu.exec(String(cookieString ?? ''));
  return match ? match[2] : null;
}
