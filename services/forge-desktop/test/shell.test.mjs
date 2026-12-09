/**
 * Assembly tests of the desktop shell: the wiring in `shell.mjs`, driven
 * through a stand-in for the Electron interface. Each case starts a whole shell
 * world (package, marker, installer, web profile) and looks at what reached
 * the interface: windows, dialogs, killed processes, opened addresses.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs, { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

import { ShellError } from '../src/errors.mjs';
import { verifyInstalledFoundation } from '../../../scripts/init-enterprise-plugin.mjs';
import { beginCliUpdate } from '../../../scripts/lib/cli-registration.mjs';
import { EMPLOYEE_PACKAGE_SCHEMA, identifyEmployeePackage, readFirstRunMarker, verifyProfileForWorkspace, writeFirstRunMarker } from '../src/first-run.mjs';
// `shell.mjs` loads the sign-in when it is first asked for. These cases start from it already
// loaded, so that a click opens its window within a turn; an ask that finds it missing is
// covered by the cases that hold its loading back.
import '../src/iam-login.mjs';
import { probeIam } from '../src/iam-probe.mjs';
import { LOG_LEVELS, createShellLog, shellLogFileName } from '../src/log.mjs';
import { createRuntime } from '../src/runtime.mjs';
import { guidanceFor, startShell } from '../src/shell.mjs';
import { createUpdateNoticeState } from '../src/update-notice-state.mjs';
import { chromeInjectionCss, chromeInjectionScript, DARK_BACKGROUND, DARK_SYMBOL_COLOR, LIGHT_BACKGROUND, LIGHT_SYMBOL_COLOR, OVERLAY_HEIGHT } from '../src/window-chrome.mjs';

const TOKEN = 'process-token-7f3a9c';
const ORIGIN = 'http://127.0.0.1:43210';
const LAUNCH = `${ORIGIN}/?token=${TOKEN}`;
const TARBALL = 'enterprise-plugin/heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz';
const SECRET = 'enterprise-plugin/iam-client-secret.txt';
const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');
const tick = () => new Promise((resolve) => setImmediate(resolve));

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-shell-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** An employee package as the unified build leaves it, client secret included. */
function employeePackage(directory, { version = '1.2.3', cli = false, cliHelper = 'export {}\n' } = {}) {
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
function fakeElectron({ lock = true, tray = true, loadFails = false, dialogFails = false, workspaceLoad, workspaceStatus = () => 200, statusLoad, workAreaSize, foreground = true, iamFetch } = {}) {
  const log = [];
  const handlers = {};
  const windows = [];
  const views = [];
  const trays = [];
  const applicationMenus = [];
  const messages = [];
  const copies = [];
  const externals = [];
  const opened = [];
  const ipc = {};
  let answers = [];

  /** What the shell uses of a page's web contents: what it loads, what it is told, and what it asks for. */
  class Page extends EventEmitter {
    constructor({ failLoads = false, failFiles = false, bridgeType = 'object' } = {}) {
      super();
      this.failLoads = failLoads;
      this.failFiles = failFiles;
      this.bridgeType = bridgeType;
      this.own = {};
      this.sent = [];
      this.loads = [];
      this.mainFrame = { page: this, get url() { return this.page.getURL(); } };
    }
    /** What the shell asks the page directly, such as step updates on status.html. */
    executeJavaScript(expression) {
      this.probes ??= [];
      this.probes.push(expression);
      return Promise.resolve(undefined);
    }
    on(event, handler) {
      this.own[event] = (...args) => this.emit(event, ...args);
      return super.on(event, handler);
    }
    getURL() {
      return this.currentUrl ?? '';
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
      this.webContents = new Page();
      this.contentView = { children: [], addChildView: (view) => this.contentView.children.push(view) };
    }
    on(event, handler) {
      this.own[event] = handler;
    }
    loadFile(path, { query } = {}) {
      return this.webContents.loadFile(path, { query });
    }
    show() {
      this.visible = true;
      this.shows = (this.shows ?? 0) + 1;
    }
    destroy() {
      this.visible = false;
      this.destroyed = true;
      this.own.closed?.();
    }
    hide() {
      this.visible = false;
      this.hidden += 1;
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
      return { x: this.options.x ?? 0, y: this.options.y ?? 0, width: this.size[0], height: this.size[1] };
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
    }
    isMinimized() {
      return this.minimized === true;
    }
    restore() {
      this.minimized = false;
    }
    maximize() {
      this.maximized = true;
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
      this.webContents = new Page({ failLoads: loadFails });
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
  const electron = {
    nativeTheme,
    screen: {
      getPrimaryDisplay: () => ({ workAreaSize, workArea: workAreaSize ?? { width: 1920, height: 1080 } }),
      getDisplayMatching: () => ({ workArea: workAreaSize ?? { width: 1920, height: 1080 } }),
    },
    app: {
      requestSingleInstanceLock: () => lock,
      whenReady: () => {
        log.push('ready');
        return Promise.resolve();
      },
      quit: () => log.push('quit'),
      on: (event, handler) => {
        (handlers[event] ??= []).push(handler);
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
    // The shell builds the tray's menu and sets no application menu; a test says so.
    Menu: {
      buildFromTemplate: (template) => template,
      setApplicationMenu: (menu) => applicationMenus.push(menu),
    },
    nativeImage: { createFromPath: (path) => ({ path }) },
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
        return { response: answers.length === 0 ? 1 : answers.shift() };
      },
    },
    clipboard: { writeText: (text) => copies.push(text) },
    powerMonitor: new EventEmitter(),
  };
  return {
    electron,
    log,
    handlers,
    windows,
    views,
    trays,
    applicationMenus,
    messages,
    copies,
    externals,
    opened,
    session,
    sessions,
    ipc,
    emitThemeUpdated: (dark) => {
      nativeTheme.shouldUseDarkColors = dark;
      for (const listener of nativeThemeListeners) listener();
    },
    themeListenerCount: () => nativeThemeListeners.length,
    answerNext: (...values) => { answers = values; },
  };
}

/** Pids the fake profile processes answer with, one per spawn. */
let nextFakePid = 41000;

/** A web profile process that announces at once and exits only when told. */
function webProfile() {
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
function stuckProfile({ stdout = [], stderr = [] } = {}) {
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
const asInstallerModule = (runInit) => ({ runInit, PNPM_FROM_HOST_LINE: '工具：pnpm 由宿主提供', REINSTALL_LINE: '修复：清空后重试' });

/**
 * The shell's log as the tests hold it: every line it was told, with its level,
 * in order. As the real log's, `level` is the lowest level kept.
 */
function recordingLog({ directory, level = 'info' } = {}) {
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
function world(t, { electron = {}, installer, bindHost = '127.0.0.1', markerPath, profile = 'web', profileDir, dshVersion, version, spawnProfile, assets, candidates, preflight, preflightDesktopDelivery, failureStopWaitMs, loadInstaller, diagnosticLog, now, pnpmStore, runtimeOptions, updater, resolveUpdater, spawnInstaller, prepareDesktopRollback, updateCheckIntervalMs, probeLocalService, powerProbeDelayMs, powerUpdateDelayMs, powerNow, resolveEnv, envSource, refreshEnv, envRefreshDelayMs, resolveProfileDir, scriptExec, probeIam, updatePage, updateStatePath, updateProcessRunning, allowMockIam, allowedHttpOrigin, iamWindowSizePath, iamDisplayName, appVersion, log, verifyWorkspace, cliNode, loginPathVerified, loginPath, port, runtimePidStore, orphanReclaim, makeRuntime = createRuntime } = {}) {
  const fx = fakeElectron(electron);
  const root = temp(t);
  const shellLog = log ?? recordingLog();
  // `assets` reuses a package that already exists (typically one a first run consumed).
  const pkg = assets === undefined ? employeePackage(join(root, 'assets'), { version }) : { directory: assets, consumeSecret() {} };
  if (iamDisplayName !== undefined) {
    const content = JSON.stringify({ schema: 'heluo-desktop-presentation/1', iamDisplayName });
    writeFileSync(join(pkg.directory, 'desktop-presentation.json'), content);
    appendFileSync(join(pkg.directory, 'SHA256SUMS'), `${sha256Of(content)}  desktop-presentation.json\n`);
  }
  const processes = [];
  const installs = [];
  const exec = () => {};
  const shell = startShell(fx.electron, {
    platform: electron.platform ?? 'linux',
    assetsCandidates: candidates ?? [pkg.directory],
    markerPath: markerPath ?? join(root, 'userData', 'first-run.json'),
    iamWindowSizePath,
    profile,
    ...(profileDir === undefined ? {} : { profileDir }),
    ...(resolveProfileDir === undefined ? {} : { resolveProfileDir }),
    ...(dshVersion === undefined ? {} : { dshVersion }),
    bindHost,
    embeddedCommand: '/apps/electron',
    cliNode,
    loginPathVerified,
    loginPath,
    ...(resolveEnv === undefined ? { env: { PATH: '/usr/bin' } } : { resolveEnv }),
    ...(envSource === undefined ? {} : { envSource }),
    ...(refreshEnv === undefined ? {} : { refreshEnv }),
    ...(envRefreshDelayMs === undefined ? {} : { envRefreshDelayMs }),
    exec,
    scriptExec,
    loadInstaller: loadInstaller ?? (() => asInstallerModule(installer ?? (async (input) => {
      installs.push(input);
      pkg.consumeSecret();
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }))),
    ...(pnpmStore === undefined ? {} : { pnpmStore }),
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
    ...(now === undefined ? {} : { now }),
    ...(probeIam === undefined ? {} : { probeIam }),
    allowMockIam,
    ...(prepareDesktopRollback === undefined ? {} : { prepareDesktopRollback }),
    ...(updateCheckIntervalMs === undefined ? {} : { updateCheckIntervalMs }),
    ...(probeLocalService === undefined ? {} : { probeLocalService }),
    ...(powerProbeDelayMs === undefined ? {} : { powerProbeDelayMs }),
    ...(powerUpdateDelayMs === undefined ? {} : { powerUpdateDelayMs }),
    ...(powerNow === undefined ? {} : { powerNow }),
    ...(allowedHttpOrigin === undefined ? {} : { allowedHttpOrigin }),
  });
  return { ...fx, root, pkg, processes, installs, exec, shell, entries: shellLog.entries };
}

// What the user and the system browser were shown. The window's own load address is not part of it.
const shownAndOpened = (fx) => JSON.stringify({ messages: fx.messages, externals: fx.externals, trays: fx.trays.map((tray) => tray.toolTip) });

/** What the shell told its log, one string per line, so that a whole sequence can be read at once. */
const told = (fx) => fx.entries.map(([level, event, fields]) => `${level} ${event}${fields === undefined ? '' : ` ${JSON.stringify(fields)}`}`);
const toldOf = (fx, event) => told(fx).filter((line) => line.endsWith(` ${event}`) || line.includes(` ${event} `));

const desktopLogin = `${ORIGIN}/__heluo_desktop_iam__/sign-in`;
const iamCallback = 'http://127.0.0.1:43211/iam/callback';
const iamState = 'test-oidc-state';
const iamCallbackWithCode = `${iamCallback}?state=${iamState}&code=synthetic-code`;

function iamAuthorizationUrl(origin = 'https://iam.corp.example') {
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

function iamNavigation(contents, name, url, params = {}) {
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

function iamFetchFixture({ authorizationUrl = iamAuthorizationUrl(), begin, cancel, presentation = 'desktop' } = {}) {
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

test('desktop IAM sign-in passes only the workspace session to Host and accepts only a committed exact callback', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  const workspace = fx.windows[0].page.webContents;
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true, 'duplicate click is intercepted');
  await tick();

  const [owner, modal] = fx.windows;
  assert.equal(modal.options.parent, owner);
  assert.equal(modal.options.modal, false);
  assert.equal(modal.options.resizable, true);
  assert.deepEqual(
    { width: modal.options.width, height: modal.options.height, minWidth: modal.options.minWidth, minHeight: modal.options.minHeight },
    { width: 1180, height: 840, minWidth: 880, minHeight: 640 },
  );
  const login = modal.page.webContents;
  assert.deepEqual(login.loads, [iamAuthorizationUrl()]);
  const [partition] = fx.sessions;
  assert.ok(!partition.partition.startsWith('persist:'));
  assert.notEqual(login.session, workspace.session);
  assert.deepEqual(modal.page.options.webPreferences, {
    session: partition, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, devTools: false,
  });
  assert.equal(partition.check({}, 'camera'), false);
  assertPermission(partition, login, 'clipboard-sanitized-write',
    { requestingUrl: login.getURL(), isMainFrame: true }, false, 'isolated IAM sign-in');
  assert.equal(iam.requests.length, 1);
  assert.equal(iam.requests[0].url, `${ORIGIN}/api/forge-iam/sign-in`);
  assert.equal(iam.requests[0].init.credentials, 'include');
  assert.equal(iam.requests[0].init.redirect, 'error');
  assert.equal(iam.requests[0].init.method, 'POST');
  assert.deepEqual(iam.requests[0].init.headers, {
    'content-type': 'application/json',
    'x-forge-iam-request': '1',
    'x-forge-iam-desktop': '1',
  });
  for (const path of ['/login', '/mfa']) {
    const url = `https://iam.corp.example${path}`;
    assert.equal(iamNavigation(login, 'will-frame-navigate', url), false);
    login.emit('did-navigate', {}, url, 401);
    await tick();
    assert.equal(modal.destroyed, false, `IAM can render a retry form for ${path}`);
    assert.equal(iam.requests.length, 1, 'IAM form errors must preserve the original Host attempt');
  }
  assert.equal(iamNavigation(login, 'will-frame-navigate', 'https://iam.corp.example/mfa'), false);
  login.emit('did-navigate', {}, 'https://iam.corp.example/mfa', 200);
  assert.equal(modal.destroyed, false);
  assert.equal(iamNavigation(login, 'will-redirect', iamCallbackWithCode), false);
  const beforeRequest = (resourceType, method, url) => {
    let decision;
    partition.webRequest.beforeRequest({ resourceType, method, url }, (value) => { decision = value; });
    return decision;
  };
  assert.deepEqual(beforeRequest('xhr', 'GET', iamCallbackWithCode), { cancel: true });
  assert.deepEqual(beforeRequest('mainFrame', 'GET', iamCallbackWithCode), { cancel: false });
  assert.equal(modal.destroyed, false, 'the callback must receive an HTTP answer before closing');
  login.emit('did-navigate', {}, iamCallbackWithCode, 200);
  await tick();
  assert.equal(modal.destroyed, true);
  assert.equal(partition.storageCleared, true);
  assert.equal(partition.cacheCleared, true);
  assert.equal(partition.connectionsClosed, true);
  assert.equal(iam.requests.length, 1, 'a successful login must not cancel the Host attempt');
  assert.deepEqual(fx.externals, []);
});

test('the main window regains focus while an IAM attempt is open', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch, platform: 'darwin' } });
  assert.equal((await fx.shell.outcome).started, true);
  const [owner] = fx.windows;
  const workspace = owner.page.webContents;
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true);
  await tick();
  const authWindow = fx.windows[1];
  authWindow.focused = false;

  const before = workspace.focusCount;
  owner.own.focus();
  assert.equal(workspace.focusCount, before + 1);
  assert.equal(authWindow.focused, false, 'the main window focus event leaves IAM in the background');

  fx.handlers['second-instance'][0]();
  assert.equal(workspace.focusCount, before + 2);
  assert.equal(authWindow.focused, false, 'launching the app again keeps the IAM window in the background');

  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true);
  assert.equal(authWindow.focused, true, 'the trusted login action raises the existing attempt');
  assert.equal(fx.windows.length, 2);
  assert.equal(iam.requests.length, 1, 'the existing Host attempt is reused');
});

test('Escape cancels desktop IAM from the focused authentication page or toolbar', async (t) => {
  for (const surface of ['authentication page', 'toolbar']) {
    await t.test(surface, async (t) => {
      const iam = iamFetchFixture();
      const fx = world(t, { electron: { iamFetch: iam.fetch } });
      assert.equal((await fx.shell.outcome).started, true);
      iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
      await tick();
      const [, authWindow] = fx.windows;
      const contents = surface === 'toolbar' ? authWindow.webContents : authWindow.page.webContents;
      const sendKey = (changes) => {
        const event = { prevented: false, preventDefault() { this.prevented = true; } };
        contents.emit('before-input-event', event, { type: 'keyDown', key: 'Escape', ...changes });
        return event.prevented;
      };

      for (const changes of [{ type: 'keyUp' }, { key: 'Enter' }, { isAutoRepeat: true }, { isComposing: true }, { shift: true }]) {
        assert.equal(sendKey(changes), false);
      }
      assert.equal(authWindow.destroyed, false);
      assert.equal(sendKey({}), true);
      await tick();

      assert.equal(authWindow.destroyed, true);
      assert.equal(fx.sessions[0].storageCleared, true);
      assert.deepEqual(iam.requests.map(({ url }) => new URL(url).pathname), [
        '/api/forge-iam/sign-in', '/api/forge-iam/cancel',
      ]);
    });
  }
});

test('desktop IAM keeps the Host deadline after authorization preparation', async (t) => {
  for (const duration of [10_000, 420_000]) {
    await t.test(`${duration} ms after authorization is ready`, async (t) => {
      const begin = Promise.withResolvers();
      const iam = iamFetchFixture({ begin: begin.promise });
      const fx = world(t, { electron: { iamFetch: iam.fetch } });
      await fx.shell.outcome;
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
      iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
      t.mock.timers.tick(20_000);
      begin.resolve(Response.json({
        view: { loginPresentation: 'desktop' },
        authorizationUrl: iamAuthorizationUrl(),
        attemptExpiresAt: Date.now() + duration,
      }));
      await tick();
      const modal = fx.windows[1];
      t.mock.timers.tick(duration - 1);
      assert.equal(modal.destroyed, false);
      t.mock.timers.tick(1);
      await tick();
      assert.equal(modal.destroyed, true);
      assert.deepEqual(iam.requests.map(({ url }) => new URL(url).pathname), [
        '/api/forge-iam/sign-in', '/api/forge-iam/cancel',
      ]);
      assert.match(fx.messages.at(-1).message, /登录已超时/u);
    });
  }
});

test('desktop IAM trusts the Host result when a completed callback arrives after the deadline', async (t) => {
  for (const [view, guidance] of [
    [{ state: 'ready' }, null],
    [{ state: 'error', error: 'IAM_ID_TOKEN_NOT_BEFORE' }, /校准系统时间/u],
  ]) {
    await t.test(view.state, async (t) => {
      const cancel = Promise.withResolvers();
      const iam = iamFetchFixture({ cancel: cancel.promise });
      const fx = world(t, { electron: { iamFetch: iam.fetch } });
      await fx.shell.outcome;
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
      iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
      await tick();
      const modal = fx.windows[1];
      assert.equal(iamNavigation(modal.page.webContents, 'will-redirect', iamCallbackWithCode), false);
      t.mock.timers.tick(300_000);
      await tick();
      assert.equal(modal.destroyed, true);
      assert.equal(iam.requests.at(-1).url, `${ORIGIN}/api/forge-iam/cancel`);
      cancel.resolve(Response.json({ view }));
      await tick();
      if (guidance) assert.match(fx.messages.at(-1).message, guidance);
      else assert.deepEqual(fx.messages, [], 'the Host already completed this sign-in');
    });
  }
});

test('the authentication window is not a sheet and takes its size from the work area', async (t) => {
  const iam = iamFetchFixture();
  const workAreaSize = { width: 1440, height: 900 };
  const fx = world(t, { electron: { iamFetch: iam.fetch, platform: 'darwin', workAreaSize } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  assert.equal(modal.options.modal, false, 'a modal window would become a sheet on macOS');
  assert.equal(modal.options.resizable, true);
  assert.deepEqual(
    { width: modal.options.width, height: modal.options.height, minWidth: modal.options.minWidth, minHeight: modal.options.minHeight },
    { width: 1180, height: 820, minWidth: 880, minHeight: 640 },
  );
  assert.deepEqual({ x: modal.options.x, y: modal.options.y }, { x: 130, y: 40 });
  assert.equal(modal.focused, true, 'the first window takes focus as a normal window');
});

test('linux leaves the authentication window placement to the window manager', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch, workAreaSize: { width: 1440, height: 900 } } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  assert.equal(Object.hasOwn(modal.options, 'x'), false);
  assert.equal(Object.hasOwn(modal.options, 'y'), false);
  assert.equal(modal.options.width, 1180);
});

test('the sign-in view follows the window and is only scaled below the desktop floor', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  const view = modal.page;
  assert.equal(view.webContents.zoomMode, 'isolated');
  // The window opens at 1180: the page shows its own layout at 100%.
  assert.deepEqual(view.bounds, { x: 0, y: 52, width: 1180, height: 788 });
  assert.equal(view.webContents.zoom, 1);
  assert.equal(modal.webContents.zoomFactors, undefined, 'the shell toolbar keeps 100%');

  // A wider work area: the viewport follows up to 1440 and is centred.
  modal.size = [1600, 900];
  modal.own.resize?.();
  assert.deepEqual(view.bounds, { x: 80, y: 52, width: 1440, height: 848 });
  assert.equal(view.webContents.zoom, 1);

  // Between the floor and 1024 the page shrinks just enough to keep its layout.
  modal.size = [960, 640];
  modal.own.resize?.();
  assert.deepEqual(view.bounds, { x: 0, y: 52, width: 960, height: 588 });
  assert.ok(Math.abs(view.webContents.zoom - 960 / 1024) < 1e-9);

  // Narrower than the floor: the page shrinks with the window.
  modal.size = [880, 640];
  modal.own.resize?.();
  assert.deepEqual(view.bounds, { x: 0, y: 52, width: 880, height: 588 });
  assert.ok(Math.abs(view.webContents.zoom - 880 / 1024) < 1e-9);

  // A very narrow window: the zoom stops at 0.8.
  modal.size = [780, 600];
  modal.own.resize?.();
  assert.deepEqual(view.bounds, { x: 0, y: 52, width: 780, height: 548 });
  assert.ok(Math.abs(view.webContents.zoom - 0.8) < 1e-9, 'the floor survives the re-layout');
});

test('IAM resize keeps the desktop breakpoint between bounds and zoom updates', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  const view = modal.page;
  const contents = view.webContents;
  const rendererWidths = [];
  const sample = () => rendererWidths.push(view.bounds.width / contents.zoom);
  const setBounds = view.setBounds.bind(view);
  const setZoom = contents.setZoomFactor.bind(contents);
  view.setBounds = (bounds) => {
    setBounds(bounds);
    sample();
  };
  contents.setZoomFactor = (zoom) => {
    setZoom(zoom);
    sample();
  };

  // The two native updates can reach different renderer frames during a drag.
  for (const width of [1020, 960, 880, 920, 1020, 1024, 1180]) {
    rendererWidths.length = 0;
    modal.size = [width, 700];
    modal.own.resize();
    assert.ok(rendererWidths.length > 0);
    for (const viewport of rendererWidths) {
      assert.ok(viewport >= 1024, 'viewport fell below the desktop breakpoint while resizing to ' + width + ': ' + viewport);
    }
    assert.equal(rendererWidths.at(-1), Math.max(width, 1024));
  }
});

test('the toolbar shows the verified origin and distinguishes HTTPS from allowed HTTP', async (t) => {
  for (const { origin, state } of [
    { origin: 'https://iam.corp.example', state: 'https' },
    { origin: 'http://iam.corp.example:8080', state: 'http' },
  ]) {
    await t.test(state, async (t) => {
      const authorizationUrl = iamAuthorizationUrl(origin);
      const iam = iamFetchFixture({ authorizationUrl });
      const fx = world(t, {
        electron: { iamFetch: iam.fetch },
        ...(state === 'http' ? { allowedHttpOrigin: origin } : {}),
      });
      assert.equal((await fx.shell.outcome).started, true);
      iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
      await tick();

      const authWindow = fx.windows[1];
      const status = authWindow.webContents.probes ?? [];
      assert.equal(status.length, 1, 'the target is announced once, before the page loads');
      const slots = { label: {}, site: {} };
      const body = { dataset: {} };
      assert.equal(runInNewContext(status[0], { document: { body, getElementById: (id) => slots[id] } }), true);
      assert.equal(slots.label.textContent, '统一身份认证平台');
      assert.equal(slots.site.textContent, origin);
      assert.equal(slots.site.title, origin);
      assert.equal(body.dataset.state, state);
      assert.equal(authWindow.page.webContents.probes, undefined, 'the sign-in page is not injected into');
      assert.deepEqual(authWindow.page.webContents.loads, [authorizationUrl]);
    });
  }
});

test('a toolbar update that finishes after the window closes is discarded', async (t) => {
  const begin = Promise.withResolvers();
  const iam = iamFetchFixture({ begin: begin.promise });
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  // Hold the status write, then close the window while it is still pending.
  const modal = fx.windows[1];
  const pending = [];
  modal.webContents.executeJavaScript = () => new Promise((resolve) => pending.push(resolve));
  begin.resolve(Response.json({
    view: { loginPresentation: 'desktop' },
    authorizationUrl: iamAuthorizationUrl(),
    attemptExpiresAt: Date.now() + 300_000,
  }));
  await tick();
  modal.close();
  await tick();
  for (const release of pending) release(true);
  await tick();

  assert.deepEqual(modal.page.webContents.loads, [], 'no page is loaded after the window is gone');
  assert.equal(iam.requests.at(-1).url, `${ORIGIN}/api/forge-iam/cancel`);
  assert.equal(fx.messages.length, 0, 'a cancelled attempt stays quiet');
});

test('the package can name the sign-in platform without touching the IAM plugin', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch }, iamDisplayName: '集团统一认证' });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const status = fx.windows[1].webContents.probes ?? [];
  assert.ok(status[0].includes('集团统一认证'));
  assert.equal(status[0].includes('统一身份认证平台'), false, 'the package name replaces the default');
  assert.ok(status[0].includes('iam.corp.example'));
});

test('a broken presentation record falls back to the product default', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch }, iamDisplayName: '' });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const status = fx.windows[1].webContents.probes ?? [];
  assert.ok(status[0].includes('统一身份认证平台'));
});

test('the last user-chosen size is remembered and restored on the next sign-in', async (t) => {
  const path = join(temp(t), 'iam-window-size.json');
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch }, iamWindowSizePath: path });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  assert.equal(modal.isVisible(), true);
  modal.size = [920, 720];
  modal.own.resize?.();
  modal.close();
  await tick();
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { schema: 1, width: 920, height: 720 });

  const again = iamFetchFixture();
  const next = world(t, { electron: { iamFetch: again.fetch }, iamWindowSizePath: path });
  await next.shell.outcome;
  iamNavigation(next.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  const restored = next.windows[1];
  assert.deepEqual([restored.options.width, restored.options.height], [920, 720]);
});

test('a size record that cannot be written is reported once and never blocks the sign-in', async (t) => {
  const directory = temp(t);
  const blocker = join(directory, 'occupied');
  writeFileSync(blocker, 'not a directory');
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch }, iamWindowSizePath: join(blocker, 'iam-window-size.json') });
  assert.equal((await fx.shell.outcome).started, true);

  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  const modal = fx.windows[1];
  modal.size = [900, 700];
  modal.own.resize?.();
  modal.close();
  await tick();

  assert.deepEqual(toldOf(fx, 'iam.windowSize'), ['warn iam.windowSize {"code":"IAM_WINDOW_SIZE_UNWRITABLE"}']);
  assert.equal(iam.requests.filter(({ url }) => url.endsWith('/sign-in')).length, 1, 'the sign-in itself was unaffected');
});

test('the authentication window syncs theme backgroundColor, waits for toolbar load, focuses the page, and avoids redundant zoom calls', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;

  // Delay toolbar loadURL until after Host sign-in resolves to verify race protection.
  const originalBrowserWindow = fx.electron.BrowserWindow;
  let releaseToolbar;
  fx.electron.BrowserWindow = class DelayedToolbarWindow extends originalBrowserWindow {
    constructor(options) {
      super(options);
      const originalLoad = this.webContents.loadURL.bind(this.webContents);
      this.webContents.loadURL = (url) => new Promise((resolve) => {
        releaseToolbar = () => originalLoad(url).then(resolve);
      });
    }
  };

  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  const modal = fx.windows[1];
  assert.equal(modal.options.backgroundColor, LIGHT_BACKGROUND);
  assert.equal(modal.page.webContents.loads.length, 0, 'sign-in page waits for toolbar load');

  await releaseToolbar();
  await tick();
  assert.deepEqual(modal.page.webContents.loads, [iamAuthorizationUrl()]);
  assert.equal(modal.page.webContents.focusCount, 1, 'sign-in page receives focus after loading');

  fx.emitThemeUpdated(true);
  assert.equal(modal.backgroundColors?.at(-1), DARK_BACKGROUND);

  // Resizing within >= 1024 keeps zoom at 1 without redundant setZoomFactor calls.
  const zoomCallsBefore = modal.page.webContents.zoomFactors.length;
  modal.size = [1300, 860];
  modal.own.resize?.();
  modal.size = [1500, 880];
  modal.own.resize?.();
  assert.equal(modal.page.webContents.zoomFactors.length, zoomCallsBefore);

  // Callback error switches toolbar button text to 关闭窗口.
  assert.equal(iamNavigation(modal.page.webContents, 'will-redirect', iamCallbackWithCode), false);
  modal.page.webContents.emit('did-navigate', {}, iamCallbackWithCode, 401);
  await tick();
  assert.match(modal.webContents.probes.at(-1), /关闭窗口/u);
  modal.close();
  await tick();
});

test('the authentication window removes its theme listener when it closes', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  const before = fx.themeListenerCount();
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  assert.equal(fx.themeListenerCount(), before + 1, 'the open window follows the system appearance');
  modal.close();
  await tick();
  assert.equal(fx.themeListenerCount(), before, 'a closed window leaves no listener behind');
});

test('desktop IAM leaves the Host callback failure page visible until dismissal', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  const modal = fx.windows[1];
  assert.equal(iamNavigation(modal.page.webContents, 'will-redirect', iamCallbackWithCode), false);
  modal.page.webContents.emit('did-navigate', {}, iamCallbackWithCode, 401);
  t.mock.timers.tick(300_000);
  await tick();
  assert.equal(modal.destroyed, false, 'the Host page contains the recovery instructions');
  assert.deepEqual(fx.messages, []);
  assert.equal(iam.requests.length, 1);
  modal.close();
  await tick();
  assert.equal(iam.requests.at(-1).url, `${ORIGIN}/api/forge-iam/cancel`);
});

test('desktop IAM explains a Host sign-in failure without echoing its response message', async (t) => {
  const iam = iamFetchFixture({ begin: Promise.resolve(Response.json({
    error: { code: 'IAM_CALLBACK_PORT_UNAVAILABLE', message: 'synthetic local detail' },
  }, { status: 503 })) });
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.equal(fx.windows[1].destroyed, true);
  assert.deepEqual(fx.windows[1].page.webContents.loads, []);
  assert.match(fx.messages.at(-1).message, /登录回调端口被占用/u);
  assert.doesNotMatch(fx.messages.at(-1).message, /synthetic local detail/u);
});

