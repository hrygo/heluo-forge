import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { appendDiagnostic, diagnosisRecord, externalOpenFailed, failureRecord, firstRunDone, firstRunStopped, installerVerdict, statusQuery } from './diagnostic.mjs';
import { fail } from './errors.mjs';
import {
  archiveIncompatibleProfile,
  confirmProfileBackup,
  firstRunNeeded,
  identifyEmployeePackage,
  initializeProfile,
  locateEnterpriseAssets,
  readFirstRunMarker,
  writeFirstRunMarker,
} from './first-run.mjs';
import { probeIam as defaultProbeIam, readDiagnosisTarget as defaultReadDiagnosisTarget } from './iam-probe.mjs';
import { closeAction, quitConfirmation } from './lifecycle.mjs';
import { assertBindHost } from './loopback.mjs';
import { classifyTarget, permissionAllowed } from './navigation.mjs';
import {
  chromeInjectionCss,
  contentBounds,
  themeBackgroundColor,
  titleBarOverlayOptions,
  windowChrome,
} from './window-chrome.mjs';

const TITLE = '小原办公';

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

// What the user can do about each failure. The code is always shown with it,
// and every code the modules can raise has an entry (asserted by the tests).
const GUIDANCE = Object.freeze({
  ASSETS_NOT_FOUND: '未找到企业资产包。请确认员工包已随应用放置，然后从托盘菜单重试。',
  ASSETS_INVALID: '企业资产包不完整或已被改动。请重新放置完整的员工包，然后从托盘菜单重试。',
  FIRST_RUN_FAILED: '企业插件初始化失败。回到企业网络后从托盘菜单「重试企业配置」续跑；仍然失败时请联系管理员并提供错误码。',
  FIRST_RUN_MARKER: '无法记录初始化结果。请检查应用数据目录是否可写后重新启动。',
  BAD_ARGUMENT: '应用的启动参数不完整。请重新安装应用。',
  BIND_HOST_REJECTED: '配置的监听地址不被允许。',
  SPAWN_FAILED: '无法启动内嵌运行时。请重新安装应用。',
  START_TIMEOUT: '本机服务没有在限定时间内就绪。请重新启动应用。',
  PORT_CONFLICT: '本机服务需要的端口被占用。关闭占用该端口的程序后重新启动。',
  EXITED_BEFORE_READY: '本机服务在就绪前退出。请重新启动应用。',
  PROFILE_INCOMPATIBLE: '本机桌面配置与当前应用内置引擎不兼容。请从托盘菜单点击「重置桌面配置并重试」，然后等待初始化完成。',
  EXITED: '本机服务已经退出。重新启动应用可以再次进入工作区。',
  LAUNCH_URL_INVALID: '本机服务宣告的地址无法识别。请重新安装应用。',
  LAUNCH_URL_REJECTED: '本机服务宣告的地址不在允许的范围内。请重新安装应用。',
  WORKSPACE_HTTP_ERROR: '本机工作台页面暂时不可用。请点击「重新检查并启动」重试。',
  STOPPED: '本机服务在就绪前被停止。请重新启动应用。',
  STOPPING: '本机服务正在停止。请等它结束后重新启动应用。',
  EMBEDDED_RUNTIME_MISSING: '找不到内嵌运行时。请重新安装应用。',
  INSTALLER_CAPABILITY_MISSING: '员工包内的安装器不认识本应用交给它的参数。请换用与本应用同一次构建的员工包，然后从托盘菜单重试。',
  UNKNOWN: '应用无法启动。请重新启动应用；仍然失败时请联系管理员并提供错误码。',
});

/** The guidance shown for a failure code; null when there is none. */
export function guidanceFor(code) {
  return GUIDANCE[code] ?? null;
}

