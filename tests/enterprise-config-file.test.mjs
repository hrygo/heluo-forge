/**
 * The unified enterprise configuration file (CORP-DSH-ARCH-009 §7.1): what the
 * build writes, and the agreement of the readers that cannot import the build's
 * module and declare the file once more — the desktop shell and the installer —
 * and of the run time, where IAM owns the one reader and the base imports it.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  composeEnterpriseConfig,
  ENTERPRISE_CONFIG_FILE,
  ENTERPRISE_CONFIG_MAX_BYTES,
  ENTERPRISE_CONFIG_SCHEMA,
  parseEnterpriseConfig,
  PROFILE_ENTERPRISE_CONFIG_FILE as BUILT_PROFILE_FILE,
  readEnterpriseConfig,
  RESERVED_NAMESPACES,
} from '../scripts/lib/enterprise-config-file.mjs';
import {
  ENTERPRISE_CONFIG_FILE as INSTALLER_FILE,
  PROFILE_ENTERPRISE_CONFIG_FILE,
  readEnterpriseConfigFile,
} from '../scripts/init-enterprise-plugin.mjs';
import {
  desktopSection,
  ENTERPRISE_CONFIG_FILE as SHELL_FILE,
  ENTERPRISE_CONFIG_MAX_BYTES as SHELL_MAX_BYTES,
  ENTERPRISE_CONFIG_SCHEMA as SHELL_SCHEMA,
  parseEnterpriseConfig as shellParse,
  readEnterpriseConfig as shellRead,
} from '../services/forge-desktop/src/enterprise-config-file.mjs';
import {
  ENTERPRISE_CONFIG_MAX_BYTES as RUNTIME_MAX_BYTES,
  ENTERPRISE_CONFIG_SCHEMA as RUNTIME_SCHEMA,
  parseEnterpriseConfig as runtimeParse,
  PROFILE_ENTERPRISE_CONFIG_FILE as RUNTIME_PROFILE_FILE,
} from '../packages/forge-core-iam/src/enterprise-config-file.mjs';
import { readEnterpriseNamespaces } from '../packages/forge-enterprise-bundle/src/namespaces.mjs';

const REPO_ROOT = join(import.meta.dirname, '..');
const NETWORK_ZONES = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
// The package sources travel beside the zone entries: the installer picks one network's group by the zone it settles.
const PACKAGE_SOURCES = {
  dev: { npmRegistry: 'https://npm-dev-3a5d.corp.example/api/npm/npm-all/', pythonIndex: 'https://pypi-dev-6c8a.corp.example/simple' },
  office: { npmRegistry: 'https://npm-oa-7d2b.corp.example/api/npm/npm-all/', pythonIndex: 'http://pypi-oa-9f4e.corp.example/simple' },
};
const DESKTOP = {
  update: { feedUrl: 'https://update.corp.example/feed', channel: 'canary' },
  presentation: { iamDisplayName: '集团统一认证' },
  iam: { allowedHttpOrigin: 'http://iam.corp.example:8080' },
};

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-enterprise-config-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** A file of the build's schema with the sections given; a section left out is not in the file. */
const fileOf = (config, install) => JSON.stringify({
  schema: ENTERPRISE_CONFIG_SCHEMA,
  ...(config === undefined ? {} : { config }),
  ...(install === undefined ? {} : { install }),
});

