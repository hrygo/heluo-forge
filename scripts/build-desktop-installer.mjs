#!/usr/bin/env node
/**
 * Build the desktop shell installer (CORP-DSH-PLAN-026 §4.3-7).
 *
 * The app identity comes from the employee package's `branding/app-identity.json`
 * — the same five-field truth the release lane writes — never from this file:
 * the installation identifiers and localized display names come from that record.
 *
 * The staged resources go to two places (`scripts/lib/desktop-payload.mjs`): the
 * embedded runtime under `dsh/` into the app's archive as one file, everything
 * else beside the archive as it was staged. What the runtime hands to the
 * operating system is unpacked beside the archive, and `afterPack` checks the
 * archive against the staged tree before the build may continue.
 *
 * The staged resources have to be a real directory inside the app directory:
 * electron-builder counts the paths it matches from the app directory, and
 * refuses a file whose real location is outside the tree it packs. They are
 * therefore staged there (`services/forge-desktop/.staged/`, ignored by git).
 *
 * The Windows installer extracts its application package straight into the
 * installation directory, each file written once: electron-builder is started
 * with `scripts/lib/desktop-nsis-direct-extract.mjs` preloaded, which swaps
 * the stock extraction macro, and the build reads the receipt it writes before
 * it reports an installer. The 7-Zip filter of the package archive is pinned
 * to BCJ, the one the installer's own decoder reads.
 *
 *     [--app-dir <services/forge-desktop>] [--brand-dir <dir>] \
 *     [--target dir|mac|win|linux] [--arch x64|arm64|universal] [--config-only] [--json]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ASAR_UNPACK, payloadFilter, resourcesFilter, summarizeResources, treeFilter, unpackedTrees } from './lib/desktop-payload.mjs';
import { ARCHIVE_VERIFIED_PREFIX } from './lib/desktop-after-pack.mjs';
import { FOUNDATION_VERIFIER_SOURCE, TELEMETRY_SCHEMA_SOURCE } from './lib/desktop-archive.mjs';
import { readManifest, readProductIcons } from './derive-brand-icons.mjs';
import { readInstallerReceipt } from './lib/desktop-nsis-direct-extract.mjs';
import { CLIENT_SECRET_CIPHER, CLIENT_SECRET_ENCRYPTED_SCHEMA } from './init-enterprise-plugin.mjs';
import { CLIENT_SECRET_BINDING_PATH, CLIENT_SECRET_PATH } from '../services/forge-desktop/src/first-run.mjs';
import { isDeliverySecretEnvelope, listSecretsDelivery } from './init-enterprise-plugin.mjs';
import { ASSETS_DIR, CLI_MAINTENANCE_DIR } from '../services/forge-desktop/src/layout.mjs';

const WIN_ICON = 'app-icon.ico';
const MAC_ICON = 'app-icon.icns';
const LINUX_ICONS_DIR = 'linux-icons';
export const LINUX_ICON_SIZES = Object.freeze([16, 32, 48, 64, 128, 256, 512]);
/** What macOS asks of the person before the app records the screen; shown once, then remembered. */
export const MAC_SCREEN_USAGE_DESCRIPTION = '小原 Work 会在会议中共享屏幕或窗口时录制屏幕。只共享你在选择窗口中选中的那一块屏幕或窗口，你可以随时停止共享。';
const DEFAULT_BRAND_DIR = join('docs', 'assets', 'branding', 'cyber-long');
const DEFAULT_APP_DIR = join('services', 'forge-desktop');
const DEFAULT_AFTER_PACK = fileURLToPath(new URL('./lib/desktop-after-pack.mjs', import.meta.url));
const DEFAULT_DIRECT_EXTRACT = fileURLToPath(new URL('./lib/desktop-nsis-direct-extract.mjs', import.meta.url));
const CLI_UNINSTALL_INCLUDE = fileURLToPath(new URL('./lib/desktop-cli-uninstall.nsh', import.meta.url));
const LINUX_AFTER_INSTALL = fileURLToPath(new URL('./lib/desktop-linux-after-install.sh', import.meta.url));