test('desktop IAM refuses reserved URLs from subframes, other initiators, queries, redirects and popups', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  const workspace = fx.windows[0].page.webContents;
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin, { isMainFrame: false }), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin, { initiator: { url: ORIGIN } }), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin, { initiator: null }), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', `${desktopLogin}?extra=1`), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', `${desktopLogin}#after`), true);
  assert.equal(iamNavigation(workspace, 'will-redirect', desktopLogin), true);
  assert.deepEqual(workspace.open({ url: desktopLogin }), { action: 'deny' });
  assert.equal(iamNavigation(workspace, 'will-navigate', iamAuthorizationUrl()), true);
  assert.deepEqual(workspace.open({ url: iamAuthorizationUrl() }), { action: 'deny' });
  assert.equal(iamNavigation(workspace, 'will-navigate', 'https://docs.corp.example/guide'), true);
  assert.equal(iam.requests.length, 0);
  assert.equal(fx.windows.length, 1);
  assert.deepEqual(fx.externals, ['https://docs.corp.example/guide']);
});

test('desktop IAM rejects crossed callbacks, foreign login origins and new windows, then cancels the Host attempt', async (t) => {
  const blockedNavigations = [
    (login) => iamNavigation(login, 'will-redirect', `${iamCallback}?state=wrong&code=synthetic-code`),
    (login) => iamNavigation(login, 'will-redirect', `${iamCallbackWithCode}&state=${iamState}`),
    (login) => iamNavigation(login, 'will-redirect', `${iamCallbackWithCode}#`),
    (login) => iamNavigation(login, 'will-frame-navigate', iamCallbackWithCode, { isMainFrame: false }),
    (login) => iamNavigation(login, 'will-redirect', 'https://unapproved.corp.example/mfa'),
    (login) => login.open({ url: 'https://iam.corp.example/mfa' }).action === 'deny',
  ];
  for (const blocked of blockedNavigations) {
    const iam = iamFetchFixture();
    const fx = world(t, { electron: { iamFetch: iam.fetch } });
    await fx.shell.outcome;
    const workspace = fx.windows[0].page.webContents;
    iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
    await tick();
    const modal = fx.windows[1];
    assert.equal(blocked(modal.page.webContents), true);
    await tick();
    assert.equal(modal.destroyed, true);
    assert.deepEqual(iam.requests.map(({ url }) => url), [`${ORIGIN}/api/forge-iam/sign-in`, `${ORIGIN}/api/forge-iam/cancel`]);
    assert.deepEqual(fx.externals, []);
  }
});

test('desktop IAM cancel stays single-flight until the Host answers, then the next click opens a fresh session', async (t) => {
  const begin = Promise.withResolvers();
  const cancel = Promise.withResolvers();
  const iam = iamFetchFixture({ begin: begin.promise, cancel: cancel.promise });
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  const workspace = fx.windows[0].page.webContents;
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  const modal = fx.windows[1];
  const toolbar = modal.webContents.loads[0];
  assert.match(decodeURIComponent(toolbar), /取消登录/u);
  modal.webContents.emit('did-navigate-in-page', {}, `${toolbar}#cancel`, true);
  assert.equal(modal.destroyed, true, 'the app-level close is immediate');
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  begin.resolve(Response.json({
    view: { loginPresentation: 'desktop' }, authorizationUrl: iamAuthorizationUrl(), attemptExpiresAt: Date.now() + 300_000,
  }));
  await tick();
  assert.deepEqual(iam.requests.map(({ url }) => url), [`${ORIGIN}/api/forge-iam/sign-in`, `${ORIGIN}/api/forge-iam/cancel`]);
  assert.deepEqual(modal.page.webContents.loads, []);
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  assert.equal(fx.windows.length, 2);
  cancel.resolve(Response.json({ view: { state: 'signed-out' } }));
  await tick();
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  assert.equal(fx.windows.length, 3);
  assert.notEqual(fx.sessions[0].partition, fx.sessions[1].partition);
  fx.windows[2].close();
  await tick();
});

test('desktop IAM waits for Host to confirm a failed cancellation before sending another sign-in', async (t) => {
  const iam = iamFetchFixture();
  let cancellations = 0;
  const fx = world(t, {
    electron: { iamFetch(url, init) {
      const response = iam.fetch(url, init);
      if (String(url).endsWith('/cancel') && ++cancellations < 3) return Promise.resolve(new Response(null, { status: 503 }));
      return response;
    } },
  });
  await fx.shell.outcome;
  const workspace = fx.windows[0].page.webContents;
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  fx.windows[1].close();
  await tick();
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.equal(fx.windows[2].destroyed, true);
  assert.deepEqual(iam.requests.map(({ url }) => new URL(url).pathname), [
    '/api/forge-iam/sign-in', '/api/forge-iam/cancel', '/api/forge-iam/cancel',
  ]);
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.deepEqual(fx.windows[3].page.webContents.loads, [iamAuthorizationUrl()]);
  assert.deepEqual(iam.requests.map(({ url }) => new URL(url).pathname), [
    '/api/forge-iam/sign-in', '/api/forge-iam/cancel', '/api/forge-iam/cancel', '/api/forge-iam/cancel', '/api/forge-iam/sign-in',
  ]);
  fx.windows[3].close();
  await tick();
});

test('desktop IAM accepts mock HTTP only by explicit opt-in and refuses arbitrary HTTP, unsafe or non-desktop Host replies', async (t) => {
  const credentialsInUrl = new URL('https://iam.corp.example');
  credentialsInUrl.password = 'synthetic-password';
  for (const [authorizationUrl, presentation, allowMockIam, allowed] of [
    [iamAuthorizationUrl('http://127.0.0.1:5599'), 'desktop', false, false],
    [iamAuthorizationUrl('http://127.0.0.1:5599'), 'desktop', true, true],
    [iamAuthorizationUrl('http://iam.corp.example'), 'desktop', true, false],
    [iamAuthorizationUrl(credentialsInUrl), 'desktop', false, false],
    [iamAuthorizationUrl(), 'browser', false, false],
  ]) {
    const iam = iamFetchFixture({ authorizationUrl, presentation });
    const fx = world(t, { electron: { iamFetch: iam.fetch }, allowMockIam });
    await fx.shell.outcome;
    iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
    await tick();
    const modal = fx.windows[1];
    assert.deepEqual(modal.page.webContents.loads, allowed ? [authorizationUrl] : []);
    assert.equal(modal.destroyed, !allowed);
    assert.deepEqual(fx.externals, []);
    modal.close();
    await tick();
  }
});

test('desktop IAM allows only the configured intranet HTTP origin and logs structured failure stages', async (t) => {
  // 1. Managed desktop-iam.json pins the allowed HTTP origin: matching origin loads, other HTTP origins are refused.
  const intranetUrl = iamAuthorizationUrl('http://iam.corp.example');
  const foreignHttpUrl = iamAuthorizationUrl('http://other.corp.example');
  const allowedIam = iamFetchFixture({ authorizationUrl: intranetUrl });
  const allowedFx = world(t, { electron: { iamFetch: allowedIam.fetch }, allowedHttpOrigin: 'http://iam.corp.example' });
  await allowedFx.shell.outcome;
  iamNavigation(allowedFx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.deepEqual(allowedFx.windows[1].page.webContents.loads, [intranetUrl]);
  assert.equal(allowedFx.windows[1].destroyed, false);
  allowedFx.windows[1].close();
  await tick();

  // 2. Non-JSON 502, Host error code, foreign HTTP origin, and page load failure each surface a distinct stage and structured log without hostnames/paths/queries.
  const scenarios = [
    {
      name: 'non-json 502',
      iam: iamFetchFixture({ begin: Promise.resolve(new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } })) }),
      allowedHttpOrigin: 'http://iam.corp.example',
      trigger: () => {},
      expectDialog: /HTTP_502/,
      expectLog: ['阶段：host-sign-in-response', '错误码：HTTP_502', 'HTTP 状态：502'],
    },
    {
      name: 'host error',
      iam: iamFetchFixture({ begin: Promise.resolve(Response.json({ error: { code: 'IAM_DISCOVERY_FAILED' } }, { status: 503 })) }),
      allowedHttpOrigin: 'http://iam.corp.example',
      trigger: () => {},
      expectDialog: /Discovery 失败/,
      expectLog: ['阶段：host-sign-in-response', '错误码：IAM_DISCOVERY_FAILED', 'HTTP 状态：503'],
    },
    {
      name: 'foreign http origin rejected',
      iam: iamFetchFixture({ authorizationUrl: foreignHttpUrl }),
      allowedHttpOrigin: 'http://iam.corp.example',
      trigger: () => {},
      expectDialog: /AUTHORIZATION_INSECURE_HTTP/,
      expectLog: ['阶段：target-validation', '错误码：AUTHORIZATION_INSECURE_HTTP'],
    },
    {
      name: 'page load failure',
      iam: iamFetchFixture(),
      trigger: (modal) => modal.page.webContents.emit('did-fail-load', {}, -202, 'ERR_CERT_AUTHORITY_INVALID', 'https://iam.corp.example/oidc/auth?state=secret-state', true),
      expectDialog: /NET_-202/,
      expectLog: ['阶段：page-load', '错误码：NET_-202'],
    },
  ];

  for (const scenario of scenarios) {
    const diagnosticLog = join(temp(t), 'logs', 'first-run.log');
    const fx = world(t, { electron: { iamFetch: scenario.iam.fetch }, diagnosticLog, allowedHttpOrigin: scenario.allowedHttpOrigin });
    await fx.shell.outcome;
    iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
    await tick();
    scenario.trigger(fx.windows[1]);
    await tick();
    const lastDialog = fx.messages.at(-1);
    assert.match(lastDialog.message, scenario.expectDialog, `${scenario.name}: dialog message`);
    const log = readFileSync(diagnosticLog, 'utf8');
    for (const line of scenario.expectLog) {
      assert.equal(log.includes(line), true, `${scenario.name}: log contains ${line}`);
    }
    assert.match(log, /耗时：\d+ms/u, `${scenario.name}: log contains duration`);
    assert.equal(log.includes('iam.corp.example'), false, `${scenario.name}: hostname is never logged`);
    assert.equal(log.includes('/oidc/auth'), false, `${scenario.name}: path is never logged`);
    assert.equal(log.includes('secret-state'), false, `${scenario.name}: query parameters are never logged`);
  }
});

test('the first run installs the package, then a window shows the local service and nothing else', async (t) => {
  const fx = world(t);
  const outcome = await fx.shell.outcome;
  assert.equal(outcome.started, true);
  assert.equal(outcome.origin, ORIGIN);
  // The installer ran once, with the package, the profile and the embedded runtime.
  assert.equal(fx.installs.length, 1);
  assert.deepEqual(fx.installs[0].argv, ['--release', join(fx.pkg.directory, 'enterprise-plugin'), '--profile', 'web', '--dsh', '/apps/electron', '--pnpm-from-host', '--reinstall-on-store-mismatch', '--json']);
  assert.equal(fx.installs[0].exec, fx.exec);
  assert.deepEqual(JSON.parse(readFileSync(join(fx.root, 'userData', 'first-run.json'), 'utf8')), {
    schema: 'heluo-first-run/2',
    manifestDigest: sha256Of(readFileSync(join(fx.pkg.directory, 'employee-manifest.json'))),
    profile: 'web',
  });
  // The page is the hardened shell of a page, and the page is the launch address.
  const [window] = fx.windows;
  assert.deepEqual(window.page.options.webPreferences, { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true });
  assert.equal(Object.hasOwn(window.page.options.webPreferences, 'preload'), false);
  assert.deepEqual(window.page.webContents.loads, [LAUNCH]);
  assert.equal(window.visible, true);
  assert.equal(fx.trays.length, 1);
  assert.deepEqual(fx.trays[0].menu.map((item) => item.label ?? item.type), ['显示窗口', 'separator', '退出']);
  // Only the local service is loaded; other web addresses go out; the rest is stopped.
  const navigated = (target) => {
    const event = { prevented: false, preventDefault: () => { event.prevented = true; } };
    window.page.webContents.own['will-navigate'](event, target);
    return event.prevented;
  };
  assert.equal(navigated(`${ORIGIN}/session/1`), false);
  assert.equal(navigated('https://example.corp.example/help'), true);
  assert.equal(navigated('file:///etc/passwd'), true);
  // A redirect is stopped, and nothing is opened in its place: it did not come
  // from anything done on the user's behalf. A redirect inside the service goes on.
  const redirected = { prevented: false, preventDefault: () => { redirected.prevented = true; } };
  window.page.webContents.own['will-redirect'](redirected, 'https://example.corp.example/');
  assert.equal(redirected.prevented, true);
  const inside = { prevented: false, preventDefault: () => { inside.prevented = true; } };
  window.page.webContents.own['will-redirect'](inside, `${ORIGIN}/next`);
  assert.equal(inside.prevented, false);
  assert.deepEqual(fx.externals, ['https://example.corp.example/help']);
  // New windows are never allowed, whichever address asked for one.
  assert.deepEqual(window.page.webContents.open({ url: 'https://example.corp.example/doc' }), { action: 'deny' });
  assert.deepEqual(window.page.webContents.open({ url: 'file:///etc/passwd' }), { action: 'deny' });
  assert.equal(fx.externals.includes('file:///etc/passwd'), false);
  // Permissions outside the clipboard write policy are denied by both handlers.
  const granted = [];
  fx.session.defaultSession.request({}, 'media', (allowed) => granted.push(allowed));
  fx.session.defaultSession.request({}, 'geolocation', (allowed) => granted.push(allowed));
  assert.deepEqual(granted, [false, false]);
  assert.equal(fx.session.defaultSession.check({}, 'notifications'), false);
  // The process token reached the window, which needs it, and nothing else.
  assert.equal(window.page.webContents.loads[0].includes(TOKEN), true);
  assert.equal(shownAndOpened(fx).includes(TOKEN), false);
  assert.deepEqual(fx.processes[0].kills, []);
});

function assertPermission(session, contents, permission, details, allowed, scenario) {
  const requests = [];
  session.request(contents, permission, (value) => requests.push(value), details);
  assert.deepEqual(requests, [allowed], `request: ${scenario}`);
  const origin = URL.parse(details?.requestingUrl ?? '')?.origin ?? '';
  assert.equal(session.check(contents, permission, origin, details), allowed, `check: ${scenario}`);
}

test('the ready workspace main frame can write to the clipboard', async (t) => {
  const load = Promise.withResolvers();
  const fx = world(t, { electron: { workspaceLoad: load.promise } });
  assert.equal((await fx.shell.outcome).started, true);
  const [window] = fx.windows;
  const contents = window.page.webContents;
  const session = fx.session.defaultSession;
  const permission = 'clipboard-sanitized-write';

  contents.currentUrl = LAUNCH;
  contents.emit('did-navigate', {}, LAUNCH, 200);
  const mainFrame = { requestingUrl: LAUNCH, isMainFrame: true };
  assertPermission(session, contents, permission, mainFrame, false, 'before the workspace finishes loading');

  contents.emit('did-finish-load');
  load.resolve();
  assertPermission(session, contents, permission, mainFrame, true, 'workbench launch page');
  contents.currentUrl = `${ORIGIN}/session/1`;
  const conversation = { ...mainFrame, requestingUrl: contents.getURL() };
  assertPermission(session, contents, permission, conversation, true, 'same-origin conversation');

  assertPermission(session, window.webContents, permission, mainFrame, false, 'another view sharing the default session');
  assertPermission(session, null, permission, mainFrame, false, 'no WebContents');
  assertPermission(session, contents, permission, undefined, false, 'no frame details');
  assertPermission(session, contents, permission, { ...mainFrame, isMainFrame: false }, false, 'same-origin subframe');
  for (const url of ['https://example.corp.example/', 'http://127.0.0.1:9999/', 'file:///brand/status.html', 'about:blank']) {
    assertPermission(session, contents, permission, { ...mainFrame, requestingUrl: url }, false, url);
  }
  for (const kind of ['clipboard-read', 'deprecated-sync-clipboard-read', 'media']) {
    assertPermission(session, contents, kind, conversation, false, kind);
  }

  t.after(() => fx.processes[0].exit());
  fx.handlers['before-quit'][0]({ preventDefault() {} });
  assertPermission(session, contents, permission, conversation, false, 'during shutdown');
});

function workspaceVerifierFixture(t, contract = 'legacy') {
  const home = temp(t);
  const profile = 'heluo-desktop';
  const profileDir = join(home, 'profiles', profile);
  const entry = '@heluo/forge-enterprise-bundle';
  const packageDir = join(profileDir, 'node_modules', ...entry.split('/'));
  const markerPath = join(home, 'state', 'first-run.json');
  const calls = [];
  let o3Disabled = true;
  const initialize = () => {
    mkdirSync(packageDir, { recursive: true });
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: entry, version: '1.2.3', ...(contract === 'v1' ? {
      forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5', verifiedPnpm: '11.28.5' },
    } : {}) }));
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: { [entry]: 'file:archive.tgz' }, dsh: { profile: { bundles: [entry] } } }));
  };
  const verifyWorkspace = (signal) => verifyProfileForWorkspace({
    profileDir, profile, dsh: process.execPath, env: { DSH_HOME: home }, verifyInstalled: verifyInstalledFoundation,
    exec: async (_bin, args) => {
      calls.push({ signal, args, markerExists: existsSync(markerPath) });
      const rows = [
        '- id: heluo-iam\n  name: "@heluo/forge-core-iam"',
        '- id: heluo-policy\n  name: "@heluo/forge-core-policy"',
        '- id: heluo-credentials-keychain\n  name: "@heluo/forge-core-credentials-keychain"',
        ...['deepseek-account', 'ui-settings-account', 'llm-deepseek-account', 'llm-deepseek', 'llm-pi-ai', 'ui-settings-models', 'credentials']
          .map((id) => `- id: ${id}\n  disabled: ${id !== 'deepseek-account' || o3Disabled}`),
      ];
      return { code: 0, stdout: rows.join('\n'), stderr: '' };
    },
  });
  return { profile, profileDir, markerPath, verifyWorkspace, calls, initialize, enableOfficialAccount: () => { o3Disabled = false; } };
}

test('old installer without a verifier still boots on the shell verifier, checked once before the record and not again for the workspace', async (t) => {
  const fixture = workspaceVerifierFixture(t);
  const fx = world(t, { ...fixture, installer: async () => {
    fixture.initialize();
    fx.pkg.consumeSecret();
    return { code: 0, result: { ok: true, status: 'installed' } };
  } });
  assert.equal((await fx.shell.outcome).started, true);
  // One check after the installer, before the first run is recorded. Nothing changes the
  // profile in between, so the workspace start takes the same answer instead of checking again.
  assert.deepEqual(fixture.calls.map(({ args, markerExists }) => [args, markerExists]), [
    [['--profile', fixture.profile, '--dump-config'], false],
  ]);
  assert.ok(fixture.calls[0].signal instanceof AbortSignal);
  const daily = world(t, { ...fixture, candidates: [], loadInstaller: () => assert.fail('daily verification must not load an employee installer') });
  assert.equal((await daily.shell.outcome).started, true);
  // Every launch checks once: a daily launch has no installer to check after, so its check is the workspace start's.
  assert.equal(fixture.calls.length, 2);
  assert.equal(fixture.calls[1].markerExists, true);
});

test('a real workspace verifier refusal does not write a first-run success marker', async (t) => {
  for (const contract of ['legacy', 'v1']) {
    const fixture = workspaceVerifierFixture(t, contract);
    fixture.enableOfficialAccount();
    const fx = world(t, { ...fixture, installer: async () => {
      fixture.initialize();
      return { code: 0, result: { ok: true, status: 'installed' } };
    } });
    assert.deepEqual(await fx.shell.outcome, { started: false, code: 'WORKSPACE_FOUNDATION_UNVERIFIED', retryable: true });
    assert.equal(existsSync(fixture.markerPath), false);
    assert.equal(fx.processes.length, 0);
    assert.equal(fixture.calls.length, contract === 'legacy' ? 1 : 0, 'legacy checks O3 and v1 without receipt stops before any CLI');
  }
});

test('a loader that hands back a promise (the main.mjs wiring) is awaited before the first run', async (t) => {
  // main.mjs wires `loadInstaller: (path) => import(path)`: the shell must
  // await it, or the first run sees a Promise instead of the installer module
  // and dies with BAD_ARGUMENT (issue #463 follow-up).
  const invoked = [];
  const fx = world(t, {
    loadInstaller: async () => asInstallerModule((input) => {
      invoked.push(input);
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }),
  });
  const outcome = await fx.shell.outcome;
  assert.equal(outcome.started, true, `the shell must start, not report ${outcome.code}`);
  assert.equal(invoked.length, 1, 'the promised installer must have run exactly once');
  assert.equal(existsSync(fx.markerPath ?? join(fx.root, 'userData', 'first-run.json')), true);
});

test('the store the shell\'s probe names reaches the installer that understands it, and only then', async (t) => {
  // An installer in the current form, told the store the probe named.
  const installs = [];
  const fx = world(t, {
    loadInstaller: () => ({ runInit: async (input) => { installs.push(input); return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }; }, CAPABILITIES: ['pnpm-from-host', 'reinstall-on-store-mismatch', 'pnpm-store'] }),
    pnpmStore: async () => '/dsh/store/v10',
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.deepEqual(installs[0].argv, ['--release', join(fx.pkg.directory, 'enterprise-plugin'), '--profile', 'web', '--dsh', '/apps/electron', '--pnpm-from-host', '--reinstall-on-store-mismatch', '--pnpm-store', '/dsh/store/v10', '--json']);
  // A probe that named no store hands nothing over: the installer meets a mismatching store reactively.
  const without = [];
  const quiet = world(t, {
    loadInstaller: () => ({ runInit: async (input) => { without.push(input); return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }; }, CAPABILITIES: ['pnpm-from-host', 'reinstall-on-store-mismatch', 'pnpm-store'] }),
    pnpmStore: async () => null,
  });
  assert.equal((await quiet.shell.outcome).started, true);
  assert.equal(without[0].argv.includes('--pnpm-store'), false);
});

test('a first run against an installer older than the shell is refused with the capability verdict', async (t) => {
  const fx = world(t, {
    // An installer that exports nothing but its entry: older than --pnpm-from-host.
    loadInstaller: () => ({ runInit: async () => ({ code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }) }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'INSTALLER_CAPABILITY_MISSING', retryable: true });
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), false, 'no record without a run');
  const query = { ...fx.windows[0].page.webContents.fileLoads.at(-1).query };
  assert.equal(query.code, 'INSTALLER_CAPABILITY_MISSING');
  assert.equal(query.remedy, guidanceFor('INSTALLER_CAPABILITY_MISSING'));
});

test('the tray retry finishes the setup later and moves the window onto the workspace', async (t) => {
  let unreachable = true;
  let attempts = 0;
  const fx = world(t, {
    installer: async () => {
      attempts += 1;
      return unreachable
        ? { code: 1, lines: [], warnings: [], result: { ok: false, error: { code: 'IAM_DISCOVERY_FAILED', message: 'fetch failed' } } }
        : { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const [window] = fx.windows;
  // The network comes back; the user picks the tray retry.
  unreachable = false;
  fx.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (window.page.webContents.loads.length > 0 && fx.processes.length === 1) { clearInterval(timer); resolve(); }
    }, 5);
    timer.unref?.();
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 2, 'the retry re-ran the idempotent installer');
  assert.equal(window.page.webContents.loads.length, 1, 'the workspace address replaced the status page');
  assert.equal(fx.trays[0].menu.some((item) => item.label === '重试企业配置'), false, 'the retry entry leaves once setup is done');
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), true);
});

test('a verified desktop install awaiting IAM offers setup retry without claiming a workspace', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'first-run.json');
  const diagnosticLog = join(root, 'first-run.log');
  const inputs = [];
  let credentialPending = true;
  const fx = world(t, {
    profile: 'heluo-desktop', markerPath, diagnosticLog,
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'defer-iam-discovery'],
      FOUNDATION_CONTRACT_VERSION: 1,
      DEFAULT_HOST_VERSION: '0.2.2-rc.5',
      async runInit(input) {
        inputs.push(input);
        return { code: 0, lines: [], warnings: [], result: {
          ok: true, profile: 'heluo-desktop', status: inputs.length === 1 ? 'installed' : 'already-installed',
          artifact: { identity: 'confirmed' }, verified: { foundation: true, dumpConfig: true, profileAligned: true },
          forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' },
          ...(credentialPending ? { clientSecret: 'pending-discovery', iamDiscovery: {
            code: 'IAM_DISCOVERY_FAILED', reason: 'init: 读取 IAM Discovery 失败（UND_ERR_SOCKET）：https://iam.corp.example/.well-known/openid-configuration',
            next: '连接企业网络后重试。',
          } } : { clientSecret: 'provisioned' }),
        } };
      },
    }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true });
  assert.equal(inputs[0].deferIamDiscovery, true);
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.state, 'waiting-iam');
  assert.equal(page.fileLoads.at(-1).query.diagnose, '1');
  assert.equal(fx.processes.length, 0);
  assert.equal(existsSync(markerPath), false);
  assert.match(readFileSync(diagnosticLog, 'utf8'), /企业配置初始化：等待 IAM/u);
  assert.doesNotMatch(readFileSync(diagnosticLog, 'utf8'), /企业配置初始化：失败/u);

  const retry = () => fx.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  retry();
  await tick();
  assert.equal(page.fileLoads.at(-1).query.state, 'waiting-iam');
  assert.equal(fx.processes.length, 0);
  assert.equal(existsSync(markerPath), false);
  credentialPending = false;
  retry();
  await tick();
  assert.equal(inputs.length, 3);
  assert.equal(fx.processes.length, 1);
  assert.equal(existsSync(markerPath), true);
  assert.equal(page.loads.length, 1);
});

test('a deferred upgrade invalidates the old first-run marker before changing packages', async (t) => {
  const markerPath = join(temp(t), 'first-run.json');
  const profile = 'heluo-desktop';
  const old = world(t, { profile, markerPath });
  assert.equal((await old.shell.outcome).started, true);
  const newer = world(t, {
    profile, markerPath, version: '1.2.4',
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host', 'defer-iam-discovery'],
      FOUNDATION_CONTRACT_VERSION: 1,
      DEFAULT_HOST_VERSION: '0.2.2-rc.5',
      async runInit() {
        assert.equal(existsSync(markerPath), false, 'an interrupted replacement cannot reuse the old completion marker');
        return { code: 0, result: {
          ok: true, profile, status: 'installed', clientSecret: 'pending-discovery',
          iamDiscovery: { code: 'IAM_DISCOVERY_FAILED' },
          artifact: { identity: 'confirmed' }, verified: { foundation: true, dumpConfig: true, profileAligned: true },
          forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' },
        } };
      },
    }),
  });
  assert.deepEqual(await newer.shell.outcome, { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true });
  const restored = world(t, { profile, markerPath, assets: old.pkg.directory });
  assert.equal((await restored.shell.outcome).started, true);
  assert.equal(restored.installs.length, 1, 'the old delivery must reconcile the installed profile again');
});

test('a desktop without a tray can finish setup in the original window after delivery files arrive', async (t) => {
  const assets = join(temp(t), 'adjacent-package');
  const fx = world(t, { candidates: [assets], electron: { tray: false } });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'ASSETS_NOT_FOUND', retryable: true });
  const [window] = fx.windows;
  const page = window.page.webContents;
  const { path, query } = page.fileLoads.at(-1);
  assert.equal(query.action, 'retry-setup');
  assert.equal(query.tray, '0');
  employeePackage(assets);
  const url = pathToFileURL(path);
  url.search = new URLSearchParams(query).toString();
  url.hash = '#heluo-retry';
  page.own['did-navigate-in-page']({}, url.href, true);
  await tick();
  assert.deepEqual(fx.windows, [window]);
  assert.deepEqual(page.loads, [LAUNCH]);
  assert.equal(fx.installs.length, 1);
  assert.deepEqual(fx.messages, []);
});

test('a package whose first run is done is not installed again; a changed one is', async (t) => {
  const first = world(t);
  assert.equal((await first.shell.outcome).started, true);
  assert.equal(first.installs.length, 1);
  // The installer consumed the secret file, so the package is no longer whole.
  assert.equal(existsSync(join(first.pkg.directory, SECRET)), false);

  const second = world(t, { assets: first.pkg.directory, markerPath: join(first.root, 'userData', 'first-run.json') });
  assert.equal((await second.shell.outcome).started, true);
  assert.equal(second.installs.length, 0, 'a done first run is not repeated');
  assert.equal(second.messages.length, 0);
  assert.equal(second.processes.length, 1);

  const third = world(t, { version: '1.2.4', markerPath: join(first.root, 'userData', 'first-run.json') });
  assert.equal((await third.shell.outcome).started, true);
  assert.equal(third.installs.length, 1, 'another package is installed');
});

test('an initialized workspace verifies the package once for presentation and transport policy', async (t) => {
  const first = world(t, { iamDisplayName: '示例认证平台' });
  assert.equal((await first.shell.outcome).started, true);
  const tarball = join(first.pkg.directory, TARBALL);
  const originalRead = readFileSync;
  let tarballReads = 0;
  const read = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === tarball) tarballReads++;
    return originalRead(file, ...args);
  });
  syncBuiltinESMExports();

  try {
    const restored = world(t, { assets: first.pkg.directory, markerPath: join(first.root, 'userData', 'first-run.json') });
    assert.equal((await restored.shell.outcome).started, true);
    assert.equal(restored.installs.length, 0);
    assert.equal(tarballReads, 1, 'the declared archive is hashed once during policy discovery');
  } finally {
    read.mock.restore();
    syncBuiltinESMExports();
  }
});

test('reinstalling the same desktop delivery removes its consumed plaintext without replaying provisioning', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'));
  const markerPath = join(root, 'first-run.json');
  const secretPath = join(pkg.directory, SECRET);
  const original = readFileSync(secretPath);
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  let credentialPresent = false;
  let credentialStoreUsesDefaults = true;
  const scopeDigest = 'a'.repeat(64);
  const options = {
    assets: pkg.directory, markerPath, profile: 'heluo-desktop', profileDir,
    verifyWorkspace: async () => ({ foundation: true, credentialStoreUsesDefaults }),
    scriptExec: async (args, input) => {
      assert.deepEqual(args.slice(1), ['--verify-delivery-client-secret', 'fixture-secret', scopeDigest]);
      return { code: credentialPresent && input.env?.HELUO_FORGE_STORE_DIRECTORY === ''
        && input.env?.HELUO_FORGE_KEYCHAIN_SERVICE === 'heluo-forge'
        && input.env?.HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX === 'iam' ? 0 : 4 };
    },
  };
  const first = world(t, { ...options, installer: async () => {
    pkg.consumeSecret();
    return { code: 0, result: { ok: true, status: 'installed', clientSecret: 'provisioned', clientSecretScopeDigest: scopeDigest } };
  } });
  assert.equal((await first.shell.outcome).started, true);
  const proof = readFirstRunMarker(markerPath);

  writeFileSync(secretPath, original);
  const noCredential = world(t, { ...options, loadInstaller: () => assert.fail('no implicit provisioning') });
  assert.equal((await noCredential.shell.outcome).started, true);
  assert.deepEqual(readFileSync(secretPath), original, 'retain the delivered key while the stored binding is unknown');

  credentialPresent = true;
  credentialStoreUsesDefaults = false;
  const custom = world(t, { ...options, scriptExec: () => assert.fail('do not check the user default for a custom Host store') });
  assert.equal((await custom.shell.outcome).started, true);
  assert.deepEqual(readFileSync(secretPath), original);

  credentialStoreUsesDefaults = true;
  const reinstalled = world(t, { ...options, loadInstaller: () => assert.fail('no provisioning replay') });
  assert.equal((await reinstalled.shell.outcome).started, true);
  assert.equal(existsSync(secretPath), false);
  assert.deepEqual(readFirstRunMarker(markerPath), proof);

  writeFirstRunMarker(markerPath, { manifestDigest: proof.manifestDigest, profile: proof.profile });
  writeFileSync(secretPath, original);
  const legacy = world(t, { ...options, loadInstaller: () => assert.fail('no provisioning replay for a legacy marker') });
  assert.equal((await legacy.shell.outcome).started, true);
  assert.deepEqual(readFileSync(secretPath), original, 'no deletion without consumption evidence');
});

