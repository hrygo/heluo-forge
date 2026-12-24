/**
 * Shared draft Release helpers for the employee package consumers
 * (CORP-DSH-PLAN-026 §4.0).
 *
 * Every downstream consumer of the employee package — the desktop staging, the
 * site package build, the draft verification and the desktop receipts — reads
 * the archive through this module: it locates the draft of a tag, downloads the
 * named employee ZIP from it, validates the employee source receipt and reads
 * the ZIP's entries, and stages verified files into a fresh output directory.
 *
 * The plugin tarballs are not assets of the Release: the enterprise base and
 * every desktop extension travel only inside the employee package, and the
 * draft verification refuses a managed tarball found on a draft.
 *
 * Fail-closed rules:
 *
 *   - The tag names an existing draft; these helpers never create a Release and
 *     never touch a published one (`RELEASE_MISSING`, `RELEASE_PUBLISHED`).
 *   - The employee package is named on the command line (`--source-asset`) and
 *     must exist on that draft (`SOURCE_ASSET_INVALID`). Matching by extension
 *     would silently pick another lane's archive the day one ships a `.zip`.
 *   - A download that is not a readable zip is refused under this module's own
 *     code (`ARCHIVE_INVALID`), never as a library error.
 *   - Nothing is written into `--output` until every check passed, and an
 *     output directory that already holds files is refused (`OUTPUT_EXISTS`).
 *   - The token is read from GH_TOKEN only. It is never a parameter, and it
 *     appears in no error message or receipt.
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { sha256 } from './lib/release-support.mjs';
import { ZIP_LIMITS, readZipEntries } from './lib/zip-archive.mjs';
import { ASSET_NAME, GITHUB_API } from './upload-draft-release.mjs';

const TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9.-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const PER_PAGE = 100;
const MAX_PAGES = 50;

export class PluginAssetError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'PluginAssetError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details) => {
  throw new PluginAssetError(code, message, details);
};

export function validateEmployeeSourceReceipt(receipt) {
  if (typeof receipt?.archiveSha256 !== 'string' || !SHA256.test(receipt.archiveSha256)
    || !Number.isSafeInteger(receipt.releaseId) || receipt.releaseId < 1
    || !Number.isSafeInteger(receipt.sourceAssetId) || receipt.sourceAssetId < 1
    || Object.keys(receipt).length !== 3) {
    fail('BAD_ARGUMENT', 'the employee source receipt has an invalid digest or asset identity');
  }
  return receipt;
}

/** Read the build digest and both identities before any request for the draft. */
export function readEmployeeSourceReceipt(path) {
  if (path === undefined) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail('BAD_ARGUMENT', 'the employee source receipt is missing or unreadable');
  }
}

/** Only the error class of a failed request: a network error's text can echo request details. */
function failureClass(error) {
  return error?.cause?.code ?? error?.code ?? error?.name ?? 'UNKNOWN';
}

function describe(data) {
  const message = typeof data?.message === 'string' ? data.message : 'no error message';
  const details = Array.isArray(data?.errors) ? data.errors.map((item) => item.code ?? item.message).filter(Boolean) : [];
  return details.length === 0 ? message : `${message} (${details.join(', ')})`;
}

