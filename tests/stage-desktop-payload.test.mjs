/**
 * Staging tool tests (CORP-DSH-PLAN-026 §4.3-2).
 *
 * The staged layout is a contract with `services/forge-desktop/src/layout.mjs`:
 * these tests import the very constants `main.mjs` consumes, so a change on
 * either side of the contract fails here instead of in a packaged app.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ASSETS_DIR, DSH_ENTRY_PARTS, OFFICE_ENGINE_DIR, OFFICE_ENGINE_MANIFEST_PARTS, STATUS_MARK_FAILED_PARTS, STATUS_MARK_PARTS, STATUS_PAGE_PARTS, THIRD_PARTY_SOURCES_PARTS, TRAY_ICON_2X_PARTS, TRAY_ICON_PARTS, UPDATE_PAGE_PARTS } from '../services/forge-desktop/src/layout.mjs';
import { inspectEmployeePackage } from '../services/forge-desktop/src/first-run.mjs';
import { CLIENT_SECRET_CIPHER, encryptDeliverySecret, readPrivateRelease, SECRETS_DELIVERY_FILE, SECRETS_DELIVERY_SCHEMA, SECRETS_DIRECTORY } from '../scripts/init-enterprise-plugin.mjs';
import { pngSize } from '../scripts/derive-brand-icons.mjs';
import { bundleOfficeEngineArchive, dedupeDshClosure, inspectDshClosure, officeEngineSourceNotice, parseArguments, pruneForeignPrebuilds, pruneOfficeEngineData, pruneRedundantOfficeEngine, StageError, stagePayload, unpackPnpm } from '../scripts/stage-desktop-payload.mjs';
import { APP_IDENTITY } from '../scripts/release-delivery.mjs';
import { installPulsarAddon, slimPulsarSdk } from '../scripts/prepare-pulsar-sdk.mjs';
import { PULSAR_SDK_BUDGET, PULSAR_SDK_FILES, PulsarSdkError, verifyPulsarSdk } from '../scripts/lib/pulsar-sdk.mjs';
import { fakeCliLauncherBytes, fakeCliLaunchers } from './support/employee-package-fixture.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BRAND_DIR = join(REPO_ROOT, 'docs', 'assets', 'branding', 'cyber-long');
const LOCK_PATH = join(REPO_ROOT, 'services', 'forge-desktop', 'runtime-lock.json');

const POSIX = process.platform !== 'win32';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const refused = (code) => (error) => error instanceof StageError && error.code === code;

function temp(t, prefix = 'forge-stage-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * Archive a directory tree under one root name, the way the registry stores a
 * package. macOS `tar` would add `._` AppleDouble entries for copied files;
 * registry tarballs carry none, so they are kept out of the fixture.
 */
function archive(source, root, tgz) {
  const staged = mkdtempSync(join(dirname(tgz), 'reroot-'));
  execFileSync('cp', ['-R', source, join(staged, root)], { stdio: ['ignore', 'ignore', 'pipe'] });
  execFileSync('tar', ['-czf', tgz, '-C', staged, root], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, COPYFILE_DISABLE: '1' } });
  rmSync(staged, { recursive: true, force: true });
  const bytes = readFileSync(tgz);
  return { tgz, bytes, sha256: sha256(bytes) };
}

/** A minimal dsh tarball: the registry layout `package/` with `lib/bin.js`. */
function fixtureTgz(root, extra = {}) {
  const source = join(root, 'dsh-artifact');
  mkdirSync(join(source, 'lib'), { recursive: true });
  writeFileSync(join(source, 'package.json'), `${JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.0.0-test', ...extra })}\n`);
  writeFileSync(join(source, 'lib', 'bin.js'), 'void 0;\n');
  return archive(source, 'package', join(root, 'dsh-test.tgz'));
}

test('the staging CLI selects npm optional packages and closure locks for the requested Linux architecture', (t) => {
  const root = temp(t);
  const arch = process.platform === 'linux' && process.arch === 'arm64' ? 'x64' : 'arm64';
  const otherArch = arch === 'arm64' ? 'x64' : 'arm64';
  const optionalDependencies = {};
  for (const cpu of [arch, otherArch]) {
    const name = 'forge-stage-native-' + cpu;
    const pkg = installedPackage(join(root, name), {
      name, version: '1.0.0', os: ['linux'], cpu: [cpu], scripts: { install: 'node -e "process.exit(19)"' },
    });
    optionalDependencies[name] = 'file:' + archive(pkg, 'package', join(root, name + '.tgz')).tgz;
  }
  const dsh = fixtureTgz(root, { optionalDependencies });
  const lock = ledger(dsh);
  const lockFile = join(root, 'runtime-lock.json');
  const output = join(root, 'stage');
  const stage = () => JSON.parse(execFileSync(process.execPath, [
    join(REPO_ROOT, 'scripts', 'stage-desktop-payload.mjs'),
    '--output', output, '--dsh-tgz', dsh.tgz, '--lock', lockFile, '--target', 'linux-' + arch, '--json',
  ], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, npm_config_offline: 'true', npm_config_cache: join(root, 'npm-cache') },
  }));
  writeFileSync(lockFile, JSON.stringify(lock));
  const result = stage();
  const modules = join(output, 'resources', 'dsh', 'node_modules');
  assert.equal(existsSync(join(modules, 'forge-stage-native-' + arch, 'package.json')), true);
  assert.equal(existsSync(join(modules, 'forge-stage-native-' + otherArch, 'package.json')), false);
  lock.dshClosure = { ['linux-' + arch]: { digest: '0'.repeat(64), packages: result.dshClosure.packages } };
  writeFileSync(lockFile, JSON.stringify(lock));
  assert.throws(stage, (error) => /^STAGE_CLOSURE_MISMATCH:/u.test(error.stderr));
  assert.equal(JSON.parse(readFileSync(join(output, 'staging-manifest.json'))).dshClosure.digest, result.dshClosure.digest);
});

let fixtures = 0;

/** A minimal pnpm tarball: `package.json` and the `bin/pnpm.mjs` the shell runs. Each call builds a fresh tree. */
function fixturePnpm(root, { version = '11.28.5-test', name = 'pnpm', entry = true, archiveRoot = 'package', executable = false } = {}) {
  fixtures += 1;
  const source = join(root, `pnpm-artifact-${fixtures}`);
  mkdirSync(join(source, 'bin'), { recursive: true });
  mkdirSync(join(source, 'dist', 'nested'), { recursive: true });
  writeFileSync(join(source, 'package.json'), `${JSON.stringify({ name, version })}\n`);
  if (entry) {
    writeFileSync(join(source, 'bin', 'pnpm.mjs'), "console.log('pnpm');\n");
    if (executable) chmodSync(join(source, 'bin', 'pnpm.mjs'), 0o755);
  }
  writeFileSync(join(source, 'dist', 'nested', 'payload.mjs'), 'void 0;\n');
  return archive(source, archiveRoot, join(root, `pnpm-test-${fixtures}.tgz`));
}

/** A stand-in for npm install: the registry layout a closure install produces. */
function fakeInstaller() {
  return (tgz, dest) => {
    const moduleDir = join(dest, 'node_modules', '@deepseek-ai', 'dsh');
    mkdirSync(moduleDir, { recursive: true });
    execFileSync('tar', ['-xzf', tgz, '-C', moduleDir, '--strip-components', '1'], { stdio: ['ignore', 'ignore', 'pipe'] });
  };
}

/** Arguments for one staging run of `root`'s output; the ledger is written separately. */
function stageArgs(root, dsh) {
  return {
    output: join(root, 'out'),
    dshTgz: dsh.tgz,
    brandDir: BRAND_DIR,
    lockPath: join(root, 'runtime-lock.json'),
    repoRoot: REPO_ROOT,
    installer: fakeInstaller(),
  };
}

/** A ledger naming the dsh fixture, with any dsh field to vary. */
function ledger(dsh, { dsh: varied = {} } = {}) {
  return {
    schema: 'heluo-desktop-runtime-lock/1',
    dsh: { version: '0.0.0-test', sha256: dsh.sha256, bytes: dsh.bytes.length, ...varied },
  };
}

const pulsarTargets = ['win-x64', 'mac-arm64', 'linux-x64', 'linux-arm64'];

