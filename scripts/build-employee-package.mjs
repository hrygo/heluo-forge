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
 *   - `engineering-plugin/` — the engineering suite when the repository's build configuration
 *     lists it (`build.desktopExtensions` of `deploy/build.json`), plus `companions.json` and
 *     `companions/` when the suite declares companions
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
 *     [--allow-dirty] [--json] [--coremail-build <trusted-private-recipe.mjs>]
 *   Controlled modes read HELUO_COREMAIL_BUILD_INPUT unless a trusted recipe is supplied.
 *
 * The release workflow hands the configuration over as a document (`--config-json <file>`): the
 * value of the `HELUO_RELEASE_CONFIG` Secret, which `env-contract.mjs stage` judged and wrote.
 * It is the one source that also gives the build's own inputs — the license and the companion
 * registry — in the `common.build` section of the document
 * (`scripts/lib/release-config.mjs`). A local rehearsal passes the same document through the
 * environment (`--config-from-env` reads the `HELUO_RELEASE_CONFIG` variable, as the staging step
 * does), or writes the same keys as `path=value` lines in a file (`--config <file>`) and gives
 * the license and the companion registry as options.
 *
 * Which extensions the package carries, and in which networks, comes from none of these: it is
 * the repository's build configuration, `deploy/build.json` of the source being built (the tag
 * the workflow checks out). The document holds the enterprise's values; a value whose extension
 * the list leaves out is not delivered, and is not an error either.
 *
 * `--remove-config-json` goes with a document the workflow staged: the file holds every value
 * of the configuration, so the build deletes it the moment it has read it, before the document
 * is judged. The workflow's job removes it once more at its end whatever the outcome, for a run
 * that stopped before the build got that far. A rehearsal leaves the flag out and keeps its own file. */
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
import { validateEnterpriseConfig as validateSkillsManagerEnterprise } from '../packages/forge-plugin-skills-manager/lib/nacos.js';
import { parseTelemetryConfig } from '../packages/forge-enterprise-bundle/src/telemetry/config.mjs';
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
import { COREMAIL_LAUNCHER_FILES } from './init-enterprise-plugin.mjs';
import { canonicalJson } from './lib/coremail-host/coremail-installation.mjs';
import { verifyCoremailReleaseLock } from './lib/coremail-release.mjs';
import { coremailActionsInput } from './lib/coremail-actions-input.mjs';
import { readDshVersion } from './lib/dsh-version.mjs';
import { EGM_UPSTREAM_LOCK_PATH, readEgmUpstreamLock } from './lib/egm-upstream.mjs';
import {
  buildConfig,
  injectPatchConfig,
  parseEnvConfig,
  planDigest,
  readConfigFile,
  resolveBundleConfig,
  runtimeIamConfig,
  SUPPORTED_PLATFORMS,
} from './lib/private-bundle.mjs';
import {
  BUILD_INPUT_PATHS,
  DECLARED_RELEASE_KEYS,
  buildConfigKey,
  buildConfigOf,
  coremailBundledOf,
  deliveredSecretsOf,
  desktopExtensionsOf,
  desktopPresentationOf,
  desktopTrustedOpenOf,
  desktopUpdateOf,
  extensionDelivers,
  extensionDirectoryOf,
  extensionZonesPath,
  IAM_RELEASE_KEYS,
  NETWORKS,
  NETWORK_ZONE_PATHS,
  networkZonesOf,
  PLUGIN_MARKET_PATHS,
  pluginMarketIndexesOf,
  RELEASE_CONFIG_SECRET,
  releaseConfigFromJsonText,
  releaseSectionOf,
  scopedToExtensions,
} from './lib/release-config.mjs';
import { assertOutsideDirectory, sha256, stableJson, versionFromTag, zipDirectory } from './lib/release-support.mjs';


export const EMPLOYEE_PACKAGE_SCHEMA = 'heluo-employee-package/1';
export const EMPLOYEE_MANIFEST_FILE = 'employee-manifest.json';
export const ENTERPRISE_ENTRY = '@heluo/forge-enterprise-bundle';
export const ENGINEERING_ENTRY = '@heluo/forge-engineering-bundle';
const XIAOYUAN_ENTRY = '@heluo/forge-plugin-xiaoyuan';
const SKILLS_MANAGER_ENTRY = '@heluo/forge-plugin-skills-manager';
const EGM_ENTRY = '@heluo/forge-plugin-egm';
const DISCOVERY_NOT_RUN = Object.freeze({ checked: false, reason: 'not-run: the runner cannot reach the enterprise IAM' });
const COMMIT = /^[0-9a-f]{40}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const FETCH_EGM_UPSTREAM_SCRIPT = fileURLToPath(new URL('./fetch-egm-upstream.mjs', import.meta.url));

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
    ['--coremail-build', 'coremailBuild'],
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
    fail('BAD_ARGUMENT', '--companions-from and --companions-npm-registry require the engineering suite (deploy/build.json: build.desktopExtensions must list forge-engineering-bundle)');
  }
}