function githubClient({ token, fetchImpl, apiBase, repo }) {
  const headersOf = (extra) => ({
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'heluo-forge-release-bundle',
    'x-github-api-version': '2022-11-28',
    ...extra,
  });
  const redacted = (data) => describe(data).split(token).join('[redacted]');
  const api = (path) => `${apiBase}/repos/${repo}${path}`;

  async function getJson(path, code, what, allowMissing = false) {
    let response;
    let text;
    try {
      response = await fetchImpl(api(path), { headers: headersOf() });
      text = await response.text();
    } catch (error) {
      fail('GITHUB_UNREACHABLE', `GET ${path} failed before a response arrived (${failureClass(error)})`);
    }
    let data = null;
    if (text !== '') {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (allowMissing && response.status === 404) return null;
    if (response.status !== 200) fail(code, `${what}: HTTP ${response.status} ${redacted(data)}`);
    return data;
  }

  /** The Release of `tag`, or null. The list is the source that includes drafts. */
  async function findRelease(tag) {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const list = await getJson(`/releases?per_page=${PER_PAGE}&page=${page}`, 'RELEASE_LOOKUP_FAILED', `listing the Releases of ${repo}`);
      const match = list.find((item) => item.tag_name === tag);
      if (match !== undefined) return match;
      if (list.length < PER_PAGE) return null;
    }
    return null;
  }

  /** The asset bytes, bounded by what the Release reports for that asset. */
  async function downloadAsset(url, expectedBytes) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: headersOf({ accept: 'application/octet-stream' }),
        redirect: 'follow',
      });
    } catch (error) {
      fail('ASSET_DOWNLOAD_FAILED', `the employee package could not be downloaded (${failureClass(error)})`);
    }
    if (response.status !== 200) {
      // The body of a failed download is not read: only the status is safe.
      fail('ASSET_DOWNLOAD_FAILED', `the employee package download answered HTTP ${response.status}`);
    }
    const bytes = Buffer.alloc(expectedBytes);
    let received = 0;
    try {
      for await (const chunk of response.body) {
        received += chunk.byteLength;
        if (received > expectedBytes) break;
        bytes.set(chunk, received - chunk.byteLength);
      }
    } catch (error) {
      fail('ASSET_DOWNLOAD_FAILED', `the employee package download was interrupted (${failureClass(error)})`);
    }
    if (received !== expectedBytes) {
      fail('ASSET_DOWNLOAD_MISMATCH', `the Release reports ${expectedBytes} bytes for the employee package, the download returned ${received} bytes before stopping`);
    }
    return bytes;
  }

  function getRelease(id) {
    return getJson(`/releases/${id}`, 'RELEASE_LOOKUP_FAILED', `reading Release ${id}`, true);
  }

  return { findRelease, getRelease, downloadAsset };
}

/** The employee package by name: the archive of another lane must never be read. */
export function sourceAssetOf(release, name) {
  if (typeof name !== 'string' || !ASSET_NAME.test(name)) {
    fail('BAD_ARGUMENT', '--source-asset must be a plain asset name (ASCII letters, digits, dot, dash and underscore)');
  }
  const candidates = (Array.isArray(release?.assets) ? release.assets : []).filter((asset) => asset?.name === name);
  if (candidates.length === 0) {
    fail('SOURCE_ASSET_INVALID', `the draft Release of ${release?.tag_name ?? 'the tag'} carries no ${name}`);
  }
  if (candidates.length > 1) {
    fail('SOURCE_ASSET_INVALID', `the draft Release carries ${candidates.length} assets named ${name}`);
  }
  const asset = candidates[0];
  if (typeof asset.url !== 'string' || asset.url === '') fail('SOURCE_ASSET_INVALID', `${asset.name} has no download URL`);
  if (!Number.isSafeInteger(asset.size) || asset.size <= 0) fail('SOURCE_ASSET_INVALID', `${asset.name} has no usable size`);
  if (asset.size > ZIP_LIMITS.archiveBytes) {
    fail('ARCHIVE_TOO_LARGE', `the employee package is ${asset.size} bytes, above the ${ZIP_LIMITS.archiveBytes} byte budget`);
  }
  return asset;
}

/**
 * `output` must be absent. A directory that already exists — even an empty one —
 * is someone else's: what it holds, or will hold, would be uploaded along with
 * these assets. Checked before any request and created only when everything
 * verified, so a failed run leaves no directory behind.
 */
export function checkOutput(output) {
  if (lstatSync(output, { throwIfNoEntry: false }) === undefined) return;
  fail('OUTPUT_EXISTS', 'the output path already exists; use a directory of its own');
}

/**
 * Move verified files out of `staging` into `output`, as one step.
 *
 * The name is claimed with `mkdir`: it never replaces a target, so a directory
 * that appeared after the first check — even an empty one, which a rename would
 * have replaced — is refused instead of adopted. Modes are private because the
 * tarball carries enterprise configuration; umask would otherwise leave it
 * readable by every local user. A failed move removes the claimed directory, so
 * a partial set is never left behind and the same path can be retried.
 *
 * @param {string} output
 * @param {string} staging
 * @param {string[]} names
 */
