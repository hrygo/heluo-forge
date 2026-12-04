#!/usr/bin/env electron
/**
 * Real-machine probe of the desktop shell's window, its way of leaving, and its log.
 *
 * The main script of the pinned Electron, running the real `shell.mjs`:
 *
 *   services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-chrome-probe.mjs
 *
 * It needs no employee package and no dsh. A synthetic package is verified by the shell's own
 * rules, the installer is a stand-in, and the web profile is a loopback page served by a child
 * of this process. What is real is everything this probe is about: the window the system draws,
 * the controls it overlays, what the injected CSS does to a page, closing, the tray, quitting,
 * and the log file that comes out of it. Each fact is read from the main process, never from a
 * stand-in.
 *
 * The exit code is 0 when every fact holds, 1 when one does not, and 2 when the probe did not
 * get as far as asking. A window is shown for a few seconds, and a tray item with it. Nothing of
 * the user's is touched: the user data, the profile and the package live in one temporary
 * directory, removed when every fact holds.
 *
 * Nothing here awaits the app's readiness at the top level: an ES module that is still being
 * evaluated holds the `ready` event back, so the two would wait for each other for good.
 */

/** Leave at once, with the reason on stderr: a probe that cannot even load must not sit on a dialog. */
const stop = (message, code = 2) => {
  process.stderr.write(`${message}\n`);
  process.exit(code);
};
let electron;
const usage = 'this probe runs as the main script of the shell\'s Electron:\n'
  + '  services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-chrome-probe.mjs';
try {
  electron = await import('electron');
} catch {
  stop(usage);
}
if (typeof electron.app?.whenReady !== 'function') stop(usage);

// An error while loading is reported and ends the probe: left alone, Electron would put it in a
// dialog and wait for someone to dismiss it.
const load = async (specifier) => {
  try {
    return await import(specifier);
  } catch (error) {
    stop(`could not load ${specifier}: ${error?.message ?? error}`);
  }
};
const [{ createHash, randomUUID }, { spawn }, { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync },
  { tmpdir }, { dirname, join }, { fileURLToPath }] = await Promise.all([
  'node:crypto', 'node:child_process', 'node:fs', 'node:os', 'node:path', 'node:url',
].map(load));

const here = dirname(fileURLToPath(import.meta.url));
const repository = join(here, '..', '..');
const shell = (path) => join(repository, 'services', 'forge-desktop', path);
const [{ EMPLOYEE_PACKAGE_SCHEMA, locateEnterpriseAssets }, { createShellLog, shellLogDirectory }, { createRuntime },
  { startShell }, { OVERLAY_HEIGHT }] = await Promise.all([
  'src/first-run.mjs', 'src/log.mjs', 'src/runtime.mjs', 'src/shell.mjs', 'src/window-chrome.mjs',
].map((path) => load(shell(path))));

// ---------------------------------------------------------------------------------------------
// The probe's own bookkeeping: one fact per line, a place to keep what is left when one does not
// hold, and a way out that does not wait for anything.
// ---------------------------------------------------------------------------------------------

const platform = process.platform;
const frameless = platform === 'darwin' || platform === 'win32';
const root = mkdtempSync(join(tmpdir(), 'forge-shell-chrome-probe-'));
const userData = join(root, 'user-data');
mkdirSync(userData, { recursive: true, mode: 0o700 });
electron.app.setPath('userData', userData);

const facts = [];
const check = (name, holds, detail) => {
  facts.push({ name, holds: Boolean(holds), detail });
  const said = detail === undefined ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  process.stdout.write(`${holds ? 'ok  ' : 'FAIL'} ${name}${said}\n`);
};
const leave = (code, reason) => {
  clearTimeout(watchdog);
  if (reason !== undefined) process.stdout.write(`${code === 2 ? 'ABORT' : 'FAIL'} ${reason}\n`);
  if (code === 0) {
    rmSync(root, { recursive: true, force: true });
  } else {
    process.stdout.write(`kept for reading: ${root}\n`);
  }
  electron.app.exit(code);
};
const watchdog = setTimeout(() => leave(2, 'the probe did not finish in time'), 90_000);
process.on('uncaughtException', (error) => leave(2, `uncaught ${error?.stack ?? error}`));
process.on('unhandledRejection', (reason) => leave(2, `unhandled ${reason?.stack ?? reason}`));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Resolves once `read` gives a value, or to null once `ms` has passed. */
async function until(read, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleep(25);
  }
}

