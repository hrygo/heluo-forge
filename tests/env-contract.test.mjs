/**
 * Release configuration contract (CORP-DSH-ENG-005): one declaration is the source of every key,
 * a key's one name being its path in the document, and the one Secret that carries the values is
 * that document, with one section per plugin.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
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

import { ENTERPRISE_CONFIG, ENTERPRISE_CONFIG_SCHEMA, extensionDirectoryOf, extensionZonesPath } from '../services/forge-desktop/enterprise-config.mjs';
import {
  BUILD_INPUT_PATHS,
  DECLARED_RELEASE_KEYS,
  DELIVERED_SECRET_KEYS,
  DESKTOP_EXTENSION_CONFIG_PATHS,
  DISABLED_EXTENSIONS_PATH,
  DESKTOP_EXTENSION_REGISTRY,
  DESKTOP_PATHS,
  GITEE_ENTRIES,
  IAM_ENTRIES,
  LEGACY_RELEASE_KEYS,
  NETWORK_ZONE_PATHS,
  RELEASE_CONFIG_SECRET,
  RELEASE_DOCUMENT_KEYS,
  RELEASE_DOCUMENT_PARTS,
  RELEASE_DOCUMENT_SECTIONS,
  RELEASE_SECRETS,
  XIAOYUAN_CONFIG_KEYS,
  XIAOYUAN_PATHS,
  credentialRefOf,
  declarationProblems,
  deliveredSecretsOf,
  desktopExtensionZonesPath,
  buildConfigFromJsonText,
  desktopExtensionsOf,
  desktopPresentationOf,
  desktopTrustedOpenOf,
  desktopUpdateOf,
  extensionDelivers,
  fieldProblems,
  networkZonesOf,
  releaseConfigFromJsonText,
  releaseDocumentOf,
  releaseDocumentText,
  releaseEntryOf,
  releasePathOf,
  releaseSectionOf,
  scopedToExtensions,
} from '../scripts/lib/release-config.mjs';
import { GITEE_VALIDATOR_MODULES, IAM_VALIDATOR_MODULES, RELEASE_SUPPORT_FILES, parseEnvConfig } from '../scripts/lib/private-bundle.mjs';
import { RELEASE_CONFIG_READ } from '../scripts/lib/repo-rules.mjs';
import { SCHEMA_DIALECT, SCHEMA_PATH, contract, schema, template } from '../scripts/env-contract.mjs';
import { ENVIRONMENT_TOKEN_REFS } from '../packages/forge-plugin-xiaoyuan/src/config.mjs';
import { CONFIG_FIELDS } from '../packages/forge-core-iam/src/config.mjs';
import { VALUES, XIAOYUAN, XIAOYUAN_LISTED, buildConfigTextOf } from './support/employee-package-fixture.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const DECLARATION_PATH = 'services/forge-desktop/enterprise-config.mjs';
const WORKFLOW_PATH = '.github/workflows/release-bundle.yml';
const WORKFLOW = readFileSync(join(REPO, WORKFLOW_PATH), 'utf8');
/** The workflow without its comments: a comment quotes and maps nothing. */
const LIVE_WORKFLOW = WORKFLOW.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
const COMMAND = join(REPO, 'scripts/env-contract.mjs');
const KINDS = ['url', 'host', 'path', 'integer', 'boolean', 'enum', 'list', 'mapping', 'text'];
/** The three keys that are always required, where the administrator writes them. */
const REQUIRED_PATHS = ['plugin.iam.authMode', 'plugin.iam.clientId', 'common.build.publicLicense'];
// How the build configuration names an extension: by its directory, or by its full package name.
const DIRECTORY_OR_PACKAGE = new Set(DESKTOP_EXTENSION_REGISTRY.flatMap(({ package: packageName, directory }) => [packageName, directory]));
/** An update signing key made for the tests: the public key as a PEM, as the document carries it (one line), and without its BEGIN and END lines. */
const UPDATE_KEY = (() => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  return {
    privateKey, pem,
    oneLine: pem.replace(/[\r\n]+/gu, ''),
    body: pem.replace(/-----(?:BEGIN|END) PUBLIC KEY-----|[\r\n]+/gu, ''),
  };
})();

/** The fixture's values as every source carries them. */
const flatOf = (extra = {}) => ({ ...VALUES, 'common.build.publicLicense': 'UNLICENSED', ...extra });

/** A document the build accepts: the same values, in the two parts of the document the way the Secret is written. */
function documentOf(extra = {}) {
  return releaseDocumentOf(flatOf(extra));
}

/** The same document with one leaf added or replaced, at its path: `withLeaf(source, 'plugin.xiaoyuan.dev.secrets.pulsarToken', 'x')`. */
function withLeaf(source, path, value) {
  const [part, section, ...steps] = path.split('.');
  const document = { ...source, [part]: { ...source[part] } };
  let at = (document[part][section] = { ...document[part][section] });
  for (const step of steps.slice(0, -1)) at = (at[step] = { ...at[step] });
  at[steps.at(-1)] = value;
  return document;
}

/**
 * The repository's build configuration as a rehearsal names it, `--build-config <file>`: the
 * extension keys of a values object, written the way `deploy/build.json` is. The arguments name
 * the file; the command reads the checkout's own when they are left out.
 */
/** Each file of its own: arguments taken earlier keep naming the list they were made with. */
let buildConfigFiles = 0;
function buildConfigArgs(root, values = {}) {
  const file = join(root, `build-${buildConfigFiles++}.json`);
  writeFileSync(file, buildConfigTextOf(values));
  return ['--build-config', file];
}

/** Every string leaf of a document with its path, in the order it is written. */
const leavesOf = (value, prefix = '') => (value !== null && typeof value === 'object'
  ? Object.entries(value).flatMap(([name, inner]) => leavesOf(inner, prefix === '' ? name : `${prefix}.${name}`))
  : [[prefix, value]]);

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

/** The real declaration with one entry moved to another path in its section, and replaced: the key is the path. */
function declarationMoving(namespace, from, to, patch = {}) {
  const keys = ENTERPRISE_CONFIG[namespace].keys;
  const { [from]: entry, ...rest } = keys;
  return { ...ENTERPRISE_CONFIG, [namespace]: { ...ENTERPRISE_CONFIG[namespace], keys: { ...rest, [to]: { ...entry, ...patch } } } };
}

/** The real declaration with the build namespace's registry or keys replaced. */
function declarationWithBuild(patch) {
  return { ...ENTERPRISE_CONFIG, build: { ...ENTERPRISE_CONFIG.build, ...patch } };
}


test('the declaration passes its own check, and the check refuses each malformation', () => {
  assert.deepEqual(declarationProblems(), []);
  assert.deepEqual(fieldProblems(), []);
  const rejected = (config, expected) => assert.match(declarationProblems(config).join('\n'), expected);
  // A key is the path the value has in its section, a declared key or a legacy one: a name has
  // no second spelling.
  for (const to of ['issuer..extra', '.issuer', 'issuer extra', 'issuer.']) {
    rejected(declarationMoving('iam', 'issuer', to), new RegExp(`iam\\.${to.replaceAll('.', '\\.')}: the key is the dot-separated path of the value in its section`, 'u'));
  }
  rejected(declarationMoving('skillsManager', 'dev.serverUrl', 'SKILLS SERVER_URL'), /skillsManager\.SKILLS SERVER_URL: the key is the dot-separated path of the value in its section/u);
  // A value that is not a secret lands in the configuration field of its own path. Written under
  // `secrets`, it would be lifted out of the section as a secret and never reach the plugin; a
  // `field` is written only when the value lands somewhere else, and then as a path.
  rejected(declarationMoving('iam', 'issuer', 'secrets.issuer'), /iam\.secrets\.issuer: only a secret sits under secrets/u);
  rejected(declarationWith('iam', 'issuer', { field: 'issuer' }), /iam\.issuer: field is written only when the value lands somewhere else than its path/u);
  rejected(declarationWith('iam', 'issuer', { field: 'issuer..url' }), /iam\.issuer: the field is dot-separated names/u);
  rejected(declarationWith('iam', 'issuer', { refField: 'issuerRef' }), /iam\.issuer: only a secret lands in a credential reference/u);
  rejected(declarationWith('iam', 'issuer', { ref: 'iam-issuer' }), /iam\.issuer: only a secret lands in a credential reference/u);
  // A secret fills no field and writes no reference: both follow from where it sits. It sits in the
  // `secrets` group of the block it belongs to — nowhere else, under `secrets` exactly once and
  // with a name after it — or the token would be lifted out of the section at one place and
  // written to the credential store under another.
  const token = 'dev.secrets.pulsarToken';
  const under = 'a secret sits under secrets in the block it belongs to, as secrets.<name>';
  rejected(declarationMoving('xiaoyuan', token, 'dev.pulsarToken'), new RegExp(`xiaoyuan\\.dev\\.pulsarToken: ${under}`, 'u'));
  rejected(declarationMoving('iam', 'secrets.clientSecret', 'clientSecret'), new RegExp(`iam\\.clientSecret: ${under}`, 'u'));
  rejected(declarationMoving('xiaoyuan', token, 'dev.secrets'), new RegExp(`xiaoyuan\\.dev\\.secrets: ${under}`, 'u'));
  rejected(declarationMoving('xiaoyuan', token, 'dev.secrets.secrets.pulsarToken'), new RegExp(`xiaoyuan\\.dev\\.secrets\\.secrets\\.pulsarToken: ${under}`, 'u'));
  rejected(declarationWith('xiaoyuan', token, { field: 'dev.pulsarToken' }), new RegExp(`xiaoyuan\\.${token}: a secret fills no field`, 'u'));
  rejected(declarationWith('xiaoyuan', token, { ref: 'dev_token' }), new RegExp(`xiaoyuan\\.${token}: a secret's reference follows from its place under secrets`, 'u'));
  // Two secrets whose places differ only by `secrets` are delivered under one reference: one in
  // the section's own group and one in a network's is fine, two that read the same are not.
  assert.deepEqual(declarationProblems(declarationMoving('xiaoyuan', 'office.secrets.pulsarToken', 'secrets.office.pulsarToken')), []);
  rejected(declarationMoving('xiaoyuan', 'office.secrets.pulsarToken', 'secrets.dev.pulsarToken'),
    /xiaoyuan\.secrets\.dev\.pulsarToken: two secrets are delivered under xiaoyuan_dev_pulsar_token, the other is xiaoyuan\.dev\.secrets\.pulsarToken/u);
  // A secret that belongs to the plugin as a whole sits in the `secrets` of its section; the
  // reference still follows from its name.
  assert.deepEqual(declarationProblems(declarationMoving('xiaoyuan', token, 'secrets.devToken')), []);
  // The build's own inputs have no configuration field: one would land nowhere.
  rejected(declarationWith('build', 'companionNpmRegistry', { field: 'registry' }), /build\.companionNpmRegistry: the build's own inputs have no field/u);
  // A secret without a validator would be written without being checked, and one whose reference a
  // field of its owner's configuration names must say which field.
  rejected(declarationWith('iam', 'secrets.clientSecret', { validate: undefined }), /iam\.secrets\.clientSecret: a secret validates its value/u);
  rejected(declarationWith('iam', 'secrets.clientSecret', { refField: '' }), /iam\.secrets\.clientSecret: refField names the field that holds the credential reference/u);
  // What a section is, shown above it in the type declaration, is a line of text or nothing.
  rejected({ ...ENTERPRISE_CONFIG, iam: { ...ENTERPRISE_CONFIG.iam, description: '  ' } }, /namespace iam: the description of its section is a line of text/u);
  rejected({ ...ENTERPRISE_CONFIG, iam: { ...ENTERPRISE_CONFIG.iam, description: ['身份'] } }, /namespace iam: the description of its section is a line of text/u);
  assert.deepEqual(declarationProblems({ ...ENTERPRISE_CONFIG, iam: { ...ENTERPRISE_CONFIG.iam, description: undefined } }), []);
  // A key the document cannot carry says why: otherwise nobody can tell an omission from a decision.
  rejected(declarationWith('gitee', 'host', { reason: undefined }), /gitee\.host: a key the document cannot carry says why/u);
  // The report is the administrator's only guidance: a key without a description would
  // leave a blank line in it, in a legacy shape or not.
  rejected(declarationWith('iam', 'issuer', { description: '  ' }), /iam\.issuer: description is required/u);
  rejected(declarationWith('iam', 'issuer', { description: undefined }), /iam\.issuer: description is required/u);
  rejected(declarationWith('xiaoyuan', 'botName', { description: undefined }), /xiaoyuan\.botName: description is required/u);
  rejected(declarationWith('iam', 'issuer', { sensitivity: 'internal' }), /iam\.issuer: sensitivity/u);
  rejected(declarationWith('iam', 'issuer', { kind: 'object' }), /iam\.issuer: kind object/u);
  rejected(declarationWith('iam', 'issuer', { required: 'no' }), /iam\.issuer: required must be a boolean/u);
  // A namespace outside the order would drop its keys from every list without a word.
  const added = { ...ENTERPRISE_CONFIG, extra: { owner: null, under: 'common', keys: { url: { sensitivity: 'private', kind: 'url', required: false, description: 'an entry that is in no list' } } } };
  rejected(added, /namespace extra holds declared keys but is not in the declaration order/u);
  // A namespace that is not an object, and an entry that is not an object, are named as
  // such instead of failing further on with a type error.
  rejected({ ...ENTERPRISE_CONFIG, extra: null }, /namespace extra must be an object with an owner and its keys/u);
  const brokenEntry = (value) => ({ ...ENTERPRISE_CONFIG, iam: { ...ENTERPRISE_CONFIG.iam, keys: { ...ENTERPRISE_CONFIG.iam.keys, issuer: value } } });
  rejected(brokenEntry(undefined), /iam\.issuer: the entry must be an object/u);
  rejected(brokenEntry(['issuer']), /iam\.issuer: the entry must be an object/u);
  // The field check leaves such an entry to the declaration check instead of failing on it.
  assert.deepEqual(fieldProblems(brokenEntry(undefined)), []);
  // A key whose path, or whose landing, is not a field its owner's configuration accepts would be
  // written nowhere.
  assert.match(fieldProblems(declarationMoving('iam', 'issuer', 'issuerUrl')).join('\n'), /iam\.issuerUrl is not a field the IAM configuration accepts/u);
  assert.match(fieldProblems(declarationMoving('gitee', 'host', 'hostname')).join('\n'), /gitee\.hostname is not a field the Gitee configuration accepts/u);
  assert.match(fieldProblems(declarationWith('iam', 'issuer', { field: 'issuerUrl' })).join('\n'), /iam\.issuerUrl is not a field the IAM configuration accepts/u);
  // The spelling of an environment variable names no field the plugin's configuration accepts.
  assert.match(fieldProblems(declarationMoving('iam', 'issuer', 'HELUO_IAM_ISSUER')).join('\n'), /iam\.HELUO_IAM_ISSUER is not a field the IAM configuration accepts/u);
  assert.deepEqual(fieldProblems(declarationWith('iam', 'issuer', { field: 'discoveryUrl' })), [], 'a landing the configuration accepts is accepted');
  // The one maker-side IAM field is not in the plugin's configuration on purpose, and the check knows it.
  assert.equal(CONFIG_FIELDS.includes('allowInsecureHttp'), false);
  // A path that is a value and a group of values at once could be read neither way.
  rejected(declarationMoving('xiaoyuan', 'botName', 'dev'), /xiaoyuan: xiaoyuan\.dev is a value and a group of values at once/u);
  rejected(declarationMoving('iam', 'clientId', 'managedModels'), /iam: iam\.managedModels is a value and a group of values at once/u);
  // A section is named once: two namespaces under one name would read as one plugin.
  rejected({ ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, section: 'iam' } }, /namespace desktop: the section iam is already the section of iam/u);
  rejected({ ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, section: 'Network Zones' } }, /namespace desktop: the section name is lower case, with a dash between words/u);
  // A section may take the name of a role, dash included.
  assert.deepEqual(declarationProblems({ ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, section: 'devops-workbench' } }), []);
  // A namespace says which part of the document holds its section, and names one of the two.
  rejected({ ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, under: undefined } }, /namespace desktop: say whether its section sits under common or plugin/u);
  rejected({ ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, under: 'plugins' } }, /namespace desktop: say whether its section sits under common or plugin/u);
  // A key's path in the document is built from its section and its own path, and from nothing else.
  assert.equal(releasePathOf('build', 'publicLicense'), 'common.build.publicLicense');
  assert.equal(releasePathOf('build', extensionZonesPath('forge-plugin-experts')), 'common.build.extensionZones.forge-plugin-experts');
  assert.equal(releasePathOf('network', 'office'), 'common.networkZones.office');
});

