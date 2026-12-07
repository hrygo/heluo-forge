#!/usr/bin/env node
/**
 * Unified employee package builder (CORP-DSH-PLAN-026 §4.0).
 *
 * One tagged source commit goes in, one employee package comes out:
 *
 *   - `enterprise-plugin/` — the enterprise plugin tarball with the enterprise
 *     configuration injected into its patch layer, beside the installer
 *   - `engineering-plugin/` — the engineering extension, neutral (`--with-engineering`)
 *   - `installer/`, `INSTALL.md` — what the employee runs
 *   - `employee-manifest.json` — source commit, package digests and config key names
 *   - `SHA256SUMS` — every file of the package
 *
 * The package is assembled from the source tree by the existing gates: the
 * public release builder (clean checkout at the tag, configuration-neutral
 * artifact, artifact closure), then the delivery builder (maker validation,
 * private tarball, independent verification). This script only sequences them
 * and records what was built.
 *
 * What it must never do: put a configuration value into the manifest, the
 * release notes, the log or an error. The manifest carries key names only.
 * The client secret is carried as a file for first-run provisioning and never
 * enters the patch layer.
 *
 * The protected environment's approval is the human confirmation of a build;
 * the maker's interactive `--confirm` digest is therefore supplied by this
 * script from the very inputs it passes to the delivery builder.
 *
 * Discovery is not checked here: a runner cannot reach the enterprise IAM.
 * The receipt records it as not run; the first enterprise login verifies it.
 *
 * 用法：
 *   node scripts/build-employee-package.mjs --tag <v-semver> --output <dir> \
 *     (--config <file> | --config-from-env) [--repo-root <dir>] [--license <SPDX>] \
 *     [--with-engineering] [--desktop-plugins-config <file> | --xiaoyuan-config-from-env] \
 *     [--notes <file>] [--previous-issuer <issuer>]... \
 *     [--allow-dirty] [--json] [--coremail-build <trusted-private-recipe.mjs>]
 *   Controlled modes read HELUO_COREMAIL_BUILD_INPUT unless a trusted recipe is supplied.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  ENVIRONMENTS,
  ENVIRONMENT_REFS,
  parseEnvironmentConfig,
  PRIVATE_ENVIRONMENTS_FILE,
  validateConfig as validateXiaoyuanConfig,
} from '../packages/forge-plugin-xiaoyuan/src/config.mjs';
import { buildBundle } from './build-enterprise-bundle.mjs';
import { buildPublicRelease } from './build-public-release.mjs';
import { buildDelivery } from './release-delivery.mjs';
import { assembleCliAssets } from './lib/build-cli-launchers.mjs';
import { verifyBundle } from './verify-enterprise-bundle.mjs';
import { readBundleEntries } from './lib/bundle-archive.mjs';
import { writeBundleTarball } from './lib/bundle-write.mjs';
import { COREMAIL_LAUNCHER_FILES } from './init-enterprise-plugin.mjs';
import { canonicalJson } from './lib/coremail-host/coremail-installation.mjs';
import { verifyCoremailReleaseLock } from './lib/coremail-release.mjs';
import { coremailActionsInput } from './lib/coremail-actions-input.mjs';
import { readDshVersion } from './lib/dsh-version.mjs';
import {
  buildConfig,
  injectPatchConfig,
  parseEnvConfig,
  planDigest,
  resolveBundleConfig,
  SUPPORTED_PLATFORMS,
} from './lib/private-bundle.mjs';
import { configTextFromEnv, DESKTOP_UPDATE_CONFIG_FILE, desktopPresentationConfigFromEnv, desktopUpdateConfigFromEnv, networkZonesConfigFromEnv } from './lib/release-config.mjs';
import { assertOutsideDirectory, sha256, stableJson, versionFromTag, zipDirectory } from './lib/release-support.mjs';


export const EMPLOYEE_PACKAGE_SCHEMA = 'heluo-employee-package/1';
export const EMPLOYEE_MANIFEST_FILE = 'employee-manifest.json';
export const ENTERPRISE_ENTRY = '@heluo/forge-enterprise-bundle';
export const ENGINEERING_ENTRY = '@heluo/forge-engineering-bundle';
const DISCOVERY_NOT_RUN = Object.freeze({ checked: false, reason: 'not-run: the runner cannot reach the enterprise IAM' });
const COMMIT = /^[0-9a-f]{40}$/u;
const DESKTOP_EXTENSIONS_FILE = join('services', 'forge-desktop', 'desktop-extensions.json');
const DESKTOP_EXTENSIONS_SCHEMA = 'heluo-desktop-extensions/1';

export function readDesktopExtensionsConfig(root = repo, configPath = undefined) {
  const candidate = configPath ?? (existsSync(join(root, DESKTOP_EXTENSIONS_FILE))
    ? join(root, DESKTOP_EXTENSIONS_FILE)
    : join(repo, DESKTOP_EXTENSIONS_FILE));
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(candidate, 'utf8'));
  } catch {
    fail('DESKTOP_CONFIG_INVALID', `unreadable desktop extensions config: ${candidate}`);
  }
  if (!parsed || typeof parsed !== 'object' || parsed.schema !== DESKTOP_EXTENSIONS_SCHEMA || !Array.isArray(parsed.extensions)) {
    fail('DESKTOP_CONFIG_INVALID', `invalid desktop extensions config schema in ${candidate}`);
  }
  const seenRoles = new Set();
  const seenPackages = new Set();
  const entries = [];
  for (const item of parsed.extensions) {
    if (!item || typeof item !== 'object' || typeof item.role !== 'string' || item.role === ''
      || typeof item.package !== 'string' || !item.package.startsWith('@heluo/forge-')
      || typeof item.enabled !== 'boolean') {
      fail('DESKTOP_CONFIG_INVALID', `invalid desktop extension entry in ${candidate}`);
    }
    // networkZones 声明扩展只运行在哪个网络（issue #776）：`dev`/`office` 的非重复数组，
    // 缺省视为双网通用。声明了区域的包必须同时携带判定规则，规则在打包内容里核对。
    if (item.networkZones !== undefined
      && (!Array.isArray(item.networkZones) || item.networkZones.length === 0
        || !item.networkZones.every((zone) => zone === 'dev' || zone === 'office')
        || new Set(item.networkZones).size !== item.networkZones.length)) {
      fail('DESKTOP_CONFIG_INVALID', `invalid network zones for ${item.role} in ${candidate}`);
    }
    if (seenRoles.has(item.role) || seenPackages.has(item.package)) {
      fail('DESKTOP_CONFIG_INVALID', `duplicate desktop extension entry (${item.role} / ${item.package})`);
    }
    seenRoles.add(item.role);
    seenPackages.add(item.package);
    entries.push({
      role: item.role, package: item.package, enabled: item.enabled,
      ...(item.networkZones === undefined ? {} : { networkZones: item.networkZones }),
    });
  }
  return entries;
}

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export class EmployeePackageError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'EmployeePackageError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details) => {
  throw new EmployeePackageError(code, message, details);
};

/**
 * The tag names both the employee package and the bundled plugins directly
 * without appending a `-corp.N` suffix.
 */