test('desktop delivery preflight fails before an embedded runtime upgrade archives the old profile', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'));
  const markerPath = join(root, 'first-run.json');
  const profile = 'heluo-desktop';
  const profileDir = join(root, 'profiles', profile);
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'settings.json'), 'original settings');
  const marker = writeFirstRunMarker(markerPath, {
    manifestDigest: sha256Of(readFileSync(join(pkg.directory, 'employee-manifest.json'))), profile, dshVersion: '0.2.1',
  });
  const fx = world(t, {
    assets: pkg.directory, markerPath, profile, profileDir, dshVersion: '0.2.2',
    preflightDesktopDelivery: (installer, directory) => installer.preflightDesktopDelivery(directory),
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host'],
      preflightDesktopDelivery: () => { throw new ShellError('IAM_SECRET_DELIVERY_NOT_WRITABLE', 'delivery is read-only'); },
      runInit: () => assert.fail('no profile write'),
    }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'IAM_SECRET_DELIVERY_NOT_WRITABLE', retryable: true });
  assert.equal(readFileSync(join(profileDir, 'settings.json'), 'utf8'), 'original settings');
  assert.deepEqual(readFirstRunMarker(markerPath), marker);
  assert.deepEqual(readdirSync(dirname(profileDir)), [profile]);
});

test('first-run completion and retryable failure respect a window left in the background', async (t) => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const state of ['closed', 'minimized', 'background']) {
      const began = Promise.withResolvers();
      const finish = Promise.withResolvers();
      const fx = world(t, {
        electron: { platform },
        installer: () => {
          began.resolve();
          return finish.promise;
        },
      });
      await began.promise;
      await tick();
      const [window] = fx.windows;
      const page = window.page.webContents;
      assert.equal(window.visible, true, platform);
      assert.equal(window.shows, 1);
      if (state === 'closed') assert.equal(window.close().prevented, true);
      if (state === 'minimized') window.minimize();
      window.focused = false;
      const focusCount = page.focusCount;
      const blocked = state === 'background';
      finish.resolve(blocked
        ? { code: 1, result: { ok: false, error: { code: 'IAM_DISCOVERY_FAILED', message: 'offline' } } }
        : { code: 0, result: { ok: true, status: 'installed' } });
      assert.equal((await fx.shell.outcome).started, !blocked);
      await tick();
      assert.equal(window.shows, 1, platform + ' ' + state);
      assert.equal(page.focusCount, focusCount);
      assert.equal(window.visible, state !== 'closed');
      assert.equal(window.isMinimized(), state === 'minimized');
      assert.deepEqual(fx.messages, []);
      if (blocked) assert.equal(page.fileLoads.at(-1).query.action, 'retry-setup');
      else assert.deepEqual(page.loads, [LAUNCH]);

      fx.trays[0].menu.find(({ label }) => label === '显示窗口').click();
      assert.equal(window.visible, true);
      assert.equal(window.isMinimized(), false);
      assert.equal(window.isFocused(), true);
    }
  }
});

test('desktop CLI with a manual path stays quiet until the user requests and copies a command', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const paths = [
    ['darwin', "/fixture/mac/team's bin/heluo-forge", "'/fixture/mac/team'\\''s bin/heluo-forge' --version", '终端'],
    ['linux', "/fixture/linux/team's bin/heluo-forge", "'/fixture/linux/team'\\''s bin/heluo-forge' --version", '终端'],
    ['win32', "C:\\Program Files\\team's 小原’s bin\\heluo-forge.cmd", "& 'C:\\Program Files\\team''s 小原’’s bin\\heluo-forge.cmd' --version", 'PowerShell'],
  ];
  for (const [platform, commandPath, command, terminal] of paths) {
    const cli = { status: 'path-manual', session: 'desktop', commandPath };
    const fx = world(t, {
      electron: { platform },
      assets: pkg.directory,
      profile: 'heluo-desktop',
      profileDir,
      cliNode: join(root, 'app', 'resources', 'node'),
      loadInstaller: async () => ({
        CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
        runInit: async () => ({ code: 0, result: { ok: true, status: 'installed', cli } }),
        repairCli: async () => cli,
      }),
    });

    assert.equal((await fx.shell.outcome).started, true);
    assert.deepEqual(fx.messages, []);
    assert.deepEqual(fx.copies, []);
    const action = fx.trays[0].menu.find(({ label }) => label === '修复命令行工具（需用完整命令）');
    assert.equal(action?.enabled, true);
    fx.answerNext(1, 0);
    action.click();
    await tick();
    assert.deepEqual(fx.copies, [], 'closing the dialog leaves the clipboard alone');
    assert.deepEqual(fx.messages[0].buttons, ['复制命令', '关闭']);
    assert.equal(fx.messages[0].detail, '请点「复制命令」，再打开' + terminal + '粘贴运行。');
    assert.equal(fx.messages[0].detail.includes(commandPath), false);

    action.click();
    await tick();
    assert.deepEqual(fx.copies, [command]);
  }
});

test('desktop CLI failures stay quiet during startup and manual repair still reports its result', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const markerPath = join(root, 'first-run.json');
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  const cliNode = join(root, 'app', 'resources', 'node');
  const cli = { assetsRoot: pkg.directory, node: cliNode, session: 'desktop' };
  const diagnosticLog = join(root, 'first-run.log');
  mkdirSync(profileDir, { recursive: true });
  const options = { assets: pkg.directory, markerPath, diagnosticLog, profile: 'heluo-desktop', profileDir, cliNode };
  const calls = [];
  let failRepair = false;
  const installer = {
    CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
    runInit: async (input) => {
      calls.push({ action: 'install', input });
      pkg.consumeSecret();
      return { code: 0, result: { ok: true, status: 'installed', cli: { status: 'unavailable', code: 'IAM_CLI_TARGET_UNAVAILABLE' } } };
    },
    repairCli: async (input) => {
      calls.push({ action: 'repair', input });
      if (failRepair) throw Object.assign(new Error('do not echo the underlying value'), { code: 'IAM_CLI_TARGET_UNAVAILABLE' });
      return { status: 'registered', session: 'desktop', commandPath: join(root, 'bin', 'heluo-forge') };
    },
  };
  const first = world(t, { ...options, loadInstaller: async () => installer });
  assert.equal((await first.shell.outcome).started, true);
  assert.deepEqual(calls.map(({ action }) => action), ['install']);
  assert.deepEqual(calls[0].input.cli, cli);
  assert.equal(calls[0].input.desktopArchiveDigest, sha256Of(readFileSync(join(pkg.directory, 'employee-manifest.json'))));
  assert.equal(readFirstRunMarker(markerPath).profile, 'heluo-desktop');
  assert.equal(existsSync(join(pkg.directory, SECRET)), false);

  failRepair = true;
  const relativeHome = relative(process.cwd(), root);
  const repairEnv = { PATH: '/usr/bin', DSH_HOME: relativeHome };
  const second = world(t, {
    ...options,
    resolveEnv: async () => repairEnv,
    resolveProfileDir: (env) => join(env.DSH_HOME, 'profiles', 'heluo-desktop'),
    loadInstaller: async () => installer,
  });
  assert.equal((await second.shell.outcome).started, true);
  assert.deepEqual(calls.map(({ action }) => action), ['install', 'repair']);
  assert.deepEqual(calls[1].input, { ...cli, profileDir, env: repairEnv });
  assert.deepEqual({ firstLaunch: first.messages.length, nextLaunch: second.messages.length }, { firstLaunch: 0, nextLaunch: 0 });
  const diagnostic = readFileSync(diagnosticLog, 'utf8');
  assert.match(diagnostic, /IAM_CLI_TARGET_UNAVAILABLE/);
  assert.doesNotMatch(diagnostic, /do not echo the underlying value/);
  const action = second.trays[0].menu.find(({ label }) => label === '修复命令行工具（暂不可用）');
  assert.equal(action?.enabled, true);
  action.click();
  await tick();
  assert.equal(second.messages.length, 1);
  assert.equal(second.messages[0].message, '这次没能修好命令行工具');
  assert.match(second.messages[0].detail, /小原 Work 可以照常使用/);
  assert.doesNotMatch(second.messages[0].detail, /IAM_CLI_TARGET_UNAVAILABLE/);

  failRepair = false;
  second.trays[0].menu.find(({ label }) => label === action.label).click();
  await tick();
  assert.equal(second.messages.length, 2);
  assert.deepEqual(calls.map(({ action }) => action), ['install', 'repair', 'repair', 'repair']);
  assert.equal(second.messages[1].message, '命令行工具可以用了');
  assert.match(second.messages[1].detail, /heluo-forge --version/);
  assert.ok(second.trays[0].menu.some(({ label }) => label === '修复命令行工具'));
  assert.equal(second.processes.length, 1);

  writeFileSync(join(pkg.directory, 'installer', 'cli-registration.mjs'), 'tampered helper');
  const tampered = world(t, { ...options, loadInstaller: async () => assert.fail('tampered installer assets must not be loaded') });
  assert.equal((await tampered.shell.outcome).started, true);
  assert.equal(tampered.messages.length, 0);
  assert.match(readFileSync(diagnosticLog, 'utf8'), /ASSETS_INVALID/);
  assert.equal(calls.length, 4);
});

test('a desktop without a tray can repair and copy the CLI command from Help without a startup dialog', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const cli = { status: 'registered', session: 'desktop', commandPath: join(root, 'tools', 'heluo-forge') };
  const fx = world(t, {
    electron: { tray: false },
    assets: pkg.directory,
    profile: 'heluo-desktop',
    profileDir,
    cliNode: join(root, 'resources', 'node'),
    loginPathVerified: () => false,
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
      // An older bundled installer may return registered despite the failed login probe.
      runInit: async (input) => {
        assert.equal(input.cli.loginPathVerified, false);
        return { code: 0, result: { ok: true, status: 'installed', cli } };
      },
      repairCli: async (input) => {
        assert.equal(input.loginPathVerified, false);
        return cli;
      },
    }),
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.deepEqual(fx.messages, []);
  assert.deepEqual(fx.trays, []);
  const help = fx.windows[0].menu?.find(({ label }) => label === '帮助');
  const repair = help?.submenu.find(({ label }) => label === '修复命令行工具（需用完整命令）');
  assert.equal(repair?.enabled, true);
  fx.answerNext(0);
  repair.click();
  await tick();
  assert.deepEqual(fx.copies, ["'" + cli.commandPath + "' --version"]);
});

test('the verified login PATH reaches only an installer that advertises the field', async (t) => {
  const loginPath = '/opt/homebrew/bin:/usr/local/bin';
  for (const advertised of [true, false]) await t.test(advertised ? 'advertised' : 'not advertised', async (t) => {
    const root = temp(t);
    const pkg = employeePackage(join(root, 'assets'), { cli: true });
    const profileDir = join(root, 'profiles', 'heluo-desktop');
    mkdirSync(profileDir, { recursive: true });
    const cli = { status: 'registered', session: 'desktop', commandPath: join(root, 'tools', 'heluo-forge') };
    const seen = [];
    const fx = world(t, {
      assets: pkg.directory,
      profile: 'heluo-desktop',
      profileDir,
      cliNode: join(root, 'resources', 'node'),
      loginPathVerified: () => true,
      loginPath: () => loginPath,
      loadInstaller: async () => ({
        CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', ...(advertised ? ['login-path'] : [])],
        runInit: async (input) => {
          seen.push(input.cli);
          return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed', cli } };
        },
      }),
    });
    assert.equal((await fx.shell.outcome).started, true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].loginPath, advertised ? loginPath : undefined);
  });
});

test('a failed first run keeps the window on the status page with a tray retry, and no dialog', async (t) => {
  const fx = world(t, {
    installer: async () => ({ code: 1, lines: [], warnings: [], result: { ok: false, error: { code: 'IAM_CLIENT_SECRET_PROVISION_FAILED', message: 'init: 调用 dsh 失败（/a/host/path）' } } }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  assert.equal(fx.processes.length, 0);
  assert.equal(fx.windows.length, 1, 'the interface exists from the first moment');
  const [window] = fx.windows;
  assert.equal(window.page.webContents.loads.length, 0, 'no workspace address without a completed setup');
  assert.ok(window.page.webContents.fileLoads.length >= 2, 'initializing, then the failure state');
  assert.equal(window.page.webContents.fileLoads[0].query.state, 'initializing');
  const contents = window.page.webContents;
  const session = fx.session.defaultSession;
  const permission = 'clipboard-sanitized-write';
  const mainFrame = { requestingUrl: contents.getURL(), isMainFrame: true };
  assertPermission(session, contents, permission, mainFrame, true, 'shell status page with query');
  assertPermission(session, contents, permission, { ...mainFrame, requestingUrl: pathToFileURL(resolve('/brand/update.html')).href }, false, 'different local file');
  assertPermission(session, contents, permission, { ...mainFrame, requestingUrl: LAUNCH }, false, 'workbench while on status');
  assertPermission(session, contents, 'clipboard-read', mainFrame, false, 'read from status page');
  // The page names the installer's code and repeats its reason: one text for every cause said nothing about which one stopped the run.
  assert.deepEqual({ ...window.page.webContents.fileLoads.at(-1).query }, {
    platform: 'linux',
    state: 'failed',
    code: 'FIRST_RUN_FAILED',
    action: 'retry-setup',
    installer: 'IAM_CLIENT_SECRET_PROVISION_FAILED',
    reason: 'init: 调用 dsh 失败（/a/host/path）',
    remedy: guidanceFor('FIRST_RUN_FAILED'),
  });
  assert.equal(fx.messages.length, 0, 'no modal dialog for a retryable state');
  assert.equal(fx.log.includes('quit'), false, 'the app stays alive for the retry');
  assert.ok(fx.trays[0].menu.some((item) => item.label === '重试企业配置'));
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), false, 'no record without success');
});

/** An installer that stopped with a verdict of its own: code, reason, remedy, and what it printed. */
const stoppedInstaller = async () => ({
  code: 1,
  lines: ['企业插件初始化', 'profile：web', '命令：dsh plugin --profile web add /packages/enterprise.tgz'],
  warnings: ['warn: 一条警告'],
  result: {
    ok: false,
    error: { code: 'IAM_DISCOVERY_FAILED', message: 'init: 读取 IAM Discovery 失败（fetch failed）：https://idp.corp.example/x', next: '确认这台机器能访问企业 IAM 后重试；密钥文件仍保留。' },
  },
});

test('a failed first run is written to the log whole: the installer\'s code, reason, remedy, output and warnings', async (t) => {
  const root = temp(t);
  const log = join(root, 'userData', 'logs', 'first-run.log');
  const at = new Date('2026-11-25T12:00:00.000Z');
  const fx = world(t, { installer: stoppedInstaller, diagnosticLog: log, now: () => at });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const entry = readFileSync(log, 'utf8');
  assert.match(entry, /^=== 2026-11-25T12:00:00\.000Z 企业配置初始化：失败 ===$/mu);
  assert.match(entry, /^错误码：FIRST_RUN_FAILED（安装器 IAM_DISCOVERY_FAILED）$/mu);
  assert.match(entry, /^原因：init: 读取 IAM Discovery 失败（fetch failed）：https:\/\/idp\.corp\.example\/x$/mu);
  assert.match(entry, /^处理：确认这台机器能访问企业 IAM 后重试；密钥文件仍保留。$/mu);
  // The whole account, in the order it was printed: the page shows a bounded line, the log does not cut.
  assert.match(entry, /^回显：\n  企业插件初始化\n  profile：web\n  命令：dsh plugin --profile web add \/packages\/enterprise\.tgz$/mu);
  assert.match(entry, /^警告：\n  warn: 一条警告$/mu);
  // The installer's remedy is shown in its own words, and the page names the log.
  const query = { ...fx.windows[0].page.webContents.fileLoads.at(-1).query };
  assert.equal(query.installer, 'IAM_DISCOVERY_FAILED');
  assert.equal(query.remedy, '确认这台机器能访问企业 IAM 后重试；密钥文件仍保留。');
  assert.equal(query.log, log);
});

test('a completed first run is written to the log with the installer\'s conclusion', async (t) => {
  const root = temp(t);
  const log = join(root, 'logs', 'first-run.log');
  const at = new Date('2026-11-25T12:30:00.000Z');
  const fx = world(t, {
    diagnosticLog: log,
    now: () => at,
    installer: async () => ({ code: 0, lines: ['状态：已安装同版本 1.2.3-corp.1，本次不写入', '核验：L1 退出码 0'], warnings: [], result: { ok: true, status: 'already-installed' } }),
  });
  assert.equal((await fx.shell.outcome).started, true);
  const entry = readFileSync(log, 'utf8');
  assert.match(entry, /^=== 2026-11-25T12:30:00\.000Z 企业配置初始化：完成 ===\n安装器结论：already-installed（退出码 0）\n回显：\n  状态：已安装同版本 1\.2\.3-corp\.1，本次不写入\n  核验：L1 退出码 0$/mu);
  // A workspace that started shows no failure, so the page never carries the log's path.
  assert.equal(fx.windows[0].page.webContents.fileLoads.some((load) => load.query.log !== undefined), false);
});

test('a retry appends to the same log; a log that cannot be written is not a failure of the application', async (t) => {
  const root = temp(t);
  const log = join(root, 'logs', 'first-run.log');
  let attempts = 0;
  const fx = world(t, {
    diagnosticLog: log,
    // Stops twice with different causes, then completes.
    installer: async () => {
      attempts += 1;
      if (attempts === 1) return stoppedInstaller();
      if (attempts === 2) {
        return { code: 1, lines: [], warnings: [], result: { ok: false, error: { code: 'PNPM_REQUIRED', message: 'init: 找不到 pnpm', next: '先安装 Node.js LTS。' } } };
      }
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    },
  });
  assert.equal((await fx.shell.outcome).retryable, true);
  const [window] = fx.windows;
  // Resolves once the interface shows what the latest attempt came to.
  const settled = (done) => new Promise((resolve, reject) => {
    const deadline = setTimeout(() => { clearInterval(timer); reject(new Error('the retry never settled')); }, 5_000);
    const timer = setInterval(() => {
      if (!done()) return;
      clearInterval(timer);
      clearTimeout(deadline);
      resolve();
    }, 5);
    timer.unref?.();
    deadline.unref?.();
  });
  fx.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  await settled(() => window.page.webContents.fileLoads.at(-1)?.query.installer === 'PNPM_REQUIRED');
  fx.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  await settled(() => window.page.webContents.loads.length === 1 && fx.processes.length === 1);
  await new Promise((resolve) => setImmediate(resolve));
  const entries = readFileSync(log, 'utf8').split('\n=== ').filter(Boolean);
  assert.equal(entries.length, 3, 'one entry per attempt, the failed ones and the completed one');
  assert.match(entries[0], /企业配置初始化：失败/);
  assert.match(entries[1], /^2026[^\n]*\n错误码：FIRST_RUN_FAILED（安装器 PNPM_REQUIRED）\n原因：init: 找不到 pnpm\n处理：先安装 Node\.js LTS。$/mu);
  assert.match(entries[2], /企业配置初始化：完成/);

  // A path that cannot be created (a file sits where the directory would be): the shell carries on regardless.
  const blocked = join(root, 'not-a-directory');
  writeFileSync(blocked, 'occupied');
  const silent = world(t, { installer: stoppedInstaller, diagnosticLog: join(blocked, 'logs', 'first-run.log') });
  assert.deepEqual(await silent.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  assert.equal(silent.windows[0].page.webContents.fileLoads.at(-1).query.reason, 'init: 读取 IAM Discovery 失败（fetch failed）：https://idp.corp.example/x');
});

test('a service that does not come up is written to the log with what it printed, as a start that failed', async (t) => {
  const root = temp(t);
  const at = new Date('2026-11-26T13:19:19.190Z');
  // The deadline is short here; the wait for the killed process's output ends with its pipes.
  const stuck = stuckProfile({ stderr: ['dsh: warning: 1 entry did not activate\n', `web-app (web-runtime): Error: could not reach ${LAUNCH}\n`] });
  const timedOut = world(t, { diagnosticLog: join(root, 'timeout.log'), now: () => at, runtimeOptions: { startTimeoutMs: 30 }, spawnProfile: () => stuck.handle });
  assert.deepEqual(await timedOut.shell.outcome, { started: false, code: 'START_TIMEOUT', retryable: true });
  assert.deepEqual(stuck.kills, ['SIGKILL']);
  const entry = readFileSync(join(root, 'timeout.log'), 'utf8');
  // The setup that completed is still recorded. The start that failed after it is its own entry,
  // with what the service printed: the log alone carries it, never the page.
  assert.match(entry, /^=== 2026-11-26T13:19:19\.190Z 企业配置初始化：完成 ===\n安装器结论：installed（退出码 0）\n/u);
  assert.equal(
    entry.slice(entry.indexOf('\n=== ', 1) + 1),
    [
      '=== 2026-11-26T13:19:19.190Z 应用未能启动 ===',
      '错误码：START_TIMEOUT',
      '说明：the web profile did not announce its address within 30 ms',
      // The shell killed it, and says so.
      '退出信号：SIGKILL',
      '本机服务标准错误（尾部）：',
      '  dsh: warning: 1 entry did not activate',
      '  web-app (web-runtime): Error: could not reach http://127.0.0.1:43210/?…',
      '',
    ].join('\n'),
  );
  assert.equal(entry.includes(TOKEN), false);
  assert.equal(entry.includes('企业配置初始化：失败'), false, 'the setup did not fail: the start after it did');
  assert.deepEqual(
    { ...timedOut.windows[0].page.webContents.fileLoads.at(-1).query },
    { platform: 'linux', state: 'failed', code: 'START_TIMEOUT', action: 'retry-workspace', remedy: guidanceFor('START_TIMEOUT'), log: join(root, 'timeout.log') },
  );
  assert.equal(timedOut.messages.length, 0, 'no dialog: the app stays for a retry');
  assert.equal(timedOut.log.includes('quit'), false);

  // A process that exits before it is ready: how it ended is recorded with what it wrote.
  const profile = stuckProfile({ stderr: ['dsh: startup failed: 1 required plugins did not activate\n'] });
  const exited = world(t, { diagnosticLog: join(root, 'exit.log'), now: () => at, spawnProfile: () => profile.handle });
  profile.exit({ code: 1, signal: null });
  assert.deepEqual(await exited.shell.outcome, { started: false, code: 'EXITED_BEFORE_READY', retryable: true });
  assert.match(
    readFileSync(join(root, 'exit.log'), 'utf8'),
    /^=== 2026-11-26T13:19:19\.190Z 企业配置初始化：完成 ===\n.*\n=== 2026-11-26T13:19:19\.190Z 应用未能启动 ===\n错误码：EXITED_BEFORE_READY\n说明：the web profile exited \(code 1\)\n退出码：1\n本机服务标准错误（尾部）：\n  dsh: startup failed: 1 required plugins did not activate\n$/su,
  );
});

test('a service whose page cannot be loaded is reported with what it printed', async (t) => {
  const root = temp(t);
  const log = join(root, 'report.log');
  const profile = stuckProfile({ stdout: [`dsh web: ${LAUNCH}\n`], stderr: ['Error: the frontend dist is gone\n'] });
  const fx = world(t, { electron: { loadFails: 'ERR_FAILED' }, failureStopWaitMs: 10, diagnosticLog: log, spawnProfile: () => profile.handle });
  assert.equal((await fx.shell.outcome).started, true);
  // Resolves once the failure is reported and the app has left.
  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => { clearInterval(timer); reject(new Error('the failure was never reported')); }, 5_000);
    const timer = setInterval(() => {
      if (fx.log.at(-1) !== 'quit') return;
      clearInterval(timer);
      clearTimeout(deadline);
      resolve();
    }, 5);
  });
  // A service that is up has not ended and has no failure of its own: only what it printed is added,
  // and the address it announced is repeated without its token.
  const entry = readFileSync(log, 'utf8');
  assert.match(entry, /=== [^\n]+ 应用未能启动 ===\n错误码：EXITED\n说明：\n本机服务标准错误（尾部）：\n  Error: the frontend dist is gone\n本机服务标准输出（尾部）：\n  dsh web: http:\/\/127\.0\.0\.1:43210\/?\?…\n$/u); // the address, its query replaced
  assert.equal(entry.includes(TOKEN), false);
});

test('a refused employee package and a failure that ends the application are written to the log too', async (t) => {
  const root = temp(t);
  const log = join(root, 'logs', 'first-run.log');
  const probe = t.mock.fn(async () => {});
  const tampered = world(t, { diagnosticLog: log, probeIam: probe });
  writeFileSync(join(tampered.pkg.directory, 'enterprise-plugin/client-secret.json'), JSON.stringify({
    discoveryUrl: 'https://idp.corp.example/.well-known/openid-configuration',
  }));
  writeFileSync(join(tampered.pkg.directory, TARBALL), 'changed');
  assert.deepEqual(await tampered.shell.outcome, { started: false, code: 'ASSETS_INVALID', retryable: true });
  // No installer ran: the entry is the shell's own account, with what was wrong in the package.
  const refused = readFileSync(log, 'utf8');
  assert.match(refused, /^=== [^\n]+ 企业配置初始化：失败 ===\n错误码：ASSETS_INVALID\n说明：the employee package is not intact\n问题：\n  .+does not match its digest$/mu);
  assert.equal(refused.includes('安装器'), false);
  // The page has no installer verdict to show: the shell's guidance for the code stands in.
  const page = tampered.windows[0].page.webContents;
  const { path, query } = page.fileLoads.at(-1);
  assert.deepEqual({ ...query }, { platform: 'linux', state: 'failed', code: 'ASSETS_INVALID', action: 'retry-setup', remedy: guidanceFor('ASSETS_INVALID'), log });
  const statusUrl = pathToFileURL(resolve(path));
  statusUrl.search = new URLSearchParams(query).toString();
  statusUrl.hash = '#heluo-diagnose';
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  assert.equal(probe.mock.callCount(), 0);

  const fatal = world(t, { diagnosticLog: join(root, 'fatal.log'), preflight: () => { throw Object.assign(new Error('the embedded runtime entry is missing'), { code: 'EMBEDDED_RUNTIME_MISSING' }); } });
  assert.deepEqual(await fatal.shell.outcome, { started: false, code: 'EMBEDDED_RUNTIME_MISSING' });
  assert.match(readFileSync(join(root, 'fatal.log'), 'utf8'), /^=== [^\n]+ 应用未能启动 ===\n错误码：EMBEDDED_RUNTIME_MISSING\n说明：the embedded runtime entry is missing\n$/u);
});

test('without a package, with a broken one, or with a forbidden bind address, nothing starts', async (t) => {
  const tampered = world(t);
  writeFileSync(join(tampered.pkg.directory, TARBALL), 'changed');
  assert.deepEqual(await tampered.shell.outcome, { started: false, code: 'ASSETS_INVALID', retryable: true });
  assert.equal(tampered.processes.length, 0);
  assert.equal(tampered.messages.length, 0, 'a retryable state is shown in the window, not a dialog');
  // No installer ran, so the shell's guidance for the code is what the page says to do.
  assert.deepEqual({ ...tampered.windows[0].page.webContents.fileLoads.at(-1).query }, { platform: 'linux', state: 'failed', code: 'ASSETS_INVALID', action: 'retry-setup', remedy: guidanceFor('ASSETS_INVALID') });

  const none = world(t, { candidates: [join(temp(t), 'absent')] });
  assert.deepEqual(await none.shell.outcome, { started: false, code: 'ASSETS_NOT_FOUND', retryable: true });
  assert.equal(none.installs.length, 0);
  assert.ok(none.windows[0].page.webContents.fileLoads.at(-1).query.code === 'ASSETS_NOT_FOUND');

  const elsewhere = world(t, { bindHost: '0.0.0.0' });
  assert.deepEqual(await elsewhere.shell.outcome, { started: false, code: 'BIND_HOST_REJECTED' });
  assert.equal(elsewhere.installs.length, 0);
});

test('a broken package that comes first is reported; the shell does not quietly take another', async (t) => {
  const intact = employeePackage(join(temp(t), 'intact'));
  const broken = employeePackage(join(temp(t), 'broken'));
  writeFileSync(join(broken.directory, TARBALL), 'changed');
  const fx = world(t, { candidates: [broken.directory, intact.directory] });
  // Taking the intact one would leave the record of the first run pointing at
  // a package other than the first, and the next start would not agree with it.
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'ASSETS_INVALID', retryable: true });
  assert.equal(fx.installs.length, 0);
  assert.equal(fx.processes.length, 0);
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), false);
});

test('a lost record of the first run costs one more installer run, not a start that never succeeds', async (t) => {
  const markerPath = join(temp(t), 'userData', 'first-run.json');
  const pkg = employeePackage(join(temp(t), 'assets'));
  const first = world(t, { assets: pkg.directory, candidates: [pkg.directory], markerPath });
  assert.equal((await first.shell.outcome).started, true);
  assert.equal(first.installs.length, 1);
  pkg.consumeSecret();
  // The record did not survive (a crash between the installer and the record);
  // the package is already consumed.
  rmSync(markerPath);
  const again = world(t, { assets: pkg.directory, candidates: [pkg.directory], markerPath });
  assert.equal((await again.shell.outcome).started, true);
  assert.equal(again.installs.length, 1, 'the installer runs once more; it is idempotent');
  assert.equal(again.messages.length, 0);
  const settled = world(t, { assets: pkg.directory, candidates: [pkg.directory], markerPath });
  assert.equal((await settled.shell.outcome).started, true);
  assert.equal(settled.installs.length, 0);
});

test('a missing embedded runtime is said before anything is touched', async (t) => {
  const fx = world(t, {
    preflight: () => {
      throw new ShellError('EMBEDDED_RUNTIME_MISSING', 'the embedded runtime entry is missing');
    },
  });
  // Nothing that needs the runtime is attempted: not the installer, not the service.
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'EMBEDDED_RUNTIME_MISSING' });
  assert.equal(fx.installs.length, 0);
  assert.equal(fx.processes.length, 0);
  assert.equal(fx.messages[0].message, '小原 Work 没能打开');
  assert.equal(fx.messages[0].detail, '请用完整的小原 Work 安装包重新安装。');
  assert.deepEqual(fx.messages[0].buttons, ['关闭']);
});

