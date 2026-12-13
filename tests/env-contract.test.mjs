/**
 * Release configuration contract (CORP-DSH-ENG-005): one declaration is the source of every key
 * name, and the one Secret that carries the values is a document of exactly those keys.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { desktopExtensionZonesKey, ENTERPRISE_CONFIG, ENTERPRISE_CONFIG_SCHEMA } from '../services/forge-desktop/enterprise-config.mjs';
import {
  DECLARED_RELEASE_KEYS,
  DELIVERED_SECRET_KEYS,
  DESKTOP_DECLARATIONS,
  DESKTOP_EXTENSION_CONFIG_KEYS,
  DESKTOP_EXTENSION_REGISTRY,
  GITEE_DECLARATIONS,
  IAM_DECLARATIONS,
  LEGACY_RELEASE_KEYS,
  NETWORK_ZONE_CONFIG_KEYS,
  RELEASE_CONFIG_SECRET,
  RELEASE_DOCUMENT_KEYS,
  XIAOYUAN_CONFIG_KEYS,
  credentialRefOf,
  declarationProblems,
  deliveredSecretsFromEnv,
  desktopExtensionsConfigFromEnv,
  desktopPresentationConfigFromEnv,
  desktopUpdateConfigFromEnv,
  fieldProblems,
  networkZonesConfigFromEnv,
  releaseConfigFromJsonText,
  runtimeReadsOfReleaseKeys,
  unknownReleaseEnvKeys,
} from '../scripts/lib/release-config.mjs';
import { NACOS_ENV_MAP } from '../scripts/lib/nacos-release.mjs';
import { GITEE_VALIDATOR_MODULES, IAM_VALIDATOR_MODULES, RELEASE_SUPPORT_FILES, parseEnvConfig } from '../scripts/lib/private-bundle.mjs';
import { contract, template } from '../scripts/env-contract.mjs';
import { VALUES } from './support/employee-package-fixture.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const DECLARATION_PATH = 'services/forge-desktop/enterprise-config.mjs';
const WORKFLOW_PATH = '.github/workflows/release-bundle.yml';
const WORKFLOW = readFileSync(join(REPO, WORKFLOW_PATH), 'utf8');
/** The workflow without its comments: a comment quotes and maps nothing. */
const LIVE_WORKFLOW = WORKFLOW.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
const COMMAND = join(REPO, 'scripts/env-contract.mjs');
const KINDS = ['url', 'host', 'path', 'integer', 'boolean', 'enum', 'list', 'mapping', 'text'];
const REQUIRED_KEYS = ['HELUO_IAM_AUTH_MODE', 'HELUO_IAM_CLIENT_ID', 'HELUO_PUBLIC_LICENSE'];
const ROLES = new Set(DESKTOP_EXTENSION_REGISTRY.map(({ role }) => role));
const NACOS_KEYS = Object.keys(NACOS_ENV_MAP);

/** A document the build accepts: the fixture's values, without the Nacos keys a document cannot carry. */
function documentOf(extra = {}) {
  return { ...Object.fromEntries(Object.entries(VALUES).filter(([key]) => !NACOS_KEYS.includes(key))), HELUO_PUBLIC_LICENSE: 'UNLICENSED', ...extra };
}

/** The error a document is refused with; the test fails when it is accepted. */
function refusalOf(document) {
  try {
    releaseConfigFromJsonText(typeof document === 'string' ? document : JSON.stringify(document));
  } catch (error) {
    return error;
  }
  return assert.fail('the document was accepted');
}

/** Source files of the shipped packages: the only place a release key must never be read at run time. */
function runtimeSources() {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (['node_modules', 'lib', 'pulsar-sdk'].includes(entry.name)) continue;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:mjs|js|ts|go)$/u.test(entry.name)) files.push(full);
    }
  };
  for (const group of ['packages', 'services']) {
    for (const member of readdirSync(join(REPO, group))) {
      const source = join(REPO, group, member, 'src');
      try {
        readdirSync(source);
        walk(source);
      } catch {
        // A member without `src` ships nothing that reads an environment variable.
      }
    }
  }
  return files;
}

/** The real declaration with one entry replaced, as a test hands it to the self-check. */
function declarationWith(namespace, key, patch) {
  const keys = ENTERPRISE_CONFIG[namespace].keys;
  return { ...ENTERPRISE_CONFIG, [namespace]: { ...ENTERPRISE_CONFIG[namespace], keys: { ...keys, [key]: { ...keys[key], ...patch } } } };
}

/** The real declaration with the build namespace's registry or keys replaced. */
function declarationWithBuild(patch) {
  return { ...ENTERPRISE_CONFIG, build: { ...ENTERPRISE_CONFIG.build, ...patch } };
}