const XIAOYUAN_KEYS = DECLARED_RELEASE_KEYS.filter(({ namespace }) => namespace === 'xiaoyuan');
/**
 * Problems of the Xiaoyuan keys of a declaration. A key that names a field the plugin's
 * enterprise namespace does not accept would be written nowhere, and a token the plugin
 * reads that no key delivers could never be delivered. The other namespaces are checked
 * where the declaration is aggregated; this one here, because only this build reads it
 * and so only it loads that plugin's validator.
 *
 * @param {Array<{path: string, sectionPath?: string, sensitivity?: string, ref?: string}>} entries the declared Xiaoyuan keys
 * @returns {string[]}
 */
export function xiaoyuanDeclarationProblems(entries, fields = ENTERPRISE_FIELDS, tokenRefs = Object.values(ENVIRONMENT_TOKEN_REFS)) {
  return [
    ...entries.filter(({ sensitivity }) => sensitivity !== 'secret')
      .filter(({ sectionPath }) => !fields.includes(sectionPath.split('.')[0]))
      .map(({ path, sectionPath }) => `${path} declares a field the Xiaoyuan configuration does not accept: ${sectionPath}`),
    ...tokenRefs.filter((ref) => !entries.some((entry) => entry.ref === ref))
      .map((ref) => `no declared key delivers the Pulsar token read under ${ref}`),
  ];
}
const xiaoyuanProblems = xiaoyuanDeclarationProblems(XIAOYUAN_KEYS);
if (xiaoyuanProblems.length > 0) throw new Error(`release configuration declaration:\n- ${xiaoyuanProblems.join('\n- ')}`);
/** How many Xiaoyuan keys the package requires, by the networks the extension runs in: five for one, nine for both. */
const KEY_COUNTS = Object.freeze({ 5: 'five', 9: 'nine' });

/**
 * The `xiaoyuan` namespace of the package's unified configuration file, or null when the
 * extension list does not name Xiaoyuan: the package then carries no Xiaoyuan plugin and delivers
 * none of its nine keys, whichever are set. Listed, the bot's name and the keys of every network
 * the extension runs in are required (CORP-DSH-ARCH-010 §9.2): four keys for a network, its
 * three connection fields and its token. A token reaches a terminal only as the package
 * delivers it, so one left blank could never be supplied later. `networks` is where the
 * package's manifest lets the extension run, both when its zone key is not set; a key of a
 * network outside them is left out, as its token would reach terminals that never use it.
 * Which of the two environments is in use is not stated here: the plugin takes it from the
 * network zone the installer determined (CORP-DSH-ARCH-008 §4.3). The plugin refuses a
 * configuration without a name, so none of them has a default here.
 *
 * The namespace is the plugin's section of the document as the administrator wrote it, without
 * its tokens (CORP-DSH-ARCH-009 §7.1): nothing is assembled key by key, and the names in the
 * section are the names of the plugin's own configuration. The plugin's own validator judges
 * it, so what is written is exactly what it accepts.
 *
 * `secrets` are the delivered secrets a caller hands over beside the keys. A token among them fills
 * its key's field, and is under the same rule.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 * @param {{listed?: boolean, networks?: string[], secrets?: Array<{plugin: string, namespace: string, field: string, value: string}>}} [options]
 */
export function xiaoyuanConfigOf(record = {}, { listed = false, networks = NETWORKS, secrets = [] } = {}) {
  if (!listed) return null;
  const handed = Array.isArray(secrets) ? secrets : [];
  const runs = NETWORKS.filter((network) => networks.includes(network));
  // Whether a key is given, by its own value or by a handed-over secret that fills its field.
  const given = ({ path, field }) => (typeof record[path] === 'string' && record[path].trim() !== '')
    || handed.some((secret) => secret?.namespace === 'xiaoyuan' && secret?.field === field);
  // The bot's name is the plugin's whatever the network; a key of the `dev` or the `office` group
  // belongs to that network.
  const needed = ({ sectionPath }) => sectionPath === 'botName' || runs.includes(sectionPath.split('.')[0]);
  const missing = XIAOYUAN_KEYS.filter((entry) => needed(entry) && !given(entry)).map(({ path }) => path);
  if (missing.length > 0) {
    fail('CONFIG_INVALID', `${buildConfigKey('desktopExtensions')} lists ${extensionDirectoryOf(XIAOYUAN_ENTRY)}, so its ${KEY_COUNTS[1 + 4 * runs.length]} keys are required; not set: ${missing.join(', ')}`);
  }
  // Only the keys of the networks the extension runs in reach the namespace: a key of another
  // network set in the document stays out, with the connection and the token it describes.
  const neededPaths = new Set(XIAOYUAN_KEYS.filter(needed).map(({ path }) => path));
  const namespace = releaseSectionOf(Object.fromEntries(Object.entries(record).filter(([path]) => neededPaths.has(path))), 'xiaoyuan');
  const checked = validateXiaoyuanEnterprise(namespace);
  if (checked.issues) fail('CONFIG_INVALID', `invalid Xiaoyuan configuration: ${checked.issues.map(({ path }) => path.join('.')).join(', ')}`);
  return checked.value;
}

