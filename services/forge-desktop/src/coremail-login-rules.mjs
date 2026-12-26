/**
 * Pure, Electron-free Coremail login rules: partition naming, Origin whitelist,
 * top-frame prefill-lock script, DOM completion evaluation, and auth hint parsing.
 */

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
 * Build the top-frame-only helper script that pre-fills & locks `#uid`, focuses
 * `#fakePassword`, and ticks `input.j-authorize-device`. Never reads or sends passwords.
 */
export function buildPrefillLockScript(canonicalEmail) {
  const encodedEmail = JSON.stringify(String(canonicalEmail ?? '').trim().toLowerCase());
  return `(() => {
    try {
      if (window.top !== window.self) return false;
      const email = ${encodedEmail};
      const uid = document.querySelector('#uid');
      if (uid) {
        uid.value = email;
        uid.setAttribute('readonly', 'readonly');
        uid.setAttribute('aria-readonly', 'true');
        if (uid.dataset.heluoLocked !== '1') {
          uid.dataset.heluoLocked = '1';
          const restore = () => { uid.value = email; };
          uid.addEventListener('input', restore, true);
          uid.addEventListener('change', restore, true);
          uid.addEventListener('paste', (e) => { e.preventDefault(); restore(); }, true);
          uid.addEventListener('drop', (e) => { e.preventDefault(); restore(); }, true);
          uid.addEventListener('keydown', (e) => {
            if (e.key === 'Tab' || e.key === 'Escape' || e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
            e.preventDefault();
          }, true);
        }
      }
      const trust = document.querySelector('input.j-authorize-device');
      if (trust && !trust.checked) {
        trust.checked = true;
        trust.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const pwd = document.querySelector('#fakePassword');
      if (pwd && typeof pwd.focus === 'function') pwd.focus();
      return true;
    } catch {
      return false;
    }
  })();`;
}

/**
 * DOM probe script checking visibility of 2FA, inbox containers, and login form.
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
    hasTwoFactor: visible('.sms-verify-wrap'),
    hasInbox: visible('#mailList') || visible('.maillist-container') || visible('.main-content'),
    hasLoginForm: visible('#fakePassword') || visible('#uid'),
  };
})();`;

/**
 * Extract valid `sid` query parameter from a URL string.
 */
export function extractSid(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const values = parsed.searchParams.getAll('sid');
    if (values.length !== 1 || !values[0] || /\s/u.test(values[0])) return null;
    return values[0];
  } catch {
    return null;
  }
}

/**
 * Deterministic 4-condition completion evaluation (`CORP-DSH-DESIGN-040K §4.1`).
 * Never trusts `sid=` alone because 2FA pages also carry `sid=`.
 */
export function evaluateCoremailCompletion({ url, allowedOrigin, domState }) {
  let parsed;
  try {
    parsed = new URL(String(url ?? ''));
  } catch {
    return { status: 'pending' };
  }
  if (parsed.origin !== allowedOrigin) {
    return { status: 'origin_mismatch' };
  }
  if (domState?.hasTwoFactor === true) {
    return { status: 'two_factor' };
  }
  const sid = extractSid(parsed.href);
  if (sid && domState?.hasInbox === true && domState?.hasTwoFactor !== true) {
    return { status: 'authenticated', sid, finalUrl: parsed.href };
  }
  if (domState?.hasLoginForm === true) {
    return { status: 'login_form' };
  }
  return { status: 'pending' };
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