test('compose writes what carries a value only: an empty namespace, section or install part is left out', () => {
  assert.equal(composeEnterpriseConfig(), `{\n  "schema": "${ENTERPRISE_CONFIG_SCHEMA}"\n}\n`);
  // Nulls, empty objects and empty arrays carry nothing; a sibling that has one stays.
  const composed = JSON.parse(composeEnterpriseConfig({
    config: {
      iam: { authMode: 'confidential', issuer: undefined, discoveryUrl: null, scopes: [], profileFields: {}, nested: { kept: [] } },
      desktop: { update: null, presentation: { iamDisplayName: '集团统一认证' } },
    },
    install: { networkZones: NETWORK_ZONES, packageSources: PACKAGE_SOURCES, unused: {} },
  }));
  assert.deepEqual(composed, {
    schema: ENTERPRISE_CONFIG_SCHEMA,
    config: { iam: { authMode: 'confidential' }, desktop: { presentation: { iamDisplayName: '集团统一认证' } } },
    install: { networkZones: NETWORK_ZONES, packageSources: PACKAGE_SOURCES },
  });
  // A namespace whose every value drops out is not written either.
  assert.deepEqual(JSON.parse(composeEnterpriseConfig({ config: { desktop: { update: null }, iam: {} }, install: { networkZones: undefined } })), {
    schema: ENTERPRISE_CONFIG_SCHEMA,
  });
});

test('parse accepts a well-formed file and refuses everything else, with a reason and without a value', () => {
  const parsed = parseEnterpriseConfig(fileOf({ iam: { authMode: 'confidential', scopes: ['openid'] }, desktop: DESKTOP }, { networkZones: NETWORK_ZONES, packageSources: PACKAGE_SOURCES }));
  assert.deepEqual(parsed, { ok: true, value: { config: { iam: { authMode: 'confidential', scopes: ['openid'] }, desktop: DESKTOP }, install: { networkZones: NETWORK_ZONES, packageSources: PACKAGE_SOURCES } } });
  assert.ok(Object.isFrozen(parsed.value) && Object.isFrozen(parsed.value.config) && Object.isFrozen(parsed.value.install), 'a reader cannot edit what it read');
  // Both sections may be absent; a reader then finds no namespace and nothing to install.
  assert.deepEqual(parseEnterpriseConfig(fileOf()), { ok: true, value: { config: {}, install: {} } });
  assert.deepEqual(parseEnterpriseConfig(fileOf({ iam: { authMode: 'public' } })).value, { config: { iam: { authMode: 'public' } }, install: {} });

  const head = (text) => text.slice(0, 60);
  for (const [text, reason] of [
    ['', 'empty'],
    [undefined, 'empty'],
    ['{not json', 'invalid'],
    ['[]', 'invalid'],
    ['null', 'invalid'],
    ['"heluo-enterprise-config/1"', 'invalid'],
    [JSON.stringify({ schema: 'heluo-enterprise-config/2' }), 'schema'],
    [JSON.stringify({ config: {} }), 'schema'],
    [fileOf([]), 'invalid'],
    [fileOf('confidential'), 'invalid'],
    [fileOf({ iam: 'confidential' }), 'invalid'],
    [fileOf({ iam: [] }), 'invalid'],
    [fileOf(undefined, []), 'invalid'],
    // A namespace starts with a lower-case letter and continues with letters and digits.
    [fileOf({ Desktop: {} }), 'namespace'],
    [fileOf({ '2fa': {} }), 'namespace'],
    [fileOf({ 'a-b': {} }), 'namespace'],
    [fileOf({ 'iam.core': {} }), 'namespace'],
    // The enterprise base object's own fields are not namespaces.
    ...RESERVED_NAMESPACES.map((name) => [fileOf({ [name]: {} }), 'namespace']),
  ]) {
    const refused = parseEnterpriseConfig(text);
    assert.equal(refused.ok, false, head(String(text)));
    assert.equal(refused.reason, reason, head(String(text)));
    assert.equal(Object.hasOwn(refused, 'value'), false, 'a refused file hands out nothing');
  }
  // The limit counts bytes, not characters.
  assert.equal(parseEnterpriseConfig(fileOf({ iam: { authMode: 'public' } }).padEnd(ENTERPRISE_CONFIG_MAX_BYTES, ' ')).ok, true);
  assert.equal(parseEnterpriseConfig(`${fileOf({ iam: { authMode: 'public' } }).padEnd(ENTERPRISE_CONFIG_MAX_BYTES, ' ')} `).reason, 'too-large');
  assert.equal(parseEnterpriseConfig(fileOf({ iam: { issuer: 'é'.repeat(ENTERPRISE_CONFIG_MAX_BYTES / 2) } })).reason, 'too-large');
});

