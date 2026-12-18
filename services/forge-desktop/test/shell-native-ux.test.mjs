import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { employeePackage } from './helpers/fake-electron.mjs';
import { ORIGIN, tick, temp, world, toldOf } from './helpers/fake-electron.mjs';

function zoomEvent(key, { meta = false, control = false, code } = {}) {
  return {
    type: 'keyDown',
    key,
    code: code ?? (key === '=' || key === '+' ? 'Equal' : key === '-' || key === '_' ? 'Minus' : 'Digit0'),
    meta,
    control,
    alt: false,
    isAutoRepeat: false,
    preventDefault() {
      this.prevented = true;
    },
  };
}

function emitContextMenu(fx, params) {
  const workspace = fx.windows[0].page.webContents;
  workspace.emit('context-menu', {}, params);
}

function lastPopup(fx) {
  return fx.popups.at(-1)?.template ?? [];
}

function trayItem(fx, label) {
  return fx.trays[0].menu.find((item) => item.label === label);
}

test('workspace context menu is localized, blocks unsafe links, and opens external links through the guarded path', async (t) => {
  const fx = world(t, { electron: { platform: 'win32' } });
  assert.equal((await fx.shell.outcome).started, true);

  emitContextMenu(fx, {
    isEditable: true,
    editFlags: { canUndo: true, canRedo: false, canCut: false, canCopy: true, canPaste: true, canSelectAll: true },
  });
  assert.deepEqual(lastPopup(fx).map((item) => item.label ?? item.type), ['撤销', '重做', 'separator', '剪切', '复制', '粘贴', '粘贴为纯文本', '全选']);
  assert.equal(fx.popups.at(-1).options.window, fx.windows[0]);
  assert.equal(lastPopup(fx).some((item) => item.label === '检查元素'), false);

  emitContextMenu(fx, { linkURL: 'https://docs.corp.example/guide?token=secret' });
  const external = lastPopup(fx);
  assert.deepEqual(external.map((item) => item.label), ['在默认浏览器中打开', '复制链接地址']);
  external.find((item) => item.label === '在默认浏览器中打开').click();
  external.find((item) => item.label === '复制链接地址').click();
  assert.deepEqual(fx.externals, ['https://docs.corp.example/guide?token=secret']);
  assert.deepEqual(fx.copies, ['https://docs.corp.example/guide?token=secret']);
  const externalLog = toldOf(fx, 'external.open');
  assert.equal(externalLog.length, 1);
  assert.equal(externalLog[0].includes('token=secret'), false, 'only the origin is logged');

  emitContextMenu(fx, { linkURL: `${ORIGIN}/chat/1` });
  assert.deepEqual(lastPopup(fx).map((item) => item.label), ['复制链接地址']);
  assert.equal(fx.externals.length, 1);

  const beforeBlocked = fx.popups.length;
  emitContextMenu(fx, { linkURL: 'file:///etc/passwd' });
  assert.equal(fx.popups.length, beforeBlocked, 'backed links produce no menu');
  emitContextMenu(fx, { selectionText: '   ' });
  assert.equal(fx.popups.length, beforeBlocked, 'empty selection produces no menu');
});

test('devtools inspection is absent by default and appears only with the explicit debug flag', async (t) => {
  const production = world(t, { electron: { platform: 'win32' } });
  assert.equal((await production.shell.outcome).started, true);
  emitContextMenu(production, { selectionText: 'text', editFlags: { canCopy: true, canSelectAll: true } });
  assert.equal(lastPopup(production).some((item) => item.label === '检查元素'), false);

  const debug = world(t, { electron: { platform: 'win32' }, allowDevTools: true });
  assert.equal((await debug.shell.outcome).started, true);
  emitContextMenu(debug, { selectionText: 'text', editFlags: { canCopy: true, canSelectAll: true }, x: 12, y: 34 });
  const inspect = lastPopup(debug).find((item) => item.label === '检查元素');
  assert.notEqual(inspect, undefined);
  inspect.click();
  assert.deepEqual(debug.windows[0].page.webContents.inspections, [[12, 34]]);
});

