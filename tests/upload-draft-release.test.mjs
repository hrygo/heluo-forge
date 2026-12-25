/**
 * Draft Release uploader tests (CORP-DSH-PLAN-026 §4.0).
 *
 * The uploader is the only code in the repository that writes to GitHub on
 * behalf of a build. These tests pin what may reach the Release (assets of the
 * uploaded directory, nothing else), what must never happen (creating a tag,
 * touching a published Release) and where the token may travel.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { releaseBodySha256 } from '../scripts/lib/changelog.mjs';
import { DESKTOP_EXTENSION_REGISTRY } from '../scripts/lib/release-config.mjs';
import { RELEASE_MANIFEST_FILE } from '../scripts/lib/release-manifest.mjs';
import { listAssets, MANAGED_TARBALL, managedTarballName, parseArguments, ReleaseUploadError, uploadDraftRelease } from '../scripts/upload-draft-release.mjs';

// Assembled at runtime and deliberately unlike a real token format: the public
// source archive is scanned without the test-line exemption.
const TOKEN = ['synthetic', 'upload', 'token', 'value'].join('-');
const REPO = 'corp-example/heluo-forge';
const TAG = 'v1.2.3';
const SCRIPT = fileURLToPath(new URL('../scripts/upload-draft-release.mjs', import.meta.url));
const API = 'https://api.github.test';
const UPLOADS = 'https://uploads.github.test';
const uploadUrlOf = (id) => `${UPLOADS}/repos/${REPO}/releases/${id}/assets{?name,label}`;
const EMPLOYEE_ZIP = 'heluo-forge-employee-assets.zip';
const SITE_ZIP = `heluo-forge-site-${TAG}.zip`;
const SITE_RECEIPT = `heluo-forge-site-${TAG}.receipt.json`;

function directory(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'forge-upload-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  return root;
}

async function rejects(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ReleaseUploadError, `expected ReleaseUploadError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    if (pattern instanceof RegExp) assert.match(error.message, pattern);
    else if (typeof pattern === 'function') assert.ok(pattern(error.message), `message failed its check: ${error.message}`);
    return true;
  });
}

/**
 * An in-memory GitHub: the REST surface the uploader uses, with scripted
 * faults. Each request is recorded with the bytes actually sent, so a test can
 * assert both what reached "GitHub" and what was never sent.
 */
function fakeGitHub({ releases = [], tags = [TAG], faults = {} } = {}) {
  const state = {
    releases: releases.map((release) => ({ assets: [], published_at: null, ...release })),
    tags: new Set(tags),
    nextId: 100,
  };
  const calls = [];
  const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const byId = (id) => state.releases.find((release) => release.id === id);

  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url);
    const method = init.method;
    const body = init.body === undefined ? null : Buffer.from(await new Response(init.body).arrayBuffer());
    calls.push({
      method,
      path: parsed.pathname,
      query: parsed.search,
      host: parsed.host,
      authorization: init.headers?.authorization,
      contentType: init.headers?.['content-type'],
      body,
      // Whether fetch was handed a stream body: only a buffered body makes the
      // real client send the Content-Length the upload endpoint requires.
      streamedBody: init.body instanceof ReadableStream,
    });
    const { pathname: path } = parsed;
    const upload = /^\/repos\/[^/]+\/[^/]+\/releases\/(\d+)\/assets$/u.exec(path);

    if (method === 'GET' && /\/releases$/u.test(path)) {
      return faults.lookup ? json(faults.lookup, { message: 'Forbidden' }) : json(200, state.releases);
    }
    if (method === 'GET' && /\/git\/ref\/tags\//u.test(path)) {
      const name = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
      return state.tags.has(name) ? json(200, { ref: `refs/tags/${name}` }) : json(404, { message: 'Not Found' });
    }
    if (method === 'POST' && /\/releases$/u.test(path)) {
      if (faults.create !== undefined) {
        if (faults.racedDraft !== undefined) state.releases.push({ assets: [], published_at: null, ...faults.racedDraft });
        return json(faults.create, { message: faults.createMessage ?? 'Server Error' });
      }
      const request = JSON.parse(body.toString('utf8'));
      const release = {
        id: state.nextId,
        tag_name: request.tag_name,
        name: request.name,
        body: request.body,
        draft: request.draft,
        prerelease: request.prerelease,
        published_at: null,
        assets: [],
        upload_url: uploadUrlOf(state.nextId),
      };
      state.nextId += 1;
      state.releases.push(release);
      return json(201, release);
    }
    if (method === 'GET' && /\/releases\/\d+$/u.test(path)) {
      const release = byId(Number(path.slice(path.lastIndexOf('/') + 1)));
      return release === undefined ? json(404, { message: 'Not Found' }) : json(200, release);
    }
    if (method === 'PATCH' && /\/releases\/\d+$/u.test(path)) {
      const release = byId(Number(path.slice(path.lastIndexOf('/') + 1)));
      if (release === undefined) return json(404, { message: 'Not Found' });
      const patch = JSON.parse(body.toString('utf8'));
      if (patch.name !== undefined) release.name = patch.name;
      if (patch.body !== undefined) release.body = patch.body;
      if (patch.tag_name !== undefined) release.tag_name = patch.tag_name;
      if (patch.draft !== undefined) release.draft = patch.draft;
      return json(200, release);
    }
    if (method === 'DELETE' && /\/releases\/assets\/\d+$/u.test(path)) {
      if (faults.delete !== undefined) return json(faults.delete, { message: 'Forbidden' });
      const id = Number(path.slice(path.lastIndexOf('/') + 1));
      for (const release of state.releases) {
        const index = release.assets.findIndex((asset) => asset.id === id);
        if (index !== -1) {
          release.assets.splice(index, 1);
          return new Response(null, { status: 204 });
        }
      }
      return json(404, { message: 'Not Found' });
    }
    if (method === 'POST' && upload !== null) {
      if (faults.upload !== undefined) return json(faults.upload, { message: 'Bad Gateway' });
      const name = new URLSearchParams(parsed.search).get('name');
      // GitHub refuses a second asset with a name that is already taken.
      if (byId(Number(upload[1])).assets.some((asset) => asset.name === name && asset.state !== 'new')) {
        return json(422, { message: 'Validation Failed', errors: [{ code: 'already_exists', field: 'name' }] });
      }
      const asset = {
        id: state.nextId,
        name: faults.rename === undefined ? name : faults.rename(name),
        size: body.length + (faults.resize ?? 0),
        state: 'uploaded',
      };
      state.nextId += 1;
      if (faults.drop !== true) byId(Number(upload[1])).assets.push(asset);
      return json(201, asset);
    }
    return json(500, { message: `unrouted ${method} ${path}` });
  };

  const of = (method, pattern) => calls.filter((call) => call.method === method && pattern.test(call.path));
  return { api: API, state, calls, fetchImpl, of };
}

const run = (github, dir, extra = {}) =>
  uploadDraftRelease({ tag: TAG, directory: dir, token: TOKEN, repo: REPO, fetchImpl: github.fetchImpl, apiBase: github.api, ...extra });
