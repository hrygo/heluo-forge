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
 * the delivery builder's confirmation digest is therefore supplied by this
 * script from the very inputs it passes to the builder.
 *
 * Discovery is not checked here: a runner cannot reach the enterprise IAM.
 * The receipt records it as not run; the first enterprise login verifies it.
 *
 * 用法：
 *   node scripts/build-employee-package.mjs --tag <v-semver> --output <dir> \
 *     --config-json <file> [--remove-config-json] [--repo-root <dir>] \
 *     [--companions-from <dir>] \
 *     [--previous-issuer <issuer>]... \
 *     [--allow-dirty] [--json]
 *
 * The configuration reaches the build as one document (`--config-json <file>`): the value of the
 * `HELUO_RELEASE_CONFIG` Secret, which `env-contract.mjs stage` judged and wrote. The document
 * is the one source of the build's own inputs as well, the license, in the
 * `common.build` section (`scripts/lib/release-config.mjs`).
 *
 * Which extensions the package carries, and in which networks, comes from the repository's build
 * configuration, not the document: `deploy/build.json` of the source being built (the tag
 * the workflow checks out). The document holds the enterprise's values; a value whose extension
 * the list leaves out is not delivered, and is not an error either.
 *
 * `--remove-config-json` goes with a document the workflow staged: the file holds every value
 * of the configuration, so the build deletes it the moment it has read it, before the document
 * is judged. The workflow's job removes it once more at its end whatever the outcome, for a run
 * that stopped before the build got that far. */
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
import { validateEnterpriseConfig as validateSkillsManagerEnterprise } from '../packages/forge-plugin-skills-manager/lib/nacos.js';
import { validateEnterpriseConfig as validateDocsEnterprise } from '../packages/forge-plugin-wps/src/config.mjs';
import { validateEnterpriseConfig as validateMailEnterprise } from '../packages/forge-plugin-mail/src/config.mjs';
import { validateConfig as validateMeetingEnterprise } from '../packages/forge-plugin-meeting/src/config.mjs';
import { parseTelemetryConfig } from '../packages/forge-enterprise-bundle/src/telemetry/config.mjs';
import { buildBundle } from './build-enterprise-bundle.mjs';
import { buildPublicRelease } from './build-public-release.mjs';
import { assertNoSecretValues, buildDelivery, deliveredSecrets } from './lib/delivery.mjs';
import { assertResidentContextBudgetSync } from './check-resident-context.mjs';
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
import { EGM_UPSTREAM_LOCK_PATH, readEgmUpstreamLock } from './lib/egm-upstream.mjs';
import { parsePptReportArchivePointer, parsePptReportRepository } from './lib/ppt-report-upstream.mjs';
import { SOURCE_SCHEMA as PPT_REPORT_SOURCE_SCHEMA } from '../packages/forge-plugin-ppt-report/src/snapshot.mjs';
import {
  buildConfig,
  hasGatewayZones,
  injectPatchConfig,
  planDigest,
  readConfigFile,
  requireValidatedConfig,
  runtimeIamConfig,
  SUPPORTED_PLATFORMS,
} from './lib/private-bundle.mjs';
import {
  BUILD_INPUT_PATHS,
  DECLARED_RELEASE_KEYS,
  buildConfigKey,
  buildConfigOf,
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
  PACKAGE_SOURCE_PATHS,
  PLUGIN_MARKET_PATHS,
  RUNTIME_DEPENDENCIES_PATHS,
  pluginMarketIndexesOf,
  runtimeDependenciesOf,
  packageSourcesOf,
  releaseConfigFromJsonText,
  releaseSectionOf,
  scopedToExtensions,
} from './lib/release-config.mjs';
import { sha256, stableJson, versionFromTag, zipDirectory } from './lib/release-support.mjs';


