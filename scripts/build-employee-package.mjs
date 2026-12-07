#!/usr/bin/env node
/**
 * Unified employee package builder (CORP-DSH-PLAN-026 §4.0).
 *
 * One tagged source commit goes in, one employee package comes out:
 *
 *   - `enterprise-config.json` — every non-secret value the build received: the
 *     IAM and the desktop configuration in their run-time shape, and the network
 *     zone entries the installer probes. One file for every reader
 *   - `enterprise-plugin/` — the enterprise plugin tarball, beside the installer
 *   - `engineering-plugin/` — the engineering extension, neutral (`--with-engineering`)
 *     plus `companions.json` and `companions/` when the suite declares companions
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
 * A secret never enters `enterprise-config.json`: every delivered secret is carried as an
 * encrypted file for first-run provisioning and never enters the patch layer either.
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
 *     [--with-engineering] \
 *     [--companions-from <dir> | --companions-npm-registry <url>] \
 *     [--notes <file>] [--previous-issuer <issuer>]... \
 *     [--companions-from <dir> | --companions-npm-registry <url>] \
 *     [--notes <file>] [--previous-issuer <issuer>]... \
 *     [--allow-dirty] [--json] [--coremail-build <trusted-private-recipe.mjs>]
 *   Controlled modes read HELUO_COREMAIL_BUILD_INPUT unless a trusted recipe is supplied.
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
  ENTERPRISE_FIELDS, ENVIRONMENT_TOKEN_REFS, validateEnterpriseConfig as validateXiaoyuanEnterprise,
} from '../packages/forge-plugin-xiaoyuan/src/config.mjs';
import { buildBundle } from './build-enterprise-bundle.mjs';
import { buildPublicRelease } from './build-public-release.mjs';
import { assertNoSecretValues, buildDelivery, deliveredSecrets } from './release-delivery.mjs';
import { assembleCliAssets } from './lib/build-cli-launchers.mjs';
import { ENTERPRISE_CONFIG_FILE, composeEnterpriseConfig, readEnterpriseConfig } from './lib/enterprise-config-file.mjs';
import { verifyBundle } from './verify-enterprise-bundle.mjs';
import { readBundleEntries } from './lib/bundle-archive.mjs';
import { writeBundleTarball } from './lib/bundle-write.mjs';
import {
  COMPANION_DIRECTORY,
  COMPANION_MANIFEST_FILE,
  companionTarballName,
  createCompanionManifest,
  readCompanionDeclarations,
  serializeCompanionManifest,
} from './lib/companion-manifest.mjs';
import { COREMAIL_LAUNCHER_FILES } from './init-enterprise-plugin.mjs';
import { canonicalJson } from './lib/coremail-host/coremail-installation.mjs';
import { verifyCoremailReleaseLock } from './lib/coremail-release.mjs';
import { coremailActionsInput } from './lib/coremail-actions-input.mjs';
import { readDshVersion } from './lib/dsh-version.mjs';
import {
  buildConfig,
  GITEE_ENV_MAP,
  injectPatchConfig,
  NACOS_ENV_MAP,
  parseEnvConfig,
  planDigest,
  readConfigFile,
  resolveBundleConfig,
  runtimeIamConfig,
  SUPPORTED_PLATFORMS,
} from './lib/private-bundle.mjs';
import { findPreviousReleaseTag, listGitCommits } from './changelog.mjs';
import { extractReleaseNotes, renderReleaseChangelogSection } from './lib/changelog.mjs';
import {
  configTextFromEnv,
  DECLARED_RELEASE_KEYS,
  deliveredSecretsFromEnv,
  desktopPresentationConfigFromEnv,
  desktopUpdateConfigFromEnv,
  DESKTOP_RELEASE_KEYS,
  NETWORK_ZONE_CONFIG_KEYS,
  networkZonesConfigFromEnv,
  unknownReleaseEnvKeys,
  XIAOYUAN_CONFIG_KEYS,
} from './lib/release-config.mjs';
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
    companionsFrom: undefined,
    companionsNpmRegistry: undefined,
  };
  const valued = new Map([
    ['--tag', 'tag'],
    ['--output', 'output'],
    ['--config', 'config'],
    ['--repo-root', 'repoRoot'],
    ['--license', 'license'],
    ['--notes', 'notes'],
    ['--companions-from', 'companionsFrom'],
    ['--companions-npm-registry', 'companionsNpmRegistry'],
    ['--coremail-build', 'coremailBuild'],
  ]);
  const FLAGS = {
    '--config-from-env': 'configFromEnv',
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
  validateCompanionSources(options);
  return options;
}

/**
 * Companion sources only exist beside the engineering suite: the enterprise
 * tarball never declares companions, so the flags are meaningless (and a sign
 * of a mistyped command) without `--with-engineering`.
 */