test('a failure whose code has no guidance is still shown, and the app still leaves', async (t) => {
  const fx = world(t, {
    preflight: () => {
      throw Object.assign(new Error('something not anticipated'), { code: 'SOMETHING_UNEXPECTED' });
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'SOMETHING_UNEXPECTED' });
  assert.equal(fx.messages[0].message, '小原 Work 没能打开');
  assert.match(fx.messages[0].detail, /重新打开小原 Work/);
  assert.doesNotMatch(JSON.stringify(fx.messages[0]), /SOMETHING_UNEXPECTED/);
  assert.match(toldOf(fx, 'app.fatal').join('\n'), /SOMETHING_UNEXPECTED/);
  assert.equal(fx.log.at(-1), 'quit');
});

test('fatal startup offers the existing log folder even before a window or tray exists', async (t) => {
  const directory = temp(t);
  const fx = world(t, {
    log: recordingLog({ directory }),
    preflight: () => { throw new ShellError('EMBEDDED_RUNTIME_MISSING', 'synthetic prerequisite failure'); },
  });
  fx.answerNext(1);
  assert.equal((await fx.shell.outcome).started, false);
  assert.deepEqual(fx.windows, []);
  assert.deepEqual(fx.trays, []);
  assert.deepEqual(fx.messages[0].buttons, ['关闭', '打开日志文件夹']);
  assert.deepEqual(fx.opened, [directory]);
  assert.equal(fx.log.at(-1), 'quit');
});

test('a service that will not stop does not keep a failure from being shown', async (t) => {
  const fx = world(t, { electron: { loadFails: 'ERR_CONNECTION_REFUSED' }, failureStopWaitMs: 10 });
  assert.equal((await fx.shell.outcome).started, true);
  // The page could not be loaded: a failure of the service, reported like one.
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(fx.messages.length, 1);
  assert.equal(fx.messages[0].message, '小原 Work 没能打开');
  assert.match(fx.messages[0].detail, /重新打开小原 Work/);
  assert.match(toldOf(fx, 'app.fatal').join('\n'), /EXITED/);
  assert.equal(fx.windows[0].page.webContents.fileLoads.some(({ query }) => query.action === 'retry-workspace'), false);
  assert.equal(fx.trays[0].menu.some((item) => item.label === '重新启动工作台'), false);
  // The service was asked to leave, never answered, and was not waited for beyond the limit.
  assert.deepEqual(fx.processes[0].kills, ['SIGTERM']);
  assert.equal(fx.log.at(-1), 'quit');
});

test('a disconnected first page on daily startup offers in-place retry only after the old runtime exits', async (t) => {
  const done = world(t);
  await done.shell.outcome;
  const firstPage = Promise.withResolvers();
  const old = stuckProfile({ stdout: [`dsh web: ${LAUNCH}\n`], stderr: ['synthetic connection closed\n'] });
  const replacement = webProfile();
  const diagnosticLog = join(temp(t), 'daily.log');
  let spawns = 0;
  let loads = 0;
  const fx = world(t, {
    assets: done.pkg.directory,
    markerPath: join(done.root, 'userData', 'first-run.json'),
    diagnosticLog,
    electron: { workspaceLoad: () => ++loads === 1 ? firstPage.promise : undefined },
    spawnProfile: () => ++spawns === 1 ? old.handle : replacement.handle,
  });
  assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
  const [window] = fx.windows;
  const page = window.page.webContents;
  assert.equal(loads, 1, 'the first workspace navigation has started');
  page.emit('did-fail-load', {}, -101, 'ERR_CONNECTION_RESET', LAUNCH, true);
  firstPage.reject(Object.assign(new Error(`ERR_CONNECTION_RESET loading ${LAUNCH}`), { code: 'ERR_CONNECTION_RESET' }));
  await tick();
  assert.deepEqual(old.kills, ['SIGTERM']);
  assert.equal(page.fileLoads.at(-1).query.action, undefined, 'an unconfirmed stop cannot offer retry');
  assert.equal(spawns, 1);

  old.exit({ code: null, signal: 'SIGTERM' });
  await tick();
  assert.equal(page.fileLoads.at(-1).query.code, 'EXITED');
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-workspace');
  assert.equal(window.visible, true);
  assert.equal(fx.messages.length, 0);
  assert.equal(fx.log.includes('quit'), false);
  const entry = readFileSync(diagnosticLog, 'utf8');
  assert.match(entry, /错误码：EXITED[\s\S]+退出信号：SIGTERM[\s\S]+synthetic connection closed/);
  assert.equal(entry.includes(TOKEN), false);

  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  page.own['did-navigate-in-page']({}, `${statusUrl}#heluo-retry`, true);
  await tick();
  assert.equal(spawns, 2);
  assert.equal(loads, 2);
  assert.equal(window.visible, true);
  assert.equal(fx.installs.length, 0, 'retry only starts the workspace');
  assert.equal(fx.trays[0].menu.some((item) => item.label === '重新启动工作台'), false);
  page.emit('did-fail-load', {}, -101, 'ERR_CONNECTION_RESET', LAUNCH, true);
  await tick();
  assert.deepEqual(replacement.kills, [], 'later failures are outside the first-load recovery');
});

for (const [staleResult, errorNumber, errorCode] of [
  ['completion', -7, 'ERR_TIMED_OUT'],
  ['completion', -118, 'ERR_CONNECTION_TIMED_OUT'],
  ['failure', -102, 'ERR_CONNECTION_REFUSED'],
]) {
  test(`a late status ${staleResult} cannot consume the workspace's ${errorCode}`, async (t) => {
    const status = Promise.withResolvers();
    const workspace = Promise.withResolvers();
    const old = stuckProfile({ stdout: [`dsh web: ${LAUNCH}\n`] });
    const fx = world(t, {
      electron: { statusLoad: status.promise, workspaceLoad: workspace.promise },
      spawnProfile: () => old.handle,
    });
    assert.equal((await fx.shell.outcome).started, true);
    const [window] = fx.windows;
    const page = window.page.webContents;
    status.reject(new Error('ERR_ABORTED'));
    if (staleResult === 'completion') {
      page.emit('did-finish-load');
      workspace.resolve(); // Electron can settle loadURL while the old file page is still current.
    } else {
      workspace.reject(Object.assign(new Error('ERR_FILE_NOT_FOUND'), { code: 'ERR_FILE_NOT_FOUND', url: page.getURL() }));
    }
    await tick();
    assert.equal(window.visible, false, 'the old status navigation cannot show the workspace');
    page.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', LAUNCH, false);
    page.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:43211/', true);
    page.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', page.getURL(), true);
    page.emit('did-fail-load', {}, -3, 'ERR_ABORTED', LAUNCH, true);
    await tick();
    assert.deepEqual(old.kills, [], 'only the target first navigation in the main frame can fail');
    page.emit('did-fail-load', {}, errorNumber, errorCode, LAUNCH, true);
    page.emit('did-fail-load', {}, errorNumber, errorCode, LAUNCH, true);
    await tick();
    assert.deepEqual(old.kills, ['SIGTERM']);
    old.exit();
    await tick();
    assert.equal(page.fileLoads.at(-1).query.action, 'retry-workspace');
    assert.equal(page.listenerCount('did-fail-load'), 0);
  });
}

test('a dialog that cannot be shown does not stop the app from leaving', async (t) => {
  const fx = world(t, { electron: { dialogFails: true }, bindHost: '0.0.0.0' });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'BIND_HOST_REJECTED' });
  assert.equal(fx.messages.length, 1, 'the message was tried');
  assert.equal(fx.log.at(-1), 'quit');
});

test('every failure the modules can raise has guidance for the user', () => {
  const sourceDir = fileURLToPath(new URL('../src', import.meta.url));
  const codes = new Set();
  for (const name of readdirSync(sourceDir)) {
    if (!name.endsWith('.mjs')) continue;
    const source = readFileSync(join(sourceDir, name), 'utf8');
    for (const match of source.matchAll(/(?:fail|failStart|failWith)\('([A-Z_]+)'|new ShellError\('([A-Z_]+)'/g)) codes.add(match[1] ?? match[2]);
  }
  assert.ok(codes.size >= 12, `expected the modules to raise a dozen codes, found ${codes.size}`);
  for (const code of codes) {
    assert.equal(typeof guidanceFor(code), 'string', `${code} reaches the user without guidance`);
  }
  assert.equal(guidanceFor('NO_SUCH_CODE'), null);
});

test('a recoverable non-first-run workspace startup failure stays on status.html for in-place retry', async (t) => {
  const done = world(t);
  await done.shell.outcome;
  const fx = world(t, {
    assets: done.pkg.directory,
    markerPath: join(done.root, 'userData', 'first-run.json'),
    spawnProfile: () => {
      throw Object.assign(new Error('spawn electron ENOENT'), { code: 'ENOENT' });
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'SPAWN_FAILED', retryable: true });
  assert.equal(fx.processes.length, 0);
  assert.equal(fx.messages.length, 0, 'recoverable failure stays on status.html instead of modal quit');
  assert.equal(fx.log.includes('quit'), false);
  assert.equal(fx.windows[0].page.webContents.fileLoads.at(-1).query.code, 'SPAWN_FAILED');
  assert.equal(fx.windows[0].page.webContents.fileLoads.at(-1).query.action, 'retry-workspace');
  assert.ok(fx.trays[0].menu.some((item) => item.label === '重新启动工作台'));
});

test('an unconfirmed stop on initial or daily workspace startup only waits once and offers no retry', async (t) => {
  const done = world(t);
  await done.shell.outcome;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const daily = { assets: done.pkg.directory, markerPath: join(done.root, 'userData', 'first-run.json') };
  for (const startup of [daily, {}]) {
    const logPath = join(temp(t), 'startup.log');
    let launches = 0;
    let stops = 0;
    const fx = world(t, {
      ...startup,
      diagnosticLog: logPath,
      failureStopWaitMs: 30,
      makeRuntime: () => ({
        start: async () => {
          launches += 1;
          throw new ShellError('START_TIMEOUT', 'synthetic startup deadline');
        },
        stop: () => {
          stops += 1;
          return new Promise(() => {});
        },
        snapshot: () => ({ output: { stderr: 'synthetic service output' } }),
      }),
    });
    await tick();
    assert.equal(stops, 1, 'cleanup starts once when startup fails');
    t.mock.timers.tick(29);
    await tick();
    assert.equal(fx.messages.length, 0, 'the original stop window is still open');
    t.mock.timers.tick(1);
    await tick();
    assert.equal(stops, 1, 'the error report does not ask the same runtime to stop again');
    assert.equal(fx.messages.length, 1, 'the first stop deadline reaches the failure dialog');
    assert.equal(fx.messages[0].message, '小原 Work 没能打开');
    assert.match(fx.messages[0].detail, /重新打开小原 Work/);
    assert.deepEqual(await fx.shell.outcome, { started: false, code: 'START_TIMEOUT' });
    assert.equal(fx.log.at(-1), 'quit');
    assert.equal(fx.trays[0].menu.some((item) => /重试企业配置|重新启动工作台/.test(item.label)), false);
    const page = fx.windows[0].page.webContents;
    assert.equal(page.fileLoads.some(({ query }) => query.state === 'failed'), false);
    page.own['did-navigate-in-page']({}, `${pathToFileURL('/brand/status.html').href}#heluo-retry`, true);
    await tick();
    assert.equal(launches, 1);
    assert.match(readFileSync(logPath, 'utf8'), /错误码：START_TIMEOUT[\s\S]+synthetic service output/);
  }
});

test('a second copy of the app leaves at once: one process owns the profile', async (t) => {
  const fx = world(t, { electron: { lock: false } });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'ANOTHER_INSTANCE' });
  assert.deepEqual(fx.log, ['quit']);
  assert.equal(fx.installs.length, 0);
});

test('closing the window hides it with a tray; without a tray it quits, and nobody is asked first', async (t) => {
  const fx = world(t);
  await fx.shell.outcome;
  const [window] = fx.windows;
  assert.equal(window.close().prevented, true);
  assert.equal(window.destroyed, false);
  assert.equal(window.visible, false);
  assert.deepEqual(fx.processes[0].kills, [], 'closing is not quitting: the web profile keeps running');
  assert.deepEqual(toldOf(fx, 'window.close'), ['info window.close {"action":"hide"}']);
  assert.equal(told(fx).some((line) => line.includes('app.quit')), false);
  fx.trays[0].menu[0].click();
  assert.equal(window.visible, true);

  // No tray to come back to: the close asks to quit without destroying the finishing window.
  const bare = world(t, { electron: { tray: false } });
  await bare.shell.outcome;
  assert.equal(bare.trays.length, 0);
  assert.equal(bare.windows[0].close().prevented, true);
  await tick();
  assert.equal(bare.messages.length, 0, 'quitting is not confirmed');
  assert.deepEqual(bare.processes[0].kills, ['SIGTERM']);
  assert.deepEqual(toldOf(bare, 'window.close'), ['info window.close {"action":"quit"}']);
  assert.deepEqual(toldOf(bare, 'app.quit'), ['info app.quit {"reason":"close","firstRun":false,"runtime":true}']);
  bare.processes[0].exit();
  await tick();
  assert.equal(bare.log.includes('quit'), true);
});

test('the shell sets no application menu of its own: the window is its content, and the tray is its only menu', async (t) => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const fx = world(t, { electron: { platform, tray: false } });
    assert.equal((await fx.shell.outcome).started, true);
    assert.deepEqual(fx.applicationMenus, [], `${platform}: nothing is put in a menu bar`);
    // The window's own page loads nothing: there is no title bar page, and no preload anywhere.
    assert.deepEqual(fx.windows[0].webContents.fileLoads, undefined, `${platform}: the window itself is not a page`);
    assert.deepEqual(fx.windows[0].webContents.loads, []);
    assert.equal(Object.hasOwn(fx.windows[0].options.webPreferences, 'preload'), false);
    assert.deepEqual(fx.views[0].options.webPreferences, { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true });
    // No dialog explains shortcuts, and nothing was asked.
    assert.deepEqual(fx.messages, []);
  }
});

test('the macOS Dock and the tray bring back a closed or minimized workspace without restarting its task', async (t) => {
  const fx = world(t, { electron: { platform: 'darwin' } });
  await fx.shell.outcome;
  const [window] = fx.windows;
  assert.equal(window.close().prevented, true);
  assert.equal(window.visible, false);
  fx.handlers.activate[0]({}, false);
  assert.equal(window.visible, true);
  window.minimize();
  fx.trays[0].menu[0].click();
  assert.equal(window.isMinimized(), false);
  assert.equal(window.visible, true);
  assert.deepEqual(window.page.webContents.loads, [LAUNCH]);
  assert.deepEqual(fx.processes[0].kills, []);
});

test('quitting is not asked about: the web profile is stopped at once, and the app leaves once it has exited', async (t) => {
  const fx = world(t);
  await fx.shell.outcome;
  const beforeQuit = fx.handlers['before-quit'][0];
  // The system's own quit command is answered by stopping the web profile, not by a question.
  const asked = { prevented: false, preventDefault: () => { asked.prevented = true; } };
  beforeQuit(asked);
  await tick();
  await tick();
  assert.equal(asked.prevented, true, 'the app stays until the web profile has left');
  assert.equal(fx.messages.length, 0, 'nobody is asked to confirm');
  assert.deepEqual(fx.processes[0].kills, ['SIGTERM']);
  assert.equal(fx.log.includes('quit'), false);
  // Confirmed by the exit, not by the user: the app leaves only once the service has.
  fx.processes[0].exit();
  await tick();
  assert.equal(fx.log.includes('quit'), true);
  assert.deepEqual(toldOf(fx, 'app.quit'), ['info app.quit {"reason":"system","firstRun":false,"runtime":true}']);
  // The quit the shell started is let through when the app reports it back.
  const again = { prevented: false, preventDefault: () => { again.prevented = true; } };
  beforeQuit(again);
  assert.equal(again.prevented, false);
});

test('the tray is where quitting is spelled out, and it quits the same way', async (t) => {
  const fx = world(t, { electron: { platform: 'win32' } });
  await fx.shell.outcome;
  const [window] = fx.windows;
  // Closed: hidden to the tray, with the web profile still running.
  window.close();
  assert.equal(window.visible, false);
  assert.deepEqual(fx.processes[0].kills, []);
  assert.equal(fx.log.includes('quit'), false);
  const exit = fx.trays[0].menu.find((item) => item.label === '退出');
  exit.click();
  await tick();
  assert.deepEqual(fx.messages, []);
  assert.deepEqual(fx.processes[0].kills, ['SIGTERM']);
  assert.equal(fx.log.includes('quit'), false, 'the app waits for the web profile');
  fx.processes[0].exit();
  await tick();
  assert.equal(fx.log.includes('quit'), true);
  assert.deepEqual(toldOf(fx, 'app.quit'), ['info app.quit {"reason":"tray","firstRun":false,"runtime":true}']);
});

test('the log follows the shell from start to leave — the first run, the runtime, the pages, the exit — and carries no address', async (t) => {
  const fx = world(t, { appVersion: '0.1.0', dshVersion: '0.2.2-rc.5' });
  assert.equal((await fx.shell.outcome).started, true);
  fx.trays[0].menu.find((item) => item.label === '退出').click();
  await tick();
  fx.processes[0].exit({ code: 0, signal: 'SIGTERM' });
  await tick();
  // The stages of the boot are told once, right after the page has loaded. Their durations
  // vary with the machine, so only their shape is read here.
  const timingAt = fx.entries.findIndex(([, event]) => event === 'startup.timing');
  assert.ok(timingAt > 0, 'the stages of the boot are told');
  assert.deepEqual(fx.entries.slice(timingAt - 1, timingAt + 2).map(([, event]) => event), ['workspace.loaded', 'startup.timing', 'app.quit']);
  const [timingLevel, , timing] = fx.entries[timingAt];
  assert.equal(timingLevel, 'info', 'told at the default level: a slow start is measured without a debug switch');
  assert.equal(timing.outcome, 'loaded');
  for (const stage of ['bootMs', 'windowReadyMs', 'envMs', 'firstRunMs', 'runtimeMs', 'loadMs']) {
    assert.equal(Number.isInteger(timing[stage]), true, `${stage} is told in whole milliseconds`);
  }
  assert.equal(timing.verifyMs, undefined, 'no verifier was wired, so no check is timed');
  assert.equal(timing.updateCheckMs, undefined, 'no updater was wired, so no check is timed');
  assert.equal(timing.envSource, undefined, 'nothing was wired to say where the login shell\u2019s part of the environment came from, so nothing is said');
  assert.deepEqual(told(fx).filter((line) => !line.includes('startup.timing')), [
    'info app.start {"version":"0.1.0","platform":"linux","chrome":"system","dsh":"0.2.2-rc.5"}',
    'info window.status {"state":"initializing"}',
    'info first-run.begin {"package":"1.2.3"}',
    'info first-run.done {"code":0,"status":"installed"}',
    'info runtime.phase {"phase":"starting"}',
    'info runtime.phase {"phase":"ready"}',
    'info workspace.serving {"origin":"http://127.0.0.1:43210"}',
    'info workspace.loaded {"origin":"http://127.0.0.1:43210","status":200}',
    'info app.quit {"reason":"tray","firstRun":false,"runtime":true}',
    'info runtime.phase {"phase":"stopping"}',
    'info runtime.kill {"signal":"SIGTERM"}',
    'info runtime.exit {"code":0,"signal":"SIGTERM"}',
    'info runtime.phase {"phase":"stopped"}',
  ]);
  // The launch address carries the process token: the origin is the log's, never the address.
  assert.equal(JSON.stringify(fx.entries).includes(TOKEN), false);
});

test('a failed start is one line with its code and stage; the first-run log keeps the whole account', async (t) => {
  const root = temp(t);
  const diagnosticLog = join(root, 'timeout.log');
  const stuck = stuckProfile({ stderr: [`web-app (web-runtime): Error: could not reach ${LAUNCH}\n`] });
  const fx = world(t, { diagnosticLog, runtimeOptions: { startTimeoutMs: 30 }, spawnProfile: () => stuck.handle });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'START_TIMEOUT', retryable: true });
  // The failed phase comes before the line that places it; the old process is then stopped.
  assert.ok(toldOf(fx, 'runtime.phase').includes('info runtime.phase {"phase":"failed","code":"START_TIMEOUT"}'));
  assert.deepEqual(toldOf(fx, 'runtime.kill'), ['info runtime.kill {"signal":"SIGKILL"}'], 'the deadline killed the process');
  assert.equal(toldOf(fx, 'runtime.phase').at(-1), 'info runtime.phase {"phase":"stopped"}');
  assert.deepEqual(toldOf(fx, 'shell.failure'),
    ['error shell.failure {"code":"START_TIMEOUT","stage":"workspace","message":"the web profile did not announce its address within 30 ms"}']);
  // What the service printed is the first-run log's alone.
  assert.match(readFileSync(diagnosticLog, 'utf8'), /could not reach http:\/\/127\.0\.0\.1:43210\/\?…/u);
  assert.equal(JSON.stringify(fx.entries).includes('could not reach'), false);

  // A setup that stops before the service exists is placed at the first run.
  const bare = world(t, { candidates: [join(root, 'nowhere')] });
  assert.deepEqual(await bare.shell.outcome, { started: false, code: 'ASSETS_NOT_FOUND', retryable: true });
  assert.deepEqual(toldOf(bare, 'shell.failure'),
    ['error shell.failure {"code":"ASSETS_NOT_FOUND","stage":"first-run","message":"no employee package was found"}']);

  // A boot that cannot happen at all is the last line.
  const missing = world(t, {
    preflight: () => { throw Object.assign(new Error('the embedded runtime entry is missing'), { code: 'EMBEDDED_RUNTIME_MISSING' }); },
  });
  assert.deepEqual(await missing.shell.outcome, { started: false, code: 'EMBEDDED_RUNTIME_MISSING' });
  assert.deepEqual(told(missing), [
    'info app.start {"version":null,"platform":"linux","chrome":"system"}',
    'error app.fatal {"code":"EMBEDDED_RUNTIME_MISSING","message":"the embedded runtime entry is missing"}',
  ]);
});

test('what the pages print wrong, and a renderer that is gone, reach the log; their ordinary output does not', async (t) => {
  const fx = world(t);
  await fx.shell.outcome;
  const workspace = fx.windows[0].page.webContents;
  const print = (details, level, message) => workspace.emit('console-message', details, level, message);
  print({ level: 'error', message: 'Uncaught TypeError: boom' });
  print({ level: 'warning', message: 'a deprecation' });
  print({ level: 'info', message: 'chatter' });
  print({ level: 'debug', message: 'chatter' });
  print({ level: 'log', message: 'chatter' });
  // An older Electron tells the level and the text in its positional arguments.
  print({}, 3, 'from an older Electron');
  print({}, 2, 'a deprecation from an older Electron');
  print({}, 1, 'chatter');
  print(undefined, undefined, 'no level at all');
  workspace.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 });
  assert.deepEqual(told(fx).filter((line) => / renderer\./u.test(line)), [
    'error renderer.console {"page":"workspace","text":"Uncaught TypeError: boom"}',
    'warn renderer.console {"page":"workspace","text":"a deprecation"}',
    'error renderer.console {"page":"workspace","text":"from an older Electron"}',
    'warn renderer.console {"page":"workspace","text":"a deprecation from an older Electron"}',
    'error renderer.gone {"page":"workspace","reason":"crashed","exitCode":5}',
  ]);

  // While the status page is what the view shows, it is the one named.
  const startup = Promise.withResolvers();
  const early = world(t, { resolveEnv: () => startup.promise });
  await tick();
  early.windows[0].page.webContents.emit('console-message', { level: 'error', message: 'a missing image' });
  assert.deepEqual(toldOf(early, 'renderer.console'), ['error renderer.console {"page":"status","text":"a missing image"}']);
  startup.resolve({});
  assert.equal((await early.shell.outcome).started, true);
});

test('a workspace page that cannot be loaded is told by the error code alone: the address Electron repeats carries the token', async (t) => {
  const startup = Promise.withResolvers();
  const fx = world(t, { resolveEnv: () => startup.promise });
  await tick();
  // Electron's load error names the address it could not load — the launch address, token and all.
  fx.windows[0].page.webContents.loadURL = () => Promise.reject(
    Object.assign(new Error(`net::ERR_CONNECTION_REFUSED at ${LAUNCH}`), { code: 'ERR_CONNECTION_REFUSED', url: LAUNCH }),
  );
  startup.resolve({});
  await fx.shell.outcome;
  await tick();
  assert.deepEqual(toldOf(fx, 'workspace.load-failed'), ['warn workspace.load-failed {"code":"ERR_CONNECTION_REFUSED","runtime":null}']);
  const text = JSON.stringify(fx.entries);
  assert.equal(text.includes(TOKEN), false, 'the token is not in the log');
  assert.equal(text.includes('at http://127.0.0.1:43210'), false, 'nor the address, nor the message that repeats it');
  // The old process is asked to leave; once it has, the failure is shown where it can be retried.
  assert.deepEqual(fx.processes[0].kills, ['SIGTERM']);
  fx.processes[0].exit();
  await tick();
  await tick();
  assert.deepEqual(fx.views[0].webContents.fileLoads.at(-1).query.state, 'failed');
});

test('with a real log the same events are lines of the day\'s file, with the query of every address cut out', async (t) => {
  const directory = join(temp(t), 'logs');
  const at = new Date(Date.UTC(2026, 11, 4, 9, 0));
  const fx = world(t, { log: createShellLog({ directory, now: () => at }) });
  assert.equal((await fx.shell.outcome).started, true);
  fx.windows[0].page.webContents.emit('console-message', { level: 'error', message: `Refused to load ${LAUNCH} token=${TOKEN}` });
  // Each line is 29 characters of time and offset, a space, and what it says.
  const said = readFileSync(join(directory, shellLogFileName(at)), 'utf8').split('\n').filter((line) => line !== '').map((line) => line.slice(30));
  assert.equal(said[0], 'INFO  app.start version=null platform=linux chrome=system');
  assert.ok(said.includes('INFO  first-run.done code=0 status=installed'));
  assert.ok(said.includes('INFO  workspace.serving origin=http://127.0.0.1:43210'));
  assert.ok(said.includes('INFO  workspace.loaded origin=http://127.0.0.1:43210 status=200'));
  assert.equal(said.at(-1), 'ERROR renderer.console page=workspace text=Refused to load http://127.0.0.1:43210/?… token=…');
  assert.equal(said.join('\n').includes(TOKEN), false, 'the query of the launch address and the value of a token are not in the file');
  // The tray shows where that file is.
  assert.equal(fx.trays[0].menu.some(({ label }) => label === '打开日志文件夹'), true);
});

