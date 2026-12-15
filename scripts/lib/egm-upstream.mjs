/**
 * Build-time upstream resolver, archive downloader, and admission gate for
 * `@heluo/forge-plugin-egm`.
 *
 * Resolves `google/elephant-goldfish-model` `main` HEAD commit SHA (or uses a
 * tag-pinned commit when rerunning an existing draft release), downloads the
 * immutable commit tarball from codeload, extracts allowlisted directories
 * without symlinks or test paths, and validates the snapshot fail-closed via
 * `validateAndLoadEgmSnapshot`.
 */
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';

import {
  EGM_SOURCE_SCHEMA,
  EGM_UPSTREAM_LICENSE,
  EGM_UPSTREAM_REF,
  EGM_UPSTREAM_REPO,
  EgmSnapshotError,
  validateAndLoadEgmSnapshot,
} from '../../packages/forge-plugin-egm/src/snapshot.mjs';
import { stableJson } from './release-support.mjs';
import { RELEASE_MANIFEST_FILE } from './release-manifest.mjs';

export const GITHUB_API = 'https://api.github.com';
export const GITHUB_CODELOAD = 'https://codeload.github.com';
export const EGM_PLUGIN_PACKAGE = '@heluo/forge-plugin-egm';
export const EGM_UPSTREAM_ARCHIVE_LIMITS = Object.freeze({
  compressedBytes: 32 * 1024 * 1024,
  inflatedBytes: 128 * 1024 * 1024,
  fileBytes: 32 * 1024 * 1024,
});

const BLOCK_SIZE = 512;
const ZERO_BLOCK = Buffer.alloc(BLOCK_SIZE);
const COMMIT_SHA = /^[0-9a-f]{40}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const REPOSITORY_SLUG = /^[A-Za-z0-9][A-Za-z0-9.-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/u;

export const EGM_UPSTREAM_ERROR_CODES = Object.freeze({
  RESOLVE_FAILED: 'EGM_UPSTREAM_RESOLVE_FAILED',
  DOWNLOAD_FAILED: 'EGM_UPSTREAM_DOWNLOAD_FAILED',
  ARCHIVE_INVALID: 'EGM_UPSTREAM_ARCHIVE_INVALID',
  VALIDATION_FAILED: 'EGM_UPSTREAM_VALIDATION_FAILED',
  TAG_COMMIT_RESOLVE_FAILED: 'EGM_TAG_COMMIT_RESOLVE_FAILED',
});

export class EgmUpstreamError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'EgmUpstreamError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function fail(code, message, details) {
  throw new EgmUpstreamError(code, message, details);
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function githubHeaders({ token, accept }) {
  return {
    accept,
    'user-agent': 'heluo-forge-release-bundle',
    'x-github-api-version': '2022-11-28',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

function readOctal(header, offset, length, field) {
  const slice = header.subarray(offset, offset + length);
  if ((slice[0] & 0x80) !== 0) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `unsupported binary tar ${field} field`);
  }
  const text = slice.toString('latin1').replace(/[\0 ]/gu, '');
  if (text === '') return 0;
  if (!/^[0-7]+$/u.test(text)) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `invalid tar ${field} field`);
  }
  return Number.parseInt(text, 8);
}

function readText(header, offset, length) {
  const slice = header.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

function readPaxRecords(buffer) {
  const records = {};
  let offset = 0;
  while (offset < buffer.length) {
    const space = buffer.indexOf(0x20, offset);
    if (space === -1) fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'malformed pax header');
    const length = Number.parseInt(buffer.subarray(offset, space).toString('latin1'), 10);
    if (!Number.isInteger(length) || length <= 0 || offset + length > buffer.length) {
      fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'malformed pax header length');
    }
    const record = buffer.subarray(space + 1, offset + length).toString('utf8').replace(/\n$/u, '');
    const equals = record.indexOf('=');
    if (equals > 0) {
      const key = record.slice(0, equals);
      const value = record.slice(equals + 1);
      if (key === 'path') records.path = value;
      else if (key === 'comment') records.comment = value;
      else if (key === 'size') {
        const size = Number.parseInt(value, 10);
        if (!Number.isInteger(size) || size < 0) {
          fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'malformed pax size record');
        }
        records.size = size;
      }
    }
    offset += length;
  }
  return records;
}

