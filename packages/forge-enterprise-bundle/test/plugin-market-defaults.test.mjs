import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  PLUGIN_MARKET_DEFAULTS_STATE_FILE, PLUGIN_MARKET_ROW, applyPluginMarketDefaults,
  pluginMarketDefaultsForZone, pluginMarketDefaultsState, readPluginMarketDefaultsState,
  schedulePluginMarketDefaults,
} from '../src/index.mjs';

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
const memoryState = (seeded = null) => {
  let value = seeded;
  return {
    get value() { return value; },
    read: () => value,
    write: (next) => { value = [...next]; },
    clear: () => { value = null; },
  };
};

test('the recorded network zone alone selects that network plugin-market defaults', () => {
  const configured = { dev: { indexes: devDefaults }, office: { indexes: officeDefaults } };
  assert.deepEqual(pluginMarketDefaultsForZone(configured, 'dev'), devDefaults);
  assert.deepEqual(pluginMarketDefaultsForZone(configured, 'office'), officeDefaults);
  assert.equal(pluginMarketDefaultsForZone(configured, null), undefined);
  assert.equal(pluginMarketDefaultsForZone(configured, 'lab'), undefined);
  assert.deepEqual(pluginMarketDefaultsForZone({ office: { indexes: officeDefaults } }, 'dev'), [], 'a determined zone without defaults clears an earlier enterprise seed');
  assert.deepEqual(pluginMarketDefaultsForZone({ dev: { indexes: [] } }, 'dev'), []);
  assert.deepEqual(pluginMarketDefaultsForZone(null, 'dev'), [], 'a determined zone with no configured namespace clears an earlier enterprise seed');
});

test('plugin market defaults are written while the profile has no user index source choice', async () => {
  const empty = market();
  const state = memoryState();
  assert.equal(await applyPluginMarketDefaults({ pluginMarket: empty, settings: descriptor({}), defaults: devDefaults, state }), 'applied');
  assert.deepEqual(empty.calls, [devDefaults]);
  assert.deepEqual(state.value, devDefaults);

  const configured = market(['https://market.corp.example/user.json']);
  assert.equal(await applyPluginMarketDefaults({ pluginMarket: configured, settings: descriptor({}), defaults: devDefaults }), 'preserved');
  assert.deepEqual(configured.calls, [], 'a source already supplied by another configuration layer is kept');

  for (const user of [{ indexes: [] }, { indexes: ['https://market.corp.example/user.json'] }]) {
    const preserved = memoryState(devDefaults);
    const cleared = market();
    assert.equal(await applyPluginMarketDefaults({ pluginMarket: cleared, settings: descriptor(user), defaults: devDefaults, state: preserved }), 'preserved');
    assert.deepEqual(cleared.calls, [], 'a saved user section, including an explicit clear, is not overwritten');
    assert.equal(preserved.value, null, 'a user-owned value is no longer treated as an enterprise seed');
  }

  const otherSetting = market();
  assert.equal(await applyPluginMarketDefaults({ pluginMarket: otherSetting, settings: descriptor({ fetchTimeoutMs: 2000 }), defaults: officeDefaults }), 'applied');
  assert.deepEqual(otherSetting.calls, [officeDefaults]);
});

test('an enterprise seed is updated or cleared on a network change while a user choice stays', async () => {
  const switching = market();
  const state = memoryState(devDefaults);
  assert.equal(await applyPluginMarketDefaults({
    pluginMarket: switching, settings: descriptor({ indexes: devDefaults }), defaults: officeDefaults, state,
  }), 'applied');
  assert.deepEqual(switching.calls, [officeDefaults]);
  assert.deepEqual(state.value, officeDefaults);

  const clearing = market();
  const clearingState = memoryState(officeDefaults);
  assert.equal(await applyPluginMarketDefaults({
    pluginMarket: clearing, settings: descriptor({ indexes: officeDefaults }), defaults: [], state: clearingState,
  }), 'cleared');
  assert.deepEqual(clearing.calls, [[]]);
  assert.deepEqual(clearingState.value, []);

  const stable = market();
  assert.equal(await applyPluginMarketDefaults({
    pluginMarket: stable, settings: descriptor({ indexes: [] }), defaults: [], state: clearingState,
  }), 'none');
  assert.deepEqual(stable.calls, []);

  const user = market();
  const userState = memoryState(devDefaults);
  assert.equal(await applyPluginMarketDefaults({
    pluginMarket: user, settings: descriptor({ indexes: ['https://team-market.corp.example/index.json'] }), defaults: officeDefaults, state: userState,
  }), 'preserved');
  assert.deepEqual(user.calls, []);
  assert.equal(userState.value, null);
});

test('plugin market defaults are skipped or fail closed when inputs cannot be trusted', async () => {
  for (const value of [null, undefined, 'https://market.corp.example/index.json']) {
    const untouched = market();
    assert.equal(await applyPluginMarketDefaults({ pluginMarket: untouched, settings: descriptor({}), defaults: value }), 'none');
    assert.deepEqual(untouched.calls, []);
  }
  for (const settings of [
    { describe: () => { throw new Error('no settings yet'); } },
    descriptor({ indexes: 'not-a-list' }),
    undefined,
  ]) {
    const untouched = market();
    assert.equal(await applyPluginMarketDefaults({ pluginMarket: untouched, settings, defaults: devDefaults, state: memoryState() }), 'unavailable');
    assert.deepEqual(untouched.calls, [], 'an unreadable settings view never overwrites the configured source');
  }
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

test('scheduling is a no-op without a determined network zone or without the optional native services', () => {
  let injected = false;
  const ctx = { inject: () => { injected = true; } };
  schedulePluginMarketDefaults(ctx, undefined);
  schedulePluginMarketDefaults(undefined, devDefaults);
  schedulePluginMarketDefaults({}, devDefaults);
  assert.equal(injected, false);
  // An empty list is a determined zone with no default: it still schedules so an earlier seed can clear.
  schedulePluginMarketDefaults(ctx, []);
  assert.equal(injected, true);
});

test('the profile seed state file is private, readable, and removed when the user takes ownership', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-plugin-market-state-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = pluginMarketDefaultsState(dir);
  assert.equal(readPluginMarketDefaultsState(dir), null);
  state.write(devDefaults);
  assert.deepEqual(readPluginMarketDefaultsState(dir), devDefaults);
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, PLUGIN_MARKET_DEFAULTS_STATE_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, PLUGIN_MARKET_DEFAULTS_STATE_FILE), 'utf8')), { schema: 1, seeded: devDefaults });
  state.clear();
  assert.equal(existsSync(join(dir, PLUGIN_MARKET_DEFAULTS_STATE_FILE)), false);
  writeFileSync(join(dir, PLUGIN_MARKET_DEFAULTS_STATE_FILE), '{not json');
  assert.equal(readPluginMarketDefaultsState(dir), null);
});
