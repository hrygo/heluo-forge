#!/usr/bin/env node
/**
 * Verify the completed release-bundle draft against the source receipt of this
 * workflow run. The gate also recomputes the CHANGELOG version body from the
 * tagged checkout and requires the draft body to match it exactly. Only the
 * employee ZIP, small JSON sidecars and Windows blockmap are downloaded. The
 * other assets are checked against GitHub's asset digest. A final direct read
 * confirms the verified body and assets still belong to the draft.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { EMPLOYEE_MANIFEST_FILE } from './build-employee-package.mjs';
import { SITE_PACKAGE_SCHEMA } from './build-site-package.mjs';
import { declaredPluginTarballs, downloadDraftEmployeePackage, PluginAssetError, readEmployeeSourceReceipt, readEmployeeZip, standalonePluginTarballs } from './extract-plugin-assets.mjs';
import {
  CHANNEL_RE, DESKTOP_RECEIPT_SCHEMA, EMPLOYEE_PACKAGE_ZIP, INSTALLER_ROLES, SITE_INSTALLER_ROLES,
  desktopArtifactEmbedsClientSecret, desktopReceiptName, embedsSecret, installerName, matchesXiaoyuanDelivery, planSite, siteArchiveName, versionOfTag,
} from './lib/desktop-update-feed.mjs';
import { canonicalizeReleaseBody, releaseBodySha256, releaseNoteForTag } from './lib/changelog.mjs';
import { RELEASE_MANIFEST_FILE, RELEASE_MANIFEST_SCHEMA } from './lib/release-manifest.mjs';
import { GITHUB_API, MANAGED_TARBALL, managedTarballName } from './upload-draft-release.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHANGELOG_PATH = resolve(REPO_ROOT, 'CHANGELOG.md');
const COMMIT_SHA = /^[a-f0-9]{40}$/u;
const GITHUB_SHA256 = /^sha256:[a-f0-9]{64}$/u;
const MAX_RECEIPT_BYTES = 64 * 1024;

function fail(code, message) {
  throw new PluginAssetError(code, message);
}

function readJson(bytes, label, code) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    fail(code, `${label} is not valid JSON`);
  }
}

function employeeManifest(archive, { tag, version, commit }) {
  const path = `${EMPLOYEE_PACKAGE_ZIP.slice(0, -4)}/${EMPLOYEE_MANIFEST_FILE}`;
  const manifests = readEmployeeZip(archive).filter((entry) => entry.path.replace(/^\.\//u, '') === path);
  if (manifests.length !== 1 || manifests[0].directory) {
    fail('PACKAGE_INCOMPLETE', `the employee ZIP must carry one ${EMPLOYEE_MANIFEST_FILE}`);
  }
  const manifest = readJson(manifests[0].content, EMPLOYEE_MANIFEST_FILE, 'PACKAGE_INCOMPLETE');
  // `clientSecretEmbedded` speaks for the IAM client secret, `secretEmbedded` for
  // every delivered secret; a package built before the second states the first alone.
  if (manifest?.tag !== tag || manifest.version !== version
    || typeof manifest.clientSecretEmbedded !== 'boolean' || typeof embedsSecret(manifest) !== 'boolean') {
    fail('PACKAGE_INCOMPLETE', 'the employee manifest has an invalid tag, version or site eligibility');
  }
  if (manifest.source?.commit !== commit) {
    fail('PACKAGE_COMMIT_MISMATCH', 'the employee manifest source commit does not match the tagged commit');
  }
  return manifest;
}

function fingerprint({ id, name, size, state, digest }) {
  return JSON.stringify([id, name, size, state, digest]);
}

function requiredAssets(release) {
  const ids = new Set();
  const verified = new Map();
  return {
    get count() { return ids.size; },
    get names() { return release.assets.map((asset) => asset?.name); },
    require(name) {
      const matches = release.assets.filter((asset) => asset?.name === name);
      if (matches.length === 0) fail('ASSET_MISSING', `the draft does not carry ${name}`);
      const [asset] = matches;
      if (matches.length !== 1 || !Number.isSafeInteger(asset.id) || asset.id <= 0 || ids.has(asset.id)
        || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.size) || asset.size <= 0
        || typeof asset.digest !== 'string' || !GITHUB_SHA256.test(asset.digest)) {
        fail('ASSET_INVALID', `the draft has invalid upload metadata for ${name}`);
      }
      ids.add(asset.id);
      verified.set(name, fingerprint(asset));
      return asset;
    },
    verifyReadback(snapshot) {
      const current = requiredAssets(snapshot);
      for (const [name, expected] of verified) {
        if (fingerprint(current.require(name)) !== expected) {
          fail('ASSET_MISMATCH', `${name} changed while verifying the draft`);
        }
      }
    },
  };
}

function getReleaseResource(input, path, accept, redirect = 'error') {
  const apiBase = (input.apiBase ?? GITHUB_API).replace(/\/+$/u, '');
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  return fetchImpl(`${apiBase}/repos/${input.repo}/releases/${path}`, {
    headers: {
      authorization: `Bearer ${input.token}`,
      accept,
      'user-agent': 'heluo-forge-release-bundle',
      'x-github-api-version': '2022-11-28',
    },
    redirect,
    cache: 'no-store',
  });
}

async function readbackRelease(input) {
  const { releaseId } = input.sourceReceipt;
  let response;
  try {
    response = await getReleaseResource(input, releaseId, 'application/vnd.github+json');
  } catch {
    fail('RELEASE_LOOKUP_FAILED', 'could not read back the draft Release');
  }
  if (response.status === 404) fail('RELEASE_MISSING', 'the draft Release disappeared during verification');
  if (response.status !== 200) fail('RELEASE_LOOKUP_FAILED', `reading back the draft Release returned HTTP ${response.status}`);
  let release;
  try {
    release = await response.json();
  } catch {
    fail('RELEASE_LOOKUP_FAILED', 'the draft Release readback is not valid JSON');
  }
  if (release?.id !== releaseId || release.tag_name !== input.tag) {
    fail('RELEASE_MISMATCH', 'the draft Release identity changed during verification');
  }
  if (release.draft !== true || release.published_at !== null) {
    fail('RELEASE_PUBLISHED', 'the Release was published during verification');
  }
  if (!Array.isArray(release.assets)) fail('RELEASE_LOOKUP_FAILED', 'the draft Release readback has no asset list');
  return release;
}

async function readAsset(input, asset, { collect = false } = {}) {
  if (collect && asset.size > MAX_RECEIPT_BYTES) fail('ASSET_INVALID', `${asset.name} exceeds the download limit`);
  let response;
  try {
    response = await getReleaseResource(input, `assets/${asset.id}`, 'application/octet-stream', 'follow');
  } catch {
    fail('ASSET_DOWNLOAD_FAILED', `could not download ${asset.name}`);
  }
  if (response.status !== 200) fail('ASSET_DOWNLOAD_FAILED', `downloading ${asset.name} returned HTTP ${response.status}`);
  const bytes = collect ? Buffer.alloc(asset.size) : null;
  const hash = createHash('sha256');
  let received = 0;
  try {
    for await (const chunk of response.body) {
      received += chunk.byteLength;
      if (received > asset.size) break;
      hash.update(chunk);
      bytes?.set(chunk, received - chunk.byteLength);
    }
  } catch {
    fail('ASSET_DOWNLOAD_FAILED', `download interrupted for ${asset.name}`);
  }
  if (received !== asset.size || `sha256:${hash.digest('hex')}` !== asset.digest) {
    fail('ASSET_MISMATCH', `downloaded bytes do not match the upload metadata for ${asset.name}`);
  }
  return bytes;
}

async function readAssetReceipt(input, asset) {
  return readJson(await readAsset(input, asset, { collect: true }), asset.name, 'ASSET_INVALID');
}

function matchesMetadata(asset, name, bytes, digest) {
  return name === asset.name && bytes === asset.size && typeof digest === 'string' && `sha256:${digest}` === asset.digest;
}

function matchesEmployeeSource(actual, expected) {
  return actual?.archiveSha256 === expected.archiveSha256 && actual.releaseId === expected.releaseId
    && actual.sourceAssetId === expected.sourceAssetId && Object.keys(actual).length === 3;
}

function verifyReleaseBody(release, expected, phase) {
  const body = canonicalizeReleaseBody(release?.body);
  if (body !== expected.body || releaseBodySha256(body) !== expected.bodySha256) {
    fail('RELEASE_NOTES_MISMATCH', `the draft Release body does not match CHANGELOG.md [${expected.version}] ${phase}`);
  }
}

function sameEntryList(actual, expected, fields) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  const sortKey = (entry) => `${String(entry?.name ?? '')}@${String(entry?.version ?? '')}`;
  const left = [...actual].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const right = [...expected].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  return left.every((entry, index) => entry !== null && typeof entry === 'object'
    && fields.every((field) => entry[field] === right[index][field]));
}

const UPSTREAM_PROVENANCE_SHAPES = [
  ['archiveSha256', 'commit', 'license', 'ref', 'repository', 'version'],
  ['archiveSha256', 'assetId', 'source', 'version'],
].map((fields) => Object.freeze([...fields].sort()));

/** Both directions, exact key set, and key-order independent: an upstream record is all or nothing. */
export function sameUpstreamProvenance(actual, expected) {
  if (actual === undefined || expected === undefined) return actual === expected;
  if (actual === null || expected === null || typeof actual !== 'object' || typeof expected !== 'object'
    || Array.isArray(actual) || Array.isArray(expected)) return false;
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  if (actualKeys.length !== expectedKeys.length
    || actualKeys.some((key, index) => key !== expectedKeys[index])) return false;
  return UPSTREAM_PROVENANCE_SHAPES.some((fields) => fields.length === actualKeys.length
    && fields.every((field, index) => field === actualKeys[index]
      && typeof actual[field] === 'string' && actual[field] === expected[field]));
}

