import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  DesktopRuntimeArtifactError,
  parseArguments as parseRuntimeArguments,
  prepareDesktopRuntime,
  runtimeArtifactNames,
  runtimeLockProblems,
  runCli as runRuntimeCli,
  verifyRuntimeDirectory,
} from '../scripts/prepare-desktop-runtime.mjs';
import { installReleaseToolchain, parseArguments as parseToolchainArguments } from '../scripts/ci/install-release-toolchain.mjs';
import { parsePulsarArguments, verifyPreparedPulsarSdk } from '../scripts/prepare-pulsar-sdk.mjs';
import { PulsarSdkError } from '../scripts/lib/pulsar-sdk.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const temp = (t, prefix = 'forge-desktop-runtime-') => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const refused = (code) => (error) => error instanceof DesktopRuntimeArtifactError && error.code === code;

function lockFixture(dshBytes = Buffer.from('locked dsh fixture'), pnpmBytes = Buffer.from('locked pnpm fixture')) {
  return {
    schema: 'heluo-desktop-runtime-lock/1',
    dsh: { version: '0.3.0-rc.2', bytes: dshBytes.length, sha256: sha256(dshBytes) },
    pnpm: { version: '11.28.5', bytes: pnpmBytes.length, sha256: sha256(pnpmBytes) },
  };
}

function writeArtifacts(directory, lock, { dshBytes = Buffer.from('locked dsh fixture'), pnpmBytes = Buffer.from('locked pnpm fixture') } = {}) {
  mkdirSync(directory, { recursive: true });
  const names = runtimeArtifactNames(lock);
  writeFileSync(join(directory, names.dsh), dshBytes);
  writeFileSync(join(directory, names.pnpm), pnpmBytes);
  return names;
}

test('runtime lock validation rejects incomplete or malformed DSH/pnpm entries', () => {
  const real = JSON.parse(readFileSync(new URL('../services/forge-desktop/runtime-lock.json', import.meta.url), 'utf8'));
  assert.deepEqual(runtimeLockProblems(real), []);

  const broken = structuredClone(real);
  broken.schema = 'other';
  broken.dsh.sha256 = 'abc';
  broken.pnpm.bytes = 0;
  const problems = runtimeLockProblems(broken);
  assert.ok(problems.some((problem) => /schema/u.test(problem)));
  assert.ok(problems.some((problem) => /dsh\.sha256/u.test(problem)));
  assert.ok(problems.some((problem) => /pnpm\.bytes/u.test(problem)));
});

test('runtime artifact verification accepts only the exact verified pair and reports each corruption', (t) => {
  const root = temp(t);
  const lock = lockFixture();
  const names = writeArtifacts(root, lock);
  const verified = verifyRuntimeDirectory(root, lock);
  assert.deepEqual(verified.artifacts.dsh.name, names.dsh);
  assert.deepEqual(verified.artifacts.pnpm.name, names.pnpm);
  assert.equal(verified.artifacts.dsh.path, join(root, names.dsh));
  assert.equal(verified.bytes, lock.dsh.bytes + lock.pnpm.bytes);

  writeFileSync(join(root, 'unexpected.tgz'), 'extra');
  assert.throws(() => verifyRuntimeDirectory(root, lock), refused('RUNTIME_ARTIFACT_LAYOUT_INVALID'));
  rmSync(join(root, 'unexpected.tgz'));

  const dshPath = join(root, names.dsh);
  const original = readFileSync(dshPath);
  const changed = Buffer.from(original);
  changed[0] ^= 0xff;
  writeFileSync(dshPath, changed);
  assert.throws(() => verifyRuntimeDirectory(root, lock), refused('RUNTIME_ARTIFACT_DIGEST_MISMATCH'));

  writeFileSync(dshPath, original.subarray(1));
  assert.throws(() => verifyRuntimeDirectory(root, lock), refused('RUNTIME_ARTIFACT_BYTES_MISMATCH'));

  rmSync(dshPath);
  assert.throws(() => verifyRuntimeDirectory(root, lock), refused('RUNTIME_ARTIFACT_LAYOUT_INVALID'));
});

