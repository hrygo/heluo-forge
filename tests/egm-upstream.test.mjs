import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  EGM_UPSTREAM_ERROR_CODES,
  EgmUpstreamError,
  downloadUpstreamArchive,
  extractAndValidateUpstreamArchive,
  parseUpstreamTarGz,
  resolveTagPinnedEgmCommit,
  resolveUpstreamMainCommit,
  stageEgmUpstream,
} from '../scripts/lib/egm-upstream.mjs';
import { parseArguments } from '../scripts/fetch-egm-upstream.mjs';
import { RELEASE_MANIFEST_FILE } from '../scripts/lib/release-manifest.mjs';
import { temp, writeSyntheticEgmArchive } from './support/employee-package-fixture.mjs';
import { writeSyntheticEgmSnapshot } from '../packages/forge-plugin-egm/test/helpers/egm-fixture.mjs';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function bytesResponse(status, bytes) {
  return new Response(bytes, { status });
}

test('resolveUpstreamMainCommit resolves main HEAD sha and fails closed on invalid API responses', async () => {
  const sha = 'e'.repeat(40);
  let seenUrl;
  const resolved = await resolveUpstreamMainCommit({
    fetchImpl: async (url) => {
      seenUrl = url;
      return jsonResponse(200, { sha });
    },
  });
  assert.equal(resolved, sha);
  assert.equal(seenUrl, 'https://api.github.com/repos/google/elephant-goldfish-model/commits/main');

  await assert.rejects(
    () => resolveUpstreamMainCommit({ fetchImpl: async () => jsonResponse(503, { message: 'unavailable' }) }),
    (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.RESOLVE_FAILED,
  );
  await assert.rejects(
    () => resolveUpstreamMainCommit({ fetchImpl: async () => jsonResponse(200, { sha: 'not-a-sha' }) }),
    (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.RESOLVE_FAILED,
  );
});

test('downloadUpstreamArchive only accepts immutable 40-hex commit SHAs, never branch names', async () => {
  await assert.rejects(
    () => downloadUpstreamArchive({ commit: 'main' }),
    (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED,
  );

  const commit = 'f'.repeat(40);
  const payload = Buffer.from('synthetic');
  let requestedUrl;
  const result = await downloadUpstreamArchive({
    commit,
    fetchImpl: async (url) => {
      requestedUrl = url;
      return bytesResponse(200, payload);
    },
  });
  assert.equal(requestedUrl, `https://codeload.github.com/google/elephant-goldfish-model/tar.gz/${commit}`);
  assert.equal(result.bytes.equals(payload), true);
  assert.match(result.archiveSha256, /^[0-9a-f]{64}$/u);
});

test('stageEgmUpstream validates archive, excludes tests, records provenance, and never falls back on failure', async (t) => {
  const commit = '1'.repeat(40);
  const archive = writeSyntheticEgmArchive(t, { commit, version: '0.2.0', includeTestLeak: true });
  const destination = join(temp(t, 'forge-egm-staged-'), 'upstream');

  const provenance = await stageEgmUpstream({
    destination,
    fetchImpl: async (url) => {
      if (url.endsWith('/commits/main')) return jsonResponse(200, { sha: commit });
      if (url.endsWith(`/tar.gz/${commit}`)) return bytesResponse(200, archive.bytes);
      throw new Error(`unexpected URL ${url}`);
    },
  });

  assert.equal(provenance.repository, 'google/elephant-goldfish-model');
  assert.equal(provenance.ref, 'main');
  assert.equal(provenance.commit, commit);
  assert.equal(provenance.version, '0.2.0');
  assert.equal(provenance.archiveSha256, archive.sha256);
  assert.equal(provenance.license, 'Apache-2.0');
  assert.equal(provenance.skillCount, 9);
  assert.equal(existsSync(join(destination, 'source.json')), true);
  assert.equal(existsSync(join(destination, 'tests', 'unit', 'test_ignore.py')), false);
  assert.equal(existsSync(join(destination, 'skills', 'egm', 'unit.test.mjs')), false);

  // Broken archive leaves destination absent (never falls back to prior directory).
  const badCommit = '2'.repeat(40);
  const badArchive = writeSyntheticEgmArchive(t, { commit: badCommit, brokenLink: true });
  const failedDestination = join(temp(t, 'forge-egm-fail-'), 'upstream');
  assert.throws(
    () => extractAndValidateUpstreamArchive({
      archiveBytes: badArchive.bytes,
      commit: badCommit,
      archiveSha256: badArchive.sha256,
      destination: failedDestination,
    }),
    (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED,
  );
  assert.equal(existsSync(failedDestination), false);

  // Local directory with symlink fails validation.
  const localDir = writeSyntheticEgmSnapshot(join(temp(t, 'forge-egm-symlink-'), 'src'), { includeSourceJson: false });
  symlinkSync(join(localDir, 'LICENSE'), join(localDir, 'docs', 'sym.md'));
  await assert.rejects(
    () => stageEgmUpstream({ destination: join(temp(t, 'forge-egm-sym-out-'), 'upstream'), fromPath: localDir, commit }),
    (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED,
  );
});

test('parseUpstreamTarGz handles pax global headers and rejects link/traversal entries', () => {
  // Hand-craft a minimal ustar tar.gz containing a symlink typeflag '2'.
  const block = Buffer.alloc(512);
  block.write('repo-sha/skills/egm/link', 0, 100, 'utf8');
  block.write('0000777\0', 100, 'latin1');
  block.write('0000000\0', 108, 'latin1');
  block.write('0000000\0', 116, 'latin1');
  const zeroOctal12 = `${'0'.repeat(11)}\0`;
  block.write(zeroOctal12, 124, 'latin1');
  block.write(zeroOctal12, 136, 'latin1');
  block.write('        ', 148, 'latin1');
  block.write('2', 156, 1, 'latin1');
  block.write('ustar\0', 257, 6, 'latin1');
  block.write('00', 263, 2, 'latin1');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  const tar = Buffer.concat([block, Buffer.alloc(1024)]);
  assert.throws(
    () => parseUpstreamTarGz(gzipSync(tar)),
    (error) => error instanceof EgmUpstreamError && error.code === EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID,
  );
});

test('resolveTagPinnedEgmCommit pins same-tag reruns and releases pin when privateBuild is incremented', async () => {
  const pinnedCommit = '9'.repeat(40);
  const manifestBody = JSON.stringify({
    privateBuild: 1,
    packages: [
      {
        name: '@heluo/forge-plugin-egm',
        version: '0.2.10',
        sha256: 'a'.repeat(64),
        upstream: {
          repository: 'google/elephant-goldfish-model',
          ref: 'main',
          commit: pinnedCommit,
          version: '0.2.0',
          archiveSha256: 'b'.repeat(64),
          license: 'Apache-2.0',
        },
      },
    ],
  });

  const fetchMock = async (url) => {
    if (url.includes('/releases?')) {
      return jsonResponse(200, [
        {
          id: 42,
          tag_name: 'v0.2.10',
          draft: true,
          assets: [{ id: 1001, name: RELEASE_MANIFEST_FILE }],
        },
      ]);
    }
    if (url.endsWith('/releases/assets/1001')) {
      return new Response(manifestBody, { status: 200 });
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const rerun = await resolveTagPinnedEgmCommit({
    tag: 'v0.2.10',
    repo: 'hrygo/heluo-forge',
    privateBuild: 1,
    fetchImpl: fetchMock,
  });
  assert.deepEqual(rerun, {
    pinned: true,
    commit: pinnedCommit,
    recordedPrivateBuild: 1,
    reason: 'pinned-to-existing-tag-draft',
  });

  const bumped = await resolveTagPinnedEgmCommit({
    tag: 'v0.2.10',
    repo: 'hrygo/heluo-forge',
    privateBuild: 2,
    fetchImpl: fetchMock,
  });
  assert.deepEqual(bumped, {
    pinned: false,
    previousCommit: pinnedCommit,
    recordedPrivateBuild: 1,
    reason: 'private-build-incremented',
  });

  const newTag = await resolveTagPinnedEgmCommit({
    tag: 'v0.2.11',
    repo: 'hrygo/heluo-forge',
    privateBuild: 1,
    fetchImpl: fetchMock,
  });
  assert.deepEqual(newTag, { pinned: false, reason: 'no-draft-release' });
});

test('fetch-egm-upstream parseArguments validates flags cleanly', () => {
  assert.deepEqual(parseArguments(['--output', 'out', '--json']), {
    output: 'out',
    commit: undefined,
    from: undefined,
    resolveForTag: undefined,
    repo: undefined,
    privateBuild: 1,
    json: true,
  });
  assert.deepEqual(
    parseArguments(['--resolve-for-tag', 'v0.2.10', '--repo', 'hrygo/heluo-forge', '--private-build', '2', '--json']),
    {
      output: undefined,
      commit: undefined,
      from: undefined,
      resolveForTag: 'v0.2.10',
      repo: 'hrygo/heluo-forge',
      privateBuild: 2,
      json: true,
    },
  );
  assert.throws(() => parseArguments(['--resolve-for-tag', 'v0.2.10']), /--repo is required/u);
  assert.throws(() => parseArguments([]), /--output or --resolve-for-tag is required/u);
});
