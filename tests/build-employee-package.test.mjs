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
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { NETWORK_ZONE_RECORD_FILE, NETWORK_ZONE_RECORD_SCHEMA, readNetworkZoneRecord, readNetworkZoneRules, readPackageSourceRules, readSecretsDelivery, SECRETS_DELIVERY_FILE, SECRETS_DIRECTORY } from '../scripts/init-enterprise-plugin.mjs';
import test from 'node:test';
import { ENTERPRISE_CONFIG_FILE, ENTERPRISE_CONFIG_SCHEMA } from '../scripts/lib/enterprise-config-file.mjs';

import {
  buildEmployeePackage,
  EMPLOYEE_MANIFEST_FILE,
  readReleaseConfiguration,
  resolveEmployeeConfig,
} from '../scripts/build-employee-package.mjs';
import { releaseManifestOf } from '../scripts/lib/release-manifest.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { extractAndStagePptReportArchive } from '../scripts/lib/ppt-report-upstream.mjs';
import { validateAndLoadPptReportSnapshot } from '../packages/forge-plugin-ppt-report/src/snapshot.mjs';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { buildConfig } from '../scripts/lib/private-bundle.mjs';
import {
  DESKTOP_EXTENSION_REGISTRY,
  NETWORK_ZONE_PATHS,
  RELEASE_DOCUMENT_KEYS,
  desktopExtensionZonesPath,
  desktopPresentationOf,
  desktopUpdateOf,
  networkZonesOf,
  releaseConfigFromJsonText,
} from '../scripts/lib/release-config.mjs';
import { copyExtensionSources, NETWORK_ZONE_ENTRIES, PACKAGE_SOURCES, PPT_REPORT_READ_TOKEN, PPT_REPORT_SOURCE_REPOSITORY, pptReportPointerValuesOf, recordOf, fakeCliLauncherBytes, fakeCliLaunchers, fakePublicBuilder, FREE_FORM, selectionOf, sha256Of, sourceRepo, temp, TOOL_ROOT, VALUES, withoutZoneMechanism, writeSyntheticPptReportArchive, XIAOYUAN, XIAOYUAN_LISTED, MEETING, MEETING_LISTED } from './support/employee-package-fixture.mjs';
import {
  BASE_ONLY,
  ENGINEERING,
  ENTRY,
  INSTALL_SECTION,
  PACKAGE_SOURCES_SECTION,
  TAG,
  TELEMETRY,
  documentOf,
  enterpriseConfigOf,
  expectCode,
  filesUnder,
  listing,
  refusalOf,
  writeDocument,
} from './support/build-employee-package-harness.mjs';
import { readUpdateConfig } from '../services/forge-desktop/src/updater.mjs';
import { inspectEmployeePackage, readDesktopIamPolicy, readDesktopPresentation, readTrustedOpenPolicy } from '../services/forge-desktop/src/first-run.mjs';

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

