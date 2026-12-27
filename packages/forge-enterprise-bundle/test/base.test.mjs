import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { mountEnterpriseBase, waitForCompactionDefaults } from '../src/base.mjs';
import { readEnterpriseNamespaces } from '../src/namespaces.mjs';
import { PROFILE_ENTERPRISE_CONFIG_FILE } from '@heluo/forge-core-iam/enterprise-config';
import { NETWORK_ZONE_RECORD_FILE } from '../src/network.mjs';

const BASE = '@heluo/forge-enterprise-bundle';
const SERVICE = 'forgeEnterpriseBase';
const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRIES = Object.freeze({ dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' });
const RECORD = JSON.stringify({ schema: 1, zone: 'office', entries: ENTRIES, detectedAt: '2026-12-10T00:00:00.000Z' });
const UNDETERMINED = { zone: null, source: 'none', entries: null, entry: null };

/**
 * A minimal profile that selects this very package: its node_modules entry is a link to the
 * real package directory, which is how the admission check recognises the running base.
 */
function selectedProfile(t, { record, admitted = true, enterpriseConfig } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-enterprise-mount-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scope = join(dir, 'node_modules', '@heluo');
  mkdirSync(scope, { recursive: true });
  symlinkSync(packageDir, join(scope, 'forge-enterprise-bundle'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    dsh: { profile: { bundles: [BASE] } }, dependencies: { [BASE]: '0.0.0' },
  }));
  if (record !== undefined) writeFileSync(join(dir, NETWORK_ZONE_RECORD_FILE), record);
  if (enterpriseConfig !== undefined) writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), enterpriseConfig);
  const provided = new Map();
  // What the base writes to the console's error stream while it mounts.
  const errors = [];
  const consoleError = console.error;
  console.error = (line) => errors.push(String(line));
  t.after(() => { console.error = consoleError; });
  const ctx = {
    profileContext: { name: 'web', dir },
    credentials: {},
    'iam-atomic-store': { verify: () => admitted },
    provide: (name, value) => provided.set(name, value),
  };
  return { ctx, provided, errors, dir };
}

const onlyObject = (provided) => {
  // The one object downstream sees: its plain name and its versioned name, nothing beside them.
  assert.deepEqual([...provided.keys()].sort(), [SERVICE, `${SERVICE}@${provided.get(SERVICE).version}`].sort(), 'the base publishes this one object under its two names only');
  assert.equal(provided.get(`${SERVICE}@${provided.get(SERVICE).version}`), provided.get(SERVICE), 'the versioned name is the same object');
  return provided.get(SERVICE);
};

test('base admission: one object carries the identity fields, the network zone, and deps', (t) => {
  const { ctx, provided } = selectedProfile(t, { record: RECORD });
  mountEnterpriseBase(ctx);
  const base = onlyObject(provided);
  assert.deepEqual(Object.keys(base), ['contractVersion', 'packageName', 'version', 'profile', 'network', 'deps'], 'identity fields, network zone, then deps');
  assert.equal(base.contractVersion, 1);
  assert.equal(base.packageName, BASE);
  assert.equal(base.profile, 'web');
  assert.equal(Object.isFrozen(base), true);
  assert.deepEqual(base.network, { zone: 'office', source: 'install', entries: ENTRIES, entry: ENTRIES.office });
  assert.equal(Object.isFrozen(base.network), true);
  assert.deepEqual(Object.keys(base.deps), ['resolve', 'onChanged', 'install']);
  assert.equal(Object.isFrozen(base.deps), true);
});

test('base admission: the network zone names the entry of the recorded zone and is undetermined without a usable record', (t) => {
  const dev = selectedProfile(t, { record: JSON.stringify({ schema: 1, zone: 'dev', entries: ENTRIES, detectedAt: '2026-12-10T00:00:00.000Z' }) });
  mountEnterpriseBase(dev.ctx);
  assert.equal(onlyObject(dev.provided).network.entry, ENTRIES.dev, 'the entry follows the recorded zone');

  const absent = selectedProfile(t);
  mountEnterpriseBase(absent.ctx);
  assert.deepEqual(onlyObject(absent.provided).network, UNDETERMINED);

  const untrusted = selectedProfile(t, { record: JSON.stringify({ schema: 1, zone: 'office', entries: { ...ENTRIES, office: 'http://devopsbg.corp.example/dop' }, detectedAt: '2026-12-10T00:00:00.000Z' }) });
  mountEnterpriseBase(untrusted.ctx);
  assert.deepEqual(onlyObject(untrusted.provided).network, { zone: null, source: 'invalid', entries: null, entry: null }, 'an entry that is not an origin withholds both zone and entry');
});