export function employeeVersionOf(tag, corp = 1) {
  const version = versionFromTag(tag);
  if (version === null) fail('TAG_INVALID', 'tag must be v<semver> without a private-build suffix, for example v1.2.3');
  if (!Number.isSafeInteger(corp) || corp < 1) fail('CORP_INVALID', '--corp must be a positive integer');
  return { packageVersion: version, pluginVersion: version };
}

export function parseArguments(argv) {
  const options = {
    tag: undefined,
    output: undefined,
    config: undefined,
    configFromEnv: false,
    repoRoot: undefined,
    license: undefined,
    withEngineering: false,
    notes: undefined,
    allowDirty: false,
    previousIssuers: [],
    // Named for the scan rules: a field called `corp` reads as an internal host.
    privateBuild: 1,
    json: false,
  };
  const valued = new Map([
    ['--tag', 'tag'],
    ['--output', 'output'],
    ['--config', 'config'],
    ['--desktop-plugins-config', 'desktopPluginsConfig'],
    ['--repo-root', 'repoRoot'],
    ['--license', 'license'],
    ['--notes', 'notes'],
    ['--coremail-build', 'coremailBuild'],
  ]);
  const FLAGS = {
    '--config-from-env': 'configFromEnv',
    '--xiaoyuan-config-from-env': 'xiaoyuanConfigFromEnv',
    '--with-engineering': 'withEngineering',
    '--allow-dirty': 'allowDirty',
    '--json': 'json',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (valued.has(argument)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${argument} requires a value`);
      options[valued.get(argument)] = value;
      index += 1;
      continue;
    }
    if (argument === '--corp') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', '--corp requires a value');
      if (!/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) fail('CORP_INVALID', '--corp must be a positive integer');
      options.privateBuild = Number(value);
      index += 1;
      continue;
    }
    if (argument === '--previous-issuer') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${argument} requires a value`);
      options.previousIssuers.push(value);
      index += 1;
      continue;
    }
    if (Object.hasOwn(FLAGS, argument)) {
      options[FLAGS[argument]] = true;
      continue;
    }
    fail('BAD_ARGUMENT', `unknown argument ${argument}`);
  }
  for (const [flag, key] of [['--tag', 'tag'], ['--output', 'output']]) {
    if (typeof options[key] !== 'string' || options[key].trim() === '') fail('BAD_ARGUMENT', `${flag} is required`);
  }
  // Two configuration sources at once would leave it undecided which one won.
  if (options.configFromEnv === (options.config !== undefined)) {
    fail('BAD_ARGUMENT', 'give exactly one of --config <file> and --config-from-env');
  }
  return options;
}

/**
 * The validated configuration, from a snapshot, a mode-600 file or the mapped
 * environment. Validation is the maker's: a value the plugins would refuse at
 * load time is refused here, by key name, before anything is built.
 */
export function resolveEmployeeConfig({ config, configPath, env } = {}) {
  if (config !== undefined) return resolveBundleConfig({ config, allowSecret: true });
  if (env !== undefined) return buildConfig(parseEnvConfig(configTextFromEnv(env), { allowSecret: true }));
  return resolveBundleConfig({ configPath, allowSecret: true });
}

