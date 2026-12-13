#!/usr/bin/env node
/**
 * Standalone plugin assets of the draft Release (CORP-DSH-PLAN-026 §4.0).
 *
 * The employee package carries the plugin tarballs inside its archive. This
 * step publishes the install unit as an asset of its own, so a terminal can be
 * served the enterprise plugin without downloading and unpacking the whole
 * package. Every extension travels only inside the package: the engineering
 * suite, Xiaoyuan, the skill manager and the experts are desktop extensions,
 * listed by the enterprise and built into the package once. None of them is an
 * asset of the Release, and a tarball of theirs found on the draft is refused.
 *
 * The bytes are never rebuilt here: they are the bytes the employee package
 * carries, so the digest the Release notes list is the digest of the attached
 * asset. A separate rebuild would produce the same version with different
 * bytes as soon as any packing step stops being reproducible, and two digests
 * for one version is a trust defect, not a convenience.
 *
 * Fail-closed rules:
 *
 *   - The tag names an existing draft; this step never creates a Release and
 *     never touches a published one (`RELEASE_MISSING`, `RELEASE_PUBLISHED`).
 *   - The employee package is named on the command line (`--source-asset`) and
 *     must exist on that draft (`SOURCE_ASSET_INVALID`). Matching by extension
 *     would silently pick another lane's archive the day one ships a `.zip`.
 *   - Only the install unit is exported (`PACKAGE_UNEXPECTED`): the
 *     distribution boundary is a contract, and a manifest row the registry does
 *     not cover must not become a public asset. A registered extension may be a
 *     row of the package; it is then no asset at all.
 *   - Every published tarball must be declared by the employee manifest that
 *     travels inside the same package, and its bytes must match that manifest's
 *     SHA-256 (`PACKAGE_INCOMPLETE`, `ASSET_DIGEST_MISMATCH`). A truncated or
 *     edited archive therefore cannot publish a tarball under a claimed digest.
 *   - The enterprise base is mandatory (`PACKAGE_INCOMPLETE`): a package
 *     without the install unit is not one this step can publish from.
 *   - A download that is not a readable zip is refused under this tool's own
 *     code (`ARCHIVE_INVALID`), never as a library error.
 *   - Nothing is written into `--output` until every check passed, and an
 *     output directory that already holds files is refused (`OUTPUT_EXISTS`).
 *   - The token is read from GH_TOKEN only. It is never a parameter, and it
 *     appears in no error message or receipt.
 *
 * 用法：
 *   GH_TOKEN=<token> node scripts/extract-plugin-assets.mjs --tag <v-semver> \
 *     --source-asset <asset-name> --output <dir> \
 *     [--repo <owner/name>] [--sha256 <build archive SHA-256> | --source-receipt <path>] [--json]
 */
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { EMPLOYEE_MANIFEST_FILE, EMPLOYEE_PACKAGE_SCHEMA } from './build-employee-package.mjs';
import { DESKTOP_EXTENSION_REGISTRY } from './lib/release-config.mjs';
import { sha256 } from './lib/release-support.mjs';
import { ZIP_LIMITS, readZipEntries } from './lib/zip-archive.mjs';
import { ASSET_NAME, GITHUB_API, managedTarballName } from './upload-draft-release.mjs';

export const ENTERPRISE_ENTRY = '@heluo/forge-enterprise-bundle';
export const ENGINEERING_ENTRY = '@heluo/forge-engineering-bundle';
/** What may become a standalone asset of the draft Release: the install unit alone. */
export const EXPORTABLE_ENTRIES = Object.freeze([ENTERPRISE_ENTRY]);
/** What the employee package carries without its tarball ever becoming an asset: every registered extension. */
export const IN_PACKAGE_ENTRIES = Object.freeze(DESKTOP_EXTENSION_REGISTRY.map(({ package: packageName }) => packageName));
/** The declared rows that are standalone assets; the other rows stay inside the package. */
export const standalonePluginTarballs = (declared) => declared.filter(({ package: packageName }) => EXPORTABLE_ENTRIES.includes(packageName));
/** `<role>-plugin/<tarball>.tgz`: the layout the employee package builds. */
export const PLUGIN_DIRECTORY = /^[a-z][a-z0-9-]*-plugin$/u;
const TARBALL = /^[A-Za-z0-9][A-Za-z0-9._-]*\.tgz$/u;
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

