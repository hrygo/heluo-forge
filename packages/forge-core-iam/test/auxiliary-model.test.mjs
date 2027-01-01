import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUXILIARY_MODEL_TASKS,
  bindAuxiliaryModelPreferences,
  createAuxiliaryTaskPreferenceReader,
  registerAuxiliaryModelPreferences,
} from '../src/auxiliary-model.mjs';
import { apply } from '../src/index.mjs';
import { validateConfig } from '../src/config.mjs';
import { createGrantStore } from '../src/store.mjs';
import { MemoryCredentials } from './support/memory-credentials.mjs';
import { seedGateway } from './support/atomic-gateway.mjs';
import { isolateHostDiagnostics } from './support/isolated-host-diagnostics.mjs';

isolateHostDiagnostics();

function createFakeAuxiliaryModelService() {
  const preferences = new Map();
  return {
    preferences,
    registerPreference(task, read) {
      if (preferences.has(task)) {
        const err = new Error(`Duplicate preferences for "${task}"`);
        err.code = 'AUXILIARY_TASK_CONFLICT';
        throw err;
      }
      preferences.set(task, read);
      return () => {
        if (preferences.get(task) === read) preferences.delete(task);
      };
    },
  };
}

test('registers fixed enterprise auxiliary model for title/timeline/translation and keeps auto-review on primary', () => {
  const service = createFakeAuxiliaryModelService();
  const release = registerAuxiliaryModelPreferences(service, {
    defaultProvider: 'enterprise',
    auxiliaryModel: 'corp-aux-flash',
    resolveDefaultModel: () => 'user-selected-default',
  });

  assert.deepEqual([...service.preferences.keys()], [...AUXILIARY_MODEL_TASKS]);
  for (const task of ['session-title', 'timeline-report', 'translation']) {
    const pref = service.preferences.get(task)();
    assert.deepEqual(pref, { model: { provider: 'enterprise', model: 'corp-aux-flash' } }, task);
    assert.equal('reasoningEffort' in pref, false, task);
  }
  assert.deepEqual(service.preferences.get('auto-review')(), { model: 'primary' });

  release();
  assert.equal(service.preferences.size, 0);
  // Idempotent release does not throw or remove a subsequent owner's registration
  const nextRead = createAuxiliaryTaskPreferenceReader('session-title', { auxiliaryModel: 'next-aux' });
  service.registerPreference('session-title', nextRead);
  release();
  assert.equal(service.preferences.get('session-title'), nextRead);
});

test('follows user-selected default model dynamically when auxiliaryModel is empty, falling back to primary when unready', () => {
  const service = createFakeAuxiliaryModelService();
  let selectedDefaultModel = 'user-default-v3';
  const release = registerAuxiliaryModelPreferences(service, {
    defaultProvider: 'enterprise',
    auxiliaryModel: '',
    resolveDefaultModel: () => selectedDefaultModel,
  });

  for (const task of ['session-title', 'timeline-report', 'translation']) {
    assert.deepEqual(service.preferences.get(task)(), {
      model: { provider: 'enterprise', model: 'user-default-v3' },
    }, task);
  }
  assert.deepEqual(service.preferences.get('auto-review')(), { model: 'primary' });

  // Live updates when user switches their selected default model
  selectedDefaultModel = { provider: 'enterprise', model: 'user-default-qwen' };
  for (const task of ['session-title', 'timeline-report', 'translation']) {
    assert.deepEqual(service.preferences.get(task)(), {
      model: { provider: 'enterprise', model: 'user-default-qwen' },
    }, task);
  }

  // Falls back to primary when user default model is not yet ready or throws
  selectedDefaultModel = '';
  for (const task of AUXILIARY_MODEL_TASKS) {
    assert.deepEqual(service.preferences.get(task)(), { model: 'primary' }, task);
  }
  release();
  assert.equal(service.preferences.size, 0);

  const throwingRead = createAuxiliaryTaskPreferenceReader('session-title', {
    defaultProvider: 'enterprise',
    auxiliaryModel: '',
    resolveDefaultModel: () => { throw new Error('unready'); },
  });
  assert.deepEqual(throwingRead(), { model: 'primary' });
});