/** A slimmed SDK layout with minimal native headers carrying the same file types as the four official addons. */
function pulsarSdk(root, target) {
  const directory = join(root, 'pulsar-sdk-' + target);
  const module = join(directory, 'node_modules', 'pulsar-client');
  const binding = join(module, 'lib', 'binding');
  mkdirSync(binding, { recursive: true });
  mkdirSync(join(module, 'src'), { recursive: true });
  writeFileSync(join(module, 'package.json'), JSON.stringify({ name: 'pulsar-client', version: '1.18.0', main: 'index.js' }));
  writeFileSync(join(module, 'index.js'), 'module.exports = {};\n');
  writeFileSync(join(module, 'LICENSE'), 'Apache License 2.0\n');
  writeFileSync(join(module, 'NOTICE'), 'Apache Pulsar Client Node.js\n');
  writeFileSync(join(module, 'THIRD-PARTY-NOTICES.txt'), 'Third-party notices\n');
  writeFileSync(join(module, 'src', 'cert.pem'), '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
  const bytes = fakeCliLauncherBytes(({ 'win-x64': 'win32-x64', 'mac-arm64': 'darwin-arm64' })[target] ?? target);
  if (target === 'win-x64') bytes.writeUInt16LE(0x2002, bytes.readUInt32LE(60) + 22); // DLL
  else if (target === 'mac-arm64') bytes.writeUInt32LE(8, 12); // MH_BUNDLE
  else bytes.writeUInt16LE(3, 16); // ET_DYN
  const file = join(binding, 'pulsar.node');
  writeFileSync(file, bytes);
  return { directory, module, file, bytes, digest: sha256(bytes) };
}

function pulsarLock(target, digest) {
  return { version: '1.18.0', targets: { [target]: { nativeSha256: digest } } };
}

function listTree(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .map((entry) => `${entry.parentPath.slice(directory.length + 1).replaceAll('\\', '/')}/${entry.name}`.replace(/^\//u, ''))
    .sort();
}

/** An installed pulsar-client npm tree with the upstream anchor sources, protobufjs, long and unrelated packages. */
function installedPulsarFixture(root) {
  const directory = join(root, 'installed');
  const module = join(directory, 'node_modules', 'pulsar-client');
  mkdirSync(join(module, 'src'), { recursive: true });
  mkdirSync(join(module, 'lib', 'binding'), { recursive: true });
  writeFileSync(join(module, 'package.json'), JSON.stringify({
    name: 'pulsar-client', version: '1.18.0', main: 'index.js', license: 'Apache-2.0',
    dependencies: { '@mapbox/node-pre-gyp': '^2.0.0', protobufjs: '^8.4.2' },
  }));
  writeFileSync(join(module, 'LICENSE'), 'Apache License 2.0\n');
  writeFileSync(join(module, 'NOTICE'), 'Apache Pulsar Client Node.js\n');
  writeFileSync(join(module, 'src', 'pulsar-binding.js'), [
    "const path = require('path');",
    "const binary = require('@mapbox/node-pre-gyp');",
    '',
    "const bindingPath = binary.find(path.resolve(path.join(__dirname, '../package.json')));",
    '// eslint-disable-next-line import/no-dynamic-require',
    'const binding = require(bindingPath);',
    '// eslint-disable-next-line no-multi-assign',
    'module.exports = exports = binding;',
    '',
  ].join('\n'));
  writeFileSync(join(module, 'src', 'Client.js'), [
    "const fs = require('fs');",
    "const PulsarBinding = require('./pulsar-binding');",
    '',
    'const certsFilePath = `${__dirname}/cert.pem`;',
    '',
    'module.exports = { fs, PulsarBinding, certsFilePath };',
    '',
  ].join('\n'));
  writeFileSync(join(module, 'src', 'ProtobufNativeSchema.js'), [
    "const protobuf = require('protobufjs');",
    "const descriptor = require('protobufjs/ext/descriptor');",
    'module.exports = { protobuf, descriptor };',
    '',
  ].join('\n'));
  writeFileSync(join(module, 'index.js'), [
    "const PulsarBinding = require('./src/pulsar-binding');",
    "const Client = require('./src/Client');",
    "const ProtobufNativeSchema = require('./src/ProtobufNativeSchema');",
    'module.exports = { PulsarBinding, Client, ProtobufNativeSchema };',
    '',
  ].join('\n'));
  writeFileSync(join(module, 'lib', 'binding', 'pulsar.node'), 'native placeholder\n');
  writeFileSync(join(module, 'src', 'cert.pem'), '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');

  const protobuf = join(directory, 'node_modules', 'protobufjs');
  mkdirSync(join(protobuf, 'ext'), { recursive: true });
  mkdirSync(join(protobuf, 'google'), { recursive: true });
  writeFileSync(join(protobuf, 'package.json'), JSON.stringify({
    name: 'protobufjs', version: '8.8.1', license: 'BSD-3-Clause', main: 'index.js', dependencies: { long: '^5.3.2' },
  }));
  writeFileSync(join(protobuf, 'index.js'), "module.exports = { long: require('long'), descriptor: require('protobufjs/ext/descriptor') };\n");
  writeFileSync(join(protobuf, 'ext', 'descriptor.js'), 'module.exports = { FileDescriptorSet: {} };\n');
  const authorAddress = ['synthetic-author', 'corp.example'].join('@');
  writeFileSync(join(protobuf, 'LICENSE'), `BSD 3-Clause License\n\nContact ${authorAddress}\n`);
  writeFileSync(join(protobuf, 'google', 'LICENSE'), 'Google BSD License\n');

  const long = join(directory, 'node_modules', 'long');
  mkdirSync(long, { recursive: true });
  writeFileSync(join(long, 'package.json'), JSON.stringify({ name: 'long', version: '5.3.2', license: 'Apache-2.0', main: 'index.js' }));
  writeFileSync(join(long, 'index.js'), 'module.exports = { Long: true };\n');
  writeFileSync(join(long, 'LICENSE'), 'Apache License 2.0\n');

  for (const [name, manifest] of [
    ['tar', { name: 'tar', version: '7.5.8', license: 'ISC' }],
    ['@mapbox/node-pre-gyp', { name: '@mapbox/node-pre-gyp', version: '2.0.3', license: 'BSD-3-Clause' }],
  ]) {
    const packageDir = join(directory, 'node_modules', ...name.split('/'));
    mkdirSync(packageDir, { recursive: true });
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(packageDir, 'index.js'), `module.exports = ${JSON.stringify(name)};\n`);
    writeFileSync(join(packageDir, 'LICENSE'), `${name} license\n`);
  }
  return { directory, module };
}

/** Stage the dsh fixture against a ledger written to disk: the matching row, with any field to vary. */
function stageWith(root, dsh, { dsh: variedDsh = {}, target } = {}) {
  const args = { ...stageArgs(root, dsh), target };
  writeFileSync(args.lockPath, `${JSON.stringify(ledger(dsh, { dsh: variedDsh }), null, 2)}\n`);
  return stagePayload(args);
}

test('Pulsar release lock covers each target and its exact Apache archive', () => {
  const { pulsar } = JSON.parse(readFileSync(join(REPO_ROOT, 'services/forge-desktop/runtime-lock.json')));
  const sdk = JSON.parse(readFileSync(join(REPO_ROOT, 'services/forge-desktop/pulsar-sdk/package.json')));
  assert.equal(pulsar.version, sdk.dependencies['pulsar-client']);
  assert.deepEqual(Object.keys(pulsar.targets).sort(), [...pulsarTargets].sort());
  const names = ['win32-unknown-x64', 'darwin-unknown-arm64', 'linux-glibc-x64', 'linux-glibc-arm64'];
  for (const [i, target] of pulsarTargets.entries()) {
    const record = pulsar.targets[target];
    assert.equal(record.archiveUrl, `https://archive.apache.org/dist/pulsar/pulsar-client-node/pulsar-client-node-${pulsar.version}/napi-${names[i]}.tar.gz`);
    assert.match(record.archiveSha512, /^[a-f0-9]{128}$/u);
    assert.match(record.nativeSha256, /^[a-f0-9]{64}$/u);
  }
});

test('Pulsar preparation refuses a modified archive before extracting and never executes the cross-built addon', (t) => {
  const root = temp(t);
  const target = 'linux-arm64';
  const sdk = pulsarSdk(root, target);
  const module = join(sdk.directory, 'node_modules/pulsar-client');
  const { bytes } = archive(dirname(sdk.file), 'binding', join(root, 'arm.tgz'));
  const lock = pulsarLock(target, sdk.digest);
  lock.targets[target].archiveSha512 = createHash('sha512').update(bytes).digest('hex');
  rmSync(sdk.file);
  assert.throws(() => installPulsarAddon(sdk.directory, target, Buffer.concat([bytes, Buffer.of(0)]), lock), /archive digest/u);
  assert.equal(existsSync(sdk.file), false);
  installPulsarAddon(sdk.directory, target, bytes, lock);
  assert.deepEqual(readFileSync(sdk.file), sdk.bytes);
  assert.match(readFileSync(join(module, 'src/cert.pem'), 'utf8'), /^-----BEGIN CERTIFICATE-----/u);
});

for (const [index, target] of pulsarTargets.entries()) {
  test(`${target} 暂存校验 Pulsar 架构、摘要与 SDK 版本`, (t) => {
    const root = temp(t);
    const artifact = fixtureTgz(root);
    const sdk = pulsarSdk(root, target);
    const args = { ...stageArgs(root, artifact), target, pulsarSdk: sdk.directory };
    const pin = (digest) => writeFileSync(args.lockPath, JSON.stringify({ ...ledger(artifact), pulsar: pulsarLock(target, digest) }));
    pin(sdk.digest);
    const record = stagePayload(args);
    const staged = join(args.output, 'resources', 'pulsar-sdk');
    const client = join(staged, 'node_modules', 'pulsar-client');
    for (const file of PULSAR_SDK_FILES) assert.equal(existsSync(join(client, file)), true, `${target} stages ${file}`);
    assert.equal(record.pulsarSdk.version, '1.18.0');
    assert.equal(record.pulsarSdk.entry, 'node_modules/pulsar-client/index.js');
    assert.equal(record.pulsarSdk.files, PULSAR_SDK_FILES.length);
    assert.equal(record.pulsarSdk.entries, 12, 'seven files and five directories');
    assert.deepEqual(record.pulsarSdk.budget, PULSAR_SDK_BUDGET);
    assert.equal(record.pulsarSdk.nativeSha256, sdk.digest);
    const stagedBytes = PULSAR_SDK_FILES.reduce((total, file) => total + statSync(join(client, file)).size, 0);
    assert.equal(record.pulsarSdk.bytes, stagedBytes);
    assert.throws(
      () => verifyPulsarSdk(sdk.directory, target, pulsarLock(target, sdk.digest), { budget: { ...PULSAR_SDK_BUDGET, maxEntries: 11 } }),
      (error) => error instanceof PulsarSdkError && error.code === 'PULSAR_SDK_BUDGET_EXCEEDED' && /12 entries/u.test(error.message),
    );
    assert.throws(
      () => verifyPulsarSdk(sdk.directory, target, pulsarLock(target, sdk.digest), { budget: { ...PULSAR_SDK_BUDGET, maxBytes: record.pulsarSdk.bytes - 1 } }),
      (error) => error instanceof PulsarSdkError && error.code === 'PULSAR_SDK_BUDGET_EXCEEDED' && /exceeding budget/u.test(error.message),
    );
    const copy = join(client, 'lib', 'binding', 'pulsar.node');
    assert.deepEqual(readFileSync(copy), sdk.bytes);
    const altered = Buffer.concat([sdk.bytes, Buffer.of(1)]);
    writeFileSync(sdk.file, altered);
    assert.throws(() => stagePayload(args), { code: 'PULSAR_SDK_INVALID', message: /digest/u });
    const other = pulsarSdk(root, pulsarTargets[(index + 1) % pulsarTargets.length]);
    pin(other.digest);
    assert.throws(() => stagePayload({ ...args, pulsarSdk: other.directory }), { code: 'PULSAR_SDK_INVALID', message: /target/u });
    pin(sdk.digest);
    writeFileSync(sdk.file, sdk.bytes);
    writeFileSync(join(sdk.directory, 'node_modules/pulsar-client/package.json'), JSON.stringify({ name: 'pulsar-client', version: '1.17.0' }));
    assert.throws(() => stagePayload(args), { code: 'PULSAR_SDK_INVALID' });
    assert.deepEqual(readFileSync(copy), sdk.bytes, 'a bad SDK leaves the previous staging intact');
  });
}

test('Pulsar 暂存拒绝缺件、额外条目或符号链接，不通过白名单以外的散件；预算与布局校验 fail-closed', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const target = 'linux-x64';
  const sdk = pulsarSdk(root, target);
  const args = { ...stageArgs(root, artifact), target, pulsarSdk: sdk.directory };
  writeFileSync(args.lockPath, JSON.stringify({ ...ledger(artifact), pulsar: pulsarLock(target, sdk.digest) }));
  const lock = pulsarLock(target, sdk.digest);
  assert.equal(verifyPulsarSdk(sdk.directory, target, lock).files, PULSAR_SDK_FILES.length);

  const extra = join(sdk.module, 'lib', 'binding', 'extra.txt');
  writeFileSync(extra, 'stray\n');
  assert.throws(() => verifyPulsarSdk(sdk.directory, target, lock), { code: 'PULSAR_SDK_INVALID', message: /unexpected entries/u });
  assert.throws(() => stagePayload(args), { code: 'PULSAR_SDK_INVALID', message: /unexpected entries/u });
  rmSync(extra);

  const missing = join(sdk.module, 'src', 'cert.pem');
  const cert = readFileSync(missing);
  rmSync(missing);
  assert.throws(() => stagePayload(args), { code: 'PULSAR_SDK_INVALID', message: /missing: node_modules\/pulsar-client\/src\/cert\.pem/u });
  writeFileSync(missing, cert);

  const legal = join(sdk.module, 'LICENSE');
  const license = readFileSync(legal);
  rmSync(legal);
  assert.throws(() => stagePayload(args), { code: 'PULSAR_SDK_INVALID', message: /missing: node_modules\/pulsar-client\/LICENSE/u });
  writeFileSync(legal, license);

  // Replacing a file with a simulator-side link is refused rather than followed.
  const real = join(sdk.module, 'NOTICE.real');
  writeFileSync(real, 'notice\n');
  rmSync(join(sdk.module, 'NOTICE'));
  symlinkSync(real, join(sdk.module, 'NOTICE'));
  assert.throws(() => verifyPulsarSdk(sdk.directory, target, lock), { code: 'PULSAR_SDK_INVALID', message: /symbolic link/u });
});

test('Pulsar 打包器生成单文件入口、固定原生库与证书路径，剥离 npm 依赖树并保留许可文件', async (t) => {
  const root = temp(t, 'forge-pulsar-bundle-test-');
  const fixture = installedPulsarFixture(root);
  const source = join(fixture.module, 'src');
  await slimPulsarSdk(fixture.directory);
  assert.deepEqual(listTree(fixture.directory), [
    'node_modules',
    'node_modules/pulsar-client',
    'node_modules/pulsar-client/LICENSE',
    'node_modules/pulsar-client/NOTICE',
    'node_modules/pulsar-client/THIRD-PARTY-NOTICES.txt',
    'node_modules/pulsar-client/index.js',
    'node_modules/pulsar-client/lib',
    'node_modules/pulsar-client/lib/binding',
    'node_modules/pulsar-client/lib/binding/pulsar.node',
    'node_modules/pulsar-client/package.json',
    'node_modules/pulsar-client/src',
    'node_modules/pulsar-client/src/cert.pem',
  ]);
  assert.equal(existsSync(join(fixture.module, 'node_modules')), false, 'the npm dependency tree is gone');
  assert.equal(existsSync(join(source, 'pulsar-binding.js')), false, 'upstream sources are gone');
  const manifest = JSON.parse(readFileSync(join(fixture.module, 'package.json'), 'utf8'));
  assert.equal(manifest.version, '1.18.0');
  const bundle = readFileSync(join(fixture.module, 'index.js'), 'utf8');
  assert.match(bundle, /pulsar\.node/u);
  assert.match(bundle, /cert\.pem/u);
  assert.match(bundle, /ProtobufNativeSchema/u);
  assert.match(bundle, /FileDescriptorSet/u);
  assert.doesNotMatch(bundle, /@mapbox\/node-pre-gyp/u);
  assert.doesNotMatch(bundle, /node_modules\/tar/u);
  assert.match(readFileSync(join(fixture.module, 'LICENSE'), 'utf8'), /Apache License 2\.0/u);
  assert.match(readFileSync(join(fixture.module, 'NOTICE'), 'utf8'), /Apache Pulsar Client Node\.js/u);
  const notices = readFileSync(join(fixture.module, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
  assert.match(notices, /protobufjs@8\.8\.1/u);
  assert.match(notices, /long@5\.3\.2/u);
  assert.match(notices, /google\/LICENSE/u);
  assert.doesNotMatch(notices, /tar@/u);
  assert.doesNotMatch(notices, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/u, 'notices carry no author addresses');

  // The same inputs bundle to the same bytes in another checkout path.
  const other = installedPulsarFixture(temp(t, 'forge-pulsar-bundle-other-'));
  await slimPulsarSdk(other.directory);
  assert.deepEqual(readFileSync(join(other.module, 'index.js')), readFileSync(join(fixture.module, 'index.js')));
});

test('Pulsar 打包器对上游绑定与证书源码锚点 fail-closed，不改写未通过检查的安装树', async (t) => {
  const cases = [
    (module) => {
      const path = join(module, 'src', 'pulsar-binding.js');
      writeFileSync(path, readFileSync(path, 'utf8').replace("binary.find(path.resolve(path.join(__dirname, '../package.json')))", "binary.find(path.resolve(__dirname, '../package.json'))"));
    },
    (module) => {
      const path = join(module, 'src', 'Client.js');
      writeFileSync(path, readFileSync(path, 'utf8').replace('`${__dirname}/cert.pem`', '`${__dirname}/cert.pem.bak`'));
    },
  ];
  for (const [index, mutate] of cases.entries()) {
    const fixture = installedPulsarFixture(temp(t, `forge-pulsar-anchor-${index}-`));
    mutate(fixture.module);
    const bindingBefore = readFileSync(join(fixture.module, 'src', 'pulsar-binding.js'), 'utf8');
    const clientBefore = readFileSync(join(fixture.module, 'src', 'Client.js'), 'utf8');
    await assert.rejects(slimPulsarSdk(fixture.directory), {
      code: 'PULSAR_SDK_INVALID',
      message: /Unexpected pulsar-client src\/(?:pulsar-binding|Client)\.js: expected the locked upstream source anchor exactly once/u,
    });
    assert.equal(readFileSync(join(fixture.module, 'src', 'pulsar-binding.js'), 'utf8'), bindingBefore);
    assert.equal(readFileSync(join(fixture.module, 'src', 'Client.js'), 'utf8'), clientBefore);
    assert.equal(existsSync(join(fixture.directory, 'node_modules', 'protobufjs')), true, 'the installed tree is left intact');
  }
});

test('暂存布局与 layout.mjs 双向契约：dsh 入口与托盘图标落在 main.mjs 读取的路径，pnpm 只随内置运行时一份', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const record = stageWith(root, artifact, { target: 'win-x64' });
  const resources = join(root, 'out', 'resources');
  assert.equal(existsSync(join(resources, ...DSH_ENTRY_PARTS)), true, 'dsh entry must sit exactly where main.mjs reads it');
  assert.equal(readFileSync(join(resources, ...DSH_ENTRY_PARTS.slice(0, -2), 'lib', 'bin.js')).toString(), 'void 0;\n', 'artifact bytes unpack verbatim');
  assert.equal(existsSync(join(resources, ...TRAY_ICON_PARTS)), true, 'tray icon must sit exactly where main.mjs reads it');
  assert.equal(
    readFileSync(join(resources, ...TRAY_ICON_PARTS)).equals(readFileSync(join(BRAND_DIR, 'sizes/app-icon-256.png'))),
    true,
    'tray icon is byte-identical to the brand source',
  );
  assert.equal(existsSync(join(resources, ...TRAY_ICON_2X_PARTS)), false);
  assert.equal(existsSync(join(resources, ...STATUS_MARK_PARTS)), true, 'normal status mark must sit beside tray.png');
  assert.equal(
    readFileSync(join(resources, ...STATUS_MARK_PARTS)).equals(readFileSync(join(BRAND_DIR, 'sizes/app-icon-256.png'))),
    true,
    'normal status mark is byte-identical to sizes/app-icon-256.png',
  );
  assert.equal(existsSync(join(resources, ...STATUS_MARK_FAILED_PARTS)), true, 'failed status mark must sit beside tray.png');
  assert.equal(
    readFileSync(join(resources, ...STATUS_MARK_FAILED_PARTS)).equals(readFileSync(join(BRAND_DIR, 'states/xiaoyuan-failed-256.png'))),
    true,
    'failed status mark is byte-identical to states/xiaoyuan-failed-256.png',
  );
  assert.equal(record.statusMarks.normal.source, 'sizes/app-icon-256.png');
  assert.equal(record.statusMarks.failed.source, 'states/xiaoyuan-failed-256.png');
  assert.equal(record.layout.statusMark, STATUS_MARK_PARTS.join('/'));
  assert.equal(record.layout.statusMarkFailed, STATUS_MARK_FAILED_PARTS.join('/'));
  assert.equal(existsSync(join(resources, ...STATUS_PAGE_PARTS)), true, 'the setup page must sit beside the tray icon');
  assert.deepEqual(readFileSync(join(resources, ...UPDATE_PAGE_PARTS)), readFileSync(join(REPO_ROOT, 'services/forge-desktop/resources/update.html')));
  assert.equal(
    readFileSync(join(resources, ...STATUS_PAGE_PARTS)).equals(readFileSync(join(REPO_ROOT, 'services/forge-desktop/resources/status.html'))),
    true,
    'the setup page is byte-identical to the shell source',
  );
  assert.equal(record.dsh.version, '0.0.0-test');
  assert.equal(record.assets, null);
  assert.equal(record.pulsarSdk, null);
  // The pnpm the package operations run is the bundled runtime's one copy:
  // this stager unpacks none, so nothing sits at the place the old one did.
  assert.equal(existsSync(join(resources, 'pnpm')), false, 'no pnpm of its own is staged here');
  assert.equal(record.pnpm, undefined);
  assert.equal(record.layout.pnpmEntry, undefined);
});

for (const target of ['mac-arm64', 'mac-x64']) {
  test(`macOS 菜单栏图标保持 16pt，含 Retina 切图（${target}）`, (t) => {
    const root = temp(t);
    const artifact = fixtureTgz(root);
    stageWith(root, artifact, { target });
    const resources = join(root, 'out', 'resources');
    for (const [parts, size] of [[TRAY_ICON_PARTS, 16], [TRAY_ICON_2X_PARTS, 32]]) {
      const bytes = readFileSync(join(resources, ...parts));
      assert.deepEqual(pngSize(bytes), { width: size, height: size });
      assert.deepEqual(bytes, readFileSync(join(BRAND_DIR, `sizes/app-icon-${size}.png`)));
    }
    for (const [parts, source] of [[STATUS_MARK_PARTS, 'sizes/app-icon-256.png'], [STATUS_MARK_FAILED_PARTS, 'states/xiaoyuan-failed-256.png']]) {
      const bytes = readFileSync(join(resources, ...parts));
      assert.deepEqual(pngSize(bytes), { width: 256, height: 256 });
      assert.deepEqual(bytes, readFileSync(join(BRAND_DIR, source)));
    }
  });
}

test('缺少 states/xiaoyuan-failed-256.png 或尺寸错误时拒绝暂存（fail-closed）', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const brandDir = join(root, 'brand-missing-failed');
  mkdirSync(join(brandDir, 'sizes'), { recursive: true });
  const baseAssets = [16, 32, 256].map((size) => {
    const path = `sizes/app-icon-${size}.png`;
    const bytes = readFileSync(join(BRAND_DIR, path));
    writeFileSync(join(brandDir, path), bytes);
    return { path, bytes: bytes.length, sha256: sha256(bytes) };
  });
  writeFileSync(join(brandDir, 'manifest.json'), JSON.stringify({ assets: baseAssets }));
  const lockPath = join(root, 'runtime-lock.json');
  writeFileSync(lockPath, JSON.stringify(ledger(artifact)));
  assert.throws(
    () => stagePayload({ ...stageArgs(root, artifact), target: 'win-x64', brandDir, lockPath }),
    (error) => error?.code === 'UNREGISTERED_ASSET',
  );

  const badBrandDir = join(root, 'brand-bad-failed-size');
  mkdirSync(join(badBrandDir, 'sizes'), { recursive: true });
  mkdirSync(join(badBrandDir, 'states'), { recursive: true });
  const badAssets = [...baseAssets];
  for (const entry of baseAssets) {
    writeFileSync(join(badBrandDir, entry.path), readFileSync(join(brandDir, entry.path)));
  }
  const wrongSizeBytes = readFileSync(join(BRAND_DIR, 'sizes/app-icon-128.png'));
  writeFileSync(join(badBrandDir, 'states/xiaoyuan-failed-256.png'), wrongSizeBytes);
  badAssets.push({ path: 'states/xiaoyuan-failed-256.png', bytes: wrongSizeBytes.length, sha256: sha256(wrongSizeBytes) });
  writeFileSync(join(badBrandDir, 'manifest.json'), JSON.stringify({ assets: badAssets }));
  assert.throws(
    () => stagePayload({ ...stageArgs(root, artifact), target: 'win-x64', brandDir: badBrandDir, lockPath }),
    refused('BRAND_MARK_SIZE_MISMATCH'),
  );
});

test('macOS 菜单栏 Retina 切图尺寸错误时，保留上次暂存结果', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const brandDir = join(root, 'brand');
  mkdirSync(join(brandDir, 'sizes'), { recursive: true });
  const assets = [16, 32, 256].map((size) => {
    const path = `sizes/app-icon-${size}.png`;
    const bytes = readFileSync(join(BRAND_DIR, size === 32 ? 'sizes/app-icon-256.png' : path));
    writeFileSync(join(brandDir, path), bytes);
    return { path, bytes: bytes.length, sha256: sha256(bytes) };
  });
  writeFileSync(join(brandDir, 'manifest.json'), JSON.stringify({ assets }));
  const args = { ...stageArgs(root, artifact), target: 'mac-arm64', brandDir };
  writeFileSync(args.lockPath, JSON.stringify(ledger(artifact)));
  mkdirSync(args.output);
  const previous = join(args.output, 'previous.txt');
  writeFileSync(previous, 'previous staging output');
  assert.throws(() => stagePayload(args), refused('BRAND_TRAY_SIZE_MISMATCH'));
  assert.equal(readFileSync(previous, 'utf8'), 'previous staging output');
});

test('员工资产目录按 ASSETS_DIR 原样暂存：暂存的就是员工包本身', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  // A valid employee package: what is staged is inspected as it is.
  const assets = employeeAssetsFixture(root, 'employee');
  const args = { ...stageArgs(root, artifact), employeeAssets: assets, target: 'win-x64' };
  writeFileSync(args.lockPath, `${JSON.stringify(ledger(artifact))}\n`);
  const record = stagePayload(args);
  const staged = join(root, 'out', 'resources', ASSETS_DIR);
  assert.equal(existsSync(join(staged, 'employee-manifest.json')), true);
  assert.equal(record.assets, ASSETS_DIR);
  assert.equal(readFileSync(join(staged, 'employee-manifest.json'), 'utf8'), readFileSync(join(assets, 'employee-manifest.json'), 'utf8'));

  const originalManifest = readFileSync(join(assets, 'employee-manifest.json'), 'utf8');
  const manifestPath = join(assets, 'employee-manifest.json');
  writeFileSync(manifestPath, JSON.stringify({ ...JSON.parse(originalManifest), coremail: { target: 'macos-arm64' } }));
  const sumsPath = join(assets, 'SHA256SUMS');
  writeFileSync(sumsPath, readFileSync(sumsPath, 'utf8').replace(
    `${sha256(originalManifest)}  employee-manifest.json`,
    `${sha256(readFileSync(manifestPath))}  employee-manifest.json`,
  ));
  assert.throws(() => stagePayload(args), refused('COREMAIL_TARGET_INVALID'));
  assert.equal(readFileSync(join(staged, 'employee-manifest.json'), 'utf8'), originalManifest);
});

/**
 * A valid employee package: one versioned enterprise plugin and the installer. `plaintextSecret`
 * adds the legacy heluo-client-secret/1 delivery; `secrets` the secrets manifest a current build
 * writes; `xiaoyuan` the Xiaoyuan plugin with its connection in the unified configuration file, its
 * row limited to the networks of `xiaoyuanZones` when given;
 * `extensions` the roles of the other extensions the employee job built into the package, a row
 * and a tarball each; `cli` the CLI launchers of every target.
 */
