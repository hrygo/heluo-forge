/**
 * Coremail's own path through the desktop shell: the optional component checked
 * after the workspace page loads, what it records, and how a quit or an update
 * hand-over waits for it. Each case starts a whole shell on the shared stand-in
 * and looks at what reached the interface, the records and the log.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { inspectEmployeePackage } from '../src/first-run.mjs';
import { ENTERPRISE_CONFIG_FILE, ENTERPRISE_CONFIG_SCHEMA } from '../src/enterprise-config-file.mjs';
import { readUpdateConfig, UPDATE_CONFIG_SCHEMA } from '../src/updater.mjs';
import { LAUNCH, ORIGIN, employeePackage, sha256Of, temp, tick, until, world } from './helpers/fake-electron.mjs';

const UPDATE_SECTION = { feedUrl: 'https://updates.corp.example', channel: 'stable' };
const UPDATE_CONFIG = { schema: UPDATE_CONFIG_SCHEMA, ...UPDATE_SECTION };
/** The packaged enterprise configuration file with the update section the build writes. */
const enterpriseConfigFile = (update = UPDATE_SECTION) =>
  JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop: { update } } });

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

const coremailDiagnosticLines = (path) => readFileSync(path, 'utf8').split('\n')
  .filter((line) => line.startsWith('Coremail 运行时预检 '));
const coremailIntegrityLines = (path) => readFileSync(path, 'utf8').split('\n')
  .filter((line) => line.startsWith('Coremail 制品完整性 '));
const coremailPreparationLines = (path) => readFileSync(path, 'utf8').split('\n')
  .filter((line) => line.startsWith('Coremail 离线准备 '));

async function waitForObservation(observe, timeout = 2_000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (observe()) return;
    await delay(5);
  }
}

test('unusable Coremail files do not stop the desktop workspace, update discovery, or core setup reuse', async (t) => {
  const profile = 'heluo-desktop';
  const payload = 'components/coremail/runtime/browser.bin';
  const original = 'original synthetic bytes';
  for (const damage of ['altered', 'missing', 'symbolic link']) {
    await t.test(damage, async (t) => {
      const root = temp(t);
      const markerPath = join(root, '用户 配置', 'first-run.json');
      const pkg = employeePackage(join(root, '员工 制品'), {
        extraFiles: {
          [ENTERPRISE_CONFIG_FILE]: enterpriseConfigFile(),
          'components/coremail/manifest.json': '{"schema":"heluo-coremail-component/1"}\n',
          [payload]: original,
        },
      });
      if (damage === 'altered') writeFileSync(join(pkg.directory, payload), 'changed synthetic bytes!');
      else rmSync(join(pkg.directory, payload));
      if (damage === 'symbolic link') {
        const outside = join(root, 'outside.bin');
        writeFileSync(outside, original);
        try {
          symlinkSync(outside, join(pkg.directory, payload), 'file');
        } catch (error) {
          if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
          t.skip('Windows disallows creating file symbolic links');
          return;
        }
      }
      const inspected = inspectEmployeePackage(pkg.directory);
      assert.equal(inspected.ok, false, 'the complete employee package must be rejected');
      assert.match(inspected.problems.join('\n'), /components\/coremail\/runtime\/browser\.bin/u);
      if (damage === 'symbolic link') assert.match(inspected.problems.join('\n'), /symbolic link/u);

      const updates = [];
      const resolveUpdater = async (directory) => {
        updates.push({ directory, config: await readUpdateConfig(directory) });
        return null;
      };
      const diagnosticLog = join(root, 'first-run.log');
      let runtimeProbes = 0;
      const options = {
        assets: pkg.directory, markerPath, profile, resolveUpdater, diagnosticLog,
        preflightCoremail: async () => {
          runtimeProbes += 1;
          return { status: 'passed', node: '24.21.0', sqlite: '3.53.4' };
        },
      };
      const expectedUpdate = { directory: pkg.directory, config: UPDATE_CONFIG };
      const first = world(t, options);
      assert.deepEqual(await first.shell.outcome, { started: true, origin: ORIGIN });
      assert.equal(first.installs.length, 1);
      assert.deepEqual(first.views[0].webContents.loads, [LAUNCH]);
      assert.equal(first.messages.length, 0);
      assert.deepEqual(updates, [expectedUpdate]);
      await waitForObservation(() => coremailIntegrityLines(diagnosticLog).length > 0);
      const reason = damage === 'altered' ? 'COMPONENT_DIGEST_MISMATCH' : 'COMPONENT_LAYOUT_INVALID';
      const damageRecord = `Coremail 制品完整性 ${JSON.stringify({ status: 'failed', reason })}`;
      assert.deepEqual(coremailIntegrityLines(diagnosticLog), [damageRecord]);
      assert.deepEqual(coremailDiagnosticLines(diagnosticLog), []);
      assert.equal(runtimeProbes, 0);
      const marker = readFileSync(markerPath, 'utf8');
      assert.deepEqual(JSON.parse(marker), {
        schema: 'heluo-first-run/2',
        manifestDigest: sha256Of(readFileSync(join(pkg.directory, 'employee-manifest.json'))),
        profile,
      });

      if (damage === 'symbolic link') rmSync(join(pkg.directory, payload));
      writeFileSync(join(pkg.directory, payload), original);
      const restarted = world(t, options);
      assert.deepEqual(await restarted.shell.outcome, { started: true, origin: ORIGIN });
      assert.equal(restarted.installs.length, 0);
      assert.deepEqual(restarted.views[0].webContents.loads, [LAUNCH]);
      assert.equal(readFileSync(markerPath, 'utf8'), marker);
      assert.deepEqual(updates, [expectedUpdate, expectedUpdate]);
      await waitForObservation(() => coremailDiagnosticLines(diagnosticLog).length > 0);
      assert.deepEqual(coremailIntegrityLines(diagnosticLog), [damageRecord, 'Coremail 制品完整性 {"status":"passed"}']);
      assert.equal(runtimeProbes, 1);
    });
  }
});

