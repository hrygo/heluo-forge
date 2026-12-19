import { createHash } from 'node:crypto';

import { createAuthLayout, TOOLBAR_URL, toolbarStatus, WEB_PREFERENCES } from './auth-frame.mjs';
import { clientAreaOf, ownerWorkArea, windowBounds } from './iam-window-size.mjs';
import { parseRequestTarget, parseWebTarget } from './navigation.mjs';
import { themeBackgroundColor } from './window-chrome.mjs';

const TITLE = '企业邮箱登录';
const DEFAULT_SILENT_TIMEOUT_MS = 30_000;
const DEFAULT_PROBE_INTERVAL_MS = 250;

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
  const href = typeof location !== 'undefined' ? location.href : '';
  const smsSelectors = ['.sms-verify-wrap', '.j-wrap'];
  const smsVisible = smsSelectors.some((sel) => isVisible(document.querySelector(sel)))
    || /#verify(?:$|[|?&])/.test(href);
  const loginSelectors = ['#fakePassword', '#uid', 'input[type="password"]', '.login-form', '#loginForm'];
  const loginFormVisible = loginSelectors.some((sel) => isVisible(document.querySelector(sel)));
  const mailSelectors = ['#mailList', '.maillist-container', '.main-content'];
  const mailReady = mailSelectors.some((sel) => isVisible(document.querySelector(sel)))
    || (href.includes('sid=') && !/#verify(?:$|[|?&])/.test(href) && !smsVisible && !loginFormVisible);
  const authEntries = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('Coremail.auth.')) {
        authEntries.push({ key, value: localStorage.getItem(key) });
      }
    }
  } catch {}
  return {
    href,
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
  const windowSize = options.windowSize ?? null;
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
    const existing = inFlightByAccount.get(safeHash);
    if (existing) {
      if (existing.mode === mode) {
        if (mode === 'interactive' && existing.window && !existing.window.isDestroyed?.()) {
          if (existing.window.isMinimized?.()) existing.window.restore?.();
          existing.window.focus?.();
        }
        return existing.promise;
      }
      if (mode === 'silent' && existing.mode === 'interactive') {
        // An interactive login already owns this account partition; do not open a concurrent hidden window.
        return Promise.resolve({ ok: false, code: 'AUTH_INTERACTIVE_IN_PROGRESS' });
      }
      if (mode === 'interactive' && existing.mode === 'silent') {
        // Interactive login supersedes background silent renewal so both never race on the same partition.
        inFlightByAccount.delete(safeHash);
        existing.cancel?.();
      }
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
      if (inFlightByAccount.get(safeHash) === attempt) {
        inFlightByAccount.delete(safeHash);
      }
      activeAttempts.delete(attempt);
    });

    inFlightByAccount.set(safeHash, attempt);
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
    let trustChecked = false;
    let lastNormalSize = null;
    let shown = false;
    let layout = null;

    function rememberedSize() {
      try {
        return windowSize?.load?.() ?? null;
      } catch {
        return null;
      }
    }

    function rememberSize() {
      if (!window || window.isDestroyed?.() || !shown || isSilent) return;
      if (window.isMaximized?.() || window.isMinimized?.() || window.isFullScreen?.()) return;
      const size = window.getSize?.();
      if (Array.isArray(size) && size[0] > 0 && size[1] > 0) {
        lastNormalSize = { width: size[0], height: size[1] };
      }
    }

    function persistSize() {
      if (lastNormalSize === null) return;
      const size = lastNormalSize;
      lastNormalSize = null;
      try {
        windowSize?.save?.(size);
      } catch {
        // Store errors never fail login cleanup.
      }
    }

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
      persistSize();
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
    const backgroundColor = themeBackgroundColor({ dark: Boolean(nativeTheme?.shouldUseDarkColors) });
    if (isSilent) {
      window = new BrowserWindow({
        width: 520,
        height: 660,
        minWidth: 420,
        minHeight: 480,
        show: false,
        title: TITLE,
        autoHideMenuBar: true,
        backgroundColor,
        webPreferences: {
          ...WEB_PREFERENCES,
          backgroundThrottling: false,
          session: authSession,
        },
      });
    } else {
      const area = hasOwner ? (ownerWorkArea(electron, owner, platform) ?? clientAreaOf(owner)) : null;
      const bounds = windowBounds({ workArea: area, saved: rememberedSize() }) ?? {
        width: 1024,
        height: 720,
        minWidth: 480,
        minHeight: 540,
      };
      window = new BrowserWindow({
        parent: hasOwner ? owner : undefined,
        modal: false,
        resizable: true,
        show: false,
        title: TITLE,
        autoHideMenuBar: true,
        backgroundColor,
        width: bounds.width,
        height: bounds.height,
        minWidth: bounds.minWidth,
        minHeight: bounds.minHeight,
        ...(platform === 'linux' || bounds.x === undefined || bounds.y === undefined ? {} : { x: bounds.x, y: bounds.y }),
        webPreferences: WEB_PREFERENCES,
      });
    }
    attempt.window = window;
    if (!isSilent) {
      window.removeMenu?.();
      window.webContents?.on?.('before-input-event', (event, input) => {
        if (input?.type === 'keyDown' && input.key === 'Escape' && !input.isAutoRepeat && !input.isComposing) {
          event.preventDefault();
          finish({ ok: false, code: 'AUTH_CANCELLED' });
        }
      });
      window.webContents?.on?.('will-navigate', (event) => event?.preventDefault?.());
      window.webContents?.on?.('will-redirect', (event) => event?.preventDefault?.());
      window.webContents?.setWindowOpenHandler?.(() => ({ action: 'deny' }));
      window.webContents?.on?.('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (isMainFrame && url === `${TOOLBAR_URL}#cancel`) finish({ ok: false, code: 'AUTH_CANCELLED' });
      });
    }

    if (typeof WebContentsView === 'function' && window.contentView?.addChildView) {
      const view = new WebContentsView({
        webPreferences: {
          ...WEB_PREFERENCES,
          ...(isSilent ? { backgroundThrottling: false } : {}),
          session: authSession,
        },
      });
      window.contentView.addChildView(view);
      if (isSilent) {
        const layoutView = () => {
          if (!window || window.isDestroyed?.()) return;
          const [width = 520, height = 660] = window.getContentSize?.() ?? [];
          view.setBounds?.({ x: 0, y: 0, width, height });
        };
        window.on?.('resize', layoutView);
        layoutView();
      } else {
        layout = createAuthLayout({ modal: window, view, contents: view.webContents });
        window.on?.('resize', () => {
          rememberSize();
          layout();
        });
        layout();
      }
      webContents = view.webContents;
    } else {
      webContents = window.webContents;
    }

    if (!isSilent) {
      const presentToolbar = async () => {
        if (settled || !window || window.isDestroyed?.()) return;
        await toolbarStatus(
          window.webContents,
          TITLE,
          targetUrl.origin,
          { state: targetUrl.protocol === 'https:' ? 'https' : 'http', cancelText: '取消登录' },
        ).catch(() => {});
        if (!settled && !window.isDestroyed?.()) {
          window.show?.();
          shown = true;
          window.focus?.();
        }
      };
      if (typeof window.webContents?.loadURL === 'function') {
        void Promise.resolve(window.webContents.loadURL(TOOLBAR_URL)).then(presentToolbar, () => {
          if (!settled && !window.isDestroyed?.()) {
            window.show?.();
            shown = true;
            window.focus?.();
          }
        });
      } else {
        window.show?.();
        shown = true;
        window.focus?.();
      }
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
            const input = document.querySelector('#uid, input[name="uid"], input[type="email"], input[name="username"]');
            if (input && !input.value) {
              input.value = ${JSON.stringify(accountHint)};
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.dispatchEvent(new Event('change', { bubbles: true }));
              const pwd = document.querySelector('#fakePassword, input[type="password"]');
              if (pwd && typeof pwd.focus === 'function') pwd.focus();
            }
          })();`;
          void Promise.resolve(webContents.executeJavaScript?.(fillHintScript)).catch(() => {});
        }

        if (!isSilent && !trustChecked && state.smsVisible) {
          trustChecked = true;
          const checkTrustScript = `(() => {
            const box = document.querySelector('input.j-authorize-device');
            if (box && !box.checked) {
              const target = document.querySelector('label.authorize-device-wrap, .authorize-device-wrap i.checkbox') || box;
              target.click();
            }
          })();`;
          void Promise.resolve(webContents.executeJavaScript?.(checkTrustScript)).catch(() => {});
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
        if (layout && (navEvent === 'did-navigate' || navEvent === 'did-finish-load')) {
          layout.reset();
          layout();
        }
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
