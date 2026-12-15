/**
 * Build-time upstream archive downloader and admission gate for `@heluo/forge-plugin-egm`.
 *
 * The upstream commit and archive digest come from the checked-in lock file
 * (`docs/contracts/egm-upstream.lock.json`). Builds never resolve a moving branch;
 * a lock edit is a reviewed source change. The download is an immutable commit
 * tarball from codeload; extraction is allowlisted, link-safe and validated
 * fail-closed through `validateAndLoadEgmSnapshot`.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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

export const EGM_UPSTREAM_LOCK_SCHEMA = 'heluo-egm-upstream-lock/1';
export const EGM_UPSTREAM_LOCK_PATH = 'docs/contracts/egm-upstream.lock.json';

export const EGM_UPSTREAM_ERROR_CODES = Object.freeze({
  LOCK_INVALID: 'EGM_UPSTREAM_LOCK_INVALID',
  DOWNLOAD_FAILED: 'EGM_UPSTREAM_DOWNLOAD_FAILED',
  ARCHIVE_INVALID: 'EGM_UPSTREAM_ARCHIVE_INVALID',
  VALIDATION_FAILED: 'EGM_UPSTREAM_VALIDATION_FAILED',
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
  if (/\.test\.[cm]?js$/iu.test(repoRelativePath)) return false;
  // Skill-internal test prompts and scenarios are maintainer fixtures, not runtime instructions.
  if (/(^|\/)(TEST\.md|test_scenarios\.yaml)$/u.test(repoRelativePath)) return false;
  if (repoRelativePath === 'LICENSE' || repoRelativePath === 'plugin.json') return true;
  if (repoRelativePath === 'resources/README.md') return false;
  // Only docs the skills actually link to are shipped; design records and broad
  // manuals otherwise add broken links and unreviewed instruction surface.
  if (repoRelativePath.startsWith('docs/')) {
    return ['docs/claude.md', 'docs/codex.md', 'docs/harnesses.md'].includes(repoRelativePath);
  }
  return ['skills/', 'agents/', 'resources/'].some((prefix) => repoRelativePath.startsWith(prefix));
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
      if (bodyStart + padded(size) > tar.length) {
        fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `truncated tar entry: ${name}`);
      }
      globalPax = { ...globalPax, ...readPaxRecords(tar.subarray(bodyStart, bodyStart + size)) };
      offset = bodyStart + padded(size);
      continue;
    }
    if (typeflag === 'x') {
      if (bodyStart + padded(size) > tar.length) {
        fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `truncated tar entry: ${name}`);
      }
      nextPax = { ...nextPax, ...readPaxRecords(tar.subarray(bodyStart, bodyStart + size)) };
      offset = bodyStart + padded(size);
      continue;
    }
    if (typeflag === 'L') {
      if (bodyStart + padded(size) > tar.length) {
        fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `truncated tar entry: ${name}`);
      }
      nextLongName = tar.subarray(bodyStart, bodyStart + size).toString('utf8').replace(/\0+$/u, '');
      offset = bodyStart + padded(size);
      continue;
    }

    const rawPath = nextPax.path ?? nextLongName ?? (prefix ? `${prefix}/${name}` : name);
    if (nextPax.size !== undefined && nextPax.size !== size) {
      fail(
        EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID,
        `pax size override does not match the tar header size for ${rawPath}: ${nextPax.size} != ${size}`,
      );
    }
    const actualSize = nextPax.size ?? size;
    nextPax = {};
    nextLongName = undefined;
    // The header size checked above may be overridden by a PAX record. Re-check the
    // effective size before slicing so an oversized record cannot cause silent truncation.
    if (!Number.isSafeInteger(actualSize) || actualSize < 0
      || actualSize > EGM_UPSTREAM_ARCHIVE_LIMITS.fileBytes
      || bodyStart + actualSize > tar.length
      || bodyStart + padded(actualSize) > tar.length) {
      fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `truncated or oversized tar entry after PAX override: ${rawPath}`);
    }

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
  if (offset > tar.length || (offset + BLOCK_SIZE > tar.length && tar.subarray(offset).some((byte) => byte !== 0))) {
    fail(EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'truncated tar header at the end of the archive');
  }

  return {
    entries: rawFiles,
    globalComment: typeof globalPax.comment === 'string' ? globalPax.comment : undefined,
  };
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
  retryDelayMs = 200,
} = {}) {
  if (typeof commit !== 'string' || !COMMIT_SHA.test(commit)) {
    fail(
      EGM_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED,
      `downloadUpstreamArchive requires an exact 40-hex commit SHA, got ${JSON.stringify(commit)}`,
    );
  }
  const base = codeloadBase.replace(/\/+$/u, '');
  const url = `${base}/${repository}/tar.gz/${commit}`;
  const baseRequestOptions = {
    headers: githubHeaders({ token, accept: 'application/octet-stream' }),
    redirect: 'follow',
    cache: 'no-store',
  };
  let response;
  let lastFailure;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      response = await fetchImpl(url, { ...baseRequestOptions, signal: AbortSignal.timeout(30_000) });
      if (response?.ok) break;
      lastFailure = `HTTP ${response?.status ?? 'UNKNOWN'}`;
      if (response?.status !== 429 && !(response?.status >= 500)) break;
    } catch (error) {
      lastFailure = error.message;
    }
    if (attempt < 2 && retryDelayMs > 0) await new Promise((done) => setTimeout(done, retryDelayMs * (2 ** attempt)));
  }
  if (!response?.ok) {
    fail(EGM_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, `downloading ${url} failed: ${lastFailure ?? 'no response'}`);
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

function finalizeValidatedSnapshot({ stagingDir, destination, commit, archiveSha256, ref, repository, expectedVersion }) {
  let loaded;
  try {
    loaded = validateAndLoadEgmSnapshot(stagingDir, { requireSourceManifest: false });
  } catch (error) {
    if (error instanceof EgmSnapshotError) {
      fail(EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, error.message, { snapshotCode: error.code, ...error.details });
    }
    throw error;
  }

  validateExpectedVersion(loaded.plugin.version, expectedVersion);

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
  expectedVersion = undefined,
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
    return finalizeValidatedSnapshot({ stagingDir, destination: dest, commit, archiveSha256: digest, ref, repository, expectedVersion });
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw error;
  }
}

function validateExpectedVersion(loadedVersion, expectedVersion) {
  if (expectedVersion !== undefined && loadedVersion !== expectedVersion) {
    fail(
      EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED,
      `upstream plugin version ${JSON.stringify(loadedVersion)} does not match the upstream lock ${JSON.stringify(expectedVersion)}`,
    );
  }
}

/**
 * Validate and normalize one upstream lock object. Unknown and missing fields are
 * refused so two authors cannot spell the same lock two ways.
 */
