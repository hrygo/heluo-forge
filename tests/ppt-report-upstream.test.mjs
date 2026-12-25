import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  DEFAULT_GITHUB_API,
  PPT_REPORT_UPSTREAM_ERROR_CODES,
  PptReportUpstreamError,
  downloadAndStagePptReportArchive,
  downloadGithubReleaseAsset,
  extractAndStagePptReportArchive,
  parsePptReportArchivePointer,
  parsePptReportRepository,
} from '../scripts/lib/ppt-report-upstream.mjs';
import {
  FONTTOOLS_PATH,
  FONTTOOLS_VERSION,
  SOURCE_SCHEMA,
  validateAndLoadPptReportSnapshot,
} from '../packages/forge-plugin-ppt-report/src/snapshot.mjs';
import { writeZip } from './fixtures/zip-writer.mjs';
import {
  TOOL_ROOT,
  temp,
  writeSyntheticPptReportArchive,
} from './support/employee-package-fixture.mjs';

const FONTTOOLS_DIR = join(TOOL_ROOT, 'packages', 'forge-plugin-ppt-report', 'third_party', 'fontTools');
const FETCH_SCRIPT = fileURLToPath(new URL('../scripts/fetch-ppt-report-upstream.mjs', import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const codes = PPT_REPORT_UPSTREAM_ERROR_CODES;

const pointerFor = (bytes, overrides = {}) => ({
  assetId: '424242',
  sha256: sha256(bytes),
  version: '24.1.1',
  ...overrides,
});

const isUpstreamError = (code) => (error) => {
  assert.equal(error instanceof PptReportUpstreamError, true, error?.message);
  assert.equal(error.code, code, error?.message);
  return true;
};

function entriesFrom(originals, { topLevel = 'sample-skill', mutate } = {}) {
  const files = new Map(originals);
  mutate?.(files);
  const entries = topLevel === '' ? [] : [{ path: topLevel, directory: true }];
  for (const [rel, content] of files) {
    entries.push({ path: topLevel === '' ? rel : `${topLevel}/${rel}`, content });
  }
  return entries;
}

function archiveOf(entries, options) {
  const bytes = writeZip(entries, options);
  return { bytes, sha256: sha256(bytes) };
}

test('parsePptReportArchivePointer accepts only the three exact, well-typed fields', () => {
  const valid = { assetId: '123456789', sha256: 'a'.repeat(64), version: '24.1.1' };
  const parsed = parsePptReportArchivePointer(valid);
  assert.deepEqual(parsed, valid);
  assert.equal(Object.isFrozen(parsed), true);
  assert.notEqual(parsed, valid);

  for (const bad of [null, [], {}, '123', 123]) {
    assert.throws(() => parsePptReportArchivePointer(bad), isUpstreamError(codes.POINTER_INVALID));
  }
  for (const [mutate, field] of [
    [(value) => { value.extra = 'x'; }, 'assetId'],
    [(value) => { delete value.sha256; }, 'assetId'],
    [(value) => { value.assetId = 123456789; }, 'assetId'],
    [(value) => { value.assetId = '0'; }, 'assetId'],
    [(value) => { value.assetId = '0123'; }, 'assetId'],
    [(value) => { value.assetId = 'sentinel-asset-id'; }, 'assetId'],
    [(value) => { value.sha256 = 'A'.repeat(64); }, 'sha256'],
    [(value) => { value.sha256 = 'a'.repeat(63); }, 'sha256'],
    [(value) => { value.sha256 = 'g'.repeat(64); }, 'sha256'],
    [(value) => { value.version = 'v24.1.1'; }, 'version'],
    [(value) => { value.version = '24.1'; }, 'version'],
    [(value) => { value.version = '24.1.1.1'; }, 'version'],
    [(value) => { value.version = ' 24.1.1'; }, 'version'],
  ]) {
    const value = structuredClone(valid);
    mutate(value);
    assert.throws(
      () => parsePptReportArchivePointer(value),
      (error) => error instanceof PptReportUpstreamError
        && error.code === codes.POINTER_INVALID
        && error.details?.field === field
        && error.message.includes('sentinel') === false,
      JSON.stringify(value),
    );
  }
});

test('parsePptReportRepository accepts only owner/name repository coordinates', () => {
  assert.equal(parsePptReportRepository('corp/private-assets'), 'corp/private-assets');
  for (const bad of [null, undefined, '', 'corp', 'corp/', '/assets', 'corp/assets/extra', 'corp/..', '../assets', 'corp /assets', 'corp/assets\n', 42]) {
    assert.throws(() => parsePptReportRepository(bad), isUpstreamError(codes.POINTER_INVALID), String(bad));
  }
});

test('downloadGithubReleaseAsset reads a private asset through the binary media API', async () => {
  const call = [];
  const archiveBytes = Buffer.from('synthetic-release-asset-bytes');
  const received = await downloadGithubReleaseAsset({
    assetId: '77',
    repository: 'corp/heluo',
    token: 'synthetic-bearer-token-9c2e',
    apiBase: 'https://api.github.example/',
    fetchImpl: async (url, init) => {
      call.push({ url, init });
      if (call.length === 1) return new Response('', { status: 404 });
      return new Response(archiveBytes, { status: 200 });
    },
  });
  assert.deepEqual(received, archiveBytes);
  assert.equal(DEFAULT_GITHUB_API, 'https://api.github.com');
  assert.equal(call.length, 2);
  assert.equal(call[0].url, 'https://api.github.example/repos/corp/heluo/releases/assets/77');
  assert.equal(call[0].init.headers.authorization, undefined);
  assert.equal(call[0].init.redirect, 'manual');
  assert.equal(call[1].url, 'https://api.github.example/repos/corp/heluo/releases/assets/77');
  assert.equal(call[0].url.includes('synthetic-bearer-token-9c2e'), false);
  assert.equal(call[1].init.headers.accept, 'application/octet-stream');
  assert.equal(call[1].init.headers.authorization, 'Bearer synthetic-bearer-token-9c2e');
  assert.equal(call[1].init.headers['x-github-api-version'], '2022-11-28');
  assert.equal(call[1].init.redirect, 'follow');
});

test('downloadGithubReleaseAsset refuses publicly reachable assets and unconfirmed privacy before the authenticated request', async () => {
  const token = 'synthetic-bearer-token-9c2e';
  const cases = [
    [async () => new Response('{}', { status: 200 }), /publicly reachable/u],
    [async () => Response.redirect('https://objects.githubusercontent.example/asset', 302), /publicly reachable/u],
    [async () => new Response('rate limited', { status: 403 }), /privacy could not be confirmed.*HTTP 403/u],
    [async () => { throw new Error(`network failure carrying ${token}`); }, /privacy could not be confirmed/u],
  ];
  for (const [fetchImpl, message] of cases) {
    let calls = 0;
    await assert.rejects(
      () => downloadGithubReleaseAsset({
        assetId: '77',
        repository: 'corp/heluo',
        token,
        fetchImpl: async (...args) => {
          calls += 1;
          return fetchImpl(...args);
        },
      }),
      (error) => {
        assert.equal(error instanceof PptReportUpstreamError, true);
        assert.equal(error.code, codes.DOWNLOAD_FAILED);
        assert.match(error.message, message);
        assert.equal(error.message.includes(token), false);
        return true;
      },
    );
    assert.equal(calls, 1, 'the authenticated download must not run after the privacy probe refuses');
  }
});

test('download refusals never echo the token or a response body', async () => {
  const token = 'synthetic-bearer-token-9c2e';
  const bodySentinel = 'synthetic-response-body-4f7a';
  for (const response of [new Response(bodySentinel, { status: 403 }), new Response(bodySentinel, { status: 404 })]) {
    await assert.rejects(
      () => downloadGithubReleaseAsset({
        assetId: '5', repository: 'corp/heluo', token, fetchImpl: async () => response,
        requirePrivate: false,
      }),
      (error) => {
        assert.equal(error instanceof PptReportUpstreamError, true);
        assert.equal(error.code, codes.DOWNLOAD_FAILED);
        assert.match(error.message, /HTTP (?:403|404)/u);
        assert.equal(error.message.includes(token), false);
        assert.equal(error.message.includes(bodySentinel), false);
        return true;
      },
    );
  }
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '5', repository: 'corp/heluo', token,
      requirePrivate: false,
      fetchImpl: async () => { throw new Error(`network failure carrying ${token}`); },
    }),
    (error) => error.code === codes.DOWNLOAD_FAILED && error.message.includes(token) === false,
  );
  await assert.rejects(
    () => downloadGithubReleaseAsset({ assetId: '5', repository: 'corp/heluo', fetchImpl: async () => new Response('x'), requirePrivate: false }),
    (error) => error.code === codes.DOWNLOAD_FAILED && /GitHub token is unavailable/u.test(error.message),
  );
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '5', repository: 'not a repository', token, fetchImpl: async () => new Response('x'),
      requirePrivate: false,
    }),
    (error) => error.code === codes.DOWNLOAD_FAILED && /release asset repository/u.test(error.message),
  );
});