test('an enterprise sign-in is logged by how it ended and by a verified target origin', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  fx.windows[1].page.webContents.emit('did-navigate', {}, iamCallbackWithCode, 200);
  await tick();
  assert.deepEqual(toldOf(fx, 'iam.login'), [
    'info iam.login {"event":"open"}',
    'info iam.login {"event":"target-ready","origin":"https://iam.corp.example"}',
    'info iam.login {"event":"finish","reason":"success"}',
  ]);

  // A Host that refuses the sign-in with its own code is told by that code, and by nothing it said.
  const refused = iamFetchFixture({ begin: Promise.resolve(Response.json({
    error: { code: 'IAM_CALLBACK_PORT_UNAVAILABLE', message: 'synthetic local detail' },
  }, { status: 503 })) });
  const other = world(t, { electron: { iamFetch: refused.fetch } });
  await other.shell.outcome;
  iamNavigation(other.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.deepEqual(toldOf(other, 'iam.login'), [
    'info iam.login {"event":"open"}',
    'info iam.login {"event":"host-error","code":"IAM_CALLBACK_PORT_UNAVAILABLE"}',
    'info iam.login {"event":"finish","reason":"failed"}',
  ]);
  // Dismissed by the user: the same two lines, with that reason.
  const again = world(t, { electron: { iamFetch: iam.fetch } });
  await again.shell.outcome;
  iamNavigation(again.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  again.windows[1].close();
  await tick();
  assert.deepEqual(toldOf(again, 'iam.login'), [
    'info iam.login {"event":"open"}',
    'info iam.login {"event":"target-ready","origin":"https://iam.corp.example"}',
    'info iam.login {"event":"finish","reason":"cancelled"}',
  ]);
  for (const world_ of [fx, other, again]) {
    const text = JSON.stringify(world_.entries);
    assert.equal(text.includes(`${'https://iam.corp.example'}/authorize`), false, 'the authorization address is not told');
    assert.equal(text.includes('client_id'), false, 'nor its query');
    assert.equal(text.includes(iamState), false, 'nor the state of the attempt');
    assert.equal(text.includes('synthetic local detail'), false, 'nor what the Host said');
  }
});

test('the tray shows the way to the logs when there are any, and says when they cannot be opened', async (t) => {
  const logs = join(temp(t), 'logs');
  const fx = world(t, { log: recordingLog({ directory: logs }) });
  await fx.shell.outcome;
  const menu = fx.trays[0].menu;
  const item = menu.findIndex(({ label }) => label === '打开日志文件夹');
  assert.ok(item > 0, 'the way to the logs is in the tray');
  assert.deepEqual(menu[item - 1], { type: 'separator' }, 'after what the shell can do for the user');
  assert.deepEqual(menu[item + 1], { type: 'separator' }, 'and before the way out');
  assert.equal(menu.at(-1).label, '退出');
  menu[item].click();
  await tick();
  assert.deepEqual(fx.opened, [logs]);
  assert.deepEqual(toldOf(fx, 'log.open-failed'), []);
  // Electron answers with why when the folder could not be opened.
  fx.electron.shell.openPath = async () => 'The system cannot find the file specified. (0x2)';
  menu[item].click();
  await tick();
  assert.deepEqual(toldOf(fx, 'log.open-failed'), ['warn log.open-failed {"message":"The system cannot find the file specified. (0x2)"}']);

  // Without a log there is no way to show.
  const silent = world(t);
  await silent.shell.outcome;
  assert.equal(silent.trays[0].menu.some(({ label }) => label === '打开日志文件夹'), false);
});

test('a second launch is told and brings the window back; a copy that cannot own the profile leaves, told too', async (t) => {
  const fx = world(t, { electron: { platform: 'win32' } });
  await fx.shell.outcome;
  const [window] = fx.windows;
  window.close();
  assert.equal(window.visible, false);
  fx.handlers['second-instance'][0]();
  assert.equal(window.visible, true);
  assert.deepEqual(toldOf(fx, 'app.launched-again'), ['info app.launched-again']);
  assert.equal(fx.processes.length, 1, 'the same web profile keeps serving');

  const other = world(t, { electron: { lock: false } });
  assert.deepEqual(await other.shell.outcome, { started: false, code: 'ANOTHER_INSTANCE' });
  assert.deepEqual(told(other), ['info app.another-instance']);
});

test('a link handed to the system browser is logged by its origin, and its failure by its code', async (t) => {
  const fx = world(t);
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  page.open({ url: 'https://docs.corp.example/guide?token=one-time#section' });
  assert.deepEqual(toldOf(fx, 'external.open'), ['info external.open {"origin":"https://docs.corp.example"}']);
  assert.equal(JSON.stringify(fx.entries).includes('one-time'), false);
  fx.electron.shell.openExternal = async () => { throw Object.assign(new Error('Failed to launch xdg-open'), { code: 'ENOENT' }); };
  page.open({ url: 'https://docs.corp.example/other' });
  await tick();
  assert.deepEqual(toldOf(fx, 'external.open-failed'), ['warn external.open-failed {"origin":"https://docs.corp.example","code":"ENOENT"}']);
});

test('a same-origin link requested in a new window opens inside the ready workbench', async (t) => {
  const fx = world(t);
  assert.equal((await fx.shell.outcome).started, true);
  const page = fx.windows[0].page.webContents;
  const url = `${ORIGIN}/session/1?tab=files#report`;

  assert.deepEqual(page.open({ url }), { action: 'deny' });

  assert.deepEqual(page.loads, [LAUNCH, url]);
  assert.equal(page.getURL(), url);
  assert.deepEqual(fx.externals, []);
  assert.equal(fx.windows.length, 1);
});

test('a window request cannot load an IAM entry or turn a form submission into a link', async (t) => {
  const fx = world(t);
  assert.equal((await fx.shell.outcome).started, true);
  const page = fx.windows[0].page.webContents;
  assert.deepEqual(page.open({ url: `${ORIGIN}/__heluo_desktop_iam__/sign-in` }), { action: 'deny' });
  assert.deepEqual(page.open({ url: `${ORIGIN}/form`, postBody: { data: [] } }), { action: 'deny' });
  assert.deepEqual(page.loads, [LAUNCH]);
  assert.deepEqual(fx.externals, []);
});

test('a workbench link load failure records the code without the link address', async (t) => {
  const fx = world(t);
  assert.equal((await fx.shell.outcome).started, true);
  const page = fx.windows[0].page.webContents;
  page.failLoads = 'ERR_CONNECTION_REFUSED';
  page.open({ url: `${ORIGIN}/session/1?token=synthetic-one-time-code` });
  await tick();

  assert.deepEqual(toldOf(fx, 'workspace.link-open-failed'), ['warn workspace.link-open-failed {"code":"ERR_CONNECTION_REFUSED"}']);
  assert.equal(JSON.stringify(fx.entries).includes('synthetic-one-time-code'), false);
});

test('the update check and its download are logged by their result', async (t) => {
  const fx = world(t, { updater: readyUpdate('open-dmg'), updatePage: '/brand/update.html' });
  assert.equal((await fx.shell.outcome).started, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(toldOf(fx, 'update.check'), ['info update.check {"status":"available","version":"0.3.0"}']);
  assert.deepEqual(toldOf(fx, 'update.download'), ['info update.download {"status":"ready","version":"0.3.0"}']);

  const broken = {
    ...readyUpdate('install-nsis'),
    downloadUpdate: async () => { throw Object.assign(new Error('sha512 mismatch'), { code: 'UPDATE_SHA512_MISMATCH' }); },
  };
  const other = world(t, { updater: broken, updatePage: '/brand/update.html' });
  assert.equal((await other.shell.outcome).started, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(toldOf(other, 'update.download'), ['info update.download {"status":"error","code":"UPDATE_SHA512_MISMATCH"}']);
  assert.deepEqual(toldOf(other, 'update.download-failed'), ['warn update.download-failed {"code":"UPDATE_SHA512_MISMATCH"}']);
});

test('quitting during enterprise setup waits for the installer and records only a success before leaving', async (t) => {
  for (const succeeded of [true, false]) {
    const entered = Promise.withResolvers();
    const install = Promise.withResolvers();
    const diagnosticLog = join(temp(t), 'startup.log');
    const fx = world(t, {
      diagnosticLog,
      installer: async () => {
        entered.resolve();
        await install.promise;
        if (succeeded) fx.pkg.consumeSecret();
        return { code: succeeded ? 0 : 1, lines: [], warnings: [], result: { ok: succeeded, status: 'installed' } };
      },
    });
    await entered.promise;
    const markerPath = join(fx.root, 'userData', 'first-run.json');
    let markerAtQuit = null;
    const quit = fx.electron.app.quit;
    fx.electron.app.quit = () => {
      markerAtQuit = existsSync(markerPath);
      quit();
    };
    const event = { prevented: false, preventDefault: () => { event.prevented = true; } };
    fx.handlers['before-quit'][0](event);
    await tick();
    assert.equal(event.prevented, true);
    assert.equal(fx.messages.length, 0, 'an in-progress first run goes straight to the finishing page');
    assert.equal(fx.views[0].webContents.fileLoads.at(-1).query.state, 'finishing-setup');
    assert.equal(fx.log.includes('quit'), false, 'quitting waits for the installation already in progress');
    assert.equal(existsSync(markerPath), false, 'an unfinished installation is never recorded as successful');

    install.resolve();
    assert.deepEqual(await fx.shell.outcome, { started: false, code: 'STOPPED' });
    await tick();
    assert.equal(markerAtQuit, succeeded);
    assert.equal(fx.log.at(-1), 'quit');
    assert.equal(fx.processes.length, 0, 'quit does not start a workspace after the installer');
    const finalQuit = { prevented: false, preventDefault: () => { finalQuit.prevented = true; } };
    fx.handlers['before-quit'][0](finalQuit);
    assert.equal(finalQuit.prevented, false, 'the application can quit once the installer settles');
    if (succeeded) {
      assert.match(readFileSync(diagnosticLog, 'utf8'), /企业配置初始化：完成/);
      const next = world(t, { assets: fx.pkg.directory, markerPath });
      assert.equal((await next.shell.outcome).started, true);
      assert.equal(next.installs.length, 0, 'the next launch skips the completed first run');
    } else {
      assert.match(readFileSync(diagnosticLog, 'utf8'), /FIRST_RUN_FAILED/);
      const next = world(t, { assets: fx.pkg.directory, markerPath });
      assert.equal((await next.shell.outcome).started, true);
      assert.equal(next.installs.length, 1, 'after a failure the next launch retries setup');
    }
  }
});

test('quit waits for the in-flight first-run verifier as part of setup', async (t) => {
  const entered = Promise.withResolvers();
  const closing = Promise.withResolvers();
  const slow = world(t, {
    verifyWorkspace() { entered.resolve(); return closing.promise; },
  });
  // The verifier must actually have started; use the outcome as a finite failure if it was skipped.
  assert.equal(await Promise.race([entered.promise.then(() => true), slow.shell.outcome.then(() => false)]), true);
  const marker = join(slow.root, 'userData', 'first-run.json');
  slow.handlers['before-quit'][0]({ preventDefault() {} });
  await tick();
  assert.equal(slow.log.includes('quit'), false);
  assert.equal(existsSync(marker), false);
  closing.resolve({ foundation: true });
  assert.deepEqual(await slow.shell.outcome, { started: false, code: 'STOPPED' });
  await tick();
  assert.equal(slow.log.at(-1), 'quit');
  assert.equal(existsSync(marker), true);
  assert.equal(slow.processes.length, 0);
});

test('repeated quit and relaunch preserve the first-run owner and reveal its finishing status', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const entered = Promise.withResolvers();
  const install = Promise.withResolvers();
  let attempts = 0;
  const fx = world(t, {
    electron: { tray: false },
    installer: async () => {
      attempts += 1;
      entered.resolve();
      return install.promise;
    },
  });
  await entered.promise;
  const [window] = fx.windows;
  assert.equal(window.close().prevented, true, 'closing the last window on Linux requests quit without destroying it');
  await tick();
  const page = fx.views[0].webContents;
  assert.deepEqual(page.fileLoads.at(-1).query, { platform: 'linux', state: 'finishing-setup' });
  assert.equal(window.visible, true);
  assert.equal(window.close().prevented, true);
  assert.equal(window.visible, false, 'the finishing window can be hidden');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const event = { prevented: false, preventDefault: () => { event.prevented = true; } };
    fx.handlers['before-quit'][0](event);
    assert.equal(event.prevented, true, 'repeated native quit cannot release the single-instance lock');
  }
  t.mock.timers.tick(15 * 60_000);
  await tick();
  assert.equal(fx.log.includes('quit'), false);
  assert.equal(fx.messages.length, 0);
  fx.handlers['second-instance'][0]();
  assert.equal(window.visible, true, 'another launch restores the original window');
  assert.equal(window.focused, true);
  assert.equal(window.destroyed, false);
  assert.equal(fx.windows.length, 1);
  assert.equal(page.fileLoads.filter(({ query }) => query.state === 'finishing-setup').length, 1);
  assert.equal(attempts, 1);
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), false);
  install.resolve({ code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'STOPPED' });
  assert.equal(fx.log.filter((entry) => entry === 'quit').length, 1);
  assert.equal(existsSync(join(fx.root, 'userData', 'first-run.json')), true);
  assert.equal(fx.processes.length, 0);
});

test('activating the app from the macOS Dock restores the hidden finishing window', async (t) => {
  const entered = Promise.withResolvers();
  const install = Promise.withResolvers();
  const fx = world(t, {
    electron: { platform: 'darwin' },
    installer: async () => {
      entered.resolve();
      return install.promise;
    },
  });
  await entered.promise;
  fx.trays[0].menu.find((item) => item.label === '退出').click();
  await tick();
  const [window] = fx.windows;
  assert.equal(window.close().prevented, true);
  assert.equal(window.visible, false);
  fx.handlers.activate?.[0]();
  assert.equal(window.visible, true);
  assert.equal(fx.windows.length, 1);
  assert.equal(fx.views[0].webContents.fileLoads.at(-1).query.state, 'finishing-setup');
  install.resolve({ code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'STOPPED' });
});

for (const platform of ['darwin', 'win32']) {
  test(`on ${platform} the content fills the window with integrated overlay controls and injected drag/clearance CSS`, async (t) => {
    const fx = world(t, { electron: { platform } });
    assert.equal((await fx.shell.outcome).started, true);
    const [window] = fx.windows;
    const [content] = fx.views;
    assert.equal(fx.windows.length, 1);
    assert.equal(window.options.titleBarStyle, 'hidden');
    assert.equal(window.systemButtons, undefined);
    if (platform === 'darwin') {
      assert.deepEqual(window.options.trafficLightPosition, { x: 14, y: 14 });
    } else {
      // Minimize, maximize and close are the system's own, drawn over the top-right of the content.
      assert.deepEqual(window.options.titleBarOverlay, {
        color: '#00000000',
        symbolColor: LIGHT_SYMBOL_COLOR,
        height: OVERLAY_HEIGHT,
      });
    }
    assert.deepEqual(window.contentView.children, [content]);
    assert.equal(Object.hasOwn(window.options.webPreferences, 'preload'), false);
    assert.deepEqual(content.options.webPreferences, { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true });
    assert.deepEqual(content.webContents.loads, [LAUNCH]);
    // No title bar of the shell's own: the content view is the whole window.
    assert.deepEqual(window.webContents.fileLoads, undefined);
    assert.deepEqual(content.webContents.insertedCss, [chromeInjectionCss({ platform })]);
    const chromeScripts = () => (content.webContents.probes ?? []).filter((entry) => entry.includes('windowsTitlebar'));
    if (platform === 'darwin') {
      assert.deepEqual(chromeScripts(), []);
    } else {
      assert.deepEqual(chromeScripts(), [chromeInjectionScript({ platform, fullscreen: false })]);
      window.fullscreen = true;
      window.own['enter-full-screen']();
      window.fullscreen = false;
      window.own['leave-full-screen']();
      window.maximized = true;
      window.own.maximize();
      window.maximized = false;
      window.own.unmaximize();
      window.focused = false;
      window.own.blur();
      window.focused = true;
      window.own.focus();
      assert.deepEqual(chromeScripts(), [
        chromeInjectionScript({ platform, fullscreen: false }),
        chromeInjectionScript({ platform, fullscreen: true }),
        chromeInjectionScript({ platform, fullscreen: false }),
        chromeInjectionScript({ platform, fullscreen: false, maximized: true }),
        chromeInjectionScript({ platform, fullscreen: false, maximized: false }),
        chromeInjectionScript({ platform, fullscreen: false, maximized: false, focused: false }),
        chromeInjectionScript({ platform, fullscreen: false, maximized: false, focused: true }),
      ]);
    }
    assert.deepEqual(content.bounds, { x: 0, y: 0, width: 1280, height: 800 });
    window.size = [900, 600];
    window.own.resize();
    assert.deepEqual(content.bounds, { x: 0, y: 0, width: 900, height: 600 });
    assert.equal(window.visible, true);
    assert.equal(content.webContents.focusCount, platform === 'darwin' ? 2 : 3);
  });
}

test('on win32 status page and workspace both follow nativeTheme for overlay symbols', async (t) => {
  const fx = world(t, { electron: { platform: 'win32' }, firstRunNeeded: true });
  await fx.shell.outcome;
  const [window] = fx.windows;
  assert.deepEqual(window.titleBarOverlays?.[0], {
    color: '#00000000',
    symbolColor: LIGHT_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  });
  fx.emitThemeUpdated(true);
  assert.deepEqual(window.titleBarOverlays?.at(-1), {
    color: '#00000000',
    symbolColor: DARK_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  });
});

test('on win32 nativeTheme updates update the titleBarOverlay symbolColor', async (t) => {
  const fx = world(t, { electron: { platform: 'win32' } });
  await fx.shell.outcome;
  const [window] = fx.windows;
  fx.emitThemeUpdated(true);
  assert.deepEqual(window.titleBarOverlays?.at(-1), {
    color: '#00000000',
    symbolColor: DARK_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  });
  fx.emitThemeUpdated(false);
  assert.deepEqual(window.titleBarOverlays?.at(-1), {
    color: '#00000000',
    symbolColor: LIGHT_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  });
});

test('a platform that keeps its system title bar gets none of the overlay options', async (t) => {
  const fx = world(t);
  assert.equal((await fx.shell.outcome).started, true);
  const [window] = fx.windows;
  assert.equal(Object.hasOwn(window.options, 'titleBarStyle'), false);
  assert.equal(Object.hasOwn(window.options.webPreferences, 'preload'), false);
  assert.equal(window.systemButtons, undefined);
  assert.deepEqual(fx.views[0].bounds, { x: 0, y: 0, width: 1280, height: 800 });
  assert.equal(fx.views[0].webContents.insertedCss, undefined);
});

test('the initial window and its minimum size fit within a small display work area', async (t) => {
  const workAreaSize = { width: 860, height: 570 };
  const fx = world(t, { electron: { workAreaSize } });
  assert.equal((await fx.shell.outcome).started, true);
  const { width, height, minWidth, minHeight } = fx.windows[0].options;
  assert.deepEqual({ width, height, minWidth, minHeight }, { ...workAreaSize, minWidth: 860, minHeight: 570 });
  assert.deepEqual(fx.views[0].bounds, { x: 0, y: 0, ...workAreaSize });
});

function readyUpdate(action, { currentVersion = '0.2.0', target = '0.3.0', force = false, open, apply } = {}) {
  const available = { version: target, force };
  return {
    getAction: () => action,
    getScopeKey: () => 'example-feed-stable',
    getState: () => ({ currentVersion }),
    checkForUpdates: async () => ({ status: 'available', available }),
    downloadUpdate: async () => ({ status: 'ready', available }),
    openUpdatePackage: open,
    applyUpdate: apply,
  };
}

function signalUpdate(fx, action, url) {
  const { webContents } = fx.views[1];
  const target = new URL(url ?? webContents.getURL());
  target.hash = '#heluo-update-' + action;
  webContents.emit('did-navigate-in-page', {}, target.href, true);
}

test('the update notice opens from the tray and from its shortcut, each only once it can be opened', async (t) => {
  const pending = Promise.withResolvers();
  const updater = {
    ...readyUpdate('open-dmg'),
    downloadUpdate: () => pending.promise,
  };
  const fx = world(t, { electron: { platform: 'darwin' }, updater, updatePage: '/brand/update.html' });
  assert.equal((await fx.shell.outcome).started, true);
  const [window] = fx.windows;
  const workspace = window.page.webContents;
  const press = (input) => {
    const event = { prevented: false, preventDefault() { event.prevented = true; } };
    workspace.emit('before-input-event', event, { type: 'keyDown', ...input });
    return event.prevented;
  };
  // Still downloading: there is nothing to open, from the tray or from the keyboard.
  assert.equal(press({ alt: true, meta: true, key: 'u' }), false);
  assert.equal(fx.trays[0].menu.some(({ accelerator }) => accelerator === 'CommandOrControl+Alt+U'), false);
  assert.equal(fx.views.length, 1);
  pending.resolve({ status: 'ready', available: { version: '0.3.0', force: false } });
  await tick();
  assert.equal(fx.trays[0].menu.find(({ label }) => label === '更新待安装 v0.3.0').accelerator, 'CommandOrControl+Alt+U');
  assert.equal(fx.trays[0].menu.some(({ label }) => label === '检查更新'), false);

  // From the tray: a closed window comes back with the notice expanded and focused.
  window.close();
  fx.trays[0].menu.find(({ label }) => label === '更新待安装 v0.3.0').click();
  await tick();
  assert.equal(window.visible, true);
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.expanded, '1');
  assert.equal(fx.views[1].webContents.focusCount, 1);

  // From the keyboard: ⌥⌘U on macOS, and only that.
  window.close();
  assert.equal(press({ alt: true, control: true, key: 'u' }), false, 'Ctrl+Alt+U is the other platforms\' key');
  assert.equal(press({ alt: true, meta: true, key: 'r' }), false);
  assert.equal(press({ alt: true, meta: true, key: 'u', isAutoRepeat: true }), false, 'a held key does not open it again and again');
  assert.equal(press({ type: 'keyUp', alt: true, meta: true, key: 'u' }), false);
  assert.equal(window.visible, false);
  assert.equal(press({ alt: true, meta: true, key: 'u' }), true);
  await tick();
  assert.equal(window.visible, true);
  assert.deepEqual(fx.processes[0].kills, []);

  // A notice that cannot be loaded takes both entrances with it.
  fx.views[1].webContents.loadFile = async () => { throw new Error('notice unavailable'); };
  fx.emitThemeUpdated(true);
  await tick();
  await tick();
  assert.equal(fx.trays[0].menu.some(({ accelerator }) => accelerator === 'CommandOrControl+Alt+U'), false);
  window.close();
  assert.equal(press({ alt: true, meta: true, key: 'u' }), false);
  assert.equal(fx.views[1].visible, false);
  assert.deepEqual(toldOf(fx, 'update.notice-load-failed'), ['error update.notice-load-failed']);
});

test('a ready update appears in the foreground without stealing focus and defers across relaunch', async (t) => {
  const updatePage = '/brand/update.html';
  const updateStatePath = join(temp(t), 'update-notice.json');
  let time = 1_800_000_000_000;
  const now = () => new Date(time);
  const updater = readyUpdate('open-dmg');
  const fx = world(t, { electron: { foreground: false }, updatePage, updateStatePath, updater, now });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  assert.notEqual(fx.views[1]?.visible, true);

  fx.windows[0].focused = true;
  fx.windows[0].own.focus();
  await tick();
  assert.equal(fx.views[1]?.webContents.fileLoads[0].query.expanded, '1');
  assert.equal(fx.views[1].webContents.focusCount ?? 0, 0);
  assert.equal(fx.windows[0].page.webContents.getURL(), LAUNCH);
  signalUpdate(fx, 'snooze');
  await tick();
  assert.equal(fx.views[1].visible, false);

  const reopened = world(t, { updatePage, updateStatePath, updater, now });
  await reopened.shell.outcome;
  await tick();
  assert.notEqual(reopened.views[1]?.visible, true);
  time += 24 * 60 * 60 * 1_000;
  reopened.windows[0].own.focus();
  await tick();
  assert.equal(reopened.views[1].visible, true);
  assert.equal(reopened.views[1].webContents.fileLoads.at(-1).query.expanded, '1');
});

test('the desktop update view opens a manual package with the workspace still running', async (t) => {
  const actions = [];
  const updater = readyUpdate('open-dmg', {
    open: async ({ reveal }) => {
      actions.push(reveal ? 'locate' : 'open');
      if (!reveal && actions.length === 1) throw Object.assign(new Error('system handler unavailable'), { code: 'UPDATE_OPEN_FAILED' });
      return { action: reveal ? 'reveal-dmg' : 'open-dmg' };
    },
  });
  const fx = world(t, { updatePage: '/brand/update.html', updater });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  assert.equal(fx.views[1]?.webContents.fileLoads.at(-1).query.primary, 'open-dmg');
  signalUpdate(fx, 'primary', ORIGIN);
  await tick();
  assert.deepEqual(actions, []);
  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.phase, 'open-error');
  signalUpdate(fx, 'locate');
  await tick();
  signalUpdate(fx, 'primary');
  await tick();
  assert.deepEqual(actions, ['open', 'locate', 'open']);
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.phase, 'opened');
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.canReopen, '1');
  signalUpdate(fx, 'reopen');
  await tick();
  assert.deepEqual(actions, ['open', 'locate', 'open', 'open']);
  assert.deepEqual(fx.processes[0].kills, []);
  assert.equal(fx.windows[0].page.webContents.getURL(), LAUNCH);
  assert.equal(fx.log.includes('quit'), false);
});

test('a refresh restores an explicitly focused update notice after replacing its document', async (t) => {
  const fx = world(t, { updatePage: '/brand/update.html', updater: readyUpdate('open-dmg') });
  await fx.shell.outcome;
  await tick();
  const notice = fx.views[1].webContents;
  assert.equal(notice.focusCount ?? 0, 0);
  notice.isFocused = () => true;
  fx.emitThemeUpdated(true);
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.dark, '1');
  assert.equal(notice.focusCount, 1);
  assert.match(notice.probes.at(-1), /update-toggle/u);
});

test('a notice remeasures its height when narrower bounds wrap the actions', async (t) => {
  const fx = world(t, { updatePage: '/brand/update.html', updater: readyUpdate('open-dmg') });
  await fx.shell.outcome;
  await tick();
  const [window] = fx.windows;
  const notice = fx.views[1];
  notice.webContents.executeJavaScript = async () => notice.bounds.width < 240 ? 190 : 110;
  fx.emitThemeUpdated(true);
  await tick();
  assert.equal(notice.bounds.height, 117);
  window.size = [240, 700];
  window.own.resize();
  await tick();
  assert.equal(notice.bounds.width, 216);
  assert.equal(notice.bounds.height, 197);
});

test('a theme change during keyboard opening preserves the pending notice focus request', async (t) => {
  const fx = world(t, { updatePage: '/brand/update.html', updater: readyUpdate('open-dmg') });
  await fx.shell.outcome;
  await tick();
  signalUpdate(fx, 'snooze');
  await tick();
  const notice = fx.views[1].webContents;
  const opened = Promise.withResolvers();
  const loadFile = notice.loadFile.bind(notice);
  notice.loadFile = (path, options) => {
    const loaded = loadFile(path, options);
    return options.query.dark === '0' && options.query.expanded === '1' ? opened.promise : loaded;
  };
  const focusCount = notice.focusCount ?? 0;
  // Ctrl+Alt+U: this world runs on Linux.
  fx.windows[0].page.webContents.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', alt: true, control: true, key: 'u' });
  fx.emitThemeUpdated(true);
  await tick();
  opened.resolve();
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.dark, '1');
  assert.equal(notice.fileLoads.at(-1).query.expanded, '1');
  assert.equal(notice.focusCount, focusCount + 1);
});

test('an obsolete installation failure cannot replace a new offer or a withdrawn update', async (t) => {
  const updatePage = '/brand/update.html';
  const updateStatePath = join(temp(t), 'notice.json');
  const preferences = createUpdateNoticeState({ path: updateStatePath, scope: 'example-feed-stable', currentVersion: '0.2.0' });
  preferences.beginInstall('0.3.0');
  preferences.failInstall();

  const withdrawn = readyUpdate(null);
  withdrawn.checkForUpdates = async () => ({ status: 'idle' });
  const first = world(t, { updatePage, updateStatePath, updater: withdrawn });
  await first.shell.outcome;
  await tick();
  assert.equal(first.views[1], undefined);

  const next = world(t, { updatePage, updateStatePath, updater: readyUpdate('install-nsis', { target: '0.4.0' }) });
  await next.shell.outcome;
  await tick();
  const offer = next.views[1].webContents.fileLoads.at(-1).query;
  assert.equal(offer.phase, 'ready');
  assert.equal(offer.version, '0.4.0');
  assert.equal(offer.expanded, '1');
  assert.equal(offer.canSnooze, '1');
});

test('a download retry rechecks the offer, reflects a new required policy, and keeps the active workspace', async (t) => {
  const seen = [];
  let version = '0.3.0';
  const updater = readyUpdate('open-dmg');
  updater.checkForUpdates = async () => {
    seen.push(`check ${version}`);
    return { status: 'available', available: { version, force: version === '0.4.0' } };
  };
  updater.downloadUpdate = async () => {
    seen.push(`download ${version}`);
    if (version === '0.3.0') return { status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } };
    return { status: 'ready', available: { version, force: true } };
  };
  const fx = world(t, { updatePage: '/brand/update.html', updater });
  await fx.shell.outcome;
  await tick();
  assert.notEqual(fx.views[1]?.visible, true);
  fx.trays[0].menu.find(({ label }) => label === '更新未完成，点击处理').click();
  await tick();
  const view = fx.views[1].webContents;
  assert.equal(view.fileLoads.at(-1).query.phase, 'download-error');
  version = '0.4.0';
  signalUpdate(fx, 'primary');
  await tick();
  assert.deepEqual(seen, ['check 0.3.0', 'download 0.3.0', 'check 0.4.0', 'download 0.4.0']);
  assert.equal(view.fileLoads.at(-1).query.phase, 'ready');
  assert.equal(view.fileLoads.at(-1).query.version, '0.4.0');
  assert.equal(view.fileLoads.at(-1).query.canSnooze, '0');
  assert.deepEqual(fx.processes[0].kills, []);
  assert.deepEqual(fx.windows[0].page.webContents.loads, [LAUNCH]);
});

test('success waits for the matching version and a loaded workspace and appears once', async (t) => {
  const updatePage = '/brand/update.html';
  const updateStatePath = join(temp(t), 'update-notice.json');
  const source = world(t, { updatePage, updateStatePath, updater: readyUpdate('open-dmg') });
  await source.shell.outcome;
  await tick();
  const installed = readyUpdate(null, { currentVersion: '0.3.0' });
  installed.checkForUpdates = async () => ({ status: 'idle' });
  const failed = world(t, { electron: { workspaceStatus: () => 503 }, updatePage, updateStatePath, updater: installed });
  await failed.shell.outcome;
  await tick();
  failed.processes[0].exit();
  await tick();
  assert.equal(failed.views[1], undefined);
  assert.equal(failed.windows[0].page.webContents.fileLoads.at(-1).query.code, 'WORKSPACE_HTTP_ERROR');

  const recovered = world(t, { updatePage, updateStatePath, updater: installed });
  await recovered.shell.outcome;
  await tick();
  assert.equal(recovered.views[1].webContents.fileLoads.at(-1).query.phase, 'updated');
  assert.equal(recovered.views[1].webContents.fileLoads.at(-1).query.expanded, '1');
  assert.equal(recovered.views[1].webContents.focusCount ?? 0, 0);
  const reopened = world(t, { updatePage, updateStatePath, updater: installed });
  await reopened.shell.outcome;
  await tick();
  assert.equal(reopened.views[1], undefined);
});

test('a spawn failure after a confirmed stop restores the workspace with retry available', async (t) => {
  const iam = iamFetchFixture();
  const updater = readyUpdate('install-nsis', {
    apply: async ({ stopRuntime, spawnInstaller }) => {
      await stopRuntime();
      await spawnInstaller('/tmp/setup.exe', ['--updated']);
    },
  });
  const fx = world(t, {
    electron: { platform: 'win32', iamFetch: iam.fetch },
    updatePage: '/brand/update.html',
    updater,
    spawnInstaller: async () => { throw Object.assign(new Error('do not surface a local path'), { code: 'EACCES' }); },
  });
  await fx.shell.outcome;
  await tick();
  fx.answerNext(0);
  signalUpdate(fx, 'primary');
  await tick();
  const workspace = fx.windows[0].page.webContents;
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true);
  assert.deepEqual(iam.requests, [], 'a workspace that is stopping must not begin authentication');
  fx.processes[0].exit();
  await tick();
  assert.equal(fx.processes.length, 2);
  assert.equal(fx.log.includes('quit'), false);
  assert.deepEqual(fx.windows[0].page.webContents.loads, [LAUNCH, LAUNCH]);
  const feedback = fx.views[1].webContents.fileLoads.at(-1).query;
  assert.equal(feedback.phase, 'apply-error');
  assert.equal(feedback.problem, 'permission');
  assert.equal(feedback.primary, 'retry-install');
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.deepEqual(iam.requests.map(({ url }) => new URL(url).pathname), ['/api/forge-iam/sign-in']);
  fx.windows[1].close();
  await tick();
});

test('a forced manual update shows the system action and waits for an explicit exit', async (t) => {
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  let openings = 0;
  const updater = readyUpdate('open-deb', { force: true, open: async () => { openings += 1; return { action: 'open-deb' }; } });
  const fx = world(t, { updatePage: '/brand/update.html', updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'open-deb');
  page.own['did-navigate-in-page']({}, `${statusUrl}#heluo-apply-update`, true);
  await tick();
  assert.equal(openings, 0, 'a URL without the current status render cannot start an action');
  const readyPage = page.getURL();
  page.own['did-navigate-in-page']({}, `${readyPage}#heluo-apply-update`, true);
  await tick();
  assert.equal(page.fileLoads.at(-1).query.updatePhase, 'opened');
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'exit');
  assert.equal(page.fileLoads.at(-1).query.updateReopen, '1');
  assert.equal(fx.log.includes('quit'), false);
  assert.equal(fx.processes.length, 0);
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-reopen-update`, true);
  await tick();
  assert.equal(openings, 2);
  fx.answerNext(0);
  page.own['did-navigate-in-page']({}, `${readyPage}#heluo-exit-update`, true);
  await tick();
  assert.equal(fx.log.includes('quit'), false);
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-exit-update`, true);
  await tick();
  assert.equal(fx.log.at(-1), 'quit');
});

test('required Windows employee update offers admin maintenance without installing or quitting', async (t) => {
  let located = 0;
  const updater = readyUpdate('reveal-managed', {
    force: true,
    open: async () => { located += 1; return { action: 'reveal-managed' }; },
    apply: () => assert.fail('employee shell must not hand off a Windows installer'),
  });
  const fx = world(t, { electron: { platform: 'win32' }, updater, updatePage: '/brand/update.html' });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'locate-managed');
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-apply-update`, true);
  await tick();
  assert.equal(located, 1);
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'locate-managed');
  assert.equal(fx.processes.length, 0);
  assert.equal(fx.log.includes('quit'), false);
});

test('an unknown prior handoff allows retrying a required download and locating its verified package only', async (t) => {
  const updateStatePath = join(temp(t), 'notice.json');
  const preferences = createUpdateNoticeState({ path: updateStatePath, scope: 'example-feed-stable', currentVersion: '0.2.0' });
  preferences.beginInstall('0.3.0');
  let downloads = 0;
  let located = 0;
  const updater = readyUpdate('install-nsis', {
    force: true,
    target: '0.4.0',
    open: async ({ reveal }) => { assert.equal(reveal, true); located += 1; return { action: 'reveal-nsis' }; },
    apply: () => assert.fail('must not start another installer until the prior handoff is confirmed'),
  });
  updater.downloadUpdate = async () => {
    if (++downloads === 1) return { status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } };
    return { status: 'ready', available: { version: '0.4.0', force: true } };
  };
  const fx = world(t, { updateStatePath, updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-update');
  page.own['did-navigate-in-page']({}, page.getURL() + '#heluo-retry', true);
  await tick();
  const status = page.fileLoads.at(-1).query;
  assert.equal(status.updatePhase, 'pending');
  assert.equal(status.updatePrimary, 'locate-package');
  assert.equal(status.updateVersion, '0.3.0');
  assert.equal(status.updatePackageVersion, '0.4.0');
  assert.match(status.reason, /0\.4\.0/u);
  page.own['did-navigate-in-page']({}, page.getURL() + '#heluo-apply-update', true);
  await tick();
  assert.equal(located, 1);
  assert.equal(fx.processes.length, 0);
  assert.equal(fx.log.includes('quit'), false);
});

test('a workspace that exits after the update stop deadline recovers without handing off the installer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const exit = Promise.withResolvers();
  let launches = 0;
  const updater = readyUpdate('install-nsis', {
    apply: async ({ stopRuntime }) => {
      await stopRuntime();
      assert.fail('the expired installation request must not be resumed');
    },
  });
  const fx = world(t, {
    updater, updatePage: '/brand/update.html', failureStopWaitMs: 30,
    makeRuntime: () => ({
      start: async () => {
        launches += 1;
        return { origin: ORIGIN, href: LAUNCH };
      },
      stop: () => exit.promise,
    }),
  });
  await fx.shell.outcome;
  await tick();
  fx.answerNext(0);
  signalUpdate(fx, 'primary');
  await tick();
  t.mock.timers.tick(30);
  await tick();
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.problem, 'stop');
  assert.equal(launches, 1);
  exit.resolve();
  await tick();
  assert.equal(launches, 2);
  assert.equal(fx.windows[0].page.webContents.getURL(), LAUNCH);
  assert.equal(fx.log.includes('quit'), false);
});

