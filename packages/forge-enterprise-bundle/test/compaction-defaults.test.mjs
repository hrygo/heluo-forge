import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { apply } from '../src/compaction-defaults.mjs';

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
const compactionPlugin = /^- id: compaction-basic\n {2}name: '([^']+)'$/mu.exec(patch)?.[1];
assert.ok(compactionPlugin, 'the compaction patch has a package name guard');
const defaults = { maxTokens: 12_000 };

function mount(config) {
  const listeners = [];
  const ctx = {
    on(event, callback, options) {
      assert.equal(event, 'internal/config');
      assert.equal(options?.global, true);
      if (options?.prepend) listeners.unshift(callback);
      else listeners.push(callback);
    },
  };
  apply(ctx, config);
  return (name, settings, parentEntry = false) => {
    const entry = { options: { name } };
    const parent = parentEntry === null ? undefined : { fiber: { entry: parentEntry ? entry : undefined } };
    const fiber = { entry, parent };
    let index = 0;
    const dispatch = () => {
      if (index >= listeners.length) return settings;
      const fn = listeners[index++];
      return fn(fiber, dispatch);
    };
    return dispatch();
  };
}

test('仅在顶层 maxTokens 未设置时补 12000，不注入顶层 minSummaryTokens/headroomTokens 等 0.4 默认字段', () => {
  const configure = mount(defaults);
  assert.deepEqual(configure(compactionPlugin, {}), { maxTokens: 12_000 });
  assert.deepEqual(configure(compactionPlugin, { headroomTokens: 40_000 }), {
    headroomTokens: 40_000,
    maxTokens: 12_000,
  });
  assert.deepEqual(configure(compactionPlugin, { maxTokens: 7_000 }), { maxTokens: 7_000 });
  assert.deepEqual(configure(compactionPlugin, {}, null), { maxTokens: 12_000 });
});

test('对未显式设置 minSummaryTokens 的 modelPolicies 按有效 headroom 与有效 maxTokens 推导最小摘要下限且复制数组', () => {
  const configure = mount(defaults);
  const lowHeadroomPolicy = Object.freeze({
    provider: 'corp-gateway',
    model: 'small-headroom',
    headroomTokens: 12_000,
  });
  const largeCapPolicy = Object.freeze({
    provider: 'corp-gateway',
    model: 'custom-cap',
    headroomTokens: 32_768,
    maxTokens: 20_000,
  });
  const explicitMinPolicy = Object.freeze({
    provider: 'corp-gateway',
    model: 'explicit-min',
    headroomTokens: 12_000,
    minSummaryTokens: 8_000,
  });
  const unsolvableZeroHeadroomPolicy = Object.freeze({
    provider: 'corp-gateway',
    model: 'zero-headroom',
    headroomTokens: 1,
  });
  const inputPolicies = Object.freeze([
    lowHeadroomPolicy,
    largeCapPolicy,
    explicitMinPolicy,
    unsolvableZeroHeadroomPolicy,
  ]);
  const settings = Object.freeze({ thresholdRatio: 0.85, modelPolicies: inputPolicies, auto: false });

  const resolved = configure(compactionPlugin, settings);
  assert.notEqual(resolved.modelPolicies, inputPolicies);
  assert.notEqual(resolved.modelPolicies[0], lowHeadroomPolicy);
  assert.deepEqual(resolved, {
    thresholdRatio: 0.85,
    maxTokens: 12_000,
    auto: false,
    modelPolicies: [
      {
        provider: 'corp-gateway',
        model: 'small-headroom',
        headroomTokens: 12_000,
        // min(min(16384, 12000), floor(3 * 12000 / 4)) = 9000
        minSummaryTokens: 9_000,
      },
      {
        provider: 'corp-gateway',
        model: 'custom-cap',
        headroomTokens: 32_768,
        maxTokens: 20_000,
        // min(min(16384, 20000), floor(3 * 32768 / 4)) = 16384
        minSummaryTokens: 16_384,
      },
      {
        provider: 'corp-gateway',
        model: 'explicit-min',
        headroomTokens: 12_000,
        minSummaryTokens: 8_000,
      },
      {
        provider: 'corp-gateway',
        model: 'zero-headroom',
        headroomTokens: 1,
      },
    ],
  });

  // 幂等性：再次通过钩子结果不变，仍不共享数组或元素引用
  const secondPass = configure(compactionPlugin, resolved);
  assert.deepEqual(secondPass, resolved);
  assert.notEqual(secondPass.modelPolicies, resolved.modelPolicies);
});

test('顶层用户显式配置 minSummaryTokens 时不执行 policy 缺省补齐，保留宿主继承规则', () => {
  const configure = mount(defaults);
  const input = Object.freeze({
    minSummaryTokens: 6_000,
    headroomTokens: 24_000,
    modelPolicies: [Object.freeze({ provider: 'corp-gateway', model: 'm1', headroomTokens: 12_000 })],
  });
  const resolved = configure(compactionPlugin, input);
  assert.deepEqual(resolved, {
    minSummaryTokens: 6_000,
    headroomTokens: 24_000,
    maxTokens: 12_000,
    modelPolicies: [{ provider: 'corp-gateway', model: 'm1', headroomTokens: 12_000 }],
  });
  assert.notEqual(resolved.modelPolicies, input.modelPolicies);
});

test('其他插件与同一 compaction entry 的子 fiber 保持不变，且同钩子行一并装配 CUA 默认值', () => {
  const configure = mount(defaults);
  const settings = Object.freeze({});
  assert.equal(configure('@deepseek-ai/dsh-token-meter', settings), settings);
  assert.equal(configure(compactionPlugin, settings, true), settings);
  assert.deepEqual(configure('@deepseek-ai/dsh-cua', {}), { enabled: false });
  assert.deepEqual(configure('@deepseek-ai/dsh-cua-macos', {}), { blockSystemInput: true });
});

test('未传默认 maxTokens 时不改写无策略配置，非法 maxTokens 在注册钩子前直接抛错', () => {
  const settings = Object.freeze({});
  assert.equal(mount({})(compactionPlugin, settings), settings);

  const ctx = { on: () => assert.fail('invalid budget installed a config hook') };
  for (const value of [-1, 0, 1.5, '12000', null]) {
    assert.throws(() => apply(ctx, { maxTokens: value }), /maxTokens must be a positive integer/u);
  }
  assert.deepEqual(mount({ maxTokens: 1 })(compactionPlugin, {}), { maxTokens: 1 });
});
