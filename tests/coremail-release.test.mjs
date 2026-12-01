import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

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

const selector = fileURLToPath(new URL('../scripts/lib/coremail-release.mjs', import.meta.url));
const execute = promisify(execFile);
const batch = { tag: 'v1.2.3', privateBuild: 2, sourceCommit: 'a'.repeat(40) };

function selectionCli(t) {
  const directory = mkdtempSync(join(tmpdir(), 'forge-release-selection-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = join(directory, 'requests');
  return {
    path: join(directory, 'candidate.json'),
    directory,
    calls() {
      if (!existsSync(log)) return [];
      const list = readFileSync(log, 'utf8').trim().split('\n');
      rmSync(log);
      return list;
    },
    async run(mode, path, { releases = [release()], build = batch, pinnedUnavailable = false, participant } = {}) {
      const settings = { api, slug, repositoryId: input.repositoryId, releases, log, directory, pinnedUnavailable, participant };
      const script = `
        import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        import { setTimeout as sleep } from 'node:timers/promises';
        const config = ${JSON.stringify(settings)};
        globalThis.fetch = async (url) => {
          appendFileSync(config.log, url + '\\n');
          if (url === config.api) return Response.json({ id: config.repositoryId, full_name: config.slug });
          if (url === config.api + '/releases/latest') return Response.json(config.releases.at(-1));
          if (config.participant !== undefined) {
            writeFileSync(join(config.directory, config.participant + '.ready'), '');
            const deadline = Date.now() + 5_000;
            while (!(existsSync(join(config.directory, 'one.ready')) && existsSync(join(config.directory, 'two.ready')))) {
              if (Date.now() >= deadline) throw new Error('both distinct selections must reach the write race');
              await sleep(10);
            }
          }
          const item = config.releases.find(({ id }) => url === config.api + '/releases/' + id);
          return item && !config.pinnedUnavailable ? Response.json(item) : new Response('', { status: 404 });
        };
      `;
      const shim = `data:text/javascript;base64,${Buffer.from(script).toString('base64')}`;
      const { stdout, stderr } = await execute(process.execPath, [
        '--import', shim, selector, '--repository-id', String(input.repositoryId), mode, path,
        '--tag', build.tag, '--corp', String(build.privateBuild), '--source-commit', build.sourceCommit,
      ], {
        env: { HELUO_COREMAIL_REPOSITORY_URL: input.repositoryUrl, GH_TOKEN: input.token, SystemRoot: process.env.SystemRoot },
        timeout: 12_000,
      });
      assert.equal(stderr, '');
      assert.deepEqual(JSON.parse(stdout), { selected: true, assetCount: 2 });
    },
  };
}

async function refusedSelection(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.stdout, '');
    assert.ok(error.stderr.startsWith(`${code}:`), error.stderr);
    assert.doesNotMatch(error.stderr, /corp\.example|coremail-provider|synthetic-read-key/u);
    return true;
  });
}

test('a fresh process resumes the recorded selection by ID as Latest advances', async (t) => {
  const cli = selectionCli(t);
  await cli.run('--record-selection', cli.path);
  assert.deepEqual(cli.calls(), [api, `${api}/releases/latest`, api, `${api}/releases/51`]);
  const bytes = readFileSync(cli.path, 'utf8');
  const saved = JSON.parse(bytes);
  assert.deepEqual(saved.batch, batch);
  assert.equal(saved.releaseId, 51);
  assert.equal(saved.repositoryId, input.repositoryId);
  assert.match(saved.metadataSha256, /^[a-f0-9]{64}$/u);
  assert.doesNotMatch(bytes, /https:\/\/|release-51|coremail-win\.zip|coremail-unix\.tgz|synthetic-read-key/u);
  if (process.platform !== 'win32') assert.equal(statSync(cli.path).mode & 0o777, 0o600);

  const earlier = release();
  const releases = [{ ...earlier, assets: [...earlier.assets].reverse() }, release(52)];
  await cli.run('--resume-selection', cli.path, { releases });
  assert.deepEqual(cli.calls(), [api, `${api}/releases/51`]);
  assert.equal(readFileSync(cli.path, 'utf8'), bytes);
  await refusedSelection(cli.run('--record-selection', cli.path, { releases }), 'COREMAIL_SELECTION_EXISTS');
  assert.deepEqual(cli.calls(), []);

  const next = join(cli.directory, 'next.json');
  await cli.run('--record-selection', next, { releases, build: { ...batch, privateBuild: 3 } });
  assert.equal(JSON.parse(readFileSync(next, 'utf8')).releaseId, 52);
  assert.deepEqual(cli.calls(), [api, `${api}/releases/latest`, api, `${api}/releases/52`]);
});

