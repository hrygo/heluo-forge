#!/usr/bin/env node
/**
 * Verify the completed release-bundle draft against the source receipt of this
 * workflow run. Only the employee ZIP, small JSON sidecars and Windows blockmap
 * are downloaded. The other assets are checked against GitHub's asset digest.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { EMPLOYEE_MANIFEST_FILE } from './build-employee-package.mjs';
import { SITE_PACKAGE_SCHEMA } from './build-site-package.mjs';
import { declaredPluginTarballs, downloadDraftEmployeePackage, PluginAssetError, readEmployeeSourceReceipt, readEmployeeZip } from './extract-plugin-assets.mjs';
import {
  DESKTOP_RECEIPT_SCHEMA, EMPLOYEE_PACKAGE_ZIP, INSTALLER_ROLES, desktopReceiptName, installerName, siteArchiveName, versionOfTag,
} from './lib/desktop-update-feed.mjs';
import { GITHUB_API, MANAGED_TARBALL, managedTarballName } from './upload-draft-release.mjs';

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
  if (manifest?.tag !== tag || manifest.version !== version || typeof manifest.clientSecretEmbedded !== 'boolean') {
    fail('PACKAGE_INCOMPLETE', 'the employee manifest has an invalid tag, version or site eligibility');
  }
  if (manifest.source?.commit !== commit) {
    fail('PACKAGE_COMMIT_MISMATCH', 'the employee manifest source commit does not match the tagged commit');
  }
  return manifest;
}

function requiredAssets(release) {
  const ids = new Set();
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
      return asset;
    },
  };
}

async function readAsset(input, asset, { collect = false } = {}) {
  if (collect && asset.size > MAX_RECEIPT_BYTES) fail('ASSET_INVALID', `${asset.name} exceeds the download limit`);
  const apiBase = (input.apiBase ?? GITHUB_API).replace(/\/+$/u, '');
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const url = `${apiBase}/repos/${input.repo}/releases/assets/${asset.id}`;
  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        authorization: `Bearer ${input.token}`,
        accept: 'application/octet-stream',
        'user-agent': 'heluo-forge-release-bundle',
        'x-github-api-version': '2022-11-28',
      },
      redirect: 'follow',
    });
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
  const { release, source, archive } = await downloadDraftEmployeePackage({ ...input, sourceAsset: EMPLOYEE_PACKAGE_ZIP });
  const manifest = employeeManifest(archive, { tag: input.tag, version, commit: input.commit });
  const siteExpected = manifest.clientSecretEmbedded ? 'skipped' : 'success';
  if (input.siteResult !== siteExpected) {
    fail('SITE_RESULT_MISMATCH', `the employee manifest requires the site job to finish with ${siteExpected}`);
  }

  const assets = requiredAssets(release);
  if (assets.require(source.name).digest !== `sha256:${input.sourceReceipt.archiveSha256}`) {
    fail('ASSET_MISMATCH', `${source.name} upload metadata does not match the employee source receipt`);
  }

  const plugins = declaredPluginTarballs(manifest);
  if (new Set(plugins.map((entry) => entry.package)).size !== plugins.length) {
    fail('PACKAGE_INCOMPLETE', 'the employee manifest declares a plugin more than once');
  }
  const pluginNames = new Set(plugins.map((entry) => entry.name));
  for (const { name, package: packageName, version: packageVersion, sha256: digest } of plugins) {
    if (name !== managedTarballName(packageName, packageVersion)) {
      fail('PACKAGE_INCOMPLETE', 'the employee manifest declares a noncanonical plugin asset name');
    }
    if (assets.require(name).digest !== `sha256:${digest}`) {
      fail('ASSET_MISMATCH', `${name} upload metadata does not match the employee manifest`);
    }
  }
  if (assets.names.some((name) => MANAGED_TARBALL.test(name) && !pluginNames.has(name))) {
    fail('ASSET_UNEXPECTED', 'the draft carries a managed plugin the employee package does not declare');
  }

  const siteName = siteArchiveName(input.tag);
  const siteReceiptName = siteName.replace(/\.zip$/u, '.receipt.json');
  if (siteExpected === 'skipped' && assets.names.some((name) => name === siteName || name === siteReceiptName)) {
    fail('ASSET_UNEXPECTED', 'the draft carries a site asset although the site job skipped');
  }
  for (const role of [...INSTALLER_ROLES, 'win-zip']) {
    const file = assets.require(installerName(role, { version }));
    if (role === 'blockmap') {
      await readAsset(input, file);
      continue;
    }
    const receiptAsset = assets.require(desktopReceiptName(file.name));
    const receipt = await readAssetReceipt(input, receiptAsset);
    if (receipt?.schema !== DESKTOP_RECEIPT_SCHEMA || receipt.clientSecretEmbedded !== manifest.clientSecretEmbedded
      || !matchesMetadata(file, receipt.fileName, receipt.bytes, receipt.sha256)) {
      fail('ASSET_MISMATCH', `${receiptAsset.name} does not match the installer and employee manifest`);
    }
  }

  if (siteExpected === 'success') {
    const file = assets.require(siteName);
    const receipt = await readAssetReceipt(input, assets.require(siteReceiptName));
    if (receipt?.schema !== SITE_PACKAGE_SCHEMA || receipt.tag !== input.tag || receipt.version !== version
      || receipt.releaseId !== release.id || !matchesMetadata(file, receipt.archive?.name, receipt.archive?.bytes, receipt.archive?.sha256)) {
      fail('ASSET_MISMATCH', `${siteReceiptName} does not match the site archive and draft`);
    }
  }
  return { tag: input.tag, releaseId: release.id, sourceAssetId: source.id, siteResult: input.siteResult, assetCount: assets.count };
}

export async function runCli({ argv = process.argv.slice(2), env = process.env, stdout = process.stdout, fetchImpl, apiBase } = {}) {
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