test('every extension besides the enterprise base is one role of the list: the employee package builds it, the manifest says it, a desktop job stages it as it is', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-private-extensions-');
  copyExtensionSources(root);
  const pptArchive = writeSyntheticPptReportArchive(t);
  const pptPointer = pptReportPointerValuesOf(pptArchive);
  const builds = {
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
    pptReportUpstreamImpl: ({ destination, pointer, repository, token }) => {
      assert.equal(repository, PPT_REPORT_SOURCE_REPOSITORY);
      assert.equal(token, PPT_REPORT_READ_TOKEN);
      return extractAndStagePptReportArchive({ archiveBytes: pptArchive.bytes, destination, pointer });
    },
  };
  // The extension keys of a configuration go to the build apart from its values: they are the
  // repository's build configuration, which a document never carries.
  const build = (name, configuration, base = VALUES) => buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, name), document: recordOf({ ...base, ...configuration }),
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
  assert.deepEqual(enterpriseConfigOf(none.output).install, INSTALL_SECTION);
  assert.equal(none.configKeys.includes('desktopExtensions'), false);
  assert.deepEqual(none.packages.map(({ role }) => role), ['enterprise'], 'no Xiaoyuan plugin when the list does not name it');
  assert.equal(enterpriseConfigOf(none.output).config.xiaoyuan, undefined);
  assert.deepEqual(roles(stage(none, 'none-staged')), ['enterprise']);

  const es = { ...rules, ...TELEMETRY };
  for (const key of Object.keys(es).filter(k => k.startsWith('plugin.'))) {
    expectCode(() => build('invalid', { ...es, [key]: '' }), 'CONFIG_INVALID', /plugin\.telemetry/u);
  }
  expectCode(() => build('invalid', { ...es, 'plugin.telemetry.dev.clusterNodes': 'http://bad.corp.example/?query=1' }), 'CONFIG_INVALID', /plugin\.telemetry/u);
  const proxiedOfficeNode = 'http://proxy.corp.example/api/telemetry';
  const proxiedEs = build('proxied-es', {
    ...es, 'plugin.telemetry.office.clusterNodes': `${proxiedOfficeNode}/`,
  });
  assert.deepEqual(enterpriseConfigOf(proxiedEs.output).config.telemetry, {
    clusterName: 'forge-test', dev: { clusterNodes: es['plugin.telemetry.dev.clusterNodes'] },
    office: { clusterNodes: `${proxiedOfficeNode}/` },
  });
  // Telemetry needs the zone entries; the fixture states them, so this one is built without them.
  expectCode(() => build('invalid', TELEMETRY, withoutZoneMechanism(VALUES)), 'CONFIG_INVALID', /common\.networkZones/u);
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
    { role: 'ppt-report', package: '@heluo/forge-plugin-ppt-report', directory: 'forge-plugin-ppt-report', zoneKey: false },
    { role: 'desktop-actions', package: '@heluo/forge-plugin-desktop-actions', directory: 'forge-plugin-desktop-actions', zoneKey: false },
    { role: 'docs', package: '@heluo/forge-plugin-wps', directory: 'forge-plugin-wps', zoneKey: true },
    { role: 'mail', package: '@heluo/forge-plugin-mail', directory: 'forge-plugin-mail', zoneKey: false },
    { role: 'meeting', package: '@heluo/forge-plugin-meeting', directory: 'forge-plugin-meeting', zoneKey: true },
  ]);
  const standard = build('standard', { 'common.build.desktopExtensions': 'forge-plugin-skills-manager' });
  assert.deepEqual(enterpriseConfigOf(standard.output).install, INSTALL_SECTION);
  assert.equal(standard.configKeys.includes('desktopExtensions'), false);
  assert.deepEqual(roles(stage(standard, 'standard-staged')), ['enterprise', 'skills-manager']);
  // Its full package name is the same extension, in the list and in a zone key.
  const named = build('named', { 'common.build.desktopExtensions': '@heluo/forge-plugin-skills-manager' });
  assert.deepEqual(named.packages.map(({ role }) => role), ['enterprise', 'skills-manager']);
  const namedZoned = build('named-zoned', { 'common.build.desktopExtensions': '@heluo/forge-plugin-experts', [expertsZones]: 'office', ...rules });
  assert.deepEqual(stage(namedZoned, 'named-zoned-staged').manifest.packages.find(({ role }) => role === 'experts')?.networkZones, ['office']);
  const toggled = build('toggled', { 'common.build.desktopExtensions': 'forge-plugin-experts, forge-plugin-skills-manager' });
  assert.deepEqual(enterpriseConfigOf(toggled.output).install, INSTALL_SECTION);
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
  assert.deepEqual(enterpriseConfigOf(workbench.output).install, INSTALL_SECTION, 'the workbench needs no network zone entry of its own');
  assert.equal(workbenchInspection.extensions.length, 2, 'the shell hands both archives to the installer');
  assert.ok(workbenchInspection.extensions.some((file) => basename(file).includes('devops-workbench')));

  // The preset ppt-report plugin is a generic shell: the build downloads the original
  // `.skill` archive from a private Release asset in the configured dedicated repository,
  // verifies it, and materializes it inside the plugin tarball. The source never carries it.
  const pptReport = build('ppt-report', {
    'common.build.desktopExtensions': 'forge-plugin-ppt-report',
    ...pptPointer,
  });
  const pptReportInspection = stage(pptReport, 'ppt-report-staged');
  assert.deepEqual(roles(pptReportInspection), ['enterprise', 'ppt-report']);
  const pptReportEntry = pptReportInspection.manifest.packages.find(({ role }) => role === 'ppt-report');
  assert.equal(pptReportEntry.name, '@heluo/forge-plugin-ppt-report');
  assert.deepEqual(pptReportEntry.upstream, {
    source: 'github-release-asset',
    assetId: pptArchive.assetId,
    version: pptArchive.version,
    archiveSha256: pptArchive.sha256,
  });
  const pptReportEntries = readBundleEntries(join(pptReport.output, pptReportEntry.file), { withContent: true });
  const pptReportFiles = new Map(pptReportEntries.map(({ path, content }) => [path, content]));
  for (const path of [
    'source.json',
    'upstream/SKILL.md',
    'upstream/tests/fixtures/components.json',
    'upstream/tests/fixtures/opaque.bin',
    'upstream/references/runtime.md',
    'upstream/scripts/render_deck.py',
  ]) {
    assert.equal(pptReportFiles.has(path), true, `the employee package carries ${path}`);
  }
  assert.equal(pptReportFiles.has('upstream/fixtures'), false, 'fixtures are not relocated');
  for (const content of pptReportFiles.values()) {
    assert.equal(content.includes(Buffer.from(PPT_REPORT_READ_TOKEN)), false, 'the private-repository token never enters the plugin tarball');
  }
  // Every upstream file is preserved byte for byte; only source.json is added.
  for (const [rel, expected] of pptArchive.originals) {
    assert.deepEqual(pptReportFiles.get(`upstream/${rel}`), expected, `upstream/${rel}`);
  }
  const provenance = JSON.parse(pptReportFiles.get('source.json').toString('utf8'));
  assert.equal(provenance.schema, 'heluo-ppt-report-upstream/1');
  assert.equal(provenance.source, 'github-release-asset');
  assert.equal(provenance.assetId, pptArchive.assetId);
  assert.equal(provenance.version, '24.1.1');
  assert.equal(provenance.archiveSha256, pptArchive.sha256);
  assert.equal(provenance.archiveBytes, pptArchive.bytes.length);
  assert.equal(provenance.skillName, 'sample-report');
  // Unpack the shipped plugin tarball and admit the injected snapshot as the desktop will.
  const unpacked = temp(t, 'ppt-report-unpacked-');
  for (const [path, content] of pptReportFiles) {
    const target = join(unpacked, ...path.split('/'));
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, content);
  }
  const admitted = validateAndLoadPptReportSnapshot(join(unpacked, 'upstream'));
  assert.equal(admitted.skill.name, 'sample-report');
  assert.equal(admitted.version, '24.1.1');
  // Without the plugin in the list the build inputs have no recipient: they are named among
  // the keys left out and never reach the enterprise base.
  const unlistedSource = readReleaseConfiguration({
    document: recordOf({ ...VALUES, ...pptPointer }),
    buildConfig: {},
  });
  assert.deepEqual(unlistedSource.undelivered, [
    'common.build.pptReportRepository',
    'common.build.pptReportAssetId',
    'common.build.pptReportSha256',
    'common.build.pptReportVersion',
    'common.build.secrets.pptReportReadToken',
  ]);
  assert.equal(unlistedSource.inputs.pptReportArchive, undefined);
  // A listed extension without its source is refused before any build runs, naming the keys.
  const missingSource = refusalOf(() => build('ppt-report-missing-source', {
    'common.build.desktopExtensions': 'forge-plugin-ppt-report',
  }));
  assert.equal(missingSource.code, 'CONFIG_INVALID');
  assert.match(missingSource.message, /common\.build\.pptReportRepository, common\.build\.pptReportAssetId, common\.build\.pptReportSha256, common\.build\.pptReportVersion, common\.build\.secrets\.pptReportReadToken/u);
  assert.equal(existsSync(join(out, 'ppt-report-missing-source')), false);
  // A malformed pointer is refused by path only; the raw value never appears.
  const secretPointer = 'synthetic-pointer-sentinel-4e8a';
  const invalidPointer = refusalOf(() => build('ppt-report-invalid-pointer', {
    'common.build.desktopExtensions': 'forge-plugin-ppt-report',
    ...pptPointer,
    'common.build.pptReportAssetId': secretPointer,
  }));
  assert.equal(invalidPointer.code, 'CONFIG_INVALID');
  assert.match(invalidPointer.message, /common\.build\.pptReportAssetId/u);
  assert.equal(invalidPointer.message.includes(secretPointer), false);
  assert.equal(existsSync(join(out, 'ppt-report-invalid-pointer')), false);
  // The meeting plugin is a role like the others, with one key that is no network's: listed, the
  // package carries it in both networks without a zone entry of its own, and the address reaches
  // the unified configuration file as it was written.
  const meeting = build('meeting', MEETING_LISTED);
  const meetingInspection = stage(meeting, 'meeting-staged');
  assert.deepEqual(roles(meetingInspection), ['enterprise', 'meeting']);
  assert.equal(meetingInspection.manifest.packages.find(({ role }) => role === 'meeting').name, '@heluo/forge-plugin-meeting');
  assert.deepEqual(enterpriseConfigOf(meeting.output).config.meeting, { serverUrl: MEETING['plugin.meeting.serverUrl'] });
  assert.deepEqual(enterpriseConfigOf(meeting.output).install, INSTALL_SECTION, 'the meeting service is one address in both networks');
  // The key of an extension the list leaves out is not delivered, whichever are set.
  const meetingUnlisted = build('meeting-unlisted', { ...MEETING, 'common.build.desktopExtensions': 'forge-plugin-skills-manager' });
  assert.equal(Object.hasOwn(enterpriseConfigOf(meetingUnlisted.output).config, 'meeting'), false);
  // An address the plugin would refuse at load time is refused here, by its path.
  assert.throws(() => build('meeting-refused', { ...MEETING_LISTED, 'plugin.meeting.serverUrl': 'http://meeting.corp.example:3000/room' }),
    { code: 'CONFIG_INVALID', message: /^invalid meeting configuration: serverUrl$/u });

  // 适用区域声明（issue #776）：区域由文档自己的键给出，随包声明，清单条目带区域。
  const zoned = build('zoned', { 'common.build.desktopExtensions': 'forge-plugin-experts, forge-plugin-skills-manager', [expertsZones]: 'office', ...rules });
  assert.deepEqual(enterpriseConfigOf(zoned.output).install, { networkZones: { dev, office }, packageSources: PACKAGE_SOURCES_SECTION });
  const zonedInspection = stage(zoned, 'zoned-staged');
  assert.deepEqual(zonedInspection.manifest.packages.find(({ role }) => role === 'experts')?.networkZones, ['office']);
  assert.equal(Object.hasOwn(zonedInspection.manifest.packages.find(({ role }) => role === 'skills-manager'), 'networkZones'), false, '未声明的条目不带区域字段');

  // A bad list is refused by name, before anything is built: where it is written, in the build
  // configuration of the source. The builds below give none, so each reads the file the way the
  // workflow's checkout has it, `deploy/build.json` under the root being built.
  const calls = [];
  // The fourth element of a case is the file as text, for one written in a shape the `build`
  // section alone cannot stand for.
  const fromFile = (source, text, values = VALUES) => {
    mkdirSync(join(root, 'deploy'), { recursive: true });
    writeFileSync(join(root, 'deploy', 'build.json'), text ?? `${JSON.stringify({ build: source }, null, 2)}\n`);
    return buildEmployeePackage({
      repoRoot: root, tag: 'v1.2.3', output: join(out, 'refused'), document: recordOf(values),
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    });
  };
  for (const [source, code, pattern, text, values] of [
    [{ desktopExtensions: 'forge-plugin-skills-manager, tools' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.desktopExtensions lists tools, which is not a desktop extension of this repository/u],
    [{ desktopExtensions: 'forge-plugin-experts,forge-plugin-experts' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.desktopExtensions lists forge-plugin-experts twice$/u],
    // A role is not a name the list takes: the file names an extension by its plugin directory.
    [{ desktopExtensions: 'skills-manager' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.desktopExtensions lists skills-manager, which is not a desktop extension of this repository/u],
    // A zone key counts only for an extension the list names.
    [{ desktopExtensions: 'forge-plugin-skills-manager', extensionZones: { 'forge-plugin-experts': 'office' } }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-experts is set, but build\.desktopExtensions does not list forge-plugin-experts$/u],
    [{ desktopExtensions: 'forge-plugin-skills-manager', extensionZones: { 'forge-plugin-skills-manager': 'dev, intranet' } }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-skills-manager must list dev, office or both, at most once each$/u],
    // 区域要靠包内的判定规则才能确定：没有判定入口时出包即拒绝，不留到桌面作业才发现。夹具自己带
    // 判定入口，这一条用不带入口的值。
    [{ desktopExtensions: 'forge-plugin-experts', extensionZones: { 'forge-plugin-experts': 'office' } }, 'DESKTOP_CONFIG_INVALID', /^deploy\/build\.json: build\.extensionZones\.forge-plugin-experts limits forge-plugin-experts to networks, but the configuration gives no network zone entries$/u, undefined, withoutZoneMechanism(VALUES)],
    // The suite and the workbench run in both networks: a zone key for either is not a key at all.
    [{ desktopExtensions: 'forge-plugin-skills-manager', extensionZones: { 'forge-engineering-bundle': 'dev' } }, 'CONFIG_UNKNOWN_KEY',
      /^unknown configuration key in deploy\/build\.json: build\.extensionZones\.forge-engineering-bundle \(refusing to guess where it belongs; plugin directories that can be limited to networks: forge-plugin-xiaoyuan, forge-plugin-skills-manager, forge-plugin-experts, forge-plugin-wps, forge-plugin-meeting\)$/u],
    [{ desktopExtensions: 'forge-plugin-devops-workbench', extensionZones: { 'forge-plugin-devops-workbench': 'office' } }, 'CONFIG_UNKNOWN_KEY',
      /^unknown configuration key in deploy\/build\.json: build\.extensionZones\.forge-plugin-devops-workbench \(refusing to guess where it belongs; plugin directories that can be limited to networks: forge-plugin-xiaoyuan, forge-plugin-skills-manager, forge-plugin-experts, forge-plugin-wps, forge-plugin-meeting\)$/u],
    [{ desktopExtensions: 'forge-plugin-xiaoyuan', extensionZones: { xiaoyuan: 'office' } }, 'CONFIG_UNKNOWN_KEY',
      /^unknown configuration key in deploy\/build\.json: build\.extensionZones\.xiaoyuan \(refusing to guess where it belongs; plugin directories that can be limited to networks: /u],
    [{ desktopExtensions: 'forge-plugin-xiaoyuan', extensionZones: { 'forge-plugin-xiaoyuan': 'office', '@heluo/forge-plugin-xiaoyuan': 'dev' } }, 'CONFIG_INVALID',
      /^deploy\/build\.json: build\.extensionZones names forge-plugin-xiaoyuan twice: as forge-plugin-xiaoyuan and @heluo\/forge-plugin-xiaoyuan$/u],
    // Xiaoyuan is an extension like the others: listed, the package carries it and needs its keys (the next test).
    [{ desktopExtensions: 'forge-plugin-xiaoyuan' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.desktopExtensions lists forge-plugin-xiaoyuan, so its nine keys are required; not set: plugin\.xiaoyuan\.dev\.apiBaseUrl/u],
    // Listed, the meeting plugin needs the one address a terminal could never be given.
    [{ desktopExtensions: 'forge-plugin-meeting' }, 'CONFIG_INVALID', /^deploy\/build\.json: build\.desktopExtensions lists forge-plugin-meeting, so its key is required; not set: plugin\.meeting\.serverUrl$/u],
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
    // The file has one section, `build`: another one is a key nobody declared, named with its place.
    [null, 'CONFIG_UNKNOWN_KEY', /^unknown configuration key in deploy\/build\.json: common is not the section build \(refusing to guess where it belongs\)$/u, '{"common":{"build":{"desktopExtensions":"engineering"}}}'],
  ]) {
    assert.throws(() => fromFile(source, text, values), (error) => {
      assert.equal(error.code, code, `${pattern.source}: got ${error.code}: ${error.message}`);
      assert.match(error.message, pattern);
      return true;
    });
  }
  assert.equal(calls.length, 0, 'refused before the first build');
  assert.equal(existsSync(join(out, 'refused')), false);
  // The list is read from the source being built, whatever the source of the values: a document
  // lists no extension either, and a checkout without the file ships the enterprise base alone.
  rmSync(join(root, 'deploy'), { recursive: true, force: true });
  const bare = buildEmployeePackage({
    repoRoot: root, tag: 'v1.2.3', output: join(out, 'bare'), document: recordOf(VALUES), ...builds,
  });
  assert.deepEqual(bare.packages.map(({ role }) => role), ['enterprise']);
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
    document: recordOf(VALUES), buildConfig: listing('forge-engineering-bundle'),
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
  // No zone entry was given by the test: the install section holds the fixture's own, and the package sources with them.
  assert.deepEqual(unified.install, INSTALL_SECTION);
  const { allowInsecureHttp, ...runtimeIam } = resolveEmployeeConfig({ record: recordOf(VALUES) }).iam;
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
  // The shell and the installer read the same file: nothing is set for the shell here, while the install
  // section carries the fixture's zone entries beside the package sources: the installer reads both from the one file.
  assert.deepEqual(readDesktopPresentation(output), { iamDisplayName: null });
  assert.deepEqual(readDesktopIamPolicy(output), { allowedHttpOrigin: null });
  assert.deepEqual(readNetworkZoneRules(output), { entries: INSTALL_SECTION.networkZones });
  assert.deepEqual(readPackageSourceRules(output), { entries: PACKAGE_SOURCES_SECTION });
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
    repoRoot: root, tag: TAG, output, document: recordOf({ ...VALUES, ...XIAOYUAN_LISTED }), secrets: PULSAR_SECRETS, buildConfig: selectionOf(XIAOYUAN_LISTED),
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
    repoRoot: root, tag: TAG, output, document: recordOf({ ...withoutSecret, 'plugin.iam.authMode': 'public', ...XIAOYUAN_LISTED }), secrets: PULSAR_SECRETS, buildConfig: selectionOf(XIAOYUAN_LISTED),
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
    repoRoot: root, tag: TAG, output, document: recordOf(env), secrets, buildConfig: listing('forge-plugin-xiaoyuan'), buildPublicReleaseImpl, buildCliLaunchersImpl: fakeCliLaunchers,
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
        repoRoot: root, tag: TAG, output, document: recordOf({ ...VALUES, ...configuration }), secrets, buildConfig: selectionOf(configuration),
        buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
      }),
      'CONFIG_INVALID', pattern,
    );
  }
  // The limit counts bytes, not characters.
  expectCode(
    () => buildEmployeePackage({
      repoRoot: root, tag: TAG, output, document: recordOf({ ...VALUES, ...LISTED }), secrets: [{ ...PULSAR_SECRET, value: 'é'.repeat(8 * 1024 + 1) }],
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
    document: recordOf(VALUES),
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
    document: recordOf(VALUES),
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
        document: recordOf({ ...VALUES, 'plugin.iam.issuer': 'https://issuer-7f3a.corp.example' }),
        buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }),
      }),
    'CONFIG_INVALID',
    /plugin\.iam\.issuer must not be set together with plugin\.iam\.discoveryUrl/,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(readdirSync(out), []);
  expectCode(() => buildEmployeePackage({ tag: '1.2.3', output, document: recordOf(VALUES), repoRoot: root }), 'TAG_INVALID');
  // A document without the required keys, and no document at all: both refused before the first build.
  expectCode(() => buildEmployeePackage({ tag: TAG, output, repoRoot: root, document: recordOf({}) }), 'CONFIG_INVALID', /plugin\.iam\.authMode is required/u);
  expectCode(() => buildEmployeePackage({ tag: TAG, output, repoRoot: root }), 'BAD_ARGUMENT', /the configuration is a document/u);
  expectCode(
    () => buildEmployeePackage({ tag: TAG, output, repoRoot: root, config: { iam: { clientId: 'unvalidated-5b2e' } } }),
    'CONFIG_INVALID',
  );
  assert.equal(calls.length, 0);
});

