import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveCoremailReleaseCandidate } from '../scripts/lib/coremail-release.mjs';

const slug = 'corp-example/coremail-provider';
const api = `https://api.github.com/repos/${slug}`;
const input = {
  repositoryUrl: 'https://github.com/corp-example/Coremail-Provider.git',
  repositoryId: 41,
  token: ['synthetic', 'read', 'key'].join('-'),
};
const digest = (letter) => `sha256:${letter.repeat(64)}`;

function release(id = 51, overrides = {}) {
  return {
    id,
    tag_name: `release-${id}`,
    published_at: '2026-12-01T01:02:03Z',
    draft: false,
    prerelease: false,
    url: `${api}/releases/${id}`,
    body: 'restricted notes at https://mail.corp.example',
    assets: [
      { id: 62, name: 'coremail-win.zip', size: 37, state: 'uploaded', digest: digest('b') },
      { id: 61, name: 'coremail-unix.tgz', size: 42, state: 'uploaded', digest: digest('a') },
    ],
    ...overrides,
  };
}

function transport({ repository = { id: input.repositoryId, full_name: slug }, releases = [release()] } = {}) {
  const calls = [];
  const fetchImpl = async (url, request) => {
    calls.push(url);
    assert.equal(request.method, 'GET');
    assert.equal(request.headers.authorization, `Bearer ${input.token}`);
    assert.equal(request.redirect, 'error');
    assert.ok(request.signal instanceof AbortSignal);
    if (url === api) return Response.json(repository);
    const item = url === `${api}/releases/latest`
      ? releases.at(-1)
      : releases.find(({ id }) => url === `${api}/releases/${id}`);
    return item === undefined
      ? Response.json({ message: 'fixture not found' }, { status: 404 })
      : Response.json(item);
  };
  return { fetchImpl, calls };
}

async function rejects(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    assert.doesNotMatch(String(error), /corp\.example|coremail-provider|synthetic-read-key/u);
    return true;
  });
}

