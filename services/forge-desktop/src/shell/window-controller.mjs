/**
 * The window and its content view: opened at once on the shell's own status
 * page and moved to the workspace once it is served; the frameless chrome and
 * the theme followed; what the pages may load, open and ask of the system; and
 * the signals the status page sends — a retry, a reset, an update action, a
 * diagnosis.
 *
 * Assembled by `shell.mjs` with the Electron interface, the shell's state
 * (`context.mjs`) and a `bridge` to the other controllers; this controller
 * writes only the `ui` group of the state.
 */

import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { diagnosisRecord, externalOpenFailed, failureRecord, firstRunStopped, installerVerdict, readDiagnosisTarget, rendererCrashRecord, statusQuery } from '../diagnostic.mjs';
import { closeAction } from '../lifecycle.mjs';
import { consoleLevel } from '../log.mjs';
import { classifyTarget, DESKTOP_IAM_SIGN_IN_PATH, isAllowedCoremailDownload, isAllowedSubframeNavigation, isDesktopIamTarget, permissionAllowed } from '../navigation.mjs';
import { createRendererHealth } from '../renderer-health.mjs';
import { chromeInjectionCss, chromeInjectionScript, contentBounds, themeBackgroundColor, titleBarOverlayOptions, workspaceThemeSyncScript } from '../window-chrome.mjs';
import { TITLE, guidanceFor } from './messages.mjs';

/** The origin of an address, or null: an address itself can carry what the log must not. */
const originOf = (target) => {
  try {
    return new URL(String(target)).origin;
  } catch {
    return null;
  }
};