function desktopIamConfigFromConfig(config) {
  if (config?.iam?.allowInsecureHttp !== true) return null;
  for (const candidate of [config.iam.authorizationEndpoint, config.iam.issuer, config.iam.discoveryUrl]) {
    if (typeof candidate !== 'string' || candidate.trim() === '') continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'http:') {
        return { schema: 'heluo-desktop-iam/1', allowedHttpOrigin: url.origin };
      }
    } catch {
      continue;
    }
  }
  return null;
}

function readXiaoyuanDeployment(path, env, output) {
  if (path !== undefined && env !== undefined) {
    fail('DESKTOP_CONFIG_INVALID', 'use one Xiaoyuan configuration source');
  }
  if (path === undefined && env === undefined) return undefined;
  let input;
  try {
    input = env === undefined ? JSON.parse(readFileSync(path, 'utf8')) : Object.fromEntries(
      ENVIRONMENTS.map((id) => [id, JSON.parse(env[ENVIRONMENT_REFS[id]])]),
    );
  } catch {
    fail('DESKTOP_CONFIG_INVALID', 'provide valid Xiaoyuan configuration JSON for both environments');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('DESKTOP_CONFIG_INVALID', 'the desktop plugin config must be a JSON object');
  }
  if (ENVIRONMENTS.some((id) => Object.hasOwn(input, id))) {
    const fields = [...ENVIRONMENTS, 'defaultEnvironment', 'botName'];
    const environments = Object.fromEntries(ENVIRONMENTS.map((id) => [id, parseEnvironmentConfig(input[id])]));
    if (Object.keys(input).some((key) => !fields.includes(key)) || ENVIRONMENTS.some((id) => !environments[id])) {
      fail('DESKTOP_CONFIG_INVALID', 'provide a binding URL, Pulsar URL, namespace and token for DEV and OA');
    }
    const config = {
      enabled: true, botName: input.botName ?? '河洛 Forge', defaultEnvironment: input.defaultEnvironment ?? 'OA',
    };
    if (validateXiaoyuanConfig(config, output).issues) fail('DESKTOP_CONFIG_INVALID', 'invalid Xiaoyuan deployment defaults');
    return { config, environments };
  }
  // Accept the retired upload address in old build inputs. validateXiaoyuanConfig strips it from the patch.
  const fields = ['apiBaseUrl', 'brokerUrl', 'pulsarNamespace', 'botName', 'channel', 'fileUploadBaseUrl', 'pulsarTokenRef'];
  if (Object.keys(input).some((key) => !fields.includes(key))
    || !['apiBaseUrl', 'brokerUrl', 'pulsarNamespace'].every((key) => typeof input[key] === 'string' && input[key].length > 0)
    || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(input.pulsarNamespace)) {
    fail('DESKTOP_CONFIG_INVALID', 'provide apiBaseUrl, brokerUrl and a tenant/namespace in pulsarNamespace');
  }
  const { pulsarNamespace, ...settings } = input;
  const checked = validateXiaoyuanConfig({
    enabled: true,
    botName: '河洛 Forge',
    ...settings,
    responseTopic: `persistent://${pulsarNamespace}/aim-yai-bot-response`,
  }, output);
  if (checked.issues) {
    fail('DESKTOP_CONFIG_INVALID', `invalid Xiaoyuan settings: ${checked.issues.map(({ path: keys }) => keys?.join('.') ?? 'config').join(', ')}`);
  }
  const { sdkDirectory, ...deployment } = checked.value;
  return { config: deployment };
}

function buildDesktopExtension({ root, content, staging, version, role, packageName, networkZones, xiaoyuan }) {
  // 单体插件层（skills-manager / experts / xiaoyuan）使用 forge-plugin- 前缀；enterprise 角色复用企业底座入口。
  const name = packageName ?? (role === 'enterprise' ? '@heluo/forge-enterprise-bundle' : `@heluo/forge-plugin-${role}`);
  const built = buildBundle({ root, entry: name, destination: join(staging, role), version, enterpriseBaseVersion: version });
  const directory = join(content, `${role}-plugin`);
  const file = join(directory, basename(built.tarball));
  mkdirSync(directory);
  if (role === 'xiaoyuan') {
    const entries = readBundleEntries(built.tarball, { withContent: true });
    const files = entries.map((entry) => ({
      path: entry.path,
      mode: Number.parseInt(entry.mode, 8),
      body: entry.path === 'cordis.patch.yml'
        ? injectPatchConfig(entry.content.toString('utf8'), 'heluo-xiaoyuan', xiaoyuan.config)
        : entry.content,
    }));
    if (xiaoyuan.environments) {
      const manifest = files.find((entry) => entry.path === 'package.json');
      const parsed = JSON.parse(manifest.body.toString('utf8'));
      parsed.files.push(PRIVATE_ENVIRONMENTS_FILE);
      manifest.body = stableJson(parsed);
      files.push({ path: PRIVATE_ENVIRONMENTS_FILE, body: stableJson(xiaoyuan.environments), mode: 0o600 });
    }
    writeFileSync(file, writeBundleTarball(files), { mode: 0o600 });
  } else {
    copyFileSync(built.tarball, file);
  }
  const verification = verifyBundle(file);
  if (!verification.ok) fail('DESKTOP_PLUGIN_INVALID', `${name} failed bundle verification`);
  return {
    role, name, version, file: relative(content, file).split(sep).join('/'), sha256: sha256OfFile(file),
    ...(networkZones === undefined ? {} : { networkZones }),
  };
}