test('the declaration passes its own check, and the check refuses each malformation', () => {
  assert.deepEqual(declarationProblems(), []);
  assert.deepEqual(fieldProblems(), []);
  const rejected = (config, expected) => assert.match(declarationProblems(config).join('\n'), expected);
  // Two landing places: the maker would not know which one to write. A value that is not a
  // secret has no credential reference to land in.
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { ref: 'iam-issuer' }), /HELUO_IAM_ISSUER: only a secret lands in a credential reference/u);
  // A private value that names no field lands nowhere.
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { field: undefined }), /HELUO_IAM_ISSUER: exactly one of field, ref or refField/u);
  // A secret delivered by a reference of its own names that reference by the namespace and the
  // field it fills, and no third landing place: the two must agree, or the installer would write
  // the token under a name the plugin never reads.
  const token = 'HELUO_XIAOYUAN_DEV_PULSAR_TOKEN';
  rejected(declarationWith('xiaoyuan', token, { field: undefined }), new RegExp(`${token}: a reference names the field it fills and no refField`, 'u'));
  rejected(declarationWith('xiaoyuan', token, { refField: 'dev.pulsarTokenRef' }), new RegExp(`${token}: a reference names the field it fills and no refField`, 'u'));
  rejected(declarationWith('xiaoyuan', token, { ref: 'dev_token' }), new RegExp(`${token}: the reference must be xiaoyuan_dev_pulsar_token, the namespace and the field`, 'u'));
  // The build's own inputs have no configuration field: one would land nowhere.
  rejected(declarationWith('build', 'HELUO_COMPANION_NPM_REGISTRY', { field: 'registry' }), /build.HELUO_COMPANION_NPM_REGISTRY: the build's own inputs have no field or reference/u);
  // A field and a reference at once is the one shape that has both: the reference is the name,
  // the field only says what it fills.
  assert.deepEqual(declarationProblems(declarationWith('xiaoyuan', token, { field: 'dev.pulsarToken' })), []);
  // A secret without a validator would be written without being checked.
  rejected(declarationWith('iam', 'HELUO_IAM_CLIENT_SECRET', { validate: undefined }), /HELUO_IAM_CLIENT_SECRET: a secret names its credential reference and validates its value/u);
  // A key the document cannot carry says why: otherwise nobody can tell an omission from a decision.
  rejected(declarationWith('gitee', 'HELUO_GITEE_HOST', { reason: undefined }), /HELUO_GITEE_HOST: a key the document cannot carry says why/u);
  // The report is the administrator's only guidance: a key without a description would
  // leave a blank line in it, in a legacy shape or not.
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { description: '  ' }), /HELUO_IAM_ISSUER: description is required/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { description: undefined }), /HELUO_IAM_ISSUER: description is required/u);
  rejected(declarationWith('xiaoyuan', 'HELUO_XIAOYUAN_BOT_NAME', { description: undefined }), /xiaoyuan.HELUO_XIAOYUAN_BOT_NAME: description is required/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { sensitivity: 'internal' }), /HELUO_IAM_ISSUER: sensitivity/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { kind: 'object' }), /HELUO_IAM_ISSUER: kind object/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { required: 'no' }), /HELUO_IAM_ISSUER: required must be a boolean/u);
  // The FORGE_ prefix belongs to run-time environment variables.
  rejected(declarationWith('iam', 'HELUO_FORGE_ISSUER', ENTERPRISE_CONFIG.iam.keys.HELUO_IAM_ISSUER), /iam.HELUO_FORGE_ISSUER: the key name must be/u);
  // The same key under a second namespace would be listed twice and written twice.
  const copied = { ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, keys: { ...ENTERPRISE_CONFIG.desktop.keys, HELUO_IAM_ISSUER: ENTERPRISE_CONFIG.iam.keys.HELUO_IAM_ISSUER } } };
  rejected(copied, /HELUO_IAM_ISSUER is declared twice/u);
  // A namespace outside the order would drop its keys from every list without a word.
  const added = { ...ENTERPRISE_CONFIG, extra: { owner: null, keys: { HELUO_EXTRA_URL: { field: 'url', sensitivity: 'private', kind: 'url', required: false } } } };
  rejected(added, /namespace extra holds declared keys but is not in the declaration order/u);
  // A namespace that is not an object, and an entry that is not an object, are named as
  // such instead of failing further on with a type error.
  rejected({ ...ENTERPRISE_CONFIG, extra: null }, /namespace extra must be an object with an owner and its keys/u);
  const brokenEntry = (value) => ({ ...ENTERPRISE_CONFIG, iam: { ...ENTERPRISE_CONFIG.iam, keys: { ...ENTERPRISE_CONFIG.iam.keys, HELUO_IAM_ISSUER: value } } });
  rejected(brokenEntry(undefined), /iam.HELUO_IAM_ISSUER: the entry must be an object/u);
  rejected(brokenEntry(['issuer']), /iam.HELUO_IAM_ISSUER: the entry must be an object/u);
  // The field check leaves such an entry to the declaration check instead of failing on it.
  assert.deepEqual(fieldProblems(brokenEntry(undefined)), []);
  // A field its owner's configuration does not accept would be written nowhere.
  assert.match(fieldProblems(declarationWith('iam', 'HELUO_IAM_ISSUER', { field: 'issuerUrl' })).join('\n'), /HELUO_IAM_ISSUER declares a field the IAM configuration does not accept: issuerUrl/u);
  assert.match(fieldProblems(declarationWith('gitee', 'HELUO_GITEE_HOST', { field: 'hostname' })).join('\n'), /HELUO_GITEE_HOST declares a field the Gitee configuration does not accept: hostname/u);
  // The one maker-side IAM field is not in the plugin's configuration on purpose.
  assert.deepEqual(fieldProblems(declarationWith('iam', 'HELUO_IAM_ISSUER', { field: 'allowInsecureHttp' })), []);
});

test('the desktop extension registry is well formed: every plugin besides the enterprise base is one role, with its two keys', () => {
  const registered = ENTERPRISE_CONFIG.build.extensions;
  assert.deepEqual(declarationProblems(declarationWithBuild({ extensions: [] })), ['build.extensions must list the extensions an employee package can carry besides the enterprise base']);
  assert.match(declarationProblems(declarationWithBuild({ extensions: undefined })).join('\n'), /build\.extensions must list/u);
  const one = (extensions) => declarationProblems(declarationWithBuild({ extensions })).join('\n');
  assert.match(one([{ role: 'Skills_Manager', package: '@heluo/forge-plugin-skills-manager', zoneKey: true }]), /build\.extensions: a role is lower case with dashes/u);
  assert.match(one([{ role: 7, package: '@heluo/forge-plugin-skills-manager', zoneKey: true }]), /build\.extensions: a role is lower case with dashes/u);
  assert.match(one([{ role: 'tools', package: 'forge-plugin-tools', zoneKey: true }]), /build\.extensions: tools must name the package that implements it/u);
  assert.match(one([{ role: 'tools', package: undefined, zoneKey: true }]), /build\.extensions: tools must name the package that implements it/u);
  assert.match(one([...registered, { role: 'experts', package: '@heluo/forge-plugin-other', zoneKey: true }]), /build\.extensions: experts is registered twice/u);
  assert.match(one([...registered, { role: 'other', package: '@heluo/forge-plugin-experts', zoneKey: true }]), /build\.extensions: @heluo\/forge-plugin-experts implements two roles/u);
  assert.match(one([...registered, { role: 'tools', package: '@heluo/forge-plugin-tools', zoneKey: 'yes' }]), /build\.extensions: tools has a zoneKey that is not true or false/u);
  // An extension that can be limited to a network needs its zone key; one that cannot takes none.
  assert.match(one([...registered, { role: 'tools', package: '@heluo/forge-plugin-tools', zoneKey: true }]), /build\.extensions: tools has no HELUO_DESKTOP_EXTENSION_TOOLS_ZONES/u);
  assert.match(one(registered.map((entry) => (entry.role === 'experts' ? { ...entry, zoneKey: false } : entry))), /build\.HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES: experts is not limited to networks and takes no zone key/u);
  // A zone key without its extension in the registry names a role the package could never carry.
  assert.match(one(registered.slice(0, 2)), /build\.HELUO_DESKTOP_EXTENSION_SKILLS_MANAGER_ZONES: no registered extension has this role/u);
  const withoutList = Object.fromEntries(Object.entries(ENTERPRISE_CONFIG.build.keys).filter(([key]) => key !== 'HELUO_DESKTOP_EXTENSIONS'));
  assert.match(declarationProblems(declarationWithBuild({ keys: withoutList })).join('\n'), /build\.keys must declare HELUO_DESKTOP_EXTENSIONS/u);
  // The real registry: everything the package can carry besides the enterprise base, each a workspace
  // package, and a zone key for each one that can be limited to networks.
  assert.deepEqual(DESKTOP_EXTENSION_REGISTRY.map(({ role, package: packageName, zoneKey }) => [role, packageName, zoneKey]), [
    ['engineering', '@heluo/forge-engineering-bundle', false],
    ['xiaoyuan', '@heluo/forge-plugin-xiaoyuan', false],
    ['skills-manager', '@heluo/forge-plugin-skills-manager', true],
    ['experts', '@heluo/forge-plugin-experts', true],
  ]);
  assert.deepEqual(DESKTOP_EXTENSION_CONFIG_KEYS, ['HELUO_DESKTOP_EXTENSIONS', ...registered.filter(({ zoneKey }) => zoneKey).map(({ role }) => desktopExtensionZonesKey(role))]);
  for (const { role, package: packageName } of registered) {
    const manifest = join(REPO, 'packages', packageName.slice('@heluo/'.length), 'package.json');
    assert.equal(existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === packageName, true, `${packageName} is a workspace package`);
  }
  assert.equal(desktopExtensionZonesKey('skills-manager'), 'HELUO_DESKTOP_EXTENSION_SKILLS_MANAGER_ZONES');
});

