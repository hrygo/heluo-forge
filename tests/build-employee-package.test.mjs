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
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';

import { readEmbeddedClientSecret, readNetworkZoneRules, readSecretsDelivery, SECRETS_DELIVERY_FILE, SECRETS_DIRECTORY } from '../scripts/init-enterprise-plugin.mjs';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { COMPANION_DIRECTORY, COMPANION_MANIFEST_FILE, companionTarballName, parseCompanionManifest } from '../scripts/lib/companion-manifest.mjs';
import { ENTERPRISE_CONFIG_FILE, ENTERPRISE_CONFIG_SCHEMA, parseEnterpriseConfig } from '../scripts/lib/enterprise-config-file.mjs';

import {
  addDesktopExtensions,
  buildCoremailEmployeePackage,
  buildEmployeePackage,
  EMPLOYEE_MANIFEST_FILE,
  employeeVersionOf,
  readDesktopExtensionsConfig,
  parseArguments,
  resolveEmployeeConfig,
  xiaoyuanDeclarationProblems,
} from '../scripts/build-employee-package.mjs';
import { releaseManifestOf } from '../scripts/lib/release-manifest.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { buildConfig, GITEE_ENV_MAP, IAM_ENV_MAP, parseEnvConfig, PrivateBundleError, resolveBundleConfig, SECRET_ENV_KEYS } from '../scripts/lib/private-bundle.mjs';
import {
  DECLARED_RELEASE_KEYS,
  desktopPresentationConfigFromEnv,
  desktopUpdateConfigFromEnv,
  GITEE_DECLARATIONS as GITEE_PRIVATE_CONFIG,
  IAM_DECLARATIONS as IAM_PRIVATE_CONFIG,
  isReleaseSecret,
  networkZonesConfigFromEnv,
  NETWORK_ZONE_CONFIG_KEYS,
  RELEASE_CONFIG_KEYS,
} from '../scripts/lib/release-config.mjs';

import { NACOS_ENV_MAP } from '../scripts/lib/nacos-release.mjs';
import { readZipEntries } from '../scripts/lib/zip-archive.mjs';
import { buildDelivery } from '../scripts/release-delivery.mjs';
import { buildPrivateTarball } from '../scripts/lib/private-bundle.mjs';
import { fakeCliLauncherBytes, fakeCliLaunchers, fakePublicBuilder, FREE_FORM, publicTarball, sha256Of, sourceRepo, temp, TOOL_ROOT, VALUES } from './support/employee-package-fixture.mjs';
import { readUpdateConfig } from '../services/forge-desktop/src/updater.mjs';
import { inspectEmployeePackage, readDesktopIamPolicy, readDesktopPresentation } from '../services/forge-desktop/src/first-run.mjs';
import { ENTERPRISE_FIELDS } from '../packages/forge-plugin-xiaoyuan/src/config.mjs';

/** The unified configuration file of a built package, parsed. */
const enterpriseConfigOf = (output) => {
  const parsed = parseEnterpriseConfig(readFileSync(join(output, ENTERPRISE_CONFIG_FILE), 'utf8'));
  assert.equal(parsed.ok, true, `the package's ${ENTERPRISE_CONFIG_FILE} is not well-formed: ${parsed.reason ?? ''}`);
  return parsed.value;
};

/** Put a unified configuration file into a package copy and give it its line in `SHA256SUMS`. */
function setEnterpriseConfig(directory, file) {
  const text = typeof file === 'string' ? file : `${JSON.stringify(file, null, 2)}\n`;
  writeFileSync(join(directory, ENTERPRISE_CONFIG_FILE), text);
  const sums = join(directory, 'SHA256SUMS');
  const lines = readFileSync(sums, 'utf8').trimEnd().split('\n').filter((entry) => entry.slice(66) !== ENTERPRISE_CONFIG_FILE);
  lines.push(`${sha256Of(Buffer.from(text))}  ${ENTERPRISE_CONFIG_FILE}`);
  writeFileSync(sums, `${lines.join('\n')}\n`);
}

/**
 * Every IAM value of the fixture, the client secret included. Each is unlike anything a
 * manifest or a source file could hold for its own reasons, so "the value is absent" is a
 * real statement; the one scope left out is the standard `openid`, a word of the plugin's own source.
 */
const IAM_VALUES = [
  VALUES.HELUO_IAM_DISCOVERY_URL, VALUES.HELUO_IAM_REVOCATION_ENDPOINT, VALUES.HELUO_IAM_CLIENT_ID,
  ...VALUES.HELUO_IAM_SCOPES.split(' ').filter((scope) => scope !== 'openid'),
  VALUES.HELUO_IAM_MANAGED_MODELS_BASE_URL, VALUES.HELUO_IAM_DEFAULT_PROVIDER, VALUES.HELUO_IAM_CLIENT_SECRET_REF,
  VALUES.HELUO_IAM_CLIENT_SECRET,
];

/** The four files the unified configuration file replaces: a package never carries one again. */
const RETIRED_SIDECARS = ['desktop-update.json', 'desktop-iam.json', 'desktop-presentation.json', 'network-zones.json'];

// The plugin packages the desktop extensions and the Xiaoyuan plugin are built from.
function copyPluginSources(root) {
  mkdirSync(join(root, 'packages', 'forge-enterprise-bundle'), { recursive: true });
  cpSync(join(TOOL_ROOT, 'packages', 'forge-enterprise-bundle', 'package.json'),
    join(root, 'packages', 'forge-enterprise-bundle', 'package.json'));
  for (const slug of ['forge-plugin-skills-manager', 'forge-plugin-experts', 'forge-plugin-xiaoyuan']) {
    const source = join(TOOL_ROOT, 'packages', slug);
    const destination = join(root, 'packages', slug);
    const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    mkdirSync(destination, { recursive: true });
    for (const name of [...manifest.files, 'package.json']) {
      cpSync(join(source, name), join(destination, name), { recursive: true });
    }
  }
}

/** The nine Xiaoyuan keys as an administrator saves them: seven that are not secrets and two tokens. */
const XIAOYUAN = Object.freeze({
  HELUO_XIAOYUAN_DEV_API_BASE_URL: 'https://bind-dev.corp.example',
  HELUO_XIAOYUAN_DEV_BROKER_URL: 'pulsar://dev.corp.example:6650',
  HELUO_XIAOYUAN_DEV_PULSAR_NAMESPACE: 'dev-only',
  HELUO_XIAOYUAN_DEV_PULSAR_TOKEN: 'synthetic-dev-credential',
  HELUO_XIAOYUAN_OA_API_BASE_URL: 'https://bind-oa.corp.example/gateway/aim-yai',
  HELUO_XIAOYUAN_OA_BROKER_URL: 'pulsar+ssl://oa.corp.example:6651',
  HELUO_XIAOYUAN_OA_PULSAR_NAMESPACE: 'oa-only',
  HELUO_XIAOYUAN_OA_PULSAR_TOKEN: 'synthetic-oa-credential',
  HELUO_XIAOYUAN_BOT_NAME: '企业助手',
});
const XIAOYUAN_TOKENS = ['HELUO_XIAOYUAN_DEV_PULSAR_TOKEN', 'HELUO_XIAOYUAN_OA_PULSAR_TOKEN'];

