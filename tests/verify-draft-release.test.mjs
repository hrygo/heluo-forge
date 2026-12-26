import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runCli, sameUpstreamProvenance, verifyDraftRelease } from '../scripts/verify-draft-release.mjs';
import { releaseNoteForTag } from '../scripts/lib/changelog.mjs';
import { RELEASE_MANIFEST_FILE, RELEASE_MANIFEST_SCHEMA } from '../scripts/lib/release-manifest.mjs';
import { sha256 } from '../scripts/lib/release-support.mjs';
import { writeZip } from './fixtures/zip-writer.mjs';

const TOKEN = ['synthetic', 'draft', 'token'].join('-');
const TAG = 'v1.2.3';
const COMMIT = sha256('the tagged source fixture').slice(0, 40);
const REPO = 'corp-example/heluo-forge';
const API = 'https://api.github.test';
const RELEASE = `/repos/${REPO}/releases`;
const EMPLOYEE = 'heluo-forge-employee-assets.zip';
const ENTERPRISE = 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz';
const ENGINEERING = 'heluo-forge-engineering-bundle-1.2.3.tgz';
const SITE = 'heluo-forge-site-v1.2.3.zip';
const SITE_RECEIPT = 'heluo-forge-site-v1.2.3.receipt.json';
const BLOCKMAP = 'heluo-forge-enterprise-1.2.3-setup-x64.exe.blockmap';
const CHANGELOG = `# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/).

## [Unreleased]

本段说明下一个版本尚未发布，当前文件仅用于验证严格提取用户价值摘要。

### Added

- 尚未发布。

## [1.2.3] - 2026-12-12

用户可直接完成升级，并在升级后继续使用原有配置。

### Fixed

- 修复升级提示（#123）。

[Unreleased]: https://github.com/corp-example/heluo-forge/compare/v1.2.3...HEAD
[1.2.3]: https://github.com/corp-example/heluo-forge/releases/tag/v1.2.3
`;
const NOTE = releaseNoteForTag(CHANGELOG, TAG);
const DESKTOP = [
  'heluo-forge-enterprise-1.2.3-setup-x64.exe',
  'heluo-forge-enterprise-1.2.3-arm64.dmg',
  'heluo-forge-enterprise-1.2.3-amd64.deb',
  'heluo-forge-enterprise-1.2.3-arm64.deb',
];

/**
 * `restricted` is the IAM client secret's flag; `secretEmbedded`, when given, is the general one a
 * current package and its receipts also state. `engineering` carries the suite inside the package,
 * as every extension travels: a row of both manifests and no asset of its own. `inPackage` adds
 * other extensions the package carries.
 */