test('the desktop extension registry is well formed: every plugin besides the enterprise base is one package with its directory, its role and its two keys', () => {
  const registered = ENTERPRISE_CONFIG.build.extensions;
  assert.deepEqual(declarationProblems(declarationWithBuild({ extensions: [] })), ['build.extensions must list the extensions an employee package can carry besides the enterprise base']);
  assert.match(declarationProblems(declarationWithBuild({ extensions: undefined })).join('\n'), /build\.extensions must list/u);
  const one = (extensions) => declarationProblems(declarationWithBuild({ extensions })).join('\n');
  // An extension is the package that implements it; everything it is called follows from that.
  assert.match(one([{ role: 'tools', package: 'forge-plugin-tools', zoneKey: true }]), /build\.extensions: an extension names the package that implements it, as @heluo\/forge-plugin-xiaoyuan/u);
  assert.match(one([{ role: 'tools', package: undefined, zoneKey: true }]), /build\.extensions: an extension names the package that implements it/u);
  // Its role is what the package's manifest row and directory are named by: lower case, with dashes, and its own.
  assert.match(one([{ role: 'Skills_Manager', package: '@heluo/forge-plugin-skills-manager', zoneKey: true }]), /build\.extensions: forge-plugin-skills-manager: a role is lower case with dashes/u);
  assert.match(one([{ role: 7, package: '@heluo/forge-plugin-skills-manager', zoneKey: true }]), /build\.extensions: forge-plugin-skills-manager: a role is lower case with dashes/u);
  assert.match(one([...registered, { role: 'experts', package: '@heluo/forge-plugin-other', zoneKey: true }]), /build\.extensions: forge-plugin-other: the role experts is that of another extension/u);
  assert.match(one([...registered, { role: 'other', package: '@heluo/forge-plugin-experts', zoneKey: true }]), /build\.extensions: forge-plugin-experts is registered twice/u);
  assert.match(one([...registered, { role: 'other', package: '@heluo/forge-plugin-experts', zoneKey: true }]), /build\.extensions: @heluo\/forge-plugin-experts implements two roles/u);
  assert.match(one([...registered, { role: 'tools', package: '@heluo/forge-plugin-tools', zoneKey: 'yes' }]), /build\.extensions: forge-plugin-tools has a zoneKey that is not true or false/u);
  // An extension that can be limited to a network needs its zone key, under its directory; one that cannot takes none.
  assert.match(one([...registered, { role: 'tools', package: '@heluo/forge-plugin-tools', zoneKey: true }]), /build\.extensions: forge-plugin-tools has no extensionZones\.forge-plugin-tools/u);
  assert.match(one(registered.map((entry) => (entry.role === 'experts' ? { ...entry, zoneKey: false } : entry))), /build\.extensionZones\.forge-plugin-experts: forge-plugin-experts is not limited to networks and takes no zone key/u);
  // A zone key without its extension in the registry names a directory the package could never carry.
  assert.match(one(registered.slice(0, 2)), /build\.extensionZones\.forge-plugin-skills-manager: no registered extension has this directory/u);
  const withoutList = Object.fromEntries(Object.entries(ENTERPRISE_CONFIG.build.keys).filter(([key]) => key !== 'desktopExtensions'));
  assert.match(declarationProblems(declarationWithBuild({ keys: withoutList })).join('\n'), /build\.keys must declare desktopExtensions/u);
  // The real registry: everything the package can carry besides the enterprise base, each a workspace
  // package in the directory of its name without the scope, and a zone key for each one that can be
  // limited to networks.
  assert.deepEqual(DESKTOP_EXTENSION_REGISTRY.map(({ role, package: packageName, directory, zoneKey }) => [role, packageName, directory, zoneKey]), [
    ['engineering', '@heluo/forge-engineering-bundle', 'forge-engineering-bundle', false],
    ['xiaoyuan', '@heluo/forge-plugin-xiaoyuan', 'forge-plugin-xiaoyuan', true],
    ['skills-manager', '@heluo/forge-plugin-skills-manager', 'forge-plugin-skills-manager', true],
    ['experts', '@heluo/forge-plugin-experts', 'forge-plugin-experts', true],
    ['devops-workbench', '@heluo/forge-plugin-devops-workbench', 'forge-plugin-devops-workbench', false],
    ['egm', '@heluo/forge-plugin-egm', 'forge-plugin-egm', false],
    ['desktop-actions', '@heluo/forge-plugin-desktop-actions', 'forge-plugin-desktop-actions', false],
  ]);
  assert.deepEqual(DESKTOP_EXTENSION_CONFIG_PATHS, ['common.build.desktopExtensions', 'common.build.disabledExtensions',
    ...registered.filter(({ zoneKey }) => zoneKey).map(({ package: packageName }) => desktopExtensionZonesPath(extensionDirectoryOf(packageName)))]);
  for (const { package: packageName, directory } of DESKTOP_EXTENSION_REGISTRY) {
    const manifest = join(REPO, 'packages', directory, 'package.json');
    assert.equal(existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === packageName, true, `${packageName} is the workspace package of packages/${directory}`);
  }
  assert.equal(desktopExtensionZonesPath('forge-plugin-skills-manager'), 'common.build.extensionZones.forge-plugin-skills-manager');
});


test('the makers read the declaration: no key table is kept a second time', () => {
  // The declaration is data: the standalone toolchain carries it without any import closure.
  assert.doesNotMatch(readFileSync(join(REPO, DECLARATION_PATH), 'utf8'), /^\s*import\s/mu);
  assert.equal(ENTERPRISE_CONFIG_SCHEMA, 'heluo-enterprise-config/1');
  // The entries the makers read are the declaration's own keys, each with the document path built
  // from its section and its own path.
  for (const [namespace, entries] of [['iam', IAM_ENTRIES], ['gitee', GITEE_ENTRIES]]) {
    assert.deepEqual(Object.keys(entries), Object.keys(ENTERPRISE_CONFIG[namespace].keys).map((key) => releasePathOf(namespace, key)));
    for (const [key, declared] of Object.entries(ENTERPRISE_CONFIG[namespace].keys)) {
      const entry = entries[releasePathOf(namespace, key)];
      assert.equal(entry.sectionPath, key, key);
      assert.equal(entry.field, declared.field, key);
      assert.equal(entry.kind, declared.kind, key);
      assert.equal(entry.sensitivity, declared.sensitivity, key);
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
  const entries = [...DECLARED_RELEASE_KEYS, ...Object.entries(LEGACY_RELEASE_KEYS).map(([path, entry]) => ({ path, ...entry }))];
  for (const entry of entries) {
    assert.equal(typeof entry.description, 'string', entry.path);
    assert.ok(entry.description.trim().length > 0, `${entry.path} has no description`);
  }
  // A key the document cannot carry needs no administrator, and says why it cannot.
  for (const entry of DECLARED_RELEASE_KEYS.filter(({ ci }) => ci === false)) {
    assert.equal(typeof entry.reason, 'string', entry.path);
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(entry.path), false, entry.path);
  }
  // The client secret reaches CI in the document; the file variant is the standalone maker's alone.
  assert.equal(RELEASE_DOCUMENT_KEYS.includes('plugin.iam.secrets.clientSecret'), true);
  assert.equal(RELEASE_DOCUMENT_KEYS.includes('plugin.iam.secrets.clientSecretFile'), false);
  assert.match(ENTERPRISE_CONFIG.iam.keys['secrets.clientSecretFile'].reason, /只供独立制包器/u);
});


test('no declared key carries a legacy marker once plugin.nacos is replaced by plugin.skills-manager', () => {
  assert.deepEqual(Object.keys(LEGACY_RELEASE_KEYS), []);
  const marked = Object.values(ENTERPRISE_CONFIG).flatMap((group) => Object.entries(group.keys).filter(([, entry]) => entry.legacy !== undefined).map(([key]) => key));
  assert.deepEqual(marked, []);
});


test('every declared key is well formed, is a path, and lands in exactly one place', () => {
  const seen = new Set();
  for (const entry of DECLARED_RELEASE_KEYS) {
    const { path: key, sectionPath, namespace, sensitivity, kind, required, ci, reason } = entry;
    // The one name of a key is its path: no key is spelled as an environment variable.
    assert.match(key, /^[a-z]+(?:\.[A-Za-z0-9_-]+)+$/u, key);
    assert.equal(key.startsWith('HELUO_'), false, `${key}: no key is named as an environment variable`);
    assert.equal(key, releasePathOf(namespace, sectionPath), `${key} is its section's path with its own`);
    assert.equal(seen.has(key), false, `${key} is declared twice`);
    seen.add(key);
    assert.ok(['public', 'private', 'secret'].includes(sensitivity), `${key}: sensitivity`);
    assert.ok(KINDS.includes(kind), `${key}: kind ${kind}`);
    assert.equal(typeof required, 'boolean', `${key}: required`);
    if (ci === false) assert.equal(typeof reason, 'string', `${key}: a key the document cannot carry says why`);
    // What the declaration itself states, beside the attributes every key has.
    const { field, ref, refField, validate } = ENTERPRISE_CONFIG[namespace].keys[sectionPath];
    const steps = sectionPath.split('.');
    const secrets = steps.filter((step) => step === RELEASE_SECRETS).length;
    if (namespace === 'build') {
      assert.equal(field, undefined, `${key}: the build's own inputs have no field`);
    } else if (sensitivity !== 'secret') {
      // A value lands in the configuration field of its own path, unless `field` says it lands
      // elsewhere; it sits under `secrets` nowhere and in no credential reference.
      assert.equal(secrets, 0, `${key}: only a secret sits under secrets`);
      assert.equal([ref, refField].filter((value) => value !== undefined).length, 0, `${key}: only a secret lands in a credential reference`);
      if (field !== undefined) assert.notEqual(field, sectionPath, `${key}: field is written only when the value lands somewhere else than its path`);
    } else {
      // A secret sits under `secrets` once, with a name after it, fills no field and writes no
      // reference. It is delivered under the reference that follows from its place — which the
      // aggregated entry then carries, as the secrets manifest reads it — unless a field of its
      // owner's configuration names the reference, which `refField` says.
      assert.equal(secrets, 1, `${key}: a secret sits under secrets`);
      assert.notEqual(steps.at(-1), 'secrets', `${key}: a secret has a name under secrets`);
      assert.equal(field, undefined, `${key}: a secret fills no field`);
      assert.equal(ref, undefined, `${key}: a secret's reference is not written`);
      assert.equal(typeof validate, 'function', `${key}: a secret validates its value`);
      if (refField === undefined) {
        const name = steps.filter((step) => step !== 'secrets').join('.');
        assert.deepEqual([entry.field, entry.ref], [name, credentialRefOf(namespace, name)], `${key}: delivered under the reference its place gives`);
      } else {
        assert.equal(typeof refField, 'string', `${key}: refField names the field that holds the credential reference`);
        // The aggregated entry says which field holds the reference: the maker reads it from there.
        assert.equal(entry.refField, refField, `${key}: the entry says which field holds the credential reference`);
        assert.deepEqual([entry.field, entry.ref], [undefined, undefined], `${key}: delivered under what the field holds`);
      }
    }
  }
  // The document is the one entry for the enterprise's values, so it carries the build's own inputs,
  // public or private: the license and the companion registry, and the client secret.
  for (const key of ['common.build.publicLicense', 'common.build.companionNpmRegistry', 'plugin.iam.secrets.clientSecret']) {
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), true, key);
  }
  // Which extensions ship is the repository's decision, in its build configuration: no key of
  // the list comes from the document, and each says where it comes from.
  for (const key of DESKTOP_EXTENSION_CONFIG_PATHS) {
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), false, key);
    assert.match(releaseEntryOf(key).reason, /deploy\/build\.json/u, `${key} says it comes from the build configuration`);
    assert.equal(releaseEntryOf(key).sensitivity, 'public', `${key}: it is written in the repository`);
  }
  // The engineering suite has no switch of its own: it is one role of the extension list.
  assert.equal(RELEASE_DOCUMENT_KEYS.includes('common.build.withEngineering'), false);
  // The Gitee keys have no row in the employee package to reach and the file variant of the
  // client secret is the standalone maker's alone: neither comes from the document.
  for (const key of [...Object.keys(GITEE_ENTRIES), 'plugin.iam.secrets.clientSecretFile']) {
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), false, key);
  }
  // The document has one section per namespace, and every key sits at exactly one path of its
  // section: carried by the document exactly when the declaration says it may be.
  assert.deepEqual(RELEASE_DOCUMENT_SECTIONS.map(({ name }) => name), ['iam', 'gitee', 'xiaoyuan', 'skills-manager', 'telemetry', 'desktop', 'networkZones', 'pluginMarket', 'build']);
  const placed = new Set();
  // Each namespace says which part of the document holds its section: the plugins' own values
  // under `plugin`, what belongs to no plugin under `common`, which is written first.
  assert.deepEqual(RELEASE_DOCUMENT_PARTS, ['common', 'plugin']);
  assert.deepEqual(Object.fromEntries(RELEASE_DOCUMENT_SECTIONS.map(({ namespace, under }) => [namespace, under])), {
    iam: 'plugin', gitee: 'plugin', xiaoyuan: 'plugin', skillsManager: 'plugin', telemetry: 'plugin', desktop: 'common', network: 'common', pluginMarket: 'common', build: 'common',
  });
  for (const { under, name, leaves } of RELEASE_DOCUMENT_SECTIONS) {
    for (const { path, steps, ci } of leaves) {
      assert.equal(path, `${under}.${name}.${steps.join('.')}`, `${path} sits under ${under}, in its section`);
      assert.equal(placed.has(path), false, `${path} is the path of two keys`);
      placed.add(path);
      assert.equal(RELEASE_DOCUMENT_KEYS.includes(path), ci, `${path} is carried by the document exactly when the declaration says it`);
    }
  }
  for (const key of RELEASE_DOCUMENT_KEYS) assert.equal(placed.has(key), true, `${key} has a path`);
  // A key is written where the plugin reads it: the field of its path, grouped the way the plugin
  // groups it. Only the network entries land elsewhere, in the install section of the packaged file.
  assert.deepEqual(DESKTOP_PATHS, {
    feedUrl: 'common.desktop.feedUrl', channel: 'common.desktop.channel', publicKey: 'common.desktop.publicKey',
    allowInsecureHttp: 'common.desktop.allowInsecureHttp', iamDisplayName: 'common.desktop.iamDisplayName',
    'iam.sessionReuse': 'common.desktop.iam.sessionReuse',
    'iam.trustedOpenOrigins': 'common.desktop.iam.trustedOpenOrigins', 'iam.trustedOpenCallbacks': 'common.desktop.iam.trustedOpenCallbacks',
  });
  assert.deepEqual(NETWORK_ZONE_PATHS, { dev: 'common.networkZones.dev', office: 'common.networkZones.office' });
  for (const { path, field } of DECLARED_RELEASE_KEYS.filter(({ namespace, sensitivity }) => !['network', 'build'].includes(namespace) && sensitivity !== 'secret')) {
    assert.equal(field, undefined, `${path} lands in the field of its own path`);
  }
  assert.equal(RELEASE_CONFIG_SECRET, 'HELUO_RELEASE_CONFIG');
  assert.equal(RELEASE_DOCUMENT_KEYS.includes(RELEASE_CONFIG_SECRET), false, 'the name of the Secret is not a key of the document');
});


