#!/usr/bin/env electron
/**
 * Real-machine probe of what the workspace may show of the desktop: the screen
 * capture the shell lets through, what it refuses, and its own picker.
 *
 * The main script of the pinned Electron, running the real `shell.mjs`:
 *
 *   services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-display-capture-probe.mjs
 *
 * It needs no employee package and no dsh: a synthetic package is verified by the
 * shell's own rules, the installer is a stand-in, and the web profile is a loopback
 * page served by a child of this process. What is real is everything this probe is
 * about: Chromium's own permission requests, the display media request handler the
 * session calls, the window the system draws for the picker, the page it runs, the
 * screen or window that is handed over, and the log. Each fact is read from the main
 * process, never from a stand-in.
 *
 * The shell is told it is on macOS 14 (`osRelease`), so that it uses its own picker
 * rather than the one macOS 15 shows in the system's place: that one waits for a
 * person and calls no handler, and what the shell does around it is covered by the
 * unit tests and by the probe recorded in the design's verification notes.
 *
 * The exit code is 0 when every fact holds, 1 when one does not, and 2 when the probe
 * did not get as far as asking. A window is shown for a few seconds, and with it the
 * picker. One screen is captured for a moment and released at once; nothing of the
 * user's is touched: the user data, the profile and the package live in one temporary
 * directory, removed when every fact holds.
 *
 * Nothing here awaits the app's readiness at the top level: an ES module that is still
 * being evaluated holds the `ready` event back, so the two would wait for each other
 * for good.
 */

/** Leave at once, with the reason on stderr: a probe that cannot even load must not sit on a dialog. */
const stop = (message, code = 2) => {
  process.stderr.write(`${message}\n`);
  process.exit(code);
};
let electron;
const usage = 'this probe runs as the main script of the shell\'s Electron:\n'
  + '  services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-display-capture-probe.mjs';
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
  { tmpdir }, { dirname, join }, { fileURLToPath, pathToFileURL }] = await Promise.all([
  'node:crypto', 'node:child_process', 'node:fs', 'node:os', 'node:path', 'node:url',
].map(load));

const here = dirname(fileURLToPath(import.meta.url));
const repository = join(here, '..', '..');
const shell = (path) => join(repository, 'services', 'forge-desktop', path);
const [{ EMPLOYEE_PACKAGE_SCHEMA, locateEnterpriseAssets }, { createShellLog, shellLogDirectory }, { createRuntime },
  { startShell }] = await Promise.all([
  'src/first-run.mjs', 'src/log.mjs', 'src/runtime.mjs', 'src/shell.mjs',
].map((path) => load(shell(path))));

// ---------------------------------------------------------------------------------------------
// The probe's own bookkeeping: one fact per line, a place to keep what is left when one does not
// hold, and a way out that does not wait for anything.
// ---------------------------------------------------------------------------------------------

const platform = process.platform;
// A camera that is always there, so that asking for one reaches the shell's permission handler: on a
// machine without a camera Chromium gives up before it asks, and the refusal would not be the shell's.
electron.app.commandLine.appendSwitch('use-fake-device-for-media-stream');
const root = mkdtempSync(join(tmpdir(), 'forge-shell-display-probe-'));
const userData = join(root, 'user-data');
mkdirSync(userData, { recursive: true, mode: 0o700 });
electron.app.setPath('userData', userData);