const NAMESPACES = Object.freeze({
  iam: { authMode: 'confidential', clientId: 'dsh-desktop', scopes: ['openid'], managedModels: { baseURL: 'https://gw.corp.example/v1' } },
  desktop: { update: { feedUrl: 'https://update.corp.example/feed' } },
  xiaoyuan: { botName: 'corp-helper' },
});
const enterpriseFile = (extra = {}) => JSON.stringify({
  schema: 'heluo-enterprise-config/1', config: NAMESPACES, install: { networkZones: { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' } }, ...extra,
});

test("base admission: each namespace of the profile's unified configuration file is one field of the same object, published as it is and frozen", (t) => {
  const { ctx, provided, errors } = selectedProfile(t, { enterpriseConfig: enterpriseFile() });
  mountEnterpriseBase(ctx);
  const base = onlyObject(provided);
  // The identity fields, the network zone, deps, then every namespace in the file's order.
  assert.deepEqual(Object.keys(base), ['contractVersion', 'packageName', 'version', 'profile', 'network', 'deps', ...Object.keys(NAMESPACES)]);
  for (const [name, section] of Object.entries(NAMESPACES)) {
    assert.deepEqual(base[name], section, name);
    assert.equal(Object.isFrozen(base[name]), true, `${name} is frozen`);
  }
  // Frozen all the way down: an extension cannot edit what every other extension reads.
  assert.equal(Object.isFrozen(base.iam.scopes), true);
  assert.equal(Object.isFrozen(base.iam.managedModels), true);
  assert.equal(Object.isFrozen(base.desktop.update), true);
  // The installer's section is not an extension's to read.
  assert.equal(Object.hasOwn(base, 'install'), false);
  assert.equal(Object.hasOwn(base, 'networkZones'), false);
  // The network zone still comes from the installer's record, not from the file.
  assert.deepEqual(base.network, UNDETERMINED);
  assert.deepEqual(errors, []);
});

test('base admission: a file that cannot be trusted withholds every namespace and says why without a value', (t) => {
  for (const [text, reason] of [
    ['{not json', 'invalid'],
    [JSON.stringify({ schema: 'heluo-enterprise-config/2', config: NAMESPACES }), 'schema'],
    [JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { ...NAMESPACES, network: { zone: 'dev' } } }), 'namespace'],
    [JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { ...NAMESPACES, deps: {} } }), 'namespace'],
    [JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { ...NAMESPACES, iam: 'confidential' } }), 'invalid'],
  ]) {
    const { ctx, provided, errors } = selectedProfile(t, { enterpriseConfig: text });
    mountEnterpriseBase(ctx);
    const base = onlyObject(provided);
    assert.deepEqual(Object.keys(base), ['contractVersion', 'packageName', 'version', 'profile', 'network', 'deps'], text.slice(0, 50));
    // One line on the console, which the Host prints while it starts.
    assert.equal(errors.length, 1, text.slice(0, 50));
    assert.equal(errors[0], `forge-enterprise-base: ENTERPRISE_CONFIG_INVALID: ${PROFILE_ENTERPRISE_CONFIG_FILE} in the profile is not well-formed (${reason}); no namespace is published`, text.slice(0, 50));
  }
  // Something else in the file's place is not a file that can be trusted.
  const notAFile = selectedProfile(t);
  mkdirSync(join(notAFile.dir, PROFILE_ENTERPRISE_CONFIG_FILE));
  mountEnterpriseBase(notAFile.ctx);
  assert.deepEqual(Object.keys(onlyObject(notAFile.provided)), ['contractVersion', 'packageName', 'version', 'profile', 'network', 'deps']);
  assert.equal(notAFile.errors[0], `forge-enterprise-base: ENTERPRISE_CONFIG_INVALID: ${PROFILE_ENTERPRISE_CONFIG_FILE} in the profile is not well-formed (not-regular-file); no namespace is published`);
  // A profile without the file is the public edition: identity fields, network zone, and deps.
  const bare = selectedProfile(t);
  mountEnterpriseBase(bare.ctx);
  assert.deepEqual(Object.keys(onlyObject(bare.provided)), ['contractVersion', 'packageName', 'version', 'profile', 'network', 'deps']);
  assert.deepEqual(bare.errors, []);
});

