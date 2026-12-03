import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const [executable] = process.argv.slice(2);
const testHome = await mkdtemp(join(tmpdir(), 'forge-native-menu-user-'));
const userData = join(testHome, 'app');
const dshHome = join(testHome, 'dsh');
await mkdir(userData);
await mkdir(join(dshHome, 'profiles', 'heluo-desktop'), { recursive: true });
await writeFile(join(userData, 'first-run.json'), JSON.stringify({
  schema: 'heluo-first-run/1',
  profile: 'heluo-desktop',
  manifestDigest: createHash('sha256').update('{}').digest('hex'),
}));
try {
  await fetch('http://127.0.0.1:30810/', { signal: AbortSignal.timeout(500) });
  throw new Error('Isolated DSH port is in use');
} catch (error) {
  if (error.message !== 'fetch failed') throw error;
}
const startTime = Date.now();
const child = spawn(resolve(executable), ['--inspect=127.0.0.1:0', '--user-data-dir=' + userData, '--disable-background-networking',
  ...(process.env.FORGE_UAT_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])], {
  cwd: dirname(resolve(executable)),
  env: { ...process.env, DSH_HOME: dshHome, SHELL: '' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
const startupErrors = [];
let endpointFound = false;
const endpoint = Promise.withResolvers();
const exited = Promise.withResolvers();
child.once('error', (error) => {
  endpoint.reject(error);
  exited.resolve();
});
child.once('exit', (code) => {
  endpoint.reject(new Error('The installed app exited before connection, code ' + code + ': ' + startupErrors.slice(0, 5).join('\n')));
  exited.resolve();
});
createInterface({ input: child.stderr }).on('line', (line) => {
  const match = /^Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[\da-f-]+)$/u.exec(line);
  if (match) {
    endpointFound = true;
    endpoint.resolve(match[1]);
  }
  if (/EMBEDDED_RUNTIME_MISSING|Error \[ERR_|Error: |error while loading/u.test(line)) startupErrors.push(line);
});
const socket = new WebSocket(await Promise.race([endpoint.promise, pause(12_000, undefined, { ref: false }).then(() => {
  if (endpointFound) return;
  child.kill();
  throw new Error('Inspector unavailable: ' + startupErrors.slice(0, 5).join('\n'));
})]));
await Promise.race([once(socket, 'open'), pause(8_000, undefined, { ref: false }).then(() => {
  if (socket.readyState === WebSocket.CONNECTING) {
    child.kill();
    throw new Error('Installed app inspector did not open');
  }
})]);
const calls = new Map();
let nextCall = 0;
socket.addEventListener('message', ({ data }) => {
  const reply = JSON.parse(data);
  const pending = calls.get(reply.id);
  if (!pending) return;
  calls.delete(reply.id);
  if (reply.error || reply.result?.exceptionDetails) {
    pending.reject(new Error(reply.error?.message ?? reply.result.exceptionDetails.exception?.description ?? 'Inspector evaluation failed'));
  } else {
    pending.resolve(reply.result.result.value);
  }
});
socket.addEventListener('close', () => {
  for (const pending of calls.values()) pending.reject(new Error('Installed app inspector disconnected'));
  calls.clear();
});
const app = {
  async evaluate(callback, arg) {
    if (socket.readyState !== WebSocket.OPEN) throw new Error('Installed app inspector is not connected');
    const id = ++nextCall;
    const express = '(' + callback + ')(process.getBuiltinModule("node:module").createRequire(process.execPath)("electron"), ' + JSON.stringify(arg) + ')';
    const pending = Promise.withResolvers();
    calls.set(id, pending);
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: {
      expression: express, returnByValue: true, awaitPromise: true,
    } }));
    return Promise.race([pending.promise, pause(8_000, undefined, { ref: false }).then(() => {
      if (calls.delete(id)) throw new Error('Installed app inspector timed out');
    })]);
  },
  async close() {
    socket.close();
    await Promise.race([exited.promise, pause(6_000, undefined, { ref: false }).then(() => child.kill())]);
  },
};

