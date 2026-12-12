import { createHash } from 'node:crypto';

import { parseRequestTarget, parseWebTarget } from './navigation.mjs';
import { themeBackgroundColor } from './window-chrome.mjs';

const TITLE = '连接企业邮箱';
const DEFAULT_SILENT_TIMEOUT_MS = 30_000;
const DEFAULT_PROBE_INTERVAL_MS = 250;

const WEB_PREFERENCES_BASE = Object.freeze({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  devTools: false,
});

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

function sanitizeAccountHash(accountHash, accountHint) {
  if (typeof accountHash === 'string' && /^[a-f0-9]{8,64}$/iu.test(accountHash.trim())) {
    return accountHash.trim().toLowerCase();
  }
  const seed = typeof accountHint === 'string' && accountHint.trim() !== '' ? accountHint.trim().toLowerCase() : 'default';
  return createHash('sha256').update(seed).digest('hex').slice(0, 16);
}

export function partitionForAccount({ accountHash, accountHint, sessionKeyPresent = true } = {}) {
  const safeHash = sanitizeAccountHash(accountHash, accountHint);
  return sessionKeyPresent === false
    ? `coremail-auth-mem-${safeHash}`
    : `persist:coremail-auth-${safeHash}`;
}

export function extractSidFromUrl(rawUrl) {
  const url = parseWebTarget(rawUrl);
  if (!url) return '';
  const querySid = url.searchParams.get('sid');
  if (typeof querySid === 'string' && querySid.trim() !== '') return querySid.trim();
  if (url.hash && url.hash.includes('sid=')) {
    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    const hashSid = hashParams.get('sid');
    if (typeof hashSid === 'string' && hashSid.trim() !== '') return hashSid.trim();
  }
  return '';
}

export function selectCoremailAuthPayload(authEntries, accountHint = '') {
  if (!Array.isArray(authEntries) || authEntries.length === 0) {
    return { auth: null, extractedAccount: undefined };
  }
  const normalizedHint = typeof accountHint === 'string' ? accountHint.trim().toLowerCase() : '';
  const nonEmpty = authEntries.filter((entry) => entry && typeof entry.key === 'string' && entry.key.startsWith('Coremail.auth.') && entry.value != null && String(entry.value).trim() !== '');
  if (nonEmpty.length === 0) {
    return { auth: null, extractedAccount: undefined };
  }
  let chosen = null;
  if (normalizedHint) {
    chosen = nonEmpty.find((entry) => entry.key.slice('Coremail.auth.'.length).toLowerCase() === normalizedHint) ?? null;
  }
  if (!chosen && nonEmpty.length === 1) {
    chosen = nonEmpty[0];
  }
  if (!chosen) {
    return { auth: null, extractedAccount: undefined };
  }
  const extractedAccount = chosen.key.slice('Coremail.auth.'.length).trim().toLowerCase() || undefined;
  let parsed = chosen.value;
  if (typeof chosen.value === 'string') {
    try {
      parsed = JSON.parse(chosen.value);
    } catch {
      parsed = { raw: chosen.value };
    }
  }
  return {
    auth: parsed && typeof parsed === 'object' ? parsed : { value: parsed },
    extractedAccount,
  };
}

function formatCookies(cookies) {
  if (!Array.isArray(cookies) || cookies.length === 0) return '';
  return cookies
    .filter((c) => c && typeof c.name === 'string' && c.name !== '')
    .map((c) => `${c.name}=${c.value ?? ''}`)
    .join('; ');
}

const DOM_PROBE_SCRIPT = `(() => {
  const isVisible = (el) => {
    if (!el) return false;
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    if (el.offsetParent === null && (!style || style.position !== 'fixed')) return false;
    return true;
  };
  const smsEl = document.querySelector('.sms-verify-wrap');
  const smsVisible = isVisible(smsEl);
  const mailSelectors = ['#mailList', '.maillist-container', '.main-content'];
  const mailReady = mailSelectors.some((sel) => isVisible(document.querySelector(sel)));
  const loginSelectors = ['input[type="password"]', '.login-form', '#loginForm'];
  const loginFormVisible = loginSelectors.some((sel) => isVisible(document.querySelector(sel)));
  const authEntries = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('Coremail.auth.')) {
        authEntries.push({ key, value: localStorage.getItem(key) });
      }
    }
  } catch {}
  return {
    href: typeof location !== 'undefined' ? location.href : '',
    smsVisible,
    mailReady,
    loginFormVisible,
    authEntries,
  };
})();`;

