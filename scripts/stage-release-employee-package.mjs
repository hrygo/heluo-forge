#!/usr/bin/env node
/**
 * Stage the exact employee ZIP built by this release run for a desktop lane.
 * The archive comes from the draft and must match the build's SHA-256
 * before the archive reader sees any bytes. What it prints is the Release ID,
 * the employee ZIP's asset ID, and whether the package carries the Xiaoyuan
 * plugin: nothing that could hold a configuration value.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EMPLOYEE_MANIFEST_FILE, EMPLOYEE_PACKAGE_SCHEMA } from './build-employee-package.mjs';
import { checkOutput, commitStagedAssets, downloadDraftEmployeePackage, PluginAssetError, readEmployeeSourceReceipt, readEmployeeZip } from './extract-plugin-assets.mjs';
import { EMPLOYEE_PACKAGE_ZIP } from './lib/desktop-update-feed.mjs';

const EMPLOYEE_ROOT = EMPLOYEE_PACKAGE_ZIP.slice(0, -'.zip'.length);
const UNSAFE_COMPONENT = /[\u0000-\u001f\u007f<>:"|?*]|[. ]$/u;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/iu;

class StageError extends PluginAssetError {}

function fail(code, message) {
  throw new StageError(code, message);
}

function parseArguments(argv) {
  const options = new Map();
  const flags = new Set(['--tag', '--repo', '--sha256', '--source-receipt', '--output']);
  for (let index = 0; index < argv.length; index += 2) {
    const [flag, value] = [argv[index], argv[index + 1]];
    if (!flags.has(flag) || options.has(flag)) fail('BAD_ARGUMENT', 'unexpected or duplicate staging argument');
    if (value === undefined || value.trim() === '' || value.startsWith('--')) fail('BAD_ARGUMENT', `${flag} requires a value`);
    options.set(flag, value);
  }
  for (const flag of ['--tag', '--repo', '--output']) {
    if (!options.has(flag)) fail('BAD_ARGUMENT', `${flag} is required`);
  }
  return {
    tag: options.get('--tag'),
    repo: options.get('--repo'),
    expectedSha256: options.get('--sha256'),
    sourceReceipt: readEmployeeSourceReceipt(options.get('--source-receipt')),
    output: options.get('--output'),
  };
}

function packageEntries(archive) {
  const paths = new Map();
  const members = new Map();
  for (const entry of readEmployeeZip(archive)) {
    // The ZIP reader has already checked '/' separation, rejected traversal
    // and links, and inflated within its quotas.
    const [root, ...parts] = entry.path.replace(/^\.\//u, '').split('/');
    if (root !== EMPLOYEE_ROOT || (parts.length === 0 && !entry.directory)) {
      fail('PACKAGE_ROOT_INVALID', 'the employee ZIP contains an entry outside its expected root');
    }
    const relative = parts.join('/');
    if (members.has(relative)) fail('ARCHIVE_PATH_INVALID', 'the employee ZIP contains duplicate paths');
    members.set(relative, { ...entry, parts });
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (UNSAFE_COMPONENT.test(part) || WINDOWS_DEVICE.test(part)) {
        fail('ARCHIVE_PATH_INVALID', 'the employee ZIP contains a path that cannot be extracted portably');
      }
      const path = parts.slice(0, index + 1).join('/');
      const key = path.toUpperCase().normalize('NFC');
      const directory = index < parts.length - 1 || entry.directory;
      const previous = paths.get(key);
      if (previous !== undefined && (previous.path !== path || previous.directory !== directory)) {
        fail('ARCHIVE_PATH_INVALID', 'the employee ZIP contains paths that collide during extraction');
      }
      paths.set(key, { path, directory });
    }
  }
  return members;
}

function requireManifest(members, tag) {
  const entry = members.get(EMPLOYEE_MANIFEST_FILE);
  if (entry === undefined || entry.directory) fail('PACKAGE_INCOMPLETE', 'the employee ZIP has no employee manifest');
  let manifest;
  try {
    manifest = JSON.parse(entry.content.toString('utf8'));
  } catch {
    fail('PACKAGE_INCOMPLETE', 'the employee manifest is not valid JSON');
  }
  if (manifest?.schema !== EMPLOYEE_PACKAGE_SCHEMA) fail('PACKAGE_INCOMPLETE', 'the employee manifest has an unexpected schema');
  if (manifest.tag !== tag) fail('PACKAGE_TAG_MISMATCH', 'the employee manifest does not match the requested tag');
  return manifest;
}

export async function stageReleaseEmployeePackage(input) {
  const output = resolve(input.output);
  checkOutput(output);
  if (input.expectedSha256 === undefined && input.sourceReceipt === undefined) {
    fail('BAD_ARGUMENT', '--sha256 or --source-receipt is required');
  }
  const { release, source, archive } = await downloadDraftEmployeePackage({ ...input, sourceAsset: EMPLOYEE_PACKAGE_ZIP });
  if (!Number.isSafeInteger(release.id) || release.id < 1 || !Number.isSafeInteger(source.id) || source.id < 1) {
    fail('SOURCE_ASSET_INVALID', 'the draft or employee ZIP has no usable ID');
  }
  const members = packageEntries(archive);
  const manifest = requireManifest(members, input.tag);

  const parent = dirname(output);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(parent, '.employee-package-'));
  try {
    for (const { parts, directory, content, mode } of members.values()) {
      const destination = join(staging, ...parts);
      mkdirSync(directory ? destination : dirname(destination), { recursive: true, mode: 0o700 });
      if (!directory) {
        const executable = (Number.parseInt(mode, 8) & 0o100) !== 0;
        writeFileSync(destination, content, { flag: 'wx', mode: executable ? 0o700 : 0o600 });
      }
    }
    commitStagedAssets(output, staging, readdirSync(staging));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  // Whether the employee package carries the Xiaoyuan plugin: the Windows lane then has to
  // fetch its Pulsar SDK before staging. A name from the manifest, never a configuration value.
  const xiaoyuan = Array.isArray(manifest.packages) && manifest.packages.some((pkg) => pkg?.name === '@heluo/forge-plugin-xiaoyuan');
  return { releaseId: release.id, sourceAssetId: source.id, xiaoyuan };
}

export async function runCli({ argv = process.argv.slice(2), env = process.env, stdout = process.stdout, fetchImpl, apiBase } = {}) {
  const result = await stageReleaseEmployeePackage({ ...parseArguments(argv), token: env.GH_TOKEN, fetchImpl, apiBase });
  stdout.write(`${JSON.stringify(result)}\n`);
  return result;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((error) => {
    if (error instanceof StageError) process.stderr.write(`${error.code}: ${error.message}\n`);
    else if (error instanceof PluginAssetError) process.stderr.write(`${error.code}: could not read or verify the draft employee package\n`);
    else process.stderr.write('STAGING_FAILED: could not stage the employee package\n');
    process.exitCode = 1;
  });
}
