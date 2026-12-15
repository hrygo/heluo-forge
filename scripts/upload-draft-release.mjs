#!/usr/bin/env node
/**
 * Draft Release uploader (CORP-DSH-PLAN-026 §4.0).
 *
 * Attaches the files of one directory as assets of the draft Release that
 * belongs to an existing tag. Fail-closed rules:
 *
 *   - The tag is an input, never an output: a missing tag is `TAG_MISSING`,
 *     and no tag is ever created here.
 *   - A published Release is never touched (`RELEASE_PUBLISHED`) and nothing is
 *     uploaded. A draft is reused and same-name assets are replaced, which is
 *     what a re-run on the same tag needs.
 *   - Assets are read back after the upload and compared by name and size
 *     (`ASSET_MISMATCH`): a missing, renamed or truncated asset fails the run.
 *   - Assets are uploaded buffered, never streamed: the upload API rejects a
 *     request whose Content-Length it cannot know up front.
 *   - The token is read from GH_TOKEN only. It is never a parameter, and it
 *     appears in no error message, receipt or log line.
 *
 * 用法：
 *   GH_TOKEN=<token> node scripts/upload-draft-release.mjs --tag <v-semver> \
 *     --directory <dir> [--repo <owner/name>] [--name <title>] [--notes <file>] \
 *     [--expect-notes-sha256 <sha256>] \
 *     [--expect-release-id <id>] [--expect-source-asset-id <id>] \
 *     [--expect-source-asset-name <name>] [--prune-tarballs | --prune-site-package] [--json]
 *
 * `--expect-release-id` binds the upload to the draft the files were read from:
 * a draft deleted and recreated for the same tag between the two steps would
 * otherwise receive assets that belong to the previous one.
 * `--expect-source-asset-id` binds it to the source asset on that draft: an
 * employee package replaced in place keeps the draft id but not this one, and
 * the extracted assets would then sit beside a different package.
 * `--expect-source-asset-name` adds the name: the same asset id must still be
 * the one that name points at, so a renamed leftover is not mistaken for it.
 * `--prune-tarballs` removes the plugin tarballs this run did not upload: the
 * install unit is the only `.tgz` a draft is meant to carry, and one left by an
 * earlier build must not linger. The extensions (the engineering suite,
 * Xiaoyuan, the skill manager and the experts) are never assets; a tarball of
 * theirs is pruned the same way.
 * `--prune-site-package` is for an employee ZIP and its optional provenance
 * manifest. A verified rebuild invalidates the old site ZIP and receipt for
 * that same tag.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalizeReleaseBody, releaseBodySha256 } from './lib/changelog.mjs';
import { EMPLOYEE_PACKAGE_ZIP, siteArchiveName, versionOfTag } from './lib/desktop-update-feed.mjs';
import { RELEASE_MANIFEST_FILE } from './lib/release-manifest.mjs';
import { DESKTOP_EXTENSION_REGISTRY } from './lib/release-config.mjs';

export const GITHUB_API = 'https://api.github.com';
/** Release assets are a flat list shown by name: ASCII letters, digits, dot, dash and underscore survive unchanged. */
export const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
/** The part of a package name an asset name carries: `@heluo/forge-plugin-xiaoyuan` gives `plugin-xiaoyuan`. */
const assetSlugOf = (packageName) => String(packageName).replace(/^@heluo\/forge-/u, '');
/**
 * The tarballs named after the packages an employee package can carry: the install unit and
 * every extension of the registry, the engineering suite and Xiaoyuan included. Only the
 * install unit is ever attached, since an extension reaches a terminal inside the package
 * alone; the others are matched so that a stray one is pruned and refused. The list is the
 * registry's own, so a role added there is recognised here without a second edit. Pruning
 * never claims a `.tgz` outside this shape, so a tarball someone else attached to the draft stays.
 */
export const MANAGED_TARBALL = new RegExp(`^heluo-forge-(?:${['@heluo/forge-enterprise-bundle', ...DESKTOP_EXTENSION_REGISTRY.map(({ package: packageName }) => packageName)]
  .map((packageName) => assetSlugOf(packageName).replaceAll(/[$()*+.?[\\\]^{|}]/gu, '\\$&')).join('|')})-[^/]+\\.tgz$`, 'u');

