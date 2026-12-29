/**
 * The shell's boot: one process to a profile, what is said and left when a
 * start cannot go on, and the order the boot does its work in — the update
 * check and the profile check that begin with the window and are spent on one
 * workspace start, and the checks a stopped start ends. Driven through the
 * Electron stand-in; each case starts a whole shell world and reads what
 * reached the interface and the log.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ShellError } from '../src/errors.mjs';
import { locateEnterpriseAssetsAsync } from '../src/first-run.mjs';
import { guidanceFor } from '../src/shell.mjs';
import { ORIGIN, tick, temp, employeePackage, asInstallerModule, recordingLog, webProfile, world, told, toldOf, findTrayItem, until } from './helpers/fake-electron.mjs';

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

test('a second copy of the app leaves at once: one process owns the profile', async (t) => {
  const fx = world(t, { electron: { lock: false } });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'ANOTHER_INSTANCE' });
  assert.deepEqual(fx.log, ['quit']);
  assert.equal(fx.installs.length, 0);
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
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', 'split-cli-registration'],
      runInit: async () => assert.fail('a daily start must not run the installer'),
      cliRegistrationCurrent: async () => true,
      repairCli: async () => { await repairGate.promise; return cli; },
    }),
  });
  await settled(() => checks === 1);
  assert.equal(verifications, 1, 'the profile is checked while the update answer is pending');
  assert.equal(daily.processes.length, 0, 'no workspace before both answers are in');
  checkGate.resolve({ status: 'idle', available: null });
  await settled(() => daily.processes.length === 1);
  assert.equal(daily.processes.length, 1, 'the workspace starts while the launcher is still being reconciled');
  assert.equal(checks, 1, 'the answer that began at boot is the start\'s answer: no second request');
  assert.equal(toldOf(daily, 'update.check').length, 1);
  assert.equal(verifications, 1, 'one check serves the start');
  repairGate.resolve();
  assert.equal((await daily.shell.outcome).started, true);
  assert.ok(findTrayItem(daily, '检查更新'), 'update actions are offered once the start has consulted the updater');
  assert.equal(toldOf(daily, 'startup.timing').length, 1);
  const timing = JSON.parse(toldOf(daily, 'startup.timing')[0].slice('info startup.timing '.length));
  assert.equal(timing.outcome, 'loaded');
  assert.equal(Number.isInteger(timing.verifyMs), true, 'the profile check is timed');
  assert.equal(Number.isInteger(timing.updateCheckMs), true, 'the update check is timed');
  assert.equal(timing.firstRunMs, undefined, 'no first run ran');
});

 test('a daily launch logs the inactive optional extensions that a base mismatch left unmounted', async (t) => {
   const setup = await initializedDesktop(t);
   const diagnosticLog = join(setup.root, 'inactive-extension.log');
   const daily = world(t, {
     assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
     updater: idleUpdater(),
     diagnosticLog,
     verifyWorkspace: async () => ({ foundation: true, inactiveStandalone: ['@heluo/forge-plugin-doc'] }),
   });
   assert.equal((await daily.shell.outcome).started, true);
   assert.deepEqual(toldOf(daily, 'workspace.standalone-inactive'), [
     'warn workspace.standalone-inactive {"extensions":["@heluo/forge-plugin-doc"]}',
   ]);
  assert.match(readFileSync(diagnosticLog, 'utf8'), /本次未启用：@heluo\/forge-plugin-doc/u);
 });

test('a daily launch verifies the employee package once and says how long that took', async (t) => {
  const setup = await initializedDesktop(t);
  let verifications = 0;
  const daily = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    updater: idleUpdater(),
    locateEnterpriseAssetsAsync: async (request) => {
      verifications += 1;
      return locateEnterpriseAssetsAsync(request);
    },
  });
  assert.equal((await daily.shell.outcome).started, true);
  assert.equal(verifications, 1, 'the update settings and the workspace start share one verification');
  const timing = timingOf(daily);
  assert.equal(Number.isInteger(timing.assetsVerifyMs), true, 'the package verification is timed apart from the profile check');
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
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', 'defer-cli', 'split-cli-registration'],
      // An installer that publishes registration and leaves PATH for later says so; the shell finishes it.
      runInit: async () => {
        await installGate.promise;
        setup.pkg.consumeSecret();
        return { code: 0, result: { ok: true, status: 'installed', cli: { status: 'deferred' } } };
      },
      cliRegistrationCurrent: async () => true,
      exposeCli: async () => { repairs += 1; return cli; },
      repairCli: async () => assert.fail('a current split registration exposes PATH without full repair'),
    }),
  });
  await settled(() => checks === 1);
  assert.equal(checks, 1, 'the update check is under way while the installer runs');
  assert.equal(verifications.length, 0, 'nothing checks the profile before the installer is done');
  assert.equal(Boolean(findTrayItem(fx, '检查更新')), false, 'no update is offered while setup runs');
  assert.equal(repairs, 0, 'the launcher waits for the record of the first run');
  installGate.resolve();
  await settled(() => fx.processes.length === 1 && repairs === 1 && verifications.length === 1);
  assert.deepEqual(verifications, [false], 'one check, made before the first run is recorded');
  assert.equal(existsSync(setup.markerPath), true);
  assert.equal(repairs, 1, 'the launcher left for later is registered once the record is written');
  assert.equal(fx.processes.length, 1, 'the workspace does not wait for the launcher');
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(verifications.length, 1, 'the workspace start takes the same answer: the profile is not checked twice');
  assert.equal(checks, 1, 'the update check made during setup is the start\'s answer');
  assert.equal(toldOf(fx, 'update.check').length, 1);
});

test('daily startup publishes the CLI binding before spawn and exposes PATH only after the workspace loads', async (t) => {
  const setup = await initializedDesktop(t);
  const events = [];
  const page = Promise.withResolvers();
  const path = Promise.withResolvers();
  const fx = world(t, {
    ...setup, assets: setup.pkg.directory,
    electron: { platform: 'win32', workspaceLoad: page.promise },
    loadInstaller: async () => ({
      CAPABILITIES: ['iam-cli-registration', 'split-cli-registration', 'startup-cli'],
      prepareStartupCli: async () => {
        events.push('binding');
        return async () => {
          events.push('path');
          await path.promise;
          return { status: 'registered' };
        };
      },
      repairCli: async () => { events.push('blocking repair'); },
    }),
    verifyWorkspace: async () => ({ foundation: true }),
    orphanReclaim: { reclaimFromLease: async () => ({ status: 'absent' }) },
    spawnProfile: (_foundation, onHostLoaded) => {
      events.push('host');
      onHostLoaded?.({ hostModuleLoadMs: 37, compileCacheEnabled: false, path: 'not-for-logs' });
      return { ...webProfile().handle, workspaceLoaded: () => events.push('flush') };
    },
  });
  await settled(() => fx.windows[0]?.page.webContents.loads.length > 0);
  assert.deepEqual(events, ['binding', 'host']);
  const wc = fx.windows[0].page.webContents;
  wc.currentUrl = wc.loads[0];
  wc.emit('did-navigate', {}, wc.currentUrl, 200);
  wc.emit('did-finish-load');
  page.resolve();
  await settled(() => events.includes('path'));
  assert.equal((await fx.shell.outcome).started, true);
  const timing = timingOf(fx);
  for (const field of ['cliPrepareMs', 'verifyWaitMs', 'hostSpawnMs', 'hostReadyMs', 'handoffMs', 'orphanReclaimMs']) {
    assert.ok(Number.isInteger(timing[field]) && timing[field] >= 0, field);
  }
  assert.equal(timing.hostModuleLoadMs, 37);
  assert.equal(timing.compileCacheEnabled, false);
  assert.equal(timing.path, undefined);
  assert.equal(toldOf(fx, 'cli.path').length, 0);
  path.resolve();
  await settled(() => toldOf(fx, 'cli.path').length === 1);
  assert.deepEqual(events, ['binding', 'host', 'flush', 'path']);
});

test('Windows update waits for pending PATH before handing off and quits once', async (t) => {
  const setup = await initializedDesktop(t);
  const path = Promise.withResolvers();
  const events = [];
  const available = { version: '0.3.0', force: false };
  const fx = world(t, {
    ...setup, assets: setup.pkg.directory, electron: { platform: 'win32' },
    loadInstaller: async () => ({
      CAPABILITIES: ['iam-cli-registration', 'startup-cli'],
      prepareStartupCli: async () => async () => {
        events.push('path');
        await path.promise;
        events.push('released');
        return { status: 'registered' };
      },
    }),
    verifyWorkspace: async () => ({ foundation: true }),
    updater: {
      getAction: () => 'install-nsis', getScopeKey: () => 'example-feed-stable',
      getState: () => ({ currentVersion: '0.2.0' }),
      checkForUpdates: async () => ({ status: 'available', available }),
      downloadUpdate: async () => ({ status: 'ready', available }),
      applyUpdate: async ({ stopRuntime, spawnInstaller }) => {
        await stopRuntime();
        await spawnInstaller('setup.exe', ['--updated']);
        return { action: 'nsis-install' };
      },
    },
    prepareDesktopRollback: async () => events.push('rollback'),
    spawnInstaller: () => events.push('installer'),
  });
  // The fake app normally records quit without dispatching Electron's vetoable event.
  fx.electron.app.quit = () => {
    let prevented = false;
    fx.handlers['before-quit'][0]({ preventDefault() { prevented = true; } });
    events.push(prevented ? 'blocked' : 'quit');
  };
  assert.equal((await fx.shell.outcome).started, true);
  const install = () => fx.trays[0].menu.find(item => item.label?.includes('安装更新 0.3.0'));
  await until(() => events.includes('path') && install(), 'PATH and staged installer');
  fx.answerNext(0);
  install().click();
  await until(() => fx.processes[0].kills.length, 'stop requested');
  fx.processes[0].exit();
  await tick();
  assert.deepEqual(events, ['path']);
  path.resolve();
  await until(() => events.includes('quit'), 'handoff and quit');
  assert.deepEqual(events, ['path', 'released', 'rollback', 'installer', 'quit']);
});

test('daily startup does not publish PATH when the profile is refused', async (t) => {
  const setup = await initializedDesktop(t);
  const events = [];
  const fx = world(t, {
    ...setup, assets: setup.pkg.directory, electron: { platform: 'win32' },
    loadInstaller: async () => ({
      CAPABILITIES: ['iam-cli-registration', 'split-cli-registration', 'startup-cli'],
      prepareStartupCli: async () => { events.push('binding'); return () => events.push('path'); },
      repairCli: async () => { events.push('blocking repair'); },
    }),
    verifyWorkspace: async () => { throw new Error('refuse'); },
  });
  assert.equal((await fx.shell.outcome).started, false);
  assert.deepEqual(events, ['binding']);
  assert.equal(fx.processes.length, 0);
});

test('the Windows status page can paint before automatic login item registration', async (t) => {
  const status = Promise.withResolvers();
  const env = Promise.withResolvers();
  const fx = world(t, {
    electron: { platform: 'win32', isPackaged: true, statusLoad: status.promise },
    resolveEnv: () => env.promise,
  });
  await settled(() => fx.windows[0]?.page.webContents.fileLoads?.length);
  assert.equal(fx.loginItems.length, 0);
  status.resolve();
  await settled(() => fx.loginItems.length === 1);
  assert.equal(fx.windows[0].visible, true);
  env.resolve({ PATH: '' });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(fx.loginItems.length, 1);
});

test('a daily launch publishes a missing CLI registration before the workspace starts', async (t) => {
  const setup = await initializedDesktop(t);
  const repairGate = Promise.withResolvers();
  let repairs = 0;
  const cli = { status: 'registered', session: 'desktop', commandPath: join(setup.root, 'bin', 'heluo-forge') };
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', 'split-cli-registration'],
      runInit: async () => assert.fail('a daily start must not run the installer'),
      cliRegistrationCurrent: async () => false,
      repairCli: async () => { repairs += 1; await repairGate.promise; return cli; },
    }),
  });
  await settled(() => repairs === 1);
  await tick();
  await tick();
  assert.equal(fx.processes.length, 0, 'the workspace waits until the registration is published');
  repairGate.resolve();
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(fx.processes.length, 1);
});

test('retryFirstRun publishes a deferred CLI registration before the workspace starts', async (t) => {
  const setup = freshDesktop(t);
  const repairGate = Promise.withResolvers();
  let attempts = 0;
  let repairs = 0;
  const cli = { status: 'registered', session: 'desktop', commandPath: join(setup.root, 'bin', 'heluo-forge') };
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', 'defer-cli', 'split-cli-registration'],
      runInit: async () => {
        attempts += 1;
        if (attempts === 1) return { code: 1, result: { ok: false, error: { code: 'IAM_DISCOVERY_FAILED', message: 'offline' } } };
        setup.pkg.consumeSecret();
        return { code: 0, result: { ok: true, status: 'installed', cli: { status: 'deferred' } } };
      },
      cliRegistrationCurrent: async () => false,
      repairCli: async () => { repairs += 1; await repairGate.promise; return cli; },
    }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  fx.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  await settled(() => repairs === 1);
  await tick();
  await tick();
  assert.equal(attempts, 2);
  assert.equal(fx.processes.length, 0, 'the retry waits until the deferred registration is published');
  repairGate.resolve();
  await settled(() => fx.processes.length === 1);
  assert.equal(fx.processes.length, 1);
});

test('a first launch with a legacy defer-cli installer without split-cli-registration waits for repair before starting the workspace', async (t) => {
  const setup = freshDesktop(t);
  const repairGate = Promise.withResolvers();
  let repairs = 0;
  const cli = { status: 'registered', session: 'desktop', commandPath: join(setup.root, 'bin', 'heluo-forge') };
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', 'defer-cli'],
      runInit: async () => {
        setup.pkg.consumeSecret();
        return { code: 0, result: { ok: true, status: 'installed', cli: { status: 'deferred' } } };
      },
      repairCli: async () => { repairs += 1; await repairGate.promise; return cli; },
    }),
  });
  await settled(() => repairs === 1);
  await tick();
  await tick();
  assert.equal(fx.processes.length, 0, 'the workspace waits for a legacy installer that has not published registration');
  repairGate.resolve();
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(fx.processes.length, 1);
});

test('retryWorkspaceStart waits for an in-flight manual repairCli before starting the workspace', async (t) => {
  const setup = await initializedDesktop(t);
  const repairGate = Promise.withResolvers();
  let repairs = 0;
  let spawnAttempts = 0;
  const cli = { status: 'registered', session: 'desktop', commandPath: join(setup.root, 'bin', 'heluo-forge') };
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    makeRuntime: ({ beforeStart, spawn, onEvent }) => ({
      start: async () => {
        await beforeStart(new AbortController().signal);
        spawnAttempts += 1;
        if (spawnAttempts === 1) throw Object.assign(new Error('port busy'), { code: 'PORT_CONFLICT' });
        const handle = spawn({ foundation: true });
        return { origin: ORIGIN, href: `${ORIGIN}/`, pid: handle.pid };
      },
      stop: async () => { onEvent?.({ type: 'exit' }); },
      snapshot: () => ({ phase: 'ready', origin: ORIGIN }),
    }),
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'iam-cli-registration', 'split-cli-registration'],
      runInit: async () => assert.fail('a daily start must not run the installer'),
      cliRegistrationCurrent: async () => true,
      exposeCli: async () => cli,
      repairCli: async () => {
        repairs += 1;
        await repairGate.promise;
        return cli;
      },
    }),
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'PORT_CONFLICT', retryable: true });
  assert.equal(spawnAttempts, 1);

  findTrayItem(fx, '修复命令行工具').click();
  await settled(() => repairs === 1);
  fx.trays[0].menu.find((item) => item.label === '重新启动工作台').click();
  await tick();
  await tick();
  assert.equal(spawnAttempts, 1, 'the workspace retry waits for the in-flight manual CLI repair');

  repairGate.resolve();
  await settled(() => spawnAttempts === 2);
  assert.equal(fx.processes.length, 1);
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
  await settled(() => checks === 1);
  assert.equal(checks, 1, 'the boot asked once, with the window');
  // Longer than an answer stays good for: a long pause before a start.
  clock += 121_000;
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
  await settled(() => signal !== null);
  assert.ok(signal instanceof AbortSignal, 'the check is under way, and the service waits for it');
  assert.equal(signal.aborted, false);
  assert.equal(fx.processes.length, 0);
  // The system's own quit command: the stop must reach the check the service is waiting for.
  const asked = { prevented: false, preventDefault() { asked.prevented = true; } };
  fx.handlers['before-quit'][0](asked);
  await settled(() => fx.log.includes('quit'));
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
  await settled(() => signal !== null);
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, false);
  fx.handlers['before-quit'][0]({ preventDefault() {} });
  await settled(() => signal.aborted);
  assert.equal(signal.aborted, true, 'the stop reached the profile check');
  assert.equal(fx.log.includes('quit'), false, 'quit waits for the aborted profile check to close');
  verifyGate.resolve({ foundation: true });
  await settled(() => fx.log.includes('quit'));
  assert.equal(fx.log.includes('quit'), true, 'quit proceeds once the profile check closes');
  updateGate.resolve({ status: 'idle', available: null });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'STOPPED' });

  // A hung verifier does not block quit indefinitely.
  const hungUpdate = Promise.withResolvers();
  let hungSignal = null;
  const hung = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath,
    failureStopWaitMs: 30,
    updater: idleUpdater(() => hungUpdate.promise),
    verifyWorkspace: (given) => {
      hungSignal = given;
      return new Promise(() => {});
    },
  });
  // The check is under way before the app is asked to leave, so it is the bound that lets quit go on.
  await settled(() => hungSignal !== null);
  assert.equal(hungSignal.aborted, false);
  hung.handlers['before-quit'][0]({ preventDefault() {} });
  await settled(() => hungSignal.aborted);
  assert.equal(hungSignal.aborted, true, 'the stop reached the hung profile check');
  // Quit is waited for like every other outcome, never timed against the bound with a fixed sleep:
  // a loaded machine can start that bound later than the sleep ends.
  await settled(() => hung.log.includes('quit'));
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
  let probeAliveFn = () => true;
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
    probeLocalService: async () => probeAliveFn(),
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
  // The exit is seen before the sleep ends, so the exit path recovers first;
  // the probe then judges the recovered host, which a real probe finds alive.
  fx.windows[0].hide();
  const showsBefore = fx.windows[0].shows ?? 0;
  probeAliveFn = () => processes.length > 1;
  processes[0].exit({ code: 1, signal: null });
  fx.electron.powerMonitor.emit('suspend');
  clockMs += 5_000;
  fx.electron.powerMonitor.emit('resume');

  // Wait for 15ms probe + recovery.
  await new Promise((resolveWait) => setTimeout(resolveWait, 80));

  assert.equal(processes.length, 2, 'dead service triggers retryWorkspaceStart');
  // Either the exit path (seen before the probe) or the resume probe recovers;
  // the probe-only route is covered by its own case below.
  assert.ok(
    toldOf(fx, 'runtime.exit-hidden-recovering').length + toldOf(fx, 'power.workspace-recovering').length >= 1,
    'a recovery path ran',
  );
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

test('a host that dies while the resume probe is judging it is recovered by the probe, not twice', async (t) => {
  const setup = await initializedDesktop(t);
  const gate = Promise.withResolvers();
  let probes = 0;

  const processes = [];
  const fx = world(t, {
    assets: setup.pkg.directory,
    profile: setup.profile,
    profileDir: setup.profileDir,
    markerPath: setup.markerPath,
    powerProbeDelayMs: 0,
    probeLocalService: async () => {
      probes += 1;
      await gate.promise;
      return false;
    },
    spawnProfile: () => {
      const proc = webProfile();
      processes.push(proc);
      return proc.handle;
    },
    updater: idleUpdater(),
  });

  assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
  assert.equal(processes.length, 1);

  // Resume: the probe starts judging the live host and waits on the gate.
  fx.electron.powerMonitor.emit('resume');
  await new Promise((resolveWait, reject) => {
    const deadline = setTimeout(() => reject(new Error('the probe never started')), 5_000);
    const timer = setInterval(() => {
      if (probes !== 1) return;
      clearInterval(timer);
      clearTimeout(deadline);
      resolveWait();
    }, 1);
  });

  // The host dies mid-probe: the exit path stands down, the probe recovers.
  processes[0].exit({ code: 1, signal: null });
  gate.resolve();
  await new Promise((resolveWait) => setTimeout(resolveWait, 80));

  assert.equal(processes.length, 2, 'exactly one recovery');
  assert.ok(toldOf(fx, 'power.workspace-recovering').length >= 1, 'the probe owned the recovery');
  assert.equal(toldOf(fx, 'runtime.exit-hidden-recovering').length, 0, 'the exit path did not also recover');
});

/** The startup timing line of `fx`, read as its fields. */
const timingOf = (fx) => JSON.parse(toldOf(fx, 'startup.timing')[0].slice('info startup.timing '.length));

