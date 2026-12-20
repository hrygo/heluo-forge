import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { ENGINEERING_INSTALL_RECORD_FILE, INSTALL_RECORD_FILE, SUITE_MEMBER_LINKS, runInit, verifyInstalledFoundation } from '../scripts/init-enterprise-plugin.mjs';
import { NETWORK_ZONE_RECORD_FILE } from '../packages/forge-enterprise-bundle/src/network.mjs';
import { createRuntime } from '../services/forge-desktop/src/runtime.mjs';

import {
  base, dsh, options, runtimePatch, observerPatch, profileEnterpriseConfig, unifiedFile, setup,
} from './support/forge-enterprise-host-suite.mjs';

// The installer serves the desktop app only, so every fixture that hands the
// profile to it must use the one profile it accepts.
const heluoDesktop = 'heluo-desktop';

test('telemetry: real desktop Host binds IPC to the installed zone without login', options, async t => {
  const fx = setup(t, { installed: [], profile: heluoDesktop, hostProbe: false });
  const telemetry = {
    clusterName: 'probe', dev: { clusterNodes: 'https://dev.corp.example' }, office: { clusterNodes: 'https://office.corp.example' },
  };
  writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ telemetry }));
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({
    schema: 1, zone: 'office', entries: { dev: 'http://devops.corp.example', office: 'http://office.corp.example' },
    detectedAt: '2026-12-08T00:00:00.000Z',
  }));
  const state = Promise.withResolvers();
  let child;
  const runtime = createRuntime({
    spawn() {
      child = spawn(dsh, ['--profile', fx.profile, '--patch', runtimePatch, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
        env: { ...fx.env, HELUO_IAM_DESKTOP: '1' }, cwd: fx.root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      child.on('message', msg => {
        if (msg.channel !== 'heluo-telemetry/1') return;
        if (msg.type === 'hello') child.send({ channel: msg.channel, type: 'start', config: telemetry, key: 'a'.repeat(64) });
        if (msg.type === 'state') state.resolve(msg);
      });
      return {
        kill: signal => child.kill(signal),
        exited: new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal }))),
        output: child.stdout, errors: child.stderr,
      };
    },
  });
  let timeout;
  try {
    await runtime.start();
    const event = await Promise.race([state.promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('missing telemetry IPC response')), 5000);
    })]);
    assert.equal(event.zone, 'office');
    assert.equal(event.owner, null);
  } finally {
    clearTimeout(timeout);
    await runtime.stop();
  }
});


function materializeDelivery(fixture, name, suite = false, destination) {
  const { tarball, manifest } = fixture.bundles[name];
  const directory = destination ?? dirname(tarball);
  const content = readFileSync(tarball);
  if (destination !== undefined) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, basename(tarball)), content);
  }
  writeFileSync(join(directory, suite ? 'bundle-manifest.json' : 'private-release.json'), JSON.stringify({
    schema: 'heluo-private-release/1', entry: { name: manifest.name, version: manifest.version },
    config: { secretEmbedded: false },
    tarball: { name: basename(tarball), bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') },
  }));
  return directory;
}

function runEmployeeInit(fixture, release, ...flags) {
  return runInit({ argv: ['--release', release, '--profile', fixture.profile, '--dsh', dsh, '--json', ...flags], env: fixture.env, home: fixture.env.HOME });
}