test('a previous required status page cannot turn a locate click into a retry-install confirmation', async (t) => {
  const updateStatePath = join(temp(t), 'notice.json');
  const preferences = createUpdateNoticeState({ path: updateStatePath, scope: 'example-feed-stable', currentVersion: '0.2.0' });
  preferences.beginInstall('0.3.0');
  preferences.setInstallerPid(4242);
  let installerRunning = true;
  const fx = world(t, {
    updateStatePath, updater: readyUpdate('install-nsis', { force: true }),
    updateProcessRunning: () => installerRunning,
  });
  await fx.shell.outcome;
  await tick();
  const [window] = fx.windows;
  const page = window.page.webContents;
  const pendingPage = page.getURL();
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'locate-package');
  installerRunning = false;
  window.own.focus();
  await tick();
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'retry-install');
  page.own['did-navigate-in-page']({}, `${pendingPage}#heluo-apply-update`, true);
  await tick();
  assert.equal(fx.messages.length, 0);
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-apply-update`, true);
  await tick();
  assert.equal(fx.messages.length, 1);
});

test('an update retry signal cannot restart a later failed workspace', async (t) => {
  const updater = readyUpdate('install-nsis', { force: true });
  updater.downloadUpdate = async () => ({ status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } });
  let launches = 0;
  const fx = world(t, {
    updater,
    makeRuntime: () => ({
      start: async () => {
        launches += 1;
        throw new ShellError('START_TIMEOUT', 'synthetic startup deadline');
      },
      stop: async () => {},
      snapshot: () => ({}),
    }),
  });
  await fx.shell.outcome;
  await tick();
  const page = fx.windows[0].page.webContents;
  const oldUpdateRetry = `${page.getURL()}#heluo-retry`;
  updater.checkForUpdates = async () => ({ status: 'idle' });
  page.own['did-navigate-in-page']({}, oldUpdateRetry, true);
  await tick();
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-workspace');
  assert.equal(launches, 1);
  page.own['did-navigate-in-page']({}, oldUpdateRetry, true);
  await tick();
  assert.equal(launches, 1);
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-retry`, true);
  await tick();
  assert.equal(launches, 2);
});

test('staged optional update adds tray action, stops runtime before spawning installer, and quits', async (t) => {
  const events = [];
  const updater = readyUpdate('install-nsis', {
    apply: async ({ stopRuntime, spawnInstaller }) => {
      await stopRuntime();
      events.push('after-stop');
      await spawnInstaller('/tmp/setup.exe', ['--updated']);
      return { action: 'nsis-install', path: '/tmp/setup.exe' };
    },
  });
  const fx = world(t, {
    updater,
    spawnInstaller: (path, args) => events.push(['spawn', path, args]),
  });
  assert.equal((await fx.shell.outcome).started, true);
  // Allow background update check + download microtasks to settle.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const menu = fx.trays[0].menu;
  const updateItem = menu.find((item) => item.label?.includes('安装更新 0.3.0'));
  assert.ok(updateItem, 'tray menu should include staged update action');
  updateItem.click();
  await tick();
  assert.deepEqual(fx.messages.at(-1).buttons, ['退出并安装', '继续工作']);
  assert.deepEqual(events, []);
  assert.deepEqual(fx.processes[0].kills, []);
  fx.answerNext(0);
  updateItem.click();
  updateItem.click();
  await tick();
  fx.processes[0].exit();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(events[0], 'after-stop');
  assert.deepEqual(events, ['after-stop', ['spawn', '/tmp/setup.exe', ['--updated']]]);
  assert.equal(fx.log.at(-1), 'quit');
});

test('delayed forced update blocks workspace before loading URL even when download fails', async (t) => {
  const updater = {
    checkForUpdates: async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { status: 'available', available: { version: '0.4.0', force: true } };
    },
    downloadUpdate: async () => ({ status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } }),
    applyUpdate: async () => ({ action: 'silent-install' }),
  };
  const fx = world(t, { updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fx.processes.length, 0, 'dsh workspace must never start before forced update passes');
  assert.equal(fx.windows[0].page.webContents.urlLoads ?? undefined, undefined);
  const lastFileLoad = fx.windows[0].page.webContents.fileLoads.at(-1);
  assert.ok(lastFileLoad, 'status page must block workspace when forced update download fails');
  assert.equal(lastFileLoad.query.code, 'UPDATE_REQUIRED');
  assert.ok(fx.trays[0].menu.some((item) => item.label === '重试下载更新'));
});

test('tampered package prevents resolveUpdater from loading untrusted update config', async (t) => {
  let resolverCalled = false;
  const fx = world(t, {
    resolveUpdater: async () => {
      resolverCalled = true;
      return null;
    },
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(resolverCalled, true);

  // Subsequent start with marker already present and tampered SHA256SUMS still launches workspace without loading updater.
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  const fxFirst = world(t, { assets: pkg.directory, markerPath });
  assert.equal((await fxFirst.shell.outcome).started, true);
  writeFileSync(join(pkg.directory, 'SHA256SUMS'), '0000000000000000000000000000000000000000000000000000000000000000  employee-manifest.json\n');

  let calledWhenBroken = false;
  const fxSecond = world(t, {
    assets: pkg.directory,
    markerPath,
    resolveUpdater: async () => {
      calledWhenBroken = true;
      return null;
    },
  });
  assert.equal((await fxSecond.shell.outcome).started, true);
  assert.equal(calledWhenBroken, false);
});

test('a rejected openExternal call is recorded in the diagnostic log without leaking query parameters', async (t) => {
  const diagnosticLog = join(temp(t), 'logs', 'first-run.log');
  const fx = world(t, { diagnosticLog });
  fx.electron.shell.openExternal = async () => {
    throw Object.assign(
      new Error('Failed to launch xdg-open for https://iam.corp.example/authorize?state=secret-state&code_challenge=abc'),
      { code: 'ENOENT' },
    );
  };
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];
  assert.deepEqual(
    window.page.webContents.open({ url: 'https://iam.corp.example/authorize?state=secret-state&code_challenge=abc' }),
    { action: 'deny' },
  );
  // Let the rejected promise microtask settle and append to the diagnostic log.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const content = readFileSync(diagnosticLog, 'utf8');
  assert.match(content, /无法打开系统默认浏览器/);
  assert.match(content, /目标：https:\/\/iam\.corp\.example/);
  assert.match(content, /错误码：ENOENT/);
  assert.equal(content.includes('secret-state'), false);
  assert.equal(content.includes('code_challenge'), false);
});

test('desktop version upgrade and tray reset keep the old profile while the CLI maintenance lease is busy', { timeout: 10_000 }, async (t) => {
  for (const action of ['upgrade', 'reset']) await t.test(action, async (t) => {
    const root = temp(t);
    const env = { PATH: '/usr/bin', DSH_HOME: join(root, '.dsh'), LOCALAPPDATA: root };
    const profileDir = join(env.DSH_HOME, 'profiles', 'heluo-desktop');
    const markerPath = join(root, 'userData', 'first-run.json');
    const begin = new URL('../../../scripts/lib/cli-registration.mjs', import.meta.url).href;
    const assets = employeePackage(join(root, 'assets'), { cli: true, cliHelper: `
      import { beginCliUpdate as begin } from ${JSON.stringify(begin)};
      export const beginCliUpdate = (input) => begin({ ...input, home: ${JSON.stringify(root)} });
    ` }).directory;
    const dshVersion = '0.2.2-rc.5';
    writeFirstRunMarker(markerPath, {
      manifestDigest: identifyEmployeePackage({ candidates: [assets] }).manifestDigest, profile: 'heluo-desktop',
      dshVersion: action === 'upgrade' ? '0.1.2-rc.1' : dshVersion,
    });
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, 'profile.fixture'), 'preserve this profile');
    const release = beginCliUpdate({ session: 'desktop', profileDir, env, home: root });
    try {
      let installed = false;
      let afterReset = false;
      const resetFailure = Promise.withResolvers();
      const recorded = recordingLog();
      const log = {
        ...recorded,
        error(event, fields) {
          recorded.error(event, fields);
          if (afterReset && event === 'shell.failure') resetFailure.resolve(fields.code);
        },
      };
      const fx = world(t, {
        assets, markerPath, profile: 'heluo-desktop', profileDir, dshVersion, resolveEnv: async () => env, log,
        installer: async () => {
          installed = true;
          return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
        },
        spawnProfile: () => ({
          kill: () => {},
          exited: Promise.resolve({ code: 1, signal: null }),
          output: (async function* () {})(),
          errors: (async function* () {
            yield 'dsh: disabling profile plugin row "tools": Plugin @deepseek-ai/dsh-tools@0.1.2-rc.1 is incompatible with dsh 0.2.2-rc.5\ndsh: startup failed: 2 required plugins did not activate\n';
          })(),
        }),
      });
      const outcome = await fx.shell.outcome;
      if (action === 'upgrade') {
        assert.equal(outcome.code, 'IAM_CLI_REGISTRATION_BUSY');
      } else {
        assert.equal(outcome.code, 'PROFILE_INCOMPATIBLE');
        const reset = fx.trays[0].menu.find(({ label }) => label === '重置桌面配置并重试');
        afterReset = true;
        reset.click();
        assert.equal(await resetFailure.promise, 'IAM_CLI_REGISTRATION_BUSY');
        assert.ok(fx.trays[0].menu.some(({ label }) => label === '重置桌面配置并重试'));
      }
      assert.equal(installed, false);
      assert.equal(readFileSync(join(profileDir, 'profile.fixture'), 'utf8'), 'preserve this profile');
      assert.notEqual(readFirstRunMarker(markerPath), null);
      assert.deepEqual(readdirSync(dirname(profileDir)), ['heluo-desktop']);
    } finally {
      release();
    }
  });
});

test('upgrading dshVersion archives old profileDir before re-initializing, and PROFILE_INCOMPATIBLE recovers via tray reset', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  const digest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;

  // 1. Seed a legacy marker and profile directory from an older dsh runtime.
  writeFirstRunMarker(markerPath, { manifestDigest: digest, profile: 'heluo-desktop', dshVersion: '0.1.2-rc.1' });
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), '{"name":"legacy-profile"}');

  let installerRan = 0;
  let profileRemovedBeforeInstall = false;
  const fxUpgrade = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        installerRan += 1;
        profileRemovedBeforeInstall = !readdirSync(join(root, '.dsh', 'profiles')).includes('heluo-desktop');
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });
  const upgraded = await fxUpgrade.shell.outcome;
  assert.equal(upgraded.started, true);
  assert.equal(installerRan, 1);
  assert.equal(profileRemovedBeforeInstall, true);
  assert.equal(readFirstRunMarker(markerPath)?.dshVersion, '0.2.2-rc.5');

  // 2. If runtime still fails with PROFILE_INCOMPATIBLE, status page stays open with tray reset action.
  const root2 = temp(t);
  const markerPath2 = join(root2, 'userData', 'first-run.json');
  const profileDir2 = join(root2, '.dsh', 'profiles', 'heluo-desktop');
  const pkg2 = employeePackage(join(root2, 'assets'), { version: '1.0.0' });
  const digest2 = identifyEmployeePackage({ candidates: [pkg2.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath2, { manifestDigest: digest2, profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5' });
  mkdirSync(profileDir2, { recursive: true });
  writeFileSync(join(profileDir2, 'package.json'), '{"name":"broken-profile"}');

  let attempts = 0;
  let resetInstallerCalls = 0;
  const fxRecover = world(t, {
    assets: pkg2.directory,
    markerPath: markerPath2,
    profile: 'heluo-desktop',
    profileDir: profileDir2,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        resetInstallerCalls += 1;
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
    spawnProfile: () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          kill: () => {},
          exited: Promise.resolve({ code: 1, signal: null }),
          output: (async function* () {})(),
          errors: (async function* () {
            yield 'dsh: disabling profile plugin row "tools": Plugin @deepseek-ai/dsh-tools@0.1.2-rc.1 is incompatible with dsh 0.2.2-rc.5\ndsh: startup failed: 2 required plugins did not activate\n';
          })(),
        };
      }
      return webProfile().handle;
    },
  });

  const initialOutcome = await fxRecover.shell.outcome;
  assert.deepEqual(initialOutcome, { started: false, code: 'PROFILE_INCOMPATIBLE', retryable: true });
  const resetItem = fxRecover.trays[0].menu.find((item) => item.label === '重置桌面配置并重试');
  assert.ok(resetItem, 'tray menu should offer profile reset action');

  resetItem.click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(resetInstallerCalls, 1);
  assert.equal(attempts, 2);
  assert.equal(readdirSync(join(root2, '.dsh', 'profiles')).some((name) => name.startsWith('heluo-desktop.bak-')), true);

  // 3. Legacy marker without dshVersion starts normally when compatible and backfills dshVersion.
  const root3 = temp(t);
  const markerPath3 = join(root3, 'userData', 'first-run.json');
  const profileDir3 = join(root3, '.dsh', 'profiles', 'heluo-desktop');
  const pkg3 = employeePackage(join(root3, 'assets'), { version: '1.0.0' });
  const digest3 = identifyEmployeePackage({ candidates: [pkg3.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath3, { manifestDigest: digest3, profile: 'heluo-desktop' });
  mkdirSync(profileDir3, { recursive: true });
  writeFileSync(join(profileDir3, 'package.json'), '{"name":"compatible-legacy"}');

  let legacyInstallerCalls = 0;
  const fxLegacyOk = world(t, {
    assets: pkg3.directory,
    markerPath: markerPath3,
    profile: 'heluo-desktop',
    profileDir: profileDir3,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        legacyInstallerCalls += 1;
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });
  assert.equal((await fxLegacyOk.shell.outcome).started, true);
  assert.equal(legacyInstallerCalls, 0);
  assert.equal(readFirstRunMarker(markerPath3)?.dshVersion, '0.2.2-rc.5');

  // 4. Tray reset refuses to archive profile if assets are broken, and succeeds when secret was already consumed.
  const root4 = temp(t);
  const markerPath4 = join(root4, 'userData', 'first-run.json');
  const profileDir4 = join(root4, '.dsh', 'profiles', 'heluo-desktop');
  const pkg4 = employeePackage(join(root4, 'assets'), { version: '1.0.0' });
  const digest4 = identifyEmployeePackage({ candidates: [pkg4.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath4, { manifestDigest: digest4, profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5' });
  mkdirSync(profileDir4, { recursive: true });
  writeFileSync(join(profileDir4, 'package.json'), '{"name":"old"}');
  pkg4.consumeSecret();
  const savedSums = readFileSync(join(pkg4.directory, 'SHA256SUMS'), 'utf8');
  writeFileSync(join(pkg4.directory, 'SHA256SUMS'), '0000000000000000000000000000000000000000000000000000000000000000  employee-manifest.json\n');

  let attempts4 = 0;
  let resetCalls4 = 0;
  const fxBrokenAssets = world(t, {
    assets: pkg4.directory,
    markerPath: markerPath4,
    profile: 'heluo-desktop',
    profileDir: profileDir4,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        resetCalls4 += 1;
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
    spawnProfile: () => {
      attempts4 += 1;
      if (attempts4 === 1) {
        return {
          kill: () => {},
          exited: Promise.resolve({ code: 1, signal: null }),
          output: (async function* () {})(),
          errors: (async function* () {
            yield 'dsh: disabling profile plugin row "tools": Plugin @deepseek-ai/dsh-tools@0.1.2-rc.1 is incompatible with dsh 0.2.2-rc.5\ndsh: startup failed: 2 required plugins did not activate\n';
          })(),
        };
      }
      return webProfile().handle;
    },
  });
  assert.deepEqual(await fxBrokenAssets.shell.outcome, { started: false, code: 'PROFILE_INCOMPATIBLE', retryable: true });
  fxBrokenAssets.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(resetCalls4, 0);
  assert.equal(readdirSync(join(root4, '.dsh', 'profiles')).includes('heluo-desktop'), true);

  // Restore valid SHA256SUMS (with secret already consumed) and reset succeeds.
  writeFileSync(join(pkg4.directory, 'SHA256SUMS'), savedSums);
  fxBrokenAssets.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(resetCalls4, 1);
  assert.equal(attempts4, 2);

  // 5. Consecutive failed resets preserve the original backup until a rebuilt profile actually starts.
  const root5 = temp(t);
  const markerPath5 = join(root5, 'userData', 'first-run.json');
  const profileDir5 = join(root5, '.dsh', 'profiles', 'heluo-desktop');
  const pkg5 = employeePackage(join(root5, 'assets'), { version: '1.0.0' });
  const digest5 = identifyEmployeePackage({ candidates: [pkg5.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath5, { manifestDigest: digest5, profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5' });
  mkdirSync(profileDir5, { recursive: true });
  writeFileSync(join(profileDir5, 'original.txt'), 'original-profile');

  let tick = 1700000010000;
  let clockCall = 0;
  let attempts5 = 0;
  const fxConsecutive = world(t, {
    assets: pkg5.directory,
    markerPath: markerPath5,
    profile: 'heluo-desktop',
    profileDir: profileDir5,
    dshVersion: '0.2.2-rc.5',
    now: () => {
      clockCall += 1;
      // Simulate clock rollback on subsequent reset so the second archive has a smaller timestamp.
      return new Date(clockCall === 1 ? tick : tick - clockCall * 1000);
    },
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        mkdirSync(profileDir5, { recursive: true });
        writeFileSync(join(profileDir5, 'rebuilt.txt'), `attempt-${attempts5}`);
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
    spawnProfile: () => {
      attempts5 += 1;
      if (attempts5 <= 3) {
        return {
          kill: () => {},
          exited: Promise.resolve({ code: 1, signal: null }),
          output: (async function* () {})(),
          errors: (async function* () {
            yield 'dsh: disabling profile plugin row "tools": Plugin @deepseek-ai/dsh-tools@0.1.2-rc.1 is incompatible with dsh 0.2.2-rc.5\ndsh: startup failed: 2 required plugins did not activate\n';
          })(),
        };
      }
      return webProfile().handle;
    },
  });

  assert.deepEqual(await fxConsecutive.shell.outcome, { started: false, code: 'PROFILE_INCOMPATIBLE', retryable: true });
  // First reset archives original profile and fails startup.
  fxConsecutive.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Second reset also fails startup; original backup must still exist alongside the second archive.
  fxConsecutive.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const backupsWhileFailing = readdirSync(join(root5, '.dsh', 'profiles')).filter((name) => name.startsWith('heluo-desktop.bak-')).sort();
  assert.equal(backupsWhileFailing.length, 2);
  const originalBackup = backupsWhileFailing.find((name) => readdirSync(join(root5, '.dsh', 'profiles', name)).includes('original.txt'));
  assert.ok(originalBackup, 'original backup should remain after consecutive failed resets');
  assert.equal(readFileSync(join(root5, '.dsh', 'profiles', originalBackup, 'original.txt'), 'utf8'), 'original-profile');
  // Third reset succeeds and rotates older managed backups down to 1, keeping the original backup.
  fxConsecutive.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const backupsAfterSuccess = readdirSync(join(root5, '.dsh', 'profiles')).filter((name) => name.startsWith('heluo-desktop.bak-'));
  assert.deepEqual(backupsAfterSuccess, [originalBackup]);
  assert.equal(attempts5, 4);
});

test('a successful reopen after a failed profile upgrade keeps the pre-upgrade backup', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profiles = join(root, 'dsh', 'profiles');
  const profile = 'heluo-desktop';
  const profileDir = join(profiles, profile);
  const previousBackup = join(profiles, `${profile}.bak-1900000000000`);
  const manualBackup = join(profiles, `${profile}.bak-manual`);
  const originalBackup = join(profiles, `${profile}.bak-1800000000000`);
  const pkg = employeePackage(join(root, 'assets'));
  const manifestDigest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;
  writeFirstRunMarker(markerPath, { manifestDigest, profile, dshVersion: '0.2.1-rc.3' });
  for (const directory of [profileDir, previousBackup, manualBackup]) mkdirSync(directory, { recursive: true });
  writeFileSync(join(profileDir, 'original.txt'), 'pre-upgrade profile');

  const options = { assets: pkg.directory, markerPath, profile, profileDir, dshVersion: '0.2.2-rc.5' };
  const installer = async () => {
    mkdirSync(profileDir, { recursive: true });
    return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
  };
  const blocked = () => world(t, {
    ...options,
    now: () => new Date(1800000000000),
    installer,
    spawnProfile: () => {
      const stuck = stuckProfile({ stderr: ['Error: listen EADDRINUSE: address already in use 127.0.0.1:30810\n'] });
      setImmediate(() => stuck.exit({ code: 1, signal: null }));
      return stuck.handle;
    },
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const app = blocked();
    assert.deepEqual(await app.shell.outcome, { started: false, code: 'PORT_CONFLICT', retryable: true });
    assert.equal(readFirstRunMarker(markerPath)?.dshVersion, options.dshVersion);
    assert.equal(readFileSync(join(originalBackup, 'original.txt'), 'utf8'), 'pre-upgrade profile');
    assert.ok(existsSync(previousBackup));
  }

  const reopened = world(t, options);
  assert.equal((await reopened.shell.outcome).started, true);
  assert.ok(existsSync(originalBackup), 'the pre-upgrade backup must survive the successful reopen');
  assert.equal(existsSync(previousBackup), false);
  assert.ok(existsSync(manualBackup));

  // An older shell can archive a profile without writing our recovery record.
  const laterUntrackedBackup = join(profiles, `${profile}.bak-1800000001000`);
  mkdirSync(laterUntrackedBackup);
  writeFileSync(join(laterUntrackedBackup, 'newer.txt'), 'newer profile archived by an older shell');
  assert.equal((await world(t, options).shell.outcome).started, true);
  assert.equal(readFileSync(join(laterUntrackedBackup, 'newer.txt'), 'utf8'), 'newer profile archived by an older shell');

  // A later upgrade starts a new recovery and keeps the most recent working profile.
  writeFileSync(join(profileDir, 'current.txt'), 'last working profile');
  const laterUpgrade = world(t, {
    ...options, installer, dshVersion: '0.2.3', now: () => new Date(1700000000000),
  });
  assert.equal((await laterUpgrade.shell.outcome).started, true);
  const newBackup = join(profiles, `${profile}.bak-1700000000000`);
  assert.equal(readFileSync(join(newBackup, 'current.txt'), 'utf8'), 'last working profile');
  assert.equal(existsSync(originalBackup), false);
  assert.ok(existsSync(manualBackup));
});

test('window opens immediately with status.html before resolveEnv finishes; daily start uses state=starting and first-run advances steps 1->2->3', async (t) => {
  let releaseEnv;
  const envPromise = new Promise((r) => { releaseEnv = r; });
  const first = world(t, {
    resolveEnv: () => envPromise,
  });
  await tick();
  await tick();
  assert.equal(first.windows.length, 1, 'window must open before resolveEnv settles');
  assert.equal(first.windows[0].options.title, '小原 Work');
  assert.equal(first.trays[0].toolTip, '小原 Work');
  assert.equal(first.windows[0].page.webContents.fileLoads[0].query.state, 'initializing');
  assert.equal(first.windows[0].page.webContents.fileLoads[0].query.step, '1');
  releaseEnv({ PATH: '/usr/bin' });
  assert.equal((await first.shell.outcome).started, true);
  const probes = first.windows[0].page.webContents.probes ?? [];
  assert.ok(probes.includes('window.__heluoSetStep?.(1)'));
  assert.ok(probes.includes('window.__heluoSetStep?.(2)'));
  assert.ok(probes.includes('window.__heluoSetStep?.(3)'));

  // Daily non-first-run start shows lightweight state=starting and does not push step=3.
  let releaseDailyEnv;
  const dailyEnvPromise = new Promise((r) => { releaseDailyEnv = r; });
  const daily = world(t, {
    assets: first.pkg.directory,
    markerPath: join(first.root, 'userData', 'first-run.json'),
    resolveEnv: () => dailyEnvPromise,
  });
  await tick();
  await tick();
  assert.equal(daily.windows.length, 1);
  assert.equal(daily.windows[0].page.webContents.fileLoads[0].query.state, 'starting');
  releaseDailyEnv({ PATH: '/usr/bin' });
  assert.equal((await daily.shell.outcome).started, true);
  assert.equal((daily.windows[0].page.webContents.probes ?? []).includes('window.__heluoSetStep?.(3)'), false);
});

test('a matching marker still initializes a missing profile from the resolved child environment', async (t) => {
  const root = temp(t);
  const childHome = join(root, 'child-dsh');
  const profileDir = join(childHome, 'profiles', 'heluo-desktop');
  const markerPath = join(root, 'userData', 'first-run.json');
  const pkg = employeePackage(join(root, 'assets'));
  const manifestDigest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;
  const dshVersion = '0.2.2-rc.5';
  writeFirstRunMarker(markerPath, { manifestDigest, profile: 'heluo-desktop', dshVersion });
  const environment = Promise.withResolvers();
  const fx = world(t, {
    assets: pkg.directory, markerPath, profile: 'heluo-desktop', dshVersion,
    resolveEnv: () => environment.promise,
    resolveProfileDir: (env) => join(env.DSH_HOME, 'profiles', 'heluo-desktop'),
    installer: async ({ env }) => {
      assert.equal(env.DSH_HOME, childHome);
      mkdirSync(profileDir, { recursive: true });
      return { code: 0, result: { ok: true } };
    },
    spawnProfile: () => {
      assert.ok(existsSync(profileDir), 'enterprise setup precedes the web profile start');
      return webProfile().handle;
    },
  });
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads[0].query.state, 'starting');
  assert.equal(existsSync(profileDir), false);
  environment.resolve({ DSH_HOME: childHome });
  assert.equal((await fx.shell.outcome).started, true);
  assert.ok(page.fileLoads.some(({ query }) => query.state === 'initializing'));
  assert.equal(readFirstRunMarker(markerPath).dshVersion, dshVersion);
});

test('profile upgrade keeps fallback copies through connection and HTTP errors until the workspace loads', async (t) => {
  const root = temp(t);
  const profiles = join(root, 'profiles');
  const profileDir = join(profiles, 'heluo-desktop');
  const priorBackup = `${profileDir}.bak-1690000000000`;
  const markerPath = join(root, 'userData', 'first-run.json');
  const pkg = employeePackage(join(root, 'assets'));
  const manifestDigest = identifyEmployeePackage({ candidates: [pkg.directory] }).manifestDigest;
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(priorBackup);
  writeFileSync(join(profileDir, 'old-profile.txt'), 'original configuration');
  writeFirstRunMarker(markerPath, { manifestDigest, profile: 'heluo-desktop', dshVersion: '0.1.2-rc.1' });
  const firstLoad = Promise.withResolvers();
  let loads = 0;
  const fx = world(t, {
    assets: pkg.directory, markerPath, profile: 'heluo-desktop', profileDir, dshVersion: '0.2.2-rc.5',
    electron: {
      workspaceLoad: () => (++loads === 1 ? firstLoad.promise : undefined),
      workspaceStatus: () => loads === 2 ? 503 : 200,
    },
    installer: async () => {
      mkdirSync(profileDir, { recursive: true });
      return { code: 0, result: { ok: true } };
    },
    spawnProfile: () => {
      const running = webProfile();
      return { ...running.handle, kill: () => running.exit() };
    },
  });
  const backups = () => readdirSync(profiles).filter((name) => name.startsWith('heluo-desktop.bak-')).sort();
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(backups().length, 2, 'runtime readiness is not a usable workspace');
  firstLoad.reject(Object.assign(new Error('connection refused'), { code: 'ERR_CONNECTION_REFUSED' }));
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-workspace');
  assert.equal(backups().length, 2);

  async function retryFromStatus() {
    const { path, query } = page.fileLoads.at(-1);
    const statusUrl = pathToFileURL(resolve(path));
    statusUrl.search = new URLSearchParams(query).toString();
    statusUrl.hash = '#heluo-retry';
    page.own['did-navigate-in-page']({}, statusUrl.href, true);
    await tick();
  }

  await retryFromStatus();
  assert.equal(loads, 2);
  assert.equal(backups().length, 2, 'loading a same-origin 503 page must not rotate the backups');
  const backupStatePath = `${profileDir}.backup.json`;
  assert.equal(JSON.parse(readFileSync(backupStatePath, 'utf8')).startupConfirmed, false);
  assert.equal(page.fileLoads.at(-1).query.code, 'WORKSPACE_HTTP_ERROR');
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-workspace');

  await retryFromStatus();
  assert.equal(loads, 3);
  assert.equal(backups().length, 1);
  assert.equal(readFileSync(join(profiles, backups()[0], 'old-profile.txt'), 'utf8'), 'original configuration');
  assert.equal(JSON.parse(readFileSync(backupStatePath, 'utf8')).startupConfirmed, true);
});

test('the packaged startup and recovery page uses the employee product name', () => {
  const page = readFileSync(new URL('../resources/status.html', import.meta.url), 'utf8');
  assert.match(page, /<title>小原 Work<\/title>/u);
  assert.match(page, /正在启动小原 Work/u);
  assert.match(page, /小原 Work 图标/u);
  assert.match(page, /小原 Work 诊断信息/u);
  assert.doesNotMatch(page, /河洛/u);
});

test('the status page renders the dedicated XiaoYuan mascot, failed variant, collapsed details, and diagnose action', () => {
  const page = readFileSync(new URL('../resources/status.html', import.meta.url), 'utf8');
  assert.match(page, /<img id="mascot" class="mascot" src="\.\/xiaoyuan\.png" alt="">/u);
  assert.doesNotMatch(page, /<div class="mark">小原 Work<\/div>/u);
  assert.match(page, /mascot\.src\s*=\s*'\.\/xiaoyuan-failed\.png'/u);
  assert.match(page, /mascot\.src\s*=\s*'\.\/tray\.png'/u);
  assert.doesNotMatch(page, /<svg\b/u);
  assert.doesNotMatch(page, /id="steps"|id="step-tray"|id="step-network"/u);
  assert.match(page, /<details id="more" class="more" hidden>/u);
  assert.doesNotMatch(page, /<details\b[^>]*\bopen\b/u);
  assert.match(page, /id="diagnose-btn"[^>]*>一键诊断<\/button>/u);
  assert.match(page, /triggerShellSignal\('#heluo-diagnose'\)/u);
});

test('a status load replaced by the workspace cannot show it before it finishes loading', async (t) => {
  const done = world(t);
  await done.shell.outcome;
  const daily = { assets: done.pkg.directory, markerPath: join(done.root, 'userData', 'first-run.json') };
  for (const completes of [false, true]) {
    const status = Promise.withResolvers();
    const workspace = Promise.withResolvers();
    const fx = world(t, { ...daily, electron: { statusLoad: status.promise, workspaceLoad: workspace.promise } });
    assert.equal((await fx.shell.outcome).started, true);
    const [window] = fx.windows;
    assert.equal(window.page.webContents.loads.length, 1, 'the workspace navigation has started');
    assert.equal(window.visible, false);
    if (completes) status.resolve();
    else status.reject(new Error('ERR_ABORTED'));
    await tick();
    assert.equal(window.visible, false, 'only the current navigation gets to show the window');
    assert.equal(window.page.webContents.focusCount, undefined);
    window.page.webContents.currentUrl = LAUNCH;
    window.page.webContents.emit('did-navigate', {}, LAUNCH, 200);
    workspace.resolve();
    await tick();
    assert.equal(window.visible, true);
    assert.equal(window.page.webContents.focusCount, 1);
  }
});

test('in-page retry matches the loaded status page host and path and stops after workspace loads', async (t) => {
  let firstRunShouldFail = true;
  let attempts = 0;
  const fx = world(t, {
    installer: async () => {
      attempts += 1;
      return firstRunShouldFail
        ? { code: 1, lines: [], warnings: [], result: { ok: false, error: { code: 'IAM_DISCOVERY_FAILED', message: 'offline' } } }
        : { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const page = fx.windows[0].page.webContents;
  const { path, query } = page.fileLoads.at(-1);
  const statusUrl = pathToFileURL(resolve(path));
  statusUrl.search = new URLSearchParams(query).toString();
  statusUrl.hash = '#heluo-retry';
  const otherHost = new URL(statusUrl);
  otherHost.hostname = 'assets.corp.example';
  // A different host or file path and a non-file URL are ignored.
  page.own['did-navigate-in-page']({}, otherHost.href, true);
  page.own['did-navigate-in-page']({}, 'https://evil.corp.example/#heluo-retry', true);
  page.own['did-navigate-in-page']({}, 'file:///tmp/other.html#heluo-retry', true);
  await tick();
  assert.equal(attempts, 1);

  page.own['did-navigate-in-page']({}, statusUrl.href, false);
  await tick();
  assert.equal(fx.processes.length, 0, 'a matching file signal from a subframe is ignored');

  // Valid status page hash triggers retryFirstRun.
  const waitFor = (predicate, label, timeoutMs = 5000) => new Promise((resolveWait, rejectWait) => {
    const deadline = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      if (predicate()) { clearInterval(timer); resolveWait(); return; }
      if (Date.now() >= deadline) { clearInterval(timer); rejectWait(new Error(`timed out waiting for ${label}`)); }
    }, 5);
  });
  firstRunShouldFail = false;
  const encodedStatusUrl = new URL(statusUrl);
  encodedStatusUrl.pathname = statusUrl.pathname.replace(/\/status\.html$/, '/%73tatus.html');
  assert.notEqual(encodedStatusUrl.pathname, statusUrl.pathname);
  page.own['did-navigate-in-page']({}, encodedStatusUrl.href, true);
  await waitFor(() => page.loads.length > 0 && fx.processes.length === 1, 'first-run retry workspace load');
  assert.equal(attempts, 2);
  assert.equal(page.loads.length, 1);

  // Once on workspace (onStatusPage === false), #heluo-retry is permanently ignored.
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  await tick();
  assert.equal(attempts, 2);
});

test('forced update routes expose only available actions, support #heluo-apply-update, and enter workspace if force is revoked', async (t) => {
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  let phase = 'downloading';
  let finishDownload;
  let finishCheck;
  let checks = 0;
  let downloads = 0;
  let applied = false;
  const updater = {
    getAction: () => 'install-nsis',
    checkForUpdates: async () => {
      checks += 1;
      if (phase === 'checking') return new Promise((resolveCheck) => { finishCheck = resolveCheck; });
      if (phase === 'revoked') return { status: 'idle' };
      return { status: 'available', available: { version: '0.5.0', force: true } };
    },
    downloadUpdate: async () => {
      downloads += 1;
      if (phase === 'downloading') return new Promise((resolveDownload) => { finishDownload = resolveDownload; });
      if (phase === 'download-fail') return { status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } };
      return { status: 'ready', available: { version: '0.5.0', force: true }, downloadedPath: '/tmp/up.exe' };
    },
    applyUpdate: async () => {
      applied = true;
      return { action: 'nsis-install' };
    },
  };
  const fx = world(t, { updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  const page = fx.windows[0].page.webContents;
  const loads = page.fileLoads;
  assert.equal(loads.at(-1).query.action, undefined, 'downloading state has no available action');
  const trayRetry = (fixture = fx) => fixture.trays[0].menu.find((item) => item.label === '重试下载更新');
  const prematureRetry = trayRetry();
  phase = 'revoked';
  prematureRetry?.click();
  page.own['did-navigate-in-page']({}, `${statusUrl}#heluo-retry`, true);
  await tick();
  assert.equal(checks, 1, 'the initial forced download blocks all retry entry points');
  assert.equal(downloads, 1);
  assert.equal(fx.processes.length, 0);
  assert.equal(prematureRetry, undefined, 'the tray does not advertise an unavailable action');
  finishDownload({ status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } });
  await tick();
  assert.equal(loads.at(-1).query.action, 'retry-update');
  const afterFailure = trayRetry();
  assert.ok(afterFailure);
  phase = 'checking';
  afterFailure.click();
  afterFailure.click();
  await tick();
  assert.equal(checks, 2, 'a saved menu action cannot start a duplicate check');
  assert.equal(trayRetry(), undefined);
  assert.equal(loads.at(-1).query.action, undefined);
  finishCheck({ status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } });
  await tick();
  assert.ok(trayRetry(), 'a failed check restores the retry action');

  // Retry via #heluo-retry succeeds download -> action=apply-update -> #heluo-apply-update quits.
  phase = 'download-ready';
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-retry`, true);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(loads.at(-1).query.action, 'apply-update');
  fx.answerNext(0);
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-apply-update`, true);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(applied, true);
  assert.equal(fx.log.at(-1), 'quit');

  // Inconclusive checks retain the force gate and leave both retry entry points.
  phase = 'download-fail';
  const fx2 = world(t, { updater });
  assert.deepEqual(await fx2.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  const recoveryPage = fx2.windows[0].page.webContents;
  phase = 'checking';
  for (const checked of [{ status: 'checking' }, { status: 'available', available: { version: '0.5.0' } }, null]) {
    recoveryPage.own['did-navigate-in-page']({}, `${recoveryPage.getURL()}#heluo-retry`, true);
    finishCheck(checked);
    await tick();
    assert.equal(fx2.processes.length, 0, 'an inconclusive check must not start the workspace');
    assert.equal(recoveryPage.fileLoads.at(-1).query.code, 'UPDATE_REQUIRED');
    assert.equal(recoveryPage.fileLoads.at(-1).query.action, 'retry-update');
    assert.ok(trayRetry(fx2));
  }

  // A completed check confirming no newer version recovers into the workspace.
  phase = 'revoked';
  const checksBeforeRecovery = checks;
  recoveryPage.own['did-navigate-in-page']({}, `${recoveryPage.getURL()}#heluo-retry`, true);
  await new Promise((resolveWait, rejectWait) => {
    const deadline = Date.now() + 5000;
    const timer = setInterval(() => {
      if (fx2.windows[0].page.webContents.loads.length > 0) { clearInterval(timer); resolveWait(); return; }
      if (Date.now() >= deadline) { clearInterval(timer); rejectWait(new Error('timed out waiting for revoked forced-update recovery')); }
    }, 5);
  });
  assert.equal(fx2.windows[0].page.webContents.loads.length, 1);
  assert.equal(checks - checksBeforeRecovery, 1, 'workspace startup reuses the check that lifted the forced update');
});