export function createWindowController({ electron, options, context, log, now, record, iamLogin, coremailConnect, timing, bridge }) {
  const { platform } = options;
  // The IAM connectivity probe is loaded when a diagnosis is first run.
  const probeIam = options.probeIam ?? (async (url) => (await import('../iam-probe.mjs')).probeIam(url));
  let appDarkTheme = null;

  function syncNativeThemeSource(source) {
    const nativeTheme = electron.nativeTheme;
    if (!nativeTheme || typeof nativeTheme !== 'object' || nativeTheme.themeSource === source) return;
    try {
      nativeTheme.themeSource = source;
    } catch {
      // Ignore read-only test doubles or environments without writable themeSource.
    }
  }

  function effectiveDarkTheme() {
    if (!context.ui.onStatusPage && appDarkTheme !== null) return appDarkTheme;
    return Boolean(electron.nativeTheme?.shouldUseDarkColors);
  }

  function applyWindowTheme(dark = effectiveDarkTheme()) {
    const window = context.ui.window;
    if (window === null || window.isDestroyed?.()) return;
    const nextBg = themeBackgroundColor({ dark });
    window.setBackgroundColor?.(nextBg);
    context.ui.content?.setBackgroundColor?.(nextBg);
    if (platform === 'win32') {
      window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark }));
    }
  }

  /** Validate that an in-page navigation URL belongs to the given shell-owned file. */
  function parseShellPageUrl(rawUrl, pagePath) {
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

  function replayStatusStep() {
    if (!context.ui.onStatusPage || context.ui.statusStep === null || context.lifecycle.quitting) return;
    void Promise.resolve(
      context.ui.content?.webContents.executeJavaScript?.(`window.__heluoSetStep?.(${context.ui.statusStep})`),
    ).catch(() => {});
  }

  function updateStatusStep(step) {
    const numeric = Number(step);
    context.ui.statusStep = Number.isFinite(numeric) ? numeric : null;
    replayStatusStep();
  }

  /** Keep hidden, minimized and background windows in place when a page loads. */
  function present({ requested = false } = {}) {
    const { window } = context.ui;
    if ((context.lifecycle.quitting && context.firstRun.firstRunInstall === null) || window === null || window.isDestroyed()) return;
    if (requested || !context.ui.windowPresented) {
      context.ui.windowPresented = true;
      timing.windowReady();
      window.show();
    } else if (!window.isVisible() || window.isMinimized() || !window.isFocused()) {
      return;
    }
    context.ui.content?.webContents.focus();
  }

  /**
   * The pending workspace-recovery state, cleared when the window changes what
   * it shows. Lives in `openWindow` scope; this hook is its only cleaner outside
   * a renderer ending. A reload-workspace status page KEEPS `recoveryUrl` (it is
   * the user's reload target, reachable only through the validated in-page
   * signal); every other status page drops it, along with any prompt a previous
   * page left behind. The forced-crash claim and an open prompt are always
   * dropped: their page is gone.
   */
  let clearPendingRecovery = () => {};

  /** The status page with what is known about the current state; nothing else is loaded before the workspace. */
  function showStatus(query, diagnosisTarget = null) {
    if (context.lifecycle.quitting) return;
    clearPendingRecovery(query?.action !== 'reload-workspace');
    context.ui.workspaceLoaded = false;
    context.update.updateNotice?.hide();
    void iamLogin.cancel();
    coremailConnect?.cancel();
    log.info('window.status', { state: query?.state, ...(query?.code === undefined ? {} : { code: query.code }) });
    context.ui.statusAction = query?.action ?? null;
    context.ui.statusQuery = query ?? null;
    context.ui.diagnosisTarget = diagnosisTarget;
    if (typeof options.statusPage !== 'string' || context.ui.window === null) return;
    context.ui.trustedOrigin = null;
    context.ui.onStatusPage = true;
    appDarkTheme = null;
    syncNativeThemeSource('system');
    context.ui.statusStep = query?.state === 'initializing' ? Number(query.step ?? 1) : null;
    applyWindowTheme();
    const nextQuery = {
      platform, ...query,
      ...(context.menu.tray === null && ['failed', 'waiting-iam'].includes(query.state) ? { tray: '0' } : {}),
      ...(diagnosisTarget !== null ? { diagnose: '1' } : {}),
    };
    const load = context.ui.content.webContents.loadFile(options.statusPage, { query: nextQuery });
    context.ui.statusLoad = load;
    // A later status page or the workspace may cancel this navigation.
    load.then(
      () => {
        if (context.ui.statusLoad !== load) return;
        replayStatusStep();
        bridge.pushUpdateProgress();
        present();
      },
      () => {
        if (context.ui.statusLoad !== load) return;
        log.warn('window.status-load-failed');
        present();
      },
    );
  }

  /**
   * A failure shown on the status page: the code, and with a first run that
   * stopped, the installer's own code, reason and remedy.
   *
   * The log entry is the account of whatever stopped the shell. While the
   * setup is what stopped it, that is the installer's account; once the
   * service exists, the service is what failed, and the entry is its record
   * with what the web profile printed. The page never carries that output:
   * it names the log.
   *
   * @param {string} [recordEntry] the log entry, when the failure has a record of its own
   *   (a renderer that ended after the workspace was in use is not a start that failed)
   * @returns {string} the code shown
   */
  function showFailure(error, action, recordEntry = undefined) {
    const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
    const verdict = code === 'FIRST_RUN_FAILED' ? installerVerdict(error?.details) : null;
    record(recordEntry ?? (context.workspace.runtime === null
      ? firstRunStopped({ at: now(), code, verdict, error })
      : failureRecord({ at: now(), code, message: error?.message, service: context.workspace.runtime.snapshot() })));
    // The entry above is the whole account; this is its place in time, and how
    // long the boot's finished stages took.
    log.error('shell.failure', {
      code,
      stage: context.workspace.runtime === null ? 'first-run' : 'workspace',
      ...(verdict === null ? {} : { installer: verdict.code }),
      ...(error?.message === undefined ? {} : { message: error.message }),
      ...(verdict?.timings === undefined ? {} : { timings: verdict.timings }),
    });
    timing.tell(code);
    const fallback = code === 'EXITED' && action === 'retry-workspace'
      ? '工作台连接已断开。请点「重试」。'
      : guidanceFor(code);
    // Only the installer that ran after package validation may identify the probe target.
    const diagnosisTarget = action === 'retry-setup' && verdict?.code === 'IAM_DISCOVERY_FAILED'
      ? readDiagnosisTarget({ reason: verdict.reason })
      : null;
    showStatus({
      ...statusQuery({ state: 'failed', code, verdict, fallback, log: options.diagnosticLog, action }),
      ...(code === 'PROFILE_INCOMPATIBLE' ? { retryable: '0' } : {}),
    }, diagnosisTarget);
    return code;
  }

  async function runDiagnosis(target) {
    const load = context.ui.statusLoad;
    if (load === null || context.ui.diagnosingLoad === load) return;
    context.ui.diagnosingLoad = load;
    try {
      const result = await probeIam(target.url);
      record(diagnosisRecord({ at: now(), result }));
      log.info('iam.diagnosis', { verdict: result?.verdict ?? null });
      if (context.ui.statusLoad === load && context.ui.onStatusPage && !context.lifecycle.quitting) {
        void Promise.resolve(
          context.ui.content?.webContents.executeJavaScript?.(`window.__heluoSetDiagnosis?.(${JSON.stringify(result)})`),
        ).catch(() => {});
      }
    } catch {
      // Unexpected probe errors must not disturb the shell's retry state.
    } finally {
      if (context.ui.diagnosingLoad === load) context.ui.diagnosingLoad = null;
    }
  }

  /** The content fills the window (integrated overlay controls sit above it). */
  function layoutContent() {
    const window = context.ui.window;
    if (window === null || context.ui.content === null) return;
    const [width, height] = window.getContentSize();
    const fullscreen = window.isFullScreen();
    context.ui.content.setBounds(contentBounds({ width, height, barHeight: context.ui.chrome.barHeight, fullscreen }));
    context.update.updateNotice?.resize();
  }

  function openWindow() {
    if (context.ui.window !== null) return;
    const chrome = context.ui.chrome;
    const workArea = electron.screen?.getPrimaryDisplay().workAreaSize;
    const width = Math.min(1280, workArea?.width ?? 1280);
    const height = Math.min(800, workArea?.height ?? 800);
    const window = new electron.BrowserWindow({
      ...chrome.window,
      width,
      height,
      minWidth: Math.min(chrome.window.minWidth, width),
      minHeight: Math.min(chrome.window.minHeight, height),
      title: TITLE,
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
    });
    context.ui.window = window;
    context.ui.windowPresented = false;
    // Hide Electron's default File/Edit/View/Window menu bar on Linux and Windows.
    if (platform !== 'darwin') window.setMenu?.(null);
    // Everything the user works in — the status page, the workspace — is this
    // view. It gets nothing from the shell: no Node, no preload, an isolated context.
    const content = new electron.WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
    content.setBackgroundColor?.(chrome.window.backgroundColor);
    context.ui.content = content;
    window.contentView.addChildView(content);
    layoutContent();
    function syncWindowsChromeState(overrides = {}) {
      const script = chromeInjectionScript({
        platform,
        fullscreen: overrides.fullscreen ?? window.isFullScreen(),
        maximized: overrides.maximized ?? (window.isMaximized?.() ?? false),
        focused: overrides.focused ?? (window.isFocused?.() ?? true),
      });
      if (script !== null) {
        void Promise.resolve(content.webContents.executeJavaScript?.(script)).catch(() => {});
      }
    }
    if (chrome.frameless) {
      const css = chromeInjectionCss({ platform });
      content.webContents.on('did-finish-load', () => {
        void Promise.resolve(content.webContents.insertCSS?.(css)).catch(() => {});
        syncWindowsChromeState();
      });
    }
    if (platform !== 'win32') {
      const themeScript = workspaceThemeSyncScript();
      content.webContents.on('did-finish-load', () => {
        if (context.ui.onStatusPage) return;
        void Promise.resolve(content.webContents.executeJavaScript?.(themeScript)).catch(() => {});
      });
    }
    if (typeof electron.nativeTheme?.on === 'function') {
      electron.nativeTheme.on('updated', () => {
        if (window.isDestroyed()) return;
        const dark = effectiveDarkTheme();
        log.debug('window.theme', { dark });
        applyWindowTheme(dark);
        bridge.refreshUpdateNotice();
      });
    }
    // Zero-preload local status-page self-heal signals: only accepted while on the shell's own local status file.
    content.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame || !context.ui.onStatusPage || context.lifecycle.quitting) return;
      const parsed = parseShellPageUrl(url, options.statusPage);
      if (parsed === null) return;
      const currentUpdatePage = parsed.searchParams.get('updateRevision') === String(context.update.updateRequiredRevision);
      if (parsed.hash === '#heluo-retry') {
        if (parsed.searchParams.has('updateRevision')) {
          if (context.ui.statusAction === 'retry-update' && currentUpdatePage && bridge.canRetryUpdate()) {
            void bridge.retryUpdateCheckAndDownload();
          }
        } else if ((context.ui.statusAction === 'retry-setup' || context.ui.statusAction === 'select-network-zone') && context.firstRun.pendingRetry) {
          void bridge.retryFirstRun();
        } else if (context.ui.statusAction === 'retry-workspace' && context.firstRun.pendingWorkspaceRetry) {
          void bridge.retryWorkspaceStart();
        }
      } else if (parsed.hash === '#heluo-network-zone-office' && context.ui.statusAction === 'select-network-zone' && context.firstRun.pendingNetworkZone) {
        void bridge.selectNetworkZoneAndRetry('office');
      } else if (parsed.hash === '#heluo-network-zone-dev' && context.ui.statusAction === 'select-network-zone' && context.firstRun.pendingNetworkZone) {
        void bridge.selectNetworkZoneAndRetry('dev');
      } else if (parsed.hash === '#heluo-reset-retry' && context.ui.statusAction === 'reset-setup' && context.firstRun.pendingProfileReset) {
        void bridge.resetAndRetryProfile();
      } else if (parsed.hash === '#heluo-apply-update' && context.ui.statusAction === 'apply-update' && currentUpdatePage
        && context.update.updateRequiredPhase !== 'opened') {
        void bridge.handleUpdateAction('primary', { expectedPrimary: context.update.updateRequiredPrimary });
      } else if (parsed.hash === '#heluo-exit-update' && context.ui.statusAction === 'apply-update' && currentUpdatePage
        && context.update.updateRequiredPhase === 'opened') {
        void bridge.handleUpdateAction('primary', { expectedPrimary: 'exit' });
      } else if (parsed.hash === '#heluo-locate-update' && context.ui.statusAction === 'apply-update' && currentUpdatePage) {
        void bridge.handleUpdateAction('locate');
      } else if (parsed.hash === '#heluo-reopen-update' && context.ui.statusAction === 'apply-update' && currentUpdatePage) {
        void bridge.handleUpdateAction('reopen');
      } else if (parsed.hash === '#heluo-reload-workspace' && context.ui.statusAction === 'reload-workspace') {
        // A user's reload is a fresh start for the crash count.
        workspaceHealth.reset();
        void bridge.reloadWorkspacePage({ href: context.ui.recoveryUrl, manual: true });
      } else if (parsed.hash === '#heluo-diagnose') {
        if (context.ui.diagnosisTarget !== null) {
          void runDiagnosis(context.ui.diagnosisTarget);
        }
      }
    });
    const stay = (event) => event.preventDefault();
    window.webContents.on('will-navigate', stay);
    window.webContents.on('will-redirect', stay);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const workspace = content.webContents;
    const setTimer = options.setTimer ?? setTimeout;
    const clearTimer = options.clearTimer ?? clearTimeout;
    const healthOptions = {
      maxAutoReloads: options.rendererMaxAutoReloads ?? 2,
      windowMs: options.rendererWindowMs ?? 60_000,
      backoffMs: options.rendererBackoffMs ?? [1_000, 3_000],
      unresponsiveGraceMs: options.rendererUnresponsiveGraceMs ?? 15_000,
      // Monotonic: a wall-clock step must not reorder the crashes in the window.
      now: options.rendererNow ?? (() => performance.now()),
      setTimer,
      clearTimer,
    };
    // The workspace and the status page keep separate counts: a status page that
    // ends while the shell recovers must not consume the workspace's attempts,
    // and the status page itself is reloaded at most once.
    const workspaceHealth = createRendererHealth({
      ...healthOptions,
      onUnresponsiveTimeout: () => { void handleUnresponsiveTimeout(); },
    });
    const statusHealth = createRendererHealth({
      ...healthOptions,
      maxAutoReloads: 1,
      backoffMs: [options.rendererStatusReloadDelayMs ?? 500],
      onUnresponsiveTimeout: () => {},
    });
    let reloadTimer = null;
    // A hung renderer cannot process a navigation; the next ending is the one
    // the user asked for, and is replaced at once instead of after a backoff.
    // The timer clears the flag if that ending never arrives.
    let crashForReload = false;
    let crashForReloadTimer = null;
    // The open unresponsive prompt, and a prompt that expired while the window
    // was unfocused: it is shown when the user returns.
    let unresponsivePrompt = null;
    let pendingUnresponsivePrompt = false;

    // Wired below once the reload helpers exist: a state change (status page or
    // workspace entry) drops everything a previous page left pending.
    clearPendingRecovery = (dropRecoveryUrl) => {
      if (reloadTimer !== null) {
        clearTimer(reloadTimer);
        reloadTimer = null;
      }
      crashForReload = false;
      if (crashForReloadTimer !== null) {
        clearTimer(crashForReloadTimer);
        crashForReloadTimer = null;
      }
      unresponsivePrompt = null;
      pendingUnresponsivePrompt = false;
      context.ui.recoveryPending = false;
      if (dropRecoveryUrl) context.ui.recoveryUrl = null;
    };

    /** The address the workspace page was on, only when it belongs to the trusted origin. */
    function workspaceRecoveryUrl() {
      const url = workspace.getURL?.() ?? '';
      const origin = context.ui.trustedOrigin;
      if (typeof url !== 'string' || url === '' || origin === null) return null;
      return classifyTarget(url, { origin }) === 'load' ? url : null;
    }

    function scheduleWorkspaceReload(decision) {
      if (reloadTimer !== null) clearTimer(reloadTimer);
      reloadTimer = setTimer(() => {
        reloadTimer = null;
        // Another state took the window while this reload waited: its own flow decides what is next.
        if (context.lifecycle.quitting || context.ui.onStatusPage) return;
        void bridge.reloadWorkspacePage({ href: context.ui.recoveryUrl });
      }, decision.delayMs);
      reloadTimer?.unref?.();
    }

    function handleWorkspaceGone(details) {
      const reason = details?.reason ?? null;
      const exitCode = Number.isInteger(details?.exitCode) ? details.exitCode : undefined;
      const forced = crashForReload;
      crashForReload = false;
      if (crashForReloadTimer !== null) {
        clearTimer(crashForReloadTimer);
        crashForReloadTimer = null;
      }
      // A page that ended is no longer waiting for an unresponsive prompt.
      unresponsivePrompt = null;
      pendingUnresponsivePrompt = false;
      const decision = workspaceHealth.onGone(details);
      if (decision.action === 'ignore') return;
      // A page load racing this ending sees the change and leaves recovery here.
      context.ui.rendererGoneSeq += 1;
      const crashedUrl = workspaceRecoveryUrl();
      if (crashedUrl !== null) context.ui.recoveryUrl = crashedUrl;
      // The page is no longer live: a power recovery or an update must not treat it as one.
      bridge.workspaceLeft();
      context.update.updateNotice?.hide();
      if (context.update.updateOperation || context.update.updateStopPending) {
        // The update flow owns the window now; the recovery waits for it to end.
        context.ui.recoveryPending = true;
        log.warn('renderer.recovery-skipped', { reason, exitCode: exitCode ?? null, cause: 'update' });
        return;
      }
      context.ui.recoveryPending = false;
      if (forced) {
        // The user asked for the hung page to be replaced; the ending it caused is that reload.
        log.info('renderer.reload', {
          code: decision.code, reason, exitCode: exitCode ?? null, attempt: decision.attempt, delayMs: 0,
        });
        void bridge.reloadWorkspacePage({ href: context.ui.recoveryUrl, manual: true });
        return;
      }
      if (decision.action === 'reload') {
        log.info('renderer.reload', {
          code: decision.code, reason, exitCode: exitCode ?? null, attempt: decision.attempt, delayMs: decision.delayMs,
        });
        scheduleWorkspaceReload(decision);
        return;
      }
      log.error('renderer.crash-loop', { code: decision.code, reason, exitCode: exitCode ?? null, attempt: decision.attempt });
      showFailure(
        { code: decision.code, message: `renderer ${reason ?? 'gone'} after ${decision.attempt} crashes` },
        'reload-workspace',
        rendererCrashRecord({ at: now(), code: decision.code, reason, exitCode, origin: context.ui.trustedOrigin }),
      );
    }

    function handleStatusGone(details) {
      const reason = details?.reason ?? null;
      const exitCode = Number.isInteger(details?.exitCode) ? details.exitCode : undefined;
      const decision = statusHealth.onGone(details);
      if (decision.action === 'ignore') return;
      if (decision.action === 'reload') {
        log.warn('renderer.status-reload', {
          code: decision.code, reason, exitCode: exitCode ?? null, attempt: decision.attempt, delayMs: decision.delayMs,
        });
        const timer = setTimer(() => {
          if (context.lifecycle.quitting || window.isDestroyed() || !context.ui.onStatusPage) return;
          // The same query: a failed setup or update must keep its account.
          showStatus(context.ui.statusQuery ?? { state: 'starting' }, context.ui.diagnosisTarget);
          log.info('renderer.status-reloaded', { code: decision.code });
        }, decision.delayMs);
        timer?.unref?.();
        return;
      }
      log.error('renderer.status-crash-loop', { code: decision.code, reason, exitCode: exitCode ?? null, attempt: decision.attempt });
    }

    async function handleUnresponsiveTimeout({ foreground = false } = {}) {
      if (context.lifecycle.quitting || context.ui.onStatusPage || !context.ui.workspaceLoaded || window.isDestroyed()) return;
      // One prompt at a time; a second expiry belongs to the dialog already open.
      if (unresponsivePrompt !== null) return;
      if (!foreground && !window.isFocused()) {
        // The user is elsewhere: keep the prompt for the moment the window comes back.
        pendingUnresponsivePrompt = true;
        log.info('renderer.unresponsive-pending', { graceMs: options.rendererUnresponsiveGraceMs ?? 15_000 });
        return;
      }
      pendingUnresponsivePrompt = false;
      const prompt = { recovered: false };
      unresponsivePrompt = prompt;
      log.warn('renderer.unresponsive-timeout', { graceMs: options.rendererUnresponsiveGraceMs ?? 15_000 });
      let response;
      try {
        ({ response } = await electron.dialog.showMessageBox(window, {
          type: 'warning',
          title: TITLE,
          message: '工作台页面暂时没有响应',
          detail: '可以继续等待，或重新加载工作台页面。重新加载不会停止正在运行的任务。',
          buttons: ['继续等待', '重新加载工作台'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        }));
      } catch {
        if (unresponsivePrompt === prompt) unresponsivePrompt = null;
        log.warn('renderer.unresponsive-dialog-failed');
        return;
      }
      // The page may have ended while the dialog was open; that ending owns recovery.
      if (unresponsivePrompt !== prompt) return;
      unresponsivePrompt = null;
      if (context.lifecycle.quitting || context.ui.onStatusPage || !context.ui.workspaceLoaded) return;
      // The page answered while the prompt was open: neither choice applies to it now.
      if (prompt.recovered) {
        log.info('renderer.unresponsive-recovered');
        return;
      }
      if (response === 1) {
        if (context.firstRun.retrying || context.update.updateOperation || context.update.updateStopPending) {
          // A start or an update owns the window; its flow decides what comes next.
          log.warn('renderer.unresponsive-reload-skipped', {
            cause: context.firstRun.retrying ? 'workspace-starting' : 'update',
          });
          return;
        }
        workspaceHealth.reset();
        log.info('renderer.unresponsive-reload');
        // A hung renderer does not process the next navigation. Crash it first, so
        // the reload this asks for can start a live renderer; the ending is then
        // replaced at once by the handler above. If no ending follows within the
        // wait, the ask must not be dropped silently: fall back to a plain page
        // reload and re-arm the unresponsive wait, so the page is never left hung
        // with no prompt and no watchdog.
        if (typeof workspace.forcefullyCrashRenderer === 'function') {
          crashForReload = true;
          if (crashForReloadTimer !== null) clearTimer(crashForReloadTimer);
          crashForReloadTimer = setTimer(() => {
            const wasClaimed = crashForReload;
            crashForReload = false;
            crashForReloadTimer = null;
            if (!wasClaimed || context.lifecycle.quitting || context.ui.onStatusPage
                || !context.ui.workspaceLoaded || window.isDestroyed()) return;
            if (context.firstRun.retrying || context.update.updateOperation || context.update.updateStopPending) {
              log.warn('renderer.unresponsive-reload-skipped', {
                cause: context.firstRun.retrying ? 'workspace-starting' : 'update',
              });
              return;
            }
            log.warn('renderer.unresponsive-reload-timeout');
            void bridge.reloadWorkspacePage({ href: context.ui.recoveryUrl ?? workspaceRecoveryUrl(), manual: true })
              .then((reloaded) => {
                if (reloaded === false) workspaceHealth.waitAgain();
              })
              .catch(() => workspaceHealth.waitAgain());
          }, options.rendererForcedCrashWaitMs ?? 5_000);
          crashForReloadTimer?.unref?.();
          try {
            workspace.forcefullyCrashRenderer();
            return;
          } catch {
            crashForReload = false;
            if (crashForReloadTimer !== null) {
              clearTimer(crashForReloadTimer);
              crashForReloadTimer = null;
            }
          }
        }
        void bridge.reloadWorkspacePage({ href: context.ui.recoveryUrl ?? workspaceRecoveryUrl(), manual: true });
      } else {
        log.info('renderer.unresponsive-wait');
        workspaceHealth.waitAgain();
      }
    }

    // What a page reports wrong is the log's, from warning up; its ordinary output is not.
    const page = () => (context.ui.onStatusPage ? 'status' : 'workspace');
    workspace.on('console-message', (details, legacyLevel, legacyMessage) => {
      const text = details?.message ?? legacyMessage;
      if (!context.ui.onStatusPage && (text === '__heluo_theme__:dark' || text === '__heluo_theme__:light' || text === '__heluo_theme__:system')) {
        if (text === '__heluo_theme__:system') {
          appDarkTheme = null;
          syncNativeThemeSource('system');
          applyWindowTheme(effectiveDarkTheme());
          return;
        }
        const nextDark = text === '__heluo_theme__:dark';
        const osDark = Boolean(electron.nativeTheme?.shouldUseDarkColors);
        if (nextDark !== osDark || appDarkTheme !== null) {
          syncNativeThemeSource(nextDark ? 'dark' : 'light');
        }
        if (appDarkTheme !== nextDark) {
          appDarkTheme = nextDark;
          applyWindowTheme(nextDark);
        }
        return;
      }
      const level = consoleLevel(details, legacyLevel);
      if (level !== null && typeof text === 'string') log[level]('renderer.console', { page: page(), text });
    });
    workspace.on('render-process-gone', (_event, details) => {
      coremailConnect?.cancel();
      const which = page();
      log.error('renderer.gone', { page: which, reason: details?.reason ?? null, exitCode: details?.exitCode ?? null });
      if (context.lifecycle.quitting) return;
      if (which === 'status') handleStatusGone(details);
      else handleWorkspaceGone(details);
    });
    workspace.on('unresponsive', () => {
      if (context.lifecycle.quitting || context.ui.onStatusPage || !context.ui.workspaceLoaded || window.isDestroyed()) return;
      // The wait is armed even in the background; the prompt itself waits for focus.
      if (workspaceHealth.onUnresponsive()) {
        log.warn('renderer.unresponsive', {
          graceMs: options.rendererUnresponsiveGraceMs ?? 15_000, focused: window.isFocused(),
        });
      }
    });
    workspace.on('responsive', () => {
      // A recovery while the prompt is open makes both of its choices stale.
      const hadPrompt = unresponsivePrompt !== null;
      if (hadPrompt) unresponsivePrompt.recovered = true;
      pendingUnresponsivePrompt = false;
      const waiting = workspaceHealth.onResponsive();
      if (waiting || hadPrompt) log.info('renderer.responsive');
    });
    // The one shortcut the shell owns: the update notice, where there is one to open.
    workspace.on('before-input-event', (event, input) => {
      if (!context.ui.workspaceLoaded || context.update.updateForce || context.update.updateNoticeUnavailable || !options.updatePage) return;
      if (input.type !== 'keyDown' || input.isAutoRepeat || !input.alt || !(platform === 'darwin' ? input.meta : input.control)
        || (input.code !== 'KeyU' && input.key?.toLowerCase() !== 'u') || bridge.updateModel() === null) return;
      event.preventDefault();
      bridge.revealUpdateNotice();
    });
    workspace.on('will-frame-navigate', (event) => {
      if (isDesktopIamTarget(event.url)) {
        event.preventDefault();
        const origin = context.ui.trustedOrigin;
        if (context.lifecycle.quitting || context.update.updateFeedback?.phase === 'installing' || context.update.updateStopPending
            || context.ui.onStatusPage || origin === null
            || event.url !== `${origin}${DESKTOP_IAM_SIGN_IN_PATH}` || event.isMainFrame !== true
            || !event.frame || event.frame !== workspace.mainFrame || event.initiator !== event.frame
            || classifyTarget(event.initiator.url, { origin }) !== 'load') return;
        iamLogin.open({ owner: window, workspace, origin, displayName: context.ui.iamDisplayName ?? undefined });
        return;
      }
      if (event.isMainFrame === false) {
        const targetUrl = event.url;
        if (!isAllowedSubframeNavigation(targetUrl, { origin: context.ui.trustedOrigin })) {
          event.preventDefault();
          log.warn('navigation.subframe-blocked', { origin: originOf(targetUrl) });
        }
      }
    });
    workspace.on('destroyed', () => {
      void iamLogin.cancel();
      coremailConnect?.cancel();
    });
    workspace.on('did-start-navigation', (event) => {
      if (event.isMainFrame && !event.isSameDocument
          && classifyTarget(event.url, { origin: context.ui.trustedOrigin }) === 'load') coremailConnect?.cancel();
    });
    const canOpenCoremail = (origin) => origin !== null && context.ui.trustedOrigin === origin
      && context.ui.workspaceLoaded && !context.ui.onStatusPage && !context.lifecycle.quitting
      && !window.isDestroyed() && !workspace.isDestroyed()
      && context.update.updateFeedback?.phase !== 'installing' && !context.update.updateStopPending
      && originOf(workspace.getURL()) === origin;
    // The local web profile loads in this view. Managed Coremail connect
    // opens in an isolated desktop modal, ordinary external links go to
    // the system browser, and legacy IAM authorization links are blocked.
    const guard = (target) => {
      const origin = context.ui.trustedOrigin;
      const action = classifyTarget(target, { origin: origin ?? undefined });
      if (action === 'coremail-connect') {
        if (canOpenCoremail(origin)) {
          coremailConnect?.open({ owner: window, url: target, workspace: {
            origin, session: workspace.session, isCurrent: () => canOpenCoremail(origin) && !workspace.isLoadingMainFrame?.(),
          } });
        }
      } else if (action === 'external') {
        // The origin is the log's; the address may carry a one-time code.
        const externalOrigin = originOf(target);
        log.info('external.open', { origin: externalOrigin });
        const logOpenFailure = (error) => {
          record(externalOpenFailed({ at: now(), target, error }));
          log.warn('external.open-failed', { origin: externalOrigin, ...(typeof error?.code === 'string' ? { code: error.code } : {}) });
        };
        try {
          void Promise.resolve(electron.shell.openExternal(target)).catch(logOpenFailure);
        } catch (error) {
          logOpenFailure(error);
        }
      }
      return action;
    };
    const refuse = (event, url) => {
      if (guard(url) !== 'load') event.preventDefault();
    };
    content.webContents.on('will-navigate', refuse);
    // A redirect comes from a server, not from something done on the user's
    // behalf: it is stopped, and nothing is opened in its place.
    content.webContents.on('will-redirect', (event, url) => {
      if (classifyTarget(url, { origin: context.ui.trustedOrigin ?? undefined }) !== 'load') event.preventDefault();
    });
    workspace.setWindowOpenHandler(({ url, postBody }) => {
      const action = guard(url);
      if (action === 'load' && postBody == null && context.ui.workspaceLoaded && !context.ui.onStatusPage
          && !context.lifecycle.quitting && context.update.updateFeedback?.phase !== 'installing' && !context.update.updateStopPending) {
        // Reuse the workbench view and its session for same-origin links.
        void workspace.loadURL(url).catch((error) => {
          if (error?.code !== 'ERR_ABORTED') {
            log.warn('workspace.link-open-failed', { ...(typeof error?.code === 'string' ? { code: error.code } : {}) });
          }
        });
      }
      return { action: 'deny' };
    });
    const isTrustedClipboardPage = (url) => context.ui.onStatusPage
      ? parseShellPageUrl(url, options.statusPage) !== null
      : context.ui.workspaceLoaded && classifyTarget(url, { origin: context.ui.trustedOrigin }) === 'load';
    const allowsPermission = (contents, permission, details) => contents === workspace
      && !context.lifecycle.quitting
      && permissionAllowed(permission, details, isTrustedClipboardPage, { trustedOrigin: context.ui.trustedOrigin });
    electron.session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(allowsPermission(contents, permission, details));
    });
    electron.session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
      return allowsPermission(contents, permission, details);
    });
    const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
    const downloadSession = workspace.session ?? electron.session.defaultSession;
    downloadSession?.on?.('will-download', (event, item, webContents) => {
      if (webContents && webContents !== workspace) return;
      const downloadUrl = item?.getURL?.() ?? '';
      const origin = context.ui.trustedOrigin;
      if (!context.ui.workspaceLoaded || context.lifecycle.quitting || !isAllowedCoremailDownload(downloadUrl, { trustedOrigin: origin })) {
        event?.preventDefault?.();
        item?.cancel?.();
        log.warn('download.blocked', { origin: originOf(downloadUrl) });
        return;
      }
      const totalBytes = Number(item?.getTotalBytes?.() ?? 0);
      if (totalBytes > MAX_DOWNLOAD_BYTES) {
        event?.preventDefault?.();
        item?.cancel?.();
        log.warn('download.size-exceeded', { totalBytes, limit: MAX_DOWNLOAD_BYTES });
        return;
      }
      item?.on?.('updated', () => {
        const receivedBytes = Number(item?.getReceivedBytes?.() ?? 0);
        const updatedTotal = Number(item?.getTotalBytes?.() ?? 0);
        if (receivedBytes > MAX_DOWNLOAD_BYTES || updatedTotal > MAX_DOWNLOAD_BYTES) {
          item?.cancel?.();
          log.warn('download.size-exceeded', { receivedBytes, totalBytes: updatedTotal, limit: MAX_DOWNLOAD_BYTES });
        }
      });
    });
    window.on('close', (event) => {
      void iamLogin.cancel();
      coremailConnect?.cancel();
      const action = closeAction({ platform, trayAttached: context.menu.tray !== null });
      if (context.firstRun.firstRunInstall === null && context.lifecycle.quitting) return;
      event.preventDefault();
      log.info('window.close', { action });
      // With no tray, the first close requests quit without destroying the finishing window.
      if (action === 'quit' && !context.lifecycle.quitting) void bridge.quit({ reason: 'close' });
      else window.hide();
    });
    window.on('resize', layoutContent);
    window.on('focus', () => {
      syncWindowsChromeState({ focused: true });
      content.webContents.focus();
      if (pendingUnresponsivePrompt) {
        pendingUnresponsivePrompt = false;
        void handleUnresponsiveTimeout({ foreground: true });
      }
      if (context.update.updateForce && context.update.updateRequiredPhase === 'pending' && bridge.updateModel()?.phase !== 'pending') {
        bridge.updatePresentation();
        return;
      }
      bridge.refreshUpdateNotice({ allowAutomatic: true });
    });
    window.on('blur', () => syncWindowsChromeState({ focused: false }));
    window.on('hide', () => context.update.updateNotice?.hide());
    window.on('closed', () => {
      if (reloadTimer !== null) {
        clearTimer(reloadTimer);
        reloadTimer = null;
      }
      if (crashForReloadTimer !== null) {
        clearTimer(crashForReloadTimer);
        crashForReloadTimer = null;
      }
      crashForReload = false;
      unresponsivePrompt = null;
      pendingUnresponsivePrompt = false;
      context.ui.recoveryPending = false;
      // The deferred address may carry the launch token; a closed window keeps nothing.
      context.ui.recoveryUrl = null;
      workspaceHealth.dispose();
      statusHealth.dispose();
      context.update.updateNotice?.close();
    });
    const fullScreenChanged = () => {
      const fullscreen = window.isFullScreen();
      log.debug('window.fullscreen', { on: fullscreen });
      layoutContent();
      syncWindowsChromeState({ fullscreen });
    };
    window.on('enter-full-screen', fullScreenChanged);
    window.on('leave-full-screen', fullScreenChanged);
    window.on('maximize', () => syncWindowsChromeState({ maximized: true }));
    window.on('unmaximize', () => syncWindowsChromeState({ maximized: false }));
    return window;
  }

  function reveal() {
    if ((context.lifecycle.quitting && context.firstRun.firstRunInstall === null) || context.ui.window === null || context.ui.window.isDestroyed()) return;
    const minimized = context.ui.window.isMinimized();
    if (minimized) context.ui.window.restore();
    log.debug('window.reveal', { minimized });
    present({ requested: true });
    context.ui.window.focus();
  }

  /** The package names the sign-in toolbar's platform; a name already known is kept. */
  function setIamDisplayName(name) {
    context.ui.iamDisplayName ??= name;
  }

  /** The package allows one HTTP origin for the sign-in; an origin already known is kept. */
  function allowHttpOrigin(origin) {
    context.ui.allowedHttpOrigin ??= origin;
  }

  /** The workspace is served: the view trusts its origin and is no longer on the status page. */
  function enterWorkspace(origin) {
    // A healthy entry supersedes any prompt a previous page left pending.
    clearPendingRecovery(true);
    context.ui.trustedOrigin = origin;
    context.ui.onStatusPage = false;
    context.ui.statusAction = null;
    context.ui.statusLoad = null;
    context.ui.statusStep = null;
    context.ui.statusQuery = null;
    context.ui.recoveryUrl = null;
    context.ui.recoveryPending = false;
  }

  /** The first workspace page has loaded: from here on the window shows the workspace. */
  function workspacePageLoaded() {
    context.ui.workspaceLoaded = true;
    context.ui.recoveryUrl = null;
  }

  /** The workspace service is being recovered after sleep: the page is no longer live. */
  function workspaceLeft() {
    context.ui.workspaceLoaded = false;
    coremailConnect?.cancel();
  }

  /** An update flow ended without leaving: a crash it deferred is recovered now. */
  function resumeRendererRecovery() {
    if (!context.ui.recoveryPending || context.lifecycle.quitting
        || context.update.updateOperation || context.update.updateStopPending) return;
    context.ui.recoveryPending = false;
    // An update page owns the window; its own flow decides what comes next, and
    // the deferred address (which may carry the launch token) is dropped with it.
    if (context.ui.onStatusPage) {
      context.ui.recoveryPending = false;
      context.ui.recoveryUrl = null;
      return;
    }
    log.info('renderer.recovery-resumed');
    void bridge.reloadWorkspacePage({ href: context.ui.recoveryUrl, manual: true });
  }

  return {
    openWindow, present, reveal, showStatus, showFailure, updateStatusStep, setIamDisplayName,
    allowHttpOrigin, enterWorkspace, workspacePageLoaded, workspaceLeft, resumeRendererRecovery,
  };
}