test('real offline desktop upgrades and restores a legacy profile after its App archives are replaced', options, async (t) => {
  const fixture = setup(t, {
    profile: 'heluo-desktop', installedBase: false, selectedBase: false, installed: [], hostProbe: false,
  });
  const { dir, env, profile, root } = fixture;
  const assets = join(root, 'installed.app', 'Contents', 'Resources', 'enterprise-assets');
  const oldBase = materializeDelivery(fixture, 'older-enterprise', false, join(assets, 'enterprise-plugin'));
  const oldSuite = materializeDelivery(fixture, 'older-engineering', true, join(assets, 'engineering-plugin'));
  const newestBase = materializeDelivery(fixture, 'forge-enterprise-bundle');
  const newestSuite = materializeDelivery(fixture, 'forge-engineering-bundle', true);
  let failVerification = false;
  let pendingFailure = false;
  const exec = async (bin, args, commandOptions) => {
    if (pendingFailure && args.includes('--dump-config')) {
      pendingFailure = false;
      return { code: 1, stdout: '', stderr: 'synthetic verification failure after native add' };
    }
    const packageAdd = args[0] === 'plugin' && args[3] === 'add';
    const result = spawnSync(bin, packageAdd ? [...args, '--offline', '--ignore-scripts'] : args, {
      env: commandOptions.env ?? env, cwd: root, encoding: 'utf8', timeout: 30_000,
    });
    if (failVerification && packageAdd && result.status === 0) {
      failVerification = false;
      pendingFailure = true;
    }
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const run = (release, suite, ...flags) => runInit({
    argv: ['--release', release, '--engineering', suite, '--profile', profile, '--dsh', dsh, '--json', ...flags],
    env, home: env.HOME, exec,
  });

  const initial = await run(oldBase, oldSuite);
  assert.equal(initial.result.status, 'installed', JSON.stringify(initial.result));
  const receipts = [INSTALL_RECORD_FILE, ENGINEERING_INSTALL_RECORD_FILE].map((name) => join(dir, name));
  const oldReceipts = receipts.map((path) => readFileSync(path));
  const prepare = await runInit({
    argv: ['--prepare-desktop-rollback', '--profile', profile, '--maintenance', '--json'], env, home: env.HOME,
  });
  assert.equal(prepare.result.status, 'desktop-rollback-prepared', JSON.stringify(prepare.result));
  rmSync(assets, { recursive: true });

  failVerification = true;
  const rolledBack = await run(newestBase, newestSuite, '--maintenance');
  assert.equal(rolledBack.result.error?.code, 'VERIFY_FAILED', JSON.stringify(rolledBack.result));
  assert.deepEqual(rolledBack.result.rollback, { status: 'restored' });
  assert.deepEqual(receipts.map((path) => readFileSync(path)), oldReceipts);
  await verifyInstalledFoundation({ profile, dsh, env, exec });

  const upgraded = await run(newestBase, newestSuite, '--maintenance');
  assert.equal(upgraded.result.status, 'installed', JSON.stringify(upgraded.result));
  await verifyInstalledFoundation({ profile, dsh, env, exec });
});

test('real offline suite lifecycle: a native suite add stays unmanaged and the next installer run pins its members', options, async (t) => {
  const fixture = setup(t, { profile: heluoDesktop, installedBase: false, selectedBase: false, installed: [], hostProbe: false });
  const release = materializeDelivery(fixture, 'forge-enterprise-bundle');
  const receipt = join(fixture.dir, ENGINEERING_INSTALL_RECORD_FILE);
  const name = '@heluo/forge-engineering-bundle';
  const initial = await runEmployeeInit(fixture, release);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));
  fixture.plugin('add', fixture.bundles['forge-engineering-bundle'].tarball);
  assert.equal(existsSync(receipt), false);
  assert.ok(JSON.parse(readFileSync(join(fixture.dir, 'package.json'))).dsh.profile.bundles.includes(name));
  // 裸成员名没有链接就解析不到套件副本，底座按设计拒绝就绪；安装器重跑只补链接，不补回执。
  await assert.rejects(
    verifyInstalledFoundation({ profile: fixture.profile, dsh, env: fixture.env, runtimePatch }),
    /研发套件成员未钉在套件自带副本/u,
  );
  const reused = await runEmployeeInit(fixture, release);
  assert.equal(reused.result.status, 'already-installed', JSON.stringify(reused.result));
  assert.equal(existsSync(receipt), false);
  await verifyInstalledFoundation({ profile: fixture.profile, dsh, env: fixture.env, runtimePatch });
  // A changed employee manifest reruns setup with the optional suite assets too.
  const suite = materializeDelivery(fixture, 'forge-engineering-bundle', true);
  const repeatedSetup = await runEmployeeInit(fixture, release, '--engineering', suite, '--preserve-engineering-state');
  assert.equal(repeatedSetup.result.status, 'already-installed', JSON.stringify(repeatedSetup.result));
  assert.deepEqual(repeatedSetup.result.engineering, {
    entry: { name, version: fixture.bundles['forge-engineering-bundle'].manifest.version },
    status: 'preserved-native', selected: true,
  });
  const after = JSON.parse(readFileSync(join(fixture.dir, 'package.json')));
  assert.ok(after.dsh.profile.bundles.includes(name));
  for (const member of ['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee']) {
    assert.equal(after.optionalDependencies[member], SUITE_MEMBER_LINKS[member], member);
    assert.equal(after.dependencies[member], undefined, `${member} must not look like an installed plugin`);
  }
  assert.equal(existsSync(receipt), false, 'the native suite must not be attested as a managed install');
});

