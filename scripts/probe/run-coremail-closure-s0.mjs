/** Verifies the Forge-to-Coremail signing handoff using an explicitly selected local synthetic fixture. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { recordCoremailReleaseLock, verifyCoremailReleaseLock, verifyCoremailStagedBatch } from '../lib/coremail-release.mjs';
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

async function verifyOriginals(paths, lock) {
  const { original, store, recoveredTrace } = paths;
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
  return input;
}

async function checkProviderRejections(provider, input, nodeFile) {
  await assert.rejects(provider.verifyForgeClosure({ ...input, allowSynthetic: false }), { code: 'CLOSURE_SYNTHETIC_NOT_ALLOWED' });
  await assert.rejects(provider.verifyForgeClosure({ ...input, publicKey: generateKeyPairSync('ed25519').publicKey }),
    { code: 'CLOSURE_SIGNATURE_UNTRUSTED' });
  await assert.rejects(provider.verifyForgeClosure({ ...input, lock: { ...input.lock, release_id: input.lock.release_id + 1 } }),
    { code: 'CLOSURE_LOCK_MISMATCH' });
  const node = join(input.root, nodeFile);
  const originalBytes = await readFile(node);
  const modifiedBytes = Buffer.from(originalBytes);
  modifiedBytes[0] ^= 1;
  try {
    await writeFile(node, modifiedBytes);
    await assert.rejects(provider.verifyForgeClosure(input), { code: 'CLOSURE_CONTENT_MISMATCH' });
  } finally {
    await writeFile(node, originalBytes);
  }
}

function publicKeyFingerprint(publicKey) {
  return createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
}

async function probeReleaseLock(stagedInput, context) {
  const { root, original, target, inline, provider, lock, spec, officialTrust } = context;
  const signing = generateKeyPairSync('ed25519');
  const envelope = await provider.signForgeClosure({ lock, spec, root: original, officialTrust, ...signing, allowSynthetic: true });
  const closureKeyId = publicKeyFingerprint(signing.publicKey);
  assert.equal(envelope.key_id, closureKeyId);
  assert.equal(envelope.payload.release.source_revision, lock.source_revision);
  const supplements = [
    spec.components.node.artifact.file, spec.components.chromium.artifact.file, spec.components.native.artifact.file,
    spec.distribution.file, spec.target_receipt.file, 'NOTICE.txt',
    ...(spec.components.managed ? [spec.components.managed.artifact.file] : []),
  ];
  const checks = [];
  async function verifyClosure({ lock: signerLock, target: expectedTarget, directory }) {
    assert.deepEqual(signerLock, lock);
    assert.equal(expectedTarget, target);
    for (const name of supplements) {
      assert.match(name, /^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
      await copyFile(join(original, name), join(directory, name), constants.COPYFILE_EXCL);
    }
    const input = {
      lock: signerLock, envelope, root: directory, officialTrust, publicKey: signing.publicKey,
      expectedTarget, allowSynthetic: true,
    };
    const result = await provider.verifyForgeClosure(input);
    assert.deepEqual([result.status, result.evidence, result.target, result.release_id, result.version],
      ['verified', 'synthetic', target, lock.release_id, lock.version]);
    assert.equal(result.lock_sha256, provider.releaseLockDigest(lock));
    assert.match(result.closure_sha256, /^[a-f0-9]{64}$/u);
    assert.equal(result.runtime.managed.source, inline ? 'offline_runtime' : 'companion');
    assert.equal(result.runtime.dsh_mail.version, lock.version);
    if (checks.length === 0) await checkProviderRejections(provider, input, spec.components.node.artifact.file);
    checks.push(result);
    return { result, keyId: envelope.key_id };
  }

  const options = {
    ...stagedInput, materialsParent: root, sourceRevision: lock.source_revision, targets: [target],
    trust: { evidence: 'synthetic', closureKeyId }, digestReleaseLock: provider.releaseLockDigest, verifyClosure,
  };
  const recorded = await recordCoremailReleaseLock(options);
  assert.equal(checks.length, 1);
  assert.match(recorded.digest, /^[a-f0-9]{64}$/u);
  assert.equal(recorded.lock.upstreamLockSha256, provider.releaseLockDigest(lock));
  assert.equal(recorded.lock.closures[0].closureSha256, checks[0].closure_sha256);
  const lockPath = join(dirname(stagedInput.stagePath), 'release-lock.json');
  const lockBytes = await readFile(lockPath);
  assert.equal(createHash('sha256').update(lockBytes).digest('hex'), recorded.digest);
  await assert.rejects(recordCoremailReleaseLock(options), { code: 'COREMAIL_LOCK_EXISTS' });

  let offlineFetches = 0;
  async function refuseFetch() {
    offlineFetches += 1;
    throw new Error('release lock recovery must be offline');
  }
  const offlineOptions = { ...options, fetchImpl: refuseFetch, expectedDigest: recorded.digest };
  const recovered = await verifyCoremailReleaseLock(offlineOptions);
  assert.equal(checks.length, 2);
  assert.deepEqual(checks[1], checks[0]);
  assert.equal(recovered.digest, recorded.digest);
  assert.deepEqual(recovered.lock, recorded.lock);
  const { id, sha256 } = lock.assets[0];
  const recoveredAssetDigest = await recovered.readAsset(id, async (chunks) => {
    const hash = createHash('sha256');
    for await (const chunk of chunks) hash.update(chunk);
    return hash.digest('hex');
  });
  assert.equal(recoveredAssetDigest, sha256);
  const nativeTrust = {
    evidence: 'native', closureKeyId: publicKeyFingerprint(generateKeyPairSync('ed25519').publicKey),
    officialIndexSpkiSha256: publicKeyFingerprint(generateKeyPairSync('ed25519').publicKey),
  };
  await assert.rejects(verifyCoremailReleaseLock({ ...offlineOptions, trust: nativeTrust }), { code: 'COREMAIL_LOCK_INVALID' });
  const wrongDigest = `${recorded.digest.startsWith('0') ? '1' : '0'}${recorded.digest.slice(1)}`;
  await assert.rejects(verifyCoremailReleaseLock({ ...offlineOptions, expectedDigest: wrongDigest }), { code: 'COREMAIL_LOCK_INVALID' });
  assert.equal(checks.length, 2);
  assert.equal(offlineFetches, 0);
  assert.deepEqual(await readFile(lockPath), lockBytes);
  return {
    target, assetCount: lock.assets.length, managedSource: checks[1].runtime.managed.source, sameVersionPlugin: true,
    sameLockDigest: true, offlineFetches, nativeRejectedSynthetic: true, negativeChecks: 8,
  };
}

async function probeTarget(root, target, inline, provider) {
  const original = join(root, 'source');
  const store = join(root, 'batches');
  for (const directory of [original, store]) await mkdir(directory, { recursive: true, mode: 0o700 });
  const { lock, spec, officialTrust } = await provider.buildForgeClosureFixture(original, {
    target, online: true, inline, version: '9.10.3',
  });
  assert.equal(spec.evidence, 'synthetic');
  const paths = {
    original, store, trace: join(root, 'preparation.log'),
    recoveredTrace: join(root, 'recovery.log'), intent: join(root, 'intent.json'),
  };
  await prepareBatch(paths, lock);
  const stagedInput = await verifyOriginals(paths, lock);
  return probeReleaseLock(stagedInput, { root, original, target, inline, provider, lock, spec, officialTrust });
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