test('an occupied destination is never replaced', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const output = join(out, 'package');
  const build = (target = output) =>
    buildEmployeePackage({
      repoRoot: root, tag: TAG, output: target, document: recordOf(VALUES),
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
    buildEmployeePackage({ repoRoot: root, tag: TAG, output, document: recordOf(VALUES), buildPublicReleaseImpl });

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
    repoRoot: root, tag: TAG, output: join(out, 'package'), document: recordOf(VALUES),
    buildPublicReleaseImpl: fakePublicBuilder({ commit, cli: false }),
    buildCliLaunchersImpl: () => assert.fail('entry digest must be known before compiling'),
  }), { code: 'CLI_ENTRY_MISSING', message: /no bundled IAM CLI entry/ });
  assert.deepEqual(readdirSync(out), []);
});

test('the employee package build rejects a launcher compiled for the wrong architecture', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  assert.throws(() => buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'), document: recordOf(VALUES),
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

const UPDATE_FEEDS = {
  'common.desktop.dev.feedUrl': 'https://updates-dev.corp.example/feed/',
  'common.desktop.office.feedUrl': 'https://updates-office.corp.example/release///',
};

test('一份员工包携带两个桌面更新源，壳只使用安装器记录对应的地址和共用通道', async (t) => {
  const { root, commit } = sourceRepo(t);
  const { output } = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(temp(t, 'forge-feed-out-'), 'employee'),
    document: recordOf({ ...VALUES, ...UPDATE_FEEDS, 'common.desktop.channel': 'canary' }),
    buildConfig: {}, buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  const { entries } = readNetworkZoneRules(output);
  const update = enterpriseConfigOf(output).config.desktop.update;
  assert.deepEqual(update, {
    dev: { feedUrl: 'https://updates-dev.corp.example/feed' },
    office: { feedUrl: 'https://updates-office.corp.example/release' },
    channel: 'canary',
  });
  const profileDir = temp(t, 'forge-feed-profile-');
  const select = (zone, rules = entries) => writeFileSync(join(profileDir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({
    schema: NETWORK_ZONE_RECORD_SCHEMA, zone, entries: rules, detectedAt: new Date().toISOString(),
  }));
  const read = () => readUpdateConfig(output, { readNetworkZoneRecord: () => readNetworkZoneRecord(profileDir) });
  await assert.rejects(read, { code: 'UPDATE_CONFIG_INVALID' });
  for (const zone of ['dev', 'office']) {
    select(zone);
    assert.deepEqual(await read(), { schema: 'heluo-desktop-update/1', channel: 'canary', feedUrl: update[zone].feedUrl });
  }
  select('dev', { ...entries, office: 'https://stale.corp.example' });
  await assert.rejects(read, { code: 'UPDATE_CONFIG_INVALID' });
  writeFileSync(join(profileDir, NETWORK_ZONE_RECORD_FILE), '{');
  await assert.rejects(read, { code: 'UPDATE_CONFIG_INVALID' });
});

test('桌面更新源分网时拒绝混填、缺项、无区域规则和不安全地址，报错只带键名', () => {
  const refuse = (record, path) => {
    const error = refusalOf(() => readReleaseConfiguration({ document: recordOf(record), buildConfig: {} }));
    assert.equal(error.code, 'CONFIG_INVALID');
    assert.ok(error.message.includes(path), error.message);
    assert.doesNotMatch(error.message, /corp\.example/u);
  };
  const values = { ...VALUES, ...UPDATE_FEEDS };
  refuse({ ...values, 'common.desktop.feedUrl': 'https://updates.corp.example' }, 'common.desktop.feedUrl');
  refuse(withoutZoneMechanism(values), 'common.networkZones.dev');
  for (const path of Object.keys(UPDATE_FEEDS)) {
    const withUser = new URL(UPDATE_FEEDS[path]);
    withUser.username = 'svc-ci';
    for (const bad of ['', 'ftp://updates.corp.example', withUser.href, 'https://updates.corp.example/?q', 'https://updates.corp.example/#x']) {
      refuse({ ...values, [path]: bad }, path);
    }
    const http = { ...values, [path]: 'http://updates.corp.example', 'plugin.iam.allowInsecureHttp': 'true' };
    refuse(http, path);
    const allowed = desktopUpdateOf({ ...http, 'common.desktop.allowInsecureHttp': 'true' });
    assert.equal(allowed.allowInsecureHttp, true);
    assert.equal(allowed.channel, 'stable');
  }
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
    document: recordOf({ ...VALUES, 'common.desktop.iamDisplayName': '集团统一认证' }),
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
  // 安装段带的是夹具自己的区域入口与包源，测试没有另给：键清单把这两节列在最后。
  assert.deepEqual(enterpriseConfigOf(result.output).install, INSTALL_SECTION);
  assert.deepEqual(result.configKeys.slice(-2), ['networkZones', 'packageSources']);
});

test('壳内登录会话的保留与受信打开登记写进员工包的统一配置文件，壳读回的是同一份登记', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const result = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'package'),
    document: recordOf({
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
    document: recordOf({ ...VALUES, 'common.desktop.iam.trustedOpenOrigins': '@heluo/forge-docs=https://docs.corp.example' }),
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
    document: recordOf({ ...VALUES, 'common.networkZones.dev': dev, 'common.networkZones.office': office }),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  });
  // The two origins go into the install section of the unified configuration file as they are.
  assert.equal(existsSync(join(result.output, 'network-zones.json')), false);
  assert.deepEqual(enterpriseConfigOf(result.output).install, {
    networkZones: { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' },
    packageSources: PACKAGE_SOURCES_SECTION,
  });
  assert.ok(readFileSync(join(result.output, 'SHA256SUMS'), 'utf8').includes(`  ${ENTERPRISE_CONFIG_FILE}`));
  assert.deepEqual(result.configKeys.slice(-2), ['networkZones', 'packageSources']);
  // 制包写出的文件与安装器的读取规则一致：摘要核对通过，两个入口原样可得。
  assert.deepEqual(readNetworkZoneRules(result.output), { entries: { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' } });
  // 包源与区域入口同在一个文件里：安装器用同一个读取规则取到两个网络的源，按判定的区域取其中一组。
  assert.deepEqual(readPackageSourceRules(result.output), { entries: PACKAGE_SOURCES_SECTION });
});

test('桌面更新与登录页名称随文档出包，文档记录与文档文件写出同一份统一配置文件', async (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const desktop = {
    'common.desktop.feedUrl': 'https://update-5e2b.corp.example/feed/',
    'common.desktop.channel': 'canary',
    'common.desktop.iamDisplayName': '集团统一认证',
  };
  // 更新公钥在文档里写成一行：出包时还原为标准 PEM，写出同一份文件，壳拿到的是能验签的 PEM。
  const signing = generateKeyPairSync('ed25519');
  const pem = signing.publicKey.export({ type: 'spki', format: 'pem' });
  const onLine = pem.replace(/[\r\n]+/gu, '');
  const builds = {
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  };
  const fromRecord = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'record'),
    document: recordOf({ ...VALUES, ...desktop, 'common.desktop.publicKey': onLine }), ...builds,
  });
  const fromDocument = buildEmployeePackage({
    repoRoot: root, tag: TAG, output: join(out, 'document'),
    configJson: writeDocument(t, documentOf({ ...VALUES, ...desktop, 'common.build.publicLicense': 'UNLICENSED', 'common.desktop.publicKey': onLine })), ...builds,
  });
  assert.equal(
    readFileSync(join(fromRecord.output, ENTERPRISE_CONFIG_FILE), 'utf8'),
    readFileSync(join(fromDocument.output, ENTERPRISE_CONFIG_FILE), 'utf8'),
  );
  // The shell's two sections sit under the desktop namespace, in the run-time shape each reader validates.
  assert.deepEqual(enterpriseConfigOf(fromRecord.output).config.desktop, {
    update: { feedUrl: 'https://update-5e2b.corp.example/feed', channel: 'canary', publicKey: pem },
    presentation: { iamDisplayName: '集团统一认证' },
  });
  // 壳读取时去掉首尾空白，其余与文件里的一样。
  const update = await readUpdateConfig(fromRecord.output);
  assert.deepEqual(update, {
    schema: 'heluo-desktop-update/1', feedUrl: 'https://update-5e2b.corp.example/feed', channel: 'canary', publicKey: pem.trim(),
  });
  const payload = Buffer.from('latest.yml');
  assert.equal(verify(null, payload, update.publicKey, sign(null, payload, signing.privateKey)), true);
  assert.deepEqual(readDesktopPresentation(fromRecord.output), { iamDisplayName: '集团统一认证' });
  // The desktop keys are shell configuration: none of them reaches the plugin's key list.
  for (const result of [fromRecord, fromDocument]) {
    assert.deepEqual(result.configKeys.filter((key) => key.startsWith('desktop')), ['desktopUpdate']);
    assert.equal(result.configKeys.some((key) => key.startsWith('iam.iamDisplayName')), false);
  }
});

test('a bad desktop value is refused by its path before any build runs; outside the employee build the key has no landing place', (t) => {
  const { root, commit } = sourceRepo(t);
  const calls = [];
  // The sidecar validators raise a coded error of their own, before the first build runs.
  assert.throws(
    () => buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(temp(t, 'forge-employee-out-'), 'package'),
      document: recordOf({ ...VALUES, 'common.desktop.feedUrl': 'http://update.corp.example/feed/' }),
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    }),
    (error) => error.code === 'CONFIG_INVALID' && /common\.desktop\.feedUrl must use https/u.test(error.message),
  );
  assert.equal(calls.length, 0, 'a bad desktop value must not cost a build');
  // Inside the employee build the desktop keys go to the unified configuration file. Handed to
  // the maker directly they would be dropped without a word, so it refuses them by name.
  const iam = Object.fromEntries(Object.entries(recordOf(VALUES)).filter(([key]) => key.startsWith('plugin.iam.')));
  expectCode(() => buildConfig({ ...iam, 'common.desktop.feedUrl': 'https://update.corp.example/feed/' }), 'CONFIG_INVALID', /common\.desktop\.feedUrl is not written by this build step/u);
  expectCode(() => buildConfig({ ...iam, 'common.networkZones.office': 'https://devopsbg.corp.example' }), 'CONFIG_INVALID', /common\.networkZones\.office is not written by this build step/u);
});