test('read tells a package or profile without the file from one whose file cannot be trusted', (t) => {
  const dir = temp(t);
  assert.deepEqual(readEnterpriseConfig(dir), { status: 'absent' });
  // A directory that is not there at all has no file either.
  assert.deepEqual(readEnterpriseConfig(join(dir, 'missing')), { status: 'absent' });
  mkdirSync(join(dir, ENTERPRISE_CONFIG_FILE));
  assert.deepEqual(readEnterpriseConfig(dir), { status: 'invalid', reason: 'not-regular-file' });
  rmSync(join(dir, ENTERPRISE_CONFIG_FILE), { recursive: true });
  const text = composeEnterpriseConfig({ config: { desktop: DESKTOP }, install: { networkZones: NETWORK_ZONES } });
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), text);
  const read = readEnterpriseConfig(dir);
  assert.equal(read.status, 'ok');
  assert.equal(read.text, text);
  assert.deepEqual(read.value, { config: { desktop: DESKTOP }, install: { networkZones: NETWORK_ZONES } });
});

test('what the build composes, the shell reads back section by section', (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), composeEnterpriseConfig({ config: { iam: { authMode: 'confidential' }, desktop: DESKTOP }, install: { networkZones: NETWORK_ZONES } }));
  const read = shellRead(dir);
  assert.equal(read.status, 'ok');
  for (const [name, section] of Object.entries(DESKTOP)) {
    assert.deepEqual(desktopSection(read, name), section, name);
  }
  // Nothing configured is told apart from nothing to trust only by the status; either way there is no section.
  assert.equal(desktopSection(read, 'engineering'), undefined);
  assert.equal(desktopSection(shellRead(temp(t)), 'update'), undefined);
  assert.equal(desktopSection({ status: 'invalid', reason: 'schema' }, 'update'), undefined);
  // A namespace that is there but not an object gives no section.
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), fileOf({ desktop: 'not a namespace' }));
  assert.equal(desktopSection(shellRead(dir), 'update'), undefined);
});