/** Up to a second of short waits for `ready`; what is true then is for the caller to assert. */
async function settled(ready) {
  for (let waits = 0; !ready() && waits < 200; waits += 1) await new Promise((resolveWait) => setTimeout(resolveWait, 5));
}

/** A desktop after its first run whose start used the kept answer of the login shell, and that can be asked again. */
async function keptAnswerDesktop(t, { refreshEnv, envSource = () => 'cache', envRefreshDelayMs, resolveEnv, loginPath, disableWaitGame } = {}) {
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
    loginPathVerified: () => true, loginPath, disableWaitGame,
    loadInstaller: async () => installer,
  });
  return { ...setup, fx, installer, repairs };
}

const repairAction = (fx) => findTrayItem(fx, ({ label }) => label?.startsWith('修复命令行'));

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
    envRefreshDelayMs: 50,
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
  await settled(() => repairs.length === 1);
  assert.equal(asked, 1, 'the repair does not ask a second time');
  assert.equal(repairs.length, 1, 'and it waits for the asking under way');
  answer.resolve(fresh);
  await settled(() => repairs.length === 2);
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
  await settled(() => repairs.length === 2);
  assert.equal(asked, 1);
  assert.equal(repairs.length, 2);
  assert.equal(repairs[1].env, fresh, 'the repair is made for the terminal as it is now');
  assert.equal(repairs[1].loginPath, '/opt/tools/bin:/usr/bin');
});

