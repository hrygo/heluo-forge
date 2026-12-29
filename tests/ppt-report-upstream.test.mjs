import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  SOURCE_SCHEMA,
  validateAndLoadPptReportSnapshot,
} from '../packages/forge-plugin-ppt-report/src/snapshot.mjs';
import { writeZip } from './fixtures/zip-writer.mjs';
import {
  temp,
  writeSyntheticPptReportArchive,
} from './support/employee-package-fixture.mjs';

const FETCH_SCRIPT = fileURLToPath(new URL('../scripts/fetch-ppt-report-upstream.mjs', import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const codes = PPT_REPORT_UPSTREAM_ERROR_CODES;

function filesUnder(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? filesUnder(root, rel) : [rel];
  });
}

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

test('release asset pointer and repository coordinates are strictly validated', () => {
  const valid = { assetId: '123456789', sha256: 'a'.repeat(64), version: '24.1.1' };
  const parsed = parsePptReportArchivePointer(valid);
  assert.deepEqual(parsed, valid);
  assert.equal(Object.isFrozen(parsed), true);
  assert.notEqual(parsed, valid);
  assert.equal(parsePptReportRepository('corp/private-assets'), 'corp/private-assets');

  for (const version of ['24.1.1-r2', '24.1.1+r2', '24.1.1.r1', '24.1.1.r2', '24.1.1.r12', '24.1.1.r2-builtin.1']) {
    const revised = { ...valid, version };
    assert.deepEqual(parsePptReportArchivePointer(revised), revised);
  }

  for (const [bad, field] of [
    [null, 'assetId'], [{}, 'assetId'],
    [{ ...valid, extra: true }, 'assetId'],
    [{ ...valid, assetId: '0' }, 'assetId'],
    [{ ...valid, sha256: 'A'.repeat(64) }, 'sha256'],
    [{ ...valid, version: '24.1' }, 'version'],
    [{ ...valid, version: '24.1.1.' }, 'version'],
    [{ ...valid, version: '24.1.1..r2' }, 'version'],
    [{ ...valid, version: '24.1.1.r2.' }, 'version'],
    [{ ...valid, version: '24.1.1.r0' }, 'version'],
    [{ ...valid, version: '24.1.1.R1' }, 'version'],
    [{ ...valid, version: '24.1.1.r2.1' }, 'version'],
  ]) {
    assert.throws(
      () => parsePptReportArchivePointer(bad),
      (error) => error instanceof PptReportUpstreamError
        && error.code === codes.POINTER_INVALID
        && error.details?.field === field,
    );
  }
  for (const bad of [null, '', 'corp', '/assets', 'corp/assets/extra', 'corp/..', 'corp /assets', 42]) {
    assert.throws(() => parsePptReportRepository(bad), isUpstreamError(codes.POINTER_INVALID));
  }
});