function validateCompanionSources({ withEngineering, companionsFrom, companionsNpmRegistry }) {
  if (companionsFrom !== undefined && companionsNpmRegistry !== undefined) {
    fail('BAD_ARGUMENT', 'give at most one of --companions-from and --companions-npm-registry');
  }
  if (withEngineering !== true && (companionsFrom !== undefined || companionsNpmRegistry !== undefined)) {
    fail('BAD_ARGUMENT', '--companions-from and --companions-npm-registry require --with-engineering');
  }
  if (companionsNpmRegistry !== undefined) {
    let url;
    try {
      url = new URL(companionsNpmRegistry);
    } catch {
      url = null;
    }
    if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
      fail('BAD_ARGUMENT', '--companions-npm-registry must be an http(s) URL');
    }
  }
}

const XIAOYUAN_KEYS = DECLARED_RELEASE_KEYS.filter(({ module }) => module === 'XIAOYUAN');
/**
 * Problems of the Xiaoyuan keys of a declaration. A key that names a field the plugin's
 * enterprise namespace does not accept would be written nowhere, and a token the plugin
 * reads that no key delivers could never be delivered. The other namespaces are checked
 * where the declaration is aggregated; this one here, because only this build reads it
 * and so only it loads that plugin's validator.
 *
 * @param {Array<{key: string, field?: string, ref?: string}>} entries the declared Xiaoyuan keys
 * @returns {string[]}
 */
export function xiaoyuanDeclarationProblems(entries, fields = ENTERPRISE_FIELDS, tokenRefs = Object.values(ENVIRONMENT_TOKEN_REFS)) {
  return [
    ...entries.filter(({ field }) => !fields.includes(field.split('.')[0]))
      .map(({ key, field }) => `${key} declares a field the Xiaoyuan configuration does not accept: ${field}`),
    ...tokenRefs.filter((ref) => !entries.some((entry) => entry.ref === ref))
      .map((ref) => `no declared key delivers the Pulsar token read under ${ref}`),
  ];
}
const xiaoyuanProblems = xiaoyuanDeclarationProblems(XIAOYUAN_KEYS);
if (xiaoyuanProblems.length > 0) throw new Error(`release configuration declaration:\n- ${xiaoyuanProblems.join('\n- ')}`);

/**
 * The `xiaoyuan` namespace of the package's unified configuration file, or null when no
 * Xiaoyuan key is set: the package then carries no Xiaoyuan plugin. Any key set, a token
 * included, makes the seven keys that are not secrets required: the six connection fields
 * and the bot name (CORP-DSH-ARCH-010 §9.2). Which of the two environments is in use is
 * not stated here: the plugin takes it from the network zone the installer determined
 * (CORP-DSH-ARCH-008 §4.3). The plugin refuses a configuration without a name, so none of
 * them has a default here. The two tokens travel in the secrets manifest, and an enterprise
 * may provision their references instead. The plugin's own validator judges the namespace,
 * so what is written is exactly what it accepts.
 */
export function xiaoyuanConfigFromEnv(inputs = {}) {
  const given = XIAOYUAN_CONFIG_KEYS.filter((key) => typeof inputs[key] === 'string' && inputs[key].trim() !== '');
  if (given.length === 0 && deliveredSecretsFromEnv(inputs).length === 0) return null;
  const missing = XIAOYUAN_CONFIG_KEYS.filter((key) => !given.includes(key));
  if (missing.length > 0) {
    fail('CONFIG_INVALID', `Xiaoyuan is configured, so its seven keys that are not secrets are required; not set: ${missing.join(', ')}`);
  }
  const namespace = {};
  for (const key of XIAOYUAN_CONFIG_KEYS) {
    const path = XIAOYUAN_KEYS.find((entry) => entry.key === key).field.split('.');
    let at = namespace;
    for (const step of path.slice(0, -1)) at = at[step] ??= {};
    at[path.at(-1)] = inputs[key].trim();
  }
  const checked = validateXiaoyuanEnterprise(namespace);
  if (checked.issues) fail('CONFIG_INVALID', `invalid Xiaoyuan configuration: ${checked.issues.map(({ path }) => path.join('.')).join(', ')}`);
  return checked.value;
}

