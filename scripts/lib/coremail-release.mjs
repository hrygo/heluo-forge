import { createHash } from 'node:crypto';
import {
  constants, createWriteStream, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { coremailActionsInput } from './coremail-actions-input.mjs';
import { assertOutsideDirectory, SHA256, sha256Of, stableJson, versionFromTag } from './release-support.mjs';

const GITHUB_REPOSITORY_URL = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})\/?$/u;
const CANDIDATE_SCHEMA = 'heluo-coremail-release-candidate/1';
const SELECTION_SCHEMA = 'heluo-coremail-release-selection/1';
const STAGE_SCHEMA = 'heluo-coremail-asset-staging/1';
const LOCK_SCHEMA = 'heluo-coremail-release-lock/1';
const UPSTREAM_LOCK_SCHEMA = 'coremail-forge-lock-v1';
const VERIFICATION_SCHEMA = 'coremail-forge-verification-v1';
const GITHUB_RELEASE_ASSET_ORIGIN = 'https://release-assets.githubusercontent.com';
const SHA256_DIGEST = /^sha256:[a-f0-9]{64}$/u;
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/u;
const CHECKOUT = fileURLToPath(new URL('../../', import.meta.url));
const isId = (value) => Number.isSafeInteger(value) && value > 0;
const isSha256 = (value) => typeof value === 'string' && SHA256.test(value);
const isFlatAssetName = (name) => typeof name === 'string' && ASSET_NAME.test(name);
const isPortableAssetName = (name) => isFlatAssetName(name) && !name.endsWith('.') && !WINDOWS_DEVICE_NAME.test(name.toLowerCase());
const isGitObjectSha = (value) => typeof value === 'string' && value.length === 40 && /^(?!0{40})[a-f0-9]{40}$/u.test(value);
const isSourceRevision = (value) => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value);

class CoremailReleaseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new CoremailReleaseError(code, message);
}

function repositorySlug(value) {
  const match = typeof value === 'string' ? GITHUB_REPOSITORY_URL.exec(value) : null;
  if (match && match[0] === value) {
    const [, owner, path] = match;
    const name = path.replace(/\.git$/iu, '');
    if (name !== '' && name !== '.' && name !== '..') return `${owner}/${name}`.toLowerCase();
  }
  fail('COREMAIL_RELEASE_CONFIG', 'HELUO_COREMAIL_REPOSITORY_URL must be a GitHub HTTPS repository URL');
}

function utcTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value)) return undefined;
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return undefined;
  const normalized = time.toISOString();
  if (normalized === value || normalized.replace(/\.000Z$/u, 'Z') === value) return normalized;
  return undefined;
}