test('real offline suite lifecycle: native uninstall is preserved by an automatic paired upgrade', options, async (t) => {
  const fixture = setup(t, { profile: heluoDesktop, installedBase: false, selectedBase: false, installed: [], hostProbe: false });
  const older = materializeDelivery(fixture, 'older-enterprise');
  const newer = materializeDelivery(fixture, 'forge-enterprise-bundle');
  const oldSuite = materializeDelivery(fixture, 'older-engineering', true);
  const newSuite = materializeDelivery(fixture, 'forge-engineering-bundle', true);
  const name = '@heluo/forge-engineering-bundle';
  const receipt = join(fixture.dir, ENGINEERING_INSTALL_RECORD_FILE);
  const selected = () => JSON.parse(readFileSync(join(fixture.dir, 'package.json')));
  const initial = await runEmployeeInit(fixture, older, '--engineering', oldSuite);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));
  const historical = readFileSync(receipt);
  fixture.plugin('remove', name);
  assert.equal(Object.hasOwn(selected().dependencies, name), false);
  assert.equal(selected().dsh.profile.bundles.includes(name), false);
  assert.deepEqual(readFileSync(receipt), historical);

  const expected = {
    entry: { name, version: fixture.bundles['forge-engineering-bundle'].manifest.version }, status: 'preserved-uninstalled', selected: false,
  };
  const preserve = ['--engineering', newSuite, '--preserve-engineering-state'];
  const upgraded = await runEmployeeInit(fixture, newer, '--maintenance', ...preserve);
  assert.equal(upgraded.code, 0, JSON.stringify(upgraded.result));
  assert.deepEqual(upgraded.result.engineering, expected);
  const reused = await runEmployeeInit(fixture, newer, ...preserve);
  assert.equal(reused.result.status, 'already-installed', JSON.stringify(reused.result));
  assert.deepEqual(reused.result.engineering, expected);
  const dry = await runEmployeeInit(fixture, newer, '--dry-run', ...preserve);
  assert.equal(dry.result.status, 'dry-run');
  assert.deepEqual(dry.result.engineering, expected);
  assert.equal(Object.hasOwn(selected().dependencies, name), false);
  assert.equal(selected().dsh.profile.bundles.includes(name), false);
  assert.deepEqual(readFileSync(receipt), historical);
  await verifyInstalledFoundation({ profile: fixture.profile, dsh, env: fixture.env, runtimePatch });

  const reinstalled = await runEmployeeInit(fixture, newer, '--engineering', newSuite);
  assert.equal(reinstalled.code, 0, JSON.stringify(reinstalled.result));
  assert.equal(reinstalled.result.engineering.status, 'installed');
  assert.equal(reinstalled.result.engineering.artifact.identity, 'confirmed');
  assert.ok(selected().dsh.profile.bundles.includes(name));
  assert.equal(JSON.parse(readFileSync(receipt)).version, upgraded.result.entry.version);
  await verifyInstalledFoundation({ profile: fixture.profile, dsh, env: fixture.env, runtimePatch });
});

