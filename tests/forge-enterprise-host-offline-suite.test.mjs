import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { ENGINEERING_INSTALL_RECORD_FILE, SUITE_MEMBER_LINKS, verifyInstalledFoundation } from '../scripts/init-enterprise-plugin.mjs';

import { dsh, options, runtimePatch, setup } from './support/forge-enterprise-host-suite.mjs';
import { materializeDelivery, runEmployeeInit } from './support/forge-enterprise-host-offline.mjs';

// The installer serves the desktop app only, so every fixture that hands the
// profile to it must use the one profile it accepts.
const heluoDesktop = 'heluo-desktop';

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