test('optional desktop extensions are staged on demand and declare their network zones in the manifest', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-extensions-');
  copyPluginSources(root);
  const source = buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, 'employee'), env: VALUES,
    buildPublicReleaseImpl: fakePublicBuilder({ commit }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  });
  assert.deepEqual(source.packages.map(({ role }) => role), ['enterprise'], 'no Xiaoyuan plugin when no Xiaoyuan key is set');
  const sourceInspection = inspectEmployeePackage(source.output);
  assert.equal(sourceInspection.ok, true);
  assert.equal(enterpriseConfigOf(source.output).config.xiaoyuan, undefined);

  const extensionsOnly = join(out, 'extensions-only');
  cpSync(source.output, extensionsOnly, { recursive: true });
  addDesktopExtensions({
    root, content: extensionsOnly, staging: join(out, 'standard-extensions'),
    manifest: sourceInspection.manifest, withDesktopExtensions: true,
  });
  const standard = inspectEmployeePackage(extensionsOnly);
  assert.equal(standard.ok, true, standard.problems?.join('，'));
  assert.deepEqual(standard.manifest.packages.map(({ role }) => role), ['enterprise', 'skills-manager']);

  const toggledConfig = join(out, 'desktop-extensions-enabled.json');
  writeFileSync(toggledConfig, JSON.stringify({
    schema: 'heluo-desktop-extensions/1',
    extensions: [
      { role: 'skills-manager', package: '@heluo/forge-plugin-skills-manager', enabled: true },
      { role: 'experts', package: '@heluo/forge-plugin-experts', enabled: true },
    ],
  }));
  const toggled = join(out, 'extensions-toggled');
  cpSync(source.output, toggled, { recursive: true });
  addDesktopExtensions({
    root, content: toggled, staging: join(out, 'toggled-extensions'),
    manifest: sourceInspection.manifest, withDesktopExtensions: true, desktopExtensionsConfig: toggledConfig,
  });
  const toggledInspection = inspectEmployeePackage(toggled);
  assert.equal(toggledInspection.ok, true, toggledInspection.problems?.join('，'));
  assert.deepEqual(toggledInspection.manifest.packages.map(({ role }) => role), ['enterprise', 'skills-manager', 'experts']);

  const badConfig = join(out, 'desktop-extensions-bad.json');
  writeFileSync(badConfig, JSON.stringify({ schema: 'wrong/1', extensions: [] }));
  assert.throws(() => readDesktopExtensionsConfig(root, badConfig), { code: 'DESKTOP_CONFIG_INVALID' });

  // 适用区域声明（issue #776）：声明写入清单条目；声明了区域而包内没有判定规则时构建失败。
  for (const [label, zones] of [['office-string', 'office'], ['empty', []], ['unknown-value', ['lab']], ['duplicate', ['dev', 'dev']]]) {
    const badZones = join(out, `desktop-extensions-bad-zones-${label}.json`);
    writeFileSync(badZones, JSON.stringify({
      schema: 'heluo-desktop-extensions/1',
      extensions: [{ role: 'experts', package: '@heluo/forge-plugin-experts', enabled: true, networkZones: zones }],
    }));
    assert.throws(() => readDesktopExtensionsConfig(root, badZones), { code: 'DESKTOP_CONFIG_INVALID' }, label);
  }

  const zonedConfig = join(out, 'desktop-extensions-zoned.json');
  writeFileSync(zonedConfig, JSON.stringify({
    schema: 'heluo-desktop-extensions/1',
    extensions: [
      { role: 'skills-manager', package: '@heluo/forge-plugin-skills-manager', enabled: true },
      { role: 'experts', package: '@heluo/forge-plugin-experts', enabled: true, networkZones: ['office'] },
    ],
  }));
  const noRules = join(out, 'extensions-zoned-no-rules');
  cpSync(source.output, noRules, { recursive: true });
  assert.throws(() => addDesktopExtensions({
    root, content: noRules, staging: join(out, 'zoned-staging-no-rules'),
    manifest: sourceInspection.manifest, withDesktopExtensions: true, desktopExtensionsConfig: zonedConfig,
  }), { code: 'DESKTOP_CONFIG_INVALID' }, '声明了区域而包内没有判定规则时构建失败');

  const zoned = join(out, 'extensions-zoned');
  cpSync(source.output, zoned, { recursive: true });
  // The rules travel in the unified configuration file; the copy the build made carries none.
  setEnterpriseConfig(zoned, {
    ...JSON.parse(readFileSync(join(zoned, ENTERPRISE_CONFIG_FILE), 'utf8')),
    install: { networkZones: { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' } },
  });
  addDesktopExtensions({
    root, content: zoned, staging: join(out, 'zoned-staging'),
    manifest: sourceInspection.manifest, withDesktopExtensions: true, desktopExtensionsConfig: zonedConfig,
  });
  const zonedInspection = inspectEmployeePackage(zoned);
  assert.equal(zonedInspection.ok, true, zonedInspection.problems?.join('，'));
  assert.deepEqual(zonedInspection.manifest.packages.find(({ role }) => role === 'experts')?.networkZones, ['office']);
  assert.equal(Object.hasOwn(zonedInspection.manifest.packages.find(({ role }) => role === 'skills-manager'), 'networkZones'), false, '未声明的条目不带区域字段');

  // Xiaoyuan is never one of the optional extensions: the employee package carries it or not.
  const withXiaoyuan = join(out, 'extensions-xiaoyuan');
  cpSync(source.output, withXiaoyuan, { recursive: true });
  addDesktopExtensions({
    root, content: withXiaoyuan, staging: join(out, 'xiaoyuan-staging'),
    manifest: sourceInspection.manifest, withDesktopExtensions: true,
  });
  assert.deepEqual(inspectEmployeePackage(withXiaoyuan).manifest.packages.map(({ role }) => role), ['enterprise', 'skills-manager']);
});

test('the employee package carries Xiaoyuan when it is configured: connection in the unified file, tokens in the secrets manifest, the row only on', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-xiaoyuan-');
  copyPluginSources(root);
  const build = (name, env) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name), env,
    buildPublicReleaseImpl: fakePublicBuilder({ commit }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  });

  // Any key set makes the seven keys that are not secrets required; a token alone counts as
  // set too. Both are refused before the first build runs, naming the keys, never a value.
  for (const [env, pattern] of [
    [{ HELUO_XIAOYUAN_BOT_NAME: '企业助手' }, /seven keys that are not secrets are required; not set: HELUO_XIAOYUAN_DEV_API_BASE_URL/u],
    // The bot name is one of the seven: the plugin refuses a configuration without a name,
    // so it has no default here. Which environment is in use is not a key at all; the
    // plugin takes it from the network zone.
    [{ ...XIAOYUAN, HELUO_XIAOYUAN_BOT_NAME: ' ' }, /seven keys that are not secrets are required; not set: HELUO_XIAOYUAN_BOT_NAME/u],
    [{ HELUO_XIAOYUAN_DEV_PULSAR_TOKEN: 'synthetic-dev-credential' }, /seven keys that are not secrets are required/u],
    [{ HELUO_XIAOYUAN_DEV_BROKER_URL: 'pulsar://dev.corp.example:6650' }, /seven keys that are not secrets are required/u],
    // Complete, but not something the plugin accepts.
    [{ ...XIAOYUAN, HELUO_XIAOYUAN_OA_BROKER_URL: 'https://oa.corp.example:6651' }, /invalid Xiaoyuan configuration: oa/u],
    // A blank value counts as not set; one that is merely too long is the plugin's to refuse.
    [{ ...XIAOYUAN, HELUO_XIAOYUAN_BOT_NAME: 'x'.repeat(257) }, /invalid Xiaoyuan configuration: botName/u],
  ]) {
    const calls = [];
    expectCode(() => buildEmployeePackage({
      repoRoot: root, tag: 'v1.2.3', output: join(out, 'refused'), env: { ...VALUES, ...env },
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    }), 'CONFIG_INVALID', pattern);
    assert.equal(calls.length, 0, 'refused before the first build');
  }

  // A value is written trimmed: what an administrator pastes with surrounding whitespace is the value itself.
  const built = build('employee', { ...VALUES, ...XIAOYUAN, HELUO_XIAOYUAN_BOT_NAME: ' 企业助手 ' });
  assert.deepEqual(built.packages.map(({ role }) => role), ['enterprise', 'xiaoyuan']);
  // What the plugin reads from the base object: both connections, the namespace under the
  // `aim` tenant, and the name. Which connection is in use is left to the network zone.
  assert.deepEqual(enterpriseConfigOf(built.output).config.xiaoyuan, {
    dev: {
      apiBaseUrl: XIAOYUAN.HELUO_XIAOYUAN_DEV_API_BASE_URL, brokerUrl: XIAOYUAN.HELUO_XIAOYUAN_DEV_BROKER_URL, pulsarNamespace: 'aim/dev-only',
    },
    oa: {
      apiBaseUrl: XIAOYUAN.HELUO_XIAOYUAN_OA_API_BASE_URL, brokerUrl: XIAOYUAN.HELUO_XIAOYUAN_OA_BROKER_URL, pulsarNamespace: 'aim/oa-only',
    },
    botName: '企业助手',
  });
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
    ['@heluo/forge-core-iam', 'iam', VALUES.HELUO_IAM_CLIENT_SECRET_REF, 'iam-client-secret.txt'],
    ['@heluo/forge-plugin-xiaoyuan', 'xiaoyuan', 'xiaoyuan_dev_pulsar_token', 'xiaoyuan-dev-pulsar-token.txt'],
    ['@heluo/forge-plugin-xiaoyuan', 'xiaoyuan', 'xiaoyuan_oa_pulsar_token', 'xiaoyuan-oa-pulsar-token.txt'],
  ]);
  assert.equal(delivery.entries[1].bytes.toString('utf8'), XIAOYUAN.HELUO_XIAOYUAN_DEV_PULSAR_TOKEN);
  assert.equal(delivery.entries[2].bytes.toString('utf8'), XIAOYUAN.HELUO_XIAOYUAN_OA_PULSAR_TOKEN);
  assert.equal(built.secretEmbedded, true);
  assert.deepEqual(built.deliveredSecrets, ['iam.clientSecret', 'xiaoyuan.dev.pulsarToken', 'xiaoyuan.oa.pulsarToken']);
  assert.equal(inspectEmployeePackage(built.output).ok, true);
  // Nothing outside `secrets/` holds a token: not the plugin, not the configuration file, not a list.
  const publicText = [ENTERPRISE_CONFIG_FILE, EMPLOYEE_MANIFEST_FILE, 'SHA256SUMS', plugin.file]
    .map((file) => readFileSync(join(built.output, file), 'utf8')).join('\n') + patch
    + JSON.stringify(releaseManifestOf(built, { bodySha256: 'a'.repeat(64) }));
  for (const key of XIAOYUAN_TOKENS) assert.equal(publicText.includes(XIAOYUAN[key]), false, key);
  assert.match(publicText, /企业助手/u, 'the bot name is configuration and is in the file');

  // Tokens the enterprise does not deliver: the connection is written and the plugin is
  // shipped just the same; the administrator provisions the two references.
  const { HELUO_XIAOYUAN_DEV_PULSAR_TOKEN: dev, HELUO_XIAOYUAN_OA_PULSAR_TOKEN: oa, ...connection } = XIAOYUAN;
  const provisioned = build('provisioned', { ...VALUES, ...connection, HELUO_XIAOYUAN_DEV_PULSAR_TOKEN: '', HELUO_XIAOYUAN_OA_PULSAR_TOKEN: '   ' });
  assert.deepEqual(provisioned.packages.map(({ role }) => role), ['enterprise', 'xiaoyuan']);
  assert.deepEqual(enterpriseConfigOf(provisioned.output).config.xiaoyuan, enterpriseConfigOf(built.output).config.xiaoyuan);
  assert.deepEqual(provisioned.deliveredSecrets, ['iam.clientSecret']);
  assert.deepEqual(readSecretsDelivery(provisioned.output).entries.map(({ ref }) => ref), [VALUES.HELUO_IAM_CLIENT_SECRET_REF]);
});