export const EMPLOYEE_PACKAGE_SCHEMA = 'heluo-employee-package/1';
export const EMPLOYEE_MANIFEST_FILE = 'employee-manifest.json';
export const ENTERPRISE_ENTRY = '@heluo/forge-enterprise-bundle';
export const ENGINEERING_ENTRY = '@heluo/forge-engineering-bundle';
const XIAOYUAN_ENTRY = '@heluo/forge-plugin-xiaoyuan';
const SKILLS_MANAGER_ENTRY = '@heluo/forge-plugin-skills-manager';
const DOCS_ENTRY = '@heluo/forge-plugin-wps';
const MAIL_ENTRY = '@heluo/forge-plugin-mail';
const MEETING_ENTRY = '@heluo/forge-plugin-meeting';
const EGM_ENTRY = '@heluo/forge-plugin-egm';
const PPT_REPORT_ENTRY = '@heluo/forge-plugin-ppt-report';
const DISCOVERY_NOT_RUN = Object.freeze({ checked: false, reason: 'not-run: the runner cannot reach the enterprise IAM' });
const COMMIT = /^[0-9a-f]{40}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const FETCH_EGM_UPSTREAM_SCRIPT = fileURLToPath(new URL('./fetch-egm-upstream.mjs', import.meta.url));
const FETCH_PPT_REPORT_UPSTREAM_SCRIPT = fileURLToPath(new URL('./fetch-ppt-report-upstream.mjs', import.meta.url));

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
    configJson: undefined,
    removeConfigJson: false,
    repoRoot: undefined,
    allowDirty: false,
    previousIssuers: [],
    // Named for the scan rules: a field called `corp` reads as an internal host.
    privateBuild: 1,
    json: false,
    companionsFrom: undefined,
  };
  const valued = new Map([
    ['--tag', 'tag'],
    ['--output', 'output'],
    ['--config-json', 'configJson'],
    ['--repo-root', 'repoRoot'],
    ['--companions-from', 'companionsFrom'],
  ]);
  const FLAGS = {
    '--remove-config-json': 'removeConfigJson',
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
  // The document is the one configuration source: a build without it has nothing to judge.
  if (options.configJson === undefined) {
    fail('BAD_ARGUMENT', 'give the release configuration document with --config-json <file>');
  }
  validateCompanionSources({ companionsFrom: options.companionsFrom });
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
function validateCompanionSources({ withEngineering, companionsFrom }) {
  if (withEngineering === false && companionsFrom !== undefined) {
    fail('BAD_ARGUMENT', '--companions-from requires the engineering suite (deploy/build.json: build.desktopExtensions must list forge-engineering-bundle)');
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

const DOCS_KEYS = DECLARED_RELEASE_KEYS.filter(({ namespace }) => namespace === 'docs');

/**
 * The cloud docs configuration: returns null when the extension list does not name the cloud
 * docs plugin; otherwise the validated `docs` section (`dev` / `office`) of the unified
 * configuration file. Listed, the three keys of every network the extension runs in are
 * required: the site address, the app id and the delivered APPKEY (three keys per network,
 * six for both). A key of a network outside the listed ones is left out, as its secret would
 * reach terminals that never use it. The APPKEY reaches a terminal only as the package
 * delivers it, so it must be handed over as a secret or given in the document.
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 * @param {{listed?: boolean, networks?: string[], secrets?: Array<{plugin: string, namespace: string, field: string, value: string}>}} [options]
 */
export function docsConfigOf(record = {}, { listed = false, networks = NETWORKS, secrets = [] } = {}) {
  if (!listed) return null;
  const handed = Array.isArray(secrets) ? secrets : [];
  const runs = NETWORKS.filter((network) => networks.includes(network));
  const given = ({ path, field }) => (typeof record[path] === 'string' && record[path].trim() !== '')
    || handed.some((secret) => secret?.namespace === 'docs' && secret?.field === field);
  const needed = ({ sectionPath }) => runs.includes(sectionPath.split('.')[0]);
  const missing = DOCS_KEYS.filter((entry) => needed(entry) && !given(entry)).map(({ path }) => path);
  if (missing.length > 0) {
    fail('CONFIG_INVALID', `${buildConfigKey('desktopExtensions')} lists ${extensionDirectoryOf(DOCS_ENTRY)}, so its ${3 * runs.length} keys are required; not set: ${missing.join(', ')}`);
  }
  const neededPaths = new Set(DOCS_KEYS.filter(needed).map(({ path }) => path));
  const namespace = releaseSectionOf(Object.fromEntries(Object.entries(record).filter(([path]) => neededPaths.has(path))), 'docs');
  const checked = validateDocsEnterprise(namespace);
  if (checked.issues) fail('CONFIG_INVALID', `invalid docs configuration: ${checked.issues.map(({ path }) => path.join('.')).join(', ')}`);
  return checked.value;
}

const MAIL_KEYS = DECLARED_RELEASE_KEYS.filter(({ namespace }) => namespace === 'mail');

/**
 * The mail plugin's fixed enterprise configuration (`plugin.mail.{webmailUrl,emailDomain}`).
 * Returns null when `forge-plugin-mail` is not listed in `deploy/build.json`; when listed,
 * both keys are required and validated by `@heluo/forge-plugin-mail/config`.
 *
 * @param {Record<string, string>} record
 * @param {{listed?: boolean}} [options]
 */
export function mailConfigOf(record = {}, { listed = false } = {}) {
  if (!listed) return null;
  const missing = MAIL_KEYS
    .filter(({ path }) => typeof record[path] !== 'string' || record[path].trim() === '')
    .map(({ path }) => path);
  if (missing.length > 0) {
    fail('CONFIG_INVALID', `${buildConfigKey('desktopExtensions')} lists ${extensionDirectoryOf(MAIL_ENTRY)}, so its keys are required; not set: ${missing.join(', ')}`);
  }
  const neededPaths = new Set(MAIL_KEYS.map(({ path }) => path));
  const namespace = releaseSectionOf(Object.fromEntries(Object.entries(record).filter(([path]) => neededPaths.has(path))), 'mail');
  const checked = validateMailEnterprise(namespace);
  if (checked.issues) {
    fail('CONFIG_INVALID', `invalid mail configuration: ${checked.issues.map(({ path }) => path.join('.')).join(', ')}`);
  }
  return checked.value;
}

const MEETING_KEYS = DECLARED_RELEASE_KEYS.filter(({ namespace }) => namespace === 'meeting');

/**
 * The meeting plugin's configuration: returns null when the extension list does not name the
 * plugin; otherwise the validated `meeting` section of the unified configuration file. Listed,
 * its one key is required: the service address is all a terminal could ever be given (the
 * meeting service proves no one, so the plugin has no credential), and without it the plugin
 * would load on every desk only to say the service is not configured. The address is the same
 * in both networks: it is a key of no network, and a zone only decides where the plugin installs.
 * The plugin's own validator judges the section (CORP-DSH-DESIGN-045 §5.1).
 *
 * @param {Record<string, string>} record the release keys that were set, each under its path
 * @param {{listed?: boolean}} [options]
 */
export function meetingConfigOf(record = {}, { listed = false } = {}) {
  if (!listed) return null;
  const missing = MEETING_KEYS.filter(({ path }) => typeof record[path] !== 'string' || record[path].trim() === '').map(({ path }) => path);
  if (missing.length > 0) {
    fail('CONFIG_INVALID', `${buildConfigKey('desktopExtensions')} lists ${extensionDirectoryOf(MEETING_ENTRY)}, so its key is required; not set: ${missing.join(', ')}`);
  }
  const namespace = releaseSectionOf(pick(record, MEETING_KEYS.map(({ path }) => path)), 'meeting');
  const checked = validateMeetingEnterprise(namespace);
  if (checked.issues) fail('CONFIG_INVALID', `invalid meeting configuration: ${checked.issues.map(({ path }) => path.join('.')).join(', ')}`);
  return checked.value;
}

/** The part of a record that lies under the given paths. */
function pick(record, paths) {
  return Object.fromEntries(paths.filter((path) => Object.hasOwn(record, path)).map((path) => [path, record[path]]));
}

/**
 * The validated configuration, from a snapshot or from a record of release keys. Validation is the
 * maker's: a value the plugin would refuse at load time is refused here, by path, before anything
 * is built.
 *
 * The record holds every key of the source alike. The maker judges the IAM keys and only those:
 * the desktop keys and the network zone keys go to the package's unified configuration file, the
 * Xiaoyuan keys to that file's `xiaoyuan` namespace and the secrets manifest; the Nacos keys are
 * the skill manager's own, read from its configuration file.
 *
 * @param {{config?: object, record?: Record<string, string>}} [source] a snapshot, or a record already read
 */
export function resolveEmployeeConfig({ config, record } = {}) {
  if (config !== undefined) return requireValidatedConfig(config);
  const picked = { ...pick(record ?? {}, IAM_RELEASE_KEYS) };
  // Employee packages target the enterprise IAM's confirmed work-number claim
  // (issues #160 and #1182): a record without an explicit mapping still ships
  // the workNo mapping, because a package without it leaves the Xiaoyuan
  // binding unusable on the desktop. An explicit mapping wins.
  if (!Object.hasOwn(picked, 'plugin.iam.profileFields')) {
    picked['plugin.iam.profileFields'] = 'workNo=employeeNumber';
  }
  return buildConfig(picked);
}

/**
 * Read the configuration document and judge it with every rule the build applies: the IAM keys by
 * the maker, the desktop, network zone, desktop extension and Xiaoyuan keys by their own
 * validators. Nothing here builds, writes or prints a value, so `env-contract.mjs` judges a
 * document with it before the build starts.
 *
 * Every source becomes the same record of paths and strings, and a refusal names the path the
 * administrator wrote. A document is the value of the `HELUO_RELEASE_CONFIG` Secret: the build
 * reads it from a mode-600 file (`configJson`), or gets it already parsed (`document`), which is
 * how `env-contract.mjs` judges it without a build. A snapshot (`config`) was judged when it was
 * made and carries no record of keys. A document is also the one source that gives the build
 * its license; it is returned under `inputs`, with whether the engineering suite ships.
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
 * @param {{config?: object, configJson?: string, removeConfigJson?: boolean,
 *   document?: Record<string, string>, buildConfig?: Record<string, string>, repoRoot?: string, secrets?: Array<object>}} [source] `secrets` are the delivered
 *   secrets a caller hands over beside the configuration; a Xiaoyuan token among them counts as given.
 * @returns {{config: object, desktopUpdate: object|null, desktopPresentation: object|null, desktopTrustedOpen: object|null,
 *   networkZones: object|null, packageSources: object|null, desktopExtensions: Array<{role: string, package: string, directory: string, networkZones?: string[]}>|null,
 *   xiaoyuan: object|null, skillsManager: object|null, pluginMarket: object|null, runtimeDependencies: object|null, telemetry: object|undefined, tokens: object[], secrets: Array<object>|null|undefined,
 *   undelivered: string[], document: Record<string, string>|undefined,
 *   inputs: {license?: string, withEngineering: boolean, pptReportArchive?: {repository: string, readToken: string, pointer: {assetId: string, sha256: string, version: string}}}}}
 */
export function readReleaseConfiguration(source = {}) {
  const { config, configJson, document: parsed, removeConfigJson = false } = source;
  // Nothing to judge from: the refusal names what is missing, not the first key it would need.
  if (config === undefined && configJson === undefined && parsed === undefined) {
    fail('BAD_ARGUMENT', 'the configuration is a document (--config-json <file>) or a snapshot that was judged already');
  }
  const document = config !== undefined ? undefined
    : configJson !== undefined ? releaseConfigFromJsonText(stagedDocument(configJson, removeConfigJson))
    : parsed;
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

function judgeConfiguration({ config, document, buildConfig, secrets = [] }) {
  // A snapshot was judged when it was made: it carries no record of keys, and nothing else is read.
  const source = config !== undefined ? {} : document;
  // Which extensions ship besides the enterprise base, and in which networks, is the repository's
  // decision, stated in its build configuration; the values are the enterprise's, in the source.
  // The two are laid into one record and scoped to the list before any rule judges them.
  const { record, leftOut } = scopedToExtensions({ ...source, ...buildConfig });
  const pluginConfig = resolveEmployeeConfig(config !== undefined ? { config } : { record });
  const desktopUpdate = desktopUpdateOf(record);
  const desktopPresentation = desktopPresentationOf(record);
  const desktopTrustedOpen = desktopTrustedOpenOf(record);
  const networkZones = networkZonesOf(record);
  if (desktopUpdate?.dev && networkZones === null) {
    fail('CONFIG_INVALID', `per-network desktop update feeds require ${NETWORK_ZONE_PATHS.dev} and ${NETWORK_ZONE_PATHS.office}`);
  }
  if (hasGatewayZones(pluginConfig.iam) && networkZones === null) {
    fail('CONFIG_INVALID', `per-network IAM gateways require ${NETWORK_ZONE_PATHS.dev} and ${NETWORK_ZONE_PATHS.office}`);
  }
  const desktopExtensions = desktopExtensionsOf(record);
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
  const docs = docsConfigOf(record, { listed: lists(DOCS_ENTRY), networks: networksOf(DOCS_ENTRY), secrets: shipped });
  const mail = mailConfigOf(record, { listed: lists(MAIL_ENTRY) });
  const meeting = meetingConfigOf(record, { listed: lists(MEETING_ENTRY) });
  const pluginMarket = pluginMarketIndexesOf(record);
  if (pluginMarket !== null && networkZones === null) {
    fail('CONFIG_INVALID', `${PLUGIN_MARKET_PATHS['dev.indexes']} and ${PLUGIN_MARKET_PATHS['office.indexes']} require ${NETWORK_ZONE_PATHS.dev} and ${NETWORK_ZONE_PATHS.office} to select the current network`);
  }
  const runtimeDependencies = runtimeDependenciesOf(record);
  if (runtimeDependencies !== null && networkZones === null) {
    fail('CONFIG_INVALID', `${RUNTIME_DEPENDENCIES_PATHS['dev.packages']} and ${RUNTIME_DEPENDENCIES_PATHS['office.packages']} require ${NETWORK_ZONE_PATHS.dev} and ${NETWORK_ZONE_PATHS.office} to select the current network`);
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
  if (docs !== null && networkZones === null) {
    fail('CONFIG_INVALID', 'plugin.docs requires common.networkZones.dev and common.networkZones.office so the installer can select the active network');
  }
  // Every source that carries keys states the package sources; a snapshot was judged when it was
  // made and carries no record. The installer picks one network's group by the zone it decides, so
  // the package has to carry the zone entries as well. Judged after the build configuration's own
  // zone rule, so a list that limits an extension to networks is reported where it is written.
  const packageSources = config === undefined ? packageSourcesOf(record) : null;
  if (packageSources !== null && networkZones === null) {
    fail('CONFIG_INVALID', `${PACKAGE_SOURCE_PATHS['dev.npmRegistry']} and the other package sources require ${NETWORK_ZONE_PATHS.dev} and ${NETWORK_ZONE_PATHS.office} to select the current network`);
  }
  const inputs = buildInputsOfDocument(document, lists(ENGINEERING_ENTRY), lists(PPT_REPORT_ENTRY));
  return {
    config: pluginConfig, desktopUpdate, desktopPresentation, desktopTrustedOpen, networkZones, packageSources, desktopExtensions, xiaoyuan, skillsManager, docs, mail, meeting, pluginMarket, runtimeDependencies, telemetry, tokens,
    secrets: shipped, undelivered: [...leftOut, ...inputs.undelivered], document, inputs: inputs.inputs,
  };
}

/** Judge a configuration source without building anything; see `readReleaseConfiguration`. */
export function judgeReleaseConfiguration(source) {
  return readReleaseConfiguration(source);
}

/**
 * The build's own inputs: whether each extension ships comes from the extension list; the
 * license and the private release-asset source come from the document alone, and a caller that
 * gives a snapshot passes the license itself. Each refusal names the path, never the value.
 */
function buildInputsOfDocument(document, withEngineering, withPptReport) {
  if (document === undefined) {
    if (withPptReport) {
      fail('CONFIG_INVALID', 'the ppt-report extension requires its private release-asset source in the release configuration document');
    }
    return { inputs: { withEngineering }, undelivered: [] };
  }
  const {
    publicLicense,
    pptReportRepository: repositoryPath,
    pptReportAssetId: assetIdPath,
    pptReportSha256: shaPath,
    pptReportVersion: versionPath,
    pptReportReadToken: tokenPath,
  } = BUILD_INPUT_PATHS;
  const license = document[publicLicense];
  if (license === undefined) fail('CONFIG_INVALID', `${publicLicense} is not set; the build needs an explicit license decision`);
  const reportPaths = [repositoryPath, assetIdPath, shaPath, versionPath, tokenPath];
  let pptReportArchive;
  if (withPptReport) {
    const missing = reportPaths.filter((path) => document[path] === undefined);
    if (missing.length > 0) {
      fail(
        'CONFIG_INVALID',
        `${buildConfigKey('desktopExtensions')} lists ${extensionDirectoryOf(PPT_REPORT_ENTRY)}, so its ${reportPaths.length} build inputs are required; not set: ${missing.join(', ')}`,
      );
    }
    let repository;
    try {
      repository = parsePptReportRepository(document[repositoryPath]);
    } catch (error) {
      fail('CONFIG_INVALID', `${repositoryPath}: ${error?.message ?? 'invalid PPT report asset repository'}`);
    }
    let pointer;
    try {
      pointer = parsePptReportArchivePointer({
        assetId: document[assetIdPath],
        sha256: document[shaPath],
        version: document[versionPath],
      });
    } catch (error) {
      const byField = { assetId: assetIdPath, sha256: shaPath, version: versionPath };
      const path = byField[error?.details?.field] ?? assetIdPath;
      fail('CONFIG_INVALID', `${path}: ${error?.message ?? 'invalid ppt-report release asset pointer'}`);
    }
    const readToken = document[tokenPath];
    if (typeof readToken !== 'string' || readToken.trim() === '' || /\s/u.test(readToken)) {
      fail('CONFIG_INVALID', `${tokenPath}: must be a non-empty GitHub token without whitespace`);
    }
    pptReportArchive = Object.freeze({ repository, readToken, pointer });
  }
  const reportPresent = reportPaths.filter((path) => document[path] !== undefined);
  return {
    inputs: {
      license,
      withEngineering,
      ...(pptReportArchive === undefined ? {} : { pptReportArchive }),
    },
    undelivered: !withPptReport ? reportPresent : [],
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

function defaultPptReportUpstream({ destination, pointer, repository, token }) {
  const request = JSON.stringify({ pointer, repository, destination });
  const childEnv = { ...process.env, PPT_REPORT_ASSET_TOKEN: token };
  delete childEnv.GH_TOKEN;
  delete childEnv.GITHUB_TOKEN;
  let stdout;
  try {
    stdout = execFileSync(process.execPath, [FETCH_PPT_REPORT_UPSTREAM_SCRIPT], {
      encoding: 'utf8',
      input: request,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 120_000,
      env: childEnv,
    });
  } catch (error) {
    const rawDetail = error?.stderr?.toString?.().trim() || error?.message || String(error);
    const detail = typeof token === 'string' && token !== '' ? rawDetail.replaceAll(token, '[REDACTED]') : rawDetail;
    fail('PPT_REPORT_UPSTREAM_FAILED', `failed to fetch and materialize ppt-report upstream archive: ${detail}`);
  }
  try {
    return JSON.parse(stdout);
  } catch {
    fail('PPT_REPORT_UPSTREAM_FAILED', 'fetch-ppt-report-upstream returned invalid JSON provenance');
  }
}

function collectPptReportEntries(snapshotDir, provenance) {
  return [
    ...filesOf(snapshotDir).map((relPath) => ({
      path: `upstream/${relPath}`,
      mode: 0o644,
      body: readFileSync(join(snapshotDir, relPath)),
    })),
    { path: 'source.json', mode: 0o644, body: Buffer.from(stableJson(provenance)) },
  ];
}

/**
 * Build one extension of the registry into `<role>-plugin/` and return its row of the employee
 * manifest. The extension comes as its registry entry, with the networks the build configuration
 * limits it to. The engineering suite is not built here: its companions and its paired base
 * version are the suite's own.
 */
function buildDesktopExtension({
  root, content, staging, version, role, packageName, networkZones, disabled,
  egmUpstreamImpl, pptReportArchive, pptReportUpstreamImpl,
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
  } else if (packageName === PPT_REPORT_ENTRY) {
    if (pptReportArchive === undefined) {
      fail('PPT_REPORT_UPSTREAM_FAILED', 'ppt-report release asset source is missing');
    }
    const snapshotDir = join(staging, 'ppt-report-upstream');
    const stagePptReport = pptReportUpstreamImpl ?? defaultPptReportUpstream;
    let provenance;
    try {
      provenance = stagePptReport({
        destination: snapshotDir,
        pointer: pptReportArchive.pointer,
        repository: pptReportArchive.repository,
        token: pptReportArchive.readToken,
      });
    } catch (error) {
      if (error instanceof EmployeePackageError) throw error;
      fail('PPT_REPORT_UPSTREAM_FAILED', error?.message ?? String(error));
    }
    if (
      provenance?.schema !== PPT_REPORT_SOURCE_SCHEMA
      || provenance.source !== 'github-release-asset'
      || provenance.assetId !== pptReportArchive.pointer.assetId
      || provenance.version !== pptReportArchive.pointer.version
      || provenance.archiveSha256 !== pptReportArchive.pointer.sha256
      || !Number.isSafeInteger(provenance.archiveBytes)
      || provenance.archiveBytes <= 0
      || typeof provenance.skillName !== 'string'
      || provenance.skillName.trim() === ''
    ) {
      fail('PPT_REPORT_UPSTREAM_FAILED', 'PPT report upstream provenance metadata is incomplete');
    }
    const baseEntries = readBundleEntries(built.tarball, { withContent: true }).map((entry) => ({
      path: entry.path,
      mode: Number.parseInt(entry.mode, 8),
      body: entry.content,
    }));
    const upstreamEntries = collectPptReportEntries(snapshotDir, provenance);
    if (upstreamEntries.length <= 1) {
      fail('PPT_REPORT_UPSTREAM_FAILED', 'PPT report upstream archive produced no files');
    }
    const basePaths = new Set(baseEntries.map((entry) => entry.path));
    const colliding = upstreamEntries.find((entry) => basePaths.has(entry.path));
    if (colliding !== undefined) {
      fail('PPT_REPORT_UPSTREAM_FAILED', `PPT report upstream collides with base bundle path: ${colliding.path}`);
    }
    writeFileSync(file, writeBundleTarball([...baseEntries, ...upstreamEntries]), { mode: 0o644 });
    upstream = {
      source: provenance.source,
      assetId: provenance.assetId,
      version: provenance.version,
      archiveSha256: provenance.archiveSha256,
    };
    process.stderr.write(
      `ppt-report upstream: asset=${upstream.assetId} version=${upstream.version} sha256=${upstream.archiveSha256}\n`,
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
 * The artifacts come from a directory that already holds `<basename>-<version>.tgz`
 * (`--companions-from`). The build fetches no companion itself: it runs on GitHub's hosted
 * runners, which reach the public npm registry but never an intranet one, and where a terminal
 * gets its packages is decided when it is installed, not when the package is built. The
 * repository itself never contains a companion binary or its source. A `required: true`
 * declaration without a directory fails the build; optional ones are skipped with a notice,
 * matching the install-time rule that a companion never blocks what it rides on.
 */
function packCompanions({ engineeringTarball, content, from }) {
  // 范围声明由首次安装/设置页按兼容性从安装器配好的企业源解析，绝不随包携带某个固定版本。
  const declarations = declaredCompanionsOf(engineeringTarball).filter((declaration) => declaration.range !== true);
  if (declarations.length === 0) return { entries: [], skipped: false };
  if (from === undefined) {
    const required = declarations.filter((declaration) => declaration.required);
    if (required.length > 0) {
      const list = required.map((declaration) => `${declaration.name}@${declaration.version}`).join(', ');
      fail('COMPANION_SOURCE_MISSING', `the engineering suite declares required companion(s) ${list}; give --companions-from`);
    }
    return { entries: [], skipped: true };
  }
  const sourceDirectory = resolve(from);
  if (!existsSync(sourceDirectory) || !statSync(sourceDirectory).isDirectory()) {
    fail('COMPANION_SOURCE_MISSING', `--companions-from is not a directory: ${sourceDirectory}`);
  }

  const engineeringDirectory = join(content, 'engineering-plugin');
  const destination = join(engineeringDirectory, COMPANION_DIRECTORY);
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  const packed = [];
  for (const declaration of declarations) {
    const expectedName = companionTarballName(declaration);
    const sourcePath = join(sourceDirectory, expectedName);
    if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
      fail('COMPANION_SOURCE_MISSING', `companion tarball is missing from --companions-from: ${expectedName}`);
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
 * @param {{tag: string, output: string, config?: object, configJson?: string, document?: Record<string, string>,
 *   removeConfigJson?: boolean,
 *   repoRoot?: string, license?: string, previousIssuers?: string[],
 *   allowDirty?: boolean, zipCommand?: string,
 *   companionsFrom?: string, buildConfig?: Record<string, string>,
 *   secrets?: Array<{plugin: string, namespace: string, field: string, value: string}>,
 *   pptReportUpstreamImpl?: Function,
 *   buildPublicReleaseImpl?: Function, buildDeliveryImpl?: Function,
 *   buildCliLaunchersImpl?: Function}} input
 *   The configuration is a document: the build reads it from a file (`configJson`, the staged
 *   file of the workflow), or gets it already parsed (`document`), as `judgeReleaseConfiguration`
 *   takes it. The `*Impl` options are injection points for tests. `secrets` are the secrets of
 *   extensions other than IAM, each by owning package, namespace and field: they travel
 *   in the package's secrets manifest, one encrypted file each (CORP-DSH-ARCH-009 §7.3).
 *   They are read here and in the delivery builder, and nowhere else: what the build
 *   returns and prints names them, never their values. With a document as the source, the
 *   declared secrets of the other extensions are read from it as well (the Xiaoyuan Pulsar
 *   tokens), and so are the license and the private PPT report release-asset source, at their
 *   paths in the document's `common.build` section.
 *   Which extensions ship, the engineering suite included, comes from the
 *   repository's build configuration, `deploy/build.json` of `repoRoot`, whatever the source;
 *   `buildConfig` is its keys already read, for a test.
 *   `removeConfigJson` deletes the document's file the moment it has been read: the workflow
 *   stages the Secret as that file, and no value of it is to stay on the runner's disk.
 */
export function buildEmployeePackage(input) {
  const root = resolve(input.repoRoot ?? repo);
  const buildPublic = input.buildPublicReleaseImpl ?? buildPublicRelease;
  const buildDeliveryOf = input.buildDeliveryImpl ?? buildDelivery;
  const output = resolve(input.output);
  const archive = `${output}.zip`;
  const privateBuild = input.privateBuild ?? 1;
  const { packageVersion, pluginVersion } = employeeVersionOf(input.tag, privateBuild);
  // A document is the whole configuration: the build's own inputs come from it alone, and the
  // caller's would be a second opinion on what the package ships.
  if ((input.configJson !== undefined || input.document !== undefined) && input.license !== undefined) {
    fail('BAD_ARGUMENT', 'a release configuration document gives the license itself (common.build.publicLicense): do not pass it as an option beside --config-json or a parsed document');
  }
  // Judged before the first build runs: a bad key must not cost a build. `env-contract.mjs stage`
  // judges the workflow's document with the same function, before the build starts.
  const {
    config, desktopUpdate, desktopPresentation, desktopTrustedOpen, networkZones, packageSources, desktopExtensions, xiaoyuan, skillsManager, docs, mail, meeting, pluginMarket, runtimeDependencies, telemetry, tokens, secrets: handed, inputs,
  } = readReleaseConfiguration({
    config: input.config, configJson: input.configJson, document: input.document, removeConfigJson: input.removeConfigJson === true,
    secrets: input.secrets, buildConfig: input.buildConfig, repoRoot: root,
  });
  // With a snapshot the caller gives the license; there is no document to defer to.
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
  const deliveredSecretValues = deliveredSecrets(config, { previousIssuers, secrets: delivered });
  const secretValues = inputs.pptReportArchive === undefined
    ? deliveredSecretValues
    : [...deliveredSecretValues, {
      name: 'common.build.secrets.pptReportReadToken',
      plaintext: Buffer.from(inputs.pptReportArchive.readToken, 'utf8'),
    }];
  const plaintextSkillsManagerUrls = skillsManager === null ? [] : NETWORKS
    .filter((network) => skillsManager[network]?.serverUrl?.startsWith('http://'))
    .map((network) => `plugin.skills-manager.${network}.serverUrl`);
  if (plaintextSkillsManagerUrls.length > 0) {
    process.stderr.write(`warning: plaintext http:// endpoint configured for ${plaintextSkillsManagerUrls.join(', ')}\n`);
  }
  const companionsFrom = input.companionsFrom;
  validateCompanionSources({ withEngineering, companionsFrom });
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
        const packed = packCompanions({ engineeringTarball: engineering.tarball, content, from: companionsFrom });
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
        pptReportArchive: inputs.pptReportArchive,
        pptReportUpstreamImpl: input.pptReportUpstreamImpl,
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
        // The plugin sections travel without secrets; telemetry belongs to the base itself.
        ...(telemetry ? { telemetry } : {}),
        ...(xiaoyuan === null ? {} : { xiaoyuan }),
        ...(skillsManager === null ? {} : { skillsManager }),
        ...(docs === null ? {} : { docs }),
        ...(mail === null ? {} : { mail }),
        ...(meeting === null ? {} : { meeting }),
        ...(pluginMarket === null ? {} : { pluginMarket }),
        ...(runtimeDependencies === null ? {} : { runtimeDependencies }),
      },
      // Both networks' package sources travel: the installer picks the group of the zone it decides.
      install: { networkZones, ...(packageSources === null ? {} : { packageSources }) },
    });
    writeFileSync(join(content, ENTERPRISE_CONFIG_FILE), enterpriseConfig);

    const cli = assembleCliAssets({
      repoRoot: root,
      assetsRoot: content,
      enterpriseTarball: delivery.privateTarball,
      version: packageVersion,
      buildCliLaunchersImpl: input.buildCliLaunchersImpl,
    });
    // Key names only: `config` is never read below this point. Which extensions ship is
    // said by the rows above, each with its role.
    const configKeys = [...delivery.configKeys, ...(desktopUpdate === null ? [] : ['desktopUpdate']), ...(networkZones === null ? [] : ['networkZones']),
      ...(packageSources === null ? [] : ['packageSources']),
      ...(desktopTrustedOpen === null ? [] : ['desktopIam']),
      ...(telemetry ? ['telemetry'] : []), ...(xiaoyuan === null ? [] : ['xiaoyuan']), ...(skillsManager === null ? [] : ['skillsManager']), ...(docs === null ? [] : ['docs']), ...(mail === null ? [] : ['mail']),
      ...(pluginMarket === null ? [] : ['pluginMarket']), ...(runtimeDependencies === null ? [] : ['runtimeDependencies'])];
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
    const fetchedSkillDirs = (desktopExtensions ?? []).flatMap(({ package: pkg, disabled }) => {
      if (disabled) return [];
      if (pkg === EGM_ENTRY) return [{ bundle: 'forge-plugin-egm', dir: join(staging, 'egm-upstream'), layout: 'skills-subdir' }];
      if (pkg === PPT_REPORT_ENTRY) return [{ bundle: 'forge-plugin-ppt-report', dir: join(staging, 'ppt-report-upstream'), layout: 'root-skill' }];
      return [];
    });
    try {
      (input.residentContextGateImpl ?? assertResidentContextBudgetSync)({
        root,
        desktopExtensions,
        fetchedSkillDirs,
        now: input.now ?? new Date().toISOString(),
      });
    } catch (error) {
      if (error instanceof EmployeePackageError) throw error;
      fail('RESIDENT_CONTEXT_EXCEEDED', error?.message ?? String(error));
    }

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
    configJson: options.configJson,
    removeConfigJson: options.removeConfigJson,
    companionsFrom: options.companionsFrom,
    previousIssuers: options.previousIssuers,
    privateBuild: options.privateBuild,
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
