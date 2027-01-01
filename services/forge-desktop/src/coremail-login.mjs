/**
 * Desktop shell isolated Coremail login window & silent renewal bridge
 * (`CORP-DSH-DESIGN-040K §4`).
 */
import { createAuthLayout, TOOLBAR_HEIGHT, toolbarStatus, TOOLBAR_URL, WEB_PREFERENCES } from './auth-frame.mjs';
import { COREMAIL_AUTH_CODES, isValidAccountHash } from './coremail-channel.mjs';
import {
  buildPrefillLockScript,
  evaluateCoremailCompletion,
  extractAuthHint,
  extractSid,
  extractSidFromCookies,
  formatCookieHeaderFromCookies,
  isAllowedRequestUrl,
  isSessionCookieName,
  LOGIN_STATE_PROBE_SCRIPT,
  partitionNameForAccount,
} from './coremail-login-rules.mjs';
import { DARK_BACKGROUND, LIGHT_BACKGROUND } from './window-chrome.mjs';

export {
  buildPrefillLockScript,
  evaluateCoremailCompletion,
  extractSid,
  LOGIN_STATE_PROBE_SCRIPT,
  partitionNameForAccount,
};

const TITLE = '企业邮箱登录';
const INTERACTIVE_TIMEOUT_MS = 300_000;
const SILENT_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 300;
const DEFAULT_STABILITY_POLLS = 2;
const FLUSH_STORE_TIMEOUT_MS = 1_500;

function safeUrlPathOnly(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? ''));
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return 'invalid';
  }
}

function sanitizeErrorName(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_]{1,48}$/u.test(value) ? value : 'Error';
}

function collectAllowedFrames(pageWc, allowedOrigin) {
  const frames = pageWc?.mainFrame?.framesInSubtree;
  if (Array.isArray(frames) && frames.length > 0) {
    const allowed = [];
    for (const frame of frames) {
      if (!frame || typeof frame.executeJavaScript !== 'function') continue;
      const frameUrl = typeof frame.url === 'string' && frame.url !== '' ? frame.url : '';
      const frameOrigin = typeof frame.origin === 'string' ? frame.origin : '';
      if (isAllowedRequestUrl(frameUrl, allowedOrigin) || (frameUrl === 'about:srcdoc' && frameOrigin === allowedOrigin)) {
        allowed.push({ frame, isSubframe: frame !== pageWc.mainFrame });
      }
    }
    if (allowed.length > 0) return allowed;
  }
  const topUrl = typeof pageWc?.getURL === 'function' ? pageWc.getURL() : '';
  if (typeof pageWc?.executeJavaScript === 'function' && isAllowedRequestUrl(topUrl, allowedOrigin)) {
    return [{ frame: pageWc, isSubframe: false }];
  }
  return [];
}