test('the makers read the declaration: no key table is kept a second time', () => {
  // The declaration is data: the standalone toolchain carries it without any import closure.
  assert.doesNotMatch(readFileSync(join(REPO, DECLARATION_PATH), 'utf8'), /^\s*import\s/mu);
  assert.equal(ENTERPRISE_CONFIG_SCHEMA, 'heluo-enterprise-config/1');
  for (const [namespace, declarations, module] of [['iam', IAM_DECLARATIONS, 'IAM'], ['gitee', GITEE_DECLARATIONS, 'GITEE'], ['desktop', DESKTOP_DECLARATIONS, 'DESKTOP']]) {
    const declared = DECLARED_RELEASE_KEYS.filter((entry) => entry.module === module);
    assert.deepEqual(Object.keys(declarations), declared.map(({ key }) => key));
    for (const [key, entry] of Object.entries(ENTERPRISE_CONFIG[namespace].keys)) {
      assert.equal(declarations[key].field, entry.field, key);
      assert.equal(declarations[key].kind, entry.kind, key);
    }
  }
  // Every owner named by a namespace is a workspace package.
  for (const owner of Object.values(ENTERPRISE_CONFIG).map((group) => group.owner).filter((owner) => owner !== null)) {
    const name = owner.slice('@heluo/'.length);
    assert.ok(['packages', 'services'].some((group) => {
      const manifest = join(REPO, group, name, 'package.json');
      return existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === owner;
    }), `${owner} is a workspace package`);
  }
});

test('the report is the administrator\'s only guidance: every key says what it means and whether the document carries it', () => {
  const entries = [...DECLARED_RELEASE_KEYS, ...Object.entries(LEGACY_RELEASE_KEYS).map(([key, entry]) => ({ key, ...entry }))];
  for (const entry of entries) {
    assert.equal(typeof entry.description, 'string', entry.key);
    assert.ok(entry.description.trim().length > 0, `${entry.key} has no description`);
  }
  // A key the document cannot carry needs no administrator, and says why it cannot.
  for (const entry of DECLARED_RELEASE_KEYS.filter(({ ci }) => ci === false)) {
    assert.equal(typeof entry.reason, 'string', entry.key);
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(entry.key), false, entry.key);
  }
  // The client secret reaches CI in the document; the file variant is the standalone maker's alone.
  assert.equal(RELEASE_DOCUMENT_KEYS.includes('HELUO_IAM_CLIENT_SECRET'), true);
  assert.equal(RELEASE_DOCUMENT_KEYS.includes('HELUO_IAM_CLIENT_SECRET_FILE'), false);
  assert.match(ENTERPRISE_CONFIG.iam.keys.HELUO_IAM_CLIENT_SECRET_FILE.reason, /只供独立制包器/u);
});

test('the keys still in a legacy shape carry the marker and are listed apart from the declared keys', () => {
  assert.deepEqual(Object.keys(LEGACY_RELEASE_KEYS), NACOS_KEYS);
  for (const key of Object.keys(LEGACY_RELEASE_KEYS)) {
    const [, group] = Object.entries(ENTERPRISE_CONFIG).find(([, namespace]) => Object.hasOwn(namespace.keys, key));
    assert.equal(typeof group.keys[key].legacy, 'string', key);
    assert.equal(LEGACY_RELEASE_KEYS[key].sensitivity, group.keys[key].sensitivity, key);
    assert.equal(LEGACY_RELEASE_KEYS[key].ci, group.keys[key].ci ?? true, key);
    assert.equal(DECLARED_RELEASE_KEYS.some(({ key: declared }) => declared === key), false, `${key} is not a declared key`);
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), false, `${key} does not come from the document`);
  }
  // Only the Nacos keys carry a legacy marker: the two Xiaoyuan JSON documents are nine scalar keys.
  const marked = Object.values(ENTERPRISE_CONFIG).flatMap((group) => Object.entries(group.keys).filter(([, entry]) => entry.legacy !== undefined).map(([key]) => key));
  assert.deepEqual(marked, NACOS_KEYS);
  // The Nacos key -> field table of the standalone package is the declaration.
  assert.deepEqual({ ...NACOS_ENV_MAP }, {
    HELUO_NACOS_SERVER_URL: 'serverUrl', HELUO_NACOS_NAMESPACE_ID: 'namespaceId', HELUO_NACOS_USERNAME: 'username',
    HELUO_NACOS_PASSWORD: 'password', HELUO_NACOS_TIMEOUT_MS: 'timeoutMs',
  });
});

test('every declared key is well formed and has exactly one landing place', () => {
  const seen = new Set();
  for (const { key, namespace, module, sensitivity, kind, required, ci, reason, field, ref, refField, validate } of DECLARED_RELEASE_KEYS) {
    assert.match(key, /^HELUO_[A-Z0-9_]+$/u, key);
    assert.equal(key.startsWith('HELUO_FORGE_'), false, `${key}: the FORGE_ prefix belongs to run-time environment variables`);
    assert.equal(seen.has(key), false, `${key} is declared twice`);
    seen.add(key);
    assert.ok(['public', 'private', 'secret'].includes(sensitivity), `${key}: sensitivity`);
    assert.ok(KINDS.includes(kind), `${key}: kind ${kind}`);
    assert.equal(typeof required, 'boolean', `${key}: required`);
    if (ci === false) assert.equal(typeof reason, 'string', `${key}: a key the document cannot carry says why`);
    // Exactly one of a configuration field or a reference named by a field. A secret
    // delivered by a reference of its own states the reference and the field it fills, and
    // the two must agree. The build's own inputs have none.
    if (module === 'BUILD') {
      assert.equal([field, ref, refField].filter((value) => value !== undefined).length, 0, `${key}: the build's own inputs have no field or reference`);
    } else if (sensitivity === 'secret' && ref !== undefined) {
      assert.equal(refField, undefined, `${key}: a reference names the field it fills and no refField`);
      assert.equal(ref, credentialRefOf(namespace, field), `${key}: the reference is the namespace and the field`);
    } else {
      assert.equal([field, ref, refField].filter((value) => value !== undefined).length, 1, `${key}: field, ref or refField`);
    }
    if (sensitivity === 'secret') {
      assert.ok((ref !== undefined || refField !== undefined) && typeof validate === 'function', `${key}: a secret names its credential reference and validates its value`);
    }
    if (sensitivity !== 'secret') assert.equal(ref, undefined, `${key}: only a secret lands in a credential reference`);
    if (sensitivity === 'private' && module !== 'BUILD') assert.equal(field !== undefined, true, `${key}: private configuration lands in a field`);
  }
  // The document is the one entry, so it carries the build's own inputs, public or private: the
  // license, the extension list (which stands for the engineering suite too) and the companion registry.
  for (const key of ['HELUO_PUBLIC_LICENSE', 'HELUO_DESKTOP_EXTENSIONS', 'HELUO_COMPANION_NPM_REGISTRY', 'HELUO_IAM_CLIENT_SECRET']) {
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), true, key);
  }
  // The engineering suite has no switch of its own any more: it is one role of the extension list.
  assert.equal(RELEASE_DOCUMENT_KEYS.includes('HELUO_WITH_ENGINEERING'), false);
  // The Gitee keys have no row in the employee package to reach, the file variant of the
  // client secret and the Nacos keys are the standalone tools' alone: none comes from the document.
  for (const key of [...Object.keys(GITEE_DECLARATIONS), 'HELUO_IAM_CLIENT_SECRET_FILE', 'HELUO_NACOS_PASSWORD']) {
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), false, key);
  }
  assert.equal(RELEASE_CONFIG_SECRET, 'HELUO_RELEASE_CONFIG');
  assert.equal(RELEASE_DOCUMENT_KEYS.includes(RELEASE_CONFIG_SECRET), false, 'the name of the Secret is not a key of the document');
});

