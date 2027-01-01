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

import { release as osRelease } from 'node:os';
import { join } from 'node:path';

import { createDisplayCapture } from '../display-capture.mjs';
import { diagnosisRecord, externalOpenFailed, failureRecord, firstRunStopped, installerVerdict, readDiagnosisTarget, rendererCrashRecord, statusQuery } from '../diagnostic.mjs';
import { closeAction } from '../lifecycle.mjs';
import { consoleLevel } from '../log.mjs';
import { classifyTarget, DESKTOP_IAM_SIGN_IN_PATH, displayCaptureAllowed, fullscreenAllowed, isDesktopIamTarget, MEETING_POPOUT_FRAME_NAME, meetingPopoutAllowed, parseShellPageUrl, permissionAllowed } from '../navigation.mjs';
import { crashEvent } from '../telemetry/crash.mjs';
import { createRendererHealth } from '../renderer-health.mjs';
import { summarizeUserPluginsForLog } from '../user-plugins.mjs';
import { WINDOW_STATE_DEFAULT, createWindowStateStore, isWindowVisible, resolveInitialBounds } from '../window-state.mjs';
import { chromeInjectionCss, chromeInjectionScript, contentBounds, themeBackgroundColor, titleBarOverlayOptions, workspaceDesktopBridgeScript, workspaceThemeSyncScript } from '../window-chrome.mjs';
import { TITLE, guidanceFor, upgradeStateGuidance, workspaceConfigGuidance } from './messages.mjs';

/** The origin of an address, or null: an address itself can carry what the log must not. */
const originOf = (target) => {
  try {
    const parsed = new URL(String(target));
    return parsed.origin === 'null' ? null : parsed.origin;
  } catch {
    return null;
  }
};

/** How long a burst of move/resize events waits before the geometry is written. */
const WINDOW_STATE_DEBOUNCE_MS = 300;
/** Main-process ceiling for deferred workspace handoff if the status renderer stops responding. */
const WORKSPACE_HANDOFF_CEILING_MS = 35_000;

