/**
 * Desktop shell isolated Coremail login window & silent renewal bridge
 * (`CORP-DSH-DESIGN-040K §4`).
 *
 * Security invariants:
 * - Reuses `auth-frame.mjs` (`WEB_PREFERENCES`, `TOOLBAR_URL`, `createAuthLayout`, `toolbarStatus`).
 * - Unique Origin whitelist strictly from packaged `config.mail.webmailUrl`.
 * - Pre-fills and locks `#uid` to `canonicalEmail`, focuses `#fakePassword`, auto-checks
 *   `input.j-authorize-device`; NEVER reads, listens to, logs, or stores password values.
 * - Deterministic 4-condition completion check (prevents 2FA `sid=` false positives).
 * - Hidden silent mode (`30s` cap): immediately destroys window and returns
 *   `AUTH_INTERACTIVE_REQUIRED` on login form, 2FA, JS dialog, cert prompt, or HTTP auth prompt.
 * - Uses memory-only partition on Linux when `safeStorage.isEncryptionAvailable() === false`.
 * - Single-flight per `accountHash`; `abortAll()` tears down windows on IAM sign-out.
 */
import { createAuthLayout, toolbarStatus, TOOLBAR_URL, WEB_PREFERENCES } from './auth-frame.mjs';
import { COREMAIL_AUTH_CODES } from './coremail-channel.mjs';
import { DARK_BACKGROUND, LIGHT_BACKGROUND } from './window-chrome.mjs';

const TITLE = '企业邮箱登录';
const INTERACTIVE_TIMEOUT_MS = 300_000;
const SILENT_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 300;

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