test('Coremail integrity starts once after loading the workspace and gates runtime preflight', { timeout: 5_000 }, async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const pkg = employeePackage(join(root, '员工 制品'), {
    extraFiles: { 'components/coremail/manifest.json': '{}\n' },
  });
  const load = Promise.withResolvers();
  const integrity = Promise.withResolvers();
  const verifying = Promise.withResolvers();
  const probe = Promise.withResolvers();
  const started = Promise.withResolvers();
  t.after(() => load.resolve());
  t.after(() => integrity.resolve(null));
  t.after(() => probe.resolve(null));
  const attempts = [];
  let runtimeCalls = 0;
  const fx = world(t, {
    electron: { workspaceLoad: load.promise },
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    verifyCoremailPayload: (directory, { signal }) => {
      attempts.push({ directory, signal, visible: fx.windows[0].visible, loads: [...fx.views[0].webContents.loads] });
      verifying.resolve();
      return integrity.promise;
    },
    preflightCoremail: ({ signal }) => {
      runtimeCalls += 1;
      started.resolve(signal);
      return probe.promise;
    },
  });
  let outcome;
  void fx.shell.outcome.then((result) => { outcome = result; });
  // Package verification is asynchronous: wait for the workspace view rather than for a tick.
  await until(() => (fx.views[0]?.webContents.loads.length ?? 0) > 0, 'the workspace view load');
  assert.deepEqual(fx.views[0].webContents.loads, [LAUNCH]);
  assert.equal(attempts.length, 0);
  fx.windows[0].hide();
  const page = fx.views[0].webContents;
  page.currentUrl = LAUNCH;
  page.emit('did-navigate', {}, LAUNCH, 200);
  load.resolve();
  await verifying.promise;
  await tick();

  assert.deepEqual(outcome, { started: true, origin: ORIGIN });
  assert.equal(fx.windows[0].visible, false);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].directory, pkg.directory);
  assert.equal(attempts[0].visible, false);
  assert.deepEqual(attempts[0].loads, [LAUNCH]);
  assert.equal(attempts[0].signal.aborted, false);
  fx.handlers['second-instance'][0]();
  fx.trays[0].menu.find((item) => item.label === '显示窗口').click();
  await tick();
  assert.equal(fx.windows[0].visible, true);
  assert.equal(attempts.length, 1);
  assert.equal(runtimeCalls, 0);
  integrity.resolve({ status: 'passed' });
  assert.equal(await started.promise, attempts[0].signal);
  assert.equal(runtimeCalls, 1);
  probe.resolve(null);

  const marker = readFileSync(markerPath, 'utf8');
  const restartedProbe = Promise.withResolvers();
  const restarted = world(t, {
    assets: pkg.directory,
    markerPath,
    profile: 'heluo-desktop',
    preflightCoremail: async () => {
      restartedProbe.resolve();
      return null;
    },
  });
  assert.deepEqual(await restarted.shell.outcome, { started: true, origin: ORIGIN });
  await restartedProbe.promise;
  assert.equal(restarted.installs.length, 0);
  assert.equal(readFileSync(markerPath, 'utf8'), marker);
  assert.equal(attempts.length, 1);
});

