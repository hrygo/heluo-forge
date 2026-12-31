#!/usr/bin/env node
/**
 * Stage the packaged shell's resource payload (CORP-DSH-PLAN-026 §4.3-2).
 *
 * One output directory, filled exactly the way `services/forge-desktop/src/
 * layout.mjs` describes it, so a packaged app finds what `main.mjs` expects:
 *
 *   <output>/resources/dsh/node_modules/@deepseek-ai/dsh/...   locked artifact, unpacked verbatim
 *   <output>/resources/brand/tray.png                           manifest-verified tray icon
 *   Same directory, with the @2x suffix                         macOS Retina tray icon
 *   <output>/resources/brand/xiaoyuan.png                       256px normal status-page mascot
 *   <output>/resources/brand/xiaoyuan-failed.png                256px failed status-page mascot
 *   <output>/resources/brand/status.html                        local status/setup page
 *   <output>/resources/brand/update.html                        local update notice
 *   <output>/resources/brand/display-picker.html                 local screen picker
 *   <output>/resources/enterprise-assets/                       optional employee package
 *   <output>/resources/profile-template/                        optional, with --profile-template: the
 *                                                                profile a first run puts in place
 *
 * The pnpm every package operation runs is the one of the primary runtime:
 * `stage-primary-runtime.mjs` unpacks it from the same `runtime-lock.json` row
 * into `<output>/resources/primary-runtime/`, so this script stages no pnpm of
 * its own and the app ships one copy, not two.
 *
 * Fail-closed rules:
 *   - the dsh tarball must match `runtime-lock.json` by bytes and SHA-256;
 *   - the dsh dependency closure is deduplicated and checked for identity/lock
 *     agreement when pinned;
 *   - the closure keeps one Office engine, the one the kit declares for the
 *     target (WASM where it declares none); a declared engine missing from the
 *     closure is refused, and what a conversion never reads of the engine kept
 *     is left out, with a file naming where its source is published;
 *   - licence and notice documents are not staged, wherever in the closure
 *     they lie;
 *   - tray icons must match their expected sizes and the brand manifest ledger;
 *   - all four release targets retain the employee package's optional Xiaoyuan
 *     plugin and require the matching, digest- and architecture-checked Pulsar
 *     SDK in its slimmed single-entry layout within the recorded entry/byte budget;
 *   - when the employee package carries enterprise CLI launchers, staging keeps
 *     only the launcher for the desktop target, removes the foreign targets,
 *     updates the staged manifest and SHA256SUMS, and re-verifies fail-closed;
 *   - the staged layout is re-checked against layout.mjs and swapped into place
 *     atomically only after every gate passes.
 *
 * 用法：
 *   node scripts/stage-desktop-payload.mjs --output <dir> --dsh-tgz <path.tgz> \
 *     [--target <mac-arm64|mac-x64|win-x64|linux-x64|linux-arm64>] [--brand-dir <dir>] \
 *     [--employee-assets <dir>] [--pulsar-sdk <dir>] [--lock <runtime-lock.json>] \
 *     [--max-dsh-bytes <n>] [--max-dsh-files <n>] [--profile-template] [--json]
 *
 * `--profile-template` runs the employee package's installer once against the
 * staged runtime in a throwaway home and keeps what it installed as
 * `resources/profile-template/`, the profile a first run puts in place
 * (`scripts/build-profile-template.mjs`). It needs an employee package
 * (`--employee-assets`) and a target the machine can run.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ArchiveError, readBundleEntries } from './lib/bundle-archive.mjs';
import { execNpm } from './lib/bundle-rules.mjs';
import { carriesXiaoyuan } from './lib/desktop-update-feed.mjs';
import { verifyPulsarSdk } from './lib/pulsar-sdk.mjs';
import { cliLauncherTarget } from './lib/cli-launcher-architecture.mjs';
import { pruneLicenceDocuments } from './lib/licence-documents.mjs';
import { stableJson } from './lib/release-support.mjs';
import { ENTERPRISE_CONFIG_FILE, composeEnterpriseConfig, readEnterpriseConfig } from './lib/enterprise-config-file.mjs';
import { IAM_SECRET_PLUGIN, SECRETS_DELIVERY_FILE, SECRETS_DIRECTORY, listSecretsDelivery, readPrivateRelease } from './init-enterprise-plugin.mjs';
import { CLIENT_SECRET_BINDING_PATH, CLIENT_SECRET_PATH, MANIFEST_FILE, SUMS_FILE, employeePackageHasCli, inspectEmployeePackage } from '../services/forge-desktop/src/first-run.mjs';
import { ASSETS_DIR, DSH_ENTRY_PARTS, DISPLAY_PICKER_PAGE_PARTS, LINUX_APP_ICON_PARTS, OFFICE_ENGINE_DIR, OFFICE_ENGINE_MANIFEST_PARTS, PULSAR_SDK_DIR, STATUS_MARK_FAILED_PARTS, STATUS_MARK_PARTS, STATUS_PAGE_PARTS, THIRD_PARTY_SOURCES_PARTS, TRAY_ICON_2X_PARTS, TRAY_ICON_PARTS, UPDATE_PAGE_PARTS, WIN_APP_ICON_PARTS } from '../services/forge-desktop/src/layout.mjs';
import { OFFICE_ENGINE_SCHEMA, packOfficeEngineArchive } from '../services/forge-desktop/src/office-engine.mjs';
import { ICO_SIZES, buildIco, pngSize, readManifest, verifyAsset } from './derive-brand-icons.mjs';

const DEFAULT_BRAND_DIR = join('docs', 'assets', 'branding', 'cyber-long');
const DEFAULT_LOCK = join('services', 'forge-desktop', 'runtime-lock.json');
const DSH_PACKAGE_NAME = '@deepseek-ai/dsh';
const FIRST_PARTY_SCOPE = DSH_PACKAGE_NAME.split('/')[0];
/** The Office kit, by its directory under the first-party scope, and how every engine package it lists as an optional dependency is named. */
const OFFICE_KIT_DIR = 'libreoffice-kit';
const OFFICE_ENGINE_PREFIX = 'libreoffice-kit-';
const OFFICE_WASM_ENGINE = 'libreoffice-kit-wasm';
const TOP_PACKAGES_LIMIT = 20;
const XIAOYUAN_PACKAGE = '@heluo/forge-plugin-xiaoyuan';
const XIAOYUAN_NAMESPACE = 'xiaoyuan';
/** Where the employee build puts the Xiaoyuan plugin; a delivered secret's file is a plain name under `secrets/`. */
const XIAOYUAN_TARBALL = /^xiaoyuan-plugin\/[^/]+\.tgz$/u;
const DELIVERED_SECRET_FILE = /^[a-z0-9][a-z0-9.-]*\.txt$/u;

const PREBUILD_RULES = Object.freeze({
  'mac-arm64': { os: 'darwin', arches: new Set(['arm64', 'x64+arm64', 'arm64+x64', 'universal']) },
  'mac-x64': { os: 'darwin', arches: new Set(['x64', 'x64+arm64', 'arm64+x64', 'universal']) },
  'win-x64': { os: 'win32', arches: new Set(['x64']) },
  'linux-x64': { os: 'linux', arches: new Set(['x64', 'x64-glibc', 'x64-musl']) },
  'linux-arm64': { os: 'linux', arches: new Set(['arm64', 'arm64-glibc', 'arm64-musl']) },
});
const FOREIGN_PREBUILD_DIR = /^(win32|darwin|linux|freebsd|openbsd|sunos|aix|android)-([a-z0-9_+.-]+)$/u;

export function defaultStagingTarget(platform = process.platform, arch = process.arch) {
  const os = platform === 'win32' ? 'win' : platform === 'darwin' ? 'mac' : platform === 'linux' ? 'linux' : null;
  if (os === null) return undefined;
  const candidate = `${os}-${arch}`;
  return Object.hasOwn(PREBUILD_RULES, candidate) ? candidate : undefined;
}

export class StageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StageError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new StageError(code, message);
};