/**
 * Assemble the shell on an Electron interface: first run, then the web profile,
 * then the window and the tray that show it. Every decision is made by the
 * modules above; this file only connects them.
 *
 * The Electron interface is passed in, so the wiring is tested against a stand-in.
 *
 * @param {{app: object, BrowserWindow: Function, WebContentsView: Function, ipcMain: object, Tray?: Function,
 *   Menu: object, nativeImage: object, screen?: object, session: object, shell: object, dialog: object}} electron
 * @param {{platform: string, assetsCandidates: string[], markerPath: string, profile: string, bindHost: string,
 *   embeddedCommand: string, env?: object, resolveEnv?: Function, exec: Function, loadInstaller: Function,
 *   createRuntime: Function, spawnProfile: Function, runtimeOptions?: object, trayIcon?: string,
 *   statusPage?: string, titleBarPage?: string, titleBarPreload?: string, preflight?: Function,
 *   failureStopWaitMs?: number, diagnosticLog?: string, now?: Function, scriptExec?: Function,
 *   pnpmStore?: Function, profileDir?: string, resolveProfileDir?: Function, dshVersion?: string,
 *   probeIam?: Function, readDiagnosisTarget?: Function}} options
 * @returns {{outcome: Promise<{started: boolean, origin?: string, code?: string, retryable?: boolean}>}}
 */