test('download enforces the archive budget for declared length, streamed bytes and empty bodies', async () => {
  const bytes = Buffer.alloc(64, 1);
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '9', repository: 'corp/heluo', token: 't', maxBytes: 16,
      requirePrivate: false,
      fetchImpl: async () => new Response(bytes, { status: 200 }),
    }),
    (error) => error.code === codes.ARCHIVE_INVALID && /budget/u.test(error.message),
  );
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '9', repository: 'corp/heluo', token: 't', maxBytes: 16,
      requirePrivate: false,
      fetchImpl: async () => new Response(bytes, { status: 200, headers: { 'content-length': '64' } }),
    }),
    (error) => error.code === codes.ARCHIVE_INVALID && /budget/u.test(error.message),
  );
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '9', repository: 'corp/heluo', token: 't', maxBytes: 16,
      requirePrivate: false,
      fetchImpl: async () => new Response(new Uint8Array(0), { status: 200 }),
    }),
    (error) => error.code === codes.ARCHIVE_INVALID && /empty/u.test(error.message),
  );
});

test('extractAndStagePptReportArchive verifies the digest, keeps every upstream file verbatim, injects fontTools and records provenance', async (t) => {
  const archive = writeSyntheticPptReportArchive(t);
  const work = temp(t, 'forge-ppt-report-stage-');
  const destination = join(work, 'upstream');
  const pointer = pointerFor(archive.bytes, { assetId: archive.assetId, version: archive.version });
  const urls = [];

  const provenance = await downloadAndStagePptReportArchive({
    pointer,
    destination,
    fontToolsDir: FONTTOOLS_DIR,
    repository: 'corp/heluo',
    token: 'synthetic-token',
    apiBase: 'https://api.github.example',
    requirePrivate: false,
    fetchImpl: async (url) => {
      urls.push(url);
      return new Response(archive.bytes, { status: 200 });
    },
  });

  assert.deepEqual(urls, ['https://api.github.example/repos/corp/heluo/releases/assets/424242']);
  assert.equal(provenance.schema, SOURCE_SCHEMA);
  assert.equal(provenance.source, 'github-release-asset');
  assert.equal(provenance.assetId, '424242');
  assert.equal(provenance.version, '24.1.1');
  assert.equal(provenance.archiveSha256, archive.sha256);
  assert.equal(provenance.archiveBytes, archive.bytes.length);
  assert.equal(provenance.skillName, 'sample-report');
  assert.match(provenance.bundleSha256, /^[0-9a-f]{64}$/u);
  assert.ok(provenance.bundledFiles > archive.originals.size);
  assert.ok(provenance.bundledBytes > 0);
  assert.deepEqual(provenance.fontTools, { version: FONTTOOLS_VERSION, license: 'MIT', path: FONTTOOLS_PATH });
  assert.equal(provenance.adaptations.length, 1);
  assert.ok(provenance.adaptations[0].includes('fontTools'));
  assert.ok(provenance.adaptations[0].includes('逐字节保留'));

  // Every upstream file survives without a byte changed; only fontTools is added.
  for (const [rel, expected] of archive.originals) {
    assert.deepEqual(readFileSync(join(destination, ...rel.split('/'))), expected, rel);
  }
  assert.equal(existsSync(join(destination, 'tests', 'fixtures', 'components.json')), true);
  assert.equal(existsSync(join(destination, 'fixtures')), false);
  assert.equal(
    readFileSync(join(destination, 'tests', 'fixtures', 'opaque.bin'), 'utf8'),
    'tests/fixtures/unchanged\n',
    'binary and textual payloads stay in their original paths',
  );
  // The vendored runtime is injected and passes snapshot admission.
  assert.equal(existsSync(join(destination, 'scripts', 'fontTools', '__init__.py')), true);
  assert.equal(existsSync(join(destination, 'scripts', 'fontTools', 'LICENSE')), true);
  const sourcePath = join(work, 'source.json');
  writeFileSync(sourcePath, `${JSON.stringify(provenance)}\n`);
  const loaded = validateAndLoadPptReportSnapshot(destination, { sourceManifestPath: sourcePath });
  assert.equal(loaded.skill.name, 'sample-report');
  assert.equal(loaded.version, '24.1.1');
  assert.equal(loaded.source.bundleSha256, provenance.bundleSha256);
});

