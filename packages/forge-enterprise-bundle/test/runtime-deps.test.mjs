import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  RUNTIME_DEPS_API_PREFIX,
  USER_SETTINGS_FILE,
  buildPnpmEnv,
  createPnpmRunner,
  createRuntimeDepsHandler,
  createRuntimeDepsManager,
  ensureProcessHeluoForgeCliPath,
  ensureProcessRuntimeDepsPath,
  heluoForgeCliBinDir,
  mergeRuntimeDepSpecs,
  readUserSettings,
  resolveDep,
  runtimeDepsBinDir,
  syncExportedBins,
  withRuntimeDepsPath,
  writeUserPreference,
} from '../src/runtime-deps/index.mjs';

function makeTempDir(t, prefix = 'forge-runtime-deps-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function installFakePackage(rootDir, packageName, manifest, files = {}) {
  const pkgDir = join(rootDir, 'node_modules', ...packageName.split('/'));
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: packageName, ...manifest }, null, 2));
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(pkgDir, relPath);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  }
  return pkgDir;
}

function mockRes() {
  let statusCode = 200;
  const headers = {};
  let body = '';
  return {
    set statusCode(code) { statusCode = code; },
    get statusCode() { return statusCode; },
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(chunk = '') { body += String(chunk); },
    json() { return JSON.parse(body); },
    headers,
  };
}

test('config layering: L3 > L2 > L1, per-zone selection, and strict installCommand rejection in L3', (t) => {
  const rootDir = makeTempDir(t);
  const enterpriseConfig = {
    'devops-cli': {
      packages: { dev: '@example-tools/dop', office: '@example-tools/dop-office' },
      registry: 'https://should-be-ignored.example',
      installCommand: 'custom-reserved-cmd',
    },
    'custom-sdk': {
      kind: 'sdk',
      package: '@example-tools/sdk',
      autoUpdate: false,
    },
  };

  // L3 strictly rejects installCommand and unknown keys
  const rejected = writeUserPreference(rootDir, 'devops-cli', { installCommand: 'rm -rf /' });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'INSTALL_COMMAND_FORBIDDEN');

  const unknown = writeUserPreference(rootDir, 'devops-cli', { registry: 'https://evil.example' });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'UNKNOWN_PREFERENCE_KEY');

  // L3 rejects binPath (tools always rely on runtime-deps) and accepts autoUpdate only
  const rejectedBinPath = writeUserPreference(rootDir, 'devops-cli', { binPath: '/custom/dop' });
  assert.equal(rejectedBinPath.ok, false);
  assert.equal(rejectedBinPath.code, 'UNKNOWN_PREFERENCE_KEY');

  const saved = writeUserPreference(rootDir, 'devops-cli', { autoUpdate: false });
  assert.equal(saved.ok, true);

  // Even if user-settings.json on disk is manually tampered with installCommand or binPath, reader strips them
  writeFileSync(
    join(rootDir, USER_SETTINGS_FILE),
    JSON.stringify({ 'devops-cli': { binPath: '/custom/dop', autoUpdate: false, installCommand: 'evil' } }),
  );
  const settings = readUserSettings(rootDir);
  assert.deepEqual(settings['devops-cli'], { autoUpdate: false });
  assert.equal(Object.hasOwn(settings['devops-cli'], 'installCommand'), false);
  assert.equal(Object.hasOwn(settings['devops-cli'], 'binPath'), false);

  const officeSpecs = mergeRuntimeDepSpecs({ enterpriseConfig, zone: 'office', userSettings: settings });
  assert.equal(officeSpecs['devops-cli'].packageName, '@example-tools/dop-office');
  assert.equal(officeSpecs['devops-cli'].binPath, null);
  assert.equal(officeSpecs['devops-cli'].autoUpdate, false);
  assert.equal(officeSpecs['devops-cli'].hasInstallCommand, true);
  assert.equal(officeSpecs['custom-sdk'].kind, 'sdk');
  assert.equal(officeSpecs['custom-sdk'].packageName, '@example-tools/sdk');

  const devSpecs = mergeRuntimeDepSpecs({ enterpriseConfig, zone: 'dev', userSettings: {} });
  assert.equal(devSpecs['devops-cli'].packageName, '@example-tools/dop');
  assert.equal(devSpecs['devops-cli'].autoUpdate, true);
  assert.equal(devSpecs['iam-cli'].kind, 'cli');
  assert.equal(devSpecs['iam-cli'].bin, 'iam');
  assert.equal(devSpecs['iam-cli'].packageName, null);

  // Zone-grouped flat mapping (produced by common.runtimeDependencies.{dev,office}.packages)
  const zoneGrouped = mergeRuntimeDepSpecs({
    enterpriseConfig: {
      dev: { 'devops-cli': '@org-cli/dop', 'gitee-cli': '@org-cli/gh', 'iam-cli': '@org-cli/iam' },
      office: { 'devops-cli': '@org-cli/dop-oa' },
    },
    zone: 'dev',
  });
  assert.equal(zoneGrouped['devops-cli'].packageName, '@org-cli/dop');
  assert.equal(zoneGrouped['gitee-cli'].packageName, '@org-cli/gh');
  assert.equal(zoneGrouped['iam-cli'].packageName, '@org-cli/iam');

  // Issue #1229 zones.<zone>.overrides shape
  const zonesOverrides = mergeRuntimeDepSpecs({
    enterpriseConfig: {
      zones: {
        office: {
          overrides: {
            'devops-cli': { package: '@org-cli/dop-oa' },
            'iam-cli': '@org-cli/iam-oa',
          },
        },
      },
    },
    zone: 'office',
  });
  assert.equal(zonesOverrides['devops-cli'].packageName, '@org-cli/dop-oa');
  assert.equal(zonesOverrides['iam-cli'].packageName, '@org-cli/iam-oa');
  assert.equal(zonesOverrides['gitee-cli'].packageName, null);
});