test('the configuration file a local drill still uses accepts what the declaration knows, and nothing else', () => {
  // CI is the only entry for a value. The file parser remains for local drills and for the
  // standalone toolchain, so what it accepts is held to the declaration here, by calling it: no
  // second list of file keys is kept. A line of the file is a path and its value, as a document
  // is; the build's own inputs are the exception, which a rehearsal gives as options.
  const accepted = (key) => {
    try {
      parseEnvConfig(`${key}=value`, { allowSecret: true });
      return true;
    } catch (error) {
      if (error.code === 'CONFIG_UNKNOWN_KEY') return false;
      throw error;
    }
  };
  const entries = [...DECLARED_RELEASE_KEYS, ...Object.entries(LEGACY_RELEASE_KEYS).map(([path, entry]) => ({ path, ...entry }))];
  for (const { path } of entries) {
    // Every key that configures a package is read from a file, the Xiaoyuan keys included; only the
    // license and the companion registry are not, and they are not paths of a file key either.
    assert.equal(accepted(path), !Object.values(BUILD_INPUT_PATHS).includes(path) && !DESKTOP_EXTENSION_CONFIG_PATHS.includes(path), path);
  }
  // The extension list and its zone keys decide what the package carries, and come from the
  // repository's build configuration alone: a drill states them there, not in a file of keys.
  assert.deepEqual(DESKTOP_EXTENSION_CONFIG_PATHS.filter(accepted), []);
  // A mistyped path is refused by name, and so is the spelling of an environment variable.
  assert.throws(() => parseEnvConfig('plugin.iam.issuerUrl=value'), { code: 'CONFIG_UNKNOWN_KEY', message: /unknown key "plugin\.iam\.issuerUrl"/u });
  assert.throws(() => parseEnvConfig('HELUO_IAM_ISSUER_URL=value'), { code: 'CONFIG_INVALID', message: /\.env line 1: a key is the path of its value in the release configuration, as plugin\.iam\.clientId/u });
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
  assert.equal(LIVE_WORKFLOW.includes('plugin.iam.secrets.clientSecret:'), false);
});

test('a plugin\'s section of the document is handed on as it was written, without the secrets the package delivers by a reference', () => {
  // The administrator wrote the office network under `office` and its fields by their names; the
  // plugin's configuration uses the same names, so the section is its namespace as it is. The
  // record is only the way the three sources meet: nothing in it decides the shape.
  const values = releaseConfigFromJsonText(JSON.stringify(documentOf(XIAOYUAN_LISTED)));
  const section = releaseSectionOf(values, 'xiaoyuan');
  const { dev, office, ...named } = section;
  assert.deepEqual([Object.keys(section), named], [['dev', 'office', 'botName'], { botName: XIAOYUAN['plugin.xiaoyuan.botName'] }]);
  for (const group of ['dev', 'office']) {
    assert.deepEqual(Object.keys(section[group]), ['apiBaseUrl', 'brokerUrl', 'pulsarNamespace']);
    for (const field of ['apiBaseUrl', 'brokerUrl', 'pulsarNamespace']) {
      assert.equal(section[group][field], XIAOYUAN[`plugin.xiaoyuan.${group}.${field}`], `${group}.${field}`);
    }
  }
  // A token is not in it: it travels in the secrets manifest, by its reference.
  for (const key of DELIVERED_SECRET_KEYS.filter(path => path.startsWith('plugin.xiaoyuan.'))) {
    assert.equal(JSON.stringify(section).includes(values[key]), false, key);
    assert.equal(releaseSectionOf({ [key]: values[key] }, 'xiaoyuan'), undefined, `${key} alone makes no section`);
  }
  // A value is written trimmed, as the readers read it; a blank key is not set; a key of another
  // namespace is not part of the section.
  assert.deepEqual(releaseSectionOf({ 'plugin.xiaoyuan.botName': '  企业助手  ', 'plugin.xiaoyuan.dev.pulsarNamespace': '   ', 'plugin.iam.authMode': 'public' }, 'xiaoyuan'), { botName: '企业助手' });
  assert.equal(releaseSectionOf({ 'plugin.iam.authMode': 'public', 'common.build.publicLicense': 'MIT' }, 'xiaoyuan'), undefined);
  assert.equal(releaseSectionOf({}, 'xiaoyuan'), undefined);
  // Any namespace of the declaration reads the same way; one it does not know has no section.
  assert.deepEqual(releaseSectionOf({ 'common.build.publicLicense': ' MIT ' }, 'build'), { publicLicense: 'MIT' });
  assert.deepEqual(releaseSectionOf({ 'common.networkZones.office': 'http://devopsbg.corp.example' }, 'network'), { office: 'http://devopsbg.corp.example' });
  assert.equal(releaseSectionOf({ 'common.build.publicLicense': 'MIT' }, 'nope'), undefined);
  assert.equal(releaseSectionOf({ 'plugin.xiaoyuan.botName': '企业助手' }, 'nope'), undefined, 'a namespace the declaration does not know never has a section');
});

test('the document has two parts, common and plugin, a section per namespace under its part and a string per key at the path of the field it fills; a blank value is not set', () => {
  // Written by hand, the way an administrator reads it off the report: the plugins under `plugin`,
  // each with a section and a group where it groups its fields; the build, the shell and the network
  // entries under `common`. The parts are written the other way round on purpose: the order is the
  // declaration's, not the document's.
  const source = {
    plugin: {
      iam: {
        authMode: 'confidential', clientId: 'client-5b2e-8d7f', clientSecretRef: 'desktop-ref-4d7a', secrets: { clientSecret: 'synthetic-client-secret-9e2f-7b4c' },
        managedModels: { baseURL: 'https://gw-3e9b.corp.example/v1' }, issuer: '   ',
      },
      xiaoyuan: { botName: '企业助手', dev: { apiBaseUrl: 'https://bind-dev.corp.example', secrets: { pulsarToken: 'synthetic-dev-credential' } }, office: { apiBaseUrl: 'https://bind-oa-3f51.corp.example' } },
    },
    common: {
      desktop: { feedUrl: 'https://update-5e2b.corp.example/feed/', iamDisplayName: '集团统一认证' },
      networkZones: { dev: 'http://devops-4c8e.corp.example', office: 'http://devopsbg-4c8e.corp.example' },
      build: { publicLicense: 'Apache-2.0' },
    },
  };
  const values = releaseConfigFromJsonText(JSON.stringify(source));
  // `$schema` points an editor at the document's shape. Nothing is read from it, and the record never carries it.
  assert.deepEqual(releaseConfigFromJsonText(JSON.stringify({ $schema: './release-config.schema.json', ...source })), values);
  assert.equal(Object.hasOwn(values, '$schema'), false);
  assert.equal(
    refusalOf({ ...documentOf(), $schema: 7 }).message,
    '$schema must be a string: the address of the JSON Schema an editor completes and checks the document with',
  );
  // The record of keys the readers know, and no key whose value is blank: the readers never see one.
  assert.deepEqual(values, {
    'plugin.iam.authMode': 'confidential', 'plugin.iam.clientSecretRef': 'desktop-ref-4d7a', 'plugin.iam.secrets.clientSecret': 'synthetic-client-secret-9e2f-7b4c',
    'plugin.iam.clientId': 'client-5b2e-8d7f', 'plugin.iam.managedModels.baseURL': 'https://gw-3e9b.corp.example/v1',
    'plugin.xiaoyuan.dev.apiBaseUrl': 'https://bind-dev.corp.example', 'plugin.xiaoyuan.dev.secrets.pulsarToken': 'synthetic-dev-credential', 'plugin.xiaoyuan.botName': '企业助手',
    'plugin.xiaoyuan.office.apiBaseUrl': 'https://bind-oa-3f51.corp.example',
    'common.desktop.feedUrl': 'https://update-5e2b.corp.example/feed/', 'common.desktop.iamDisplayName': '集团统一认证',
    'common.networkZones.dev': 'http://devops-4c8e.corp.example', 'common.networkZones.office': 'http://devopsbg-4c8e.corp.example',
    'common.build.publicLicense': 'Apache-2.0',
  });
  // In declaration order, whatever order the document was written in.
  assert.deepEqual(Object.keys(values), RELEASE_DOCUMENT_KEYS.filter((key) => Object.hasOwn(values, key)));
  assert.equal(Object.hasOwn(values, 'plugin.iam.issuer'), false);
  assert.deepEqual(releaseConfigFromJsonText('{}'), {});
  assert.deepEqual(releaseConfigFromJsonText(JSON.stringify({ plugin: { iam: {}, xiaoyuan: { dev: {} } }, common: {} })), {});
  // A part with nothing set is not written at all.
  assert.deepEqual(releaseDocumentOf({ 'common.build.publicLicense': 'MIT' }), { common: { build: { publicLicense: 'MIT' } } });
  // Laid back out, the record is the document without its blank leaves: the staged file is
  // written this way, and the same record is always the same text.
  const { issuer, ...iam } = source.plugin.iam;
  assert.deepEqual(releaseDocumentOf(values), { common: source.common, plugin: { ...source.plugin, iam } });
  // Common comes first whatever order the document was written in.
  assert.deepEqual(Object.keys(releaseDocumentOf(values)), ['common', 'plugin']);
  assert.equal(releaseDocumentText(values), releaseDocumentText(values));
  // The skeleton is written from a record that holds blanks: one is kept, not dropped.
  assert.deepEqual(releaseDocumentOf({ 'plugin.iam.issuer': '' }), { plugin: { iam: { issuer: '' } } });
  // A key the document cannot carry is never written into one.
  assert.deepEqual(releaseDocumentOf({ 'plugin.gitee.host': 'git.corp.example', 'plugin.iam.secrets.clientSecretFile': '/run/secrets/x' }), {});
  // The extension list moved to the repository's build configuration: a document that still
  // carries it is refused by the path, told where the list is read now, and never with a value.
  for (const [path, expectedPath] of [
    ['common.build.desktopExtensions', 'common.build.desktopExtensions'],
    ['common.build.disabledExtensions', 'common.build.disabledExtensions'],
    ['common.build.extensionZones.forge-plugin-xiaoyuan', 'common.build.extensionZones'],
  ]) {
    const error = refusalOf(withLeaf(documentOf(), path, 'engineering-7c1d'));
    assert.equal(error.code, 'CONFIG_INVALID', error.message);
    assert.equal(error.message, `${expectedPath} cannot come from the release configuration: ${releaseEntryOf(path).reason}`);
    assert.doesNotMatch(error.message, /engineering-7c1d/u);
  }
  // The whole extensionZones group is refused, empty or with old role short names, and points to the build configuration.
  for (const value of [{}, { xiaoyuan: 'office' }]) {
    const error = refusalOf(withLeaf(documentOf(), 'common.build.extensionZones', value));
    assert.equal(error.code, 'CONFIG_INVALID', error.message);
    assert.match(error.message, /^common\.build\.extensionZones cannot come from the release configuration: .*deploy\/build\.json/u);
    assert.doesNotMatch(error.message, /office/u);
  }
});