/**
 * The asset name of a package tarball: the name the build gives it, and the only
 * one the extraction accepts, so what can be attached is exactly what pruning
 * recognises.
 */
export function managedTarballName(packageName, version) {
  return `heluo-forge-${assetSlugOf(packageName)}-${version}.tgz`;
}
const TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9.-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const PER_PAGE = 100;
const MAX_PAGES = 50;

export class ReleaseUploadError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'ReleaseUploadError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details) => {
  throw new ReleaseUploadError(code, message, details);
};

export function parseArguments(argv) {
  const options = {
    tag: undefined,
    directory: undefined,
    repo: undefined,
    name: undefined,
    notes: undefined,
    expectNotesSha256: undefined,
    expectReleaseId: undefined,
    expectSourceAssetId: undefined,
    expectSourceAssetName: undefined,
    pruneTarballs: false,
    pruneSitePackage: false,
    json: false,
  };
  const valued = new Map([
    ['--tag', 'tag'],
    ['--directory', 'directory'],
    ['--repo', 'repo'],
    ['--expect-release-id', 'expectReleaseId'],
    ['--expect-source-asset-id', 'expectSourceAssetId'],
    ['--expect-source-asset-name', 'expectSourceAssetName'],
    ['--name', 'name'],
    ['--notes', 'notes'],
    ['--expect-notes-sha256', 'expectNotesSha256'],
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
    if (argument === '--prune-tarballs') {
      options.pruneTarballs = true;
      continue;
    }
    if (argument === '--prune-site-package') {
      options.pruneSitePackage = true;
      continue;
    }
    // Named by flag only: a value that follows an unknown flag (a token, say)
    // must not be repeated back. A token on the command line also lands in
    // process listings and shell history, which is why there is no such flag.
    fail('BAD_ARGUMENT', `unknown argument ${argument}`);
  }
  for (const [flag, key] of [['--tag', 'tag'], ['--directory', 'directory']]) {
    if (typeof options[key] !== 'string' || options[key].trim() === '') fail('BAD_ARGUMENT', `${flag} is required`);
  }
  if (options.expectSourceAssetName !== undefined && !ASSET_NAME.test(options.expectSourceAssetName)) {
    fail('BAD_ARGUMENT', '--expect-source-asset-name must be a plain asset name');
  }
  if (options.expectNotesSha256 !== undefined && !SHA256.test(options.expectNotesSha256)) {
    fail('BAD_ARGUMENT', '--expect-notes-sha256 must be a lowercase SHA-256 digest');
  }
  for (const [flag, key] of [['--expect-release-id', 'expectReleaseId'], ['--expect-source-asset-id', 'expectSourceAssetId']]) {
    if (options[key] === undefined) continue;
    if (!/^[1-9]\d*$/u.test(options[key])) fail('BAD_ARGUMENT', `${flag} must be a positive integer`);
    options[key] = Number(options[key]);
  }
  return options;
}

/** The flat, safely named regular files of `directory`, sorted by name. */
export function listAssets(directory) {
  let entries;
  try {
    if (!statSync(directory).isDirectory()) fail('DIRECTORY_INVALID', 'asset directory must be a directory');
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof ReleaseUploadError) throw error;
    fail('DIRECTORY_INVALID', 'asset directory cannot be read; check that it exists');
  }
  const assets = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    // Two nested files with the same name would collide on the flat asset list.
    if (entry.isDirectory()) {
      fail('DIRECTORY_NESTED', `${entry.name}/ is a directory; pack nested content into one archive before uploading`);
    }
    if (!entry.isFile()) fail('DIRECTORY_INVALID', `${entry.name} is not a regular file`);
    if (!ASSET_NAME.test(entry.name)) {
      fail('ASSET_NAME_INVALID', `${entry.name} is not a safe asset name (ASCII letters, digits, dot, dash and underscore only)`);
    }
    assets.push({ name: entry.name, path, bytes: statSync(path).size });
  }
  if (assets.length === 0) fail('DIRECTORY_EMPTY', 'asset directory contains no files; nothing to upload');
  return assets.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

