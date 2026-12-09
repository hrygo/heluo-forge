import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { appendDiagnostic, diagnosisRecord, externalOpenFailed, failureRecord, firstRunDone, firstRunStopped, iamLoginRecord, installerTimings, installerVerdict, portConflictRecord, readDiagnosisTarget, statusQuery } from './diagnostic.mjs';
import { fail } from './errors.mjs';
import {
  archiveProfileForRebuild,
  confirmProfileBackup,
  discardRestoredDeliverySecret,
  employeePackageHasCli,
  firstRunNeeded,
  identifyEmployeePackage,
  initializeProfile,
  inspectFoundationLock,
  invalidatePreviousFirstRunMarker,
  locateEnterpriseAssets,
  readDesktopIamPolicy,
  readDesktopPresentation,
  readFirstRunMarker,
  repairProfileCli,
  writeFirstRunMarker,
} from './first-run.mjs';
import { closeAction } from './lifecycle.mjs';
import { assertBindHost } from './loopback.mjs';
import { consoleLevel, silentShellLog } from './log.mjs';
import { classifyTarget, DESKTOP_IAM_SIGN_IN_PATH, isDesktopIamTarget, permissionAllowed } from './navigation.mjs';
import { createPowerMonitor } from './power-monitor.mjs';
import { createUpdateNoticeView } from './update-notice-view.mjs';
import {
  OVERLAY_HEIGHT,
  chromeInjectionCss,
  chromeInjectionScript,
  contentBounds,
  themeBackgroundColor,
  titleBarOverlayOptions,
  windowChrome,
} from './window-chrome.mjs';

// The enterprise sign-in (`./iam-login.mjs`), the update preference record
// (`./update-notice-state.mjs`, with the updater) and the IAM connectivity probe
// (`./iam-probe.mjs`) are loaded where each is first used: a sign-in asked for,
// an updater at hand, a diagnosis run. A start that does none of them never
// parses any of them.

const TITLE = '小原 Work';
const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/**
 * How long after the workspace page has loaded before the login shell is asked
 * again for the next start. The page and the service are still settling then,
 * and a shell with nvm or conda to initialise would compete with them.
 */
const LOGIN_ENV_REFRESH_DELAY_MS = 5_000;
/**
 * How old the answer of the update check that began at boot may be when a
 * workspace start reads it. An answer that waited through a first run or a long
 * pause says nothing about now: a forced update published in that time must
 * still stop the start, so the start asks again.
 */