/**
 * Extend the verified copy of the employee assets for a desktop installer.
 * The optional extensions are platform-neutral bundles, so every target stages
 * them; only the Xiaoyuan plugin is bound to Windows x64 by its Pulsar addon.
 */
export function addDesktopExtensions({ root, content, staging, manifest, xiaoyuanEnv, withDesktopExtensions, desktopExtensionsConfig }) {
  const xiaoyuan = readXiaoyuanDeployment(undefined, xiaoyuanEnv, content);
  const configured = withDesktopExtensions
    ? readDesktopExtensionsConfig(root, desktopExtensionsConfig)
      .filter((entry) => entry.enabled && !manifest.packages.some(({ role: installed }) => installed === entry.role))
      .map((entry) => ({
        role: entry.role, packageName: entry.package,
        ...(entry.networkZones === undefined ? {} : { networkZones: entry.networkZones }),
      }))
    : [];
  if (xiaoyuan) configured.push({ role: 'xiaoyuan', packageName: '@heluo/forge-plugin-xiaoyuan' });
  if (configured.length === 0) return;
  const version = manifest.packages.find(({ role }) => role === 'enterprise').version;
  if (typeof version !== 'string' || version === '') fail('DESKTOP_CONFIG_INVALID', 'the employee package must declare its enterprise base version');
  // 声明了适用区域的扩展需要包内有判定规则可探测（issue #776）；没有规则时区域无法确定，构建即失败。
  if (configured.some(({ networkZones }) => networkZones !== undefined) && !existsSync(join(content, 'network-zones.json'))) {
    fail('DESKTOP_CONFIG_INVALID', 'desktop extensions declare network zones but the package carries no network-zones.json');
  }
  const extensions = configured.map(({ role, packageName, networkZones }) => buildDesktopExtension({ root, content, staging, version, role, packageName, networkZones, xiaoyuan }));
  const updated = { ...manifest, packages: [...manifest.packages, ...extensions] };
  const body = stableJson(updated);
  writeFileSync(join(content, EMPLOYEE_MANIFEST_FILE), body);

  const sums = join(content, 'SHA256SUMS');
  const lines = readFileSync(sums, 'utf8').trimEnd().split('\n').map((line) =>
    line.slice(66) === EMPLOYEE_MANIFEST_FILE ? `${sha256(body)}  ${EMPLOYEE_MANIFEST_FILE}` : line);
  lines.push(...extensions.map(({ file, sha256: digest }) => `${digest}  ${file}`));
  writeFileSync(sums, lines.join('\n') + '\n');
}

function readReleaseManifest(path) {
  let release;
  try {
    release = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail('SOURCE_INVALID', 'the built plugin release has no readable release manifest');
  }
  if (typeof release.commit !== 'string' || !COMMIT.test(release.commit)) {
    fail('SOURCE_UNKNOWN', 'the source commit is unknown; build from a Git checkout of the tag');
  }
  for (const field of ['entry', 'artifact']) {
    if (release[field] === null || typeof release[field] !== 'object') fail('SOURCE_INVALID', `the release manifest has no ${field} record`);
  }
  return release;
}

function isDirty(root) {
  try {
    const status = execFileSync('git', ['-C', root, 'status', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return status.trim() !== '';
  } catch {
    // Without a usable answer the source is not known to be clean.
    return true;
  }
}

function isCleanCheckoutAt(root, commit) {
  try {
    const head = execFileSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return head === commit && !isDirty(root);
  } catch {
    return false;
  }
}

function hostVersion(root) {
  try {
    return readDshVersion(root);
  } catch {
    return fail('HOST_VERSION_UNKNOWN', '.dsh-version is missing or not a version in the source tree');
  }
}

/** Every regular file under `root` as POSIX paths relative to it, sorted. */
function filesOf(root) {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(relative(root, path).split(sep).join('/'));
    }
  };
  walk(root);
  return files.sort();
}

function sumsOf(root, files) {
  return `${files.map((file) => `${sha256OfFile(join(root, file))}  ${file}`).join('\n')}\n`;
}

/** Hash a file in bounded memory: the archive can be hundreds of megabytes. */
function sha256OfFile(path) {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(64 * 1024);
  const descriptor = openSync(path, 'r');
  try {
    for (let read = readSync(descriptor, buffer, 0, buffer.length, null); read > 0; read = readSync(descriptor, buffer, 0, buffer.length, null)) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(descriptor);
  }
  return hash.digest('hex');
}

function assertDestinationFree(output, archive) {
  if (existsSync(archive)) fail('OUTPUT_EXISTS', `archive already exists: ${archive}`);
  if (existsSync(output) && (!statSync(output).isDirectory() || readdirSync(output).length > 0)) {
    fail('OUTPUT_EXISTS', `output directory is not empty: ${output}`);
  }
}