test('the configuration file a local drill still uses accepts what the declaration knows, and nothing else', () => {
  // CI is the only entry for a value. The file parser remains for local drills and for
  // the standalone toolchain, so what it accepts is held to the declaration here, by
  // calling it: no second list of file keys is kept.
  const accepted = (key) => {
    try {
      parseEnvConfig(`${key}=value`, { allowSecret: true });
      return true;
    } catch (error) {
      if (error.code === 'CONFIG_UNKNOWN_KEY') return false;
      throw error;
    }
  };
  const entries = [...DECLARED_RELEASE_KEYS, ...Object.entries(LEGACY_RELEASE_KEYS).map(([key, entry]) => ({ key, ...entry }))];
  for (const { key, module } of entries) {
    // Every key that configures a package is read from a file, the Xiaoyuan keys included.
    // The build's own inputs are command-line options, except the extension list and its zone keys:
    // they decide what the package carries, so a local drill gives them like any package key.
    assert.equal(accepted(key), module !== 'BUILD' || DESKTOP_EXTENSION_CONFIG_KEYS.includes(key), key);
  }
  assert.deepEqual(DESKTOP_EXTENSION_CONFIG_KEYS.filter((key) => DECLARED_RELEASE_KEYS.find((entry) => entry.key === key)?.module === 'BUILD'),
    DESKTOP_EXTENSION_CONFIG_KEYS, 'the extension list and its zone keys are the build\'s own keys');
  // A mistyped name is refused by name.
  assert.throws(() => parseEnvConfig('HELUO_IAM_ISSUER_URL=value'), { code: 'CONFIG_UNKNOWN_KEY', message: /unknown key "HELUO_IAM_ISSUER_URL"/u });
});

test('the release workflow carries the configuration as one document and hands the build a file', () => {
  // The configuration Secret is the only secret the workflow maps: the runner token comes
  // from `github.token`. A second mapping would be a hand-written way around the document.
  const mapped = [...LIVE_WORKFLOW.matchAll(/\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/gu)].map((match) => match[1]);
  assert.deepEqual(mapped, [RELEASE_CONFIG_SECRET]);
  // No variable carries configuration: a variable is plain text, in the settings and in the log.
  assert.doesNotMatch(LIVE_WORKFLOW, /\bvars\./u);
  // The staging step reads the Secret and writes the document; the build reads that file alone.
  assert.match(LIVE_WORKFLOW, /HELUO_RELEASE_CONFIG: \$\{\{ secrets\.HELUO_RELEASE_CONFIG \}\}\n\s+run: \|\n\s+node scripts\/env-contract\.mjs stage --output "\$RUNNER_TEMP\/release-config\.json"/u);
  const builds = [...LIVE_WORKFLOW.matchAll(/node scripts\/build-employee-package\.mjs \\\n(?:[^\n]*\\\n)*[^\n]*/gu)].map((match) => match[0]);
  assert.equal(builds.length, 1);
  assert.match(builds[0], /--config-json "\$RUNNER_TEMP\/release-config\.json"/u);
  assert.doesNotMatch(LIVE_WORKFLOW, /--config-from-env|--config\s(?!-json)|--config=|source\s+\S*\.env|env-file/u);
  // No key is mapped or named in a step of its own any more.
  assert.equal(LIVE_WORKFLOW.includes('HELUO_IAM_CLIENT_SECRET:'), false);
});

test('an environment variable no declaration knows is reported by name', () => {
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_IAM_CLIENT_ID: 'c', HELUO_GITEE_HOST: 'h', HELUO_XIAOYUAN_OA_PULSAR_TOKEN: 't', HELUO_NACOS_TIMEOUT_MS: '1', HELUO_NETWORK_ZONE_DEV_DOP: 'http://d' }), []);
  // The two JSON documents are gone with their key names: one is reported like any typo.
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_XIAOYUAN_DEV_CONFIG: '{}', HELUO_XIAOYUAN_OA_CONFIG: '{}' }), ['HELUO_XIAOYUAN_DEV_CONFIG', 'HELUO_XIAOYUAN_OA_CONFIG']);
  assert.deepEqual(unknownReleaseEnvKeys({ PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 't', CI: 'true' }), []);
  // A run-time variable is not a release key, in either direction.
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_FORGE_STORE_DIRECTORY: '/s', HELUO_PROFILE: 'p' }), ['HELUO_PROFILE']);
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_IAM_DISCOVERY_UR: 'x', HELUO_DESKTOP_UPDATE_URLS: 'y', GITEE_TOKEN: 'z' }), ['HELUO_DESKTOP_UPDATE_URLS', 'HELUO_IAM_DISCOVERY_UR']);
  assert.deepEqual(unknownReleaseEnvKeys({}), []);
});

test('the document is a JSON object of declared keys and strings; a blank value is not set', () => {
  const source = documentOf({ HELUO_IAM_ISSUER: '   ', HELUO_DESKTOP_EXTENSIONS: 'skills-manager' });
  const values = releaseConfigFromJsonText(JSON.stringify(source));
  // Declaration order, and no key whose value is blank: the readers never see one.
  assert.deepEqual(Object.keys(values), RELEASE_DOCUMENT_KEYS.filter((key) => Object.hasOwn(source, key) && source[key].trim() !== ''));
  assert.equal(Object.hasOwn(values, 'HELUO_IAM_ISSUER'), false);
  assert.deepEqual(releaseConfigFromJsonText('{}'), {});
  assert.equal(values.HELUO_IAM_CLIENT_SECRET, VALUES.HELUO_IAM_CLIENT_SECRET);
});

