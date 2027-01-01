import assert from 'node:assert/strict';
import test from 'node:test';

import { CUA_PLUGIN, applyCuaDefaults } from '../src/cua-defaults.mjs';
import { apply as applyEnterpriseDefaults } from '../src/compaction-defaults.mjs';

const CUA_MACOS = '@deepseek-ai/dsh-cua-macos';
const CUA_WINDOWS = '@deepseek-ai/dsh-cua-windows';

const volatile = (value) => ({ get: () => value });

/**
 * Mirrors @deepseek-ai/cordis@4.3.0: EventsService registers its schema-validating
 * \`internal/config\` listener at Context construction. The listener calls next() first and
 * validates the returned candidate, so a prepended hook observes the already validated
 * config (dsh-cua fills enabled: true), while a non-prepended hook sees the raw input.
 */
function createConfigContext() {
  const listeners = [
    (fiber, next) => {
      const config = next();
      const name = fiber?.entry?.options?.name;
      if (name === CUA_PLUGIN) {
        return {
          ...config,
          enabled: volatile(config?.enabled ?? true),
          blockSystemInput: volatile(config?.blockSystemInput ?? false),
        };
      }
      if (name === CUA_MACOS || name === CUA_WINDOWS) return { ...config };
      return config;
    },
  ];
  return {
    ctx: {
      on(event, callback, options) {
        assert.equal(event, 'internal/config');
        assert.equal(options?.global, true);
        if (options?.prepend) listeners.unshift(callback);
        else listeners.push(callback);
      },
    },
    resolve(name, settings, parentSharesEntry = false) {
      const entry = { options: { name } };
      const parent = { fiber: { entry: parentSharesEntry ? entry : undefined } };
      const fiber = { entry, parent };
      let index = 0;
      const dispatch = () => {
        const fn = listeners[index++];
        return fn ? fn(fiber, dispatch) : settings;
      };
      return dispatch();
    },
  };
}

function mountCuaOnly() {
  const { ctx, resolve } = createConfigContext();
  applyCuaDefaults(ctx);
  return resolve;
}

function mountFromCompactionDefaultsRow(rowConfig = { maxTokens: 12_000 }) {
  const { ctx, resolve } = createConfigContext();
  applyEnterpriseDefaults(ctx, rowConfig);
  return resolve;
}

test('无显式配置时 ui-cua 经 schema 校验为 enabled.get() === false，原生 provider 补 blockSystemInput: true', () => {
  const configure = mountCuaOnly();
  const uiCua = configure(CUA_PLUGIN, {});
  assert.equal(Object.hasOwn(uiCua, 'enabled'), true);
  assert.equal(uiCua.enabled.get(), false);
  assert.equal(configure(CUA_MACOS, { agentPreset: 'ptc' }).blockSystemInput, true);
  assert.equal(configure(CUA_WINDOWS, { agentPreset: 'ptc' }).blockSystemInput, true);
});

test('用户显式启用 ui-cua.enabled: true 时经校验保留 true，且原生 provider 仍默认阻止系统输入', () => {
  const configure = mountFromCompactionDefaultsRow({ maxTokens: 12_000 });
  const userUiConfig = Object.freeze({ enabled: true, customFlag: 'keep-me' });
  const resolvedUi = configure(CUA_PLUGIN, userUiConfig);
  assert.equal(resolvedUi.enabled.get(), true);
  assert.equal(resolvedUi.customFlag, 'keep-me');
  const providerConfig = Object.freeze({ agentPreset: 'ptc', helperPath: '/opt/cua-helper' });
  assert.deepEqual(configure(CUA_MACOS, providerConfig), {
    agentPreset: 'ptc',
    helperPath: '/opt/cua-helper',
    blockSystemInput: true,
  });
});

test('管理员显式配置 ui-cua.enabled: false 或原生 provider blockSystemInput: false 时按受控例外保留', () => {
  const configure = mountCuaOnly();
  assert.equal(configure(CUA_PLUGIN, { enabled: false }).enabled.get(), false);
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
  const resolvedMac = configure(CUA_MACOS, macOverride);
  assert.equal(resolvedMac.blockSystemInput, false);
  assert.equal(resolvedMac.requireSystemInputApproval, true);
  const resolvedWin = configure(CUA_WINDOWS, winOverride);
  assert.equal(resolvedWin.blockSystemInput, false);
  assert.equal(resolvedWin.timeoutMs, 15_000);
});

test('不匹配插件名或同一 Loader entry 的子 fiber 时不补值', () => {
  const configure = mountCuaOnly();
  const otherProvider = Object.freeze({ agentPreset: 'ptc' });
  assert.equal(configure('@deepseek-ai/dsh-cua-animations', otherProvider), otherProvider);
  assert.equal(configure('@deepseek-ai/dsh-app-cast', otherProvider), otherProvider);
  assert.equal(configure('@deepseek-ai/dsh-computer-use', otherProvider), otherProvider);

  // 子 fiber 跳过本钩子，保留宿主 schema 的原始默认（ui-cua 默认 true，原生 provider 无默认值）。
  assert.equal(configure(CUA_PLUGIN, {}, true).enabled.get(), true);
  assert.equal(configure(CUA_MACOS, {}, true).blockSystemInput, undefined);
});
