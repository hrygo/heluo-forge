import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  recordCoremailReleaseLock, resolveCoremailReleaseCandidate, verifyCoremailReleaseLock, verifyCoremailStagedBatch,
} from '../scripts/lib/coremail-release.mjs';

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

function transport({ repository = { id: input.repositoryId, full_name: slug }, releases = [release()], gitObjects = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, request) => {
    calls.push(url);
    assert.equal(request.method, 'GET');
    assert.equal(request.headers.authorization, `Bearer ${input.token}`);
    assert.equal(request.redirect, 'error');
    assert.ok(request.signal instanceof AbortSignal);
    if (url === api) return Response.json(repository);
    if (Object.hasOwn(gitObjects, url)) return Response.json(gitObjects[url]);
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
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'forge-release-selection-')));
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
    async run(mode, path, {
      releases = [release()], build = batch, pinnedUnavailable = false, participant, stage, verify, batchResult, transfers = {}, afterTransfer, extraArgs = [], cwd,
    } = {}) {
      const settings = { api, slug, repositoryId: input.repositoryId, releases, log, directory, pinnedUnavailable, participant,
        stage, transfers, afterTransfer, token: input.token };
      const script = `
        import assert from 'node:assert/strict';
        import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        import { setTimeout as sleep } from 'node:timers/promises';
        const config = ${JSON.stringify(settings)};
        let transferStarted = false;
        const waitForPeer = async (phase) => {
          writeFileSync(join(config.directory, config.participant + '.ready'), '');
          const deadline = Date.now() + 5_000;
          while (!(existsSync(join(config.directory, 'one.ready')) && existsSync(join(config.directory, 'two.ready')))) {
            if (Date.now() >= deadline) throw new Error('both participants must reach ' + phase);
            await sleep(10);
          }
        };
        globalThis.fetch = async (url, request) => {
          appendFileSync(config.log, url + '\\n');
          if (url === config.api) return Response.json({ id: config.repositoryId, full_name: config.slug });
          if (url === config.api + '/releases/latest') return Response.json(config.releases.at(-1));
          const transfer = config.transfers[url];
          if (transfer !== undefined) {
            // Both staging processes must reach their first asset request before either receives it.
            if (config.participant !== undefined && config.stage !== undefined && !transferStarted) {
              await waitForPeer('the first asset download');
            }
            transferStarted = true;
            assert.equal(request.method, 'GET');
            assert.ok(request.signal instanceof AbortSignal);
            const headers = new Headers(request.headers);
            if (url.startsWith(config.api + '/releases/assets/')) {
              assert.equal(request.redirect, 'manual');
              assert.equal(headers.get('authorization'), 'Bearer ' + config.token);
              assert.equal(headers.get('accept'), 'application/octet-stream');
            } else {
              assert.equal(request.redirect, 'error');
              assert.equal(request.credentials, 'omit');
              assert.equal(headers.has('authorization'), false);
              assert.equal(headers.has('cookie'), false);
            }
            if (transfer.location !== undefined) return Response.redirect(transfer.location, 302);
            const bytes = Buffer.from(transfer.base64, 'base64');
            const body = transfer.interrupt ? new ReadableStream({
              start(controller) { controller.enqueue(bytes); },
              pull(controller) { controller.error(new Error('interrupted at https://mail.corp.example')); },
            }) : bytes;
            return new Response(body);
          }
          if (config.participant !== undefined && config.stage === undefined) {
            await waitForPeer('the selection write race');
          }
          const item = transferStarted && url === config.api + '/releases/' + config.afterTransfer?.id
            ? config.afterTransfer
            : config.releases.find(({ id }) => url === config.api + '/releases/' + id);
          return item && !config.pinnedUnavailable ? Response.json(item) : new Response('', { status: 404 });
        };
      `;
      const shim = `data:text/javascript;base64,${Buffer.from(script).toString('base64')}`;
      const { stdout, stderr } = await execute(process.execPath, [
        '--import', shim, selector, '--repository-id', String(input.repositoryId), mode, path,
        '--tag', build.tag, '--corp', String(build.privateBuild), '--source-commit', build.sourceCommit,
        ...(stage === undefined ? [] : ['--stage-assets', stage]),
        ...(verify === undefined ? [] : ['--verify-staged-assets', verify]),
        ...extraArgs,
      ], {
        env: { HELUO_COREMAIL_REPOSITORY_URL: input.repositoryUrl, GH_TOKEN: input.token, SystemRoot: process.env.SystemRoot },
        timeout: 12_000,
        cwd,
      });
      assert.equal(stderr, '');
      assert.deepEqual(JSON.parse(stdout), {
        selected: true, assetCount: 2,
        ...(stage === undefined ? {} : { staged: true }),
        ...(verify === undefined ? {} : { verified: true }),
        ...batchResult,
      });
    },
  };
}

async function refusedSelection(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.stdout, '');
    assert.ok(error.stderr.startsWith(`${code}:`), error.stderr);
    assert.doesNotMatch(error.stderr, /corp\.example|coremail-provider|synthetic-read-key|temporary-fixture/u);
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

const downloadById = (id) => api + '/releases/assets/' + id;
const downloadObject = 'https://release-assets.githubusercontent.com/fixture/object?marker=temporary-fixture';
const binary = (bytes) => ({ base64: Buffer.from(bytes).toString('base64') });
const digestOfBytes = (bytes) => createHash('sha256').update(bytes).digest('hex');

function assetTransferFixture() {
  const unix = Buffer.from([1, 2, 0, 255, 254]);
  const windows = Buffer.from('other original bytes');
  const original = release(51, { assets: [
    { ...release().assets[0], size: windows.length, digest: null },
    { ...release().assets[1], size: unix.length, digest: 'sha256:' + digestOfBytes(unix) },
  ] });
  const transfers = {
    [downloadById(61)]: binary(unix),
    [downloadById(62)]: { location: downloadObject },
    [downloadObject]: binary(windows),
  };
  return { original, unix, windows, transfers };
}

const closureKeyId = 'b'.repeat(64);
const officialIndexSpkiSha256 = 'c'.repeat(64);
const releaseLockDigest = (lock) => digestOfBytes(JSON.stringify(lock));
const coremailSourceRevision = '7'.repeat(40);
const coremailTagRef = 'refs/tags/v9.10.3';
const coremailTagEndpoint = `${api}/git/ref/tags/v9.10.3`;
const coremailCommit = { type: 'commit', sha: coremailSourceRevision };

async function readAssetBytes(source) {
  const chunks = [];
  for await (const bytes of source) chunks.push(bytes);
  return Buffer.concat(chunks);
}