function rewriteAssetSums(path, replacements) {
  const lines = readFileSync(path, 'utf8').trimEnd().split('\n').flatMap((line) => {
    const file = line.slice(66);
    if (!replacements.has(file)) return [line];
    const content = replacements.get(file);
    return content === null ? [] : [`${sha256Hex(content)}  ${file}`];
  });
  writeFileSync(path, `${lines.join('\n')}\n`);
}

function stageLinuxEmployeeAssets(source, destination) {
  const original = inspectEmployeePackage(source);
  if (!original.ok) fail('ASSETS_INVALID', original.problems.join('; '));
  let release;
  try {
    release = readPrivateRelease(original.pluginDirectory);
  } catch (error) {
    // An unverifiable secrets manifest is refused there first, with what is wrong with it.
    if (error?.code === 'SECRETS_DELIVERY_INVALID') {
      fail('ASSETS_INVALID', `cannot verify the employee package's secrets manifest (${error.reason ?? 'invalid'})`);
    }
    fail('ASSETS_INVALID', `cannot verify employee release metadata (${error?.code ?? 'UNKNOWN'})`);
  }
  const embedded = original.manifest.clientSecretEmbedded;
  // The package's secrets manifest lists every secret it delivers
  // (CORP-DSH-ARCH-009 §7.3); a package built before it carries the IAM client
  // secret's two files beside the tarball instead. Which one this is decides
  // what "agrees" means; the staged copy is shipped as it is either way when
  // every secret file is encrypted.
  const delivery = listSecretsDelivery(source);
  const iamFile = delivery === null ? basename(CLIENT_SECRET_PATH)
    : delivery.entries.find(({ plugin }) => plugin === IAM_SECRET_PLUGIN)?.file;
  const iamFiles = [CLIENT_SECRET_PATH, CLIENT_SECRET_BINDING_PATH];
  if (embedded !== (release.secret !== null)
    || (original.manifest.secretEmbedded ?? embedded) !== (release.secret !== null || release.credentials.length > 0)
    || (embedded && (original.secretDeliveryDigest === null || release.secret.binding.file !== iamFile))
    || (!embedded && iamFiles.some((file) => lstatSync(join(source, file), { throwIfNoEntry: false }) !== undefined))) {
    fail('ASSETS_INVALID', 'employee manifest and secret delivery do not agree');
  }
  if (!embedded || release.secret?.encrypted === true) {
    cpSync(source, destination, { recursive: true });
    return original;
  }

  // Legacy plaintext (heluo-client-secret/1) cannot be both read and removed by
  // an ordinary Linux account from a root-protected DEB. Strip plaintext IAM
  // delivery files; encrypted heluo-client-secret/2 deliveries are retained above.
  const omitted = new Set([...iamFiles, 'INSTALL.md']);
  cpSync(source, destination, {
    recursive: true,
    filter: (path) => !omitted.has(relative(source, path).split(sep).join('/')),
  });
  const sidecarFile = relative(source, release.metadataPath).split(sep).join('/');
  const sidecar = release.metadata;
  sidecar.config.clientSecretEmbedded = false;
  sidecar.config.secretEmbedded = sidecar.config.embeddedSecrets?.includes('nacos.password') === true;
  const sidecarText = stableJson(sidecar);
  const manifestText = stableJson({ ...original.manifest, clientSecretEmbedded: false });
  writeFileSync(join(destination, sidecarFile), sidecarText);
  writeFileSync(join(destination, MANIFEST_FILE), manifestText);
  const innerSumsFile = 'enterprise-plugin/SHA256SUMS';
  const innerSums = join(destination, innerSumsFile);
  rewriteAssetSums(innerSums, new Map([[basename(sidecarFile), sidecarText]]));
  rewriteAssetSums(join(destination, SUMS_FILE), new Map([
    ...Array.from(omitted, (file) => [file, null]),
    [sidecarFile, sidecarText],
    [MANIFEST_FILE, manifestText],
    [innerSumsFile, readFileSync(innerSums)],
  ]));
  const inspected = inspectEmployeePackage(destination);
  if (!inspected.ok) fail('ASSETS_INVALID', inspected.problems.join('; '));
  return inspected;
}

/** The legacy mac-x64 staging target has no release lane or locked Pulsar SDK. */
function dropXiaoyuanPlugin(destination) {
  const manifestPath = join(destination, MANIFEST_FILE);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const plugin = (Array.isArray(manifest.packages) ? manifest.packages : []).find(({ name }) => name === XIAOYUAN_PACKAGE);
  if (plugin === undefined) return false;
  // Removed and rewritten files by package path; null takes the file's line out of the digest list.
  const changed = new Map();
  const remove = (file) => {
    rmSync(join(destination, file), { force: true });
    changed.set(file, null);
  };
  // `rmdirSync` refuses a directory that is not empty: one that holds something else stays.
  const removeDirectoryIfEmpty = (directory) => {
    try {
      rmdirSync(directory);
    } catch (error) {
      if (error?.code !== 'ENOTEMPTY' && error?.code !== 'ENOENT') throw error;
    }
  };

  if (XIAOYUAN_TARBALL.test(plugin.file ?? '')) {
    remove(plugin.file);
    removeDirectoryIfEmpty(join(destination, dirname(plugin.file)));
  }

  const deliveryFile = `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`;
  const deliveryPath = join(destination, deliveryFile);
  if (lstatSync(deliveryPath, { throwIfNoEntry: false })?.isFile() === true) {
    const delivery = JSON.parse(readFileSync(deliveryPath, 'utf8'));
    const entries = Array.isArray(delivery?.secrets) ? delivery.secrets : [];
    const kept = entries.filter((entry) => entry?.namespace !== XIAOYUAN_NAMESPACE);
    for (const entry of entries) {
      if (entry?.namespace === XIAOYUAN_NAMESPACE && DELIVERED_SECRET_FILE.test(entry.file ?? '')) {
        remove(`${SECRETS_DIRECTORY}/${entry.file}`);
      }
    }
    if (kept.length === 0) {
      remove(deliveryFile);
      removeDirectoryIfEmpty(join(destination, SECRETS_DIRECTORY));
    } else if (kept.length !== entries.length) {
      const body = stableJson({ ...delivery, secrets: kept });
      writeFileSync(deliveryPath, body);
      changed.set(deliveryFile, body);
    }
  }

  const config = readEnterpriseConfig(destination);
  if (config.status === 'ok' && Object.hasOwn(config.value.config, XIAOYUAN_NAMESPACE)) {
    const namespaces = Object.fromEntries(Object.entries(config.value.config).filter(([name]) => name !== XIAOYUAN_NAMESPACE));
    const body = composeEnterpriseConfig({ config: namespaces, install: config.value.install });
    writeFileSync(join(destination, ENTERPRISE_CONFIG_FILE), body);
    changed.set(ENTERPRISE_CONFIG_FILE, body);
  }

  // The package's flags speak for the whole package: no secret of the plugin's is delivered any more.
  const delivered = Array.isArray(manifest.deliveredSecrets)
    ? manifest.deliveredSecrets.filter((name) => !String(name).startsWith(`${XIAOYUAN_NAMESPACE}.`))
    : undefined;
  const body = stableJson({
    ...manifest,
    packages: manifest.packages.filter((pkg) => pkg !== plugin),
    ...(Array.isArray(manifest.configKeys) ? { configKeys: manifest.configKeys.filter((key) => key !== XIAOYUAN_NAMESPACE) } : {}),
    ...(delivered === undefined ? {} : { deliveredSecrets: delivered, secretEmbedded: delivered.length > 0 }),
  });
  writeFileSync(manifestPath, body);
  changed.set(MANIFEST_FILE, body);
  rewriteAssetSums(join(destination, SUMS_FILE), changed);
  const inspected = inspectEmployeePackage(destination);
  if (!inspected.ok) fail('ASSETS_INVALID', `without the Xiaoyuan plugin: ${inspected.problems.join('; ')}`);
  return true;
}

/**
 * Keep only the current desktop target's enterprise CLI launcher in the staged
 * employee package, removing foreign-target binaries and their empty target
 * directories, then rewriting the staged manifest and SHA256SUMS and
 * re-verifying fail-closed.
 */
