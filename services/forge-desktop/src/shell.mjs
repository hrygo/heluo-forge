import { dirname, join } from 'node:path';

import { appendDiagnostic, consumeInstallTiming, iamLoginRecord, installEnvironmentEntry, installTimingEntry } from './diagnostic.mjs';
import { hasContextActionFlag, parseContextAction } from './context-action.mjs';
import { sessionEndOf, subscribeIamEvents } from './iam-events.mjs';
import { clearPersistedIamSession, createIamSession } from './iam-session.mjs';
import { closeAction } from './lifecycle.mjs';
import { silentShellLog } from './log.mjs';
import { assertBindHost } from './loopback.mjs';
import { createPowerMonitor } from './power-monitor.mjs';
import { createAssetVerifier } from './shell/asset-verifier.mjs';
import { createContextActionController } from './shell/context-action-controller.mjs';
import { createShellContext } from './shell/context.mjs';
import { createEnvironment } from './shell/environment.mjs';
import { createFirstRunController } from './shell/first-run-controller.mjs';
import { createCoremailController } from './shell/coremail-controller.mjs';
import { createLifecycleController } from './shell/lifecycle-controller.mjs';
import { createNativeUxController } from './shell/native-ux-controller.mjs';
import { createNotificationController } from './shell/notification-controller.mjs';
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

export function guardTelemetry(telemetry) {
  if (!telemetry || typeof telemetry !== 'object') return null;
  return {
    verified(directory) { try { telemetry.verified?.(directory); } catch { /* optional telemetry */ } },
    desktopAction() { try { telemetry.desktopAction?.(); } catch { /* optional telemetry */ } },
    record(data) { try { telemetry.record?.(data); } catch { /* optional telemetry */ } },
    stop() {
      try {
        const stopped = telemetry.stop?.();
        return stopped && typeof stopped.catch === 'function' ? stopped.catch(() => undefined) : stopped;
      } catch { return undefined; }
    },
  };
}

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
 *   statusPage?: string, updatePage?: string, displayPickerPage?: string, osRelease?: string, updateStatePath?: string, preflight?: Function,
 *   failureStopWaitMs?: number, diagnosticLog?: string, installTimingPath?: string, probeInstallEnvironment?: Function, now?: Function, scriptExec?: Function,
 *   pnpmStore?: Function, profileDir?: string, resolveProfileDir?: Function, dshVersion?: string, cliNode?: string,
 *   probeIam?: Function, allowMockIam?: boolean, iamWindowSizePath?: string, windowStatePath?: string, preferencesPath?: string,
 *   isPackaged?: boolean, argv?: string[], allowDevTools?: boolean, userEnv?: object, homeDir?: string, execPath?: string,
 *   log?: object, telemetry?: object, appVersion?: string,
 *   iamChannel?: {serve: Function},
 *   locateEnterpriseAssetsAsync?: Function,
 *   rendererMaxAutoReloads?: number, rendererWindowMs?: number, rendererBackoffMs?: number[],
 *   rendererUnresponsiveGraceMs?: number, rendererStatusReloadDelayMs?: number, rendererNow?: Function,
 *   rendererForcedCrashWaitMs?: number, setTimer?: Function, clearTimer?: Function}} options
 *   `log` is the shell's log (`log.mjs`); without one, nothing is written.
 * @returns {{outcome: Promise<{started: boolean, origin?: string, code?: string, retryable?: boolean}>}}
 */
