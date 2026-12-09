import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { appendDiagnostic, diagnosisRecord, externalOpenFailed, failureRecord, firstRunDone, firstRunStopped, iamLoginRecord, installerTimings, installerVerdict, portConflictRecord, readDiagnosisTarget, statusQuery } from './diagnostic.mjs';
import { fail } from './errors.mjs';
import { archiveProfileForRebuild, confirmProfileBackup, discardRestoredDeliverySecret, employeePackageHasCli, firstRunNeeded, identifyEmployeePackage, initializeProfile, inspectFoundationLock, invalidatePreviousFirstRunMarker, locateEnterpriseAssets, readDesktopIamPolicy, readDesktopPresentation, readFirstRunMarker, repairProfileCli, writeFirstRunMarker } from './first-run.mjs';
import { closeAction } from './lifecycle.mjs';
import { consoleLevel, silentShellLog } from './log.mjs';
import { assertBindHost } from './loopback.mjs';
import { classifyTarget, DESKTOP_IAM_SIGN_IN_PATH, isDesktopIamTarget, permissionAllowed } from './navigation.mjs';
import { createPowerMonitor } from './power-monitor.mjs';
import { createShellContext } from './shell/context.mjs';
import { createEnvironment } from './shell/environment.mjs';
import { TITLE, guidanceFor } from './shell/messages.mjs';
import { createStartupTiming } from './shell/startup-timing.mjs';
import { createTrayController } from './shell/tray-controller.mjs';
import { createUpdateNoticeView } from './update-notice-view.mjs';
import { OVERLAY_HEIGHT, chromeInjectionCss, chromeInjectionScript, contentBounds, themeBackgroundColor, titleBarOverlayOptions } from './window-chrome.mjs';

/**
 * The desktop shell's assembly root. `startShell` makes what the shell shares
 * — its log, its state, its sign-in service, the environment and the boot's
 * clock —, wires the controllers under `shell/` to one another and to the
 * app's events, and runs the boot. Every decision lives in a controller.
 */

const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/**
 * How old the answer of the update check that began at boot may be when a
 * workspace start reads it. An answer that waited through a first run or a long
 * pause says nothing about now: a forced update published in that time must
 * still stop the start, so the start asks again.
 */
const UPDATE_PREFETCH_MAX_AGE_MS = 30_000;