export function startShell(electron, options) {
  const { app } = electron;
  const { platform, assetsCandidates, markerPath, profile, bindHost, embeddedCommand, exec, loadInstaller, createRuntime, spawnProfile } = options;
  const probeIam = options.probeIam ?? defaultProbeIam;
  const readDiagnosisTarget = options.readDiagnosisTarget ?? defaultReadDiagnosisTarget;
  const context = {
    window: null,
    content: null,
    tray: null,
    runtime: null,
    firstRunInstall: null,
    runtimeStopAttempted: null,
    quitting: false,
    retrying: false,
    retryingUpdate: false,
    pendingRetry: false,
    pendingProfileReset: false,
    pendingWorkspaceRetry: false,
    updater: options.updater ?? null,
    updateReady: false,
    updateVersion: null,
    updateForce: false,
    trustedOrigin: null,
    onStatusPage: false,
    statusAction: null,
    statusLoad: null,
    statusStep: null,
    diagnosisTarget: null,
    diagnosing: false,
    resolvedEnv: options.env ?? null,
    envPromise: null,
    chrome: windowChrome({ platform, dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }),
  };
  const now = options.now ?? (() => new Date());

  /** One entry in the log, when there is one; an entry that cannot be written is not a failure of the application. */
  function record(text) {
    return typeof options.diagnosticLog === 'string' && options.diagnosticLog !== '' ? appendDiagnostic(options.diagnosticLog, text) : false;
  }

  /** Idempotent async environment resolver shared across boot and retry flows. */
  async function ensureEnv() {
    if (context.resolvedEnv !== null) return context.resolvedEnv;
    if (typeof options.resolveEnv !== 'function') {
      context.resolvedEnv = options.env ?? {};
      return context.resolvedEnv;
    }
    if (context.envPromise === null) {
      context.envPromise = Promise.resolve()
        .then(() => options.resolveEnv())
        .then((resolved) => {
          context.resolvedEnv = resolved;
          return resolved;
        })
        .catch((error) => {
          context.envPromise = null;
          throw error;
        });
    }
    return context.envPromise;
  }

  if (app.requestSingleInstanceLock() === false) {
    // Another copy owns the profile; starting a second web profile would collide with it.
    app.quit();
    return { outcome: Promise.resolve({ started: false, code: 'ANOTHER_INSTANCE' }) };
  }
  app.on('second-instance', () => reveal());
  if (platform === 'darwin') {
    app.on('activate', () => {
      if (context.quitting && context.firstRunInstall !== null) reveal();
    });
  }
  app.on('window-all-closed', () => {
    if (closeAction({ platform, trayAttached: context.tray !== null }) === 'quit') void quit();
  });
  app.on('before-quit', (event) => {
    // Keep the single-instance lock while the installer can still change the profile.
    if (context.quitting && context.firstRunInstall === null) return;
    event.preventDefault();
    void quit();
  });

  /** Validate that an in-page navigation URL belongs to the shell's own local status page. */
  function parseStatusPageUrl(rawUrl) {
    if (typeof options.statusPage !== 'string' || options.statusPage === '') return null;
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'file:') return null;
    try {
      const expectedPath = resolve(options.statusPage);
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
    if (!context.onStatusPage || context.statusStep === null || context.quitting) return;
    void Promise.resolve(
      context.content?.webContents.executeJavaScript?.(`window.__heluoSetStep?.(${context.statusStep})`),
    ).catch(() => {});
  }

  function updateStatusStep(step) {
    const numeric = Number(step);
    context.statusStep = Number.isFinite(numeric) ? numeric : null;
    replayStatusStep();
  }

  function resolvedProfileDir() {
    return (context.resolvedEnv === null ? undefined : options.resolveProfileDir?.(context.resolvedEnv)) ?? options.profileDir;
  }

  function requiresFirstRun() {
    return firstRunNeeded({
      markerPath,
      manifestDigest: identifyEmployeePackage({ candidates: assetsCandidates })?.manifestDigest ?? null,
      profile,
      dshVersion: options.dshVersion,
      profileDir: resolvedProfileDir(),
    });
  }

  /** The installer-driven part: verify the package, install, record the run. */
  async function performFirstRun() {
    const resolvedEnv = await ensureEnv();
    if (context.quitting) return;
    updateStatusStep(1);
    // Inspect the entire package only before installation; the installer may
    // have consumed assets when a successful marker already exists.
    if (!requiresFirstRun()) return;
    const assets = locateEnterpriseAssets({ candidates: assetsCandidates });
    updateStatusStep(2);
    // main.mjs resolves the installer module through a dynamic import: await
    // it, or the profile initializer receives a Promise instead of a module.
    const installer = await loadInstaller(assets.installerPath);
    if (context.quitting) return;
    // Resolve pnpm before archiving so quit during that probe leaves the old
    // profile in place. The installer checks its own capabilities separately.
    const pnpmStore = typeof options.pnpmStore === 'function' ? await options.pnpmStore() : undefined;
    if (context.quitting) return;
    const profileDir = resolvedProfileDir();
    if (typeof profileDir === 'string' && profileDir !== '' && typeof options.dshVersion === 'string' && options.dshVersion !== '') {
      const existingMarker = readFirstRunMarker(markerPath);
      if (
        existingMarker !== null
        && typeof existingMarker.dshVersion === 'string'
        && existingMarker.dshVersion !== ''
        && existingMarker.dshVersion !== options.dshVersion
      ) {
        archiveIncompatibleProfile({ profileDir, markerPath, now });
      }
    }
    const finishing = initializeProfile({
      assets, installer, env: resolvedEnv, exec, scriptExec: options.scriptExec, profile, dsh: embeddedCommand, pnpmStore,
    }).then((outcome) => {
      if (writeFirstRunMarker(markerPath, { manifestDigest: assets.manifestDigest, profile, dshVersion: options.dshVersion }) === null) {
        fail('FIRST_RUN_MARKER', 'the first-run record could not be written');
      }
      record(firstRunDone({ at: now(), outcome }));
    });
    context.firstRunInstall = finishing;
    try {
      await finishing;
    } finally {
      context.firstRunInstall = null;
    }
  }

  /** The window in front, with the keyboard in the content where the work is, not in the title bar. */
  function present() {
    if ((context.quitting && context.firstRunInstall === null) || context.window === null || context.window.isDestroyed?.()) return;
    context.window.show();
    context.content?.webContents.focus();
  }

  /** The status page with what is known about the current state; nothing else is loaded before the workspace. */
  function showStatus(query) {
    if (context.quitting) return;
    context.statusAction = query?.action ?? null;
    if (query?.state !== 'failed') context.diagnosisTarget = null;
    if (typeof options.statusPage !== 'string' || context.window === null) return;
    context.trustedOrigin = null;
    context.onStatusPage = true;
    context.statusStep = query?.state === 'initializing' ? Number(query.step ?? 1) : null;
    if (platform === 'win32') {
      context.window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }));
    }
    const nextQuery = { platform, ...query };
    const load = context.content.webContents.loadFile(options.statusPage, { query: nextQuery });
    context.statusLoad = load;
    // A later status page or the workspace may cancel this navigation.
    load.then(
      () => {
        if (context.statusLoad !== load) return;
        replayStatusStep();
        present();
      },
      () => { if (context.statusLoad === load) present(); },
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
    record(context.runtime === null
      ? firstRunStopped({ at: now(), code, verdict, error })
      : failureRecord({ at: now(), code, message: error?.message, service: context.runtime.snapshot() }));
    const fallback = code === 'EXITED' && action === 'retry-workspace'
      ? '本机服务连接已断开。请点击「重新检查并启动」重试。'
      : guidanceFor(code);
    let diagnosisTarget = null;
    if (action === 'retry-setup') {
      try {
        const directory = identifyEmployeePackage({ candidates: assetsCandidates })?.directory;
        diagnosisTarget = readDiagnosisTarget({ directory, reason: verdict?.reason }) ?? null;
      } catch {
        diagnosisTarget = null;
      }
    }
    context.diagnosisTarget = diagnosisTarget;
    showStatus({
      ...statusQuery({ state: 'failed', code, verdict, fallback, log: options.diagnosticLog, action }),
      ...(diagnosisTarget !== null ? { diagnose: '1' } : {}),
      ...(code === 'PROFILE_INCOMPATIBLE' ? { retryable: '0' } : {}),
    });
    return code;
  }

  async function runDiagnosis(target) {
    context.diagnosing = true;
    const load = context.statusLoad;
    try {
      const result = await probeIam(target.url);
      record(diagnosisRecord({ at: now(), result }));
      if (context.statusLoad === load && context.onStatusPage && !context.quitting) {
        void Promise.resolve(
          context.content?.webContents.executeJavaScript?.(`window.__heluoSetDiagnosis?.(${JSON.stringify(result)})`),
        ).catch(() => {});
      }
    } catch {
      // Unexpected probe errors must not disturb the shell's retry state.
    } finally {
      context.diagnosing = false;
    }
  }

  /** Wait up to `failureStopWaitMs` for a failed runtime to exit; returns true only when stopped cleanly. */
  async function stopRuntimeBounded() {
    const rt = context.runtime;
    if (rt === null) return true;
    context.runtimeStopAttempted = rt;
    let timer;
    const wait = new Promise((resolveWait) => {
      timer = setTimeout(() => resolveWait(false), options.failureStopWaitMs ?? 5_000);
      timer.unref?.();
    });
    const stopped = await Promise.race([
      Promise.resolve().then(() => rt.stop()).then(() => true, () => false),
      wait,
    ]);
    clearTimeout(timer);
    return stopped;
  }

  async function handleWorkspaceStartFailure(error, retryable = RETRYABLE_WORKSPACE_CODES.has(error?.code)) {
    if (context.quitting) return { started: false, code: error?.code ?? 'STOPPED' };
    const stopped = await stopRuntimeBounded();
    if (context.quitting) return { started: false, code: error?.code ?? 'STOPPED' };
    // Retain the runtime while its exit is unconfirmed. Reporting reuses this stop attempt.
    const needsProfileReset = error?.code === 'PROFILE_INCOMPATIBLE';
    if (!stopped || (!needsProfileReset && !retryable)) return report(error);
    context.pendingProfileReset = needsProfileReset;
    context.pendingWorkspaceRetry = !needsProfileReset;
    // Capture the runtime snapshot before releasing the reference for retry.
    const code = showFailure(error, needsProfileReset ? undefined : 'retry-workspace');
    context.runtime = null;
    context.runtimeStopAttempted = null;
    createTray();
    return { started: false, code, retryable: true };
  }

  /** Observe the first workspace page even if a late status-page event settles Electron's load promise. */
  function loadWorkspacePage(launch, afterLoad) {
    const { webContents } = context.content;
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
      if (responseCode === null || !isWorkspace(webContents.getURL()) || !stopObserving() || context.quitting) return;
      // Chromium can finish loading an HTTP error document on the same origin.
      if (responseCode < 200 || responseCode >= 300) {
        void handleWorkspaceStartFailure({ code: 'WORKSPACE_HTTP_ERROR', message: `HTTP ${responseCode}` });
        return;
      }
      present();
      afterLoad();
    }

    function failed(error) {
      if (typeof error?.url === 'string' && !isWorkspace(error.url)) return;
      if (!stopObserving() || context.quitting) return;
      const failure = context.runtime.snapshot().failure;
      const code = failure?.code ?? 'EXITED';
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
    webContents.loadURL(launch.href).then(loaded, failed);
  }

  /** Start the web profile and move the window onto it, unless a forced update blocks entry. */
  async function startWorkspace({ advanceStep = false, checkedUpdate } = {}) {
    await ensureEnv();
    if (context.quitting) return { started: false, code: 'STOPPED' };
    if (context.updater === null && typeof options.resolveUpdater === 'function') {
      // Optional update discovery must never block an already-initialized workspace if assets are absent or invalid.
      try {
        const verifiedAssets = locateEnterpriseAssets({ candidates: assetsCandidates });
        context.updater = await options.resolveUpdater(verifiedAssets.directory);
      } catch {
        context.updater = null;
      }
      if (context.quitting) return { started: false, code: 'STOPPED' };
    }
    const checked = checkedUpdate === undefined ? await checkBeforeWorkspace() : checkedUpdate;
    if (context.quitting) return { started: false, code: 'STOPPED' };
    if (checked?.status === 'available' && checked.available?.force === true) {
      void stageDownloadedUpdate();
      return null;
    }
    if (advanceStep) updateStatusStep(3);

    context.runtimeStopAttempted = null;
    context.runtime = createRuntime({ ...options.runtimeOptions, spawn: spawnProfile });
    let launch;
    try {
      launch = await context.runtime.start();
    } catch (error) {
      return handleWorkspaceStartFailure(error);
    }
    if (context.quitting) {
      await stopRuntimeBounded();
      return { started: false, code: 'STOPPED' };
    }
    context.trustedOrigin = launch.origin;
    context.onStatusPage = false;
    context.statusAction = null;
    context.statusLoad = null;
    context.statusStep = null;
    context.pendingWorkspaceRetry = false;
    context.pendingProfileReset = false;
    if (platform === 'win32' && context.window !== null) {
      context.window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }));
    }
    createTray();
    loadWorkspacePage(launch, () => {
      confirmProfileStart();
      if (checked?.status === 'available') void stageDownloadedUpdate();
    });
    return launch;
  }

  function confirmProfileStart() {
    confirmProfileBackup(resolvedProfileDir());
    if (typeof options.dshVersion !== 'string' || options.dshVersion === '') return;
    const marker = readFirstRunMarker(markerPath);
    if (marker === null || (typeof marker.dshVersion === 'string' && marker.dshVersion !== '')) return;
    try {
      writeFirstRunMarker(markerPath, { manifestDigest: marker.manifestDigest, profile: marker.profile, dshVersion: options.dshVersion });
    } catch {
      // A legacy compatible marker can be backfilled on a subsequent startup.
    }
  }

  async function checkBeforeWorkspace() {
    const updater = context.updater;
    if (!updater || context.quitting) return null;
    const checked = await updater.checkForUpdates();
    const force = checked?.available?.force;
    if (checked?.status !== 'available' || typeof force !== 'boolean' || context.quitting) return checked;
    context.updateVersion = checked.available.version ?? null;
    context.updateForce = force;
    if (context.updateForce) {
      context.updateReady = false;
      showStatus({
        state: 'failed',
        code: 'UPDATE_REQUIRED',
        reason: `当前版本过低，正在下载强制更新 ${context.updateVersion ?? ''}`.trim(),
        remedy: '下载完成后请点击页面「安装更新并重启」或托盘菜单「安装更新」继续使用',
      });
      createTray();
    }
    return checked;
  }

  async function stageDownloadedUpdate() {
    const updater = context.updater;
    if (!updater || context.quitting) return;
    const ready = await updater.downloadUpdate();
    if (context.quitting) return;
    if (ready.status !== 'ready') {
      if (context.updateForce) {
        showStatus({
          state: 'failed',
          code: 'UPDATE_REQUIRED',
          action: 'retry-update',
          reason: `强制更新 ${context.updateVersion ?? ''} 下载失败（${ready.error?.code ?? 'UNKNOWN'}）`,
          remedy: '请检查内网连接后点击「重试下载更新」或托盘菜单重试',
        });
        createTray();
      }
      return;
    }
    context.updateReady = true;
    if (context.updateForce) {
      showStatus({
        state: 'failed',
        code: 'UPDATE_REQUIRED',
        action: 'apply-update',
        reason: `当前版本过低，请安装更新 ${context.updateVersion ?? ''} 后继续使用`,
        remedy: '点击「安装更新并重启」或托盘菜单「安装更新」完成更新',
      });
    }
    createTray();
  }

  function canRetryUpdate() {
    return context.statusAction === 'retry-update' && context.updateForce && !context.updateReady
      && !context.retryingUpdate && !context.quitting;
  }

  async function retryUpdateCheckAndDownload() {
    if (!canRetryUpdate()) return;
    context.retryingUpdate = true;
    showStatus({ state: 'failed', code: 'UPDATE_REQUIRED', reason: '正在检查强制更新。' });
    createTray();
    try {
      const checked = await checkBeforeWorkspace();
      if (context.quitting) return;
      if (checked?.status === 'available' && checked.available?.force === true) {
        await stageDownloadedUpdate();
        return;
      }
      // A completed check returns idle when the current version needs no update.
      const canContinue = checked?.status === 'idle'
        || (checked?.status === 'available' && checked.available?.force === false);
      if (!canContinue) {
        showStatus({
          state: 'failed',
          code: 'UPDATE_REQUIRED',
          action: 'retry-update',
          reason: checked?.status === 'error'
            ? `检查更新失败（${checked.error?.code ?? 'UNKNOWN'}）`
            : '暂未确认当前版本是否可以继续使用。',
          remedy: '请检查内网连接后点击「重试下载更新」或托盘菜单重试',
        });
        return;
      }
      context.updateForce = false;
      createTray();
      if (context.runtime === null) {
        showStatus({ state: 'starting' });
        await startWorkspace({ checkedUpdate: checked });
      }
    } catch (error) {
      if (!context.quitting) await report(error);
    } finally {
      context.retryingUpdate = false;
      if (!context.quitting) createTray();
    }
  }

  async function applyPendingUpdate() {
    const updater = context.updater;
    if (!updater || !context.updateReady || context.quitting) return;
    context.quitting = true;
    try {
      await updater.applyUpdate({
        stopRuntime: () => (context.runtime !== null ? context.runtime.stop() : Promise.resolve()),
        spawnInstaller: options.spawnInstaller ?? (() => {}),
        showInFolder: options.showInFolder ?? ((targetPath) => electron.shell?.showItemInFolder?.(targetPath)),
      });
      app.quit();
    } catch (error) {
      context.quitting = false;
      showStatus({
        state: 'failed',
        code: 'UPDATE_APPLY_FAILED',
        action: 'apply-update',
        reason: `启动安装器失败：${error?.message ?? 'unknown'}`,
        remedy: '请点击「安装更新并重启」或从托盘菜单重试，仍然失败时请联系管理员',
      });
    }
  }

  /** Tray-driven reset when the local profile has plugins incompatible with the embedded dsh runtime. */
  async function resetAndRetryProfile() {
    if (!context.pendingProfileReset || context.retrying || context.quitting || context.runtime !== null) return;
    try {
      // Verify rebuild assets are intact before moving the existing profile or marker.
      locateEnterpriseAssets({ candidates: assetsCandidates });
      archiveIncompatibleProfile({ profileDir: resolvedProfileDir(), markerPath, now });
    } catch (error) {
      context.pendingProfileReset = true;
      createTray();
      showFailure(error);
      return;
    }
    context.pendingProfileReset = false;
    await retryFirstRun();
  }

  /** Tray or in-page retry: the same idempotent first run, then the normal start. */
  async function retryFirstRun() {
    if (context.retrying || context.runtime !== null || context.quitting) return;
    context.retrying = true;
    context.pendingRetry = false;
    context.pendingProfileReset = false;
    createTray();
    showStatus({ state: 'initializing', step: '1' });
    try {
      await ensureEnv();
      if (context.quitting) return;
      await performFirstRun();
      if (context.quitting) return;
      await startWorkspace({ advanceStep: true });
    } catch (error) {
      if (context.quitting) return;
      if (context.runtime !== null) {
        await report(error);
        return;
      }
      context.pendingRetry = true;
      createTray();
      showFailure(error, 'retry-setup');
    } finally {
      context.retrying = false;
    }
  }

  /** Tray or in-page retry for recoverable non-first-run workspace startup failures. */
  async function retryWorkspaceStart() {
    if (context.retrying || context.runtime !== null || context.quitting) return;
    context.retrying = true;
    context.pendingWorkspaceRetry = false;
    createTray();
    showStatus({ state: 'starting' });
    try {
      await ensureEnv();
      if (context.quitting) return;
      await startWorkspace({ advanceStep: false });
    } catch (error) {
      if (!context.quitting) await report(error);
    } finally {
      context.retrying = false;
    }
  }

  async function boot() {
    // What the app needs in order to exist at all, before anything is touched.
    options.preflight?.();
    assertBindHost(bindHost);
    let needed = requiresFirstRun();
    // The interface exists from the first moment; a bare default profile must
    // not (the official sign-in bypasses stay open until the patch is in).
    openWindow();
    createTray();
    showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
    try {
      await ensureEnv();
      if (context.quitting) return { started: false, code: 'STOPPED' };
      const resolvedNeeded = requiresFirstRun();
      if (resolvedNeeded !== needed) {
        needed = resolvedNeeded;
        showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
      }
      if (needed) {
        await performFirstRun();
        if (context.quitting) return { started: false, code: 'STOPPED' };
      }
      const launch = await startWorkspace({ advanceStep: needed });
      if (launch === null) return { started: false, code: 'UPDATE_REQUIRED' };
      if (launch.started === false) return launch;
      return { started: true, origin: launch.origin };
    } catch (error) {
      if (context.quitting) return { started: false, code: 'STOPPED' };
      if (!needed || context.runtime !== null) throw error;
      // The enterprise setup is incomplete, not broken: the window stays on the
      // status page and the tray offers an idempotent retry.
      context.pendingRetry = true;
      createTray();
      const code = showFailure(error, 'retry-setup');
      return { started: false, code, retryable: true };
    }
  }

  async function report(error) {
    const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
    // With the service's record when there is one: how it ended and what it printed.
    record(failureRecord({ at: now(), code, message: error?.message, service: context.runtime?.snapshot() }));
    context.quitting = true;
    // The service was asked to leave already, or it has left. The user is not
    // kept waiting on it: after `failureStopWaitMs` the failure is shown anyway.
    if (context.runtime !== null && context.runtimeStopAttempted !== context.runtime) {
      await stopRuntimeBounded();
    }
    try {
      await electron.dialog.showMessageBox({
        type: 'error',
        title: TITLE,
        message: `${guidanceFor(code) ?? guidanceFor('UNKNOWN')}\n错误码：${code}`,
      });
    } catch {
      // Nothing can be shown (no display, a dialog that fails): the app still leaves.
    }
    app.quit();
    return { started: false, code };
  }

  /** The content fills the window (integrated overlay controls sit above it). */
  function layoutContent() {
    const window = context.window;
    if (window === null || context.content === null) return;
    const [width, height] = window.getContentSize();
    const fullscreen = window.isFullScreen();
    context.content.setBounds(contentBounds({ width, height, barHeight: context.chrome.barHeight, fullscreen }));
  }

  function openWindow() {
    if (context.window !== null) return;
    const chrome = context.chrome;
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
    context.window = window;
    // Everything the user works in — the status page, the workspace — is this
    // view. It gets nothing from the shell: no Node, no preload, an isolated context.
    const content = new electron.WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
    content.setBackgroundColor?.(chrome.window.backgroundColor);
    context.content = content;
    window.contentView.addChildView(content);
    layoutContent();
    if (chrome.frameless) {
      const css = chromeInjectionCss({ platform });
      content.webContents.on('did-finish-load', () => {
        void Promise.resolve(content.webContents.insertCSS?.(css)).catch(() => {});
      });
    }
    if (typeof electron.nativeTheme?.on === 'function') {
      electron.nativeTheme.on('updated', () => {
        if (window.isDestroyed()) return;
        const dark = Boolean(electron.nativeTheme.shouldUseDarkColors);
        const nextBg = themeBackgroundColor({ dark });
        window.setBackgroundColor?.(nextBg);
        content.setBackgroundColor?.(nextBg);
        if (platform === 'win32') {
          window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark }));
        }
      });
    }
    // Zero-preload local status-page self-heal signals: only accepted while on the shell's own local status file.
    content.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame || !context.onStatusPage || context.quitting) return;
      const parsed = parseStatusPageUrl(url);
      if (parsed === null) return;
      if (parsed.hash === '#heluo-retry') {
        if (context.statusAction === 'retry-setup' && context.pendingRetry) {
          void retryFirstRun();
        } else if (context.statusAction === 'retry-workspace' && context.pendingWorkspaceRetry) {
          void retryWorkspaceStart();
        } else if (canRetryUpdate()) {
          void retryUpdateCheckAndDownload();
        }
      } else if (parsed.hash === '#heluo-apply-update' && context.statusAction === 'apply-update' && context.updateReady) {
        void applyPendingUpdate();
      } else if (parsed.hash === '#heluo-diagnose') {
        if (context.diagnosisTarget !== null && !context.diagnosing) {
          void runDiagnosis(context.diagnosisTarget);
        }
      }
    });
    const stay = (event) => event.preventDefault();
    window.webContents.on('will-navigate', stay);
    window.webContents.on('will-redirect', stay);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // Only the local web profile loads in the content. A link or a script that navigates
    // elsewhere, or asks for a new window, hands an http(s) address to the
    // system browser; everything else is stopped before a loader sees it. The
    // trusted origin is set when the workspace starts; until then only the
    // shell's own status page has been loaded, and it links nowhere.
    const guard = (target) => {
      const action = classifyTarget(target, { origin: context.trustedOrigin ?? undefined });
      if (action === 'external') {
        const logOpenFailure = (error) => record(externalOpenFailed({ at: now(), target, error }));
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
      if (classifyTarget(url, { origin: context.trustedOrigin ?? undefined }) !== 'load') event.preventDefault();
    });
    content.webContents.setWindowOpenHandler(({ url }) => {
      guard(url);
      return { action: 'deny' };
    });
    electron.session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => callback(permissionAllowed(permission)));
    electron.session.defaultSession.setPermissionCheckHandler(() => permissionAllowed());
    window.on('close', (event) => {
      const action = closeAction({ platform, trayAttached: context.tray !== null });
      if (context.firstRunInstall === null && (context.quitting || action === 'quit')) return;
      event.preventDefault();
      // With no tray, the first close requests quit without destroying the finishing window.
      if (action === 'quit' && !context.quitting) void quit();
      else window.hide();
    });
    window.on('resize', layoutContent);
    window.on('focus', () => {
      content.webContents.focus();
    });
    window.on('enter-full-screen', layoutContent);
    window.on('leave-full-screen', layoutContent);
    return window;
  }

  /** The tray follows the shell's state: a pending setup or workspace retry adds the matching entry. */
  function createTray() {
    const template = [
      { label: '显示窗口', click: reveal },
      ...(context.pendingProfileReset ? [{ label: '重置桌面配置并重试', click: () => void resetAndRetryProfile() }] : []),
      ...(context.pendingRetry ? [{ label: '重试企业配置', click: () => void retryFirstRun() }] : []),
      ...(context.pendingWorkspaceRetry ? [{ label: '重新启动工作台', click: () => void retryWorkspaceStart() }] : []),
      ...(canRetryUpdate() ? [{ label: '重试下载更新', click: () => void retryUpdateCheckAndDownload() }] : []),
      ...(context.updateReady ? [{ label: `安装更新 ${context.updateVersion ?? ''}（重启）`.trim(), click: () => void applyPendingUpdate() }] : []),
      { label: '退出', click: () => void quit() },
    ];
    const menu = electron.Menu.buildFromTemplate(template);
    if (context.tray !== null) {
      context.tray.setContextMenu(menu);
      return;
    }
    if (typeof electron.Tray !== 'function' || options.trayIcon === undefined) return;
    try {
      const tray = new electron.Tray(electron.nativeImage.createFromPath(options.trayIcon));
      tray.setToolTip(TITLE);
      tray.setContextMenu(menu);
      tray.on('click', reveal);
      context.tray = tray;
    } catch {
      // No tray on this desktop: closing the window then quits (see closeAction).
      context.tray = null;
    }
  }

  function reveal() {
    if (context.window === null || context.window.isDestroyed()) return;
    present();
    context.window.focus();
  }

  async function quit() {
    if (context.quitting) return;
    if (context.firstRunInstall === null) {
      const confirmation = quitConfirmation();
      if (confirmation.required) {
        const { response } = await electron.dialog.showMessageBox({
          type: 'question',
          buttons: ['退出', '取消'],
          defaultId: 1,
          cancelId: 1,
          title: TITLE,
          message: confirmation.message,
        });
        if (response !== 0 || context.quitting) return;
      }
    }
    const finishing = context.firstRunInstall;
    if (finishing !== null) showStatus({ state: 'finishing-setup' });
    context.quitting = true;
    if (finishing !== null) {
      try {
        await finishing;
      } catch (error) {
        showFailure(error);
      }
    }
    // The app leaves only once the web profile has. A stop that never completes keeps the app alive.
    if (context.runtime !== null) await context.runtime.stop();
    app.quit();
  }

  return { outcome: Promise.resolve().then(() => app.whenReady()).then(boot).catch(report) };
}