test('a key the document cannot carry is refused by name, and never with a value', () => {
  const refused = (document, code, expected) => {
    const error = refusalOf(document);
    assert.equal(error.code, code, error.message);
    assert.match(error.message, expected);
    // Nothing the document holds is echoed: the document is one Secret, and the runner
    // masks it only as that whole string.
    const walk = (value) => (typeof value === 'string' ? [value] : Object.values(value ?? {}).flatMap(walk));
    for (const value of walk(document).filter((value) => value.length >= 6)) {
      assert.equal(error.message.includes(value), false, `the refusal echoes ${value.length} characters of a value`);
    }
    return error;
  };
  const unknown = { ...documentOf(), HELUO_IAM_TYPO: 'synthetic-typo-sentinel-51ab' };
  refused(unknown, 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: HELUO_IAM_TYPO/u);
  // The retired JSON shape of the Xiaoyuan configuration is a typo like any other.
  refused({ HELUO_XIAOYUAN_DEV_CONFIG: '{"pulsarToken": "synthetic-old-shape-77ce"}' }, 'CONFIG_UNKNOWN_KEY', /HELUO_XIAOYUAN_DEV_CONFIG/u);
  refused({ HELUO_RELEASE_CONFIG: '{}' }, 'CONFIG_UNKNOWN_KEY', /HELUO_RELEASE_CONFIG/u);
  // Declared, but read from somewhere else: the reason is the declaration's.
  refused({ ...documentOf(), HELUO_GITEE_HOST: 'git-9d2b.corp.example' }, 'CONFIG_INVALID', /HELUO_GITEE_HOST cannot come from the release configuration: .*历史组合包/u);
  refused({ ...documentOf(), HELUO_IAM_CLIENT_SECRET_FILE: '/run/secrets/synthetic-path-3f8a' }, 'CONFIG_INVALID', /HELUO_IAM_CLIENT_SECRET_FILE cannot come from the release configuration/u);
  refused({ ...documentOf(), HELUO_NACOS_PASSWORD: 'synthetic-nacos-sentinel-b6d1' }, 'CONFIG_INVALID', /HELUO_NACOS_PASSWORD cannot come from the release configuration/u);
  // Values are strings: a number, a boolean, a nested object and null are refused for the key.
  refused({ ...documentOf(), HELUO_IAM_CALLBACK_PORT: 17321 }, 'CONFIG_INVALID', /^HELUO_IAM_CALLBACK_PORT must be a string$/u);
  refused({ ...documentOf(), HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: true }, 'CONFIG_INVALID', /^HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP must be a string$/u);
  // The engineering suite has no switch of its own any more: the old one is a typo like any other,
  // so a suite nobody switched off cannot quietly leave the package.
  refused({ ...documentOf(), HELUO_WITH_ENGINEERING: 'true' }, 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: HELUO_WITH_ENGINEERING/u);
  refused({ ...documentOf(), HELUO_XIAOYUAN_DEV_API_BASE_URL: { url: 'https://xiaoyuan-1c4f.corp.example' } }, 'CONFIG_INVALID', /HELUO_XIAOYUAN_DEV_API_BASE_URL must be a string/u);
  refused({ ...documentOf(), HELUO_DESKTOP_UPDATE_URL: null }, 'CONFIG_INVALID', /HELUO_DESKTOP_UPDATE_URL must be a string/u);
  refused({ ...documentOf(), HELUO_IAM_SCOPES: 'openid\nprofile-2b7e' }, 'CONFIG_INVALID', /HELUO_IAM_SCOPES must be a single line/u);
  // The document itself is an object of keys.
  for (const text of ['[]', 'null', '"text"', '17321']) refused(text, 'CONFIG_INVALID', /the release configuration must be a JSON object of keys and string values/u);
});

test('a malformed document is reported by its position alone: the parser quotes the text around the fault', () => {
  const secret = 'synthetic-malformed-sentinel-e4a9';
  const trailing = refusalOf(`{"HELUO_IAM_CLIENT_SECRET": "${secret}",}`);
  assert.equal(trailing.code, 'CONFIG_INVALID');
  assert.match(trailing.message, /^the release configuration is not valid JSON \(line 1, column \d+\)$/u);
  assert.equal(trailing.message.includes(secret), false);
  // The unquoted value is the shape the parser answers with a snippet of the text.
  const unquoted = refusalOf(`{"HELUO_IAM_CLIENT_SECRET": ${secret}}`);
  assert.match(unquoted.message, /^the release configuration is not valid JSON(?: \(line \d+, column \d+\))?$/u);
  assert.equal(unquoted.message.includes(secret), false);
  assert.equal(unquoted.message.includes('synthetic'), false);
  const onLine = refusalOf('{\n  "HELUO_IAM_AUTH_MODE": "confidential",\n  "HELUO_IAM_CLIENT_ID": "client",\n  "x"\n}');
  assert.match(onLine.message, /not valid JSON \(line \d+, column \d+\)/u);
  // Nothing of the well-formed part shows either.
  assert.equal(onLine.message.includes('confidential'), false);
});

test('desktop declarations name the fields of the sections the shell reads', () => {
  const update = desktopUpdateConfigFromEnv({
    HELUO_DESKTOP_UPDATE_URL: 'http://update-5e2b.corp.example/feed/',
    HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true',
    HELUO_DESKTOP_UPDATE_CHANNEL: 'canary',
    HELUO_DESKTOP_UPDATE_PUBLIC_KEY: 'synthetic-public-key-5e2b',
  });
  const presentation = desktopPresentationConfigFromEnv({ HELUO_IAM_DISPLAY_NAME: '集团统一认证' });
  // The shell's own settings land in the desktop section of the same file.
  const sectionFields = new Set([...Object.keys(update), ...Object.keys(presentation)]);
  for (const [key, entry] of Object.entries(DESKTOP_DECLARATIONS)) {
    assert.equal(sectionFields.has(entry.field), true, `${key} names a field no desktop section carries`);
  }
});

test('network zone declarations name the entries of the packaged rules', () => {
  const declared = DECLARED_RELEASE_KEYS.filter(({ module }) => module === 'NETWORK_ZONE');
  // The list the build reads is the declaration, not a second hand-written one.
  assert.deepEqual(declared.map(({ key }) => key), [...NETWORK_ZONE_CONFIG_KEYS]);
  const origins = { dev: 'http://devops-4c8e.corp.example', office: 'http://devopsbg-4c8e.corp.example' };
  const env = Object.fromEntries(declared.map(({ key, field }) => [key, origins[field.split('.')[1]]]));
  const zones = networkZonesConfigFromEnv(env);
  assert.equal(Object.keys(zones).length, declared.length);
  // `networkZones.<id>` is where a value lands in the install section of the packaged file.
  for (const { key, field } of declared) {
    assert.equal(zones[field.split('.')[1]], env[key], `${key} does not reach ${field}`);
  }
});

