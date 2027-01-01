/**
 * Employee package extension and configuration tests.
 */
import assert from 'node:assert/strict';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { readSecretsDelivery } from '../../scripts/init-enterprise-plugin.mjs';
import { ENTERPRISE_CONFIG_FILE } from '../../scripts/lib/enterprise-config-file.mjs';
import {
  buildEmployeePackage,
  EMPLOYEE_MANIFEST_FILE,
  employeeVersionOf,
  judgeReleaseConfiguration,
  parseArguments,
  readReleaseConfiguration,
  resolveEmployeeConfig,
  xiaoyuanDeclarationProblems,
} from '../../scripts/build-employee-package.mjs';
import { releaseManifestOf } from '../../scripts/lib/release-manifest.mjs';
import { readBundleEntries } from '../../scripts/lib/bundle-archive.mjs';
import { extractAndStagePptReportArchive } from '../../scripts/lib/ppt-report-upstream.mjs';
import { buildConfig } from '../../scripts/lib/private-bundle.mjs';
import {
  DECLARED_RELEASE_KEYS,
  DESKTOP_EXTENSION_REGISTRY,
  IAM_ENTRIES as IAM_PRIVATE_CONFIG,
  IAM_RELEASE_KEYS,
  RELEASE_DOCUMENT_KEYS,
  SECRET_RELEASE_PATHS,
  buildConfigOf,
  desktopExtensionZonesPath,
  desktopExtensionsOf,
  releaseConfigFromJsonText,
  releaseSectionOf,
} from '../../scripts/lib/release-config.mjs';
import {
  DOCS,
  DOCS_LISTED,
  DOCS_SECRETS,
  MAIL,
  MEETING,
  MEETING_LISTED,
  NETWORK_ZONE_ENTRIES,
  PACKAGE_SOURCES,
  PPT_REPORT_READ_TOKEN,
  PPT_REPORT_SOURCE_REPOSITORY,
  copyExtensionSources,
  recordOf,
  documentTextOf,
  fakeCliLaunchers,
  fakePublicBuilder,
  selectionOf,
  setSyntheticEgmLock,
  sha256Of,
  SKILLS_MANAGER,
  SKILLS_MANAGER_LISTED,
  SKILLS_MANAGER_SECRETS,
  sourceRepo,
  stageSyntheticEgmArchive,
  temp,
  TOOL_ROOT,
  VALUES,
  withoutZoneMechanism,
  pptReportPointerValuesOf,
  writeSyntheticEgmArchive,
  writeSyntheticPptReportArchive,
  XIAOYUAN,
  XIAOYUAN_LISTED,
  XIAOYUAN_TOKENS,
} from '../support/employee-package-fixture.mjs';
import {
  PACKAGE_SOURCES_SECTION,
  TAG,
  TELEMETRY,
  documentOf,
  enterpriseConfigOf,
  expectCode,
  refusalOf,
  writeDocument,
} from '../support/build-employee-package-harness.mjs';
import { inspectEmployeePackage } from '../../services/forge-desktop/src/first-run.mjs';
import { ENTERPRISE_FIELDS } from '../../packages/forge-plugin-xiaoyuan/src/config.mjs';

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

test('the employee package carries Xiaoyuan when the list names it: connection in the unified file, tokens in the secrets manifest, the row only on', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-xiaoyuan-');
  copyExtensionSources(root);
  const build = (name, env, { secrets, calls } = {}, base = VALUES) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name), document: recordOf({ ...base, ...env }), secrets,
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
    const judged = readReleaseConfiguration({ document: recordOf({ ...VALUES, [key]: XIAOYUAN[key] }), buildConfig: {} });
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
  // The final package carries the work-number mapping in its unified
  // configuration file (the row only says where to read): the check reads the
  // built artifact, so a template regression fails the build here instead of
  // surfacing as a binding failure on the desktop (#1182).
  assert.deepEqual(enterpriseConfigOf(built.output).config.iam.profileFields, { workNo: 'employeeNumber' });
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
  assert.deepEqual(readReleaseConfiguration({ document: recordOf(VALUES), secrets: tokens, buildConfig: {} }).secrets, []);
  // A malformed secret item is passed through for the builder to refuse by name, not split as a path.
  const malformed = [{ plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', value: 'synthetic-malformed-secret' }];
  const malformedJudged = readReleaseConfiguration({ document: recordOf({ ...VALUES, ...LISTED, ...XIAOYUAN }), secrets: malformed, buildConfig: selectionOf({ ...LISTED, ...XIAOYUAN }) });
  assert.deepEqual(malformedJudged.secrets, malformed);
});

