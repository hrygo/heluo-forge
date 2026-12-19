/**
 * `electron-builder` afterPack hook. On every platform it checks the packed
 * runtime and bundled Coremail files against what was staged. It then removes
 * Electron's own licences and notices outside the archive. On macOS it prunes
 * unwanted `.lproj` locale directories inside `Electron Framework.framework`
 * and `Contents/Resources` and writes the localized application name.
 *
 * `electron-builder` 26 looks for `*.lproj` in `Contents/Resources`, while
 * Electron 44 stores them inside `Electron Framework.framework/Versions/A/Resources`.
 * Because `writeMacDisplayName` and `pruneMacLocales` modify the `.app` bundle
 * after Electron's prebuilt signature was sealed, macOS builds without a
 * Developer ID certificate then re-seal the bundle with an ad-hoc signature
 * (`codesign --force --deep --sign -`) and verify it.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

import { ArchiveError, verifyRuntimeArchive } from './desktop-archive.mjs';
import { DSH_DIR } from './desktop-payload.mjs';
import { isLicenceDocument } from './licence-documents.mjs';
import { PULSAR_SDK_FILES } from './pulsar-sdk.mjs';
import { APP_ARCHIVE_PARTS, ASSETS_DIR, OFFICE_ENGINE_DIR, OFFICE_ENGINE_MANIFEST_PARTS, PRIMARY_RUNTIME_DIR, PULSAR_SDK_DIR, TRAY_ICON_PARTS } from '../../services/forge-desktop/src/layout.mjs';
import { runPackagingGateCheck } from '../../services/forge-desktop/scripts/check-packaging-gates.mjs';

export const KEEP_MAC_LPROJ = Object.freeze(['Base.lproj', 'en.lproj', 'zh_CN.lproj', 'zh_TW.lproj']);
const KEEP_SET = new Set(KEEP_MAC_LPROJ);
const MAC_DISPLAY_LOCALES = ['en.lproj', 'zh_CN.lproj', 'zh_TW.lproj'];
/** What is handed over as its manifest describes it and is not the licence rule's, by its directory under the resources. */
const HANDED_OVER = Object.freeze([ASSETS_DIR, PULSAR_SDK_DIR, TRAY_ICON_PARTS[0]]);
const COREMAIL_PARTS = [ASSETS_DIR, 'components', 'coremail'];
const VERIFIED_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
/** How many of the licence documents still packed are named. */
const SHOWN = 5;

function treeStats(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    files += 1;
    bytes += statSync(join(entry.parentPath, entry.name)).size;
  }
  return { files, bytes };
}

/**
 * Remove unwanted `.lproj` locale directories inside a packaged `.app` bundle.
 *
 * @param {string} appBundlePath
 */
export function pruneMacLocales(appBundlePath) {
  const roots = [
    join(appBundlePath, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Resources'),
    join(appBundlePath, 'Contents', 'Resources'),
  ];
  const summary = { removedDirs: 0, removedFiles: 0, removedBytes: 0, kept: [] };
  for (const dir of roots) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.endsWith('.lproj')) continue;
      if (KEEP_SET.has(entry.name)) {
        summary.kept.push(entry.name);
        continue;
      }
      const target = join(dir, entry.name);
      const stats = treeStats(target);
      rmSync(target, { recursive: true, force: true });
      summary.removedDirs += 1;
      summary.removedFiles += stats.files;
      summary.removedBytes += stats.bytes;
    }
  }
  summary.kept.sort();
  return summary;
}