function employeeAssetsFixture(root, name, {
  version = '1.2.3', plaintextSecret = false, secrets = [], xiaoyuan = false, xiaoyuanZones, extensions = [], cli = false,
} = {}) {
  const assets = join(root, name);
  const tarball = 'enterprise-plugin/forge-enterprise.tgz';
  const payload = 'enterprise fixture';
  const secret = 'synthetic client secret for staging';
  const files = new Map([
    [tarball, payload],
    ['installer/init-enterprise-plugin.mjs', 'export {}\n'],
  ]);
  // The Xiaoyuan plugin as the employee build adds it when the list names it.
  const xiaoyuanTarball = 'xiaoyuan-plugin/forge-plugin-xiaoyuan.tgz';
  if (xiaoyuan) files.set(xiaoyuanTarball, 'xiaoyuan plugin fixture');
  // Every other extension in `<role>-plugin/`, as the employee job built it once.
  const extensionRows = extensions.map((role) => {
    const file = `${role}-plugin/${role}.tgz`;
    files.set(file, `${role} plugin fixture`);
    return { role, name: `@heluo/forge-plugin-${role}`, version, file, sha256: sha256(files.get(file)) };
  });
  if (xiaoyuan) {
    files.set('enterprise-config.json', JSON.stringify({
      schema: 'heluo-enterprise-config/1',
      config: { iam: { issuer: 'https://iam.corp.example' }, xiaoyuan: { botName: 'corp-helper' } },
    }));
  }
  const binaries = cli ? fakeCliLaunchers({ assetsRoot: assets }) : [];
  if (cli) files.set('installer/cli-registration.mjs', 'export {}\n');
  // `secrets` names the delivered secrets: `iam` is the IAM client secret, bound
  // to its client; `xiaoyuan` is the token of another extension.
  const delivered = secrets.map((name) => {
    const [entry, value] = name === 'iam'
      ? [{
        plugin: '@heluo/forge-core-iam', namespace: 'iam', ref: 'fixture', file: 'iam-client-secret.txt', cipher: CLIENT_SECRET_CIPHER,
        binding: { issuer: 'https://iam.corp.example', clientId: 'fixture', clientAuthMethod: 'client_secret_post' },
      }, secret]
      : [{
        plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', ref: 'xiaoyuan_dev_pulsar_token', file: 'xiaoyuan-dev-pulsar-token.txt',
        cipher: CLIENT_SECRET_CIPHER,
      }, 'synthetic pulsar token for staging'];
    const sealed = encryptDeliverySecret(Buffer.from(value, 'utf8'), entry);
    files.set(`${SECRETS_DIRECTORY}/${entry.file}`, sealed);
    return { entry, value, sealed };
  });
  if (delivered.length > 0) {
    files.set(`${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`, JSON.stringify({
      schema: SECRETS_DELIVERY_SCHEMA,
      secrets: delivered.map(({ entry, sealed }) => ({ ...entry, sha256: sha256(sealed), bytes: sealed.length })),
    }));
  }
  if (plaintextSecret) {
    files.set('enterprise-plugin/iam-client-secret.txt', secret);
    files.set('enterprise-plugin/client-secret.json', JSON.stringify({
      schema: 'heluo-client-secret/1', file: 'iam-client-secret.txt', sha256: sha256(secret), bytes: Buffer.byteLength(secret),
      issuer: 'https://iam.corp.example', clientId: 'fixture', clientAuthMethod: 'client_secret_post', clientSecretRef: 'fixture',
    }));
  }
  const sidecar = JSON.stringify({
    schema: 'heluo-private-release/1',
    entry: { name: '@heluo/forge-enterprise-bundle', version },
    tarball: { name: 'forge-enterprise.tgz', sha256: sha256(payload), bytes: Buffer.byteLength(payload) },
    // The sidecar is the private bundle's own account: it knows the IAM client
    // secret, not the secrets the employee package adds around it.
    config: { secretEmbedded: plaintextSecret || secrets.includes('iam'), clientSecretEmbedded: plaintextSecret || secrets.includes('iam') },
  });
  files.set('enterprise-plugin/private-release.json', sidecar);
  files.set('enterprise-plugin/SHA256SUMS', `${sha256(payload)}  forge-enterprise.tgz\n${sha256(sidecar)}  private-release.json\n`);
  files.set('employee-manifest.json', JSON.stringify({
    schema: 'heluo-employee-package/1', clientSecretEmbedded: plaintextSecret || secrets.includes('iam'),
    // The employee package's flags speak for the whole package.
    ...(delivered.length === 0 ? {} : {
      secretEmbedded: true,
      deliveredSecrets: delivered.map(({ entry: { namespace } }) => (namespace === 'xiaoyuan' ? 'xiaoyuan.dev.pulsarToken' : 'iam.clientSecret')),
    }),
    // Key names only.
    ...(xiaoyuan ? { configKeys: ['iam', 'xiaoyuan'] } : {}),
    packages: [
      { role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version, file: tarball, sha256: sha256(payload) },
      ...(xiaoyuan ? [{ role: 'xiaoyuan', name: '@heluo/forge-plugin-xiaoyuan', version, file: xiaoyuanTarball, sha256: sha256(files.get(xiaoyuanTarball)),
        ...(xiaoyuanZones === undefined ? {} : { networkZones: xiaoyuanZones }) }] : []),
      ...extensionRows,
    ],
    ...(cli ? { cli: { protocol: 1, entrySha256: sha256('IAM entry'), binaries } } : {}),
  }));
  for (const [file, body] of files) {
    mkdirSync(dirname(join(assets, file)), { recursive: true });
    writeFileSync(join(assets, file), body);
  }
  const sums = [...[...files].map(([file, body]) => `${sha256(body)}  ${file}\n`), ...binaries.map(({ file, sha256: digest }) => `${digest}  ${file}\n`)];
  writeFileSync(join(assets, 'SHA256SUMS'), sums.join(''));
  return assets;
}

test('带扩展的员工包在四个目标上都一样：包不合格时停在员工包校验，而不是某个目标的门禁', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const assets = join(root, 'employee');
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, 'employee-manifest.json'), '{}\n');
  const args = { ...stageArgs(root, artifact), employeeAssets: assets };
  writeFileSync(args.lockPath, `${JSON.stringify(ledger(artifact))}\n`);
  // What is staged is inspected as it is, on every target alike.
  for (const target of ['mac-arm64', 'win-x64', 'linux-x64', 'linux-arm64']) {
    assert.throws(() => stagePayload({ ...args, target }),
      (error) => error instanceof StageError && error.code === 'ASSETS_INVALID' && /of the package/u.test(error.message), target);
  }
});

test('每个桌面目标都原样暂存员工包携带的扩展，自己不构建；Linux 剥离明文密钥后仍通过完整校验', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const args = stageArgs(root, artifact);
  writeFileSync(args.lockPath, `${JSON.stringify(ledger(artifact))}\n`);
  const staged = join(args.output, 'resources', ASSETS_DIR);
  // What the employee build wrote when the list named the extensions: a row each, with the
  // tarball the employee job built. The desktop job copies what the package carries and makes
  // no choice of its own.
  const listed = ['skills-manager', 'experts', 'devops-workbench', 'egm'];
  for (const [target, name, plaintextSecret] of [
    ['mac-arm64', 'mac', false], ['win-x64', 'win', false], ['linux-x64', 'linux-legacy', true], ['linux-arm64', 'linux', false],
  ]) {
    stagePayload({ ...args, target, employeeAssets: employeeAssetsFixture(root, name, { plaintextSecret, extensions: listed }) });
    const inspected = inspectEmployeePackage(staged);
    assert.equal(inspected.ok, true, inspected.problems?.join('; '));
    assert.deepEqual(inspected.manifest.packages.map(({ role }) => role), ['enterprise', ...listed], `${target} stages exactly the extensions the package carries`);
    assert.deepEqual(inspected.extensions, inspected.manifest.packages.slice(1).map(({ file }) => join(staged, file)), `${target} hands every extension to the installer`);
    if (plaintextSecret) {
      assert.equal(existsSync(join(staged, 'enterprise-plugin/iam-client-secret.txt')), false, '剥离明文密钥不动扩展');
      assert.equal(existsSync(join(staged, 'enterprise-plugin/client-secret.json')), false);
      assert.equal(inspected.manifest.clientSecretEmbedded, false);
    }
  }
  // A package that carries none ships none.
  stagePayload({ ...args, target: 'mac-arm64', employeeAssets: employeeAssetsFixture(root, 'none-declared') });
  const bare = inspectEmployeePackage(staged);
  assert.equal(bare.ok, true, bare.problems?.join('; '));
  assert.deepEqual(bare.manifest.packages.map(({ role }) => role), ['enterprise']);
});

test('四种桌面载荷只保留当前目标平台的企业 CLI，同步更新暂存清单与 SHA256SUMS 且不修改源员工包', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const assets = join(root, 'employee');
  const covered = new Map();
  const put = (file, body) => {
    mkdirSync(dirname(join(assets, file)), { recursive: true });
    writeFileSync(join(assets, file), body);
    covered.set(file, sha256(body));
  };
  const binaries = fakeCliLaunchers({ assetsRoot: assets });
  for (const { file, sha256: digest } of binaries) covered.set(file, digest);
  const tarball = 'enterprise-plugin/forge-enterprise.tgz';
  put(tarball, 'enterprise fixture');
  put('enterprise-plugin/private-release.json', JSON.stringify({
    schema: 'heluo-private-release/1',
    entry: { name: '@heluo/forge-enterprise-bundle', version: '0.1.0-corp.1' },
    tarball: { name: 'forge-enterprise.tgz', sha256: covered.get(tarball), bytes: Buffer.byteLength('enterprise fixture') },
    config: { secretEmbedded: false, clientSecretEmbedded: false },
  }));
  put('installer/init-enterprise-plugin.mjs', 'export {}\n');
  put('installer/cli-registration.mjs', 'export {}\n');
  const publishManifestAndSums = () => {
    put('employee-manifest.json', JSON.stringify({
      schema: 'heluo-employee-package/1',
      clientSecretEmbedded: false,
      packages: [{ role: 'enterprise', file: tarball, sha256: covered.get(tarball) }],
      cli: { protocol: 1, entrySha256: sha256('IAM entry'), binaries },
    }));
    const sums = [...covered].map(([file, digest]) => `${digest}  ${file}\n`).join('');
    writeFileSync(join(assets, 'SHA256SUMS'), sums);
    return sums;
  };
  const sums = publishManifestAndSums();
  const args = { ...stageArgs(root, artifact), employeeAssets: assets };
  writeFileSync(args.lockPath, JSON.stringify(ledger(artifact)));
  let lastStagedSums = null;
  for (const [target, cliTarget] of [
    ['mac-arm64', 'darwin-arm64'], ['win-x64', 'win32-x64'], ['linux-x64', 'linux-x64'], ['linux-arm64', 'linux-arm64'],
  ]) {
    const record = stagePayload({ ...args, target });
    const staged = join(args.output, 'resources', record.assets);
    const binary = binaries.find(({ target: name }) => name === cliTarget);
    const foreign = binaries.filter(({ target: name }) => name !== cliTarget);
    const inspected = inspectEmployeePackage(staged);
    assert.equal(inspected.ok, true, inspected.problems?.join('; '));
    assert.deepEqual(inspected.manifest.cli.binaries, [binary]);
    assert.equal(sha256(readFileSync(join(staged, binary.file))), binary.sha256);
    const stagedSums = readFileSync(join(staged, 'SHA256SUMS'), 'utf8');
    lastStagedSums = stagedSums;
    assert.equal(stagedSums.includes(`  ${binary.file}\n`), true);
    for (const item of foreign) {
      assert.equal(existsSync(join(staged, item.file)), false, `${target} must prune ${item.file}`);
      assert.equal(existsSync(join(staged, dirname(item.file))), false, `${target} must remove empty ${dirname(item.file)}`);
      assert.equal(stagedSums.includes(item.file), false, `${target} SHA256SUMS must drop ${item.file}`);
    }
    assert.deepEqual(record.prunedCli, {
      kept: cliTarget,
      removed: foreign.map((item) => ({ target: item.target, file: item.file, bytes: statSync(join(assets, item.file)).size })),
    });
    // Source multi-platform employee package must remain untouched.
    assert.equal(readFileSync(join(assets, 'SHA256SUMS'), 'utf8'), sums);
    for (const item of binaries) assert.equal(existsSync(join(assets, item.file)), true);
  }
  assert.throws(() => stagePayload({ ...args, target: 'mac-x64' }), refused('ASSETS_INVALID'));
  const win = binaries.find(({ target }) => target === 'win32-x64');
  const winArm = fakeCliLauncherBytes(win.target);
  winArm.writeUInt16LE(0xaa64, winArm.readUInt32LE(0x3c) + 4); // IMAGE_FILE_MACHINE_ARM64
  put(win.file, winArm);
  win.sha256 = covered.get(win.file);
  publishManifestAndSums();
  assert.throws(() => stagePayload({ ...args, target: 'win-x64' }), { code: 'ASSETS_INVALID', message: /wrong architecture.*win32-x64/u });
  assert.equal(readFileSync(join(args.output, 'resources', ASSETS_DIR, 'SHA256SUMS'), 'utf8'), lastStagedSums, 'refusal preserves the previous stage');

  put(win.file, fakeCliLauncherBytes(win.target));
  win.sha256 = covered.get(win.file);
  publishManifestAndSums();
  rmSync(join(assets, binaries[0].file));
  assert.throws(() => stagePayload({ ...args, target: 'mac-arm64' }), refused('ASSETS_INVALID'));
});

test('Linux DEB 暂存排除 IAM 密钥及其绑定，保留普通账户首启需要的资产', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const assets = join(root, 'employee');
  const tarball = 'enterprise-plugin/forge-enterprise.tgz';
  const sidecar = 'enterprise-plugin/private-release.json';
  const innerSums = 'enterprise-plugin/SHA256SUMS';
  const manifest = 'employee-manifest.json';
  const plaintext = 'enterprise-plugin/iam-client-secret.txt';
  const binding = 'enterprise-plugin/client-secret.json';
  const payload = 'enterprise fixture';
  const synthetic = 'synthetic client secret for staging';
  const sumLine = (file, body) => `${sha256(body)}  ${file}\n`;
  const nacosKeys = ['nacos.serverUrl', 'nacos.namespaceId', 'nacos.username', 'nacos.password'];
  const entries = new Map([
    [tarball, payload],
    [plaintext, synthetic],
    [binding, JSON.stringify({
      schema: 'heluo-client-secret/1', file: 'iam-client-secret.txt', sha256: sha256(synthetic), bytes: Buffer.byteLength(synthetic),
      issuer: 'https://iam.corp.example', clientId: 'fixture', clientAuthMethod: 'client_secret_post', clientSecretRef: 'fixture',
    })],
    ['installer/init-enterprise-plugin.mjs', 'export {}\n'],
    ['INSTALL.md', 'employee ZIP guide for automatic credential import'],
    [manifest, JSON.stringify({
      schema: 'heluo-employee-package/1', clientSecretEmbedded: true,
      packages: [{ role: 'enterprise', file: tarball, sha256: sha256(payload) }],
    })],
    [sidecar, JSON.stringify({
      schema: 'heluo-private-release/1',
      entry: { name: '@heluo/forge-enterprise-bundle', version: '0.1.0-corp.1' },
      tarball: { name: 'forge-enterprise.tgz', sha256: sha256(payload), bytes: Buffer.byteLength(payload) },
      config: { keys: nacosKeys, secretEmbedded: true, clientSecretEmbedded: true, embeddedSecrets: ['nacos.password'] },
    })],
  ]);
  entries.set(innerSums, sumLine('forge-enterprise.tgz', payload) + sumLine('private-release.json', entries.get(sidecar)));
  for (const [file, body] of entries) {
    mkdirSync(dirname(join(assets, file)), { recursive: true });
    writeFileSync(join(assets, file), body);
  }
  const sourceSums = [...entries].map(([file, body]) => sumLine(file, body)).join('');
  writeFileSync(join(assets, 'SHA256SUMS'), sourceSums);
  const args = { ...stageArgs(root, artifact), employeeAssets: assets };
  writeFileSync(args.lockPath, JSON.stringify(ledger(artifact)));
  const staged = join(args.output, 'resources', ASSETS_DIR);
  for (const target of ['linux-x64', 'linux-arm64']) {
    stagePayload({ ...args, target });
    assert.equal(existsSync(join(staged, plaintext)), false);
    assert.equal(existsSync(join(staged, binding)), false);
    const inspected = inspectEmployeePackage(staged);
    assert.equal(inspected.ok, true, inspected.problems?.join('; '));
    assert.equal(inspected.manifest.clientSecretEmbedded, false);
    assert.equal(inspected.secretDeliveryDigest, null);
    assert.equal(readPrivateRelease(inspected.pluginDirectory).secret, null);
    assert.deepEqual(JSON.parse(readFileSync(join(staged, sidecar))).config, {
      keys: nacosKeys, secretEmbedded: true, clientSecretEmbedded: false, embeddedSecrets: ['nacos.password'],
    });
    assert.equal(readFileSync(join(staged, tarball), 'utf8'), payload);
    const sums = readFileSync(join(staged, 'SHA256SUMS'), 'utf8');
    assert.equal(sums.includes(sha256(synthetic)) || sums.includes(plaintext) || sums.includes(binding), false);
    const privateSums = readFileSync(join(staged, innerSums), 'utf8');
    assert.equal(privateSums, sumLine('forge-enterprise.tgz', payload) + sumLine('private-release.json', readFileSync(join(staged, sidecar))));
    assert.equal(existsSync(join(staged, 'INSTALL.md')), false);
  }
  stagePayload({ ...args, target: 'win-x64' });
  assert.equal(readFileSync(join(staged, plaintext), 'utf8'), synthetic);
  assert.equal(readFileSync(join(staged, 'SHA256SUMS'), 'utf8'), sourceSums);
  assert.equal(readFileSync(join(assets, plaintext), 'utf8'), synthetic);
  assert.equal(readFileSync(join(assets, 'SHA256SUMS'), 'utf8'), sourceSums);
});