const SKILLS_MANAGER_KEYS = DECLARED_RELEASE_KEYS.filter(({ namespace }) => namespace === 'skillsManager');

/**
 * The Skill Manager's enterprise Nacos configuration: returns null when omitted or unlisted, or the
 * validated `skillsManager` section (`dev` / `office`) of the unified configuration file.
 *
 * When `forge-plugin-skills-manager` is listed in `deploy/build.json`, all keys may be omitted or
 * blank (leaving local skill management available and Nacos unconfigured); if any key or delivered
 * secret in an applicable network is provided, every key for the applicable network(s)
 * (`serverUrl`, `namespaceId`, `secrets.username`, `secrets.password`) must be complete and valid.
 * Keys for an unlisted extension or non-applicable network are scoped out before judging.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 * @param {{listed?: boolean, networks?: string[], secrets?: Array<{plugin: string, namespace: string, field: string, value: string}>}} [options]
 */
export function skillsManagerConfigOf(record = {}, { listed = false, networks = NETWORKS, secrets = [] } = {}) {
  if (!listed) return null;
  const handed = Array.isArray(secrets) ? secrets : [];
  const runs = NETWORKS.filter((network) => networks.includes(network));
  const given = ({ path, field }) => (typeof record[path] === 'string' && record[path].trim() !== '')
    || handed.some((secret) => secret?.namespace === 'skillsManager' && secret?.field === field);
  const needed = ({ sectionPath }) => runs.includes(sectionPath.split('.')[0]);
  if (!SKILLS_MANAGER_KEYS.some((entry) => needed(entry) && given(entry))) return null;
  const missing = SKILLS_MANAGER_KEYS.filter((entry) => needed(entry) && !given(entry)).map(({ path }) => path);
  if (missing.length > 0) {
    fail('CONFIG_INVALID', `${buildConfigKey('desktopExtensions')} lists ${extensionDirectoryOf(SKILLS_MANAGER_ENTRY)} and has Nacos configuration set, so its ${4 * runs.length} keys are required; not set: ${missing.join(', ')}`);
  }
  const neededPaths = new Set(SKILLS_MANAGER_KEYS.filter(needed).map(({ path }) => path));
  const namespace = releaseSectionOf(Object.fromEntries(Object.entries(record).filter(([path]) => neededPaths.has(path))), 'skillsManager');
  const checked = validateSkillsManagerEnterprise(namespace);
  if (checked.issues) fail('CONFIG_INVALID', `invalid Skill Manager configuration: ${checked.issues.map(({ path }) => path.join('.')).join(', ')}`);
  return checked.value;
}

/** The part of a record that lies under the given paths. */
function pick(record, paths) {
  return Object.fromEntries(paths.filter((path) => Object.hasOwn(record, path)).map((path) => [path, record[path]]));
}

/**
 * The validated configuration, from a snapshot or from a source of release keys. Validation is the
 * maker's: a value the plugin would refuse at load time is refused here, by path, before anything
 * is built.
 *
 * The record holds every key of the source alike. The maker judges the IAM keys and only those:
 * the desktop keys and the network zone keys go to the package's unified configuration file, the
 * Xiaoyuan keys to that file's `xiaoyuan` namespace and the secrets manifest, and the Nacos and
 * the Gitee keys belong to the standalone makers, which this build does not run.
 *
 * @param {{config?: object, record?: Record<string, string>, document?: Record<string, string>,
 *   configPath?: string, env?: object}} [source] a snapshot, a record already read, or a source to read
 */
export function resolveEmployeeConfig({ config, record, ...source } = {}) {
  if (config !== undefined) return resolveBundleConfig({ config, allowSecret: true });
  return buildConfig(pick(record ?? recordOf(source), IAM_RELEASE_KEYS));
}

/**
 * The record of a source: a document already parsed, a `KEY=VALUE` file, or the environment. The
 * environment holds the document itself, in the one variable named after the Secret, which is
 * what the workflow's staging step reads; a file is the same document written flat, one
 * `path=value` a line.
 */