test('a continuous boot taking 45s reuses a successful idle update prefetch without re-checking', async (t) => {
  const setup = await initializedDesktop(t);
  let clock = 1_000;
  t.mock.method(performance, 'now', () => clock);
  const envGate = Promise.withResolvers();
  let checks = 0;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath,
    resolveEnv: () => envGate.promise,
    updater: idleUpdater(async () => { checks += 1; return { status: 'idle', available: null }; }),
  });
  await settled(() => checks === 1);
  clock += 45_000;
  envGate.resolve({ PATH: '/usr/bin' });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(checks, 1, 'successful continuous boot within 120s reuses boot prefetch');
});

test('a settled error update prefetch is never reused across a boot pause, while an in-flight failure avoids double wait', async (t) => {
  // Case 1: settled error before checkBeforeWorkspace -> must re-check so newly reachable force update still blocks.
  const settledSetup = await initializedDesktop(t);
  let settledChecks = 0;
  const settledEnv = Promise.withResolvers();
  const answers = [
    { status: 'error', error: { code: 'ERR_OFFLINE' } },
    { status: 'available', available: { version: '2.0.0', force: true } },
  ];
  const fxSettled = world(t, {
    assets: settledSetup.pkg.directory, profile: settledSetup.profile, profileDir: settledSetup.profileDir, markerPath: settledSetup.markerPath,
    resolveEnv: () => settledEnv.promise,
    updater: idleUpdater(async () => answers[Math.min(settledChecks++, answers.length - 1)]),
  });
  await settled(() => settledChecks === 1);
  settledEnv.resolve({ PATH: '/usr/bin' });
  assert.deepEqual(await fxSettled.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  assert.equal(settledChecks, 2, 'already-settled error prefetch is discarded before workspace launch');

  // Case 2: still in flight when checkBeforeWorkspace arrives -> awaits once without issuing a duplicate timed-out check.
  const inFlightSetup = await initializedDesktop(t);
  let inFlightChecks = 0;
  const checkGate = Promise.withResolvers();
  const fxInFlight = world(t, {
    assets: inFlightSetup.pkg.directory, profile: inFlightSetup.profile, profileDir: inFlightSetup.profileDir, markerPath: inFlightSetup.markerPath,
    updater: idleUpdater(async () => { inFlightChecks += 1; return checkGate.promise; }),
  });
  await settled(() => inFlightChecks === 1);
  checkGate.resolve({ status: 'error', error: { code: 'ERR_TIMEOUT' } });
  assert.equal((await fxInFlight.shell.outcome).started, true);
  assert.equal(inFlightChecks, 1, 'in-flight check settles once and is not retried back-to-back');
});

test('interactive pause (waiting-iam / retry) clears updatePrefetch so retry checks again', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'));
  const markerPath = join(root, 'first-run.json');
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  let checks = 0;
  let discoverable = false;
  const fx = world(t, {
    assets: pkg.directory, profile: 'heluo-desktop', profileDir, markerPath,
    updater: idleUpdater(async () => {
      checks += 1;
      if (checks === 1) return { status: 'idle', available: null };
      return { status: 'available', available: { version: '2.0.0', force: true } };
    }),
    loadInstaller: async () => ({
      CAPABILITIES: ['pnpm-from-host', 'defer-iam-discovery'],
      FOUNDATION_CONTRACT_VERSION: 1,
      DEFAULT_HOST_VERSION: '0.2.2-rc.5',
      runInit: async () => {
        const baseResult = {
          ok: true, profile: 'heluo-desktop', status: 'installed',
          artifact: { identity: 'confirmed' }, verified: { foundation: true, dumpConfig: true, profileAligned: true },
          forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' },
        };
        if (!discoverable) {
          return {
            code: 0, lines: [], warnings: [],
            result: { ...baseResult, clientSecret: 'pending-discovery', iamDiscovery: { code: 'IAM_DISCOVERY_FAILED', message: 'offline' } },
          };
        }
        pkg.consumeSecret();
        return { code: 0, lines: [], warnings: [], result: { ...baseResult, clientSecret: 'provisioned' } };
      },
    }),
  });
  await settled(() => checks === 1);
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'IAM_DISCOVERY_PENDING', retryable: true });
  assert.equal(checks, 1);

  discoverable = true;
  fx.trays[0].menu.find(({ label }) => label === '重试企业配置').click();
  await settled(() => fx.messages.length === 0 && checks === 2);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(checks, 2, 'retry after waiting-iam clears stale prefetch and performs a fresh update check');
  assert.equal(fx.processes.length, 0, 'forced update still blocks after retry');
});