function pruneForeignCliBinaries(destination, cliTarget) {
  const manifestPath = join(destination, MANIFEST_FILE);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const binaries = Array.isArray(manifest?.cli?.binaries) ? manifest.cli.binaries : [];
  const kept = binaries.filter(({ target }) => target === cliTarget);
  if (kept.length !== 1) fail('ASSETS_INVALID', 'employee assets carry no CLI launcher for the desktop target');
  const foreign = binaries.filter(({ target }) => target !== cliTarget);
  if (foreign.length === 0) return { kept: cliTarget, removed: [] };

  const changed = new Map();
  const removed = [];
  for (const { target, file } of foreign) {
    const path = join(destination, file);
    const bytes = statSync(path).size;
    rmSync(path, { force: true });
    try {
      rmdirSync(dirname(path));
    } catch (error) {
      if (error?.code !== 'ENOTEMPTY' && error?.code !== 'ENOENT') throw error;
    }
    changed.set(file, null);
    removed.push({ target, file, bytes });
  }

  const body = stableJson({ ...manifest, cli: { ...manifest.cli, binaries: kept } });
  writeFileSync(manifestPath, body);
  changed.set(MANIFEST_FILE, body);
  rewriteAssetSums(join(destination, SUMS_FILE), changed);
  const inspected = inspectEmployeePackage(destination);
  if (!inspected.ok) fail('ASSETS_INVALID', `after pruning foreign CLI launchers: ${inspected.problems.join('; ')}`);
  return { kept: cliTarget, removed };
}

function parsePositiveInt(raw, flag) {
  if (!/^\d+$/u.test(String(raw))) fail('BAD_ARGUMENT', `${flag} must be a positive integer`);
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) fail('BAD_ARGUMENT', `${flag} must be a positive integer`);
  return parsed;
}

export function parseArguments(argv) {
  const options = {
    output: undefined,
    dshTgz: undefined,
    target: undefined,
    brandDir: undefined,
    employeeAssets: undefined,
    lock: undefined,
    maxDshBytes: undefined,
    maxDshFiles: undefined,
    profileTemplate: false,
    json: false,
  };
  const valued = new Map([
    ['--output', 'output'],
    ['--dsh-tgz', 'dshTgz'],
    ['--target', 'target'],
    ['--brand-dir', 'brandDir'],
    ['--employee-assets', 'employeeAssets'],
    ['--pulsar-sdk', 'pulsarSdk'],
    ['--lock', 'lock'],
    ['--max-dsh-bytes', 'maxDshBytes'],
    ['--max-dsh-files', 'maxDshFiles'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (valued.has(argument)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${argument} requires a value`);
      const field = valued.get(argument);
      if (field === 'maxDshBytes' || field === 'maxDshFiles') {
        options[field] = parsePositiveInt(value, argument);
      } else {
        options[field] = value;
      }
      index += 1;
      continue;
    }
    if (argument === '--profile-template') {
      options.profileTemplate = true;
      continue;
    }
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    fail('BAD_ARGUMENT', `unknown argument ${argument}`);
  }
  if (options.target !== undefined && !Object.hasOwn(PREBUILD_RULES, options.target)) {
    fail('BAD_ARGUMENT', `--target must be one of ${Object.keys(PREBUILD_RULES).join(', ')}`);
  }
  for (const flag of ['--output', '--dsh-tgz']) {
    if (typeof options[valued.get(flag)] !== 'string' || options[valued.get(flag)].trim() === '') fail('BAD_ARGUMENT', `${flag} is required`);
  }
  return options;
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function readPackageManifest(pkgDir) {
  try {
    const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    if (typeof manifest?.name === 'string' && typeof manifest?.version === 'string') return manifest;
  } catch {
    // Missing or unreadable manifest: not an identifiable package directory.
  }
  return null;
}

/**
 * List every package installed inside a `node_modules` tree, together with its
 * parent `node_modules` chain so hoisting and deduplication preserve Node's
 * upward lookup order.
 */
function collectInstalledPackages(rootNodeModules) {
  const entries = [];
  const walk = (nmDir, ancestors) => {
    if (!existsSync(nmDir)) return;
    for (const dirent of readdirSync(nmDir, { withFileTypes: true })) {
      if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue;
      if (dirent.name.startsWith('@')) {
        const scopeDir = join(nmDir, dirent.name);
        for (const scoped of readdirSync(scopeDir, { withFileTypes: true })) {
          if (!scoped.isDirectory() || scoped.name.startsWith('.')) continue;
          const pkgDir = join(scopeDir, scoped.name);
          const pkg = readPackageManifest(pkgDir);
          if (pkg !== null) entries.push({ dir: pkgDir, name: pkg.name, version: pkg.version, ancestors });
          walk(join(pkgDir, 'node_modules'), [nmDir, ...ancestors]);
        }
        continue;
      }
      const pkgDir = join(nmDir, dirent.name);
      const pkg = readPackageManifest(pkgDir);
      if (pkg !== null) entries.push({ dir: pkgDir, name: pkg.name, version: pkg.version, ancestors });
      walk(join(pkgDir, 'node_modules'), [nmDir, ...ancestors]);
    }
  };
  walk(rootNodeModules, []);
  return entries;
}

function hasSubPackages(nodeModulesDir) {
  if (!existsSync(nodeModulesDir)) return false;
  for (const dirent of readdirSync(nodeModulesDir, { withFileTypes: true })) {
    if (dirent.name === '.bin') continue;
    if (dirent.isDirectory()) return true;
  }
  return false;
}

function pruneEmptyModulesTree(pkgDir, parentNm, root) {
  const scopeDir = dirname(pkgDir);
  if (scopeDir !== parentNm && existsSync(scopeDir) && readdirSync(scopeDir).length === 0) {
    rmSync(scopeDir, { recursive: true, force: true });
  }
  if (parentNm !== root && !hasSubPackages(parentNm)) {
    rmSync(parentNm, { recursive: true, force: true });
  }
}

/**
 * Deduplicate identical transitive packages in `dsh/node_modules`:
 *   1. If a nested package has no root copy at `rootNodeModules` and no closer
 *      ancestor shadows it, hoist its first leaf copy to `rootNodeModules`.
 *   2. Remove any leaf nested copy whose nearest shadowing ancestor in Node's
 *      upward `node_modules` resolution carries the exact same `name@version`.
 *   3. Keep one copy of a leaf package that several packages of the first-party
 *      scope nest at the same version (`shareScopeDependencies`).
 *
 * `@deepseek-ai/dsh` at the root stays verbatim and is never moved or pruned.
 *
 * @param {string} rootNodeModules the closure's `node_modules`
 * @returns {{removedPackages: number, hoistedPackages: number, sharedDependencies: Array<{name: string, version: string, copies: number}>}}
 *   `sharedDependencies` names what the third step kept one copy of
 */
export function dedupeDshClosure(rootNodeModules) {
  const root = resolve(rootNodeModules);
  if (!existsSync(root)) return { removedPackages: 0, hoistedPackages: 0, sharedDependencies: [] };
  let removedPackages = 0;
  let hoistedPackages = 0;

  // Pass 1: hoist the most common nested leaf version when missing from root.
  const all = collectInstalledPackages(root);
  const counts = new Map();
  for (const item of all) {
    const key = `${item.name}@${item.version}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const hoistCandidates = all
    .filter((item) => item.ancestors.length > 0 && item.name !== DSH_PACKAGE_NAME)
    .sort((a, b) => (counts.get(`${b.name}@${b.version}`) ?? 0) - (counts.get(`${a.name}@${a.version}`) ?? 0));

  for (const item of hoistCandidates) {
    if (!existsSync(item.dir)) continue;
    const nestedNm = join(item.dir, 'node_modules');
    if (hasSubPackages(nestedNm)) continue;
    const rootTarget = join(root, ...item.name.split('/'));
    if (existsSync(rootTarget)) continue;
    const shadowed = item.ancestors.some((nm) => existsSync(join(nm, ...item.name.split('/'), 'package.json')));
    if (shadowed) continue;
    mkdirSync(dirname(rootTarget), { recursive: true });
    if (existsSync(nestedNm)) rmSync(nestedNm, { recursive: true, force: true });
    renameSync(item.dir, rootTarget);
    pruneEmptyModulesTree(item.dir, item.ancestors[0], root);
    hoistedPackages += 1;
  }

  // Pass 2: bottom-up prune leaf nested copies matched by their nearest ancestor.
  const nested = collectInstalledPackages(root)
    .filter((item) => item.ancestors.length > 0 && item.name !== DSH_PACKAGE_NAME)
    .sort((a, b) => b.ancestors.length - a.ancestors.length);

  for (const item of nested) {
    if (!existsSync(item.dir)) continue;
    const nestedNm = join(item.dir, 'node_modules');
    if (hasSubPackages(nestedNm)) continue;
    let nearest = null;
    for (const nm of item.ancestors) {
      const candidate = readPackageManifest(join(nm, ...item.name.split('/')));
      if (candidate !== null) {
        nearest = candidate;
        break;
      }
    }
    if (nearest === null || nearest.name !== item.name || nearest.version !== item.version) continue;
    rmSync(item.dir, { recursive: true, force: true });
    pruneEmptyModulesTree(item.dir, item.ancestors[0], root);
    removedPackages += 1;
  }

  // Pass 3: one copy of what the packages of the first-party scope each nest at the same version.
  const sharedDependencies = shareScopeDependencies(root);

  return { removedPackages, hoistedPackages, sharedDependencies };
}

/**
 * One copy, at the first-party scope's own `node_modules`, of a leaf package
 * that several packages of the scope nest at the same version.
 *
 * npm hoists one version of a package to the root and nests, under every
 * dependent that cannot use it, the version that dependent declares. A package
 * declaring an exact version carries its own copy as soon as the root holds
 * another one: with dozens of such packages, dozens of identical copies, each
 * a module of its own where the runtime loads it. Nothing changes for a
 * dependent when one of them moves up to `<root>/@deepseek-ai/node_modules/
 * <name>`: every package of the scope resolves that before the root, and each
 * of these resolved its own copy before.
 *
 * It is done only when every package under the scope that declares the
 * dependency declares exactly that version — a range satisfied by the root's
 * copy today would resolve the shared copy tomorrow — and when the dependency
 * declares none of its own: by its manifest such a package resolves nothing
 * from beside where it lies, so its new place cannot change what it loads,
 * where one that declares dependencies resolves them beside whichever copy of
 * itself is loaded. The manifest is all that is checked: a package that loads
 * what it does not declare (a sibling nested beside it, say) is not caught.
 *
 * @param {string} root the closure's `node_modules`
 * @returns {Array<{name: string, version: string, copies: number}>} what was shared, by name
 */
function shareScopeDependencies(root) {
  const scope = join(root, FIRST_PARTY_SCOPE);
  if (!existsSync(scope)) return [];
  // Every spec that any package under the scope declares, by dependency name. A manifest that cannot be read
  // is one whose declarations are unknown: nothing is shared then.
  const declared = new Map();
  const read = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!read(path)) return false;
      } else if (entry.isFile() && entry.name === 'package.json') {
        let manifest;
        try {
          manifest = JSON.parse(readFileSync(path, 'utf8'));
        } catch {
          return false;
        }
        for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
          for (const [name, spec] of Object.entries(manifest?.[section] ?? {})) {
            const specs = declared.get(name) ?? new Set();
            specs.add(spec);
            declared.set(name, specs);
          }
        }
      }
    }
    return true;
  };
  if (!read(scope)) return [];
  // A leaf package nested by a package of the scope itself, `<scope>/<package>/node_modules/<name>`, that
  // declares no dependency of its own and has no package below it: nothing it loads depends on where it lies.
  const groups = new Map();
  for (const item of collectInstalledPackages(root)) {
    if (item.ancestors.length !== 1 || item.name === DSH_PACKAGE_NAME) continue;
    const owner = resolve(item.dir, ...Array(item.name.startsWith('@') ? 3 : 2).fill('..'));
    if (dirname(owner) !== scope || hasSubPackages(join(item.dir, 'node_modules')) || declaresDependencies(item.dir)) continue;
    const group = groups.get(`${item.name}@${item.version}`) ?? [];
    group.push({ dir: item.dir, ownerModules: join(owner, 'node_modules') });
    groups.set(`${item.name}@${item.version}`, group);
  }
  const shared = [];
  for (const [key, group] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    if (group.length < 2) continue;
    const at = key.lastIndexOf('@');
    const name = key.slice(0, at);
    const version = key.slice(at + 1);
    const specs = declared.get(name);
    if (specs === undefined || specs.size !== 1 || !specs.has(version)) continue;
    const target = join(scope, 'node_modules', ...name.split('/'));
    if (existsSync(target)) continue;
    mkdirSync(dirname(target), { recursive: true });
    const [kept, ...others] = group;
    renameSync(kept.dir, target);
    for (const item of others) rmSync(item.dir, { recursive: true, force: true });
    // The `node_modules` a copy left behind goes when nothing else lies in it.
    for (const item of group) {
      if (existsSync(item.ownerModules) && readdirSync(item.ownerModules).length === 0) rmSync(item.ownerModules, { recursive: true, force: true });
    }
    shared.push({ name, version, copies: group.length });
  }
  return shared;
}