async function readOriginCookies(partitionSession, allowedOrigin, currentUrl = allowedOrigin) {
  if (typeof partitionSession?.cookies?.get !== 'function') {
    return { cookies: [], fallbackDomain: null };
  }
  let targetHost = '';
  try {
    targetHost = new URL(allowedOrigin).hostname.toLowerCase();
  } catch {
    return { cookies: [], fallbackDomain: null };
  }
  const merged = [];
  const seen = new Set();
  let fallbackDomain = null;
  const pushAll = (list, defaultDomain) => {
    if (!Array.isArray(list)) return;
    for (const c of list) {
      if (!c || typeof c !== 'object') continue;
      const dom = typeof c.domain === 'string' && c.domain.trim() !== '' ? c.domain : (defaultDomain ?? '');
      const key = `${c.name ?? ''}|${dom}|${c.path ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(dom && !c.domain ? { ...c, domain: dom } : c);
    }
  };
  // Query by domain first so cookies scoped to sub-paths (e.g. Path=/coremail) are never missed
  // even when Path=/ cookies (uid/saveUsername/face) are already present.
  const byDomain = await partitionSession.cookies.get({ domain: targetHost });
  pushAll(byDomain, null);
  const queryUrls = new Set([allowedOrigin]);
  if (typeof currentUrl === 'string' && isAllowedRequestUrl(currentUrl, allowedOrigin) && currentUrl !== 'about:blank') {
    queryUrls.add(currentUrl);
  }
  for (const url of queryUrls) {
    const byUrl = await partitionSession.cookies.get({ url });
    if (Array.isArray(byUrl) && byUrl.length > 0) {
      fallbackDomain = targetHost;
      pushAll(byUrl, targetHost);
    }
  }
  return { cookies: merged, fallbackDomain };
}

function cookieRemovalUrl(cookie, allowedOrigin) {
  let fallback;
  try {
    fallback = new URL(allowedOrigin);
  } catch {
    return null;
  }
  const scheme = cookie?.secure === false ? 'http:' : fallback.protocol;
  const host = typeof cookie?.domain === 'string' && cookie.domain.trim() !== ''
    ? cookie.domain.trim().replace(/^\.+/u, '')
    : fallback.hostname;
  const path = typeof cookie?.path === 'string' && cookie.path.startsWith('/')
    ? cookie.path
    : '/';
  return `${scheme}//${host}${path}`;
}

async function clearStaleSessionCookies(partitionSession, allowedOrigin) {
  if (typeof partitionSession?.cookies?.remove !== 'function') return { cleared: 0, errors: 0 };
  const { cookies, fallbackDomain } = await readOriginCookies(partitionSession, allowedOrigin);
  const nowEpochSecs = Math.floor(Date.now() / 1000);
  let targetHost = '';
  let isHttps = false;
  try {
    const parsed = new URL(allowedOrigin);
    targetHost = parsed.hostname.toLowerCase();
    isHttps = parsed.protocol === 'https:';
  } catch {
    return { cleared: 0, errors: 0 };
  }
  let cleared = 0;
  let errors = 0;
  const removedKeys = new Set();
  for (const cookie of cookies) {
    const name = typeof cookie?.name === 'string' ? cookie.name.trim() : '';
    if (!isSessionCookieName(name)) continue;
    const rawDomain = typeof cookie?.domain === 'string' && cookie.domain.trim() !== ''
      ? cookie.domain
      : (fallbackDomain ?? '');
    if (!rawDomain) continue;
    const normalizedDom = rawDomain.trim().replace(/^\.+/u, '').toLowerCase();
    if (targetHost !== normalizedDom && !targetHost.endsWith(`.${normalizedDom}`)) continue;
    if (cookie?.secure === true && !isHttps) continue;
    const exp = typeof cookie?.expirationDate === 'number' ? cookie.expirationDate : null;
    if (exp !== null && exp > 0 && exp <= nowEpochSecs) continue;
    const removalUrl = cookieRemovalUrl(cookie, allowedOrigin);
    if (!removalUrl) continue;
    const key = `${removalUrl}|${name}`;
    if (removedKeys.has(key)) continue;
    removedKeys.add(key);
    try {
      await partitionSession.cookies.remove(removalUrl, name);
      cleared += 1;
    } catch {
      errors += 1;
    }
  }
  return { cleared, errors };
}

async function flushCookieStore(partitionSession) {
  if (typeof partitionSession?.cookies?.flushStore !== 'function') return null;
  let timer = null;
  try {
    const timed = new Promise((resolve) => {
      timer = setTimeout(() => resolve('timeout'), FLUSH_STORE_TIMEOUT_MS);
      timer.unref?.();
    });
    const res = await Promise.race([
      Promise.resolve(partitionSession.cookies.flushStore()).then(() => 'ok'),
      timed,
    ]);
    return res === 'ok';
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeDomAcrossFrames(pageWc, allowedOrigin) {
  const frames = collectAllowedFrames(pageWc, allowedOrigin);
  if (frames.length === 0) return { domState: null, frameCount: 0 };
  let anyOk = false;
  let hasTwoFactor = false;
  let hasInbox = false;
  let hasLoginForm = false;
  let readyState = '';
  for (let i = 0; i < frames.length; i += 1) {
    const { frame, isSubframe } = frames[i];
    try {
      const state = await frame.executeJavaScript(LOGIN_STATE_PROBE_SCRIPT, true);
      if (!state || typeof state !== 'object') continue;
      anyOk = true;
      if (state.hasTwoFactor === true) hasTwoFactor = true;
      if (state.hasInbox === true) hasInbox = true;
      if (state.hasLoginForm === true) hasLoginForm = true;
      if (!isSubframe && typeof state.readyState === 'string') {
        readyState = state.readyState;
      }
    } catch {
      // Ignore transient frame detach during navigation.
    }
  }
  if (!anyOk) return { domState: null, frameCount: frames.length };
  return {
    domState: { hasTwoFactor, hasInbox, hasLoginForm, readyState },
    frameCount: frames.length,
  };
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
  stabilityPolls = DEFAULT_STABILITY_POLLS,
} = {}) {
  const activeByAccount = new Map(); // accountHash -> { mode, promise, abort }
  const requiredStabilityPolls = Number.isInteger(stabilityPolls) && stabilityPolls > 0
    ? stabilityPolls
    : DEFAULT_STABILITY_POLLS;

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
    let lastPrefillKey = '';
    let lastPollKey = '';
    let prefillInFlight = false;
    let stableCandidateSid = null;
    let stableCandidateCount = 0;
    const cleanups = [];

    const finish = (result, meta = {}) => {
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
      onEvent({
        type: 'coremail.auth.done',
        mode,
        ok: result.ok === true,
        code: result.code ?? null,
        ...(meta.flushOk !== undefined ? { flushOk: meta.flushOk } : {}),
        ...(meta.source ? { source: meta.source } : {}),
      });
      resolveOutcome(result);
    };

    const runPrefill = async (pageWc, trigger) => {
      if (settled || isSilent || prefillInFlight) return;
      prefillInFlight = true;
      try {
        const frames = collectAllowedFrames(pageWc, allowedOrigin);
        if (frames.length === 0) return;
        let matched = false;
        let locked = false;
        let valueUpdated = false;
        let trustChecked = false;
        let passwordFocused = false;
        let selector = null;
        let uidMode = null;
        let formHasPassword = false;
        let skippedTwoFactor = false;
        let invalidEmail = false;
        let hadError = false;
        let errorName = null;
        for (const { frame, isSubframe } of frames) {
          if (settled) return;
          try {
            const script = buildPrefillLockScript(canonicalEmail, { allowSubframe: isSubframe });
            const res = await frame.executeJavaScript(script, true);
            if (settled) return;
            if (res && typeof res === 'object') {
              if (res.matched === true) matched = true;
              if (res.locked === true) locked = true;
              if (res.valueUpdated === true) valueUpdated = true;
              if (res.trustChecked === true) trustChecked = true;
              if (res.passwordFocused === true) passwordFocused = true;
              if (!selector && typeof res.selector === 'string') selector = res.selector;
              if (!uidMode && (res.uidMode === 'local-part' || res.uidMode === 'full-email')) uidMode = res.uidMode;
              if (res.formHasPassword === true) formHasPassword = true;
              if (res.skippedTwoFactor === true) skippedTwoFactor = true;
              if (res.invalidEmail === true) invalidEmail = true;
              if (res.error === true) {
                hadError = true;
                if (!errorName) errorName = sanitizeErrorName(res.errorName);
              }
            }
          } catch (err) {
            if (settled) return;
            hadError = true;
            if (!errorName) errorName = sanitizeErrorName(err?.name);
          }
        }
        if (settled) return;
        const key = `${frames.length}|${matched}|${locked}|${trustChecked}|${selector ?? ''}|${uidMode ?? ''}|${formHasPassword}|${skippedTwoFactor}|${invalidEmail}|${hadError}|${errorName ?? ''}`;
        if (key !== lastPrefillKey || valueUpdated || passwordFocused) {
          lastPrefillKey = key;
          onEvent({
            type: 'coremail.auth.prefill',
            trigger,
            frameCount: frames.length,
            matched,
            locked,
            valueUpdated,
            trustChecked,
            passwordFocused,
            selector,
            uidMode,
            formHasPassword,
            skippedTwoFactor,
            ...(invalidEmail ? { invalidEmail: true } : {}),
            ...(hadError ? { error: true } : {}),
            errorName,
          });
        }
      } finally {
        prefillInFlight = false;
      }
    };

    onEvent({ type: 'coremail.auth.start', mode });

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
          barView.setBounds?.({ x: 0, y: 0, width: w, height: TOOLBAR_HEIGHT });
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

      const onDomReady = () => {
        void runPrefill(pageWc, 'dom-ready');
      };
      const onDidFinishLoad = () => {
        void runPrefill(pageWc, 'did-finish-load');
      };
      const onDidNavigateInPage = () => {
        void runPrefill(pageWc, 'did-navigate-in-page');
      };
      const onDidFailLoad = (_event, errorCode, _desc, _url, isMainFrame) => {
        if (isMainFrame !== false && errorCode !== -3) {
          finish({ ok: false, code: COREMAIL_AUTH_CODES.NETWORK_UNREACHABLE });
        }
      };
      pageWc?.on?.('dom-ready', onDomReady);
      pageWc?.on?.('did-finish-load', onDidFinishLoad);
      pageWc?.on?.('did-navigate-in-page', onDidNavigateInPage);
      pageWc?.on?.('did-fail-load', onDidFailLoad);
      cleanups.push(() => {
        pageWc?.removeListener?.('select-client-certificate', onSelectClientCert);
        pageWc?.removeListener?.('login', onHttpLogin);
        pageWc?.removeListener?.('certificate-error', onCertError);
        pageWc?.removeListener?.('dom-ready', onDomReady);
        pageWc?.removeListener?.('did-finish-load', onDidFinishLoad);
        pageWc?.removeListener?.('did-navigate-in-page', onDidNavigateInPage);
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

          const { domState, frameCount } = await probeDomAcrossFrames(pageWc, allowedOrigin);
          if (settled) return;

          const nowEpochSecs = Math.floor(Date.now() / 1000);
          let cookieRead = { cookies: [], fallbackDomain: null };
          try {
            cookieRead = await readOriginCookies(partitionSession, allowedOrigin, currentUrl);
          } catch {
            cookieRead = { cookies: [], fallbackDomain: null };
          }
          if (settled) return;

          const cookieOptions = { fallbackDomain: cookieRead.fallbackDomain };
          const evaluated = evaluateCoremailCompletion({
            url: currentUrl,
            allowedOrigin,
            domState,
            cookies: cookieRead.cookies,
            nowEpochSecs,
            cookieOptions,
          });

          const hasUrlSid = Boolean(extractSid(currentUrl));
          const hasCookieSid = Boolean(extractSidFromCookies(cookieRead.cookies, allowedOrigin, nowEpochSecs, cookieOptions));
          const originOk = evaluated.status !== 'origin_mismatch';
          const path = safeUrlPathOnly(currentUrl);
          const pollKey = [
            path,
            evaluated.status,
            originOk,
            hasUrlSid,
            hasCookieSid,
            cookieRead.cookies.length,
            Boolean(domState),
            domState?.hasTwoFactor === true,
            domState?.hasInbox === true,
            domState?.hasLoginForm === true,
            domState?.readyState ?? '',
            frameCount,
          ].join('|');
          if (pollKey !== lastPollKey) {
            lastPollKey = pollKey;
            onEvent({
              type: 'coremail.auth.poll',
              mode,
              path,
              status: evaluated.status,
              originOk,
              hasUrlSid,
              hasCookieSid,
              cookieCount: cookieRead.cookies.length,
              domOk: Boolean(domState),
              hasTwoFactor: domState?.hasTwoFactor === true,
              hasInbox: domState?.hasInbox === true,
              hasLoginForm: domState?.hasLoginForm === true,
              readyState: domState?.readyState ?? '',
              frameCount,
            });
          }

          if (evaluated.status === 'origin_mismatch') {
            finish({ ok: false, code: COREMAIL_AUTH_CODES.ORIGIN_MISMATCH });
            return;
          }
          if (isSilent && (evaluated.status === 'login_form' || evaluated.status === 'two_factor')) {
            finish({ ok: false, code: COREMAIL_AUTH_CODES.INTERACTIVE_REQUIRED });
            return;
          }

          // Retry prefill idempotently while DOM is known and outside inbox (including 2FA so device-trust ticks once).
          if (
            !isSilent &&
            domState !== null &&
            domState.hasInbox !== true &&
            (evaluated.status === 'login_form' || evaluated.status === 'pending' || evaluated.status === 'two_factor')
          ) {
            void runPrefill(pageWc, 'poll');
          }

          if (evaluated.status === 'authenticated') {
            if (evaluated.needsStability) {
              if (stableCandidateSid === evaluated.sid) {
                stableCandidateCount += 1;
              } else {
                stableCandidateSid = evaluated.sid;
                stableCandidateCount = 1;
              }
              if (stableCandidateCount < requiredStabilityPolls) {
                return;
              }
            } else {
              stableCandidateSid = null;
              stableCandidateCount = 0;
            }
            const cookieString = formatCookieHeaderFromCookies(
              cookieRead.cookies,
              allowedOrigin,
              nowEpochSecs,
              cookieOptions,
            );
            if (!cookieString) return;
            const flushOk = await flushCookieStore(partitionSession);
            if (settled) return;
            finish(
              {
                ok: true,
                sid: evaluated.sid,
                cookieString,
                auth: extractAuthHint(cookieString),
                finalUrl: evaluated.finalUrl,
              },
              { flushOk, source: evaluated.source },
            );
          } else {
            stableCandidateSid = null;
            stableCandidateCount = 0;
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
        .then(async () => {
          if (settled) return undefined;
          if (!isSilent) {
            const { cleared, errors } = await clearStaleSessionCookies(partitionSession, allowedOrigin);
            if (cleared > 0 || errors > 0) {
              onEvent({ type: 'coremail.auth.cookies-cleared', mode, cleared, errors });
            }
          }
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

  const clearInFlightByAccount = new Map();

  async function waitForClear(accountHash) {
    const pendingClear = clearInFlightByAccount.get(accountHash);
    if (pendingClear) {
      await pendingClear.catch(() => {});
    }
  }

  return {
    async authenticate({ mode, accountHash, canonicalEmail }) {
      const config = resolveConfig();
      if (!config) return { ok: false, code: COREMAIL_AUTH_CODES.UNAVAILABLE };

      await waitForClear(accountHash);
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
      if (!isValidAccountHash(accountHash)) {
        return;
      }
      const prev = clearInFlightByAccount.get(accountHash) ?? Promise.resolve();
      const run = prev.catch(() => {}).then(async () => {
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
      });
      clearInFlightByAccount.set(accountHash, run);
      try {
        await run;
      } finally {
        if (clearInFlightByAccount.get(accountHash) === run) {
          clearInFlightByAccount.delete(accountHash);
        }
      }
    },
  };
}