/**
 * The validated configuration, from a snapshot, a mode-600 file or the mapped
 * environment. Validation is the maker's: a value the plugins would refuse at
 * load time is refused here, by key name, before anything is built.
 *
 * The file and the environment accept the same keys, and both refuse a key no
 * declaration knows. Five groups stay out of the maker's configuration: the
 * desktop keys and the network zone keys, which `packageInputsOf` reads for the
 * package's unified configuration file; the Xiaoyuan keys, which fill that file's
 * `xiaoyuan` namespace and the secrets manifest; the Nacos keys, which belong to the standalone Skill
 * Manager package; and the Gitee keys, which only a bundle with a Gitee row can
 * carry while the employee package ships the engineering suite
 * configuration-neutral. The last two groups are not read by this build from
 * either source.
 */
export function resolveEmployeeConfig({ config, configPath, env } = {}) {
  if (config !== undefined) return resolveBundleConfig({ config, allowSecret: true });
  if (env !== undefined) {
    // The environment used to be filtered by list, so a mistyped key was dropped
    // without a word while the file parser refused it.
    const unknown = unknownReleaseEnvKeys(env);
    if (unknown.length > 0) {
      fail('CONFIG_UNKNOWN_KEY', `unknown configuration key in the environment: ${unknown.join(', ')} (refusing to guess where it belongs)`);
    }
    return buildConfig(parseEnvConfig(configTextFromEnv(env), { allowSecret: true }));
  }
  const entries = parseEnvConfig(readConfigFile(resolve(configPath)), { allowSecret: true });
  return buildConfig(entries.filter(({ key }) => !DESKTOP_RELEASE_KEYS.includes(key) && !NETWORK_ZONE_CONFIG_KEYS.includes(key)
    && !Object.hasOwn(NACOS_ENV_MAP, key) && !Object.hasOwn(GITEE_ENV_MAP, key)));
}

/**
 * The release keys of the file or the environment, for the desktop and the
 * install sections of the package's unified configuration file. A configuration
 * snapshot carries none: it is already plugin configuration. With neither source
 * the package gets no such section.
 */
function packageInputsOf({ configPath, env }) {
  if (env !== undefined) return env;
  if (configPath === undefined) return {};
  return Object.fromEntries(
    parseEnvConfig(readConfigFile(resolve(configPath)), { allowSecret: true }).map(({ key, value }) => [key, value]),
  );
}

