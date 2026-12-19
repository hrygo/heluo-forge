/**
 * The workspace: the local web profile started, stopped and asked for its
 * page. The installed profile is checked once per start, beside the update
 * answer, and the same check serves the record of a first run and the
 * runtime's preflight; a start that fails stays on the status page for an
 * in-place retry once the old process is confirmed gone.
 *
 * Assembled by `shell.mjs` with the Electron interface, the shell's state
 * (`context.mjs`) and a `bridge` to the other controllers; this controller
 * writes only the `runtime` group of the state.
 */

import { isCoremailRuntimeReady } from '../coremail-runtime.mjs';
import { coremailIntegrityRecord, coremailPreparationRecord, coremailRuntimeRecord, portConflictRecord } from '../diagnostic.mjs';
import { discardRestoredDeliverySecret, identifyEmployeePackage, verifyCoremailPayload } from '../first-run.mjs';
import { crashEvent } from '../telemetry/crash.mjs';
import { classifyTarget } from '../navigation.mjs';
import { titleBarOverlayOptions } from '../window-chrome.mjs';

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

export function createWorkspaceController({ electron, options, context, log, now, record, coremailLogin, authBroker, sessionImportToken, importSessionToBackend, environment, verifiedAssets, timing, bridge }) {
  const { platform, assetsCandidates, markerPath, profile, embeddedCommand, verifyWorkspace, createRuntime, spawnProfile } = options;
  const port = typeof options.port === 'string' && options.port !== '' ? options.port : null;
  const runtimePidStore = options.runtimePidStore ?? null;
  const orphanReclaim = options.orphanReclaim ?? null;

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

  /** Reuse an already-paired first-run verification result for the imminent workspace start. */
  function seedWorkspaceVerification(value) {
    context.workspace.workspaceVerify = {
      controller: new AbortController(),
      promise: Promise.resolve({ ok: true, value }),
    };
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
    const code = bridge.showFailure(error, needsProfileReset ? undefined : 'retry-workspace');
    context.workspace.runtime = null;
    context.workspace.runtimeStopAttempted = null;
    bridge.refreshTray();
    return { started: false, code, retryable: true };
  }

  /** Observe the first workspace page even if a late status-page event settles Electron's load promise. */
  function loadWorkspacePage(launch, afterLoad, onSettled) {
    const { webContents } = context.ui.content;
    const isWorkspace = (url) => classifyTarget(url, { origin: launch.origin }) === 'load';
    // A renderer ending during this load rejects the load as well; its handler owns recovery.
    const crashSeq = context.ui.rendererGoneSeq;
    let observing = true;
    let settled = false;
    let responseCode = null;

    function settle() {
      if (settled) return;
      settled = true;
      onSettled?.();
    }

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
      // The reload lock is held until this page has loaded, not until the load
      // was merely started: settle here, so a second ending during the load
      // cannot queue another reload behind the first.
      settle();
      timing.stage('loadMs', pageLoadStart);
      // Chromium can finish loading an HTTP error document on the same origin.
      if (responseCode < 200 || responseCode >= 300) {
        void handleWorkspaceStartFailure({ code: 'WORKSPACE_HTTP_ERROR', message: `HTTP ${responseCode}` });
        return;
      }
      log.info('workspace.loaded', { origin: launch.origin, status: responseCode });
      timing.tell('loaded');
      bridge.present();
      afterLoad();
    }

    const setTimer = options.setTimer ?? setTimeout;
    const clearTimer = options.clearTimer ?? clearTimeout;

    function failed(error) {
      if (typeof error?.url === 'string' && !isWorkspace(error.url)) return;
      // A load superseded mid-flight (a status page or a forced update took the
      // view) rejects as ERR_ABORTED: the superseding flow owns what is next,
      // so this is not a load failure and never escalates to a fatal exit.
      if (error?.code === 'ERR_ABORTED') {
        stopObserving();
        settle();
        return;
      }
      if (!stopObserving() || context.lifecycle.quitting) return;
      // A crash already ended this load (or is about to be reported by its own event):
      // the renderer health path reloads or falls back; this is not a fatal start.
      if (context.ui.rendererGoneSeq !== crashSeq) {
        settle();
        return;
      }
      timing.stage('loadMs', pageLoadStart);
      const failure = context.workspace.runtime?.snapshot?.().failure ?? null;
      // Electron's error can carry the launch address: only its code is safe to repeat.
      log.warn('workspace.load-failed', { code: error?.code ?? null, runtime: failure?.code ?? null });
      const code = failure?.code ?? 'EXITED';
      // Electron's error message can contain the full launch URL. Only the runtime's message is safe to record.
      if (failure?.code === 'EXITED' || WORKSPACE_CONNECTION_FAILURES.has(error?.code)) {
        timing.tell(code);
        void handleWorkspaceStartFailure({ code, message: failure?.message }, true);
      } else {
        // Chromium rejects a load just before a renderer crash is reported, and
        // that report travels over cross-process IPC: it can land several turns
        // later. Wait a bounded window for it; if it arrives, its handler decides
        // what happens next. Only then is a fatal start reported, with the timing
        // told at that point, not before.
        const seqAtFailure = context.ui.rendererGoneSeq;
        const timer = setTimer(() => {
          settle();
          if (context.lifecycle.quitting || context.ui.rendererGoneSeq !== seqAtFailure) return;
          timing.tell(code);
          void bridge.report({ code });
        }, options.rendererCrashArrivalWaitMs ?? 250);
        timer?.unref?.();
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

  /**
   * The running host left on its own while the workspace page was live: the
   * page's client only ever reconnects, so without this the window waits
   * forever on a service that is gone. The failure is shown in place with
   * the workspace retry (issue #895); exits the shell asked for itself —
   * quitting, an update, a retry under way, a first run or a sleep probe —
   * and exits before the first page loaded, which the load path owns, never
   * reach here.
   */
  function handleRuntimeExitAfterReady() {
    if (
      !context.ui.workspaceLoaded
      || context.lifecycle.quitting
      || context.update.updateOperation
      || context.firstRun.retrying
      || context.firstRun.firstRunInstall !== null
      || context.workspace.powerProbeInFlight
      || context.workspace.reloading
    ) {
      return;
    }
    // A window the user tucked away is not interrupted: recover in place, as
    // the sleep probe does, instead of putting a failure page in front of a
    // tray-hidden app. A recovery that fails again lands on the same failure
    // page through the ordinary start path.
    const win = context.ui.window;
    const tuckedAway = context.ui.windowPresented && win !== null && !win.isDestroyed?.() && !win.isVisible();
    if (tuckedAway) {
      log.warn('runtime.exit-hidden-recovering');
      context.workspace.runtime = null;
      context.workspace.runtimeStopAttempted = null;
      bridge.workspaceLeft();
      void bridge.retryWorkspaceStart();
      return;
    }
    const failure = context.workspace.runtime?.snapshot?.()?.failure;
    // `showFailure` reads the runtime's snapshot for the diagnostic record,
    // so the dead reference is released only after the failure is shown;
    // the retry is offered with it still held, as on a failed start. The
    // process has already exited, so there is nothing to stop.
    bridge.workspaceLeft();
    bridge.offerWorkspaceRecovery(false);
    const code = bridge.showFailure({ code: failure?.code ?? 'EXITED', message: failure?.message }, 'retry-workspace');
    context.workspace.runtime = null;
    context.workspace.runtimeStopAttempted = null;
    bridge.refreshTray();
    return code;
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

  /**
   * Coremail's own check, begun once the workspace page has loaded: the package
   * bytes are verified, the bundled runtime is probed, and the desktop profile's
   * preparation entry is run. Each stage records its own diagnostic; a stage that
   * does not pass leaves the rest to a later start. The task is kept after it
   * settles, so it starts once per process and a quit or an update hand-over can
   * wait for it.
   */
  function startCoremailTask(directory) {
    if (!directory || context.lifecycle.quitting || context.workspace.coremailTask !== null || typeof options.preflightCoremail !== 'function') return;
    const controller = new AbortController();
    const { signal } = controller;
    let failedStageRecord = coremailIntegrityRecord;
    const running = Promise.resolve().then(async () => {
      if (signal.aborted) return;
      const verify = options.verifyCoremailPayload ?? verifyCoremailPayload;
      const integrity = await verify(directory, { signal });
      if (signal.aborted || integrity === null || integrity?.status === 'absent') return;
      record(coremailIntegrityRecord(integrity));
      if (integrity?.status !== 'passed') return;

      failedStageRecord = coremailRuntimeRecord;
      const runtime = await options.preflightCoremail({ signal });
      if (signal.aborted || runtime === null) return;
      record(coremailRuntimeRecord(runtime));
      if (profile !== 'heluo-desktop' || !isCoremailRuntimeReady(runtime) || typeof options.prepareCoremail !== 'function') return;

      failedStageRecord = coremailPreparationRecord;
      const preparation = await options.prepareCoremail(directory, { signal });
      if (!signal.aborted) record(coremailPreparationRecord(preparation));
    }).catch(() => {
      if (signal.aborted) return;
      try {
        record(failedStageRecord());
      } catch {
        // A diagnostic failure must also leave the task settled for shutdown.
      }
    });
    context.workspace.coremailTask = { controller, running };
  }

  /** End the Coremail task and wait for it; null when there is none. */
  function stopCoremailTask() {
    const task = context.workspace.coremailTask;
    if (task === null) return null;
    task.controller.abort();
    return task.running;
  }

  /** Start the web profile and move the window onto it, unless a forced update blocks entry. */
  async function startWorkspace({ advanceStep = false, checkedUpdate, assets = identifyEmployeePackage({ candidates: assetsCandidates }) } = {}) {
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
      if ((checked?.status === 'available' && checked.available?.force === true) || context.update.updateForce) {
        void bridge.stageDownloadedUpdate();
        return null;
      }
      if (advanceStep) {
        bridge.updateStatusStep(3);
        bridge.updateStatusStage?.('workspace');
      }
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
    if (authBroker !== null && authBroker !== undefined) {
      try {
        const brokerInfo = await authBroker.start();
        log.info('coremail.auth-broker-started', { transport: brokerInfo.transport });
      } catch (error) {
        log.warn('coremail.auth-broker-start-failed', { ...(typeof error?.code === 'string' ? { code: error.code } : {}) });
      }
    }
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
        if (Array.isArray(verified?.inactiveStandalone) && verified.inactiveStandalone.length > 0) {
          log.warn('workspace.standalone-inactive', { extensions: verified.inactiveStandalone });
          record(`以下可选扩展与当前企业底座版本不匹配，本次未启用：${verified.inactiveStandalone.join('、')}。请升级到匹配版本后重试。`);
        }
        const discarded = await discardRestoredDeliverySecret({
          candidates: assetsCandidates, markerPath, profile, profileDir: environment.resolvedProfileDir(),
          credentialStoreUsesDefaults: verified?.credentialStoreUsesDefaults, scriptExec: options.scriptExec, signal,
          // Reuse the boot's verification instead of hashing the package again.
          locateAssets: ({ candidates, deferCoremail }) => verifiedAssets.verify({ candidates, deferCoremail }),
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
        if (type === 'exit') {
          runtimePidStore?.clear?.();
          if (!context.lifecycle.quitting && context.ui.workspaceLoaded && !context.workspace.reloading && (event.signal || event.code)) {
            options.telemetry?.record(crashEvent('runtime', event));
          }
          if (!context.lifecycle.quitting && !context.ui.workspaceLoaded) {
            bridge.consumeWorkspaceHandoff?.();
          }
          handleRuntimeExitAfterReady();
        }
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
    const completeWorkspaceEntry = (deferred = false) => {
      if (context.lifecycle.quitting) return;
      if (deferred) {
        const phase = context.workspace.runtime?.snapshot?.()?.phase;
        if (phase !== 'ready') {
          void handleWorkspaceStartFailure({ code: 'EXITED', message: 'workspace exited before handoff' }, true);
          return;
        }
      }
      bridge.enterWorkspace(launch.origin);
      bridge.withdrawWorkspaceRecovery();
      if (platform === 'win32' && context.ui.window !== null) {
        context.ui.window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }));
      }
      bridge.refreshTray();
      loadWorkspacePage(launch, () => {
        bridge.confirmProfileStart();
        bridge.workspacePageLoaded();
        // The tray's first line says what the shell is doing: the workspace is up now.
        bridge.refreshTray();
        bridge.updatePresentation();
        bridge.schedulePeriodicUpdateCheck();
        startCoremailTask(assets?.directory);
        environment.scheduleLoginEnvRefresh();
        void bridge.reconcileDeferredToolchain?.();
        if (checked?.status === 'available') void bridge.stageDownloadedUpdate();
      });
    };
    if (!bridge.deferWorkspaceHandoff?.(() => completeWorkspaceEntry(true))) {
      completeWorkspaceEntry(false);
    }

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
      // The runtime this probe judges. A host that left on its own is already
      // recovered by the exit path above, which swaps in a new runtime: the
      // probe's verdict belongs to the dead one and must not recover again.
      const probedRuntime = context.workspace.runtime;
      const runtimePhase = probedRuntime?.snapshot?.()?.phase ?? null;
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
        || context.workspace.runtime !== probedRuntime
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
      bridge.workspaceLeft();
      await bridge.retryWorkspaceStart();
    } finally {
      context.workspace.powerProbeInFlight = false;
    }
  }

  /** The old runtime has left on its own: let go of it, so that a start can make a new one. */
  function releaseRuntime() {
    context.workspace.runtime = null;
  }

  /**
   * Reload the workspace after its renderer ended, or start the service again
   * when it is gone. A live service keeps running: only its page is loaded
   * again, so work in progress is not interrupted. The address is the one the
   * crashed page was on, when it belongs to the trusted origin; otherwise the
   * origin itself is loaded.
   */
  async function reloadWorkspacePage({ href = null, manual = false } = {}) {
    if (context.lifecycle.quitting || context.firstRun.retrying || context.workspace.reloading
        || context.ui.content === null || context.ui.content.webContents.isDestroyed?.()
        || context.update.updateOperation || context.update.updateStopPending) {
      const reason = context.lifecycle.quitting ? 'quitting'
        : context.firstRun.retrying ? 'workspace-starting'
          : context.workspace.reloading ? 'already-reloading'
            : context.ui.content === null || context.ui.content.webContents.isDestroyed?.() ? 'no-window' : 'update';
      log.warn('workspace.reload-skipped', { manual, reason });
      return false;
    }
    context.workspace.reloading = true;
    try {
      const runtime = context.workspace.runtime;
      const snapshot = runtime?.snapshot?.() ?? null;
      if (snapshot?.phase === 'ready' && typeof snapshot.origin === 'string' && snapshot.origin !== '') {
        const origin = snapshot.origin;
        const target = typeof href === 'string' && classifyTarget(href, { origin }) === 'load' ? href : `${origin}/`;
        log.info('workspace.reload', { origin, manual });
        bridge.enterWorkspace(origin);
        bridge.workspaceLeft();
        // The lock stays until the page has loaded (`settle` below), so a second
        // ending during this load cannot queue another reload. The first-start
        // completion steps (profile confirmation, login env refresh) run here
        // too: a crash during the first load recovers through this path, and
        // skipping them would leave the first start unconfirmed.
        loadWorkspacePage({ origin, href: target }, () => {
          bridge.confirmProfileStart();
          bridge.workspacePageLoaded();
          bridge.refreshTray();
          bridge.updatePresentation();
          bridge.schedulePeriodicUpdateCheck();
          environment.scheduleLoginEnvRefresh();
          void bridge.reconcileDeferredToolchain?.();
        }, () => { context.workspace.reloading = false; });
        return true;
      }
      log.info('workspace.reload-restart', { phase: snapshot?.phase ?? null, manual });
      if (runtime !== null) {
        const stopped = await stopRuntimeBounded();
        if (context.lifecycle.quitting) return false;
        if (!stopped) {
          await handleWorkspaceStartFailure({ code: 'EXITED', message: 'the workspace process did not stop for a page reload' }, true);
          return false;
        }
      }
      context.workspace.runtime = null;
      context.workspace.runtimeStopAttempted = null;
      bridge.refreshTray();
      await bridge.retryWorkspaceStart();
      return true;
    } finally {
      context.workspace.reloading = false;
    }
  }

  /**
   * Restart the local host service on request of the trusted workspace page
   * (for example, after a plugin was installed but can only activate on a new
   * process). The shell owns the child process and keeps the window alive;
   * unlike reloadWorkspacePage a ready host is always stopped first.
   */
  async function restartWorkspaceHost() {
    if (context.lifecycle.quitting || context.firstRun.retrying || context.workspace.reloading
        || context.ui.content === null || context.ui.content.webContents.isDestroyed?.()
        || context.update.updateOperation || context.update.updateStopPending
        || context.workspace.runtime === null) {
      log.warn('workspace.host-restart-skipped', { reason: context.lifecycle.quitting ? 'quitting'
        : context.firstRun.retrying ? 'workspace-starting'
          : context.workspace.reloading ? 'already-reloading'
            : context.ui.content === null || context.ui.content.webContents.isDestroyed?.() ? 'no-window'
              : context.update.updateOperation || context.update.updateStopPending ? 'update' : 'no-runtime' });
      return false;
    }
    context.workspace.reloading = true;
    try {
      bridge.workspaceLeft();
      const stopped = await stopRuntimeBounded();
      if (context.lifecycle.quitting) return false;
      if (!stopped) {
        log.warn('workspace.host-restart-failed');
        await handleWorkspaceStartFailure({ code: 'EXITED', message: 'the workspace process did not stop for a host restart' }, true);
        return false;
      }
      context.workspace.runtime = null;
      context.workspace.runtimeStopAttempted = null;
      bridge.refreshTray();
      log.info('workspace.host-restart');
      await bridge.retryWorkspaceStart();
      return true;
    } finally {
      context.workspace.reloading = false;
    }
  }

  async function handleResumeSseRecover({ sleepDurationMs = 0, attempt = 0 } = {}) {
    if (
      context.lifecycle.quitting
      || !context.ui.workspaceLoaded
      || context.ui.onStatusPage
      || context.firstRun.retrying
      || context.update.updateOperation
      || context.firstRun.firstRunInstall !== null
    ) {
      return true;
    }
    const origin = context.ui.trustedOrigin;
    if (typeof options.recoverMailSse === 'function') {
      try {
        return Boolean(await options.recoverMailSse({ origin, sleepDurationMs, attempt }));
      } catch {
        return false;
      }
    }
    if (typeof options.probeLocalService === 'function') {
      try {
        const alive = Boolean(await options.probeLocalService());
        if (!alive) return false;
      } catch {
        return false;
      }
    }
    const webContents = context.ui.content?.webContents;
    if (!origin || !webContents || webContents.isDestroyed?.()) return true;
    try {
      await Promise.resolve(webContents.executeJavaScript?.(
        `window.dispatchEvent(new CustomEvent('heluo:power-resume', { detail: ${JSON.stringify({ sleepDurationMs, attempt })} }));`,
      ));
      log.info('power.sse-recover', { sleepDurationMs, attempt });
      return true;
    } catch {
      return false;
    }
  }

  async function runInteractiveCoremailLogin({ coremailUrl, accountHash, accountHint = '', sessionKeyPresent = true } = {}) {
    if (!coremailLogin) return { ok: false, code: 'COREMAIL_LOGIN_UNAVAILABLE' };
    const outcome = await coremailLogin.runInteractive({
      owner: context.ui.window,
      coremailUrl,
      accountHash,
      accountHint,
      sessionKeyPresent,
    });
    if (!outcome?.ok) return outcome;
    const origin = context.ui.trustedOrigin;
    if (origin && sessionImportToken && typeof importSessionToBackend === 'function') {
      try {
        const imported = await importSessionToBackend({
          origin,
          sessionImportToken,
          payload: outcome,
        });
        log.info('coremail.session-import', { ok: Boolean(imported?.ok), status: imported?.status ?? null });
        return { ...outcome, imported };
      } catch (error) {
        log.warn('coremail.session-import-failed', { ...(typeof error?.code === 'string' ? { code: error.code } : {}) });
        return { ...outcome, imported: { ok: false, status: 0 } };
      }
    }
    return outcome;
  }
  return {
    startWorkspace, stopRuntimeBounded, dropWorkspaceVerification, checkedProfile, seedWorkspaceVerification, releaseRuntime, handleResumeProbe,
    handleResumeSseRecover, runInteractiveCoremailLogin, reloadWorkspacePage, restartWorkspaceHost, stopCoremailTask,
  };
}
