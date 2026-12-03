import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey } from 'node:crypto';
import { constants, copyFileSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { coremailBatchPaths } from './coremail-release.mjs';
import { assertOutsideDirectory, SHA256 } from './release-support.mjs';

const CHECKOUT = fileURLToPath(new URL('../../', import.meta.url));
const MEMBER = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fingerprint = (key) => digest(key.export({ type: 'spki', format: 'der' }));
const document = (path) => JSON.parse(readFileSync(path, 'utf8'));

function configError() {
  throw Object.assign(new Error('the controlled Coremail build inputs are invalid or unavailable'), { code: 'COREMAIL_BUILD_CONFIG' });
}

function trustedPath(path, kind) {
  if (!isAbsolute(path ?? '') || resolve(path) !== realpathSync(path) || !lstatSync(path)[kind]()) configError();
  return assertOutsideDirectory(path, CHECKOUT, 'Coremail build inputs');
}

function publicKey(value) {
  const key = createPublicKey(value);
  if (key.asymmetricKeyType !== 'ed25519') configError();
  return key;
}

function addTargetMaterials(from, into, payload) {
  const { spec, checked } = payload;
  const copied = new Map();
  const originalNames = new Set(readdirSync(into).map((file) => file.toLowerCase()));
  function copy(artifact) {
    const { file, sha256, bytes } = artifact;
    if (typeof file !== 'string' || !MEMBER.test(file) || file.endsWith('.')
        || !SHA256.test(sha256 ?? '') || !Number.isSafeInteger(bytes) || bytes <= 0) configError();
    const existing = copied.get(file.toLowerCase());
    if (existing) {
      if (existing.file !== file || existing.sha256 !== sha256 || existing.bytes !== bytes) configError();
      return join(into, file);
    }
    if (originalNames.has(file.toLowerCase())) configError();
    const path = join(from, file);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size !== bytes) configError();
    copyFileSync(path, join(into, file), constants.COPYFILE_EXCL);
    copied.set(file.toLowerCase(), { file, sha256, bytes });
    return join(into, file);
  }
  for (const component of Object.values(spec.components)) {
    const artifact = component?.artifact;
    if (artifact !== undefined) copy(artifact);
  }
  copy(spec.distribution);
  copy(spec.target_receipt);
  for (const { notice } of Object.values(checked.distribution)) copy(notice);
  // Only the independently authenticated native inventory can name more files.
  const native = spec.components.native.artifact;
  const bytes = readFileSync(copy(native));
  if (bytes.length !== native.bytes || digest(bytes) !== native.sha256) configError();
  for (const dep of JSON.parse(bytes).dependencies) {
    if (dep.delivery === 'bundled') copy(dep.artifact);
  }
}

/** Compose the independent verifier and trust supplied by the private runner. */
export async function loadCoremailBuildContext(batch, env = process.env) {
  try {
    const mode = env.HELUO_COREMAIL_BUILD_MODE;
    if (!['private', 'private-test'].includes(mode)) configError();
    const channel = mode === 'private-test' ? 'development' : 'production';
    const setup = document(trustedPath(env.HELUO_COREMAIL_BUILD_INPUT, 'isFile'));
    const { repositoryId, targets } = setup;
    if (!Number.isSafeInteger(repositoryId) || repositoryId < 1 || !Array.isArray(targets)
        || targets.length === 0 || new Set(targets).size !== targets.length
        || targets.some((target) => typeof target !== 'string' || !MEMBER.test(target) || target.endsWith('.'))) configError();
    const batchStore = trustedPath(setup.batchStore, 'isDirectory');
    const root = trustedPath(setup.materialsDirectory, 'isDirectory');
    const verifier = trustedPath(setup.verifierDirectory, 'isDirectory');
    const trustDirectory = trustedPath(setup.trustDirectory, 'isDirectory');
    const key = (name) => publicKey(readFileSync(trustedPath(join(trustDirectory, name), 'isFile')));
    const releaseKey = key('release.pem');
    const enterpriseKey = key('enterprise.pem');
    const officialTrust = document(trustedPath(join(trustDirectory, 'official-index.json'), 'isFile'));
    if (officialTrust.channel !== channel || fingerprint(releaseKey) === fingerprint(enterpriseKey)) configError();
    officialTrust.publicKey = publicKey(officialTrust.publicKey);
    const fromVerifier = (path) => import(pathToFileURL(trustedPath(join(verifier, path), 'isFile')));
    const [{ releaseLockDigest }, { authenticateForgeClosure, verifyForgeClosure }, { checkEnterpriseProfile }] = await Promise.all([
      fromVerifier('scripts/lib/coremail-forge-lock.js'),
      fromVerifier('scripts/lib/coremail-forge-closure.js'),
      fromVerifier('src/managed/trust.js'),
    ]);
    const { lockPath, selectionPath, stagePath } = coremailBatchPaths(batchStore, batch);
    const release = {
      selectionPath, stagePath, batch, repositoryId, targets, materialsParent: batchStore, digestReleaseLock: releaseLockDigest,
      trust: { evidence: 'native', closureKeyId: fingerprint(releaseKey), officialIndexChannel: channel,
        officialIndexSpkiSha256: fingerprint(officialTrust.publicKey) },
      async verifyClosure({ lock, target, directory }) {
        const materials = trustedPath(join(root, target), 'isDirectory');
        const envelope = document(trustedPath(join(materials, 'forge-closure.json'), 'isFile'));
        const { payload } = authenticateForgeClosure({ envelope, publicKey: releaseKey, expectedTarget: target });
        if (payload.spec?.evidence !== 'native') configError();
        if (target === 'windows-arm64-employee-web'
            && payload.spec.components?.node?.architecture !== 'arm64') configError();
        addTargetMaterials(materials, directory, payload);
        const result = await verifyForgeClosure({ lock, envelope, root: directory, publicKey: releaseKey,
          officialTrust, expectedTarget: target });
        return { result, keyId: envelope.key_id, envelope };
      },
    };
    return { setup, batchStore, lockPath, release, verifyProfile: (profile, policy) => checkEnterpriseProfile(profile, policy, { enterpriseKey }) };
  } catch {
    configError();
  }
}

export async function coremailEmployeeContext(input, env = process.env) {
  try {
    const cwd = input.repoRoot ?? CHECKOUT;
    const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const batch = { tag: input.tag, privateBuild: input.privateBuild ?? 1, sourceCommit };
    const { setup, lockPath, release, verifyProfile } = await loadCoremailBuildContext(batch, env);
    const expectedDigest = env.HELUO_COREMAIL_RELEASE_LOCK_SHA256;
    const bytes = readFileSync(trustedPath(lockPath, 'isFile'));
    if (!SHA256.test(expectedDigest ?? '') || digest(bytes) !== expectedDigest) configError();
    const sourceRevision = release.sourceRevision ?? JSON.parse(bytes).sourceRevision;
    const target = env.HELUO_COREMAIL_TARGET ?? (release.targets.length === 1 ? release.targets[0] : undefined);
    if (!release.targets.includes(target)) configError();
    return { release: { ...release, sourceRevision, expectedDigest }, target, verifyProfile,
      profile: readFileSync(trustedPath(setup.enterpriseProfile, 'isFile')),
      policy: readFileSync(trustedPath(setup.recipientPolicy, 'isFile')), env };
  } catch {
    configError();
  }
}
