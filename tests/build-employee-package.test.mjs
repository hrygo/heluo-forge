/**
 * Employee package builder tests (CORP-DSH-PLAN-026 §4.0).
 *
 * The builder is the only step that turns the enterprise configuration into
 * something employees receive. These tests pin three things: every mapped key
 * reaches its plugin field or is refused by name; the package is complete and
 * self-verifying; and a configuration value travels only where it belongs (the
 * patch layer for non-secret settings, a 0600 file for the client secret).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { readNetworkZoneRules, readSecretsDelivery, SECRETS_DELIVERY_FILE, SECRETS_DIRECTORY } from '../scripts/init-enterprise-plugin.mjs';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { COMPANION_DIRECTORY, COMPANION_MANIFEST_FILE, companionTarballName, parseCompanionManifest } from '../scripts/lib/companion-manifest.mjs';
import { ENTERPRISE_CONFIG_FILE, ENTERPRISE_CONFIG_SCHEMA, parseEnterpriseConfig } from '../scripts/lib/enterprise-config-file.mjs';

import {
  buildCoremailEmployeePackage,
  buildEmployeePackage,
  coremailBuildChannel,
  EMPLOYEE_MANIFEST_FILE,
  employeeVersionOf,
  judgeReleaseConfiguration,
  parseArguments,
  readReleaseConfiguration,
  resolveEmployeeConfig,
  xiaoyuanDeclarationProblems,
} from '../scripts/build-employee-package.mjs';
import { releaseManifestOf } from '../scripts/lib/release-manifest.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { buildConfig, parseEnvConfig, PrivateBundleError, resolveBundleConfig } from '../scripts/lib/private-bundle.mjs';
import {
  DECLARED_RELEASE_KEYS,
  DESKTOP_EXTENSION_REGISTRY,
  GITEE_ENTRIES as GITEE_PRIVATE_CONFIG,
  IAM_ENTRIES as IAM_PRIVATE_CONFIG,
  IAM_RELEASE_KEYS,
  NETWORK_ZONE_PATHS,
  RELEASE_CONFIG_SECRET,
  RELEASE_DOCUMENT_KEYS,
  SECRET_RELEASE_PATHS,
  buildConfigOf,
  buildConfigFromJsonText,
  coremailBundledOf,
  desktopExtensionZonesPath,
  desktopExtensionsOf,
  desktopPresentationOf,
  desktopUpdateOf,
  networkZonesOf,
  releaseConfigFromJsonText,
  releaseDocumentOf,
  releaseSectionOf,
} from '../scripts/lib/release-config.mjs';

import { readZipEntries } from '../scripts/lib/zip-archive.mjs';
import { buildDelivery } from '../scripts/release-delivery.mjs';
import { buildPrivateTarball } from '../scripts/lib/private-bundle.mjs';
import { copyExtensionSources, documentEnv, documentTextOf, fakeCliLauncherBytes, fakeCliLaunchers, fakePublicBuilder, FREE_FORM, publicTarball, selectionOf, sha256Of, SKILLS_MANAGER, SKILLS_MANAGER_LISTED, SKILLS_MANAGER_SECRETS, sourceRepo, temp, TOOL_ROOT, VALUES, setSyntheticEgmLock, stageSyntheticEgmArchive, writeSyntheticEgmArchive, XIAOYUAN, XIAOYUAN_LISTED, XIAOYUAN_TOKENS } from './support/employee-package-fixture.mjs';
import { readUpdateConfig } from '../services/forge-desktop/src/updater.mjs';
import { inspectEmployeePackage, readDesktopIamPolicy, readDesktopPresentation, readTrustedOpenPolicy } from '../services/forge-desktop/src/first-run.mjs';
import { ENTERPRISE_FIELDS } from '../packages/forge-plugin-xiaoyuan/src/config.mjs';

/** The unified configuration file of a built package, parsed. */
const enterpriseConfigOf = (output) => {
  const parsed = parseEnterpriseConfig(readFileSync(join(output, ENTERPRISE_CONFIG_FILE), 'utf8'));
  assert.equal(parsed.ok, true, `the package's ${ENTERPRISE_CONFIG_FILE} is not well-formed: ${parsed.reason ?? ''}`);
  return parsed.value;
};

