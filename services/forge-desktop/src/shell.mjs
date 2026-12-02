import { appendDiagnostic, externalOpenFailed, failureRecord, firstRunDone, firstRunStopped, installerVerdict, statusQuery } from './diagnostic.mjs';
import { fail } from './errors.mjs';
import {
  archiveIncompatibleProfile,
  firstRunNeeded,
  identifyEmployeePackage,
  initializeProfile,
  locateEnterpriseAssets,
  pruneManagedBackups,
  readFirstRunMarker,
  writeFirstRunMarker,
} from './first-run.mjs';
import { closeAction, quitConfirmation } from './lifecycle.mjs';
import { assertBindHost } from './loopback.mjs';
import { classifyTarget, permissionAllowed } from './navigation.mjs';
import {
  chromeInjectionCss,
  contentBounds,
  titleBarOverlayOptions,
  windowChrome,
} from './window-chrome.mjs';

const TITLE = '河洛';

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
 *   Menu: object, nativeImage: object, session: object, shell: object, dialog: object}} electron
 * @param {{platform: string, assetsCandidates: string[], markerPath: string, profile: string, bindHost: string,
 *   embeddedCommand: string, env: object, exec: Function, loadInstaller: Function,
 *   createRuntime: Function, spawnProfile: Function, runtimeOptions?: object, trayIcon?: string,
 *   statusPage?: string, titleBarPage?: string, titleBarPreload?: string, preflight?: Function,
 *   failureStopWaitMs?: number, diagnosticLog?: string, now?: Function, scriptExec?: Function,
 *   pnpmStore?: Function}} options
 *   `loadInstaller` returns the installer module of the employee package (its
 *   `runInit` is the entry, its exports the capability list); `pnpmStore` is
 *   asked for the store the bundled pnpm resolves whenever a first run is due.
 *   `statusPage` is the shell's own local setup page: loaded while the first
 *   run is pending or has failed, replaced by the workspace when it succeeds.
 *   `titleBarPage` is the shell's own title bar, loaded into the window itself
 *   on a platform without a system title bar; `titleBarPreload` is the bridge
 *   that page is given, and no other page is.
 *   `preflight` runs before anything else and fails the start by throwing; `failureStopWaitMs`
 *   bounds how long a failure report waits for the service to stop.
 *   `diagnosticLog` is the file the first run and every reported failure are
 *   written to, and whose path the status page shows; `now` supplies the time of an entry.
 *   `scriptExec` is the executor the installer runs the plugin's own CLI with
 *   (the secret provisioning commands); without it the installer uses its terminal form.
 * @returns {{outcome: Promise<{started: boolean, origin?: string, code?: string}>}}
 */
