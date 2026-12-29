/**
 * Build-time acquisition and materialization of the upstream PPT report skill.
 *
 * The private release asset is treated as opaque upstream content: its bytes
 * are verified, unzipped safely, and copied to their original paths. Nothing
 * else is added, rewritten, or removed.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import {
  PptReportSnapshotError,
  PPT_REPORT_ERROR_CODES,
  SOURCE_SCHEMA,
  validateAndLoadPptReportSnapshot,
} from '../../packages/forge-plugin-ppt-report/src/snapshot.mjs';
import { readZipEntries } from './zip-archive.mjs';

export const DEFAULT_GITHUB_API = 'https://api.github.com';
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000;
export const PPT_REPORT_ARCHIVE_LIMITS = Object.freeze({
  archiveBytes: 32 * 1024 * 1024,
  totalBytes: 128 * 1024 * 1024,
  fileBytes: 32 * 1024 * 1024,
  entries: 2048,
});

export const PPT_REPORT_UPSTREAM_ERROR_CODES = Object.freeze({
  POINTER_INVALID: 'PPT_REPORT_POINTER_INVALID',
  DOWNLOAD_FAILED: 'PPT_REPORT_DOWNLOAD_FAILED',
  ARCHIVE_INVALID: 'PPT_REPORT_ARCHIVE_INVALID',
  VALIDATION_FAILED: 'PPT_REPORT_VALIDATION_FAILED',
});

export class PptReportUpstreamError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'PptReportUpstreamError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const ASSET_ID_PATTERN = /^[1-9][0-9]{0,19}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:\.r[1-9][0-9]*)?(?:[-+][0-9A-Za-z.-]+)?$/u;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const REPOSITORY_METADATA_MAX_BYTES = 1024 * 1024;

function fail(code, message, details = undefined) {
  throw new PptReportUpstreamError(code, message, details);
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate the private repository that owns the release asset. */
export function parsePptReportRepository(value) {
  if (
    typeof value !== 'string'
    || !REPOSITORY_PATTERN.test(value)
    || value.split('/').some((part) => part === '.' || part === '..')
  ) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'must be a GitHub repository in owner/name form', { field: 'repository' });
  }
  return value;
}

/** Validate the compact pointer stored in the release configuration document. */
export function parsePptReportArchivePointer(value) {
  if (!isRecord(value)) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'ppt-report archive pointer must be an object', { field: 'assetId' });
  }
  const expected = ['assetId', 'sha256', 'version'];
  const keys = Object.keys(value).sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'ppt-report archive pointer has an invalid field set', { field: 'assetId' });
  }
  if (typeof value.assetId !== 'string' || !ASSET_ID_PATTERN.test(value.assetId)) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'must be a positive decimal GitHub Release asset ID', { field: 'assetId' });
  }
  if (typeof value.sha256 !== 'string' || !SHA256_PATTERN.test(value.sha256)) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'must be 64 lowercase hexadecimal characters', { field: 'sha256' });
  }
  if (typeof value.version !== 'string' || !VERSION_PATTERN.test(value.version)) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'must be a three-part version with optional .rN suffix such as 1.2.3 or 1.2.3.r1', { field: 'version' });
  }
  return Object.freeze({ assetId: value.assetId, sha256: value.sha256, version: value.version });
}

function isRateLimitedResponse(status, response) {
  if (status === 429) return true;
  if (status !== 403) return false;
  try {
    const remaining = response?.headers?.get?.('x-ratelimit-remaining');
    return typeof remaining === 'string' && remaining.trim() === '0';
  } catch {
    return false;
  }
}

async function readResponseBytesCapped(
  response,
  maxBytes,
  { onReadError, onSizeError, allowTextFallback = false },
) {
  if (response?.body === null || response?.body === undefined || typeof response.body.getReader !== 'function') {
    let bytes;
    try {
      if (typeof response?.arrayBuffer === 'function') {
        bytes = Buffer.from(await response.arrayBuffer());
      } else if (allowTextFallback && typeof response?.text === 'function') {
        bytes = Buffer.from(await response.text(), 'utf8');
      } else {
        try { await response?.body?.cancel?.(); } catch { /* refusal is the outcome */ }
        return onReadError();
      }
    } catch {
      return onReadError();
    }
    if (bytes.length === 0 || bytes.length > maxBytes) {
      return onSizeError('empty-or-oversized');
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* size refusal is the outcome */ }
        return onSizeError('oversized');
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof PptReportUpstreamError) throw error;
    return onReadError();
  } finally {
    try { reader.releaseLock?.(); } catch { /* already released */ }
  }
  if (total === 0) {
    return onSizeError('empty');
  }
  return Buffer.concat(chunks, total);
}