/** The release configuration document as the staging step hands it to the build: a mode-600 file. */
function writeDocument(t, values, { text } = {}) {
  const file = join(temp(t, 'forge-employee-document-'), 'release-config.json');
  writeFileSync(file, text ?? `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/**
 * The document an administrator saves for these values: its two parts, a section per namespace,
 * and the keys it can carry at their paths and no other.
 */
const documentOf = (values) => releaseDocumentOf(Object.fromEntries(Object.entries(values).filter(([key]) => RELEASE_DOCUMENT_KEYS.includes(key))));
/** A document with more leaves at their paths, declared or not: an administrator can write anything. */
function withLeaves(text, leaves) {
  const document = JSON.parse(text);
  for (const [path, value] of Object.entries(leaves)) {
    const steps = path.split('.');
    let at = document;
    for (const step of steps.slice(0, -1)) at = at[step] ??= {};
    at[steps.at(-1)] = value;
  }
  return `${JSON.stringify(document, null, 2)}\n`;
}
/** The environment of a rehearsal that hands a document over: the one variable the staging step reads. */
const envOf = (text) => ({ [RELEASE_CONFIG_SECRET]: text });

/**
 * Every IAM value of the fixture, the client secret included. Each is unlike anything a
 * manifest or a source file could hold for its own reasons, so "the value is absent" is a
 * real statement; the one scope left out is the standard `openid`, a word of the plugin's own source.
 */
const IAM_VALUES = [
  VALUES['plugin.iam.discoveryUrl'], VALUES['plugin.iam.revocationEndpoint'], VALUES['plugin.iam.clientId'],
  ...VALUES['plugin.iam.scopes'].split(' ').filter((scope) => scope !== 'openid'),
  VALUES['plugin.iam.managedModels.baseURL'], VALUES['plugin.iam.defaultProvider'], VALUES['plugin.iam.clientSecretRef'],
  VALUES['plugin.iam.secrets.clientSecret'],
];

/** The four files the unified configuration file replaces: a package never carries one again. */
const RETIRED_SIDECARS = ['desktop-update.json', 'desktop-iam.json', 'desktop-presentation.json', 'network-zones.json'];

const TELEMETRY = {
  'plugin.telemetry.clusterName': 'forge-test',
  'plugin.telemetry.dev.clusterNodes': 'https://es-dev.corp.example',
  'plugin.telemetry.office.clusterNodes': 'https://es-office.corp.example',
  'plugin.telemetry.secrets.username': 'synthetic-es-writer',
  'plugin.telemetry.secrets.password': 'synthetic-es-credential',
};

test('every extension besides the enterprise base is one role of the list: the employee package builds it, the manifest says it, a desktop job stages it as it is', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-extensions-');
  copyExtensionSources(root);
  const builds = { buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers };
  // The extension keys of a configuration go to the build apart from its values: they are the
  // repository's build configuration, which a document never carries.
  const build = (name, configuration) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name), env: documentEnv({ ...VALUES, ...configuration }),
    buildConfig: selectionOf(configuration), ...builds,
  });
  /** What a desktop job does with a built package: it copies the package, inspects the copy and builds nothing. */
  const stage = (source, name) => {
    const content = join(out, name);
    cpSync(source.output, content, { recursive: true });
    const inspection = inspectEmployeePackage(content);
    assert.equal(inspection.ok, true, inspection.problems?.join('，'));
    return inspection;
  };
  const roles = (inspection) => inspection.manifest.packages.map(({ role }) => role);
  const dev = 'http://devops.corp.example';
  const office = 'http://devopsbg.corp.example';
  const rules = { 'common.networkZones.dev': dev, 'common.networkZones.office': office };
  const expertsZones = desktopExtensionZonesPath('forge-plugin-experts');

  // No extension key in the build configuration: the package declares none, and a desktop job stages none.
  const none = build('none', {});
  assert.deepEqual(enterpriseConfigOf(none.output).install, {});
  assert.equal(none.configKeys.includes('desktopExtensions'), false);
  assert.deepEqual(none.packages.map(({ role }) => role), ['enterprise'], 'no Xiaoyuan plugin when the list does not name it');
  assert.equal(enterpriseConfigOf(none.output).config.xiaoyuan, undefined);
  assert.deepEqual(roles(stage(none, 'none-staged')), ['enterprise']);

  const es = { ...rules, ...TELEMETRY };
  for (const key of Object.keys(es).filter(k => k.startsWith('plugin.'))) {
    expectCode(() => build('invalid', { ...es, [key]: '' }), 'CONFIG_INVALID', /plugin\.telemetry/u);
  }
  expectCode(() => build('invalid', { ...es, 'plugin.telemetry.dev.clusterNodes': 'http://bad.corp.example/path' }), 'CONFIG_INVALID', /plugin\.telemetry/u);
  expectCode(() => build('invalid', TELEMETRY), 'CONFIG_INVALID', /common\.networkZones/u);
  const sharedNode = 'http://es.corp.example:9200';
  const sharedEs = build('shared-es', {
    ...es, 'plugin.telemetry.dev.clusterNodes': sharedNode, 'plugin.telemetry.office.clusterNodes': sharedNode,
  });
  assert.ok(stage(sharedEs, 'shared-es-staged').manifest.configKeys.includes('telemetry'));
  assert.deepEqual(enterpriseConfigOf(sharedEs.output).config.telemetry, {
    clusterName: 'forge-test', dev: { clusterNodes: sharedNode }, office: { clusterNodes: sharedNode },
  });
  const builtEs = build('telemetry', es);
  assert.deepEqual(roles(stage(builtEs, 'es-staged')), ['enterprise']);
  assert.deepEqual(enterpriseConfigOf(builtEs.output).config.telemetry, {
    clusterName: 'forge-test', dev: { clusterNodes: es['plugin.telemetry.dev.clusterNodes'] },
    office: { clusterNodes: es['plugin.telemetry.office.clusterNodes'] },
  });
  assert.deepEqual(readSecretsDelivery(builtEs.output).entries.map(e => e.ref), [VALUES['plugin.iam.clientSecretRef'], 'telemetry_username', 'telemetry_password']);

  // One registry holds every plugin the package can carry besides the enterprise base: the
  // engineering suite and the DOP workbench are extensions like the three that can be limited to
  // networks. Which ship is the repository's decision, in its build configuration, one list for all
  // of them: the list names each by its plugin directory under packages/, as the file is written,
  // while the role stays what the manifest's row and the package's directory are named by. The
  // build writes the list into the manifest's rows, in the order of the list, and a desktop job
  // follows the package. The configuration file carries the zone rules alone.
  assert.deepEqual(DESKTOP_EXTENSION_REGISTRY, [
    { role: 'engineering', package: '@heluo/forge-engineering-bundle', directory: 'forge-engineering-bundle', zoneKey: false },
    { role: 'xiaoyuan', package: '@heluo/forge-plugin-xiaoyuan', directory: 'forge-plugin-xiaoyuan', zoneKey: true },
    { role: 'skills-manager', package: '@heluo/forge-plugin-skills-manager', directory: 'forge-plugin-skills-manager', zoneKey: true },
    { role: 'experts', package: '@heluo/forge-plugin-experts', directory: 'forge-plugin-experts', zoneKey: true },
    { role: 'devops-workbench', package: '@heluo/forge-plugin-devops-workbench', directory: 'forge-plugin-devops-workbench', zoneKey: false },
    { role: 'egm', package: '@heluo/forge-plugin-egm', directory: 'forge-plugin-egm', zoneKey: false },
    { role: 'desktop-actions', package: '@heluo/forge-plugin-desktop-actions', directory: 'forge-plugin-desktop-actions', zoneKey: false },
  ]);
  const standard = build('standard', { 'common.build.desktopExtensions': 'forge-plugin-skills-manager' });
  assert.deepEqual(enterpriseConfigOf(standard.output).install, {});
  assert.equal(standard.configKeys.includes('desktopExtensions'), false);
  assert.deepEqual(roles(stage(standard, 'standard-staged')), ['enterprise', 'skills-manager']);
  // Its full package name is the same extension, in the list and in a zone key.
  const named = build('named', { 'common.build.desktopExtensions': '@heluo/forge-plugin-skills-manager' });
  assert.deepEqual(named.packages.map(({ role }) => role), ['enterprise', 'skills-manager']);
  const namedZoned = build('named-zoned', { 'common.build.desktopExtensions': '@heluo/forge-plugin-experts', [expertsZones]: 'office', ...rules });
  assert.deepEqual(stage(namedZoned, 'named-zoned-staged').manifest.packages.find(({ role }) => role === 'experts')?.networkZones, ['office']);
  const toggled = build('toggled', { 'common.build.desktopExtensions': 'forge-plugin-experts, forge-plugin-skills-manager' });
  assert.deepEqual(enterpriseConfigOf(toggled.output).install, {});
  const toggledInspection = stage(toggled, 'toggled-staged');
  assert.deepEqual(roles(toggledInspection), ['enterprise', 'experts', 'skills-manager']);
  for (const entry of toggledInspection.manifest.packages.slice(1)) {
    assert.equal(Object.hasOwn(entry, 'networkZones'), false, '未声明的条目不带区域字段');
  }
  // The staged copy is the built package: every row, file and digest is the build's.
  assert.deepEqual(toggledInspection.manifest.packages, toggled.packages);
  for (const { file, sha256 } of toggled.packages) assert.equal(sha256Of(readFileSync(join(toggled.output, file))), sha256, file);

  // The DOP workbench is a role like the others (issue #993): listed, the package carries it
  // where a desktop job stages it, in both networks, and it takes no configuration key.
  const workbench = build('workbench', { 'common.build.desktopExtensions': 'forge-plugin-skills-manager, forge-plugin-devops-workbench' });
  const workbenchInspection = stage(workbench, 'workbench-staged');
  assert.deepEqual(roles(workbenchInspection), ['enterprise', 'skills-manager', 'devops-workbench']);
  assert.equal(workbenchInspection.manifest.packages.find(({ role }) => role === 'devops-workbench').name, '@heluo/forge-plugin-devops-workbench');
  for (const entry of workbenchInspection.manifest.packages.slice(1)) {
    assert.equal(Object.hasOwn(entry, 'networkZones'), false, '不限区的条目不带区域字段');
  }
  assert.deepEqual(enterpriseConfigOf(workbench.output).install, {}, 'the workbench needs no network zone entry');
  assert.equal(workbenchInspection.extensions.length, 2, 'the shell hands both archives to the installer');
  assert.ok(workbenchInspection.extensions.some((file) => basename(file).includes('devops-workbench')));

  // 适用区域声明（issue #776）：区域由文档自己的键给出，随包声明，清单条目带区域。
  const zoned = build('zoned', { 'common.build.desktopExtensions': 'forge-plugin-experts, forge-plugin-skills-manager', [expertsZones]: 'office', ...rules });
  assert.deepEqual(enterpriseConfigOf(zoned.output).install, { networkZones: { dev, office } });
  const zonedInspection = stage(zoned, 'zoned-staged');
  assert.deepEqual(zonedInspection.manifest.packages.find(({ role }) => role === 'experts')?.networkZones, ['office']);
  assert.equal(Object.hasOwn(zonedInspection.manifest.packages.find(({ role }) => role === 'skills-manager'), 'networkZones'), false, '未声明的条目不带区域字段');

  // A bad list is refused by name, before anything is built: where it is written, in the build
  // configuration of the source. The builds below give none, so each reads the file the way the
  // workflow's checkout has it, `deploy/build.json` under the root being built.
  const calls = [];
  const fromFile = (source) => {
    mkdirSync(join(root, 'deploy'), { recursive: true });
    writeFileSync(join(root, 'deploy', 'build.json'), `${JSON.stringify({ build: source }, null, 2)}\n`);
    return buildEmployeePackage({
      repoRoot: root, tag: 'v1.2.3', output: join(out, 'refused'), env: documentEnv(VALUES),
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    });
  };
  for (const [source, code, pattern] of [
    [{ desktopExtensions: 'forge-plugin-skills-manager, tools' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.desktopExtensions lists tools, which is not a desktop extension of this repository/u],
    [{ desktopExtensions: 'forge-plugin-experts,forge-plugin-experts' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.desktopExtensions lists forge-plugin-experts twice$/u],
    // A role is not a name the list takes: the file names an extension by its plugin directory.
    [{ desktopExtensions: 'skills-manager' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.desktopExtensions lists skills-manager, which is not a desktop extension of this repository/u],
    // A zone key counts only for an extension the list names.
    [{ desktopExtensions: 'forge-plugin-skills-manager', extensionZones: { 'forge-plugin-experts': 'office' } }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-experts is set, but build\.desktopExtensions does not list forge-plugin-experts$/u],
    [{ desktopExtensions: 'forge-plugin-skills-manager', extensionZones: { 'forge-plugin-skills-manager': 'dev, intranet' } }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-skills-manager must list dev, office or both, at most once each$/u],
    // 区域要靠包内的判定规则才能确定：没有判定入口时出包即拒绝，不留到桌面作业才发现。
    [{ desktopExtensions: 'forge-plugin-experts', extensionZones: { 'forge-plugin-experts': 'office' } }, 'DESKTOP_CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-experts limits forge-plugin-experts to networks, but the configuration gives no network zone entries$/u],
    // The suite and the workbench run in both networks: a zone key for either is not a key at all.
    [{ desktopExtensions: 'forge-plugin-skills-manager', extensionZones: { 'forge-engineering-bundle': 'dev' } }, 'CONFIG_UNKNOWN_KEY',
      /^unknown configuration key in deploy\/build\.json: build\.extensionZones\.forge-engineering-bundle \(refusing to guess where it belongs; plugin directories that can be limited to networks: forge-plugin-xiaoyuan, forge-plugin-skills-manager, forge-plugin-experts\)$/u],
    [{ desktopExtensions: 'forge-plugin-devops-workbench', extensionZones: { 'forge-plugin-devops-workbench': 'office' } }, 'CONFIG_UNKNOWN_KEY',
      /^unknown configuration key in deploy\/build\.json: build\.extensionZones\.forge-plugin-devops-workbench \(refusing to guess where it belongs; plugin directories that can be limited to networks: forge-plugin-xiaoyuan, forge-plugin-skills-manager, forge-plugin-experts\)$/u],
    [{ desktopExtensions: 'forge-plugin-xiaoyuan', extensionZones: { xiaoyuan: 'office' } }, 'CONFIG_UNKNOWN_KEY',
      /^unknown configuration key in deploy\/build\.json: build\.extensionZones\.xiaoyuan \(refusing to guess where it belongs; plugin directories that can be limited to networks: /u],
    [{ desktopExtensions: 'forge-plugin-xiaoyuan', extensionZones: { 'forge-plugin-xiaoyuan': 'office', '@heluo/forge-plugin-xiaoyuan': 'dev' } }, 'CONFIG_INVALID',
      /^deploy\/build\.json: build\.extensionZones names forge-plugin-xiaoyuan twice: as forge-plugin-xiaoyuan and @heluo\/forge-plugin-xiaoyuan$/u],
    // Xiaoyuan is an extension like the others: listed, the package carries it and needs its keys (the next test).
    [{ desktopExtensions: 'forge-plugin-xiaoyuan' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.desktopExtensions lists forge-plugin-xiaoyuan, so its nine keys are required; not set: plugin\.xiaoyuan\.dev\.apiBaseUrl/u],
    // A disabled list only names a listed extension, once each, and not those on a dedicated install path.
    [{ desktopExtensions: 'forge-plugin-skills-manager', disabledExtensions: 'tools' }, 'CONFIG_INVALID',
      /^deploy\/build\.json: build\.disabledExtensions lists tools, which is not a desktop extension of this repository/u],
    [{ desktopExtensions: 'forge-plugin-experts', disabledExtensions: 'forge-plugin-experts, forge-plugin-experts' }, 'CONFIG_INVALID',
      /^deploy\/build\.json: build\.disabledExtensions lists forge-plugin-experts twice$/u],
    [{ desktopExtensions: 'forge-plugin-skills-manager', disabledExtensions: 'forge-plugin-experts' }, 'CONFIG_INVALID',
      /^deploy\/build\.json: build\.disabledExtensions lists forge-plugin-experts, but deploy\/build\.json: build\.desktopExtensions does not list it$/u],
    [{ desktopExtensions: 'forge-engineering-bundle', disabledExtensions: 'forge-engineering-bundle' }, 'CONFIG_INVALID',
      /^deploy\/build\.json: build\.disabledExtensions lists forge-engineering-bundle, which installs through its own assembly channel/u],
    [{ desktopExtensions: 'forge-plugin-xiaoyuan', disabledExtensions: 'forge-plugin-xiaoyuan' }, 'CONFIG_INVALID',
      /^deploy\/build\.json: build\.disabledExtensions lists forge-plugin-xiaoyuan, which installs through its own assembly channel/u],
    // The file has one section, `build`, and its keys are strings.
    [{ desktopExtensions: ['forge-plugin-egm'] }, 'CONFIG_INVALID', /^build\.desktopExtensions must be a string$/u],
    [{ desktopExtensions: 'forge-plugin-experts', disabledExtensions: ['forge-plugin-experts'] }, 'CONFIG_INVALID', /^build\.disabledExtensions must be a string$/u],
    ['engineering', 'CONFIG_INVALID', /^build must be a JSON object$/u],
  ]) {
    assert.throws(() => fromFile(source), (error) => {
      assert.equal(error.code, code, `${pattern.source}: got ${error.code}: ${error.message}`);
      assert.match(error.message, pattern);
      return true;
    });
  }
  assert.equal(calls.length, 0, 'refused before the first build');
  assert.equal(existsSync(join(out, 'refused')), false);
  // The list is read from the source being built, whatever the source of the values: a file of
  // keys lists no extension either, and a checkout without the file ships the enterprise base alone.
  rmSync(join(root, 'deploy'), { recursive: true, force: true });
  const bare = buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, 'bare'), configPath: writeEnvFile(t, VALUES), license: 'Apache-2.0', ...builds,
  });
  assert.deepEqual(bare.packages.map(({ role }) => role), ['enterprise']);
  // A file of keys lists no extension: the list is not one of its keys, and writing it there is refused by name.
  const listed = writeEnvFile(t, { ...VALUES, 'common.build.desktopExtensions': 'skills-manager' });
  assert.throws(() => parseEnvConfig(readFileSync(listed, 'utf8'), { allowSecret: true }), { code: 'CONFIG_UNKNOWN_KEY', message: /unknown key "common\.build\.desktopExtensions".*stated by deploy\/build\.json/u });
  const oldZone = writeEnvFile(t, { ...VALUES, 'common.build.extensionZones.xiaoyuan': 'office' });
  assert.throws(() => parseEnvConfig(readFileSync(oldZone, 'utf8'), { allowSecret: true }), { code: 'CONFIG_UNKNOWN_KEY', message: /unknown key "common\.build\.extensionZones\.xiaoyuan".*stated by deploy\/build\.json/u });
  // Any other key that is not a file key keeps the plain refusal.
  assert.throws(() => parseEnvConfig('common.build.publicLicense=Apache-2.0'), { code: 'CONFIG_UNKNOWN_KEY', message: /^\.env line 1: unknown key "common\.build\.publicLicense" \(refusing to guess where it belongs\)$/u });
});

test('the employee package carries Xiaoyuan when the list names it: connection in the unified file, tokens in the secrets manifest, the row only on', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-xiaoyuan-');
  copyExtensionSources(root);
  const build = (name, env, { secrets, calls } = {}) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name), env: documentEnv({ ...VALUES, ...env }), secrets,
    buildConfig: selectionOf(env),
    buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const LISTED = { 'common.build.desktopExtensions': 'forge-plugin-xiaoyuan' };

  // Not listed, the package carries no Xiaoyuan plugin and delivers none of its keys. They are the
  // enterprise's values in the document for an extension this tag does not ship: left out with
  // their tokens and named by path, and no refusal comes of it.
  for (const [index, key] of ['plugin.xiaoyuan.botName', 'plugin.xiaoyuan.dev.apiBaseUrl', 'plugin.xiaoyuan.dev.secrets.pulsarToken', 'plugin.xiaoyuan.office.secrets.pulsarToken'].entries()) {
    const leftOut = build(`left-out-${index}`, { [key]: XIAOYUAN[key] });
    assert.deepEqual(leftOut.packages.map(({ role }) => role), ['enterprise'], key);
    assert.equal(enterpriseConfigOf(leftOut.output).config.xiaoyuan, undefined, key);
    assert.deepEqual(leftOut.deliveredSecrets, ['iam.clientSecret'], `${key} is not delivered`);
    const judged = readReleaseConfiguration({ env: documentEnv({ ...VALUES, [key]: XIAOYUAN[key] }), buildConfig: {} });
    assert.deepEqual(judged.undelivered, [key]);
    assert.equal(judged.xiaoyuan, null);
  }

  // Listed, all nine keys are required. Both are refused before the first build runs, naming
  // the keys, never a value.
  for (const [env, pattern] of [
    [LISTED, /nine keys are required; not set: plugin\.xiaoyuan\.dev\.apiBaseUrl, plugin\.xiaoyuan\.dev\.brokerUrl/u],
    // The bot name is one of the nine: the plugin refuses a configuration without a name,
    // so it has no default here. Which environment is in use is not a key at all; the
    // plugin takes it from the network zone.
    [{ ...LISTED, ...XIAOYUAN, 'plugin.xiaoyuan.botName': ' ' }, /nine keys are required; not set: plugin\.xiaoyuan\.botName$/u],
    // A token reaches a terminal only as the package delivers it, and no administrator
    // supplies a reference afterwards: a blank token is refused like any missing key.
    [{ ...LISTED, ...XIAOYUAN, 'plugin.xiaoyuan.dev.secrets.pulsarToken': '' }, /nine keys are required; not set: plugin\.xiaoyuan\.dev\.secrets\.pulsarToken$/u],
    [{ ...LISTED, ...XIAOYUAN, 'plugin.xiaoyuan.office.secrets.pulsarToken': '   ' }, /nine keys are required; not set: plugin\.xiaoyuan\.office\.secrets\.pulsarToken$/u],
    // Complete, but not something the plugin accepts.
    [{ ...LISTED, ...XIAOYUAN, 'plugin.xiaoyuan.office.brokerUrl': 'https://oa.corp.example:6651' }, /invalid Xiaoyuan configuration: office/u],
    // A blank value counts as not set; one that is merely too long is the plugin's to refuse.
    [{ ...LISTED, ...XIAOYUAN, 'plugin.xiaoyuan.botName': 'x'.repeat(257) }, /invalid Xiaoyuan configuration: botName/u],
  ]) {
    const calls = [];
    expectCode(() => build('refused', env, { calls }), 'CONFIG_INVALID', pattern);
    assert.equal(calls.length, 0, 'refused before the first build');
  }

  // A value is written trimmed: what an administrator pastes with surrounding whitespace is the value itself.
  const built = build('employee', { ...LISTED, ...XIAOYUAN, 'plugin.xiaoyuan.botName': ' 企业助手 ' });
  assert.deepEqual(built.packages.map(({ role }) => role), ['enterprise', 'xiaoyuan']);
  // What the plugin reads from the base object: both connections, the namespace under the
  // `aim` tenant, and the name. Which connection is in use is left to the network zone.
  assert.deepEqual(enterpriseConfigOf(built.output).config.xiaoyuan, {
    dev: {
      apiBaseUrl: XIAOYUAN['plugin.xiaoyuan.dev.apiBaseUrl'], brokerUrl: XIAOYUAN['plugin.xiaoyuan.dev.brokerUrl'], pulsarNamespace: 'aim/dev-only',
    },
    office: {
      apiBaseUrl: XIAOYUAN['plugin.xiaoyuan.office.apiBaseUrl'], brokerUrl: XIAOYUAN['plugin.xiaoyuan.office.brokerUrl'], pulsarNamespace: 'aim/oa-only',
    },
    botName: '企业助手',
  });
  // The namespace is the plugin's section of the document as it was written, group for group and
  // name for name, without its two tokens: nothing is assembled from the keys. The plugin's
  // validator is the only change on the way, putting the namespace under the `aim` tenant.
  const section = releaseSectionOf({ ...XIAOYUAN, 'plugin.xiaoyuan.botName': ' 企业助手 ' }, 'xiaoyuan');
  assert.deepEqual(Object.keys(section), ['dev', 'office', 'botName']);
  const { dev: devConnection, office: officeConnection, ...named } = section;
  assert.deepEqual(enterpriseConfigOf(built.output).config.xiaoyuan, {
    ...named, dev: { ...devConnection, pulsarNamespace: `aim/${devConnection.pulsarNamespace}` }, office: { ...officeConnection, pulsarNamespace: `aim/${officeConnection.pulsarNamespace}` },
  });
  for (const key of XIAOYUAN_TOKENS) {
    assert.equal(JSON.stringify(section).includes(XIAOYUAN[key]), false, `${key} does not travel in the section`);
    assert.equal(releaseSectionOf({ [key]: XIAOYUAN[key] }, 'xiaoyuan'), undefined, `${key} alone makes no section`);
  }
  assert.ok(built.configKeys.includes('xiaoyuan'));
  const plugin = built.packages.find((entry) => entry.role === 'xiaoyuan');
  assert.equal(plugin.version, built.packages.find(({ role }) => role === 'enterprise').version);
  const entries = readBundleEntries(join(built.output, plugin.file), { withContent: true });
  const pluginManifest = JSON.parse(entries.find(({ path }) => path === 'package.json').content);
  assert.equal(pluginManifest.peerDependencies['@heluo/forge-enterprise-bundle'], plugin.version);
  assert.equal(pluginManifest.exports['./package.json'], './package.json');
  assert.equal(pluginManifest.exports['./locale/*.json'], './locale/*.json');
  // What the Host lists the plugin by: a title, a description and a detail page in each language.
  for (const [language, title] of [['zh', '小原AI助手'], ['en', 'XiaoYuan AI Assistant']]) {
    const locale = entries.find(({ path }) => path === `locale/${language}.json`);
    assert.ok(locale, `Missing plugin display metadata for ${language}`);
    const { meta } = JSON.parse(locale.content);
    assert.equal(meta.title, title);
    assert.match(meta.description, /\S/u);
    const detail = entries.find(({ path }) => path === meta.detail);
    assert.ok(detail, `Missing plugin details for ${language}`);
    assert.equal(detail.content.toString('utf8').split('\n', 1)[0], `# ${title}`);
  }
  // The row says the plugin is on and carries nothing else; no file inside the plugin holds a value.
  const patch = entries.find(({ path }) => path === 'cordis.patch.yml').content.toString('utf8');
  assert.match(patch, /config:\s*\n\s+enabled: true\s*$/u);
  assert.doesNotMatch(patch, /botName|defaultEnvironment|apiBaseUrl|brokerUrl|pulsarNamespace|synthetic-/u);
  assert.equal(entries.some(({ path }) => path === 'private-environments.json'), false);
  assert.equal(pluginManifest.files.includes('private-environments.json'), false);
  // The two tokens travel in the secrets manifest under the references the plugin reads.
  const delivery = readSecretsDelivery(built.output);
  assert.deepEqual(delivery.entries.map(({ plugin: owner, namespace, ref, file }) => [owner, namespace, ref, file]), [
    ['@heluo/forge-core-iam', 'iam', VALUES['plugin.iam.clientSecretRef'], 'iam-client-secret.txt'],
    ['@heluo/forge-plugin-xiaoyuan', 'xiaoyuan', 'xiaoyuan_dev_pulsar_token', 'xiaoyuan-dev-pulsar-token.txt'],
    ['@heluo/forge-plugin-xiaoyuan', 'xiaoyuan', 'xiaoyuan_office_pulsar_token', 'xiaoyuan-office-pulsar-token.txt'],
  ]);
  assert.equal(delivery.entries[1].bytes.toString('utf8'), XIAOYUAN['plugin.xiaoyuan.dev.secrets.pulsarToken']);
  assert.equal(delivery.entries[2].bytes.toString('utf8'), XIAOYUAN['plugin.xiaoyuan.office.secrets.pulsarToken']);
  assert.equal(built.secretEmbedded, true);
  assert.deepEqual(built.deliveredSecrets, ['iam.clientSecret', 'xiaoyuan.dev.pulsarToken', 'xiaoyuan.office.pulsarToken']);
  assert.equal(inspectEmployeePackage(built.output).ok, true);
  // Nothing outside `secrets/` holds a token: not the plugin, not the configuration file, not a list.
  const publicText = [ENTERPRISE_CONFIG_FILE, EMPLOYEE_MANIFEST_FILE, 'SHA256SUMS', plugin.file]
    .map((file) => readFileSync(join(built.output, file), 'utf8')).join('\n') + patch
    + JSON.stringify(releaseManifestOf(built, { bodySha256: 'a'.repeat(64) }));
  for (const key of XIAOYUAN_TOKENS) assert.equal(publicText.includes(XIAOYUAN[key]), false, key);
  assert.match(publicText, /企业助手/u, 'the bot name is configuration and is in the file');

  // A token may also be handed over beside the keys, as the build receives a delivered secret:
  // it fills its key's field and travels exactly as a key's value does.
  const { 'plugin.xiaoyuan.dev.secrets.pulsarToken': dev, 'plugin.xiaoyuan.office.secrets.pulsarToken': office, ...connection } = XIAOYUAN;
  const tokenOf = (field, value) => ({ plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', field, value });
  const tokens = [tokenOf('dev.pulsarToken', dev), tokenOf('office.pulsarToken', office)];
  const handed = build('handed', { ...LISTED, ...connection }, { secrets: tokens });
  assert.deepEqual(handed.packages.map(({ role }) => role), ['enterprise', 'xiaoyuan']);
  assert.deepEqual(enterpriseConfigOf(handed.output).config.xiaoyuan, enterpriseConfigOf(built.output).config.xiaoyuan);
  assert.deepEqual(handed.deliveredSecrets, built.deliveredSecrets);
  assert.deepEqual(readSecretsDelivery(handed.output).entries.map(({ ref, bytes }) => [ref, bytes.toString('utf8')]), [
    [VALUES['plugin.iam.clientSecretRef'], VALUES['plugin.iam.secrets.clientSecret']], ['xiaoyuan_dev_pulsar_token', dev], ['xiaoyuan_office_pulsar_token', office],
  ]);
  // Without the list a handed-over token has no row to reach: it is left out like a key, and the
  // package carries the IAM client secret alone.
  const unlisted = build('handed-unlisted', {}, { secrets: tokens });
  assert.deepEqual(unlisted.packages.map(({ role }) => role), ['enterprise']);
  assert.deepEqual(unlisted.deliveredSecrets, ['iam.clientSecret']);
  assert.deepEqual(readReleaseConfiguration({ env: documentEnv(VALUES), secrets: tokens, buildConfig: {} }).secrets, []);
  // A malformed secret item is passed through for the builder to refuse by name, not split as a path.
  const malformed = [{ plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', value: 'synthetic-malformed-secret' }];
  const malformedJudged = readReleaseConfiguration({ env: documentEnv({ ...VALUES, ...LISTED, ...XIAOYUAN }), secrets: malformed, buildConfig: selectionOf({ ...LISTED, ...XIAOYUAN }) });
  assert.deepEqual(malformedJudged.secrets, malformed);
});

test('Xiaoyuan limited to networks carries the connection and the token of those networks alone, and its row says where it runs', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-xiaoyuan-zone-');
  copyExtensionSources(root);
  const build = (name, env, { secrets, calls } = {}) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name), env: documentEnv({ ...VALUES, ...env }), secrets,
    buildConfig: selectionOf(env),
    buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const zones = desktopExtensionZonesPath('forge-plugin-xiaoyuan');
  const rules = { 'common.networkZones.dev': 'http://devops.corp.example', 'common.networkZones.office': 'http://devopsbg.corp.example' };
  const LISTED = { 'common.build.desktopExtensions': 'forge-plugin-xiaoyuan', ...rules };
  const of = (network) => Object.fromEntries(Object.entries(XIAOYUAN).filter(([key]) => key.startsWith(`plugin.xiaoyuan.${network}.`)));
  const OFFICE = { 'plugin.xiaoyuan.botName': XIAOYUAN['plugin.xiaoyuan.botName'], ...of('office') };
  const DEV = { 'plugin.xiaoyuan.botName': XIAOYUAN['plugin.xiaoyuan.botName'], ...of('dev') };

  // Limited to the office network: five keys are required, the bot's name and the four of that
  // network. The package carries the office connection and the office token alone, and the row
  // says where the extension runs, which is what the installer cuts by.
  const office = build('office', { ...LISTED, [zones]: 'office', ...OFFICE });
  assert.deepEqual(office.packages.map(({ role }) => role), ['enterprise', 'xiaoyuan']);
  assert.deepEqual(office.packages[1].networkZones, ['office']);
  assert.deepEqual(enterpriseConfigOf(office.output).config.xiaoyuan, {
    office: { apiBaseUrl: XIAOYUAN['plugin.xiaoyuan.office.apiBaseUrl'], brokerUrl: XIAOYUAN['plugin.xiaoyuan.office.brokerUrl'], pulsarNamespace: 'aim/oa-only' },
    botName: '企业助手',
  });
  // Both entries still travel: the installer needs the pair to tell the networks apart.
  assert.deepEqual(enterpriseConfigOf(office.output).install, { networkZones: { dev: rules['common.networkZones.dev'], office: rules['common.networkZones.office'] } });
  assert.deepEqual(office.deliveredSecrets, ['iam.clientSecret', 'xiaoyuan.office.pulsarToken']);
  assert.deepEqual(readSecretsDelivery(office.output).entries.map(({ ref }) => ref), [VALUES['plugin.iam.clientSecretRef'], 'xiaoyuan_office_pulsar_token']);
  for (const key of Object.keys(of('dev'))) {
    for (const file of [ENTERPRISE_CONFIG_FILE, EMPLOYEE_MANIFEST_FILE]) {
      assert.equal(readFileSync(join(office.output, file), 'utf8').includes(XIAOYUAN[key]), false, `${key} is not in ${file}`);
    }
  }
  assert.equal(inspectEmployeePackage(office.output).ok, true);

  // Restricting Xiaoyuan must not prune the enterprise base's ES endpoints.
  const combined = build('office-with-telemetry', { ...LISTED, [zones]: 'office', ...OFFICE, ...TELEMETRY });
  const combinedConfig = enterpriseConfigOf(combined.output).config;
  assert.deepEqual(combinedConfig.xiaoyuan, enterpriseConfigOf(office.output).config.xiaoyuan);
  assert.deepEqual(combinedConfig.telemetry, releaseSectionOf(TELEMETRY, 'telemetry'));
  assert.deepEqual(combined.packages.map(({ role }) => role), ['enterprise', 'xiaoyuan']);
  assert.deepEqual(combined.packages[1].networkZones, ['office']);
  assert.deepEqual(combined.deliveredSecrets, ['iam.clientSecret', 'xiaoyuan.office.pulsarToken', 'telemetry.username', 'telemetry.password']);
  assert.equal(inspectEmployeePackage(combined.output).ok, true);

  // The other network's keys have no terminal left to reach, its token included. Written in the
  // document, they are left out and the package is the one built without them, byte for byte in
  // what it carries; a token handed over beside the keys is scoped like a key's own value.
  for (const [index, key] of Object.keys(of('dev')).entries()) {
    const env = { ...LISTED, [zones]: 'office', ...OFFICE, [key]: XIAOYUAN[key] };
    const withOther = build(`other-${index}`, env);
    assert.deepEqual(withOther.packages.map(({ role, networkZones }) => [role, networkZones]), [['enterprise', undefined], ['xiaoyuan', ['office']]]);
    assert.deepEqual(enterpriseConfigOf(withOther.output).config.xiaoyuan, enterpriseConfigOf(office.output).config.xiaoyuan);
    assert.deepEqual(withOther.deliveredSecrets, office.deliveredSecrets);
    for (const file of [ENTERPRISE_CONFIG_FILE, EMPLOYEE_MANIFEST_FILE]) {
      assert.equal(readFileSync(join(withOther.output, file), 'utf8').includes(XIAOYUAN[key]), false, `${key} is not in ${file}`);
    }
    assert.deepEqual(readReleaseConfiguration({ env: documentEnv({ ...VALUES, ...env }), buildConfig: selectionOf(env) }).undelivered, [key]);
  }
  {
    const devToken = { plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', field: 'dev.pulsarToken', value: XIAOYUAN['plugin.xiaoyuan.dev.secrets.pulsarToken'] };
    const scoped = readReleaseConfiguration({ env: documentEnv({ ...VALUES, ...LISTED, ...OFFICE }), secrets: [devToken], buildConfig: selectionOf({ ...LISTED, [zones]: 'office' }) });
    assert.deepEqual(scoped.secrets, [], 'the token of the network the extension is not limited to is not handed over');
    assert.deepEqual(scoped.tokens.map(({ field }) => field), ['office.pulsarToken']);
  }

  // One of the five left out is refused by name, as one of the nine is when the extension is not limited.
  for (const [env, pattern] of [
    [{ ...LISTED, [zones]: 'office', ...of('office') }, /five keys are required; not set: plugin\.xiaoyuan\.botName$/u],
    [{ ...LISTED, [zones]: 'office', ...OFFICE, 'plugin.xiaoyuan.office.secrets.pulsarToken': '' }, /five keys are required; not set: plugin\.xiaoyuan\.office\.secrets\.pulsarToken$/u],
    [{ ...LISTED, [zones]: 'dev', ...of('dev') }, /five keys are required; not set: plugin\.xiaoyuan\.botName$/u],
    // A key of the network the extension is not limited to does not count towards the five: the
    // dev keys are what is missing, and are named.
    [{ ...LISTED, [zones]: 'dev', ...OFFICE }, /^deploy\/build\.json: build\.desktopExtensions lists forge-plugin-xiaoyuan, so its five keys are required; not set: plugin\.xiaoyuan\.dev\.apiBaseUrl, plugin\.xiaoyuan\.dev\.brokerUrl, plugin\.xiaoyuan\.dev\.pulsarNamespace, plugin\.xiaoyuan\.dev\.secrets\.pulsarToken$/u],
  ]) {
    const calls = [];
    expectCode(() => build('refused', env, { calls }), 'CONFIG_INVALID', pattern);
    assert.equal(calls.length, 0, 'refused before the first build');
  }

  // The dev network alone, then both written out: nine keys, as when the zone key is not set.
  const dev = build('dev', { ...LISTED, [zones]: 'dev', ...DEV });
  assert.deepEqual(dev.packages[1].networkZones, ['dev']);
  assert.deepEqual(Object.keys(enterpriseConfigOf(dev.output).config.xiaoyuan), ['dev', 'botName']);
  assert.deepEqual(dev.deliveredSecrets, ['iam.clientSecret', 'xiaoyuan.dev.pulsarToken']);
  const both = build('both', { ...LISTED, [zones]: 'dev, office', ...XIAOYUAN });
  assert.deepEqual(both.packages[1].networkZones, ['dev', 'office']);
  assert.deepEqual(both.deliveredSecrets, ['iam.clientSecret', 'xiaoyuan.dev.pulsarToken', 'xiaoyuan.office.pulsarToken']);
  expectCode(() => build('refused-both', { ...LISTED, [zones]: 'dev, office', ...XIAOYUAN, 'plugin.xiaoyuan.office.secrets.pulsarToken': '' }), 'CONFIG_INVALID',
    /nine keys are required; not set: plugin\.xiaoyuan\.office\.secrets\.pulsarToken$/u);

  // The production package the decision of #993 describes: every plugin directory of the registry
  // listed, Xiaoyuan limited to the office network and the experts to the dev network. The
  // manifest carries the extension rows in the order of the list, the two limited ones with their
  // networks. The repository's own `deploy/build.json` states that list: it is the one the workflow
  // reads from the tag, judged clean against a document that gives what its extensions need. What
  // the reader returns is the registry's own entry of each, with the networks it is limited to.
  const repository = buildConfigOf(TOOL_ROOT);
  const [engineering, xiaoyuanEntry, skillsManager, expertsEntry, workbench, egmEntry, desktopActionsEntry] = DESKTOP_EXTENSION_REGISTRY;
  assert.deepEqual(desktopExtensionsOf(repository), [
    engineering, { ...xiaoyuanEntry, networkZones: ['office'] }, skillsManager,
    { ...expertsEntry, networkZones: ['dev'], disabled: true }, { ...workbench, disabled: true }, egmEntry, desktopActionsEntry,
  ]);
  const stated = judgeReleaseConfiguration({ document: releaseConfigFromJsonText(documentTextOf({ ...VALUES, ...rules, ...OFFICE })), buildConfig: repository });
  assert.deepEqual(stated.undelivered, []);
  assert.deepEqual(stated.xiaoyuan, enterpriseConfigOf(office.output).config.xiaoyuan);
  const production = build('production', {
    'common.build.desktopExtensions': 'forge-engineering-bundle, forge-plugin-skills-manager, forge-plugin-devops-workbench, forge-plugin-xiaoyuan, forge-plugin-experts',
    [desktopExtensionZonesPath('forge-plugin-experts')]: 'dev', [zones]: 'office', ...rules, ...OFFICE,
  });
  assert.deepEqual(production.packages.map(({ role, networkZones }) => [role, networkZones]), [
    ['enterprise', undefined], ['engineering', undefined], ['skills-manager', undefined], ['devops-workbench', undefined],
    ['xiaoyuan', ['office']], ['experts', ['dev']],
  ]);
  assert.deepEqual(enterpriseConfigOf(production.output).config.xiaoyuan, enterpriseConfigOf(office.output).config.xiaoyuan);
  assert.deepEqual(production.deliveredSecrets.filter((name) => name.startsWith('xiaoyuan.')), ['xiaoyuan.office.pulsarToken']);
  assert.equal(inspectEmployeePackage(production.output).ok, true);

  // The zone key is under the list's rules like every other one: it counts only for an extension
  // the list names, and a limited extension needs the zone entries to be judged at all. A refusal
  // names the file and the key's place in it.
  for (const [env, code, pattern] of [
    [{ [zones]: 'office' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-xiaoyuan is set, but build\.desktopExtensions does not list forge-plugin-xiaoyuan$/u],
    [{ 'common.build.desktopExtensions': 'forge-plugin-skills-manager', [zones]: 'office', ...rules }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-xiaoyuan is set, but build\.desktopExtensions does not list forge-plugin-xiaoyuan$/u],
    [{ 'common.build.desktopExtensions': 'forge-plugin-xiaoyuan', [zones]: 'office', ...OFFICE }, 'DESKTOP_CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-xiaoyuan limits forge-plugin-xiaoyuan to networks, but the configuration gives no network zone entries$/u],
    [{ ...LISTED, [zones]: 'intranet', ...XIAOYUAN }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-xiaoyuan must list dev, office or both, at most once each$/u],
  ]) {
    // Three come from where the list is read, one from the build's own judgement of the entries.
    const calls = [];
    const refusal = refusalOf(() => build('refused', env, { calls }));
    assert.equal(refusal.code, code, refusal.message);
    assert.match(refusal.message, pattern);
    assert.equal(calls.length, 0, 'refused before the first build');
  }
});

test('a desktop extension listed as disabled is still built and staged, and its manifest row says disabled', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-disabled-');
  copyExtensionSources(root);
  const builds = { buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers };
  const configuration = {
    'common.build.desktopExtensions': 'forge-plugin-experts, forge-plugin-devops-workbench',
    'common.build.disabledExtensions': 'forge-plugin-devops-workbench, @heluo/forge-plugin-experts',
  };
  const built = buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, 'disabled'), env: documentEnv(VALUES),
    buildConfig: selectionOf(configuration), ...builds,
  });
  const rows = built.packages.slice(1);
  assert.deepEqual(rows.map(({ role, disabled }) => [role, disabled]), [['experts', true], ['devops-workbench', true]]);
  assert.deepEqual(built.packages.map(({ role }) => role), ['enterprise', 'experts', 'devops-workbench']);
  const staged = join(out, 'disabled-staged');
  cpSync(built.output, staged, { recursive: true });
  const inspection = inspectEmployeePackage(staged);
  assert.equal(inspection.ok, true, inspection.problems?.join('，'));
  assert.deepEqual(inspection.manifest.packages, built.packages);
  assert.equal(inspection.extensions.length, 2, 'both disabled archives are still staged for the installer');
  for (const row of rows) {
    assert.equal(existsSync(join(built.output, row.file)), true, `${row.role} tarball remains in the package`);
    assert.equal(sha256Of(readFileSync(join(built.output, row.file))), row.sha256);
  }

  // The repository's own build configuration disables the DOP workbench and experts, with experts still limited to dev.
  assert.deepEqual(desktopExtensionsOf(buildConfigOf(TOOL_ROOT)).filter(({ disabled }) => disabled).map(({ directory }) => directory),
    ['forge-plugin-experts', 'forge-plugin-devops-workbench']);
});