const facts = [];
const skipped = [];
const check = (name, holds, detail) => {
  facts.push({ name, holds: Boolean(holds), detail });
  const said = detail === undefined ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  process.stdout.write(`${holds ? 'ok  ' : 'FAIL'} ${name}${said}\n`);
};
/** A fact this run had no way of asking. It is not held, and it is not failed: it is named. */
const skip = (name, reason) => {
  skipped.push(name);
  process.stdout.write(`SKIP ${name}: ${reason}\n`);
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
const watchdog = setTimeout(() => leave(2, 'the probe did not finish in time'), 120_000);
process.on('uncaughtException', (error) => leave(2, `uncaught ${error?.stack ?? error}`));
process.on('unhandledRejection', (reason) => leave(2, `unhandled ${reason?.stack ?? reason}`));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Resolves once `read` gives a value — awaited, when what it reads is a page's answer — or to null once `ms` has passed. */
async function until(read, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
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
/** The web profile's process: how it left, as its parent saw it. */
let profile = { child: null, exited: false, code: null, signal: null };
const log = createShellLog({ directory: shellLogDirectory(userData), echo: true });
const logDirectory = shellLogDirectory(userData);
const readLog = () => {
  try {
    return readdirSync(logDirectory).filter((name) => name.startsWith('shell-')).sort()
      .flatMap((name) => readFileSync(join(logDirectory, name), 'utf8').split('\n')).filter((line) => line !== '');
  } catch {
    return [];
  }
};
/** What the log was told about screen captures so far. */
const captureLog = () => readLog().filter((line) => line.includes('window.display-capture'));

/** Resolved in the moment the shell asks the app to leave; the probe holds the app there until it has read the facts. */
let askedToLeave;
const leaving = new Promise((resolve) => { askedToLeave = resolve; });
// Registered before the shell's own, so told first: the quit is held, and the shell's handler sees it held.
electron.app.on('before-quit', (event) => {
  event.preventDefault();
  askedToLeave();
});

// ---------------------------------------------------------------------------------------------
// The synthetic world: an employee package by the shell's own rules, a stand-in installer, and a web
// profile that is one loopback page.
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

/**
 * One capture as a page asks for it, and what it is left with: a record of the stream, or the
 * error Chromium gave. The stream is released at once. The page keeps no result by itself: the
 * caller reads the record through `executeJavaScript`.
 */
const ASK = `async function ask(kind) {
  try {
    const stream = kind === 'camera'
      ? await navigator.mediaDevices.getUserMedia({ video: true })
      : await navigator.mediaDevices.getDisplayMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: false });
    const record = { ok: true, video: stream.getVideoTracks().length, audio: stream.getAudioTracks().length, label: stream.getVideoTracks()[0]?.label ?? '' };
    stream.getTracks().forEach((track) => track.stop());
    return record;
  } catch (error) {
    return { ok: false, name: error?.name, message: String(error?.message ?? error) };
  }
}`;

const PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>probe workspace</title></head>
<style>html, body { margin: 0; height: 100%; font: 14px system-ui; color: #0e2a52; background: #f4f8fc; }</style>
<button id="ask">共享屏幕</button><button id="camera">摄像头</button><iframe id="frame" src="/frame" title="frame"></iframe>
<script>${ASK}</script>
</html>`;

/** The same ask from a sub-frame of the workspace: what the page's own frame may not have, neither may a frame in it. */
const FRAME = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>probe frame</title></head>
<script>${ASK}</script>
</html>`;

/** The web profile as the shell's entry starts one: this binary as Node, announcing its address, its pipes read by the runtime. */
function spawnProfile() {
  const server = join(root, 'web-profile.mjs');
  writeFileSync(server, [
    "import { createServer } from 'node:http';",
    `const page = ${JSON.stringify(PAGE)};`,
    `const frame = ${JSON.stringify(FRAME)};`,
    'const server = createServer((request, response) => {',
    "  if (request.url === '/favicon.ico') { response.writeHead(204); response.end(); return; }",
    "  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });",
    "  response.end(request.url === '/frame' ? frame : page);",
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

/** The Electron interface as the shell sees it, with what the probe must get hold of kept: the windows, the views, the tray and its menu. */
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
      showMessageBox: async () => ({ response: 1, checkboxChecked: false }),
    },
  };
}

/** The pickers the shell has open now, and the last one opened: the one a new request is waiting on. */
const standingPickers = () => windows.filter((candidate) => candidate !== windows[0] && !candidate.isDestroyed());
const newestPicker = () => standingPickers().at(-1);
/** Let the shell's own answer to a closing picker run: the window is gone, and whoever waited on it is told. */
async function closed(picker) {
  picker?.close();
  await until(() => picker === undefined || picker.isDestroyed(), 5_000);
  await sleep(200);
}
/** What the picker's page shows, read from it. */
const PICKER_STATE = `({ title: document.title, sources: document.querySelectorAll('.source').length, names: [...document.querySelectorAll('.source-name')].map((node) => node.textContent), kinds: [...document.querySelectorAll('.kind')].map((node) => node.textContent), firstFocused: document.activeElement?.classList.contains('source') ?? false, external: [...document.querySelectorAll('[src], [href]')].filter((node) => /^(https?:|file:)/.test(node.getAttribute('src') ?? node.getAttribute('href') ?? '')).length })`;

async function run() {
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
      runInit: async () => ({ code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }),
      PNPM_FROM_HOST_LINE: '工具：pnpm 由宿主提供',
      REINSTALL_LINE: '修复：清空后重试',
    }),
    createRuntime,
    spawnProfile: spawnProfile(),
    trayIcon: join(repository, 'docs', 'assets', 'branding', 'cyber-long', 'primary', 'sidebar-mark.png'),
    statusPage: shell('resources/status.html'),
    updatePage: shell('resources/update.html'),
    displayPickerPage: shell('resources/display-picker.html'),
    // The shell's own picker, as on macOS 14: see the head of this file.
    osRelease: '23.6.0',
    updateStatePath: join(userData, 'updates', 'notice.json'),
  });

  check('shell-started', (await outcome).started === true, await outcome);
  const loaded = await until(() => readLog().some((line) => line.includes('INFO  workspace.loaded')), 15_000);
  check('workspace-loaded', loaded === true);
  if (!loaded) {
    leave(2, 'the workspace page never loaded');
    return;
  }
  const [window] = windows;
  const workspace = views[0].webContents;
  await until(() => workspace.mainFrame.frames.length > 0, 5_000);

  // ---- Nobody asked: Chromium does not refuse a screen capture by itself, so the shell does. ----
  // Transient activation outlives a gesture for some seconds, so this is the first thing the page is
  // told, before any gesture is given to it. The ask is not waited on without a limit: were a picker
  // to open for it, the probe would sit there with it.
  const idle = await Promise.race([workspace.executeJavaScript('ask("screen")', false), sleep(6_000).then(() => null)]);
  check('a-screen-nobody-asked-for-is-refused', idle?.ok === false && idle.name === 'AbortError', idle);
  await until(() => captureLog().length > 0, 3_000);
  const idleTold = captureLog().at(-1) ?? '';
  check('and-the-log-says-why', idleTold.includes('event=refused') && idleTold.includes('reason=NO_GESTURE'), idleTold);
  check('and-no-picker-was-opened', standingPickers().length === 0);
  for (const opened of standingPickers()) await closed(opened);

  // ---- A camera is the same permission string as a screen, and is still refused. ----
  const camera = await workspace.executeJavaScript('ask("camera")', true);
  check('camera-stays-refused', camera?.ok === false && camera.name === 'NotAllowedError', camera);

  // ---- A sub-frame of the workspace is not the workspace: the permission itself is refused there. ----
  const toldBefore = captureLog().length;
  const subFrame = workspace.mainFrame.frames[0];
  const fromFrame = await Promise.race([
    subFrame.executeJavaScript('ask("screen")', true).catch((error) => ({ ok: false, name: 'PROBE', message: String(error?.message ?? error) })),
    sleep(6_000).then(() => null),
  ]);
  check('a-sub-frame-is-refused', fromFrame?.ok === false && fromFrame.name === 'NotAllowedError', fromFrame);
  check('and-nothing-reaches-the-display-handler', captureLog().length === toldBefore, captureLog().slice(toldBefore));
  check('and-no-picker-for-it-either', standingPickers().length === 0);
  for (const opened of standingPickers()) await closed(opened);

  // ---- The person asks: the shell's picker opens over the workspace. ----
  let asking = workspace.executeJavaScript('ask("screen")', true);
  const picker = await until(newestPicker, 8_000);
  check('the-picker-opens-for-a-request-with-a-gesture', picker !== null && picker !== undefined);
  if (!picker) {
    leave(1, 'no picker to ask with');
    return;
  }
  await until(() => picker.isVisible(), 5_000);
  check('the-picker-is-visible-over-the-workspace', picker.isVisible() && picker.getParentWindow() === window);
  check('the-picker-is-modal', picker.isModal());
  const preferences = picker.webContents.getLastWebPreferences();
  check('the-picker-is-hardened', preferences?.contextIsolation === true && preferences?.sandbox === true && preferences?.nodeIntegration === false
    && preferences?.webSecurity === true && (preferences.preload ?? undefined) === undefined, preferences);
  check('the-picker-loads-the-shell-page-only', picker.webContents.getURL() === pathToFileURL(shell('resources/display-picker.html')).href, picker.webContents.getURL());
  const state = await until(() => picker.webContents.executeJavaScript(PICKER_STATE).catch(() => null), 5_000);
  check('the-picker-lists-the-screens-and-windows', state !== null && state.sources > 0 && state.names.every((name) => name !== '') && state.kinds.every((kind) => kind === '屏幕' || kind === '窗口'), state);
  check('the-first-source-can-be-chosen-at-once', state?.firstFocused === true, state?.firstFocused);
  check('the-picker-loads-nothing-from-outside', state?.external === 0, state?.external);
  check('nothing-is-handed-over-before-a-choice', captureLog().every((line) => !line.includes('event=granted')), captureLog());

  // ---- While the picker is open, a second ask of the same page opens no second picker. ----
  // Chromium holds that ask until the first has ended, so the shell's own one-at-a-time rule is not
  // what stands between them here; what became of the held ask is noted, not judged.
  let held = null;
  void workspace.executeJavaScript('ask("screen")', true).then((record) => { held = record; });
  await sleep(1_500);
  check('a-second-ask-opens-no-second-picker', picker.isDestroyed() === false && standingPickers().length === 1);
  check('and-the-first-keeps-waiting', captureLog().every((line) => !line.includes('event=granted')), captureLog());

  // ---- Escape in the picker is a cancel: nothing is handed over, and the window goes. ----
  picker.webContents.focus();
  picker.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  // The key down may have ended the picker already; the key up is then sent to nothing.
  if (!picker.isDestroyed()) picker.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  const cancelled = await Promise.race([asking, sleep(8_000).then(() => null)]);
  check('escape-hands-over-nothing', cancelled?.ok === false && cancelled.name === 'AbortError', cancelled);
  check('and-the-picker-goes', picker.isDestroyed() === true);
  check('and-the-log-says-cancelled', captureLog().some((line) => line.includes('event=cancelled') && line.includes('reason=cancel')), captureLog());
  // The held ask is the shell's now that the first has ended: if it is given a picker, the probe closes it.
  const heldPicker = await until(() => { const opened = newestPicker(); return opened !== undefined && opened !== picker ? opened : null; }, 5_000);
  await closed(heldPicker);
  await until(() => held !== null, 8_000);
  for (const opened of standingPickers()) await closed(opened);
  process.stdout.write(`NOTE the ask Chromium held behind the first ended as ${JSON.stringify(held)}; the log: ${JSON.stringify(captureLog().slice(-3))}\n`);

  // ---- A screen is chosen: that screen, as a picture, and nothing else. ----
  const access = platform === 'darwin' ? electron.systemPreferences.getMediaAccessStatus('screen') : 'granted';
  if (access !== 'granted') {
    skip('a-chosen-screen-is-handed-over-as-a-picture-only', `macOS does not let this app record the screen (${access})`);
    skip('the-picker-goes-once-it-has-answered', `macOS does not let this app record the screen (${access})`);
    skip('and-the-log-says-granted-without-what-was-shown', `macOS does not let this app record the screen (${access})`);
  } else {
    const toldBeforeChoice = captureLog().length;
    const askAt = Date.now();
    asking = workspace.executeJavaScript('ask("screen")', true);
    const choosing = await until(newestPicker, 8_000);
    // The window is there before its page has the list: the choice waits for the list.
    const listed = await until(() => choosing?.webContents.executeJavaScript("document.querySelectorAll('.source').length").catch(() => 0), 5_000);
    check('the-picker-has-a-list-to-choose-from', listed > 0, { listed, ms: Date.now() - askAt });
    const chosen = listed > 0
      ? await choosing.webContents.executeJavaScript("(() => { const card = document.querySelector('.source'); card.click(); return card.getAttribute('aria-label'); })()")
      : null;
    const granted = await Promise.race([asking, sleep(15_000).then(() => null)]);
    check('a-chosen-screen-is-handed-over-as-a-picture-only', granted?.ok === true && granted.video === 1 && granted.audio === 0, { granted, chosen: typeof chosen === 'string' ? chosen.slice(0, 5) : chosen });
    check('the-picker-goes-once-it-has-answered', choosing?.isDestroyed() === true);
    // Two lines: that a request was asked, and that it was granted — by the shell's picker, never what was on it.
    const told = captureLog().slice(toldBeforeChoice);
    check('and-the-log-says-granted-without-what-was-shown', told.length === 2 && told[0].includes('event=asked')
      && told[1].includes('event=granted') && told[1].includes('via=shell-picker')
      && (typeof chosen !== 'string' || !told.some((line) => line.includes(chosen.replace(/^(共享屏幕|共享窗口)：/u, '')))), told);
  }

  // ---- Whatever a failed fact left open is closed: the work is still there to be left. ----
  for (const opened of standingPickers()) await closed(opened);
  const lines = readLog();
  check('log-keeps-no-token', lines.length > 0 && !lines.some((line) => line.includes(TOKEN)), `${lines.length} lines`);

  trayMenus.findLast((menu) => menu.some((item) => item.label === '退出'))?.find((item) => item.label === '退出')?.click();
  const left = await Promise.race([leaving.then(() => true), sleep(15_000).then(() => false)]);
  check('tray-quit-leaves', left === true);
  check('the-web-profile-leaves-first', profile.exited === true && profile.signal === null && profile.code === 0,
    { exited: profile.exited, code: profile.code, signal: profile.signal });

  const failed = facts.filter((fact) => fact.holds === false).length;
  process.stdout.write(`\n${facts.length - failed}/${facts.length} facts hold on ${platform} (${process.arch}), Electron ${process.versions.electron}.\n`);
  if (skipped.length > 0) process.stdout.write(`${skipped.length} not asked: ${skipped.join(', ')}.\n`);
  leave(failed === 0 ? 0 : 1);
}

electron.app.whenReady().then(run, (error) => leave(2, `the app never became ready: ${error?.message ?? error}`));