async function releaseLockFixture(t, channel = 'production') {
  const cli = selectionCli(t);
  const { original, unix, windows, transfers } = assetTransferFixture();
  original.tag_name = 'v9.10.3';
  await cli.run('--batch-store', cli.directory, { releases: [original], transfers, batchResult: { staged: true } });
  const batchRoot = join(cli.directory, batch.tag, `corp.${batch.privateBuild}`, batch.sourceCommit);
  const materialsParent = join(cli.directory, 'signing');
  mkdirSync(materialsParent);
  const gitObjects = { [coremailTagEndpoint]: { ref: coremailTagRef, object: coremailCommit } };
  const { fetchImpl, calls } = transport({ releases: [original, release(52)], gitObjects });
  const verifications = [];
  const options = {
    ...input,
    fetchImpl,
    batch,
    selectionPath: join(batchRoot, 'candidate.json'),
    stagePath: join(batchRoot, 'stage.json'),
    materialsParent,
    sourceRevision: coremailSourceRevision,
    targets: ['linux-arm64'],
    trust: { evidence: 'native', closureKeyId, officialIndexSpkiSha256, officialIndexChannel: channel },
    digestReleaseLock: releaseLockDigest,
    async verifyClosure({ lock, target, directory }) {
      assert.deepEqual(readdirSync(directory).sort(), ['coremail-unix.tgz', 'coremail-win.zip']);
      assert.deepEqual(readFileSync(join(directory, 'coremail-unix.tgz')), unix);
      assert.deepEqual(readFileSync(join(directory, 'coremail-win.zip')), windows);
      verifications.push({ lock, target, directory });
      return {
        keyId: closureKeyId,
        result: {
          schema: 'coremail-forge-verification-v1',
          status: 'verified',
          target,
          evidence: 'native',
          release_id: original.id,
          version: '9.10.3',
          lock_sha256: releaseLockDigest(lock),
          closure_sha256: 'd'.repeat(64),
          runtime: { official_index: {
            index_sha256: 'e'.repeat(64), key_id: 'f'.repeat(64), spki_sha256: officialIndexSpkiSha256, channel,
          } },
        },
      };
    },
  };
  return { options, calls, gitObjects, verifications, batchRoot, batchStore: cli.directory,
    lockPath: join(batchRoot, 'release-lock.json'), unix, windows };
}

test('the private-test CLI reuses a sealed batch even without access to GitHub', async (t) => {
  const { options, batchStore, lockPath } = await releaseLockFixture(t, 'development');
  let proof;
  const sealed = await recordCoremailReleaseLock({ ...options, async verifyClosure(context) {
    proof = await options.verifyClosure(context);
    return proof;
  } });
  const bytes = readFileSync(lockPath);
  const dataModule = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  // Supply the same isolated signer and files to the real selector command.
  const context = dataModule(`
    import { createHash } from 'node:crypto';
    export async function loadCoremailBuildContext() {
      return { batchStore: ${JSON.stringify(batchStore)}, lockPath: ${JSON.stringify(lockPath)}, release: {
        ...${JSON.stringify(options)},
        digestReleaseLock: (lock) => createHash('sha256').update(JSON.stringify(lock)).digest('hex'),
        verifyClosure: () => (${JSON.stringify(proof)}),
      } };
    }
  `);
  const shim = dataModule(`
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier === './coremail-build-context.mjs') return { url: ${JSON.stringify(context)}, shortCircuit: true };
      return nextResolve(specifier, context);
    } });
    globalThis.fetch = () => process.exit(42);
  `);
  const args = [
    '--import', shim, selector, '--repository-id', String(input.repositoryId), '--batch-store', batchStore,
    '--tag', batch.tag, '--corp', String(batch.privateBuild), '--source-commit', batch.sourceCommit, '--record-lock',
  ];
  const env = { HELUO_COREMAIL_BUILD_MODE: 'private-test', GITHUB_ACTIONS: 'true', SystemRoot: process.env.SystemRoot };
  const run = (approval) => execute(process.execPath, args, {
    env: { ...env, ...(approval && { HELUO_COREMAIL_RELEASE_LOCK_SHA256: approval }) }, timeout: 12_000,
  });
  await assert.rejects(run(), { stderr: /^COREMAIL_LOCK_EXISTS:/u });
  await assert.rejects(run('0'.repeat(64)), { stderr: /^COREMAIL_LOCK_INVALID:/u });
  const { stdout, stderr } = await run(sealed.digest);
  assert.equal(stderr, '');
  assert.deepEqual(JSON.parse(stdout), { selected: true, assetCount: 2, verified: true, lockSha256: sealed.digest });
  assert.deepEqual(readFileSync(lockPath), bytes);
});

test('release lock records signer-verified native materials and verifies the same batch offline', async (t) => {
  const { options, calls, verifications, lockPath, unix, windows } = await releaseLockFixture(t);
  options.targets.push('linux-x64', 'windows-arm64-employee-web');
  const recorded = await recordCoremailReleaseLock({ ...options, sourceRevision: undefined });
  const bytes = readFileSync(lockPath);
  assert.deepEqual(JSON.parse(bytes), recorded.lock);
  assert.equal(recorded.digest, digestOfBytes(bytes));
  assert.equal(recorded.lock.schema, 'heluo-coremail-release-lock/1');
  assert.deepEqual(recorded.lock.batch, batch);
  assert.equal(recorded.lock.sourceRevision, coremailSourceRevision);
  assert.equal(recorded.lock.evidence, 'native');
  assert.equal(recorded.lock.upstreamLockSha256, releaseLockDigest(verifications[0].lock));
  const selection = JSON.parse(readFileSync(options.selectionPath, 'utf8'));
  assert.deepEqual(recorded.lock.release, {
    repositoryId: 41,
    releaseId: 51,
    tag: 'v9.10.3',
    publishedAt: '2026-12-01T01:02:03.000Z',
    resolvedAt: selection.resolvedAt,
    metadataSha256: selection.metadataSha256,
  });
  assert.deepEqual(recorded.lock.assets, [
    { id: 61, name: 'coremail-unix.tgz', bytes: unix.length, sha256: digestOfBytes(unix), declaredSha256: digestOfBytes(unix) },
    { id: 62, name: 'coremail-win.zip', bytes: windows.length, sha256: digestOfBytes(windows), declaredSha256: null },
  ]);
  assert.deepEqual(recorded.lock.closures, options.targets.map((target) => ({
    target,
    closureSha256: 'd'.repeat(64),
    keyId: closureKeyId,
    officialIndex: { sha256: 'e'.repeat(64), keyId: 'f'.repeat(64), spkiSha256: officialIndexSpkiSha256, channel: 'production' },
  })));
  assert.doesNotMatch(bytes.toString(), /https:\/\/|restricted notes|synthetic-read-key/u);
  assert.deepEqual(calls, [api, api + '/releases/51', coremailTagEndpoint]);
  assert.deepEqual(verifications.map(({ target }) => target), options.targets);
  assert.deepEqual(await recorded.readAsset(61, readAssetBytes), unix);
  assert.deepEqual(await recorded.readAsset(62, readAssetBytes), windows);
  if (process.platform !== 'win32') assert.equal(statSync(lockPath).mode & 0o777, 0o600);

  const offline = {
    ...options, repositoryUrl: undefined, token: undefined, expectedDigest: recorded.digest,
  };
  const verified = await verifyCoremailReleaseLock(offline);
  assert.deepEqual(verified.lock, recorded.lock);
  assert.equal(verified.digest, recorded.digest);
  assert.deepEqual(verifications.map(({ target }) => target), [...options.targets, ...options.targets]);
  assert.deepEqual(await verified.readAsset(61, readAssetBytes), unix);
  assert.deepEqual(await verified.readAsset(62, readAssetBytes), windows);
  assert.deepEqual(calls, [api, api + '/releases/51', coremailTagEndpoint]);
  assert.deepEqual(readdirSync(options.materialsParent), []);
  assert.deepEqual(readFileSync(lockPath), bytes);
});