export function startShell(electron, options) {
  const { app } = electron;
  const { platform, assetsCandidates, markerPath, profile, bindHost, embeddedCommand, env, exec, loadInstaller, createRuntime, spawnProfile } = options;
  const context = {
    window: null,
    content: null,
    tray: null,
    runtime: null,
    quitting: false,
    retrying: false,
    pendingRetry: false,
    pendingProfileReset: false,
    lastArchivedProfile: null,
    updater: options.updater ?? null,
    updateReady: false,
    updateVersion: null,
    updateForce: false,
    trustedOrigin: null,
    onStatusPage: false,
    chrome: windowChrome({ platform, dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }),
  };
  const now = options.now ?? (() => new Date());

  /** One entry in the log, when there is one; an entry that cannot be written is not a failure of the application. */
  function record(text) {
    return typeof options.diagnosticLog === 'string' && options.diagnosticLog !== '' ? appendDiagnostic(options.diagnosticLog, text) : false;
  }

  if (app.requestSingleInstanceLock() === false) {
    // Another copy owns the profile; starting a second web profile would collide with it.
    app.quit();
    return { outcome: Promise.resolve({ started: false, code: 'ANOTHER_INSTANCE' }) };
  }
  app.on('second-instance', () => reveal());
  app.on('window-all-closed', () => {
    if (closeAction({ platform, trayAttached: context.tray !== null }) === 'quit') void quit();
  });
  app.on('before-quit', (event) => {
    // A quit the shell started itself is let through; any other is confirmed and preceded by a stop.
    if (context.quitting) return;
    event.preventDefault();
    void quit();
  });

  /** The installer-driven part: verify the package, install, record the run. */
  async function performFirstRun() {
    // One package, one identity: the first candidate that carries a manifest.
    // Its digest decides whether the first run is done and is what the record
    // of the first run carries, so the two can never disagree.
    const current = identifyEmployeePackage({ candidates: assetsCandidates });
    // A package whose first run is done is not inspected again: the installer
    // consumed part of it. Any other package is verified whole, then installed.
    if (!firstRunNeeded({ markerPath, manifestDigest: current?.manifestDigest ?? null, profile, dshVersion: options.dshVersion, profileDir: options.profileDir })) return;
    const assets = locateEnterpriseAssets({ candidates: assetsCandidates });
    // main.mjs resolves the installer module through a dynamic import: await
    // it, or the profile initializer receives a Promise instead of a module.
    const installer = await loadInstaller(assets.installerPath);
    if (typeof options.profileDir === 'string' && options.profileDir !== '' && typeof options.dshVersion === 'string' && options.dshVersion !== '') {
      const existingMarker = readFirstRunMarker(markerPath);
      if (
        existingMarker !== null
        && typeof existingMarker.dshVersion === 'string'
        && existingMarker.dshVersion !== ''
        && existingMarker.dshVersion !== options.dshVersion
      ) {
        const archived = archiveIncompatibleProfile({ profileDir: options.profileDir, markerPath, now });
        if (archived.archivedTo !== null && context.lastArchivedProfile === null) context.lastArchivedProfile = archived.archivedTo;
      }
    }
    // The store the bundled pnpm resolves for the profile, asked of it only
    // when a first run is actually due. A probe that cannot name one hands
    // nothing over; the installer then meets a mismatching store reactively.
    const pnpmStore = typeof options.pnpmStore === 'function' ? await options.pnpmStore() : undefined;
    const outcome = await initializeProfile({ assets, installer, env, exec, scriptExec: options.scriptExec, profile, dsh: embeddedCommand, pnpmStore });
    if (writeFirstRunMarker(markerPath, { manifestDigest: assets.manifestDigest, profile, dshVersion: options.dshVersion }) === null) {
      fail('FIRST_RUN_MARKER', 'the first-run record could not be written');
    }
    record(firstRunDone({ at: now(), outcome }));
  }

  /** The window in front, with the keyboard in the content where the work is, not in the title bar. */
  function present() {
    context.window.show();
    context.content?.webContents.focus();
  }

  /** The status page with what is known about the current state; nothing else is loaded before the workspace. */
  function showStatus(query) {
    if (typeof options.statusPage !== 'string' || context.window === null) return;
    context.onStatusPage = true;
    if (platform === 'win32') {
      context.window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }));
    }
    context.content.webContents.loadFile(options.statusPage, { query }).then(
      () => present(),
      () => present(),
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
  function showFailure(error) {
    const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
    const verdict = code === 'FIRST_RUN_FAILED' ? installerVerdict(error?.details) : null;
    record(context.runtime === null
      ? firstRunStopped({ at: now(), code, verdict, error })
      : failureRecord({ at: now(), code, message: error?.message, service: context.runtime.snapshot() }));
    showStatus(statusQuery({ state: 'failed', code, verdict, fallback: guidanceFor(code), log: options.diagnosticLog }));
    return code;
  }

  /** Start the web profile and move the window onto it, unless a forced update blocks entry. */
  async function startWorkspace() {
    if (context.updater === null && typeof options.resolveUpdater === 'function') {
      // Optional update discovery must never block an already-initialized workspace if assets are absent or invalid.
      try {
        const verifiedAssets = locateEnterpriseAssets({ candidates: assetsCandidates });
        context.updater = await options.resolveUpdater(verifiedAssets.directory);
      } catch {
        context.updater = null;
      }
    }
    const checked = await checkBeforeWorkspace();
    if (checked?.status === 'available' && checked.available?.force === true) {
      void stageDownloadedUpdate();
      return null;
    }

    context.runtime = createRuntime({ ...options.runtimeOptions, spawn: spawnProfile });
    const launch = await context.runtime.start();
    pruneManagedBackups({ profileDir: options.profileDir, keepPath: context.lastArchivedProfile });
    context.lastArchivedProfile = null;
    if (typeof options.dshVersion === 'string' && options.dshVersion !== '') {
      const marker = readFirstRunMarker(markerPath);
      if (marker !== null && (typeof marker.dshVersion !== 'string' || marker.dshVersion === '')) {
        try {
          writeFirstRunMarker(markerPath, { manifestDigest: marker.manifestDigest, profile: marker.profile, dshVersion: options.dshVersion });
        } catch {
          // Best-effort backfill of dshVersion on a legacy compatible marker.
        }
      }
    }
    context.trustedOrigin = launch.origin;
    context.onStatusPage = false;
    if (platform === 'win32' && context.window !== null) {
      context.window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark: Boolean(electron.nativeTheme?.shouldUseDarkColors) }));
    }
    createTray();
    context.content.webContents.loadURL(launch.href).then(
      () => {
        present();
        if (checked?.status === 'available') void stageDownloadedUpdate();
      },
      // A page that cannot be loaded means the service is gone: that is a startup failure, not a quit.
      () => void report({ code: context.runtime.snapshot().failure?.code ?? 'EXITED' }),
    );
    return launch;
  }

  async function checkBeforeWorkspace() {
    const updater = context.updater;
    if (!updater || context.quitting) return null;
    const checked = await updater.checkForUpdates();
    if (checked.status !== 'available' || context.quitting) return checked;
    context.updateVersion = checked.available?.version ?? null;
    context.updateForce = checked.available?.force === true;
    if (context.updateForce) {
      context.updateReady = false;
      createTray();
      showStatus({
        state: 'failed',
        code: 'UPDATE_REQUIRED',
        reason: `当前版本过低，正在下载强制更新 ${context.updateVersion ?? ''}`.trim(),
        remedy: '下载完成后请点击托盘菜单「安装更新」继续使用',
      });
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
        createTray();
        showStatus({
          state: 'failed',
          code: 'UPDATE_REQUIRED',
          reason: `强制更新 ${context.updateVersion ?? ''} 下载失败（${ready.error?.code ?? 'UNKNOWN'}）`,
          remedy: '请检查内网连接后点击托盘菜单「重试下载更新」',
        });
      }
      return;
    }
    context.updateReady = true;
    createTray();
    if (context.updateForce) {
      showStatus({
        state: 'failed',
        code: 'UPDATE_REQUIRED',
        reason: `当前版本过低，请安装更新 ${context.updateVersion ?? ''} 后继续使用`,
        remedy: '点击托盘菜单「安装更新」完成更新',
      });
    }
  }

  async function retryUpdateCheckAndDownload() {
    const checked = await checkBeforeWorkspace();
    if (checked?.status === 'available') await stageDownloadedUpdate();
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
        reason: `启动安装器失败：${error?.message ?? 'unknown'}`,
        remedy: '请从托盘菜单重试「安装更新」或联系管理员',
      });
    }
  }

  /** Tray-driven reset when the local profile has plugins incompatible with the embedded dsh runtime. */
  async function resetAndRetryProfile() {
    if (context.retrying || context.quitting) return;
    if (context.runtime !== null) {
      await context.runtime.stop().catch(() => {});
      context.runtime = null;
    }
    try {
      // Verify rebuild assets are intact before moving the existing profile or marker.
      locateEnterpriseAssets({ candidates: assetsCandidates });
      const archived = archiveIncompatibleProfile({ profileDir: options.profileDir, markerPath, now });
      if (archived.archivedTo !== null && context.lastArchivedProfile === null) context.lastArchivedProfile = archived.archivedTo;
    } catch (error) {
      context.pendingProfileReset = true;
      createTray();
      showFailure(error);
      return;
    }
    context.pendingProfileReset = false;
    await retryFirstRun();
  }

  /** Tray-driven retry: the same idempotent first run, then the normal start. */
  async function retryFirstRun() {
    if (context.retrying || context.runtime !== null || context.quitting) return;
    context.retrying = true;
    context.pendingRetry = false;
    context.pendingProfileReset = false;
    createTray();
    showStatus({ state: 'initializing' });
    try {
      await performFirstRun();
      await startWorkspace();
    } catch (error) {
      if (error?.code === 'PROFILE_INCOMPATIBLE') {
        context.pendingProfileReset = true;
        context.pendingRetry = false;
      } else {
        context.pendingRetry = true;
      }
      createTray();
      showFailure(error);
      if (error?.code === 'PROFILE_INCOMPATIBLE') context.runtime = null;
    } finally {
      context.retrying = false;
    }
  }

  async function boot() {
    // What the app needs in order to exist at all, before anything is touched.
    options.preflight?.();
    assertBindHost(bindHost);
    const needed = firstRunNeeded({
      markerPath,
      manifestDigest: identifyEmployeePackage({ candidates: assetsCandidates })?.manifestDigest ?? null,
      profile,
      dshVersion: options.dshVersion,
      profileDir: options.profileDir,
    });
    // The interface exists from the first moment; a bare default profile must
    // not (the official sign-in bypasses stay open until the patch is in).
    openWindow();
    createTray();
    try {
      if (needed) {
        showStatus({ state: 'initializing' });
        await performFirstRun();
      }
      const launch = await startWorkspace();
      if (launch === null) return { started: false, code: 'UPDATE_REQUIRED' };
      return { started: true, origin: launch.origin };
    } catch (error) {
      if (error?.code === 'PROFILE_INCOMPATIBLE') {
        context.pendingProfileReset = true;
        context.pendingRetry = false;
        createTray();
        const code = showFailure(error);
        context.runtime = null;
        return { started: false, code, retryable: true };
      }
      if (!needed) throw error;
      // The enterprise setup is incomplete, not broken: the window stays on the
      // status page and the tray offers an idempotent retry.
      context.pendingRetry = true;
      createTray();
      const code = showFailure(error);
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
    if (context.runtime !== null) {
      let timer;
      const wait = new Promise((resolve) => {
        timer = setTimeout(resolve, options.failureStopWaitMs ?? 5_000);
        timer.unref?.();
      });
      await Promise.race([context.runtime.stop(), wait]);
      clearTimeout(timer);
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
    const window = new electron.BrowserWindow({
      width: 1280,
      height: 800,
      title: TITLE,
      show: false,
      ...chrome.window,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
    });
    context.window = window;
    // Everything the user works in — the status page, the workspace — is this
    // view. It gets nothing from the shell: no Node, no preload, an isolated context.
    const content = new electron.WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
    context.content = content;
    window.contentView.addChildView(content);
    layoutContent();
    if (chrome.frameless) {
      const css = chromeInjectionCss({ platform });
      content.webContents.on('did-finish-load', () => {
        void Promise.resolve(content.webContents.insertCSS?.(css)).catch(() => {});
      });
      if (platform === 'win32' && typeof electron.nativeTheme?.on === 'function') {
        electron.nativeTheme.on('updated', () => {
          if (window.isDestroyed()) return;
          const dark = Boolean(electron.nativeTheme.shouldUseDarkColors);
          window.setTitleBarOverlay?.(titleBarOverlayOptions({ dark }));
        });
      }
    }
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
      if (context.quitting || closeAction({ platform, trayAttached: context.tray !== null }) === 'quit') return;
      // Hiding keeps the web profile and whatever it is running alive.
      event.preventDefault();
      window.hide();
    });
    window.on('resize', layoutContent);
    window.on('focus', () => {
      content.webContents.focus();
    });
    window.on('enter-full-screen', layoutContent);
    window.on('leave-full-screen', layoutContent);
    return window;
  }

  /** The tray follows the shell's state: a pending setup adds the retry entry. */
  function createTray() {
    const template = [
      { label: '显示窗口', click: reveal },
      ...(context.pendingProfileReset ? [{ label: '重置桌面配置并重试', click: () => void resetAndRetryProfile() }] : []),
      ...(context.pendingRetry && !context.pendingProfileReset ? [{ label: '重试企业配置', click: () => void retryFirstRun() }] : []),
      ...(context.updateForce && !context.updateReady ? [{ label: '重试下载更新', click: () => void retryUpdateCheckAndDownload() }] : []),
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
      if (response !== 0) return;
    }
    context.quitting = true;
    // The app leaves only once the web profile has. A stop that never completes keeps the app alive.
    if (context.runtime !== null) await context.runtime.stop();
    app.quit();
  }

  return { outcome: Promise.resolve().then(() => app.whenReady()).then(boot).catch(report) };
}
