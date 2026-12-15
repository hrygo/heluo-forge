import assert from 'node:assert/strict';
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  EGM_UPSTREAM_ERROR_CODES,
  EGM_UPSTREAM_LOCK_SCHEMA,
  EgmUpstreamError,
  downloadUpstreamArchive,
  extractAndValidateUpstreamArchive,
  parseEgmUpstreamLock,
  parseUpstreamTarGz,
  readEgmUpstreamLock,
  stageEgmUpstream,
} from '../scripts/lib/egm-upstream.mjs';
import { parseArguments } from '../scripts/fetch-egm-upstream.mjs';
import { temp, writeSyntheticEgmArchive } from './support/employee-package-fixture.mjs';

const LOCK_PATH = fileURLToPath(new URL('../docs/contracts/egm-upstream.lock.json', import.meta.url));
const checkedInLock = () => readEgmUpstreamLock(LOCK_PATH);
const lockFor = (archive, overrides = {}) => parseEgmUpstreamLock({
  ...checkedInLock(),
  commit: archive.commit,
  version: archive.version,
  archiveSha256: archive.sha256,
  ...overrides,
});

function bytesResponse(status, bytes) {
  return new Response(bytes, { status });
}

test('checked-in EGM upstream lock pins one valid immutable archive', () => {
  const lock = checkedInLock();
  assert.equal(lock.schema, EGM_UPSTREAM_LOCK_SCHEMA);
  assert.equal(lock.repository, 'google/elephant-goldfish-model');
  assert.match(lock.commit, /^[0-9a-f]{40}$/u);
  assert.match(lock.archiveSha256, /^[0-9a-f]{64}$/u);
  assert.equal(lock.license, 'Apache-2.0');
  assert.equal(typeof lock.version, 'string');
});