test('resolver: reads package.json directly (no .bin reliance) for cli, win32 .exe, sdk, asset, and user override', (t) => {
  const rootDir = makeTempDir(t);

  // CLI package without node_modules/.bin
  installFakePackage(rootDir, '@example-tools/dop', {
    version: '1.2.3',
    bin: { dop: 'bin/dop' },
  }, {
    'bin/dop': '#!/usr/bin/env node\n',
    'bin/dop.exe': 'MZ',
  });
  assert.equal(existsSync(join(rootDir, 'node_modules', '.bin')), false);

  const posixRes = resolveDep({ id: 'devops-cli', kind: 'cli', bin: 'dop', packageName: '@example-tools/dop' }, {
    rootDir,
    platform: 'darwin',
  });
  assert.equal(posixRes.ready, true);
  assert.equal(posixRes.source, 'runtime-deps');
  assert.equal(posixRes.version, '1.2.3');
  assert.equal(posixRes.binPath, join(rootDir, 'node_modules', '@example-tools', 'dop', 'bin', 'dop'));

  const winRes = resolveDep({ id: 'devops-cli', kind: 'cli', bin: 'dop', packageName: '@example-tools/dop' }, {
    rootDir,
    platform: 'win32',
  });
  assert.equal(winRes.ready, true);
  assert.equal(winRes.binPath, join(rootDir, 'node_modules', '@example-tools', 'dop', 'bin', 'dop.exe'));

  // SDK package
  installFakePackage(rootDir, '@example-tools/sdk', {
    version: '2.0.0',
    exports: { '.': { import: './dist/index.mjs' } },
  }, {
    'dist/index.mjs': 'export const ok = true;\n',
  });
  const sdkRes = resolveDep({ id: 'my-sdk', kind: 'sdk', packageName: '@example-tools/sdk' }, { rootDir });
  assert.equal(sdkRes.ready, true);
  assert.equal(sdkRes.binPath, null);
  assert.equal(sdkRes.entryPath, join(rootDir, 'node_modules', '@example-tools', 'sdk', 'dist', 'index.mjs'));

  // Asset package
  const assetDir = installFakePackage(rootDir, '@example-tools/templates', { version: '0.5.0' }, { 'a.txt': 'hi' });
  const assetRes = resolveDep({ id: 'my-asset', kind: 'asset', packageName: '@example-tools/templates' }, { rootDir });
  assert.equal(assetRes.ready, true);
  assert.equal(assetRes.packageDir, assetDir);
  assert.equal(assetRes.entryPath, assetDir);

  // Manual binPath field is ignored; resolver strictly uses runtime-deps managed package
  const customBin = join(rootDir, 'custom-dop');
  writeFileSync(customBin, 'binary');
  const ignoredOverrideRes = resolveDep({
    id: 'devops-cli', kind: 'cli', bin: 'dop', packageName: '@example-tools/dop', binPath: customBin,
  }, { rootDir, platform: 'darwin' });
  assert.equal(ignoredOverrideRes.ready, true);
  assert.equal(ignoredOverrideRes.source, 'runtime-deps');
  assert.equal(ignoredOverrideRes.binPath, join(rootDir, 'node_modules', '@example-tools', 'dop', 'bin', 'dop'));

  // Path traversal in package.json bin is rejected
  installFakePackage(rootDir, '@example-tools/bad', { version: '1.0.0', bin: '../../outside' });
  const badRes = resolveDep({ id: 'bad', kind: 'cli', packageName: '@example-tools/bad' }, { rootDir });
  assert.equal(badRes.ready, false);
});

test('pnpm-runner: reuses profile .npmrc without --registry, silently degrades on timeout, and catches EBUSY/EPERM', async (t) => {
  const rootDir = makeTempDir(t);
  const profileDir = makeTempDir(t, 'forge-profile-');
  const npmrcPath = join(profileDir, '.npmrc');
  writeFileSync(npmrcPath, 'registry=https://npm.corp.example/\n');

  const env = buildPnpmEnv({ profileDir, baseEnv: {} });
  assert.equal(env.npm_config_userconfig, npmrcPath);

  const calls = [];
  const runner = createPnpmRunner({
    rootDir,
    profileDir,
    packageManager: { command: '/builtin/pnpm', args: ['--silent'], env: { CUSTOM_PM: '1' } },
    baseEnv: {},
    exec: async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if (args.includes('view') && args.includes('@example/timeout')) {
        const err = new Error('Command timed out');
        err.killed = true;
        err.signal = 'SIGTERM';
        throw err;
      }
      if (args.includes('view') && args.includes('@example/ok')) {
        return { stdout: '1.5.0\n', stderr: '' };
      }
      if (args.includes('add') && args.includes('@example/locked@latest')) {
        const err = new Error('EBUSY: resource busy or locked, unlink dop.exe');
        err.code = 'EBUSY';
        throw err;
      }
      return { stdout: '', stderr: '' };
    },
  });

  const okView = await runner.checkUpdate('@example/ok');
  assert.deepEqual(okView, { ok: true, reason: null, latestVersion: '1.5.0' });
  assert.equal(calls[0].cmd, '/builtin/pnpm');
  assert.deepEqual(calls[0].args, ['--silent', 'view', '@example/ok', 'version']);
  assert.equal(calls[0].args.includes('--registry'), false, 'must not pass --registry');
  assert.equal(calls[0].opts.env.npm_config_userconfig, npmrcPath);
  assert.equal(calls[0].opts.env.CUSTOM_PM, '1');
  assert.equal(calls[0].opts.timeout, 6000);

  const timedOut = await runner.checkUpdate('@example/timeout');
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.reason, 'timeout');
  assert.equal(timedOut.latestVersion, null);
  assert.equal(typeof timedOut.message, 'string');

  const locked = await runner.installOrUpdate('@example/locked');
  assert.equal(locked.ok, false);
  assert.equal(locked.locked, true);
  assert.equal(locked.reason, 'file-locked');
});