test('workspace zoom shortcuts step within [0.8, 1.5], persist, and restore across a restart', async (t) => {
  const dir = temp(t);
  const preferencesPath = join(dir, 'preferences.json');
  const fx = world(t, { electron: { platform: 'win32' }, preferencesPath });
  assert.equal((await fx.shell.outcome).started, true);
  const workspace = fx.windows[0].page.webContents;

  workspace.emit('before-input-event', zoomEvent('=', { control: true }), zoomEvent('=', { control: true }));
  assert.equal(workspace.zoom, 1.1);
  workspace.emit('before-input-event', zoomEvent('=', { control: true, key: '+' }), zoomEvent('=', { control: true, key: '+' }));
  assert.equal(workspace.zoom, 1.2);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).zoomFactor, 1.2);

  workspace.emit('before-input-event', zoomEvent('-', { control: true }), zoomEvent('-', { control: true }));
  assert.equal(workspace.zoom, 1.1);
  workspace.emit('before-input-event', zoomEvent('0', { control: true }), zoomEvent('0', { control: true }));
  assert.equal(workspace.zoom, 1);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).zoomFactor, 1);

  // Reaching the upper bound stays at 1.5 rather than overflowing.
  for (let index = 0; index < 8; index += 1) {
    workspace.emit('before-input-event', zoomEvent('=', { control: true }), zoomEvent('=', { control: true }));
  }
  assert.equal(workspace.zoom, 1.5);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).zoomFactor, 1.5);

  const restarted = world(t, { electron: { platform: 'win32' }, preferencesPath });
  assert.equal((await restarted.shell.outcome).started, true);
  assert.equal(restarted.windows[0].page.webContents.zoom, 1.5, 'saved zoom is restored on the next workspace load');
  // A page reload may reset the view's zoom; the saved preference is applied again on load.
  restarted.windows[0].page.webContents.zoom = 1;
  restarted.windows[0].page.webContents.emit('did-finish-load');
  assert.equal(restarted.windows[0].page.webContents.zoom, 1.5);

  // Returning to the status page resets the view zoom to 100% without changing the preference.
  restarted.processes[0].exit({ code: 1, signal: null });
  await tick();
  await tick();
  assert.equal(restarted.windows[0].page.webContents.zoom, 1);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).zoomFactor, 1.5);
});

test('login item defaults on, syncs at packaged startup, and can be turned off and on from the tray', async (t) => {
  const dir = temp(t);
  const preferencesPath = join(dir, 'preferences.json');
  const fx = world(t, { electron: { platform: 'darwin', isPackaged: true }, preferencesPath });
  assert.equal((await fx.shell.outcome).started, true);
  assert.deepEqual(fx.loginItems, [{ openAtLogin: true, openAsHidden: true, args: ['--hidden'] }]);
  assert.equal(trayItem(fx, '开机自动启动').type, 'checkbox');
  assert.equal(trayItem(fx, '开机自动启动').checked, true);
  assert.equal(trayItem(fx, '全局快捷键唤起').checked, false);

  trayItem(fx, '开机自动启动').click();
  await tick();
  assert.deepEqual(fx.loginItems.at(-1), { openAtLogin: false, openAsHidden: true, args: ['--hidden'] });
  assert.equal(trayItem(fx, '开机自动启动').checked, false);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).openAtLogin, false);

  trayItem(fx, '开机自动启动').click();
  await tick();
  assert.deepEqual(fx.loginItems.at(-1), { openAtLogin: true, openAsHidden: true, args: ['--hidden'] });
  assert.equal(trayItem(fx, '开机自动启动').checked, true);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).openAtLogin, true);
});

test('login item failure rolls the checkbox and preference back and warns', async (t) => {
  const dir = temp(t);
  const preferencesPath = join(dir, 'preferences.json');
  const fx = world(t, {
    electron: { platform: 'win32', isPackaged: true, loginItemFails: true },
    preferencesPath,
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(trayItem(fx, '开机自动启动').checked, false);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).openAtLogin, false);
  assert.equal(fx.messages.at(-1).message, '无法设置开机自动启动');
  assert.equal(toldOf(fx, 'openAtLogin.failed').length, 1);
});