const writes = (github) => github.calls.filter((call) => call.method !== 'GET');

function rebuildDraft() {
  return {
    id: 7,
    tag_name: TAG,
    draft: true,
    upload_url: uploadUrlOf(7),
    assets: [
      { id: 42, name: EMPLOYEE_ZIP, size: 9 },
      { id: 51, name: SITE_ZIP, size: 30 },
      { id: 52, name: SITE_RECEIPT, size: 10 },
      { id: 53, name: 'heluo-forge-site-v1.2.4.zip', size: 30 },
      { id: 54, name: `${SITE_ZIP}.bak`, size: 30 },
      { id: 55, name: 'heluo-forge-engineering-bundle-1.2.3.tgz', size: 9 },
    ],
  };
}

test('employee rebuilds remove only the prior site pair for the same tag after the new ZIP is verified', async (t) => {
  const dir = directory(t, { [EMPLOYEE_ZIP]: 'new employee archive' });
  const github = fakeGitHub({ releases: [rebuildDraft()] });
  const otherTag = { ...rebuildDraft(), id: 8, tag_name: 'v1.2.4', assets: [{ id: 80, name: SITE_ZIP, size: 30 }] };
  github.state.releases.push(otherTag);

  const result = await run(github, dir, { pruneSitePackage: true });
  assert.deepEqual(result.assets, [{ name: EMPLOYEE_ZIP, bytes: 20 }]);
  assert.equal(result.employeeAssetId, github.state.releases[0].assets.find(({ name }) => name === EMPLOYEE_ZIP).id);
  assert.deepEqual(github.state.releases[0].assets.map((asset) => asset.name), [
    'heluo-forge-site-v1.2.4.zip', `${SITE_ZIP}.bak`, 'heluo-forge-engineering-bundle-1.2.3.tgz', EMPLOYEE_ZIP,
  ]);
  assert.deepEqual(otherTag.assets.map((asset) => asset.id), [80]);
  assert.equal(parseArguments(['--tag', TAG, '--directory', dir, '--prune-site-package']).pruneSitePackage, true);
  const uploadedAt = github.calls.findIndex((call) => call.method === 'POST');
  const prunedAt = github.calls.findIndex((call) => call.method === 'DELETE' && /\/assets\/5[12]$/u.test(call.path));
  assert.ok(github.calls.slice(uploadedAt + 1, prunedAt).some((call) => call.method === 'GET' && call.path.endsWith('/releases/7')));

  // A draft with no site pair is also a normal starting point on a later rebuild.
  await run(github, dir, { pruneSitePackage: true });
  assert.equal(github.of('DELETE', /\/assets\/5[12]$/u).length, 2);
  const uninvolved = fakeGitHub({ releases: [rebuildDraft()] });
  await run(uninvolved, dir);
  assert.equal(uninvolved.of('DELETE', /\/assets\/5[12]$/u).length, 0);
});

test('site pruning is available only for an employee ZIP and optional Release manifest', async (t) => {
  const github = fakeGitHub({ releases: [rebuildDraft()] });
  const wrong = directory(t, { 'installer.zip': 'bytes' });
  const extra = directory(t, { [EMPLOYEE_ZIP]: 'bytes', 'installer.zip': 'bytes' });
  const employee = directory(t, { [EMPLOYEE_ZIP]: 'bytes' });
  const employeeWithManifest = directory(t, { [EMPLOYEE_ZIP]: 'bytes', [RELEASE_MANIFEST_FILE]: '{}' });
  await rejects(run(github, wrong, { pruneSitePackage: true }), 'BAD_ARGUMENT');
  await rejects(run(github, extra, { pruneSitePackage: true }), 'BAD_ARGUMENT');
  await rejects(run(github, employee, { pruneSitePackage: true, pruneTarballs: true }), 'BAD_ARGUMENT');
  assert.deepEqual(github.calls, []);
  const allowed = fakeGitHub({ releases: [rebuildDraft()] });
  assert.equal((await run(allowed, employeeWithManifest, { pruneSitePackage: true })).employeeAssetId > 0, true);
});

test('failed or unverified employee uploads preserve the prior site pair', async (t) => {
  const dir = directory(t, { [EMPLOYEE_ZIP]: 'new employee archive' });
  for (const [faults, code] of [[{ upload: 502 }, 'ASSET_UPLOAD_FAILED'], [{ resize: -1 }, 'ASSET_MISMATCH']]) {
    const github = fakeGitHub({ releases: [rebuildDraft()], faults });
    await rejects(run(github, dir, { pruneSitePackage: true }), code);
    assert.deepEqual(github.state.releases[0].assets.filter((asset) => [SITE_ZIP, SITE_RECEIPT].includes(asset.name)).map((asset) => asset.id), [51, 52]);
  }

  // A readback that matches only name and size is insufficient without the upload response ID.
  const github = fakeGitHub({ releases: [rebuildDraft()] });
  const fetchImpl = async (url, init) => {
    const response = await github.fetchImpl(url, init);
    if (init.method === 'POST' && response.status === 201) {
      const { id, ...metadata } = await response.json();
      return Response.json(metadata, { status: 201 });
    }
    return response;
  };
  await rejects(run(github, dir, { fetchImpl, pruneSitePackage: true }), 'ASSET_MISMATCH');
  assert.equal(github.of('DELETE', /\/assets\/5[12]$/u).length, 0);
});

test('site pruning stops when the draft, employee ZIP or prior site assets change', async (t) => {
  const dir = directory(t, { [EMPLOYEE_ZIP]: 'new employee archive' });
  const scenarios = [
    [(draft) => { draft.draft = false; }, 'RELEASE_PUBLISHED'],
    [(draft) => { draft.tag_name = 'v1.2.4'; }, 'RELEASE_MISMATCH'],
    [(draft) => { draft.assets.find((asset) => asset.name === EMPLOYEE_ZIP).id = 901; }, 'ASSET_MISMATCH'],
    [(draft) => { draft.assets.find((asset) => asset.name === SITE_RECEIPT).id = 902; }, 'ASSET_PRUNE_FAILED'],
    [(draft) => { draft.assets.find((asset) => asset.name === SITE_RECEIPT).name = 'renamed.json'; }, 'ASSET_PRUNE_FAILED'],
  ];
  for (const [change, code] of scenarios) {
    const github = fakeGitHub({ releases: [rebuildDraft()] });
    const fetchImpl = async (url, init) => {
      const response = await github.fetchImpl(url, init);
      if (init.method === 'POST' && response.status === 201) change(github.state.releases[0]);
      return response;
    };
    await rejects(run(github, dir, { fetchImpl, pruneSitePackage: true }), code);
    assert.equal(github.of('DELETE', /\/assets\/(?:51|52|902)$/u).length, 0);
  }
});

