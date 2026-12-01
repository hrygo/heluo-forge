import { linkSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { assertOutsideDirectory, SHA256, sha256Of, stableJson, versionFromTag } from './release-support.mjs';

const GITHUB_REPOSITORY_URL = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})\/?$/u;
const CANDIDATE_SCHEMA = 'heluo-coremail-release-candidate/1';
const SELECTION_SCHEMA = 'heluo-coremail-release-selection/1';
const SHA256_DIGEST = /^sha256:[a-f0-9]{64}$/u;
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const CHECKOUT = fileURLToPath(new URL('../../', import.meta.url));
const isId = (value) => Number.isSafeInteger(value) && value > 0;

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
    if (!isId(id) || ids.has(id) || typeof name !== 'string' || !ASSET_NAME.test(name) || names.has(name)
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

function argsOf(argv) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: {
      'repository-id': { type: 'string' },
      'record-selection': { type: 'string' },
      'resume-selection': { type: 'string' },
      tag: { type: 'string' },
      corp: { type: 'string' },
      'source-commit': { type: 'string' },
    } }));
  } catch {
    fail('COREMAIL_RELEASE_CONFIG', 'use --repository-id and optionally --record-selection or --resume-selection with --tag, --corp and --source-commit');
  }
  const repositoryId = /^\d+$/u.test(values['repository-id'] ?? '') ? Number(values['repository-id']) : undefined;
  if (!isId(repositoryId)) fail('COREMAIL_RELEASE_CONFIG', 'a trusted numeric repository ID is required');
  const output = values['record-selection'];
  const resume = values['resume-selection'];
  const { tag, corp, 'source-commit': sourceCommit } = values;
  if (output === undefined && resume === undefined && tag === undefined && corp === undefined && sourceCommit === undefined) {
    return { repositoryId };
  }
  const privateBuild = /^\d+$/u.test(corp ?? '') ? Number(corp) : undefined;
  const version = versionFromTag(tag);
  if ((output === undefined) === (resume === undefined) || (output ?? resume) === ''
      || version === null || tag !== `v${version}` || !isId(privateBuild)
      || sourceCommit?.length !== 40 || !/^[a-f0-9]{40}$/u.test(sourceCommit)) {
    fail('COREMAIL_RELEASE_CONFIG', 'a selection requires one action and the Forge release tag, private build number and source commit');
  }
  let path;
  try {
    path = assertOutsideDirectory(output ?? resume, CHECKOUT, 'selection receipt');
  } catch {
    fail('COREMAIL_RELEASE_CONFIG', 'the selection receipt path must be outside the checkout');
  }
  return { repositoryId, record: output !== undefined, path, batch: { tag, privateBuild, sourceCommit } };
}

function requireNewSelection(path) {
  let found;
  try {
    found = lstatSync(path, { throwIfNoEntry: false });
  } catch {
    fail('COREMAIL_SELECTION_IO', 'cannot inspect the selection receipt path');
  }
  if (found !== undefined) fail('COREMAIL_SELECTION_EXISTS', 'this selection receipt already exists');
}

function readSelection(path, batch, repositoryId) {
  let stored;
  try {
    if (lstatSync(path).isFile()) stored = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail('COREMAIL_SELECTION_INVALID', 'cannot read a valid selection receipt');
  }
  const { releaseId, resolvedAt, metadataSha256 } = stored ?? {};
  const receipt = { schema: SELECTION_SCHEMA, batch, repositoryId, releaseId, resolvedAt, metadataSha256 };
  if (!isDeepStrictEqual(stored, receipt) || !isId(releaseId) || typeof resolvedAt !== 'string' || utcTime(resolvedAt) !== resolvedAt
      || typeof metadataSha256 !== 'string' || !SHA256.test(metadataSha256)) {
    fail('COREMAIL_SELECTION_INVALID', 'the selection receipt does not match the requested batch and repository');
  }
  return receipt;
}

function writeSelection(path, batch, candidate) {
  const { repositoryId, releaseId, resolvedAt } = candidate;
  const receipt = { schema: SELECTION_SCHEMA, batch, repositoryId, releaseId, resolvedAt, metadataSha256: selectionDigest(candidate) };
  let directory;
  try {
    directory = mkdtempSync(join(dirname(path), '.coremail-selection-'));
    const temporary = join(directory, 'receipt.json');
    writeFileSync(temporary, stableJson(receipt), { mode: 0o600, flag: 'wx', flush: true });
    // Publish the complete file in one operation with no overwrite, even on a concurrent selection.
    linkSync(temporary, path);
  } catch (error) {
    if (error.code === 'EEXIST') fail('COREMAIL_SELECTION_EXISTS', 'this selection receipt already exists');
    fail('COREMAIL_SELECTION_IO', 'cannot publish the selection receipt');
  } finally {
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  }
}

async function main() {
  const args = argsOf(process.argv.slice(2));
  const input = {
    repositoryUrl: process.env.HELUO_COREMAIL_REPOSITORY_URL,
    repositoryId: args.repositoryId,
    token: process.env.GH_TOKEN,
  };
  let candidate;
  if (args.path !== undefined && !args.record) {
    const { repositoryId, releaseId, resolvedAt, metadataSha256 } = readSelection(args.path, args.batch, args.repositoryId);
    candidate = await fetchCandidate(input, { schema: CANDIDATE_SCHEMA, repositoryId, releaseId, resolvedAt });
    if (selectionDigest(candidate) !== metadataSha256) {
      fail('COREMAIL_CANDIDATE_CHANGED', 'the selected Release or its assets have changed');
    }
  } else {
    if (args.record) requireNewSelection(args.path);
    const selected = await resolveCoremailReleaseCandidate(input);
    candidate = await resolveCoremailReleaseCandidate({ ...input, pinned: selected });
    if (args.record) writeSelection(args.path, args.batch, candidate);
  }
  console.log(JSON.stringify({ selected: true, assetCount: candidate.assets.length }));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(error instanceof CoremailReleaseError
      ? `${error.code}: ${error.message}\n`
      : 'COREMAIL_RELEASE_FAILED: unexpected selection error\n');
    process.exitCode = 1;
  });
}
