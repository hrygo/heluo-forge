/**
 * Release configuration contract (CORP-DSH-ENG-005): one declaration is the source of every key
 * name, and the one Secret that carries the values is a document with one section per plugin.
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
  RELEASE_DOCUMENT_PARTS,
  RELEASE_DOCUMENT_SECTIONS,
  XIAOYUAN_CONFIG_KEYS,
  credentialRefOf,
  declarationProblems,
  deliveredSecretsFromEnv,
  desktopExtensionsConfigFromEnv,
  desktopPresentationConfigFromEnv,
  desktopUpdateConfigFromEnv,
  fieldProblems,
  nameReleaseDocumentPaths,
  networkZonesConfigFromEnv,
  releaseConfigFromJsonText,
  releaseDocumentOf,
  releaseDocumentPathOf,
  releaseDocumentText,
  releaseSectionOf,
  runtimeReadsOfReleaseKeys,
  unknownReleaseEnvKeys,
} from '../scripts/lib/release-config.mjs';
import { NACOS_ENV_MAP } from '../scripts/lib/nacos-release.mjs';
import { GITEE_VALIDATOR_MODULES, IAM_VALIDATOR_MODULES, RELEASE_SUPPORT_FILES, parseEnvConfig } from '../scripts/lib/private-bundle.mjs';
import { TYPES_PATH, contract, template, types } from '../scripts/env-contract.mjs';
import { ENVIRONMENT_TOKEN_REFS } from '../packages/forge-plugin-xiaoyuan/src/config.mjs';
import { VALUES, XIAOYUAN, XIAOYUAN_LISTED } from './support/employee-package-fixture.mjs';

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
const ROLES = new Set(DESKTOP_EXTENSION_REGISTRY.map(({ role }) => role));
const NACOS_KEYS = Object.keys(NACOS_ENV_MAP);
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

/** The fixture's values as every source carries them, without the Nacos keys a document cannot carry. */
const flatOf = (extra = {}) => ({ ...Object.fromEntries(Object.entries(VALUES).filter(([key]) => !NACOS_KEYS.includes(key))), HELUO_PUBLIC_LICENSE: 'UNLICENSED', ...extra });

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

/** The real declaration with the build namespace's registry or keys replaced. */
function declarationWithBuild(patch) {
  return { ...ENTERPRISE_CONFIG, build: { ...ENTERPRISE_CONFIG.build, ...patch } };
}