test('a development index is accepted only with its explicit native trust policy', async (t) => {
  const { options } = await releaseLockFixture(t);
  const verifyClosure = async (input) => {
    const proof = await options.verifyClosure(input);
    proof.result.runtime.official_index.channel = 'development';
    return proof;
  };
  const trust = { ...options.trust, officialIndexChannel: 'development' };
  const recorded = await recordCoremailReleaseLock({ ...options, trust, verifyClosure });
  assert.equal(recorded.lock.closures[0].officialIndex.channel, 'development');
  const approval = { ...options, verifyClosure, expectedDigest: recorded.digest };
  await assert.rejects(verifyCoremailReleaseLock(approval), { code: 'COREMAIL_LOCK_INVALID' });
  assert.equal((await verifyCoremailReleaseLock({ ...approval, trust })).digest, recorded.digest);
});

test('native release lock resolves an annotated tag and rejects a different source revision', async (t) => {
  const { options, calls, gitObjects, verifications, lockPath } = await releaseLockFixture(t);
  const annotated = '9'.repeat(40);
  const annotatedEndpoint = `${api}/git/tags/${annotated}`;
  gitObjects[coremailTagEndpoint] = { ref: coremailTagRef, object: { type: 'tag', sha: annotated } };
  gitObjects[annotatedEndpoint] = { sha: annotated, object: coremailCommit };

  await rejects(recordCoremailReleaseLock({ ...options, sourceRevision: batch.sourceCommit }), 'COREMAIL_LOCK_INVALID');
  assert.equal(existsSync(lockPath), false);
  assert.deepEqual(verifications, []);

  calls.length = 0;
  const recorded = await recordCoremailReleaseLock(options);
  assert.equal(recorded.lock.sourceRevision, coremailSourceRevision);
  assert.equal(verifications[0].lock.source_revision, coremailSourceRevision);
  assert.deepEqual(calls, [api, api + '/releases/51', coremailTagEndpoint, annotatedEndpoint]);
});

test('release lock rejects malformed gate options and upstream digest without publishing a file', async (t) => {
  const { options, verifications, batchRoot, lockPath } = await releaseLockFixture(t);
  const initialEntries = readdirSync(batchRoot);
  for (const [name, patch] of [
    ['malformed revision', { sourceRevision: 'A'.repeat(40) }],
    ['empty target set', { targets: [] }],
    ['duplicate target', { targets: ['linux-arm64', 'linux-arm64'] }],
    ['unknown target', { targets: ['darwin-arm64'] }],
    ['Windows arm64 without the employee Web qualifier', { targets: ['windows-arm64'] }],
    ['native without official pin', { trust: { evidence: 'native', closureKeyId } }],
    ['invalid upstream lock digest', { digestReleaseLock: () => 'invalid-digest' }],
  ]) {
    await t.test(name, async () => {
      await rejects(recordCoremailReleaseLock({ ...options, ...patch }), 'COREMAIL_LOCK_INVALID');
      assert.equal(existsSync(lockPath), false);
      assert.deepEqual(readdirSync(batchRoot), initialEntries);
      assert.deepEqual(readdirSync(options.materialsParent), []);
    });
  }
  assert.deepEqual(verifications, []);
});

test('release lock requires same-directory batch receipts and intact staged originals', async (t) => {
  const { options, verifications, batchRoot, lockPath, unix } = await releaseLockFixture(t);
  const foreignStage = join(options.materialsParent, 'stage.json');
  const stage = readFileSync(options.stagePath);
  writeFileSync(foreignStage, stage);
  await rejects(recordCoremailReleaseLock({ ...options, stagePath: foreignStage }), 'COREMAIL_LOCK_INVALID');
  assert.equal(existsSync(lockPath), false);
  assert.equal(existsSync(join(options.materialsParent, 'release-lock.json')), false);
  assert.deepEqual(readFileSync(foreignStage), stage);
  rmSync(foreignStage);

  writeFileSync(options.stagePath, '{');
  await rejects(recordCoremailReleaseLock(options), 'COREMAIL_STAGE_INVALID');
  assert.equal(existsSync(lockPath), false);
  writeFileSync(options.stagePath, stage);

  const [asset] = JSON.parse(stage).assets;
  writeFileSync(join(batchRoot, asset.file), Buffer.alloc(unix.length));
  await rejects(recordCoremailReleaseLock(options), 'COREMAIL_STAGE_ASSET_INVALID');
  assert.equal(existsSync(lockPath), false);
  assert.deepEqual(verifications, []);
  assert.deepEqual(readdirSync(options.materialsParent), []);
});

test('release lock refuses publication when an original changes during closure verification', async (t) => {
  const { options, verifications, batchRoot, lockPath, unix } = await releaseLockFixture(t);
  const initialEntries = readdirSync(batchRoot);
  const [asset] = JSON.parse(readFileSync(options.stagePath, 'utf8')).assets;
  const original = join(batchRoot, asset.file);
  const replacement = Buffer.alloc(unix.length);
  const unrelatedMaterial = join(options.materialsParent, 'unrelated');
  writeFileSync(unrelatedMaterial, 'keep');
  await rejects(recordCoremailReleaseLock({
    ...options,
    async verifyClosure(context) {
      const proof = await options.verifyClosure(context);
      writeFileSync(original, replacement);
      assert.deepEqual(readFileSync(join(context.directory, 'coremail-unix.tgz')), unix);
      return proof;
    },
  }), 'COREMAIL_STAGE_ASSET_INVALID');
  assert.equal(verifications.length, 1);
  assert.equal(existsSync(lockPath), false);
  assert.deepEqual(readFileSync(original), replacement);
  assert.deepEqual(readdirSync(batchRoot), initialEntries);
  assert.deepEqual(readdirSync(options.materialsParent), ['unrelated']);
  assert.equal(readFileSync(unrelatedMaterial, 'utf8'), 'keep');
});

test('release lock publishes nothing after a signer rejects or returns an unbound receipt', async (t) => {
  const { options, lockPath, batchRoot } = await releaseLockFixture(t);
  const initialEntries = readdirSync(batchRoot);
  const invalidProofs = [
    ['different signature key', (proof) => { proof.keyId = '0'.repeat(64); }],
    ['wrong target', ({ result }) => { result.target = 'linux-x64'; }],
    ['wrong release ID', ({ result }) => { result.release_id += 1; }],
    ['wrong release version', ({ result }) => { result.version = '9.10.4'; }],
    ['wrong signed lock', ({ result }) => { result.lock_sha256 = '0'.repeat(64); }],
    ['synthetic evidence at a native gate', ({ result }) => { result.evidence = 'synthetic'; }],
    ['unapproved official index key', ({ result }) => { result.runtime.official_index.spki_sha256 = '0'.repeat(64); }],
    ['development index at a native gate', ({ result }) => { result.runtime.official_index.channel = 'development'; }],
    ['missing native official index', ({ result }) => { delete result.runtime.official_index; }],
  ];
  for (const [name, alterProof] of invalidProofs) {
    await t.test(name, async () => {
      await rejects(recordCoremailReleaseLock({
        ...options,
        async verifyClosure(context) {
          const proof = await options.verifyClosure(context);
          alterProof(proof);
          return proof;
        },
      }), 'COREMAIL_LOCK_INVALID');
      assert.equal(existsSync(lockPath), false);
      assert.deepEqual(readdirSync(batchRoot), initialEntries);
      assert.deepEqual(readdirSync(options.materialsParent), []);
    });
  }
  await rejects(recordCoremailReleaseLock({
    ...options,
    async verifyClosure() { throw new Error('verifier refused at https://mail.corp.example'); },
  }), 'COREMAIL_LOCK_VERIFICATION_FAILED');
  assert.equal(existsSync(lockPath), false);
  assert.deepEqual(readdirSync(batchRoot), initialEntries);
  assert.deepEqual(readdirSync(options.materialsParent), []);
});