async function readCappedBody(response, maxBytes, assetId) {
  return readResponseBytesCapped(response, maxBytes, {
    onReadError: () => {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, `GitHub Release asset ${assetId} could not be read`);
    },
    onSizeError: (kind) => {
      const message = kind === 'empty'
        ? `GitHub Release asset ${assetId} is empty`
        : kind === 'oversized'
          ? `GitHub Release asset ${assetId} exceeds the ${maxBytes}-byte budget`
          : `GitHub Release asset ${assetId} is empty or exceeds the ${maxBytes}-byte budget`;
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, message);
    },
  });
}

async function assertRepositoryPrivate({
  assetId,
  repository,
  token,
  fetchImpl,
  apiBase,
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
}) {
  const unconfirmed = (detail = '') => {
    fail(
      PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED,
      `GitHub Release asset ${assetId} privacy could not be confirmed${detail}`,
    );
  };
  const url = `${apiBase.replace(/\/+$/u, '')}/repos/${repository}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'user-agent': 'heluo-forge-release-bundle',
        'x-github-api-version': '2022-11-28',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    unconfirmed();
  }
  const status = Number.isInteger(response?.status) ? response.status : 'unknown';
  if (status !== 200) {
    const rateLimited = isRateLimitedResponse(status, response);
    try { await response?.body?.cancel?.(); } catch { /* refusal is the outcome */ }
    unconfirmed(` (HTTP ${status}${rateLimited ? ', rate limited' : ''})`);
  }
  const bytes = await readResponseBytesCapped(response, REPOSITORY_METADATA_MAX_BYTES, {
    allowTextFallback: true,
    onReadError: () => unconfirmed(),
    onSizeError: () => unconfirmed(),
  });
  let metadata;
  try {
    metadata = JSON.parse(bytes.toString('utf8'));
  } catch {
    unconfirmed();
  }
  if (!isRecord(metadata)) {
    unconfirmed();
  }
  if (
    metadata.full_name !== undefined
    && (typeof metadata.full_name !== 'string' || metadata.full_name.toLowerCase() !== repository.toLowerCase())
  ) {
    unconfirmed();
  }
  if (metadata.private === false || metadata.visibility === 'public') {
    fail(
      PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED,
      `GitHub Release asset ${assetId} is publicly reachable; store it in a private repository`,
    );
  }
  if (
    metadata.private !== true
    || (metadata.visibility !== undefined && metadata.visibility !== 'private')
  ) {
    unconfirmed();
  }
}

/**
 * Download one private GitHub Release asset. Repository metadata is checked
 * with the bearer token first so privacy verification uses the token's rate
 * limit quota and covers draft releases; token and response bodies never appear
 * in errors.
 */
export async function downloadGithubReleaseAsset({
  assetId,
  repository,
  token,
  fetchImpl = globalThis.fetch,
  apiBase = DEFAULT_GITHUB_API,
  maxBytes = PPT_REPORT_ARCHIVE_LIMITS.archiveBytes,
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  requirePrivate = true,
}) {
  try {
    parsePptReportRepository(repository);
  } catch {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, 'the release asset repository is unavailable or invalid');
  }
  if (typeof token !== 'string' || token === '') {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, 'a GitHub token is unavailable for the private release asset download');
  }
  const base = apiBase.replace(/\/+$/u, '');
  if (requirePrivate) await assertRepositoryPrivate({ assetId, repository, token, fetchImpl, apiBase: base, timeoutMs });
  const url = `${base}/repos/${repository}/releases/assets/${assetId}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        accept: 'application/octet-stream',
        authorization: `Bearer ${token}`,
        'user-agent': 'heluo-forge-release-bundle',
        'x-github-api-version': '2022-11-28',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, `GitHub Release asset ${assetId} could not be downloaded`);
  }
  if (response?.ok !== true) {
    const status = Number.isInteger(response?.status) ? response.status : 'unknown';
    const rateLimited = isRateLimitedResponse(status, response);
    try { await response?.body?.cancel?.(); } catch { /* refusal is the outcome */ }
    fail(
      PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED,
      `GitHub Release asset ${assetId} returned HTTP ${status}${rateLimited ? ' (rate limited)' : ''}`,
    );
  }
  return readCappedBody(response, maxBytes, assetId);
}

function assertCleanDestination(destination) {
  const dest = resolve(destination);
  if (existsSync(dest)) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, 'PPT report snapshot destination must not exist');
  }
  return dest;
}

