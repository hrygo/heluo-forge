import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { ENGINEERING_INSTALL_RECORD_FILE, INSTALL_RECORD_FILE, runInit, verifyInstalledFoundation } from '../scripts/init-enterprise-plugin.mjs';

import { dsh, options, runtimePatch, observerPatch, setup } from './support/forge-enterprise-host-suite.mjs';
import { materializeDelivery } from './support/forge-enterprise-host-offline.mjs';

// The installer serves the desktop app only, so every fixture that hands the
// profile to it must use the one profile it accepts.
const heluoDesktop = 'heluo-desktop';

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