test('Coremail preflight leaves employee packages without the component on the core startup path', async (t) => {
  const diagnosticLog = join(temp(t), 'first-run.log');
  let calls = 0;
  const fx = world(t, {
    profile: 'heluo-desktop',
    diagnosticLog,
    preflightCoremail: async () => { calls += 1; },
  });

  assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
  // Old packages have no adapter or diagnostic completion event to await.
  await waitForObservation(() => calls > 0 || coremailDiagnosticLines(diagnosticLog).length > 0 ||
    coremailIntegrityLines(diagnosticLog).length > 0, 100);
  assert.equal(fx.installs.length, 1);
  assert.equal(calls, 0);
  assert.deepEqual(coremailDiagnosticLines(diagnosticLog), []);
  assert.deepEqual(coremailIntegrityLines(diagnosticLog), []);
});

for (const [label, expected, detail] of [
  ['passes', { status: 'passed', node: '24.21.0', sqlite: '3.53.4' }, {}],
  ['fails with a supported reason', { status: 'failed', reason: 'SQLITE_UNAVAILABLE' }, {}],
  ['fails with an unknown reason', { status: 'failed', reason: 'RUNTIME_PROBE_FAILED' }, { reason: 'synthetic-private-reason' }],
]) {
  test(`Coremail preflight ${label} and logs only controlled fields`, async (t) => {
    const root = temp(t);
    const pkg = employeePackage(join(root, 'assets'), {
      extraFiles: { 'components/coremail/manifest.json': '{}\n' },
    });
    const diagnosticLog = join(root, 'first-run.log');
    const fx = world(t, {
      assets: pkg.directory,
      profile: 'heluo-desktop',
      diagnosticLog,
      preflightCoremail: async () => ({ ...expected, ...detail, output: 'synthetic-private-output' }),
    });

    assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
    await waitForObservation(() => coremailDiagnosticLines(diagnosticLog).length > 0);
    assert.deepEqual(coremailIntegrityLines(diagnosticLog), ['Coremail 制品完整性 {"status":"passed"}']);
    assert.deepEqual(coremailDiagnosticLines(diagnosticLog), [`Coremail 运行时预检 ${JSON.stringify(expected)}`]);
    assert.doesNotMatch(readFileSync(diagnosticLog, 'utf8'), /synthetic-private/u);
    assert.equal(fx.windows[0].visible, true);
    assert.equal(fx.messages.length, 0);
  });
}

