/**
 * Assembly tests of the desktop shell, end to end: `shell.mjs` and the
 * controllers it assembles, driven together through a stand-in for the
 * Electron interface. Each case follows one whole journey — a first run into
 * the workspace, a start told in its last log line, a quit — and looks at what
 * reached the interface: windows, dialogs, killed processes, opened addresses.
 * One concern at a time is in the `shell-*.test.mjs` suites beside this file;
 * the stand-in and the fixtures they all share are in `./helpers/fake-electron.mjs`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { createShellLog, shellLogFileName } from '../src/log.mjs';
import { TOKEN, ORIGIN, LAUNCH, sha256Of, tick, temp, world, shownAndOpened, told, toldOf } from './helpers/fake-electron.mjs';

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
  assert.deepEqual(
    fx.trays[0].menu.map((item) => item.label ?? item.type),
    ['小原 Work · 运行中', 'separator', '显示窗口', '设置…', 'separator', '关于 小原 Work', 'separator', '退出'],
  );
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
  fx.trays[0].menu.find(({ label }) => label === '显示窗口').click();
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
  assert.deepEqual(fx.trays[0].menu[0], { label: '小原 Work · 正在退出', enabled: false });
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

test('Linux and Windows hide the default window menu bar while darwin keeps its application menu', async (t) => {
  const linuxWithTray = world(t, { electron: { platform: 'linux' } });
  assert.equal((await linuxWithTray.shell.outcome).started, true);
  assert.equal(linuxWithTray.windows[0].menu, null);

  const winWithTray = world(t, { electron: { platform: 'win32' } });
  assert.equal((await winWithTray.shell.outcome).started, true);
  assert.equal(winWithTray.windows[0].menu, null);

  const darwinWithTray = world(t, { electron: { platform: 'darwin' } });
  assert.equal((await darwinWithTray.shell.outcome).started, true);
  assert.equal(Object.hasOwn(darwinWithTray.windows[0], 'menu'), false);
});