test('first launch with active wait game defers workspace entry until #heluo-enter-workspace', async (t) => {
  const setup = freshDesktop(t);
  const installGate = Promise.withResolvers();
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    loadInstaller: async () => asInstallerModule(async () => {
      await installGate.promise;
      setup.pkg.consumeSecret();
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }),
  });
  await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'initializing'));
  // User opens the optional wait mini-game during first-run setup.
  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-active`, true);
  installGate.resolve();

  await settled(() => toldOf(fx, 'window.workspace-handoff-deferred').length === 1);
  assert.equal(fx.processes.length, 1, 'workspace process is already running in the background');
  assert.equal(fx.windows[0].page.webContents.loads.length, 0, 'workspace URL is deferred while game is active');
  assert.equal(
    fx.windows[0].page.webContents.probes.some((s) => s.includes('__heluoSetWorkspaceReady')),
    true,
    'status page is notified that workspace is ready',
  );

  // User clicks "立即进入工作台" (or auto-handoff fires) -> #heluo-enter-workspace completes entry.
  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-enter-workspace`, true);
  await settled(() => fx.windows[0].page.webContents.loads.length === 1);
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(new URL(fx.windows[0].page.webContents.loads[0]).origin, ORIGIN);
});

test('closing wait game (#heluo-game-idle), hiding, or minimizing window completes deferred workspace handoff immediately', async (t) => {
  for (const trigger of ['idle', 'hide', 'minimize']) {
    const setup = freshDesktop(t);
    const installGate = Promise.withResolvers();
    const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
    const fx = world(t, {
      assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
      loadInstaller: async () => asInstallerModule(async () => {
        await installGate.promise;
        setup.pkg.consumeSecret();
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      }),
    });
    await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'initializing'));
    fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-active`, true);
    installGate.resolve();
    await settled(() => toldOf(fx, 'window.workspace-handoff-deferred').length === 1);
    assert.equal(fx.windows[0].page.webContents.loads.length, 0);

    if (trigger === 'idle') {
      fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-idle`, true);
    } else if (trigger === 'hide') {
      fx.windows[0].hide();
    } else {
      fx.windows[0].minimize();
    }
    await settled(() => fx.windows[0].page.webContents.loads.length === 1);
    assert.equal((await fx.shell.outcome).started, true);
  }
});