test('prepareDesktopRuntime packs twice into private staging, verifies both archives, and publishes only on success', (t) => {
  const root = temp(t);
  const lock = lockFixture();
  const lockPath = join(root, 'runtime-lock.json');
  writeFileSync(lockPath, JSON.stringify(lock));
  const output = join(root, 'prepared');
  const packed = [];
  const result = prepareDesktopRuntime({
    output,
    lockPath,
    pack(spec, destination) {
      packed.push(spec);
      const names = runtimeArtifactNames(lock);
      if (spec.startsWith('@deepseek-ai/dsh@')) writeFileSync(join(destination, names.dsh), Buffer.from('locked dsh fixture'));
      else writeFileSync(join(destination, names.pnpm), Buffer.from('locked pnpm fixture'));
    },
    clock: (() => {
      let value = 10;
      return () => (value += 25);
    })(),
  });
  assert.deepEqual(packed, ['@deepseek-ai/dsh@0.3.0-rc.2', 'pnpm@11.28.5']);
  assert.equal(result.mode, 'prepare');
  assert.equal(result.directory, output);
  assert.equal(result.artifacts.dsh.path, join(output, runtimeArtifactNames(lock).dsh));
  assert.equal(result.artifacts.pnpm.path, join(output, runtimeArtifactNames(lock).pnpm));
  assert.equal(result.elapsedMs, 25);
  assert.equal(existsSync(output), true);

  const badOutput = join(root, 'bad');
  assert.throws(() => prepareDesktopRuntime({
    output: badOutput,
    lockPath,
    pack(spec, destination) {
      const names = runtimeArtifactNames(lock);
      if (spec.startsWith('@deepseek-ai/dsh@')) writeFileSync(join(destination, names.dsh), Buffer.from('tampered dsh fixture'));
      else writeFileSync(join(destination, names.pnpm), Buffer.from('locked pnpm fixture'));
    },
  }), refused('RUNTIME_ARTIFACT_BYTES_MISMATCH'));
  assert.equal(existsSync(badOutput), false);
  assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('.desktop-runtime-')), []);
});

test('runtime CLI verifies an artifact directory and writes the resolved paths for downstream jobs', (t) => {
  const root = temp(t);
  const lock = lockFixture();
  const lockPath = join(root, 'runtime-lock.json');
  writeFileSync(lockPath, JSON.stringify(lock));
  const artifacts = join(root, 'artifacts');
  const names = writeArtifacts(artifacts, lock);
  const envPath = join(root, 'github.env');
  const summaryPath = join(root, 'summary.md');

  const result = runRuntimeCli([
    '--verify', artifacts,
    '--lock', lockPath,
    '--github-env', envPath,
    '--github-summary', summaryPath,
  ]);
  assert.equal(result.mode, 'verify');
  assert.equal(readFileSync(envPath, 'utf8'), `DSH_TGZ=${join(artifacts, names.dsh)}\nPNPM_TGZ=${join(artifacts, names.pnpm)}\n`);
  const summary = readFileSync(summaryPath, 'utf8');
  assert.match(summary, /transport: workflow-artifact/u);
  assert.match(summary, /verification: re-verified/u);
  assert.match(summary, /elapsed-ms: \d+/u);

  assert.throws(() => parseRuntimeArguments([]), refused('BAD_ARGUMENT'));
  assert.throws(() => parseRuntimeArguments(['--output', 'a', '--verify', 'b']), refused('BAD_ARGUMENT'));
});

