import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { NETWORK_ZONE_RECORD_FILE } from '../packages/forge-enterprise-bundle/src/network.mjs';
import { createRuntime } from '../services/forge-desktop/src/runtime.mjs';

import {
  pipelinePackages, childIds, dsh, fileIam, namedRow, options, profileEnterpriseConfig, runtimePatch, setup, unifiedFile,
} from './support/forge-enterprise-host-suite.mjs';

test('strict native Host verification fails rather than skipping a wrong DSH executable', () => {
  const env = { ...process.env, DSH_BIN: process.execPath };
  // Invoke an independent runner rather than inheriting the outer test worker.
  delete env.NODE_TEST_CONTEXT;
  const run = (required) => spawnSync(process.execPath, [
    '--test', '--test-reporter=tap', '--test-name-pattern=with no base package$', fileURLToPath(import.meta.url),
  ], { encoding: 'utf8', timeout: 15_000, env: { ...env, DSH_HOST_PROBE_REQUIRED: required } });
  const optional = run('0');
  assert.ifError(optional.error);
  assert.equal(optional.status, 0, optional.stdout);
  assert.match(optional.stdout, /# SKIP requires DSH_BIN/u);
  const required = run('1');
  assert.ifError(required.error);
  assert.equal(required.status, 1, required.stdout);
  assert.match(required.stdout, /required Forge Host probes must run with the locked DSH version/u);
});

test('enterprise images reach the mock gateway via the locked DSH adapter and attachment store', options, () => {
  const probe = fileURLToPath(new URL('../scripts/probe/run-iam-managed-models-probe.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [probe], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_BIN: dsh, DSH_TELEMETRY_MODE: 'DISABLED' },
    encoding: 'utf8', timeout: 30_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.imagePosts, 4);
  assert.equal(summary.longScreenshot?.decodable, true);
  assert.equal(summary.longScreenshot?.height, 2000);
});

for (const [label, settings] of [
  ['no base package', { installedBase: false, selectedBase: false }],
  ['base installed but not selected', { selectedBase: false }],
  ['base assembled for a different peer version', { oldBase: true }],
  ['base selected but IAM disabled', { disabledIam: true }],
]) {
  test(`native Host suppresses downstream rows and Client paths with ${label}`, options, (t) => {
    const { before } = setup(t, settings).boot();
    assert.equal(before.policyRows, settings.installedBase === false || settings.selectedBase === false ? 0 : 1);
    assert.deepEqual(before.clients.filter((name) => pipelinePackages.includes(name)), []);
    assert.deepEqual(before.rows.filter(({ id }) => childIds.includes(id)), []);
    assert.equal(Boolean(before.base), settings.oldBase === true, 'a different healthy base still waits for matching downstream peers');
  });
}
test('native Host publishes the installer network zone record in the network field of the one base object', options, (t) => {
  const fx = setup(t);
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  const objectKeys = ['contractVersion', 'deps', 'network', 'packageName', 'profile', 'version'];
  const absent = fx.boot().before;
  assert.equal(absent.base.contractVersion, 1);
  assert.deepEqual(Object.keys(absent.base).sort(), objectKeys, 'identity fields, network zone, and deps, nothing else');
  assert.deepEqual(absent.base.network, { zone: null, source: 'none', entries: null, entry: null });
  // 安装器写出的记录原样公布，底座不改写、不补默认入口；entry 是记录的那个区域的入口。
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'office', entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const office = fx.boot().before;
  assert.deepEqual(office.base.network, { zone: 'office', source: 'install', entries, entry: entries.office });
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'lab', entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  assert.deepEqual(fx.boot().before.base.network, { zone: null, source: 'invalid', entries: null, entry: null });
});


for (const [label, settings] of [
  ['announces URL without requiring IAM login', {}],
  ['withholds URL without a mounted base', { disabledIam: true }],
  ['reads a BOM-marked gateway change and retries after invalid JSON', { basePatch: namedRow, profile: 'heluo-desktop' }],
]) {
  test(`managed desktop startup ${label}`, options, async (t) => {
    const fixture = setup(t, { installed: [], hostProbe: false, ...settings });
    const runtime = createRuntime({
      beforeStart: async () => ({ foundation: true }),
      spawn: (foundation) => {
        const child = spawn(dsh, ['--profile', fixture.profile, ...(foundation ? ['--patch', runtimePatch] : []), '--host', '127.0.0.1', '--port', '0', '--no-open'], {
          env: fixture.env, cwd: fixture.root, stdio: ['ignore', 'pipe', 'pipe'],
        });
        return {
          kill: (signal) => child.kill(signal),
          exited: new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal }))),
          output: child.stdout, errors: child.stderr,
        };
      },
    });
    try {
      if (settings.disabledIam) {
        await assert.rejects(runtime.start(), { code: 'WORKSPACE_FOUNDATION_UNVERIFIED' });
        assert.equal(runtime.snapshot().origin, null);
      } else {
        if (settings.basePatch) {
          const file = join(fixture.dir, profileEnterpriseConfig);
          writeFileSync(file, '\uFEFF{');
          await assert.rejects(runtime.start(), {
            code: 'WORKSPACE_FOUNDATION_UNVERIFIED', details: { reason: 'profile_config_invalid' },
          });
          assert.equal(runtime.snapshot().origin, null);
          const iam = { ...fileIam, defaultProvider: 'enterprise', managedModels: { baseURL: 'https://new-gateway.corp.example/v1' } };
          writeFileSync(file, '\uFEFF' + unifiedFile({ iam }).replaceAll('\n', '\r\n'));
        }
        assert.match((await runtime.start()).origin, /^http:\/\/127\.0\.0\.1:\d+$/u);
      }
    } finally {
      await runtime.stop();
    }
  });
}