test('Xiaoyuan keys in a KEY=VALUE file build the package a document builds', (t) => {
  // The file used to hand every key it holds to the IAM maker, which refused a Xiaoyuan key as
  // one it does not write: a rehearsal from a file could not build the package a document builds.
  const { root, commit } = sourceRepo(t);
  copyExtensionSources(root);
  const out = temp(t, 'forge-private-xiaoyuan-file-');
  const builds = { buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers };
  // The list is no key of the file either: it comes from the build configuration for a file as
  // for a document.
  const values = { ...VALUES, ...XIAOYUAN };
  const build = (name, source) => buildEmployeePackage({ repoRoot: root, tag: 'v1.2.3', output: join(out, name), buildConfig: selectionOf(XIAOYUAN_LISTED), ...builds, ...source });
  const fromFile = build('file', { configPath: writeEnvFile(t, values), license: 'Apache-2.0' });
  const fromDocument = build('document', { env: documentEnv(values) });
  // The same rows, the same connection, the same tokens: the source changes nothing but where the license is stated.
  assert.deepEqual(fromFile.packages, fromDocument.packages);
  assert.deepEqual(enterpriseConfigOf(fromFile.output), enterpriseConfigOf(fromDocument.output));
  assert.deepEqual(fromFile.configKeys, fromDocument.configKeys);
  // Each delivery is encrypted for its own package, so the tokens are compared as delivered, by reference.
  const delivered = (output) => readSecretsDelivery(output).entries.map(({ plugin, namespace, ref, file, bytes }) => [plugin, namespace, ref, file, bytes.toString('utf8')]);
  assert.deepEqual(delivered(fromFile.output), delivered(fromDocument.output));
  assert.deepEqual(fromFile.deliveredSecrets, fromDocument.deliveredSecrets);
  assert.equal(inspectEmployeePackage(fromFile.output).ok, true);
  // A refused value is refused the same way from a file, by its path.
  const calls = [];
  expectCode(() => build('refused', {
    configPath: writeEnvFile(t, { ...values, 'plugin.xiaoyuan.botName': 'x'.repeat(257) }), license: 'Apache-2.0', buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
  }), 'CONFIG_INVALID', /invalid Xiaoyuan configuration: botName/u);
  assert.equal(calls.length, 0, 'refused before the first build');
});

