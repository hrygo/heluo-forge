import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { PLUGIN_MARKET_BUNDLE } from '../scripts/init-enterprise-plugin.mjs';
import { NETWORK_ZONE_RECORD_FILE } from '../packages/forge-enterprise-bundle/src/network.mjs';

import {
  options, profileEnterpriseConfig, fileIam, unifiedFile, setup, namedRow,
} from './support/forge-enterprise-host-suite.mjs';

test('native Host: pluginMarket enterprise defaults follow a reclassified zone and clear when that zone has none', options, (t) => {
  const devUrl = 'https://market-dev.corp.example/index.json';
  const officeUrl = 'https://market-office.corp.example/index.json';
  const pluginMarket = { dev: { indexes: [devUrl] }, office: { indexes: [officeUrl] } };
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  const writeZone = (fx, zone) => writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone, entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const withMarket = (fx) => {
    const manifestPath = join(fx.dir, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dsh.profile.bundles.push(PLUGIN_MARKET_BUNDLE);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam: fileIam, pluginMarket }));
  };

  const fx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  withMarket(fx);
  writeZone(fx, 'dev');
  const first = fx.boot({ pluginMarket: { waitForSeeded: [devUrl] } });
  assert.deepEqual(first.pluginMarket.indexes, [devUrl], fx.output.stderr);
  assert.deepEqual(first.pluginMarket.seeded, [devUrl]);

  writeZone(fx, 'office');
  const switched = fx.boot({ pluginMarket: { waitForSeeded: [officeUrl] } });
  assert.deepEqual(switched.pluginMarket.indexes, [officeUrl], fx.output.stderr);
  assert.deepEqual(switched.pluginMarket.user.indexes, [officeUrl]);
  assert.deepEqual(switched.pluginMarket.seeded, [officeUrl], 'the enterprise seed follows the current network zone');

  writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam: fileIam, pluginMarket: { dev: { indexes: [devUrl] } } }));
  const cleared = fx.boot({ pluginMarket: { waitForSeeded: [] } });
  assert.deepEqual(cleared.pluginMarket.indexes, [], 'a zone without an enterprise default clears the earlier seed');
  assert.deepEqual(cleared.pluginMarket.user.indexes, []);
  assert.deepEqual(cleared.pluginMarket.seeded, []);
});

test('native Host: pluginMarket preserves a user saved source and an explicit clear across zone changes', options, (t) => {
  const devUrl = 'https://market-dev.corp.example/index.json';
  const officeUrl = 'https://market-office.corp.example/index.json';
  const userUrl = 'https://team-market.corp.example/index.json';
  const pluginMarket = { dev: { indexes: [devUrl] }, office: { indexes: [officeUrl] } };
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  const writeZone = (fx, zone) => writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone, entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const prepare = () => {
    const fx = setup(t, { installed: [], selected: [], basePatch: namedRow });
    const manifestPath = join(fx.dir, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dsh.profile.bundles.push(PLUGIN_MARKET_BUNDLE);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam: fileIam, pluginMarket }));
    writeZone(fx, 'dev');
    assert.deepEqual(fx.boot({ pluginMarket: { waitForSeeded: [devUrl] } }).pluginMarket.indexes, [devUrl]);
    return fx;
  };

  const custom = prepare();
  const saved = custom.boot({ setPluginMarketIndexes: [userUrl], pluginMarket: { waitForSeeded: [devUrl] } });
  assert.deepEqual(saved.pluginMarket.indexes, [userUrl]);
  writeZone(custom, 'office');
  const kept = custom.boot({ pluginMarket: { waitForSeeded: null } });
  assert.deepEqual(kept.pluginMarket.indexes, [userUrl], 'a user saved source survives both the zone change and the next boot');
  assert.deepEqual(kept.pluginMarket.user.indexes, [userUrl]);
  assert.equal(kept.pluginMarket.seeded, null);

  const explicitlyCleared = prepare();
  const cleared = explicitlyCleared.boot({ setPluginMarketIndexes: [], pluginMarket: { waitForSeeded: [devUrl] } });
  assert.deepEqual(cleared.pluginMarket.indexes, []);
  writeZone(explicitlyCleared, 'office');
  const stayedEmpty = explicitlyCleared.boot({ pluginMarket: { waitForSeeded: null } });
  assert.deepEqual(stayedEmpty.pluginMarket.indexes, [], 'an explicit user clear is not replaced by the new zone default');
  assert.deepEqual(stayedEmpty.pluginMarket.user.indexes, []);
  assert.equal(stayedEmpty.pluginMarket.seeded, null);
});