async function getMetadata(url, what, token, fetchImpl) {
  const signal = AbortSignal.timeout(15_000);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      signal,
      redirect: 'error',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
    });
  } catch {
    fail('COREMAIL_RELEASE_UNAVAILABLE', `${what} request failed`);
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    fail('COREMAIL_RELEASE_UNAVAILABLE', `${what} returned HTTP ${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    if (signal.aborted) fail('COREMAIL_RELEASE_UNAVAILABLE', `${what} request timed out`);
    fail('COREMAIL_RELEASE_INVALID', `${what} response is not valid JSON`);
  }
}

function releaseAssets(assets) {
  const ids = new Set();
  const names = new Set();
  return assets.map((asset) => {
    const { id, name, size, state, digest = null } = asset ?? {};
    if (!isId(id) || ids.has(id) || !isFlatAssetName(name) || names.has(name)
        || !Number.isSafeInteger(size) || size < 0 || state !== 'uploaded'
        || (digest !== null && (typeof digest !== 'string' || !SHA256_DIGEST.test(digest)))) {
      fail('COREMAIL_RELEASE_INVALID', 'Release assets have invalid or duplicate metadata');
    }
    ids.add(id);
    names.add(name);
    return { id, name, bytes: size, sha256: digest?.slice('sha256:'.length) ?? null };
  }).sort((left, right) => left.id - right.id);
}

async function fetchCandidate({ repositoryUrl, repositoryId, token, fetchImpl = globalThis.fetch }, pinned) {
  const slug = repositorySlug(repositoryUrl);
  if (!isId(repositoryId) || typeof token !== 'string' || token.trim() === '') {
    fail('COREMAIL_RELEASE_CONFIG', 'a trusted repository ID and a read credential are required');
  }
  const resolvedAt = utcTime(pinned?.resolvedAt);
  if (pinned !== undefined && (pinned?.schema !== CANDIDATE_SCHEMA || pinned.repositoryId !== repositoryId
      || !isId(pinned.releaseId) || resolvedAt === undefined)) {
    fail('COREMAIL_CANDIDATE_INVALID', 'the pinned candidate has no valid identity for the trusted repository');
  }

  const endpoint = `https://api.github.com/repos/${slug}`;
  const repo = await getMetadata(endpoint, 'repository metadata', token, fetchImpl);
  if (repo?.id !== repositoryId || typeof repo.full_name !== 'string' || repo.full_name.toLowerCase() !== slug) {
    fail('COREMAIL_REPOSITORY_MISMATCH', 'GitHub repository identity does not match the trusted repository');
  }
  const release = await getMetadata(`${endpoint}/releases/${pinned?.releaseId ?? 'latest'}`, 'Release metadata', token, fetchImpl);
  const publishedAt = utcTime(release?.published_at);
  if (!isId(release?.id) || release.draft !== false || release.prerelease !== false || publishedAt === undefined
      || typeof release.tag_name !== 'string' || release.tag_name.trim() === ''
      || typeof release.url !== 'string' || release.url.toLowerCase() !== `${endpoint}/releases/${release.id}`
      || !Array.isArray(release.assets) || release.assets.length === 0) {
    fail('COREMAIL_RELEASE_INVALID', 'expected an official published Release with assets from the trusted repository');
  }
  return {
    schema: CANDIDATE_SCHEMA,
    repositoryId,
    releaseId: release.id,
    tag: release.tag_name,
    publishedAt,
    resolvedAt: resolvedAt ?? new Date().toISOString(),
    assets: releaseAssets(release.assets),
  };
}

/**
 * Resolve metadata for a new batch, or recheck a previously selected candidate by ID.
 * The candidate is intended for controlled preparation and carries no authorization
 * to package bytes. Keep it inside that environment.
 */
export async function resolveCoremailReleaseCandidate({ pinned, ...input }) {
  const candidate = await fetchCandidate(input, pinned);
  if (pinned !== undefined && !isDeepStrictEqual(pinned, candidate)) {
    fail('COREMAIL_CANDIDATE_CHANGED', 'the selected Release or its assets have changed');
  }
  return candidate;
}

const selectionDigest = (candidate) => sha256Of(JSON.stringify(candidate));

function validBatch({ tag, privateBuild, sourceCommit } = {}) {
  const version = versionFromTag(tag);
  return version !== null && tag === `v${version}` && isId(privateBuild)
    && typeof sourceCommit === 'string' && /^[a-f0-9]{40}$/u.test(sourceCommit);
}

function outsideReceiptPath(path) {
  if (typeof path !== 'string' || path === '') fail('COREMAIL_RELEASE_CONFIG', 'a receipt path is required');
  try {
    return assertOutsideDirectory(path, CHECKOUT, 'receipt');
  } catch {
    fail('COREMAIL_RELEASE_CONFIG', 'receipt paths must be outside the checkout');
  }
}

function argsOf(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, tokens: true, options: {
      'repository-id': { type: 'string' },
      'batch-store': { type: 'string' },
      'record-selection': { type: 'string' },
      'resume-selection': { type: 'string' },
      'stage-assets': { type: 'string' },
      'verify-staged-assets': { type: 'string' },
      'record-lock': { type: 'boolean' },
      tag: { type: 'string' },
      corp: { type: 'string' },
      'source-commit': { type: 'string' },
    } });
  } catch {
    fail('COREMAIL_RELEASE_CONFIG', 'use --repository-id and optionally --batch-store, --record-selection or --resume-selection with --tag, --corp and --source-commit. Only --resume-selection accepts --stage-assets or --verify-staged-assets');
  }
  const { values, tokens } = parsed;
  const options = tokens.filter(({ kind }) => kind === 'option').map(({ name }) => name);
  if (new Set(options).size !== options.length) {
    fail('COREMAIL_RELEASE_CONFIG', 'provide each release preparation option once');
  }
  const repositoryId = /^\d+$/u.test(values['repository-id'] ?? '') ? Number(values['repository-id']) : undefined;
  if (!isId(repositoryId)) fail('COREMAIL_RELEASE_CONFIG', 'a trusted numeric repository ID is required');
  const store = values['batch-store'];
  const recordLock = values['record-lock'] === true;
  if (recordLock && store === undefined) fail('COREMAIL_RELEASE_CONFIG', '--record-lock requires --batch-store');
  const output = values['record-selection'];
  const resume = values['resume-selection'];
  const { tag, corp, 'source-commit': sourceCommit, 'stage-assets': stageOutput, 'verify-staged-assets': stageInput } = values;
  const stageReceipt = stageOutput ?? stageInput;
  const verifyStage = stageInput !== undefined;
  if (stageReceipt !== undefined && (!resume || stageReceipt === '' || (verifyStage && stageOutput !== undefined))) {
    fail('COREMAIL_RELEASE_CONFIG', 'use one staging action with a selection receipt and a stage receipt path');
  }
  if (store === undefined && output === undefined && resume === undefined
      && tag === undefined && corp === undefined && sourceCommit === undefined) {
    return { repositoryId };
  }
  const privateBuild = /^\d+$/u.test(corp ?? '') ? Number(corp) : undefined;
  const batch = { tag, privateBuild, sourceCommit };
  const actions = [store, output, resume].filter((value) => value !== undefined);
  if (actions.length !== 1 || actions[0] === '' || !validBatch(batch)) {
    fail('COREMAIL_RELEASE_CONFIG', 'a selection requires one action and the Forge release tag, private build number and source commit');
  }
  if (store !== undefined) return { repositoryId, store, batch, recordLock };

  const path = outsideReceiptPath(output ?? resume);
  const stage = stageReceipt === undefined ? undefined : outsideReceiptPath(stageReceipt);
  return { repositoryId, record: output !== undefined, path, stage, verifyStage, batch };
}