test('download verifies private repository with bearer token instead of anonymous probe', async () => {
  const calls = [];
  const archiveBytes = Buffer.from('synthetic-release-asset-bytes');
  const token = 'synthetic-bearer-token-9c2e';
  const received = await downloadGithubReleaseAsset({
    assetId: '77',
    repository: 'corp/heluo',
    token,
    apiBase: 'https://api.github.example/',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (!init?.headers?.authorization) {
        return new Response('API rate limit exceeded', {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0' },
        });
      }
      return calls.length === 1
        ? new Response(JSON.stringify({ private: true, visibility: 'private', full_name: 'Corp/Heluo' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
        : new Response(archiveBytes, { status: 200 });
    },
  });
  assert.deepEqual(received, archiveBytes);
  assert.equal(DEFAULT_GITHUB_API, 'https://api.github.com');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://api.github.example/repos/corp/heluo');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${token}`);
  assert.equal(calls[0].init.headers.accept, 'application/vnd.github+json');
  assert.equal(calls[0].init.headers['x-github-api-version'], '2022-11-28');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[1].url, 'https://api.github.example/repos/corp/heluo/releases/assets/77');
  assert.equal(calls[1].init.headers.authorization, `Bearer ${token}`);
  assert.equal(calls[1].init.headers.accept, 'application/octet-stream');
  assert.equal(calls[1].init.redirect, 'follow');
  assert.equal(calls.every((call) => !call.url.includes(token)), true);
});

test('download refuses public repositories and never echoes tokens or response bodies', async () => {
  const token = 'synthetic-bearer-token-9c2e';
  const bodySentinel = 'synthetic-response-body-4f7a';
  for (const metadata of [
    { private: false, visibility: 'public', full_name: 'corp/heluo', description: bodySentinel },
    { private: false, description: bodySentinel },
    { private: true, visibility: 'public', full_name: 'corp/heluo', description: bodySentinel },
  ]) {
    let callbackCalls = 0;
    await assert.rejects(
      () => downloadGithubReleaseAsset({
        assetId: '77',
        repository: 'corp/heluo',
        token,
        fetchImpl: async () => {
          callbackCalls += 1;
          return new Response(JSON.stringify(metadata), { status: 200 });
        },
      }),
      (error) => error instanceof PptReportUpstreamError
        && error.code === codes.DOWNLOAD_FAILED
        && /publicly reachable/u.test(error.message)
        && !error.message.includes(token)
        && !error.message.includes(bodySentinel),
    );
    assert.equal(callbackCalls, 1, 'the asset request must not run after a public-repository refusal');
  }

  for (const [response, expected] of [
    [new Response(bodySentinel, { status: 403 }), /HTTP 403(?! \(rate limited\))/u],
    [new Response(bodySentinel, { status: 404 }), /HTTP 404/u],
    [new Response(bodySentinel, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), /HTTP 403 \(rate limited\)/u],
    [new Response(bodySentinel, { status: 429 }), /HTTP 429 \(rate limited\)/u],
  ]) {
    await assert.rejects(
      () => downloadGithubReleaseAsset({
        assetId: '5',
        repository: 'corp/heluo',
        token,
        fetchImpl: async () => response,
        requirePrivate: false,
      }),
      (error) => error instanceof PptReportUpstreamError
        && error.code === codes.DOWNLOAD_FAILED
        && expected.test(error.message)
        && !error.message.includes(token)
        && !error.message.includes(bodySentinel),
    );
  }
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '5',
      repository: 'corp/heluo',
      token,
      requirePrivate: false,
      fetchImpl: async () => undefined,
    }),
    (error) => error.code === codes.DOWNLOAD_FAILED && !error.message.includes(token),
  );
});