test('each site deletion rechecks the draft and a partial prune is reported', async (t) => {
  const dir = directory(t, { [EMPLOYEE_ZIP]: 'new employee archive' });
  for (const publish of [false, true]) {
    const github = fakeGitHub({ releases: [rebuildDraft()] });
    const fetchImpl = async (url, init) => {
      if (init.method === 'DELETE' && url.endsWith('/assets/52') && !publish) return new Response(null, { status: 503 });
      const response = await github.fetchImpl(url, init);
      if (init.method === 'DELETE' && url.endsWith('/assets/51') && publish) github.state.releases[0].draft = false;
      return response;
    };
    await rejects(run(github, dir, { fetchImpl, pruneSitePackage: true }), publish ? 'RELEASE_PUBLISHED' : 'ASSET_PRUNE_FAILED');
    assert.deepEqual(github.state.releases[0].assets.filter((asset) => [SITE_ZIP, SITE_RECEIPT].includes(asset.name)).map((asset) => asset.id), [52]);
    assert.equal(github.of('DELETE', /\/assets\/52$/u).length, 0, 'the receipt must stay attached');
  }
});

test('a site pair still present in the final readback fails the rebuild', async (t) => {
  const github = fakeGitHub({ releases: [rebuildDraft()] });
  const dir = directory(t, { [EMPLOYEE_ZIP]: 'new employee archive' });
  const fetchImpl = (url, init) => init.method === 'DELETE' && url.endsWith('/assets/52')
    ? new Response(null, { status: 204 })
    : github.fetchImpl(url, init);
  await rejects(run(github, dir, { fetchImpl, pruneSitePackage: true }), 'ASSET_PRUNE_FAILED', /still attached/u);
  assert.equal(github.state.releases[0].assets.some((asset) => asset.id === 52), true);
});

test('a new draft is created for an existing tag and every file is attached and read back', async (t) => {
  const github = fakeGitHub();
  const sums = `${'a'.repeat(64)}  heluo-forge-employee-1.2.3-assets.zip\n`;
  const dir = directory(t, { 'heluo-forge-employee-1.2.3-assets.zip': 'zip-bytes-1234', SHA256SUMS: sums });
  const notes = 'source commit: 0000000000000000000000000000000000000000';
  const notesSha256 = releaseBodySha256(notes);
  const result = await run(github, dir, { notes, expectNotesSha256: notesSha256 });
  assert.deepEqual(result, {
    tag: TAG,
    releaseId: 100,
    draft: true,
    created: true,
    assets: [
      { name: 'SHA256SUMS', bytes: Buffer.byteLength(sums) },
      { name: 'heluo-forge-employee-1.2.3-assets.zip', bytes: 14 },
    ],
    notesSha256,
  });
  // The tag is looked up before the draft is created, and never written.
  assert.deepEqual(
    github.calls.slice(0, 3).map((call) => `${call.method} ${call.path}`),
    ['GET /repos/corp-example/heluo-forge/releases', 'GET /repos/corp-example/heluo-forge/git/ref/tags/v1.2.3', 'POST /repos/corp-example/heluo-forge/releases'],
  );
  const created = github.of('POST', /\/releases$/u);
  assert.equal(created.length, 1);
  assert.deepEqual(JSON.parse(created[0].body.toString('utf8')), {
    tag_name: TAG,
    name: TAG,
    body: notes,
    draft: true,
    prerelease: false,
  });
  // Assets go to the Release's upload host, as raw bytes, in name order.
  const uploaded = github.of('POST', /\/assets$/u);
  assert.deepEqual(
    uploaded.map((call) => [call.query, call.body.toString('utf8')]),
    [['?name=SHA256SUMS', sums], ['?name=heluo-forge-employee-1.2.3-assets.zip', 'zip-bytes-1234']],
  );
  assert.ok(uploaded.every((call) => call.host === 'uploads.github.test' && call.contentType === 'application/octet-stream'));
  // Every request carries the token; no request carries it anywhere else.
  assert.ok(github.calls.every((call) => call.authorization === `Bearer ${TOKEN}`));
  assert.equal(github.calls.some((call) => `${call.path}${call.query}`.includes(TOKEN) || call.body?.includes(TOKEN)), false);
});

test('assets are uploaded as buffered bodies, because a stream body carries no Content-Length', async (t) => {
  const github = fakeGitHub();
  const dir = directory(t, { 'a.zip': '01234567' });
  await run(github, dir);
  const uploaded = github.of('POST', /\/assets$/u);
  assert.equal(uploaded.length, 1);
  // The first real tag push failed with "HTTP 400 Bad Content-Length": fetch
  // sends a stream body chunked, and the upload API rejects a request whose
  // length it cannot know up front. The body must therefore be buffered.
  assert.equal(uploaded[0].streamedBody, false);
});

test('an existing draft is reused and its same-name assets are replaced', async (t) => {
  const github = fakeGitHub({
    releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [{ id: 1, name: 'a.zip', size: 3 }] }],
  });
  const dir = directory(t, { 'a.zip': '01234567', 'b.zip': 'other' });
  const result = await run(github, dir);
  assert.equal(result.created, false);
  assert.equal(result.releaseId, 7);
  assert.equal(github.of('POST', /\/releases$/u).length, 0);
  assert.equal(github.of('PATCH', /\/releases\/7$/u).length, 0);
  assert.deepEqual(github.of('DELETE', /./u).map((call) => call.path), ['/repos/corp-example/heluo-forge/releases/assets/1']);
  assert.equal(github.of('POST', /\/assets$/u).length, 2);
  assert.deepEqual(github.state.releases[0].assets.map((asset) => asset.name), ['a.zip', 'b.zip']);
});

test('reusing an existing draft with non-empty notes updates the draft Release body', async (t) => {
  const github = fakeGitHub({
    releases: [{ id: 7, tag_name: TAG, name: TAG, body: 'old notes', draft: true, upload_url: uploadUrlOf(7), assets: [] }],
  });
  const dir = directory(t, { 'a.zip': '01234567' });
  const notes = '用户可直接完成升级。\n\n### Fixed\n\n- 修复升级提示。';
  const result = await run(github, dir, { name: `${TAG} Updated`, notes, expectNotesSha256: releaseBodySha256(notes) });
  assert.equal(result.created, false);
  assert.equal(github.of('PATCH', /\/releases\/7$/u).length, 1);
  assert.equal(github.state.releases[0].name, `${TAG} Updated`);
  assert.equal(github.state.releases[0].body, notes);
  const patch = JSON.parse(github.of('PATCH', /\/releases\/7$/u)[0].body.toString('utf8'));
  assert.equal(patch.tag_name, TAG);
  assert.equal(patch.draft, true);
});

test('a Release body must match its declared digest before any GitHub write', async (t) => {
  const github = fakeGitHub();
  const dir = directory(t, { 'a.zip': '01234567' });
  await rejects(run(github, dir, { notes: 'body without a digest' }), 'BAD_ARGUMENT', /expect-notes-sha256 is required/u);
  await rejects(
    run(github, dir, { notes: 'wrong body', expectNotesSha256: releaseBodySha256('expected body') }),
    'NOTES_DIGEST_MISMATCH',
  );
  assert.deepEqual(github.calls, []);
});