// What the shell is given to work with, and what it hands back.
const windows = [];
const views = [];
const trays = [];
const trayMenus = [];
const dialogs = [];
/** The web profile's process: how it left, as its parent saw it. */
let profile = { child: null, exited: false, code: null, signal: null };
const log = createShellLog({ directory: shellLogDirectory(userData), echo: true });
const readLog = () => {
  try {
    return readdirSync(logDirectory).filter((name) => name.startsWith('shell-')).sort()
      .flatMap((name) => readFileSync(join(logDirectory, name), 'utf8').split('\n')).filter((line) => line !== '');
  } catch {
    return [];
  }
};
const logDirectory = shellLogDirectory(userData);
const logHas = (fragment) => readLog().some((line) => line.includes(fragment));

/** Resolved in the moment the shell asks the app to leave; the probe holds the app there until it has read the facts. */
let askedToLeave;
const leaving = new Promise((resolve) => { askedToLeave = resolve; });
// Registered before the shell's own, so told first: the quit is held, and the shell's handler sees it held.
electron.app.on('before-quit', (event) => {
  event.preventDefault();
  askedToLeave();
});

// ---------------------------------------------------------------------------------------------
// The synthetic world: an employee package by the shell's own rules, a stand-in installer, and a
// web profile that is one loopback page.
// ---------------------------------------------------------------------------------------------

const TOKEN = `probe-${randomUUID()}`;
const TARBALL = 'enterprise-plugin/heluo-forge-enterprise-bundle-0.0.0-probe.1.tgz';
const SECRET = 'enterprise-plugin/iam-client-secret.txt';
const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** An employee package shaped as the unified build leaves one, its digests listed as the shell verifies them. */
function employeePackage() {
  const assets = join(root, 'enterprise-assets');
  const put = (relative, content) => {
    mkdirSync(dirname(join(assets, relative)), { recursive: true });
    writeFileSync(join(assets, relative), content);
  };
  put('installer/init-enterprise-plugin.mjs', 'export async function runInit() {}\n');
  put('enterprise-plugin/private-release.json', '{"schema":"heluo-private-release/1"}\n');
  put(SECRET, 'synthetic-client-secret-value');
  put(TARBALL, 'tarball bytes');
  put('employee-manifest.json', `${JSON.stringify({
    schema: EMPLOYEE_PACKAGE_SCHEMA,
    version: '0.0.0',
    packages: [{ role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: '0.0.0-probe.1', file: TARBALL, sha256: sha256Of('tarball bytes') }],
    configKeys: ['iam.clientId'],
    clientSecretEmbedded: true,
  }, null, 2)}\n`);
  const listed = [];
  const walk = (current, prefix = '') => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      if (statSync(path).isDirectory()) walk(path, `${prefix}${name}/`);
      else listed.push(`${sha256Of(readFileSync(path))}  ${prefix}${name}`);
    }
  };
  walk(assets);
  put('SHA256SUMS', `${listed.join('\n')}\n`);
  // Said by the shell's own rules, before a window exists: the package is one it accepts.
  locateEnterpriseAssets({ candidates: [assets] });
  return assets;
}