test('the Xiaoyuan keys are held to the plugin where they are read: a field its namespace does not accept, or a token reference no key delivers, is a problem of the declaration', () => {
  const entries = DECLARED_RELEASE_KEYS.filter(({ namespace }) => namespace === 'xiaoyuan');
  assert.deepEqual(xiaoyuanDeclarationProblems(entries), []);
  // A key is the field it fills: one the plugin's configuration does not accept would be written nowhere.
  const renamed = entries.map((entry) => (entry.path === 'plugin.xiaoyuan.botName' ? { ...entry, sectionPath: 'robotName', path: 'plugin.xiaoyuan.robotName' } : entry));
  assert.deepEqual(xiaoyuanDeclarationProblems(renamed), [
    'plugin.xiaoyuan.robotName declares a field the Xiaoyuan configuration does not accept: robotName',
  ]);
  // No key delivers a token the plugin reads: whichever key is missing, the reference is named.
  const withoutOa = entries.filter(({ path }) => path !== 'plugin.xiaoyuan.office.secrets.pulsarToken');
  assert.deepEqual(xiaoyuanDeclarationProblems(withoutOa), ['no declared key delivers the Pulsar token read under xiaoyuan_office_pulsar_token']);
  const otherReference = entries.map((entry) => (entry.path === 'plugin.xiaoyuan.dev.secrets.pulsarToken' ? { ...entry, ref: 'dev_token' } : entry));
  assert.deepEqual(xiaoyuanDeclarationProblems(otherReference), ['no declared key delivers the Pulsar token read under xiaoyuan_dev_pulsar_token']);
  // The plugin's own list is the other half: a token it reads under a reference no key names.
  assert.deepEqual(xiaoyuanDeclarationProblems(entries, ENTERPRISE_FIELDS, ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_uat_pulsar_token']),
    ['no declared key delivers the Pulsar token read under xiaoyuan_uat_pulsar_token']);
});

const TAG = 'v1.2.3';
const ENTRY = '@heluo/forge-enterprise-bundle';
const ENGINEERING = '@heluo/forge-engineering-bundle';

/** The build configuration of a package that lists these plugin directories and nothing else: what the build reads from `deploy/build.json`, as a test states it to the build. */
const listing = (...directories) => selectionOf({ 'common.build.desktopExtensions': directories.join(', ') });
/** The build configuration of a package that carries the enterprise base alone. */
const BASE_ONLY = {};
function expectCode(fn, code, pattern) {
  assert.throws(fn, (error) => {
    assert.equal(error instanceof PrivateBundleError || error?.name === 'EmployeePackageError', true, `expected a coded error, got ${error?.message}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern !== undefined) assert.match(error.message, pattern);
    return true;
  });
}

/**
 * What `fn` refused with. The parser of the document states its refusals as errors that carry a
 * code and no class of their own, so a test that must read the message takes the error itself.
 */
function refusalOf(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return assert.fail('expected a refusal');
}

/** Every file under `directory`, relative to it with forward slashes. */
function filesUnder(directory) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(path.slice(directory.length + 1).split('\\').join('/'));
    }
  };
  walk(directory);
  return files.sort();
}

test('the tag names the package and its bundled plugins directly', () => {
  assert.deepEqual(employeeVersionOf('v1.2.3'), { packageVersion: '1.2.3', pluginVersion: '1.2.3' });
  assert.deepEqual(employeeVersionOf('v1.2.3-rc.1'), { packageVersion: '1.2.3-rc.1', pluginVersion: '1.2.3-rc.1' });
  for (const tag of ['1.2.3', 'v1.2', 'v1.2.3+build', 'main', undefined]) {
    expectCode(() => employeeVersionOf(tag), 'TAG_INVALID');
  }
  for (const tag of ['v1.2.3-corp.1', 'v1.2.3-corp.2', 'v1.2.3-rc.1-corp.1']) {
    expectCode(() => employeeVersionOf(tag), 'TAG_INVALID', /private-build suffix/u);
  }
  assert.deepEqual(employeeVersionOf('v1.2.3-rc.1'), { packageVersion: '1.2.3-rc.1', pluginVersion: '1.2.3-rc.1' });
  assert.deepEqual(employeeVersionOf('v1.2.3-corp', 1).packageVersion, '1.2.3-corp');
});

test('the corp parameter is still validated for CLI compatibility', () => {
  assert.deepEqual(employeeVersionOf('v1.2.3', 2), { packageVersion: '1.2.3', pluginVersion: '1.2.3' });
  for (const corp of [0, -1, 1.5, '2', 2 ** 53, 2 ** 53 + 1]) {
    expectCode(() => employeeVersionOf('v1.2.3', corp), 'CORP_INVALID');
  }
});

test('arguments demand a tag, an output and exactly one configuration source', () => {
  const base = ['--tag', TAG, '--output', 'out'];
  assert.equal(parseArguments([...base, '--config', 'enterprise.env']).config, 'enterprise.env');
  assert.equal(parseArguments([...base, '--config-from-env']).configFromEnv, true);
  assert.equal(parseArguments([...base, '--config-json', 'release-config.json']).configJson, 'release-config.json');
  assert.deepEqual(parseArguments([...base, '--config', 'e.env', '--previous-issuer', 'https://old', '--previous-issuer', 'https://older']).previousIssuers, [
    'https://old',
    'https://older',
  ]);
  expectCode(() => parseArguments(['--output', 'out']), 'BAD_ARGUMENT', /--tag is required/);
  expectCode(() => parseArguments(['--tag', TAG]), 'BAD_ARGUMENT', /--output is required/);
  expectCode(() => parseArguments(base), 'BAD_ARGUMENT', /exactly one of --config/);
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--config-from-env']), 'BAD_ARGUMENT', /exactly one of --config/);
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--config-json', 'c.json']), 'BAD_ARGUMENT', /exactly one of --config/);
  expectCode(() => parseArguments([...base, '--config-from-env', '--config-json', 'c.json']), 'BAD_ARGUMENT', /exactly one of --config/);
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--config-stdin']), 'BAD_ARGUMENT', /unknown argument --config-stdin/);
  assert.equal(parseArguments([...base, '--config', 'e.env']).privateBuild, 1);
  assert.equal(parseArguments([...base, '--config', 'e.env', '--corp', '3']).privateBuild, 3);
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--corp', '0']), 'CORP_INVALID');
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--corp', 'abc']), 'CORP_INVALID');
  // 9007199254740993 rounds to 9007199254740992 as a Number: refusing it keeps two
  // build numbers from naming one version.
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--corp', '9007199254740993']), 'CORP_INVALID');
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--corp', '99999999999999999999']), 'CORP_INVALID');
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--corp']), 'BAD_ARGUMENT', /--corp requires a value/);
});

test('the employee CLI rejects an unknown build mode and preserves the ordinary build', (t) => {
  const { root } = sourceRepo(t);
  const sources = ['package.json', 'packages', 'services/forge-cli-launcher'];
  const snapshot = execFileSync('git', ['-C', TOOL_ROOT, 'archive', 'HEAD', ...sources], { maxBuffer: 32 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-'], { cwd: root, input: snapshot });
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Forge Test', '-c', 'user.email=forge-test', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('add', '--', ...sources);
  git('commit', '--quiet', '--no-gpg-sign', '-m', 'Add release fixture package sources');
  git('tag', TAG);
  const commit = git('rev-parse', 'HEAD');

  const scratch = temp(t, 'forge-employee-cli-');
  const output = join(scratch, 'employee');
  const config = writeDocument(t, documentOf({ ...VALUES, 'common.build.publicLicense': 'Apache-2.0' }));
  const args = [join(TOOL_ROOT, 'scripts', 'build-employee-package.mjs'),
    '--repo-root', root, '--tag', TAG, '--output', output, '--config-json', config,
    '--corp', '7', '--json'];
  assert.throws(() => execFileSync(process.execPath, args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HELUO_COREMAIL_BUILD_MODE: 'privtae' },
  }), (error) => error.status === 1 && /^COREMAIL_BUILD_CONFIG:/u.test(error.stderr));
  assert.equal(existsSync(`${output}.zip`), false);
  const stdout = execFileSync(process.execPath, args, { encoding: 'utf8' });
  const result = JSON.parse(stdout);
  const files = new Map(readZipEntries(result.archive, { withContent: true }).map(({ path, content }) => [path, content]));
  const manifest = JSON.parse(files.get(`employee/${EMPLOYEE_MANIFEST_FILE}`));
  const enterprise = manifest.packages.find(({ role }) => role === 'enterprise');
  assert.equal(manifest.tag, TAG);
  assert.equal(manifest.version, '1.2.3');
  assert.deepEqual(manifest.source, { commit, dirty: false });
  // #812 removed the private-build suffix: the employee package and its plugin share the tag version.
  assert.equal(enterprise.version, '1.2.3');
  assert.equal(result.packages[0].version, enterprise.version);
  const plugin = readBundleEntries(files.get(`employee/${enterprise.file}`), { withContent: true });
  assert.equal(JSON.parse(plugin.find(({ path }) => path === 'package.json').content).version, enterprise.version);
});

test('whether Coremail ships is a build configuration switch, read like the desktop extension list', () => {
  const path = 'common.build.coremail';
  // Only deploy/build.json carries the switch; a release configuration document has no such key.
  assert.equal(RELEASE_DOCUMENT_KEYS.includes(path), false);
  assert.deepEqual(buildConfigFromJsonText('{"build":{"coremail":"true"}}'), { [path]: 'true' });
  assert.deepEqual(buildConfigFromJsonText('{"build":{"coremail":"false"}}'), { [path]: 'false' });
  assert.deepEqual(buildConfigFromJsonText('{"build":{}}'), {});
  assert.equal(coremailBundledOf({}), false);
  assert.equal(coremailBundledOf({ [path]: 'false' }), false);
  assert.equal(coremailBundledOf({ [path]: 'true' }), true);
  assert.throws(() => coremailBundledOf({ [path]: 'yes' }), {
    code: 'CONFIG_INVALID', message: /^deploy\/build\.json: build\.coremail must be true or false$/u,
  });
  // The channel is named by the environment, not the choice: with the switch absent or false a
  // controlled dispatcher still builds the ordinary package, as an unlisted extension is left out.
  assert.equal(coremailBuildChannel({}, { mode: 'rehearsal' }), null);
  assert.equal(coremailBuildChannel({}, { mode: 'private-test' }), null);
  assert.equal(coremailBuildChannel({ [path]: 'false' }, { mode: 'private' }), null);
  assert.equal(coremailBuildChannel({ [path]: 'true' }, { mode: 'private' }), 'private');
  assert.equal(coremailBuildChannel({ [path]: 'true' }, { mode: 'private-test' }), 'private-test');
  // Listed, the switch asks for a controlled channel; rehearsal cannot supply the verified inputs.
  assert.throws(() => coremailBuildChannel({ [path]: 'true' }, { mode: 'rehearsal' }), {
    code: 'COREMAIL_BUILD_CONFIG', message: /build\.coremail=true.*rehearsal/u,
  });
  assert.throws(() => coremailBuildChannel({}, { mode: 'private-test', recipe: 'recipe.mjs' }), { code: 'COREMAIL_BUILD_INVALID' });
  assert.throws(() => coremailBuildChannel({}, { mode: 'privtae' }), { code: 'COREMAIL_BUILD_CONFIG' });
  // Judging a configuration reports the switch and validates its value for every caller.
  const document = documentEnv(VALUES);
  assert.equal(readReleaseConfiguration({ env: document, buildConfig: {} }).coremail, false);
  assert.equal(readReleaseConfiguration({ env: document, buildConfig: { [path]: 'true' } }).coremail, true);
  assert.throws(() => readReleaseConfiguration({ env: document, buildConfig: { [path]: 'yes' } }), {
    code: 'CONFIG_INVALID', message: /^deploy\/build\.json: build\.coremail must be true or false$/u,
  });
});

test('the build CLI reads the Coremail switch from the checkout build configuration', (t) => {
  const { root } = sourceRepo(t);
  const out = temp(t, 'forge-employee-coremail-out-');
  const writeBuild = (coremail) => {
    mkdirSync(join(root, 'deploy'), { recursive: true });
    writeFileSync(join(root, 'deploy', 'build.json'), `${JSON.stringify({ build: { coremail } })}\n`);
  };
  const args = [join(TOOL_ROOT, 'scripts', 'build-employee-package.mjs'),
    '--repo-root', root, '--tag', TAG, '--output', join(out, 'package'), '--config-json', join(out, 'document.json'), '--json'];
  const run = () => execFileSync(process.execPath, args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HELUO_COREMAIL_BUILD_MODE: 'rehearsal' },
  });
  // Listed in the checkout's build configuration, Coremail needs a controlled channel: rehearsal
  // is refused before any value is read, and nothing is published.
  writeBuild('true');
  assert.throws(run, (error) => error.status === 1 && /^COREMAIL_BUILD_CONFIG: .*build\.coremail=true.*rehearsal/u.test(error.stderr));
  assert.equal(existsSync(join(out, 'package')), false);
  assert.equal(existsSync(join(out, 'package.zip')), false);
  // A value other than true or false is refused by its path in the build configuration.
  writeBuild('yes');
  assert.throws(run, (error) => error.status === 1 && /^CONFIG_INVALID: deploy\/build\.json: build\.coremail must be true or false/u.test(error.stderr));
});

test('the configuration list is part of the maker schema, in both directions', () => {
  // The keys the employee build hands the maker are the IAM ones the maker judges, the client
  // secret included: a key the maker refuses could reach no field.
  const judged = new Set([...Object.keys(IAM_PRIVATE_CONFIG), ...SECRET_RELEASE_PATHS]);
  assert.deepEqual(IAM_RELEASE_KEYS.filter((key) => !judged.has(key)), []);
  assert.equal(new Set(IAM_RELEASE_KEYS).size, IAM_RELEASE_KEYS.length);
  // The file-only secret pointer is the one key the maker reads and the document cannot carry.
  assert.deepEqual(
    [...judged].filter((key) => key !== 'plugin.iam.secrets.clientSecretFile' && !RELEASE_DOCUMENT_KEYS.includes(key)),
    [],
  );
  // The Gitee keys are the maker's too, but no row in the employee package could carry them.
  assert.deepEqual(Object.keys(GITEE_PRIVATE_CONFIG).filter((key) => RELEASE_DOCUMENT_KEYS.includes(key)), []);
});

// One valid value for every IAM and Gitee key. Explicit-endpoint mode is the only form
// in which the issuer and the three endpoint keys are all legal, so it is the form that
// exercises the keys. The Gitee keys are a file's alone: the document has no section for
// the standalone makers, so they are left out of every document here.
const EVERY_KEY = Object.freeze({
  ...Object.fromEntries(Object.entries(VALUES).filter(([key]) => key !== 'plugin.iam.discoveryUrl')),
  'plugin.iam.issuer': 'https://idp-7f3a.corp.example',
  'plugin.iam.authorizationEndpoint': 'https://idp-7f3a.corp.example/authorize-3c8d',
  'plugin.iam.tokenEndpoint': 'https://idp-7f3a.corp.example/token-3c8d',
  'plugin.iam.jwksUri': 'https://idp-7f3a.corp.example/jwks-3c8d',
  'plugin.iam.userInfoEndpoint': 'https://idp-7f3a.corp.example/userinfo-3c8d',
  'plugin.iam.endSessionEndpoint': 'https://idp-7f3a.corp.example/logout-3c8d',
  'plugin.iam.profileFields': 'workNo=work_no,name=pinyin',
  'plugin.iam.redirectPath': '/iam/callback',
  'plugin.iam.postLogoutRedirectUri': 'https://dsh-7f3a.corp.example/logout-done',
  'plugin.iam.gatewayResource': 'heluo-forge-7f3a',
  'plugin.iam.gatewayConsoleUrl': 'https://gw-3e9b.corp.example/console',
  'plugin.iam.gatewayCredentialGuideUrl': 'https://docs-3e9b.corp.example/gateway-guide',
  'plugin.iam.defaultModel': 'model-3e9b',
  'plugin.iam.modelStreamIdleTimeoutMs': '610000',
  'plugin.iam.modelStreamMaxRetries': '2',
  'plugin.gitee.host': 'gitee-7f3a.corp.example',
  'plugin.gitee.cliPath': 'gitee',
  'plugin.gitee.timeoutMs': '15000',
  'plugin.gitee.authEnv': 'GITEE_TOKEN,HELUO_GITEE_TOKEN',
  'plugin.gitee.persistentToken': 'warn',
});
const DECLARED = { ...IAM_PRIVATE_CONFIG, ...GITEE_PRIVATE_CONFIG };

function writeEnvFile(t, values) {
  const root = temp(t ?? { after() {} }, 'forge-employee-env-');
  const file = join(root, 'employee.env');
  writeFileSync(file, `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`, { mode: 0o600 });
  return file;
}

test('every configuration key reaches its field, from the environment and from a file alike', (t) => {
  // A declared key needs a sample in one of the two forms; adding a key means proving it lands.
  for (const key of [...IAM_RELEASE_KEYS, ...Object.keys(GITEE_PRIVATE_CONFIG)]) {
    assert.equal(typeof (EVERY_KEY[key] ?? VALUES[key]), 'string', `${key} has no sample value`);
  }
  const IAM_ONLY = Object.fromEntries(Object.entries(EVERY_KEY).filter(([key]) => key.startsWith('plugin.iam.')));
  const explicit = resolveEmployeeConfig({ env: documentEnv(IAM_ONLY) });
  const discovery = resolveEmployeeConfig({ env: documentEnv(VALUES) });
  // The same lines in a mode-600 file give the same configuration, whatever else the file carries.
  assert.deepEqual(resolveEmployeeConfig({ configPath: writeEnvFile(t, EVERY_KEY) }), explicit);
  // So do the same keys in a release configuration document, which also states the build's license.
  assert.deepEqual(
    readReleaseConfiguration({ document: releaseConfigFromJsonText(JSON.stringify(documentOf({ ...IAM_ONLY, 'common.build.publicLicense': 'UNLICENSED' }))), buildConfig: {} }).config,
    explicit,
  );

  for (const key of IAM_RELEASE_KEYS) {
    const entry = DECLARED[key];
    const sample = EVERY_KEY[key] ?? VALUES[key];
    const config = EVERY_KEY[key] === undefined ? discovery : explicit;
    if (entry.refField !== undefined) {
      // The client secret is carried beside the configuration, not inside it.
      assert.equal(config.secret.clientSecret, sample);
      continue;
    }
    // A key lands in the configuration field of its own name.
    const value = entry.sectionPath.split('.').reduce((holder, part) => holder?.[part], config.iam);
    assert.notEqual(value, undefined, `${key} did not reach ${entry.sectionPath}`);
    if (['text', 'url', 'host', 'path', 'enum'].includes(entry.kind)) assert.equal(value, sample, `${key} did not reach ${entry.sectionPath}`);
  }
  // Kinds that parse: the plugin receives the parsed form, not the raw text.
  assert.deepEqual(explicit.iam.scopes, ['openid', 'profile-4a6c']);
  assert.deepEqual(explicit.iam.profileFields, { workNo: 'work_no', name: 'pinyin' });
  assert.equal(explicit.iam.callbackPort, 17321);
  assert.equal(explicit.iam.allowInsecureHttp, true);
  assert.equal(explicit.iam.managedModels.baseURL, VALUES['plugin.iam.managedModels.baseURL']);
  assert.equal(Object.hasOwn(explicit.iam, 'clientSecret'), false);

  // The Gitee keys reach their fields through the standalone maker, which reads a file.
  const standalone = resolveBundleConfig({ configPath: writeEnvFile(t, EVERY_KEY), allowSecret: true });
  for (const key of Object.keys(GITEE_PRIVATE_CONFIG)) {
    const value = GITEE_PRIVATE_CONFIG[key].sectionPath.split('.').reduce((holder, part) => holder?.[part], standalone.gitee);
    assert.notEqual(value, undefined, `${key} did not reach ${GITEE_PRIVATE_CONFIG[key].sectionPath}`);
  }
  assert.deepEqual(standalone.gitee, {
    host: 'gitee-7f3a.corp.example', cliPath: 'gitee', timeoutMs: 15000, authEnv: ['GITEE_TOKEN', 'HELUO_GITEE_TOKEN'], persistentToken: 'warn',
  });
});

test('the employee package build does not read the Gitee keys from either source', (t) => {
  // The engineering suite ships configuration-neutral and the base has no Gitee row: a
  // Gitee value has nowhere to land here, and from a file it used to fail late, after packing.
  const withGitee = { ...VALUES, 'plugin.gitee.host': 'not a host at all', 'plugin.gitee.timeoutMs': '1' };
  const fromFile = resolveEmployeeConfig({ configPath: writeEnvFile(t, withGitee) });
  assert.deepEqual(fromFile.gitee, {});
  assert.deepEqual(fromFile, resolveEmployeeConfig({ env: documentEnv(withGitee) }));
});

test('a bad value is refused by name, before anything is built', () => {
  const refused = [
    ['plugin.iam.authMode', 'sso-5b2e', /plugin\.iam\.authMode must be public or confidential/],
    // The issuer comes from the Discovery document.
    ['plugin.iam.issuer', 'https://issuer-7f3a.corp.example', /plugin\.iam\.issuer must not be set together with plugin\.iam\.discoveryUrl/],
    ['plugin.iam.authorizationEndpoint', 'ftp://idp-7f3a.corp.example/authorize', /plugin\.iam\.authorizationEndpoint must be an https URL/],
    ['plugin.iam.tokenEndpoint', 'https://idp-7f3a.corp.example/token?x=1', /plugin\.iam\.tokenEndpoint must be an https URL/],
    ['plugin.iam.jwksUri', 'not-a-url', /plugin\.iam\.jwksUri must be an https URL/],
    ['plugin.iam.userInfoEndpoint', 'not-a-url', /plugin\.iam\.userInfoEndpoint must be an https URL/],
    ['plugin.iam.endSessionEndpoint', 'not-a-url', /plugin\.iam\.endSessionEndpoint must be an https URL/],
    ['plugin.iam.profileFields', 'dept=department', /plugin\.iam\.profileFields key dept must be one of workNo, name, email, oaAccount, department, departmentPath/],
    ['plugin.iam.redirectPath', 'iam/callback', /plugin\.iam\.redirectPath must start with \//],
    ['plugin.iam.postLogoutRedirectUri', 'not-a-url', /postLogoutRedirectUri/],
    ['plugin.iam.gatewayConsoleUrl', 'not-a-url', /plugin\.iam\.gatewayConsoleUrl must be an https URL/],
    ['plugin.iam.modelStreamIdleTimeoutMs', 'soon', /plugin\.iam\.modelStreamIdleTimeoutMs must be a non-negative integer/],
    ['plugin.iam.modelStreamMaxRetries', '-1', /plugin\.iam\.modelStreamMaxRetries must be a non-negative integer/],
    ['plugin.iam.discoveryUrl', 'ftp://idp-7f3a.corp.example', /plugin\.iam\.discoveryUrl must be an https URL/],
    ['plugin.iam.revocationEndpoint', 'https://idp-7f3a.corp.example/revoke?token=bad-9c1d', /plugin\.iam\.revocationEndpoint must be an https URL/],
    // A value of the document is one line: a line break in it is refused by the parser, before any plugin sees the value.
    ['plugin.iam.clientId', 'client-5b2e\n8d7f', /plugin\.iam\.clientId must be a single line/],
    ['plugin.iam.scopes', 'profile-4a6c', /plugin\.iam\.scopes must include openid/],
    ['plugin.iam.callbackPort', '80', /plugin\.iam\.callbackPort must be 0/],
    ['plugin.iam.callbackAddress', 'cb-addr-7f3a.corp.example', /plugin\.iam\.callbackAddress must be auto/],
    ['plugin.iam.managedModels.baseURL', 'gw-3e9b.corp.example/v1', /plugin\.iam\.managedModels\.baseURL must be an https URL/],
    ['plugin.iam.defaultProvider', 'bad provider-6f1d!', /plugin\.iam\.defaultProvider must be an exact route ID/],
    ['plugin.iam.allowInsecureHttp', 'yes-4d7a', /plugin\.iam\.allowInsecureHttp must be true or false/],
    ['plugin.iam.clientAuthMethod', 'none', /requires plugin\.iam\.clientAuthMethod=/],
    ['plugin.iam.clientSecretRef', 'Bad_Ref-4d7a', /clientSecretRef/],
    // A value of the document is one line: a line break in it is refused before anyone reads the secret.
    ['plugin.iam.secrets.clientSecret', 'line-one-9e2f\nline-two-7b4c', /plugin\.iam\.secrets\.clientSecret must be a single line/],
  ];
  // Gitee values are refused by the plugin's own validator, under the key's name, on the
  // maker path that reads them.
  for (const [key, value] of [
    ['plugin.gitee.host', 'https://gitee-7f3a.corp.example'], ['plugin.gitee.cliPath', 'gitee.cmd'], ['plugin.gitee.timeoutMs', '999'],
    ['plugin.gitee.authEnv', '1TOKEN'], ['plugin.gitee.persistentToken', 'ignore'],
  ]) {
    expectCode(() => buildConfig(parseEnvConfig(`${key}=${value}`)), 'CONFIG_INVALID', new RegExp(`${key} is rejected by the Gitee plugin`));
  }
  for (const [key, value, pattern] of refused) {
    const values = { ...VALUES, [key]: value };
    const env = documentEnv(values);
    const failure = refusalOf(() => resolveEmployeeConfig({ env }));
    assert.equal(failure.code, 'CONFIG_INVALID', failure.message);
    assert.match(failure.message, pattern);
    // Refused by name: neither the value nor its first line is repeated, in the message or in the details.
    const said = `${failure.message} ${JSON.stringify(failure.details ?? null)}`;
    for (const part of [value, value.split('\n')[0]]) assert.equal(said.includes(part), false, `${key}: the refusal repeats its value`);
    // The same key and value as a line of a `KEY=VALUE` file: the same refusal, by the same path.
    // A line break cannot be inside a line: there the file's own parser refuses the line, by no value either.
    const file = writeEnvFile(undefined, values);
    const inFile = value.includes('\n') ? /^\.env line \d+: expected KEY=VALUE$/u : pattern;
    expectCode(() => resolveEmployeeConfig({ configPath: file }), 'CONFIG_INVALID', inFile);
  }
  // plugin.iam.gatewayConsoleUrl accepts SPA hash routes and query parameters from HELUO_RELEASE_CONFIG.
  const spaConsole = 'https://gw-3e9b.corp.example/console?tab=keys#/tokens';
  const withSpaConsole = resolveEmployeeConfig({ env: documentEnv({ ...VALUES, 'plugin.iam.gatewayConsoleUrl': spaConsole }) });
  assert.equal(withSpaConsole.iam.gatewayConsoleUrl, spaConsole);
  // Userinfo in gatewayConsoleUrl is still refused.
  expectCode(
    () => resolveEmployeeConfig({ env: documentEnv({ ...VALUES, 'plugin.iam.gatewayConsoleUrl': ['https://', 'user:pass', '@gw-3e9b.corp.example/console'].join('') }) }),
    'CONFIG_INVALID',
    /plugin\.iam\.gatewayConsoleUrl must be an https URL/,
  );
  // plugin.iam.gatewayCredentialGuideUrl accepts SPA hash routes and query parameters and refuses userinfo.
  const spaGuide = 'https://docs-3e9b.corp.example/guide?section=key#/create';
  const withSpaGuide = resolveEmployeeConfig({ env: documentEnv({ ...VALUES, 'plugin.iam.gatewayCredentialGuideUrl': spaGuide }) });
  assert.equal(withSpaGuide.iam.gatewayCredentialGuideUrl, spaGuide);
  expectCode(
    () => resolveEmployeeConfig({ env: documentEnv({ ...VALUES, 'plugin.iam.gatewayCredentialGuideUrl': ['https://', 'user:pass', '@docs-3e9b.corp.example/guide'].join('') }) }),
    'CONFIG_INVALID',
    /plugin\.iam\.gatewayCredentialGuideUrl must be an https URL/,
  );
  // A client secret only belongs to confidential authentication.
  expectCode(() => resolveEmployeeConfig({ env: documentEnv({ ...VALUES, 'plugin.iam.authMode': 'public' }) }), 'CONFIG_INVALID',
    /plugin\.iam\.secrets\.clientSecret is only valid with plugin\.iam\.authMode=confidential/u);
  // Without the insecure opt-in an HTTP gateway is refused.
  expectCode(
    () => resolveEmployeeConfig({ env: documentEnv({ ...VALUES, 'plugin.iam.allowInsecureHttp': 'false', 'plugin.iam.managedModels.baseURL': 'http://gw-3e9b.corp.example/v1' }) }),
    'CONFIG_INVALID',
    /plugin\.iam\.managedModels\.baseURL must be an https URL/,
  );
  // Nothing handed over: the variable that holds the document is not set, or holds nothing.
  expectCode(() => resolveEmployeeConfig({ env: { PATH: '/usr/bin' } }), 'CONFIG_UNREADABLE', /HELUO_RELEASE_CONFIG is not set/u);
  expectCode(() => resolveEmployeeConfig({ env: { HELUO_RELEASE_CONFIG: '   ' } }), 'CONFIG_UNREADABLE');
  // A file with no entry at all is refused as it always was.
  expectCode(() => resolveEmployeeConfig({ configPath: writeEnvFile(undefined, {}) }), 'CONFIG_EMPTY');
  // A blank value means the key is not set: it is neither an error nor a configuration.
  const blank = resolveEmployeeConfig({ env: documentEnv({ ...VALUES, 'plugin.iam.gatewayResource': '   ', 'plugin.iam.defaultModel': '' }) });
  assert.equal(blank.iam.gatewayResource, undefined);
  assert.equal(blank.iam.defaultModel, undefined);
});

test('the authentication mode is stated, never defaulted', (t) => {
  // A missing mode used to build a public-auth employee package without a word.
  const {
    'plugin.iam.authMode': _mode, 'plugin.iam.clientAuthMethod': _method, 'plugin.iam.clientSecretRef': _ref, 'plugin.iam.secrets.clientSecret': _secret,
    ...withoutMode
  } = VALUES;
  for (const source of [{ env: documentEnv(withoutMode) }, { configPath: writeEnvFile(t, withoutMode) }]) {
    expectCode(() => resolveEmployeeConfig(source), 'CONFIG_INVALID', /plugin\.iam\.authMode is required: public or confidential/);
  }
  // Stating public keeps the patch as it was: no authMode line, which is the plugin's own default.
  const stated = resolveEmployeeConfig({ env: documentEnv({ ...withoutMode, 'plugin.iam.authMode': 'public' }) });
  assert.equal(Object.hasOwn(stated.iam, 'authMode'), false);
  // An unset secret arrives empty from the workflow: that is a missing key, not a value.
  expectCode(() => resolveEmployeeConfig({ env: documentEnv({ ...VALUES, 'plugin.iam.authMode': '' }) }), 'CONFIG_INVALID', /plugin\.iam\.authMode is required/);
  // Requiredness is the declaration's, not a special case for one key.
  const { 'plugin.iam.clientId': _clientId, ...withoutClientId } = VALUES;
  assert.equal(IAM_PRIVATE_CONFIG['plugin.iam.clientId'].required, true);
  expectCode(() => resolveEmployeeConfig({ env: documentEnv(withoutClientId) }), 'CONFIG_INVALID', /plugin\.iam\.clientId is required/);
});

test('an issuer alone cannot complete a login; the explicit endpoints make it one', () => {
  const { 'plugin.iam.discoveryUrl': _discovery, ...withoutDiscovery } = VALUES;
  expectCode(() => resolveEmployeeConfig({ env: documentEnv(withoutDiscovery) }), 'CONFIG_INVALID', /plugin\.iam\.issuer is required when plugin\.iam\.discoveryUrl is not set/);
  // Issuer without the endpoints is incomplete.
  expectCode(() => resolveEmployeeConfig({ env: documentEnv({ ...withoutDiscovery, 'plugin.iam.issuer': 'https://idp-7f3a.corp.example' }) }), 'CONFIG_INVALID', /IAM login is incomplete/);
  // The keys the explicit-endpoint mode requires are ordinary mapped keys now: the
  // environment used to carry only the issuer, so CI could build Discovery mode alone.
  const explicit = resolveEmployeeConfig({
    env: documentEnv({
      ...withoutDiscovery,
      'plugin.iam.issuer': 'https://idp-7f3a.corp.example',
      'plugin.iam.authorizationEndpoint': 'https://idp-7f3a.corp.example/authorize',
      'plugin.iam.tokenEndpoint': 'https://idp-7f3a.corp.example/token',
      'plugin.iam.jwksUri': 'https://idp-7f3a.corp.example/jwks',
    }),
  });
  assert.equal(explicit.iam.issuer, 'https://idp-7f3a.corp.example');
  assert.equal(explicit.iam.tokenEndpoint, 'https://idp-7f3a.corp.example/token');
});

test('a key no declaration knows is refused from a document, from the environment and from a file alike, by what it was written as', (t) => {
  // A misspelt path, and one from a group the declaration does not have.
  for (const key of ['plugin.iam.discoveryUr', 'plugin.gitee.hostname', 'common.desktop.updateUrls', 'plugin.nothing']) {
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), false);
    // Written into the document as it is: refused by the parser, as unknown.
    const env = envOf(withLeaves(documentTextOf(VALUES), { [key]: 'x' }));
    const unknown = refusalOf(() => resolveEmployeeConfig({ env }));
    assert.equal(unknown.code, 'CONFIG_UNKNOWN_KEY', unknown.message);
    assert.match(unknown.message, new RegExp(`unknown configuration key in the release configuration: ${key.replaceAll('.', '\\.')}`));
    // A line of a file: the same.
    const file = writeEnvFile(t, { ...VALUES, [key]: 'x' });
    assert.throws(() => resolveEmployeeConfig({ configPath: file }), (error) => error.code === 'CONFIG_UNKNOWN_KEY' && error.message.includes(key));
  }
  // The spelling of the environment variables of the per-key Secrets is not a path: a line of a
  // file in it says so, instead of being taken for a key.
  const old = writeEnvFile(t, { ...VALUES, HELUO_IAM_CLIENT_ID: 'x' });
  expectCode(() => resolveEmployeeConfig({ configPath: old }), 'CONFIG_INVALID', /a key is the path of its value/u);
  // A variable of the environment other than the document's is not read at all: the FORGE_ prefix
  // belongs to the terminal.
  assert.equal(resolveEmployeeConfig({ env: { ...documentEnv(VALUES), HELUO_FORGE_STORE_DIRECTORY: '/unused' } }).iam.clientId, VALUES['plugin.iam.clientId']);
});

test('skills-manager allows omitting all Nacos keys when listed, enforces completeness when started, and delivers config + secrets via unified carriers', (t) => {
  const { root, commit } = sourceRepo(t);
  copyExtensionSources(root);
  const out = temp(t, 'forge-employee-skills-manager-');
  const zones = {
    'common.networkZones.dev': 'http://devops-dev.corp.example',
    'common.networkZones.office': 'http://devops-oa.corp.example',
  };
  const buildWith = (name, extra) => {
    const buildConfig = selectionOf(extra);
    const documentValues = Object.fromEntries(Object.entries(extra).filter(([key]) => !Object.hasOwn(buildConfig, key)));
    return buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(out, name),
      env: documentEnv({ ...VALUES, ...documentValues }),
      buildConfig,
      buildPublicReleaseImpl: fakePublicBuilder({ commit }),
      buildCliLaunchersImpl: fakeCliLaunchers,
    });
  };
  const captureWarnings = (fn) => {
    const writes = [];
    const originalWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk, ...rest) => {
      writes.push(String(chunk));
      return originalWrite(chunk, ...rest);
    };
    try {
      return { value: fn(), stderr: writes.join('') };
    } finally {
      process.stderr.write = originalWrite;
    }
  };

  // All 8 keys omitted -> valid, no config.skillsManager, no extra secrets, no networkZones required.
  const emptyResult = buildWith('empty', { 'common.build.desktopExtensions': 'forge-plugin-skills-manager' });
  assert.equal(Object.hasOwn(enterpriseConfigOf(emptyResult.output).config, 'skillsManager'), false);
  assert.deepEqual(emptyResult.deliveredSecrets, ['iam.clientSecret']);

  // Configuring Nacos without common.networkZones is refused before any build runs.
  expectCode(
    () => buildWith('missing-network-zones', SKILLS_MANAGER_LISTED),
    'CONFIG_INVALID',
    /plugin\.skills-manager requires common\.networkZones/,
  );

  // Both networks complete -> config.skillsManager written, 4 Nacos secrets delivered in secrets/,
  // and plaintext http:// serverUrl emits a redacted build warning naming only the key path.
  const { value: fullResult, stderr: fullStderr } = captureWarnings(() => buildWith('full', { ...zones, ...SKILLS_MANAGER_LISTED }));
  assert.match(fullStderr, /warning: plaintext http:\/\/ endpoint configured for plugin\.skills-manager\.dev\.serverUrl/);
  assert.equal(fullStderr.includes('nacos-dev.corp.example'), false);
  const fullConfig = enterpriseConfigOf(fullResult.output).config;
  assert.deepEqual(fullConfig.skillsManager, {
    dev: {
      serverUrl: SKILLS_MANAGER['plugin.skills-manager.dev.serverUrl'],
      namespaceId: SKILLS_MANAGER['plugin.skills-manager.dev.namespaceId'],
    },
    office: {
      serverUrl: SKILLS_MANAGER['plugin.skills-manager.office.serverUrl'],
      namespaceId: SKILLS_MANAGER['plugin.skills-manager.office.namespaceId'],
    },
  });
  const delivery = readSecretsDelivery(fullResult.output);
  assert.deepEqual(
    delivery.entries.map(({ ref }) => ref),
    [VALUES['plugin.iam.clientSecretRef'], 'skills_manager_dev_username', 'skills_manager_dev_password', 'skills_manager_office_username', 'skills_manager_office_password'],
  );
  const unifiedText = readFileSync(join(fullResult.output, ENTERPRISE_CONFIG_FILE), 'utf8');
  for (const key of SKILLS_MANAGER_SECRETS) {
    assert.equal(unifiedText.includes(SKILLS_MANAGER[key]), false, `${key} value must never enter enterprise-config.json`);
  }

  // Zone-restricted skills-manager accepts only that zone's keys (https:// emits no plaintext warning).
  const oaOnly = Object.fromEntries(Object.entries(SKILLS_MANAGER).filter(([key]) => key.startsWith('plugin.skills-manager.office.')));
  const { value: oaResult, stderr: oaStderr } = captureWarnings(() => buildWith('office-only', {
    ...zones,
    'common.build.desktopExtensions': 'forge-plugin-skills-manager',
    [desktopExtensionZonesPath('forge-plugin-skills-manager')]: 'office',
    ...oaOnly,
  }));
  assert.doesNotMatch(oaStderr, /plaintext http:\/\//);
  assert.deepEqual(enterpriseConfigOf(oaResult.output).config.skillsManager, {
    office: {
      serverUrl: SKILLS_MANAGER['plugin.skills-manager.office.serverUrl'],
      namespaceId: SKILLS_MANAGER['plugin.skills-manager.office.namespaceId'],
    },
  });
  assert.deepEqual(
    readSecretsDelivery(oaResult.output).entries.map(({ ref }) => ref),
    [VALUES['plugin.iam.clientSecretRef'], 'skills_manager_office_username', 'skills_manager_office_password'],
  );

  // Incomplete inputs or Nacos addresses without the /nacos context path fail before any build.
  const partial = { ...zones, ...SKILLS_MANAGER_LISTED };
  delete partial['plugin.skills-manager.dev.secrets.password'];
  expectCode(() => buildWith('partial', partial), 'CONFIG_INVALID', /plugin\.skills-manager\.dev\.secrets\.password/);
  for (const zone of ['dev', 'office']) {
    const noContextPath = { ...zones, ...SKILLS_MANAGER_LISTED, [`plugin.skills-manager.${zone}.serverUrl`]: 'http://nacos.corp.example:8848' };
    expectCode(() => buildWith(`no-nacos-path-${zone}`, noContextPath), 'CONFIG_INVALID', new RegExp(`${zone}\\.serverUrl`));
  }

  // Unlisted extension or out-of-zone keys are scoped out without failing or delivering them.
  const unlistedResult = buildWith('not-listed', SKILLS_MANAGER);
  assert.deepEqual(unlistedResult.packages.map(({ role }) => role), ['enterprise']);
  assert.equal(Object.hasOwn(enterpriseConfigOf(unlistedResult.output).config, 'skillsManager'), false);
  assert.deepEqual(unlistedResult.deliveredSecrets, ['iam.clientSecret']);

  const otherZoneResult = buildWith('other-zone-left-out', {
    ...zones,
    ...SKILLS_MANAGER_LISTED,
    [desktopExtensionZonesPath('forge-plugin-skills-manager')]: 'office',
  });
  assert.deepEqual(enterpriseConfigOf(otherZoneResult.output).config.skillsManager, enterpriseConfigOf(oaResult.output).config.skillsManager);
  assert.deepEqual(otherZoneResult.deliveredSecrets, ['iam.clientSecret', 'skillsManager.office.username', 'skillsManager.office.password']);
  assert.deepEqual(
    readSecretsDelivery(otherZoneResult.output).entries.map(({ ref }) => ref),
    [VALUES['plugin.iam.clientSecretRef'], 'skills_manager_office_username', 'skills_manager_office_password'],
  );
});

test('the package is complete, self-verifying and carries the configuration where it belongs', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const calls = [];
  const output = join(out, 'heluo-forge-employee-1.2.3-assets');
  const result = buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output,
    env: documentEnv(VALUES), buildConfig: listing('forge-engineering-bundle'),
    buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  });

  // Structure: what the employee runs, what is loaded first, and the record of both.
  assert.deepEqual(filesUnder(output).filter((file) => !file.includes('/')), ['INSTALL.md', 'SHA256SUMS', EMPLOYEE_MANIFEST_FILE, ENTERPRISE_CONFIG_FILE].sort());
  assert.deepEqual(
    readdirSync(output).sort(),
    ['INSTALL.md', 'SHA256SUMS', 'branding', EMPLOYEE_MANIFEST_FILE, 'engineering-plugin', ENTERPRISE_CONFIG_FILE, 'enterprise-plugin', 'installer', SECRETS_DIRECTORY],
  );
  // One file carries every non-secret value: none of the four files it replaces is back.
  for (const retired of RETIRED_SIDECARS) assert.equal(existsSync(join(output, retired)), false, retired);
  assert.equal(existsSync(join(output, 'installer', 'init-enterprise-plugin.mjs')), true);
  assert.equal(existsSync(`${output}.zip`), true);
  // INSTALL.md is for administrators: employees install the desktop app. The guide
  // of the retired launcher route (web profile, `--session web`) is gone with it.
  const guide = readFileSync(join(output, 'INSTALL.md'), 'utf8');
  assert.match(guide, /^# 小原 Work 企业资产包说明$/mu);
  assert.match(guide, /--unregister-cli --profile heluo-desktop --json/u);
  assert.match(guide, /--prepare-desktop-rollback --profile heluo-desktop --maintenance --json/u);
  assert.doesNotMatch(guide, /dsh web|--session web|## 查询登录状态|install-[a-z]+\.(?:command|sh|cmd)/u);
  assert.equal(
    readdirSync(join(output, 'installer')).some((name) => /^install-/.test(name)),
    false,
    'the package ships no employee launcher: the desktop shell calls the installer itself',
  );
  // A finished run leaves no staging directory behind.
  assert.deepEqual(readdirSync(out).sort(), ['heluo-forge-employee-1.2.3-assets', 'heluo-forge-employee-1.2.3-assets.zip']);

  // The manifest records where everything came from, by name and digest.
  const manifest = JSON.parse(readFileSync(join(output, EMPLOYEE_MANIFEST_FILE), 'utf8'));
  const brandSource = JSON.parse(readFileSync(join(TOOL_ROOT, 'docs/assets/branding/cyber-long/manifest.json'), 'utf8'));
  assert.deepEqual(manifest, {
    schema: 'heluo-employee-package/1',
    tag: TAG,
    version: '1.2.3',
    source: { commit, dirty: false },
    host: { dshVersion: readFileSync(join(TOOL_ROOT, '.dsh-version'), 'utf8').trim() },
    companions: [],
    packages: [
      {
        role: 'enterprise',
        name: ENTRY,
        version: '1.2.3',
        file: 'enterprise-plugin/heluo-forge-enterprise-bundle-1.2.3.tgz',
        sha256: result.packages[0].sha256,
      },
      {
        role: 'engineering',
        name: ENGINEERING,
        // Configuration-neutral, paired to the exact enterprise base.
        version: '1.2.3',
        file: 'engineering-plugin/heluo-forge-engineering-bundle-1.2.3.tgz',
        sha256: result.packages[1].sha256,
      },
    ],
    cli: {
      protocol: 1,
      entrySha256: sha256Of('export const fixture = true;\n'),
      binaries: ['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'].map((target) => ({
        target,
        file: `installer/cli/${target}/heluo-forge${target === 'win32-x64' ? '.exe' : ''}`,
        sha256: sha256Of(fakeCliLauncherBytes(target)),
      })),
    },
    branding: {
      manifestVersion: brandSource.version,
      identity: {
        appId: 'com.heluo.forge.enterprise',
        upgradeGuid: '3fa730a8-e95c-45dc-9724-c525f3654136',
        productName: 'Heluo Forge Enterprise',
        executableName: 'heluo-forge-enterprise',
        displayName: '小原 Work',
        displayNameEn: 'XiaoYuan Work',
      },
      files: [
        'branding/app-icon.ico',
        'branding/app-icon.icns',
        'branding/app-icon-16.png',
        'branding/app-icon-32.png',
        'branding/app-icon-48.png',
        'branding/app-icon-64.png',
        'branding/app-icon-128.png',
        'branding/app-icon-256.png',
        'branding/app-icon-512.png',
        'branding/app-icon-1024.png',
        'branding/wordmark-color.svg',
        'branding/wordmark-light.svg',
        'branding/wordmark-dark.svg',
        'branding/lockup-horizontal.svg',
        'branding/lockup-horizontal-light.svg',
        'branding/lockup-horizontal-dark.svg',
        'branding/app-identity.json',
      ],
    },
    configKeys: manifest.configKeys,
    clientSecretEmbedded: true,
    secretEmbedded: true,
    deliveredSecrets: ['iam.clientSecret'],
    discovery: { checked: false, reason: 'not-run: the runner cannot reach the enterprise IAM' },
  });
  assert.equal(manifest.configKeys.includes('iam.discoveryUrl'), true);
  for (const pkg of manifest.packages) {
    assert.equal(sha256Of(readFileSync(join(output, pkg.file))), pkg.sha256, `${pkg.file} digest`);
  }

  // SHA256SUMS covers every file of the package but itself, and every line verifies.
  const listed = new Map(
    readFileSync(join(output, 'SHA256SUMS'), 'utf8')
      .trimEnd()
      .split('\n')
      .map((line) => {
        const match = /^([0-9a-f]{64})  (.+)$/u.exec(line);
        assert.ok(match !== null, `malformed SHA256SUMS line: ${line}`);
        return [match[2], match[1]];
      }),
  );
  assert.deepEqual([...listed.keys()].sort(), filesUnder(output).filter((file) => file !== 'SHA256SUMS'));
  for (const [file, digest] of listed) assert.equal(sha256Of(readFileSync(join(output, file))), digest, `${file} digest`);
  assert.deepEqual(
    readFileSync(join(output, 'installer', 'cli-registration.mjs')),
    readFileSync(join(TOOL_ROOT, 'scripts', 'lib', 'cli-registration.mjs')),
  );
  for (const binary of manifest.cli.binaries) assert.equal(listed.get(binary.file), binary.sha256);
  assert.equal(result.archiveSha256, sha256Of(readFileSync(`${output}.zip`)));

  // The builders were asked for this tag from a clean checkout: enterprise first, engineering only on request.
  assert.deepEqual(
    calls.map((call) => [call.tag, call.entry ?? ENTRY, call.includeSource, call.allowDirty]),
    [
      [TAG, ENTRY, false, false],
      [TAG, ENGINEERING, false, false],
    ],
  );

  // The private tarball carries no enterprise value at all. Its IAM row keeps the public,
  // configuration-neutral layer and adds one line: the name of the carrier of the IAM
  // configuration, the package's unified configuration file (CORP-DSH-ARCH-009 §7.1).
  // The marker makes that file required where the plugin loads.
  const entries = readBundleEntries(join(output, manifest.packages[0].file), { withContent: true });
  assert.equal(entries.find(({ path }) => path === 'node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs').sha256, manifest.cli.entrySha256);
  const patch = entries.find((entry) => entry.path === 'cordis.patch.yml').content.toString('utf8');
  assert.match(patch, /- id: heluo-iam\n\s+name: '@heluo\/forge-core-iam'\n\s+config:\n\s+configFrom: "unified-file"\n/u);
  assert.doesNotMatch(patch, /authMode:|clientId:|discoveryUrl:|allowInsecureClientAuthHttp:|allowInsecureHttp:/u);
  // Not in the patch and not in any other file of the tarball: no free-form value, no secret.
  for (const entry of entries) {
    for (const value of IAM_VALUES) {
      assert.equal(entry.content.includes(Buffer.from(value)), false, `${entry.path} carries a configuration value`);
    }
  }
  assert.doesNotMatch(patch, /heluo-skills-manager|nacos:/);

  // The unified configuration file is the one carrier of the non-secret values. Its IAM
  // section is the object the plugin's row used to carry, in its run-time shape: the
  // maker-side HTTP switch has become the plugin's confidential-client switch, and no
  // secret is in it.
  const unified = enterpriseConfigOf(output);
  // An ordinary package file, readable like the rest of the package: the installer makes the private copy.
  assert.notEqual(statSync(join(output, ENTERPRISE_CONFIG_FILE)).mode & 0o044, 0, 'a root-owned deb payload must stay readable by the account that runs the shell');
  assert.deepEqual(Object.keys(unified.config), ['iam']);
  assert.deepEqual(unified.install, {}, 'no network zone entries were given');
  const { allowInsecureHttp, ...runtimeIam } = resolveEmployeeConfig({ env: documentEnv(VALUES) }).iam;
  if (runtimeIam.authMode === 'confidential' && allowInsecureHttp === true) runtimeIam.allowInsecureClientAuthHttp = true;
  assert.deepEqual(unified.config.iam, runtimeIam);
  assert.equal(unified.config.iam.allowInsecureClientAuthHttp, true);
  assert.equal(Object.hasOwn(unified.config.iam, 'allowInsecureHttp'), false);
  assert.equal(Object.hasOwn(unified.config.iam, 'configFrom'), false, 'the marker belongs to the row, not to the file');
  const unifiedText = readFileSync(join(output, ENTERPRISE_CONFIG_FILE), 'utf8');
  // Every IAM value the build received is in the file, and only there.
  for (const value of IAM_VALUES.filter((item) => item !== VALUES['plugin.iam.secrets.clientSecret'])) {
    assert.ok(unifiedText.includes(value), 'the unified configuration file carries every IAM value');
  }
  for (const secret of [VALUES['plugin.iam.secrets.clientSecret']]) assert.equal(unifiedText.includes(secret), false);
  // The shell and the installer read the same file and find nothing configured for them here.
  assert.deepEqual(readDesktopPresentation(output), { iamDisplayName: null });
  assert.deepEqual(readDesktopIamPolicy(output), { allowedHttpOrigin: null });
  assert.equal(readNetworkZoneRules(output), null);
  const privateMetadata = JSON.parse(entries.find(entry => entry.path === 'heluo-private-release.json').content);
  assert.equal(privateMetadata.config.clientSecretEmbedded, true);
  assert.deepEqual(privateMetadata.config.embeddedSecrets, []);
  // The secrets manifest is the one list of what the package carries. The IAM client secret's
  // entry holds the binding fields the standalone binding file used to hold; its file beside
  // the manifest is encrypted and 0600, and the installer reads back exactly what was built in.
  const secretsDir = join(output, SECRETS_DIRECTORY);
  assert.deepEqual(readdirSync(secretsDir).sort(), ['iam-client-secret.txt', SECRETS_DELIVERY_FILE].sort());
  const deliveryText = readFileSync(join(secretsDir, SECRETS_DELIVERY_FILE), 'utf8');
  const delivery = JSON.parse(deliveryText);
  assert.equal(delivery.schema, 'heluo-secrets-delivery/1');
  assert.equal(delivery.secrets.length, 1);
  const [iam] = delivery.secrets;
  assert.deepEqual(
    { plugin: iam.plugin, namespace: iam.namespace, ref: iam.ref, file: iam.file, cipher: iam.cipher },
    { plugin: '@heluo/forge-core-iam', namespace: 'iam', ref: VALUES['plugin.iam.clientSecretRef'], file: 'iam-client-secret.txt', cipher: 'aes-256-gcm' },
  );
  assert.deepEqual(
    { method: iam.binding.clientAuthMethod, clientId: iam.binding.clientId, discoveryUrl: iam.binding.discoveryUrl, ref: iam.binding.clientSecretRef, previousIssuers: iam.binding.previousIssuers },
    { method: VALUES['plugin.iam.clientAuthMethod'], clientId: VALUES['plugin.iam.clientId'], discoveryUrl: VALUES['plugin.iam.discoveryUrl'], ref: VALUES['plugin.iam.clientSecretRef'], previousIssuers: [] },
  );
  assert.equal(deliveryText.includes(VALUES['plugin.iam.secrets.clientSecret']), false, 'the manifest names the secret and never holds it');
  const secretPath = join(secretsDir, iam.file);
  assert.equal(readFileSync(secretPath, 'utf8').includes(VALUES['plugin.iam.secrets.clientSecret']), false);
  assert.equal(statSync(secretPath).mode & 0o777, 0o600);
  // The manifest is an ordinary package file: a Linux deb installs it as root.
  assert.equal(statSync(join(secretsDir, SECRETS_DELIVERY_FILE)).mode & 0o0444, 0o444);
  // No binding file beside the tarball any more.
  assert.equal(existsSync(join(output, 'enterprise-plugin', 'client-secret.json')), false);
  assert.equal(existsSync(join(output, 'enterprise-plugin', 'iam-client-secret.txt')), false);
  const delivered = readSecretsDelivery(output);
  assert.equal(delivered.entries.length, 1);
  assert.equal(delivered.entries[0].bytes.toString('utf8'), VALUES['plugin.iam.secrets.clientSecret']);
  assert.equal(delivered.entries[0].path, secretPath);
  // The package's own digest list covers the manifest and the secret file.
  for (const file of [iam.file, SECRETS_DELIVERY_FILE]) assert.ok(listed.has(`${SECRETS_DIRECTORY}/${file}`), `${file} is covered by the package's digest list`);
  assert.match(guide, new RegExp(`本交付包携带企业 IAM 客户端的密钥（${SECRETS_DIRECTORY}/iam-client-secret\\.txt，权限 0600，加密）`, 'u'));
  // This package carries no other secret: the guide does not speak of any.
  assert.doesNotMatch(guide, /其余密钥/u);
  // The engineering extension ships neutral: no enterprise value of any kind.
  assert.equal(calls[1].pairedEnterpriseVersion, manifest.packages[0].version);
  const engineeringPatch = readBundleEntries(join(output, manifest.packages[1].file), { withContent: true })
    .find((entry) => entry.path === 'cordis.patch.yml')
    .content.toString('utf8');
  assert.equal(FREE_FORM.some((value) => engineeringPatch.includes(value)), false);
});

/** A secret of an extension other than IAM, as the build receives it: by owning package, namespace and field. */
const XIAOYUAN_PLUGIN = '@heluo/forge-plugin-xiaoyuan';
const PULSAR_TOKEN = 'synthetic-pulsar-token-5c8e-2d1f';
const OA_PULSAR_TOKEN = 'synthetic-oa-pulsar-token-8f2a-6b4d';
const pulsarSecretOf = (field, value) => Object.freeze({ plugin: XIAOYUAN_PLUGIN, namespace: 'xiaoyuan', field, value });
const PULSAR_SECRET = pulsarSecretOf('dev.pulsarToken', PULSAR_TOKEN);
const OA_PULSAR_SECRET = pulsarSecretOf('office.pulsarToken', OA_PULSAR_TOKEN);
const PULSAR_SECRETS = [PULSAR_SECRET, OA_PULSAR_SECRET];

/**
 * The plaintext of a secret is in no file of the package outside `secrets/` (the
 * encrypted files there are ciphertext) and in no entry of any tarball of the package.
 */
function assertSecretAbsent(output, value, label) {
  const bytes = Buffer.from(value);
  for (const file of filesUnder(output)) {
    if (file.startsWith(`${SECRETS_DIRECTORY}/`) && file !== `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`) continue;
    assert.equal(readFileSync(join(output, file)).includes(bytes), false, `${label} is in ${file}`);
  }
  for (const tarball of filesUnder(output).filter((file) => file.endsWith('.tgz'))) {
    for (const entry of readBundleEntries(join(output, tarball), { withContent: true })) {
      assert.equal(entry.content.includes(bytes), false, `${label} is inside ${tarball} (${entry.path})`);
    }
  }
}

test('a secret of another extension travels under its own name, beside the IAM client secret', (t) => {
  const { root, commit } = sourceRepo(t);
  copyExtensionSources(root);
  const out = temp(t, 'forge-employee-secrets-');
  const output = join(out, 'package');
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output, env: documentEnv({ ...VALUES, ...XIAOYUAN_LISTED }), secrets: PULSAR_SECRETS, buildConfig: selectionOf(XIAOYUAN_LISTED),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });

  // The flags say what the package carries, by name only. (`embeddedSecrets` in the
  // sidecar is another list, the Nacos kinds inlined in a tarball; these names are
  // the ones a gate reads.)
  const manifest = JSON.parse(readFileSync(join(output, EMPLOYEE_MANIFEST_FILE), 'utf8'));
  assert.equal(manifest.secretEmbedded, true);
  assert.deepEqual(manifest.deliveredSecrets, ['iam.clientSecret', 'xiaoyuan.dev.pulsarToken', 'xiaoyuan.office.pulsarToken']);
  assert.equal(result.secretEmbedded, manifest.secretEmbedded);
  assert.deepEqual(result.deliveredSecrets, manifest.deliveredSecrets);

  // One encrypted file per secret. The manifest lists each; it is the only place that
  // tells them apart, and it holds no value.
  const directory = join(output, SECRETS_DIRECTORY);
  assert.deepEqual(
    readdirSync(directory).sort(),
    [SECRETS_DELIVERY_FILE, 'iam-client-secret.txt', 'xiaoyuan-dev-pulsar-token.txt', 'xiaoyuan-office-pulsar-token.txt'].sort(),
  );
  const deliveryText = readFileSync(join(directory, SECRETS_DELIVERY_FILE), 'utf8');
  const delivery = JSON.parse(deliveryText);
  assert.deepEqual(delivery.secrets.map(({ ref }) => ref), [VALUES['plugin.iam.clientSecretRef'], 'xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token']);
  const [iam, xiaoyuan] = delivery.secrets;
  // IAM alone carries a binding: its record is bound to the client and the issuer.
  // Another extension's secret is identified by the manifest entry alone.
  assert.deepEqual(Object.keys(iam).sort(), ['binding', 'bytes', 'cipher', 'file', 'namespace', 'plugin', 'ref', 'sha256']);
  assert.deepEqual(xiaoyuan, {
    plugin: XIAOYUAN_PLUGIN, namespace: 'xiaoyuan', ref: 'xiaoyuan_dev_pulsar_token',
    file: 'xiaoyuan-dev-pulsar-token.txt', cipher: iam.cipher,
    sha256: sha256Of(readFileSync(join(directory, 'xiaoyuan-dev-pulsar-token.txt'))),
    bytes: statSync(join(directory, 'xiaoyuan-dev-pulsar-token.txt')).size,
  });
  for (const value of [VALUES['plugin.iam.secrets.clientSecret'], PULSAR_TOKEN, OA_PULSAR_TOKEN]) assert.equal(deliveryText.includes(value), false);
  assert.equal(statSync(join(directory, xiaoyuan.file)).mode & 0o777, 0o600);
  // The installer's reader gives each back, under the names the manifest lists.
  const delivered = readSecretsDelivery(output);
  assert.deepEqual(
    delivered.entries.map(({ plugin, ref, bytes }) => [plugin, ref, bytes.toString('utf8')]),
    [
      ['@heluo/forge-core-iam', VALUES['plugin.iam.clientSecretRef'], VALUES['plugin.iam.secrets.clientSecret']],
      [XIAOYUAN_PLUGIN, 'xiaoyuan_dev_pulsar_token', PULSAR_TOKEN],
      [XIAOYUAN_PLUGIN, 'xiaoyuan_office_pulsar_token', OA_PULSAR_TOKEN],
    ],
  );

  // The token is nowhere in the clear: not in a file of the package, not inside a
  // tarball, not in what the build reports.
  for (const token of [PULSAR_TOKEN, OA_PULSAR_TOKEN]) assertSecretAbsent(output, token, 'the token');
  for (const text of [JSON.stringify(result), JSON.stringify(releaseManifestOf(result, { bodySha256: 'a'.repeat(64) }))]) {
    assert.equal(text.includes(PULSAR_TOKEN), false);
    assert.equal(text.includes(OA_PULSAR_TOKEN), false);
  }
  // The guide says where the other secrets are and what the installer does with them.
  const guide = readFileSync(join(output, 'INSTALL.md'), 'utf8');
  assert.match(guide, /本包的其余密钥也在 secrets\/ 下，各占一个加密文件。安装脚本把它们逐个写进本机凭据库，成功后删除对应文件；任何一条失败都保留文件并以 SECRET_PROVISION_FAILED 结束/u);
});

test('a package without the IAM client secret can still carry the other secrets', (t) => {
  const { root, commit } = sourceRepo(t);
  copyExtensionSources(root);
  const {
    'plugin.iam.clientAuthMethod': _method, 'plugin.iam.clientSecretRef': _ref, 'plugin.iam.secrets.clientSecret': _secret, ...withoutSecret
  } = VALUES;
  const out = temp(t, 'forge-employee-public-secrets-');
  const output = join(out, 'package');
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output, env: documentEnv({ ...withoutSecret, 'plugin.iam.authMode': 'public', ...XIAOYUAN_LISTED }), secrets: PULSAR_SECRETS, buildConfig: selectionOf(XIAOYUAN_LISTED),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  // The IAM flag keeps its meaning; the general one is what a gate has to read.
  assert.equal(result.clientSecretEmbedded, false);
  assert.equal(result.secretEmbedded, true);
  assert.deepEqual(result.deliveredSecrets, ['xiaoyuan.dev.pulsarToken', 'xiaoyuan.office.pulsarToken']);
  assert.deepEqual(readdirSync(join(output, SECRETS_DIRECTORY)).sort(),
    [SECRETS_DELIVERY_FILE, 'xiaoyuan-dev-pulsar-token.txt', 'xiaoyuan-office-pulsar-token.txt'].sort());
  assert.deepEqual(readSecretsDelivery(output).entries.map(({ ref, bytes }) => [ref, bytes.toString('utf8')]),
    [['xiaoyuan_dev_pulsar_token', PULSAR_TOKEN], ['xiaoyuan_office_pulsar_token', OA_PULSAR_TOKEN]]);
  const guide = readFileSync(join(output, 'INSTALL.md'), 'utf8');
  assert.match(guide, /## 关于本包内嵌的密钥\n\n本包的密钥在 secrets\/ 下，各占一个加密文件。安装脚本把它们逐个写进本机凭据库，成功后删除对应文件；任何一条失败都保留文件并以 SECRET_PROVISION_FAILED 结束。员工不需要执行任何与密钥有关的命令/u);
  assert.doesNotMatch(guide, /## 关于本包内嵌的 IAM 客户端密钥/u);
  for (const token of [PULSAR_TOKEN, OA_PULSAR_TOKEN]) assertSecretAbsent(output, token, 'the token');
});

test('the build checks itself: a secret in the clear anywhere in the package stops it before anything is published', (t) => {
  const { root, commit } = sourceRepo(t);
  copyExtensionSources(root);
  const out = temp(t, 'forge-employee-exposed-');
  const output = join(out, 'package');
  // Xiaoyuan is listed and gives all nine keys: the two tokens travel like any key's value.
  const env = { ...VALUES, ...XIAOYUAN, 'plugin.xiaoyuan.dev.secrets.pulsarToken': PULSAR_TOKEN, 'plugin.xiaoyuan.office.secrets.pulsarToken': OA_PULSAR_TOKEN };
  const build = (secrets, buildPublicReleaseImpl) => buildEmployeePackage({
    repoRoot: root, tag: TAG, output, env: documentEnv(env), secrets, buildConfig: listing('forge-plugin-xiaoyuan'), buildPublicReleaseImpl, buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const published = () => readdirSync(out);

  // A secret whose value equals a non-secret value of the configuration: that value
  // is in the unified configuration file, which is exactly where no secret may be.
  const clientId = VALUES['plugin.iam.clientId'];
  expectCode(
    () => build([{ ...PULSAR_SECRET, field: 'dev.apiUser', value: clientId }], fakePublicBuilder({ commit })),
    'SECRET_EXPOSED', /^the value of xiaoyuan\.dev\.apiUser appears in enterprise-config\.json$/u,
  );
  assert.deepEqual(published(), []);
  // A secret inside a tarball of the package is found entry by entry.
  const calls = [];
  expectCode(
    () => build([], fakePublicBuilder({
      commit, calls, extra: [{ path: 'notes.txt', body: `token=${PULSAR_TOKEN}\n` }],
    })),
    'SECRET_EXPOSED', /^the value of xiaoyuan\.dev\.pulsarToken appears inside enterprise-plugin\/[^ ]+\.tgz \(notes\.txt\)$/u,
  );
  // The enterprise plugin was built before the package could be checked.
  assert.equal(calls.length, 1);
  assert.deepEqual(published(), []);
  // The IAM client secret is under the same check.
  expectCode(
    () => build([], fakePublicBuilder({ commit, extra: [{ path: 'notes.txt', body: VALUES['plugin.iam.secrets.clientSecret'] }] })),
    'SECRET_EXPOSED', /^the value of iam\.clientSecret appears inside enterprise-plugin\/[^ ]+\.tgz \(notes\.txt\)$/u,
  );
  assert.deepEqual(published(), []);
  // The error names the secret and the file, never the value.
  assert.throws(
    () => build([], fakePublicBuilder({ commit, extra: [{ path: 'notes.txt', body: PULSAR_TOKEN }] })),
    (error) => error.code === 'SECRET_EXPOSED' && !error.message.includes(PULSAR_TOKEN),
  );
});

test('a secret the build cannot deliver is refused by name, before anything is built', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-bad-secret-');
  const calls = [];
  const output = join(out, 'package');
  const loneSurrogate = `lead-${String.fromCharCode(0xd800)}-trail`;
  // Listed, with all nine keys given, so that what is refused is the handed-over secret by the
  // builder's own rules and not the list's rule about missing keys; and not listed, for the
  // values that do not name Xiaoyuan's namespace and field at all, which are the builder's as well.
  const LISTED = { 'common.build.desktopExtensions': 'forge-plugin-xiaoyuan', ...XIAOYUAN };
  const refused = [
    [LISTED, [{ ...PULSAR_SECRET, plugin: 'forge-plugin-xiaoyuan' }], /owning plugin, namespace and field \(xiaoyuan\.dev\.pulsarToken\)/],
    [LISTED, [{ ...PULSAR_SECRET, plugin: '@heluo/forge-core-iam' }], /owning plugin, namespace and field/],
    [LISTED, [{ ...PULSAR_SECRET, namespace: 'XiaoYuan' }], /owning plugin, namespace and field/],
    [LISTED, [{ ...PULSAR_SECRET, namespace: 'xia-yuan' }], /owning plugin, namespace and field/],
    [LISTED, [{ ...PULSAR_SECRET, field: 'dev.pulsar token' }], /owning plugin, namespace and field/],
    [LISTED, [{ ...PULSAR_SECRET, field: '9lives' }], /owning plugin, namespace and field/],
    [LISTED, [{ ...PULSAR_SECRET, field: '.hidden' }], /owning plugin, namespace and field/],
    [LISTED, [PULSAR_SECRET, PULSAR_SECRET], /xiaoyuan\.dev\.pulsarToken is delivered twice/u],
    [LISTED, [{ ...PULSAR_SECRET, value: '' }], /xiaoyuan\.dev\.pulsarToken is empty/u],
    [LISTED, [{ ...PULSAR_SECRET, value: 42 }], /xiaoyuan\.dev\.pulsarToken is empty/u],
    [LISTED, [{ ...PULSAR_SECRET, value: loneSurrogate }], /xiaoyuan\.dev\.pulsarToken is not well-formed UTF-8 text/u],
    [LISTED, [{ ...PULSAR_SECRET, value: 'x'.repeat(16 * 1024 + 1) }], /xiaoyuan\.dev\.pulsarToken is too large/u],
    [{}, PULSAR_SECRET, /secrets must be a list/],
    [{}, 'xiaoyuan.dev.pulsarToken', /secrets must be a list/],
    [{}, [null], /owning plugin, namespace and field/],
    [{}, [42], /owning plugin, namespace and field/],
    [{}, [['xiaoyuan', 'dev.pulsarToken']], /owning plugin, namespace and field/],
  ];
  for (const [configuration, secrets, pattern] of refused) {
    expectCode(
      () => buildEmployeePackage({
        repoRoot: root, tag: TAG, output, env: documentEnv({ ...VALUES, ...configuration }), secrets, buildConfig: selectionOf(configuration),
        buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
      }),
      'CONFIG_INVALID', pattern,
    );
  }
  // The limit counts bytes, not characters.
  expectCode(
    () => buildEmployeePackage({
      repoRoot: root, tag: TAG, output, env: documentEnv({ ...VALUES, ...LISTED }), secrets: [{ ...PULSAR_SECRET, value: 'é'.repeat(8 * 1024 + 1) }],
      buildConfig: selectionOf(LISTED), buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
    }),
    'CONFIG_INVALID', /xiaoyuan\.dev\.pulsarToken is too large/,
  );
  assert.equal(calls.length, 0, 'nothing was built');
  assert.deepEqual(readdirSync(out), []);
});

test('without the engineering extension the package holds the enterprise plugin alone', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const calls = [];
  const result = buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output: join(out, 'package'),
    env: documentEnv(VALUES),
    buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  });
  assert.deepEqual(
    readdirSync(result.output).sort(),
    ['INSTALL.md', 'SHA256SUMS', 'branding', EMPLOYEE_MANIFEST_FILE, ENTERPRISE_CONFIG_FILE, 'enterprise-plugin', 'installer', 'secrets'].sort(),
  );
  assert.deepEqual(
    calls.map((call) => call.entry ?? ENTRY),
    [ENTRY],
  );
  assert.deepEqual(
    result.packages.map((pkg) => pkg.role),
    ['enterprise'],
  );
});

test('no configuration value reaches the manifest, release provenance or the receipt', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const result = buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output: join(out, 'package'),
    env: documentEnv(VALUES),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const texts = {
    manifest: readFileSync(join(result.output, EMPLOYEE_MANIFEST_FILE), 'utf8'),
    provenance: JSON.stringify(releaseManifestOf(result, { bodySha256: 'a'.repeat(64) })),
    receipt: JSON.stringify(result),
    sums: readFileSync(join(result.output, 'SHA256SUMS'), 'utf8'),
  };
  for (const [label, text] of Object.entries(texts)) {
    for (const value of FREE_FORM) assert.equal(text.includes(value), false, `${label} carries a configuration value`);
  }
  // Key names are the trace that remains.
  for (const key of ['iam.clientId', 'iam.discoveryUrl', 'iam.clientSecretRef']) {
    assert.ok(texts.manifest.includes(key) && texts.provenance.includes(key), `${key} is missing`);
  }
  assert.match(texts.provenance, new RegExp(commit));
});