test('disableWaitGame passes game=0 and ignores #heluo-game-active in main process', async (t) => {
  const setup = freshDesktop(t);
  const installGate = Promise.withResolvers();
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    disableWaitGame: true,
    loadInstaller: async () => asInstallerModule(async () => {
      await installGate.promise;
      setup.pkg.consumeSecret();
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }),
  });
  await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'initializing'));
  const initLoad = fx.windows[0].page.webContents.fileLoads.find(({ query }) => query.state === 'initializing');
  assert.equal(initLoad.query.game, '0', 'disableWaitGame forwards game=0 to status page');

  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-active`, true);
  installGate.resolve();
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(toldOf(fx, 'window.workspace-handoff-deferred').length, 0, 'disableWaitGame prevents deferring workspace handoff');
  assert.equal(fx.windows[0].page.webContents.loads.length, 1, 'workspace loads immediately when wait game is disabled');
});

test('setup failure aborts an active wait game on the previous status page', async (t) => {
  const setup = freshDesktop(t);
  const installGate = Promise.withResolvers();
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    loadInstaller: async () => asInstallerModule(async () => {
      await installGate.promise;
      return { code: 1, lines: [], warnings: [], result: { ok: false, error: { code: 'IAM_DISCOVERY_FAILED', message: 'offline' } } };
    }),
  });
  await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'initializing'));
  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-active`, true);
  installGate.resolve();
  assert.equal((await fx.shell.outcome).started, false);
  assert.equal(
    fx.windows[0].page.webContents.probes.some((s) => s.includes('__heluoAbortGame')),
    true,
    'transitioning to failure status aborts any active game on the previous status page',
  );
});