const TARGET_ARCHES = Object.freeze({
  dir: ['arm64', 'x64', 'universal'],
  mac: ['arm64', 'x64', 'universal'],
  win: ['x64'],
  linux: ['x64', 'arm64'],
});

/** The platform each target is built for; `dir` stops at the unpacked application. */
const PLATFORM_OF_TARGET = Object.freeze({ dir: 'mac', mac: 'mac', win: 'win', linux: 'linux' });
const UNPACKED_TARGETS = new Set(['dir']);

/**
 * The platform arguments electron-builder is started with for one target.
 *
 * @param {string} target `dir`, `mac`, `win` or `linux`
 * @param {string} arch as `resolveTargetArch` returned it
 * @returns {string[]} the platform, `--dir` for the targets that stop at the unpacked application, then the architecture
 * @throws {InstallerBuildError} for a target that is none of these
 */
export function builderPlatformArguments(target, arch) {
  const platform = PLATFORM_OF_TARGET[target];
  if (platform === undefined) fail('BAD_ARGUMENT', '--target must be dir, mac, win or linux');
  return [`--${platform}`, ...(UNPACKED_TARGETS.has(target) ? ['--dir'] : []), `--${arch}`];
}

/**
 * The locales Electron keeps, each named the way the platform names its locale
 * file: Windows and Linux write `en-US.pak`, `zh-CN.pak`, `zh-TW.pak`; macOS
 * writes `en.lproj`, `zh_CN.lproj`, `zh_TW.lproj`. A system in any other locale
 * is served Electron's `en-US` resources. On macOS `desktop-after-pack.mjs`
 * removes unwanted `.lproj` directories inside `Electron Framework.framework`.
 */
const ELECTRON_LANGUAGES = ['en', 'en-US', 'zh-CN', 'zh-TW', 'zh_CN', 'zh_TW'];

export class InstallerBuildError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'InstallerBuildError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new InstallerBuildError(code, message);
};

/**
 * Resolve and validate `--arch` against `--target`. Each target has one default
 * architecture matching its primary build matrix entry and rejects unsupported
 * architectures before electron-builder runs.
 */
export function resolveTargetArch(target, arch) {
  const supported = TARGET_ARCHES[target];
  if (supported === undefined) fail('BAD_ARGUMENT', '--target must be dir, mac, win or linux');
  if (arch === undefined) return supported[0];
  if (!supported.includes(arch)) {
    fail('BAD_ARGUMENT', `--arch ${arch} is not supported for --target ${target} (allowed: ${supported.join(', ')})`);
  }
  return arch;
}

/**
 * The application version the installer carries, without the tag's leading `v`.
 *
 * The release lanes hand over the tag itself (`vX.Y.Z`). NSIS derives the
 * Windows numeric version from the application version and refuses a leading
 * `v` ("Invalid major number"), while the macOS `dir` target never looks — so
 * the tag form is accepted here and normalized once, for every target.
 */
export function normalizeVersion(version) {
  const match = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u.exec(version ?? '');
  if (match === null) fail('BAD_ARGUMENT', '--version must be v<semver> or <semver>, for example v1.2.3');
  return match[1];
}