test('manager: serial queue, high-priority preemption, Singleflight dedup, onChanged, and non-uninstall on dispose', async (t) => {
  const rootDir = makeTempDir(t);
  const enterpriseConfig = {
    'dep-a': { kind: 'cli', bin: 'a', package: '@example/a' },
    'dep-b': { kind: 'cli', bin: 'b', package: '@example/b' },
    'dep-c': { kind: 'cli', bin: 'c', package: '@example/c' },
  };

  let active = 0;
  let maxConcurrent = 0;
  const order = [];
  const gates = new Map();

  const runner = {
    checkUpdate: async () => ({ ok: true, reason: null, latestVersion: '1.0.0' }),
    installOrUpdate: async (pkg) => {
      active += 1;
      maxConcurrent = Math.max(maxConcurrent, active);
      order.push(pkg);
      await new Promise((resolve) => {
        const existing = gates.get(pkg);
        if (existing) resolve();
        else gates.set(pkg, resolve);
      });
      const binName = pkg.split('/')[1];
      installFakePackage(rootDir, pkg, { version: '1.0.0', bin: { [binName]: `bin/${binName}` } }, {
        [`bin/${binName}`]: '#!/usr/bin/env node\n',
      });
      active -= 1;
      return { ok: true, locked: false, reason: null };
    },
  };

  const manager = createRuntimeDepsManager({
    rootDir,
    zone: 'dev',
    enterpriseConfig,
    defaults: {},
    runner,
    pollIntervalMs: 0,
  });

  // Public deps surface has strictly 3 methods
  assert.deepEqual(Object.keys(manager.deps), ['resolve', 'onChanged', 'install']);
  assert.equal(Object.isFrozen(manager.deps), true);

  const notifications = [];
  const off = manager.deps.onChanged('dep-c', (resolved) => notifications.push(resolved));

  // Enqueue dep-a (low, starts running immediately), dep-b (low, queued), dep-c (low, queued)
  const pA = manager.deps.install('dep-a', { priority: 'low' });
  const pB = manager.deps.install('dep-b', { priority: 'low' });
  const pC1 = manager.deps.install('dep-c', { priority: 'low' });
  // Singleflight + priority promotion: requesting dep-c at 'high' returns the SAME promise and promotes it ahead of dep-b
  const pC2 = manager.deps.install('dep-c', { priority: 'high' });
  assert.equal(pC1, pC2, 'Singleflight must return the exact same promise');

  // Release dep-a, then dep-c should run BEFORE dep-b
  await new Promise((r) => setImmediate(r));
  gates.get('@example/a')?.();
  await pA;

  await new Promise((r) => setImmediate(r));
  gates.get('@example/c')?.();
  const resC = await pC1;
  assert.equal(resC.ok, true);
  assert.equal(resC.changed, true);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].version, '1.0.0');

  await new Promise((r) => setImmediate(r));
  gates.get('@example/b')?.();
  await pB;

  assert.equal(maxConcurrent, 1, 'install queue must execute strictly serially');
  assert.deepEqual(order, ['@example/a', '@example/c', '@example/b'], 'high priority must preempt queued low priority');

  // Controlled bin/ export was synced automatically after installs
  if (process.platform !== 'win32') {
    assert.equal(existsSync(join(manager.binDir, 'c')), true);
  }

  off();
  manager.dispose();
  // Dispose never uninstalls installed packages
  assert.equal(existsSync(join(rootDir, 'node_modules', '@example', 'c', 'package.json')), true);
});

test('manager: checkUpdates skips silently on network failure and handles Windows file lock by priority', async (t) => {
  const rootDir = makeTempDir(t);
  installFakePackage(rootDir, '@example/dop', { version: '1.0.0', bin: { dop: 'bin/dop' } }, { 'bin/dop': 'bin' });

  const enterpriseConfig = {
    'devops-cli': { kind: 'cli', bin: 'dop', package: '@example/dop' },
  };

  let viewShouldFail = true;
  const manager = createRuntimeDepsManager({
    rootDir,
    zone: 'office',
    enterpriseConfig,
    runner: {
      checkUpdate: async () => (viewShouldFail
        ? { ok: false, reason: 'timeout', latestVersion: null }
        : { ok: true, reason: null, latestVersion: '2.0.0' }),
      installOrUpdate: async () => ({ ok: false, locked: true, reason: 'file-locked', code: 'EBUSY' }),
    },
    pollIntervalMs: 0,
  });

  const skipped = await manager.checkUpdates({ autoEnqueue: true });
  assert.equal(skipped[0].status, 'check-skipped');
  assert.equal(skipped[0].enqueued, false);

  viewShouldFail = false;
  const silentLock = await manager.deps.install('devops-cli', { priority: 'low' });
  assert.equal(silentLock.ok, false);
  assert.equal(silentLock.locked, true);

  const manualLock = await manager.deps.install('devops-cli', { priority: 'high' });
  assert.equal(manualLock.ok, false);
  assert.equal(manualLock.locked, true);
  assert.match(manualLock.message, /占用/u);

  manager.dispose();
});