test('Xiaoyuan limited to networks carries the connection and the token of those networks alone, and its row says where it runs', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-xiaoyuan-zone-');
  copyExtensionSources(root);
  const build = (name, env, { secrets, calls } = {}, base = VALUES) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name), document: recordOf({ ...base, ...env }), secrets,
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
  assert.deepEqual(enterpriseConfigOf(office.output).install, { networkZones: { dev: rules['common.networkZones.dev'], office: rules['common.networkZones.office'] }, packageSources: PACKAGE_SOURCES_SECTION });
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
    assert.deepEqual(readReleaseConfiguration({ document: recordOf({ ...VALUES, ...env }), buildConfig: selectionOf(env) }).undelivered, [key]);
  }
  {
    const devToken = { plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', field: 'dev.pulsarToken', value: XIAOYUAN['plugin.xiaoyuan.dev.secrets.pulsarToken'] };
    const scoped = readReleaseConfiguration({ document: recordOf({ ...VALUES, ...LISTED, ...OFFICE }), secrets: [devToken], buildConfig: selectionOf({ ...LISTED, [zones]: 'office' }) });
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

  // Validate and build against the same extension list as the release workflow.
  const repository = buildConfigOf(TOOL_ROOT);
  const [engineering, xiaoyuanEntry, skillsManager, expertsEntry, workbench, egmEntry, pptReportEntry, desktopActionsEntry, docsEntry, mailEntry, meetingEntry] = DESKTOP_EXTENSION_REGISTRY;
  assert.deepEqual(desktopExtensionsOf(repository), [
    engineering, xiaoyuanEntry, skillsManager,
    { ...expertsEntry, networkZones: ['dev'], disabled: true }, { ...workbench, disabled: true }, egmEntry, pptReportEntry, desktopActionsEntry, docsEntry, { ...mailEntry, disabled: true }, { ...meetingEntry, networkZones: ['dev'], disabled: true },
  ]);
  const pptArchive = writeSyntheticPptReportArchive(t);
  const pptPointer = pptReportPointerValuesOf(pptArchive);
  // The meeting plugin ships with the repository's list and is disabled there, as mail is: its one
  // key is required and travels with the package, so turning it on needs no value on the desk.
  assert.deepEqual(meetingEntry, { role: 'meeting', package: '@heluo/forge-plugin-meeting', directory: 'forge-plugin-meeting', zoneKey: true });
  const document = recordOf({ ...VALUES, ...rules, ...XIAOYUAN, ...DOCS, ...MAIL, ...MEETING, ...pptPointer });
  const stated = judgeReleaseConfiguration({ document, buildConfig: repository });
  assert.deepEqual(stated.undelivered, []);
  assert.deepEqual(stated.inputs.pptReportArchive, {
    repository: PPT_REPORT_SOURCE_REPOSITORY,
    readToken: PPT_REPORT_READ_TOKEN,
    pointer: { assetId: pptArchive.assetId, sha256: pptArchive.sha256, version: pptArchive.version },
  });
  assert.deepEqual(stated.meeting, { serverUrl: MEETING['plugin.meeting.serverUrl'] });
  // Disabled or not, a listed extension's key is required: a document without the address is refused
  // before anything is built, by its path.
  expectCode(() => judgeReleaseConfiguration({ document: recordOf({ ...VALUES, ...rules, ...XIAOYUAN, ...DOCS, ...MAIL, ...pptPointer }), buildConfig: repository }), 'CONFIG_INVALID',
    /deploy\/build\.json: build\.desktopExtensions lists forge-plugin-meeting, so its key is required; not set: plugin\.meeting\.serverUrl$/u);
  assert.deepEqual(stated.xiaoyuan, enterpriseConfigOf(both.output).config.xiaoyuan);
  const archive = writeSyntheticEgmArchive(t);
  setSyntheticEgmLock(root, archive);
  const production = buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, 'production'), document, buildConfig: repository,
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
    egmUpstreamImpl: stageSyntheticEgmArchive(archive),
    pptReportUpstreamImpl: ({ destination, pointer }) => extractAndStagePptReportArchive({
      archiveBytes: pptArchive.bytes, destination, pointer,
    }),
  });
  assert.deepEqual(production.packages.map(({ role, networkZones }) => [role, networkZones]), [
    ['enterprise', undefined], ['engineering', undefined], ['xiaoyuan', undefined], ['skills-manager', undefined],
    ['experts', ['dev']], ['devops-workbench', undefined], ['egm', undefined], ['ppt-report', undefined], ['desktop-actions', undefined], ['docs', undefined], ['mail', undefined], ['meeting', ['dev']],
  ]);
  assert.deepEqual(enterpriseConfigOf(production.output).config.xiaoyuan, stated.xiaoyuan);
  // The meeting plugin is in the package with its address, and its row says it is not selected on installation.
  assert.deepEqual(enterpriseConfigOf(production.output).config.meeting, { serverUrl: MEETING['plugin.meeting.serverUrl'] });
  assert.deepEqual(production.packages.filter(({ disabled }) => disabled).map(({ role }) => role), ['experts', 'devops-workbench', 'mail', 'meeting']);
  assert.deepEqual(production.deliveredSecrets.filter((name) => name.startsWith('xiaoyuan.')), ['xiaoyuan.dev.pulsarToken', 'xiaoyuan.office.pulsarToken']);
  assert.equal(inspectEmployeePackage(production.output).ok, true);

  // The zone key is under the list's rules like every other one: it counts only for an extension
  // the list names, and a limited extension needs the zone entries to be judged at all. A refusal
  // names the file and the key's place in it.
  for (const [env, code, pattern, base] of [
    [{ [zones]: 'office' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-xiaoyuan is set, but build\.desktopExtensions does not list forge-plugin-xiaoyuan$/u],
    [{ 'common.build.desktopExtensions': 'forge-plugin-skills-manager', [zones]: 'office', ...rules }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-xiaoyuan is set, but build\.desktopExtensions does not list forge-plugin-xiaoyuan$/u],
    [{ 'common.build.desktopExtensions': 'forge-plugin-xiaoyuan', [zones]: 'office', ...OFFICE }, 'DESKTOP_CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-xiaoyuan limits forge-plugin-xiaoyuan to networks, but the configuration gives no network zone entries$/u, withoutZoneMechanism(VALUES)],
    [{ ...LISTED, [zones]: 'intranet', ...XIAOYUAN }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-xiaoyuan must list dev, office or both, at most once each$/u],
  ]) {
    // Three come from where the list is read, one from the build's own judgement of the entries; that one needs a
    // configuration without zone entries of its own, since the fixture states them and the package sources.
    const calls = [];
    const refusal = refusalOf(() => build('refused', env, { calls }, base));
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
    repoRoot: root, tag: 'v1.2.3', output: join(out, 'disabled'), document: recordOf(VALUES),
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

  // The repository's own build configuration disables the DOP workbench, experts (still limited to dev), mail and the meeting plugin.
  assert.deepEqual(desktopExtensionsOf(buildConfigOf(TOOL_ROOT)).filter(({ disabled }) => disabled).map(({ directory }) => directory),
    ['forge-plugin-experts', 'forge-plugin-devops-workbench', 'forge-plugin-mail', 'forge-plugin-meeting']);
});

test('a refused Xiaoyuan value is refused by its path, before the first build', (t) => {
  const { root, commit } = sourceRepo(t);
  copyExtensionSources(root);
  const out = temp(t, 'forge-private-xiaoyuan-refused-');
  const builds = { buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers };
  const values = { ...VALUES, ...XIAOYUAN };
  const built = buildEmployeePackage({ repoRoot: root, tag: 'v1.2.3', output: join(out, 'document'), document: recordOf(values), buildConfig: selectionOf(XIAOYUAN_LISTED), ...builds });
  assert.equal(inspectEmployeePackage(built.output).ok, true);
  const calls = [];
  expectCode(() => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, 'refused'),
    document: recordOf({ ...values, 'plugin.xiaoyuan.botName': 'x'.repeat(257) }), buildConfig: selectionOf(XIAOYUAN_LISTED),
    buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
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

test('arguments demand a tag, an output and the configuration document', () => {
  const base = ['--tag', TAG, '--output', 'out'];
  const withDocument = [...base, '--config-json', 'release-config.json'];
  assert.equal(parseArguments(withDocument).configJson, 'release-config.json');
  assert.deepEqual(parseArguments([...withDocument, '--previous-issuer', 'https://old', '--previous-issuer', 'https://older']).previousIssuers, [
    'https://old',
    'https://older',
  ]);
  expectCode(() => parseArguments(['--output', 'out']), 'BAD_ARGUMENT', /--tag is required/);
  expectCode(() => parseArguments(['--tag', TAG]), 'BAD_ARGUMENT', /--output is required/);
  expectCode(() => parseArguments(base), 'BAD_ARGUMENT', /give the release configuration document with --config-json/);
  // The document is the one source. The entries that stood beside it are gone with it: the line
  // file, the environment, the build configuration a rehearsal named, and the options that
  // stated the build's own inputs beside those.
  for (const argument of ['--config', '--config-from-env', '--build-config', '--license', '--companions-npm-registry']) {
    expectCode(() => parseArguments([...withDocument, argument, 'x']), 'BAD_ARGUMENT', new RegExp(`unknown argument ${argument}`));
  }
  expectCode(() => parseArguments([...withDocument, '--config-stdin']), 'BAD_ARGUMENT', /unknown argument --config-stdin/);
  assert.equal(parseArguments(withDocument).privateBuild, 1);
  assert.equal(parseArguments([...withDocument, '--corp', '3']).privateBuild, 3);
  expectCode(() => parseArguments([...withDocument, '--corp', '0']), 'CORP_INVALID');
  expectCode(() => parseArguments([...withDocument, '--corp', 'abc']), 'CORP_INVALID');
  // 9007199254740993 rounds to 9007199254740992 as a Number: refusing it keeps two
  // build numbers from naming one version.
  expectCode(() => parseArguments([...withDocument, '--corp', '9007199254740993']), 'CORP_INVALID');
  expectCode(() => parseArguments([...withDocument, '--corp', '99999999999999999999']), 'CORP_INVALID');
  expectCode(() => parseArguments([...withDocument, '--corp']), 'BAD_ARGUMENT', /--corp requires a value/);
});

test('the configuration list is part of the maker schema, in both directions', () => {
  // The keys the employee build hands the maker are the IAM ones the maker judges, the client
  // secret included: a key the maker refuses could reach no field.
  const judged = new Set([...Object.keys(IAM_PRIVATE_CONFIG), ...SECRET_RELEASE_PATHS]);
  assert.deepEqual(IAM_RELEASE_KEYS.filter((key) => !judged.has(key)), []);
  assert.equal(new Set(IAM_RELEASE_KEYS).size, IAM_RELEASE_KEYS.length);
  // Every key the maker judges comes from the document: the build reads no file of its own.
  assert.deepEqual([...judged].filter((key) => !RELEASE_DOCUMENT_KEYS.includes(key)), []);
  // The client secret has one key. None points at a file that holds it.
  assert.deepEqual(SECRET_RELEASE_PATHS, ['plugin.iam.secrets.clientSecret']);
  // Nothing is left out of the document but the extension list, which the repository's build
  // configuration gives: no key is held back for a packager of its own.
  assert.deepEqual([...new Set(DECLARED_RELEASE_KEYS.filter(({ ci }) => !ci).map(({ namespace }) => namespace))], ['build']);
});

// One valid value for every IAM key. Explicit-endpoint mode is the only form in which the
// issuer and the endpoint keys are all legal, so it is the form that exercises the keys.
const EVERY_KEY = Object.freeze({
  ...Object.fromEntries(Object.entries(VALUES).filter(([key]) => key !== 'plugin.iam.discoveryUrl')),
  'plugin.iam.issuer': 'https://idp-7f3a.corp.example',
  'plugin.iam.authorizationEndpoint': 'https://idp-7f3a.corp.example/authorize-3c8d',
  'plugin.iam.tokenEndpoint': 'https://idp-7f3a.corp.example/token-3c8d',
  'plugin.iam.jwksUri': 'https://idp-7f3a.corp.example/jwks-3c8d',
  'plugin.iam.userInfoEndpoint': 'https://idp-7f3a.corp.example/userinfo-3c8d',
  'plugin.iam.profileFields': 'workNo=work_no,name=pinyin',
  'plugin.iam.redirectPath': '/iam/callback',
  'plugin.iam.gatewayResource': 'heluo-forge-7f3a',
  'plugin.iam.gatewayConsoleUrl': 'https://gw-3e9b.corp.example/console',
  'plugin.iam.gatewayCredentialGuideUrl': 'https://docs-3e9b.corp.example/gateway-guide',
  'plugin.iam.gatewayClaimUrl': 'https://claim-3e9b.corp.example:8080',
  'plugin.iam.defaultModel': 'model-3e9b',
  'plugin.iam.auxiliaryModel': 'aux-model-3e9b',
  'plugin.iam.modelStreamIdleTimeoutMs': '610000',
  'plugin.iam.modelStreamMaxRetries': '2',
  'plugin.iam.maxContextWindow': '262144',
});

const ZONED_GATEWAYS = {
  'plugin.iam.dev.managedModels.baseURL': 'https://dev-api.corp.example/v1',
  'plugin.iam.dev.gatewayConsoleUrl': 'https://dev-console.corp.example/?tab=keys#new',
  'plugin.iam.office.managedModels.baseURL': 'https://office-api.corp.example/api/v1',
  'plugin.iam.office.gatewayConsoleUrl': 'https://office-console.corp.example/keys',
};
const ZONED_OPTIONAL_GATEWAYS = {
  'plugin.iam.dev.gatewayClaimUrl': 'https://dev-claim.corp.example:8080',
  'plugin.iam.office.gatewayClaimUrl': 'https://office-claim.corp.example:8080',
};
const { 'plugin.iam.managedModels.baseURL': singleGateway, ...shared } = VALUES;
const ZONED_IAM = { ...shared, ...ZONED_GATEWAYS };

test('zoned IAM gateways reach the employee file together without a global address', (t) => {
  const { root, commit } = sourceRepo(t);
  const built = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(temp(t, 'forge-zoned-iam-'), 'employee'),
    document: recordOf({ ...ZONED_IAM, 'plugin.iam.dev.managedModels.baseURL': 'https://dev-api.corp.example/v1///' }),
    buildConfig: {}, buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const { iam } = enterpriseConfigOf(built.output).config;
  assert.equal(iam.managedModels, undefined);
  assert.equal(iam.gatewayConsoleUrl, undefined);
  assert.equal(iam.defaultProvider, VALUES['plugin.iam.defaultProvider']);
  for (const zone of ['dev', 'office']) {
    assert.deepEqual(iam[zone], {
      managedModels: { baseURL: ZONED_GATEWAYS[`plugin.iam.${zone}.managedModels.baseURL`] },
      gatewayConsoleUrl: ZONED_GATEWAYS[`plugin.iam.${zone}.gatewayConsoleUrl`],
    });
  }
  assert.doesNotMatch(JSON.stringify(built), /dev-api\.corp|office-console\.corp/u);
});

test('zoned IAM gateways require two complete pairs, exclusive addressing and a network decision', () => {
  const judge = (values) => readReleaseConfiguration({ document: recordOf(values), buildConfig: {} });
  const refuse = (values, path) => {
    const error = refusalOf(() => judge(values));
    assert.equal(error.code, 'CONFIG_INVALID');
    assert.ok(error.message.includes(path), `${path}: ${error.message}`);
    assert.doesNotMatch(error.message, /corp\.example|bad-value/u);
  };
  for (const key of Object.keys(ZONED_GATEWAYS)) {
    refuse({ ...ZONED_IAM, [key]: '' }, key);
    const withUser = new URL(ZONED_GATEWAYS[key]);
    withUser.username = 'bad-value';
    refuse({ ...ZONED_IAM, [key]: withUser.href }, key);
    refuse({ ...ZONED_IAM, [key]: 'http://host.corp.example/v1', 'plugin.iam.allowInsecureHttp': 'false' }, key);
    judge({ ...ZONED_IAM, [key]: 'http://host.corp.example/v1' });
  }
  refuse({ ...ZONED_IAM, 'plugin.iam.office.managedModels.baseURL': 'https://host.corp.example/v1?x' }, 'plugin.iam.office.managedModels.baseURL');
  refuse({ ...ZONED_IAM, 'plugin.iam.managedModels.baseURL': singleGateway }, 'plugin.iam.managedModels.baseURL');
  refuse({ ...ZONED_IAM, 'plugin.iam.gatewayConsoleUrl': 'https://shared.corp.example' }, 'plugin.iam.gatewayConsoleUrl');
  refuse({ ...ZONED_IAM, 'plugin.iam.defaultProvider': '' }, 'plugin.iam.defaultProvider');
  refuse(withoutZoneMechanism(ZONED_IAM), 'common.networkZones.dev');
});

test('every IAM key reaches its field', () => {
  // A declared key needs a sample; adding a key means proving it lands.
  for (const key of IAM_RELEASE_KEYS) {
    assert.equal(typeof (EVERY_KEY[key] ?? VALUES[key] ?? ZONED_GATEWAYS[key] ?? ZONED_OPTIONAL_GATEWAYS[key]), 'string', `${key} has no sample value`);
  }
  const explicit = resolveEmployeeConfig({ record: recordOf(EVERY_KEY) });
  const discovery = resolveEmployeeConfig({ record: recordOf(VALUES) });
  const zoned = resolveEmployeeConfig({ record: recordOf({ ...ZONED_IAM, ...ZONED_OPTIONAL_GATEWAYS }) });
  // The same keys in a release configuration document, which also states the build's license.
  assert.deepEqual(
    readReleaseConfiguration({ document: releaseConfigFromJsonText(JSON.stringify(documentOf({ ...EVERY_KEY, 'common.build.publicLicense': 'UNLICENSED' }))), buildConfig: {} }).config,
    explicit,
  );

  for (const key of IAM_RELEASE_KEYS) {
    const entry = IAM_PRIVATE_CONFIG[key];
    const sample = EVERY_KEY[key] ?? VALUES[key] ?? ZONED_GATEWAYS[key] ?? ZONED_OPTIONAL_GATEWAYS[key];
    const config = (ZONED_GATEWAYS[key] || ZONED_OPTIONAL_GATEWAYS[key]) ? zoned : EVERY_KEY[key] === undefined ? discovery : explicit;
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
  assert.equal(explicit.iam.maxContextWindow, 262144);
  assert.equal(explicit.iam.allowInsecureHttp, true);
  assert.equal(explicit.iam.managedModels.baseURL, VALUES['plugin.iam.managedModels.baseURL']);
  assert.equal(Object.hasOwn(explicit.iam, 'clientSecret'), false);
});

test('a record without an explicit mapping still ships the confirmed work-number claim', () => {
  // Issues #160 and #1182: the enterprise IAM's work-number claim is
  // employeeNumber. A document that omits the mapping used to ship a package
  // where the Xiaoyuan binding finds no workNo, so the build defaults it.
  const defaulted = resolveEmployeeConfig({ record: recordOf(VALUES) });
  assert.deepEqual(defaulted.iam.profileFields, { workNo: 'employeeNumber' });
  // An explicit mapping wins verbatim, and the already-judged snapshot path is
  // never second-guessed.
  const explicit = resolveEmployeeConfig({ record: recordOf(EVERY_KEY) });
  assert.deepEqual(explicit.iam.profileFields, { workNo: 'work_no', name: 'pinyin' });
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
    ['plugin.iam.profileFields', 'dept=department', /plugin\.iam\.profileFields key dept must be one of workNo, name, email, oaAccount, department, departmentPath/],
    ['plugin.iam.profileFields', 'workNo=employeeNumber,workNo=staffNumber', /plugin\.iam\.profileFields lists workNo more than once/],
    ['plugin.iam.redirectPath', 'iam/callback', /plugin\.iam\.redirectPath must start with \//],
    ['plugin.iam.gatewayConsoleUrl', 'not-a-url', /plugin\.iam\.gatewayConsoleUrl must be an https URL/],
    ['plugin.iam.modelStreamIdleTimeoutMs', 'soon', /plugin\.iam\.modelStreamIdleTimeoutMs must be a non-negative integer/],
    ['plugin.iam.modelStreamMaxRetries', '-1', /plugin\.iam\.modelStreamMaxRetries must be a non-negative integer/],
    ['plugin.iam.maxContextWindow', '0', /plugin\.iam\.maxContextWindow must be a positive safe integer/],
    ['plugin.iam.maxContextWindow', '32768', /IAM runtime validation rejected plugin\.iam\.maxContextWindow/],
    ['plugin.iam.maxContextWindow', '-1', /plugin\.iam\.maxContextWindow must be a non-negative integer/],
    ['plugin.iam.maxContextWindow', '256K', /plugin\.iam\.maxContextWindow must be a non-negative integer/],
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
  for (const [key, value, pattern] of refused) {
    const failure = refusalOf(() => resolveEmployeeConfig({ record: recordOf({ ...VALUES, [key]: value }) }));
    assert.equal(failure.code, 'CONFIG_INVALID', failure.message);
    assert.match(failure.message, pattern);
    // Refused by name: neither the value nor its first line is repeated, in the message or in the details.
    const said = `${failure.message} ${JSON.stringify(failure.details ?? null)}`;
    for (const part of [value, value.split('\n')[0]]) assert.equal(said.includes(part), false, `${key}: the refusal repeats its value`);
  }
  // plugin.iam.gatewayConsoleUrl accepts SPA hash routes and query parameters from HELUO_RELEASE_CONFIG.
  const spaConsole = 'https://gw-3e9b.corp.example/console?tab=keys#/tokens';
  const withSpaConsole = resolveEmployeeConfig({ record: recordOf({ ...VALUES, 'plugin.iam.gatewayConsoleUrl': spaConsole }) });
  assert.equal(withSpaConsole.iam.gatewayConsoleUrl, spaConsole);
  // Userinfo in gatewayConsoleUrl is still refused.
  expectCode(
    () => resolveEmployeeConfig({ record: recordOf({ ...VALUES, 'plugin.iam.gatewayConsoleUrl': ['https://', 'user:pass', '@gw-3e9b.corp.example/console'].join('') }) }),
    'CONFIG_INVALID',
    /plugin\.iam\.gatewayConsoleUrl must be an https URL/,
  );
  // plugin.iam.gatewayCredentialGuideUrl accepts SPA hash routes and query parameters and refuses userinfo.
  const spaGuide = 'https://docs-3e9b.corp.example/guide?section=key#/create';
  const withSpaGuide = resolveEmployeeConfig({ record: recordOf({ ...VALUES, 'plugin.iam.gatewayCredentialGuideUrl': spaGuide }) });
  assert.equal(withSpaGuide.iam.gatewayCredentialGuideUrl, spaGuide);
  expectCode(
    () => resolveEmployeeConfig({ record: recordOf({ ...VALUES, 'plugin.iam.gatewayCredentialGuideUrl': ['https://', 'user:pass', '@docs-3e9b.corp.example/guide'].join('') }) }),
    'CONFIG_INVALID',
    /plugin\.iam\.gatewayCredentialGuideUrl must be an https URL/,
  );
  // A client secret only belongs to confidential authentication.
  expectCode(() => resolveEmployeeConfig({ record: recordOf({ ...VALUES, 'plugin.iam.authMode': 'public' }) }), 'CONFIG_INVALID',
    /plugin\.iam\.secrets\.clientSecret is only valid with plugin\.iam\.authMode=confidential/u);
  // Without the insecure opt-in an HTTP gateway is refused.
  expectCode(
    () => resolveEmployeeConfig({ record: recordOf({ ...VALUES, 'plugin.iam.allowInsecureHttp': 'false', 'plugin.iam.managedModels.baseURL': 'http://gw-3e9b.corp.example/v1' }) }),
    'CONFIG_INVALID',
    /plugin\.iam\.managedModels\.baseURL must be an https URL/,
  );
  // Nothing handed over: there is no key to judge, and the first required one is named.
  expectCode(() => resolveEmployeeConfig({}), 'CONFIG_INVALID', /plugin\.iam\.authMode is required/u);
  // A blank value means the key is not set: it is neither an error nor a configuration.
  const blank = resolveEmployeeConfig({ record: recordOf({ ...VALUES, 'plugin.iam.gatewayResource': '   ', 'plugin.iam.defaultModel': '', 'plugin.iam.auxiliaryModel': '   ' }) });
  assert.equal(blank.iam.gatewayResource, undefined);
  assert.equal(blank.iam.defaultModel, undefined);
  assert.equal(blank.iam.auxiliaryModel, undefined);
});

test('the authentication mode is stated, never defaulted', () => {
  // A missing mode used to build a public-auth employee package without a word.
  const {
    'plugin.iam.authMode': _mode, 'plugin.iam.clientAuthMethod': _method, 'plugin.iam.clientSecretRef': _ref, 'plugin.iam.secrets.clientSecret': _secret,
    ...withoutMode
  } = VALUES;
  expectCode(() => resolveEmployeeConfig({ record: recordOf(withoutMode) }), 'CONFIG_INVALID', /plugin\.iam\.authMode is required: public or confidential/);
  // Stating public keeps the patch as it was: no authMode line, which is the plugin's own default.
  const stated = resolveEmployeeConfig({ record: recordOf({ ...withoutMode, 'plugin.iam.authMode': 'public' }) });
  assert.equal(Object.hasOwn(stated.iam, 'authMode'), false);
  // An unset secret arrives empty from the workflow: that is a missing key, not a value.
  expectCode(() => resolveEmployeeConfig({ record: recordOf({ ...VALUES, 'plugin.iam.authMode': '' }) }), 'CONFIG_INVALID', /plugin\.iam\.authMode is required/);
  // Requiredness is the declaration's, not a special case for one key.
  const { 'plugin.iam.clientId': _clientId, ...withoutClientId } = VALUES;
  assert.equal(IAM_PRIVATE_CONFIG['plugin.iam.clientId'].required, true);
  expectCode(() => resolveEmployeeConfig({ record: recordOf(withoutClientId) }), 'CONFIG_INVALID', /plugin\.iam\.clientId is required/);
});

test('an issuer alone cannot complete a login; the explicit endpoints make it one', () => {
  const { 'plugin.iam.discoveryUrl': _discovery, ...withoutDiscovery } = VALUES;
  expectCode(() => resolveEmployeeConfig({ record: recordOf(withoutDiscovery) }), 'CONFIG_INVALID', /plugin\.iam\.issuer is required when plugin\.iam\.discoveryUrl is not set/);
  // Issuer without the endpoints is incomplete.
  expectCode(() => resolveEmployeeConfig({ record: recordOf({ ...withoutDiscovery, 'plugin.iam.issuer': 'https://idp-7f3a.corp.example' }) }), 'CONFIG_INVALID', /IAM login is incomplete/);
  // The keys the explicit-endpoint mode requires are ordinary keys of the document.
  const explicit = resolveEmployeeConfig({
    record: recordOf({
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

test('a key no declaration knows is refused from the document, by what it was written as', (t) => {
  // A leaf of a section the document has is named by its path: a misspelt one, and the key that
  // used to point at a file holding the client secret, which is retired.
  for (const key of ['plugin.iam.discoveryUr', 'plugin.iam.secrets.clientSecretFile', 'common.desktop.updateUrls']) {
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), false);
    const unknown = refusalOf(() => readReleaseConfiguration({ configJson: writeDocument(t, VALUES, { text: withLeaves(documentTextOf(VALUES), { [key]: 'x' }) }) }));
    assert.equal(unknown.code, 'CONFIG_UNKNOWN_KEY', unknown.message);
    assert.match(unknown.message, new RegExp(`^unknown configuration key in the release configuration: ${key.replaceAll('.', '\\.')}`));
  }
  // A section the document does not have is named as such: the Gitee keys are retired with it.
  for (const section of ['plugin.gitee', 'plugin.nothing']) {
    const unknown = refusalOf(() => readReleaseConfiguration({ configJson: writeDocument(t, VALUES, { text: withLeaves(documentTextOf(VALUES), { [`${section}.host`]: 'x' }) }) }));
    assert.equal(unknown.code, 'CONFIG_UNKNOWN_KEY', unknown.message);
    assert.match(unknown.message, new RegExp(`^unknown configuration key in the release configuration: ${section.replaceAll('.', '\\.')} is not a section of plugin`));
  }
});

test('skills-manager allows omitting all Nacos keys when listed, enforces completeness when started, and delivers config + secrets via unified carriers', (t) => {
  const { root, commit } = sourceRepo(t);
  copyExtensionSources(root);
  const out = temp(t, 'forge-employee-skills-manager-');
  const zones = {
    'common.networkZones.dev': 'http://devops-dev.corp.example',
    'common.networkZones.office': 'http://devops-oa.corp.example',
  };
  const buildWith = (name, extra, base = VALUES) => {
    const buildConfig = selectionOf(extra);
    const documentValues = Object.fromEntries(Object.entries(extra).filter(([key]) => !Object.hasOwn(buildConfig, key)));
    return buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(out, name),
      document: recordOf({ ...base, ...documentValues }),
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

  // Configuring Nacos without common.networkZones is refused before any build runs. The package
  // sources need the zone entries as well, so a package without them has neither.
  expectCode(
    () => buildWith('missing-network-zones', SKILLS_MANAGER_LISTED, withoutZoneMechanism(VALUES)),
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

test('the cloud docs plugin is carried when the list names it: connections in the unified file, APPKEYs in the secrets manifest, six keys required and judged by path', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-docs-');
  copyExtensionSources(root);
  const rules = { 'common.networkZones.dev': 'http://devops.corp.example', 'common.networkZones.office': 'http://devopsbg.corp.example' };
  const base = { ...VALUES, ...rules };
  const build = (name, env, baseValues = base, secrets) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name), document: recordOf({ ...baseValues, ...env }),
    ...(secrets === undefined ? {} : { secrets }),
    buildConfig: selectionOf(env),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const zones = desktopExtensionZonesPath('forge-plugin-wps');
  const listed = { 'common.build.desktopExtensions': 'forge-plugin-wps' };

  // Both networks: six keys; the unified file carries the site and app id per network, the two
  // APPKEYs travel only in the secrets manifest under docs_dev_app_key / docs_office_app_key.
  const full = build('both', { ...listed, ...DOCS });
  assert.deepEqual(full.packages.map(({ role }) => role), ['enterprise', 'docs']);
  assert.deepEqual(enterpriseConfigOf(full.output).config.docs, {
    dev: { ksoBaseUrl: DOCS['plugin.docs.dev.ksoBaseUrl'], appId: DOCS['plugin.docs.dev.appId'] },
    office: { ksoBaseUrl: DOCS['plugin.docs.office.ksoBaseUrl'], appId: DOCS['plugin.docs.office.appId'] },
  });
  assert.deepEqual(full.deliveredSecrets, ['iam.clientSecret', 'docs.dev.appKey', 'docs.office.appKey']);
  assert.deepEqual(readSecretsDelivery(full.output).entries.map(({ ref }) => ref), [VALUES['plugin.iam.clientSecretRef'], 'docs_dev_app_key', 'docs_office_app_key']);
  for (const file of [ENTERPRISE_CONFIG_FILE, EMPLOYEE_MANIFEST_FILE]) {
    const text = readFileSync(join(full.output, file), 'utf8');
    for (const key of DOCS_SECRETS) assert.equal(text.includes(DOCS[key]), false, `${key} is not in ${file}`);
  }
  assert.equal(inspectEmployeePackage(full.output).ok, true);

  // Listed with no keys at all: all six are named before anything is built.
  expectCode(() => build('missing', { ...listed }), 'CONFIG_INVALID',
    /^deploy\/build\.json: build\.desktopExtensions lists forge-plugin-wps, so its 6 keys are required; not set: plugin\.docs\.dev\.ksoBaseUrl, plugin\.docs\.dev\.appId, plugin\.docs\.dev\.secrets\.appKey, plugin\.docs\.office\.ksoBaseUrl, plugin\.docs\.office\.appId, plugin\.docs\.office\.secrets\.appKey$/u);

  // Limited to the office network: three keys; a missing office APPKEY is named by its path. The
  // dev keys, even when written, are scoped out and never reach the package.
  const officeOnly = Object.fromEntries(Object.entries(DOCS).filter(([key]) => key.startsWith('plugin.docs.office.')));
  const office = build('office', { ...listed, [zones]: 'office', ...officeOnly });
  assert.deepEqual(enterpriseConfigOf(office.output).config.docs, {
    office: { ksoBaseUrl: DOCS['plugin.docs.office.ksoBaseUrl'], appId: DOCS['plugin.docs.office.appId'] },
  });
  assert.deepEqual(office.deliveredSecrets, ['iam.clientSecret', 'docs.office.appKey']);
  const withoutOfficeKey = { ...officeOnly };
  delete withoutOfficeKey['plugin.docs.office.secrets.appKey'];
  expectCode(() => build('missing-office-key', { ...listed, [zones]: 'office', ...withoutOfficeKey }), 'CONFIG_INVALID',
    /lists forge-plugin-wps, so its 3 keys are required; not set: plugin\.docs\.office\.secrets\.appKey$/u);
  const withDevExtra = build('office-with-dev', { ...listed, [zones]: 'office', ...DOCS });
  assert.deepEqual(enterpriseConfigOf(withDevExtra.output).config.docs, enterpriseConfigOf(office.output).config.docs);

  // The APPKEY may also be handed over as a delivered secret beside the document's keys.
  const { 'plugin.docs.dev.secrets.appKey': devKey, 'plugin.docs.office.secrets.appKey': officeKey, ...connections } = DOCS;
  const handed = build('handed', { ...listed, ...connections }, base, [
    { plugin: '@heluo/forge-plugin-wps', namespace: 'docs', field: 'dev.appKey', value: devKey },
    { plugin: '@heluo/forge-plugin-wps', namespace: 'docs', field: 'office.appKey', value: officeKey },
  ]);
  assert.deepEqual(handed.deliveredSecrets, full.deliveredSecrets);
  assert.deepEqual(readSecretsDelivery(handed.output).entries.map(({ ref }) => ref), [VALUES['plugin.iam.clientSecretRef'], 'docs_dev_app_key', 'docs_office_app_key']);

  // Without the network zone entries a listed docs package is refused (CONFIG_INVALID) rather
  // than carrying connections whose network the installer can never select.
  expectCode(() => build('no-zones', { ...listed, ...DOCS }, withoutZoneMechanism(base)), 'CONFIG_INVALID',
    /plugin\.docs requires common\.networkZones\.dev and common\.networkZones\.office/u);

  // Unlisted: no docs package, no docs config and no docs secrets even if the keys are written.
  const unlisted = build('unlisted', DOCS);
  assert.deepEqual(unlisted.packages.map(({ role }) => role), ['enterprise']);
  assert.equal(Object.hasOwn(enterpriseConfigOf(unlisted.output).config, 'docs'), false);
  assert.deepEqual(unlisted.deliveredSecrets, ['iam.clientSecret']);
});

test('mail extension validates required HTTPS webmailUrl and lowercase emailDomain and omits them when unlisted', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-mail-');
  copyExtensionSources(root);
  const base = { ...VALUES, 'common.networkZones.dev': 'http://devops.corp.example', 'common.networkZones.office': 'http://devopsbg.corp.example' };
  const build = (name, env) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name), document: recordOf({ ...base, ...env }),
    buildConfig: selectionOf(env),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const listed = { 'common.build.desktopExtensions': 'forge-plugin-mail' };

  const full = build('mail-full', { ...listed, ...MAIL });
  assert.deepEqual(full.packages.map(({ role }) => role), ['enterprise', 'mail']);
  assert.deepEqual(enterpriseConfigOf(full.output).config.mail, {
    webmailUrl: MAIL['plugin.mail.webmailUrl'],
    emailDomain: MAIL['plugin.mail.emailDomain'],
  });
  assert.equal(full.configKeys.includes('mail'), true);

  // Missing keys refused.
  expectCode(() => build('mail-missing', listed), 'CONFIG_INVALID',
    /lists forge-plugin-mail, so its keys are required; not set: plugin\.mail\.webmailUrl, plugin\.mail\.emailDomain/u);

  // Plain HTTP rejected.
  expectCode(() => build('mail-http', { ...listed, 'plugin.mail.webmailUrl': 'http://mail.corp.example', 'plugin.mail.emailDomain': 'corp.example' }),
    'CONFIG_INVALID', /invalid mail configuration: webmailUrl/u);

  // Invalid domain rejected.
  expectCode(() => build('mail-bad-domain', { ...listed, 'plugin.mail.webmailUrl': 'https://mail.corp.example', 'plugin.mail.emailDomain': '@corp.example' }),
    'CONFIG_INVALID', /invalid mail configuration: emailDomain/u);

  // Unlisted omits config.mail even when keys are present.
  const unlisted = build('mail-unlisted', MAIL);
  assert.deepEqual(unlisted.packages.map(({ role }) => role), ['enterprise']);
  assert.equal(Object.hasOwn(enterpriseConfigOf(unlisted.output).config, 'mail'), false);
});

test('the meeting plugin is carried when the list names it: its one address in the unified file, required and judged by path, with no credential and no zone entry of its own', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-meeting-');
  copyExtensionSources(root);
  const build = (name, env, baseValues = VALUES) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name), document: recordOf({ ...baseValues, ...env }),
    buildConfig: selectionOf(env),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const listed = { 'common.build.desktopExtensions': 'forge-plugin-meeting' };
  const address = MEETING['plugin.meeting.serverUrl'];
  const required = /^deploy\/build\.json: build\.desktopExtensions lists forge-plugin-meeting, so its key is required; not set: plugin\.meeting\.serverUrl$/u;

  // Listed with its key: the package carries the plugin in both networks, and the unified file
  // carries the address as it was written. The meeting service proves no one, so nothing is delivered as a secret.
  const full = build('full', MEETING_LISTED);
  assert.deepEqual(full.packages.map(({ role, networkZones }) => [role, networkZones]), [['enterprise', undefined], ['meeting', undefined]]);
  assert.deepEqual(enterpriseConfigOf(full.output).config.meeting, { serverUrl: address });
  assert.deepEqual(full.deliveredSecrets, ['iam.clientSecret']);
  assert.equal(inspectEmployeePackage(full.output).ok, true);

  // Listed without its key, or with a blank one: named before anything is built.
  expectCode(() => build('missing', listed), 'CONFIG_INVALID', required);
  expectCode(() => build('blank', { ...listed, 'plugin.meeting.serverUrl': '  ' }), 'CONFIG_INVALID', required);

  // An address the plugin would refuse at load time is refused here, by its path: the service's
  // root is where its own page lives, so a room, a query or a fragment is not an address.
  for (const [name, bad] of [['room', `${address}/room`], ['query', `${address}/?roomId=ABC-123-DEF`], ['fragment', `${address}#top`]]) {
    expectCode(() => build(name, { ...listed, 'plugin.meeting.serverUrl': bad }), 'CONFIG_INVALID', /^invalid meeting configuration: serverUrl$/u);
  }
  // Read as the plugin reads it: a lone slash is the root.
  const rooted = build('rooted', { ...listed, 'plugin.meeting.serverUrl': `${address}/` });
  assert.deepEqual(enterpriseConfigOf(rooted.output).config.meeting, { serverUrl: address });

  // Limited to a network: the package says so and the same address travels; a zone without the
  // zone entries is refused, as the installer could never decide where it is.
  const zones = desktopExtensionZonesPath('forge-plugin-meeting');
  const rules = { 'common.networkZones.dev': 'http://devops.corp.example', 'common.networkZones.office': 'http://devopsbg.corp.example' };
  const office = build('office', { ...listed, [zones]: 'office', ...MEETING, ...rules });
  assert.deepEqual(office.packages.map(({ role, networkZones }) => [role, networkZones]), [['enterprise', undefined], ['meeting', ['office']]]);
  assert.deepEqual(enterpriseConfigOf(office.output).config.meeting, { serverUrl: address });
  expectCode(() => build('no-zones', { ...listed, [zones]: 'office', ...MEETING }, withoutZoneMechanism(VALUES)), 'DESKTOP_CONFIG_INVALID',
    /^deploy\/build\.json: build\.extensionZones\.forge-plugin-meeting limits forge-plugin-meeting to networks, but the configuration gives no network zone entries$/u);

  // Unlisted: no meeting package and no meeting section, even if the key is written.
  const unlisted = build('unlisted', MEETING);
  assert.deepEqual(unlisted.packages.map(({ role }) => role), ['enterprise']);
  assert.equal(Object.hasOwn(enterpriseConfigOf(unlisted.output).config, 'meeting'), false);
});