function recordOf({ configPath, env, document }) {
  if (document !== undefined) return document;
  if (env !== undefined) {
    const text = env[RELEASE_CONFIG_SECRET];
    if (typeof text !== 'string' || text.trim() === '') {
      fail('CONFIG_UNREADABLE', `${RELEASE_CONFIG_SECRET} is not set: it holds the release configuration document, as the workflow's staging step reads it`);
    }
    return releaseConfigFromJsonText(text);
  }
  return recordOfEntries(parseEnvConfig(readConfigFile(resolve(configPath)), { allowSecret: true }));
}

/** The record of parsed entries: each value under its path. */
function recordOfEntries(entries) {
  return Object.fromEntries(entries.map(({ key, value }) => [key, value]));
}

/**
 * Read one configuration source and judge it with every rule the build applies: the IAM keys by
 * the maker, the desktop, network zone, desktop extension and Xiaoyuan keys by their own
 * validators. Nothing here builds, writes or prints a value, so `env-contract.mjs` judges a
 * document with it before the build starts.
 *
 * Every source becomes the same record of paths and strings, and a refusal names the path the
 * administrator wrote. A document is the value of the `HELUO_RELEASE_CONFIG` Secret: the build
 * reads it from a mode-600 file (`configJson`), from that variable of the environment (`env`), or
 * gets it already parsed (`document`), which is how `env-contract.mjs` judges it without a build.
 * A `KEY=VALUE` file (`configPath`) carries the same keys. A document is also the one source that
 * gives the build its license and companion registry; they are returned under `inputs`, with
 * whether the engineering suite ships.
 *
 * Which extensions ship comes from the repository's build configuration whatever the source:
 * `buildConfig` is its keys, already read; a caller that gives none has them read from the
 * checkout a command runs in. The values of the source and the keys of the build configuration
 * are laid into one record, which is then scoped to the list: a value of an extension the list
 * leaves out, or of a network an extension is not limited to, is not delivered, and its path is
 * returned under `undelivered` for the report. A secret a caller hands over is scoped alike and
 * returned under `secrets`.
 *
 * A staged document is removed the moment it has been read when `removeConfigJson` is set:
 * the file holds every value of the configuration, so it is gone before the document is judged,
 * refused or not. A file that could not be read is never touched.
 *
 * @param {{config?: object, configPath?: string, configJson?: string, removeConfigJson?: boolean, env?: object,
 *   document?: Record<string, string>, buildConfig?: Record<string, string>, repoRoot?: string, secrets?: Array<object>}} [source] `secrets` are the delivered
 *   secrets a caller hands over beside the configuration; a Xiaoyuan token among them counts as given.
 * @returns {{config: object, desktopUpdate: object|null, desktopPresentation: object|null, desktopTrustedOpen: object|null,
 *   networkZones: object|null, desktopExtensions: Array<{role: string, package: string, directory: string, networkZones?: string[]}>|null,
  *   coremail: boolean,
 *   xiaoyuan: object|null, skillsManager: object|null, pluginMarket: object|null, telemetry: object|undefined, tokens: object[], secrets: Array<object>|null|undefined,
 *   undelivered: string[], document: Record<string, string>|undefined,
 *   inputs: {license?: string, withEngineering: boolean, companionsNpmRegistry?: string}}}
 */
export function readReleaseConfiguration(source = {}) {
  const { config, configJson, env, document: parsed, removeConfigJson = false } = source;
  const document = config !== undefined ? undefined
    : configJson !== undefined ? releaseConfigFromJsonText(stagedDocument(configJson, removeConfigJson))
    : parsed !== undefined ? parsed
    : env !== undefined ? recordOf({ env })
    : undefined;
  // A caller that names no build configuration has the one of the checkout a command runs in, or
  // of the source being built. Read after the staged document, so a bad build configuration cannot
  // leave the document on disk.
  return judgeConfiguration({ ...source, document, buildConfig: source.buildConfig ?? buildConfigOf(source.repoRoot ?? repo) });
}

/** The text of the document a file holds, the file removed once read when the caller staged it. */
function stagedDocument(file, remove) {
  const path = resolve(file);
  const text = readConfigFile(path);
  if (remove) rmSync(path);
  return text;
}

/**
 * The secrets a caller hands over, reduced to those the package can deliver: a token belongs to
 * an extension's namespace and, by its first step, to a network, as a key does. Whatever else the
 * caller put in the list stays as given, for the builder to refuse by name.
 */
function shippedSecrets(secrets, record) {
  if (!Array.isArray(secrets)) return secrets;
  const extensions = desktopExtensionsOf(record);
  return secrets.filter((secret) => secret === null || typeof secret !== 'object' || extensionDelivers(extensions, secret.namespace, secret.field));
}