const padded = (size) => Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;

function validateRelativeArchivePath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath === '' || rawPath.includes('\0') || rawPath.includes('\\')) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `unsafe tar entry path: ${JSON.stringify(rawPath)}`);
  }
  const clean = rawPath.replace(/\/+$/u, '');
  if (clean.startsWith('/') || clean.includes('//')) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `unsafe tar entry path: ${rawPath}`);
  }
  const parts = clean.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `path traversal in tar entry: ${rawPath}`);
  }
  return clean;
}

/**
 * Determine whether a repository-relative path belongs in the bundled EGM snapshot.
 * Excludes test directories, test files, hidden metadata, and non-EGM harnesses.
 */
export function isAllowlistedUpstreamPath(repoRelativePath) {
  const parts = repoRelativePath.split('/');
  if (parts.some((part) => ['test', 'tests', 'node_modules', '.git', '__pycache__'].includes(part))) {
    return false;
  }
  if (/\.test\.[cm]?js$/iu.test(repoRelativePath)) {
    return false;
  }
  if (repoRelativePath === 'LICENSE' || repoRelativePath === 'plugin.json') return true;
  return ['skills/', 'agents/', 'resources/', 'docs/'].some((prefix) => repoRelativePath.startsWith(prefix));
}

/**
 * Parse a gzipped upstream source tarball (e.g. GitHub codeload tar.gz).
 *
 * @param {Uint8Array} bytes
 * @returns {{entries: Array<{path: string, content: Buffer}>, globalComment?: string}}
 */
export function parseUpstreamTarGz(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'upstream archive bytes must be non-empty');
  }
  if (bytes.length > EGM_UPSTREAM_ARCHIVE_LIMITS.compressedBytes) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'upstream archive exceeds compressed size limit');
  }

  let tar;
  try {
    tar = gunzipSync(bytes, { maxOutputLength: EGM_UPSTREAM_ARCHIVE_LIMITS.inflatedBytes });
  } catch (error) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `upstream archive is not valid gzip: ${error.message}`);
  }

  const rawFiles = [];
  let offset = 0;
  let globalPax = {};
  let nextPax = {};
  let nextLongName;
  let topDir;

  while (offset + BLOCK_SIZE <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK_SIZE);
    if (header.equals(ZERO_BLOCK)) break;

    const size = readOctal(header, 124, 12, 'size');
    const typeflag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const name = readText(header, 0, 100);
    const prefix = readText(header, 345, 155);
    const bodyStart = offset + BLOCK_SIZE;
    if (bodyStart + size > tar.length) {
      fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `truncated tar entry: ${name}`);
    }

    if (typeflag === 'g') {
      globalPax = { ...globalPax, ...readPaxRecords(tar.subarray(bodyStart, bodyStart + size)) };
      offset = bodyStart + padded(size);
      continue;
    }
    if (typeflag === 'x') {
      nextPax = { ...nextPax, ...readPaxRecords(tar.subarray(bodyStart, bodyStart + size)) };
      offset = bodyStart + padded(size);
      continue;
    }
    if (typeflag === 'L') {
      nextLongName = tar.subarray(bodyStart, bodyStart + size).toString('utf8').replace(/\0+$/u, '');
      offset = bodyStart + padded(size);
      continue;
    }

    const rawPath = nextPax.path ?? nextLongName ?? (prefix ? `${prefix}/${name}` : name);
    const actualSize = nextPax.size ?? size;
    nextPax = {};
    nextLongName = undefined;

    if (typeflag === '5') {
      validateRelativeArchivePath(rawPath);
      offset = bodyStart + padded(actualSize);
      continue;
    }
    if (typeflag === '1' || typeflag === '2') {
      fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `forbidden link entry in upstream archive: ${rawPath}`);
    }
    if (typeflag !== '0') {
      fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `unsupported tar entry type "${typeflag}" for ${rawPath}`);
    }
    if (actualSize > EGM_UPSTREAM_ARCHIVE_LIMITS.fileBytes) {
      fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `file too large in upstream archive: ${rawPath}`);
    }

    const clean = validateRelativeArchivePath(rawPath);
    const slash = clean.indexOf('/');
    if (slash <= 0) {
      fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `tar entry missing top-level repository directory: ${clean}`);
    }
    const rootSegment = clean.slice(0, slash);
    if (topDir === undefined) topDir = rootSegment;
    else if (topDir !== rootSegment) {
      fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `multiple top-level directories in upstream archive: ${topDir}, ${rootSegment}`);
    }

    const repoPath = clean.slice(slash + 1);
    const content = Buffer.from(tar.subarray(bodyStart, bodyStart + actualSize));
    rawFiles.push({ path: repoPath, content });
    offset = bodyStart + padded(actualSize);
  }

  return {
    entries: rawFiles,
    globalComment: typeof globalPax.comment === 'string' ? globalPax.comment : undefined,
  };
}