test('a Release with a publication timestamp is refused before any GitHub write', async (t) => {
  const github = fakeGitHub({
    releases: [{
      id: 7, tag_name: TAG, draft: true, published_at: '2026-12-12T00:00:00Z',
      upload_url: uploadUrlOf(7), assets: [],
    }],
  });
  const dir = directory(t, { 'a.zip': '01234567' });
  await rejects(run(github, dir), 'RELEASE_PUBLISHED');
  assert.deepEqual(writes(github), []);
});

test('a draft body changed after the note update fails the readback', async (t) => {
  const github = fakeGitHub({
    releases: [{ id: 7, tag_name: TAG, name: TAG, body: 'old body', draft: true, upload_url: uploadUrlOf(7), assets: [] }],
  });
  const dir = directory(t, { 'a.zip': '01234567' });
  const notes = '用户可直接完成升级。';
  let patched = false;
  const fetchImpl = async (url, init = {}) => {
    const response = await github.fetchImpl(url, init);
    if (!patched && init.method === 'PATCH' && /\/releases\/7$/u.test(new URL(url).pathname)) {
      patched = true;
      github.state.releases[0].body = `${notes}\n\n人工追加内容`;
    }
    return response;
  };
  await rejects(
    run(github, dir, { fetchImpl, notes, expectNotesSha256: releaseBodySha256(notes) }),
    'RELEASE_NOTES_MISMATCH',
  );
});

test('the standalone plugin job attaches the guide beside the TGZ on the same draft', { skip: process.platform === 'win32' }, async (t) => {
  const workflow = readFileSync(new URL('../.github/workflows/release-bundle.yml', import.meta.url), 'utf8');
  const pluginJob = /^  attach-standalone-plugin-assets:\n([\s\S]*?)(?=^  [\w-]+:\n)/mu.exec(workflow)?.[1];
  assert.ok(pluginJob);
  const stage = /^      - name: Stage the developer integration guide\n        run: \|\n((?: {10}[^\n]+\n)+)/mu.exec(pluginJob);
  assert.ok(stage);
  assert.match(pluginJob.slice(stage.index + stage[0].length), /node scripts\/upload-draft-release\.mjs[\s\S]+--directory "\$RUNNER_TEMP\/upload"/u);

  const runnerTemp = directory(t, {});
  const uploadDir = join(runnerTemp, 'upload');
  mkdirSync(uploadDir);
  const tgzName = 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz';
  const guideName = 'heluo-forge-enterprise-plugin-guide.md';
  writeFileSync(join(uploadDir, tgzName), 'existing TGZ bytes');
  const stageResult = spawnSync('bash', ['-e', '-c', stage[1]], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, RUNNER_TEMP: runnerTemp },
  });
  assert.equal(stageResult.status, 0, stageResult.error?.message ?? stageResult.stderr);
  const guideBytes = readFileSync(join(uploadDir, guideName));
  assert.deepEqual(guideBytes, readFileSync(new URL('../deploy/clients/enterprise-plugin-quickstart.md', import.meta.url)));
  const guide = guideBytes.toString('utf8');
  assert.doesNotMatch(guide, /https?:\/\/[^\s)<>`]+\.tgz\b/iu);
  assert.equal((guide.match(/^```mermaid$/gmu) ?? []).length, 2);

  const source = { id: 42, name: EMPLOYEE_ZIP, size: 9 };
  const github = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [source, { id: 43, name: guideName, size: 3 }] }] });
  await run(github, uploadDir, { expectReleaseId: 7, expectSourceAssetId: source.id, expectSourceAssetName: source.name, pruneTarballs: true });
  assert.deepEqual(github.of('POST', /\/assets$/u).map((call) => [call.query, call.body.toString('utf8')]), [
    [`?name=${tgzName}`, 'existing TGZ bytes'],
    [`?name=${guideName}`, guide],
  ]);
  assert.deepEqual(github.of('DELETE', /./u).map((call) => call.path), [`/repos/${REPO}/releases/assets/43`]);
});

test('an upload bound to a release id refuses a different draft', async (t) => {
  const draft = (id) => ({ id, tag_name: TAG, draft: true, upload_url: uploadUrlOf(id), assets: [] });
  const dir = directory(t, { 'a.zip': '01234567' });

  // A newly created draft can be readable by ID before it appears in the collection.
  const matching = fakeGitHub({ releases: [draft(7)], faults: { lookup: 503 } });
  assert.equal((await run(matching, dir, { expectReleaseId: 7 })).releaseId, 7);
  assert.equal(matching.of('GET', /\/releases$/u).length, 0);
  assert.equal(matching.of('POST', /\/assets$/u).length, 1);

  const retagged = fakeGitHub({ releases: [{ ...draft(7), tag_name: 'v1.2.4' }] });
  await rejects(run(retagged, dir, { expectReleaseId: 7 }), 'RELEASE_MISMATCH', /the files were read from 7/u);
  assert.equal(writes(retagged).length, 0);

  // The draft the files were read from is gone and another one took its place.
  const replaced = fakeGitHub({ releases: [draft(8)] });
  await rejects(run(replaced, dir, { expectReleaseId: 7 }), 'RELEASE_MISMATCH', /has no Release any more at ID 7/u);
  assert.equal(writes(replaced).length, 0);

  // No Release at all is a mismatch too: creating a fresh draft would attach
  // files that belong to the previous one.
  const absent = fakeGitHub();
  await rejects(run(absent, dir, { expectReleaseId: 7 }), 'RELEASE_MISMATCH', /has no Release any more/u);
  assert.equal(writes(absent).length, 0);

  assert.throws(() => parseArguments(['--tag', TAG, '--directory', 'd', '--expect-release-id', 'x']), (error) => error.code === 'BAD_ARGUMENT');
  assert.equal(parseArguments(['--tag', TAG, '--directory', 'd', '--expect-release-id', '12']).expectReleaseId, 12);
});

test('an upload bound to the source asset refuses a replaced employee package', async (t) => {
  const draft = (assetId) => ({
    id: 7,
    tag_name: TAG,
    draft: true,
    upload_url: uploadUrlOf(7),
    assets: [{ id: assetId, name: 'heluo-forge-employee-assets.zip', size: 5 }],
  });
  const dir = directory(t, { 'a.zip': '01234567' });

  const same = fakeGitHub({ releases: [draft(42)] });
  assert.equal((await run(same, dir, { expectReleaseId: 7, expectSourceAssetId: 42 })).releaseId, 7);
  assert.equal(same.of('POST', /\/assets$/u).length, 1);

  // Same draft, new employee package: the extracted files belong to the old one.
  const replaced = fakeGitHub({ releases: [draft(43)] });
  await rejects(run(replaced, dir, { expectReleaseId: 7, expectSourceAssetId: 42 }), 'SOURCE_ASSET_MISMATCH', /no longer carries/u);
  assert.equal(writes(replaced).length, 0);

  assert.throws(() => parseArguments(['--tag', TAG, '--directory', 'd', '--expect-source-asset-id', '0']), (error) => error.code === 'BAD_ARGUMENT');
  assert.equal(parseArguments(['--tag', TAG, '--directory', 'd', '--expect-source-asset-id', '43']).expectSourceAssetId, 43);
});