test('wait game also activates and defers workspace handoff during starting state (reinstall over existing profile)', async (t) => {
  const envGate = Promise.withResolvers();
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const { fx, root } = await keptAnswerDesktop(t, {
    resolveEnv: () => envGate.promise,
  });
  await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'starting'));
  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-active`, true);
  envGate.resolve({ PATH: '/usr/bin', DSH_HOME: root });
  await settled(() => toldOf(fx, 'window.workspace-handoff-deferred').length === 1);
  assert.equal(fx.windows[0].page.webContents.loads.length, 0, 'workspace waits while user is playing during starting state');

  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-enter-workspace`, true);
  await settled(() => fx.windows[0].page.webContents.loads.length === 1);
  assert.equal((await fx.shell.outcome).started, true);
});

test('deferred wait-game handoff recovers via main-process ceiling timer if status page never responds', async (t) => {
  const setup = freshDesktop(t);
  const installGate = Promise.withResolvers();
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const scheduled = [];
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    waitGameHandoffCeilingMs: 35_000,
    setTimer: (fn, ms) => {
      const entry = { fn, ms, cleared: false };
      scheduled.push(entry);
      return { entry, unref() {} };
    },
    clearTimer: (handle) => {
      if (handle?.entry) handle.entry.cleared = true;
    },
    loadInstaller: async () => asInstallerModule(async () => {
      await installGate.promise;
      setup.pkg.consumeSecret();
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }),
  });
  await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'initializing'));
  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-active`, true);
  installGate.resolve();
  await settled(() => toldOf(fx, 'window.workspace-handoff-deferred').length === 1);
  assert.equal(fx.windows[0].page.webContents.loads.length, 0, 'workspace stays deferred before ceiling timer fires');
  const ceiling = scheduled.find((e) => !e.cleared && e.ms === 35_000);
  assert.ok(ceiling, 'schedules main-process 35s ceiling timer');
  ceiling.fn();
  await settled(() => fx.windows[0].page.webContents.loads.length === 1);
  assert.equal((await fx.shell.outcome).started, true, 'main-process ceiling completes workspace entry without renderer signal');
});

test('status renderer crash while workspace handoff is deferred enters the ready workspace immediately', async (t) => {
  const setup = freshDesktop(t);
  const installGate = Promise.withResolvers();
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    loadInstaller: async () => asInstallerModule(async () => {
      await installGate.promise;
      setup.pkg.consumeSecret();
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }),
  });
  await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'initializing'));
  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-active`, true);
  installGate.resolve();
  await settled(() => toldOf(fx, 'window.workspace-handoff-deferred').length === 1);
  assert.equal(fx.windows[0].page.webContents.loads.length, 0);

  // Status page renderer crashes while workspace is already serving in the background.
  fx.windows[0].page.webContents.own['render-process-gone']({}, { reason: 'crashed', exitCode: 1 });
  await settled(() => fx.windows[0].page.webContents.loads.length === 1);
  assert.equal((await fx.shell.outcome).started, true, 'status crash completes pending handoff instead of reloading stale status page');
});

