/**
 * The workspace's start and its page: the local service that does not come up
 * or stops unconfirmed, the first page that cannot be loaded, what the page
 * prints and where it may navigate, and what it may ask of the system. Driven
 * through the Electron stand-in; each case starts a whole shell world and
 * looks at what reached the interface and the log.
 */

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { ShellError } from '../src/errors.mjs';
import { guidanceFor } from '../src/shell.mjs';
import { TOKEN, ORIGIN, LAUNCH, tick, until, temp, webProfile, stuckProfile, world, told, toldOf, assertPermission } from './helpers/fake-electron.mjs';

/** Let a scheduled reload or a dialog continuation run. */
const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

/** The shell's clock and timers, advanced a firing at a time: a grace period is not a test's wall clock. */
function manualClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimer(fn, ms) {
      const id = nextId;
      nextId += 1;
      timers.set(id, { id, fn, at: now + ms });
      return { id, unref() { return this; } };
    },
    clearTimer(timer) {
      if (timer !== null && typeof timer === 'object') timers.delete(timer.id);
    },
    runNext() {
      const due = [...timers.values()].sort((left, right) => left.at - right.at)[0];
      if (due === undefined) return false;
      timers.delete(due.id);
      now = due.at;
      due.fn();
      return true;
    },
    pending: () => timers.size,
  };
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