test('a stale plugin tarball is pruned after the uploads, and only when asked', async (t) => {
  const draft = {
    id: 7,
    tag_name: TAG,
    draft: true,
    upload_url: uploadUrlOf(7),
    assets: [
      // Left by an earlier build, when an extension was still attached beside the install unit.
      { id: 11, name: 'heluo-forge-engineering-bundle-0.1.0.tgz', size: 9 },
      { id: 16, name: 'heluo-forge-plugin-skills-manager-1.2.3.tgz', size: 9 },
      { id: 12, name: 'heluo-forge-employee-assets.zip', size: 9 },
      { id: 13, name: 'heluo-forge-enterprise-v1.2.3-mac-arm64.dmg', size: 9 },
      // Someone else's tarball: not named after a package this job installs.
      { id: 15, name: 'release-tools-1.0.0.tgz', size: 9 },
      { id: 14, name: 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz', size: 9 },
    ],
  };
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  const pruned = fakeGitHub({ releases: [structuredClone(draft)] });
  await run(pruned, dir, { pruneTarballs: true });
  for (const id of [11, 16]) {
    assert.deepEqual(pruned.of('DELETE', new RegExp(`/releases/assets/${id}$`, 'u')).length, 1, `asset ${id} is removed`);
  }
  assert.deepEqual(pruned.state.releases[0].assets.map((asset) => asset.name), [
    'heluo-forge-employee-assets.zip',
    'heluo-forge-enterprise-v1.2.3-mac-arm64.dmg',
    'release-tools-1.0.0.tgz',
    'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz',
  ]);

  // Without the flag nothing is pruned: the default stays non-destructive.
  const plain = fakeGitHub({ releases: [structuredClone(draft)] });
  await run(plain, dir);
  assert.equal(plain.of('DELETE', /\/assets\/11$/u).length, 0);
  assert.equal(plain.state.releases[0].assets.length, 6);
});

test('the tarballs pruning recognises are the ones the build can name: the install unit and every extension of the registry', () => {
  // The list is read from the registry, so there is no second one to keep equal; this pins
  // that a role added to the registry is recognised, and that nothing else is claimed.
  const packages = ['@heluo/forge-enterprise-bundle', ...DESKTOP_EXTENSION_REGISTRY.map(({ package: name }) => name)];
  assert.deepEqual(packages.map((name) => managedTarballName(name, '1.2.3')), [
    'heluo-forge-enterprise-bundle-1.2.3.tgz',
    'heluo-forge-engineering-bundle-1.2.3.tgz',
    'heluo-forge-plugin-xiaoyuan-1.2.3.tgz',
    'heluo-forge-plugin-skills-manager-1.2.3.tgz',
    'heluo-forge-plugin-experts-1.2.3.tgz',
    'heluo-forge-plugin-devops-workbench-1.2.3.tgz',
    'heluo-forge-plugin-egm-1.2.3.tgz',
    'heluo-forge-plugin-ppt-report-1.2.3.tgz',
    'heluo-forge-plugin-desktop-actions-1.2.3.tgz',
    'heluo-forge-plugin-wps-1.2.3.tgz',
    'heluo-forge-plugin-meeting-1.2.3.tgz',
  ]);
  for (const packageName of packages) {
    assert.equal(MANAGED_TARBALL.test(managedTarballName(packageName, '1.2.3-corp.1')), true, packageName);
  }
  // Nothing else: another publisher's tarball, the employee package, an installer, a name that
  // only starts like one, or one reached through a directory.
  for (const name of [
    'dsh-plugin-teamflow-0.3.5.tgz', 'release-tools-1.0.0.tgz', 'heluo-forge-employee-assets.zip',
    'heluo-forge-enterprise-v1.2.3-mac-arm64.dmg', 'heluo-forge-plugin-other-1.2.3.tgz', 'heluo-forge-enterprise-1.2.3.tgz',
    'x/heluo-forge-plugin-xiaoyuan-1.2.3.tgz',
  ]) {
    assert.equal(MANAGED_TARBALL.test(name), false, name);
  }
});

test('a package swapped while the assets upload is detected and rolled back', async (t) => {
  const draft = (assets) => ({ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets });
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const github = fakeGitHub({ releases: [draft([employee])] });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  // The maintainer swaps the employee package right after the upload lands.
  let swapped = false;
  const fetchImpl = async (url, init = {}) => {
    const response = await github.fetchImpl(url, init);
    if (!swapped && (init.method ?? 'GET') === 'POST' && /\/assets$/u.test(new URL(url).pathname)) {
      swapped = true;
      const release = github.state.releases[0];
      release.assets = release.assets.filter((asset) => asset.id !== 42);
      release.assets.push({ id: 77, name: 'heluo-forge-employee-assets.zip', size: 9 });
    }
    return response;
  };

  await rejects(
    run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42, expectSourceAssetName: employee.name }),
    'SOURCE_ASSET_MISMATCH',
    /no longer carries employee package asset 42.*removed/u,
  );
  assert.deepEqual(
    github.state.releases[0].assets.map((asset) => asset.name),
    ['heluo-forge-employee-assets.zip'],
    'the assets attached by the failed run must be removed',
  );
});

test('a rollback removes the assets this run created, never a namesake', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const github = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee] }] });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  let tampered = false;
  const fetchImpl = async (url, init = {}) => {
    const response = await github.fetchImpl(url, init);
    if (!tampered && (init.method ?? 'GET') === 'POST' && /\/assets$/u.test(new URL(url).pathname)) {
      tampered = true;
      const release = github.state.releases[0];
      release.assets = release.assets.filter((asset) => asset.id !== 42);
      release.assets.push({ id: 77, name: employee.name, size: 9 });
      // Someone else's asset happens to carry the name this run uploaded under.
      release.assets.push({ id: 999, name: 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz', size: 9 });
    }
    return response;
  };

  await rejects(
    run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42, expectSourceAssetName: employee.name }),
    'SOURCE_ASSET_MISMATCH',
    /removed/u,
  );
  const remaining = github.state.releases[0].assets.map((asset) => asset.id);
  assert.equal(remaining.includes(999), true, 'a namesake this run did not create was removed');
  assert.deepEqual(remaining.sort(), [77, 999]);
});

test('a rollback that cannot remove its assets says so, and the source package is not pruned', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const stale = { id: 11, name: 'heluo-forge-engineering-bundle-0.1.0.tgz', size: 9 };
  const github = fakeGitHub({
    releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee, stale] }],
    faults: { delete: 403 },
  });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  let tampered = false;
  const fetchImpl = async (url, init = {}) => {
    const response = await github.fetchImpl(url, init);
    if (!tampered && (init.method ?? 'GET') === 'POST' && /\/assets$/u.test(new URL(url).pathname)) {
      tampered = true;
      const release = github.state.releases[0];
      release.assets = release.assets.filter((asset) => asset.id !== 42);
      release.assets.push({ id: 77, name: employee.name, size: 9 });
    }
    return response;
  };

  await rejects(
    run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42, expectSourceAssetName: employee.name, pruneTarballs: true }),
    'SOURCE_ASSET_MISMATCH',
    /could not be removed and are still attached/u,
  );
  // Pruning must wait for the source check: the stale tarball still matches the
  // package that is on the draft now.
  assert.equal(github.state.releases[0].assets.some((asset) => asset.id === 11), true, 'the stale tarball was pruned despite the drift');
});