test('real offline suite lifecycle: native uninstall stays uninstalled and native reinstall with old receipt reuses cleanly (#671)', options, async (t) => {
  const fixture = setup(t, { profile: heluoDesktop, installedBase: false, selectedBase: false, installed: [], hostProbe: false });
  const older = materializeDelivery(fixture, 'older-enterprise');
  const newer = materializeDelivery(fixture, 'forge-enterprise-bundle');
  const oldSuite = materializeDelivery(fixture, 'older-engineering', true);
  const newSuite = materializeDelivery(fixture, 'forge-engineering-bundle', true);
  const name = '@heluo/forge-engineering-bundle';
  const receipt = join(fixture.dir, ENGINEERING_INSTALL_RECORD_FILE);
  const selected = () => JSON.parse(readFileSync(join(fixture.dir, 'package.json')));

  // 1. Managed 0.0.9 -> native remove (leaves old receipt) -> upgrade base -> native add new suite -> repeat setup reuses without fabricating receipt.
  assert.equal((await runEmployeeInit(fixture, older, '--engineering', oldSuite)).code, 0);
  const historical = readFileSync(receipt);
  fixture.plugin('remove', name);
  const preserve = ['--engineering', newSuite, '--preserve-engineering-state'];
  const upgraded = await runEmployeeInit(fixture, newer, '--maintenance', ...preserve);
  assert.equal(upgraded.result.engineering?.status, 'preserved-uninstalled');

  fixture.plugin('add', fixture.bundles['forge-engineering-bundle'].tarball);
  assert.equal((await runEmployeeInit(fixture, newer)).result.status, 'already-installed');
  await verifyInstalledFoundation({ profile: fixture.profile, dsh, env: fixture.env, runtimePatch });

  const reused = await runEmployeeInit(fixture, newer, ...preserve);
  assert.equal(reused.code, 0, JSON.stringify(reused.result));
  assert.equal(reused.result.status, 'already-installed');
  assert.deepEqual(reused.result.engineering, {
    entry: { name, version: fixture.bundles['forge-engineering-bundle'].manifest.version },
    status: 'preserved-native',
    selected: true,
  });
  assert.deepEqual(readFileSync(receipt), historical, 'must not fabricate a receipt for native reinstall');

  // 2. Native remove of that native reinstall stays uninstalled on repeat setup with assets.
  fixture.plugin('remove', name);
  const afterUninstall = await runEmployeeInit(fixture, newer, ...preserve);
  assert.equal(afterUninstall.code, 0, JSON.stringify(afterUninstall.result));
  assert.deepEqual(afterUninstall.result.engineering, {
    entry: { name, version: fixture.bundles['forge-engineering-bundle'].manifest.version },
    status: 'preserved-uninstalled',
    selected: false,
  });
  assert.equal(Object.hasOwn(selected().dependencies, name), false);
});