test('Linux 桌面载荷保留已加密的 heluo-client-secret/2 密钥交付文件', async (t) => {
  const { encryptClientSecretEnvelope, CLIENT_SECRET_CIPHER, CLIENT_SECRET_ENCRYPTED_SCHEMA } = await import('../scripts/init-enterprise-plugin.mjs');
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const assets = join(root, 'employee-assets');
  const payload = 'fixture enterprise bundle\n';
  const tarball = 'enterprise-plugin/forge-enterprise.tgz';
  const sidecar = 'enterprise-plugin/private-release.json';
  const manifest = 'employee-manifest.json';
  const innerSums = 'enterprise-plugin/SHA256SUMS';
  const secretFile = 'enterprise-plugin/iam-client-secret.txt';
  const bindingFile = 'enterprise-plugin/client-secret.json';
  const sumLine = (file, body) => `${sha256(body)}  ${file}\n`;
  const bindingBase = {
    schema: CLIENT_SECRET_ENCRYPTED_SCHEMA,
    cipher: CLIENT_SECRET_CIPHER,
    file: 'iam-client-secret.txt',
    issuer: 'https://iam.corp.example',
    clientId: 'fixture',
    clientAuthMethod: 'client_secret_post',
    clientSecretRef: 'fixture',
  };
  const encrypted = encryptClientSecretEnvelope(Buffer.from('synthetic-client-secret-value', 'utf8'), bindingBase);
  const entries = new Map([
    [tarball, payload],
    [secretFile, encrypted],
    [bindingFile, JSON.stringify({ ...bindingBase, sha256: sha256(encrypted), bytes: encrypted.length })],
    ['installer/init-enterprise-plugin.mjs', 'export {}\n'],
    ['INSTALL.md', 'employee ZIP guide\n'],
    [manifest, JSON.stringify({
      schema: 'heluo-employee-package/1', clientSecretEmbedded: true,
      packages: [{ role: 'enterprise', file: tarball, sha256: sha256(payload) }],
    })],
    [sidecar, JSON.stringify({
      schema: 'heluo-private-release/1',
      entry: { name: '@heluo/forge-enterprise-bundle', version: '0.1.0-corp.1' },
      tarball: { name: 'forge-enterprise.tgz', sha256: sha256(payload), bytes: Buffer.byteLength(payload) },
      config: { keys: ['iam.issuer'], secretEmbedded: true, clientSecretEmbedded: true, embeddedSecrets: [] },
    })],
  ]);
  entries.set(innerSums, sumLine('forge-enterprise.tgz', payload) + sumLine('private-release.json', entries.get(sidecar)));
  for (const [file, body] of entries) {
    mkdirSync(dirname(join(assets, file)), { recursive: true });
    writeFileSync(join(assets, file), body);
  }
  const sourceSums = [...entries].map(([file, body]) => sumLine(file, body)).join('');
  writeFileSync(join(assets, 'SHA256SUMS'), sourceSums);
  const args = { ...stageArgs(root, artifact), employeeAssets: assets };
  writeFileSync(args.lockPath, JSON.stringify(ledger(artifact)));
  const staged = join(args.output, 'resources', ASSETS_DIR);
  stagePayload({ ...args, target: 'linux-x64' });
  assert.equal(existsSync(join(staged, secretFile)), true);
  assert.equal(existsSync(join(staged, bindingFile)), true);
  const inspected = inspectEmployeePackage(staged);
  assert.equal(inspected.ok, true, inspected.problems?.join('; '));
  assert.equal(inspected.manifest.clientSecretEmbedded, true);
  assert.equal(readPrivateRelease(inspected.pluginDirectory).secret?.encrypted, true);
  assert.equal(readPrivateRelease(inspected.pluginDirectory).secret?.bytes.toString('utf8'), 'synthetic-client-secret-value');
});

test('Linux 桌面载荷按密钥清单判断：清单与它列出的加密文件原样暂存，清单不可信或与包的标志不符时不暂存', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const args = stageArgs(root, artifact);
  writeFileSync(args.lockPath, `${JSON.stringify(ledger(artifact))}\n`);
  const staged = join(args.output, 'resources', ASSETS_DIR);
  const xiaoyuan = '@heluo/forge-plugin-xiaoyuan';
  const secrets = ['iam', 'xiaoyuan'];

  // IAM 客户端密钥与另一个扩展的密钥各一个加密文件，一份清单。
  stagePayload({ ...args, target: 'linux-x64', employeeAssets: employeeAssetsFixture(root, 'manifest', { secrets }) });
  let inspected = inspectEmployeePackage(staged);
  assert.equal(inspected.ok, true, inspected.problems?.join('; '));
  assert.equal(inspected.manifest.clientSecretEmbedded, true);
  assert.equal(inspected.manifest.secretEmbedded, true);
  assert.deepEqual(inspected.secretFiles, [`${SECRETS_DIRECTORY}/iam-client-secret.txt`, `${SECRETS_DIRECTORY}/xiaoyuan-dev-pulsar-token.txt`]);
  assert.equal(existsSync(join(staged, SECRETS_DIRECTORY, SECRETS_DELIVERY_FILE)), true);
  // 没有回到 tarball 旁的两个文件：清单形态的包只有 `secrets/`。
  assert.equal(existsSync(join(staged, 'enterprise-plugin/iam-client-secret.txt')), false);
  assert.equal(existsSync(join(staged, 'enterprise-plugin/client-secret.json')), false);
  const release = readPrivateRelease(inspected.pluginDirectory);
  assert.equal(release.secret?.encrypted, true);
  assert.equal(release.secret?.bytes.toString('utf8'), 'synthetic client secret for staging');
  assert.deepEqual(release.credentials.map(({ plugin, ref, bytes }) => [plugin, ref, bytes.toString('utf8')]), [
    [xiaoyuan, 'xiaoyuan_dev_pulsar_token', 'synthetic pulsar token for staging'],
  ]);

  // 只有另一个扩展的密钥、没有 IAM 客户端密钥的包，同样原样暂存：IAM 的标志为假，总标志为真。
  stagePayload({ ...args, target: 'linux-arm64', employeeAssets: employeeAssetsFixture(root, 'others-only', { secrets: ['xiaoyuan'] }) });
  inspected = inspectEmployeePackage(staged);
  assert.equal(inspected.ok, true, inspected.problems?.join('; '));
  assert.equal(inspected.manifest.clientSecretEmbedded, false);
  assert.equal(inspected.manifest.secretEmbedded, true);
  assert.deepEqual(inspected.secretFiles, [`${SECRETS_DIRECTORY}/xiaoyuan-dev-pulsar-token.txt`]);
  assert.equal(readPrivateRelease(inspected.pluginDirectory).secret, null);

  // 改包里的一个文件，并同步它在摘要清单里的那一行：摘要清单仍然认这个包，
  // 包里的内容却已经不是清单说的那样。
  const resealed = (name, source, edit) => {
    const assets = employeeAssetsFixture(root, name, { secrets: source });
    const sums = join(assets, 'SHA256SUMS');
    const rehash = (file) => {
      writeFileSync(sums, `${readFileSync(sums, 'utf8').split('\n').map((line) => (line.endsWith(`  ${file}`) ? `${sha256(readFileSync(join(assets, file)))}  ${file}` : line)).join('\n')}`);
    };
    edit(assets, rehash);
    return assets;
  };
  const stagingRefusal = (code, pattern) => (error) => error instanceof StageError && error.code === code && pattern.test(error.message);
  const stageLinux = (employeeAssets) => stagePayload({ ...args, target: 'linux-x64', employeeAssets });

  // 密钥文件被换掉，摘要清单不知情：盘点就拦下它。
  const tampered = employeeAssetsFixture(root, 'tampered', { secrets });
  writeFileSync(join(tampered, SECRETS_DIRECTORY, 'xiaoyuan-dev-pulsar-token.txt'), 'tampered');
  assert.throws(() => stageLinux(tampered), stagingRefusal('ASSETS_INVALID', /does not match its digest/u));

  // 摘要清单跟着改了：壳的盘点过得去，安装器对密钥清单的核对过不去——文件与清单为它
  // 记的摘要对不上。不暂存，输出目录不动。
  const swapped = resealed('swapped', secrets, (assets, rehash) => {
    const file = `${SECRETS_DIRECTORY}/xiaoyuan-dev-pulsar-token.txt`;
    writeFileSync(join(assets, file), 'tampered');
    rehash(file);
  });
  assert.equal(inspectEmployeePackage(swapped).ok, true, 'the shell\'s own inspection does not look at what the manifest says about a file');
  assert.throws(() => stageLinux(swapped), stagingRefusal('ASSETS_INVALID', /cannot verify the employee package's secrets manifest \(file-mismatch\)/u));
  assert.equal(existsSync(join(args.output, 'resources', SECRETS_DIRECTORY)), false, '输出目录里没有暂存到一半的密钥');

  // 清单自己不成立，例如同一个引用列了两次。
  const duplicated = resealed('duplicated', secrets, (assets, rehash) => {
    const file = `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`;
    const manifest = JSON.parse(readFileSync(join(assets, file), 'utf8'));
    manifest.secrets.push(manifest.secrets[1]);
    writeFileSync(join(assets, file), JSON.stringify(manifest));
    rehash(file);
  });
  assert.throws(() => stageLinux(duplicated), stagingRefusal('ASSETS_INVALID', /cannot verify the employee package's secrets manifest \(invalid\)/u));

  // 包的标志与包里的密钥清单说的不是一回事：不暂存。改标志的同时改摘要清单里的那一行，
  // 每次只错一项。
  const disagreeing = (name, source, edit) => resealed(name, source, (assets, rehash) => {
    const file = 'employee-manifest.json';
    const manifest = JSON.parse(readFileSync(join(assets, file), 'utf8'));
    edit(manifest);
    writeFileSync(join(assets, file), JSON.stringify(manifest));
    rehash(file);
  });
  const doNotAgree = (employeeAssets) => assert.throws(() => stageLinux(employeeAssets), stagingRefusal('ASSETS_INVALID', /do not agree/u));
  // 清单里有 IAM 客户端密钥，包却说没有。
  doNotAgree(disagreeing('disagreeing', secrets, (manifest) => {
    delete manifest.secretEmbedded;
    manifest.clientSecretEmbedded = false;
  }));
  // 清单里只有另一个扩展的密钥，IAM 的标志本来就该是假，总标志却说包里没有密钥。
  doNotAgree(disagreeing('disagreeing-total', ['xiaoyuan'], (manifest) => { manifest.secretEmbedded = false; }));
  // 清单里只有另一个扩展的密钥，包却说带 IAM 客户端密钥。
  doNotAgree(disagreeing('disagreeing-iam', ['xiaoyuan'], (manifest) => { manifest.clientSecretEmbedded = true; }));
  // 清单里有 IAM 客户端密钥，包说带了密钥、却没带 IAM 的那一条。
  doNotAgree(disagreeing('disagreeing-no-iam', secrets, (manifest) => { manifest.clientSecretEmbedded = false; }));
});

for (const target of pulsarTargets) {
  test(`${target} 保留小原的办公网限定和插件归档，安装器按区域裁定是否安装`, (t) => {
    const root = temp(t);
    const artifact = fixtureTgz(root);
    const args = stageArgs(root, artifact);
    const sdk = pulsarSdk(root, target);
    writeFileSync(args.lockPath, JSON.stringify({ ...ledger(artifact), pulsar: pulsarLock(target, sdk.digest) }));
    const employeeAssets = employeeAssetsFixture(root, 'office-only', { xiaoyuan: true, xiaoyuanZones: ['office'] });
    stagePayload({ ...args, target, employeeAssets, pulsarSdk: sdk.directory });
    const inspected = inspectEmployeePackage(join(args.output, 'resources', ASSETS_DIR));
    assert.equal(inspected.ok, true, inspected.problems?.join('; '));
    assert.deepEqual(inspected.manifest.packages.find(({ role }) => role === 'xiaoyuan').networkZones, ['office']);
    assert.equal(inspected.xiaoyuan.sha256, sha256('xiaoyuan plugin fixture'));
  });

  test(`${target} 随包保留小原插件、加密令牌和连接配置，缺少原生库则拒绝暂存`, (t) => {
    const root = temp(t);
    const artifact = fixtureTgz(root);
    const args = { ...stageArgs(root, artifact), target };
    const sdk = pulsarSdk(root, target);
    writeFileSync(args.lockPath, JSON.stringify({ ...ledger(artifact), pulsar: pulsarLock(target, sdk.digest) }));
    for (const secrets of [['iam', 'xiaoyuan'], ['xiaoyuan']]) {
      const source = employeeAssetsFixture(root, 'source-' + secrets.length, { secrets, xiaoyuan: true, cli: true });
      const sourceSums = readFileSync(join(source, 'SHA256SUMS'), 'utf8');
      const output = join(root, 'failed');
      assert.throws(() => stagePayload({ ...args, output, employeeAssets: source }), refused('PULSAR_SDK_INVALID'));
      assert.equal(existsSync(output), false);
      stagePayload({ ...args, employeeAssets: source, pulsarSdk: sdk.directory });
      const staged = join(args.output, 'resources', ASSETS_DIR);
      const inspected = inspectEmployeePackage(staged);
      assert.equal(inspected.ok, true, inspected.problems?.join('; '));
      assert.deepEqual(inspected.manifest.packages.map(({ name }) => name), ['@heluo/forge-enterprise-bundle', '@heluo/forge-plugin-xiaoyuan']);
      assert.equal(inspected.manifest.secretEmbedded, true);
      assert.equal(inspected.manifest.clientSecretEmbedded, secrets.includes('iam'));
      assert.deepEqual(inspected.secretFiles, secrets.map((id) => SECRETS_DIRECTORY + '/' +
        (id === 'iam' ? 'iam-client-secret.txt' : 'xiaoyuan-dev-pulsar-token.txt')));
      assert.deepEqual(inspected.manifest.configKeys, ['iam', 'xiaoyuan']);
      for (const file of ['enterprise-config.json', 'xiaoyuan-plugin/forge-plugin-xiaoyuan.tgz', ...inspected.secretFiles]) {
        assert.deepEqual(readFileSync(join(staged, file)), readFileSync(join(source, file)));
      }
      const expectedCliTarget = ({ 'win-x64': 'win32-x64', 'mac-arm64': 'darwin-arm64' })[target] ?? target;
      assert.deepEqual(inspected.manifest.cli.binaries.map(({ target: name }) => name), [expectedCliTarget]);
      const stagedSums = readFileSync(join(staged, 'SHA256SUMS'), 'utf8');
      assert.equal(stagedSums.includes(`installer/cli/${expectedCliTarget}/`), true);
      for (const other of ['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'].filter((name) => name !== expectedCliTarget)) {
        assert.equal(stagedSums.includes(`installer/cli/${other}/`), false);
        assert.equal(existsSync(join(staged, 'installer/cli', other)), false);
      }
      assert.equal(readFileSync(join(source, 'SHA256SUMS'), 'utf8'), sourceSums);
    }
    const broken = employeeAssetsFixture(root, 'broken', { secrets: ['iam', 'xiaoyuan'], xiaoyuan: true });
    writeFileSync(join(broken, 'installer/init-enterprise-plugin.mjs'), 'export const changed = true;');
    assert.throws(() => stagePayload({ ...args, employeeAssets: broken, pulsarSdk: sdk.directory }),
      { code: 'ASSETS_INVALID', message: /installer\/init-enterprise-plugin\.mjs does not match its digest/u });
  });
}

test('mac-x64 开发暂存仍移除不适用的插件、连接和令牌', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const args = stageArgs(root, artifact);
  writeFileSync(args.lockPath, JSON.stringify(ledger(artifact)));
  const employeeAssets = employeeAssetsFixture(root, 'mac-x64', { secrets: ['xiaoyuan'], xiaoyuan: true });
  stagePayload({ ...args, target: 'mac-x64', employeeAssets });
  const staged = join(args.output, 'resources', ASSETS_DIR);
  const inspected = inspectEmployeePackage(staged);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.xiaoyuan, null);
  assert.equal(inspected.manifest.secretEmbedded, false);
  assert.deepEqual(inspected.manifest.deliveredSecrets, []);
  assert.equal(existsSync(join(staged, SECRETS_DIRECTORY)), false);
  assert.doesNotMatch(readFileSync(join(staged, 'enterprise-config.json'), 'utf8'), /xiaoyuan/u);
});

test('反向：dsh 的摘要、字节数与台账不符即拒绝，且不动已有输出（fail-closed）', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  mkdirSync(join(root, 'out', 'resources'), { recursive: true });
  writeFileSync(join(root, 'out', 'resources', 'leftover.txt'), 'previous run\n');

  assert.throws(() => stageWith(root, artifact, { dsh: { sha256: '0'.repeat(64) } }), refused('STAGE_DIGEST_MISMATCH'));
  assert.throws(() => stageWith(root, artifact, { dsh: { bytes: artifact.bytes.length + 1 } }), refused('STAGE_DIGEST_MISMATCH'));

  // Nothing of a refused run reaches the output: the previous content is still there, untouched.
  assert.equal(readFileSync(join(root, 'out', 'resources', 'leftover.txt')).toString(), 'previous run\n');
  assert.equal(existsSync(join(root, 'out', 'staging-manifest.json')), false);
});

test('反向：本暂存器不再接 pnpm 制品——参数解析把 pnpm 的交接留给载荷暂存器', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const brandless = temp(t, 'forge-stage-nobrand-');
  // Artifacts are verified before the brand is looked at, so the ledger on disk is a valid one.
  const valid = stageArgs(root, artifact);
  writeFileSync(valid.lockPath, `${JSON.stringify(ledger(artifact), null, 2)}\n`);
  assert.throws(() => stagePayload({ ...valid, output: join(brandless, 'out'), brandDir: join(brandless, 'no-brand') }), (error) => error.code === 'BRAND_MISSING');
  // The one artifact this stager refuses is dsh; a pnpm tarball is no longer part of its handover.
  assert.throws(
    () => stagePayload({ ...valid, output: join(root, 'b'), dshTgz: join(root, 'missing.tgz') }),
    (error) => error.code === 'DSH_TGZ_MISSING',
  );
  assert.throws(() => parseArguments(['--output', 'x', '--mystery']), (error) => error.code === 'BAD_ARGUMENT');
  assert.throws(() => parseArguments(['--dsh-tgz', 'x.tgz']), (error) => error.code === 'BAD_ARGUMENT');
  // The pnpm artifact belongs to the bundled runtime's stager, not this one.
  assert.throws(() => parseArguments(['--output', 'x', '--dsh-tgz', 'x.tgz', '--pnpm-tgz', 'p.tgz']), (error) => error.code === 'BAD_ARGUMENT' && /unknown argument --pnpm-tgz/.test(error.message));
  assert.deepEqual(parseArguments(['--output', 'x', '--dsh-tgz', 'x.tgz', '--target', 'win-x64', '--max-dsh-bytes', '1024', '--max-dsh-files', '50', '--json']), {
    output: 'x',
    dshTgz: 'x.tgz',
    target: 'win-x64',
    brandDir: undefined,
    employeeAssets: undefined,
    lock: undefined,
    maxDshBytes: 1024,
    maxDshFiles: 50,
    json: true,
  });
  for (const bad of [['--target', 'solaris-x64'], ['--max-dsh-bytes', '0'], ['--max-dsh-bytes', '-1'], ['--max-dsh-files', 'abc']]) {
    assert.throws(() => parseArguments(['--output', 'x', '--dsh-tgz', 'x.tgz', ...bad]), refused('BAD_ARGUMENT'));
  }
});