test('a failed upload removes the assets already attached by this run', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const github = fakeGitHub({
    releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee] }],
  });
  const dir = directory(t, {
    'heluo-forge-engineering-bundle-0.1.0.tgz': 'engineering',
    'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise',
  });

  // The first upload lands, the second one fails.
  let uploads = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'POST' && /\/assets$/u.test(new URL(url).pathname)) {
      uploads += 1;
      if (uploads === 2) return new Response(JSON.stringify({ message: 'Bad Gateway' }), { status: 502 });
    }
    return github.fetchImpl(url, init);
  };

  await rejects(run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42 }), 'ASSET_UPLOAD_FAILED');
  const ids = github.state.releases[0].assets.map((asset) => asset.id);
  assert.deepEqual(ids, [42], 'an asset from the failed run was left on the draft');
});

test('a Release published while the assets upload stops the run before any pruning', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const stale = { id: 11, name: 'heluo-forge-engineering-bundle-0.1.0.tgz', size: 9 };
  const github = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee, stale] }] });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  let published = false;
  const fetchImpl = async (url, init = {}) => {
    const response = await github.fetchImpl(url, init);
    if (!published && (init.method ?? 'GET') === 'POST' && /\/assets$/u.test(new URL(url).pathname)) {
      published = true;
      github.state.releases[0].draft = false;
    }
    return response;
  };

  await rejects(
    run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42, pruneTarballs: true }),
    'RELEASE_PUBLISHED',
    /was published while the assets were attached/u,
  );
  assert.equal(github.of('DELETE', /\/releases\/assets\/11$/u).length, 0, 'a published Release was pruned');
});

test('a package swapped after the first read-back is caught by the final check', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const github = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee] }] });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  // The swap lands after the post-upload read-back has already seen a match.
  let readbacks = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\/7$/u.test(new URL(url).pathname)) {
      readbacks += 1;
      // Before the second read-back answers, the package is already gone.
      if (readbacks === 2) {
        const release = github.state.releases[0];
        release.assets = release.assets.filter((asset) => asset.id !== 42);
        release.assets.push({ id: 77, name: employee.name, size: 9 });
      }
    }
    return github.fetchImpl(url, init);
  };

  await rejects(
    run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42, expectSourceAssetName: employee.name }),
    'SOURCE_ASSET_MISMATCH',
    /removed/u,
  );
  assert.deepEqual(github.state.releases[0].assets.map((asset) => asset.name), [employee.name]);
});

test('a re-upload replaces the namesake, because GitHub keeps names unique', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const previous = { id: 55, name: 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz', size: 10 };
  const github = fakeGitHub({
    releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee, previous] }],
  });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  await run(github, dir, { expectReleaseId: 7, expectSourceAssetId: 42 });
  const names = github.state.releases[0].assets.map((asset) => asset.name).sort();
  assert.deepEqual(names, [employee.name, previous.name].sort(), 'the draft must end up with one asset per name');
  assert.equal(github.of('POST', /\/assets$/u).every((call) => call.path.endsWith('/releases/7/assets')), true);
});

test('a failed re-upload leaves the hole it made, and the run says so', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const previous = { id: 55, name: 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz', size: 10 };
  const releases = [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee, previous] }];
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  // The name has to be freed before the upload, so a failed upload cannot keep
  // the old file; the next run is what restores it.
  const failing = fakeGitHub({ releases: structuredClone(releases), faults: { upload: 502 } });
  await rejects(run(failing, dir, { expectReleaseId: 7, expectSourceAssetId: 42 }), 'ASSET_UPLOAD_FAILED');
  assert.deepEqual(failing.state.releases[0].assets.map((asset) => asset.id), [42]);

  const retry = fakeGitHub({ releases: structuredClone(releases) });
  await run(retry, dir, { expectReleaseId: 7, expectSourceAssetId: 42 });
  assert.deepEqual(retry.state.releases[0].assets.map((asset) => asset.name).sort(), [employee.name, previous.name].sort());
});

test('a failure after the Release was published deletes nothing', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const github = fakeGitHub({
    releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee] }],
  });
  const dir = directory(t, {
    'heluo-forge-engineering-bundle-0.1.0.tgz': 'engineering',
    'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise',
  });

  // The first asset lands; the Release is published while the second upload is
  // in flight, and that upload fails. The rollback must not touch a published
  // Release, so it reports what stayed instead of deleting it.
  let uploads = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'POST' && /\/assets$/u.test(new URL(url).pathname)) {
      uploads += 1;
      if (uploads === 1) return github.fetchImpl(url, init);
      github.state.releases[0].draft = false;
      return new Response(JSON.stringify({ message: 'Bad Gateway' }), { status: 502 });
    }
    return github.fetchImpl(url, init);
  };

  await rejects(run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42 }), 'ASSET_UPLOAD_FAILED', /still attached/u);
  assert.equal(github.of('DELETE', /\/releases\/assets\/\d+$/u).length, 0, 'a published Release was rolled back');
  assert.equal(github.state.releases[0].assets.some((asset) => asset.name === 'heluo-forge-engineering-bundle-0.1.0.tgz'), true);

  // Published before the next upload even starts: the run stops without one.
  const early = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee] }] });
  let posted = 0;
  const earlyFetch = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'POST' && /\/assets$/u.test(new URL(url).pathname)) {
      posted += 1;
      if (posted === 1) {
        const response = await early.fetchImpl(url, init);
        early.state.releases[0].draft = false;
        return response;
      }
    }
    return early.fetchImpl(url, init);
  };
  await rejects(run(early, dir, { fetchImpl: earlyFetch, expectReleaseId: 7, expectSourceAssetId: 42 }), 'RELEASE_PUBLISHED', /was published between uploads/u);
  assert.equal(posted, 1, 'an asset was uploaded after the Release was published');
});

test('a replaced asset of the same name and size fails the final check', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const github = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee] }] });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  // After the read-back confirms the source, someone swaps the tarball for one
  // of the same name and size but other bytes.
  let readbacks = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\/7$/u.test(new URL(url).pathname)) {
      readbacks += 1;
      if (readbacks === 2) {
        const release = github.state.releases[0];
        const ours = release.assets.find((asset) => asset.name.endsWith('.tgz'));
        release.assets = release.assets.filter((asset) => asset !== ours).concat({ ...ours, id: 900 });
      }
    }
    return github.fetchImpl(url, init);
  };

  await rejects(run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42 }), 'ASSET_MISMATCH', /this run uploaded/u);
});