export function parseArguments(argv) {
  const options = {
    identity: undefined,
    resources: undefined,
    version: undefined,
    output: undefined,
    appDir: undefined,
    brandDir: undefined,
    target: 'dir',
    arch: undefined,
    configOnly: false,
    json: false,
  };
  const valued = new Map([
    ['--identity', 'identity'],
    ['--resources', 'resources'],
    ['--version', 'version'],
    ['--output', 'output'],
    ['--app-dir', 'appDir'],
    ['--brand-dir', 'brandDir'],
    ['--target', 'target'],
    ['--arch', 'arch'],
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
    if (argument === '--config-only') {
      options.configOnly = true;
      continue;
    }
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    fail('BAD_ARGUMENT', `unknown argument ${argument}`);
  }
  options.arch = resolveTargetArch(options.target, options.arch);
  for (const key of ['identity', 'resources', 'version', 'output']) {
    if (typeof options[key] !== 'string' || options[key].trim() === '') fail('BAD_ARGUMENT', `missing required option for ${key}`);
  }
  return options;
}

export function readAppIdentity(path) {
  const identity = JSON.parse(readFileSync(resolve(path), 'utf8'));
  if (identity?.schema !== 'heluo-app-identity/1') fail('IDENTITY_INVALID', 'identity file is not schema heluo-app-identity/1');
  for (const field of ['appId', 'upgradeGuid', 'productName', 'executableName', 'displayName']) {
    if (typeof identity[field] !== 'string' || identity[field].trim() === '') fail('IDENTITY_INVALID', `identity field ${field} is missing`);
  }
  if (identity.displayNameEn !== undefined && (typeof identity.displayNameEn !== 'string' || identity.displayNameEn.trim() === '')) {
    fail('IDENTITY_INVALID', 'identity field displayNameEn must be a non-empty string when present');
  }
  return identity;
}

/**
 * The app directory and the staged resources, as where they really are, after
 * checking that the latter is inside the former.
 *
 * electron-builder matches its unpack patterns against a path it counts from
 * the app directory — by length, not by resolving — and refuses to pack a file
 * whose real location is outside the tree it was handed. A staged tree anywhere
 * else would be unpacked by a path that means nothing, differently on every
 * machine; one reached through a link would be refused. Both are refused here
 * first, with the reason.
 *
 * @param {{appDir: string, resourcesDir: string, real?: (path: string) => string}} input `real` is an injection point for the offline tests
 * @returns {{appDir: string, resourcesDir: string}}
 */
export function stagedInsideAppDir(appDir, resourcesDir, { real = realpathSync } = {}) {
  const realAppDir = real(resolve(appDir));
  const realResourcesDir = real(resolve(resourcesDir));
  if (realResourcesDir !== realAppDir && !realResourcesDir.startsWith(`${realAppDir}${sep}`)) {
    fail('RESOURCES_OUTSIDE_APP_DIR', `the staged resources must be a real directory inside the app directory: electron-builder counts the paths it matches from there, and packs only what really lies inside it. App directory ${realAppDir}; staged resources ${realResourcesDir}`);
  }
  return { appDir: realAppDir, resourcesDir: realResourcesDir };
}

/**
 * The electron-builder configuration derived from the identity truth. Kept
 * pure: the identity fields are literals of the identity, the paths are the
 * ones this tool was handed, and the rules are what `desktop-payload.mjs` owns
 * — what travels, what the archive holds and what lies unpacked beside it,
 * which locales ship, how the installer upgrades/preserves user data, and
 * which platform architecture is targeted.
 *
 * @param {{identity: object, version: string, resourcesDir: string, iconsDir: string, appDir: string, outputDir: string,
 *   target?: string, arch?: string, afterPackPath?: string, unpackedTrees?: readonly {from: string, to: string}[]}} input
 *   `unpackedTrees` are the whole-unpacked trees the staged resources hold (`unpackedTrees()` of the rules).
 */
export function builderConfig({ identity, version, resourcesDir, iconsDir, appDir, outputDir, target = 'dir', arch, afterPackPath = DEFAULT_AFTER_PACK, unpackedTrees: trees = [] }) {
  const resolvedArch = resolveTargetArch(target, arch);
  const macArch = target === 'mac' || target === 'dir' ? resolvedArch : 'arm64';
  const linuxArch = target === 'linux' ? resolvedArch : 'x64';
  const macTargets = target === 'mac' ? ['dmg'] : ['dir'];
  const windows = PLATFORM_OF_TARGET[target] === 'win';
  return {
    appId: identity.appId,
    productName: identity.productName,
    executableName: identity.executableName,
    artifactName: `${identity.executableName}-\${version}-\${arch}.\${ext}`,
    directories: { output: resolve(outputDir), buildResources: resolve(appDir) },
    // The shell's own code, then the staged `dsh/` tree: one archive. The trees
    // that are unpacked whole are file sets of their own, each passed to the
    // archive as the directory it is unpacked from.
    files: [
      'src/**/*',
      'package.json',
      'runtime-lock.json',
      // Read-only startup checks come from the current shell, not from the
      // employee delivery's installer, which may predate Foundation v1.
      { from: dirname(FOUNDATION_VERIFIER_SOURCE), to: 'src', filter: [basename(FOUNDATION_VERIFIER_SOURCE)] },
      { from: dirname(TELEMETRY_SCHEMA_SOURCE), to: 'src/telemetry', filter: [basename(TELEMETRY_SCHEMA_SOURCE)] },
      { from: resolve(resourcesDir), to: '.', filter: payloadFilter() },
      ...trees.map((tree) => ({ from: tree.from, to: tree.to, filter: treeFilter() })),
    ],
    // The shell supplies matching cleanup code even if employee assets are optional or older.
    extraResources: [
      { from: resolve(resourcesDir), to: '.', filter: resourcesFilter() },
      ...(windows ? [{
        from: dirname(CLI_UNINSTALL_INCLUDE),
        to: CLI_MAINTENANCE_DIR,
        filter: ['cli-registration.mjs', 'desktop-cli-unregister.mjs'],
      }] : []),
    ],
    asar: true,
    asarUnpack: [...ASAR_UNPACK],
    // Windows NSIS differential updates require non-solid `normal` compression.
    compression: windows ? 'normal' : 'maximum',
    afterPack: afterPackPath,
    extraMetadata: {
      version,
      // Clear APP_DESCRIPTION so NSIS desktop/start-menu shortcuts do not show a hover tooltip.
      description: '',
      heluoAppId: identity.appId,
      heluoDisplayName: identity.displayName,
      heluoDisplayNameEn: identity.displayNameEn ?? identity.displayName,
      heluoUpgradeGuid: identity.upgradeGuid,
    },
    electronLanguages: [...ELECTRON_LANGUAGES],
    win: { icon: join(iconsDir, WIN_ICON), target: [{ target: 'nsis', arch: ['x64'] }] },
    nsis: {
      ...(windows ? { include: CLI_UNINSTALL_INCLUDE } : {}),
      guid: identity.upgradeGuid,
      artifactName: `${identity.executableName}-\${version}-setup-\${arch}.\${ext}`,
      shortcutName: identity.displayName,
      uninstallDisplayName: `${identity.displayName} \${version}`,
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      perMachine: false,
      // Upgrades converge by uninstalling differing versions and reinstalling;
      // keeping user app data ensures profile markers, logs and local state
      // survive uninstall/reinstall and rollback.
      deleteAppDataOnUninstall: false,
      // Enable blockmap differential updates for Windows NSIS (requires non-solid `normal` compression).
      differentialPackage: true,
    },
    mac: {
      icon: join(iconsDir, MAC_ICON),
      target: macTargets.map((kind) => ({ target: kind, arch: [macArch] })),
      // Why the app may record the screen: the workspace sharing a screen or a window the person
      // chose in the shell's picker (`display-capture.mjs`). macOS shows it where the choice is made.
      extendInfo: { NSScreenUsageDescription: MAC_SCREEN_USAGE_DESCRIPTION },
    },
    // Emit update metadata for macOS feed checking (unsigned app still prompts user replacement).
    dmg: { writeUpdateInfo: true },
    linux: {
      icon: join(dirname(iconsDir), LINUX_ICONS_DIR),
      target: [{ target: 'deb', arch: [linuxArch] }],
      category: 'Development',
      desktop: {
        entry: {
          Name: identity.displayName,
          Icon: identity.executableName,
          StartupWMClass: identity.executableName,
        },
      },
      // UOS 20 / 4.19 kernels disable unprivileged userns and may block SUID chrome-sandbox.
      // Pin X11/Wayland WM_CLASS to StartupWMClass so docks associate running windows with the .desktop icon.
      executableArgs: ['--no-sandbox', `--class=${identity.executableName}`],
      maintainer: ['Heluo Forge <heluo-forge', 'corp.example>'].join('@'),
    },
    deb: {
      afterInstall: LINUX_AFTER_INSTALL,
    },
  };
}

/** Materialize the verified product icons at the paths read by electron-builder. */
function stageProductIcons(brandDir, outputDir) {
  const { byPath } = readManifest(brandDir);
  const { pngs, ico, icns } = readProductIcons(brandDir, byPath);
  const brandOutputDir = join(outputDir, 'brand-icons');
  const iconsDir = join(brandOutputDir, 'icons');
  const linuxIconsDir = join(brandOutputDir, LINUX_ICONS_DIR);
  mkdirSync(iconsDir, { recursive: true });
  mkdirSync(linuxIconsDir, { recursive: true });
  writeFileSync(join(iconsDir, WIN_ICON), ico);
  writeFileSync(join(iconsDir, MAC_ICON), icns);
  for (const size of LINUX_ICON_SIZES) {
    writeFileSync(join(linuxIconsDir, `${size}x${size}.png`), pngs.get(size));
  }
  return iconsDir;
}

/**
 * The CLI entry the `electron-builder` package declares for itself, or null
 * when it is not installed.
 *
 * pnpm exposes that CLI as one shim per shell (`.cmd` on Windows, an sh script
 * on POSIX); neither is a portable spawn target, so the build runs the declared
 * entry with the Node that runs this tool, on every platform.
 */
export function builderEntry(builderDir, exists = existsSync, read = readFileSync) {
  const manifestPath = join(builderDir, 'package.json');
  if (!exists(manifestPath)) return null;
  let manifest;
  try {
    manifest = JSON.parse(read(manifestPath, 'utf8'));
  } catch {
    return null;
  }
  const entry = typeof manifest?.bin === 'string' ? manifest.bin : manifest?.bin?.['electron-builder'];
  if (typeof entry !== 'string') return null;
  const cli = join(builderDir, entry);
  return exists(cli) ? cli : null;
}

/** Where the preload writes that it redirected the installer's extraction, for the build to read back. */
export function installerReceiptPath(outputDir) {
  return join(outputDir, 'installer-direct-extract.json');
}

/**
 * How electron-builder is started for one target. Only the Windows installer's
 * extraction is redirected: its process is started with the preload and told
 * where to write the receipt, and the 7-Zip filter of its package archive is
 * pinned to BCJ, which the installer's own decoder reads where the automatic
 * one may pick a filter it cannot (an ARM64 executable a dependency carries).
 * Every other target is started as it was.
 *
 * @param {string} target `dir`, `mac`, `win` or `linux`
 * @param {string} outputDir the build's output directory
 * @param {NodeJS.ProcessEnv} environment the environment to start from; not modified
 * @param {string} preload the module to preload, `scripts/lib/desktop-nsis-direct-extract.mjs`
 * @returns {{env: NodeJS.ProcessEnv, preload: string[]}} the environment and the arguments that go before electron-builder's entry;
 *   the preload is one of them as a `file:` URL, since `--import` takes a specifier and a Windows drive letter would read as its scheme
 */
export function builderLaunch(target, outputDir, environment = process.env, preload = DEFAULT_DIRECT_EXTRACT) {
  if (target !== 'win') return { env: environment, preload: [] };
  return {
    env: { ...environment, ELECTRON_BUILDER_7Z_FILTER: 'BCJ', HELUO_NSIS_DIRECT_EXTRACT: installerReceiptPath(outputDir) },
    preload: ['--import', pathToFileURL(preload).href],
  };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const identity = readAppIdentity(options.identity);
  if (!existsSync(resolve(options.resources))) fail('RESOURCES_MISSING', `staged resources not found: ${options.resources}`);
  const brandDir = resolve(options.brandDir ?? join(repoRoot, DEFAULT_BRAND_DIR));
  // Refused here, before anything is packed, when the staged tree is not where electron-builder can match it.
  const { appDir, resourcesDir } = stagedInsideAppDir(resolve(options.appDir ?? join(repoRoot, DEFAULT_APP_DIR)), options.resources);
  if (options.target === 'linux') {
    // A package with a secrets manifest (CORP-DSH-ARCH-009 §7.3) delivers every
    // secret as an encrypted file it lists; one file that is not an envelope, or
    // a manifest that cannot be verified, stops the build here.
    const delivery = listSecretsDelivery(join(resourcesDir, ASSETS_DIR));
    if (delivery !== null && delivery.entries === undefined) {
      fail('ASSETS_INVALID', `the staged employee assets carry a secrets manifest that cannot be verified (${delivery.reason})`);
    }
    if (delivery?.entries.some(({ path, bytes }) => path !== null && !isDeliverySecretEnvelope(bytes))) {
      fail('CLIENT_SECRET_EMBEDDED', 'stage encrypted employee assets for the Linux target before building a DEB');
    }
    const secretExists = lstatSync(join(resourcesDir, ASSETS_DIR, CLIENT_SECRET_PATH), { throwIfNoEntry: false }) !== undefined;
    const bindingPath = join(resourcesDir, ASSETS_DIR, CLIENT_SECRET_BINDING_PATH);
    const bindingExists = lstatSync(bindingPath, { throwIfNoEntry: false }) !== undefined;
    if (secretExists || bindingExists) {
      let encrypted = false;
      if (secretExists && bindingExists) {
        try {
          const binding = JSON.parse(readFileSync(bindingPath, 'utf8'));
          encrypted = binding?.schema === CLIENT_SECRET_ENCRYPTED_SCHEMA && binding?.cipher === CLIENT_SECRET_CIPHER;
        } catch {
          encrypted = false;
        }
      }
      if (!encrypted) fail('CLIENT_SECRET_EMBEDDED', 'stage encrypted employee assets for the Linux target before building a DEB');
    }
  }
  const outputDir = resolve(options.output);
  const version = normalizeVersion(options.version);
  const iconsDir = stageProductIcons(brandDir, outputDir);

  const config = builderConfig({
    identity,
    version,
    resourcesDir,
    iconsDir,
    appDir,
    outputDir,
    target: options.target,
    arch: options.arch,
    unpackedTrees: unpackedTrees(resourcesDir),
  });
  const configPath = join(outputDir, 'builder-config.json');
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

  const summary = {
    schema: 'heluo-desktop-installer/1',
    identity: { appId: identity.appId, productName: identity.productName, executableName: identity.executableName, guid: identity.upgradeGuid, displayName: identity.displayName },
    version,
    target: options.target,
    arch: options.arch,
    config: configPath,
    resources: summarizeResources(resourcesDir),
  };
  if (options.configOnly) {
    process.stdout.write(options.json ? `${JSON.stringify(summary, null, 2)}\n` : `config: ${configPath}\n`);
    return;
  }

  const builder = builderEntry(join(appDir, 'node_modules', 'electron-builder'));
  if (builder === null) fail('BUILDER_MISSING', `electron-builder not installed under ${appDir} (pnpm install first)`);
  const args = ['--config', configPath, ...builderPlatformArguments(options.target, options.arch)];
  const launch = builderLaunch(options.target, outputDir);
  // A receipt is only this run's: one a previous run left behind says nothing about the installer just built.
  if (options.target === 'win') rmSync(installerReceiptPath(outputDir), { force: true });
  const run = spawnSync(process.execPath, [...launch.preload, builder, ...args], { cwd: appDir, encoding: 'utf8', env: launch.env });
  if (run.error !== undefined || run.status !== 0) {
    const outcome = run.error === undefined ? `exited ${run.status}` : `could not start (${run.error.message})`;
    fail('BUILDER_FAILED', `electron-builder ${outcome}\n${(run.stdout ?? '').slice(-4000)}\n${(run.stderr ?? '').slice(-4000)}`);
  }
  // What afterPack found when it checked the archive, in the one line it logs for this tool to keep.
  const verified = new RegExp(`^.*${ARCHIVE_VERIFIED_PREFIX}(\\{[^\\n]*\\})`, 'mu').exec(run.stdout ?? '')?.[1];
  if (verified === undefined) fail('ARCHIVE_UNVERIFIED', 'electron-builder finished without the afterPack check of the packed runtime reporting');
  summary.archive = JSON.parse(verified);
  if (options.target === 'win') {
    const receipt = readInstallerReceipt(installerReceiptPath(outputDir));
    if (receipt === null) fail('INSTALLER_UNVERIFIED', "electron-builder finished without the preload reporting that it redirected the installer's extraction");
    summary.installer = receipt;
  }
  summary.builderLog = `${run.stdout ?? ''}`.trim().split('\n').slice(-3).join(' | ');
  process.stdout.write(options.json ? `${JSON.stringify(summary, null, 2)}\n` : `built: ${outputDir} (${options.target}/${options.arch})\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof InstallerBuildError ? error.code : 'FAILED'}: ${error.message}\n`);
    process.exitCode = 1;
  });
}