export function parseEgmUpstreamLock(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, 'EGM upstream lock must be a JSON object');
  }
  const expectedKeys = ['archiveSha256', 'commit', 'license', 'ref', 'repository', 'schema', 'version'];
  const actualKeys = Object.keys(value).sort();
  if (actualKeys.length !== expectedKeys.length || actualKeys.some((key, index) => key !== expectedKeys[index])) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, `EGM upstream lock has an invalid field set: ${actualKeys.join(', ')}`);
  }
  if (value.schema !== EGM_UPSTREAM_LOCK_SCHEMA) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, `EGM upstream lock schema must be ${EGM_UPSTREAM_LOCK_SCHEMA}`);
  }
  if (value.repository !== EGM_UPSTREAM_REPO) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, `EGM upstream lock repository must be ${EGM_UPSTREAM_REPO}`);
  }
  if (value.ref !== EGM_UPSTREAM_REF) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, `EGM upstream lock ref must be ${EGM_UPSTREAM_REF}`);
  }
  if (typeof value.commit !== 'string' || !COMMIT_SHA.test(value.commit)) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, 'EGM upstream lock commit must be a 40-hex commit SHA');
  }
  if (typeof value.archiveSha256 !== 'string' || !SHA256_HEX.test(value.archiveSha256)) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, 'EGM upstream lock archiveSha256 must be a 64-hex digest');
  }
  if (typeof value.version !== 'string' || value.version.trim() === '' || value.version !== value.version.trim()) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, 'EGM upstream lock version must be a non-empty version string');
  }
  if (value.license !== EGM_UPSTREAM_LICENSE) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, `EGM upstream lock license must be ${EGM_UPSTREAM_LICENSE}`);
  }
  return Object.freeze({ ...value });
}

/** Read and validate the checked-in upstream lock. */
export function readEgmUpstreamLock(lockPath) {
  let text;
  try {
    text = readFileSync(lockPath, 'utf8');
  } catch (error) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, `cannot read EGM upstream lock ${lockPath}: ${error.message}`);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    fail(EGM_UPSTREAM_ERROR_CODES.LOCK_INVALID, `invalid JSON in EGM upstream lock ${lockPath}: ${error.message}`);
  }
  return parseEgmUpstreamLock(value);
}

/**
 * Download and validate the snapshot named by the checked-in lock. The digest is
 * checked against both the response bytes and the lock before extraction.
 */
export async function stageEgmUpstream({
  destination,
  lock,
  fetchImpl = globalThis.fetch,
  codeloadBase = GITHUB_CODELOAD,
  token,
  retryDelayMs = 200,
}) {
  const pinned = parseEgmUpstreamLock(lock);
  const { bytes, archiveSha256 } = await downloadUpstreamArchive({
    commit: pinned.commit,
    fetchImpl,
    codeloadBase,
    repository: pinned.repository,
    token,
    retryDelayMs,
  });
  if (archiveSha256 !== pinned.archiveSha256) {
    fail(
      EGM_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID,
      `archive SHA-256 for ${pinned.commit} does not match the EGM upstream lock`,
    );
  }
  return extractAndValidateUpstreamArchive({
    archiveBytes: bytes,
    commit: pinned.commit,
    archiveSha256: pinned.archiveSha256,
    destination,
    ref: pinned.ref,
    repository: pinned.repository,
    expectedVersion: pinned.version,
  });
}