test('the namespace reader tells absent, invalid and published apart', (t) => {
  const { dir } = selectedProfile(t);
  assert.deepEqual(readEnterpriseNamespaces(dir), { status: 'absent' });
  assert.deepEqual(readEnterpriseNamespaces(''), { status: 'absent' });
  mkdirSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE));
  assert.deepEqual(readEnterpriseNamespaces(dir), { status: 'invalid', reason: 'not-regular-file' });
  rmSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), { recursive: true });
  writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), enterpriseFile());
  const read = readEnterpriseNamespaces(dir);
  assert.equal(read.status, 'ok');
  assert.deepEqual(read.namespaces, NAMESPACES);
  assert.equal(Object.isFrozen(read.namespaces) && Object.isFrozen(read.namespaces.iam.scopes), true);
  assert.equal(Object.hasOwn(read.namespaces, 'install'), false);
});

test('base admission: when the gate refuses, nothing is published', (t) => {
  const refused = selectedProfile(t, { record: RECORD, admitted: false });
  mountEnterpriseBase(refused.ctx);
  assert.equal(refused.provided.size, 0);
});

test('base readiness waits for the sibling compaction defaults hook', async () => {
  const order = [];
  const activated = { async await() { order.push('await'); } };
  const entry = {
    options: { id: 'heluo-compaction-defaults' },
    disabled: false,
    async init() { order.push('init'); this.fiber = activated; },
  };
  await waitForCompactionDefaults({ loader: { entries: () => [entry] } });
  assert.equal(entry.fiber, activated);
  assert.deepEqual(order, ['init', 'await']);

  // The Loader's refresh() skips an entry that already has a fiber, but init()
  // has no such guard. Calling it again would create a second fiber that the
  // Loader no longer tracks.
  order.length = 0;
  await waitForCompactionDefaults({ loader: { entries: () => [entry] } });
  assert.deepEqual(order, ['await'], 'must not reinitialize an existing Loader fiber');

  // Disabled defaults leave the host budget: the base must not wait for a hook that will not register.
  const disabled = { ...entry, disabled: true, async init() { order.push('disabled-init'); } };
  order.length = 0;
  await waitForCompactionDefaults({ loader: { entries: () => [disabled] } });
  assert.deepEqual(order, [], 'a disabled row is skipped');

  // An invalid row fails activation after the Loader reports it; the base still publishes and the engine falls back.
  const invalid = { ...entry, init: undefined, fiber: { async await() { throw new Error('invalid budget'); } } };
  await waitForCompactionDefaults({ loader: { entries: () => [invalid] } });

  // A different loader/profile without the row is not an error.
  await waitForCompactionDefaults({ loader: { entries: () => [] } });
  await waitForCompactionDefaults({});
});

test('base admission: a failing telemetry mount never withholds the base from other plugins', (t) => {
  const { ctx, provided, errors } = selectedProfile(t, { record: RECORD });
  ctx.profileContext.name = 'heluo-desktop';
  // The desktop shell's IPC shape is what activates telemetry.
  const connected = process.connected;
  const desktop = process.env.HELUO_IAM_DESKTOP;
  process.connected = true;
  process.env.HELUO_IAM_DESKTOP = '1';
  t.after(() => {
    process.connected = connected;
    if (desktop === undefined) delete process.env.HELUO_IAM_DESKTOP;
    else process.env.HELUO_IAM_DESKTOP = desktop;
  });
  // Telemetry calls ctx.inject during its mount; a broken host hook must not abort the base.
  ctx.inject = () => { throw new Error('broken telemetry hook'); };
  assert.doesNotThrow(() => mountEnterpriseBase(ctx));
  const base = onlyObject(provided);
  assert.equal(base.profile, 'heluo-desktop');
  assert.deepEqual(Object.keys(base), ['contractVersion', 'packageName', 'version', 'profile', 'network', 'deps']);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /TELEMETRY_MOUNT_FAILED/u);
});