test('Coremail handles an unreadable preflight result without blocking workspace quit', { timeout: 5_000 }, async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), {
    extraFiles: { 'components/coremail/manifest.json': '{}\n' },
  });
  const diagnosticLog = join(root, 'first-run.log');
  const reading = Promise.withResolvers();
  let preparationCalls = 0;
  const fx = world(t, {
    assets: pkg.directory,
    profile: 'heluo-desktop',
    diagnosticLog,
    preflightCoremail: async () => ({
      get status() {
        reading.resolve();
        throw new Error('synthetic-private-failure');
      },
    }),
    prepareCoremail: async () => {
      preparationCalls += 1;
      return { status: 'staged' };
    },
  });
  t.after(() => fx.processes[0]?.exit());

  assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
  await reading.promise;
  await tick();
  assert.equal(fx.windows[0].visible, true);
  assert.equal(fx.messages.length, 0);
  assert.equal(preparationCalls, 0);
  assert.deepEqual(coremailDiagnosticLines(diagnosticLog), [
    'Coremail 运行时预检 {"status":"failed","reason":"RUNTIME_PROBE_FAILED"}',
  ]);
  assert.doesNotMatch(readFileSync(diagnosticLog, 'utf8'), /synthetic-private/u);

  fx.answerNext(0);
  fx.handlers['before-quit'][0]({ preventDefault() {} });
  await tick();
  assert.deepEqual(fx.processes[0].kills, ['SIGTERM']);
  fx.processes[0].exit();
  await tick();
  assert.equal(fx.log.at(-1), 'quit');
});

test('Coremail preflight rejects a linked component directory without invoking the adapter', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'), {
    extraFiles: { 'components/coremail/manifest.json': '{}\n' },
  });
  const component = join(pkg.directory, 'components', 'coremail');
  const outside = join(root, 'outside');
  rmSync(component, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, 'manifest.json'), '{}\n');
  symlinkSync(outside, component, process.platform === 'win32' ? 'junction' : 'dir');
  const diagnosticLog = join(root, 'first-run.log');
  let calls = 0;
  const fx = world(t, {
    assets: pkg.directory,
    profile: 'heluo-desktop',
    diagnosticLog,
    preflightCoremail: async () => { calls += 1; },
  });

  assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
  await waitForObservation(() => calls > 0 || coremailIntegrityLines(diagnosticLog).length > 0);
  assert.equal(calls, 0);
  assert.deepEqual(coremailDiagnosticLines(diagnosticLog), []);
  assert.deepEqual(coremailIntegrityLines(diagnosticLog), ['Coremail 制品完整性 {"status":"failed","reason":"COMPONENT_LAYOUT_INVALID"}']);
});

for (const reason of ['COMPONENT_CHECKSUM_INVALID', 'COMPONENT_READ_FAILED']) {
  test('Coremail integrity diagnostics keep the fixed reason ' + reason, async (t) => {
    const diagnosticLog = join(temp(t), 'first-run.log');
    const fx = world(t, {
      profile: 'heluo-desktop',
      diagnosticLog,
      verifyCoremailPayload: async () => ({ status: 'failed', reason, path: 'synthetic-private-detail' }),
      preflightCoremail: async () => ({ status: 'passed', node: '24.21.0', sqlite: '3.53.4' }),
    });
    assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
    await waitForObservation(() => coremailIntegrityLines(diagnosticLog).length > 0);
    assert.deepEqual(coremailIntegrityLines(diagnosticLog), ['Coremail 制品完整性 ' + JSON.stringify({ status: 'failed', reason })]);
    assert.deepEqual(coremailDiagnosticLines(diagnosticLog), []);
    assert.doesNotMatch(readFileSync(diagnosticLog, 'utf8'), /synthetic-private/u);
  });
}

const availableCoremailRuntime = { status: 'passed', node: '24.21.0', sqlite: '3.53.4' };