export function commitStagedAssets(output, staging, names) {
  try {
    mkdirSync(output, { mode: 0o700 });
  } catch (error) {
    if (error?.code === 'EEXIST') {
      fail('OUTPUT_EXISTS', 'the output path appeared while the package was read; nothing was written');
    }
    throw error;
  }
  try {
    for (const name of names) renameSync(join(staging, name), join(output, name));
  } catch (error) {
    rmSync(output, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Read the named employee package from the approved draft. Callers that
 * consume a package built by the current run also supply its SHA-256.
 *
 * @param {{tag: string, token: string, repo: string, sourceAsset: string,
 *   expectedSha256?: string, sourceReceipt?: {archiveSha256: string, releaseId: number, sourceAssetId: number},
 *   fetchImpl?: typeof fetch, apiBase?: string}} input
 *   `fetchImpl` and `apiBase` are injection points for tests.
 */
export async function downloadDraftEmployeePackage(input) {
  if (typeof input.tag !== 'string' || !TAG.test(input.tag)) {
    fail('TAG_INVALID', 'tag must be v<semver>, for example v1.2.3');
  }
  if (typeof input.repo !== 'string' || !REPOSITORY.test(input.repo)) {
    fail('BAD_ARGUMENT', 'repo must be given as owner/name (--repo or GITHUB_REPOSITORY)');
  }
  if (typeof input.token !== 'string' || input.token.trim() === '') {
    fail('TOKEN_MISSING', 'GH_TOKEN is not set; reading the draft needs a token that can see it');
  }
  if (input.expectedSha256 !== undefined && (typeof input.expectedSha256 !== 'string' || !SHA256.test(input.expectedSha256))) {
    fail('BAD_ARGUMENT', '--sha256 must be a lowercase SHA-256 digest');
  }

  const { sourceReceipt } = input;
  if (sourceReceipt !== undefined) {
    if (input.expectedSha256 !== undefined) fail('BAD_ARGUMENT', '--source-receipt and --sha256 cannot be combined');
    validateEmployeeSourceReceipt(sourceReceipt);
  }

  const github = githubClient({
    token: input.token,
    fetchImpl: input.fetchImpl ?? globalThis.fetch,
    apiBase: (input.apiBase ?? GITHUB_API).replace(/\/+$/u, ''),
    repo: input.repo,
  });
  const release = sourceReceipt === undefined
    ? await github.findRelease(input.tag)
    : await github.getRelease(sourceReceipt.releaseId);
  if (release === null) {
    fail('RELEASE_MISSING', `tag ${input.tag} has no Release; the employee job creates the draft, this step never does`);
  }
  if (sourceReceipt !== undefined && (release.id !== sourceReceipt.releaseId || release.tag_name !== input.tag)) {
    fail('RELEASE_MISMATCH', 'the employee source receipt does not match the requested draft Release');
  }
  if (release.draft !== true || release.published_at !== null) {
    fail('RELEASE_PUBLISHED', `Release ${input.tag} is not an unpublished draft; the employee package must come from a draft`);
  }
  const source = sourceAssetOf(release, input.sourceAsset);
  if (sourceReceipt !== undefined && source.id !== sourceReceipt.sourceAssetId) {
    fail('SOURCE_ASSET_INVALID', 'the draft employee ZIP does not match the source receipt asset ID');
  }
  const archive = await github.downloadAsset(source.url, source.size);
  const expectedSha256 = sourceReceipt?.archiveSha256 ?? input.expectedSha256;
  if (expectedSha256 !== undefined && sha256(archive) !== expectedSha256) {
    fail('ASSET_DIGEST_MISMATCH', 'the downloaded employee package does not match the current build SHA-256');
  }
  return { release, source, archive };
}

export function readEmployeeZip(archive) {
  try {
    return readZipEntries(archive, { withContent: true });
  } catch (error) {
    // A truncated or tampered download must not surface as a library error
    // code: callers key on this tool's codes.
    fail('ARCHIVE_INVALID', `the employee package is not a readable zip (${error?.code ?? error?.name ?? 'UNKNOWN'})`);
  }
}