function verifyReleaseManifest(releaseManifest, { expectedNote, input, source, employeeArchive, employeeManifest }) {
  if (releaseManifest?.schema !== RELEASE_MANIFEST_SCHEMA || releaseManifest.tag !== input.tag
    || releaseManifest.version !== expectedNote.version || releaseManifest.source?.commit !== input.commit
    || releaseManifest.source?.dirty !== false || releaseManifest.source?.dshVersion !== employeeManifest?.host?.dshVersion
    || releaseManifest.changelog?.path !== 'CHANGELOG.md'
    || releaseManifest.changelog?.bodySha256 !== expectedNote.bodySha256
    || releaseManifest.employeeArchive?.name !== source.name
    || releaseManifest.employeeArchive?.bytes !== employeeArchive?.length
    || releaseManifest.employeeArchive?.sha256 !== input.sourceReceipt.archiveSha256
    || releaseManifest.clientSecretEmbedded !== employeeManifest.clientSecretEmbedded
    || embedsSecret(releaseManifest) !== embedsSecret(employeeManifest)
    || JSON.stringify(releaseManifest.configKeys) !== JSON.stringify(employeeManifest.configKeys)
    || !Array.isArray(releaseManifest.packages)) {
    fail('RELEASE_MANIFEST_MISMATCH', 'the draft Release manifest does not bind its tag, source, CHANGELOG body and employee archive');
  }
  const expectedPackages = employeeManifest.packages.map(({ name, version, sha256 }) => ({ name, version, sha256 }));
  if (!sameEntryList(releaseManifest.packages, expectedPackages, ['name', 'version', 'sha256'])) {
    fail('RELEASE_MANIFEST_MISMATCH', 'the draft Release manifest package list does not match the employee manifest');
  }
  const employeeByName = new Map(employeeManifest.packages.map((entry) => [entry.name, entry]));
  for (const pkg of releaseManifest.packages) {
    if (!sameUpstreamProvenance(pkg.upstream, employeeByName.get(pkg.name)?.upstream)) {
      fail('RELEASE_MANIFEST_MISMATCH', `the draft Release manifest upstream provenance for ${pkg.name} does not match the employee manifest`);
    }
  }
  const expectedCompanions = (employeeManifest.companions ?? []).map(({ name, version, required, bytes, sha256 }) => ({
    name, version, required, bytes, sha256,
  }));
  const actualCompanions = releaseManifest.companions === undefined && expectedCompanions.length === 0
    ? []
    : releaseManifest.companions;
  if (!sameEntryList(actualCompanions, expectedCompanions, ['name', 'version', 'required', 'bytes', 'sha256'])) {
    fail('RELEASE_MANIFEST_MISMATCH', 'the draft Release manifest companion list does not match the employee manifest');
  }
}