test('反向：unpackPnpm 拒绝非归档字节与越出 package/ 的归档，且不写出任何文件', (t) => {
  // The pnpm tarball this unpacks is the bundled runtime's now; the reader
  // itself is still this module's, so its fail-closed rules are still tested here.
  const root = temp(t);
  const destination = join(root, 'pnpm');
  assert.throws(() => unpackPnpm(Buffer.from('this is not a tarball, not even gzip'), destination), refused('STAGE_PNPM_ARCHIVE_INVALID'));
  assert.throws(() => unpackPnpm(fixturePnpm(root, { archiveRoot: 'other' }).bytes, destination), refused('STAGE_PNPM_ARCHIVE_INVALID'));
  assert.equal(existsSync(destination), false, 'a refused archive creates nothing');
});

test('闭包去重、外平台 prebuilds 裁剪、Top 20 统计与预算门禁（正反向）', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const writePkg = (dir, name, version, size = 16) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name, version })}\n`);
    writeFileSync(join(dir, 'index.js'), 'x'.repeat(size));
  };

  // Build an installer that lays down nested duplicate copies of zod@4.4.3 and @scope/leaf@1.0.0,
  // a shadowed zod@3.22.0 inside pkg-legacy, plus multi-platform prebuilds and >20 packages.
  const nestedInstaller = (tgz, dest) => {
    fakeInstaller()(tgz, dest);
    const nm = join(dest, 'node_modules');
    writePkg(join(nm, 'zod'), 'zod', '4.4.3', 100);
    writePkg(join(nm, 'pkg-a', 'node_modules', 'zod'), 'zod', '4.4.3', 100);
    writePkg(join(nm, 'pkg-b', 'node_modules', 'zod'), 'zod', '4.4.3', 100);
    writePkg(join(nm, 'pkg-a', 'node_modules', '@scope', 'leaf'), '@scope/leaf', '1.0.0', 60);
    writePkg(join(nm, 'pkg-b', 'node_modules', '@scope', 'leaf'), '@scope/leaf', '1.0.0', 60);
    writePkg(join(nm, 'pkg-legacy', 'node_modules', 'zod'), 'zod', '3.22.0', 80);
    writePkg(join(nm, 'pkg-legacy', 'node_modules', 'sub', 'node_modules', 'zod'), 'zod', '4.4.3', 100);
    // Multi-platform prebuilds on a third-party native wrapper vs verbatim @deepseek-ai/dsh.
    writePkg(join(nm, 'native-wrap'), 'native-wrap', '1.0.0', 50);
    for (const [plat, bytes] of [['darwin-arm64', 40], ['darwin-x64+arm64', 45], ['win32-x64', 90], ['linux-x64', 85], ['android-arm64', 70], ['custom-metadata', 12]]) {
      mkdirSync(join(nm, 'native-wrap', 'prebuilds', plat), { recursive: true });
      writeFileSync(join(nm, 'native-wrap', 'prebuilds', plat, 'node.napi.node'), Buffer.alloc(bytes));
    }
    mkdirSync(join(nm, '@deepseek-ai', 'dsh', 'prebuilds', 'win32-x64'), { recursive: true });
    writeFileSync(join(nm, '@deepseek-ai', 'dsh', 'prebuilds', 'win32-x64', 'keep.node'), Buffer.alloc(8));
    for (let i = 1; i <= 20; i += 1) {
      writePkg(join(nm, `extra-pkg-${String(i).padStart(2, '0')}`), `extra-pkg-${i}`, '1.0.0', i * 10);
    }
  };

  const args = { ...stageArgs(root, artifact), target: 'mac-arm64', installer: nestedInstaller };
  writeFileSync(args.lockPath, `${JSON.stringify(ledger(artifact), null, 2)}\n`);
  const record = stagePayload(args);
  const stagedNm = join(root, 'out', 'resources', 'dsh', 'node_modules');

  assert.equal(existsSync(join(stagedNm, 'pkg-a', 'node_modules', 'zod')), false, 'duplicate zod@4.4.3 pruned');
  assert.equal(existsSync(join(stagedNm, 'pkg-b', 'node_modules', 'zod')), false, 'sibling duplicate zod@4.4.3 pruned');
  assert.equal(existsSync(join(stagedNm, '@scope', 'leaf', 'package.json')), true, 'missing root leaf hoisted');
  assert.equal(existsSync(join(stagedNm, 'pkg-a', 'node_modules', '@scope')), false, 'empty @scope directory cleaned');
  assert.equal(existsSync(join(stagedNm, 'pkg-b', 'node_modules', '@scope', 'leaf')), false, 'sibling duplicate @scope/leaf pruned after hoist');
  assert.equal(existsSync(join(stagedNm, 'pkg-legacy', 'node_modules', 'zod')), true, 'different-version zod@3.22.0 kept');
  assert.equal(existsSync(join(stagedNm, 'pkg-legacy', 'node_modules', 'sub', 'node_modules', 'zod')), true, 'nested zod@4.4.3 below zod@3.22.0 kept');
  assert.equal(existsSync(join(stagedNm, 'native-wrap', 'prebuilds', 'darwin-arm64')), true, 'matching prebuild kept');
  assert.equal(existsSync(join(stagedNm, 'native-wrap', 'prebuilds', 'darwin-x64+arm64')), true, 'universal mac prebuild kept');
  assert.equal(existsSync(join(stagedNm, 'native-wrap', 'prebuilds', 'custom-metadata')), true, 'non-platform prebuild dir untouched');
  for (const foreign of ['win32-x64', 'linux-x64', 'android-arm64']) {
    assert.equal(existsSync(join(stagedNm, 'native-wrap', 'prebuilds', foreign)), false, `foreign ${foreign} prebuild pruned`);
  }
  assert.equal(existsSync(join(stagedNm, '@deepseek-ai', 'dsh', 'prebuilds', 'win32-x64', 'keep.node')), true, 'verbatim dsh never pruned');
  assert.deepEqual(record.dshClosure.prunedPrebuilds, { removedDirs: 3, removedFiles: 3, removedBytes: 245 });
  assert.equal(record.dshClosure.hoisted, 1);
  assert.equal(record.dshClosure.deduped, 3);
  // This closure has no same-version copies nested by the first-party scope, and no Office kit: both steps leave nothing to record.
  assert.deepEqual(record.dshClosure.sharedDependencies, []);
  assert.equal(record.dshClosure.prunedOfficeEngine, null);
  assert.equal(record.dshClosure.topPackages.length, 20);
  assert.ok(record.dshClosure.topPackages[0].bytes >= record.dshClosure.topPackages[1].bytes);
  assert.match(record.dshClosure.digest, /^[0-9a-f]{64}$/u);

  // Target-specific prebuild pruning on win-x64 keeps win32-x64 and prunes darwin-arm64.
  const winRoot = temp(t);
  const winPkgDir = join(winRoot, 'node_modules', 'native-wrap', 'prebuilds');
  mkdirSync(join(winPkgDir, 'win32-x64'), { recursive: true });
  mkdirSync(join(winPkgDir, 'darwin-arm64'), { recursive: true });
  mkdirSync(join(winRoot, 'node_modules', 'native-wrap'), { recursive: true });
  writeFileSync(join(winRoot, 'node_modules', 'native-wrap', 'package.json'), '{"name":"native-wrap","version":"1.0.0"}\n');
  writeFileSync(join(winPkgDir, 'win32-x64', 'a.node'), 'ok');
  writeFileSync(join(winPkgDir, 'darwin-arm64', 'b.node'), 'bad');
  assert.equal(pruneForeignPrebuilds(join(winRoot, 'node_modules'), 'win-x64').removedDirs, 1);
  assert.equal(existsSync(join(winPkgDir, 'win32-x64', 'a.node')), true);
  assert.equal(existsSync(join(winPkgDir, 'darwin-arm64')), false);

  // Deterministic closure lock: exact match passes; tampered digest or count fails closed without harming output.
  const locked = ledger(artifact);
  locked.dshClosure = { digest: record.dshClosure.digest, packages: record.dshClosure.packages };
  writeFileSync(args.lockPath, `${JSON.stringify(locked, null, 2)}\n`);
  assert.equal(stagePayload(args).dshClosure.digest, record.dshClosure.digest);

  const marker = join(root, 'out', 'resources', 'keep.txt');
  writeFileSync(marker, 'untouched\n');
  locked.dshClosure = { digest: '0'.repeat(64), packages: record.dshClosure.packages };
  writeFileSync(args.lockPath, `${JSON.stringify(locked, null, 2)}\n`);
  assert.throws(() => stagePayload(args), refused('STAGE_CLOSURE_MISMATCH'));
  assert.equal(readFileSync(marker, 'utf8'), 'untouched\n', 'existing output preserved on closure mismatch');

  // Budget gates (both CLI flags and lock fields) fail closed without destroying existing output.
  writeFileSync(args.lockPath, `${JSON.stringify(ledger(artifact), null, 2)}\n`);
  assert.throws(() => stagePayload({ ...args, maxDshBytes: record.dshClosure.bytes - 1 }), refused('STAGE_BUDGET_EXCEEDED'));
  assert.throws(() => stagePayload({ ...args, maxDshFiles: record.dshClosure.files - 1 }), refused('STAGE_BUDGET_EXCEEDED'));
  const budgetLock = ledger(artifact);
  budgetLock.dshClosure = { digest: record.dshClosure.digest, packages: record.dshClosure.packages, maxBytes: record.dshClosure.bytes - 1 };
  writeFileSync(args.lockPath, `${JSON.stringify(budgetLock, null, 2)}\n`);
  assert.throws(() => stagePayload(args), refused('STAGE_BUDGET_EXCEEDED'));
  assert.equal(readFileSync(marker, 'utf8'), 'untouched\n', 'existing output preserved on budget refusal');

  // Installed dsh version mismatch fails closed.
  writeFileSync(args.lockPath, `${JSON.stringify(ledger(artifact, { dsh: { version: '9.9.9' } }), null, 2)}\n`);
  assert.throws(() => stagePayload(args), refused('STAGE_DSH_IDENTITY_MISMATCH'));
});

/** A package directory with a manifest and an entry file, the way a registry install leaves it. */
function installedPackage(dir, manifest) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest)}\n`);
  writeFileSync(join(dir, 'index.js'), 'x'.repeat(16));
  return dir;
}

function linuxArm64BootFixture(t, machine) {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const boot = '@deepseek-ai/dsh-app-boot';
  const loader = 'node-addon-require-builtin';
  const binding = 'node-addon-require-builtin-linux-arm64-gnu';
  const args = { ...stageArgs(root, artifact), target: 'linux-arm64' };
  writeFileSync(args.lockPath, JSON.stringify(ledger(artifact)));
  args.installer = (tgz, destination, npmArgs) => {
    fakeInstaller()(tgz, destination);
    args.installOptions = npmArgs;
    const modules = join(destination, 'node_modules');
    installedPackage(join(modules, '@deepseek-ai', 'dsh'), {
      name: '@deepseek-ai/dsh', version: '0.0.0-test', dependencies: { [boot]: '0.0.0-test' },
    });
    installedPackage(join(modules, boot), {
      name: boot, version: '0.0.0-test', dependencies: { [loader]: '0.1.10' },
    });
    installedPackage(join(modules, loader), {
      name: loader, version: '0.1.10', optionalDependencies: { [binding]: '0.1.10' },
    });
    if (machine === null) return;
    const native = installedPackage(join(modules, binding), { name: binding, version: '0.1.10' });
    const binary = 'prebuilt/linux-arm64-gnu-napi-v9.node';
    writeFileSync(join(native, 'prebuilds.json'), JSON.stringify({
      platform: 'linux-arm64-gnu', binaries: [{ path: binary }],
    }));
    mkdirSync(join(native, 'prebuilt'));
    const elf = Buffer.alloc(64);
    elf.writeUInt32BE(0x7f454c46, 0);
    elf.set([2, 1, 1], 4);
    elf.writeUInt16LE(machine, 18);
    writeFileSync(join(native, binary), elf);
  };
  return args;
}

test('Linux arm64 staging selects target npm binaries and accepts the declared ARM64 DSH startup binding', (t) => {
  const args = linuxArm64BootFixture(t, 183);
  stagePayload(args);
  assert.deepEqual(args.installOptions, ['--os=linux', '--cpu=arm64', '--libc=glibc', '--ignore-scripts']);
});

test('Linux arm64 staging refuses a missing or x64 DSH startup binding', async (t) => {
  for (const [name, machine] of [['missing package', null], ['x64 binary', 62]]) {
    await t.test(name, (t) => {
      const args = linuxArm64BootFixture(t, machine);
      assert.throws(() => stagePayload(args), refused('STAGE_DSH_NATIVE_BINDING_INVALID'));
      assert.equal(existsSync(args.output), false);
    });
  }
});

/** The Office kit as the registry publishes it: every engine an optional dependency, the WASM one for targets with no native engine. */
const OFFICE_KIT = {
  name: '@deepseek-ai/libreoffice-kit',
  version: '0.2.3-test',
  dependencies: { fflate: '0.8.2' },
  optionalDependencies: {
    '@deepseek-ai/libreoffice-kit-darwin-arm64': '0.2.3-test',
    '@deepseek-ai/libreoffice-kit-darwin-x64': '0.2.3-test',
    '@deepseek-ai/libreoffice-kit-wasm': '0.2.3-test',
    '@deepseek-ai/libreoffice-kit-win32-x64': '0.2.3-test',
  },
};

test('一方包各自嵌着的同版本依赖合并为一份，每个依赖方解析到的版本与合并前相同；作用域里有谁声明的不是这个精确版本、副本只一份、共享位置已占用或清单读不出，就不动（正反向）', (t) => {
  const PINNING = ['dsh-agent', 'dsh-llm', 'dsh-tool-todo'];
  /** What npm lays down: `zod@4.6.7` hoisted for the packages that accept a range, `zod@4.6.6` nested under each first-party package that pins it. */
  const closure = () => {
    const root = temp(t);
    const modules = join(root, 'node_modules');
    const scope = join(modules, '@deepseek-ai');
    installedPackage(join(modules, 'zod'), { name: 'zod', version: '4.6.7' });
    installedPackage(join(modules, '@modelcontextprotocol', 'client'), { name: '@modelcontextprotocol/client', version: '1.0.0', dependencies: { zod: '^4.2.0' } });
    for (const name of PINNING) {
      installedPackage(join(scope, name), { name: `@deepseek-ai/${name}`, version: '0.2.2-test', dependencies: { zod: '4.6.6' } });
      installedPackage(join(scope, name, 'node_modules', 'zod'), { name: 'zod', version: '4.6.6' });
    }
    // A dependency of dsh-agent's own that neither hoisting nor pruning touches (the root holds another version of what lies below it):
    // the `node_modules` it shares with the nested zod has to stay.
    // A first-party package that does not declare zod at all, for a third-party package to nest under.
    installedPackage(join(scope, 'dsh-plain'), { name: '@deepseek-ai/dsh-plain', version: '0.2.2-test' });
    installedPackage(join(modules, 'inner'), { name: 'inner', version: '2.0.0' });
    installedPackage(join(scope, 'dsh-agent', 'node_modules', 'with-below'), { name: 'with-below', version: '1.0.0' });
    installedPackage(join(scope, 'dsh-agent', 'node_modules', 'with-below', 'node_modules', 'inner'), { name: 'inner', version: '1.0.0' });
    return { modules, scope };
  };
  /** The `zod` a package resolves, the way Node looks a package up from where the dependent lies: each `node_modules` up from it. */
  const zodFoundFrom = (packageDir) => {
    for (let dir = packageDir; ; dir = dirname(dir)) {
      const candidate = join(dir, 'node_modules', 'zod', 'package.json');
      if (existsSync(candidate)) return candidate;
      if (dirname(dir) === dir) return null;
    }
  };
  const zodVersionFor = (packageDir) => JSON.parse(readFileSync(zodFoundFrom(packageDir), 'utf8')).version;
  const dependents = ({ modules, scope }) => [...PINNING.map((name) => join(scope, name)), join(modules, '@modelcontextprotocol', 'client')];

  const shared = closure();
  const before = dependents(shared).map(zodVersionFor);
  assert.deepEqual(dedupeDshClosure(shared.modules), { removedPackages: 0, hoistedPackages: 0, sharedDependencies: [{ name: 'zod', version: '4.6.6', copies: 3 }] });
  assert.deepEqual(dependents(shared).map(zodVersionFor), before, 'every dependent resolves the version it resolved before');
  const copy = join(shared.scope, 'node_modules', 'zod');
  assert.equal(existsSync(copy), true, "one copy at the scope's own node_modules");
  for (const name of PINNING) {
    assert.equal(existsSync(join(shared.scope, name, 'node_modules', 'zod')), false, `${name}'s own copy is gone`);
    assert.equal(zodFoundFrom(join(shared.scope, name)), join(copy, 'package.json'), `${name} resolves the shared copy`);
  }
  assert.equal(existsSync(join(shared.scope, 'dsh-llm', 'node_modules')), false, 'a node_modules left empty goes');
  assert.equal(existsSync(join(shared.scope, 'dsh-agent', 'node_modules', 'with-below')), true, 'a node_modules with something else in it stays');
  assert.equal(existsSync(join(shared.modules, 'zod')), true, "the root copy is another version's and stays");

  // A first-party package that accepts a range resolves the root's copy today: a shared copy would hand it another version.
  const ranged = closure();
  installedPackage(join(ranged.scope, 'dsh-range'), { name: '@deepseek-ai/dsh-range', version: '0.2.2-test', dependencies: { zod: '^4.6.0' } });
  assert.deepEqual(dedupeDshClosure(ranged.modules).sharedDependencies, []);
  assert.equal(existsSync(join(ranged.scope, 'dsh-agent', 'node_modules', 'zod')), true, 'nothing moved');
  assert.equal(zodVersionFor(join(ranged.scope, 'dsh-range')), '4.6.7');

  // The same for a third-party package nested under a first-party one that has no zod of its own: it resolves the root's copy today.
  const nested = closure();
  const third = join(nested.scope, 'dsh-plain', 'node_modules', 'third');
  installedPackage(third, { name: 'third', version: '1.0.0', dependencies: { zod: '^4.6.0' } });
  installedPackage(join(third, 'node_modules', 'inner'), { name: 'inner', version: '1.0.0' });
  assert.deepEqual(dedupeDshClosure(nested.modules).sharedDependencies, []);
  assert.equal(zodVersionFor(third), '4.6.7');

  // One copy is not a duplicate; a shared location already taken is not this step's to replace.
  const single = closure();
  for (const name of ['dsh-llm', 'dsh-tool-todo']) rmSync(join(single.scope, name, 'node_modules'), { recursive: true, force: true });
  assert.deepEqual(dedupeDshClosure(single.modules).sharedDependencies, []);
  assert.equal(existsSync(join(single.scope, 'dsh-agent', 'node_modules', 'zod')), true, 'a single copy stays where it is');
  const taken = closure();
  installedPackage(join(taken.scope, 'node_modules', 'zod'), { name: 'zod', version: '3.25.0' });
  assert.deepEqual(dedupeDshClosure(taken.modules).sharedDependencies, []);
  assert.equal(existsSync(join(taken.scope, 'dsh-agent', 'node_modules', 'zod')), true, "the scope's copy is left alone");

  // A dependency that declares dependencies of its own resolves them beside whichever copy of itself is loaded:
  // `with-peer` finds `left@1.0.0` beside its copy under each package, where the root holds `left@2.0.0`. Moving it
  // would change what it resolves, so it is not shared, even though both packages pin it exactly.
  const declaring = closure();
  installedPackage(join(declaring.modules, 'left'), { name: 'left', version: '2.0.0' });
  installedPackage(join(declaring.modules, 'with-peer'), { name: 'with-peer', version: '2.0.0' });
  for (const name of ['dsh-agent', 'dsh-llm']) {
    installedPackage(join(declaring.scope, name), { name: `@deepseek-ai/${name}`, version: '0.2.2-test', dependencies: { zod: '4.6.6', 'with-peer': '1.0.0' } });
    installedPackage(join(declaring.scope, name, 'node_modules', 'with-peer'), { name: 'with-peer', version: '1.0.0', peerDependencies: { left: '*' } });
    installedPackage(join(declaring.scope, name, 'node_modules', 'left'), { name: 'left', version: '1.0.0' });
  }
  assert.deepEqual(dedupeDshClosure(declaring.modules).sharedDependencies, [{ name: 'zod', version: '4.6.6', copies: 3 }], 'zod, which declares nothing, is still shared');
  for (const name of ['dsh-agent', 'dsh-llm']) {
    const found = (from, wanted) => {
      for (let dir = from; ; dir = dirname(dir)) {
        const candidate = join(dir, 'node_modules', wanted, 'package.json');
        if (existsSync(candidate)) return candidate;
        if (dirname(dir) === dir) return null;
      }
    };
    assert.equal(existsSync(join(declaring.scope, name, 'node_modules', 'with-peer')), true, `${name}'s copy of with-peer stays where it is`);
    assert.equal(JSON.parse(readFileSync(found(join(declaring.scope, name, 'node_modules', 'with-peer'), 'left'), 'utf8')).version, '1.0.0', `${name}'s with-peer still resolves the left beside it`);
  }
  assert.equal(existsSync(join(declaring.scope, 'node_modules', 'with-peer')), false, 'nothing of with-peer sits at the scope');

  // A declaration that cannot be read is a declaration unknown: nothing is shared on a guess.
  const unreadable = closure();
  writeFileSync(join(unreadable.scope, 'dsh-llm', 'node_modules', 'zod', 'package.json'), '{ not json\n');
  assert.deepEqual(dedupeDshClosure(unreadable.modules).sharedDependencies, []);
  assert.equal(existsSync(join(unreadable.scope, 'dsh-agent', 'node_modules', 'zod')), true, 'nothing moved');
});