async function waitFor(predicate, name, limit = 8_000) {
  const started = Date.now();
  while (Date.now() - started < limit) {
    if (await predicate()) return;
    await pause(40);
  }
  throw new Error('Timed out: ' + name);
}
const mac = process.platform === 'darwin';
const windows = process.platform === 'win32';
const linux = process.platform === 'linux';
const workbenchUrl = 'http://127.0.0.1:30810/';
const phases = [];
try {
  await waitFor(async () => {
    try {
      const response = await fetch(workbenchUrl + 'revision', { signal: AbortSignal.timeout(800) });
      return response.ok;
    } catch (error) {
      if (child.exitCode !== null) throw new Error('Installed app exited before the workbench opened, code ' + child.exitCode);
      return false;
    }
  }, 'isolated workbench listener', 16_000);
  await waitFor(() => app.evaluate(({ BrowserWindow, Menu }) => {
    const root = BrowserWindow.getAllWindows().find((win) => win.getBounds().width > 200);
    const page = root?.contentView.children[0]?.webContents;
    return page?.getTitle() === 'Installer Menu UAT' && Menu.getApplicationMenu().getMenuItemById('developer-tools').enabled;
  }), 'installed app loads a workbench');
  const startup = await app.evaluate(({ app, BrowserWindow, Menu }) => {
    const root = BrowserWindow.getAllWindows()[0];
    globalThis.__forgeMenuWindow = root;
    const menu = Menu.getApplicationMenu();
    menu.on('menu-will-show', () => {
      globalThis.__forgeMenuPopups = (globalThis.__forgeMenuPopups ?? 0) + 1;
    });
    return {
      electron: process.versions.electron, platform: process.platform, arch: process.arch, pid: process.pid,
      packaged: app.isPackaged, version: app.getVersion(),
      title: root.webContents.getURL(),
      menus: menu.items.filter((entry) => entry.visible).map((entry) => entry.label),
      tools: menu.items.find((entry) => entry.label.startsWith('工具')).submenu.items.map((entry) => [entry.label, entry.accelerator, entry.enabled]),
      edit: menu.items.find((entry) => entry.label.startsWith('编辑')).submenu.items.filter((entry) => entry.role).map((entry) => entry.role),
      menuBarVisible: root.isMenuBarVisible(),
      updateEnabled: menu.getMenuItemById('version-and-updates').enabled,
    };
  });
  const { pid, title, menus, tools, edit, menuBarVisible, updateEnabled, ...result } = startup;
  assert.equal(result.packaged, true);
  assert.equal(result.electron, '44.7.0');
  assert.equal(result.version, '0.0.1-menu-test');
  assert.deepEqual(menus.map((label) => label.replace(/\(&[A-Z]\)$/u, '')), mac
    ? ['小原办公', '文件', '编辑', '显示', '工具', '窗口', '帮助']
    : ['文件', '编辑', '查看', '工具', '窗口', '帮助']);
  assert.deepEqual(tools, [
    ['重新载入工作台', 'CommandOrControl+R', true],
    ['强制重新载入工作台', 'CommandOrControl+Shift+R', true],
    ['开发者工具', mac ? 'Alt+Command+I' : 'Ctrl+Shift+I', true],
  ]);
  assert.ok(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].every((role) => edit.includes(role.toLowerCase())));
  assert.equal(updateEnabled, false);
  phases.push('installed app and menu states');
  if (linux) {
    assert.equal(menuBarVisible, true);
    phases.push('Linux native window menu bar visible');
  }
  if (windows) {
    assert.match(title, /app\.asar\/src\/windows-menu-bar\.html$/u);
    await app.evaluate(async () => {
      await globalThis.__forgeMenuWindow.webContents.executeJavaScript("document.getElementById('application-menu').click()");
      // Keep the BrowserWindow handle and the product-owned view separate.
    });
    await waitFor(() => app.evaluate(() => globalThis.__forgeMenuPopups === 1), 'installed title-bar button opens native menu');
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu().closePopup(globalThis.__forgeMenuWindow));
    phases.push('Windows title-bar button to native popup');
    const f10 = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('show-application-menu').accelerator);
    assert.equal(f10, 'F10');
    if (process.env.FORGE_NATIVE_WINDOWS_KEY === '1') {
      await app.evaluate(() => {
        const win = globalThis.__forgeMenuWindow;
        win.show();
        win.focus();
        win.contentView.children[0].webContents.focus();
      });
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; $shell = New-Object -ComObject WScript.Shell; if (!$shell.AppActivate(' + pid
        + ')) { exit 5 }; Start-Sleep -Milliseconds 250; [System.Windows.Forms.SendKeys]::SendWait("{F10}")']);
      await waitFor(() => app.evaluate(() => globalThis.__forgeMenuPopups === 2), 'native F10 opens popup');
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu().closePopup(globalThis.__forgeMenuWindow));
      phases.push('Windows native F10 dispatch');
    }
  }

  async function activate(id, label) {
    if (mac && process.env.FORGE_MENU_AX) {
      await run(process.env.FORGE_MENU_AX, [String(pid), 'press', label], { timeout: 5_000 });
      return;
    }
    if (linux && process.env.FORGE_NATIVE_LINUX_KEY === '1') {
      const windowId = await app.evaluate(() => {
        const win = globalThis.__forgeMenuWindow;
        win.contentView.children[0].webContents.focus();
        return win.getNativeWindowHandle().readUInt32LE(0);
      });
      const shortcuts = { 'reload-workspace': 'ctrl+r', 'force-reload-workspace': 'ctrl+shift+r', 'developer-tools': 'ctrl+shift+i' };
      await run('xdotool', ['windowactivate', '--sync', String(windowId), 'key', '--clearmodifiers', shortcuts[id]], { timeout: 5_000 });
      return;
    }
    await app.evaluate(({ Menu }, itemId) => {
      const root = globalThis.__forgeMenuWindow;
      Menu.getApplicationMenu().getMenuItemById(itemId).click(undefined, root, {});
    }, id);
  }
  async function revision() {
    const response = await fetch(workbenchUrl + 'revision', { signal: AbortSignal.timeout(1_000) });
    return Number(await response.text());
  }
  for (const [id, label] of [['reload-workspace', '重新载入工作台'], ['force-reload-workspace', '强制重新载入工作台']]) {
    const before = await revision();
    await activate(id, label);
    await waitFor(async () => (await revision()) > before, label);
  }
  await activate('developer-tools', '开发者工具');
  await waitFor(() => app.evaluate(() => globalThis.__forgeMenuWindow.contentView.children[0].webContents.isDevToolsOpened()), 'Tool command opens workbench developer tools');
  await activate('developer-tools', '开发者工具');
  await waitFor(() => app.evaluate(() => !globalThis.__forgeMenuWindow.contentView.children[0].webContents.isDevToolsOpened()), 'Tool command closes workbench developer tools');
  if (mac && process.env.FORGE_MENU_AX) phases.push('all three Tools commands by macOS Accessibility menu');
  else if (linux && process.env.FORGE_NATIVE_LINUX_KEY === '1') phases.push('all three native Tools accelerators target workbench');
  else phases.push('all three registered native Tools commands target workbench');
  console.log(JSON.stringify({ ...result, phases, seconds: (Date.now() - startTime) / 1000 }));
} catch (error) {
  console.error(JSON.stringify({ phases, startupErrors: startupErrors.slice(0, 5) }));
  throw error;
} finally {
  await app.evaluate(({ app, dialog }) => {
    const original = dialog.showMessageBox;
    dialog.showMessageBox = (...args) => {
      const options = args.at(-1);
      return options?.type === 'question' ? Promise.resolve({ response: 0 }) : original(...args);
    };
    app.quit();
  }).catch(() => {});
  await app.close().catch(() => {});
}