test('the declaration passes its own check, and the check refuses each malformation', () => {
  assert.deepEqual(declarationProblems(), []);
  assert.deepEqual(fieldProblems(), []);
  const rejected = (config, expected) => assert.match(declarationProblems(config).join('\n'), expected);
  // A value that is not a secret fills a field of its owner's configuration and lands in no
  // credential reference. Written under `secrets`, it would be lifted out of the section as a
  // secret and never reach the plugin.
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { field: undefined, path: 'issuer' }), /HELUO_IAM_ISSUER: a key that is not a secret names the field it fills/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { path: 'secrets.issuer' }), /HELUO_IAM_ISSUER: only a secret sits under secrets/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { refField: 'issuerRef' }), /HELUO_IAM_ISSUER: only a secret lands in a credential reference/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { ref: 'iam-issuer' }), /HELUO_IAM_ISSUER: only a secret lands in a credential reference/u);
  // A secret fills no field and writes no reference: both follow from where it sits. It sits in the
  // `secrets` group of the block it belongs to — nowhere else, under `secrets` exactly once and
  // with a name after it — or the token would be lifted out of the section at one place and
  // written to the credential store under another.
  const token = 'HELUO_XIAOYUAN_DEV_PULSAR_TOKEN';
  rejected(declarationWith('xiaoyuan', token, { path: 'dev.pulsarToken' }), new RegExp(`${token}: a secret sits under secrets in the block it belongs to`, 'u'));
  rejected(declarationWith('iam', 'HELUO_IAM_CLIENT_SECRET', { path: 'clientSecret' }), /HELUO_IAM_CLIENT_SECRET: a secret sits under secrets in the block it belongs to/u);
  rejected(declarationWith('xiaoyuan', token, { path: 'dev.secrets' }), new RegExp(`${token}: a secret sits under secrets in the block it belongs to`, 'u'));
  rejected(declarationWith('xiaoyuan', token, { path: 'dev.secrets.secrets.pulsarToken' }), new RegExp(`${token}: a secret sits under secrets in the block it belongs to`, 'u'));
  rejected(declarationWith('xiaoyuan', token, { field: 'dev.pulsarToken' }), new RegExp(`${token}: a secret fills no field`, 'u'));
  rejected(declarationWith('xiaoyuan', token, { ref: 'dev_token' }), new RegExp(`${token}: a secret's reference follows from its place under secrets`, 'u'));
  // Two secrets whose places differ only by `secrets` are delivered under one reference: one in
  // the section's own group and one in a network's is fine, two that read the same are not.
  assert.deepEqual(declarationProblems(declarationWith('xiaoyuan', 'HELUO_XIAOYUAN_OFFICE_PULSAR_TOKEN', { path: 'secrets.office.pulsarToken' })), []);
  rejected(declarationWith('xiaoyuan', 'HELUO_XIAOYUAN_OFFICE_PULSAR_TOKEN', { path: 'secrets.dev.pulsarToken' }),
    /xiaoyuan\.HELUO_XIAOYUAN_OFFICE_PULSAR_TOKEN: two secrets are delivered under xiaoyuan_dev_pulsar_token, the other is HELUO_XIAOYUAN_DEV_PULSAR_TOKEN/u);
  // A secret that belongs to the plugin as a whole sits in the `secrets` of its section; the
  // reference still follows from its name.
  assert.deepEqual(declarationProblems(declarationWith('xiaoyuan', token, { path: 'secrets.devToken' })), []);
  // The build's own inputs have no configuration field: one would land nowhere.
  rejected(declarationWith('build', 'HELUO_COMPANION_NPM_REGISTRY', { field: 'registry' }), /build.HELUO_COMPANION_NPM_REGISTRY: the build's own inputs have no field/u);
  // A secret without a validator would be written without being checked, and one whose reference a
  // field of its owner's configuration names must say which field.
  rejected(declarationWith('iam', 'HELUO_IAM_CLIENT_SECRET', { validate: undefined }), /HELUO_IAM_CLIENT_SECRET: a secret validates its value/u);
  rejected(declarationWith('iam', 'HELUO_IAM_CLIENT_SECRET', { refField: '' }), /HELUO_IAM_CLIENT_SECRET: refField names the field that holds the credential reference/u);
  // What a section is, shown above it in the type declaration, is a line of text or nothing.
  rejected({ ...ENTERPRISE_CONFIG, iam: { ...ENTERPRISE_CONFIG.iam, description: '  ' } }, /namespace iam: the description of its section is a line of text/u);
  rejected({ ...ENTERPRISE_CONFIG, iam: { ...ENTERPRISE_CONFIG.iam, description: ['身份'] } }, /namespace iam: the description of its section is a line of text/u);
  assert.deepEqual(declarationProblems({ ...ENTERPRISE_CONFIG, iam: { ...ENTERPRISE_CONFIG.iam, description: undefined } }), []);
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
  // The document is grouped: a key the document carries has a place in its namespace's section,
  // its own path or else the field it fills, and no two keys share one place.
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { field: undefined }), /HELUO_IAM_ISSUER: a key the document carries names its path or its field/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { path: 'issuer..extra' }), /HELUO_IAM_ISSUER: the document path is dot-separated names/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { path: '.issuer' }), /HELUO_IAM_ISSUER: the document path is dot-separated names/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { path: 'authMode' }), /iam\.HELUO_IAM_ISSUER: two keys sit at iam\.authMode, the other is HELUO_IAM_AUTH_MODE/u);
  rejected(declarationWith('xiaoyuan', 'HELUO_XIAOYUAN_BOT_NAME', { field: 'dev' }), /xiaoyuan: xiaoyuan\.dev is a value and a group of values at once/u);
  // A section is named once: two namespaces under one name would read as one plugin.
  rejected({ ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, section: 'iam' } }, /namespace desktop: the section iam is already the section of iam/u);
  rejected({ ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, section: 'Network Zones' } }, /namespace desktop: the section name is lower case, with a dash between words/u);
  // A section may take the name of a role, dash included.
  assert.deepEqual(declarationProblems({ ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, section: 'skills-manager' } }), []);
  // A namespace says which part of the document holds its section, and names one of the two.
  rejected({ ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, under: undefined } }, /namespace desktop: say whether its section sits under common or plugin/u);
  rejected({ ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, under: 'plugins' } }, /namespace desktop: say whether its section sits under common or plugin/u);
  // The build's own inputs fill no field: their place in the document is a path of their own.
  assert.equal(releaseDocumentPathOf('HELUO_PUBLIC_LICENSE'), 'common.build.publicLicense');
  assert.equal(releaseDocumentPathOf('HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES'), 'common.build.extensionZones.experts');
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
  for (const { key, namespace, module, sensitivity, kind, required, ci, reason } of DECLARED_RELEASE_KEYS) {
    assert.match(key, /^HELUO_[A-Z0-9_]+$/u, key);
    assert.equal(key.startsWith('HELUO_FORGE_'), false, `${key}: the FORGE_ prefix belongs to run-time environment variables`);
    assert.equal(seen.has(key), false, `${key} is declared twice`);
    seen.add(key);
    assert.ok(['public', 'private', 'secret'].includes(sensitivity), `${key}: sensitivity`);
    assert.ok(KINDS.includes(kind), `${key}: kind ${kind}`);
    assert.equal(typeof required, 'boolean', `${key}: required`);
    if (ci === false) assert.equal(typeof reason, 'string', `${key}: a key the document cannot carry says why`);
    // What the declaration itself states, beside the attributes every key has.
    const { field, ref, refField, validate } = ENTERPRISE_CONFIG[namespace].keys[key];
    const steps = releaseDocumentPathOf(key)?.split('.').slice(2);
    const secrets = steps?.filter((step) => step === 'secrets').length ?? 0;
    if (module === 'BUILD') {
      assert.equal(field, undefined, `${key}: the build's own inputs have no field`);
    } else if (sensitivity !== 'secret') {
      assert.equal(typeof field, 'string', `${key}: a key that is not a secret names the field it fills`);
      assert.equal(secrets, 0, `${key}: only a secret sits under secrets`);
      assert.equal([ref, refField].filter((value) => value !== undefined).length, 0, `${key}: only a secret lands in a credential reference`);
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
      const delivered = DECLARED_RELEASE_KEYS.find((entry) => entry.key === key);
      if (refField === undefined) {
        const name = steps.filter((step) => step !== 'secrets').join('.');
        assert.deepEqual([delivered.field, delivered.ref], [name, credentialRefOf(namespace, name)], `${key}: delivered under the reference its place gives`);
      } else {
        assert.equal(typeof refField, 'string', `${key}: refField names the field that holds the credential reference`);
        assert.deepEqual([delivered.field, delivered.ref], [undefined, undefined], `${key}: delivered under what the field holds`);
      }
    }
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
  // The document has one section per namespace, and every key sits at exactly one path of its
  // section: carried by the document exactly when the declaration says it may be.
  assert.deepEqual(RELEASE_DOCUMENT_SECTIONS.map(({ name }) => name), ['iam', 'gitee', 'xiaoyuan', 'desktop', 'networkZones', 'nacos', 'build']);
  const placed = new Map();
  // Each namespace says which part of the document holds its section: the plugins' own values
  // under `plugin`, what belongs to no plugin under `common`, which is written first.
  assert.deepEqual(RELEASE_DOCUMENT_PARTS, ['common', 'plugin']);
  assert.deepEqual(Object.fromEntries(RELEASE_DOCUMENT_SECTIONS.map(({ namespace, under }) => [namespace, under])), {
    iam: 'plugin', gitee: 'plugin', xiaoyuan: 'plugin', desktop: 'common', network: 'common', nacos: 'plugin', build: 'common',
  });
  for (const { under, name, leaves } of RELEASE_DOCUMENT_SECTIONS) {
    for (const { key, path, ci } of leaves) {
      assert.equal(path.startsWith(`${under}.${name}.`), true, `${key} sits under ${under}, in its section`);
      assert.equal(placed.has(path), false, `${path} is the path of ${placed.get(path)} and of ${key}`);
      placed.set(path, key);
      assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), ci, `${key} is carried by the document exactly when the declaration says it`);
    }
  }
  for (const key of RELEASE_DOCUMENT_KEYS) assert.equal(placed.has(releaseDocumentPathOf(key)), true, `${key} has a path`);
  // A key is written where the plugin reads it: its field, grouped the way the plugin groups it.
  assert.deepEqual([
    'HELUO_IAM_AUTH_MODE', 'HELUO_IAM_MANAGED_MODELS_BASE_URL', 'HELUO_IAM_CLIENT_SECRET', 'HELUO_IAM_DISPLAY_NAME',
    'HELUO_XIAOYUAN_DEV_PULSAR_TOKEN', 'HELUO_XIAOYUAN_OFFICE_API_BASE_URL', 'HELUO_XIAOYUAN_OFFICE_PULSAR_TOKEN', 'HELUO_XIAOYUAN_BOT_NAME', 'HELUO_DESKTOP_UPDATE_URL', 'HELUO_NETWORK_ZONE_OFFICE_DOP',
    'HELUO_PUBLIC_LICENSE', 'HELUO_DESKTOP_EXTENSIONS', 'HELUO_DESKTOP_EXTENSION_SKILLS_MANAGER_ZONES', 'HELUO_COMPANION_NPM_REGISTRY', 'HELUO_NACOS_PASSWORD',
  ].map(releaseDocumentPathOf), [
    'plugin.iam.authMode', 'plugin.iam.managedModels.baseURL', 'plugin.iam.secrets.clientSecret', 'common.desktop.iamDisplayName',
    'plugin.xiaoyuan.dev.secrets.pulsarToken', 'plugin.xiaoyuan.office.apiBaseUrl', 'plugin.xiaoyuan.office.secrets.pulsarToken', 'plugin.xiaoyuan.botName', 'common.desktop.feedUrl', 'common.networkZones.office',
    'common.build.publicLicense', 'common.build.desktopExtensions', 'common.build.extensionZones.skills-manager', 'common.build.companionNpmRegistry', 'plugin.nacos.password',
  ]);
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
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_IAM_CLIENT_ID: 'c', HELUO_GITEE_HOST: 'h', HELUO_XIAOYUAN_OFFICE_PULSAR_TOKEN: 't', HELUO_NACOS_TIMEOUT_MS: '1', HELUO_NETWORK_ZONE_DEV_DOP: 'http://d' }), []);
  // The two JSON documents are gone with their key names: one is reported like any typo.
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_XIAOYUAN_DEV_CONFIG: '{}', HELUO_XIAOYUAN_OFFICE_CONFIG: '{}' }), ['HELUO_XIAOYUAN_DEV_CONFIG', 'HELUO_XIAOYUAN_OFFICE_CONFIG']);
  assert.deepEqual(unknownReleaseEnvKeys({ PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 't', CI: 'true' }), []);
  // A run-time variable is not a release key, in either direction.
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_FORGE_STORE_DIRECTORY: '/s', HELUO_PROFILE: 'p' }), ['HELUO_PROFILE']);
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_IAM_DISCOVERY_UR: 'x', HELUO_DESKTOP_UPDATE_URLS: 'y', GITEE_TOKEN: 'z' }), ['HELUO_DESKTOP_UPDATE_URLS', 'HELUO_IAM_DISCOVERY_UR']);
  assert.deepEqual(unknownReleaseEnvKeys({}), []);
});