test('http handler: GET list, POST check, POST install, and POST preferences rejecting installCommand', async (t) => {
  const rootDir = makeTempDir(t);
  const manager = createRuntimeDepsManager({
    rootDir,
    zone: 'dev',
    enterpriseConfig: { 'devops-cli': { package: '@example/dop' } },
    runner: {
      checkUpdate: async () => ({ ok: true, reason: null, latestVersion: '1.0.0' }),
      installOrUpdate: async () => {
        installFakePackage(rootDir, '@example/dop', { version: '1.0.0', bin: { dop: 'bin/dop' } }, { 'bin/dop': 'x' });
        return { ok: true, locked: false, reason: null };
      },
    },
    pollIntervalMs: 0,
  });
  t.after(() => manager.dispose());

  const handler = createRuntimeDepsHandler({ manager, zone: 'dev' });

  const listRes = mockRes();
  await handler({ method: 'GET', url: RUNTIME_DEPS_API_PREFIX }, listRes);
  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.json().zone, 'dev');
  assert.ok(listRes.json().items.some((item) => item.id === 'devops-cli'));

  const badPrefRes = mockRes();
  await handler({
    method: 'POST',
    url: `${RUNTIME_DEPS_API_PREFIX}/devops-cli/preferences`,
    body: { installCommand: 'echo nope' },
  }, badPrefRes);
  assert.equal(badPrefRes.statusCode, 400);
  assert.equal(badPrefRes.json().code, 'INSTALL_COMMAND_FORBIDDEN');

  const okPrefRes = mockRes();
  await handler({
    method: 'POST',
    url: `${RUNTIME_DEPS_API_PREFIX}/devops-cli/preferences`,
    body: { autoUpdate: false },
  }, okPrefRes);
  assert.equal(okPrefRes.statusCode, 200);
  assert.equal(okPrefRes.json().item.autoUpdate, false);

  const installRes = mockRes();
  await handler({
    method: 'POST',
    url: `${RUNTIME_DEPS_API_PREFIX}/devops-cli/install`,
  }, installRes);
  assert.equal(installRes.statusCode, 200);
  assert.equal(installRes.json().ok, true);
  assert.equal(installRes.json().resolved.version, '1.0.0');

  // POST /auto-update toggles all managed deps
  const autoOffRes = mockRes();
  await handler({
    method: 'POST',
    url: `${RUNTIME_DEPS_API_PREFIX}/auto-update`,
    body: { enabled: false },
  }, autoOffRes);
  assert.equal(autoOffRes.statusCode, 200);
  assert.equal(autoOffRes.json().ok, true);
  assert.equal(autoOffRes.json().autoUpdate, false);
  assert.ok(autoOffRes.json().items.every((item) => item.autoUpdate === false));

  // POST /check with forceCheck: true still checks even when autoUpdate is false
  const forceCheckRes = mockRes();
  await handler({
    method: 'POST',
    url: `${RUNTIME_DEPS_API_PREFIX}/check`,
    body: { forceCheck: true, priority: 'high' },
  }, forceCheckRes);
  assert.equal(forceCheckRes.statusCode, 200);
  assert.equal(forceCheckRes.json().ok, true);
  assert.ok(Array.isArray(forceCheckRes.json().results));

  // GET /?refresh=1 succeeds and syncs bins
  const refreshRes = mockRes();
  await handler({
    method: 'GET',
    url: `${RUNTIME_DEPS_API_PREFIX}?refresh=1`,
  }, refreshRes);
  assert.equal(refreshRes.statusCode, 200);
  assert.equal(refreshRes.json().ok, true);
});

test('bin-export: exports only declared CLIs (Windows native .exe priority) and injects subprocess PATH without credentials', (t) => {
  const rootDir = makeTempDir(t);
  installFakePackage(rootDir, '@example/dop', {
    version: '1.0.0',
    bin: { dop: 'bin/dop' },
  }, {
    'bin/dop': '#!/bin/sh\n',
    'bin/dop.exe': 'MZ-NATIVE',
  });
  installFakePackage(rootDir, '@example/cmd-only', {
    version: '1.0.0',
    bin: { onlycmd: 'bin/onlycmd.cmd' },
  }, {
    'bin/onlycmd.cmd': '@echo off\n',
  });
  installFakePackage(rootDir, '@example/sdk', {
    version: '1.0.0',
    main: 'index.js',
  }, {
    'index.js': 'module.exports = {};\n',
  });

  const specs = {
    'devops-cli': { id: 'devops-cli', kind: 'cli', bin: 'dop', packageName: '@example/dop' },
    'cmd-only': { id: 'cmd-only', kind: 'cli', bin: 'onlycmd', packageName: '@example/cmd-only' },
    'my-sdk': { id: 'my-sdk', kind: 'sdk', packageName: '@example/sdk' },
  };

  // POSIX: exports symlink for declared CLIs only (not SDK)
  const posixOut = syncExportedBins({ rootDir, specs, platform: 'darwin' });
  assert.equal(posixOut.binDir, runtimeDepsBinDir(rootDir));
  assert.equal(posixOut.exported.length, 2);
  const dopLink = join(posixOut.binDir, 'dop');
  assert.equal(lstatSync(dopLink).isSymbolicLink(), true);
  assert.equal(readlinkSync(dopLink), join(rootDir, 'node_modules', '@example', 'dop', 'bin', 'dop'));

  // Stale entries are pruned when removed from specs
  syncExportedBins({ rootDir, specs: { 'devops-cli': specs['devops-cli'] }, platform: 'darwin' });
  assert.equal(existsSync(join(posixOut.binDir, 'onlycmd')), false);

  // Windows: exports native .exe directly and skips .cmd shims
  const winRoot = makeTempDir(t, 'forge-win-bins-');
  installFakePackage(winRoot, '@example/dop', {
    version: '1.0.0',
    bin: { dop: 'bin/dop' },
  }, {
    'bin/dop.exe': 'MZ-NATIVE',
  });
  installFakePackage(winRoot, '@example/cmd-only', {
    version: '1.0.0',
    bin: { onlycmd: 'bin/onlycmd.cmd' },
  }, {
    'bin/onlycmd.cmd': '@echo off\n',
  });
  const winOut = syncExportedBins({ rootDir: winRoot, specs, platform: 'win32' });
  assert.equal(winOut.exported.length, 1);
  assert.equal(winOut.exported[0].name, 'dop.exe');
  assert.equal(existsSync(join(winOut.binDir, 'dop.exe')), true);
  assert.equal(existsSync(join(winOut.binDir, 'onlycmd.cmd')), false, 'must skip .cmd shim on Windows');

  // Subprocess PATH helper appends cleanly without mutating baseEnv or injecting credentials
  const basePosixEnv = { PATH: '/usr/bin:/bin' };
  const childPosixEnv = withRuntimeDepsPath(basePosixEnv, rootDir, { platform: 'darwin' });
  assert.equal(basePosixEnv.PATH, '/usr/bin:/bin', 'must not mutate input env');
  assert.equal(childPosixEnv.PATH, `/usr/bin:/bin:${runtimeDepsBinDir(rootDir)}`);
  // Idempotent dedup
  assert.equal(withRuntimeDepsPath(childPosixEnv, rootDir, { platform: 'darwin' }).PATH, childPosixEnv.PATH);

  const baseWinEnv = { Path: 'C:\\Windows\\System32' };
  const childWinEnv = withRuntimeDepsPath(baseWinEnv, winRoot, { platform: 'win32' });
  assert.equal(childWinEnv.Path, `C:\\Windows\\System32;${runtimeDepsBinDir(winRoot)}`);
  assert.deepEqual(Object.keys(childWinEnv), ['Path'], 'must not inject any extra credential env vars');

  // In-place process env helper is idempotent and respects platform casing
  const hostPosixEnv = { PATH: '/usr/bin:/bin' };
  assert.equal(ensureProcessRuntimeDepsPath(rootDir, { env: hostPosixEnv, platform: 'darwin' }), true);
  assert.equal(hostPosixEnv.PATH, `/usr/bin:/bin:${runtimeDepsBinDir(rootDir)}`);
  assert.equal(ensureProcessRuntimeDepsPath(rootDir, { env: hostPosixEnv, platform: 'darwin' }), false);

  const hostWinEnv = { Path: 'C:\\Windows\\System32' };
  assert.equal(ensureProcessRuntimeDepsPath(winRoot, { env: hostWinEnv, platform: 'win32' }), true);
  assert.equal(hostWinEnv.Path, `C:\\Windows\\System32;${runtimeDepsBinDir(winRoot)}`);
  assert.equal(ensureProcessRuntimeDepsPath(winRoot, { env: hostWinEnv, platform: 'win32' }), false);
});