test('real offline v1 installer preserves optional suite state and a named policy audit override through rollback and upgrade', options, async (t) => {
  const fixture = setup(t, { profile: heluoDesktop, installedBase: false, selectedBase: false, installed: [] });
  const { dir, root, profile, env } = fixture;
  const launcher = process.env.DSH_BIN ?? dsh;
  const materialize = (name, suite) => materializeDelivery(fixture, name, suite);
  const older = materialize('older-enterprise');
  const newer = materialize('forge-enterprise-bundle');
  const oldSuite = materialize('older-engineering', true);
  const newSuite = materialize('forge-engineering-bundle', true);
  let refuseNextDump = false;
  let injectAfterWrite = false;
  const exec = async (bin, args, options) => {
    const changesPackages = args[0] === 'plugin' && ['add', 'remove'].includes(args[3]);
    if (args.includes('--dump-config') && refuseNextDump) {
      refuseNextDump = false;
      return { code: 1, stdout: '', stderr: 'synthetic verification failure after native add' };
    }
    const result = spawnSync(bin, changesPackages ? [...args, '--offline', '--ignore-scripts'] : args, {
      env: options.env ?? env, cwd: root, encoding: 'utf8', timeout: 30_000, input: options.input,
    });
    if (result.status === 0 && changesPackages && injectAfterWrite) {
      injectAfterWrite = false;
      refuseNextDump = true;
    }
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const run = (release, suite, ...flags) => runInit({
    argv: ['--release', release, '--engineering', suite, '--profile', profile, '--json', ...flags], env, home: env.HOME, exec,
  });
  const assertReady = async () => verifyInstalledFoundation({ profile, dsh: launcher, env, exec, runtimePatch });
  const fresh = await run(older, oldSuite);
  assert.equal(fresh.result.status, 'installed', JSON.stringify(fresh.result));
  assert.equal(fresh.result.mounted, 'unknown');
  assert.equal((await run(older, oldSuite)).result.status, 'already-installed');
  await assertReady();

  const localFile = join(dir, 'cordis.patch.yml');
  // 旧覆盖层用文件路径写成员名；这条 name 守卫与实际成员行不匹配，宿主会跳过并告警。
  const oldGuard = '- id: heluo-gitee\n  name: "./node_modules/@heluo/forge-plugin-gitee/src/index.mjs"\n  config:\n    host: gitee.corp.example\n';
  writeFileSync(localFile, oldGuard);
  const guarded = await run(newer, newSuite, '--maintenance');
  assert.equal(guarded.result.error?.code, 'VERIFY_FAILED', JSON.stringify(guarded.result));
  assert.match(guarded.result.error.message, /不匹配的 name 守卫/u);
  assert.equal(readFileSync(localFile, 'utf8'), oldGuard);
  assert.equal(guarded.result.rollback?.status, 'restored');
  writeFileSync(localFile, '[]\n');
  await assertReady();

  const suiteName = '@heluo/forge-engineering-bundle';
  const profileFile = join(dir, 'package.json');
  const manifest = JSON.parse(readFileSync(profileFile));
  manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => name !== suiteName);
  writeFileSync(profileFile, JSON.stringify(manifest));
  const policyOverride = `# employee settings stay unchanged
- id: heluo-policy
  name: '@heluo/forge-core-policy'
  config:
    audit:
      sink: file
      keepDays: 17
`;
  writeFileSync(localFile, `${policyOverride}${observerPatch}`);
  const checkEffectiveAudit = () => {
    const row = fixture.dump().split(/\r?\n(?=- id: |# == )/u).find(item => /^- id: heluo-policy\r?\n/u.test(item));
    assert.match(row ?? '', /^ {4,}sink: file\r?$/mu);
    assert.match(row ?? '', /^ {4,}keepDays: 17\r?$/mu);
  };
  checkEffectiveAudit();
  const data = join(dir, 'user-fixture.txt');
  writeFileSync(data, 'employee fixture');
  const logs = join(env.DSH_HOME, 'logs');
  mkdirSync(logs, { recursive: true });
  const auditLog = join(logs, `forge-policy-${new Date().toISOString().slice(0, 10)}.jsonl`);
  writeFileSync(auditLog, '{"action":"fixture-existing-audit-entry"}\n', { flag: 'wx' });
  const userFiles = [localFile, data, auditLog];
  const userSnapshot = userFiles.map(path => readFileSync(path));
  const contents = () => [join(dir, INSTALL_RECORD_FILE), join(dir, ENGINEERING_INSTALL_RECORD_FILE), ...userFiles].map(path => readFileSync(path));
  const snapshot = contents();
  injectAfterWrite = true;
  const failed = await run(newer, newSuite, '--maintenance');
  assert.equal(failed.result.error?.code, 'VERIFY_FAILED');
  assert.equal(failed.result.rollback?.status, 'restored', JSON.stringify(failed.result));
  assert.deepEqual(JSON.parse(readFileSync(profileFile)), manifest);
  assert.deepEqual(contents(), snapshot);
  await assertReady();

  const upgraded = await run(newer, newSuite, '--maintenance');
  assert.equal(upgraded.result.status, 'installed', JSON.stringify(upgraded.result));
  assert.ok(!JSON.parse(readFileSync(profileFile)).dsh.profile.bundles.includes(suiteName));
  assert.equal(JSON.parse(readFileSync(join(dir, 'node_modules', suiteName, 'package.json'))).version, upgraded.result.entry.version);
  await assertReady();
  checkEffectiveAudit();
  const { before: cold } = fixture.boot();
  assert.equal(cold.base?.version, upgraded.result.entry.version);
  assert.equal(cold.policyRows, 1);
  assert.equal(cold.policyMounted, true);
  assert.deepEqual(cold.policyAudit, { sink: 'file', keepDays: 17 });
  assert.deepEqual(userFiles.map(path => readFileSync(path)), userSnapshot);
});