function verifySiteInstallers(receipt, receiptName, desktopAssets) {
  const { channel, version, files } = receipt;
  if (!Array.isArray(files) || (channel !== null && (typeof channel !== 'string' || !CHANNEL_RE.test(channel)))) {
    fail('ASSET_MISMATCH', `${receiptName} has an invalid file list or channel`);
  }
  const { installersDir } = planSite({ version, channel });
  const byPath = new Map(files.map((entry) => [entry?.path, entry]));
  if (byPath.size !== files.length) fail('ASSET_MISMATCH', `${receiptName} lists duplicate file paths`);
  for (const role of SITE_INSTALLER_ROLES) {
    const asset = desktopAssets.get(role);
    const path = `${installersDir}/${asset.name}`;
    const entry = byPath.get(path);
    if (!matchesMetadata(asset, asset.name, entry?.bytes, entry?.sha256)) {
      fail('ASSET_MISMATCH', `${receiptName} does not bind ${path} to the corresponding draft asset`);
    }
  }
}

function refuseUnexpectedAssets(assets, pluginNames, forbiddenSiteNames) {
  if (assets.some((name) => MANAGED_TARBALL.test(name) && !pluginNames.has(name))) {
    fail('ASSET_UNEXPECTED', 'the draft carries a managed plugin the employee package does not declare');
  }
  if (assets.some((name) => forbiddenSiteNames.includes(name))) {
    fail('ASSET_UNEXPECTED', 'the draft carries a site asset although the site job skipped');
  }
}