test('download fails closed when repository privacy cannot be confirmed', async () => {
  const token = 'synthetic-bearer-token-9c2e';
  const bodySentinel = 'synthetic-response-body-4f7a';

  for (const body of [
    JSON.stringify({ private: true, visibility: 'internal', full_name: 'corp/heluo', note: bodySentinel }),
    JSON.stringify({ private: 'true', visibility: 'private', full_name: 'corp/heluo', note: bodySentinel }),
    JSON.stringify({ note: bodySentinel }),
    `{invalid-json-${bodySentinel}`,
    JSON.stringify({ private: true, visibility: 'private', full_name: 'other/repo', note: bodySentinel }),
  ]) {
    let callbackCalls = 0;
    await assert.rejects(
      () => downloadGithubReleaseAsset({
        assetId: '77',
        repository: 'corp/heluo',
        token,
        fetchImpl: async () => {
          callbackCalls += 1;
          return new Response(body, { status: 200 });
        },
      }),
      (error) => error instanceof PptReportUpstreamError
        && error.code === codes.DOWNLOAD_FAILED
        && /privacy could not be confirmed/u.test(error.message)
        && !error.message.includes(token)
        && !error.message.includes(bodySentinel),
    );
    assert.equal(callbackCalls, 1);
  }

  let redirectCancelled = false;
  let redirectCalls = 0;
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '77',
      repository: 'corp/heluo',
      token,
      fetchImpl: async () => {
        redirectCalls += 1;
        return {
          status: 301,
          ok: false,
          headers: new Headers(),
          body: { cancel: async () => { redirectCancelled = true; } },
        };
      },
    }),
    (error) => error instanceof PptReportUpstreamError
      && error.code === codes.DOWNLOAD_FAILED
      && /privacy could not be confirmed \(HTTP 301\)/u.test(error.message)
      && !error.message.includes(token),
  );
  assert.equal(redirectCalls, 1);
  assert.equal(redirectCancelled, true);

  for (const [status, headers, pattern, forbidRateLimited] of [
    [403, { 'x-ratelimit-remaining': '0' }, /privacy could not be confirmed \(HTTP 403, rate limited\)/u, false],
    [429, {}, /privacy could not be confirmed \(HTTP 429, rate limited\)/u, false],
    [401, {}, /privacy could not be confirmed \(HTTP 401\)/u, true],
    [404, {}, /privacy could not be confirmed \(HTTP 404\)/u, true],
  ]) {
    let callbackCalls = 0;
    await assert.rejects(
      () => downloadGithubReleaseAsset({
        assetId: '77',
        repository: 'corp/heluo',
        token,
        fetchImpl: async () => {
          callbackCalls += 1;
          return new Response(bodySentinel, { status, headers });
        },
      }),
      (error) => error instanceof PptReportUpstreamError
        && error.code === codes.DOWNLOAD_FAILED
        && pattern.test(error.message)
        && (!forbidRateLimited || !error.message.includes('rate limited'))
        && !error.message.includes(token)
        && !error.message.includes(bodySentinel),
    );
    assert.equal(callbackCalls, 1);
  }

  let oversizedCancelled = false;
  let oversizedCalls = 0;
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '77',
      repository: 'corp/heluo',
      token,
      fetchImpl: async () => {
        oversizedCalls += 1;
        return {
          status: 200,
          ok: true,
          body: {
            getReader() {
              let sent = false;
              return {
                async read() {
                  if (sent) return { done: true, value: undefined };
                  sent = true;
                  return { done: false, value: new Uint8Array(1024 * 1024 + 1) };
                },
                async cancel() { oversizedCancelled = true; },
                releaseLock() {},
              };
            },
          },
        };
      },
    }),
    (error) => error instanceof PptReportUpstreamError
      && error.code === codes.DOWNLOAD_FAILED
      && /privacy could not be confirmed/u.test(error.message)
      && !error.message.includes(token),
  );
  assert.equal(oversizedCalls, 1);
  assert.equal(oversizedCancelled, true);

  let networkCalls = 0;
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '77',
      repository: 'corp/heluo',
      token,
      fetchImpl: async () => {
        networkCalls += 1;
        throw new Error(`network failure containing ${token}`);
      },
    }),
    (error) => error instanceof PptReportUpstreamError
      && error.code === codes.DOWNLOAD_FAILED
      && /privacy could not be confirmed/u.test(error.message)
      && !error.message.includes(token),
  );
  assert.equal(networkCalls, 1);

  let stubCancelled = false;
  let stubCalls = 0;
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '77',
      repository: 'corp/heluo',
      token,
      fetchImpl: async () => {
        stubCalls += 1;
        return {
          status: 200,
          ok: true,
          body: { cancel: async () => { stubCancelled = true; } },
        };
      },
    }),
    (error) => error instanceof PptReportUpstreamError
      && error.code === codes.DOWNLOAD_FAILED
      && /privacy could not be confirmed/u.test(error.message)
      && !error.message.includes(token),
  );
  assert.equal(stubCalls, 1);
  assert.equal(stubCancelled, true);
});

test('download enforces archive budgets and token presence', async () => {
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
      assetId: '9', repository: 'corp/heluo', token: '', requirePrivate: false,
      fetchImpl: async () => new Response('x', { status: 200 }),
    }),
    (error) => error.code === codes.DOWNLOAD_FAILED && /token/u.test(error.message),
  );
});