test('release lock preserves synthetic evidence and rejects it under native trust offline', async (t) => {
  const { options, calls, verifications, lockPath } = await releaseLockFixture(t);
  const synthetic = {
    ...options,
    trust: { evidence: 'synthetic', closureKeyId },
    async verifyClosure(context) {
      const proof = await options.verifyClosure(context);
      proof.result.evidence = 'synthetic';
      delete proof.result.runtime;
      return proof;
    },
  };
  const recorded = await recordCoremailReleaseLock(synthetic);
  const bytes = readFileSync(lockPath);
  assert.equal(recorded.lock.evidence, 'synthetic');
  assert.deepEqual(recorded.lock.closures, [{ target: 'linux-arm64', closureSha256: 'd'.repeat(64), keyId: closureKeyId }]);
  calls.length = 0;
  await rejects(verifyCoremailReleaseLock({ ...options, expectedDigest: recorded.digest }), 'COREMAIL_LOCK_INVALID');
  assert.equal(verifications.length, 1);
  const verified = await verifyCoremailReleaseLock({ ...synthetic, expectedDigest: recorded.digest });
  assert.equal(verified.digest, recorded.digest);
  assert.equal(verifications.length, 2);
  assert.deepEqual(calls, []);
  assert.deepEqual(readFileSync(lockPath), bytes);
});

test('release lock rejects an unapproved digest, changed payload, signer drift, and modified staged bytes offline', async (t) => {
  const { options, calls, verifications, batchRoot, lockPath, unix } = await releaseLockFixture(t);
  const recorded = await recordCoremailReleaseLock(options);
  const original = readFileSync(lockPath);
  const offline = { ...options, repositoryUrl: undefined, token: undefined, expectedDigest: recorded.digest };
  calls.length = 0;
  for (const expectedDigest of [undefined, 'malformed', '0'.repeat(64)]) {
    await rejects(verifyCoremailReleaseLock({ ...offline, expectedDigest }), 'COREMAIL_LOCK_INVALID');
  }
  const nestedAsset = JSON.stringify({ ...recorded.lock, assets: [
    { ...recorded.lock.assets[0], name: 'nested/file.tgz' }, ...recorded.lock.assets.slice(1),
  ] });
  writeFileSync(lockPath, nestedAsset);
  await assert.rejects(verifyCoremailReleaseLock({ ...offline,
    expectedDigest: createHash('sha256').update(nestedAsset).digest('hex'),
  }), { code: 'COREMAIL_LOCK_INVALID', message: /asset names must be portable file names/u });
  for (const rewritten of [
    original.toString() + '\n',
    JSON.stringify(Object.fromEntries(Object.entries(recorded.lock).reverse())),
  ]) {
    assert.deepEqual(JSON.parse(rewritten), recorded.lock);
    writeFileSync(lockPath, rewritten);
    await rejects(verifyCoremailReleaseLock(offline), 'COREMAIL_LOCK_INVALID');
    assert.equal(readFileSync(lockPath, 'utf8'), rewritten);
  }
  const changed = { ...recorded.lock, sourceRevision: '0'.repeat(40) };
  writeFileSync(lockPath, JSON.stringify(changed));
  await rejects(verifyCoremailReleaseLock(offline), 'COREMAIL_LOCK_INVALID');
  assert.deepEqual(JSON.parse(readFileSync(lockPath)), changed);
  writeFileSync(lockPath, '{');
  await rejects(verifyCoremailReleaseLock(offline), 'COREMAIL_LOCK_INVALID');
  assert.equal(readFileSync(lockPath, 'utf8'), '{');
  writeFileSync(lockPath, original);
  assert.equal(verifications.length, 1);

  await rejects(verifyCoremailReleaseLock({
    ...offline,
    async verifyClosure(context) {
      const proof = await options.verifyClosure(context);
      proof.result.closure_sha256 = '0'.repeat(64);
      return proof;
    },
  }), 'COREMAIL_LOCK_INVALID');
  assert.equal(verifications.length, 2);

  const [asset] = JSON.parse(readFileSync(options.stagePath, 'utf8')).assets;
  writeFileSync(join(batchRoot, asset.file), Buffer.alloc(unix.length));
  await rejects(verifyCoremailReleaseLock(offline), 'COREMAIL_STAGE_ASSET_INVALID');
  await rejects(recorded.readAsset(61, readAssetBytes), 'COREMAIL_STAGE_ASSET_INVALID');
  assert.equal(verifications.length, 2);
  assert.deepEqual(calls, []);
  assert.deepEqual(readFileSync(lockPath), original);
  assert.deepEqual(readdirSync(options.materialsParent), []);
});

test('release lock detects staged originals changed during offline closure verification', async (t) => {
  const { options, calls, verifications, batchRoot, lockPath, unix } = await releaseLockFixture(t);
  const recorded = await recordCoremailReleaseLock(options);
  const lockBytes = readFileSync(lockPath);
  const [asset] = JSON.parse(readFileSync(options.stagePath, 'utf8')).assets;
  const original = join(batchRoot, asset.file);
  const replacement = Buffer.alloc(unix.length);
  calls.length = 0;

  await rejects(verifyCoremailReleaseLock({
    ...options, repositoryUrl: undefined, token: undefined, expectedDigest: recorded.digest,
    async verifyClosure(context) {
      const proof = await options.verifyClosure(context);
      writeFileSync(original, replacement);
      assert.deepEqual(readFileSync(join(context.directory, 'coremail-unix.tgz')), unix);
      return proof;
    },
  }), 'COREMAIL_STAGE_ASSET_INVALID');
  assert.equal(verifications.length, 2);
  assert.deepEqual(readFileSync(original), replacement);
  assert.deepEqual(readFileSync(lockPath), lockBytes);
  assert.deepEqual(calls, []);
  assert.deepEqual(readdirSync(options.materialsParent), []);
});

test('release lock detects its approved file changed during offline closure verification', async (t) => {
  const { options, calls, verifications, lockPath } = await releaseLockFixture(t);
  const recorded = await recordCoremailReleaseLock(options);
  const rewritten = readFileSync(lockPath, 'utf8') + '\n';
  calls.length = 0;

  await rejects(verifyCoremailReleaseLock({
    ...options, repositoryUrl: undefined, token: undefined, expectedDigest: recorded.digest,
    async verifyClosure(context) {
      const proof = await options.verifyClosure(context);
      writeFileSync(lockPath, rewritten);
      return proof;
    },
  }), 'COREMAIL_LOCK_INVALID');
  assert.equal(verifications.length, 2);
  assert.equal(readFileSync(lockPath, 'utf8'), rewritten);
  assert.deepEqual(calls, []);
  assert.deepEqual(readdirSync(options.materialsParent), []);
});