test('pnpm-runner: writes dangerouslyAllowAllBuilds in pnpm-workspace.yaml so pnpm 11 runs postinstall scripts', async (t) => {
  const rootDir = makeTempDir(t, 'forge-allow-builds-');
  const runner = createPnpmRunner({
    rootDir,
    exec: async () => ({ stdout: '', stderr: '' }),
  });

  await runner.installOrUpdate('@example/dop');
  const workspaceYaml = readFileSync(join(rootDir, 'pnpm-workspace.yaml'), 'utf8');
  assert.match(workspaceYaml, /^dangerouslyAllowAllBuilds:\s*true$/mu);
  assert.match(workspaceYaml, /^minimumReleaseAge:\s*0$/mu);

  // Overwrites stale values back while preserving unrelated lines
  writeFileSync(
    join(rootDir, 'pnpm-workspace.yaml'),
    'packages:\n  - "."\ndangerouslyAllowAllBuilds: false\nminimumReleaseAge: 1440\n',
    'utf8',
  );
  await runner.installOrUpdate('@example/gh');
  const updatedYaml = readFileSync(join(rootDir, 'pnpm-workspace.yaml'), 'utf8');
  assert.match(updatedYaml, /^packages:$/mu);
  assert.match(updatedYaml, /^dangerouslyAllowAllBuilds:\s*true$/mu);
  assert.match(updatedYaml, /^minimumReleaseAge:\s*0$/mu);

  // Preserves CRLF line endings and inline comments on update and append
  writeFileSync(
    join(rootDir, 'pnpm-workspace.yaml'),
    'packages:\r\n  - "."\r\ndangerouslyAllowAllBuilds: false  # managed by bundle\r\n',
    'utf8',
  );
  await runner.installOrUpdate('@example/gh');
  const crlfYaml = readFileSync(join(rootDir, 'pnpm-workspace.yaml'), 'utf8');
  assert.equal(
    crlfYaml,
    'packages:\r\n  - "."\r\ndangerouslyAllowAllBuilds: true  # managed by bundle\r\nminimumReleaseAge: 0\r\n',
  );
});

test('resolver & bin-export: resolves and exports native Go binary when package.json bin points to a JS wrapper', (t) => {
  const rootDir = makeTempDir(t, 'forge-go-wrapper-');
  installFakePackage(rootDir, '@example/dop', {
    version: '2.1.0',
    bin: { dop: 'bin/run.js' },
  }, {
    'bin/run.js': '#!/usr/bin/env node\n',
    'bin/dop': 'ELF-NATIVE',
    'bin/dop.exe': 'MZ-NATIVE',
  });

  const spec = { id: 'devops-cli', kind: 'cli', bin: 'dop', packageName: '@example/dop' };
  const posixRes = resolveDep(spec, { rootDir, platform: 'darwin' });
  assert.equal(posixRes.ready, true);
  assert.equal(posixRes.binPath, join(rootDir, 'node_modules', '@example', 'dop', 'bin', 'dop'));

  const winRes = resolveDep(spec, { rootDir, platform: 'win32' });
  assert.equal(winRes.ready, true);
  assert.equal(winRes.binPath, join(rootDir, 'node_modules', '@example', 'dop', 'bin', 'dop.exe'));

  const winOut = syncExportedBins({ rootDir, specs: { 'devops-cli': spec }, platform: 'win32' });
  assert.equal(winOut.exported.length, 1);
  assert.equal(winOut.exported[0].name, 'dop.exe');
  assert.equal(existsSync(join(winOut.binDir, 'dop.exe')), true);
});

test('bin-export: heluoForgeCliBinDir and ensureProcessHeluoForgeCliPath append idempotently on POSIX and Windows', () => {
  assert.equal(
    heluoForgeCliBinDir({ env: { HOME: '/profiles/someone' }, platform: 'darwin' }),
    '/profiles/someone/.local/bin',
  );
  assert.equal(
    heluoForgeCliBinDir({ env: { LocalAppData: 'C:\\Profiles\\someone\\AppData\\Local' }, platform: 'win32' }),
    'C:\\Profiles\\someone\\AppData\\Local\\HeluoForge-CLI\\bin',
  );
  assert.equal(heluoForgeCliBinDir({ env: {}, platform: 'win32' }), null);
  assert.equal(heluoForgeCliBinDir({ env: {}, home: '', platform: 'linux' }), null);

  const posixEnv = { HOME: '/profiles/someone', PATH: '/usr/bin:/bin' };
  assert.equal(ensureProcessHeluoForgeCliPath({ env: posixEnv, platform: 'darwin' }), true);
  assert.equal(posixEnv.PATH, '/usr/bin:/bin:/profiles/someone/.local/bin');
  assert.equal(ensureProcessHeluoForgeCliPath({ env: posixEnv, platform: 'darwin' }), false);

  const winEnv = { LocalAppData: 'C:\\Profiles\\someone\\AppData\\Local', Path: 'C:\\Windows\\System32' };
  assert.equal(ensureProcessHeluoForgeCliPath({ env: winEnv, platform: 'win32' }), true);
  assert.equal(winEnv.Path, 'C:\\Windows\\System32;C:\\Profiles\\someone\\AppData\\Local\\HeluoForge-CLI\\bin');
  assert.equal(ensureProcessHeluoForgeCliPath({ env: winEnv, platform: 'win32' }), false);

  const missingWinEnv = { Path: 'C:\\Windows\\System32' };
  assert.equal(ensureProcessHeluoForgeCliPath({ env: missingWinEnv, platform: 'win32' }), false);
  assert.equal(missingWinEnv.Path, 'C:\\Windows\\System32');
});