test('the Xiaoyuan keys are held to the plugin where they are read: a field its namespace does not accept, or a token reference no key delivers, is a problem of the declaration', () => {
  const entries = DECLARED_RELEASE_KEYS.filter(({ module }) => module === 'XIAOYUAN');
  assert.deepEqual(xiaoyuanDeclarationProblems(entries), []);
  const renamed = entries.map((entry) => (entry.key === 'HELUO_XIAOYUAN_BOT_NAME' ? { ...entry, field: 'robotName' } : entry));
  assert.deepEqual(xiaoyuanDeclarationProblems(renamed), [
    'HELUO_XIAOYUAN_BOT_NAME declares a field the Xiaoyuan configuration does not accept: robotName',
  ]);
  // No key delivers a token the plugin reads: whichever key is missing, the reference is named.
  const withoutOa = entries.filter(({ key }) => key !== 'HELUO_XIAOYUAN_OA_PULSAR_TOKEN');
  assert.deepEqual(xiaoyuanDeclarationProblems(withoutOa), ['no declared key delivers the Pulsar token read under xiaoyuan_oa_pulsar_token']);
  const otherReference = entries.map((entry) => (entry.key === 'HELUO_XIAOYUAN_DEV_PULSAR_TOKEN' ? { ...entry, ref: 'dev_token' } : entry));
  assert.deepEqual(xiaoyuanDeclarationProblems(otherReference), ['no declared key delivers the Pulsar token read under xiaoyuan_dev_pulsar_token']);
  // The plugin's own list is the other half: a token it reads under a reference no key names.
  assert.deepEqual(xiaoyuanDeclarationProblems(entries, ENTERPRISE_FIELDS, ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_uat_pulsar_token']),
    ['no declared key delivers the Pulsar token read under xiaoyuan_uat_pulsar_token']);
});

const TAG = 'v1.2.3';
const ENTRY = '@heluo/forge-enterprise-bundle';
const ENGINEERING = '@heluo/forge-engineering-bundle';

// Historical combined artifacts retain their own Nacos contract. They do not
// use the current employee build's environment allowlist.
function legacySkillsConfig(env = VALUES) {
  const text = Object.entries(env).filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${key === 'HELUO_NACOS_USERNAME' || key === 'HELUO_NACOS_PASSWORD' ? `"${value}"` : value}`).join('\n');
  return buildConfig(parseEnvConfig(text, { allowSecret: true }));
}

function expectCode(fn, code, pattern) {
  assert.throws(fn, (error) => {
    assert.equal(error instanceof PrivateBundleError || error?.name === 'EmployeePackageError', true, `expected a coded error, got ${error?.message}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern !== undefined) assert.match(error.message, pattern);
    return true;
  });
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
  assert.deepEqual(parseArguments([...base, '--config', 'e.env', '--previous-issuer', 'https://old', '--previous-issuer', 'https://older']).previousIssuers, [
    'https://old',
    'https://older',
  ]);
  expectCode(() => parseArguments(['--output', 'out']), 'BAD_ARGUMENT', /--tag is required/);
  expectCode(() => parseArguments(['--tag', TAG]), 'BAD_ARGUMENT', /--output is required/);
  expectCode(() => parseArguments(base), 'BAD_ARGUMENT', /exactly one of --config/);
  expectCode(() => parseArguments([...base, '--config', 'e.env', '--config-from-env']), 'BAD_ARGUMENT', /exactly one of --config/);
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
  const config = join(scratch, 'fixture.env');
  const keys = RELEASE_CONFIG_KEYS.filter((key) => Object.hasOwn(VALUES, key));
  writeFileSync(config, keys.map((key) => `${key}=${JSON.stringify(VALUES[key])}`).join('\n'), { mode: 0o600 });
  const args = [join(TOOL_ROOT, 'scripts', 'build-employee-package.mjs'),
    '--repo-root', root, '--tag', TAG, '--output', output, '--config', config,
    '--license', 'Apache-2.0', '--corp', '7', '--json'];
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

test('the configuration list is part of the maker schema, in both directions', () => {
  // A key the maker refuses could be mapped into the workflow but never injected.
  const known = new Set([...Object.keys(IAM_ENV_MAP), ...SECRET_ENV_KEYS]);
  assert.deepEqual(RELEASE_CONFIG_KEYS.filter((key) => !known.has(key)), []);
  assert.equal(new Set(RELEASE_CONFIG_KEYS).size, RELEASE_CONFIG_KEYS.length);
  // A key the maker reads but the workflow cannot map is a key the environment cannot
  // deliver. The file-only secret pointer is the one declared exception.
  assert.deepEqual(
    [...known].filter((key) => key !== 'HELUO_IAM_CLIENT_SECRET_FILE' && !RELEASE_CONFIG_KEYS.includes(key)),
    [],
  );
  // The Gitee keys are the maker's too, but no row in the employee package could carry them.
  assert.deepEqual(Object.keys(GITEE_ENV_MAP).filter((key) => isReleaseSecret(key)), []);
});

// One valid value for every IAM and Gitee key. Explicit-endpoint mode is the only form
// in which the issuer and the three endpoint keys are all legal, so it is the form that
// exercises the keys the environment could not carry before this change.
const EVERY_KEY = Object.freeze({
  ...Object.fromEntries(Object.entries(VALUES).filter(([key]) => key !== 'HELUO_IAM_DISCOVERY_URL' && !key.startsWith('HELUO_NACOS_'))),
  HELUO_IAM_ISSUER: 'https://idp-7f3a.corp.example',
  HELUO_IAM_AUTHORIZATION_ENDPOINT: 'https://idp-7f3a.corp.example/authorize-3c8d',
  HELUO_IAM_TOKEN_ENDPOINT: 'https://idp-7f3a.corp.example/token-3c8d',
  HELUO_IAM_JWKS_URI: 'https://idp-7f3a.corp.example/jwks-3c8d',
  HELUO_IAM_USERINFO_ENDPOINT: 'https://idp-7f3a.corp.example/userinfo-3c8d',
  HELUO_IAM_END_SESSION_ENDPOINT: 'https://idp-7f3a.corp.example/logout-3c8d',
  HELUO_IAM_PROFILE_FIELDS: 'workNo=work_no,name=pinyin',
  HELUO_IAM_REDIRECT_PATH: '/iam/callback',
  HELUO_IAM_POST_LOGOUT_REDIRECT_URI: 'https://dsh-7f3a.corp.example/logout-done',
  HELUO_IAM_GATEWAY_RESOURCE: 'heluo-forge-7f3a',
  HELUO_IAM_GATEWAY_CONSOLE_URL: 'https://gw-3e9b.corp.example/console',
  HELUO_IAM_DEFAULT_MODEL: 'model-3e9b',
  HELUO_IAM_MODEL_STREAM_IDLE_TIMEOUT_MS: '610000',
  HELUO_IAM_MODEL_STREAM_MAX_RETRIES: '2',
  HELUO_GITEE_HOST: 'gitee-7f3a.corp.example',
  HELUO_GITEE_CLI_PATH: 'gitee',
  HELUO_GITEE_TIMEOUT_MS: '15000',
  HELUO_GITEE_AUTH_ENV: 'GITEE_TOKEN,HELUO_GITEE_TOKEN',
  HELUO_GITEE_PERSISTENT_TOKEN: 'warn',
});
const DECLARED = { ...IAM_PRIVATE_CONFIG, ...GITEE_PRIVATE_CONFIG };

function writeEnvFile(t, values) {
  const root = temp(t, 'forge-employee-env-');
  const file = join(root, 'employee.env');
  writeFileSync(file, `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`, { mode: 0o600 });
  return file;
}

test('every configuration key reaches its field, from the environment and from a file alike', (t) => {
  // A declared key needs a sample in one of the two forms; adding a key means proving it lands.
  for (const key of [...RELEASE_CONFIG_KEYS, ...Object.keys(GITEE_ENV_MAP)]) {
    assert.equal(typeof (EVERY_KEY[key] ?? VALUES[key]), 'string', `${key} has no sample value`);
  }
  const explicit = resolveEmployeeConfig({ env: EVERY_KEY });
  const discovery = resolveEmployeeConfig({ env: VALUES });
  // The same lines in a mode-600 file give the same configuration.
  assert.deepEqual(resolveEmployeeConfig({ configPath: writeEnvFile(t, EVERY_KEY) }), explicit);

  for (const key of RELEASE_CONFIG_KEYS) {
    const entry = DECLARED[key];
    const sample = EVERY_KEY[key] ?? VALUES[key];
    const config = EVERY_KEY[key] === undefined ? discovery : explicit;
    if (entry.refField !== undefined) {
      // The client secret is carried beside the configuration, not inside it.
      assert.equal(config.secret.clientSecret, sample);
      continue;
    }
    const value = entry.field.split('.').reduce((holder, part) => holder?.[part], config.iam);
    assert.notEqual(value, undefined, `${key} did not reach ${entry.field}`);
    if (['text', 'url', 'host', 'path', 'enum'].includes(entry.kind)) assert.equal(value, sample, `${key} did not reach ${entry.field}`);
  }
  // Kinds that parse: the plugin receives the parsed form, not the raw text.
  assert.deepEqual(explicit.iam.scopes, ['openid', 'profile-4a6c']);
  assert.deepEqual(explicit.iam.profileFields, { workNo: 'work_no', name: 'pinyin' });
  assert.equal(explicit.iam.callbackPort, 17321);
  assert.equal(explicit.iam.allowInsecureHttp, true);
  assert.equal(explicit.iam.managedModels.baseURL, VALUES.HELUO_IAM_MANAGED_MODELS_BASE_URL);
  assert.equal(Object.hasOwn(explicit.iam, 'clientSecret'), false);

  // The Gitee keys reach their fields through the standalone maker, which reads a file.
  const standalone = resolveBundleConfig({ configPath: writeEnvFile(t, EVERY_KEY), allowSecret: true });
  for (const key of Object.keys(GITEE_ENV_MAP)) {
    const value = GITEE_PRIVATE_CONFIG[key].field.split('.').reduce((holder, part) => holder?.[part], standalone.gitee);
    assert.notEqual(value, undefined, `${key} did not reach ${GITEE_PRIVATE_CONFIG[key].field}`);
  }
  assert.deepEqual(standalone.gitee, {
    host: 'gitee-7f3a.corp.example', cliPath: 'gitee', timeoutMs: 15000, authEnv: ['GITEE_TOKEN', 'HELUO_GITEE_TOKEN'], persistentToken: 'warn',
  });
});

