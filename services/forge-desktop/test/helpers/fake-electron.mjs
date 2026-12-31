/**
 * The shell's test world: a stand-in for the Electron interface that records
 * what the shell does with it, an employee package as the unified build leaves
 * it, a web profile process, the shell's log and the sign-in's Host — and
 * `world`, which starts a whole shell on them. Shared by the `../shell*.test.mjs`
 * suites.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { EMPLOYEE_PACKAGE_SCHEMA } from '../../src/first-run.mjs';
// `shell.mjs` loads the sign-in when it is first asked for. Existing cases start from it
// already loaded, so that a click opens its window within a turn; an ask that finds it
// missing is covered by the cases that hold its loading back.
import '../../src/iam-login.mjs';
import { LOG_LEVELS } from '../../src/log.mjs';
import { createRuntime } from '../../src/runtime.mjs';
import { startShell } from '../../src/shell.mjs';

export const TOKEN = 'process-token-7f3a9c';
export const ORIGIN = 'http://127.0.0.1:43210';
export const LAUNCH = `${ORIGIN}/?token=${TOKEN}`;
export const TARBALL = 'enterprise-plugin/heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz';
export const SECRET = 'enterprise-plugin/iam-client-secret.txt';
export const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const tick = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Wait for `ready` to become true, polling on the same short turn as the shell
 * itself. Package verification is asynchronous now, so a test that looks at a
 * state reached after it waits for that state instead of counting ticks.
 */