test('Coremail preparation waits for the workspace to load, starts once, and keeps staged bytes after payload removal', { timeout: 5_000 }, async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const diagnosticLog = join(root, 'first-run.log');
  const receipt = join(root, 'userData', 'coremail-installation.json');
  const archive = 'components/coremail/archives/product.tgz';
  const pkg = employeePackage(join(root, '员工 制品'), {
    extraFiles: { 'components/coremail/manifest.json': '{}\n', [archive]: 'fixture runtime bytes\n' },
  });
  const load = Promise.withResolvers();
  const hold = Promise.withResolvers();
  t.after(() => {
    load.resolve();
    hold.resolve(false);
  });
  const calls = [];
  let runtimeSignal;
  const options = {
    assets: pkg.directory,
    markerPath,
    diagnosticLog,
    profile: 'heluo-desktop',
    preflightCoremail: async ({ signal }) => {
      runtimeSignal = signal;
      return availableCoremailRuntime;
    },
    prepareCoremail: async (directory, { signal }) => {
      calls.push({ directory, signal, visible: first.windows[0].visible });
      if (!await hold.promise || signal.aborted) return null;
      writeFileSync(receipt, readFileSync(join(directory, archive)));
      return { status: 'staged', receipt: 'synthetic-private-receipt' };
    },
  };
  const first = world(t, { ...options, electron: { workspaceLoad: load.promise } });
  assert.deepEqual(await first.shell.outcome, { started: true, origin: ORIGIN });
  assert.equal(calls.length, 0);
  first.windows[0].hide();
  const page = first.views[0].webContents;
  page.currentUrl = LAUNCH;
  page.emit('did-navigate', {}, LAUNCH, 200);
  load.resolve();
  await waitForObservation(() => calls.length === 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].directory, pkg.directory);
  assert.equal(calls[0].visible, false);
  assert.ok(runtimeSignal instanceof AbortSignal);
  assert.strictEqual(calls[0].signal, runtimeSignal);
  assert.equal(runtimeSignal.aborted, false);
  assert.equal(first.installs.length, 1);
  assert.equal(existsSync(receipt), false);
  const marker = readFileSync(markerPath, 'utf8');
  first.handlers['second-instance'][0]();
  first.trays[0].menu.find((item) => item.label === '显示窗口').click();
  await tick();
  assert.equal(calls.length, 1);
  assert.deepEqual(coremailPreparationLines(diagnosticLog), []);

  hold.resolve(true);
  await waitForObservation(() => coremailPreparationLines(diagnosticLog).length > 0);
  assert.deepEqual(coremailPreparationLines(diagnosticLog), ['Coremail 离线准备 {"status":"staged"}']);
  assert.doesNotMatch(readFileSync(diagnosticLog, 'utf8'), /synthetic-private/u);
  const stagedBytes = readFileSync(receipt);
  assert.equal(stagedBytes.toString(), 'fixture runtime bytes\n');

  rmSync(join(pkg.directory, 'components', 'coremail'), { recursive: true });
  const second = world(t, options);
  assert.deepEqual(await second.shell.outcome, { started: true, origin: ORIGIN });
  await waitForObservation(() => coremailIntegrityLines(diagnosticLog).length === 2);
  assert.match(coremailIntegrityLines(diagnosticLog).at(-1), /COMPONENT_LAYOUT_INVALID/u);
  assert.equal(second.installs.length, 0);
  assert.deepEqual(second.views[0].webContents.loads, [LAUNCH]);
  assert.equal(calls.length, 1);
  assert.equal(readFileSync(markerPath, 'utf8'), marker);
  assert.deepEqual(readFileSync(receipt), stagedBytes);
});