test('pnpm-runner: preserves explicit userconfig and ignore_scripts env vars, and surfaces sanitized stderr on failure', async (t) => {
  const rootDir = makeTempDir(t, 'forge-pnpm11-env-');
  const profileDir = makeTempDir(t, 'forge-pnpm11-profile-');
  const npmrcPath = join(profileDir, '.npmrc');
  writeFileSync(npmrcPath, 'registry=https://npm.corp.example/\n');

  // When neither userconfig env var is set, sets npm_config_userconfig without overriding host ignore_scripts
  const defaultEnv = buildPnpmEnv({
    profileDir,
    baseEnv: {
      npm_config_ignore_scripts: 'true',
      pnpm_config_ignore_scripts: 'true',
      KEEP_ME: 'yes',
    },
  });
  assert.equal(defaultEnv.npm_config_userconfig, npmrcPath);
  assert.equal(defaultEnv.pnpm_config_userconfig, undefined);
  assert.equal(defaultEnv.npm_config_ignore_scripts, 'true');
  assert.equal(defaultEnv.pnpm_config_ignore_scripts, 'true');
  assert.equal(defaultEnv.KEEP_ME, 'yes');

  // Explicit host npm_config_userconfig or pnpm_config_userconfig must not be overwritten
  const customNpmEnv = buildPnpmEnv({
    profileDir,
    baseEnv: { npm_config_userconfig: '/custom/host/.npmrc' },
  });
  assert.equal(customNpmEnv.npm_config_userconfig, '/custom/host/.npmrc');
  assert.equal(customNpmEnv.pnpm_config_userconfig, undefined);

  const customPnpmEnv = buildPnpmEnv({
    profileDir,
    baseEnv: { pnpm_config_userconfig: '/custom/pnpm/.npmrc' },
  });
  assert.equal(customPnpmEnv.pnpm_config_userconfig, '/custom/pnpm/.npmrc');
  assert.equal(customPnpmEnv.npm_config_userconfig, undefined);

  const fakeAuthUrl = ['https://', 'demo', ':', 'placeholder', '@npm.corp.example/pkg'].join('');
  const runner = createPnpmRunner({
    rootDir,
    profileDir,
    exec: async () => {
      const err = new Error('Command failed');
      err.stderr = `ERR_PNPM_FETCH_403\nGET ${fakeAuthUrl} failed\n`;
      throw err;
    },
  });
  const failed = await runner.installOrUpdate('@example/dop');
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'install-failed');
  assert.match(failed.message, /ERR_PNPM_FETCH_403/);
  assert.match(failed.message, /https:\/\/\*\*\*@npm\.corp\.example\/pkg/);
  assert.equal(failed.message.includes('placeholder'), false);
});