test('a key the document cannot carry is refused by its path, and never with a value', () => {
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
  const leaf = (path, value) => withLeaf(documentOf(), path, value);
  // A part nobody declared: a key of the flat document, still written at the top, is one too.
  const unknown = { ...documentOf(), HELUO_IAM_TYPO: 'synthetic-typo-sentinel-51ab' };
  refused(unknown, 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: HELUO_IAM_TYPO/u);
  // The retired JSON shape of the Xiaoyuan configuration is a typo like any other.
  refused({ HELUO_XIAOYUAN_DEV_CONFIG: '{"pulsarToken": "synthetic-old-shape-77ce"}' }, 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: HELUO_XIAOYUAN_DEV_CONFIG/u);
  refused({ HELUO_RELEASE_CONFIG: '{}' }, 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: HELUO_RELEASE_CONFIG/u);
  // The flat document is refused as a whole: its keys are not sections, and nothing of it is read.
  refused(flatOf(), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.iam\.authMode/u);
  // A key nobody declared, under a section: named with its section and its group.
  refused(leaf('plugin.iam.discoveryUr', 'synthetic-typo-sentinel-30bc'), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.iam\.discoveryUr/u);
  refused(leaf('plugin.xiaoyuan.dev.apiBaseUrlTypo', 'https://xiaoyuan-1c4f.corp.example'), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.xiaoyuan\.dev\.apiBaseUrlTypo/u);
  // The office network is `office` in the document, as it is in the plugin's own configuration:
  // the name the plugin once used for that environment is not a place in the document.
  refused(leaf('plugin.xiaoyuan.oa.apiBaseUrl', 'https://xiaoyuan-2a7e.corp.example'), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.xiaoyuan\.oa \(refusing to guess where it belongs\)/u);
  refused(leaf('common.build.extensionZones.forge-plugin-tools', 'office'), 'CONFIG_INVALID', /common\.build\.extensionZones cannot come from the release configuration: .*deploy\/build\.json/u);
  // Declared, but read from somewhere else: the reason is the declaration's.
  refused(leaf('plugin.gitee.host', 'git-9d2b.corp.example'), 'CONFIG_INVALID', /plugin\.gitee\.host cannot come from the release configuration: .*历史组合包/u);
  refused(leaf('plugin.iam.secrets.clientSecretFile', '/run/secrets/synthetic-path-3f8a'), 'CONFIG_INVALID', /plugin\.iam\.secrets\.clientSecretFile cannot come from the release configuration/u);
  // A secret sits in the `secrets` group of its block: where it was written before that group
  // existed is a key nobody declared, and a name under `secrets` is declared like any other.
  const oldPlace = 'synthetic-old-place-sentinel-91de';
  refused(leaf('plugin.iam.clientSecret', oldPlace), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.iam\.clientSecret/u);
  refused(leaf('plugin.xiaoyuan.dev.pulsarToken', oldPlace), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.xiaoyuan\.dev\.pulsarToken/u);
  refused(leaf('plugin.iam.secrets.password', oldPlace), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.iam\.secrets\.password/u);
  refused(leaf('plugin.xiaoyuan.office.secrets.pulsarTokenTypo', oldPlace), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.xiaoyuan\.office\.secrets\.pulsarTokenTypo/u);
  refused(leaf('plugin.nacos.password', 'synthetic-nacos-sentinel-b6d1'), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.nacos/u);
  // Values are strings: a number, a boolean, a nested object and null are refused for the key.
  refused(leaf('plugin.iam.callbackPort', 17321), 'CONFIG_INVALID', /^plugin\.iam\.callbackPort must be a string$/u);
  refused(leaf('common.desktop.allowInsecureHttp', true), 'CONFIG_INVALID', /^common\.desktop\.allowInsecureHttp must be a string$/u);
  refused(leaf('common.desktop.feedUrl', null), 'CONFIG_INVALID', /^common\.desktop\.feedUrl must be a string$/u);
  refused(leaf('plugin.xiaoyuan.dev.apiBaseUrl', { url: 'https://xiaoyuan-1c4f.corp.example' }), 'CONFIG_INVALID', /plugin\.xiaoyuan\.dev\.apiBaseUrl must be a string/u);
  refused(leaf('plugin.iam.scopes', 'openid\nprofile-2b7e'), 'CONFIG_INVALID', /plugin\.iam\.scopes must be a single line/u);
  // A section and a group hold keys and nothing else.
  refused(withLeaf(documentOf(), 'plugin.xiaoyuan.dev', 'oops'), 'CONFIG_INVALID', /^plugin\.xiaoyuan\.dev must be a JSON object$/u);
  refused(withLeaf(documentOf(), 'plugin.xiaoyuan.office', 'oops'), 'CONFIG_INVALID', /^plugin\.xiaoyuan\.office must be a JSON object$/u);
  refused(withLeaf(documentOf(), 'plugin.iam.secrets', 'oops'), 'CONFIG_INVALID', /^plugin\.iam\.secrets must be a JSON object$/u);
  refused(withLeaf(documentOf(), 'plugin.xiaoyuan.dev.secrets', []), 'CONFIG_INVALID', /^plugin\.xiaoyuan\.dev\.secrets must be a JSON object$/u);
  refused(leaf('common.build.extensionZones', []), 'CONFIG_INVALID', /^common\.build\.extensionZones must be a JSON object$/u);
  for (const body of [[], 'confidential', null]) refused({ ...documentOf(), plugin: { ...documentOf().plugin, iam: body } }, 'CONFIG_INVALID', /^plugin\.iam must be a JSON object$/u);
  // A part holds sections and nothing else.
  for (const body of [[], 'confidential', null]) refused({ ...documentOf(), common: body }, 'CONFIG_INVALID', /^common must be a JSON object$/u);
  // A section under the wrong part, or at the top as the document was written before it had parts:
  // refused like a section nobody declared, and the refusal says where it sits.
  refused({ ...documentOf(), common: { ...documentOf().common, iam: { authMode: 'confidential' } } }, 'CONFIG_UNKNOWN_KEY', /common\.iam is not a section of common; it sits under plugin/u);
  refused({ ...documentOf(), iam: { authMode: 'confidential' } }, 'CONFIG_UNKNOWN_KEY', /: iam is not one of the two parts of the document, common and plugin; the section iam sits under plugin/u);
  refused({ plugin: { tools: { office: '' } } }, 'CONFIG_UNKNOWN_KEY', /plugin\.tools is not a section of plugin \(refusing to guess where it belongs\)/u);
  // The engineering suite has no switch of its own any more: the old one is a typo like any other,
  // so a suite nobody switched off cannot quietly leave the package.
  refused({ ...documentOf(), HELUO_WITH_ENGINEERING: 'true' }, 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: HELUO_WITH_ENGINEERING/u);
  // The document itself is an object of the two parts.
  for (const text of ['[]', 'null', '"text"', '17321']) refused(text, 'CONFIG_INVALID', /the release configuration must be a JSON object with two parts, common and plugin, each key at its path and a string for its value$/u);
});

test('a malformed document is reported by its position alone: the parser quotes the text around the fault', () => {
  const secret = 'synthetic-malformed-sentinel-e4a9';
  const trailing = refusalOf(`{"iam": {"clientSecret": "${secret}",}}`);
  assert.equal(trailing.code, 'CONFIG_INVALID');
  assert.match(trailing.message, /^the release configuration is not valid JSON \(line 1, column \d+\)$/u);
  assert.equal(trailing.message.includes(secret), false);
  // The unquoted value is the shape the parser answers with a snippet of the text.
  const unquoted = refusalOf(`{"iam": {"clientSecret": ${secret}}}`);
  assert.match(unquoted.message, /^the release configuration is not valid JSON(?: \(line \d+, column \d+\))?$/u);
  assert.equal(unquoted.message.includes(secret), false);
  assert.equal(unquoted.message.includes('synthetic'), false);
  const onLine = refusalOf('{\n  "iam": {\n    "authMode": "confidential",\n    "clientId": "client",\n    "x"\n  }\n}');
  assert.match(onLine.message, /not valid JSON \(line \d+, column \d+\)/u);
  // Nothing of the well-formed part shows either.
  assert.equal(onLine.message.includes('confidential'), false);
});


test('the desktop keys name the fields of the sections the shell reads', () => {
  const update = desktopUpdateOf({
    'common.desktop.feedUrl': 'http://update-5e2b.corp.example/feed/',
    'common.desktop.allowInsecureHttp': 'true',
    'common.desktop.channel': 'canary',
    'common.desktop.publicKey': UPDATE_KEY.oneLine,
  });
  const presentation = desktopPresentationOf({ 'common.desktop.iamDisplayName': '集团统一认证' });
  const trustedOpen = desktopTrustedOpenOf({
    'common.desktop.iam.sessionReuse': 'true',
    'common.desktop.iam.trustedOpenOrigins': '@heluo/forge-docs=https://docs.corp.example',
    'common.desktop.iam.trustedOpenCallbacks': '@heluo/forge-docs=http://127.0.0.1:53682/callback',
  });
  // The shell's own settings land in the desktop section of the same file, each in the field its
  // path names; a path with a dot names a field of one of the section's groups, as the build
  // writes them: the update feed, the presentation and the sign-in session's policy.
  const desktop = { ...update, ...presentation, iam: trustedOpen };
  for (const [field, path] of Object.entries(DESKTOP_PATHS)) {
    const carried = field.split('.').reduce((value, step) => value?.[step], desktop);
    assert.notEqual(carried, undefined, `${path} names a field no desktop section carries`);
  }
});

test('the trusted open lists are judged by the shell\'s reader, item by item, before a package carries them', () => {
  const { 'iam.sessionReuse': reuse, 'iam.trustedOpenOrigins': origins, 'iam.trustedOpenCallbacks': callbacks } = DESKTOP_PATHS;
  const refusal = (record) => {
    try {
      desktopTrustedOpenOf(record);
    } catch (error) {
      return error;
    }
    return null;
  };
  // Unset is off, with nothing registered; the switch alone is carried by itself.
  assert.equal(desktopTrustedOpenOf({}), null);
  assert.deepEqual(desktopTrustedOpenOf({ [reuse]: 'false' }), null);
  assert.deepEqual(desktopTrustedOpenOf({ [reuse]: 'true' }), { sessionReuse: true });
  // Both lists become the plugin's own entry, in the order written, several items per plugin allowed.
  assert.deepEqual(desktopTrustedOpenOf({
    [reuse]: 'true',
    [origins]: '@heluo/forge-docs=https://docs.corp.example, forge-partner=https://partner.corp.example, @heluo/forge-docs=http://docs-intranet.corp.example:8080',
    [callbacks]: '@heluo/forge-docs=http://127.0.0.1:53682/callback, @heluo/forge-docs=http://[::1]:53682/callback',
  }), {
    sessionReuse: true,
    trustedOpenOrigins: {
      '@heluo/forge-docs': ['https://docs.corp.example', 'http://docs-intranet.corp.example:8080'],
      'forge-partner': ['https://partner.corp.example'],
    },
    trustedOpenCallbacks: { '@heluo/forge-docs': ['http://127.0.0.1:53682/callback', 'http://[::1]:53682/callback'] },
  });
  // A registration the shell would leave unconfigured is refused by name, here and not on a terminal.
  const perPlugin = `${origins} and ${callbacks} must list, per plugin, exact http(s) origins and loopback callbacks with a fixed port and a path, each plugin with a callback named under the origins too`;
  const itemOf = (path) => `${path} must list <plugin>=<address> items, as ${path === origins ? '@heluo/forge-docs=https://docs.corp.example' : '@heluo/forge-docs=http://127.0.0.1:53682/callback'}`;
  const item = itemOf(origins);
  const registrations = [
    [item, { [origins]: 'https://docs.corp.example' }],
    [item, { [origins]: 'Docs=https://docs.corp.example' }],
    [itemOf(callbacks), { [callbacks]: '@heluo/forge-docs' }],
    [perPlugin, { [origins]: 'docs=https://docs.corp.example=https://other.corp.example' }],
    [perPlugin, { [origins]: '@heluo/forge-docs=https://*.corp.example' }],
    [perPlugin, { [origins]: '@heluo/forge-docs=https://docs.corp.example/path' }],
    [perPlugin, { [origins]: '@heluo/forge-docs=https://docs.corp.example, @heluo/forge-docs=https://docs.corp.example' }],
    [perPlugin, { [origins]: '@heluo/forge-docs=https://docs.corp.example', [callbacks]: 'forge-partner=http://127.0.0.1:53682/callback' }],
    [perPlugin, { [callbacks]: '@heluo/forge-docs=https://127.0.0.1:53682/callback' }],
    [perPlugin, { [callbacks]: '@heluo/forge-docs=http://localhost:53682/callback' }],
    [perPlugin, { [callbacks]: '@heluo/forge-docs=http://127.0.0.1:53682/callback?code=x' }],
  ];
  for (const [message, record] of registrations) {
    const error = refusal({ [reuse]: 'true', ...record });
    assert.ok(error instanceof Error, JSON.stringify(record));
    assert.equal(error.code, 'CONFIG_INVALID');
    assert.equal(error.message, message);
  }
  // A callback without its own origin is not a flow; lists beside a switch that is not on, and a
  // switch that is not true or false, are refused as well.
  assert.equal(refusal({ [origins]: '@heluo/forge-docs=https://docs.corp.example' })?.message, `${origins} and ${callbacks} need ${reuse}=true`);
  assert.equal(refusal({ [callbacks]: '@heluo/forge-docs=http://127.0.0.1:53682/callback' })?.message, `${origins} and ${callbacks} need ${reuse}=true`);
  assert.equal(refusal({ [reuse]: 'yes' })?.message, `${reuse} must be true or false`);
  assert.equal(refusal({ [reuse]: true })?.message, `${reuse} must be true or false`);
  assert.equal(refusal({ [reuse]: 1 })?.message, `${reuse} must be true or false`);
  // The switch value is trimmed before the literal check; blank remains unset.
  assert.deepEqual(desktopTrustedOpenOf({ [reuse]: ' true ' }), { sessionReuse: true });
  assert.deepEqual(desktopTrustedOpenOf({ [reuse]: '   ' }), null);
  // A plugin name that is an inherited object property is an ordinary key, not a crash.
  const named = desktopTrustedOpenOf({ [reuse]: 'true', [origins]: 'constructor=https://docs.corp.example' });
  assert.deepEqual(named, { sessionReuse: true, trustedOpenOrigins: { ['constructor']: ['https://docs.corp.example'] } });
  // The first equals sign separates the plugin from the address; an equals sign in a callback path is legal.
  const callbackWithEquals = 'http://127.0.0.1:53682/cb=1';
  assert.deepEqual(desktopTrustedOpenOf({
    [reuse]: 'true',
    [origins]: '@heluo/forge-docs=https://docs.corp.example',
    [callbacks]: `@heluo/forge-docs=${callbackWithEquals}`,
  }), {
    sessionReuse: true,
    trustedOpenOrigins: { '@heluo/forge-docs': ['https://docs.corp.example'] },
    trustedOpenCallbacks: { '@heluo/forge-docs': [callbackWithEquals] },
  });
  assert.equal(refusal({ [reuse]: 'true', [origins]: `${'a'.repeat(215)}=https://docs.corp.example` })?.message, item);
});

test('the update public key is written on one line and reaches the shell as the PEM it verifies with', () => {
  const payload = Buffer.from('latest.yml');
  const signature = sign(null, payload, UPDATE_KEY.privateKey);
  const ofFeed = (publicKey) => desktopUpdateOf({
    'common.desktop.feedUrl': 'https://update-5e2b.corp.example/feed/', 'common.desktop.publicKey': publicKey,
  });
  // Without its line breaks, with or without the BEGIN and END lines, or held in the environment as a PEM:
  // the shell always gets the key in its standard form, and it verifies with it.
  for (const form of [UPDATE_KEY.oneLine, UPDATE_KEY.body, UPDATE_KEY.pem]) {
    const { publicKey } = ofFeed(form);
    assert.equal(publicKey, UPDATE_KEY.pem);
    assert.equal(verify(null, payload, publicKey, signature), true);
  }
  // A PEM with its line breaks cannot be written in the document: a value there is one line. The same key
  // without them is what the document asks for, and it is refused nowhere else.
  const document = withLeaf(documentOf(), 'common.desktop.publicKey', UPDATE_KEY.pem);
  assert.equal(refusalOf(document).message, 'common.desktop.publicKey must be a single line');
  // What is not an Ed25519 public key is refused by name, before any terminal looks at it.
  assert.throws(() => ofFeed(UPDATE_KEY.body.slice(0, 40)), { code: 'CONFIG_INVALID', message: /^common\.desktop\.publicKey must be/u });
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
  assert.throws(() => ofFeed(rsa.export({ type: 'spki', format: 'pem' })),
    { code: 'CONFIG_INVALID', message: /^common\.desktop\.publicKey must be an Ed25519 public key$/u });
  // Unset, the key is simply not configured.
  assert.equal(Object.hasOwn(desktopUpdateOf({ 'common.desktop.feedUrl': 'https://update-5e2b.corp.example/feed/' }), 'publicKey'), false);
});