test('global hotkey is off by default, toggles from the tray, hides/reveals the window, and unregisters on quit', async (t) => {
  const dir = temp(t);
  const preferencesPath = join(dir, 'preferences.json');
  const fx = world(t, { electron: { platform: 'win32', isPackaged: true }, preferencesPath });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];

  trayItem(fx, '全局快捷键唤起').click();
  await tick();
  assert.equal(trayItem(fx, '全局快捷键唤起').checked, true);
  assert.equal(fx.shortcuts.has('CommandOrControl+Shift+X'), true);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).globalHotkeyEnabled, true);

  fx.triggerShortcut('CommandOrControl+Shift+X');
  assert.equal(window.visible, false);
  fx.triggerShortcut('CommandOrControl+Shift+X');
  assert.equal(window.visible, true);

  trayItem(fx, '全局快捷键唤起').click();
  await tick();
  assert.equal(trayItem(fx, '全局快捷键唤起').checked, false);
  assert.equal(fx.shortcuts.has('CommandOrControl+Shift+X'), false);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).globalHotkeyEnabled, false);

  trayItem(fx, '全局快捷键唤起').click();
  await tick();
  assert.equal(fx.shortcuts.has('CommandOrControl+Shift+X'), true);
  trayItem(fx, '退出').click();
  await tick();
  assert.equal(fx.unregisterAllCount() >= 1, true);
  assert.equal(fx.shortcuts.size, 0);
  assert.equal(toldOf(fx, 'hotkey.changed').length, 3);
});

test('hotkey registration conflict degrades without crashing and keeps the switch off', async (t) => {
  const dir = temp(t);
  const preferencesPath = join(dir, 'preferences.json');
  const fx = world(t, {
    electron: { platform: 'win32', isPackaged: true, shortcutFails: true },
    preferencesPath,
  });
  assert.equal((await fx.shell.outcome).started, true);
  trayItem(fx, '全局快捷键唤起').click();
  await tick();
  assert.equal(trayItem(fx, '全局快捷键唤起').checked, false);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).globalHotkeyEnabled, false);
  assert.equal(toldOf(fx, 'hotkey.conflict').length, 1);
  assert.equal(fx.messages.at(-1).message, '全局唤起快捷键不可用');
  assert.equal(fx.shortcuts.size, 0);
});

test('Linux autostart follows XDG_CONFIG_HOME and removes the desktop entry when disabled', async (t) => {
  const dir = temp(t);
  const preferencesPath = join(dir, 'preferences.json');
  const xdg = join(dir, 'xdg');
  const fx = world(t, {
    electron: { platform: 'linux', isPackaged: true },
    preferencesPath,
    userEnv: { XDG_CONFIG_HOME: xdg },
    homeDir: join(dir, 'home'),
    execPath: '/opt/heluo/heluo-forge-enterprise',
  });
  assert.equal((await fx.shell.outcome).started, true);
  const entry = join(xdg, 'autostart', 'heluo-forge-enterprise.desktop');
  assert.equal(existsSync(entry), true);
  const content = readFileSync(entry, 'utf8');
  assert.match(content, /^Name=小原 Work$/mu);
  assert.match(content, /^Exec="\/opt\/heluo\/heluo-forge-enterprise" --hidden$/mu);

  trayItem(fx, '开机自动启动').click();
  await tick();
  assert.equal(existsSync(entry), false);
  assert.equal(trayItem(fx, '开机自动启动').checked, false);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).openAtLogin, false);

  trayItem(fx, '开机自动启动').click();
  await tick();
  assert.equal(existsSync(entry), true);
  assert.equal(trayItem(fx, '开机自动启动').checked, true);
});