test('status crash before workspace ready clears statusGameActive so reload timer cannot drop handoff', async (t) => {
  const setup = freshDesktop(t);
  const installGate = Promise.withResolvers();
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const scheduled = [];
  const fx = world(t, {
    assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
    rendererStatusReloadDelayMs: 500,
    setTimer: (fn, ms) => {
      const entry = { fn, ms, cleared: false };
      scheduled.push(entry);
      return { entry, unref() {} };
    },
    clearTimer: (handle) => {
      if (handle?.entry) handle.entry.cleared = true;
    },
    loadInstaller: async () => asInstallerModule(async () => {
      await installGate.promise;
      setup.pkg.consumeSecret();
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }),
  });
  await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'initializing'));
  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-active`, true);

  // Crash happens BEFORE workspace is ready, scheduling the 500ms status reload timer.
  fx.windows[0].page.webContents.own['render-process-gone']({}, { reason: 'crashed', exitCode: 1 });
  const reloadEntry = scheduled.find((e) => !e.cleared && e.ms === 500);
  assert.ok(reloadEntry, 'schedules status reload timer');

  // Workspace becomes ready inside the 500ms window: must enter workspace directly and cancel the stale reload timer.
  installGate.resolve();
  await settled(() => fx.windows[0].page.webContents.loads.length === 1);
  assert.equal(toldOf(fx, 'window.workspace-handoff-deferred').length, 0, 'does not defer handoff onto a crashed status page');
  assert.equal(reloadEntry.cleared, true, 'entering workspace cancels pending status reload timer');
  assert.equal((await fx.shell.outcome).started, true);
});

test('deferWorkspaceHandoff falls back immediately when executeJavaScript rejects or returns false', async (t) => {
  for (const mode of ['reject', 'false']) {
    const setup = freshDesktop(t);
    const installGate = Promise.withResolvers();
    const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
    const fx = world(t, {
      assets: setup.pkg.directory, profile: setup.profile, profileDir: setup.profileDir, markerPath: setup.markerPath, cliNode: setup.cliNode,
      waitGameHandoffCeilingMs: 60_000,
      loadInstaller: async () => asInstallerModule(async () => {
        await installGate.promise;
        setup.pkg.consumeSecret();
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      }),
    });
    await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'initializing'));
    fx.windows[0].page.webContents.onExecuteJavaScript = (expr) => {
      if (expr.includes('__heluoSetWorkspaceReady')) {
        return mode === 'reject' ? Promise.reject(new Error('renderer gone')) : Promise.resolve(false);
      }
      return Promise.resolve(undefined);
    };
    fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-active`, true);
    installGate.resolve();
    await settled(() => fx.windows[0].page.webContents.loads.length === 1);
    assert.equal((await fx.shell.outcome).started, true, `immediate fallback works when executeJavaScript returns ${mode}`);
  }
});

