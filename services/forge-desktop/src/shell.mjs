import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { appendDiagnostic, diagnosisRecord, externalOpenFailed, failureRecord, firstRunStopped, iamLoginRecord, installerVerdict, portConflictRecord, readDiagnosisTarget, statusQuery } from './diagnostic.mjs';
import { discardRestoredDeliverySecret } from './first-run.mjs';
import { closeAction } from './lifecycle.mjs';
import { consoleLevel, silentShellLog } from './log.mjs';
import { assertBindHost } from './loopback.mjs';
import { classifyTarget, DESKTOP_IAM_SIGN_IN_PATH, isDesktopIamTarget, permissionAllowed } from './navigation.mjs';
import { createPowerMonitor } from './power-monitor.mjs';
import { createShellContext } from './shell/context.mjs';
import { createEnvironment } from './shell/environment.mjs';
import { createFirstRunController } from './shell/first-run-controller.mjs';
import { createLifecycleController } from './shell/lifecycle-controller.mjs';
import { TITLE, guidanceFor } from './shell/messages.mjs';
import { createStartupTiming } from './shell/startup-timing.mjs';
import { createTrayController } from './shell/tray-controller.mjs';
import { createUpdateController } from './shell/update-controller.mjs';
import { chromeInjectionCss, chromeInjectionScript, contentBounds, themeBackgroundColor, titleBarOverlayOptions } from './window-chrome.mjs';

/**
 * The desktop shell's assembly root. `startShell` makes what the shell shares
 * — its log, its state, its sign-in service, the environment and the boot's
 * clock —, wires the controllers under `shell/` to one another and to the
 * app's events, and runs the boot. Every decision lives in a controller.
 */

/** The origin of an address, or null: an address itself can carry what the log must not. */
const originOf = (target) => {
  try {
    return new URL(String(target)).origin;
  } catch {
    return null;
  }
};

// Recoverable pre-ready workspace startup failures that stay on status.html for in-place retry.
// STOPPED and STOPPING are explicitly excluded so an intentional quit never reopens the window.
const RETRYABLE_WORKSPACE_CODES = new Set([
  'START_TIMEOUT',
  'EXITED_BEFORE_READY',
  'PORT_CONFLICT',
  'SPAWN_FAILED',
  'LAUNCH_URL_INVALID',
  'LAUNCH_URL_REJECTED',
  'WORKSPACE_HTTP_ERROR',
  'WORKSPACE_FOUNDATION_UNVERIFIED',
]);

const WORKSPACE_CONNECTION_FAILURES = new Set([
  'ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_CLOSED',
  'ERR_CONNECTION_ABORTED',
  'ERR_EMPTY_RESPONSE',
  'ERR_TIMED_OUT',
  'ERR_CONNECTION_TIMED_OUT',
]);

export { guidanceFor } from './shell/messages.mjs';

/**
 * Assemble the shell on an Electron interface: first run, then the web profile,
 * then the window and the tray that show it. Every decision is made by the
 * modules above; this file only connects them, and tells `log` what it
 * connected, in the order it happened.
 *
 * The Electron interface is passed in, so the wiring is tested against a stand-in.
 *
 * @param {{app: object, BrowserWindow: Function, WebContentsView: Function, ipcMain: object, Tray?: Function,
 *   Menu: object, nativeImage: object, screen?: object, session: object, shell: object, dialog: object}} electron
 * @param {{platform: string, assetsCandidates: string[], markerPath: string, profile: string, bindHost: string,
 *   embeddedCommand: string, env?: object, resolveEnv?: Function, exec: Function, loadInstaller: Function, preflightDesktopDelivery?: Function,
 *   createRuntime: Function, spawnProfile: Function, verifyWorkspace?: (signal?: AbortSignal) => Promise<{foundation: boolean}>,
 *   runtimeOptions?: object, trayIcon?: string,
 *   statusPage?: string, updatePage?: string, updateStatePath?: string, preflight?: Function,
 *   failureStopWaitMs?: number, diagnosticLog?: string, now?: Function, scriptExec?: Function,
 *   pnpmStore?: Function, profileDir?: string, resolveProfileDir?: Function, dshVersion?: string, cliNode?: string,
 *   probeIam?: Function, allowMockIam?: boolean, iamWindowSizePath?: string, log?: object, appVersion?: string}} options
 *   `log` is the shell's log (`log.mjs`); without one, nothing is written.
 * @returns {{outcome: Promise<{started: boolean, origin?: string, code?: string, retryable?: boolean}>}}
 */
