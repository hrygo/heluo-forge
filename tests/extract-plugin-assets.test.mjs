/**
 * Shared draft Release helper tests (CORP-DSH-PLAN-026 §4.0).
 *
 * The desktop staging, the site package build and the draft verification all
 * read the employee package through these helpers. These tests pin what makes
 * that safe: the package is read by name from an existing draft only, a
 * receipt or digest binds the download to the build that produced it, a bad
 * archive refuses under this module's own codes, and a staging run writes
 * nothing when any check fails.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { commitStagedAssets, PluginAssetError, sourceAssetOf } from '../scripts/extract-plugin-assets.mjs';
import { ENTERPRISE_ENTRY, EMPLOYEE_MANIFEST_FILE } from '../scripts/build-employee-package.mjs';
import { runCli as runStageCli } from '../scripts/stage-release-employee-package.mjs';

import { sha256, zipDirectory } from '../scripts/lib/release-support.mjs';
import { writeZip } from './fixtures/zip-writer.mjs';

// Assembled at runtime and deliberately unlike a real token format: the public
// source archive is scanned without the test-line exemption.
const TOKEN = ['synthetic', 'plugin', 'token', 'value'].join('-');
const REPO = 'corp-example/heluo-forge';
const TAG = 'v1.2.3';
const API = 'https://api.github.test';

const EMPLOYEE_ZIP = 'heluo-forge-employee-assets.zip';
const ENTERPRISE_TARBALL = 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz';
const ENTERPRISE_BYTES = Buffer.from('enterprise plugin tarball\n');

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

function packagesOf({ xiaoyuan = undefined } = {}) {
  const packages = [
    {
      role: 'enterprise',
      name: ENTERPRISE_ENTRY,
      version: '1.2.3-corp.1',
      file: `enterprise-plugin/${ENTERPRISE_TARBALL}`,
      sha256: sha256(ENTERPRISE_BYTES),
    },
  ];
  if (xiaoyuan !== undefined) packages.push(xiaoyuan);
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
 * An in-memory GitHub: the small REST surface these helpers use. Every request
 * is recorded, so a test can assert what was never sent.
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
    packages: packagesOf({ xiaoyuan: { role: 'xiaoyuan', name: '@heluo/forge-plugin-xiaoyuan', version: '1.2.3-corp.1', file: `xiaoyuan-plugin/${tarball}`, sha256: sha256(bytes) } }),
    bytes: { [tarball]: bytes },
  });
  const staged = await stage(join(directory(t), 'employee', 'heluo-forge-employee-assets'), archive);
  assert.equal(staged.xiaoyuan, true);
  // Another package is not it, whatever role or directory it is listed under: the stager
  // demands the Pulsar SDK for this name and for no other.
  const { bytes: other } = employeePackage(t, {
    packages: packagesOf({ xiaoyuan: { role: 'xiaoyuan', name: '@heluo/forge-plugin-skills-manager', version: '1.2.3-corp.1', file: `xiaoyuan-plugin/${tarball}`, sha256: sha256(bytes) } }),
    bytes: { [tarball]: bytes },
  });
  assert.equal((await stage(join(directory(t), 'employee', 'heluo-forge-employee-assets'), other)).xiaoyuan, false);
});

test('the desktop CLI uses the build receipt when the draft is absent from the release list', async (t) => {
  const { bytes } = employeePackage(t);
  const root = directory(t);
  const receipt = join(root, 'employee-source.json');
  const valid = { archiveSha256: sha256(bytes), releaseId: 7, sourceAssetId: 42 };
  const output = join(root, 'staged');
  const run = (github) => runStageCli({
    argv: ['--tag', TAG, '--repo', REPO, '--source-receipt', receipt, '--output', output],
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
});

test('a replacement employee archive must match the expected SHA-256 before staging', async (t) => {
  const { bytes } = employeePackage(t);
  const output = join(directory(t), 'staged');
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const sha = sha256(Buffer.from('the employee package from this run'));
  await rejects(stage(output, bytes, { expectedDigest: sha, github }), 'ASSET_DIGEST_MISMATCH');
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
  const output = join(directory(t), 'staged');

  await stage(output, bytes, { github });
  assert.ok(github.calls.some((call) => call.path.endsWith('/assets/42')), 'the employee asset id was not requested');

  // An id no asset carries is a miss, not a hit on whatever came first.
  const missing = fakeGitHub({ releases: [draftWith(bytes)] });
  missing.state.releases[0].assets[0] = { ...missing.state.releases[0].assets[0], id: 99 };
  const second = join(directory(t), 'second');
  await rejects(stage(second, bytes, { github: missing }), 'ASSET_DOWNLOAD_FAILED', /HTTP 404/u);
  assert.equal(publishesNothing(second), true);
});

test('a download that does not match the declared size is refused', async (t) => {
  const { bytes } = employeePackage(t);
  const github = fakeGitHub({ releases: [draftWith(bytes)], faults: { body: () => bytes.subarray(0, 64) } });
  const output = join(directory(t), 'staged');

  await rejects(stage(output, bytes, { github }), 'ASSET_DOWNLOAD_MISMATCH', /the Release reports/u);
  assert.equal(publishesNothing(output), true);
});

test("an archive that is not a readable zip is refused under this tool's own code", async (t) => {
  const notAZip = Buffer.from('this is not a zip archive\n');
  const github = fakeGitHub({ releases: [draftWith(notAZip)] });
  const output = join(directory(t), 'staged');

  await rejects(stage(output, notAZip, { github }), 'ARCHIVE_INVALID', /not a readable zip/u);
  assert.equal(publishesNothing(output), true);
});

test('a package built for another tag is refused even when its digests agree', async (t) => {
  // Every digest matches its own manifest: only the tag says it is the wrong build.
  const manifest = { schema: 'heluo-employee-package/1', tag: 'v9.9.9', version: '9.9.9', packages: packagesOf() };
  const { bytes } = employeePackage(t, { manifest });
  const github = fakeGitHub({ releases: [draftWith(bytes)] });
  const output = join(directory(t), 'staged');

  await rejects(stage(output, bytes, { github }), 'PACKAGE_TAG_MISMATCH', /does not match the requested tag/u);
  assert.equal(publishesNothing(output), true);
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
  const output = join(root, 'staged');

  await rejects(stage(output, readFileSync(archive), { github }), 'PACKAGE_INCOMPLETE', /employee manifest/u);
  assert.equal(publishesNothing(output), true);
});

test('an unusable token or repository sends nothing at all', async (t) => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return new Response('{}', { status: 200 });
  };
  const run = (argv, env = { GH_TOKEN: TOKEN }) => runStageCli({
    argv: ['--output', 'staged', ...argv],
    env,
    apiBase: API,
    fetchImpl,
    stdout: { write() {} },
  });
  await rejects(run(['--tag', TAG, '--repo', REPO, '--sha256', 'a'.repeat(64)], { GH_TOKEN: '' }), 'TOKEN_MISSING');
  await rejects(run(['--tag', TAG, '--repo', 'not-a-repo', '--sha256', 'a'.repeat(64)]), 'BAD_ARGUMENT');
  await rejects(run(['--tag', '1.2.3', '--repo', REPO, '--sha256', 'a'.repeat(64)]), 'TAG_INVALID');
  assert.deepEqual(calls, []);
});

test('the token never reaches an error message', async (t) => {
  const root = directory(t);
  const github = fakeGitHub({ releases: [], faults: { lookup: 403 } });
  await rejects(stage(join(root, 'staged'), Buffer.from('unused bytes'), { github }), 'RELEASE_LOOKUP_FAILED', (message) => {
    assert.equal(message.includes(TOKEN), false, 'the token was echoed back');
    assert.match(message, /\[redacted\]/u);
    return true;
  });
});