test('stale statusSeq #heluo-game-active signal and starting disableWaitGame do not defer workspace handoff', async (t) => {
  const envGate = Promise.withResolvers();
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const { fx } = await keptAnswerDesktop(t, {
    resolveEnv: () => envGate.promise,
  });
  await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'starting'));
  // Emit a stale seq (0) that does not match the current status load seq (1).
  fx.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}?seq=0#heluo-game-active`, true);
  envGate.resolve();
  await settled(() => fx.windows[0].page.webContents.loads.length === 1);
  assert.equal(toldOf(fx, 'window.workspace-handoff-deferred').length, 0, 'stale seq signal is ignored');
  assert.equal((await fx.shell.outcome).started, true);

  const envGate2 = Promise.withResolvers();
  const { fx: fxDisabled } = await keptAnswerDesktop(t, {
    disableWaitGame: true,
    resolveEnv: () => envGate2.promise,
  });
  await settled(() => fxDisabled.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'starting' && query.game === '0'));
  fxDisabled.windows[0].page.webContents.own['did-navigate-in-page']({}, `${statusUrl}#heluo-game-active`, true);
  envGate2.resolve();
  await settled(() => fxDisabled.windows[0].page.webContents.loads.length === 1);
  assert.equal(toldOf(fxDisabled, 'window.workspace-handoff-deferred').length, 0, 'starting disableWaitGame ignores game activation');
  assert.equal((await fxDisabled.shell.outcome).started, true);
});

test('showStatus scopes __heluoAbortGame to previous seq and skips it when leaving a non-game status page', async (t) => {
  // Case 1: boot starts in starting (seq=1) then flips to initializing (seq=2) after env resolves a missing profile dir.
  const setup = await initializedDesktop(t);
  const missingProfileDir = join(setup.root, 'profiles', 'missing-profile');
  const installGate = Promise.withResolvers();
  const fx = world(t, {
    assets: setup.pkg.directory,
    profile: setup.profile,
    profileDir: undefined,
    resolveEnv: async () => ({ PATH: '/usr/bin' }),
    resolveProfileDir: () => missingProfileDir,
    markerPath: setup.markerPath,
    cliNode: setup.cliNode,
    loadInstaller: async () => asInstallerModule(async () => {
      await installGate.promise;
      setup.pkg.consumeSecret();
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }),
  });
  await settled(() => fx.windows[0]?.page.webContents.fileLoads.some(({ query }) => query.state === 'initializing'));
  const loads = fx.windows[0].page.webContents.fileLoads;
  assert.equal(loads[0].query.state, 'starting');
  assert.equal(loads[0].query.seq, '1');
  assert.equal(loads[1].query.state, 'initializing');
  assert.equal(loads[1].query.seq, '2');
  const abortProbes = fx.windows[0].page.webContents.probes.filter((s) => s.includes('__heluoAbortGame'));
  assert.deepEqual(abortProbes, ['window.__heluoAbortGame?.(1)'], 'abort targets only seq=1, never seq=2');
  installGate.resolve();
  assert.equal((await fx.shell.outcome).started, true);

  // Case 2: retrying from a failed status page does not emit __heluoAbortGame onto the new initializing page.
  const retrySetup = freshDesktop(t);
  let attempts = 0;
  const retryGate = Promise.withResolvers();
  const fxRetry = world(t, {
    assets: retrySetup.pkg.directory,
    profile: retrySetup.profile,
    profileDir: retrySetup.profileDir,
    markerPath: retrySetup.markerPath,
    cliNode: retrySetup.cliNode,
    loadInstaller: async () => asInstallerModule(async () => {
      attempts += 1;
      if (attempts === 1) {
        return { code: 1, lines: [], warnings: [], result: { ok: false, error: { code: 'IAM_DISCOVERY_FAILED', message: 'offline' } } };
      }
      await retryGate.promise;
      retrySetup.pkg.consumeSecret();
      return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
    }),
  });
  assert.deepEqual(await fxRetry.shell.outcome, { started: false, code: 'FIRST_RUN_FAILED', retryable: true });
  const probesBeforeRetry = fxRetry.windows[0].page.webContents.probes.length;
  fxRetry.trays[0].menu.find((item) => item.label === '重试企业配置').click();
  await settled(() => fxRetry.windows[0].page.webContents.fileLoads.filter(({ query }) => query.state === 'initializing').length === 2);
  const retryAbortProbes = fxRetry.windows[0].page.webContents.probes.slice(probesBeforeRetry).filter((s) => s.includes('__heluoAbortGame'));
  assert.deepEqual(retryAbortProbes, [], 'leaving a failed status page does not schedule __heluoAbortGame');
  retryGate.resolve();
  await settled(() => fxRetry.processes.length === 1);
});