/** A page shaped like the web client's: a sidebar header under the macOS traffic lights, and a top bar that ends where the Windows caption buttons begin. */
const PAGE = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>probe workspace</title>
<style>
  html, body { margin: 0; height: 100%; font: 14px system-ui; color: #0e2a52; background: #f4f8fc; }
  #app { display: flex; height: 100vh; }
  [data-slot="sidebar"] { display: contents; }
  #sidebar { box-sizing: border-box; width: 220px; border-right: 1px solid #c9d6e3; }
  #sidebar > :first-child { display: flex; flex-direction: column; }
  main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  header.topbar { box-sizing: border-box; height: 40px; display: flex; align-items: center; justify-content: flex-end; gap: 8px; border-bottom: 1px solid #c9d6e3; }
  button { font: inherit; }
</style>
<div id="app">
  <div data-slot="sidebar"><div id="sidebar"><div><button id="first">新建会话</button></div></div></div>
  <main><header class="topbar" id="topbar"><button id="share">分享</button><button id="more">更多</button></header><div>工作区</div></main>
</div>
<script>console.error('probe renderer error marker');</script>
</html>`;

/** The web profile as the shell's entry starts one: this binary as Node, announcing its address, its pipes read by the runtime. */
function spawnProfile() {
  const server = join(root, 'web-profile.mjs');
  writeFileSync(server, [
    "import { createServer } from 'node:http';",
    `const page = ${JSON.stringify(PAGE)};`,
    'const server = createServer((request, response) => {',
    "  if (request.url === '/favicon.ico') { response.writeHead(204); response.end(); return; }",
    "  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });",
    '  response.end(page);',
    '});',
    "server.listen(0, '127.0.0.1', () => {",
    '  const { port } = server.address();',
    '  process.stdout.write(`dsh web: http://127.0.0.1:${port}/?token=${process.env.PROBE_TOKEN}\\n`);',
    '});',
    "for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));",
    '',
  ].join('\n'));
  return () => {
    const child = spawn(process.execPath, [server], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PROBE_TOKEN: TOKEN },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    profile = { child, exited: false, code: null, signal: null };
    child.once('exit', (code, signal) => {
      // A process that honours the request leaves by itself, with a code; one that had to be forced, by a signal.
      profile = { ...profile, exited: true, code, signal };
    });
    return {
      pid: child.pid,
      kill: (signal) => child.kill(signal),
      exited: new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))),
      output: child.stdout,
      errors: child.stderr,
    };
  };
}

/** The Electron interface as the shell sees it, with what the probe must get hold of kept: the windows, the views, the tray, its menu, and every dialog asked for. */
function electronInterface() {
  return {
    ...electron,
    BrowserWindow: class extends electron.BrowserWindow {
      constructor(options) {
        super(options);
        windows.push(this);
      }
    },
    WebContentsView: class extends electron.WebContentsView {
      constructor(options) {
        super(options);
        views.push(this);
      }
    },
    Tray: class extends electron.Tray {
      constructor(...args) {
        super(...args);
        trays.push(this);
      }
    },
    Menu: {
      ...electron.Menu,
      buildFromTemplate: (template) => {
        trayMenus.push(template);
        return electron.Menu.buildFromTemplate(template);
      },
    },
    dialog: {
      ...electron.dialog,
      showMessageBox: async (...args) => {
        dialogs.push(args.at(-1));
        // Whatever is asked, the answer is "not now".
        return { response: 1, checkboxChecked: false };
      },
    },
  };
}

/** What the page says about itself once the shell's CSS is in it. */
const MEASURE = `(() => {
  const rect = (element) => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }; };
  const style = (element, property) => getComputedStyle(element).getPropertyValue(property);
  const sidebar = document.querySelector('[data-slot="sidebar"] > :first-child');
  const header = document.getElementById('topbar');
  return {
    viewport: { width: innerWidth, height: innerHeight },
    drag: style(header, '-webkit-app-region').trim(),
    click: style(document.getElementById('more'), '-webkit-app-region').trim(),
    headerPaddingRight: parseFloat(style(header, 'padding-right')),
    sidebarPaddingTop: parseFloat(style(sidebar, 'padding-top')),
    first: rect(document.getElementById('first')),
    more: rect(document.getElementById('more')),
  };
})()`;