test('release lock keeps the first complete result when concurrent recorders race', async (t) => {
  const { options, lockPath, batchRoot } = await releaseLockFixture(t);
  const initialEntries = readdirSync(batchRoot);
  const bothStarted = Promise.withResolvers();
  const timeout = setTimeout(() => bothStarted.reject(new Error('both signers must reach the write race')), 3_000);
  const closureDigests = ['0'.repeat(64), '1'.repeat(64)];
  let participants = 0;
  const results = await Promise.allSettled(closureDigests.map((closureDigest) =>
    recordCoremailReleaseLock({
      ...options,
      async verifyClosure(context) {
        const proof = await options.verifyClosure(context);
        participants += 1;
        if (participants === 2) bothStarted.resolve();
        await bothStarted.promise;
        proof.result.closure_sha256 = closureDigest;
        return proof;
      },
    }))).finally(() => clearTimeout(timeout));
  assert.equal(participants, 2);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  const winner = results.findIndex(({ status }) => status === 'fulfilled');
  const loser = results[1 - winner];
  assert.equal(loser.status, 'rejected');
  await rejects(Promise.reject(loser.reason), 'COREMAIL_LOCK_EXISTS');
  const bytes = readFileSync(lockPath);
  const stored = JSON.parse(bytes);
  assert.deepEqual(stored, results[winner].value.lock);
  assert.equal(stored.closures[0].closureSha256, closureDigests[winner]);
  assert.deepEqual(readdirSync(batchRoot).sort(), [...initialEntries, 'release-lock.json'].sort());
  assert.deepEqual(readdirSync(options.materialsParent), []);

  await rejects(recordCoremailReleaseLock({ ...options, verifyClosure: assert.fail }), 'COREMAIL_LOCK_EXISTS');
  assert.deepEqual(readFileSync(lockPath), bytes);
});

test('asset staging streams both binary responses and publishes a batch receipt after a pinned recheck', async (t) => {
  const cli = selectionCli(t);
  const { original, unix, windows, transfers } = assetTransferFixture();
  await cli.run('--record-selection', cli.path, { releases: [original] });
  const selection = readFileSync(cli.path);
  cli.calls();

  const stage = join(cli.directory, 'stage.json');
  await cli.run('--resume-selection', cli.path, { stage, releases: [original, release(52)], transfers });
  assert.deepEqual(cli.calls(), [
    api, api + '/releases/51', downloadById(61), downloadById(62), downloadObject, api, api + '/releases/51',
  ]);
  const receiptBytes = readFileSync(stage, 'utf8');
  const receipt = JSON.parse(receiptBytes);
  assert.equal(receipt.schema, 'heluo-coremail-asset-staging/1');
  assert.deepEqual(receipt.batch, batch);
  assert.equal(receipt.repositoryId, input.repositoryId);
  assert.equal(receipt.releaseId, 51);
  assert.equal(receipt.metadataSha256, JSON.parse(selection).metadataSha256);
  assert.deepEqual(receipt.assets.map(({ assetId, bytes, sha256, declaredSha256 }) => ({ assetId, bytes, sha256, declaredSha256 })), [
    { assetId: 61, bytes: unix.length, sha256: digestOfBytes(unix), declaredSha256: digestOfBytes(unix) },
    { assetId: 62, bytes: windows.length, sha256: digestOfBytes(windows), declaredSha256: null },
  ]);
  for (const [i, payload] of [unix, windows].entries()) {
    const file = join(cli.directory, receipt.assets[i].file);
    assert.deepEqual(readFileSync(file), payload);
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  }
  if (process.platform !== 'win32') assert.equal(statSync(stage).mode & 0o777, 0o600);
  assert.doesNotMatch(receiptBytes, /https:\/\/|coremail-(win\.zip|unix\.tgz)|temporary-fixture|synthetic-read-key/u);
  assert.deepEqual(readFileSync(cli.path), selection);
  await refusedSelection(cli.run('--resume-selection', cli.path, { stage }), 'COREMAIL_STAGE_EXISTS');
  assert.deepEqual(cli.calls(), []);
  assert.equal(readFileSync(stage, 'utf8'), receiptBytes);
});

test('restored staged originals verify from a new batch directory by pinned ID and without downloads', async (t) => {
  const cli = selectionCli(t);
  const { original, transfers } = assetTransferFixture();
  const prepared = join(cli.directory, 'prepared');
  mkdirSync(prepared);
  const selection = join(prepared, 'candidate.json');
  const stage = join(prepared, 'stage.json');
  await cli.run('--record-selection', selection, { releases: [original] });
  await cli.run('--resume-selection', selection, { stage, releases: [original], transfers });
  cli.calls();
  const { assets } = JSON.parse(readFileSync(stage, 'utf8'));
  const names = ['candidate.json', 'stage.json', ...assets.map(({ file }) => file)];
  const recorded = names.map((name) => readFileSync(join(prepared, name)));
  const batchRoot = join(cli.directory, batch.tag, `corp.${batch.privateBuild}`, batch.sourceCommit);
  mkdirSync(join(cli.directory, batch.tag, `corp.${batch.privateBuild}`), { recursive: true });
  renameSync(prepared, batchRoot);

  const recovered = join(batchRoot, 'candidate.json');
  const verify = join(batchRoot, 'stage.json');
  await cli.run('--resume-selection', recovered, { verify, releases: [original, release(52)] });
  assert.deepEqual(cli.calls(), [api, api + '/releases/51']);
  assert.deepEqual(names.map((name) => readFileSync(join(batchRoot, name))), recorded);

  const drift = { ...original, assets: [{ ...original.assets[0], name: 'replacement.zip' }, original.assets[1]] };
  await refusedSelection(cli.run('--resume-selection', recovered, { verify, releases: [drift, release(52)] }),
    'COREMAIL_CANDIDATE_CHANGED');
  assert.deepEqual(cli.calls(), [api, api + '/releases/51']);
});

test('the controlled batch CLI prepares and then verifies the same batch as Latest advances', async (t) => {
  const cli = selectionCli(t);
  const { original, transfers } = assetTransferFixture();
  const advanced = release(52, { assets: original.assets });
  const batchRoot = join(cli.directory, batch.tag, 'corp.2', batch.sourceCommit);
  await cli.run('--batch-store', cli.directory, { releases: [original], transfers, batchResult: { staged: true } });
  assert.deepEqual(cli.calls(), [
    api, api + '/releases/latest', api, api + '/releases/51',
    downloadById(61), downloadById(62), downloadObject, api, api + '/releases/51',
  ]);
  const selection = join(batchRoot, 'candidate.json');
  const stage = join(batchRoot, 'stage.json');
  const recordedSelection = readFileSync(selection);
  const recordedStage = readFileSync(stage);
  const originals = JSON.parse(recordedStage).assets.map(({ file }) => join(batchRoot, file));
  const recordedOriginals = originals.map((file) => readFileSync(file));
  assert.equal(JSON.parse(recordedSelection).releaseId, 51);

  await cli.run('--batch-store', cli.directory, { releases: [original, advanced], batchResult: { verified: true } });
  assert.deepEqual(cli.calls(), [api, api + '/releases/51']);
  assert.deepEqual(readFileSync(selection), recordedSelection);
  assert.deepEqual(readFileSync(stage), recordedStage);
  assert.deepEqual(originals.map((file) => readFileSync(file)), recordedOriginals);

  await cli.run('--batch-store', cli.directory, {
    build: { ...batch, privateBuild: 3 }, releases: [original, advanced], transfers, batchResult: { staged: true },
  });
  const nextSelection = join(cli.directory, batch.tag, 'corp.3', batch.sourceCommit, 'candidate.json');
  assert.equal(JSON.parse(readFileSync(nextSelection)).releaseId, 52);
  assert.equal(cli.calls().filter((url) => url.endsWith('/releases/latest')).length, 1);
  assert.deepEqual(readFileSync(selection), recordedSelection);
});