const UPDATE_PREFETCH_MAX_AGE_MS = 30_000;
const PACKAGE_ACTIONS = {
  'install-nsis': ['install', '安装更新'],
  'reveal-nsis': ['locate-nsis', '打开安装包所在文件夹'],
  'reveal-managed': ['locate-managed', '查看安装包'],
  'open-dmg': ['open-dmg', '打开安装包'],
  'open-deb': ['open-deb', '打开系统安装器'],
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

// Recovery guidance for the status page and fatal startup dialog.
const GUIDANCE = Object.freeze({
  ASSETS_NOT_FOUND: '缺少安装文件。请向管理员获取完整的小原 Work 安装包。',
  ASSETS_INVALID: '安装文件不完整或已被改动。请向管理员获取新的小原 Work 安装包。',
  ASSETS_ARCHIVE_INVALID: '没能保存安装文件。请把诊断信息发给管理员。',
  FIRST_RUN_FAILED: '首次准备没有完成。请重试，如果仍然失败，请联系管理员。',
  FIRST_RUN_FOUNDATION_UNVERIFIED: '无法确认安装文件齐全且版本匹配。请向管理员获取新的小原 Work 安装包。',
  FIRST_RUN_MARKER: '没能保存首次使用的设置。重试后如果仍然失败，请联系管理员。',
  BAD_ARGUMENT: '请用完整的小原 Work 安装包重新安装。',
  BIND_HOST_REJECTED: '启动设置有问题。请联系管理员。',
  SPAWN_FAILED: '请重新打开小原 Work。如果还是打不开，请联系管理员。',
  START_TIMEOUT: '启动时间太长。请重新打开小原 Work。',
  PORT_CONFLICT: '本机端口被其他程序占用。请关闭可能占用本机端口的程序（或重启电脑）后点「重试」；如果仍失败，请联系管理员。',
  EXITED_BEFORE_READY: '启动中断了。请重新打开小原 Work。',
  PROFILE_INCOMPATIBLE: '旧设置与当前版本不兼容。请重置桌面配置后重试。',
  EXITED: '请重新打开小原 Work。如果还是打不开，请联系管理员。',
  LAUNCH_URL_INVALID: '工作台地址有问题。请联系管理员。',
  LAUNCH_URL_REJECTED: '工作台地址有问题。请联系管理员。',
  WORKSPACE_HTTP_ERROR: '工作台页面暂时打不开。请重新打开小原 Work。',
  WORKSPACE_FOUNDATION_UNVERIFIED: '请联系管理员检查安装，修好后重新打开小原 Work。',
  STOPPED: '请重新打开小原 Work。',
  STOPPING: '小原 Work 还在退出。请稍后再打开。',
  EMBEDDED_RUNTIME_MISSING: '请用完整的小原 Work 安装包重新安装。',
  INSTALLER_CAPABILITY_MISSING: '安装文件与当前版本不匹配。请向管理员获取新的小原 Work 安装包。',
  IAM_SECRET_DELIVERY_NOT_WRITABLE: '请联系管理员检查安装文件的权限，处理后重试。',
  IAM_SECRET_DELIVERY_CHANGED: '请联系管理员核对安装文件，处理后重试。',
  IAM_CLI_REGISTRATION_BUSY: '命令行工具正在安装或修复。请稍后再试。',
  IAM_CLI_TARGET_INCOMPATIBLE: '命令行工具与当前版本不匹配。请在小原 Work 的托盘菜单选择「修复命令行工具」。',
  UPDATE_NOTICE_STATE_FAILED: '无法保存更新状态。请检查应用数据目录是否可写。',
  UPDATE_ROLLBACK_PREPARE_FAILED: '无法保留旧版回滚归档。请确认磁盘空间与目录权限后重试。',
  UPDATE_STOP_FAILED: '工作台暂未退出。请完成当前任务后重试。',
  UNKNOWN: '请重新打开小原 Work。如果还是打不开，请联系管理员。',
});

/** The guidance shown for a failure code; null when there is none. */
export function guidanceFor(code) {
  return GUIDANCE[code] ?? null;
}

/** The origin of an address, or null: an address itself can carry what the log must not. */
const originOf = (target) => {
  try {
    return new URL(String(target)).origin;
  } catch {
    return null;
  }
};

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
 *   runtimeOptions?: object, port?: string, runtimePidStore?: object, orphanReclaim?: object, trayIcon?: string,
 *   statusPage?: string, updatePage?: string, updateStatePath?: string, preflight?: Function,
 *   failureStopWaitMs?: number, diagnosticLog?: string, now?: Function, scriptExec?: Function,
 *   pnpmStore?: Function, profileDir?: string, resolveProfileDir?: Function, dshVersion?: string, cliNode?: string,
 *   probeIam?: Function, allowMockIam?: boolean, iamWindowSizePath?: string, log?: object, appVersion?: string,
 *   envSource?: Function, refreshEnv?: Function, envRefreshDelayMs?: number}} options
 *   `log` is the shell's log (`log.mjs`); without one, nothing is written.
 *   `envSource()` says where the login shell's part of the environment came from in this start.
 *   `refreshEnv()` asks the login shell again and answers the environment made from what it said,
 *   or null when it said nothing.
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

  // The enterprise sign-in is loaded when it is first asked for: a start that signs nobody in never parses it.
  let iamLogin = null;
  let iamLoginLoading = null;
  let signInEpoch = 0;

  /**
   * The sign-in, made once: it keeps nothing between its attempts but what is
   * remembered for them. Asks that arrive while it is being loaded share the
   * one loading; one that failed is not kept, so that the next ask loads again.
   */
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
        getAllowedHttpOrigin: () => context.allowedHttpOrigin,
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

  /**
   * The sign-in window for `input`. Once the sign-in is loaded an ask reaches
   * it at once, so that a second click finds the open window where it is. An
   * ask made before the module is there opens once it is, unless cancelled since.
   */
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

  /** Ends the sign-in under way, and withdraws an ask that is still waiting for its module. */
  function cancelIamLogin() {
    signInEpoch += 1;
    return iamLogin?.cancel();
  }

  const context = {
    window: null,
    windowPresented: false,
    content: null,
    tray: null,
    fallbackMenu: null,
    runtime: null,
    firstRunInstall: null,
    cliOutcome: null,
    cliRepair: null,
    runtimeStopAttempted: null,
    portReclaimTried: false,
    quitting: false,
    retrying: false,
    retryingUpdate: false,
    checkingUpdate: false,
    updateCheckTimer: null,
    powerMonitor: null,
    powerProbeInFlight: false,
    pendingRetry: false,
    pendingProfileReset: false,
    pendingWorkspaceRetry: false,
    resetRetryCount: 0,
    updater: options.updater ?? null,
    // The updater, resolved once per boot; a check in flight, shared by whoever asks for it.
    updaterReady: null,
    updaterReachable: false,
    updateInFlight: null,
    // The answer of the check that began at boot, kept until a workspace start consults it, with when it began.
    updatePrefetch: null,
    // The read-only check of the installed profile, kept for the workspace start at hand.
    workspaceVerify: null,
    // The launcher a first run left for the time the workspace starts.
    deferredCliRepair: false,
    // How long the stages of this boot took, told once the workspace page is loaded or has failed.
    bootAt: 0,
    timings: {},
    timingTold: false,
    updateAvailable: false,
    updateDownloading: false,
    updateReady: false,
    updateVersion: null,
    updateForce: false,
    updateOfferRequired: false,
    updateNotice: null,
    updateNoticeUnavailable: false,
    updatePreferences: null,
    updateExpanded: false,
    updateShownVersion: null,
    updateFeedback: null,
    updateOperation: false,
    updateStopPending: false,
    updateSuccess: null,
    updateRequiredPhase: null,
    updateRequiredPrimary: null,
    updateRequiredRevision: 0,
    workspaceLoaded: false,
    trustedOrigin: null,
    allowedHttpOrigin: options.allowedHttpOrigin ?? null,
    // The sign-in toolbar's platform name; null means the product default.
    iamDisplayName: null,
    onStatusPage: false,
    statusAction: null,
    statusLoad: null,
    statusStep: null,
    diagnosisTarget: null,
    diagnosingLoad: null,
    resolvedEnv: options.env ?? null,
    envPromise: null,
    // The login shell asked again for the next start: the asking under way, and the timer that defers it.
    envRefresh: null,
    envRefreshTimer: null,
    chrome: windowChrome({ platform, dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }),
  };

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

  /**
   * The login shell asked again. One asking serves whoever asks while it is
   * under way. Null when there is nobody to ask or the shell said nothing, and
   * then the environment of this start is all there is.
   */
  function refreshEnv() {
    if (typeof options.refreshEnv !== 'function') return Promise.resolve(null);
    if (context.envRefresh === null) {
      context.envRefresh = Promise.resolve()
        .then(() => {
          clearTimeout(context.envRefreshTimer);
          context.envRefreshTimer = null;
          return options.refreshEnv();
        })
        .catch(() => null)
        .finally(() => {
          context.envRefresh = null;
        });
    }
    return context.envRefresh;
  }

  /**
   * Once the workspace is up, the login shell is asked again where this start
   * used its kept answer, so that the next start finds a fresh one. The
   * environment of the running workspace is not touched: a start keeps what it
   * began with. It happens once a start, a moment after the page has loaded.
   */
  function scheduleLoginEnvRefresh() {
    if (context.envRefresh !== null || context.envRefreshTimer !== null || typeof options.refreshEnv !== 'function') return;
    if (options.envSource?.() !== 'cache') return;
    const timer = setTimeout(() => {
      context.envRefreshTimer = null;
      void refreshEnv();
    }, options.envRefreshDelayMs ?? LOGIN_ENV_REFRESH_DELAY_MS);
    timer.unref?.();
    context.envRefreshTimer = timer;
  }

  /**
   * The updater, resolved once per boot from the package's optional settings.
   * They never block an already-initialized workspace: what cannot be read is
   * left as it is and the answer is null. It is asked for as soon as the window
   * is up, so that the update check is under way while the environment, a first
   * run and the profile check proceed; its answer is still consulted before the
   * workspace starts.
   */
  function prepareUpdater() {
    if (context.updaterReady === null) {
      context.updaterReady = Promise.resolve().then(async () => {
        const needsUpdater = context.updater === null && typeof options.resolveUpdater === 'function';
        if (context.iamDisplayName === null || context.allowedHttpOrigin === null || needsUpdater) {
          try {
            const { directory } = locateEnterpriseAssets({ candidates: assetsCandidates, platform });
            context.iamDisplayName ??= readDesktopPresentation(directory).iamDisplayName;
            context.allowedHttpOrigin ??= readDesktopIamPolicy(directory).allowedHttpOrigin;
            if (needsUpdater) context.updater = await options.resolveUpdater(directory);
          } catch {
            // Optional package settings do not block an already-initialized workspace.
          }
        }
        if (context.updatePreferences === null && context.updater) {
          // The preference record travels with the updater it belongs to, and is read once there is one.
          const { createUpdateNoticeState } = await import('./update-notice-state.mjs');
          context.updatePreferences = createUpdateNoticeState({
            path: options.updateStatePath,
            scope: context.updater.getScopeKey?.(),
            currentVersion: context.updater.getState?.().currentVersion,
            now,
            processRunning: options.updateProcessRunning,
          });
        }
        return context.updater;
      }).catch((error) => {
        // A preference store that could not be read is asked again at the next start.
        context.updaterReady = null;
        throw error;
      });
    }
    return context.updaterReady;
  }

  /**
   * The update check in flight, shared: a caller that arrives while one is under
   * way waits for the same answer, instead of being handed the updater's
   * `checking` state as if it were a result.
   */
  function requestUpdateCheck() {
    if (context.updateInFlight === null) {
      const checkStart = performance.now();
      context.updateInFlight = context.updater.checkForUpdates()
        .then((checked) => {
          context.timings.updateCheckMs = elapsedMs(checkStart);
          return checked;
        })
        .finally(() => {
          context.updateInFlight = null;
        });
    }
    return context.updateInFlight;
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
    if (context.workspaceVerify === null) {
      const controller = new AbortController();
      const verifyStart = performance.now();
      const promise = Promise.resolve()
        .then(() => verifyWorkspace(controller.signal))
        .then(
          (value) => ({ ok: true, value }),
          (error) => ({ ok: false, error }),
        )
        .then((outcome) => {
          context.timings.verifyMs = elapsedMs(verifyStart);
          return outcome;
        });
      context.workspaceVerify = { controller, promise };
    }
    return context.workspaceVerify;
  }

  /** End a check nobody will read and forget it, so that the next start checks again. */
  function dropWorkspaceVerification() {
    const verification = context.workspaceVerify;
    if (verification === null) return null;
    verification.controller.abort();
    context.workspaceVerify = null;
    return verification.promise;
  }

  /** Wait for the profile check and refuse on its refusal: a first run is recorded only after it. */
  async function checkedProfile() {
    if (typeof verifyWorkspace !== 'function') return undefined;
    const outcome = await startWorkspaceVerification().promise;
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  /**
   * How long this boot took, stage by stage, told once the workspace page has
   * loaded or failed to. The line is what tells a slow start from a broken one;
   * it carries durations only. A boot that measured nothing says nothing.
   *
   * `windowReadyMs` counts from the start of the process to the first time the
   * window was shown; the others from the beginning of the boot.
   * `envSource` says where the login shell's part of the environment came from,
   * `cache`, `live` or `fallback`; where there is no login shell nothing is said.
   */
  function tellTimings(outcome) {
    if (context.timingTold || Object.keys(context.timings).length === 0) return;
    context.timingTold = true;
    const { windowReadyMs, envMs, firstRunMs, verifyMs, updateCheckMs, runtimeMs, loadMs } = context.timings;
    const envSource = options.envSource?.();
    log.info('startup.timing', {
      outcome, bootMs: elapsedMs(context.bootAt), windowReadyMs, envMs,
      ...(envSource == null ? {} : { envSource }),
      firstRunMs, verifyMs, updateCheckMs, runtimeMs, loadMs,
    });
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
    if (closeAction({ platform, trayAttached: context.tray !== null }) === 'quit') void quit({ reason: 'closed' });
  });
  app.on('before-quit', (event) => {
    // Keep the single-instance lock while the installer can still change the profile or CLI registration.
    if (context.quitting && context.firstRunInstall === null && context.cliRepair === null) return;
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
    const directory = (context.resolvedEnv === null ? undefined : options.resolveProfileDir?.(context.resolvedEnv)) ?? options.profileDir;
    return typeof directory === 'string' && directory !== '' ? resolve(directory) : directory;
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

  function reportCliOutcome(outcome, { notify = false } = {}) {
    const status = outcome?.status === 'registered' && platform !== 'win32' && options.loginPathVerified?.() === false
      ? 'path-manual' : outcome?.status;
    if (status === 'registered'
      || (status === 'path-manual' && typeof outcome.commandPath === 'string' && outcome.commandPath !== '')) {
      context.cliOutcome = { ...outcome, status };
    } else {
      const code = typeof outcome?.code === 'string' && /^(?:IAM_CLI_[A-Z0-9_]{1,60}|ASSETS_INVALID)$/u.test(outcome.code)
        ? outcome.code : 'IAM_CLI_TARGET_INCOMPATIBLE';
      context.cliOutcome = { status: 'unavailable', code };
      record(`=== ${now().toISOString()} 命令行工具未启用 (${code}) ===`);
    }
    refreshTray();
    if (context.quitting || !notify) return;
    const { status: reportedStatus, commandPath } = context.cliOutcome;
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

  /**
   * Reconcile the launcher of the command line tool. A repair the user asked
   * for (`freshEnv`) hears the login shell again first: the start may have used
   * a kept answer, and the terminal as it is now is what the launcher must fit.
   */
  function repairCli({ notify = false, freshEnv = false } = {}) {
    if (context.quitting || context.firstRunInstall !== null) return;
    if (context.cliRepair !== null) return context.cliRepair;
    const candidate = identifyEmployeePackage({ candidates: assetsCandidates });
    if (candidate === null || !employeePackageHasCli(candidate.directory)) {
      if (notify) reportCliOutcome({ code: 'ASSETS_INVALID' }, { notify });
      return;
    }
    const repair = Promise.resolve().then(async () => {
      const env = freshEnv ? ((await refreshEnv()) ?? await ensureEnv()) : await ensureEnv();
      const profileDir = resolvedProfileDir();
      const assets = locateEnterpriseAssets({ candidates: [candidate.directory], platform });
      if (firstRunNeeded({ markerPath, manifestDigest: assets.manifestDigest, profile, dshVersion: options.dshVersion, profileDir })) {
        fail('IAM_CLI_TARGET_INCOMPATIBLE', 'the desktop profile has no matching installation record');
      }
      const installer = await loadInstaller(assets.installerPath);
      if (context.quitting) return;
      const outcome = await repairProfileCli({
        assets, installer, env, profileDir, cliNode: options.cliNode, loginPathVerified: options.loginPathVerified?.(),
        loginPath: options.loginPath?.(),
      });
      reportCliOutcome(outcome, { notify });
    }).catch((error) => {
      reportCliOutcome({ code: error?.code }, { notify });
    }).finally(() => {
      context.cliRepair = null;
      refreshTray();
    });
    context.cliRepair = repair;
    refreshTray();
    return repair;
  }

  /** Register the launcher a first run left for later, beside the workspace that follows it. */
  function reconcileDeferredCli() {
    if (!context.deferredCliRepair) return null;
    context.deferredCliRepair = false;
    return repairCli();
  }

  /** The installer-driven part: verify the package, install, record the run. */
  async function performFirstRun() {
    const resolvedEnv = await ensureEnv();
    if (context.quitting) return false;
    updateStatusStep(1);
    if (!requiresFirstRun()) return true;
    const assets = locateEnterpriseAssets({ candidates: assetsCandidates, platform });
    log.info('first-run.begin', { package: assets.manifest?.version ?? null });
    if (context.allowedHttpOrigin === null) {
      context.allowedHttpOrigin = readDesktopIamPolicy(assets.directory).allowedHttpOrigin;
    }
    updateStatusStep(2);
    // main.mjs resolves the installer module through a dynamic import: await
    // it, or the profile initializer receives a Promise instead of a module.
    const installer = await loadInstaller(assets.installerPath);
    if (context.quitting) return;
    options.preflightDesktopDelivery?.(installer, assets.pluginDirectory);
    // Resolve pnpm before archiving so quit during that probe leaves the old
    // profile in place.
    const pnpmStore = typeof options.pnpmStore === 'function' ? await options.pnpmStore() : undefined;
    if (context.quitting) return;
    const profileDir = resolvedProfileDir();
    const recordedDshVersion = readFirstRunMarker(markerPath)?.dshVersion;
    const canRebuild = typeof profileDir === 'string' && profileDir !== '' && typeof options.dshVersion === 'string' && options.dshVersion !== '';
    const needsRebuild = canRebuild && typeof recordedDshVersion === 'string' && recordedDshVersion !== '' && recordedDshVersion !== options.dshVersion;
    if (!needsRebuild) invalidatePreviousFirstRunMarker(markerPath, assets.manifestDigest);
    if (canRebuild) {
      if (needsRebuild) {
        await archiveProfileForRebuild({
          assets, env: resolvedEnv, profileDir, markerPath, now, canArchive: () => !context.quitting,
        });
        if (context.quitting) return;
      }
    }
    // The installer is about to change the profile: any check made before it is spent.
    dropWorkspaceVerification();
    const finishing = initializeProfile({
      assets, installer, env: resolvedEnv, exec, scriptExec: options.scriptExec, profile, dsh: embeddedCommand, pnpmStore, platform,
      cliNode: options.cliNode, loginPathVerified: options.loginPathVerified?.(),
      loginPath: options.loginPath?.(),
    }).then(async (outcome) => {
      if (outcome.result.clientSecret === 'pending-discovery') {
        await checkedProfile();
        const verdict = installerVerdict(outcome.result.iamDiscovery);
        context.pendingRetry = true;
        record(firstRunDone({ at: now(), outcome }));
        log.info('first-run.waiting-iam', { code: verdict.code });
        refreshTray();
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
        if (outcome.result.cli?.status === 'deferred') context.deferredCliRepair = true;
        else reportCliOutcome(outcome.result.cli);
      }
      return true;
    });
    context.firstRunInstall = finishing;
    try {
      return await finishing;
    } finally {
      context.firstRunInstall = null;
    }
  }

  /** Keep hidden, minimized and background windows in place when a page loads. */
  function present({ requested = false } = {}) {
    const { window } = context;
    if ((context.quitting && context.firstRunInstall === null) || window === null || window.isDestroyed()) return;
    if (requested || !context.windowPresented) {
      context.windowPresented = true;
      // First shown: the moment the user was waiting for, counted from the start of the process.
      context.timings.windowReadyMs ??= Math.round(performance.now());
      window.show();
    } else if (!window.isVisible() || window.isMinimized() || !window.isFocused()) {
      return;
    }
    context.content?.webContents.focus();
  }

  /** The status page with what is known about the current state; nothing else is loaded before the workspace. */
  function showStatus(query, diagnosisTarget = null) {
    if (context.quitting) return;
    context.workspaceLoaded = false;
    context.updateNotice?.hide();
    void cancelIamLogin();
    log.info('window.status', { state: query?.state, ...(query?.code === undefined ? {} : { code: query.code }) });
    context.statusAction = query?.action ?? null;
    context.diagnosisTarget = diagnosisTarget;
    if (typeof options.statusPage !== 'string' || context.window === null) return;
    context.trustedOrigin = null;
    context.onStatusPage = true;
    context.statusStep = query?.state === 'initializing' ? Number(query.step ?? 1) : null;
    if (platform === 'win32') {
      context.window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }));
    }
    const nextQuery = {
      platform, ...query,
      ...(context.tray === null && ['failed', 'waiting-iam'].includes(query.state) ? { tray: '0' } : {}),
      ...(diagnosisTarget !== null ? { diagnose: '1' } : {}),
    };
    const load = context.content.webContents.loadFile(options.statusPage, { query: nextQuery });
    context.statusLoad = load;
    // A later status page or the workspace may cancel this navigation.
    load.then(
      () => {
        if (context.statusLoad !== load) return;
        replayStatusStep();
        present();
      },
      () => {
        if (context.statusLoad !== load) return;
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
    record(context.runtime === null
      ? firstRunStopped({ at: now(), code, verdict, error })
      : failureRecord({ at: now(), code, message: error?.message, service: context.runtime.snapshot() }));
    // The entry above is the whole account; this is its place in time, and how
    // long the boot's finished stages took.
    log.error('shell.failure', {
      code,
      stage: context.runtime === null ? 'first-run' : 'workspace',
      ...(verdict === null ? {} : { installer: verdict.code }),
      ...(error?.message === undefined ? {} : { message: error.message }),
      ...(verdict?.timings === undefined ? {} : { timings: verdict.timings }),
    });
    tellTimings(code);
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
    const load = context.statusLoad;
    if (load === null || context.diagnosingLoad === load) return;
    context.diagnosingLoad = load;
    try {
      const result = await probeIam(target.url);
      record(diagnosisRecord({ at: now(), result }));
      log.info('iam.diagnosis', { verdict: result?.verdict ?? null });
      if (context.statusLoad === load && context.onStatusPage && !context.quitting) {
        void Promise.resolve(
          context.content?.webContents.executeJavaScript?.(`window.__heluoSetDiagnosis?.(${JSON.stringify(result)})`),
        ).catch(() => {});
      }
    } catch {
      // Unexpected probe errors must not disturb the shell's retry state.
    } finally {
      if (context.diagnosingLoad === load) context.diagnosingLoad = null;
    }
  }

  /** Wait up to `failureStopWaitMs` for a failed runtime to exit; returns true only when stopped cleanly. */
  async function stopRuntimeBounded(onTimeout) {
    const rt = context.runtime;
    if (rt === null) return true;
    context.runtimeStopAttempted = rt;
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

  /**
   * The lease that lets the next boot tell this run's profile process apart
   * from a stranger on the same port. Written the moment the process exists,
   * dropped the moment it is seen to leave; a run killed outright leaves it
   * behind on purpose.
   */
  function writeRuntimeLease(handle) {
    if (runtimePidStore === null || port === null || !Number.isSafeInteger(handle?.pid) || handle.pid <= 1) return;
    const saved = runtimePidStore.save({ pid: handle.pid, profile, port, execPath: embeddedCommand });
    if (saved !== true) log.warn('runtime.pid-lease-unwritable');
  }

  /** The conflict's kind in the first-run log, sanitized: no command line of any third-party process. */
  function recordPortConflictOutcome(outcome) {
    if (outcome === null || outcome === undefined || outcome.status === 'none') return;
    if (outcome.status === 'reclaimed') record(portConflictRecord({ at: now(), verdict: 'reclaimed', pid: outcome.pid }));
    else if (outcome.status === 'not-owned') record(portConflictRecord({ at: now(), verdict: 'other', pid: outcome.pid }));
    else record(portConflictRecord({ at: now(), verdict: 'unresolved' }));
  }

  /**
   * The one controlled reclaim for a port this boot did not start: the listener
   * is verified to be this shell's own leftover before anything is signalled,
   * and a reclaim that succeeded buys a single restart of the same runtime.
   *
   * @returns {Promise<{launch: object} | {failure: object} | null}
   *   the launch the retry produced, the failure it ended with, or null when
   *   the conflict stands
   */
  async function reclaimOccupiedPort() {
    if (orphanReclaim === null || context.portReclaimTried) return null;
    context.portReclaimTried = true;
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
      return { launch: await context.runtime.start() };
    } catch (error) {
      return { failure: error };
    }
  }

  async function handleWorkspaceStartFailure(error, retryable = RETRYABLE_WORKSPACE_CODES.has(error?.code)) {
    if (context.quitting) return { started: false, code: error?.code ?? 'STOPPED' };
    // The next start, if there is one, checks the profile again.
    dropWorkspaceVerification();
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
    refreshTray();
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
      context.timings.loadMs = elapsedMs(pageLoadStart);
      // Chromium can finish loading an HTTP error document on the same origin.
      if (responseCode < 200 || responseCode >= 300) {
        void handleWorkspaceStartFailure({ code: 'WORKSPACE_HTTP_ERROR', message: `HTTP ${responseCode}` });
        return;
      }
      log.info('workspace.loaded', { origin: launch.origin, status: responseCode });
      tellTimings('loaded');
      present();
      afterLoad();
    }

    function failed(error) {
      if (typeof error?.url === 'string' && !isWorkspace(error.url)) return;
      if (!stopObserving() || context.quitting) return;
      context.timings.loadMs = elapsedMs(pageLoadStart);
      const failure = context.runtime.snapshot().failure;
      // Electron's error can carry the launch address: only its code is safe to repeat.
      log.warn('workspace.load-failed', { code: error?.code ?? null, runtime: failure?.code ?? null });
      const code = failure?.code ?? 'EXITED';
      tellTimings(code);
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

  /** Start the web profile and move the window onto it, unless a forced update blocks entry. */
  async function startWorkspace({ advanceStep = false, checkedUpdate } = {}) {
    await ensureEnv();
    if (context.quitting) return { started: false, code: 'STOPPED' };
    // The profile check begins now. It runs beside the update answer, and the
    // one made after a first run is the same check: neither is waited for twice.
    if (typeof verifyWorkspace === 'function') startWorkspaceVerification();
    let check = null;
    let checked;
    try {
      await prepareUpdater();
      if (context.quitting) return { started: false, code: 'STOPPED' };
      // Update actions are offered from here on: a setup that is still running has none.
      context.updaterReachable = true;
      refreshTray();
      checked = checkedUpdate === undefined ? await checkBeforeWorkspace() : checkedUpdate;
      if (context.quitting) return { started: false, code: 'STOPPED' };
      if (checked?.status === 'available' && checked.available?.force === true) {
        void stageDownloadedUpdate();
        return null;
      }
      if (advanceStep) updateStatusStep(3);
      // The start that goes ahead takes the check made for it.
      check = context.workspaceVerify;
      context.workspaceVerify = null;
    } finally {
      // A start that did not take the check will never read it: it is ended, and
      // the next start checks again.
      dropWorkspaceVerification();
    }

    context.runtimeStopAttempted = null;
    context.portReclaimTried = false;
    // A run that did not leave cleanly may have left its profile process behind,
    // still holding the fixed port: the lease names it, and a verified leftover
    // is reclaimed before the first spawn of this run.
    await reclaimLeaseOrphan();
    const runtimeStart = performance.now();
    context.runtime = createRuntime({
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
          candidates: assetsCandidates, markerPath, profile, profileDir: resolvedProfileDir(),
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
        // The process the lease named has left: the record goes with it, so a
        // lease that survives to the next boot names a process nobody saw leave.
        if (type === 'exit') runtimePidStore?.clear?.();
      },
    });
    let launch;
    let startFailure = null;
    try {
      launch = await context.runtime.start();
    } catch (error) {
      startFailure = error;
    }
    if (launch === undefined && startFailure?.code === 'PORT_CONFLICT') {
      const retry = await reclaimOccupiedPort();
      if (retry?.launch !== undefined) launch = retry.launch;
      else if (retry?.failure !== undefined) startFailure = retry.failure;
    }
    if (launch === undefined) {
      context.timings.runtimeMs = elapsedMs(runtimeStart);
      return handleWorkspaceStartFailure(startFailure);
    }
    context.timings.runtimeMs = elapsedMs(runtimeStart);
    log.info('workspace.serving', { origin: launch.origin });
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
    refreshTray();
    loadWorkspacePage(launch, () => {
      confirmProfileStart();
      context.workspaceLoaded = true;
      updatePresentation();
      schedulePeriodicUpdateCheck();
      scheduleLoginEnvRefresh();
      if (checked?.status === 'available') void stageDownloadedUpdate();
    });
    return launch;
  }

  function confirmProfileStart() {
    context.resetRetryCount = 0;
    confirmProfileBackup(resolvedProfileDir());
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
    const updater = context.updater;
    if (!updater || context.quitting) return null;
    // The check that began at boot is this start's answer while it is new, whether
    // it is still under way or already in; an older one is left behind and the
    // start asks again.
    const prefetched = context.updatePrefetch;
    context.updatePrefetch = null;
    const checked = await (prefetched !== null && performance.now() - prefetched.at <= UPDATE_PREFETCH_MAX_AGE_MS
      ? prefetched.promise
      : requestUpdateCheck());
    const force = checked?.available?.force;
    log.info('update.check', {
      status: checked?.status ?? null,
      ...(checked?.available?.version === undefined ? {} : { version: checked.available.version }),
      ...(checked?.error == null ? {} : { code: checked.error.code ?? null }),
    });
    if (checked?.status !== 'available' || typeof force !== 'boolean' || context.quitting) return checked;
    context.updateVersion = checked.available.version ?? null;
    context.updateForce = force;
    context.updateOfferRequired = force;
    if (context.updateForce) {
      context.updateReady = false;
      showStatus({
        state: 'failed',
        code: 'UPDATE_REQUIRED',
        reason: `当前版本过低，正在下载强制更新 ${context.updateVersion ?? ''}`.trim(),
      });
      refreshTray();
    }
    return checked;
  }

  async function stageDownloadedUpdate() {
    const updater = context.updater;
    if (!updater || context.quitting) return;
    context.updateDownloading = true;
    updatePresentation({ allowAutomatic: false });
    let ready;
    try {
      ready = await updater.downloadUpdate();
    } catch (error) {
      ready = { status: 'error', error };
    } finally {
      context.updateDownloading = false;
    }
    if (context.quitting) return;
    log.info('update.download', {
      status: ready?.status ?? null,
      ...(ready.available?.version === undefined ? {} : { version: ready.available.version }),
      ...(ready.error == null ? {} : { code: ready.error.code ?? null }),
    });
    context.updateReady = ready.status === 'ready';
    if (ready.status !== 'ready') {
      updateDownloadFailed(ready.error?.code ?? 'UPDATE_DOWNLOAD_FAILED');
      return;
    }
    context.updateAvailable = false;
    context.updateVersion = ready.available?.version ?? context.updateVersion;
    updatePreference((preferences) => preferences.observeOffer(context.updateVersion));
    context.updateFeedback = null;
    context.updateShownVersion = null;
    updatePresentation();
  }

  const updateCheckIntervalMs = options.updateCheckIntervalMs === undefined
    ? DEFAULT_UPDATE_CHECK_INTERVAL_MS
    : options.updateCheckIntervalMs;

  function stopPeriodicUpdateCheck() {
    if (context.updateCheckTimer !== null) {
      clearInterval(context.updateCheckTimer);
      context.updateCheckTimer = null;
    }
  }

  /** A refresh of the login shell's answer not begun yet is dropped; one under way is ended by the entry. */
  function stopLoginEnvRefresh() {
    clearTimeout(context.envRefreshTimer);
    context.envRefreshTimer = null;
  }

  function schedulePeriodicUpdateCheck() {
    if (!context.updater || context.quitting || context.updateCheckTimer !== null) return;
    if (!Number.isFinite(updateCheckIntervalMs) || updateCheckIntervalMs <= 0) return;
    const timer = setInterval(() => {
      void runUpdateCheck({ manual: false });
    }, updateCheckIntervalMs);
    timer.unref?.();
    context.updateCheckTimer = timer;
  }

  async function handleResumeProbe({ sleepDurationMs } = {}) {
    if (
      !context.workspaceLoaded
      || context.quitting
      || context.retrying
      || context.updateOperation
      || context.firstRunInstall !== null
      || context.powerProbeInFlight
    ) {
      return;
    }
    context.powerProbeInFlight = true;
    try {
      const runtimePhase = context.runtime?.snapshot().phase ?? null;
      let alive = runtimePhase !== 'failed';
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
        || !context.workspaceLoaded
        || context.quitting
        || context.retrying
        || context.updateOperation
        || context.firstRunInstall !== null
      ) {
        return;
      }
      log.warn('power.workspace-recovering', { runtimePhase, sleepDurationMs });
      const stopped = await stopRuntimeBounded();
      if (context.quitting) return;
      if (!stopped) {
        log.warn('power.workspace-recover-skipped', { reason: 'runtime-stop-failed' });
        return;
      }
      context.runtime = null;
      context.runtimeStopAttempted = null;
      context.workspaceLoaded = false;
      await retryWorkspaceStart();
    } finally {
      context.powerProbeInFlight = false;
    }
  }

  function mountPowerMonitor() {
    if (context.powerMonitor !== null || context.quitting) return;
    context.powerMonitor = createPowerMonitor({
      powerMonitor: electron.powerMonitor,
      log,
      now: options.powerNow,
      setTimer: options.setTimer,
      clearTimer: options.clearTimer,
      probeDelayMs: options.powerProbeDelayMs,
      updateDelayMs: options.powerUpdateDelayMs,
      updateIntervalMs: updateCheckIntervalMs,
      onSuspend: () => {
        if (!context.quitting) stopPeriodicUpdateCheck();
      },
      onResume: () => {
        if (context.workspaceLoaded && !context.quitting) schedulePeriodicUpdateCheck();
      },
      onResumeProbe: (info) => {
        void handleResumeProbe(info);
      },
      onResumeUpdateCheck: () => {
        if (context.workspaceLoaded && !context.quitting) void runUpdateCheck({ manual: false });
      },
      onOsShutdown: () => {
        void quit({ reason: 'os-shutdown' });
      },
    });
  }

  async function runUpdateCheck({ manual = false } = {}) {
    if (!context.updater || !context.updaterReachable || context.quitting || context.checkingUpdate || context.retryingUpdate || context.updateOperation) {
      return null;
    }
    if (!manual && (context.updateReady || context.updateAvailable || context.updateDownloading || context.updateForce || context.updateFeedback !== null)) {
      return null;
    }
    context.checkingUpdate = true;
    if (manual) refreshTray();
    try {
      const checked = await requestUpdateCheck();
      log.info('update.check', {
        status: checked?.status ?? null,
        ...(checked?.available?.version === undefined ? {} : { version: checked.available.version }),
        ...(checked?.error == null ? {} : { code: checked.error.code ?? null }),
        ...(manual ? { trigger: 'manual' } : { trigger: 'periodic' }),
      });
      if (context.quitting) return checked;
      if (checked?.status === 'available') {
        if (checked.available.version !== context.updateVersion) context.updateExpanded = false;
        if (checked.available.force === true && !context.updateOfferRequired) context.updateShownVersion = null;
        context.updateOfferRequired = checked.available.force === true;
        context.updateVersion = checked.available.version;
        if (checked.available.force === true) {
          context.updateAvailable = false;
          await stageDownloadedUpdate();
          if (manual && context.updateReady) revealUpdateNotice();
        } else {
          context.updateAvailable = true;
          context.updateReady = false;
          context.updateFeedback = null;
          updatePresentation();
          if (manual) revealUpdateNotice();
        }
      } else if (checked?.status === 'idle') {
        context.updateAvailable = false;
        context.updateReady = false;
        context.updateFeedback = null;
        updatePresentation();
        if (manual && context.window) {
          await electron.dialog.showMessageBox(context.window, {
            type: 'info',
            title: TITLE,
            message: '当前已是最新版本',
            ...(options.appVersion ? { detail: `当前版本：v${options.appVersion}` } : {}),
          });
        }
      } else {
        const code = checked?.error?.code ?? 'UPDATE_CHECK_FAILED';
        context.updateAvailable = false;
        context.updateReady = false;
        if (manual) {
          updateDownloadFailed(code);
          revealUpdateNotice();
        } else {
          log.warn('update.check-failed', { code, trigger: 'periodic' });
        }
      }
      return checked;
    } catch (error) {
      if (!context.quitting) {
        const code = error?.code ?? 'UPDATE_CHECK_FAILED';
        context.updateReady = false;
        if (manual) {
          updateDownloadFailed(code);
          revealUpdateNotice();
        } else {
          log.warn('update.check-failed', { code, trigger: 'periodic' });
        }
      }
      return null;
    } finally {
      context.checkingUpdate = false;
      if (!context.quitting) refreshTray();
    }
  }

  function updatePreference(operation) {
    if (context.updatePreferences === null) return null;
    try {
      return operation(context.updatePreferences);
    } catch {
      record(failureRecord({ at: now(), code: 'UPDATE_NOTICE_STATE_FAILED' }));
      return null;
    }
  }

  function packageAction() {
    if (!context.updateReady) return null;
    return context.updater.getAction();
  }

  function updateModel() {
    const stored = updatePreference((preferences) => preferences.status(context.updateVersion));
    if (stored?.phase === 'updated' && context.workspaceLoaded) context.updateSuccess = stored.version;
    if (context.updateSuccess !== null) return { phase: 'updated', version: context.updateSuccess, primary: 'none' };
    const version = context.updateVersion;
    const action = packageAction();
    const [primary = 'none'] = PACKAGE_ACTIONS[action] ?? [];
    const feedback = context.updateFeedback ?? (stored?.phase === 'failed' && action !== null ? { phase: 'apply-error' } : null);
    if (feedback?.phase === 'installing') return { phase: 'installing', version, primary: 'none' };
    if (context.updateDownloading && context.updateAvailable && !context.updateReady) return { phase: 'downloading', version, primary: 'none' };
    if (stored?.phase === 'pending' && feedback?.phase !== 'download-error') {
      return { ...stored, primary: action === null ? 'none' : 'locate-package', packageVersion: action === null ? null : version };
    }
    if (feedback !== null) {
      const { phase, problem = '', needsPackage = false } = feedback;
      if (phase === 'download-error') return { phase, version, primary: 'retry-download', needsPackage, problem };
      if (phase === 'opened') return { phase, version, primary: 'exit', canReopen: action === 'open-dmg' || action === 'open-deb' };
      if (phase === 'open-error') return { phase, version, primary: 'retry-open', canLocate: action === 'open-dmg' || action === 'open-deb' };
      if (context.updateStopPending) return { phase, version, primary: 'none', problem };
      return { phase, version, primary: primary === 'install' ? 'retry-install' : primary, problem };
    }
    if (context.updateAvailable && !context.updateReady) {
      return { phase: 'available', version, primary: 'download', canSnooze: !context.updateOfferRequired };
    }
    return action === null ? null : { phase: 'ready', version, primary, canSnooze: !context.updateOfferRequired };
  }

  function canShowUpdateNotice() {
    return context.workspaceLoaded && !context.updateForce && !context.quitting && !context.updateNoticeUnavailable
      && typeof options.updatePage === 'string' && options.updatePage !== '';
  }

  function refreshUpdateNotice({ focus = false, allowAutomatic = false } = {}) {
    if (!canShowUpdateNotice() || !context.window?.isVisible() || context.window.isDestroyed()) return;
    const model = updateModel();
    if (model === null) {
      context.updateExpanded = false;
      context.updateNotice?.hide();
      return;
    }
    if (!context.window.isFocused() && context.updateNotice === null) return;
    if (allowAutomatic && !context.updateOperation && context.window.isFocused()
      && (model.phase === 'available' || model.phase === 'ready' || model.phase === 'updated')
      && context.updateShownVersion !== model.version
      && (model.phase === 'updated' || context.updateOfferRequired
        || !updatePreference((preferences) => preferences.isDeferred(model.version)))) {
      context.updateExpanded = true;
      context.updateShownVersion = model.version;
    }
    if (!context.updateExpanded) {
      context.updateNotice?.hide();
      return;
    }
    context.updateNotice ??= createUpdateNoticeView({
      electron,
      window: context.window,
      workspace: context.content.webContents,
      path: options.updatePage,
      topClearance: context.chrome.frameless ? OVERLAY_HEIGHT : context.chrome.barHeight,
      onAction: (action, expectedPrimary) => handleUpdateAction(action, { fromNotice: true, expectedPrimary }),
      onError: () => {
        context.updateNoticeUnavailable = true;
        record(failureRecord({ at: now(), code: 'UPDATE_NOTICE_LOAD_FAILED' }));
        log.error('update.notice-load-failed');
        refreshTray();
      },
    });
    const expanded = context.updateExpanded;
    void context.updateNotice.show({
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
      if (shown && expanded && model.phase === 'updated' && context.window?.isFocused()) {
        updatePreference((preferences) => preferences.acknowledgeUpdated(model.version));
      }
    });
  }

  function showRequiredUpdate() {
    const model = updateModel();
    if (model === null) return;
    context.updateRequiredPhase = model.phase;
    context.updateRequiredPrimary = model.primary;
    showStatus({
      state: 'failed',
      code: 'UPDATE_REQUIRED',
      action: model.phase === 'download-error' ? 'retry-update' : 'apply-update',
      reason: `当前版本需要更新至 ${context.updateVersion ?? ''} 后才能进入工作台。`.trim(),
      updateRevision: String(++context.updateRequiredRevision),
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
    if (context.updateForce) showRequiredUpdate();
    else refreshUpdateNotice({ focus, allowAutomatic });
    refreshTray();
  }

  function updateDownloadFailed(code) {
    context.updateFeedback = {
      phase: 'download-error',
      needsPackage: code === 'UPDATE_PACKAGE_CHANGED',
      problem: code === 'UPDATE_DISK_SPACE_LOW' ? 'disk' : '',
    };
    record(failureRecord({ at: now(), code }));
    log.warn('update.download-failed', { code });
    updatePresentation({ allowAutomatic: false });
  }

  function canRetryUpdate() {
    return context.updateFeedback?.phase === 'download-error' && !context.updateReady && !context.retryingUpdate
      && !context.updateOperation && !context.quitting;
  }

  async function retryUpdateCheckAndDownload() {
    if (!canRetryUpdate()) return;
    context.retryingUpdate = true;
    const required = context.updateForce;
    if (required) showStatus({ state: 'failed', code: 'UPDATE_REQUIRED', reason: '正在检查强制更新。' });
    refreshTray();
    try {
      const checked = required ? await checkBeforeWorkspace() : await requestUpdateCheck();
      if (context.quitting) return;
      if (!required) {
        if (checked?.status === 'available') {
          if (checked.available.version !== context.updateVersion) context.updateExpanded = false;
          if (checked.available.force === true && !context.updateOfferRequired) context.updateShownVersion = null;
          context.updateOfferRequired = checked.available.force === true;
          context.updateVersion = checked.available.version;
          context.updateAvailable = checked.available.force !== true;
          context.updateFeedback = null;
          await stageDownloadedUpdate();
        } else if (checked?.status === 'idle') {
          context.updateAvailable = false;
          context.updateFeedback = null;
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
      context.updateForce = false;
      context.updateFeedback = null;
      refreshTray();
      if (context.runtime === null) {
        showStatus({ state: 'starting' });
        await startWorkspace({ checkedUpdate: checked });
      }
    } catch (error) {
      if (!context.quitting) updateDownloadFailed(error?.code ?? 'UPDATE_CHECK_FAILED');
    } finally {
      context.retryingUpdate = false;
      if (!context.quitting) refreshTray();
    }
  }

  async function handleUpdateAction(action, { fromNotice = false, expectedPrimary } = {}) {
    if (context.quitting || context.updateOperation || (fromNotice && !context.workspaceLoaded)) return;
    const model = updateModel();
    if (model === null) return;
    if (expectedPrimary !== undefined && expectedPrimary !== model.primary) {
      updatePresentation();
      return;
    }
    if (action === 'toggle') {
      if (model.phase === 'updated' && context.updateExpanded) {
        context.updateSuccess = null;
        context.content.webContents.focus();
      }
      context.updateExpanded = !context.updateExpanded;
      updatePresentation({ focus: true, allowAutomatic: false });
      return;
    }
    if (action === 'snooze' && model.canSnooze) {
      const saved = updatePreference((preferences) => { preferences.defer(model.version); return true; });
      context.updateExpanded = false;
      context.updateShownVersion = saved ? null : model.version;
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
      context.updateDownloading = true;
      context.updateFeedback = null;
      updatePresentation({ focus: fromNotice, allowAutomatic: false });
      await stageDownloadedUpdate();
      refreshTray();
      return;
    }
    if (primary === 'retry-download') {
      await retryUpdateCheckAndDownload();
      return;
    }
    context.updateOperation = true;
    try {
      if (primary === 'install' || primary === 'retry-install') await applyPendingUpdate(model.version);
      else if (primary === 'exit') await quit({ fromUpdate: true });
      else {
        const result = await context.updater.openUpdatePackage({
          openPath: (target) => electron.shell.openPath(target),
          showInFolder: options.showInFolder ?? ((target) => electron.shell.showItemInFolder(target)),
          reveal: primary === 'locate-package',
        });
        if (result.action === 'open-dmg' || result.action === 'open-deb') {
          context.updateFeedback = { phase: 'opened' };
        }
        updatePresentation({ focus: fromNotice, allowAutomatic: false });
      }
    } catch (error) {
      if (error?.code === 'UPDATE_PACKAGE_CHANGED') {
        context.updateReady = false;
        updateDownloadFailed(error.code);
      } else if (primary !== 'exit') {
        context.updateFeedback = { phase: 'open-error' };
        updatePresentation({ focus: fromNotice, allowAutomatic: false });
      }
    } finally {
      context.updateOperation = false;
    }
  }

  async function restartWorkspaceAfterUpdate(runtime) {
    if (runtime === null || context.runtime !== runtime || context.updateForce || context.quitting) return;
    context.runtime = null;
    showStatus({ state: 'starting' });
    await startWorkspace({ checkedUpdate: { status: 'idle' } });
  }

  async function applyPendingUpdate(version) {
    const runtime = context.runtime;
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
      const { response } = await electron.dialog.showMessageBox(context.window, {
        type: 'question',
        title: TITLE,
        message: `安装 ${version?.startsWith('v') ? version : `v${version}`} 需要退出小原 Work。进行中的任务可能中断。`,
        buttons: ['退出并安装', '继续工作'],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0 || context.quitting) return;
      confirmed = true;
      log.info('update.apply', { version });
      context.updateFeedback = { phase: 'installing' };
      updatePresentation({ allowAutomatic: false });
      const result = await context.updater.applyUpdate({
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
      });
      if (result.processId !== undefined) updatePreference((preferences) => preferences.setInstallerPid(result.processId));
      context.quitting = true;
      stopPeriodicUpdateCheck();
      log.info('app.quit', { reason: 'update', version });
      app.quit();
    } catch (error) {
      if (!confirmed || context.quitting) return;
      log.warn('update.apply-failed', { code: error?.code ?? 'UPDATE_APPLY_FAILED' });
      if (began) updatePreference((preferences) => preferences.failInstall());
      context.updateStopPending = lateStop !== null;
      if (error?.code === 'UPDATE_PACKAGE_CHANGED') {
        context.updateReady = false;
        updateDownloadFailed(error.code);
      } else if (error?.code === 'UPDATE_INSTALL_SCOPE_CHANGED' || error?.code === 'UPDATE_MANUAL_INSTALL_REQUIRED') {
        context.updateFeedback = null;
        updatePresentation({ focus: true, allowAutomatic: false });
      } else {
        const problem = new Map([
          ['UPDATE_STOP_FAILED', 'stop'], ['UPDATE_NOTICE_STATE_FAILED', 'record'],
          ['UPDATE_ROLLBACK_PREPARE_FAILED', 'rollback'], ['EACCES', 'permission'],
        ]).get(error?.code) ?? 'start';
        context.updateFeedback = { phase: 'apply-error', problem };
        record(failureRecord({ at: now(), code: error?.code ?? 'UPDATE_APPLY_FAILED' }));
        updatePresentation({ focus: true, allowAutomatic: false });
      }
      if (stopped) await restartWorkspaceAfterUpdate(runtime);
      if (lateStop !== null) {
        void lateStop.then(async (exited) => {
          context.updateStopPending = false;
          if (context.quitting) return;
          if (exited) {
            context.updateFeedback = null;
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
    if (context.resetRetryCount >= 2) return 'retry-setup';
    return inspectFoundationLock(resolvedProfileDir()).recoverable ? 'reset-setup' : 'retry-setup';
  }

  /** Tray-driven reset when the local profile has plugins incompatible with the embedded dsh runtime. */
  async function resetAndRetryProfile() {
    if (!context.pendingProfileReset || context.retrying || context.quitting || context.runtime !== null) return;
    context.pendingProfileReset = false;
    context.resetRetryCount += 1;
    try {
      // Verify rebuild assets are intact before moving the existing profile or marker.
      const assets = locateEnterpriseAssets({ candidates: assetsCandidates, platform });
      const env = await ensureEnv();
      if (options.preflightDesktopDelivery !== undefined) {
        const installer = await loadInstaller(assets.installerPath);
        if (context.quitting) return;
        options.preflightDesktopDelivery(installer, assets.pluginDirectory);
      }
      await archiveProfileForRebuild({
        assets, env, profileDir: resolvedProfileDir(), markerPath, clearRecoveryLock: true, now, canArchive: () => !context.quitting,
      });
      if (context.quitting) return;
    } catch (error) {
      context.pendingProfileReset = true;
      refreshTray();
      showFailure(error);
      return;
    }
    await retryFirstRun();
  }

  /** Tray or in-page retry: the same idempotent first run, then the normal start. */
  async function retryFirstRun() {
    if (context.retrying || context.runtime !== null || context.quitting) return;
    context.retrying = true;
    context.pendingRetry = false;
    context.pendingProfileReset = false;
    refreshTray();
    showStatus({ state: 'initializing', step: '1' });
    try {
      await ensureEnv();
      if (context.quitting) return;
      const ready = await performFirstRun();
      if (!ready || context.quitting) return;
      // A launcher left for later is registered while the workspace starts, as after a first run at boot.
      const repair = reconcileDeferredCli();
      await startWorkspace({ advanceStep: true });
      if (repair !== null) await repair;
    } catch (error) {
      if (context.quitting) return;
      if (context.runtime !== null) {
        await report(error);
        return;
      }
      const action = firstRunFailureAction(error);
      context.pendingProfileReset = action === 'reset-setup';
      context.pendingRetry = action !== 'reset-setup';
      refreshTray();
      showFailure(error, action);
    } finally {
      context.retrying = false;
    }
  }

  /** Tray or in-page retry for recoverable non-first-run workspace startup failures. */
  async function retryWorkspaceStart() {
    if (context.retrying || context.runtime !== null || context.quitting) return;
    context.retrying = true;
    context.pendingWorkspaceRetry = false;
    refreshTray();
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
    context.bootAt = performance.now();
    // First, so that a boot that stops anywhere below is placed after a start that was reached.
    log.info('app.start', {
      version: options.appVersion ?? null,
      platform,
      chrome: context.chrome.frameless ? context.chrome.controls : 'system',
      ...(typeof options.dshVersion === 'string' ? { dsh: options.dshVersion } : {}),
    });
    // What the app needs in order to exist at all, before anything is touched.
    options.preflight?.();
    assertBindHost(bindHost);
    let needed = requiresFirstRun();
    // The interface exists from the first moment; a bare default profile must
    // not (the official sign-in bypasses stay open until the patch is in).
    openWindow();
    mountPowerMonitor();
    refreshTray();
    showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
    // The update check needs nothing but the package, so it is under way while the
    // environment, a first run and the profile check proceed. Its answer is kept
    // for the workspace start, which consults it before any workspace appears; no
    // update is offered until then.
    void prepareUpdater().then((updater) => {
      if (updater !== null && !context.quitting) {
        context.updatePrefetch = { at: performance.now(), promise: requestUpdateCheck() };
        void context.updatePrefetch.promise.catch(() => {});
      }
    }, () => {});
    try {
      const envStart = performance.now();
      await ensureEnv();
      context.timings.envMs = elapsedMs(envStart);
      if (context.quitting) return { started: false, code: 'STOPPED' };
      const resolvedNeeded = requiresFirstRun();
      if (resolvedNeeded !== needed) {
        needed = resolvedNeeded;
        showStatus(needed ? { state: 'initializing', step: '1' } : { state: 'starting' });
      }
      let cliRepairPromise = null;
      if (needed) {
        const firstRunStart = performance.now();
        const ready = await performFirstRun();
        context.timings.firstRunMs = elapsedMs(firstRunStart);
        if (!ready && !context.quitting) return { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true };
        // A launcher the first run left for later is registered while the workspace starts.
        cliRepairPromise = reconcileDeferredCli();
      } else {
        // Reconcile the CLI launcher in parallel with workspace startup so daily launches do not stall on it.
        cliRepairPromise = repairCli();
      }
      if (context.quitting) return { started: false, code: 'STOPPED' };
      const launch = await startWorkspace({ advanceStep: needed });
      if (cliRepairPromise !== null) await cliRepairPromise;
      if (launch === null) return { started: false, code: 'UPDATE_REQUIRED' };
      if (launch.started === false) return launch;
      return { started: true, origin: launch.origin };
    } catch (error) {
      if (context.quitting) return { started: false, code: 'STOPPED' };
      if (!needed || context.runtime !== null) throw error;
      // The enterprise setup is incomplete, not broken: the window stays on the
      // status page and the tray offers an idempotent retry.
      const action = firstRunFailureAction(error);
      context.pendingProfileReset = action === 'reset-setup';
      context.pendingRetry = action !== 'reset-setup';
      refreshTray();
      const code = showFailure(error, action);
      return { started: false, code, retryable: true };
    }
  }

  async function report(error) {
    const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
    // With the service's record when there is one: how it ended and what it printed.
    record(failureRecord({ at: now(), code, message: error?.message, service: context.runtime?.snapshot() }));
    log.error('app.fatal', { code, ...(error?.message === undefined ? {} : { message: error.message }) });
    context.quitting = true;
    // No workspace will start from here: a check under way is ended, unless the
    // first run is still waiting for it, and the boot's stages are told.
    if (context.firstRunInstall === null) dropWorkspaceVerification();
    tellTimings(code);
    stopPeriodicUpdateCheck();
    context.powerMonitor?.dispose();
    context.powerMonitor = null;
    stopLoginEnvRefresh();
    await cancelIamLogin();
    // The service was asked to leave already, or it has left. The user is not
    // kept waiting on it: after `failureStopWaitMs` the failure is shown anyway.
    if (context.runtime !== null && context.runtimeStopAttempted !== context.runtime) {
      await stopRuntimeBounded();
    }
    try {
      const { response } = await electron.dialog.showMessageBox({
        type: 'error',
        title: TITLE,
        message: '小原 Work 没能打开',
        detail: guidanceFor(code) ?? guidanceFor('UNKNOWN'),
        buttons: hasLogDirectory() ? ['关闭', '打开日志文件夹'] : ['关闭'],
        cancelId: 0,
      });
      if (response === 1 && hasLogDirectory()) await openLogDirectory();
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
    context.updateNotice?.resize();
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
    context.windowPresented = false;
    // Everything the user works in — the status page, the workspace — is this
    // view. It gets nothing from the shell: no Node, no preload, an isolated context.
    const content = new electron.WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
    content.setBackgroundColor?.(chrome.window.backgroundColor);
    context.content = content;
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
      if (!isMainFrame || !context.onStatusPage || context.quitting) return;
      const parsed = parseShellPageUrl(url, options.statusPage);
      if (parsed === null) return;
      const currentUpdatePage = parsed.searchParams.get('updateRevision') === String(context.updateRequiredRevision);
      if (parsed.hash === '#heluo-retry') {
        if (parsed.searchParams.has('updateRevision')) {
          if (context.statusAction === 'retry-update' && currentUpdatePage && canRetryUpdate()) {
            void retryUpdateCheckAndDownload();
          }
        } else if (context.statusAction === 'retry-setup' && context.pendingRetry) {
          void retryFirstRun();
        } else if (context.statusAction === 'retry-workspace' && context.pendingWorkspaceRetry) {
          void retryWorkspaceStart();
        }
      } else if (parsed.hash === '#heluo-reset-retry' && context.statusAction === 'reset-setup' && context.pendingProfileReset) {
        void resetAndRetryProfile();
      } else if (parsed.hash === '#heluo-apply-update' && context.statusAction === 'apply-update' && currentUpdatePage
        && context.updateRequiredPhase !== 'opened') {
        void handleUpdateAction('primary', { expectedPrimary: context.updateRequiredPrimary });
      } else if (parsed.hash === '#heluo-exit-update' && context.statusAction === 'apply-update' && currentUpdatePage
        && context.updateRequiredPhase === 'opened') {
        void handleUpdateAction('primary', { expectedPrimary: 'exit' });
      } else if (parsed.hash === '#heluo-locate-update' && context.statusAction === 'apply-update' && currentUpdatePage) {
        void handleUpdateAction('locate');
      } else if (parsed.hash === '#heluo-reopen-update' && context.statusAction === 'apply-update' && currentUpdatePage) {
        void handleUpdateAction('reopen');
      } else if (parsed.hash === '#heluo-diagnose') {
        if (context.diagnosisTarget !== null) {
          void runDiagnosis(context.diagnosisTarget);
        }
      }
    });
    const stay = (event) => event.preventDefault();
    window.webContents.on('will-navigate', stay);
    window.webContents.on('will-redirect', stay);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const workspace = content.webContents;
    // What a page reports wrong is the log's, from warning up; its ordinary output is not.
    const page = () => (context.onStatusPage ? 'status' : 'workspace');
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
      if (!context.workspaceLoaded || context.updateForce || context.updateNoticeUnavailable || !options.updatePage) return;
      if (input.type !== 'keyDown' || input.isAutoRepeat || !input.alt || !(platform === 'darwin' ? input.meta : input.control)
        || (input.code !== 'KeyU' && input.key?.toLowerCase() !== 'u') || updateModel() === null) return;
      event.preventDefault();
      revealUpdateNotice();
    });
    workspace.on('will-frame-navigate', (event) => {
      if (!isDesktopIamTarget(event.url)) return;
      event.preventDefault();
      const origin = context.trustedOrigin;
      if (context.quitting || context.updateFeedback?.phase === 'installing' || context.updateStopPending
          || context.onStatusPage || origin === null
          || event.url !== `${origin}${DESKTOP_IAM_SIGN_IN_PATH}` || event.isMainFrame !== true
          || !event.frame || event.frame !== workspace.mainFrame || event.initiator !== event.frame
          || classifyTarget(event.initiator.url, { origin }) !== 'load') return;
      openIamLogin({ owner: window, workspace, origin, displayName: context.iamDisplayName ?? undefined });
    });
    workspace.on('destroyed', () => void cancelIamLogin());
    // The local web profile loads in this view. Ordinary external web links
    // go to the system browser and legacy IAM authorization links are blocked.
    const guard = (target) => {
      const action = classifyTarget(target, { origin: context.trustedOrigin ?? undefined });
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
      if (classifyTarget(url, { origin: context.trustedOrigin ?? undefined }) !== 'load') event.preventDefault();
    });
    workspace.setWindowOpenHandler(({ url, postBody }) => {
      const action = guard(url);
      if (action === 'load' && postBody == null && context.workspaceLoaded && !context.onStatusPage
          && !context.quitting && context.updateFeedback?.phase !== 'installing' && !context.updateStopPending) {
        // Reuse the workbench view and its session for same-origin links.
        void workspace.loadURL(url).catch((error) => {
          if (error?.code !== 'ERR_ABORTED') {
            log.warn('workspace.link-open-failed', { ...(typeof error?.code === 'string' ? { code: error.code } : {}) });
          }
        });
      }
      return { action: 'deny' };
    });
    const isTrustedClipboardPage = (url) => context.onStatusPage
      ? parseShellPageUrl(url, options.statusPage) !== null
      : context.workspaceLoaded && classifyTarget(url, { origin: context.trustedOrigin }) === 'load';
    const allowsPermission = (contents, permission, details) => contents === workspace
      && !context.quitting && permissionAllowed(permission, details, isTrustedClipboardPage);
    electron.session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(allowsPermission(contents, permission, details));
    });
    electron.session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => {
      return allowsPermission(contents, permission, details);
    });
    window.on('close', (event) => {
      void cancelIamLogin();
      const action = closeAction({ platform, trayAttached: context.tray !== null });
      if (context.firstRunInstall === null && context.quitting) return;
      event.preventDefault();
      log.info('window.close', { action });
      // With no tray, the first close requests quit without destroying the finishing window.
      if (action === 'quit' && !context.quitting) void quit({ reason: 'close' });
      else window.hide();
    });
    window.on('resize', layoutContent);
    window.on('focus', () => {
      syncWindowsChromeState({ focused: true });
      content.webContents.focus();
      if (context.updateForce && context.updateRequiredPhase === 'pending' && updateModel()?.phase !== 'pending') {
        updatePresentation();
        return;
      }
      refreshUpdateNotice({ allowAutomatic: true });
    });
    window.on('blur', () => syncWindowsChromeState({ focused: false }));
    window.on('hide', () => context.updateNotice?.hide());
    window.on('closed', () => context.updateNotice?.close());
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

  function cliRepairLabel() {
    if (context.cliOutcome?.status === 'unavailable') return '修复命令行工具（暂不可用）';
    if (context.cliOutcome?.status === 'path-manual') return '修复命令行工具（需用完整命令）';
    return '修复命令行工具';
  }

  /** Keep recovery reachable on desktops that cannot create a tray icon. */
  function syncFallbackMenu(actions) {
    const previous = context.fallbackMenu;
    const key = JSON.stringify(actions.map(({ label, enabled }) => [label, enabled]));
    if (previous?.key === key || (previous === null && actions.length === 0)) return;
    const original = previous === null ? electron.Menu.getApplicationMenu?.() ?? null : previous.original;
    const help = { label: '帮助', submenu: actions };
    const menu = actions.length === 0 ? original : electron.Menu.buildFromTemplate(platform === 'darwin'
      ? [{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }, help]
      : [help]);
    if (platform === 'darwin') electron.Menu.setApplicationMenu(menu);
    else context.window?.setMenu(menu);
    context.fallbackMenu = actions.length === 0 ? null : { key, original };
  }

  function trayNoticeLabel(model) {
    const version = model.version ? ` v${String(model.version).replace(/^v/u, '')}` : '';
    switch (model.phase) {
      case 'available': return `发现新版本${version}`;
      case 'downloading': return `正在下载更新${version}…`;
      case 'ready':
      case 'opened': return `更新待安装${version}`;
      case 'installing':
      case 'pending': return `等待安装${version} 完成`;
      case 'download-error':
      case 'apply-error':
      case 'open-error': return '更新未完成，点击处理';
      default: return '检查更新';
    }
  }

  /** Keep the tray in sync with update and recovery availability. */
  function refreshTray() {
    const model = updateModel();
    const hasActiveUpdate = model !== null && model.phase !== 'updated';
    const hasNotice = canShowUpdateNotice() && hasActiveUpdate;

    const action = model?.primary;
    const label = {
      download: '下载更新', 'retry-install': '重试安装', 'retry-open': '重试打开', exit: '退出小原 Work',
      'retry-download': '重试下载更新', 'locate-package': '查看安装包',
    }[action] ?? PACKAGE_ACTIONS[packageAction()]?.[1];
    const trayUpdate = hasNotice
      ? { label: trayNoticeLabel(model), accelerator: 'CommandOrControl+Alt+U', click: revealUpdateNotice }
      : (hasActiveUpdate && action && action !== 'none' && label && (action !== 'retry-download' || canRetryUpdate()) ? {
        label: action === 'install' ? `${label} ${model.version}`.trim() : label,
        click: () => {
          const current = updateModel();
          if (current?.version === model.version && current?.primary === action) void handleUpdateAction('primary');
        },
      } : null);
    const profileReset = context.pendingProfileReset
      ? [{ label: '重置桌面配置并重试', click: () => void resetAndRetryProfile() }] : [];
    const cliRepair = context.cliOutcome === null ? [] : [{
      label: cliRepairLabel(),
      enabled: context.cliRepair === null && context.firstRunInstall === null && !context.quitting,
      click: () => void repairCli({ notify: true, freshEnv: true }),
    }];
    // Update actions are offered once a workspace start has consulted the updater, not while a first run is still ahead.
    const checkUpdate = context.updaterReachable && context.updater && !context.updateForce && trayUpdate === null ? [{
      label: context.checkingUpdate ? '正在检查更新…' : '检查更新',
      enabled: !context.checkingUpdate && !context.updateDownloading && !context.updateOperation && !context.retryingUpdate && !context.quitting,
      click: () => void runUpdateCheck({ manual: true }),
    }] : [];
    const actions = [
      ...profileReset,
      ...(context.pendingRetry ? [{ label: '重试企业配置', click: () => void retryFirstRun() }] : []),
      ...(context.pendingWorkspaceRetry ? [{ label: '重新启动工作台', click: () => void retryWorkspaceStart() }] : []),
      ...cliRepair,
      ...checkUpdate,
      ...(trayUpdate === null ? [] : [trayUpdate]),
    ];
    const divider = { type: 'separator' };
    // Where the logs are, when there are any: whoever is asked for them can be told "the tray".
    const logs = hasLogDirectory() ? [{ label: '打开日志文件夹', click: openLogDirectory }] : [];
    const template = [
      { label: '显示窗口', click: reveal },
      ...(actions.length > 0 ? [divider] : []),
      ...actions,
      divider,
      ...logs,
      ...(logs.length > 0 ? [divider] : []),
      { label: '退出', click: () => void quit({ reason: 'tray' }) },
    ];
    const menu = electron.Menu.buildFromTemplate(template);
    if (context.tray !== null) {
      context.tray.setContextMenu(menu);
      return;
    }
    if (typeof electron.Tray === 'function' && options.trayIcon !== undefined) {
      try {
        const tray = new electron.Tray(electron.nativeImage.createFromPath(options.trayIcon));
        tray.setToolTip(TITLE);
        tray.setContextMenu(menu);
        tray.on('click', reveal);
        context.tray = tray;
      } catch {
        // The window's Help menu remains available when a desktop has no tray.
      }
    }
    syncFallbackMenu(context.tray === null ? [...profileReset, ...cliRepair] : []);
  }

  function hasLogDirectory() {
    return typeof log.directory === 'string' && log.directory !== '';
  }

  async function openLogDirectory() {
    if (!hasLogDirectory()) return;
    try {
      const message = await electron.shell.openPath(log.directory);
      if (message) log.warn('log.open-failed', { message });
    } catch (error) {
      log.warn('log.open-failed', { message: error?.message ?? String(error) });
    }
  }

  function reveal() {
    if ((context.quitting && context.firstRunInstall === null) || context.window === null || context.window.isDestroyed()) return;
    const minimized = context.window.isMinimized();
    if (minimized) context.window.restore();
    log.debug('window.reveal', { minimized });
    present({ requested: true });
    context.window.focus();
  }

  function revealUpdateNotice() {
    if (!canShowUpdateNotice() || updateModel() === null) return;
    reveal();
    context.updateExpanded = true;
    refreshUpdateNotice({ focus: true });
  }

  /**
   * Leave: the installer, if one is running, is waited for; then the web
   * profile is stopped, and the app leaves only once it has. Nothing is asked
   * on the way — `reason` says who asked.
   */
  async function quit({ fromUpdate = false, reason = 'system' } = {}) {
    if (context.quitting || (context.updateOperation && !fromUpdate)) return;
    const finishing = context.firstRunInstall;
    const cliRepairing = context.cliRepair;
    log.info('app.quit', { reason, firstRun: finishing !== null, runtime: context.runtime !== null });
    if (finishing !== null) showStatus({ state: 'finishing-setup' });
    context.quitting = true;
    // A profile check that no workspace start will read is ended now. The one a
    // first run is still waiting for is not: that run finishes with its answer.
    const droppedVerification = finishing === null ? dropWorkspaceVerification() : null;
    stopPeriodicUpdateCheck();
    context.powerMonitor?.dispose();
    context.powerMonitor = null;
    stopLoginEnvRefresh();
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
    if (context.runtime !== null) await context.runtime.stop();
    app.quit();
  }

  return { outcome: Promise.resolve().then(() => app.whenReady()).then(boot).catch(report) };
}