async function run() {
  const preparation = Promise.withResolvers();
  const { outcome } = startShell(electronInterface(), {
    platform,
    assetsCandidates: [employeePackage()],
    markerPath: join(userData, 'first-run.json'),
    diagnosticLog: join(userData, 'logs', 'first-run.log'),
    log,
    appVersion: '0.0.0-probe',
    profile: 'heluo-desktop',
    profileDir: join(root, 'profile'),
    // A marker, not a version: the first-run record keeps whatever it is given, and compares by equality.
    dshVersion: 'probe',
    bindHost: '127.0.0.1',
    embeddedCommand: process.execPath,
    env: { PATH: process.env.PATH ?? '' },
    exec: () => {},
    loadInstaller: async () => ({
      runInit: async () => {
        await preparation.promise;
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
      PNPM_FROM_HOST_LINE: '工具：pnpm 由宿主提供',
      REINSTALL_LINE: '修复：清空后重试',
    }),
    createRuntime,
    spawnProfile: spawnProfile(),
    trayIcon: join(repository, 'docs', 'assets', 'branding', 'cyber-long', 'primary', 'sidebar-mark.png'),
    statusPage: shell('resources/status.html'),
    updatePage: shell('resources/update.html'),
    updateStatePath: join(userData, 'updates', 'notice.json'),
  });

  const statusVisible = await until(() => windows[0]?.isVisible(), 10_000);
  if (!statusVisible) {
    leave(2, 'the setup status page never became visible');
    return;
  }
  const [window] = windows;
  const [content] = views;
  const workspace = content.webContents;
  const setupTitle = await workspace.executeJavaScript('document.getElementById("title").textContent');
  check('setup-status-is-visible', setupTitle === '正在准备小原 Work', setupTitle);
  window.hide();
  preparation.resolve();
  const shellOutcome = await outcome;
  check('shell-started', shellOutcome.started, shellOutcome);

  const loaded = await until(() => logHas('INFO  workspace.loaded'), 15_000);
  check('workspace-loaded', loaded === true);
  check('setup-does-not-bring-window-back', loaded === true && !window.isVisible());
  (trayMenus.at(-1) ?? []).find((item) => item.label === '显示窗口').click();

  // ---- The window is its content: no title bar above it, and no page of the shell's own. ----
  const outer = window.getBounds();
  const inner = window.getContentBounds();
  const view = content.getBounds();
  check('content-is-the-window', view.x === 0 && view.y === 0 && view.width === inner.width && view.height === inner.height, { view, content: inner });
  if (frameless) {
    check('no-system-title-bar', outer.height === inner.height && outer.width === inner.width, { window: outer, content: inner });
  } else {
    check('system-frame-kept', outer.height > inner.height, { window: outer, content: inner });
  }
  const menu = electron.Menu.getApplicationMenu();
  const labels = (menu?.items ?? []).map((item) => item.label);
  check('no-menu-of-the-shell', !labels.some((label) => ['小原 Work', '文件', '编辑', '显示', '查看', '工具', '窗口', '帮助'].includes(label)), labels);
  check('the-window-loads-nothing-itself', window.webContents.getURL() === '', window.webContents.getURL());

  // ---- The injected CSS: the top drags, what is in it still clicks, and the controls keep their corner. ----
  await sleep(400);
  const page = await workspace.executeJavaScript(MEASURE);
  if (frameless) {
    check('top-of-page-drags', page.drag === 'drag' && page.click === 'no-drag', { drag: page.drag, click: page.click });
    if (platform === 'darwin') {
      // The traffic lights are at (14, 14) and 12 points tall: the sidebar's first control is below them.
      check('traffic-lights-keep-their-corner', page.sidebarPaddingTop === 38 && page.first.y >= 38, { paddingTop: page.sidebarPaddingTop, first: page.first });
    } else {
      // The caption buttons are about 138 CSS pixels wide, at the top-right; the page can be told how tall they are.
      const reserved = page.viewport.width - page.more.right;
      check('caption-buttons-keep-their-corner', page.headerPaddingRight >= 138 && reserved >= 138, { paddingRight: page.headerPaddingRight, reserved });
      const overlayHeight = await workspace.executeJavaScript("(() => {"
        + " const probe = document.createElement('div');"
        + " probe.style.cssText = 'position:fixed;top:0;height:env(titlebar-area-height,0px)';"
        + ' document.body.append(probe);'
        + ' const height = probe.getBoundingClientRect().height;'
        + ' probe.remove();'
        + ' return height;'
        + ' })()');
      check('caption-buttons-are-as-tall-as-configured', overlayHeight === OVERLAY_HEIGHT, overlayHeight);
    }
  } else {
    check('system-frame-needs-no-clearance', page.headerPaddingRight === 0 && page.sidebarPaddingTop === 0, { paddingRight: page.headerPaddingRight, paddingTop: page.sidebarPaddingTop });
  }

  // ---- The log follows what happened, and keeps no address whole. ----
  await until(() => logHas('renderer.console'), 5_000);
  for (const [fragment, name] of [
    ['INFO  app.start', 'app.start'],
    ['INFO  first-run.done', 'first-run.done'],
    ['INFO  runtime.phase phase=ready', 'runtime ready'],
    ['INFO  workspace.loaded origin=http://127.0.0.1', 'workspace.loaded'],
    ['ERROR renderer.console page=workspace text=probe renderer error marker', 'renderer console error'],
  ]) {
    check(`log-has-${name}`, logHas(fragment), fragment);
  }
  const lines = readLog();
  check('log-keeps-no-token', lines.length > 0 && !lines.some((line) => line.includes(TOKEN)), `${lines.length} lines`);

  // ---- Closing is not quitting: the window goes, the work stays. ----
  window.close();
  await sleep(400);
  check('closing-hides-the-window', window.isVisible() === false && window.isDestroyed() === false, { visible: window.isVisible(), destroyed: window.isDestroyed() });
  check('closing-keeps-the-web-profile', profile.exited === false, { exited: profile.exited });
  check('closing-is-in-the-log', logHas('INFO  window.close action=hide'));

  // ---- The tray brings it back, and shows the way to the logs. ----
  const [tray] = trays;
  check('tray-exists', trays.length === 1 && typeof tray?.emit === 'function');
  tray.emit('click');
  await sleep(300);
  check('tray-brings-the-window-back', window.isVisible() === true, { visible: window.isVisible() });
  const trayLabels = (trayMenus.at(-1) ?? []).map((item) => item.label ?? item.type);
  check('tray-shows-the-way-to-the-logs', trayLabels.includes('打开日志文件夹') && trayLabels.at(-1) === '退出', trayLabels);

  // ---- A renderer that is gone is told. ----
  workspace.forcefullyCrashRenderer();
  check('renderer-gone-is-in-the-log', Boolean(await until(() => logHas('renderer.gone'), 10_000)));

  // ---- Quitting from the tray: nobody is asked, the web profile leaves first, then the app. ----
  (trayMenus.at(-1) ?? []).find((item) => item.label === '退出').click();
  const left = await Promise.race([leaving.then(() => true), sleep(15_000).then(() => false)]);
  check('tray-quit-leaves', left === true);
  check('tray-quit-asks-nobody', dialogs.length === 0, dialogs.map((dialog) => dialog?.message));
  // The profile was asked, it left on its own, and the app waited for that.
  check('tray-quit-stops-the-web-profile-first', profile.exited === true && profile.signal === null && profile.code === 0,
    { exited: profile.exited, code: profile.code, signal: profile.signal });
  check('tray-quit-is-in-the-log', logHas('INFO  app.quit reason=tray') && logHas('INFO  runtime.phase phase=stopped'));

  const failed = facts.filter((fact) => fact.holds === false).length;
  process.stdout.write(`\n${facts.length - failed}/${facts.length} facts hold on ${platform} (${process.arch}), Electron ${process.versions.electron}.\n`);
  leave(failed === 0 ? 0 : 1);
}

electron.app.whenReady().then(run, (error) => leave(2, `the app never became ready: ${error?.message ?? error}`));