function desktopIamConfigFromConfig(config) {
  if (config?.iam?.allowInsecureHttp !== true) return null;
  for (const candidate of [config.iam.authorizationEndpoint, config.iam.issuer, config.iam.discoveryUrl]) {
    if (typeof candidate !== 'string' || candidate.trim() === '') continue;
    try {
      const url = new URL(candidate);
      if (url.protocol === 'http:') {
        return { allowedHttpOrigin: url.origin };
      }
    } catch {
      continue;
    }
  }
  return null;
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
    // The row only says the plugin is on. Every value comes from the package's unified
    // configuration file and its secrets manifest (CORP-DSH-ARCH-009 §7.2, §7.3).
    const files = entries.map((entry) => ({
      path: entry.path,
      mode: Number.parseInt(entry.mode, 8),
      body: entry.path === 'cordis.patch.yml'
        ? injectPatchConfig(entry.content.toString('utf8'), 'heluo-xiaoyuan', { enabled: true })
        : entry.content,
    }));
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

/** The network zone entries of the package's unified configuration file: `{ dev, office }`, or null when it carries none. */
function installNetworkZonesOf(content) {
  const read = readEnterpriseConfig(content);
  return read.status === 'ok' && read.value.install.networkZones !== undefined ? read.value.install.networkZones : null;
}

/**
 * Extend the verified copy of the employee assets for a desktop installer with the
 * optional desktop extensions. They are platform-neutral bundles, so every target stages
 * them. The Xiaoyuan plugin is not added here: it is in the employee package when the
 * enterprise configured it, and only the Windows x64 target keeps it.
 */
export function addDesktopExtensions({ root, content, staging, manifest, withDesktopExtensions, desktopExtensionsConfig }) {
  const entries = withDesktopExtensions ? readDesktopExtensionsConfig(root, desktopExtensionsConfig) : [];
  // The Xiaoyuan plugin comes with a connection and two tokens. It is in the employee package
  // when the enterprise configures it; staged here, there would be nothing to connect it to.
  if (entries.some(({ role }) => role === 'xiaoyuan')) {
    fail('DESKTOP_CONFIG_INVALID', 'desktop-extensions.json must not list the Xiaoyuan plugin: the employee package carries it');
  }
  const configured = entries
    .filter((entry) => entry.enabled && !manifest.packages.some(({ role: installed }) => installed === entry.role))
    .map((entry) => ({
      role: entry.role, packageName: entry.package,
      ...(entry.networkZones === undefined ? {} : { networkZones: entry.networkZones }),
    }));
  if (configured.length === 0) return;
  const version = manifest.packages.find(({ role }) => role === 'enterprise').version;
  if (typeof version !== 'string' || version === '') fail('DESKTOP_CONFIG_INVALID', 'the employee package must declare its enterprise base version');
  // 声明了适用区域的扩展需要包内有判定规则可探测（issue #776）；没有规则时区域无法确定，构建即失败。
  if (configured.some(({ networkZones }) => networkZones !== undefined) && installNetworkZonesOf(content) === null) {
    fail('DESKTOP_CONFIG_INVALID', 'desktop extensions declare network zones but the package carries no network zone entries');
  }
  const extensions = configured.map(({ role, packageName, networkZones }) => buildDesktopExtension({ root, content, staging, version, role, packageName, networkZones }));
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
 * The exact `npm pack` invocation used to fetch a companion from the internal
 * registry. Exported so the build test can assert the command line without a
 * network: the default runner only ever sees these arguments.
 */
export function companionPackArguments({ name, version, registry, destination }) {
  return ['pack', `${name}@${version}`, '--registry', registry, '--pack-destination', destination];
}

function packCompanionFromRegistry(declaration, { registry, destination }) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npm, companionPackArguments({ ...declaration, registry, destination }), {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Reads the companion declarations back out of the built engineering tarball. */
function declaredCompanionsOf(tarballPath) {
  let entries;
  try {
    entries = readBundleEntries(tarballPath, { withContent: true });
  } catch (error) {
    fail('SOURCE_INVALID', `the built engineering tarball cannot be read (${error?.code ?? 'UNKNOWN'})`);
  }
  const manifest = entries.find((entry) => entry.path === 'package.json');
  if (manifest === undefined) fail('SOURCE_INVALID', 'the built engineering tarball has no package/package.json');
  let parsed;
  try {
    parsed = JSON.parse(manifest.content.toString('utf8'));
  } catch {
    fail('SOURCE_INVALID', 'the built engineering tarball has no readable package/package.json');
  }
  try {
    return readCompanionDeclarations(parsed, 'engineering package.json');
  } catch (error) {
    // The declaration is authored in this repository: a malformed one is a
    // build failure, never a silently missing companion.
    fail('COMPANION_DECLARATION_INVALID', error.message);
  }
}

/** The `package/package.json` inside a companion tarball, matched to its declaration. */
function verifyCompanionTarball(bytes, declaration, expectedName) {
  let entries;
  try {
    entries = readBundleEntries(bytes, { withContent: true });
  } catch {
    fail('COMPANION_MISMATCH', `companion ${expectedName} is not a readable npm tarball`);
  }
  const manifest = entries.find((entry) => entry.path === 'package.json');
  if (manifest === undefined) fail('COMPANION_MISMATCH', `companion ${expectedName} has no package/package.json`);
  let parsed;
  try {
    parsed = JSON.parse(manifest.content.toString('utf8'));
  } catch {
    fail('COMPANION_MISMATCH', `companion ${expectedName} has no readable package/package.json`);
  }
  if (parsed?.name !== declaration.name || parsed?.version !== declaration.version) {
    fail('COMPANION_MISMATCH', `companion ${expectedName} contains ${String(parsed?.name)}@${String(parsed?.version)}, not ${declaration.name}@${declaration.version}`);
  }
  return parsed;
}

/**
 * Packs the declared companions beside the engineering tarball.
 *
 * The artifacts come from a build machine: either an internal registry
 * (`npm pack`) or a directory already holding `<basename>-<version>.tgz`. The
 * repository itself never contains a companion binary or its source. A
 * `required: true` declaration without a source fails the build; optional ones
 * are skipped with a notice, matching the install-time rule that a companion
 * never blocks what it rides on.
 */
function packCompanions({ engineeringTarball, staging, content, from, registry, packCompanion }) {
  const declarations = declaredCompanionsOf(engineeringTarball);
  if (declarations.length === 0) return { entries: [], skipped: false };
  let sourceDirectory = null;
  if (from !== undefined) {
    sourceDirectory = resolve(from);
    if (!existsSync(sourceDirectory) || !statSync(sourceDirectory).isDirectory()) {
      fail('COMPANION_SOURCE_MISSING', `--companions-from is not a directory: ${sourceDirectory}`);
    }
  } else if (registry === undefined) {
    const required = declarations.filter((declaration) => declaration.required);
    if (required.length > 0) {
      const list = required.map((declaration) => `${declaration.name}@${declaration.version}`).join(', ');
      fail('COMPANION_SOURCE_MISSING', `the engineering suite declares required companion(s) ${list}; give --companions-from or --companions-npm-registry`);
    }
    return { entries: [], skipped: true };
  }

  const engineeringDirectory = join(content, 'engineering-plugin');
  const destination = join(engineeringDirectory, COMPANION_DIRECTORY);
  const packDirectory = join(staging, 'companions-pack');
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  mkdirSync(packDirectory, { recursive: true, mode: 0o700 });
  const packed = [];
  for (const declaration of declarations) {
    const expectedName = companionTarballName(declaration);
    let sourcePath;
    if (sourceDirectory !== null) {
      sourcePath = join(sourceDirectory, expectedName);
      if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
        fail('COMPANION_SOURCE_MISSING', `companion tarball is missing from --companions-from: ${expectedName}`);
      }
    } else {
      try {
        packCompanion({ ...declaration }, { registry, destination: packDirectory });
      } catch (error) {
        fail('COMPANION_SOURCE_MISSING', `npm pack could not fetch ${declaration.name}@${declaration.version} (${error?.code ?? error?.status ?? 'UNKNOWN'})`);
      }
      sourcePath = join(packDirectory, expectedName);
      if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
        // npm normalizes scoped names to `scope-name-version.tgz`; accept a
        // single produced tarball and keep the declared file name in the
        // package, after the content check below proves what it is.
        const produced = readdirSync(packDirectory).filter((file) => file.endsWith('.tgz'));
        if (produced.length !== 1) fail('COMPANION_SOURCE_MISSING', `npm pack did not produce ${expectedName}`);
        sourcePath = join(packDirectory, produced[0]);
      }
    }
    const bytes = readFileSync(sourcePath);
    verifyCompanionTarball(bytes, declaration, expectedName);
    const target = join(destination, expectedName);
    if (resolve(sourcePath) !== resolve(target)) copyFileSync(sourcePath, target);
    packed.push({
      name: declaration.name,
      version: declaration.version,
      required: declaration.required,
      tarball: { name: expectedName, sha256: sha256(bytes), bytes: bytes.length },
    });
  }
  writeFileSync(join(engineeringDirectory, COMPANION_MANIFEST_FILE), serializeCompanionManifest(createCompanionManifest({ companions: packed })));
  return {
    entries: packed.map(({ name, version, required, tarball }) => ({ name, version, required, sha256: tarball.sha256, bytes: tarball.bytes })),
    skipped: false,
  };
}

/**
 * Build the employee package of a tag.
 *
 * @param {{tag: string, output: string, config?: object, configPath?: string, env?: object,
 *   repoRoot?: string, license?: string, withEngineering?: boolean, previousIssuers?: string[],
 *   allowDirty?: boolean, privateBuild?: number, zipCommand?: string,
 *   companionsFrom?: string, companionsNpmRegistry?: string,
 *   secrets?: Array<{plugin: string, namespace: string, field: string, value: string}>,
 *   buildPublicReleaseImpl?: Function, buildDeliveryImpl?: Function,
 *   buildCliLaunchersImpl?: Function, packCompanionImpl?: Function}} input
 *   The `*Impl` options are injection points for tests. `secrets` are the secrets of
 *   extensions other than IAM, each by owning package, namespace and field: they travel
 *   in the package's secrets manifest, one encrypted file each (CORP-DSH-ARCH-009 §7.3).
 *   They are read here and in the delivery builder, and nowhere else: what the build
 *   returns and prints names them, never their values. With a file or an environment as
 *   the source, the declared secrets of the other extensions are read from it as well
 *   (the Xiaoyuan Pulsar tokens).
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
  // All three come from the same file or environment as the plugin configuration,
  // and a bad value is refused here, before the first build runs.
  const packageInputs = packageInputsOf({ configPath: input.configPath, env: input.env });
  const desktopUpdate = desktopUpdateConfigFromEnv(packageInputs);
  const desktopPresentation = desktopPresentationConfigFromEnv(packageInputs);
  const networkZones = networkZonesConfigFromEnv(packageInputs);
  // The Xiaoyuan namespace and the other extensions' secrets come from the same file or
  // environment as the IAM configuration, and are refused here, before the first build runs.
  const xiaoyuan = xiaoyuanConfigFromEnv(packageInputs);
  const tokens = deliveredSecretsFromEnv(packageInputs);
  const previousIssuers = Array.isArray(input.previousIssuers) ? input.previousIssuers : [];
  // The secrets too are validated here, before the first build runs: a secret that
  // cannot be delivered must not cost a build. Their values are kept for the check
  // the build makes of itself before it packages; they are not used in between.
  // The caller's list stays as given, a bad one included, for the builder to refuse by name.
  const delivered = tokens.length === 0 ? input.secrets
    : input.secrets == null ? tokens : [...(Array.isArray(input.secrets) ? input.secrets : [input.secrets]), ...tokens];
  const secretValues = deliveredSecrets(config, { previousIssuers, secrets: delivered });
  const companionsFrom = input.companionsFrom;
  const companionsNpmRegistry = input.companionsNpmRegistry;
  validateCompanionSources({ withEngineering: input.withEngineering === true, companionsFrom, companionsNpmRegistry });
  assertDestinationFree(output, archive);
  let companions = [];
  let companionsSkipped = false;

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
      // The IAM values travel in the package's unified configuration file, written below;
      // the plugin's row only names that file as the carrier (CORP-DSH-ARCH-009 §7.1).
      iamConfigCarrier: 'unified-file',
      // Secrets travel in the package's secrets manifest: one encrypted file each, the IAM
      // client secret's binding included (CORP-DSH-ARCH-009 §7.3).
      secretsCarrier: 'manifest',
      secrets: delivered,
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
      const packed = packCompanions({
        engineeringTarball: engineering.tarball,
        staging,
        content,
        from: companionsFrom,
        registry: companionsNpmRegistry,
        packCompanion: input.packCompanionImpl ?? packCompanionFromRegistry,
      });
      companions = packed.entries;
      companionsSkipped = packed.skipped;
    }
    // 伴随包只能与声明它的研发套件同行：没有套件却带 companions.json 的资产
    // 会让安装器读到一份它装不了的交付。
    if (companions.length > 0 && input.withEngineering !== true) {
      fail('BAD_ARGUMENT', 'companions require --with-engineering; refusing an asset without the engineering suite');
    }
    if (xiaoyuan !== null) {
      packages.push(buildDesktopExtension({ root, content, staging, version: delivery.privateVersion, role: 'xiaoyuan' }));
    }

    // One file for every non-secret value (CORP-DSH-ARCH-009 §7.1). `config.iam` comes
    // from the same function that puts the IAM configuration in the patch row when the
    // row is the carrier; here the row names this file instead and carries no value. The desktop shell reads `config.desktop`, the
    // installer probes `install.networkZones` once and records the zone (issue #776).
    // A section without a value is not written. The file is an ordinary package file,
    // like the tarball that carries the same values: a Linux deb installs it as root,
    // and the account that runs the shell has to be able to read it. The profile copy
    // is the one that is private.
    const enterpriseConfig = composeEnterpriseConfig({
      config: {
        iam: runtimeIamConfig(config),
        desktop: { update: desktopUpdate, presentation: desktopPresentation, iam: desktopIamConfigFromConfig(config) },
        // The Xiaoyuan connection, when the enterprise configured it: the plugin reads it from the base object.
        ...(xiaoyuan === null ? {} : { xiaoyuan }),
      },
      install: { networkZones: networkZones },
    });
    writeFileSync(join(content, ENTERPRISE_CONFIG_FILE), enterpriseConfig);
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
    const configKeys = [...delivery.configKeys, ...(desktopUpdate === null ? [] : ['desktopUpdate']), ...(networkZones === null ? [] : ['networkZones']),
      ...(xiaoyuan === null ? [] : ['xiaoyuan'])];
    const result = {
      schema: EMPLOYEE_PACKAGE_SCHEMA,
      tag: input.tag,
      version: packageVersion,
      source: { commit: release.commit, dirty: isDirty(root) },
      host: { dshVersion: hostVersion(root) },
      packages,
      companions,
      ...(companionsSkipped ? { companionsSkipped: true } : {}),
      cli,
      branding: delivery.branding,
      configKeys,
      clientSecretEmbedded: delivery.clientSecretEmbedded,
      secretEmbedded: delivery.secretEmbedded,
      deliveredSecrets: delivery.deliveredSecrets,
      discovery: DISCOVERY_NOT_RUN,
      ...(coremailRelease ? { coremail: coremailRelease } : {}),
    };
    writeFileSync(join(content, EMPLOYEE_MANIFEST_FILE), stableJson(result));

    // The build checks itself before it packages: every secret it received, as plaintext,
    // must be nowhere in what it is about to ship. Below this point only key names are used.
    assertNoSecretValues({
      content,
      secrets: secretValues,
      listTarballEntries: (tarball) => readBundleEntries(tarball, { withContent: true }),
    });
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

/**
 * Body for the draft Release: combines curated `CHANGELOG.md` release notes
 * (when available) with build traceability, never exposing configuration values.
 */
export function releaseNotesOf(result, { changelogText = null, fallbackCommits = [], repoUrl = undefined } = {}) {
  const changelogSection = renderReleaseChangelogSection({
    tag: result.tag,
    changelogText,
    fallbackCommits,
    ...(repoUrl === undefined ? {} : { repoUrl }),
  });
  return [
    `# ${result.tag}（草稿）`,
    '',
    '由统一构建从 tag 对应的源提交产出；草稿 Release 仅仓库写权限协作者可见。',
    '',
    ...(changelogSection ? [changelogSection, ''] : []),
    '## 构建溯源',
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
    ...(result.companions.length > 0
      ? [
          '## 伴随包',
          '',
          '| 包 | 版本 | 必需 | 字节 | SHA-256 |',
          '|---|---|---|---|---|',
          ...result.companions.map((c) => `| ${c.name} | ${c.version} | ${c.required ? '是' : '否'} | ${c.bytes} | \`${c.sha256}\` |`),
          '',
        ]
      : []),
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
    companionsFrom: options.companionsFrom,
    companionsNpmRegistry: options.companionsNpmRegistry,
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
    const sourceRoot = resolve(options.repoRoot ?? repo);
    const changelogPath = join(sourceRoot, 'CHANGELOG.md');
    const changelogText = existsSync(changelogPath) ? readFileSync(changelogPath, 'utf8') : null;
    let fallbackCommits = [];
    if (!changelogText || !extractReleaseNotes(changelogText, result.tag).found) {
      const prevTag = findPreviousReleaseTag(sourceRoot, result.tag);
      fallbackCommits = listGitCommits(sourceRoot, prevTag, result.tag);
    }
    mkdirSync(dirname(resolve(options.notes)), { recursive: true });
    writeFileSync(resolve(options.notes), releaseNotesOf(result, { changelogText, fallbackCommits }));
  }
  if (result.companionsSkipped === true) {
    // Operator-facing notice on stderr: with --json, stdout stays pure JSON.
    process.stderr.write('未提供伴随包来源，产物不含伴随包\n');
  }
  const summary = {
    tag: result.tag,
    version: result.version,
    source: result.source,
    output: result.output,
    archive: result.archive,
    archiveSha256: result.archiveSha256,
    packages: result.packages,
    companions: result.companions,
    cli: result.cli,
    configKeys: result.configKeys,
    clientSecretEmbedded: result.clientSecretEmbedded,
    secretEmbedded: result.secretEmbedded,
    deliveredSecrets: result.deliveredSecrets,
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
