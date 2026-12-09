import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { mountEnterpriseBase } from '../src/base.mjs';
import { NETWORK_ZONE_RECORD_FILE, NETWORK_ZONE_SERVICE } from '../src/network.mjs';

const BASE = '@heluo/forge-enterprise-bundle';
const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRIES = Object.freeze({ dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' });
const RECORD = JSON.stringify({ schema: 1, zone: 'office', entries: ENTRIES, detectedAt: '2026-12-10T00:00:00.000Z' });
const UNDETERMINED = { zone: null, source: 'none', entries: null, entry: null };

/**
 * A minimal profile that selects this very package: its node_modules entry is a link to the
 * real package directory, which is how the admission check recognises the running base.
 */
function selectedProfile(t, { record, admitted = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-enterprise-mount-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scope = join(dir, 'node_modules', '@heluo');
  mkdirSync(scope, { recursive: true });
  symlinkSync(packageDir, join(scope, 'forge-enterprise-bundle'), process.platform === 'win32' ? 'junction' : 'dir');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    dsh: { profile: { bundles: [BASE] } }, dependencies: { [BASE]: '0.0.0' },
  }));
  if (record !== undefined) writeFileSync(join(dir, NETWORK_ZONE_RECORD_FILE), record);
  const provided = new Map();
  const ctx = {
    profileContext: { name: 'web', dir },
    credentials: {},
    'iam-atomic-store': { verify: () => admitted },
    provide: (name, value) => provided.set(name, value),
  };
  return { ctx, provided };
}

test('base admission: the admission object keeps its four identity fields and the network zone is published as its own service', (t) => {
  const { ctx, provided } = selectedProfile(t, { record: RECORD });
  mountEnterpriseBase(ctx);
  const base = provided.get('forgeEnterpriseBase');
  assert.deepEqual(Object.keys(base).sort(), ['contractVersion', 'packageName', 'profile', 'version'], 'the admission object carries identity only');
  assert.equal(base.packageName, BASE);
  assert.equal(base.profile, 'web');
  assert.equal(Object.isFrozen(base), true);
  assert.equal(provided.get(`forgeEnterpriseBase@${base.version}`), base, 'the versioned name is the same object');
  assert.deepEqual(provided.get(NETWORK_ZONE_SERVICE), { zone: 'office', source: 'install', entries: ENTRIES, entry: ENTRIES.office });
  assert.equal(Object.isFrozen(provided.get(NETWORK_ZONE_SERVICE)), true);
  assert.equal(provided.size, 3, 'nothing else is published');
});

test('base admission: the network zone service names the entry of the recorded zone and is undetermined without a usable record', (t) => {
  const dev = selectedProfile(t, { record: JSON.stringify({ schema: 1, zone: 'dev', entries: ENTRIES, detectedAt: '2026-12-10T00:00:00.000Z' }) });
  mountEnterpriseBase(dev.ctx);
  assert.equal(dev.provided.get(NETWORK_ZONE_SERVICE).entry, ENTRIES.dev, 'the entry follows the recorded zone');

  const absent = selectedProfile(t);
  mountEnterpriseBase(absent.ctx);
  assert.deepEqual(absent.provided.get(NETWORK_ZONE_SERVICE), UNDETERMINED);

  const untrusted = selectedProfile(t, { record: JSON.stringify({ schema: 1, zone: 'office', entries: { ...ENTRIES, office: 'http://devopsbg.corp.example/dop' }, detectedAt: '2026-12-10T00:00:00.000Z' }) });
  mountEnterpriseBase(untrusted.ctx);
  assert.deepEqual(untrusted.provided.get(NETWORK_ZONE_SERVICE), { zone: null, source: 'invalid', entries: null, entry: null }, 'an entry that is not an origin withholds both zone and entry');
});

test('base admission: when the gate refuses, neither the admission object nor the network zone is published', (t) => {
  const refused = selectedProfile(t, { record: RECORD, admitted: false });
  mountEnterpriseBase(refused.ctx);
  assert.equal(refused.provided.size, 0);
});