test('a new batch resolves GitHub Latest after verifying the repository identity', async () => {
  // GitHub selects Latest. Array order or a local version sort cannot decide it.
  const { calls, fetchImpl } = transport({ releases: [release(999), release()] });
  const result = await resolveCoremailReleaseCandidate({ ...input, fetchImpl });
  assert.deepEqual(calls, [api, `${api}/releases/latest`]);
  assert.equal(result.repositoryId, 41);
  assert.equal(result.releaseId, 51);
  assert.equal(result.tag, 'release-51');
  assert.equal(result.publishedAt, '2026-12-01T01:02:03.000Z');
  assert.ok(Number.isFinite(Date.parse(result.resolvedAt)));
  assert.deepEqual(result.assets, [
    { id: 61, name: 'coremail-unix.tgz', bytes: 42, sha256: 'a'.repeat(64) },
    { id: 62, name: 'coremail-win.zip', bytes: 37, sha256: 'b'.repeat(64) },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /https:\/\/|restricted notes|synthetic-read-key/u);
});

test('invalid repository configuration fails before reading GitHub', async () => {
  const lookalike = new URL('https://api.corp.example/corp-example/coremail-provider');
  lookalike.username = 'github.com';
  const credentialed = new URL(input.repositoryUrl);
  credentialed.username = 'someone';
  const cases = [
    { repositoryUrl: undefined },
    { repositoryUrl: 'http://github.com/corp-example/coremail-provider' },
    { repositoryUrl: lookalike.href },
    { repositoryUrl: credentialed.href },
    { repositoryUrl: 'https://github.com/corp-example/coremail-provider/releases' },
    { repositoryUrl: 'https://github.com/corp-example/coremail-provider?x=1' },
    { repositoryUrl: 'https://github.com/corp-example/coremail-provider#release' },
    { repositoryUrl: 'https://github.com/corp-example/%2e%2e' },
    { repositoryId: 0 },
    { token: '' },
  ];
  for (const overrides of cases) {
    const { calls, fetchImpl } = transport();
    await rejects(resolveCoremailReleaseCandidate({ ...input, ...overrides, fetchImpl }), 'COREMAIL_RELEASE_CONFIG');
    assert.deepEqual(calls, []);
  }
});

test('a different repository ID stops selection before the release is read', async () => {
  const { calls, fetchImpl } = transport({ repository: { id: 99, full_name: slug } });
  await rejects(resolveCoremailReleaseCandidate({ ...input, fetchImpl }), 'COREMAIL_REPOSITORY_MISMATCH');
  assert.deepEqual(calls, [api]);
});

test('drafts, prereleases and invalid release or asset metadata cannot become candidates', async () => {
  for (const invalid of [
    release(51, { draft: true }),
    release(51, { prerelease: true }),
    release(51, { published_at: null }),
    release(51, { published_at: '2026-02-31T01:02:03Z' }),
    release(51, { url: 'https://api.corp.example/foreign-release' }),
    release(51, { assets: [] }),
    release(51, { assets: [release().assets[0], release().assets[0]] }),
    release(51, { assets: [{ ...release().assets[0], state: 'new' }] }),
    release(51, { assets: [{ ...release().assets[0], digest: 'sha256:truncated' }] }),
  ]) {
    const { fetchImpl } = transport({ releases: [invalid] });
    await rejects(resolveCoremailReleaseCandidate({ ...input, fetchImpl }), 'COREMAIL_RELEASE_INVALID');
  }
});

test('missing releases and transport failures produce bounded diagnostics', async () => {
  const { fetchImpl } = transport({ releases: [] });
  await rejects(resolveCoremailReleaseCandidate({ ...input, fetchImpl }), 'COREMAIL_RELEASE_UNAVAILABLE');
  await rejects(resolveCoremailReleaseCandidate({
    ...input,
    async fetchImpl() { throw new Error('unable to reach https://api.corp.example with synthetic-read-key'); },
  }), 'COREMAIL_RELEASE_UNAVAILABLE');
  await rejects(resolveCoremailReleaseCandidate({
    ...input,
    async fetchImpl() {
      return Response.json({ message: 'denied by https://api.corp.example for synthetic-read-key' }, { status: 403 });
    },
  }), 'COREMAIL_RELEASE_UNAVAILABLE');
});

test('a release can be selected before GitHub provides a digest for every asset', async () => {
  const original = release();
  const assets = [{ ...original.assets[0], digest: null }, original.assets[1]];
  const { fetchImpl } = transport({ releases: [{ ...original, assets }] });
  const selected = await resolveCoremailReleaseCandidate({ ...input, fetchImpl });
  assert.equal(selected.assets.find(({ id }) => id === 62).sha256, null);
});

test('a retry rechecks its candidate by release ID while a new batch advances to Latest', async () => {
  const releases = [release()];
  const { calls, fetchImpl } = transport({ releases });
  const selected = await resolveCoremailReleaseCandidate({ ...input, fetchImpl });
  releases.push(release(52));
  const retry = await resolveCoremailReleaseCandidate({ ...input, fetchImpl, pinned: selected });
  assert.deepEqual(retry, selected);
  assert.deepEqual(calls.slice(-2), [api, `${api}/releases/51`]);
  const next = await resolveCoremailReleaseCandidate({ ...input, fetchImpl });
  assert.equal(next.releaseId, 52);
  assert.equal(calls.at(-1), `${api}/releases/latest`);
});

test('same-tag asset replacement, digest drift and a missing pinned release all stop a retry', async () => {
  const item = release();
  const releases = [item, release(52)];
  const { calls, fetchImpl } = transport({ releases });
  const selected = await resolveCoremailReleaseCandidate({ ...input, fetchImpl: transport().fetchImpl });
  for (const patch of [{ id: 63 }, { digest: digest('c') }]) {
    releases[0] = { ...item, assets: [{ ...item.assets[0], ...patch }, item.assets[1]] };
    await rejects(resolveCoremailReleaseCandidate({ ...input, fetchImpl, pinned: selected }), 'COREMAIL_CANDIDATE_CHANGED');
  }
  releases.shift();
  await rejects(resolveCoremailReleaseCandidate({ ...input, fetchImpl, pinned: selected }), 'COREMAIL_RELEASE_UNAVAILABLE');
  assert.equal(calls.filter((url) => url.endsWith('/latest')).length, 0);
});