test('non-first-run PORT_CONFLICT preserves runtime snapshot in log and recovers via #heluo-retry', async (t) => {
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const done = world(t);
  await done.shell.outcome;
  const logPath = join(temp(t), 'logs', 'first-run.log');
  let failOnce = true;
  const fx = world(t, {
    assets: done.pkg.directory,
    markerPath: join(done.root, 'userData', 'first-run.json'),
    diagnosticLog: logPath,
    spawnProfile: () => {
      if (failOnce) {
        failOnce = false;
        const stuck = stuckProfile({ stderr: ['Error: listen EADDRINUSE: address already in use 127.0.0.1:30810\n'] });
        setImmediate(() => stuck.exit({ code: 1, signal: null }));
        return stuck.handle;
      }
      const ok = webProfile();
      fx.processes.push(ok);
      return ok.handle;
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'PORT_CONFLICT', retryable: true });
  const logText = readFileSync(logPath, 'utf8');
  assert.match(logText, /PORT_CONFLICT/);
  assert.match(logText, /EADDRINUSE/);
  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-retry`, true);
  await new Promise((resolveWait, rejectWait) => {
    const deadline = Date.now() + 5000;
    const timer = setInterval(() => {
      if (fx.windows[0].page.webContents.loads.length > 0) { clearInterval(timer); resolveWait(); return; }
      if (Date.now() >= deadline) { clearInterval(timer); rejectWait(new Error('timed out waiting for PORT_CONFLICT retry recovery')); }
    }, 5);
  });
  assert.equal(fx.windows[0].page.webContents.loads.length, 1);
});

/** A stand-in for the runtime lease store: what was saved, what was dropped. */
function fakeRuntimePidStore() {
  const state = { saves: [], clears: 0, record: null };
  return {
    state,
    save: (record) => {
      state.saves.push(record);
      state.record = record;
      return true;
    },
    load: () => state.record,
    clear: () => {
      state.clears += 1;
      state.record = null;
      return true;
    },
  };
}

/** A stand-in for the orphan reclaimer with canned answers and the calls it saw. */
function fakeOrphanReclaim({ lease = { status: 'none', source: 'lease' }, byPort = { status: 'none', source: 'port' } } = {}) {
  const calls = [];
  return {
    calls,
    reclaimFromLease: async () => {
      calls.push('lease');
      return lease;
    },
    reclaimByPort: async () => {
      calls.push('port');
      return byPort;
    },
  };
}

/** A spawn that fails once with the address-in-use report, then serves the workspace. */
function conflictThenServe(fx, attempts) {
  return () => {
    attempts.count += 1;
    if (attempts.count === 1) {
      const stuck = stuckProfile({ stderr: ['Error: listen EADDRINUSE: address already in use 127.0.0.1:30810\n'] });
      setImmediate(() => stuck.exit({ code: 1, signal: null }));
      return stuck.handle;
    }
    const ok = webProfile();
    fx.processes.push(ok);
    return ok.handle;
  };
}

test('the runtime lease follows the profile process: written at spawn, dropped at exit, checked before the next spawn', async (t) => {
  const store = fakeRuntimePidStore();
  const reclaimer = fakeOrphanReclaim();
  const fx = world(t, { profile: 'heluo-desktop', port: '30810', runtimePidStore: store, orphanReclaim: reclaimer });
  assert.equal((await fx.shell.outcome).started, true);
  assert.deepEqual(reclaimer.calls, ['lease']);
  const [saved] = store.state.saves;
  assert.equal(saved.pid, fx.processes[0].pid);
  assert.deepEqual(
    { profile: saved.profile, port: saved.port, execPath: saved.execPath },
    { profile: 'heluo-desktop', port: '30810', execPath: '/apps/electron' },
  );
  assert.equal(store.state.clears, 0);
  // The process leaves; the record goes with it, so a lease that survives the
  // boot names a process nobody saw leave.
  fx.processes[0].exit({ code: null, signal: 'SIGKILL' });
  await tick();
  assert.equal(store.state.clears, 1);
  assert.equal(store.state.record, null);
});

test('a leftover named by the lease is reclaimed before the workspace starts', async (t) => {
  const reclaimer = fakeOrphanReclaim({ lease: { status: 'reclaimed', pid: 1234, source: 'lease' } });
  const fx = world(t, { profile: 'heluo-desktop', port: '30810', orphanReclaim: reclaimer });
  assert.equal((await fx.shell.outcome).started, true);
  assert.deepEqual(reclaimer.calls, ['lease']);
  const [line] = toldOf(fx, 'runtime.orphan-reclaimed');
  assert.match(line, /1234/);
  assert.match(line, /"source":"lease"/);
});

test('a stale lease is reported and the workspace starts anyway', async (t) => {
  const reclaimer = fakeOrphanReclaim({ lease: { status: 'gone', pid: 555, source: 'lease' } });
  const fx = world(t, { profile: 'heluo-desktop', port: '30810', orphanReclaim: reclaimer });
  assert.equal((await fx.shell.outcome).started, true);
  assert.match(toldOf(fx, 'runtime.orphan-lease-stale')[0], /555/);
});

test('a port conflict with a verified leftover is reclaimed once and the workspace restarts on its own', async (t) => {
  const logPath = join(temp(t), 'logs', 'first-run.log');
  const reclaimer = fakeOrphanReclaim({ byPort: { status: 'reclaimed', pid: 999, source: 'port' } });
  const attempts = { count: 0 };
  const spawns = [];
  const fx = world(t, {
    profile: 'heluo-desktop', port: '30810', orphanReclaim: reclaimer, diagnosticLog: logPath,
    spawnProfile: () => {
      attempts.count += 1;
      if (attempts.count === 1) {
        const stuck = stuckProfile({ stderr: ['Error: listen EADDRINUSE: address already in use 127.0.0.1:30810\n'] });
        setImmediate(() => stuck.exit({ code: 1, signal: null }));
        return stuck.handle;
      }
      const ok = webProfile();
      spawns.push(ok);
      fx.processes.push(ok);
      return ok.handle;
    },
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(attempts.count, 2, 'the same runtime restarts once after the reclaim');
  assert.deepEqual(reclaimer.calls, ['lease', 'port']);
  assert.equal(toldOf(fx, 'runtime.orphan-reclaimed').length, 1);
  const logText = readFileSync(logPath, 'utf8');
  assert.match(logText, /本机端口冲突/);
  assert.match(logText, /已回收/);
});

test('a port held by a foreign program is never signalled; the status page says what to do', async (t) => {
  const logPath = join(temp(t), 'logs', 'first-run.log');
  const reclaimer = fakeOrphanReclaim({ byPort: { status: 'not-owned', pid: 4242, source: 'port' } });
  const attempts = { count: 0 };
  const fx = world(t, {
    profile: 'heluo-desktop', port: '30810', orphanReclaim: reclaimer, diagnosticLog: logPath,
    spawnProfile: (function make() {
      let count = 0;
      return () => {
        count += 1;
        attempts.count = count;
        const stuck = stuckProfile({ stderr: ['Error: listen EADDRINUSE: address already in use 127.0.0.1:30810\n'] });
        setImmediate(() => stuck.exit({ code: 1, signal: null }));
        return stuck.handle;
      };
    })(),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'PORT_CONFLICT', retryable: true });
  assert.equal(attempts.count, 1, 'the shell must not retry past a foreign occupant');
  assert.deepEqual(reclaimer.calls, ['lease', 'port']);
  assert.match(toldOf(fx, 'runtime.port-owned-by-other')[0], /4242/);
  const logText = readFileSync(logPath, 'utf8');
  assert.match(logText, /其他程序（进程 4242），未做处理/);
  const [failed] = fx.windows[0].page.webContents.fileLoads.filter(({ query }) => query?.code === 'PORT_CONFLICT');
  assert.match(failed.query.remedy, /其他程序占用/);
});

test('a reclaim that cannot probe leaves the conflict on the status page', async (t) => {
  const reclaimer = fakeOrphanReclaim({ byPort: { status: 'unavailable', source: 'port' } });
  const attempts = { count: 0 };
  const fx = world(t, {
    profile: 'heluo-desktop', port: '30810', orphanReclaim: reclaimer,
    spawnProfile: (function make() {
      let count = 0;
      return () => {
        count += 1;
        attempts.count = count;
        const stuck = stuckProfile({ stderr: ['Error: listen EADDRINUSE: address already in use 127.0.0.1:30810\n'] });
        setImmediate(() => stuck.exit({ code: 1, signal: null }));
        return stuck.handle;
      };
    })(),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'PORT_CONFLICT', retryable: true });
  assert.equal(attempts.count, 1);
  assert.match(toldOf(fx, 'runtime.orphan-reclaim-failed')[0], /unavailable/);
});

test('a failing reclaim check never blocks the workspace start', async (t) => {
  const reclaimer = {
    reclaimFromLease: async () => {
      throw Object.assign(new Error('probe broke'), { code: 'EIO' });
    },
    reclaimByPort: async () => ({ status: 'none', source: 'port' }),
  };
  const fx = world(t, { profile: 'heluo-desktop', port: '30810', orphanReclaim: reclaimer });
  assert.equal((await fx.shell.outcome).started, true);
  const [line] = toldOf(fx, 'runtime.orphan-reclaim-failed');
  assert.match(line, /EIO/);
});

test('a lease that cannot be written is reported once and the workspace starts', async (t) => {
  const store = { save: () => false, load: () => null, clear: () => true };
  const fx = world(t, { profile: 'heluo-desktop', port: '30810', runtimePidStore: store });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(toldOf(fx, 'runtime.pid-lease-unwritable').length, 1);
});

test('all platforms including linux sync window and content backgroundColor on nativeTheme update', async (t) => {
  const fx = world(t, { electron: { platform: 'linux' } });
  assert.equal((await fx.shell.outcome).started, true);
  const [window] = fx.windows;
  const [content] = fx.views;
  assert.equal(window.options.backgroundColor, LIGHT_BACKGROUND);
  assert.equal(content.backgroundColors?.[0], LIGHT_BACKGROUND);
  fx.emitThemeUpdated(true);
  assert.equal(window.backgroundColors?.at(-1), DARK_BACKGROUND);
  assert.equal(content.backgroundColors?.at(-1), DARK_BACKGROUND);
  assert.equal(window.titleBarOverlays, undefined, 'linux must not call setTitleBarOverlay');
});

test('IAM failure exposes diagnosis, records DNS timeout, and allows another probe', async (t) => {
  const root = temp(t);
  const log = join(root, 'logs', 'first-run.log');
  const now = () => new Date('2026-12-03T02:20:00.000Z');
  const probed = [];
  const pendingLookup = Promise.withResolvers();
  let tcpAttempts = 0;
  let shouldPassSetup = false;
  const fx = world(t, {
    diagnosticLog: log,
    now,
    installer: async () => (shouldPassSetup
      ? { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }
      : {
        code: 1,
        lines: [],
        warnings: [],
        result: {
          ok: false,
          error: {
            code: 'IAM_DISCOVERY_FAILED',
            message: 'init: 读取 IAM Discovery 失败（fetch failed）：https://idp.corp.example/x',
            next: '确认这台机器能访问企业 IAM 后重试。',
          },
        },
      }),
    probeIam: (url) => {
      probed.push(url);
      return probeIam(url, {
        now,
        lookup: async () => {
          if (probed.length === 1) return pendingLookup.promise;
          throw Object.assign(new Error('name not found'), { code: 'ENOTFOUND' });
        },
        connect: () => {
          tcpAttempts += 1;
          throw new Error('DNS failure must skip TCP');
        },
      });
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const page = fx.windows[0].page.webContents;
  const { path, query } = page.fileLoads.at(-1);
  assert.equal(query.diagnose, '1');

  const statusUrl = pathToFileURL(resolve(path));
  statusUrl.search = new URLSearchParams(query).toString();
  statusUrl.hash = '#heluo-diagnose';
  const diagnosisCall = 'window.__heluoSetDiagnosis?.(';
  const results = () => page.probes
    .filter((call) => call.startsWith(diagnosisCall))
    .map((call) => JSON.parse(call.slice(diagnosisCall.length, -1)));
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // Concurrent duplicate clicks while probing are ignored.
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  assert.deepEqual(probed, ['https://idp.corp.example/x']);
  t.mock.timers.tick(3000);
  await tick();
  const [timedOut] = results();
  assert.equal(timedOut?.verdict, 'dns', 'the shell publishes a result by the DNS deadline');
  assert.deepEqual(timedOut.checks.map(({ id, status, detail }) => [id, status, detail]), [
    ['dns', 'fail', 'ETIMEDOUT'],
    ['tcp', 'skipped', ''],
    ['http', 'skipped', ''],
  ]);
  const logText = readFileSync(log, 'utf8');
  assert.match(logText, /=== 2026-12-03T02:20:00\.000Z IAM 连通性诊断 ===/u);
  assert.match(logText, /✕ 域名解析：ETIMEDOUT/u);

  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  assert.deepEqual(probed, ['https://idp.corp.example/x', 'https://idp.corp.example/x']);
  await tick();
  assert.equal(results()[1]?.checks[0].detail, 'ENOTFOUND');
  pendingLookup.resolve([{ address: '192.0.2.10', family: 4 }]);
  await tick();
  assert.equal(tcpAttempts, 0, 'a timed-out lookup must not advance to TCP after resolving');
  assert.equal(results().length, 2, 'a late lookup must not replace the current result');

  // Subsequent retry succeeds; #heluo-diagnose after workspace loads must be ignored.
  shouldPassSetup = true;
  const retryUrl = new URL(statusUrl);
  retryUrl.hash = '#heluo-retry';
  page.own['did-navigate-in-page']({}, retryUrl.href, true);
  await tick();
  await tick();
  assert.equal(page.loads.length, 1);
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  await tick();
  assert.equal(probed.length, 2, 'diagnosis signal must be ignored once workspace has loaded');
});

test('a replacement IAM failure page can diagnose while the previous probe is pending', async (t) => {
  const older = Promise.withResolvers();
  const current = Promise.withResolvers();
  const probes = [older, current];
  let started = 0;
  const fx = world(t, {
    installer: async () => ({
      code: 1,
      lines: [],
      warnings: [],
      result: { ok: false, error: {
        code: 'IAM_DISCOVERY_FAILED',
        message: 'init: IAM Discovery 返回 HTTP 503：https://idp.corp.example/x',
      } },
    }),
    probeIam: () => probes[started++]?.promise,
  });
  assert.equal((await fx.shell.outcome).code, 'FIRST_RUN_FAILED');
  const page = fx.windows[0].page.webContents;
  const click = (hash) => {
    const { path, query } = page.fileLoads.at(-1);
    const url = pathToFileURL(resolve(path));
    url.search = new URLSearchParams(query).toString();
    url.hash = hash;
    page.own['did-navigate-in-page']({}, url.href, true);
  };
  const deliveries = () => page.probes.filter((call) => call.startsWith('window.__heluoSetDiagnosis?.('));

  click('#heluo-diagnose');
  assert.equal(started, 1);
  click('#heluo-retry');
  await tick();
  assert.equal(page.fileLoads.at(-1).query.diagnose, '1');
  click('#heluo-diagnose');
  assert.equal(started, 2, 'the replacement page starts a new probe');

  older.resolve({ verdict: 'dns', checks: [], hint: 'previous page' });
  await tick();
  assert.equal(deliveries().length, 0, 'the previous result never reaches the replacement page');
  click('#heluo-diagnose');
  assert.equal(started, 2, 'finishing the previous probe does not release the current page');
  current.resolve({ verdict: 'ok', checks: [], hint: 'current page' });
  await tick();
  assert.equal(deliveries().length, 1);
  assert.match(deliveries()[0], /"hint":"current page"/u);
});

test('non-target failure omits diagnose=1 and ignores #heluo-diagnose', async (t) => {
  let probed = 0;
  const fx = world(t, {
    installer: async () => ({
      code: 1,
      lines: [],
      warnings: [],
      result: { ok: false, error: { code: 'GENERIC_ERROR', message: 'init: 读取制品失败：https://assets.corp.example/manifest' } },
    }),
    probeIam: async () => {
      probed += 1;
      return { verdict: 'ok', checks: [], hint: '' };
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const page = fx.windows[0].page.webContents;
  const { path, query } = page.fileLoads.at(-1);
  assert.equal(query.diagnose, undefined);
  const statusUrl = pathToFileURL(resolve(path));
  statusUrl.search = new URLSearchParams(query).toString();
  statusUrl.hash = '#heluo-diagnose';
  page.own['did-navigate-in-page']({}, statusUrl.href, true);
  await tick();
  assert.equal(probed, 0);
});

test('first run passes the original delivery to the installer so provisioning consumes its secret', async (t) => {
  const dshHome = temp(t);
  const pkg = employeePackage(join(temp(t), 'assets'));
  const installs = [];
  const fx = world(t, {
    assets: pkg.directory,
    profile: 'heluo-desktop',
    profileDir: join(dshHome, 'profiles', 'heluo-desktop'),
    resolveEnv: async () => ({ PATH: '/usr/bin', DSH_HOME: dshHome }),
    loadInstaller: () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async (input) => {
        installs.push(input);
        const releaseArgIndex = input.argv.indexOf('--release');
        assert.notEqual(releaseArgIndex, -1);
        rmSync(join(input.argv[releaseArgIndex + 1], 'iam-client-secret.txt'));
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    }),
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(installs.length, 1);
  assert.equal(existsSync(join(pkg.directory, SECRET)), false, 'the original delivery secret must be consumed');
  assert.equal(installs[0].desktopArchiveDigest, sha256Of(readFileSync(join(pkg.directory, 'employee-manifest.json'))));
});

test('applyPendingUpdate prepares desktop rollback after stopping runtime and recovers if rollback prep fails', async (t) => {
  const events = [];
  let shouldFailRollback = true;
  const fx = world(t, {
    updatePage: '/brand/update.html',
    updateStatePath: join(temp(t), 'updates', 'notice.json'),
    updater: readyUpdate('install-nsis', {
      target: '0.3.0',
      apply: async ({ stopRuntime, spawnInstaller }) => {
        await stopRuntime();
        events.push('apply');
        await spawnInstaller('C:\\updates\\setup.exe', ['--updated', '/currentuser']);
        return { action: 'nsis-install', path: 'C:\\updates\\setup.exe', processId: 42 };
      },
    }),
    spawnInstaller: async () => {
      events.push('spawn');
      return 42;
    },
    prepareDesktopRollback: async () => {
      events.push('rollback-prep');
      if (shouldFailRollback) throw Object.assign(new Error('cannot stage rollback archive'), { code: 'UPDATE_ROLLBACK_PREPARE_FAILED' });
    },
  });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();

  // First attempt fails rollback prep: workspace restarts and notice shows rollback guidance.
  fx.answerNext(0);
  signalUpdate(fx, 'primary');
  await tick();
  fx.processes[0].exit();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(events, ['rollback-prep']);
  assert.equal(fx.processes.length, 2, 'workspace must restart when rollback preparation fails');
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.phase, 'apply-error');
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.problem, 'rollback');

  // Second attempt succeeds: rollback prep runs before spawnInstaller and quits cleanly.
  shouldFailRollback = false;
  events.length = 0;
  fx.answerNext(0);
  signalUpdate(fx, 'primary');
  await tick();
  fx.processes[1].exit();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(events, ['rollback-prep', 'apply', 'spawn']);
  assert.equal(fx.log.at(-1), 'quit');
});

test('periodic background check and tray manual check detect updates and report when up to date', async (t) => {
  let checks = 0;
  let available = false;
  const updater = {
    getState: () => ({ status: available ? 'ready' : 'idle', currentVersion: '0.2.0', downloadedPath: available ? '/tmp/setup.exe' : null }),
    getAction: () => (available ? 'install-nsis' : null),
    getScopeKey: () => 'https://update.corp.example|stable',
    checkForUpdates: async () => {
      checks += 1;
      if (!available) return { status: 'idle' };
      return { status: 'available', available: { version: '0.3.0', force: false } };
    },
    downloadUpdate: async () => ({ status: 'ready', available: { version: '0.3.0', force: false }, downloadedPath: '/tmp/setup.exe' }),
    openUpdatePackage: async () => ({ action: 'reveal-nsis', path: '/tmp/setup.exe' }),
    applyUpdate: async () => ({ action: 'nsis-install', path: '/tmp/setup.exe', processId: 1 }),
  };

  // Manual tray check when up to date shows info dialog; periodic check later picks up available update.
  const fx = world(t, {
    appVersion: '0.2.0',
    updatePage: '/brand/update.html',
    updateStatePath: join(temp(t), 'updates', 'notice.json'),
    updateCheckIntervalMs: 30,
    updater,
  });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  assert.equal(checks, 1);

  const checkItem = () => fx.trays[0].menu.find((item) => item.label === '检查更新');
  assert.ok(checkItem(), 'tray exposes manual check item when updater is active');
  fx.answerNext(0);
  checkItem().click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(checks, 2);
  assert.equal(fx.messages.at(-1).message, '当前已是最新版本');

  available = true;
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(checks >= 3, 'periodic timer checks for updates in background');
  const notice = fx.views[1].webContents;
  assert.equal(notice.fileLoads.at(-1).query.phase, 'available');
  assert.equal(notice.fileLoads.at(-1).query.version, '0.3.0');
  assert.equal(notice.fileLoads.at(-1).query.primary, 'download');
  assert.equal(fx.trays[0].menu.filter(({ label }) => label === '检查更新' || label?.startsWith('发现新版本')).length, 1);
  assert.ok(fx.trays[0].menu.some(({ label }) => label === '发现新版本 v0.3.0'));

  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'ready');
  assert.equal(notice.fileLoads.at(-1).query.version, '0.3.0');
  assert.equal(notice.fileLoads.at(-1).query.primary, 'install');
  assert.ok(fx.trays[0].menu.some(({ label }) => label === '更新待安装 v0.3.0'));
});

test('periodic check skips when update is already ready and does not show download-error on network failure', async (t) => {
  let checks = 0;
  let shouldFail = true;
  let state = { status: 'idle', currentVersion: '0.2.0', downloadedPath: null };
  const updater = {
    getState: () => state,
    getAction: () => (state.status === 'ready' ? 'install-nsis' : null),
    getScopeKey: () => 'https://update.corp.example|stable',
    checkForUpdates: async () => {
      checks += 1;
      if (checks === 1) return { status: 'idle' };
      if (shouldFail) {
        state = { status: 'error', currentVersion: '0.2.0', downloadedPath: null, error: { code: 'UPDATE_HTTP_ERROR' } };
        return state;
      }
      return { status: 'available', available: { version: '0.3.0', force: false } };
    },
    downloadUpdate: async () => {
      state = { status: 'ready', currentVersion: '0.2.0', downloadedPath: '/tmp/setup.exe', available: { version: '0.3.0', force: false } };
      return state;
    },
    openUpdatePackage: async () => ({ action: 'reveal-nsis', path: '/tmp/setup.exe' }),
    applyUpdate: async () => ({ action: 'nsis-install', path: '/tmp/setup.exe', processId: 1 }),
  };

  const fx = world(t, {
    appVersion: '0.2.0',
    updatePage: '/brand/update.html',
    updateStatePath: join(temp(t), 'updates', 'notice.json'),
    updateCheckIntervalMs: 25,
    updater,
  });
  assert.equal((await fx.shell.outcome).started, true);
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(checks >= 2, 'periodic check ran at least once');
  assert.equal(fx.views[1], undefined, 'periodic check failure must not surface download-error notice');

  // Once an available update is offered (updateAvailable === true), further periodic ticks skip checkForUpdates.
  shouldFail = false;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.phase, 'available');
  const checksWhenAvailable = checks;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(checks, checksWhenAvailable, 'periodic check must skip when updateAvailable is already true');
});

test('forced update hides tray manual check and status page renders rollback problem on prep failure', async (t) => {
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const fx = world(t, {
    updater: readyUpdate('install-nsis', {
      target: '0.5.0',
      force: true,
      apply: async ({ stopRuntime }) => {
        await stopRuntime();
        return { action: 'nsis-install', path: '/tmp/setup.exe', processId: 1 };
      },
    }),
    prepareDesktopRollback: async () => {
      throw Object.assign(new Error('cannot stage rollback archive'), { code: 'UPDATE_ROLLBACK_PREPARE_FAILED' });
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  assert.equal(fx.trays[0].menu.find((item) => item.label === '检查更新'), undefined, 'forced update gate must hide manual check');

  fx.answerNext(0);
  const page = fx.windows[0].page.webContents;
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-apply-update`, true);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(page.fileLoads.at(-1).query.updatePhase, 'apply-error');
  assert.equal(page.fileLoads.at(-1).query.updateProblem, 'rollback');

  const statusHtml = readFileSync(resolve('services/forge-desktop/resources/status.html'), 'utf8');
  assert.ok(statusHtml.includes("['rollback', '无法保留旧版回滚归档，请确认磁盘空间与目录权限后重试。']"));
});