test('extract keeps every upstream file byte-for-byte and adds nothing', async (t) => {
  const archive = writeSyntheticPptReportArchive(t);
  const work = temp(t, 'forge-ppt-report-stage-');
  const destination = join(work, 'upstream');
  const pointer = pointerFor(archive.bytes, { assetId: archive.assetId, version: archive.version });
  const provenance = await downloadAndStagePptReportArchive({
    pointer,
    destination,
    repository: 'corp/heluo',
    token: 'synthetic-token',
    apiBase: 'https://api.github.example',
    requirePrivate: false,
    fetchImpl: async () => new Response(archive.bytes, { status: 200 }),
  });

  assert.deepEqual(provenance, {
    schema: SOURCE_SCHEMA,
    source: 'github-release-asset',
    assetId: '424242',
    version: '24.1.1',
    archiveSha256: archive.sha256,
    archiveBytes: archive.bytes.length,
    skillName: 'sample-report',
  });
  for (const [rel, expected] of archive.originals) {
    assert.deepEqual(readFileSync(join(destination, ...rel.split('/'))), expected, rel);
  }
  assert.deepEqual(filesUnder(destination).sort(), [...archive.originals.keys()].sort());
  const loaded = validateAndLoadPptReportSnapshot(destination);
  assert.equal(loaded.skill.name, 'sample-report');
  assert.equal(loaded.version, '24.1.1');
});

test('extract accepts a flat archive and preserves an upstream-bundled dependency tree', (t) => {
  const archive = writeSyntheticPptReportArchive(t);
  const files = new Map(archive.originals);
  files.set('scripts/fontTools/__init__.py', Buffer.from('version = __version__ = "custom"\n'));
  const bytes = writeZip(entriesFrom(files, { topLevel: '' }));
  const destination = join(temp(t, 'forge-ppt-report-flat-'), 'upstream');
  const provenance = extractAndStagePptReportArchive({
    archiveBytes: bytes,
    destination,
    pointer: pointerFor(bytes),
  });
  assert.equal(provenance.skillName, 'sample-report');
  assert.deepEqual(filesUnder(destination).sort(), [...files.keys()].sort());
  assert.equal(readFileSync(join(destination, 'scripts', 'fontTools', '__init__.py'), 'utf8'), 'version = __version__ = "custom"\n');
});

test('extract fails closed on digest, version and occupied destination', (t) => {
  const archive = writeSyntheticPptReportArchive(t);
  const destination = (label) => join(temp(t, `forge-ppt-report-${label}-`), 'upstream');
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: archive.bytes, destination: destination('digest'),
      pointer: pointerFor(archive.bytes, { sha256: '0'.repeat(64) }),
    }),
    isUpstreamError(codes.ARCHIVE_INVALID),
  );
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: archive.bytes, destination: destination('version'),
      pointer: pointerFor(archive.bytes, { version: '99.0.0' }),
    }),
    isUpstreamError(codes.VALIDATION_FAILED),
  );
  const occupied = destination('occupied');
  mkdirSync(occupied);
  writeFileSync(join(occupied, 'keep.txt'), 'existing');
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: archive.bytes, destination: occupied,
      pointer: pointerFor(archive.bytes),
    }),
    isUpstreamError(codes.VALIDATION_FAILED),
  );
  assert.equal(readFileSync(join(occupied, 'keep.txt'), 'utf8'), 'existing');
});

