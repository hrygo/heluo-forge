/**
 * Employee package companion, release-configuration, and EGM tests.
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';
import { buildEmployeePackage, EMPLOYEE_MANIFEST_FILE, judgeReleaseConfiguration, parseArguments, readReleaseConfiguration } from '../../scripts/build-employee-package.mjs';
import { readSecretsDelivery } from '../../scripts/init-enterprise-plugin.mjs';
import { readBundleEntries } from '../../scripts/lib/bundle-archive.mjs';
import { writeBundleTarball } from '../../scripts/lib/bundle-write.mjs';
import { COMPANION_DIRECTORY, COMPANION_MANIFEST_FILE, companionTarballName, parseCompanionManifest } from '../../scripts/lib/companion-manifest.mjs';
import { ENTERPRISE_CONFIG_FILE } from '../../scripts/lib/enterprise-config-file.mjs';
import { RELEASE_DOCUMENT_KEYS, desktopExtensionZonesPath } from '../../scripts/lib/release-config.mjs';
import { releaseManifestOf } from '../../scripts/lib/release-manifest.mjs';
import { inspectEmployeePackage } from '../../services/forge-desktop/src/first-run.mjs';
import { BASE_ONLY, ENTRY, ENGINEERING, TAG, documentOf, enterpriseConfigOf, envOf, expectCode, filesUnder, listing, writeDocument, writeEnvFile } from '../support/build-employee-package-harness.mjs';
import { copyExtensionSources, documentEnv, fakeCliLaunchers, fakePublicBuilder, FREE_FORM, selectionOf, setSyntheticEgmLock, sha256Of, sourceRepo, stageSyntheticEgmArchive, temp, VALUES, writeSyntheticEgmArchive } from '../support/employee-package-fixture.mjs';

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
