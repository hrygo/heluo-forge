/**
 * `electron-builder` afterPack hook. On every platform it checks the packed
 * runtime against what was staged, so a build whose archive is not the staged
 * tree fails here; then it makes sure no licence or notice document is left
 * outside the archive, removing Electron's own; on macOS it then prunes
 * unwanted `.lproj` locale directories inside `Electron Framework.framework`
 * and `Contents/Resources`.
 *
 * `electron-builder` 26 looks for `*.lproj` in `Contents/Resources`, while
 * Electron 44 stores them inside `Electron Framework.framework/Versions/A/Resources`.
 */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { ArchiveError, verifyRuntimeArchive } from './desktop-archive.mjs';
import { DSH_DIR } from './desktop-payload.mjs';
import { isLicenceDocument } from './licence-documents.mjs';
import { APP_ARCHIVE_PARTS, ASSETS_DIR, PRIMARY_RUNTIME_DIR, TRAY_ICON_PARTS } from '../../services/forge-desktop/src/layout.mjs';

export const KEEP_MAC_LPROJ = Object.freeze(['Base.lproj', 'en.lproj', 'zh_CN.lproj', 'zh_TW.lproj']);
const KEEP_SET = new Set(KEEP_MAC_LPROJ);
/** What is handed over as its manifest describes it and is not the licence rule's, by its directory under the resources. */
const HANDED_OVER = Object.freeze([ASSETS_DIR, TRAY_ICON_PARTS[0]]);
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
  return verifyRuntimeArchive({ archivePath: join(resources, ...APP_ARCHIVE_PARTS), resourcesDir });
}

/**
 * No licence or notice document outside the archive.
 *
 * The staged trees must hold none: one still there says the staging and the
 * rule disagree, and the build stops instead of shipping it. Electron's own —
 * beside the executable on Windows and Linux — are removed and counted. The
 * brand and the employee package are handed over as their manifests describe
 * them, and are not looked at.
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
 * `electron-builder` `afterPack` entrypoint.
 *
 * @param {Parameters<typeof verifyPackedRuntime>[0]} context
 */
/** What the build log keeps of the check: one line, found again by `build-desktop-installer.mjs`. */
export const ARCHIVE_VERIFIED_PREFIX = 'heluo-archive-verified ';
/** What the build log keeps of the licence documents removed outside the archive. */
export const LICENCES_REMOVED_PREFIX = 'heluo-licences-removed ';

export async function afterPack(context) {
  const archive = verifyPackedRuntime(context);
  console.log(`${ARCHIVE_VERIFIED_PREFIX}${JSON.stringify(archive)}`);
  const licences = removeLicencesOutsideArchive(context.appOutDir, packedResources(context).resources);
  console.log(`${LICENCES_REMOVED_PREFIX}${JSON.stringify(licences)}`);
  if (context.electronPlatformName !== 'darwin') return { archive, licences };
  const product = context?.packager?.appInfo?.productFilename;
  if (typeof product !== 'string' || product === '') return { archive, licences };
  const appBundle = join(context.appOutDir, `${product}.app`);
  // The bundle is the packager's to create: absent, there is nothing to prune.
  if (!existsSync(appBundle)) return { archive, licences };
  return { archive, licences, ...pruneMacLocales(appBundle) };
}

export default afterPack;
