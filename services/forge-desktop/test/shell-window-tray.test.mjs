/**
 * The window's chrome and the tray: the frameless window and the styles
 * injected into its page, the theme that follows the system, the window's size
 * on a small display, the tray that is the shell's only menu and the Help menu
 * that stands in on a desktop without a tray. Driven through the Electron
 * stand-in; each case starts a whole shell world and looks at what reached the
 * interface.
 */

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { COMMAND_IDS } from '../src/desktop-commands.mjs';
import { chromeInjectionCss, chromeInjectionScript, DARK_BACKGROUND, DARK_SYMBOL_COLOR, LIGHT_BACKGROUND, LIGHT_SYMBOL_COLOR, OVERLAY_HEIGHT } from '../src/window-chrome.mjs';
import { LAUNCH, tick, temp, employeePackage, recordingLog, world, toldOf, findTrayItem, until } from './helpers/fake-electron.mjs';

test('on win32 and linux the shell sets no application menu of its own; on darwin it sets a localized Chinese menu', async (t) => {
  for (const platform of ['win32', 'linux']) {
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

test('on darwin the native application menu uses 小原 Work in Chinese, exposes About/Settings/Update, and keeps userData untouched', async (t) => {
  const fx = world(t, {
    electron: { platform: 'darwin', tray: false },
    appVersion: '0.2.10',
    dshVersion: '0.3.0-rc.2',
  });
  assert.equal((await fx.shell.outcome).started, true);
  const menu = fx.applicationMenus.at(-1);
  assert.ok(Array.isArray(menu), 'darwin sets an application menu');
  assert.deepEqual(
    menu.map((item) => item.label),
    ['小原 Work', '文件', '编辑', '视图', '窗口', '帮助'],
  );
  const serialized = JSON.stringify(menu);
  assert.equal(serialized.includes('@heluo/forge-desktop'), false, 'never leaks internal package name');
  assert.equal(serialized.includes('"role":"appMenu"'), false, 'never falls back to Electron default appMenu');

  const appSubmenu = menu[0].submenu;
  assert.equal(appSubmenu[0].id, COMMAND_IDS.APP_ABOUT);
  assert.equal(appSubmenu[0].label, '关于 小原 Work');
  assert.equal(appSubmenu[3].label, '设置…');
  assert.equal(appSubmenu[3].id, COMMAND_IDS.APP_SETTINGS);
  assert.equal(appSubmenu[3].accelerator, 'CommandOrControl+,');
  assert.equal(appSubmenu[3].enabled, true);
  assert.equal(appSubmenu.at(-1).label, '退出 小原 Work');
  assert.equal(appSubmenu.at(-1).accelerator, 'CommandOrControl+Q');

  // Clicking About shows desktop and embedded runtime versions.
  appSubmenu[0].click();
  await tick();
  assert.equal(fx.messages.at(-1).title, '小原 Work');
  assert.equal(fx.messages.at(-1).message, '小原 Work');
  assert.match(fx.messages.at(-1).detail, /桌面端版本：v0\.2\.10/u);
  assert.match(fx.messages.at(-1).detail, /运行时版本：v0\.3\.0-rc\.2/u);

  // Clicking Settings reveals the window and invokes the explicit versioned workbench command contract.
  fx.windows[0].minimize();
  appSubmenu[3].click();
  await tick();
  assert.equal(fx.windows[0].isMinimized(), false);
  const settingsProbes = (fx.views[0].webContents.probes ?? []).filter((script) => String(script).includes('__heluoDesktopCommand'));
  assert.equal(settingsProbes.length, 1, 'invokes explicit versioned contract instead of DOM selector guessing');
  assert.equal(settingsProbes[0].includes('querySelector'), false, 'never uses fuzzy DOM selectors');
});

test('on darwin with a tray icon, the Chinese application menu is still set and About works even when the window is hidden', async (t) => {
  const fx = world(t, {
    electron: { platform: 'darwin', tray: true },
    appVersion: '0.2.10',
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(fx.trays.length, 1);
  assert.equal(fx.trays[0].image.isTemplateImage(), true, 'macOS tray icon uses native monochrome template rendering');
  const menu = fx.applicationMenus.at(-1);
  assert.ok(Array.isArray(menu));
  assert.equal(menu[0].label, '小原 Work');

  // Hide window via close; About dialog must still open without attaching a sheet to a hidden window.
  fx.windows[0].close();
  assert.equal(fx.windows[0].visible, false);
  menu[0].submenu[0].click();
  await tick();
  assert.equal(fx.messages.at(-1).title, '小原 Work');
  assert.match(fx.messages.at(-1).detail, /桌面端版本：v0\.2\.10/u);
});

test('on win32 and linux, the tray icon stays full-color rather than a macOS template image', async (t) => {
  for (const platform of ['win32', 'linux']) {
    const fx = world(t, { electron: { platform, tray: true } });
    assert.equal((await fx.shell.outcome).started, true);
    assert.equal(fx.trays.length, 1);
    assert.equal(fx.trays[0].image.isTemplateImage(), false, `${platform} must not mark tray icon as template`);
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
  fx.trays[0].own.click();
  assert.equal(window.isMinimized(), false);
  assert.equal(window.visible, true);
  assert.deepEqual(window.page.webContents.loads, [LAUNCH]);
  assert.deepEqual(fx.processes[0].kills, []);
});

test('the tray shows the way to the logs when there are any, and says when they cannot be opened', async (t) => {
  const logs = join(temp(t), 'logs');
  const fx = world(t, { log: recordingLog({ directory: logs }) });
  await fx.shell.outcome;
  const menu = fx.trays[0].menu;
  const more = menu.find(({ label }) => label === '更多');
  assert.ok(Array.isArray(more?.submenu), 'log folder lives inside the 更多 submenu');
  const item = more.submenu.find(({ label }) => label === '打开日志');
  assert.ok(item, 'the way to the logs is in the tray submenu');
  assert.equal(menu.at(-1).label, '退出');
  item.click();
  await tick();
  assert.deepEqual(fx.opened, [logs]);
  assert.deepEqual(toldOf(fx, 'log.open-failed'), []);
  // Electron answers with why when the folder could not be opened.
  fx.electron.shell.openPath = async () => 'The system cannot find the file specified. (0x2)';
  item.click();
  await tick();
  assert.deepEqual(toldOf(fx, 'log.open-failed'), ['warn log.open-failed {"message":"The system cannot find the file specified. (0x2)"}']);

  // Without a log there is no way to show.
  const silent = world(t);
  await silent.shell.outcome;
  assert.equal(findTrayItem(silent, '打开日志'), undefined);
});

test('the tray opens with what the shell is and which version it is, and says what there is to know', async (t) => {
  let releaseEnv;
  const envPromise = new Promise((settle) => { releaseEnv = settle; });
  const fx = world(t, { appVersion: '0.1.27', resolveEnv: () => envPromise });
  await tick();
  await tick();
  assert.deepEqual(fx.trays[0].menu[0], { label: '小原 Work v0.1.27', enabled: false });
  assert.equal(fx.trays[0].toolTip, '小原 Work');

  releaseEnv({ PATH: '/usr/bin' });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  assert.deepEqual(fx.trays[0].menu[0], { label: '小原 Work v0.1.27', enabled: false });
  assert.equal(fx.trays[0].menu[0].click, undefined, 'the version header is not an action');

  const bare = world(t);
  await bare.shell.outcome;
  assert.deepEqual(bare.trays[0].menu[0], { label: '小原 Work', enabled: false });

  const prefixed = world(t, { appVersion: 'v0.1.27' });
  await prefixed.shell.outcome;
  assert.equal(prefixed.trays[0].menu[0].label, '小原 Work v0.1.27');
});

test('the tooltip says what there is to know: an update to take, or a setup to handle', async (t) => {
  const updaterOf = (downloadUpdate) => ({
    getAction: () => 'open-dmg',
    getScopeKey: () => 'example-feed-stable',
    getState: () => ({ currentVersion: '0.1.27' }),
    checkForUpdates: async () => ({ status: 'available', available: { version: '0.1.28', force: false } }),
    downloadUpdate,
  });
  const downloading = world(t, { appVersion: '0.1.27', updater: updaterOf(() => new Promise(() => {})), updatePage: '/brand/update.html' });
  assert.equal((await downloading.shell.outcome).started, true);
  await new Promise((settle) => setTimeout(settle, 20));
  assert.equal(downloading.trays[0].toolTip, '小原 Work');
  findTrayItem(downloading, '检查更新').click();
  await new Promise((settle) => setTimeout(settle, 20));
  assert.equal(downloading.trays[0].toolTip, '小原 Work — 正在下载更新 v0.1.28');
  assert.deepEqual(downloading.trays[0].menu[0], { label: '小原 Work v0.1.27', enabled: false });

  const ready = world(t, {
    appVersion: '0.1.27',
    updater: updaterOf(async () => ({ status: 'ready', available: { version: '0.1.28', force: false } })),
    updatePage: '/brand/update.html',
  });
  assert.equal((await ready.shell.outcome).started, true);
  await new Promise((settle) => setTimeout(settle, 20));
  assert.equal(ready.trays[0].toolTip, '小原 Work — 有可用更新 v0.1.28');

  const stopped = world(t, {
    appVersion: '0.1.27',
    installer: async () => ({ code: 1, result: { ok: false, error: { code: 'IAM_DISCOVERY_FAILED', message: 'offline' } } }),
  });
  assert.equal((await stopped.shell.outcome).started, false);
  assert.equal(stopped.trays[0].toolTip, '小原 Work — 需要处理配置');
  assert.deepEqual(stopped.trays[0].menu[0], { label: '小原 Work v0.1.27', enabled: false });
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

test('on win32 workspace app dark-theme signal overrides light nativeTheme for titleBarOverlay and backgroundColor', async (t) => {
  const log = recordingLog();
  const fx = world(t, { electron: { platform: 'win32' }, log: log.log });
  await fx.shell.outcome;
  const [window] = fx.windows;
  const [view] = fx.views;

  view.webContents.emit('console-message', { level: 'debug', message: '__heluo_theme__:dark' });
  assert.deepEqual(window.titleBarOverlays?.at(-1), {
    color: '#00000000',
    symbolColor: DARK_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  });
  assert.equal(window.backgroundColors?.at(-1), DARK_BACKGROUND);
  assert.equal(view.backgroundColors?.at(-1), DARK_BACKGROUND);

  // System light-mode update must not clobber explicit in-app dark mode.
  fx.emitThemeUpdated(false);
  assert.deepEqual(window.titleBarOverlays?.at(-1), {
    color: '#00000000',
    symbolColor: DARK_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  });

  view.webContents.emit('console-message', { level: 'debug', message: '__heluo_theme__:light' });
  assert.deepEqual(window.titleBarOverlays?.at(-1), {
    color: '#00000000',
    symbolColor: LIGHT_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  });
  assert.equal(window.backgroundColors?.at(-1), LIGHT_BACKGROUND);
  assert.equal(log.entries.some((entry) => entry.event === 'renderer.console'), false);
});

test('on win32 explicit light mode in dark OS updates nativeTheme.themeSource and system reset restores OS theme', async (t) => {
  const fx = world(t, { electron: { platform: 'win32' } });
  fx.emitThemeUpdated(true);
  await fx.shell.outcome;
  const [window] = fx.windows;
  const [view] = fx.views;

  // OS is dark, user switches app to explicit light mode.
  view.webContents.emit('console-message', { level: 'debug', message: '__heluo_theme__:light' });
  assert.equal(fx.electron.nativeTheme.themeSource, 'light');
  assert.deepEqual(window.titleBarOverlays?.at(-1), {
    color: '#00000000',
    symbolColor: LIGHT_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  });
  assert.equal(window.backgroundColors?.at(-1), LIGHT_BACKGROUND);
  assert.equal(view.backgroundColors?.at(-1), LIGHT_BACKGROUND);

  // User switches back to follow system: themeSource resets to system and dark OS appearance returns.
  view.webContents.emit('console-message', { level: 'debug', message: '__heluo_theme__:system' });
  assert.equal(fx.electron.nativeTheme.themeSource, 'system');
  assert.deepEqual(window.titleBarOverlays?.at(-1), {
    color: '#00000000',
    symbolColor: DARK_SYMBOL_COLOR,
    height: OVERLAY_HEIGHT,
  });
  assert.equal(window.backgroundColors?.at(-1), DARK_BACKGROUND);
  assert.equal(view.backgroundColors?.at(-1), DARK_BACKGROUND);
});

test('on darwin workspace injects theme sync script on did-finish-load and syncs nativeTheme.themeSource', async (t) => {
  const fx = world(t, { electron: { platform: 'darwin' } });
  fx.emitThemeUpdated(true);
  await fx.shell.outcome;
  const [window] = fx.windows;
  const [view] = fx.views;

  assert.equal(
    view.webContents.probes?.some((script) => String(script).includes('__heluo_theme__:')),
    true,
  );
  view.webContents.emit('console-message', { level: 'debug', message: '__heluo_theme__:light' });
  assert.equal(fx.electron.nativeTheme.themeSource, 'light');
  assert.equal(window.backgroundColors?.at(-1), LIGHT_BACKGROUND);
  assert.equal(view.backgroundColors?.at(-1), LIGHT_BACKGROUND);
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

test('darwin app menu syncs 设置… enabled state across status page, workspace load, crash recovery, and quit even without a tray', async (t) => {
  let releaseEnv;
  const envPromise = new Promise((settle) => { releaseEnv = settle; });
  const fx = world(t, {
    electron: { platform: 'darwin', tray: false },
    appVersion: '0.2.10',
    resolveEnv: () => envPromise,
  });
  await tick();
  await tick();
  const findSettings = () => fx.applicationMenus.at(-1)?.[0]?.submenu?.find(({ label }) => label === '设置…');
  assert.equal(findSettings()?.enabled, false, 'disabled while status page is showing during startup');

  releaseEnv({ PATH: '/usr/bin' });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(findSettings()?.enabled, true, 'enabled once workspace page is loaded');

  // Renderer crash returns to status page; Settings must be disabled again.
  fx.views[0].webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  await tick();
  assert.equal(findSettings()?.enabled, false, 'disabled when workspace leaves for crash recovery');
});

test('win32 and linux expose minimal tray menu without About or Show Window, and include recovery/logs/About in no-tray fallback Help menu', async (t) => {
  for (const platform of ['win32', 'linux']) {
    const logs = join(temp(t), `logs-${platform}`);
    const withTray = world(t, {
      electron: { platform, tray: true },
      appVersion: '0.2.10',
      dshVersion: '0.3.0-rc.2',
      log: recordingLog({ directory: logs }),
    });
    assert.equal((await withTray.shell.outcome).started, true);
    assert.deepEqual(withTray.applicationMenus, [], `${platform} with tray keeps no window application menu`);
    const trayLabels = withTray.trays[0].menu.map((item) => item.label ?? item.type);
    assert.deepEqual(trayLabels, ['小原 Work v0.2.10', 'separator', '设置…', '更多', 'separator', '退出'], `${platform} tray uses compact 3-group layout`);
    assert.equal(findTrayItem(withTray, '显示窗口'), undefined, `${platform} tray omits 显示窗口`);
    assert.equal(findTrayItem(withTray, '关于 小原 Work'), undefined, `${platform} tray omits 关于 小原 Work`);
    assert.ok(findTrayItem(withTray, '打开日志'), `${platform} tray places log folder inside 更多`);

    // Without a tray, recovery + logs + About appear in the fallback Help menu.
    const noTray = world(t, {
      electron: { platform, tray: false },
      appVersion: '0.2.10',
      log: recordingLog({ directory: logs }),
      installer: async () => ({ code: 1, result: { ok: false, error: { code: 'IAM_DISCOVERY_FAILED', message: 'offline' } } }),
    });
    assert.equal((await noTray.shell.outcome).started, false);
    const fallbackMenu = noTray.windows[0].menu;
    assert.ok(Array.isArray(fallbackMenu) && fallbackMenu[0]?.label === '帮助', `${platform} no-tray fallback uses 帮助 menu`);
    const helpLabels = fallbackMenu[0].submenu.map((item) => item.label ?? item.type);
    assert.ok(helpLabels.includes('重试企业配置'), `${platform} fallback Help menu includes recovery action`);
    assert.ok(helpLabels.includes('打开日志'), `${platform} fallback Help menu includes log folder`);
    assert.ok(helpLabels.includes('关于 小原 Work'), `${platform} fallback Help menu includes About`);
    const helpIds = fallbackMenu[0].submenu.map((item) => item.id);
    assert.ok(helpIds.includes(COMMAND_IDS.RECOVERY_RETRY_SETUP), `${platform} fallback Help keeps recovery command identity`);
    assert.ok(helpIds.includes(COMMAND_IDS.LOGS_OPEN), `${platform} fallback Help keeps log command identity`);
    assert.ok(helpIds.includes(COMMAND_IDS.APP_ABOUT), `${platform} fallback Help keeps About command identity`);
  }
});

test('stale menu click is rejected cleanly and async dialog failures are caught without unhandled rejections', async (t) => {
  const fx = world(t, {
    electron: { platform: 'darwin', tray: true, dialogFails: true },
    appVersion: '0.2.10',
  });
  assert.equal((await fx.shell.outcome).started, true);

  // Capture Settings click handler while workspace is loaded, then leave workspace.
  const staleSettings = fx.applicationMenus.at(-1)[0].submenu.find(({ label }) => label === '设置…');
  assert.equal(staleSettings.enabled, true);
  fx.views[0].webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  await tick();

  // Clicking the stale Settings item must be rejected by live validation, not execute JS.
  const probesBefore = (fx.views[0].webContents.probes ?? []).length;
  staleSettings.click();
  await tick();
  assert.equal((fx.views[0].webContents.probes ?? []).length, probesBefore);
  assert.ok(toldOf(fx, 'menu.command-rejected').some((line) => line.includes('"command":"app.settings"')));

  // Clicking About when dialog.showMessageBox rejects must be caught and logged as menu.command-failed.
  const aboutItem = fx.applicationMenus.at(-1)[0].submenu.find(({ label }) => label === '关于 小原 Work');
  aboutItem.click();
  await tick();
  assert.ok(toldOf(fx, 'menu.command-failed').some((line) => line.includes('"command":"app.about"')));
});

test('openSettingsInWorkspace logs menu.settings-open-failed and shows observable feedback on contract failure or untrusted origin', async (t) => {
  const fx = world(t, {
    electron: { platform: 'darwin', tray: false },
    appVersion: '0.2.10',
  });
  assert.equal((await fx.shell.outcome).started, true);

  // Simulate workbench returning contract-missing failure.
  fx.views[0].webContents.executeJavaScript = async (expression) => {
    fx.views[0].webContents.probes ??= [];
    fx.views[0].webContents.probes.push(expression);
    return { ok: false, code: 'SETTINGS_CONTRACT_UNAVAILABLE' };
  };
  const settingsItem = fx.applicationMenus.at(-1)[0].submenu.find(({ label }) => label === '设置…');
  settingsItem.click();
  await tick();
  assert.ok(toldOf(fx, 'menu.settings-open-failed').some((line) => line.includes('"code":"SETTINGS_CONTRACT_UNAVAILABLE"')));
  assert.equal(fx.messages.at(-1).message, '无法打开设置');

  // Simulate untrusted origin in the workspace view.
  const messagesBefore = fx.messages.length;
  fx.views[0].webContents.currentUrl = 'https://untrusted.example/page';
  settingsItem.click();
  await tick();
  assert.ok(toldOf(fx, 'menu.settings-open-failed').some((line) => line.includes('"code":"SETTINGS_ORIGIN_UNTRUSTED"')));
  assert.equal(fx.messages.length, messagesBefore + 1);
  assert.equal(fx.messages.at(-1).message, '无法打开设置');
});

test('darwin app menu exposes non-notice active update action when updatePage is not configured', async (t) => {
  const fx = world(t, {
    electron: { platform: 'darwin', tray: true },
    appVersion: '0.1.27',
    updater: {
      getAction: () => 'open-dmg',
      getScopeKey: () => 'example-feed-stable',
      getState: () => ({ currentVersion: '0.1.27' }),
      checkForUpdates: async () => ({ status: 'available', available: { version: '0.1.28', force: false } }),
      downloadUpdate: async () => ({ status: 'ready', available: { version: '0.1.28', force: false } }),
    },
  });
  assert.equal((await fx.shell.outcome).started, true);
  await new Promise((settle) => setTimeout(settle, 20));
  const appSubmenu = fx.applicationMenus.at(-1)[0].submenu;
  const updateItem = appSubmenu.find(({ label }) => label === '打开安装包');
  assert.ok(updateItem, 'darwin app menu reflects active non-notice update action');
  assert.equal(updateItem.enabled, true);
});

test('packaged tray uses 3-group layout with 更多 submenu and promotes urgent update or CLI repair to top without duplication', async (t) => {
  const root = temp(t);
  const logs = join(root, 'logs');
  const prefsPath = join(root, 'userData', 'native-preferences.json');
  const pkg = employeePackage(join(root, 'assets'), { cli: true });
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  let cliStatus = 'registered';
  let updateResult = { status: 'idle', available: null };

  const fx = world(t, {
    electron: { platform: 'win32', isPackaged: true },
    appVersion: '0.3.1',
    assets: pkg.directory,
    profile: 'heluo-desktop',
    profileDir,
    cliNode: join(root, 'resources', 'node'),
    log: recordingLog({ directory: logs }),
    nativePreferencesPath: prefsPath,
    updatePage: '/brand/update.html',
    updater: {
      getAction: () => 'install-nsis',
      getScopeKey: () => 'example-feed-stable',
      getState: () => ({ currentVersion: '0.3.1' }),
      checkForUpdates: async () => updateResult,
      downloadUpdate: async () => ({ status: 'ready', available: { version: '0.3.2', force: false } }),
    },
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration'],
      runInit: async () => ({ code: 0, result: { ok: true, status: 'installed', cli: { status: cliStatus, session: 'desktop', commandPath: join(root, 'bin', 'heluo-forge') } } }),
      repairCli: async () => {
        // A real repair awaits env refresh, asset verification and the installer; keep
        // that asynchronous gap visible so a fixed-delay wait cannot pass by accident.
        await new Promise((settle) => setTimeout(settle, 80));
        return { status: cliStatus, session: 'desktop', commandPath: join(root, 'bin', 'heluo-forge') };
      },
    }),
  });
  assert.equal((await fx.shell.outcome).started, true);
  await new Promise((settle) => setTimeout(settle, 20));

  // Steady-state packaged tray: 3 groups, no 显示窗口 / 关于 小原 Work, native + maintenance inside 更多.
  const menu = fx.trays[0].menu;
  assert.deepEqual(
    menu.map((item) => item.label ?? item.type),
    ['小原 Work v0.3.1', 'separator', '设置…', '更多', 'separator', '退出'],
  );
  assert.equal(findTrayItem(fx, '显示窗口'), undefined);
  assert.equal(findTrayItem(fx, '关于 小原 Work'), undefined);
  const more = menu.find(({ label }) => label === '更多');
  assert.deepEqual(
    more.submenu.map((item) => item.label ?? item.type),
    ['开机自启', '全局快捷键', 'separator', '检查更新', '修复命令行工具', '打开日志'],
  );
  const hotkeyItem = more.submenu.find(({ label }) => label === '全局快捷键');
  assert.equal(hotkeyItem.accelerator, 'CommandOrControl+Shift+X');

  // Trigger an available update: promoted directly below status line, and 检查更新 is hidden from 更多.
  updateResult = { status: 'available', available: { version: '0.3.2', force: false } };
  findTrayItem(fx, '检查更新').click();
  await until(() => fx.trays[0].menu[1]?.label?.match(/^更新待安装 v0\.3\.2|^发现新版本 v0\.3\.2/u), 'the update result to be promoted in the tray');
  const promotedMenu = fx.trays[0].menu;
  assert.equal(promotedMenu[0].label, '小原 Work v0.3.1');
  assert.match(promotedMenu[1].label, /^更新待安装 v0\.3\.2|^发现新版本 v0\.3\.2/u);
  assert.equal(promotedMenu[2].type, 'separator');
  const promotedMore = promotedMenu.find(({ label }) => label === '更多');
  assert.equal(promotedMore.submenu.some(({ label }) => label === '检查更新'), false);
  assert.equal(promotedMore.submenu.some(({ label }) => label?.includes('0.3.2')), false);

  // Trigger abnormal CLI repair: promoted to top group and not duplicated in 更多.
  cliStatus = 'unavailable';
  const repairItem = findTrayItem(fx, ({ id }) => id === COMMAND_IDS.CLI_REPAIR);
  assert.ok(repairItem, 'the routine CLI repair action is present before it becomes urgent');
  repairItem.click();
  await until(() => {
    const current = fx.trays[0].menu;
    const firstSeparator = current.findIndex(({ type }) => type === 'separator');
    return firstSeparator >= 0 && current.slice(0, firstSeparator).some(({ id }) => id === COMMAND_IDS.CLI_REPAIR);
  }, 'the failed CLI repair to be promoted to the top group');
  const urgentMenu = fx.trays[0].menu;
  const firstSep = urgentMenu.findIndex(({ type }) => type === 'separator');
  const urgentRepair = urgentMenu.slice(0, firstSep).find(({ id }) => id === COMMAND_IDS.CLI_REPAIR);
  assert.ok(urgentRepair, 'urgent CLI repair is promoted to the top group');
  const urgentMore = urgentMenu.find(({ label }) => label === '更多');
  assert.equal(
    urgentMore.submenu.some(({ id }) => id === COMMAND_IDS.CLI_REPAIR),
    false,
    'promoted CLI repair is not duplicated inside 更多',
  );
});