test('rolls back earlier task registrations if a duplicate task registration fails', () => {
  const service = createFakeAuxiliaryModelService();
  const existing = () => ({ model: 'primary' });
  service.registerPreference('translation', existing);

  assert.throws(
    () => registerAuxiliaryModelPreferences(service, { defaultProvider: 'enterprise', auxiliaryModel: 'corp-aux' }),
    { code: 'AUXILIARY_TASK_CONFLICT' },
  );
  assert.deepEqual([...service.preferences.keys()], ['translation']);
  assert.equal(service.preferences.get('translation'), existing);
});

test('IAM plugin apply refuses stale selection before llm mounts, resolves enabled user default once mounted, and allows enterprise override', async (t) => {
  const service = createFakeAuxiliaryModelService();
  let currentHostDefault = { provider: 'corp-route', model: 'stale-disabled' };
  const agentDefaultModel = {
    currentSelection: () => currentHostDefault,
  };
  const credentials = new MemoryCredentials();
  const now = Date.now();
  await createGrantStore(credentials).write({
    version: 1,
    sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'),
    issuer: 'https://iam.corp.example',
    clientId: 'synthetic-client',
    subject: 'synthetic-subject',
    accessToken: 'synthetic-access',
    refreshToken: 'synthetic-refresh',
    scope: 'openid',
    obtainedAt: new Date(now - 60_000).toISOString(),
    accessExpiresAt: new Date(now + 3_600_000).toISOString(),
  });
  seedGateway(credentials, {
    value: `uag-${'a'.repeat(32)}`,
    ownerSubject: 'synthetic-subject',
    enteredAt: new Date(now).toISOString(),
    baseURL: 'https://gateway.corp.example/v1',
  });
  const atomicStore = Object.freeze({
    verify: (candidate) => candidate === credentials,
    adapter: () => Object.freeze({
      snapshot: async () => ({ record: undefined, value: undefined }),
      compareAndSwap: async () => ({ ok: false }),
    }),
  });

  const createHostCtx = ({ withLlm = false } = {}) => {
    const services = new Map([
      ['auxiliaryModel', service],
      ['agentDefaultModel', agentDefaultModel],
      ['credentials', credentials],
      ['iam-atomic-store', atomicStore],
    ]);
    const injections = new Set();
    const provided = new Map();
    const ctx = {
      provide(name, value) {
        provided.set(name, value);
        return () => provided.delete(name);
      },
      effect(fn) {
        return fn();
      },
      on() {
        return () => {};
      },
      emit() {},
      loader: {
        async import(specifier) {
          if (specifier === '@deepseek-ai/dsh-llm-pi-ai') {
            return { PiAiAdapter: class {} };
          }
          if (specifier === '@earendil-works/pi-ai/api/openai-completions.lazy') {
            return { openAICompletionsApi: () => ({ stream() {}, streamSimple() {} }) };
          }
          if (specifier === '@deepseek-ai/dsh-llm') {
            return { attributionHeaders: async () => ({}) };
          }
          throw new Error(`unexpected import: ${specifier}`);
        },
      },
      inject(deps, callback) {
        const entry = { deps, callback, off: undefined };
        const mount = () => {
          if (!deps.every((dep) => services.has(dep))) return;
          let subEffect;
          const scope = {
            ...ctx,
            ...Object.fromEntries(deps.map((dep) => [dep, services.get(dep)])),
            effect(fn) { subEffect = fn(); return subEffect; },
          };
          const ret = callback(scope);
          entry.off = async () => {
            if (typeof subEffect === 'function') await subEffect();
            if (typeof ret === 'function') await ret();
          };
        };
        entry.mount = mount;
        injections.add(entry);
        mount();
        return () => {
          void entry.off?.();
          entry.off = undefined;
          injections.delete(entry);
        };
      },
      mountLlm() {
        services.set('llm', {
          registerAdapter: () => () => {},
          listProviders: () => [{ id: 'corp-route', name: '企业模型' }],
        });
        for (const entry of injections) {
          if (entry.deps.includes('llm')) entry.mount();
        }
      },
      get(name) {
        return provided.get(name) ?? services.get(name);
      },
    };
    if (withLlm) ctx.mountLlm();
    return ctx;
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    data: [{ id: 'stale-disabled' }, { id: 'user-picked-default' }],
  });
  t.after(() => { globalThis.fetch = originalFetch; });

  // 1. Default mode (auxiliaryModel omitted): before `llm` mounts (`managedRuntime` undefined),
  // an unverified `agentDefaultModel` selection MUST NOT be trusted and must fall back to 'primary'.
  const defaultConfig = validateConfig({
    issuer: 'https://iam.corp.example',
    clientId: 'synthetic-client',
    authorizationEndpoint: 'https://iam.corp.example/authorize',
    tokenEndpoint: 'https://iam.corp.example/token',
    jwksUri: 'https://iam.corp.example/jwks',
    defaultProvider: 'corp-route',
    defaultModel: 'user-picked-default',
    managedModels: { baseURL: 'https://gateway.corp.example/v1' },
  }).value;
  const hostCtx = createHostCtx({ withLlm: false });
  const teardownDefault = apply(hostCtx, defaultConfig);
  assert.equal(service.preferences.size, 4);
  for (const task of AUXILIARY_MODEL_TASKS) {
    assert.deepEqual(service.preferences.get(task)(), { model: 'primary' }, `before llm mount: ${task}`);
  }

  // Mount `llm` and wait for catalogue discovery (auto-enables defaultModel 'user-picked-default', keeps 'stale-disabled' disabled).
  await hostCtx.get('iam').hydrate();
  hostCtx.mountLlm();
  for (let i = 0; i < 200; i += 1) {
    if (hostCtx.get('iam').getView().modelAccess?.state === 'ready') break;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(hostCtx.get('iam').getView().modelAccess?.state, 'ready');

  // While host selection points to disabled `stale-disabled`, falls back to IAM's enabled defaultModelId (`user-picked-default`).
  assert.deepEqual(service.preferences.get('session-title')(), {
    model: { provider: 'corp-route', model: 'user-picked-default' },
  });

  // Switching host selection to an enabled enterprise model follows it dynamically; foreign provider falls back to IAM default.
  currentHostDefault = { provider: 'deepseek-official', model: 'deepseek-chat' };
  assert.deepEqual(service.preferences.get('translation')(), {
    model: { provider: 'corp-route', model: 'user-picked-default' },
  });

  currentHostDefault = { provider: 'corp-route', model: 'user-picked-default' };
  for (const task of ['session-title', 'timeline-report', 'translation']) {
    assert.deepEqual(service.preferences.get(task)(), {
      model: { provider: 'corp-route', model: 'user-picked-default' },
    }, task);
  }
  assert.deepEqual(service.preferences.get('auto-review')(), { model: 'primary' });
  await teardownDefault();
  assert.equal(service.preferences.size, 0);

  // 2. Enterprise-designated mode (auxiliaryModel set): fixed enterprise model overrides user default even before llm mounts
  const fixedConfig = validateConfig({
    defaultProvider: 'corp-route',
    auxiliaryModel: 'corp-aux-lite',
  }).value;
  const teardownFixed = apply(createHostCtx({ withLlm: false }), fixedConfig);
  assert.equal(service.preferences.size, 4);
  assert.deepEqual(service.preferences.get('session-title')(), {
    model: { provider: 'corp-route', model: 'corp-aux-lite' },
  });
  assert.deepEqual(service.preferences.get('auto-review')(), { model: 'primary' });

  await teardownFixed();
  assert.equal(service.preferences.size, 0);
  // Safe no-op when ctx has no inject
  const noopDispose = bindAuxiliaryModelPreferences({}, fixedConfig);
  noopDispose();
});