test('a configuration the plugins would refuse is refused before anything is built', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const calls = [];
  const output = join(out, 'package');
  expectCode(
    () =>
      buildEmployeePackage({
        repoRoot: root,
        tag: TAG,
        output,
        env: documentEnv({ ...VALUES, 'plugin.iam.issuer': 'https://issuer-7f3a.corp.example' }),
        buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
      }),
    'CONFIG_INVALID',
    /plugin\.iam\.issuer must not be set together with plugin\.iam\.discoveryUrl/,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(readdirSync(out), []);
  expectCode(() => buildEmployeePackage({ tag: '1.2.3', output, env: documentEnv(VALUES), repoRoot: root }), 'TAG_INVALID');
  // A document without the required keys, and an environment without the document: both refused before the first build.
  expectCode(() => buildEmployeePackage({ tag: TAG, output, repoRoot: root, env: documentEnv({}) }), 'CONFIG_INVALID', /plugin\.iam\.authMode is required/u);
  expectCode(() => buildEmployeePackage({ tag: TAG, output, repoRoot: root, env: {} }), 'CONFIG_UNREADABLE');
  expectCode(
    () => buildEmployeePackage({ tag: TAG, output, repoRoot: root, config: { iam: { clientId: 'unvalidated-5b2e' } } }),
    'CONFIG_INVALID',
  );
  assert.equal(calls.length, 0);
});