test('parseEgmUpstreamLock rejects unknown, missing, or malformed lock fields', () => {
  const valid = checkedInLock();
  const cases = [
    (lock) => ({ ...lock, extra: true }),
    (lock) => { const copy = { ...lock }; delete copy.commit; return copy; },
    (lock) => ({ ...lock, commit: 'main' }),
    (lock) => ({ ...lock, archiveSha256: '0'.repeat(63) }),
    (lock) => ({ ...lock, schema: 'heluo-egm-upstream-lock/2' }),
    (lock) => ({ ...lock, repository: 'someone/else' }),
    (lock) => ({ ...lock, ref: 'feature' }),
    (lock) => ({ ...lock, license: 'MIT' }),
    (lock) => ({ ...lock, version: ' 0.2.0 ' }),
    (lock) => ({ ...lock, version: '' }),
  ];
  for (const mutate of cases) {
    assert.throws(
      () => parseEgmUpstreamLock(mutate(valid)),
      (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID,
    );
  }
  assert.throws(() => parseEgmUpstreamLock(null), (error) => error.code === EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID);
  assert.throws(() => parseEgmUpstreamLock([]), (error) => error.code === EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID);
});

test('downloadUpstreamArchive only accepts a 40-hex commit and retries transient failures boundedly', async () => {
  await assert.rejects(
    () => downloadUpstreamArchive({ commit: 'main', retryDelayMs: 0 }),
    (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED,
  );

  const commit = 'f'.repeat(40);
  const payload = Buffer.from('synthetic');
  const urls = [];
  const result = await downloadUpstreamArchive({
    commit,
    fetchImpl: async (url) => { urls.push(url); return bytesResponse(200, payload); },
  });
  assert.deepEqual(urls, [`https://codeload.github.com/google/elephant-goldfish-model/tar.gz/${commit}`]);
  assert.equal(result.bytes.equals(payload), true);
  assert.match(result.archiveSha256, /^[0-9a-f]{64}$/u);

  let attempts = 0;
  const retried = await downloadUpstreamArchive({
    commit,
    retryDelayMs: 0,
    fetchImpl: async () => { attempts += 1; return attempts < 3 ? bytesResponse(503, 'busy') : bytesResponse(200, payload); },
  });
  assert.equal(attempts, 3);
  assert.equal(retried.bytes.equals(payload), true);

  let failures = 0;
  await assert.rejects(
    () => downloadUpstreamArchive({
      commit,
      retryDelayMs: 0,
      fetchImpl: async () => { failures += 1; return bytesResponse(500, 'broken'); },
    }),
    (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED,
  );
  assert.equal(failures, 3, 'retries are bounded to three attempts');
});

test('stageEgmUpstream uses only the locked commit, excludes tests and design docs, and records provenance', async (t) => {
  const commit = '1'.repeat(40);
  const archive = writeSyntheticEgmArchive(t, { commit, version: '0.2.0', includeTestLeak: true });
  const lock = lockFor(archive);
  const destination = join(temp(t, 'forge-egm-staged-'), 'upstream');
  const urls = [];

  const provenance = await stageEgmUpstream({
    destination,
    lock,
    fetchImpl: async (url) => { urls.push(url); return bytesResponse(200, archive.bytes); },
  });

  assert.deepEqual(urls, [`https://codeload.github.com/google/elephant-goldfish-model/tar.gz/${commit}`]);
  assert.equal(urls.some((url) => url.includes('/commits/')), false, 'no moving branch resolver is called');
  assert.equal(provenance.repository, 'google/elephant-goldfish-model');
  assert.equal(provenance.ref, 'main');
  assert.equal(provenance.commit, commit);
  assert.equal(provenance.version, '0.2.0');
  assert.equal(provenance.archiveSha256, archive.sha256);
  assert.equal(provenance.license, 'Apache-2.0');
  assert.equal(provenance.skillCount, 9);
  assert.equal(existsSync(join(destination, 'source.json')), true);
  for (const excluded of ['tests/unit/test_ignore.py', 'skills/egm/unit.test.mjs', 'skills/egm/TEST.md', 'skills/egm/test_scenarios.yaml', 'docs/designs/README.md', 'resources/README.md']) {
    assert.equal(existsSync(join(destination, excluded)), false, `${excluded} is not shipped`);
  }
  assert.equal(existsSync(join(destination, 'docs', 'codex.md')), true);
  assert.equal(existsSync(join(destination, 'resources', 'execution_instructions.md')), true);

  const wrongDigest = lockFor(archive, { archiveSha256: 'a'.repeat(64) });
  await assert.rejects(
    () => stageEgmUpstream({ destination: join(temp(t, 'forge-egm-digest-'), 'upstream'), lock: wrongDigest, fetchImpl: async () => bytesResponse(200, archive.bytes) }),
    (error) => error.code === EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID,
  );
  const wrongVersion = lockFor(archive, { version: '9.9.9' });
  await assert.rejects(
    () => stageEgmUpstream({ destination: join(temp(t, 'forge-egm-version-'), 'upstream'), lock: wrongVersion, fetchImpl: async () => bytesResponse(200, archive.bytes) }),
    (error) => error.code === EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED,
  );
  const badCommit = '2'.repeat(40);
  const badArchive = writeSyntheticEgmArchive(t, { commit: badCommit, brokenLink: true });
  const failedDestination = join(temp(t, 'forge-egm-fail-'), 'upstream');
  await assert.rejects(
    () => stageEgmUpstream({ destination: failedDestination, lock: lockFor(badArchive), fetchImpl: async () => bytesResponse(200, badArchive.bytes) }),
    (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED,
  );
  assert.equal(existsSync(failedDestination), false, 'a failed validation leaves no fallback snapshot');
});

function tarHeader(name, size, type = '0') {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, 'utf8');
  block.write('0000777\0', 100, 'latin1');
  block.write('0000000\0', 108, 'latin1');
  block.write('0000000\0', 116, 'latin1');
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'latin1');
  block.fill(0x30, 136, 148);
  block[147] = 0;
  block.write('        ', 148, 8, 'latin1');
  block.write(type, 156, 1, 'latin1');
  block.write('ustar\0', 257, 6, 'latin1');
  block.write('00', 263, 2, 'latin1');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
  return block;
}

function withPadding(body) {
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512);
  body.copy(padded);
  return padded;
}

function tarGz(...blocks) {
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

test('parseUpstreamTarGz rejects link/traversal entries and does not silently truncate PAX-sized bodies', () => {
  const linkBlock = tarHeader('repo-sha/skills/egm/link', 0, '2');
  assert.throws(
    () => parseUpstreamTarGz(tarGz(linkBlock)),
    (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID,
  );
  const traversal = tarHeader('../escape', 0, '0');
  assert.throws(() => parseUpstreamTarGz(tarGz(traversal)), (error) => error.code === EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID);

  const paxRecord = (value) => {
    for (let n = 1; n < 200; n += 1) {
      const line = `${n} ${value}\n`;
      if (Buffer.byteLength(line) === n) return Buffer.from(line);
    }
    throw new Error(`cannot build pax record for ${value}`);
  };
  const content = Buffer.from('hello');
  for (const paxSize of [10000, 4]) {
    const bodyBytes = paxRecord(`size=${paxSize}`);
    const tar = tarGz(
      tarHeader('pax', bodyBytes.length, 'x'), withPadding(bodyBytes),
      tarHeader('repo-sha/skills/egm/x', 5, '0'), withPadding(content),
    );
    assert.throws(
      () => parseUpstreamTarGz(tar),
      (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID,
      `PAX size ${paxSize} must fail closed`,
    );
  }
  const pathRecord = paxRecord('path=repo-sha/skills/egm/renamed.md');
  const parsed = parseUpstreamTarGz(tarGz(
    tarHeader('pax', pathRecord.length, 'x'), withPadding(pathRecord),
    tarHeader('repo-sha/skills/egm/old.md', 5, '0'), withPadding(content),
  ));
  assert.deepEqual(parsed.entries.map((entry) => [entry.path, entry.content.toString()]), [['skills/egm/renamed.md', 'hello']]);

  const truncated = Buffer.concat([tarHeader('repo-sha/skills/egm/a', 5, '0'), Buffer.from('hi')]);
  assert.throws(() => parseUpstreamTarGz(gzipSync(truncated)), (error) => error.code === EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID);
  const trailingHeader = Buffer.concat([tarHeader('repo-sha/skills/egm/a', 0, '0'), Buffer.from('short')]);
  assert.throws(() => parseUpstreamTarGz(gzipSync(trailingHeader)), (error) => error.code === EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID);
  const truncatedPaxPadding = Buffer.concat([tarHeader('pax', pathRecord.length, 'x'), pathRecord]);
  assert.throws(() => parseUpstreamTarGz(gzipSync(truncatedPaxPadding)), (error) => error.code === EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID);
});

test('downloadUpstreamArchive issues a fresh AbortSignal for each retry attempt', async () => {
  const signals = [];
  const payload = Buffer.from('archive-bytes');
  const result = await downloadUpstreamArchive({
    repository: 'google/elephant-goldfish-model',
    commit: '4'.repeat(40),
    retryDelayMs: 0,
    fetchImpl: async (_url, options) => {
      signals.push(options.signal);
      assert.equal(options.signal.aborted, false);
      if (signals.length === 1) {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }
      return new Response(payload, { status: 200 });
    },
  });
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
  assert.deepEqual(result.bytes, payload);
});

test('extractAndValidateUpstreamArchive requires a matching digest and source version', (t) => {
  const commit = '3'.repeat(40);
  const archive = writeSyntheticEgmArchive(t, { commit, version: '0.2.0' });
  assert.throws(
    () => extractAndValidateUpstreamArchive({ archiveBytes: archive.bytes, commit, archiveSha256: 'b'.repeat(64), destination: join(temp(t, 'forge-egm-extract-'), 'upstream') }),
    (error) => error.code === EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID,
  );
});

test('fetch-egm-upstream parseArguments accepts only the lock/output interface', () => {
  assert.deepEqual(parseArguments(['--output', 'out', '--json']), { output: 'out', lock: undefined, json: true });
  assert.deepEqual(parseArguments(['--output', 'out', '--lock', 'lock.json']), { output: 'out', lock: 'lock.json', json: false });
  assert.throws(() => parseArguments([]), /--output is required/u);
  assert.throws(() => parseArguments(['--lock', 'lock.json']), /--output is required/u);
  assert.throws(() => parseArguments(['--output', 'out', '--resolve-for-tag', 'v0.2.10']), /unknown argument/u);
  assert.throws(() => parseArguments(['--output', 'out', '--commit', 'a'.repeat(40)]), /unknown argument/u);
});
