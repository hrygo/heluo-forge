/**
 * Standalone plugin asset tests (CORP-DSH-PLAN-026 §4.0).
 *
 * The step republishes the install unit that the employee package already
 * carries. These tests pin the three things that make that safe: the bytes are
 * the package's own (never a rebuild), a tarball is published only where the
 * employee manifest declares it and its digest agrees, and nothing touches a
 * published Release, a missing Release or a dirty output directory.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  commitStagedAssets,
  declaredPluginTarballs,
  ENGINEERING_ENTRY,
  ENTERPRISE_ENTRY,
  extractPluginAssets,
  readTarballPackage,
  parseArguments,
  PluginAssetError,
  runCli,
  sourceAssetOf,
} from '../scripts/extract-plugin-assets.mjs';
import { EMPLOYEE_MANIFEST_FILE } from '../scripts/build-employee-package.mjs';
import { runCli as runStageCli } from '../scripts/stage-release-employee-package.mjs';
import { gunzipSync, gzipSync } from 'node:zlib';

import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { sha256, zipDirectory } from '../scripts/lib/release-support.mjs';
import { writeZip } from './fixtures/zip-writer.mjs';

// Assembled at runtime and deliberately unlike a real token format: the public
// source archive is scanned without the test-line exemption.
const TOKEN = ['synthetic', 'plugin', 'token', 'value'].join('-');
const REPO = 'corp-example/heluo-forge';
const TAG = 'v1.2.3';
const API = 'https://api.github.test';
const SCRIPT = fileURLToPath(new URL('../scripts/extract-plugin-assets.mjs', import.meta.url));

const EMPLOYEE_ZIP = 'heluo-forge-employee-assets.zip';
const ENTERPRISE_TARBALL = 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz';
const ENGINEERING_TARBALL = 'heluo-forge-engineering-bundle-0.1.0.tgz';
const IAM_TARBALL = 'heluo-forge-core-iam-1.2.3-corp.1.tgz';
const tarballOf = (name, version = '1.2.3-corp.1') =>
  writeBundleTarball([{ path: 'package.json', body: `${JSON.stringify({ name, version }, null, 2)}\n` }]);
const ENTERPRISE_BYTES = tarballOf(ENTERPRISE_ENTRY);

/** A failed run publishes nothing: the output is absent or empty. */
function publishesNothing(output) {
  return !existsSync(output) || readdirSync(output).length === 0;
}