/** `upload_url` is a URI template: `{?name,label}` becomes the query that names the asset. */
function uploadUrl(template, name) {
  if (typeof template !== 'string' || !template.endsWith('{?name,label}')) {
    fail('RELEASE_INVALID', 'the Release carries no upload URL template');
  }
  return `${template.slice(0, -'{?name,label}'.length)}?name=${encodeURIComponent(name)}`;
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

function githubClient({ token, fetchImpl, apiBase, repo, expectedTag }) {
  // Error text is built from response fields; should a body echo the token
  // back, it is removed before the text can reach a message.
  const describe_ = (data) => describe(data).split(token).join('[redacted]');
  const headersOf = (extra) => ({
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'heluo-forge-release-bundle',
    'x-github-api-version': '2022-11-28',
    ...extra,
  });

  async function call(method, url, { body, headers } = {}) {
    let response;
    let text;
    try {
      response = await fetchImpl(url, { method, headers: headersOf(headers), body, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) });
      text = await response.text();
    } catch (error) {
      const endpoint = `${method} ${new URL(url).pathname}`;
      fail('GITHUB_UNREACHABLE', `${endpoint} failed before a response arrived (${failureClass(error)})`);
    }
    let data = null;
    if (text !== '') {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { status: response.status, data };
  }

  const expect = (result, status, code, what) => {
    if (result.status !== status) fail(code, `${what}: HTTP ${result.status} ${describe_(result.data)}`);
    return result.data;
  };
  const api = (path) => `${apiBase}/repos/${repo}${path}`;

  /** The Release of `tag`, or null. The list is the source that includes drafts. */
  async function findRelease(tag) {
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const result = await call('GET', api(`/releases?per_page=${PER_PAGE}&page=${page}`));
      const list = expect(result, 200, 'RELEASE_LOOKUP_FAILED', `listing the Releases of ${repo}`);
      const match = list.find((item) => item.tag_name === tag);
      if (match !== undefined) return match;
      if (list.length < PER_PAGE) return null;
    }
    return null;
  }

  async function requireTag(tag) {
    const result = await call('GET', api(`/git/ref/tags/${encodeURIComponent(tag)}`));
    if (result.status === 404) fail('TAG_MISSING', `tag ${tag} does not exist; this uploader never creates a tag`);
    expect(result, 200, 'TAG_LOOKUP_FAILED', `looking up tag ${tag}`);
  }

  /** The draft of `tag` and whether this call created it. */
  async function createDraft({ tag, name, notes }) {
    const result = await call('POST', api('/releases'), {
      body: JSON.stringify({ tag_name: tag, name, body: notes, draft: true, prerelease: false }),
      headers: { 'content-type': 'application/json' },
    });
    if (result.status === 201) return { release: result.data, created: true };
    // Another job of the same run may have created the draft first. Adopt it:
    // losing a race is not a reason to fail a matrix leg.
    const raced = await findRelease(tag);
    if (raced !== null) return { release: raced, created: false };
    fail('RELEASE_CREATE_FAILED', `creating the draft Release for ${tag}: HTTP ${result.status} ${describe_(result.data)}`);
  }

  async function replaceAsset(release, asset) {
    // The older namesake has to go first: GitHub refuses a second asset with the
    // same name (HTTP 422), so the draft briefly holds neither. A failed upload
    // therefore leaves a hole that the next run fills, which is why the failure
    // and the hole are both reported instead of being hidden.
    for (const stale of release.assets.filter((item) => item.name === asset.name)) {
      if (!(await deleteAsset(stale.id))) fail('ASSET_REPLACE_FAILED', `removing the previous ${asset.name}`);
    }
    // The upload endpoint answers "400 Bad Content-Length" unless the request
    // carries a concrete length, which fetch only generates for a buffered
    // body; a stream would go out chunked with no length at all.
    const uploaded = await call('POST', uploadUrl(release.upload_url, asset.name), {
      body: readFileSync(asset.path),
      headers: { 'content-type': 'application/octet-stream' },
    });
    const created_ = expect(uploaded, 201, 'ASSET_UPLOAD_FAILED', `uploading ${asset.name}`);
    // The id of the asset this run created: a rollback removes exactly these,
    // never an asset it merely shares a name with.
    return created_?.id;
  }

  async function deleteAsset(id) {
    try {
      const removed = await call('DELETE', api(`/releases/assets/${id}`));
      return removed.status === 204;
    } catch {
      // A transport failure is "not removed", not a reason to abandon the rest
      // of a rollback.
      return false;
    }
  }

  async function getRelease(id) {
    const result = await call('GET', api(`/releases/${id}`));
    if (expectedTag !== undefined && result.status === 404) {
      fail('RELEASE_MISMATCH', `tag ${expectedTag} has no Release any more at ID ${id}`);
    }
    const snapshot = expect(result, 200, 'RELEASE_LOOKUP_FAILED', `reading back Release ${id}`);
    if (expectedTag !== undefined && (snapshot?.id !== id || snapshot.tag_name !== expectedTag)) {
      fail('RELEASE_MISMATCH', `Release ${expectedTag} changed; the files were read from ${id}`);
    }
    return snapshot;
  }

  async function updateDraftNotes(id, { tag, name, notes }) {
    const payload = { tag_name: tag, draft: true, body: notes };
    if (name !== undefined) payload.name = name;
    const result = await call('PATCH', api(`/releases/${id}`), {
      body: JSON.stringify(payload),
      headers: { 'content-type': 'application/json' },
    });
    return expect(result, 200, 'RELEASE_UPDATE_FAILED', `updating draft Release ${id} notes`);
  }

  return { findRelease, requireTag, createDraft, replaceAsset, deleteAsset, getRelease, updateDraftNotes };
}