test('the old tarball is pruned only after the new one is verified on the Release', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const stale = { id: 11, name: 'heluo-forge-engineering-bundle-0.1.0.tgz', size: 9 };
  const github = fakeGitHub({
    releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee, stale] }],
    // The upload answers 201 but lands short: the new asset does not match.
    faults: { resize: -3 },
  });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  await rejects(run(github, dir, { expectReleaseId: 7, expectSourceAssetId: 42, pruneTarballs: true }), 'ASSET_MISMATCH', /were removed/u);
  assert.equal(github.of('DELETE', /\/releases\/assets\/11$/u).length, 0, 'the old tarball was pruned before the new one was verified');
  // The asset that did not match is not left behind either; the stale one stays,
  // because pruning is what would have removed it and pruning never ran.
  const names = github.state.releases[0].assets.map((asset) => asset.name);
  assert.equal(names.includes('heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz'), false);
  assert.equal(names.includes('heluo-forge-engineering-bundle-0.1.0.tgz'), true);
});

test('a package swapped between two uploads stops the next one', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const github = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee] }] });
  const dir = directory(t, {
    'heluo-forge-engineering-bundle-0.1.0.tgz': 'engineering',
    'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise',
  });

  let uploads = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'POST' && /\/assets$/u.test(new URL(url).pathname)) {
      uploads += 1;
      const response = await github.fetchImpl(url, init);
      const release = github.state.releases[0];
      release.assets = release.assets.filter((asset) => asset.id !== 42);
      release.assets.push({ id: 77, name: employee.name, size: 9 });
      return response;
    }
    return github.fetchImpl(url, init);
  };

  await rejects(
    run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42, expectSourceAssetName: employee.name }),
    'SOURCE_ASSET_MISMATCH',
    /asset\(s\) were not attached/u,
  );
  assert.equal(uploads, 1, 'the second asset was attached beside the new package');
});

test('an unbound upload keeps what it already attached when a later file fails', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const github = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee] }] });
  const dir = directory(t, {
    'heluo-forge-engineering-bundle-0.1.0.tgz': 'engineering',
    'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise',
  });

  let uploads = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'POST' && /\/assets$/u.test(new URL(url).pathname)) {
      uploads += 1;
      if (uploads === 2) return new Response(JSON.stringify({ message: 'Bad Gateway' }), { status: 502 });
    }
    return github.fetchImpl(url, init);
  };

  // No source binding: this is not the plugin job, so the file that did land is
  // reported rather than removed.
  await rejects(run(github, dir, { fetchImpl, expectReleaseId: 7 }), 'ASSET_UPLOAD_FAILED', /are still attached/u);
  assert.equal(github.of('DELETE', /\/releases\/assets\/\d+$/u).length, 0);
  assert.equal(github.state.releases[0].assets.filter((asset) => asset.name.endsWith('.tgz')).length, 1);
});

test('pruning works from the fresh snapshot when a stale tarball disappears', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const stale = { id: 11, name: 'heluo-forge-engineering-bundle-0.1.0.tgz', size: 9 };
  const github = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee, stale] }] });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  // Someone removed the stale tarball while this run was uploading: the id from
  // the pre-upload snapshot is gone, and deleting it again would 404.
  let removed = false;
  const fetchImpl = async (url, init = {}) => {
    const response = await github.fetchImpl(url, init);
    if (!removed && (init.method ?? 'GET') === 'POST' && /\/assets$/u.test(new URL(url).pathname)) {
      removed = true;
      github.state.releases[0].assets = github.state.releases[0].assets.filter((asset) => asset.id !== 11);
    }
    return response;
  };

  const receipt = await run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42, pruneTarballs: true });
  assert.equal(receipt.releaseId, 7);
  assert.deepEqual(github.state.releases[0].assets.map((asset) => asset.name).sort(), [
    'heluo-forge-employee-assets.zip',
    'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz',
  ]);
});

test('a package swapped between two prunings leaves the rest in place', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const staleOne = { id: 11, name: 'heluo-forge-engineering-bundle-0.1.0.tgz', size: 9 };
  const staleTwo = { id: 12, name: 'heluo-forge-engineering-bundle-0.0.9.tgz', size: 9 };
  const github = fakeGitHub({
    releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee, staleOne, staleTwo] }],
  });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  // The first removal frees the name; then the employee package is replaced.
  let deletes = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'DELETE') {
      deletes += 1;
      const response = await github.fetchImpl(url, init);
      if (deletes === 1) {
        const release = github.state.releases[0];
        release.assets = release.assets.filter((asset) => asset.id !== 42).concat({ id: 77, name: employee.name, size: 9 });
      }
      return response;
    }
    return github.fetchImpl(url, init);
  };

  await rejects(
    run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42, expectSourceAssetName: employee.name, pruneTarballs: true }),
    'SOURCE_ASSET_MISMATCH',
    /were left in place/u,
  );
  assert.equal(github.state.releases[0].assets.some((asset) => asset.id === 12), true, 'pruning continued past the swap');
});

test('a Release published before the final check ends the run without a rollback', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const github = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee] }] });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  let readbacks = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\/7$/u.test(new URL(url).pathname)
      && github.of('POST', /\/assets$/u).length > 0) {
      readbacks += 1;
      if (readbacks === 2) github.state.releases[0].draft = false;
    }
    return github.fetchImpl(url, init);
  };

  await rejects(run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42 }), 'RELEASE_PUBLISHED', /before the run finished/u);
  assert.equal(github.of('DELETE', /\/releases\/assets\/\d+$/u).length, 0, 'a published Release was rolled back');
});

test('a rollback survives a transport failure on one of its deletes', async (t) => {
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };
  const github = fakeGitHub({ releases: [{ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets: [employee] }] });
  const dir = directory(t, { 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz': 'enterprise' });

  let readbacks = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'DELETE') throw new TypeError('fetch failed: ECONNRESET');
    if ((init.method ?? 'GET') === 'GET' && /\/releases\/7$/u.test(new URL(url).pathname)) {
      readbacks += 1;
      if (readbacks === 2) {
        const release = github.state.releases[0];
        release.assets = release.assets.filter((asset) => asset.id !== 42);
        release.assets.push({ id: 77, name: employee.name, size: 9 });
      }
    }
    return github.fetchImpl(url, init);
  };

  // The rollback reports what it could not remove instead of dying on it.
  await rejects(
    run(github, dir, { fetchImpl, expectReleaseId: 7, expectSourceAssetId: 42 }),
    'SOURCE_ASSET_MISMATCH',
    /could not be removed and are still attached/u,
  );
});

test('the source asset is bound by name as well as by id', async (t) => {
  const draft = (assets) => ({ id: 7, tag_name: TAG, draft: true, upload_url: uploadUrlOf(7), assets });
  const dir = directory(t, { 'a.zip': '01234567' });
  const employee = { id: 42, name: 'heluo-forge-employee-assets.zip', size: 9 };

  const same = fakeGitHub({ releases: [draft([employee])] });
  await run(same, dir, { expectReleaseId: 7, expectSourceAssetId: 42, expectSourceAssetName: employee.name });
  assert.equal(same.of('POST', /\/assets$/u).length, 1);

  // The old asset was renamed and a new package took the name: the id is still
  // on the draft, but the name no longer points at it.
  const renamed = fakeGitHub({
    releases: [draft([{ ...employee, id: 42, name: 'old-employee.zip' }, { ...employee, id: 99 }])],
  });
  await rejects(
    run(renamed, dir, { expectReleaseId: 7, expectSourceAssetId: 42, expectSourceAssetName: employee.name }),
    'SOURCE_ASSET_MISMATCH',
    /the employee package was replaced/u,
  );
  assert.equal(writes(renamed).length, 0);
});