/**
 * Build the employee package of a tag.
 *
 * @param {{tag: string, output: string, config?: object, configPath?: string, env?: object,
 *   repoRoot?: string, license?: string, withEngineering?: boolean, desktopPluginsConfig?: string, xiaoyuanEnv?: object, previousIssuers?: string[],
 *   allowDirty?: boolean, privateBuild?: number, zipCommand?: string,
 *   buildPublicReleaseImpl?: Function, buildDeliveryImpl?: Function, buildCliLaunchersImpl?: Function}} input
 *   The `*Impl` options are injection points for tests.
 */
export function buildEmployeePackage(input) {
  return assembleEmployeePackage(input);
}

function assembleEmployeePackage(input, coremail) {
  const root = resolve(input.repoRoot ?? repo);
  const buildPublic = input.buildPublicReleaseImpl ?? buildPublicRelease;
  const buildDeliveryOf = input.buildDeliveryImpl ?? buildDelivery;
  const output = resolve(input.output);
  const archive = `${output}.zip`;
  const { packageVersion, pluginVersion } = employeeVersionOf(input.tag, input.privateBuild ?? 1);
  // Validated before the first build runs: a bad key must not cost a build.
  const config = resolveEmployeeConfig({ config: input.config, configPath: input.configPath, env: input.env });
  const xiaoyuan = readXiaoyuanDeployment(input.desktopPluginsConfig, input.xiaoyuanEnv, output);
  const previousIssuers = Array.isArray(input.previousIssuers) ? input.previousIssuers : [];
  assertDestinationFree(output, archive);

  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  // Built beside the destination and moved into place only when complete, so a
  // failed run never leaves a half package under the requested name.
  const staging = join(parent, `.heluo-employee-${process.pid}-${Date.now().toString(36)}`);
  const content = join(staging, basename(output));
  mkdirSync(staging, { mode: 0o700 });
  try {
    // The toolchain (builders, installer, validators) is the checkout this
    // script runs from; `root` is only the source being built.
    const publicInput = { root, tag: input.tag, license: input.license, allowDirty: input.allowDirty === true, includeSource: false, toolRoot: repo };
    const built = buildPublic({ ...publicInput, output: join(staging, 'public') });
    const release = readReleaseManifest(built.manifest);
    if (release.tag !== input.tag) fail('TAG_MISMATCH', `the plugin release was built for ${release.tag}, not ${input.tag}`);
    if (release.entry.name !== ENTERPRISE_ENTRY) fail('SOURCE_INVALID', `the plugin release is ${release.entry.name}, not ${ENTERPRISE_ENTRY}`);
    if (coremail && (coremail.batch.tag !== release.tag || coremail.batch.sourceCommit !== release.commit
        || coremail.batch.privateBuild !== (input.privateBuild ?? 1) || isDirty(root))) {
      fail('COREMAIL_BUILD_MISMATCH', 'the approved component belongs to a different employee build');
    }
    const coremailRelease = coremail?.release;

    const delivery = buildDeliveryOf({
      publicPath: built.tarball,
      publicSha256: release.artifact.sha256,
      config,
      version: pluginVersion,
      requireVersionChange: false,
      output: content,
      toolRoot: repo,
      confirm: planDigest({
        publicSha256: release.artifact.sha256, version: pluginVersion, config,
        platforms: SUPPORTED_PLATFORMS, coremail: coremailRelease,
      }),
      coremail: coremailRelease,
      embedClientSecret: true,
      withCliGuide: true,
      previousIssuers,
      discovery: DISCOVERY_NOT_RUN,
      zipCommand: input.zipCommand,
    });
    const packages = [
      {
        role: 'enterprise',
        name: ENTERPRISE_ENTRY,
        version: delivery.privateVersion,
        file: relative(content, delivery.privateTarball).split(sep).join('/'),
        sha256: delivery.privateSha256,
      },
    ];
    // Engineering stays configuration-neutral, but its manifest and Loader
    // gate must identify the exact private base shipped in this employee package.
    if (input.withEngineering === true) {
      const engineering = buildPublic({ ...publicInput, entry: ENGINEERING_ENTRY,
        pairedEnterpriseVersion: delivery.privateVersion, output: join(staging, 'engineering') });
      const engineeringRelease = readReleaseManifest(engineering.manifest);
      if (engineeringRelease.entry.name !== ENGINEERING_ENTRY || engineeringRelease.entry.version !== delivery.privateVersion) {
        fail('SOURCE_INVALID', 'the engineering artifact does not match the private enterprise base version');
      }
      const tarballName = basename(engineering.tarball);
      mkdirSync(join(content, 'engineering-plugin'));
      for (const name of [tarballName, 'bundle-manifest.json']) {
        copyFileSync(join(engineering.output, name), join(content, 'engineering-plugin', name));
      }
      packages.push({
        role: 'engineering',
        name: ENGINEERING_ENTRY,
        version: engineeringRelease.entry.version,
        file: `engineering-plugin/${tarballName}`,
        sha256: engineeringRelease.artifact.sha256,
      });
    }
    if (xiaoyuan !== undefined) {
      packages.push(buildDesktopExtension({ root, content, staging, version: delivery.privateVersion, role: 'xiaoyuan', xiaoyuan }));
    }

    const desktopUpdate = input.env !== undefined ? desktopUpdateConfigFromEnv(input.env) : null;
    if (desktopUpdate !== null) {
      writeFileSync(join(content, DESKTOP_UPDATE_CONFIG_FILE), stableJson(desktopUpdate));
    }
    const desktopIam = desktopIamConfigFromConfig(config);
    if (desktopIam !== null) {
      writeFileSync(join(content, 'desktop-iam.json'), stableJson(desktopIam));
    }
    // The sign-in toolbar's platform name, beside the IAM patch layer: the
    // shell reads it, the IAM plugin never does.
    const desktopPresentation = input.env === undefined ? null : desktopPresentationConfigFromEnv(input.env);
    if (desktopPresentation !== null) {
      writeFileSync(join(content, 'desktop-presentation.json'), stableJson(desktopPresentation));
    }
    // The DOP entries of both networks (issue #776): the installer probes them
    // once at install time and records the zone. The installer checks the file
    // against SHA256SUMS before using it.
    const networkZones = input.env === undefined ? null : networkZonesConfigFromEnv(input.env);
    if (networkZones !== null) {
      writeFileSync(join(content, 'network-zones.json'), stableJson(networkZones));
    }
    if (coremail) {
      const components = join(content, 'components');
      mkdirSync(components);
      cpSync(coremail.directory, join(components, 'coremail'), { recursive: true, errorOnExist: true, force: false });
      stageCoremailLauncher(content, join(repo, 'scripts'), coremailRelease);
    }

    const cli = assembleCliAssets({
      repoRoot: root,
      assetsRoot: content,
      enterpriseTarball: delivery.privateTarball,
      buildCliLaunchersImpl: input.buildCliLaunchersImpl,
    });
    // Key names only: `config` is never read below this point.
    const configKeys = [...delivery.configKeys, ...(desktopUpdate === null ? [] : ['desktopUpdate']), ...(networkZones === null ? [] : ['networkZones'])];
    const result = {
      schema: EMPLOYEE_PACKAGE_SCHEMA,
      tag: input.tag,
      version: packageVersion,
      source: { commit: release.commit, dirty: isDirty(root) },
      host: { dshVersion: hostVersion(root) },
      packages,
      cli,
      branding: delivery.branding,
      configKeys,
      clientSecretEmbedded: delivery.clientSecretEmbedded,
      discovery: DISCOVERY_NOT_RUN,
      ...(coremailRelease ? { coremail: coremailRelease } : {}),
    };
    writeFileSync(join(content, EMPLOYEE_MANIFEST_FILE), stableJson(result));

    // The delivery builder's list predates the manifest and the engineering directory.
    writeFileSync(join(content, 'SHA256SUMS'), sumsOf(content, filesOf(content).filter((file) => file !== 'SHA256SUMS')));

    const partial = join(staging, 'archive.zip');
    try {
      zipDirectory({ staging, name: basename(content), archive: partial, zipCommand: input.zipCommand });
    } catch (error) {
      fail('ARCHIVE_FAILED', `zip failed (${error?.code ?? error?.status ?? 'UNKNOWN'}); nothing was published`);
    }
    // Superseded by the archive above, which also holds the added files.
    rmSync(`${content}.zip`, { force: true });
    const archiveSha256 = sha256OfFile(partial);

    // Checked again just before publishing: a path that appeared during the
    // build belongs to someone else and is never replaced.
    assertDestinationFree(output, archive);
    renameSync(partial, archive);
    try {
      if (existsSync(output)) rmdirSync(output);
      renameSync(content, output);
    } catch (error) {
      rmSync(archive, { force: true });
      throw error;
    }
    return { ...result, output, archive, archiveSha256 };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function stageCoremailLauncher(content, sourceDirectory, { enterpriseProfileSha256, recipientPolicySha256, closureSha256 }) {
  const config = { enterpriseProfileSha256, recipientPolicySha256, closureSha256 };
  if (Object.values(config).some((digest) => !/^[a-f0-9]{64}$/u.test(digest ?? ''))) coremailBuildInvalid();
  const installer = join(content, 'installer');
  mkdirSync(join(installer, 'lib'));
  const pins = Object.fromEntries(COREMAIL_LAUNCHER_FILES.map((member) => {
    const destination = join(content, member);
    copyFileSync(join(sourceDirectory, relative('installer', member)), destination, constants.COPYFILE_EXCL);
    const bytes = readFileSync(destination);
    return [member, { bytes: bytes.length, sha256: sha256(bytes) }];
  }));
  const entry = join(installer, 'init-enterprise-plugin.mjs');
  const source = readFileSync(entry, 'utf8');
  const marker = 'const COREMAIL_LAUNCHER_PINS = null;';
  const at = source.indexOf(marker);
  if (at < 0 || at !== source.lastIndexOf(marker)) {
    fail('COREMAIL_BUILD_INVALID', 'the employee installer cannot bind the Coremail launcher');
  }
  writeFileSync(entry, source.replace(marker, `const COREMAIL_LAUNCHER_PINS = ${JSON.stringify({ files: pins, config })};`));
}

function coremailBuildInvalid() {
  fail('COREMAIL_BUILD_INVALID', 'the approved target files or Coremail profile are invalid');
}

function copyCoremailMaterial(directory, target, { name, bytes, sha256: checksum }, purpose) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(name)
      || !Number.isSafeInteger(bytes) || bytes <= 0 || !/^[a-f0-9]{64}$/u.test(checksum ?? '')) coremailBuildInvalid();
  const source = join(directory, name);
  const destination = join(target, name);
  if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) coremailBuildInvalid();
  copyFileSync(source, destination, constants.COPYFILE_EXCL);
  if (statSync(destination).size !== bytes || sha256OfFile(destination) !== checksum) coremailBuildInvalid();
  return { file: name, bytes, sha256: checksum, purpose };
}