test('a controlled signing reader uses the original names and verifies the bytes it consumes', async (t) => {
  const cli = selectionCli(t);
  const { original, unix, windows, transfers } = assetTransferFixture();
  const stagePath = join(cli.directory, 'stage.json');
  await cli.run('--record-selection', cli.path, { releases: [original] });
  await cli.run('--resume-selection', cli.path, { stage: stagePath, releases: [original], transfers });
  const { fetchImpl, calls } = transport({ releases: [original, release(52)] });
  const options = { ...input, fetchImpl, batch, selectionPath: cli.path, stagePath };
  const prepared = await verifyCoremailStagedBatch(options);
  assert.deepEqual(calls, [api, api + '/releases/51']);
  assert.deepEqual(prepared.batch, batch);
  assert.equal(prepared.release.releaseId, 51);
  assert.equal(prepared.release.tag, original.tag_name);
  assert.deepEqual(prepared.assets, [
    { id: 61, name: 'coremail-unix.tgz', bytes: unix.length, sha256: digestOfBytes(unix), declaredSha256: digestOfBytes(unix) },
    { id: 62, name: 'coremail-win.zip', bytes: windows.length, sha256: digestOfBytes(windows), declaredSha256: null },
  ]);
  const materialParent = join(cli.directory, 'signing');
  mkdirSync(materialParent);
  const receipt = await prepared.withSigningMaterials(materialParent, async (directory) => {
    assert.deepEqual(readdirSync(directory).sort(), ['coremail-unix.tgz', 'coremail-win.zip']);
    assert.deepEqual(readFileSync(join(directory, 'coremail-unix.tgz')), unix);
    assert.deepEqual(readFileSync(join(directory, 'coremail-win.zip')), windows);
    return { accepted: true };
  });
  assert.deepEqual(receipt, { accepted: true });
  assert.deepEqual(readdirSync(materialParent), []);
  const signerError = new Error('the signer refused the batch');
  await assert.rejects(prepared.withSigningMaterials(materialParent, async () => { throw signerError; }),
    (error) => error === signerError);
  assert.deepEqual(readdirSync(materialParent), []);
  await rejects(prepared.withSigningMaterials(fileURLToPath(new URL('../', import.meta.url)), assert.fail),
    'COREMAIL_RELEASE_CONFIG');
  const collect = async (source) => {
    const chunks = [];
    for await (const bytes of source) chunks.push(bytes);
    return Buffer.concat(chunks);
  };
  assert.deepEqual(await prepared.readAsset(61, collect), unix);
  assert.deepEqual(await prepared.readAsset(62, collect), windows);
  await rejects(prepared.readAsset(99, collect), 'COREMAIL_STAGE_INVALID');
  let incomplete;
  await rejects(prepared.readAsset(61, async (source) => {
    incomplete = source;
    assert.deepEqual((await source.next()).value, unix);
    return 'partial result';
  }), 'COREMAIL_STAGE_ASSET_INVALID');
  assert.equal((await incomplete.next()).done, true);
  assert.deepEqual(await prepared.readAsset(61, collect), unix);
  const refusal = new Error('the reader rejected its signature');
  await assert.rejects(prepared.readAsset(61, async (source) => {
    assert.deepEqual((await source.next()).value, unix);
    throw refusal;
  }), (error) => error === refusal);

  const { assets } = JSON.parse(readFileSync(stagePath, 'utf8'));
  const replaced = join(cli.directory, assets[1].file);
  const wrongBytes = Buffer.alloc(windows.length);
  writeFileSync(replaced, wrongBytes);
  await rejects(prepared.readAsset(62, collect), 'COREMAIL_STAGE_ASSET_INVALID');
  await rejects(prepared.withSigningMaterials(materialParent, assert.fail), 'COREMAIL_STAGE_ASSET_INVALID');
  assert.deepEqual(readdirSync(materialParent), []);
  assert.deepEqual(calls, [api, api + '/releases/51']);
  await rejects(verifyCoremailStagedBatch(options), 'COREMAIL_STAGE_ASSET_INVALID');
  writeFileSync(replaced, windows);
  assert.deepEqual(await prepared.readAsset(62, collect), windows);
  await rejects(verifyCoremailStagedBatch({ ...options, stagePath: join(cli.directory, 'missing.json') }), 'COREMAIL_STAGE_INVALID');
});

test('signing materials reject nonportable or aliased original names before handing off', async (t) => {
  for (const name of ['NUL.zip', 'coremail-win.zip.', 'COREMAIL-UNIX.TGZ']) {
    await t.test(name, async (t) => {
      const cli = selectionCli(t);
      const { original, transfers } = assetTransferFixture();
      original.assets.find(({ id }) => id === 62).name = name;
      const stagePath = join(cli.directory, 'stage.json');
      await cli.run('--record-selection', cli.path, { releases: [original] });
      await cli.run('--resume-selection', cli.path, { stage: stagePath, releases: [original], transfers });
      const { fetchImpl } = transport({ releases: [original] });
      const verified = await verifyCoremailStagedBatch({ ...input, fetchImpl, batch, selectionPath: cli.path, stagePath });
      const materialParent = join(cli.directory, 'signing');
      mkdirSync(materialParent);
      await rejects(verified.withSigningMaterials(materialParent, assert.fail), 'COREMAIL_SIGNING_INPUT_INVALID');
      assert.deepEqual(readdirSync(materialParent), []);
    });
  }
});

test('the controlled batch CLI resumes after a transfer failure without choosing Latest again', async (t) => {
  const cli = selectionCli(t);
  const { original, transfers } = assetTransferFixture();
  const batchRoot = join(cli.directory, batch.tag, 'corp.2', batch.sourceCommit);
  await refusedSelection(cli.run('--batch-store', cli.directory, { releases: [original] }), 'COREMAIL_ASSET_TRANSFER_FAILED');
  assert.deepEqual(readdirSync(batchRoot), ['candidate.json']);
  const path = join(batchRoot, 'candidate.json');
  const selection = readFileSync(path);
  cli.calls();

  await cli.run('--batch-store', cli.directory, {
    releases: [original, release(52)], transfers, batchResult: { staged: true },
  });
  assert.deepEqual(cli.calls(), [
    api, api + '/releases/51', downloadById(61), downloadById(62), downloadObject, api, api + '/releases/51',
  ]);
  assert.deepEqual(readFileSync(path), selection);
});