test('extractAndStagePptReportArchive accepts a flat archive with SKILL.md at its root', (t) => {
  const archive = writeSyntheticPptReportArchive(t);
  const entries = entriesFrom(archive.originals, { topLevel: '' });
  const bytes = writeZip(entries);
  const destination = join(temp(t, 'forge-ppt-report-flat-'), 'upstream');
  const provenance = extractAndStagePptReportArchive({
    archiveBytes: bytes,
    destination,
    pointer: pointerFor(bytes),
    fontToolsDir: FONTTOOLS_DIR,
  });
  assert.equal(provenance.skillName, 'sample-report');
  assert.equal(existsSync(join(destination, 'tests', 'fixtures', 'components.json')), true);
});

test('extractAndStagePptReportArchive fails closed on digest, version, destination, vendor and snapshot problems', (t) => {
  const archive = writeSyntheticPptReportArchive(t);

  const wrongDigestDir = join(temp(t, 'forge-ppt-report-digest-'), 'upstream');
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: archive.bytes,
      destination: wrongDigestDir,
      pointer: pointerFor(archive.bytes, { sha256: '0'.repeat(64) }),
      fontToolsDir: FONTTOOLS_DIR,
    }),
    isUpstreamError(codes.ARCHIVE_INVALID),
  );
  assert.equal(existsSync(wrongDigestDir), false);

  const wrongVersionDir = join(temp(t, 'forge-ppt-report-version-'), 'upstream');
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: archive.bytes,
      destination: wrongVersionDir,
      pointer: pointerFor(archive.bytes, { version: '99.0.0' }),
      fontToolsDir: FONTTOOLS_DIR,
    }),
    isUpstreamError(codes.VALIDATION_FAILED),
  );
  assert.equal(existsSync(wrongVersionDir), false);

  const occupiedDir = temp(t, 'forge-ppt-report-occupied-');
  const occupied = join(occupiedDir, 'upstream');
  mkdirSync(occupied);
  writeFileSync(join(occupied, 'keep.txt'), 'existing');
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: archive.bytes,
      destination: occupied,
      pointer: pointerFor(archive.bytes),
      fontToolsDir: FONTTOOLS_DIR,
    }),
    isUpstreamError(codes.VALIDATION_FAILED),
  );
  assert.equal(readFileSync(join(occupied, 'keep.txt'), 'utf8'), 'existing');
  assert.deepEqual(readdirSync(occupied), ['keep.txt']);

  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: archive.bytes,
      destination: join(temp(t, 'forge-ppt-report-no-fonttools-'), 'upstream'),
      pointer: pointerFor(archive.bytes),
      fontToolsDir: join(temp(t, 'forge-ppt-report-absent-'), 'fontTools'),
    }),
    isUpstreamError(codes.VALIDATION_FAILED),
  );

  const vendorConflict = archiveOf(entriesFrom(archive.originals, {
    mutate: (files) => { files.set('scripts/fontTools/conflict.py', Buffer.from('conflict\n')); },
  }));
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: vendorConflict.bytes,
      destination: join(temp(t, 'forge-ppt-report-conflict-'), 'upstream'),
      pointer: pointerFor(vendorConflict.bytes),
      fontToolsDir: FONTTOOLS_DIR,
    }),
    (error) => error.code === codes.ARCHIVE_INVALID && /scripts\/fontTools/u.test(error.message),
  );

  const brokenDir = temp(t, 'forge-ppt-report-broken-');
  const broken = archiveOf(entriesFrom(archive.originals, {
    mutate: (files) => { files.delete('tests/fixtures/compatibility.json'); },
  }));
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: broken.bytes,
      destination: join(brokenDir, 'upstream'),
      pointer: pointerFor(broken.bytes),
      fontToolsDir: FONTTOOLS_DIR,
    }),
    (error) => error.code === codes.VALIDATION_FAILED && error.details?.snapshotCode === 'PPT_REPORT_SNAPSHOT_INVALID',
  );
  assert.deepEqual(readdirSync(brokenDir), [], 'a failed validation leaves no staging directory or snapshot');
});