test('collapsing notice during download still auto-expands on ready, retry switches to downloading, and opened updates tray label', async (t) => {
  let resolveDownload;
  let failDownload = true;
  let checkCount = 0;
  const updater = {
    getState: () => ({ status: 'idle', currentVersion: '0.2.0', downloadedPath: null }),
    getAction: () => (checkCount >= 2 ? 'open-dmg' : null),
    getScopeKey: () => 'https://update.corp.example|stable',
    checkForUpdates: async () => {
      checkCount += 1;
      if (checkCount === 1) return { status: 'idle' };
      return { status: 'available', available: { version: '0.3.0', force: false } };
    },
    downloadUpdate: () => new Promise((resolve) => {
      if (failDownload) {
        resolve({ status: 'error', error: { code: 'UPDATE_DOWNLOAD_FAILED' } });
        return;
      }
      resolveDownload = resolve;
    }),
    openUpdatePackage: async () => ({ action: 'open-dmg', path: '/tmp/app.dmg' }),
  };

  const fx = world(t, {
    platform: 'darwin',
    appVersion: '0.2.0',
    updatePage: '/brand/update.html',
    updateStatePath: join(temp(t), 'updates', 'notice.json'),
    updateCheckIntervalMs: 0,
    updater,
  });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();

  // Trigger manual check -> available.
  fx.trays[0].menu.find((item) => item.label === '检查更新').click();
  await new Promise((r) => setTimeout(r, 20));
  const notice = fx.views[1].webContents;
  assert.equal(notice.fileLoads.at(-1).query.phase, 'available');

  // First download fails -> download-error.
  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'download-error');

  // Retry download -> immediately switches to downloading, then user collapses notice.
  failDownload = false;
  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'downloading');
  signalUpdate(fx, 'toggle');
  await tick();
  assert.equal(fx.views[1].visible, false);

  // Download completes -> auto-expands ready notice even though collapsed during download.
  resolveDownload({ status: 'ready', available: { version: '0.3.0', force: false }, downloadedPath: '/tmp/app.dmg' });
  await tick();
  assert.equal(fx.views[1].visible, true);
  assert.equal(notice.fileLoads.at(-1).query.phase, 'ready');

  // Opening dmg transitions to opened and keeps tray label as 更新待安装 v0.3.0.
  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'opened');
  assert.ok(fx.trays[0].menu.some(({ label }) => label === '更新待安装 v0.3.0'));
});

test('recoverable FOUNDATION_TRANSACTION_LOCKED offers reset-setup and trips circuit breaker after 2 consecutive resets', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const profileDir = join(root, '.dsh', 'profiles', 'heluo-desktop');
  const lockDir = join(root, '.dsh', 'profiles', '.heluo-desktop.heluo-foundation-lock');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  mkdirSync(profileDir, { recursive: true });

  const fx = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    profileDir,
    dshVersion: '0.2.2-rc.5',
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        mkdirSync(lockDir, { recursive: true });
        writeFileSync(join(lockDir, 'recovery.json'), JSON.stringify({ status: 'unconfirmed', code: 'IAM_CLIENT_SECRET_PROVISION_FAILED' }));
        return {
          code: 1,
          lines: [JSON.stringify({ ok: false, error: { code: 'FOUNDATION_TRANSACTION_LOCKED', message: 'locked' } })],
          warnings: [],
          result: { ok: false, error: { code: 'FOUNDATION_TRANSACTION_LOCKED', message: 'locked' } },
        };
      },
    }),
  });

  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  assert.equal(fx.views[0].webContents.fileLoads.at(-1).query.action, 'reset-setup');

  // 1st reset via tray menu -> resetRetryCount = 1, still offers reset-setup on failure.
  fx.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(fx.views[0].webContents.fileLoads.at(-1).query.action, 'reset-setup');

  // 2nd reset via tray menu -> resetRetryCount = 2, 3rd failure trips circuit breaker to retry-setup.
  fx.trays[0].menu.find((item) => item.label === '重置桌面配置并重试').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(fx.views[0].webContents.fileLoads.at(-1).query.action, 'retry-setup');
  assert.equal(fx.trays[0].menu.some((item) => item.label === '重置桌面配置并重试'), false);
});

/**
 * A package with a launcher, before its first run: the profile directory is
 * there and the record of the first run is not.
 */
function freshDesktop(t) {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  return { root, pkg, profile: 'heluo-desktop', profileDir, markerPath: join(root, 'userData', 'first-run.json'), cliNode: join(root, 'resources', 'node') };
}

/** The same package after its first run: what a daily launch starts from. */
async function initializedDesktop(t) {
  const setup = freshDesktop(t);
  assert.equal((await world(t, { ...setup, assets: setup.pkg.directory }).shell.outcome).started, true);
  assert.ok(existsSync(setup.markerPath));
  return setup;
}

const idleUpdater = (checkForUpdates = async () => ({ status: 'idle', available: null })) => ({
  checkForUpdates,
  downloadUpdate: async () => ({ status: 'idle' }),
  applyUpdate: async () => ({ action: 'none' }),
});

test('a daily launch begins the update check with the window, checks the profile beside it, and spends both on one workspace start', async (t) => {
  const setup = await initializedDesktop(t);
  const cli = { status: 'registered', session: 'desktop', commandPath: join(setup.root, 'bin', 'heluo-forge') };
  const checkGate = Promise.withResolvers();
  const repairGate = Promise.withResolvers();
  let checks = 0;
  let verifications = 0;
  const daily = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    updater: idleUpdater(() => { checks += 1; return checkGate.promise; }),
    verifyWorkspace: async () => { verifications += 1; return { foundation: true }; },
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
      runInit: async () => assert.fail('a daily start must not run the installer'),
      repairCli: async () => { await repairGate.promise; return cli; },
    }),
  });
  await tick();
  assert.equal(checks, 1, 'the update check began with the window, before any answer was needed');
  assert.equal(verifications, 1, 'the profile is checked while the update answer is pending');
  assert.equal(daily.processes.length, 0, 'no workspace before both answers are in');
  checkGate.resolve({ status: 'idle', available: null });
  await tick();
  await tick();
  assert.equal(daily.processes.length, 1, 'the workspace starts while the launcher is still being reconciled');
  assert.equal(checks, 1, 'the answer that began at boot is the start\'s answer: no second request');
  assert.equal(toldOf(daily, 'update.check').length, 1);
  assert.equal(verifications, 1, 'one check serves the start');
  repairGate.resolve();
  assert.equal((await daily.shell.outcome).started, true);
  assert.ok(daily.trays[0].menu.some(({ label }) => label === '检查更新'), 'update actions are offered once the start has consulted the updater');
  assert.equal(toldOf(daily, 'startup.timing').length, 1);
  const timing = JSON.parse(toldOf(daily, 'startup.timing')[0].slice('info startup.timing '.length));
  assert.equal(timing.outcome, 'loaded');
  assert.equal(Number.isInteger(timing.windowReadyMs), true, 'the moment the window was first shown is told');
  assert.equal(Number.isInteger(timing.verifyMs), true, 'the profile check is timed');
  assert.equal(Number.isInteger(timing.updateCheckMs), true, 'the update check is timed');
  assert.equal(timing.firstRunMs, undefined, 'no first run ran');
});

test('a first launch checks the profile once after the installer and registers the launcher beside the workspace', async (t) => {
  const setup = freshDesktop(t);
  const installGate = Promise.withResolvers();
  const cli = { status: 'registered', session: 'desktop', commandPath: join(setup.root, 'bin', 'heluo-forge') };
  let checks = 0;
  let repairs = 0;
  const verifications = [];
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    updater: idleUpdater(async () => { checks += 1; return { status: 'idle', available: null }; }),
    verifyWorkspace: async () => { verifications.push(existsSync(setup.markerPath)); return { foundation: true }; },
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
      // An installer that leaves the launcher for later says so; the shell registers it itself.
      runInit: async () => {
        await installGate.promise;
        setup.pkg.consumeSecret();
        return { code: 0, result: { ok: true, status: 'installed', cli: { status: 'deferred' } } };
      },
      repairCli: async () => { repairs += 1; return cli; },
    }),
  });
  await tick();
  assert.equal(checks, 1, 'the update check is under way while the installer runs');
  assert.equal(verifications.length, 0, 'nothing checks the profile before the installer is done');
  assert.equal(fx.trays[0].menu.some(({ label }) => label === '检查更新'), false, 'no update is offered while setup runs');
  assert.equal(repairs, 0, 'the launcher waits for the record of the first run');
  installGate.resolve();
  await tick();
  await tick();
  assert.deepEqual(verifications, [false], 'one check, made before the first run is recorded');
  assert.equal(existsSync(setup.markerPath), true);
  assert.equal(repairs, 1, 'the launcher left for later is registered once the record is written');
  assert.equal(fx.processes.length, 1, 'the workspace does not wait for the launcher');
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(verifications.length, 1, 'the workspace start takes the same answer: the profile is not checked twice');
  assert.equal(checks, 1, 'the update check made during setup is the start\'s answer');
  assert.equal(toldOf(fx, 'update.check').length, 1);
});

test('a forced update found on a daily launch ends the profile check under way and never starts a workspace', async (t) => {
  const setup = await initializedDesktop(t);
  let aborted = false;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath,
    updater: idleUpdater(async () => ({ status: 'available', available: { version: '2.0.0', force: true } })),
    verifyWorkspace: (signal) => new Promise((resolveWait) => {
      signal.addEventListener('abort', () => { aborted = true; resolveWait({ foundation: true }); }, { once: true });
    }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  assert.equal(aborted, true, 'the check nobody will read is ended');
  assert.equal(fx.processes.length, 0, 'a forced update is not entered, not even for the check of it');
});

test('an update answer the boot asked for long before the start is not the start\'s answer: the start asks again', async (t) => {
  const setup = await initializedDesktop(t);
  // A clock the test moves: the boot's answer ages while the environment is still being resolved.
  let clock = 1_000;
  t.mock.method(performance, 'now', () => clock);
  const envGate = Promise.withResolvers();
  const answers = [
    { status: 'idle', available: null },
    { status: 'available', available: { version: '2.0.0', force: true } },
  ];
  let checks = 0;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath,
    resolveEnv: () => envGate.promise,
    updater: idleUpdater(async () => answers[Math.min(checks++, answers.length - 1)]),
  });
  await tick();
  assert.equal(checks, 1, 'the boot asked once, with the window');
  // Longer than an answer stays good for: a first run, or a pause before a start.
  clock += 31_000;
  envGate.resolve({ PATH: '/usr/bin' });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  assert.equal(checks, 2, 'the start asked again: a forced update published meanwhile still stops it');
  assert.equal(toldOf(fx, 'update.check').length, 1, 'the answer that was left behind is not reported as the start\'s');
});

test('a start that stops before taking its profile check ends that check itself, ahead of whoever reports the stop', async (t) => {
  const setup = await initializedDesktop(t);
  const order = [];
  let checks = 0;
  const base = recordingLog();
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath,
    log: { ...base, error: (event, fields) => { order.push(event); return base.error(event, fields); } },
    // An updater that throws refuses the whole start; the real one answers with an error instead.
    updater: idleUpdater(() => (checks++ === 0 ? Promise.reject(new Error('update source unreadable')) : Promise.resolve({ status: 'idle', available: null }))),
    verifyWorkspace: (signal) => new Promise((resolveWait) => {
      signal.addEventListener('abort', () => { order.push('check ended'); resolveWait({ foundation: true }); }, { once: true });
    }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UNKNOWN' });
  assert.deepEqual(order, ['check ended', 'app.fatal'], 'the start ended the check it will not read before it left');
  assert.equal(checks, 1, 'nothing asked the updater a second time');
});

test('a profile check that refuses keeps the workspace closed with a retry, and the retry checks again', async (t) => {
  const setup = await initializedDesktop(t);
  let refusals = 1;
  let checks = 0;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath,
    verifyWorkspace: async () => {
      checks += 1;
      if (refusals > 0) {
        refusals -= 1;
        throw Object.assign(new Error('the installed enterprise profile did not pass the pinned Foundation check'), { code: 'WORKSPACE_FOUNDATION_UNVERIFIED' });
      }
      return { foundation: true };
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'WORKSPACE_FOUNDATION_UNVERIFIED', retryable: true });
  assert.equal(fx.processes.length, 0, 'a refused profile never starts the service');
  assert.equal(toldOf(fx, 'startup.timing').length, 1, 'a start that failed tells its stages too');
  assert.match(toldOf(fx, 'startup.timing')[0], /"outcome":"WORKSPACE_FOUNDATION_UNVERIFIED"/u);
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-retry`, true);
  await tick();
  await tick();
  await tick();
  assert.equal(checks, 2, 'the retry checks the profile again: a refusal is not an answer the next start keeps');
  assert.equal(fx.processes.length, 1);
});

test('leaving while the profile check is under way ends the check instead of waiting it out', async (t) => {
  const setup = await initializedDesktop(t);
  let signal = null;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath,
    verifyWorkspace: (given) => new Promise((resolveWait) => {
      signal = given;
      signal.addEventListener('abort', () => resolveWait({ foundation: true }), { once: true });
    }),
  });
  await tick();
  assert.ok(signal instanceof AbortSignal, 'the check is under way, and the service waits for it');
  assert.equal(signal.aborted, false);
  assert.equal(fx.processes.length, 0);
  // The system's own quit command: the stop must reach the check the service is waiting for.
  const asked = { prevented: false, preventDefault() { asked.prevented = true; } };
  fx.handlers['before-quit'][0](asked);
  await tick();
  await tick();
  assert.equal(signal.aborted, true, 'the stop reached the check');
  assert.equal(fx.processes.length, 0, 'no service is started on the way out');
  assert.equal(fx.log.includes('quit'), true, 'the app leaves once the check has answered the stop');
});

test('the installer\'s step timings travel with its conclusion, and with its failure, into the event log', async (t) => {
  const done = world(t, {
    loadInstaller: async () => asInstallerModule(async () => ({
      code: 0, lines: [], warnings: [],
      result: { ok: true, status: 'installed', timings: { host: 12, install: 345, provision: 20, 'synthetic-secret-value': 1, bad: -1 } },
    })),
  });
  assert.equal((await done.shell.outcome).started, true);
  assert.deepEqual(toldOf(done, 'first-run.done'), ['info first-run.done {"code":0,"status":"installed","timings":{"host":12,"install":345,"provision":20}}']);
  // A run that stops says how long its finished steps took, so the log tells where the time went.
  const stopped = world(t, {
    loadInstaller: async () => asInstallerModule(async () => ({
      code: 1, progress: ['企业插件初始化'], warnings: [],
      result: { ok: false, error: { code: 'INSTALL_FAILED', message: 'init: dsh plugin add 失败' }, timings: { host: 5, install: 300000, 'synthetic-secret-value': 1, bad: '300000 ms' } },
    })),
  });
  assert.equal((await stopped.shell.outcome).retryable, true);
  assert.equal(toldOf(stopped, 'shell.failure')[0].includes('"timings":{"host":5,"install":300000}'), true);
  assert.equal(toldOf(stopped, 'shell.failure')[0].includes('synthetic-secret-value'), false);
  // When no valid step timings remain, the event omits timings altogether.
  const emptyTimings = world(t, {
    loadInstaller: async () => asInstallerModule(async () => ({
      code: 0, lines: [], warnings: [],
      result: { ok: true, status: 'installed', timings: { 'synthetic-secret-value': 1, host: 1.5 } },
    })),
  });
  assert.equal((await emptyTimings.shell.outcome).started, true);
  assert.deepEqual(toldOf(emptyTimings, 'first-run.done'), ['info first-run.done {"code":0,"status":"installed"}']);
});

test('quit waits for an in-flight profile check started before the runtime exists, bounded by failureStopWaitMs', async (t) => {
  const setup = await initializedDesktop(t);
  const updateGate = Promise.withResolvers();
  const verifyGate = Promise.withResolvers();
  let signal = null;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath,
    failureStopWaitMs: 40,
    updater: idleUpdater(() => updateGate.promise),
    verifyWorkspace: (given) => {
      signal = given;
      return verifyGate.promise;
    },
  });
  await tick();
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, false);
  fx.handlers['before-quit'][0]({ preventDefault() {} });
  await tick();
  assert.equal(signal.aborted, true, 'the stop reached the profile check');
  assert.equal(fx.log.includes('quit'), false, 'quit waits for the aborted profile check to close');
  verifyGate.resolve({ foundation: true });
  await tick();
  await tick();
  assert.equal(fx.log.includes('quit'), true, 'quit proceeds once the profile check closes');
  updateGate.resolve({ status: 'idle', available: null });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'STOPPED' });

  // A hung verifier does not block quit indefinitely.
  const hungUpdate = Promise.withResolvers();
  const hung = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath,
    failureStopWaitMs: 30,
    updater: idleUpdater(() => hungUpdate.promise),
    verifyWorkspace: () => new Promise(() => {}),
  });
  await tick();
  hung.handlers['before-quit'][0]({ preventDefault() {} });
  await new Promise((resolveWait) => setTimeout(resolveWait, 60));
  assert.equal(hung.log.includes('quit'), true, 'quit proceeds after the bounded wait');
  hungUpdate.resolve({ status: 'idle', available: null });
  assert.deepEqual(await hung.shell.outcome, { started: false, code: 'STOPPED' });
});

test('beforeStart aborts an in-flight profile check when the runtime passes an already-aborted signal', async (t) => {
  const setup = await initializedDesktop(t);
  let verifySignal = null;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath,
    verifyWorkspace: (given) => new Promise((resolveWait) => {
      verifySignal = given;
      given.addEventListener('abort', () => resolveWait({ foundation: true }), { once: true });
    }),
    makeRuntime: (opts) => ({
      start: async () => {
        const controller = new AbortController();
        controller.abort();
        await opts.beforeStart(controller.signal);
        return { origin: 'http://127.0.0.1:0' };
      },
      stop: async () => {},
      snapshot: () => ({}),
    }),
  });
  await fx.shell.outcome;
  assert.equal(verifySignal?.aborted, true);
});

test('powerMonitor keeps healthy workspace undisturbed, recovers dead service without stealing focus, and triggers catch-up update check after long sleep', async (t) => {
  const setup = await initializedDesktop(t);
  let clockMs = 1_000_000;
  let probeAlive = true;
  let updateChecks = 0;
  const intervalMs = 60_000;

  const processes = [];
  const fx = world(t, {
    assets: setup.pkg.directory,
    profile: setup.profile,
    profileDir: setup.profileDir,
    markerPath: setup.markerPath,
    updateCheckIntervalMs: intervalMs,
    powerProbeDelayMs: 15,
    powerUpdateDelayMs: 30,
    powerNow: () => clockMs,
    probeLocalService: async () => probeAlive,
    spawnProfile: () => {
      const proc = webProfile();
      const origKill = proc.handle.kill;
      proc.handle.kill = (signal) => {
        origKill(signal);
        proc.exit({ code: 0, signal });
      };
      processes.push(proc);
      return proc.handle;
    },
    updater: idleUpdater(async () => {
      updateChecks += 1;
      return { status: 'idle', available: null };
    }),
  });

  assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
  assert.equal(processes.length, 1);
  assert.equal(updateChecks, 1); // boot check

  // Healthy resume after short sleep: workspace stays untouched, no catch-up update check.
  fx.electron.powerMonitor.emit('suspend');
  clockMs += 5_000;
  fx.electron.powerMonitor.emit('resume');
  await new Promise((resolveWait) => setTimeout(resolveWait, 60));

  assert.equal(processes.length, 1);
  assert.equal(updateChecks, 1);
  assert.ok(toldOf(fx, 'power.health-check').some((line) => line.includes('"alive":true')));
  assert.equal(toldOf(fx, 'power.workspace-recovering').length, 0);

  // Healthy resume after long sleep (>= intervalMs): triggers catch-up update check.
  fx.electron.powerMonitor.emit('suspend');
  clockMs += intervalMs + 1_000;
  fx.electron.powerMonitor.emit('resume');
  await new Promise((resolveWait) => setTimeout(resolveWait, 60));

  assert.equal(processes.length, 1);
  assert.equal(updateChecks, 2, 'long sleep triggers catch-up update check');

  // Hide window to tray, simulate dead dsh + short sleep: recovers without stealing focus.
  fx.windows[0].hide();
  const showsBefore = fx.windows[0].shows ?? 0;
  probeAlive = false;
  processes[0].exit({ code: 1, signal: null });
  fx.electron.powerMonitor.emit('suspend');
  clockMs += 5_000;
  fx.electron.powerMonitor.emit('resume');

  // Wait for 15ms probe + recovery.
  await new Promise((resolveWait) => setTimeout(resolveWait, 80));

  assert.equal(processes.length, 2, 'dead service triggers retryWorkspaceStart');
  assert.ok(toldOf(fx, 'power.workspace-recovering').length >= 1);
  assert.equal(fx.windows[0].shows, showsBefore, 'recovery does not steal focus from hidden window');
  assert.equal(fx.windows[0].isVisible(), false);

  // OS shutdown triggers graceful quit and detaches listeners.
  fx.electron.powerMonitor.emit('shutdown');
  await tick();
  await tick();
  assert.ok(toldOf(fx, 'power.shutdown').length === 1);
  assert.ok(toldOf(fx, 'app.quit').some((line) => line.includes('"reason":"os-shutdown"')));
  assert.equal(fx.electron.powerMonitor.listenerCount('resume'), 0);
  assert.equal(fx.electron.powerMonitor.listenerCount('shutdown'), 0);
});

/** The startup timing line of `fx`, read as its fields. */
const timingOf = (fx) => JSON.parse(toldOf(fx, 'startup.timing')[0].slice('info startup.timing '.length));

/** Up to a second of short waits for `ready`; what is true then is for the caller to assert. */
async function settled(ready) {
  for (let waits = 0; !ready() && waits < 200; waits += 1) await new Promise((resolveWait) => setTimeout(resolveWait, 5));
}

/** A desktop after its first run whose start used the kept answer of the login shell, and that can be asked again. */
async function keptAnswerDesktop(t, { refreshEnv, envSource = () => 'cache', envRefreshDelayMs, resolveEnv, loginPath } = {}) {
  const setup = await initializedDesktop(t);
  const repairs = [];
  const installer = {
    CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
    runInit: async () => assert.fail('a daily start must not run the installer'),
    repairCli: async (input) => {
      repairs.push(input);
      return { status: 'path-manual', commandPath: join(setup.root, 'bin', 'heluo-forge') };
    },
  };
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    resolveEnv: resolveEnv ?? (async () => ({ PATH: '/usr/bin', DSH_HOME: setup.root })),
    envSource, refreshEnv, envRefreshDelayMs,
    loginPathVerified: () => true, loginPath,
    loadInstaller: async () => installer,
  });
  return { ...setup, fx, installer, repairs };
}

const repairAction = (fx) => fx.trays[0].menu.find(({ label }) => label?.startsWith('修复命令行工具'));

test('the timing line says where the login shell\u2019s part of the environment came from, and says nothing where there is none', async (t) => {
  const setup = await initializedDesktop(t);
  for (const [source, told] of [['cache', 'cache'], ['live', 'live'], ['fallback', 'fallback'], [null, undefined]]) {
    const fx = world(t, {
      assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, envSource: () => source,
    });
    assert.equal((await fx.shell.outcome).started, true);
    const timing = timingOf(fx);
    assert.equal(timing.envSource, told);
    assert.equal(Number.isInteger(timing.windowReadyMs), true, 'the window was shown before the workspace loaded, and that moment is told');
  }
});

test('a start that used the kept answer of the login shell asks it again once the workspace is up, a moment later and once', async (t) => {
  const asked = [];
  const { fx } = await keptAnswerDesktop(t, {
    envRefreshDelayMs: 0,
    refreshEnv: async () => { asked.push(toldOf(fx, 'workspace.loaded').length); return { PATH: '/usr/bin:/later/bin' }; },
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.deepEqual(asked, [], 'not before the moment has passed');
  await settled(() => asked.length > 0);
  assert.deepEqual(asked, [1], 'asked after the workspace has loaded');
  await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  assert.equal(asked.length, 1, 'once a start');
});

test('a start that asked the login shell itself, or got no answer, asks nothing again', async (t) => {
  for (const source of ['live', 'fallback', null]) {
    let asked = 0;
    const { fx } = await keptAnswerDesktop(t, { envSource: () => source, envRefreshDelayMs: 0, refreshEnv: async () => { asked += 1; return {}; } });
    assert.equal((await fx.shell.outcome).started, true);
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    assert.equal(asked, 0, `${source}: the answer of this start is as new as there is`);
  }
});

test('leaving before the moment drops the asking: the login shell is not asked on the way out', async (t) => {
  let asked = 0;
  const { fx } = await keptAnswerDesktop(t, { envRefreshDelayMs: 20, refreshEnv: async () => { asked += 1; return {}; } });
  assert.equal((await fx.shell.outcome).started, true);
  fx.trays[0].menu.find(({ label }) => label === '退出').click();
  await tick();
  fx.processes[0].exit({ code: 0, signal: 'SIGTERM' });
  await tick();
  await tick();
  assert.equal(fx.log.includes('quit'), true);
  await new Promise((resolveWait) => setTimeout(resolveWait, 80));
  assert.equal(asked, 0);
});

test('a repair asked for while the login shell is being asked again waits for that asking and takes its answer', async (t) => {
  const answer = Promise.withResolvers();
  const started = { PATH: '/usr/bin' };
  const fresh = { PATH: '/opt/tools/bin:/usr/bin' };
  let asked = 0;
  const { fx, repairs } = await keptAnswerDesktop(t, {
    envRefreshDelayMs: 0,
    refreshEnv: () => { asked += 1; return answer.promise; },
    resolveEnv: async () => started,
  });
  assert.equal((await fx.shell.outcome).started, true);
  await settled(() => asked > 0);
  assert.equal(asked, 1, 'asked again once the workspace is up');
  repairAction(fx).click();
  await tick();
  await tick();
  assert.equal(asked, 1, 'the repair does not ask a second time');
  assert.equal(repairs.length, 1, 'and it waits for the asking under way');
  answer.resolve(fresh);
  await tick();
  await tick();
  await tick();
  assert.deepEqual(repairs.map(({ env }) => env), [started, fresh], 'the repair is given what the shell said');
});

test('a repair the user asks for hears the login shell again; the reconciliation beside a start keeps to the answer of the start', async (t) => {
  const started = { PATH: '/usr/bin', DSH_HOME: 'kept' };
  const fresh = { PATH: '/opt/tools/bin:/usr/bin', DSH_HOME: 'kept' };
  let asked = 0;
  const { fx, installer, repairs } = await keptAnswerDesktop(t, {
    refreshEnv: async () => { asked += 1; return fresh; },
    resolveEnv: async () => started,
    // What the entry knows of the terminal PATH follows what the shell last said.
    loginPath: () => (asked === 0 ? '/usr/bin' : '/opt/tools/bin:/usr/bin'),
  });
  installer.CAPABILITIES.push('login-path');
  assert.equal((await fx.shell.outcome).started, true);
  assert.deepEqual(repairs.map(({ env }) => env), [started], 'the start reconciles with the environment it began with');
  assert.equal(repairs[0].loginPath, '/usr/bin');
  assert.equal(asked, 0, 'and asks nothing for it');
  repairAction(fx).click();
  await tick();
  await tick();
  await tick();
  assert.equal(asked, 1);
  assert.equal(repairs.length, 2);
  assert.equal(repairs[1].env, fresh, 'the repair is made for the terminal as it is now');
  assert.equal(repairs[1].loginPath, '/opt/tools/bin:/usr/bin');
});

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const urlOf = (name) => pathToFileURL(join(SRC, name)).href;
let heldCopies = 0;

/**
 * A copy of the sign-in module that the shell is made to load in place of the
 * real one. Whole, it holds its own loading until `release` is called, so that
 * an ask made before the module is there can be seen and let go; broken, it
 * cannot be loaded at all, until `mend` is called.
 */
function heldSignIn(t, { broken = false } = {}) {
  const gate = `__heluoReleaseSignIn${++heldCopies}`;
  const directory = temp(t);
  const held = pathToFileURL(join(directory, 'iam-login.mjs')).href;
  const unloadable = pathToFileURL(join(directory, 'iam-login-unloadable.mjs')).href;
  writeFileSync(join(directory, 'iam-login.mjs'), `await new Promise((release) => { globalThis.${gate} = release; });\n${readFileSync(join(SRC, 'iam-login.mjs'), 'utf8')}`);
  writeFileSync(join(directory, 'iam-login-unloadable.mjs'), 'export const broken = ;\n');
  let failing = broken;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      // The sign-in as the shell asks for it is the copy; what the copy asks of its neighbours is the real thing.
      if (specifier === './iam-login.mjs' && context.parentURL === urlOf('shell.mjs')) return { url: failing ? unloadable : held, shortCircuit: true };
      if ([held, unloadable].includes(context.parentURL) && specifier.startsWith('.')) return { url: urlOf(specifier), shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  return { release: () => globalThis[gate]?.(), mend: () => { failing = false; } };
}

test('the sign-in is loaded when it is first asked for: two asks while it loads open one window', async (t) => {
  const held = heldSignIn(t);
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  const workspace = fx.windows[0].page.webContents;
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true, 'a second ask is intercepted while the first is on its way');
  await tick();
  assert.equal(fx.windows.length, 1, 'no window before the module is there');
  assert.deepEqual(iam.requests, []);
  held.release();
  await tick();
  await tick();
  assert.equal(fx.windows.length, 2, 'one window for the two asks');
  assert.equal(toldOf(fx, 'iam.login').filter((line) => line.includes('"event":"open"')).length, 1);
  assert.equal(iam.requests.length, 1, 'and one request to the Host');
});

test('an ask for the sign-in cancelled while its module is still loading opens nothing', async (t) => {
  const held = heldSignIn(t);
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  // The window is closed before the module is there.
  fx.windows[0].close();
  held.release();
  await tick();
  await tick();
  await tick();
  assert.equal(fx.windows.length, 1);
  assert.deepEqual(iam.requests, [], 'the Host was not asked to sign anybody in');
  assert.deepEqual(toldOf(fx, 'iam.login'), []);
});

test('a sign-in module that cannot be loaded is told by one line and opens nothing', async (t) => {
  heldSignIn(t, { broken: true });
  const fx = world(t, { electron: { iamFetch: iamFetchFixture().fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  await tick();
  assert.equal(fx.windows.length, 1);
  assert.equal(toldOf(fx, 'iam.login-load-failed').length, 1);
  assert.equal(fx.windows[0].destroyed, false, 'the workspace is left as it is');
});

test('a sign-in module that could not be loaded is loaded again by the next ask', async (t) => {
  const held = heldSignIn(t, { broken: true });
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  const workspace = fx.windows[0].page.webContents;
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  await tick();
  assert.equal(fx.windows.length, 1);
  assert.equal(toldOf(fx, 'iam.login-load-failed').length, 1);
  // The module can be had now; it is the next ask that loads it.
  held.mend();
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.equal(fx.windows.length, 1, 'the window still waits for the module');
  held.release();
  await tick();
  await tick();
  assert.equal(fx.windows.length, 2, 'and opens once the module is there');
  assert.equal(iam.requests.length, 1);
  assert.equal(toldOf(fx, 'iam.login-load-failed').length, 1, 'and nothing more was failed');
});