test('the controlled batch CLI reuses the winning selection after two processes race', async (t) => {
  const cli = selectionCli(t);
  const { original, transfers } = assetTransferFixture();
  const advanced = release(52, { assets: original.assets });
  const results = await Promise.allSettled([original, advanced].map((candidate, index) =>
    cli.run('--batch-store', cli.directory, {
      releases: [candidate], transfers, participant: ['one', 'two'][index], batchResult: { staged: true },
    })));
  const winner = results.findIndex(({ status }) => status === 'fulfilled');
  assert.notEqual(winner, -1);
  const loser = results[1 - winner];
  assert.equal(loser.status, 'rejected');
  await refusedSelection(Promise.reject(loser.reason), 'COREMAIL_SELECTION_EXISTS');
  const batchRoot = join(cli.directory, batch.tag, 'corp.2', batch.sourceCommit);
  const selection = readFileSync(join(batchRoot, 'candidate.json'));
  const stage = readFileSync(join(batchRoot, 'stage.json'));
  const selectedId = [original, advanced][winner].id;
  assert.equal(JSON.parse(selection).releaseId, selectedId);
  assert.equal(JSON.parse(stage).releaseId, selectedId);
  assert.equal(cli.calls().filter((url) => url === downloadById(61)).length, 1);

  await cli.run('--batch-store', cli.directory, {
    releases: [original, advanced], batchResult: { verified: true },
  });
  assert.deepEqual(cli.calls(), [api, api + '/releases/' + selectedId]);
  assert.deepEqual(readFileSync(join(batchRoot, 'candidate.json')), selection);
  assert.deepEqual(readFileSync(join(batchRoot, 'stage.json')), stage);
});

test('the controlled batch CLI refuses incomplete durable state and unauthorized store paths before upstream access', async (t) => {
  const cli = selectionCli(t);
  const batchRoot = join(cli.directory, batch.tag, 'corp.2', batch.sourceCommit);
  const stage = join(batchRoot, 'stage.json');
  mkdirSync(batchRoot, { recursive: true });
  writeFileSync(stage, '{}');
  await refusedSelection(cli.run('--batch-store', cli.directory), 'COREMAIL_SELECTION_INVALID');
  assert.deepEqual(readdirSync(batchRoot), ['stage.json']);
  writeFileSync(join(batchRoot, 'candidate.json'), '{}');
  const selection = join(batchRoot, 'candidate.json');
  await refusedSelection(cli.run('--batch-store', cli.directory), 'COREMAIL_SELECTION_INVALID');
  rmSync(selection);
  rmSync(stage);
  const orphan = join(batchRoot, '.coremail-stage-orphan');
  mkdirSync(orphan);
  await refusedSelection(cli.run('--batch-store', cli.directory), 'COREMAIL_SELECTION_INVALID');
  assert.deepEqual(readdirSync(batchRoot), ['.coremail-stage-orphan']);

  const checkout = fileURLToPath(new URL('../', import.meta.url));
  for (const store of [checkout, join(cli.directory, 'not-provisioned'), '.']) {
    await refusedSelection(cli.run('--batch-store', store, { cwd: cli.directory }), 'COREMAIL_RELEASE_CONFIG');
  }
  await refusedSelection(cli.run('--batch-store', cli.directory, { extraArgs: ['--record-selection', cli.path] }),
    'COREMAIL_RELEASE_CONFIG');
  assert.deepEqual(cli.calls(), []);
});

test('the controlled batch CLI rejects repeated input before allocating storage or reading GitHub', async (t) => {
  const cli = selectionCli(t);
  const store = join(cli.directory, 'store');
  const other = join(cli.directory, 'other');
  mkdirSync(store);
  mkdirSync(other);
  for (const extraArgs of [
    ['--batch-store', other],
    ['--tag=v1.2.4'],
    ['--corp=3'],
    [`--source-commit=${'b'.repeat(40)}`],
    [`--repository-id=${input.repositoryId + 1}`],
  ]) {
    await refusedSelection(cli.run('--batch-store', store, { extraArgs }), 'COREMAIL_RELEASE_CONFIG');
  }
  assert.deepEqual(readdirSync(store), []);
  assert.deepEqual(readdirSync(other), []);
  assert.deepEqual(cli.calls(), []);
});

test('the controlled batch CLI rejects linked store paths and batch directories', { skip: process.platform === 'win32' }, async (t) => {
  const cli = selectionCli(t);
  const store = join(cli.directory, 'store');
  const actual = join(cli.directory, 'actual');
  const link = join(cli.directory, 'link');
  mkdirSync(store);
  mkdirSync(actual);
  mkdirSync(join(store, 'nested'));
  symlinkSync(store, link, 'dir');
  symlinkSync(actual, join(store, batch.tag), 'dir');

  await refusedSelection(cli.run('--batch-store', link), 'COREMAIL_RELEASE_CONFIG');
  await refusedSelection(cli.run('--batch-store', join(link, 'nested')), 'COREMAIL_RELEASE_CONFIG');
  await refusedSelection(cli.run('--batch-store', store), 'COREMAIL_BATCH_STORE_INVALID');
  assert.deepEqual(readdirSync(actual), []);
  assert.deepEqual(cli.calls(), []);
});

test('staged asset verification rejects mismatched receipts and incomplete or changed originals', async (t) => {
  const cli = selectionCli(t);
  const { original, windows, transfers } = assetTransferFixture();
  const verify = join(cli.directory, 'stage.json');
  const releases = [original];
  await cli.run('--record-selection', cli.path, { releases });
  await cli.run('--resume-selection', cli.path, { stage: verify, releases, transfers });
  cli.calls();
  const options = { verify, releases };
  const receiptBytes = readFileSync(verify, 'utf8');
  const receipt = JSON.parse(receiptBytes);
  const [first, second] = receipt.assets;
  for (const bad of [
    '{invalid',
    JSON.stringify({ ...receipt, batch: { ...batch, privateBuild: 3 } }),
    JSON.stringify({ ...receipt, metadataSha256: '0'.repeat(64) }),
  ]) {
    writeFileSync(verify, bad);
    await refusedSelection(cli.run('--resume-selection', cli.path, options), 'COREMAIL_STAGE_INVALID');
    assert.deepEqual(cli.calls(), []);
  }
  for (const assets of [
    [first],
    [first, second, { ...second, assetId: 63 }],
    [{ ...first, file: '../asset-61' }, second],
    [first, { ...second, file: '.coremail-stage-other/asset-62' }],
    [{ ...first, declaredSha256: null }, second],
    [{ ...first, sha256: '0'.repeat(64) }, second],
  ]) {
    writeFileSync(verify, JSON.stringify({ ...receipt, assets }));
    await refusedSelection(cli.run('--resume-selection', cli.path, options), 'COREMAIL_STAGE_INVALID');
    assert.deepEqual(cli.calls(), [api, api + '/releases/51']);
  }
  writeFileSync(verify, receiptBytes);
  const file = join(cli.directory, second.file);
  for (const payload of [Buffer.alloc(windows.length), windows.subarray(1)]) {
    writeFileSync(file, payload);
    await refusedSelection(cli.run('--resume-selection', cli.path, options), 'COREMAIL_STAGE_ASSET_INVALID');
    assert.deepEqual(cli.calls(), [api, api + '/releases/51']);
  }
  rmSync(file);
  await refusedSelection(cli.run('--resume-selection', cli.path, options), 'COREMAIL_STAGE_ASSET_INVALID');
  assert.deepEqual(cli.calls(), [api, api + '/releases/51']);
  writeFileSync(file, windows);
  const unrelated = join(cli.directory, second.file.split('/')[0], 'unlisted');
  writeFileSync(unrelated, '');
  await refusedSelection(cli.run('--resume-selection', cli.path, options), 'COREMAIL_STAGE_ASSET_INVALID');
  assert.deepEqual(cli.calls(), [api, api + '/releases/51']);
  rmSync(unrelated);
  await cli.run('--resume-selection', cli.path, options);
  assert.deepEqual(cli.calls(), [api, api + '/releases/51']);
});

