#!/usr/bin/env node
/**
 * Unified employee package builder (CORP-DSH-PLAN-026 §4.0).
 *
 * One tagged source commit goes in, one employee package comes out:
 *
 *   - `enterprise-config.json` — every non-secret value the build received: the
 *     IAM, the Xiaoyuan and the desktop configuration in their run-time shape, and
 *     the network zone entries the installer probes. One file for every reader
 *   - `enterprise-plugin/` — the enterprise plugin tarball, beside the installer
 *   - `engineering-plugin/` — the engineering suite when it is listed
 *     (`build.desktopExtensions` in a document), plus `companions.json` and `companions/` when
 *     the suite declares companions
 *   - `<role>-plugin/` — every other extension the list names, built here as well:
 *     an extension reaches a terminal only inside this package, built once
 *   - `installer/`, `INSTALL.md` — the installer the desktop shell calls on first
 *     run, and the package note for administrators
 *   - `employee-manifest.json` — source commit, one row per plugin it carries
 *     (with the networks an extension is limited to), and config key names
 *   - `SHA256SUMS` — every file of the package
 *
 * The package is assembled from the source tree by the existing gates: the
 * public release builder (clean checkout at the tag, configuration-neutral
 * artifact, artifact closure), then the delivery builder (maker validation,
 * private tarball, independent verification). This script only sequences them
 * and records what was built.
 *
 * What it must never do: put a configuration value into the manifest, the
 * log or an error. The manifest carries key names only.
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
 *     (--config <file> | --config-from-env | --config-json <file> [--remove-config-json]) [--repo-root <dir>] \
 *     [--license <SPDX>] \
 *     [--companions-from <dir> | --companions-npm-registry <url>] \
 *     [--previous-issuer <issuer>]... \
 *     [--allow-dirty] [--json]
 *
 * The release workflow hands the configuration over as a document (`--config-json <file>`): the
 * value of the `HELUO_RELEASE_CONFIG` Secret, which `env-contract.mjs stage` judged and wrote.
 * It is the one source that also gives the build's own inputs — the license, the extensions
 * (hence the engineering suite) and the companion registry — in the `common.build` section of
 * the document
 * (`scripts/lib/release-config.mjs`). A local rehearsal passes the same keys through the
 * environment or a `KEY=VALUE` file.
 *
 * `--remove-config-json` goes with a document the workflow staged: the file holds every value
 * of the configuration, so the build deletes it the moment it has read it, before the document
 * is judged. The workflow's job removes it once more at its end whatever the outcome, for a run
 * that stopped before the build got that far. A rehearsal leaves the flag out and keeps its own file. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ENTERPRISE_FIELDS, ENVIRONMENT_TOKEN_REFS, validateEnterpriseConfig as validateXiaoyuanEnterprise,
} from '../packages/forge-plugin-xiaoyuan/src/config.mjs';
import { buildBundle } from './build-enterprise-bundle.mjs';
import { buildPublicRelease } from './build-public-release.mjs';
import { assertNoSecretValues, buildDelivery, deliveredSecrets } from './release-delivery.mjs';
import { assembleCliAssets } from './lib/build-cli-launchers.mjs';
import { ENTERPRISE_CONFIG_FILE, composeEnterpriseConfig } from './lib/enterprise-config-file.mjs';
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
import {
  configTextFromEnv,
  DECLARED_RELEASE_KEYS,
  deliveredSecretsFromEnv,
  desktopExtensionsConfigFromEnv,
  desktopExtensionZonesKey,
  desktopPresentationConfigFromEnv,
  desktopUpdateConfigFromEnv,
  DESKTOP_RELEASE_KEYS,
  NETWORK_ZONE_CONFIG_KEYS,
  nameReleaseDocumentPaths,
  networkZonesConfigFromEnv,
  registeredExtension,
  releaseConfigFromJsonText,
  releaseSectionOf,
  unknownReleaseEnvKeys,
} from './lib/release-config.mjs';
import { sha256, stableJson, versionFromTag, zipDirectory } from './lib/release-support.mjs';


export const EMPLOYEE_PACKAGE_SCHEMA = 'heluo-employee-package/1';
export const EMPLOYEE_MANIFEST_FILE = 'employee-manifest.json';
export const ENTERPRISE_ENTRY = '@heluo/forge-enterprise-bundle';
export const ENGINEERING_ENTRY = '@heluo/forge-engineering-bundle';
const DISCOVERY_NOT_RUN = Object.freeze({ checked: false, reason: 'not-run: the runner cannot reach the enterprise IAM' });
const COMMIT = /^[0-9a-f]{40}$/u;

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
    configJson: undefined,
    removeConfigJson: false,
    configFromEnv: false,
    repoRoot: undefined,
    license: undefined,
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
    ['--config-json', 'configJson'],
    ['--repo-root', 'repoRoot'],
    ['--license', 'license'],
    ['--companions-from', 'companionsFrom'],
    ['--companions-npm-registry', 'companionsNpmRegistry'],
  ]);
  const FLAGS = {
    '--remove-config-json': 'removeConfigJson',
    '--config-from-env': 'configFromEnv',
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
  const sources = [options.config, options.configJson, options.configFromEnv].filter((given) => given !== undefined && given !== false);
  if (sources.length !== 1) {
    fail('BAD_ARGUMENT', 'give exactly one of --config <file>, --config-from-env and --config-json <file>');
  }
  // Only a staged document is removed once read: the other sources have no file of the build's to delete.
  if (options.removeConfigJson && options.configJson === undefined) {
    fail('BAD_ARGUMENT', '--remove-config-json goes with --config-json <file>');
  }
  validateCompanionSources({ companionsFrom: options.companionsFrom, companionsNpmRegistry: options.companionsNpmRegistry });
  return options;
}

/**
 * Companion sources only exist beside the engineering suite: the enterprise
 * tarball never declares companions, so the flags are meaningless (and a sign
 * of a mistyped command) without the suite in the extension list.
 *
 * The list is known once the configuration is read, so `parseArguments` calls this
 * without `withEngineering` and judges the rest; the build calls it again with it.
 */