test('a plugin\'s section of the document is handed on as it was written, without the secrets the package delivers by a reference', () => {
  // The administrator wrote the office network under `office` and its fields by their names; the
  // plugin's configuration uses the same names, so the section is its namespace as it is. The
  // record is only the way the three sources meet: nothing in it decides the shape.
  const values = releaseConfigFromJsonText(JSON.stringify(documentOf(XIAOYUAN_LISTED)));
  const section = releaseSectionOf(values, 'xiaoyuan');
  const { dev, office, ...named } = section;
  assert.deepEqual([Object.keys(section), named], [['dev', 'office', 'botName'], { botName: XIAOYUAN.HELUO_XIAOYUAN_BOT_NAME }]);
  for (const [group, prefix] of [['dev', 'HELUO_XIAOYUAN_DEV_'], ['office', 'HELUO_XIAOYUAN_OFFICE_']]) {
    assert.deepEqual(Object.keys(section[group]), ['apiBaseUrl', 'brokerUrl', 'pulsarNamespace']);
    for (const [field, suffix] of [['apiBaseUrl', 'API_BASE_URL'], ['brokerUrl', 'BROKER_URL'], ['pulsarNamespace', 'PULSAR_NAMESPACE']]) {
      assert.equal(section[group][field], XIAOYUAN[`${prefix}${suffix}`], `${group}.${field}`);
    }
  }
  // A token is not in it: it travels in the secrets manifest, by its reference.
  for (const key of DELIVERED_SECRET_KEYS) {
    assert.equal(JSON.stringify(section).includes(values[key]), false, key);
    assert.equal(releaseSectionOf({ [key]: values[key] }, 'xiaoyuan'), undefined, `${key} alone makes no section`);
  }
  // A value is written trimmed, as the readers read it; a blank key is not set; a key of another
  // namespace is not part of the section.
  assert.deepEqual(releaseSectionOf({ HELUO_XIAOYUAN_BOT_NAME: '  企业助手  ', HELUO_XIAOYUAN_DEV_PULSAR_NAMESPACE: '   ', HELUO_IAM_AUTH_MODE: 'public' }, 'xiaoyuan'), { botName: '企业助手' });
  assert.equal(releaseSectionOf({ HELUO_IAM_AUTH_MODE: 'public', HELUO_PUBLIC_LICENSE: 'MIT' }, 'xiaoyuan'), undefined);
  assert.equal(releaseSectionOf({}, 'xiaoyuan'), undefined);
  // Any namespace of the declaration reads the same way; one it does not know has no section.
  assert.deepEqual(releaseSectionOf({ HELUO_PUBLIC_LICENSE: ' MIT ' }, 'build'), { publicLicense: 'MIT' });
  assert.deepEqual(releaseSectionOf({ HELUO_NETWORK_ZONE_OFFICE_DOP: 'http://devopsbg.corp.example' }, 'network'), { office: 'http://devopsbg.corp.example' });
  assert.equal(releaseSectionOf({ HELUO_PUBLIC_LICENSE: 'MIT' }, 'nope'), undefined);
  assert.equal(releaseSectionOf({ HELUO_XIAOYUAN_BOT_NAME: '企业助手' }, 'nope'), undefined, 'a namespace the declaration does not know never has a section');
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
      build: { publicLicense: 'Apache-2.0', desktopExtensions: 'xiaoyuan, experts', extensionZones: { experts: 'office' } },
    },
  };
  const values = releaseConfigFromJsonText(JSON.stringify(source));
  // The record of keys the readers know, and no key whose value is blank: the readers never see one.
  assert.deepEqual(values, {
    HELUO_IAM_AUTH_MODE: 'confidential', HELUO_IAM_CLIENT_SECRET_REF: 'desktop-ref-4d7a', HELUO_IAM_CLIENT_SECRET: 'synthetic-client-secret-9e2f-7b4c',
    HELUO_IAM_CLIENT_ID: 'client-5b2e-8d7f', HELUO_IAM_MANAGED_MODELS_BASE_URL: 'https://gw-3e9b.corp.example/v1',
    HELUO_XIAOYUAN_DEV_API_BASE_URL: 'https://bind-dev.corp.example', HELUO_XIAOYUAN_DEV_PULSAR_TOKEN: 'synthetic-dev-credential', HELUO_XIAOYUAN_BOT_NAME: '企业助手',
    HELUO_XIAOYUAN_OFFICE_API_BASE_URL: 'https://bind-oa-3f51.corp.example',
    HELUO_DESKTOP_UPDATE_URL: 'https://update-5e2b.corp.example/feed/', HELUO_IAM_DISPLAY_NAME: '集团统一认证',
    HELUO_NETWORK_ZONE_DEV_DOP: 'http://devops-4c8e.corp.example', HELUO_NETWORK_ZONE_OFFICE_DOP: 'http://devopsbg-4c8e.corp.example',
    HELUO_PUBLIC_LICENSE: 'Apache-2.0', HELUO_DESKTOP_EXTENSIONS: 'xiaoyuan, experts', HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES: 'office',
  });
  // In declaration order, whatever order the document was written in.
  assert.deepEqual(Object.keys(values), RELEASE_DOCUMENT_KEYS.filter((key) => Object.hasOwn(values, key)));
  assert.equal(Object.hasOwn(values, 'HELUO_IAM_ISSUER'), false);
  assert.deepEqual(releaseConfigFromJsonText('{}'), {});
  assert.deepEqual(releaseConfigFromJsonText(JSON.stringify({ plugin: { iam: {}, xiaoyuan: { dev: {} } }, common: {} })), {});
  // A part with nothing set is not written at all.
  assert.deepEqual(releaseDocumentOf({ HELUO_PUBLIC_LICENSE: 'MIT' }), { common: { build: { publicLicense: 'MIT' } } });
  // Laid back out, the record is the document without its blank leaves: the staged file is
  // written this way, and the same record is always the same text.
  const { issuer, ...iam } = source.plugin.iam;
  assert.deepEqual(releaseDocumentOf(values), { common: source.common, plugin: { ...source.plugin, iam } });
  // Common comes first whatever order the document was written in.
  assert.deepEqual(Object.keys(releaseDocumentOf(values)), ['common', 'plugin']);
  assert.equal(releaseDocumentText(values), releaseDocumentText(values));
  // The skeleton is written from a record that holds blanks: one is kept, not dropped.
  assert.deepEqual(releaseDocumentOf({ HELUO_IAM_ISSUER: '' }), { plugin: { iam: { issuer: '' } } });
  // A key the document cannot carry is never written into one.
  assert.deepEqual(releaseDocumentOf({ HELUO_GITEE_HOST: 'git.corp.example', HELUO_NACOS_PASSWORD: 'synthetic', HELUO_IAM_CLIENT_SECRET_FILE: '/run/secrets/x' }), {});
  // A refusal of the environment names keys; of a document, paths. A name that is not a declared
  // key is left as it is, a look-alike with a suffix included.
  assert.equal(nameReleaseDocumentPaths(
    'HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES limits experts, but HELUO_XIAOYUAN_DEV_API_BASE_URL is set; HELUO_NACOS_PASSWORD; HELUO_IAM_CLIENT_ID_SUFFIX HELUO_FORGE_STORE_DIRECTORY',
  ), 'common.build.extensionZones.experts limits experts, but plugin.xiaoyuan.dev.apiBaseUrl is set; plugin.nacos.password; HELUO_IAM_CLIENT_ID_SUFFIX HELUO_FORGE_STORE_DIRECTORY');
  assert.equal(nameReleaseDocumentPaths(undefined), undefined);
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
  refused(flatOf(), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: HELUO_IAM_AUTH_MODE/u);
  // A key nobody declared, under a section: named with its section and its group.
  refused(leaf('plugin.iam.discoveryUr', 'synthetic-typo-sentinel-30bc'), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.iam\.discoveryUr/u);
  refused(leaf('plugin.xiaoyuan.dev.apiBaseUrlTypo', 'https://xiaoyuan-1c4f.corp.example'), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.xiaoyuan\.dev\.apiBaseUrlTypo/u);
  // The office network is `office` in the document, as it is in the plugin's own configuration:
  // the name the plugin once used for that environment is not a place in the document.
  refused(leaf('plugin.xiaoyuan.oa.apiBaseUrl', 'https://xiaoyuan-2a7e.corp.example'), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: plugin\.xiaoyuan\.oa \(refusing to guess where it belongs\)/u);
  refused(leaf('common.build.extensionZones.tools', 'office'), 'CONFIG_UNKNOWN_KEY', /unknown configuration key in the release configuration: common\.build\.extensionZones\.tools/u);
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
  refused(leaf('plugin.nacos.password', 'synthetic-nacos-sentinel-b6d1'), 'CONFIG_INVALID', /plugin\.nacos\.password cannot come from the release configuration: the employee build does not read it/u);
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

