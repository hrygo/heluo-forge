import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import test from 'node:test';

import {
  CAPABILITIES,
  DEFAULT_HOST_VERSION,
  ENTRY_PACKAGE,
  PLUGIN_MARKET_BUNDLE,
  InitError,
  CLIENT_SECRET_BINDING_FILE,
  CLIENT_SECRET_SCHEMA,
  ENGINEERING_INSTALL_RECORD_FILE,
  ENGINEERING_PACKAGE,
  ENGINEERING_STATE_FILE,
  ENTERPRISE_CONFIG_FILE,
  PROFILE_ENTERPRISE_CONFIG_FILE,
  METADATA_FILE,
  NETWORK_ZONE_RECORD_FILE,
  NETWORK_ZONE_IDS,
  companionInstallRecordFile,
  DESKTOP_PROFILE,
  PNPM_FROM_HOST_LINE,
  PNPM_STORE_LINE,
  REINSTALL_LINE,
  RELEASE_SCHEMA,
  USAGE,
  dshHomeOf,
  inspectProfile,
  locateDsh,
  locateDshLaunch,
  locateNpmLaunch,
  normalizedStoreDirectory,
  parseArgs,
  packageSourceConfigText,
  credentialStoreDirectory,
  ensureStoreDirectory,
  pnpmErrorCode,
  preflightDesktopDelivery,
  probeStoreDirectory,
  provisionClientSecret,
  CLIENT_SECRET_CIPHER,
  CLIENT_SECRET_ENCRYPTED_SCHEMA,
  encryptClientSecretEnvelope,
  encryptDeliverySecret,
  IAM_SECRET_PLUGIN,
  isDeliverySecretEnvelope,
  listSecretsDelivery,
  readSecretsDelivery,
  SECRETS_DELIVERY_FILE,
  SECRETS_DELIVERY_SCHEMA,
  SECRETS_DIRECTORY,
  planNetworkZone,
  probeNetworkZones,
  readEmbeddedClientSecret,
  readEngineeringBundle,
  readNetworkZoneRecord,
  readNetworkZoneRules,
  readPackageSourceRules,
  readPrivateRelease,
  reconcileCliToolchain,
  repairCli,
  recordedStoreDirectory,
  resolveNetworkZone,
  reasonTail,
  resolveDshLaunch,
  resetProfileNodeModules,
  runInit,
  verifyFoundationDump,
  verifyInstalledFoundation,
  sha256File,
  shimEntryOf,
  storePreflight,
  SUITE_MEMBER_LINKS,
  withIsolatedPackageManagerEnv,
} from '../scripts/init-enterprise-plugin.mjs';
import { readDshVersion } from '../scripts/lib/dsh-version.mjs';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { companionTarballName } from '../scripts/lib/companion-manifest.mjs';
import { beginCliUpdate, cliLayout } from '../scripts/lib/cli-registration.mjs';
import { sha256Of } from './support/employee-package-fixture.mjs';
import { OFFICIAL_ROWS } from '../packages/forge-enterprise-bundle/src/reflow.mjs';
import {
  NETWORK_ZONE_IDS as BASE_NETWORK_ZONE_IDS,
  NETWORK_ZONE_RECORD_FILE as BASE_NETWORK_ZONE_RECORD_FILE,
  parseNetworkZoneRecord,
} from '../packages/forge-enterprise-bundle/src/network.mjs';
import { openCredentialReader } from '@heluo/forge-core-credentials-keychain';
import { readProfileIamConfig } from '@heluo/forge-core-iam/enterprise-config';
import { readUpdateConfig } from '../services/forge-desktop/src/updater.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/init-enterprise-plugin.mjs', import.meta.url));
const TOOL_ROOT = dirname(dirname(SCRIPT));
const HEX = (digit) => digit.repeat(64);
const COMPANION = 'dsh-plugin-teamflow';
const COMPANION_VERSION = '0.3.5';

function tempRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-init-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeRelease(root, { version = '0.1.0', bytes = Buffer.from('fake-tarball-bytes'), mutate, directory = 'release' } = {}) {
  const dir = join(root, directory);
  mkdirSync(dir, { recursive: true });
  const name = `forge-enterprise-${version}.tgz`;
  const tarballPath = join(dir, name);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) bytes = writeBundleTarball([
    { path: 'package.json', body: JSON.stringify({ name: ENTRY_PACKAGE, version }) },
    { path: 'fixture.txt', body: bytes },
  ]);
  writeFileSync(tarballPath, bytes);
  const metadata = {
    schema: RELEASE_SCHEMA,
    entry: { name: ENTRY_PACKAGE, version },
    base: { version: '0.1.0', tarballSha256: HEX('a') },
    tool: { name: 'heluo-forge-public-tools', version: '0.1.0' },
    config: { keys: [], secretEmbedded: false },
    changed: true,
    tarball: { name, sha256: sha256File(tarballPath), bytes: bytes.length },
    manifestSha256: HEX('b'),
    generatedAt: '2026-11-10T00:00:00.000Z',
  };
  if (mutate !== undefined) mutate(metadata, tarballPath);
  writeFileSync(join(dir, METADATA_FILE), JSON.stringify(metadata));
  return { dir, metadata, tarballPath };
}

function writeProfile(root, { profile = 'heluo-desktop', installedVersion = null, dependencies = {}, bundles = [] } = {}) {
  const home = join(root, 'home');
  const profileDir = join(home, '.dsh', 'profiles', profile);
  mkdirSync(profileDir, { recursive: true });
  const manifest = {
    name: `dsh-profile-${profile}`,
    private: true,
    dsh: { profile: { bundles: [...bundles] } },
    dependencies: { ...dependencies },
  };
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify(manifest));
  if (installedVersion !== null) {
    const installed = join(profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'));
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: ENTRY_PACKAGE, version: installedVersion }));
  }
  return { home, profileDir, manifestPath: join(profileDir, 'package.json') };
}

function writeDsh(root) {
  const dir = join(root, 'bin');
  mkdirSync(dir, { recursive: true });
  const name = process.platform === 'win32' ? 'dsh.exe' : 'dsh';
  const path = join(dir, name);
  writeFileSync(path, '#!/bin/sh\nexit 0\n');
  chmodSync(path, 0o755);
  return path;
}

/** 一个只有 pnpm 的 PATH 目录：dsh 安装插件时由宿主自己调用 pnpm。 */
function writePnpm(root) {
  const dir = join(root, 'pnpm-bin');
  mkdirSync(dir, { recursive: true });
  const name = process.platform === 'win32' ? 'pnpm.exe' : 'pnpm';
  const path = join(dir, name);
  writeFileSync(path, process.platform === 'win32' ? '' : '#!/bin/sh\nexit 0\n');
  if (process.platform !== 'win32') chmodSync(path, 0o755);
  return dir;
}

/**
 * 注入的 exec：install/remove 时真实改写 profile（模拟宿主 reconcile），dump-config 返回合成树。
 * `removeCode` 非 0 时 remove 失败且不改写 profile，用于验证卸载失败不会继续安装。
 */
function fakeExec({
  profileDir,
  version = '0.1.0',
  installCode = 0,
  removeCode = 0,
  dumpConfig = { includeEntry: true },
  dumpConfigCode = 0,
  dumpConfigStderr = 'profile "desktop" is managed exclusively by the Electron application',
} = {}) {
  const calls = [];
  const exec = async (bin, args, options) => {
    calls.push({ bin, args, options });
    if (args[0] === 'plugin') {
      const action = args[3];
      const installed = join(profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'));
      const manifestPath = join(profileDir, 'package.json');
      if (action === 'remove') {
        if (removeCode !== 0) return { code: removeCode, stdout: '', stderr: 'remove failed' };
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        delete (manifest.dependencies ?? {})[ENTRY_PACKAGE];
        manifest.dsh = manifest.dsh ?? {};
        manifest.dsh.profile = manifest.dsh.profile ?? {};
        manifest.dsh.profile.bundles = (manifest.dsh.profile.bundles ?? []).filter((name) => name !== ENTRY_PACKAGE);
        writeFileSync(manifestPath, JSON.stringify(manifest));
        rmSync(installed, { recursive: true, force: true });
        return { code: 0, stdout: 'removed', stderr: '' };
      }
      if (installCode !== 0) return { code: installCode, stdout: '', stderr: 'pnpm failed' };
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.dependencies = { ...(manifest.dependencies ?? {}), [ENTRY_PACKAGE]: `file:${args[4]}` };
      manifest.dsh = manifest.dsh ?? {};
      manifest.dsh.profile = manifest.dsh.profile ?? {};
      manifest.dsh.profile.bundles = [...new Set([...(manifest.dsh.profile.bundles ?? []), ENTRY_PACKAGE])];
      writeFileSync(manifestPath, JSON.stringify(manifest));
      mkdirSync(installed, { recursive: true });
      writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: ENTRY_PACKAGE, version }));
      return { code: 0, stdout: 'added', stderr: '' };
    }
    if (dumpConfigCode !== 0) return { code: dumpConfigCode, stdout: '', stderr: dumpConfigStderr };
    const plugins = dumpConfig.includeEntry ? [{ name: ENTRY_PACKAGE }] : [];
    return { code: 0, stdout: JSON.stringify({ plugins }), stderr: '' };
  };
  return { exec, calls };
}

test('parseArgs 接受完整参数并归一化摘要大小写', () => {
  const options = parseArgs([
    '--release',
    '/tmp/release',
    '--profile',
    'heluo-desktop',
    '--sha256',
    HEX('A'),
    '--dsh',
    '/usr/local/bin/dsh',
    '--dry-run',
    '--json',
  ]);
  assert.equal(options.release, '/tmp/release');
  assert.equal(options.profile, 'heluo-desktop');
  assert.equal(DESKTOP_PROFILE, 'heluo-desktop', '安装器只管理桌面应用独占的 profile');
  assert.equal(options.sha256, HEX('a'));
  assert.equal(options.dsh, '/usr/local/bin/dsh');
  assert.equal(options.dryRun, true);
  assert.equal(options.json, true);
  assert.equal(parseArgs(['--profile=heluo-desktop', '--release=/r']).profile, 'heluo-desktop');
  // 启动器自装已退役：安装宿主的两个参数按未知参数拒绝。
  for (const flag of ['--install-host', '--host-version=0.2.2-rc.1']) {
    assert.throws(() => parseArgs(['--release', '/r', '--profile', 'heluo-desktop', flag]), { code: 'BAD_ARGUMENT' }, flag);
  }
  assert.equal('installHost' in options, false);
  assert.equal('hostVersion' in options, false);
  assert.equal(DEFAULT_HOST_VERSION, readDshVersion(TOOL_ROOT), '默认宿主版本必须等于仓库基线（发行默认宿主检查）');
});

test('parseArgs 只接受 heluo-desktop：web、auto、官方 desktop 与自定义名一律拒绝', () => {
  for (const name of ['web', 'auto', 'desktop', 'uat', 'uat-2', 'qa1', 'sdk', '../sdk', 'Web', 'heluo-desktop ', '']) {
    const argv = ['--release', '/r', '--profile', name];
    const expected = name === '' || name.startsWith('-') ? 'BAD_ARGUMENT' : 'PROFILE_INVALID';
    assert.throws(() => parseArgs(argv), (error) => error instanceof InitError && error.code === expected, JSON.stringify(argv));
    assert.throws(() => parseArgs(['--release', '/r', `--profile=${name}`]), (error) => error instanceof InitError, JSON.stringify(name));
  }
  // 维护入口同样只认 heluo-desktop。
  for (const argv of [
    ['--prepare-desktop-rollback', '--profile', 'web', '--maintenance'],
    ['--prepare-desktop-rollback', '--maintenance'],
    ['--unregister-cli', '--profile', 'web'],
    ['--unregister-cli'],
  ]) {
    assert.throws(() => parseArgs(argv), { code: 'BAD_ARGUMENT' }, JSON.stringify(argv));
  }
  assert.throws(() => parseArgs(['--release', '/r']), { code: 'BAD_ARGUMENT' }, '缺少 --profile');
});

test('runInit 对 web、auto 与官方 desktop 目标 fail closed，不改动任何 profile', async (t) => {
  const root = tempRoot(t);
  const { dir } = writeRelease(root);
  const dshPath = writeDsh(root);
  writeProfile(root);
  const { home, profileDir } = writeProfile(root, { profile: 'web' });
  const before = readdirSync(profileDir);
  for (const name of ['web', 'auto', 'desktop']) {
    const outcome = await runInit({
      argv: ['--release', dir, '--profile', name, '--dsh', dshPath],
      env: {},
      home,
      exec: async () => assert.fail(`${name} 被拒绝后不得调用 exec`),
    });
    assert.equal(outcome.code, 1, name);
    assert.equal(outcome.result.error.code, 'PROFILE_INVALID', name);
    assert.match(outcome.result.error.next, /heluo-desktop/u);
  }
  assert.deepEqual(readdirSync(profileDir), before, '被拒绝的调用不改动已有 web profile');
  assert.equal(existsSync(join(home, '.dsh', 'profiles', 'auto')), false);
  assert.equal(existsSync(join(home, '.dsh', 'profiles', 'desktop')), false);
});

test('runInit 不再安装官方宿主：PATH 与 --dsh 都没有 dsh 就停下', async (t) => {
  const root = tempRoot(t);
  const { dir } = writeRelease(root);
  const { home, profileDir } = writeProfile(root);
  const bin = writeBarePath(root);
  const calls = [];
  const outcome = await runInit({
    argv: ['--release', dir, '--profile', 'heluo-desktop'],
    env: { PATH: bin },
    home,
    exec: async (command, args) => {
      calls.push({ command, args });
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error.code, 'DSH_MISSING');
  assert.doesNotMatch(outcome.result.error.next, /--install-host/u);
  assert.deepEqual(calls, [], '未找到 dsh 时不得执行任何命令，更不得用 npm 安装宿主');
  assert.deepEqual(readdirSync(profileDir), ['package.json']);
});

test('runInit 首启时从官方 web 模板创建缺失的 heluo-desktop profile', async (t) => {
  const root = tempRoot(t);
  const { dir } = writeRelease(root);
  const dshPath = writeDsh(root);
  const home = join(root, 'home');
  const dshHome = join(home, '.dsh');
  const profileDir = join(dshHome, 'profiles', 'heluo-desktop');
  const calls = [];
  const exec = async (bin, args, options) => {
    calls.push({ bin, args, options });
    if (args[0] === 'plugin') {
      const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
      manifest.dependencies = { ...manifest.dependencies, [ENTRY_PACKAGE]: `file:${args[4]}` };
      manifest.dsh = { profile: { bundles: [ENTRY_PACKAGE] } };
      writeFileSync(join(profileDir, 'package.json'), JSON.stringify(manifest));
      const installed = join(profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'));
      mkdirSync(installed, { recursive: true });
      writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: ENTRY_PACKAGE, version: '0.1.0' }));
      return { code: 0, stdout: 'added', stderr: '' };
    }
    if (args.includes('--from-default-profile')) {
      mkdirSync(profileDir, { recursive: true });
      writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
        name: 'dsh-profile-heluo-desktop', private: true, dsh: { profile: { bundles: [] } }, dependencies: {},
      }));
    }
    return { code: 0, stdout: JSON.stringify({ plugins: [{ name: ENTRY_PACKAGE }] }), stderr: '' };
  };
  const outcome = await runInit({
    argv: ['--release', dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host', '--json'],
    env: { DSH_HOME: dshHome, PATH: writeBarePath(root) },
    home,
    exec,
  });
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'installed');
  assert.equal(outcome.result.profile, 'heluo-desktop');
  assert.deepEqual(calls[0].args, ['--profile', 'heluo-desktop', '--from-default-profile', 'web', '--dump-config']);
  assert.equal(calls[0].options.env.DSH_HOME, dshHome);
  assert.ok(calls.some((call) => call.args[0] === 'plugin' && call.args[1] === '--profile' && call.args[2] === 'heluo-desktop'));
});

test('runInit 对缺少 --profile 的调用 fail closed', async (t) => {
  const root = tempRoot(t);
  const { dir } = writeRelease(root);
  const outcome = await runInit({
    argv: ['--release', dir, '--dsh', writeDsh(root)],
    env: {},
    home: join(root, 'home'),
    exec: async () => assert.fail('缺少 --profile 时不得调用 exec'),
  });
  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error.code, 'BAD_ARGUMENT');
});

test('parseArgs 对缺参、未知参数、非法 profile 与非法摘要 fail-closed', () => {
  const cases = [
    { argv: [], code: 'BAD_ARGUMENT' },
    { argv: ['--release', '/r'], code: 'BAD_ARGUMENT' },
    { argv: ['--release', '/r', '--profile'], code: 'BAD_ARGUMENT' },
    { argv: ['--release', '/r', '--profile', '../sdk'], code: 'PROFILE_INVALID' },
    { argv: ['--release', '/r', '--profile', 'heluo-desktop', '--sha256', 'xyz'], code: 'DIGEST_INVALID' },
    { argv: ['--release', '/r', '--bogus'], code: 'BAD_ARGUMENT' },
    { argv: ['--release', '/r', '--profile', 'heluo-desktop', '--install-host'], code: 'BAD_ARGUMENT' },
    { argv: ['--release', '/r', '--profile', 'heluo-desktop', '--host-version', '0.2.2-rc.5'], code: 'BAD_ARGUMENT' },
  ];
  for (const { argv, code } of cases) {
    assert.throws(() => parseArgs(argv), (error) => error instanceof InitError && error.code === code, JSON.stringify(argv));
  }
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['--release', '/r', '--profile', 'heluo-desktop']).dryRun, false);
});

test('dshHomeOf 以 DSH_HOME 优先，空白回落到 ~/.dsh', () => {
  assert.equal(dshHomeOf({ DSH_HOME: '/custom/dsh' }, '/tmp/u'), '/custom/dsh');
  assert.equal(dshHomeOf({ DSH_HOME: '  ' }, '/tmp/u'), join('/tmp/u', '.dsh'));
  assert.equal(dshHomeOf({}, '/tmp/u'), join('/tmp/u', '.dsh'));
});

test('locateDsh 只接受可执行文件，空 PATH 返回 null', (t) => {
  const root = tempRoot(t);
  assert.equal(locateDsh({ PATH: '' }), null);
  assert.equal(locateDsh({}), null);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const name = process.platform === 'win32' ? 'dsh.exe' : 'dsh';
  writeFileSync(join(bin, name), '#!/bin/sh\nexit 0\n');
  if (process.platform !== 'win32') assert.equal(locateDsh({ PATH: bin }), null);
  chmodSync(join(bin, name), 0o755);
  assert.equal(locateDsh({ PATH: bin }), join(bin, name));
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'dsh.cmd'), 'rem shim');
    assert.notEqual(locateDsh({ PATH: bin }), join(bin, 'dsh.cmd'));
  }
});

test('resolveDshLaunch 解析 npm 的 dsh.cmd，用 node 直接运行 JS 入口', (t) => {
  const root = tempRoot(t);
  const bin = join(root, 'bin');
  const entry = join(bin, 'node_modules', '@deepseek', 'harness', 'bin', 'dsh.js');
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, '// dsh entry\n');
  const shim = join(bin, 'dsh.cmd');
  writeFileSync(shim, [
    '@ECHO off',
    'SETLOCAL',
    'CALL :find_dp0',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@deepseek\\harness\\bin\\dsh.js" %*',
  ].join('\r\n'));

  assert.equal(shimEntryOf(shim), entry);
  assert.deepEqual(resolveDshLaunch(shim, 'win32'), { bin: process.execPath, prefix: [entry] });

  const located = locateDshLaunch({ PATH: bin }, 'win32');
  assert.equal(located.path, shim);
  assert.deepEqual({ bin: located.bin, prefix: located.prefix }, { bin: process.execPath, prefix: [entry] });
});

test('resolveDshLaunch 对不可解析、越界或非文件 shim fail closed', (t) => {
  const root = tempRoot(t);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const outside = join(root, 'outside.js');
  writeFileSync(outside, '// outside\n');

  const unparsable = join(bin, 'dsh.cmd');
  writeFileSync(unparsable, 'rem shim without a JS target');
  assert.equal(shimEntryOf(unparsable), null);
  assert.equal(resolveDshLaunch(unparsable, 'win32'), null);

  const traversal = join(bin, 'dsh.bat');
  writeFileSync(traversal, '"%dp0%\\..\\outside.js" %*');
  assert.equal(shimEntryOf(traversal), null);
  assert.equal(resolveDshLaunch(traversal, 'win32'), null);

  assert.equal(resolveDshLaunch(join(bin, 'missing.cmd'), 'win32'), null);
});

test('resolveDshLaunch 与 locateDsh 对原生 .exe 保持直接执行，且不跨平台误判', (t) => {
  const root = tempRoot(t);
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, 'dsh.exe');
  writeFileSync(exe, 'MZ');
  assert.deepEqual(resolveDshLaunch(exe, 'win32'), { bin: exe, prefix: [] });
  assert.deepEqual(resolveDshLaunch(exe, 'linux'), null);
  assert.equal(locateDsh({ PATH: bin }, 'win32'), exe);
});

test('locateNpmLaunch 在 Windows 上固定选 npm-cli.js，不落到 npm-prefix.js', (t) => {
  const root = tempRoot(t);
  const bin = join(root, 'npm-bin');
  const cli = join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '');
  writeFileSync(join(bin, 'node_modules', 'npm', 'bin', 'npm-prefix.js'), '');
  writeFileSync(join(bin, 'npm.cmd'), '@ECHO OFF\n"%dp0%\\node.exe" "%dp0%\\node_modules\\npm\\bin\\npm-prefix.js" %*\n');

  const launch = locateNpmLaunch({ PATH: bin }, 'win32');
  assert.notEqual(launch, null);
  assert.deepEqual(launch.prefix, [cli]);

  assert.equal(locateNpmLaunch({ PATH: join(root, 'empty') }, 'win32'), null);
});

test('sha256File 输出 hex 小写', (t) => {
  const root = tempRoot(t);
  const path = join(root, 'bytes');
  writeFileSync(path, 'abc');
  assert.equal(sha256File(path), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('readPrivateRelease 核验 sidecar 与 tgz，逐项 fail-closed', (t) => {
  const root = tempRoot(t);
  const valid = writeRelease(root);
  const release = readPrivateRelease(valid.dir);
  assert.equal(release.version, '0.1.0');
  assert.equal(release.tarballPath, valid.tarballPath);
  assert.equal(release.sha256, sha256File(valid.tarballPath));

  const missing = join(root, 'missing');
  assert.throws(() => readPrivateRelease(missing), (error) => error.code === 'RELEASE_MISSING');

  const withoutSidecar = join(root, 'no-sidecar');
  mkdirSync(withoutSidecar, { recursive: true });
  assert.throws(() => readPrivateRelease(withoutSidecar), (error) => error.code === 'SIDECAR_MISSING');

  const checks = [
    { label: 'schema', mutate: (meta) => { meta.schema = 'heluo-private-release/2'; }, code: 'SIDECAR_INVALID' },
    { label: 'entry', mutate: (meta) => { meta.entry.name = '@heluo/forge-plugin-devops'; }, code: 'SIDECAR_INVALID' },
    { label: 'secret', mutate: (meta) => { meta.config.secretEmbedded = true; }, code: 'SECRET_BUNDLE_INCOMPLETE' },
    { label: 'traversal', mutate: (meta) => { meta.tarball.name = '../escape.tgz'; }, code: 'SIDECAR_INVALID' },
    { label: 'digest-format', mutate: (meta) => { meta.tarball.sha256 = 'nope'; }, code: 'SIDECAR_INVALID' },
    { label: 'bytes', mutate: (meta) => { meta.tarball.bytes = meta.tarball.bytes + 1; }, code: 'TARBALL_MISMATCH' },
    { label: 'digest', mutate: (meta) => { meta.tarball.sha256 = HEX('c'); }, code: 'SIDECAR_DIGEST_MISMATCH' },
    { label: 'missing-tarball', mutate: (meta) => { meta.tarball.name = 'gone.tgz'; }, code: 'TARBALL_MISSING' },
  ];
  for (const { label, mutate, code } of checks) {
    const dir = join(root, `case-${label}`);
    mkdirSync(dir, { recursive: true });
    const bytes = Buffer.from(`payload-${label}`);
    const name = 'forge-enterprise-0.1.0.tgz';
    writeFileSync(join(dir, name), bytes);
    const metadata = {
      schema: RELEASE_SCHEMA,
      entry: { name: ENTRY_PACKAGE, version: '0.1.0' },
      config: { keys: [], secretEmbedded: false },
      tarball: { name, sha256: sha256File(join(dir, name)), bytes: bytes.length },
    };
    mutate(metadata, dir);
    writeFileSync(join(dir, METADATA_FILE), JSON.stringify(metadata));
    assert.throws(() => readPrivateRelease(dir), (error) => error.code === code, label);
  }
});

test('inspectProfile 只读已有 profile，缺失/损坏分别报错', (t) => {
  const root = tempRoot(t);
  assert.throws(
    () => inspectProfile({ profile: 'heluo-desktop', env: { DSH_HOME: join(root, 'home', '.dsh') }, home: join(root, 'home') }),
    (error) => error.code === 'PROFILE_MISSING' && /首启/.test(error.next),
  );
  assert.throws(() => inspectProfile({ profile: '../sdk', env: {}, home: root }), (error) => error.code === 'PROFILE_INVALID');
  // 官方 desktop、web 与自定义名都不是本安装器管理的 profile。
  for (const name of ['desktop', 'web', 'auto', 'uat']) {
    assert.throws(() => inspectProfile({ profile: name, env: {}, home: root }), (error) => error.code === 'PROFILE_INVALID', name);
  }

  const { home, manifestPath } = writeProfile(root);
  const profile = inspectProfile({ profile: 'heluo-desktop', env: { DSH_HOME: join(home, '.dsh') }, home });
  assert.equal(profile.name, 'heluo-desktop');
  assert.equal(profile.manifestPath, manifestPath);

  writeFileSync(manifestPath, '{not json');
  assert.throws(() => inspectProfile({ profile: 'heluo-desktop', env: { DSH_HOME: join(home, '.dsh') }, home }), (error) => error.code === 'PROFILE_INVALID');
});

test('runInit 安装成功：argv 逐字、shell:false、L2 核验、mounted=unknown', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root);
  const dshPath = writeDsh(root);
  const { exec, calls } = fakeExec({ profileDir });

  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--sha256', sha256File(release.tarballPath), '--dsh', dshPath],
    env: { DSH_HOME: join(home, '.dsh'), PATH: writePnpm(root) },
    home,
    exec,
  });

  assert.equal(outcome.code, 0);
  assert.equal(outcome.result.status, 'installed');
  assert.equal(outcome.result.mounted, 'unknown');
  assert.deepEqual(outcome.result.verified, { exitCode: 0, dumpConfig: true, profileAligned: true });
  assert.equal(outcome.result.artifact.identity, 'confirmed');
  assert.equal(calls.length, 2, 'heluo-desktop 是自定义名：先 add，再核验；官方 desktop 的写前探测已随该目标退役');
  assert.equal(calls[0].bin, dshPath);
  assert.deepEqual(calls[0].args, ['plugin', '--profile', 'heluo-desktop', 'add', release.tarballPath]);
  assert.equal(calls[0].options.shell, false);
  assert.deepEqual(calls[1].args, ['--profile', 'heluo-desktop', '--dump-config']);
  assert.equal(calls[1].options.shell, false);
  assert.ok(outcome.lines.some((line) => line.includes('mounted=unknown')));
  assert.ok(outcome.lines.every((line) => !line.includes('secret')));
  // 第 19 条：启动器传入的 --sha256 是同一 tgz 的自算值，必须标成自证，不能冒充独立口径。
  assert.ok(
    outcome.lines.some((line) => line.includes('摘要') && line.includes('自证')),
    '摘要来源必须如实标注自证',
  );
  assert.ok(outcome.lines.every((line) => !line.includes('独立口径')), '自算摘要不得标成独立口径');
});

test('缺 pnpm 时用 npm 补装，并把 pnpm 目录注入安装子进程 PATH', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root);
  const dshPath = writeDsh(root);
  const bin = join(root, 'bin-npm');
  mkdirSync(bin, { recursive: true });
  const npm = join(bin, 'npm');
  writeFileSync(npm, '#!/bin/sh\nexit 0\n');
  chmodSync(npm, 0o755);
  const inner = fakeExec({ profileDir });
  const calls = [];
  const exec = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === npm) {
      const pnpm = join(bin, 'pnpm');
      writeFileSync(pnpm, '#!/bin/sh\nexit 0\n');
      chmodSync(pnpm, 0o755);
      return { code: 0, stdout: 'added 1 package', stderr: '' };
    }
    return inner.exec(command, args, options);
  };

  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env: { DSH_HOME: join(home, '.dsh'), PATH: bin },
    home,
    exec,
  });

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.deepEqual(calls[0].args, ['install', '-g', 'pnpm']);
  const add = calls.find((call) => call.args[0] === 'plugin');
  assert.ok(add !== undefined, '应执行 dsh plugin add');
  assert.ok(add.options.env.PATH.startsWith(`${bin}${process.platform === 'win32' ? ';' : ':'}`));
  assert.ok(outcome.lines.some((line) => line.includes('npm install -g pnpm')));
});

/** 一个既没有 pnpm 也没有 npm 的 PATH 目录：没有开发环境的员工机器就是这个样子。 */
function writeBarePath(root) {
  const dir = join(root, 'bare-bin');
  mkdirSync(dir, { recursive: true });
  return dir;
}

test('--pnpm-from-host：PATH 上没有 pnpm 也没有 npm 时照常安装，不查找、不补装', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root);
  const dshPath = writeDsh(root);
  const env = { DSH_HOME: join(home, '.dsh'), PATH: writeBarePath(root) };
  const base = ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath];

  // The same machine without the flag: the installer stops for the missing tool, before any install.
  const plain = fakeExec({ profileDir });
  const stopped = await runInit({ argv: base, env, home, exec: plain.exec });
  assert.equal(stopped.result.error.code, 'PNPM_REQUIRED');
  assert.equal(existsSync(join(profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'))), false, '缺工具时不得写入');

  // With the flag the tool is the host's: nothing is looked up, nothing is installed, the plugin is.
  const { exec, calls } = fakeExec({ profileDir });
  const outcome = await runInit({ argv: [...base, '--pnpm-from-host'], env, home, exec });
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'installed');
  assert.ok(calls.length > 0 && calls.every((call) => call.bin === dshPath), '只启动宿主，不启动任何补装命令');
  assert.equal(calls.some((call) => call.args[0] === 'install'), false, '不得执行 npm install -g pnpm');
  const add = calls.find((call) => call.args[0] === 'plugin');
  assert.ok(add !== undefined, '应执行 dsh plugin add');
  // PATH reaches dsh exactly as it was handed over: no directory is put in front of it.
  assert.equal(add.options.env.PATH, env.PATH);
  // The conclusion says where the tool came from, so the log does not read as if PATH had been searched.
  assert.ok(outcome.lines.includes(PNPM_FROM_HOST_LINE), '结论须写明 pnpm 由宿主提供');
});

test('--pnpm-from-host 演练：写明工具来源，不执行安装，也不要求 PATH 上有 pnpm', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root);
  const dshPath = writeDsh(root);
  const { exec, calls } = fakeExec({ profileDir });
  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host', '--dry-run', '--json'],
    env: { DSH_HOME: join(home, '.dsh'), PATH: writeBarePath(root) },
    home,
    exec,
  });
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'dry-run');
  assert.ok(outcome.lines.includes(PNPM_FROM_HOST_LINE));
  assert.equal(calls.some((call) => call.args[0] === 'plugin'), false, '演练不得安装');
});

test('parseArgs：--pnpm-from-host 是布尔开关，缺省关闭，不带值', () => {
  const base = ['--release', '/r', '--profile', 'heluo-desktop'];
  assert.equal(parseArgs(base).pnpmFromHost, false);
  assert.equal(parseArgs([...base, '--pnpm-from-host']).pnpmFromHost, true);
  assert.throws(() => parseArgs([...base, '--pnpm-from-host=true']), (error) => error.code === 'BAD_ARGUMENT' && /未知参数/u.test(error.message));
  assert.throws(() => parseArgs([...base, '--pnpm']), (error) => error.code === 'BAD_ARGUMENT' && /未知参数/u.test(error.message));
  assert.ok(USAGE.includes('--pnpm-from-host'), '用法说明须列出该参数');
});

test('parseArgs：--reinstall-on-store-mismatch 是布尔开关，缺省关闭，不带值', () => {
  const base = ['--release', '/r', '--profile', 'heluo-desktop'];
  assert.equal(parseArgs(base).reinstallOnStoreMismatch, false);
  assert.equal(parseArgs([...base, '--reinstall-on-store-mismatch']).reinstallOnStoreMismatch, true);
  assert.throws(() => parseArgs([...base, '--reinstall-on-store-mismatch=true']), (error) => error.code === 'BAD_ARGUMENT' && /未知参数/u.test(error.message));
  assert.ok(USAGE.includes('--reinstall-on-store-mismatch'), '用法说明须列出该参数');
  assert.ok(USAGE.includes('PROFILE_STORE_MISMATCH'), '用法说明须写明不带该参数时的结论');
});

/**
 * pnpm 在「由另一个 store 链接的 node_modules」上拒绝继续安装时的输出：错误码在输出前部，
 * 末尾几行只剩通用提示。结论若只看末尾，员工看到的就是「换一个 store 或重装依赖」，
 * 看不出是哪一个 profile 出的问题。
 */
const STORE_MISMATCH_STDERR = [
  'Error: ERR_PNPM_UNEXPECTED_STORE',
  '  × adding a new package',
  '  ╰─▶ Unexpected store location',
  '  help: The dependencies at "/dsh/profiles/p/node_modules" are currently linked from the store at "/storeA/v11".',
  '        If you want to use the new store location, reinstall your dependencies with "pnpm install".',
  '        (This error may happen if the node_modules was installed with a different major version of pnpm)',
].join('\n');

const OWNED_PROFILE = 'heluo-desktop';
const anotherStore = (root) => join(root, 'another-pnpm', 'store', 'v10');

/**
 * 一个「被另一个 pnpm 装过」的 profile：node_modules 里留着那份 pnpm 的记录和别的插件。
 * `installedVersion` 给出时，profile 的清单已登记旧版本的企业插件（升级走卸载那一步）。
 */
function seedForeignProfile(root, { installedVersion = null } = {}) {
  const seeded = writeProfile(root, {
    profile: OWNED_PROFILE,
    ...(installedVersion === null
      ? {}
      : { installedVersion, dependencies: { [ENTRY_PACKAGE]: 'file:/old/forge-enterprise-0.0.9.tgz' }, bundles: [ENTRY_PACKAGE] }),
  });
  const modules = join(seeded.profileDir, 'node_modules');
  mkdirSync(modules, { recursive: true });
  writeFileSync(
    join(modules, '.modules.yaml'),
    JSON.stringify({ layoutVersion: 5, nodeLinker: 'hoisted', packageManager: 'pnpm@10.0.0', storeDir: anotherStore(root) }),
  );
  mkdirSync(join(modules, 'other-plugin'), { recursive: true });
  writeFileSync(join(modules, 'other-plugin', 'package.json'), '{"name":"other-plugin"}');
  mkdirSync(join(modules, '.pnpm', 'other-plugin@1.0.0', 'node_modules', 'other-plugin'), { recursive: true });
  writeFileSync(join(modules, '.pnpm', 'other-plugin@1.0.0', 'node_modules', 'other-plugin', 'index.js'), 'module.exports = 1;');
  // pnpm 的布局里链接可以指向 profile 之外：清空 node_modules 不得进入它的目标。
  const outside = join(root, 'outside');
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'keep.txt'), 'keep');
  symlinkSync(outside, join(modules, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  return { ...seeded, modules, outside };
}

/**
 * 宿主替身：见到别的 pnpm 留下的记录，就对 `actions` 里的包操作报 store 不一致
 * （`forever` 时清空之后也照报），其余交给 `fakeExec`。
 */
function hostOverForeignStore({ profileDir, actions = ['add'], forever = false }) {
  const inner = fakeExec({ profileDir });
  const record = join(profileDir, 'node_modules', '.modules.yaml');
  const calls = [];
  const exec = async (bin, args, options) => {
    calls.push({ bin, args, options });
    const refused = args[0] === 'plugin' && actions.includes(args[3]) && (forever || existsSync(record));
    return refused ? { code: 1, stdout: '', stderr: STORE_MISMATCH_STDERR } : inner.exec(bin, args, options);
  };
  const packageActions = () => calls.filter((call) => call.args[0] === 'plugin').map((call) => call.args[3]);
  return { exec, calls, packageActions };
}

const ownedRun = (release, dshPath, home, extra, exec) => runInit({
  argv: ['--release', release.dir, '--profile', OWNED_PROFILE, '--dsh', dshPath, '--pnpm-from-host', ...extra],
  env: { DSH_HOME: join(home, '.dsh'), PATH: writeBarePath(home) },
  home,
  exec,
});

test('an installer that cannot withdraw a managed CLI target leaves the installed profile untouched', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root, { version: '0.2.0' });
  const { home, profileDir, manifestPath } = writeProfile(root, {
    profile: 'heluo-desktop', installedVersion: '0.1.0', bundles: [ENTRY_PACKAGE],
  });
  const target = join(profileDir, '.heluo-iam-cli-target.json');
  writeFileSync(target, JSON.stringify({ schema: 1, session: 'desktop', profileDir }));
  const manifestBefore = readFileSync(manifestPath);
  const registry = process.platform === 'darwin'
    ? join(home, 'Library', 'Application Support', 'HeluoForge', 'cli') : join(home, '.local', 'share', 'heluo-forge', 'cli');
  mkdirSync(dirname(registry), { recursive: true });
  writeFileSync(registry, 'registry unavailable');
  const { exec, calls } = fakeExec({ profileDir, version: '0.2.0' });
  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', writeDsh(root), '--pnpm-from-host', '--json'],
    cli: { session: 'desktop', assetsRoot: root, node: process.execPath },
    env: { DSH_HOME: join(home, '.dsh') }, home, exec,
  });
  assert.equal(outcome.result.error?.code, 'IAM_CLI_TARGET_UNAVAILABLE');
  assert.equal(calls.some(({ args }) => args[0] === 'plugin'), false);
  assert.deepEqual(readFileSync(manifestPath), manifestBefore);
  assert.equal(existsSync(target), true);
});

test('a CLI registry failure during initial installation leaves the installed plugin usable', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root, { profile: 'heluo-desktop' });
  const registry = process.platform === 'darwin'
    ? join(home, 'Library', 'Application Support', 'HeluoForge', 'cli') : join(home, '.local', 'share', 'heluo-forge', 'cli');
  mkdirSync(dirname(registry), { recursive: true });
  writeFileSync(registry, 'registry unavailable');
  const { exec } = fakeExec({ profileDir });
  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', writeDsh(root), '--pnpm-from-host', '--json'],
    cli: { session: 'desktop', assetsRoot: root, node: process.execPath },
    env: { DSH_HOME: join(home, '.dsh') }, home, exec,
  });
  assert.equal(outcome.code, 0);
  assert.equal(outcome.result.status, 'installed');
  assert.deepEqual(outcome.result.verified, { exitCode: 0, dumpConfig: true, profileAligned: true });
  assert.deepEqual(outcome.result.cli, { status: 'unavailable', code: 'IAM_CLI_TARGET_UNAVAILABLE' });
  assert.equal(existsSync(join(profileDir, '.heluo-iam-cli-target.json')), false);
});

test('pnpm store 不一致且未获修复授权：PROFILE_STORE_MISMATCH 带出 profile 与记录的 store，不重试、不动 node_modules', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir, modules, outside } = seedForeignProfile(root);
  const host = hostOverForeignStore({ profileDir });

  const outcome = await ownedRun(release, writeDsh(root), home, ['--json'], host.exec);

  assert.equal(outcome.code, 1);
  // 不是笼统的 INSTALL_FAILED：错误码本身说出是哪一类问题。
  assert.equal(outcome.result.error.code, 'PROFILE_STORE_MISMATCH');
  assert.ok(outcome.result.error.message.includes(`profile「${OWNED_PROFILE}」的 node_modules 由另一个 pnpm store 装入`), outcome.result.error.message);
  assert.ok(outcome.result.error.message.includes(`（记录的 store：${anotherStore(root)}）`), '带出这份 node_modules 当初链接的 store');
  assert.match(outcome.result.error.next, new RegExp(`删除 profiles[/\\\\]${OWNED_PROFILE}[/\\\\]node_modules 后重跑`, 'u'));
  // 没有授权就只试这一次：不清空，不重试。
  assert.deepEqual(host.packageActions(), ['add']);
  assert.equal(existsSync(join(modules, '.modules.yaml')), true, '未获授权不得动 node_modules');
  assert.equal(existsSync(join(modules, 'other-plugin', 'package.json')), true);
  assert.equal(existsSync(join(modules, 'linked')), true);
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'keep');
});

test('--reinstall-on-store-mismatch：清空 node_modules 后重试一次装上；链接只删链接，不进入目标', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir, modules, outside } = seedForeignProfile(root);
  const host = hostOverForeignStore({ profileDir });

  const outcome = await ownedRun(release, writeDsh(root), home, ['--reinstall-on-store-mismatch', '--json'], host.exec);

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'installed');
  // 同一条命令试了两次：第一次被拒，清空后第二次通过。
  assert.deepEqual(host.packageActions(), ['add', 'add']);
  assert.equal(existsSync(join(modules, '.modules.yaml')), false);
  assert.equal(existsSync(join(modules, 'other-plugin')), false, '别的 pnpm 留下的插件随 node_modules 一起清掉');
  assert.equal(existsSync(join(modules, '.pnpm')), false, '嵌套目录逐层删除');
  assert.equal(existsSync(join(modules, 'linked')), false, '链接本身被删除');
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'keep', '链接的目标原样保留');
  assert.equal(existsSync(join(modules, ...ENTRY_PACKAGE.split('/'), 'package.json')), true, '重试后插件装上了');
  // 结论写明修复发生过：读日志的人能看出 node_modules 被清过。
  assert.ok(outcome.lines.includes(REINSTALL_LINE));
  assert.ok(outcome.lines.includes(`已清空 profiles/${OWNED_PROFILE}/node_modules`), outcome.lines.join('\n'));
  assert.ok(
    outcome.warnings.some((line) => line.startsWith(`warn: 已按 --reinstall-on-store-mismatch 清空 profiles/${OWNED_PROFILE}/node_modules`)),
    outcome.warnings.join('\n'),
  );
});

test('--reinstall-on-store-mismatch：卸载旧版本时遇到 store 不一致，清空后重试卸载，再安装', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = seedForeignProfile(root, { installedVersion: '0.0.9' });
  const host = hostOverForeignStore({ profileDir, actions: ['remove'] });

  const outcome = await ownedRun(release, writeDsh(root), home, ['--reinstall-on-store-mismatch', '--json'], host.exec);

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'installed');
  assert.equal(outcome.result.previousVersion, '0.0.9');
  assert.deepEqual(host.packageActions(), ['remove', 'remove', 'add']);
});

test('--reinstall-on-store-mismatch：清空后重试仍报 store 不一致，以 PROFILE_STORE_MISMATCH 停止，不再修复第二次', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir, modules } = seedForeignProfile(root);
  const host = hostOverForeignStore({ profileDir, forever: true });

  const outcome = await ownedRun(release, writeDsh(root), home, ['--reinstall-on-store-mismatch', '--json'], host.exec);

  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error.code, 'PROFILE_STORE_MISMATCH');
  assert.match(outcome.result.error.message, /清空 profiles\/heluo-desktop\/node_modules 重试后 pnpm 仍报 store 不一致/u);
  assert.match(outcome.result.error.next, /pnpm 配置（store-dir、PNPM_HOME）/u);
  assert.deepEqual(host.packageActions(), ['add', 'add'], '只修复一次');
  assert.equal(existsSync(join(modules, 'other-plugin')), false, '修复那一次确实清空了');
});

test('--reinstall-on-store-mismatch：node_modules 本身是链接时不清空，链接与它指向的内容都原样', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root, { profile: OWNED_PROFILE });
  const foreign = join(root, 'foreign-node-modules');
  mkdirSync(foreign, { recursive: true });
  writeFileSync(join(foreign, '.modules.yaml'), JSON.stringify({ storeDir: anotherStore(root) }));
  writeFileSync(join(foreign, 'keep.txt'), 'keep');
  const link = join(profileDir, 'node_modules');
  symlinkSync(foreign, link, 'dir');
  const host = hostOverForeignStore({ profileDir });

  const outcome = await ownedRun(release, writeDsh(root), home, ['--reinstall-on-store-mismatch', '--json'], host.exec);

  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error.code, 'PROFILE_RESET_FAILED');
  assert.match(outcome.result.error.message, /node_modules 是链接或不是目录，未清空/u);
  assert.deepEqual(host.packageActions(), ['add'], '清不了就不重试');
  assert.equal(lstatSync(link).isSymbolicLink(), true, '链接本身未被删除');
  assert.equal(existsSync(join(foreign, '.modules.yaml')), true);
  assert.equal(readFileSync(join(foreign, 'keep.txt'), 'utf8'), 'keep');
});

test('--reinstall-on-store-mismatch 演练：写明修复已获准，不执行任何命令', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home } = writeProfile(root, { profile: OWNED_PROFILE });
  const outcome = await ownedRun(release, writeDsh(root), home, ['--reinstall-on-store-mismatch', '--dry-run', '--json'], async () => assert.fail('演练不得调用 exec'));
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'dry-run');
  assert.ok(outcome.lines.includes(REINSTALL_LINE));
});

test('parseArgs：--pnpm-store 接受绝对目录、拒绝相对与缺值；能力清单只列真实存在的参数', () => {
  const base = ['--release', '/r', '--profile', 'heluo-desktop'];
  assert.equal(parseArgs(base).pnpmStore, undefined);
  assert.equal(parseArgs([...base, '--pnpm-store', '/store/v10']).pnpmStore, '/store/v10');
  assert.throws(() => parseArgs([...base, '--pnpm-store', 'store/v10']), (error) => error.code === 'BAD_ARGUMENT' && /绝对目录/.test(error.message));
  assert.throws(() => parseArgs([...base, '--pnpm-store']), (error) => error.code === 'BAD_ARGUMENT' && /需要一个值/.test(error.message));
  assert.ok(USAGE.includes('--pnpm-store'), '用法说明须列出该参数');
  // The capability list the shell probes names the arguments the parser really accepts.
  // 桌面专用项不是命令行参数：CLI 登记、登录 PATH 判定、等待 IAM 的首启、延后登记与分步计时。
  const desktopOptions = new Set(['iam-cli-registration', 'login-path', 'defer-iam-discovery', 'separate-archive-storage', 'defer-cli', 'split-cli-registration', 'defer-toolchain', 'runtime-patch', 'timings', 'desktop-xiaoyuan', 'extensions', 'progress', 'toolchain-exec', 'startup-cli']);
  const flags = CAPABILITIES.filter((capability) => !desktopOptions.has(capability));
  assert.ok(CAPABILITIES.includes('iam-cli-registration'), 'the shell can request user CLI registration');
  assert.deepEqual(flags, ['pnpm-from-host', 'reinstall-on-store-mismatch', 'pnpm-store', 'engineering', 'maintenance', 'preserve-engineering-state', 'reinstall-without-rollback', 'restore-dsh-state', 'network-zone']);
  for (const capability of flags) {
    const argv = capability === 'pnpm-store'
      ? [...base, '--pnpm-store', '/store/v10']
      : capability === 'engineering'
        ? [...base, '--engineering', '/eng']
        : capability === 'network-zone'
          ? [...base, '--network-zone', 'office']
          : capability === 'restore-dsh-state'
            ? ['--restore-dsh-state', '/snap', '--profile', 'heluo-desktop', '--maintenance']
            : [...base, `--${capability}`];
    assert.ok(parseArgs(argv) !== undefined, `${capability}必须是安装器真实接受的参数`);
  }
});

test('storePreflight 与 normalizedStoreDirectory：声明了才比对，比对按归一化路径，读不出时如实说', (t) => {
  const root = tempRoot(t);
  const profile = { dir: root, name: 'p' };
  // 未声明（终端形态）与空值都不比对。
  assert.equal(storePreflight(profile, {}), null);
  assert.equal(storePreflight(profile, { pnpmStore: '' }), null);
  // profile 没有记录 store：全新或已清空。
  assert.deepEqual(storePreflight(profile, { pnpmStore: '/store/v10' }), { verdict: 'absent', provided: '/store/v10', providedLabel: '/store/v10' });
  // 记录了且一致：斜杠尾与已存在目录的真实路径不构成差异。
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  writeFileSync(join(root, 'node_modules', '.modules.yaml'), JSON.stringify({ storeDir: join(root, 'store', 'v10') }));
  assert.deepEqual(storePreflight(profile, { pnpmStore: `${join(root, 'store', 'v10')}/` }), { verdict: 'consistent', provided: join(root, 'store', 'v10'), providedLabel: `${join(root, 'store', 'v10')}/`, recorded: join(root, 'store', 'v10') });
  // 记录了且不一致。
  const mismatch = storePreflight(profile, { pnpmStore: join(root, 'host-store', 'v10') });
  assert.equal(mismatch.verdict, 'mismatch');
  assert.equal(mismatch.recorded, join(root, 'store', 'v10'));
  // 归一化：非字符串与空白读不出；斜杠尾按归一化收敛。
  assert.equal(normalizedStoreDirectory(42), null);
  assert.equal(normalizedStoreDirectory(null), null);
  assert.equal(normalizedStoreDirectory('  '), null);
  assert.equal(normalizedStoreDirectory('/store/a/'), normalizedStoreDirectory('/store/a'));
});

test('--pnpm-store 预检：授权时在首个包操作之前清空，宿主一次被拒都不会遇到', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir, modules } = seedForeignProfile(root);
  const host = hostOverForeignStore({ profileDir });

  const outcome = await ownedRun(release, writeDsh(root), home, ['--reinstall-on-store-mismatch', '--pnpm-store', join(root, 'host-store', 'v10'), '--json'], host.exec);

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  // 预检先清空，包操作一次通过：没有「先撞一次 store 不一致」的那条被拒命令。
  assert.deepEqual(host.packageActions(), ['add']);
  assert.equal(existsSync(join(modules, '.modules.yaml')), false);
  assert.equal(existsSync(join(modules, 'other-plugin')), false);
  assert.equal(existsSync(join(modules, ...ENTRY_PACKAGE.split('/'), 'package.json')), true, '插件装上了');
  // 结论写明预检做过比对、也做过清空。
  assert.ok(outcome.lines.includes(PNPM_STORE_LINE));
  assert.ok(outcome.lines.includes(`store 预检：profile「${OWNED_PROFILE}」的 node_modules 由另一个 pnpm store 装入（记录的 store：${anotherStore(root)}；本次将用：${join(root, 'host-store', 'v10')}）`), outcome.lines.join('\n'));
  assert.ok(outcome.lines.includes(`store 预检：先清空 profiles/${OWNED_PROFILE}/node_modules（--reinstall-on-store-mismatch）`), outcome.lines.join('\n'));
  assert.ok(outcome.warnings.some((line) => line.startsWith(`warn: store 预检发现不一致，已按 --reinstall-on-store-mismatch 先行清空 profiles/${OWNED_PROFILE}/node_modules`)), outcome.warnings.join('\n'));
});

test('--pnpm-store 预检：未获修复授权时在改动 profile 之前停下，一条包命令都不发', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir, modules } = seedForeignProfile(root);
  const host = hostOverForeignStore({ profileDir });

  const outcome = await ownedRun(release, writeDsh(root), home, ['--pnpm-store', join(root, 'host-store', 'v10'), '--json'], host.exec);

  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error.code, 'PROFILE_STORE_MISMATCH');
  assert.ok(outcome.result.error.message.includes('store 预检'), outcome.result.error.message);
  assert.ok(outcome.result.error.message.includes(`（记录的 store：${anotherStore(root)}；本次将用：${join(root, 'host-store', 'v10')}）`), outcome.result.error.message);
  assert.ok(/未改动 profile/.test(outcome.result.error.message));
  // 一条包命令都没有发出：比对先于一切包操作。
  assert.deepEqual(host.packageActions(), []);
  assert.equal(existsSync(join(modules, '.modules.yaml')), true, '未获授权不得动 node_modules');
  assert.equal(existsSync(join(modules, 'other-plugin', 'package.json')), true);
});

test('--pnpm-store 预检：声明一致时不清空，别的 pnpm 留下的内容原样，正常安装', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir, modules } = seedForeignProfile(root);
  // 这台机器的 pnpm 解析出的正是记录里的那个 store：比对通过，无需处理。
  const host = hostOverForeignStore({ profileDir });

  const outcome = await ownedRun(release, writeDsh(root), home, ['--reinstall-on-store-mismatch', '--pnpm-store', anotherStore(root), '--json'], host.exec);

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  // 宿主替身只在记录存在时拒绝：记录还在，所以第一条 add 被拒——预检漏报（比对判了一致）
  // 时，反应式自愈仍是同一条修复路径。这正是漏报回落的形状。
  assert.deepEqual(host.packageActions(), ['add', 'add']);
  assert.ok(outcome.lines.includes(PNPM_STORE_LINE), outcome.lines.join('\n'));
  assert.ok(outcome.lines.includes(`store 预检：profile「${OWNED_PROFILE}」记录的 store 与本次将用的一致（${anotherStore(root)}）`), outcome.lines.join('\n'));
});

test('--pnpm-store 预检演练：把计划写全，不执行任何命令', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home } = seedForeignProfile(root);
  const outcome = await ownedRun(release, writeDsh(root), home, ['--reinstall-on-store-mismatch', '--pnpm-store', join(root, 'host-store', 'v10'), '--dry-run', '--json'], async () => assert.fail('演练不得调用 exec'));
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'dry-run');
  assert.ok(outcome.lines.includes(PNPM_STORE_LINE));
  assert.ok(outcome.lines.includes(`dry-run：store 不一致，将先清空 profiles/${OWNED_PROFILE}/node_modules 再执行包操作`), outcome.lines.join('\n'));
  // 未获授权的演练同样只写计划。
  const refused = await ownedRun(release, writeDsh(root), home, ['--pnpm-store', join(root, 'host-store', 'v10'), '--dry-run', '--json'], async () => assert.fail('演练不得调用 exec'));
  assert.equal(refused.code, 0, JSON.stringify(refused.result));
  assert.ok(refused.lines.includes('dry-run：store 不一致且未获修复授权，将以 PROFILE_STORE_MISMATCH 停止且不改动 profile'), refused.lines.join('\n'));
});

test('recordedStoreDirectory 与 resetProfileNodeModules：两种记录格式都读得出，目录不存在时无事可做', (t) => {
  const root = tempRoot(t);
  assert.equal(recordedStoreDirectory(root), null, '没有 node_modules 就没有记录');
  assert.equal(resetProfileNodeModules(root), 'absent');
  mkdirSync(join(root, 'node_modules'));
  const record = join(root, 'node_modules', '.modules.yaml');
  // 现行 pnpm 写的是 JSON。
  writeFileSync(record, JSON.stringify({ layoutVersion: 5, storeDir: '/store/a' }));
  assert.equal(recordedStoreDirectory(root), '/store/a');
  // 逐行的写法也读：路径里的反斜杠与两端的引号不被改动。
  writeFileSync(record, 'layoutVersion: 5\nstoreDir: "C:\\corp\\store\\v10"\n');
  assert.equal(recordedStoreDirectory(root), 'C:\\corp\\store\\v10');
  writeFileSync(record, 'layoutVersion: 5\n');
  assert.equal(recordedStoreDirectory(root), null, '没有 storeDir 就不猜');
});

test('包操作失败时结论带出 pnpm 的错误码：错误码在输出前部，只看末尾几行看不出原因', async (t) => {
  assert.equal(pnpmErrorCode({ stdout: '', stderr: STORE_MISMATCH_STDERR }), 'ERR_PNPM_UNEXPECTED_STORE');
  assert.equal(pnpmErrorCode({ stdout: 'added\n', stderr: 'warn: something\n' }), null);

  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root);
  const inner = fakeExec({ profileDir });
  const refused = async (bin, args, options) => (args[0] === 'plugin'
    ? { code: 1, stdout: '', stderr: 'Error: ERR_PNPM_FETCH_404\n  help: request failed with status 404\n' }
    : inner.exec(bin, args, options));
  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', writeDsh(root), '--pnpm-from-host', '--json'],
    env: { DSH_HOME: join(home, '.dsh') },
    home,
    exec: refused,
  });
  assert.equal(outcome.result.error.code, 'INSTALL_FAILED', '不是 store 不一致，仍是原有分类');
  assert.ok(outcome.result.error.message.includes('：ERR_PNPM_FETCH_404：'), outcome.result.error.message);
});

/** What Node prints when a child dies of an uncaught exception: source, caret, the error, then where it happened. */
const CRASH = [
  'file:///apps/Resources/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js:547',
  '\tif (name === "" || name.includes("/")) throw new Error(`dsh: invalid profile name ${JSON.stringify(name)}`);',
  '\t                                                                                                                                ^',
  '',
  'Error: dsh: invalid profile name "/profiles/heluo-desktop/node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs"',
  '    at resolveProfileDir (file:///apps/Resources/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js:547:130)',
  '    at loadProfile (file:///apps/Resources/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js:1066:14)',
  '    at async Module.runCli (file:///apps/Resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js:253:5)',
  '',
  'Node.js v24.21.0',
].join('\n');

test('reasonTail：子进程因异常退出时带回真正的报错行，而不是占满末尾的调用栈', () => {
  const reason = reasonTail({ stdout: '', stderr: `${CRASH}\n` });
  assert.ok(reason.includes('Error: dsh: invalid profile name "/profiles/heluo-desktop/node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs"'), reason);
  assert.equal(reason.includes('at resolveProfileDir'), false, '调用栈只说明代码位置，不是原因');
  assert.equal(reason.includes('at async Module.runCli'), false);
  assert.equal(reason.includes('index.js:547\n'), false, '源码位置与插入符同样不算');
  assert.equal(reason.includes('Node.js v24.21.0'), false);
  // The error line is last and whole: a long line before it is cut on its own instead of crowding it out.
  assert.ok(reason.endsWith('"'), reason);
  assert.ok(reason.split(' / ').length <= 3);

  // An ordinary failure is repeated as it was, and a line that merely starts with "at" is not mistaken for a frame.
  assert.equal(reasonTail({ stdout: '', stderr: 'dsh: pnpm was not found; install pnpm and make it available on PATH.\n' }), 'dsh: pnpm was not found; install pnpm and make it available on PATH.');
  assert.equal(reasonTail({ stdout: 'added\n', stderr: 'warn: at least one warning\n' }), 'warn: at least one warning / added');
  assert.equal(reasonTail({ stdout: '', stderr: ' \n\n' }), '');
  const long = reasonTail({ stdout: `${'x'.repeat(400)}\n`, stderr: '' });
  assert.equal(long.length, 160);
  assert.ok(long.endsWith('…'));
});

test('失败的结论带上走到失败为止的回显（progress），供桌面壳写日志；终端回显不变', { skip: process.platform === 'win32' }, async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root);
  const dshPath = writeDsh(root);
  const inner = fakeExec({ profileDir });
  // The add step dies the way a crashing child does.
  const exec = async (bin, args, options) => {
    const result = await inner.exec(bin, args, options);
    return args[0] === 'plugin' ? { ...result, code: 1, stdout: '', stderr: CRASH } : result;
  };
  const base = ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host'];

  const structured = await runInit({ argv: [...base, '--json'], env: { DSH_HOME: join(home, '.dsh'), PATH: writeBarePath(root) }, home, exec });
  assert.equal(structured.result.error.code, 'INSTALL_FAILED');
  // With --json nothing is printed as echo, before or now: what the run printed travels beside the verdict.
  assert.deepEqual(structured.lines, []);
  assert.ok(structured.progress[0] === '企业插件初始化');
  assert.ok(structured.progress.includes(`命令：dsh plugin --profile heluo-desktop add ${release.tarballPath}`), '回显停在失败的那条命令上');
  assert.equal(structured.progress.some((line) => line.startsWith('核验：')), false, '失败之后的步骤没有回显');
  // The verdict itself now names the error line of the crash.
  assert.match(structured.result.error.message, /Error: dsh: invalid profile name/u);

  // Without --json the terminal sees the three lines it always saw; the same progress travels beside them.
  // (A second profile: the first run's stand-in already recorded the plugin.)
  const second = writeProfile(tempRoot(t));
  const plainExec = async (bin, args, options) => {
    const result = await fakeExec({ profileDir: second.profileDir }).exec(bin, args, options);
    return args[0] === 'plugin' ? { ...result, code: 1, stdout: '', stderr: CRASH } : result;
  };
  const printed = await runInit({ argv: base, env: { DSH_HOME: join(second.home, '.dsh'), PATH: writeBarePath(root) }, home: second.home, exec: plainExec });
  assert.deepEqual(printed.lines, [`失败：INSTALL_FAILED`, printed.result.error.message, `下一步：${printed.result.error.next}`]);
  assert.deepEqual(printed.progress, structured.progress);
});

test('runInit 同版本幂等：只跑 dump-config，不调用 add', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root, {
    installedVersion: '0.1.0',
    dependencies: { [ENTRY_PACKAGE]: 'file:/old/forge-enterprise-0.1.0.tgz' },
    bundles: [ENTRY_PACKAGE],
  });
  const dshPath = writeDsh(root);
  const { exec, calls } = fakeExec({ profileDir });

  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env: { DSH_HOME: join(home, '.dsh') },
    home,
    exec,
  });

  assert.equal(outcome.code, 0);
  assert.equal(outcome.result.status, 'already-installed');
  // 第 24 条 / R5：仅版本相同不能证明是同一制品；没有安装时刻证据时必须如实报"无法确认"。
  assert.equal(outcome.result.artifact.identity, 'unconfirmed');
  assert.ok(outcome.lines.some((line) => line.includes('无法确认') && line.includes('仅版本相同不能证明')));
  assert.ok(outcome.lines.every((line) => !line.includes('逐字节')), '没有安装时刻证据时不得声称逐字节一致');
  assert.ok(outcome.warnings.some((line) => line.includes('无法确认两者是同一制品')));
  assert.deepEqual(calls.map((call) => call.args[0]), ['--profile']);
});

test('runInit 装完但留不下制品证据：结论降级为无法确认，不报假 confirmed（PR #256 复查）', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root);
  const dshPath = writeDsh(root);
  const env = { DSH_HOME: join(home, '.dsh'), PATH: writePnpm(root) };
  // 证据文件的位置被一个目录占住：writeInstallRecord() 必然写得失败并返回 null。
  mkdirSync(join(profileDir, '.heluo-enterprise-install.json'), { recursive: true });

  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec: fakeExec({ profileDir }).exec,
  });

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'installed');
  assert.equal(outcome.result.artifact.identity, 'unconfirmed', '没留下证据就不能声称已核对');
  assert.match(outcome.result.artifact.detail, /未能留存安装时刻的制品证据/u);
  assert.ok(outcome.warnings.some((line) => line.includes('未能留存制品证据')));
  assert.ok(outcome.lines.every((line) => !line.includes('制品证据：已记录')), '写不成证据时不得回显已记录');
});

test('runInit 同版本且已安装内容与交付一致：安装时刻证据对齐才报 confirmed', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root);
  const dshPath = writeDsh(root);
  const env = { DSH_HOME: join(home, '.dsh'), PATH: writePnpm(root) };

  const installed = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec: fakeExec({ profileDir }).exec,
  });
  assert.equal(installed.code, 0, JSON.stringify(installed.result));
  assert.equal(installed.result.status, 'installed');
  assert.ok(existsSync(join(profileDir, '.heluo-enterprise-install.json')), '安装成功必须留存安装时刻证据');

  const { exec, calls } = fakeExec({ profileDir });
  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec,
  });

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'already-installed');
  assert.equal(outcome.result.artifact.identity, 'confirmed');
  assert.ok(outcome.lines.some((line) => line.includes('已确认') && line.includes('安装时刻记录')));
  assert.ok(outcome.lines.every((line) => !line.includes('无法确认')));
  assert.deepEqual(calls.map((call) => call.args[0]), ['--profile'], '一致时只读回配置，不重装');
});

test('runInit 同路径被换成新内容、版本不变、已安装仍是旧包：不得报 confirmed', async (t) => {
  const root = tempRoot(t);
  const original = writeRelease(root, { bytes: Buffer.from('old-private-bundle') });
  const { home, profileDir, manifestPath } = writeProfile(root);
  const dshPath = writeDsh(root);
  const env = { DSH_HOME: join(home, '.dsh'), PATH: writePnpm(root) };

  const installed = await runInit({
    argv: ['--release', original.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec: fakeExec({ profileDir }).exec,
  });
  assert.equal(installed.code, 0, JSON.stringify(installed.result));

  // 管理员把新交付物覆盖到同一路径、版本号不变；node_modules 里仍是旧包。
  const replaced = writeRelease(root, { bytes: Buffer.from('new-private-bundle') });
  assert.equal(replaced.tarballPath, original.tarballPath, '夹具：同一路径');
  assert.notEqual(replaced.metadata.tarball.sha256, original.metadata.tarball.sha256);
  const before = readFileSync(manifestPath, 'utf8');
  const { exec, calls } = fakeExec({ profileDir });

  const outcome = await runInit({
    argv: ['--release', replaced.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec,
  });

  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error.code, 'ARTIFACT_CONFLICT');
  assert.match(outcome.result.error.message, /同一路径上的文件可能已被替换/u);
  assert.equal(calls.length, 0, '冲突时不得调用宿主');
  assert.equal(readFileSync(manifestPath, 'utf8'), before);
});

test('runInit 没有安装时刻证据：file: 路径内容与交付一致也只能报无法确认', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root, {
    installedVersion: '0.1.0',
    dependencies: { [ENTRY_PACKAGE]: `file:${release.tarballPath}` },
    bundles: [ENTRY_PACKAGE],
  });
  const dshPath = writeDsh(root);
  const { exec, calls } = fakeExec({ profileDir });

  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env: { DSH_HOME: join(home, '.dsh') },
    home,
    exec,
  });

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'already-installed');
  assert.equal(outcome.result.artifact.identity, 'unconfirmed');
  assert.ok(outcome.lines.some((line) => line.includes('无法确认') && line.includes('安装时刻的制品证据')));
  assert.ok(outcome.lines.every((line) => !line.includes('逐字节')), '没有安装时刻证据时不得声称逐字节一致');
  assert.ok(outcome.warnings.some((line) => line.includes('无法确认两者是同一制品')));
  assert.deepEqual(calls.map((call) => call.args[0]), ['--profile']);
});

test('runInit 安装后已安装文件被改动：报无法确认而不是 confirmed', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir } = writeProfile(root);
  const dshPath = writeDsh(root);
  const env = { DSH_HOME: join(home, '.dsh'), PATH: writePnpm(root) };

  const installed = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec: fakeExec({ profileDir }).exec,
  });
  assert.equal(installed.code, 0, JSON.stringify(installed.result));

  const installedManifest = join(profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'), 'package.json');
  writeFileSync(installedManifest, JSON.stringify({ name: ENTRY_PACKAGE, version: '0.1.0', tampered: true }));
  const { exec } = fakeExec({ profileDir });
  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec,
  });

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.artifact.identity, 'unconfirmed');
  assert.ok(outcome.lines.some((line) => line.includes('已安装包内容与安装时刻记录不一致')));
  assert.ok(outcome.lines.every((line) => !line.includes('逐字节')));
});

test('runInit 同版本但安装时刻记录的是另一份制品：拒绝并提示先 remove，零写入', async (t) => {
  const root = tempRoot(t);
  const other = writeRelease(join(root, 'other'), { bytes: Buffer.from('another-private-bundle') });
  const { home, profileDir, manifestPath } = writeProfile(root);
  const dshPath = writeDsh(root);
  const env = { DSH_HOME: join(home, '.dsh'), PATH: writePnpm(root) };

  const installed = await runInit({
    argv: ['--release', other.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec: fakeExec({ profileDir }).exec,
  });
  assert.equal(installed.code, 0, JSON.stringify(installed.result));

  const release = writeRelease(root);
  const before = readFileSync(manifestPath, 'utf8');
  const { exec, calls } = fakeExec({ profileDir });
  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec,
  });

  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error.code, 'ARTIFACT_CONFLICT');
  assert.match(outcome.result.error.next, /remove/u);
  assert.match(outcome.result.error.message, /安装时刻记录的制品摘要/u);
  assert.equal(calls.length, 0, '冲突时不得调用宿主');
  assert.equal(readFileSync(manifestPath, 'utf8'), before);
});

test('runInit 拒绝官方 desktop 目标：不探测、不写入，Electron 管理的 profile 字节不变', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, manifestPath } = writeProfile(root, {
    profile: 'desktop',
    installedVersion: '0.0.9',
    dependencies: { [ENTRY_PACKAGE]: 'file:/old/forge-enterprise-0.0.9.tgz' },
    bundles: [ENTRY_PACKAGE],
  });
  const before = readFileSync(manifestPath, 'utf8');
  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'desktop', '--dsh', writeDsh(root)],
    env: { DSH_HOME: join(home, '.dsh'), PATH: writePnpm(root) },
    home,
    exec: async () => assert.fail('官方 desktop 目标被拒绝后不得调用宿主'),
  });
  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error.code, 'PROFILE_INVALID');
  assert.equal(readFileSync(manifestPath, 'utf8'), before);
});

test('runInit 异版本：先卸载旧版本再安装本次交付', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir, manifestPath } = writeProfile(root, {
    installedVersion: '0.0.9',
    dependencies: { [ENTRY_PACKAGE]: 'file:/old/forge-enterprise-0.0.9.tgz' },
    bundles: [ENTRY_PACKAGE],
  });
  const dshPath = writeDsh(root);
  const env = { DSH_HOME: join(home, '.dsh'), PATH: writePnpm(root) };
  const { exec, calls } = fakeExec({ profileDir });

  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec,
  });

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.status, 'installed');
  assert.equal(outcome.result.previousVersion, '0.0.9');
  assert.ok(outcome.lines.some((line) => line.includes('与交付版本 0.1.0 不同，先卸载再安装')));
  assert.ok(outcome.lines.some((line) => line.includes('旧版本 0.0.9 已移除')));
  assert.deepEqual(calls.map((call) => call.args[0]), ['plugin', 'plugin', '--profile']);
  assert.deepEqual(calls[0].args, ['plugin', '--profile', 'heluo-desktop', 'remove', ENTRY_PACKAGE], '先卸载旧版本');
  assert.deepEqual(calls[1].args.slice(0, 4), ['plugin', '--profile', 'heluo-desktop', 'add'], '再安装本次交付');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.dependencies[ENTRY_PACKAGE], `file:${release.tarballPath}`);
  assert.ok(manifest.dsh.profile.bundles.includes(ENTRY_PACKAGE));
  assert.ok(existsSync(join(profileDir, '.heluo-enterprise-install.json')), '重装成功后同样留存制品证据');
});

test('runInit 卸载旧版本失败：停止且不执行安装，profile 原样', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir, manifestPath } = writeProfile(root, {
    installedVersion: '0.0.9',
    dependencies: { [ENTRY_PACKAGE]: 'file:/old/forge-enterprise-0.0.9.tgz' },
    bundles: [ENTRY_PACKAGE],
  });
  const dshPath = writeDsh(root);
  const env = { DSH_HOME: join(home, '.dsh'), PATH: writePnpm(root) };
  const before = readFileSync(manifestPath, 'utf8');
  const { exec, calls } = fakeExec({ profileDir, removeCode: 7 });

  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec,
  });

  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error.code, 'UNINSTALL_FAILED');
  assert.match(outcome.result.error.message, /退出码 7/u);
  assert.match(outcome.result.error.next, /本次未执行安装/u);
  assert.equal(calls.some((call) => call.args[3] === 'add'), false, '卸载失败后不得继续安装');
  assert.deepEqual(calls.at(-1).args, ['plugin', '--profile', 'heluo-desktop', 'remove', ENTRY_PACKAGE]);
  assert.equal(readFileSync(manifestPath, 'utf8'), before, '卸载失败不得留下半程改动');
});

test('runInit --dry-run 对异版本只打印卸载与安装计划，零 exec', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir, manifestPath } = writeProfile(root, {
    installedVersion: '0.0.9',
    dependencies: { [ENTRY_PACKAGE]: 'file:/old/forge-enterprise-0.0.9.tgz' },
    bundles: [ENTRY_PACKAGE],
  });
  const dshPath = writeDsh(root);
  const before = readFileSync(manifestPath, 'utf8');

  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--dry-run'],
    env: { DSH_HOME: join(home, '.dsh') },
    home,
    exec: async () => assert.fail('dry-run 不得调用 exec'),
  });

  assert.equal(outcome.code, 0);
  assert.equal(outcome.result.status, 'dry-run');
  assert.equal(outcome.result.previousVersion, '0.0.9');
  assert.ok(outcome.lines.some((line) => line.includes(`remove ${ENTRY_PACKAGE}`)));
  assert.ok(outcome.lines.some((line) => line.includes(`add ${release.tarballPath}`)));
  assert.ok(outcome.lines.some((line) => line.includes('未执行卸载与安装')));
  assert.equal(readFileSync(manifestPath, 'utf8'), before);
});

test('runInit dependencies 有包但读不出版本：停止且零写入', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const unknown = writeProfile(root, { dependencies: { [ENTRY_PACKAGE]: 'file:/old/x.tgz' } });
  const dshPath = writeDsh(root);
  const unknownExec = fakeExec({ profileDir: unknown.profileDir });
  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env: { DSH_HOME: join(unknown.home, '.dsh') },
    home: unknown.home,
    exec: unknownExec.exec,
  });
  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error.code, 'VERSION_UNKNOWN');
  assert.match(outcome.result.error.next, /不在安装状态不明时自动卸载/u);
  assert.equal(unknownExec.calls.length, 0);
});

test('runInit 摘要口径、缺 dsh、安装失败、核验失败各自分类且不写 profile', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home, profileDir, manifestPath } = writeProfile(root);
  const before = readFileSync(manifestPath, 'utf8');
  const env = { DSH_HOME: join(home, '.dsh'), PATH: '' };

  const mismatch = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--sha256', HEX('d')],
    env,
    home,
    exec: async () => assert.fail('不应调用 exec'),
  });
  assert.equal(mismatch.result.error.code, 'DIGEST_MISMATCH');

  const noDsh = await runInit({ argv: ['--release', release.dir, '--profile', 'heluo-desktop'], env, home, exec: async () => assert.fail('不应调用 exec') });
  assert.equal(noDsh.result.error.code, 'DSH_MISSING');

  const dshPath = writeDsh(root);
  const installFail = fakeExec({ profileDir, installCode: 1 });
  const c1 = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env: { ...env, PATH: writePnpm(root) },
    home,
    exec: installFail.exec,
  });
  assert.equal(c1.result.error.code, 'INSTALL_FAILED');
  assert.match(c1.result.error.message, /pnpm failed/u, '必须带出宿主自己的失败原因');
  assert.equal(readFileSync(manifestPath, 'utf8'), before);

  const probeOnly = fakeExec({ profileDir });
  const noPnpm = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath],
    env,
    home,
    exec: probeOnly.exec,
  });
  assert.equal(noPnpm.result.error.code, 'PNPM_REQUIRED');
  assert.match(noPnpm.result.error.next, /npm install -g pnpm/u);
  assert.ok(probeOnly.calls.every((call) => call.args[0] !== 'plugin'), '缺 pnpm 时不得尝试 plugin add');
  assert.equal(readFileSync(manifestPath, 'utf8'), before);

  const root2 = tempRoot(t);
  const release2 = writeRelease(root2);
  const second = writeProfile(root2);
  const dshPath2 = writeDsh(root2);
  const verifyFail = fakeExec({ profileDir: second.profileDir, dumpConfig: { includeEntry: false } });
  const c2 = await runInit({
    argv: ['--release', release2.dir, '--profile', 'heluo-desktop', '--dsh', dshPath2],
    env: { DSH_HOME: join(second.home, '.dsh'), PATH: writePnpm(root2) },
    home: second.home,
    exec: verifyFail.exec,
  });
  assert.equal(c2.result.error.code, 'VERIFY_FAILED');
});

test('runInit --dry-run 零 exec 并回显命令与核验点', async (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root);
  const { home } = writeProfile(root, { profile: 'heluo-desktop' });
  const dshPath = writeDsh(root);

  const outcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dry-run', '--dsh', dshPath],
    env: { DSH_HOME: join(home, '.dsh') },
    home,
    exec: async () => assert.fail('dry-run 不应调用 exec'),
  });

  assert.equal(outcome.code, 0);
  assert.equal(outcome.result.status, 'dry-run');
  assert.equal(outcome.result.mounted, 'unknown');
  assert.deepEqual(outcome.result.command, ['plugin', '--profile', 'heluo-desktop', 'add', release.tarballPath]);
  assert.ok(outcome.lines.some((line) => line.startsWith('命令：dsh plugin --profile heluo-desktop add ')));
  assert.equal(outcome.lines.filter((line) => line.startsWith('核验点：')).length, 3);
  assert.ok(outcome.lines.some((line) => line.includes('未写入 profile')));
});

test('runInit --json 失败只回结构化结论', async () => {
  const outcome = await runInit({ argv: ['--json'], env: {}, home: '/' , exec: null });
  assert.equal(outcome.code, 1);
  assert.deepEqual(outcome.lines, []);
  assert.equal(outcome.result.ok, false);
  assert.equal(outcome.result.error.code, 'BAD_ARGUMENT');
  assert.equal(typeof outcome.result.error.next, 'string');
});

test('通过符号链接调用时仍执行入口，而不是静默退出', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'forge-init-symlink-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const link = join(root, 'init-link.mjs');
  symlinkSync(SCRIPT, link);
  const help = spawnSync(process.execPath, [link, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /用法：node scripts\/init-enterprise-plugin\.mjs/u);
});

test('CLI：--help 退出 0；无参 --json 退出 1 且可解析', () => {
  const help = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /用法：node scripts\/init-enterprise-plugin\.mjs/);

  const failed = spawnSync(process.execPath, [SCRIPT, '--json'], { encoding: 'utf8' });
  assert.equal(failed.status, 1);
  const parsed = JSON.parse(failed.stdout.trim());
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error.code, 'BAD_ARGUMENT');
});

function writeSecretBundle(dir, { secret = Buffer.from('corp-secret-value\n'), overrides = {}, skipSecret = false } = {}) {
  mkdirSync(dir, { recursive: true });
  const file = 'iam-client-secret.txt';
  if (!skipSecret) writeFileSync(join(dir, file), secret);
  const binding = {
    schema: CLIENT_SECRET_SCHEMA,
    file,
    sha256: createHash('sha256').update(secret).digest('hex'),
    discoveryUrl: 'https://iam.corp.example/.well-known/openid-configuration',
    clientId: 'DSH',
    clientAuthMethod: 'client_secret_post',
    clientSecretRef: 'enterprise-oidc',
    ...overrides,
  };
  writeFileSync(join(dir, CLIENT_SECRET_BINDING_FILE), JSON.stringify(binding));
  return { dir, file, binding, secret };
}

test('readEmbeddedClientSecret 核验绑定与摘要，密钥已删除视为已预置', (t) => {
  const root = tempRoot(t);
  const { dir, file, binding, secret } = writeSecretBundle(join(root, 'release'));
  const read = readEmbeddedClientSecret(dir);
  assert.equal(read.path, join(dir, file));
  assert.deepEqual(read.bytes, secret);

  const withoutBinding = join(root, 'without');
  mkdirSync(withoutBinding, { recursive: true });
  assert.throws(() => readEmbeddedClientSecret(withoutBinding), (error) => error.code === 'SECRET_BUNDLE_INCOMPLETE');

  writeFileSync(join(dir, file), 'tampered\n');
  assert.throws(() => readEmbeddedClientSecret(dir), (error) => error.code === 'SECRET_BUNDLE_MISMATCH');

  writeFileSync(join(dir, CLIENT_SECRET_BINDING_FILE), JSON.stringify({ ...binding, file: '../escape.txt' }));
  assert.throws(() => readEmbeddedClientSecret(dir), (error) => error.code === 'SECRET_BUNDLE_INCOMPLETE');

  const removed = writeSecretBundle(join(root, 'removed'), { skipSecret: true });
  assert.equal(readEmbeddedClientSecret(removed.dir).path, null);
});

test('provisionClientSecret 用 Discovery 的 issuer 写入凭据库并删除密钥文件', async (t) => {
  const root = tempRoot(t);
  const { dir, file, secret } = writeSecretBundle(join(root, 'release'));
  const profile = { dir: join(root, 'profile') };
  const cli = join(profile.dir, 'node_modules', ENTRY_PACKAGE, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '// placeholder\n');
  const release = readPrivateRelease(writeRelease(root, {
    mutate: (metadata) => { metadata.config.secretEmbedded = true; },
  }).dir);
  release.secret = readEmbeddedClientSecret(dir);

  const calls = [];
  const exec = (bin, args, options) => {
    calls.push({ bin, args, options });
    return Promise.resolve({ code: 0, stdout: '', stderr: '' });
  };
  const fetchImpl = async (url) => {
    calls.push({ url });
    return { ok: true, status: 200, json: async () => ({ issuer: 'https://iam.corp.example/oidc', token_endpoint_auth_methods_supported: ['client_secret_post'] }) };
  };
  const lines = [];
  const status = await provisionClientSecret({ exec, profile, release, lines, fetchImpl, storeDirectory: join(root, 'store') });
  assert.equal(status.status, 'provisioned');
  const cliCall = calls.find((call) => Array.isArray(call.args));
  assert.equal(cliCall.bin, process.execPath);
  assert.deepEqual(cliCall.args.slice(1, 3), ['client-secret', 'set']);
  assert.equal(cliCall.args[cliCall.args.indexOf('--issuer') + 1], 'https://iam.corp.example/oidc');
  assert.equal(cliCall.args[cliCall.args.indexOf('--method') + 1], 'client_secret_post');
  assert.equal(cliCall.args[cliCall.args.indexOf('--ref') + 1], 'enterprise-oidc');
  assert.ok(cliCall.args.includes('--if-unchanged'));
  assert.deepEqual(cliCall.options.input, secret);
  assert.equal(cliCall.options.env.HELUO_FORGE_STORE_DIRECTORY, join(root, 'store'));
  assert.equal(existsSync(join(dir, file)), false, '预置成功后删除交付目录内的密钥文件');
  assert.match(lines.join('\n'), /已写入本机凭据库/u);
});

test('scriptExec：密钥预置经调用方的执行器运行插件 CLI（args[0] 即脚本路径），不再占用 exec', async (t) => {
  const root = tempRoot(t);
  const { dir, file, secret } = writeSecretBundle(join(root, 'release'));
  const profile = { dir: join(root, 'profile') };
  const cli = join(profile.dir, 'node_modules', ENTRY_PACKAGE, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '// placeholder\n');
  const release = readPrivateRelease(writeRelease(root, {
    mutate: (metadata) => { metadata.config.secretEmbedded = true; },
  }).dir);
  release.secret = readEmbeddedClientSecret(dir);

  const scriptCalls = [];
  const execCalls = [];
  const scriptExec = (args, options) => {
    scriptCalls.push({ args, options });
    return Promise.resolve({ code: 0, stdout: '', stderr: '' });
  };
  const exec = (bin, args, options) => {
    execCalls.push({ bin, args, options });
    return Promise.resolve({ code: 0, stdout: '', stderr: '' });
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ issuer: 'https://iam.corp.example/oidc', token_endpoint_auth_methods_supported: ['client_secret_post'] }) });
  const lines = [];
  const status = await provisionClientSecret({ scriptExec, exec, profile, release, lines, fetchImpl, storeDirectory: join(root, 'store') });

  assert.equal(status.status, 'provisioned');
  // 桌面壳的契约：插件 CLI 的路径是第一条参数，前面没有 dsh 的入口，也没有 profile 名。
  assert.equal(scriptCalls.length, 1);
  assert.equal(scriptCalls[0].args[0], cli);
  assert.deepEqual(scriptCalls[0].args.slice(1, 3), ['client-secret', 'set']);
  assert.equal(scriptCalls[0].args[scriptCalls[0].args.indexOf('--issuer') + 1], 'https://iam.corp.example/oidc');
  assert.deepEqual(scriptCalls[0].options.input, secret);
  assert.equal(scriptCalls[0].options.env.HELUO_FORGE_STORE_DIRECTORY, join(root, 'store'));
  // exec 只留给 dsh 的命令：密钥预置不再占用它，壳的执行器也就不会给 CLI 加 dsh 入口。
  assert.equal(execCalls.length, 0);
  assert.equal(existsSync(join(dir, file)), false);

  // 缺省（终端形态）行为不变：不传 scriptExec 时以 exec 运行 process.execPath + 脚本路径。
  const again = writeSecretBundle(join(root, 'release-again'));
  const defaulted = await provisionClientSecret({
    exec: async (bin, args) => {
      assert.equal(bin, process.execPath, '缺省形态以当前 Node 运行插件 CLI');
      assert.equal(args[0], cli);
      return { code: 0, stdout: '', stderr: '' };
    },
    profile,
    release: { secret: readEmbeddedClientSecret(again.dir) },
    lines,
    fetchImpl,
    storeDirectory: join(root, 'store'),
  });
  assert.equal(defaulted.status, 'provisioned');
  assert.equal(existsSync(join(again.dir, again.file)), false);

  // 非 scriptExec 非函数：直接给出可读的拒绝，而不是跑到一半才 TypeError。
  for (const invalid of [42, 'function', null]) {
    await assert.rejects(
      provisionClientSecret({ scriptExec: invalid, exec, profile, release, lines: [], fetchImpl, storeDirectory: join(root, 'store') }),
      (error) => error.code === 'BAD_ARGUMENT' && /scriptExec/u.test(error.message),
    );
  }
  const refused = await runInit({ argv: ['--release', release.dir, '--profile', 'heluo-desktop'], scriptExec: 42, env: {}, home: join(root, 'home') });
  assert.equal(refused.code, 1);
  assert.equal(refused.result.error.code, 'BAD_ARGUMENT');
  assert.match(refused.result.error.message, /scriptExec/u);
});

test('readEmbeddedClientSecret 校验 previousIssuers 只接受 http(s) URL 数组', (t) => {
  const root = tempRoot(t);
  const ok = writeSecretBundle(join(root, 'ok'), { overrides: { previousIssuers: ['http://old-iam.corp.example/oidc'] } });
  assert.deepEqual(readEmbeddedClientSecret(ok.dir).binding.previousIssuers, ['http://old-iam.corp.example/oidc']);

  const notArray = writeSecretBundle(join(root, 'not-array'), { overrides: { previousIssuers: 'http://old-iam.corp.example/oidc' } });
  assert.throws(() => readEmbeddedClientSecret(notArray.dir), (error) => error.code === 'SECRET_BUNDLE_INCOMPLETE');
  const badScheme = writeSecretBundle(join(root, 'bad-scheme'), { overrides: { previousIssuers: ['file:///etc/passwd'] } });
  assert.throws(() => readEmbeddedClientSecret(badScheme.dir), (error) => error.code === 'SECRET_BUNDLE_INCOMPLETE');
  // 拼出来避免扫描器把它当真实带口令 URL；运行时仍是同一条字符串。
  const credentialed = ['https://', 'user', ':', 'pw', '@', 'iam.corp.example/oidc'].join('');
  const withCredentials = writeSecretBundle(join(root, 'cred'), { overrides: { previousIssuers: [credentialed] } });
  assert.throws(() => readEmbeddedClientSecret(withCredentials.dir), (error) => error.code === 'SECRET_BUNDLE_INCOMPLETE');
});

function secretProfile(root) {
  const { dir, file, secret } = writeSecretBundle(join(root, 'release'));
  const profile = { dir: join(root, 'profile') };
  const cli = join(profile.dir, 'node_modules', ENTRY_PACKAGE, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '// placeholder\n');
  return { dir, file, secret, profile };
}

test('凭据绑定冲突时，安装器用 previousIssuers 逐个 replace 更正，不要求每台机器手工处理', async (t) => {
  const root = tempRoot(t);
  const { dir, file, secret, profile } = secretProfile(root);
  mkdirSync(join(root, 'release'), { recursive: true });
  writeSecretBundle(join(root, 'release'), { overrides: { previousIssuers: ['https://old.corp.example/oidc'] } });
  const release = { secret: readEmbeddedClientSecret(join(root, 'release')) };
  assert.deepEqual(release.secret.binding.previousIssuers, ['https://old.corp.example/oidc']);

  const calls = [];
  const exec = (bin, args, options) => {
    calls.push({ bin, args, options });
    // set 因旧绑定被库拒绝（CLI 折叠成退出码 4）；replace 用候选旧 issuer 成功。
    const replacing = args.includes('replace');
    return Promise.resolve(replacing
      ? { code: 0, stdout: '', stderr: '' }
      : { code: 4, stdout: '', stderr: 'IAM_CLIENT_SECRET_BINDING_MISMATCH: 该凭据引用已绑定其他 IAM 客户端配置' });
  };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ issuer: 'https://iam.corp.example/oidc', token_endpoint_auth_methods_supported: ['client_secret_post'] }) });
  const lines = [];
  const status = await provisionClientSecret({ exec, profile, release, lines, fetchImpl, storeDirectory: join(root, 'store') });

  assert.equal(status.status, 'provisioned');
  assert.equal(status.reboundFrom, 'https://old.corp.example/oidc');
  const replace = calls.find((call) => Array.isArray(call.args) && call.args.includes('replace'));
  assert.equal(replace.args[replace.args.indexOf('--issuer') + 1], 'https://iam.corp.example/oidc');
  assert.equal(replace.args[replace.args.indexOf('--old-issuer') + 1], 'https://old.corp.example/oidc');
  assert.equal(replace.args[replace.args.indexOf('--old-client-id') + 1], 'DSH');
  assert.equal(replace.args[replace.args.indexOf('--old-method') + 1], 'client_secret_post');
  assert.equal(replace.args[replace.args.indexOf('--ref') + 1], 'enterprise-oidc');
  assert.deepEqual(replace.options.input, secret, 'replace 同样从 stdin 送密钥，不走参数');
  assert.equal(existsSync(join(dir, file)), false, '更正成功后删除交付目录内的密钥文件');
  assert.match(lines.join('\n'), /原先绑定 https:\/\/old\.corp\.example\/oidc，已更正为 https:\/\/iam\.corp\.example\/oidc/u);
});

test('所有候选旧 issuer 都更正失败时报 BINDING_CONFLICT，并保留密钥文件', async (t) => {
  const root = tempRoot(t);
  const { dir, file, profile } = secretProfile(root);
  mkdirSync(join(root, 'release'), { recursive: true });
  writeSecretBundle(join(root, 'release'), { overrides: { previousIssuers: ['https://stale.corp.example/oidc'] } });
  const release = { secret: readEmbeddedClientSecret(join(root, 'release')) };

  const exec = () => Promise.resolve({ code: 4, stdout: '', stderr: 'IAM_CLIENT_SECRET_BINDING_MISMATCH: 该凭据引用已绑定其他 IAM 客户端配置' });
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ issuer: 'https://iam.corp.example/oidc' }) });
  await assert.rejects(
    provisionClientSecret({ exec, profile, release, lines: [], fetchImpl, storeDirectory: join(root, 'store') }),
    (error) => error.code === 'IAM_CLIENT_SECRET_BINDING_CONFLICT'
      && /stale/u.test(error.message)
      && /https:\/\/iam\.corp\.example\/oidc/u.test(String(error.next ?? ''))
      && /client-secret replace --old-issuer/u.test(String(error.next ?? '')),
  );
  assert.equal(existsSync(join(dir, file)), true, '未更正成功时保留密钥文件，便于修好绑定后重跑');
});

test('provisionClientSecret 失败时保留密钥文件，且不静默降级', async (t) => {
  const root = tempRoot(t);
  const { dir, file } = writeSecretBundle(join(root, 'release'));
  const profile = { dir: join(root, 'profile') };
  const cli = join(profile.dir, 'node_modules', ENTRY_PACKAGE, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '// placeholder\n');
  const release = { secret: readEmbeddedClientSecret(dir) };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ issuer: 'https://iam.corp.example/oidc' }) });

  await assert.rejects(
    provisionClientSecret({ exec: async () => ({ code: 2, stdout: '', stderr: 'CRED_STORE_INVALID: store is read-only' }), profile, release, lines: [], fetchImpl, storeDirectory: join(root, 'store') }),
    (error) => error.code === 'IAM_CLIENT_SECRET_PROVISION_FAILED' && /CRED_STORE_INVALID/u.test(error.message),
  );
  assert.equal(existsSync(join(dir, file)), true, '失败时保留密钥文件以便重跑');

  await assert.rejects(
    provisionClientSecret({ exec: async () => ({ code: 0 }), profile, release, lines: [], fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ issuer: 'https://iam.corp.example/oidc', token_endpoint_auth_methods_supported: ['client_secret_basic'] }) }), storeDirectory: join(root, 'store') }),
    (error) => error.code === 'IAM_CLIENT_AUTH_METHOD_UNSUPPORTED',
  );

  await assert.rejects(
    provisionClientSecret({ exec: async () => ({ code: 0 }), profile, release, lines: [], fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }), storeDirectory: join(root, 'store') }),
    (error) => error.code === 'IAM_DISCOVERY_FAILED',
  );
});

test('IAM Discovery 连不上时原因带上底层错误，处理办法按失败类别给', async (t) => {
  const root = tempRoot(t);
  const { dir } = writeSecretBundle(join(root, 'release'));
  const profile = { dir: join(root, 'profile') };
  const cli = join(profile.dir, 'node_modules', ENTRY_PACKAGE, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '// placeholder\n');
  const release = { secret: readEmbeddedClientSecret(dir) };
  const stopped = async (fetchImpl) => {
    try {
      await provisionClientSecret({ exec: async () => ({ code: 0 }), profile, release, lines: [], fetchImpl, storeDirectory: join(root, 'store') });
    } catch (error) {
      return error;
    }
    throw new Error('the run should have stopped at the discovery document');
  };
  const KEPT = '密钥文件仍保留在交付目录，重跑会重新预置。';
  const url = 'https://iam.corp.example/.well-known/openid-configuration';

  // Node 的 fetch 只说 "fetch failed"，真正的原因挂在 cause 上。
  const dns = await stopped(async () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND iam.corp.example'), { code: 'ENOTFOUND' }) });
  });
  assert.equal(dns.code, 'IAM_DISCOVERY_FAILED');
  assert.equal(dns.message, `init: 读取 IAM Discovery 失败（fetch failed；getaddrinfo ENOTFOUND iam.corp.example）：${url}`);
  assert.equal(dns.next, `主机名没有解析出来：确认这台机器已接入企业内网或 VPN，再重跑本脚本；${KEPT}`);

  // 系统错误上除错误码与文本之外的字段，不进结论。
  const refused = await stopped(async () => {
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED 192.0.2.10:80'), { code: 'ECONNREFUSED', syscall: 'connect', headers: { Authorization: 'synthetic-credential-value' } }),
    });
  });
  assert.equal(refused.message, `init: 读取 IAM Discovery 失败（fetch failed；connect ECONNREFUSED 192.0.2.10:80）：${url}`);
  assert.equal(refused.message.includes('synthetic-credential-value'), false);
  assert.equal(refused.next, `连接被拒绝或不可达：确认 IAM 服务在运行，这台机器到它的网络与端口（含代理）放行，再重跑本脚本；${KEPT}`);

  // 期限到了是 fetch 自己的失败，没有 cause；连接超时是 cause 上的一个码。
  const late = await stopped(async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  });
  assert.equal(late.message, `init: 读取 IAM Discovery 失败（The operation was aborted due to timeout）：${url}`);
  assert.equal(late.next, `20 秒内没有拿到响应：确认到企业 IAM 的网络通畅后重跑本脚本；${KEPT}`);
  const connectTimeout = await stopped(async () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
  });
  assert.equal(connectTimeout.message, `init: 读取 IAM Discovery 失败（fetch failed；UND_ERR_CONNECT_TIMEOUT；Connect Timeout Error）：${url}`);
  assert.equal(connectTimeout.next, late.next);

  const certificate = await stopped(async () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('C0A55B12E3F4A5B6C7D8E9F0A1B2C3D4E5F60718:certificate has expired'), { code: 'CERT_HAS_EXPIRED' }) });
  });
  assert.equal(certificate.message, `init: 读取 IAM Discovery 失败（fetch failed；CERT_HAS_EXPIRED；C0A55B12E3F4A5B6C7D8E9F0A1B2C3D4E5F60718:certificate has expired）：${url}`);
  assert.equal(certificate.next, `TLS 证书校验没有通过：确认 Discovery 地址的证书受这台机器信任，再重跑本脚本；${KEPT}`);

  // 原因是一行且有界：错误文本里的换行与超长内容不进结论；类别不明时处理办法照旧。
  const long = await stopped(async () => {
    throw new TypeError('fetch\nfailed', { cause: Object.assign(new Error(`first line\n${'x'.repeat(1000)}`), { code: 'SOMETHING_ELSE' }) });
  });
  assert.equal(long.message.includes('\n'), false);
  assert.ok(long.message.length < 500, `the reason is ${long.message.length} characters long`);
  assert.match(long.message, /^init: 读取 IAM Discovery 失败（fetch failed；SOMETHING_ELSE；first line x+…）：/u);
  assert.equal(long.next, `确认这台机器能访问企业 IAM 后重跑本脚本；${KEPT}`);

  // 双栈连接尝试都失败时，Node 可将各次失败放进 AggregateError.errors 且外层 message 为空。
  const dualStack = await stopped(async () => {
    const v4 = Object.assign(new Error('connect ECONNREFUSED 192.0.2.10:80'), { code: 'ECONNREFUSED', syscall: 'connect', headers: { Authorization: 'synthetic-dual-secret' } });
    const v6 = Object.assign(new Error('connect EHOSTUNREACH [2001:db8::1]:80'), { code: 'EHOSTUNREACH', syscall: 'connect' });
    throw new TypeError('fetch failed', { cause: new AggregateError([v4, v6], '') });
  });
  assert.equal(dualStack.code, 'IAM_DISCOVERY_FAILED');
  assert.match(dualStack.message, /ECONNREFUSED/u);
  assert.match(dualStack.message, /EHOSTUNREACH/u);
  assert.equal(dualStack.message.includes('synthetic-dual-secret'), false);
  assert.equal(dualStack.next, `连接被拒绝或不可达：确认 IAM 服务在运行，这台机器到它的网络与端口（含代理）放行，再重跑本脚本；${KEPT}`);
});

test('反向：拿不到原因的 Discovery 失败，结论与原先一样；原因是字符串时照录', async (t) => {
  const root = tempRoot(t);
  const { dir } = writeSecretBundle(join(root, 'release'));
  const profile = { dir: join(root, 'profile') };
  const cli = join(profile.dir, 'node_modules', ENTRY_PACKAGE, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '// placeholder\n');
  const release = { secret: readEmbeddedClientSecret(dir) };
  const stopped = async (fetchImpl) => {
    try {
      await provisionClientSecret({ exec: async () => ({ code: 0 }), profile, release, lines: [], fetchImpl, storeDirectory: join(root, 'store') });
    } catch (error) {
      return error;
    }
    throw new Error('the run should have stopped at the discovery document');
  };
  const url = 'https://iam.corp.example/.well-known/openid-configuration';
  const usual = '确认这台机器能访问企业 IAM 后重跑本脚本；密钥文件仍保留在交付目录，重跑会重新预置。';
  for (const [thrown, reason] of [[undefined, 'UNKNOWN'], ['a bare string', 'UNKNOWN'], [new TypeError('fetch failed'), 'fetch failed']]) {
    const failure = await stopped(async () => {
      throw thrown;
    });
    assert.equal(failure.code, 'IAM_DISCOVERY_FAILED');
    assert.equal(failure.message, `init: 读取 IAM Discovery 失败（${reason}）：${url}`);
    assert.equal(failure.next, usual);
  }
  // A cause that is a string is repeated as it is; it names no class.
  const stringCause = await stopped(async () => {
    throw new TypeError('fetch failed', { cause: 'ECONNREFUSED' });
  });
  assert.equal(stringCause.message, `init: 读取 IAM Discovery 失败（fetch failed；ECONNREFUSED）：${url}`);
  assert.equal(stringCause.next, usual);
});

test('credentialStoreDirectory 与凭据库同规则，probeStoreDirectory 用空文件探针', (t) => {
  const root = tempRoot(t);
  const host = '/srv/people/a';
  assert.equal(
    credentialStoreDirectory({ platform: 'darwin', home: host, env: {} }),
    join(host, 'Library', 'Application Support', 'HeluoForge'),
  );
  // win32 分支的路径拼接依赖宿主 path 模块：posix 上 join 会把盘符当普通段，故只断言后缀。
  const windows = credentialStoreDirectory({ platform: 'win32', home: 'D:\\people\\a', env: { LOCALAPPDATA: 'D:\\people\\a\\AppData\\Local' } });
  assert.equal(windows.endsWith('AppData/Local/HeluoForge'), true);
  const fallback = credentialStoreDirectory({ platform: 'win32', home: 'D:\\people\\a', env: { LOCALAPPDATA: 'relative\\Local' } });
  assert.equal(fallback.startsWith('D:\\people\\a'), true);
  assert.equal(fallback.endsWith('/AppData/Local/HeluoForge'), true);
  assert.equal(
    credentialStoreDirectory({ platform: 'linux', home: host, env: {} }),
    join(host, '.local', 'share', 'HeluoForge'),
  );
  assert.equal(
    credentialStoreDirectory({ platform: 'linux', home: host, env: { XDG_DATA_HOME: '/srv/xdg' } }),
    '/srv/xdg/HeluoForge',
  );

  const dir = join(root, 'store');
  assert.equal(probeStoreDirectory(dir), dir);
  assert.deepEqual(readdirSync(dir), [], '探针文件用完即删');
});

test('ensureStoreDirectory 收紧已存在目录的权限，并拒绝非目录占用', (t) => {
  const root = tempRoot(t);
  const dir = join(root, 'store');
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  chmodSync(dir, 0o755);
  const lines = [];
  assert.equal(ensureStoreDirectory(dir, { lines }), dir);
  assert.equal(statSync(dir).mode & 0o777, 0o700, '宽松目录被收紧为 0700');
  assert.match(lines.join('\n'), /已修正为 700/u);

  const keys = join(root, 'keys');
  mkdirSync(keys, { mode: 0o755 });
  chmodSync(keys, 0o755);
  ensureStoreDirectory(keys);
  assert.equal(statSync(keys).mode & 0o777, 0o700, `<dir>.keys 同样收紧`);

  const blocked = join(root, 'blocked');
  mkdirSync(blocked, { mode: 0o700 });
  writeFileSync(`${blocked}.keys`, 'not a directory');
  assert.throws(() => ensureStoreDirectory(blocked), (error) => error.code === 'IAM_SECRET_STORE_UNWRITABLE');
});

test('ensureStoreDirectory 识别只剩一半的凭据库，给出可执行修复提示', (t) => {
  const root = tempRoot(t);
  const dir = join(root, 'half');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, 'credentials.sqlite'), '', { mode: 0o600 });
  assert.throws(
    () => ensureStoreDirectory(dir),
    (error) => error.code === 'IAM_SECRET_STORE_ORPHANED' && error.message.includes(`${dir}.keys`),
  );

  const orphan = join(root, 'orphan');
  mkdirSync(`${orphan}.keys`, { recursive: true, mode: 0o700 });
  writeFileSync(join(`${orphan}.keys`, 'keyring.json'), '{}', { mode: 0o600 });
  assert.throws(
    () => ensureStoreDirectory(orphan),
    (error) => error.code === 'IAM_SECRET_STORE_ORPHANED' && error.message.includes(`${orphan}.keys`) && error.message.includes(`缺 ${orphan}`),
  );
});

test('凭据目录不可写时给出 IAM_SECRET_STORE_UNWRITABLE，而不是笼统的预置失败', async (t) => {
  const root = tempRoot(t);
  const { dir } = writeSecretBundle(join(root, 'release'));
  const profile = { dir: join(root, 'profile') };
  const cli = join(profile.dir, 'node_modules', ENTRY_PACKAGE, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '// placeholder\n');
  const release = { secret: readEmbeddedClientSecret(dir) };
  const blocked = join(root, 'blocked');
  writeFileSync(blocked, 'not a directory');

  await assert.rejects(
    provisionClientSecret({
      exec: async () => ({ code: 0, stdout: '', stderr: '' }),
      profile,
      release,
      lines: [],
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ issuer: 'https://iam.corp.example/oidc' }) }),
      storeDirectory: join(blocked, 'HeluoForge'),
    }),
    (error) => error.code === 'IAM_SECRET_STORE_UNWRITABLE' && error.message.includes(join(blocked, 'HeluoForge')),
  );
});

test('既有存储不可用时用空目录诊断区分 IAM_SECRET_STORE_UNHEALTHY', async (t) => {
  const root = tempRoot(t);
  const { dir, file } = writeSecretBundle(join(root, 'release'));
  const profile = { dir: join(root, 'profile') };
  const cli = join(profile.dir, 'node_modules', ENTRY_PACKAGE, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '// placeholder\n');
  const release = { secret: readEmbeddedClientSecret(dir) };
  const seen = [];
  const exec = (bin, args, options) => {
    seen.push(options);
    const scratch = options?.env?.HELUO_FORGE_STORE_DIRECTORY;
    const isDiagnostic = typeof scratch === 'string' && scratch.includes('heluo-secret-probe-');
    return Promise.resolve(!isDiagnostic
      ? { code: 4, stdout: '', stderr: 'IAM_CLIENT_SECRET_PROVISION_FAILED: 无法预置密钥，请核对输入、客户端登记与凭据存储' }
      : { code: 0, stdout: '已预置 IAM 客户端密钥。', stderr: '' });
  };

  await assert.rejects(
    provisionClientSecret({
      exec,
      profile,
      release,
      lines: [],
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ issuer: 'https://old-iam.corp.example/oidc' }) }),
      storeDirectory: join(root, 'store'),
    }),
    (error) => error.code === 'IAM_SECRET_STORE_UNHEALTHY'
      && error.message.includes(join(root, 'store'))
      && /已绑定过另一套客户端配置/u.test(error.message),
  );
  assert.equal(seen.length, 2, '失败后追加一次临时目录诊断');
  assert.equal(existsSync(join(dir, file)), true, '诊断不删除交付目录里的密钥文件');
  assert.equal(seen[1].env.HELUO_FORGE_STORE_DIRECTORY.startsWith(tmpdir()), true, '诊断使用系统临时目录');
});

test('readPrivateRelease distinguishes Nacos and IAM declarations and retains legacy IAM binding', t => {
  const keys = ['nacos.serverUrl', 'nacos.namespaceId', 'nacos.username', 'nacos.password'];
  for (const withNacos of [false, true]) {
    for (const withClientSecret of [false, true]) {
      const { dir } = writeRelease(tempRoot(t), { mutate(meta) {
        meta.config = { keys: withNacos ? keys : [], secretEmbedded: withNacos || withClientSecret,
          clientSecretEmbedded: withClientSecret, embeddedSecrets: withNacos ? ['nacos.password'] : [] };
      } });
      if (withClientSecret) {
        assert.throws(() => readPrivateRelease(dir), { code: 'SECRET_BUNDLE_INCOMPLETE' });
        writeSecretBundle(dir);
      }
      assert.equal(readPrivateRelease(dir).secret !== null, withClientSecret);
    }
  }
  const { dir } = writeRelease(tempRoot(t), { mutate(meta) {
    meta.config = { keys: [], secretEmbedded: true };
  } });
  assert.throws(() => readPrivateRelease(dir), { code: 'SECRET_BUNDLE_INCOMPLETE' });
  writeSecretBundle(dir);
  assert.ok(readPrivateRelease(dir).secret);
  for (const config of [
    { secretEmbedded: false, clientSecretEmbedded: true, embeddedSecrets: [] },
    { secretEmbedded: true, clientSecretEmbedded: false, embeddedSecrets: [] },
    { secretEmbedded: false, clientSecretEmbedded: 'false', embeddedSecrets: [] },
    { secretEmbedded: true, clientSecretEmbedded: true, embeddedSecrets: ['iam.clientSecret'] },
  ]) {
    const bad = writeRelease(tempRoot(t), { mutate(meta) { meta.config = { keys, ...config }; } });
    assert.throws(() => readPrivateRelease(bad.dir), { code: 'SECRET_EMBEDDED' });
  }
});

test('readPrivateRelease accepts only the declared Nacos credential exception', t => {
  const keys = ['nacos.serverUrl', 'nacos.namespaceId', 'nacos.username', 'nacos.password'];
  for (const embeddedSecrets of [['nacos.password'], ['iam.clientSecret'], ['nacos.password', 'iam.clientSecret'], []]) {
    const root = tempRoot(t);
    const { dir } = writeRelease(root, { mutate(meta) { meta.config = { keys, secretEmbedded: true, embeddedSecrets }; } });
    if (embeddedSecrets?.length === 1 && embeddedSecrets[0] === 'nacos.password') assert.ok(readPrivateRelease(dir));
    else assert.throws(() => readPrivateRelease(dir), { code: 'SECRET_EMBEDDED' });
  }
  const root = tempRoot(t);
  const { dir } = writeRelease(root, { mutate(meta) { meta.config = { keys: [], secretEmbedded: true, embeddedSecrets: ['nacos.password'] }; } });
  assert.throws(() => readPrivateRelease(dir), { code: 'SECRET_EMBEDDED' });
  for (const embeddedSecrets of [undefined, [], ['nacos.password'], ['iam.clientSecret'], 'nacos.password', null]) {
    const root = tempRoot(t);
    const { dir } = writeRelease(root, { mutate(meta) { meta.config = { keys, secretEmbedded: false, embeddedSecrets }; } });
    if (embeddedSecrets === undefined || (Array.isArray(embeddedSecrets) && embeddedSecrets.length === 0)) assert.ok(readPrivateRelease(dir));
    else assert.throws(() => readPrivateRelease(dir), { code: 'SECRET_EMBEDDED' });
  }
});

function writeEngineering(root, { version = '0.1.30', bytes = Buffer.from('engineering-tgz'), mutate } = {}) {
  const dir = join(root, 'engineering-plugin');
  mkdirSync(dir, { recursive: true });
  const tarballName = `heluo-forge-engineering-bundle-${version}.tgz`;
  const tarballPath = join(dir, tarballName);
  writeFileSync(tarballPath, bytes);
  const manifest = {
    formatVersion: 1,
    entry: { name: ENGINEERING_PACKAGE, version },
    tarball: {
      name: tarballName,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    },
  };
  if (mutate) mutate(manifest, dir, tarballPath);
  writeFileSync(join(dir, 'bundle-manifest.json'), JSON.stringify(manifest, null, 2));
  return { dir, tarballName, tarballPath, sha256: manifest.tarball.sha256, version };
}

test('readEngineeringBundle 核验 bundle-manifest.json 与 tgz，逐项 fail-closed', (t) => {
  const okRoot = tempRoot(t);
  const ok = writeEngineering(okRoot);
  assert.equal(readEngineeringBundle(ok.dir).version, '0.1.30');

  assert.throws(() => readEngineeringBundle(join(okRoot, 'absent')), { code: 'ENGINEERING_MISSING' });
  const badManifest = writeEngineering(tempRoot(t), { mutate(meta) { meta.entry.name = '@heluo/other'; } });
  assert.throws(() => readEngineeringBundle(badManifest.dir), { code: 'ENGINEERING_MANIFEST_INVALID' });
  const badDigest = writeEngineering(tempRoot(t), { mutate(meta) { meta.tarball.sha256 = HEX('a'); } });
  assert.throws(() => readEngineeringBundle(badDigest.dir), { code: 'ENGINEERING_DIGEST_MISMATCH' });
});

test('runInit --engineering：同时安装企业插件与研发扩展、记录证据并核验 --dump-config，重跑幂等', async (t) => {
  const root = tempRoot(t);
  const rel = writeRelease(root, { version: '0.1.30-corp.1' });
  const eng = writeEngineering(root, { version: '0.1.30' });
  const home = join(root, 'home');
  const dshHome = join(home, '.dsh');
  const profileDir = join(dshHome, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: {}, dsh: { profile: { bundles: [] } } }));

  const binDir = join(root, 'bin');
  mkdirSync(binDir, { recursive: true });
  const dshBin = join(binDir, 'dsh');
  writeFileSync(dshBin, '#!/bin/sh\nexit 0\n');
  chmodSync(dshBin, 0o755);

  const calls = [];
  const exec = async (_file, args) => {
    calls.push(args);
    if (_file.includes('@cli-tools') && args[0] === '--version') return { code: 0, stdout: '1.0.0\n', stderr: '' };
    if (args[0] === 'plugin' && args.includes('@cli-tools/iam')) {
      writeToolchain(profileDir);
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'plugin' && args[3] === 'add') {
      const tarball = args[4];
      const pkgName = tarball.includes('engineering') ? ENGINEERING_PACKAGE : ENTRY_PACKAGE;
      const version = tarball.includes('engineering') ? '0.1.30' : '0.1.30-corp.1';
      const modDir = join(profileDir, 'node_modules', ...pkgName.split('/'));
      mkdirSync(modDir, { recursive: true });
      writeFileSync(join(modDir, 'package.json'), JSON.stringify({ name: pkgName, version }));
      if (pkgName === ENGINEERING_PACKAGE) {
        for (const member of ['devops', 'gitee']) {
          const target = join(modDir, 'node_modules', '@heluo', `forge-plugin-${member}`);
          mkdirSync(join(target, 'src'), { recursive: true });
          writeFileSync(join(target, 'src', 'index.mjs'), '');
          writeFileSync(join(target, 'package.json'), JSON.stringify({ name: `@heluo/forge-plugin-${member}`, version }));
        }
      }
      const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
      manifest.dependencies[pkgName] = `file:${tarball}`;
      manifest.dsh.profile.bundles.push(pkgName);
      writeFileSync(join(profileDir, 'package.json'), JSON.stringify(manifest));
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'plugin' && args[3] === 'install') {
      const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
      for (const spec of Object.values({ ...manifest.optionalDependencies, ...manifest.dependencies })) {
        const match = /^link:\.\/node_modules\/@heluo\/forge-engineering-bundle\/node_modules\/(@heluo\/[^/]+)$/u.exec(spec);
        if (match === null) continue;
        const link = join(profileDir, 'node_modules', ...match[1].split('/'));
        if (existsSync(link)) continue;
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(join(profileDir, 'node_modules', '@heluo', 'forge-engineering-bundle', 'node_modules', ...match[1].split('/')), link, 'dir');
      }
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args[2] === '--dump-config') {
      const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
      return { code: 0, stdout: JSON.stringify(manifest), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  const dry = await runInit({
    argv: ['--release', rel.dir, '--engineering', eng.dir, '--profile', 'heluo-desktop', '--dsh', dshBin, '--pnpm-from-host', '--dry-run', '--json'],
    env: { DSH_HOME: dshHome },
    home,
  });
  assert.equal(dry.code, 0);
  assert.equal(dry.result.status, 'dry-run');
  assert.equal(dry.result.engineering.entry.name, ENGINEERING_PACKAGE);
  assert.equal(calls.length, 0);

  const first = await runInit({
    argv: ['--release', rel.dir, '--engineering', eng.dir, '--profile', 'heluo-desktop', '--dsh', dshBin, '--pnpm-from-host', '--json'],
    env: { DSH_HOME: dshHome },
    home,
    exec,
  });
  assert.equal(first.code, 0);
  assert.equal(first.result.status, 'installed');
  assert.equal(first.result.engineering.status, 'installed');
  assert.equal(first.result.engineering.artifact.identity, 'confirmed');
  assert.equal(existsSync(join(profileDir, ENGINEERING_INSTALL_RECORD_FILE)), true);
  assert.equal(calls.filter((a) => a[0] === 'plugin' && a[3] === 'add' && !a.includes('@cli-tools/iam')).length, 2);
  assert.equal(calls.filter((a) => a[0] === 'plugin' && a.includes('@cli-tools/iam')).length, 0);

  calls.length = 0;
  const second = await runInit({
    argv: ['--release', rel.dir, '--engineering', eng.dir, '--profile', 'heluo-desktop', '--dsh', dshBin, '--pnpm-from-host', '--json'],
    env: { DSH_HOME: dshHome },
    home,
    exec,
  });
  assert.equal(second.code, 0);
  assert.equal(second.result.status, 'already-installed');
  assert.equal(second.result.engineering.status, 'already-installed');
  assert.equal(second.result.engineering.artifact.identity, 'confirmed');
  assert.equal(calls.filter((a) => a[0] === 'plugin' && !a.includes('@cli-tools/iam')).length, 0);
  assert.equal(calls.filter((a) => a[0] === 'plugin' && a.includes('@cli-tools/iam')).length, 0);
});

const pinnedPnpm = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).packageManager.split('@')[1].split('+')[0];
const foundationMetadata = { contractVersion: 1, verifiedDsh: DEFAULT_HOST_VERSION, verifiedPnpm: pinnedPnpm };

const bundledCliEntry = 'node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs';

/** 工具链包名与探测用 bin 名；与安装器 CLI_TOOLCHAIN 同源。 */
const TOOLCHAIN_FIXTURE = [['@cli-tools/iam', 'iam'], ['@cli-tools/dop', 'dop'], ['@cli-tools/gh', 'gh']];

/** 在 profile 里伪造企业 CLI 包（普通依赖，不进 bundle 选择）。 */
function writeToolchain(profileDir, { version = '1.0.0', names = TOOLCHAIN_FIXTURE } = {}) {
  const manifestPath = join(profileDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  for (const [name, tool] of names) {
    const dir = join(profileDir, 'node_modules', ...name.split('/'));
    mkdirSync(join(dir, 'bin'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version, bin: { [tool]: `bin/${tool}` } }));
    const entry = join(dir, 'bin', tool);
    writeFileSync(entry, '#!/bin/sh\nexit 0\n');
    chmodSync(entry, 0o755);
    manifest.dependencies[name] = version;
  }
  writeFileSync(manifestPath, JSON.stringify(manifest));
}


/**
 * 在 PATH 上伪造一套可执行的企业 CLI，用于验证“已有就复用”。
 * 版本取契约已取证的下限（dop 1.0.4、gh 1.0.6），iam 无门槛；1.0.6 同时满足三者。
 */
function writePathToolchain(root, { version = '1.0.6' } = {}) {
  const dirs = [];
  for (const [name, tool] of TOOLCHAIN_FIXTURE) {
    const packageDir = join(root, 'toolchain-path', 'node_modules', ...name.split('/'));
    const bin = join(packageDir, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name, version, bin: { [tool]: `bin/${tool}` } }));
    const entry = join(bin, tool);
    writeFileSync(entry, '#!/bin/sh\nexit 0\n');
    chmodSync(entry, 0o755);
    dirs.push(bin);
  }
  return dirs.join(delimiter);
}

/** PATH 上同名但不是 @cli-tools 包的外部工具（如 GitHub CLI）。 */
function writeForeignCli(root, tool) {
  const dir = join(root, 'foreign-path');
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, tool);
  writeFileSync(entry, '#!/bin/sh\nexit 0\n');
  chmodSync(entry, 0o755);
  return { dir, entry };
}

function writeFoundationRelease(root, { version = '0.2.0', metadata = foundationMetadata, cliEntry, directory } = {}) {
  const manifest = { name: ENTRY_PACKAGE, version, dsh: { bundle: { patch: './cordis.patch.yml' } }, forgeEnterprise: metadata };
  const bytes = writeBundleTarball([{ path: 'package.json', body: JSON.stringify(manifest) },
    ...(cliEntry === undefined ? [] : [{ path: bundledCliEntry, body: cliEntry }])]);
  return { ...writeRelease(root, { version, bytes, directory }), manifest, cliEntry };
}

async function copyEmployeeInstaller(root) {
  const directory = join(root, 'installer');
  const installer = join(directory, 'init-enterprise-plugin.mjs');
  const helper = join(directory, 'cli-registration.mjs');
  mkdirSync(directory, { recursive: true });
  copyFileSync(SCRIPT, installer);
  copyFileSync(join(TOOL_ROOT, 'scripts', 'lib', 'cli-registration.mjs'), helper);
  writeFileSync(join(root, 'SHA256SUMS'), `${sha256File(helper)}  installer/cli-registration.mjs\n`);
  return (await import(pathToFileURL(installer))).runInit;
}

function foundationDump({ engineering = false, version = '0.2.0' } = {}) {
  return [
    '# == @heluo/forge-enterprise-bundle',
    '- id: heluo-enterprise-base',
    `  name: '${ENTRY_PACKAGE}'`,
    '- id: heluo-iam',
    "  name: '@heluo/forge-core-iam'",
    '- id: heluo-policy',
    "  name: '@heluo/forge-core-policy'",
    '- id: heluo-credentials-keychain',
    "  name: '@heluo/forge-core-credentials-keychain'",
    ...OFFICIAL_ROWS.flatMap((id) => [`- id: ${id}`, '  disabled: true']),
    ...(engineering ? [
      ['heluo-engineering-gate', 'heluo-engineering-ui', ENGINEERING_PACKAGE],
      ['heluo-devops-gate', 'forge-devops', '@heluo/forge-plugin-devops'],
      ['heluo-gitee-gate', 'heluo-gitee', '@heluo/forge-plugin-gitee'],
    ].flatMap(([gate, id, name]) => [
      `- id: ${gate}`,
      '  name: cordis:group',
      '  group: true',
      '  inject:',
      '    forgeEnterpriseBase: true',
      `    forgeEnterpriseBase@${version}: true`,
      '  config:',
      `    - id: ${id}`,
      `      name: '${name}'`,
    ]) : []),
    '',
  ].join('\n');
}

function foundationFixture(t, { profileName = 'heluo-desktop', hostVersion = DEFAULT_HOST_VERSION, hostVersionResult, pnpmVersion = pinnedPnpm, pnpmResult, dump = foundationDump(), manifestOptions = {}, fetchImpl, scriptExec, fileSpec = (path) => `file:${path}`, afterAdd = () => {}, beforeRemove = () => {}, registryConfig = { registry: 'https://corp.example/npm/', '@corp:registry': 'https://corp.example/scoped/' }, autoCompanionRegistry } = {}) {
  const root = tempRoot(t);
  const profile = writeProfile(root, { profile: profileName, ...manifestOptions });
  if (scriptExec !== undefined) {
    const key = 'HELUO_FORGE_STORE_DIRECTORY';
    const previous = process.env[key];
    process.env[key] = join(root, 'fixture-credentials');
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const dshPath = writeDsh(root);
  const env = { DSH_HOME: join(profile.home, '.dsh'), LOCALAPPDATA: join(profile.home, 'appdata'), SHELL: '/bin/bash' };
  const prepare = () => runInit({
    argv: ['--prepare-desktop-rollback', '--profile', profileName, '--maintenance', '--json'],
    env, home: profile.home, exec: async () => assert.fail('rollback preparation must not start the host'),
  });
  const registry = process.platform === 'win32' ? join(env.LOCALAPPDATA, 'HeluoForge', 'cli') : process.platform === 'darwin'
    ? join(profile.home, 'Library', 'Application Support', 'HeluoForge', 'cli') : join(profile.home, '.local', 'share', 'heluo-forge', 'cli');
  const packageCalls = [];
  const packageEnvs = [];
  const configQueryCalls = [];
  const offlineMetaFailure = { enabled: false };
  const autoCompanionCalls = [];
  const toolchainCalls = [];
  const npmCalls = [];
  const npmLatest = {};
  // 指定某个 PATH 入口的 --version 输出（默认按包内 package.json 版本）。
  const toolchainProbes = new Map();
  const cliRecordsAtWrite = [];
  const cliRecords = [join(registry, `desktop.json`), join(profile.profileDir, '.heluo-iam-cli-target.json')];
  const deliveries = new Map();
  const rejectNext = new Set();
  const rejectAll = new Set();
  let configured = dump;
  const exec = async (bin, args, options) => {
    if (bin === 'npm' && args[0] === 'view') {
      npmCalls.push(args);
      return { code: 0, stdout: `"${npmLatest[args[1]] ?? '1.0.0'}"\n`, stderr: '' };
    }
    if (bin === 'npm' && args[0] === 'install') {
      npmCalls.push(args);
      // 模拟 `npm install -g <pkg>@latest`：把 PATH 上对应包的版本改写成 registry 最新版。
      const name = args[2]?.replace(/@latest$/u, '');
      const latest = npmLatest[name];
      if (name !== undefined && latest !== undefined) {
        for (const dir of (env.PATH ?? '').split(delimiter)) {
          // writePathToolchain 把包内 bin 目录直接放进 PATH；包清单在它的上一级。
          const manifestPath = join(dirname(dir), 'package.json');
          if (!existsSync(manifestPath)) continue;
          const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
          if (manifest.name !== name) continue;
          writeFileSync(manifestPath, JSON.stringify({ ...manifest, version: latest }));
          break;
        }
      }
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args[0] === '--version' && toolchainProbes.has(bin)) {
      return { code: 0, stdout: `${toolchainProbes.get(bin)}\n`, stderr: '' };
    }
    if (bin.includes('@cli-tools') && args[0] === '--version') {
      const manifestPath = join(dirname(dirname(bin)), 'package.json');
      const version = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')).version : '1.0.0';
      return { code: 0, stdout: `${version}\n`, stderr: '' };
    }
    if (args[0] === '--version') return hostVersionResult ?? { code: 0, stdout: `${hostVersion}\n`, stderr: '' };
    if (args[0] === 'plugin') {
      if (args[3] === '--version') return pnpmResult ?? { code: 0, stdout: `${pnpmVersion}\n`, stderr: '' };
      if (args[3] === 'config' && args[4] === 'list' && args[5] === '--json') {
        configQueryCalls.push(args);
        return { code: 0, stdout: JSON.stringify(registryConfig), stderr: '' };
      }
      if (args[3] === 'view' && autoCompanionRegistry !== undefined) {
        autoCompanionCalls.push(args);
        const requested = args[4];
        if (requested === COMPANION) {
          return { code: 0, stdout: `${JSON.stringify(Object.keys(autoCompanionRegistry))}\n`, stderr: '' };
        }
        const at = requested.lastIndexOf('@');
        const version = requested.slice(at + 1);
        const metadata = autoCompanionRegistry[version];
        if (metadata === undefined) return { code: 1, stdout: '', stderr: 'ERR_PNPM_NO_MATCHING_VERSION' };
        return {
          code: 0,
          stdout: `${JSON.stringify({ name: COMPANION, version, ...metadata })}\n`,
          stderr: '',
        };
      }
      if (args[3] !== '--version') {
        const configPath = options?.env?.npm_config_userconfig;
        packageEnvs.push({
          args,
          env: { ...options?.env },
          config: typeof configPath === 'string' && existsSync(configPath) ? readFileSync(configPath, 'utf8') : null,
        });
      }
      if (args[3] === 'add' && args.includes('@cli-tools/iam')) {
        toolchainCalls.push(args);
        if (rejectNext.delete('toolchain')) return { code: 1, stdout: '', stderr: 'simulated toolchain refusal' };
        const requested = args.filter((arg) => arg.startsWith('@cli-tools/'));
        writeToolchain(profile.profileDir, { names: TOOLCHAIN_FIXTURE.filter(([name]) => requested.includes(name)) });
        return { code: 0, stdout: '', stderr: '' };
      }
      if (offlineMetaFailure.enabled && args[3] === 'add') {
        return {
          code: 1,
          stdout: '',
          stderr: 'ERR_PNPM_NO_OFFLINE_META\n[ERR_PNPM_NO_OFFLINE_META] Failed to resolve @cli-tools/gh@>=1.0.8 <2.0.0-0 in package mirror C:\\synthetic\\metadata\n',
        };
      }
      packageCalls.push(args);
      cliRecordsAtWrite.push(cliRecords.map(existsSync));
      const refusedArg = args.slice(4).find((arg) => !arg.startsWith('-') && (rejectAll.has(arg) || rejectNext.has(arg)));
      if (refusedArg) {
        rejectNext.delete(refusedArg);
        return { code: 1, stdout: '', stderr: 'simulated add refusal' };
      }
      if (args[3] === 'add') {
        const manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
        const automatic = autoCompanionRegistry === undefined
          ? null
          : /^dsh-plugin-teamflow@(.+)$/u.exec(args[4]);
        if (automatic !== null) {
          const metadata = autoCompanionRegistry[automatic[1]];
          if (metadata === undefined) return { code: 1, stdout: '', stderr: 'ERR_PNPM_NO_MATCHING_VERSION' };
          const installed = join(profile.profileDir, 'node_modules', ...COMPANION.split('/'));
          mkdirSync(installed, { recursive: true });
          writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: COMPANION, version: automatic[1] }));
          manifest.dependencies[COMPANION] = automatic[1];
          if (!manifest.dsh.profile.bundles.includes(COMPANION)) manifest.dsh.profile.bundles.push(COMPANION);
          writeFileSync(profile.manifestPath, JSON.stringify(manifest));
          afterAdd(profile);
          return { code: 0, stdout: '', stderr: '' };
        }
        for (const path of args.slice(4).filter((arg) => !arg.startsWith('--'))) {
          let delivery = deliveries.get(path);
          if (delivery === undefined) {
            // Staged extension archives keep the original tarball name; map them
            // back to the fixture delivery registered for the source archive.
            const matches = [...deliveries.entries()].filter(([source]) => basename(source) === basename(path));
            if (matches.length === 1) delivery = matches[0][1];
          }
          assert.ok(delivery, `installs a known input or the recorded rollback tarball: ${path}`);
          const { manifest: packageManifest, cliEntry } = delivery;
          if (!Object.hasOwn(manifest.dependencies, packageManifest.name)) manifest.dsh.profile.bundles.push(packageManifest.name);
          manifest.dependencies[packageManifest.name] = fileSpec(path);
          const installed = join(profile.profileDir, 'node_modules', ...packageManifest.name.split('/'));
          mkdirSync(installed, { recursive: true });
          writeFileSync(join(installed, 'package.json'), JSON.stringify(packageManifest));
          if (cliEntry !== undefined) {
            const entry = join(installed, bundledCliEntry);
            mkdirSync(dirname(entry), { recursive: true });
            writeFileSync(entry, cliEntry);
          } else if (packageManifest.name === ENTRY_PACKAGE && scriptExec !== undefined) {
            const cli = join(installed, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
            mkdirSync(dirname(cli), { recursive: true });
            writeFileSync(cli, '// credential CLI fixture; the test supplies its executor');
          }
          for (const member of delivery.members ?? []) {
            const copy = join(installed, 'node_modules', '@heluo', `forge-plugin-${member}`);
            mkdirSync(join(copy, 'src'), { recursive: true });
            writeFileSync(join(copy, 'src', 'index.mjs'), 'export function apply() {}');
            // The suite pins members to these copies and compares their version with its own.
            writeFileSync(join(copy, 'package.json'), JSON.stringify({ name: `@heluo/forge-plugin-${member}`, version: packageManifest.version }));
          }
        }
        writeFileSync(profile.manifestPath, JSON.stringify(manifest));
        afterAdd(profile);
        return { code: 0, stdout: '', stderr: '' };
      }
      if (args[3] === 'install') {
        const manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
        const pinned = { ...manifest.optionalDependencies, ...manifest.dependencies };
        for (const [name, spec] of Object.entries(pinned)) {
          const linked = /^link:\.\/node_modules\/@heluo\/forge-engineering-bundle\/node_modules\/(@heluo\/[^/]+)$/u.exec(spec);
          if (linked === null) continue;
          const suite = join(profile.profileDir, 'node_modules', ...ENGINEERING_PACKAGE.split('/'));
          const target = join(suite, 'node_modules', ...linked[1].split('/'));
          const link = join(profile.profileDir, 'node_modules', ...name.split('/'));
          mkdirSync(dirname(link), { recursive: true });
          rmSync(link, { recursive: true, force: true });
          symlinkSync(target, link, 'dir');
        }
        return { code: 0, stdout: '', stderr: '' };
      }
      assert.equal(args[3], 'remove');
      if (rejectNext.delete('remove')) return { code: 1, stdout: '', stderr: 'simulated remove refusal' };
      beforeRemove(profile);
      const manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
      for (const name of args.slice(4)) {
        if (name.startsWith('@cli-tools/')) {
          rmSync(join(profile.profileDir, 'node_modules', ...name.split('/')), { recursive: true, force: true });
          delete manifest.dependencies[name];
          continue;
        }
        // 伴随包也在同一次受管事务里卸载：第三方包是裸名，其余是 @heluo/ 下的一级目录。
        assert.ok([ENTRY_PACKAGE, ENGINEERING_PACKAGE, COMPANION, '@heluo/forge-plugin-egm'].includes(name)
          || name.startsWith('@heluo/forge-'));
        const scope = name.startsWith('@') ? name.split('/')[0] : null;
        const parent = join(realpathSync(profile.profileDir), 'node_modules', ...(scope === null ? [] : [scope]));
        const path = join(parent, scope === null ? name : name.split('/')[1]);
        if (existsSync(path)) {
          assert.equal(realpathSync(path), path);
          rmSync(path, { recursive: true });
        }
        delete manifest.dependencies[name];
        manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter((selected) => selected !== name);
      }
      // Removing the suite also prunes the member links that pointed into it.
      const scope = join(profile.profileDir, 'node_modules', '@heluo');
      for (const entry of existsSync(scope) ? readdirSync(scope) : []) {
        const path = join(scope, entry);
        if (!lstatSync(path).isSymbolicLink()) continue;
        try { realpathSync(path); } catch { rmSync(path, { force: true }); }
      }
      writeFileSync(profile.manifestPath, JSON.stringify(manifest));
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: typeof configured === 'function' ? configured() : configured, stderr: '' };
  };
  let installer = runInit;
  const run = (release, ...flags) => {
    deliveries.set(release.tarballPath, release);
    return installer({ argv: ['--release', release.dir, '--profile', profileName, '--dsh', dshPath, '--pnpm-from-host', '--json', ...flags], env, home: profile.home, exec, fetchImpl, scriptExec });
  };
  const verify = () => verifyInstalledFoundation({ profile: profileName, dsh: dshPath, env, exec });
  return {
    root, ...profile, env, deliveries, rejectNext, rejectAll, packageCalls, packageEnvs, configQueryCalls, offlineMetaFailure, autoCompanionCalls, toolchainCalls, npmCalls, npmLatest, toolchainProbes, cliRecordsAtWrite, cliRecords, run, verify, prepare,
    useInstaller: (value) => { installer = value; },
    dump: (text) => { configured = text; },
  };
}

test('Foundation only attests a default credential store when the effective row has no override', () => {
  const dump = foundationDump();
  const credentialRow = "  name: '@heluo/forge-core-credentials-keychain'";
  const verified = (text) => verifyFoundationDump(text, { version: '0.2.0' }).credentialStoreUsesDefaults;
  assert.equal(verified(dump), true);
  assert.equal(verified(dump.replace(credentialRow, credentialRow + '\n  config: {}')), true);
  assert.equal(verified(dump.replace(credentialRow, credentialRow + '\n  config:\n    storeDirectory: /synthetic/store')), false);
  assert.equal(verified(dump.replace(credentialRow, credentialRow + '\n  config: { accountPrefix: fixture }')), false);
});

test('foundation v1 verifies effective rows and actual Host before attesting; installed is not mounted', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const first = await fx.run(release);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.deepEqual(first.result.forgeEnterprise, foundationMetadata);
  assert.equal(first.result.mounted, 'unknown');
  const receiptPath = join(fx.profileDir, '.heluo-enterprise-install.json');
  const raw = readFileSync(receiptPath, 'utf8');
  assert.deepEqual(JSON.parse(raw).forgeEnterprise, foundationMetadata);
  assert.equal(JSON.parse(raw).tarballSha256, release.metadata.tarball.sha256);
  assert.equal((await fx.run(release)).result.status, 'already-installed');
  assert.equal(fx.packageCalls.length, 1);
  assert.equal(readFileSync(receiptPath, 'utf8'), raw);

  const oldReceipt = JSON.parse(raw);
  delete oldReceipt.forgeEnterprise;
  writeFileSync(receiptPath, JSON.stringify(oldReceipt));
  const legacy = await fx.run(release);
  assert.notDeepEqual(legacy.result.forgeEnterprise, foundationMetadata, 'a legacy receipt cannot attest to the managed contract');
  assert.equal(JSON.parse(readFileSync(receiptPath, 'utf8')).forgeEnterprise, undefined);
});

test('foundation v1 does not block the workspace on an optional standalone extension built for an older base', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  assert.equal((await fx.run(release)).code, 0);

  const name = '@heluo/forge-plugin-devops-workbench';
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  manifest.dependencies[name] = 'file:old-workbench.tgz';
  manifest.dsh.profile.bundles.push(name);
  writeFileSync(fx.manifestPath, JSON.stringify(manifest));
  const directory = join(fx.profileDir, 'node_modules', ...name.split('/'));
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    name, version: '0.1.9', peerDependencies: { [ENTRY_PACKAGE]: '0.1.9' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }));

  const verified = await fx.verify();
  assert.equal(verified.verified.foundation, true);
});

test('foundation v1 ignores an incompatible standalone DOP/Gitee gate but still checks a compatible one', async (t) => {
  const standaloneGate = (version) => [
    '- id: heluo-devops-gate',
    '  name: cordis:group',
    '  group: true',
    '  inject:',
    '    forgeEnterpriseBase: true',
    `    forgeEnterpriseBase@${version}: true`,
    '  config:',
    '    - id: forge-devops',
    "      name: '@heluo/forge-plugin-devops'",
    '',
  ].join('\n');
  const oldDump = `${foundationDump()}\n${standaloneGate('0.1.9')}`;
  assert.doesNotThrow(() => verifyFoundationDump(oldDump, {
    version: '0.2.0', standalone: [], inactiveStandalone: ['@heluo/forge-plugin-devops'],
  }));
  assert.throws(() => verifyFoundationDump(oldDump, {
    version: '0.2.0', standalone: ['@heluo/forge-plugin-devops'],
  }), { code: 'VERIFY_FAILED' });

  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  assert.equal((await fx.run(release)).code, 0);
  fx.dump(oldDump);
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  const name = '@heluo/forge-plugin-devops';
  manifest.dependencies[name] = 'file:old-devops.tgz';
  manifest.dsh.profile.bundles.push(name);
  writeFileSync(fx.manifestPath, JSON.stringify(manifest));
  const directory = join(fx.profileDir, 'node_modules', ...name.split('/'));
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    name, version: '0.1.9', peerDependencies: { [ENTRY_PACKAGE]: '0.1.9' },
  }));
  const verified = await fx.verify();
  assert.equal(verified.verified.foundation, true);
});


 test('foundation v1 requires an inactive standalone extension to be behind an old versioned gate', async (t) => {
   const name = '@heluo/forge-plugin-experts';
   const gate = (injectLines) => [
     '- id: heluo-experts-gate',
     '  name: cordis:group',
     '  group: true',
     ...(injectLines.length === 0 ? [] : ['  inject:', ...injectLines.map((line) => `    ${line}`)]),
     '  config:',
     '    - id: forge-experts',
     `      name: '${name}'`,
     '',
   ].join('\n');
   const noGate = gate([]);
   const unversioned = gate(['forgeEnterpriseBase: true']);
   const old = gate(['forgeEnterpriseBase: true', 'forgeEnterpriseBase@0.1.9: true']);
   const current = gate(['forgeEnterpriseBase: true', 'forgeEnterpriseBase@0.2.0: true']);

   for (const [dump, label] of [[noGate, 'no gate'], [unversioned, 'unversioned gate'], [current, 'current-version gate']]) {
     assert.throws(() => verifyFoundationDump(`${foundationDump()}\n${dump}`, {
       version: '0.2.0', inactiveStandalone: [name],
     }), { code: 'VERIFY_FAILED' }, label);
   }
   assert.doesNotThrow(() => verifyFoundationDump(`${foundationDump()}\n${old}`, {
     version: '0.2.0', inactiveStandalone: [name],
   }));

   const fx = foundationFixture(t);
   const release = writeFoundationRelease(fx.root);
   assert.equal((await fx.run(release)).code, 0);
   const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
   manifest.dependencies[name] = 'file:old-experts.tgz';
   manifest.dsh.profile.bundles.push(name);
   writeFileSync(fx.manifestPath, JSON.stringify(manifest));
   const directory = join(fx.profileDir, 'node_modules', ...name.split('/'));
   mkdirSync(directory, { recursive: true });
   writeFileSync(join(directory, 'package.json'), JSON.stringify({
     name, version: '0.1.9', peerDependencies: { [ENTRY_PACKAGE]: '0.1.9' },
   }));
   fx.dump(`${foundationDump()}\n${unversioned}`);
   await assert.rejects(fx.verify(), { code: 'VERIFY_FAILED' });
   fx.dump(`${foundationDump()}\n${old}`);
   const verified = await fx.verify();
   assert.equal(verified.verified.foundation, true);
   assert.deepEqual(verified.verified.inactiveStandalone, [name]);
 });

 test('foundation v1 only tolerates a mismatch when the selected standalone extension is installed and declared', async (t) => {
   const name = '@heluo/forge-plugin-experts';
   const fx = foundationFixture(t);
   const release = writeFoundationRelease(fx.root);
   assert.equal((await fx.run(release)).code, 0);
   const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
   manifest.dependencies[name] = 'file:old-experts.tgz';
   manifest.dsh.profile.bundles.push(name);
   writeFileSync(fx.manifestPath, JSON.stringify(manifest));
   const directory = join(fx.profileDir, 'node_modules', ...name.split('/'));
   mkdirSync(directory, { recursive: true });
   writeFileSync(join(directory, 'package.json'), JSON.stringify({
     name, version: '0.1.9', peerDependencies: { [ENTRY_PACKAGE]: '0.1.9' },
   }));
   fx.dump([
     foundationDump(),
     '- id: heluo-experts-gate',
     '  name: cordis:group',
     '  group: true',
     '  inject:',
     '    forgeEnterpriseBase: true',
     '    forgeEnterpriseBase@0.1.9: true',
     '  config:',
     '    - id: forge-experts',
     `      name: '${name}'`,
     '',
   ].join('\n'));
   assert.equal((await fx.verify()).verified.foundation, true);

   const undeclared = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
   delete undeclared.dependencies[name];
   writeFileSync(fx.manifestPath, JSON.stringify(undeclared));
   await assert.rejects(fx.verify(), { code: 'EXTENSION_VERSION_MISMATCH' });

   undeclared.dependencies[name] = 'file:old-experts.tgz';
   writeFileSync(fx.manifestPath, JSON.stringify(undeclared));
   rmSync(directory, { recursive: true, force: true });
   await assert.rejects(fx.verify(), { code: 'EXTENSION_VERSION_MISMATCH' });
 });

test('foundation v1 refuses a different native pnpm before changing an existing profile', async (t) => {
  const fx = foundationFixture(t, { pnpmVersion: '0.0.1' });
  const release = writeFoundationRelease(fx.root);
  const before = readFileSync(fx.manifestPath);
  const outcome = await fx.run(release);
  assert.equal(outcome.result.error?.code, 'PNPM_VERSION_UNVERIFIED');
  assert.match(outcome.result.error?.message ?? '', /实际输出：0\.0\.1/u);
  assert.deepEqual(fx.packageCalls, []);
  assert.deepEqual(readFileSync(fx.manifestPath), before);
  assert.equal(existsSync(join(fx.profileDir, '.heluo-enterprise-install.json')), false);
});

test('foundation v1 records exit code and stderr tail when native pnpm check fails', async (t) => {
  const fx = foundationFixture(t, { pnpmResult: { code: 1, stdout: '', stderr: 'bad .npmrc option\n' } });
  const outcome = await fx.run(writeFoundationRelease(fx.root));
  assert.equal(outcome.result.error?.code, 'PNPM_VERSION_UNVERIFIED');
  assert.match(outcome.result.error?.message ?? '', /退出码 1：bad \.npmrc option/u);

  const emptyFx = foundationFixture(t, { pnpmResult: { code: 0, stdout: '\n', stderr: '' } });
  const emptyOutcome = await emptyFx.run(writeFoundationRelease(emptyFx.root));
  assert.equal(emptyOutcome.result.error?.code, 'PNPM_VERSION_UNVERIFIED');
  assert.match(emptyOutcome.result.error?.message ?? '', /输出为空/u);
});

test('foundation v1 rejects an unverified actual Host before changing package selection', async (t) => {
  const fx = foundationFixture(t, { hostVersion: '0.2.3-alpha.1' });
  const release = writeFoundationRelease(fx.root);
  const before = readFileSync(fx.manifestPath, 'utf8');
  const outcome = await fx.run(release);
  assert.equal(outcome.result.error?.code, 'HOST_VERSION_UNVERIFIED');
  assert.deepEqual(fx.packageCalls, []);
  assert.equal(readFileSync(fx.manifestPath, 'utf8'), before);
});

test('foundation v1 rejects a substring, disabled row, nested impostor or O3 reflow without success evidence', async (t) => {
  for (const dump of [
    `# ${ENTRY_PACKAGE}\n- id: unrelated\n  name: harmless\n`,
    foundationDump().replace("name: '@heluo/forge-core-iam'", "name: '@heluo/forge-core-iam'\n  disabled: true"),
    foundationDump().replace("- id: heluo-iam\n  name: '@heluo/forge-core-iam'", "  config:\n    - id: heluo-iam\n      name: '@heluo/forge-core-iam'"),
    foundationDump().replace('id: credentials\n  disabled: true', 'id: credentials\n  disabled: false'),
    foundationDump().replace('id: credentials\n  disabled: true', 'id: credentials\n  disabled: !!js true'),
  ]) {
    const fx = foundationFixture(t, { dump });
    const release = writeFoundationRelease(fx.root);
    const outcome = await fx.run(release);
    assert.equal(outcome.result.error?.code, 'VERIFY_FAILED');
    assert.equal(existsSync(join(fx.profileDir, '.heluo-enterprise-install.json')), false);
  }
});

test('the standalone installer withdraws CLI registrations only after managed rollback prerequisites pass', async (t) => {
  const fx = foundationFixture(t);
  const old = writeFoundationRelease(join(fx.root, 'old'));
  const standalone = join(fx.root, 'standalone');
  const newer = writeFoundationRelease(standalone, { version: '0.2.1', directory: 'enterprise-plugin' });
  fx.useInstaller(await copyEmployeeInstaller(standalone));
  const initial = await fx.run(old);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));
  const receiptPath = join(fx.profileDir, '.heluo-enterprise-install.json');
  const originalReceipt = readFileSync(receiptPath, 'utf8');
  const originalArchive = readFileSync(old.tarballPath);
  const seedCliRegistration = () => {
    const record = JSON.stringify({ schema: 1, session: 'desktop', profileDir: realpathSync.native(fx.profileDir), node: process.execPath,
      installId: 'old-registration', installRecordSha256: sha256File(receiptPath) });
    mkdirSync(dirname(fx.cliRecords[0]), { recursive: true });
    for (const file of fx.cliRecords) writeFileSync(file, record);
  };
  seedCliRegistration();
  const userPatchPath = join(fx.profileDir, 'cordis.patch.yml');
  writeFileSync(userPatchPath, '# employee-owned\n[]\n');
  fx.packageCalls.length = 0;
  writeFileSync(old.tarballPath, 'no longer the trusted archive');
  assert.equal((await fx.run(newer)).result.error?.code, 'MAINTENANCE_REQUIRED');
  const refused = await fx.run(newer, '--maintenance');
  assert.equal(refused.result.error?.code, 'ROLLBACK_UNAVAILABLE');
  assert.deepEqual(fx.packageCalls, []);
  assert.equal(readFileSync(receiptPath, 'utf8'), originalReceipt);
  assert.deepEqual(fx.cliRecords.map(existsSync), [true, true], 'refused maintenance does not change the CLI registration');

  writeFileSync(old.tarballPath, originalArchive);
  const sumsPath = join(standalone, 'SHA256SUMS');
  const sums = readFileSync(sumsPath);
  writeFileSync(sumsPath, `${HEX('0')}  installer/cli-registration.mjs\n`);
  assert.equal((await fx.run(newer, '--maintenance')).result.error?.code, 'IAM_CLI_TARGET_INCOMPATIBLE');
  assert.deepEqual(fx.packageCalls, [], 'a mismatched helper must never be imported to withdraw a target');
  assert.deepEqual(fx.cliRecords.map(existsSync), [true, true]);
  writeFileSync(sumsPath, sums);
  fx.cliRecordsAtWrite.length = 0;
  fx.rejectNext.add(newer.tarballPath);
  const recovered = await fx.run(newer, '--maintenance');
  assert.equal(recovered.code, 1, 'rolling back still reports the failed upgrade');
  assert.equal(recovered.result.rollback?.status, 'restored', JSON.stringify(recovered.result));
  assert.ok(fx.packageCalls.some((args) => args[3] === 'add' && args[4] === old.tarballPath));
  assert.equal(readFileSync(receiptPath, 'utf8'), originalReceipt);
  assert.equal(readFileSync(userPatchPath, 'utf8'), '# employee-owned\n[]\n');
  assert.equal(JSON.parse(readFileSync(join(fx.profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'), 'package.json'), 'utf8')).version, '0.2.0');
  assert.deepEqual(fx.cliRecordsAtWrite, [[false, false], [false, false]], 'withdraw before both upgrade and rollback package writes');
  assert.deepEqual(fx.cliRecords.map(existsSync), [false, false], 'rollback leaves the CLI withdrawn');

  seedCliRegistration();
  fx.cliRecordsAtWrite.length = 0;
  const upgraded = await fx.run(newer, '--maintenance');
  assert.equal(upgraded.code, 0, JSON.stringify(upgraded.result));
  assert.equal(upgraded.result.artifact.identity, 'confirmed');
  assert.equal(upgraded.result.cli, undefined, 'standalone does not enable native CLI');
  assert.deepEqual(fx.cliRecordsAtWrite, [[false, false]]);
  assert.deepEqual(fx.cliRecords.map(existsSync), [false, false]);
});

test('the installer registers no CLI unless the shell hands over the package location', async (t) => {
  const fx = foundationFixture(t);
  const assetsRoot = join(fx.root, 'employee-assets');
  fx.useInstaller(await copyEmployeeInstaller(assetsRoot));
  const release = writeFoundationRelease(assetsRoot, { cliEntry: '// synthetic IAM entry\n', directory: 'enterprise-plugin' });
  const outcome = await fx.run(release);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.cli, undefined, 'the retired launcher route no longer registers anything implicitly');
  assert.deepEqual(fx.cliRecords.map(existsSync), [false, false]);
  // A handover for the retired Web session is not a desktop registration either.
  fx.useInstaller((input) => runInit({ ...input, cli: { assetsRoot, node: process.execPath, session: 'web' } }));
  const refused = await fx.run(release);
  assert.equal(refused.code, 0, JSON.stringify(refused.result));
  assert.equal(refused.result.cli, undefined);
  assert.deepEqual(fx.cliRecords.map(existsSync), [false, false]);
});

test('the installer registers the desktop CLI after a successful managed first installation', { skip: process.platform === 'win32' }, async (t) => {
  const fx = foundationFixture(t);
  const assetsRoot = join(fx.root, 'employee-assets');
  fx.useInstaller(await copyEmployeeInstaller(assetsRoot));
  const cliEntry = '// synthetic IAM entry\n';
  const release = writeFoundationRelease(assetsRoot, { cliEntry, directory: 'enterprise-plugin' });
  const target = `${process.platform}-${process.arch}`;
  const launcherFile = `installer/cli/${target}/heluo-forge`;
  const launcher = join(assetsRoot, launcherFile);
  const manifestPath = join(assetsRoot, 'employee-manifest.json');
  const sumsPath = join(assetsRoot, 'SHA256SUMS');
  mkdirSync(dirname(launcher), { recursive: true });
  writeFileSync(launcher, '#!/bin/sh\nprintf "heluo-forge cli/1\\n"\n');
  writeFileSync(manifestPath, JSON.stringify({ schema: 'heluo-employee-package/1', version: '0.2.0',
    packages: [{ role: 'enterprise', sha256: release.metadata.tarball.sha256 }], cli: {
      protocol: 1, entrySha256: createHash('sha256').update(cliEntry).digest('hex'),
      binaries: [{ target, file: launcherFile, sha256: sha256File(launcher) }],
    } }));
  writeFileSync(sumsPath, `${readFileSync(sumsPath, 'utf8')}${sha256File(manifestPath)}  employee-manifest.json\n${sha256File(launcher)}  ${launcherFile}\n`);
  // The shell hands over the package location and its own Node; nothing else enables registration.
  fx.useInstaller((input) => runInit({ ...input, cli: { assetsRoot, node: process.execPath, session: 'desktop' } }));
  const outcome = await fx.run(release);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.deepEqual(fx.cliRecordsAtWrite, [[false, false]], 'no registration yet at the package write');
  assert.equal(outcome.result.cli?.status, 'registered');
  assert.equal(outcome.result.cli.session, 'desktop');
  assert.deepEqual(readFileSync(fx.cliRecords[0]), readFileSync(fx.cliRecords[1]));
  const record = JSON.parse(readFileSync(fx.cliRecords[0], 'utf8'));
  const { dev, ino } = lstatSync(dirname(dirname(fx.profileDir)), { bigint: true });
  assert.equal(record.schema, 2);
  assert.equal(record.profileRootIdentity, `${BigInt.asUintN(64, dev)}:${BigInt.asUintN(64, ino)}`);
  assert.equal(record.installRecordSha256, sha256File(join(fx.profileDir, '.heluo-enterprise-install.json')));
});

async function registeredDesktop(t) {
  const fx = foundationFixture(t);
  const assetsRoot = join(fx.root, 'employee-assets');
  await copyEmployeeInstaller(assetsRoot);
  const installer = await import(pathToFileURL(join(assetsRoot, 'installer', 'init-enterprise-plugin.mjs')));
  const cli = { assetsRoot, node: process.execPath, session: 'desktop' };
  fx.useInstaller((input) => installer.runInit({ ...input, cli, deferCli: true }));
  const cliEntry = '// synthetic IAM entry\n';
  const release = writeFoundationRelease(assetsRoot, { cliEntry, directory: 'enterprise-plugin' });
  const target = `${process.platform}-${process.arch}`;
  const launcherFile = `installer/cli/${target}/heluo-forge`;
  const launcher = join(assetsRoot, launcherFile);
  const manifestPath = join(assetsRoot, 'employee-manifest.json');
  const sumsPath = join(assetsRoot, 'SHA256SUMS');
  mkdirSync(dirname(launcher), { recursive: true });
  writeFileSync(launcher, '#!/bin/sh\nprintf "heluo-forge cli/1\\n"\n');
  writeFileSync(manifestPath, JSON.stringify({ schema: 'heluo-employee-package/1', version: '0.2.0',
    packages: [{ role: 'enterprise', sha256: release.metadata.tarball.sha256 }], cli: {
      protocol: 1, entrySha256: createHash('sha256').update(cliEntry).digest('hex'),
      binaries: [{ target, file: launcherFile, sha256: sha256File(launcher) }],
    } }));
  writeFileSync(sumsPath, `${readFileSync(sumsPath, 'utf8')}${sha256File(manifestPath)}  employee-manifest.json\n${sha256File(launcher)}  ${launcherFile}\n`);
  const deferred = await fx.run(release);
  assert.equal(deferred.code, 0, JSON.stringify(deferred.result));
  assert.deepEqual(deferred.result.cli, { status: 'deferred' });
  assert.deepEqual(fx.cliRecords.map(existsSync), [true, true], 'the installer publishes registration before returning deferred');
  assert.deepEqual(readFileSync(fx.cliRecords[0]), readFileSync(fx.cliRecords[1]));
  const published = readFileSync(fx.cliRecords[0]);
  const input = { assetsRoot, node: process.execPath, session: 'desktop', profileDir: fx.profileDir, env: fx.env,
    home: fx.home, expectedTarballSha256: release.metadata.tarball.sha256 };
  return { fx, installer, assetsRoot, published, input };
}

test('current startup binding shares one tree scan with the trusted verifier and never reuses a changed receipt', { skip: process.platform === 'win32' }, async (t) => {
  const { fx, installer, published, input } = await registeredDesktop(t);
  const root = join(fx.profileDir, 'node_modules', ENTRY_PACKAGE);
  const receiptPath = join(fx.profileDir, '.heluo-enterprise-install.json');
  const original = readFileSync(receiptPath);
  let scans = 0;
  const readDirectory = fs.readdirSync;
  const mock = t.mock.method(fs, 'readdirSync', (path, ...options) => {
    if (path === root) scans++;
    return readDirectory(path, ...options);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const expose = await installer.prepareStartupCli(input);
  assert.equal(scans, 0, 'a read-only CLI match cannot publish a new registration');
  const { installation } = await verifyInstalledFoundation({
    profile: 'heluo-desktop', dsh: writeDsh(fx.root), env: fx.env, pairedProbe: true,
    exec: async () => ({ code: 0, stdout: DEFAULT_HOST_VERSION + '\nheluo-version-ms=1\n' + foundationDump() }),
  });
  assert.equal((await expose(installation)).status, 'registered');
  assert.equal(scans, 1);
  assert.deepEqual(readFileSync(fx.cliRecords[0]), published);
  await assert.rejects(expose(installation), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  const stale = await installer.prepareStartupCli(input);
  writeFileSync(receiptPath, JSON.stringify({ ...installation, installedTreeSha256: HEX('f') }));
  await assert.rejects(stale(installation), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  writeFileSync(receiptPath, original);
  rmSync(fx.cliRecords[1]);
  const afterRepair = await installer.prepareStartupCli(input);
  assert.equal(existsSync(fx.cliRecords[1]), true);
  assert.equal(scans, 2, 'a repair needs a fresh full scan before publication');
  assert.equal((await afterRepair(installation)).status, 'registered');
  rmSync(fx.cliRecords[1]);
  writeFileSync(join(root, 'changed.mjs'), 'changed');
  await assert.rejects(installer.prepareStartupCli(input), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  assert.equal(existsSync(fx.cliRecords[1]), false);
});

test('a CLI registration the first run defers is completed by the repair as if the installer had done it', { skip: process.platform === 'win32' }, async (t) => {
  const { fx, installer, assetsRoot, published } = await registeredDesktop(t);
  assert.equal(await installer.cliRegistrationCurrent({ assetsRoot, node: process.execPath, session: 'desktop', profileDir: fx.profileDir, env: fx.env, home: fx.home }), true);
  // What the shell does while the workspace starts: expose PATH without rewriting the published registration.
  const registered = await installer.exposeCli({ assetsRoot, node: process.execPath, session: 'desktop', profileDir: fx.profileDir, env: fx.env, home: fx.home });
  assert.equal(registered.status, 'registered');
  assert.deepEqual(readFileSync(fx.cliRecords[0]), published, 'exposeCli leaves the published registration untouched');
  assert.deepEqual(readFileSync(fx.cliRecords[1]), published);
  const repaired = await installer.repairCli({ assetsRoot, node: process.execPath, session: 'desktop', profileDir: fx.profileDir, env: fx.env, home: fx.home });
  assert.equal(repaired.status, 'registered');
  assert.deepEqual(readFileSync(fx.cliRecords[0]), published, 'repairCli also leaves the published registration untouched');
  assert.deepEqual(readFileSync(fx.cliRecords[1]), published);
  const record = JSON.parse(readFileSync(fx.cliRecords[0], 'utf8'));
  const { dev, ino } = lstatSync(dirname(dirname(fx.profileDir)), { bigint: true });
  assert.equal(record.schema, 2);
  assert.equal(record.profileRootIdentity, `${BigInt.asUintN(64, dev)}:${BigInt.asUintN(64, ino)}`);
  assert.equal(record.installRecordSha256, sha256File(join(fx.profileDir, '.heluo-enterprise-install.json')));
});

const discoveryFixture = async () => ({
  ok: true, status: 200, json: async () => ({ issuer: 'https://iam.corp.example/oidc' }),
});

function addFoundationSecret(release) {
  const secret = writeSecretBundle(release.dir);
  release.metadata.config.secretEmbedded = true;
  writeFileSync(join(release.dir, METADATA_FILE), JSON.stringify(release.metadata));
  return join(release.dir, secret.file);
}

function runWithDesktopArchive(fx, release, ...flags) {
  fx.useInstaller((input) => runInit({ ...input, desktopArchiveDigest: release.desktopArchiveDigest }));
  return fx.run(release, ...flags);
}

function desktopArchive(fx, digest, component, release) {
  return join(fx.home, '.dsh', 'enterprise-archives', digest.slice(0, 12), component, basename(release.tarballPath));
}

const DESKTOP_XIAOYUAN = '@heluo/forge-plugin-xiaoyuan';

function desktopXiaoyuanFixture(t, { dumpGate = (gate) => gate, afterAdd, fetchImpl } = {}) {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop', afterAdd, fetchImpl });
  const readProfile = () => JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  const installedDir = (name) => join(fx.profileDir, 'node_modules', name);
  const readInstalled = (name) => {
    const file = join(installedDir(name), 'package.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  };
  fx.dump(() => {
    const version = readInstalled(ENTRY_PACKAGE)?.version;
    const selected = readProfile().dsh.profile.bundles.includes(DESKTOP_XIAOYUAN);
    const gate = [
      '- id: heluo-xiaoyuan-gate',
      '  name: cordis:group',
      '  group: true',
      '  inject:',
      '    forgeEnterpriseBase: true',
      `    forgeEnterpriseBase@${version}: true`,
      '  config:',
      '    - id: heluo-xiaoyuan',
      `      name: '${DESKTOP_XIAOYUAN}'`,
      '',
    ].join('\n');
    return foundationDump({ version }) + (selected ? dumpGate(gate, version) : '');
  });
  function delivery(version, desktopArchiveDigest) {
    const root = join(fx.root, version);
    const base = { ...writeFoundationRelease(root, { version }), desktopArchiveDigest };
    const manifest = {
      name: DESKTOP_XIAOYUAN, version, peerDependencies: { [ENTRY_PACKAGE]: version },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    };
    const body = writeBundleTarball([{ path: 'package.json', body: JSON.stringify(manifest) }]);
    const tarballPath = join(root, 'xiaoyuan.tgz');
    writeFileSync(tarballPath, body);
    const xiaoyuan = { tarballPath, version, sha256: sha256File(tarballPath) };
    const stagedPath = desktopArchive(fx, desktopArchiveDigest, 'xiaoyuan-plugin', xiaoyuan);
    fx.deliveries.set(stagedPath, { manifest });
    fx.deliveries.set(desktopArchive(fx, desktopArchiveDigest, 'enterprise-plugin', base), base);
    return { base, xiaoyuan, stagedPath, manifest };
  }
  const run = ({ base, xiaoyuan }, ...flags) => {
    fx.useInstaller((input) => runInit({ ...input, desktopArchiveDigest: base.desktopArchiveDigest, desktopXiaoyuan: xiaoyuan }));
    return fx.run(base, '--maintenance', ...flags);
  };
  const select = () => {
    const manifest = readProfile();
    manifest.dsh.profile.bundles.splice(0, 0, DESKTOP_XIAOYUAN);
    writeFileSync(fx.manifestPath, JSON.stringify(manifest));
  };
  const pendingPath = join(fx.profileDir, '.heluo-xiaoyuan-pending-selection.json');
  return { ...fx, delivery, run, readProfile, readInstalled, select, installedDir, pendingPath };
}

test('managed desktop Xiaoyuan installs disabled, retains the matching installation on retries', async (t) => {
  const fx = desktopXiaoyuanFixture(t);
  const packageDelivery = fx.delivery('0.2.0', 'a'.repeat(64));
  assert.equal((await fx.run(packageDelivery, '--dry-run')).result.status, 'dry-run');
  assert.deepEqual(fx.packageCalls, []);

  const setup = await fx.run(packageDelivery);
  assert.equal(setup.result.status, 'installed', JSON.stringify(setup.result));
  assert.deepEqual(setup.result.xiaoyuan, { status: 'installed', version: '0.2.0', enabled: false });
  assert.equal(fx.readProfile().dependencies[DESKTOP_XIAOYUAN], `file:${packageDelivery.stagedPath}`);
  assert.deepEqual(fx.readProfile().dsh.profile.bundles, [ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
  assert.deepEqual(fx.readInstalled(DESKTOP_XIAOYUAN), packageDelivery.manifest);
  assert.equal(fx.packageCalls.length, 1);
  fx.select();
  assert.deepEqual((await fx.run(packageDelivery)).result.xiaoyuan, { status: 'already-installed', version: '0.2.0', enabled: true });
  assert.equal(fx.packageCalls.length, 1);
  await fx.verify();
});

test('managed desktop Xiaoyuan pauses a selected same-version copy before reinstalling without verified evidence', async (t) => {
  let retrying = false;
  let bundlesDuringAdd;
  const fx = desktopXiaoyuanFixture(t, {
    afterAdd: ({ manifestPath }) => {
      if (retrying) bundlesDuringAdd = JSON.parse(readFileSync(manifestPath, 'utf8')).dsh.profile.bundles;
    },
  });
  const delivery = fx.delivery('0.2.0', 'a'.repeat(64));
  assert.equal((await fx.run(delivery)).code, 0);
  fx.select();
  rmSync(join(fx.profileDir, '.heluo-xiaoyuan-install.json'));

  retrying = true;
  const repaired = await fx.run(delivery);
  assert.deepEqual(repaired.result.xiaoyuan, { status: 'installed', version: '0.2.0', enabled: true });
  assert.deepEqual(bundlesDuringAdd, [ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
  assert.deepEqual(fx.readProfile().dsh.profile.bundles, [DESKTOP_XIAOYUAN, ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
  await fx.verify();
});

test('managed desktop Xiaoyuan refuses requests outside verified desktop profile maintenance', async (t) => {
  const release = tempRoot(t);
  const digest = 'a'.repeat(64);
  for (const [profile, maintenance, desktopArchiveDigest] of [
    ['web', true, digest],
    ['heluo-desktop', false, digest],
    ['heluo-desktop', true, undefined],
  ]) {
    const result = await runInit({
      argv: ['--release', release, '--profile', profile, '--json', ...(maintenance ? ['--maintenance'] : [])],
      desktopXiaoyuan: null,
      desktopArchiveDigest,
      exec: () => assert.fail('invalid desktop maintenance inputs must not execute DSH'),
    });
    assert.equal(result.code, 1);
    // 非 heluo-desktop 的目标在解析参数时就被拒绝，走不到装配参数的校验。
    assert.equal(result.result.error.code, profile === 'heluo-desktop' ? 'BAD_ARGUMENT' : 'PROFILE_INVALID');
    if (profile === 'heluo-desktop') assert.match(result.result.error.message, /小原AI助手随包装配/u);
  }
});

for (const enabled of [false, true]) {
  test(`managed desktop Xiaoyuan upgrades the same name and preserves the ${enabled ? 'enabled' : 'disabled'} selection`, async (t) => {
    const fx = desktopXiaoyuanFixture(t);
    const old = fx.delivery('0.2.0', 'a'.repeat(64));
    assert.equal((await fx.run({ base: old.base })).code, 0);
    const prior = fx.readProfile();
    prior.dependencies[DESKTOP_XIAOYUAN] = `file:${old.xiaoyuan.tarballPath}`;
    const pluginDir = fx.installedDir(DESKTOP_XIAOYUAN);
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, 'package.json'), JSON.stringify(old.manifest));
    writeFileSync(fx.manifestPath, JSON.stringify(prior));
    if (enabled) fx.select();
    const selection = fx.readProfile().dsh.profile.bundles;
    const userConfig = join(fx.profileDir, 'cordis.patch.yml');
    writeFileSync(userConfig, '# user settings\n[]\n');

    const next = fx.delivery('0.2.1', 'b'.repeat(64));
    const upgraded = await fx.run(next);
    assert.equal(upgraded.result.status, 'installed', JSON.stringify(upgraded.result));
    assert.deepEqual(upgraded.result.xiaoyuan, { status: 'installed', version: '0.2.1', enabled });
    assert.deepEqual(fx.readProfile().dsh.profile.bundles, selection);
    assert.deepEqual(fx.readInstalled(DESKTOP_XIAOYUAN), next.manifest);
    assert.equal(readFileSync(userConfig, 'utf8'), '# user settings\n[]\n');
    await fx.verify();
  });
}

for (const newDelivery of [false, true]) {
  test(`managed desktop Xiaoyuan restores a failed upgrade with ${newDelivery ? 'a rebuilt delivery' : 'the same delivery'}`, async (t) => {
    const fx = desktopXiaoyuanFixture(t);
    assert.equal((await fx.run(fx.delivery('0.2.0', 'a'.repeat(64)))).code, 0);
    fx.select();
    const next = fx.delivery('0.2.1', 'b'.repeat(64));
    fx.rejectAll.add(next.stagedPath);
    const upgraded = await fx.run(next);
    assert.equal(upgraded.result.status, 'installed', JSON.stringify(upgraded.result));
    assert.deepEqual(upgraded.result.xiaoyuan, { status: 'failed', code: 'XIAOYUAN_INSTALL_FAILED', enabled: false });
    assert.deepEqual(fx.readProfile().dsh.profile.bundles, [ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
    assert.equal(fx.readInstalled(ENTRY_PACKAGE).version, '0.2.1');
    assert.equal(fx.readInstalled(DESKTOP_XIAOYUAN).version, '0.2.0');
    await fx.verify();

    fx.rejectAll.delete(next.stagedPath);
    const repaired = newDelivery ? fx.delivery('0.2.1', 'c'.repeat(64)) : next;
    const retry = await fx.run(repaired);
    assert.deepEqual(retry.result.xiaoyuan, { status: 'installed', version: '0.2.1', enabled: true });
    assert.deepEqual(fx.readProfile().dsh.profile.bundles, [DESKTOP_XIAOYUAN, ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
    assert.equal(existsSync(fx.pendingPath), false);
    await fx.verify();
  });
}

test('managed desktop Xiaoyuan falls back to isolated install and succeeds when merged add fails', async (t) => {
  const fx = desktopXiaoyuanFixture(t);
  assert.equal((await fx.run(fx.delivery('0.2.0', 'a'.repeat(64)))).code, 0);
  fx.select();
  const next = fx.delivery('0.2.1', 'b'.repeat(64));
  // Reject ONLY the first merged add containing next.stagedPath; the subsequent isolated retry in
  // completeDesktopXiaoyuan must execute and succeed instead of short-circuiting with XIAOYUAN_INSTALL_FAILED.
  fx.rejectNext.add(next.stagedPath);
  const upgraded = await fx.run(next);
  assert.equal(upgraded.result.status, 'installed', JSON.stringify(upgraded.result));
  assert.deepEqual(upgraded.result.xiaoyuan, { status: 'installed', version: '0.2.1', enabled: true });
  assert.deepEqual(fx.readProfile().dsh.profile.bundles, [DESKTOP_XIAOYUAN, ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
  assert.equal(fx.readInstalled(ENTRY_PACKAGE).version, '0.2.1');
  assert.equal(fx.readInstalled(DESKTOP_XIAOYUAN).version, '0.2.1');
  const mergedCalls = fx.packageCalls.filter((args) => args[3] === 'add' && args.includes(next.stagedPath) && args.slice(4).filter((a) => !a.startsWith('-')).length === 2);
  const xiaoyuanIsolatedCalls = fx.packageCalls.filter((args) => args[3] === 'add' && args.includes(next.stagedPath) && args.slice(4).filter((a) => !a.startsWith('-')).length === 1);
  assert.equal(mergedCalls.length, 1, 'merged dsh plugin add runs first');
  assert.equal(xiaoyuanIsolatedCalls.length, 1, 'isolated fallback dsh plugin add runs after merged add fails');
  await fx.verify();
});

for (const [label, archive, code] of [
  ['damaged archives', () => ({ invalid: true }), 'XIAOYUAN_ARCHIVE_INVALID'],
  ['absent archives', () => null, 'XIAOYUAN_VERSION_MISMATCH'],
  ['archives requiring another base', (old) => old.xiaoyuan, 'XIAOYUAN_VERSION_MISMATCH'],
]) {
  test(`managed desktop Xiaoyuan preserves selection despite ${label}`, async (t) => {
    const fx = desktopXiaoyuanFixture(t);
    const old = fx.delivery('0.2.0', 'a'.repeat(64));
    assert.equal((await fx.run(old)).code, 0);
    fx.select();
    const next = fx.delivery('0.2.1', 'b'.repeat(64));
    const upgrade = await fx.run({ ...next, xiaoyuan: archive(old) });
    assert.equal(upgrade.code, 0, JSON.stringify(upgrade.result));
    assert.deepEqual(upgrade.result.xiaoyuan, { status: 'failed', code, enabled: false });
    assert.deepEqual(fx.readProfile().dsh.profile.bundles, [ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
    assert.equal(fx.readInstalled(ENTRY_PACKAGE).version, '0.2.1');
    assert.equal(fx.readInstalled(DESKTOP_XIAOYUAN).version, '0.2.0');
    assert.equal(JSON.parse(readFileSync(fx.pendingPath, 'utf8')).index, 0);
    await fx.verify();

    const repair = await fx.run(fx.delivery('0.2.1', 'c'.repeat(64)));
    assert.deepEqual(repair.result.xiaoyuan, { status: 'installed', version: '0.2.1', enabled: true });
    assert.deepEqual(fx.readProfile().dsh.profile.bundles, [DESKTOP_XIAOYUAN, ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
  });
}

test('managed desktop Xiaoyuan keeps the current selection if it cannot save it before suspending', async (t) => {
  const fx = desktopXiaoyuanFixture(t);
  assert.equal((await fx.run(fx.delivery('0.2.0', 'a'.repeat(64)))).code, 0);
  fx.select();
  const before = fx.readProfile();
  const steps = fx.packageCalls.length;
  mkdirSync(fx.pendingPath);

  const result = await fx.run(fx.delivery('0.2.1', 'b'.repeat(64)));
  assert.equal(result.code, 1, JSON.stringify(result.result));
  assert.equal(result.result.error.code, 'XIAOYUAN_SELECTION_WRITE_FAILED');
  assert.deepEqual(fx.readProfile(), before);
  assert.equal(fx.packageCalls.length, steps);
  assert.equal(fx.readInstalled(ENTRY_PACKAGE).version, '0.2.0');
  await fx.verify();
});

test('managed desktop Xiaoyuan keeps the base ready if saving an initially disabled selection fails', async (t) => {
  const fx = desktopXiaoyuanFixture(t);
  mkdirSync(fx.pendingPath);
  const result = await fx.run(fx.delivery('0.2.0', 'a'.repeat(64)));
  assert.equal(result.code, 0, JSON.stringify(result.result));
  assert.deepEqual(result.result.xiaoyuan, { status: 'failed', code: 'XIAOYUAN_SELECTION_WRITE_FAILED', enabled: false });
  assert.deepEqual(fx.readProfile().dsh.profile.bundles, [ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
  assert.equal(fx.readInstalled(DESKTOP_XIAOYUAN), null);
  await fx.verify();
});

for (const [label, changeGate] of [
  ['missing', () => ''],
  ['for another base', (gate, version) => gate.replace(`forgeEnterpriseBase@${version}: true`, 'forgeEnterpriseBase@0.1.0: true')],
]) {
  test(`managed desktop Xiaoyuan suspends the restored selection when its effective gate is ${label}`, async (t) => {
    let invalidGate = true;
    const fx = desktopXiaoyuanFixture(t, { dumpGate: (gate, version) => invalidGate ? changeGate(gate, version) : gate });
    assert.equal((await fx.run(fx.delivery('0.2.0', 'a'.repeat(64)))).code, 0);
    fx.select();
    const next = fx.delivery('0.2.1', 'b'.repeat(64));

    const upgrade = await fx.run(next);
    assert.equal(upgrade.code, 0, JSON.stringify(upgrade.result));
    assert.deepEqual(upgrade.result.xiaoyuan, { status: 'failed', code: 'XIAOYUAN_INSTALL_UNVERIFIED', enabled: false });
    assert.deepEqual(fx.readInstalled(DESKTOP_XIAOYUAN), next.manifest);
    assert.deepEqual(fx.readProfile().dsh.profile.bundles, [ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
    assert.equal(JSON.parse(readFileSync(fx.pendingPath, 'utf8')).index, 0);
    await fx.verify();

    invalidGate = false;
    assert.deepEqual((await fx.run(next)).result.xiaoyuan, { status: 'installed', version: '0.2.1', enabled: true });
    await fx.verify();
  });
}

test('managed desktop Xiaoyuan rejects a different installed version after native add selected it', async (t) => {
  let nativeSelected = false;
  const fx = desktopXiaoyuanFixture(t, {
    afterAdd: ({ manifestPath, profileDir }) => {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (!manifest.dsh.profile.bundles.includes(DESKTOP_XIAOYUAN)) return;
      nativeSelected = true;
      const pkg = join(profileDir, 'node_modules', DESKTOP_XIAOYUAN, 'package.json');
      const installed = JSON.parse(readFileSync(pkg, 'utf8'));
      writeFileSync(pkg, JSON.stringify({ ...installed, version: '0.1.0' }));
    },
  });

  const result = await fx.run(fx.delivery('0.2.0', 'a'.repeat(64)));
  assert.equal(result.code, 0, JSON.stringify(result.result));
  assert.equal(nativeSelected, true);
  assert.deepEqual(result.result.xiaoyuan, { status: 'failed', code: 'XIAOYUAN_INSTALL_UNVERIFIED', enabled: false });
  assert.deepEqual(fx.readProfile().dsh.profile.bundles, [ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
  assert.equal(JSON.parse(readFileSync(fx.pendingPath, 'utf8')).index, -1);
  await fx.verify();
});

for (const newDelivery of [false, true]) {
  test(`managed desktop Xiaoyuan keeps an interrupted first install off with ${newDelivery ? 'a rebuilt delivery' : 'the same delivery'}`, async (t) => {
    const fx = desktopXiaoyuanFixture(t);
    const delivery = fx.delivery('0.2.0', 'a'.repeat(64));
    assert.equal((await fx.run(delivery)).code, 0);
    // Simulate interruption after native add selected the bundle.
    fx.select();
    writeFileSync(fx.pendingPath, JSON.stringify({ digest: delivery.base.desktopArchiveDigest, index: -1 }));
    const retry = newDelivery ? fx.delivery('0.2.0', 'b'.repeat(64)) : delivery;
    const retried = await fx.run(retry);
    assert.deepEqual(retried.result.xiaoyuan, { status: 'installed', version: '0.2.0', enabled: false });
    assert.deepEqual(fx.readProfile().dsh.profile.bundles, [ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
  });
}

test('managed desktop Xiaoyuan treats a removed plugin as a fresh installation', async (t) => {
  const fx = desktopXiaoyuanFixture(t);
  assert.equal((await fx.run(fx.delivery('0.2.0', 'a'.repeat(64)))).code, 0);
  const profile = fx.readProfile();
  delete profile.dependencies[DESKTOP_XIAOYUAN];
  writeFileSync(fx.manifestPath, JSON.stringify(profile));
  writeFileSync(fx.pendingPath, JSON.stringify({ index: 0 }));

  const result = await fx.run(fx.delivery('0.2.1', 'b'.repeat(64)));
  assert.deepEqual(result.result.xiaoyuan, { status: 'installed', version: '0.2.1', enabled: false });
  assert.equal(existsSync(fx.pendingPath), false);
});

test('desktop archive keeps only the tarball through an IAM failure, retry and secret consumption', async (t) => {
  let discoveryDown = true;
  let writes = 0;
  const fx = foundationFixture(t, {
    fetchImpl: async () => {
      if (discoveryDown) throw Object.assign(new Error('synthetic DNS failure'), { code: 'ENOTFOUND' });
      return discoveryFixture();
    },
    scriptExec: async (args) => {
      assert.deepEqual(args.slice(1, 3), ['client-secret', 'set']);
      writes += 1;
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  const release = { ...writeFoundationRelease(fx.root), desktopArchiveDigest: 'a'.repeat(64) };
  const secret = addFoundationSecret(release);
  const archive = desktopArchive(fx, release.desktopArchiveDigest, 'enterprise-plugin', release);
  fx.deliveries.set(archive, release);

  const dryRun = await runWithDesktopArchive(fx, release, '--dry-run');
  assert.equal(dryRun.result.status, 'dry-run');
  assert.equal(existsSync(dirname(archive)), false);
  const failure = await runWithDesktopArchive(fx, release);
  assert.equal(failure.result.error?.code, 'IAM_DISCOVERY_FAILED');
  assert.equal(existsSync(secret), true);
  assert.equal(writes, 0);
  assert.deepEqual(readdirSync(dirname(archive)), [basename(archive)]);
  assert.equal(sha256File(archive), release.metadata.tarball.sha256);
  if (process.platform !== 'win32') assert.equal(statSync(archive).mode & 0o777, 0o600);

  discoveryDown = false;
  const retry = await runWithDesktopArchive(fx, release);
  assert.equal(retry.result.clientSecret, 'provisioned', JSON.stringify(retry.result));
  const { binding } = readEmbeddedClientSecret(release.dir);
  const scope = ['https://iam.corp.example/oidc', binding.clientId, binding.clientAuthMethod, binding.clientSecretRef];
  assert.equal(retry.result.clientSecretScopeDigest, createHash('sha256').update(JSON.stringify(scope)).digest('hex'));
  assert.equal(existsSync(secret), false);
  assert.equal((await runWithDesktopArchive(fx, release)).result.clientSecret, 'already-removed');
  assert.equal(writes, 1);
  assert.deepEqual(readdirSync(dirname(archive)), [basename(archive)]);
});

test('desktop archive removes only the verified legacy secret copy after successful provisioning', async (t) => {
  let firstAttempt = true;
  const fx = foundationFixture(t, {
    fetchImpl: async () => {
      if (firstAttempt) throw Object.assign(new Error('synthetic network outage'), { code: 'ECONNRESET' });
      return discoveryFixture();
    },
    scriptExec: async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const release = { ...writeFoundationRelease(fx.root), desktopArchiveDigest: 'c'.repeat(64) };
  const secret = addFoundationSecret(release);
  const archive = desktopArchive(fx, release.desktopArchiveDigest, 'enterprise-plugin', release);
  mkdirSync(dirname(archive), { recursive: true });
  const legacyCopy = join(dirname(archive), basename(secret));
  const neighbor = join(dirname(archive), 'unrelated-file.txt');
  copyFileSync(secret, legacyCopy);
  writeFileSync(neighbor, 'unrelated fixture');
  fx.deliveries.set(archive, release);

  const failed = await runWithDesktopArchive(fx, release);
  assert.equal(failed.result.error?.code, 'IAM_DISCOVERY_FAILED');
  assert.equal(existsSync(secret), true);
  assert.equal(existsSync(legacyCopy), true);

  firstAttempt = false;
  const recovered = await runWithDesktopArchive(fx, release);
  assert.equal(recovered.result.clientSecret, 'provisioned', JSON.stringify(recovered.result));
  assert.equal(existsSync(secret), false);
  assert.equal(existsSync(legacyCopy), false);
  assert.equal(readFileSync(neighbor, 'utf8'), 'unrelated fixture');
  assert.equal(sha256File(archive), release.metadata.tarball.sha256);
});

test('desktop archive refuses a linked cache directory before package operations', async (t) => {
  const fx = foundationFixture(t);
  const release = { ...writeFoundationRelease(fx.root), desktopArchiveDigest: 'a'.repeat(64) };
  const outside = join(fx.root, 'outside');
  mkdirSync(outside);
  const cache = join(fx.home, '.dsh', 'enterprise-archives');
  symlinkSync(outside, cache, process.platform === 'win32' ? 'junction' : 'dir');

  const outcome = await runWithDesktopArchive(fx, release);
  assert.equal(outcome.result.error?.code, 'ASSETS_ARCHIVE_INVALID');
  assert.deepEqual(fx.packageCalls, []);
  assert.deepEqual(readdirSync(outside), []);
});

test('desktop archive refuses a read-only embedded secret source before changing the profile', {
  skip: process.getuid?.() === 0,
}, async (t) => {
  let credentialWrites = 0;
  const fx = foundationFixture(t, {
    fetchImpl: discoveryFixture,
    scriptExec: async () => {
      credentialWrites += 1;
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  const old = writeFoundationRelease(join(fx.root, 'old'));
  assert.equal((await fx.run(old)).code, 0);
  const before = readFileSync(fx.manifestPath);
  const next = { ...writeFoundationRelease(join(fx.root, 'new'), { version: '0.2.1' }), desktopArchiveDigest: 'b'.repeat(64) };
  const secret = addFoundationSecret(next);
  const archive = desktopArchive(fx, next.desktopArchiveDigest, 'enterprise-plugin', next);
  fx.deliveries.set(archive, next);
  fx.packageCalls.length = 0;

  // Windows chmod changes the file's read-only attribute, not directory ACLs.
  const readOnlyPath = process.platform === 'win32' ? secret : next.dir;
  chmodSync(readOnlyPath, 0o500);
  let outcome;
  try {
    outcome = await runWithDesktopArchive(fx, next, '--maintenance');
  } finally {
    chmodSync(readOnlyPath, 0o700);
  }
  assert.equal(outcome.result.error?.code, 'IAM_SECRET_DELIVERY_NOT_WRITABLE', JSON.stringify(outcome.result));
  assert.deepEqual(fx.packageCalls, []);
  assert.equal(credentialWrites, 0);
  assert.deepEqual(readFileSync(fx.manifestPath), before);
  assert.equal(existsSync(secret), true);
  assert.equal(existsSync(archive), false);
});

test('system DEB desktop setup provisions its read-only IAM source without changing package files', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async (t) => {
  const writes = [];
  const fx = foundationFixture(t, {
    profileName: 'heluo-desktop',
    fetchImpl: discoveryFixture,
    scriptExec: async (args, options) => {
      writes.push({ args, input: Buffer.from(options.input) });
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  const release = { ...writeFoundationRelease(fx.root), desktopArchiveDigest: 'a'.repeat(64) };
  const secret = addFoundationSecret(release);
  const bytes = readFileSync(secret);
  const archive = desktopArchive(fx, release.desktopArchiveDigest, 'enterprise-plugin', release);
  fx.deliveries.set(archive, release);
  fx.useInstaller((input) => runInit({
    ...input, desktopArchiveDigest: release.desktopArchiveDigest, retainSecretSource: true,
  }));
  chmodSync(release.dir, 0o555);
  try {
    assert.throws(() => preflightDesktopDelivery(release.dir), { code: 'IAM_SECRET_DELIVERY_NOT_WRITABLE' });
    preflightDesktopDelivery(release.dir, { retainSecretSource: true });
    const outcome = await fx.run(release);
    assert.equal(outcome.result.status, 'installed', JSON.stringify(outcome.result));
    assert.equal(outcome.result.clientSecret, 'provisioned');
    assert.equal(outcome.result.clientSecretScopeDigest, undefined, 'the desktop must not schedule deletion on restart');
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].args.slice(1, 3), ['client-secret', 'set']);
    assert.deepEqual(writes[0].input, bytes);
    assert.deepEqual(readFileSync(secret), bytes);
    assert.deepEqual(readdirSync(dirname(archive)), [basename(archive)]);
  } finally {
    chmodSync(release.dir, 0o700);
  }
});

test('retention of the system delivery IAM source requires the verified desktop archive digest', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const source = addFoundationSecret(release);
  fx.useInstaller((input) => runInit({ ...input, retainSecretSource: true }));
  const outcome = await fx.run(release);
  assert.equal(outcome.result.error?.code, 'BAD_ARGUMENT');
  assert.match(outcome.result.error.message, /系统安装包/u);
  assert.equal(existsSync(source), true);
  assert.deepEqual(fx.packageCalls, []);
});

test('desktop archive installs from a read-only delivery without an embedded IAM secret', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async (t) => {
  const fx = foundationFixture(t);
  const release = { ...writeFoundationRelease(fx.root), desktopArchiveDigest: 'a'.repeat(64) };
  const archive = desktopArchive(fx, release.desktopArchiveDigest, 'enterprise-plugin', release);
  fx.deliveries.set(archive, release);
  chmodSync(release.dir, 0o500);
  try {
    const outcome = await runWithDesktopArchive(fx, release);
    assert.equal(outcome.result.status, 'installed', JSON.stringify(outcome.result));
    assert.equal(outcome.result.clientSecret, 'absent');
    assert.deepEqual(fx.packageCalls[0].slice(4), [archive, '--offline', '--ignore-scripts']);
  } finally {
    chmodSync(release.dir, 0o700);
  }
});

// ---- secrets manifest (CORP-DSH-ARCH-009 §7.3) -------------------------------------

/** 员工包密钥清单里的两类条目：带绑定字段的 IAM 客户端密钥，与另一个扩展的密钥。 */
const DELIVERED = Object.freeze({
  iam: {
    plugin: '@heluo/forge-core-iam', namespace: 'iam', ref: 'enterprise-oidc', file: 'iam-client-secret.txt', cipher: CLIENT_SECRET_CIPHER,
    binding: { discoveryUrl: 'https://iam.corp.example/.well-known/openid-configuration', issuer: null, clientId: 'DSH', clientAuthMethod: 'client_secret_post', previousIssuers: [] },
  },
  xiaoyuan: {
    plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', ref: 'xiaoyuan_dev_pulsar_token', file: 'xiaoyuan-dev-pulsar-token.txt', cipher: CLIENT_SECRET_CIPHER,
  },
});
const DELIVERED_VALUES = Object.freeze({ iam: 'corp-secret-value\n', xiaoyuan: 'synthetic-pulsar-token-5c8e-2d1f' });
const DELIVERED_REFS = { iam: 'enterprise-oidc', xiaoyuan: 'xiaoyuan_dev_pulsar_token' };
/** 安装器写入其余密钥时，命令行上紧跟 CLI 的那个词：插件 CLI 写入交付密钥的内部入口。 */
const DELIVER_SECRET_ARG = '--deliver-secret';

function deliveryPath(directory, file) {
  return join(directory, SECRETS_DIRECTORY, file);
}

/** 让摘要清单重新认下 `secrets/` 里实际的文件；其余文件的行不动。 */
function relistSecrets(packageRoot) {
  const sumsPath = join(packageRoot, 'SHA256SUMS');
  const directory = join(packageRoot, SECRETS_DIRECTORY);
  const kept = (existsSync(sumsPath) ? readFileSync(sumsPath, 'utf8') : '').split('\n').filter((line) => line !== '' && !/^[0-9a-f]{64}  secrets\//u.test(line));
  const lines = [...kept, ...readdirSync(directory).sort().map((name) => `${sha256File(join(directory, name))}  ${SECRETS_DIRECTORY}/${name}`)];
  writeFileSync(sumsPath, `${lines.join('\n')}\n`);
}

/**
 * 往员工包里写密钥清单：包根的 `secrets/` 下每个密钥一个加密文件，加一份清单，都列入
 * 包内摘要清单。`edit` 在写出之前改写清单对象，用来造出不成形的清单。
 */
function writeSecretsDelivery(packageRoot, { names = ['iam'], edit } = {}) {
  const directory = join(packageRoot, SECRETS_DIRECTORY);
  mkdirSync(directory, { recursive: true });
  const secrets = [];
  for (const name of names) {
    const sealed = encryptDeliverySecret(Buffer.from(DELIVERED_VALUES[name], 'utf8'), DELIVERED[name]);
    writeFileSync(join(directory, DELIVERED[name].file), sealed, { mode: 0o600 });
    secrets.push({ ...structuredClone(DELIVERED[name]), sha256: sha256Of(sealed), bytes: sealed.length });
  }
  let manifest = { schema: SECRETS_DELIVERY_SCHEMA, secrets };
  if (edit !== undefined) manifest = edit(manifest) ?? manifest;
  const manifestPath = join(directory, SECRETS_DELIVERY_FILE);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  relistSecrets(packageRoot);
  return { directory, manifestPath, files: Object.fromEntries(names.map((name) => [name, join(directory, DELIVERED[name].file)])) };
}

/** 让 sidecar 说出它带不带 IAM 客户端密钥；员工包的清单与它必须一致。 */
function declareClientSecret(release, embedded) {
  release.metadata.config.clientSecretEmbedded = embedded;
  release.metadata.config.secretEmbedded = embedded;
  writeFileSync(join(release.dir, METADATA_FILE), JSON.stringify(release.metadata));
}

test('secrets delivery: the manifest is trusted only when the package sums vouch for it and every listed file is as it says', (t) => {
  const root = tempRoot(t);
  assert.equal(readSecretsDelivery(join(root, 'missing')), null, 'a package without secrets/ carries no manifest');
  assert.equal(listSecretsDelivery(join(root, 'missing')), null);

  // 两条都读出来：取值与写入时一致，路径指向包内，IAM 那一条带着绑定字段。
  const written = writeSecretsDelivery(root, { names: ['iam', 'xiaoyuan'] });
  const read = readSecretsDelivery(root);
  assert.deepEqual(read.entries.map(({ plugin, ref, bytes }) => [plugin, ref, bytes.toString('utf8')]), [
    [IAM_SECRET_PLUGIN, DELIVERED_REFS.iam, DELIVERED_VALUES.iam],
    ['@heluo/forge-plugin-xiaoyuan', DELIVERED_REFS.xiaoyuan, DELIVERED_VALUES.xiaoyuan],
  ]);
  assert.equal(read.entries[0].path, written.files.iam);
  assert.equal(read.entries[1].path, written.files.xiaoyuan);
  assert.deepEqual(read.entries[0].binding, { ...DELIVERED.iam.binding, clientSecretRef: DELIVERED_REFS.iam });
  assert.equal(Object.hasOwn(read.entries[1], 'binding'), false);
  // 只列不解读的那一步给出同样的条目，字节仍是密文。
  const listed = listSecretsDelivery(root);
  assert.deepEqual(listed.entries.map(({ ref, path }) => [ref, path]), read.entries.map(({ ref, path }) => [ref, path]));
  assert.equal(listed.entries.every(({ bytes }) => isDeliverySecretEnvelope(bytes)), true);
  assert.equal(listed.entries.some(({ bytes }) => bytes.includes(Buffer.from(DELIVERED_VALUES.xiaoyuan))), false);
  assert.equal(isDeliverySecretEnvelope(Buffer.from(DELIVERED_VALUES.xiaoyuan)), false);

  // 预置后删掉的文件不算缺损：那一条没有路径，重跑安装不因此拒绝。
  rmSync(written.files.xiaoyuan);
  let consumed = readSecretsDelivery(root);
  assert.deepEqual(consumed.entries.map(({ ref, path, bytes }) => [ref, path, bytes?.toString('utf8')]), [
    [DELIVERED_REFS.iam, written.files.iam, DELIVERED_VALUES.iam],
    [DELIVERED_REFS.xiaoyuan, null, undefined],
  ]);
  rmSync(written.files.iam);
  consumed = readSecretsDelivery(root);
  assert.deepEqual(consumed.entries.map(({ path }) => path), [null, null]);

  // 每一种不可信都有自己的原因；结论里从不带取值。
  const swap = (directory) => {
    // 两个密钥文件互换内容，再让清单与摘要清单都认下换过的字节：文件与清单一致，
    // 但一个密钥文件只能用在清单为它写的那一条上（附加认证数据）。
    const first = readFileSync(deliveryPath(directory, DELIVERED.iam.file));
    const second = readFileSync(deliveryPath(directory, DELIVERED.xiaoyuan.file));
    writeFileSync(deliveryPath(directory, DELIVERED.iam.file), second);
    writeFileSync(deliveryPath(directory, DELIVERED.xiaoyuan.file), first);
    const manifest = JSON.parse(readFileSync(deliveryPath(directory, SECRETS_DELIVERY_FILE), 'utf8'));
    [manifest.secrets[0].sha256, manifest.secrets[1].sha256] = [sha256Of(second), sha256Of(first)];
    [manifest.secrets[0].bytes, manifest.secrets[1].bytes] = [second.length, first.length];
    writeFileSync(deliveryPath(directory, SECRETS_DELIVERY_FILE), JSON.stringify(manifest));
    relistSecrets(directory);
  };
  // 每个用例：[原因, 写出之前对清单的改写, 写出之后对包的改动]。
  const cases = [
    ['manifest-missing', null, (dir) => rmSync(deliveryPath(dir, SECRETS_DELIVERY_FILE))],
    ['sums-missing', null, (dir) => rmSync(join(dir, 'SHA256SUMS'))],
    ['digest-mismatch', null, (dir) => writeFileSync(deliveryPath(dir, SECRETS_DELIVERY_FILE), `${readFileSync(deliveryPath(dir, SECRETS_DELIVERY_FILE), 'utf8')} `)],
    ['digest-mismatch', null, (dir) => writeFileSync(join(dir, 'SHA256SUMS'), readFileSync(join(dir, 'SHA256SUMS'), 'utf8').replace(/^[0-9a-f]{64}(  secrets\/secrets-delivery\.json)$/mu, `${HEX('0')}$1`))],
    ['invalid', null, (dir) => { writeFileSync(deliveryPath(dir, SECRETS_DELIVERY_FILE), '{not json'); relistSecrets(dir); }],
    ['invalid', (manifest) => { manifest.schema = 'heluo-secrets-delivery/2'; }, null],
    ['invalid', (manifest) => { manifest.secrets = []; }, null],
    ['invalid', (manifest) => { manifest.secrets = Array.from({ length: 65 }, (_, index) => ({ ...structuredClone(manifest.secrets[1]), ref: `ref_${index}`, file: `file-${index}.txt` })); }, null],
    ['invalid', (manifest) => { manifest.secrets[1].ref = 'not a ref'; }, null],
    ['invalid', (manifest) => { manifest.secrets[1].ref = '1leading-digit'; }, null],
    ['invalid', (manifest) => { manifest.secrets[1].file = '../escape.txt'; }, null],
    ['invalid', (manifest) => { manifest.secrets[1].file = 'notes.json'; }, null],
    ['invalid', (manifest) => { manifest.secrets[1].cipher = 'aes-128-gcm'; }, null],
    ['invalid', (manifest) => { manifest.secrets[1].plugin = 'forge-plugin-xiaoyuan'; }, null],
    ['invalid', (manifest) => { manifest.secrets[1].namespace = 'XiaoYuan'; }, null],
    ['invalid', (manifest) => { manifest.secrets[1].binding = { clientId: 'DSH' }; }, null],
    ['invalid', (manifest) => { manifest.secrets[0].binding = undefined; }, null],
    ['invalid', (manifest) => { manifest.secrets[0].namespace = 'other'; }, null],
    ['invalid', (manifest) => { manifest.secrets[0].binding.clientAuthMethod = 'none'; }, null],
    ['invalid', (manifest) => { manifest.secrets[0].binding.clientId = ''; }, null],
    ['invalid', (manifest) => { manifest.secrets[0].binding.discoveryUrl = null; }, null],
    ['invalid', (manifest) => { manifest.secrets[0].binding.previousIssuers = ['file:///etc/passwd']; }, null],
    ['invalid', (manifest) => { manifest.secrets[1].ref = DELIVERED_REFS.iam; }, null],
    ['invalid', (manifest) => { manifest.secrets[1] = { ...structuredClone(manifest.secrets[0]), ref: 'another-iam-ref', file: 'another-iam.txt' }; }, null],
    ['invalid', (manifest) => { manifest.secrets[1].bytes = 0; }, null],
    ['unlisted-file', null, (dir) => writeFileSync(deliveryPath(dir, 'extra.txt'), 'not listed')],
    ['unlisted-file', null, (dir) => relistSecrets(writeExtraAndRelist(dir))],
    ['file-mismatch', null, (dir) => writeFileSync(deliveryPath(dir, DELIVERED.xiaoyuan.file), 'tampered')],
    // 条目成形而摘要不对，是文件与清单不符，不是清单不成形。
    ['file-mismatch', (manifest) => { manifest.secrets[1].sha256 = HEX('0'); }, null],
    ['decrypt-failed', null, swap],
    ['not-regular-file', null, (dir) => { rmSync(deliveryPath(dir, DELIVERED.xiaoyuan.file)); mkdirSync(deliveryPath(dir, DELIVERED.xiaoyuan.file)); }],
    ['too-large', null, (dir) => { writeFileSync(deliveryPath(dir, SECRETS_DELIVERY_FILE), readFileSync(deliveryPath(dir, SECRETS_DELIVERY_FILE), 'utf8').padEnd(64 * 1024 + 1)); relistSecrets(dir); }],
  ];
  /** 多出来的文件即使列入了摘要清单，也不随清单交付。 */
  function writeExtraAndRelist(dir) {
    writeFileSync(deliveryPath(dir, 'extra.txt'), 'not listed');
    return dir;
  }
  cases.forEach(([reason, edit, breakIt], index) => {
    const dir = join(root, `case-${index}`);
    mkdirSync(dir, { recursive: true });
    const written = writeSecretsDelivery(dir, { names: ['iam', 'xiaoyuan'], ...(edit === null ? {} : { edit }) });
    breakIt?.(dir, written);
    const listed = listSecretsDelivery(dir);
    const refused = readSecretsDelivery(dir);
    // 解不开只在解读时才知道：只列不解读的那一步看到的文件与清单是一致的。
    if (reason === 'decrypt-failed') assert.equal(listed.entries.length, 2, `case ${index}`);
    else assert.equal(listed.reason, reason, `case ${index}`);
    assert.equal(refused.reason, reason, `case ${index}`);
    assert.equal(Object.hasOwn(refused, 'entries'), false, 'a refused manifest hands out nothing');
    assert.equal(JSON.stringify(refused).includes(DELIVERED_VALUES.xiaoyuan), false);
  });
  // `secrets/` 自己不是目录、清单不是普通文件、链接过来的清单，也都不可信。
  const asFile = join(root, 'secrets-is-a-file');
  mkdirSync(asFile, { recursive: true });
  writeFileSync(join(asFile, SECRETS_DIRECTORY), 'not a directory');
  assert.equal(readSecretsDelivery(asFile).reason, 'not-a-directory');
  const asDirectory = join(root, 'manifest-is-a-directory');
  writeSecretsDelivery(asDirectory);
  rmSync(deliveryPath(asDirectory, SECRETS_DELIVERY_FILE));
  mkdirSync(deliveryPath(asDirectory, SECRETS_DELIVERY_FILE));
  assert.equal(readSecretsDelivery(asDirectory).reason, 'not-regular-file');
});

test('secrets delivery: the release reader takes every secret from the manifest and refuses a sidecar that disagrees with it', (t) => {
  const root = tempRoot(t);
  // 包根下同时有 sidecar（release/）与密钥清单（secrets/）。
  const release = writeFoundationRelease(root);
  declareClientSecret(release, true);
  const written = writeSecretsDelivery(root, { names: ['iam', 'xiaoyuan'] });
  const read = readPrivateRelease(release.dir);
  assert.equal(read.secret.encrypted, true);
  assert.equal(read.secret.path, written.files.iam);
  assert.deepEqual(read.secret.bytes, Buffer.from(DELIVERED_VALUES.iam));
  assert.equal(read.secret.binding.schema, SECRETS_DELIVERY_SCHEMA);
  assert.equal(read.secret.binding.sha256, sha256File(written.files.iam));
  assert.equal(read.secret.binding.clientSecretRef, DELIVERED_REFS.iam);
  assert.deepEqual(read.credentials.map(({ ref, path, bytes }) => [ref, path, bytes.toString('utf8')]), [
    [DELIVERED_REFS.xiaoyuan, written.files.xiaoyuan, DELIVERED_VALUES.xiaoyuan],
  ]);

  // sidecar 与清单说的不是一回事：两个方向都拒绝。
  declareClientSecret(release, false);
  assert.throws(() => readPrivateRelease(release.dir), (error) => error.code === 'SECRET_EMBEDDED' && /密钥清单不一致/u.test(error.message));
  declareClientSecret(release, true);
  const withoutIam = join(root, 'without-iam');
  const onlyOthers = writeFoundationRelease(withoutIam);
  writeSecretsDelivery(withoutIam, { names: ['xiaoyuan'] });
  declareClientSecret(onlyOthers, true);
  assert.throws(() => readPrivateRelease(onlyOthers.dir), (error) => error.code === 'SECRET_EMBEDDED');
  // 没有 IAM 条目的清单：IAM 那一项为空，其余各条照读。
  declareClientSecret(onlyOthers, false);
  const publicRead = readPrivateRelease(onlyOthers.dir);
  assert.equal(publicRead.secret, null);
  assert.deepEqual(publicRead.credentials.map(({ ref }) => ref), [DELIVERED_REFS.xiaoyuan]);

  // 清单不可信：在读写 profile 之前就以固定的错误码停止，回显带文件名与原因，不带取值。
  writeFileSync(written.files.xiaoyuan, 'tampered');
  assert.throws(() => readPrivateRelease(release.dir), (error) => {
    assert.equal(error.code, 'SECRETS_DELIVERY_INVALID');
    assert.match(error.message, new RegExp(`${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}：file-mismatch`));
    return !JSON.stringify(error).includes(DELIVERED_VALUES.iam);
  });
  // 旧交付（绑定文件、没有清单）照旧，没有其余各条。
  const legacy = writeFoundationRelease(join(root, 'legacy'));
  addFoundationSecret(legacy);
  const legacyRead = readPrivateRelease(legacy.dir);
  assert.equal(legacyRead.secret.binding.clientSecretRef, 'enterprise-oidc');
  assert.deepEqual(legacyRead.credentials, []);
});

test('secrets delivery: the installer stores the IAM client secret first and then every other secret, deleting each file it stored', async (t) => {
  const writes = [];
  const fx = foundationFixture(t, {
    fetchImpl: discoveryFixture,
    scriptExec: async (args, options) => {
      writes.push({ args, input: Buffer.from(options.input).toString('utf8'), store: options.env.HELUO_FORGE_STORE_DIRECTORY });
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  const release = writeFoundationRelease(fx.root);
  declareClientSecret(release, true);
  const delivered = writeSecretsDelivery(fx.root, { names: ['iam', 'xiaoyuan'] });
  const dryRunLine = 'dry-run：安装完成后会把包内其余 1 个密钥写入本机凭据库，并删除密钥文件';

  // 演练只预告，不写，不删。
  const rehearsal = await fx.run(release, '--dry-run');
  assert.equal(rehearsal.code, 0, JSON.stringify(rehearsal.result));
  assert.ok(rehearsal.lines.includes(dryRunLine), JSON.stringify(rehearsal.lines));
  assert.equal(writes.length, 0);
  assert.equal(Object.values(delivered.files).every(existsSync), true);

  const outcome = await fx.run(release);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.clientSecret, 'provisioned');
  assert.deepEqual(outcome.result.secrets, [
    { ref: DELIVERED_REFS.iam, status: 'provisioned' },
    { ref: DELIVERED_REFS.xiaoyuan, status: 'provisioned' },
  ]);
  // IAM 那一条走它自己的命令；其余各条经同一个 CLI 的内部入口、同一个执行器与凭据库目录写入，
  // 命令行上只有引用名。
  assert.deepEqual(writes.map(({ args, input }) => [args[1], args[args.indexOf('--ref') + 1], input]), [
    ['client-secret', DELIVERED_REFS.iam, DELIVERED_VALUES.iam],
    [DELIVER_SECRET_ARG, DELIVERED_REFS.xiaoyuan, DELIVERED_VALUES.xiaoyuan],
  ]);
  assert.equal(writes[1].args[0], writes[0].args[0]);
  assert.ok(writes[1].args.includes('--if-unchanged'));
  assert.equal(writes[1].store, writes[0].store);
  assert.ok(outcome.lines.includes(`密钥「${DELIVERED_REFS.xiaoyuan}」：已写入本机凭据库，交付目录内密钥文件已删除`), JSON.stringify(outcome.lines));
  assert.equal(Object.values(delivered.files).some(existsSync), false, '写进凭据库的文件都删除');
  assert.equal(JSON.stringify(outcome.result).includes(DELIVERED_VALUES.xiaoyuan), false, '结论只列引用名与状态');

  // 重跑：两条都视为已预置，不再写入；清单与 sidecar 都还在原处。
  const again = await fx.run(release);
  assert.equal(again.code, 0, JSON.stringify(again.result));
  assert.equal(again.result.clientSecret, 'already-removed');
  assert.deepEqual(again.result.secrets, [
    { ref: DELIVERED_REFS.iam, status: 'already-removed' },
    { ref: DELIVERED_REFS.xiaoyuan, status: 'already-removed' },
  ]);
  assert.equal(writes.length, 2);
});

/** 其余密钥的写入被凭据库拒绝的执行器：`mode` 为 `refuse`（非零退出）或 `throw`。 */
function refusingCredentialExec(mode) {
  return async (args) => {
    if (args[1] !== DELIVER_SECRET_ARG) return { code: 0, stdout: '', stderr: '' };
    if (mode === 'throw') throw Object.assign(new Error('spawn failed'), { code: 'ENOENT' });
    return { code: 4, stdout: '', stderr: 'IAM_CREDENTIAL_PROVISION_FAILED: 无法预置凭据，请核对输入与凭据存储（SQLITE_IOERR）' };
  };
}

test('secrets delivery: a secret the store cannot take stops the install, keeps its file and names the reference that failed', async (t) => {
  let mode = 'refuse';
  const writes = [];
  const fx = foundationFixture(t, {
    fetchImpl: async () => assert.fail('no IAM client secret means nothing to discover'),
    scriptExec: async (args, options) => {
      writes.push(Buffer.from(options.input).toString('utf8'));
      if (mode === null) return { code: 0, stdout: '', stderr: '' };
      return refusingCredentialExec(mode)(args);
    },
  });
  const release = writeFoundationRelease(fx.root);
  const delivered = writeSecretsDelivery(fx.root, { names: ['xiaoyuan'] });

  // 命令以非零退出：安装以固定的错误码停止，说清是哪个引用、为什么；文件留在原处。
  for (const refusal of [['refuse', /（退出码 4）：IAM_CREDENTIAL_PROVISION_FAILED: 无法预置凭据/u], ['throw', /（ENOENT）/u]]) {
    [mode] = refusal;
    writes.length = 0;
    const failed = await fx.run(release);
    assert.equal(failed.result.error?.code, 'SECRET_PROVISION_FAILED', JSON.stringify(failed.result));
    assert.match(failed.result.error.message, new RegExp(`init: 写入凭据「${DELIVERED_REFS.xiaoyuan}」失败.*\n?`), refusal[0]);
    assert.match(failed.result.error.message, refusal[1], refusal[0]);
    assert.equal(existsSync(delivered.files.xiaoyuan), true, refusal[0]);
    // 取值只进了命令的标准输入：结论、回显与处理办法里都没有它。
    for (const text of [JSON.stringify(failed.result), failed.lines.join('\n'), failed.progress.join('\n')]) {
      assert.equal(text.includes(DELIVERED_VALUES.xiaoyuan), false, refusal[0]);
    }
    assert.deepEqual(writes, [DELIVERED_VALUES.xiaoyuan], '失败不重试，修复后由重跑完成');
  }
  // 修复后重跑：那一条写入并删除。
  mode = null;
  const retried = await fx.run(release);
  assert.equal(retried.code, 0, JSON.stringify(retried.result));
  assert.equal(retried.result.clientSecret, 'absent');
  assert.deepEqual(retried.result.secrets, [{ ref: DELIVERED_REFS.xiaoyuan, status: 'provisioned' }]);
  assert.equal(existsSync(delivered.files.xiaoyuan), false);
});

test('secrets delivery: when the IAM client secret was stored just before, a failing secret leaves the recovery for the administrator to confirm', async (t) => {
  let refuse = true;
  const fx = foundationFixture(t, {
    fetchImpl: discoveryFixture,
    scriptExec: async (args) => (args[1] === DELIVER_SECRET_ARG && refuse ? refusingCredentialExec('refuse')(args) : { code: 0, stdout: '', stderr: '' }),
  });
  const release = writeFoundationRelease(fx.root);
  declareClientSecret(release, true);
  const delivered = writeSecretsDelivery(fx.root, { names: ['iam', 'xiaoyuan'] });
  const failed = await fx.run(release);
  // 错误码与引用名照旧说出是哪一条失败。
  assert.equal(failed.result.error?.code, 'SECRET_PROVISION_FAILED', JSON.stringify(failed.result));
  assert.match(failed.result.error.message, new RegExp(`写入凭据「${DELIVERED_REFS.xiaoyuan}」失败`));
  assert.equal(JSON.stringify(failed.result).includes(DELIVERED_VALUES.iam), false);
  // IAM 那一条已写入并删除，失败的那一条留在原处。
  assert.equal(existsSync(delivered.files.iam), false);
  assert.equal(existsSync(delivered.files.xiaoyuan), true);
  // 凭据库的写入不能由包回滚撤销：与 IAM 那一条自己失败时一样，恢复结论交给管理员确认。
  assert.deepEqual(failed.result.rollback, { status: 'unconfirmed', credentials: 'unconfirmed' });
});

test('secrets delivery: a manifest that cannot be trusted stops the install before anything is written, dry-run included', async (t) => {
  const network = [];
  const writes = [];
  const fx = foundationFixture(t, {
    fetchImpl: async (url) => {
      network.push(url);
      return discoveryFixture();
    },
    scriptExec: async () => {
      writes.push(1);
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  const release = writeFoundationRelease(fx.root);
  declareClientSecret(release, true);
  const delivered = writeSecretsDelivery(fx.root, { names: ['iam', 'xiaoyuan'] });
  writeFileSync(delivered.files.xiaoyuan, 'tampered');
  for (const flags of [[], ['--dry-run']]) {
    const outcome = await fx.run(release, ...flags);
    assert.equal(outcome.code, 1, JSON.stringify(outcome.result));
    assert.equal(outcome.result.error?.code, 'SECRETS_DELIVERY_INVALID', JSON.stringify(outcome.result));
    assert.match(outcome.result.error?.message ?? '', new RegExp(`${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}：file-mismatch`));
  }
  // sidecar 与清单不一致同样在写入之前停止。
  rmSync(delivered.files.xiaoyuan);
  declareClientSecret(release, false);
  const disagreement = await fx.run(release);
  assert.equal(disagreement.result.error?.code, 'SECRET_EMBEDDED');
  assert.deepEqual(network, [], '清单不可信时不做 Discovery');
  assert.equal(writes.length, 0);
  assert.deepEqual(fx.packageCalls, [], '清单不可信时不得安装任何插件');
  assert.equal(existsSync(delivered.files.iam), true);
});

test('secrets delivery: a package without the IAM client secret has its other secrets provisioned without a Discovery request', async (t) => {
  const writes = [];
  const fx = foundationFixture(t, {
    fetchImpl: async () => assert.fail('no IAM client secret means nothing to discover'),
    scriptExec: async (args, options) => {
      writes.push([args[1], args[args.indexOf('--ref') + 1], Buffer.from(options.input).toString('utf8')]);
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  const release = writeFoundationRelease(fx.root);
  const delivered = writeSecretsDelivery(fx.root, { names: ['xiaoyuan'] });
  const rehearsal = await fx.run(release, '--dry-run');
  assert.ok(rehearsal.lines.includes('dry-run：安装完成后会把包内其余 1 个密钥写入本机凭据库，并删除密钥文件'), JSON.stringify(rehearsal.lines));
  assert.equal(rehearsal.lines.some((line) => line.includes('IAM 客户端密钥')), false, '没有 IAM 客户端密钥就不提它');
  const outcome = await fx.run(release);
  assert.equal(outcome.result.clientSecret, 'absent');
  assert.deepEqual(outcome.result.secrets, [{ ref: DELIVERED_REFS.xiaoyuan, status: 'provisioned' }]);
  assert.deepEqual(writes, [[DELIVER_SECRET_ARG, DELIVERED_REFS.xiaoyuan, DELIVERED_VALUES.xiaoyuan]]);
  assert.equal(existsSync(delivered.files.xiaoyuan), false);
  // 包里一个密钥都没有时，结论与从前的包一样，没有 `secrets` 这一项。
  const bare = writeFoundationRelease(join(fx.root, 'bare'));
  fx.deliveries.set(bare.tarballPath, bare);
  const none = await fx.run(bare);
  assert.equal(none.result.clientSecret, 'absent');
  assert.equal(Object.hasOwn(none.result, 'secrets'), false);
});

test('secrets delivery: several delivered secrets use one internal batch call, report each reference, and stop before deleting files on failure', async (t) => {
  const root = tempRoot(t);
  const profileDir = join(root, 'profile');
  const cli = join(profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'), 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, '// fixture cli\n');
  const first = join(root, 'first.txt');
  const second = join(root, 'second.txt');
  writeFileSync(first, 'first-value');
  writeFileSync(second, 'second-value');
  const release = {
    secret: null,
    credentials: [
      { ref: 'xiaoyuan_dev_pulsar_token', path: first, bytes: Buffer.from('first-value') },
      { ref: 'xiaoyuan_office_pulsar_token', path: second, bytes: Buffer.from('second-value') },
    ],
  };
  const calls = [];
  const lines = [];
  const status = await provisionClientSecret({
    profile: { dir: profileDir },
    release,
    lines,
    storeDirectory: join(root, 'store'),
    scriptExec: async (args, options) => {
      calls.push({ args, input: JSON.parse(options.input), store: options.env.HELUO_FORGE_STORE_DIRECTORY });
      return {
        code: 0,
        stdout: `${JSON.stringify({ ref: 'xiaoyuan_dev_pulsar_token', status: 'unchanged' })}\n${JSON.stringify({ ref: 'xiaoyuan_office_pulsar_token', status: 'written' })}\n`,
        stderr: '',
      };
    },
  });
  assert.equal(status.status, 'absent');
  assert.deepEqual(status.secrets, [
    { ref: 'xiaoyuan_dev_pulsar_token', status: 'provisioned' },
    { ref: 'xiaoyuan_office_pulsar_token', status: 'provisioned' },
  ]);
  assert.equal(calls.length, 1, 'one child process writes all delivered secrets');
  assert.deepEqual(calls[0].args.slice(1), ['--deliver-secrets', '--if-unchanged']);
  assert.equal(calls[0].input.schema, 'heluo-delivered-secrets/1');
  assert.deepEqual(calls[0].input.entries, [
    { ref: 'xiaoyuan_dev_pulsar_token', valueBase64: Buffer.from('first-value').toString('base64') },
    { ref: 'xiaoyuan_office_pulsar_token', valueBase64: Buffer.from('second-value').toString('base64') },
  ]);
  assert.equal(existsSync(first), false);
  assert.equal(existsSync(second), false);
  assert.ok(lines.includes('密钥「xiaoyuan_dev_pulsar_token」：已写入本机凭据库，交付目录内密钥文件已删除'));
  assert.ok(lines.includes('密钥「xiaoyuan_office_pulsar_token」：已写入本机凭据库，交付目录内密钥文件已删除'));

  writeFileSync(first, 'first-value');
  writeFileSync(second, 'second-value');
  await assert.rejects(
    provisionClientSecret({
      profile: { dir: profileDir },
      release,
      lines: [],
      storeDirectory: join(root, 'store'),
      scriptExec: async () => ({
        code: 0,
        stdout: `${JSON.stringify({ ref: 'xiaoyuan_dev_pulsar_token', status: 'written' })}\n`,
        stderr: '',
      }),
    }),
    (error) => error.code === 'SECRET_PROVISION_FAILED' && /写入凭据「xiaoyuan_office_pulsar_token」失败/u.test(error.message),
  );
  assert.equal(existsSync(first), true, 'a failed batch leaves its files until a successful retry');
  assert.equal(existsSync(second), true, 'a failed batch leaves its files until a successful retry');
});

test('secrets delivery: the command line the installer builds is one the real CLI accepts, and the secret lands in the store it named', { skip: process.platform === 'win32' }, async (t) => {
  // 安装器随包单独分发，引不到 CLI 的模块：入口参数两边各写一次。这里不用替身执行器应答——
  // 安装器照常拼出命令行，由真的子进程运行仓库里真实的 CLI，写进真的凭据库。
  const realCli = join(TOOL_ROOT, 'packages', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  const fx = foundationFixture(t, {
    fetchImpl: async () => assert.fail('no IAM client secret means nothing to discover'),
    afterAdd: (profile) => {
      // 夹具装好企业底座时写下的 CLI 替身，换成指向仓库里真实 CLI 的链接。
      const fixture = join(profile.profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'), bundledCliEntry);
      rmSync(fixture, { force: true });
      symlinkSync(realCli, fixture);
    },
    scriptExec: (args, options) => new Promise((resolveRun, reject) => {
      const { input, ...rest } = options;
      const child = spawn(args[0], args.slice(1), { ...rest, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (code) => resolveRun({ code, stdout, stderr }));
      child.stdin.end(input);
    }),
  });
  const release = writeFoundationRelease(fx.root);
  const delivered = writeSecretsDelivery(fx.root, { names: ['xiaoyuan'] });
  const outcome = await fx.run(release);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.deepEqual(outcome.result.secrets, [{ ref: DELIVERED_REFS.xiaoyuan, status: 'provisioned' }]);
  assert.equal(existsSync(delivered.files.xiaoyuan), false, '写进凭据库的密钥文件删除');
  // 取值按交付时的原样进了安装器指定的凭据库。
  const reader = await openCredentialReader({ directory: join(fx.root, 'fixture-credentials') });
  t.after(() => reader.close());
  assert.equal((await reader.resolve(DELIVERED_REFS.xiaoyuan))?.value, DELIVERED_VALUES.xiaoyuan);
  for (const text of [JSON.stringify(outcome.result), outcome.lines.join('\n')]) {
    assert.equal(text.includes(DELIVERED_VALUES.xiaoyuan), false, '结论里只有引用名');
  }
});

test('secrets delivery: a secret that is not delivered has no command to supply it — the old manual entry is refused and writes nothing', { skip: process.platform === 'win32' }, async (t) => {
  // 管理员预置的入口已收掉：`credential set` 是一条不认识的命令。安装器与 CLI 同在一个员工包里，
  // 这里同样运行真实的 CLI。
  const realCli = join(TOOL_ROOT, 'packages', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  const store = tempRoot(t);
  const refused = (args, input) => new Promise((resolveRun) => {
    const child = spawn(process.execPath, [realCli, ...args], { env: { ...process.env, HELUO_FORGE_STORE_DIRECTORY: store }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolveRun({ code, stdout, stderr }));
    child.stdin.end(input);
  });
  for (const args of [
    ['credential', 'set', '--ref', DELIVERED_REFS.xiaoyuan], ['credential', 'set', '--ref', DELIVERED_REFS.xiaoyuan, '--if-unchanged'],
  ]) {
    const result = await refused(args, DELIVERED_VALUES.xiaoyuan);
    assert.equal(result.code, 64, `${args.join(' ')}: ${result.stderr}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /用法/u);
    // 用法里不再列出这条命令，也不回显取值。
    assert.doesNotMatch(result.stderr, /credential set/u, args.join(' '));
    assert.doesNotMatch(result.stderr, /xiaoyuan|synthetic-pulsar/u, args.join(' '));
  }
  await assert.rejects(readFile(join(store, 'credentials.sqlite')), { code: 'ENOENT' });
});

test('secrets delivery: a system-managed delivery keeps every secret file after it is stored', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async (t) => {
  const writes = [];
  const fx = foundationFixture(t, {
    profileName: 'heluo-desktop',
    fetchImpl: discoveryFixture,
    scriptExec: async (args, options) => {
      writes.push([args[1], Buffer.from(options.input).toString('utf8')]);
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  const release = { ...writeFoundationRelease(fx.root), desktopArchiveDigest: 'a'.repeat(64) };
  declareClientSecret(release, true);
  const delivered = writeSecretsDelivery(fx.root, { names: ['iam', 'xiaoyuan'] });
  const before = Object.fromEntries(Object.entries(delivered.files).map(([name, path]) => [name, readFileSync(path)]));
  const archive = desktopArchive(fx, release.desktopArchiveDigest, 'enterprise-plugin', release);
  fx.deliveries.set(archive, release);
  fx.useInstaller((input) => runInit({ ...input, desktopArchiveDigest: release.desktopArchiveDigest, retainSecretSource: true }));
  // 系统包的目录只读：安装器照常读出密钥并写入，只是不删原文件。
  chmodSync(delivered.directory, 0o555);
  try {
    preflightDesktopDelivery(release.dir, { retainSecretSource: true });
    const outcome = await fx.run(release);
    assert.equal(outcome.result.status, 'installed', JSON.stringify(outcome.result));
    assert.deepEqual(writes.map(([command]) => command), ['client-secret', DELIVER_SECRET_ARG]);
    assert.equal(Object.values(delivered.files).every((path) => existsSync(path)), true);
    assert.deepEqual(Object.fromEntries(Object.entries(delivered.files).map(([name, path]) => [name, readFileSync(path)])), before);
    assert.ok(outcome.lines.some((line) => line.startsWith(`密钥「${DELIVERED_REFS.xiaoyuan}」：`) && line.endsWith('系统包继续管理原交付文件')), JSON.stringify(outcome.lines));
  } finally {
    chmodSync(delivered.directory, 0o700);
  }
});

test('desktop upgrade rollback uses staged Foundation and Engineering after the old delivery is removed', async (t) => {
  const fx = foundationFixture(t);
  const oldRoot = join(fx.root, 'old');
  const old = { ...writeFoundationRelease(oldRoot), desktopArchiveDigest: 'a'.repeat(64) };
  const oldSuite = writeFoundationSuite(fx, oldRoot);
  const oldBaseArchive = desktopArchive(fx, old.desktopArchiveDigest, 'enterprise-plugin', old);
  const oldSuiteArchive = desktopArchive(fx, old.desktopArchiveDigest, 'engineering-plugin', oldSuite);
  fx.deliveries.set(oldBaseArchive, old);
  fx.deliveries.set(oldSuiteArchive, fx.deliveries.get(oldSuite.tarballPath));
  fx.dump(suiteFoundationDump());

  const initial = await runWithDesktopArchive(fx, old, '--engineering', oldSuite.dir);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));
  assert.deepEqual(fx.packageCalls[0].slice(4), [oldBaseArchive, oldSuiteArchive, '--offline', '--ignore-scripts']);
  assert.deepEqual(readdirSync(dirname(oldSuiteArchive)), [basename(oldSuiteArchive)]);
  const oldProfile = readFileSync(fx.manifestPath);
  rmSync(oldRoot, { recursive: true });
  assert.equal(existsSync(old.tarballPath), false);
  assert.equal(existsSync(oldSuite.tarballPath), false);

  const newRoot = join(fx.root, 'new');
  const version = '0.2.1';
  const next = { ...writeFoundationRelease(newRoot, { version }), desktopArchiveDigest: 'b'.repeat(64) };
  const nextSuite = writeFoundationSuite(fx, newRoot, version);
  const rejected = desktopArchive(fx, next.desktopArchiveDigest, 'enterprise-plugin', next);
  fx.rejectNext.add(rejected);
  fx.packageCalls.length = 0;
  const outcome = await runWithDesktopArchive(fx, next, '--engineering', nextSuite.dir, '--maintenance');
  assert.equal(outcome.result.error?.code, 'INSTALL_FAILED');
  assert.deepEqual(outcome.result.rollback, { status: 'restored' });
  assert.ok(fx.packageCalls.some((args) => args[3] === 'add' && args.slice(4).includes(oldBaseArchive) && args.slice(4).includes(oldSuiteArchive)));
  assert.deepEqual(readFileSync(fx.manifestPath), oldProfile);
});

for (const operation of ['first install', 'same version']) {
  test(`foundation recovery: ${operation} holds the lock only after credential set is dispatched`, async (t) => {
    let observedSet;
    let receiptBeforeProvision;
    const fx = foundationFixture(t, {
      fetchImpl: discoveryFixture,
      scriptExec: async (args) => {
        observedSet = args.slice(1, 3);
        receiptBeforeProvision = readFileSync(receipt);
        throw new Error('synthetic credential executor interruption');
      },
    });
    const receipt = join(fx.profileDir, '.heluo-enterprise-install.json');
    const release = writeFoundationRelease(fx.root);
    if (operation === 'same version') assert.equal((await fx.run(release)).code, 0);
    const previous = existsSync(receipt) ? readFileSync(receipt) : null;
    const secret = addFoundationSecret(release);
    const outcome = await fx.run(release);
    assert.deepEqual(observedSet, ['client-secret', 'set']);
    assert.deepEqual(JSON.parse(receiptBeforeProvision).forgeEnterprise, foundationMetadata, 'all installation evidence writes precede provisioning');
    assert.equal(outcome.result.error?.code, 'IAM_CLIENT_SECRET_PROVISION_FAILED');
    assert.deepEqual(outcome.result.rollback, { status: 'unconfirmed', credentials: 'unconfirmed' });
    assert.deepEqual(existsSync(receipt) ? readFileSync(receipt) : null, previous);
    if (operation === 'same version') assert.equal(fx.packageCalls.length, 1);
    assert.equal(existsSync(secret), true);
    assert.equal(existsSync(join(dirname(fx.profileDir), '.heluo-desktop.heluo-foundation-lock')), true);
    assert.equal((await fx.run(release)).result.error?.code, 'FOUNDATION_TRANSACTION_LOCKED');
  });
}

test('foundation recovery: missing credential exit verdict cannot prove successful provisioning', async (t) => {
  const fx = foundationFixture(t, { fetchImpl: discoveryFixture, scriptExec: async () => ({ stdout: '', stderr: '' }) });
  const release = writeFoundationRelease(fx.root);
  const secret = addFoundationSecret(release);
  const outcome = await fx.run(release);
  assert.equal(outcome.result.error?.code, 'IAM_CLIENT_SECRET_PROVISION_FAILED');
  assert.deepEqual(outcome.result.rollback, { status: 'unconfirmed', credentials: 'unconfirmed' });
  assert.equal(existsSync(secret), true);
  assert.equal(existsSync(join(dirname(fx.profileDir), '.heluo-desktop.heluo-foundation-lock')), true);
});

for (const operation of ['first install', 'upgrade', 'same version']) {
  test(`foundation recovery: ${operation} can retry a Discovery failure before credential dispatch`, async (t) => {
    let discoveryDown = true;
    let calls = 0;
    const fx = foundationFixture(t, {
      fetchImpl: async () => {
        if (discoveryDown) throw Object.assign(new Error('synthetic DNS failure'), { code: 'ENOTFOUND' });
        return discoveryFixture();
      },
      scriptExec: async (args) => {
        calls += 1;
        assert.deepEqual(args.slice(1, 3), ['client-secret', 'set']);
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    const old = writeFoundationRelease(join(fx.root, 'old'));
    if (operation !== 'first install') assert.equal((await fx.run(old)).code, 0);
    const receipt = join(fx.profileDir, '.heluo-enterprise-install.json');
    const before = readFileSync(fx.manifestPath);
    const previous = existsSync(receipt) ? readFileSync(receipt) : null;
    const release = operation === 'upgrade' ? writeFoundationRelease(join(fx.root, 'new'), { version: '0.2.1' }) : old;
    const secret = addFoundationSecret(release);
    const run = () => fx.run(release, ...(operation === 'upgrade' ? ['--maintenance'] : []));

    const failure = await run();
    assert.equal(failure.result.error?.code, 'IAM_DISCOVERY_FAILED');
    if (operation === 'same version') assert.equal(failure.result.rollback, undefined, 'the no-write retry has no package rollback to report');
    else assert.deepEqual(failure.result.rollback, { status: 'restored' });
    assert.equal(calls, 0);
    assert.deepEqual(readFileSync(fx.manifestPath), before);
    assert.deepEqual(existsSync(receipt) ? readFileSync(receipt) : null, previous);
    assert.equal(existsSync(secret), true);
    assert.equal(existsSync(join(dirname(fx.profileDir), '.heluo-desktop.heluo-foundation-lock')), false);

    discoveryDown = false;
    const retry = await run();
    assert.equal(retry.code, 0, JSON.stringify(retry.result));
    assert.equal(retry.result.clientSecret, 'provisioned');
    assert.equal(calls, 1);
    assert.equal(existsSync(secret), false);
  });
}

for (const operation of ['first install', 'same version', 'upgrade']) {
  test(`desktop foundation deferred Discovery: ${operation} preserves installation and retries provisioning`, async (t) => {
    let discoveryDown = true;
    let discoveryCalls = 0;
    let credentialCalls = 0;
    const fx = foundationFixture(t, {
      profileName: OWNED_PROFILE,
      fetchImpl: async () => {
        discoveryCalls += 1;
        if (discoveryDown) {
          throw new TypeError('fetch failed', {
            cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
          });
        }
        return discoveryFixture();
      },
      scriptExec: async (args) => {
        credentialCalls += 1;
        assert.deepEqual(args.slice(1, 3), ['client-secret', 'set']);
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    fx.useInstaller((input) => runInit({ ...input, deferIamDiscovery: true }));
    const old = writeFoundationRelease(join(fx.root, 'old'));
    if (operation !== 'first install') assert.equal((await fx.run(old)).code, 0);
    const receiptPath = join(fx.profileDir, '.heluo-enterprise-install.json');
    const previousReceipt = operation === 'same version' ? readFileSync(receiptPath) : null;
    const release = operation === 'upgrade' ? writeFoundationRelease(join(fx.root, 'new'), { version: '0.2.1' }) : old;
    const secret = addFoundationSecret(release);
    fx.packageCalls.length = 0;

    const pending = await fx.run(release, ...(operation === 'upgrade' ? ['--maintenance'] : []));
    assert.equal(pending.code, 0, JSON.stringify(pending.result));
    assert.equal(pending.result.status, operation === 'same version' ? 'already-installed' : 'installed');
    assert.equal(pending.result.clientSecret, 'pending-discovery');
    assert.equal(pending.result.iamDiscovery?.code, 'IAM_DISCOVERY_FAILED');
    assert.match(pending.result.iamDiscovery.reason, /UND_ERR_SOCKET/u);
    assert.ok(pending.result.iamDiscovery.next);
    assert.equal(pending.result.artifact.identity, 'confirmed');
    assert.equal(discoveryCalls, 1);
    assert.equal(credentialCalls, 0);
    assert.equal(existsSync(secret), true);
    assert.deepEqual(fx.packageCalls.map((args) => args.slice(3)), operation === 'same version' ? [] : [['add', release.tarballPath, '--offline', '--ignore-scripts']]);

    const receipt = readFileSync(receiptPath);
    const recorded = JSON.parse(receipt);
    assert.equal(recorded.version, release.metadata.entry.version);
    assert.equal(recorded.tarballSha256, release.metadata.tarball.sha256);
    assert.deepEqual(recorded.forgeEnterprise, foundationMetadata);
    if (previousReceipt !== null) assert.deepEqual(receipt, previousReceipt);
    fx.packageCalls.length = 0;

    const repeat = await fx.run(release);
    assert.equal(repeat.code, 0, JSON.stringify(repeat.result));
    assert.equal(repeat.result.status, 'already-installed');
    assert.equal(repeat.result.clientSecret, 'pending-discovery');
    assert.equal(discoveryCalls, 2);
    assert.equal(credentialCalls, 0);
    assert.equal(existsSync(secret), true);

    discoveryDown = false;
    const recovered = await fx.run(release);
    assert.equal(recovered.code, 0, JSON.stringify(recovered.result));
    assert.equal(recovered.result.status, 'already-installed');
    assert.equal(recovered.result.clientSecret, 'provisioned');
    assert.equal(recovered.result.iamDiscovery, undefined);
    assert.equal(existsSync(secret), false);
    assert.equal((await fx.run(release)).result.status, 'already-installed');
    assert.equal(discoveryCalls, 3);
    assert.equal(credentialCalls, 1);
    assert.deepEqual(fx.packageCalls, []);
    assert.deepEqual(readFileSync(receiptPath), receipt);
  });
}

test('desktop defers provisioning when a successful Discovery response breaks during its body', async (t) => {
  const { createServer } = await import('node:http');
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
    response.write('{"issuer":');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  let credentialCalls = 0;
  const fx = foundationFixture(t, {
    profileName: OWNED_PROFILE,
    fetchImpl: async (_url, options) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port, options);
      assert.equal(response.status, 200);
      server.closeAllConnections();
      return response;
    },
    scriptExec: async () => {
      credentialCalls += 1;
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  const release = writeFoundationRelease(fx.root);
  const secret = addFoundationSecret(release);
  fx.useInstaller((input) => runInit({ ...input, deferIamDiscovery: true }));
  const pending = await fx.run(release);
  assert.equal(pending.code, 0, JSON.stringify(pending.result));
  assert.equal(pending.result.clientSecret, 'pending-discovery');
  assert.equal(pending.result.iamDiscovery?.code, 'IAM_DISCOVERY_FAILED');
  assert.equal(credentialCalls, 0);
  assert.equal(existsSync(secret), true);
  assert.equal(existsSync(join(fx.profileDir, '.heluo-enterprise-install.json')), true);
});

test('desktop deferred Discovery keeps its verified receipt if the retry receives invalid JSON', async (t) => {
  let interrupted = true;
  const fx = foundationFixture(t, {
    profileName: OWNED_PROFILE,
    fetchImpl: async () => {
      if (interrupted) throw Object.assign(new Error('synthetic timeout'), { code: 'ETIMEDOUT' });
      return new Response('{', { status: 200 });
    },
    scriptExec: () => assert.fail('invalid Discovery cannot write credentials'),
  });
  fx.useInstaller((input) => runInit({ ...input, deferIamDiscovery: true }));
  const release = writeFoundationRelease(fx.root);
  const secret = addFoundationSecret(release);
  assert.equal((await fx.run(release)).result.clientSecret, 'pending-discovery');
  const receiptPath = join(fx.profileDir, '.heluo-enterprise-install.json');
  const receipt = readFileSync(receiptPath);

  interrupted = false;
  fx.packageCalls.length = 0;
  const failure = await fx.run(release);
  assert.equal(failure.result.error?.code, 'IAM_DISCOVERY_INVALID');
  assert.deepEqual(readFileSync(receiptPath), receipt);
  assert.equal(existsSync(secret), true);
  assert.deepEqual(fx.packageCalls, []);
});

test('desktop foundation deferred Discovery: a certificate failure still rolls back the first install', async (t) => {
  let credentialCalls = 0;
  const fx = foundationFixture(t, {
    profileName: OWNED_PROFILE,
    fetchImpl: async () => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' }),
      });
    },
    scriptExec: async () => { credentialCalls += 1; },
  });
  const release = writeFoundationRelease(fx.root);
  const secret = addFoundationSecret(release);
  const before = readFileSync(fx.manifestPath);

  fx.useInstaller((input) => runInit({ ...input, deferIamDiscovery: true }));
  const failure = await fx.run(release);
  assert.equal(failure.code, 1);
  assert.equal(failure.result.error?.code, 'IAM_DISCOVERY_FAILED');
  assert.match(failure.result.error.message, /CERT_HAS_EXPIRED/u);
  assert.deepEqual(failure.result.rollback, { status: 'restored' });
  assert.deepEqual(readFileSync(fx.manifestPath), before);
  assert.equal(existsSync(join(fx.profileDir, '.heluo-enterprise-install.json')), false);
  assert.equal(existsSync(secret), true);
  assert.equal(credentialCalls, 0);
});

test('foundation reuse: same bytes from a new delivery directory need no original archive for a no-write reuse', async (t) => {
  const fx = foundationFixture(t);
  const original = writeFoundationRelease(join(fx.root, 'original'));
  const relocated = writeFoundationRelease(join(fx.root, 'relocated'));
  assert.equal(original.metadata.tarball.sha256, relocated.metadata.tarball.sha256);
  assert.equal((await fx.run(original)).code, 0);
  const receipt = join(fx.profileDir, '.heluo-enterprise-install.json');
  const evidence = readFileSync(receipt);
  const before = readFileSync(fx.manifestPath);
  assert.equal(dirname(realpathSync(original.tarballPath)), realpathSync(original.dir));
  renameSync(original.tarballPath, join(original.dir, 'kept-offline.tgz'));

  const outcome = await fx.run(relocated);
  assert.equal(outcome.result.status, 'already-installed', JSON.stringify(outcome.result));
  assert.equal(outcome.result.artifact.identity, 'confirmed');
  assert.deepEqual(readFileSync(receipt), evidence);
  assert.deepEqual(readFileSync(fx.manifestPath), before);
  assert.equal(fx.packageCalls.length, 1);

  const replacement = writeFoundationRelease(join(fx.root, 'replacement'), { version: '0.2.1' });
  assert.equal((await fx.run(replacement, '--maintenance')).result.error?.code, 'ROLLBACK_UNAVAILABLE');
  assert.equal(fx.packageCalls.length, 1, 'real replacement still requires the original archive');

  const companion = writeFoundationSuite(fx, join(fx.root, 'new-suite'));
  assert.equal((await fx.run(relocated, '--engineering', companion.dir)).result.error?.code, 'ROLLBACK_UNAVAILABLE');
  assert.equal(fx.packageCalls.length, 1, 'adding a companion is a write, so the existing base still needs its original archive');
});

test('foundation recovery: changing an unchanged-plan base tree cannot report restored or release the maintenance lock', async (t) => {
  let drift = false;
  const fx = foundationFixture(t, { afterAdd: (profile) => {
    if (drift) writeFileSync(join(profile.profileDir, 'node_modules', ENTRY_PACKAGE, 'fixture-drift.txt'), 'outside effective config');
  } });
  const release = writeFoundationRelease(join(fx.root, 'retained'));
  assert.equal((await fx.run(release)).code, 0);
  const before = readFileSync(fx.manifestPath);
  const suite = writeFoundationSuite(fx, join(fx.root, 'planned-suite'));
  drift = true;
  const refusal = await fx.run(release, '--engineering', suite.dir);
  assert.equal(refusal.result.error?.code, 'FOUNDATION_RECEIPT_UNVERIFIED');
  assert.deepEqual(readFileSync(fx.manifestPath), before, 'selection and dependency restoration alone do not prove the tree');
  assert.deepEqual(refusal.result.rollback, { status: 'unconfirmed' });
  assert.equal(existsSync(join(dirname(fx.profileDir), '.heluo-desktop.heluo-foundation-lock')), true);
});

test('foundation install source: a new write must record the current delivery, not another file with identical bytes', async (t) => {
  let duplicate;
  const fx = foundationFixture(t, { fileSpec: () => `file:${duplicate.tarballPath}` });
  const release = writeFoundationRelease(join(fx.root, 'delivery'));
  duplicate = writeFoundationRelease(join(fx.root, 'different-source'));
  assert.equal(release.metadata.tarball.sha256, duplicate.metadata.tarball.sha256);
  const outcome = await fx.run(release);
  assert.equal(outcome.result.error?.code, 'VERIFY_FAILED');
  assert.match(outcome.result.error.message, /归档来源/u);
  assert.deepEqual(outcome.result.rollback, { status: 'restored' });
  assert.equal(existsSync(join(fx.profileDir, '.heluo-enterprise-install.json')), false);
});

test('foundation v1 requires bare member names and independent literal off switches; legacy still checks O3', () => {
  let dump = foundationDump({ engineering: true });
  for (const member of ['forge-plugin-devops', 'forge-plugin-gitee']) {
    dump = dump.replace(`name: '@heluo/${member}'`, `name: >-\n        @heluo/${member}\n      disabled: true`);
  }
  assert.doesNotThrow(() => verifyFoundationDump(dump, { version: '0.2.0', engineering: true }));
  assert.throws(() => verifyFoundationDump(dump.replace('disabled: true\n- id: heluo-gitee-gate', 'disabled: !!js true\n- id: heluo-gitee-gate'), {
    version: '0.2.0', engineering: true,
  }), { code: 'VERIFY_FAILED' });
  const pathForm = foundationDump({ engineering: true })
    .replace("name: '@heluo/forge-plugin-devops'", "name: './node_modules/@heluo/forge-plugin-devops/src/index.mjs'");
  assert.throws(() => verifyFoundationDump(pathForm, { version: '0.2.0', engineering: true }), { code: 'VERIFY_FAILED' });
  const legacy = foundationDump().replace(`- id: heluo-enterprise-base\n  name: '${ENTRY_PACKAGE}'\n`, '');
  assert.doesNotThrow(() => verifyFoundationDump(legacy, { legacy: true }));
  assert.throws(() => verifyFoundationDump(legacy.replace('id: credentials\n  disabled: true', 'id: credentials\n  disabled: false'), { legacy: true }), { code: 'VERIFY_FAILED' });
});

test('workspace gate requires both native start rows to await the enterprise base', () => {
  const webPatchDump = [
    ['webserver', '@deepseek-ai/dsh-host-webserver'], ['web-runtime', '@deepseek-ai/dsh-web-app'],
  ].flatMap(([id, name]) => [`- id: ${id}`, `  name: '${name}'`, '  inject:', '    webStartup: true', '    forgeEnterpriseBase: true', '']).join('\n');
  const dump = foundationDump() + webPatchDump;
  const options = { version: '0.2.0', webGate: true };
  assert.doesNotThrow(() => verifyFoundationDump(dump, options));
  assert.throws(() => verifyFoundationDump(dump.replace('forgeEnterpriseBase: true', 'forgeEnterpriseBase: false'), options), { code: 'VERIFY_FAILED' });
  assert.throws(() => verifyFoundationDump(dump.replace('dsh-host-webserver', 'other-module'), options), { code: 'VERIFY_FAILED' });
});

test('foundation v1 never replaces an existing heluo-desktop directory without a manifest', async (t) => {
  const root = tempRoot(t);
  const release = writeFoundationRelease(root);
  const dshHome = join(root, 'dsh-home');
  const target = join(dshHome, 'profiles', 'heluo-desktop');
  mkdirSync(target, { recursive: true });
  const userNote = join(target, 'keep.txt');
  writeFileSync(userNote, 'employee-owned');
  const calls = [];
  const result = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', writeDsh(root), '--pnpm-from-host'],
    env: { DSH_HOME: dshHome },
    exec: async (_bin, args) => {
      calls.push(args);
      return { code: 0, stdout: DEFAULT_HOST_VERSION, stderr: '' };
    },
  });
  assert.equal(result.result.error?.code, 'PROFILE_INVALID');
  assert.match(result.result.error.message, /缺少 package\.json/u);
  // 只核对宿主；既不从 web 模板重建，也不删除或改写目录里的内容。
  assert.deepEqual(calls, [['--version']]);
  assert.equal(readFileSync(userNote, 'utf8'), 'employee-owned');
  assert.equal(existsSync(join(target, 'package.json')), false);
  assert.equal(existsSync(join(dshHome, 'profiles', '.heluo-desktop.heluo-foundation-lock')), false);
});

test('foundation v1 refuses concurrent maintenance and direct private members before changes', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const lock = join(dirname(fx.profileDir), '.heluo-desktop.heluo-foundation-lock');
  mkdirSync(lock);
  assert.equal((await fx.run(release)).result.error?.code, 'FOUNDATION_TRANSACTION_LOCKED');
  assert.equal(existsSync(lock), true, 'do not release a lock owned by another process');
  const ambiguous = foundationFixture(t, { manifestOptions: { dependencies: { '@heluo/forge-core-policy': '0.2.0' } } });
  assert.equal((await ambiguous.run(release)).result.error?.code, 'FOUNDATION_MEMBER_CONFLICT');
  assert.deepEqual(ambiguous.packageCalls, []);
});

function writeFoundationSuite(fx, root, version = '0.2.0', { companions = [] } = {}) {
  const manifest = {
    name: ENGINEERING_PACKAGE,
    version,
    peerDependencies: { [ENTRY_PACKAGE]: version },
    ...(companions.length > 0 ? { heluo: { companions } } : {}),
  };
  const suite = writeEngineering(root, { version, bytes: writeBundleTarball([{ path: 'package.json', body: JSON.stringify(manifest) }]) });
  fx.deliveries.set(suite.tarballPath, { manifest, members: ['devops', 'gitee'] });
  return { ...suite, manifest };
}

/** 伴随包的 tgz（最小可安装 bundle）：名称、版本与 dsh.bundle.patch 与真实包同形。 */
function companionManifest({ name = COMPANION, version = COMPANION_VERSION, bundle = true } = {}) {
  return { name, version, ...(bundle ? { dsh: { bundle: { patch: './cordis.patch.yml' } } } : {}) };
}

function companionArchive(options = {}) {
  return writeBundleTarball([
    { path: 'package.json', body: JSON.stringify(companionManifest(options)) },
    { path: 'cordis.patch.yml', body: 'plugins: []\n' },
  ]);
}

/**
 * 把伴随包放进研发套件的交付目录（`companions.json` + `companions/`），并把安装器
 * 暂存后的路径登记为可安装输入。声明必须同时写进套件 package.json（由
 * `writeFoundationSuite` 的 `companions` 选项完成）。
 */
function deliverCompanions(fx, suite, declarations) {
  const directory = join(suite.dir, 'companions');
  mkdirSync(directory, { recursive: true });
  const entries = declarations.map(({ name = COMPANION, version = COMPANION_VERSION, required = false, bundle = true } = {}) => {
    const bytes = companionArchive({ name, version, bundle });
    const tarball = companionTarballName({ name, version });
    writeFileSync(join(directory, tarball), bytes);
    const digest = sha256Of(bytes);
    const staged = join(fx.home, '.dsh', 'enterprise-archives', suite.sha256.slice(0, 12), 'engineering-plugin', 'companions', tarball);
    fx.deliveries.set(staged, { manifest: companionManifest({ name, version, bundle }) });
    return { name, version, required, tarball: { name: tarball, sha256: digest, bytes: bytes.length } };
  });
  writeFileSync(join(suite.dir, 'companions.json'), `${JSON.stringify({ formatVersion: 1, companions: entries }, null, 2)}\n`);
  return entries;
}

/**
 * 模拟「非受管通道」装好的 Teamflow：profile 里有依赖、选择与真实 node_modules，
 * 但没有受管回执。市场安装不经过本脚本，因此不能把它的制品当成交付证据。
 */
function seedMarketCompanion(fx, { version }) {
  const market = join(fx.root, 'market');
  mkdirSync(market, { recursive: true });
  const tarballPath = join(market, companionTarballName({ name: COMPANION, version }));
  writeFileSync(tarballPath, companionArchive({ version }));
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  manifest.dependencies[COMPANION] = `file:${pathToFileURL(tarballPath).href}`;
  if (!manifest.dsh.profile.bundles.includes(COMPANION)) manifest.dsh.profile.bundles.push(COMPANION);
  writeFileSync(fx.manifestPath, JSON.stringify(manifest));
  const installed = join(fx.profileDir, 'node_modules', COMPANION);
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(installed, 'package.json'), JSON.stringify(companionManifest({ version })));
  return tarballPath;
}

// 成员行按包名声明；折行只用来覆盖 YAML 解析，不再模拟文件 URL 形态。
function suiteFoundationDump(version = '0.2.0') {
  let dump = foundationDump({ engineering: true, version });
  for (const member of ['forge-plugin-devops', 'forge-plugin-gitee']) {
    dump = dump.replace(`name: '@heluo/${member}'`, `name: >-\n        @heluo/${member}`);
  }
  return dump;
}

function legacyDesktopArchive(fx, release) {
  const archive = join(fx.home, '.dsh', 'enterprise-archives', 'desktop-rollback', sha256File(release.tarballPath), basename(release.tarballPath));
  fx.deliveries.set(archive, fx.deliveries.get(release.tarballPath));
  return archive;
}

test('legacy desktop 0.1.34 first overwrite can roll back both plugins and then retry', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const live = join(fx.root, 'installed.app', 'Contents', 'Resources', 'enterprise-assets');
  const oldVersion = '0.1.34-corp.1';
  const newVersion = '0.1.35-corp.1';
  const old = writeFoundationRelease(live, { version: oldVersion });
  const oldSuite = writeFoundationSuite(fx, live, oldVersion);
  fx.dump(suiteFoundationDump(oldVersion));
  assert.equal((await fx.run(old, '--engineering', oldSuite.dir)).code, 0);

  const oldProfile = readFileSync(fx.manifestPath);
  const receipts = ['.heluo-enterprise-install.json', ENGINEERING_INSTALL_RECORD_FILE].map((name) => join(fx.profileDir, name));
  const oldReceipts = receipts.map((path) => readFileSync(path));
  const patch = join(fx.profileDir, 'cordis.patch.yml');
  writeFileSync(patch, '# employee-owned patch');
  const oldCache = legacyDesktopArchive(fx, old);
  const suiteCache = legacyDesktopArchive(fx, oldSuite);
  fx.packageCalls.length = 0;

  const prepared = await fx.prepare();
  assert.equal(prepared.result.status, 'desktop-rollback-prepared', JSON.stringify(prepared.result));
  assert.equal((await fx.prepare()).code, 0, 'preparing the same archive twice is safe');
  assert.deepEqual(fx.packageCalls, []);
  assert.deepEqual(readFileSync(fx.manifestPath), oldProfile);
  assert.deepEqual(receipts.map((path) => readFileSync(path)), oldReceipts);
  assert.deepEqual(readFileSync(oldCache), readFileSync(old.tarballPath));
  assert.deepEqual(readFileSync(suiteCache), readFileSync(oldSuite.tarballPath));

  rmSync(live, { recursive: true });
  const next = writeFoundationRelease(live, { version: newVersion });
  const nextSuite = writeFoundationSuite(fx, live, newVersion);
  const currentBase = join(fx.profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'), 'package.json');
  let failNewVerification = true;
  fx.dump(() => {
    const { version } = JSON.parse(readFileSync(currentBase, 'utf8'));
    const dump = suiteFoundationDump(version);
    return version === newVersion && failNewVerification ? dump.replace('id: heluo-iam', 'id: invalid-fixture') : dump;
  });
  const upgrade = () => fx.run(next, '--engineering', nextSuite.dir, '--maintenance');
  const stopped = await upgrade();
  assert.equal(stopped.result.error?.code, 'VERIFY_FAILED', JSON.stringify(stopped.result));
  assert.deepEqual(stopped.result.rollback, { status: 'restored' });
  assert.deepEqual(fx.packageCalls.filter((args) => args[3] !== 'install').map((args) => args.slice(4)), [
    [next.tarballPath, nextSuite.tarballPath, '--offline', '--ignore-scripts'], [oldCache, suiteCache, '--offline', '--ignore-scripts'],
  ]);
  const rolledBack = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  const forgeDependencies = Object.fromEntries(Object.entries(rolledBack.dependencies).filter(([name]) => name.startsWith('@heluo/')));
  assert.deepEqual(forgeDependencies, { [ENTRY_PACKAGE]: `file:${oldCache}`, [ENGINEERING_PACKAGE]: `file:${suiteCache}` });
  assert.deepEqual(rolledBack.optionalDependencies, SUITE_MEMBER_LINKS, '成员固定只登记在 optionalDependencies，不冒充独立插件');
  // CLI 工具链已迁移至 runtime-deps 统一托管，profile 依赖中不再注入 @cli-tools/*。
  assert.deepEqual(Object.fromEntries(Object.entries(rolledBack.dependencies).filter(([name]) => name.startsWith('@cli-tools/'))), {});
  assert.deepEqual(rolledBack.dsh, JSON.parse(oldProfile).dsh);
  assert.deepEqual(receipts.map((path) => readFileSync(path)), oldReceipts);
  assert.equal(readFileSync(patch, 'utf8'), '# employee-owned patch');
  await fx.verify();

  failNewVerification = false;
  const done = await upgrade();
  assert.equal(done.result.status, 'installed', JSON.stringify(done.result));
  assert.equal(done.result.previousVersion, oldVersion);
  assert.equal(readFileSync(patch, 'utf8'), '# employee-owned patch');
  await fx.verify();
});

test('legacy desktop overwrite refuses corrupted preserved bytes before package writes', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const old = writeFoundationRelease(join(fx.root, 'installed.app'));
  assert.equal((await fx.run(old)).code, 0);
  const cache = legacyDesktopArchive(fx, old);
  assert.equal((await fx.prepare()).code, 0);
  const previous = readFileSync(fx.manifestPath);
  rmSync(old.dir, { recursive: true });
  writeFileSync(cache, 'untrusted fixture');
  const next = writeFoundationRelease(join(fx.root, 'update'), { version: '0.2.1' });
  fx.packageCalls.length = 0;
  const stopped = await fx.run(next, '--maintenance');
  assert.equal(stopped.result.error?.code, 'ROLLBACK_UNAVAILABLE');
  assert.deepEqual(fx.packageCalls, []);
  assert.deepEqual(readFileSync(fx.manifestPath), previous);
});

test('legacy desktop verifies the Windows installer backup when the referenced original is gone', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const oldApp = join(fx.root, 'old-windows-application');
  const old = writeFoundationRelease(join(oldApp, 'resources', 'enterprise-assets'), { directory: 'enterprise-plugin' });
  assert.equal((await fx.run(old)).code, 0);
  const backup = join(oldApp + '.heluo-archives', 'enterprise-plugin', basename(old.tarballPath));
  const originalBytes = readFileSync(old.tarballPath);
  const record = join(fx.profileDir, '.heluo-enterprise-install.json');
  const before = readFileSync(record);
  rmSync(oldApp, { recursive: true });
  mkdirSync(dirname(backup), { recursive: true });
  writeFileSync(backup, 'corrupt fixture');
  const next = writeFoundationRelease(join(fx.root, 'new-windows-application'), { version: '0.2.1' });
  fx.packageCalls.length = 0;
  const rejected = await fx.run(next, '--maintenance');
  assert.equal(rejected.result.error?.code, 'ROLLBACK_UNAVAILABLE', JSON.stringify(rejected.result));
  assert.deepEqual(fx.packageCalls, []);
  assert.deepEqual(readFileSync(record), before);

  writeFileSync(backup, originalBytes);
  fx.deliveries.set(backup, fx.deliveries.get(old.tarballPath));
  fx.rejectNext.add(next.tarballPath);
  const restored = await fx.run(next, '--maintenance');
  assert.equal(restored.result.error?.code, 'INSTALL_FAILED', JSON.stringify(restored.result));
  assert.deepEqual(restored.result.rollback, { status: 'restored' });
  assert.deepEqual(fx.packageCalls.map((args) => args.slice(4)), [[next.tarballPath, '--offline', '--ignore-scripts'], [backup, '--offline', '--ignore-scripts']]);
  assert.deepEqual(readFileSync(record), before);

  assert.equal((await fx.prepare()).result.status, 'desktop-rollback-prepared');
  assert.deepEqual(readFileSync(record), before);
  fx.packageCalls.length = 0;
  const installed = await fx.run(next, '--maintenance');
  assert.equal(installed.result.status, 'installed', JSON.stringify(installed.result));
  assert.deepEqual(fx.packageCalls.map((args) => args.slice(4)), [[next.tarballPath, '--offline', '--ignore-scripts']]);
});

test('issue #1072: legacy packaged extension is archived before App replacement and restored from the local rollback cache', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const live = join(fx.root, 'installed.app', 'Contents', 'Resources', 'enterprise-assets');
  const oldVersion = '0.2.0-corp.1';
  const newVersion = '0.2.0-corp.2';
  const extName = '@heluo/forge-plugin-devops-workbench';
  const writeExt = (directory, version) => {
    const manifest = { name: extName, version, peerDependencies: { [ENTRY_PACKAGE]: version } };
    const path = join(directory, `heluo-forge-plugin-devops-workbench-${version}.tgz`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path, writeBundleTarball([
      { path: 'package.json', body: JSON.stringify(manifest) },
      { path: 'cordis.patch.yml', body: 'plugins: []\n' },
    ]));
    fx.deliveries.set(path, { manifest });
    return { path, manifest };
  };
  const old = writeFoundationRelease(live, { version: oldVersion });
  const oldSuite = writeFoundationSuite(fx, live, oldVersion);
  const oldExtension = writeExt(join(live, 'devops-workbench-plugin'), oldVersion);
  fx.dump(suiteFoundationDump(oldVersion));
  fx.useInstaller((input) => runInit({ ...input, extensions: [oldExtension.path], retireUnmatchedExtensions: true }));
  const initial = await fx.run(old, '--engineering', oldSuite.dir);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));

  // 新版安装把扩展归档到持久目录；旧 profile 仍保留指向旧 App 内的 file: 引用。
  const oldStaged = join(fx.home, '.dsh', 'enterprise-archives', old.metadata.tarball.sha256.slice(0, 12), 'devops-workbench-plugin', basename(oldExtension.path));
  assert.equal(JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dependencies[extName], `file:${oldStaged}`);
  rmSync(oldStaged, { force: true });
  const legacyManifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  legacyManifest.dependencies[extName] = `file:${oldExtension.path}`;
  writeFileSync(fx.manifestPath, JSON.stringify(legacyManifest));

  const prepared = await fx.prepare();
  assert.equal(prepared.result.status, 'desktop-rollback-prepared', JSON.stringify(prepared.result));
  const extensionSha = sha256File(oldExtension.path);
  const extensionBackup = join(fx.home, '.dsh', 'enterprise-archives', 'desktop-rollback', extensionSha, basename(oldExtension.path));
  assert.deepEqual(readFileSync(extensionBackup), readFileSync(oldExtension.path));
  assert.ok(prepared.result.archives.some((entry) => entry.package === extName && entry.sha256 === extensionSha));

  // 覆盖旧 App 后旧 resources/enterprise-assets 不再存在；升级失败必须从本地归档恢复旧扩展。
  rmSync(live, { recursive: true });
  const nextLive = join(fx.root, 'new.app', 'Contents', 'Resources', 'enterprise-assets');
  const next = writeFoundationRelease(nextLive, { version: newVersion });
  const nextSuite = writeFoundationSuite(fx, nextLive, newVersion);
  const nextExtension = writeExt(join(nextLive, 'devops-workbench-plugin'), newVersion);
  fx.dump(suiteFoundationDump(newVersion));
  fx.useInstaller((input) => runInit({ ...input, extensions: [nextExtension.path], retireUnmatchedExtensions: true }));
  fx.rejectNext.add(next.tarballPath);
  const stopped = await fx.run(next, '--engineering', nextSuite.dir, '--maintenance');
  assert.equal(stopped.result.error?.code, 'INSTALL_FAILED', JSON.stringify(stopped.result));
  assert.deepEqual(stopped.result.rollback, { status: 'restored' }, JSON.stringify({ progress: stopped.progress, error: stopped.result.error }));
  const rollbackAdd = fx.packageCalls.filter((args) => args[3] === 'add').at(-1);
  assert.ok(rollbackAdd.includes(extensionBackup), 'rollback reinstalls the old extension from its local archive');
  const restored = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(restored.dependencies[extName], `file:${extensionBackup}`);
  assert.doesNotMatch(restored.dependencies[extName], /installed\.app/u);
  assert.equal(existsSync(oldExtension.path), false);
});

test('--reinstall-without-rollback forward-reinstalls a legacy packaged extension whose old archive disappeared', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const live = join(fx.root, 'installed.app', 'Contents', 'Resources', 'enterprise-assets');
  const oldVersion = '0.2.0-corp.1';
  const newVersion = '0.2.0-corp.2';
  const extName = '@heluo/forge-plugin-devops-workbench';
  const writeExt = (directory, version) => {
    const manifest = { name: extName, version, peerDependencies: { [ENTRY_PACKAGE]: version } };
    const path = join(directory, `heluo-forge-plugin-devops-workbench-${version}.tgz`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path, writeBundleTarball([
      { path: 'package.json', body: JSON.stringify(manifest) },
      { path: 'cordis.patch.yml', body: 'plugins: []\n' },
    ]));
    fx.deliveries.set(path, { manifest });
    return { path, manifest };
  };
  const old = writeFoundationRelease(live, { version: oldVersion });
  const oldSuite = writeFoundationSuite(fx, live, oldVersion);
  const oldExtension = writeExt(join(live, 'devops-workbench-plugin'), oldVersion);
  fx.dump(suiteFoundationDump(oldVersion));
  fx.useInstaller((input) => runInit({ ...input, extensions: [oldExtension.path], retireUnmatchedExtensions: true }));
  const initial = await fx.run(old, '--engineering', oldSuite.dir);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));

  // Old builds did not stage extensions under DSH_HOME: the profile referenced
  // the archive inside the App directory, which the next installer replaces.
  const prepared = await fx.prepare();
  assert.equal(prepared.result.status, 'desktop-rollback-prepared', JSON.stringify(prepared.result));
  // Simulate an old installer that archived only the base and suite, not the
  // packaged extensions: the extension keeps its reference into the old App.
  const oldExtensionSha = sha256File(oldExtension.path);
  rmSync(join(fx.home, '.dsh', 'enterprise-archives', 'desktop-rollback', oldExtensionSha), { recursive: true, force: true });
  const oldStaged = join(fx.home, '.dsh', 'enterprise-archives', old.metadata.tarball.sha256.slice(0, 12), 'devops-workbench-plugin', basename(oldExtension.path));
  rmSync(oldStaged, { force: true });
  const legacyManifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  legacyManifest.dependencies[extName] = `file:${oldExtension.path}`;
  writeFileSync(fx.manifestPath, JSON.stringify(legacyManifest));
  rmSync(live, { recursive: true });

  const nextLive = join(fx.root, 'updated.app', 'Contents', 'Resources', 'enterprise-assets');
  const next = writeFoundationRelease(nextLive, { version: newVersion });
  const nextSuite = writeFoundationSuite(fx, nextLive, newVersion);
  const nextExtension = writeExt(join(nextLive, 'devops-workbench-plugin'), newVersion);
  fx.dump(suiteFoundationDump(newVersion));
  fx.useInstaller((input) => runInit({ ...input, extensions: [nextExtension.path], retireUnmatchedExtensions: true }));

  fx.packageCalls.length = 0;
  const refused = await fx.run(next, '--engineering', nextSuite.dir, '--maintenance');
  assert.equal(refused.result.error?.code, 'ROLLBACK_UNAVAILABLE', JSON.stringify(refused.result));
  assert.match(refused.result.error?.message ?? '', /forge-plugin-devops-workbench/u);
  assert.deepEqual(fx.packageCalls, [], 'refusal must not touch the profile');
  assert.equal(
    JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dependencies[extName],
    `file:${oldExtension.path}`,
  );

  const recovered = await fx.run(next, '--engineering', nextSuite.dir, '--maintenance', '--reinstall-without-rollback');
  assert.equal(recovered.code, 0, JSON.stringify({ result: recovered.result, progress: recovered.progress }));
  assert.ok(recovered.warnings.some((line) => line.includes('--reinstall-without-rollback') && line.includes(extName)));
  const updated = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  const stagedNew = join(fx.home, '.dsh', 'enterprise-archives', next.metadata.tarball.sha256.slice(0, 12), 'devops-workbench-plugin', basename(nextExtension.path));
  assert.equal(updated.dependencies[extName], `file:${stagedNew}`);
  assert.equal(updated.dsh.profile.bundles.includes(extName), true);
  assert.equal(existsSync(join(fx.profileDir, 'node_modules', '@heluo', 'forge-plugin-devops-workbench', 'package.json')), true);
});

test('--reinstall-without-rollback failed forward extension reinstall restores the post-cleanup baseline', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const version = '0.2.0-corp.1';
  const extName = '@heluo/forge-plugin-devops-workbench';
  const live = join(fx.root, 'installed.app', 'Contents', 'Resources', 'enterprise-assets');
  const oldExtDir = join(live, 'devops-workbench-plugin');
  const oldExtPath = join(oldExtDir, `heluo-forge-plugin-devops-workbench-${version}.tgz`);
  const manifest = { name: extName, version, peerDependencies: { [ENTRY_PACKAGE]: version } };
  const extBytes = writeBundleTarball([
    { path: 'package.json', body: JSON.stringify(manifest) },
    { path: 'cordis.patch.yml', body: 'plugins: []\n' },
  ]);
  const release = writeFoundationRelease(live, { version });
  const suite = writeFoundationSuite(fx, live, version);
  mkdirSync(oldExtDir, { recursive: true });
  writeFileSync(oldExtPath, extBytes);
  fx.deliveries.set(oldExtPath, { manifest });
  fx.dump(suiteFoundationDump(version));
  fx.useInstaller((input) => runInit({ ...input, extensions: [oldExtPath], retireUnmatchedExtensions: true }));
  const initial = await fx.run(release, '--engineering', suite.dir);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));

  // The old extension archive disappeared with the previous App; only the
  // extension reference is stale while the base and suite stay in place.
  rmSync(oldExtPath);
  const oldStaged = join(fx.home, '.dsh', 'enterprise-archives', release.metadata.tarball.sha256.slice(0, 12), 'devops-workbench-plugin', basename(oldExtPath));
  rmSync(oldStaged, { force: true });
  const legacyManifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  legacyManifest.dependencies[extName] = `file:${oldExtPath}`;
  writeFileSync(fx.manifestPath, JSON.stringify(legacyManifest));

  const nextExtDir = join(fx.root, 'updated.app', 'devops-workbench-plugin');
  const nextExtPath = join(nextExtDir, basename(oldExtPath));
  mkdirSync(nextExtDir, { recursive: true });
  writeFileSync(nextExtPath, extBytes);
  fx.deliveries.delete(oldExtPath);
  fx.deliveries.set(nextExtPath, { manifest });
  fx.useInstaller((input) => runInit({ ...input, extensions: [nextExtPath], retireUnmatchedExtensions: true }));
  const staged = join(fx.home, '.dsh', 'enterprise-archives', release.metadata.tarball.sha256.slice(0, 12), 'devops-workbench-plugin', basename(oldExtPath));
  fx.rejectNext.add(staged);
  const outcome = await fx.run(release, '--engineering', suite.dir, '--maintenance', '--reinstall-without-rollback');
  assert.equal(outcome.result.error?.code, 'INSTALL_FAILED', JSON.stringify(outcome.result));
  assert.deepEqual(outcome.result.rollback, { status: 'restored' }, JSON.stringify(outcome.result));
  const restored = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(Object.hasOwn(restored.dependencies, extName), false);
  assert.equal(restored.dsh.profile.bundles.includes(extName), false);
  assert.equal(existsSync(join(fx.profileDir, 'node_modules', '@heluo', 'forge-plugin-devops-workbench')), false);
});

test('issue #1072: failed old suite restore skips pinSuiteMembers and keeps the first error', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const live = join(fx.root, 'installed.app', 'Contents', 'Resources', 'enterprise-assets');
  const old = writeFoundationRelease(live, { version: '0.1.34-corp.1' });
  const oldSuite = writeFoundationSuite(fx, live, '0.1.34-corp.1');
  fx.dump(suiteFoundationDump('0.1.34-corp.1'));
  assert.equal((await fx.run(old, '--engineering', oldSuite.dir)).code, 0);
  const oldCache = legacyDesktopArchive(fx, old);
  const oldSuiteCache = legacyDesktopArchive(fx, oldSuite);
  assert.equal((await fx.prepare()).code, 0);
  rmSync(live, { recursive: true });

  const next = writeFoundationRelease(join(fx.root, 'new.app'), { version: '0.1.35-corp.1' });
  const nextSuite = writeFoundationSuite(fx, join(fx.root, 'new.app'), '0.1.35-corp.1');
  fx.rejectNext.add(next.tarballPath);
  fx.rejectNext.add(oldCache);
  fx.packageCalls.length = 0;
  const outcome = await fx.run(next, '--engineering', nextSuite.dir, '--maintenance');
  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error?.code, 'INSTALL_FAILED');
  assert.match(outcome.result.error.message, /dsh plugin add 失败/u);
  assert.doesNotMatch(outcome.result.error.message, /钉定研发套件成员失败|ENOENT/u);
  assert.equal(fx.packageCalls.some((args) => args[3] === 'install'), false, 'pinSuiteMembers must not run after old restore failed');
  assert.equal(outcome.progress.some((line) => line.includes('钉定研发套件成员失败') || line.includes('回滚异常')), false);
  assert.ok(oldSuiteCache.endsWith('.tgz'));
});

test('desktop maintenance moves a retained Foundation reference when adding Engineering', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const old = writeFoundationRelease(join(fx.root, 'old.app'));
  assert.equal((await fx.run(old)).code, 0);
  assert.equal((await fx.prepare()).code, 0);
  rmSync(old.dir, { recursive: true });

  const nextRoot = join(fx.root, 'new.app');
  const retained = writeFoundationRelease(nextRoot);
  const newSuite = writeFoundationSuite(fx, nextRoot);
  fx.dump(suiteFoundationDump());
  fx.packageCalls.length = 0;
  const changed = await fx.run(retained, '--engineering', newSuite.dir, '--maintenance');
  assert.equal(changed.code, 0, JSON.stringify(changed.result));
  assert.deepEqual(fx.packageCalls.filter((args) => args[3] !== 'install').map((args) => args.slice(4)), [[retained.tarballPath, newSuite.tarballPath, '--offline', '--ignore-scripts']]);
  await fx.verify();
});

test('desktop rollback preparation is reserved for stopped heluo-desktop maintenance', () => {
  assert.throws(() => parseArgs(['--prepare-desktop-rollback', '--profile', 'heluo-desktop']), { code: 'BAD_ARGUMENT' });
  const accepted = parseArgs(['--prepare-desktop-rollback', '--profile', 'heluo-desktop', '--maintenance']);
  assert.equal(accepted.prepareDesktopRollback, true);
  assert.equal(accepted.maintenance, true);
  assert.throws(() => parseArgs(['--prepare-desktop-rollback', '--profile', 'heluo-desktop', '--maintenance', '--release', '/other']), { code: 'BAD_ARGUMENT' });
});

test('foundation suite: preserve-engineering-state is a reported boolean capability', () => {
  const input = ['--release', '/bundle', '--profile', 'heluo-desktop', '--engineering', '/suite'];
  assert.equal(parseArgs([...input, '--preserve-engineering-state']).preserveEngineeringState, true);
  assert.equal(parseArgs(input).preserveEngineeringState, false);
  assert.throws(() => parseArgs([...input, '--preserve-engineering-state=false']), { code: 'BAD_ARGUMENT' });
  assert.ok(CAPABILITIES.includes('preserve-engineering-state'));
});

test('foundation suite: matching selected native suite needs no asset for a same-version base reuse', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, fx.root);
  fx.dump(suiteFoundationDump());
  assert.equal((await fx.run(release, '--engineering', suite.dir)).code, 0);
  const receipt = join(fx.profileDir, ENGINEERING_INSTALL_RECORD_FILE);
  assert.equal(dirname(realpathSync(receipt)), realpathSync(fx.profileDir));
  renameSync(receipt, join(fx.profileDir, 'saved-suite-receipt.json'));
  const reused = await fx.run(release);
  assert.equal(reused.result.status, 'already-installed', JSON.stringify(reused.result));
  assert.equal(reused.result.engineering, undefined, 'no managed result is inferred without a suite asset');
  assert.equal(existsSync(receipt), false);
  const upgraded = await fx.run(writeFoundationRelease(join(fx.root, 'new'), { version: '0.2.1' }), '--maintenance');
  assert.equal(upgraded.result.error?.code, 'ENGINEERING_RELEASE_REQUIRED');
  assert.equal(fx.packageCalls.filter((args) => args[3] === 'add').length, 1);
});

test('foundation suite boot still verifies the base receipt, exact mandatory peer, real member file and group gates', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, fx.root);
  const dump = suiteFoundationDump();
  fx.dump(dump);
  assert.equal((await fx.run(release, '--engineering', suite.dir)).code, 0);
  const baseReceipt = join(fx.profileDir, '.heluo-enterprise-install.json');
  const installedSuite = join(fx.profileDir, 'node_modules', ...ENGINEERING_PACKAGE.split('/'));
  const suiteReceipt = join(fx.profileDir, ENGINEERING_INSTALL_RECORD_FILE);
  assert.equal(dirname(realpathSync(suiteReceipt)), realpathSync(fx.profileDir));
  renameSync(suiteReceipt, join(fx.profileDir, 'saved-suite-evidence.json'));
  await fx.verify();

  const evidence = readFileSync(baseReceipt);
  writeFileSync(baseReceipt, JSON.stringify({ ...JSON.parse(evidence), installedTreeSha256: HEX('f') }));
  await assert.rejects(fx.verify(), { code: 'VERIFY_FAILED', message: /安装证据.*forge-enterprise/u });
  writeFileSync(baseReceipt, evidence);

  const manifestPath = join(installedSuite, 'package.json');
  const manifest = readFileSync(manifestPath);
  for (const changed of [
    { peerDependencies: { [ENTRY_PACKAGE]: '0.1.99' } },
    { peerDependenciesMeta: { [ENTRY_PACKAGE]: { optional: true } } },
  ]) {
    writeFileSync(manifestPath, JSON.stringify({ ...JSON.parse(manifest), ...changed }));
    await assert.rejects(fx.verify(), { code: 'VERIFY_FAILED', message: /选中的.*forge-engineering.*不依赖/u });
  }
  writeFileSync(manifestPath, manifest);

  const child = join(installedSuite, 'node_modules', '@heluo', 'forge-plugin-devops', 'src', 'index.mjs');
  assert.equal(dirname(realpathSync(child)), realpathSync(dirname(child)));
  const standby = join(dirname(child), 'standby.mjs');
  renameSync(child, standby);
  await assert.rejects(fx.verify(), { code: 'VERIFY_FAILED', message: /归档内的 DOP\/Gitee/u });
  assert.equal(dirname(realpathSync(standby)), realpathSync(dirname(child)));
  renameSync(standby, child);

  fx.dump(dump.replace('forgeEnterpriseBase@0.2.0: true', 'forgeEnterpriseBase@0.2.0: false'));
  await assert.rejects(fx.verify(), { code: 'VERIFY_FAILED', message: /扩展门禁 heluo-engineering-gate/u });
  fx.dump(dump);
  await fx.verify();
});

test('foundation suite: explicit reinstall after native uninstall restores the historical receipt on rollback', async (t) => {
  let failDiscovery = true;
  let receiptBeforeRollback;
  const fx = foundationFixture(t, {
    fetchImpl: async () => {
      if (failDiscovery) throw new Error('synthetic Discovery failure');
      return discoveryFixture();
    },
    beforeRemove: () => {
      // Discovery 会在写包期间并行发起；在回滚真正撤包前校验新回执已经落盘，随后由回滚按原字节还原。
      receiptBeforeRollback = JSON.parse(readFileSync(receipt));
    },
    scriptExec: async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, fx.root);
  const receipt = join(fx.profileDir, ENGINEERING_INSTALL_RECORD_FILE);
  const suiteDir = join(fx.profileDir, 'node_modules', ...ENGINEERING_PACKAGE.split('/'));
  const historical = JSON.stringify({
    schema: 1, package: ENGINEERING_PACKAGE, version: '0.1.99', tarballName: 'suite-0.1.99.tgz',
    tarballSha256: HEX('a'), installedTreeSha256: HEX('b'), installedAt: '2026-12-01T00:00:00.000Z',
  });
  writeFileSync(receipt, historical);
  assert.equal((await fx.run(release)).code, 0);
  fx.dump(() => existsSync(suiteDir) ? suiteFoundationDump() : foundationDump());
  addFoundationSecret(release);
  const refused = await fx.run(release, '--engineering', suite.dir);
  assert.equal(refused.result.error?.code, 'IAM_DISCOVERY_FAILED', JSON.stringify(refused.result));
  assert.equal(receiptBeforeRollback.version, suite.manifest.version, 'the new receipt existed before rollback');
  assert.deepEqual(refused.result.rollback, { status: 'restored' });
  assert.equal(readFileSync(receipt, 'utf8'), historical);
  assert.equal(existsSync(suiteDir), false);
  // 首次 add、成员钉定的 install 与回滚的撤除各计一次。
  assert.equal(fx.packageCalls.length, 4);

  failDiscovery = false;
  const installed = await fx.run(release, '--engineering', suite.dir);
  assert.equal(installed.code, 0, JSON.stringify(installed.result));
  assert.equal(installed.result.engineering.status, 'installed');
  assert.equal(JSON.parse(readFileSync(receipt)).version, suite.manifest.version);
});

test('foundation suite: automatic install refuses bad history or an undeclared residual directory', async (t) => {
  for (const residual of [false, true]) {
    const fx = foundationFixture(t);
    const release = writeFoundationRelease(fx.root);
    const suite = writeFoundationSuite(fx, fx.root);
    const receipt = join(fx.profileDir, ENGINEERING_INSTALL_RECORD_FILE);
    const evidence = residual ? JSON.stringify({
      schema: 1, package: ENGINEERING_PACKAGE, version: '0.1.99', tarballName: 'suite-0.1.99.tgz',
      tarballSha256: HEX('a'), installedTreeSha256: HEX('b'), installedAt: '2026-12-01T00:00:00.000Z',
    }) : '{malformed';
    writeFileSync(receipt, evidence);
    if (residual) mkdirSync(join(fx.profileDir, 'node_modules', ...ENGINEERING_PACKAGE.split('/')), { recursive: true });
    const refused = await fx.run(release, '--engineering', suite.dir, '--preserve-engineering-state');
    assert.equal(refused.result.error?.code, 'ROLLBACK_UNAVAILABLE');
    assert.equal(fx.packageCalls.length, 0);
    assert.equal(readFileSync(receipt, 'utf8'), evidence);
  }
});

test('foundation upgrades a disabled engineering suite with its pair without re-enabling it', async (t) => {
  const fx = foundationFixture(t);
  const old = writeFoundationRelease(join(fx.root, 'old'));
  const newer = writeFoundationRelease(join(fx.root, 'new'), { version: '0.2.1' });
  const oldSuite = writeFoundationSuite(fx, join(fx.root, 'old'));
  const newSuite = writeFoundationSuite(fx, join(fx.root, 'new'), '0.2.1');
  const installed = join(fx.profileDir, 'node_modules', ...ENGINEERING_PACKAGE.split('/'));
  fx.dump(suiteFoundationDump());
  const first = await fx.run(old, '--engineering', oldSuite.dir, '--preserve-engineering-state');
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.equal(first.result.engineering.status, 'installed', 'no historical uninstall on first install');
  assert.equal(first.result.engineering.selected, true);
  const profile = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  profile.dsh.profile.bundles = [ENTRY_PACKAGE];
  writeFileSync(fx.manifestPath, JSON.stringify(profile));
  fx.dump(foundationDump());
  const refused = await fx.run(newer, '--maintenance');
  assert.equal(refused.result.error?.code, 'ENGINEERING_RELEASE_REQUIRED');
  const upgraded = await fx.run(newer, '--maintenance', '--engineering', newSuite.dir, '--preserve-engineering-state');
  assert.equal(upgraded.code, 0, JSON.stringify(upgraded.result));
  assert.equal(upgraded.result.engineering.status, 'installed', 'disabled, not removed');
  assert.equal(upgraded.result.engineering.selected, false);
  assert.equal(JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')).version, '0.2.1');
  assert.deepEqual(JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dsh.profile.bundles, [ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
});

test('foundation v1 refuses duplicate standalone DOP/Gitee while selecting engineering', async (t) => {
  for (const standalone of ['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee']) {
    const fx = foundationFixture(t, { manifestOptions: { bundles: [standalone] } });
    const release = writeFoundationRelease(fx.root);
    const engineering = writeEngineering(fx.root, {
      bytes: writeBundleTarball([{ path: 'package.json', body: JSON.stringify({ name: ENGINEERING_PACKAGE, version: '0.1.30', peerDependencies: { [ENTRY_PACKAGE]: '0.2.0' } }) }]),
    });
    const outcome = await fx.run(release, '--engineering', engineering.dir);
    assert.equal(outcome.result.error?.code, 'ENGINEERING_SELECTION_CONFLICT');
    assert.deepEqual(fx.packageCalls, []);
  }
});

test('toolchain: engineering install retires legacy profile CLI injection in favor of runtime-deps', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, join(fx.root, 'toolchain-suite'));
  fx.dump(suiteFoundationDump('0.2.0'));

  const first = await fx.run(release, '--engineering', suite.dir);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.deepEqual(first.result.toolchain, { status: 'retired', reason: 'managed-by-runtime-deps', packages: [] });
  assert.deepEqual(fx.toolchainCalls, [], '安装器不得再向 profile 注入 @cli-tools/*');
  assert.deepEqual(fx.npmCalls, [], '安装器不得再调用全局 npm');
  assert.equal(existsSync(join(fx.profileDir, '.heluo-cli-toolchain.json')), false);
  assert.equal(first.result.engineering.status, 'installed');

  const second = await fx.run(release, '--engineering', suite.dir);
  assert.equal(second.code, 0, JSON.stringify(second.result));
  assert.equal(second.result.status, 'already-installed');
  assert.deepEqual(second.result.toolchain, { status: 'retired', reason: 'managed-by-runtime-deps', packages: [] });
  assert.deepEqual(fx.toolchainCalls, []);
  assert.deepEqual(fx.npmCalls, []);
});

test('foundation migrates member links out of dependencies into optionalDependencies', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, join(fx.root, 'legacy-pins-suite'));
  fx.dump(suiteFoundationDump('0.2.0'));
  const first = await fx.run(release, '--engineering', suite.dir);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.deepEqual(JSON.parse(readFileSync(fx.manifestPath, 'utf8')).optionalDependencies, SUITE_MEMBER_LINKS);

  // 早期安装器把链接写在 dependencies：宿主插件清单只把 dependencies 当作已安装插件，
  // 两个成员会在「已安装插件」里重复成两张未启用的独立卡片（issue #782）。
  const legacy = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  Object.assign(legacy.dependencies, SUITE_MEMBER_LINKS);
  delete legacy.optionalDependencies;
  writeFileSync(fx.manifestPath, JSON.stringify(legacy));
  fx.packageCalls.length = 0;

  const repaired = await fx.run(release, '--engineering', suite.dir);
  assert.equal(repaired.code, 0, JSON.stringify(repaired.result));
  const after = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.deepEqual(after.optionalDependencies, SUITE_MEMBER_LINKS);
  for (const member of Object.keys(SUITE_MEMBER_LINKS)) assert.equal(after.dependencies[member], undefined, member);
  assert.equal(fx.packageCalls.filter((args) => args[3] === 'install').length, 1, '只重排一次 profile 安装');
});

test('toolchain: dry-run reports retired status without planning profile CLI add', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, join(fx.root, 'dry-run-suite'));
  const dry = await fx.run(release, '--engineering', suite.dir, '--dry-run');
  assert.equal(dry.result.status, 'dry-run');
  assert.deepEqual(dry.result.toolchain, { status: 'retired', reason: 'managed-by-runtime-deps', packages: [] });
  assert.deepEqual(fx.toolchainCalls, []);
  assert.deepEqual(fx.npmCalls, []);
});

test('toolchain: 保留同版原生安装时不返回 toolchain 字段且不写 profile', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, fx.root);
  fx.dump(suiteFoundationDump());
  const first = await fx.run(release, '--engineering', suite.dir);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  renameSync(join(fx.profileDir, ENGINEERING_INSTALL_RECORD_FILE), join(fx.profileDir, 'saved-native-suite-receipt.json'));

  const second = await fx.run(release, '--engineering', suite.dir, '--preserve-engineering-state');
  assert.equal(second.code, 0, JSON.stringify(second.result));
  assert.equal(second.result.engineering.status, 'preserved-native');
  assert.equal(second.result.toolchain, undefined);
  assert.deepEqual(fx.toolchainCalls, []);
  assert.deepEqual(fx.npmCalls, []);
});

test('foundation lock reclaims stale crashed owner but preserves unconfirmed recovery lock', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const lock = join(dirname(fx.profileDir), '.heluo-desktop.heluo-foundation-lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: 99999999, startedAt: new Date().toISOString() }));
  const reclaimed = await fx.run(release);
  assert.equal(reclaimed.code, 0, JSON.stringify(reclaimed.result));
  assert.equal(existsSync(lock), false);

  const failingFx = foundationFixture(t, {
    fetchImpl: discoveryFixture,
    scriptExec: async () => ({ code: 4, stdout: '', stderr: 'IAM_CLIENT_SECRET_PROVISION_FAILED: 无法预置密钥（SQLITE_5）' }),
  });
  const failingRelease = writeFoundationRelease(failingFx.root);
  addFoundationSecret(failingRelease);
  const failed = await failingFx.run(failingRelease);
  assert.equal(failed.result.error?.code, 'IAM_CLIENT_SECRET_PROVISION_FAILED');
  const retainedLock = join(dirname(failingFx.profileDir), '.heluo-desktop.heluo-foundation-lock');
  assert.equal(existsSync(join(retainedLock, 'recovery.json')), true);
  assert.equal(existsSync(join(retainedLock, 'owner.json')), false);
  assert.equal((await failingFx.run(failingRelease)).result.error?.code, 'FOUNDATION_TRANSACTION_LOCKED');
});

test('deferCli: 桌面首启声明延后时先发布登记文件并回 deferred，PATH 暴露留给壳', { skip: process.platform === 'win32' }, async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const assetsRoot = join(fx.root, 'employee-assets');
  const cliEntry = '// synthetic IAM entry\n';
  const release = writeFoundationRelease(assetsRoot, { cliEntry, directory: 'enterprise-plugin' });
  const target = `${process.platform}-${process.arch}`;
  const launcherFile = `installer/cli/${target}/heluo-forge`;
  const launcher = join(assetsRoot, launcherFile);
  const manifestPath = join(assetsRoot, 'employee-manifest.json');
  const sumsPath = join(assetsRoot, 'SHA256SUMS');
  mkdirSync(dirname(launcher), { recursive: true });
  writeFileSync(launcher, '#!/bin/sh\nprintf "heluo-forge cli/1\\n"\n');
  writeFileSync(manifestPath, JSON.stringify({ schema: 'heluo-employee-package/1', version: '0.2.0',
    packages: [{ role: 'enterprise', sha256: release.metadata.tarball.sha256 }], cli: {
      protocol: 1, entrySha256: createHash('sha256').update(cliEntry).digest('hex'),
      binaries: [{ target, file: launcherFile, sha256: sha256File(launcher) }],
    } }));
  writeFileSync(sumsPath, `${sha256File(manifestPath)}  employee-manifest.json\n${sha256File(launcher)}  ${launcherFile}\n`);
  fx.useInstaller((input) => runInit({
    ...input,
    cli: { assetsRoot, session: 'desktop', node: process.execPath },
    deferCli: true,
    timings: true,
  }));
  const deferred = await fx.run(release);
  assert.equal(deferred.code, 0, JSON.stringify(deferred.result));
  assert.deepEqual(deferred.result.cli, { status: 'deferred' });
  assert.equal(Number.isInteger(deferred.result.timings?.cliprepare), true, '先发布登记文件时记录 cliprepare 耗时');
  assert.equal(deferred.result.timings?.cli, undefined, '延后 PATH 暴露时不记录完整 cli 耗时');
  assert.deepEqual(fx.cliRecords.map(existsSync), [true, true], '延后登记先发布两份登记文件');
  assert.deepEqual(readFileSync(fx.cliRecords[0]), readFileSync(fx.cliRecords[1]));
  assert.equal(existsSync(join(fx.home, '.bashrc')), false, 'PATH 暴露留给壳在工作台启动后完成');
});

/** The desktop first run as the shell asks for it: the launcher is registered after the install. */
function desktopFirstRunWithCli(fx) {
  const assetsRoot = join(fx.root, 'employee-assets');
  fx.useInstaller((input) => runInit({
    ...input,
    cli: { assetsRoot, session: 'desktop', node: process.execPath },
    deferCli: true,
  }));
  return writeFoundationRelease(assetsRoot, { directory: 'enterprise-plugin' });
}

test('IAM_CLI_REGISTRATION_BUSY: 形态没有 CLI 登记时首启继续、登记留待补做；有登记时取不到锁就不改动插件', async (t) => {
  const leaseOf = (fx) => beginCliUpdate({ session: 'desktop', profileDir: fx.profileDir, env: fx.env, home: fx.home });
  // Nothing is registered for the shape, so there is nothing to withdraw behind
  // the lease: whoever else holds it does not stop the first run.
  const unregistered = foundationFixture(t, { profileName: 'heluo-desktop' });
  const release = desktopFirstRunWithCli(unregistered);
  const held = leaseOf(unregistered);
  const outcome = await unregistered.run(release);
  held();
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.deepEqual(outcome.result.cli, { status: 'deferred' }, '登记留到工作台启动时补做');
  assert.deepEqual(unregistered.cliRecords.map(existsSync), [false, false]);
  assert.match(outcome.lines.join('\n'), /命令行登记锁 \.desktop\.lock（held，属主进程 \d+/u);

  // A registered shape is still withdrawn under the lease before any package write.
  const registered = foundationFixture(t, { profileName: 'heluo-desktop' });
  const release2 = desktopFirstRunWithCli(registered);
  writeFileSync(join(registered.profileDir, '.heluo-iam-cli-target.json'), '{}');
  // The lease names this very process, which started before the lock: a live owner.
  const lock = join(cliLayout(registered.env, registered.home).root, '.desktop.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, `${process.pid}-${randomUUID()}`), '');
  const refused = await registered.run(release2);
  assert.equal(refused.code, 1);
  assert.equal(refused.result.error.code, 'IAM_CLI_REGISTRATION_BUSY');
  assert.equal(refused.result.error.message, '桌面会话正在安装或撤销 CLI 登记。');
  assert.equal(registered.packageCalls.length, 0, '未改动插件');
  assert.match(refused.progress.join('\n'), /命令行登记锁 \.desktop\.lock（held，属主进程 \d+/u);
});

test('首启取 CLI 租约时回收进程号已被复用的残留锁', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const release = desktopFirstRunWithCli(fx);
  // A first run killed an hour ago left its lease behind. Windows hands process
  // numbers out again at once, so an unrelated process answers to the recorded one.
  const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => bystander.kill());
  await once(bystander, 'spawn');
  const lock = join(cliLayout(fx.env, fx.home).root, '.desktop.lock');
  const entry = join(lock, `${bystander.pid}-${randomUUID()}`);
  mkdirSync(lock, { recursive: true });
  writeFileSync(entry, '');
  const at = new Date(Date.now() - 3_600_000);
  utimesSync(entry, at, at);

  const outcome = await fx.run(release);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.deepEqual(outcome.result.cli, { status: 'deferred' });
  assert.equal(existsSync(lock), false, '租约用完即释放');
  assert.doesNotThrow(() => process.kill(bystander.pid, 0), '进程号被复用的无关进程不受影响');
});

test('timings: 声明时回传各步整数耗时，失败时也带回已完成步骤，缺省不附带', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const plain = await fx.run(release);
  assert.equal(plain.code, 0, JSON.stringify(plain.result));
  assert.equal(plain.result.timings, undefined, '缺省不附带 timings');

  const fx2 = foundationFixture(t);
  const release2 = writeFoundationRelease(fx2.root);
  fx2.useInstaller((input) => runInit({ ...input, timings: true }));
  const timed = await fx2.run(release2);
  assert.equal(timed.code, 0, JSON.stringify(timed.result));
  for (const step of ['host', 'profile', 'zoneplan', 'before', 'prepare', 'install', 'verify', 'provision', 'xiaoyuan', 'zone', 'cli', 'finish']) {
    assert.equal(Number.isInteger(timed.result.timings?.[step]), true, `应记录 ${step} 耗时`);
    assert.ok(timed.result.timings[step] >= 0);
  }

  const fx3 = foundationFixture(t, { hostVersion: '0.2.3-alpha.1' });
  const release3 = writeFoundationRelease(fx3.root);
  fx3.useInstaller((input) => runInit({ ...input, timings: true }));
  const failed = await fx3.run(release3);
  assert.equal(failed.code, 1);
  assert.equal(failed.result.error.code, 'HOST_VERSION_UNVERIFIED');
  assert.equal(typeof failed.result.timings, 'object');

  const fx4 = foundationFixture(t);
  const release4 = writeFoundationRelease(fx4.root);
  fx4.useInstaller((input) => runInit({ ...input, deferCli: true, timings: true }));
  const deferredTimed = await fx4.run(release4);
  assert.equal(deferredTimed.code, 0, JSON.stringify(deferredTimed.result));
  assert.equal(deferredTimed.result.timings?.cli, undefined, '延后命令行登记时不记录 cli 耗时');
});

test('Discovery 预取：在写包期间并行发出且只请求一次；演练与预检拒绝不访问网络；失败在预置阶段同口径处理', async (t) => {
  let fetches = 0;
  let fetchSeenDuringAdd = false;
  const fx = foundationFixture(t, {
    fetchImpl: async () => {
      fetches += 1;
      return discoveryFixture();
    },
    afterAdd: () => {
      fetchSeenDuringAdd = fetches === 1;
    },
    scriptExec: async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const release = writeFoundationRelease(fx.root);
  addFoundationSecret(release);

  const dry = await fx.run(release, '--dry-run');
  assert.equal(dry.code, 0);
  assert.equal(fetches, 0, '演练不访问网络');

  const ok = await fx.run(release);
  assert.equal(ok.code, 0, JSON.stringify(ok.result));
  assert.equal(fetchSeenDuringAdd, true, 'Discovery 在 dsh plugin add 期间已经发出');
  assert.equal(fetches, 1, '一次安装只请求一次 Discovery');

  let preflightFetches = 0;
  const badHost = foundationFixture(t, {
    hostVersion: '0.2.3-alpha.1',
    fetchImpl: async () => { preflightFetches += 1; return discoveryFixture(); },
    scriptExec: async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const release2 = writeFoundationRelease(badHost.root);
  addFoundationSecret(release2);
  const rejected = await badHost.run(release2);
  assert.equal(rejected.result.error?.code, 'HOST_VERSION_UNVERIFIED');
  assert.equal(preflightFetches, 0, '预检拒绝时不访问网络');

  let deferredFetches = 0;
  const offline = foundationFixture(t, {
    profileName: 'heluo-desktop',
    fetchImpl: async () => { deferredFetches += 1; throw Object.assign(new Error('network down'), { code: 'ENETUNREACH' }); },
    scriptExec: async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const release3 = writeFoundationRelease(offline.root);
  addFoundationSecret(release3);
  offline.useInstaller((input) => runInit({ ...input, deferIamDiscovery: true }));
  const pending = await offline.run(release3);
  assert.equal(pending.code, 0, JSON.stringify(pending.result));
  assert.equal(pending.result.clientSecret, 'pending-discovery');
  assert.equal(deferredFetches, 1);
});

test('embedded upgrade-state gate failures keep their marker instead of becoming HOST_VERSION_UNVERIFIED', async (t) => {
  const fx = foundationFixture(t, {
    hostVersionResult: {
      code: 1,
      stdout: '',
      stderr: 'UPGRADE_STATE_FAILED UPGRADE_STATE_SNAPSHOT_NO_SPACE: insufficient disk space for upgrade state snapshot\n',
    },
  });
  const outcome = await fx.run(writeFoundationRelease(fx.root));
  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error?.code, 'UPGRADE_STATE_FAILED');
  assert.equal(outcome.result.error?.reason, 'upgrade_state_snapshot_no_space');
  assert.match(outcome.result.error?.message ?? '', /数据尚未迁移/u);

  const legacy = foundationFixture(t, {
    hostVersionResult: { code: 1, stdout: '', stderr: 'UPGRADE_STATE_FAILED EACCES: EACCES: permission denied, lstat\n' },
  });
  const legacyOutcome = await legacy.run(writeFoundationRelease(legacy.root));
  assert.equal(legacyOutcome.result.error?.code, 'UPGRADE_STATE_FAILED');
  assert.equal(legacyOutcome.result.error?.reason, 'upgrade_state_failed');

  const mismatch = foundationFixture(t, { hostVersionResult: { code: 1, stdout: '', stderr: 'not found\n' } });
  const mismatchOutcome = await mismatch.run(writeFoundationRelease(mismatch.root));
  assert.equal(mismatchOutcome.result.error?.code, 'HOST_VERSION_UNVERIFIED');
});

test('paired verification preserves an early nonzero exit without exposing the configuration', async (t) => {
  const fx = foundationFixture(t);
  assert.equal((await fx.run(writeFoundationRelease(fx.root))).code, 0);
  const verify = (code) => verifyInstalledFoundation({
    profile: 'heluo-desktop', env: fx.env, dsh: writeDsh(fx.root), pairedProbe: true,
    exec: async () => ({ code, stdout: 'partial configuration', stderr: 'host unavailable' }),
  });
  await assert.rejects(verify(19), (error) => {
    assert.equal(error.code, 'VERIFY_FAILED');
    assert.match(error.message, /退出码 19/u);
    assert.equal(error.reason, 'host unavailable');
    assert.doesNotMatch(error.message, /partial configuration|host unavailable/u);
    return true;
  });
  await assert.rejects(verify(0), { code: 'HOST_VERSION_UNVERIFIED' });
});

test('desktop verification uses one paired process and still rejects mismatches, incomplete dumps and changed trees', async (t) => {
  const fx = foundationFixture(t);
  assert.equal((await fx.run(writeFoundationRelease(fx.root))).code, 0);
  const calls = [];
  const timings = {};
  const verify = (stdout, code = 0) => verifyInstalledFoundation({
    profile: 'heluo-desktop', env: fx.env, dsh: writeDsh(fx.root), pairedProbe: true,
    onTiming: (name, ms) => { timings[name] = ms; },
    exec: async (_bin, args) => {
      calls.push(args);
      return { code, stdout, stderr: '' };
    },
  });
  const header = DEFAULT_HOST_VERSION + '\nheluo-version-ms=2\n';
  await verify(header + foundationDump() + '\nheluo-dump-ms=137\n');
  assert.deepEqual(calls, [['--heluo-verify', '--profile', 'heluo-desktop', '--dump-config']]);
  assert.equal(timings.hostVersionMs, 2);
  assert.ok(Number.isInteger(timings.treeHashMs));
  assert.equal(timings.dumpConfigMs, 137, 'dump timing comes from the child even when the parent completes immediately');
  delete timings.dumpConfigMs;
  await verify(header + foundationDump());
  assert.equal(timings.dumpConfigMs, undefined, 'do not synthesize missing timing from another clock');
  await assert.rejects(verify('0.0.1\nheluo-version-ms=2\n' + foundationDump()), { code: 'HOST_VERSION_UNVERIFIED' });
  await assert.rejects(verify(DEFAULT_HOST_VERSION + '\n' + foundationDump()), { code: 'HOST_VERSION_UNVERIFIED' });
  await assert.rejects(verify(header + '[]'), { code: 'VERIFY_FAILED' });
  await assert.rejects(verify(header + foundationDump(), 1), { code: 'VERIFY_FAILED' });
  const before = calls.length;
  writeFileSync(join(fx.profileDir, 'node_modules', ENTRY_PACKAGE, 'added.mjs'), 'changed');
  await assert.rejects(verify(header + foundationDump()), { code: 'VERIFY_FAILED' });
  assert.equal(calls.length, before);
});

test('verifyInstalledFoundation 并行执行宿主版本与有效配置检查，两边均落定后再按宿主优先裁定', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  assert.equal((await fx.run(release)).code, 0);

  const versionGate = Promise.withResolvers();
  const dumpGate = Promise.withResolvers();
  const seen = [];
  let dumpSettled = false;
  const pending = verifyInstalledFoundation({
    profile: 'heluo-desktop',
    dsh: writeDsh(fx.root),
    env: fx.env,
    exec: async (_bin, args) => {
      if (args[0] === '--version') {
        seen.push('version');
        return versionGate.promise;
      }
      if (args.includes('--dump-config')) {
        seen.push('dump');
        const result = await dumpGate.promise;
        dumpSettled = true;
        return result;
      }
      assert.fail(`unexpected args: ${args.join(' ')}`);
    },
  });

  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen.toSorted(), ['dump', 'version'], '两条只读检查应并行发出');

  // 即使 dump 先失败，verifyInstalledFoundation 也要等 version 落定，且两者都失败时以 HOST_VERSION_UNVERIFIED 为先。
  dumpGate.resolve({ code: 1, stdout: '', stderr: 'dump failed' });
  await new Promise((r) => setTimeout(r, 10));
  let rejectedEarly = false;
  pending.catch(() => { rejectedEarly = true; });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(rejectedEarly, false, '另一条命令尚未结束前不得提前拒绝');

  versionGate.resolve({ code: 0, stdout: '0.2.3-alpha.1\n', stderr: '' });
  await assert.rejects(pending, { code: 'HOST_VERSION_UNVERIFIED' });
  assert.equal(dumpSettled, true);
});

test('foundation lock reclaims released leftover, same-process orphan owner, and stale empty lock', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const lock = join(dirname(fx.profileDir), '.heluo-desktop.heluo-foundation-lock');

  // 1. released.json leftover (e.g., Windows transient AV hold on rmdir)
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'released.json'), JSON.stringify({ released: true, at: new Date().toISOString() }));
  const fromReleased = await fx.run(release);
  assert.equal(fromReleased.code, 0, JSON.stringify(fromReleased.result));
  assert.equal(existsSync(lock), false);

  // 2. same-process orphan owner.json when no in-process install holds the lock
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  const fromSamePid = await fx.run(release);
  assert.equal(fromSamePid.code, 0, JSON.stringify(fromSamePid.result));
  assert.equal(existsSync(lock), false);

  // 3. fresh empty lock must not be stolen, while stale empty lock (>30s) is reclaimed
  mkdirSync(lock, { recursive: true });
  const freshOutcome = await fx.run(release);
  assert.equal(freshOutcome.result.error?.code, 'FOUNDATION_TRANSACTION_LOCKED');
  const staleAt = new Date(Date.now() - 60_000);
  utimesSync(lock, staleAt, staleAt);
  const fromStaleEmpty = await fx.run(release);
  assert.equal(fromStaleEmpty.code, 0, JSON.stringify(fromStaleEmpty.result));
  assert.equal(existsSync(lock), false);
});

test('foundation lock reports FOUNDATION_LOCK_FAILED instead of FOUNDATION_TRANSACTION_LOCKED on permission error', { skip: process.platform === 'win32' }, async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const profilesDir = dirname(fx.profileDir);
  mkdirSync(profilesDir, { recursive: true });
  chmodSync(profilesDir, 0o500);
  try {
    const outcome = await fx.run(release);
    assert.equal(outcome.result.error?.code, 'FOUNDATION_LOCK_FAILED');
  } finally {
    chmodSync(profilesDir, 0o700);
  }
});

test('foundation lock preserves released.json marker if directory removal fails during reclaim', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const lock = join(dirname(fx.profileDir), '.heluo-desktop.heluo-foundation-lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: 99999999, startedAt: new Date().toISOString() }));
  // Simulate an external hold/entry keeping rmdirSync from removing the lock dir.
  writeFileSync(join(lock, 'external-hold.tmp'), 'busy');

  const outcome = await fx.run(release);
  assert.equal(outcome.result.error?.code, 'FOUNDATION_TRANSACTION_LOCKED');
  assert.equal(existsSync(join(lock, 'owner.json')), false);
  assert.equal(existsSync(join(lock, 'released.json')), true);
});

test('readEmbeddedClientSecret 支持 heluo-client-secret/2 加密信封并在篡改时 fail-closed', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-secret-v2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binding = {
    schema: CLIENT_SECRET_ENCRYPTED_SCHEMA,
    cipher: CLIENT_SECRET_CIPHER,
    file: 'iam-client-secret.txt',
    issuer: 'https://iam.corp.example',
    clientId: 'fixture-client',
    clientAuthMethod: 'client_secret_post',
    clientSecretRef: 'fixture-ref',
  };
  const plaintext = Buffer.from('synthetic-encrypted-secret-v2', 'utf8');
  const envelope = encryptClientSecretEnvelope(plaintext, binding);
  assert.equal(envelope.toString('utf8').includes('synthetic-encrypted-secret-v2'), false);

  const writeBundle = (bytes, overrides = {}) => {
    writeFileSync(join(dir, 'iam-client-secret.txt'), bytes);
    writeFileSync(join(dir, 'client-secret.json'), JSON.stringify({
      ...binding,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      ...overrides,
    }));
  };

  writeBundle(envelope);
  const loaded = readEmbeddedClientSecret(dir);
  assert.equal(loaded.encrypted, true);
  assert.equal(loaded.bytes.toString('utf8'), 'synthetic-encrypted-secret-v2');

  // 篡改密文（同时更新 sha256 以直达解密校验）应以 SECRET_BUNDLE_DECRYPT_FAILED 拒绝。
  const parsed = JSON.parse(envelope.toString('utf8'));
  const tamperedTag = `${parsed.tag.slice(0, 30)}${parsed.tag.endsWith('00') ? 'ff' : '00'}`;
  writeBundle(Buffer.from(JSON.stringify({ ...parsed, tag: tamperedTag })));
  assert.throws(() => readEmbeddedClientSecret(dir), { code: 'SECRET_BUNDLE_DECRYPT_FAILED' });

  // 篡改绑定的 clientId（AAD 不匹配）同样以 SECRET_BUNDLE_DECRYPT_FAILED 拒绝。
  writeBundle(envelope, { clientId: 'other-client' });
  assert.throws(() => readEmbeddedClientSecret(dir), { code: 'SECRET_BUNDLE_DECRYPT_FAILED' });
});

test('--reinstall-without-rollback requires the desktop profile and --maintenance', async (t) => {
  const fx = foundationFixture(t, { profileName: 'web' });
  const release = writeFoundationRelease(fx.root);
  // The installer serves the desktop app only: another profile is refused before its options are read.
  const nonDesktop = await fx.run(release, '--maintenance', '--reinstall-without-rollback');
  assert.equal(nonDesktop.result.error?.code, 'PROFILE_INVALID');

  const desktopFx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const desktopRelease = writeFoundationRelease(desktopFx.root);
  const noMaint = await desktopFx.run(desktopRelease, '--reinstall-without-rollback');
  assert.equal(noMaint.result.error?.code, 'BAD_ARGUMENT');
});

test('--reinstall-without-rollback recovers heluo-desktop upgrade when old engineering archive is missing', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const base1 = writeFoundationRelease(join(fx.root, 'v1'));
  const suite1 = writeFoundationSuite(fx, join(fx.root, 'v1'), '0.2.0');
  fx.dump(suiteFoundationDump('0.2.0'));
  assert.equal((await fx.run(base1, '--engineering', suite1.dir)).code, 0);

  // Simulate old engineering .tgz disappearing (e.g. overwritten App dir or uninstall+reinstall).
  rmSync(suite1.tarballPath);
  const base2 = writeFoundationRelease(join(fx.root, 'v2'), { version: '0.2.1' });
  const suite2 = writeFoundationSuite(fx, join(fx.root, 'v2'), '0.2.1');
  fx.dump(suiteFoundationDump('0.2.1'));

  const refused = await fx.run(base2, '--engineering', suite2.dir, '--maintenance');
  assert.equal(refused.result.error?.code, 'ROLLBACK_UNAVAILABLE');

  const recovered = await fx.run(base2, '--engineering', suite2.dir, '--maintenance', '--reinstall-without-rollback');
  assert.equal(recovered.code, 0, JSON.stringify(recovered.result));
  assert.equal(recovered.result.status, 'installed');
  assert.equal(recovered.result.artifact.identity, 'confirmed');
  assert.equal(recovered.result.engineering.artifact.identity, 'confirmed');
  assert.ok(recovered.warnings.some((line) => line.includes('--reinstall-without-rollback')));
});

test('--reinstall-without-rollback heals same-version retained engineering package with missing receipt', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop' });
  const base1 = writeFoundationRelease(join(fx.root, 'v1'));
  const suite1 = writeFoundationSuite(fx, join(fx.root, 'v1'), '0.2.0');
  fx.dump(suiteFoundationDump('0.2.0'));
  assert.equal((await fx.run(base1, '--engineering', suite1.dir)).code, 0);

  rmSync(join(fx.profileDir, '.heluo-engineering-install.json'));
  const refused = await fx.run(base1, '--engineering', suite1.dir, '--maintenance');
  assert.equal(refused.result.error?.code, 'FOUNDATION_RECEIPT_UNVERIFIED');

  const healed = await fx.run(base1, '--engineering', suite1.dir, '--maintenance', '--reinstall-without-rollback');
  assert.equal(healed.code, 0, JSON.stringify(healed.result));
  assert.equal(healed.result.engineering.artifact.identity, 'confirmed');
  assert.ok(healed.warnings.some((line) => line.includes('--reinstall-without-rollback')));
});

test('桌面升级时同批扩展随底座一起升级，并停用已从交付撤下的遗留扩展', async (t) => {
  const fx = foundationFixture(t);
  const v1 = '0.2.2';
  const v2 = '0.2.3';
  const r1 = writeFoundationRelease(fx.root, { version: v1 });
  assert.equal((await fx.run(r1)).code, 0);

  // 模拟旧版 profile 已安装并选中了 @heluo/forge-plugin-skills-manager 和 @heluo/forge-plugin-experts（依赖旧底座 v1）
  const installOldExt = (pkgName) => {
    const dir = join(fx.profileDir, 'node_modules', ...pkgName.split('/'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: pkgName,
      version: v1,
      peerDependencies: { '@heluo/forge-enterprise-bundle': v1 },
    }));
  };
  installOldExt('@heluo/forge-plugin-skills-manager');
  installOldExt('@heluo/forge-plugin-experts');
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  manifest.dependencies['@heluo/forge-plugin-skills-manager'] = v1;
  manifest.dependencies['@heluo/forge-plugin-experts'] = v1;
  manifest.dsh.profile.bundles.push('@heluo/forge-plugin-skills-manager', '@heluo/forge-plugin-experts');
  writeFileSync(fx.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const r2 = writeFoundationRelease(fx.root, { version: v2 });
  // 未提供同批扩展且未开启 retireUnmatchedExtensions 时，仍应报 EXTENSION_VERSION_MISMATCH。
  const blocked = await fx.run(r2, '--maintenance');
  assert.equal(blocked.code, 1);
  assert.equal(blocked.result.error.code, 'EXTENSION_VERSION_MISMATCH');

  // 打包新版 @heluo/forge-plugin-skills-manager（依赖 v2），而 @heluo/forge-plugin-experts 不在本次交付中。
  const skillsTgz = join(fx.root, `heluo-forge-plugin-skills-manager-${v2}.tgz`);
  const body = Buffer.from(JSON.stringify({
    name: '@heluo/forge-plugin-skills-manager',
    version: v2,
    peerDependencies: { '@heluo/forge-enterprise-bundle': v2 },
  }));
  const tarHeader = (name, size) => {
    const header = Buffer.alloc(512);
    header.write(name, 0, 'utf8');
    header.write('0000644\0', 100, 'ascii');
    header.write('0000000\0', 108, 'ascii');
    header.write('0000000\0', 116, 'ascii');
    header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
    header.write(`${'0'.repeat(11)}\0`, 136, 'ascii');
    header.write('        ', 148, 'ascii');
    header.write('0', 156, 'ascii');
    header.write('ustar\0', 257, 'ascii');
    header.write('00', 263, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
    return header;
  };
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  writeFileSync(skillsTgz, gzipSync(Buffer.concat([tarHeader('package/package.json', body.length), body, pad, Buffer.alloc(1024)])));
  fx.deliveries.set(skillsTgz, {
    manifest: {
      name: '@heluo/forge-plugin-skills-manager',
      version: v2,
      peerDependencies: { '@heluo/forge-enterprise-bundle': v2 },
    },
  });

  fx.useInstaller((input) => runInit({ ...input, extensions: [skillsTgz], retireUnmatchedExtensions: true }));
  const outcome = await fx.run(r2, '--maintenance');
  assert.equal(outcome.code, 0, JSON.stringify(outcome));
  const updated = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(updated.dsh.profile.bundles.includes('@heluo/forge-plugin-experts'), false, '遗留未匹配扩展应从 bundles 中停用');
  assert.equal(updated.dsh.profile.bundles.includes('@heluo/forge-plugin-skills-manager'), true, '同批扩展应保留选中并随底座升级');
});

// ── 网络区域（issue #776）────────────────────────────────────────────────────

const ZONE_DEV = 'http://devops.corp.example';
const ZONE_OFFICE = 'http://devopsbg.corp.example';
const ZONE_ENTRIES = { dev: ZONE_DEV, office: ZONE_OFFICE };

/** 员工包里带两个网络入口的统一配置文件；`mutate` 改写整个文件，`digest` 换掉摘要清单里它的那一行。 */
function writeNetworkZoneRules(packageRoot, { mutate, digest, sums = true } = {}) {
  const raw = {
    schema: 'heluo-enterprise-config/1',
    config: { iam: { authMode: 'confidential', issuer: 'https://iam.corp.example' } },
    install: { networkZones: { dev: ZONE_DEV, office: ZONE_OFFICE } },
  };
  if (mutate !== undefined) mutate(raw);
  const path = join(packageRoot, ENTERPRISE_CONFIG_FILE);
  writeFileSync(path, JSON.stringify(raw));
  if (sums) writeFileSync(join(packageRoot, 'SHA256SUMS'), `${digest ?? sha256File(path)}  ${ENTERPRISE_CONFIG_FILE}\n`);
  return path;
}

const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
const unresolved = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });

/** 两个入口各回什么：按 origin 给出状态码，或一个要抛出的错误；未给出的入口按连接被拒处理。 */
function zoneFetch({ [ZONE_DEV]: dev = refused, [ZONE_OFFICE]: office = refused } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const outcome = { [`${ZONE_DEV}/`]: dev, [`${ZONE_OFFICE}/`]: office }[url];
    if (outcome instanceof Error) throw outcome;
    return { status: outcome, body: { cancel: async () => {} } };
  };
  return { fetchImpl, calls };
}

test('network zone: rules count only when the package sums vouch for the file and each zone names a distinct origin', (t) => {
  const root = tempRoot(t);
  assert.equal(readNetworkZoneRules(root), null, '没有规则的包保持原有行为');
  assert.equal(readNetworkZoneRules(''), null);
  let sequence = 0;
  const withRules = (options) => {
    const directory = join(root, `rules-${sequence++}`);
    mkdirSync(directory, { recursive: true });
    writeNetworkZoneRules(directory, options);
    return directory;
  };
  const reason = (options) => readNetworkZoneRules(withRules(options)).reason;
  writeNetworkZoneRules(root);
  assert.deepEqual(readNetworkZoneRules(root), { entries: ZONE_ENTRIES });
  // 可信的文件里没有入口，就是没有规则：不判定，也不报无效。
  for (const without of [(raw) => { delete raw.install; }, (raw) => { delete raw.install.networkZones; }]) {
    assert.equal(readNetworkZoneRules(withRules({ mutate: without })), null);
  }

  assert.equal(reason({ digest: HEX('0') }), 'digest-mismatch');
  assert.equal(reason({ sums: false }), 'sums-missing');
  assert.equal(reason({ mutate: (raw) => { delete raw.install.networkZones.office; } }), 'invalid', '只有一个入口永远判不出来');
  assert.equal(reason({ mutate: (raw) => { raw.schema = 'heluo-enterprise-config/2'; } }), 'invalid');
  assert.equal(reason({ mutate: (raw) => { raw.install.networkZones.office = raw.install.networkZones.dev; } }), 'invalid', '两个区域同一个入口无法区分');
  assert.equal(reason({ mutate: (raw) => { raw.install.networkZones = { dev: ZONE_DEV, lab: ZONE_OFFICE }; } }), 'invalid', '未知的区域');
  assert.equal(reason({ mutate: (raw) => { raw.install.networkZones.lab = ZONE_OFFICE; } }), 'invalid', '多出的区域');
  assert.equal(reason({ mutate: (raw) => { raw.install.networkZones = [{ id: 'dev', dop: ZONE_DEV }, { id: 'office', dop: ZONE_OFFICE }]; } }), 'invalid', '旧侧车文件的形态');
  // 内嵌凭据的地址用拼接构造：扫描器会把 `scheme://user:pass@host` 字面量当凭据。
  const withCredentials = ['http://', ['svc-user', 'svc-pass'].join(':'), '@devops.corp.example'].join('');
  for (const dop of ['https://devops.corp.example/dop', withCredentials, 'ftp://devops.corp.example',
    'devops.corp.example', 'http://devops.corp.example?x=1', 'http://devops.corp.example/#a', 42]) {
    assert.equal(reason({ mutate: (raw) => { raw.install.networkZones.dev = dop; } }), 'invalid', String(dop));
  }

  // 摘要对得上的链接也不算：规则必须是包内的普通文件。
  const linked = join(root, 'linked');
  mkdirSync(linked, { recursive: true });
  const path = writeNetworkZoneRules(linked);
  const elsewhere = join(root, 'elsewhere.json');
  renameSync(path, elsewhere);
  symlinkSync(elsewhere, path);
  assert.equal(readNetworkZoneRules(linked).reason, 'not-regular-file');
});

test('network zone: exactly one entry answering any valid HTTP response names the zone, anything else stays undetermined', async () => {
  const office = await probeNetworkZones(ZONE_ENTRIES, zoneFetch({ [ZONE_DEV]: refused, [ZONE_OFFICE]: 200 }));
  assert.deepEqual(office, { zone: 'office', probes: { dev: 'tcp', office: 'http-200' } });
  assert.deepEqual(await probeNetworkZones(ZONE_ENTRIES, zoneFetch({ [ZONE_DEV]: 200, [ZONE_OFFICE]: unresolved })),
    { zone: 'dev', probes: { dev: 'http-200', office: 'dns' } });
  // 302 等重定向与 4xx/5xx 应答同样证明入口可达。
  for (const status of [204, 301, 302, 403, 404, 500, 503]) {
    assert.deepEqual(await probeNetworkZones(ZONE_ENTRIES, zoneFetch({ [ZONE_DEV]: refused, [ZONE_OFFICE]: status })),
      { zone: 'office', probes: { dev: 'tcp', office: `http-${status}` } });
  }
  // 两个都通或都不通时不猜：zone 为 null，公共契约不存在 unknown 状态。
  assert.deepEqual(await probeNetworkZones(ZONE_ENTRIES, zoneFetch({ [ZONE_DEV]: 200, [ZONE_OFFICE]: 200 })),
    { zone: null, probes: { dev: 'http-200', office: 'http-200' } });
  assert.deepEqual(await probeNetworkZones(ZONE_ENTRIES, zoneFetch({ [ZONE_DEV]: 302, [ZONE_OFFICE]: 503 })),
    { zone: null, probes: { dev: 'http-302', office: 'http-503' } });
  assert.deepEqual(await probeNetworkZones(ZONE_ENTRIES, zoneFetch()), { zone: null, probes: { dev: 'tcp', office: 'tcp' } });
  // 非合法状态码与意外异常都不算可达。
  assert.deepEqual(await probeNetworkZones(ZONE_ENTRIES, zoneFetch({ [ZONE_DEV]: 600 })), { zone: null, probes: { dev: 'http-invalid', office: 'tcp' } });
  assert.deepEqual(await probeNetworkZones(ZONE_ENTRIES, zoneFetch({ [ZONE_DEV]: new Error('boom') })), { zone: null, probes: { dev: 'error', office: 'tcp' } });

  // 两个入口并行探测，总时长不超过时限。
  const hanging = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const probes = [];
  const started = Date.now();
  const outcome = await probeNetworkZones(ZONE_ENTRIES, {
    fetchImpl: async (url, options) => { probes.push(url); return hanging(url, options); },
    timeoutMs: 40,
  });
  assert.deepEqual(outcome, { zone: null, probes: { dev: 'timeout', office: 'timeout' } });
  assert.deepEqual(probes.sort(), [`${ZONE_DEV}/`, `${ZONE_OFFICE}/`]);
  assert.ok(Date.now() - started < 1500, '两个入口并行等待同一个时限');
});

test('network zone: a record matching the rules is reused without probing, and changed rules probe again', async (t) => {
  const root = tempRoot(t);
  const profileDir = join(root, 'profiles', 'web');
  mkdirSync(profileDir, { recursive: true });
  const idle = zoneFetch();
  assert.equal(await planNetworkZone({ profileDir, packageRoot: root, fetchImpl: idle.fetchImpl }), null, '没有规则就没有探测');
  assert.deepEqual(idle.calls, []);

  writeNetworkZoneRules(root);
  const first = zoneFetch({ [ZONE_OFFICE]: 200 });
  assert.deepEqual(await planNetworkZone({ profileDir, packageRoot: root, fetchImpl: first.fetchImpl }),
    { zone: 'office', probes: { dev: 'tcp', office: 'http-200' }, entries: ZONE_ENTRIES });
  assert.equal(readNetworkZoneRecord(profileDir), null, '探测阶段不写记录');

  const recordPath = join(profileDir, NETWORK_ZONE_RECORD_FILE);
  const record = { schema: 1, zone: 'office', entries: ZONE_ENTRIES, detectedAt: '2026-12-08T00:00:00.000Z' };
  writeFileSync(recordPath, JSON.stringify(record));
  assert.deepEqual(readNetworkZoneRecord(profileDir), record);
  const again = zoneFetch({ [ZONE_OFFICE]: 200 });
  assert.deepEqual(await planNetworkZone({ profileDir, packageRoot: root, fetchImpl: again.fetchImpl }),
    { zone: 'office', entries: ZONE_ENTRIES, kept: true });
  assert.deepEqual(again.calls, [], '已有记录与规则一致时不再探测');

  // 换了包、入口变了：记录与规则不一致，重新探测。
  const moved = join(root, 'moved');
  mkdirSync(moved, { recursive: true });
  const next = { dev: ZONE_DEV, office: 'http://dopbg.corp.example' };
  writeNetworkZoneRules(moved, { mutate: (raw) => { raw.install.networkZones.office = next.office; } });
  const reprobeCalls = [];
  const reprobe = await planNetworkZone({
    profileDir, packageRoot: moved,
    fetchImpl: async (url) => {
      reprobeCalls.push(url);
      if (url.startsWith(next.office)) return { status: 200 };
      throw refused;
    },
  });
  assert.deepEqual(reprobe, { zone: 'office', probes: { dev: 'tcp', office: 'http-200' }, entries: next });
  assert.deepEqual(reprobeCalls.sort(), [`${ZONE_DEV}/`, `${next.office}/`]);

  // 记录内容不可信时当作没有记录。
  for (const raw of [
    { ...record, zone: 'lab' },
    { ...record, schema: 2 },
    { ...record, entries: { dev: ZONE_DEV, office: 'http://office.corp.example/dop' } },
    { ...record, entries: { dev: ZONE_DEV } },
    { ...record, detectedAt: 7 },
  ]) {
    writeFileSync(recordPath, JSON.stringify(raw));
    assert.equal(readNetworkZoneRecord(profileDir), null, JSON.stringify(raw));
  }
  writeFileSync(recordPath, '{not json');
  assert.equal(readNetworkZoneRecord(profileDir), null);
});

test('network zone: a failed install leaves no record even when an entry answers', async (t) => {
  const reachable = zoneFetch({ [ZONE_OFFICE]: 200 });
  const fx = foundationFixture(t, { pnpmVersion: '0.0.1', fetchImpl: reachable.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  writeNetworkZoneRules(fx.root);
  const failed = await fx.run(release);
  assert.equal(failed.result.error?.code, 'PNPM_VERSION_UNVERIFIED');
  assert.equal(existsSync(join(fx.profileDir, NETWORK_ZONE_RECORD_FILE)), false, '记录只在安装的成功路径上写');
});

test('network zone: the installer and the enterprise base declare the same record, and what the installer writes the base reads unchanged', async (t) => {
  assert.equal(BASE_NETWORK_ZONE_RECORD_FILE, NETWORK_ZONE_RECORD_FILE);
  assert.deepEqual([...BASE_NETWORK_ZONE_IDS], [...NETWORK_ZONE_IDS]);
  const office = zoneFetch({ [ZONE_OFFICE]: 200 });
  const fx = foundationFixture(t, { fetchImpl: office.fetchImpl });
  writeNetworkZoneRules(fx.root);
  assert.equal((await fx.run(writeFoundationRelease(fx.root))).code, 0);
  assert.deepEqual(parseNetworkZoneRecord(readFileSync(join(fx.profileDir, NETWORK_ZONE_RECORD_FILE), 'utf8')),
    { zone: 'office', source: 'install', entries: ZONE_ENTRIES, entry: ZONE_ENTRIES.office });
});

test('network zone: the same employee package selects IAM and desktop update addresses from the installed zone', async (t) => {
  const network = zoneFetch({ [ZONE_OFFICE]: 200 });
  const fx = foundationFixture(t, { fetchImpl: network.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  const dev = { managedModels: { baseURL: 'https://dev.corp.example/v1' }, gatewayConsoleUrl: 'https://dev.corp.example/keys' };
  const office = { managedModels: { baseURL: 'https://office.corp.example/v1' }, gatewayConsoleUrl: 'https://office.corp.example/keys' };
  const update = { dev: { feedUrl: 'https://dev-feed.corp.example' }, office: { feedUrl: 'https://office-feed.corp.example' } };
  writeNetworkZoneRules(fx.root, { mutate: raw => {
    raw.config.iam = { defaultProvider: 'enterprise', dev, office };
    raw.config.desktop = { update };
  } });
  const effective = () => readProfileIamConfig(fx.profileDir).config;
  const desktop = () => readUpdateConfig(fx.root, { readNetworkZoneRecord: () => readNetworkZoneRecord(fx.profileDir) });
  assert.equal((await fx.run(release)).code, 0);
  assert.deepEqual(effective(), { defaultProvider: 'enterprise', ...office });
  assert.equal((await desktop()).feedUrl, update.office.feedUrl);
  assert.equal((await fx.run(release, '--network-zone', 'dev')).code, 0);
  assert.deepEqual(effective(), { defaultProvider: 'enterprise', ...dev });
  assert.equal((await desktop()).feedUrl, update.dev.feedUrl);
  assert.equal(network.calls.length, 2, 'only the two initial zone probes run');
});

test('network zone: a package without rules behaves exactly as before', async (t) => {
  const network = zoneFetch();
  const fx = foundationFixture(t, { fetchImpl: network.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  const outcome = await fx.run(release);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(Object.hasOwn(outcome.result, 'networkZone'), false);
  assert.deepEqual(network.calls, []);
  assert.equal(existsSync(join(fx.profileDir, NETWORK_ZONE_RECORD_FILE)), false);
});

test('enterprise config: an untrusted unified configuration file stops the install before anything is written, dry-run included', async (t) => {
  const network = zoneFetch();
  const fx = foundationFixture(t, { fetchImpl: network.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  const cases = [
    [{ digest: HEX('0') }, 'digest-mismatch'],
    [{ sums: false }, 'sums-missing'],
    [{ mutate: (raw) => { raw.schema = 'heluo-enterprise-config/2'; } }, 'invalid'],
    [{ mutate: (raw) => { raw.config.iam = 'confidential'; } }, 'invalid'],
    [{ mutate: (raw) => { raw.config.network = { dev: ZONE_DEV }; } }, 'invalid'],
    [{ mutate: (raw) => { raw.install = []; } }, 'invalid'],
  ];
  for (const [index, [options, reason]] of cases.entries()) {
    // Each case starts from no sums file at all: the previous case's must not vouch for this file.
    rmSync(join(fx.root, 'SHA256SUMS'), { force: true });
    writeNetworkZoneRules(fx.root, options);
    for (const args of [[], ['--dry-run']]) {
      const outcome = await fx.run(release, ...args);
      assert.equal(outcome.code, 1, `case ${index} ${args}`);
      assert.equal(outcome.result.error?.code, 'ENTERPRISE_CONFIG_INVALID', `case ${index} ${args}`);
      // 回显说出文件名和原因，不带文件内容。
      assert.match(outcome.result.error?.message ?? '', new RegExp(`${ENTERPRISE_CONFIG_FILE}：${reason}`), `case ${index} ${args}`);
      assert.doesNotMatch(outcome.result.error?.message ?? '', /iam\.corp\.example/u);
    }
  }
  // 摘要对得上的链接也不算：它必须是包内的普通文件。
  const linked = join(fx.root, 'linked');
  mkdirSync(linked, { recursive: true });
  const path = writeNetworkZoneRules(linked);
  const elsewhere = join(fx.root, 'elsewhere.json');
  renameSync(path, elsewhere);
  symlinkSync(elsewhere, path);
  const viaLink = await fx.run(writeFoundationRelease(linked));
  assert.equal(viaLink.result.error?.code, 'ENTERPRISE_CONFIG_INVALID');
  assert.match(viaLink.result.error?.message ?? '', /not-regular-file/u);

  assert.deepEqual(network.calls, [], '不可信的文件不拿来探测');
  assert.equal(fx.packageCalls.length, 0, '文件不可信时不得安装任何插件');
  assert.equal(existsSync(join(fx.profileDir, NETWORK_ZONE_RECORD_FILE)), false);
  assert.equal(existsSync(join(fx.profileDir, PROFILE_ENTERPRISE_CONFIG_FILE)), false);
});

test('enterprise config: a successful install copies the file to the profile root byte for byte, and nothing else writes it', async (t) => {
  const office = zoneFetch({ [ZONE_OFFICE]: 200 });
  const fx = foundationFixture(t, { fetchImpl: office.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  writeNetworkZoneRules(fx.root);
  const source = readFileSync(join(fx.root, ENTERPRISE_CONFIG_FILE));
  const target = join(fx.profileDir, PROFILE_ENTERPRISE_CONFIG_FILE);
  const copied = `企业配置：已把统一配置文件复制到 profile 根目录（${PROFILE_ENTERPRISE_CONFIG_FILE}，0600）`;
  const announced = 'dry-run：安装完成后会把包内的统一配置文件复制到 profile 根目录';

  // 演练只预告，不写。
  const rehearsal = await fx.run(release, '--dry-run');
  assert.equal(rehearsal.code, 0, JSON.stringify(rehearsal.result));
  assert.ok(rehearsal.lines.includes(announced), JSON.stringify(rehearsal.lines));
  assert.equal(existsSync(target), false);

  // 失败的安装不写：profile 的配置只来自装成了的那个包。
  const failing = foundationFixture(t, { pnpmVersion: '0.0.1', fetchImpl: office.fetchImpl });
  writeNetworkZoneRules(failing.root);
  const failed = await failing.run(writeFoundationRelease(failing.root));
  assert.equal(failed.result.error?.code, 'PNPM_VERSION_UNVERIFIED');
  assert.equal(existsSync(join(failing.profileDir, PROFILE_ENTERPRISE_CONFIG_FILE)), false);

  const first = await fx.run(release);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.equal(first.result.status, 'installed');
  assert.ok(first.lines.includes(copied), JSON.stringify(first.lines));
  assert.deepEqual(readFileSync(target), source);
  if (process.platform !== 'win32') assert.equal(statSync(target).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(fx.profileDir).filter((name) => name.startsWith(PROFILE_ENTERPRISE_CONFIG_FILE)), [PROFILE_ENTERPRISE_CONFIG_FILE], '不留临时文件');

  // 已装好时重跑：包里的文件还是原样复制一遍，旧的那份被整体替换。
  writeFileSync(target, 'stale');
  const again = await fx.run(release);
  assert.equal(again.result.status, 'already-installed');
  assert.deepEqual(readFileSync(target), source);
  assert.ok(again.lines.includes(copied));

  // 换回不带该文件的包重装：演练不改动 profile，真安装清掉旧的那一份，运行期不会读到别的包的配置。
  rmSync(join(fx.root, ENTERPRISE_CONFIG_FILE), { force: true });
  const rehearsedWithout = await fx.run(release, '--dry-run');
  assert.equal(rehearsedWithout.code, 0, JSON.stringify(rehearsedWithout.result));
  assert.equal(existsSync(target), true, '演练不改动 profile');
  const without = await fx.run(release);
  assert.equal(without.code, 0, JSON.stringify(without.result));
  assert.equal(existsSync(target), false);
});

test('network zone: dry-run reports the verdict and the real install records it once', async (t) => {
  const office = zoneFetch({ [ZONE_DEV]: refused, [ZONE_OFFICE]: 200 });
  const fx = foundationFixture(t, { fetchImpl: office.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  writeNetworkZoneRules(fx.root);
  const recordPath = join(fx.profileDir, NETWORK_ZONE_RECORD_FILE);

  const rehearsal = await fx.run(release, '--dry-run');
  assert.equal(rehearsal.code, 0, JSON.stringify(rehearsal.result));
  assert.deepEqual(rehearsal.result.networkZone, { zone: 'office', recorded: false, probes: { dev: 'tcp', office: 'http-200' } });
  assert.ok(rehearsal.lines.includes('dry-run：网络区域判定为 office（dev=tcp，office=http-200），未写入记录'));
  assert.equal(existsSync(recordPath), false, '演练不写记录');

  const first = await fx.run(release);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.equal(first.result.status, 'installed');
  assert.deepEqual(first.result.networkZone, { zone: 'office', recorded: true, probes: { dev: 'tcp', office: 'http-200' } });
  const written = readFileSync(recordPath, 'utf8');
  assert.deepEqual(JSON.parse(written), { schema: 1, zone: 'office', entries: ZONE_ENTRIES, detectedAt: JSON.parse(written).detectedAt });
  assert.ok(first.lines.includes('网络区域：office（dev=tcp，office=http-200）'));
  if (process.platform !== 'win32') assert.equal(statSync(recordPath).mode & 0o777, 0o600);

  const probes = office.calls.length;
  const again = await fx.run(release);
  assert.equal(again.result.status, 'already-installed');
  assert.deepEqual(again.result.networkZone, { zone: 'office', recorded: true });
  assert.equal(office.calls.length, probes, '已有记录与规则一致时不重新探测');
  assert.equal(readFileSync(recordPath, 'utf8'), written);
  assert.ok(again.lines.includes('网络区域：office（沿用已有记录）'));
});

test('network zone: an undecidable verdict blocks before installing plugins and allows user fallback via --network-zone or prompt', async (t) => {
  const down = zoneFetch({ [ZONE_DEV]: unresolved, [ZONE_OFFICE]: refused });
  const fx = foundationFixture(t, { fetchImpl: down.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  writeNetworkZoneRules(fx.root);
  const blocked = await fx.run(release);
  assert.equal(blocked.code, 1);
  assert.equal(blocked.result.error?.code, 'NETWORK_ZONE_UNDETERMINED');
  assert.equal(blocked.result.error?.reason, 'dev=dns，office=tcp');
  assert.deepEqual(blocked.result.networkZone, { zone: null, probes: { dev: 'dns', office: 'tcp' } });
  assert.equal(existsSync(join(fx.profileDir, NETWORK_ZONE_RECORD_FILE)), false);
  assert.equal(fx.packageCalls.length, 0, '环境未确定前不得开始安装任何插件');

  // dry-run 仍只回报，不阻断。
  const rehearsal = await fx.run(release, '--dry-run');
  assert.equal(rehearsal.code, 0, JSON.stringify(rehearsal.result));
  assert.deepEqual(rehearsal.result.networkZone, { zone: null, recorded: false, probes: { dev: 'dns', office: 'tcp' } });

  // 交互回调返回 null/取消时同样阻断。
  fx.useInstaller((input) => runInit({ ...input, promptNetworkZone: async () => null }));
  const cancelled = await fx.run(release);
  assert.equal(cancelled.code, 1);
  assert.equal(cancelled.result.error?.code, 'NETWORK_ZONE_UNDETERMINED');

  // 交互回调选择 dev 后，完成安装并落盘记录。
  fx.useInstaller((input) => runInit({ ...input, promptNetworkZone: async () => 'dev' }));
  const prompted = await fx.run(release);
  fx.useInstaller(runInit);
  assert.equal(prompted.code, 0, JSON.stringify(prompted.result));
  assert.equal(prompted.result.status, 'installed');
  assert.deepEqual(prompted.result.networkZone, { zone: 'dev', recorded: true, selectedBy: 'user', probes: { dev: 'dns', office: 'tcp' } });
  assert.equal(readNetworkZoneRecord(fx.profileDir)?.zone, 'dev');

  // 显式 --network-zone office 可覆盖切换且不再探测。
  const callsBefore = down.calls.length;
  const switched = await fx.run(release, '--network-zone', 'office');
  assert.equal(switched.code, 0, JSON.stringify(switched.result));
  assert.equal(down.calls.length, callsBefore);
  assert.deepEqual(switched.result.networkZone, { zone: 'office', recorded: true, selectedBy: 'user' });
  assert.equal(readNetworkZoneRecord(fx.profileDir)?.zone, 'office');

  // 非法 --network-zone 取值直接报 BAD_ARGUMENT。
  const badArg = await fx.run(release, '--network-zone', 'lab');
  assert.equal(badArg.code, 1);
  assert.equal(badArg.result.error?.code, 'BAD_ARGUMENT');
});

test('network zone: invalid rules block the install, and a verdict that cannot be written is not reported as recorded', async (t) => {
  const network = zoneFetch();
  const broken = foundationFixture(t, { fetchImpl: network.fetchImpl });
  // 文件本身可信，两个区域却指向同一个入口：规则无效，判不出区域。
  writeNetworkZoneRules(broken.root, { mutate: (raw) => { raw.install.networkZones.office = raw.install.networkZones.dev; } });
  const releaseBroken = writeFoundationRelease(broken.root);
  const blocked = await broken.run(releaseBroken);
  assert.equal(blocked.code, 1);
  assert.equal(blocked.result.error?.code, 'NETWORK_ZONE_RULES_INVALID');
  assert.deepEqual(network.calls, [], '无效的规则不拿来探测');
  assert.equal(broken.packageCalls.length, 0, '规则无效时不得安装任何插件');

  // dry-run 对无效规则仅告警并回报。
  const dryBroken = await broken.run(releaseBroken, '--dry-run');
  assert.equal(dryBroken.code, 0, JSON.stringify(dryBroken.result));
  assert.deepEqual(dryBroken.result.networkZone, { zone: null, recorded: false, reason: 'invalid' });
  assert.ok(dryBroken.warnings.includes(`warn: ${ENTERPRISE_CONFIG_FILE} 不可用（invalid），已忽略网络区域判定。`));

  const office = zoneFetch({ [ZONE_OFFICE]: 200 });
  const fx = foundationFixture(t, { fetchImpl: office.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  assert.equal((await fx.run(release)).code, 0, '先在不带规则的情况下装好');
  // 记录位置被目录占住：写不进去时结论按未判定（zone null）回报，不让底座或用户以为已经落盘。
  mkdirSync(join(fx.profileDir, NETWORK_ZONE_RECORD_FILE));
  writeNetworkZoneRules(fx.root);
  const outcome = await fx.run(release);
  assert.equal(outcome.result.status, 'already-installed');
  assert.deepEqual(outcome.result.networkZone, { zone: null, recorded: false, probes: { dev: 'tcp', office: 'http-200' } });
  assert.ok(outcome.warnings.some((line) => line.startsWith('warn: 网络区域记录写入失败')));
  assert.deepEqual(readdirSync(fx.profileDir).filter((name) => name.startsWith(NETWORK_ZONE_RECORD_FILE)), [NETWORK_ZONE_RECORD_FILE], '失败时不留临时文件');
});

test('network zone: the installer leaves out packaged extensions whose declared zones exclude the verdict', async (t) => {
  // 与既有同批扩展夹具同形的 tar 构造：`package/package.json` 单成员，peer 依赖钉住当批底座。
  const extensionTgz = (fixture, baseVersion, name) => {
    const file = join(fixture.root, `${name.split('/').pop()}-${baseVersion}.tgz`);
    const body = Buffer.from(JSON.stringify({
      name, version: baseVersion,
      peerDependencies: { '@heluo/forge-enterprise-bundle': baseVersion },
    }));
    const header = Buffer.alloc(512);
    header.write('package/package.json', 0, 'utf8');
    header.write('0000644\0', 100, 'ascii');
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
    header.write(`${'0'.repeat(11)}\0`, 136, 'ascii');
    header.write('        ', 148, 'ascii');
    header.write('0', 156, 'ascii');
    header.write('ustar\0', 257, 'ascii');
    header.write('00', 263, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
    const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
    writeFileSync(file, gzipSync(Buffer.concat([header, body, pad, Buffer.alloc(1024)])));
    fixture.deliveries.set(file, {
      manifest: { name, version: baseVersion, peerDependencies: { '@heluo/forge-enterprise-bundle': baseVersion } },
    });
    return file;
  };

  const office = zoneFetch({ [ZONE_OFFICE]: 200 });
  const fx = foundationFixture(t, { fetchImpl: office.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  const officeOnly = extensionTgz(fx, release.manifest.version, '@heluo/forge-plugin-zone-office');
  const devOnly = extensionTgz(fx, release.manifest.version, '@heluo/forge-plugin-zone-dev');
  const dual = extensionTgz(fx, release.manifest.version, '@heluo/forge-plugin-zone-dual');
  // 员工包清单声明适用区域：office 扩展只跑办公网，dev 扩展只跑开发测试网，未声明双网通用。
  writeFileSync(join(fx.root, 'employee-manifest.json'), JSON.stringify({
    schema: 'heluo-employee-package/1',
    packages: [
      { role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: release.manifest.version },
      { name: '@heluo/forge-plugin-zone-office', networkZones: ['office'] },
      { name: '@heluo/forge-plugin-zone-dev', networkZones: ['dev'] },
      { name: '@heluo/forge-plugin-zone-dual' },
    ],
  }));
  writeNetworkZoneRules(fx.root);

  fx.useInstaller((input) => runInit({ ...input, extensions: [officeOnly, devOnly, dual] }));
  const outcome = await fx.run(release);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(readNetworkZoneRecord(fx.profileDir)?.zone, 'office');
  const bundles = JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dsh.profile.bundles;
  assert.equal(bundles.includes('@heluo/forge-plugin-zone-office'), true, '适用当前区域的扩展照常装入');
  assert.equal(bundles.includes('@heluo/forge-plugin-zone-dev'), false, '声明区域不含当前区域时不装入');
  assert.equal(bundles.includes('@heluo/forge-plugin-zone-dual'), true, '未声明的扩展双网通用');
  assert.ok(outcome.lines.every((line) => !line.includes('本次不安装')), '不适用即静默裁剪，不提示');

  // 没有判定规则的包：声明了区域的扩展一律不装入（fail-closed），未声明的照常。
  const silent = zoneFetch();
  const fx2 = foundationFixture(t, { fetchImpl: silent.fetchImpl });
  const release2 = writeFoundationRelease(fx2.root);
  const declared = extensionTgz(fx2, release2.manifest.version, '@heluo/forge-plugin-zone-office');
  writeFileSync(join(fx2.root, 'employee-manifest.json'), JSON.stringify({
    schema: 'heluo-employee-package/1',
    packages: [{ name: '@heluo/forge-plugin-zone-office', networkZones: ['office'] }],
  }));
  fx2.useInstaller((input) => runInit({ ...input, extensions: [declared] }));
  const outcome2 = await fx2.run(release2);
  assert.equal(outcome2.code, 0, JSON.stringify(outcome2.result));
  assert.equal(existsSync(join(fx2.profileDir, NETWORK_ZONE_RECORD_FILE)), false, '无规则不探测、不写记录');
  assert.deepEqual(silent.calls, []);
  const bundles2 = JSON.parse(readFileSync(fx2.manifestPath, 'utf8')).dsh.profile.bundles;
  assert.equal(bundles2.includes('@heluo/forge-plugin-zone-office'), false, '区域未判定时不装入声明了区域的扩展');
  assert.ok(outcome2.lines.every((line) => !line.includes('本次不安装')), '未判定裁剪同样不提示');
});

test('managed desktop Xiaoyuan follows the zone its row declares: left out where it does not run, like every other packaged extension', async (t) => {
  // 小原随包走自己的装配，适用与否仍是同一条规则（issue #993）。清单、判定入口与其它扩展在包里的位置相同。
  const row = { role: 'xiaoyuan', name: DESKTOP_XIAOYUAN, version: '0.2.0', networkZones: ['office'] };
  const manifestOf = (packages) => JSON.stringify({ schema: 'heluo-employee-package/1', packages: [{ role: 'enterprise', name: ENTRY_PACKAGE, version: '0.2.0' }, ...packages] });
  const prepared = (t, options) => {
    const fx = desktopXiaoyuanFixture(t, options);
    const packageDelivery = fx.delivery('0.2.0', 'a'.repeat(64));
    const packageRoot = dirname(packageDelivery.base.dir);
    writeNetworkZoneRules(packageRoot);
    return { fx, packageDelivery, manifestPath: join(packageRoot, 'employee-manifest.json') };
  };

  // 开发测试网的终端：这次交付按包里没有小原处理，不装、不选，也不提示。
  const dev = prepared(t);
  writeFileSync(dev.manifestPath, manifestOf([row]));
  const cut = await dev.fx.run(dev.packageDelivery, '--network-zone', 'dev');
  assert.equal(cut.code, 0, JSON.stringify(cut.result));
  assert.equal(cut.result.xiaoyuan, undefined, '没有小原可装配，结果里就没有它');
  assert.equal(dev.fx.readInstalled(DESKTOP_XIAOYUAN), null, '声明的区域不含当前网络时不装');
  assert.deepEqual(dev.fx.readProfile().dsh.profile.bundles, [ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
  assert.equal(readNetworkZoneRecord(dev.fx.profileDir)?.zone, 'dev');
  // 安装器提到这个插件时只说「小原AI助手」；「小原 Work」是应用名，另当别论。
  assert.deepEqual(cut.lines.filter((line) => line.includes('小原AI助手')), [], '不适用即静默裁剪，不提示');

  // 办公网的终端：照常安装。
  const office = prepared(t);
  writeFileSync(office.manifestPath, manifestOf([row]));
  const kept = await office.fx.run(office.packageDelivery, '--network-zone', 'office');
  assert.equal(kept.code, 0, JSON.stringify(kept.result));
  assert.deepEqual(kept.result.xiaoyuan, { status: 'installed', version: '0.2.0', enabled: false });
  assert.deepEqual(office.fx.readInstalled(DESKTOP_XIAOYUAN), office.packageDelivery.manifest);

  // 区域判定不出来：声明了区域的小原不装，安装按既有规则停下，什么都不写入。
  const silent = zoneFetch();
  const undecided = prepared(t, { fetchImpl: silent.fetchImpl });
  writeFileSync(undecided.manifestPath, manifestOf([row]));
  const blocked = await undecided.fx.run(undecided.packageDelivery);
  assert.equal(blocked.code, 1);
  assert.equal(blocked.result.error?.code, 'NETWORK_ZONE_UNDETERMINED');
  assert.equal(undecided.fx.packageCalls.length, 0, '环境未确定前不得开始安装任何插件');
  assert.equal(existsSync(join(undecided.fx.profileDir, NETWORK_ZONE_RECORD_FILE)), false);

  // 行没有声明区域：两个网络都装，与从前一致。
  const both = prepared(t);
  writeFileSync(both.manifestPath, manifestOf([{ ...row, networkZones: undefined }]));
  const unlimited = await both.fx.run(both.packageDelivery, '--network-zone', 'dev');
  assert.equal(unlimited.result.xiaoyuan?.status, 'installed', JSON.stringify(unlimited.result));

  // 已经装好并选中的小原不因新的区域声明被拿掉：裁剪只管这一次装不装，与其它扩展一致。
  const upgraded = prepared(t);
  assert.equal((await upgraded.fx.run(upgraded.packageDelivery, '--network-zone', 'dev')).result.xiaoyuan.status, 'installed');
  upgraded.fx.select();
  writeFileSync(upgraded.manifestPath, manifestOf([row]));
  const callsBefore = upgraded.fx.packageCalls.length;
  const again = await upgraded.fx.run(upgraded.packageDelivery, '--network-zone', 'dev');
  assert.equal(again.code, 0, JSON.stringify(again.result));
  assert.equal(again.result.xiaoyuan, undefined, '这次没有小原可装配');
  assert.equal(upgraded.fx.packageCalls.length, callsBefore, '不重装，也不动选择');
  assert.deepEqual(upgraded.fx.readProfile().dsh.profile.bundles, [DESKTOP_XIAOYUAN, ENTRY_PACKAGE, PLUGIN_MARKET_BUNDLE]);
});

test('a packaged extension marked disabled in the employee manifest is installed but not selected, stays so on reinstall, and is selected after the mark is removed', async (t) => {
  const version = '0.2.0';
  const name = '@heluo/forge-plugin-experts';
  const extensionTgz = (fx) => {
    const manifest = { name, version, peerDependencies: { [ENTRY_PACKAGE]: version } };
    const file = join(fx.root, `heluo-forge-plugin-experts-${version}.tgz`);
    writeFileSync(file, writeBundleTarball([{ path: 'package.json', body: JSON.stringify(manifest) }]));
    fx.deliveries.set(file, { manifest });
    return file;
  };
  const writeManifest = (fx, row) => writeFileSync(join(fx.root, 'employee-manifest.json'), JSON.stringify({
    schema: 'heluo-employee-package/1', packages: [{ name, ...row }],
  }));
  const profileOf = (fx) => JSON.parse(readFileSync(fx.manifestPath, 'utf8'));

  // Fresh install: the archive is installed as a dependency, but not selected in dsh.profile.bundles.
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const ext = extensionTgz(fx);
  writeManifest(fx, { disabled: true });
  fx.useInstaller((input) => runInit({ ...input, extensions: [ext] }));
  const first = await fx.run(release);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  const installed = profileOf(fx);
  assert.equal(Object.hasOwn(installed.dependencies, name), true, 'the disabled extension is still installed in the profile');
  assert.equal(installed.dsh.profile.bundles.includes(name), false, 'the disabled extension is not selected');
  assert.ok(first.lines.includes(`扩展：随包但未启用 ${name}`));
  const stagedExt = join(fx.home, '.dsh', 'enterprise-archives', release.metadata.tarball.sha256.slice(0, 12), 'experts-plugin', basename(ext));
  assert.ok(fx.packageCalls.some((args) => args[3] === 'add' && args.includes(stagedExt)), 'the extension archive was installed from the persistent archive');
  assert.equal(installed.dependencies[name], `file:${stagedExt}`, 'profile dependency does not point at the delivery directory');
  await fx.verify();

  // Reinstalling the same delivery does not add or select it again.
  const callsBefore = fx.packageCalls.length;
  const second = await fx.run(release);
  assert.equal(second.code, 0, JSON.stringify(second.result));
  assert.equal(fx.packageCalls.length, callsBefore, 'a same-version disabled extension needs no another dsh plugin add');
  assert.equal(profileOf(fx).dsh.profile.bundles.includes(name), false);
  assert.equal(Object.hasOwn(profileOf(fx).dependencies, name), true);

  // Removing the disabled mark selects the still-installed extension on the next delivery run.
  writeManifest(fx, {});
  const enabled = await fx.run(release);
  assert.equal(enabled.code, 0, JSON.stringify(enabled.result));
  assert.equal(profileOf(fx).dsh.profile.bundles.includes(name), true);
  assert.equal(Object.hasOwn(profileOf(fx).dependencies, name), true);
  await fx.verify();

  // An already selected same-version extension becomes unselected when a later delivery marks it disabled, without reinstalling.
  const existing = foundationFixture(t);
  const existingRelease = writeFoundationRelease(existing.root);
  const existingExt = extensionTgz(existing);
  existing.useInstaller((input) => runInit({ ...input, extensions: [existingExt] }));
  assert.equal((await existing.run(existingRelease)).code, 0);
  assert.equal(profileOf(existing).dsh.profile.bundles.includes(name), true, 'selected without a disabled mark');
  writeManifest(existing, { disabled: true });
  const existingCalls = existing.packageCalls.length;
  const disabledAgain = await existing.run(existingRelease);
  assert.equal(disabledAgain.code, 0, JSON.stringify(disabledAgain.result));
  assert.equal(existing.packageCalls.length, existingCalls, 'deselecting an existing same-version extension needs no dsh plugin add');
  assert.equal(profileOf(existing).dsh.profile.bundles.includes(name), false);
  assert.equal(Object.hasOwn(profileOf(existing).dependencies, name), true);
  assert.ok(disabledAgain.lines.includes(`扩展：随包但未启用 ${name}`));
  await existing.verify();

  // A disabled extension that does not apply to the installed network is still left out entirely.
  const officeOnly = foundationFixture(t, { fetchImpl: zoneFetch({ [ZONE_DEV]: 200 }).fetchImpl });
  const officeRelease = writeFoundationRelease(officeOnly.root);
  const officeExt = extensionTgz(officeOnly);
  writeNetworkZoneRules(officeOnly.root);
  writeFileSync(join(officeOnly.root, 'employee-manifest.json'), JSON.stringify({
    schema: 'heluo-employee-package/1', packages: [{ name, networkZones: ['office'], disabled: true }],
  }));
  officeOnly.useInstaller((input) => runInit({ ...input, extensions: [officeExt] }));
  const cut = await officeOnly.run(officeRelease);
  assert.equal(cut.code, 0, JSON.stringify(cut.result));
  assert.equal(Object.hasOwn(profileOf(officeOnly).dependencies, name), false, 'a disabled extension limited to another network is not installed');
  assert.equal(profileOf(officeOnly).dsh.profile.bundles.includes(name), false);
});

test('伴随包与研发套件在同一次 add 中安装，各写一份回执并通过安装后核验', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const declarations = [{ name: COMPANION, version: COMPANION_VERSION, required: true }];
  const suite = writeFoundationSuite(fx, fx.root, '0.2.0', { companions: declarations });
  const [delivered] = deliverCompanions(fx, suite, declarations);
  fx.dump(suiteFoundationDump());

  const staged = join(fx.home, '.dsh', 'enterprise-archives', suite.sha256.slice(0, 12), 'engineering-plugin', 'companions', delivered.tarball.name);
  const outcome = await fx.run(release, '--engineering', suite.dir);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.deepEqual(outcome.result.companions, [{
    name: COMPANION,
    version: COMPANION_VERSION,
    required: true,
    action: 'installed',
    recordFile: companionInstallRecordFile(COMPANION),
  }]);

  // 同一条 `dsh plugin add`：研发套件与伴随包一起进事务，没有第二次 add。
  // 安装后另有一次 `dsh plugin install` 重建套件成员的 link（不是 add）。
  const adds = fx.packageCalls.filter((args) => args[3] === 'add');
  assert.equal(adds.length, 1);
  assert.deepEqual(adds[0].slice(4), [release.tarballPath, suite.tarballPath, staged, '--offline', '--ignore-scripts']);

  // 两份回执：套件回执保持原状，伴随包回执复用同一 schema 字段。
  assert.equal(existsSync(join(fx.profileDir, ENGINEERING_INSTALL_RECORD_FILE)), true);
  const receipt = JSON.parse(readFileSync(join(fx.profileDir, companionInstallRecordFile(COMPANION)), 'utf8'));
  assert.equal(receipt.schema, 1);
  assert.equal(receipt.package, COMPANION);
  assert.equal(receipt.version, COMPANION_VERSION);
  assert.equal(receipt.tarballName, delivered.tarball.name);
  assert.equal(receipt.tarballSha256, delivered.tarball.sha256);

  // profile 同时记录依赖与 bundle 选择，安装后核验才能通过。
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(manifest.dependencies[COMPANION], `file:${staged}`);
  assert.equal(manifest.dsh.profile.bundles.includes(COMPANION), true);
  assert.equal(existsSync(join(fx.profileDir, 'node_modules', COMPANION, 'package.json')), true);
  await fx.verify();
});

test('伴随包版本冲突按 required 分流，--maintenance 原位升级并重写回执', async (t) => {
  const marketVersion = '0.3.4';
  const required = (required) => [{ name: COMPANION, version: COMPANION_VERSION, required }];

  // required:true：市场装好的旧版与交付版本不同 → 阻断，且不写 profile。
  const blocked = foundationFixture(t);
  const blockedRelease = writeFoundationRelease(blocked.root);
  const blockedSuite = writeFoundationSuite(blocked, blocked.root, '0.2.0', { companions: required(true) });
  deliverCompanions(blocked, blockedSuite, required(true));
  seedMarketCompanion(blocked, { version: marketVersion });
  blocked.dump(suiteFoundationDump());
  const beforeManifest = readFileSync(blocked.manifestPath);
  const refused = await blocked.run(blockedRelease, '--engineering', blockedSuite.dir);
  assert.equal(refused.result.error?.code, 'COMPANION_VERSION_CONFLICT');
  assert.deepEqual(blocked.packageCalls, []);
  assert.deepEqual(readFileSync(blocked.manifestPath), beforeManifest);
  assert.equal(existsSync(join(blocked.profileDir, companionInstallRecordFile(COMPANION))), false);

  // required:false：同样输入只报告并保留已安装版本，套件照常安装。
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const optional = required(false);
  const optionalSuite = writeFoundationSuite(fx, fx.root, '0.2.0', { companions: optional });
  deliverCompanions(fx, optionalSuite, optional);
  seedMarketCompanion(fx, { version: marketVersion });
  fx.dump(suiteFoundationDump());
  const retained = await fx.run(release, '--engineering', optionalSuite.dir);
  assert.equal(retained.code, 0, JSON.stringify(retained.result));
  assert.equal(retained.result.companions[0].action, 'retained-version-mismatch');
  assert.match(retained.lines.join('\n'), new RegExp(`保留已安装版本 ${marketVersion.replaceAll('.', '\\.')}`, 'u'));
  const adds = fx.packageCalls.filter((args) => args[3] === 'add');
  assert.equal(adds.length, 1, 'only the suite is added; the retained companion is untouched');
  assert.equal(adds[0].slice(4).some((path) => path.includes('/companions/')), false);
  assert.match(JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dependencies[COMPANION], /^file:.*market/u);
  assert.equal(existsSync(join(fx.profileDir, companionInstallRecordFile(COMPANION))), false);

  // 受管安装的旧版 + --maintenance：底座、套件与伴随包在同一事务里升到交付版本，
  // 伴随包回执被重写成新制品；旧回执在升级前提供回滚证据。
  const managed = foundationFixture(t);
  const oldRelease = writeFoundationRelease(managed.root);
  const oldSuite = writeFoundationSuite(managed, managed.root, '0.2.0', { companions: [{ name: COMPANION, version: marketVersion, required: false }] });
  deliverCompanions(managed, oldSuite, [{ name: COMPANION, version: marketVersion, required: false }]);
  managed.dump(suiteFoundationDump());
  assert.equal((await managed.run(oldRelease, '--engineering', oldSuite.dir)).code, 0);
  const oldReceipt = JSON.parse(readFileSync(join(managed.profileDir, companionInstallRecordFile(COMPANION)), 'utf8'));
  assert.equal(oldReceipt.version, marketVersion);

  // 维护升级后的底座版本变为 0.2.1，扩展门禁的依赖也要跟着换。
  managed.dump(suiteFoundationDump('0.2.1'));
  const nextRelease = writeFoundationRelease(join(managed.root, 'next'), { version: '0.2.1' });
  const nextSuite = writeFoundationSuite(managed, join(managed.root, 'next-suite'), '0.2.1', { companions: optional });
  const [delivered] = deliverCompanions(managed, nextSuite, optional);
  const upgrade = await managed.run(nextRelease, '--engineering', nextSuite.dir, '--maintenance');
  assert.equal(upgrade.code, 0, JSON.stringify(upgrade.result));
  assert.equal(upgrade.result.companions[0].action, 'upgraded');
  const staged = join(managed.home, '.dsh', 'enterprise-archives', nextSuite.sha256.slice(0, 12), 'engineering-plugin', 'companions', delivered.tarball.name);
  assert.deepEqual(managed.packageCalls.filter((args) => args[3] === 'add').at(-1).slice(4), [nextRelease.tarballPath, nextSuite.tarballPath, staged, '--offline', '--ignore-scripts']);
  const receipt = JSON.parse(readFileSync(join(managed.profileDir, companionInstallRecordFile(COMPANION)), 'utf8'));
  assert.equal(receipt.schema, 1);
  assert.equal(receipt.version, COMPANION_VERSION);
  assert.equal(receipt.tarballName, delivered.tarball.name);
  assert.equal(receipt.tarballSha256, delivered.tarball.sha256);
  assert.equal(JSON.parse(readFileSync(managed.manifestPath, 'utf8')).dependencies[COMPANION], `file:${staged}`);
  await managed.verify();
});

test('dry-run 列出将安装的伴随包，但不暂存、不写 profile', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const declarations = [{ name: COMPANION, version: COMPANION_VERSION, required: false }];
  const suite = writeFoundationSuite(fx, fx.root, '0.2.0', { companions: declarations });
  deliverCompanions(fx, suite, declarations);
  const before = readFileSync(fx.manifestPath);

  const preview = await fx.run(release, '--engineering', suite.dir, '--dry-run');
  assert.equal(preview.code, 0, JSON.stringify(preview.result));
  assert.equal(preview.result.status, 'dry-run');
  assert.deepEqual(preview.result.companions, [{
    name: COMPANION,
    version: COMPANION_VERSION,
    required: false,
    action: 'installed',
    recordFile: companionInstallRecordFile(COMPANION),
  }]);
  assert.match(preview.lines.join('\n'), new RegExp(`伴随包：${COMPANION} ${COMPANION_VERSION.replaceAll('.', '\\.')}`, 'u'));
  assert.deepEqual(fx.packageCalls, []);
  assert.deepEqual(readFileSync(fx.manifestPath), before);
  assert.equal(existsSync(join(fx.profileDir, companionInstallRecordFile(COMPANION))), false);
  assert.equal(existsSync(join(fx.home, '.dsh', 'enterprise-archives')), false);
});

test('可选伴随包未随交付时仍装研发套件，只给出警告', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const declarations = [{ name: COMPANION, version: COMPANION_VERSION, required: false }];
  const suite = writeFoundationSuite(fx, fx.root, '0.2.0', { companions: declarations });
  fx.dump(suiteFoundationDump());

  const outcome = await fx.run(release, '--engineering', suite.dir);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.deepEqual(outcome.result.companions, []);
  assert.equal(outcome.warnings.some((line) => /companions\.json/.test(line) && /非必需/u.test(line)), true);
  const adds = fx.packageCalls.filter((call) => call[3] === 'add');
  assert.deepEqual(adds.map((call) => call[0]), ['plugin']);
  const added = adds[0].slice(adds[0].indexOf('add') + 1);
  assert.equal(added.includes(suite.tarballPath), true, 'the suite rides the same add');
  assert.equal(added.some((path) => path.includes('/companions/')), false, 'no companion tarball is added');
  assert.equal(existsSync(join(fx.profileDir, companionInstallRecordFile(COMPANION))), false);
});

test('声明为必需的伴随包缺失交付清单时，安装停止且不动 profile', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const declarations = [{ name: COMPANION, version: COMPANION_VERSION, required: true }];
  const suite = writeFoundationSuite(fx, fx.root, '0.2.0', { companions: declarations });
  fx.dump(suiteFoundationDump());
  const before = readFileSync(fx.manifestPath);

  const outcome = await fx.run(release, '--engineering', suite.dir);
  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error?.code, 'COMPANION_MANIFEST_MISSING');
  assert.match(outcome.result.error.message, new RegExp(COMPANION, 'u'));
  assert.deepEqual(fx.packageCalls, []);
  assert.deepEqual(readFileSync(fx.manifestPath), before);
  assert.equal(existsSync(join(fx.home, '.dsh', 'enterprise-archives')), false);
});


test('伴随包：底座单装交付保留已装伴随包，不再拒装', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const declarations = [{ name: COMPANION, version: COMPANION_VERSION, required: false }];
  const suite = writeFoundationSuite(fx, fx.root, '0.2.0', { companions: declarations });
  deliverCompanions(fx, suite, declarations);
  fx.dump(suiteFoundationDump());
  assert.equal((await fx.run(release, '--engineering', suite.dir)).code, 0);

  // 下一批企业资产不带研发套件：清单必为空，但不能据此认定伴随包被删除。
  // 套件仍在 profile 里启用，宿主给的有效配置不变。
  fx.dump(suiteFoundationDump());
  const outcome = await fx.run(release);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(manifest.dsh.profile.bundles.includes(COMPANION), true);
  assert.equal(existsSync(join(fx.profileDir, companionInstallRecordFile(COMPANION))), true);
});

test('伴随包：保留已卸载的研发套件时不写、不选、不核验伴随包', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const declarations = [{ name: COMPANION, version: COMPANION_VERSION, required: false }];
  const suite = writeFoundationSuite(fx, fx.root, '0.2.0', { companions: declarations });
  deliverCompanions(fx, suite, declarations);
  fx.dump(suiteFoundationDump());
  assert.equal((await fx.run(release, '--engineering', suite.dir)).code, 0);

  // 用户按宿主原生命令卸掉研发套件：依赖、选择与目录都没了，只留套件回执。
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  delete manifest.dependencies[ENGINEERING_PACKAGE];
  manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter((name) => name !== ENGINEERING_PACKAGE);
  writeFileSync(fx.manifestPath, JSON.stringify(manifest));
  rmSync(join(fx.profileDir, 'node_modules', ...ENGINEERING_PACKAGE.split('/')), { recursive: true, force: true });

  fx.dump(foundationDump());
  const outcome = await fx.run(release, '--engineering', suite.dir, '--preserve-engineering-state');
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.engineering.status, 'preserved-uninstalled');
  assert.deepEqual(outcome.result.companions.map(({ action }) => action), ['skipped']);
  assert.equal(existsSync(join(fx.profileDir, companionInstallRecordFile(COMPANION))), true);
});

test('伴随包：用户停用的伴随包不阻断重跑，升级后仍保持停用', async (t) => {
  const fx = foundationFixture(t);
  const old = writeFoundationRelease(join(fx.root, 'old'));
  const newer = writeFoundationRelease(join(fx.root, 'new'), { version: '0.2.1' });
  const before = [{ name: COMPANION, version: COMPANION_VERSION, required: false }];
  const after = [{ name: COMPANION, version: '0.3.6', required: false }];
  const oldSuite = writeFoundationSuite(fx, join(fx.root, 'old'), '0.2.0', { companions: before });
  deliverCompanions(fx, oldSuite, before);
  const newSuite = writeFoundationSuite(fx, join(fx.root, 'new'), '0.2.1', { companions: after });
  deliverCompanions(fx, newSuite, after);
  fx.dump(suiteFoundationDump());
  assert.equal((await fx.run(old, '--engineering', oldSuite.dir)).code, 0);

  const profile = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  profile.dsh.profile.bundles = profile.dsh.profile.bundles.filter((name) => name !== COMPANION);
  writeFileSync(fx.manifestPath, JSON.stringify(profile));

  const repeated = await fx.run(old, '--engineering', oldSuite.dir, '--preserve-engineering-state');
  assert.equal(repeated.code, 0, JSON.stringify(repeated.result));
  assert.equal(repeated.result.companions[0].action, 'retained');

  fx.dump(suiteFoundationDump('0.2.1'));
  const upgraded = await fx.run(newer, '--maintenance', '--engineering', newSuite.dir, '--preserve-engineering-state');
  assert.equal(upgraded.code, 0, JSON.stringify(upgraded.result));
  assert.equal(upgraded.result.companions[0].action, 'upgraded');
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(manifest.dsh.profile.bundles.includes(COMPANION), false, 'disabled stays disabled');
  assert.equal(JSON.parse(readFileSync(join(fx.profileDir, 'node_modules', COMPANION, 'package.json'), 'utf8')).version, '0.3.6');
  assert.equal(JSON.parse(readFileSync(join(fx.profileDir, companionInstallRecordFile(COMPANION)), 'utf8')).version, '0.3.6');
});

test('伴随包：required 冲突的提示指向卸载重装，不再指向 --maintenance', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const declarations = [{ name: COMPANION, version: COMPANION_VERSION, required: true }];
  const suite = writeFoundationSuite(fx, fx.root, '0.2.0', { companions: declarations });
  deliverCompanions(fx, suite, declarations);
  seedMarketCompanion(fx, { version: '0.3.4' });
  fx.dump(suiteFoundationDump());

  const refused = await fx.run(release, '--engineering', suite.dir);
  assert.equal(refused.result.error?.code, 'COMPANION_VERSION_CONFLICT');
  // 不能用 /remove/u：`--maintenance` 里同样含 remove 子串。
  assert.match(refused.result.error.next, / remove /u);
  assert.doesNotMatch(refused.result.error.next, /--maintenance/u);

  // 非受管安装不因 --maintenance 变得可回滚：提示不该把用户引向这条死路。
  const stillRefused = await fx.run(release, '--engineering', suite.dir, '--maintenance');
  assert.equal(stillRefused.result.error?.code, 'ROLLBACK_UNAVAILABLE');
});

test('伴随包：底座与套件升级时，停用的同版伴随包不参与核验', async (t) => {
  const fx = foundationFixture(t);
  const old = writeFoundationRelease(join(fx.root, 'old'));
  const newer = writeFoundationRelease(join(fx.root, 'new'), { version: '0.2.1' });
  const declarations = [{ name: COMPANION, version: COMPANION_VERSION, required: false }];
  const oldSuite = writeFoundationSuite(fx, join(fx.root, 'old'), '0.2.0', { companions: declarations });
  deliverCompanions(fx, oldSuite, declarations);
  const newSuite = writeFoundationSuite(fx, join(fx.root, 'new'), '0.2.1', { companions: declarations });
  deliverCompanions(fx, newSuite, declarations);
  fx.dump(suiteFoundationDump());
  assert.equal((await fx.run(old, '--engineering', oldSuite.dir)).code, 0);

  const profile = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  profile.dsh.profile.bundles = profile.dsh.profile.bundles.filter((name) => name !== COMPANION);
  writeFileSync(fx.manifestPath, JSON.stringify(profile));

  fx.dump(suiteFoundationDump('0.2.1'));
  const upgraded = await fx.run(newer, '--maintenance', '--engineering', newSuite.dir, '--preserve-engineering-state');
  assert.equal(upgraded.code, 0, JSON.stringify(upgraded.result));
  assert.equal(JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dsh.profile.bundles.includes(COMPANION), false);
});

test('preflightDesktopDelivery skips full tarball hash while full readPrivateRelease and readEngineeringBundle still verify digests and anti-smuggling', (t) => {
  const root = tempRoot(t);
  const release = writeRelease(root, { version: '0.1.0' });
  // Corrupt tarball bytes without changing byte length: preflightDesktopDelivery only checks size + secret writability,
  // while readPrivateRelease (and readEngineeringBundle / companionDeliveryOf) catches corrupted digests.
  const original = readFileSync(release.tarballPath);
  const corrupted = Buffer.from(original);
  corrupted[corrupted.length - 1] ^= 0xff;
  writeFileSync(release.tarballPath, corrupted);
  assert.doesNotThrow(() => preflightDesktopDelivery(release.dir));
  assert.throws(() => readPrivateRelease(release.dir), { code: 'SIDECAR_DIGEST_MISMATCH' });
});

test('repairCli honors expectedTarballSha256 when provided and rejects mismatched digest with IAM_CLI_TARGET_INCOMPATIBLE', async (t) => {
  const assetsRoot = tempRoot(t);
  const enterpriseDir = join(assetsRoot, 'enterprise-plugin');
  const release = writeFoundationRelease(assetsRoot);
  // writeFoundationRelease puts sidecar+tgz under assetsRoot/release; copy into enterprise-plugin
  const relDir = release.dir;
  const targetDir = enterpriseDir;
  mkdirSync(targetDir, { recursive: true });
  for (const name of readdirSync(relDir)) {
    copyFileSync(join(relDir, name), join(targetDir, name));
  }
  const fx = foundationFixture(t);
  writeFileSync(join(fx.profileDir, '.heluo-enterprise-install.json'), JSON.stringify({
    schema: 1,
    package: ENTRY_PACKAGE,
    version: release.version,
    tarballSha256: release.sha256,
    installedTreeSha256: HEX('a'),
  }));
  await assert.rejects(
    repairCli({
      assetsRoot,
      node: process.execPath,
      session: 'desktop',
      profileDir: fx.profileDir,
      expectedTarballSha256: HEX('b'),
    }),
    (error) => error?.code === 'IAM_CLI_TARGET_INCOMPATIBLE',
  );
  // Valid expectedTarballSha256 passes the release digest check cleanly before loading cli tools.
  await assert.rejects(
    repairCli({
      assetsRoot,
      node: process.execPath,
      session: 'desktop',
      profileDir: fx.profileDir,
      expectedTarballSha256: release.sha256,
    }),
    (error) => error?.code === 'IAM_CLI_TARGET_INCOMPATIBLE',
    'still fails closed when profile installation or cli-registration helper is absent',
  );
});

test('planNetworkZone and resolveNetworkZone reuse preloaded enterpriseConfig equivalently', async (t) => {
  const root = tempRoot(t);
  const profileDir = join(root, 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  writeNetworkZoneRules(root);
  const fetchImpl = zoneFetch({ [ZONE_OFFICE]: 200 }).fetchImpl;
  const fromDisk = await planNetworkZone({ profileDir, packageRoot: root, fetchImpl });
  const preloaded = {
    value: { install: { networkZones: ZONE_ENTRIES } },
    bytes: Buffer.from(JSON.stringify({ schema: 'heluo-enterprise-config/1', install: { networkZones: ZONE_ENTRIES } })),
  };
  assert.deepEqual(readNetworkZoneRules(join(root, 'nonexistent'), preloaded), { entries: ZONE_ENTRIES });
  const fromPreloaded = await resolveNetworkZone({ profileDir, packageRoot: join(root, 'nonexistent'), fetchImpl, enterpriseConfig: preloaded });
  assert.deepEqual(fromPreloaded, fromDisk);
});

test('toolchain: reconcileCliToolchain is a zero-network retired no-op honoring skipped and AbortSignal', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, join(fx.root, 'defer-suite'));
  fx.dump(suiteFoundationDump('0.2.0'));

  const installed = await fx.run(release, '--engineering', suite.dir);
  assert.equal(installed.code, 0, JSON.stringify(installed.result));
  assert.deepEqual(installed.result.toolchain, { status: 'retired', reason: 'managed-by-runtime-deps', packages: [] });

  let execInvoked = false;
  const neverExec = async () => {
    execInvoked = true;
    throw new Error('reconcileCliToolchain must not spawn external processes');
  };

  const reconciled = await reconcileCliToolchain({
    profile: 'heluo-desktop',
    env: fx.env,
    home: fx.home,
    exec: neverExec,
    toolExec: neverExec,
  });
  assert.equal(reconciled.code, 0);
  assert.equal(reconciled.result.ok, true);
  assert.deepEqual(reconciled.result.toolchain, { status: 'retired', reason: 'managed-by-runtime-deps', packages: [] });
  assert.equal(execInvoked, false);
  assert.equal(existsSync(join(fx.profileDir, '.heluo-cli-toolchain.json')), false);

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    reconcileCliToolchain({ profile: 'heluo-desktop', env: fx.env, home: fx.home, signal: preAborted.signal }),
    (error) => error?.code === 'ABORT_ERR',
  );

  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  delete manifest.dependencies[ENGINEERING_PACKAGE];
  writeFileSync(fx.manifestPath, JSON.stringify(manifest));
  const skipped = await reconcileCliToolchain({ profile: 'heluo-desktop', env: fx.env, home: fx.home, exec: neverExec });
  assert.equal(skipped.code, 0);
  assert.deepEqual(skipped.result.toolchain, { status: 'skipped' });
  assert.equal(execInvoked, false);
});

test('fresh profile reuses createProfile dump-config output and passes runtimePatch to verify', async (t) => {
  const root = tempRoot(t);
  const home = join(root, 'home');
  const dshHome = join(home, '.dsh');
  const env = { HOME: home, DSH_HOME: dshHome };
  const release = writeFoundationRelease(root);
  const patchPath = join(root, 'foundation-web.patch.yml');
  writeFileSync(patchPath, 'plugins:\n  deepseek-account:\n    disabled: true\n');
  const dshPath = join(root, process.platform === 'win32' ? 'dsh-fresh.cmd' : 'dsh-fresh');
  writeFileSync(dshPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const dumps = [];
  const webDump = '- id: web\n  name: "@dsh/web"\n';
  const webPatchRows = [
    ['webserver', '@deepseek-ai/dsh-host-webserver'], ['web-runtime', '@deepseek-ai/dsh-web-app'],
  ].flatMap(([id, name]) => [`- id: ${id}`, `  name: '${name}'`, '  inject:', '    webStartup: true', '    forgeEnterpriseBase: true', '']).join('\n');
  const freshExec = (rejectInstall = false) => async (bin, args) => {
    if (args[0] === '--version') return { code: 0, stdout: `${DEFAULT_HOST_VERSION}\n`, stderr: '' };
    if (args[0] === 'plugin' && args[3] === '--version') return { code: 0, stdout: '11.28.5\n', stderr: '' };
    if (args.includes('--dump-config')) {
      dumps.push(args);
      if (args.includes('web')) {
        const profileDir = join(dshHome, 'profiles', 'heluo-desktop');
        if (!existsSync(join(profileDir, 'package.json'))) {
          mkdirSync(profileDir, { recursive: true });
          writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'heluo-desktop', dependencies: {}, dsh: { profile: { bundles: [] } } }));
        }
        return { code: 0, stdout: webDump, stderr: '' };
      }
      return { code: 0, stdout: foundationDump() + (args.includes('--patch') ? webPatchRows : ''), stderr: '' };
    }
    if (args[0] === 'plugin' && args[3] === 'add') {
      if (rejectInstall) return { code: 1, stdout: '', stderr: 'simulated failure' };
      const profileDir = join(dshHome, 'profiles', 'heluo-desktop');
      const manifestPath = join(profileDir, 'package.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      for (const p of args.slice(4).filter((arg) => !arg.startsWith('--'))) {
        if (p === release.tarballPath) {
          manifest.dependencies[ENTRY_PACKAGE] = `file:${p}`;
          manifest.dsh.profile.bundles.push(ENTRY_PACKAGE);
          const dir = join(profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'));
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, 'package.json'), JSON.stringify(release.manifest));
        }
      }
      writeFileSync(manifestPath, JSON.stringify(manifest));
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  const ok = await runInit({
    runtimePatch: patchPath,
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host', '--json'],
    env,
    home,
    exec: freshExec(false),
  });
  assert.equal(ok.code, 0, JSON.stringify(ok.result));
  // 1x createProfile (--profile heluo-desktop --from web --dump-config) + 1x post-install verify (--dump-config --patch ...),
  // NO redundant pre-install dump.
  assert.equal(dumps.length, 2);
  assert.deepEqual(dumps[1], ['--profile', 'heluo-desktop', '--patch', patchPath, '--dump-config']);
  assert.equal(ok.result.verified.webGate, true);
  assert.equal(ok.result.credentialStoreUsesDefaults, true);

  // Verify rollback on a fresh profile still compares against initial dump from createProfile.
  const rbRoot = tempRoot(t);
  const rbHome = join(rbRoot, 'home');
  const rbDshHome = join(rbHome, '.dsh');
  const rbEnv = { HOME: rbHome, DSH_HOME: rbDshHome };
  const rbDumps = [];
  const rbFail = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host', '--json'],
    env: rbEnv,
    home: rbHome,
    exec: async (bin, args) => {
      if (args[0] === '--version') return { code: 0, stdout: `${DEFAULT_HOST_VERSION}\n`, stderr: '' };
      if (args[0] === 'plugin' && args[3] === '--version') return { code: 0, stdout: '11.28.5\n', stderr: '' };
      if (args.includes('--dump-config')) {
        rbDumps.push(args);
        const profileDir = join(rbDshHome, 'profiles', 'heluo-desktop');
        if (!existsSync(join(profileDir, 'package.json'))) {
          mkdirSync(profileDir, { recursive: true });
          writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ name: 'heluo-desktop', dependencies: {}, dsh: { profile: { bundles: [] } } }));
        }
        return { code: 0, stdout: webDump, stderr: '' };
      }
      if (args[0] === 'plugin' && args[3] === 'add') return { code: 1, stdout: '', stderr: 'simulated failure' };
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(rbFail.code, 1);
  assert.equal(rbFail.result.rollback.status, 'restored');
  assert.equal(rbDumps.length, 2, '1 createProfile + 1 rollback verification dump');

  // Legacy install rejects runtimePatch with BAD_ARGUMENT.
  const legacyRelease = writeRelease(root, { directory: 'legacy-release' });
  const legacyFail = await runInit({
    runtimePatch: patchPath,
    argv: ['--release', legacyRelease.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host', '--json'],
    env: rbEnv,
    home: rbHome,
    exec: freshExec(false),
  });
  assert.equal(legacyFail.code, 1);
  assert.equal(legacyFail.result.error.code, 'BAD_ARGUMENT');
});

test('network zone: 任一侧先返回 HTTP 响应后按 ambiguityGraceMs 短路，双通仍在窗口内保持未决', async () => {
  // 一侧 200、另一侧卡死时，约 ambiguityGraceMs 即完成，不等满 timeoutMs。
  const started = Date.now();
  const fast = await probeNetworkZones(ZONE_ENTRIES, {
    timeoutMs: 2_500,
    ambiguityGraceMs: 40,
    fetchImpl: async (url, { signal }) => {
      if (url === `${ZONE_OFFICE}/`) return new Response(null, { status: 200 });
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  assert.deepEqual(fast, { zone: 'office', probes: { dev: 'timeout', office: 'http-200' } });
  assert.ok(Date.now() - started < 1_000, 'should short-circuit via ambiguityGraceMs');

  // 302 同样触发短路，不等到满 timeoutMs。
  const redirectStarted = Date.now();
  const fastRedirect = await probeNetworkZones(ZONE_ENTRIES, {
    timeoutMs: 2_500,
    ambiguityGraceMs: 40,
    fetchImpl: async (url, { signal }) => {
      if (url === `${ZONE_OFFICE}/`) return new Response(null, { status: 302, headers: { location: '/login' } });
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  assert.deepEqual(fastRedirect, { zone: 'office', probes: { dev: 'timeout', office: 'http-302' } });
  assert.ok(Date.now() - redirectStarted < 1_000, '302 should short-circuit via ambiguityGraceMs');

  // 另一侧在 ambiguityGraceMs 内返回响应（即使状态码不同）时仍判未决（zone: null）。
  const both = await probeNetworkZones(ZONE_ENTRIES, {
    timeoutMs: 2_500,
    ambiguityGraceMs: 120,
    fetchImpl: async (url) => {
      if (url === `${ZONE_DEV}/`) {
        await new Promise((r) => setTimeout(r, 20));
        return new Response(null, { status: 302 });
      }
      return new Response(null, { status: 200 });
    },
  });
  assert.deepEqual(both, { zone: null, probes: { dev: 'http-302', office: 'http-200' } });
});

test('runInit：onProgress 按安装阶段依次报告且回调异常不阻断安装', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const phases = [];
  const originalInstaller = runInit;
  fx.useInstaller((input) => originalInstaller({
    ...input,
    onProgress: (phase) => {
      phases.push(phase);
      if (phase === 'install') throw new Error('UI callback failure must be swallowed');
    },
  }));

  const result = await fx.run(release);
  assert.equal(result.code, 0, JSON.stringify(result.result));
  assert.deepEqual(phases, ['host', 'network', 'install', 'verify', 'provision']);
});

function foundationDumpWithEgm(dump, version = '0.2.0') {
  return dump.replace(/\n$/u, '\n') + [
    '- id: heluo-egm-gate',
    '  name: cordis:group',
    '  group: true',
    '  inject:',
    '    forgeEnterpriseBase: true',
    `    forgeEnterpriseBase@${version}: true`,
    '  config:',
    '    - id: heluo-egm-skills',
    "      name: '@heluo/forge-plugin-egm'",
    '',
  ].join('\n');
}

function foundationDumpWithPptReport(dump, version = '0.2.0') {
  return dump.replace(/\n$/u, '\n') + [
    '- id: heluo-ppt-report-gate',
    '  name: cordis:group',
    '  group: true',
    '  inject:',
    '    forgeEnterpriseBase: true',
    `    forgeEnterpriseBase@${version}: true`,
    '  config:',
    '    - id: heluo-ppt-report-skills',
    "      name: '@heluo/forge-plugin-ppt-report'",
    '',
  ].join('\n');
}

test('verifyFoundationDump enforces the ppt-report gate and its exact base version', () => {
  const version = '0.2.0';
  const name = '@heluo/forge-plugin-ppt-report';
  const base = foundationDump({ version });
  assert.throws(
    () => verifyFoundationDump(base, { version, standalone: [name] }),
    (error) => error?.code === 'VERIFY_FAILED' && error.message.includes('heluo-ppt-report-gate'),
  );
  assert.doesNotThrow(
    () => verifyFoundationDump(foundationDumpWithPptReport(base, version), { version, standalone: [name] }),
  );
  assert.throws(
    () => verifyFoundationDump(foundationDumpWithPptReport(base, '0.1.0'), { version, standalone: [name] }),
    (error) => error?.code === 'VERIFY_FAILED' && error.message.includes('heluo-ppt-report-gate'),
  );
});

function writeEgmExtension(fx, version) {
  const name = '@heluo/forge-plugin-egm';
  const manifest = { name, version, peerDependencies: { [ENTRY_PACKAGE]: version } };
  const path = join(fx.root, `heluo-forge-plugin-egm-${version}.tgz`);
  writeFileSync(path, writeBundleTarball([{ path: 'package.json', body: JSON.stringify(manifest) }]));
  fx.deliveries.set(path, { manifest });
  return path;
}

test('升级首次携带 egm 扩展时安装后核验拒绝缺少门禁的有效配置，并回滚清掉新增扩展', async (t) => {
  const fx = foundationFixture(t);
  const v1 = '0.2.0';
  const v2 = '0.2.1';
  const r1 = writeFoundationRelease(fx.root, { version: v1 });
  assert.equal((await fx.run(r1)).code, 0);
  const before = readFileSync(fx.manifestPath);
  const ext = writeEgmExtension(fx, v2);
  const r2 = writeFoundationRelease(fx.root, { version: v2 });
  fx.useInstaller((input) => runInit({ ...input, extensions: [ext], retireUnmatchedExtensions: true }));
  const outcome = await fx.run(r2, '--maintenance');
  assert.equal(outcome.code, 1, JSON.stringify(outcome.result));
  assert.equal(outcome.result.error?.code, 'VERIFY_FAILED', JSON.stringify(outcome.result));
  assert.match(outcome.result.error.message, /heluo-egm-gate/u);
  assert.deepEqual(outcome.result.rollback, { status: 'restored' }, JSON.stringify(outcome.result));
  assert.deepEqual(readFileSync(fx.manifestPath), before);
  assert.equal(JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dsh.profile.bundles.includes('@heluo/forge-plugin-egm'), false);
  assert.equal(existsSync(join(fx.profileDir, 'node_modules', '@heluo', 'forge-plugin-egm')), false);
});

test('同版本重出时移除已装配的 egm 会随交付清单退役，并由带 egm 门禁的底座核验', async (t) => {
  const fx = foundationFixture(t);
  const v1 = '0.2.0';
  const v2 = '0.2.1';
  const r1 = writeFoundationRelease(fx.root, { version: v1 });
  assert.equal((await fx.run(r1)).code, 0);
  const ext = writeEgmExtension(fx, v2);
  const r2 = writeFoundationRelease(fx.root, { version: v2 });
  fx.dump(foundationDumpWithEgm(foundationDump({ version: v2 }), v2));
  fx.useInstaller((input) => runInit({ ...input, extensions: [ext], retireUnmatchedExtensions: true }));
  const added = await fx.run(r2, '--maintenance');
  assert.equal(added.code, 0, JSON.stringify(added.result));
  assert.equal(JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dsh.profile.bundles.includes('@heluo/forge-plugin-egm'), true);

  fx.dump(foundationDump({ version: v2 }));
  fx.useInstaller((input) => runInit({ ...input, extensions: [], retireUnmatchedExtensions: true }));
  const retired = await fx.run(r2);
  assert.equal(retired.code, 0, JSON.stringify(retired.result));
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(manifest.dsh.profile.bundles.includes('@heluo/forge-plugin-egm'), false);
  assert.equal(Object.hasOwn(manifest.dependencies ?? {}, '@heluo/forge-plugin-egm'), false);
});

test('同版底座不需要写入时，仅新增 egm 扩展仍经过安装后门禁核验', async (t) => {
  const fx = foundationFixture(t);
  const version = '0.2.0';
  const release = writeFoundationRelease(fx.root, { version });
  assert.equal((await fx.run(release)).code, 0);
  const ext = writeEgmExtension(fx, version);
  fx.dump(foundationDumpWithEgm(foundationDump({ version }), version));
  fx.useInstaller((input) => runInit({ ...input, extensions: [ext], retireUnmatchedExtensions: true }));
  const added = await fx.run(release);
  assert.equal(added.code, 0, JSON.stringify(added.result));
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(manifest.dsh.profile.bundles.includes('@heluo/forge-plugin-egm'), true);
  assert.equal(Object.hasOwn(manifest.dependencies, '@heluo/forge-plugin-egm'), true);
});

test('retireUnmatchedExtensions 为 true 但未传 extensions 数组时，保留同版已安装的独立扩展', async (t) => {
  const fx = foundationFixture(t);
  const version = '0.2.0';
  const release = writeFoundationRelease(fx.root, { version });
  assert.equal((await fx.run(release)).code, 0);
  const ext = writeEgmExtension(fx, version);
  fx.dump(foundationDumpWithEgm(foundationDump({ version }), version));
  fx.useInstaller((input) => runInit({ ...input, extensions: [ext], retireUnmatchedExtensions: true }));
  assert.equal((await fx.run(release)).code, 0);

  fx.useInstaller((input) => runInit({ ...input, extensions: undefined, retireUnmatchedExtensions: true }));
  const preserved = await fx.run(release);
  assert.equal(preserved.code, 0, JSON.stringify(preserved.result));
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(manifest.dsh.profile.bundles.includes('@heluo/forge-plugin-egm'), true);
  assert.equal(Object.hasOwn(manifest.dependencies ?? {}, '@heluo/forge-plugin-egm'), true);
});

test('issue #671 item 2: legacy release refuses existing Foundation v1 before staging archives or altering profile', async (t) => {
  const fx = foundationFixture(t);
  const v1 = writeFoundationRelease(join(fx.root, 'v1'));
  assert.equal((await fx.run(v1)).code, 0);

  const beforeManifest = readFileSync(fx.manifestPath);
  const beforeReceipt = readFileSync(join(fx.profileDir, '.heluo-enterprise-install.json'));
  const legacy = writeRelease(join(fx.root, 'legacy'), { version: '0.1.0' });
  const dshPath = join(fx.root, 'bin', process.platform === 'win32' ? 'dsh.exe' : 'dsh');
  const digest = 'c'.repeat(64);
  const refused = await fx.run(legacy, '--maintenance', '--reinstall-without-rollback', '--preserve-engineering-state');
  assert.equal(refused.code, 1);
  assert.equal(refused.result.error?.code, 'FOUNDATION_CONTRACT_UNVERIFIED');
  assert.deepEqual(readFileSync(fx.manifestPath), beforeManifest);
  assert.deepEqual(readFileSync(join(fx.profileDir, '.heluo-enterprise-install.json')), beforeReceipt);

  // Even with desktopArchiveDigest, legacy release must reject before staging anything into enterprise-archives.
  fx.deliveries.set(legacy.tarballPath, legacy);
  const stagedRefused = await runInit({
    argv: ['--release', legacy.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host', '--json'],
    env: fx.env,
    home: fx.home,
    desktopArchiveDigest: digest,
    exec: async () => assert.fail('legacy refusal on v1 must not run host commands'),
  });
  assert.equal(stagedRefused.code, 1);
  assert.equal(stagedRefused.result.error?.code, 'FOUNDATION_CONTRACT_UNVERIFIED');
  assert.equal(existsSync(join(fx.env.DSH_HOME, 'enterprise-archives', digest.slice(0, 12))), false);
});

test('issue #671 item 3: engineering user choice decouples from receipt across native uninstall and historical-receipt native reinstall', async (t) => {
  // Part A: Native suite observed by init -> user uninstalls -> repeat init with --engineering --preserve-engineering-state stays uninstalled.
  const fxA = foundationFixture(t);
  const baseA = writeFoundationRelease(join(fxA.root, 'baseA'));
  const suiteA = writeFoundationSuite(fxA, join(fxA.root, 'suiteA'));
  assert.equal((await fxA.run(baseA)).code, 0);

  const manifestA = JSON.parse(readFileSync(fxA.manifestPath, 'utf8'));
  manifestA.dependencies[ENGINEERING_PACKAGE] = `file:${suiteA.tarballPath}`;
  manifestA.dsh.profile.bundles.push(ENGINEERING_PACKAGE);
  writeFileSync(fxA.manifestPath, JSON.stringify(manifestA));
  const suiteDirA = join(fxA.profileDir, 'node_modules', ...ENGINEERING_PACKAGE.split('/'));
  mkdirSync(suiteDirA, { recursive: true });
  writeFileSync(join(suiteDirA, 'package.json'), JSON.stringify(suiteA.manifest));
  for (const member of ['devops', 'gitee']) {
    const copy = join(suiteDirA, 'node_modules', '@heluo', `forge-plugin-${member}`);
    mkdirSync(join(copy, 'src'), { recursive: true });
    writeFileSync(join(copy, 'src', 'index.mjs'), 'export function apply() {}');
    writeFileSync(join(copy, 'package.json'), JSON.stringify({ name: `@heluo/forge-plugin-${member}`, version: '0.2.0' }));
  }
  fxA.dump(suiteFoundationDump());
  const observedNative = await fxA.run(baseA, '--engineering', suiteA.dir, '--preserve-engineering-state');
  assert.equal(observedNative.code, 0, JSON.stringify(observedNative.result));
  assert.equal(observedNative.result.engineering?.status, 'preserved-native');
  assert.equal(existsSync(join(fxA.profileDir, ENGINEERING_INSTALL_RECORD_FILE)), false);
  assert.equal(JSON.parse(readFileSync(join(fxA.profileDir, ENGINEERING_STATE_FILE), 'utf8')).state, 'installed');

  // Native uninstall removes suite from dependencies/bundles/node_modules; no managed receipt ever existed.
  const afterRemoveA = JSON.parse(readFileSync(fxA.manifestPath, 'utf8'));
  delete afterRemoveA.dependencies[ENGINEERING_PACKAGE];
  afterRemoveA.dsh.profile.bundles = afterRemoveA.dsh.profile.bundles.filter((n) => n !== ENGINEERING_PACKAGE);
  writeFileSync(fxA.manifestPath, JSON.stringify(afterRemoveA));
  rmSync(suiteDirA, { recursive: true, force: true });
  fxA.dump(foundationDump());

  const repeatAfterNativeUninstall = await fxA.run(baseA, '--engineering', suiteA.dir, '--preserve-engineering-state');
  assert.equal(repeatAfterNativeUninstall.code, 0, JSON.stringify(repeatAfterNativeUninstall.result));
  assert.deepEqual(repeatAfterNativeUninstall.result.engineering, {
    entry: { name: ENGINEERING_PACKAGE, version: '0.2.0' },
    status: 'preserved-uninstalled',
    selected: false,
  });
  assert.equal(existsSync(suiteDirA), false, 'must not reinstall suite after native uninstall');

  // Part B: Managed 0.2.0 -> uninstall leaving 0.2.0 receipt -> base upgrade to 0.2.1 -> native reinstall 0.2.1 -> repeat init reuses without FOUNDATION_RECEIPT_UNVERIFIED.
  const fxB = foundationFixture(t);
  const oldBase = writeFoundationRelease(join(fxB.root, 'old'));
  const newBase = writeFoundationRelease(join(fxB.root, 'new'), { version: '0.2.1' });
  const oldSuite = writeFoundationSuite(fxB, join(fxB.root, 'old'), '0.2.0');
  const newSuite = writeFoundationSuite(fxB, join(fxB.root, 'new'), '0.2.1');
  fxB.dump(suiteFoundationDump('0.2.0'));
  assert.equal((await fxB.run(oldBase, '--engineering', oldSuite.dir)).code, 0);
  const oldSuiteReceiptPath = join(fxB.profileDir, ENGINEERING_INSTALL_RECORD_FILE);
  const oldSuiteReceiptBytes = readFileSync(oldSuiteReceiptPath);

  // User uninstalls old managed suite (old receipt remains on disk).
  const uninstalledB = JSON.parse(readFileSync(fxB.manifestPath, 'utf8'));
  delete uninstalledB.dependencies[ENGINEERING_PACKAGE];
  uninstalledB.dsh.profile.bundles = uninstalledB.dsh.profile.bundles.filter((n) => n !== ENGINEERING_PACKAGE);
  writeFileSync(fxB.manifestPath, JSON.stringify(uninstalledB));
  rmSync(join(fxB.profileDir, 'node_modules', ...ENGINEERING_PACKAGE.split('/')), { recursive: true, force: true });
  fxB.dump(foundationDump('0.2.0'));
  fxB.dump(foundationDump('0.2.1'));
  const upgradedBase = await fxB.run(newBase, '--maintenance', '--engineering', newSuite.dir, '--preserve-engineering-state');
  assert.equal(upgradedBase.code, 0, JSON.stringify(upgradedBase.result));
  assert.equal(upgradedBase.result.engineering?.status, 'preserved-uninstalled');

  // User natively reinstalls matching 0.2.1 suite (without touching old 0.2.0 receipt).
  const manifestB = JSON.parse(readFileSync(fxB.manifestPath, 'utf8'));
  manifestB.dependencies[ENGINEERING_PACKAGE] = `file:${join(fxB.root, 'native-0.2.1.tgz')}`;
  manifestB.dsh.profile.bundles.push(ENGINEERING_PACKAGE);
  writeFileSync(fxB.manifestPath, JSON.stringify(manifestB));
  const suiteDirB = join(fxB.profileDir, 'node_modules', ...ENGINEERING_PACKAGE.split('/'));
  mkdirSync(suiteDirB, { recursive: true });
  writeFileSync(join(suiteDirB, 'package.json'), JSON.stringify(newSuite.manifest));
  for (const member of ['devops', 'gitee']) {
    const copy = join(suiteDirB, 'node_modules', '@heluo', `forge-plugin-${member}`);
    mkdirSync(join(copy, 'src'), { recursive: true });
    writeFileSync(join(copy, 'src', 'index.mjs'), 'export function apply() {}');
    writeFileSync(join(copy, 'package.json'), JSON.stringify({ name: `@heluo/forge-plugin-${member}`, version: '0.2.1' }));
  }
  fxB.dump(suiteFoundationDump('0.2.1'));

  await fxB.verify();
  const repeatWithAssets = await fxB.run(newBase, '--engineering', newSuite.dir, '--preserve-engineering-state');
  assert.equal(repeatWithAssets.code, 0, JSON.stringify(repeatWithAssets.result));
  assert.equal(repeatWithAssets.result.status, 'already-installed');
  assert.deepEqual(repeatWithAssets.result.engineering, {
    entry: { name: ENGINEERING_PACKAGE, version: '0.2.1' },
    status: 'preserved-native',
    selected: true,
  });
  assert.deepEqual(readFileSync(oldSuiteReceiptPath), oldSuiteReceiptBytes, 'must not fabricate or overwrite receipt');
});

test('same-version maintenance failure leaves the market selection unchanged, whether it was absent or already present', async (t) => {
  for (const existingMarket of [false, true]) {
    const fx = foundationFixture(t);
    const release = writeFoundationRelease(fx.root);
    assert.equal((await fx.run(release)).code, 0);
    const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
    manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter((name) => name !== PLUGIN_MARKET_BUNDLE);
    if (existingMarket) manifest.dsh.profile.bundles.push(PLUGIN_MARKET_BUNDLE);
    writeFileSync(fx.manifestPath, JSON.stringify(manifest));
    const before = readFileSync(fx.manifestPath);
    fx.dump(foundationDump().replace("name: '@heluo/forge-core-iam'", "name: '@heluo/forge-core-iam'\n  disabled: true"));

    const failed = await fx.run(release);
    assert.equal(failed.result.error?.code, 'VERIFY_FAILED', JSON.stringify(failed.result));
    assert.deepEqual(readFileSync(fx.manifestPath), before, 'a same-version verification failure neither adds nor removes the market selection');

    fx.dump(foundationDump());
    const succeeded = await fx.run(release);
    assert.equal(succeeded.code, 0, JSON.stringify(succeeded.result));
    assert.equal(succeeded.result.status, 'already-installed');
    assert.equal(JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dsh.profile.bundles.includes(PLUGIN_MARKET_BUNDLE), true);
  }
});

test('issue #671 item 4: ERR_PNPM_UNEXPECTED_STORE on first write verifies unchanged state, skips redundant reinstall, and allows retry', async (t) => {
  const fx = foundationFixture(t);
  const old = writeFoundationRelease(join(fx.root, 'old'));
  const newer = writeFoundationRelease(join(fx.root, 'new'), { version: '0.2.1' });
  assert.equal((await fx.run(old)).code, 0);
  // 模拟升级前的旧 profile：清单里还没有原生插件市场的默认选择。首次包操作失败时
  // 安装器不能提前改写清单，否则未修改核验失败，会向不一致的 store 再次调用包操作并留下维护锁。
  const oldManifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  oldManifest.dsh.profile.bundles = oldManifest.dsh.profile.bundles.filter((name) => name !== PLUGIN_MARKET_BUNDLE);
  writeFileSync(fx.manifestPath, JSON.stringify(oldManifest));
  const oldManifestBytes = readFileSync(fx.manifestPath);

  let storeMismatch = true;
  let dumpState = foundationDump('0.2.0');
  const packageCalls = [];
  const dshPath = join(fx.root, 'bin', process.platform === 'win32' ? 'dsh.exe' : 'dsh');
  const lockPath = join(dirname(fx.profileDir), `.${basename(fx.profileDir)}.heluo-foundation-lock`);
  const execWithStoreMismatch = async (_bin, args) => {
    if (args[0] === '--version') return { code: 0, stdout: `${DEFAULT_HOST_VERSION}\n`, stderr: '' };
    if (args[0] === 'plugin') {
      if (args[3] === '--version') return { code: 0, stdout: `${pinnedPnpm}\n`, stderr: '' };
      packageCalls.push(args);
      if (args[3] === 'add' && storeMismatch) {
        return {
          code: 1,
          stdout: '',
          stderr: 'ERR_PNPM_UNEXPECTED_STORE  Unexpected store location',
        };
      }
      if (args[3] === 'add') {
        const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
        const delivery = fx.deliveries.get(args[4]);
        manifest.dependencies[ENTRY_PACKAGE] = `file:${args[4]}`;
        const installed = join(fx.profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'));
        mkdirSync(installed, { recursive: true });
        writeFileSync(join(installed, 'package.json'), JSON.stringify(delivery.manifest));
        writeFileSync(fx.manifestPath, JSON.stringify(manifest));
        dumpState = foundationDump('0.2.1');
        return { code: 0, stdout: '', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: dumpState, stderr: '' };
  };

  fx.deliveries.set(newer.tarballPath, newer);
  const failed = await runInit({
    argv: ['--release', newer.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host', '--maintenance', '--json'],
    env: fx.env,
    home: fx.home,
    exec: execWithStoreMismatch,
  });
  assert.equal(failed.code, 1);
  assert.equal(failed.result.error?.code, 'PROFILE_STORE_MISMATCH');
  assert.deepEqual(failed.result.rollback, { status: 'restored' });
  assert.equal(packageCalls.length, 1, 'must not issue redundant remove/reinstall when first write fails with unmodified state');
  assert.deepEqual(readFileSync(fx.manifestPath), oldManifestBytes, 'the old profile manifest without the market selection stays byte-identical');
  assert.equal(JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dsh.profile.bundles.includes(PLUGIN_MARKET_BUNDLE), false);
  assert.equal(existsSync(lockPath), false, 'maintenance lock must be released once unmodified state is verified');

  // Retrying after fixing pnpm store succeeds cleanly without FOUNDATION_TRANSACTION_LOCKED.
  storeMismatch = false;
  const retried = await runInit({
    argv: ['--release', newer.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host', '--maintenance', '--json'],
    env: fx.env,
    home: fx.home,
    exec: execWithStoreMismatch,
  });
  assert.equal(retried.code, 0, JSON.stringify(retried.result));
  assert.equal(retried.result.status, 'installed');
  assert.equal(JSON.parse(readFileSync(fx.manifestPath, 'utf8')).dsh.profile.bundles.includes(PLUGIN_MARKET_BUNDLE), true);

  // Negative case: if dump-config or profile state changed/unclear on ERR_PNPM_UNEXPECTED_STORE, lock MUST remain retained.
  const fxUnclear = foundationFixture(t);
  const oldU = writeFoundationRelease(join(fxUnclear.root, 'old'));
  const newU = writeFoundationRelease(join(fxUnclear.root, 'new'), { version: '0.2.1' });
  assert.equal((await fxUnclear.run(oldU)).code, 0);
  fxUnclear.deliveries.set(newU.tarballPath, newU);
  let dumps = 0;
  const lockPathU = join(dirname(fxUnclear.profileDir), `.${basename(fxUnclear.profileDir)}.heluo-foundation-lock`);
  const unclearFailed = await runInit({
    argv: ['--release', newU.dir, '--profile', 'heluo-desktop', '--dsh', join(fxUnclear.root, 'bin', process.platform === 'win32' ? 'dsh.exe' : 'dsh'), '--pnpm-from-host', '--maintenance', '--json'],
    env: fxUnclear.env,
    home: fxUnclear.home,
    exec: async (_bin, args) => {
      if (args[0] === '--version') return { code: 0, stdout: `${DEFAULT_HOST_VERSION}\n`, stderr: '' };
      if (args[0] === 'plugin') {
        if (args[3] === '--version') return { code: 0, stdout: `${pinnedPnpm}\n`, stderr: '' };
        if (args[3] === 'add') return { code: 1, stdout: '', stderr: 'ERR_PNPM_UNEXPECTED_STORE' };
        return { code: 0, stdout: '', stderr: '' };
      }
      dumps += 1;
      return { code: 0, stdout: dumps === 1 ? foundationDump('0.2.0') : 'drifted-dump', stderr: '' };
    },
  });
  assert.equal(unclearFailed.code, 1);
  assert.equal(unclearFailed.result.rollback?.status, 'unconfirmed');
  assert.equal(existsSync(lockPathU), true, 'unclear state after ERR_PNPM_UNEXPECTED_STORE must retain maintenance lock');
});

test('钉定研发套件成员强制使用 --offline，失败及回滚失败均保留 pnpmErrorCode 与 reasonTail', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, fx.root);
  fx.deliveries.set(release.tarballPath, release);
  fx.deliveries.set(suite.tarballPath, suite);
  fx.dump(suiteFoundationDump());

  const dshPath = writeDsh(fx.root);
  const seenEnvs = [];
  let pinCalled = false;
  const userNpmrc = join(fx.root, '.npmrc');
  writeFileSync(userNpmrc, 'registry=https://private-unregistered.corp.example/\n');
  const env = {
    ...fx.env,
    npm_config_userconfig: userNpmrc,
    NPM_CONFIG_REGISTRY: 'https://private-unregistered.corp.example/',
    pnpm_config_offline: 'false',
    pnpm_config_strict_peer_dependencies: 'true',
    pnpm_config_store_dir: join(fx.root, 'preserved-store'),
  };

  const exec = async (bin, args, options) => {
    if (args[0] === '--version') return { code: 0, stdout: `${DEFAULT_HOST_VERSION}\n`, stderr: '' };
    if (args[0] === 'plugin' && args[3] === '--version') {
      seenEnvs.push({ step: 'pnpm-version', env: { ...options?.env } });
      return { code: 0, stdout: '11.28.5\n', stderr: '' };
    }
    if (args[0] === 'plugin' && args[3] === 'add') {
      seenEnvs.push({ step: 'add', env: { ...options?.env } });
      // Delegate normal add side-effects to fixture via symlink/manifest setup.
      const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
      for (const path of args.slice(4).filter((arg) => !arg.startsWith('--'))) {
        const delivery = fx.deliveries.get(path);
        if (!Object.hasOwn(manifest.dependencies, delivery.manifest.name)) manifest.dsh.profile.bundles.push(delivery.manifest.name);
        manifest.dependencies[delivery.manifest.name] = `file:${path}`;
        const installed = join(fx.profileDir, 'node_modules', ...delivery.manifest.name.split('/'));
        mkdirSync(installed, { recursive: true });
        writeFileSync(join(installed, 'package.json'), JSON.stringify(delivery.manifest));
      }
      writeFileSync(fx.manifestPath, JSON.stringify(manifest));
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'plugin' && args[3] === 'install') {
      pinCalled = true;
      seenEnvs.push({ step: 'pin-install', args: [...args], env: { ...options?.env } });
      assert.equal(args.includes('--offline'), true, 'pinSuiteMembers must pass --offline');
      assert.equal(args.includes('--ignore-scripts'), true);
      return { code: 1, stdout: '', stderr: 'ERR_PNPM_NO_OFFLINE_META\nFailed to resolve dependency offline\n' };
    }
    if (args[0] === 'plugin' && args[3] === 'remove') {
      seenEnvs.push({ step: 'rollback-remove', env: { ...options?.env } });
      return { code: 1, stdout: '', stderr: 'EBUSY: resource busy or locked\n' };
    }
    return { code: 0, stdout: suiteFoundationDump(), stderr: '' };
  };

  const outcome = await runInit({
    argv: ['--release', release.dir, '--engineering', suite.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host', '--json'],
    env,
    home: fx.home,
    exec,
  });

  assert.equal(pinCalled, true);
  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.error?.code, 'PROFILE_OFFLINE_META_MISSING');
  assert.equal(outcome.result.rollback?.status, 'unconfirmed');
  assert.match(outcome.result.error.message, /钉定研发套件成员失败（退出码 1）/u);
  assert.match(outcome.result.error.message, /ERR_PNPM_NO_OFFLINE_META/u);
  assert.match(outcome.result.error.message, /Failed to resolve dependency offline/u);
  assert.equal(outcome.progress.some((line) => /回滚移除新包失败（退出码 1）.*EBUSY: resource busy or locked/u.test(line)), true);

  for (const entry of seenEnvs) {
    assert.notEqual(entry.env.npm_config_userconfig, userNpmrc);
    assert.notEqual(entry.env.pnpm_config_userconfig, userNpmrc);
    assert.equal(entry.env.npm_config_userconfig, entry.env.pnpm_config_userconfig);
    assert.equal(entry.env.npm_config_offline, 'true');
    assert.equal(entry.env.pnpm_config_offline, 'true');
    assert.equal(entry.env.npm_config_registry, 'http://127.0.0.1:9');
    assert.equal(entry.env.pnpm_config_registry, 'http://127.0.0.1:9');
    assert.equal(entry.env.NPM_CONFIG_REGISTRY, undefined);
    assert.equal(entry.env.pnpm_config_strict_peer_dependencies, undefined);
    assert.equal(entry.env.pnpm_config_store_dir, join(fx.root, 'preserved-store'));
    assert.equal(existsSync(entry.env.npm_config_userconfig), false, 'temporary empty npmrc must be cleaned up');
  }
});

test('withIsolatedPackageManagerEnv 在调用期间提供空 npmrc 并在结束后自动清理', async () => {
  let capturedPath;
  await withIsolatedPackageManagerEnv({
    PATH: '/usr/bin',
    npm_config_userconfig: '/fixture/.npmrc',
    NPM_CONFIG_USERCONFIG: 'C:\\fixture\\.npmrc',
    pnpm_config_registry: 'https://corp.example/npm',
    pnpm_config_store_dir: '/store/v11',
    npm_config_store_dir: '/store/npm-v11',
    npm_config_cache_dir: '/cache/npm-v11',
    npm_config_global_pnpmfile: '/hooks/npm-pnpmfile.mjs',
  }, (isolated) => {
    capturedPath = isolated.npm_config_userconfig;
    assert.equal(existsSync(capturedPath), true);
    assert.equal(readFileSync(capturedPath, 'utf8'), '');
    assert.equal(isolated.NPM_CONFIG_USERCONFIG, undefined);
    assert.equal(isolated.pnpm_config_store_dir, '/store/v11');
    assert.equal(isolated.npm_config_store_dir, '/store/npm-v11');
    assert.equal(isolated.npm_config_cache_dir, '/cache/npm-v11');
    assert.equal(isolated.npm_config_global_pnpmfile, '/hooks/npm-pnpmfile.mjs');
    assert.equal(isolated.pnpm_config_registry, 'http://127.0.0.1:9');
  });
  assert.equal(existsSync(capturedPath), false);
});

test('withIsolatedPackageManagerEnv 为带 registry 依赖的 profile 写入最小 registry 配置并保持离线', async (t) => {
  const root = tempRoot(t);
  const profileDir = join(root, 'profile');
  mkdirSync(profileDir, { recursive: true });
  const manifestPath = join(profileDir, 'package.json');
  writeFileSync(manifestPath, JSON.stringify({
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./local.tgz',
      '@cli-tools/gh': '>=1.0.8 <2.0.0-0',
    },
  }));
  const registryResult = {
    registry: 'https://corp.example/npm/',
    '@corp:registry': 'https://corp.example/scoped/',
    '@jsr:registry': 'https://npm.jsr.org/',
    '//corp.example/npm/:_authToken': '(protected)',
  };
  const queryCalls = [];
  let capturedPath;
  let capturedConfig;
  let isolatedEnv;
  await withIsolatedPackageManagerEnv({
    PATH: '/usr/bin',
    pnpm_config_registry: 'https://ignored.example/',
  }, (isolated) => {
    isolatedEnv = isolated;
    capturedPath = isolated.npm_config_userconfig;
    capturedConfig = readFileSync(capturedPath, 'utf8');
  }, {
    profile: { dir: profileDir, name: 'heluo-desktop', manifestPath },
    exec: async (_bin, args) => {
      queryCalls.push(args);
      return { code: 0, stdout: JSON.stringify(registryResult), stderr: '' };
    },
    launch: { bin: 'dsh', prefix: [] },
  });
  assert.deepEqual(queryCalls, [['plugin', '--profile', 'heluo-desktop', 'config', 'list', '--json']]);
  assert.match(capturedConfig, /^registry=https:\/\/corp\.example\/npm\/$/mu);
  assert.match(capturedConfig, /^@corp:registry=https:\/\/corp\.example\/scoped\/$/mu);
  assert.doesNotMatch(capturedConfig, /protected|authToken/u);
  assert.equal(isolatedEnv.npm_config_offline, 'true');
  assert.equal(isolatedEnv.pnpm_config_offline, 'true');
  assert.equal(isolatedEnv.npm_config_registry, undefined);
  assert.equal(isolatedEnv.pnpm_config_registry, undefined);
  assert.equal(existsSync(capturedPath), false);
});

test('withIsolatedPackageManagerEnv 查询生效配置失败时从 npmrc 静态只取 registry 行', async (t) => {
  const root = tempRoot(t);
  const home = join(root, 'home');
  const profileDir = join(root, 'profile');
  mkdirSync(home, { recursive: true });
  mkdirSync(profileDir, { recursive: true });
  const userNpmrc = join(home, '.npmrc');
  writeFileSync(userNpmrc, [
    'registry=https://corp.example/npm/',
    '@corp:registry=https://corp.example/scoped/',
    '//corp.example/npm/:_authToken=secret-token',
    'this is not valid npmrc syntax',
    'strict-peer-dependencies=true',
    '',
  ].join('\n'));
  const manifestPath = join(profileDir, 'package.json');
  writeFileSync(manifestPath, JSON.stringify({ dependencies: { '@cli-tools/gh': '1.0.0' } }));
  let config;
  await withIsolatedPackageManagerEnv({ HOME: home, npm_config_userconfig: userNpmrc }, (isolated) => {
    config = readFileSync(isolated.npm_config_userconfig, 'utf8');
  }, {
    profile: { dir: profileDir, name: 'heluo-desktop', manifestPath },
    exec: async () => ({ code: 1, stdout: '', stderr: 'invalid npmrc option' }),
    launch: { bin: 'dsh', prefix: [] },
  });
  assert.match(config, /^registry=https:\/\/corp\.example\/npm\/$/mu);
  assert.match(config, /^@corp:registry=https:\/\/corp\.example\/scoped\/$/mu);
  assert.doesNotMatch(config, /secret-token|strict-peer/u);
});

test('受管升级会带上的 registry 依赖触发最小 registry 配置与独立缺元数据错误码', async (t) => {
  const fx = foundationFixture(t);
  const old = { ...writeFoundationRelease(fx.root, { version: '0.2.10-test.6' }), desktopArchiveDigest: 'a'.repeat(64) };
  const oldSuite = writeFoundationSuite(fx, fx.root, old.metadata.entry.version);
  const oldBaseArchive = desktopArchive(fx, old.desktopArchiveDigest, 'enterprise-plugin', old);
  const oldSuiteArchive = desktopArchive(fx, old.desktopArchiveDigest, 'engineering-plugin', oldSuite);
  fx.deliveries.set(oldBaseArchive, old);
  fx.deliveries.set(oldSuiteArchive, fx.deliveries.get(oldSuite.tarballPath));
  fx.dump(suiteFoundationDump(old.metadata.entry.version));
  const initial = await runWithDesktopArchive(fx, old, '--engineering', oldSuite.dir);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));
  const oldManifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  oldManifest.dependencies['@cli-tools/gh'] = '>=1.0.8 <2.0.0-0';
  writeFileSync(fx.manifestPath, JSON.stringify(oldManifest));
  fx.configQueryCalls.length = 0;
  fx.packageEnvs.length = 0;

  const nextRoot = join(fx.root, 'next');
  const nextVersion = '0.2.10-test.7';
  const next = { ...writeFoundationRelease(nextRoot, { version: nextVersion }), desktopArchiveDigest: 'b'.repeat(64) };
  const nextSuite = writeFoundationSuite(fx, nextRoot, nextVersion);
  const nextBaseArchive = desktopArchive(fx, next.desktopArchiveDigest, 'enterprise-plugin', next);
  const nextSuiteArchive = desktopArchive(fx, next.desktopArchiveDigest, 'engineering-plugin', nextSuite);
  fx.deliveries.set(nextBaseArchive, next);
  fx.deliveries.set(nextSuiteArchive, fx.deliveries.get(nextSuite.tarballPath));
  fx.dump(suiteFoundationDump(nextVersion));
  const upgraded = await runWithDesktopArchive(fx, next, '--engineering', nextSuite.dir, '--maintenance');
  assert.equal(upgraded.code, 0, JSON.stringify(upgraded.result));
  assert.ok(fx.configQueryCalls.length >= 1, '升级前查询工具链使用的 registry 配置');
  const add = fx.packageEnvs.find(({ args }) => args[3] === 'add' && args.includes(nextBaseArchive) && args.includes(nextSuiteArchive));
  assert.ok(add, `执行受管 add：${JSON.stringify(fx.packageEnvs.map(({ args }) => args))}`);
  assert.match(add.config, /^registry=https:\/\/corp\.example\/npm\/$/mu);
  assert.match(add.config, /^@corp:registry=https:\/\/corp\.example\/scoped\/$/mu);
  assert.equal(add.env.npm_config_offline, 'true');
  assert.equal(add.env.pnpm_config_offline, 'true');
  assert.equal(add.env.npm_config_registry, undefined);
  assert.equal(add.env.pnpm_config_registry, undefined);
  assert.equal(fx.packageEnvs.filter(({ args }) => args[3] !== 'install').every(({ env }) => env.npm_config_registry !== 'http://127.0.0.1:9'), true);

  // 同一 profile 在缺少元数据时给出独立错误码与依赖/源诊断。
  fx.packageEnvs.length = 0;
  const nextAgainRoot = join(fx.root, 'next-again');
  const nextAgain = { ...writeFoundationRelease(nextAgainRoot, { version: '0.2.10-test.8' }), desktopArchiveDigest: 'c'.repeat(64) };
  const nextAgainSuite = writeFoundationSuite(fx, nextAgainRoot, '0.2.10-test.8');
  const nextAgainBaseArchive = desktopArchive(fx, nextAgain.desktopArchiveDigest, 'enterprise-plugin', nextAgain);
  const nextAgainSuiteArchive = desktopArchive(fx, nextAgain.desktopArchiveDigest, 'engineering-plugin', nextAgainSuite);
  fx.deliveries.set(nextAgainBaseArchive, nextAgain);
  fx.deliveries.set(nextAgainSuiteArchive, fx.deliveries.get(nextAgainSuite.tarballPath));
  fx.dump(suiteFoundationDump('0.2.10-test.8'));
  fx.offlineMetaFailure.enabled = true;
  const noMeta = await runWithDesktopArchive(fx, nextAgain, '--engineering', nextAgainSuite.dir, '--maintenance');
  assert.equal(noMeta.code, 1);
  assert.equal(noMeta.result.error?.code, 'PROFILE_OFFLINE_META_MISSING');
  assert.equal(noMeta.result.rollback?.status, 'unconfirmed');
  assert.equal(noMeta.result.rollback?.reason, 'offline-meta-missing');
  assert.equal(noMeta.progress.some((line) => /跳过注定失败的离线回滚/u.test(line)), true);
  assert.match(noMeta.result.error.message, /@cli-tools\/gh@>=1\.0\.8 <2\.0\.0-0/u);
  assert.match(noMeta.result.error.message, /https:\/\/corp\.example\/npm\//u);
  assert.match(noMeta.result.error.message, /ERR_PNPM_NO_OFFLINE_META/u);
});

test('runInit 首次安装研发套件仅离线登记 Teamflow 待安装状态，不阻塞安装主路径且重跑幂等', async (t) => {
  const autoCompanionRegistry = {
    '0.3.5': { engines: { dsh: '>=0.3.0-rc.2' }, dsh: { bundle: { patch: './cordis.patch.yml' } } },
    '0.3.7': { engines: { dsh: '>=0.3.0-rc.2' }, dsh: { bundle: { patch: './cordis.patch.yml' } } },
    '0.4.0': { engines: { dsh: '>=0.3.0-rc.2' }, dsh: { bundle: { patch: './cordis.patch.yml' } } },
  };
  const fx = foundationFixture(t, { autoCompanionRegistry });
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, fx.root, '0.2.0', {
    companions: [{ name: COMPANION, version: '^0.3.5', required: false }],
  });
  fx.dump(suiteFoundationDump());

  const dry = await fx.run(release, '--engineering', suite.dir, '--dry-run');
  assert.equal(dry.code, 0, JSON.stringify(dry.result));
  assert.equal(dry.result.status, 'dry-run');
  assert.equal(fx.autoCompanionCalls.length, 0, 'dry-run 不查询企业源也不登记状态');
  assert.equal(fx.packageCalls.length, 0);

  const first = await fx.run(release, '--engineering', suite.dir);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.equal(first.result.status, 'installed');
  assert.equal(first.result.engineering.status, 'installed');
  assert.equal(first.result.autoCompanions.length, 1);
  assert.equal(first.result.autoCompanions[0].status, 'pending');
  assert.equal(first.result.autoCompanions[0].package, COMPANION);
  assert.equal(first.result.autoCompanions[0].range, '^0.3.5');
  assert.match(first.lines.join('\n'), /伴随包：dsh-plugin-teamflow（兼容范围 \^0\.3\.5）已登记，将在宿主启动后后台异步安装/u);

  assert.equal(fx.autoCompanionCalls.length, 0, '安装主路径零联网查询');
  assert.equal(fx.packageCalls.filter((args) => args[3] === 'add' && args[4]?.startsWith(COMPANION)).length, 0, '安装主路径不执行同步伴随包安装');
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(manifest.dependencies[COMPANION], undefined);
  assert.equal(manifest.dsh.profile.bundles.includes(COMPANION), false);
  const statePath = join(fx.profileDir, '.heluo-engineering-auto-companions.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(state.status, 'pending');
  assert.equal(state.package, COMPANION);
  assert.equal(state.range, '^0.3.5');
  assert.equal(state.retryable, true);
  assert.equal(state.coreInstalled, undefined);
  const stateRaw = readFileSync(statePath, 'utf8');

  const second = await fx.run(release, '--engineering', suite.dir);
  assert.equal(second.code, 0, JSON.stringify(second.result));
  assert.equal(second.result.status, 'already-installed');
  assert.equal(second.result.autoCompanions, undefined, '非首次安装不重复登记');
  assert.equal(fx.autoCompanionCalls.length, 0);
  assert.equal(readFileSync(statePath, 'utf8'), stateRaw);
  await fx.verify();
});

test('runInit 自动伴随包不覆盖已存在但停用的安装，也不写入 pending 状态', async (t) => {
  const autoCompanionRegistry = {
    '0.3.7': { engines: { dsh: '>=0.3.0-rc.2' }, dsh: { bundle: { patch: './cordis.patch.yml' } } },
  };
  const fx = foundationFixture(t, { autoCompanionRegistry });
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, fx.root, '0.2.0', {
    companions: [{ name: COMPANION, version: '^0.3.5', required: false }],
  });
  fx.dump(suiteFoundationDump());
  const installed = join(fx.profileDir, 'node_modules', ...COMPANION.split('/'));
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: COMPANION, version: '0.3.5' }));
  const before = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  before.dependencies[COMPANION] = '0.3.5';
  // 依赖存在但不在 dsh.profile.bundles 中：用户停用了它。不得悄悄重新启用或替换版本。
  writeFileSync(fx.manifestPath, JSON.stringify(before, null, 2));

  const outcome = await fx.run(release, '--engineering', suite.dir);
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(outcome.result.autoCompanions[0].status, 'skipped');
  assert.equal(outcome.result.autoCompanions[0].reason, 'already-installed');
  assert.equal(fx.autoCompanionCalls.length, 0);
  assert.equal(fx.packageCalls.filter((args) => args[3] === 'add' && args[4]?.startsWith(COMPANION)).length, 0);
  const after = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(after.dependencies[COMPANION], '0.3.5');
  assert.equal(after.dsh.profile.bundles.includes(COMPANION), false);
  assert.equal(JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')).version, '0.3.5');
  assert.equal(existsSync(join(fx.profileDir, '.heluo-engineering-auto-companions.json')), false);
});

test('runInit 升级已有研发套件时不把范围伴随包当作首次安装登记', async (t) => {
  const autoCompanionRegistry = {
    '0.3.7': { engines: { dsh: '>=0.3.0-rc.2' }, dsh: { bundle: { patch: './cordis.patch.yml' } } },
  };
  const fx = foundationFixture(t, { autoCompanionRegistry });
  const oldVersion = '0.1.34-corp.1';
  const nextVersion = '0.1.35-corp.1';
  let installedSuiteVersion = oldVersion;
  fx.dump(() => suiteFoundationDump(installedSuiteVersion));
  const oldRoot = join(fx.root, 'old');
  const oldRelease = { ...writeFoundationRelease(oldRoot, { version: oldVersion }), desktopArchiveDigest: 'a'.repeat(64) };
  const oldSuite = writeFoundationSuite(fx, oldRoot, oldVersion);
  const oldBaseArchive = desktopArchive(fx, oldRelease.desktopArchiveDigest, 'enterprise-plugin', oldRelease);
  const oldSuiteArchive = desktopArchive(fx, oldRelease.desktopArchiveDigest, 'engineering-plugin', oldSuite);
  fx.deliveries.set(oldBaseArchive, oldRelease);
  fx.deliveries.set(oldSuiteArchive, fx.deliveries.get(oldSuite.tarballPath));
  const first = await runWithDesktopArchive(fx, oldRelease, '--engineering', oldSuite.dir);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.equal(first.result.status, 'installed');
  assert.equal(fx.autoCompanionCalls.length, 0);

  rmSync(oldRoot, { recursive: true, force: true });
  installedSuiteVersion = nextVersion;
  const nextRoot = join(fx.root, 'next');
  const nextRelease = { ...writeFoundationRelease(nextRoot, { version: nextVersion }), desktopArchiveDigest: 'b'.repeat(64) };
  const nextSuite = writeFoundationSuite(fx, nextRoot, nextVersion, {
    companions: [{ name: COMPANION, version: '^0.3.5', required: false }],
  });
  fx.deliveries.set(desktopArchive(fx, nextRelease.desktopArchiveDigest, 'enterprise-plugin', nextRelease), nextRelease);
  fx.deliveries.set(desktopArchive(fx, nextRelease.desktopArchiveDigest, 'engineering-plugin', nextSuite), fx.deliveries.get(nextSuite.tarballPath));
  const upgrade = await runWithDesktopArchive(fx, nextRelease, '--engineering', nextSuite.dir, '--maintenance');
  assert.equal(upgrade.code, 0, JSON.stringify(upgrade.result));
  assert.equal(upgrade.result.status, 'installed');
  assert.equal(upgrade.result.previousVersion, oldVersion);
  assert.equal(upgrade.result.autoCompanions, undefined);
  assert.equal(fx.autoCompanionCalls.length, 0, '升级不查询企业源');
  assert.equal(fx.packageCalls.filter((args) => args[3] === 'add' && args[4]?.startsWith(COMPANION)).length, 0);
  assert.equal(existsSync(join(fx.profileDir, '.heluo-engineering-auto-companions.json')), false);
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(manifest.dependencies[COMPANION], undefined);
  assert.equal(manifest.dsh.profile.bundles.includes(COMPANION), false);
});

test('runInit 在已有底座 profile 上并发探测宿主与 pnpm 版本，双失败时保持宿主错误优先，缺失 profile 仍先校验宿主', async (t) => {
  // 1) Existing profile: verifyFoundationHost (--version) and verifyFoundationPnpm (plugin ... --version) overlap.
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const events = [];
  const hostGate = Promise.withResolvers();
  const pnpmGate = Promise.withResolvers();
  const baseRun = fx.run;
  let concurrentSeen = false;
  let inFlightHost = false;
  let inFlightPnpm = false;
  const trackingExec = async (bin, args, options) => {
    if (args[0] === '--version') {
      inFlightHost = true;
      events.push('host:start');
      if (inFlightPnpm) concurrentSeen = true;
      await hostGate.promise;
      inFlightHost = false;
      events.push('host:end');
      return { code: 0, stdout: `${DEFAULT_HOST_VERSION}\n`, stderr: '' };
    }
    if (args[0] === 'plugin' && args[3] === '--version') {
      inFlightPnpm = true;
      events.push('pnpm:start');
      if (inFlightHost) concurrentSeen = true;
      hostGate.resolve();
      await pnpmGate.promise;
      inFlightPnpm = false;
      events.push('pnpm:end');
      return { code: 0, stdout: `${pinnedPnpm}\n`, stderr: '' };
    }
    if (args[0] === 'plugin' && args[3] === 'add') {
      const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
      manifest.dependencies[ENTRY_PACKAGE] = `file:${release.tarballPath}`;
      manifest.dsh.profile.bundles = [ENTRY_PACKAGE];
      writeFileSync(fx.manifestPath, JSON.stringify(manifest));
      const installed = join(fx.profileDir, 'node_modules', ...ENTRY_PACKAGE.split('/'));
      mkdirSync(installed, { recursive: true });
      writeFileSync(join(installed, 'package.json'), JSON.stringify(release.manifest));
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: foundationDump(), stderr: '' };
  };
  pnpmGate.resolve();
  const dshPath = writeDsh(fx.root);
  const parallelOutcome = await runInit({
    argv: ['--release', release.dir, '--profile', 'heluo-desktop', '--dsh', dshPath, '--pnpm-from-host', '--json'],
    env: fx.env,
    home: fx.home,
    exec: trackingExec,
    timings: true,
  });
  assert.equal(parallelOutcome.code, 0, JSON.stringify(parallelOutcome.result));
  assert.equal(concurrentSeen, true, `expected host and pnpm probes to overlap, saw: ${events.join(', ')}`);
  assert.equal(Number.isInteger(parallelOutcome.result.timings?.host), true);
  assert.equal(Number.isInteger(parallelOutcome.result.timings?.profile), true);

  // 2) Both host and pnpm fail on existing profile: host error takes precedence.
  const bothFail = foundationFixture(t, { hostVersion: '0.0.1', pnpmVersion: '0.0.1' });
  const bothFailOutcome = await bothFail.run(writeFoundationRelease(bothFail.root));
  assert.equal(bothFailOutcome.code, 1);
  assert.equal(bothFailOutcome.result.error?.code, 'HOST_VERSION_UNVERIFIED');

  // 3) Missing profile: host check fails closed BEFORE createProfile is ever invoked.
  const freshRoot = tempRoot(t);
  const freshRelease = writeFoundationRelease(freshRoot);
  const freshHome = join(freshRoot, 'home');
  const freshCalls = [];
  const freshOutcome = await runInit({
    argv: ['--release', freshRelease.dir, '--profile', 'heluo-desktop', '--dsh', writeDsh(freshRoot), '--pnpm-from-host', '--json'],
    env: { DSH_HOME: join(freshHome, '.dsh') },
    home: freshHome,
    exec: async (_bin, args) => {
      freshCalls.push(args);
      return { code: 0, stdout: '0.0.1\n', stderr: '' };
    },
  });
  assert.equal(freshOutcome.code, 1);
  assert.equal(freshOutcome.result.error?.code, 'HOST_VERSION_UNVERIFIED');
  assert.deepEqual(freshCalls, [['--version']], 'must not create a missing profile when host verification fails');
  assert.equal(existsSync(join(freshHome, '.dsh', 'profiles', 'heluo-desktop')), false);
});

// ── 包源（issue #1202）────────────────────────────────────────────────────────

const NPM_DEV = 'https://npm-dev-3a5d.corp.example/api/npm/npm-all/';
const PYPI_DEV = 'https://pypi-dev-6c8a.corp.example/simple';
const NPM_OFFICE = 'https://npm-oa-7d2b.corp.example/api/npm/npm-all/';
// 办公网的 Python 索引用 http：终端要同时得到 trusted-host。
const PYPI_OFFICE = 'http://pypi-oa-9f4e.corp.example/simple';
const SOURCE_ENTRIES = {
  dev: { npmRegistry: NPM_DEV, pythonIndex: PYPI_DEV },
  office: { npmRegistry: NPM_OFFICE, pythonIndex: PYPI_OFFICE },
};
const SOURCE_MARKER = 'heluo-forge installer: package source of the active network; re-run the installer after a network change';
const SOURCE_END_MARKER = 'heluo-forge installer: end package source';
const NPMRC_TEXT = (registry) => `; ${SOURCE_MARKER}\nregistry=${registry}\n; ${SOURCE_END_MARKER}\n`;
const PIP_TEXT = (index, host = null) => `[global]\n# ${SOURCE_MARKER}\nindex-url = ${index}\n${host === null ? '' : `trusted-host = ${host}\n`}# ${SOURCE_END_MARKER}\n`;
/** 用户级两处文件在夹具 home 下的位置：npm 是 `~/.npmrc`，pip 在 Windows 上是 `%APPDATA%\pip\pip.ini`。 */
const userConfigPaths = (fx) => ({
  npmrc: join(fx.home, '.npmrc'),
  pip: process.platform === 'win32' ? join(fx.home, 'AppData', 'Roaming', 'pip', 'pip.ini') : join(fx.home, '.config', 'pip', 'pip.conf'),
});
const PIP_NAME = process.platform === 'win32' ? ['~', 'AppData', 'Roaming', 'pip', 'pip.ini'].join(sep) : '~/.config/pip/pip.conf';
const statusesOf = (outcome) => Object.fromEntries(Object.entries(outcome.result.packageSources.files).map(([file, { status }]) => [file, status]));

/** 带区域入口与两个网络包源的统一配置文件；`mutate` 在包源写入之后改写整个文件。 */
function writePackageSourceRules(packageRoot, { mutate, ...options } = {}) {
  return writeNetworkZoneRules(packageRoot, {
    ...options,
    mutate: (raw) => {
      raw.install.packageSources = {
        dev: { npmRegistry: NPM_DEV, pythonIndex: PYPI_DEV },
        office: { npmRegistry: NPM_OFFICE, pythonIndex: PYPI_OFFICE },
      };
      mutate?.(raw);
    },
  });
}

test('package sources: rules count only when the package sums vouch for the file and every zone names an npm registry and a Python index', (t) => {
  const root = tempRoot(t);
  assert.equal(readPackageSourceRules(root), null, '没有包源的包保持原有行为');
  let sequence = 0;
  const withRules = (options) => {
    const directory = join(root, `sources-${sequence++}`);
    mkdirSync(directory, { recursive: true });
    writePackageSourceRules(directory, options);
    return directory;
  };
  const reason = (options) => readPackageSourceRules(withRules(options))?.reason;
  const set = (path, value) => ({ mutate: (raw) => {
    const steps = path.split('.');
    let at = raw.install.packageSources;
    for (const step of steps.slice(0, -1)) at = at[step];
    at[steps.at(-1)] = value;
  } });
  assert.deepEqual(readPackageSourceRules(withRules({})), { entries: SOURCE_ENTRIES });
  assert.equal(readPackageSourceRules(withRules({ mutate: (raw) => { delete raw.install.packageSources; } })), null, '只有区域入口、没有包源的包不写任何源');
  assert.equal(reason({ digest: HEX('0') }), 'digest-mismatch');
  assert.equal(reason({ sums: false }), 'sums-missing');
  assert.equal(reason({ mutate: (raw) => { raw.install.packageSources = []; } }), 'invalid', '不是对象');
  assert.equal(reason({ mutate: (raw) => { delete raw.install.packageSources.office; } }), 'invalid', '少一个网络');
  assert.equal(reason({ mutate: (raw) => { raw.install.packageSources.dev = { npmRegistry: NPM_DEV }; } }), 'invalid', '一个网络缺了 Python 索引');
  assert.equal(reason({ mutate: (raw) => { raw.install.packageSources.lab = SOURCE_ENTRIES.dev; } }), 'invalid', '未知的网络');
  // 内嵌凭据的地址用拼接构造：扫描器会把 `scheme://user:pass@host` 字面量当凭据。
  const withCredentials = ['https://', ['svc-user', 'svc-pass'].join(':'), '@npm-dev-3a5d.corp.example/'].join('');
  for (const url of ['ftp://npm-dev-3a5d.corp.example/repository', 'npm-dev-3a5d.corp.example', 'https://npm-dev-3a5d.corp.example?x=1',
    'https://npm-dev-3a5d.corp.example/#a', withCredentials, '', 42]) {
    assert.equal(reason(set('dev.npmRegistry', url)), 'invalid', String(url));
  }
  // 地址带路径是聚合入口的正常形态，http 也收：pip 那一份的 trusted-host 由安装器补。
  const http = readPackageSourceRules(withRules(set('dev.pythonIndex', 'http://pypi-dev-6c8a.corp.example/simple'))).entries.dev;
  assert.deepEqual(http, { npmRegistry: NPM_DEV, pythonIndex: 'http://pypi-dev-6c8a.corp.example/simple' });
  assert.ok(Object.isFrozen(http), '读出的规则不可改');
});

test('package sources: a file takes the marked lines beside the user’s own lines, follows a network change on the marked lines alone, and gives way to the installer in the profile', () => {
  const npmrc = (text, registry, options = {}) => packageSourceConfigText({ text, body: [`registry=${registry}`], comment: ';', key: 'registry', ...options });
  const pipconf = (text, index, host = null) => packageSourceConfigText({
    text, body: [`index-url = ${index}`, ...(host === null ? [] : [`trusted-host = ${host}`])], comment: '#', key: 'index-url', section: 'global',
  });
  const OFFICE_HOST = 'pypi-oa-9f4e.corp.example';

  // 新文件：标记行加地址；pip 的带 [global] 小节，http 的索引多一行 trusted-host。
  assert.deepEqual(npmrc(null, NPM_DEV), { text: NPMRC_TEXT(NPM_DEV) });
  assert.deepEqual(pipconf(null, PYPI_DEV), { text: PIP_TEXT(PYPI_DEV) });
  assert.deepEqual(pipconf(null, PYPI_OFFICE, OFFICE_HOST), { text: PIP_TEXT(PYPI_OFFICE, OFFICE_HOST) });
  // 同一网络再写一次：没有改动，不落盘。
  assert.deepEqual(npmrc(NPMRC_TEXT(NPM_DEV), NPM_DEV), { text: null });
  assert.deepEqual(pipconf(PIP_TEXT(PYPI_OFFICE, OFFICE_HOST), PYPI_OFFICE, OFFICE_HOST), { text: null });
  // 换网：只换带标记的行；换到 https 的网络时 trusted-host 随之撤掉。
  assert.deepEqual(npmrc(NPMRC_TEXT(NPM_DEV), NPM_OFFICE), { text: NPMRC_TEXT(NPM_OFFICE) });
  assert.deepEqual(pipconf(PIP_TEXT(PYPI_DEV), PYPI_OFFICE, OFFICE_HOST), { text: PIP_TEXT(PYPI_OFFICE, OFFICE_HOST) });
  assert.deepEqual(pipconf(PIP_TEXT(PYPI_OFFICE, OFFICE_HOST), PYPI_DEV), { text: PIP_TEXT(PYPI_DEV) });

  // 用户自己的行：已有 registry、index-url 就保留，文件一个字节都不动，不看它指向哪里。
  const ownNpmrc = '; 公司镜像\nregistry=https://npm.corp.example/repository/npm\n';
  const ownPip = '[global]\nindex-url = https://pypi.corp.example/simple\n\n[install]\nindex-url = https://wheels.corp.example/simple\n';
  assert.deepEqual(npmrc(ownNpmrc, NPM_DEV), { kept: true });
  assert.deepEqual(pipconf(ownPip, PYPI_DEV), { kept: true });
  // 只有某条命令自己的小节配了 index-url，也算配过。
  assert.deepEqual(pipconf('[install]\nindex-url = https://wheels.corp.example/simple\n', PYPI_DEV), { kept: true });
  // 注释掉的 registry 行不算配过；大小写不同的键算。
  assert.deepEqual(npmrc('; registry=https://registry.npmjs.org/\n', NPM_DEV), { text: `; registry=https://registry.npmjs.org/\n${NPMRC_TEXT(NPM_DEV)}` });
  assert.deepEqual(npmrc('Registry = https://registry.npmjs.org/\n', NPM_DEV), { kept: true });

  // 没有冲突时追加在文件末尾：用户原有的行与其换行符原样保留，末行缺的换行符补上，新行跟随文件的换行符。
  assert.equal(npmrc('prefix-cache=/tmp/cache\r\n', NPM_DEV).text, `prefix-cache=/tmp/cache\r\n${NPMRC_TEXT(NPM_DEV).replaceAll('\n', '\r\n')}`);
  assert.equal(npmrc('always-true', NPM_DEV).text, `always-true\n${NPMRC_TEXT(NPM_DEV)}`);
  // pip 写在 [global] 小节内、下一个小节标题之前；没有 [global] 时补一个小节。
  const pipFile = '# company defaults\n[global]\ntimeout = 30\n\n[install]\nuser = me\n';
  assert.equal(pipconf(pipFile, PYPI_DEV).text, `# company defaults\n[global]\ntimeout = 30\n\n# ${SOURCE_MARKER}\nindex-url = ${PYPI_DEV}\n# ${SOURCE_END_MARKER}\n[install]\nuser = me\n`);
  assert.equal(pipconf('[install]\nuser = me\n', PYPI_DEV).text, `[install]\nuser = me\n${PIP_TEXT(PYPI_DEV)}`);

  // profile 的 .npmrc 由安装器说了算：已有的 registry 行让位，别的行与它们的换行符不动。
  const profile = 'a=1\r\nregistry=https://registry.npmjs.org/\nb=2\n';
  const owned = `a=1\r\nb=2\n; ${SOURCE_MARKER}\r\nregistry=${NPM_DEV}\r\n; ${SOURCE_END_MARKER}\r\n`;
  assert.equal(npmrc(profile, NPM_DEV, { own: true }).text, owned);
  assert.deepEqual(npmrc(owned, NPM_DEV, { own: true }), { text: null });
  assert.equal(npmrc(owned, NPM_OFFICE, { own: true }).text, `a=1\r\nb=2\n; ${SOURCE_MARKER}\r\nregistry=${NPM_OFFICE}\r\n; ${SOURCE_END_MARKER}\r\n`);
  // 结束标记之后的用户非冲突行原样保留；但同小节内若已有用户自定义 trusted-host，切换到 HTTP 索引时不能写出重复键。
  const withOwn = `${NPMRC_TEXT(NPM_DEV)}//npm-oa-7d2b.corp.example/:always-auth=true\n`;
  assert.equal(npmrc(withOwn, NPM_OFFICE).text, `${NPMRC_TEXT(NPM_OFFICE)}//npm-oa-7d2b.corp.example/:always-auth=true\n`);
  const withAdjacentTrustedHost = `${PIP_TEXT(PYPI_DEV)}trusted-host = other.corp.example\n`;
  assert.deepEqual(pipconf(withAdjacentTrustedHost, PYPI_OFFICE, OFFICE_HOST), { conflict: 'trusted-host' });
  assert.deepEqual(pipconf(withAdjacentTrustedHost, PYPI_DEV), { text: null });
  // 不同小节里的 trusted-host 与 [global] 不冲突。
  const trustedHostInInstall = `[install]\ntrusted-host = other.corp.example\n`;
  assert.equal(pipconf(trustedHostInInstall, PYPI_OFFICE, OFFICE_HOST).text, `${trustedHostInInstall}${PIP_TEXT(PYPI_OFFICE, OFFICE_HOST)}`);
  // pip 合法的冒号写法与带注释的小节头都能识别，不重复写入 index-url 或 [global]。
  assert.deepEqual(pipconf('[global]\nindex-url: https://custom.corp.example/simple\n', PYPI_DEV), { kept: true });
  const commentedGlobal = '[global] # settings\ntimeout = 30\n';
  const afterCommented = pipconf(commentedGlobal, PYPI_DEV).text;
  assert.equal(afterCommented, `[global] # settings\ntimeout = 30\n# ${SOURCE_MARKER}\nindex-url = ${PYPI_DEV}\n# ${SOURCE_END_MARKER}\n`);
  assert.equal(pipconf(afterCommented, PYPI_OFFICE, OFFICE_HOST).text, `[global] # settings\ntimeout = 30\n# ${SOURCE_MARKER}\nindex-url = ${PYPI_OFFICE}\ntrusted-host = ${OFFICE_HOST}\n# ${SOURCE_END_MARKER}\n`);
  // 兼容旧版单行标记：换网或重跑时自动补齐结束标记，且按工具键集停止（不误删紧随其后的其他键）。
  const legacyNpm = `; ${SOURCE_MARKER}\nregistry=${NPM_DEV}\ntrusted-host = keep.corp.example\n`;
  assert.equal(
    npmrc(legacyNpm, NPM_OFFICE, { managedKeys: ['registry'] }).text,
    `${NPMRC_TEXT(NPM_OFFICE)}trusted-host = keep.corp.example\n`,
  );
  // 受管标记按小节匹配：[install] 里的标记不能劫持 [global]。
  const markerInInstall = `[install]\n# ${SOURCE_MARKER}\n# ${SOURCE_END_MARKER}\n`;
  assert.deepEqual(pipconf(markerInInstall, PYPI_DEV), { text: `${markerInInstall}${PIP_TEXT(PYPI_DEV)}` });
});

test('package sources: the profile .npmrc is in place before the first package fetch of the install, and the user-level files follow on the successful path', async (t) => {
  const office = zoneFetch({ [ZONE_OFFICE]: 200 });
  const fx = foundationFixture(t, { fetchImpl: office.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  const suite = writeFoundationSuite(fx, join(fx.root, 'sources-suite'));
  fx.dump(suiteFoundationDump('0.2.0'));
  writePackageSourceRules(fx.root);
  const paths = { profileNpmrc: join(resolve(fx.profileDir), '.npmrc'), ...userConfigPaths(fx) };
  const sourcesOf = (zone, npmRegistry, pythonIndex, host = null) => ({
    zone, npmRegistry, pythonIndex,
    files: {
      profileNpmrc: { status: 'written', path: paths.profileNpmrc },
      npmrc: { status: 'written', path: paths.npmrc },
      pip: { status: 'written', path: paths.pip, ...(host === null ? {} : { trustedHost: host }) },
    },
  });
  // 离线随包插件安装期间不得提前写入 profile/.npmrc（issue #1252）；工具链已退役，profile/.npmrc 在成功收尾落盘。
  const npmrcAtFetch = [];
  fx.useInstaller((input) => runInit({
    ...input,
    exec: async (bin, args, options) => {
      if (args[0] === 'plugin' && args[3] === 'add') {
        npmrcAtFetch.push([args.includes('@cli-tools/iam') ? 'toolchain' : 'plugin', existsSync(paths.profileNpmrc) ? readFileSync(paths.profileNpmrc, 'utf8') : null]);
      }
      return input.exec(bin, args, options);
    },
  }));

  // 演练只预告三处文件，不落盘，也不为包源发出请求。
  const rehearsal = await fx.run(release, '--engineering', suite.dir, '--dry-run');
  assert.equal(rehearsal.code, 0, JSON.stringify(rehearsal.result));
  assert.deepEqual(rehearsal.result.packageSources, {
    zone: 'office', npmRegistry: NPM_OFFICE, pythonIndex: PYPI_OFFICE,
    files: {
      profileNpmrc: { status: 'pending', path: paths.profileNpmrc },
      npmrc: { status: 'pending', path: paths.npmrc },
      pip: { status: 'pending', path: paths.pip, trustedHost: 'pypi-oa-9f4e.corp.example' },
    },
  });
  assert.ok(rehearsal.lines.includes(`dry-run：安装完成后会把 office 网络的 npm 源与 Python 包索引写入 profile/.npmrc、~/.npmrc 与 ${PIP_NAME}`), JSON.stringify(rehearsal.lines));
  for (const path of Object.values(paths)) assert.equal(existsSync(path), false, path);
  assert.deepEqual(npmrcAtFetch, []);
  const probed = office.calls.length;

  const first = await fx.run(release, '--engineering', suite.dir);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.equal(first.result.status, 'installed');
  assert.equal(first.result.toolchain?.status, 'retired');
  assert.deepEqual([...new Set(npmrcAtFetch.map(([fetch]) => fetch))].sort(), ['plugin']);
  for (const [fetch, npmrc] of npmrcAtFetch) assert.equal(npmrc, null, `${fetch} 取包时不得提前写入 profile/.npmrc`);
  assert.equal(readFileSync(paths.profileNpmrc, 'utf8'), NPMRC_TEXT(NPM_OFFICE));
  assert.equal(readFileSync(paths.npmrc, 'utf8'), NPMRC_TEXT(NPM_OFFICE));
  assert.equal(readFileSync(paths.pip, 'utf8'), PIP_TEXT(PYPI_OFFICE, 'pypi-oa-9f4e.corp.example'), 'http 的索引带 trusted-host');
  if (process.platform !== 'win32') {
    for (const path of [paths.npmrc, paths.pip]) assert.equal(statSync(path).mode & 0o777, 0o600, `${path} 新建为 0600`);
  }
  assert.deepEqual(first.result.packageSources, sourcesOf('office', NPM_OFFICE, PYPI_OFFICE, 'pypi-oa-9f4e.corp.example'));
  assert.ok(first.lines.includes('包源：已把 office 网络的 npm 源写入 profile/.npmrc'), JSON.stringify(first.lines));
  assert.ok(first.lines.includes('包源：已把 office 网络的 npm 源写入 ~/.npmrc'));
  assert.ok(first.lines.includes(`包源：已把 office 网络的 Python 包索引写入 ${PIP_NAME}`));
  assert.deepEqual(first.warnings.filter((line) => line.includes('包源')), []);
  // 整次安装只为判定区域发过请求：两个入口各一次。写入包源不发任何请求。
  assert.deepEqual(office.calls.slice(probed), [`${ZONE_DEV}/`, `${ZONE_OFFICE}/`]);

  // 原样重跑：三处都是「已是这一网络的源」，文件字节不变，也不重新探测。
  const before = Object.fromEntries(Object.entries(paths).map(([name, path]) => [name, readFileSync(path)]));
  const again = await fx.run(release, '--engineering', suite.dir);
  assert.equal(again.result.status, 'already-installed');
  assert.deepEqual(statusesOf(again), { profileNpmrc: 'unchanged', npmrc: 'unchanged', pip: 'unchanged' });
  assert.deepEqual(Object.fromEntries(Object.entries(paths).map(([name, path]) => [name, readFileSync(path)])), before);
  assert.equal(office.calls.length, probed + 2);

  // 用户之后自己添的行，在换网重跑时原样保留：只改带标记的行。
  writeFileSync(paths.npmrc, `${before.npmrc}update-notifier=false\n`);
  writeFileSync(paths.pip, `${before.pip}timeout = 30\n`);
  const moved = await fx.run(release, '--engineering', suite.dir, '--network-zone', 'dev');
  assert.equal(moved.code, 0, JSON.stringify(moved.result));
  assert.deepEqual(statusesOf(moved), { profileNpmrc: 'written', npmrc: 'written', pip: 'written' });
  assert.equal(readFileSync(paths.profileNpmrc, 'utf8'), NPMRC_TEXT(NPM_DEV));
  assert.equal(readFileSync(paths.npmrc, 'utf8'), `${NPMRC_TEXT(NPM_DEV)}update-notifier=false\n`);
  assert.equal(readFileSync(paths.pip, 'utf8'), `${PIP_TEXT(PYPI_DEV)}timeout = 30\n`, '换到 https 的索引后 trusted-host 撤掉');
  assert.equal(Object.hasOwn(moved.result.packageSources.files.pip, 'trustedHost'), false);
  assert.equal(office.calls.length, probed + 2, '--network-zone 指定后不探测');
});

test('package sources: a source the user configured stays byte for byte with a line in the log and no warning, and no zone means no file', async (t) => {
  const down = zoneFetch({ [ZONE_DEV]: unresolved, [ZONE_OFFICE]: refused });
  const fx = foundationFixture(t, { fetchImpl: down.fetchImpl });
  const release = writeFoundationRelease(fx.root);
  writePackageSourceRules(fx.root);
  const paths = { profileNpmrc: join(resolve(fx.profileDir), '.npmrc'), ...userConfigPaths(fx) };
  // 区域判不出来时阻断：三处都不写。
  const blocked = await fx.run(release);
  assert.equal(blocked.result.error?.code, 'NETWORK_ZONE_UNDETERMINED');
  for (const path of Object.values(paths)) assert.equal(existsSync(path), false, path);

  // 用户已配过源：自己的文件一个字节不动，安装日志记一笔，不出告警。
  const ownNpmrc = '; company mirror\nregistry=https://npm.corp.example/repository/npm\n';
  const ownPip = '[global]\nindex-url = https://pypi.corp.example/simple\n\n[install]\nuser = me\n';
  mkdirSync(dirname(paths.pip), { recursive: true });
  writeFileSync(paths.npmrc, ownNpmrc);
  writeFileSync(paths.pip, ownPip);
  const rehearsal = await fx.run(release, '--network-zone', 'dev', '--dry-run');
  assert.equal(rehearsal.code, 0, JSON.stringify(rehearsal.result));
  assert.ok(rehearsal.lines.includes('dry-run：~/.npmrc 已有用户自己的 registry，安装后保留不改'), JSON.stringify(rehearsal.lines));
  assert.ok(rehearsal.lines.includes(`dry-run：${PIP_NAME} 已有用户自己的 index-url，安装后保留不改`));
  assert.equal(existsSync(paths.profileNpmrc), false, '演练不写');
  assert.equal(readFileSync(paths.npmrc, 'utf8'), ownNpmrc);

  const kept = await fx.run(release, '--network-zone', 'dev');
  assert.equal(kept.code, 0, JSON.stringify(kept.result));
  assert.equal(readFileSync(paths.npmrc, 'utf8'), ownNpmrc);
  assert.equal(readFileSync(paths.pip, 'utf8'), ownPip);
  // profile 的 .npmrc 是安装器自己的文件：用户级配过什么，它照写当前网络的源。
  assert.equal(readFileSync(paths.profileNpmrc, 'utf8'), NPMRC_TEXT(NPM_DEV));
  assert.deepEqual(statusesOf(kept), { profileNpmrc: 'written', npmrc: 'kept', pip: 'kept' });
  assert.ok(kept.lines.includes('包源：~/.npmrc 已有用户自己的 registry，保留未改（dev 网络的企业 npm 源未写入）'), JSON.stringify(kept.lines));
  assert.ok(kept.lines.includes(`包源：${PIP_NAME} 已有用户自己的 index-url，保留未改（dev 网络的企业 Python 包索引未写入）`));
  assert.deepEqual(kept.warnings.filter((line) => line.includes('包源')), [], '保留用户的源不是告警');
  assert.deepEqual(down.calls, [`${ZONE_DEV}/`, `${ZONE_OFFICE}/`], '只有最初那次自动判定探测过；--network-zone 指定后不探测，包源这一步也不发请求');
});

test('package sources: a failed install writes nothing user-level, and a zone that cannot be recorded leaves the user-level files alone', async (t) => {
  const office = zoneFetch({ [ZONE_OFFICE]: 200 });
  const failing = foundationFixture(t, { fetchImpl: office.fetchImpl });
  const release = writeFoundationRelease(failing.root);
  writePackageSourceRules(failing.root);
  const failingPaths = userConfigPaths(failing);
  // 区域已判定、随后安装失败：提前写入的 profile .npmrc 会回滚，用户级的两处不写。
  failing.rejectNext.add(release.tarballPath);
  const failed = await failing.run(release);
  assert.equal(failed.code, 1);
  assert.equal(failed.result.error?.code, 'INSTALL_FAILED');
  assert.equal(existsSync(join(failing.profileDir, '.npmrc')), false, '安装失败后回滚新写入的 profile .npmrc');
  for (const path of Object.values(failingPaths)) assert.equal(existsSync(path), false, `${path} 不写`);

  // 记录写不出来时区域按未判定回报：底座不认这个网络，回滚 profile .npmrc 且不写入用户级两处。
  const fx = foundationFixture(t, { fetchImpl: office.fetchImpl });
  const plain = writeFoundationRelease(fx.root);
  assert.equal((await fx.run(plain)).code, 0, '先在不带规则的情况下装好');
  mkdirSync(join(fx.profileDir, NETWORK_ZONE_RECORD_FILE));
  writePackageSourceRules(fx.root);
  const paths = userConfigPaths(fx);
  const outcome = await fx.run(plain);
  assert.equal(outcome.result.status, 'already-installed');
  assert.deepEqual(outcome.result.networkZone, { zone: null, recorded: false, probes: { dev: 'tcp', office: 'http-200' } });
  assert.equal(Object.hasOwn(outcome.result, 'packageSources'), false);
  assert.equal(existsSync(join(fx.profileDir, '.npmrc')), false, '区域记录失败后回滚新写入的 profile .npmrc');
  for (const path of Object.values(paths)) assert.equal(existsSync(path), false, `${path} 不写`);
});

test('package sources: invalid rules block the install like invalid zone rules, and a package with zones alone writes no source', async (t) => {
  const network = zoneFetch();
  const broken = foundationFixture(t, { fetchImpl: network.fetchImpl });
  writePackageSourceRules(broken.root, { mutate: (raw) => { raw.install.packageSources.office.pythonIndex = 'ftp://pypi-oa-9f4e.corp.example/simple'; } });
  const releaseBroken = writeFoundationRelease(broken.root);
  const blocked = await broken.run(releaseBroken, '--network-zone', 'office');
  assert.equal(blocked.code, 1);
  assert.equal(blocked.result.error?.code, 'PACKAGE_SOURCE_RULES_INVALID');
  assert.match(blocked.result.error?.message ?? '', new RegExp(`${ENTERPRISE_CONFIG_FILE} 的包源条目不可用（invalid）`));
  assert.equal(broken.packageCalls.length, 0, '规则无效时不得安装任何插件');
  assert.equal(existsSync(join(broken.profileDir, '.npmrc')), false);
  assert.deepEqual(network.calls, [], '规则无效时不探测');
  // 演练对无效规则只告警，结论里没有包源。
  const dryBroken = await broken.run(releaseBroken, '--dry-run');
  assert.equal(dryBroken.code, 0, JSON.stringify(dryBroken.result));
  assert.ok(dryBroken.warnings.includes(`warn: 员工包的${ENTERPRISE_CONFIG_FILE} 的包源条目不可用（invalid），演练未计入包源。`), JSON.stringify(dryBroken.warnings));
  assert.equal(Object.hasOwn(dryBroken.result, 'packageSources'), false);
  assert.deepEqual(network.calls, [`${ZONE_DEV}/`, `${ZONE_OFFICE}/`], '演练照常为判定区域探测，包源不另发请求');

  // 只有区域入口、没有包源的包：不写任何源，结论里也没有这一节。
  const plain = foundationFixture(t);
  writeNetworkZoneRules(plain.root);
  const outcome = await plain.run(writeFoundationRelease(plain.root), '--network-zone', 'office');
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.equal(Object.hasOwn(outcome.result, 'packageSources'), false);
  assert.equal(existsSync(join(plain.profileDir, '.npmrc')), false);
  assert.equal(existsSync(join(plain.home, '.npmrc')), false);
});

test('package sources: the user-level files are the ones the package managers read, a file or directory named by the environment wins, and a null device is left alone', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  writePackageSourceRules(fx.root);
  const npmrc = join(fx.home, 'npmrc-managed');
  const pip = process.platform === 'win32' ? join(fx.home, 'pip-managed', 'pip', 'pip.ini') : join(fx.home, 'xdg', 'pip', 'pip.conf');
  fx.useInstaller((input) => runInit({
    ...input,
    env: {
      ...input.env, npm_config_userconfig: npmrc,
      ...(process.platform === 'win32' ? { APPDATA: join(fx.home, 'pip-managed') } : { XDG_CONFIG_HOME: join(fx.home, 'xdg') }),
    },
  }));
  const located = await fx.run(release, '--network-zone', 'dev');
  assert.equal(located.code, 0, JSON.stringify(located.result));
  assert.deepEqual(located.result.packageSources.files, {
    profileNpmrc: { status: 'written', path: join(resolve(fx.profileDir), '.npmrc') },
    npmrc: { status: 'written', path: npmrc },
    pip: { status: 'written', path: pip },
  });
  assert.equal(readFileSync(npmrc, 'utf8'), NPMRC_TEXT(NPM_DEV));
  assert.equal(readFileSync(pip, 'utf8'), PIP_TEXT(PYPI_DEV));
  const defaults = userConfigPaths(fx);
  for (const path of Object.values(defaults)) assert.equal(existsSync(path), false, `${path}：环境指明了别的文件时，默认位置不写`);
  assert.ok(located.lines.includes('包源：已把 dev 网络的 npm 源写入 ~/npmrc-managed'), JSON.stringify(located.lines));

  // 相对路径取决于各进程的工作目录，安装器写的未必是包管理器运行时读的那一个：这样的值不算数，写默认位置。
  const relative = foundationFixture(t);
  writePackageSourceRules(relative.root);
  relative.useInstaller((input) => runInit({
    ...input,
    env: {
      ...input.env, npm_config_userconfig: 'npmrc-relative', PIP_CONFIG_FILE: 'pip-relative.conf',
      ...(process.platform === 'win32' ? { APPDATA: 'appdata-relative' } : { XDG_CONFIG_HOME: 'xdg-relative' }),
    },
  }));
  const defaulted = await relative.run(writeFoundationRelease(relative.root), '--network-zone', 'office');
  assert.equal(defaulted.code, 0, JSON.stringify(defaulted.result));
  assert.deepEqual(
    Object.fromEntries(Object.entries(defaulted.result.packageSources.files).map(([file, { path }]) => [file, path])),
    { profileNpmrc: join(resolve(relative.profileDir), '.npmrc'), npmrc: join(relative.home, '.npmrc'), pip: userConfigPaths(relative).pip },
  );
  assert.equal(readFileSync(userConfigPaths(relative).pip, 'utf8'), PIP_TEXT(PYPI_OFFICE, 'pypi-oa-9f4e.corp.example'));

  // 环境把 pip 的配置指到空设备上，是明确不要 pip 配置：安装器不另写一份，照常完成安装。
  const optedOut = foundationFixture(t);
  writePackageSourceRules(optedOut.root);
  optedOut.useInstaller((input) => runInit({ ...input, env: { ...input.env, PIP_CONFIG_FILE: process.platform === 'win32' ? 'NUL' : '/dev/null' } }));
  const outcome = await optedOut.run(writeFoundationRelease(optedOut.root), '--network-zone', 'office');
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.deepEqual(statusesOf(outcome), { profileNpmrc: 'written', npmrc: 'written', pip: 'skipped' });
  assert.ok(outcome.lines.some((line) => line.startsWith('包源：') && line.endsWith('被环境变量指到空设备，安装器未写入')), JSON.stringify(outcome.lines));
  assert.equal(existsSync(userConfigPaths(optedOut).pip), false);

  // npm_config_userconfig 与 pnpm_config_userconfig 指向不同绝对路径时两份都写。
  const dual = foundationFixture(t);
  writePackageSourceRules(dual.root);
  const npmFile = join(dual.home, 'npm-user.npmrc');
  const pnpmFile = join(dual.home, 'pnpm-user.npmrc');
  dual.useInstaller((input) => runInit({
    ...input,
    env: { ...input.env, npm_config_userconfig: npmFile, pnpm_config_userconfig: pnpmFile },
  }));
  const dualOutcome = await dual.run(writeFoundationRelease(dual.root), '--network-zone', 'dev');
  assert.equal(dualOutcome.code, 0, JSON.stringify(dualOutcome.result));
  assert.deepEqual(statusesOf(dualOutcome), { profileNpmrc: 'written', npmrc: 'written', pnpmNpmrc: 'written', pip: 'written' });
  assert.equal(readFileSync(npmFile, 'utf8'), NPMRC_TEXT(NPM_DEV));
  assert.equal(readFileSync(pnpmFile, 'utf8'), NPMRC_TEXT(NPM_DEV));
});

test('package sources: a file the installer cannot write is reported and the install still succeeds; a linked file is written through its link and keeps its mode', async (t) => {
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  writePackageSourceRules(fx.root);
  const paths = userConfigPaths(fx);
  // ~/.npmrc 的位置被目录占住：写不进去，告警说明，安装照常完成。
  mkdirSync(paths.npmrc);
  // pip 的配置文件是符号链接：经链接写到它指向的文件，原权限保留。
  mkdirSync(dirname(paths.pip), { recursive: true });
  const target = join(fx.home, 'dotfiles', 'pip.conf');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, '[global]\ntimeout = 30\n', { mode: 0o644 });
  if (process.platform === 'win32') renameSync(target, paths.pip);
  else symlinkSync(target, paths.pip);
  const outcome = await fx.run(release, '--network-zone', 'dev');
  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  assert.deepEqual(statusesOf(outcome), { profileNpmrc: 'written', npmrc: 'failed', pip: 'written' });
  assert.equal(outcome.result.packageSources.files.npmrc.reason, 'unreadable');
  assert.ok(outcome.warnings.includes('warn: 包源写入失败（~/.npmrc：unreadable），这一网络的源没有写进该文件；仍用原有源取包的是：npm 与 pnpm。请检查该文件是否可写后重跑本安装器。'), JSON.stringify(outcome.warnings));
  const written = process.platform === 'win32' ? paths.pip : target;
  assert.equal(lstatSync(paths.pip).isSymbolicLink(), process.platform !== 'win32', '链接本身不被换成普通文件');
  assert.equal(readFileSync(written, 'utf8'), `[global]\ntimeout = 30\n# ${SOURCE_MARKER}\nindex-url = ${PYPI_DEV}\n# ${SOURCE_END_MARKER}\n`, '用户自己的行在前，包源行写在小节内');
  if (process.platform !== 'win32') assert.equal(statSync(written).mode & 0o777, 0o644, '已有文件的权限保留');
  assert.deepEqual(readdirSync(dirname(written)).filter((name) => name.endsWith('.tmp')), [], '不留临时文件');
});

test('package sources: pip config respects colon index-url, section comments, avoids duplicate trusted-host, and stays valid for Python configparser', async (t) => {
  const parseWithPython = (filePath) => {
    const py = spawnSync('python3', ['-c', 'import configparser, json, sys; cp = configparser.RawConfigParser(); cp.read(sys.argv[1], encoding="utf-8"); print(json.dumps({s: dict(cp.items(s)) for s in cp.sections()}))', filePath], { encoding: 'utf8' });
    if (py.error?.code === 'ENOENT') return null;
    assert.equal(py.status, 0, `Python configparser 应能严格解析 ${filePath}：${py.stderr}`);
    return JSON.parse(py.stdout);
  };

  // 场景 1：冒号写法的 index-url 应被识别为用户自定义源，原样保留。
  const colonFx = foundationFixture(t);
  writePackageSourceRules(colonFx.root);
  const colonPip = userConfigPaths(colonFx).pip;
  mkdirSync(dirname(colonPip), { recursive: true });
  const colonOriginal = '[global]\nindex-url: https://custom.corp.example/simple\n';
  writeFileSync(colonPip, colonOriginal);
  const colonOut = await colonFx.run(writeFoundationRelease(colonFx.root), '--network-zone', 'office');
  assert.equal(colonOut.code, 0, JSON.stringify(colonOut.result));
  assert.equal(colonOut.result.packageSources.files.pip.status, 'kept');
  assert.equal(readFileSync(colonPip, 'utf8'), colonOriginal);
  const colonParsed = parseWithPython(colonPip);
  if (colonParsed !== null) assert.equal(colonParsed.global['index-url'], 'https://custom.corp.example/simple');

  // 场景 2：[global] 带尾注：首次安装、换网（HTTPS -> HTTP）与重跑都不产生重复小节。
  const commentFx = foundationFixture(t);
  const commentRelease = writeFoundationRelease(commentFx.root);
  writePackageSourceRules(commentFx.root);
  const commentPip = userConfigPaths(commentFx).pip;
  mkdirSync(dirname(commentPip), { recursive: true });
  writeFileSync(commentPip, '[global] # settings\ntimeout = 30\n');
  const first = await commentFx.run(commentRelease, '--network-zone', 'dev');
  assert.equal(first.code, 0, JSON.stringify(first.result));
  assert.equal(first.result.packageSources.files.pip.status, 'written');
  const firstParsed = parseWithPython(commentPip);
  if (firstParsed !== null) assert.equal(firstParsed.global['index-url'], PYPI_DEV);

  const switched = await commentFx.run(commentRelease, '--network-zone', 'office');
  assert.equal(switched.code, 0, JSON.stringify(switched.result));
  assert.equal(switched.result.packageSources.files.pip.status, 'written');
  const switchedParsed = parseWithPython(commentPip);
  if (switchedParsed !== null) {
    assert.equal(switchedParsed.global['index-url'], PYPI_OFFICE);
    assert.equal(switchedParsed.global['trusted-host'], 'pypi-oa-9f4e.corp.example');
  }

  const rerun = await commentFx.run(commentRelease, '--network-zone', 'office');
  assert.equal(rerun.code, 0, JSON.stringify(rerun.result));
  assert.equal(rerun.result.packageSources.files.pip.status, 'unchanged');
  parseWithPython(commentPip);

  // 场景 3：[global] 已有用户 trusted-host，安装 HTTP 索引时拒绝重复写入并保留原文件。
  const hostFx = foundationFixture(t);
  writePackageSourceRules(hostFx.root);
  const hostPip = userConfigPaths(hostFx).pip;
  mkdirSync(dirname(hostPip), { recursive: true });
  const hostOriginal = '[global]\ntrusted-host = other.corp.example\n';
  writeFileSync(hostPip, hostOriginal);
  const hostOut = await hostFx.run(writeFoundationRelease(hostFx.root), '--network-zone', 'office');
  assert.equal(hostOut.code, 0, JSON.stringify(hostOut.result));
  assert.equal(hostOut.result.packageSources.files.pip.status, 'failed');
  assert.equal(hostOut.result.packageSources.files.pip.reason, 'conflicting-trusted-host');
  assert.equal(readFileSync(hostPip, 'utf8'), hostOriginal, '无法安全合并时原文件逐字节不变');
  const hostParsed = parseWithPython(hostPip);
  if (hostParsed !== null) assert.equal(hostParsed.global['trusted-host'], 'other.corp.example');
});

test('package sources: profile .npmrc never overwrites user ~/.npmrc through symlink or shared path, while user symlinks remain supported', async (t) => {
  if (process.platform !== 'win32') {
    // profile/.npmrc 链接到用户 ~/.npmrc：禁止穿透覆盖用户自定义 registry，且用户级回执准确报 kept。
    const fx = foundationFixture(t);
    writePackageSourceRules(fx.root);
    const userNpmrc = userConfigPaths(fx).npmrc;
    const customContent = 'registry=https://custom.corp.example/\n';
    writeFileSync(userNpmrc, customContent, { mode: 0o600 });
    const profileNpmrc = join(resolve(fx.profileDir), '.npmrc');
    mkdirSync(dirname(profileNpmrc), { recursive: true });
    symlinkSync(userNpmrc, profileNpmrc);
    const out = await fx.run(writeFoundationRelease(fx.root), '--network-zone', 'office');
    assert.equal(out.code, 0, JSON.stringify(out.result));
    assert.equal(readFileSync(userNpmrc, 'utf8'), customContent, '用户自定义源必须逐字节不变');
    assert.equal(out.result.packageSources.files.profileNpmrc.status, 'failed');
    assert.equal(out.result.packageSources.files.profileNpmrc.reason, 'symlink-target-forbidden');
    assert.equal(out.result.packageSources.files.npmrc.status, 'kept');

    // 用户级 ~/.npmrc 自身为符号链接（profile/.npmrc 为普通文件）仍正常经链接写入。
    const userLinkFx = foundationFixture(t);
    writePackageSourceRules(userLinkFx.root);
    const dotNpmrc = join(userLinkFx.home, 'dotfiles', '.npmrc');
    mkdirSync(dirname(dotNpmrc), { recursive: true });
    writeFileSync(dotNpmrc, 'always-auth=false\n', { mode: 0o644 });
    symlinkSync(dotNpmrc, userConfigPaths(userLinkFx).npmrc);
    const userLinkOut = await userLinkFx.run(writeFoundationRelease(userLinkFx.root), '--network-zone', 'dev');
    assert.equal(userLinkOut.code, 0, JSON.stringify(userLinkOut.result));
    assert.equal(userLinkOut.result.packageSources.files.profileNpmrc.status, 'written');
    assert.equal(userLinkOut.result.packageSources.files.npmrc.status, 'written');
    assert.equal(readFileSync(dotNpmrc, 'utf8'), `always-auth=false\n${NPMRC_TEXT(NPM_DEV)}`);
    assert.equal(statSync(dotNpmrc).mode & 0o777, 0o644);
  }

  // 环境变量把用户级 npmrc 指到 profile/.npmrc 同一路径时，也禁止按 own 规则覆盖用户源。
  const sharedFx = foundationFixture(t);
  writePackageSourceRules(sharedFx.root);
  const sharedPath = join(resolve(sharedFx.profileDir), '.npmrc');
  mkdirSync(dirname(sharedPath), { recursive: true });
  const sharedContent = 'registry=https://custom.corp.example/\n';
  writeFileSync(sharedPath, sharedContent);
  sharedFx.useInstaller((input) => runInit({ ...input, env: { ...input.env, npm_config_userconfig: sharedPath } }));
  const sharedOut = await sharedFx.run(writeFoundationRelease(sharedFx.root), '--network-zone', 'office');
  assert.equal(sharedOut.code, 0, JSON.stringify(sharedOut.result));
  assert.equal(readFileSync(sharedPath, 'utf8'), sharedContent);
  assert.equal(sharedOut.result.packageSources.files.profileNpmrc.status, 'failed');
  assert.equal(sharedOut.result.packageSources.files.profileNpmrc.reason, 'shared-with-user-config');
  assert.equal(sharedOut.result.packageSources.files.npmrc.status, 'kept');
});

test('package sources: late-stage failure rolls back profile .npmrc and leaves no user-level files behind, and retry succeeds', async (t) => {
  // 准备未选择插件市场的旧 profile，三处包源配置均不存在。
  const fx = foundationFixture(t);
  const release = writeFoundationRelease(fx.root);
  const first = await fx.run(release);
  assert.equal(first.code, 0, JSON.stringify(first.result));
  const manifestPath = join(fx.profileDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter((name) => name !== PLUGIN_MARKET_BUNDLE);
  const cleanManifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  writeFileSync(manifestPath, cleanManifestText);

  // 加入包源规则，并在核验（profile/.npmrc 已写入之后）向末期市场选择写入注入故障。
  writePackageSourceRules(fx.root);
  const profileNpmrc = join(resolve(fx.profileDir), '.npmrc');
  const paths = userConfigPaths(fx);
  let injectLateFailure = true;
  fx.useInstaller((input) => runInit({
    ...input,
    exec(command, args, opts) {
      const result = input.exec(command, args, opts);
      if (injectLateFailure && args.includes('--dump-config')) {
        // profile/.npmrc 此时应已提前写入；破坏 package.json 让末期 enablePluginMarketBundle 抛错。
        assert.equal(existsSync(profileNpmrc), true, '故障注入前 profile/.npmrc 应已写入');
        writeFileSync(manifestPath, '{invalid-json');
      }
      return result;
    },
  }));

  const failed = await fx.run(release, '--network-zone', 'office');
  assert.equal(failed.code, 1, '末期写入失败时安装器应返回退出码 1');
  assert.equal(existsSync(profileNpmrc), false, '新创建的 profile/.npmrc 应已回滚删除');
  assert.equal(existsSync(paths.npmrc), false, '末期失败时不应落盘用户级 ~/.npmrc');
  assert.equal(existsSync(paths.pip), false, '末期失败时不应落盘用户级 pip 配置');

  // 已有旧 profile/.npmrc 时，末期失败应恢复原内容与权限。
  writeFileSync(manifestPath, cleanManifestText);
  const oldProfileContent = 'always-auth=false\n';
  writeFileSync(profileNpmrc, oldProfileContent, { mode: 0o640 });
  const failedWithOld = await fx.run(release, '--network-zone', 'office');
  assert.equal(failedWithOld.code, 1);
  assert.equal(readFileSync(profileNpmrc, 'utf8'), oldProfileContent, '旧 profile/.npmrc 内容应原样恢复');
  if (process.platform !== 'win32') assert.equal(statSync(profileNpmrc).mode & 0o777, 0o640, '旧 profile/.npmrc 权限应原样恢复');
  assert.equal(existsSync(paths.npmrc), false);
  assert.equal(existsSync(paths.pip), false);

  // 恢复后重试成功，三处配置全部落盘。
  injectLateFailure = false;
  writeFileSync(manifestPath, cleanManifestText);
  const recovered = await fx.run(release, '--network-zone', 'office');
  assert.equal(recovered.code, 0, JSON.stringify(recovered.result));
  assert.deepEqual(statusesOf(recovered), { profileNpmrc: 'written', npmrc: 'written', pip: 'written' });
  assert.equal(readFileSync(paths.npmrc, 'utf8'), NPMRC_TEXT(NPM_OFFICE));
  assert.equal(readFileSync(paths.pip, 'utf8'), PIP_TEXT(PYPI_OFFICE, 'pypi-oa-9f4e.corp.example'));
});

test('package sources (issue #1252): profile/.npmrc is not written before offline plugin remove/add during upgrade with --defer-toolchain', async (t) => {
  const fx = foundationFixture(t, { profileName: 'heluo-desktop', fetchImpl: zoneFetch({ [ZONE_DEV]: { status: 200 }, [ZONE_OFFICE]: refused }).fetchImpl });
  const live = join(fx.root, 'old.app', 'Contents', 'Resources', 'enterprise-assets');
  const oldVersion = '0.2.0-corp.1';
  const newVersion = '0.2.0-corp.2';
  const extName = '@heluo/forge-plugin-devops-workbench';
  const writeExt = (directory, version) => {
    const manifest = { name: extName, version, peerDependencies: { [ENTRY_PACKAGE]: version } };
    const path = join(directory, `heluo-forge-plugin-devops-workbench-${version}.tgz`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path, writeBundleTarball([
      { path: 'package.json', body: JSON.stringify(manifest) },
      { path: 'cordis.patch.yml', body: 'plugins: []\n' },
    ]));
    fx.deliveries.set(path, { manifest });
    return { path, manifest };
  };
  const old = writeFoundationRelease(live, { version: oldVersion });
  const oldSuite = writeFoundationSuite(fx, live, oldVersion);
  const oldExt = writeExt(join(live, 'devops-workbench-plugin'), oldVersion);
  fx.dump(suiteFoundationDump(oldVersion));
  fx.useInstaller((input) => runInit({ ...input, extensions: [oldExt.path], retireUnmatchedExtensions: true, deferToolchain: true }));
  const initial = await fx.run(old, '--engineering', oldSuite.dir);
  assert.equal(initial.code, 0, JSON.stringify(initial.result));

  // 模拟旧版 profile：用户有自定义 ~/.npmrc、profile 存在旧工具链依赖且旧扩展归档已丢失，尚无 profile/.npmrc。
  const paths = { profileNpmrc: join(resolve(fx.profileDir), '.npmrc'), ...userConfigPaths(fx) };
  const ownNpmrc = 'registry=https://user-mirror.corp.example/npm/\n';
  writeFileSync(paths.npmrc, ownNpmrc);
  const oldStaged = join(fx.home, '.dsh', 'enterprise-archives', old.metadata.tarball.sha256.slice(0, 12), 'devops-workbench-plugin', basename(oldExt.path));
  rmSync(oldStaged, { force: true });
  const legacyManifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  legacyManifest.dependencies[extName] = `file:${oldExt.path}`;
  legacyManifest.dependencies['@cli-tools/iam'] = '>=1.0.4 <2.0.0-0';
  writeFileSync(fx.manifestPath, JSON.stringify(legacyManifest));
  rmSync(live, { recursive: true });

  const nextLive = join(fx.root, 'next.app', 'Contents', 'Resources', 'enterprise-assets');
  const next = writeFoundationRelease(nextLive, { version: newVersion });
  const nextSuite = writeFoundationSuite(fx, nextLive, newVersion);
  const nextExt = writeExt(join(nextLive, 'devops-workbench-plugin'), newVersion);
  writePackageSourceRules(nextLive);
  fx.dump(suiteFoundationDump(newVersion));

  const offlineOps = [];
  fx.useInstaller((input) => runInit({
    ...input,
    extensions: [nextExt.path],
    retireUnmatchedExtensions: true,
    deferToolchain: true,
    exec: async (bin, args, options) => {
      if (args[0] === 'plugin' && (args[3] === 'remove' || args[3] === 'add' || args[3] === 'install')) {
        offlineOps.push([args[3], existsSync(paths.profileNpmrc)]);
      }
      return input.exec(bin, args, options);
    },
  }));

  const upgraded = await fx.run(next, '--engineering', nextSuite.dir, '--network-zone', 'dev', '--maintenance', '--reinstall-without-rollback');
  assert.equal(upgraded.code, 0, JSON.stringify(upgraded.result));
  assert.ok(offlineOps.some(([op]) => op === 'remove'), `升级前应触发旧包移除：${JSON.stringify(offlineOps)}`);
  assert.ok(offlineOps.some(([op]) => op === 'add'), `升级应触发离线安装：${JSON.stringify(offlineOps)}`);
  for (const [op, hadProfileNpmrc] of offlineOps) {
    assert.equal(hadProfileNpmrc, false, `离线 ${op} 执行期间不应提前写入 profile/.npmrc`);
  }
  assert.equal(readFileSync(paths.profileNpmrc, 'utf8'), NPMRC_TEXT(NPM_DEV), '升级完成后应落盘企业 profile/.npmrc');
  assert.equal(readFileSync(paths.npmrc, 'utf8'), ownNpmrc, '用户自有 ~/.npmrc 保持原样未改');
});

test('ABS-01/ABS-02: legacy dsh-mail / dsh-coremail conflicts are detected, disabled in both anyWrite and !anyWrite paths, exempted when mail is disabled/absent, dry-run clean, and rolled back on failure', async (t) => {
  const version = '0.2.0';
  const mailName = '@heluo/forge-plugin-mail';
  const writeMailConfig = (root) => {
    const configBytes = Buffer.from(JSON.stringify({
      schema: 'heluo-enterprise-config/1',
      config: { mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' } },
      install: {},
    }));
    writeFileSync(join(root, 'enterprise-config.json'), configBytes);
    const hash = createHash('sha256').update(configBytes).digest('hex');
    const sumsPath = join(root, 'SHA256SUMS');
    const prev = existsSync(sumsPath) ? readFileSync(sumsPath, 'utf8') : '';
    const kept = prev.split('\n').filter((line) => line && !line.endsWith('  enterprise-config.json')).join('\n');
    writeFileSync(sumsPath, `${kept ? `${kept}\n` : ''}${hash}  enterprise-config.json\n`);
  };
  const mailTgz = (fx) => {
    const manifest = { name: mailName, version, peerDependencies: { [ENTRY_PACKAGE]: version } };
    const file = join(fx.root, `heluo-forge-plugin-mail-${version}.tgz`);
    writeFileSync(file, writeBundleTarball([{ path: 'package.json', body: JSON.stringify(manifest) }]));
    fx.deliveries.set(file, { manifest });
    return file;
  };
  const mailFetchOk = async () => new Response('ok', { status: 200 });
  const seedLegacy = (fx, { withCordis = true } = {}) => {
    const m = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
    m.dependencies = { ...(m.dependencies ?? {}), 'dsh-coremail': '2.0.0', '@heluo/dsh-coremail': '2.0.0' };
    m.dsh.profile.bundles = [...(m.dsh.profile.bundles ?? []), 'dsh-coremail', '@heluo/dsh-coremail'];
    writeFileSync(fx.manifestPath, `${JSON.stringify(m, null, 2)}\n`);
    if (withCordis) {
      const cordisPath = join(fx.profileDir, 'cordis.yml');
      const yaml = [
        'plugins:',
        '  - id: dsh-mail',
        '    name: dsh-coremail',
        '  - id: include:dsh-mail',
        '    name: ./plugins/dsh-mail/src/index.mjs',
        '    disabled: false',
        '  - id: keep-me',
        '    name: other-plugin',
        '',
      ].join('\n');
      writeFileSync(cordisPath, yaml);
      return { cordisPath, yaml };
    }
    return { cordisPath: join(fx.profileDir, 'cordis.yml'), yaml: null };
  };
  const profileOf = (fx) => JSON.parse(readFileSync(fx.manifestPath, 'utf8'));

  // 1) --dry-run (anyWrite) reports conflicts with zero file writes.
  const fxDry = foundationFixture(t);
  const relDry = writeFoundationRelease(fxDry.root);
  const extDry = mailTgz(fxDry);
  writeMailConfig(fxDry.root);
  const dryCordis = seedLegacy(fxDry);
  const dryManifestBefore = readFileSync(fxDry.manifestPath, 'utf8');
  fxDry.useInstaller((input) => runInit({ ...input, extensions: [extDry], mailFetchImpl: mailFetchOk }));
  const dryRun = await fxDry.run(relDry, '--dry-run');
  assert.equal(dryRun.code, 0, JSON.stringify(dryRun.result));
  assert.ok(dryRun.lines.some((line) => line.includes('dry-run：将停用旧版冲突邮件插件') && line.includes('dsh-coremail') && line.includes('dsh-mail')));
  assert.equal(readFileSync(fxDry.manifestPath, 'utf8'), dryManifestBefore);
  assert.equal(readFileSync(dryCordis.cordisPath, 'utf8'), dryCordis.yaml);

  // 2) Exempt when mail is disabled in employee-manifest.json.
  const fxExempt = foundationFixture(t);
  const relExempt = writeFoundationRelease(fxExempt.root);
  const extExempt = mailTgz(fxExempt);
  writeMailConfig(fxExempt.root);
  writeFileSync(join(fxExempt.root, 'employee-manifest.json'), JSON.stringify({
    schema: 'heluo-employee-package/1', packages: [{ name: mailName, disabled: true }],
  }));
  const exemptCordis = seedLegacy(fxExempt);
  fxExempt.useInstaller((input) => runInit({ ...input, extensions: [extExempt], mailFetchImpl: mailFetchOk }));
  const exemptRes = await fxExempt.run(relExempt);
  assert.equal(exemptRes.code, 0, JSON.stringify(exemptRes.result));
  assert.equal(profileOf(fxExempt).dsh.profile.bundles.includes('dsh-coremail'), true);
  assert.equal(readFileSync(exemptCordis.cordisPath, 'utf8'), exemptCordis.yaml);

  // 3) Rollback restores both dsh.profile.bundles and exact cordis.yml bytes when verify fails (installFoundation path).
  const fxRb = foundationFixture(t);
  const relRb = writeFoundationRelease(fxRb.root);
  const extRb = mailTgz(fxRb);
  writeMailConfig(fxRb.root);
  const rbCordis = seedLegacy(fxRb);
  let failDump = false;
  const origDump = fxRb.dump.bind(fxRb);
  fxRb.useInstaller((input) => runInit({
    ...input,
    extensions: [extRb],
    mailFetchImpl: mailFetchOk,
    exec: async (bin, args, options) => {
      if (args.includes('--dump-config') && failDump) {
        return { code: 1, stdout: '', stderr: 'simulated verify failure' };
      }
      const res = await input.exec(bin, args, options);
      if (args[0] === 'plugin' && args[3] === 'add') failDump = true;
      return res;
    },
  }));
  const rbRes = await fxRb.run(relRb);
  assert.equal(rbRes.code, 1);
  assert.equal(profileOf(fxRb).dsh.profile.bundles.includes('dsh-coremail'), true, 'rollback restores dsh-coremail bundle');
  assert.equal(profileOf(fxRb).dsh.profile.bundles.includes('@heluo/dsh-coremail'), true, 'rollback restores @heluo/dsh-coremail bundle');
  assert.equal(readFileSync(rbCordis.cordisPath, 'utf8'), rbCordis.yaml, 'rollback restores exact cordis.yml bytes');
  assert.equal(typeof origDump, 'function');

  // 4) Real installFoundation (anyWrite) + idempotent rerun (!anyWrite) + no backup files.
  const fxOk = foundationFixture(t);
  const relOk = writeFoundationRelease(fxOk.root);
  const extOk = mailTgz(fxOk);
  writeMailConfig(fxOk.root);
  const okCordis = seedLegacy(fxOk);
  fxOk.useInstaller((input) => runInit({ ...input, extensions: [extOk], mailFetchImpl: mailFetchOk }));
  const firstOk = await fxOk.run(relOk);
  assert.equal(firstOk.code, 0, JSON.stringify(firstOk.result));
  assert.equal(profileOf(fxOk).dsh.profile.bundles.includes(mailName), true);
  assert.equal(profileOf(fxOk).dsh.profile.bundles.includes('dsh-coremail'), false);
  assert.equal(profileOf(fxOk).dsh.profile.bundles.includes('@heluo/dsh-coremail'), false);
  const updatedYaml = readFileSync(okCordis.cordisPath, 'utf8');
  assert.match(updatedYaml, /id: dsh-mail\n {4}disabled: true\n {4}name: dsh-coremail/u);
  assert.match(updatedYaml, /id: include:dsh-mail\n {4}name: \.\/plugins\/dsh-mail\/src\/index\.mjs\n {4}disabled: true/u);
  assert.doesNotMatch(updatedYaml, /id: keep-me\n {4}disabled: true/u);

  // Idempotent !anyWrite rerun + dry-run (!anyWrite) with new legacy conflict added manually.
  const rerunOk = await fxOk.run(relOk);
  assert.equal(rerunOk.code, 0, JSON.stringify(rerunOk.result));
  assert.equal(readFileSync(okCordis.cordisPath, 'utf8'), updatedYaml, 'idempotent rerun leaves cordis.yml untouched');

  const manifestNow = profileOf(fxOk);
  manifestNow.dsh.profile.bundles.push('dsh-coremail');
  writeFileSync(fxOk.manifestPath, `${JSON.stringify(manifestNow, null, 2)}\n`);
  const dryNoWrite = await fxOk.run(relOk, '--dry-run');
  assert.equal(dryNoWrite.code, 0);
  assert.ok(dryNoWrite.lines.some((line) => line.includes('dry-run：将停用旧版冲突邮件插件') && line.includes('dsh-coremail')));
  assert.equal(profileOf(fxOk).dsh.profile.bundles.includes('dsh-coremail'), true, 'dry-run must not mutate manifest');

  const healed = await fxOk.run(relOk);
  assert.equal(healed.code, 0, JSON.stringify(healed.result));
  assert.equal(profileOf(fxOk).dsh.profile.bundles.includes('dsh-coremail'), false, '!anyWrite heals newly introduced legacy conflict');

  // 5) Missing cordis.yml is never created.
  const fxNoCordis = foundationFixture(t);
  const relNoCordis = writeFoundationRelease(fxNoCordis.root);
  const extNoCordis = mailTgz(fxNoCordis);
  writeMailConfig(fxNoCordis.root);
  const noCordis = seedLegacy(fxNoCordis, { withCordis: false });
  fxNoCordis.useInstaller((input) => runInit({ ...input, extensions: [extNoCordis], mailFetchImpl: mailFetchOk }));
  const noCordisRes = await fxNoCordis.run(relNoCordis);
  assert.equal(noCordisRes.code, 0, JSON.stringify(noCordisRes.result));
  assert.equal(existsSync(noCordis.cordisPath), false, 'missing cordis.yml must never be created');
  assert.equal(profileOf(fxNoCordis).dsh.profile.bundles.includes('dsh-coremail'), false);
});

test('--restore-dsh-state：USAGE/CAPABILITIES 声明、--maintenance 门禁、v3 旁路备份恢复与失败回执', async (t) => {
  assert.ok(CAPABILITIES.includes('restore-dsh-state'));
  assert.ok(USAGE.includes('--restore-dsh-state'));
  assert.throws(
    () => parseArgs(['--restore-dsh-state', '/snap', '--profile', 'heluo-desktop']),
    { code: 'MAINTENANCE_REQUIRED' },
  );
  assert.throws(
    () => parseArgs(['--restore-dsh-state', '/snap', '--profile', 'web', '--maintenance']),
    { code: 'PROFILE_INVALID' },
  );
  assert.throws(
    () => parseArgs(['--restore-dsh-state', '/snap', '--profile', 'heluo-desktop', '--maintenance', '--release', '/r']),
    { code: 'BAD_ARGUMENT' },
  );

  const root = tempRoot(t);
  const dshHome = join(root, 'dsh-home');
  const storagesDir = join(dshHome, 'storages');
  mkdirSync(storagesDir, { recursive: true });
  const wsV2 = `${JSON.stringify({ unit: { name: 'workspace', version: 2 }, records: { w: 'v2' } }, null, 2)}\n`;
  const wsBytes = Buffer.byteLength(wsV2);
  const wsSha = createHash('sha256').update(wsV2).digest('hex');
  const stateVersions = { workspace: 2, schedule: null };
  const files = [
    { unit: 'workspace', relativePath: 'storages/workspace.json', present: true, bytes: wsBytes, sha256: wsSha },
    { unit: 'schedule', relativePath: 'storages/schedule.json', present: false, bytes: 0, sha256: null },
  ];
  const sourceDigest = createHash('sha256').update(JSON.stringify({
    stateVersions,
    files: files.map(({ unit, present, bytes, sha256 }) => ({ unit, present, bytes, sha256 })),
  })).digest('hex');
  const snapDir = join(dshHome, 'enterprise-archives', 'dsh-state', `snap-20261230T080000000Z-${sourceDigest.slice(0, 12)}`);
  mkdirSync(join(snapDir, 'storages'), { recursive: true });
  writeFileSync(join(snapDir, 'storages', 'workspace.json'), wsV2);
  writeFileSync(join(snapDir, 'manifest.json'), `${JSON.stringify({
    schema: 'heluo-dsh-state-backup/1',
    createdAt: '2026-12-30T08:00:00.000Z',
    source: { profile: 'heluo-desktop', appVersion: '0.4.0', stateVersions },
    target: { dshVersion: DEFAULT_HOST_VERSION },
    sourceDigest,
    files,
  }, null, 2)}\n`);

  // Active v3 workspace.json + v3 schedule.json created after upgrade.
  const wsV3 = JSON.stringify({ unit: { name: 'workspace', version: 3 }, records: { w: 'v3' } });
  const scV3 = JSON.stringify({ unit: { name: 'schedule', version: 3 }, records: { s: 'v3' } });
  writeFileSync(join(storagesDir, 'workspace.json'), wsV3);
  writeFileSync(join(storagesDir, 'schedule.json'), scV3);

  // Missing --maintenance returns structured MAINTENANCE_REQUIRED error.
  const noMaint = await runInit({
    argv: ['--restore-dsh-state', snapDir, '--profile', 'heluo-desktop', '--json'],
    env: { DSH_HOME: dshHome },
    home: root,
  });
  assert.equal(noMaint.code, 1);
  assert.equal(noMaint.result.error.code, 'MAINTENANCE_REQUIRED');

  // Version mismatch returns DSH_STATE_VERSION_MISMATCH without touching active files.
  const mismatch = await runInit({
    argv: ['--restore-dsh-state', snapDir, '--profile', 'heluo-desktop', '--maintenance', '--json'],
    env: { DSH_HOME: dshHome },
    home: root,
    hostVersion: '9.9.9-other',
  });
  assert.equal(mismatch.code, 1);
  assert.equal(mismatch.result.error.code, 'DSH_STATE_VERSION_MISMATCH');
  assert.equal(readFileSync(join(storagesDir, 'workspace.json'), 'utf8'), wsV3);

  // Valid restore moves v3 files into restore-before-* and restores v2 workspace while clearing absent schedule.
  const restored = await runInit({
    argv: ['--restore-dsh-state', snapDir, '--profile', 'heluo-desktop', '--maintenance', '--json'],
    env: { DSH_HOME: dshHome },
    home: root,
  });
  assert.equal(restored.code, 0, JSON.stringify(restored.result));
  assert.equal(restored.result.status, 'dsh-state-restored');
  assert.equal(restored.result.snapshot, snapDir);
  assert.deepEqual(restored.result.restored, ['storages/workspace.json']);
  assert.equal(readFileSync(join(storagesDir, 'workspace.json'), 'utf8'), wsV2);
  assert.equal(existsSync(join(storagesDir, 'schedule.json')), false);
  assert.equal(readFileSync(join(restored.result.backup, 'storages', 'workspace.json'), 'utf8'), wsV3);
  assert.equal(readFileSync(join(restored.result.backup, 'storages', 'schedule.json'), 'utf8'), scV3);

  // Mid-restore failure preserves restore-before-* backup + receipt and leaves no half-written temp files.
  writeFileSync(join(storagesDir, 'workspace.json'), wsV3);
  const failedMidway = await runInit({
    argv: ['--restore-dsh-state', snapDir, '--profile', 'heluo-desktop', '--maintenance', '--json'],
    env: { DSH_HOME: dshHome },
    home: root,
    onRestoreStep: (step) => {
      if (step === 'after-move-aside') throw Object.assign(new Error('disk error'), { code: 'EIO' });
    },
  });
  assert.equal(failedMidway.code, 1);
  assert.equal(failedMidway.result.error.code, 'DSH_STATE_RESTORE_FAILED');
  assert.ok(typeof failedMidway.result.backup === 'string' && existsSync(failedMidway.result.backup));
  assert.equal(failedMidway.result.error.next, '恢复失败，已自动回滚并保留恢复前活动状态；请检查 restore-receipt.json 与目录权限后重试。');
  // The moved-aside originals are returned to the active directory on failure.
  assert.equal(readFileSync(join(storagesDir, 'workspace.json'), 'utf8'), wsV3);
  assert.equal(existsSync(join(failedMidway.result.backup, 'storages', 'workspace.json')), false);
  const receipt = JSON.parse(readFileSync(join(failedMidway.result.backup, 'restore-receipt.json'), 'utf8'));
  assert.equal(receipt.status, 'failed');
  assert.deepEqual(receipt.movedAside, ['storages/workspace.json']);
  assert.deepEqual(receipt.rolledBack, ['storages/workspace.json']);
  assert.deepEqual(receipt.rollbackFailures, []);
  assert.equal(receipt.error, 'EIO');
  assert.equal(readdirSync(storagesDir).some((name) => name.startsWith('.tmp-restore-')), false);

  // Dangling symlink DSH_HOME fails closed with DSH_STATE_RESTORE_FAILED.
  const danglingHome = join(root, 'dangling-dsh-home');
  symlinkSync(join(root, 'missing-target'), danglingHome);
  const danglingRestore = await runInit({
    argv: ['--restore-dsh-state', snapDir, '--profile', 'heluo-desktop', '--maintenance', '--json'],
    env: { DSH_HOME: danglingHome },
    home: root,
  });
  assert.equal(danglingRestore.code, 1);
  assert.equal(danglingRestore.result.error.code, 'DSH_STATE_RESTORE_FAILED');
});

test('--restore-dsh-state：恢复第二个文件失败时把已恢复文件回滚为恢复前活动状态并留下回执', async (t) => {
  const root = tempRoot(t);
  const dshHome = join(root, 'dsh-home');
  const storagesDir = join(dshHome, 'storages');
  mkdirSync(storagesDir, { recursive: true });
  const makeDoc = (unit, version, label) => `${JSON.stringify({ unit: { name: unit, version }, records: { v: label } }, null, 2)}\n`;
  const wsV2 = makeDoc('workspace', 2, 'w2');
  const scV2 = makeDoc('schedule', 2, 's2');
  const wsV3 = makeDoc('workspace', 3, 'w3');
  const scV3 = makeDoc('schedule', 3, 's3');
  const stateVersions = { workspace: 2, schedule: 2 };
  const files = [
    { unit: 'workspace', relativePath: 'storages/workspace.json', present: true, bytes: Buffer.byteLength(wsV2), sha256: createHash('sha256').update(wsV2).digest('hex') },
    { unit: 'schedule', relativePath: 'storages/schedule.json', present: true, bytes: Buffer.byteLength(scV2), sha256: createHash('sha256').update(scV2).digest('hex') },
  ];
  const sourceDigest = createHash('sha256').update(JSON.stringify({
    stateVersions,
    files: files.map(({ unit, present, bytes, sha256 }) => ({ unit, present, bytes, sha256 })),
  })).digest('hex');
  const snapDir = join(dshHome, 'enterprise-archives', 'dsh-state', `snap-20261230T090000000Z-${sourceDigest.slice(0, 12)}`);
  mkdirSync(join(snapDir, 'storages'), { recursive: true });
  writeFileSync(join(snapDir, 'storages', 'workspace.json'), wsV2);
  writeFileSync(join(snapDir, 'storages', 'schedule.json'), scV2);
  writeFileSync(join(snapDir, 'manifest.json'), `${JSON.stringify({
    schema: 'heluo-dsh-state-backup/1',
    createdAt: '2026-12-30T09:00:00.000Z',
    source: { profile: 'heluo-desktop', appVersion: '0.4.0', stateVersions },
    target: { dshVersion: DEFAULT_HOST_VERSION },
    sourceDigest,
    files,
  }, null, 2)}\n`);
  writeFileSync(join(storagesDir, 'workspace.json'), wsV3);
  writeFileSync(join(storagesDir, 'schedule.json'), scV3);

  const failed = await runInit({
    argv: ['--restore-dsh-state', snapDir, '--profile', 'heluo-desktop', '--maintenance', '--json'],
    env: { DSH_HOME: dshHome },
    home: root,
    onRestoreStep: (step, context) => {
      if (step === 'after-restore-file' && context.relativePath === 'storages/schedule.json') {
        throw Object.assign(new Error('disk error'), { code: 'EIO' });
      }
    },
  });
  assert.equal(failed.code, 1);
  assert.equal(failed.result.error.code, 'DSH_STATE_RESTORE_FAILED');
  assert.equal(failed.result.error.next, '恢复失败，已自动回滚并保留恢复前活动状态；请检查 restore-receipt.json 与目录权限后重试。');
  assert.equal(readFileSync(join(storagesDir, 'workspace.json'), 'utf8'), wsV3);
  assert.equal(readFileSync(join(storagesDir, 'schedule.json'), 'utf8'), scV3);
  assert.deepEqual(readdirSync(storagesDir).sort(), ['schedule.json', 'workspace.json']);
  assert.deepEqual(readdirSync(join(failed.result.backup, 'storages')).filter((name) => !name.startsWith('.')), []);
  const receipt = JSON.parse(readFileSync(join(failed.result.backup, 'restore-receipt.json'), 'utf8'));
  assert.equal(receipt.status, 'failed');
  assert.deepEqual(receipt.movedAside.sort(), ['storages/schedule.json', 'storages/workspace.json']);
  assert.deepEqual(receipt.restored.sort(), ['storages/schedule.json', 'storages/workspace.json']);
  assert.deepEqual(receipt.rolledBack.sort(), ['storages/schedule.json', 'storages/workspace.json']);
  assert.deepEqual(receipt.rollbackFailures, []);
  assert.equal(receipt.error, 'EIO');
});

test('--restore-dsh-state：失败回滚同时删除恢复前不存在的已恢复文件', async (t) => {
  const root = tempRoot(t);
  const dshHome = join(root, 'dsh-home');
  const storagesDir = join(dshHome, 'storages');
  mkdirSync(storagesDir, { recursive: true });
  const makeDoc = (unit, version, label) => `${JSON.stringify({ unit: { name: unit, version }, records: { v: label } }, null, 2)}\n`;
  const wsV2 = makeDoc('workspace', 2, 'w2');
  const scV2 = makeDoc('schedule', 2, 's2');
  const wsV3 = makeDoc('workspace', 3, 'w3');
  const stateVersions = { workspace: 2, schedule: 2 };
  const files = [
    { unit: 'workspace', relativePath: 'storages/workspace.json', present: true, bytes: Buffer.byteLength(wsV2), sha256: createHash('sha256').update(wsV2).digest('hex') },
    { unit: 'schedule', relativePath: 'storages/schedule.json', present: true, bytes: Buffer.byteLength(scV2), sha256: createHash('sha256').update(scV2).digest('hex') },
  ];
  const sourceDigest = createHash('sha256').update(JSON.stringify({
    stateVersions,
    files: files.map(({ unit, present, bytes, sha256 }) => ({ unit, present, bytes, sha256 })),
  })).digest('hex');
  const snapDir = join(dshHome, 'enterprise-archives', 'dsh-state', `snap-20261230T100000000Z-${sourceDigest.slice(0, 12)}`);
  mkdirSync(join(snapDir, 'storages'), { recursive: true });
  writeFileSync(join(snapDir, 'storages', 'workspace.json'), wsV2);
  writeFileSync(join(snapDir, 'storages', 'schedule.json'), scV2);
  writeFileSync(join(snapDir, 'manifest.json'), `${JSON.stringify({
    schema: 'heluo-dsh-state-backup/1',
    createdAt: '2026-12-30T10:00:00.000Z',
    source: { profile: 'heluo-desktop', appVersion: '0.4.0', stateVersions },
    target: { dshVersion: DEFAULT_HOST_VERSION },
    sourceDigest,
    files,
  }, null, 2)}\n`);
  // Only workspace.json exists before the restore; schedule.json is absent.
  writeFileSync(join(storagesDir, 'workspace.json'), wsV3);

  const failed = await runInit({
    argv: ['--restore-dsh-state', snapDir, '--profile', 'heluo-desktop', '--maintenance', '--json'],
    env: { DSH_HOME: dshHome },
    home: root,
    onRestoreStep: (step, context) => {
      if (step === 'after-restore-file' && context.relativePath === 'storages/schedule.json') {
        throw Object.assign(new Error('disk error'), { code: 'EIO' });
      }
    },
  });
  assert.equal(failed.code, 1);
  assert.equal(failed.result.error.code, 'DSH_STATE_RESTORE_FAILED');
  assert.equal(failed.result.error.next, '恢复失败，已自动回滚并保留恢复前活动状态；请检查 restore-receipt.json 与目录权限后重试。');
  assert.equal(readFileSync(join(storagesDir, 'workspace.json'), 'utf8'), wsV3);
  assert.equal(existsSync(join(storagesDir, 'schedule.json')), false);
  assert.deepEqual(readdirSync(storagesDir), ['workspace.json']);
  const receipt = JSON.parse(readFileSync(join(failed.result.backup, 'restore-receipt.json'), 'utf8'));
  assert.equal(receipt.status, 'failed');
  assert.deepEqual(receipt.movedAside, ['storages/workspace.json']);
  assert.deepEqual(receipt.restored, ['storages/workspace.json', 'storages/schedule.json']);
  assert.deepEqual(receipt.rolledBack.sort(), ['storages/schedule.json', 'storages/workspace.json']);
  assert.deepEqual(receipt.rollbackFailures, []);
});

test('--restore-dsh-state：恢复前没有活动文件时失败也会删除已恢复文件并记录回执', async (t) => {
  const root = tempRoot(t);
  const dshHome = join(root, 'dsh-home');
  const storagesDir = join(dshHome, 'storages');
  mkdirSync(storagesDir, { recursive: true });
  const makeDoc = (unit, version, label) => `${JSON.stringify({ unit: { name: unit, version }, records: { v: label } }, null, 2)}\n`;
  const wsV2 = makeDoc('workspace', 2, 'w2');
  const scV2 = makeDoc('schedule', 2, 's2');
  const stateVersions = { workspace: 2, schedule: 2 };
  const files = [
    { unit: 'workspace', relativePath: 'storages/workspace.json', present: true, bytes: Buffer.byteLength(wsV2), sha256: createHash('sha256').update(wsV2).digest('hex') },
    { unit: 'schedule', relativePath: 'storages/schedule.json', present: true, bytes: Buffer.byteLength(scV2), sha256: createHash('sha256').update(scV2).digest('hex') },
  ];
  const sourceDigest = createHash('sha256').update(JSON.stringify({
    stateVersions,
    files: files.map(({ unit, present, bytes, sha256 }) => ({ unit, present, bytes, sha256 })),
  })).digest('hex');
  const snapDir = join(dshHome, 'enterprise-archives', 'dsh-state', `snap-20261230T110000000Z-${sourceDigest.slice(0, 12)}`);
  mkdirSync(join(snapDir, 'storages'), { recursive: true });
  writeFileSync(join(snapDir, 'storages', 'workspace.json'), wsV2);
  writeFileSync(join(snapDir, 'storages', 'schedule.json'), scV2);
  writeFileSync(join(snapDir, 'manifest.json'), `${JSON.stringify({
    schema: 'heluo-dsh-state-backup/1',
    createdAt: '2026-12-30T11:00:00.000Z',
    source: { profile: 'heluo-desktop', appVersion: '0.4.0', stateVersions },
    target: { dshVersion: DEFAULT_HOST_VERSION },
    sourceDigest,
    files,
  }, null, 2)}\n`);
  // Both active files are absent before the restore, so movedAside stays empty.
  rmSync(storagesDir, { recursive: true, force: true });

  const failed = await runInit({
    argv: ['--restore-dsh-state', snapDir, '--profile', 'heluo-desktop', '--maintenance', '--json'],
    env: { DSH_HOME: dshHome },
    home: root,
    onRestoreStep: (step, context) => {
      if (step === 'after-restore-file' && context.relativePath === 'storages/workspace.json') {
        throw Object.assign(new Error('disk error'), { code: 'EIO' });
      }
    },
  });
  assert.equal(failed.code, 1);
  assert.equal(failed.result.error.code, 'DSH_STATE_RESTORE_FAILED');
  assert.equal(failed.result.error.next, '恢复失败，已自动回滚并保留恢复前活动状态；请检查 restore-receipt.json 与目录权限后重试。');
  assert.equal(existsSync(join(storagesDir, 'workspace.json')), false);
  assert.equal(existsSync(join(storagesDir, 'schedule.json')), false);
  assert.deepEqual(readdirSync(storagesDir), []);
  const receipt = JSON.parse(readFileSync(join(failed.result.backup, 'restore-receipt.json'), 'utf8'));
  assert.equal(receipt.status, 'failed');
  assert.deepEqual(receipt.movedAside, []);
  assert.deepEqual(receipt.restored, ['storages/workspace.json']);
  assert.deepEqual(receipt.rolledBack, ['storages/workspace.json']);
  assert.deepEqual(receipt.rollbackFailures, []);
  assert.equal(receipt.error, 'EIO');
});

test('--restore-dsh-state：快照校验拒绝摘要篡改、路径越界、符号链接、absent 不一致与不可读文件', async (t) => {
  const root = tempRoot(t);
  const dshHome = join(root, 'dsh-home');
  const storagesDir = join(dshHome, 'storages');
  mkdirSync(storagesDir, { recursive: true });
  const wsV2 = `${JSON.stringify({ unit: { name: 'workspace', version: 2 }, records: { w: 'v2' } }, null, 2)}\n`;
  const scV2 = `${JSON.stringify({ unit: { name: 'schedule', version: 2 }, records: { s: 'v2' } }, null, 2)}\n`;
  const wsV3 = JSON.stringify({ unit: { name: 'workspace', version: 3 }, records: { w: 'v3' } });
  const scV3 = JSON.stringify({ unit: { name: 'schedule', version: 3 }, records: { s: 'v3' } });
  writeFileSync(join(storagesDir, 'workspace.json'), wsV3);
  writeFileSync(join(storagesDir, 'schedule.json'), scV3);
  const sha = (value) => createHash('sha256').update(value).digest('hex');
  const digest = (stateVersions, files) => sha(JSON.stringify({
    stateVersions: { workspace: stateVersions.workspace, schedule: stateVersions.schedule },
    files: files.map(({ unit, present, bytes, sha256 }) => ({
      unit, present, bytes: present ? bytes : 0, sha256: present ? sha256 : null,
    })),
  }));
  const makeSnapshot = (name) => {
    const snapDir = join(root, name);
    mkdirSync(join(snapDir, 'storages'), { recursive: true });
    writeFileSync(join(snapDir, 'storages', 'workspace.json'), wsV2);
    const stateVersions = { workspace: 2, schedule: null };
    const files = [
      { unit: 'workspace', relativePath: 'storages/workspace.json', present: true, bytes: Buffer.byteLength(wsV2), sha256: sha(wsV2) },
      { unit: 'schedule', relativePath: 'storages/schedule.json', present: false, bytes: 0, sha256: null },
    ];
    const manifest = {
      schema: 'heluo-dsh-state-backup/1',
      createdAt: '2026-12-30T10:00:00.000Z',
      source: { profile: 'heluo-desktop', appVersion: '0.4.0', stateVersions },
      target: { dshVersion: DEFAULT_HOST_VERSION },
      sourceDigest: digest(stateVersions, files),
      files,
    };
    writeFileSync(join(snapDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    return { snapDir, manifest, files, stateVersions };
  };
  const verify = (snapDir) => runInit({
    argv: ['--restore-dsh-state', snapDir, '--profile', 'heluo-desktop', '--maintenance', '--json'],
    env: { DSH_HOME: dshHome },
    home: root,
  });
  const assertRejected = async (snapDir, label) => {
    const outcome = await verify(snapDir);
    assert.equal(outcome.code, 1, `${label}: restore must be refused`);
    assert.equal(outcome.result.error.code, 'DSH_STATE_SNAPSHOT_INVALID', `${label}: ${JSON.stringify(outcome.result.error)}`);
    assert.equal(readFileSync(join(storagesDir, 'workspace.json'), 'utf8'), wsV3, `${label}: active workspace untouched`);
    assert.equal(readFileSync(join(storagesDir, 'schedule.json'), 'utf8'), scV3, `${label}: active schedule untouched`);
  };

  // Sanity: the unmodified snapshot passes validation (control for the negative cases below).
  const valid = makeSnapshot('valid-control');
  const accepted = await verify(valid.snapDir);
  assert.equal(accepted.code, 0, JSON.stringify(accepted.result.error));
  // Restore the pre-restore active documents so the negative cases can assert they stay untouched.
  writeFileSync(join(storagesDir, 'workspace.json'), wsV3);
  writeFileSync(join(storagesDir, 'schedule.json'), scV3);

  // 1. File size / digest tampering after the manifest was written.
  const tampered = makeSnapshot('tampered-sha');
  writeFileSync(join(tampered.snapDir, 'storages', 'workspace.json'), `${wsV2} `);
  await assertRejected(tampered.snapDir, 'tampered sha');

  // 2. A manifest path that escapes the snapshot directory.
  const traversal = makeSnapshot('traversal');
  traversal.files[0].relativePath = '../outside-workspace.json';
  traversal.manifest.sourceDigest = digest(traversal.stateVersions, traversal.files);
  writeFileSync(join(traversal.snapDir, 'manifest.json'), `${JSON.stringify(traversal.manifest, null, 2)}\n`);
  await assertRejected(traversal.snapDir, 'path traversal');

  // 3. Snapshot payload replaced by a symlink to a valid external file.
  const symlinked = makeSnapshot('symlinked');
  const external = join(root, 'external-workspace.json');
  writeFileSync(external, wsV2);
  rmSync(join(symlinked.snapDir, 'storages', 'workspace.json'));
  symlinkSync(external, join(symlinked.snapDir, 'storages', 'workspace.json'));
  await assertRejected(symlinked.snapDir, 'symlink snapshot file');

  // 4. Manifest declares a unit absent while the snapshot actually contains it.
  const absentMismatch = makeSnapshot('absent-mismatch');
  writeFileSync(join(absentMismatch.snapDir, 'storages', 'schedule.json'), scV2);
  await assertRejected(absentMismatch.snapDir, 'absent mismatch');

  // 5. Manifest declares a present unit the snapshot is missing.
  const missingPresent = makeSnapshot('missing-present');
  rmSync(join(missingPresent.snapDir, 'storages', 'workspace.json'));
  await assertRejected(missingPresent.snapDir, 'missing present file');

  // 6. Present payload with matching digest but invalid JSON/unit metadata.
  const badJson = makeSnapshot('bad-json');
  const badJsonContent = `${JSON.stringify({ unit: { name: 'workspace', version: 9 }, records: {} })}\n`;
  writeFileSync(join(badJson.snapDir, 'storages', 'workspace.json'), badJsonContent);
  badJson.files[0].bytes = Buffer.byteLength(badJsonContent);
  badJson.files[0].sha256 = sha(badJsonContent);
  badJson.manifest.sourceDigest = digest(badJson.stateVersions, badJson.files);
  writeFileSync(join(badJson.snapDir, 'manifest.json'), `${JSON.stringify(badJson.manifest, null, 2)}\n`);
  await assertRejected(badJson.snapDir, 'unit version mismatch');

  // 7. Unreadable snapshot file and unreadable manifest directory are classified, not raw exceptions.
  const canChmod = process.platform !== 'win32' && (typeof process.geteuid !== 'function' || process.geteuid() !== 0);
  if (canChmod) {
    const unreadableFile = makeSnapshot('unreadable-file');
    const filePath = join(unreadableFile.snapDir, 'storages', 'workspace.json');
    chmodSync(filePath, 0o000);
    try {
      await assertRejected(unreadableFile.snapDir, 'unreadable snapshot file');
    } finally {
      chmodSync(filePath, 0o600);
    }
    const unreadableDir = makeSnapshot('unreadable-dir');
    const dirPath = join(unreadableDir.snapDir, 'storages');
    chmodSync(dirPath, 0o000);
    try {
      await assertRejected(unreadableDir.snapDir, 'unreadable snapshot directory');
    } finally {
      chmodSync(dirPath, 0o700);
    }
  }
});