function fakeDraft({ restricted = false, secretEmbedded, engineering = true, site = !restricted, xiaoyuan = false, channel = 'stable', inPackage = [] } = {}) {
  const flags = { clientSecretEmbedded: restricted, ...(secretEmbedded === undefined ? {} : { secretEmbedded }) };
  const release = { id: 7, tag_name: TAG, body: NOTE.body, draft: true, published_at: null, assets: [] };
  const calls = [];
  const releaseRequests = [];
  const contents = new Map();
  const add = (name, body) => {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const id = release.assets.length + 42;
    const asset = { id, name, state: 'uploaded', size: bytes.length, digest: `sha256:${sha256(bytes)}`, url: `${API}${RELEASE}/assets/${id}` };
    release.assets.push(asset);
    contents.set(asset.id, bytes);
    return asset;
  };
  const replaceContents = (name, body) => {
    const asset = find(name);
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    contents.set(asset.id, bytes);
    asset.size = bytes.length;
    asset.digest = `sha256:${sha256(bytes)}`;
    return asset;
  };
  const updateReceipt = (name, update) => {
    const asset = find(name);
    replaceContents(name, update(JSON.parse(contents.get(asset.id))));
  };
  const find = (name) => release.assets.find((asset) => asset.name === name);
  const installUnit = add(ENTERPRISE, 'enterprise tgz fixture');
  // The install unit is the one standalone asset. An extension, the engineering suite included,
  // is a row of both manifests and reaches a terminal only inside the package.
  const engineeringDigest = 'b'.repeat(64);
  if (xiaoyuan) inPackage = [...inPackage, { role: 'xiaoyuan', name: '@heluo/forge-plugin-xiaoyuan' }];
  const pluginFiles = [
    { role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: '1.2.3-corp.1', file: `enterprise-plugin/${ENTERPRISE}`, sha256: installUnit.digest.slice(7) },
    ...(engineering ? [{ role: 'engineering', name: '@heluo/forge-engineering-bundle', version: '1.2.3', file: `engineering-plugin/${ENGINEERING}`, sha256: engineeringDigest }] : []),
    ...inPackage.map(({ role, name }) => ({ role, name, version: '1.2.3', file: `${role}-plugin/${role}.tgz`, sha256: 'c'.repeat(64) })),
  ];
  const archive = writeZip([{
    path: 'heluo-forge-employee-assets/employee-manifest.json',
    content: JSON.stringify({
      schema: 'heluo-employee-package/1', tag: TAG, version: TAG.slice(1),
      source: { commit: COMMIT }, host: { dshVersion: '0.2.2-rc.5' }, ...flags, packages: pluginFiles, configKeys: [],
    }),
  }]);
  const employee = add(EMPLOYEE, archive);
  const sourceReceipt = { releaseId: release.id, sourceAssetId: employee.id, archiveSha256: sha256(archive) };
  add(RELEASE_MANIFEST_FILE, {
    schema: RELEASE_MANIFEST_SCHEMA,
    tag: TAG,
    version: TAG.slice(1),
    source: { commit: COMMIT, dirty: false, dshVersion: '0.2.2-rc.5' },
    changelog: { path: 'CHANGELOG.md', bodySha256: NOTE.bodySha256 },
    employeeArchive: { name: EMPLOYEE, bytes: archive.length, sha256: sha256(archive) },
    packages: pluginFiles.map(({ name, version, sha256: digest }) => ({ name, version, sha256: digest })),
    configKeys: [],
    ...flags,
  });
  const blockmap = add(BLOCKMAP, 'windows blockmap fixture');
  for (const name of DESKTOP) {
    const asset = add(name, `installer ${name}`);
    add(`${name}.receipt.json`, {
      schema: 'heluo-desktop-artifact-receipt/1', fileName: name, bytes: asset.size, sha256: asset.digest.slice(7),
      ...flags, employeeSource: sourceReceipt,
      ...(inPackage.some(({ role }) => role === 'xiaoyuan') && { xiaoyuanConfigEmbedded: true }),
      ...(name === DESKTOP[0] ? { blockmap: { fileName: blockmap.name, bytes: blockmap.size, sha256: blockmap.digest.slice(7) } } : {}),
    });
  }
  if (site) {
    const asset = add(SITE, 'site zip fixture');
    add(SITE_RECEIPT, {
      schema: 'heluo-site-package/1', tag: TAG, version: TAG.slice(1), releaseId: release.id, employeeSource: sourceReceipt,
      channel,
      archive: { name: asset.name, bytes: asset.size, sha256: asset.digest.slice(7) },
      files: [...DESKTOP.map(find), blockmap].map(({ name, size, digest }) => ({
        path: `${channel ?? TAG}/${name}`, bytes: size, sha256: digest.slice(7),
      })),
    });
  }
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname;
    calls.push(path);
    assert.equal(init.method ?? 'GET', 'GET', 'the gate is read-only');
    assert.equal(init.headers.authorization, `Bearer ${TOKEN}`);
    if (path === `${RELEASE}/7`) {
      assert.equal(init.headers.accept, 'application/vnd.github+json');
      releaseRequests.push({ redirect: init.redirect, cache: init.cache });
      return Response.json(release);
    }
    const asset = release.assets.find(({ id }) => path === `${RELEASE}/assets/${id}`);
    assert.ok(asset !== undefined, `unexpected request ${path}`);
    assert.equal(init.headers.accept, 'application/octet-stream');
    return new Response(contents.get(asset.id));
  };
  const input = {
    tag: TAG, commit: COMMIT, repo: REPO, token: TOKEN, apiBase: API, sourceReceipt,
    siteResult: site ? 'success' : 'skipped', fetchImpl, changelogText: CHANGELOG,
  };
  const remove = (name) => { release.assets = release.assets.filter((asset) => asset.name !== name); };
  return { release, input, calls, releaseRequests, contents, add, find, remove, replaceContents, updateReceipt, run: (overrides) => verifyDraftRelease({ ...input, ...overrides }) };
}