function normalizedArchivePath(path) {
  return path.startsWith('./') ? path.slice(2) : path;
}

/**
 * Safely extract a verified `.skill` archive into a clean snapshot directory.
 * All upstream files keep their original relative paths and bytes; nothing is
 * added, rewritten, or removed.
 */
export function extractAndStagePptReportArchive({
  archiveBytes,
  destination,
  pointer,
}) {
  const normalized = parsePptReportArchivePointer(pointer);
  if (!(archiveBytes instanceof Uint8Array)) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive bytes must be a byte buffer');
  }
  const bytes = Buffer.from(archiveBytes);
  if (bytes.length === 0 || bytes.length > PPT_REPORT_ARCHIVE_LIMITS.archiveBytes) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive is empty or exceeds the archive size budget');
  }
  if (sha256Hex(bytes) !== normalized.sha256) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive SHA-256 does not match pptReportSha256');
  }

  let entries;
  try {
    entries = readZipEntries(bytes, {
      withContent: true,
      limits: {
        archiveBytes: PPT_REPORT_ARCHIVE_LIMITS.archiveBytes,
        totalBytes: PPT_REPORT_ARCHIVE_LIMITS.totalBytes,
        fileBytes: PPT_REPORT_ARCHIVE_LIMITS.fileBytes,
      },
    });
  } catch (error) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `archive is not a safe readable zip: ${error?.message ?? 'unknown archive error'}`);
  }
  if (entries.length === 0 || entries.length > PPT_REPORT_ARCHIVE_LIMITS.entries) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `archive must contain 1 to ${PPT_REPORT_ARCHIVE_LIMITS.entries} entries`);
  }

  const fileEntries = entries
    .filter((entry) => !entry.directory)
    .map((entry) => ({ ...entry, path: normalizedArchivePath(entry.path) }));
  if (fileEntries.length === 0) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive contains no regular files');
  }

  let rootPrefix = '';
  if (!fileEntries.some((entry) => entry.path === 'SKILL.md')) {
    const tops = new Set(fileEntries.map((entry) => entry.path.split('/')[0]));
    const top = [...tops][0];
    if (tops.size !== 1 || !fileEntries.some((entry) => entry.path === `${top}/SKILL.md`)) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive must contain SKILL.md at its root or under one top-level directory');
    }
    rootPrefix = `${top}/`;
  }

  const files = new Map();
  const seenLower = new Map();
  for (const entry of fileEntries) {
    const rel = rootPrefix === '' ? entry.path : entry.path.slice(rootPrefix.length);
    if (rel === '' || rel.startsWith('/') || rel.split('/').includes('..')) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive contains an invalid upstream path');
    }
    const lower = rel.toLowerCase();
    if (files.has(rel) || seenLower.has(lower)) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `archive contains duplicate or case-colliding path: ${rel}`);
    }
    seenLower.set(lower, rel);
    files.set(rel, Buffer.from(entry.content));
  }

  const dest = assertCleanDestination(destination);
  const parent = dirname(dest);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const staging = join(parent, `.ppt-report-stage-${process.pid}-${randomBytes(6).toString('hex')}`);
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  try {
    for (const [rel, content] of [...files.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) {
      const target = join(staging, ...rel.split('/'));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, { mode: 0o644 });
    }
    let loaded;
    try {
      loaded = validateAndLoadPptReportSnapshot(staging, { allowSourceFallback: false });
    } catch (error) {
      if (error instanceof PptReportSnapshotError) {
        fail(PPT_REPORT_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, error.message, { snapshotCode: error.code });
      }
      throw error;
    }
    if (loaded.version !== normalized.version) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, 'archive VERSION does not match configured pptReportVersion');
    }
    const provenance = {
      schema: SOURCE_SCHEMA,
      source: 'github-release-asset',
      assetId: normalized.assetId,
      version: loaded.version,
      archiveSha256: normalized.sha256,
      archiveBytes: bytes.length,
      skillName: loaded.skill.name,
    };
    renameSync(staging, dest);
    return provenance;
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

/** Download one release asset and materialize the verified snapshot. */
export async function downloadAndStagePptReportArchive({
  pointer,
  destination,
  repository,
  token,
  fetchImpl,
  apiBase,
  requirePrivate = true,
}) {
  const normalized = parsePptReportArchivePointer(pointer);
  const archiveBytes = await downloadGithubReleaseAsset({
    assetId: normalized.assetId,
    repository,
    token,
    fetchImpl,
    apiBase,
    requirePrivate,
  });
  return extractAndStagePptReportArchive({ archiveBytes, destination, pointer: normalized });
}