function judgeConfiguration({ config, configPath, env, document, buildConfig, secrets = [] }) {
  // A snapshot was judged when it was made: it carries no record of keys, and nothing else is read.
  const source = config !== undefined ? {} : recordOf({ configPath, env, document });
  // Which extensions ship besides the enterprise base, and in which networks, is the repository's
  // decision, stated in its build configuration; the values are the enterprise's, in the source.
  // The two are laid into one record and scoped to the list before any rule judges them.
  const { record, leftOut } = scopedToExtensions({ ...source, ...buildConfig });
  const pluginConfig = resolveEmployeeConfig(config !== undefined ? { config } : { record });
  const desktopUpdate = desktopUpdateOf(record);
  const desktopPresentation = desktopPresentationOf(record);
  const desktopTrustedOpen = desktopTrustedOpenOf(record);
  const networkZones = networkZonesOf(record);
  const desktopExtensions = desktopExtensionsOf(record);
  // The switch is the repository's, in the same build configuration as the extension list: it is
  // judged here for every configuration a build reads, so an invalid value is refused before a
  // package is assembled. Whether a controlled channel is present is the CLI's gate.
  const coremail = coremailBundledOf(record);
  // An extension is told by its package here; the build configuration names it by its directory.
  const lists = (packageName) => desktopExtensions?.some(({ package: listed }) => listed === packageName) ?? false;
  // The networks a listed extension runs in: those its manifest row states, both when it states none.
  const networksOf = (packageName) => desktopExtensions?.find(({ package: listed }) => listed === packageName)?.networkZones ?? NETWORKS;
  const shipped = shippedSecrets(secrets, record);
  const xiaoyuan = xiaoyuanConfigOf(record, { listed: lists(XIAOYUAN_ENTRY), networks: networksOf(XIAOYUAN_ENTRY), secrets: shipped });
  const skillsManager = skillsManagerConfigOf(record, { listed: lists(SKILLS_MANAGER_ENTRY), networks: networksOf(SKILLS_MANAGER_ENTRY), secrets: shipped });
  if (skillsManager !== null && networkZones === null) {
    fail('CONFIG_INVALID', 'plugin.skills-manager requires common.networkZones.dev and common.networkZones.office so the installer can select the active network');
  }
  const pluginMarket = pluginMarketIndexesOf(record);
  if (pluginMarket !== null && networkZones === null) {
    fail('CONFIG_INVALID', `${PLUGIN_MARKET_PATHS['dev.indexes']} and ${PLUGIN_MARKET_PATHS['office.indexes']} require ${NETWORK_ZONE_PATHS.dev} and ${NETWORK_ZONE_PATHS.office} to select the current network`);
  }

  const telemetryKeys = DECLARED_RELEASE_KEYS.filter(entry => entry.namespace === 'telemetry');
  const telemetry = releaseSectionOf(record, 'telemetry');
  if (telemetryKeys.some(({ path }) => record[path]?.trim())) {
    const missing = telemetryKeys.filter(({ path }) => !record[path]?.trim());
    if (missing.length) fail('CONFIG_INVALID', 'missing: ' + missing.map(({ path }) => path).join(', '));
    if (!networkZones || !parseTelemetryConfig(telemetry) || telemetryKeys.some(({ path, field }) =>
      field === 'username' && /[:\r\n]/u.test(record[path]))) {
      fail('CONFIG_INVALID', 'plugin.telemetry requires valid HTTP REST nodes, credentials and common.networkZones');
    }
  }
  const tokens = deliveredSecretsOf(record);
  // networkZones 声明扩展只运行在哪个网络（issue #776）：区域要靠包内的判定规则才能确定，
  // 配置里没有判定入口时区域永远定不下来，在这里拒绝。
  const zoned = desktopExtensions?.find(({ networkZones: zones }) => zones !== undefined);
  if (zoned !== undefined && networkZones === null) {
    fail('DESKTOP_CONFIG_INVALID', `${buildConfigKey(extensionZonesPath(zoned.directory))} limits ${zoned.directory} to networks, but the configuration gives no network zone entries`);
  }
  const inputs = buildInputsOfDocument(document, lists(ENGINEERING_ENTRY));
  return {
    config: pluginConfig, desktopUpdate, desktopPresentation, desktopTrustedOpen, networkZones, desktopExtensions, coremail, xiaoyuan, skillsManager, pluginMarket, telemetry, tokens,
    secrets: shipped, undelivered: [...leftOut, ...inputs.undelivered], document, inputs: inputs.inputs,
  };
}

/** Judge a configuration source without building anything; see `readReleaseConfiguration`. */
export function judgeReleaseConfiguration(source) {
  return readReleaseConfiguration(source);
}