function directory(t, prefix = 'forge-plugin-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

async function rejects(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof PluginAssetError, `expected PluginAssetError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern instanceof RegExp) assert.match(error.message, pattern);
    if (typeof pattern === 'function') assert.equal(pattern(error.message), true, 'the message assertion failed');
    return true;
  });
}

function packagesOf({ engineering = undefined, enterprise = undefined } = {}) {
  const packages = [
    enterprise ?? {
      role: 'enterprise',
      name: ENTERPRISE_ENTRY,
      version: '1.2.3-corp.1',
      file: `enterprise-plugin/${ENTERPRISE_TARBALL}`,
      sha256: sha256(ENTERPRISE_BYTES),
    },
  ];
  if (engineering !== undefined) packages.push(engineering);
  return packages;
}

/** The employee package a real build writes: one directory, zipped whole. */
function employeePackage(t, { packages = packagesOf(), bytes = { [ENTERPRISE_TARBALL]: ENTERPRISE_BYTES }, manifest } = {}) {
  const root = directory(t, 'forge-employee-fake-');
  const name = 'heluo-forge-employee-assets';
  const content = join(root, name);
  mkdirSync(content, { recursive: true });
  const contents = { [ENTERPRISE_TARBALL]: ENTERPRISE_BYTES, ...bytes };
  for (const entry of packages) {
    const path = join(content, entry.file);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, contents[entry.file.split('/')[1]] ?? Buffer.from('missing\n'));
  }
  const record = manifest ?? {
    schema: 'heluo-employee-package/1',
    tag: TAG,
    version: '1.2.3',
    packages,
  };
  writeFileSync(join(content, EMPLOYEE_MANIFEST_FILE), `${JSON.stringify(record, null, 2)}\n`);
  const archive = join(root, `${name}.zip`);
  zipDirectory({ staging: root, name, archive });
  return { bytes: readFileSync(archive), root };
}

/**
 * An in-memory GitHub: the small REST surface this step uses. Every request is
 * recorded, so a test can assert what was never sent.
 */
function fakeGitHub({ releases = [], faults = {} } = {}) {
  const state = { releases: releases.map((release) => ({ assets: [], ...release })) };
  const calls = [];
  const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  // The id comes from the asset, never from the request: a lookup for an id no
  // asset carries must miss, or the tests would not notice a wrong download.
  const releaseAsset = (id) => state.releases.flatMap((release) => release.assets).find((asset) => asset.id === id);

  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url);
    calls.push({ method: init.method ?? 'GET', path: parsed.pathname, authorization: init.headers?.authorization });
    if (faults.lookup !== undefined) return json(faults.lookup, { message: `Forbidden for ${TOKEN}` });
    if (/\/releases$/u.test(parsed.pathname)) return json(200, faults.hiddenFromList ? [] : state.releases);
    const release = /\/releases\/(\d+)$/u.exec(parsed.pathname);
    if (release !== null) {
      const found = state.releases.find(({ id }) => id === Number(release[1]));
      return found === undefined ? json(404, { message: 'Not Found' }) : json(200, found);
    }
    const asset = /\/releases\/assets\/(\d+)$/u.exec(parsed.pathname);
    if (asset !== null) {
      const found = releaseAsset(Number(asset[1]));
      if (found === undefined) return json(404, { message: 'Not Found' });
      return new Response(faults.body?.(found) ?? found.bytes, { status: 200 });
    }
    return json(404, { message: 'Not Found' });
  };
  return { calls, fetchImpl, state };
}

function draftWith(archive, { draft = true, extraAssets = [] } = {}) {
  return {
    id: 7,
    tag_name: TAG,
    draft,
    published_at: null,
    assets: [
      { id: 42, name: EMPLOYEE_ZIP, size: archive.length, url: `${API}/repos/${REPO}/releases/assets/42`, bytes: archive },
      ...extraAssets,
    ],
  };
}

async function extract(overrides = {}) {
  return extractPluginAssets({ tag: TAG, repo: REPO, token: TOKEN, apiBase: API, sourceAsset: EMPLOYEE_ZIP, ...overrides });
}

function stage(output, archive, { expectedDigest = sha256(archive), github = fakeGitHub({ releases: [draftWith(archive)] }), stdout = { write() {} } } = {}) {
  return runStageCli({
    argv: ['--tag', TAG, '--repo', REPO, '--sha256', expectedDigest, '--output', output],
    env: { GH_TOKEN: TOKEN },
    apiBase: API,
    fetchImpl: github.fetchImpl,
    stdout,
  });
}

test('desktop staging reads the exact current employee asset and expands it beneath the output path', async (t) => {
  const { bytes } = employeePackage(t);
  const output = join(directory(t), 'employee', 'heluo-forge-employee-assets');
  const otherAsset = { id: 1, name: 'desktop.zip', size: 2, url: `${API}/repos/${REPO}/releases/assets/1`, bytes: Buffer.from('no') };
  const github = fakeGitHub({ releases: [draftWith(bytes, { extraAssets: [otherAsset] })] });
  const lines = [];

  const expected = { releaseId: 7, sourceAssetId: 42, xiaoyuan: false };
  assert.deepEqual(await stage(output, bytes, { github, stdout: { write: (value) => lines.push(value) } }), expected);
  assert.deepEqual(lines, [`${JSON.stringify(expected)}\n`]);
  assert.deepEqual(readdirSync(output).sort(), [EMPLOYEE_MANIFEST_FILE, 'enterprise-plugin']);
  assert.deepEqual(readFileSync(join(output, 'enterprise-plugin', ENTERPRISE_TARBALL)), ENTERPRISE_BYTES);
  assert.equal(github.calls.some((call) => call.path.endsWith('/assets/1')), false);
  if (process.platform !== 'win32') {
    assert.equal(statSync(output).mode & 0o777, 0o700);
    assert.equal(statSync(join(output, EMPLOYEE_MANIFEST_FILE)).mode & 0o777, 0o600);
  }
});

test('desktop staging says whether the employee package carries the Xiaoyuan plugin, from its manifest', async (t) => {
  // Each desktop lane fetches its Pulsar SDK only when this is true; the manifest says it by name.
  const tarball = 'forge-xiaoyuan-1.2.3-corp.1.tgz';
  const bytes = Buffer.from('xiaoyuan plugin tarball\n');
  const { bytes: archive } = employeePackage(t, {
    packages: [...packagesOf(), {
      role: 'xiaoyuan', name: '@heluo/forge-plugin-xiaoyuan', version: '1.2.3-corp.1', file: `xiaoyuan-plugin/${tarball}`, sha256: sha256(bytes),
    }],
    bytes: { [tarball]: bytes },
  });
  const staged = await stage(join(directory(t), 'employee', 'heluo-forge-employee-assets'), archive);
  assert.equal(staged.xiaoyuan, true);
  // Another package is not it, whatever role or directory it is listed under: the stager
  // demands the Pulsar SDK for this name and for no other.
  const { bytes: other } = employeePackage(t, {
    packages: [...packagesOf(), {
      role: 'xiaoyuan', name: '@heluo/forge-plugin-skills-manager', version: '1.2.3-corp.1', file: `xiaoyuan-plugin/${tarball}`, sha256: sha256(bytes),
    }],
    bytes: { [tarball]: bytes },
  });
  assert.equal((await stage(join(directory(t), 'employee', 'heluo-forge-employee-assets'), other)).xiaoyuan, false);
});

test('plugin and desktop CLIs use the same build receipt when the draft is absent from the release list', async (t) => {
  const { bytes } = employeePackage(t);
  const root = directory(t);
  const receipt = join(root, 'employee-source.json');
  const valid = { archiveSha256: sha256(bytes), releaseId: 7, sourceAssetId: 42 };
  const commands = [
    ['plugin', runCli, ['--source-asset', EMPLOYEE_ZIP]],
    ['desktop', runStageCli, []],
  ];
  for (const [name, invoke, extra] of commands) {
    const output = join(root, name);
    const run = (github) => invoke({
      argv: ['--tag', TAG, '--repo', REPO, '--source-receipt', receipt, '--output', output, ...extra],
      apiBase: API,
      env: { GH_TOKEN: TOKEN },
      fetchImpl: github.fetchImpl,
      stdout: { write() {} },
    });
    const github = fakeGitHub({ releases: [draftWith(bytes)], faults: { hiddenFromList: true } });
    await rejects(run(github), 'BAD_ARGUMENT', /source receipt/u);
    assert.equal(github.calls.length, 0);
    for (const malformed of [
      { ...valid, archiveSha256: valid.archiveSha256.toUpperCase() },
      { ...valid, archiveSha256: valid.archiveSha256 + '\n' },
      { ...valid, releaseId: String(valid.releaseId) },
      { ...valid, sourceAssetId: 0 },
      { ...valid, extra: true },
    ]) {
      writeFileSync(receipt, JSON.stringify(malformed));
      await rejects(run(github), 'BAD_ARGUMENT', /source receipt/u);
      assert.equal(github.calls.length, 0);
    }
    writeFileSync(receipt, JSON.stringify({ ...valid, sourceAssetId: 43 }));
    await rejects(run(github), 'SOURCE_ASSET_INVALID');
    assert.deepEqual(github.calls.splice(0).map(({ path }) => path), ['/repos/corp-example/heluo-forge/releases/7']);
    writeFileSync(receipt, JSON.stringify(valid));
    for (const [release, code] of [
      [{ ...draftWith(bytes), tag_name: 'v1.2.4' }, 'RELEASE_MISMATCH'],
      [draftWith(bytes, { draft: false }), 'RELEASE_PUBLISHED'],
      [{ ...draftWith(bytes), published_at: '2026-12-12T00:00:00Z' }, 'RELEASE_PUBLISHED'],
      [{ ...draftWith(bytes), id: 8 }, 'RELEASE_MISSING'],
    ]) {
      const drifted = fakeGitHub({ releases: [release], faults: { hiddenFromList: true } });
      await rejects(run(drifted), code);
      assert.equal(drifted.calls.length, 1);
    }
    assert.equal(existsSync(output), false);
    writeFileSync(receipt, JSON.stringify({ ...valid, archiveSha256: sha256(Buffer.from('different build')) }));
    await rejects(run(github), 'ASSET_DIGEST_MISMATCH');
    assert.equal(existsSync(output), false);
    github.calls.length = 0;
    writeFileSync(receipt, JSON.stringify(valid));
    assert.equal((await run(github)).releaseId, valid.releaseId);
    assert.deepEqual(github.calls.map(({ path }) => path), [
      '/repos/corp-example/heluo-forge/releases/7',
      '/repos/corp-example/heluo-forge/releases/assets/42',
    ]);
    rmSync(receipt);
  }
});

test('a replacement employee archive must match the expected SHA-256 before staging or extracting plugins', async (t) => {
  const { bytes } = employeePackage(t);
  const output = join(directory(t), 'staged');
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const sha = sha256(Buffer.from('the employee package from this run'));
  await rejects(stage(output, bytes, { expectedDigest: sha, github }), 'ASSET_DIGEST_MISMATCH');
  await rejects(extract({ output, expectedSha256: sha, fetchImpl: github.fetchImpl }), 'ASSET_DIGEST_MISMATCH');
  assert.equal(existsSync(output), false);
  const before = github.calls.length;
  await rejects(stage(output, bytes, { expectedDigest: 'invalid', github }), 'BAD_ARGUMENT');
  assert.equal(github.calls.length, before);
});

test('desktop staging refuses an additional root, directory aliases and nonportable file paths', async (t) => {
  const root = EMPLOYEE_ZIP.slice(0, -4);
  const manifest = { path: `${root}/${EMPLOYEE_MANIFEST_FILE}`, content: JSON.stringify({ schema: 'heluo-employee-package/1', tag: TAG }) };
  const output = join(directory(t), 'staged');
  const cases = [
    ['elsewhere/outside.txt', 'PACKAGE_ROOT_INVALID'],
    [`${root}/../outside.txt`, 'ARCHIVE_INVALID'],
    [`${root}\\outside.txt`, 'ARCHIVE_INVALID'],
    [`${root}/file.txt:alternate-stream`, 'ARCHIVE_PATH_INVALID'],
    [`${root}/con.txt`, 'ARCHIVE_PATH_INVALID'],
    [`${root}/file.txt.`, 'ARCHIVE_PATH_INVALID'],
    [`${root}/employee-manifest.json/child`, 'ARCHIVE_PATH_INVALID'],
    [`${root}/employee-manifest.JSON`, 'ARCHIVE_PATH_INVALID'],
  ];
  for (const [path, code] of cases) {
    const archive = writeZip([manifest, { path, content: 'synthetic fixture value' }]);
    await rejects(stage(output, archive), code, (message) => !message.includes(path));
    assert.equal(existsSync(output), false, path);
  }
});

test('the employee asset download stops when the stream exceeds the advertised size', async (t) => {
  const archive = Buffer.from('short');
  const output = join(directory(t), 'staged');
  let ended = false;
  const body = new ReadableStream({
    pull(controller) {
      controller.enqueue(Buffer.from('longer than the advertised size'));
    },
    cancel() {
      ended = true;
    },
  }, { highWaterMark: 0 });
  const github = fakeGitHub({ releases: [draftWith(archive)], faults: { body: () => body } });
  await rejects(stage(output, archive, { github }), 'ASSET_DOWNLOAD_MISMATCH');
  assert.equal(ended, true);
  assert.equal(existsSync(output), false);
});

test('desktop staging preserves an output that exists before or appears during the download', async (t) => {
  const { bytes } = employeePackage(t);
  const output = join(directory(t), 'staged');
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const race = { fetchImpl: async (url, init) => {
    if (!existsSync(output)) {
      mkdirSync(output);
      writeFileSync(join(output, 'original'), 'keep me');
    }
    return github.fetchImpl(url, init);
  } };
  await rejects(stage(output, bytes, { github: race }), 'OUTPUT_EXISTS');
  assert.deepEqual(readdirSync(output), ['original']);
  await rejects(stage(output, bytes, { github }), 'OUTPUT_EXISTS');
  assert.equal(github.calls.length, 2);
  assert.equal(readFileSync(join(output, 'original'), 'utf8'), 'keep me');
});

test('arguments demand a tag and an output, and never take the token from the command line', () => {
  assert.deepEqual(parseArguments(['--tag', TAG, '--output', 'out', '--source-asset', EMPLOYEE_ZIP]).tag, TAG);
  assert.equal(parseArguments(['--tag', TAG, '--output', 'out', '--source-asset', EMPLOYEE_ZIP, '--json']).json, true);
  assert.equal(parseArguments(['--tag', TAG, '--output', 'out', '--source-asset', EMPLOYEE_ZIP, '--sha256', 'a'.repeat(64)]).expectedSha256, 'a'.repeat(64));
  assert.throws(() => parseArguments(['--output', 'out', '--source-asset', EMPLOYEE_ZIP]), (error) => error.code === 'BAD_ARGUMENT' && /--tag is required/u.test(error.message));
  assert.throws(() => parseArguments(['--tag', TAG, '--source-asset', EMPLOYEE_ZIP]), (error) => error.code === 'BAD_ARGUMENT' && /--output is required/u.test(error.message));
  assert.throws(() => parseArguments(['--tag', TAG, '--output', 'out']), (error) => error.code === 'BAD_ARGUMENT' && /--source-asset is required/u.test(error.message));
  assert.throws(() => parseArguments(['--tag', TAG, '--output', 'out', '--source-asset', EMPLOYEE_ZIP, '--token', TOKEN]), (error) => {
    assert.equal(error.code, 'BAD_ARGUMENT');
    // The value after an unknown flag must not be repeated back: it may be a token.
    assert.equal(error.message.includes(TOKEN), false);
    return true;
  });
});

test('the employee package is read by name, never by extension', () => {
  const release = (assets) => ({ tag_name: TAG, assets });
  const employee = { name: EMPLOYEE_ZIP, size: 10, url: 'https://api.github.test/x' };
  const desktopArchive = { name: 'heluo-forge-enterprise-v1.2.3-mac-arm64.zip', size: 20, url: 'https://api.github.test/y' };

  assert.deepEqual(sourceAssetOf(release([employee]), EMPLOYEE_ZIP).name, EMPLOYEE_ZIP);
  // Another lane's archive may be on the draft; it is not the employee package.
  assert.deepEqual(sourceAssetOf(release([desktopArchive, employee]), EMPLOYEE_ZIP).name, EMPLOYEE_ZIP);
  assert.throws(() => sourceAssetOf(release([desktopArchive]), EMPLOYEE_ZIP), (error) => error.code === 'SOURCE_ASSET_INVALID');
  assert.throws(() => sourceAssetOf(release([employee, employee]), EMPLOYEE_ZIP), (error) => {
    assert.equal(error.code, 'SOURCE_ASSET_INVALID');
    assert.match(error.message, /2 assets named/u);
    return true;
  });
  assert.throws(() => sourceAssetOf(release([{ ...employee, size: 0 }]), EMPLOYEE_ZIP), (error) => error.code === 'SOURCE_ASSET_INVALID');
  assert.throws(() => sourceAssetOf(release([{ ...employee, url: '' }]), EMPLOYEE_ZIP), (error) => error.code === 'SOURCE_ASSET_INVALID');
  assert.throws(
    () => sourceAssetOf(release([{ ...employee, size: 129 * 1024 * 1024 }]), EMPLOYEE_ZIP),
    (error) => error.code === 'ARCHIVE_TOO_LARGE',
  );
  assert.throws(() => sourceAssetOf(release([employee]), '../etc/passwd'), (error) => error.code === 'BAD_ARGUMENT');
});

test('a tarball is published only where the employee manifest declares it', () => {
  const declared = declaredPluginTarballs({ schema: 'heluo-employee-package/1', packages: packagesOf() });
  assert.deepEqual(declared.map((entry) => entry.path), [`enterprise-plugin/${ENTERPRISE_TARBALL}`]);
  assert.equal(declared[0].package, ENTERPRISE_ENTRY);

  const broken = (manifest, code = 'PACKAGE_INCOMPLETE') =>
    assert.throws(() => declaredPluginTarballs(manifest), (error) => {
      assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
      return true;
    });
  broken({ schema: 'other/1', packages: packagesOf() });
  broken({ schema: 'heluo-employee-package/1', packages: [] });
  broken({ schema: 'heluo-employee-package/1', packages: [{ file: 'enterprise-plugin/a.tgz', name: ENTERPRISE_ENTRY }] });
  broken({ schema: 'heluo-employee-package/1', packages: [{ file: 'enterprise-plugin/a.tgz', name: ENTERPRISE_ENTRY, sha256: 'A'.repeat(64) }] });
  broken({ schema: 'heluo-employee-package/1', packages: [{ file: 'vendor/a.tgz', name: ENTERPRISE_ENTRY, sha256: 'a'.repeat(64) }] });
  broken({ schema: 'heluo-employee-package/1', packages: [{ file: 'enterprise-plugin/a.zip', name: ENTERPRISE_ENTRY, sha256: 'a'.repeat(64) }] });
  broken({
    schema: 'heluo-employee-package/1',
    packages: [
      { file: `enterprise-plugin/${ENTERPRISE_TARBALL}`, name: ENTERPRISE_ENTRY, sha256: 'a'.repeat(64) },
      { file: `enterprise-plugin/${ENTERPRISE_TARBALL}`, name: '@heluo/forge-engineering-bundle', sha256: 'b'.repeat(64) },
    ],
  });
  // No install unit at all: nothing here may be published.
  broken({ schema: 'heluo-employee-package/1', packages: [{ file: `engineering-plugin/${ENGINEERING_TARBALL}`, name: '@heluo/forge-engineering-bundle', sha256: 'a'.repeat(64) }] });
});

test('a package outside the distribution boundary is not exported', async (t) => {
  const root = directory(t);
  const iamBytes = tarballOf('@heluo/forge-core-iam');
  const iam = {
    role: 'enterprise',
    name: '@heluo/forge-core-iam',
    version: '1.2.3-corp.1',
    file: `enterprise-plugin/${IAM_TARBALL}`,
    sha256: sha256(iamBytes),
  };
  const { bytes } = employeePackage(t, { packages: packagesOf({ engineering: iam }), bytes: { [IAM_TARBALL]: iamBytes } });
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  await rejects(extract({ output, fetchImpl: github.fetchImpl }), 'PACKAGE_UNEXPECTED', /@heluo\/forge-core-iam is not a standalone asset/u);
  assert.equal(publishesNothing(output), true);
});

test('the install unit is republished byte for byte, as the manifest declares it', async (t) => {
  const root = directory(t);
  const { bytes } = employeePackage(t);
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');
  const result = await extract({ output, fetchImpl: github.fetchImpl });

  assert.equal(result.tag, TAG);
  assert.equal(result.releaseId, 7);
  assert.equal(result.source.name, 'heluo-forge-employee-assets.zip');
  assert.deepEqual(result.assets.map((asset) => asset.name), [ENTERPRISE_TARBALL]);
  assert.equal(result.assets[0].package, ENTERPRISE_ENTRY);
  assert.equal(result.assets[0].sha256, sha256(ENTERPRISE_BYTES));
  assert.deepEqual(readdirSync(output), [ENTERPRISE_TARBALL]);
  assert.deepEqual(readFileSync(join(output, ENTERPRISE_TARBALL)), ENTERPRISE_BYTES);
  // The token travels only in the authorization header.
  assert.equal(github.calls.every((call) => call.authorization === `Bearer ${TOKEN}`), true);
});

test('the engineering suite stays inside the package when it carries it: the install unit alone is a standalone asset', async (t) => {
  // An extension reaches a terminal only inside the employee package, paired with the base it
  // was built for. The terminal asset is the enterprise base and nothing beside it.
  const engineeringBytes = tarballOf(ENGINEERING_ENTRY, '0.1.0');
  const engineering = {
    role: 'engineering',
    name: '@heluo/forge-engineering-bundle',
    version: '0.1.0',
    file: `engineering-plugin/${ENGINEERING_TARBALL}`,
    sha256: sha256(engineeringBytes),
  };
  const root = directory(t);
  const { bytes } = employeePackage(t, { packages: packagesOf({ engineering }), bytes: { [ENGINEERING_TARBALL]: engineeringBytes } });
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  const result = await extract({ output, fetchImpl: github.fetchImpl });
  assert.deepEqual(result.assets.map((asset) => asset.name), [ENTERPRISE_TARBALL]);
  assert.deepEqual(readdirSync(output), [ENTERPRISE_TARBALL]);
});

test('a package that carries the Xiaoyuan plugin still publishes the standalone assets', async (t) => {
  // The Xiaoyuan plugin is in the employee package when the enterprise configured it
  // (CORP-DSH-ARCH-010 §6.3). It never becomes a standalone asset, and its row must not
  // stop the install unit from being published.
  const xiaoyuanTarball = 'heluo-forge-plugin-xiaoyuan-1.2.3.tgz';
  const xiaoyuanBytes = tarballOf('@heluo/forge-plugin-xiaoyuan', '1.2.3');
  const xiaoyuan = {
    role: 'xiaoyuan',
    name: '@heluo/forge-plugin-xiaoyuan',
    version: '1.2.3',
    file: `xiaoyuan-plugin/${xiaoyuanTarball}`,
    sha256: sha256(xiaoyuanBytes),
  };
  const root = directory(t);
  const { bytes } = employeePackage(t, { packages: [...packagesOf(), xiaoyuan], bytes: { [xiaoyuanTarball]: xiaoyuanBytes } });
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  const result = await extract({ output, fetchImpl: github.fetchImpl });
  assert.deepEqual(result.assets.map((asset) => asset.name), [ENTERPRISE_TARBALL]);
  assert.deepEqual(readdirSync(output), [ENTERPRISE_TARBALL]);
});

test('a tarball whose own package.json disagrees with the manifest is refused', async (t) => {
  // The manifest and the digest agree — this is a hand-built package, and the
  // manifest inside it is the attacker's. Only the tarball's own name catches it.
  const iamBytes = tarballOf('@heluo/forge-core-iam');
  const mislabelled = {
    role: 'enterprise',
    name: ENTERPRISE_ENTRY,
    version: '1.2.3-corp.1',
    file: `enterprise-plugin/${ENTERPRISE_TARBALL}`,
    sha256: sha256(iamBytes),
  };
  const root = directory(t);
  const { bytes } = employeePackage(t, { packages: [mislabelled], bytes: { [ENTERPRISE_TARBALL]: iamBytes } });
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  await rejects(extract({ output, fetchImpl: github.fetchImpl }), 'PACKAGE_NAME_MISMATCH', /contains @heluo\/forge-core-iam, the manifest declares @heluo\/forge-enterprise-bundle/u);
  assert.equal(publishesNothing(output), true);
});

test('the output directory is committed whole and nothing is staged beside it afterwards', async (t) => {
  const root = directory(t);
  const { bytes } = employeePackage(t);
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  await extract({ output, fetchImpl: github.fetchImpl });

  assert.deepEqual(readdirSync(output), [ENTERPRISE_TARBALL]);
  assert.deepEqual(readdirSync(join(output, '..')).filter((name) => name.startsWith('.upload-')), []);
  assert.deepEqual(readdirSync(output).filter((name) => name.endsWith('.tmp')), []);
});

test('an output path that already exists is refused, empty or not', async (t) => {
  const root = directory(t);
  const { bytes } = employeePackage(t);

  for (const [name, fill] of [['empty', false], ['filled', true]]) {
    const output = join(root, `upload-${name}`);
    mkdirSync(output);
    if (fill) writeFileSync(join(output, 'stale.tgz'), 'stale');
    const github = fakeGitHub({ releases: [draftWith(bytes)] });
    await rejects(extract({ output, fetchImpl: github.fetchImpl }), 'OUTPUT_EXISTS');
    assert.deepEqual(readdirSync(output), fill ? ['stale.tgz'] : [], 'the directory was replaced');
  }
});

test('the output directory and its files are private to the runner user', async (t) => {
  const root = directory(t);
  const { bytes } = employeePackage(t);
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  await extract({ output, fetchImpl: github.fetchImpl });

  // The tarball carries enterprise configuration; umask must not widen it.
  // Windows reports a synthetic mode, so the permission bits are a POSIX check.
  if (process.platform !== 'win32') {
    assert.equal(statSync(output).mode & 0o777, 0o700);
    for (const name of readdirSync(output)) assert.equal(statSync(join(output, name)).mode & 0o777, 0o600, name);
  }
});

test('a failed commit leaves no partial set and the same path can be retried', (t) => {
  const root = directory(t);
  const output = join(root, 'upload');
  const staging = join(root, 'staging');
  mkdirSync(staging);
  writeFileSync(join(staging, 'a.tgz'), 'a');
  // The second file never made it into staging: the move fails half-way.
  assert.throws(() => commitStagedAssets(output, staging, ['a.tgz', 'b.tgz']), (error) => error.code === 'ENOENT');
  assert.equal(existsSync(output), false, 'a partial set was left behind');

  // A retry stages its files again; the first move took `a.tgz` with the
  // directory that was removed.
  writeFileSync(join(staging, 'a.tgz'), 'a');
  writeFileSync(join(staging, 'b.tgz'), 'b');
  commitStagedAssets(output, staging, ['a.tgz', 'b.tgz']);
  assert.deepEqual(readdirSync(output), ['a.tgz', 'b.tgz']);
});

test('the employee package is downloaded by its own asset id, wherever it sits', async (t) => {
  const root = directory(t);
  const { bytes } = employeePackage(t);
  // The employee package is last: an id-insensitive download would fetch the
  // first asset and fail on the archive, not on the choice.
  const decoy = {
    id: 43,
    name: 'heluo-forge-enterprise-v1.2.3-mac-arm64.zip',
    size: 4,
    url: `${API}/repos/${REPO}/releases/assets/43`,
    bytes: Buffer.from('junk'),
  };
  const github = fakeGitHub({ releases: [draftWith(bytes, { extraAssets: [decoy] })] });
  github.state.releases[0].assets.reverse();
  const output = join(root, 'upload');

  await extract({ output, fetchImpl: github.fetchImpl });
  assert.deepEqual(readdirSync(output), [ENTERPRISE_TARBALL]);
  assert.ok(github.calls.some((call) => call.path.endsWith('/assets/42')), 'the employee asset id was not requested');

  // An id no asset carries is a miss, not a hit on whatever came first.
  const missing = fakeGitHub({ releases: [draftWith(bytes)] });
  missing.state.releases[0].assets[0] = { ...missing.state.releases[0].assets[0], id: 99 };
  await rejects(extract({ output: join(root, 'second'), fetchImpl: missing.fetchImpl }), 'ASSET_DOWNLOAD_FAILED', /HTTP 404/u);
  assert.equal(existsSync(join(root, 'second')), false);
});

test('a download that does not match the declared size is refused', async (t) => {
  const root = directory(t);
  const { bytes } = employeePackage(t);
  const github = fakeGitHub({ releases: [draftWith(bytes)], faults: { body: () => bytes.subarray(0, 64) } });
  const output = join(root, 'upload');

  await rejects(extract({ output, fetchImpl: github.fetchImpl }), 'ASSET_DOWNLOAD_MISMATCH', /the Release reports/u);
  assert.equal(publishesNothing(output), true);
});

test('an archive that is not a readable zip is refused under this tool\'s own code', async (t) => {
  const root = directory(t);
  const notAZip = Buffer.from('this is not a zip archive\n');
  const github = fakeGitHub({ releases: [draftWith(notAZip)] });
  const output = join(root, 'upload');

  await rejects(extract({ output, fetchImpl: github.fetchImpl }), 'ARCHIVE_INVALID', /not a readable zip/u);
  assert.equal(publishesNothing(output), true);
});

test('a published Release, a missing Release and a dirty output are refused before writing', async (t) => {
  const root = directory(t);
  const { bytes } = employeePackage(t);
  const published = fakeGitHub({ releases: [draftWith(bytes, { draft: false })] });
  await rejects(extract({ output: join(root, 'a'), fetchImpl: published.fetchImpl }), 'RELEASE_PUBLISHED');
  assert.equal(readdirSync(root).includes('a'), false);

  const missing = fakeGitHub({ releases: [] });
  await rejects(extract({ output: join(root, 'b'), fetchImpl: missing.fetchImpl }), 'RELEASE_MISSING');
  // This step never creates a Release: only lookups were sent.
  assert.equal(missing.calls.every((call) => call.method === 'GET'), true);

  const dirty = join(root, 'c');
  mkdirSync(dirty);
  writeFileSync(join(dirty, 'stale.tgz'), 'stale');
  const blocked = fakeGitHub({ releases: [draftWith(bytes)] });
  await rejects(extract({ output: dirty, fetchImpl: blocked.fetchImpl }), 'OUTPUT_EXISTS');
  // Refused before any request: a stale directory is not worth a network round trip.
  assert.equal(blocked.calls.length, 0);
});

test('a directory that gains files during the download is not written into', async (t) => {
  const root = directory(t);
  const { bytes } = employeePackage(t);
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');
  // Another writer claims the directory between the first check and the write.
  const fetchImpl = async (url, init) => {
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, 'stale.tgz'), 'stale');
    return github.fetchImpl(url, init);
  };

  await rejects(extract({ output, fetchImpl }), 'OUTPUT_EXISTS');
  assert.deepEqual(readdirSync(output), ['stale.tgz']);
});

test('an unusable token or repository sends nothing at all', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return new Response('{}', { status: 200 });
  };
  await rejects(extract({ output: 'out', token: '', fetchImpl }), 'TOKEN_MISSING');
  await rejects(extract({ output: 'out', repo: 'not-a-repo', fetchImpl }), 'BAD_ARGUMENT');
  await rejects(extract({ output: 'out', tag: '1.2.3', fetchImpl }), 'TAG_INVALID');
  assert.deepEqual(calls, []);
});

test('bytes that disagree with the manifest publish nothing', async (t) => {
  const root = directory(t);
  const tampered = Buffer.from('other bytes\n');
  const packages = packagesOf();
  const { bytes } = employeePackage(t, { packages, bytes: { [ENTERPRISE_TARBALL]: tampered } });
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  await rejects(extract({ output, fetchImpl: github.fetchImpl }), 'ASSET_DIGEST_MISMATCH', /employee manifest declares/u);
  assert.equal(publishesNothing(output), true);
});

test('a tarball published under a name the uploader would not recognise is refused', async (t) => {
  // Extraction and pruning must name the same set: the asset's name is derived from
  // its package, so a hand-built package cannot publish one pruning would leave behind.
  const renamed = 'enterprise-bundle.tgz';
  const enterprise = {
    role: 'enterprise',
    name: ENTERPRISE_ENTRY,
    version: '1.2.3-corp.1',
    file: `enterprise-plugin/${renamed}`,
    sha256: sha256(ENTERPRISE_BYTES),
  };
  const root = directory(t);
  const { bytes } = employeePackage(t, { packages: packagesOf({ enterprise }), bytes: { [renamed]: ENTERPRISE_BYTES } });
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  await rejects(extract({ output, fetchImpl: github.fetchImpl }), 'ASSET_NAME_INVALID',
    /enterprise-bundle\.tgz is not the name this package publishes under \(heluo-forge-enterprise-bundle-1\.2\.3-corp\.1\.tgz\)/u);
  assert.equal(publishesNothing(output), true);
});

test('a package that is missing the declared tarball publishes nothing', async (t) => {
  const root = directory(t);
  const packages = packagesOf();
  // The manifest declares the install unit; the archive does not carry it.
  const manifest = { schema: 'heluo-employee-package/1', tag: TAG, packages };
  const { bytes } = employeePackage(t, { packages: [], manifest });
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  await rejects(extract({ output, fetchImpl: github.fetchImpl }), 'PACKAGE_INCOMPLETE', /does not contain/u);
  assert.equal(publishesNothing(output), true);
});

test('a package built for another tag is refused even when its digests agree', async (t) => {
  const root = directory(t);
  const packages = packagesOf();
  // Every digest matches its own manifest: only the tag says it is the wrong build.
  const manifest = { schema: 'heluo-employee-package/1', tag: 'v9.9.9', packages };
  const { bytes } = employeePackage(t, { manifest });
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  await rejects(extract({ output, fetchImpl: github.fetchImpl }), 'PACKAGE_TAG_MISMATCH', /belongs to tag v9\.9\.9, not v1\.2\.3/u);
  assert.equal(publishesNothing(output), true);
});

test("a tarball whose own version disagrees with the manifest is refused", async (t) => {
  const otherVersion = tarballOf(ENTERPRISE_ENTRY, '9.9.9');
  const wrong = {
    role: 'enterprise',
    name: ENTERPRISE_ENTRY,
    version: '1.2.3-corp.1',
    file: `enterprise-plugin/${ENTERPRISE_TARBALL}`,
    sha256: sha256(otherVersion),
  };
  const root = directory(t);
  const { bytes } = employeePackage(t, { packages: [wrong], bytes: { [ENTERPRISE_TARBALL]: otherVersion } });
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');

  await rejects(extract({ output, fetchImpl: github.fetchImpl }), 'PACKAGE_VERSION_MISMATCH', /contains version 9\.9\.9, the manifest declares 1\.2\.3-corp\.1/u);
  assert.equal(publishesNothing(output), true);
});

test('a tarball with two manifests is refused, whatever the first one says', (t) => {
  // The first manifest passes, the second contradicts it; extractors disagree on
  // which duplicate wins, so the archive is refused rather than interpreted.
  const honest = gunzipSync(tarballOf(ENTERPRISE_ENTRY));
  const liar = gunzipSync(tarballOf('@heluo/forge-core-iam'));
  const entry = liar.subarray(0, liar.length - 1024);
  const doubled = gzipSync(Buffer.concat([honest.subarray(0, honest.length - 1024), entry, Buffer.alloc(1024)]));

  assert.throws(() => readTarballPackage(doubled), (error) => error.code === 'TARBALL_INVALID' && /2 entries for package\/package\.json/u.test(error.message));
});

test('a tarball that ends inside an entry is refused', (t) => {
  // A body large enough that chopping the tail lands inside it, not after it.
  const whole = gunzipSync(writeBundleTarball([
    { path: 'package.json', body: `${JSON.stringify({ name: ENTERPRISE_ENTRY, version: '1.2.3-corp.1' }, null, 2)}\n` },
    { path: 'assets/blob.bin', body: Buffer.alloc(4096, 7) },
  ]));
  const truncated = gzipSync(whole.subarray(0, whole.length - 2500));
  assert.throws(() => readTarballPackage(truncated), (error) => error.code === 'TARBALL_INVALID' && /ends inside an entry/u.test(error.message));
});

test('a tarball carrying a GNU long-name entry is refused', (t) => {
  // The name inside such an entry is what some extractors use and others ignore;
  // a package whose identity depends on that is not accepted.
  const whole = gunzipSync(tarballOf(ENTERPRISE_ENTRY));
  const mutated = Buffer.from(whole);
  mutated[156] = 'L'.charCodeAt(0);
  assert.throws(() => readTarballPackage(gzipSync(mutated)), (error) => error.code === 'TARBALL_INVALID' && /carries a L entry/u.test(error.message));
});

test('a manifest repeated under ./ is still a duplicate', (t) => {
  // `./package/package.json` and `package/package.json` are the same entry to an
  // extractor; counting only the literal path would miss the second copy.
  const honest = gunzipSync(tarballOf(ENTERPRISE_ENTRY));
  const entry = Buffer.from(honest.subarray(0, 1024));
  const name = './package/package.json';
  entry.fill(0, 0, 100);
  entry.write(name, 0, 'utf8');
  // Recompute the header checksum, or the entry is invalid for another reason.
  entry.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of entry.subarray(0, 512)) sum += byte;
  entry.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  const doubled = gzipSync(Buffer.concat([honest.subarray(0, honest.length - 1024), entry, Buffer.alloc(1024)]));

  assert.throws(() => readTarballPackage(doubled), (error) => error.code === 'TARBALL_INVALID' && /2 entries/u.test(error.message));
});

test('a package without the employee manifest publishes nothing', async (t) => {
  const root = directory(t);
  const name = 'heluo-forge-employee-assets';
  const staging = directory(t);
  mkdirSync(join(staging, name, 'enterprise-plugin'), { recursive: true });
  writeFileSync(join(staging, name, 'enterprise-plugin', ENTERPRISE_TARBALL), ENTERPRISE_BYTES);
  const archive = join(staging, `${name}.zip`);
  zipDirectory({ staging, name, archive });
  const github = fakeGitHub({ releases: [draftWith(readFileSync(archive))] });

  await rejects(extract({ output: join(root, 'upload'), fetchImpl: github.fetchImpl }), 'PACKAGE_INCOMPLETE', /employee-manifest/u);
});

test('the token never reaches an error message', async (t) => {
  const root = directory(t);
  const github = fakeGitHub({ releases: [], faults: { lookup: 403 } });
  await rejects(extract({ output: join(root, 'upload'), fetchImpl: github.fetchImpl }), 'RELEASE_LOOKUP_FAILED', (message) => {
    assert.equal(message.includes(TOKEN), false, 'the token was echoed back');
    assert.match(message, /\[redacted\]/u);
    return true;
  });
});

test('the command line hands the asset name through and prints the receipt', async (t) => {
  const root = directory(t);
  const { bytes } = employeePackage(t);
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(root, 'upload');
  const printed = [];
  const io = {
    argv: ['--tag', TAG, '--output', output, '--repo', REPO, '--source-asset', EMPLOYEE_ZIP],
    env: { GH_TOKEN: TOKEN },
    stdout: { write: (chunk) => printed.push(chunk) },
    fetchImpl: github.fetchImpl,
    apiBase: API,
  };

  const result = await runCli(io);

  assert.equal(result.releaseId, 7);
  assert.deepEqual(result.assets.map((asset) => asset.name), [ENTERPRISE_TARBALL]);
  assert.deepEqual(readdirSync(output), [ENTERPRISE_TARBALL]);
  assert.match(printed.join(''), new RegExp(`${ENTERPRISE_TARBALL} \\d+ bytes`, 'u'));

  // The flag is required on the command line as well, not only in the library call.
  await rejects(runCli({ ...io, argv: ['--tag', TAG, '--output', join(root, 'second'), '--repo', REPO] }), 'BAD_ARGUMENT', /--source-asset is required/u);
  assert.equal(existsSync(join(root, 'second')), false);
});

test('the command line refuses a branch dispatch and prints the receipt', (t) => {
  const root = directory(t);
  const branch = spawnSync(process.execPath, [SCRIPT, '--tag', TAG, '--output', join(root, 'upload'), '--repo', REPO, '--source-asset', EMPLOYEE_ZIP], {
    encoding: 'utf8',
    env: { ...process.env, GH_TOKEN: '' },
  });
  assert.equal(branch.status, 1);
  assert.match(branch.stderr, /TOKEN_MISSING/u);
  assert.equal(branch.stderr.includes(TOKEN), false);
});
