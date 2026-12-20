import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { PLUGIN_MARKET_BUNDLE } from '../scripts/init-enterprise-plugin.mjs';
import { NETWORK_ZONE_RECORD_FILE } from '../packages/forge-enterprise-bundle/src/network.mjs';

import {
  base, dsh, options, profileEnterpriseConfig, fileIam, unifiedFile, setup, namedRow,
} from './support/forge-enterprise-host-suite.mjs';

test('native Host: pluginMarket defaults follow the recorded dev zone and a saved source wins', options, (t) => {
  const fx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  const manifestPath = join(fx.dir, 'package.json');
  const withMarket = JSON.parse(readFileSync(manifestPath, 'utf8'));
  withMarket.dsh.profile.bundles.push(PLUGIN_MARKET_BUNDLE);
  writeFileSync(manifestPath, JSON.stringify(withMarket));
  const devUrl = 'https://market-dev.corp.example/index.json';
  const officeUrl = 'https://market-office.corp.example/index.json';
  const userUrl = 'https://team-market.corp.example/index.json';
  const pluginMarket = { dev: { indexes: [devUrl] }, office: { indexes: [officeUrl] } };
  writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam: fileIam, pluginMarket }));
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'dev', entries, detectedAt: '2026-12-08T00:00:00.000Z' }));

  const first = fx.boot({ pluginMarket: { waitForSeeded: [devUrl] } });
  assert.equal(first.before.base?.network?.zone, 'dev');
  assert.deepEqual(first.before.base?.pluginMarket, pluginMarket, 'the base publishes the configured per-network defaults as written');
  assert.deepEqual(first.pluginMarket.indexes, [devUrl], fx.output.stderr);
  assert.deepEqual(first.pluginMarket.user.indexes, [devUrl]);
  assert.deepEqual(first.pluginMarket.seeded, [devUrl]);

  // Saving another source through the market service is a user choice, not a value to replace on boot.
  const chosen = fx.boot({ pluginMarket: true, setPluginMarketIndexes: [userUrl] });
  assert.deepEqual(chosen.pluginMarket.indexes, [userUrl]);
  const kept = fx.boot({ pluginMarket: { waitForSeeded: null } });
  assert.deepEqual(kept.pluginMarket.indexes, [userUrl]);
  assert.equal(kept.pluginMarket.seeded, null);

  // An explicit empty list is a saved choice too: boot must not seed the defaults again.
  const cleared = fx.boot({ pluginMarket: true, setPluginMarketIndexes: [] });
  assert.deepEqual(cleared.pluginMarket.indexes, []);
  const stayedEmpty = fx.boot({ pluginMarket: true });
  assert.deepEqual(stayedEmpty.pluginMarket.indexes, []);
  assert.deepEqual(stayedEmpty.before.base?.pluginMarket, pluginMarket, 'the base still publishes both configured lists for a future reset');

  const dump = fx.dump();
  assert.match(dump, /id: plugin-market\b/u);
  assert.match(dump, /dsh-experimental-plugin-market-bundle/u);
});

test('native Host: pluginMarket defaults use the office list, and no default is seeded without a recorded zone', options, (t) => {
  const devUrl = 'https://market-dev.corp.example/index.json';
  const officeUrl = 'https://market-office.corp.example/index.json';
  const pluginMarket = { dev: { indexes: [devUrl] }, office: { indexes: [officeUrl] } };
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  const withMarket = (fx) => {
    const manifestPath = join(fx.dir, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dsh.profile.bundles.push(PLUGIN_MARKET_BUNDLE);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam: fileIam, pluginMarket }));
  };

  const officeFx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  withMarket(officeFx);
  writeFileSync(join(officeFx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'office', entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const office = officeFx.boot({ pluginMarket: { waitForSeeded: [officeUrl] } });
  assert.equal(office.before.base?.network?.zone, 'office');
  assert.deepEqual(office.pluginMarket.indexes, [officeUrl], officeFx.output.stderr);
  assert.deepEqual(office.pluginMarket.user.indexes, [officeUrl]);
  assert.deepEqual(office.pluginMarket.seeded, [officeUrl]);

  const undecidedFx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  withMarket(undecidedFx);
  const undecided = undecidedFx.boot({ pluginMarket: {} });
  assert.equal(undecided.before.base?.network?.zone, null);
  assert.deepEqual(undecided.before.base?.pluginMarket, pluginMarket, 'the base still publishes both configured lists');
  assert.deepEqual(undecided.pluginMarket.indexes, [], 'without a recorded network zone there is no network default to seed');
  assert.equal(undecided.pluginMarket.seeded, null);
});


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
