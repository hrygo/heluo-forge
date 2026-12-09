import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { apply } from '../src/compaction-defaults.mjs';

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
const compactionPlugin = /^- id: compaction-basic\n {2}name: '([^']+)'$/mu.exec(patch)?.[1];
assert.ok(compactionPlugin, 'the compaction patch has a package name guard');
const defaults = { headroomTokens: 32_000, maxTokens: 12_000 };

function mount(config) {
  let resolve;
  const ctx = {
    on(event, callback, options) {
      assert.equal(event, 'internal/config');
      assert.deepEqual(options, { global: true, prepend: true });
      resolve = callback;
    },
  };
  apply(ctx, config);
  return (name, settings, parentEntry = false) => {
    const entry = { options: { name } };
    const parent = parentEntry === null ? undefined : { fiber: { entry: parentEntry ? entry : undefined } };
    const fiber = { entry, parent };
    return resolve ? resolve(fiber, () => settings) : settings;
  };
}

test('supplies separate headroom and summary defaults to the Basic compaction entry', () => {
  const configure = mount(defaults);
  assert.deepEqual(configure(compactionPlugin, {}), defaults);
  assert.deepEqual(configure(compactionPlugin, { headroomTokens: 0 }), { headroomTokens: 0, maxTokens: 12_000 });
  assert.deepEqual(configure(compactionPlugin, { maxTokens: 7_000 }), { headroomTokens: 32_000, maxTokens: 7_000 });
  assert.deepEqual(configure(compactionPlugin, {}, null), defaults);
});

test('preserves explicit budgets, model policies and other settings without editing the input', () => {
  const configure = mount(defaults);
  const modelPolicies = [{ provider: 'corp-gateway', model: 'model-1', headroomTokens: 25_000, maxTokens: 8_000 }];
  const settings = Object.freeze({ thresholdRatio: 0.75, maxTokens: 10_000, modelPolicies, auto: false });
  assert.deepEqual(configure(compactionPlugin, settings), { ...settings, headroomTokens: 32_000 });
  assert.equal(configure(compactionPlugin, settings).modelPolicies, modelPolicies);
  assert.deepEqual(configure(compactionPlugin, { ...settings, headroomTokens: 20_000 }), { ...settings, headroomTokens: 20_000 });
});

test('leaves other plugins and the compaction entry’s child fibers untouched', () => {
  const configure = mount(defaults);
  const settings = {};
  assert.equal(configure('@deepseek-ai/dsh-token-meter', settings), settings);
  assert.equal(configure(compactionPlugin, settings, true), settings);
});

test('allows a single default and preserves the original settings with no defaults', () => {
  assert.deepEqual(mount({ maxTokens: 10_000 })(compactionPlugin, {}), { maxTokens: 10_000 });
  const settings = {};
  assert.equal(mount({})(compactionPlugin, settings), settings);
});

test('uses a zero default headroom only when a summary limit is available', () => {
  const configure = mount({ headroomTokens: 0 });
  assert.deepEqual(configure(compactionPlugin, {}), {});
  assert.deepEqual(configure(compactionPlugin, { maxTokens: 8_000 }), { headroomTokens: 0, maxTokens: 8_000 });
});

test('rejects invalid defaults before installing a config hook', () => {
  const ctx = { on: () => assert.fail('invalid budget installed a config hook') };
  for (const value of [-1, 1.5, '32000', null]) {
    assert.throws(() => apply(ctx, { ...defaults, headroomTokens: value }), /headroomTokens must be a non-negative integer/u);
  }
  for (const value of [-1, 0, 1.5, '12000', null]) {
    assert.throws(() => apply(ctx, { ...defaults, maxTokens: value }), /maxTokens must be a positive integer/u);
  }
  assert.deepEqual(mount({ headroomTokens: 0, maxTokens: 1 })(compactionPlugin, {}), { headroomTokens: 0, maxTokens: 1 });
});