test('final gate reads the exact draft and verifies every active asset without downloading installers', async (t) => {
  const fixture = fakeDraft();
  const temp = mkdtempSync(join(tmpdir(), 'forge-verify-draft-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const path = join(temp, 'employee-source.json');
  writeFileSync(path, JSON.stringify(fixture.input.sourceReceipt));
  const output = [];
  const result = await runCli({
    argv: ['--tag', TAG, '--commit', COMMIT, '--repo', REPO, '--source-receipt', path, '--site-result', 'success'],
    env: { GH_TOKEN: TOKEN },
    apiBase: API,
    fetchImpl: fixture.input.fetchImpl,
    changelogText: CHANGELOG,
    stdout: { write: (line) => output.push(line) },
  });
  assert.deepEqual(result, {
    tag: TAG, releaseId: 7, sourceAssetId: fixture.find(EMPLOYEE).id,
    siteResult: 'success', assetCount: 14, notesSha256: NOTE.bodySha256,
  });
  assert.deepEqual(output.map(JSON.parse), [result]);
  const downloaded = [EMPLOYEE, RELEASE_MANIFEST_FILE, BLOCKMAP, ...DESKTOP.map((name) => `${name}.receipt.json`), SITE_RECEIPT];
  assert.equal(fixture.calls[0], `${RELEASE}/7`);
  assert.equal(fixture.calls.at(-1), `${RELEASE}/7`);
  assert.deepEqual(fixture.releaseRequests.at(-1), { redirect: 'error', cache: 'no-store' });
  assert.deepEqual(fixture.calls.slice(1, -1).toSorted(), downloaded.map((name) => `${RELEASE}/assets/${fixture.find(name).id}`).toSorted());
});

test('the draft Release body and provenance must exactly match the tagged CHANGELOG section', async () => {
  const changedBody = fakeDraft();
  changedBody.release.body += '\n\n## 构建溯源\n\n额外内容';
  await assert.rejects(changedBody.run(), { code: 'RELEASE_NOTES_MISMATCH' });

  const changedManifest = fakeDraft();
  changedManifest.updateReceipt(RELEASE_MANIFEST_FILE, (manifest) => ({ ...manifest, changelog: { ...manifest.changelog, bodySha256: sha256('other body') } }));
  await assert.rejects(changedManifest.run(), { code: 'RELEASE_MANIFEST_MISMATCH' });

  const published = fakeDraft();
  published.release.published_at = '2026-12-12T00:00:00Z';
  await assert.rejects(published.run(), { code: 'RELEASE_PUBLISHED' });
});

test('an extension that stays inside the package is part of both manifests and is not an asset', async () => {
  // The engineering suite and the Xiaoyuan plugin travel inside the employee package
  // (CORP-DSH-ARCH-010 §6.3): the gate reads their rows, requires no tarball of them on the
  // draft, and still binds each to the Release manifest.
  const carried = [{ role: 'engineering', name: '@heluo/forge-engineering-bundle' }, { role: 'xiaoyuan', name: '@heluo/forge-plugin-xiaoyuan' }];
  assert.equal((await fakeDraft({ engineering: false, inPackage: carried }).run()).siteResult, 'success');
  for (const extension of carried) {
    const unbound = fakeDraft({ engineering: false, inPackage: carried });
    unbound.updateReceipt(RELEASE_MANIFEST_FILE, (manifest) => ({ ...manifest, packages: manifest.packages.filter(({ name }) => name !== extension.name) }));
    await assert.rejects(unbound.run(), { code: 'RELEASE_MANIFEST_MISMATCH' }, extension.role);
  }
});

test('restricted draft without optional assets passes when the site job succeeded', async () => {
  const fixture = fakeDraft({ restricted: true, engineering: false, site: true });
  assert.equal((await fixture.run({ siteResult: 'success' })).assetCount, 14);
  const embeddedDeb = fakeDraft({ restricted: true });
  embeddedDeb.updateReceipt(`${DESKTOP.find((name) => name.endsWith('.deb'))}.receipt.json`, (receipt) => ({ ...receipt, clientSecretEmbedded: false }));
  await assert.rejects(embeddedDeb.run({ siteResult: 'success' }), { code: 'ASSET_MISMATCH' });
  await assert.rejects(fixture.run({ siteResult: 'skipped' }), { code: 'SITE_RESULT_MISMATCH' });
  await assert.rejects(fakeDraft({ restricted: true, engineering: false, site: false }).run({ siteResult: 'success' }), { code: 'ASSET_MISSING' });
  await assert.rejects(fixture.run({ siteResult: 'failure' }), { code: 'BAD_ARGUMENT' });
  // A tarball of an extension on the draft is a leftover of an earlier build, whether or not the
  // package carries that extension: an extension is never an asset.
  for (const engineering of [true, false]) {
    for (const name of [ENGINEERING, 'heluo-forge-plugin-skills-manager-1.2.3.tgz']) {
      const stray = fakeDraft({ engineering });
      stray.add(name, 'stale extension fixture');
      await assert.rejects(stray.run(), { code: 'ASSET_UNEXPECTED' }, name);
    }
  }
});

test('a secret of another extension restricts the draft like the IAM client secret, and every installer must state what the package states', async () => {
  const debReceipt = `${DESKTOP.find((name) => name.endsWith('.deb'))}.receipt.json`;
  // Only another extension's secret: the IAM flag is false on the package and on
  // every installer, and the general flag is true on all of them.
  const others = fakeDraft({ secretEmbedded: true });
  assert.equal((await others.run()).siteResult, 'success');

  // An installer that says it carries no secret is not this package's installer.
  const silent = fakeDraft({ secretEmbedded: true });
  silent.updateReceipt(debReceipt, (receipt) => ({ ...receipt, secretEmbedded: false }));
  await assert.rejects(silent.run(), { code: 'ASSET_MISMATCH' });
  // So is one whose IAM flag differs from the package's, or one that contradicts itself.
  const iamToo = fakeDraft({ secretEmbedded: true });
  iamToo.updateReceipt(`${DESKTOP[0]}.receipt.json`, (receipt) => ({ ...receipt, clientSecretEmbedded: true }));
  await assert.rejects(iamToo.run(), { code: 'ASSET_MISMATCH' });
  // A receipt written before the general flag states the IAM flag alone; read by
  // that flag, it says no secret where the package carries one.
  const before = fakeDraft({ secretEmbedded: true });
  before.updateReceipt(debReceipt, ({ secretEmbedded: _general, ...receipt }) => receipt);
  await assert.rejects(before.run(), { code: 'ASSET_MISMATCH' });

  // Both kinds of secret, and none at all: each flag must agree with the package's.
  const both = fakeDraft({ restricted: true, secretEmbedded: true, site: true });
  assert.equal((await both.run()).siteResult, 'success');
  const noSecret = fakeDraft({ secretEmbedded: false });
  assert.equal((await noSecret.run()).siteResult, 'success');

  // A general flag that is not a boolean fails closed, on the package and on a receipt.
  await assert.rejects(fakeDraft({ secretEmbedded: 'false' }).run(), { code: 'PACKAGE_INCOMPLETE' });
  const malformed = fakeDraft();
  malformed.updateReceipt(debReceipt, (receipt) => ({ ...receipt, secretEmbedded: 'false' }));
  await assert.rejects(malformed.run(), { code: 'ASSET_MISMATCH' });
});

test('all desktop receipts must match the Xiaoyuan delivery of the employee package', async () => {
  const internal = fakeDraft({ xiaoyuan: true, site: true });
  assert.equal((await internal.run()).siteResult, 'success');
  await assert.rejects(internal.run({ siteResult: 'skipped' }), { code: 'SITE_RESULT_MISMATCH' });
  await assert.rejects(fakeDraft({ xiaoyuan: true, site: false }).run({ siteResult: 'success' }), { code: 'ASSET_MISSING' });
  for (const file of DESKTOP) {
    const incomplete = fakeDraft({ xiaoyuan: true });
    incomplete.updateReceipt(`${file}.receipt.json`, ({ xiaoyuanConfigEmbedded, ...rest }) => rest);
    await assert.rejects(incomplete.run(), { code: 'ASSET_MISMATCH' }, file);
  }
  internal.updateReceipt(`${DESKTOP[0]}.receipt.json`,
    (receipt) => ({ ...receipt, xiaoyuanConfigEmbedded: 'true' }));
  await assert.rejects(internal.run(), { code: 'ASSET_MISMATCH' });
});

test('each required release asset and sidecar is independently required', async () => {
  // The install unit is the one tarball every draft carries; an extension's is never required.
  for (const name of [RELEASE_MANIFEST_FILE, ENTERPRISE, BLOCKMAP, ...DESKTOP, ...DESKTOP.map((name) => `${name}.receipt.json`), SITE, SITE_RECEIPT]) {
    const fixture = fakeDraft();
    fixture.remove(name);
    await assert.rejects(fixture.run(), { code: 'ASSET_MISSING' }, name);
  }
  const duplicate = fakeDraft();
  duplicate.release.assets.push({ ...duplicate.find(BLOCKMAP), id: 999 });
  await assert.rejects(duplicate.run(), { code: 'ASSET_INVALID' });
  const incomplete = fakeDraft();
  incomplete.find(BLOCKMAP).state = 'starter';
  await assert.rejects(incomplete.run(), { code: 'ASSET_INVALID' });
});

test('the gate rejects replaced employee archives and metadata detached from the uploaded bytes', async () => {
  const wrongCommit = fakeDraft();
  await assert.rejects(wrongCommit.run({ commit: sha256('another source fixture').slice(0, 40) }), { code: 'PACKAGE_COMMIT_MISMATCH' });
  const missingCommit = fakeDraft();
  await assert.rejects(missingCommit.run({ commit: undefined }), { code: 'BAD_ARGUMENT' });
  assert.deepEqual(missingCommit.calls, []);
  const retagged = fakeDraft();
  retagged.release.tag_name = 'v1.2.4';
  await assert.rejects(retagged.run(), { code: 'RELEASE_MISMATCH' });
  const published = fakeDraft();
  published.release.draft = false;
  await assert.rejects(published.run(), { code: 'RELEASE_PUBLISHED' });
  const replacement = fakeDraft();
  replacement.find(EMPLOYEE).id += 1000;
  await assert.rejects(replacement.run(), { code: 'SOURCE_ASSET_INVALID' });
  const wrongArchive = fakeDraft();
  wrongArchive.contents.get(wrongArchive.find(EMPLOYEE).id)[0] ^= 0xff;
  await assert.rejects(wrongArchive.run(), { code: 'ASSET_DIGEST_MISMATCH' });
  for (const name of [ENTERPRISE, ...DESKTOP, SITE]) {
    const fixture = fakeDraft();
    fixture.find(name).digest = `sha256:${sha256('different content')}`;
    await assert.rejects(fixture.run(), { code: 'ASSET_MISMATCH' }, name);
  }
  const blockmap = fakeDraft();
  blockmap.contents.get(blockmap.find(BLOCKMAP).id)[0] ^= 0xff;
  await assert.rejects(blockmap.run(), { code: 'ASSET_MISMATCH' });
  const wrongStatus = fakeDraft();
  wrongStatus.updateReceipt(`${DESKTOP[0]}.receipt.json`, (receipt) => ({ ...receipt, clientSecretEmbedded: true }));
  await assert.rejects(wrongStatus.run(), { code: 'ASSET_MISMATCH' });
  const wrongDigestType = fakeDraft();
  wrongDigestType.updateReceipt(`${DESKTOP[0]}.receipt.json`, (receipt) => ({ ...receipt, sha256: [receipt.sha256] }));
  await assert.rejects(wrongDigestType.run(), { code: 'ASSET_MISMATCH' });
  const wrongSite = fakeDraft();
  wrongSite.updateReceipt(SITE_RECEIPT, (receipt) => ({ ...receipt, releaseId: 8 }));
  await assert.rejects(wrongSite.run(), { code: 'ASSET_MISMATCH' });
});

test('matching installer or site bytes cannot legitimize a receipt made from an earlier employee ZIP', async () => {
  const staleInstaller = fakeDraft();
  const installer = staleInstaller.replaceContents(DESKTOP[1], 'installer from an earlier build of this tag');
  staleInstaller.updateReceipt(`${installer.name}.receipt.json`, (receipt) => ({
    ...receipt, bytes: installer.size, sha256: installer.digest.slice(7),
    employeeSource: { ...receipt.employeeSource, sourceAssetId: 17 },
  }));
  await assert.rejects(staleInstaller.run(), { code: 'ASSET_MISMATCH' });

  const staleSite = fakeDraft();
  const packageAsset = staleSite.replaceContents(SITE, 'site from an earlier build of this tag');
  staleSite.updateReceipt(SITE_RECEIPT, (receipt) => ({
    ...receipt, archive: { ...receipt.archive, bytes: packageAsset.size, sha256: packageAsset.digest.slice(7) },
    employeeSource: { ...receipt.employeeSource, archiveSha256: sha256('older employee ZIP') },
  }));
  await assert.rejects(staleSite.run(), { code: 'ASSET_MISMATCH' });

  const wrongRelease = fakeDraft();
  wrongRelease.updateReceipt(`${DESKTOP[2]}.receipt.json`, (receipt) => ({
    ...receipt, employeeSource: { ...receipt.employeeSource, releaseId: 8 },
  }));
  await assert.rejects(wrongRelease.run(), { code: 'ASSET_MISMATCH' });

  const noProvenance = fakeDraft();
  noProvenance.updateReceipt(SITE_RECEIPT, (receipt) => ({ ...receipt, employeeSource: undefined }));
  await assert.rejects(noProvenance.run(), { code: 'ASSET_MISMATCH' });
});

test('the EXE receipt binds the matching blockmap name, size and digest', async () => {
  for (const blockmapChange of [
    (blockmap) => ({ ...blockmap, fileName: 'different.exe.blockmap' }),
    (blockmap) => ({ ...blockmap, bytes: blockmap.bytes + 1 }),
    (blockmap) => ({ ...blockmap, sha256: sha256('a different blockmap') }),
    () => undefined,
  ]) {
    const fixture = fakeDraft();
    fixture.updateReceipt(`${DESKTOP[0]}.receipt.json`, (receipt) => ({ ...receipt, blockmap: blockmapChange(receipt.blockmap) }));
    await assert.rejects(fixture.run(), { code: 'ASSET_MISMATCH' });
  }
});

test('the site receipt binds the four installers and blockmap to the draft asset metadata', async () => {
  assert.equal((await fakeDraft({ channel: null }).run()).siteResult, 'success');
  for (const name of [...DESKTOP, BLOCKMAP]) {
    const path = `stable/${name}`;
    const fixture = fakeDraft();
    fixture.updateReceipt(SITE_RECEIPT, (receipt) => ({ ...receipt, files: receipt.files.filter((file) => file.path !== path) }));
    await assert.rejects(fixture.run(), { code: 'ASSET_MISMATCH', message: new RegExp(name.replaceAll('.', '\\.'), 'u') });
  }
  for (const update of [
    ({ files }) => ({ files: [...files, files[0]] }),
    ({ files: [file, ...rest] }) => ({ files: [{ ...file, bytes: file.bytes + 1 }, ...rest] }),
    ({ files: [file, ...rest] }) => ({ files: [{ ...file, sha256: sha256('wrong installer bytes') }, ...rest] }),
    ({ files: [file, ...rest] }) => ({ files: [{ ...file, path: file.path.replace('stable/', 'beta/') }, ...rest] }),
    () => ({ channel: '../other' }),
    () => ({ files: undefined }),
  ]) {
    const fixture = fakeDraft();
    fixture.updateReceipt(SITE_RECEIPT, (receipt) => ({ ...receipt, ...update(receipt) }));
    await assert.rejects(fixture.run(), { code: 'ASSET_MISMATCH' });
  }
});

function changeAsLastReceiptIsRead(fixture, change) {
  const last = fixture.find(SITE_RECEIPT) ?? fixture.find(`${DESKTOP.at(-1)}.receipt.json`);
  const fetchImpl = async (url, options) => {
    const response = await fixture.input.fetchImpl(url, options);
    if (new URL(url).pathname === `${RELEASE}/assets/${last.id}`) change(fixture);
    return response;
  };
  return fixture.run({ fetchImpl });
}

test('final direct read fails when a required release asset changes during receipt downloads', async () => {
  for (const [code, change] of [
    ['ASSET_MISSING', (fixture) => fixture.remove(DESKTOP[0])],
    ['ASSET_MISMATCH', (fixture) => { fixture.find(EMPLOYEE).id += 1000; }],
    ['ASSET_MISMATCH', (fixture) => { fixture.find(DESKTOP[0]).size += 1; }],
    ['ASSET_MISMATCH', (fixture) => { fixture.find(DESKTOP[0]).digest = `sha256:${sha256('replacement with the same name')}`; }],
    ['ASSET_INVALID', (fixture) => { fixture.find(DESKTOP[0]).state = 'starter'; }],
    ['RELEASE_MISMATCH', ({ release }) => { release.id = 8; }],
    ['RELEASE_MISMATCH', ({ release }) => { release.tag_name = 'v1.2.4'; }],
    ['RELEASE_PUBLISHED', ({ release }) => { release.draft = false; }],
    ['ASSET_UNEXPECTED', (fixture) => fixture.add('heluo-forge-engineering-bundle-1.2.2.tgz', 'stale engineering')],
  ]) {
    await assert.rejects(changeAsLastReceiptIsRead(fakeDraft(), change), { code });
  }
  const restricted = fakeDraft({ restricted: true, site: true });
  await assert.rejects(changeAsLastReceiptIsRead({
    ...restricted,
    run: (overrides) => restricted.run({ siteResult: 'success', ...overrides }),
  }, (fixture) => fixture.remove(SITE)), { code: 'ASSET_MISSING' });
  const reordered = fakeDraft();
  assert.equal((await changeAsLastReceiptIsRead(reordered, ({ release }) => release.assets.reverse())).assetCount, 14);
});

test('release manifest companions must match the employee manifest companions', async () => {
  const companion = { name: 'dsh-plugin-teamflow', version: '1.2.3', required: false, bytes: 9, sha256: sha256('companion') };
  const fixture = fakeDraft();
  const archive = writeZip([{
    path: 'heluo-forge-employee-assets/employee-manifest.json',
    content: JSON.stringify({
      schema: 'heluo-employee-package/1', tag: TAG, version: TAG.slice(1),
      source: { commit: COMMIT }, host: { dshVersion: '0.2.2-rc.5' }, clientSecretEmbedded: false,
      packages: fixture.find(EMPLOYEE) && [
        { role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: '1.2.3-corp.1', file: `enterprise-plugin/${ENTERPRISE}`, sha256: fixture.find(ENTERPRISE).digest.slice(7) },
        { role: 'engineering', name: '@heluo/forge-engineering-bundle', version: '1.2.3', file: `engineering-plugin/${ENGINEERING}`, sha256: 'b'.repeat(64) },
      ],
      companions: [companion],
      configKeys: [],
    }),
  }]);
  const employee = fixture.replaceContents(EMPLOYEE, archive);
  fixture.input.sourceReceipt = { releaseId: fixture.release.id, sourceAssetId: employee.id, archiveSha256: sha256(archive) };
  for (const name of DESKTOP) {
    fixture.updateReceipt(`${name}.receipt.json`, (receipt) => ({ ...receipt, employeeSource: fixture.input.sourceReceipt }));
  }
  fixture.updateReceipt(SITE_RECEIPT, (receipt) => ({ ...receipt, employeeSource: fixture.input.sourceReceipt }));
  fixture.updateReceipt(RELEASE_MANIFEST_FILE, (manifest) => ({
    ...manifest,
    employeeArchive: { name: EMPLOYEE, bytes: archive.length, sha256: sha256(archive) },
    companions: [companion],
  }));
  assert.equal((await fixture.run()).siteResult, 'success');

  fixture.updateReceipt(RELEASE_MANIFEST_FILE, (manifest) => ({
    ...manifest,
    companions: [{ ...companion, sha256: sha256('tampered companion') }],
  }));
  await assert.rejects(fixture.run(), { code: 'RELEASE_MANIFEST_MISMATCH' });
});



test('upstream provenance comparison is symmetric, exact-keyed, and key-order independent', () => {
  const expected = {
    repository: 'google/elephant-goldfish-model', ref: 'main', commit: 'a'.repeat(40),
    version: '0.2.0', archiveSha256: 'b'.repeat(64), license: 'Apache-2.0',
  };
  const reversed = Object.fromEntries(Object.entries(expected).reverse());
  assert.equal(sameUpstreamProvenance(reversed, expected), true);
  assert.equal(sameUpstreamProvenance(undefined, expected), false);
  assert.equal(sameUpstreamProvenance(expected, undefined), false);
  assert.equal(sameUpstreamProvenance({ ...expected, extra: true }, expected), false);
  assert.equal(sameUpstreamProvenance({ ...expected, commit: 'c'.repeat(40) }, expected), false);
  assert.equal(sameUpstreamProvenance({ ...expected, archiveSha256: undefined }, expected), false);
  assert.equal(sameUpstreamProvenance({}, {}), false);
  assert.equal(sameUpstreamProvenance({ repository: expected.repository }, { repository: expected.repository }), false);

  const pptReport = {
    source: 'github-release-asset', assetId: '939961831', version: '24.1.1.r2', archiveSha256: 'c'.repeat(64),
  };
  const pptReportReversed = Object.fromEntries(Object.entries(pptReport).reverse());
  assert.equal(sameUpstreamProvenance(pptReportReversed, pptReport), true);
  assert.equal(sameUpstreamProvenance({ ...pptReport, assetId: '939961832' }, pptReport), false);
  assert.equal(sameUpstreamProvenance({ ...pptReport, source: 'github-source-tarball' }, pptReport), false);
  assert.equal(sameUpstreamProvenance({ ...pptReport, extra: true }, pptReport), false);
  assert.equal(sameUpstreamProvenance(expected, pptReport), false);
  assert.equal(sameUpstreamProvenance(
    { ...pptReport, commit: 'a'.repeat(40) },
    { ...pptReport, commit: 'a'.repeat(40) },
  ), false);
});