/**
 * Leave the closure one Office engine: the native one the kit declares for the
 * target, or the WASM one where it declares none — the rule upstream packs by.
 *
 * The kit lists every engine as an optional dependency, and the WASM one names
 * no platform, so npm installs it beside the native one on every target: a
 * second engine in the archive that nothing reads there. A kit that declares
 * an engine for the target and has none in the closure is refused: the app
 * could not convert a document.
 *
 * @param {string} rootNodeModules the closure's `node_modules`
 * @param {string} [target] the staging target; nothing is decided without one
 * @returns {{engine: string, removed: string[]}|null} the engine kept and the engine packages removed; null without a target or without the kit
 */
export function pruneRedundantOfficeEngine(rootNodeModules, target = defaultStagingTarget()) {
  const rule = target === undefined ? undefined : PREBUILD_RULES[target];
  const root = resolve(rootNodeModules);
  if (rule === undefined || !existsSync(root)) return null;
  const scope = join(root, FIRST_PARTY_SCOPE);
  const kitManifest = join(scope, OFFICE_KIT_DIR, 'package.json');
  let kit = null;
  try {
    kit = JSON.parse(readFileSync(kitManifest, 'utf8'));
  } catch {
    // No kit, or one whose manifest cannot be read: it declares nothing this rule can rely on.
  }
  if (kit === null || typeof kit !== 'object') return null;
  const native = `${OFFICE_ENGINE_PREFIX}${rule.os}-${target.split('-')[1]}`;
  // The current Office kit names Linux engines by libc. npm installs the glibc variant for DEB targets.
  const candidates = rule.os === 'linux' ? [`${native}-glibc`, native] : [native];
  const engine = candidates.find((name) => Object.hasOwn(kit.optionalDependencies ?? {}, `${FIRST_PARTY_SCOPE}/${name}`)) ?? OFFICE_WASM_ENGINE;
  const engines = existsSync(scope) ? readdirSync(scope).filter((name) => name.startsWith(OFFICE_ENGINE_PREFIX)) : [];
  if (!engines.includes(engine)) fail('STAGE_LAYOUT_INVALID', `${FIRST_PARTY_SCOPE}/${OFFICE_KIT_DIR} declares ${engine} for ${target}, and the closure carries none`);
  const removed = engines.filter((name) => name !== engine);
  for (const name of removed) rmSync(join(scope, name), { recursive: true, force: true });
  return { engine, removed: removed.sort() };
}

/** Native engines, as the kit names them; the WASM engine is laid out its own way and is not this rule's. */
const NATIVE_ENGINE = /^libreoffice-kit-(?:darwin|win32|linux)-[^/]+$/u;
/**
 * Under `program/share` of an engine that carries that directory — the
 * Windows one does, the macOS bundle does not: what the interface reads and a
 * conversion never does — menu and toolbar definitions, the setup wizard,
 * themes, palettes, the iOS theme definitions, the classification policies,
 * the Glade and label templates, and the number-to-text functions of Calc.
 * What shapes a converted document is
 * left alone, under the same directory: the Word compatibility fingerprints,
 * the registry, the language tags, the filters, the DTDs, the fonts.
 */