test('desktop declarations name the fields of the sections the shell reads', () => {
  const update = desktopUpdateConfigFromEnv({
    HELUO_DESKTOP_UPDATE_URL: 'http://update-5e2b.corp.example/feed/',
    HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true',
    HELUO_DESKTOP_UPDATE_CHANNEL: 'canary',
    HELUO_DESKTOP_UPDATE_PUBLIC_KEY: UPDATE_KEY.oneLine,
  });
  const presentation = desktopPresentationConfigFromEnv({ HELUO_IAM_DISPLAY_NAME: '集团统一认证' });
  // The shell's own settings land in the desktop section of the same file.
  const sectionFields = new Set([...Object.keys(update), ...Object.keys(presentation)]);
  for (const [key, entry] of Object.entries(DESKTOP_DECLARATIONS)) {
    assert.equal(sectionFields.has(entry.field), true, `${key} names a field no desktop section carries`);
  }
});

test('the update public key is written on one line and reaches the shell as the PEM it verifies with', () => {
  const payload = Buffer.from('latest.yml');
  const signature = sign(null, payload, UPDATE_KEY.privateKey);
  const ofFeed = (publicKey) => desktopUpdateConfigFromEnv({
    HELUO_DESKTOP_UPDATE_URL: 'https://update-5e2b.corp.example/feed/', HELUO_DESKTOP_UPDATE_PUBLIC_KEY: publicKey,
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
  assert.throws(() => ofFeed(UPDATE_KEY.body.slice(0, 40)), { code: 'CONFIG_INVALID', message: /^HELUO_DESKTOP_UPDATE_PUBLIC_KEY must be/u });
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
  assert.throws(() => ofFeed(rsa.export({ type: 'spki', format: 'pem' })),
    { code: 'CONFIG_INVALID', message: /^HELUO_DESKTOP_UPDATE_PUBLIC_KEY must be an Ed25519 public key$/u });
  // Unset, the key is simply not configured.
  assert.equal(Object.hasOwn(desktopUpdateConfigFromEnv({ HELUO_DESKTOP_UPDATE_URL: 'https://update-5e2b.corp.example/feed/' }), 'publicKey'), false);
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
    'HELUO_XIAOYUAN_OFFICE_API_BASE_URL', 'HELUO_XIAOYUAN_OFFICE_BROKER_URL', 'HELUO_XIAOYUAN_OFFICE_PULSAR_NAMESPACE', 'HELUO_XIAOYUAN_OFFICE_PULSAR_TOKEN',
    'HELUO_XIAOYUAN_BOT_NAME',
  ]);
  // Every key comes from the document: the employee package is built once, with the plugin.
  for (const [key, entry] of Object.entries(xiaoyuan.keys)) {
    assert.equal(entry.legacy, undefined, key);
    assert.equal(entry.required, false, key);
    assert.equal(entry.ci ?? true, true, key);
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), true, key);
    assert.equal(entry.sensitivity, key.endsWith('_PULSAR_TOKEN') ? 'secret' : 'private', key);
  }
  // The two connections and the bot name: the fields of the namespace the base publishes, named
  // as the plugin's own configuration names them, the office network `office`. Which connection
  // is in use is not a key: the plugin takes it from the network zone.
  assert.deepEqual(XIAOYUAN_CONFIG_KEYS.map((key) => xiaoyuan.keys[key].field), [
    'dev.apiBaseUrl', 'dev.brokerUrl', 'dev.pulsarNamespace', 'office.apiBaseUrl', 'office.brokerUrl', 'office.pulsarNamespace', 'botName',
  ]);
  // A key's path in the document is its field: the section is passed on as it is written, so
  // the two cannot disagree. Both networks travel in one package, and the plugin picks its
  // environment at run time. A token sits in the `secrets` group of its own network: the block
  // it belongs to is that network's connection, and nowhere else is it written.
  for (const [key, entry] of Object.entries(xiaoyuan.keys)) {
    assert.equal(releaseDocumentPathOf(key), `plugin.xiaoyuan.${entry.field ?? entry.path}`, key);
  }
  assert.deepEqual([...XIAOYUAN_CONFIG_KEYS, ...DELIVERED_SECRET_KEYS].map(releaseDocumentPathOf), [
    'plugin.xiaoyuan.dev.apiBaseUrl', 'plugin.xiaoyuan.dev.brokerUrl', 'plugin.xiaoyuan.dev.pulsarNamespace',
    'plugin.xiaoyuan.office.apiBaseUrl', 'plugin.xiaoyuan.office.brokerUrl', 'plugin.xiaoyuan.office.pulsarNamespace', 'plugin.xiaoyuan.botName',
    'plugin.xiaoyuan.dev.secrets.pulsarToken', 'plugin.xiaoyuan.office.secrets.pulsarToken',
  ]);
  // The tokens are the secrets the employee build delivers by a reference of its own. The
  // declaration writes neither a field nor a reference for them: both follow from the place under
  // `secrets`, and are what the secrets manifest has always listed them under.
  assert.deepEqual(DELIVERED_SECRET_KEYS, ['HELUO_XIAOYUAN_DEV_PULSAR_TOKEN', 'HELUO_XIAOYUAN_OFFICE_PULSAR_TOKEN']);
  const delivered = DELIVERED_SECRET_KEYS.map((key) => DECLARED_RELEASE_KEYS.find((entry) => entry.key === key));
  assert.deepEqual(DELIVERED_SECRET_KEYS.map((key) => xiaoyuan.keys[key].ref), [undefined, undefined]);
  assert.deepEqual(delivered.map(({ field }) => field), ['dev.pulsarToken', 'office.pulsarToken']);
  assert.deepEqual(delivered.map(({ ref }) => ref), ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token']);
  assert.deepEqual(delivered.map(({ ref }) => ref), Object.values(ENVIRONMENT_TOKEN_REFS));
  // What the build hands the secrets manifest: a key that is set, with its value as written. A blank
  // key is not set; a Xiaoyuan plugin the list names is then refused by the employee build, key by key.
  assert.deepEqual(deliveredSecretsFromEnv({
    HELUO_XIAOYUAN_DEV_PULSAR_TOKEN: 'synthetic-dev-token',
    HELUO_XIAOYUAN_OFFICE_PULSAR_TOKEN: '   ',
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
  for (const entry of [...DECLARED_RELEASE_KEYS, ...Object.entries(LEGACY_RELEASE_KEYS).map(([key, value]) => ({ key, ...value }))]) {
    assert.equal(report.stdout.includes(`    ${releaseDocumentPathOf(entry.key)} `), true, `${entry.key} is listed at its path`);
    assert.equal(report.stdout.includes(`key ${entry.key}`), true, entry.key);
    assert.ok(report.stdout.includes(entry.description), `${entry.key} does not show its description`);
  }
  // A key the document cannot carry says so, so that nobody puts it in the document.
  assert.match(report.stdout, /plugin\.iam\.secrets\.clientSecretFile\s+secret\s+path\s+optional\s+not in document: /u);
  // A secret is listed where it is written, in the `secrets` group of its block.
  assert.match(report.stdout, /plugin\.xiaoyuan\.dev\.secrets\.pulsarToken\s+secret\s+text\s+optional\s+document/u);
  assert.match(report.stdout, /plugin\.iam\.secrets\.clientSecret\s+secret\s+text\s+optional\s+document/u);
  // Where the shape of the document is written out is said once, with the command that prints it.
  assert.match(report.stdout, new RegExp(`The shape of the document with every description is ${TYPES_PATH.replaceAll('.', '\\.')}, printed by: node scripts/env-contract\\.mjs types`, 'u'));
  assert.match(report.stdout, /plugin\.nacos\.password\s+secret\s+-\s+optional\s+not in document: the employee build does not read it/u);
  // The roles the extension list may name, with the package each one is and where its zones are written.
  for (const { role, package: packageName, zoneKey } of DESKTOP_EXTENSION_REGISTRY) {
    assert.match(report.stdout, new RegExp(`\\n  ${role}\\s+${packageName.replaceAll('.', '\\.')}\\s+${zoneKey ? `zones: common\\.build\\.extensionZones\\.${role}` : 'runs in both networks'}`, 'u'));
  }
  // The skeleton is the document with every key it may carry, in its two parts, and the three
  // that are required are marked.
  const skeleton = JSON.parse(run('template').stdout);
  assert.deepEqual(Object.keys(skeleton), ['common', 'plugin']);
  assert.deepEqual(Object.keys(skeleton.common), ['desktop', 'networkZones', 'build']);
  assert.deepEqual(Object.keys(skeleton.plugin), ['iam', 'xiaoyuan']);
  assert.equal(leavesOf(skeleton).length, RELEASE_DOCUMENT_KEYS.length);
  // The order is the document's: common before plugin, and under a part the declaration's order.
  const documentOrder = RELEASE_DOCUMENT_PARTS.flatMap((part) => RELEASE_DOCUMENT_SECTIONS.filter((section) => section.under === part)
    .flatMap(({ leaves }) => leaves.filter(({ ci }) => ci).map(({ path }) => path)));
  assert.deepEqual([...documentOrder].sort(), RELEASE_DOCUMENT_KEYS.map(releaseDocumentPathOf).sort());
  assert.deepEqual(leavesOf(skeleton).map(([path]) => path), documentOrder);
  // In every block the `secrets` group is written last, whatever order its key was declared in: a
  // network's token after that network's connection, and before the next network's.
  assert.deepEqual(documentOrder.filter((path) => path.startsWith('plugin.xiaoyuan.dev.')), [
    'plugin.xiaoyuan.dev.apiBaseUrl', 'plugin.xiaoyuan.dev.brokerUrl', 'plugin.xiaoyuan.dev.pulsarNamespace', 'plugin.xiaoyuan.dev.secrets.pulsarToken',
  ]);
  assert.equal(documentOrder.at(-1), 'plugin.xiaoyuan.botName');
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
  const declaredOf = (key) => DECLARED_RELEASE_KEYS.find((entry) => entry.key === key);
  const iamGroups = [...new Set(RELEASE_DOCUMENT_KEYS.filter((key) => declaredOf(key).namespace === 'iam' && declaredOf(key).sensitivity !== 'secret')
    .map((key) => releaseDocumentPathOf(key).split('.')[2]))];
  assert.deepEqual(Object.keys(skeleton.plugin.iam), [...iamGroups, 'secrets']);
  assert.deepEqual(skeleton.plugin.iam.secrets, { clientSecret: '' });
  assert.equal(skeleton.plugin.iam.clientSecret, undefined);
  assert.deepEqual(skeleton.common.build, {
    publicLicense: '<required>', desktopExtensions: '', extensionZones: { 'skills-manager': '', experts: '' }, companionNpmRegistry: '',
  });
  assert.deepEqual(skeleton.common.networkZones, { dev: '', office: '' });
  assert.equal(skeleton.plugin.iam.managedModels.baseURL, '');
  assert.deepEqual(JSON.parse(run('template', '--required').stdout), {
    common: { build: { publicLicense: '<required>' } }, plugin: { iam: { authMode: '<required>', clientId: '<required>' } },
  });
  assert.deepEqual(template({ required: true }), run('template', '--required').stdout);
  // The whole skeleton is the record of every key, blank, with the three required ones marked.
  const marked = Object.fromEntries(RELEASE_DOCUMENT_KEYS.map((key) => [key, REQUIRED_PATHS.includes(releaseDocumentPathOf(key)) ? '<required>' : '']));
  assert.equal(template(), releaseDocumentText(marked));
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
    for (const [, value] of leavesOf(source)) {
      if (typeof value === 'string' && value.trim().length >= 8 && !ROLES.has(value.trim())) {
        assert.equal((result.stdout + result.stderr).includes(value.trim()), false, `a value of ${value.length} characters was printed`);
      }
    }
  };
  // The document's own refusals.
  refused(withLeaf(documentOf(), 'plugin.iam.discoveryUr', 'synthetic-typo-sentinel-30bc'), /CONFIG_UNKNOWN_KEY: unknown configuration key in the release configuration: plugin\.iam\.discoveryUr/u);
  refused(withLeaf(documentOf(), 'plugin.nacos.password', 'synthetic-nacos-sentinel-88ad'), /CONFIG_INVALID: plugin\.nacos\.password cannot come from the release configuration/u);
  // The build's: a required key the document leaves out, and a value its validator refuses. They
  // name the path the administrator wrote, not the key the build reads.
  refused(withLeaf(documentOf(), 'common.build.publicLicense', ''), /CONFIG_INVALID: common\.build\.publicLicense is not set; the build needs an explicit license decision/u);
  // The engineering suite's old switch is gone: a document that still carries it is refused by name,
  // so a suite nobody switched off cannot quietly leave the package.
  refused({ ...documentOf(), HELUO_WITH_ENGINEERING: 'true' }, /CONFIG_UNKNOWN_KEY: unknown configuration key in the release configuration: HELUO_WITH_ENGINEERING/u);
  refused(withLeaf(documentOf(), 'common.build.companionNpmRegistry', 'registry-4d1e.corp.example'), /CONFIG_INVALID: common\.build\.companionNpmRegistry must be an http\(s\) URL/u);
  refused(withLeaf(documentOf(), 'common.build.companionNpmRegistry', 'https://registry-4d1e.corp.example/'), /CONFIG_INVALID: common\.build\.companionNpmRegistry is set, but common\.build\.desktopExtensions does not list engineering/u);
  refused(withLeaf(documentOf({ HELUO_DESKTOP_EXTENSIONS: 'skills-manager' }), 'common.build.companionNpmRegistry', 'https://registry-4d1e.corp.example/'),
    /CONFIG_INVALID: common\.build\.companionNpmRegistry is set, but common\.build\.desktopExtensions does not list engineering/u);
  // Xiaoyuan is listed, or its keys are set: one without the other is refused, naming the paths:
  // both networks, each under its own name.
  refused(documentOf({ HELUO_DESKTOP_EXTENSIONS: 'xiaoyuan' }), /CONFIG_INVALID: common\.build\.desktopExtensions lists xiaoyuan, so its nine keys are required; not set: plugin\.xiaoyuan\.dev\.apiBaseUrl, plugin\.xiaoyuan\.dev\.brokerUrl, plugin\.xiaoyuan\.dev\.pulsarNamespace, plugin\.xiaoyuan\.dev\.secrets\.pulsarToken, plugin\.xiaoyuan\.office\.apiBaseUrl, plugin\.xiaoyuan\.office\.brokerUrl, plugin\.xiaoyuan\.office\.pulsarNamespace, plugin\.xiaoyuan\.office\.secrets\.pulsarToken, plugin\.xiaoyuan\.botName\n$/u);
  refused(documentOf({ HELUO_XIAOYUAN_BOT_NAME: 'corp-helper' }), /CONFIG_INVALID: plugin\.xiaoyuan\.botName is set, but common\.build\.desktopExtensions does not list xiaoyuan/u);
  refused(documentOf({ HELUO_DESKTOP_EXTENSIONS: 'tools' }), /CONFIG_INVALID: common\.build\.desktopExtensions lists tools, which is not a registered desktop extension/u);
  refused(documentOf({ HELUO_DESKTOP_EXTENSIONS: 'experts', HELUO_DESKTOP_EXTENSION_EXPERTS_ZONES: 'dev' }),
    /DESKTOP_CONFIG_INVALID: common\.build\.extensionZones\.experts limits experts to networks, but the configuration gives no network zone entries/u);
  refused(documentOf({ HELUO_DESKTOP_UPDATE_URL: 'ftp://update-7c2a.corp.example/feed' }), /CONFIG_INVALID: common\.desktop\.feedUrl must use https/u);
  // The update public key is written on one line and judged as a key; the refusal names the path and keeps the value out.
  const feed = withLeaf(documentOf(), 'common.desktop.feedUrl', 'https://update-7c2a.corp.example/feed');
  write(withLeaf(feed, 'common.desktop.publicKey', UPDATE_KEY.body));
  const keyed = run('validate', document);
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
    [['write'], /^usage: node scripts\/env-contract\.mjs report \[--json\] \| template \[--required\] \| types \| validate <file> \| stage --output <file>/u],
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
  const refused = run(JSON.stringify(withLeaf(source, 'common.build.desktopExtensions', 'tools')));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /CONFIG_INVALID: common\.build\.desktopExtensions lists tools/u);
  assert.equal(existsSync(output), false);
  // A malformed one is refused without a word of its content, before any value is printed.
  const malformed = run('{"iam": {"clientSecret": "synthetic-stage-sentinel-62d4",}');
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
  for (const [path, value] of leavesOf(source)) {
    assert.equal(masks.includes(`::add-mask::${value}`), value.length >= 8, path);
  }
  assert.equal(masks.some((line) => /^(?!::add-mask::)/u.test(line)), false);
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
  assert.equal(run('types').status, 0);
  const usage = run('check-template');
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /^usage: node scripts\/env-contract\.mjs report \[--json\] \| template \[--required\] \| types \| validate <file> \| stage --output <file>/u);
});