function isAllowedRequestUrl(rawUrl, allowedOrigin) {
  if (rawUrl === 'about:blank') return true;
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === allowedOrigin && parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

async function formatCookieHeader(partitionSession, allowedOrigin) {
  const cookies = typeof partitionSession?.cookies?.get === 'function'
    ? await partitionSession.cookies.get({ url: allowedOrigin })
    : [];
  const pairs = (Array.isArray(cookies) ? cookies : [])
    .filter((c) => typeof c?.name === 'string' && typeof c?.value === 'string' && c.name !== '')
    .map((c) => `${c.name}=${c.value}`);
  return pairs.join('; ');
}

function extractAuthHint(cookieString) {
  const match = /(?:^|;\s*)(Coremail\.sid|coremail_auth|auth)=([^;]+)/iu.exec(String(cookieString ?? ''));
  return match ? match[2] : null;
}

/**
 * Create the desktop Coremail login coordinator.
 */
export function createDesktopCoremailLogin(electron, {
  getConfig,
  owner = () => null,
  platform = process.platform,
  windowIcon,
  onEvent = () => {},
  interactiveTimeoutMs = INTERACTIVE_TIMEOUT_MS,
  silentTimeoutMs = SILENT_TIMEOUT_MS,
  pollIntervalMs = POLL_INTERVAL_MS,
} = {}) {
  const activeByAccount = new Map(); // accountHash -> { mode, promise, abort }

  function resolveConfig() {
    const cfg = typeof getConfig === 'function' ? getConfig() : null;
    if (!cfg || typeof cfg.webmailUrl !== 'string' || typeof cfg.emailDomain !== 'string') return null;
    try {
      const parsed = new URL(cfg.webmailUrl);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
      return {
        webmailUrl: cfg.webmailUrl.replace(/\/+$/u, ''),
        emailDomain: cfg.emailDomain.trim().toLowerCase(),
        allowedOrigin: parsed.origin,
      };
    } catch {
      return null;
    }
  }

  function runAttempt({ mode, accountHash, canonicalEmail, config }) {
    const { allowedOrigin, webmailUrl } = config;
    const isSilent = mode === 'silent';
    const partition = partitionNameForAccount(electron, accountHash, platform);
    const partitionSession = electron.session.fromPartition(partition);
    const dark = Boolean(electron.nativeTheme?.shouldUseDarkColors);

    let settled = false;
    let resolveOutcome;
    const outcomePromise = new Promise((resolve) => {
      resolveOutcome = resolve;
    });

    let win = null;
    let pageView = null;
    let barView = null;
    let pollTimer = null;
    let timeoutTimer = null;
    let cdpAttached = false;
    let onDialogHandler = null;
    const cleanups = [];

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch {
          // Ignore cleanup errors.
        }
      }
      const wc = pageView?.webContents ?? win?.webContents;
      if (cdpAttached && wc?.debugger?.detach) {
        try {
          if (onDialogHandler) wc.debugger.removeListener?.('message', onDialogHandler);
          wc.debugger.detach();
        } catch {
          // Ignore detach failure if already destroyed.
        }
        cdpAttached = false;
      }
      try {
        if (win && !win.isDestroyed?.()) win.destroy?.();
      } catch {
        // Ignore.
      }
      onEvent({ type: 'coremail.auth.done', mode, ok: result.ok === true, code: result.code ?? null });
      resolveOutcome(result);
    };

    try {
      // Request-level Origin lock.
      if (partitionSession?.webRequest?.onBeforeRequest) {
        partitionSession.webRequest.onBeforeRequest((details, callback) => {
          const allow = isAllowedRequestUrl(details?.url, allowedOrigin);
          callback({ cancel: !allow });
        });
        cleanups.push(() => partitionSession.webRequest.onBeforeRequest(null));
      }

      // Block downloads in login window.
      if (typeof partitionSession?.on === 'function') {
        const onWillDownload = (event, item) => {
          event?.preventDefault?.();
          item?.cancel?.();
        };
        partitionSession.on('will-download', onWillDownload);
        cleanups.push(() => partitionSession.removeListener?.('will-download', onWillDownload));
      }
      if (typeof partitionSession?.setPermissionRequestHandler === 'function') {
        partitionSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
        cleanups.push(() => partitionSession.setPermissionRequestHandler(null));
      }
      if (typeof partitionSession?.setPermissionCheckHandler === 'function') {
        partitionSession.setPermissionCheckHandler(() => false);
        cleanups.push(() => partitionSession.setPermissionCheckHandler(null));
      }

      const webPreferences = {
        ...WEB_PREFERENCES,
        session: partitionSession,
        ...(isSilent ? { backgroundThrottling: false } : {}),
      };

      const parent = owner();
      win = new electron.BrowserWindow({
        title: TITLE,
        show: false,
        width: isSilent ? 800 : 1080,
        height: isSilent ? 600 : 760,
        backgroundColor: dark ? DARK_BACKGROUND : LIGHT_BACKGROUND,
        ...(parent && !isSilent ? { parent, modal: true } : {}),
        ...(windowIcon ? { icon: windowIcon } : {}),
        ...(isSilent ? { webPreferences } : {}),
      });

      let pageWc;
      if (isSilent) {
        pageWc = win.webContents;
      } else {
        barView = new electron.WebContentsView({ webPreferences: WEB_PREFERENCES });
        pageView = new electron.WebContentsView({ webPreferences });
        win.contentView?.addChildView?.(barView);
        win.contentView?.addChildView?.(pageView);
        const layout = createAuthLayout({ modal: win, view: pageView, contents: pageView.webContents });
        const applyLayout = () => {
          const [w] = win.getContentSize?.() ?? [1080];
          barView.setBounds?.({ x: 0, y: 0, width: w, height: 52 });
          layout();
        };
        applyLayout();
        win.on?.('resize', applyLayout);
        cleanups.push(() => win.removeListener?.('resize', applyLayout));
        const onBarNav = (_event, url) => {
          if (typeof url === 'string' && url.endsWith('#cancel')) {
            finish({ ok: false, code: COREMAIL_AUTH_CODES.CANCELLED });
          }
        };
        const onBarFinishLoad = () => {
          void Promise.resolve(toolbarStatus(barView.webContents, TITLE, allowedOrigin, { state: 'https' })).catch(() => {});
        };
        barView.webContents?.on?.('did-navigate-in-page', onBarNav);
        barView.webContents?.on?.('did-finish-load', onBarFinishLoad);
        cleanups.push(() => {
          barView?.webContents?.removeListener?.('did-navigate-in-page', onBarNav);
          barView?.webContents?.removeListener?.('did-finish-load', onBarFinishLoad);
          try { win?.contentView?.removeChildView?.(barView); } catch {}
          try { win?.contentView?.removeChildView?.(pageView); } catch {}
        });
        void Promise.resolve(barView.webContents?.loadURL?.(TOOLBAR_URL)).catch(() => {});
        pageWc = pageView.webContents;
      }

      // Navigation & popup guards.
      const rejectExternal = (event, navUrl) => {
        const targetUrl = typeof navUrl === 'string' ? navUrl : event?.url;
        if (!isAllowedRequestUrl(targetUrl, allowedOrigin)) {
          event?.preventDefault?.();
          finish({ ok: false, code: COREMAIL_AUTH_CODES.ORIGIN_MISMATCH });
        }
      };
      pageWc?.on?.('will-navigate', rejectExternal);
      pageWc?.on?.('will-frame-navigate', rejectExternal);
      pageWc?.on?.('will-redirect', rejectExternal);
      cleanups.push(() => {
        pageWc?.removeListener?.('will-navigate', rejectExternal);
        pageWc?.removeListener?.('will-frame-navigate', rejectExternal);
        pageWc?.removeListener?.('will-redirect', rejectExternal);
      });
      pageWc?.setWindowOpenHandler?.(({ url }) => {
        if (!isAllowedRequestUrl(url, allowedOrigin)) {
          finish({ ok: false, code: COREMAIL_AUTH_CODES.ORIGIN_MISMATCH });
        }
        return { action: 'deny' };
      });

      // Interactive prompts immediately fail silent mode and never hang interactive mode.
      const onSelectClientCert = (event, _url, _list, callback) => {
        event?.preventDefault?.();
        if (typeof callback === 'function') callback(undefined);
        if (isSilent) finish({ ok: false, code: COREMAIL_AUTH_CODES.INTERACTIVE_REQUIRED });
      };
      const onHttpLogin = (event, _req, _authInfo, callback) => {
        event?.preventDefault?.();
        if (typeof callback === 'function') callback();
        if (isSilent) finish({ ok: false, code: COREMAIL_AUTH_CODES.INTERACTIVE_REQUIRED });
      };
      const onCertError = (event, _url, _err, _cert, callback) => {
        event?.preventDefault?.();
        if (typeof callback === 'function') callback(false);
        finish({
          ok: false,
          code: isSilent ? COREMAIL_AUTH_CODES.INTERACTIVE_REQUIRED : COREMAIL_AUTH_CODES.NETWORK_UNREACHABLE,
        });
      };
      pageWc?.on?.('select-client-certificate', onSelectClientCert);
      pageWc?.on?.('login', onHttpLogin);
      pageWc?.on?.('certificate-error', onCertError);

      if (isSilent && pageWc?.debugger?.attach) {
        try {
          pageWc.debugger.attach('1.3');
          cdpAttached = true;
          onDialogHandler = (_event, method) => {
            if (method === 'Page.javascriptDialogOpening') {
              void Promise.resolve(pageWc.debugger.sendCommand?.('Page.handleJavaScriptDialog', { accept: false })).catch(() => {});
              finish({ ok: false, code: COREMAIL_AUTH_CODES.INTERACTIVE_REQUIRED });
            }
          };
          pageWc.debugger.on?.('message', onDialogHandler);
          void Promise.resolve(pageWc.debugger.sendCommand?.('Page.enable')).catch(() => {});
        } catch {
          // Best-effort CDP dialog interception.
        }
      }

      const onWinClosed = () => {
        finish({ ok: false, code: COREMAIL_AUTH_CODES.CANCELLED });
      };
      win.on?.('closed', onWinClosed);

      const onDidFinishLoad = () => {
        if (settled || isSilent) return;
        const currentUrl = typeof pageWc.getURL === 'function' ? pageWc.getURL() : '';
        if (!isAllowedRequestUrl(currentUrl, allowedOrigin)) return;
        void Promise.resolve(pageWc.executeJavaScript?.(buildPrefillLockScript(canonicalEmail), true)).catch(() => {});
      };
      const onDidFailLoad = (_event, errorCode, _desc, _url, isMainFrame) => {
        if (isMainFrame !== false && errorCode !== -3) {
          finish({ ok: false, code: COREMAIL_AUTH_CODES.NETWORK_UNREACHABLE });
        }
      };
      pageWc?.on?.('did-finish-load', onDidFinishLoad);
      pageWc?.on?.('did-fail-load', onDidFailLoad);
      cleanups.push(() => {
        pageWc?.removeListener?.('select-client-certificate', onSelectClientCert);
        pageWc?.removeListener?.('login', onHttpLogin);
        pageWc?.removeListener?.('certificate-error', onCertError);
        pageWc?.removeListener?.('did-finish-load', onDidFinishLoad);
        pageWc?.removeListener?.('did-fail-load', onDidFailLoad);
        win?.removeListener?.('closed', onWinClosed);
      });

      let polling = false;
      const poll = async () => {
        if (settled || polling) return;
        polling = true;
        try {
        const currentUrl = typeof pageWc?.getURL === 'function' ? pageWc.getURL() : '';
        if (!currentUrl || currentUrl === 'about:blank') return;
        let domState = null;
        try {
          domState = await pageWc.executeJavaScript(LOGIN_STATE_PROBE_SCRIPT, true);
        } catch {
          domState = null;
        }
        if (settled) return;
        const evaluated = evaluateCoremailCompletion({ url: currentUrl, allowedOrigin, domState });
        if (evaluated.status === 'origin_mismatch') {
          finish({ ok: false, code: COREMAIL_AUTH_CODES.ORIGIN_MISMATCH });
          return;
        }
        if (isSilent && (evaluated.status === 'login_form' || evaluated.status === 'two_factor')) {
          finish({ ok: false, code: COREMAIL_AUTH_CODES.INTERACTIVE_REQUIRED });
          return;
        }
        if (evaluated.status === 'authenticated') {
          let cookieString = '';
          try {
            cookieString = await formatCookieHeader(partitionSession, allowedOrigin);
          } catch {
            return;
          }
          if (settled || !cookieString) return;
          finish({
            ok: true,
            sid: evaluated.sid,
            cookieString,
            auth: extractAuthHint(cookieString),
            finalUrl: evaluated.finalUrl,
          });
        }
        } finally {
          polling = false;
        }
      };

      const timeoutMs = isSilent ? silentTimeoutMs : interactiveTimeoutMs;
      timeoutTimer = setTimeout(() => {
        finish({
          ok: false,
          code: isSilent ? COREMAIL_AUTH_CODES.INTERACTIVE_REQUIRED : COREMAIL_AUTH_CODES.TIMEOUT,
        });
      }, timeoutMs);
      timeoutTimer.unref?.();

      pollTimer = setInterval(() => {
        void poll().catch(() => {});
      }, pollIntervalMs);
      pollTimer.unref?.();

      if (!isSilent) {
        win.show?.();
      }
      Promise.resolve()
        .then(() => {
          if (settled) return undefined;
          return pageWc?.loadURL?.(webmailUrl);
        })
        .catch(() => {
          finish({ ok: false, code: COREMAIL_AUTH_CODES.NETWORK_UNREACHABLE });
        });
    } catch {
      finish({ ok: false, code: COREMAIL_AUTH_CODES.NETWORK_UNREACHABLE });
    }

    return {
      promise: outcomePromise,
      isSettled: () => settled,
      abort: () => finish({ ok: false, code: COREMAIL_AUTH_CODES.CANCELLED }),
    };
  }

  return {
    async authenticate({ mode, accountHash, canonicalEmail }) {
      const config = resolveConfig();
      if (!config) return { ok: false, code: COREMAIL_AUTH_CODES.UNAVAILABLE };

      const existing = activeByAccount.get(accountHash);
      if (existing) {
        // Single-flight: merge concurrent silent renewals; refuse stacking interactive windows.
        if (mode === 'silent' && existing.mode === 'silent') {
          return existing.promise;
        }
        if (existing.mode === 'interactive') {
          return { ok: false, code: COREMAIL_AUTH_CODES.UNAVAILABLE };
        }
        // Interactive supersedes silent if needed.
        existing.abort();
        activeByAccount.delete(accountHash);
      }

      const handle = runAttempt({ mode, accountHash, canonicalEmail, config });
      if (!handle.isSettled()) {
        activeByAccount.set(accountHash, { mode, ...handle });
      }
      try {
        return await handle.promise;
      } finally {
        if (activeByAccount.get(accountHash)?.promise === handle.promise) {
          activeByAccount.delete(accountHash);
        }
      }
    },

    abort(accountHash) {
      const existing = activeByAccount.get(accountHash);
      if (!existing) return false;
      existing.abort();
      activeByAccount.delete(accountHash);
      return true;
    },

    abortAll() {
      for (const existing of activeByAccount.values()) {
        existing.abort();
      }
      activeByAccount.clear();
    },

    async clearPartition(accountHash) {
      if (typeof accountHash !== 'string' || !/^[a-f0-9]{16}$/u.test(accountHash)) {
        return;
      }
      this.abort(accountHash);
      for (const prefix of ['persist:coremail-auth-', 'coremail-auth-mem-']) {
        const part = electron.session?.fromPartition?.(`${prefix}${accountHash}`);
        if (part?.closeAllConnections) {
          await part.closeAllConnections();
        }
        if (part?.clearStorageData) {
          await part.clearStorageData();
        }
        if (part?.clearCache) {
          await part.clearCache();
        }
      }
    },
  };
}
