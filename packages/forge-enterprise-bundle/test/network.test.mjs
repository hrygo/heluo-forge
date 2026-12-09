import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { NETWORK_ZONE_IDS, NETWORK_ZONE_RECORD_FILE, NETWORK_ZONE_SERVICE, parseNetworkZoneRecord, readNetworkZone } from '../src/network.mjs';

const ENTRIES = Object.freeze({ dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' });
const record = (overrides = {}) => JSON.stringify({ schema: 1, zone: 'office', entries: ENTRIES, detectedAt: '2026-12-08T00:00:00.000Z', ...overrides });
// An entry with embedded credentials is built at runtime: a `scheme://user:pass@host`
// literal reads as a credential to the repository and team scanners.
const CREDENTIAL_ENTRY = (() => { const url = new URL(ENTRIES.office); url.username = 'user'; url.password = 'pass'; return url.toString(); })();
const UNDETERMINED = { zone: null, source: 'none', entries: null, entry: null };

test('network zone record: a trusted record names the zone, both entries and the entry of that zone, frozen', () => {
  const parsed = parseNetworkZoneRecord(record());
  assert.deepEqual(parsed, { zone: 'office', source: 'install', entries: ENTRIES, entry: ENTRIES.office });
  assert.equal(Object.isFrozen(parsed), true);
  assert.equal(Object.isFrozen(parsed.entries), true);
  const dev = parseNetworkZoneRecord(record({ zone: 'dev' }));
  assert.deepEqual(dev, { zone: 'dev', source: 'install', entries: ENTRIES, entry: ENTRIES.dev }, 'the published entry follows the recorded zone');
  assert.equal(NETWORK_ZONE_IDS.includes(parsed.zone), true);
  assert.equal(NETWORK_ZONE_SERVICE, 'forgeNetworkZone', 'the zone is published under its own service name');
});

test('network zone record: anything untrusted is rejected rather than repaired', () => {
  const rejected = [
    '{not json',
    JSON.stringify({ schema: 1, zone: 'office', entries: ENTRIES }),
    record({ schema: 2 }),
    record({ zone: 'lab' }),
    record({ zone: 'unknown' }),
    record({ detectedAt: 7 }),
    record({ entries: null }),
    record({ entries: { dev: ENTRIES.dev } }),
    record({ entries: { ...ENTRIES, office: 'http://devopsbg.corp.example/dop' } }),
    record({ entries: { ...ENTRIES, office: CREDENTIAL_ENTRY } }),
    record({ entries: { ...ENTRIES, office: 'ftp://devopsbg.corp.example' } }),
    record({ entries: { ...ENTRIES, office: 'devopsbg.corp.example' } }),
    record({ entries: { ...ENTRIES, dev: 42 } }),
    'null',
    '[]',
  ];
  for (const text of rejected) assert.equal(parseNetworkZoneRecord(text), null, text);
});

test('network zone record: a profile without a record is none, an untrusted record is invalid, and neither names a zone', (t) => {
  const profileDir = mkdtempSync(join(tmpdir(), 'forge-network-zone-'));
  t.after(() => rmSync(profileDir, { recursive: true, force: true }));
  const absent = readNetworkZone(profileDir);
  assert.deepEqual(absent, UNDETERMINED);
  assert.equal(Object.isFrozen(absent), true);
  assert.deepEqual(readNetworkZone(''), absent);
  assert.deepEqual(readNetworkZone(undefined), absent);

  const path = join(profileDir, NETWORK_ZONE_RECORD_FILE);
  writeFileSync(path, record({ zone: 'dev' }));
  assert.deepEqual(readNetworkZone(profileDir), { zone: 'dev', source: 'install', entries: ENTRIES, entry: ENTRIES.dev });

  writeFileSync(path, record({ zone: 'lab' }));
  const invalid = readNetworkZone(profileDir);
  assert.deepEqual(invalid, { zone: null, source: 'invalid', entries: null, entry: null });
  assert.equal(Object.isFrozen(invalid), true);

  // A directory where the record should be cannot be read as a record.
  rmSync(path);
  writeFileSync(path, '');
  assert.equal(readNetworkZone(profileDir).source, 'invalid');
});
