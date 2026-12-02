import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runCli, verifyDraftRelease } from '../scripts/verify-draft-release.mjs';
import { sha256 } from '../scripts/lib/release-support.mjs';
import { writeZip } from './fixtures/zip-writer.mjs';

const TOKEN = ['synthetic', 'draft', 'token'].join('-');
const TAG = 'v1.2.3';
const COMMIT = sha256('the tagged source fixture').slice(0, 40);
const REPO = 'corp-example/heluo-forge';
const API = 'https://api.github.test';
const RELEASE = `/repos/${REPO}/releases`;
const EMPLOYEE = 'heluo-forge-employee-assets.zip';
const ENTERPRISE = 'heluo-forge-enterprise-1.2.3-corp.1.tgz';
const ENGINEERING = 'heluo-forge-engineering-1.2.3.tgz';
const SITE = 'heluo-forge-site-v1.2.3.zip';
const SITE_RECEIPT = 'heluo-forge-site-v1.2.3.receipt.json';
const BLOCKMAP = 'heluo-forge-enterprise-1.2.3-setup-x64.exe.blockmap';
const DESKTOP = [
  'heluo-forge-enterprise-1.2.3-setup-x64.exe',
  'heluo-forge-enterprise-1.2.3-arm64.dmg',
  'heluo-forge-enterprise-1.2.3-amd64.deb',
  'heluo-forge-enterprise-1.2.3-arm64.deb',
  'heluo-forge-enterprise-1.2.3-win-x64.zip',
];

function fakeDraft({ restricted = false, engineering = true, site = !restricted } = {}) {
  const release = { id: 7, tag_name: TAG, draft: true, assets: [] };
  const calls = [];
  const contents = new Map();
  const add = (name, body) => {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const id = release.assets.length + 42;
    const asset = { id, name, state: 'uploaded', size: bytes.length, digest: `sha256:${sha256(bytes)}`, url: `${API}${RELEASE}/assets/${id}` };
    release.assets.push(asset);
    contents.set(asset.id, bytes);
    return asset;
  };
  const updateReceipt = (name, update) => {
    const asset = find(name);
    const current = JSON.parse(contents.get(asset.id));
    const bytes = Buffer.from(JSON.stringify(update(current)));
    contents.set(asset.id, bytes);
    asset.size = bytes.length;
    asset.digest = `sha256:${sha256(bytes)}`;
  };
  const find = (name) => release.assets.find((asset) => asset.name === name);
  const roles = engineering ? ['enterprise', 'engineering'] : ['enterprise'];
  const pluginFiles = roles.map((role) => {
    const fileName = role === 'enterprise' ? ENTERPRISE : ENGINEERING;
    const asset = add(fileName, `${role} tgz fixture`);
    return { role, name: `@heluo/forge-${role}`, version: role === 'enterprise' ? '1.2.3-corp.1' : '1.2.3', file: `${role}-plugin/${fileName}`, sha256: asset.digest.slice(7) };
  });
  const archive = writeZip([{
    path: 'heluo-forge-employee-assets/employee-manifest.json',
    content: JSON.stringify({ schema: 'heluo-employee-package/1', tag: TAG, version: TAG.slice(1), source: { commit: COMMIT }, clientSecretEmbedded: restricted, packages: pluginFiles }),
  }]);
  const employee = add(EMPLOYEE, archive);
  add(BLOCKMAP, 'windows blockmap fixture');
  for (const name of DESKTOP) {
    const asset = add(name, `installer ${name}`);
    add(`${name}.receipt.json`, { schema: 'heluo-desktop-artifact-receipt/1', fileName: name, bytes: asset.size, sha256: asset.digest.slice(7), clientSecretEmbedded: restricted });
  }
  if (site) {
    const asset = add(SITE, 'site zip fixture');
    add(SITE_RECEIPT, { schema: 'heluo-site-package/1', tag: TAG, version: TAG.slice(1), releaseId: release.id, archive: { name: asset.name, bytes: asset.size, sha256: asset.digest.slice(7) } });
  }
  const sourceReceipt = { releaseId: release.id, sourceAssetId: employee.id, archiveSha256: sha256(archive) };
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(url).pathname;
    calls.push(path);
    assert.equal(init.method ?? 'GET', 'GET', 'the gate is read-only');
    assert.equal(init.headers.authorization, `Bearer ${TOKEN}`);
    if (path === `${RELEASE}/7`) return Response.json(release);
    const asset = release.assets.find(({ id }) => path === `${RELEASE}/assets/${id}`);
    assert.ok(asset !== undefined, `unexpected request ${path}`);
    assert.equal(init.headers.accept, 'application/octet-stream');
    return new Response(contents.get(asset.id));
  };
  const input = { tag: TAG, commit: COMMIT, repo: REPO, token: TOKEN, apiBase: API, sourceReceipt, siteResult: site ? 'success' : 'skipped', fetchImpl };
  const remove = (name) => { release.assets = release.assets.filter((asset) => asset.name !== name); };
  return { release, input, calls, contents, add, find, remove, updateReceipt, run: (overrides) => verifyDraftRelease({ ...input, ...overrides }) };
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
    stdout: { write: (line) => output.push(line) },
  });
  assert.deepEqual(result, { tag: TAG, releaseId: 7, sourceAssetId: fixture.find(EMPLOYEE).id, siteResult: 'success', assetCount: 16 });
  assert.deepEqual(output.map(JSON.parse), [result]);
  const downloaded = [EMPLOYEE, BLOCKMAP, ...DESKTOP.map((name) => `${name}.receipt.json`), SITE_RECEIPT];
  assert.deepEqual(fixture.calls.toSorted(), [`${RELEASE}/7`, ...downloaded.map((name) => `${RELEASE}/assets/${fixture.find(name).id}`)].toSorted());
});

test('restricted draft without optional assets passes only when the site job skipped', async () => {
  const fixture = fakeDraft({ restricted: true, engineering: false });
  assert.equal((await fixture.run()).assetCount, 13);
  await assert.rejects(fixture.run({ siteResult: 'success' }), { code: 'SITE_RESULT_MISMATCH' });
  fixture.add(SITE, 'stale site');
  await assert.rejects(fixture.run(), { code: 'ASSET_UNEXPECTED' });
  await assert.rejects(fakeDraft({ site: false }).run(), { code: 'SITE_RESULT_MISMATCH' });
  await assert.rejects(fixture.run({ siteResult: 'failure' }), { code: 'BAD_ARGUMENT' });
  const extraEngineering = fakeDraft({ engineering: false });
  extraEngineering.add(ENGINEERING, 'stale engineering fixture');
  await assert.rejects(extraEngineering.run(), { code: 'ASSET_UNEXPECTED' });
});

test('each required release asset and sidecar is independently required', async () => {
  for (const name of [ENTERPRISE, ENGINEERING, BLOCKMAP, ...DESKTOP, ...DESKTOP.map((name) => `${name}.receipt.json`), SITE, SITE_RECEIPT]) {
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