test('network zone declarations name the entries of the packaged rules', () => {
  // The list the build reads is the declaration, not a second hand-written one.
  assert.deepEqual(Object.values(NETWORK_ZONE_PATHS), DECLARED_RELEASE_KEYS.filter(({ namespace }) => namespace === 'network').map(({ path }) => path));
  const origins = { dev: 'http://devops-4c8e.corp.example', office: 'http://devopsbg.corp.example' };
  const record = Object.fromEntries(Object.entries(NETWORK_ZONE_PATHS).map(([zone, path]) => [path, origins[zone]]));
  const zones = networkZonesOf(record);
  assert.equal(Object.keys(zones).length, 2);
  // `networkZones.<id>` is where a value lands in the install section of the packaged file; that
  // landing is the one place a key's field is written in the declaration.
  for (const [zone, path] of Object.entries(NETWORK_ZONE_PATHS)) {
    assert.equal(zones[zone], record[path], `${path} does not reach networkZones.${zone}`);
    assert.equal(ENTERPRISE_CONFIG.network.keys[zone].field, `networkZones.${zone}`);
    assert.equal(releasePathOf('network', zone), path);
  }
});

test('which desktop extensions ship, and in which networks, is stated by the repository\'s build configuration, each by its plugin directory', () => {
  const list = 'common.build.desktopExtensions';
  const skills = desktopExtensionZonesPath('forge-plugin-skills-manager');
  const experts = desktopExtensionZonesPath('forge-plugin-experts');
  // What the reader returns: the registry entry of a listed extension, with the networks it is limited to.
  const entry = (directory, networkZones) => ({
    ...DESKTOP_EXTENSION_REGISTRY.find(({ directory: name }) => name === directory),
    ...(networkZones === undefined ? {} : { networkZones }),
  });
  // Nothing listed: the package carries no desktop extension, and the build's input is null.
  assert.equal(desktopExtensionsOf({}), null);
  assert.equal(desktopExtensionsOf({ [list]: '  ', [skills]: '' }), null);
  // An extension is named by its directory under packages/, in the order of the list; without a
  // zone key it runs in both networks. Its full package name is the same extension.
  assert.deepEqual(desktopExtensionsOf({ [list]: ' forge-plugin-experts , forge-plugin-skills-manager ' }), [entry('forge-plugin-experts'), entry('forge-plugin-skills-manager')]);
  assert.deepEqual(desktopExtensionsOf({ [list]: '@heluo/forge-plugin-experts, @heluo/forge-plugin-skills-manager' }), [entry('forge-plugin-experts'), entry('forge-plugin-skills-manager')]);
  // Zones are written in the network order, whichever way round they were listed.
  assert.deepEqual(desktopExtensionsOf({ [list]: 'forge-plugin-experts, forge-plugin-skills-manager', [skills]: 'office, dev', [experts]: 'office' }),
    [entry('forge-plugin-experts', ['office']), entry('forge-plugin-skills-manager', ['dev', 'office'])]);
  const refused = (source, expected) => assert.throws(() => desktopExtensionsOf(source), (caught) => caught.code === 'CONFIG_INVALID' && expected.test(caught.message));
  // A refusal names the file and the key's place in it, as the developer who edited the file wrote it.
  refused({ [list]: 'forge-plugin-skills-manager, tools' }, /^deploy\/build\.json: build\.desktopExtensions lists tools, which is not a desktop extension of this repository \(plugin directories: forge-engineering-bundle, forge-plugin-xiaoyuan, forge-plugin-skills-manager, forge-plugin-experts, forge-plugin-devops-workbench, forge-plugin-egm, forge-plugin-desktop-actions\)$/u);
  // The role is the short name of the package's manifest row and directory, not how the file names an extension.
  refused({ [list]: 'skills-manager' }, /lists skills-manager, which is not a desktop extension of this repository/u);
  refused({ [list]: 'forge-plugin-skills-manager,forge-plugin-skills-manager' }, /^deploy\/build\.json: build\.desktopExtensions lists forge-plugin-skills-manager twice$/u);
  refused({ [list]: 'forge-plugin-egm, @heluo/forge-plugin-egm' }, /^deploy\/build\.json: build\.desktopExtensions lists forge-plugin-egm twice$/u);
  // A zone key counts only for an extension the list names.
  const unlisted = /^deploy\/build\.json: build\.extensionZones\.forge-plugin-experts is set, but build\.desktopExtensions does not list forge-plugin-experts$/u;
  refused({ [list]: 'forge-plugin-skills-manager', [experts]: 'dev' }, unlisted);
  refused({ [experts]: 'dev' }, unlisted);
  refused({ [list]: 'forge-plugin-skills-manager', [skills]: 'dev, intranet' }, /^deploy\/build\.json: build\.extensionZones\.forge-plugin-skills-manager must list dev, office or both, at most once each$/u);
  refused({ [list]: 'forge-plugin-skills-manager', [skills]: 'dev,dev' }, /^deploy\/build\.json: build\.extensionZones\.forge-plugin-skills-manager must list dev, office or both, at most once each$/u);
  // A listed extension may be packaged and installed without being enabled: the disabled list
  // names it by directory or package name, only for entries the list names, once each.
  const disabled = 'common.build.disabledExtensions';
  const disabledEntry = (directory, networkZones) => ({ ...entry(directory, networkZones), disabled: true });
  assert.deepEqual(desktopExtensionsOf({ [list]: 'forge-plugin-experts, forge-plugin-skills-manager', [disabled]: 'forge-plugin-experts' }),
    [disabledEntry('forge-plugin-experts'), entry('forge-plugin-skills-manager')]);
  assert.deepEqual(desktopExtensionsOf({ [list]: '@heluo/forge-plugin-experts', [experts]: 'dev', [disabled]: '@heluo/forge-plugin-experts' }),
    [disabledEntry('forge-plugin-experts', ['dev'])]);
  refused({ [list]: 'forge-plugin-experts', [disabled]: 'tools' }, /^deploy\/build\.json: build\.disabledExtensions lists tools, which is not a desktop extension of this repository/u);
  refused({ [list]: 'forge-plugin-experts', [disabled]: 'forge-plugin-experts, @heluo/forge-plugin-experts' }, /^deploy\/build\.json: build\.disabledExtensions lists forge-plugin-experts twice$/u);
  refused({ [list]: 'forge-plugin-skills-manager', [disabled]: 'forge-plugin-experts' }, /^deploy\/build\.json: build\.disabledExtensions lists forge-plugin-experts, but deploy\/build\.json: build\.desktopExtensions does not list it$/u);
  refused({ [list]: 'forge-engineering-bundle, forge-plugin-xiaoyuan', [disabled]: 'forge-engineering-bundle' }, /^deploy\/build\.json: build\.disabledExtensions lists forge-engineering-bundle, which installs through its own assembly channel and cannot be disabled there$/u);
  refused({ [list]: 'forge-plugin-xiaoyuan', [disabled]: 'forge-plugin-xiaoyuan' }, /^deploy\/build\.json: build\.disabledExtensions lists forge-plugin-xiaoyuan, which installs through its own assembly channel/u);
  const disabledConfig = buildConfigFromJsonText(JSON.stringify({ build: { desktopExtensions: 'forge-plugin-experts', disabledExtensions: '@heluo/forge-plugin-experts' } }));
  assert.equal(disabledConfig[DISABLED_EXTENSIONS_PATH], '@heluo/forge-plugin-experts');
  assert.equal(desktopExtensionsOf(disabledConfig)[0].disabled, true);
  // The engineering suite, Xiaoyuan and the DOP workbench are extensions like the others. The suite and
  // the workbench are never limited to a network; Xiaoyuan can be, and then has a zone key of its own.
  assert.deepEqual(desktopExtensionsOf({ [list]: 'forge-engineering-bundle, forge-plugin-xiaoyuan, forge-plugin-devops-workbench' }),
    [entry('forge-engineering-bundle'), entry('forge-plugin-xiaoyuan'), entry('forge-plugin-devops-workbench')]);
  assert.equal(extensionZonesPath('forge-engineering-bundle') in ENTERPRISE_CONFIG.build.keys, false);
  assert.equal(extensionZonesPath('forge-plugin-devops-workbench') in ENTERPRISE_CONFIG.build.keys, false);
  assert.equal(extensionZonesPath('forge-plugin-xiaoyuan') in ENTERPRISE_CONFIG.build.keys, true);
  // The build configuration accepts a zone key by directory or full package name; both mean the same key.
  const configOf = (zones) => buildConfigFromJsonText(JSON.stringify({ build: { desktopExtensions: 'forge-plugin-xiaoyuan', extensionZones: zones } }));
  assert.deepEqual(configOf({ '@heluo/forge-plugin-xiaoyuan': 'office' }), configOf({ 'forge-plugin-xiaoyuan': 'office' }));
  assert.equal(configOf({ '@heluo/forge-plugin-xiaoyuan': 'office' })[desktopExtensionZonesPath('forge-plugin-xiaoyuan')], 'office');
  assert.throws(() => configOf({ 'forge-plugin-xiaoyuan': 'office', '@heluo/forge-plugin-xiaoyuan': 'dev' }),
    (error) => error.code === 'CONFIG_INVALID' && /^deploy\/build\.json: build\.extensionZones names forge-plugin-xiaoyuan twice: as forge-plugin-xiaoyuan and @heluo\/forge-plugin-xiaoyuan$/u.test(error.message));
  assert.throws(() => configOf({ xiaoyuan: 'office' }),
    (error) => error.code === 'CONFIG_UNKNOWN_KEY' && /plugin directories that can be limited to networks: forge-plugin-xiaoyuan, forge-plugin-skills-manager, forge-plugin-experts/u.test(error.message));
  // Exported scoping helpers tolerate a malformed secret or an unknown path instead of throwing.
  assert.equal(extensionDelivers([{ role: 'xiaoyuan', networkZones: ['office'] }], 'xiaoyuan', undefined), true);
  assert.deepEqual(scopedToExtensions({ 'unknown.path': 'kept' }).record, { 'unknown.path': 'kept' });
});