export function parseArguments(argv) {
  const options = { tag: undefined, output: undefined, repo: undefined, sourceAsset: undefined, expectedSha256: undefined, json: false };
  const valued = new Map([
    ['--tag', 'tag'],
    ['--output', 'output'],
    ['--repo', 'repo'],
    ['--source-asset', 'sourceAsset'],
    ['--sha256', 'expectedSha256'],
    ['--source-receipt', 'sourceReceiptPath'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (valued.has(argument)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${argument} requires a value`);
      options[valued.get(argument)] = value;
      index += 1;
      continue;
    }
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    // No token flag, for the same reason the uploader has none: a command-line
    // token lands in process listings and shell history.
    fail('BAD_ARGUMENT', `unknown argument ${argument}`);
  }
  for (const [flag, key] of [['--tag', 'tag'], ['--output', 'output'], ['--source-asset', 'sourceAsset']]) {
    if (typeof options[key] !== 'string' || options[key].trim() === '') fail('BAD_ARGUMENT', `${flag} is required`);
  }
  return options;
}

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
 * The plugin tarballs the employee manifest declares, with the archive path
 * each one must occupy. The manifest is the record of what the build put in
 * the package; the archive is only trusted where the two agree.
 */
export function declaredPluginTarballs(manifest) {
  if (manifest?.schema !== EMPLOYEE_PACKAGE_SCHEMA) {
    fail('PACKAGE_INCOMPLETE', `the employee package does not declare the ${EMPLOYEE_PACKAGE_SCHEMA} schema`);
  }
  if (!Array.isArray(manifest.packages) || manifest.packages.length === 0) {
    fail('PACKAGE_INCOMPLETE', 'the employee manifest declares no plugin package');
  }
  const declared = [];
  const names = new Set();
  for (const entry of manifest.packages) {
    if (typeof entry?.file !== 'string') fail('PACKAGE_INCOMPLETE', 'the employee manifest has a package record without a file');
    const parts = entry.file.split('/');
    const directory = parts.length === 2 ? parts[0] : undefined;
    if (parts.length !== 2 || !PLUGIN_DIRECTORY.test(directory) || !TARBALL.test(parts[1])) {
      fail('PACKAGE_INCOMPLETE', `${entry.file} is not a plugin tarball under <role>-plugin/`);
    }
    if (typeof entry.name !== 'string' || entry.name.trim() === '') fail('PACKAGE_INCOMPLETE', `${entry.file} has no package name`);
    if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) fail('PACKAGE_INCOMPLETE', `${entry.file} has no usable SHA-256`);
    // Assets are a flat list: two packages with the same file name would collide.
    if (names.has(parts[1])) fail('PACKAGE_INCOMPLETE', `${entry.file} collides with another plugin tarball of the same name`);
    names.add(parts[1]);
    declared.push({ path: entry.file, name: parts[1], package: entry.name, version: entry.version, sha256: entry.sha256 });
  }
  if (!declared.some((entry) => entry.package === ENTERPRISE_ENTRY)) {
    fail('PACKAGE_INCOMPLETE', `the employee package carries no ${ENTERPRISE_ENTRY} install unit`);
  }
  for (const entry of declared) {
    if (!EXPORTABLE_ENTRIES.includes(entry.package) && !IN_PACKAGE_ENTRIES.includes(entry.package)) {
      fail('PACKAGE_UNEXPECTED', `${entry.package} is not a standalone asset of this release, nor a registered desktop extension of the employee package`);
    }
  }
  return declared;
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

/** Publish the plugin tarballs of the draft's employee package that are standalone assets into `output`. */
export async function extractPluginAssets(input) {
  const output = resolve(input.output);
  checkOutput(output);
  const { release, source, archive } = await downloadDraftEmployeePackage(input);
  const entries = readEmployeeZip(archive);
  // The archive holds one directory named after the package; the manifest and
  // every declared path are relative to that directory, not to the archive.
  const manifests = entries.filter((entry) => entry.path.split('/').length === 2 && entry.path.endsWith(`/${EMPLOYEE_MANIFEST_FILE}`));
  if (manifests.length === 0) fail('PACKAGE_INCOMPLETE', `the employee package has no ${EMPLOYEE_MANIFEST_FILE}`);
  if (manifests.length > 1) fail('PACKAGE_INCOMPLETE', `the employee package has ${manifests.length} ${EMPLOYEE_MANIFEST_FILE} files`);
  const root = manifests[0].path.slice(0, -`/${EMPLOYEE_MANIFEST_FILE}`.length);
  const manifestEntry = manifests[0];

  let manifest;
  try {
    manifest = JSON.parse(String(manifestEntry.content));
  } catch {
    fail('PACKAGE_INCOMPLETE', `${EMPLOYEE_MANIFEST_FILE} is not valid JSON`);
  }
  if (manifest?.tag !== input.tag) {
    // A hand-uploaded package from another tag is internally consistent — its
    // digests match its own manifest — and would otherwise ship the wrong version.
    fail('PACKAGE_TAG_MISMATCH', `the employee package belongs to tag ${String(manifest?.tag ?? '(none)')}, not ${input.tag}`);
  }
  // Every row is judged above; only a standalone asset is published.
  const declared = standalonePluginTarballs(declaredPluginTarballs(manifest));

  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const assets = [];
  for (const item of declared) {
    const entry = byPath.get(`${root}/${item.path}`);
    if (entry === undefined) fail('PACKAGE_INCOMPLETE', `the employee package does not contain ${item.path}`);
    if (!ASSET_NAME.test(item.name)) fail('ASSET_NAME_INVALID', `${item.name} is not a safe asset name`);
    // The name is derived from the package, not chosen by the manifest: a
    // hand-built package cannot publish under a name the uploader would not
    // recognise later, which is what keeps pruning and exporting the same set.
    const canonical = managedTarballName(item.package, item.version);
    if (item.name !== canonical) {
      fail('ASSET_NAME_INVALID', `${item.name} is not the name this package publishes under (${canonical})`);
    }
    const digest = sha256(entry.content);
    if (digest !== item.sha256) {
      fail('ASSET_DIGEST_MISMATCH', `${item.path} has SHA-256 ${digest}, but the employee manifest declares ${item.sha256}`);
    }
    // The manifest is not a trust anchor: whoever hand-builds a package controls
    // it, digests included. What the tarball declares about itself is checked as
    // well, so a package mislabelled in the manifest does not ship as another
    // install unit.
    const self = readTarballPackage(entry.content);
    if (self === null || self.name !== item.package) {
      fail('PACKAGE_NAME_MISMATCH', `${item.path} contains ${self?.name ?? '(no package.json)'}, the manifest declares ${item.package}`);
    }
    // The version too: a manifest row for another build would otherwise pass as
    // the version the tag names.
    if (self.version !== item.version) {
      fail('PACKAGE_VERSION_MISMATCH', `${item.path} contains version ${self.version || '(none)'}, the manifest declares ${item.version}`);
    }
    assets.push({ ...item, bytes: entry.content.length, digest });
  }

  // The directory is built beside its destination and moved into place as one
  // operation, so a failure part-way through cannot leave a partial set of
  // assets behind. Staging beside the destination, not in the temporary
  // directory, keeps the move on one filesystem.
  //
  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, `.${basename(output)}-`));
  try {
    for (const asset of assets) {
      writeFileSync(join(staging, asset.name), byPath.get(`${root}/${asset.path}`).content, { mode: 0o600 });
    }
    commitStagedAssets(output, staging, assets.map((asset) => asset.name));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  return {
    tag: input.tag,
    releaseId: release.id,
    source: { id: source.id, name: source.name, bytes: source.size },
    assets: assets.map((asset) => ({ name: asset.name, bytes: asset.bytes, sha256: asset.digest, package: asset.package, version: asset.version })),
  };
}

/**
 * The command line, with its collaborators injectable so the wiring itself is
 * tested: the previous version parsed `--source-asset` and never passed it on.
 *
 * @param {{argv?: string[], env?: NodeJS.ProcessEnv, stdout?: {write: Function},
 *   fetchImpl?: typeof fetch, apiBase?: string}} [io]
 */
export async function runCli(io = {}) {
  const options = parseArguments(io.argv ?? process.argv.slice(2));
  const env = io.env ?? process.env;
  const result = await extractPluginAssets({
    tag: options.tag,
    output: options.output,
    sourceAsset: options.sourceAsset,
    expectedSha256: options.expectedSha256,
    sourceReceipt: readEmployeeSourceReceipt(options.sourceReceiptPath),
    repo: options.repo ?? env.GITHUB_REPOSITORY,
    // The only place the token is read. It is passed in memory and never logged.
    token: env.GH_TOKEN,
    fetchImpl: io.fetchImpl,
    apiBase: io.apiBase,
  });
  const stdout = io.stdout ?? process.stdout;
  if (options.json) {
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const lines = [
      `tag ${result.tag}: ${result.assets.length} plugin asset(s) from ${result.source.name}`,
      ...result.assets.map((asset) => `${asset.name} ${asset.bytes} bytes ${asset.sha256}`),
    ];
    stdout.write(`${lines.join('\n')}\n`);
  }
  return result;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((error) => {
    const code = typeof error?.code === 'string' ? error.code : 'FAILED';
    process.stderr.write(`${code}: ${error?.message ?? error}\n`);
    process.exitCode = 1;
  });
}
/**
 * Read `<prefix>/package.json` out of a published tarball.
 *
 * The manifest says which package a tarball is; this reads what the tarball
 * itself declares, so a package mislabelled in the manifest cannot pass as an
 * install unit it is not. Only what `scripts/lib/bundle-write.mjs` writes is
 * understood: ustar headers, pax `path` records for long names, gzip.
 *
 * @param {Buffer} bytes
 * @returns {{name: string} | null}
 */
export function readTarballPackage(bytes, { prefix = 'package/' } = {}) {
  let tar;
  try {
    tar = gunzipSync(bytes);
  } catch {
    fail('TARBALL_INVALID', 'a plugin tarball is not readable gzip');
  }
  const manifests = [];
  let offset = 0;
  let paxPath;
  let ended = false;
  while (offset + 512 <= tar.length) {
    const header_ = tar.subarray(offset, offset + 512);
    if (header_.every((byte) => byte === 0)) {
      ended = true;
      break;
    }
    const readString = (from, length) => header_.subarray(from, from + length).toString('utf8').replace(/\0.*$/su, '');
    const sizeField = readString(124, 12).trim();
    const size = sizeField === '' ? 0 : Number.parseInt(sizeField, 8);
    if (!Number.isFinite(size) || size < 0) fail('TARBALL_INVALID', 'a plugin tarball has a header this tool cannot read');
    if (offset + 512 + size > tar.length) {
      // A truncated entry would extract as garbage or fail at install time, after
      // the digest check had passed.
      fail('TARBALL_INVALID', 'a plugin tarball ends inside an entry');
    }
    const type = readString(156, 1) || '0';
    if (type === 'L' || type === 'K' || type === '1' || type === '2') {
      // GNU long names and links are resolved differently by different
      // extractors, so an archive carrying them can install as something other
      // than what was checked here. The build never writes them.
      fail('TARBALL_INVALID', `a plugin tarball carries a ${type} entry, which the build never writes`);
    }
    const body = tar.subarray(offset + 512, offset + 512 + size);
    const next = offset + 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      // pax record: "<len> path=<value>\n"
      const match = /(?:^|\n)\d+ path=([^\n]*)/u.exec(body.toString('utf8'));
      if (match !== null) paxPath = match[1];
      offset = next;
      continue;
    }
    // `./x` and `x` are the same entry to an extractor, so they are the same here.
    const name = (paxPath ?? `${readString(345, 155)}${readString(0, 100)}`).replace(/^\.\//u, '');
    paxPath = undefined;
    if ((type === '0' || type === '') && name === `${prefix}package.json`) manifests.push(body);
    offset = next;
  }
  if (!ended) fail('TARBALL_INVALID', 'a plugin tarball has no end-of-archive marker');
  if (manifests.length === 0) return null;
  if (manifests.length > 1) {
    // Extractors disagree on which duplicate wins; a package whose identity
    // depends on that is not installable on purpose.
    fail('TARBALL_INVALID', `a plugin tarball carries ${manifests.length} entries for ${prefix}package.json`);
  }
  try {
    const parsed = JSON.parse(manifests[0].toString('utf8'));
    return {
      name: typeof parsed?.name === 'string' ? parsed.name : '',
      version: typeof parsed?.version === 'string' ? parsed.version : '',
    };
  } catch {
    fail('TARBALL_INVALID', 'a plugin tarball carries an unreadable package.json');
  }
}