test('which desktop extensions ship, and in which networks, is the enterprise\'s choice in the document', () => {
  const list = 'HELUO_DESKTOP_EXTENSIONS';
  const skills = desktopExtensionZonesKey('skills-manager');
  const experts = desktopExtensionZonesKey('experts');
  // Nothing listed: the package carries no desktop extension, and the build's input is null.
  assert.equal(desktopExtensionsConfigFromEnv({}), null);
  assert.equal(desktopExtensionsConfigFromEnv({ [list]: '  ', [skills]: '' }), null);
  // The list's order is kept; an extension without a zone key runs in both networks.
  assert.deepEqual(desktopExtensionsConfigFromEnv({ [list]: ' experts , skills-manager ' }), [{ role: 'experts' }, { role: 'skills-manager' }]);
  // Zones are written in the network order, whichever way round they were listed.
  assert.deepEqual(desktopExtensionsConfigFromEnv({ [list]: 'experts, skills-manager', [skills]: 'office, dev', [experts]: 'office' }),
    [{ role: 'experts', networkZones: ['office'] }, { role: 'skills-manager', networkZones: ['dev', 'office'] }]);
  const refused = (source, expected) => assert.throws(() => desktopExtensionsConfigFromEnv(source), (caught) => caught.code === 'CONFIG_INVALID' && expected.test(caught.message));
  refused({ [list]: 'skills-manager, tools' }, /HELUO_DESKTOP_EXTENSIONS lists tools, which is not a registered desktop extension \(registered: engineering, xiaoyuan, skills-manager, experts\)/u);
  refused({ [list]: 'skills-manager,skills-manager' }, /HELUO_DESKTOP_EXTENSIONS lists skills-manager twice/u);
  // A zone key counts only for an extension the list names.
  refused({ [list]: 'skills-manager', [experts]: 'dev' }, /HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES is set, but HELUO_DESKTOP_EXTENSIONS does not list experts/u);
  refused({ [experts]: 'dev' }, /HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES is set, but HELUO_DESKTOP_EXTENSIONS does not list experts/u);
  refused({ [list]: 'skills-manager', [skills]: 'dev, intranet' }, /HELUO_DESKTOP_EXTENSION_SKILLS_MANAGER_ZONES must list dev, office or both, at most once each/u);
  refused({ [list]: 'skills-manager', [skills]: 'dev,dev' }, /HELUO_DESKTOP_EXTENSION_SKILLS_MANAGER_ZONES must list dev, office or both/u);
  // The engineering suite and Xiaoyuan are roles like the others, and are never limited to a network.
  assert.deepEqual(desktopExtensionsConfigFromEnv({ [list]: 'engineering, xiaoyuan' }), [{ role: 'engineering' }, { role: 'xiaoyuan' }]);
  assert.equal(desktopExtensionZonesKey('engineering') in ENTERPRISE_CONFIG.build.keys, false);
  assert.equal(desktopExtensionZonesKey('xiaoyuan') in ENTERPRISE_CONFIG.build.keys, false);
});