test('the build, the desktop shell, the installer and the run time name the same file and accept and refuse the same texts', (t) => {
  assert.equal(SHELL_FILE, ENTERPRISE_CONFIG_FILE);
  assert.equal(INSTALLER_FILE, ENTERPRISE_CONFIG_FILE);
  assert.equal(SHELL_SCHEMA, ENTERPRISE_CONFIG_SCHEMA);
  assert.equal(SHELL_MAX_BYTES, ENTERPRISE_CONFIG_MAX_BYTES);
  // The profile copy has one name wherever it is spoken of.
  assert.equal(PROFILE_ENTERPRISE_CONFIG_FILE, BUILT_PROFILE_FILE);
  assert.equal(RUNTIME_PROFILE_FILE, BUILT_PROFILE_FILE);
  assert.equal(RUNTIME_SCHEMA, ENTERPRISE_CONFIG_SCHEMA);
  assert.equal(RUNTIME_MAX_BYTES, ENTERPRISE_CONFIG_MAX_BYTES);
  // The run time has one reader, in IAM. The base takes it from there through the package's
  // subpath instead of declaring the file a second time.
  const iam = join(REPO_ROOT, 'packages', 'forge-core-iam');
  assert.equal(JSON.parse(readFileSync(join(iam, 'package.json'), 'utf8')).exports['./enterprise-config'], './src/enterprise-config-file.mjs');
  assert.match(readFileSync(join(REPO_ROOT, 'packages', 'forge-enterprise-bundle', 'src', 'namespaces.mjs'), 'utf8'), /from '@heluo\/forge-core-iam\/enterprise-config'/u);

  const atLimit = fileOf({ iam: { authMode: 'public' } }).padEnd(ENTERPRISE_CONFIG_MAX_BYTES, ' ');
  const accepted = [
    fileOf(),
    fileOf({ iam: { authMode: 'confidential', scopes: ['openid'], profileFields: { name: 'name' } } }),
    fileOf({ desktop: DESKTOP }),
    fileOf({ iam: { authMode: 'public' }, xiaoyuan: { botName: 'corp-helper' } }, { networkZones: NETWORK_ZONES }),
    fileOf({ iam: { authMode: 'public' } }, { networkZones: NETWORK_ZONES, packageSources: PACKAGE_SOURCES }),
    atLimit,
  ];
  const refused = [
    '',
    '{not json',
    '[]',
    'null',
    JSON.stringify({ schema: 'heluo-enterprise-config/2' }),
    fileOf([]),
    fileOf('confidential'),
    fileOf({ iam: 'confidential' }),
    fileOf({ Desktop: {} }),
    fileOf({ '2fa': {} }),
    fileOf({ 'a-b': {} }),
    fileOf({ iam: {} }, []),
    ...RESERVED_NAMESPACES.map((name) => fileOf({ [name]: {} })),
    `${atLimit} `,
  ];
  for (const text of accepted) assert.equal(parseEnterpriseConfig(text).ok, true, text.slice(0, 60));
  for (const text of refused) assert.equal(parseEnterpriseConfig(text).ok, false, text.slice(0, 60));
  // The shell decides as the build does, text for text.
  for (const text of [...accepted, ...refused]) {
    assert.equal(shellParse(text).ok, parseEnterpriseConfig(text).ok, JSON.stringify(text.slice(0, 60)));
  }
  // And so does the installer, once the package sums vouch for the file: it then hands out the sections
  // the build's parser sees, and the very bytes it verified for the profile copy.
  // The run time decides as the build does, text for text, and the base publishes exactly what the build wrote.
  const root = temp(t);
  let profiles = 0;
  for (const text of [...accepted, ...refused]) {
    const expected = parseEnterpriseConfig(text);
    const runtime = runtimeParse(text);
    assert.equal(runtime.ok, expected.ok, JSON.stringify(text.slice(0, 60)));
    if (expected.ok) assert.deepEqual(runtime.value, expected.value, 'the run time sees the namespaces the build wrote');
    const profile = join(root, `profile-${profiles++}`);
    mkdirSync(profile);
    writeFileSync(join(profile, BUILT_PROFILE_FILE), text);
    const namespaces = readEnterpriseNamespaces(profile);
    if (!expected.ok) {
      assert.equal(namespaces.status, 'invalid', JSON.stringify(text.slice(0, 60)));
      assert.equal(Object.hasOwn(namespaces, 'namespaces'), false);
    } else {
      assert.deepEqual(namespaces, { status: 'ok', namespaces: expected.value.config }, 'published as written, the install section left out');
      const first = Object.values(namespaces.namespaces)[0];
      assert.equal(Object.isFrozen(namespaces.namespaces) && Object.isFrozen(first), true);
    }
  }
  for (const [index, text] of [...accepted, ...refused].entries()) {
    const directory = join(root, `case-${index}`);
    mkdirSync(directory);
    writeFileSync(join(directory, ENTERPRISE_CONFIG_FILE), text);
    writeFileSync(join(directory, 'SHA256SUMS'), `${createHash('sha256').update(text).digest('hex')}  ${ENTERPRISE_CONFIG_FILE}\n`);
    const read = readEnterpriseConfigFile(directory);
    const expected = parseEnterpriseConfig(text);
    assert.equal(read.value !== undefined, expected.ok, JSON.stringify(text.slice(0, 60)));
    if (expected.ok) {
      assert.deepEqual({ config: read.value.config, install: read.value.install }, expected.value);
      assert.equal(Buffer.compare(read.bytes, Buffer.from(text)), 0);
    }
  }
});