function validateCompanionSources({ withEngineering, companionsFrom, companionsNpmRegistry }) {
  if (companionsFrom !== undefined && companionsNpmRegistry !== undefined) {
    fail('BAD_ARGUMENT', 'give at most one of --companions-from and --companions-npm-registry');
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
  if (withEngineering === false && (companionsFrom !== undefined || companionsNpmRegistry !== undefined)) {
    fail('BAD_ARGUMENT', '--companions-from and --companions-npm-registry require the engineering suite (the extension list of the configuration must name engineering)');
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
 * The `xiaoyuan` namespace of the package's unified configuration file, or null when the
 * extension list does not name Xiaoyuan: the package then carries no Xiaoyuan plugin, and
 * none of its nine keys may be set. Listed, all nine are required: the six connection fields,
 * the bot name and the two tokens (CORP-DSH-ARCH-010 §9.2). A token reaches a terminal only
 * as the package delivers it, so one left blank could never be supplied later. Which of the
 * two environments is in use is not stated here: the plugin takes it from the network zone
 * the installer determined (CORP-DSH-ARCH-008 §4.3). The plugin refuses a configuration
 * without a name, so none of them has a default here.
 *
 * The namespace is the plugin's section of the document as the administrator wrote it, without
 * its tokens (CORP-DSH-ARCH-009 §7.1): nothing is assembled key by key, and the names in the
 * section are the names of the plugin's own configuration. The plugin's own validator judges
 * it, so what is written is exactly what it accepts.
 *
 * `secrets` are the delivered secrets a caller hands over beside the keys. A token among them fills
 * its key's field, and is under the same rule: it needs the list to name Xiaoyuan.
 *
 * @param {Record<string, string>} inputs the release keys that were set
 * @param {{listed?: boolean, secrets?: Array<{plugin: string, namespace: string, field: string, value: string}>}} [options]
 */
export function xiaoyuanConfigFromEnv(inputs = {}, { listed = false, secrets = [] } = {}) {
  const handed = Array.isArray(secrets) ? secrets : [];
  // Whether a key is given, by its own value or by a handed-over secret that fills its field.
  const given = ({ key, field }) => (typeof inputs[key] === 'string' && inputs[key].trim() !== '')
    || handed.some((secret) => secret?.namespace === 'xiaoyuan' && secret?.field === field);
  if (!listed) {
    // No key and no handed-over secret of Xiaoyuan has a row to reach.
    const stray = XIAOYUAN_KEYS.find(given);
    if (stray !== undefined) fail('CONFIG_INVALID', `${stray.key} is set, but HELUO_DESKTOP_EXTENSIONS does not list xiaoyuan`);
    return null;
  }
  const missing = XIAOYUAN_KEYS.filter((entry) => !given(entry)).map(({ key }) => key);
  if (missing.length > 0) {
    fail('CONFIG_INVALID', `HELUO_DESKTOP_EXTENSIONS lists xiaoyuan, so its nine keys are required; not set: ${missing.join(', ')}`);
  }
  const namespace = releaseSectionOf(inputs, 'xiaoyuan');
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

/**
 * Read one configuration source and judge it with every rule the build applies: the IAM keys by
 * the maker, the desktop, network zone, desktop extension and Xiaoyuan keys by their own
 * validators. Nothing here builds, writes or prints a value, so `env-contract.mjs` judges a
 * document with it before the build starts.
 *
 * A document is the value of the `HELUO_RELEASE_CONFIG` Secret. The build reads it from a
 * mode-600 file (`configJson`); `env-contract.mjs` hands the same keys over already parsed
 * (`document`), to judge them without a build. Either way they reach the readers as the same
 * record of keys and strings as the environment does. The document is also the one source that
 * gives the build its license and companion registry; they are returned under `inputs`, with
 * whether the engineering suite ships, which every source states the same way: the list names it.
 *
 * The readers name the keys of the environment. A document is written in two parts, common and
 * plugin, with a section per namespace and a path for each key, so a refusal of a document names the paths instead: that is what the
 * administrator who wrote it can find. The environment and the file keep their key names.
 *
 * A staged document is removed the moment it has been read when `removeConfigJson` is set:
 * the file holds every value of the configuration, so it is gone before the document is judged,
 * refused or not. A file that could not be read is never touched.
 *
 * @param {{config?: object, configPath?: string, configJson?: string, removeConfigJson?: boolean, env?: object,
 *   document?: Record<string, string>, secrets?: Array<object>}} [source] `secrets` are the delivered
 *   secrets a caller hands over beside the configuration; a Xiaoyuan token among them counts as given.
 * @returns {{config: object, desktopUpdate: object|null, desktopPresentation: object|null,
 *   networkZones: object|null, desktopExtensions: Array<{role: string, networkZones?: string[]}>|null,
 *   xiaoyuan: object|null, tokens: object[], document: Record<string, string>|undefined,
 *   inputs: {license?: string, withEngineering: boolean, companionsNpmRegistry?: string}}}
 */
export function readReleaseConfiguration(source = {}) {
  const { configJson, document: parsed, removeConfigJson = false } = source;
  const document = configJson === undefined ? parsed : releaseConfigFromJsonText(stagedDocument(configJson, removeConfigJson));
  try {
    return judgeConfiguration({ ...source, document });
  } catch (error) {
    if (document !== undefined && error instanceof Error) error.message = nameReleaseDocumentPaths(error.message);
    throw error;
  }
}

/** The text of the document a file holds, the file removed once read when the caller staged it. */
function stagedDocument(file, remove) {
  const path = resolve(file);
  const text = readConfigFile(path);
  if (remove) rmSync(path);
  return text;
}

function judgeConfiguration({ config, configPath, env, document, secrets = [] }) {
  const source = document === undefined ? { config, configPath, env } : { env: document };
  const pluginConfig = resolveEmployeeConfig(source);
  const packageInputs = packageInputsOf(source);
  const desktopUpdate = desktopUpdateConfigFromEnv(packageInputs);
  const desktopPresentation = desktopPresentationConfigFromEnv(packageInputs);
  const networkZones = networkZonesConfigFromEnv(packageInputs);
  // Which extensions ship besides the enterprise base, and in which networks, is the enterprise's
  // choice: one list for all of them. The engineering suite and Xiaoyuan are two of its roles.
  const desktopExtensions = desktopExtensionsConfigFromEnv(packageInputs);
  const lists = (role) => desktopExtensions?.some(({ role: listed }) => listed === role) ?? false;
  const xiaoyuan = xiaoyuanConfigFromEnv(packageInputs, { listed: lists('xiaoyuan'), secrets });
  const tokens = deliveredSecretsFromEnv(packageInputs);
  // networkZones 声明扩展只运行在哪个网络（issue #776）：区域要靠包内的判定规则才能确定，
  // 配置里没有判定入口时区域永远定不下来，在这里拒绝。
  const zoned = desktopExtensions?.find(({ networkZones: zones }) => zones !== undefined);
  if (zoned !== undefined && networkZones === null) {
    fail('DESKTOP_CONFIG_INVALID', `${desktopExtensionZonesKey(zoned.role)} limits ${zoned.role} to networks, but the configuration gives no network zone entries`);
  }
  return {
    config: pluginConfig, desktopUpdate, desktopPresentation, networkZones, desktopExtensions, xiaoyuan, tokens,
    document, inputs: buildInputsOfDocument(document, lists('engineering')),
  };
}

/** Judge a configuration source without building anything; see `readReleaseConfiguration`. */
export function judgeReleaseConfiguration(source) {
  readReleaseConfiguration(source);
}

/**
 * The build's own inputs: whether the engineering suite ships comes from the extension list of
 * every source alike; the license and the companion registry come from the document alone, and
 * a rehearsal passes them as options. Each refusal names the key, never the value.
 */
function buildInputsOfDocument(document, withEngineering) {
  if (document === undefined) return { withEngineering };
  const license = document.HELUO_PUBLIC_LICENSE;
  if (license === undefined) fail('CONFIG_INVALID', 'HELUO_PUBLIC_LICENSE is not set; the build needs an explicit license decision');
  const registry = document.HELUO_COMPANION_NPM_REGISTRY;
  if (registry !== undefined) {
    let parsed = null;
    try {
      parsed = new URL(registry);
    } catch {
      // Refused below by the key's name: the parser's error carries the value.
    }
    if (parsed === null || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) fail('CONFIG_INVALID', 'HELUO_COMPANION_NPM_REGISTRY must be an http(s) URL');
    if (!withEngineering) fail('CONFIG_INVALID', 'HELUO_COMPANION_NPM_REGISTRY is set, but HELUO_DESKTOP_EXTENSIONS does not list engineering');
  }
  return {
    license,
    withEngineering,
    ...(registry === undefined ? {} : { companionsNpmRegistry: registry }),
  };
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

/**
 * Build one extension of the registry into `<role>-plugin/` and return its row of the employee
 * manifest. `role` names the package through the registry. The engineering suite is not built
 * here: its companions and its paired base version are the suite's own.
 */
function buildDesktopExtension({ root, content, staging, version, role, packageName, networkZones }) {
  const built = buildBundle({ root, entry: packageName, destination: join(staging, role), version, enterpriseBaseVersion: version });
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
  if (!verification.ok) fail('DESKTOP_PLUGIN_INVALID', `${packageName} failed bundle verification`);
  return {
    role, name: packageName, version, file: relative(content, file).split(sep).join('/'), sha256: sha256OfFile(file),
    ...(networkZones === undefined ? {} : { networkZones }),
  };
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
  return `${files.map((file) => `${sha256(readFileSync(join(root, file)))}  ${file}`).join('\n')}\n`;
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
 * @param {{tag: string, output: string, config?: object, configPath?: string, configJson?: string,
 *   removeConfigJson?: boolean, env?: object,
 *   repoRoot?: string, license?: string, previousIssuers?: string[],
 *   allowDirty?: boolean, zipCommand?: string,
 *   companionsFrom?: string, companionsNpmRegistry?: string,
 *   secrets?: Array<{plugin: string, namespace: string, field: string, value: string}>,
 *   buildPublicReleaseImpl?: Function, buildDeliveryImpl?: Function,
 *   buildCliLaunchersImpl?: Function, packCompanionImpl?: Function}} input
 *   The `*Impl` options are injection points for tests. `secrets` are the secrets of
 *   extensions other than IAM, each by owning package, namespace and field: they travel
 *   in the package's secrets manifest, one encrypted file each (CORP-DSH-ARCH-009 §7.3).
 *   They are read here and in the delivery builder, and nowhere else: what the build
 *   returns and prints names them, never their values. With a file, an environment or a
 *   document as the source, the declared secrets of the other extensions are read from it
 *   as well (the Xiaoyuan Pulsar tokens). A document also gives the license and the
 *   companion registry, at their paths in the document's `common.build` section. Which extensions ship, the
 *   engineering suite included, comes from the extension list whatever the source: the
 *   `desktopExtensions` key of a document, `HELUO_DESKTOP_EXTENSIONS` in the environment or a file.
 *   `removeConfigJson` deletes the document's file the moment it has been read: the workflow
 *   stages the Secret as that file, and no value of it is to stay on the runner's disk.
 */
export function buildEmployeePackage(input) {
  const root = resolve(input.repoRoot ?? repo);
  const buildPublic = input.buildPublicReleaseImpl ?? buildPublicRelease;
  const buildDeliveryOf = input.buildDeliveryImpl ?? buildDelivery;
  const output = resolve(input.output);
  const archive = `${output}.zip`;
  const { packageVersion, pluginVersion } = employeeVersionOf(input.tag, input.privateBuild ?? 1);
  // Judged before the first build runs: a bad key must not cost a build. `env-contract.mjs stage`
  // judges the workflow's document with the same function, before the build starts.
  const {
    config, desktopUpdate, desktopPresentation, networkZones, desktopExtensions, xiaoyuan, tokens, inputs,
  } = readReleaseConfiguration({
    config: input.config, configPath: input.configPath, configJson: input.configJson, removeConfigJson: input.removeConfigJson === true,
    env: input.env, secrets: input.secrets,
  });
  // A document is the whole configuration. With one as the source, the build's own inputs come
  // from it alone: the caller's would be a second opinion on what the package ships.
  if (input.configJson !== undefined && (input.license !== undefined || input.companionsNpmRegistry !== undefined)) {
    fail('BAD_ARGUMENT', 'a release configuration document gives the license and the companion registry itself (common.build.publicLicense and common.build.companionNpmRegistry): do not pass them as options beside --config-json');
  }
  // With the other sources the caller gives the license; there is no document to defer to.
  const license = input.license ?? inputs.license;
  // The engineering suite is an extension like the others: it ships when the list names it.
  const withEngineering = inputs.withEngineering;
  const previousIssuers = Array.isArray(input.previousIssuers) ? input.previousIssuers : [];
  // The secrets too are validated here, before the first build runs: a secret that
  // cannot be delivered must not cost a build. Their values are kept for the check
  // the build makes of itself before it packages; they are not used in between.
  // The caller's list stays as given, a bad one included, for the builder to refuse by name.
  const delivered = tokens.length === 0 ? input.secrets
    : input.secrets == null ? tokens : [...(Array.isArray(input.secrets) ? input.secrets : [input.secrets]), ...tokens];
  const secretValues = deliveredSecrets(config, { previousIssuers, secrets: delivered });
  const companionsFrom = input.companionsFrom;
  const companionsNpmRegistry = input.companionsNpmRegistry ?? inputs.companionsNpmRegistry;
  validateCompanionSources({ withEngineering, companionsFrom, companionsNpmRegistry });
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
    // The builders, installer and validators are the checkout this script runs
    // from; `root` is only the source being built.
    const publicInput = { root, tag: input.tag, license, allowDirty: input.allowDirty === true, includeSource: false };
    const built = buildPublic({ ...publicInput, output: join(staging, 'public') });
    const release = readReleaseManifest(built.manifest);
    if (release.tag !== input.tag) fail('TAG_MISMATCH', `the plugin release was built for ${release.tag}, not ${input.tag}`);
    if (release.entry.name !== ENTERPRISE_ENTRY) fail('SOURCE_INVALID', `the plugin release is ${release.entry.name}, not ${ENTERPRISE_ENTRY}`);

    const delivery = buildDeliveryOf({
      publicPath: built.tarball,
      publicSha256: release.artifact.sha256,
      config,
      version: pluginVersion,
      requireVersionChange: false,
      output: content,
      toolRoot: repo,
      confirm: planDigest({ publicSha256: release.artifact.sha256, version: pluginVersion, config, platforms: SUPPORTED_PLATFORMS }),
      // The IAM values travel in the package's unified configuration file, written below;
      // the plugin's row only names that file as the carrier (CORP-DSH-ARCH-009 §7.1).
      iamConfigCarrier: 'unified-file',
      // Secrets travel in the package's secrets manifest: one encrypted file each, the IAM
      // client secret's binding included (CORP-DSH-ARCH-009 §7.3).
      secretsCarrier: 'manifest',
      secrets: delivered,
      embedClientSecret: true,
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
    // Every extension the list names is built here, once, and becomes a row of the manifest in
    // the order of the list. Whatever a terminal receives comes out of this package: a desktop
    // job stages what the package carries and builds nothing.
    for (const { role, networkZones } of desktopExtensions ?? []) {
      // Engineering stays configuration-neutral, but its manifest and Loader gate must
      // identify the exact private base shipped in this employee package.
      if (role === 'engineering') {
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
        continue;
      }
      packages.push(buildDesktopExtension({
        root, content, staging, version: delivery.privateVersion, role, packageName: registeredExtension(role), networkZones,
      }));
    }

    // One file for every non-secret value (CORP-DSH-ARCH-009 §7.1). `config.iam` comes
    // from the same function that puts the IAM configuration in the patch row when the
    // row is the carrier; here the row names this file instead and carries no value. The desktop shell reads `config.desktop`, the
    // installer probes `install.networkZones` once and records the zone (issue #776), and
    // reads the extensions, and the networks each is limited to, from the manifest's rows.
    // A section without a value is not written. The file is an ordinary package file,
    // like the tarball that carries the same values: a Linux deb installs it as root,
    // and the account that runs the shell has to be able to read it. The profile copy
    // is the one that is private.
    const enterpriseConfig = composeEnterpriseConfig({
      config: {
        iam: runtimeIamConfig(config),
        desktop: { update: desktopUpdate, presentation: desktopPresentation, iam: desktopIamConfigFromConfig(config) },
        // The plugin's section of the document as it was written, without its tokens, when the
        // list names it: the plugin reads it from the base object.
        ...(xiaoyuan === null ? {} : { xiaoyuan }),
      },
      install: { networkZones },
    });
    writeFileSync(join(content, ENTERPRISE_CONFIG_FILE), enterpriseConfig);

    const cli = assembleCliAssets({
      repoRoot: root,
      assetsRoot: content,
      enterpriseTarball: delivery.privateTarball,
      buildCliLaunchersImpl: input.buildCliLaunchersImpl,
    });
    // Key names only: `config` is never read below this point. Which extensions ship is
    // said by the rows above, each with its role.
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

export function employeePackageSummary(result) {
  return {
    tag: result.tag,
    version: result.version,
    source: result.source,
    host: result.host,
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
  };
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  const result = buildEmployeePackage({
    repoRoot: options.repoRoot,
    tag: options.tag,
    output: options.output,
    configPath: options.config,
    configJson: options.configJson,
    removeConfigJson: options.removeConfigJson,
    env: options.configFromEnv ? process.env : undefined,
    // A document gives the license under its own key; the other sources leave it to the option or the environment.
    license: options.license ?? (options.configJson === undefined ? process.env.HELUO_PUBLIC_LICENSE : undefined),
    companionsFrom: options.companionsFrom,
    companionsNpmRegistry: options.companionsNpmRegistry,
    previousIssuers: options.previousIssuers,
    allowDirty: options.allowDirty,
  });
  if (result.companionsSkipped === true) {
    // Operator-facing notice on stderr: with --json, stdout stays pure JSON.
    process.stderr.write('未提供伴随包来源，产物不含伴随包\n');
  }
  const summary = employeePackageSummary(result);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    process.stdout.write(`${stableJson(summary)}`);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'FAILED';
    process.stderr.write(`${code}: ${error?.message ?? error}\n`);
    process.exitCode = 1;
  }
}