test('release toolchain accepts a verified pnpm cache and records cache-hit and verification in the summary', (t) => {
  const root = temp(t, 'forge-release-toolchain-');
  const store = join(root, 'store');
  const summaryPath = join(root, 'summary.md');
  const calls = [];
  const result = installReleaseToolchain({
    storeDir: store,
    cwd: root,
    nodeModules: join(root, 'node_modules'),
    cacheHit: 'true',
    summaryPath,
    run(args) {
      calls.push(args);
    },
    clock: (() => {
      const values = [100, 1250];
      return () => values.shift();
    })(),
  });
  assert.deepEqual(calls, [
    ['install', '--frozen-lockfile', '--verify-store-integrity', '--offline', '--frozen-store', '--store-dir', store],
    ['store', 'status', '--store-dir', store],
  ]);
  assert.deepEqual(result, { cacheHit: true, verification: 'passed', rebuilt: false, rebuildReason: 'none', elapsedMs: 1150 });
  const summary = readFileSync(summaryPath, 'utf8');
  assert.match(summary, /- cache-hit: true/u);
  assert.match(summary, /- verification: passed/u);
  assert.match(summary, /- rebuilt: false/u);
  assert.match(summary, /- elapsed-ms: 1150/u);
});

test('a corrupt restored pnpm store is deleted with node_modules and rebuilt from the registry', (t) => {
  const root = temp(t, 'forge-release-toolchain-');
  const store = join(root, 'store');
  const modules = join(root, 'node_modules');
  mkdirSync(store, { recursive: true });
  mkdirSync(modules, { recursive: true });
  writeFileSync(join(store, 'broken'), 'broken');
  writeFileSync(join(modules, 'partial'), 'partial');
  const calls = [];
  let sawCleanBeforeRebuild = false;
  const result = installReleaseToolchain({
    storeDir: store,
    cwd: root,
    nodeModules: modules,
    cacheHit: true,
    summaryPath: '',
    run(args) {
      calls.push(args);
      if (args.includes('--offline')) throw new Error('corrupt store');
      if (args[0] === 'install') sawCleanBeforeRebuild = !existsSync(store) && !existsSync(modules);
    },
  });
  assert.equal(sawCleanBeforeRebuild, true);
  assert.deepEqual(calls, [
    ['install', '--frozen-lockfile', '--verify-store-integrity', '--offline', '--frozen-store', '--store-dir', store],
    ['install', '--frozen-lockfile', '--verify-store-integrity', '--store-dir', store],
    ['store', 'status', '--store-dir', store],
  ]);
  assert.equal(result.verification, 'failed');
  assert.equal(result.rebuilt, true);
  assert.equal(result.rebuildReason, 'offline verification failed');
});

test('a pnpm cache miss builds the store online and reports the reason', (t) => {
  const root = temp(t, 'forge-release-toolchain-');
  const store = join(root, 'store');
  const summaryPath = join(root, 'summary.md');
  const calls = [];
  const result = installReleaseToolchain({
    storeDir: store,
    cwd: root,
    nodeModules: join(root, 'node_modules'),
    cacheHit: false,
    summaryPath,
    run(args) {
      calls.push(args);
    },
  });
  assert.deepEqual(calls, [
    ['install', '--frozen-lockfile', '--verify-store-integrity', '--store-dir', store],
    ['store', 'status', '--store-dir', store],
  ]);
  assert.equal(result.verification, 'not-restored');
  assert.equal(result.rebuilt, true);
  assert.equal(result.rebuildReason, 'cache miss');
  const summary = readFileSync(summaryPath, 'utf8');
  assert.match(summary, /- cache-hit: false/u);
  assert.match(summary, /- rebuild-reason: cache miss/u);
  assert.deepEqual(parseToolchainArguments(['--store-dir', store, '--cwd', root]).storeDir, store);
  assert.throws(() => parseToolchainArguments([]), /--store-dir is required/u);
});

test('Pulsar verify CLI parses only an explicit target and delegates to full SDK verification', (t) => {
  assert.deepEqual(parsePulsarArguments(['--verify', 'win-x64', 'sdk']), { mode: 'verify', target: 'win-x64', directory: 'sdk' });
  assert.deepEqual(parsePulsarArguments(['linux-arm64', 'sdk']), { mode: 'prepare', target: 'linux-arm64', directory: 'sdk' });
  assert.throws(() => parsePulsarArguments(['--verify', 'win-x64']), /Usage:/u);
  const missing = join(temp(t), 'missing-sdk');
  assert.throws(() => verifyPreparedPulsarSdk('win-x64', missing), (error) => error instanceof PulsarSdkError && /not found/u.test(error.message));
});