test('manager & http: checkUpdates deduplicates pnpm view without cross-contaminating caller options and POST /check defaults to check-only', async (t) => {
  const rootDir = makeTempDir(t, 'forge-check-dedup-');
  installFakePackage(rootDir, '@example/dop', { version: '1.0.0', bin: { dop: 'bin/dop' } }, { 'bin/dop': 'x' });

  let viewCalls = 0;
  let installCalls = 0;
  let releaseView;
  const manager = createRuntimeDepsManager({
    rootDir,
    zone: 'dev',
    enterpriseConfig: { 'devops-cli': { kind: 'cli', bin: 'dop', package: '@example/dop' } },
    defaults: {},
    runner: {
      checkUpdate: async () => {
        viewCalls += 1;
        await new Promise((resolve) => { releaseView = resolve; });
        return { ok: true, reason: null, latestVersion: '1.1.0' };
      },
      installOrUpdate: async () => {
        installCalls += 1;
        return { ok: true, locked: false, reason: null };
      },
    },
    pollIntervalMs: 0,
  });
  t.after(() => manager.dispose());

  // Concurrent checkUpdates share a single pnpm view round
  const p1 = manager.checkUpdates({ autoEnqueue: false, forceCheck: true });
  const p2 = manager.checkUpdates({ autoEnqueue: false, forceCheck: true });
  await new Promise((r) => setImmediate(r));
  assert.equal(viewCalls, 1, 'concurrent checkUpdates must share one in-flight view');
  releaseView();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1[0].status, 'update-available');
  assert.equal(r1[0].enqueued, false);
  assert.equal(r2[0].status, 'update-available');
  assert.equal(installCalls, 0, 'autoEnqueue=false must not trigger install');

  // Regression: manual forceCheck overlapping background autoEnqueue on an autoUpdate=false dep must NOT leak forceCheck/autoEnqueue
  const pinnedRoot = makeTempDir(t, 'forge-check-isolation-');
  installFakePackage(pinnedRoot, '@example/dop', { version: '1.0.0', bin: { dop: 'bin/dop' } }, { 'bin/dop': 'x' });
  let pinnedViewCalls = 0;
  let pinnedInstallCalls = 0;
  let releasePinnedView;
  const pinnedManager = createRuntimeDepsManager({
    rootDir: pinnedRoot,
    zone: 'dev',
    enterpriseConfig: { 'devops-cli': { kind: 'cli', bin: 'dop', package: '@example/dop', autoUpdate: false } },
    defaults: {},
    runner: {
      checkUpdate: async () => {
        pinnedViewCalls += 1;
        await new Promise((resolve) => { releasePinnedView = resolve; });
        return { ok: true, reason: null, latestVersion: '2.0.0' };
      },
      installOrUpdate: async () => {
        pinnedInstallCalls += 1;
        return { ok: true, locked: false, reason: null };
      },
    },
    pollIntervalMs: 0,
  });
  t.after(() => pinnedManager.dispose());

  // Manual check starts first, background check overlaps: background must still see auto-update-disabled and never install
  const manualP = pinnedManager.checkUpdates({ autoEnqueue: false, forceCheck: true, priority: 'high' });
  const bgP = pinnedManager.checkUpdates({ autoEnqueue: true, forceCheck: false, priority: 'low' });
  await new Promise((r) => setImmediate(r));
  assert.equal(pinnedViewCalls, 1);
  releasePinnedView();
  const [manualRes, bgRes] = await Promise.all([manualP, bgP]);
  assert.equal(manualRes[0].status, 'update-available');
  assert.equal(manualRes[0].enqueued, false);
  assert.equal(bgRes[0].status, 'auto-update-disabled');
  assert.equal(bgRes[0].enqueued, false);
  assert.equal(pinnedInstallCalls, 0, 'pinned dep with autoUpdate=false must never be auto-upgraded during overlap');

  // Reverse overlap on an autoUpdate=true dep: background autoEnqueue=true starts first, manual autoEnqueue=false overlaps
  const enabledRoot = makeTempDir(t, 'forge-check-reverse-');
  installFakePackage(enabledRoot, '@example/dop', { version: '1.0.0', bin: { dop: 'bin/dop' } }, { 'bin/dop': 'x' });
  let revViewCalls = 0;
  let revInstallCalls = 0;
  let releaseRevView;
  const enabledManager = createRuntimeDepsManager({
    rootDir: enabledRoot,
    zone: 'dev',
    enterpriseConfig: { 'devops-cli': { kind: 'cli', bin: 'dop', package: '@example/dop', autoUpdate: true } },
    defaults: {},
    runner: {
      checkUpdate: async () => {
        revViewCalls += 1;
        await new Promise((resolve) => { releaseRevView = resolve; });
        return { ok: true, reason: null, latestVersion: '2.0.0' };
      },
      installOrUpdate: async () => {
        revInstallCalls += 1;
        return { ok: true, locked: false, reason: null };
      },
    },
    pollIntervalMs: 0,
  });
  t.after(() => enabledManager.dispose());

  const revBgP = enabledManager.checkUpdates({ autoEnqueue: true, forceCheck: false, priority: 'low' });
  const revManualP = enabledManager.checkUpdates({ autoEnqueue: false, forceCheck: true, priority: 'high' });
  await new Promise((r) => setImmediate(r));
  assert.equal(revViewCalls, 1, 'reverse overlap must still share single pnpm view');
  releaseRevView();
  const [revBgRes, revManualRes] = await Promise.all([revBgP, revManualP]);
  assert.equal(revBgRes[0].enqueued, true);
  assert.equal(revManualRes[0].enqueued, false);
  assert.equal(revInstallCalls, 1);

  // HTTP POST /check defaults to autoEnqueue=false
  const handler = createRuntimeDepsHandler({ manager, zone: 'dev' });
  const checkRes = mockRes();
  const checkPromise = handler({
    method: 'POST',
    url: `${RUNTIME_DEPS_API_PREFIX}/check`,
    body: { forceCheck: true, priority: 'high' },
  }, checkRes);
  await new Promise((r) => setImmediate(r));
  releaseView();
  await checkPromise;
  assert.equal(checkRes.statusCode, 200);
  assert.equal(checkRes.json().results[0].status, 'update-available');
  assert.equal(checkRes.json().results[0].enqueued, false);
  assert.equal(installCalls, 0, 'POST /check without autoEnqueue=true must not enqueue install');
});


test('pnpm-runner & manager: pins checked version, disables prefer-offline, sanitizes checkUpdate errors, and rejects version-mismatch', async (t) => {
  const rootDir = makeTempDir(t, 'forge-version-mismatch-');
  const calls = [];
  const runner = createPnpmRunner({
    rootDir,
    exec: async (cmd, args) => {
      calls.push({ cmd, args });
      if (args.includes('view')) {
        const err = new Error('view failed');
        const fakeAuthUrl = ['https://', 'demo', ':', 'placeholder', '@npm.corp.example/pkg'].join('');
        err.stderr = `ERR_PNPM_FETCH_404\nGET ${fakeAuthUrl}\n`;
        throw err;
      }
      return { stdout: '', stderr: '' };
    },
  });

  const failedView = await runner.checkUpdate('@example/missing');
  assert.equal(failedView.ok, false);
  assert.equal(failedView.reason, 'network-error');
  assert.match(failedView.message, /ERR_PNPM_FETCH_404/);
  assert.match(failedView.message, /https:\/\/\*\*\*@npm\.corp\.example\/pkg/);
  assert.equal(failedView.message.includes('placeholder'), false);

  await runner.installOrUpdate('@example/dop', { version: '2.3.4' });
  const addCall = calls.find((item) => item.args.includes('add'));
  assert.ok(addCall, 'expected pnpm add call');
  assert.deepEqual(addCall.args, ['add', '@example/dop@2.3.4', '--prefer-offline=false', '--dir', rootDir]);

  // Manager detects false-positive ok:true when installed version remains stale
  installFakePackage(rootDir, '@example/dop', { version: '1.0.0', bin: { dop: 'bin/dop' } }, { 'bin/dop': 'x' });
  const receivedVersions = [];
  const manager = createRuntimeDepsManager({
    rootDir,
    zone: 'dev',
    enterpriseConfig: { 'devops-cli': { kind: 'cli', bin: 'dop', package: '@example/dop' } },
    defaults: {},
    runner: {
      checkUpdate: async () => ({ ok: true, reason: null, latestVersion: '2.3.4' }),
      installOrUpdate: async (_pkg, opts) => {
        receivedVersions.push(opts?.version ?? null);
        // Simulate pnpm returning exit 0 without upgrading on-disk package.json
        return { ok: true, locked: false, reason: null };
      },
    },
    pollIntervalMs: 0,
  });
  t.after(() => manager.dispose());

  const checked = await manager.checkUpdates({ autoEnqueue: false, forceCheck: true });
  assert.equal(checked[0].status, 'update-available');
  assert.equal(checked[0].latestVersion, '2.3.4');

  const mismatch = await manager.deps.install('devops-cli', { priority: 'high' });
  assert.deepEqual(receivedVersions, ['2.3.4']);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.reason, 'version-mismatch');
  assert.match(mismatch.message, /2\.3\.4/);
  assert.match(mismatch.message, /1\.0\.0/);

  // After version-mismatch, cached target version is invalidated so retry falls back to @latest (null)
  const retryResult = await manager.deps.install('devops-cli', { priority: 'high' });
  assert.deepEqual(receivedVersions, ['2.3.4', null]);
  assert.equal(retryResult.ok, true);
  assert.equal(retryResult.reason, null);
});

