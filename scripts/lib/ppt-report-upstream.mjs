/**
 * Build-time acquisition and materialization of the upstream PPT report skill.
 *
 * The repository carries only the generic plugin shell. A release build fetches
 * the original `.skill` archive from a release asset in a dedicated private
 * GitHub repository named by the release configuration document, confirms the
 * asset is not publicly reachable, verifies its SHA-256, safely extracts it,
 * and materializes a read-only snapshot for the installed plugin. Nothing from
 * the archive is written to the source checkout.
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

import {
  FONTTOOLS_PATH,
  FONTTOOLS_VERSION,
  PPT_REPORT_ERROR_CODES,
  PptReportSnapshotError,
  SOURCE_SCHEMA,
  snapshotSummary,
  validateAndLoadPptReportSnapshot,
} from '../../packages/forge-plugin-ppt-report/src/snapshot.mjs';
import { readZipEntries } from './zip-archive.mjs';

export const DEFAULT_GITHUB_API = 'https://api.github.com';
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
const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/u;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const FORBIDDEN_SEGMENTS = new Set(['.git', '.venv', '__pycache__', 'coverage', 'node_modules', 'test', 'tests']);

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
    || /\s/u.test(value)
    || value.split('/').some((part) => part === '.' || part === '..')
  ) {
    fail(
      PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID,
      'must be a GitHub repository in owner/name form',
      { field: 'repository' },
    );
  }
  return value;
}

/** Validate the compact pointer stored in the release configuration document. */
export function parsePptReportArchivePointer(value) {
  if (!isRecord(value)) fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'ppt-report archive pointer must be an object', { field: 'assetId' });
  const expected = ['assetId', 'sha256', 'version'];
  const keys = Object.keys(value).sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'ppt-report archive pointer has an invalid field set', { field: 'assetId' });
  }
  if (typeof value.assetId !== 'string' || !ASSET_ID_PATTERN.test(value.assetId) || /[\r\n]/u.test(value.assetId)) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'must be a positive decimal GitHub Release asset ID', { field: 'assetId' });
  }
  if (typeof value.sha256 !== 'string' || !SHA256_PATTERN.test(value.sha256) || /[\r\n]/u.test(value.sha256)) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'must be 64 lowercase hexadecimal characters', { field: 'sha256' });
  }
  if (typeof value.version !== 'string' || !VERSION_PATTERN.test(value.version) || /[\r\n]/u.test(value.version)) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.POINTER_INVALID, 'must be a three-part version such as 1.2.3', { field: 'version' });
  }
  return Object.freeze({ assetId: value.assetId, sha256: value.sha256, version: value.version });
}

async function readCappedBody(response, maxBytes, assetId) {
  const lengthHeader = response?.headers?.get?.('content-length');
  if (lengthHeader !== undefined && lengthHeader !== null && lengthHeader !== '') {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      fail(
        PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID,
        `GitHub Release asset ${assetId} exceeds the ${maxBytes}-byte archive budget`,
      );
    }
  }
  if (response?.body === null || response?.body === undefined || typeof response.body.getReader !== 'function') {
    let bytes;
    try {
      bytes = Buffer.from(await response.arrayBuffer());
    } catch {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, `GitHub Release asset ${assetId} could not be read`);
    }
    if (bytes.length === 0 || bytes.length > maxBytes) {
      fail(
        PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID,
        `GitHub Release asset ${assetId} is empty or exceeds the ${maxBytes}-byte archive budget`,
      );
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
        try { await reader.cancel(); } catch { /* the size refusal is the outcome */ }
        fail(
          PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID,
          `GitHub Release asset ${assetId} exceeds the ${maxBytes}-byte archive budget`,
        );
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof PptReportUpstreamError) throw error;
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, `GitHub Release asset ${assetId} could not be read`);
  } finally {
    try { reader.releaseLock?.(); } catch { /* nothing left to release */ }
  }
  if (total === 0) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `GitHub Release asset ${assetId} is empty`);
  }
  return Buffer.concat(chunks, total);
}

/**
 * A public repository exposes assets of published Releases to everyone. Probe
 * without credentials first: a private repository or an unpublished draft
 * Release answers 404, while a publicly reachable asset redirects or succeeds.
 */