test('the employee package build does not read the Gitee keys from either source', (t) => {
  // The engineering suite ships configuration-neutral and the base has no Gitee row: a
  // Gitee value has nowhere to land here, and from a file it used to fail late, after packing.
  const withGitee = { ...VALUES, HELUO_GITEE_HOST: 'not a host at all', HELUO_GITEE_TIMEOUT_MS: '1' };
  const fromFile = resolveEmployeeConfig({ configPath: writeEnvFile(t, withGitee) });
  assert.deepEqual(fromFile.gitee, {});
  assert.deepEqual(fromFile, resolveEmployeeConfig({ env: withGitee }));
});

test('a bad value is refused by name, before anything is built', () => {
  const refused = [
    ['HELUO_IAM_AUTH_MODE', 'sso-5b2e', /HELUO_IAM_AUTH_MODE must be public or confidential/],
    // The issuer comes from the Discovery document.
    ['HELUO_IAM_ISSUER', 'https://issuer-7f3a.corp.example', /HELUO_IAM_ISSUER must not be set together with HELUO_IAM_DISCOVERY_URL/],
    ['HELUO_IAM_AUTHORIZATION_ENDPOINT', 'ftp://idp-7f3a.corp.example/authorize', /HELUO_IAM_AUTHORIZATION_ENDPOINT must be an https URL/],
    ['HELUO_IAM_TOKEN_ENDPOINT', 'https://idp-7f3a.corp.example/token?x=1', /HELUO_IAM_TOKEN_ENDPOINT must be an https URL/],
    ['HELUO_IAM_JWKS_URI', 'not-a-url', /HELUO_IAM_JWKS_URI must be an https URL/],
    ['HELUO_IAM_USERINFO_ENDPOINT', 'not-a-url', /HELUO_IAM_USERINFO_ENDPOINT must be an https URL/],
    ['HELUO_IAM_END_SESSION_ENDPOINT', 'not-a-url', /HELUO_IAM_END_SESSION_ENDPOINT must be an https URL/],
    ['HELUO_IAM_PROFILE_FIELDS', 'dept=department', /HELUO_IAM_PROFILE_FIELDS key dept must be workNo, name or email/],
    ['HELUO_IAM_REDIRECT_PATH', 'iam/callback', /HELUO_IAM_REDIRECT_PATH must start with \//],
    ['HELUO_IAM_POST_LOGOUT_REDIRECT_URI', 'not-a-url', /postLogoutRedirectUri/],
    ['HELUO_IAM_GATEWAY_CONSOLE_URL', 'not-a-url', /HELUO_IAM_GATEWAY_CONSOLE_URL must be an https URL/],
    ['HELUO_IAM_MODEL_STREAM_IDLE_TIMEOUT_MS', 'soon', /HELUO_IAM_MODEL_STREAM_IDLE_TIMEOUT_MS must be a non-negative integer/],
    ['HELUO_IAM_MODEL_STREAM_MAX_RETRIES', '-1', /HELUO_IAM_MODEL_STREAM_MAX_RETRIES must be a non-negative integer/],
    ['HELUO_IAM_DISCOVERY_URL', 'ftp://idp-7f3a.corp.example', /HELUO_IAM_DISCOVERY_URL must be an https URL/],
    ['HELUO_IAM_REVOCATION_ENDPOINT', 'https://idp-7f3a.corp.example/revoke?token=bad-9c1d', /HELUO_IAM_REVOCATION_ENDPOINT must be an https URL/],
    ['HELUO_IAM_CLIENT_ID', 'client-$(whoami)-5b2e', /HELUO_IAM_CLIENT_ID/],
    ['HELUO_IAM_SCOPES', 'profile-4a6c', /HELUO_IAM_SCOPES must include openid/],
    ['HELUO_IAM_CALLBACK_PORT', '80', /HELUO_IAM_CALLBACK_PORT must be 0/],
    ['HELUO_IAM_CALLBACK_ADDRESS', 'cb-addr-7f3a.corp.example', /HELUO_IAM_CALLBACK_ADDRESS must be auto/],
    ['HELUO_IAM_MANAGED_MODELS_BASE_URL', 'gw-3e9b.corp.example/v1', /HELUO_IAM_MANAGED_MODELS_BASE_URL must be an https URL/],
    ['HELUO_IAM_DEFAULT_PROVIDER', 'bad provider-6f1d!', /HELUO_IAM_DEFAULT_PROVIDER must be an exact route ID/],
    ['HELUO_IAM_ALLOW_INSECURE_HTTP', 'yes-4d7a', /HELUO_IAM_ALLOW_INSECURE_HTTP must be true or false/],
    ['HELUO_IAM_CLIENT_AUTH_METHOD', 'none', /requires HELUO_IAM_CLIENT_AUTH_METHOD=/],
    ['HELUO_IAM_CLIENT_SECRET_REF', 'Bad_Ref-4d7a', /clientSecretRef/],
    // A line break would turn the rest of a secret into a second entry.
    ['HELUO_IAM_CLIENT_SECRET', 'line-one-9e2f\nline-two-7b4c', /expected KEY=VALUE/],
  ];
  // Gitee values are refused by the plugin's own validator, under the key's name, on the
  // maker path that reads them.
  for (const [key, value] of [
    ['HELUO_GITEE_HOST', 'https://gitee-7f3a.corp.example'], ['HELUO_GITEE_CLI_PATH', 'gitee.cmd'], ['HELUO_GITEE_TIMEOUT_MS', '999'],
    ['HELUO_GITEE_AUTH_ENV', '1TOKEN'], ['HELUO_GITEE_PERSISTENT_TOKEN', 'ignore'],
  ]) {
    expectCode(() => buildConfig(parseEnvConfig(`${key}=${value}`)), 'CONFIG_INVALID', new RegExp(`${key} is rejected by the Gitee plugin`));
  }
  for (const [key, value, pattern] of refused) {
    const env = { ...VALUES, [key]: value };
    expectCode(() => resolveEmployeeConfig({ env }), 'CONFIG_INVALID', pattern);
    // Refused by name: neither the value nor its first line is repeated.
    assert.throws(() => resolveEmployeeConfig({ env }), (error) => !error.message.includes(value) && !error.message.includes(value.split('\n')[0]));
  }
  // A client secret only belongs to confidential authentication.
  expectCode(() => resolveEmployeeConfig({ env: { ...VALUES, HELUO_IAM_AUTH_MODE: 'public' } }), 'CONFIG_INVALID', /HELUO_IAM_CLIENT_SECRET\(_FILE\)/);
  // Without the insecure opt-in an HTTP gateway is refused.
  expectCode(
    () => resolveEmployeeConfig({ env: { ...VALUES, HELUO_IAM_ALLOW_INSECURE_HTTP: 'false', HELUO_IAM_MANAGED_MODELS_BASE_URL: 'http://gw-3e9b.corp.example/v1' } }),
    'CONFIG_INVALID',
    /HELUO_IAM_MANAGED_MODELS_BASE_URL must be an https URL/,
  );
  // Nothing mapped, nothing to build with.
  expectCode(() => resolveEmployeeConfig({ env: { PATH: '/usr/bin' } }), 'CONFIG_EMPTY');
  // A blank value means the key is not set: it is neither an error nor a configuration.
  const blank = resolveEmployeeConfig({ env: { ...VALUES, HELUO_IAM_GATEWAY_RESOURCE: '   ', HELUO_IAM_DEFAULT_MODEL: '' } });
  assert.equal(blank.iam.gatewayResource, undefined);
  assert.equal(blank.iam.defaultModel, undefined);
});

test('the authentication mode is stated, never defaulted', (t) => {
  // A missing mode used to build a public-auth employee package without a word.
  const {
    HELUO_IAM_AUTH_MODE: _mode, HELUO_IAM_CLIENT_AUTH_METHOD: _method, HELUO_IAM_CLIENT_SECRET_REF: _ref, HELUO_IAM_CLIENT_SECRET: _secret,
    ...withoutMode
  } = VALUES;
  for (const source of [{ env: withoutMode }, { configPath: writeEnvFile(t, withoutMode) }]) {
    expectCode(() => resolveEmployeeConfig(source), 'CONFIG_INVALID', /HELUO_IAM_AUTH_MODE is required: public or confidential/);
  }
  // Stating public keeps the patch as it was: no authMode line, which is the plugin's own default.
  const stated = resolveEmployeeConfig({ env: { ...withoutMode, HELUO_IAM_AUTH_MODE: 'public' } });
  assert.equal(Object.hasOwn(stated.iam, 'authMode'), false);
  // An unset secret arrives empty from the workflow: that is a missing key, not a value.
  expectCode(() => resolveEmployeeConfig({ env: { ...VALUES, HELUO_IAM_AUTH_MODE: '' } }), 'CONFIG_INVALID', /HELUO_IAM_AUTH_MODE is required/);
  // Requiredness is the declaration's, not a special case for one key.
  const { HELUO_IAM_CLIENT_ID: _clientId, ...withoutClientId } = VALUES;
  assert.equal(IAM_PRIVATE_CONFIG.HELUO_IAM_CLIENT_ID.required, true);
  expectCode(() => resolveEmployeeConfig({ env: withoutClientId }), 'CONFIG_INVALID', /HELUO_IAM_CLIENT_ID is required/);
});

test('an issuer alone cannot complete a login; the explicit endpoints make it one', () => {
  const { HELUO_IAM_DISCOVERY_URL: _discovery, ...withoutDiscovery } = VALUES;
  expectCode(() => resolveEmployeeConfig({ env: withoutDiscovery }), 'CONFIG_INVALID', /HELUO_IAM_ISSUER is required when HELUO_IAM_DISCOVERY_URL is not set/);
  // Issuer without the endpoints is incomplete.
  expectCode(() => resolveEmployeeConfig({ env: { ...withoutDiscovery, HELUO_IAM_ISSUER: 'https://idp-7f3a.corp.example' } }), 'CONFIG_INVALID', /IAM login is incomplete/);
  // The keys the explicit-endpoint mode requires are ordinary mapped keys now: the
  // environment used to carry only the issuer, so CI could build Discovery mode alone.
  const explicit = resolveEmployeeConfig({
    env: {
      ...withoutDiscovery,
      HELUO_IAM_ISSUER: 'https://idp-7f3a.corp.example',
      HELUO_IAM_AUTHORIZATION_ENDPOINT: 'https://idp-7f3a.corp.example/authorize',
      HELUO_IAM_TOKEN_ENDPOINT: 'https://idp-7f3a.corp.example/token',
      HELUO_IAM_JWKS_URI: 'https://idp-7f3a.corp.example/jwks',
    },
  });
  assert.equal(explicit.iam.issuer, 'https://idp-7f3a.corp.example');
  assert.equal(explicit.iam.tokenEndpoint, 'https://idp-7f3a.corp.example/token');
});

test('a key no declaration knows is refused from the environment, as it always was from a file', (t) => {
  for (const key of ['HELUO_IAM_DISCOVERY_UR', 'HELUO_GITEE_HOSTNAME', 'HELUO_DESKTOP_UPDATE_URLS', 'HELUO_NOTHING']) {
    expectCode(() => resolveEmployeeConfig({ env: { ...VALUES, [key]: 'x' } }), 'CONFIG_UNKNOWN_KEY', new RegExp(`unknown configuration key in the environment: ${key}`));
    assert.equal(isReleaseSecret(key), false);
  }
  // A runtime variable is not a release key: the FORGE_ prefix belongs to the terminal.
  assert.equal(resolveEmployeeConfig({ env: { ...VALUES, HELUO_FORGE_STORE_DIRECTORY: '/unused' } }).iam.clientId, VALUES.HELUO_IAM_CLIENT_ID);
  // The file parser has always refused the same key.
  const file = writeEnvFile(t, { ...VALUES, HELUO_NOTHING: 'x' });
  assert.throws(() => resolveEmployeeConfig({ configPath: file }), (error) => error.code === 'CONFIG_UNKNOWN_KEY' && /HELUO_NOTHING/u.test(error.message));
});

test('historical combined bundle parsing preserves Nacos credential whitespace and literal quotes and refuses multiline input', () => {
  for (const key of ['HELUO_NACOS_USERNAME', 'HELUO_NACOS_PASSWORD']) {
    const field = key === 'HELUO_NACOS_USERNAME' ? 'username' : 'password';
    for (const value of ['  synthetic value  ', '"synthetic-value"', "'synthetic-value'", 'synthetic"value']) {
      assert.equal(legacySkillsConfig({ ...VALUES, [key]: value }).nacos[field], value);
    }
    expectCode(() => legacySkillsConfig({ ...VALUES, [key]: 'line-one\nline-two' }), 'CONFIG_INVALID');
  }
});

test('historical combined delivery embeds Nacos input and refuses every missing required field', t => {
  const root = temp(t, 'forge-employee-nacos-');
  const bytes = publicTarball(ENTRY, { skills: true });
  const publicPath = join(root, 'public.tgz');
  writeFileSync(publicPath, bytes);
  const config = legacySkillsConfig();
  const input = { publicPath, publicSha256: sha256Of(bytes), config, embedClientSecret: true,
    version: '1.2.3-corp.1', output: join(root, 'delivery'), dryRun: true };
  const preview = buildDelivery(input);
  assert.equal(preview.plan.nacosConfigured, true);
  assert.equal(preview.plan.clientSecretEmbedded, true);
  assert.deepEqual(preview.plan.embeddedSecrets, ['nacos.password']);
  assert.equal(FREE_FORM.some(value => JSON.stringify(preview.plan).includes(value)), false);
  const built = buildPrivateTarball({ entries: readBundleEntries(bytes, { withContent: true }),
    config, version: input.version, baseSha256: input.publicSha256 });
  assert.ok(built.patch.includes(VALUES.HELUO_NACOS_PASSWORD));
  assert.equal(built.patch.includes(VALUES.HELUO_IAM_CLIENT_SECRET), false);
  assert.equal(built.metadata.config.clientSecretEmbedded, true);
  for (const key of Object.keys(NACOS_ENV_MAP).filter(key => key !== 'HELUO_NACOS_TIMEOUT_MS')) {
    expectCode(() => buildDelivery({ ...input, config: legacySkillsConfig({ ...VALUES, [key]: undefined }) }), 'CONFIG_INVALID', new RegExp(key));
  }
  assert.equal(existsSync(input.output), false);
  assert.equal(existsSync(`${input.output}.zip`), false);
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
    env: VALUES,
    withEngineering: true,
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
  const guide = readFileSync(join(output, 'INSTALL.md'), 'utf8');
  const rollback = guide.split('## 换版本与回滚\n')[1].split('\n## ')[0];
  assert.match(rollback, /保留旧制品原路径和安装回执[\s\S]*--maintenance 原位替换/u);
  assert.match(rollback, /回到不带 CLI 登记的旧版本[\s\S]*--unregister-cli --profile web[\s\S]*再[\s\S]*--maintenance/u);
  assert.doesNotMatch(rollback, /dsh plugin.*remove/u, 'the managed rollback must retain the previous archive and install receipt');
  const cliGuide = guide.split('## 查询登录状态\n')[1].split('\n## ')[0];
  assert.match(cliGuide, /^    heluo-forge --session web auth whoami --json$/mu);
  assert.match(cliGuide, /^    heluo-forge --session desktop auth whoami --json$/mu);
  assert.match(cliGuide, /普通调用优先选择通过安装与绑定校验的桌面版；桌面未通过才检查 Web/u);
  assert.match(cliGuide, /显式 --session 优先；省略时 HELUO_IAM_DESKTOP=1 固定选桌面/u);
  assert.match(cliGuide, /选定后不因未登录或调用失败换端/u);
  assert.match(cliGuide, /托盘菜单[^\n]*修复命令行工具/u);
  assert.doesNotMatch(cliGuide, /帮助菜单/u);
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
  const { allowInsecureHttp, ...runtimeIam } = resolveEmployeeConfig({ env: VALUES }).iam;
  if (runtimeIam.authMode === 'confidential' && allowInsecureHttp === true) runtimeIam.allowInsecureClientAuthHttp = true;
  assert.deepEqual(unified.config.iam, runtimeIam);
  assert.equal(unified.config.iam.allowInsecureClientAuthHttp, true);
  assert.equal(Object.hasOwn(unified.config.iam, 'allowInsecureHttp'), false);
  assert.equal(Object.hasOwn(unified.config.iam, 'configFrom'), false, 'the marker belongs to the row, not to the file');
  const unifiedText = readFileSync(join(output, ENTERPRISE_CONFIG_FILE), 'utf8');
  // Every IAM value the build received is in the file, and only there.
  for (const value of IAM_VALUES.filter((item) => item !== VALUES.HELUO_IAM_CLIENT_SECRET)) {
    assert.ok(unifiedText.includes(value), 'the unified configuration file carries every IAM value');
  }
  for (const secret of [VALUES.HELUO_IAM_CLIENT_SECRET, VALUES.HELUO_NACOS_PASSWORD]) assert.equal(unifiedText.includes(secret), false);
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
    { plugin: '@heluo/forge-core-iam', namespace: 'iam', ref: VALUES.HELUO_IAM_CLIENT_SECRET_REF, file: 'iam-client-secret.txt', cipher: 'aes-256-gcm' },
  );
  assert.deepEqual(
    { method: iam.binding.clientAuthMethod, clientId: iam.binding.clientId, discoveryUrl: iam.binding.discoveryUrl, ref: iam.binding.clientSecretRef, previousIssuers: iam.binding.previousIssuers },
    { method: VALUES.HELUO_IAM_CLIENT_AUTH_METHOD, clientId: VALUES.HELUO_IAM_CLIENT_ID, discoveryUrl: VALUES.HELUO_IAM_DISCOVERY_URL, ref: VALUES.HELUO_IAM_CLIENT_SECRET_REF, previousIssuers: [] },
  );
  assert.equal(deliveryText.includes(VALUES.HELUO_IAM_CLIENT_SECRET), false, 'the manifest names the secret and never holds it');
  const secretPath = join(secretsDir, iam.file);
  assert.equal(readFileSync(secretPath, 'utf8').includes(VALUES.HELUO_IAM_CLIENT_SECRET), false);
  assert.equal(statSync(secretPath).mode & 0o777, 0o600);
  // The manifest is an ordinary package file: a Linux deb installs it as root.
  assert.equal(statSync(join(secretsDir, SECRETS_DELIVERY_FILE)).mode & 0o0444, 0o444);
  // No binding file beside the tarball any more.
  assert.equal(existsSync(join(output, 'enterprise-plugin', 'client-secret.json')), false);
  assert.equal(existsSync(join(output, 'enterprise-plugin', 'iam-client-secret.txt')), false);
  const delivered = readSecretsDelivery(output);
  assert.equal(delivered.entries.length, 1);
  assert.equal(delivered.entries[0].bytes.toString('utf8'), VALUES.HELUO_IAM_CLIENT_SECRET);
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
const PULSAR_SECRET = Object.freeze({ plugin: XIAOYUAN_PLUGIN, namespace: 'xiaoyuan', field: 'dev.pulsarToken', value: PULSAR_TOKEN });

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
  const out = temp(t, 'forge-employee-secrets-');
  const output = join(out, 'package');
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output, env: VALUES, secrets: [PULSAR_SECRET],
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });

  // The flags say what the package carries, by name only. (`embeddedSecrets` in the
  // sidecar is another list, the Nacos kinds inlined in a tarball; these names are
  // the ones a gate reads.)
  const manifest = JSON.parse(readFileSync(join(output, EMPLOYEE_MANIFEST_FILE), 'utf8'));
  assert.equal(manifest.secretEmbedded, true);
  assert.deepEqual(manifest.deliveredSecrets, ['iam.clientSecret', 'xiaoyuan.dev.pulsarToken']);
  assert.equal(result.secretEmbedded, manifest.secretEmbedded);
  assert.deepEqual(result.deliveredSecrets, manifest.deliveredSecrets);

  // One encrypted file per secret. The manifest lists both; it is the only place
  // that tells them apart, and it holds neither value.
  const directory = join(output, SECRETS_DIRECTORY);
  assert.deepEqual(
    readdirSync(directory).sort(),
    [SECRETS_DELIVERY_FILE, 'iam-client-secret.txt', 'xiaoyuan-dev-pulsar-token.txt'].sort(),
  );
  const deliveryText = readFileSync(join(directory, SECRETS_DELIVERY_FILE), 'utf8');
  const delivery = JSON.parse(deliveryText);
  assert.deepEqual(delivery.secrets.map(({ ref }) => ref), [VALUES.HELUO_IAM_CLIENT_SECRET_REF, 'xiaoyuan_dev_pulsar_token']);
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
  for (const value of [VALUES.HELUO_IAM_CLIENT_SECRET, PULSAR_TOKEN]) assert.equal(deliveryText.includes(value), false);
  assert.equal(statSync(join(directory, xiaoyuan.file)).mode & 0o777, 0o600);
  // The installer's reader gives both back, under the names the manifest lists.
  const delivered = readSecretsDelivery(output);
  assert.deepEqual(
    delivered.entries.map(({ plugin, ref, bytes }) => [plugin, ref, bytes.toString('utf8')]),
    [['@heluo/forge-core-iam', VALUES.HELUO_IAM_CLIENT_SECRET_REF, VALUES.HELUO_IAM_CLIENT_SECRET], [XIAOYUAN_PLUGIN, 'xiaoyuan_dev_pulsar_token', PULSAR_TOKEN]],
  );

  // The token is nowhere in the clear: not in a file of the package, not inside a
  // tarball, not in what the build reports.
  assertSecretAbsent(output, PULSAR_TOKEN, 'the token');
  for (const text of [JSON.stringify(result), JSON.stringify(releaseManifestOf(result, { bodySha256: 'a'.repeat(64) }))]) {
    assert.equal(text.includes(PULSAR_TOKEN), false);
  }
  // The guide says where the other secrets are and what the installer does with them.
  const guide = readFileSync(join(output, 'INSTALL.md'), 'utf8');
  assert.match(guide, /本包的其余密钥也在 secrets\/ 下，各占一个加密文件。安装脚本把它们逐个写进本机凭据库，成功后删除对应文件；任何一条失败都保留文件并以 SECRET_PROVISION_FAILED 结束/u);
});