const OFFICE_SHARE_PRUNED = Object.freeze(['config/soffice.cfg', 'config/wizard', 'toolbarmode', 'palette', 'themes', 'theme_definitions/ios', 'classification', 'glade', 'labels']);

/** Whether `path` is a directory and nothing else. */
function isDirectory(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/**
 * Leave out of the Office engine the closure keeps what a conversion never
 * reads: the sources the kit publishes beside the binaries, and the interface's
 * own data under `program/share` where the engine has that directory.
 *
 * Fail-closed. `sources` has to be a directory of the engine, and a listed
 * directory under `program/share` a directory of any engine that has
 * `program/share` at all: one that is missing says the kit was laid out
 * another way, and nothing is removed. An engine laid out without
 * `program/share` — the macOS bundle — has only its sources removed. Where the
 * sources went is written into the package (`officeEngineSourceNotice`).
 *
 * @param {string} rootNodeModules the closure's `node_modules`
 * @param {string} [target] the staging target; nothing is decided without one
 * @returns {{engine: string, version: string|null, removed: Array<{path: string, files: number, bytes: number}>}|null}
 *   what was removed, by path under the engine; null without a target, without exactly one native engine
 * @throws {StageError} `STAGE_LAYOUT_INVALID` when the engine is not laid out as the lists describe
 */
export function pruneOfficeEngineData(rootNodeModules, target = defaultStagingTarget()) {
  const rule = target === undefined ? undefined : PREBUILD_RULES[target];
  const root = resolve(rootNodeModules);
  if (rule === undefined || !existsSync(root)) return null;
  const scope = join(root, FIRST_PARTY_SCOPE);
  if (!isDirectory(scope)) return null;
  const engines = readdirSync(scope).filter((name) => NATIVE_ENGINE.test(name)).sort();
  // None is left — the target converts with the WASM engine, or there is no kit — or more than one, which says the
  // redundant engines were not pruned first. Either way nothing is decided here.
  if (engines.length !== 1) return null;
  const engine = engines[0];
  const directory = join(scope, engine);
  const sources = join(directory, 'sources');
  if (!isDirectory(sources)) {
    fail('STAGE_LAYOUT_INVALID', `${FIRST_PARTY_SCOPE}/${engine} carries no sources/ directory: the kit was laid out another way, and what a conversion never reads is no longer known`);
  }
  const share = join(directory, 'program', 'share');
  const hasShare = isDirectory(share);
  if (existsSync(share) && !hasShare) {
    fail('STAGE_LAYOUT_INVALID', `${FIRST_PARTY_SCOPE}/${engine} carries a program/share that is not a directory`);
  }
  const listed = OFFICE_SHARE_PRUNED.map((path) => ({ path: `program/share/${path}`, directory: join(share, ...path.split('/')) }));
  if (hasShare) {
    const unfit = listed.find(({ directory: path }) => !isDirectory(path));
    if (unfit !== undefined) {
      fail('STAGE_LAYOUT_INVALID', `${FIRST_PARTY_SCOPE}/${engine} carries no ${unfit.path} directory: the kit was laid out another way, and what a conversion never reads is no longer known`);
    }
  }
  const removed = [{ path: 'sources', ...measurePackageTree(sources) }, ...(hasShare ? listed.map(({ path, directory: at }) => ({ path, ...measurePackageTree(at) })) : [])];
  rmSync(sources, { recursive: true, force: true });
  if (hasShare) {
    for (const { directory: at } of listed) rmSync(at, { recursive: true, force: true });
  }
  return { engine, version: readPackageManifest(directory)?.version ?? null, removed };
}

/**
 * What the package says of the Office engine's source, for whoever has to
 * obtain it: the engine is published with it, and the package names the package.
 *
 * @param {{engine: string, version: string|null}} engine what the closure keeps
 * @returns {string} the text of `THIRD-PARTY-SOURCES.txt`
 */
/**
 * Pack the Windows Office engine into one compressed archive under
 * `resources/office-engine/` and remove the unpacked directory from
 * `dsh/node_modules/@deepseek-ai/`, so NSIS installs and upgrades write two
 * files instead of hundreds and defer extracting `dsoffice.exe` until first
 * Office use.
 *
 * Non-Windows targets keep the unpacked engine beside `app.asar` and return null.
 *
 * @param {string} rootNodeModules the closure's `node_modules`
 * @param {string} resourcesDir the staged `resources/` directory
 * @param {string} [target] the staging target
 * @param {{format?: 'tar+zstd'|'tar+gzip', compressionLevel?: number}} [options]
 * @returns {object|null} the written manifest record, or null when not applicable
 */
export function bundleOfficeEngineArchive(rootNodeModules, resourcesDir, target = defaultStagingTarget(), options = {}) {
  if (target !== 'win-x64') return null;
  const root = resolve(rootNodeModules);
  const engine = 'libreoffice-kit-win32-x64';
  const packageName = `${FIRST_PARTY_SCOPE}/${engine}`;
  const engineDir = join(root, FIRST_PARTY_SCOPE, engine);
  if (!isDirectory(engineDir)) return null;

  const pkg = readPackageManifest(engineDir);
  if (pkg === null || pkg.name !== packageName) {
    fail('STAGE_LAYOUT_INVALID', `${packageName} is missing a valid package.json before archiving`);
  }
  if (!existsSync(join(engineDir, 'prebuilds.json'))) {
    fail('STAGE_LAYOUT_INVALID', `${packageName} is missing prebuilds.json before archiving`);
  }

  const format = options.format ?? 'tar+zstd';
  const extension = format === 'tar+gzip' ? 'tar.gz' : 'tar.zst';
  const archive = `${engine}.${extension}`;
  const archivePath = join(resourcesDir, OFFICE_ENGINE_DIR, archive);
  const packed = packOfficeEngineArchive(engineDir, archivePath, { format, compressionLevel: options.compressionLevel });
  const manifest = {
    schema: OFFICE_ENGINE_SCHEMA,
    engine,
    packageName,
    version: pkg.version,
    format: packed.format,
    archive,
    sha256: packed.sha256,
    compressedBytes: packed.compressedBytes,
    unpackedBytes: packed.unpackedBytes,
    fileCount: packed.fileCount,
  };
  writeFileSync(join(resourcesDir, ...OFFICE_ENGINE_MANIFEST_PARTS), `${JSON.stringify(manifest, null, 2)}
`);
  rmSync(engineDir, { recursive: true, force: true });
  return manifest;
}

export function officeEngineSourceNotice({ engine, version }) {
  return [
    'Source code of the Office engine',
    '',
    `@deepseek-ai/${engine}${version === null ? '' : `@${version}`}`,
    '',
    'The engine is LibreOffice with the changes its publisher made for it. Its source,',
    'those changes included, is published in the npm package of this name and version',
    'under sources/ (core-changes.patch, engine/, packages/, scripts/). This package',
    'leaves that directory out and names the package instead.',
    '',
  ].join('\n');
}

/**
 * Whether a package declares dependencies of its own, which it resolves from
 * where it lies. A manifest that cannot be read counts as declaring them: a
 * package whose declarations are unknown is not one to move.
 */
function declaresDependencies(pkgDir) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  } catch {
    return true;
  }
  return ['dependencies', 'peerDependencies', 'optionalDependencies'].some((section) => {
    const declared = manifest?.[section];
    return declared !== null && typeof declared === 'object' && Object.keys(declared).length > 0;
  });
}

/** Count regular files and bytes inside a directory tree (skipping any nested `node_modules`). */
function measurePackageTree(dir, { skipNodeModules = false } = {}) {
  let files = 0;
  let bytes = 0;
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (skipNodeModules && entry.name === 'node_modules') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        files += 1;
        bytes += statSync(full).size;
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return { files, bytes };
}

/**
 * Prune foreign-platform subdirectories under `<pkg>/prebuilds/` inside
 * `dsh/node_modules`, leaving `@deepseek-ai/dsh` verbatim and keeping any
 * universal or matching-target prebuild directory.
 */