test('Linux autostart falls back to ~/.config/autostart when XDG_CONFIG_HOME is unset and cleans temp files on error', async (t) => {
  const dir = temp(t);
  const home = join(dir, 'home');
  const fx = world(t, {
    electron: { platform: 'linux', isPackaged: true },
    preferencesPath: join(dir, 'preferences.json'),
    userEnv: {},
    homeDir: home,
    execPath: '/opt/heluo/heluo-forge-enterprise',
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(existsSync(join(home, '.config', 'autostart', 'heluo-forge-enterprise.desktop')), true);

  const brokenXdg = join(dir, 'broken-xdg');
  const autostartDir = join(brokenXdg, 'autostart');
  // A directory at the target desktop file path makes atomic rename fail.
  mkdirSync(join(autostartDir, 'heluo-forge-enterprise.desktop'), { recursive: true });
  const failing = world(t, {
    electron: { platform: 'linux', isPackaged: true },
    preferencesPath: join(dir, 'broken-preferences.json'),
    userEnv: { XDG_CONFIG_HOME: brokenXdg },
    homeDir: home,
    execPath: '/opt/heluo/heluo-forge-enterprise',
  });
  assert.equal((await failing.shell.outcome).started, true);
  assert.equal(trayItem(failing, '开机自动启动').checked, false);
  assert.deepEqual(readdirSync(autostartDir), ['heluo-forge-enterprise.desktop']);
});

test('macOS application menu View zoom routes through native-ux clamping, persistence, and status-page isolation', async (t) => {
  const dir = temp(t);
  const preferencesPath = join(dir, 'preferences.json');
  const fx = world(t, { electron: { platform: 'darwin' }, preferencesPath });
  assert.equal((await fx.shell.outcome).started, true);
  const workspace = fx.windows[0].page.webContents;
  const viewSubmenu = fx.applicationMenus.at(-1).find((item) => item.label === '视图').submenu;
  const zoomIn = viewSubmenu.find((item) => item.label === '放大');
  const zoomOut = viewSubmenu.find((item) => item.label === '缩小');
  const resetZoom = viewSubmenu.find((item) => item.label === '实际大小');

  assert.equal(zoomIn.role, undefined);
  assert.equal(zoomIn.accelerator, 'CommandOrControl+=');
  assert.equal(zoomIn.enabled, true);
  for (let index = 0; index < 8; index += 1) zoomIn.click();
  assert.equal(workspace.zoom, 1.5);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).zoomFactor, 1.5);

  zoomOut.click();
  assert.equal(workspace.zoom, 1.4);
  resetZoom.click();
  assert.equal(workspace.zoom, 1);
  assert.equal(JSON.parse(readFileSync(preferencesPath, 'utf8')).zoomFactor, 1);

  // On the status page, View zoom items are disabled and do not change zoom.
  fx.processes[0].exit({ code: 1, signal: null });
  await tick();
  await tick();
  const statusViewSubmenu = fx.applicationMenus.at(-1).find((item) => item.label === '视图').submenu;
  assert.equal(statusViewSubmenu.find((item) => item.label === '放大').enabled, false);
  statusViewSubmenu.find((item) => item.label === '放大').click();
  assert.equal(workspace.zoom, 1);
});

test('packaged controls are not shown in an unpackaged shell', async (t) => {
  const fx = world(t, { electron: { platform: 'win32' } });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(trayItem(fx, '开机自动启动'), undefined);
  assert.equal(trayItem(fx, '全局快捷键唤起'), undefined);
  assert.deepEqual(fx.trays[0].menu.map((item) => item.label ?? item.type), ['小原 Work · 运行中', 'separator', '显示窗口', '设置…', 'separator', '关于 小原 Work', 'separator', '退出']);
});

test('--hidden stays in the tray for a daily start, while first run and failures still show the window', async (t) => {
  // A first run with --hidden must still show its setup page.
  const firstRun = world(t, { electron: { platform: 'darwin' }, argv: ['electron', '--hidden'] });
  assert.equal((await firstRun.shell.outcome).started, true);
  assert.equal(firstRun.windows[0].visible, true);

  // Prepare an initialized desktop and start it with --hidden.
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'));
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const setup = { assets: pkg.directory, profile: 'heluo-desktop', profileDir, markerPath: join(root, 'userData', 'first-run.json') };
  const init = world(t, { ...setup, electron: { platform: 'darwin' } });
  assert.equal((await init.shell.outcome).started, true);

  const hidden = world(t, { ...setup, electron: { platform: 'darwin' }, argv: ['electron', '--hidden'] });
  assert.equal((await hidden.shell.outcome).started, true);
  assert.equal(hidden.windows[0].visible, false, 'a normal hidden start stays in the tray');
  // The tray can reveal it, which ends the hidden start state.
  trayItem(hidden, '显示窗口').click();
  assert.equal(hidden.windows[0].visible, true);

  // A desktop without a tray cannot stay hidden: there would be no way back.
  const bare = world(t, { ...setup, electron: { platform: 'linux', tray: false }, argv: ['electron', '--hidden'] });
  assert.equal((await bare.shell.outcome).started, true);
  assert.equal(bare.windows[0].visible, true);

  // A startup failure still shows the status page.
  const failing = world(t, {
    electron: { platform: 'darwin', loadFails: 'ERR_CONNECTION_REFUSED' },
    argv: ['electron', '--hidden'],
    failureStopWaitMs: 10,
  });
  assert.equal((await failing.shell.outcome).started, true);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(failing.windows[0].visible, true);
});