test('a package without the IAM client secret can still carry the other secrets', (t) => {
  const { root, commit } = sourceRepo(t);
  const {
    HELUO_IAM_CLIENT_AUTH_METHOD: _method, HELUO_IAM_CLIENT_SECRET_REF: _ref, HELUO_IAM_CLIENT_SECRET: _secret, ...withoutSecret
  } = VALUES;
  const out = temp(t, 'forge-employee-public-secrets-');
  const output = join(out, 'package');
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output, env: { ...withoutSecret, HELUO_IAM_AUTH_MODE: 'public' }, secrets: [PULSAR_SECRET],
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  // The IAM flag keeps its meaning; the general one is what a gate has to read.
  assert.equal(result.clientSecretEmbedded, false);
  assert.equal(result.secretEmbedded, true);
  assert.deepEqual(result.deliveredSecrets, ['xiaoyuan.dev.pulsarToken']);
  assert.deepEqual(readdirSync(join(output, SECRETS_DIRECTORY)).sort(), [SECRETS_DELIVERY_FILE, 'xiaoyuan-dev-pulsar-token.txt'].sort());
  assert.deepEqual(readSecretsDelivery(output).entries.map(({ ref, bytes }) => [ref, bytes.toString('utf8')]), [['xiaoyuan_dev_pulsar_token', PULSAR_TOKEN]]);
  const guide = readFileSync(join(output, 'INSTALL.md'), 'utf8');
  assert.match(guide, /## 关于本包内嵌的密钥\n\n本包的密钥在 secrets\/ 下，各占一个加密文件。安装脚本把它们逐个写进本机凭据库，成功后删除对应文件；任何一条失败都保留文件并以 SECRET_PROVISION_FAILED 结束。员工不需要执行任何与密钥有关的命令/u);
  assert.doesNotMatch(guide, /## 关于本包内嵌的 IAM 客户端密钥/u);
  assertSecretAbsent(output, PULSAR_TOKEN, 'the token');
});

test('the build checks itself: a secret in the clear anywhere in the package stops it before anything is published', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-exposed-');
  const output = join(out, 'package');
  const build = (secrets, buildPublicReleaseImpl) => buildEmployeePackage({
    repoRoot: root, tag: TAG, output, env: VALUES, secrets, buildPublicReleaseImpl, buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const published = () => readdirSync(out);

  // A secret whose value equals a non-secret value of the configuration: that value
  // is in the unified configuration file, which is exactly where no secret may be.
  const clientId = VALUES.HELUO_IAM_CLIENT_ID;
  expectCode(
    () => build([{ ...PULSAR_SECRET, field: 'dev.apiUser', value: clientId }], fakePublicBuilder({ commit })),
    'SECRET_EXPOSED', /^the value of xiaoyuan\.dev\.apiUser appears in enterprise-config\.json$/u,
  );
  assert.deepEqual(published(), []);
  // A secret inside a tarball of the package is found entry by entry.
  const calls = [];
  expectCode(
    () => build([PULSAR_SECRET], fakePublicBuilder({
      commit, calls, extra: [{ path: 'notes.txt', body: `token=${PULSAR_TOKEN}\n` }],
    })),
    'SECRET_EXPOSED', /^the value of xiaoyuan\.dev\.pulsarToken appears inside enterprise-plugin\/[^ ]+\.tgz \(notes\.txt\)$/u,
  );
  assert.equal(calls.length, 1, 'the plugin was built before the package could be checked');
  assert.deepEqual(published(), []);
  // The IAM client secret is under the same check.
  expectCode(
    () => build([], fakePublicBuilder({ commit, extra: [{ path: 'notes.txt', body: VALUES.HELUO_IAM_CLIENT_SECRET }] })),
    'SECRET_EXPOSED', /^the value of iam\.clientSecret appears inside enterprise-plugin\/[^ ]+\.tgz \(notes\.txt\)$/u,
  );
  assert.deepEqual(published(), []);
  // The error names the secret and the file, never the value.
  assert.throws(
    () => build([PULSAR_SECRET], fakePublicBuilder({ commit, extra: [{ path: 'notes.txt', body: PULSAR_TOKEN }] })),
    (error) => error.code === 'SECRET_EXPOSED' && !error.message.includes(PULSAR_TOKEN),
  );
});

test('a secret the build cannot deliver is refused by name, before anything is built', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-bad-secret-');
  const calls = [];
  const output = join(out, 'package');
  const loneSurrogate = `lead-${String.fromCharCode(0xd800)}-trail`;
  const refused = [
    [[{ ...PULSAR_SECRET, plugin: 'forge-plugin-xiaoyuan' }], /owning plugin, namespace and field \(xiaoyuan\.dev\.pulsarToken\)/],
    [[{ ...PULSAR_SECRET, plugin: '@heluo/forge-core-iam' }], /owning plugin, namespace and field/],
    [[{ ...PULSAR_SECRET, namespace: 'XiaoYuan' }], /owning plugin, namespace and field/],
    [[{ ...PULSAR_SECRET, namespace: 'xiao-yuan' }], /owning plugin, namespace and field/],
    [[{ ...PULSAR_SECRET, field: 'dev.pulsar token' }], /owning plugin, namespace and field/],
    [[{ ...PULSAR_SECRET, field: '9lives' }], /owning plugin, namespace and field/],
    [[{ ...PULSAR_SECRET, field: '.hidden' }], /owning plugin, namespace and field/],
    [[PULSAR_SECRET, PULSAR_SECRET], /xiaoyuan\.dev\.pulsarToken is delivered twice/],
    [[{ ...PULSAR_SECRET, value: '' }], /xiaoyuan\.dev\.pulsarToken is empty/],
    [[{ ...PULSAR_SECRET, value: 42 }], /xiaoyuan\.dev\.pulsarToken is empty/],
    [[{ ...PULSAR_SECRET, value: loneSurrogate }], /xiaoyuan\.dev\.pulsarToken is not well-formed UTF-8 text/],
    [[{ ...PULSAR_SECRET, value: 'x'.repeat(16 * 1024 + 1) }], /xiaoyuan\.dev\.pulsarToken is too large/],
    [PULSAR_SECRET, /secrets must be a list/],
    ['xiaoyuan.dev.pulsarToken', /secrets must be a list/],
    [[null], /owning plugin, namespace and field/],
    [[42], /owning plugin, namespace and field/],
    [[['xiaoyuan', 'dev.pulsarToken']], /owning plugin, namespace and field/],
  ];
  for (const [secrets, pattern] of refused) {
    expectCode(
      () => buildEmployeePackage({
        repoRoot: root, tag: TAG, output, env: VALUES, secrets, buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
      }),
      'CONFIG_INVALID', pattern,
    );
  }
  // The limit counts bytes, not characters.
  expectCode(
    () => buildEmployeePackage({
      repoRoot: root, tag: TAG, output, env: VALUES, secrets: [{ ...PULSAR_SECRET, value: 'é'.repeat(8 * 1024 + 1) }],
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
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
    env: VALUES,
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
    env: VALUES,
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
        env: { ...VALUES, HELUO_IAM_ISSUER: 'https://issuer-7f3a.corp.example' },
        buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
      }),
    'CONFIG_INVALID',
    /HELUO_IAM_ISSUER must not be set together with HELUO_IAM_DISCOVERY_URL/,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(readdirSync(out), []);
  expectCode(() => buildEmployeePackage({ tag: '1.2.3', output, env: VALUES, repoRoot: root }), 'TAG_INVALID');
  expectCode(() => buildEmployeePackage({ tag: TAG, output, repoRoot: root, env: {} }), 'CONFIG_EMPTY');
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
  assert.equal(resolveEmployeeConfig({ configPath }).iam.clientId, VALUES.HELUO_IAM_CLIENT_ID);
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
      repoRoot: root, tag: TAG, output: target, env: VALUES,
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
    buildEmployeePackage({ repoRoot: root, tag: TAG, output, env: VALUES, buildPublicReleaseImpl });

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
    repoRoot: root, tag: TAG, output: join(out, 'package'), env: VALUES,
    buildPublicReleaseImpl: fakePublicBuilder({ commit, cli: false }),
    buildCliLaunchersImpl: () => assert.fail('entry digest must be known before compiling'),
  }), { code: 'CLI_ENTRY_MISSING', message: /no bundled IAM CLI entry/ });
  assert.deepEqual(readdirSync(out), []);
});

