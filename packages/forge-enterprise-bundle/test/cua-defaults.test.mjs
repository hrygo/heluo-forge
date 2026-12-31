import assert from 'node:assert/strict';
import test from 'node:test';

import { CUA_PLUGIN, applyCuaDefaults } from '../src/cua-defaults.mjs';
import { apply as applyEnterpriseDefaults } from '../src/compaction-defaults.mjs';

const CUA_MACOS = '@deepseek-ai/dsh-cua-macos';
const CUA_WINDOWS = '@deepseek-ai/dsh-cua-windows';

function mountCuaOnly() {
  let listener;
  const ctx = {
    on(event, callback, options) {
      assert.equal(event, 'internal/config');
      assert.deepEqual(options, { global: true, prepend: true });
      listener = callback;
    },
  };
  applyCuaDefaults(ctx);
  return (name, settings, parentSharesEntry = false) => {
    const entry = { options: { name } };
    const parent = parentSharesEntry === null
      ? undefined
      : { fiber: { entry: parentSharesEntry ? entry : undefined } };
    return listener({ entry, parent }, () => settings);
  };
}

function mountFromCompactionDefaultsRow(rowConfig = { maxTokens: 12_000 }) {
  const listeners = [];
  const ctx = {
    on(event, callback, options) {
      assert.equal(event, 'internal/config');
      assert.deepEqual(options, { global: true, prepend: true });
      listeners.unshift(callback);
    },
  };
  applyEnterpriseDefaults(ctx, rowConfig);
  return (name, settings, parentSharesEntry = false) => {
    const entry = { options: { name } };
    const parent = parentSharesEntry === null
      ? undefined
      : { fiber: { entry: parentSharesEntry ? entry : undefined } };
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

test('无显式配置时为 ui-cua 补 enabled: false，为原生 provider 补 blockSystemInput: true', () => {
  const configure = mountCuaOnly();
  assert.deepEqual(configure(CUA_PLUGIN, {}), { enabled: false });
  assert.deepEqual(configure(CUA_MACOS, { agentPreset: 'ptc' }), {
    agentPreset: 'ptc',
    blockSystemInput: true,
  });
  assert.deepEqual(configure(CUA_WINDOWS, { agentPreset: 'ptc' }), {
    agentPreset: 'ptc',
    blockSystemInput: true,
  });
});

test('用户显式启用 ui-cua.enabled: true 时原样保留，且原生 provider 仍默认阻止系统输入', () => {
  const configure = mountFromCompactionDefaultsRow({ maxTokens: 12_000 });
  const userUiConfig = Object.freeze({ enabled: true, customFlag: 'keep-me' });
  const resolvedUi = configure(CUA_PLUGIN, userUiConfig);
  assert.equal(resolvedUi, userUiConfig);
  assert.deepEqual(resolvedUi, { enabled: true, customFlag: 'keep-me' });

  const providerConfig = Object.freeze({ agentPreset: 'ptc', helperPath: '/opt/cua-helper' });
  assert.deepEqual(configure(CUA_MACOS, providerConfig), {
    agentPreset: 'ptc',
    helperPath: '/opt/cua-helper',
    blockSystemInput: true,
  });
});

test('管理员在原生 provider 显式配置 blockSystemInput: false 时按受控例外保留', () => {
  const configure = mountCuaOnly();
  const macOverride = Object.freeze({
    agentPreset: 'ptc',
    blockSystemInput: false,
    requireSystemInputApproval: true,
  });
  const winOverride = Object.freeze({
    agentPreset: 'ptc',
    blockSystemInput: false,
    timeoutMs: 15_000,
  });
  assert.equal(configure(CUA_MACOS, macOverride), macOverride);
  assert.equal(configure(CUA_WINDOWS, winOverride), winOverride);
});

test('不匹配插件名或同一 Loader entry 的子 fiber 时保持原引用不生效', () => {
  const configure = mountCuaOnly();
  const otherProvider = Object.freeze({ agentPreset: 'ptc' });
  assert.equal(configure('@deepseek-ai/dsh-cua-animations', otherProvider), otherProvider);
  assert.equal(configure('@deepseek-ai/dsh-app-cast', otherProvider), otherProvider);
  assert.equal(configure('@deepseek-ai/dsh-computer-use', otherProvider), otherProvider);

  const rootSettings = Object.freeze({});
  assert.equal(configure(CUA_PLUGIN, rootSettings, true), rootSettings);
  assert.equal(configure(CUA_MACOS, rootSettings, true), rootSettings);
});