for (const target of ['linux-arm64', 'linux-x64']) {
  test(`${target} 优先保留新版 Office kit 声明的 glibc 引擎，缺件时拒绝跨架构替代`, (t) => {
    const modules = join(temp(t), 'node_modules');
    const scope = join(modules, '@deepseek-ai');
    const engine = `libreoffice-kit-${target}-glibc`;
    const other = target === 'linux-arm64' ? 'libreoffice-kit-linux-x64-glibc' : 'libreoffice-kit-linux-arm64-glibc';
    const engines = [engine, other, 'libreoffice-kit-wasm'];
    installedPackage(join(scope, 'libreoffice-kit'), {
      ...OFFICE_KIT, optionalDependencies: Object.fromEntries(engines.map(name => [`@deepseek-ai/${name}`, '0.2.5'])),
    });
    for (const name of engines.slice(1)) installedPackage(join(scope, name), { name: `@deepseek-ai/${name}`, version: '0.2.5' });
    assert.throws(() => pruneRedundantOfficeEngine(modules, target), refused('STAGE_LAYOUT_INVALID'));
    installedPackage(join(scope, engine), { name: `@deepseek-ai/${engine}`, version: '0.2.5' });
    assert.equal(pruneRedundantOfficeEngine(modules, target).engine, engine);
    assert.ok(existsSync(join(scope, engine)));
    assert.ok(!existsSync(join(scope, other)));
  });
}

test('Office 引擎只留一个：kit 为目标声明了原生引擎就只留原生，没声明则留 WASM；声明的引擎闭包里没有即停，没有目标或没有 kit 时不动（正反向）', (t) => {
  /** A closure with the kit and the engine packages named. */
  const closureWith = (engines) => {
    const root = temp(t);
    const scope = join(root, 'node_modules', '@deepseek-ai');
    installedPackage(join(scope, 'libreoffice-kit'), OFFICE_KIT);
    for (const engine of engines) installedPackage(join(scope, engine), { name: `@deepseek-ai/${engine}`, version: '0.2.3-test' });
    return { modules: join(root, 'node_modules'), scope };
  };

  // A native target: npm installed the WASM engine beside the native one, and only the native one stays.
  const mac = closureWith(['libreoffice-kit-darwin-arm64', 'libreoffice-kit-wasm']);
  assert.deepEqual(pruneRedundantOfficeEngine(mac.modules, 'mac-arm64'), { engine: 'libreoffice-kit-darwin-arm64', removed: ['libreoffice-kit-wasm'] });
  assert.equal(existsSync(join(mac.scope, 'libreoffice-kit-darwin-arm64')), true);
  assert.equal(existsSync(join(mac.scope, 'libreoffice-kit-wasm')), false);
  // The kit declares no engine for Linux: there the WASM engine is the engine.
  const linux = closureWith(['libreoffice-kit-wasm']);
  assert.deepEqual(pruneRedundantOfficeEngine(linux.modules, 'linux-x64'), { engine: 'libreoffice-kit-wasm', removed: [] });
  assert.equal(existsSync(join(linux.scope, 'libreoffice-kit-wasm')), true);
  // A declared engine the closure lacks is refused: the app could not convert a document.
  const broken = closureWith(['libreoffice-kit-wasm']);
  assert.throws(() => pruneRedundantOfficeEngine(broken.modules, 'win-x64'), refused('STAGE_LAYOUT_INVALID'));
  assert.equal(existsSync(join(broken.scope, 'libreoffice-kit-wasm')), true, 'a refused closure is left as it was');
  // A kit whose manifest cannot be read declares nothing: nothing is decided, and nothing removed.
  const unreadable = closureWith(['libreoffice-kit-darwin-arm64', 'libreoffice-kit-wasm']);
  writeFileSync(join(unreadable.scope, 'libreoffice-kit', 'package.json'), '{ not json\n');
  assert.equal(pruneRedundantOfficeEngine(unreadable.modules, 'mac-arm64'), null);
  assert.equal(existsSync(join(unreadable.scope, 'libreoffice-kit-wasm')), true);
  // Without a target, or without the kit, there is nothing this rule decides.
  const untargeted = closureWith(['libreoffice-kit-darwin-arm64', 'libreoffice-kit-wasm']);
  assert.equal(pruneRedundantOfficeEngine(untargeted.modules, 'solaris-x64'), null);
  assert.equal(existsSync(join(untargeted.scope, 'libreoffice-kit-wasm')), true);
  assert.equal(pruneRedundantOfficeEngine(join(temp(t), 'node_modules'), 'mac-arm64'), null);
});

test('Linux glibc Office 引擎包（libreoffice-kit-linux-*-glibc）可被正确识别保留并裁剪界面与源码数据（正反向）', (t) => {
  const glibcKit = {
    name: '@deepseek-ai/libreoffice-kit',
    version: '0.2.5-test',
    optionalDependencies: {
      '@deepseek-ai/libreoffice-kit-darwin-arm64': '0.2.4-test',
      '@deepseek-ai/libreoffice-kit-win32-x64': '0.2.4-test',
      '@deepseek-ai/libreoffice-kit-linux-x64-glibc': '0.2.4-test',
      '@deepseek-ai/libreoffice-kit-linux-arm64-glibc': '0.2.4-test',
    },
  };
  const closureWith = (engines) => {
    const root = temp(t);
    const scope = join(root, 'node_modules', '@deepseek-ai');
    installedPackage(join(scope, 'libreoffice-kit'), glibcKit);
    for (const engine of engines) installedPackage(join(scope, engine), { name: `@deepseek-ai/${engine}`, version: '0.2.4-test' });
    return { modules: join(root, 'node_modules'), scope };
  };

  for (const [target, expectedEngine] of [
    ['linux-x64', 'libreoffice-kit-linux-x64-glibc'],
    ['linux-arm64', 'libreoffice-kit-linux-arm64-glibc'],
  ]) {
    const closure = closureWith([expectedEngine, 'libreoffice-kit-wasm']);
    assert.deepEqual(pruneRedundantOfficeEngine(closure.modules, target), { engine: expectedEngine, removed: ['libreoffice-kit-wasm'] });
    assert.equal(existsSync(join(closure.scope, expectedEngine)), true);
    assert.equal(existsSync(join(closure.scope, 'libreoffice-kit-wasm')), false);

    // Reverse: declared glibc engine missing from closure (even if musl or wasm is present) is refused.
    const missing = closureWith(['libreoffice-kit-wasm', `${expectedEngine.replace(/-glibc$/u, '-musl')}`]);
    assert.throws(() => pruneRedundantOfficeEngine(missing.modules, target), refused('STAGE_LAYOUT_INVALID'));

    // Office data pruning also handles the -glibc engine package layout.
    const dataClosure = engineClosure(t, expectedEngine, { share: [...OFFICE_SHARE_PRUNED, 'calc'] });
    const pruned = pruneOfficeEngineData(dataClosure.modules, target);
    assert.equal(pruned?.engine, expectedEngine);
    assert.equal(existsSync(join(dataClosure.directory, 'sources')), false);
    assert.equal(existsSync(join(dataClosure.directory, 'program', 'share', 'calc', 'data')), true);
    for (const path of OFFICE_SHARE_PRUNED) {
      assert.equal(existsSync(join(dataClosure.directory, 'program', 'share', ...path.split('/'))), false, `${target}: ${path}`);
    }
  }
});

test('暂存把这几步记入记录：一方包共享了哪个依赖、为目标留了哪个 Office 引擎并裁了它什么、哪些许可文件没有随包', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const put = (dir, name, content) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  };
  const installer = (tgz, dest) => {
    fakeInstaller()(tgz, dest);
    const scope = join(dest, 'node_modules', '@deepseek-ai');
    const zod = installedPackage(join(dest, 'node_modules', 'zod'), { name: 'zod', version: '4.6.7' });
    put(zod, 'LICENSE.md', 'MIT\n');
    for (const name of ['dsh-agent', 'dsh-llm']) {
      const agent = installedPackage(join(scope, name), { name: `@deepseek-ai/${name}`, version: '0.2.2-test', dependencies: { zod: '4.6.6' } });
      put(agent, 'LICENSE', 'Apache-2.0\n');
      put(agent, 'lib/types/notice.d.ts', 'declare const notice: number;\n');
      put(agent, 'lib/notice.js', 'export const notice = 1;\n');
      installedPackage(join(scope, name, 'node_modules', 'zod'), { name: 'zod', version: '4.6.6' });
    }
    const kit = installedPackage(join(scope, 'libreoffice-kit'), OFFICE_KIT);
    put(kit, 'licenses/LibreOffice-MPL-2.0.txt', 'MPL-2.0\n');
    const engine = installedPackage(join(scope, 'libreoffice-kit-darwin-arm64'), { name: '@deepseek-ai/libreoffice-kit-darwin-arm64', version: '0.2.3-test' });
    put(engine, 'sources/core-changes.patch', 'a change\n');
    put(engine, 'licenses/DeepSeek-Harness-MIT.txt', 'MIT\n');
    installedPackage(join(scope, 'libreoffice-kit-wasm'), { name: '@deepseek-ai/libreoffice-kit-wasm', version: '0.2.3-test' });
  };
  const args = { ...stageArgs(root, artifact), target: 'mac-arm64', installer };
  writeFileSync(args.lockPath, `${JSON.stringify(ledger(artifact), null, 2)}\n`);
  const record = stagePayload(args);
  const scope = join(root, 'out', 'resources', 'dsh', 'node_modules', '@deepseek-ai');
  assert.deepEqual(record.dshClosure.sharedDependencies, [{ name: 'zod', version: '4.6.6', copies: 2 }]);
  assert.deepEqual(record.dshClosure.prunedOfficeEngine, { engine: 'libreoffice-kit-darwin-arm64', removed: ['libreoffice-kit-wasm'] });
  // The macOS engine is a bundle: it carries its sources, and no `program/share`; only the sources go.
  assert.deepEqual(record.dshClosure.prunedOfficeData, { engine: 'libreoffice-kit-darwin-arm64', version: '0.2.3-test', removed: [{ path: 'sources', files: 1, bytes: 'a change\n'.length }] });
  assert.equal(existsSync(join(scope, 'libreoffice-kit-darwin-arm64', 'sources')), false);
  // Where the engine's source is published is written beside it, named in the record by its path in the resources.
  assert.equal(record.thirdPartySources, THIRD_PARTY_SOURCES_PARTS.join('/'));
  const notice = join(root, 'out', 'resources', ...THIRD_PARTY_SOURCES_PARTS);
  assert.equal(existsSync(notice), true);
  assert.equal(readFileSync(notice, 'utf8'), officeEngineSourceNotice(record.dshClosure.prunedOfficeData));
  // Licence documents go, first-party ones and the kit's with the rest; a module or a declaration named like a notice stays.
  const licences = ['dsh-agent/LICENSE', 'dsh-llm/LICENSE', 'libreoffice-kit-darwin-arm64/licenses/DeepSeek-Harness-MIT.txt', 'libreoffice-kit/licenses/LibreOffice-MPL-2.0.txt'];
  assert.deepEqual(record.dshClosure.prunedLicences, {
    files: 5,
    bytes: 'MIT\n'.length * 2 + 'Apache-2.0\n'.length * 2 + 'MPL-2.0\n'.length,
    examples: [...licences.map((path) => `node_modules/@deepseek-ai/${path}`), 'node_modules/zod/LICENSE.md'].sort(),
  });
  for (const gone of [...licences.map((path) => join(scope, ...path.split('/'))), join(root, 'out', 'resources', 'dsh', 'node_modules', 'zod', 'LICENSE.md')]) {
    assert.equal(existsSync(gone), false, gone);
  }
  for (const kept of ['dsh-agent/lib/notice.js', 'dsh-agent/lib/types/notice.d.ts', 'dsh-agent/index.js']) {
    assert.equal(existsSync(join(scope, ...kept.split('/'))), true, `${kept} is code, and is the packaging rule's to decide`);
  }
  assert.equal(existsSync(join(scope, 'libreoffice-kit', 'licenses')), false, 'a directory the removal left empty goes');
  assert.equal(existsSync(join(scope, 'node_modules', 'zod')), true);
  assert.equal(existsSync(join(scope, 'dsh-agent', 'node_modules', 'zod')), false);
  assert.equal(existsSync(join(scope, 'libreoffice-kit-wasm')), false);
  assert.equal(existsSync(join(scope, 'libreoffice-kit-darwin-arm64')), true);
});

/** A closure holding the kit and one native engine, laid out the way the Windows engine is: sources, and interface data under `program/share` beside what a conversion reads. */
function engineClosure(t, engine = 'libreoffice-kit-win32-x64', { sources = true, share = OFFICE_SHARE_PRUNED } = {}) {
  const root = temp(t);
  const scope = join(root, 'node_modules', '@deepseek-ai');
  installedPackage(join(scope, 'libreoffice-kit'), OFFICE_KIT);
  const directory = installedPackage(join(scope, engine), { name: `@deepseek-ai/${engine}`, version: '0.2.3-test' });
  const put = (name, content = 'x'.repeat(10)) => {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), content);
  };
  if (sources) {
    put('sources/core-changes.patch');
    put('sources/engine/native/bootstrap.ps1');
  }
  if (share !== null) {
    for (const path of share) put(`program/share/${path}/data`);
    // What a converted document depends on stays where it is, under the same directory.
    for (const kept of ['registry', 'fingerprint', 'liblangtag/common', 'dtd/officedocument', 'fonts/truetype']) put(`program/share/${kept}/data`);
  }
  put('program/program/soffice.bin');
  return { modules: join(root, 'node_modules'), scope, directory, engine };
}

/** What the Windows engine carries under `program/share` that only the interface reads. */
const OFFICE_SHARE_PRUNED = ['config/soffice.cfg', 'config/wizard', 'toolbarmode', 'palette', 'themes', 'theme_definitions/ios', 'classification', 'glade', 'labels'];