/**
 * Native Coremail login & silent renewal window (zero Playwright).
 * Uses Electron's isolated WebContentsView + persisted account partition,
 * CDP dialog interception in silent mode, and deterministic DOM state checks
 * aligned with `src/auth/login-state.js`.
 */
export function createDesktopCoremailLogin(electron, options = {}) {
  const { BrowserWindow, WebContentsView, nativeTheme } = electron;
  const platform = options.platform ?? process.platform;
  const silentTimeoutMs = options.silentTimeoutMs ?? DEFAULT_SILENT_TIMEOUT_MS;
  const probeIntervalMs = options.probeIntervalMs ?? DEFAULT_PROBE_INTERVAL_MS;
  const onEvent = options.onEvent ?? (() => {});

  // Single-Flight map keyed by sanitized accountHash.
  const inFlightByAccount = new Map();
  const activeAttempts = new Set();

  function open(request = {}) {
    const {
      owner = null,
      coremailUrl,
      accountHash,
      accountHint = '',
      mode = 'interactive',
      sessionKeyPresent = true,
      signal,
    } = request;

    const targetUrl = parseWebTarget(coremailUrl);
    if (!targetUrl) {
      return Promise.resolve({ ok: false, code: 'INVALID_COREMAIL_URL' });
    }

    const safeHash = sanitizeAccountHash(accountHash, accountHint);
    const flightKey = `${safeHash}:${mode}`;
    const existing = inFlightByAccount.get(flightKey);
    if (existing) {
      if (mode === 'interactive' && existing.mode === 'interactive' && existing.window && !existing.window.isDestroyed?.()) {
        if (existing.window.isMinimized?.()) existing.window.restore?.();
        existing.window.focus?.();
      }
      return existing.promise;
    }

    if (signal?.aborted) {
      return Promise.resolve({ ok: false, code: 'AUTH_CANCELLED' });
    }

    const attempt = {
      mode,
      safeHash,
      window: null,
      promise: null,
      cancel: null,
    };

    attempt.promise = runAttempt(attempt, {
      owner,
      targetUrl,
      accountHash: safeHash,
      accountHint,
      mode,
      sessionKeyPresent,
      signal,
    }).finally(() => {
      if (inFlightByAccount.get(flightKey) === attempt) {
        inFlightByAccount.delete(flightKey);
      }
      activeAttempts.delete(attempt);
    });

    inFlightByAccount.set(flightKey, attempt);
    activeAttempts.add(attempt);
    return attempt.promise;
  }

  async function runAttempt(attempt, { owner, targetUrl, accountHash, accountHint, mode, sessionKeyPresent, signal }) {
    const expectedOrigin = targetUrl.origin;
    const isSilent = mode === 'silent';
    const partition = partitionForAccount({ accountHash, accountHint, sessionKeyPresent });
    const authSession = electron.session.fromPartition(partition);

    let settled = false;
    let window = null;
    let webContents = null;
    let timeoutTimer = null;
    let probeTimer = null;
    let cdpAttached = false;
    let cdpMessageHandler = null;
    let hintInjected = false;

    const { promise, resolve } = Promise.withResolvers();

    const denyDownload = (event) => {
      event?.preventDefault?.();
    };

    const cleanup = () => {
      if (timeoutTimer !== null) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (probeTimer !== null) {
        clearInterval(probeTimer);
        probeTimer = null;
      }
      if (signal && onAbort) {
        signal.removeEventListener?.('abort', onAbort);
      }
      try {
        if (cdpAttached && webContents && !webContents.isDestroyed?.()) {
          if (cdpMessageHandler) {
            webContents.debugger?.removeListener?.('message', cdpMessageHandler);
          }
          if (webContents.debugger?.isAttached?.()) {
            webContents.debugger.detach();
          }
        }
      } catch {
        // Best-effort debugger detach.
      }
      cdpAttached = false;
      try {
        authSession.webRequest?.onBeforeRequest?.(null);
        authSession.removeListener?.('will-download', denyDownload);
      } catch {
        // Best-effort listener cleanup.
      }
      try {
        if (window && !window.isDestroyed?.()) {
          window.destroy();
        }
      } catch {
        // Window already destroyed.
      }
    };

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      onEvent({ type: 'finish', mode, ok: Boolean(outcome.ok), code: outcome.code ?? null });
      resolve(outcome);
    };

    attempt.cancel = () => finish({ ok: false, code: 'AUTH_CANCELLED' });

    const onAbort = () => finish({ ok: false, code: 'AUTH_CANCELLED' });
    if (signal) {
      signal.addEventListener?.('abort', onAbort, { once: true });
    }

    authSession.setPermissionRequestHandler?.((_contents, _permission, callback) => callback(false));
    authSession.setPermissionCheckHandler?.(() => false);
    authSession.setDevicePermissionHandler?.(() => false);
    authSession.on?.('will-download', denyDownload);

    authSession.webRequest?.onBeforeRequest?.(({ url: reqUrl, resourceType }, reply) => {
      if (resourceType === 'mainFrame' || resourceType === 'subFrame') {
        if (resourceType === 'subFrame' && reqUrl === 'about:blank') {
          reply({ cancel: false });
          return;
        }
        const parsed = parseWebTarget(reqUrl);
        const allowed = parsed !== null && parsed.origin === expectedOrigin;
        reply({ cancel: !allowed });
        return;
      }
      const parsed = parseRequestTarget(reqUrl);
      const local = parsed !== null && LOOPBACK_HOSTS.has(parsed.hostname);
      reply({ cancel: Boolean(local && parsed.origin !== expectedOrigin) });
    });

    const hasOwner = !isSilent && Boolean(owner && !owner.isDestroyed?.());
    window = new BrowserWindow({
      parent: hasOwner ? owner : undefined,
      modal: hasOwner && platform !== 'linux',
      width: 520,
      height: 660,
      minWidth: 420,
      minHeight: 480,
      show: !isSilent,
      title: TITLE,
      autoHideMenuBar: true,
      backgroundColor: themeBackgroundColor({ dark: Boolean(nativeTheme?.shouldUseDarkColors) }),
      webPreferences: {
        ...WEB_PREFERENCES_BASE,
        ...(isSilent ? { backgroundThrottling: false } : {}),
        session: authSession,
      },
    });
    attempt.window = window;

    if (typeof WebContentsView === 'function' && window.contentView?.addChildView) {
      const view = new WebContentsView({
        webPreferences: {
          ...WEB_PREFERENCES_BASE,
          ...(isSilent ? { backgroundThrottling: false } : {}),
          session: authSession,
        },
      });
      window.contentView.addChildView(view);
      const layoutView = () => {
        if (!window || window.isDestroyed?.()) return;
        const [width = 520, height = 660] = window.getContentSize?.() ?? [];
        view.setBounds?.({ x: 0, y: 0, width, height });
      };
      window.on?.("resize", layoutView);
      layoutView();
      webContents = view.webContents;
    } else {
      webContents = window.webContents;
    }

    webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));

    for (const eventName of ['will-frame-navigate', 'will-redirect']) {
      webContents.on?.(eventName, (event, nextUrl) => {
        if (event?.isMainFrame === false && (nextUrl ?? event?.url) === 'about:blank') return;
        const parsed = parseWebTarget(nextUrl ?? event?.url);
        if (parsed !== null && parsed.origin === expectedOrigin) return;
        event?.preventDefault?.();
      });
    }

    if (isSilent) {
      webContents.on?.('select-client-certificate', (event) => {
        event?.preventDefault?.();
        finish({ ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' });
      });
      webContents.on?.('login', (event) => {
        event?.preventDefault?.();
        finish({ ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' });
      });

      if (webContents.debugger && !webContents.debugger.isAttached?.()) {
        try {
          webContents.debugger.attach('1.3');
          cdpAttached = true;
          void Promise.resolve(webContents.debugger.sendCommand?.('Page.enable')).catch(() => {});
          cdpMessageHandler = (_event, method) => {
            if (method === 'Page.javascriptDialogOpening') {
              void Promise.resolve(
                webContents.debugger.sendCommand?.('Page.handleJavaScriptDialog', { accept: false }),
              ).catch(() => {});
              finish({ ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' });
            }
          };
          webContents.debugger.on?.('message', cdpMessageHandler);
        } catch {
          // Proceed without CDP if test stand-in omits debugger.
        }
      }

      timeoutTimer = setTimeout(() => {
        finish({ ok: false, code: 'AUTH_TIMEOUT' });
      }, silentTimeoutMs);
      timeoutTimer.unref?.();
    } else {
      webContents.on?.('before-input-event', (event, input) => {
        if (input?.type === 'keyDown' && input.key === 'Escape' && !input.isAutoRepeat && !input.isComposing) {
          event.preventDefault();
          finish({ ok: false, code: 'AUTH_CANCELLED' });
        }
      });
    }

    window.on?.('close', (event) => {
      event?.preventDefault?.();
      finish({ ok: false, code: 'AUTH_CANCELLED' });
    });
    window.on?.('closed', () => {
      finish({ ok: false, code: 'AUTH_CANCELLED' });
    });

    webContents.on?.('did-fail-load', (_event, code, _description, _failedUrl, isMainFrame) => {
      if (isMainFrame === false || code === -3) return;
      finish({ ok: false, code: 'AUTH_NETWORK_UNREACHABLE' });
    });
    webContents.on?.('render-process-gone', () => {
      finish({ ok: false, code: 'AUTH_RENDERER_GONE' });
    });

    let probing = false;
    const runProbe = async () => {
      if (settled || probing || !webContents || webContents.isDestroyed?.()) return;
      probing = true;
      try {
        const state = await webContents.executeJavaScript?.(DOM_PROBE_SCRIPT);
        if (settled || !state || typeof state !== 'object') return;
        const currentUrl = typeof state.href === 'string' && state.href !== '' ? state.href : (webContents.getURL?.() ?? '');
        const sid = extractSidFromUrl(currentUrl);

        if (isSilent && (state.smsVisible || state.loginFormVisible) && !state.mailReady) {
          finish({ ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' });
          return;
        }

        if (!isSilent && !hintInjected && accountHint && state.loginFormVisible) {
          hintInjected = true;
          const fillHintScript = `(() => {
            const input = document.querySelector('input[type="email"], input[name="uid"], input[name="username"], #uid');
            if (input && !input.value) {
              input.value = ${JSON.stringify(accountHint)};
              input.dispatchEvent(new Event('input', { bubbles: true }));
            }
          })();`;
          void Promise.resolve(webContents.executeJavaScript?.(fillHintScript)).catch(() => {});
        }

        if (sid !== '' && !state.smsVisible && state.mailReady) {
          const cookies = await Promise.resolve(authSession.cookies?.get?.({ url: currentUrl }) ?? []);
          const cookieString = formatCookies(cookies);
          const { auth, extractedAccount } = selectCoremailAuthPayload(state.authEntries, accountHint);
          finish({
            ok: true,
            sid,
            cookieString,
            auth,
            finalUrl: currentUrl,
            ...(extractedAccount ? { extractedAccount } : {}),
          });
        }
      } catch {
        // Ignore transient execution errors during navigation.
      } finally {
        probing = false;
      }
    };

    for (const navEvent of ['did-navigate', 'did-navigate-in-page', 'did-finish-load']) {
      webContents.on?.(navEvent, () => {
        void runProbe();
      });
    }

    probeTimer = setInterval(() => {
      void runProbe();
    }, probeIntervalMs);
    probeTimer.unref?.();

    onEvent({ type: 'opened', mode, origin: expectedOrigin });
    void Promise.resolve(webContents.loadURL?.(targetUrl.href)).catch((error) => {
      if (error?.code === 'ERR_ABORTED') return;
      finish({ ok: false, code: 'AUTH_NETWORK_UNREACHABLE' });
    });

    return promise;
  }

  function cancelAll() {
    for (const attempt of [...activeAttempts]) {
      attempt.cancel?.();
    }
  }

  return {
    open,
    runSilent: (opts) => open({ ...opts, mode: 'silent' }),
    runInteractive: (opts) => open({ ...opts, mode: 'interactive' }),
    cancelAll,
  };
}