function receiptError(kind, reason, message) {
  fail(`COREMAIL_${kind.toUpperCase()}_${reason}`, message);
}

function receiptExists(path, kind) {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    receiptError(kind, 'IO', `cannot inspect the ${kind} receipt path`);
  }
}

function requireNewReceipt(path, kind) {
  if (receiptExists(path, kind)) receiptError(kind, 'EXISTS', `this ${kind} receipt already exists`);
}

function readReceiptDocument(path, kind) {
  try {
    if (!lstatSync(path).isFile()) throw new Error('expected a regular receipt file');
    const bytes = readFileSync(path);
    return { bytes, receipt: JSON.parse(bytes.toString('utf8')) };
  } catch {
    receiptError(kind, 'INVALID', `cannot read a valid ${kind} receipt`);
  }
}

const readReceipt = (path, kind) => readReceiptDocument(path, kind).receipt;

function readSelection(path, batch, repositoryId) {
  const stored = readReceipt(path, 'selection');
  const { releaseId, resolvedAt, metadataSha256 } = stored ?? {};
  const receipt = { schema: SELECTION_SCHEMA, batch, repositoryId, releaseId, resolvedAt, metadataSha256 };
  if (!isDeepStrictEqual(stored, receipt) || !isId(releaseId) || typeof resolvedAt !== 'string' || utcTime(resolvedAt) !== resolvedAt
      || typeof metadataSha256 !== 'string' || !SHA256.test(metadataSha256)) {
    fail('COREMAIL_SELECTION_INVALID', 'the selection receipt does not match the requested batch and repository');
  }
  return receipt;
}

function receiptDirectory(path, kind) {
  try {
    return mkdtempSync(join(dirname(path), `.coremail-${kind}-`));
  } catch {
    receiptError(kind, 'IO', `cannot create a private directory for the ${kind} receipt`);
  }
}

function publishReceipt(directory, path, receipt, kind) {
  try {
    const temporary = join(directory, 'receipt.json');
    writeFileSync(temporary, stableJson(receipt), { mode: 0o600, flag: 'wx', flush: true });
    // Publish the complete file in one operation with no overwrite, even with concurrent writers.
    linkSync(temporary, path);
  } catch (error) {
    if (error.code === 'EEXIST') receiptError(kind, 'EXISTS', `this ${kind} receipt already exists`);
    receiptError(kind, 'IO', `cannot publish the ${kind} receipt`);
  }
}

function writeSelection(path, batch, candidate) {
  const { repositoryId, releaseId, resolvedAt } = candidate;
  const receipt = { schema: SELECTION_SCHEMA, batch, repositoryId, releaseId, resolvedAt, metadataSha256: selectionDigest(candidate) };
  const directory = receiptDirectory(path, 'selection');
  try {
    publishReceipt(directory, path, receipt, 'selection');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  return receipt;
}

async function assetBody(endpoint, token, signal) {
  let response = await fetch(endpoint, {
    method: 'GET', signal, redirect: 'manual',
    headers: { accept: 'application/octet-stream', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' },
  });
  if (response.status === 302) {
    await response.body?.cancel().catch(() => {});
    const location = URL.parse(response.headers.get('location') ?? '');
    if (location?.origin !== GITHUB_RELEASE_ASSET_ORIGIN || location.username || location.password || location.hash) {
      fail('COREMAIL_ASSET_REDIRECT_INVALID', 'the download redirect is outside the GitHub Release asset origin');
    }
    response = await fetch(location.href, { method: 'GET', signal, redirect: 'error', credentials: 'omit' });
  }
  if (response.status !== 200 || response.body === null) {
    await response.body?.cancel().catch(() => {});
    fail('COREMAIL_ASSET_TRANSFER_FAILED', 'the selected Release asset did not return a download');
  }
  return response.body;
}

async function downloadAsset(endpoint, token, asset, destination) {
  const signal = AbortSignal.timeout(15 * 60_000);
  const sha256 = createHash('sha256');
  let bytes = 0;
  const measure = new Transform({
    transform(chunk, _encoding, done) {
      bytes += chunk.byteLength;
      if (bytes > asset.bytes) return done(new CoremailReleaseError('COREMAIL_ASSET_SIZE_MISMATCH', 'the asset exceeds the selected size'));
      sha256.update(chunk);
      done(null, chunk);
    },
  });
  try {
    const body = await assetBody(endpoint, token, signal);
    await pipeline(body, measure, createWriteStream(destination, { mode: 0o600, flags: 'wx', flush: true }), { signal });
  } catch (error) {
    if (error instanceof CoremailReleaseError) throw error;
    fail('COREMAIL_ASSET_TRANSFER_FAILED', 'the selected Release asset could not be read and saved completely');
  }
  if (bytes !== asset.bytes) fail('COREMAIL_ASSET_SIZE_MISMATCH', 'the asset does not match the selected size');
  const digest = sha256.digest('hex');
  if (asset.sha256 !== null && digest !== asset.sha256) {
    fail('COREMAIL_ASSET_DIGEST_MISMATCH', 'the asset does not match the selected SHA-256');
  }
  return digest;
}

function stagingReceipt({ batch, repositoryId, releaseId, metadataSha256 }, assets) {
  return { schema: STAGE_SCHEMA, batch, repositoryId, releaseId, metadataSha256, assets };
}

function readStage(path, selection) {
  const receipt = readReceipt(path, 'stage');
  const assets = receipt?.assets;
  if (!Array.isArray(assets) || !isDeepStrictEqual(receipt, stagingReceipt(selection, assets))) {
    receiptError('stage', 'INVALID', 'the stage receipt does not match the selection receipt');
  }
  return assets;
}

async function stageAssets(path, selection, candidate, input) {
  const endpoint = `https://api.github.com/repos/${repositorySlug(input.repositoryUrl)}/releases/assets`;
  const directory = receiptDirectory(path, 'stage');
  let published = false;
  try {
    const assets = [];
    for (const asset of candidate.assets) {
      const { id, bytes, sha256: declaredSha256 } = asset;
      const name = `asset-${id}`;
      const sha256 = await downloadAsset(`${endpoint}/${id}`, input.token, asset, join(directory, name));
      assets.push({ assetId: id, file: `${basename(directory)}/${name}`, bytes, sha256, declaredSha256 });
    }
    // Confirm the selected set is still current for this Release before publishing evidence.
    await resolveCoremailReleaseCandidate({ ...input, pinned: candidate });
    publishReceipt(directory, path, stagingReceipt(selection, assets), 'stage');
    published = true;
  } finally {
    if (!published) rmSync(directory, { recursive: true, force: true });
  }
}

async function* stagedAssetBytes(path, asset) {
  let handle;
  try {
    assertOutsideDirectory(path, CHECKOUT, 'staged asset');
    const file = lstatSync(path);
    if (!lstatSync(dirname(path)).isDirectory() || !file.isFile() || file.size !== asset.bytes) {
      throw new Error('invalid staged file');
    }
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== file.dev || opened.ino !== file.ino || opened.size !== asset.bytes) {
      throw new Error('replaced staged file');
    }
    const sha256 = createHash('sha256');
    let bytes = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      bytes += chunk.byteLength;
      if (bytes > asset.bytes) throw new Error('staged file exceeds its recorded size');
      sha256.update(chunk);
      yield chunk;
    }
    if (bytes !== asset.bytes || sha256.digest('hex') !== asset.sha256) {
      throw new Error('staged file bytes differ');
    }
  } catch {
    receiptError('stage', 'ASSET_INVALID', 'the staged files do not match the receipt');
  } finally {
    await handle?.close();
  }
}

