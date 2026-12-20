import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { readDshVersion } from '../scripts/lib/dsh-version.mjs';
import {
  DSH_PROBE_CACHE_MODES,
  DSH_PROBE_MODES,
  L1_TEST_CONCURRENCY,
  L1_TEST_FILES,
  L2_PROFILES,
  parseDshProbeArgs,
  runDshProbeSuite,
} from '../scripts/ci/run-dsh-probe-suite.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const script = fileURLToPath(new URL('../scripts/ci/run-dsh-probe-suite.mjs', import.meta.url));
const dshVersion = readDshVersion(repoRoot);
const pnpmVersion = JSON.parse(readFileSync(join(repoRoot, 'services/forge-desktop/runtime-lock.json'), 'utf8')).pnpm.version;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-probe-suite-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function commandName(command) {
  return basename(command).replace(/\.cmd$/u, '');
}

function createRunner({ calls = [], cacheVerifyFails = false, installFailures = 0, l1Fails = false, bundlePrepFails = false, firstInstallProbe } = {}) {
  let remainingInstallFailures = installFailures;
  return (spec) => {
    calls.push(spec);
    const name = commandName(spec.command);
    if (name === 'npm') {
      if (spec.args[0] === 'cache') return { status: cacheVerifyFails ? 1 : 0, stdout: '', stderr: '' };
      if (spec.args[0] === 'install') {
        const prefixIndex = spec.args.indexOf('--prefix');
        const prefix = spec.args[prefixIndex + 1];
        if (firstInstallProbe && !firstInstallProbe.prefix) firstInstallProbe.prefix = prefix;
        if (remainingInstallFailures > 0) {
          remainingInstallFailures -= 1;
          writeFileSync(join(prefix, 'partial-install'), 'incomplete\n');
          return { status: 1, stdout: '', stderr: 'simulated install failure' };
        }
        return { status: 0, stdout: '', stderr: '' };
      }
    }
    if (name === 'pnpm') return { status: 0, stdout: `${pnpmVersion}\n`, stderr: '' };
    if (name === 'dsh') return { status: 0, stdout: `${dshVersion}\n`, stderr: '' };
    if (spec.command === process.execPath) {
      if (bundlePrepFails && spec.args[0] === 'scripts/ci/prepare-host-test-bundles.mjs') {
        return { status: 1, stdout: '', stderr: 'simulated bundle preparation failure' };
      }
      if (l1Fails && spec.args.includes('tests/host-probe.test.mjs')) {
        return { status: 1, stdout: '', stderr: 'simulated L1 failure' };
      }
      return { status: 0, stdout: '', stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
}

function run(repo, options, runner, logs = []) {
  return runDshProbeSuite({
    root: repoRoot,
    env: {
      ...process.env,
      RUNNER_TEMP: repo,
      GITHUB_STEP_SUMMARY: join(repo, 'summary.md'),
    },
    run: runner,
    log: (line) => logs.push(line),
    ...options,
  });
}

test('probe arguments and enums are closed', () => {
  assert.deepEqual([...DSH_PROBE_MODES], ['contract', 'rehearsal']);
  assert.deepEqual([...DSH_PROBE_CACHE_MODES], ['on', 'off']);
  assert.equal(L1_TEST_CONCURRENCY, 6, 'L1 must stay below the oversubscribed eight-file concurrency');
  assert.deepEqual(parseDshProbeArgs(['--mode=contract', '--cache=off']), { mode: 'contract', cache: 'off' });
  assert.deepEqual(parseDshProbeArgs(['--mode', 'rehearsal', '--cache', 'on']), { mode: 'rehearsal', cache: 'on' });
  for (const argv of [
    [],
    ['--mode=invalid', '--cache=off'],
    ['--mode=contract', '--cache=maybe'],
    ['--mode=contract', '--mode=rehearsal', '--cache=off'],
    ['--mode=contract', '--cache=off', '--unknown'],
  ]) {
    assert.throws(() => parseDshProbeArgs(argv), undefined, argv.join(' '));
  }
  const cli = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.notEqual(cli.status, 0);
  assert.match(cli.stderr, /mode must be one of contract, rehearsal/u);
});

test('contract mode runs one uncached install, verifies exact versions, runs L1 and removes its isolated directory', (t) => {
  const root = fixture(t);
  const calls = [];
  const logs = [];
  const result = run(root, { mode: 'contract', cache: 'off' }, createRunner({ calls }), logs);
  const install = calls.find((call) => commandName(call.command) === 'npm' && call.args[0] === 'install');
  assert.ok(install);
  const probeDir = install.args[install.args.indexOf('--prefix') + 1];
  const cacheDir = install.args[install.args.indexOf('--cache') + 1];
  assert.ok(cacheDir.startsWith(probeDir));
  assert.equal(existsSync(probeDir), false, 'probe directory must be cleaned after success');
  assert.equal(existsSync(cacheDir), false, 'ephemeral cache must be removed with the probe directory');
  assert.equal(result.mode, 'contract');
  assert.equal(result.cache, 'off');
  assert.equal(result.cacheHit, false);
  assert.equal(result.cacheIntegrity, 'ephemeral');

  const l1 = calls.find((call) => call.command === process.execPath && call.args[0] === '--test');
  assert.deepEqual(l1.args, ['--test', `--test-concurrency=${L1_TEST_CONCURRENCY}`, ...L1_TEST_FILES]);
  assert.equal(l1.env.DSH_HOST_PROBE_REQUIRED, '1');
  assert.ok(l1.env.DSH_HOST_TEST_BUNDLES_DIR.startsWith(join(probeDir, 'host-test-bundles')));
  const prepare = calls.find((call) => call.command === process.execPath && call.args[0] === 'scripts/ci/prepare-host-test-bundles.mjs');
  assert.ok(prepare, 'test bundles must be prepared once before the per-file test workers start');
  assert.equal(prepare.args[1], l1.env.DSH_HOST_TEST_BUNDLES_DIR);
  assert.ok(!calls.some((call) => call.env?.DSH_INSTALL_REHEARSAL === '1'), 'contract mode must not run L2');
  assert.ok(logs.some((line) => line.includes('[dsh-probe timing] L1 contract probes:')));
  assert.ok(logs.some((line) => line.includes('L2 install rehearsals skipped')));
  assert.match(readFileSync(join(root, 'summary.md'), 'utf8'), /\| mode \| `contract` \|/u);
});

test('rehearsal mode verifies a cache hit, then runs L1 and L2 web/sdk in order', (t) => {
  const root = fixture(t);
  const cacheDir = join(root, 'dsh-npm-cache');
  mkdirSync(cacheDir);
  writeFileSync(join(cacheDir, 'marker'), 'verified content\n');
  const calls = [];
  const result = run(root, { mode: 'rehearsal', cache: 'on', cacheHit: true }, createRunner({ calls }));
  const npmCalls = calls.filter((call) => commandName(call.command) === 'npm');
  assert.deepEqual(npmCalls[0].args, ['cache', 'verify', '--cache', cacheDir]);
  const install = npmCalls[1];
  assert.ok(install.args.includes('--prefer-offline'));
  assert.equal(existsSync(join(cacheDir, 'marker')), true, 'a verified cache is not discarded');

  const nodeCalls = calls.filter((call) => call.command === process.execPath && call.args[0] === '--test');
  assert.deepEqual(nodeCalls[0].args, ['--test', `--test-concurrency=${L1_TEST_CONCURRENCY}`, ...L1_TEST_FILES]);
  assert.deepEqual(nodeCalls.slice(1).map((call) => call.env.DSH_HOST_PROBE_PROFILE), [...L2_PROFILES]);
  assert.ok(nodeCalls.slice(1).every((call) => call.args[0] === '--test' && call.args[1] === 'tests/bundle-install-rehearsal.test.mjs'));
  assert.equal(result.cacheIntegrity, 'verified');
  assert.equal(result.cacheRebuildReason, null);
  assert.ok(result.timings.some(({ label }) => label === 'L2 web rehearsal'));
  assert.ok(result.timings.some(({ label }) => label === 'L2 sdk rehearsal'));
});

test('a failed cache verification is discarded before an online install', (t) => {
  const root = fixture(t);
  const cacheDir = join(root, 'dsh-npm-cache');
  mkdirSync(cacheDir);
  writeFileSync(join(cacheDir, 'corrupt'), 'bad\n');
  let markerSeenByInstall = true;
  const calls = [];
  const baseRunner = createRunner({ calls, cacheVerifyFails: true });
  const runner = (spec) => {
    if (commandName(spec.command) === 'npm' && spec.args[0] === 'install') {
      markerSeenByInstall = existsSync(join(cacheDir, 'corrupt'));
    }
    return baseRunner(spec);
  };
  const result = run(root, { mode: 'contract', cache: 'on', cacheHit: true }, runner);
  assert.equal(markerSeenByInstall, false, 'the corrupt cache must be removed before install');
  const install = calls.find((call) => commandName(call.command) === 'npm' && call.args[0] === 'install');
  assert.ok(!install.args.includes('--prefer-offline'));
  assert.equal(result.cacheIntegrity, 'rebuilt');
  assert.equal(result.cacheRebuildReason, 'verification_failed');
});

test('an install failure after a cache hit retries once after removing the partial install and cache', (t) => {
  const root = fixture(t);
  const cacheDir = join(root, 'dsh-npm-cache');
  mkdirSync(cacheDir);
  const calls = [];
  const firstInstall = {};
  let partialSurvived = true;
  let installCalls = 0;
  const baseRunner = createRunner({ calls, installFailures: 1, firstInstallProbe: firstInstall });
  const runner = (spec) => {
    if (commandName(spec.command) === 'npm' && spec.args[0] === 'install') {
      installCalls += 1;
      if (installCalls === 2) partialSurvived = existsSync(join(firstInstall.prefix, 'partial-install'));
    }
    return baseRunner(spec);
  };
  const result = run(root, { mode: 'contract', cache: 'on', cacheHit: true }, runner);
  const installs = calls.filter((call) => commandName(call.command) === 'npm' && call.args[0] === 'install');
  assert.equal(installs.length, 2);
  assert.equal(partialSurvived, false, 'the partial probe directory must be reset before retry');
  assert.ok(!installs[1].args.includes('--prefer-offline'));
  assert.equal(result.cacheIntegrity, 'rebuilt');
  assert.equal(result.cacheRebuildReason, 'install_failed_after_cache_hit');
});

test('install failures outside a verified cache hit propagate and still clean the probe directory', (t) => {
  const root = fixture(t);
  const calls = [];
  const firstInstall = {};
  assert.throws(
    () => run(root, { mode: 'contract', cache: 'on', cacheHit: false }, createRunner({ calls, installFailures: 1, firstInstallProbe: firstInstall })),
    /install\+verify exited with status 1/u,
  );
  assert.equal(calls.filter((call) => commandName(call.command) === 'npm' && call.args[0] === 'install').length, 1);
  assert.equal(existsSync(firstInstall.prefix), false);
});

test('bundle preparation failure stops L1 and removes the isolated probe directory', (t) => {
  const root = fixture(t);
  const calls = [];
  const firstInstall = {};
  assert.throws(
    () => run(root, { mode: 'contract', cache: 'off' }, createRunner({ calls, bundlePrepFails: true, firstInstallProbe: firstInstall })),
    /prepare host test bundles exited with status 1/u,
  );
  assert.ok(!calls.some((call) => call.args.includes('--test')), 'a failed preparation must not start per-file workers');
  assert.equal(existsSync(firstInstall.prefix), false);
});

test('L1 failure stops L2 and removes the isolated probe directory', (t) => {
  const root = fixture(t);
  const calls = [];
  const firstInstall = {};
  assert.throws(
    () => run(root, { mode: 'rehearsal', cache: 'off' }, createRunner({ calls, l1Fails: true, firstInstallProbe: firstInstall })),
    /L1 contract probes exited with status 1/u,
  );
  assert.ok(!calls.some((call) => call.env?.DSH_INSTALL_REHEARSAL === '1'));
  assert.equal(existsSync(firstInstall.prefix), false);
});