/**
 * Attach every file of `directory` to the draft Release of `tag`.
 *
 * @param {{tag: string, directory: string, token: string, repo: string,
 *   name?: string, notes?: string, fetchImpl?: typeof fetch, apiBase?: string}} input
 *   `fetchImpl` and `apiBase` are injection points for tests.
 */
/**
 * What is still wrong with the attached set: a missing, duplicated, replaced or
 * resized asset. Checked before pruning and again after it, so a prune never runs
 * on a set that did not land.
 *
 * @returns {string[]} one line per problem
 */
function attachedProblems(snapshot, assets, ids) {
  const problems = [];
  assets.forEach((asset, index) => {
    const id = ids[index];
    const attached = snapshot.assets.filter((item) => item.name === asset.name);
    if (attached.length === 0) problems.push(`${asset.name}: not attached after upload`);
    else if (attached.length > 1) problems.push(`${asset.name}: attached ${attached.length} times`);
    // The id this run created: a namesake of the same size but other bytes would
    // pass a name and size comparison.
    else if (id !== undefined && attached[0].id !== id) {
      problems.push(`${asset.name}: asset ${attached[0].id} is on the Release, this run uploaded ${id}`);
    } else if (attached[0].size !== asset.bytes) {
      problems.push(`${asset.name}: ${attached[0].size} bytes on the Release, ${asset.bytes} bytes uploaded`);
    }
  });
  return problems;
}

/**
 * Remove the assets this run created, and report the ids that stayed: a rollback
 * that silently half-fails would leave a maintainer believing the draft is clean.
 *
 * @returns {Promise<string[]>} ids that could not be removed
 */
async function removeAttached(github, ids) {
  const remaining = [];
  for (const id of ids) {
    if (id === undefined) continue;
    if (!(await github.deleteAsset(id))) remaining.push(String(id));
  }
  return remaining;
}

/**
 * Whether the draft still carries the employee package this run read, under the
 * name it read it from. `null` means it does.
 *
 * Checked before the first write and again after the read-back: a package
 * replaced in that window would leave these assets beside a different build.
 */