export function startShell(electron, options) {
  const { app } = electron;
  const { platform, assetsCandidates, markerPath, profile, bindHost, embeddedCommand, verifyWorkspace, createRuntime, spawnProfile } = options;
  const port = typeof options.port === 'string' && options.port !== '' ? options.port : null;
  const runtimePidStore = options.runtimePidStore ?? null;
  const orphanReclaim = options.orphanReclaim ?? null;
  // The IAM connectivity probe is loaded when a diagnosis is first run.
  const probeIam = options.probeIam ?? (async (url) => (await import('./iam-probe.mjs')).probeIam(url));
  const log = options.log ?? silentShellLog();
  const now = options.now ?? (() => new Date());
  const elapsedMs = (startedAt) => Math.round(performance.now() - startedAt);

  /** One entry in the log, when there is one; an entry that cannot be written is not a failure of the application. */
  function record(text) {
    return typeof options.diagnosticLog === 'string' && options.diagnosticLog !== '' ? appendDiagnostic(options.diagnosticLog, text) : false;
  }

  // The sign-in is loaded when it is first asked for, and shared across asks.
  let iamLogin = null;
  let iamLoginLoading = null;
  let signInEpoch = 0;

  function loadIamLogin() {
    if (iamLoginLoading !== null) return iamLoginLoading;
    const loading = import('./iam-login.mjs').then(async ({ createDesktopIamLogin }) => {
      iamLogin = createDesktopIamLogin(electron, {
        allowMockIam: options.allowMockIam,
        platform,
        // The window's last user-chosen size: a missing or unreadable record is no
        // preference, and a write that fails is reported once and changes nothing
        // about the sign-in.
        windowSize: typeof options.iamWindowSizePath === 'string' && options.iamWindowSizePath !== ''
          ? (await import('./iam-window-size.mjs')).createIamWindowSizeStore({
            path: options.iamWindowSizePath,
            onError: (code) => log.warn('iam.windowSize', { code }),
          })
          : null,
        // How a sign-in ended is for the log; of the addresses it went through,
        // only a verified target's origin is told.
        onEvent: ({ type, ...detail }) => log.info('iam.login', { event: type, ...detail }),
        getAllowedHttpOrigin: () => context.ui.allowedHttpOrigin,
        onDiagnostic: (entry) => record(iamLoginRecord({ at: now(), ...entry })),
      });
      return iamLogin;
    });
    iamLoginLoading = loading.catch((error) => {
      iamLoginLoading = null;
      throw error;
    });
    return iamLoginLoading;
  }

  function openIamLogin(input) {
    if (iamLogin !== null) {
      iamLogin.open(input);
      return;
    }
    const epoch = signInEpoch;
    void loadIamLogin()
      .then((login) => {
        if (epoch === signInEpoch) login.open(input);
      }, (error) => log.error('iam.login-load-failed', { ...(typeof error?.code === 'string' ? { code: error.code } : {}) }));
  }

  function cancelIamLogin() {
    signInEpoch += 1;
    return iamLogin?.cancel();
  }

  // The shell's state, one group per controller: a controller writes only its own group and asks the owner for any other change.
  const context = createShellContext({
    platform,
    dark: Boolean(electron.nativeTheme?.shouldUseDarkColors),
    allowedHttpOrigin: options.allowedHttpOrigin ?? null,
    updater: options.updater ?? null,
  });
  // The login shell's environment, resolved once and shared by every stage that starts something.
  const environment = createEnvironment(options);
  // How long the boot took, stage by stage; told once, when the workspace page has loaded or failed to.
  const timing = createStartupTiming({ log, elapsedMs, envSource: options.envSource });
  // What one controller may ask of another: the same functions by name, whoever owns them.
  const bridge = {};
  const shared = { electron, options, context, log, now, record, elapsedMs, iamLogin: { cancel: cancelIamLogin }, environment, timing, bridge };
  // The controllers, each with the same shared dependencies; then what they may ask of the assembly itself.
  Object.assign(bridge,
    createLifecycleController(shared),
    createTrayController(shared),
    createUpdateController(shared),
    createFirstRunController(shared),
    {
      dropWorkspaceVerification, checkedProfile, updateStatusStep, showStatus, showFailure,
      stopRuntimeBounded, startWorkspace, reveal, setIamDisplayName, allowHttpOrigin, releaseRuntime,
    },
  );

  /**
   * The read-only check of the installed profile, once for the workspace start at
   * hand. It begins as early as the environment allows, and the same answer
   * serves the record of a completed first run and the runtime's preflight: the
   * profile is not changed in between. The start that takes it spends it. A
   * start that failed, a first run that begins and a forced update each leave
   * the next start a fresh check. Its promise never rejects: the answer is read
   * where the start needs it.
   */
  function startWorkspaceVerification() {
    if (context.workspace.workspaceVerify === null) {
      const controller = new AbortController();
      const verifyStart = performance.now();
      const promise = Promise.resolve()
        .then(() => verifyWorkspace(controller.signal))
        .then(
          (value) => ({ ok: true, value }),
          (error) => ({ ok: false, error }),
        )
        .then((outcome) => {
          timing.stage('verifyMs', verifyStart);
          return outcome;
        });
      context.workspace.workspaceVerify = { controller, promise };
    }
    return context.workspace.workspaceVerify;
  }

  /** End a check nobody will read and forget it, so that the next start checks again. */
  function dropWorkspaceVerification() {
    const verification = context.workspace.workspaceVerify;
    if (verification === null) return null;
    verification.controller.abort();
    context.workspace.workspaceVerify = null;
    return verification.promise;
  }

  /** Wait for the profile check and refuse on its refusal: a first run is recorded only after it. */
  async function checkedProfile() {
    if (typeof verifyWorkspace !== 'function') return undefined;
    const outcome = await startWorkspaceVerification().promise;
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  if (app.requestSingleInstanceLock() === false) {
    // Another copy owns the profile; starting a second web profile would collide with it.
    log.info('app.another-instance');
    app.quit();
    return { outcome: Promise.resolve({ started: false, code: 'ANOTHER_INSTANCE' }) };
  }

  app.on('second-instance', () => {
    log.info('app.launched-again');
    reveal();
  });

  if (platform === 'darwin') {
    app.on('activate', (_event, hasVisibleWindows) => {
      if (!hasVisibleWindows) reveal();
    });
  }

  app.on('window-all-closed', () => {
    if (closeAction({ platform, trayAttached: context.menu.tray !== null }) === 'quit') void bridge.quit({ reason: 'closed' });
  });

  app.on('before-quit', (event) => {
    // Keep the single-instance lock while the installer can still change the profile or CLI registration.
    if (context.lifecycle.quitting && context.firstRun.firstRunInstall === null && context.cli.cliRepair === null) return;
    event.preventDefault();
    void bridge.quit({ reason: 'system' });
  });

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

  /** The status page with what is known about the current state; nothing else is loaded before the workspace. */
  function showStatus(query, diagnosisTarget = null) {
    if (context.lifecycle.quitting) return;
    context.ui.workspaceLoaded = false;
    context.update.updateNotice?.hide();
    void cancelIamLogin();
    log.info('window.status', { state: query?.state, ...(query?.code === undefined ? {} : { code: query.code }) });
    context.ui.statusAction = query?.action ?? null;
    context.ui.diagnosisTarget = diagnosisTarget;
    if (typeof options.statusPage !== 'string' || context.ui.window === null) return;
    context.ui.trustedOrigin = null;
    context.ui.onStatusPage = true;
    context.ui.statusStep = query?.state === 'initializing' ? Number(query.step ?? 1) : null;
    if (platform === 'win32') {
      context.ui.window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }));
    }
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
   * @returns {string} the code shown
   */
  function showFailure(error, action) {
    const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
    const verdict = code === 'FIRST_RUN_FAILED' ? installerVerdict(error?.details) : null;
    record(context.workspace.runtime === null
      ? firstRunStopped({ at: now(), code, verdict, error })
      : failureRecord({ at: now(), code, message: error?.message, service: context.workspace.runtime.snapshot() }));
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

  /** Wait up to `failureStopWaitMs` for a failed runtime to exit; returns true only when stopped cleanly. */
  async function stopRuntimeBounded(onTimeout) {
    const rt = context.workspace.runtime;
    if (rt === null) return true;
    context.workspace.runtimeStopAttempted = rt;
    let timer;
    const wait = new Promise((resolveWait) => {
      timer = setTimeout(() => resolveWait(null), options.failureStopWaitMs ?? 5_000);
      timer.unref?.();
    });
    const completion = Promise.resolve().then(() => rt.stop()).then(() => true, () => false);
    const stopped = await Promise.race([completion, wait]);
    clearTimeout(timer);
    if (stopped === null) onTimeout?.(completion);
    return stopped === true;
  }

  async function handleWorkspaceStartFailure(error, retryable = RETRYABLE_WORKSPACE_CODES.has(error?.code)) {
    if (context.lifecycle.quitting) return { started: false, code: error?.code ?? 'STOPPED' };
    // The next start, if there is one, checks the profile again.
    dropWorkspaceVerification();
    const stopped = await stopRuntimeBounded();
    if (context.lifecycle.quitting) return { started: false, code: error?.code ?? 'STOPPED' };
    // Retain the runtime while its exit is unconfirmed. Reporting reuses this stop attempt.
    const needsProfileReset = error?.code === 'PROFILE_INCOMPATIBLE';
    if (!stopped || (!needsProfileReset && !retryable)) return bridge.report(error);
    bridge.offerWorkspaceRecovery(needsProfileReset);
    // Capture the runtime snapshot before releasing the reference for retry.
    const code = showFailure(error, needsProfileReset ? undefined : 'retry-workspace');
    context.workspace.runtime = null;
    context.workspace.runtimeStopAttempted = null;
    bridge.refreshTray();
    return { started: false, code, retryable: true };
  }

  /** Observe the first workspace page even if a late status-page event settles Electron's load promise. */
  function loadWorkspacePage(launch, afterLoad) {
    const { webContents } = context.ui.content;
    const isWorkspace = (url) => classifyTarget(url, { origin: launch.origin }) === 'load';
    let observing = true;
    let responseCode = null;

    function stopObserving() {
      if (!observing) return false;
      observing = false;
      webContents.removeListener('did-navigate', navigated);
      webContents.removeListener('did-finish-load', loaded);
      webContents.removeListener('did-fail-load', navigationFailed);
      webContents.removeListener('destroyed', stopObserving);
      return true;
    }

    function navigated(_event, url, status) {
      responseCode = isWorkspace(url) && Number.isInteger(status) ? status : null;
    }

    function loaded() {
      if (responseCode === null || !isWorkspace(webContents.getURL()) || !stopObserving() || context.lifecycle.quitting) return;
      timing.stage('loadMs', pageLoadStart);
      // Chromium can finish loading an HTTP error document on the same origin.
      if (responseCode < 200 || responseCode >= 300) {
        void handleWorkspaceStartFailure({ code: 'WORKSPACE_HTTP_ERROR', message: `HTTP ${responseCode}` });
        return;
      }
      log.info('workspace.loaded', { origin: launch.origin, status: responseCode });
      timing.tell('loaded');
      present();
      afterLoad();
    }

    function failed(error) {
      if (typeof error?.url === 'string' && !isWorkspace(error.url)) return;
      if (!stopObserving() || context.lifecycle.quitting) return;
      timing.stage('loadMs', pageLoadStart);
      const failure = context.workspace.runtime.snapshot().failure;
      // Electron's error can carry the launch address: only its code is safe to repeat.
      log.warn('workspace.load-failed', { code: error?.code ?? null, runtime: failure?.code ?? null });
      const code = failure?.code ?? 'EXITED';
      timing.tell(code);
      // Electron's error message can contain the full launch URL. Only the runtime's message is safe to record.
      if (failure?.code === 'EXITED' || WORKSPACE_CONNECTION_FAILURES.has(error?.code)) {
        void handleWorkspaceStartFailure({ code, message: failure?.message }, true);
      } else {
        void bridge.report({ code });
      }
    }

    function navigationFailed(_event, _number, code, url, isMainFrame) {
      if (isMainFrame && code !== 'ERR_ABORTED' && isWorkspace(url)) failed({ code });
    }

    webContents.on('did-navigate', navigated);
    webContents.on('did-finish-load', loaded);
    webContents.on('did-fail-load', navigationFailed);
    webContents.on('destroyed', stopObserving);
    const pageLoadStart = performance.now();
    webContents.loadURL(launch.href).then(loaded, failed);
  }

  function reportOrphanOutcome(outcome) {
    if (outcome === null || outcome === undefined) return;
    const { status, source, pid } = outcome;
    const detail = {
      ...(source === undefined ? {} : { source }),
      ...(Number.isSafeInteger(pid) ? { pid } : {}),
    };
    if (status === 'reclaimed') log.info('runtime.orphan-reclaimed', detail);
    else if (status === 'not-owned') log.warn('runtime.port-owned-by-other', detail);
    else if (status === 'denied') log.warn('runtime.orphan-reclaim-denied', detail);
    else if (status === 'gone') log.info('runtime.orphan-lease-stale', detail);
    else if (status === 'timeout' || status === 'unavailable') log.warn('runtime.orphan-reclaim-failed', { ...detail, status });
  }

  async function reclaimLeaseOrphan() {
    if (orphanReclaim === null) return;
    const outcome = await Promise.resolve()
      .then(() => orphanReclaim.reclaimFromLease())
      .catch((error) => {
        log.warn('runtime.orphan-reclaim-failed', {
          source: 'lease', status: 'unavailable',
          ...(typeof error?.code === 'string' ? { code: error.code } : {}),
        });
        return null;
      });
    reportOrphanOutcome(outcome);
  }

  function writeRuntimeLease(handle) {
    if (runtimePidStore === null || port === null || !Number.isSafeInteger(handle?.pid) || handle.pid <= 1) return;
    const saved = runtimePidStore.save({ pid: handle.pid, profile, port, execPath: embeddedCommand });
    if (saved !== true) log.warn('runtime.pid-lease-unwritable');
  }

  function recordPortConflictOutcome(outcome) {
    if (outcome === null || outcome === undefined || outcome.status === 'none') return;
    if (outcome.status === 'reclaimed') record(portConflictRecord({ at: now(), verdict: 'reclaimed', pid: outcome.pid }));
    else if (outcome.status === 'not-owned') record(portConflictRecord({ at: now(), verdict: 'other', pid: outcome.pid }));
    else record(portConflictRecord({ at: now(), verdict: 'unresolved' }));
  }

  async function reclaimOccupiedPort() {
    if (orphanReclaim === null || context.workspace.portReclaimTried) return null;
    context.workspace.portReclaimTried = true;
    const outcome = await Promise.resolve()
      .then(() => orphanReclaim.reclaimByPort())
      .catch((error) => {
        log.warn('runtime.orphan-reclaim-failed', {
          source: 'port', status: 'unavailable',
          ...(typeof error?.code === 'string' ? { code: error.code } : {}),
        });
        return null;
      });
    reportOrphanOutcome(outcome);
    recordPortConflictOutcome(outcome);
    if (outcome?.status !== 'reclaimed') return null;
    try {
      return { launch: await context.workspace.runtime.start() };
    } catch (error) {
      return { failure: error };
    }
  }

  /** Start the web profile and move the window onto it, unless a forced update blocks entry. */
  async function startWorkspace({ advanceStep = false, checkedUpdate } = {}) {
    await environment.ensureEnv();
    if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
    // The profile check begins now. It runs beside the update answer, and the
    // one made after a first run is the same check: neither is waited for twice.
    if (typeof verifyWorkspace === 'function') startWorkspaceVerification();
    let check = null;
    let checked;
    try {
      await bridge.prepareUpdater();
      if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
      // Update actions are offered from here on: a setup that is still running has none.
      bridge.offerUpdateActions();
      bridge.refreshTray();
      checked = checkedUpdate === undefined ? await bridge.checkBeforeWorkspace() : checkedUpdate;
      if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
      if (checked?.status === 'available' && checked.available?.force === true) {
        void bridge.stageDownloadedUpdate();
        return null;
      }
      if (advanceStep) updateStatusStep(3);
      // The start that goes ahead takes the check made for it.
      check = context.workspace.workspaceVerify;
      context.workspace.workspaceVerify = null;
    } finally {
      // A start that did not take the check will never read it: it is ended, and
      // the next start checks again.
      dropWorkspaceVerification();
    }

    context.workspace.runtimeStopAttempted = null;
    await reclaimLeaseOrphan();
    if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
    const runtimeStart = performance.now();
    context.workspace.runtime = createRuntime({
      ...options.runtimeOptions,
      beforeStart: async (signal) => {
        // The runtime's stop still ends the check, as it did when the runtime ran the check itself.
        const abort = () => check?.controller.abort();
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
        let outcome;
        try {
          outcome = check === null ? undefined : await check.promise;
        } finally {
          signal.removeEventListener('abort', abort);
        }
        if (outcome !== undefined && !outcome.ok) throw outcome.error;
        signal.throwIfAborted();
        const verified = outcome?.value;
        const discarded = await discardRestoredDeliverySecret({
          candidates: assetsCandidates, markerPath, profile, profileDir: environment.resolvedProfileDir(),
          credentialStoreUsesDefaults: verified?.credentialStoreUsesDefaults, scriptExec: options.scriptExec, signal,
        });
        if (discarded === false) record('覆盖安装的 IAM 交付文件已保留。请管理员核查当前凭据及交付绑定。');
        return verified;
      },
      spawn: (foundation) => {
        const handle = spawnProfile(foundation);
        writeRuntimeLease(handle);
        return handle;
      },
      // What the runtime saw, in the order it saw it; the launch address is not among it.
      onEvent: (event) => {
        options.runtimeOptions?.onEvent?.(event);
        const { type, ...detail } = event;
        log.info(`runtime.${type}`, detail);
        if (type === 'exit') runtimePidStore?.clear?.();
      },
    });
    let launch;
    let startFailure = null;
    try {
      launch = await context.workspace.runtime.start();
    } catch (error) {
      startFailure = error;
    }
    if (launch === undefined && startFailure?.code === 'PORT_CONFLICT') {
      const retry = await reclaimOccupiedPort();
      if (retry?.launch !== undefined) launch = retry.launch;
      else if (retry?.failure !== undefined) startFailure = retry.failure;
    }
    if (launch === undefined) {
      timing.stage('runtimeMs', runtimeStart);
      return handleWorkspaceStartFailure(startFailure);
    }
    timing.stage('runtimeMs', runtimeStart);
    log.info('workspace.serving', { origin: launch.origin });
    if (context.lifecycle.quitting) {
      await stopRuntimeBounded();
      return { started: false, code: 'STOPPED' };
    }
    context.ui.trustedOrigin = launch.origin;
    context.ui.onStatusPage = false;
    context.ui.statusAction = null;
    context.ui.statusLoad = null;
    context.ui.statusStep = null;
    bridge.withdrawWorkspaceRecovery();
    if (platform === 'win32' && context.ui.window !== null) {
      context.ui.window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }));
    }
    bridge.refreshTray();
    loadWorkspacePage(launch, () => {
      bridge.confirmProfileStart();
      context.ui.workspaceLoaded = true;
      bridge.updatePresentation();
      bridge.schedulePeriodicUpdateCheck();
      environment.scheduleLoginEnvRefresh();
      if (checked?.status === 'available') void bridge.stageDownloadedUpdate();
    });
    return launch;
  }

  async function handleResumeProbe({ sleepDurationMs } = {}) {
    if (
      context.lifecycle.quitting
      || !context.ui.workspaceLoaded
      || context.workspace.powerProbeInFlight
      || context.firstRun.retrying
      || context.update.updateOperation
      || context.firstRun.firstRunInstall !== null
    ) {
      return;
    }
    context.workspace.powerProbeInFlight = true;
    try {
      const runtimePhase = context.workspace.runtime?.snapshot?.()?.phase ?? null;
      let alive = runtimePhase === 'ready';
      if (alive && typeof options.probeLocalService === 'function') {
        try {
          alive = Boolean(await options.probeLocalService());
        } catch {
          alive = false;
        }
      }
      log.info('power.health-check', { alive, runtimePhase, sleepDurationMs });
      if (
        alive
        || !context.ui.workspaceLoaded
        || context.lifecycle.quitting
        || context.firstRun.retrying
        || context.update.updateOperation
        || context.firstRun.firstRunInstall !== null
      ) {
        return;
      }
      log.warn('power.workspace-recovering', { runtimePhase, sleepDurationMs });
      const stopped = await stopRuntimeBounded();
      if (context.lifecycle.quitting) return;
      if (!stopped) {
        log.warn('power.workspace-recover-skipped', { reason: 'runtime-stop-failed' });
        return;
      }
      context.workspace.runtime = null;
      context.workspace.runtimeStopAttempted = null;
      context.ui.workspaceLoaded = false;
      await bridge.retryWorkspaceStart();
    } finally {
      context.workspace.powerProbeInFlight = false;
    }
  }

  function mountPowerMonitor() {
    if (context.lifecycle.powerMonitor !== null || context.lifecycle.quitting) return;
    context.lifecycle.powerMonitor = createPowerMonitor({
      powerMonitor: electron.powerMonitor,
      log,
      now: options.powerNow,
      setTimer: options.setTimer,
      clearTimer: options.clearTimer,
      probeDelayMs: options.powerProbeDelayMs,
      updateDelayMs: options.powerUpdateDelayMs,
      updateIntervalMs: options.updateCheckIntervalMs,
      onSuspend: () => {
        if (!context.lifecycle.quitting) bridge.stopPeriodicUpdateCheck();
      },
      onResume: () => {
        if (context.ui.workspaceLoaded && !context.lifecycle.quitting) bridge.schedulePeriodicUpdateCheck();
      },
      onResumeProbe: (info) => {
        void handleResumeProbe(info);
      },
      onResumeUpdateCheck: () => {
        if (context.ui.workspaceLoaded && !context.lifecycle.quitting) void bridge.runUpdateCheck({ manual: false });
      },
      onOsShutdown: () => {
        void bridge.quit({ reason: 'os-shutdown' });
      },
    });
  }

  async function boot() {
    timing.begin();
    // First, so that a boot that stops anywhere below is placed after a start that was reached.
    log.info('app.start', {
      version: options.appVersion ?? null,
      platform,
      chrome: context.ui.chrome.frameless ? context.ui.chrome.controls : 'system',
      ...(typeof options.dshVersion === 'string' ? { dsh: options.dshVersion } : {}),
    });
    // What the app needs in order to exist at all, before anything is touched.
    options.preflight?.();
    assertBindHost(bindHost);
    let needed = bridge.requiresFirstRun();
    // The interface exists from the first moment; a bare default profile must
    // not (the official sign-in bypasses stay open until the patch is in).
    openWindow();
    bridge.refreshTray();
    mountPowerMonitor();
    showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
    // The update check needs nothing but the package, so it is under way while the
    // environment, a first run and the profile check proceed. Its answer is kept
    // for the workspace start, which consults it before any workspace appears; no
    // update is offered until then.
    void bridge.prepareUpdater().then((updater) => {
      if (updater !== null && !context.lifecycle.quitting) {
        bridge.prefetchUpdateCheck();
      }
    }, () => {});
    try {
      const envStart = performance.now();
      await environment.ensureEnv();
      timing.stage('envMs', envStart);
      if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
      const resolvedNeeded = bridge.requiresFirstRun();
      if (resolvedNeeded !== needed) {
        needed = resolvedNeeded;
        showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
      }
      let cliRepairPromise = null;
      if (needed) {
        const firstRunStart = performance.now();
        const ready = await bridge.performFirstRun();
        timing.stage('firstRunMs', firstRunStart);
        if (!ready && !context.lifecycle.quitting) return { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true };
        // A launcher the first run left for later is registered while the workspace starts.
        cliRepairPromise = bridge.reconcileDeferredCli();
      } else {
        // Reconcile the CLI launcher in parallel with workspace startup so daily launches do not stall on it.
        cliRepairPromise = bridge.repairCli();
      }
      if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
      const launch = await startWorkspace({ advanceStep: needed });
      if (cliRepairPromise !== null) await cliRepairPromise;
      if (launch === null) return { started: false, code: 'UPDATE_REQUIRED' };
      if (launch.started === false) return launch;
      return { started: true, origin: launch.origin };
    } catch (error) {
      if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
      if (!needed || context.workspace.runtime !== null) throw error;
      // The enterprise setup is incomplete, not broken: the window stays on the
      // status page and the tray offers an idempotent retry.
      const action = bridge.firstRunFailureAction(error);
      bridge.offerSetupRecovery(action);
      bridge.refreshTray();
      const code = showFailure(error, action);
      return { started: false, code, retryable: true };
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
    if (typeof electron.nativeTheme?.on === 'function') {
      electron.nativeTheme.on('updated', () => {
        if (window.isDestroyed()) return;
        const dark = Boolean(electron.nativeTheme.shouldUseDarkColors);
        log.debug('window.theme', { dark });
        const nextBg = themeBackgroundColor({ dark });
        window.setBackgroundColor?.(nextBg);
        content.setBackgroundColor?.(nextBg);
        if (platform === 'win32') {
          window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark }));
        }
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
        } else if (context.ui.statusAction === 'retry-setup' && context.firstRun.pendingRetry) {
          void bridge.retryFirstRun();
        } else if (context.ui.statusAction === 'retry-workspace' && context.firstRun.pendingWorkspaceRetry) {
          void bridge.retryWorkspaceStart();
        }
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
    // What a page reports wrong is the log's, from warning up; its ordinary output is not.
    const page = () => (context.ui.onStatusPage ? 'status' : 'workspace');
    workspace.on('console-message', (details, legacyLevel, legacyMessage) => {
      const level = consoleLevel(details, legacyLevel);
      const text = details?.message ?? legacyMessage;
      if (level !== null && typeof text === 'string') log[level]('renderer.console', { page: page(), text });
    });
    workspace.on('render-process-gone', (_event, details) => {
      log.error('renderer.gone', { page: page(), reason: details?.reason ?? null, exitCode: details?.exitCode ?? null });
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
      openIamLogin({ owner: window, workspace, origin, displayName: context.ui.iamDisplayName ?? undefined });
    });
    workspace.on('destroyed', () => void cancelIamLogin());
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
      && !context.lifecycle.quitting && permissionAllowed(permission, details, isTrustedClipboardPage);
    electron.session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(allowsPermission(contents, permission, details));
    });
    electron.session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
      return allowsPermission(contents, permission, details);
    });
    window.on('close', (event) => {
      void cancelIamLogin();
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
      if (context.update.updateForce && context.update.updateRequiredPhase === 'pending' && bridge.updateModel()?.phase !== 'pending') {
        bridge.updatePresentation();
        return;
      }
      bridge.refreshUpdateNotice({ allowAutomatic: true });
    });
    window.on('blur', () => syncWindowsChromeState({ focused: false }));
    window.on('hide', () => context.update.updateNotice?.hide());
    window.on('closed', () => context.update.updateNotice?.close());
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

  /** The old runtime has left on its own: let go of it, so that a start can make a new one. */
  function releaseRuntime() {
    context.workspace.runtime = null;
  }

  return { outcome: Promise.resolve().then(() => app.whenReady()).then(boot).catch(bridge.report) };
}
