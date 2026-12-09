import { appendDiagnostic, iamLoginRecord } from './diagnostic.mjs';
import { closeAction } from './lifecycle.mjs';
import { silentShellLog } from './log.mjs';
import { assertBindHost } from './loopback.mjs';
import { createPowerMonitor } from './power-monitor.mjs';
import { createShellContext } from './shell/context.mjs';
import { createEnvironment } from './shell/environment.mjs';
import { createFirstRunController } from './shell/first-run-controller.mjs';
import { createLifecycleController } from './shell/lifecycle-controller.mjs';
import { createStartupTiming } from './shell/startup-timing.mjs';
import { createTrayController } from './shell/tray-controller.mjs';
import { createUpdateController } from './shell/update-controller.mjs';
import { createWindowController } from './shell/window-controller.mjs';
import { createWorkspaceController } from './shell/workspace-controller.mjs';

/**
 * The desktop shell's assembly root. `startShell` makes what the shell shares
 * — its log, its state, its sign-in service, the environment and the boot's
 * clock —, wires the controllers under `shell/` to one another and to the
 * app's events, and runs the boot. Every decision lives in a controller.
 */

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
 *   pnpmStore?: Function, verifyCoremailPayload?: Function, preflightCoremail?: Function, prepareCoremail?: Function,
 *   profileDir?: string, resolveProfileDir?: Function, dshVersion?: string, cliNode?: string,
 *   probeIam?: Function, allowMockIam?: boolean, iamWindowSizePath?: string, log?: object, appVersion?: string}} options
 *   `log` is the shell's log (`log.mjs`); without one, nothing is written.
 * @returns {{outcome: Promise<{started: boolean, origin?: string, code?: string, retryable?: boolean}>}}
 */
export function startShell(electron, options) {
  const { app } = electron;
  const { platform, bindHost } = options;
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

  let coremailConnect = null;
  let coremailConnectLoading = null;
  let coremailConnectEpoch = 0;

  function loadCoremailConnect() {
    if (coremailConnectLoading !== null) return coremailConnectLoading;
    const loading = import('./coremail-connect.mjs').then(({ createDesktopCoremailConnect }) => {
      coremailConnect = createDesktopCoremailConnect(electron, {
        platform,
        onEvent: ({ type, ...detail }) => log.info('coremail.connect', { event: type, ...detail }),
      });
      return coremailConnect;
    });
    coremailConnectLoading = loading.catch((error) => {
      coremailConnectLoading = null;
      throw error;
    });
    return coremailConnectLoading;
  }

  function openCoremailConnect(input) {
    if (coremailConnect !== null) {
      coremailConnect.open(input);
      return;
    }
    const epoch = coremailConnectEpoch;
    void loadCoremailConnect()
      .then((modal) => {
        if (epoch === coremailConnectEpoch && !context.lifecycle.quitting) modal.open(input);
      }, (error) => log.error('coremail.connect-load-failed', { ...(typeof error?.code === 'string' ? { code: error.code } : {}) }));
  }

  function cancelCoremailConnect() {
    coremailConnectEpoch += 1;
    return coremailConnect?.cancel();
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
  const shared = { electron, options, context, log, now, record, elapsedMs, iamLogin: { open: openIamLogin, cancel: cancelIamLogin }, coremailConnect: { open: openCoremailConnect, cancel: cancelCoremailConnect }, environment, timing, bridge };
  // The controllers, each made with the same shared dependencies; what each one returns is what the others may ask of it.
  Object.assign(bridge,
    createLifecycleController(shared),
    createTrayController(shared),
    createUpdateController(shared),
    createFirstRunController(shared),
    createWindowController(shared),
    createWorkspaceController(shared),
  );

  if (app.requestSingleInstanceLock() === false) {
    // Another copy owns the profile; starting a second web profile would collide with it.
    log.info('app.another-instance');
    app.quit();
    return { outcome: Promise.resolve({ started: false, code: 'ANOTHER_INSTANCE' }) };
  }

  app.on('second-instance', () => {
    log.info('app.launched-again');
    bridge.reveal();
  });

  if (platform === 'darwin') {
    app.on('activate', (_event, hasVisibleWindows) => {
      if (!hasVisibleWindows) bridge.reveal();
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
        void bridge.handleResumeProbe(info);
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
    bridge.openWindow();
    bridge.refreshTray();
    mountPowerMonitor();
    bridge.showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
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
        bridge.showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
      }
      let assets = null;
      let cliRepairPromise = null;
      if (needed) {
        const firstRunStart = performance.now();
        assets = await bridge.performFirstRun();
        timing.stage('firstRunMs', firstRunStart);
        if (!assets && !context.lifecycle.quitting) return { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true };
        // A launcher the first run left for later is registered while the workspace starts.
        cliRepairPromise = bridge.reconcileDeferredCli();
      } else {
        // Reconcile the CLI launcher in parallel with workspace startup so daily launches do not stall on it.
        cliRepairPromise = bridge.repairCli();
      }
      if (context.lifecycle.quitting) return { started: false, code: 'STOPPED' };
      const launch = await bridge.startWorkspace({ advanceStep: needed, assets: assets ?? undefined });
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
      const code = bridge.showFailure(error, action);
      return { started: false, code, retryable: true };
    }
  }

  return { outcome: Promise.resolve().then(() => app.whenReady()).then(boot).catch(bridge.report) };
}