for (const platform of ['linux', 'win32']) test(`the page bridge restarts only the local workspace host after a trusted workspace request (${platform})`, async (t) => {
  const done = world(t);
  await done.shell.outcome;
  const first = webProfile();
  const second = webProfile();
  const profiles = [first, second];
  let spawns = 0;
  const fx = world(t, {
    assets: done.pkg.directory,
    markerPath: join(done.root, 'userData', 'first-run.json'),
    electron: { platform },
    spawnProfile: () => profiles[spawns++].handle,
  });
  assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
  await until(() => spawns === 1, 'the original workspace host to start');
  const [window] = fx.windows;
  const page = window.page.webContents;
  await until(
    () => (page.probes ?? []).some((script) => script.includes('heluoDesktop') && script.includes('#heluo-restart-host')),
    'the workspace page to receive the desktop bridge',
  );
  page.emit('did-navigate-in-page', {}, `${ORIGIN}/other#heluo-restart-host`, false);
  page.emit('did-navigate-in-page', {}, 'https://evil.corp.example/#heluo-restart-host', true);
  page.emit('did-navigate-in-page', {}, `${ORIGIN}/other#unrelated`, true);
  await tick();
  assert.deepEqual(first.kills, [], 'only a main-frame trusted-origin restart hash is accepted');

  page.emit('did-navigate-in-page', {}, `${ORIGIN}/other#heluo-restart-host`, true);
  await until(() => first.kills.length === 1, 'the old workspace process to be asked to stop');
  assert.deepEqual(first.kills, ['SIGTERM']);
  first.exit({ code: 0, signal: 'SIGTERM' });
  await until(() => spawns === 2, 'the restarted workspace host to start');
  assert.deepEqual(second.kills, []);
  await until(
    () => toldOf(fx, 'workspace.loaded').length >= 2,
    'the replacement workspace page to load',
  );
  assert.equal(toldOf(fx, 'workspace.host-restart').length, 1);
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
    { platform: 'linux', state: 'failed', code: 'START_TIMEOUT', action: 'retry-workspace', remedy: guidanceFor('START_TIMEOUT'), log: join(root, 'timeout.log'), resetOption: '1' },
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
    await until(() => stops === 1, 'the failed startup cleanup');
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
  const clock = manualClock();
  const fx = world(t, {
    rendererBackoffMs: [0, 0], setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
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
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.deepEqual(told(fx).filter((line) => / renderer\./u.test(line)), [
    'error renderer.console {"page":"workspace","text":"Uncaught TypeError: boom"}',
    'warn renderer.console {"page":"workspace","text":"a deprecation"}',
    'error renderer.console {"page":"workspace","text":"from an older Electron"}',
    'warn renderer.console {"page":"workspace","text":"a deprecation from an older Electron"}',
    'error renderer.gone {"page":"workspace","reason":"crashed","exitCode":5}',
    'info renderer.reload {"code":"RENDERER_CRASHED","reason":"crashed","exitCode":5,"attempt":1,"delayMs":0}',
  ]);
  assert.equal(workspace.loads.length, 2, 'the page is loaded again');
  assert.equal(fx.processes.length, 1, 'the service is not restarted');

  // While the status page is what the view shows, it is the one named.
  const startup = Promise.withResolvers();
  const early = world(t, { resolveEnv: () => startup.promise });
  await tick();
  early.windows[0].page.webContents.emit('console-message', { level: 'error', message: 'a missing image' });
  assert.deepEqual(toldOf(early, 'renderer.console'), ['error renderer.console {"page":"status","text":"a missing image"}']);
  startup.resolve({});
  assert.equal((await early.shell.outcome).started, true);
});

test('a renderer that keeps ending is reloaded twice, then left on the status page with a reload that keeps the service', async (t) => {
  const root = temp(t);
  const diagnosticLog = join(root, 'crash.log');
  const clock = manualClock();
  const fx = world(t, {
    rendererBackoffMs: [0, 0], diagnosticLog, setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  const loads = page.loads.length;

  page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 139 });
  assert.equal(clock.runNext(), true);
  await settle(0);
  page.emit('render-process-gone', {}, { reason: 'oom', exitCode: 137 });
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.equal(page.loads.length, loads + 2, 'the first two endings reload the page');
  assert.equal(fx.processes.length, 1, 'the live service is not restarted');

  page.emit('render-process-gone', {}, { reason: 'killed', exitCode: 9 });
  await settle(0);
  assert.equal(clock.runNext(), false, 'the third ending schedules no reload');
  assert.equal(page.loads.length, loads + 2, 'the third ending is not reloaded');
  const status = page.fileLoads.at(-1);
  assert.equal(status.query.state, 'failed');
  assert.equal(status.query.code, 'RENDERER_CRASH_LOOP');
  assert.equal(status.query.action, 'reload-workspace');
  assert.equal(fx.messages.length, 0, 'the status page is the account, not a modal quit');
  const entry = readFileSync(diagnosticLog, 'utf8');
  assert.match(entry, /工作台页面异常中断/u);
  assert.match(entry, /错误码：RENDERER_CRASH_LOOP/u);
  assert.match(entry, /原因：killed/u);
  assert.match(entry, /退出码：9/u);

  // The page's own address was kept before the status page loaded: a user's reload
  // returns to it without touching the running service.
  page.own['did-navigate-in-page'](
    {}, `${pathToFileURL(resolve('/brand/status.html')).href}#heluo-reload-workspace`, true,
  );
  await settle();
  assert.equal(page.loads.at(-1), LAUNCH);
  assert.equal(fx.processes.length, 1, 'the live service is still the same one');
  assert.equal(toldOf(fx, 'renderer.reload').length, 2, 'the user reload does not add an automatic one');
});

test('a renderer that ends while its page is loading recovers instead of becoming a fatal start failure', async (t) => {
  const clock = manualClock();
  const fx = world(t, {
    rendererBackoffMs: [0, 0], setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  const originalLoad = page.loadURL.bind(page);
  const blocked = Promise.withResolvers();
  let loads = 0;
  page.loadURL = (url) => {
    loads += 1;
    return loads === 1 ? blocked.promise : originalLoad(url);
  };

  page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.equal(loads, 1, 'the auto reload is loading');

  // The replacement renderer ends too, and Chromium rejects the load just before saying so.
  page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  blocked.reject(Object.assign(new Error('ERR_FAILED'), { code: 'ERR_FAILED', url: LAUNCH }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fx.messages.length, 0, 'no fatal dialog');
  assert.equal(fx.log.includes('quit'), false);

  assert.equal(clock.runNext(), true, 'the second ending schedules its own reload');
  await settle(0);
  assert.equal(loads, 2);
  assert.equal(page.loads.at(-1), LAUNCH);
});

test('a crashed page whose service has exited starts the service again instead of reloading a dead address', async (t) => {
  const clock = manualClock();
  const fx = world(t, {
    rendererBackoffMs: [0, 0], setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  for (let index = 0; index < 3; index += 1) {
    page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
    if (index < 2) assert.equal(clock.runNext(), true);
    await settle(0);
  }
  assert.equal(page.fileLoads.at(-1).query.action, 'reload-workspace');
  fx.processes[0].exit({ code: 1, signal: null });
  await settle(30);

  page.own['did-navigate-in-page'](
    {}, `${pathToFileURL(resolve('/brand/status.html')).href}#heluo-reload-workspace`, true,
  );
  await settle(50);
  assert.equal(fx.processes.length, 2, 'the dead service is started again');
  assert.equal(page.loads.at(-1), LAUNCH);
});

test('an unresponsive workbench waits out its grace period, then offers a reload that keeps the service', async (t) => {
  const clock = manualClock();
  const crashes = [];
  const fx = world(t, {
    telemetry: { verified() {}, record(row) { if (row.action === 'crash') crashes.push(row); } },
    answers: [1], rendererUnresponsiveGraceMs: 15, setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  const loads = page.loads.length;

  page.emit('unresponsive');
  assert.equal(clock.pending(), 1, 'one grace period is armed');
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.equal(fx.messages.length, 1);
  assert.equal(fx.messages[0].message, '工作台页面暂时没有响应');
  assert.deepEqual(fx.messages[0].buttons, ['继续等待', '重新加载工作台']);
  await settle(0);
  assert.equal(page.forcedCrashes, 1, 'the hung renderer is crashed so the reload can start');
  assert.deepEqual(crashes, [], 'a deliberate reload is not a crash');
  assert.equal(page.loads.length, loads + 1);
  assert.equal(fx.processes.length, 1);
  assert.deepEqual(toldOf(fx, 'renderer.unresponsive-reload'), ['info renderer.unresponsive-reload']);
});

test('a responsive event before the grace period cancels the prompt', async (t) => {
  const clock = manualClock();
  const fx = world(t, {
    rendererUnresponsiveGraceMs: 15, setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  page.emit('unresponsive');
  page.emit('responsive');
  assert.equal(clock.pending(), 0);
  assert.equal(clock.runNext(), false);
  assert.equal(fx.messages.length, 0);
  assert.deepEqual(toldOf(fx, 'renderer.responsive'), ['info renderer.responsive']);
});

test('choosing to keep waiting arms another grace period and asks again', async (t) => {
  const clock = manualClock();
  const fx = world(t, {
    answers: [0, 1], rendererUnresponsiveGraceMs: 15, setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  const loads = page.loads.length;

  page.emit('unresponsive');
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.equal(fx.messages.length, 1);
  assert.equal(clock.runNext(), true, 'the second grace period is armed');
  await settle(0);
  assert.equal(fx.messages.length, 2, 'the second grace period asks again');
  await settle(0);
  assert.equal(page.forcedCrashes, 1);
  assert.equal(page.loads.length, loads + 1);
  assert.deepEqual(toldOf(fx, 'renderer.unresponsive-wait'), ['info renderer.unresponsive-wait']);
});

test('an unresponsive page in the background asks when the window comes back', async (t) => {
  const clock = manualClock();
  const fx = world(t, {
    answers: [1], rendererUnresponsiveGraceMs: 15, setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const [win] = fx.windows;
  const page = win.page.webContents;
  const loads = page.loads.length;

  win.focused = false;
  page.emit('unresponsive');
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.equal(fx.messages.length, 0, 'no prompt while the user is elsewhere');
  assert.deepEqual(toldOf(fx, 'renderer.unresponsive-pending'), ['info renderer.unresponsive-pending {"graceMs":15}']);

  win.focused = true;
  win.own.focus();
  await settle(0);
  assert.equal(fx.messages.length, 1);
  assert.equal(fx.messages[0].message, '工作台页面暂时没有响应');
  await settle(0);
  assert.equal(page.forcedCrashes, 1);
  assert.equal(page.loads.length, loads + 1);
});

test('a page that answers while the unresponsive prompt is open is neither reloaded nor asked again', async (t) => {
  const gate = Promise.withResolvers();
  const clock = manualClock();
  const fx = world(t, {
    answers: [1], dialogGate: gate.promise, rendererUnresponsiveGraceMs: 15,
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  const loads = page.loads.length;

  page.emit('unresponsive');
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.equal(fx.messages.length, 1, 'the prompt is open');

  page.emit('responsive');
  gate.resolve();
  await settle(0);
  assert.equal(page.forcedCrashes, undefined, 'a healthy renderer is not force-crashed');
  assert.equal(page.loads.length, loads);
  assert.deepEqual(toldOf(fx, 'renderer.unresponsive-recovered'), ['info renderer.unresponsive-recovered']);
  assert.deepEqual(toldOf(fx, 'renderer.responsive'), ['info renderer.responsive']);
  assert.equal(clock.runNext(), false, 'no second grace period is armed');
});

test('a forced crash that never reports back stops claiming the next ending', async (t) => {
  const clock = manualClock();
  const fx = world(t, {
    answers: [1], rendererUnresponsiveGraceMs: 15, rendererBackoffMs: [0, 0], rendererForcedCrashWaitMs: 5,
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  const loads = page.loads.length;
  // A renderer that cannot be crashed: no render-process-gone follows the ask.
  let crashed = 0;
  page.forcefullyCrashRenderer = () => { crashed += 1; };

  page.emit('unresponsive');
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.equal(crashed, 1, 'the shell asked the renderer to end');
  assert.equal(clock.runNext(), true, 'the forced flag expires');
  await settle(0);
  // Expiry reloads the page itself (the fallback), so this load is the fallback's,
  // not the next ending's claim.
  assert.equal(page.loads.length, loads + 1, 'the expiry falls back to reloading the page');

  page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  await settle(0);
  assert.equal(page.loads.length, loads + 1, 'the next ending is not treated as the forced one');
  assert.equal(clock.runNext(), true, 'it follows the normal backoff path');
  await settle(0);
  assert.equal(page.loads.length, loads + 2);
});

test('a forced crash that never reports back falls back to a plain page reload instead of leaving the page hung', async (t) => {
  const clock = manualClock();
  const fx = world(t, {
    answers: [1], rendererUnresponsiveGraceMs: 15, rendererBackoffMs: [0, 0], rendererForcedCrashWaitMs: 50,
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  const loads = page.loads.length;
  // A renderer that cannot be crashed: no render-process-gone follows the ask.
  let crashed = 0;
  page.forcefullyCrashRenderer = () => { crashed += 1; };

  page.emit('unresponsive');
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.equal(crashed, 1, 'the shell asked the renderer to end');
  assert.equal(page.loads.length, loads, 'no reload while the forced ending is awaited');

  assert.equal(clock.runNext(), true, 'the forced-crash wait expires');
  await settle(0);
  assert.equal(page.loads.length, loads + 1, 'the timeout reloads the page itself instead of dropping the request');
  assert.deepEqual(toldOf(fx, 'renderer.unresponsive-reload-timeout'), ['warn renderer.unresponsive-reload-timeout'], 'the dropped ask is accounted for');
});

test('a pending unresponsive prompt does not survive a healthy workspace (re)entry', async (t) => {
  const clock = manualClock();
  const fx = world(t, {
    answers: [1], rendererUnresponsiveGraceMs: 15, setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await fx.shell.outcome;
  const [win] = fx.windows;
  const page = win.page.webContents;
  const loads = page.loads.length;

  // Background expiry parks the prompt for window refocus.
  win.focused = false;
  page.emit('unresponsive');
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.deepEqual(toldOf(fx, 'renderer.unresponsive-pending'), ['info renderer.unresponsive-pending {"graceMs":15}']);

  // A healthy workspace entry (sleep recovery / update restart) supersedes it.
  page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.equal(page.loads.length, loads + 1, 'the healthy page reloaded');

  win.focused = true;
  win.own.focus();
  await settle(0);
  assert.equal(fx.messages.length, 0, 'no stale prompt after refocus');
  assert.equal(page.forcedCrashes, undefined, 'the healthy page is not force-crashed by a stale ask');
});

test('a status page whose renderer ends is reloaded once, not in a loop', async (t) => {
  // The initial boot is on the status page until the environment resolves.
  const startup = Promise.withResolvers();
  const clock = manualClock();
  const crashes = [];
  const early = world(t, {
    telemetry: { verified() {}, record(row) { if (row.action === 'crash') crashes.push(row); } },
    resolveEnv: () => startup.promise, rendererStatusReloadDelayMs: 0,
    setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now,
  });
  await tick();
  const earlyPage = early.windows[0].page.webContents;
  const fileLoads = earlyPage.fileLoads.length;
  earlyPage.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  assert.equal(clock.runNext(), true);
  await settle(0);
  assert.equal(earlyPage.fileLoads.length, fileLoads + 1, 'the status page is loaded again');
  earlyPage.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  await settle(0);
  assert.equal(clock.runNext(), false);
  assert.equal(earlyPage.fileLoads.length, fileLoads + 1, 'a second ending is not reloaded');
  assert.equal(crashes.length, 2);
  assert.equal(crashes[0].crash_source, 'status');
  startup.resolve({});
  await early.shell.outcome;
  t.after(() => early.processes[0]?.exit());
});

test('a workspace load superseded mid-flight (ERR_ABORTED) is not escalated into a fatal exit', async (t) => {
  const startup = Promise.withResolvers();
  const fx = world(t, { resolveEnv: () => startup.promise });
  await tick();
  // The status page or a forced update took the view while this load was in
  // flight: Electron rejects the superseded load as ERR_ABORTED.
  fx.windows[0].page.webContents.loadURL = () => Promise.reject(
    Object.assign(new Error('ERR_ABORTED'), { code: 'ERR_ABORTED', url: LAUNCH }),
  );
  startup.resolve({});
  await fx.shell.outcome;
  await settle(30);
  assert.equal(fx.messages.length, 0, 'no fatal dialog');
  assert.equal(fx.log.includes('quit'), false);
  assert.deepEqual(fx.processes[0].kills, [], 'the healthy service is not stopped for a superseded load');
  assert.deepEqual(toldOf(fx, 'workspace.load-failed'), [], 'a superseded load is not a load failure');
});

test('a renderer ending reported just after its load rejection owns recovery instead of a fatal exit', async (t) => {
  const startup = Promise.withResolvers();
  const fx = world(t, { resolveEnv: () => startup.promise });
  await tick();
  const page = fx.windows[0].page.webContents;
  const blocked = Promise.withResolvers();
  page.loadURL = () => blocked.promise;
  startup.resolve({});
  await fx.shell.outcome;
  blocked.reject(Object.assign(new Error('ERR_FAILED'), { code: 'ERR_FAILED', url: LAUNCH }));
  await settle(20);
  // The ending travels over cross-process IPC and lands after the rejection —
  // later than one event-loop turn, inside the bounded wait.
  page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  await settle(150);
  assert.equal(fx.messages.length, 0, 'no fatal dialog');
  assert.equal(fx.log.includes('quit'), false);
  assert.ok(toldOf(fx, 'renderer.reload').length >= 1, 'the crash handler scheduled its reload');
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

test('when the host exits after the workspace loaded, the shell offers a retry instead of reconnecting forever', async (t) => {
  const root = temp(t);
  const diagnosticLog = join(root, 'runtime-exit.log');
  const at = new Date('2026-12-10T06:45:23.939Z');
  const first = webProfile();
  const replacement = webProfile();
  let spawns = 0;
  const fx = world(t, {
    diagnosticLog,
    now: () => at,
    spawnProfile: () => {
      spawns += 1;
      fx.processes.push(spawns === 1 ? first : replacement);
      return spawns === 1 ? first.handle : replacement.handle;
    },
  });
  assert.equal((await fx.shell.outcome).started, true);
  const [window] = fx.windows;
  const page = window.page.webContents;

  // The host service dies while the workspace page is live (issue #895).
  first.exit({ code: 0, signal: 'SIGTERM' });
  await tick();
  await tick();

  const failed = page.fileLoads.at(-1)?.query;
  assert.equal(failed?.state, 'failed', 'the window leaves the dead workspace for the status page');
  assert.equal(failed?.code, 'EXITED');
  assert.equal(failed?.action, 'retry-workspace');
  assert.match(failed?.remedy ?? '', /断开|重试/, 'the page says the local service disconnected and offers the retry');
  assert.equal(fx.messages.length, 0, 'no modal: the app stays for a retry');
  assert.equal(fx.log.includes('quit'), false);

  // The diagnostic record carries how the host left and the redacted tail of
  // what it printed, so the shutdown's cause can be read afterwards.
  const entry = readFileSync(diagnosticLog, 'utf8');
  assert.match(entry, /=== 2026-12-10T06:45:23\.939Z 应用未能启动 ===\n错误码：EXITED/u);
  assert.match(entry, /退出码：0/u);
  assert.match(entry, /本机服务标准输出（尾部）：\n {2}dsh web:/u);
  assert.equal(entry.includes(TOKEN), false, 'the launch token never reaches the diagnostic log');

  // Clicking retry starts a fresh host in place.
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  page.own['did-navigate-in-page']({}, `${statusUrl}#heluo-retry`, true);
  await tick();
  await tick();
  assert.equal(spawns, 2, 'the retry spawns a new host');
  assert.equal((await fx.shell.outcome).started, true);
});

test('when the host exits while the window is tucked away, the shell recovers in place without showing a failure page', async (t) => {
  const first = webProfile();
  const replacement = webProfile();
  let spawns = 0;
  const fx = world(t, {
    spawnProfile: () => {
      spawns += 1;
      return spawns === 1 ? first.handle : replacement.handle;
    },
  });
  assert.equal((await fx.shell.outcome).started, true);
  const [window] = fx.windows;
  const page = window.page.webContents;
  window.hide();

  first.exit({ code: 1, signal: null });
  await tick();
  await tick();
  await tick();

  assert.equal(spawns, 2, 'a new host starts in place');
  assert.equal(page.fileLoads.some(({ query }) => query?.code === 'EXITED'), false, 'no failure page over a hidden window');
  assert.equal(toldOf(fx, 'runtime.exit-hidden-recovering').length, 1);
  assert.equal(fx.log.includes('quit'), false);
});

test('a host exit before the workspace page loaded is left to the load path', async (t) => {
  const load = Promise.withResolvers();
  const profile = stuckProfile({ stdout: [`dsh web: ${LAUNCH}\n`], stderr: ['synthetic host exit\n'] });
  const fx = world(t, {
    electron: { workspaceLoad: load.promise },
    spawnProfile: () => profile.handle,
  });
  assert.equal((await fx.shell.outcome).started, true);
  const [window] = fx.windows;
  const page = window.page.webContents;

  // The host exits while the first page is still loading: the load path owns
  // the failure, so no second failure page is shown over it.
  profile.exit({ code: 1, signal: null });
  await tick();
  await tick();
  assert.equal(page.fileLoads.some(({ query }) => query?.code === 'EXITED' && query?.action === 'retry-workspace'), false);
});

test('crash telemetry separates renderer reasons and runtime signals without reporting clean exits or diagnostic text', async t => {
  const crashes = [];
  const telemetry = { verified() {}, record(row) { if (row.action === 'crash') crashes.push(row); } };
  const clock = manualClock();
  const fx = world(t, { telemetry, setTimer: clock.setTimer, clearTimer: clock.clearTimer, rendererNow: clock.now });
  await fx.shell.outcome;
  const page = fx.windows[0].page.webContents;
  page.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
  assert.deepEqual(crashes, []);
  page.emit('render-process-gone', {}, { reason: 'oom', exitCode: 137, message: 'private detail' });
  page.emit('render-process-gone', {}, { reason: 'private detail', exitCode: 'private detail' });
  assert.deepEqual(crashes, [
    { action: 'crash', outcome: 'failed', crash_source: 'workspace', crash_reason: 'RENDERER_OOM', exit_code: 137 },
    { action: 'crash', outcome: 'failed', crash_source: 'workspace', crash_reason: 'RENDERER_GONE' },
  ]);
  for (const [code, signal, reason] of [[null, 'SIGSEGV', 'RUNTIME_SIGSEGV'], [null, 'private detail', 'RUNTIME_SIGNAL'],
    [1, null, 'RUNTIME_EXIT'], [0, null, null]]) {
    crashes.length = 0;
    const rt = world(t, { telemetry });
    await rt.shell.outcome;
    rt.processes[0].exit({ code, signal });
    await tick();
    assert.deepEqual(crashes, reason ? [{ action: 'crash', outcome: 'failed', crash_source: 'runtime',
      crash_reason: reason, ...(code === null ? {} : { exit_code: code }) }] : []);
  }
});

test('WORKSPACE_FOUNDATION_UNVERIFIED emits sanitized reason into shell.failure and first-run.log', async (t) => {
  const root = temp(t);
  const diagnosticLog = join(root, 'foundation-fail.log');
  const fx = world(t, {
    diagnosticLog,
    makeRuntime: () => ({
      start: async () => {
        throw new ShellError('WORKSPACE_FOUNDATION_UNVERIFIED', 'managed profile check failed', { reason: 'receipt_or_tree_mismatch' });
      },
      stop: async () => {},
      snapshot: () => ({ phase: 'failed', origin: null, failure: null, exit: null, output: { stdout: '', stderr: '' } }),
    }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'WORKSPACE_FOUNDATION_UNVERIFIED', retryable: true });
  assert.deepEqual(toldOf(fx, 'shell.failure'), [
    'error shell.failure {"code":"WORKSPACE_FOUNDATION_UNVERIFIED","stage":"workspace","reason":"receipt_or_tree_mismatch","message":"managed profile check failed"}',
  ]);
  const entry = readFileSync(diagnosticLog, 'utf8');
  assert.match(entry, /错误码：WORKSPACE_FOUNDATION_UNVERIFIED\n说明：managed profile check failed\n子原因：receipt_or_tree_mismatch\n/u);
});

test('profile encoding: the workspace reports only a safe configuration hint and permits retry', async (t) => {
  const rejected = "config: this profile's .heluo-enterprise-config.json cannot be trusted";
  for (const [diagnostic, reason, hint] of [
    [rejected + ' (encoding)', 'profile_config_encoding', /UTF-8/u],
    [rejected + ' (invalid)', 'profile_config_invalid', /JSON/u],
    [rejected + ' (too-large)', 'profile_config_too_large', /256 KiB/u],
    ['office.managedModels.baseURL: a valid gateway baseURL is required', 'iam_gateway_invalid', /baseURL/u],
    ['managedModels.baseURL: managedModels.baseURL is required', 'iam_gateway_invalid', /baseURL/u],
  ]) {
    const profile = stuckProfile({ stderr: [
      '  heluo-iam\n    Package: @heluo/forge-core-iam\n    IamError: IAM configuration is invalid: ',
      diagnostic + '; private-sentinel\n  web-runtime (required)  webServer, forgeEnterpriseBase\n',
    ] });
    const fx = world(t, { verifyWorkspace: async () => ({ foundation: true }), spawnProfile: () => profile.handle });
    profile.exit({ code: 1 });
    assert.deepEqual(await fx.shell.outcome, { started: false, code: 'WORKSPACE_FOUNDATION_UNVERIFIED', retryable: true });
    const query = fx.windows[0].page.webContents.fileLoads.at(-1).query;
    assert.equal(query.action, 'retry-workspace');
    assert.ok(toldOf(fx, 'shell.failure')[0].includes('"' + reason + '"'));
    assert.match(query.reason, /配置|网关/u);
    assert.match(query.remedy, hint);
    assert.doesNotMatch(JSON.stringify([query, toldOf(fx, 'shell.failure')]), /private-sentinel|IamError/u);
  }
});

test('START_TIMEOUT records sanitized user-installed plugins in shell.failure and first-run.log', async (t) => {
  const root = temp(t);
  const diagnosticLog = join(root, 'timeout-plugins.log');
  const profileDir = join(root, 'profile');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
      'dsh-plugin-teamflow': '^0.3.5',
    },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle', 'dsh-plugin-teamflow'] } },
  }));
  const stuck = stuckProfile({ stderr: ['still starting\n'] });
  const fx = world(t, {
    diagnosticLog,
    profileDir,
    runtimeOptions: { startTimeoutMs: 30 },
    spawnProfile: () => stuck.handle,
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'START_TIMEOUT', retryable: true });
  const failureLine = toldOf(fx, 'shell.failure')[0] ?? '';
  assert.match(failureLine, /"userPlugins":\["dsh-plugin-teamflow@\^0\.3\.5"\]/u);
  const entry = readFileSync(diagnosticLog, 'utf8');
  assert.match(entry, /自装插件：dsh-plugin-teamflow@\^0\.3\.5/u);
});