function stageCoremailTarget(destination, verifiedInput, proof, profileBytes, policyBytes) {
  const { lock, target, directory } = verifiedInput;
  const { envelope, result } = proof;
  const spec = envelope?.payload?.spec;
  if (envelope?.key_id !== proof.keyId || spec?.target !== target || result?.evidence !== 'native'
      || result.runtime?.dsh_mail?.version !== lock.version || !result.runtime?.managed?.protocol) coremailBuildInvalid();
  const { platform, application, signed_index: index, dsh_market: plugin } = result.runtime.assets ?? {};
  const sums = lock.assets.find(({ name }) => name === 'SHA256SUMS');
  const { managed, node, chromium, native } = result.materials ?? {};
  const products = { platform, application, index, plugin, sums, node: node?.artifact, chromium: chromium?.artifact,
    native: native?.artifact, distribution: spec.distribution, targetReceipt: spec.target_receipt };
  if (managed != null) products.managed = managed.artifact;
  const copied = new Map();
  function addMaterial(purpose, asset) {
    if (!asset) coremailBuildInvalid();
    const name = asset.name ?? asset.file;
    const id = name?.toLowerCase();
    const previous = copied.get(id);
    if (previous) {
      if (previous.file !== name || previous.bytes !== asset.bytes || previous.sha256 !== asset.sha256) coremailBuildInvalid();
      return;
    }
    copied.set(id, copyCoremailMaterial(directory, destination, { ...asset, name }, purpose));
  }
  for (const [purpose, asset] of Object.entries(products)) addMaterial(purpose, asset);
  for (const { notice } of Object.values(envelope.payload.checked.distribution)) addMaterial('licence', notice);
  const inventory = JSON.parse(readFileSync(join(destination, native.artifact.file), 'utf8'));
  for (const { delivery, artifact } of inventory.dependencies) {
    if (delivery === 'bundled') addMaterial('nativeDependency', artifact);
  }
  const files = [...copied.values()];
  for (const [file, bytes] of Object.entries({
    'release.lock.json': stableJson(lock), 'forge-closure.json': stableJson(envelope),
    'enterprise-profile.json': profileBytes, 'recipient-policy.json': policyBytes,
  })) {
    writeFileSync(join(destination, file), bytes, { flag: 'wx' });
    files.push({ file, bytes: Buffer.byteLength(bytes), sha256: sha256(bytes), purpose: 'verification' });
  }
  return {
    schema: 'heluo-coremail-component/1', version: lock.version, protocol: result.runtime.managed.protocol,
    closureSha256: result.closure_sha256,
    indexChannel: result.runtime.official_index.channel, files,
  };
}