function plistString(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function writeMacDisplayName(contents, productFilename, displayName, displayNameEn = displayName) {
  if ([displayName, displayNameEn].some((name) => typeof name !== 'string' || !name.trim())) {
    throw new ArchiveError('MAC_DISPLAY_NAME_INVALID', 'the macOS build has no employee display name');
  }
  // Finder uses the localized name only when the base display name matches
  // the bundle's file name. AppInfo supplies the actual sanitized file name.
  // electron-builder and its universal merger write this plist as XML.
  const basePath = join(contents, 'Info.plist');
  const base = readFileSync(basePath, 'utf8');
  const displayKey = /(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/gu;
  if ([...base.matchAll(displayKey)].length !== 1) {
    throw new ArchiveError('MAC_DISPLAY_NAME_INVALID', 'expected one CFBundleDisplayName string in the macOS application Info.plist');
  }
  const updated = base.replace(displayKey, (_match, before, after) => `${before}${plistString(productFilename)}${after}`);
  for (const locale of MAC_DISPLAY_LOCALES) {
    const name = plistString(locale === 'en.lproj' ? displayNameEn : displayName);
    const localized = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key><string>${name}</string>
  <key>CFBundleName</key><string>${name}</string>
</dict>
</plist>
`;
    const directory = join(contents, 'Resources', locale);
    mkdirSync(directory, { recursive: true });
    const path = join(directory, 'InfoPlist.strings');
    // Both architecture builds and the merged universal bundle run this hook.
    if (existsSync(path) && readFileSync(path, 'utf8') === localized) continue;
    writeFileSync(path, localized, { flag: 'wx' });
  }
  if (base !== updated) writeFileSync(basePath, updated);
}

/**
 * Where the packed app keeps its resources, and where they were staged: the
 * `extraResources` file set names their directory.
 *
 * electron-builder normalises the configuration before the hook sees it: a file
 * set destined for the resources root has no `to` left. Exactly one such entry
 * says where the resources were staged; more than one would not say which.
 *
 * @param {Parameters<typeof verifyPackedRuntime>[0]} context
 * @returns {{resourcesDir: string, resources: string}}
 * @throws {ArchiveError} when the packager configuration does not say in one place where the resources were staged
 */
function packedResources(context) {
  const atRoot = context?.packager?.config?.extraResources?.filter((entry) => entry?.to === undefined || entry.to === '.' || entry.to === './') ?? [];
  const resourcesDir = atRoot.length === 1 ? atRoot[0].from : undefined;
  const platform = context?.electronPlatformName;
  const product = context?.packager?.appInfo?.productFilename;
  if (typeof resourcesDir !== 'string' || resourcesDir === '' || typeof platform !== 'string' || typeof context?.appOutDir !== 'string') {
    throw new ArchiveError('ARCHIVE_UNVERIFIED', 'the packed runtime was not checked: the packager configuration does not say, in one place, where the resources were staged');
  }
  // Where the platform keeps an Electron app's resources: inside the bundle on macOS, beside the executable elsewhere.
  const resources = platform === 'darwin' ? join(context.appOutDir, `${product}.app`, 'Contents', 'Resources') : join(context.appOutDir, 'resources');
  return { resourcesDir, resources };
}

/**
 * The packed runtime, checked against the staged resources electron-builder was
 * configured with.
 *
 * @param {Parameters<typeof verifyPackedRuntime>[0]} context
 * @returns {{files: number, packed: number, unpacked: number, links: number, bytes: number, archiveBytes: number}}
 * @throws {ArchiveError} when the archive cannot be read, cannot be compared, or is not the staged tree
 */
export function verifyPackedRuntime(context) {
  const { resourcesDir, resources } = packedResources(context);
  // The native SDK travels outside app.asar. A successful archive check alone
  // cannot tell whether electron-builder filtered out its node_modules.
  if (existsSync(join(resourcesDir, PULSAR_SDK_DIR))) {
    const client = join(PULSAR_SDK_DIR, 'node_modules', 'pulsar-client');
    for (const file of PULSAR_SDK_FILES) {
      const source = join(resourcesDir, client, file);
      const copy = join(resources, client, file);
      if (!existsSync(source) || !existsSync(copy) || !readFileSync(source).equals(readFileSync(copy))) {
        throw new ArchiveError('PULSAR_SDK_INVALID', `packaged Pulsar SDK missing or changed: ${file}`);
      }
    }
  }
  const stagedOfficeManifest = join(resourcesDir, ...OFFICE_ENGINE_MANIFEST_PARTS);
  if (existsSync(stagedOfficeManifest)) {
    const packedOfficeManifest = join(resources, ...OFFICE_ENGINE_MANIFEST_PARTS);
    const stagedManifestBytes = readFileSync(stagedOfficeManifest);
    if (!existsSync(packedOfficeManifest) || !stagedManifestBytes.equals(readFileSync(packedOfficeManifest))) {
      throw new ArchiveError('OFFICE_ENGINE_INVALID', 'packaged Office engine manifest missing or changed');
    }
    let manifest;
    try {
      manifest = JSON.parse(stagedManifestBytes.toString('utf8'));
    } catch {
      throw new ArchiveError('OFFICE_ENGINE_INVALID', 'staged Office engine manifest is not valid JSON');
    }
    if (typeof manifest?.archive !== 'string' || manifest.archive === '' || manifest.archive.includes('/') || manifest.archive.includes('\\') || typeof manifest?.sha256 !== 'string') {
      throw new ArchiveError('OFFICE_ENGINE_INVALID', 'staged Office engine manifest is missing archive or sha256');
    }
    const stagedArchive = join(resourcesDir, OFFICE_ENGINE_DIR, manifest.archive);
    const packedArchive = join(resources, OFFICE_ENGINE_DIR, manifest.archive);
    if (!existsSync(stagedArchive) || !existsSync(packedArchive)) {
      throw new ArchiveError('OFFICE_ENGINE_INVALID', `packaged Office engine archive missing: ${manifest.archive}`);
    }
    const packedArchiveBytes = readFileSync(packedArchive);
    if (!readFileSync(stagedArchive).equals(packedArchiveBytes)) {
      throw new ArchiveError('OFFICE_ENGINE_INVALID', `packaged Office engine archive changed: ${manifest.archive}`);
    }
    const actualSha256 = createHash('sha256').update(packedArchiveBytes).digest('hex');
    if (actualSha256 !== manifest.sha256) {
      throw new ArchiveError('OFFICE_ENGINE_INVALID', `packaged Office engine archive digest mismatch: ${manifest.archive}`);
    }
  }
  return verifyRuntimeArchive({ archivePath: join(resources, ...APP_ARCHIVE_PARTS), resourcesDir, requireFoundationShell: true });
}

async function componentFiles(resources, boundary = resources) {
  const resourcePath = relative(boundary, resources);
  const resourceParts = resourcePath === '' ? [] : resourcePath.split(sep);
  if (isAbsolute(resourcePath) || resourceParts[0] === '..') throw new Error('resources outside the app');
  let root = boundary;
  for (const part of ['', ...resourceParts]) {
    root = join(root, part);
    if (!(await lstat(root)).isDirectory()) throw new Error('invalid resource directory');
  }
  for (const part of COREMAIL_PARTS) {
    root = join(root, part);
    const entry = await lstat(root).catch((error) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (entry === undefined) return null;
    if (!entry.isDirectory()) throw new Error('invalid component directory');
  }
  const files = new Map();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) throw new Error('invalid component file');
    const path = join(entry.parentPath, entry.name);
    files.set(relative(root, path).split(sep).join('/'), path);
  }
  if (!files.has('manifest.json')) throw new Error('missing component manifest');
  return files;
}

async function fingerprint(path) {
  const entry = await lstat(path, { bigint: true });
  if (!entry.isFile()) throw new Error('invalid component file');
  const handle = await open(path, VERIFIED_READ);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino || opened.size !== entry.size) {
      throw new Error('changed component file');
    }
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      bytes += chunk.length;
      if (BigInt(bytes) > entry.size) throw new Error('changed component file');
      hash.update(chunk);
    }
    if (BigInt(bytes) !== entry.size) throw new Error('changed component file');
    return { bytes, sha256: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}

/** Compare the one external component directory as copied into Desktop resources. */
export async function verifyPackedCoremail(resourcesDir, resources, appOutDir = resources) {
  try {
    const [staged, packed] = await Promise.all([componentFiles(resourcesDir), componentFiles(resources, appOutDir)]);
    if (staged === null && packed === null) return null;
    if (staged === null || packed === null || staged.size !== packed.size) throw new Error('different component files');
    let bytes = 0;
    for (const [name, stagePath] of staged) {
      const packedPath = packed.get(name);
      if (packedPath === undefined) throw new Error('missing packed file');
      const [before, after] = await Promise.all([fingerprint(stagePath), fingerprint(packedPath)]);
      if (before.bytes !== after.bytes || before.sha256 !== after.sha256) throw new Error('different component bytes');
      bytes += after.bytes;
    }
    return { files: packed.size, bytes };
  } catch {
    throw new ArchiveError('COREMAIL_PAYLOAD_MISMATCH', 'packed Coremail files could not be matched to their staged bytes');
  }
}

/**
 * No licence or notice document outside the archive.
 *
 * The staged trees must hold none: one still there says the staging and the
 * rule disagree, and the build stops instead of shipping it. Electron's own —
 * beside the executable on Windows and Linux — are removed and counted. The
 * brand, the employee package and the Pulsar SDK (including its licence files)
 * are handed over as their manifests describe them, and are not looked at.
 *
 * @param {string} appOutDir the packed app
 * @param {string} resources where its resources were packed
 * @returns {{removed: number, bytes: number}} Electron's licence documents removed
 * @throws {ArchiveError} `LICENCES_PACKED` when a licence or notice document is still in one of the staged trees
 */
export function removeLicencesOutsideArchive(appOutDir, resources) {
  const staged = [DSH_DIR, PRIMARY_RUNTIME_DIR].map((tree) => join(resources, tree) + sep);
  const handedOver = HANDED_OVER.map((name) => join(resources, name));
  const packed = [];
  const own = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (handedOver.includes(path)) continue;
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      // Under the resources a licence named by its directory counts too; anywhere else it is Electron's own, by its name.
      const name = path.startsWith(`${resources}${sep}`) ? relative(resources, path).split(sep).join('/') : entry.name;
      if (!isLicenceDocument(name)) continue;
      (staged.some((tree) => path.startsWith(tree)) ? packed : own).push({ path, name });
    }
  };
  walk(appOutDir);
  // Refused, not repaired: one still in a staged tree says the staging and the rule disagree, and nothing is removed.
  if (packed.length > 0) {
    throw new ArchiveError('LICENCES_PACKED', `${packed.length} licence or notice documents are still in the staged trees: ${packed.slice(0, SHOWN).map(({ name }) => name).join(', ')}`);
  }
  let bytes = 0;
  for (const { path } of own) {
    bytes += statSync(path).size;
    rmSync(path);
  }
  return { removed: own.length, bytes };
}

/**
 * Re-seal a macOS `.app` bundle with an ad-hoc signature after `afterPack`
 * edits `Info.plist` and `.lproj` directories, when no Developer ID identity
 * is configured. Fails loud if `codesign` signing or strict verification fails.
 *
 * @param {string} appBundlePath
 * @param {{exec?: typeof spawnSync, platform?: string, env?: NodeJS.ProcessEnv, macIdentity?: string | null}} [options]
 * @returns {{signed: true, verified: true} | {signed: false, reason: 'non-darwin-host' | 'developer-id-configured' | 'no-macos-executable'}}
 */
export function adHocSignMacApp(
  appBundlePath,
  { exec = spawnSync, platform = process.platform, env = process.env, macIdentity } = {},
) {
  if (platform !== 'darwin') return { signed: false, reason: 'non-darwin-host' };
  const hasIdentity = typeof macIdentity === 'string' && macIdentity.trim() !== '';
  const hasCscLink = typeof env?.CSC_LINK === 'string' && env.CSC_LINK.trim() !== '';
  if (hasIdentity || hasCscLink) return { signed: false, reason: 'developer-id-configured' };
  if (!existsSync(join(appBundlePath, 'Contents', 'MacOS'))) {
    return { signed: false, reason: 'no-macos-executable' };
  }

  const runCodesign = (args, phase) => {
    const result = exec('codesign', args, { encoding: 'utf8' });
    if (result?.error || result?.status !== 0) {
      const detail = result?.error?.message || result?.stderr?.trim() || result?.stdout?.trim() || `exit status ${result?.status ?? 'unknown'}`;
      throw new ArchiveError('MAC_ADHOC_SIGN_FAILED', `macOS ad-hoc codesign ${phase} failed for ${appBundlePath}: ${detail}`);
    }
  };

  runCodesign(['--force', '--deep', '--sign', '-', appBundlePath], 'signing');
  runCodesign(['--verify', '--deep', '--strict', appBundlePath], 'verification');
  return { signed: true, verified: true };
}

/**
 * `electron-builder` `afterPack` entrypoint.
 *
 * @param {Parameters<typeof verifyPackedRuntime>[0]} context
 */
/** What the build log keeps of the check: one line, found again by `build-desktop-installer.mjs`. */
export const ARCHIVE_VERIFIED_PREFIX = 'heluo-archive-verified ';
/** What the build log keeps of the licence documents removed outside the archive. */
export const LICENCES_REMOVED_PREFIX = 'heluo-licences-removed ';
/** What the build log keeps of the macOS ad-hoc signature step. */
export const MAC_ADHOC_SIGNED_PREFIX = 'heluo-mac-adhoc-signed ';

export async function afterPack(context) {
  const archive = verifyPackedRuntime(context);
  const { resourcesDir, resources } = packedResources(context);
  const coremail = await verifyPackedCoremail(resourcesDir, resources, context.appOutDir);
  let gate;
  try {
    gate = runPackagingGateCheck({ mode: 'fusion', unpackedDir: context.appOutDir });
  } catch (error) {
    throw new ArchiveError('PACKAGING_GATE_FAILED', `fusion packaging gate failed: ${error?.message ?? error}`);
  }
  if (!gate.ok) {
    const targets = gate.violations.slice(0, SHOWN).map(({ target }) => target).join(', ');
    throw new ArchiveError('PACKAGING_GATE_FAILED', `fusion packaging gate found ${gate.violations.length} forbidden Playwright/Chromium entries: ${targets}`);
  }
  console.log(`${ARCHIVE_VERIFIED_PREFIX}${JSON.stringify(archive)}`);
  const licences = removeLicencesOutsideArchive(context.appOutDir, resources);
  console.log(`${LICENCES_REMOVED_PREFIX}${JSON.stringify(licences)}`);
  const summary = { archive, licences, ...(coremail === null ? {} : { coremail }) };
  if (context.electronPlatformName !== 'darwin') return summary;
  const product = context?.packager?.appInfo?.productFilename;
  if (typeof product !== 'string' || product === '') return summary;
  const appBundle = join(context.appOutDir, `${product}.app`);
  // The bundle is the packager's to create: absent, there is nothing to prune.
  if (!existsSync(appBundle)) return summary;
  const { heluoDisplayName, heluoDisplayNameEn } = context.packager.config.extraMetadata ?? {};
  writeMacDisplayName(join(appBundle, 'Contents'), product, heluoDisplayName, heluoDisplayNameEn);
  const locales = pruneMacLocales(appBundle);
  const adHocSign = adHocSignMacApp(appBundle, { macIdentity: context?.packager?.config?.mac?.identity });
  console.log(`${MAC_ADHOC_SIGNED_PREFIX}${JSON.stringify(adHocSign)}`);
  return { ...summary, ...locales, adHocSign };
}

export default afterPack;