export function pruneForeignPrebuilds(rootNodeModules, target = defaultStagingTarget()) {
  const result = { removedDirs: 0, removedFiles: 0, removedBytes: 0 };
  if (target === undefined || !Object.hasOwn(PREBUILD_RULES, target)) return result;
  const rule = PREBUILD_RULES[target];
  const root = resolve(rootNodeModules);
  if (!existsSync(root)) return result;
  for (const item of collectInstalledPackages(root)) {
    if (item.name === DSH_PACKAGE_NAME && item.ancestors.length === 0) continue;
    const prebuildsDir = join(item.dir, 'prebuilds');
    if (!existsSync(prebuildsDir)) continue;
    for (const dirent of readdirSync(prebuildsDir, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const match = FOREIGN_PREBUILD_DIR.exec(dirent.name);
      if (match === null) continue;
      const [, os, arch] = match;
      if (os === rule.os && rule.arches.has(arch)) continue;
      const foreignDir = join(prebuildsDir, dirent.name);
      const stats = measurePackageTree(foreignDir);
      rmSync(foreignDir, { recursive: true, force: true });
      result.removedDirs += 1;
      result.removedFiles += stats.files;
      result.removedBytes += stats.bytes;
    }
  }
  return result;
}

/**
 * Deterministic inventory, Top-20 heaviest packages, and size summary of `dsh/node_modules`.
 */
export function inspectDshClosure(rootNodeModules) {
  const root = resolve(rootNodeModules);
  const installed = collectInstalledPackages(root);
  const packages = installed
    .map((item) => ({
      path: relative(root, item.dir).split(sep).join('/'),
      name: item.name,
      version: item.version,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  const topPackages = installed
    .map((item) => ({
      path: relative(root, item.dir).split(sep).join('/'),
      name: item.name,
      version: item.version,
      ...measurePackageTree(item.dir, { skipNodeModules: true }),
    }))
    .sort((a, b) => (b.bytes !== a.bytes ? b.bytes - a.bytes : a.path.localeCompare(b.path)))
    .slice(0, TOP_PACKAGES_LIMIT);

  const unique = new Set(packages.map((pkg) => `${pkg.name}@${pkg.version}`));
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    files += 1;
    bytes += statSync(join(entry.parentPath, entry.name)).size;
  }
  const canonical = packages.map((pkg) => `${pkg.path}\t${pkg.name}@${pkg.version}\n`).join('');
  return {
    packages,
    uniquePackages: unique.size,
    duplicates: packages.length - unique.size,
    files,
    bytes,
    digest: sha256Hex(Buffer.from(canonical, 'utf8')),
    topPackages,
  };
}

function verifyDshIdentity(rootNodeModules, expectedVersion) {
  const pkg = readPackageManifest(join(rootNodeModules, ...DSH_PACKAGE_NAME.split('/')));
  if (pkg === null || pkg.name !== DSH_PACKAGE_NAME || pkg.version !== expectedVersion) {
    fail(
      'STAGE_DSH_IDENTITY_MISMATCH',
      `staged dsh is ${pkg?.name}@${pkg?.version}, the lock names ${DSH_PACKAGE_NAME}@${expectedVersion}`,
    );
  }
}

function verifyLinuxStartupBinding(rootNodeModules, target) {
  const dshDir = join(rootNodeModules, ...DSH_PACKAGE_NAME.split('/'));
  const bootName = '@deepseek-ai/dsh-app-boot';
  if (readPackageManifest(dshDir)?.dependencies?.[bootName] === undefined) return;

  const loaderName = 'node-addon-require-builtin';
  const platform = `${target}-gnu`;
  const bindingName = `${loaderName}-${platform}`;
  try {
    // Follow the installed bootstrap chain without loading target code on the build host.
    const modules = realpathSync(rootNodeModules);
    const boot = createRequire(join(dshDir, 'package.json')).resolve(bootName);
    const loader = createRequire(boot).resolve(loaderName);
    const binding = createRequire(loader).resolve(bindingName);
    if ([boot, loader, binding].every((entry) => realpathSync(entry).startsWith(modules + sep))) {
      const bindingDir = dirname(realpathSync(binding));
      const manifest = JSON.parse(readFileSync(join(bindingDir, 'prebuilds.json'), 'utf8'));
      if (manifest.platform === platform && Array.isArray(manifest.binaries) && manifest.binaries.length > 0
          && manifest.binaries.every((binary) => {
            if (typeof binary?.path !== 'string' || !binary.path.endsWith('.node')) return false;
            const path = realpathSync(resolve(bindingDir, binary.path));
            return path.startsWith(bindingDir + sep) && cliLauncherTarget(readFileSync(path)) === target;
          })) return;
    }
  } catch {
    // Missing, unreadable or invalid entries fail staging with the same target-specific error.
  }
  fail('STAGE_DSH_NATIVE_BINDING_INVALID', `staged DSH requires a usable ${bindingName} prebuild for ${target}`);
}

function verifyDshClosureLock(closure, lock) {
  const closureLock = lock?.dshClosure;
  if (closureLock === undefined || closureLock === null) return;
  const platformKey = `${process.platform}-${process.arch}`;
  const target = typeof closureLock.digest === 'string' ? closureLock : closureLock[platformKey];
  if (target === undefined) return;
  if (closure.digest !== target.digest) {
    fail('STAGE_CLOSURE_MISMATCH', `dsh closure digest ${closure.digest} does not match lock ${target.digest}`);
  }
  if (Number.isSafeInteger(target.packages) && closure.packages.length !== target.packages) {
    fail('STAGE_CLOSURE_MISMATCH', `dsh closure has ${closure.packages.length} packages, lock expects ${target.packages}`);
  }
}

function verifyDshBudget(closure, { maxBytes, maxFiles }) {
  if (maxBytes !== undefined && closure.bytes > maxBytes) {
    fail('STAGE_BUDGET_EXCEEDED', `dsh closure is ${closure.bytes} bytes, exceeding budget ${maxBytes}`);
  }
  if (maxFiles !== undefined && closure.files > maxFiles) {
    fail('STAGE_BUDGET_EXCEEDED', `dsh closure has ${closure.files} files, exceeding budget ${maxFiles}`);
  }
}

/**
 * The artifact the ledger locked, or nothing: the file must exist and be the
 * bytes the ledger names. Checked before anything is unpacked.
 *
 * @param {string} tgz the tarball the build was handed
 * @param {{version: string, sha256?: string, bytes?: number}} entry the ledger's row for it
 * @param {string} label names the artifact in the ledger and in every error
 */
function verifiedArtifact(tgz, entry, label) {
  const path = resolve(tgz);
  if (!existsSync(path)) fail(`${label.toUpperCase()}_TGZ_MISSING`, `${label} tarball not found: ${path}`);
  if (entry?.sha256 === undefined || entry?.bytes === undefined) fail('LOCK_INVALID', `runtime lock has no ${label} bytes/sha256 entry`);
  const bytes = readFileSync(path);
  if (bytes.length !== entry.bytes) {
    fail('STAGE_DIGEST_MISMATCH', `${label} tarball is ${bytes.length} bytes, the lock expects ${entry.bytes}`);
  }
  if (sha256Hex(bytes) !== entry.sha256) fail('STAGE_DIGEST_MISMATCH', `${label} tarball SHA-256 does not match the runtime lock`);
  return { path, bytes, entry };
}

/**
 * Install the verified artifact with its dependency closure under
 * `<resources>/dsh/node_modules`, prune foreign-platform prebuilds, leave one
 * Office engine and what a conversion never reads of it, deduplicate identical
 * nested copies, and leave the licence and notice documents out. The record
 * keeps what each step took.
 */
function installDshClosure(tgz, destination, { installer, deduper, target } = {}) {
  mkdirSync(destination, { recursive: true });
  const linux = PREBUILD_RULES[target]?.os === 'linux';
  // DEB targets use glibc prebuilds; lifecycle scripts can rebuild for the build host.
  const platformArgs = linux
    ? ['--os=linux', `--cpu=${target.slice('linux-'.length)}`, '--libc=glibc', '--ignore-scripts']
    : [];
  const install = installer ?? ((tgzPath, dest, npmArgs) => {
    execNpm(['install', '--no-save', '--omit=dev', '--no-audit', '--no-fund', '--loglevel', 'error', ...npmArgs, tgzPath, '--prefix', dest], { stdio: ['ignore', 'ignore', 'pipe'] });
  });
  install(tgz, destination, platformArgs);
  const rootModules = join(destination, 'node_modules');
  const prunedPrebuilds = pruneForeignPrebuilds(rootModules, target);
  const prunedOfficeEngine = pruneRedundantOfficeEngine(rootModules, target);
  const prunedOfficeData = pruneOfficeEngineData(rootModules, target);
  const runDedupe = deduper ?? dedupeDshClosure;
  const deduped = runDedupe(rootModules) ?? { removedPackages: 0, hoistedPackages: 0 };
  if (linux) verifyLinuxStartupBinding(rootModules, target);
  const prunedLicences = pruneLicenceDocuments(destination);
  return {
    ...deduped,
    prunedPrebuilds,
    prunedOfficeEngine,
    prunedOfficeData,
    prunedLicences: { files: prunedLicences.files, bytes: prunedLicences.bytes, examples: prunedLicences.examples },
  };
}

/**
 * Unpack the verified pnpm archive, each file with the mode the archive
 * records, into the directory the caller names (the payload's pnpm). The
 * archive is read back from its own bytes by the repository's reader, which
 * accepts regular files below `package/` only: nothing can land outside the
 * directory or arrive as a link. No package manager is involved, so no
 * lifecycle script of the archive runs here.
 */
export function unpackPnpm(bytes, destination) {
  let entries;
  try {
    entries = readBundleEntries(bytes, { withContent: true });
  } catch (error) {
    fail('STAGE_PNPM_ARCHIVE_INVALID', error instanceof ArchiveError ? error.message : `the pnpm tarball could not be read (${error?.message ?? 'UNKNOWN'})`);
  }
  mkdirSync(destination, { recursive: true });
  for (const entry of entries) {
    const target = join(destination, ...entry.path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, entry.content, { mode: Number.parseInt(entry.mode, 8) });
  }
  return entries.length;
}

function stageSizedPng(brand, byPath, source, size, destination, errorCode) {
  const { bytes, entry } = verifyAsset(brand, byPath, source);
  const { width, height } = pngSize(bytes, source);
  if (width !== size || height !== size) {
    fail(errorCode, `${source}: expected ${size}x${size}, got ${width}x${height}`);
  }
  writeFileSync(destination, bytes);
  return { source, bytes: entry.bytes, sha256: entry.sha256 };
}

function stageTrayIcon(brand, byPath, source, size, destination) {
  return stageSizedPng(brand, byPath, source, size, destination, 'BRAND_TRAY_SIZE_MISMATCH');
}

function stageStatusMark(brand, byPath, source, destination) {
  return stageSizedPng(brand, byPath, source, 256, destination, 'BRAND_MARK_SIZE_MISMATCH');
}

function stagePulsarSdk(source, resources, target, lock) {
  const verify = (directory) => {
    try {
      return verifyPulsarSdk(directory, target, lock);
    } catch (error) {
      fail(error?.code === 'PULSAR_SDK_BUDGET_EXCEEDED' ? 'PULSAR_SDK_BUDGET_EXCEEDED' : 'PULSAR_SDK_INVALID', error.message);
    }
  };
  verify(source);
  const destination = join(resources, PULSAR_SDK_DIR);
  cpSync(source, destination, { recursive: true });
  const staged = verify(destination);
  return {
    version: staged.version,
    entry: 'node_modules/pulsar-client/index.js',
    files: staged.files,
    entries: staged.entries,
    bytes: staged.bytes,
    budget: staged.budget,
    nativeSha256: lock.targets[target].nativeSha256,
  };
}

export function stagePayload({ output, dshTgz, target, brandDir, employeeAssets, pulsarSdk, lockPath, repoRoot, installer, deduper, maxDshBytes, maxDshFiles }) {
  const resolvedTarget = target ?? defaultStagingTarget();
  // An employee package carries its extensions, built once by the employee job. This step copies
  // it and verifies the final staged copy, including its configuration and secret delivery.
  const outputDir = resolve(output);
  const lock = JSON.parse(readFileSync(resolve(lockPath), 'utf8'));
  // dsh first: an incomplete handover is reported one artifact at a time, in the order the layout lists them.
  const dsh = verifiedArtifact(dshTgz, lock.dsh, 'dsh');

  // Fail fast on a missing brand suite, before the output is rebuilt.
  const brand = resolve(brandDir ?? join(repoRoot, DEFAULT_BRAND_DIR));
  if (!existsSync(join(brand, 'manifest.json'))) fail('BRAND_MISSING', `brand suite not found: ${brand}`);

  // Stage into a sibling temporary directory and swap atomically so a failed run never corrupts an existing output.
  const parentDir = dirname(outputDir);
  mkdirSync(parentDir, { recursive: true });
  const stagingDir = join(parentDir, `.${basename(outputDir)}.staging-${process.pid}-${Date.now().toString(36)}`);
  const resources = join(stagingDir, 'resources');
  mkdirSync(resources, { recursive: true });

  try {
    const dshDir = join(resources, DSH_ENTRY_PARTS[0]);
    const closureResult = installDshClosure(dsh.path, dshDir, { installer, deduper, target: resolvedTarget });
    const entry = join(resources, ...DSH_ENTRY_PARTS);
    if (!existsSync(entry)) fail('STAGE_LAYOUT_INVALID', `the unpacked artifact carries no ${DSH_ENTRY_PARTS.join('/')}`);

    const dshNodeModules = join(dshDir, 'node_modules');
    verifyDshIdentity(dshNodeModules, lock.dsh.version);
    const officeEngineArchive = bundleOfficeEngineArchive(dshNodeModules, resources, resolvedTarget);
    const closure = inspectDshClosure(dshNodeModules);
    verifyDshClosureLock(closure, lock);
    verifyDshBudget(closure, {
      maxBytes: maxDshBytes ?? (Number.isSafeInteger(lock?.dshClosure?.maxBytes) && lock.dshClosure.maxBytes > 0 ? lock.dshClosure.maxBytes : undefined),
      maxFiles: maxDshFiles ?? (Number.isSafeInteger(lock?.dshClosure?.maxFiles) && lock.dshClosure.maxFiles > 0 ? lock.dshClosure.maxFiles : undefined),
    });

    const { byPath } = readManifest(brand);
    const trayPath = join(resources, ...TRAY_ICON_PARTS);
    mkdirSync(dirname(trayPath), { recursive: true });
    const targetOs = PREBUILD_RULES[resolvedTarget]?.os;
    const macTray = targetOs === 'darwin';
    const tray = stageTrayIcon(
      brand,
      byPath,
      macTray ? 'sizes/tray-template-20.png' : 'sizes/app-icon-256.png',
      macTray ? 20 : 256,
      trayPath,
    );
    if (macTray) {
      // Electron finds the adjacent @2x representation and renders the monochrome template at 20 pt.
      tray.retina = stageTrayIcon(brand, byPath, 'sizes/tray-template-40.png', 40, join(resources, ...TRAY_ICON_2X_PARTS));
    }
    let windowIconParts = null;
    if (targetOs === 'win32') {
      const icoEntries = ICO_SIZES.map((size) => {
        const relPath = `sizes/app-icon-${size}.png`;
        const { bytes } = verifyAsset(brand, byPath, relPath);
        const { width, height } = pngSize(bytes, relPath);
        if (width !== size || height !== size) fail('BRAND_ICON_SIZE_MISMATCH', `${relPath}: expected ${size}x${size}, got ${width}x${height}`);
        return { size, png: bytes };
      });
      writeFileSync(join(resources, ...WIN_APP_ICON_PARTS), buildIco(icoEntries));
      windowIconParts = WIN_APP_ICON_PARTS;
    } else if (targetOs === 'linux') {
      stageStatusMark(brand, byPath, 'sizes/app-icon-256.png', join(resources, ...LINUX_APP_ICON_PARTS));
      windowIconParts = LINUX_APP_ICON_PARTS;
    }
    const statusMark = stageStatusMark(brand, byPath, 'sizes/app-icon-256.png', join(resources, ...STATUS_MARK_PARTS));
    const statusMarkFailed = stageStatusMark(brand, byPath, 'states/xiaoyuan-failed-256.png', join(resources, ...STATUS_MARK_FAILED_PARTS));

    // Local pages travel beside the branding assets and receive display state at runtime.
    for (const parts of [STATUS_PAGE_PARTS, UPDATE_PAGE_PARTS, DISPLAY_PICKER_PAGE_PARTS]) {
      const source = join(repoRoot, 'services', 'forge-desktop', 'resources', ...parts.slice(1));
      if (!existsSync(source)) fail('STATUS_PAGE_MISSING', `local desktop page not found: ${source}`);
      mkdirSync(join(resources, ...parts.slice(0, -1)), { recursive: true });
      writeFileSync(join(resources, ...parts), readFileSync(source));
    }
    const requiredParts = [TRAY_ICON_PARTS, STATUS_MARK_PARTS, STATUS_MARK_FAILED_PARTS, STATUS_PAGE_PARTS, UPDATE_PAGE_PARTS, DISPLAY_PICKER_PAGE_PARTS, ...(windowIconParts ? [windowIconParts] : [])];
    for (const parts of requiredParts) {
      if (!existsSync(join(resources, ...parts))) {
        fail('STAGE_LAYOUT_INVALID', `staged resource missing: ${parts.join('/')}`);
      }
    }

    let assets = null;
    let prunedCli = null;
    if (employeeAssets !== undefined) {
      const source = resolve(employeeAssets);
      if (!existsSync(join(source, MANIFEST_FILE))) fail('ASSETS_INVALID', 'employee assets directory carries no employee-manifest.json');
      const destination = join(resources, ASSETS_DIR);
      const rule = PREBUILD_RULES[resolvedTarget];
      if (rule?.os === 'linux') stageLinuxEmployeeAssets(source, destination);
      else cpSync(source, destination, { recursive: true });
      if (resolvedTarget === 'mac-x64') dropXiaoyuanPlugin(destination);
      const inspected = inspectEmployeePackage(destination);
      if (!inspected.ok) fail('ASSETS_INVALID', inspected.problems.join('; '));
      if (carriesXiaoyuan(inspected.manifest) && pulsarSdk === undefined) {
        fail('PULSAR_SDK_INVALID', 'the Xiaoyuan plugin requires --pulsar-sdk');
      }
      if (employeePackageHasCli(destination)) {
        const cliTarget = rule === undefined ? null : `${rule.os}-${resolvedTarget.split('-').at(-1)}`;
        if (!inspected.manifest.cli.binaries.some(({ target }) => target === cliTarget)) {
          fail('ASSETS_INVALID', 'employee assets carry no CLI launcher for the desktop target');
        }
        for (const { target, file } of inspected.manifest.cli.binaries) {
          if (cliLauncherTarget(readFileSync(join(destination, file))) !== target) {
            fail('ASSETS_INVALID', `CLI launcher has the wrong architecture for ${target}`);
          }
        }
        prunedCli = pruneForeignCliBinaries(destination, cliTarget);
      }
      assets = ASSETS_DIR;
    }
    let pulsar = null;
    if (pulsarSdk !== undefined) pulsar = stagePulsarSdk(resolve(pulsarSdk), resources, resolvedTarget, lock.pulsar);

    // The engine's sources were left out: the package says where they are published instead.
    let sourceNotice = null;
    if (closureResult.prunedOfficeData?.removed.length > 0) {
      sourceNotice = officeEngineSourceNotice(closureResult.prunedOfficeData);
      writeFileSync(join(resources, ...THIRD_PARTY_SOURCES_PARTS), sourceNotice);
    }

    const record = {
      schema: 'heluo-desktop-staging/1',
      target: resolvedTarget ?? null,
      dsh: { version: lock.dsh.version, sha256: lock.dsh.sha256, bytes: lock.dsh.bytes, artifact: basename(dsh.path) },
      dshClosure: {
        packages: closure.packages.length,
        uniquePackages: closure.uniquePackages,
        duplicates: closure.duplicates,
        deduped: closureResult.removedPackages,
        hoisted: closureResult.hoistedPackages,
        sharedDependencies: closureResult.sharedDependencies ?? [],
        prunedPrebuilds: closureResult.prunedPrebuilds,
        prunedOfficeEngine: closureResult.prunedOfficeEngine,
        prunedOfficeData: closureResult.prunedOfficeData,
        prunedLicences: closureResult.prunedLicences,
        files: closure.files,
        bytes: closure.bytes,
        digest: closure.digest,
        topPackages: closure.topPackages,
      },
      tray,
      statusMarks: {
        normal: statusMark,
        failed: statusMarkFailed,
      },
      statusPage: { source: STATUS_PAGE_PARTS.join('/'), bytes: readFileSync(join(resources, ...STATUS_PAGE_PARTS)).length },
      updatePage: { source: UPDATE_PAGE_PARTS.join('/'), bytes: readFileSync(join(resources, ...UPDATE_PAGE_PARTS)).length },
      displayPickerPage: { source: DISPLAY_PICKER_PAGE_PARTS.join('/'), bytes: readFileSync(join(resources, ...DISPLAY_PICKER_PAGE_PARTS)).length },
      // Where the source of the Office engine is published: written when the staging left the engine's sources out.
      thirdPartySources: sourceNotice === null ? null : THIRD_PARTY_SOURCES_PARTS.join('/'),
      officeEngineArchive,
      assets,
      pulsarSdk: pulsar,
      prunedCli,
      layout: {
        dshEntry: DSH_ENTRY_PARTS.join('/'),
        trayIcon: TRAY_ICON_PARTS.join('/'),
        ...(windowIconParts ? { windowIcon: windowIconParts.join('/') } : {}),
        statusMark: STATUS_MARK_PARTS.join('/'),
        statusMarkFailed: STATUS_MARK_FAILED_PARTS.join('/'),
      },
    };
    writeFileSync(join(stagingDir, 'staging-manifest.json'), `${JSON.stringify(record, null, 2)}\n`);

    rmSync(outputDir, { recursive: true, force: true });
    renameSync(stagingDir, outputDir);
    return record;
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const record = stagePayload({
    output: options.output,
    dshTgz: options.dshTgz,
    target: options.target,
    brandDir: options.brandDir,
    employeeAssets: options.employeeAssets,
    pulsarSdk: options.pulsarSdk,
    lockPath: options.lock ?? join(repoRoot, DEFAULT_LOCK),
    repoRoot,
    maxDshBytes: options.maxDshBytes,
    maxDshFiles: options.maxDshFiles,
  });
  let profileTemplate = null;
  if (options.profileTemplate) {
    // The template is assembled from what was just staged, so it follows the layout gates.
    const resourcesDir = join(resolve(options.output), 'resources');
    const { buildProfileTemplate } = await import('./build-profile-template.mjs');
    profileTemplate = await buildProfileTemplate({ resourcesDir, target: options.target });
    writeFileSync(join(resourcesDir, 'staging-manifest.json'), `${JSON.stringify({ ...record, profileTemplate }, null, 2)}\n`);
  }
  const reported = profileTemplate === null ? record : { ...record, profileTemplate };
  if (options.json) process.stdout.write(`${JSON.stringify(reported, null, 2)}\n`);
  else process.stdout.write(`staged: ${resolve(options.output)} (dsh ${record.dsh.version}, closure ${record.dshClosure.packages} pkgs / ${record.dshClosure.bytes} B, tray ${record.tray.source}${record.assets ? `, assets ${record.assets}` : ''}${record.pulsarSdk ? `, pulsar ${record.pulsarSdk.entries} entries / ${record.pulsarSdk.bytes} B` : ''}${profileTemplate ? `, profile template ${profileTemplate.fileCount} files / ${profileTemplate.compressedBytes} B` : ''})\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof StageError ? error.code : 'FAILED'}: ${error.message}\n`);
    process.exitCode = 1;
  });
}