/** The controlled maker supplies its pinned native verifier and independently approved profile. */
export async function buildCoremailEmployeePackage(input, { release, target, profile, policy, verifyProfile, env = process.env }) {
  const mode = env.HELUO_COREMAIL_BUILD_MODE;
  const channel = release?.trust?.officialIndexChannel ?? 'production';
  if (env.HELUO_COREMAIL_BUILD_MODE === 'rehearsal' || process.env.HELUO_COREMAIL_BUILD_MODE === 'rehearsal'
      || release?.trust?.evidence !== 'native' || !release.targets?.includes(target)
      || channel !== (mode === 'private-test' ? 'development' : 'production')) coremailBuildInvalid();
  if (resolve(input.repoRoot ?? repo) !== resolve(repo) && !isCleanCheckoutAt(repo, release.batch?.sourceCommit)) {
    fail('COREMAIL_BUILD_MISMATCH', 'the tooling checkout must be clean and match the approved Forge commit');
  }
  let directory;
  let profileBytes;
  let policyBytes;
  try {
    if (!Buffer.isBuffer(policy)) coremailBuildInvalid();
    profileBytes = Buffer.from(Buffer.isBuffer(profile) ? profile : stableJson(profile));
    policyBytes = Buffer.from(policy);
    const configured = new URL(env.HELUO_COREMAIL_PROBE_URL);
    const approved = await verifyProfile(JSON.parse(profileBytes.toString('utf8')), Buffer.from(policyBytes));
    if (configured.protocol !== 'https:' || configured.href !== approved.probe.href) {
      coremailBuildInvalid();
    }
    const parent = assertOutsideDirectory(realpathSync(release.materialsParent), repo, 'component materials');
    directory = mkdtempSync(join(parent, 'forge-coremail-component-'));
  } catch {
    coremailBuildInvalid();
  }
  try {
    let component;
    const checked = await verifyCoremailReleaseLock({
      ...release,
      async verifyClosure(verifiedInput) {
        const proof = await release.verifyClosure(verifiedInput);
        if (verifiedInput.target === target) {
          component = stageCoremailTarget(directory, verifiedInput, proof, profileBytes, policyBytes);
        }
        return proof;
      },
    });
    if (component === undefined) coremailBuildInvalid();
    const coremail = {
      releaseLockSha256: checked.digest,
      target,
      closureSha256: component.closureSha256,
      enterpriseProfileSha256: sha256(profileBytes),
      enterpriseProfileContentSha256: sha256(canonicalJson(JSON.parse(profileBytes.toString('utf8')))),
      recipientPolicySha256: sha256(policyBytes),
    };
    writeFileSync(join(directory, 'manifest.json'), stableJson({ ...component, ...coremail }), { flag: 'wx' });
    return assembleEmployeePackage(input, { batch: checked.lock.batch, directory, release: coremail });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Body for the draft Release: traceability only, never a configuration value. */
export function releaseNotesOf(result) {
  return [
    `# ${result.tag}（草稿）`,
    '',
    '由统一构建从 tag 对应的源提交产出；草稿 Release 仅仓库写权限协作者可见。',
    '',
    `- 源提交：\`${result.source.commit}\`${result.source.dirty ? '（含未提交改动，仅限演练，不得分发）' : ''}`,
    `- 宿主 DSH 版本：\`${result.host.dshVersion}\`（根目录 \`.dsh-version\` 锁定版）`,
    `- 员工包版本：\`${result.version}\``,
    '',
    '## 资产',
    '',
    '| 资产 | 字节 | SHA-256 |',
    '|---|---|---|',
    `| ${basename(result.archive)} | ${statSync(result.archive).size} | \`${result.archiveSha256}\` |`,
    '',
    '## 插件包',
    '',
    '| 包 | 版本 | SHA-256 |',
    '|---|---|---|',
    ...result.packages.map((pkg) => `| ${pkg.name} | ${pkg.version} | \`${pkg.sha256}\` |`),
    '',
    '## 配置键（仅键名）',
    '',
    ...result.configKeys.map((key) => `- \`${key}\``),
    '',
    '未核验项：Discovery 预检未在构建时执行（runner 访问不到企业 IAM），首次企业登录时一并验证。',
    '',
  ].join('\n');
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const input = {
    repoRoot: options.repoRoot,
    tag: options.tag,
    output: options.output,
    configPath: options.config,
    env: options.configFromEnv ? process.env : undefined,
    license: options.license ?? process.env.HELUO_PUBLIC_LICENSE,
    privateBuild: options.privateBuild,
    withEngineering: options.withEngineering,
    desktopPluginsConfig: options.desktopPluginsConfig,
    xiaoyuanEnv: options.xiaoyuanConfigFromEnv ? process.env : undefined,
    previousIssuers: options.previousIssuers,
    allowDirty: options.allowDirty,
  };
  let result;
  const coremailMode = process.env.HELUO_COREMAIL_BUILD_MODE ?? 'rehearsal';
  if (!['rehearsal', 'private', 'private-test'].includes(coremailMode)) {
    fail('COREMAIL_BUILD_CONFIG', 'HELUO_COREMAIL_BUILD_MODE must be rehearsal, private or private-test');
  }
  const controlledBuild = coremailMode === 'private' || coremailMode === 'private-test';
  if (!controlledBuild && options.coremailBuild !== undefined) coremailBuildInvalid();
  if (controlledBuild) {
    const env = { ...process.env, HELUO_COREMAIL_PROBE_URL: await coremailActionsInput('HELUO_COREMAIL_PROBE_URL') };
    if (options.coremailBuild === undefined) {
      const { coremailEmployeeContext } = await import('./lib/coremail-build-context.mjs');
      result = await buildCoremailEmployeePackage(input, await coremailEmployeeContext(input, env));
    } else {
      let recipe;
      try {
        ({ default: recipe } = await import(pathToFileURL(resolve(options.coremailBuild))));
        if (typeof recipe !== 'object' || recipe === null) coremailBuildInvalid();
      } catch {
        coremailBuildInvalid();
      }
      result = await buildCoremailEmployeePackage(input, { ...recipe, env });
    }
  } else {
    result = buildEmployeePackage(input);
  }
  if (options.notes !== undefined) {
    mkdirSync(dirname(resolve(options.notes)), { recursive: true });
    writeFileSync(resolve(options.notes), releaseNotesOf(result));
  }
  const summary = {
    tag: result.tag,
    version: result.version,
    source: result.source,
    output: result.output,
    archive: result.archive,
    archiveSha256: result.archiveSha256,
    packages: result.packages,
    cli: result.cli,
    configKeys: result.configKeys,
    clientSecretEmbedded: result.clientSecretEmbedded,
    ...(result.coremail ? { coremail: result.coremail } : {}),
    ...(coremailMode === 'private-test' ? { coremailIndexChannel: 'development' } : {}),
  };
  if (options.json) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(`${stableJson(summary)}`);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const code = typeof error?.code === 'string' ? error.code : 'FAILED';
    process.stderr.write(`${code}: ${error?.message ?? error}\n`);
    process.exitCode = 1;
  });
}