test('extractAndStagePptReportArchive rejects unsafe, encrypted, ZIP64, duplicate and non-unique archives', (t) => {
  const archive = writeSyntheticPptReportArchive(t);
  const destination = (t) => join(temp(t, 'forge-ppt-report-unsafe-'), 'upstream');
  const attempt = (bytes) => extractAndStagePptReportArchive({
    archiveBytes: bytes,
    destination: destination(t),
    pointer: pointerFor(bytes),
    fontToolsDir: FONTTOOLS_DIR,
  });

  const base = entriesFrom(archive.originals);
  const otherTests = archiveOf(entriesFrom(archive.originals, {
    mutate: (files) => { files.set('tests/unit.txt', Buffer.from('not a runtime fixture\n')); },
  }));
  assert.throws(() => attempt(otherTests.bytes), isUpstreamError(codes.ARCHIVE_INVALID));
  const testSource = archiveOf(entriesFrom(archive.originals, {
    mutate: (files) => { files.set('tests/fixtures/unit.test.js', Buffer.from('export default 1;\n')); },
  }));
  assert.throws(() => attempt(testSource.bytes), isUpstreamError(codes.ARCHIVE_INVALID));
  assert.throws(() => attempt(writeZip([...base, { path: '../escape.txt', content: 'x' }])), isUpstreamError(codes.ARCHIVE_INVALID));
  assert.throws(() => attempt(writeZip([...base, { path: '/absolute.txt', content: 'x' }])), isUpstreamError(codes.ARCHIVE_INVALID));
  assert.throws(() => attempt(writeZip([...base, { path: 'sample-skill/SKILL.md', content: 'duplicate' }])), isUpstreamError(codes.ARCHIVE_INVALID));
  assert.throws(() => attempt(writeZip([...base, { path: 'sample-skill/link', content: 'skill', mode: 0o120777 }])), isUpstreamError(codes.ARCHIVE_INVALID));
  assert.throws(() => attempt(writeZip(base, { flags: 0x01 })), isUpstreamError(codes.ARCHIVE_INVALID));
  const zip64 = Buffer.from(writeZip(base));
  const eocd = zip64.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.notEqual(eocd, -1);
  zip64.writeUInt16LE(0xffff, eocd + 10);
  assert.throws(() => attempt(zip64), isUpstreamError(codes.ARCHIVE_INVALID));
  assert.throws(() => attempt(writeZip([])), isUpstreamError(codes.ARCHIVE_INVALID));
  assert.throws(
    () => attempt(writeZip([
      { path: 'alpha/one.txt', content: 'one' },
      { path: 'beta/two.txt', content: 'two' },
    ])),
    isUpstreamError(codes.ARCHIVE_INVALID),
  );
  assert.throws(() => attempt(Buffer.from('not a zip archive')), isUpstreamError(codes.ARCHIVE_INVALID));
});

