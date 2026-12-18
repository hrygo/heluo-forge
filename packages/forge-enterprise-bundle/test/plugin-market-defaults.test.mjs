import assert from 'node:assert/strict';
import test from 'node:test';

import { applyPluginMarketDefaults, PLUGIN_MARKET_ROW, pluginMarketDefaultsForZone, schedulePluginMarketDefaults } from '../src/index.mjs';

const devDefaults = ['https://market-dev.corp.example/index.json'];
const officeDefaults = ['https://market-office.corp.example/index.json'];
const descriptor = (user) => ({ describe: () => [{ ns: PLUGIN_MARKET_ROW, user }] });
const market = (configured = []) => {
  const calls = [];
  return {
    calls,
    listIndexes: () => configured.map((url) => ({ url })),
    setIndexes: async (urls) => { calls.push(urls); },
  };
};

test('the recorded network zone alone selects that network plugin-market defaults', () => {
  const configured = { dev: { indexes: devDefaults }, office: { indexes: officeDefaults } };
  assert.deepEqual(pluginMarketDefaultsForZone(configured, 'dev'), devDefaults);
  assert.deepEqual(pluginMarketDefaultsForZone(configured, 'office'), officeDefaults);
  assert.equal(pluginMarketDefaultsForZone(configured, null), undefined);
  assert.equal(pluginMarketDefaultsForZone(configured, 'lab'), undefined);
  assert.equal(pluginMarketDefaultsForZone({ office: { indexes: officeDefaults } }, 'dev'), undefined);
  assert.equal(pluginMarketDefaultsForZone({ dev: { indexes: [] } }, 'dev'), undefined);
  assert.equal(pluginMarketDefaultsForZone(null, 'dev'), undefined);
});

test('plugin market defaults are written only while the profile has chosen no index source', async () => {
  const empty = market();
  assert.equal(await applyPluginMarketDefaults({ pluginMarket: empty, settings: descriptor({}), defaults: devDefaults }), 'applied');
  assert.deepEqual(empty.calls, [devDefaults]);

  const configured = market(['https://market.corp.example/user.json']);
  assert.equal(await applyPluginMarketDefaults({ pluginMarket: configured, settings: descriptor({}), defaults: devDefaults }), 'preserved');
  assert.deepEqual(configured.calls, []);

  for (const user of [{ indexes: [] }, { indexes: ['https://market.corp.example/user.json'] }]) {
    const cleared = market();
    assert.equal(await applyPluginMarketDefaults({ pluginMarket: cleared, settings: descriptor(user), defaults: devDefaults }), 'preserved');
    assert.deepEqual(cleared.calls, [], 'a saved user section, including an explicit clear, is not overwritten');
  }

  const otherSetting = market();
  assert.equal(await applyPluginMarketDefaults({ pluginMarket: otherSetting, settings: descriptor({ fetchTimeoutMs: 2000 }), defaults: officeDefaults }), 'applied');
  assert.deepEqual(otherSetting.calls, [officeDefaults]);
});

test('plugin market defaults are skipped when the namespace is empty or the settings view fails open safely', async () => {
  for (const value of [null, [], undefined]) {
    const untouched = market();
    assert.equal(await applyPluginMarketDefaults({ pluginMarket: untouched, settings: descriptor({}), defaults: value }), 'none');
    assert.deepEqual(untouched.calls, []);
  }
  const throwing = { describe: () => { throw new Error('no settings yet'); } };
  const empty = market();
  assert.equal(await applyPluginMarketDefaults({ pluginMarket: empty, settings: throwing, defaults: devDefaults }), 'applied');
  const configured = market(['https://market.corp.example/user.json']);
  assert.equal(await applyPluginMarketDefaults({ pluginMarket: configured, settings: throwing, defaults: devDefaults }), 'preserved');
});

test('the base schedules the selected defaults once pluginMarket and settings are active', async () => {
  const calls = [];
  const scope = {
    pluginMarket: { listIndexes: () => [], setIndexes: async (urls) => { calls.push(urls); await new Promise(setImmediate); } },
    settings: descriptor({}),
  };
  let injected;
  schedulePluginMarketDefaults({
    inject: (names, callback) => { injected = { names, callback }; },
  }, devDefaults);
  assert.deepEqual(injected.names, ['pluginMarket', 'settings']);
  injected.callback(scope);
  await new Promise(setImmediate);
  assert.deepEqual(calls, [devDefaults]);
});

test('scheduling is a no-op without configured defaults or without the optional native services', () => {
  let injected = false;
  const ctx = { inject: () => { injected = true; } };
  schedulePluginMarketDefaults(ctx, undefined);
  schedulePluginMarketDefaults(ctx, []);
  schedulePluginMarketDefaults(undefined, devDefaults);
  schedulePluginMarketDefaults({}, devDefaults);
  assert.equal(injected, false);
});