test('the employee package build rejects a launcher compiled for the wrong architecture', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  assert.throws(() => buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'), env: VALUES,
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
  assert.equal(desktopUpdateConfigFromEnv({}), null);
  assert.deepEqual(
    desktopUpdateConfigFromEnv({
      HELUO_DESKTOP_UPDATE_URL: 'https://update.corp.example/heluo-forge/',
      HELUO_DESKTOP_UPDATE_CHANNEL: 'canary',
    }),
    { feedUrl: 'https://update.corp.example/heluo-forge', channel: 'canary' },
  );
  assert.throws(() => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed' }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(
    () => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed', HELUO_IAM_ALLOW_INSECURE_HTTP: 'true' }),
    (e) => e.code === 'CONFIG_INVALID',
  );
  assert.throws(() => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: ['https://', 'corp-user', '@update.corp.example/feed'].join('') }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'https://update.corp.example/feed?x=1' }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'https://update.corp.example/feed', HELUO_DESKTOP_UPDATE_CHANNEL: '../bad' }), (e) => e.code === 'CONFIG_INVALID');
});

test('sign-in 平台名默认缺省，值受长度与控制字符约束，并作为发布配置键被接受', () => {
  assert.equal(desktopPresentationConfigFromEnv({}), null);
  assert.equal(desktopPresentationConfigFromEnv({ HELUO_IAM_DISPLAY_NAME: '   ' }), null);
  assert.deepEqual(desktopPresentationConfigFromEnv({ HELUO_IAM_DISPLAY_NAME: ' 集团统一认证 ' }), { iamDisplayName: '集团统一认证' });
  assert.throws(() => desktopPresentationConfigFromEnv({ HELUO_IAM_DISPLAY_NAME: '一'.repeat(41) }), (e) => e.code === 'CONFIG_INVALID');
  assert.throws(() => desktopPresentationConfigFromEnv({ HELUO_IAM_DISPLAY_NAME: 'a\u0007b' }), (e) => e.code === 'CONFIG_INVALID');
  assert.equal(isReleaseSecret('HELUO_IAM_DISPLAY_NAME'), true);
});