test('extractAndStagePptReportArchive refuses symlinked or non-regular vendored fontTools sources', (t) => {
  if (process.platform === 'win32') return;
  const archive = writeSyntheticPptReportArchive(t);
  const vendor = temp(t, 'forge-ppt-report-vendor-');
  mkdirSync(join(vendor, 'fontTools'), { recursive: true });
  writeFileSync(join(vendor, 'fontTools', '__init__.py'), 'version = __version__ = "4.66.1"\n');
  writeFileSync(join(vendor, 'fontTools', 'LICENSE'), 'MIT License\nJust van Rossum\n');
  symlinkSync(join(vendor, 'fontTools', 'LICENSE'), join(vendor, 'fontTools', 'link.py'));
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: archive.bytes,
      destination: join(temp(t, 'forge-ppt-report-symlink-'), 'upstream'),
      pointer: pointerFor(archive.bytes),
      fontToolsDir: join(vendor, 'fontTools'),
    }),
    (error) => error.code === codes.ARCHIVE_INVALID && /symlink/u.test(error.message),
  );
});

test('the build-time CLI fails closed without a token and prints no secret', (t) => {
  const archive = writeSyntheticPptReportArchive(t);
  const work = temp(t, 'forge-ppt-report-cli-');
  const result = spawnSync(process.execPath, [FETCH_SCRIPT], {
    encoding: 'utf8',
    input: JSON.stringify({
      pointer: pointerFor(archive.bytes),
      repository: 'corp/private-assets',
      destination: join(work, 'upstream'),
      fontToolsDir: FONTTOOLS_DIR,
    }),
    env: { ...process.env, PPT_REPORT_ASSET_TOKEN: '', GH_TOKEN: '', GITHUB_TOKEN: '' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PPT_REPORT_DOWNLOAD_FAILED: a GitHub token is unavailable/u);
  assert.equal(result.stdout, '');
});