/**
 * Resolve the current `main` HEAD commit SHA from upstream GitHub API.
 */
export async function resolveUpstreamMainCommit({
  fetchImpl = globalThis.fetch,
  apiBase = GITHUB_API,
  repository = EGM_UPSTREAM_REPO,
  ref = EGM_UPSTREAM_REF,
  token,
} = {}) {
  const base = apiBase.replace(/\/+$/u, '');
  const url = `${base}/repos/${repository}/commits/${encodeURIComponent(ref)}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: githubHeaders({ token, accept: 'application/vnd.github+json' }),
      cache: 'no-store',
    });
  } catch (error) {
    fail(EGM_UPSTREAM_ERROR_CODES.RESOLVE_FAILED, `failed to resolve ${repository}@${ref}: ${error.message}`);
  }
  if (!response?.ok) {
    fail(
      EGM_UPSTREAM_ERROR_CODES.RESOLVE_FAILED,
      `failed to resolve ${repository}@${ref}: HTTP ${response?.status ?? 'UNKNOWN'}`,
    );
  }
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    fail(EGM_UPSTREAM_ERROR_CODES.RESOLVE_FAILED, `invalid JSON from commits API: ${error.message}`);
  }
  const sha = payload?.sha;
  if (typeof sha !== 'string' || !COMMIT_SHA.test(sha)) {
    fail(EGM_UPSTREAM_ERROR_CODES.RESOLVE_FAILED, `upstream commit API returned invalid sha: ${JSON.stringify(sha)}`);
  }
  return sha;
}

/**
 * Download the immutable commit tarball from codeload (never a moving branch URL).
 */
export async function downloadUpstreamArchive({
  commit,
  fetchImpl = globalThis.fetch,
  codeloadBase = GITHUB_CODELOAD,
  repository = EGM_UPSTREAM_REPO,
  token,
} = {}) {
  if (typeof commit !== 'string' || !COMMIT_SHA.test(commit)) {
    fail(
      EGM_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED,
      `downloadUpstreamArchive requires an exact 40-hex commit SHA, got ${JSON.stringify(commit)}`,
    );
  }
  const base = codeloadBase.replace(/\/+$/u, '');
  const url = `${base}/${repository}/tar.gz/${commit}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: githubHeaders({ token, accept: 'application/octet-stream' }),
      redirect: 'follow',
      cache: 'no-store',
    });
  } catch (error) {
    fail(EGM_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, `failed to download ${url}: ${error.message}`);
  }
  if (!response?.ok) {
    fail(EGM_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, `downloading ${url} returned HTTP ${response?.status ?? 'UNKNOWN'}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > EGM_UPSTREAM_ARCHIVE_LIMITS.compressedBytes) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `downloaded archive has invalid size ${bytes.length}`);
  }
  return {
    bytes,
    archiveSha256: sha256Hex(bytes),
  };
}

function ensureCleanDestination(destination) {
  const dest = resolve(destination);
  if (existsSync(dest)) {
    const stats = lstatSync(dest);
    if (!stats.isDirectory() || readdirSync(dest).length > 0) {
      fail(EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, `EGM snapshot destination must not already exist or be non-empty: ${dest}`);
    }
  }
  return dest;
}

function finalizeValidatedSnapshot({ stagingDir, destination, commit, archiveSha256, ref, repository }) {
  let loaded;
  try {
    loaded = validateAndLoadEgmSnapshot(stagingDir, { requireSourceManifest: false });
  } catch (error) {
    if (error instanceof EgmSnapshotError) {
      fail(EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, error.message, { snapshotCode: error.code, ...error.details });
    }
    throw error;
  }

  const provenance = {
    schema: EGM_SOURCE_SCHEMA,
    repository,
    ref,
    commit,
    version: loaded.plugin.version,
    archiveSha256,
    license: EGM_UPSTREAM_LICENSE,
    skills: loaded.skills.map((skill) => skill.name),
  };
  writeFileSync(join(stagingDir, 'source.json'), stableJson(provenance));

  // Second pass with source.json present to ensure the final artifact passes runtime validation.
  try {
    validateAndLoadEgmSnapshot(stagingDir, { requireSourceManifest: true });
  } catch (error) {
    if (error instanceof EgmSnapshotError) {
      fail(EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, error.message, { snapshotCode: error.code, ...error.details });
    }
    throw error;
  }

  if (existsSync(destination)) rmSync(destination, { recursive: true, force: true });
  renameSync(stagingDir, destination);

  return {
    repository,
    ref,
    commit,
    version: loaded.plugin.version,
    archiveSha256,
    license: EGM_UPSTREAM_LICENSE,
    skillCount: loaded.skills.length,
    skills: provenance.skills,
  };
}

/**
 * Extract allowlisted files from an upstream tar.gz archive, run the admission
 * validator, and atomically write the verified snapshot to `destination`.
 */
export function extractAndValidateUpstreamArchive({
  archiveBytes,
  commit,
  archiveSha256,
  destination,
  ref = EGM_UPSTREAM_REF,
  repository = EGM_UPSTREAM_REPO,
}) {
  if (typeof commit !== 'string' || !COMMIT_SHA.test(commit)) {
    fail(EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, `commit must be a 40-hex SHA, got ${JSON.stringify(commit)}`);
  }
  const computedSha256 = sha256Hex(archiveBytes);
  const digest = archiveSha256 ?? computedSha256;
  if (!SHA256_HEX.test(digest) || digest !== computedSha256) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive SHA-256 mismatch');
  }

  const dest = ensureCleanDestination(destination);
  const parent = dirname(dest);
  mkdirSync(parent, { recursive: true });
  const stagingDir = join(parent, `.egm-upstream-stage-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(stagingDir, { recursive: true, mode: 0o700 });

  try {
    const { entries } = parseUpstreamTarGz(archiveBytes);
    const seen = new Set();
    for (const entry of entries) {
      if (!isAllowlistedUpstreamPath(entry.path)) continue;
      if (seen.has(entry.path)) {
        fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `duplicate archive path ${entry.path}`);
      }
      seen.add(entry.path);
      const target = join(stagingDir, entry.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, entry.content, { mode: 0o644 });
    }
    return finalizeValidatedSnapshot({ stagingDir, destination: dest, commit, archiveSha256: digest, ref, repository });
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

function collectAllowlistedDirectoryFiles(rootDir, currentDir = rootDir, files = []) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const full = join(currentDir, entry.name);
    const stats = lstatSync(full);
    if (stats.isSymbolicLink()) {
      fail(EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, `local snapshot contains symbolic link: ${relative(rootDir, full)}`);
    }
    if (stats.isDirectory()) {
      collectAllowlistedDirectoryFiles(rootDir, full, files);
    } else if (stats.isFile()) {
      const rel = relative(rootDir, full).split(sep).join('/');
      if (isAllowlistedUpstreamPath(rel)) files.push({ rel, full });
    }
  }
  return files;
}