const PACKAGE_ACTIONS = {
  'install-nsis': ['install', '安装更新'],
  'install-zip': ['install', '安装更新'],
  'reveal-nsis': ['locate-nsis', '打开安装包所在文件夹'],
  'reveal-managed': ['locate-managed', '查看安装包'],
  'open-dmg': ['open-dmg', '打开安装包'],
  'open-deb': ['open-deb', '打开系统安装器'],
  'reveal-zip': ['locate-zip', '查看 ZIP'],
};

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
  const { platform, assetsCandidates, markerPath, profile, bindHost, embeddedCommand, exec, loadInstaller, verifyWorkspace, createRuntime, spawnProfile } = options;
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
    createTrayController(shared),
    {
      repairCli, runUpdateCheck, updateModel, canShowUpdateNotice, canRetryUpdate, handleUpdateAction,
      resetAndRetryProfile, retryFirstRun, retryWorkspaceStart, reveal, revealUpdateNotice, quit,
      packageActionLabel,
    },
  );

  /**
   * The updater, resolved once per boot from the package's optional settings.
   * They never block an already-initialized workspace: what cannot be read is
   * left as it is and the answer is null. It is asked for as soon as the window
   * is up, so that the update check is under way while the environment, a first
   * run and the profile check proceed; its answer is still consulted before the
   * workspace starts.
   */
  function prepareUpdater() {
    if (context.update.updaterReady === null) {
      context.update.updaterReady = Promise.resolve().then(async () => {
        const needsUpdater = context.update.updater === null && typeof options.resolveUpdater === 'function';
        if (context.ui.iamDisplayName === null || context.ui.allowedHttpOrigin === null || needsUpdater) {
          try {
            const { directory } = locateEnterpriseAssets({ candidates: assetsCandidates });
            context.ui.iamDisplayName ??= readDesktopPresentation(directory).iamDisplayName;
            context.ui.allowedHttpOrigin ??= readDesktopIamPolicy(directory).allowedHttpOrigin;
            if (needsUpdater) context.update.updater = await options.resolveUpdater(directory);
          } catch {
            // Optional package settings do not block an already-initialized workspace.
          }
        }
        if (context.update.updatePreferences === null && context.update.updater) {
          const { createUpdateNoticeState } = await import('./update-notice-state.mjs');
          context.update.updatePreferences = createUpdateNoticeState({
            path: options.updateStatePath,
            scope: context.update.updater.getScopeKey?.(),
            currentVersion: context.update.updater.getState?.().currentVersion,
            now,
            processRunning: options.updateProcessRunning,
          });
        }
        return context.update.updater;
      }).catch((error) => {
        // A preference store that could not be read is asked again at the next start.
        context.update.updaterReady = null;
        throw error;
      });
    }
    return context.update.updaterReady;
  }

  /**
   * The update check in flight, shared: a caller that arrives while one is under
   * way waits for the same answer, instead of being handed the updater's
   * `checking` state as if it were a result.
   */
  function requestUpdateCheck() {
    if (context.update.updateInFlight === null) {
      const checkStart = performance.now();
      context.update.updateInFlight = context.update.updater.checkForUpdates()
        .then((checked) => {
          timing.stage('updateCheckMs', checkStart);
          return checked;
        })
        .finally(() => {
          context.update.updateInFlight = null;
        });
    }
    return context.update.updateInFlight;
  }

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
    if (closeAction({ platform, trayAttached: context.menu.tray !== null }) === 'quit') void quit({ reason: 'closed' });
  });

  app.on('before-quit', (event) => {
    // Keep the single-instance lock while the installer can still change the profile or CLI registration.
    if (context.lifecycle.quitting && context.firstRun.firstRunInstall === null && context.cli.cliRepair === null) return;
    event.preventDefault();
    void quit({ reason: 'system' });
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

  function requiresFirstRun() {
    return firstRunNeeded({
      markerPath,
      manifestDigest: identifyEmployeePackage({ candidates: assetsCandidates })?.manifestDigest ?? null,
      profile,
      dshVersion: options.dshVersion,
      profileDir: environment.resolvedProfileDir(),
    });
  }

  function reportCliOutcome(outcome, { notify = false } = {}) {
    const status = outcome?.status === 'registered' && platform !== 'win32' && options.loginPathVerified?.() === false
      ? 'path-manual' : outcome?.status;
    if (status === 'registered'
      || (status === 'path-manual' && typeof outcome.commandPath === 'string' && outcome.commandPath !== '')) {
      context.cli.cliOutcome = { ...outcome, status };
    } else {
      const code = typeof outcome?.code === 'string' && /^(?:IAM_CLI_[A-Z0-9_]{1,60}|ASSETS_INVALID)$/u.test(outcome.code)
        ? outcome.code : 'IAM_CLI_TARGET_INCOMPATIBLE';
      context.cli.cliOutcome = { status: 'unavailable', code };
      record(`=== ${now().toISOString()} 命令行工具未启用 (${code}) ===`);
    }
    bridge.refreshTray();
    if (context.lifecycle.quitting || !notify) return;
    const { status: reportedStatus, commandPath } = context.cli.cliOutcome;
    const windows = platform === 'win32';
    const terminal = windows ? 'PowerShell' : '终端';
    const canCopy = reportedStatus === 'path-manual';
    const messages = {
      registered: ['命令行工具可以用了', `请打开新的${terminal}，输入 heluo-forge --version 检查。`],
      'path-manual': ['命令行工具已安装', `请点「复制命令」，再打开${terminal}粘贴运行。`],
      unavailable: ['这次没能修好命令行工具', '小原 Work 可以照常使用。稍后可再试，如果仍然失败，请联系管理员。'],
    };
    const [message, detail] = messages[reportedStatus];
    void electron.dialog.showMessageBox({
      type: 'info',
      title: TITLE,
      message,
      detail,
      buttons: canCopy ? ['复制命令', '关闭'] : ['关闭'],
      cancelId: canCopy ? 1 : 0,
    }).then(({ response }) => {
      if (!canCopy || response !== 0) return;
      // PowerShell treats typographic single quotes as delimiters too.
      const command = windows
        ? `& '${commandPath.replace(/['\u2018-\u201b]/gu, (quote) => quote.repeat(2))}'`
        : `'${commandPath.replaceAll("'", "'\\''")}'`;
      electron.clipboard.writeText(`${command} --version`);
    }).catch(() => {});
  }

  function repairCli({ notify = false, freshEnv = notify } = {}) {
    if (context.lifecycle.quitting || context.firstRun.firstRunInstall !== null) return;
    if (context.cli.cliRepair !== null) return context.cli.cliRepair;
    const candidate = identifyEmployeePackage({ candidates: assetsCandidates });
    if (candidate === null || !employeePackageHasCli(candidate.directory)) {
      if (notify) reportCliOutcome({ code: 'ASSETS_INVALID' }, { notify });
      return;
    }
    const repair = Promise.resolve().then(async () => {
      const env = freshEnv ? ((await environment.refreshEnv()) ?? await environment.ensureEnv()) : await environment.ensureEnv();
      const profileDir = environment.resolvedProfileDir();
      const assets = locateEnterpriseAssets({ candidates: [candidate.directory] });
      if (firstRunNeeded({ markerPath, manifestDigest: assets.manifestDigest, profile, dshVersion: options.dshVersion, profileDir })) {
        fail('IAM_CLI_TARGET_INCOMPATIBLE', 'the desktop profile has no matching installation record');
      }
      const installer = await loadInstaller(assets.installerPath);
      if (context.lifecycle.quitting) return;
      const outcome = await repairProfileCli({
        assets, installer, env, profileDir, cliNode: options.cliNode, loginPathVerified: options.loginPathVerified?.(),
        loginPath: options.loginPath?.(),
      });
      reportCliOutcome(outcome, { notify });
    }).catch((error) => {
      reportCliOutcome({ code: error?.code }, { notify });
    }).finally(() => {
      context.cli.cliRepair = null;
      bridge.refreshTray();
    });
    context.cli.cliRepair = repair;
    bridge.refreshTray();
    return repair;
  }

  /** Register the launcher a first run left for later, beside the workspace that follows it. */
  function reconcileDeferredCli() {
    if (!context.firstRun.deferredCliRepair) return null;
    context.firstRun.deferredCliRepair = false;
    return repairCli();
  }

  /** The installer-driven part: verify the package, install, record the run. */
  async function performFirstRun() {
    const resolvedEnv = await environment.ensureEnv();
    if (context.lifecycle.quitting) return false;
    updateStatusStep(1);
    if (!requiresFirstRun()) return true;
    const assets = locateEnterpriseAssets({ candidates: assetsCandidates });
    log.info('first-run.begin', { package: assets.manifest?.version ?? null });
    if (context.ui.allowedHttpOrigin === null) {
      context.ui.allowedHttpOrigin = readDesktopIamPolicy(assets.directory).allowedHttpOrigin;
    }
    updateStatusStep(2);
    // main.mjs resolves the installer module through a dynamic import: await
    // it, or the profile initializer receives a Promise instead of a module.
    const installer = await loadInstaller(assets.installerPath);
    if (context.lifecycle.quitting) return;
    options.preflightDesktopDelivery?.(installer, assets.pluginDirectory);
    // Resolve pnpm before archiving so quit during that probe leaves the old
    // profile in place.
    const pnpmStore = typeof options.pnpmStore === 'function' ? await options.pnpmStore() : undefined;
    if (context.lifecycle.quitting) return;
    const profileDir = environment.resolvedProfileDir();
    const recordedDshVersion = readFirstRunMarker(markerPath)?.dshVersion;
    const canRebuild = typeof profileDir === 'string' && profileDir !== '' && typeof options.dshVersion === 'string' && options.dshVersion !== '';
    const needsRebuild = canRebuild && typeof recordedDshVersion === 'string' && recordedDshVersion !== '' && recordedDshVersion !== options.dshVersion;
    if (!needsRebuild) invalidatePreviousFirstRunMarker(markerPath, assets.manifestDigest);
    if (canRebuild) {
      if (needsRebuild) {
        await archiveProfileForRebuild({
          assets, env: resolvedEnv, profileDir, markerPath, now, canArchive: () => !context.lifecycle.quitting,
        });
        if (context.lifecycle.quitting) return;
      }
    }
    // The installer is about to change the profile: any check made before it is spent.
    dropWorkspaceVerification();
    const finishing = initializeProfile({
      assets, installer, env: resolvedEnv, exec, scriptExec: options.scriptExec, profile, dsh: embeddedCommand, pnpmStore,
      cliNode: options.cliNode, loginPathVerified: options.loginPathVerified?.(),
      loginPath: options.loginPath?.(),
    }).then(async (outcome) => {
      if (outcome.result.clientSecret === 'pending-discovery') {
        await checkedProfile();
        const verdict = installerVerdict(outcome.result.iamDiscovery);
        context.firstRun.pendingRetry = true;
        record(firstRunDone({ at: now(), outcome }));
        log.info('first-run.waiting-iam', { code: verdict.code });
        bridge.refreshTray();
        const query = statusQuery({ state: 'waiting-iam', code: verdict.code, verdict, log: options.diagnosticLog, action: 'retry-setup' });
        showStatus(query, readDiagnosisTarget({ reason: verdict.reason }));
        return false;
      }
      // Recheck the installed profile before recording setup. Quit waits for this
      // check together with the installer, rather than leaving an independent child.
      // The answer stays for the workspace start that follows: nothing changes the
      // profile in between, so that start does not check a second time.
      await checkedProfile();
      const secretDeliveryDigest = outcome.result.clientSecret === 'provisioned' ? assets.secretDeliveryDigest : null;
      if (writeFirstRunMarker(markerPath, {
        manifestDigest: assets.manifestDigest, profile, dshVersion: options.dshVersion, secretDeliveryDigest,
        clientSecretScopeDigest: outcome.result.clientSecretScopeDigest,
      }) === null) {
        fail('FIRST_RUN_MARKER', 'the first-run record could not be written');
      }
      record(firstRunDone({ at: now(), outcome }));
      const timings = installerTimings(outcome?.result?.timings);
      // The installer's own account is the first-run log's; here is only how it ended and how long its steps took.
      log.info('first-run.done', {
        code: outcome?.code, status: outcome?.result?.status ?? 'UNKNOWN',
        ...(timings === undefined ? {} : { timings }),
      });
      if (assets.manifest.cli !== undefined) {
        // A launcher the installer left for later is registered while the workspace starts.
        if (outcome.result.cli?.status === 'deferred') context.firstRun.deferredCliRepair = true;
        else reportCliOutcome(outcome.result.cli);
      }
      return true;
    });
    context.firstRun.firstRunInstall = finishing;
    try {
      return await finishing;
    } finally {
      context.firstRun.firstRunInstall = null;
    }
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
    if (!stopped || (!needsProfileReset && !retryable)) return report(error);
    context.firstRun.pendingProfileReset = needsProfileReset;
    context.firstRun.pendingWorkspaceRetry = !needsProfileReset;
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
        void report({ code });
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

  /** Tell the event log what an orphan-reclaim attempt concluded; a check that found nothing says nothing. */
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

  /** The lease check before a start: a verified leftover is reclaimed; a failure of the check never blocks the start. */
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
      await prepareUpdater();
      if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
      // Update actions are offered from here on: a setup that is still running has none.
      context.update.updaterReachable = true;
      bridge.refreshTray();
      checked = checkedUpdate === undefined ? await checkBeforeWorkspace() : checkedUpdate;
      if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
      if (checked?.status === 'available' && checked.available?.force === true) {
        void stageDownloadedUpdate();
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
    context.firstRun.pendingWorkspaceRetry = false;
    context.firstRun.pendingProfileReset = false;
    if (platform === 'win32' && context.ui.window !== null) {
      context.ui.window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }));
    }
    bridge.refreshTray();
    loadWorkspacePage(launch, () => {
      confirmProfileStart();
      context.ui.workspaceLoaded = true;
      updatePresentation();
      schedulePeriodicUpdateCheck();
      environment.scheduleLoginEnvRefresh();
      if (checked?.status === 'available') void stageDownloadedUpdate();
    });
    return launch;
  }

  function confirmProfileStart() {
    context.firstRun.resetRetryCount = 0;
    confirmProfileBackup(environment.resolvedProfileDir());
    if (typeof options.dshVersion !== 'string' || options.dshVersion === '') return;
    const marker = readFirstRunMarker(markerPath);
    if (marker === null || (typeof marker.dshVersion === 'string' && marker.dshVersion !== '')) return;
    try {
      writeFirstRunMarker(markerPath, { ...marker, dshVersion: options.dshVersion });
    } catch {
      // A legacy compatible marker can be backfilled on a subsequent startup.
    }
  }

  async function checkBeforeWorkspace() {
    const updater = context.update.updater;
    if (!updater || context.lifecycle.quitting) return null;
    // The check that began at boot is this start's answer while it is new, whether
    // it is still under way or already in; an older one is left behind and the
    // start asks again.
    const prefetched = context.update.updatePrefetch;
    context.update.updatePrefetch = null;
    const checked = await (prefetched !== null && performance.now() - prefetched.at <= UPDATE_PREFETCH_MAX_AGE_MS
      ? prefetched.promise
      : requestUpdateCheck());
    const force = checked?.available?.force;
    log.info('update.check', {
      status: checked?.status ?? null,
      ...(checked?.available?.version === undefined ? {} : { version: checked.available.version }),
      ...(checked?.error == null ? {} : { code: checked.error.code ?? null }),
    });
    if (checked?.status !== 'available' || typeof force !== 'boolean' || context.lifecycle.quitting) return checked;
    context.update.updateVersion = checked.available.version ?? null;
    context.update.updateForce = force;
    context.update.updateOfferRequired = force;
    if (context.update.updateForce) {
      context.update.updateReady = false;
      showStatus({
        state: 'failed',
        code: 'UPDATE_REQUIRED',
        reason: `当前版本过低，正在下载强制更新 ${context.update.updateVersion ?? ''}`.trim(),
      });
      bridge.refreshTray();
    }
    return checked;
  }

  async function stageDownloadedUpdate() {
    const updater = context.update.updater;
    if (!updater || context.lifecycle.quitting) return;
    context.update.updateDownloading = true;
    updatePresentation({ allowAutomatic: false });
    let ready;
    try {
      ready = await updater.downloadUpdate();
    } catch (error) {
      ready = { status: 'error', error };
    } finally {
      context.update.updateDownloading = false;
    }
    if (context.lifecycle.quitting) return;
    log.info('update.download', {
      status: ready?.status ?? null,
      ...(ready.available?.version === undefined ? {} : { version: ready.available.version }),
      ...(ready.error == null ? {} : { code: ready.error.code ?? null }),
    });
    context.update.updateReady = ready.status === 'ready';
    if (ready.status !== 'ready') {
      updateDownloadFailed(ready.error?.code ?? 'UPDATE_DOWNLOAD_FAILED');
      return;
    }
    context.update.updateAvailable = false;
    context.update.updateVersion = ready.available?.version ?? context.update.updateVersion;
    updatePreference((preferences) => preferences.observeOffer(context.update.updateVersion));
    context.update.updateFeedback = null;
    context.update.updateShownVersion = null;
    updatePresentation();
  }

  const updateCheckIntervalMs = options.updateCheckIntervalMs === undefined
    ? DEFAULT_UPDATE_CHECK_INTERVAL_MS
    : options.updateCheckIntervalMs;

  function stopPeriodicUpdateCheck() {
    if (context.update.updateCheckTimer !== null) {
      clearInterval(context.update.updateCheckTimer);
      context.update.updateCheckTimer = null;
    }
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
      await retryWorkspaceStart();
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
      updateIntervalMs: updateCheckIntervalMs,
      onSuspend: () => {
        if (!context.lifecycle.quitting) stopPeriodicUpdateCheck();
      },
      onResume: () => {
        if (context.ui.workspaceLoaded && !context.lifecycle.quitting) schedulePeriodicUpdateCheck();
      },
      onResumeProbe: (info) => {
        void handleResumeProbe(info);
      },
      onResumeUpdateCheck: () => {
        if (context.ui.workspaceLoaded && !context.lifecycle.quitting) void runUpdateCheck({ manual: false });
      },
      onOsShutdown: () => {
        void quit({ reason: 'os-shutdown' });
      },
    });
  }

  function schedulePeriodicUpdateCheck() {
    if (!context.update.updater || context.lifecycle.quitting || context.update.updateCheckTimer !== null) return;
    if (!Number.isFinite(updateCheckIntervalMs) || updateCheckIntervalMs <= 0) return;
    const timer = setInterval(() => {
      void runUpdateCheck({ manual: false });
    }, updateCheckIntervalMs);
    timer.unref?.();
    context.update.updateCheckTimer = timer;
  }

  async function runUpdateCheck({ manual = false } = {}) {
    if (!context.update.updater || !context.update.updaterReachable || context.lifecycle.quitting || context.update.checkingUpdate || context.update.retryingUpdate || context.update.updateOperation) {
      return null;
    }
    if (!manual && (context.update.updateReady || context.update.updateAvailable || context.update.updateDownloading || context.update.updateForce || context.update.updateFeedback !== null)) {
      return null;
    }
    context.update.checkingUpdate = true;
    if (manual) bridge.refreshTray();
    try {
      const checked = await requestUpdateCheck();
      log.info('update.check', {
        status: checked?.status ?? null,
        ...(checked?.available?.version === undefined ? {} : { version: checked.available.version }),
        ...(checked?.error == null ? {} : { code: checked.error.code ?? null }),
        ...(manual ? { trigger: 'manual' } : { trigger: 'periodic' }),
      });
      if (context.lifecycle.quitting) return checked;
      if (checked?.status === 'available') {
        if (checked.available.version !== context.update.updateVersion) context.update.updateExpanded = false;
        if (checked.available.force === true && !context.update.updateOfferRequired) context.update.updateShownVersion = null;
        context.update.updateOfferRequired = checked.available.force === true;
        context.update.updateVersion = checked.available.version;
        if (checked.available.force === true) {
          context.update.updateAvailable = false;
          await stageDownloadedUpdate();
          if (manual && context.update.updateReady) revealUpdateNotice();
        } else {
          context.update.updateAvailable = true;
          context.update.updateReady = false;
          context.update.updateFeedback = null;
          updatePresentation();
          if (manual) revealUpdateNotice();
        }
      } else if (checked?.status === 'idle') {
        context.update.updateAvailable = false;
        context.update.updateReady = false;
        context.update.updateFeedback = null;
        updatePresentation();
        if (manual && context.ui.window) {
          await electron.dialog.showMessageBox(context.ui.window, {
            type: 'info',
            title: TITLE,
            message: '当前已是最新版本',
            ...(options.appVersion ? { detail: `当前版本：v${options.appVersion}` } : {}),
          });
        }
      } else {
        const code = checked?.error?.code ?? 'UPDATE_CHECK_FAILED';
        context.update.updateAvailable = false;
        context.update.updateReady = false;
        if (manual) {
          updateDownloadFailed(code);
          revealUpdateNotice();
        } else {
          log.warn('update.check-failed', { code, trigger: 'periodic' });
        }
      }
      return checked;
    } catch (error) {
      if (!context.lifecycle.quitting) {
        const code = error?.code ?? 'UPDATE_CHECK_FAILED';
        context.update.updateReady = false;
        if (manual) {
          updateDownloadFailed(code);
          revealUpdateNotice();
        } else {
          log.warn('update.check-failed', { code, trigger: 'periodic' });
        }
      }
      return null;
    } finally {
      context.update.checkingUpdate = false;
      if (!context.lifecycle.quitting) bridge.refreshTray();
    }
  }

  function updatePreference(operation) {
    if (context.update.updatePreferences === null) return null;
    try {
      return operation(context.update.updatePreferences);
    } catch {
      record(failureRecord({ at: now(), code: 'UPDATE_NOTICE_STATE_FAILED' }));
      return null;
    }
  }

  function packageAction() {
    if (!context.update.updateReady) return null;
    return context.update.updater.getAction();
  }

  function updateModel() {
    const stored = updatePreference((preferences) => preferences.status(context.update.updateVersion));
    if (stored?.phase === 'updated' && context.ui.workspaceLoaded) context.update.updateSuccess = stored.version;
    if (context.update.updateSuccess !== null) return { phase: 'updated', version: context.update.updateSuccess, primary: 'none' };
    const version = context.update.updateVersion;
    const action = packageAction();
    const [primary = 'none'] = PACKAGE_ACTIONS[action] ?? [];
    const feedback = context.update.updateFeedback ?? (stored?.phase === 'failed' && action !== null ? { phase: 'apply-error' } : null);
    if (feedback?.phase === 'installing') return { phase: 'installing', version, primary: 'none' };
    if (context.update.updateDownloading && context.update.updateAvailable && !context.update.updateReady) return { phase: 'downloading', version, primary: 'none' };
    if (stored?.phase === 'pending' && feedback?.phase !== 'download-error') {
      return { ...stored, primary: action === null ? 'none' : 'locate-package', packageVersion: action === null ? null : version };
    }
    if (feedback !== null) {
      const { phase, problem = '', needsPackage = false } = feedback;
      if (phase === 'download-error') return { phase, version, primary: 'retry-download', needsPackage, problem };
      if (phase === 'opened') return { phase, version, primary: 'exit', canReopen: action === 'open-dmg' || action === 'open-deb' };
      if (phase === 'open-error') return { phase, version, primary: 'retry-open', canLocate: action === 'open-dmg' || action === 'open-deb' };
      if (context.update.updateStopPending) return { phase, version, primary: 'none', problem };
      return { phase, version, primary: primary === 'install' ? 'retry-install' : primary, problem };
    }
    if (context.update.updateAvailable && !context.update.updateReady) {
      return { phase: 'available', version, primary: 'download', canSnooze: !context.update.updateOfferRequired };
    }
    return action === null ? null : { phase: 'ready', version, primary, canSnooze: !context.update.updateOfferRequired };
  }

  function canShowUpdateNotice() {
    return context.ui.workspaceLoaded && !context.update.updateForce && !context.lifecycle.quitting && !context.update.updateNoticeUnavailable
      && typeof options.updatePage === 'string' && options.updatePage !== '';
  }

  function refreshUpdateNotice({ focus = false, allowAutomatic = false } = {}) {
    if (!canShowUpdateNotice() || !context.ui.window?.isVisible() || context.ui.window.isDestroyed()) return;
    const model = updateModel();
    if (model === null) {
      context.update.updateExpanded = false;
      context.update.updateNotice?.hide();
      return;
    }
    if (!context.ui.window.isFocused() && context.update.updateNotice === null) return;
    if (allowAutomatic && !context.update.updateOperation && context.ui.window.isFocused()
      && (model.phase === 'available' || model.phase === 'ready' || model.phase === 'updated')
      && context.update.updateShownVersion !== model.version
      && (model.phase === 'updated' || context.update.updateOfferRequired
        || !updatePreference((preferences) => preferences.isDeferred(model.version)))) {
      context.update.updateExpanded = true;
      context.update.updateShownVersion = model.version;
    }
    if (!context.update.updateExpanded) {
      context.update.updateNotice?.hide();
      return;
    }
    context.update.updateNotice ??= createUpdateNoticeView({
      electron,
      window: context.ui.window,
      workspace: context.ui.content.webContents,
      path: options.updatePage,
      topClearance: context.ui.chrome.frameless ? OVERLAY_HEIGHT : context.ui.chrome.barHeight,
      onAction: (action, expectedPrimary) => handleUpdateAction(action, { fromNotice: true, expectedPrimary }),
      onError: () => {
        context.update.updateNoticeUnavailable = true;
        record(failureRecord({ at: now(), code: 'UPDATE_NOTICE_LOAD_FAILED' }));
        log.error('update.notice-load-failed');
        bridge.refreshTray();
      },
    });
    const expanded = context.update.updateExpanded;
    void context.update.updateNotice.show({
      expanded: expanded ? '1' : '0',
      phase: model.phase,
      version: model.version ?? '',
      packageVersion: model.packageVersion ?? '',
      primary: model.primary,
      problem: model.problem ?? '',
      canLocate: model.canLocate ? '1' : '0',
      canReopen: model.canReopen ? '1' : '0',
      canSnooze: model.canSnooze ? '1' : '0',
      needsPackage: model.needsPackage ? '1' : '0',
      dark: electron.nativeTheme?.shouldUseDarkColors ? '1' : '0',
    }, { focus }).then((shown) => {
      if (shown && expanded && model.phase === 'updated' && context.ui.window?.isFocused()) {
        updatePreference((preferences) => preferences.acknowledgeUpdated(model.version));
      }
    });
  }

  function showRequiredUpdate() {
    const model = updateModel();
    if (model === null) return;
    context.update.updateRequiredPhase = model.phase;
    context.update.updateRequiredPrimary = model.primary;
    showStatus({
      state: 'failed',
      code: 'UPDATE_REQUIRED',
      action: model.phase === 'download-error' ? 'retry-update' : 'apply-update',
      reason: `当前版本需要更新至 ${context.update.updateVersion ?? ''} 后才能进入工作台。`.trim(),
      updateRevision: String(++context.update.updateRequiredRevision),
      updatePrimary: model.primary,
      updatePhase: model.phase,
      updateVersion: model.version ?? '',
      updatePackageVersion: model.packageVersion ?? '',
      updateProblem: model.problem ?? '',
      updateLocate: model.canLocate ? '1' : '0',
      updateReopen: model.canReopen ? '1' : '0',
      updateNeedsPackage: model.needsPackage ? '1' : '0',
      ...(options.diagnosticLog && model.phase.endsWith('-error') ? { log: options.diagnosticLog } : {}),
    });
  }

  function updatePresentation({ focus = false, allowAutomatic = true } = {}) {
    if (context.update.updateForce) showRequiredUpdate();
    else refreshUpdateNotice({ focus, allowAutomatic });
    bridge.refreshTray();
  }

  function updateDownloadFailed(code) {
    context.update.updateFeedback = {
      phase: 'download-error',
      needsPackage: code === 'UPDATE_PACKAGE_CHANGED',
      problem: code === 'UPDATE_DISK_SPACE_LOW' ? 'disk' : '',
    };
    record(failureRecord({ at: now(), code }));
    log.warn('update.download-failed', { code });
    updatePresentation({ allowAutomatic: false });
  }

  function canRetryUpdate() {
    return context.update.updateFeedback?.phase === 'download-error' && !context.update.updateReady && !context.update.retryingUpdate
      && !context.update.updateOperation && !context.lifecycle.quitting;
  }

  async function retryUpdateCheckAndDownload() {
    if (!canRetryUpdate()) return;
    context.update.retryingUpdate = true;
    const required = context.update.updateForce;
    if (required) showStatus({ state: 'failed', code: 'UPDATE_REQUIRED', reason: '正在检查强制更新。' });
    bridge.refreshTray();
    try {
      const checked = required ? await checkBeforeWorkspace() : await requestUpdateCheck();
      if (context.lifecycle.quitting) return;
      if (!required) {
        if (checked?.status === 'available') {
          if (checked.available.version !== context.update.updateVersion) context.update.updateExpanded = false;
          if (checked.available.force === true && !context.update.updateOfferRequired) context.update.updateShownVersion = null;
          context.update.updateOfferRequired = checked.available.force === true;
          context.update.updateVersion = checked.available.version;
          context.update.updateAvailable = checked.available.force !== true;
          context.update.updateFeedback = null;
          await stageDownloadedUpdate();
        } else if (checked?.status === 'idle') {
          context.update.updateAvailable = false;
          context.update.updateFeedback = null;
          updatePresentation();
        } else {
          updateDownloadFailed(checked?.error?.code ?? 'UPDATE_CHECK_FAILED');
        }
        return;
      }
      if (checked?.status === 'available' && checked.available?.force === true) {
        await stageDownloadedUpdate();
        return;
      }
      // A completed check returns idle when the current version needs no update.
      const canContinue = checked?.status === 'idle'
        || (checked?.status === 'available' && checked.available?.force === false);
      if (!canContinue) {
        updateDownloadFailed(checked?.error?.code ?? 'UPDATE_CHECK_FAILED');
        return;
      }
      context.update.updateForce = false;
      context.update.updateFeedback = null;
      bridge.refreshTray();
      if (context.workspace.runtime === null) {
        showStatus({ state: 'starting' });
        await startWorkspace({ checkedUpdate: checked });
      }
    } catch (error) {
      if (!context.lifecycle.quitting) updateDownloadFailed(error?.code ?? 'UPDATE_CHECK_FAILED');
    } finally {
      context.update.retryingUpdate = false;
      if (!context.lifecycle.quitting) bridge.refreshTray();
    }
  }

  async function handleUpdateAction(action, { fromNotice = false, expectedPrimary } = {}) {
    if (context.lifecycle.quitting || context.update.updateOperation || (fromNotice && !context.ui.workspaceLoaded)) return;
    const model = updateModel();
    if (model === null) return;
    if (expectedPrimary !== undefined && expectedPrimary !== model.primary) {
      updatePresentation();
      return;
    }
    if (action === 'toggle') {
      if (model.phase === 'updated' && context.update.updateExpanded) {
        context.update.updateSuccess = null;
        context.ui.content.webContents.focus();
      }
      context.update.updateExpanded = !context.update.updateExpanded;
      updatePresentation({ focus: true, allowAutomatic: false });
      return;
    }
    if (action === 'snooze' && model.canSnooze) {
      const saved = updatePreference((preferences) => { preferences.defer(model.version); return true; });
      context.update.updateExpanded = false;
      context.update.updateShownVersion = saved ? null : model.version;
      updatePresentation({ focus: true, allowAutomatic: false });
      return;
    }
    if (action !== 'primary' && action !== 'locate' && action !== 'reopen') return;
    if (action === 'locate' && !model.canLocate) return;
    if (action === 'reopen' && !model.canReopen) return;
    const primary = action === 'locate' ? 'locate-package' : action === 'reopen' ? 'retry-open' : model.primary;
    if (primary === 'none') return;
    log.info('update.action', { action: primary, version: model.version });
    if (primary === 'download') {
      context.update.updateDownloading = true;
      context.update.updateFeedback = null;
      updatePresentation({ focus: fromNotice, allowAutomatic: false });
      await stageDownloadedUpdate();
      bridge.refreshTray();
      return;
    }
    if (primary === 'retry-download') {
      await retryUpdateCheckAndDownload();
      return;
    }
    context.update.updateOperation = true;
    try {
      if (primary === 'install' || primary === 'retry-install') await applyPendingUpdate(model.version);
      else if (primary === 'exit') await quit({ fromUpdate: true });
      else {
        const result = await context.update.updater.openUpdatePackage({
          openPath: (target) => electron.shell.openPath(target),
          showInFolder: options.showInFolder ?? ((target) => electron.shell.showItemInFolder(target)),
          reveal: primary === 'locate-package',
        });
        if (result.action === 'open-dmg' || result.action === 'open-deb') {
          context.update.updateFeedback = { phase: 'opened' };
        }
        updatePresentation({ focus: fromNotice, allowAutomatic: false });
      }
    } catch (error) {
      if (error?.code === 'UPDATE_PACKAGE_CHANGED') {
        context.update.updateReady = false;
        updateDownloadFailed(error.code);
      } else if (primary !== 'exit') {
        context.update.updateFeedback = { phase: 'open-error' };
        updatePresentation({ focus: fromNotice, allowAutomatic: false });
      }
    } finally {
      context.update.updateOperation = false;
    }
  }

  async function restartWorkspaceAfterUpdate(runtime) {
    if (runtime === null || context.workspace.runtime !== runtime || context.update.updateForce || context.lifecycle.quitting) return;
    context.workspace.runtime = null;
    showStatus({ state: 'starting' });
    await startWorkspace({ checkedUpdate: { status: 'idle' } });
  }

  async function applyPendingUpdate(version) {
    const runtime = context.workspace.runtime;
    let stopped = false;
    let lateStop = null;
    let began = false;
    let confirmed = false;
    const beginInstall = () => {
      const saved = updatePreference((preferences) => { preferences.beginInstall(version); return true; });
      if (!saved) fail('UPDATE_NOTICE_STATE_FAILED', 'could not record the installation attempt');
      began = true;
    };
    try {
      const { response } = await electron.dialog.showMessageBox(context.ui.window, {
        type: 'question',
        title: TITLE,
        message: `安装 ${version?.startsWith('v') ? version : `v${version}`} 需要退出小原 Work。进行中的任务可能中断。`,
        buttons: ['退出并安装', '继续工作'],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0 || context.lifecycle.quitting) return;
      confirmed = true;
      log.info('update.apply', { version });
      context.update.updateFeedback = { phase: 'installing' };
      updatePresentation({ allowAutomatic: false });
      const result = await context.update.updater.applyUpdate({
        stopRuntime: async () => {
          await cancelIamLogin();
          stopped = await stopRuntimeBounded((completion) => { lateStop = completion; });
          if (!stopped) fail('UPDATE_STOP_FAILED', 'the workspace is still running');
          if (options.prepareDesktopRollback !== undefined) await options.prepareDesktopRollback();
        },
        spawnInstaller: options.spawnInstaller && ((...args) => {
          beginInstall();
          return options.spawnInstaller(...args);
        }),
        applyZipUpdate: options.applyZipUpdate && ((path) => options.applyZipUpdate(path, { beforeHandoff: beginInstall })),
      });
      if (result.processId !== undefined) updatePreference((preferences) => preferences.setInstallerPid(result.processId));
      context.lifecycle.quitting = true;
      stopPeriodicUpdateCheck();
      log.info('app.quit', { reason: 'update', version });
      app.quit();
    } catch (error) {
      if (!confirmed || context.lifecycle.quitting) return;
      log.warn('update.apply-failed', { code: error?.code ?? 'UPDATE_APPLY_FAILED' });
      if (began) updatePreference((preferences) => preferences.failInstall());
      context.update.updateStopPending = lateStop !== null;
      if (error?.code === 'UPDATE_PACKAGE_CHANGED') {
        context.update.updateReady = false;
        updateDownloadFailed(error.code);
      } else if (error?.code === 'UPDATE_INSTALL_SCOPE_CHANGED' || error?.code === 'UPDATE_MANUAL_INSTALL_REQUIRED') {
        context.update.updateFeedback = null;
        updatePresentation({ focus: true, allowAutomatic: false });
      } else {
        const problem = new Map([
          ['UPDATE_STOP_FAILED', 'stop'], ['UPDATE_NOTICE_STATE_FAILED', 'record'],
          ['UPDATE_ROLLBACK_PREPARE_FAILED', 'rollback'], ['EACCES', 'permission'],
        ]).get(error?.code) ?? 'start';
        context.update.updateFeedback = { phase: 'apply-error', problem };
        record(failureRecord({ at: now(), code: error?.code ?? 'UPDATE_APPLY_FAILED' }));
        updatePresentation({ focus: true, allowAutomatic: false });
      }
      if (stopped) await restartWorkspaceAfterUpdate(runtime);
      if (lateStop !== null) {
        void lateStop.then(async (exited) => {
          context.update.updateStopPending = false;
          if (context.lifecycle.quitting) return;
          if (exited) {
            context.update.updateFeedback = null;
            await restartWorkspaceAfterUpdate(runtime);
          } else {
            updatePresentation({ allowAutomatic: false });
          }
        }).catch(report);
      }
    }
  }

  function firstRunFailureAction(error) {
    if (error?.code !== 'FIRST_RUN_FAILED') return 'retry-setup';
    if (installerVerdict(error?.details)?.code !== 'FOUNDATION_TRANSACTION_LOCKED') return 'retry-setup';
    if (context.firstRun.resetRetryCount >= 2) return 'retry-setup';
    return inspectFoundationLock(environment.resolvedProfileDir()).recoverable ? 'reset-setup' : 'retry-setup';
  }

  /** Tray-driven reset when the local profile has plugins incompatible with the embedded dsh runtime. */
  async function resetAndRetryProfile() {
    if (!context.firstRun.pendingProfileReset || context.firstRun.retrying || context.lifecycle.quitting || context.workspace.runtime !== null) return;
    context.firstRun.pendingProfileReset = false;
    context.firstRun.resetRetryCount += 1;
    try {
      // Verify rebuild assets are intact before moving the existing profile or marker.
      const assets = locateEnterpriseAssets({ candidates: assetsCandidates });
      const env = await environment.ensureEnv();
      if (options.preflightDesktopDelivery !== undefined) {
        const installer = await loadInstaller(assets.installerPath);
        if (context.lifecycle.quitting) return;
        options.preflightDesktopDelivery(installer, assets.pluginDirectory);
      }
      await archiveProfileForRebuild({
        assets, env, profileDir: environment.resolvedProfileDir(), markerPath, clearRecoveryLock: true, now, canArchive: () => !context.lifecycle.quitting,
      });
      if (context.lifecycle.quitting) return;
    } catch (error) {
      context.firstRun.pendingProfileReset = true;
      bridge.refreshTray();
      showFailure(error);
      return;
    }
    await retryFirstRun();
  }

  /** Tray or in-page retry: the same idempotent first run, then the normal start. */
  async function retryFirstRun() {
    if (context.firstRun.retrying || context.workspace.runtime !== null || context.lifecycle.quitting) return;
    context.firstRun.retrying = true;
    context.firstRun.pendingRetry = false;
    context.firstRun.pendingProfileReset = false;
    bridge.refreshTray();
    showStatus({ state: 'initializing', step: '1' });
    try {
      await environment.ensureEnv();
      if (context.lifecycle.quitting) return;
      const ready = await performFirstRun();
      if (!ready || context.lifecycle.quitting) return;
      // A launcher left for later is registered while the workspace starts, as after a first run at boot.
      const repair = reconcileDeferredCli();
      await startWorkspace({ advanceStep: true });
      if (repair !== null) await repair;
    } catch (error) {
      if (context.lifecycle.quitting) return;
      if (context.workspace.runtime !== null) {
        await report(error);
        return;
      }
      const action = firstRunFailureAction(error);
      context.firstRun.pendingProfileReset = action === 'reset-setup';
      context.firstRun.pendingRetry = action !== 'reset-setup';
      bridge.refreshTray();
      showFailure(error, action);
    } finally {
      context.firstRun.retrying = false;
    }
  }

  /** Tray or in-page retry for recoverable non-first-run workspace startup failures. */
  async function retryWorkspaceStart() {
    if (context.firstRun.retrying || context.workspace.runtime !== null || context.lifecycle.quitting) return;
    context.firstRun.retrying = true;
    context.firstRun.pendingWorkspaceRetry = false;
    bridge.refreshTray();
    showStatus({ state: 'starting' });
    try {
      await environment.ensureEnv();
      if (context.lifecycle.quitting) return;
      await startWorkspace({ advanceStep: false });
    } catch (error) {
      if (!context.lifecycle.quitting) await report(error);
    } finally {
      context.firstRun.retrying = false;
    }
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
    let needed = requiresFirstRun();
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
    void prepareUpdater().then((updater) => {
      if (updater !== null && !context.lifecycle.quitting) {
        context.update.updatePrefetch = { at: performance.now(), promise: requestUpdateCheck() };
        void context.update.updatePrefetch.promise.catch(() => {});
      }
    }, () => {});
    try {
      const envStart = performance.now();
      await environment.ensureEnv();
      timing.stage('envMs', envStart);
      if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
      const resolvedNeeded = requiresFirstRun();
      if (resolvedNeeded !== needed) {
        needed = resolvedNeeded;
        showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
      }
      let cliRepairPromise = null;
      if (needed) {
        const firstRunStart = performance.now();
        const ready = await performFirstRun();
        timing.stage('firstRunMs', firstRunStart);
        if (!ready && !context.lifecycle.quitting) return { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true };
        // A launcher the first run left for later is registered while the workspace starts.
        cliRepairPromise = reconcileDeferredCli();
      } else {
        // Reconcile the CLI launcher in parallel with workspace startup so daily launches do not stall on it.
        cliRepairPromise = repairCli();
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
      const action = firstRunFailureAction(error);
      context.firstRun.pendingProfileReset = action === 'reset-setup';
      context.firstRun.pendingRetry = action !== 'reset-setup';
      bridge.refreshTray();
      const code = showFailure(error, action);
      return { started: false, code, retryable: true };
    }
  }

  async function report(error) {
    const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
    // With the service's record when there is one: how it ended and what it printed.
    record(failureRecord({ at: now(), code, message: error?.message, service: context.workspace.runtime?.snapshot() }));
    log.error('app.fatal', { code, ...(error?.message === undefined ? {} : { message: error.message }) });
    context.lifecycle.quitting = true;
    // No workspace will start from here: a check under way is ended, unless the
    // first run is still waiting for it, and the boot's stages are told.
    if (context.firstRun.firstRunInstall === null) dropWorkspaceVerification();
    timing.tell(code);
    stopPeriodicUpdateCheck();
    context.lifecycle.powerMonitor?.dispose();
    context.lifecycle.powerMonitor = null;
    environment.stopLoginEnvRefresh();
    await cancelIamLogin();
    // The service was asked to leave already, or it has left. The user is not
    // kept waiting on it: after `failureStopWaitMs` the failure is shown anyway.
    if (context.workspace.runtime !== null && context.workspace.runtimeStopAttempted !== context.workspace.runtime) {
      await stopRuntimeBounded();
    }
    try {
      const { response } = await electron.dialog.showMessageBox({
        type: 'error',
        title: TITLE,
        message: '小原 Work 没能打开',
        detail: guidanceFor(code) ?? guidanceFor('UNKNOWN'),
        buttons: bridge.hasLogDirectory() ? ['关闭', '打开日志文件夹'] : ['关闭'],
        cancelId: 0,
      });
      if (response === 1 && bridge.hasLogDirectory()) await bridge.openLogDirectory();
    } catch {
      // Nothing can be shown (no display, a dialog that fails): the app still leaves.
    }
    app.quit();
    return { started: false, code };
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
        refreshUpdateNotice();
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
          if (context.ui.statusAction === 'retry-update' && currentUpdatePage && canRetryUpdate()) {
            void retryUpdateCheckAndDownload();
          }
        } else if (context.ui.statusAction === 'retry-setup' && context.firstRun.pendingRetry) {
          void retryFirstRun();
        } else if (context.ui.statusAction === 'retry-workspace' && context.firstRun.pendingWorkspaceRetry) {
          void retryWorkspaceStart();
        }
      } else if (parsed.hash === '#heluo-reset-retry' && context.ui.statusAction === 'reset-setup' && context.firstRun.pendingProfileReset) {
        void resetAndRetryProfile();
      } else if (parsed.hash === '#heluo-apply-update' && context.ui.statusAction === 'apply-update' && currentUpdatePage
        && context.update.updateRequiredPhase !== 'opened') {
        void handleUpdateAction('primary', { expectedPrimary: context.update.updateRequiredPrimary });
      } else if (parsed.hash === '#heluo-exit-update' && context.ui.statusAction === 'apply-update' && currentUpdatePage
        && context.update.updateRequiredPhase === 'opened') {
        void handleUpdateAction('primary', { expectedPrimary: 'exit' });
      } else if (parsed.hash === '#heluo-locate-update' && context.ui.statusAction === 'apply-update' && currentUpdatePage) {
        void handleUpdateAction('locate');
      } else if (parsed.hash === '#heluo-reopen-update' && context.ui.statusAction === 'apply-update' && currentUpdatePage) {
        void handleUpdateAction('reopen');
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
        || (input.code !== 'KeyU' && input.key?.toLowerCase() !== 'u') || updateModel() === null) return;
      event.preventDefault();
      revealUpdateNotice();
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
      if (action === 'quit' && !context.lifecycle.quitting) void quit({ reason: 'close' });
      else window.hide();
    });
    window.on('resize', layoutContent);
    window.on('focus', () => {
      syncWindowsChromeState({ focused: true });
      content.webContents.focus();
      if (context.update.updateForce && context.update.updateRequiredPhase === 'pending' && updateModel()?.phase !== 'pending') {
        updatePresentation();
        return;
      }
      refreshUpdateNotice({ allowAutomatic: true });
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

  function revealUpdateNotice() {
    if (!canShowUpdateNotice() || updateModel() === null) return;
    reveal();
    context.update.updateExpanded = true;
    refreshUpdateNotice({ focus: true });
  }

  /**
   * Leave: the installer, if one is running, is waited for; then the web
   * profile is stopped, and the app leaves only once it has. Nothing is asked
   * on the way — `reason` says who asked.
   */
  async function quit({ fromUpdate = false, reason = 'system' } = {}) {
    if (context.lifecycle.quitting || (context.update.updateOperation && !fromUpdate)) return;
    const finishing = context.firstRun.firstRunInstall;
    const cliRepairing = context.cli.cliRepair;
    log.info('app.quit', { reason, firstRun: finishing !== null, runtime: context.workspace.runtime !== null });
    if (finishing !== null) showStatus({ state: 'finishing-setup' });
    context.lifecycle.quitting = true;
    // A profile check that no workspace start will read is ended now. The one a
    // first run is still waiting for is not: that run finishes with its answer.
    const droppedVerification = finishing === null ? dropWorkspaceVerification() : null;
    stopPeriodicUpdateCheck();
    context.lifecycle.powerMonitor?.dispose();
    context.lifecycle.powerMonitor = null;
    environment.stopLoginEnvRefresh();
    await cancelIamLogin();
    if (finishing !== null) {
      try {
        await finishing;
      } catch (error) {
        showFailure(error);
      }
    }
    if (droppedVerification !== null) {
      let timer = null;
      const wait = new Promise((resolveWait) => {
        timer = setTimeout(resolveWait, options.failureStopWaitMs ?? 5_000);
      });
      await Promise.race([droppedVerification, wait]);
      clearTimeout(timer);
    }
    if (cliRepairing !== null) await cliRepairing;
    // The app leaves only once the web profile has. A stop that never completes keeps the app alive.
    if (context.workspace.runtime !== null) await context.workspace.runtime.stop();
    app.quit();
  }

  /** The installed package's action as the tray spells it; undefined without a downloaded package. */
  function packageActionLabel() {
    return PACKAGE_ACTIONS[packageAction()]?.[1];
  }

  return { outcome: Promise.resolve().then(() => app.whenReady()).then(boot).catch(report) };
}