test('the Xiaoyuan namespace is nine scalar keys: seven land in the unified file, the two tokens are delivered by a reference of their own', () => {
  const xiaoyuan = ENTERPRISE_CONFIG.xiaoyuan;
  assert.equal(xiaoyuan.owner, '@heluo/forge-plugin-xiaoyuan');
  assert.deepEqual(Object.keys(xiaoyuan.keys), [
    'dev.apiBaseUrl', 'dev.brokerUrl', 'dev.pulsarNamespace', 'dev.secrets.pulsarToken',
    'office.apiBaseUrl', 'office.brokerUrl', 'office.pulsarNamespace', 'office.secrets.pulsarToken',
    'botName',
  ]);
  // Every key comes from the document: the employee package is built once, with the plugin.
  for (const [key, entry] of Object.entries(xiaoyuan.keys)) {
    assert.equal(entry.legacy, undefined, key);
    assert.equal(entry.required, false, key);
    assert.equal(entry.ci ?? true, true, key);
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(releasePathOf('xiaoyuan', key)), true, key);
    assert.equal(entry.sensitivity, key.endsWith('.pulsarToken') ? 'secret' : 'private', key);
  }
  // The two connections and the bot name: the fields of the namespace the base publishes, named
  // as the plugin's own configuration names them, the office network `office`. Which connection
  // is in use is not a key: the plugin takes it from the network zone.
  assert.deepEqual(XIAOYUAN_CONFIG_KEYS.map((path) => path.slice('plugin.xiaoyuan.'.length)), [
    'dev.apiBaseUrl', 'dev.brokerUrl', 'dev.pulsarNamespace', 'office.apiBaseUrl', 'office.brokerUrl', 'office.pulsarNamespace', 'botName',
  ]);
  // A key's path in the section is its field: the section is passed on as it is written, so the
  // two cannot disagree. Both networks travel in one package, and the plugin picks its
  // environment at run time. A token sits in the `secrets` group of its own network: the block
  // it belongs to is that network's connection, and nowhere else is it written.
  const channelSecrets = DELIVERED_SECRET_KEYS.filter(path => path.startsWith('plugin.xiaoyuan.'));
  assert.deepEqual(DELIVERED_SECRET_KEYS.slice(2), [
    'plugin.skills-manager.dev.secrets.username',
    'plugin.skills-manager.dev.secrets.password',
    'plugin.skills-manager.office.secrets.username',
    'plugin.skills-manager.office.secrets.password',
    'plugin.telemetry.secrets.username',
    'plugin.telemetry.secrets.password',
  ]);
  assert.deepEqual([...XIAOYUAN_CONFIG_KEYS, ...channelSecrets].sort(), Object.values(XIAOYUAN_PATHS).sort());
  // The tokens are the secrets the employee build delivers by a reference of its own. The
  // declaration writes neither a field nor a reference for them: both follow from the place under
  // `secrets`, and are what the secrets manifest has always listed them under.
  assert.deepEqual(channelSecrets, ['plugin.xiaoyuan.dev.secrets.pulsarToken', 'plugin.xiaoyuan.office.secrets.pulsarToken']);
  const delivered = channelSecrets.map((path) => releaseEntryOf(path));
  assert.deepEqual(channelSecrets.map((path) => xiaoyuan.keys[path.slice('plugin.xiaoyuan.'.length)].ref), [undefined, undefined]);
  assert.deepEqual(delivered.map(({ field }) => field), ['dev.pulsarToken', 'office.pulsarToken']);
  assert.deepEqual(delivered.map(({ ref }) => ref), ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token']);
  assert.deepEqual(delivered.map(({ ref }) => ref), Object.values(ENVIRONMENT_TOKEN_REFS));
  // What the build hands the secrets manifest: a key that is set, with its value as written. A blank
  // key is not set; a Xiaoyuan plugin the list names is then refused by the employee build, key by key.
  assert.deepEqual(deliveredSecretsOf({
    'plugin.xiaoyuan.dev.secrets.pulsarToken': 'synthetic-dev-token',
    'plugin.xiaoyuan.office.secrets.pulsarToken': '   ',
    'plugin.iam.secrets.clientSecret': 'synthetic-client-secret',
    'plugin.xiaoyuan.botName': 'corp-helper',
  }), [{ plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', field: 'dev.pulsarToken', value: 'synthetic-dev-token' }]);
  assert.deepEqual(deliveredSecretsOf({}), []);
});


test('no run-time source reads the release configuration document from the environment', () => {
  // The document is read by the build tools alone: a terminal receives configuration and
  // credential references, never the document. This is a static scan, so it proves only the read
  // forms a regular expression can see; `check:repo` runs the same one over the tracked files.
  const offenders = runtimeSources().filter((file) => RELEASE_CONFIG_READ.test(readFileSync(file, 'utf8')));
  assert.deepEqual(offenders, []);
  // The scanner sees the read forms it claims to.
  for (const source of [
    'process.env.HELUO_RELEASE_CONFIG', "process.env['HELUO_RELEASE_CONFIG']", 'process.env["HELUO_RELEASE_CONFIG"]',
    'os.Getenv("HELUO_RELEASE_CONFIG")', "os.LookupEnv('HELUO_RELEASE_CONFIG')",
  ]) {
    assert.equal(RELEASE_CONFIG_READ.test(source), true, source);
  }
  // A look-alike name, a run-time variable and the spelling of a per-key Secret of the retired
  // model are other variables: none of them is the document.
  for (const source of [
    'process.env.HELUO_RELEASE_CONFIG_PATH', 'process.env.HELUO_IAM_CLIENT_ID', 'process.env.HELUO_FORGE_STORE_DIRECTORY', 'process.env.XIAOYUAN_PULSAR_TOKEN',
  ]) {
    assert.equal(RELEASE_CONFIG_READ.test(source), false, source);
  }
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
  // An administrator works from this list: every section with what owns it, every key at its path,
  // its description, and whether the document carries it. The key of the environment and of the
  // local drill's file is named last, for the one who runs a drill.
  assert.match(report.stdout, /The only entry is the HELUO_RELEASE_CONFIG Secret of the release-bundle environment/u);
  // The two parts come first, common before plugin, and each section sits under its part.
  assert.match(report.stdout, /^common — /mu);
  assert.match(report.stdout, /^plugin — /mu);
  assert.ok(report.stdout.indexOf('\ncommon — ') < report.stdout.indexOf('\nplugin — '), 'common is listed before plugin');
  assert.match(report.stdout, /^  plugin\.iam — @heluo\/forge-core-iam$/mu);
  assert.match(report.stdout, /^  plugin\.xiaoyuan — @heluo\/forge-plugin-xiaoyuan$/mu);
  assert.match(report.stdout, /^  common\.desktop — @heluo\/forge-desktop$/mu);
  assert.match(report.stdout, /^  common\.networkZones — /mu);
  assert.match(report.stdout, /^  common\.build — /mu);
  for (const entry of [...DECLARED_RELEASE_KEYS, ...Object.entries(LEGACY_RELEASE_KEYS).map(([path, value]) => ({ path, ...value }))]) {
    assert.equal(report.stdout.includes(`    ${entry.path} `), true, `${entry.path} is listed at its path`);
    assert.ok(report.stdout.includes(entry.description), `${entry.path} does not show its description`);
  }
  // A key the document cannot carry says so, so that nobody puts it in the document. The
  // extension list is one: it is read from the repository's build configuration.
  assert.match(report.stdout, /plugin\.iam\.secrets\.clientSecretFile\s+secret\s+path\s+optional\s+not in document: /u);
  assert.match(report.stdout, /common\.build\.desktopExtensions\s+public\s+list\s+optional\s+not in document: 哪些扩展随包与各自适用的网络由仓库的构建配置文件 deploy\/build\.json 给出/u);
  assert.match(report.stdout, /common\.build\.disabledExtensions\s+public\s+list\s+optional\s+not in document: /u);
  assert.match(report.stdout, /common\.build\.extensionZones\.forge-plugin-experts\s+public\s+list\s+optional\s+not in document: /u);
  assert.match(report.stdout, /Which extensions the package carries is not a key of the document: it is the repository's build configuration, deploy\/build\.json/u);
  // A secret is listed where it is written, in the `secrets` group of its block.
  assert.match(report.stdout, /plugin\.xiaoyuan\.dev\.secrets\.pulsarToken\s+secret\s+text\s+optional\s+document/u);
  assert.match(report.stdout, /plugin\.iam\.secrets\.clientSecret\s+secret\s+text\s+optional\s+document/u);
  // Where the shape of the document is written out is said once, with the command that prints it.
  assert.match(report.stdout, new RegExp(`The shape of the document with every description is ${SCHEMA_PATH.replaceAll('.', '\\.')}, printed by: node scripts/env-contract\\.mjs schema`, 'u'));
  assert.match(report.stdout, /Write "\$schema" at the top of the document, pointing at a copy of that file/u);
  // The template includes plugin.skills-manager keys under plugin.
  assert.match(report.stdout, /plugin\.skills-manager\.dev\.secrets\.password\s+secret\s+text\s+optional\s+document/u);
  // The plugins the extension list may name, each by its directory, with the package it is and where
  // its zones are written. The role is not shown: the file does not name an extension by it.
  for (const { role, package: packageName, directory, zoneKey } of DESKTOP_EXTENSION_REGISTRY) {
    assert.match(report.stdout, new RegExp(`\\n  ${directory}\\s+${packageName.replaceAll('.', '\\.')}\\s+${zoneKey ? `zones: build\\.extensionZones\\.${directory}` : 'runs in both networks'}`, 'u'));
    if (role !== directory) assert.equal(new RegExp(`\\n  ${role}\\s`, 'u').test(report.stdout), false, `${role} is not a name the list takes`);
  }
  assert.match(report.stdout, /desktop extension registry — the plugins build\.desktopExtensions of deploy\/build\.json may list, by their directory under packages\//u);
  // The skeleton is the document with every key it may carry, in its two parts, and the three
  // that are required are marked.
  const skeleton = JSON.parse(run('template').stdout);
  assert.deepEqual(Object.keys(skeleton), ['common', 'plugin']);
  assert.deepEqual(Object.keys(skeleton.common), ['desktop', 'networkZones', 'pluginMarket', 'build']);
  assert.deepEqual(Object.keys(skeleton.plugin), ['iam', 'xiaoyuan', 'skills-manager', 'telemetry']);
  assert.equal(leavesOf(skeleton).length, RELEASE_DOCUMENT_KEYS.length);
  // The order is the document's: common before plugin, and under a part the declaration's order.
  const documentOrder = RELEASE_DOCUMENT_PARTS.flatMap((part) => RELEASE_DOCUMENT_SECTIONS.filter((section) => section.under === part)
    .flatMap(({ leaves }) => leaves.filter(({ ci }) => ci).map(({ path }) => path)));
  assert.deepEqual([...documentOrder].sort(), [...RELEASE_DOCUMENT_KEYS].sort());
  assert.deepEqual(leavesOf(skeleton).map(([path]) => path), documentOrder);
  // In every block the `secrets` group is written last, whatever order its key was declared in: a
  // network's token after that network's connection, and before the next network's.
  assert.deepEqual(documentOrder.filter((path) => path.startsWith('plugin.xiaoyuan.dev.')), [
    'plugin.xiaoyuan.dev.apiBaseUrl', 'plugin.xiaoyuan.dev.brokerUrl', 'plugin.xiaoyuan.dev.pulsarNamespace', 'plugin.xiaoyuan.dev.secrets.pulsarToken',
  ]);
  assert.deepEqual(documentOrder.filter((path) => path.startsWith('common.pluginMarket.')), ['common.pluginMarket.dev.indexes', 'common.pluginMarket.office.indexes']);
  assert.equal(documentOrder.at(-1), 'plugin.telemetry.secrets.password');
  assert.equal(documentOrder.filter((path) => path.startsWith('plugin.iam.')).at(-1), 'plugin.iam.secrets.clientSecret');
  assert.deepEqual(leavesOf(skeleton).filter(([, value]) => value !== ''), [
    ['common.build.publicLicense', '<required>'], ['plugin.iam.authMode', '<required>'], ['plugin.iam.clientId', '<required>'],
  ]);
  assert.deepEqual(Object.keys(skeleton.plugin.xiaoyuan), ['dev', 'office', 'botName']);
  // The office network's keys sit under that name, the one the plugin's configuration uses too. A
  // token is in the `secrets` group of its own network, the last key of the block: it is not the
  // plugin's configuration, and it reads as what belongs to that network.
  assert.deepEqual(Object.keys(skeleton.plugin.xiaoyuan.dev), ['apiBaseUrl', 'brokerUrl', 'pulsarNamespace', 'secrets']);
  assert.deepEqual(Object.keys(skeleton.plugin.xiaoyuan.office), ['apiBaseUrl', 'brokerUrl', 'pulsarNamespace', 'secrets']);
  assert.deepEqual([skeleton.plugin.xiaoyuan.dev.secrets, skeleton.plugin.xiaoyuan.office.secrets], [{ pulsarToken: '' }, { pulsarToken: '' }]);
  // The client secret belongs to the IAM section as a whole: its group is the section's last key,
  // though the key is declared fourth, and holds the one key the document may carry.
  const iamGroups = [...new Set(RELEASE_DOCUMENT_KEYS.filter((key) => releaseEntryOf(key).namespace === 'iam' && releaseEntryOf(key).sensitivity !== 'secret')
    .map((key) => key.split('.')[2]))];
  assert.deepEqual(Object.keys(skeleton.plugin.iam), [...iamGroups, 'secrets']);
  assert.deepEqual(skeleton.plugin.iam.secrets, { clientSecret: '' });
  assert.equal(skeleton.plugin.iam.clientSecret, undefined);
  // The extension list is not in the skeleton: it is the repository's, in its build configuration.
  assert.deepEqual(skeleton.common.build, { publicLicense: '<required>', companionNpmRegistry: '' });
  assert.deepEqual(leavesOf(skeleton.common.build).map(([path]) => path), ['publicLicense', 'companionNpmRegistry']);
  assert.deepEqual(skeleton.common.networkZones, { dev: '', office: '' });
  assert.equal(skeleton.plugin.iam.managedModels.baseURL, '');
  assert.deepEqual(JSON.parse(run('template', '--required').stdout), {
    common: { build: { publicLicense: '<required>' } }, plugin: { iam: { authMode: '<required>', clientId: '<required>' } },
  });
  assert.deepEqual(template({ required: true }), run('template', '--required').stdout);
  // The whole skeleton is the record of every key, blank, with the three required ones marked.
  const marked = Object.fromEntries(RELEASE_DOCUMENT_KEYS.map((key) => [key, REQUIRED_PATHS.includes(key) ? '<required>' : '']));
  assert.equal(template(), releaseDocumentText(marked));
});

test('the command judges a document with the build\'s own rules and prints no value', (t) => {
  const run = (...args) => spawnSync(process.execPath, [COMMAND, ...args], { cwd: REPO, encoding: 'utf8' });
  const root = mkdtempSync(join(tmpdir(), 'forge-env-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const document = join(root, 'release-config.json');
  const write = (source) => writeFileSync(document, JSON.stringify(source, null, 2), { mode: 0o600 });
  // Which extensions the package carries is judged from the repository's build configuration. A
  // rehearsal names one with `--build-config`, as every run here does, so that the checkout's own
  // list decides nothing in this test; the workflow reads the checkout's.
  const NONE = buildConfigArgs(root);
  const list = (names, zones = {}) => buildConfigArgs(root, { 'common.build.desktopExtensions': names, ...zones });
  // A build configuration written as it is, with whatever a hand may put in it.
  const rawText = (text) => {
    const file = join(root, 'raw-build.json');
    writeFileSync(file, text);
    return ['--build-config', file];
  };
  const raw = (build) => rawText(`${JSON.stringify({ build }, null, 2)}\n`);
  // A document the build accepts, with the skills manager listed, by its directory or by its
  // full package name.
  write(documentOf());
  for (const listed of [list('forge-plugin-skills-manager'), list('@heluo/forge-plugin-skills-manager')]) {
    const accepted = run('validate', document, ...listed);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.match(accepted.stdout, /^release configuration: \d+ of \d+ keys set, none refused\n$/u);
  }
  // The option may follow the file, come before it or use `=`, and a value that is itself a flag is refused.
  const badConfig = buildConfigArgs(root, { 'common.build.desktopExtensions': 'tools' })[1];
  for (const args of [
    ['validate', document, `--build-config=${badConfig}`],
    ['validate', '--build-config', badConfig, document],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /CONFIG_INVALID: deploy\/build\.json: build\.desktopExtensions lists tools/u);
  }
  for (const args of [
    ['validate', document, '--build-config', '--json'],
    ['validate', document, '--unknown'],
    ['validate', document, '--output', 'staged.json'],
    ['validate', '--build-config', badConfig, document, 'extra'],
    ['report', 'unexpected'],
    ['schema', '--json'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /BAD_ARGUMENT:/u);
  }
  const refused = (source, expected, buildConfig = NONE) => {
    write(source);
    const result = run('validate', document, ...buildConfig);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, expected);
    // Every value of the document is absent from what was printed, and so is its text as a whole.
    // A name of the extension list comes from the registry and is printed like a key's: the refusal
    // of a listed extension with keys missing names it.
    for (const [, value] of leavesOf(source)) {
      if (typeof value === 'string' && value.trim().length >= 8 && !DIRECTORY_OR_PACKAGE.has(value.trim())) {
        assert.equal((result.stdout + result.stderr).includes(value.trim()), false, `a value of ${value.length} characters was printed`);
      }
    }
  };
  // The document's own refusals.
  refused(withLeaf(documentOf(), 'plugin.iam.discoveryUr', 'synthetic-typo-sentinel-30bc'), /CONFIG_UNKNOWN_KEY: unknown configuration key in the release configuration: plugin\.iam\.discoveryUr/u);
  refused(withLeaf(documentOf(), 'plugin.nacos.password', 'synthetic-nacos-sentinel-88ad'), /CONFIG_UNKNOWN_KEY: unknown configuration key in the release configuration: plugin\.nacos/u);
  // The build's: a required key the document leaves out, and a value its validator refuses. They
  // name the path the administrator wrote, not the key the build reads.
  refused(withLeaf(documentOf(), 'common.build.publicLicense', ''), /CONFIG_INVALID: common\.build\.publicLicense is not set; the build needs an explicit license decision/u);
  // The engineering suite's old switch is gone: a document that still carries it is refused by name,
  // so a suite nobody switched off cannot quietly leave the package.
  refused({ ...documentOf(), HELUO_WITH_ENGINEERING: 'true' }, /CONFIG_UNKNOWN_KEY: unknown configuration key in the release configuration: HELUO_WITH_ENGINEERING/u);
  refused(withLeaf(documentOf(), 'common.build.companionNpmRegistry', 'registry-4d1e.corp.example'),
    /CONFIG_INVALID: common\.build\.companionNpmRegistry must be an http\(s\) URL/u, list('forge-engineering-bundle'));
  // The list moved to the repository: a document that still carries it is refused by the path and told where it is read now.
  refused(withLeaf(documentOf(), 'common.build.desktopExtensions', 'engineering'), /CONFIG_INVALID: common\.build\.desktopExtensions cannot come from the release configuration: .*deploy\/build\.json/u);
  refused(withLeaf(documentOf(), 'common.build.disabledExtensions', 'forge-plugin-experts'), /CONFIG_INVALID: common\.build\.disabledExtensions cannot come from the release configuration: .*deploy\/build\.json/u);
  refused(withLeaf(documentOf(), 'common.build.extensionZones.forge-plugin-experts', 'office'), /CONFIG_INVALID: common\.build\.extensionZones cannot come from the release configuration: .*deploy\/build\.json/u);
  // A bad list is refused where it is written, naming the file and the key's place in it, and nothing of the document.
  refused(documentOf(), /CONFIG_INVALID: deploy\/build\.json: build\.desktopExtensions lists tools, which is not a desktop extension of this repository/u, list('tools'));
  // A role is not a name the list takes: the file names an extension by its plugin directory.
  refused(documentOf(), /CONFIG_INVALID: deploy\/build\.json: build\.desktopExtensions lists skills-manager, which is not a desktop extension of this repository/u, list('skills-manager'));
  refused(documentOf(), /CONFIG_INVALID: deploy\/build\.json: build\.disabledExtensions lists forge-plugin-experts, but deploy\/build\.json: build\.desktopExtensions does not list it/u,
    buildConfigArgs(root, { 'common.build.desktopExtensions': 'forge-plugin-skills-manager', 'common.build.disabledExtensions': 'forge-plugin-experts' }));
  refused(documentOf(), /CONFIG_INVALID: deploy\/build\.json: build\.extensionZones\.forge-plugin-experts is set, but build\.desktopExtensions does not list forge-plugin-experts/u, list('forge-plugin-skills-manager', { 'common.build.extensionZones.forge-plugin-experts': 'office' }));
  refused(documentOf(), /CONFIG_INVALID: deploy\/build\.json: build\.extensionZones\.forge-plugin-experts is set, but build\.desktopExtensions does not list forge-plugin-experts/u, buildConfigArgs(root, { 'common.build.extensionZones.forge-plugin-experts': 'office' }));
  refused(documentOf(), /CONFIG_UNKNOWN_KEY: unknown configuration key in deploy\/build\.json: build\.extensionZones\.forge-engineering-bundle \(refusing to guess where it belongs; plugin directories that can be limited to networks: forge-plugin-xiaoyuan, forge-plugin-skills-manager, forge-plugin-experts\)/u, raw({ desktopExtensions: 'forge-engineering-bundle', extensionZones: { 'forge-engineering-bundle': 'dev' } }));
  refused(documentOf(), /CONFIG_UNKNOWN_KEY: unknown configuration key in deploy\/build\.json: build\.extensionZones\.xiaoyuan \(refusing to guess where it belongs; plugin directories that can be limited to networks: /u, raw({ desktopExtensions: 'forge-plugin-xiaoyuan', extensionZones: { xiaoyuan: 'office' } }));
  // Both the directory and the full package name address the same extension; naming both is one key twice.
  refused(documentOf(), /CONFIG_INVALID: deploy\/build\.json: build\.extensionZones names forge-plugin-xiaoyuan twice/u, raw({ desktopExtensions: 'forge-plugin-xiaoyuan', extensionZones: { 'forge-plugin-xiaoyuan': 'office', '@heluo/forge-plugin-xiaoyuan': 'dev' } }));
  // The file has one section, `build`, and each of its keys is a string.
  refused(documentOf(), /CONFIG_UNKNOWN_KEY: unknown configuration key in deploy\/build\.json: common is not the section build/u, rawText('{"common":{"build":{"desktopExtensions":"engineering"}}}'));
  refused(documentOf(), /CONFIG_INVALID: build\.desktopExtensions must be a string/u, raw({ desktopExtensions: ['forge-engineering-bundle'] }));
  refused(documentOf(), /CONFIG_INVALID: build must be a JSON object/u, raw('engineering'));
  refused(documentOf(), /CONFIG_INVALID: deploy\/build\.json is not valid JSON/u, rawText('{"build":'));
  // A listed extension is held to its keys, naming the file that lists it and the paths the document leaves out.
  refused(documentOf(), /CONFIG_INVALID: deploy\/build\.json: build\.desktopExtensions lists forge-plugin-xiaoyuan, so its nine keys are required; not set: plugin\.xiaoyuan\.dev\.apiBaseUrl, plugin\.xiaoyuan\.dev\.brokerUrl, plugin\.xiaoyuan\.dev\.pulsarNamespace, plugin\.xiaoyuan\.dev\.secrets\.pulsarToken, plugin\.xiaoyuan\.office\.apiBaseUrl, plugin\.xiaoyuan\.office\.brokerUrl, plugin\.xiaoyuan\.office\.pulsarNamespace, plugin\.xiaoyuan\.office\.secrets\.pulsarToken, plugin\.xiaoyuan\.botName\n$/u, list('forge-plugin-xiaoyuan'));
  refused(documentOf(), /DESKTOP_CONFIG_INVALID: deploy\/build\.json: build\.extensionZones\.forge-plugin-experts limits forge-plugin-experts to networks, but the configuration gives no network zone entries/u, list('forge-plugin-experts', { 'common.build.extensionZones.forge-plugin-experts': 'dev' }));
  // What the list leaves out is not an error: the values of an extension this tag does not ship
  // stay in the document and are not delivered, whichever of its keys are written.
  for (const values of [{ 'plugin.xiaoyuan.botName': 'corp-helper' }, XIAOYUAN, { 'common.build.companionNpmRegistry': 'registry-4d1e.corp.example' }]) {
    write(documentOf(values));
    const leftOut = run('validate', document, ...NONE);
    assert.equal(leftOut.status, 0, `${leftOut.stderr}`);
  }
  refused(documentOf({ 'common.desktop.feedUrl': 'ftp://update-7c2a.corp.example/feed' }), /CONFIG_INVALID: common\.desktop\.feedUrl must use https/u);
  // The update public key is written on one line and judged as a key; the refusal names the path and keeps the value out.
  const feed = withLeaf(documentOf(), 'common.desktop.feedUrl', 'https://update-7c2a.corp.example/feed');
  write(withLeaf(feed, 'common.desktop.publicKey', UPDATE_KEY.body));
  const keyed = run('validate', document, ...NONE);
  assert.equal(keyed.status, 0, keyed.stderr);
  refused(withLeaf(feed, 'common.desktop.publicKey', 'c3ludGhldGljLW5vdC1hLWtleQ'), /CONFIG_INVALID: common\.desktop\.publicKey must be/u);
  // A value the plugin's own validator refuses is named the same way.
  refused(withLeaf(documentOf(), 'plugin.iam.callbackPort', 'abc'), /CONFIG_INVALID: configuration is invalid:\n- plugin\.iam\.callbackPort must be a non-negative integer/u);
  // A document that is not JSON is reported by its position.
  writeFileSync(document, '{"iam": {"clientSecret": "synthetic-unquoted-sentinel-9f3c",}\n');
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
    [['write'], /^usage: node scripts\/env-contract\.mjs report \[--json\] \| template \[--required\] \| schema \| validate <file> \[--build-config <file>\] \| stage --output <file> \[--build-config <file>\]/u],
    // The command that printed the type declaration is gone with it.
    [['types'], /^usage: node scripts\/env-contract\.mjs report \[--json\] \| template \[--required\] \| schema \| validate <file> \[--build-config <file>\] \| stage --output <file> \[--build-config <file>\]/u],
    [['check-sync'], /^usage: node scripts\/env-contract\.mjs report/u],
    [['check-template'], /^usage: node scripts\/env-contract\.mjs report/u],
    // A build configuration a rehearsal names must be a file there is to read.
    [['validate', document, '--build-config'], /BAD_ARGUMENT: --build-config needs the path of a build configuration file/u],
    [['validate', document, '--build-config', join(root, 'absent-build.json')], /CONFIG_UNREADABLE: cannot read the build configuration file/u],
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
  const source = documentOf();
  const run = (document, extra = {}, buildConfig = LIST) => spawnSync(process.execPath, [COMMAND, 'stage', '--output', output, ...buildConfigArgs(root, buildConfig)], {
    cwd: REPO, encoding: 'utf8', env: { ...process.env, [RELEASE_CONFIG_SECRET]: document, ...extra },
  });
  // Which extensions the package carries is the repository's, in its build configuration; the
  // document below carries none of it.
  const LIST = { 'common.build.desktopExtensions': 'forge-engineering-bundle, forge-plugin-skills-manager' };
  // Without the Secret nothing is staged, and the message names the Secret.
  const absent = run('');
  assert.equal(absent.status, 1);
  assert.match(absent.stderr, /CONFIG_UNREADABLE: HELUO_RELEASE_CONFIG is not set: save the release configuration document as this Secret of the release-bundle environment/u);
  assert.equal(existsSync(output), false);
  // A flag next to --output is refused before staging, so it cannot become a file name.
  const adjacent = spawnSync(process.execPath, [COMMAND, 'stage', '--output', '--build-config', join(root, 'custom.json')], {
    cwd: root, encoding: 'utf8', env: { ...process.env, [RELEASE_CONFIG_SECRET]: JSON.stringify(source) },
  });
  assert.equal(adjacent.status, 1);
  assert.match(adjacent.stderr, /BAD_ARGUMENT: --output needs the path of a staged file/u);
  assert.equal(existsSync(join(root, '--build-config')), false);
  // The build configuration option also accepts `=`.
  const inlineStaged = spawnSync(process.execPath, [COMMAND, 'stage', '--output', join(root, 'staged', 'inline.json'), `--build-config=${buildConfigArgs(root)[1]}`], {
    cwd: REPO, encoding: 'utf8', env: { ...process.env, [RELEASE_CONFIG_SECRET]: JSON.stringify(source) },
  });
  assert.equal(inlineStaged.status, 0, inlineStaged.stderr);
  // A document the build would refuse is not staged either: one that still carries the list, and
  // one judged against a list that is not well formed.
  for (const [document, values, expected] of [
    [JSON.stringify(withLeaf(source, 'common.build.desktopExtensions', 'tools')), LIST, /CONFIG_INVALID: common\.build\.desktopExtensions cannot come from the release configuration/u],
    [JSON.stringify(source), { 'common.build.desktopExtensions': 'tools' }, /CONFIG_INVALID: deploy\/build\.json: build\.desktopExtensions lists tools/u],
  ]) {
    const refused = run(document, {}, values);
    assert.equal(refused.status, 1, refused.stdout);
    assert.match(refused.stderr, expected);
    assert.equal(existsSync(output), false);
  }
  // A malformed one is refused without a word of its content, before any value is printed.
  const malformed = run('{"iam": {"clientSecret": "synthetic-stage-sentinel-62d4",}');
  assert.equal(malformed.status, 1);
  assert.equal((malformed.stdout + malformed.stderr).includes('synthetic-stage'), false);
  assert.equal(malformed.stdout, '');

  // The administrator's copy may carry `$schema` for the editor; the staged file is the document without it.
  const staged = run(JSON.stringify({ $schema: './release-config.schema.json', ...source }), { GITHUB_STEP_SUMMARY: summary });
  assert.equal(staged.status, 0, staged.stderr);
  const printed = staged.stdout.split('\n').filter((line) => line !== '');
  // The only lines are the masks and the count: no value is echoed as text.
  assert.match(printed.at(-1), /^staged \d+ of \d+ release configuration keys$/u);
  // The runner masks the Secret as one whole string, so every sensitive value is registered as a
  // mask of its own by sensitivity: secrets regardless of length, private values at or above the
  // length threshold, and public values never.
  const masks = printed.slice(0, -1);
  for (const [path, value] of leavesOf(source)) {
    const sensitivity = releaseEntryOf(path).sensitivity;
    const expected = sensitivity === 'secret' || (sensitivity === 'private' && value.length >= 8);
    assert.equal(masks.includes(`::add-mask::${value}`), expected, path);
  }
  assert.equal(masks.includes(`::add-mask::${source.common.build.publicLicense}`), false, 'public values are never masked');
  assert.equal(masks.some((line) => /^(?!::add-mask::)/u.test(line)), false);
  // A short secret (< 8 characters) is still masked so it cannot leak in job logs.
  const shortOutput = join(root, 'staged', 'short-secret.json');
  const shortSecret = 'sec-5';
  const shortStaged = spawnSync(process.execPath, [COMMAND, 'stage', '--output', shortOutput, ...buildConfigArgs(root)], {
    cwd: REPO, encoding: 'utf8',
    env: { ...process.env, [RELEASE_CONFIG_SECRET]: JSON.stringify(withLeaf(source, 'plugin.iam.secrets.clientSecret', shortSecret)) },
  });
  assert.equal(shortStaged.status, 0, shortStaged.stderr);
  assert.equal(shortStaged.stdout.split('\n').includes(`::add-mask::${shortSecret}`), true);
  // The build gets the document in the shape it reads it, in its two parts, in a file only its
  // owner may read: the sections the document gave, and under them only the keys that are set.
  assert.equal(statSync(output).mode & 0o077, 0);
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), source);
  assert.deepEqual(Object.keys(source), ['common', 'plugin']);
  assert.deepEqual(Object.keys(source.common), ['build']);
  assert.deepEqual(Object.keys(source.plugin), ['iam']);
  // The job summary names the keys the document gave, at their paths, and none of their values.
  const text = readFileSync(summary, 'utf8');
  assert.match(text, /^## Release configuration\n/u);
  assert.match(text, /^\| plugin\.iam \| plugin\.iam\.authMode, /mu);
  for (const [path] of leavesOf(source)) assert.equal(text.includes(path), true, path);
  assert.equal(text.includes('plugin.iam.issuer'), true, 'a key the document left out is listed as not set');
  for (const [, value] of leavesOf(source).filter(([, value]) => value.trim().length >= 8)) {
    assert.equal(text.includes(value.trim()), false, `the summary shows a value of ${value.length} characters`);
  }
  assert.equal(text.includes('HELUO_'), false, 'the summary speaks of paths, not of the keys of the environment');
  // The summary says what the package carries, from the build configuration, and nothing about
  // keys left out when the document holds none.
  assert.match(text, /\nExtensions the package carries \(deploy\/build\.json\): forge-engineering-bundle, forge-plugin-skills-manager\./u);
  assert.equal(text.includes('Not delivered'), false);
  // A staged file is never replaced under a running build.
  const again = run(JSON.stringify(source));
  assert.equal(again.status, 1);
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), source);
  // A registered extension whose values are in the document and which the list leaves out is to
  // be seen: the document is staged, and the summary names the keys not delivered, by path only.
  const leftSummary = join(root, 'left-summary.md');
  const noticed = spawnSync(process.execPath, [COMMAND, 'stage', '--output', join(root, 'staged', 'noticed.json'), ...buildConfigArgs(root)], {
    cwd: REPO, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: leftSummary, [RELEASE_CONFIG_SECRET]: JSON.stringify(documentOf(XIAOYUAN)) },
  });
  assert.equal(noticed.status, 0, noticed.stderr);
  const noticedText = readFileSync(leftSummary, 'utf8');
  assert.match(noticedText, /\nExtensions the package carries \(deploy\/build\.json\): none, the enterprise base alone\./u);
  assert.match(noticedText, new RegExp(`\\nNot delivered, their extension not listed or limited to other networks: ${Object.keys(XIAOYUAN).join(', ')}\\.\\n`, 'u'));
  for (const value of Object.values(XIAOYUAN)) assert.equal(noticedText.includes(value), false, 'the summary names the keys left out, never a value');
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
  const printed = run('schema');
  assert.equal(printed.status, 0, printed.stderr);
  assert.equal(printed.stdout, readFileSync(join(REPO, SCHEMA_PATH), 'utf8'));
  const usage = run('check-template');
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /^usage: node scripts\/env-contract\.mjs report \[--json\] \| template \[--required\] \| schema \| validate <file> \[--build-config <file>\] \| stage --output <file> \[--build-config <file>\]/u);
});


test('the contract report lists every section, key and path, and no value', () => {
  const reported = contract();
  assert.equal(reported.schema, 'heluo-release-config-contract/5');
  assert.equal(reported.secret, 'HELUO_RELEASE_CONFIG');
  // Where the extension list is read, beside the Secret that carries every other value.
  assert.equal(reported.buildConfig, 'deploy/build.json');
  assert.deepEqual(reported.declared.map(({ path }) => path), DECLARED_RELEASE_KEYS.map(({ path }) => path));
  assert.deepEqual(reported.legacy.map(({ path }) => path), Object.keys(LEGACY_RELEASE_KEYS));
  assert.deepEqual(reported.document, [...RELEASE_DOCUMENT_KEYS]);
  assert.deepEqual(reported.parts, ['common', 'plugin']);
  assert.deepEqual(reported.desktopExtensions, DESKTOP_EXTENSION_REGISTRY);
  // Every section with what owns it, and every key the document carries listed in its section.
  assert.deepEqual(reported.sections.map(({ under, name, namespace, owner }) => [under, name, namespace, owner]), [
    ['plugin', 'iam', 'iam', '@heluo/forge-core-iam'], ['plugin', 'gitee', 'gitee', '@heluo/forge-plugin-gitee'], ['plugin', 'xiaoyuan', 'xiaoyuan', '@heluo/forge-plugin-xiaoyuan'],
    ['plugin', 'skills-manager', 'skillsManager', '@heluo/forge-plugin-skills-manager'],
    ['plugin', 'telemetry', 'telemetry', '@heluo/forge-enterprise-bundle'],
    ['common', 'desktop', 'desktop', '@heluo/forge-desktop'], ['common', 'networkZones', 'network', null], ['common', 'pluginMarket', 'pluginMarket', '@heluo/forge-enterprise-bundle'], ['common', 'build', 'build', null],
  ]);
  assert.deepEqual(reported.sections.flatMap(({ leaves }) => leaves.filter(({ ci }) => ci).map(({ path }) => path)).sort(), [...RELEASE_DOCUMENT_KEYS].sort());
  for (const { leaves } of reported.sections) {
    for (const { path, ci, reason } of leaves) {
      assert.equal(ci, RELEASE_DOCUMENT_KEYS.includes(path), path);
      assert.equal(typeof reason, ci ? 'undefined' : 'string', `${path} says why the document cannot carry it`);
    }
  }
  const text = JSON.stringify(reported);
  for (const { path } of reported.declared) assert.equal(text.includes(path), true);
  // Names, paths, kinds and routing only: no value, and no spelling of an environment variable.
  assert.doesNotMatch(text, /corp\.example|synthetic-|password=|secret=|HEL[A-Z]_[A-Z0-9_]+/u);
});

/**
 * A schema as the test reads it: every object of it, closed or not, with its path from the
 * document's root, and every property that is a leaf, with its path, the property and the path of
 * the object it sits in. A definition is walked where it is referenced, under that path.
 */
function walkSchema(definition) {
  const objects = [];
  const leaves = [];
  const visit = (node, path) => {
    if (node.$ref !== undefined) return visit(definition.$defs[node.$ref.slice('#/$defs/'.length)], path);
    objects.push([path, node]);
    for (const [name, property] of Object.entries(node.properties ?? {})) {
      const at = path === '' ? name : `${path}.${name}`;
      if (property.type === 'object' || property.$ref !== undefined) visit(property, at);
      else leaves.push([at, property, path]);
    }
  };
  visit(definition, '');
  return { objects, leaves };
}

/**
 * What an editor marks in a document, judged by the keywords the generated schema uses: `type`,
 * `properties`, `required`, `additionalProperties`, `minLength`, `pattern` and a `$ref` to a
 * definition of the same schema.
 */
function markedBy(definition, document) {
  const problems = [];
  const visit = (node, value, at) => {
    if (node.$ref !== undefined) return visit(definition.$defs[node.$ref.slice('#/$defs/'.length)], value, at);
    if (node.type === 'object') {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return problems.push(`${at}: must be an object`);
      for (const name of node.required ?? []) if (!Object.hasOwn(value, name)) problems.push(`${at}: ${name} is required`);
      for (const [name, property] of Object.entries(value)) {
        const stated = node.properties?.[name];
        if (stated === undefined) problems.push(`${at}: ${name} is not a key of the document`);
        else visit(stated, property, `${at}/${name}`);
      }
    } else if (node.type === 'string') {
      if (typeof value !== 'string') problems.push(`${at}: must be a string`);
      else if (node.minLength !== undefined && value.length < node.minLength) problems.push(`${at}: must not be empty`);
      else if (node.pattern !== undefined && !new RegExp(node.pattern, 'u').test(value)) problems.push(`${at}: must not be blank`);
    }
  };
  visit(definition, document, '');
  return problems;
}

test('the shape of the document is one JSON Schema, generated from the declaration and checked in as generated', () => {
  const generated = schema();
  const text = `${JSON.stringify(generated, null, 2)}\n`;
  const run = (...args) => spawnSync(process.execPath, [COMMAND, ...args], { cwd: REPO, encoding: 'utf8' });
  // The checked-in file is what the command prints: a declaration changed without the command run
  // again is caught here, and not by an administrator whose editor completes from a stale shape.
  const checkedIn = readFileSync(join(REPO, SCHEMA_PATH), 'utf8');
  assert.equal(checkedIn, text, `${SCHEMA_PATH} is not what \`node scripts/env-contract.mjs schema > ${SCHEMA_PATH}\` prints`);
  const printed = run('schema');
  assert.equal(printed.status, 0, printed.stderr);
  assert.equal(printed.stdout, text);
  assert.deepEqual(schema(), generated, 'the same declaration is always the same schema');
  // The type declaration is gone with the command that printed it: what is checked is a JSON file, and an editor checks it with a schema.
  assert.equal(existsSync(join(REPO, 'docs/contracts/release-config.d.ts')), false);
  // The dialect is the current JSON Schema. At the top sit the two parts and the editor's own pointer, and nothing else.
  assert.equal(generated.$schema, SCHEMA_DIALECT);
  assert.equal(generated.type, 'object');
  assert.deepEqual(Object.keys(generated.properties), ['$schema', 'common', 'plugin']);
  assert.equal(generated.additionalProperties, false);
  assert.deepEqual(Object.keys(generated.$defs).slice(0, 2), ['common', 'plugin']);
  const { objects, leaves } = walkSchema(generated);
  // Every key the document may carry is a string property at its path with the description the
  // report prints, which is all the guidance there is; nothing else is in the shape, so what the
  // document cannot carry is not.
  assert.deepEqual(leaves.map(([path]) => path).sort(), ['$schema', ...RELEASE_DOCUMENT_KEYS].sort());
  for (const [path, property] of leaves) {
    assert.equal(property.type, 'string', path);
    if (path !== '$schema') {
      assert.equal(property.description, releaseEntryOf(path).description, path);
      if (releaseEntryOf(path).required) {
        assert.equal(property.minLength, 1, path);
        assert.equal(property.pattern, '\\S', path);
      } else {
        assert.equal(property.minLength, undefined, path);
        assert.equal(property.pattern, undefined, path);
      }
    }
  }
  // Every object is closed: a key nobody declared is marked wherever it is written. Every
  // required leaf requires every ancestor object up to the document root, and no optional key or
  // section without required keys is in `required`.
  const requiredPaths = new Set(leaves.filter(([leafPath]) => leafPath !== '$schema' && releaseEntryOf(leafPath).required).map(([leafPath]) => leafPath));
  const hasRequired = (prefix) => [...requiredPaths].some((leafPath) => leafPath === prefix || leafPath.startsWith(`${prefix}.`));
  for (const [path, node] of objects) {
    assert.equal(node.additionalProperties, false, path);
    const mandatory = Object.keys(node.properties ?? {})
      .filter((name) => hasRequired(path === '' ? name : `${path}.${name}`));
    assert.deepEqual(node.required ?? [], mandatory, path);
  }
  assert.deepEqual(generated.required, ['common', 'plugin']);
  assert.deepEqual(generated.$defs.common.required, ['build']);
  assert.deepEqual(generated.$defs.plugin.required, ['iam']);
  // The tree is the skeleton's: in every block the `secrets` group is written last, and each group
  // of secrets says how what is written in it reaches the credential store.
  const order = leaves.map(([path]) => path);
  assert.deepEqual(order.filter((path) => path.startsWith('plugin.xiaoyuan.dev.')), [
    'plugin.xiaoyuan.dev.apiBaseUrl', 'plugin.xiaoyuan.dev.brokerUrl', 'plugin.xiaoyuan.dev.pulsarNamespace', 'plugin.xiaoyuan.dev.secrets.pulsarToken',
  ]);
  assert.equal(order.filter((path) => path.startsWith('plugin.iam.')).at(-1), 'plugin.iam.secrets.clientSecret');
  const secretGroups = objects.filter(([path]) => path.endsWith('.secrets'));
  assert.deepEqual(secretGroups.map(([path]) => path), [
    'plugin.iam.secrets',
    'plugin.xiaoyuan.dev.secrets',
    'plugin.xiaoyuan.office.secrets',
    'plugin.skills-manager.dev.secrets',
    'plugin.skills-manager.office.secrets',
    'plugin.telemetry.secrets',
  ]);
  for (const [, group] of secretGroups) assert.match(group.description, /^这个分组的密钥：不进包内配置文件，随员工包以加密文件交付，安装时.*写入凭据库$/u);
  assert.match(objects.find(([path]) => path === 'plugin.iam.secrets')[1].description, /安装时按 plugin\.iam\.clientSecretRef 给出的引用名写入凭据库/u);
  assert.match(objects.find(([path]) => path === 'plugin.xiaoyuan.dev.secrets')[1].description, /安装时按引用 xiaoyuan_dev_pulsar_token 写入凭据库/u);
  assert.match(objects.find(([path]) => path === 'plugin.xiaoyuan.office.secrets')[1].description, /安装时按引用 xiaoyuan_office_pulsar_token 写入凭据库/u);
  assert.match(objects.find(([path]) => path === 'plugin.skills-manager.dev.secrets')[1].description, /skills_manager_dev_username.*skills_manager_dev_password/u);
  assert.match(objects.find(([path]) => path === 'plugin.skills-manager.office.secrets')[1].description, /skills_manager_office_username.*skills_manager_office_password/u);
  // A section says what it is where it is defined, then what owns it; a namespace that says nothing
  // is titled by its owner alone, and one that owns nothing by no line.
  for (const { name, description, owner, leaves: sectionLeaves } of RELEASE_DOCUMENT_SECTIONS.filter((section) => section.leaves.some(({ ci }) => ci))) {
    assert.equal(generated.$defs[name].description, `${description}${owner === null ? '' : `（${owner}）`}`);
    assert.equal(sectionLeaves.some(({ ci }) => ci), true);
  }
  const untitled = schema({ sections: RELEASE_DOCUMENT_SECTIONS.map((section) => ({ ...section, description: undefined })) });
  const bare = RELEASE_DOCUMENT_SECTIONS.find((section) => section.namespace === 'desktop').owner;
  assert.equal(untitled.$defs.desktop.description, bare);
  assert.equal(Object.hasOwn(untitled.$defs.networkZones, 'description'), false);
  // What an editor does with it, judged by the keywords the schema uses. The skeleton is in shape,
  // the editor's pointer with it; a typo, a key the document cannot carry, a value that is not a
  // string and a required key left out are each marked, by where they are written.
  const skeleton = JSON.parse(template());
  assert.deepEqual(markedBy(generated, { $schema: './release-config.schema.json', ...skeleton }), []);
  assert.deepEqual(markedBy(generated, withLeaf(skeleton, 'plugin.iam.discoveryUr', 'x')), ['/plugin/iam: discoveryUr is not a key of the document']);
  assert.deepEqual(markedBy(generated, withLeaf(skeleton, 'plugin.iam.callbackPort', 17321)), ['/plugin/iam/callbackPort: must be a string']);
  assert.deepEqual(markedBy(generated, withLeaf(skeleton, 'plugin.gitee.host', 'git-9d2b.corp.example')), ['/plugin: gitee is not a key of the document']);
  assert.deepEqual(markedBy(generated, withLeaf(skeleton, 'plugin.xiaoyuan.dev.pulsarToken', 'x')), ['/plugin/xiaoyuan/dev: pulsarToken is not a key of the document']);
  // The extension list is not a key of the document: an editor marks it wherever it is written,
  // as it marks the list's zone keys and a list written as anything but a string.
  assert.deepEqual(markedBy(generated, withLeaf(skeleton, 'common.build.desktopExtensions', 'xiaoyuan')), ['/common/build: desktopExtensions is not a key of the document']);
  assert.deepEqual(markedBy(generated, withLeaf(skeleton, 'common.build.extensionZones.forge-plugin-experts', 'dev')), ['/common/build: extensionZones is not a key of the document']);
  assert.deepEqual(markedBy(generated, withLeaf(skeleton, 'common.build.extensionZones.engineering', 'dev')), ['/common/build: extensionZones is not a key of the document']);
  assert.deepEqual(markedBy(generated, { ...skeleton, HELUO_IAM_AUTH_MODE: 'confidential' }), [': HELUO_IAM_AUTH_MODE is not a key of the document']);
  const withoutMode = { ...skeleton, plugin: { ...skeleton.plugin, iam: { ...skeleton.plugin.iam } } };
  delete withoutMode.plugin.iam.authMode;
  assert.deepEqual(markedBy(generated, withoutMode), ['/plugin/iam: authMode is required']);
  assert.deepEqual(markedBy(generated, []), [': must be an object']);
  assert.deepEqual(markedBy(generated, { ...skeleton, common: { ...skeleton.common, build: { ...skeleton.common.build, publicLicense: ['Apache-2.0'] } } }),
    ['/common/build/publicLicense: must be a string']);
  // An empty document, missing required sections and empty/blank required values are all marked.
  assert.deepEqual(markedBy(generated, {}), [': common is required', ': plugin is required']);
  assert.deepEqual(markedBy(generated, { common: {} }), [': plugin is required', '/common: build is required']);
  assert.deepEqual(markedBy(generated, { common: { desktop: {} }, plugin: { xiaoyuan: {} } }), [
    '/common: build is required', '/plugin: iam is required',
  ]);
  assert.deepEqual(markedBy(generated, { common: { build: { publicLicense: '' } }, plugin: { iam: { authMode: '', clientId: '' } } }), [
    '/common/build/publicLicense: must not be empty', '/plugin/iam/authMode: must not be empty', '/plugin/iam/clientId: must not be empty',
  ]);
  assert.deepEqual(markedBy(generated, { common: { build: { publicLicense: '   ' } }, plugin: { iam: { authMode: '  ', clientId: '\t' } } }), [
    '/common/build/publicLicense: must not be blank', '/plugin/iam/authMode: must not be blank', '/plugin/iam/clientId: must not be blank',
  ]);
  // What the schema leaves to `validate`: a value, and a rule that depends on another key. The
  // skeleton lists nothing, so it leaves Xiaoyuan's keys blank; whether they are complete is the
  // build's own rule, judged against the list of the build configuration (the test of `validate` above).
  assert.deepEqual(markedBy(generated, withLeaf(skeleton, 'plugin.xiaoyuan.botName', '企业助手')), []);
  assert.equal(markedBy(generated, withLeaf(skeleton, 'plugin.iam.authMode', 'neither')).length, 0);
});