test('staged asset verification rejects linked directories and files even when byte content matches', {
  skip: process.platform === 'win32',
}, async (t) => {
  const cli = selectionCli(t);
  const { original, transfers } = assetTransferFixture();
  const verify = join(cli.directory, 'stage.json');
  const releases = [original];
  await cli.run('--record-selection', cli.path, { releases });
  await cli.run('--resume-selection', cli.path, { stage: verify, releases, transfers });
  cli.calls();
  const { assets: [asset] } = JSON.parse(readFileSync(verify, 'utf8'));
  const file = join(cli.directory, asset.file);
  const relocated = join(cli.directory, 'relocated');
  renameSync(file, relocated);
  symlinkSync(relocated, file, 'file');
  await refusedSelection(cli.run('--resume-selection', cli.path, { verify, releases }), 'COREMAIL_STAGE_ASSET_INVALID');
  assert.deepEqual(cli.calls(), [api, api + '/releases/51']);
  rmSync(file);
  renameSync(relocated, file);
  const directory = join(cli.directory, asset.file.split('/')[0]);
  renameSync(directory, relocated);
  symlinkSync(relocated, directory, 'dir');
  await refusedSelection(cli.run('--resume-selection', cli.path, { verify, releases }), 'COREMAIL_STAGE_ASSET_INVALID');
  assert.deepEqual(cli.calls(), [api, api + '/releases/51']);
});

test('staged asset verification requires a selection and a separate read-only action', async (t) => {
  const cli = selectionCli(t);
  const verify = join(cli.directory, 'stage.json');
  const stage = join(cli.directory, 'other.json');
  await refusedSelection(cli.run('--record-selection', cli.path, { verify }), 'COREMAIL_RELEASE_CONFIG');
  await refusedSelection(cli.run('--resume-selection', cli.path, { verify, stage }), 'COREMAIL_RELEASE_CONFIG');
  await refusedSelection(cli.run('--resume-selection', cli.path, { verify }), 'COREMAIL_SELECTION_INVALID');
  const checkout = fileURLToPath(new URL('../package.json', import.meta.url));
  await refusedSelection(cli.run('--resume-selection', cli.path, { verify: checkout }), 'COREMAIL_RELEASE_CONFIG');
  await cli.run('--record-selection', cli.path);
  cli.calls();
  await refusedSelection(cli.run('--resume-selection', cli.path, { verify }), 'COREMAIL_STAGE_INVALID');
  assert.deepEqual(cli.calls(), []);
  assert.equal(existsSync(stage), false);
  assert.equal(existsSync(verify), false);
});

test('an unsafe response or changed candidate publishes no files and the same receipt path can retry', async (t) => {
  const cli = selectionCli(t);
  const { original, unix, transfers } = assetTransferFixture();
  await cli.run('--record-selection', cli.path, { releases: [original] });
  cli.calls();
  const stage = join(cli.directory, 'stage.json');
  const selection = readFileSync(cli.path);
  const before = readdirSync(cli.directory);
  const drift = { ...original, assets: [{ ...original.assets[0], name: 'replacement.zip' }, original.assets[1]] };
  const foreign = 'https://mail.corp.example/leak';
  const credentialed = new URL(downloadObject);
  credentialed.username = 'fixture-read-key';
  const failures = [
    [downloadById(61), binary(Buffer.alloc(unix.length)), 'COREMAIL_ASSET_DIGEST_MISMATCH'],
    [downloadById(61), binary(unix.subarray(1)), 'COREMAIL_ASSET_SIZE_MISMATCH'],
    [downloadById(61), binary(Buffer.concat([unix, Buffer.alloc(1)])), 'COREMAIL_ASSET_SIZE_MISMATCH'],
    [downloadObject, { ...transfers[downloadObject], interrupt: true }, 'COREMAIL_ASSET_TRANSFER_FAILED'],
    [downloadById(62), { location: foreign }, 'COREMAIL_ASSET_REDIRECT_INVALID'],
    [downloadById(62), { location: credentialed.href }, 'COREMAIL_ASSET_REDIRECT_INVALID'],
    [downloadObject, { location: foreign }, 'COREMAIL_ASSET_TRANSFER_FAILED'],
  ];
  for (const [endpoint, response, code] of failures) {
    await refusedSelection(cli.run('--resume-selection', cli.path, {
      stage, releases: [original], transfers: { ...transfers, [endpoint]: response },
    }), code);
    const calls = cli.calls();
    assert.ok(!calls.includes(foreign) && !calls.includes(credentialed.href));
    assert.deepEqual(readdirSync(cli.directory), before);
  }
  await refusedSelection(cli.run('--resume-selection', cli.path, {
    stage, releases: [original], transfers, afterTransfer: drift,
  }), 'COREMAIL_CANDIDATE_CHANGED');
  assert.equal(cli.calls().at(-1), api + '/releases/51');
  assert.deepEqual(readdirSync(cli.directory), before);
  assert.deepEqual(readFileSync(cli.path), selection);
  await cli.run('--resume-selection', cli.path, { stage, releases: [original], transfers });
  assert.ok(existsSync(stage));
});

test('asset staging requires a recorded batch and an output receipt outside the checkout', async (t) => {
  const cli = selectionCli(t);
  const stage = join(cli.directory, 'stage.json');
  await refusedSelection(cli.run('--record-selection', cli.path, { stage }), 'COREMAIL_RELEASE_CONFIG');
  await refusedSelection(cli.run('--resume-selection', cli.path, { stage }), 'COREMAIL_SELECTION_INVALID');
  const checkout = fileURLToPath(new URL('../package.json', import.meta.url));
  await refusedSelection(cli.run('--resume-selection', cli.path, { stage: checkout }), 'COREMAIL_RELEASE_CONFIG');
  assert.deepEqual(cli.calls(), []);
  assert.equal(existsSync(stage), false);
});

test('two concurrent downloads publish only one complete staged asset set', async (t) => {
  const cli = selectionCli(t);
  const { original, unix, windows, transfers } = assetTransferFixture();
  await cli.run('--record-selection', cli.path, { releases: [original] });
  cli.calls();
  const stage = join(cli.directory, 'stage.json');
  const results = await Promise.allSettled(['one', 'two'].map((participant) =>
    cli.run('--resume-selection', cli.path, { stage, releases: [original], transfers, participant })));
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  const lost = results.find(({ status }) => status === 'rejected');
  await refusedSelection(Promise.reject(lost.reason), 'COREMAIL_STAGE_EXISTS');
  const receipt = JSON.parse(readFileSync(stage, 'utf8'));
  assert.equal(receipt.assets.length, 2);
  assert.deepEqual(receipt.assets.map(({ file }) => readFileSync(join(cli.directory, file))), [unix, windows]);
  assert.equal(readdirSync(cli.directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length, 1);
  assert.equal(cli.calls().filter((url) => url === downloadById(61)).length, 2);
});