/**
 * The build's own inputs: whether the engineering suite ships comes from the extension list;
 * the license and the companion registry come from the document alone, and a rehearsal passes
 * them as options. Each refusal names the path, never the value.
 *
 * The companion registry serves the engineering suite alone: when the list leaves the suite out,
 * the registry written in the document is not used, and is among the keys left out.
 */
function buildInputsOfDocument(document, withEngineering) {
  if (document === undefined) return { inputs: { withEngineering }, undelivered: [] };
  const { publicLicense, companionNpmRegistry: registryPath } = BUILD_INPUT_PATHS;
  const license = document[publicLicense];
  if (license === undefined) fail('CONFIG_INVALID', `${publicLicense} is not set; the build needs an explicit license decision`);
  const registry = withEngineering ? document[registryPath] : undefined;
  if (registry !== undefined) {
    let parsed = null;
    try {
      parsed = new URL(registry);
    } catch {
      // Refused below by the key's path: the parser's error carries the value.
    }
    if (parsed === null || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) fail('CONFIG_INVALID', `${registryPath} must be an http(s) URL`);
  }
  return {
    inputs: {
      license,
      withEngineering,
      ...(registry === undefined ? {} : { companionsNpmRegistry: registry }),
    },
    undelivered: !withEngineering && document[registryPath] !== undefined ? [registryPath] : [],
  };
}