test('extract rejects unsafe, encrypted, duplicate, link and multi-root archives', (t) => {
  const archive = writeSyntheticPptReportArchive(t);
  const attempt = (bytes) => extractAndStagePptReportArchive({
    archiveBytes: bytes,
    destination: join(temp(t, 'forge-ppt-report-unsafe-'), 'upstream'),
    pointer: pointerFor(bytes),
  });
  const base = entriesFrom(archive.originals);
  for (const bytes of [
    writeZip([...base, { path: '../escape.txt', content: 'x' }]),
    writeZip([...base, { path: '/absolute.txt', content: 'x' }]),
    writeZip([...base, { path: 'sample-skill/SKILL.md', content: 'duplicate' }]),
    writeZip([...base, { path: 'sample-skill/link', content: 'x', mode: 0o120777 }]),
    writeZip(base, { flags: 0x01 }),
    writeZip([{ path: 'alpha/SKILL.md', content: 'x' }, { path: 'beta/file.txt', content: 'y' }]),
    Buffer.from('not a zip archive'),
  ]) {
    assert.throws(() => attempt(bytes), isUpstreamError(codes.ARCHIVE_INVALID));
  }
  const zip64 = Buffer.from(writeZip(base));
  const eocd = zip64.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  zip64.writeUInt16LE(0xffff, eocd + 10);
  assert.throws(() => attempt(zip64), isUpstreamError(codes.ARCHIVE_INVALID));
});

test('build-time CLI fails closed without a token and prints no secret', (t) => {
  const archive = writeSyntheticPptReportArchive(t);
  const work = temp(t, 'forge-ppt-report-cli-');
  const result = spawnSync(process.execPath, [FETCH_SCRIPT], {
    encoding: 'utf8',
    input: JSON.stringify({
      pointer: pointerFor(archive.bytes),
      repository: 'corp/private-assets',
      destination: join(work, 'upstream'),
    }),
    env: { ...process.env, PPT_REPORT_ASSET_TOKEN: '', GH_TOKEN: '', GITHUB_TOKEN: '' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PPT_REPORT_DOWNLOAD_FAILED: a GitHub token is unavailable/u);
  assert.equal(result.stdout, '');
});

test('extract rejects case-colliding paths and ignores sibling source.json when archive lacks VERSION', (t) => {
  const archive = writeSyntheticPptReportArchive(t);
  const base = entriesFrom(archive.originals);
  const collidingBytes = writeZip([
    ...base,
    { path: 'sample-skill/scripts/Helper.py', content: 'a = 1\n' },
    { path: 'sample-skill/scripts/helper.py', content: 'a = 2\n' },
  ]);
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: collidingBytes,
      destination: join(temp(t, 'forge-ppt-report-case-'), 'upstream'),
      pointer: pointerFor(collidingBytes),
    }),
    isUpstreamError(codes.ARCHIVE_INVALID),
  );

  const noVersionBytes = writeZip(base.filter((entry) => !entry.path.endsWith('/VERSION')));
  const parent = temp(t, 'forge-ppt-report-no-ver-');
  writeFileSync(join(parent, 'source.json'), JSON.stringify({ version: '24.1.1' }));
  assert.throws(
    () => extractAndStagePptReportArchive({
      archiveBytes: noVersionBytes,
      destination: join(parent, 'upstream'),
      pointer: pointerFor(noVersionBytes),
    }),
    isUpstreamError(codes.VALIDATION_FAILED),
  );
});

test('download passes AbortSignal and cancels response body on HTTP error', async () => {
  let cancelled = false;
  const signals = [];
  const fetchImpl = async (url, init) => {
    signals.push(init.signal);
    if (String(url).endsWith('/repos/corp/private-assets')) {
      return new Response(JSON.stringify({ private: true, visibility: 'private' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return {
      status: 500,
      ok: false,
      body: { cancel: async () => { cancelled = true; } },
    };
  };
  await assert.rejects(
    () => downloadGithubReleaseAsset({
      assetId: '12345',
      repository: 'corp/private-assets',
      token: 'synthetic-bearer-fixture',
      fetchImpl,
      timeoutMs: 5000,
    }),
    isUpstreamError(codes.DOWNLOAD_FAILED),
  );
  assert.equal(signals.length, 2);
  assert.ok(signals.every((signal) => signal instanceof AbortSignal));
  assert.equal(cancelled, true);
});