function describeSourceProblem(assets, input) {
  if (input.expectSourceAssetId === undefined && input.expectSourceAssetName === undefined) return null;
  const list = Array.isArray(assets) ? assets : [];
  const byId = input.expectSourceAssetId === undefined ? undefined : list.find((asset) => asset?.id === input.expectSourceAssetId);
  if (input.expectSourceAssetId !== undefined && byId === undefined) {
    return `the draft no longer carries employee package asset ${input.expectSourceAssetId}; the extracted files are stale`;
  }
  if (input.expectSourceAssetName === undefined) return null;
  const byName = list.filter((asset) => asset?.name === input.expectSourceAssetName);
  if (byName.length !== 1) {
    return `the draft carries ${byName.length} assets named ${input.expectSourceAssetName}; exactly one employee package is expected`;
  }
  if (byId !== undefined && byName[0].id !== byId.id) {
    return `asset ${input.expectSourceAssetName} is ${byName[0].id}, the extracted one was ${byId.id}; the employee package was replaced`;
  }
  return null;
}

/** The failure message of a rollback: what was removed, and what stayed. */
async function rollbackReason(github, ids, problem) {
  const remaining = await removeAttached(github, ids);
  return remaining.length === 0
    ? `${problem} (the assets this run attached were removed)`
    : `${problem} (assets ${remaining.join(', ')} could not be removed and are still attached)`;
}

function requireRebuildDraft(snapshot, releaseId, tag) {
  if (!Number.isSafeInteger(releaseId) || releaseId < 1 || snapshot?.id !== releaseId || snapshot.tag_name !== tag) {
    fail('RELEASE_MISMATCH', `the Release for ${tag} changed before its site assets could be pruned`);
  }
  if (!isDraftRelease(snapshot)) fail('RELEASE_PUBLISHED', `Release ${tag} was published during the employee rebuild`);
}

/** A real draft has both the flag and no publication timestamp. */
function isDraftRelease(release) {
  return release?.draft === true && release?.published_at === null;
}

function requireRebuiltEmployee(snapshot, assets, ids) {
  if (!Number.isSafeInteger(ids[0]) || ids[0] < 1) fail('ASSET_MISMATCH', 'the employee upload returned no valid asset ID');
  const problems = attachedProblems(snapshot, assets, ids);
  if (problems.length > 0) fail('ASSET_MISMATCH', `cannot prune the old site: ${problems.join('; ')}`);
}

function siteAssetsOf(snapshot, names) {
  const assets = snapshot.assets.filter((asset) => names.includes(asset.name));
  if (new Set(assets.map((asset) => asset.name)).size !== assets.length
    || assets.some(({ id }) => !Number.isSafeInteger(id) || id < 1 || snapshot.assets.filter((asset) => asset.id === id).length !== 1)) {
    fail('ASSET_PRUNE_FAILED', 'the prior site assets have ambiguous identities');
  }
  return assets;
}

function requireKnownSiteAssets(snapshot, names, priorAssets) {
  const current = siteAssetsOf(snapshot, names);
  if (current.some(({ id, name }) => !priorAssets.some((asset) => asset.id === id && asset.name === name))
    || snapshot.assets.some(({ id, name }) => priorAssets.some((asset) => asset.id === id && asset.name !== name))) {
    fail('ASSET_PRUNE_FAILED', 'the site ZIP or receipt changed during the employee rebuild');
  }
  return current;
}