function desktopAllowedHttpOrigin(config) {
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
 * `config.desktop.iam`: the one HTTP origin IAM may be reached over, the sign-in session's
 * policy and the trusted open registration. Null when the package sets none of them.
 */
function desktopIamConfig(config, trustedOpen) {
  const allowedHttpOrigin = desktopAllowedHttpOrigin(config);
  if (allowedHttpOrigin === null && trustedOpen === null) return null;
  return { ...(allowedHttpOrigin ?? {}), ...(trustedOpen ?? {}) };
}

function defaultEgmUpstream({ destination, lockPath }) {
  const args = [FETCH_EGM_UPSTREAM_SCRIPT, '--lock', lockPath, '--output', destination, '--json'];
  let stdout;
  try {
    stdout = execFileSync(process.execPath, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const detail = error?.stderr?.toString?.().trim() || error?.message || String(error);
    fail('EGM_UPSTREAM_FAILED', `failed to fetch and validate upstream EGM snapshot: ${detail}`);
  }
  try {
    return JSON.parse(stdout);
  } catch {
    fail('EGM_UPSTREAM_FAILED', 'fetch-egm-upstream returned invalid JSON provenance');
  }
}

function collectEgmUpstreamEntries(snapshotDir) {
  return filesOf(snapshotDir).map((relPath) => ({
    path: `upstream/${relPath}`,
    mode: 0o644,
    body: readFileSync(join(snapshotDir, relPath)),
  }));
}

/**
 * Build one extension of the registry into `<role>-plugin/` and return its row of the employee
 * manifest. The extension comes as its registry entry, with the networks the build configuration
 * limits it to. The engineering suite is not built here: its companions and its paired base
 * version are the suite's own.
 */
function buildDesktopExtension({
  root, content, staging, version, role, packageName, networkZones, disabled,
  egmUpstreamImpl,
}) {
  const built = buildBundle({ root, entry: packageName, destination: join(staging, role), version, enterpriseBaseVersion: version });
  const directory = join(content, `${role}-plugin`);
  const file = join(directory, basename(built.tarball));
  mkdirSync(directory);
  let upstream;
  if (packageName === XIAOYUAN_ENTRY) {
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
  } else if (packageName === EGM_ENTRY) {
    const snapshotDir = join(staging, 'egm-upstream');
    const stageEgm = egmUpstreamImpl ?? defaultEgmUpstream;
    const lockPath = join(root, EGM_UPSTREAM_LOCK_PATH);
    let provenance;
    try {
      const lock = readEgmUpstreamLock(lockPath);
      provenance = stageEgm({ destination: snapshotDir, lock, lockPath });
    } catch (error) {
      if (error instanceof EmployeePackageError) throw error;
      fail('EGM_UPSTREAM_FAILED', error?.message ?? String(error));
    }
    if (
      typeof provenance?.repository !== 'string'
      || typeof provenance?.ref !== 'string'
      || !COMMIT.test(provenance?.commit ?? '')
      || typeof provenance?.version !== 'string'
      || provenance.version.trim() === ''
      || !SHA256_HEX.test(provenance?.archiveSha256 ?? '')
      || typeof provenance?.license !== 'string'
    ) {
      fail('EGM_UPSTREAM_FAILED', 'EGM upstream provenance metadata is incomplete');
    }
    const baseEntries = readBundleEntries(built.tarball, { withContent: true }).map((entry) => ({
      path: entry.path,
      mode: Number.parseInt(entry.mode, 8),
      body: entry.content,
    }));
    const upstreamEntries = collectEgmUpstreamEntries(snapshotDir);
    if (upstreamEntries.length === 0) {
      fail('EGM_UPSTREAM_FAILED', 'EGM upstream snapshot produced no files');
    }
    writeFileSync(file, writeBundleTarball([...baseEntries, ...upstreamEntries]), { mode: 0o644 });
    upstream = {
      repository: provenance.repository,
      ref: provenance.ref,
      commit: provenance.commit,
      version: provenance.version,
      archiveSha256: provenance.archiveSha256,
      license: provenance.license,
    };
    process.stderr.write(
      `egm upstream: ${upstream.repository}@${upstream.ref} commit=${upstream.commit} version=${upstream.version} sha256=${upstream.archiveSha256}\n`,
    );
  } else {
    copyFileSync(built.tarball, file);
  }
  const verification = verifyBundle(file);
  if (!verification.ok) fail('DESKTOP_PLUGIN_INVALID', `${packageName} failed bundle verification`);
  return {
    role, name: packageName, version, file: relative(content, file).split(sep).join('/'), sha256: sha256OfFile(file),
    ...(networkZones === undefined ? {} : { networkZones }),
    ...(disabled === true ? { disabled: true } : {}),
    ...(upstream === undefined ? {} : { upstream }),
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
  // 范围声明由首次安装/设置页按兼容性从 registry 解析，绝不随包携带某个固定版本。
  const declarations = declaredCompanionsOf(engineeringTarball).filter((declaration) => declaration.range !== true);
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
 *   allowDirty?: boolean, privateBuild?: number, zipCommand?: string,
 *   companionsFrom?: string, companionsNpmRegistry?: string, buildConfig?: Record<string, string>,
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
 *   engineering suite included, comes from the repository's build configuration, `deploy/build.json`
 *   of `repoRoot`, whatever the source; `buildConfig` is its keys already read, for a rehearsal.
 *   `removeConfigJson` deletes the document's file the moment it has been read: the workflow
 *   stages the Secret as that file, and no value of it is to stay on the runner's disk.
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
  const privateBuild = input.privateBuild ?? 1;
  const { packageVersion, pluginVersion } = employeeVersionOf(input.tag, privateBuild);
  // A document is the whole configuration. With one as the source, the build's own inputs come
  // from it alone: the caller's would be a second opinion on what the package ships.
  if ((input.configJson !== undefined || input.env !== undefined) && (input.license !== undefined || input.companionsNpmRegistry !== undefined)) {
    fail('BAD_ARGUMENT', 'a release configuration document gives the license and the companion registry itself (common.build.publicLicense and common.build.companionNpmRegistry): do not pass them as options beside --config-json or --config-from-env');
  }
  // Judged before the first build runs: a bad key must not cost a build. `env-contract.mjs stage`
  // judges the workflow's document with the same function, before the build starts.
  const {
    config, desktopUpdate, desktopPresentation, desktopTrustedOpen, networkZones, desktopExtensions, xiaoyuan, skillsManager, pluginMarket, telemetry, tokens, secrets: handed, inputs,
  } = readReleaseConfiguration({
    config: input.config, configPath: input.configPath, configJson: input.configJson, removeConfigJson: input.removeConfigJson === true,
    env: input.env, secrets: input.secrets, buildConfig: input.buildConfig, repoRoot: root,
  });
  // With the other sources the caller gives the license; there is no document to defer to.
  const license = input.license ?? inputs.license;
  // The engineering suite is an extension like the others: it ships when the list names it.
  const withEngineering = inputs.withEngineering;
  const previousIssuers = Array.isArray(input.previousIssuers) ? input.previousIssuers : [];
  // The secrets too are validated here, before the first build runs: a secret that
  // cannot be delivered must not cost a build. Their values are kept for the check
  // the build makes of itself before it packages; they are not used in between.
  // The caller's list stays as given, a bad one included, for the builder to refuse by name;
  // the secrets of an extension the list leaves out are the one thing taken out of it.
  const delivered = tokens.length === 0 ? handed
    : handed == null ? tokens : [...(Array.isArray(handed) ? handed : [handed]), ...tokens];
  const secretValues = deliveredSecrets(config, { previousIssuers, secrets: delivered });
  const plaintextSkillsManagerUrls = skillsManager === null ? [] : NETWORKS
    .filter((network) => skillsManager[network]?.serverUrl?.startsWith('http://'))
    .map((network) => `plugin.skills-manager.${network}.serverUrl`);
  if (plaintextSkillsManagerUrls.length > 0) {
    process.stderr.write(`warning: plaintext http:// endpoint configured for ${plaintextSkillsManagerUrls.join(', ')}\n`);
  }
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
    for (const { role, package: packageName, networkZones, disabled } of desktopExtensions ?? []) {
      // Engineering stays configuration-neutral, but its manifest and Loader gate must
      // identify the exact private base shipped in this employee package.
      if (packageName === ENGINEERING_ENTRY) {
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
        root,
        content,
        staging,
        version: delivery.privateVersion,
        role,
        packageName,
        networkZones,
        disabled,
        egmUpstreamImpl: input.egmUpstreamImpl,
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
        desktop: { update: desktopUpdate, presentation: desktopPresentation, iam: desktopIamConfig(config, desktopTrustedOpen) },
        // Both plugin sections travel without secrets; telemetry belongs to the base itself.
        ...(telemetry ? { telemetry } : {}),
        ...(xiaoyuan === null ? {} : { xiaoyuan }),
        ...(skillsManager === null ? {} : { skillsManager }),
        ...(pluginMarket === null ? {} : { pluginMarket }),
      },
      install: { networkZones },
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
    // Key names only: `config` is never read below this point. Which extensions ship is
    // said by the rows above, each with its role.
    const configKeys = [...delivery.configKeys, ...(desktopUpdate === null ? [] : ['desktopUpdate']), ...(networkZones === null ? [] : ['networkZones']),
      ...(desktopTrustedOpen === null ? [] : ['desktopIam']),
      ...(telemetry ? ['telemetry'] : []), ...(xiaoyuan === null ? [] : ['xiaoyuan']), ...(skillsManager === null ? [] : ['skillsManager']),
      ...(pluginMarket === null ? [] : ['pluginMarket'])];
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

/**
 * Which Coremail build channel this invocation takes. Whether the package carries Coremail is
 * the repository's decision in deploy/build.json, like the desktop extension list: a missing
 * value (or false) leaves it out without an error, exactly as an unlisted extension. `true` asks
 * for the controlled build and so needs a channel that can supply its verified inputs; rehearsal
 * cannot. `mode` names the channel (HELUO_COREMAIL_BUILD_MODE). Returns 'private' or 'private-test'
 * for the controlled build, null for an ordinary one.
 */
export function coremailBuildChannel(buildConfig = {}, { mode = 'rehearsal', recipe = undefined } = {}) {
  if (!['rehearsal', 'private', 'private-test'].includes(mode)) {
    fail('COREMAIL_BUILD_CONFIG', 'HELUO_COREMAIL_BUILD_MODE must be rehearsal, private or private-test');
  }
  if (!coremailBundledOf(buildConfig)) {
    if (recipe !== undefined) coremailBuildInvalid();
    return null;
  }
  if (mode === 'rehearsal') {
    fail('COREMAIL_BUILD_CONFIG', 'deploy/build.json lists build.coremail=true, but HELUO_COREMAIL_BUILD_MODE is rehearsal; the Coremail build needs a controlled channel: private or private-test');
  }
  return mode;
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
  const products = { platform, application, index, plugin, sums, node: node?.artifact,
    native: native?.artifact, distribution: spec.distribution, targetReceipt: spec.target_receipt };
  if (chromium != null) products.chromium = chromium.artifact;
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

export function employeePackageSummary(result, { coremailMode = 'rehearsal' } = {}) {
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
    ...(result.coremail ? { coremail: result.coremail } : {}),
    ...(coremailMode === 'private-test' ? { coremailIndexChannel: 'development' } : {}),
  };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const input = {
    repoRoot: options.repoRoot,
    tag: options.tag,
    output: options.output,
    configPath: options.config,
    configJson: options.configJson,
    removeConfigJson: options.removeConfigJson,
    env: options.configFromEnv ? process.env : undefined,
    // A document gives the license under its own path; a file leaves it to the option.
    license: options.license,
    companionsFrom: options.companionsFrom,
    companionsNpmRegistry: options.companionsNpmRegistry,
    previousIssuers: options.previousIssuers,
    privateBuild: options.privateBuild,
    allowDirty: options.allowDirty,
  };
  let result;
  const coremailMode = process.env.HELUO_COREMAIL_BUILD_MODE ?? 'rehearsal';
  // Whether the package carries Coremail is the repository's build configuration of the checkout
  // being built, read like the extension list; the environment variable names the controlled
  // channel that supplies what a controlled Coremail build needs (lock, materials, profile).
  const channel = coremailBuildChannel(buildConfigOf(input.repoRoot ?? repo), { mode: coremailMode, recipe: options.coremailBuild });
  const controlledBuild = channel !== null;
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
  if (result.companionsSkipped === true) {
    // Operator-facing notice on stderr: with --json, stdout stays pure JSON.
    process.stderr.write('未提供伴随包来源，产物不含伴随包\n');
  }
  const summary = employeePackageSummary(result, { coremailMode: channel ?? 'rehearsal' });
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