/**
 * Synchronously stage and validate an EGM snapshot from a local `.tar.gz` archive
 * or extracted directory (for offline builds and tests).
 */
export function stageEgmUpstreamFromLocal({
  fromPath,
  commit,
  destination,
  ref = EGM_UPSTREAM_REF,
  repository = EGM_UPSTREAM_REPO,
}) {
  const sourcePath = resolve(fromPath);
  if (!existsSync(sourcePath)) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `--from path does not exist: ${sourcePath}`);
  }
  const stats = statSync(sourcePath);
  if (stats.isFile()) {
    const archiveBytes = readFileSync(sourcePath);
    let resolvedCommit = commit;
    if (resolvedCommit === undefined) {
      const { globalComment } = parseUpstreamTarGz(archiveBytes);
      if (typeof globalComment === 'string' && COMMIT_SHA.test(globalComment)) {
        resolvedCommit = globalComment;
      }
    }
    if (typeof resolvedCommit !== 'string' || !COMMIT_SHA.test(resolvedCommit)) {
      fail(EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, 'local archive requires --commit <40-hex sha> or a commit comment in pax global header');
    }
    return extractAndValidateUpstreamArchive({
      archiveBytes,
      commit: resolvedCommit,
      archiveSha256: sha256Hex(archiveBytes),
      destination,
      ref,
      repository,
    });
  }

  if (!stats.isDirectory()) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `--from path must be a file or directory: ${sourcePath}`);
  }

  const dest = ensureCleanDestination(destination);
  const parent = dirname(dest);
  mkdirSync(parent, { recursive: true });
  const stagingDir = join(parent, `.egm-upstream-stage-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(stagingDir, { recursive: true, mode: 0o700 });

  try {
    let existingSource = null;
    if (existsSync(join(sourcePath, 'source.json'))) {
      existingSource = validateAndLoadEgmSnapshot(sourcePath, { requireSourceManifest: true }).source;
    }
    const files = collectAllowlistedDirectoryFiles(sourcePath);
    for (const { rel, full } of files) {
      const target = join(stagingDir, rel);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(full, target);
    }
    const resolvedCommit = commit ?? existingSource?.commit;
    if (typeof resolvedCommit !== 'string' || !COMMIT_SHA.test(resolvedCommit)) {
      fail(EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, 'local directory requires source.json or --commit <40-hex sha>');
    }
    const archiveSha256 = existingSource?.archiveSha256 ?? sha256Hex(Buffer.from(`${resolvedCommit}\n`));
    return finalizeValidatedSnapshot({
      stagingDir,
      destination: dest,
      commit: resolvedCommit,
      archiveSha256,
      ref: existingSource?.ref ?? ref,
      repository: existingSource?.repository ?? repository,
    });
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true });
    if (error instanceof EgmSnapshotError) {
      fail(EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, error.message, { snapshotCode: error.code, ...error.details });
    }
    throw error;
  }
}

/**
 * Resolve, download, and validate the upstream EGM snapshot into `destination`.
 */
export async function stageEgmUpstream({
  destination,
  commit,
  fromPath,
  fetchImpl = globalThis.fetch,
  apiBase = GITHUB_API,
  codeloadBase = GITHUB_CODELOAD,
  repository = EGM_UPSTREAM_REPO,
  ref = EGM_UPSTREAM_REF,
  token,
}) {
  if (fromPath !== undefined) {
    return stageEgmUpstreamFromLocal({ fromPath, commit, destination, ref, repository });
  }
  const resolvedCommit = commit ?? await resolveUpstreamMainCommit({ fetchImpl, apiBase, repository, ref, token });
  const { bytes, archiveSha256 } = await downloadUpstreamArchive({
    commit: resolvedCommit,
    fetchImpl,
    codeloadBase,
    repository,
    token,
  });
  return extractAndValidateUpstreamArchive({
    archiveBytes: bytes,
    commit: resolvedCommit,
    archiveSha256,
    destination,
    ref,
    repository,
  });
}

/**
 * Resolve whether an existing draft Release for `tag` already pinned an EGM
 * upstream commit. Rerunning the same tag with the same `privateBuild` reuses
 * that commit so output bytes stay reproducible; bumping `privateBuild`
 * (`-corp.N`) clears the pin and resolves current `main`.
 */
export async function resolveTagPinnedEgmCommit({
  tag,
  repo,
  privateBuild = 1,
  token,
  apiBase = GITHUB_API,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof tag !== 'string' || tag.trim() === '') {
    fail(EGM_UPSTREAM_ERROR_CODES.TAG_COMMIT_RESOLVE_FAILED, 'tag is required');
  }
  if (typeof repo !== 'string' || !REPOSITORY_SLUG.test(repo)) {
    fail(EGM_UPSTREAM_ERROR_CODES.TAG_COMMIT_RESOLVE_FAILED, `invalid repository slug: ${JSON.stringify(repo)}`);
  }
  if (!Number.isSafeInteger(privateBuild) || privateBuild < 1) {
    fail(EGM_UPSTREAM_ERROR_CODES.TAG_COMMIT_RESOLVE_FAILED, 'privateBuild must be a positive integer');
  }

  const base = apiBase.replace(/\/+$/u, '');
  let draftRelease = null;
  for (let page = 1; page <= 20; page += 1) {
    let response;
    try {
      response = await fetchImpl(`${base}/repos/${repo}/releases?per_page=100&page=${page}`, {
        headers: githubHeaders({ token, accept: 'application/vnd.github+json' }),
        cache: 'no-store',
      });
    } catch (error) {
      fail(EGM_UPSTREAM_ERROR_CODES.TAG_COMMIT_RESOLVE_FAILED, `failed to list releases: ${error.message}`);
    }
    if (!response?.ok) {
      fail(
        EGM_UPSTREAM_ERROR_CODES.TAG_COMMIT_RESOLVE_FAILED,
        `listing releases returned HTTP ${response?.status ?? 'UNKNOWN'}`,
      );
    }
    const pageReleases = await response.json();
    if (!Array.isArray(pageReleases) || pageReleases.length === 0) break;
    const match = pageReleases.find((release) => release?.tag_name === tag && release?.draft === true);
    if (match !== undefined) {
      draftRelease = match;
      break;
    }
    if (pageReleases.length < 100) break;
  }

  if (draftRelease === null) {
    return { pinned: false, reason: 'no-draft-release' };
  }
  const manifestAsset = (Array.isArray(draftRelease.assets) ? draftRelease.assets : [])
    .find((asset) => asset?.name === RELEASE_MANIFEST_FILE && Number.isSafeInteger(asset?.id));
  if (manifestAsset === undefined) {
    return { pinned: false, reason: 'no-release-manifest-asset' };
  }

  let assetResponse;
  try {
    assetResponse = await fetchImpl(`${base}/repos/${repo}/releases/assets/${manifestAsset.id}`, {
      headers: githubHeaders({ token, accept: 'application/octet-stream' }),
      redirect: 'follow',
      cache: 'no-store',
    });
  } catch (error) {
    fail(EGM_UPSTREAM_ERROR_CODES.TAG_COMMIT_RESOLVE_FAILED, `failed to read ${RELEASE_MANIFEST_FILE}: ${error.message}`);
  }
  if (!assetResponse?.ok) {
    fail(
      EGM_UPSTREAM_ERROR_CODES.TAG_COMMIT_RESOLVE_FAILED,
      `reading ${RELEASE_MANIFEST_FILE} returned HTTP ${assetResponse?.status ?? 'UNKNOWN'}`,
    );
  }

  let manifest;
  try {
    manifest = JSON.parse(await assetResponse.text());
  } catch (error) {
    fail(EGM_UPSTREAM_ERROR_CODES.TAG_COMMIT_RESOLVE_FAILED, `invalid ${RELEASE_MANIFEST_FILE} JSON: ${error.message}`);
  }

  const egmEntry = (Array.isArray(manifest?.packages) ? manifest.packages : [])
    .find((entry) => entry?.name === EGM_PLUGIN_PACKAGE);
  const recordedCommit = egmEntry?.upstream?.commit;
  if (typeof recordedCommit !== 'string' || !COMMIT_SHA.test(recordedCommit)) {
    return { pinned: false, reason: 'no-recorded-egm-commit' };
  }

  const recordedPrivateBuild = Number.isSafeInteger(manifest?.privateBuild) && manifest.privateBuild >= 1
    ? manifest.privateBuild
    : 1;
  if (privateBuild <= recordedPrivateBuild) {
    return {
      pinned: true,
      commit: recordedCommit,
      recordedPrivateBuild,
      reason: 'pinned-to-existing-tag-draft',
    };
  }
  return {
    pinned: false,
    previousCommit: recordedCommit,
    recordedPrivateBuild,
    reason: 'private-build-incremented',
  };
}