test('the contract report lists every section, key and path, and no value', () => {
  const reported = contract();
  assert.equal(reported.schema, 'heluo-release-config-contract/3');
  assert.equal(reported.secret, 'HELUO_RELEASE_CONFIG');
  assert.deepEqual(reported.declared.map(({ key }) => key), DECLARED_RELEASE_KEYS.map(({ key }) => key));
  assert.deepEqual(reported.legacy.map(({ key }) => key), Object.keys(LEGACY_RELEASE_KEYS));
  assert.deepEqual(reported.document, [...RELEASE_DOCUMENT_KEYS]);
  assert.deepEqual(reported.parts, ['common', 'plugin']);
  assert.deepEqual(reported.desktopExtensions, DESKTOP_EXTENSION_REGISTRY);
  // Every key with the path it is written at, and every section with what owns it.
  for (const entry of [...reported.declared, ...reported.legacy]) assert.equal(entry.path, releaseDocumentPathOf(entry.key), entry.key);
  assert.deepEqual(reported.sections.map(({ under, name, namespace, owner }) => [under, name, namespace, owner]), [
    ['plugin', 'iam', 'iam', '@heluo/forge-core-iam'], ['plugin', 'gitee', 'gitee', '@heluo/forge-plugin-gitee'], ['plugin', 'xiaoyuan', 'xiaoyuan', '@heluo/forge-plugin-xiaoyuan'],
    ['common', 'desktop', 'desktop', '@heluo/forge-desktop'], ['common', 'networkZones', 'network', null], ['plugin', 'nacos', 'nacos', '@heluo/forge-plugin-skills-manager'], ['common', 'build', 'build', null],
  ]);
  // Every key the document carries is listed in its section.
  assert.deepEqual(reported.sections.flatMap(({ leaves }) => leaves.filter(({ ci }) => ci).map(({ key }) => key)).sort(), [...RELEASE_DOCUMENT_KEYS].sort());
  for (const { leaves } of reported.sections) {
    for (const { key, path, ci, reason } of leaves) {
      assert.equal(ci, RELEASE_DOCUMENT_KEYS.includes(key), key);
      assert.equal(typeof reason, ci ? 'undefined' : 'string', `${key} says why the document cannot carry it`);
    }
  }
  const text = JSON.stringify(reported);
  for (const { key } of reported.declared) assert.equal(text.includes(key), true);
  // Names, paths, kinds and routing only.
  assert.doesNotMatch(text, /corp\.example|synthetic-|password=|secret=/u);
});