test('the Xiaoyuan namespace is nine scalar keys: seven land in the unified file, the two tokens are delivered by a reference of their own', () => {
  const xiaoyuan = ENTERPRISE_CONFIG.xiaoyuan;
  assert.equal(xiaoyuan.owner, '@heluo/forge-plugin-xiaoyuan');
  assert.deepEqual(Object.keys(xiaoyuan.keys), [
    'HELUO_XIAOYUAN_DEV_API_BASE_URL', 'HELUO_XIAOYUAN_DEV_BROKER_URL', 'HELUO_XIAOYUAN_DEV_PULSAR_NAMESPACE', 'HELUO_XIAOYUAN_DEV_PULSAR_TOKEN',
    'HELUO_XIAOYUAN_OA_API_BASE_URL', 'HELUO_XIAOYUAN_OA_BROKER_URL', 'HELUO_XIAOYUAN_OA_PULSAR_NAMESPACE', 'HELUO_XIAOYUAN_OA_PULSAR_TOKEN',
    'HELUO_XIAOYUAN_BOT_NAME',
  ]);
  // Every key comes from the document: the employee package is built once, with the plugin.
  for (const [key, entry] of Object.entries(xiaoyuan.keys)) {
    assert.equal(entry.legacy, undefined, key);
    assert.equal(entry.required, false, key);
    assert.equal(entry.ci ?? true, true, key);
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), true, key);
    assert.equal(entry.sensitivity, entry.field.endsWith('.pulsarToken') ? 'secret' : 'private', key);
  }
  // The two connections and the bot name: the fields of the namespace the base publishes. Which
  // connection is in use is not a key: the plugin takes it from the network zone.
  assert.deepEqual(XIAOYUAN_CONFIG_KEYS.map((key) => xiaoyuan.keys[key].field), [
    'dev.apiBaseUrl', 'dev.brokerUrl', 'dev.pulsarNamespace', 'oa.apiBaseUrl', 'oa.brokerUrl', 'oa.pulsarNamespace', 'botName',
  ]);
  // The tokens are the secrets the employee build delivers by a reference of its own.
  assert.deepEqual(DELIVERED_SECRET_KEYS, ['HELUO_XIAOYUAN_DEV_PULSAR_TOKEN', 'HELUO_XIAOYUAN_OA_PULSAR_TOKEN']);
  assert.deepEqual(DELIVERED_SECRET_KEYS.map((key) => xiaoyuan.keys[key].ref), ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_oa_pulsar_token']);
  // What the build hands the secrets manifest: a key that is set, with its value as written. A blank
  // key is not set; a Xiaoyuan plugin the list names is then refused by the employee build, key by key.
  assert.deepEqual(deliveredSecretsFromEnv({
    HELUO_XIAOYUAN_DEV_PULSAR_TOKEN: 'synthetic-dev-token',
    HELUO_XIAOYUAN_OA_PULSAR_TOKEN: '   ',
    HELUO_IAM_CLIENT_SECRET: 'synthetic-client-secret',
    HELUO_XIAOYUAN_BOT_NAME: 'corp-helper',
  }), [{ plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', field: 'dev.pulsarToken', value: 'synthetic-dev-token' }]);
  assert.deepEqual(deliveredSecretsFromEnv({}), []);
});

test('no run-time source reads a release configuration key from the environment', () => {
  // Release keys are read by the build tools alone: a terminal receives configuration
  // and credential references. This is a static scan, so it proves only the read
  // forms a regular expression can see.
  const offenders = runtimeSources().flatMap((file) => runtimeReadsOfReleaseKeys(readFileSync(file, 'utf8')).map((key) => `${file}: ${key}`));
  assert.deepEqual(offenders, []);
  // The scanner sees the read forms it claims to.
  assert.deepEqual(runtimeReadsOfReleaseKeys('process.env.HELUO_IAM_CLIENT_ID'), ['HELUO_IAM_CLIENT_ID']);
  assert.deepEqual(runtimeReadsOfReleaseKeys("process.env['HELUO_DESKTOP_UPDATE_URL']"), ['HELUO_DESKTOP_UPDATE_URL']);
  assert.deepEqual(runtimeReadsOfReleaseKeys('os.LookupEnv("HELUO_GITEE_HOST")'), ['HELUO_GITEE_HOST']);
  // A look-alike name, a run-time variable and an undeclared key are not release keys.
  assert.deepEqual(runtimeReadsOfReleaseKeys('process.env.HELUO_IAM_CLIENT_ID_SUFFIX ?? process.env.HELUO_FORGE_STORE_DIRECTORY ?? process.env.HELUO_MARKET_TOKEN'), []);
  // The name of the configuration Secret is a build-tool variable, never a run-time one.
  assert.deepEqual(runtimeReadsOfReleaseKeys('process.env.HELUO_RELEASE_CONFIG'), []);
});

test('the standalone toolchain carries every validator and the declaration the maker loads', () => {
  for (const path of RELEASE_SUPPORT_FILES) {
    assert.match(path, /^(?:packages|services)\/[^/]+\/(?:src\/)?[^/]+\.mjs$/u, path);
    assert.equal(existsSync(join(REPO, path)) && statSync(join(REPO, path)).isFile(), true, `${path} is missing`);
  }
  // The declaration is one file at the shell's root: no per-package key table ships any more.
  assert.equal(RELEASE_SUPPORT_FILES.includes(DECLARATION_PATH), true);
  assert.equal(RELEASE_SUPPORT_FILES.some((path) => path.endsWith('/private-config.mjs')), false);
  assert.equal(RELEASE_SUPPORT_FILES.includes(`packages/forge-core-iam/src/${IAM_VALIDATOR_MODULES[0]}`), true);
  for (const name of GITEE_VALIDATOR_MODULES) assert.equal(RELEASE_SUPPORT_FILES.includes(`packages/forge-plugin-gitee/src/${name}`), true);
  // The build tools read the declaration alone: no run-time source imports it.
  const importers = runtimeSources().filter((file) => /enterprise-config\.mjs/u.test(readFileSync(file, 'utf8')));
  assert.deepEqual(importers, []);
});

test('the command lists every key and prints the skeleton of the document', () => {
  const run = (...args) => spawnSync(process.execPath, [COMMAND, ...args], { cwd: REPO, encoding: 'utf8' });
  const report = run('report');
  assert.equal(report.status, 0, report.stderr);
  // An administrator works from this list: every key, its description, and whether the document carries it.
  assert.match(report.stdout, /The only entry is the HELUO_RELEASE_CONFIG Secret of the release-bundle environment/u);
  for (const entry of [...DECLARED_RELEASE_KEYS, ...Object.entries(LEGACY_RELEASE_KEYS).map(([key, value]) => ({ key, ...value }))]) {
    assert.equal(report.stdout.includes(entry.key), true, entry.key);
    assert.ok(report.stdout.includes(entry.description), `${entry.key} does not show its description`);
  }
  // A key the document cannot carry says so, so that nobody puts it in the document.
  assert.match(report.stdout, /HELUO_IAM_CLIENT_SECRET_FILE\s+secret\s+path\s+optional\s+not in CI: /u);
  // The roles the extension list may name, with the package each one is.
  for (const { role, package: packageName } of DESKTOP_EXTENSION_REGISTRY) assert.match(report.stdout, new RegExp(`\\n  ${role}\\s+${packageName.replaceAll('.', '\\.')}`, 'u'));
  // The skeleton has every key the document may carry, and marks the three that are required.
  const skeleton = JSON.parse(run('template').stdout);
  assert.deepEqual(Object.keys(skeleton), [...RELEASE_DOCUMENT_KEYS]);
  assert.deepEqual(Object.entries(skeleton).filter(([, value]) => value !== '').map(([key]) => key), REQUIRED_KEYS);
  assert.deepEqual(Object.keys(JSON.parse(run('template', '--required').stdout)), REQUIRED_KEYS);
  for (const key of REQUIRED_KEYS) assert.equal(skeleton[key], '<required>', key);
  assert.deepEqual(template({ required: true }), run('template', '--required').stdout);
});

test('the command judges a document with the build\'s own rules and prints no value', (t) => {
  const run = (...args) => spawnSync(process.execPath, [COMMAND, ...args], { cwd: REPO, encoding: 'utf8' });
  const root = mkdtempSync(join(tmpdir(), 'forge-env-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const document = join(root, 'release-config.json');
  const write = (source) => writeFileSync(document, JSON.stringify(source, null, 2), { mode: 0o600 });
  // A document the build accepts.
  write(documentOf({ HELUO_DESKTOP_EXTENSIONS: 'skills-manager' }));
  const accepted = run('validate', document);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /^release configuration: \d+ of \d+ keys set, none refused\n$/u);
  const refused = (source, expected) => {
    write(source);
    const result = run('validate', document);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, expected);
    // Every value of the document is absent from what was printed, and so is its text as a whole.
    // A role of the extension list is a name from the registry, printed like a key's: the refusal
    // of a listed extension with keys missing names it.
    for (const value of Object.values(source)) {
      if (typeof value === 'string' && value.trim().length >= 8 && !ROLES.has(value.trim())) {
        assert.equal((result.stdout + result.stderr).includes(value.trim()), false, `a value of ${value.length} characters was printed`);
      }
    }
  };
  // The document's own refusals.
  refused({ ...documentOf(), HELUO_IAM_DISCOVERY_UR: 'synthetic-typo-sentinel-30bc' }, /CONFIG_UNKNOWN_KEY: unknown configuration key in the release configuration: HELUO_IAM_DISCOVERY_UR/u);
  refused({ ...documentOf(), HELUO_NACOS_PASSWORD: 'synthetic-nacos-sentinel-88ad' }, /CONFIG_INVALID: HELUO_NACOS_PASSWORD cannot come from the release configuration/u);
  // The build's: a required key the document leaves out, and a value its validator refuses.
  refused(documentOf({ HELUO_PUBLIC_LICENSE: '' }), /CONFIG_INVALID: HELUO_PUBLIC_LICENSE is not set; the build needs an explicit license decision/u);
  // The engineering suite's old switch is gone: a document that still carries it is refused by name,
  // so a suite nobody switched off cannot quietly leave the package.
  refused(documentOf({ HELUO_WITH_ENGINEERING: 'true' }), /CONFIG_UNKNOWN_KEY: unknown configuration key in the release configuration: HELUO_WITH_ENGINEERING/u);
  refused(documentOf({ HELUO_COMPANION_NPM_REGISTRY: 'registry-4d1e.corp.example' }), /CONFIG_INVALID: HELUO_COMPANION_NPM_REGISTRY must be an http\(s\) URL/u);
  refused(documentOf({ HELUO_COMPANION_NPM_REGISTRY: 'https://registry-4d1e.corp.example/' }), /CONFIG_INVALID: HELUO_COMPANION_NPM_REGISTRY is set, but HELUO_DESKTOP_EXTENSIONS does not list engineering/u);
  refused(documentOf({ HELUO_COMPANION_NPM_REGISTRY: 'https://registry-4d1e.corp.example/', HELUO_DESKTOP_EXTENSIONS: 'skills-manager' }),
    /CONFIG_INVALID: HELUO_COMPANION_NPM_REGISTRY is set, but HELUO_DESKTOP_EXTENSIONS does not list engineering/u);
  // Xiaoyuan is listed, or its keys are set: one without the other is refused, naming the keys.
  refused(documentOf({ HELUO_DESKTOP_EXTENSIONS: 'xiaoyuan' }), /CONFIG_INVALID: HELUO_DESKTOP_EXTENSIONS lists xiaoyuan, so its nine keys are required; not set: HELUO_XIAOYUAN_DEV_API_BASE_URL/u);
  refused(documentOf({ HELUO_XIAOYUAN_BOT_NAME: 'corp-helper' }), /CONFIG_INVALID: HELUO_XIAOYUAN_BOT_NAME is set, but HELUO_DESKTOP_EXTENSIONS does not list xiaoyuan/u);
  refused(documentOf({ HELUO_DESKTOP_EXTENSIONS: 'tools' }), /CONFIG_INVALID: HELUO_DESKTOP_EXTENSIONS lists tools, which is not a registered desktop extension/u);
  refused(documentOf({ HELUO_DESKTOP_EXTENSIONS: 'experts', HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES: 'dev' }),
    /DESKTOP_CONFIG_INVALID: HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES limits experts to networks, but the configuration gives no network zone entries/u);
  refused(documentOf({ HELUO_DESKTOP_UPDATE_URL: 'ftp://update-7c2a.corp.example/feed' }), /CONFIG_INVALID: HELUO_DESKTOP_UPDATE_URL must use https/u);
  // A document that is not JSON is reported by its position.
  writeFileSync(document, '{"HELUO_IAM_CLIENT_SECRET": "synthetic-unquoted-sentinel-9f3c",}\n');
  const malformed = run('validate', document);
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /CONFIG_INVALID: the release configuration is not valid JSON \(line 1, column \d+\)/u);
  assert.equal(malformed.stderr.includes('synthetic'), false);
  // A path that cannot be read, a missing argument and a command that no longer exists are refused by name.
  const missing = run('validate', join(root, 'absent.json'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /CONFIG_UNREADABLE: cannot read the release configuration document/u);
  for (const [args, expected] of [
    [['validate'], /BAD_ARGUMENT: validate needs the path of a release configuration document/u],
    [['stage'], /BAD_ARGUMENT: stage needs --output <file>/u],
    [['write'], /^usage: node scripts\/env-contract\.mjs report \[--json\] \| template \[--required\] \| validate <file> \| stage --output <file>/u],
    [['check-sync'], /^usage: node scripts\/env-contract\.mjs report/u],
    [['check-template'], /^usage: node scripts\/env-contract\.mjs report/u],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, expected);
  }
});

test('staging reads the Secret, masks each value and writes the document for the build', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'forge-env-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, 'staged', 'release-config.json');
  mkdirSync(dirname(output));
  const summary = join(root, 'summary.md');
  const source = documentOf({ HELUO_DESKTOP_EXTENSIONS: 'engineering, skills-manager' });
  const run = (document, extra = {}) => spawnSync(process.execPath, [COMMAND, 'stage', '--output', output], {
    cwd: REPO, encoding: 'utf8', env: { ...process.env, [RELEASE_CONFIG_SECRET]: document, ...extra },
  });
  // Without the Secret nothing is staged, and the message names the Secret.
  const absent = run('');
  assert.equal(absent.status, 1);
  assert.match(absent.stderr, /CONFIG_UNREADABLE: HELUO_RELEASE_CONFIG is not set: save the release configuration document as this Secret of the release-bundle environment/u);
  assert.equal(existsSync(output), false);
  // A document the build would refuse is not staged either.
  const refused = run(JSON.stringify({ ...source, HELUO_DESKTOP_EXTENSIONS: 'tools' }));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /CONFIG_INVALID: HELUO_DESKTOP_EXTENSIONS lists tools/u);
  assert.equal(existsSync(output), false);
  // A malformed one is refused without a word of its content, before any value is printed.
  const malformed = run('{"HELUO_IAM_CLIENT_SECRET": "synthetic-stage-sentinel-62d4",}');
  assert.equal(malformed.status, 1);
  assert.equal((malformed.stdout + malformed.stderr).includes('synthetic-stage'), false);
  assert.equal(malformed.stdout, '');

  const staged = run(JSON.stringify(source), { GITHUB_STEP_SUMMARY: summary });
  assert.equal(staged.status, 0, staged.stderr);
  const printed = staged.stdout.split('\n').filter((line) => line !== '');
  // The only lines are the masks and the count: no value is echoed as text.
  assert.match(printed.at(-1), /^staged \d+ of \d+ release configuration keys$/u);
  // The runner masks the Secret as one whole string, so every value long enough to be worth
  // a mask is registered as a mask of its own; a short one would strike a common word.
  const masks = printed.slice(0, -1);
  for (const [key, value] of Object.entries(source)) {
    assert.equal(masks.includes(`::add-mask::${value}`), value.length >= 8, key);
  }
  assert.equal(masks.some((line) => /^(?!::add-mask::)/u.test(line)), false);
  // The build gets the document as the build reads it, in a file only its owner may read.
  assert.equal(statSync(output).mode & 0o077, 0);
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), source);
  // The job summary names the keys the document gave and none of their values.
  const text = readFileSync(summary, 'utf8');
  assert.match(text, /^## Release configuration\n/u);
  for (const key of Object.keys(source)) assert.equal(text.includes(key), true, key);
  assert.equal(text.includes('HELUO_IAM_ISSUER'), true, 'a key the document left out is listed as not set');
  for (const value of Object.values(source).filter((value) => value.trim().length >= 8)) {
    assert.equal(text.includes(value.trim()), false, `the summary shows a value of ${value.length} characters`);
  }
  // A staged file is never replaced under a running build.
  const again = run(JSON.stringify(source));
  assert.equal(again.status, 1);
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), source);
});

