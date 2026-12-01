import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const GITHUB_REPOSITORY_URL = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})\/?$/u;
const CANDIDATE_SCHEMA = 'heluo-coremail-release-candidate/1';
const SHA256_DIGEST = /^sha256:[a-f0-9]{64}$/u;
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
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

/**
 * Resolve metadata for a new batch, or recheck a previously selected candidate by ID.
 * The candidate is intended for controlled preparation and carries no authorization
 * to package bytes. Keep it inside that environment.
 */
export async function resolveCoremailReleaseCandidate({
  repositoryUrl, repositoryId, token, pinned, fetchImpl = globalThis.fetch,
}) {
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
  const candidate = {
    schema: CANDIDATE_SCHEMA,
    repositoryId,
    releaseId: release.id,
    tag: release.tag_name,
    publishedAt,
    resolvedAt: resolvedAt ?? new Date().toISOString(),
    assets: releaseAssets(release.assets),
  };
  if (pinned !== undefined && !isDeepStrictEqual(pinned, candidate)) {
    fail('COREMAIL_CANDIDATE_CHANGED', 'the selected Release or its assets have changed');
  }
  return candidate;
}

async function main() {
  let id;
  try {
    id = parseArgs({ options: { 'repository-id': { type: 'string' } } }).values['repository-id'];
  } catch {
    fail('COREMAIL_RELEASE_CONFIG', 'usage: coremail-release.mjs --repository-id <trusted numeric ID>');
  }
  const input = {
    repositoryUrl: process.env.HELUO_COREMAIL_REPOSITORY_URL,
    repositoryId: /^\d+$/u.test(id ?? '') ? Number(id) : undefined,
    token: process.env.GH_TOKEN,
  };
  const selected = await resolveCoremailReleaseCandidate(input);
  const { assets } = await resolveCoremailReleaseCandidate({ ...input, pinned: selected });
  console.log(JSON.stringify({ selected: true, assetCount: assets.length }));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(error instanceof CoremailReleaseError
      ? `${error.code}: ${error.message}\n`
      : 'COREMAIL_RELEASE_FAILED: unexpected selection error\n');
    process.exitCode = 1;
  });
}