test('Coremail preparation failure is recorded without private details and retries without reinstalling the workspace', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const diagnosticLog = join(root, 'first-run.log');
  const pkg = employeePackage(join(root, '员工 制品'), {
    extraFiles: { 'components/coremail/manifest.json': '{}\n' },
  });
  let calls = 0;
  const options = {
    assets: pkg.directory,
    markerPath,
    diagnosticLog,
    profile: 'heluo-desktop',
    preflightCoremail: async () => availableCoremailRuntime,
    prepareCoremail: async () => {
      calls += 1;
      if (calls === 1) throw new Error('synthetic-private-failure');
      return { status: 'staged' };
    },
  };
  const first = world(t, options);
  assert.deepEqual(await first.shell.outcome, { started: true, origin: ORIGIN });
  await waitForObservation(() => coremailPreparationLines(diagnosticLog).length === 1);
  assert.deepEqual(coremailPreparationLines(diagnosticLog), [
    'Coremail 离线准备 {"status":"failed","reason":"COMPONENT_PREPARATION_FAILED"}',
  ]);
  const marker = readFileSync(markerPath, 'utf8');
  const second = world(t, options);
  assert.deepEqual(await second.shell.outcome, { started: true, origin: ORIGIN });
  await waitForObservation(() => coremailPreparationLines(diagnosticLog).length === 2);
  assert.equal(coremailPreparationLines(diagnosticLog).at(-1), 'Coremail 离线准备 {"status":"staged"}');
  assert.equal(calls, 2);
  assert.equal(first.installs.length, 1);
  assert.equal(second.installs.length, 0);
  assert.equal(readFileSync(markerPath, 'utf8'), marker);
  assert.doesNotMatch(readFileSync(diagnosticLog, 'utf8'), /synthetic-private/u);
});

test('Coremail preparation stays closed for failed or invalid preflights and other profiles', async (t) => {
  for (const scenario of [
    { profile: 'heluo-desktop', runtime: { status: 'failed', reason: 'SQLITE_UNAVAILABLE' } },
    { profile: 'heluo-desktop', runtime: { status: 'passed', node: '24.21.0', sqlite: 'invalid' } },
    { profile: 'custom', runtime: availableCoremailRuntime },
  ]) {
    const root = temp(t);
    const diagnosticLog = join(root, 'first-run.log');
    const pkg = employeePackage(join(root, '员工 制品'), {
      extraFiles: { 'components/coremail/manifest.json': '{}\n' },
    });
    let calls = 0;
    const fx = world(t, {
      assets: pkg.directory,
      profile: scenario.profile,
      diagnosticLog,
      preflightCoremail: async () => scenario.runtime,
      prepareCoremail: async () => {
        calls += 1;
        return { status: 'staged' };
      },
    });
    assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
    await waitForObservation(() => coremailDiagnosticLines(diagnosticLog).length === 1);
    assert.equal(coremailDiagnosticLines(diagnosticLog).length, 1);
    assert.equal(calls, 0);
    assert.deepEqual(coremailPreparationLines(diagnosticLog), []);
  }
});

