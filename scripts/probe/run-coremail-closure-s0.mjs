/** Verifies the Forge-to-Coremail signing handoff using an explicitly selected local synthetic fixture. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { verifyCoremailStagedBatch } from '../lib/coremail-release.mjs';
import { fixtureInputVariable, readCredential, releaseTransport, repositoryUrl } from './fixtures/coremail-s0/release-transport.mjs';

const cli = fileURLToPath(new URL('../lib/coremail-release.mjs', import.meta.url));
const transport = new URL('./fixtures/coremail-s0/release-transport.mjs', import.meta.url).href;
const batch = { tag: 'v0.0.1', privateBuild: 7, sourceCommit: 'ab'.repeat(20) };

async function prepareBatch(paths, lock) {
  const { original, store, trace, intent } = paths;
  await writeFile(intent, JSON.stringify({ lock, original, trace, preparing: true }), { mode: 0o600, flag: 'wx' });
  const child = spawnSync(process.execPath, [
    '--import', transport, cli, '--repository-id', String(lock.repository_id), '--batch-store', store,
    '--tag', batch.tag, '--corp', String(batch.privateBuild), '--source-commit', batch.sourceCommit,
  ], {
    env: {
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
      HELUO_COREMAIL_REPOSITORY_URL: repositoryUrl,
      GH_TOKEN: readCredential,
      [fixtureInputVariable]: intent,
    },
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(child.status, 0, 'Forge failed to stage the synthetic Release');
  assert.deepEqual(JSON.parse(child.stdout), { selected: true, assetCount: lock.assets.length, staged: true });
  const preparationCalls = (await readFile(trace, 'utf8')).trim().split('\n');
  assert.equal(preparationCalls.filter((call) => call === 'latest').length, 1);
  assert.equal(preparationCalls.filter((call) => call === 'asset').length, lock.assets.length);
}

async function handOffOriginals(paths, lock) {
  const { original, store, materials, recoveredTrace } = paths;
  const directory = join(store, batch.tag, `corp.${batch.privateBuild}`, batch.sourceCommit);
  const input = {
    selectionPath: join(directory, 'candidate.json'), stagePath: join(directory, 'stage.json'),
    batch, repositoryUrl, repositoryId: lock.repository_id, token: readCredential,
    fetchImpl: releaseTransport({ lock, original, trace: recoveredTrace, preparing: false }),
  };
  await assert.rejects(verifyCoremailStagedBatch({
    ...input, batch: { ...batch, privateBuild: batch.privateBuild + 1 },
  }), { code: 'COREMAIL_SELECTION_INVALID' });
  await assert.rejects(readFile(recoveredTrace), { code: 'ENOENT' });
  const verified = await verifyCoremailStagedBatch(input);
  assert.equal(await readFile(recoveredTrace, 'utf8'), 'repository\npinned\n');
  assert.deepEqual(verified.batch, batch);
  assert.deepEqual(
    [verified.release.repositoryId, verified.release.releaseId, verified.release.tag],
    [lock.repository_id, lock.release_id, lock.tag],
  );
  assert.deepEqual(verified.assets, lock.assets.map((asset) => ({ ...asset, declaredSha256: asset.sha256 })));
  for (const { id, name } of verified.assets) {
    const partial = join(materials, `.asset-${id}`);
    await verified.readAsset(id, (stream) => pipeline(
      Readable.from(stream), createWriteStream(partial, { mode: 0o600, flags: 'wx' }),
    ));
    // Give the signer the original name only after Forge confirms the entire stream.
    await link(partial, join(materials, name));
    await rm(partial);
  }
  return verified.assets.length;
}

async function probeTarget(root, target, inline, provider) {
  const original = join(root, 'source');
  const materials = join(root, 'materials');
  const store = join(root, 'batches');
  for (const directory of [original, materials, store]) await mkdir(directory, { recursive: true, mode: 0o700 });
  const { lock, spec, officialTrust } = await provider.buildForgeClosureFixture(original, {
    target, online: true, inline, version: '9.10.3',
  });
  assert.equal(spec.evidence, 'synthetic');
  const paths = {
    original, materials, store, trace: join(root, 'preparation.log'),
    recoveredTrace: join(root, 'recovery.log'), intent: join(root, 'intent.json'),
  };
  await prepareBatch(paths, lock);
  const assetCount = await handOffOriginals(paths, lock);
  const supplements = [
    spec.components.node.artifact.file, spec.components.chromium.artifact.file, spec.components.native.artifact.file,
    spec.distribution.file, spec.target_receipt.file, 'NOTICE.txt',
    ...(spec.components.managed ? [spec.components.managed.artifact.file] : []),
  ];
  for (const name of supplements) {
    assert.match(name, /^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
    await copyFile(join(original, name), join(materials, name), constants.COPYFILE_EXCL);
  }
  const signing = generateKeyPairSync('ed25519');
  const envelope = await provider.signForgeClosure({
    lock, spec, root: materials, officialTrust, ...signing, allowSynthetic: true,
  });
  const input = {
    lock, envelope, root: materials, officialTrust, publicKey: signing.publicKey,
    expectedTarget: target, allowSynthetic: true,
  };
  const result = await provider.verifyForgeClosure(input);
  assert.deepEqual([result.status, result.evidence, result.target, result.release_id, result.version],
    ['verified', 'synthetic', target, lock.release_id, lock.version]);
  assert.equal(result.lock_sha256, provider.releaseLockDigest(lock));
  assert.equal(envelope.payload.release.source_revision, lock.source_revision);
  assert.match(result.closure_sha256, /^[a-f0-9]{64}$/u);
  assert.equal(result.runtime.managed.source, inline ? 'offline_runtime' : 'companion');
  assert.equal(result.runtime.dsh_mail.version, lock.version);
  await assert.rejects(provider.verifyForgeClosure({ ...input, allowSynthetic: false }), { code: 'CLOSURE_SYNTHETIC_NOT_ALLOWED' });
  await assert.rejects(provider.verifyForgeClosure({ ...input, publicKey: generateKeyPairSync('ed25519').publicKey }),
    { code: 'CLOSURE_SIGNATURE_UNTRUSTED' });
  await assert.rejects(provider.verifyForgeClosure({ ...input, lock: { ...lock, release_id: lock.release_id + 1 } }),
    { code: 'CLOSURE_LOCK_MISMATCH' });
  const node = join(materials, spec.components.node.artifact.file);
  const modifiedBytes = await readFile(node);
  modifiedBytes[0] ^= 1;
  await writeFile(node, modifiedBytes);
  await assert.rejects(provider.verifyForgeClosure(input), { code: 'CLOSURE_CONTENT_MISMATCH' });
  return { target, assetCount, managedSource: result.runtime.managed.source, sameVersionPlugin: true, negativeChecks: 5 };
}

async function main() {
  const { values: { candidate } } = parseArgs({ options: { candidate: { type: 'string' } } });
  assert.ok(candidate && isAbsolute(candidate) && (await lstat(candidate)).isDirectory());
  const pin = (await readFile(new URL('../../.node-version', import.meta.url), 'utf8')).trim();
  assert.equal(process.version, `v${pin}`);
  const from = (file) => import(pathToFileURL(join(candidate, file)));
  const { buildForgeClosureFixture } = await from('test/helpers/coremail-forge-closure-fixture.js');
  const { signForgeClosure, verifyForgeClosure } = await from('scripts/lib/coremail-forge-closure.js');
  const { releaseLockDigest } = await from('scripts/lib/coremail-forge-lock.js');
  const provider = { buildForgeClosureFixture, signForgeClosure, verifyForgeClosure, releaseLockDigest };
  const root = await mkdtemp(join(await realpath(tmpdir()), 'forge-coremail-closure-s0-'));
  try {
    const targets = [];
    for (const [target, inline] of [['linux-arm64', false], ['macos-arm64', true]]) {
      targets.push(await probeTarget(join(root, target), target, inline, provider));
    }
    console.log(JSON.stringify({ evidence: 'synthetic', recoveredByReleaseId: true, targets }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  const code = error?.code;
  process.stderr.write(`Coremail closure S0 failed (${typeof code === 'string' && /^[A-Z0-9_]+$/u.test(code) ? code : 'PROBE_ERROR'})\n`);
  process.exitCode = 1;
});