test('pnpm-runner: validates package/version allowlist and redacts http/Bearer/_authToken/query tokens', async (t) => {
  const rootDir = makeTempDir(t, 'forge-runner-security-');
  let execCalls = 0;
  const runner = createPnpmRunner({
    rootDir,
    exec: async (_cmd, args) => {
      execCalls += 1;
      if (args.includes('view') && args.includes('@example/poisoned-version')) {
        return { stdout: '--registry=https://evil.example\n', stderr: '' };
      }
      if (args.includes('view') && args.includes('@example/secret-leak')) {
        const err = new Error('view failed');
        const httpAuthUrl = ['http://', 'demo', ':', 'http-secret', '@npm.corp.example/pkg?token=query-secret&a=1'].join('');
        err.stderr = [
          `GET ${httpAuthUrl}`,
          'Authorization: Bearer bearer-secret-value',
          '//npm.corp.example/:_authToken=npmrc-secret-value',
        ].join('\n');
        throw err;
      }
      return { stdout: '', stderr: '' };
    },
  });

  // Invalid package names are rejected before spawning pnpm
  for (const badPkg of ['--global', '-x', '@-bad/pkg', '@scope/-bad', '@example/bad name', '@example/pkg@1.0.0', '../../outside']) {
    const viewRes = await runner.checkUpdate(badPkg);
    assert.equal(viewRes.ok, false);
    assert.equal(viewRes.reason, 'invalid-package');
    const installRes = await runner.installOrUpdate(badPkg);
    assert.equal(installRes.ok, false);
    assert.equal(installRes.reason, 'invalid-package');
  }
  assert.equal(execCalls, 0);

  // Invalid target versions are rejected before spawning pnpm
  for (const badVersion of ['--global', '2.3.4 --registry=evil', '2.3.4\n--flag', 'a'.repeat(129)]) {
    const installRes = await runner.installOrUpdate('@example/dop', { version: badVersion });
    assert.equal(installRes.ok, false);
    assert.equal(installRes.reason, 'invalid-version');
  }
  assert.equal(execCalls, 0);

  // Poisoned version output from pnpm view is rejected
  const poisonedView = await runner.checkUpdate('@example/poisoned-version');
  assert.equal(poisonedView.ok, false);
  assert.equal(poisonedView.reason, 'invalid-version');
  assert.equal(poisonedView.latestVersion, null);

  // Valid prerelease/build semver tags pass
  const okInstall = await runner.installOrUpdate('@example/dop', { version: '2.3.4-alpha.1+build.42' });
  assert.equal(okInstall.ok, true);

  // Redacts URL basic auth (preserving http://), Bearer tokens, _authToken, and query token
  const leaked = await runner.checkUpdate('@example/secret-leak');
  assert.equal(leaked.ok, false);
  assert.match(leaked.message, /http:\/\/\*\*\*@npm\.corp\.example\/pkg\?token=\*\*\*&a=1/);
  assert.match(leaked.message, /Bearer \*\*\*/);
  assert.match(leaked.message, /_authToken=\*\*\*/);
  for (const secret of ['http-secret', 'query-secret', 'bearer-secret-value', 'npmrc-secret-value']) {
    assert.equal(leaked.message.includes(secret), false, `expected secret ${secret} to be redacted`);
  }
});

test('manager: invalidates lastCheckedVersions on non-lock install failure, preserves on lock, and allows direct cold-start install', async (t) => {
  const rootDir = makeTempDir(t, 'forge-checked-version-invalidation-');
  installFakePackage(rootDir, '@example/dop', { version: '1.0.0', bin: { dop: 'bin/dop' } }, { 'bin/dop': 'x' });

  const receivedVersions = [];
  let nextResult = { ok: false, locked: false, reason: 'install-failed', message: 'yanked' };
  const manager = createRuntimeDepsManager({
    rootDir,
    zone: 'dev',
    enterpriseConfig: { 'devops-cli': { kind: 'cli', bin: 'dop', package: '@example/dop' } },
    defaults: {},
    runner: {
      checkUpdate: async () => ({ ok: true, reason: null, latestVersion: '2.3.4' }),
      installOrUpdate: async (_pkg, opts) => {
        receivedVersions.push(opts?.version ?? null);
        return nextResult;
      },
    },
    pollIntervalMs: 0,
  });
  t.after(() => manager.dispose());

  // Cold-start direct install without prior checkUpdates falls back to @latest (null) and does not trigger version-mismatch
  nextResult = { ok: true, locked: false, reason: null };
  const directInstall = await manager.deps.install('devops-cli', { priority: 'high' });
  assert.equal(directInstall.ok, true);
  assert.equal(directInstall.reason, null);
  assert.deepEqual(receivedVersions, [null]);

  // After checkUpdates, file-locked failure keeps the checked target version for retry
  await manager.checkUpdates({ autoEnqueue: false, forceCheck: true });
  nextResult = { ok: false, locked: true, reason: 'file-locked', code: 'EBUSY' };
  const locked = await manager.deps.install('devops-cli', { priority: 'high' });
  assert.equal(locked.ok, false);
  assert.equal(locked.locked, true);

  // Retry after lock still pins 2.3.4; non-lock failure invalidates the cached version
  nextResult = { ok: false, locked: false, reason: 'install-failed', message: '404' };
  const failed = await manager.deps.install('devops-cli', { priority: 'high' });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'install-failed');

  // Subsequent retry without checkUpdates falls back to @latest (null)
  nextResult = { ok: true, locked: false, reason: null };
  const recovered = await manager.deps.install('devops-cli', { priority: 'high' });
  assert.equal(recovered.ok, true);
  assert.deepEqual(receivedVersions, [null, '2.3.4', '2.3.4', null]);
});