for (const [action, stage] of [
  ['quit', 'runtime'], ['quit', 'integrity'], ['quit', 'preparation'],
  ['update', 'runtime'], ['update', 'integrity'], ['update', 'preparation'],
]) {
  test(`Coremail ${stage} verification aborts and settles before ${action}`, { timeout: 5_000 }, async (t) => {
    const root = temp(t);
    const pkg = employeePackage(join(root, '员工 制品'), {
      extraFiles: { 'components/coremail/manifest.json': '{}\n' },
    });
    const diagnosticLog = join(root, 'first-run.log');
    const probe = Promise.withResolvers();
    const started = Promise.withResolvers();
    const updates = [];
    let runtimeCalls = 0;
    const hold = ({ signal }) => {
      started.resolve(signal);
      return probe.promise;
    };
    const fx = world(t, {
      assets: pkg.directory,
      profile: 'heluo-desktop',
      diagnosticLog,
      ...(stage === 'integrity' ? { verifyCoremailPayload: (_directory, options) => hold(options) } : {}),
      preflightCoremail: (options) => {
        runtimeCalls += 1;
        return stage === 'runtime' ? hold(options) : availableCoremailRuntime;
      },
      ...(stage === 'preparation' ? { prepareCoremail: (_directory, options) => hold(options) } : {}),
      updater: action === 'update' ? readyUpdate('install-nsis', {
        apply: async ({ stopRuntime, spawnInstaller }) => {
          updates.push('apply');
          await stopRuntime();
          await spawnInstaller('fixture-installer', []);
          return { action: 'nsis-install' };
        },
      }) : undefined,
      spawnInstaller: async () => updates.push('spawn'),
    });
    t.after(() => {
      probe.resolve(null);
      fx.processes[0]?.exit();
    });
    assert.equal((await fx.shell.outcome).started, true);
    const signal = await started.promise;
    assert.equal(signal.aborted, false);

    if (action === 'quit') {
      fx.handlers['before-quit'][0]({ preventDefault() {} });
    } else {
      const findUpdate = () => fx.trays[0].menu.find((item) => item.label?.includes('安装更新 0.3.0'));
      await waitForObservation(findUpdate);
      const updateItem = findUpdate();
      assert.ok(updateItem);
      fx.answerNext(1);
      updateItem.click();
      await tick();
      assert.equal(signal.aborted, false);
      assert.deepEqual(updates, []);
      fx.answerNext(0);
      updateItem.click();
    }
    await tick();
    assert.equal(signal.aborted, true);
    fx.processes[0].exit();
    await tick();
    assert.equal(fx.log.includes('quit'), false);
    assert.deepEqual(updates, []);

    const beforeLateResult = readFileSync(diagnosticLog, 'utf8');
    probe.resolve(stage === 'preparation' ? { status: 'staged' } : availableCoremailRuntime);
    await tick();
    await tick();
    assert.equal(fx.log.at(-1), 'quit');
    assert.deepEqual(updates, action === 'update' ? ['apply', 'spawn'] : []);
    assert.equal(runtimeCalls, stage === 'integrity' ? 0 : 1);
    assert.equal(readFileSync(diagnosticLog, 'utf8'), beforeLateResult);
  });
}

test('a changed, declared desktop update config is rejected without blocking an initialized workspace', async (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const pkg = employeePackage(join(root, 'assets'), {
    extraFiles: { [ENTERPRISE_CONFIG_FILE]: enterpriseConfigFile() },
  });
  const updates = [];
  const resolveUpdater = async (directory) => {
    updates.push(await readUpdateConfig(directory));
    return null;
  };
  const options = { assets: pkg.directory, markerPath, profile: 'heluo-desktop', resolveUpdater };
  const first = world(t, options);
  assert.equal((await first.shell.outcome).started, true);
  assert.deepEqual(updates, [UPDATE_CONFIG]);

  writeFileSync(join(pkg.directory, ENTERPRISE_CONFIG_FILE), enterpriseConfigFile({ ...UPDATE_SECTION, channel: 'changed' }));
  const restarted = world(t, options);
  assert.equal((await restarted.shell.outcome).started, true);
  assert.deepEqual(updates, [UPDATE_CONFIG]);
  assert.equal(restarted.installs.length, 0);
});