test('a published Release is refused and nothing is uploaded or deleted', async (t) => {
  const github = fakeGitHub({
    releases: [{ id: 9, tag_name: TAG, draft: false, upload_url: uploadUrlOf(9), assets: [{ id: 3, name: 'a.zip', size: 3 }] }],
  });
  await rejects(run(github, directory(t, { 'a.zip': '01234567' })), 'RELEASE_PUBLISHED', /already published/);
  assert.equal(writes(github).length, 0);
});

test('a missing tag is reported and never created', async (t) => {
  const github = fakeGitHub({ tags: [] });
  await rejects(run(github, directory(t, { 'a.zip': '01234567' })), 'TAG_MISSING', /never creates a tag/);
  assert.equal(writes(github).length, 0);
});

test('assets that are dropped, renamed or resized after the upload fail the run', async (t) => {
  const dir = directory(t, { 'a.zip': '01234567' });
  for (const [faults, pattern] of [
    [{ drop: true }, /a\.zip: not attached after upload/],
    [{ rename: (name) => `renamed-${name}` }, /a\.zip: not attached after upload/],
    [{ resize: -1 }, /a\.zip: 7 bytes on the Release, 8 bytes uploaded/],
  ]) {
    await rejects(run(fakeGitHub({ faults }), dir), 'ASSET_MISMATCH', pattern);
  }
});

test('a missing token fails before any request', async (t) => {
  const dir = directory(t, { 'a.zip': '01234567' });
  for (const token of [undefined, '', '   ']) {
    const github = fakeGitHub();
    await rejects(run(github, dir, { token }), 'TOKEN_MISSING');
    assert.equal(github.calls.length, 0);
  }
});

test('an empty, nested, unsafely named or unreadable directory is refused before any request', async (t) => {
  const github = fakeGitHub();
  const empty = directory(t, {});
  const nested = directory(t, { 'a.zip': '01234567' });
  mkdirSync(join(nested, 'sub'));
  writeFileSync(join(nested, 'sub', 'x.zip'), 'x');
  const unsafe = directory(t, { 'a b.zip': '01234567' });
  await rejects(run(github, empty), 'DIRECTORY_EMPTY');
  await rejects(run(github, nested), 'DIRECTORY_NESTED', /sub\//);
  await rejects(run(github, unsafe), 'ASSET_NAME_INVALID');
  await rejects(run(github, join(empty, 'missing')), 'DIRECTORY_INVALID');
  assert.equal(github.calls.length, 0);
  assert.deepEqual(listAssets(directory(t, { 'b.zip': '12', 'a.zip': '1', 'A-1_2.3.zip': '123' })).map((asset) => asset.name), [
    'A-1_2.3.zip',
    'a.zip',
    'b.zip',
  ]);
});

test('a failed creation fails the run without uploading; losing a creation race adopts the other draft', async (t) => {
  const dir = directory(t, { 'a.zip': '01234567' });
  const failing = fakeGitHub({ faults: { create: 500 } });
  await rejects(run(failing, dir), 'RELEASE_CREATE_FAILED', /HTTP 500/);
  assert.equal(failing.of('POST', /\/assets$/u).length, 0);

  const raced = fakeGitHub({
    faults: { create: 422, racedDraft: { id: 55, tag_name: TAG, draft: true, upload_url: uploadUrlOf(55) } },
  });
  const result = await run(raced, dir);
  assert.equal(result.created, false);
  assert.equal(result.releaseId, 55);
  assert.deepEqual(raced.state.releases[0].assets.map((asset) => asset.name), ['a.zip']);
});

test('failed requests are reported by class', async (t) => {
  const dir = directory(t, { 'a.zip': '01234567' });
  await rejects(run(fakeGitHub({ faults: { lookup: 403 } }), dir), 'RELEASE_LOOKUP_FAILED', /HTTP 403/);
  await rejects(run(fakeGitHub({ faults: { create: 401 } }), dir), 'RELEASE_CREATE_FAILED', /HTTP 401/);
  await rejects(run(fakeGitHub({ faults: { upload: 502 } }), dir), 'ASSET_UPLOAD_FAILED', /uploading a\.zip: HTTP 502/);

  const offline = fakeGitHub();
  offline.fetchImpl = async () => {
    const error = new Error('connect ECONNREFUSED 127.0.0.1:443');
    error.cause = { code: 'ECONNREFUSED' };
    throw error;
  };
  await rejects(run(offline, dir), 'GITHUB_UNREACHABLE', /GET \/repos\/corp-example\/heluo-forge\/releases failed before a response arrived \(ECONNREFUSED\)/);
});

test('the token stays out of arguments, errors and the receipt', async (t) => {
  const dir = directory(t, { 'a.zip': '01234567' });
  // Not an argument: the flag is refused by name and its value is not repeated.
  assert.throws(
    () => parseArguments(['--tag', TAG, '--directory', 'd', '--token', TOKEN]),
    (error) => error.code === 'BAD_ARGUMENT' && error.message === 'unknown argument --token',
  );
  // Not in a network failure, even when the lower layer's text carries it.
  const leaky = fakeGitHub();
  leaky.fetchImpl = async () => {
    const error = new Error(`request failed for Bearer ${TOKEN}`);
    error.cause = { code: 'ECONNRESET' };
    throw error;
  };
  await rejects(run(leaky, dir), 'GITHUB_UNREACHABLE', (message) => !message.includes(TOKEN) && message.includes('ECONNRESET'));
  // Not in an HTTP failure, even when the response body echoes it.
  const echoing = fakeGitHub({ faults: { create: 401, createMessage: `Bad credentials: ${TOKEN}` } });
  await rejects(run(echoing, dir), 'RELEASE_CREATE_FAILED', (message) => !message.includes(TOKEN) && message.includes('[redacted]'));
  // Not in the receipt.
  const result = await run(fakeGitHub(), dir);
  assert.equal(JSON.stringify(result).includes(TOKEN), false);
});

test('CLI reads the token from GH_TOKEN only', async (t) => {
  const dir = directory(t, { 'a.zip': '01234567' });
  const env = { ...process.env, GH_TOKEN: '', GITHUB_REPOSITORY: '' };
  const refused = spawnSync(process.execPath, [SCRIPT, '--tag', TAG, '--directory', dir, '--repo', REPO, '--token', TOKEN], { encoding: 'utf8', env });
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr, 'BAD_ARGUMENT: unknown argument --token\n');
  const missing = spawnSync(process.execPath, [SCRIPT, '--tag', TAG, '--directory', dir, '--repo', REPO], { encoding: 'utf8', env });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^TOKEN_MISSING: GH_TOKEN is not set/);
  assert.equal(missing.stdout, '');
});