export function createWindowController({ electron, options, context, log, now, record, iamLogin, coremailLogin, environment, probeIam, timing, bridge }) {
  const { platform } = options;
  const probe = probeIam ?? (async (url) => (await import('../iam-probe.mjs')).probeIam(url));
  // The main window's geometry is remembered across restarts in the user data
  // directory beside the other shell records; a missing or unreadable record
  // is no memory, and a write that fails changes nothing about the window.
  const userDataPath = typeof electron.app?.getPath === 'function' ? electron.app.getPath('userData') : '';
  const windowStateStore = createWindowStateStore({
    path: options.windowStatePath ?? (typeof userDataPath === 'string' && userDataPath !== ''
      ? join(userDataPath, 'window-state.json')
      : ''),
    onError: (code) => log.warn('window.state-error', { code }),
  });
  // The normal geometry to persist. It starts from the saved record when one
  // exists, so a start-up fallback or clamp is not written over the user's
  // preference until they really move or resize the window.
  let lastNormalBounds = null;
  // Whether the geometry changed since the last write.
  let windowStateDirty = false;
  // The maximized flag last written (or loaded), so a start-up restore is not
  // mistaken for a user toggle.
  let persistedMaximized = false;
  let windowStateTimer = null;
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

  function runStatusScript(code) {
    const wc = context.ui.content?.webContents;
    if (!wc || wc.isDestroyed?.() || typeof wc.executeJavaScript !== 'function') {
      return Promise.resolve(undefined);
    }
    return Promise.resolve().then(() => wc.executeJavaScript(code));
  }

  function replayStatusStep() {
    if (!context.ui.onStatusPage || context.ui.statusStep === null || context.lifecycle.quitting) return;
    void runStatusScript(`window.__heluoSetStep?.(${context.ui.statusStep})`).catch(() => {});
  }

  function updateStatusStep(step) {
    const numeric = Number(step);
    context.ui.statusStep = Number.isFinite(numeric) ? numeric : null;
    replayStatusStep();
  }

  function replayStatusStage() {
    if (!context.ui.onStatusPage || context.ui.statusDetail === null || context.lifecycle.quitting) return;
    void runStatusScript(`window.__heluoSetSetupStage?.(${JSON.stringify(context.ui.statusDetail)})`).catch(() => {});
  }

  function updateStatusStage(stage) {
    if (typeof stage !== 'string' || !/^[a-z0-9-]{1,32}$/u.test(stage)) return;
    context.ui.statusDetail = stage;
    replayStatusStage();
  }

  /** Keep hidden, minimized and background windows in place when a page loads. */
  function present({ requested = false } = {}) {
    const { window } = context.ui;
    if ((context.lifecycle.quitting && context.firstRun.firstRunInstall === null) || window === null || window.isDestroyed()) return;
    if (requested) bridge.clearStartHidden?.();
    if (context.nativeUx.startHidden && !requested) return;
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
  // The screen capture in flight, if any, ends the moment the page that asked for it goes
  // (`display-capture.mjs`); wired in `openWindow`, where the workspace and its session are.
  let cancelDisplayCapture = () => {};
  let disposeDisplayCapture = () => {};
  // Single controlled meeting popout window opened from the loaded workspace.
  let meetingPopout = null;
  function closeMeetingPopout() {
    const child = meetingPopout;
    meetingPopout = null;
    if (child && !child.isDestroyed?.()) child.close?.();
  }
  // Held only while the user is actively playing the optional first-run mini-game
  // on a visible status page; never exposed on context or sent to the page.
  let pendingWorkspaceHandoff = null;
  let pendingHandoffTimer = null;
  let statusReloadTimer = null;
  let currentStatusSeq = 0;
  const handoffSetTimer = options.setTimer ?? setTimeout;
  const handoffClearTimer = options.clearTimer ?? clearTimeout;
  const isWaitGameState = (state) => state === 'initializing' || state === 'starting';
  const isWaitGameDisabled = () => options.disableWaitGame === true || process.env.HELUO_DESKTOP_DISABLE_WAIT_GAME === '1';

  function clearStatusReloadTimer() {
    if (statusReloadTimer !== null) {
      handoffClearTimer(statusReloadTimer);
      statusReloadTimer = null;
    }
  }

  function clearPendingHandoffTimer() {
    if (pendingHandoffTimer !== null) {
      handoffClearTimer(pendingHandoffTimer);
      pendingHandoffTimer = null;
    }
  }

  function clearPendingHandoff({ abortPage = false, seq = currentStatusSeq } = {}) {
    clearPendingHandoffTimer();
    pendingWorkspaceHandoff = null;
    context.ui.statusGameActive = false;
    if (abortPage && !context.lifecycle.quitting) {
      const arg = Number.isInteger(seq) && seq > 0 ? String(seq) : '';
      void runStatusScript(`window.__heluoAbortGame?.(${arg})`).catch(() => {});
    }
  }

  function consumeWorkspaceHandoff() {
    const proceed = pendingWorkspaceHandoff;
    if (proceed === null) return false;
    clearStatusReloadTimer();
    clearPendingHandoffTimer();
    pendingWorkspaceHandoff = null;
    context.ui.statusGameActive = false;
    proceed();
    return true;
  }

  /** Defer navigating to the workspace only while the user is actively playing on a visible status page. */
  function deferWorkspaceHandoff(proceed) {
    const win = context.ui.window;
    const wc = context.ui.content?.webContents;
    if (
      !context.ui.onStatusPage
      || !context.ui.statusGameActive
      || context.lifecycle.quitting
      || win === null
      || win.isDestroyed?.()
      || !win.isVisible?.()
      || win.isMinimized?.()
      || !wc
      || wc.isDestroyed?.()
      || typeof wc.executeJavaScript !== 'function'
    ) {
      return false;
    }
    clearPendingHandoffTimer();
    pendingWorkspaceHandoff = proceed;
    const ceilingMs = options.waitGameHandoffCeilingMs ?? WORKSPACE_HANDOFF_CEILING_MS;
    pendingHandoffTimer = handoffSetTimer(() => {
      pendingHandoffTimer = null;
      consumeWorkspaceHandoff();
    }, ceilingMs);
    pendingHandoffTimer?.unref?.();
    log.info('window.workspace-handoff-deferred');
    const handoffSeq = currentStatusSeq;
    void runStatusScript(`window.__heluoSetWorkspaceReady?.(${handoffSeq})`)
      .then((handled) => {
        if (handled === false && pendingWorkspaceHandoff === proceed) {
          consumeWorkspaceHandoff();
        }
      })
      .catch(() => {
        if (pendingWorkspaceHandoff === proceed) consumeWorkspaceHandoff();
      });
    return true;
  }

  /** The status page with what is known about the current state; nothing else is loaded before the workspace. */
  function showStatus(query, diagnosisTarget = null) {
    if (context.lifecycle.quitting) return;
    clearStatusReloadTimer();
    clearPendingRecovery(query?.action !== 'reload-workspace');
    const hadWaitGamePage = context.ui.onStatusPage && isWaitGameState(context.ui.statusQuery?.state);
    const previousSeq = currentStatusSeq;
    clearPendingHandoff({ abortPage: hadWaitGamePage, seq: previousSeq });
    currentStatusSeq += 1;
    context.ui.workspaceLoaded = false;
    context.update.updateNotice?.hide();
    void iamLogin.cancel();
    cancelDisplayCapture();
    closeMeetingPopout();
    log.info('window.status', { state: query?.state, ...(query?.code === undefined ? {} : { code: query.code }) });
    context.ui.statusAction = query?.action ?? null;
    context.ui.statusQuery = query ?? null;
    context.ui.diagnosisTarget = diagnosisTarget;
    if (typeof options.statusPage !== 'string' || context.ui.window === null) {
      bridge.refreshTray?.();
      return;
    }
    if (query?.state !== 'waiting-iam') bridge.stopIamWatch?.();
    context.ui.trustedOrigin = null;
    context.ui.onStatusPage = true;
    if (query?.state !== 'starting') bridge.clearStartHidden?.();
    bridge.resetWorkspaceZoom?.();
    appDarkTheme = null;
    syncNativeThemeSource('system');
    context.ui.statusStep = query?.state === 'initializing' ? Number(query.step ?? 1) : null;
    context.ui.statusDetail = null;
    applyWindowTheme();
    bridge.refreshTray?.();
    const nextQuery = {
      platform, ...query,
      ...(isWaitGameState(query?.state) ? { seq: String(currentStatusSeq) } : {}),
      ...(isWaitGameState(query?.state) && isWaitGameDisabled() ? { game: '0' } : {}),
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
        replayStatusStage();
        bridge.pushUpdateProgress();
        present();
      },
      () => {
        if (context.ui.statusLoad !== load) return;
        log.warn('window.status-load-failed');
        bridge.clearStartHidden?.();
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
    const reason = typeof error?.details?.reason === 'string' && /^[a-z0-9_]{1,64}$/u.test(error.details.reason)
      ? error.details.reason
      : undefined;
    const userPlugins = context.workspace.runtime !== null && (code === 'START_TIMEOUT' || code === 'EXITED_BEFORE_READY')
      ? summarizeUserPluginsForLog(environment?.resolvedProfileDir?.())
      : [];
    record(recordEntry ?? (context.workspace.runtime === null
      ? firstRunStopped({ at: now(), code, verdict, error })
      : failureRecord({
        at: now(),
        code,
        message: error?.message,
        reason,
        userPlugins,
        service: context.workspace.runtime.snapshot(),
      })));
    // The entry above is the whole account; this is its place in time, and how
    // long the boot's finished stages took.
    log.error('shell.failure', {
      code,
      stage: context.workspace.runtime === null ? 'first-run' : 'workspace',
      ...(reason === undefined ? {} : { reason }),
      ...(userPlugins.length === 0 ? {} : { userPlugins }),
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
    const offerSecondaryReset = action === 'retry-workspace'
      && context.firstRun.pendingProfileReset
      && (code === 'WORKSPACE_FOUNDATION_UNVERIFIED' || code === 'START_TIMEOUT');
    showStatus({
      ...statusQuery({ state: 'failed', code, verdict, fallback, log: options.diagnosticLog, action }),
      ...(code === 'WORKSPACE_FOUNDATION_UNVERIFIED' ? workspaceConfigGuidance(reason) : null),
      ...(code === 'UPGRADE_STATE_FAILED' ? upgradeStateGuidance(reason) : null),
      ...(code === 'PROFILE_INCOMPATIBLE' ? { retryable: '0' } : {}),
      ...(offerSecondaryReset ? { resetOption: '1' } : {}),
    }, diagnosisTarget);
    return code;
  }

  async function runDiagnosis(target) {
    const load = context.ui.statusLoad;
    if (load === null || context.ui.diagnosingLoad === load) return;
    context.ui.diagnosingLoad = load;
    try {
      const result = await probe(target.url);
      record(diagnosisRecord({ at: now(), result }));
      log.info('iam.diagnosis', { verdict: result?.verdict ?? null });
      if (context.ui.statusLoad === load && context.ui.onStatusPage && !context.lifecycle.quitting) {
        void runStatusScript(`window.__heluoSetDiagnosis?.(${JSON.stringify(result)})`).catch(() => {});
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

  /** The connected displays' work areas, and the primary's. */
  function displayWorkAreas() {
    const screen = electron.screen;
    if (!screen || typeof screen.getPrimaryDisplay !== 'function') return { areas: [], primary: null };
    let primaryDisplay = null;
    let displays = [];
    try {
      primaryDisplay = screen.getPrimaryDisplay();
      displays = typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : [primaryDisplay];
    } catch {
      return { areas: [], primary: null };
    }
    const areas = (Array.isArray(displays) ? displays : []).map((display) => display?.workArea).filter((area) => area !== undefined && area !== null);
    return { areas, primary: primaryDisplay?.workArea ?? null };
  }

  function openWindow() {
    if (context.ui.window !== null) return;
    const chrome = context.ui.chrome;
    // What the window was last left as, placed on the displays that are
    // connected now; off-screen it falls back to the primary work area.
    const { areas, primary } = displayWorkAreas();
    // The store reads a missing or malformed record as no memory and never
    // throws, so a bad geometry file can never block the boot.
    const saved = windowStateStore.load();
    // On Linux the window manager owns placement (Wayland included): the
    // size and the maximized flag are restored, the position is not.
    const { width, height, x, y, maximized } = resolveInitialBounds({
      saved,
      displays: areas,
      primaryDisplay: primary,
      minWidth: chrome.window.minWidth,
      minHeight: chrome.window.minHeight,
    }) ?? { width: WINDOW_STATE_DEFAULT.width, height: WINDOW_STATE_DEFAULT.height, x: undefined, y: undefined, maximized: false };
    const windowIcon = (platform === 'win32' || platform === 'linux') && typeof options.windowIcon === 'string' && options.windowIcon !== ''
      ? options.windowIcon
      : undefined;
    const window = new electron.BrowserWindow({
      ...chrome.window,
      ...(platform === 'linux' ? {} : { x, y }),
      width,
      height,
      minWidth: Math.min(chrome.window.minWidth, width),
      minHeight: Math.min(chrome.window.minHeight, height),
      title: TITLE,
      ...(windowIcon === undefined ? {} : { icon: windowIcon }),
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
    content.webContents.on('did-finish-load', () => {
      if (context.ui.onStatusPage) return;
      // Workspace-only, zero-preload restart command. Windows also needs the
      // bridge even though its native title bar does not inject the theme script.
      void Promise.resolve(content.webContents.executeJavaScript?.(workspaceDesktopBridgeScript())).catch(() => {});
    });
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
    // Zero-preload signals: status-page actions are only accepted on the
    // shell's own local status file, and the restart request only from the
    // trusted workspace origin already loaded in this window.
    content.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame || context.lifecycle.quitting) return;
      if (!context.ui.onStatusPage) {
        if (!context.ui.workspaceLoaded || context.ui.trustedOrigin === null
            || classifyTarget(url, { origin: context.ui.trustedOrigin }) !== 'load') return;
        let hash = '';
        try { hash = new URL(url).hash; } catch { return; }
        if (hash !== '#heluo-restart-host') return;
        log.info('workspace.host-restart-requested');
        void bridge.restartWorkspaceHost();
        return;
      }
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
      } else if (parsed.hash === '#heluo-reset-retry' && (context.ui.statusAction === 'reset-setup' || context.ui.statusAction === 'retry-workspace') && context.firstRun.pendingProfileReset) {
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
      } else if (parsed.hash === '#heluo-game-active') {
        const seq = parsed.searchParams.get('seq');
        const seqMatches = seq === null || seq === String(currentStatusSeq);
        if (seqMatches && isWaitGameState(context.ui.statusQuery?.state) && !isWaitGameDisabled()) {
          context.ui.statusGameActive = true;
        }
      } else if (parsed.hash === '#heluo-game-idle') {
        context.ui.statusGameActive = false;
        consumeWorkspaceHandoff();
      } else if (parsed.hash === '#heluo-enter-workspace') {
        consumeWorkspaceHandoff();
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
      cancelDisplayCapture();
      closeMeetingPopout();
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
      bridge.refreshTray();
    }

    function handleStatusGone(details) {
      const reason = details?.reason ?? null;
      const exitCode = Number.isInteger(details?.exitCode) ? details.exitCode : undefined;
      const decision = statusHealth.onGone(details);
      if (decision.action === 'ignore') return;
      if (consumeWorkspaceHandoff()) return;
      clearPendingHandoff();
      if (decision.action === 'reload') {
        clearStatusReloadTimer();
        log.warn('renderer.status-reload', {
          code: decision.code, reason, exitCode: exitCode ?? null, attempt: decision.attempt, delayMs: decision.delayMs,
        });
        statusReloadTimer = setTimer(() => {
          statusReloadTimer = null;
          if (context.lifecycle.quitting || window.isDestroyed() || !context.ui.onStatusPage) return;
          // The same query: a failed setup or update must keep its account.
          showStatus(context.ui.statusQuery ?? { state: 'starting' }, context.ui.diagnosisTarget);
          log.info('renderer.status-reloaded', { code: decision.code });
        }, decision.delayMs);
        statusReloadTimer?.unref?.();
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
      const which = page();
      log.error('renderer.gone', { page: which, reason: details?.reason ?? null, exitCode: details?.exitCode ?? null });
      if (context.lifecycle.quitting) return;
      if (details?.reason !== 'clean-exit' && !(which === 'workspace' && crashForReload)) {
        options.telemetry?.record?.(crashEvent(which, details));
      }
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
      if (!isDesktopIamTarget(event.url)) return;
      event.preventDefault();
      const origin = context.ui.trustedOrigin;
      if (context.lifecycle.quitting || context.update.updateFeedback?.phase === 'installing' || context.update.updateStopPending
          || context.ui.onStatusPage || origin === null
          || event.url !== `${origin}${DESKTOP_IAM_SIGN_IN_PATH}` || event.isMainFrame !== true
          || !event.frame || event.frame !== workspace.mainFrame || event.initiator !== event.frame
          || classifyTarget(event.initiator.url, { origin }) !== 'load') return;
      iamLogin.open({ owner: window, workspace, origin, displayName: context.ui.iamDisplayName ?? undefined });
    });
    workspace.on('did-navigate', () => {
      if (context.ui.onStatusPage) context.ui.statusGameActive = false;
    });
    workspace.on('destroyed', () => {
      clearStatusReloadTimer();
      clearPendingHandoff();
      void iamLogin.cancel();
      cancelDisplayCapture();
      closeMeetingPopout();
    });
    // The local web profile loads in this view. Ordinary external web links
    // go to the system browser and legacy IAM authorization links are blocked.
    const guard = (target) => {
      const action = classifyTarget(target, { origin: context.ui.trustedOrigin ?? undefined });
      if (action === 'external') {
        // The origin is the log's; the address may carry a one-time code.
        const origin = originOf(target);
        log.info('external.open', { origin });
        const logOpenFailure = (error) => {
          record(externalOpenFailed({ at: now(), target, error }));
          log.warn('external.open-failed', { origin, ...(typeof error?.code === 'string' ? { code: error.code } : {}) });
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
    workspace.setWindowOpenHandler((details) => {
      const workspaceReady = context.ui.workspaceLoaded && !context.ui.onStatusPage
        && !context.lifecycle.quitting && context.update.updateFeedback?.phase !== 'installing' && !context.update.updateStopPending;
      if (meetingPopoutAllowed(details, { ready: workspaceReady })) {
        if (meetingPopout !== null && !meetingPopout.isDestroyed?.()) {
          meetingPopout.show?.();
          meetingPopout.focus?.();
          return { action: 'deny' };
        }
        log.info('window.meeting-popout', { event: 'allow' });
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 960,
            height: 640,
            minWidth: 560,
            minHeight: 400,
            title: '小原会议',
            autoHideMenuBar: true,
            fullscreenable: true,
            backgroundColor: themeBackgroundColor({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }),
            ...(options.windowIcon ? { icon: options.windowIcon } : {}),
            webPreferences: {
              contextIsolation: true,
              sandbox: true,
              nodeIntegration: false,
              webSecurity: true,
              devTools: false,
              backgroundThrottling: false,
            },
          },
        };
      }
      const { url, postBody } = details ?? {};
      const action = guard(url);
      if (action === 'load' && postBody == null && workspaceReady) {
        // Reuse the workbench view and its session for same-origin links.
        void workspace.loadURL(url).catch((error) => {
          if (error?.code !== 'ERR_ABORTED') {
            log.warn('workspace.link-open-failed', { ...(typeof error?.code === 'string' ? { code: error.code } : {}) });
          }
        });
      }
      return { action: 'deny' };
    });
    workspace.on?.('did-create-window', (child, details) => {
      if (details?.frameName !== MEETING_POPOUT_FRAME_NAME) {
        child?.close?.();
        return;
      }
      if (meetingPopout !== null && meetingPopout !== child && !meetingPopout.isDestroyed?.()) {
        meetingPopout.close?.();
      }
      meetingPopout = child;
      child.webContents?.on?.('will-navigate', stay);
      child.webContents?.on?.('will-redirect', stay);
      child.webContents?.setWindowOpenHandler?.(() => ({ action: 'deny' }));
      child.on?.('closed', () => {
        if (meetingPopout === child) meetingPopout = null;
      });
    });
    bridge.attachNativeUx?.({ window, workspace, openExternal: guard });
    // The status page is trusted for a clipboard write; the loaded workspace alone for a screen or fullscreen.
    const isWorkspacePage = (url) => !context.ui.onStatusPage && context.ui.workspaceLoaded
      && context.ui.trustedOrigin !== null && classifyTarget(url, { origin: context.ui.trustedOrigin }) === 'load';
    const isTrustedClipboardPage = (url) => context.ui.onStatusPage
      ? parseShellPageUrl(url, options.statusPage) !== null
      : isWorkspacePage(url);
    const isMeetingPopoutContents = (contents) => meetingPopout !== null
      && !meetingPopout.isDestroyed?.() && contents === meetingPopout.webContents;
    const isMeetingPopoutPage = (url) => url === 'about:blank' || url === '' || isWorkspacePage(url);
    const allowsPermission = (contents, permission, details) => contents === workspace
      && !context.lifecycle.quitting && permissionAllowed(permission, details, isTrustedClipboardPage);
    const allowsFullscreen = (contents, permission, details) => !context.lifecycle.quitting
      && ((contents === workspace && fullscreenAllowed(permission, details, isWorkspacePage))
        || (isMeetingPopoutContents(contents) && fullscreenAllowed(permission, details, isMeetingPopoutPage)));
    electron.session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(allowsPermission(contents, permission, details)
        || allowsFullscreen(contents, permission, details)
        || (contents === workspace && !context.lifecycle.quitting && displayCaptureAllowed(permission, details, isWorkspacePage)));
    });
    // The check carries no media list, so it could not tell a screen from a camera: it grants none.
    electron.session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
      return allowsPermission(contents, permission, details)
        || allowsFullscreen(contents, permission, details);
    });
    // What the workspace may show of this desktop: a screen or a window the person chose, one request
    // at a time. The picker is loaded when it is first needed; the handler itself is only registered.
    const displayCapture = createDisplayCapture({
      electron, window, workspace, platform,
      osRelease: options.osRelease ?? osRelease(),
      pickerPage: options.displayPickerPage,
      windowIcon: options.windowIcon,
      isReady: () => context.ui.workspaceLoaded && !context.ui.onStatusPage && !context.lifecycle.quitting,
      origin: () => context.ui.trustedOrigin,
      onEvent: ({ type, ...detail }) => log.info('window.display-capture', { event: type, ...detail }),
    });
    cancelDisplayCapture = displayCapture.cancel;
    disposeDisplayCapture = () => {
      displayCapture.dispose();
      electron.session.defaultSession.setDisplayMediaRequestHandler?.(null);
    };
    electron.session.defaultSession.setDisplayMediaRequestHandler?.(displayCapture.handler, displayCapture.handlerOptions);
    window.on('close', (event) => {
      void iamLogin.cancel();
      cancelDisplayCapture();
      const action = closeAction({ platform, trayAttached: context.menu.tray !== null });
      if (context.firstRun.firstRunInstall === null && context.lifecycle.quitting) return;
      event.preventDefault();
      log.info('window.close', { action });
      // With no tray, the first close requests quit without destroying the finishing window.
      if (action === 'quit' && !context.lifecycle.quitting) void bridge.quit({ reason: 'close' });
      else window.hide();
    });
    // The normal geometry is the only thing ever remembered: what the window
    // covers while maximized, minimized or fullscreen is the display's, not
    // the user's, and must not overwrite it. A start-up fallback or clamp is
    // also not the user's choice: keep the saved record until a real move or
    // resize, and let a maximize toggle change only the flag. On Linux x/y are
    // the resolution centre, not a user choice, but they still stand in for
    // the normal bounds until the first real move or resize: they are what lets
    // a maximize before any move persist its flag, and Linux ignores them on
    // the next boot anyway.
    lastNormalBounds = saved !== null
      ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height }
      : { x, y, width, height };
    persistedMaximized = maximized;
    // Track the normal geometry as it changes, not only when it is written:
    // a maximize straight after a drag must keep the dragged bounds.
    function rememberNormalBounds() {
      if (window.isDestroyed()) return false;
      if (window.isMaximized?.() || window.isMinimized?.() || window.isFullScreen?.()) return false;
      const bounds = window.getBounds?.();
      if (bounds === undefined || bounds === null) return false;
      const changed = lastNormalBounds === null
        || lastNormalBounds.x !== bounds.x
        || lastNormalBounds.y !== bounds.y
        || lastNormalBounds.width !== bounds.width
        || lastNormalBounds.height !== bounds.height;
      if (!changed) return false;
      lastNormalBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      return true;
    }
    function persistWindowState() {
      if (lastNormalBounds === null || lastNormalBounds.x === undefined || lastNormalBounds.y === undefined) return;
      const maximizedNow = window.isMaximized?.() ?? false;
      if (!windowStateDirty && maximizedNow === persistedMaximized) return;
      windowStateStore.save({ ...lastNormalBounds, maximized: maximizedNow });
      windowStateDirty = false;
      persistedMaximized = maximizedNow;
    }
    function scheduleWindowStateSave() {
      if (windowStateTimer !== null) clearTimeout(windowStateTimer);
      windowStateTimer = setTimeout(() => {
        windowStateTimer = null;
        persistWindowState();
      }, WINDOW_STATE_DEBOUNCE_MS);
      windowStateTimer.unref?.();
    }
    function flushWindowState() {
      if (windowStateTimer !== null) {
        clearTimeout(windowStateTimer);
        windowStateTimer = null;
      }
      persistWindowState();
    }
    window.on('resize', () => {
      layoutContent();
      // A live resize of a maximized, minimized or fullscreen window is the
      // display's doing, not the user's choice of normal bounds.
      if (!window.isMaximized?.() && !window.isMinimized?.() && !window.isFullScreen?.() && rememberNormalBounds()) {
        windowStateDirty = true;
        scheduleWindowStateSave();
      }
    });
    window.on('move', () => {
      if (!window.isMaximized?.() && !window.isMinimized?.() && !window.isFullScreen?.() && rememberNormalBounds()) {
        windowStateDirty = true;
        scheduleWindowStateSave();
      }
    });
    window.on('close', flushWindowState);
    window.on('hide', flushWindowState);
    window.on('closed', () => {
      if (windowStateTimer !== null) {
        clearTimeout(windowStateTimer);
        windowStateTimer = null;
      }
    });
    // A display going away, or a resolution change, that leaves the window
    // with no usable overlap or no grabbable top edge brings it back to the
    // primary work area (centered), the same test as at start-up. Minimized
    // windows are left alone: Windows reports their icon as an off-screen
    // placeholder rectangle, which is not window geometry.
    const relocateIfOffScreen = () => {
      if (window.isDestroyed() || window.isMaximized?.() || window.isMinimized?.() || window.isFullScreen?.()) return;
      const displays = displayWorkAreas();
      if (displays.areas.length === 0 || displays.primary === null) return;
      const bounds = window.getBounds?.();
      if (bounds === undefined || bounds === null) return;
      if (isWindowVisible(bounds, displays.areas)) return;
      if (typeof window.setBounds !== 'function') return;
      const primary = displays.primary;
      const minWidth = Math.min(chrome.window.minWidth, primary.width);
      const minHeight = Math.min(chrome.window.minHeight, primary.height);
      const width = Math.min(Math.max(bounds.width, minWidth), primary.width);
      const height = Math.min(Math.max(bounds.height, minHeight), primary.height);
      const relocated = {
        x: primary.x + Math.floor((primary.width - width) / 2),
        y: primary.y + Math.floor((primary.height - height) / 2),
        width,
        height,
      };
      window.setBounds(relocated);
      lastNormalBounds = relocated;
      windowStateDirty = true;
      scheduleWindowStateSave();
    };
    if (typeof electron.screen?.on === 'function') {
      electron.screen.on('display-removed', relocateIfOffScreen);
      electron.screen.on('display-metrics-changed', relocateIfOffScreen);
      window.on('closed', () => {
        electron.screen.removeListener?.('display-removed', relocateIfOffScreen);
        electron.screen.removeListener?.('display-metrics-changed', relocateIfOffScreen);
      });
    }
    // Restored maximized over its normal geometry, before it is first shown.
    if (maximized) window.maximize?.();
    window.on('focus', () => {
      syncWindowsChromeState({ focused: true });
      content.webContents.focus();
      bridge.clearConfirmationNotifications?.();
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
    window.on('hide', () => {
      context.update.updateNotice?.hide();
      consumeWorkspaceHandoff();
    });
    window.on('minimize', () => {
      consumeWorkspaceHandoff();
    });
    window.on('closed', () => {
      clearStatusReloadTimer();
      clearPendingHandoff();
      disposeDisplayCapture();
      closeMeetingPopout();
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
    window.on('maximize', () => {
      syncWindowsChromeState({ maximized: true });
      flushWindowState();
    });
    window.on('unmaximize', () => {
      syncWindowsChromeState({ maximized: false });
      // Only the flag changed: keep the remembered normal bounds even when the
      // window was opened with a start-up fallback.
      flushWindowState();
    });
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

  /** The package's policy for the sign-in session and the trusted open; a policy already known is kept. */
  function setTrustedOpenPolicy(policy) {
    context.ui.trustedOpen ??= policy;
  }

  /** The workspace is served: the view trusts its origin and is no longer on the status page. */
  function enterWorkspace(origin) {
    // A healthy entry supersedes any prompt a previous page left pending.
    clearStatusReloadTimer();
    clearPendingRecovery(true);
    clearPendingHandoff();
    bridge.stopIamWatch?.();
    context.ui.trustedOrigin = origin;
    context.ui.onStatusPage = false;
    context.ui.statusAction = null;
    context.ui.statusLoad = null;
    context.ui.statusStep = null;
    context.ui.statusDetail = null;
    context.ui.statusQuery = null;
    context.ui.recoveryUrl = null;
    context.ui.recoveryPending = false;
    bridge.refreshTray?.();
  }

  /** The first workspace page has loaded: from here on the window shows the workspace. */
  function workspacePageLoaded() {
    context.ui.workspaceLoaded = true;
    context.ui.recoveryUrl = null;
    bridge.contextActionReady?.();
    bridge.refreshTray?.();
  }

  /** The workspace service is being recovered after sleep: the page is no longer live. */
  function workspaceLeft() {
    context.ui.workspaceLoaded = false;
    coremailLogin?.abortAll();
    bridge.refreshTray?.();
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
    openWindow, present, reveal, showStatus, showFailure, updateStatusStep, updateStatusStage, setIamDisplayName,
    allowHttpOrigin, setTrustedOpenPolicy, deferWorkspaceHandoff, consumeWorkspaceHandoff, enterWorkspace, workspacePageLoaded, workspaceLeft, resumeRendererRecovery, effectiveDarkTheme,
  };
}