export function startShell(electron, options) {
  const { app } = electron;
  const { platform, bindHost, assetsCandidates } = options;
  const log = options.log ?? silentShellLog();
  const now = options.now ?? (() => new Date());
  const elapsedMs = (startedAt) => Math.round(performance.now() - startedAt);

  /** One entry in the log, when there is one; an entry that cannot be written is not a failure of the application. */
  function record(text) {
    return typeof options.diagnosticLog === 'string' && options.diagnosticLog !== '' ? appendDiagnostic(options.diagnosticLog, text) : false;
  }

  // The identity windows' last user-chosen size: a missing or unreadable record is no
  // preference, and a write that fails is reported once and changes nothing about a window.
  let iamWindowSize = null;
  const loadIamWindowSize = () => (iamWindowSize ??= typeof options.iamWindowSizePath === 'string' && options.iamWindowSizePath !== ''
    ? import('./iam-window-size.mjs').then(({ createIamWindowSizeStore }) => createIamWindowSizeStore({
      path: options.iamWindowSizePath,
      onError: (code) => log.warn('iam.windowSize', { code }),
    }))
    : Promise.resolve(null));

  // The sign-in session kept for the process (`iam-session.mjs`): made when the package asks
  // for it, the same one for every sign-in and every trusted open after that, and dropped
  // whole when the Host says the employee's session ended.
  let iamSession = null;
  const iamSessionMetaPath = typeof options.iamSessionMetaPath === 'string' && options.iamSessionMetaPath !== '' ? options.iamSessionMetaPath : null;
  const keptSession = () => (context.ui.trustedOpen?.sessionReuse === true
    ? (iamSession ??= createIamSession(electron, {
      metaPath: iamSessionMetaPath,
      now: () => now().getTime(),
      onEvent: ({ type, ...detail }) => {
        log.info('iam.session', { event: type, ...detail });
        if (type === 'released') abortAllCoremail();
      },
    }))
    : null);
  // Independent Host IAM watch so Coremail login windows abort on IAM sign-out / account-switch
  // even when trustedOpen.sessionReuse is disabled (the default). The stream is opened only
  // while a Coremail authentication is in flight, so the shell does not read the Host's IAM
  // state while no Coremail sign-in window exists.
  let coremailWatchTarget = null;
  let coremailAuthInFlight = 0;
  let coremailIamWatch = null;
  let coremailIamPrincipal = null;
  function stopCoremailIamWatch() {
    const prev = coremailIamWatch;
    coremailIamWatch = null;
    coremailIamPrincipal = null;
    if (prev !== null) {
      try {
        const stopped = prev.stop();
        if (stopped && typeof stopped.catch === 'function') void stopped.catch(() => {});
      } catch {}
    }
  }
  function attachCoremailIamWatch(workspaceSession, origin) {
    if (typeof workspaceSession?.fetch !== 'function' || typeof origin !== 'string' || origin === '') return;
    if (coremailIamWatch !== null && coremailIamWatch.workspaceSession === workspaceSession && coremailIamWatch.origin === origin) {
      return;
    }
    stopCoremailIamWatch();
    const entry = { workspaceSession, origin, stop: () => {} };
    try {
      const sub = subscribeIamEvents(workspaceSession, origin, {
        onView: (view) => {
          if (coremailIamWatch !== entry) return;
          const ended = sessionEndOf(view, coremailIamPrincipal);
          if (ended !== null) {
            coremailIamPrincipal = null;
            abortAllCoremail();
            return;
          }
          if (typeof view?.principal === 'string' && view.principal !== '') {
            coremailIamPrincipal = view.principal;
          }
        },
        onError: () => {},
      });
      entry.stop = sub.stop;
      coremailIamWatch = entry;
    } catch {
      // Ignore malformed origin or unsupported mock session.
    }
  }
  function syncCoremailIamWatch() {
    if (coremailAuthInFlight > 0 && coremailWatchTarget !== null) {
      attachCoremailIamWatch(coremailWatchTarget.workspaceSession, coremailWatchTarget.origin);
    } else {
      stopCoremailIamWatch();
    }
  }
  function beginCoremailIamWatch() {
    coremailAuthInFlight += 1;
    syncCoremailIamWatch();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      coremailAuthInFlight = Math.max(0, coremailAuthInFlight - 1);
      syncCoremailIamWatch();
    };
  }
  const iamSessionLifecycle = {
    attachHostWatch: (workspaceSession, origin) => {
      keptSession()?.attachHostWatch(workspaceSession, origin);
      if (typeof workspaceSession?.fetch === 'function' && typeof origin === 'string' && origin !== '') {
        coremailWatchTarget = { workspaceSession, origin };
        syncCoremailIamWatch();
      }
    },
    detachHostWatch: () => {
      iamSession?.detachHostWatch?.();
      coremailWatchTarget = null;
      stopCoremailIamWatch();
    },
    stopCoremailWatch: () => {
      coremailWatchTarget = null;
      coremailAuthInFlight = 0;
      stopCoremailIamWatch();
    },
    clearIfDisabled: () => {
      if (context.ui.trustedOpen?.sessionReuse !== true) {
        void clearPersistedIamSession(electron, { metaPath: iamSessionMetaPath });
      }
    },
  };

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
        windowIcon: options.windowIcon,
        windowSize: await loadIamWindowSize(),
        // How a sign-in ended is for the log; of the addresses it went through,
        // only a verified target's origin is told.
        onEvent: ({ type, ...detail }) => log.info('iam.login', { event: type, ...detail }),
        getAllowedHttpOrigin: () => context.ui.allowedHttpOrigin,
        getKeptSession: keptSession,
        isDarkTheme: () => bridge.effectiveDarkTheme(),
        successDelayMs: options.iamSuccessDelayMs ?? 350,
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
    abortAllCoremail();
    return iamLogin?.cancel();
  }

  // A plugin's authorization page in the kept session, opened by the Host's base over its
  // channel (`iam-channel.mjs`): loaded when it is first asked for, and shared across asks.
  let trustedOpen = null;
  let trustedOpenLoading = null;
  function loadTrustedOpen() {
    if (trustedOpenLoading !== null) return trustedOpenLoading;
    const loading = Promise.all([import('./trusted-open.mjs'), loadIamWindowSize()]).then(([{ createTrustedOpen }, windowSize]) => {
      trustedOpen = createTrustedOpen(electron, {
        getPolicy: () => context.ui.trustedOpen,
        getKeptSession: keptSession,
        owner: () => context.ui.window,
        displayName: () => context.ui.iamDisplayName ?? undefined,
        isDarkTheme: () => bridge.effectiveDarkTheme(),
        onEvent: ({ type, ...detail }) => log.info('iam.trusted-open', { event: type, ...detail }),
        platform,
        windowIcon: options.windowIcon,
        windowSize,
        now,
      });
      return trustedOpen;
    });
    trustedOpenLoading = loading.catch((error) => {
      trustedOpenLoading = null;
      throw error;
    });
    return trustedOpenLoading;
  }
  // Until the shell is assembled every ask is refused as unavailable; after that it is the trusted open's to judge.
  options.iamChannel?.serve((request) => loadTrustedOpen().then((service) => service.open(request)));

  // The login shell's environment, resolved once and shared by every stage that starts something.
  const environment = createEnvironment(options);
  const coremailController = createCoremailController({
    electron,
    coremailChannel: options.coremailChannel,
    getVerifiedAssets: () => verifiedAssets,
    getOwnerWindow: () => context.ui.window,
    getProfileDir: () => environment.resolvedProfileDir(),
    platform,
    windowIcon: options.windowIcon,
    onCoremailConfig: options.onCoremailConfig,
    beginIamWatch: beginCoremailIamWatch,
    log,
  });
  const abortAllCoremail = () => coremailController.abortAll();

  // The shell's state, one group per controller: a controller writes only its own group and asks the owner for any other change.
  const context = createShellContext({
    platform,
    dark: Boolean(electron.nativeTheme?.shouldUseDarkColors),
    allowedHttpOrigin: options.allowedHttpOrigin ?? null,
    updater: options.updater ?? null,
  });
  // Optional telemetry facade: isolate every shell call once at the assembly boundary
  // so individual controllers stay clean and never risk failing on a broken telemetry sink.
  const telemetry = guardTelemetry(options.telemetry);
  const shellOptions = telemetry === null ? options : { ...options, telemetry };
  // How long the boot took, stage by stage; told once, when the workspace page has loaded or failed to.
  const timing = createStartupTiming({ log, elapsedMs, telemetry, envSource: options.envSource });
  // The employee package, verified once per boot and shared by every controller that needs it.
  const verifiedAssets = createAssetVerifier({
    platform,
    candidates: assetsCandidates,
    locateAssets: options.locateEnterpriseAssetsAsync,
    onVerified: (startedAt, assets) => {
      timing.stage('assetsVerifyMs', startedAt);
      if (assets && telemetry) setImmediate(() => telemetry.verified(assets.directory));
    },
  });
  // Loaded on demand on first diagnosis or waiting-iam recovery, never on startup path.
  const probeIam = options.probeIam ?? (async (url) => (await import('./iam-probe.mjs')).probeIam(url));
  // What one controller may ask of another: the same functions by name, whoever owns them.
  const bridge = {};
  const shared = { electron, options: shellOptions, context, log, now, record, elapsedMs, iamLogin: { open: openIamLogin, cancel: cancelIamLogin }, coremailLogin: { abortAll: () => abortAllCoremail() }, iamSession: iamSessionLifecycle, environment, verifiedAssets, probeIam, timing, bridge };
  // The controllers, each made with the same shared dependencies; what each one returns is what the others may ask of it.
  Object.assign(bridge,
    createLifecycleController(shared),
    createNativeUxController(shared),
    createNotificationController(shared),
    createTrayController(shared),
    createUpdateController(shared),
    createFirstRunController(shared),
    createWindowController(shared),
    createWorkspaceController(shared),
    createContextActionController(shared),
  );
  options.notifyChannel?.serve({
    onRequested: (request) => bridge.showConfirmationNotification(request),
    onSettled: ({ id }) => bridge.dismissConfirmationNotification(id),
  });

  // Pass the untouched process argv in `additionalData` so the primary instance
  // does not have to rely solely on Chromium's reordered `second-instance` argv
  // on Windows (where Chromium injects internal switches between `--heluo-action`
  // and its positional arguments).
  const singleInstanceData = Array.isArray(options.argv) ? { argv: [...options.argv] } : {};
  if (app.requestSingleInstanceLock(singleInstanceData) === false) {
    // Another copy owns the profile; starting a second web profile would collide with it.
    // A warm context-menu action reaches the owner through `second-instance` below instead.
    log.info('app.another-instance');
    app.quit();
    return { outcome: Promise.resolve({ started: false, code: 'ANOTHER_INSTANCE' }) };
  }

  // A launch that carried a context-menu action queues it before the boot: the
  // window opens as usual and the action is handed over once the page is loaded.
  const launchedAction = parseContextAction(options.argv ?? [], { platform });
  if (launchedAction !== null) {
    bridge.receiveContextAction(launchedAction);
  } else if (hasContextActionFlag(options.argv ?? [])) {
    log.warn('context-action.rejected', { source: 'launch', reason: 'invalid-arguments' });
  }

  app.on('second-instance', (_event, argv, _workingDirectory, additionalData) => {
    log.info('app.launched-again');
    const candidateArgv = Array.isArray(additionalData?.argv) && additionalData.argv.length > 0
      ? additionalData.argv
      : (Array.isArray(argv) ? argv : []);
    const request = parseContextAction(candidateArgv, { platform });
    if (request !== null) {
      bridge.receiveContextAction(request);
    } else {
      if (hasContextActionFlag(candidateArgv)) log.warn('context-action.rejected', { source: 'second-instance', reason: 'invalid-arguments' });
      bridge.reveal();
      // The icon was clicked for this copy: the moment to say the package under it was replaced.
      void bridge.askRestartAfterReplacement();
    }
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
    const installTimingDedupPath = typeof options.diagnosticLog === 'string' && options.diagnosticLog !== ''
      ? join(dirname(options.diagnosticLog), '.install-timing-consumed.json') : null;
    const installTiming = typeof options.installTimingPath === 'string' && options.installTimingPath !== ''
      ? consumeInstallTiming(options.installTimingPath, { dedupPath: installTimingDedupPath }) : null;
    if (installTiming !== null) record(installTimingEntry({ at: now(), timing: installTiming }));
    // What the app needs in order to exist at all, before anything is touched.
    options.preflight?.();
    assertBindHost(bindHost);
    if (platform !== 'win32') bridge.initializeNativeUx();
    let needed = bridge.requiresFirstRun();
    if (needed) bridge.clearStartHidden?.();
    // The interface exists from the first moment; a bare default profile must
    // not (the official sign-in bypasses stay open until the patch is in).
    bridge.openWindow();
    bridge.refreshTray();
    // Without a tray a hidden start would have no way back to the window.
    if (context.menu.tray === null) bridge.clearStartHidden?.();
    mountPowerMonitor();
    bridge.showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
    // Windows login-item registration can synchronously touch the registry.
    // Let the status-page handler present the window first, including on load error.
    if (platform === 'win32') {
      const initialize = () => {
        if (context.lifecycle.quitting) return;
        bridge.initializeNativeUx();
        bridge.refreshTray();
      };
      void Promise.resolve(context.ui.statusLoad).then(initialize, initialize);
    }
    // The machine facts that explain how long the installation took run once
    // the window exists, after the first run and workspace start have finished,
    // so the PowerShell/WMI probe does not compete with the critical path and
    // the log still says what the probe itself cost.
    let deferredEnvironmentProbe = null;
    const scheduleEnvironmentProbe = () => {
      if (deferredEnvironmentProbe === null || context.lifecycle.quitting) return;
      const drive = deferredEnvironmentProbe;
      deferredEnvironmentProbe = null;
      const probe = options.probeInstallEnvironment ?? ((input) => import('./install-environment.mjs').then(({ probeInstallEnvironment }) => probeInstallEnvironment(input)));
      setImmediate(() => {
        const startedAt = performance.now();
        void Promise.resolve()
          .then(() => probe({ platform, drive }))
          .then((environment) => {
            if (environment === null || environment === undefined) return;
            record(installEnvironmentEntry({ at: now(), environment, probeMs: Math.max(0, Math.round(performance.now() - startedAt)) }));
          }, () => {});
      });
    };
    if (needed && platform === 'win32' && installTiming !== null) deferredEnvironmentProbe = installTiming.drive;
    // A shared feed can be checked immediately. A per-network feed waits for
    // the installed profile before starting the same pre-workspace check.
    void bridge.prepareUpdater({ prefetch: true }).then((updater) => {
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
        if (needed) bridge.clearStartHidden?.();
        bridge.showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
      }
      let cli = null;
      if (needed) {
        const firstRunStart = performance.now();
        const ready = await bridge.performFirstRun();
        timing.stage('firstRunMs', firstRunStart);
        if (!ready && !context.lifecycle.quitting) return { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true };
        // A registration the first run left for later is published before the workspace starts.
        cli = bridge.reconcileDeferredCli();
      } else {
        // Publish a missing or stale CLI registration before the workspace starts;
        // an already current registration exposes PATH beside the workspace.
        cli = bridge.beginCliStartup();
      }
      if (cli !== null) await cli.ready;
      if (context.lifecycle.quitting) {
        if (cli !== null) await cli.finish;
        return { started: false, code: 'STOPPED' };
      }
      const launch = await bridge.startWorkspace({ advanceStep: needed });
      if (cli !== null) await cli.finish;
      if (launch === null) return { started: false, code: 'UPDATE_REQUIRED' };
      if (launch.started === false) return launch;
      scheduleEnvironmentProbe();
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