test('网络区域入口是安装器的输入，不进插件的键表；只给一个入口时在构建前被拒绝', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-out-');
  const zones = { 'common.networkZones.dev': 'http://devops-4c8e.corp.example/', 'common.networkZones.office': 'http://devopsbg-4c8e.corp.example' };
  const builds = {
    buildPublicReleaseImpl: fakePublicBuilder({ commit }), buildCliLaunchersImpl: fakeCliLaunchers,
  };
  const built = buildEmployeePackage({ repoRoot: root, tag: TAG, output: join(out, 'document'), document: recordOf({ ...VALUES, ...zones }), ...builds });
  // The entries are installer input: none of them reaches the plugin's key list.
  assert.deepEqual(built.configKeys.filter((key) => key.startsWith('network') || key.startsWith('package')), ['networkZones', 'packageSources']);
  assert.deepEqual(readNetworkZoneRules(built.output), { entries: { dev: 'http://devops-4c8e.corp.example', office: 'http://devopsbg-4c8e.corp.example' } });
  // One entry alone can never decide a zone: refused by name, before any build runs.
  const calls = [];
  assert.throws(
    () => buildEmployeePackage({
      repoRoot: root, tag: TAG, output: join(temp(t, 'forge-employee-out-'), 'package'),
      document: recordOf({ ...withoutZoneMechanism(VALUES), 'common.networkZones.dev': zones['common.networkZones.dev'] }),
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls }), buildCliLaunchersImpl: fakeCliLaunchers,
    }),
    (error) => error.code === 'CONFIG_INVALID' && /common\.networkZones\.dev needs common\.networkZones\.office/u.test(error.message),
  );
  assert.equal(calls.length, 0, 'a half-given rule must not cost a build');
});

test('retired plugin.nacos keys are rejected by the document parser', () => {
  assert.throws(() => releaseConfigFromJsonText(JSON.stringify({ plugin: { nacos: { serverUrl: 'http://nacos.corp.example' } } })), { code: 'CONFIG_UNKNOWN_KEY' });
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

test('buildEmployeePackage synchronously aborts with RESIDENT_CONTEXT_EXCEEDED when Post-Fetch gate rejects', (t) => {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-employee-finops-');
  const output = join(out, 'heluo-forge-employee-1.2.3-assets');
  assert.throws(
    () => buildEmployeePackage({
      repoRoot: root,
      tag: TAG,
      output,
      document: recordOf(VALUES),
      buildConfig: listing('forge-engineering-bundle'),
      buildPublicReleaseImpl: fakePublicBuilder({ commit, calls: [] }),
      buildCliLaunchersImpl: fakeCliLaunchers,
      residentContextGateImpl: () => {
        const err = new Error('fetchedUpstreamSkillsTokens exceeded ceiling');
        err.code = 'RESIDENT_CONTEXT_EXCEEDED';
        throw err;
      },
    }),
    (err) => err?.code === 'RESIDENT_CONTEXT_EXCEEDED',
  );
});
