import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { ENGINEERING_INSTALL_RECORD_FILE, INSTALL_RECORD_FILE, runInit, verifyInstalledFoundation } from '../scripts/init-enterprise-plugin.mjs';
import { NETWORK_ZONE_RECORD_FILE } from '../packages/forge-enterprise-bundle/src/network.mjs';
import { createRuntime } from '../services/forge-desktop/src/runtime.mjs';

import {
  dsh, options, runtimePatch, profileEnterpriseConfig, unifiedFile, setup,
} from './support/forge-enterprise-host-suite.mjs';
import { materializeDelivery } from './support/forge-enterprise-host-offline.mjs';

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