test('the command runs from a path with a space and non-ASCII characters in it', (t) => {
  // The entry guard compares the path the command was invoked by with the module's own.
  // A file URL keeps a space percent-encoded, so a guard that compares against the URL
  // made every command exit 0 without a word.
  // The path starts from the real one: the temporary directory may lie behind a symlink
  // (`/var` on macOS), and the loader resolves the entry to its real location.
  const spaced = mkdtempSync(join(realpathSync(tmpdir()), '发布 contract '));
  t.after(() => rmSync(spaced, { recursive: true, force: true }));
  // The real command at the spaced path, with the repository's own library behind it.
  const entry = join(spaced, 'scripts', 'env-contract.mjs');
  mkdirSync(dirname(entry), { recursive: true });
  copyFileSync(COMMAND, entry);
  symlinkSync(join(REPO, 'scripts', 'lib'), join(spaced, 'scripts', 'lib'), 'junction');
  const run = (...args) => spawnSync(process.execPath, [entry, ...args], { cwd: REPO, encoding: 'utf8' });
  const report = run('report');
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /^release configuration contract \(names only, never values\)/u);
  assert.equal(run('template').status, 0);
  const usage = run('check-template');
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /^usage: node scripts\/env-contract\.mjs report \[--json\] \| template \[--required\] \| validate <file> \| stage --output <file>/u);
});

test('the contract report lists every key and no value', () => {
  const reported = contract();
  assert.equal(reported.schema, 'heluo-release-config-contract/1');
  assert.equal(reported.secret, 'HELUO_RELEASE_CONFIG');
  assert.deepEqual(reported.declared.map(({ key }) => key), DECLARED_RELEASE_KEYS.map(({ key }) => key));
  assert.deepEqual(reported.legacy.map(({ key }) => key), Object.keys(LEGACY_RELEASE_KEYS));
  assert.deepEqual(reported.document, [...RELEASE_DOCUMENT_KEYS]);
  assert.deepEqual(reported.desktopExtensions, DESKTOP_EXTENSION_REGISTRY);
  const text = JSON.stringify(reported);
  for (const { key } of reported.declared) assert.equal(text.includes(key), true);
  // Names, kinds and routing only.
  assert.doesNotMatch(text, /corp\.example|synthetic-|password=|secret=/u);
});