async function assertAssetNotPublic({ assetId, repository, fetchImpl, apiBase }) {
  const url = `${apiBase.replace(/\/$/u, '')}/repos/${repository}/releases/assets/${assetId}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        accept: 'application/octet-stream',
        'user-agent': 'heluo-forge-release-bundle',
        'x-github-api-version': '2022-11-28',
      },
      redirect: 'manual',
    });
  } catch {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, `GitHub Release asset ${assetId} privacy could not be confirmed`);
  }
  const status = Number.isInteger(response?.status) ? response.status : 'unknown';
  if (status >= 200 && status < 400) {
    try { await response.body?.cancel?.(); } catch { /* the refusal is the outcome */ }
    fail(
      PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED,
      `GitHub Release asset ${assetId} is publicly reachable; store it in a private repository`,
    );
  }
  if (status !== 404) {
    try { await response?.body?.cancel?.(); } catch { /* the refusal is the outcome */ }
    fail(
      PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED,
      `GitHub Release asset ${assetId} privacy could not be confirmed (HTTP ${status})`,
    );
  }
  try { await response?.body?.cancel?.(); } catch { /* nothing left to release */ }
}

/**
 * Download one private GitHub Release asset from the configured repository. The
 * token and the response body never appear in a refusal message. Unless the caller
 * explicitly opts out for a unit test, an unauthenticated probe must answer
 * 404 before the authenticated download runs.
 */
export async function downloadGithubReleaseAsset({
  assetId,
  repository,
  token,
  fetchImpl = globalThis.fetch,
  apiBase = DEFAULT_GITHUB_API,
  maxBytes = PPT_REPORT_ARCHIVE_LIMITS.archiveBytes,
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
  if (requirePrivate) await assertAssetNotPublic({ assetId, repository, fetchImpl, apiBase });
  const url = `${apiBase.replace(/\/$/u, '')}/repos/${repository}/releases/assets/${assetId}`;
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
    });
  } catch {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, `GitHub Release asset ${assetId} could not be downloaded`);
  }
  if (response?.ok !== true) {
    const status = Number.isInteger(response?.status) ? response.status : 'unknown';
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.DOWNLOAD_FAILED, `GitHub Release asset ${assetId} returned HTTP ${status}`);
  }
  return readCappedBody(response, maxBytes, assetId);
}

function cleanArchivePath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath === '' || rawPath.includes('\0') || rawPath.includes('\\')) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive contains an unsafe member path');
  }
  if (rawPath.startsWith('/')) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `archive contains an absolute member path: ${rawPath}`);
  }
  const parts = rawPath.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `archive contains an unsafe member path: ${rawPath}`);
  }
  return rawPath;
}

function isMacMetadata(path) {
  return path === '__MACOSX' || path.startsWith('__MACOSX/') || path.endsWith('/.DS_Store') || path === '.DS_Store';
}

/** The upstream skill's runtime data lives in `tests/fixtures/` and stays untouched. */
function runtimeFixtureParts(rel) {
  if (rel === 'tests' || rel === 'tests/fixtures' || rel.startsWith('tests/fixtures/')) {
    return rel.split('/').slice(2);
  }
  return rel.split('/');
}

function walkFiles(root, prefix = '') {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const stats = lstatSync(full);
    if (stats.isSymbolicLink()) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `vendored fontTools contains a symlink: ${rel}`);
    }
    if (stats.isDirectory()) {
      if (FORBIDDEN_SEGMENTS.has(entry.name) || entry.name === '__pycache__') continue;
      files.push(...walkFiles(full, rel));
    } else if (stats.isFile()) {
      if (entry.name === '.DS_Store' || entry.name.endsWith('.pyc')) continue;
      files.push(rel);
    } else {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `vendored fontTools contains a non-regular entry: ${rel}`);
    }
  }
  return files;
}

function assertCleanDestination(destination) {
  const dest = resolve(destination);
  if (!existsSync(dest)) return dest;
  const stats = lstatSync(dest);
  if (!stats.isDirectory() || readdirSync(dest).length > 0) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, 'PPT report snapshot destination must not already exist or be non-empty');
  }
  return dest;
}

/**
 * Extract a verified `.skill` archive into a clean snapshot directory.
 * Returns the provenance manifest that the build writes beside the package.
 */
export function extractAndStagePptReportArchive({
  archiveBytes,
  destination,
  pointer,
  fontToolsDir,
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

  const fileEntries = entries.filter((entry) => !entry.directory && !isMacMetadata(entry.path));
  if (fileEntries.length === 0) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive contains no regular files');
  }

  let rootPrefix = '';
  if (!fileEntries.some((entry) => entry.path === 'SKILL.md')) {
    const tops = new Set(fileEntries.map((entry) => entry.path.split('/')[0]));
    if (tops.size !== 1) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive must contain SKILL.md at its root or under one top-level directory');
    }
    const top = [...tops][0];
    rootPrefix = `${top}/`;
    if (!fileEntries.every((entry) => entry.path.startsWith(rootPrefix))) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'archive top-level directory contains an unexpected path');
    }
  }

  const files = new Map();
  for (const entry of fileEntries) {
    const rel = cleanArchivePath(rootPrefix === '' ? entry.path : entry.path.slice(rootPrefix.length));
    if (runtimeFixtureParts(rel).some((part) => FORBIDDEN_SEGMENTS.has(part))) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `archive contains a non-release path: ${rel}`);
    }
    if (rel === '.DS_Store' || rel.endsWith('/.DS_Store') || rel.endsWith('.pyc') || /\.test\.[cm]?js$/u.test(rel)) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `archive contains a non-release file: ${rel}`);
    }
    if (files.has(rel)) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, `archive contains duplicate path: ${rel}`);
    }
    files.set(rel, Buffer.from(entry.content));
  }

  if (!existsSync(fontToolsDir) || !lstatSync(fontToolsDir).isDirectory()) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, 'vendored fontTools directory is missing from the build checkout');
  }
  if ([...files.keys()].some((rel) => rel.startsWith(`${FONTTOOLS_PATH}/`))) {
    fail(PPT_REPORT_UPSTREAM_ERROR_CODES.ARCHIVE_INVALID, 'upstream archive already contains scripts/fontTools; resolve the vendored runtime conflict before building');
  }
  for (const rel of walkFiles(fontToolsDir)) {
    files.set(`${FONTTOOLS_PATH}/${rel}`, readFileSync(join(fontToolsDir, rel)));
  }

  const adaptations = [
    `仅追加注入 ${FONTTOOLS_PATH}/（fontTools ${FONTTOOLS_VERSION} 最小 MIT 运行子集），补足内置 Python 的离线渲染依赖；归档内原有文件逐字节保留。`,
  ];

  const dest = assertCleanDestination(destination);
  const parent = dirname(dest);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const staging = join(parent, `.ppt-report-stage-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  try {
    for (const [rel, content] of [...files.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) {
      const target = join(staging, ...rel.split('/'));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, { mode: 0o644 });
    }

    let loaded;
    try {
      loaded = validateAndLoadPptReportSnapshot(staging, { requireSourceManifest: false });
    } catch (error) {
      if (error instanceof PptReportSnapshotError) {
        fail(PPT_REPORT_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, error.message, { snapshotCode: error.code, ...error.details });
      }
      throw error;
    }
    if (loaded.version !== normalized.version) {
      fail(PPT_REPORT_UPSTREAM_ERROR_CODES.VALIDATION_FAILED, 'archive VERSION does not match configured pptReportVersion');
    }
    const summary = snapshotSummary(staging);
    const provenance = {
      schema: SOURCE_SCHEMA,
      source: 'github-release-asset',
      assetId: normalized.assetId,
      version: loaded.version,
      archiveSha256: normalized.sha256,
      archiveBytes: bytes.length,
      skillName: loaded.skill.name,
      bundleSha256: summary.sha256,
      bundledFiles: summary.files,
      bundledBytes: summary.bytes,
      fontTools: { version: FONTTOOLS_VERSION, license: 'MIT', path: FONTTOOLS_PATH },
      adaptations,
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
  fontToolsDir,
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
  return extractAndStagePptReportArchive({ archiveBytes, destination, pointer: normalized, fontToolsDir });
}