test('平台名写进员工包的统一配置文件，并且不改动 IAM 插件配置', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'),
    env: { ...VALUES, HELUO_IAM_DISPLAY_NAME: '集团统一认证' },
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  // The shell reads the desktop section of the one file; it is in the package's sums.
  assert.deepEqual(enterpriseConfigOf(result.output).config.desktop, { presentation: { iamDisplayName: '集团统一认证' } });
  assert.ok(readFileSync(join(result.output, 'SHA256SUMS'), 'utf8').includes(`  ${ENTERPRISE_CONFIG_FILE}`));
  assert.deepEqual(readDesktopPresentation(result.output), { iamDisplayName: '集团统一认证' });
  // The IAM patch layer is not the carrier: no IAM setting for the shell was given, none is in the file.
  assert.equal(existsSync(join(result.output, 'desktop-iam.json')), false);
  assert.deepEqual(readDesktopIamPolicy(result.output), { allowedHttpOrigin: null });
  // 没给网络区域键的包不带安装段，安装器因此不做网络判定。
  assert.deepEqual(enterpriseConfigOf(result.output).install, {});
  assert.equal(result.configKeys.includes('networkZones'), false);
});

test('网络区域规则：两个入口同时给出才生效，只接受 origin，写进员工包后能被安装器核对使用', (t) => {
  const dev = 'http://devops.corp.example/';
  const office = 'http://devopsbg.corp.example';
  // What goes into the install section: one origin per zone.
  const rules = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  assert.equal(networkZonesConfigFromEnv({}), null);
  assert.equal(networkZonesConfigFromEnv({ HELUO_NETWORK_ZONE_DEV_DOP: '  ', HELUO_NETWORK_ZONE_OFFICE_DOP: '' }), null);
  assert.deepEqual(networkZonesConfigFromEnv({ HELUO_NETWORK_ZONE_DEV_DOP: dev, HELUO_NETWORK_ZONE_OFFICE_DOP: office }), rules);
  // 只给一个入口时区域永远判不出来，按配置错误拒绝而不是出一个判不定的包。
  // 内嵌凭据的地址用拼接构造：扫描器会把 `scheme://user:pass@host` 字面量当凭据。
  const withCredentials = ['http://', ['svc-user', 'svc-pass'].join(':'), '@devopsbg.corp.example'].join('');
  for (const env of [
    { HELUO_NETWORK_ZONE_DEV_DOP: dev },
    { HELUO_NETWORK_ZONE_OFFICE_DOP: office },
    { HELUO_NETWORK_ZONE_DEV_DOP: dev, HELUO_NETWORK_ZONE_OFFICE_DOP: 'http://devopsbg.corp.example/dop' },
    { HELUO_NETWORK_ZONE_DEV_DOP: dev, HELUO_NETWORK_ZONE_OFFICE_DOP: 'ftp://devopsbg.corp.example' },
    { HELUO_NETWORK_ZONE_DEV_DOP: dev, HELUO_NETWORK_ZONE_OFFICE_DOP: withCredentials },
    { HELUO_NETWORK_ZONE_DEV_DOP: dev, HELUO_NETWORK_ZONE_OFFICE_DOP: 'http://devopsbg.corp.example?x=1' },
    { HELUO_NETWORK_ZONE_DEV_DOP: dev, HELUO_NETWORK_ZONE_OFFICE_DOP: 'http://devops.corp.example' },
    { HELUO_NETWORK_ZONE_DEV_DOP: 'devops.corp.example', HELUO_NETWORK_ZONE_OFFICE_DOP: office },
  ]) {
    assert.throws(() => networkZonesConfigFromEnv(env), (e) => e.code === 'CONFIG_INVALID', JSON.stringify(env));
  }
  for (const key of NETWORK_ZONE_CONFIG_KEYS) assert.equal(isReleaseSecret(key), true, key);

  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'),
    env: { ...VALUES, HELUO_NETWORK_ZONE_DEV_DOP: dev, HELUO_NETWORK_ZONE_OFFICE_DOP: office },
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
    HELUO_DESKTOP_UPDATE_URL: 'https://update-5e2b.corp.example/feed/',
    HELUO_DESKTOP_UPDATE_CHANNEL: 'canary',
    HELUO_IAM_DISPLAY_NAME: '集团统一认证',
  };
  const builds = {
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  };
  const fromFile = buildEmployeePackage({ repoRoot: root, tag: TAG, output: join(out, 'file'), configPath: writeEnvFile(t, { ...VALUES, ...desktop }), ...builds });
  const fromEnvironment = buildEmployeePackage({ repoRoot: root, tag: TAG, output: join(out, 'env'), env: { ...VALUES, ...desktop }, ...builds });
  assert.equal(
    readFileSync(join(fromFile.output, ENTERPRISE_CONFIG_FILE), 'utf8'),
    readFileSync(join(fromEnvironment.output, ENTERPRISE_CONFIG_FILE), 'utf8'),
  );
  // The shell's two sections sit under the desktop namespace, in the run-time shape each reader validates.
  assert.deepEqual(enterpriseConfigOf(fromFile.output).config.desktop, {
    update: { feedUrl: 'https://update-5e2b.corp.example/feed', channel: 'canary' },
    presentation: { iamDisplayName: '集团统一认证' },
  });
  assert.deepEqual(await readUpdateConfig(fromFile.output), { schema: 'heluo-desktop-update/1', feedUrl: 'https://update-5e2b.corp.example/feed', channel: 'canary' });
  assert.deepEqual(readDesktopPresentation(fromFile.output), { iamDisplayName: '集团统一认证' });
  // The desktop keys are shell configuration: none of them reaches the plugin's key list.
  for (const result of [fromFile, fromEnvironment]) {
    assert.deepEqual(result.configKeys.filter((key) => key.startsWith('desktop')), ['desktopUpdate']);
    assert.equal(result.configKeys.some((key) => key.startsWith('iam.iamDisplayName')), false);
  }
});