async function readStagedAsset(path, asset, read) {
  let complete = false;
  async function* chunks() {
    yield* stagedAssetBytes(path, asset);
    complete = true;
  }
  const source = chunks();
  try {
    const result = await read(source);
    if (!complete) receiptError('stage', 'ASSET_INVALID', 'the staged asset reader did not consume the complete verified stream');
    return result;
  } finally {
    await source.return();
  }
}

async function verifyStagedAssets(path, stagedAssets, selectedAssets) {
  const file = stagedAssets[0]?.file;
  const folder = typeof file === 'string' ? /^(\.coremail-stage-[A-Za-z0-9]+)\//u.exec(file)?.[1] : undefined;
  if (folder === undefined || stagedAssets.length !== selectedAssets.length || selectedAssets.some(({ id, bytes, sha256: declaredSha256 }, index) => {
    const asset = stagedAssets[index];
    const sha256 = asset?.sha256;
    return typeof sha256 !== 'string' || sha256.length !== 64 || !SHA256.test(sha256)
      || (declaredSha256 !== null && sha256 !== declaredSha256)
      || !isDeepStrictEqual(asset, { assetId: id, file: `${folder}/asset-${id}`, bytes, sha256, declaredSha256 });
  })) {
    receiptError('stage', 'INVALID', 'the stage receipt does not describe the complete selected asset set');
  }
  const directory = join(dirname(path), folder);
  const allowed = new Set(['receipt.json', ...selectedAssets.map(({ id }) => `asset-${id}`)]);
  try {
    if (!lstatSync(directory).isDirectory()
        || readdirSync(directory, { withFileTypes: true }).some((entry) => !entry.isFile() || !allowed.has(entry.name))) {
      throw new Error('invalid staged asset directory');
    }
    for (const asset of stagedAssets) {
      for await (const _ of stagedAssetBytes(join(dirname(path), asset.file), asset)) {
        // Recompute the digest before handing the batch to the signing reader.
      }
    }
  } catch {
    receiptError('stage', 'ASSET_INVALID', 'the staged files do not match the receipt');
  }
}