export async function verifyDraftRelease(input) {
  const version = versionOfTag(input.tag);
  if (version === null) fail('TAG_INVALID', 'tag must be v<semver>');
  if (typeof input.commit !== 'string' || !COMMIT_SHA.test(input.commit)) {
    fail('BAD_ARGUMENT', '--commit must be a full lowercase Git commit SHA');
  }
  if (input.sourceReceipt === undefined) fail('BAD_ARGUMENT', 'the employee source receipt is required');
  if (input.siteResult !== 'success' && input.siteResult !== 'skipped') {
    fail('BAD_ARGUMENT', '--site-result must be success or skipped');
  }
  let changelogText = input.changelogText;
  if (changelogText === undefined) {
    let checkedOutCommit;
    try {
      checkedOutCommit = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      fail('SOURCE_CHECKOUT_UNKNOWN', 'cannot prove which commit supplied CHANGELOG.md');
    }
    if (checkedOutCommit !== input.commit) {
      fail('SOURCE_CHECKOUT_MISMATCH', 'check out the verified tag commit before reading CHANGELOG.md');
    }
    changelogText = readFileSync(CHANGELOG_PATH, 'utf8');
  }
  const expectedNote = releaseNoteForTag(changelogText, input.tag);
  const { release, source, archive: employeeArchive } = await downloadDraftEmployeePackage({ ...input, sourceAsset: EMPLOYEE_PACKAGE_ZIP });
  if (release.draft !== true || release.published_at !== null) {
    fail('RELEASE_PUBLISHED', 'the Release must remain a draft with no publication timestamp');
  }
  verifyReleaseBody(release, expectedNote, 'on the first read');
  const manifest = employeeManifest(employeeArchive, { tag: input.tag, version, commit: input.commit });

  const assets = requiredAssets(release);
  if (assets.require(source.name).digest !== `sha256:${input.sourceReceipt.archiveSha256}`) {
    fail('ASSET_MISMATCH', `${source.name} upload metadata does not match the employee source receipt`);
  }

  const declared = declaredPluginTarballs(manifest);
  if (new Set(declared.map((entry) => entry.package)).size !== declared.length) {
    fail('PACKAGE_INCOMPLETE', 'the employee manifest declares a plugin more than once');
  }
  // Only a standalone asset has a tarball of its own on the draft; the other declared rows travel inside the package.
  const plugins = standalonePluginTarballs(declared);
  const pluginNames = new Set(plugins.map((entry) => entry.name));
  verifyReleaseManifest(
    await readAssetReceipt(input, assets.require(RELEASE_MANIFEST_FILE)),
    { expectedNote, input, source, employeeArchive, employeeManifest: manifest },
  );
  for (const { name, package: packageName, version: packageVersion, sha256: digest } of plugins) {
    if (name !== managedTarballName(packageName, packageVersion)) {
      fail('PACKAGE_INCOMPLETE', 'the employee manifest declares a noncanonical plugin asset name');
    }
    if (assets.require(name).digest !== `sha256:${digest}`) {
      fail('ASSET_MISMATCH', `${name} upload metadata does not match the employee manifest`);
    }
  }

  const siteName = siteArchiveName(input.tag);
  const siteReceiptName = siteName.replace(/\.zip$/u, '.receipt.json');
  const desktopAssets = new Map(INSTALLER_ROLES.map((role) => [role, assets.require(installerName(role, { version }))]));
  const blockmap = desktopAssets.get('blockmap');
  for (const [role, file] of desktopAssets) {
    if (role === 'blockmap') continue;
    const receiptAsset = assets.require(desktopReceiptName(file.name));
    const receipt = await readAssetReceipt(input, receiptAsset);
    if (receipt?.schema !== DESKTOP_RECEIPT_SCHEMA
      || typeof receipt.clientSecretEmbedded !== 'boolean' || typeof embedsSecret(receipt) !== 'boolean'
      || embedsSecret(receipt) !== desktopArtifactEmbedsClientSecret(file.name, embedsSecret(manifest))
      || receipt.clientSecretEmbedded !== manifest.clientSecretEmbedded
      || !matchesEmployeeSource(receipt.employeeSource, input.sourceReceipt)
      || !matchesMetadata(file, receipt.fileName, receipt.bytes, receipt.sha256)) {
      fail('ASSET_MISMATCH', `${receiptAsset.name} does not match the installer and employee source`);
    }
    if (!matchesXiaoyuanDelivery(manifest, receipt)) {
      fail('ASSET_MISMATCH', `${receiptAsset.name} has invalid Xiaoyuan delivery metadata`);
    }
    if (role === 'exe') {
      if (!matchesMetadata(blockmap, receipt.blockmap?.fileName, receipt.blockmap?.bytes, receipt.blockmap?.sha256)) {
        fail('ASSET_MISMATCH', `${receiptAsset.name} does not match the Windows blockmap`);
      }
      await readAsset(input, blockmap);
    }
  }

  const siteExpected = 'success';
  if (input.siteResult !== siteExpected) {
    fail('SITE_RESULT_MISMATCH', `the release workflow requires the site job to finish with ${siteExpected}`);
  }
  const forbiddenSiteNames = [];
  refuseUnexpectedAssets(assets.names, pluginNames, forbiddenSiteNames);
  if (siteExpected === 'success') {
    const file = assets.require(siteName);
    const receipt = await readAssetReceipt(input, assets.require(siteReceiptName));
    if (receipt?.schema !== SITE_PACKAGE_SCHEMA || receipt.tag !== input.tag || receipt.version !== version
      || receipt.releaseId !== release.id || !matchesEmployeeSource(receipt.employeeSource, input.sourceReceipt)
      || !matchesMetadata(file, receipt.archive?.name, receipt.archive?.bytes, receipt.archive?.sha256)) {
      fail('ASSET_MISMATCH', `${siteReceiptName} does not match the site archive and draft`);
    }
    verifySiteInstallers(receipt, siteReceiptName, desktopAssets);
  }
  const readback = await readbackRelease(input);
  verifyReleaseBody(readback, expectedNote, 'during the final readback');
  assets.verifyReadback(readback);
  refuseUnexpectedAssets(readback.assets.map((asset) => asset?.name), pluginNames, forbiddenSiteNames);
  return {
    tag: input.tag,
    releaseId: release.id,
    sourceAssetId: source.id,
    siteResult: input.siteResult,
    assetCount: assets.count,
    notesSha256: expectedNote.bodySha256,
  };
}

export async function runCli({ argv = process.argv.slice(2), env = process.env, stdout = process.stdout, fetchImpl, apiBase, changelogText } = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        tag: { type: 'string' },
        commit: { type: 'string' },
        repo: { type: 'string' },
        'source-receipt': { type: 'string' },
        'site-result': { type: 'string' },
      },
    }));
  } catch {
    fail('BAD_ARGUMENT', 'expected --tag, --commit, --repo, --source-receipt and --site-result');
  }
  const result = await verifyDraftRelease({
    tag: values.tag, commit: values.commit, repo: values.repo ?? env.GITHUB_REPOSITORY, token: env.GH_TOKEN,
    sourceReceipt: readEmployeeSourceReceipt(values['source-receipt']), siteResult: values['site-result'], fetchImpl, apiBase,
    ...(changelogText === undefined ? {} : { changelogText }),
  });
  stdout.write(`${JSON.stringify(result)}\n`);
  return result;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((error) => {
    process.stderr.write(`${error.code ?? 'VERIFY_FAILED'}: ${error.message}\n`);
    process.exitCode = 1;
  });
}