test('a configuration file is read only when it is private to the packager', (t) => {
  const dir = temp(t, 'forge-employee-config-');
  const configPath = join(dir, 'enterprise.env');
  const text = Object.entries(VALUES)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  writeFileSync(configPath, `${text}\n`, { mode: 0o600 });
  chmodSync(configPath, 0o600);
  assert.equal(resolveEmployeeConfig({ configPath }).iam.clientId, VALUES['plugin.iam.clientId']);
  chmodSync(configPath, 0o644);
  expectCode(() => resolveEmployeeConfig({ configPath }), 'CONFIG_PERMISSIONS', /chmod 600/);
});

test('the controlled maker rejects a build from a different tooling commit', async (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const release = { batch: { tag: TAG, sourceCommit: commit }, targets: ['linux-arm64'], trust: { evidence: 'native' } };
  await assert.rejects(buildCoremailEmployeePackage({ repoRoot: root, tag: TAG, output: join(out, 'package') }, {
    release, target: 'linux-arm64', profile: {}, policy: Buffer.from('{}'), verifyProfile: () => assert.fail('unexpected profile verification'),
    env: { HELUO_COREMAIL_BUILD_MODE: 'private', HELUO_COREMAIL_PROBE_URL: 'https://mail.corp.example/' },
  }), { code: 'COREMAIL_BUILD_MISMATCH', message: /tooling checkout/u });
  assert.deepEqual(readdirSync(out), []);
});

test('an occupied destination is never replaced', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const output = join(out, 'package');
  const build = (target = output) =>
    buildEmployeePackage({
      repoRoot: root, tag: TAG, output: target, env: documentEnv(VALUES),
      buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
    });
  mkdirSync(output);
  writeFileSync(join(output, 'kept.txt'), 'placed by someone else');
  expectCode(build, 'OUTPUT_EXISTS', /not empty/);
  assert.equal(readFileSync(join(output, 'kept.txt'), 'utf8'), 'placed by someone else');
  // An archive alone also claims the destination: the directory and the archive are published as a pair.
  rmSync(output, { recursive: true });
  writeFileSync(`${output}.zip`, 'placed by someone else');
  expectCode(build, 'OUTPUT_EXISTS', /archive already exists/);
  assert.equal(readFileSync(`${output}.zip`, 'utf8'), 'placed by someone else');
  // A new or empty directory is an acceptable destination.
  assert.equal(build(join(out, 'new')).version, '1.2.3');
  mkdirSync(join(out, 'empty'));
  assert.equal(build(join(out, 'empty')).version, '1.2.3');
});

test('a build whose record does not match the request is refused before the package is assembled', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const output = join(out, 'package');
  const buildWith = (buildPublicReleaseImpl) =>
    buildEmployeePackage({ repoRoot: root, tag: TAG, output, env: documentEnv(VALUES), buildPublicReleaseImpl });

  // No source commit: the package could not say what it was built from.
  const withoutCommit = (input) => {
    const built = fakePublicBuilder({ commit })(input);
    writeFileSync(built.manifest, JSON.stringify({ tag: input.tag, commit: null, entry: { name: ENTRY }, artifact: {} }));
    return built;
  };
  expectCode(() => buildWith(withoutCommit), 'SOURCE_UNKNOWN', /Git checkout/);
  // A record for another tag: the traceability chain is broken.
  expectCode(() => buildWith(fakePublicBuilder({ commit, tag: 'v9.9.9' })), 'TAG_MISMATCH', /v9\.9\.9/);
  assert.deepEqual(readdirSync(out), []);
});

test('a missing entry in the private tarball prevents CLI compilation and publication', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  assert.throws(() => buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'), env: documentEnv(VALUES),
    buildPublicReleaseImpl: fakePublicBuilder({ commit, cli: false }),
    buildCliLaunchersImpl: () => assert.fail('entry digest must be known before compiling'),
  }), { code: 'CLI_ENTRY_MISSING', message: /no bundled IAM CLI entry/ });
  assert.deepEqual(readdirSync(out), []);
});

test('the employee package build rejects a launcher compiled for the wrong architecture', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  assert.throws(() => buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'), env: documentEnv(VALUES),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }),
    buildCliLaunchersImpl: (input) => {
      const binaries = fakeCliLaunchers(input);
      const darwin = binaries.find(({ target }) => target === 'darwin-arm64');
      const x64 = fakeCliLauncherBytes(darwin.target);
      x64.writeUInt32LE(0x01000007, 4); // CPU_TYPE_X86_64 in a valid Mach-O header
      writeFileSync(join(input.assetsRoot, darwin.file), x64);
    },
  }), { code: 'CLI_ARCHITECTURE_MISMATCH', message: /darwin-arm64/u });
  assert.deepEqual(readdirSync(out), []);
});

test('desktop update configuration validates URL scheme, channel and strips trailing slash', () => {
  assert.equal(desktopUpdateOf({}), null);
  assert.deepEqual(
    desktopUpdateOf({
      'common.desktop.feedUrl': 'https://update.corp.example/heluo-forge/',
      'common.desktop.channel': 'canary',
    }),
    { feedUrl: 'https://update.corp.example/heluo-forge', channel: 'canary' },
  );
  assert.throws(() => desktopUpdateOf({ 'common.desktop.feedUrl': 'http://update.corp.example/feed' }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(
    () => desktopUpdateOf({ 'common.desktop.feedUrl': 'http://update.corp.example/feed', 'plugin.iam.allowInsecureHttp': 'true' }),
    (e) => e.code === 'CONFIG_INVALID',
  );
  assert.throws(() => desktopUpdateOf({ 'common.desktop.feedUrl': ['https://', 'corp-user', '@update.corp.example/feed'].join('') }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => desktopUpdateOf({ 'common.desktop.feedUrl': 'https://update.corp.example/feed?x=1' }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => desktopUpdateOf({ 'common.desktop.feedUrl': 'https://update.corp.example/feed', 'common.desktop.channel': '../bad' }), (e) => e.code === 'CONFIG_INVALID');
});

test('sign-in 平台名默认缺省，值受长度与控制字符约束，并作为发布配置键被接受', () => {
  assert.equal(desktopPresentationOf({}), null);
  assert.equal(desktopPresentationOf({ 'common.desktop.iamDisplayName': '   ' }), null);
  assert.deepEqual(desktopPresentationOf({ 'common.desktop.iamDisplayName': ' 集团统一认证 ' }), { iamDisplayName: '集团统一认证' });
  assert.throws(() => desktopPresentationOf({ 'common.desktop.iamDisplayName': '一'.repeat(41) }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => desktopPresentationOf({ 'common.desktop.iamDisplayName': 'a\u0007b' }), (e) => e.code === 'CONFIG_INVALID');
  assert.equal(RELEASE_DOCUMENT_KEYS.includes('common.desktop.iamDisplayName'), true);
});

test('平台名写进员工包的统一配置文件，并且不改动 IAM 插件配置', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'),
    env: documentEnv({ ...VALUES, 'common.desktop.iamDisplayName': '集团统一认证' }),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  // The shell reads the desktop section of the one file; it is in the package's sums.
  assert.deepEqual(enterpriseConfigOf(result.output).config.desktop, { presentation: { iamDisplayName: '集团统一认证' } });
  assert.ok(readFileSync(join(result.output, 'SHA256SUMS'), 'utf8').includes(`  ${ENTERPRISE_CONFIG_FILE}`));
  assert.deepEqual(readDesktopPresentation(result.output), { iamDisplayName: '集团统一认证' });
  // The IAM patch layer is not the carrier: no IAM setting for the shell was given, none is in the file.
  assert.equal(existsSync(join(result.output, 'desktop-iam.json')), false);
  assert.deepEqual(readDesktopIamPolicy(result.output), { allowedHttpOrigin: null });
  // 没给登录会话的键，壳读到的是缺省：不保留会话，也没有受信打开登记。
  assert.deepEqual(readTrustedOpenPolicy(result.output), { sessionReuse: false, trustedOpen: null });
  assert.equal(result.configKeys.includes('desktopIam'), false);
  // 没给网络区域键的包不带安装段，安装器因此不做网络判定。
  assert.deepEqual(enterpriseConfigOf(result.output).install, {});
  assert.equal(result.configKeys.includes('networkZones'), false);
});

test('壳内登录会话的保留与受信打开登记写进员工包的统一配置文件，壳读回的是同一份登记', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'),
    env: documentEnv({
      ...VALUES,
      'common.desktop.iam.sessionReuse': 'true',
      'common.desktop.iam.trustedOpenOrigins': '@heluo/forge-docs=https://docs.corp.example, @heluo/forge-docs=http://docs-intranet.corp.example:8080',
      'common.desktop.iam.trustedOpenCallbacks': '@heluo/forge-docs=http://127.0.0.1:53682/callback',
    }),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  // The two lists become the plugin's own entry; the identity platform's origin is not here to write.
  assert.deepEqual(enterpriseConfigOf(result.output).config.desktop, {
    iam: {
      sessionReuse: true,
      trustedOpenOrigins: { '@heluo/forge-docs': ['https://docs.corp.example', 'http://docs-intranet.corp.example:8080'] },
      trustedOpenCallbacks: { '@heluo/forge-docs': ['http://127.0.0.1:53682/callback'] },
    },
  });
  // The shell reads back what the administrator wrote, and the file is in the package's sums.
  assert.deepEqual(readTrustedOpenPolicy(result.output), {
    sessionReuse: true,
    trustedOpen: {
      '@heluo/forge-docs': { origins: ['https://docs.corp.example', 'http://docs-intranet.corp.example:8080'], callbacks: ['http://127.0.0.1:53682/callback'] },
    },
  });
  assert.deepEqual(readDesktopIamPolicy(result.output), { allowedHttpOrigin: null });
  assert.ok(readFileSync(join(result.output, 'SHA256SUMS'), 'utf8').includes(`  ${ENTERPRISE_CONFIG_FILE}`));
  assert.equal(result.configKeys.includes('desktopIam'), true);
  // A list beside a switch that is not on is refused before anything is built.
  const refusal = refusalOf(() => readReleaseConfiguration({
    env: documentEnv({ ...VALUES, 'common.desktop.iam.trustedOpenOrigins': '@heluo/forge-docs=https://docs.corp.example' }),
  }));
  assert.equal(refusal.code, 'CONFIG_INVALID');
  assert.match(refusal.message, /need common\.desktop\.iam\.sessionReuse=true/u);
});

test('网络区域规则：两个入口同时给出才生效，只接受 origin，写进员工包后能被安装器核对使用', (t) => {
  const dev = 'http://devops.corp.example/';
  const office = 'http://devopsbg.corp.example';
  // What goes into the install section: one origin per zone.
  const rules = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  assert.equal(networkZonesOf({}), null);
  assert.equal(networkZonesOf({ 'common.networkZones.dev': '  ', 'common.networkZones.office': '' }), null);
  assert.deepEqual(networkZonesOf({ 'common.networkZones.dev': dev, 'common.networkZones.office': office }), rules);
  // 只给一个入口时区域永远判不出来，按配置错误拒绝而不是出一个判不定的包。
  // 内嵌凭据的地址用拼接构造：扫描器会把 `scheme://user:pass@host` 字面量当凭据。
  const withCredentials = ['http://', ['svc-user', 'svc-pass'].join(':'), '@devopsbg.corp.example'].join('');
  for (const env of [
    { 'common.networkZones.dev': dev },
    { 'common.networkZones.office': office },
    { 'common.networkZones.dev': dev, 'common.networkZones.office': 'http://devopsbg.corp.example/dop' },
    { 'common.networkZones.dev': dev, 'common.networkZones.office': 'ftp://devopsbg.corp.example' },
    { 'common.networkZones.dev': dev, 'common.networkZones.office': withCredentials },
    { 'common.networkZones.dev': dev, 'common.networkZones.office': 'http://devopsbg.corp.example?x=1' },
    { 'common.networkZones.dev': dev, 'common.networkZones.office': 'http://devops.corp.example' },
    { 'common.networkZones.dev': 'devops.corp.example', 'common.networkZones.office': office },
  ]) {
    assert.throws(() => networkZonesOf(env), (e) => e.code === 'CONFIG_INVALID', JSON.stringify(env));
  }
  for (const key of Object.values(NETWORK_ZONE_PATHS)) assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), true, key);

  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'),
    env: documentEnv({ ...VALUES, 'common.networkZones.dev': dev, 'common.networkZones.office': office }),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  // The two origins go into the install section of the unified configuration file as they are.
  assert.equal(existsSync(join(result.output, 'network-zones.json')), false);
  assert.deepEqual(enterpriseConfigOf(result.output).install, {
    networkZones: { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' },
  });
  assert.ok(readFileSync(join(result.output, 'SHA256SUMS'), 'utf8').includes(`  ${ENTERPRISE_CONFIG_FILE}`));
  assert.equal(result.configKeys.at(-1), 'networkZones');
  // 制包写出的文件与安装器的读取规则一致：摘要核对通过，两个入口原样可得。
  assert.deepEqual(readNetworkZoneRules(result.output), { entries: { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' } });
});

test('桌面更新与登录页名称也能从配置文件出包，两个入口写出同一份统一配置文件', async (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const desktop = {
    'common.desktop.feedUrl': 'https://update-5e2b.corp.example/feed/',
    'common.desktop.channel': 'canary',
    'common.desktop.iamDisplayName': '集团统一认证',
  };
  // 更新公钥在三个来源里都写成一行：出包时还原为标准 PEM，写出同一份文件，壳拿到的都是能验签的 PEM。
  const signing = generateKeyPairSync('ed25519');
  const pem = signing.publicKey.export({ type: 'spki', format: 'pem' });
  const onLine = pem.replace(/[\r\n]+/gu, '');
  const builds = {
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  };
  const fromFile = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'file'),
    configPath: writeEnvFile(t, { ...VALUES, ...desktop, 'common.desktop.publicKey': onLine }), ...builds,
  });
  const fromEnvironment = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'env'), env: documentEnv({ ...VALUES, ...desktop, 'common.desktop.publicKey': onLine }), ...builds,
  });
  const fromDocument = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'document'),
    configJson: writeDocument(t, documentOf({ ...VALUES, ...desktop, 'common.build.publicLicense': 'UNLICENSED', 'common.desktop.publicKey': onLine })), ...builds,
  });
  for (const result of [fromEnvironment, fromDocument]) {
    assert.equal(
      readFileSync(join(fromFile.output, ENTERPRISE_CONFIG_FILE), 'utf8'),
      readFileSync(join(result.output, ENTERPRISE_CONFIG_FILE), 'utf8'),
    );
  }
  // The shell's two sections sit under the desktop namespace, in the run-time shape each reader validates.
  assert.deepEqual(enterpriseConfigOf(fromFile.output).config.desktop, {
    update: { feedUrl: 'https://update-5e2b.corp.example/feed', channel: 'canary', publicKey: pem },
    presentation: { iamDisplayName: '集团统一认证' },
  });
  // 壳读取时去掉首尾空白，其余与文件里的一样。
  const update = await readUpdateConfig(fromFile.output);
  assert.deepEqual(update, {
    schema: 'heluo-desktop-update/1', feedUrl: 'https://update-5e2b.corp.example/feed', channel: 'canary', publicKey: pem.trim(),
  });
  const payload = Buffer.from('latest.yml');
  assert.equal(verify(null, payload, update.publicKey, sign(null, payload, signing.privateKey)), true);
  assert.deepEqual(readDesktopPresentation(fromFile.output), { iamDisplayName: '集团统一认证' });
  // The desktop keys are shell configuration: none of them reaches the plugin's key list.
  for (const result of [fromFile, fromEnvironment, fromDocument]) {
    assert.deepEqual(result.configKeys.filter((key) => key.startsWith('desktop')), ['desktopUpdate']);
    assert.equal(result.configKeys.some((key) => key.startsWith('iam.iamDisplayName')), false);
  }
});