function allocateBatchDirectory(store, { tag, privateBuild, sourceCommit }, create) {
  const parts = [tag, `corp.${privateBuild}`, sourceCommit];
  let directory;
  try {
    if (!isAbsolute(store)) throw new Error('expected an absolute store path');
    directory = resolve(store);
    if (relative(directory, realpathSync(directory)) !== '' || !lstatSync(directory).isDirectory()) {
      throw new Error('expected an existing unlinked store directory');
    }
    assertOutsideDirectory(directory, CHECKOUT, 'batch store');
    assertOutsideDirectory(join(directory, ...parts), CHECKOUT, 'batch directory');
  } catch {
    fail('COREMAIL_RELEASE_CONFIG', 'the batch store must be an existing absolute directory outside the checkout with no symbolic links');
  }
  try {
    for (const part of parts) {
      directory = join(directory, part);
      let entry = lstatSync(directory, { throwIfNoEntry: false });
      if (entry === undefined && create) {
        try {
          mkdirSync(directory, { mode: 0o700 });
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
        entry = lstatSync(directory);
      }
      if (!entry?.isDirectory()) throw new Error('expected an unlinked batch directory');
    }
    return directory;
  } catch {
    fail('COREMAIL_BATCH_STORE_INVALID', 'cannot allocate a plain directory for this batch');
  }
}

export function coremailBatchPaths(store, batch, { create = false } = {}) {
  if (!validBatch(batch)) fail('COREMAIL_RELEASE_CONFIG', 'a valid Forge release batch is required');
  const directory = allocateBatchDirectory(store, batch, create);
  return { directory, selectionPath: join(directory, 'candidate.json'), stagePath: join(directory, 'stage.json'),
    lockPath: join(directory, 'release-lock.json') };
}

async function confirmedCandidate(input) {
  const selected = await resolveCoremailReleaseCandidate(input);
  return resolveCoremailReleaseCandidate({ ...input, pinned: selected });
}

async function recheckBatchCandidate(selection, input) {
  const { repositoryId, releaseId, resolvedAt, metadataSha256 } = selection;
  const candidate = await fetchCandidate(input, { schema: CANDIDATE_SCHEMA, repositoryId, releaseId, resolvedAt });
  if (selectionDigest(candidate) !== metadataSha256) {
    fail('COREMAIL_CANDIDATE_CHANGED', 'the selected Release or its assets have changed');
  }
  return candidate;
}

function signingDirectory(parent, assets) {
  const names = new Set();
  for (const { name } of assets) {
    if (!isPortableAssetName(name) || names.has(name.toLowerCase())) {
      fail('COREMAIL_SIGNING_INPUT_INVALID', 'selected asset names must be unique portable file names');
    }
    names.add(name.toLowerCase());
  }
  try {
    if (typeof parent !== 'string' || !isAbsolute(parent)) throw new Error('invalid signing parent');
    const directory = realpathSync(parent);
    assertOutsideDirectory(directory, CHECKOUT, 'signing materials');
    if (!lstatSync(directory).isDirectory()) throw new Error('invalid signing parent');
    return mkdtempSync(join(directory, 'coremail-signing-'));
  } catch {
    fail('COREMAIL_RELEASE_CONFIG', 'an existing signing materials directory outside the checkout is required');
  }
}

async function withSigningMaterials(assets, readAsset, parent, use) {
  if (typeof use !== 'function') fail('COREMAIL_RELEASE_CONFIG', 'a signing materials consumer is required');
  const directory = signingDirectory(parent, assets);
  try {
    for (const { id, name } of assets) {
      try {
        await readAsset(id, (source) => pipeline(
          Readable.from(source),
          createWriteStream(join(directory, name), { flags: 'wx', mode: 0o600 }),
        ));
      } catch (error) {
        if (error instanceof CoremailReleaseError) throw error;
        fail('COREMAIL_SIGNING_INPUT_UNAVAILABLE', 'could not materialize the verified signing inputs');
      }
    }
    return await use(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Recover and verify inputs for a signing reader in the controlled build environment.
 * A reader may inspect a stream provisionally. Use its result only when readAsset
 * resolves, after all consumed bytes have matched the staged digest.
 * withSigningMaterials calls a directory-based signer once all original files
 * are verified. Its absolute parent must be a controlled directory outside the
 * checkout. The consumer may use the created child for the awaited callback.
 */
export async function verifyCoremailStagedBatch(input) {
  const { recheckOriginals, ...verification } = await verifiedStagedBatch(input, (selection) => recheckBatchCandidate(selection, input));
  return verification;
}

async function verifiedStagedBatch({ selectionPath, stagePath, batch, repositoryId: trustedRepositoryId }, recoverCandidate) {
  if (!batch || !validBatch(batch)) fail('COREMAIL_RELEASE_CONFIG', 'a valid Forge release batch is required');
  const stage = outsideReceiptPath(stagePath);
  const selectionFile = outsideReceiptPath(selectionPath);
  const selection = readSelection(selectionFile, batch, trustedRepositoryId);
  const stagedAssets = readStage(stage, selection);
  const candidate = await recoverCandidate(selection);
  await verifyStagedAssets(stage, stagedAssets, candidate.assets);

  const { repositoryId, releaseId, tag, publishedAt, resolvedAt } = candidate;
  async function readAsset(id, read) {
    const asset = stagedAssets.find(({ assetId }) => assetId === id);
    if (asset === undefined || typeof read !== 'function') {
      receiptError('stage', 'INVALID', 'an asset in this batch and a stream reader are required');
    }
    return readStagedAsset(join(dirname(stage), asset.file), asset, read);
  }
  async function recheckOriginals() {
    const current = readSelection(selectionFile, selection.batch, trustedRepositoryId);
    if (!isDeepStrictEqual(current, selection)) receiptError('selection', 'INVALID', 'the selection changed during verification');
    if (!isDeepStrictEqual(readStage(stage, current), stagedAssets)) {
      receiptError('stage', 'INVALID', 'the stage receipt changed during verification');
    }
    await verifyStagedAssets(stage, stagedAssets, candidate.assets);
  }
  return {
    batch: { ...selection.batch },
    release: { repositoryId, releaseId, tag, publishedAt, resolvedAt, metadataSha256: selection.metadataSha256 },
    assets: candidate.assets.map(({ id, name, bytes, sha256: declaredSha256 }, index) => ({
      id, name, bytes, sha256: stagedAssets[index].sha256, declaredSha256,
    })),
    readAsset,
    recheckOriginals,
    withSigningMaterials: (parent, use) => withSigningMaterials(candidate.assets, readAsset, parent, use),
  };
}

function lockConfiguration({ selectionPath, stagePath, repositoryId, sourceRevision, targets, trust, digestReleaseLock, verifyClosure }, { recording = false } = {}) {
  const selection = outsideReceiptPath(selectionPath);
  const stage = outsideReceiptPath(stagePath);
  const deriveRevision = recording && trust?.evidence === 'native' && sourceRevision === undefined;
  const officialIndexChannel = trust?.officialIndexChannel ?? 'production';
  if (dirname(selection) !== dirname(stage) || !isId(repositoryId)
      || (!deriveRevision && !isSourceRevision(sourceRevision))
      || !Array.isArray(targets) || targets.length === 0 || new Set(targets).size !== targets.length
      || targets.some((target) => typeof target !== 'string'
        || !/^(?:(?:linux|macos)-(?:x64|arm64)|windows-(?:x64|arm64-employee-web))$/u.test(target))
      || !['native', 'synthetic'].includes(trust?.evidence) || !isSha256(trust.closureKeyId)
      || (trust.evidence === 'native' && (!isSha256(trust.officialIndexSpkiSha256)
        || !['production', 'development'].includes(officialIndexChannel)))
      || typeof digestReleaseLock !== 'function' || typeof verifyClosure !== 'function') {
    receiptError('lock', 'INVALID', 'a batch, target list and independently trusted verification inputs are required');
  }
  return {
    path: join(dirname(stage), 'release-lock.json'),
    sourceRevision,
    targets: [...targets].sort(),
    evidence: trust.evidence,
    closureKeyId: trust.closureKeyId,
    officialIndexChannel,
    officialIndexSpkiSha256: trust.officialIndexSpkiSha256,
  };
}

function lockedCandidate(stored, selection) {
  const { repositoryId, releaseId, resolvedAt, metadataSha256 } = selection;
  const release = stored.release;
  if (release?.repositoryId !== repositoryId || release.releaseId !== releaseId || release.resolvedAt !== resolvedAt
      || release.metadataSha256 !== metadataSha256 || !Array.isArray(stored.assets) || stored.assets.length === 0) {
    receiptError('lock', 'INVALID', 'the locked Release does not match the selection receipt');
  }
  if (stored.assets.some((asset) => !isPortableAssetName(asset?.name))) {
    receiptError('lock', 'INVALID', 'the locked Release asset names must be portable file names');
  }
  const candidate = {
    schema: CANDIDATE_SCHEMA, repositoryId, releaseId, tag: release.tag, publishedAt: release.publishedAt, resolvedAt,
    assets: stored.assets.map((asset) => ({
      id: asset?.id, name: asset?.name, bytes: asset?.bytes, sha256: asset?.declaredSha256,
    })),
  };
  if (selectionDigest(candidate) !== metadataSha256) {
    receiptError('lock', 'INVALID', 'the locked Release metadata differs from the original selection');
  }
  return candidate;
}

function formalReleaseVersion(tag) {
  const version = versionFromTag(tag);
  if (version === null || tag !== `v${version}` || !/^\d+\.\d+\.\d+$/u.test(version)) {
    receiptError('lock', 'INVALID', 'a formal Release version is required for closure verification');
  }
  return version;
}

async function releaseSourceRevision({ repositoryUrl, token, fetchImpl = globalThis.fetch }, tag) {
  formalReleaseVersion(tag);
  const endpoint = `https://api.github.com/repos/${repositorySlug(repositoryUrl)}/git`;
  const reference = await getMetadata(`${endpoint}/ref/tags/${tag}`, 'Release Git reference', token, fetchImpl);
  if (reference?.ref !== `refs/tags/${tag}`) {
    receiptError('lock', 'INVALID', 'the Git reference does not match the selected Release tag');
  }
  let object = reference.object;
  // Peel at most four annotated tags, using only validated object IDs in requests.
  for (let depth = 0; depth < 4 && object?.type === 'tag' && isGitObjectSha(object.sha); depth++) {
    const annotation = await getMetadata(`${endpoint}/tags/${object.sha}`, 'Release Git tag', token, fetchImpl);
    if (annotation?.sha !== object.sha) {
      receiptError('lock', 'INVALID', 'the Git tag object does not match the selected Release tag');
    }
    object = annotation.object;
  }
  if (object?.type !== 'commit' || !isGitObjectSha(object.sha)) {
    receiptError('lock', 'INVALID', 'the selected Release tag does not resolve to a commit');
  }
  return object.sha;
}

function upstreamLockFor(verified, sourceRevision) {
  const { repositoryId, releaseId, tag } = verified.release;
  const version = formalReleaseVersion(tag);
  if (verified.assets.some(({ bytes }) => bytes <= 0)) {
    receiptError('lock', 'INVALID', 'the original Release assets must be valid for closure verification');
  }
  return Object.freeze({
    schema: UPSTREAM_LOCK_SCHEMA, repository_id: repositoryId, release_id: releaseId, tag, version,
    source_revision: sourceRevision,
    assets: Object.freeze(verified.assets.map(({ id, name, bytes, sha256 }) => Object.freeze({ id, name, bytes, sha256 }))),
  });
}

function confirmedClosure(proof, target, lock, lockSha256, policy) {
  const { result, keyId } = proof ?? {};
  if (result?.schema !== VERIFICATION_SCHEMA || result.status !== 'verified' || result.target !== target
      || result.evidence !== policy.evidence || result.release_id !== lock.release_id || result.version !== lock.version
      || result.lock_sha256 !== lockSha256 || !isSha256(result.closure_sha256) || keyId !== policy.closureKeyId) {
    receiptError('lock', 'INVALID', 'the verification result is not bound to this Release, target and signing key');
  }
  const closure = { target, closureSha256: result.closure_sha256, keyId };
  const index = result.runtime?.official_index;
  if (policy.evidence === 'native' &&
      (index?.channel !== policy.officialIndexChannel || index.spki_sha256 !== policy.officialIndexSpkiSha256)) {
    receiptError('lock', 'INVALID', 'a verified Release index with the configured channel and trusted key is required');
  }
  if (index !== undefined) {
    const { index_sha256: sha256, key_id: keyId, spki_sha256: spkiSha256, channel } = index ?? {};
    if (!isSha256(sha256) || !isSha256(spkiSha256) || typeof keyId !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/u.test(keyId)
        || !['production', 'development'].includes(channel)) {
      receiptError('lock', 'INVALID', 'the verified Release index has invalid evidence fields');
    }
    closure.officialIndex = { sha256, keyId, spkiSha256, channel };
  }
  return closure;
}

async function checkedReleaseLock(verified, policy, { digestReleaseLock, verifyClosure, materialsParent }) {
  const upstream = upstreamLockFor(verified, policy.sourceRevision);
  let upstreamLockSha256;
  try {
    upstreamLockSha256 = digestReleaseLock(upstream);
  } catch {
    receiptError('lock', 'INVALID', 'the selected assets do not form a valid upstream lock');
  }
  if (!isSha256(upstreamLockSha256)) receiptError('lock', 'INVALID', 'the upstream lock digest is invalid');
  const closures = [];
  for (const target of policy.targets) {
    const proof = await verified.withSigningMaterials(materialsParent, async (directory) => {
      try {
        return await verifyClosure({ lock: upstream, target, directory });
      } catch {
        receiptError('lock', 'VERIFICATION_FAILED', 'the configured closure verifier refused the target');
      }
    });
    closures.push(confirmedClosure(proof, target, upstream, upstreamLockSha256, policy));
  }
  const lock = {
    schema: LOCK_SCHEMA, batch: verified.batch, release: verified.release, sourceRevision: policy.sourceRevision,
    evidence: policy.evidence, assets: verified.assets, upstreamLockSha256, closures,
  };
  return { lock, digest: sha256Of(stableJson(lock)), readAsset: verified.readAsset };
}

/**
 * Seal the checked batch once in controlled storage. Native locks resolve the
 * upstream source revision from the authenticated tag of the pinned Release.
 * The private composition supplies the verifier and trusted key fingerprints.
 */
export async function recordCoremailReleaseLock(input) {
  const policy = lockConfiguration(input, { recording: true });
  requireNewReceipt(policy.path, 'lock');
  const verified = await verifiedStagedBatch(input, (selection) => recheckBatchCandidate(selection, input));
  if (policy.evidence === 'native') {
    const revision = await releaseSourceRevision(input, verified.release.tag);
    if (policy.sourceRevision !== undefined && policy.sourceRevision !== revision) {
      receiptError('lock', 'INVALID', 'the supplied source revision does not match the selected Release tag');
    }
    policy.sourceRevision = revision;
  }
  const checked = await checkedReleaseLock(verified, policy, input);
  await verified.recheckOriginals();
  const directory = receiptDirectory(policy.path, 'lock');
  try {
    publishReceipt(directory, policy.path, checked.lock, 'lock');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  return checked;
}

/** Recheck a locked batch and its signed closures without consulting GitHub. */
export async function verifyCoremailReleaseLock(input) {
  const policy = lockConfiguration(input);
  const { bytes, receipt: stored } = readReceiptDocument(policy.path, 'lock');
  if (!isSha256(input.expectedDigest) || stored?.schema !== LOCK_SCHEMA || stored.evidence !== policy.evidence
      || stored.sourceRevision !== policy.sourceRevision || sha256Of(bytes) !== input.expectedDigest) {
    receiptError('lock', 'INVALID', 'the stored lock does not match the approved digest and verification policy');
  }
  const verified = await verifiedStagedBatch(input, (selection) => lockedCandidate(stored, selection));
  const checked = await checkedReleaseLock(verified, policy, input);
  if (checked.digest !== input.expectedDigest) {
    receiptError('lock', 'INVALID', 'the current verified inputs differ from the sealed batch');
  }
  await verified.recheckOriginals();
  const current = readReceiptDocument(policy.path, 'lock');
  if (sha256Of(current.bytes) !== input.expectedDigest) {
    receiptError('lock', 'INVALID', 'the stored lock changed during verification');
  }
  return checked;
}

async function resumeBatch({ path, stage, verifyStage, batch }, input) {
  if (verifyStage) {
    const verified = await verifyCoremailStagedBatch({ selectionPath: path, stagePath: stage, batch, ...input });
    return { assetCount: verified.assets.length, verified: true };
  }
  const selection = readSelection(path, batch, input.repositoryId);
  if (stage !== undefined) requireNewReceipt(stage, 'stage');
  const candidate = await recheckBatchCandidate(selection, input);
  if (stage !== undefined) {
    await stageAssets(stage, selection, candidate, input);
    return { assetCount: candidate.assets.length, staged: true };
  }
  return { assetCount: candidate.assets.length };
}

async function prepareBatch({ store, batch }, input) {
  const { directory, selectionPath: path, stagePath: stage } = coremailBatchPaths(store, batch, { create: true });
  const verifyStage = receiptExists(stage, 'stage');
  if (verifyStage || receiptExists(path, 'selection')) {
    return resumeBatch({ path, stage, verifyStage, batch }, input);
  }

  // A staging directory can survive interruption before the stage receipt is published.
  if (readdirSync(directory).some((entry) => entry.startsWith('.coremail-stage-'))) {
    receiptError('selection', 'INVALID', 'the batch contains staged files but has no selection receipt');
  }
  requireNewReceipt(path, 'selection');
  const candidate = await confirmedCandidate(input);
  const selection = writeSelection(path, batch, candidate);
  await stageAssets(stage, selection, candidate, input);
  return { assetCount: candidate.assets.length, staged: true };
}

async function selectRelease(args) {
  let context;
  if (args.recordLock) {
    if (!['private', 'private-test'].includes(process.env.HELUO_COREMAIL_BUILD_MODE)) {
      fail('COREMAIL_BUILD_CONFIG', 'closure recording requires a controlled build mode');
    }
    const { loadCoremailBuildContext } = await import('./coremail-build-context.mjs');
    coremailBatchPaths(args.store, args.batch, { create: true });
    context = await loadCoremailBuildContext(args.batch).catch(() => {
      fail('COREMAIL_BUILD_CONFIG', 'the controlled Coremail build inputs are invalid or unavailable');
    });
    if (context.batchStore !== resolve(args.store) || context.release.repositoryId !== args.repositoryId) {
      fail('COREMAIL_BUILD_CONFIG', 'the controlled inputs do not match the batch store and repository');
    }
    const expectedDigest = process.env.HELUO_COREMAIL_RELEASE_LOCK_SHA256;
    if (expectedDigest !== undefined || receiptExists(context.lockPath, 'lock')) {
      if (expectedDigest === undefined) {
        receiptError('lock', 'EXISTS', 'the existing lock requires its previously approved SHA-256');
      }
      const { bytes, receipt } = readReceiptDocument(context.lockPath, 'lock');
      if (!isSha256(expectedDigest) || sha256Of(bytes) !== expectedDigest) {
        receiptError('lock', 'INVALID', 'the stored lock does not match the approved digest');
      }
      const sourceRevision = context.release.sourceRevision ?? receipt?.sourceRevision;
      const locked = await verifyCoremailReleaseLock({ ...context.release, sourceRevision, expectedDigest });
      return { assetCount: locked.lock.assets.length, verified: true, lockSha256: locked.digest };
    }
  }
  const input = {
    repositoryUrl: await coremailActionsInput('HELUO_COREMAIL_REPOSITORY_URL').catch(() => {
      fail('COREMAIL_BUILD_CONFIG', 'the Coremail repository Action variable is unavailable');
    }),
    repositoryId: args.repositoryId,
    token: process.env.GH_TOKEN,
  };
  if (args.store !== undefined) {
    const result = await prepareBatch(args, input);
    if (context !== undefined) {
      const locked = await recordCoremailReleaseLock({ ...context.release, ...input });
      result.lockSha256 = locked.digest;
    }
    return result;
  }
  if (args.path !== undefined && !args.record) return resumeBatch(args, input);
  if (args.record) requireNewReceipt(args.path, 'selection');
  const candidate = await confirmedCandidate(input);
  if (args.record) writeSelection(args.path, args.batch, candidate);
  return { assetCount: candidate.assets.length };
}

async function main() {
  const result = await selectRelease(argsOf(process.argv.slice(2)));
  console.log(JSON.stringify({ selected: true, ...result }));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(error instanceof CoremailReleaseError
      ? `${error.code}: ${error.message}\n`
      : 'COREMAIL_RELEASE_FAILED: unexpected selection error\n');
    process.exitCode = 1;
  });
}