test('a loaded workspace opens a Coremail window only after the Host verifies the target', { timeout: 5_000 }, async (t) => {
  const connect = `http://127.0.0.1:43210/coremail/connect#${'a'.repeat(64)}`;
  const loading = new Promise(() => {});
  const status = world(t, { electron: { workspaceLoad: loading } });
  await tick();
  status.windows[0].page.webContents.emit('will-navigate', { preventDefault() {} }, connect);
  await tick();
  assert.equal(status.windows.length, 1, 'a status page opens no connection window');
  assert.equal(status.sessions.length, 0, 'and asks for no mailbox session');

  const requests = [];
  const verified = Promise.withResolvers();
  const loaded = world(t, { electron: { iamFetch(url, init) {
    requests.push({ url, init });
    return requests.length === 1 ? new Response(null, { status: 204 }) : verified.promise;
  } } });
  t.after(() => loaded.processes[0]?.exit());
  assert.equal((await loaded.shell.outcome).started, true);
  const workspace = loaded.windows[0].page.webContents;
  workspace.emit('will-navigate', { preventDefault() {} }, connect);
  await waitForObservation(() => requests.length === 1);
  await tick();
  assert.equal(loaded.windows.length, 1, 'the Host rejected the request');
  assert.deepEqual(workspace.open({ url: connect }), { action: 'deny' });
  await waitForObservation(() => requests.length === 2);
  assert.equal(loaded.sessions.length, 0, 'the shell has not contacted the target while authorization is pending');
  const { url, init } = requests[1];
  assert.equal(String(url), `${ORIGIN}/api/forge-coremail/client?window=verify`);
  assert.equal(init.method, 'POST');
  assert.equal(init.credentials, 'include');
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers['x-forge-coremail-session'], '1');
  assert.equal(init.headers['x-forge-coremail-target'], connect);
  verified.resolve(new Response(null, { status: 200 }));
  await waitForObservation(() => loaded.windows.length === 2);
  assert.equal(loaded.windows.length, 2, 'the loaded workspace opens one');
  assert.ok(loaded.windows[1].options.webPreferences.session);
});

test('replacing the workspace document discards a pending Coremail open', { timeout: 5_000 }, async (t) => {
  const connect = `http://127.0.0.1:30810/coremail/connect#${'c'.repeat(64)}`;
  const verified = Promise.withResolvers();
  const requests = [];
  const fx = world(t, { electron: { iamFetch(url, init) {
    const action = new URL(url).searchParams.get('window');
    requests.push({ action, target: init.headers['x-forge-coremail-target'] });
    return action === 'verify' ? verified.promise : new Response(null, { status: 202 });
  } } });
  t.after(() => fx.processes[0]?.exit());
  assert.equal((await fx.shell.outcome).started, true);
  const workspace = fx.windows[0].page.webContents;
  workspace.open({ url: connect });
  await waitForObservation(() => requests.length === 1);
  workspace.emit('did-start-navigation', { url: `${ORIGIN}/`, isMainFrame: true, isSameDocument: false });
  verified.resolve(new Response(null, { status: 200 }));
  await tick();
  assert.equal(fx.sessions.length, 0);
  assert.deepEqual(requests, [{ action: 'verify', target: connect }, { action: 'cancel', target: connect }]);
});

test('quitting closes the Coremail connection window', { timeout: 5_000 }, async (t) => {
  const requests = [];
  const cancelled = Promise.withResolvers();
  const fx = world(t, { electron: { iamFetch(url, init) {
    const action = new URL(url).searchParams.get('window');
    requests.push({ action, target: init.headers['x-forge-coremail-target'] });
    return action === 'verify' ? new Response(null, { status: 200 }) : cancelled.promise;
  } } });
  t.after(() => fx.processes[0]?.exit());
  assert.equal((await fx.shell.outcome).started, true);
  const connect = `http://127.0.0.1:43210/coremail/connect#${'b'.repeat(64)}`;
  fx.windows[0].page.webContents.emit('will-navigate', { preventDefault() {} }, connect);
  await waitForObservation(() => fx.windows.length === 2);
  const modal = fx.windows.at(-1);
  fx.answerNext(0);
  fx.handlers['before-quit'][0]({ preventDefault() {} });
  await tick();
  assert.equal(modal.destroyed, true, 'no connection window outlives the quit');
  assert.deepEqual(requests, [{ action: 'verify', target: connect }, { action: 'cancel', target: connect }]);
  assert.equal(fx.processes[0].kills.length, 0, 'the Host stays available until the bounded cancellation settles');
  cancelled.resolve(new Response(null, { status: 202 }));
  await waitForObservation(() => fx.processes[0].kills.length > 0);
  assert.ok(fx.processes[0].kills.length > 0);
  fx.processes[0].exit();
  await tick();
});