test('the file source is refused like the environment when a desktop value is bad, before any build runs', (t) => {
  const { root, commit } = sourceRepo(t);
  const calls = [];
  const configPath = writeEnvFile(t, { ...VALUES, 'common.desktop.feedUrl': 'http://update.corp.example/feed/' });
  // The sidecar validators raise a coded error of their own, as they do for the environment source.
  assert.throws(
    () => buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(temp(t, 'forge-employee-out-'), 'package'), configPath,
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    }),
    (error) => error.code === 'CONFIG_INVALID' && /common\.desktop\.feedUrl must use https/u.test(error.message),
  );
  assert.equal(calls.length, 0, 'a bad desktop value must not cost a build');
  // Outside the employee build the same key has no landing place and is refused by name.
  const entries = parseEnvConfig(readFileSync(configPath, 'utf8'), { allowSecret: true });
  expectCode(() => buildConfig(entries), 'CONFIG_INVALID', /common\.desktop\.feedUrl is not written by this build step/);
});

test('网络区域入口也能从配置文件出包，两个入口写出同一份判定规则，坏取值在构建前被拒绝', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const zones = { 'common.networkZones.dev': 'http://devops-4c8e.corp.example/', 'common.networkZones.office': 'http://devopsbg-4c8e.corp.example' };
  const builds = {
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  };
  const fromFile = buildEmployeePackage({ repoRoot: root, tag: TAG, output: join(out, 'file'), configPath: writeEnvFile(t, { ...VALUES, ...zones }), ...builds });
  const fromEnvironment = buildEmployeePackage({ repoRoot: root, tag: TAG, output: join(out, 'env'), env: documentEnv({ ...VALUES, ...zones }), ...builds });
  assert.equal(
    readFileSync(join(fromFile.output, ENTERPRISE_CONFIG_FILE), 'utf8'),
    readFileSync(join(fromEnvironment.output, ENTERPRISE_CONFIG_FILE), 'utf8'),
  );
  assert.deepEqual(enterpriseConfigOf(fromFile.output).install, {
    networkZones: { dev: 'http://devops-4c8e.corp.example', office: 'http://devopsbg-4c8e.corp.example' },
  });
  // The entries are installer input: none of them reaches the plugin's key list.
  for (const result of [fromFile, fromEnvironment]) {
    assert.deepEqual(result.configKeys.filter((key) => key.startsWith('network')), ['networkZones']);
    assert.deepEqual(readNetworkZoneRules(result.output), { entries: { dev: 'http://devops-4c8e.corp.example', office: 'http://devopsbg-4c8e.corp.example' } });
  }
  // One entry alone can never decide a zone: refused by name, before any build runs.
  const calls = [];
  const half = writeEnvFile(t, { ...VALUES, 'common.networkZones.dev': zones['common.networkZones.dev'] });
  assert.throws(
    () => buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(temp(t, 'forge-employee-out-'), 'package'), configPath: half,
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    }),
    (error) => error.code === 'CONFIG_INVALID' && /common\.networkZones\.dev needs common\.networkZones\.office/u.test(error.message),
  );
  assert.equal(calls.length, 0, 'a half-given rule must not cost a build');
  // Outside the employee build the same keys have no landing place and are refused by name.
  const entries = parseEnvConfig(readFileSync(writeEnvFile(t, { ...VALUES, ...zones }), 'utf8'), { allowSecret: true });
  expectCode(() => buildConfig(entries), 'CONFIG_INVALID', /common\.networkZones\.office is not written by this build step/);
});

test('retired plugin.nacos keys are rejected by the document parser and file parser', (t) => {
  assert.throws(() => releaseConfigFromJsonText(JSON.stringify({ plugin: { nacos: { serverUrl: 'http://nacos.corp.example' } } })), { code: 'CONFIG_UNKNOWN_KEY' });
  const file = writeEnvFile(t, { ...VALUES, 'plugin.nacos.serverUrl': 'http://nacos.corp.example' });
  expectCode(() => resolveEmployeeConfig({ configPath: file }), 'CONFIG_UNKNOWN_KEY');
});

test('内网 http 更新源要有桌面更新自己的显式开关，并把这一决定写进包内更新配置', () => {
  const intranet = { 'common.desktop.feedUrl': 'http://update.corp.example/feed/' };
  // 默认拒绝；IAM 的内网 HTTP 开关不适用于更新源（安装包与 IAM 凭据是两条链路，分别确认）。
  assert.throws(() => desktopUpdateOf({ ...intranet, 'plugin.iam.allowInsecureHttp': 'true' }), (e) => e.code === 'CONFIG_INVALID');
  // 只有字面量 true 才算开启：其余写法一律拒绝，不猜含义。
  for (const value of ['false', '1', 'yes', 'TRUE', '']) {
    assert.throws(
      () => desktopUpdateOf({ ...intranet, 'common.desktop.allowInsecureHttp': value }),
      (e) => e.code === 'CONFIG_INVALID',
      `switch=${JSON.stringify(value)}`,
    );
  }
  assert.deepEqual(desktopUpdateOf({ ...intranet, 'common.desktop.allowInsecureHttp': 'true' }), {
    feedUrl: 'http://update.corp.example/feed',
    channel: 'stable',
    allowInsecureHttp: true,
  });
  // https 源不受开关影响：开关不写进配置，也不会把 https 降级。
  assert.deepEqual(desktopUpdateOf({ 'common.desktop.feedUrl': 'https://update.corp.example/feed', 'common.desktop.allowInsecureHttp': 'true' }), {
    feedUrl: 'https://update.corp.example/feed',
    channel: 'stable',
  });
  // 开关只放行 http，不放行其他协议。
  assert.throws(
    () => desktopUpdateOf({ 'common.desktop.feedUrl': 'ftp://update.corp.example/feed', 'common.desktop.allowInsecureHttp': 'true' }),
    (e) => e.code === 'CONFIG_INVALID',
  );
  // 键在发布配置文档的键清单内：工作流才能经那一个 Secret 把它交给统一构建。
  assert.equal(RELEASE_DOCUMENT_KEYS.includes('common.desktop.allowInsecureHttp'), true);
  // 文档只在员工包作业落地：工作流不单独命名这个键，桌面作业复用该包。
  const workflow = readFileSync(join(TOOL_ROOT, '.github', 'workflows', 'release-bundle.yml'), 'utf8');
  assert.equal(workflow.includes('common.desktop.allowInsecureHttp'), false, 'the workflow names no configuration key: they travel in the document');
  // The document carries it in the desktop shell's section, at the field the shell reads.
  const document = JSON.stringify({ common: { desktop: { feedUrl: 'http://update.corp.example/feed/', allowInsecureHttp: 'true' } } });
  assert.deepEqual(releaseConfigFromJsonText(document), { 'common.desktop.feedUrl': intranet['common.desktop.feedUrl'], 'common.desktop.allowInsecureHttp': 'true' });
});

test('构建写出的更新配置能被壳原样读回：内网 http 源经开关放行，https 源照旧，没有开关时两侧都拒绝', async (t) => {
  const dir = temp(t, 'forge-desktop-update-config-');
  const cases = [
    [
      { 'common.desktop.feedUrl': 'http://update.corp.example/feed', 'common.desktop.allowInsecureHttp': 'true', 'common.desktop.channel': 'canary' },
      { schema: 'heluo-desktop-update/1', feedUrl: 'http://update.corp.example/feed', channel: 'canary' },
    ],
    [{ 'common.desktop.feedUrl': 'https://update.corp.example/feed' }, { schema: 'heluo-desktop-update/1', feedUrl: 'https://update.corp.example/feed', channel: 'stable' }],
  ];
  for (const [env, expected] of cases) {
    // What the build writes is the extractor's object itself, under the desktop namespace.
    writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop: { update: desktopUpdateOf(env) } } }));
    assert.deepEqual(await readUpdateConfig(dir), expected, JSON.stringify(env));
  }
  // 同一个内网地址没有开关：构建拒绝在先；即便这样一份配置落到包里，壳也拒绝，不会一侧放行一侧拒绝。
  assert.throws(() => desktopUpdateOf({ 'common.desktop.feedUrl': 'http://update.corp.example/feed' }), (e) => e.code === 'CONFIG_INVALID');
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop: { update: { feedUrl: 'http://update.corp.example/feed' } } } }));
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');
  // A file of another shape is refused the same way: the shell never reads a half-broken file.
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), '{"schema":"other/1","config":{}}');
  await assert.rejects(() => readUpdateConfig(dir), (e) => e.code === 'UPDATE_CONFIG_INVALID');
});

/* ── 伴随包（Teamflow）────────────────────────────────────────────────────
 * 伴随包在制包机取得并放进交付目录，而不是进仓库：`--companions-from` 读现成
 * tgz，`--companions-npm-registry` 经注入的 pack 命令取得。两种来源都要复核
 * 归档里的 name/version，并把清单与 tgz 一起纳入 SHA256SUMS。
 */

const TEAMFLOW = 'dsh-plugin-teamflow';
const TEAMFLOW_VERSION = '0.3.5';

function companionBytes({ name = TEAMFLOW, version = TEAMFLOW_VERSION } = {}) {
  return writeBundleTarball([{
    path: 'package.json',
    body: JSON.stringify({ name, version, license: 'Apache-2.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }),
  }]);
}

/** `fakePublicBuilder` plus the `heluo.companions` the engineering tarball carries. */
function builderWithCompanions({ commit, calls = [], companions = [] }) {
  const build = fakePublicBuilder({ commit, calls });
  return (input) => {
    const built = build(input);
    if (input.entry !== ENGINEERING) return built;
    const bytes = writeBundleTarball([
      {
        path: 'package.json',
        body: `${JSON.stringify({
          name: ENGINEERING,
          version: built.version,
          license: 'Apache-2.0',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
          ...(companions.length === 0 ? {} : { heluo: { companions } }),
        }, null, 2)}\n`,
      },
      { path: 'cordis.patch.yml', body: 'plugins:\n  - id: fixture\n' },
    ]);
    writeFileSync(built.tarball, bytes);
    const tarballName = basename(built.tarball);
    writeFileSync(join(input.output, 'bundle-manifest.json'), `${JSON.stringify({
      entry: { name: ENGINEERING, version: built.version },
      tarball: { name: tarballName, sha256: sha256Of(bytes), bytes: bytes.length },
    }, null, 2)}\n`);
    writeFileSync(built.manifest, `${JSON.stringify({
      tag: input.tag,
      commit,
      entry: { name: ENGINEERING, version: built.version },
      artifact: { name: tarballName, sha256: sha256Of(bytes), bytes: bytes.length },
    }, null, 2)}\n`);
    return { ...built, sha256: sha256Of(bytes) };
  };
}

function sha256SumsOf(output) {
  const sums = new Map();
  for (const line of readFileSync(join(output, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/u.exec(line);
    assert.ok(match, `unexpected SHA256SUMS line: ${line}`);
    sums.set(match[2], match[1]);
  }
  return sums;
}

test('--companions-from 把伴随清单与 tgz 一起打进交付目录，并纳入 SHA256SUMS 与员工清单', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-companions-');
  const from = temp(t, 'forge-companions-from-');
  const bytes = companionBytes();
  const tarballName = companionTarballName({ name: TEAMFLOW, version: TEAMFLOW_VERSION });
  writeFileSync(join(from, tarballName), bytes);
  const output = join(out, 'heluo-forge-employee-1.2.3-assets');

  const result = buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output,
    env: documentEnv(VALUES), buildConfig: listing('forge-engineering-bundle'),
    companionsFrom: from,
    buildPublicReleaseImpl: builderWithCompanions({ commit, companions: [{ name: TEAMFLOW, version: TEAMFLOW_VERSION, required: true }] }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  });

  assert.deepEqual(result.companions, [{
    name: TEAMFLOW,
    version: TEAMFLOW_VERSION,
    required: true,
    sha256: sha256Of(bytes),
    bytes: bytes.length,
  }]);
  assert.equal(result.companionsSkipped, undefined);

  // The delivered manifest pins the bytes the installer verifies.
  const manifest = parseCompanionManifest(readFileSync(join(output, 'engineering-plugin', COMPANION_MANIFEST_FILE), 'utf8'));
  assert.deepEqual(manifest, {
    formatVersion: 1,
    companions: [{
      name: TEAMFLOW,
      version: TEAMFLOW_VERSION,
      required: true,
      tarball: { name: tarballName, sha256: sha256Of(bytes), bytes: bytes.length },
    }],
  });
  const delivered = readFileSync(join(output, 'engineering-plugin', COMPANION_DIRECTORY, tarballName));
  assert.deepEqual(delivered, bytes);

  // Both new files are covered, and nothing is left outside the sums.
  const sums = sha256SumsOf(output);
  assert.equal(sums.get(`engineering-plugin/${COMPANION_MANIFEST_FILE}`), sha256Of(readFileSync(join(output, 'engineering-plugin', COMPANION_MANIFEST_FILE))));
  assert.equal(sums.get(`engineering-plugin/${COMPANION_DIRECTORY}/${tarballName}`), sha256Of(bytes));
  assert.equal(sums.has('SHA256SUMS'), false);
  assert.deepEqual(
    filesUnder(output).filter((file) => file.startsWith(`engineering-plugin/${COMPANION_DIRECTORY}/`)),
    [`engineering-plugin/${COMPANION_DIRECTORY}/${tarballName}`],
  );

  const employeeManifest = JSON.parse(readFileSync(join(output, EMPLOYEE_MANIFEST_FILE), 'utf8'));
  assert.deepEqual(employeeManifest.companions, result.companions);
  assert.equal(employeeManifest.packages.some((entry) => entry.name === ENGINEERING), true);
});

test('声明了 required 伴随包却没有来源时制包失败，且不留下半成品', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-companions-missing-');
  const output = join(out, 'heluo-forge-employee-1.2.3-assets');
  expectCode(() => buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output,
    env: documentEnv(VALUES), buildConfig: listing('forge-engineering-bundle'),
    buildPublicReleaseImpl: builderWithCompanions({ commit, companions: [{ name: TEAMFLOW, version: TEAMFLOW_VERSION, required: true }] }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  }), 'COMPANION_SOURCE_MISSING', /dsh-plugin-teamflow@0\.3\.5/u);
  assert.equal(existsSync(output), false);
  assert.equal(existsSync(`${output}.zip`), false);
});

test('可选伴随包没有来源时制包继续，产物不含伴随包', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-companions-optional-');
  const output = join(out, 'heluo-forge-employee-1.2.3-assets');
  const result = buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output,
    env: documentEnv(VALUES), buildConfig: listing('forge-engineering-bundle'),
    buildPublicReleaseImpl: builderWithCompanions({ commit, companions: [{ name: TEAMFLOW, version: TEAMFLOW_VERSION }] }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  });
  assert.deepEqual(result.companions, []);
  assert.equal(result.companionsSkipped, true);
  assert.equal(existsSync(join(output, 'engineering-plugin', COMPANION_MANIFEST_FILE)), false);
  assert.equal(existsSync(join(output, 'engineering-plugin', COMPANION_DIRECTORY)), false);
  assert.equal(sha256SumsOf(output).has(`engineering-plugin/${COMPANION_MANIFEST_FILE}`), false);
});

test('伴随 tgz 的包名或版本与声明不符时拒绝打包', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-companions-mismatch-');
  const from = temp(t, 'forge-companions-mismatch-from-');
  const output = join(out, 'heluo-forge-employee-1.2.3-assets');
  const tarballName = companionTarballName({ name: TEAMFLOW, version: TEAMFLOW_VERSION });
  writeFileSync(join(from, tarballName), companionBytes({ version: '0.3.4' }));
  expectCode(() => buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output,
    env: documentEnv(VALUES), buildConfig: listing('forge-engineering-bundle'),
    companionsFrom: from,
    buildPublicReleaseImpl: builderWithCompanions({ commit, companions: [{ name: TEAMFLOW, version: TEAMFLOW_VERSION }] }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  }), 'COMPANION_MISMATCH', /contains dsh-plugin-teamflow@0\.3\.4, not dsh-plugin-teamflow@0\.3\.5/u);
  assert.equal(existsSync(output), false);
});

test('--companions-npm-registry 只经注入的 pack 命令取包，命令形如 npm pack name@version --registry --pack-destination', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-companions-registry-');
  const output = join(out, 'heluo-forge-employee-1.2.3-assets');
  const calls = [];
  const result = buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output,
    configPath: writeEnvFile(t, VALUES), buildConfig: listing('forge-engineering-bundle'),
    license: 'Apache-2.0',
    companionsNpmRegistry: 'https://npm.corp.example/repository/npm',
    buildPublicReleaseImpl: builderWithCompanions({ commit, companions: [{ name: TEAMFLOW, version: TEAMFLOW_VERSION, required: true }] }),
    buildCliLaunchersImpl: fakeCliLaunchers,
    packCompanionImpl: (declaration, { registry, destination }) => {
      calls.push({ declaration, registry, destination });
      writeFileSync(join(destination, companionTarballName(declaration)), companionBytes(declaration));
    },
  });

  assert.deepEqual(calls.map(({ declaration, registry }) => ({ declaration, registry })), [{
    declaration: { name: TEAMFLOW, version: TEAMFLOW_VERSION, required: true },
    registry: 'https://npm.corp.example/repository/npm',
  }]);
  assert.match(calls[0].destination, /companions-pack$/u);
  assert.deepEqual(result.companions.map(({ name, version, required }) => ({ name, version, required })), [
    { name: TEAMFLOW, version: TEAMFLOW_VERSION, required: true },
  ]);
  assert.equal(existsSync(join(output, 'engineering-plugin', COMPANION_DIRECTORY, companionTarballName({ name: TEAMFLOW, version: TEAMFLOW_VERSION }))), true);
});

test('伴随包来源参数互斥，也没有自己的开关：研发套件是否随包由配置的扩展列表决定', () => {
  const base = ['--tag', TAG, '--output', 'out', '--config', 'enterprise.env'];
  // The suite had a flag of its own; with one list deciding, the flag is an unknown argument.
  expectCode(() => parseArguments([...base, '--with-engineering']), 'BAD_ARGUMENT', /unknown argument --with-engineering/u);
  expectCode(() => parseArguments([...base, '--with-desktop-extensions']), 'BAD_ARGUMENT', /unknown argument --with-desktop-extensions/u);
  // The two sources exclude each other; whether the suite ships is judged with the configuration.
  expectCode(() => parseArguments([...base, '--companions-from', 'dir', '--companions-npm-registry', 'https://npm.corp.example']), 'BAD_ARGUMENT', /at most one of/u);
  expectCode(() => parseArguments([...base, '--companions-npm-registry', 'ftp://npm.corp.example']), 'BAD_ARGUMENT', /http\(s\) URL/u);
  assert.equal(parseArguments([...base, '--companions-from', 'dir']).companionsFrom, 'dir');
  assert.equal(parseArguments([...base, '--companions-npm-registry', 'https://npm.corp.example']).companionsNpmRegistry, 'https://npm.corp.example');
});