export async function uploadDraftRelease(input) {
  if (typeof input.tag !== 'string' || !TAG.test(input.tag)) {
    fail('TAG_INVALID', 'tag must be v<semver>, for example v1.2.3');
  }
  if (typeof input.repo !== 'string' || !REPOSITORY.test(input.repo)) {
    fail('BAD_ARGUMENT', 'repo must be given as owner/name (--repo or GITHUB_REPOSITORY)');
  }
  // Both checks precede every request: nothing is sent for an unusable input.
  if (typeof input.token !== 'string' || input.token.trim() === '') {
    fail('TOKEN_MISSING', 'GH_TOKEN is not set; the upload needs a token with contents: write');
  }
  let expectedNote = null;
  if (input.notes !== undefined) {
    if (typeof input.notes !== 'string' || input.notes.trim() === '') {
      fail('BAD_ARGUMENT', '--notes must name a non-empty Release body');
    }
    if (typeof input.expectNotesSha256 !== 'string' || !SHA256.test(input.expectNotesSha256)) {
      fail('BAD_ARGUMENT', '--expect-notes-sha256 is required with --notes');
    }
    const body = canonicalizeReleaseBody(input.notes);
    const bodySha256 = releaseBodySha256(body);
    if (bodySha256 !== input.expectNotesSha256) {
      fail('NOTES_DIGEST_MISMATCH', `the supplied Release body hashes to ${bodySha256}, expected ${input.expectNotesSha256}`);
    }
    expectedNote = { body, bodySha256 };
  } else if (input.expectNotesSha256 !== undefined) {
    fail('BAD_ARGUMENT', '--expect-notes-sha256 requires --notes');
  }
  const assets = listAssets(input.directory);
  let siteNames;
  if (input.pruneSitePackage === true) {
    const names = assets.map(({ name }) => name);
    const extra = names.filter((name) => name !== EMPLOYEE_PACKAGE_ZIP && name !== RELEASE_MANIFEST_FILE);
    if (!names.includes(EMPLOYEE_PACKAGE_ZIP) || extra.length > 0 || input.pruneTarballs === true) {
      fail('BAD_ARGUMENT', '--prune-site-package requires the employee ZIP and optional Release manifest, and cannot be combined with --prune-tarballs');
    }
    if (versionOfTag(input.tag) === null) fail('TAG_INVALID', 'site pruning requires a canonical release tag');
    const archive = siteArchiveName(input.tag);
    siteNames = [archive, archive.replace(/\.zip$/u, '.receipt.json')];
  }
  const github = githubClient({
    token: input.token,
    fetchImpl: input.fetchImpl ?? globalThis.fetch,
    apiBase: (input.apiBase ?? GITHUB_API).replace(/\/+$/u, ''),
    repo: input.repo,
    expectedTag: input.expectReleaseId === undefined ? undefined : input.tag,
  });

  for (const [flag, name] of [['--expect-release-id', 'expectReleaseId'], ['--expect-source-asset-id', 'expectSourceAssetId']]) {
    const value = input[name];
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
      fail('BAD_ARGUMENT', `${flag} must be a positive integer`);
    }
  }
  let release = input.expectReleaseId === undefined
    ? await github.findRelease(input.tag)
    : await github.getRelease(input.expectReleaseId);
  let created = false;
  // A draft created here cannot be the one the files were read from. When the
  // caller names its source package, that draft must still exist; the check runs
  // again on the read-back, after the uploads.
  if (release === null) {
    if (input.expectSourceAssetId !== undefined || input.expectSourceAssetName !== undefined) {
      fail('SOURCE_ASSET_MISMATCH', 'the draft no longer exists; the files were read from it');
    }
  } else {
    const sourceProblem = describeSourceProblem(release.assets, input);
    if (sourceProblem !== null) fail('SOURCE_ASSET_MISMATCH', sourceProblem);
  }
  if (release === null) {
    await github.requireTag(input.tag);
    ({ release, created } = await github.createDraft({ tag: input.tag, name: input.name ?? input.tag, notes: expectedNote?.body ?? '' }));
  }
  if (!isDraftRelease(release)) {
    fail('RELEASE_PUBLISHED', `Release ${input.tag} is already published; this uploader only replaces the assets of a draft`);
  }
  if (!created && typeof input.notes === 'string' && input.notes.trim() !== '') {
    release = await github.updateDraftNotes(release.id, { tag: input.tag, name: input.name, notes: expectedNote.body });
    if (!isDraftRelease(release)) {
      fail('RELEASE_PUBLISHED', `Release ${input.tag} stopped being a draft while its notes were updated`);
    }
  }
  let priorSiteAssets;
  if (siteNames !== undefined) {
    requireRebuildDraft(release, release.id, input.tag);
    priorSiteAssets = siteAssetsOf(release, siteNames);
  }

  const attachedIds = [];
  try {
    for (const [index, asset] of assets.entries()) {
      if (index > 0) {
        const between = await github.getRelease(release.id);
        if (!isDraftRelease(between)) {
          // Publishing part-way through the set leaves the rest of it unwritten
          // on purpose: the remaining assets must not land on a public Release.
          fail('RELEASE_PUBLISHED', `Release ${input.tag} was published between uploads; ${assets.length - index} asset(s) were not attached`);
        }
        const swapped = describeSourceProblem(between.assets, input);
        if (swapped !== null) {
          fail('SOURCE_ASSET_MISMATCH', `${swapped}; ${assets.length - index} asset(s) were not attached`);
        }
      }
      attachedIds.push(await github.replaceAsset(release, asset));
    }
  } catch (error) {
    // A later upload failing must not leave the earlier ones on the draft next
    // to a package they were not built for — but a Release published meanwhile
    // is not this run's to delete from, so the state is read again first.
    let stillDraft = false;
    try {
      stillDraft = isDraftRelease(await github.getRelease(release.id));
    } catch {
      stillDraft = false;
    }
    // Rolling back is only this run's business when it named the package it read;
    // an uploader replacing a set it did not extract leaves the earlier files in
    // place and reports them, so a retry has less to redo.
    const bound = input.expectSourceAssetId !== undefined || input.expectSourceAssetName !== undefined;
    const remaining = stillDraft && bound ? await removeAttached(github, attachedIds) : attachedIds.filter((id) => id !== undefined).map(String);
    if (remaining.length > 0) {
      error.message = `${error.message} (assets ${remaining.join(', ')} are still attached)`;
    }
    throw error;
  }

  // The source package is checked again before anything is pruned: if it was
  // replaced while the uploads ran, the stale tarballs of the previous build are
  // still the ones that match it, and removing them would leave nothing.
  const afterUpload = await github.getRelease(release.id);
  if (!isDraftRelease(afterUpload)) {
    // Published between the uploads and now: its assets are not this uploader's
    // to prune any more, so nothing is deleted and the run stops here.
    fail('RELEASE_PUBLISHED', `Release ${input.tag} was published while the assets were attached; nothing was pruned`);
  }
  const drifted = describeSourceProblem(afterUpload.assets, input);
  if (drifted !== null) fail('SOURCE_ASSET_MISMATCH', await rollbackReason(github, attachedIds, drifted));

  if (expectedNote !== null) {
    const body = canonicalizeReleaseBody(afterUpload.body);
    if (body !== expectedNote.body || releaseBodySha256(body) !== expectedNote.bodySha256) {
      fail('RELEASE_NOTES_MISMATCH', `draft Release ${input.tag} body does not equal the supplied CHANGELOG section`);
    }
  }

  // Read the Release back: what counts is what is attached now, not what the
  // upload answered. A renamed or dropped asset would otherwise ship silently.
  const prelimit = attachedProblems(afterUpload, assets, attachedIds);
  if (prelimit.length > 0) {
    // A set that did not land cleanly is not left on the draft when this run
    // named the package it read: these are the only assets it is allowed to
    // replace, and a broken one would look like a successful attach.
    const bound = input.expectSourceAssetId !== undefined || input.expectSourceAssetName !== undefined;
    const remaining = bound ? await removeAttached(github, attachedIds) : [];
    const note = bound && remaining.length === 0 ? ' (the assets this run attached were removed)' : '';
    fail('ASSET_MISMATCH', `Release assets do not match the uploaded files:\n- ${prelimit.join('\n- ')}${note}`);
  }

  if (siteNames !== undefined) {
    let snapshot = afterUpload;
    for (const name of siteNames) {
      snapshot ??= await github.getRelease(release.id);
      requireRebuildDraft(snapshot, release.id, input.tag);
      requireRebuiltEmployee(snapshot, assets, attachedIds);
      const item = requireKnownSiteAssets(snapshot, siteNames, priorSiteAssets).find((asset) => asset.name === name);
      if (item === undefined) continue;
      if (!(await github.deleteAsset(item.id))) fail('ASSET_PRUNE_FAILED', `removing the stale site asset ${name}`);
      snapshot = undefined;
    }
  }

  if (input.pruneTarballs === true) {
    // A stale tarball is one this job owns by name and the current package no
    // longer carries; anything else on the draft stays. Runs only after every
    // upload succeeded and the source package was confirmed.
    const keep = new Set(assets.map((asset) => asset.name));
    // The snapshot read after the uploads, not the one from before them: an asset
    // attached by that upload must not be a pruning candidate.
    const stale = afterUpload.assets.filter((item) => typeof item.name === 'string' && MANAGED_TARBALL.test(item.name) && !keep.has(item.name));
    for (const [index, item] of stale.entries()) {
      if (index > 0) {
        // Each removal is another window: the set being pruned must still be the
        // set this run read, or the next delete could hit a re-enabled extension.
        const between = await github.getRelease(release.id);
        if (!isDraftRelease(between)) {
          fail('RELEASE_PUBLISHED', `Release ${input.tag} was published while the stale tarballs were removed; ${stale.length - index} were left`);
        }
        const swapped = describeSourceProblem(between.assets, input);
        if (swapped !== null) {
          fail('SOURCE_ASSET_MISMATCH', `${swapped}; ${stale.length - index} stale tarball(s) were left in place`);
        }
      }
      const removed = await github.deleteAsset(item.id);
      if (!removed) fail('ASSET_PRUNE_FAILED', `removing the stale tarball ${item.name}`);
    }
  }


  const after = await github.getRelease(release.id);
  if (!isDraftRelease(after)) {
    // Publishing made the assets public; they are not this uploader's to remove
    // any more, so the run stops without a rollback.
    fail('RELEASE_PUBLISHED', `Release ${input.tag} was published before the run finished; the assets were attached before that`);
  }
  // Checked once more, because pruning itself took time: the assets are only
  // correct next to the package they were read from. The window that remains is
  // the job's own end — the draft can always be edited after this run.
  const driftedLate = describeSourceProblem(after.assets, input);
  if (driftedLate !== null) fail('SOURCE_ASSET_MISMATCH', await rollbackReason(github, attachedIds, driftedLate));
  if (expectedNote !== null) {
    const body = canonicalizeReleaseBody(after.body);
    if (body !== expectedNote.body || releaseBodySha256(body) !== expectedNote.bodySha256) {
      fail('RELEASE_NOTES_MISMATCH', `draft Release ${input.tag} body changed while assets were attached`);
    }
  }
  const problems = attachedProblems(after, assets, attachedIds);
  if (problems.length > 0) {
    fail('ASSET_MISMATCH', `Release assets do not match the uploaded files:\n- ${problems.join('\n- ')}`);
  }
  if (siteNames !== undefined) {
    requireRebuildDraft(after, release.id, input.tag);
    if (requireKnownSiteAssets(after, siteNames, priorSiteAssets).length > 0) {
      fail('ASSET_PRUNE_FAILED', 'the prior site ZIP or receipt is still attached');
    }
  }

  return {
    tag: input.tag,
    releaseId: release.id,
    draft: true,
    created,
    assets: assets.map(({ name, bytes }) => ({ name, bytes })),
    ...(expectedNote === null ? {} : { notesSha256: expectedNote.bodySha256 }),
    ...(siteNames === undefined
      ? {}
      : { employeeAssetId: attachedIds[assets.findIndex(({ name }) => name === EMPLOYEE_PACKAGE_ZIP)] }),
  };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const result = await uploadDraftRelease({
    tag: options.tag,
    directory: options.directory,
    expectReleaseId: options.expectReleaseId,
    expectSourceAssetId: options.expectSourceAssetId,
    expectSourceAssetName: options.expectSourceAssetName,
    pruneTarballs: options.pruneTarballs,
    pruneSitePackage: options.pruneSitePackage,
    repo: options.repo ?? process.env.GITHUB_REPOSITORY,
    name: options.name,
    notes: options.notes === undefined ? undefined : readFileSync(resolve(options.notes), 'utf8'),
    expectNotesSha256: options.expectNotesSha256,
    // The only place the token is read. It is passed in memory and never logged.
    token: process.env.GH_TOKEN,
  });
  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      `${result.created ? 'created draft' : 'reused draft'} ${result.tag} (release ${result.releaseId}): ` +
        `${result.assets.map((asset) => asset.name).join(', ')}\n`,
    );
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof ReleaseUploadError ? error.code : 'FAILED'}: ${error.message}\n`);
    process.exitCode = 1;
  });
}