test('Office 引擎只留转换读得上的：sources 与 program/share 下的界面数据不随包，转换依赖的目录不动；清单对不上即停且一个都不删（正反向）', (t) => {
  const windows = engineClosure(t, 'libreoffice-kit-win32-x64', { share: [...OFFICE_SHARE_PRUNED, 'numbertext'] });
  const removed = [{ path: 'sources', files: 2, bytes: 20 }, ...OFFICE_SHARE_PRUNED.map((path) => ({ path: `program/share/${path}`, files: 1, bytes: 10 }))];
  assert.deepEqual(pruneOfficeEngineData(windows.modules, 'win-x64'), { engine: windows.engine, version: '0.2.3-test', removed });
  assert.equal(existsSync(join(windows.directory, 'sources')), false);
  for (const path of OFFICE_SHARE_PRUNED) assert.equal(existsSync(join(windows.directory, 'program', 'share', ...path.split('/'))), false, path);
  assert.equal(existsSync(join(windows.directory, 'program', 'share', 'numbertext', 'data')), true, 'Calc number-to-text data stays');
  for (const kept of ['registry', 'fingerprint', 'liblangtag/common', 'dtd/officedocument', 'fonts/truetype']) {
    assert.equal(existsSync(join(windows.directory, 'program', 'share', ...kept.split('/'), 'data')), true, `${kept} shapes a converted document, and stays`);
  }
  assert.equal(existsSync(join(windows.directory, 'program', 'program', 'soffice.bin')), true);

  // Reverse: an engine without its sources is not the kit the list describes. Nothing is removed, the interface data included.
  const noSources = engineClosure(t, windows.engine, { sources: false });
  assert.throws(() => pruneOfficeEngineData(noSources.modules, 'win-x64'), (error) => refused('STAGE_LAYOUT_INVALID')(error) && error.message.includes('carries no sources/ directory'));
  for (const path of OFFICE_SHARE_PRUNED) assert.equal(existsSync(join(noSources.directory, 'program', 'share', ...path.split('/'), 'data')), true, `${path} stays when the list does not fit`);
  // Reverse: one listed directory missing under `program/share` says the same, and costs the sources nothing either.
  const short = engineClosure(t, windows.engine, { share: OFFICE_SHARE_PRUNED.filter((path) => path !== 'palette') });
  assert.throws(() => pruneOfficeEngineData(short.modules, 'win-x64'), (error) => refused('STAGE_LAYOUT_INVALID')(error) && error.message.includes('program/share/palette'));
  assert.equal(existsSync(join(short.directory, 'sources', 'core-changes.patch')), true);
  for (const path of OFFICE_SHARE_PRUNED.filter((path) => path !== 'palette')) assert.equal(existsSync(join(short.directory, 'program', 'share', ...path.split('/'), 'data')), true, `${path} stays when the list does not fit`);
  // Reverse: a `program/share` that is not a directory.
  const misplaced = engineClosure(t, windows.engine, { share: null });
  writeFileSync(join(misplaced.directory, 'program', 'share'), 'not a directory\n');
  assert.throws(() => pruneOfficeEngineData(misplaced.modules, 'win-x64'), (error) => refused('STAGE_LAYOUT_INVALID')(error) && error.message.includes('program/share that is not a directory'));
  assert.equal(existsSync(join(misplaced.directory, 'sources', 'core-changes.patch')), true);

  // An engine laid out without `program/share` — the macOS bundle — has only its sources removed.
  const mac = engineClosure(t, 'libreoffice-kit-darwin-arm64', { share: null });
  putMacBundle(mac.directory);
  assert.deepEqual(pruneOfficeEngineData(mac.modules, 'mac-arm64'), { engine: 'libreoffice-kit-darwin-arm64', version: '0.2.3-test', removed: [{ path: 'sources', files: 2, bytes: 20 }] });
  assert.equal(existsSync(join(mac.directory, 'program', 'LibreOfficeDev.app')), true);
  // Nothing is decided without exactly one native engine: the WASM engine is laid out its own way, two native engines
  // say the redundant ones were not pruned first, and without a target or a kit there is nothing to read.
  const wasm = temp(t);
  installedPackage(join(wasm, 'node_modules', '@deepseek-ai', 'libreoffice-kit'), OFFICE_KIT);
  installedPackage(join(wasm, 'node_modules', '@deepseek-ai', 'libreoffice-kit-wasm'), { name: '@deepseek-ai/libreoffice-kit-wasm', version: '0.2.3-test' });
  assert.equal(pruneOfficeEngineData(join(wasm, 'node_modules'), 'linux-x64'), null);
  const two = engineClosure(t);
  installedPackage(join(two.scope, 'libreoffice-kit-darwin-arm64'), { name: '@deepseek-ai/libreoffice-kit-darwin-arm64', version: '0.2.3-test' });
  assert.equal(pruneOfficeEngineData(two.modules, 'win-x64'), null);
  assert.equal(existsSync(join(two.directory, 'sources', 'core-changes.patch')), true, 'nothing is removed of engines that were not decided about');
  assert.equal(pruneOfficeEngineData(windows.modules, 'solaris-x64'), null);
  assert.equal(pruneOfficeEngineData(join(temp(t), 'node_modules'), 'win-x64'), null);
});

/** What the macOS engine's `program` holds: the application bundle. */
function putMacBundle(directory) {
  mkdirSync(join(directory, 'program', 'LibreOfficeDev.app', 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(directory, 'program', 'LibreOfficeDev.app', 'Contents', 'MacOS', 'soffice'), 'bundle');
}

test('win-x64 暂存将 Office 引擎打包为单一归档并移除散装目录；非 Windows 目标保持散装；缺 prebuilds.json 时 fail-closed', (t) => {
  const root = temp(t);
  const artifact = fixtureTgz(root);
  const put = (dir, name, content) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  };
  const installer = (tgz, dest) => {
    fakeInstaller()(tgz, dest);
    const scope = join(dest, 'node_modules', '@deepseek-ai');
    installedPackage(join(scope, 'libreoffice-kit'), OFFICE_KIT);
    const engine = installedPackage(join(scope, 'libreoffice-kit-win32-x64'), { name: '@deepseek-ai/libreoffice-kit-win32-x64', version: '0.2.4-test' });
    put(engine, 'prebuilds.json', JSON.stringify({ schemaVersion: 1, status: 'built', platform: 'win32-x64', engine: { executable: 'bin/dsoffice.exe', programDirectory: 'program' } }));
    put(engine, 'bin/dsoffice.exe', 'MZfake-dsoffice');
    put(engine, 'sources/core-changes.patch', 'patch\n');
    for (const path of OFFICE_SHARE_PRUNED) put(engine, `program/share/${path}/data`, 'ui');
    put(engine, 'program/share/registry/main.xcd', '<oor/>');
    installedPackage(join(scope, 'libreoffice-kit-wasm'), { name: '@deepseek-ai/libreoffice-kit-wasm', version: '0.2.4-test' });
  };
  const args = { ...stageArgs(root, artifact), target: 'win-x64', installer };
  writeFileSync(args.lockPath, `${JSON.stringify(ledger(artifact), null, 2)}\n`);
  const record = stagePayload(args);
  const resources = join(root, 'out', 'resources');

  assert.equal(existsSync(join(resources, 'dsh', 'node_modules', '@deepseek-ai', 'libreoffice-kit-win32-x64')), false, 'unpacked engine directory must be removed after archiving');
  assert.equal(existsSync(join(resources, ...OFFICE_ENGINE_MANIFEST_PARTS)), true);
  assert.equal(record.officeEngineArchive?.engine, 'libreoffice-kit-win32-x64');
  assert.equal(record.officeEngineArchive?.format, 'tar+zstd');
  const archivePath = join(resources, OFFICE_ENGINE_DIR, record.officeEngineArchive.archive);
  assert.equal(existsSync(archivePath), true);
  assert.equal(sha256(readFileSync(archivePath)), record.officeEngineArchive.sha256);

  // Non-Windows targets keep the unpacked engine and do not produce an archive.
  const macRoot = temp(t);
  const macScope = join(macRoot, 'node_modules', '@deepseek-ai');
  installedPackage(join(macScope, 'libreoffice-kit-darwin-arm64'), { name: '@deepseek-ai/libreoffice-kit-darwin-arm64', version: '0.2.4-test' });
  assert.equal(bundleOfficeEngineArchive(join(macRoot, 'node_modules'), join(macRoot, 'res'), 'mac-arm64'), null);
  assert.equal(existsSync(join(macScope, 'libreoffice-kit-darwin-arm64')), true);

  // Reverse: missing prebuilds.json fails closed.
  const badRoot = temp(t);
  const badScope = join(badRoot, 'node_modules', '@deepseek-ai');
  installedPackage(join(badScope, 'libreoffice-kit-win32-x64'), { name: '@deepseek-ai/libreoffice-kit-win32-x64', version: '0.2.4-test' });
  assert.throws(() => bundleOfficeEngineArchive(join(badRoot, 'node_modules'), join(badRoot, 'res'), 'win-x64'), refused('STAGE_LAYOUT_INVALID'));
});

test('源码说明文件：写出引擎的包名与版本，以及源码在包里的位置', () => {
  const text = officeEngineSourceNotice({ engine: 'libreoffice-kit-win32-x64', version: '0.2.2-rc.5' });
  assert.equal(text.includes('@deepseek-ai/libreoffice-kit-win32-x64@0.2.2-rc.5'), true);
  assert.equal(text.includes('sources/'), true);
  assert.equal(text.includes('core-changes.patch'), true);
  assert.equal(officeEngineSourceNotice({ engine: 'x', version: null }).split('\n')[2], '@deepseek-ai/x');
});

test('流水线契约：release-bundle 的每个桌面任务都取得 pnpm 制品、只在运行时暂存交接它，按目标裁剪 prebuilds，扩展一律随员工包原样暂存，macOS 产 dmg、Windows 产 exe 与 zip、Linux 产 deb', (t) => {
  // The workflow runs only on a tag, behind an approval: a handover it gets wrong would be found late.
  const count = (text, pattern) => (text.match(pattern) ?? []).length;
  // A staged command is a first line ending in a backslash and the lines it is joined to; a one-line call is not a staging.
  const commands = (text, tool) => [...text.matchAll(new RegExp(`node scripts/${tool}\\.mjs[^\\n]*\\n(?:[^\\S\\n]+[^\\n]*\\\\\\n)+[^\\S\\n]+[^\\n]*`, 'gu'))].map((match) => match[0]);
  const jobBlock = (text, jobId) => {
    const start = text.indexOf(`\n  ${jobId}:\n`);
    if (start === -1) return '';
    const rest = text.slice(start + 1);
    const next = rest.slice(1).search(/\n  [a-zA-Z0-9_-]+:\n/u);
    return next === -1 ? rest : rest.slice(0, next + 1);
  };
  const receiptPath = '--source-receipt "$RUNNER_TEMP/employee-handoff/employee-source-receipt.json"';
  const checkDraftSource = (block, command, id) => {
    assert.match(block, /^    needs: build-employee-bundle$/mu, id);
    const downloads = [...block.matchAll(/      - name: Download the employee source receipt\n        uses: actions\/download-artifact@[^\n]+\n        with:\n          name: employee-source-receipt\n          path: \$\{\{ runner\.temp \}\}\/employee-handoff\n/gu)];
    assert.equal(downloads.length, 1, id);
    assert.ok(command?.includes(receiptPath) && downloads[0].index < block.indexOf(command), id);
  };
  const checkDesktopJobs = (text) => {
    const expectedJobs = [
      { id: 'build-desktop-macos-arm64', runner: 'macos-15', target: 'mac-arm64', installerTarget: 'mac', installerArch: 'arm64', debArch: null, artifactPattern: /heluo-forge-enterprise-\*-arm64\.dmg/u },
      { id: 'build-desktop-windows-x64', runner: 'windows-2025', target: 'win-x64', installerTarget: 'win', installerArch: null, debArch: null, artifactPattern: /heluo-forge-enterprise-\*-setup-\*\.exe/u },
      { id: 'build-desktop-linux-x64-deb', runner: 'ubuntu-24.04', target: 'linux-x64', installerTarget: 'linux', installerArch: 'x64', debArch: 'amd64', artifactPattern: /heluo-forge-enterprise-\*\.deb/u },
      { id: 'build-desktop-linux-arm64-deb', runner: 'ubuntu-24.04', target: 'linux-arm64', installerTarget: 'linux', installerArch: 'arm64', debArch: 'arm64', artifactPattern: /heluo-forge-enterprise-\*\.deb/u },
    ];
    for (const job of expectedJobs) {
      const block = jobBlock(text, job.id);
      assert.notEqual(block, '', `missing job ${job.id}`);
      assert.match(block, new RegExp(`^\\s*runs-on:[ \\t]*${job.runner}[ \\t]*$`, 'mu'), `${job.id} runner`);
      const employeeStages = commands(block, 'stage-release-employee-package');
      assert.equal(employeeStages.length, 1, job.id);
      checkDraftSource(block, employeeStages[0], job.id);
      const toolchain = block.indexOf('      - name: Install the pinned build toolchain');
      assert.ok(toolchain > block.indexOf(employeeStages[0]), `${job.id} verifies the employee source before toolchain setup`);
      assert.doesNotMatch(block, /build-employee-package\.mjs/u);
      const privateKeys = [...block.matchAll(/secrets\.(HELUO_[A-Z_]+)/gu)].map((entry) => entry[1]);
      // No desktop job maps a configuration value: the employee job built the package, plugin
      // and tokens included, and each desktop job stages what it receives.
      assert.deepEqual(privateKeys, [], `${job.id} maps no secret`);
      const payloadStage = block.split('      - name: Stage the desktop payload\n')[1].split('      - name:')[0];
      assert.ok(block.includes('const { releaseId, sourceAssetId, xiaoyuan }'), job.id);
      assert.ok(block.includes('\\nxiaoyuan=" + xiaoyuan'), job.id);
      assert.match(payloadStage, /^        env:\n          XIAOYUAN: \$\{\{ steps\.employee-package\.outputs\.xiaoyuan \}\}\n/mu);
      const opening = payloadStage.indexOf("if [[ \"$XIAOYUAN\" == 'true' ]]; then\n");
      assert.notEqual(opening, -1, 'the addon is fetched on what the employee package says');
      const lines = payloadStage.slice(opening).split('\n          fi\n')[0].split('\n');
      assert.ok(lines.some((line) => line.trim() === `node scripts/prepare-pulsar-sdk.mjs ${job.target} "$sdk"`), `${job.id} uses the target SDK`);
      assert.equal(lines.at(-1).trim(), 'options+=(--pulsar-sdk "$sdk")');
      assert.equal(payloadStage.split('--pulsar-sdk').length - 1, 1);
      assert.match(payloadStage, /\n\s+"\$\{options\[@\]\}"\n$/u);
      assert.doesNotMatch(block, /--xiaoyuan-config-from-env/u);
      const jobStagings = commands(block, 'stage-desktop-payload');
      assert.equal(jobStagings.length, 1, `${job.id} must have one payload staging`);
      assert.match(jobStagings[0], new RegExp(`--target ${job.target}\\b`, 'u'), `${job.id} payload target`);
      // The extensions are inside the package the employee job built: no desktop job asks for
      // them, and none builds anything.
      assert.doesNotMatch(block, /--with-desktop-extensions|--with-engineering/u, `${job.id} has no switch of its own`);
      assert.match(jobStagings[0], /--employee-assets "\$RUNNER_TEMP\/employee\/heluo-forge-employee-assets"/u, `${job.id} stages the package it received`);
      const jobRuntimes = commands(block, 'stage-primary-runtime');
      assert.equal(jobRuntimes.length, 1, `${job.id} must have one runtime staging`);
      assert.match(jobRuntimes[0], new RegExp(`--target ${job.target}\\b`, 'u'), `${job.id} runtime target`);
      const jobInstallers = commands(block, 'build-desktop-installer');
      assert.equal(jobInstallers.length, 1, `${job.id} must have one installer build`);
      const desktopReceipts = commands(block, 'write-desktop-receipt');
      assert.equal(desktopReceipts.length, 1, job.id);
      assert.ok(desktopReceipts[0].includes(receiptPath), `${job.id} records the verified employee source`);
      assert.ok(desktopReceipts[0].includes('--employee-manifest "$STAGED_DIR/resources/enterprise-assets/employee-manifest.json"'), `${job.id} receipt reads the staged manifest, not the un-staged package`);
      const [installer] = jobInstallers;
      assert.match(installer, new RegExp(`--target ${job.installerTarget}\\b`, 'u'), `${job.id} installer target`);
      if (job.installerArch !== null) {
        assert.match(installer, new RegExp(`--arch ${job.installerArch}\\b`, 'u'), `${job.id} installer arch`);
      }
      if (job.debArch !== null) {
        assert.match(block, new RegExp(`dpkg-deb -f "\\$DEB_FILE" Architecture[\\s\\S]*\\$ARCH" != '${job.debArch}'`, 'u'), `${job.id} deb Architecture check`);
      }
      assert.match(block, job.artifactPattern, `${job.id} artifact glob`);
      const uploads = commands(block, 'upload-draft-release');
      assert.equal(uploads.length, 1, `${job.id} must attach its artifact to the draft release`);
      assert.ok(uploads[0].includes('--expect-release-id "$RELEASE_ID"'), job.id);
      assert.ok(uploads[0].includes('--expect-source-asset-id "$SOURCE_ASSET_ID"'), job.id);
      assert.ok(uploads[0].includes('--expect-source-asset-name heluo-forge-employee-assets.zip'), job.id);
    }
  };

  const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'release-bundle.yml'), 'utf8');
  checkDesktopJobs(workflow);
  assert.throws(() => checkDesktopJobs(workflow.replace('prepare-pulsar-sdk.mjs linux-arm64', 'prepare-pulsar-sdk.mjs linux-x64')),
    /build-desktop-linux-arm64-deb uses the target SDK/u);
  const smokeStep = 'name: Run macOS release smoke tests\n        run: node scripts/run-ci-platform.mjs --suite macos-arm64';
  const checkMacReleaseSmoke = (text) => {
    const [header, ...steps] = jobBlock(text, 'build-desktop-macos-arm64').split(/^      - /mu);
    assert.doesNotMatch(header, /^    continue-on-error:/mu, 'the Mac release job must fail on smoke test failure');
    const nodeSetup = steps.findIndex((step) => step.includes('node-version-file: .node-version'));
    const toolchain = steps.findIndex((step) => step.includes('pnpm install --frozen-lockfile'));
    const smoke = steps.findIndex((step) => step.startsWith('name: Run macOS release smoke tests\n'));
    const installer = steps.findIndex((step) => step.includes('node scripts/build-desktop-installer.mjs'));
    assert.equal(steps[smoke]?.trimEnd(), smokeStep, 'the Mac release smoke suite must run without a skip or failure override');
    assert.ok(nodeSetup >= 0 && nodeSetup < toolchain && toolchain < smoke && smoke < installer, 'run the Mac release smoke suite with the pinned toolchain before building the installer');
  };
  checkMacReleaseSmoke(workflow);
  const mac = jobBlock(workflow, 'build-desktop-macos-arm64');
  for (const replacement of [
    '',
    smokeStep.replace('\n', '\n        if: false\n'),
    `${smokeStep}\n        continue-on-error: true`,
  ]) {
    assert.throws(() => checkMacReleaseSmoke(workflow.replace(mac, mac.replace(smokeStep, replacement))), /Mac release smoke suite must run/u);
  }
  const earlySmoke = mac.replace(`      - ${smokeStep}\n`, '').replace(
    '      - name: Install the pinned build toolchain\n',
    `      - ${smokeStep}\n      - name: Install the pinned build toolchain\n`,
  );
  assert.throws(() => checkMacReleaseSmoke(workflow.replace(mac, earlySmoke)), /with the pinned toolchain/u);
  const toleratedMac = mac.replace('    environment: release-bundle\n', '    environment: release-bundle\n    continue-on-error: true\n');
  assert.throws(() => checkMacReleaseSmoke(workflow.replace(mac, toleratedMac)), /must fail on smoke test failure/u);
  const finalGate = jobBlock(workflow, 'verify-draft-assets');
  const requiredJobs = ['build-employee-bundle', 'attach-standalone-plugin-assets', 'build-desktop-macos-arm64',
    'build-desktop-windows-x64', 'build-desktop-linux-x64-deb', 'build-desktop-linux-arm64-deb'];
  assert.ok(finalGate.includes(`    needs: [${requiredJobs.join(', ')}, build-download-site]`));
  assert.ok(finalGate.includes('    if: ${{ !cancelled() }}'));
  const refuseIncomplete = finalGate.split(/^      - /mu).find((step) => step.startsWith('name: Refuse an incomplete release workflow\n'));
  assert.ok(refuseIncomplete);
  for (const id of requiredJobs) assert.ok(refuseIncomplete.includes(`needs.${id}.result != 'success'`));
  assert.ok(refuseIncomplete.includes("needs.build-download-site.result != 'success'"));
  assert.doesNotMatch(refuseIncomplete, /^        continue-on-error:/mu);
  assert.match(refuseIncomplete, /^          exit 1$/mu);
  assert.ok(finalGate.includes('name: employee-source-receipt'));
  assert.ok(finalGate.includes('SITE_RESULT: ${{ needs.build-download-site.result }}'));
  const verification = commands(finalGate, 'verify-draft-release');
  assert.equal(verification.length, 1);
  assert.ok(verification[0].includes(receiptPath));
  assert.ok(verification[0].includes('--commit "$(git rev-parse HEAD)"'));
  assert.ok(verification[0].includes('--site-result "$SITE_RESULT"'));
  assert.equal(commands(workflow, 'build-employee-package').length, 1);
  const employee = jobBlock(workflow, 'build-employee-bundle');
  const uploads = [...workflow.matchAll(/      - name: Upload the employee source receipt\n        uses: actions\/upload-artifact@[^\n]+\n        with:\n          name: employee-source-receipt\n          path: \$\{\{ runner\.temp \}\}\/employee-source-receipt\.json\n          if-no-files-found: error\n          retention-days: 7\n          overwrite: true\n/gu)];
  assert.equal(count(workflow, /uses: actions\/upload-artifact@/gu), 2, 'uploads the receipt and the bound Release note');
  assert.equal(uploads.length, 1, 'uploads the one receipt file');
  assert.ok(employee.indexOf(uploads[0][0]) > employee.indexOf(commands(employee, 'upload-draft-release')[0]));
  assert.doesNotMatch(workflow, /archive_sha256|\$\{\{ github\.run_attempt \}\}/u);
  // Execute the receipt writer with synthetic inputs. The uploaded JSON durably
  // whitelists fields even though both local input files carry other metadata.
  const writer = /node --input-type=module -e '\n([^']+)\n\s+' "\$RUNNER_TEMP\/employee-package\.json" "\$RUNNER_TEMP\/employee-upload\.json" "\$RUNNER_TEMP\/employee-source-receipt\.json"/u.exec(employee)?.[1];
  assert.ok(writer, 'employee must write the receipt from the build and upload results');
  const runnerTemp = temp(t);
  const buildResult = join(runnerTemp, 'employee-package.json');
  const uploadResult = join(runnerTemp, 'employee-upload.json');
  const handoff = join(runnerTemp, 'employee-source-receipt.json');
  const archiveSha256 = sha256('the employee ZIP fixture');
  writeFileSync(buildResult, JSON.stringify({ archiveSha256, extra: 'local build fields' }));
  writeFileSync(uploadResult, JSON.stringify({ releaseId: 7, employeeAssetId: 42, extra: 'local upload fields' }));
  const writeReceipt = () => execFileSync(process.execPath, [
    '--input-type=module', '-e', writer, buildResult, uploadResult, handoff,
  ], { stdio: 'pipe' });
  writeReceipt();
  assert.deepEqual(JSON.parse(readFileSync(handoff, 'utf8')), { archiveSha256, releaseId: 7, sourceAssetId: 42 });
  rmSync(handoff);
  writeFileSync(buildResult, JSON.stringify({ archiveSha256: archiveSha256.toUpperCase() }));
  assert.throws(writeReceipt, { status: 1 });
  assert.equal(existsSync(handoff), false);
  const plugin = jobBlock(workflow, 'attach-standalone-plugin-assets');
  const extract = commands(plugin, 'extract-plugin-assets');
  assert.equal(extract.length, 1);
  checkDraftSource(plugin, extract[0], 'plugin');
  const fromDesktop = workflow.indexOf('  build-desktop-macos-arm64:');
  const missingDesktopDigest = workflow.slice(0, fromDesktop) + workflow.slice(fromDesktop).replace(receiptPath, '--sha256 "$UNVERIFIED"');
  assert.throws(() => checkDesktopJobs(missingDesktopDigest), { name: 'AssertionError' });

  const stagings = commands(workflow, 'stage-desktop-payload');
  assert.equal(stagings.length, 4, 'one desktop job per platform');
  assert.equal(/ditto -c -k/u.test(workflow), false, 'mac job no longer repacks .app with ditto zip');
  assert.equal(count(workflow, /node -p "require\('\.\/services\/forge-desktop\/runtime-lock\.json'\)\.pnpm\.version"/gu), stagings.length, 'the version comes from the ledger');
  assert.equal(count(workflow, /echo "PNPM_TGZ=/gu), stagings.length, 'the artifact path is published to the later steps');
  const handed = (command) => /--pnpm-tgz "\$PNPM_TGZ"/u.test(command);
  // The payload is the one place pnpm is unpacked: every runtime staging hands the artifact over...
  const runtimes = commands(workflow, 'stage-primary-runtime');
  assert.equal(runtimes.length, stagings.length, 'one bundled runtime per desktop job');
  for (const command of runtimes) assert.equal(handed(command), true, `a runtime staging without the pnpm artifact:\n${command}`);
  // ...and the payload stager alone: a staging of the shell resources that hands it over would unpack a second copy.
  for (const command of stagings) assert.equal(handed(command), false, `the shell staging must not hand over the pnpm artifact:\n${command}`);
  // The guard fails on a workflow whose runtime staging loses the artifact...
  const dropped = workflow.replace('--pnpm-tgz "$PNPM_TGZ"', '');
  assert.equal([...commands(dropped, 'stage-primary-runtime')].some((command) => !handed(command)), true);
  // ...and on one that hands it to the shell staging as well.
  const extra = workflow.replace(
    '          node scripts/stage-desktop-payload.mjs \\\n            --output "$STAGED_DIR" \\\n            --dsh-tgz "$DSH_TGZ" \\\n',
    '          node scripts/stage-desktop-payload.mjs \\\n            --output "$RUNNER_TEMP/staged" \\\n            --dsh-tgz "$DSH_TGZ" \\\n            --pnpm-tgz "$PNPM_TGZ" \\\n',
  );
  assert.notEqual(extra, workflow, 'the mutation must land somewhere');
  assert.equal([...commands(extra, 'stage-desktop-payload')].some((command) => handed(command)), true);
  // ...and on swapped Linux installer arches or a missing Linux upload step.
  const swappedArch = workflow
    .replace('--target linux \\\n            --arch x64', '--target linux \\\n            --arch __TMP_ARCH__')
    .replace('--target linux \\\n            --arch arm64', '--target linux \\\n            --arch x64')
    .replace('--target linux \\\n            --arch __TMP_ARCH__', '--target linux \\\n            --arch arm64');
  assert.throws(() => checkDesktopJobs(swappedArch), /build-desktop-linux-x64-deb installer arch/u);
  const linuxJob = jobBlock(workflow, 'build-desktop-linux-x64-deb');
  const linuxUpload = commands(linuxJob, 'upload-draft-release')[0];
  const missingUpload = workflow.replace(linuxJob, linuxJob.replace(linuxUpload, ''));
  assert.throws(() => checkDesktopJobs(missingUpload), /build-desktop-linux-x64-deb must attach its artifact/u);
  const wrongRunner = workflow.replace('  build-desktop-linux-x64-deb:\n    name: build and upload Linux x64 desktop .deb to draft Release (ubuntu-24.04)\n    needs: build-employee-bundle\n    runs-on: ubuntu-24.04\n', '  build-desktop-linux-x64-deb:\n    name: build and upload Linux x64 desktop .deb to draft Release (ubuntu-24.04)\n    needs: build-employee-bundle\n    runs-on: ubuntu-24.04-arm\n');
  assert.throws(() => checkDesktopJobs(wrongRunner), /build-desktop-linux-x64-deb runner/u);
});