test('发布配置文档是第三个入口：同一份配置经文档、KEY=VALUE 文件与环境出包，写出同一个包', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-document-');
  copyExtensionSources(root);
  // Every section the document carries, at once: IAM, the desktop shell and the network zones. The
  // extension list is the repository's, in its build configuration, and is the same for the three
  // sources; a document and a file of keys carry none of it.
  const configuration = {
    ...VALUES,
    'common.desktop.feedUrl': 'https://update-5e2b.corp.example/feed/',
    'common.desktop.channel': 'canary',
    'common.desktop.iamDisplayName': '集团统一认证',
    'common.networkZones.dev': 'http://devops-4c8e.corp.example/',
    'common.networkZones.office': 'http://devopsbg-4c8e.corp.example',
  };
  const calls = [];
  const builds = { buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers };
  // Both document entries (`--config-json` and `--config-from-env`) carry the license under their
  // own key; the `KEY=VALUE` file alone takes it as an option.
  const sources = {
    document: { configJson: writeDocument(t, documentOf({ ...configuration, 'common.build.publicLicense': 'Apache-2.0' })) },
    file: { configPath: writeEnvFile(t, configuration), license: 'Apache-2.0' },
    environment: { env: documentEnv(configuration) },
  };
  const buildConfig = listing('forge-plugin-experts', 'forge-plugin-skills-manager');
  Object.assign(buildConfig, selectionOf({ [desktopExtensionZonesPath('forge-plugin-experts')]: 'office' }));
  const built = {};
  for (const [name, source] of Object.entries(sources)) {
    built[name] = buildEmployeePackage({ repoRoot: root, tag: TAG, output: join(out, name), buildConfig, ...builds, ...source });
    assert.equal(inspectEmployeePackage(built[name].output).ok, true, name);
  }
  assert.deepEqual(calls.map((call) => call.license), ['Apache-2.0', 'Apache-2.0', 'Apache-2.0']);
  // One file carries every non-secret value: from the document it is the same file, byte for byte.
  // The zone rules are in it, under `install`; the extension plan is in the manifest's rows, as
  // the desktop jobs read them.
  const fileOf = (result) => readFileSync(join(result.output, ENTERPRISE_CONFIG_FILE), 'utf8');
  assert.deepEqual(enterpriseConfigOf(built.document.output).install, {
    networkZones: { dev: 'http://devops-4c8e.corp.example', office: 'http://devopsbg-4c8e.corp.example' },
  });
  const planOf = (result) => result.packages.map(({ role, networkZones }) => ({ role, networkZones }));
  assert.deepEqual(planOf(built.document), [{ role: 'enterprise', networkZones: undefined }, { role: 'experts', networkZones: ['office'] }, { role: 'skills-manager', networkZones: undefined }]);
  assert.equal(fileOf(built.document), fileOf(built.file));
  assert.equal(fileOf(built.document), fileOf(built.environment));
  // The secret travels sealed, so its file is never twice the same bytes: what it holds is.
  const secrets = (result) => readSecretsDelivery(result.output).entries
    .map(({ plugin, namespace, ref, file, bytes }) => [plugin, namespace, ref, file, bytes.toString('utf8')]);
  assert.deepEqual(secrets(built.document), [[
    '@heluo/forge-core-iam', 'iam', VALUES['plugin.iam.clientSecretRef'], 'iam-client-secret.txt', VALUES['plugin.iam.secrets.clientSecret'],
  ]]);
  for (const name of ['file', 'environment']) {
    assert.deepEqual(secrets(built.document), secrets(built[name]), name);
    assert.deepEqual(built.document.configKeys, built[name].configKeys, name);
    assert.deepEqual(planOf(built.document), planOf(built[name]), name);
  }
});

test('统一构建自身的输入也只来自文档：许可与伴随包源由文档的键给出，研发套件由仓库构建配置的列表给出；再以选项给出即拒绝', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-document-inputs-');
  // The values as every source carries them; the document is written from them, by section.
  const base = Object.fromEntries(Object.entries(VALUES).filter(([key]) => RELEASE_DOCUMENT_KEYS.includes(key)));
  const stated = { ...base, 'common.build.publicLicense': 'Apache-2.0' };
  // The suite is a role of the extension list, like every other plugin besides the enterprise base:
  // the build configuration lists it, and the document gives the companion registry it needs.
  const listed = { ...stated, 'common.build.companionNpmRegistry': 'https://npm.corp.example/repository/npm' };
  const suite = { name: TEAMFLOW, version: TEAMFLOW_VERSION, required: true };
  const build = (name, values, extra = {}, buildConfig = BASE_ONLY) => {
    const calls = [];
    const result = buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(out, name), configJson: writeDocument(t, documentOf(values)), buildConfig,
      buildPublicReleaseImpl: builderWithCompanions({ commit, calls, companions: [suite] }),
      buildCliLaunchersImpl: fakeCliLaunchers, ...extra,
    });
    return { result, calls };
  };
  // The license is a decision the document has to state: there is no default. The refusal names
  // the key where the administrator wrote it, in the document's own section.
  expectCode(() => build('no-license', base), 'CONFIG_INVALID', /^common\.build\.publicLicense is not set/u);
  const plain = build('plain', stated);
  assert.deepEqual(plain.calls.map((call) => call.license), ['Apache-2.0'], 'the builder is asked for the stated license');
  assert.deepEqual(plain.result.packages.map(({ role }) => role), ['enterprise'], 'the engineering suite ships only when the build configuration lists it');
  assert.deepEqual(plain.result.companions, []);
  // A registry in the document serves the suite alone: with the suite not listed it is not used,
  // the package carries no companions, and the key is named among those left out.
  const unused = build('registry-unlisted', listed);
  assert.deepEqual(unused.result.packages.map(({ role }) => role), ['enterprise']);
  assert.deepEqual(unused.result.companions, []);
  assert.deepEqual(readReleaseConfiguration({
    configJson: writeDocument(t, documentOf(listed)), buildConfig: BASE_ONLY,
  }).undelivered, ['common.build.companionNpmRegistry']);
  // The suite, and with it the companions, come from the build configuration and a key of the document together.
  const packed = [];
  const engineering = build('engineering', listed, {
    packCompanionImpl: (declaration, { registry, destination }) => {
      packed.push({ declaration, registry });
      writeFileSync(join(destination, companionTarballName(declaration)), companionBytes(declaration));
    },
  }, listing('forge-engineering-bundle'));
  assert.deepEqual(engineering.calls.map((call) => [call.license, call.entry ?? ENTRY]), [['Apache-2.0', ENTRY], ['Apache-2.0', ENGINEERING]]);
  assert.deepEqual(engineering.result.packages.map(({ role }) => role), ['enterprise', 'engineering']);
  assert.deepEqual(packed.map(({ declaration: { name, version, required }, registry }) => ({ name, version, required, registry })), [
    { ...suite, registry: 'https://npm.corp.example/repository/npm' },
  ]);
  assert.deepEqual(engineering.result.companions.map(({ name, required }) => ({ name, required })), [{ name: TEAMFLOW, required: true }]);
  // Stated wrongly, each is refused by name before anything is built; the parser's own words,
  // which quote the value, are not the message. A document is refused in the terms it is written.
  for (const [document, code, pattern] of [
    [documentOf({ ...listed, 'common.build.companionNpmRegistry': 'ftp://npm-7f3a.corp.example' }), 'CONFIG_INVALID', /^common\.build\.companionNpmRegistry must be an http\(s\) URL$/u],
    // The suite's old switch is not a key any more: a document that still carries it stops here, by name.
    [{ ...documentOf(listed), HELUO_WITH_ENGINEERING: 'true' }, 'CONFIG_UNKNOWN_KEY', /^unknown configuration key in the release configuration: HELUO_WITH_ENGINEERING is not one of the two parts of the document, common and plugin \(refusing to guess where it belongs\)$/u],
    // The extension list is not a key of the document any more: one that still carries it stops here, told where it is read now.
    [{ ...documentOf(listed), common: { ...documentOf(listed).common, build: { ...documentOf(listed).common.build, desktopExtensions: 'engineering' } } },
      'CONFIG_INVALID', /^common\.build\.desktopExtensions cannot come from the release configuration: .*deploy\/build\.json/u],
    // The document is grouped by plugin: the flat document that came before it is refused as a whole.
    [stated, 'CONFIG_UNKNOWN_KEY', /^unknown configuration key in the release configuration: plugin\.iam\.authMode is not one of the two parts of the document, common and plugin \(refusing to guess where it belongs\)$/u],
  ]) {
    const calls = [];
    assert.throws(() => buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(out, 'refused'), configJson: writeDocument(t, document), buildConfig: listing('forge-engineering-bundle'),
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    }), (error) => error.code === code && pattern.test(error.message), pattern.source);
    assert.deepEqual(calls, []);
  }
  assert.deepEqual(readdirSync(out).sort(), ['engineering', 'engineering.zip', 'plain', 'plain.zip', 'registry-unlisted', 'registry-unlisted.zip'], 'a refused build leaves nothing behind');

  // The document is the whole configuration: whether passed by `--config-json` or by
  // `--config-from-env`, the same decisions given as options beside it would be a second opinion.
  const document = writeDocument(t, documentOf(stated));
  const envStated = envOf(JSON.stringify(documentOf(stated)));
  const beside = (source, extra) => () => buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'beside'), ...source,
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers, ...extra,
  });
  for (const source of [{ configJson: document }, { env: envStated }]) {
    for (const extra of [{ license: 'MIT' }, { companionsNpmRegistry: 'https://npm.corp.example' }]) {
      expectCode(beside(source, extra), 'BAD_ARGUMENT', /do not pass them as options beside --config-json or --config-from-env/u);
    }
  }
  assert.equal(existsSync(join(out, 'beside')), false);

  // `--config-from-env` reads the same document and applies the same `common.build.*` inputs and
  // refusals as `--config-json`: missing license, invalid companion registry with the suite
  // listed, and passing the license and companion registry through to the builders.
  for (const [values, code, pattern] of [
    [base, 'CONFIG_INVALID', /^common\.build\.publicLicense is not set/u],
    [{ ...listed, 'common.build.companionNpmRegistry': 'ftp://npm-7f3a.corp.example' }, 'CONFIG_INVALID', /^common\.build\.companionNpmRegistry must be an http\(s\) URL$/u],
  ]) {
    const calls = [];
    assert.throws(() => buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(out, 'refused-env'), env: envOf(JSON.stringify(documentOf(values))), buildConfig: listing('forge-engineering-bundle'),
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    }), (error) => error.code === code && pattern.test(error.message), pattern.source);
    assert.deepEqual(calls, []);
  }
  const envCalls = [];
  const envPacked = [];
  const envEngineering = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'env-engineering'),
    env: envOf(JSON.stringify(documentOf(listed))), buildConfig: listing('forge-engineering-bundle'),
    buildPublicReleaseImpl: builderWithCompanions({ commit, calls: envCalls, companions: [suite] }),
    buildCliLaunchersImpl: fakeCliLaunchers,
    packCompanionImpl: (declaration, { registry, destination }) => {
      envPacked.push({ declaration, registry });
      writeFileSync(join(destination, companionTarballName(declaration)), companionBytes(declaration));
    },
  });
  assert.deepEqual(envCalls.map((call) => [call.license, call.entry ?? ENTRY]), [['Apache-2.0', ENTRY], ['Apache-2.0', ENGINEERING]]);
  assert.deepEqual(envPacked.map(({ declaration: { name, version, required }, registry }) => ({ name, version, required, registry })), [
    { ...suite, registry: 'https://npm.corp.example/repository/npm' },
  ]);
  assert.deepEqual(envEngineering.companions, engineering.result.companions);
  // A directory of companion tarballs is a handover path, not a value: it stays, and it needs
  // the suite in the build configuration's list.
  const from = temp(t, 'forge-companions-from-');
  writeFileSync(join(from, companionTarballName(suite)), companionBytes());
  assert.deepEqual(build('handed-over', stated, { companionsFrom: from }, listing('forge-engineering-bundle')).result.companions.map(({ name }) => name), [TEAMFLOW]);
  expectCode(() => build('handed-without-suite', stated, { companionsFrom: from }), 'BAD_ARGUMENT',
    /--companions-from and --companions-npm-registry require the engineering suite \(deploy\/build\.json: build\.desktopExtensions must list forge-engineering-bundle\)/u);
});

test('文档与 KEY=VALUE 文件一样只在对打包者私有时才读取；坏取值按它在文档里的路径拒绝，不回显取值，也不触发构建', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-document-private-');
  const file = writeDocument(t, documentOf({ ...VALUES, 'common.build.publicLicense': 'UNLICENSED' }));
  chmodSync(file, 0o644);
  expectCode(() => judgeReleaseConfiguration({ configJson: file, buildConfig: BASE_ONLY }), 'CONFIG_PERMISSIONS', /chmod 600/u);
  chmodSync(file, 0o600);
  judgeReleaseConfiguration({ configJson: file, buildConfig: BASE_ONLY });
  // A directory, or nothing at all, where the file should be is refused the same way as for --config.
  const directory = temp(t, 'forge-employee-document-directory-');
  expectCode(() => judgeReleaseConfiguration({ configJson: directory, buildConfig: BASE_ONLY }), 'CONFIG_INVALID', /must be a regular file/u);
  expectCode(() => judgeReleaseConfiguration({ configJson: join(out, 'absent.json'), buildConfig: BASE_ONLY }), 'CONFIG_UNREADABLE', /cannot read configuration file/u);

  const calls = [];
  // A value of the document is one line: the parser refuses a line break by the key's path.
  const clientId = 'client-5b2e\n8d7f';
  assert.throws(() => buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'refused'),
    configJson: writeDocument(t, documentOf({ ...VALUES, 'common.build.publicLicense': 'UNLICENSED', 'plugin.iam.clientId': clientId })),
    buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
  }), (error) => {
    assert.equal(error.code, 'CONFIG_INVALID');
    assert.match(error.message, /plugin\.iam\.clientId must be a single line/u);
    // The refusal names the key at its path in the document: neither the bad value nor any other value of the document is repeated.
    const said = `${error.message} ${JSON.stringify(error.details ?? null)}`;
    for (const value of [...clientId.split('\n'), ...FREE_FORM]) assert.equal(said.includes(value), false);
    return true;
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(readdirSync(out), []);
});

test('暂存文件构建读完即删：带 --remove-config-json 时读完就删，文档被拒时同样已删；不带时原样保留', (t) => {
  // 带标志：文档读完、判定之前文件就不在了，磁盘上不留整份配置。
  let file = writeDocument(t, documentOf({ ...VALUES, 'common.build.publicLicense': 'UNLICENSED' }));
  judgeReleaseConfiguration({ configJson: file, removeConfigJson: true, buildConfig: BASE_ONLY });
  assert.equal(existsSync(file), false);
  // 文档被拒：文件同样已删，被拒的文档不留在磁盘上。
  file = writeDocument(t, documentOf({ ...VALUES, 'common.build.publicLicense': 'UNLICENSED', 'plugin.iam.clientId': 'client-5b2e\n8d7f' }));
  assert.throws(() => judgeReleaseConfiguration({ configJson: file, removeConfigJson: true, buildConfig: BASE_ONLY }),
    (error) => error.code === 'CONFIG_INVALID' && /plugin\.iam\.clientId must be a single line/u.test(error.message));
  assert.equal(existsSync(file), false);
  // 读不到就不删：没有东西被读过，文件本来也不在那里。
  const absent = join(temp(t, 'forge-employee-document-absent-'), 'absent.json');
  expectCode(() => judgeReleaseConfiguration({ configJson: absent, removeConfigJson: true, buildConfig: BASE_ONLY }), 'CONFIG_UNREADABLE', /cannot read configuration file/u);
  // 不带标志：本地演练自带的文档是打包者自己的文件，原样保留。
  file = writeDocument(t, documentOf({ ...VALUES, 'common.build.publicLicense': 'UNLICENSED' }));
  judgeReleaseConfiguration({ configJson: file, buildConfig: BASE_ONLY });
  assert.equal(existsSync(file), true);
  // 标志只跟 --config-json 一起给：别的来源没有暂存文件可删。
  const parsed = parseArguments(['--tag', TAG, '--output', 'out', '--config-json', 'release-config.json', '--remove-config-json']);
  assert.equal(parsed.removeConfigJson, true);
  assert.equal(parseArguments(['--tag', TAG, '--output', 'out', '--config-json', 'release-config.json']).removeConfigJson, false);
  expectCode(() => parseArguments(['--tag', TAG, '--output', 'out', '--config-from-env', '--remove-config-json']), 'BAD_ARGUMENT', /--remove-config-json goes with --config-json/u);
  // 整个构建跑完：文件不在了，包照常产出。
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-document-removed-');
  const staged = writeDocument(t, documentOf({ ...VALUES, 'common.build.publicLicense': 'UNLICENSED' }));
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'), configJson: staged, removeConfigJson: true,
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  assert.equal(existsSync(staged), false);
  assert.ok(existsSync(result.archive), 'the package is still built');
  // A broken build configuration of the checkout does not prevent the staged document from being removed once read.
  const broken = temp(t, 'forge-employee-document-broken-build-');
  mkdirSync(join(broken, 'deploy'), { recursive: true });
  writeFileSync(join(broken, 'deploy', 'build.json'), '{"build":');
  const brokenStaged = writeDocument(t, documentOf({ ...VALUES, 'common.build.publicLicense': 'UNLICENSED' }));
  assert.throws(() => buildEmployeePackage({
    repoRoot: broken, tag: TAG, output: join(out, 'broken'), configJson: brokenStaged, removeConfigJson: true,
  }), (error) => error.code === 'CONFIG_INVALID' && /^deploy\/build\.json is not valid JSON$/u.test(error.message));
  assert.equal(existsSync(brokenStaged), false);
});

test('随包交付 EGM：解析上游并记录 commit/version/SHA-256，同 commit 产物字节一致，校验失败阻断构建', (t) => {
  const { root, commit } = sourceRepo(t);
  copyExtensionSources(root);
  const out = temp(t, 'forge-employee-egm-');
  const egmCommit = 'c'.repeat(40);
  const validArchive = writeSyntheticEgmArchive(t, { commit: egmCommit, version: '0.2.0', includeTestLeak: true });
  setSyntheticEgmLock(root, validArchive);

  const buildWithEgm = (name, egmOptions) => buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output: join(out, name),
    env: documentEnv(VALUES), buildConfig: listing('forge-plugin-egm'),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }),
    buildCliLaunchersImpl: fakeCliLaunchers,
    ...egmOptions,
  });

  const first = buildWithEgm('first', { egmUpstreamImpl: stageSyntheticEgmArchive(validArchive) });
  const second = buildWithEgm('second', { egmUpstreamImpl: stageSyntheticEgmArchive(validArchive) });

  const egmRow = first.packages.find((pkg) => pkg.role === 'egm');
  assert.ok(egmRow);
  assert.equal(egmRow.name, '@heluo/forge-plugin-egm');
  assert.deepEqual(egmRow.upstream, {
    repository: 'google/elephant-goldfish-model',
    ref: 'main',
    commit: egmCommit,
    version: '0.2.0',
    archiveSha256: validArchive.sha256,
    license: 'Apache-2.0',
  });

  const secondRow = second.packages.find((pkg) => pkg.role === 'egm');
  assert.equal(egmRow.sha256, secondRow.sha256, 'same upstream commit produces byte-identical extension tarball');
  assert.equal(
    Buffer.compare(readFileSync(join(first.output, egmRow.file)), readFileSync(join(second.output, secondRow.file))),
    0,
  );

  const tarballEntries = readBundleEntries(join(first.output, egmRow.file), { withContent: true });
  const paths = new Set(tarballEntries.map((entry) => entry.path));
  assert.ok(paths.has('upstream/source.json'));
  assert.ok(paths.has('upstream/skills/egm/SKILL.md'));
  assert.ok(paths.has('upstream/agents/zoom_out.md'));
  assert.ok(paths.has('upstream/resources/execution_instructions.md'));
  assert.ok(paths.has('upstream/docs/codex.md'));
  assert.ok(paths.has('upstream/LICENSE'));
  assert.ok(paths.has('upstream/plugin.json'));
  assert.equal([...paths].some((path) => path.includes('unit.test.mjs') || path.includes('tests/')), false);

  const releaseManifest = releaseManifestOf(first, { bodySha256: 'e'.repeat(64) });
  const manifestPkg = releaseManifest.packages.find((pkg) => pkg.name === '@heluo/forge-plugin-egm');
  assert.deepEqual(manifestPkg.upstream, egmRow.upstream);
  assert.equal(releaseManifest.privateBuild, undefined);
  assert.equal(inspectEmployeePackage(first.output).ok, true);

  // Broken upstream link fails closed and leaves no output behind.
  const brokenArchive = writeSyntheticEgmArchive(t, { commit: 'd'.repeat(40), brokenLink: true });
  setSyntheticEgmLock(root, brokenArchive);
  assert.throws(
    () => buildWithEgm('broken', { egmUpstreamImpl: stageSyntheticEgmArchive(brokenArchive) }),
    (error) => error.code === 'EGM_UPSTREAM_FAILED' && /missing relative target/u.test(error.message),
  );
  assert.equal(existsSync(join(out, 'broken')), false);
});

test('pluginMarket dev and office indexes are optional per-network lists with the matching native index arrays, refused by path before any build', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-plugin-market-');
  const build = (name, configuration) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name),
    env: documentEnv({ ...VALUES, ...configuration }),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const zones = { 'common.networkZones.dev': 'http://devops.corp.example', 'common.networkZones.office': 'http://devopsbg.corp.example' };
  const devIndexes = ['https://market-dev.corp.example/index.json', ['git+ssh://', 'git', '@git-dev.corp.example/team/index.git'].join('')];
  const officeIndexes = ['https://market-office.corp.example/index.json'];
  const devPath = 'common.pluginMarket.dev.indexes';
  const officePath = 'common.pluginMarket.office.indexes';
  const built = build('market', {
    ...zones,
    [devPath]: devIndexes.join(', '),
    [officePath]: officeIndexes.join(', '),
  });
  assert.deepEqual(enterpriseConfigOf(built.output).config.pluginMarket, { dev: { indexes: devIndexes }, office: { indexes: officeIndexes } });
  assert.equal(built.configKeys.includes('pluginMarket'), true);
  const onlyOffice = build('office-market', { ...zones, [officePath]: officeIndexes.join(', ') });
  assert.deepEqual(enterpriseConfigOf(onlyOffice.output).config.pluginMarket, { office: { indexes: officeIndexes } });
  const absent = build('no-market', zones);
  assert.equal(enterpriseConfigOf(absent.output).config.pluginMarket, undefined);
  assert.equal(absent.configKeys.includes('pluginMarket'), false);
  for (const path of [devPath, officePath]) {
    for (const value of [
      'ftp://market.corp.example/index.json',
      'https://market.corp.example/index.json, https://market.corp.example/index.json',
      'https://market.corp.example/index.json, git+ssh://git.corp.example/team/index.git',
    ]) {
      assert.throws(() => build('bad-market', { ...zones, [path]: value }),
        (error) => error.code === 'CONFIG_INVALID' && error.message.includes(path), path);
    }
  }
  assert.throws(() => build('market-without-zones', { [devPath]: devIndexes.join(', ') }),
    (error) => error.code === 'CONFIG_INVALID' && error.message.includes('common.networkZones.dev'));
  assert.equal(existsSync(join(out, 'bad-market')), false, 'the bad value stops before any output is made');
  assert.equal(existsSync(join(out, 'market-without-zones')), false, 'the missing network zone stops before any output is made');
});