/** Every leaf a type declaration states, with its path and the comment above it, read back from the text. */
function leavesOfTypes(text) {
  const stack = [];
  const leaves = [];
  let comment = null;
  const unquote = (name) => (name.startsWith('"') ? JSON.parse(name) : name);
  for (const line of text.split('\n')) {
    const noted = /^ {2,}\/\*\* (.*) \*\/$/u.exec(line);
    if (noted) {
      comment = noted[1];
      continue;
    }
    const group = /^ {2,}([^\s:]+)\?: \{$/u.exec(line);
    if (group) {
      stack.push(unquote(group[1]));
      comment = null;
      continue;
    }
    if (/^ {2,}\};$/u.test(line)) stack.pop();
    const leaf = /^ {2,}([^\s?]+)(\??): string;$/u.exec(line);
    if (leaf) leaves.push({ path: [...stack, unquote(leaf[1])].join('.'), optional: leaf[2] === '?', comment });
  }
  return leaves;
}

test('the shape of the document is one TypeScript declaration, generated from the declaration and checked in as generated', () => {
  const text = types();
  const run = (...args) => spawnSync(process.execPath, [COMMAND, ...args], { cwd: REPO, encoding: 'utf8' });
  // The checked-in file is what the command prints: a declaration changed without the command run
  // again is caught here, and not by an administrator who reads a stale shape.
  const checkedIn = readFileSync(join(REPO, TYPES_PATH), 'utf8');
  assert.equal(checkedIn, text, `${TYPES_PATH} is not what \`node scripts/env-contract.mjs types > ${TYPES_PATH}\` prints`);
  const printed = run('types');
  assert.equal(printed.status, 0, printed.stderr);
  assert.equal(printed.stdout, text);
  // It is TypeScript: a parser of the language accepts the file as it lies in the repository.
  const parse = (source) => spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e',
    "import { stripTypeScriptTypes } from 'node:module'; stripTypeScriptTypes(process.argv[1]);", '--', source], { encoding: 'utf8' });
  assert.equal(parse(checkedIn).status, 0);
  // The parser refuses a declaration that is not well formed, so the line above proves something.
  assert.notEqual(parse('export interface ReleaseConfig { common?: { feedUrl?: } }').status, 0);
  // Every key the document may carry is a leaf at its path, and nothing else is: what the
  // document cannot carry is not in its shape. A required key has no question mark, and the
  // comment above each is the description the report prints, which is all the guidance there is.
  const leaves = leavesOfTypes(text);
  assert.deepEqual(leaves.map(({ path }) => path).sort(), RELEASE_DOCUMENT_KEYS.map(releaseDocumentPathOf).sort());
  for (const { path, optional, comment } of leaves) {
    const entry = DECLARED_RELEASE_KEYS.find(({ key }) => releaseDocumentPathOf(key) === path);
    assert.equal(optional, !entry.required, `${path} is required as declared`);
    assert.equal(comment, `${entry.description}${entry.required ? '（必填）' : ''}`);
  }
  // The tree is the skeleton's: in every block the `secrets` group is written last, and each group
  // of secrets says what becomes of what is written in it.
  const order = leaves.map(({ path }) => path);
  assert.deepEqual(order.filter((path) => path.startsWith('plugin.xiaoyuan.dev.')), [
    'plugin.xiaoyuan.dev.apiBaseUrl', 'plugin.xiaoyuan.dev.brokerUrl', 'plugin.xiaoyuan.dev.pulsarNamespace', 'plugin.xiaoyuan.dev.secrets.pulsarToken',
  ]);
  assert.equal(order.filter((path) => path.startsWith('plugin.iam.')).at(-1), 'plugin.iam.secrets.clientSecret');
  const lines = text.split('\n');
  const secretGroups = lines.flatMap((line, index) => (line.endsWith('secrets?: {') ? [lines[index - 1]] : []));
  assert.equal(secretGroups.length, 3);
  for (const group of secretGroups) assert.match(group, /^ +\/\*\* 这个分组的密钥：.*凭据库.*\*\/$/u);
  // A section says what it is where it opens, and the file says what generates it.
  for (const { name, description, owner, leaves: sectionLeaves } of RELEASE_DOCUMENT_SECTIONS.filter((section) => section.leaves.some(({ ci }) => ci))) {
    const opening = lines.findIndex((line) => line === `    ${name}?: {`);
    assert.equal(lines[opening - 1], `    /** ${description}${owner === null ? '' : `（${owner}）`} */`);
    assert.equal(sectionLeaves.some(({ ci }) => ci), true);
  }
  // A namespace that says nothing is titled by its owner alone, and one that owns nothing by no line.
  const untitled = types({ sections: RELEASE_DOCUMENT_SECTIONS.map((section) => ({ ...section, description: undefined })) }).split('\n');
  const bare = RELEASE_DOCUMENT_SECTIONS.find((section) => section.namespace === 'desktop').owner;
  assert.equal(untitled[untitled.indexOf('    desktop?: {') - 1], `    /** ${bare} */`);
  assert.equal(untitled[untitled.indexOf('    networkZones?: {') - 1], '    };');
  assert.match(text, new RegExp(`^ \\* 由 \`node scripts/env-contract\\.mjs types\` 从声明 \`services/forge-desktop/enterprise-config\\.mjs\` 生成，不手改：$`, 'mu'));
  assert.ok(text.includes(TYPES_PATH));
});