test('the file source is refused like the environment when a desktop value is bad, before any build runs', (t) => {
  const { root, commit } = sourceRepo(t);
  const calls = [];
  const configPath = writeEnvFile(t, { ...VALUES, HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed/' });
  // The sidecar validators raise a coded error of their own, as they do for the environment source.
  assert.throws(
    () => buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(temp(t, 'forge-employee-out-'), 'package'), configPath,
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    }),
    (error) => error.code === 'CONFIG_INVALID' && /HELUO_DESKTOP_UPDATE_URL must use https/u.test(error.message),
  );
  assert.equal(calls.length, 0, 'a bad desktop value must not cost a build');
  // Outside the employee build the same key has no landing place and is refused by name.
  const entries = parseEnvConfig(readFileSync(configPath, 'utf8'), { allowSecret: true });
  expectCode(() => buildConfig(entries), 'CONFIG_INVALID', /HELUO_DESKTOP_UPDATE_URL is not written by this build step/);
});

test('网络区域入口也能从配置文件出包，两个入口写出同一份判定规则，坏取值在构建前被拒绝', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const zones = { HELUO_NETWORK_ZONE_DEV_DOP: 'http://devops-4c8e.corp.example/', HELUO_NETWORK_ZONE_OFFICE_DOP: 'http://devopsbg-4c8e.corp.example' };
  const builds = {
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  };
  const fromFile = buildEmployeePackage({ repoRoot: root, tag: TAG, output: join(out, 'file'), configPath: writeEnvFile(t, { ...VALUES, ...zones }), ...builds });
  const fromEnvironment = buildEmployeePackage({ repoRoot: root, tag: TAG, output: join(out, 'env'), env: { ...VALUES, ...zones }, ...builds });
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
  const half = writeEnvFile(t, { ...VALUES, HELUO_NETWORK_ZONE_DEV_DOP: zones.HELUO_NETWORK_ZONE_DEV_DOP });
  assert.throws(
    () => buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(temp(t, 'forge-employee-out-'), 'package'), configPath: half,
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    }),
    (error) => error.code === 'CONFIG_INVALID' && /HELUO_NETWORK_ZONE_DEV_DOP needs HELUO_NETWORK_ZONE_OFFICE_DOP/u.test(error.message),
  );
  assert.equal(calls.length, 0, 'a half-given rule must not cost a build');
  // Outside the employee build the same keys have no landing place and are refused by name.
  const entries = parseEnvConfig(readFileSync(writeEnvFile(t, { ...VALUES, ...zones }), 'utf8'), { allowSecret: true });
  expectCode(() => buildConfig(entries), 'CONFIG_INVALID', /HELUO_NETWORK_ZONE_OFFICE_DOP is not written by this build step/);
});

test('Nacos keys belong to the standalone package: the employee build does not read them from a file either', (t) => {
  const retained = { ...VALUES, HELUO_NACOS_SERVER_URL: 'not a url', HELUO_NACOS_PASSWORD: 'synthetic-nacos-password-7f3a' };
  const fromFile = resolveEmployeeConfig({ configPath: writeEnvFile(t, retained) });
  const fromEnvironment = resolveEmployeeConfig({ env: retained });
  assert.deepEqual(fromFile.nacos, {});
  assert.deepEqual(fromFile, fromEnvironment);
});

test('内网 http 更新源要有桌面更新自己的显式开关，并把这一决定写进包内更新配置', () => {
  const intranet = { HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed/' };
  // 默认拒绝；IAM 的内网 HTTP 开关不适用于更新源（安装包与 IAM 凭据是两条链路，分别确认）。
  assert.throws(() => desktopUpdateConfigFromEnv({ ...intranet, HELUO_IAM_ALLOW_INSECURE_HTTP: 'true' }), (e) => e.code === 'CONFIG_INVALID');
  // 只有字面量 true 才算开启：其余写法一律拒绝，不猜含义。
  for (const value of ['false', '1', 'yes', 'TRUE', '']) {
    assert.throws(
      () => desktopUpdateConfigFromEnv({ ...intranet, HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: value }),
      (e) => e.code === 'CONFIG_INVALID',
      `switch=${JSON.stringify(value)}`,
    );
  }
  assert.deepEqual(desktopUpdateConfigFromEnv({ ...intranet, HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true' }), {
    feedUrl: 'http://update.corp.example/feed',
    channel: 'stable',
    allowInsecureHttp: true,
  });
  // https 源不受开关影响：开关不写进配置，也不会把 https 降级。
  assert.deepEqual(desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'https://update.corp.example/feed', HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true' }), {
    feedUrl: 'https://update.corp.example/feed',
    channel: 'stable',
  });
  // 开关只放行 http，不放行其他协议。
  assert.throws(
    () => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'ftp://update.corp.example/feed', HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true' }),
    (e) => e.code === 'CONFIG_INVALID',
  );
  // 键在统一构建配置清单内：工作流才能以 Secret 映射它。
  assert.equal(isReleaseSecret('HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP'), true);
  // 统一构建只在员工包作业注入配置，桌面作业复用该包。
  const workflow = readFileSync(join(TOOL_ROOT, '.github', 'workflows', 'release-bundle.yml'), 'utf8');
  const mapped = workflow.match(/^\s+HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: \$\{\{ secrets\.HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP \}\}$/gmu) ?? [];
  assert.equal(mapped.length, 1, 'only the employee build maps the switch');
  assert.equal(workflow.match(/^(\s+)HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP:/mu)[1], '          ', 'mapped as an environment entry of the build step');
});

test('构建写出的更新配置能被壳原样读回：内网 http 源经开关放行，https 源照旧，没有开关时两侧都拒绝', async (t) => {
  const dir = temp(t, 'forge-desktop-update-config-');
  const cases = [
    [
      { HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed', HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true', HELUO_DESKTOP_UPDATE_CHANNEL: 'canary' },
      { schema: 'heluo-desktop-update/1', feedUrl: 'http://update.corp.example/feed', channel: 'canary' },
    ],
    [{ HELUO_DESKTOP_UPDATE_URL: 'https://update.corp.example/feed' }, { schema: 'heluo-desktop-update/1', feedUrl: 'https://update.corp.example/feed', channel: 'stable' }],
  ];
  for (const [env, expected] of cases) {
    // What the build writes is the extractor's object itself, under the desktop namespace.
    writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop: { update: desktopUpdateConfigFromEnv(env) } } }));
    assert.deepEqual(await readUpdateConfig(dir), expected, JSON.stringify(env));
  }
  // 同一个内网地址没有开关：构建拒绝在先；即便这样一份配置落到包里，壳也拒绝，不会一侧放行一侧拒绝。
  assert.throws(() => desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'http://update.corp.example/feed' }), (e) => e.code === 'CONFIG_INVALID');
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
    env: VALUES,
    withEngineering: true,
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
    env: VALUES,
    withEngineering: true,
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
    env: VALUES,
    withEngineering: true,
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
    env: VALUES,
    withEngineering: true,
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
    env: VALUES,
    withEngineering: true,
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

test('伴随包来源参数只与 --with-engineering 搭配，且两者互斥', () => {
  const base = ['--tag', TAG, '--output', 'out', '--config', 'enterprise.env'];
  expectCode(() => parseArguments([...base, '--companions-from', 'dir']), 'BAD_ARGUMENT', /--companions-from and --companions-npm-registry require --with-engineering/u);
  expectCode(() => parseArguments([...base, '--with-engineering', '--companions-from', 'dir', '--companions-npm-registry', 'https://npm.corp.example']), 'BAD_ARGUMENT', /at most one of/u);
  expectCode(() => parseArguments([...base, '--with-engineering', '--companions-npm-registry', 'ftp://npm.corp.example']), 'BAD_ARGUMENT', /http\(s\) URL/u);
  assert.equal(parseArguments([...base, '--with-engineering', '--companions-from', 'dir']).companionsFrom, 'dir');
  assert.equal(parseArguments([...base, '--with-engineering', '--companions-npm-registry', 'https://npm.corp.example']).companionsNpmRegistry, 'https://npm.corp.example');
});