test('private desktop packaging accepts an approved test commit and checks the uploaded ZIP', { skip: !POSIX }, (t) => {
  const workflow = readFileSync(join(REPO_ROOT, 'deploy', 'clients', 'coremail-employee.workflow.yml'), 'utf8');
  const root = temp(t);
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Forge Test', '-c', 'user.email=forge-test', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q');
  git('commit', '--allow-empty', '-m', 'Approved commit');
  const commit = git('rev-parse', 'HEAD');
  const run = (name, env) => {
    const block = workflow.split(`      - name: ${name}\n`)[1];
    const script = /^        run: \|\n((?:^ {10}.*\n)+)/mu.exec(block)?.[1];
    assert.ok(script, name);
    execFileSync('bash', ['-eo', 'pipefail', '-c', script], { cwd: root, env: { ...process.env, RUNNER_TEMP: root, ...env }, encoding: 'utf8', stdio: 'pipe' });
  };
  const identity = (mode, tag, sourceCommit = commit, approvedCommit = commit) => run('Check source identity', {
    HELUO_COREMAIL_BUILD_MODE: mode, FORGE_TAG: tag, FORGE_SOURCE_COMMIT: sourceCommit,
    APPROVED_TEST_COMMIT: approvedCommit,
  });
  const testTag = 'v1.2.3-test.1';
  assert.throws(() => identity('private-test', testTag, commit, ''), { status: 1 });
  assert.throws(() => identity('private-test', testTag, commit, 'f'.repeat(40)), { status: 1 });
  assert.throws(() => identity('private', testTag), { status: 1 });
  assert.throws(() => identity('private-test', 'v1.2.3'), { status: 1 });
  assert.doesNotThrow(() => identity('private-test', testTag));
  assert.equal(git('rev-parse', `refs/tags/${testTag}^{commit}`), commit);
  assert.throws(() => identity('private', testTag), { status: 1 });
  git('tag', 'v1.2.3', commit);
  assert.doesNotThrow(() => identity('private', 'v1.2.3'));
  git('commit', '--allow-empty', '-m', 'Different commit');
  assert.throws(() => identity('private-test', testTag, git('rev-parse', 'HEAD')), { status: 1 });

  const digest = sha256('employee ZIP');
  const make = (lock) => run('Make and verify the employee ZIP', {
    HELUO_COREMAIL_RELEASE_LOCK_SHA256: lock, HELUO_PUBLIC_LICENSE: '', HELUO_EMPLOYEE_CONFIG_FILE: '',
  });
  assert.throws(() => make('invalid'), { status: 1, stderr: /Coremail lock SHA-256 is invalid/u });
  assert.throws(() => make(digest), { status: 1, stderr: /Employee license or configuration file is unavailable/u });
  const upload = (uploaded) => run('Verify the uploaded employee ZIP', { EMPLOYEE_SHA256: digest, UPLOADED_SHA256: uploaded });
  assert.doesNotThrow(() => upload(digest));
  assert.throws(() => upload(sha256('wrong employee ZIP')), { status: 1 });
  assert.throws(() => upload(''), { status: 1 });
  assert.doesNotMatch(workflow, /needs\.employee\.outputs\.archive_sha256/u);
  assert.match(workflow, /artifact-ids: \$\{\{ needs\.employee\.outputs\.archive_id \}\}\n +path: [^\n]+\n +skip-decompress: true\n +digest-mismatch: error/u);
  const runners = /^    runs-on: >-\n((?: {6}.*\n)+)/mu.exec(workflow)?.[1];
  assert.match(runners ?? '', /\|\| 'ubuntu-24\.04' \}\}/u);
  assert.doesNotMatch(runners ?? '', /'ubuntu-24\.04-arm'/u, 'ARM64 DEBs use the x64 runner for bundled fpm');
});

test('private Windows packaging archives the unpacked application from the NSIS build', { skip: !POSIX }, (t) => {
  const workflow = readFileSync(join(REPO_ROOT, 'deploy', 'clients', 'coremail-employee.workflow.yml'), 'utf8');
  const buildStep = workflow.split('      - name: Build the native desktop deliverables\n')[1];
  const publishStep = /^ {10}publish="\$DESKTOP_WORK\/publish"\n(?:^ {10}.*\n)+/mu.exec(buildStep)?.[0];
  assert.ok(publishStep, 'desktop deliverable collection commands');

  const root = temp(t);
  const windows = join(root, 'win');
  const app = join(windows, 'win-unpacked');
  const coremail = 'resources/enterprise-assets/components/coremail/manifest.json';
  const appFile = 'heluo-forge-enterprise.exe';
  const setup = 'heluo-forge-enterprise-1.2.3-test.1-setup-x64.exe';
  const archive = 'heluo-forge-enterprise-1.2.3-test.1-win-x64.zip';
  mkdirSync(join(app, dirname(coremail)), { recursive: true });
  writeFileSync(join(app, appFile), 'application fixture');
  writeFileSync(join(app, coremail), 'Coremail fixture');
  writeFileSync(join(windows, setup), 'installer fixture');
  writeFileSync(join(windows, `${setup}.blockmap`), 'blockmap fixture');

  const checkBuilderTarget = `build_desktop() {
    node --input-type=module -e 'import { resolveTargetArch } from "./scripts/build-desktop-installer.mjs";
      resolveTargetArch(process.argv[1], "x64");' "$1"
  }\n`;
  const run = () => execFileSync('bash', ['-eo', 'pipefail', '-c', checkBuilderTarget + publishStep], {
    cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe',
    env: { ...process.env, DESKTOP_WORK: root, FORGE_TAG: 'v1.2.3-test.1', platform: 'win' },
  });
  run();
  const published = join(root, 'publish');
  const readArchived = (file) => execFileSync('unzip', ['-p', join(published, archive), `win-unpacked/${file}`], { encoding: 'utf8' });
  assert.equal(readArchived(appFile), 'application fixture');
  assert.equal(readArchived(coremail), 'Coremail fixture');
  assert.equal(readFileSync(join(published, setup), 'utf8'), 'installer fixture');
  assert.equal(readFileSync(join(published, `${setup}.blockmap`), 'utf8'), 'blockmap fixture');
});

test('private Linux packaging rejects embedded IAM client secrets before publishing an employee ZIP', { skip: !POSIX }, (t) => {
  const workflow = readFileSync(join(REPO_ROOT, 'deploy', 'clients', 'coremail-employee.workflow.yml'), 'utf8');
  const block = workflow.split('      - name: Make and verify the employee ZIP\n')[1];
  const script = /^        run: \|\n((?:^ {10}.*\n)+)/mu.exec(block)?.[1];
  assert.ok(script, 'employee ZIP build commands');

  const root = temp(t);
  const config = join(root, 'test.env');
  const output = join(root, 'output');
  const zip = join(root, 'fixture.zip');
  const lock = '1'.repeat(64);
  const commit = '2'.repeat(40);
  const tag = 'v1.2.3-test.1';
  writeFileSync(config, '');

  function run(target, clientSecretEmbedded) {
    const bundle = `heluo-forge-${tag}-corp.1-${target}`;
    const fixture = join(root, bundle);
    const manifest = { source: { commit }, coremail: { releaseLockSha256: lock, target }, clientSecretEmbedded };
    const manifestJson = JSON.stringify(manifest);
    mkdirSync(fixture, { recursive: true });
    writeFileSync(join(fixture, 'employee-manifest.json'), manifestJson);
    writeFileSync(join(fixture, 'SHA256SUMS'), `${sha256(manifestJson)}  employee-manifest.json\n`);
    rmSync(zip, { force: true });
    execFileSync('zip', ['-rq', zip, bundle], { cwd: root });
    writeFileSync(output, '');
    const receipt = JSON.stringify({ ...manifest, archiveSha256: sha256(readFileSync(zip)) });
    const stub = `node() {
      [[ "$1" == scripts/build-employee-package.mjs && "$6" == --output ]] || return 1
      cp "$EMPLOYEE_ZIP_FIXTURE" "$7.zip"
      printf '%s\\n' "$EMPLOYEE_BUILD_RECEIPT"
    }\n`;
    execFileSync('bash', ['-eo', 'pipefail', '-c', stub + script], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe',
      env: { ...process.env, FORGE_TAG: tag, FORGE_SOURCE_COMMIT: commit, PRIVATE_BUILD: '1',
        HELUO_COREMAIL_TARGET: target, HELUO_COREMAIL_RELEASE_LOCK_SHA256: lock, HELUO_PUBLIC_LICENSE: 'Apache-2.0',
        HELUO_EMPLOYEE_CONFIG_FILE: config, RUNNER_TEMP: root, GITHUB_OUTPUT: output,
        EMPLOYEE_ZIP_FIXTURE: zip, EMPLOYEE_BUILD_RECEIPT: receipt },
    });
  }

  for (const target of ['linux-x64', 'linux-arm64']) {
    assert.throws(() => run(target, true), { status: 1, stderr: /Linux employee ZIP and DEB require clientSecretEmbedded=false/u });
    assert.equal(readFileSync(output, 'utf8'), '');
    run(target, false);
    assert.match(readFileSync(output, 'utf8'), /archive_sha256=[a-f0-9]{64}/u);
  }
  run('windows-x64', true);
  assert.match(readFileSync(output, 'utf8'), /archive_sha256=[a-f0-9]{64}/u);
});

/** Kept pure so the mutation below proves the agreement check fails. */
function pnpmPinProblems(lock, packageManager) {
  const problems = [];
  const pinned = /^pnpm@(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/u.exec(packageManager ?? '')?.[1];
  if (pinned === undefined) problems.push(`root packageManager must pin pnpm exactly, got ${JSON.stringify(packageManager)}`);
  if (lock?.pnpm?.version !== pinned) problems.push(`runtime-lock pnpm "${lock?.pnpm?.version}" must equal the root packageManager pin "${pinned}"`);
  return problems;
}

test('台账：载荷 pnpm 与仓库的 packageManager 钉同一个版本，且锁的是一行真实摘要（变异证明）', () => {
  const lock = JSON.parse(readFileSync(LOCK_PATH, 'utf8'));
  const { packageManager } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pnpmPinProblems(lock, packageManager), []);
  // The row carries a digest and a size: the staging compares both.
  assert.match(lock.pnpm.sha256, /^[0-9a-f]{64}$/u);
  assert.ok(Number.isSafeInteger(lock.pnpm.bytes) && lock.pnpm.bytes > 0);

  const variants = [
    [[{ ...lock, pnpm: { ...lock.pnpm, version: '11.28.4' } }, packageManager], /must equal the root packageManager pin/],
    [[{ ...lock, pnpm: null }, packageManager], /must equal the root packageManager pin/],
    [[lock, 'pnpm@^11.28.5'], /must pin pnpm exactly/],
    [[lock, undefined], /must pin pnpm exactly/],
  ];
  for (const [[variantLock, variantPackageManager], pattern] of variants) {
    const problems = pnpmPinProblems(variantLock, variantPackageManager);
    assert.ok(problems.length > 0, 'a mutated ledger or pin must produce at least one problem');
    assert.match(problems.join('\n'), pattern);
  }
});