test('missing or malformed receipts and a different batch make no upstream requests', async (t) => {
  const cli = selectionCli(t);
  await refusedSelection(cli.run('--resume-selection', cli.path), 'COREMAIL_SELECTION_INVALID');
  assert.deepEqual(cli.calls(), []);
  assert.equal(existsSync(cli.path), false);

  writeFileSync(cli.path, '{"schema":\n');
  await refusedSelection(cli.run('--resume-selection', cli.path), 'COREMAIL_SELECTION_INVALID');
  await refusedSelection(cli.run('--resume-selection', cli.directory), 'COREMAIL_SELECTION_INVALID');
  const checkoutFile = fileURLToPath(new URL('../package.json', import.meta.url));
  await refusedSelection(cli.run('--record-selection', checkoutFile), 'COREMAIL_RELEASE_CONFIG');
  assert.deepEqual(cli.calls(), []);
  const recorded = join(cli.directory, 'recorded.json');
  await cli.run('--record-selection', recorded);
  cli.calls();
  for (const build of [
    { ...batch, tag: 'v1.2.4' },
    { ...batch, privateBuild: 3 },
    { ...batch, sourceCommit: 'b'.repeat(40) },
  ]) {
    await refusedSelection(cli.run('--resume-selection', recorded, { build }), 'COREMAIL_SELECTION_INVALID');
    assert.deepEqual(cli.calls(), []);
  }
});

test('an unconfirmed candidate leaves no receipt and a recorded selection rejects changed metadata', async (t) => {
  const cli = selectionCli(t);
  await refusedSelection(cli.run('--record-selection', cli.path, { pinnedUnavailable: true }), 'COREMAIL_RELEASE_UNAVAILABLE');
  assert.equal(existsSync(cli.path), false);
  cli.calls();

  await cli.run('--record-selection', cli.path);
  cli.calls();
  const bytes = readFileSync(cli.path, 'utf8');
  const original = release();
  const changed = release(51, { assets: [{ ...original.assets[0], size: 105 }, original.assets[1]] });
  await refusedSelection(cli.run('--resume-selection', cli.path, { releases: [changed, release(52)] }), 'COREMAIL_CANDIDATE_CHANGED');
  assert.deepEqual(cli.calls(), [api, `${api}/releases/51`]);
  assert.equal(readFileSync(cli.path, 'utf8'), bytes);
});

test('two processes choosing different releases can publish only one receipt', async (t) => {
  const cli = selectionCli(t);
  const outcomes = await Promise.allSettled([
    cli.run('--record-selection', cli.path, { releases: [release()], participant: 'one' }),
    cli.run('--record-selection', cli.path, { releases: [release(52)], participant: 'two' }),
  ]);
  const winner = outcomes.findIndex(({ status }) => status === 'fulfilled');
  assert.notEqual(winner, -1);
  const losing = outcomes[1 - winner];
  assert.equal(losing.status, 'rejected');
  await refusedSelection(Promise.reject(losing.reason), 'COREMAIL_SELECTION_EXISTS');
  const published = JSON.parse(readFileSync(cli.path, 'utf8'));
  assert.equal(published.releaseId, [51, 52][winner]);
  assert.equal(cli.calls().filter((url) => url.endsWith('/releases/latest')).length, 2);
});