export async function until(ready, label, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label ?? 'a condition'}`);
    await tick();
  }
}

export function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-shell-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** An employee package as the unified build leaves it, client secret included. */
export function employeePackage(directory, { version = '1.2.3', cli = false, cliHelper = 'export {}\n' } = {}) {
  mkdirSync(directory, { recursive: true });
  const put = (relative, content) => {
    mkdirSync(dirname(join(directory, relative)), { recursive: true });
    writeFileSync(join(directory, relative), content);
  };
  put('installer/init-enterprise-plugin.mjs', 'export async function runInit() {}\n');
  put('enterprise-plugin/private-release.json', '{"schema":"heluo-private-release/1"}\n');
  put('enterprise-plugin/client-secret.json', '{"schema":"heluo-client-secret/1","clientSecretRef":"fixture-secret"}\n');
  put(SECRET, 'synthetic-client-secret-value');
  put(TARBALL, 'tarball bytes');
  const launcher = cli ? {
    protocol: 1,
    entrySha256: sha256Of('IAM entry'),
    binaries: ['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'].map((target) => {
      const file = `installer/cli/${target}/heluo-forge${target === 'win32-x64' ? '.exe' : ''}`;
      put(file, target);
      return { target, file, sha256: sha256Of(target) };
    }),
  } : null;
  if (launcher !== null) put('installer/cli-registration.mjs', cliHelper);
  put('employee-manifest.json', `${JSON.stringify({
    schema: EMPLOYEE_PACKAGE_SCHEMA,
    version,
    packages: [{ role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: `${version}-corp.1`, file: TARBALL, sha256: sha256Of('tarball bytes') }],
    configKeys: ['iam.clientId'],
    clientSecretEmbedded: true,
    ...(launcher === null ? {} : { cli: launcher }),
  }, null, 2)}\n`);
  const files = [];
  const walk = (current, prefix = '') => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path, `${prefix}${name}/`);
      else files.push(`${sha256Of(readFileSync(path))}  ${prefix}${name}`);
    }
  };
  walk(directory);
  put('SHA256SUMS', `${files.join('\n')}\n`);
  return {
    directory,
    // What the installer does once the secret is in the credential store.
    consumeSecret: () => rmSync(join(directory, SECRET)),
  };
}

/** A stand-in for the Electron interface that records what the shell does with it. */
function fakeElectron({ lock = true, tray = true, notificationsSupported = true, loadFails = false, dialogFails = false, workspaceLoad, workspaceStatus = () => 200, statusLoad, workAreaSize, displays, foreground = true, iamFetch, answers: dialogAnswers = [], dialogGate, userDataDir, isPackaged = false, shortcutFails = false, loginItemFails = false, exePath = '/apps/electron', executeJavaScript: executeJavaScriptImpl, displaySources: displaySourcesOf = [], mediaAccess = {} } = {}) {
  const log = [];
  const handlers = {};
  const windows = [];
  const views = [];
  const trays = [];
  const notifications = [];
  const dockBounces = [];
  const applicationMenus = [];
  const messages = [];
  const copies = [];
  const externals = [];
  const opened = [];
  const popups = [];
  const loginItems = [];
  const shortcuts = new Map();
  const ipc = {};
  const sourceRequests = [];
  let displaySources = displaySourcesOf;
  let sourceFailure = null;
  let answers = [...dialogAnswers];
  let nextPageId = 1;
  let shortcutRefused = shortcutFails;
  let loginItemRefused = loginItemFails;
  let unregisterAllCount = 0;

  /** What the shell uses of a page's web contents: what it loads, what it is told, and what it asks for. */
  class Page extends EventEmitter {
    constructor({ failLoads = false, failFiles = false, bridgeType = 'object', executeJavaScript: executeJavaScriptHook } = {}) {
      super();
      // Every web contents has an id, as in Electron: a session finds a window's guard by it.
      this.id = nextPageId++;
      this.failLoads = failLoads;
      this.failFiles = failFiles;
      this.bridgeType = bridgeType;
      this.executeJavaScriptHook = executeJavaScriptHook;
      this.own = {};
      this.sent = [];
      this.loads = [];
      this.reloads = 0;
      this.mainFrame = { page: this, get url() { return this.page.getURL(); } };
    }
    /** What the shell asks the page directly, such as step updates on status.html. */
    executeJavaScript(expression) {
      this.probes ??= [];
      this.probes.push(expression);
      if (typeof this.onExecuteJavaScript === 'function') return this.onExecuteJavaScript(expression);
      if (typeof this.executeJavaScriptHook === 'function') return Promise.resolve().then(() => this.executeJavaScriptHook(expression, this));
      return Promise.resolve(undefined);
    }
    on(event, handler) {
      this.own[event] = (...args) => this.emit(event, ...args);
      return super.on(event, handler);
    }
    getURL() {
      return this.currentUrl ?? '';
    }
    reload() {
      this.reloads += 1;
    }
    send(channel, state) {
      this.sent.push({ channel, state });
    }
    focus() {
      this.focusCount = (this.focusCount ?? 0) + 1;
    }
    isDestroyed() {
      return this.destroyed === true;
    }
    close() {
      this.destroyed = true;
      this.emit('destroyed');
    }
    forcefullyCrashRenderer() {
      this.forcedCrashes ??= 0;
      this.forcedCrashes += 1;
      this.emit('render-process-gone', {}, { reason: 'killed', exitCode: null });
    }
    setWindowOpenHandler(handler) {
      this.open = handler;
    }
    setZoomFactor(factor) {
      this.zoomFactors ??= [];
      this.zoomFactors.push(factor);
      this.zoom = factor;
    }
    setZoomMode(mode) {
      this.zoomMode = mode;
    }
    inspectElement(x, y) {
      this.inspections ??= [];
      this.inspections.push([x, y]);
    }
    insertCSS(css) {
      this.insertedCss ??= [];
      this.insertedCss.push(css);
      return Promise.resolve('css-key');
    }
    loadURL(url) {
      this.loads.push(url);
      if (this.failLoads) return Promise.reject(Object.assign(new Error(this.failLoads), { code: this.failLoads }));
      const pending = typeof workspaceLoad === 'function' ? workspaceLoad() : workspaceLoad;
      if (pending) return pending;
      this.currentUrl = url;
      // A committed document drops the page override: a zoom applied before the
      // commit is gone, and only a listener after the commit keeps it.
      this.zoom = 1;
      this.emit('did-navigate', {}, url, workspaceStatus());
      this.emit('did-finish-load');
      return Promise.resolve();
    }
    loadFile(path, { query } = {}) {
      this.fileLoads ??= [];
      this.fileLoads.push({ path, query });
      const url = pathToFileURL(resolve(path));
      if (query) url.search = new URLSearchParams(query).toString();
      this.currentUrl = url.href;
      if (statusLoad) return statusLoad;
      return this.failFiles ? Promise.reject(new Error('ERR_FILE_NOT_FOUND')) : Promise.resolve();
    }
  }
  class Window {
    constructor(options) {
      this.options = options;
      this.visible = false;
      this.hidden = 0;
      this.destroyed = false;
      this.own = {};
      this.size = [options.width, options.height];
      // The window's own page: nothing is ever loaded in it, and the tests say so.
      this.webContents = new Page({ executeJavaScript: executeJavaScriptImpl });
      this.contentView = { children: [], addChildView: (view) => this.contentView.children.push(view) };
    }
    on(event, handler) {
      // Every handler for an event runs, as in Electron: a test that triggers
      // an event through `own` reaches all of them, in registration order.
      const handlers = (this.own[`${event}Handlers`] ??= []);
      handlers.push(handler);
      this.own[event] = (...args) => {
        for (const registered of handlers) registered(...args);
      };
    }
    loadFile(path, { query } = {}) {
      return this.webContents.loadFile(path, { query });
    }
    show() {
      this.visible = true;
      this.shows = (this.shows ?? 0) + 1;
      (this.calls ??= []).push('show');
    }
    destroy() {
      this.visible = false;
      this.destroyed = true;
      this.own.closed?.();
    }
    hide() {
      this.visible = false;
      this.hidden += 1;
      this.own.hide?.();
    }
    focus() {
      this.focused = true;
    }
    isVisible() {
      return this.visible;
    }
    isFocused() {
      return this.focused ?? foreground;
    }
    isDestroyed() {
      return this.destroyed;
    }
    /** What the system is asked to show of a download: a share of it, a bar in motion (2), or none (-1). */
    setProgressBar(value) {
      this.progressBars ??= [];
      this.progressBars.push(value);
    }
    close() {
      const event = { prevented: false, preventDefault: () => { event.prevented = true; } };
      this.own.close?.(event);
      if (!event.prevented) this.destroy();
      return event;
    }
    getContentSize() {
      return this.size;
    }
    getBounds() {
      return { x: this.position?.x ?? this.options.x ?? 0, y: this.position?.y ?? this.options.y ?? 0, width: this.size[0], height: this.size[1] };
    }
    setBounds(bounds) {
      this.position = { x: bounds.x, y: bounds.y };
      this.size = [bounds.width, bounds.height];
      this.setBoundsCalls ??= [];
      this.setBoundsCalls.push(bounds);
    }
    getSize() {
      return this.size;
    }
    setWindowButtonVisibility(visible) {
      this.systemButtons = visible;
    }
    setMenu(menu) {
      this.menu = menu;
    }
    setBackgroundColor(color) {
      this.backgroundColors ??= [];
      this.backgroundColors.push(color);
    }
    setTitleBarOverlay(overlay) {
      this.titleBarOverlays ??= [];
      this.titleBarOverlays.push(overlay);
    }
    minimize() {
      this.minimized = true;
      this.own.minimize?.();
    }
    isMinimized() {
      return this.minimized === true;
    }
    restore() {
      this.minimized = false;
    }
    maximize() {
      this.maximized = true;
      (this.calls ??= []).push('maximize');
    }
    unmaximize() {
      this.maximized = false;
    }
    isMaximized() {
      return this.maximized === true;
    }
    isFullScreen() {
      return this.fullscreen === true;
    }
    /** The view the work is in: the first view laid over the window. */
    get page() {
      return this.contentView.children[0];
    }
  }
  class View {
    constructor(options) {
      this.options = options;
      this.webContents = new Page({ failLoads: loadFails, executeJavaScript: executeJavaScriptImpl });
      this.webContents.session = options.webPreferences.session ?? session.defaultSession;
      views.push(this);
    }
    setBackgroundColor(color) {
      this.backgroundColors ??= [];
      this.backgroundColors.push(color);
    }
    setBounds(bounds) {
      this.bounds = bounds;
    }
    setVisible(visible) {
      this.visible = visible;
    }
  }
  class Tray {
    constructor(image) {
      if (!tray) throw new Error('this desktop has no system tray');
      this.image = image;
      this.own = {};
      trays.push(this);
    }
    setToolTip(toolTip) {
      this.toolTip = toolTip;
    }
    setContextMenu(menu) {
      this.menu = menu;
    }
    on(event, handler) {
      this.own[event] = handler;
    }
  }
  class Notification extends EventEmitter {
    static isSupported() {
      return notificationsSupported;
    }
    constructor(options = {}) {
      super();
      this.options = options;
      this.shown = false;
      this.closed = false;
      notifications.push(this);
    }
    show() {
      this.shown = true;
      this.emit('show');
    }
    close() {
      this.closed = true;
      this.emit('close');
    }
  }
  const sessions = [];
  const newSession = () => {
    return Object.assign(new EventEmitter(), {
      setPermissionRequestHandler(handler) {
        this.request = handler;
      },
      setPermissionCheckHandler(handler) {
        this.check = handler;
      },
      setDevicePermissionHandler(handler) {
        this.device = handler;
      },
      setDisplayMediaRequestHandler(handler, options) {
        this.displayMedia = handler;
        this.displayMediaOptions = options;
      },
      clearStorageData: async function () { this.storageCleared = true; },
      clearCache: async function () { this.cacheCleared = true; },
      closeAllConnections: async function () { this.connectionsClosed = true; },
      webRequest: { onBeforeRequest(handler) { this.beforeRequest = handler; } },
    });
  };
  const session = {
    defaultSession: Object.assign(newSession(), { fetch: iamFetch }),
    fromPartition(partition, options) {
      const isolated = Object.assign(newSession(), { partition, options });
      sessions.push(isolated);
      return isolated;
    },
  };
  const nativeThemeListeners = [];
  const nativeTheme = {
    shouldUseDarkColors: false,
    on: (event, handler) => {
      if (event === 'updated') nativeThemeListeners.push(handler);
    },
    removeListener: (event, handler) => {
      if (event !== 'updated') return;
      const index = nativeThemeListeners.indexOf(handler);
      if (index >= 0) nativeThemeListeners.splice(index, 1);
    },
  };
  const screenListeners = {};
  let currentDisplays = displays ?? null;
  const primaryArea = () => currentDisplays?.[0]?.workArea ?? workAreaSize ?? { width: 1920, height: 1080 };
  const screen = {
    getPrimaryDisplay: () => ({ workAreaSize: primaryArea(), workArea: primaryArea() }),
    getAllDisplays: () => (currentDisplays ?? [{ workArea: primaryArea() }]).map((display) => ({ workArea: display.workArea })),
    getDisplayMatching: () => ({ workArea: primaryArea() }),
    on: (event, handler) => {
      (screenListeners[event] ??= []).push(handler);
    },
    removeListener: (event, handler) => {
      const handlers = screenListeners[event] ?? [];
      const index = handlers.indexOf(handler);
      if (index >= 0) handlers.splice(index, 1);
    },
  };
  const electron = {
    nativeTheme,
    screen,
    app: {
      isPackaged,
      getPath: (name) => {
        if (name === 'userData') return userDataDir ?? '';
        if (name === 'exe') return exePath;
        return '';
      },
      requestSingleInstanceLock: () => lock,
      whenReady: () => {
        log.push('ready');
        return Promise.resolve();
      },
      relaunch: () => log.push('relaunch'),
      quit: () => log.push('quit'),
      on: (event, handler) => {
        (handlers[event] ??= []).push(handler);
      },
      setLoginItemSettings: (settings) => {
        if (loginItemRefused) throw new Error('setLoginItemSettings failed');
        loginItems.push(settings);
      },
      getLoginItemSettings: () => loginItems.at(-1) ?? { openAtLogin: false },
      dock: {
        bounce: (type = 'informational') => {
          dockBounces.push(type);
          return dockBounces.length;
        },
      },
    },
    BrowserWindow: class Recorded extends Window {
      constructor(options) {
        super(options);
        windows.push(this);
      }
    },
    WebContentsView: View,
    ipcMain: {
      handle: (channel, handler) => {
        ipc[channel] = handler;
      },
    },
    Tray,
    Notification,
    // The shell builds the tray's menu and sets no application menu; a test says so.
    Menu: {
      buildFromTemplate: (template) => {
        Object.defineProperty(template, 'popup', {
          value: (options) => popups.push({ template, options }),
          enumerable: false,
          configurable: true,
        });
        return template;
      },
      setApplicationMenu: (menu) => applicationMenus.push(menu),
    },
    globalShortcut: {
      register: (accelerator, callback) => {
        if (shortcutRefused || shortcuts.has(accelerator)) return false;
        shortcuts.set(accelerator, callback);
        return true;
      },
      unregister: (accelerator) => shortcuts.delete(accelerator),
      unregisterAll: () => {
        unregisterAllCount += 1;
        shortcuts.clear();
      },
      isRegistered: (accelerator) => shortcuts.has(accelerator),
    },
    nativeImage: {
      createFromPath: (path) => {
        let templateImage = false;
        return {
          path,
          setTemplateImage(option) { templateImage = Boolean(option); },
          isTemplateImage() { return templateImage; },
        };
      },
    },
    session,
    shell: {
      openExternal: (url) => {
        externals.push(url);
        return Promise.resolve();
      },
      openPath: (path) => {
        opened.push(path);
        return Promise.resolve('');
      },
    },
    dialog: {
      showMessageBox: async (...args) => {
        messages.push(args.at(-1));
        // No display, or a dialog that fails: what the shell must survive.
        if (dialogFails) throw new Error('showMessageBox failed');
        // A test can hold a dialog open while the page changes underneath it.
        if (dialogGate !== undefined) await dialogGate;
        return { response: answers.length === 0 ? 1 : answers.shift() };
      },
    },
    clipboard: { writeText: (text) => copies.push(text) },
    powerMonitor: new EventEmitter(),
    // What the system lists as screens and windows, and how its media access answers; a test sets both.
    desktopCapturer: {
      getSources: async (request) => {
        sourceRequests.push(request);
        if (sourceFailure !== null) throw new Error(sourceFailure);
        const listed = typeof displaySources === 'function' ? displaySources() : displaySources;
        return listed.map((source) => ({ ...source }));
      },
    },
    systemPreferences: {
      getMediaAccessStatus: (type) => mediaAccess?.[type],
    },
  };
  return {
    electron,
    log,
    handlers,
    windows,
    views,
    trays,
    notifications,
    dockBounces,
    applicationMenus,
    messages,
    copies,
    externals,
    opened,
    session,
    sessions,
    ipc,
    popups,
    loginItems,
    shortcuts,
    unregisterAllCount: () => unregisterAllCount,
    sourceRequests,
    setShortcutFails: (value) => { shortcutRefused = Boolean(value); },
    setLoginItemFails: (value) => { loginItemRefused = Boolean(value); },
    setDisplaySources: (list) => { displaySources = typeof list === 'function' ? list : () => list; },
    setSourceFailure: (message) => { sourceFailure = message; },
    triggerShortcut: (accelerator) => shortcuts.get(accelerator)?.(),
    emitThemeUpdated: (dark) => {
      nativeTheme.shouldUseDarkColors = dark;
      for (const listener of nativeThemeListeners) listener();
    },
    themeListenerCount: () => nativeThemeListeners.length,
    // Replace the connected displays and notify the shell's screen listeners.
    setDisplays: (next, event = 'display-removed') => {
      currentDisplays = next;
      for (const handler of screenListeners[event] ?? []) handler();
    },
    answerNext: (...values) => { answers = values; },
  };
}

/** Pids the fake profile processes answer with, one per spawn. */
let nextFakePid = 41000;

/** A web profile process that announces at once and exits only when told. */
export function webProfile() {
  const pid = nextFakePid++;
  const kills = [];
  let settleExit;
  const never = new Promise(() => {});
  return {
    pid,
    kills,
    handle: {
      pid,
      kill: (signal) => {
        kills.push(signal);
      },
      exited: new Promise((resolve) => {
        settleExit = resolve;
      }),
      // Prints its announcement, then stays quiet with its pipes open.
      output: (async function* () {
        yield `dsh web: ${LAUNCH}\n`;
        await never;
      })(),
      errors: (async function* () {
        await never;
      })(),
    },
    exit: (info = { code: 0, signal: 'SIGTERM' }) => settleExit(info),
  };
}

/**
 * A web profile that does not come up: each stream prints what it is given,
 * then stays open and silent until the process leaves. A killed process is
 * gone at once, and its pipes with it.
 */
export function stuckProfile({ stdout = [], stderr = [] } = {}) {
  const pid = nextFakePid++;
  const kills = [];
  let settleExit;
  const stream = (lines) => {
    const queue = [...lines];
    const waiters = [];
    let ended = false;
    return {
      end: () => {
        ended = true;
        for (const settle of waiters.splice(0)) settle({ value: undefined, done: true });
      },
      [Symbol.asyncIterator]: () => ({
        next: () => (queue.length > 0
          ? Promise.resolve({ value: queue.shift(), done: false })
          : ended ? Promise.resolve({ value: undefined, done: true }) : new Promise((settle) => waiters.push(settle))),
      }),
    };
  };
  const output = stream(stdout);
  const errors = stream(stderr);
  const leave = (info) => {
    output.end();
    errors.end();
    settleExit(info);
  };
  return {
    pid,
    kills,
    handle: {
      pid,
      kill: (signal) => {
        kills.push(signal);
        if (signal === 'SIGKILL') leave({ code: null, signal: 'SIGKILL' });
      },
      exited: new Promise((resolve) => {
        settleExit = resolve;
      }),
      output,
      errors,
    },
    exit: (info = { code: 0, signal: null }) => leave(info),
  };
}

/**
 * The installer modules the tests stand in for. The shell hands the first run
 * the module the package ships, so a stub that is a bare entry is wrapped the
 * way the released installers look to the capability probe: an entry plus the
 * echo lines of the two flags it understands.
 */
export const asInstallerModule = (runInit) => ({ runInit, PNPM_FROM_HOST_LINE: '工具：pnpm 由宿主提供', REINSTALL_LINE: '修复：清空后重试' });

/**
 * The shell's log as the tests hold it: every line it was told, with its level,
 * in order. As the real log's, `level` is the lowest level kept.
 */
export function recordingLog({ directory, level = 'info' } = {}) {
  const entries = [];
  const threshold = LOG_LEVELS.indexOf(level);
  const told = (name) => (event, fields) => {
    const kept = LOG_LEVELS.indexOf(name) >= threshold;
    if (kept) entries.push([name, event, fields]);
    return kept;
  };
  return { entries, directory, debug: told('debug'), info: told('info'), warn: told('warn'), error: told('error') };
}

/** A whole shell world: package, marker, installer, web profile and the Electron stand-in. */
export function world(t, { electron = {}, installer, executeJavaScript, bindHost = '127.0.0.1', markerPath, profile = 'web', profileDir, dshVersion, version, spawnProfile, assets, candidates, preflight, preflightDesktopDelivery, failureStopWaitMs, loadInstaller, diagnosticLog, installTimingPath, probeInstallEnvironment, now, pnpmStore, stageProfileTemplate, runtimePatch, installerMatchesBundled, runtimeOptions, updater, resolveUpdater, spawnInstaller, prepareDesktopRollback, updateCheckIntervalMs, probeLocalService, powerProbeDelayMs, powerUpdateDelayMs, powerNow, resolveEnv, envSource, refreshEnv, envRefreshDelayMs, resolveProfileDir, embeddedCommand = '/apps/electron', exec: customExec, toolExec, scriptExec, probeIam, iamWatchBackoffMs, updatePage, displayPickerPage, osRelease, updateStatePath, updateProcessRunning, allowMockIam, allowedHttpOrigin, iamSuccessDelayMs = 0, iamWindowSizePath, iamSessionMetaPath, windowStatePath, preferencesPath, argv, isPackaged, allowDevTools, userEnv, homeDir, execPath, iamDisplayName, appVersion, log, verifyWorkspace, cliNode, loginPathVerified, loginPath, port, runtimePidStore, orphanReclaim, locateEnterpriseAssetsAsync, makeRuntime = createRuntime, answers, dialogGate, rendererMaxAutoReloads, rendererWindowMs, rendererBackoffMs, rendererUnresponsiveGraceMs, rendererStatusReloadDelayMs, rendererNow, rendererForcedCrashWaitMs, setTimer, clearTimer, iamChannel, notifyChannel, desktopIam, disableWaitGame, waitGameHandoffCeilingMs, contextActionRetryDelayMs, contextActionMaxAttempts, contextActionCoalesceMs, telemetry } = {}) {
  const fx = fakeElectron({
    ...electron,
    ...(executeJavaScript === undefined ? {} : { executeJavaScript }),
    ...(answers === undefined ? {} : { answers }),
    ...(dialogGate === undefined ? {} : { dialogGate }),
  });
  const root = temp(t);
  const shellLog = log ?? recordingLog();
  // `assets` reuses a package that already exists (typically one a first run consumed).
  const pkg = assets === undefined ? employeePackage(join(root, 'assets'), { version }) : { directory: assets, consumeSecret() {} };
  // The sign-in toolbar's name and the sign-in session's policy travel in the packaged enterprise configuration file.
  const desktop = {
    ...(iamDisplayName === undefined ? {} : { presentation: { iamDisplayName } }),
    ...(desktopIam === undefined ? {} : { iam: desktopIam }),
  };
  if (Object.keys(desktop).length > 0) {
    const content = `${JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { desktop } })}\n`;
    writeFileSync(join(pkg.directory, 'enterprise-config.json'), content);
    appendFileSync(join(pkg.directory, 'SHA256SUMS'), `${sha256Of(content)}  enterprise-config.json\n`);
  }
  const processes = [];
  const installs = [];
  const exec = customExec ?? (() => {});
  const shell = startShell(fx.electron, {
    platform: electron.platform ?? 'linux',
    telemetry,
    ...(contextActionRetryDelayMs === undefined ? {} : { contextActionRetryDelayMs }),
    ...(contextActionMaxAttempts === undefined ? {} : { contextActionMaxAttempts }),
    ...(contextActionCoalesceMs === undefined ? {} : { contextActionCoalesceMs }),
    assetsCandidates: candidates ?? [pkg.directory],
    markerPath: markerPath ?? join(root, 'userData', 'first-run.json'),
    iamWindowSizePath,
    iamSessionMetaPath,
    windowStatePath,
    preferencesPath,
    ...(argv === undefined ? {} : { argv }),
    ...(isPackaged === undefined
      ? (electron.isPackaged === undefined ? {} : { isPackaged: electron.isPackaged })
      : { isPackaged }),
    ...(allowDevTools === undefined ? {} : { allowDevTools }),
    ...(userEnv === undefined ? {} : { userEnv }),
    ...(homeDir === undefined ? {} : { homeDir }),
    ...(execPath === undefined ? {} : { execPath }),
    profile,
    ...(profileDir === undefined ? {} : { profileDir }),
    ...(resolveProfileDir === undefined ? {} : { resolveProfileDir }),
    ...(dshVersion === undefined ? {} : { dshVersion }),
    bindHost,
    embeddedCommand,
    cliNode,
    loginPathVerified,
    loginPath,
    ...(resolveEnv === undefined ? { env: { PATH: '/usr/bin' } } : { resolveEnv }),
    ...(envSource === undefined ? {} : { envSource }),
    ...(refreshEnv === undefined ? {} : { refreshEnv }),
    ...(envRefreshDelayMs === undefined ? {} : { envRefreshDelayMs }),
    exec,
    ...(toolExec === undefined ? {} : { toolExec }),
    scriptExec,
    loadInstaller: loadInstaller ?? (() => asInstallerModule(installer ?? (async (input) => {
      installs.push(input);
      pkg.consumeSecret();
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }))),
    ...(pnpmStore === undefined ? {} : { pnpmStore }),
    ...(stageProfileTemplate === undefined ? {} : { stageProfileTemplate }),
    ...(runtimePatch === undefined ? {} : { runtimePatch }),
    ...(installerMatchesBundled === undefined ? {} : { installerMatchesBundled }),
    verifyWorkspace,
    preflightDesktopDelivery,
    createRuntime: makeRuntime,
    spawnProfile: spawnProfile ?? (() => {
      const process = webProfile();
      processes.push(process);
      return process.handle;
    }),
    runtimeOptions: { startTimeoutMs: 60_000, stopGraceMs: 5_000, ...runtimeOptions },
    ...(port === undefined ? {} : { port }),
    ...(runtimePidStore === undefined ? {} : { runtimePidStore }),
    ...(orphanReclaim === undefined ? {} : { orphanReclaim }),
    trayIcon: '/apps/tray.png',
    statusPage: '/brand/status.html',
    updatePage,
    ...(displayPickerPage === undefined ? {} : { displayPickerPage }),
    ...(osRelease === undefined ? {} : { osRelease }),
    updateStatePath,
    updateProcessRunning,
    log: shellLog,
    ...(appVersion === undefined ? {} : { appVersion }),
    ...(updater === undefined ? {} : { updater }),
    ...(resolveUpdater === undefined ? {} : { resolveUpdater }),
    ...(spawnInstaller === undefined ? {} : { spawnInstaller }),
    ...(preflight === undefined ? {} : { preflight }),
    failureStopWaitMs,
    ...(diagnosticLog === undefined ? {} : { diagnosticLog }),
    ...(installTimingPath === undefined ? {} : { installTimingPath }),
    ...(probeInstallEnvironment === undefined ? {} : { probeInstallEnvironment }),
    ...(now === undefined ? {} : { now }),
    ...(probeIam === undefined ? {} : { probeIam }),
    ...(iamWatchBackoffMs === undefined ? {} : { iamWatchBackoffMs }),
    allowMockIam,
    ...(prepareDesktopRollback === undefined ? {} : { prepareDesktopRollback }),
    ...(updateCheckIntervalMs === undefined ? {} : { updateCheckIntervalMs }),
    ...(probeLocalService === undefined ? {} : { probeLocalService }),
    ...(powerProbeDelayMs === undefined ? {} : { powerProbeDelayMs }),
    ...(powerUpdateDelayMs === undefined ? {} : { powerUpdateDelayMs }),
    ...(powerNow === undefined ? {} : { powerNow }),
    ...(allowedHttpOrigin === undefined ? {} : { allowedHttpOrigin }),
    iamSuccessDelayMs,
    ...(locateEnterpriseAssetsAsync === undefined ? {} : { locateEnterpriseAssetsAsync }),
    ...(rendererMaxAutoReloads === undefined ? {} : { rendererMaxAutoReloads }),
    ...(rendererWindowMs === undefined ? {} : { rendererWindowMs }),
    ...(rendererBackoffMs === undefined ? {} : { rendererBackoffMs }),
    ...(rendererUnresponsiveGraceMs === undefined ? {} : { rendererUnresponsiveGraceMs }),
    ...(rendererStatusReloadDelayMs === undefined ? {} : { rendererStatusReloadDelayMs }),
    ...(rendererNow === undefined ? {} : { rendererNow }),
    ...(rendererForcedCrashWaitMs === undefined ? {} : { rendererForcedCrashWaitMs }),
    ...(setTimer === undefined ? {} : { setTimer }),
    ...(clearTimer === undefined ? {} : { clearTimer }),
    ...(iamChannel === undefined ? {} : { iamChannel }),
    ...(notifyChannel === undefined ? {} : { notifyChannel }),
    ...(disableWaitGame === undefined ? {} : { disableWaitGame }),
    ...(waitGameHandoffCeilingMs === undefined ? {} : { waitGameHandoffCeilingMs }),
  });
  return { ...fx, root, pkg, processes, installs, exec, shell, entries: shellLog.entries };
}

// What the user and the system browser were shown. The window's own load address is not part of it.
export const shownAndOpened = (fx) => JSON.stringify({ messages: fx.messages, externals: fx.externals, trays: fx.trays.map((tray) => tray.toolTip) });

/** What the shell told its log, one string per line, so that a whole sequence can be read at once. */
export const told = (fx) => fx.entries.map(([level, event, fields]) => `${level} ${event}${fields === undefined ? '' : ` ${JSON.stringify(fields)}`}`);

export const toldOf = (fx, event) => told(fx).filter((line) => line.endsWith(` ${event}`) || line.includes(` ${event} `));

/** Flatten a tray menu template (top-level items and any submenu entries) for test lookups. */
export function trayItems(menuOrFx) {
  const menu = Array.isArray(menuOrFx) ? menuOrFx : (menuOrFx?.trays?.[0]?.menu ?? []);
  return menu.flatMap((item) => (Array.isArray(item.submenu) ? [item, ...item.submenu] : [item]));
}

export function findTrayItem(menuOrFx, match) {
  const predicate = typeof match === 'function' ? match : ((item) => item.label === match);
  return trayItems(menuOrFx).find(predicate);
}

export const desktopLogin = `${ORIGIN}/__heluo_desktop_iam__/sign-in`;

export const iamCallback = 'http://127.0.0.1:43211/iam/callback';

export const iamState = 'test-oidc-state';

export const iamCallbackWithCode = `${iamCallback}?state=${iamState}&code=synthetic-code`;

export function iamAuthorizationUrl(origin = 'https://iam.corp.example') {
  const url = new URL('/authorize', origin);
  url.search = new URLSearchParams({
    client_id: 'synthetic-client',
    response_type: 'code',
    redirect_uri: iamCallback,
    state: iamState,
    nonce: 'test-oidc-nonce',
    code_challenge: 'test-code-challenge',
    code_challenge_method: 'S256',
  });
  return url.href;
}

export function iamNavigation(contents, name, url, params = {}) {
  const event = {
    url,
    isMainFrame: true,
    frame: contents.mainFrame,
    initiator: contents.mainFrame,
    prevented: false,
    preventDefault() { this.prevented = true; },
    ...params,
  };
  contents.emit(name, event, url);
  return event.prevented;
}

export function iamFetchFixture({ authorizationUrl = iamAuthorizationUrl(), begin, cancel, presentation = 'desktop' } = {}) {
  const requests = [];
  return {
    requests,
    fetch(url, init) {
      requests.push({ url: String(url), init });
      if (String(url).endsWith('/sign-in')) {
        return begin ?? Promise.resolve(Response.json({
          view: { loginPresentation: presentation },
          authorizationUrl,
          attemptExpiresAt: Date.now() + 300_000,
        }));
      }
      return cancel ?? Promise.resolve(Response.json({ view: { state: 'signed-out' } }));
    },
  };
}

export function assertPermission(session, contents, permission, details, allowed, scenario) {
  const requests = [];
  session.request(contents, permission, (value) => requests.push(value), details);
  assert.deepEqual(requests, [allowed], `request: ${scenario}`);
  const origin = URL.parse(details?.requestingUrl ?? '')?.origin ?? '';
  assert.equal(session.check(contents, permission, origin, details), allowed, `check: ${scenario}`);
}
