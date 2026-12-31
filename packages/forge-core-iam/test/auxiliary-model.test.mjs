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

test('IAM plugin apply resolves user-selected default model when auxiliaryModel is empty and allows enterprise override', async () => {
  const service = createFakeAuxiliaryModelService();
  let currentHostDefault = { provider: 'deepseek-official', model: 'deepseek-chat' };
  const agentDefaultModel = {
    currentSelection: () => currentHostDefault,
  };
  const createHostCtx = () => {
    const provided = new Map();
    return {
      provide(name, value) {
        provided.set(name, value);
        return () => provided.delete(name);
      },
      effect(fn) {
        return fn();
      },
      inject(deps, callback) {
        if (deps.includes('auxiliaryModel')) {
          let subEffect;
          const ret = callback({
            auxiliaryModel: service,
            effect(fn) { subEffect = fn(); },
          });
          return () => {
            if (typeof subEffect === 'function') subEffect();
            else if (typeof ret === 'function') ret();
          };
        }
        if (deps.length === 1 && deps[0] === 'agentDefaultModel') {
          const ret = callback({ agentDefaultModel });
          return () => { if (typeof ret === 'function') ret(); };
        }
        return () => {};
      },
      get(name) {
        return name === 'agentDefaultModel' ? agentDefaultModel : undefined;
      },
    };
  };

  // 1. Default mode (auxiliaryModel omitted): ignores uninitialized deepseek-official, follows enterprise agentDefaultModel
  const defaultConfig = validateConfig({ defaultProvider: 'corp-route' }).value;
  const teardownDefault = apply(createHostCtx(), defaultConfig);
  assert.equal(service.preferences.size, 4);
  assert.deepEqual(service.preferences.get('session-title')(), { model: 'primary' });

  currentHostDefault = { provider: 'corp-route', model: 'user-picked-default' };
  for (const task of ['session-title', 'timeline-report', 'translation']) {
    assert.deepEqual(service.preferences.get(task)(), {
      model: { provider: 'corp-route', model: 'user-picked-default' },
    }, task);
  }
  assert.deepEqual(service.preferences.get('auto-review')(), { model: 'primary' });
  await teardownDefault();
  assert.equal(service.preferences.size, 0);

  // 2. Enterprise-designated mode (auxiliaryModel set): fixed enterprise model overrides user default
  const fixedConfig = validateConfig({
    defaultProvider: 'corp-route',
    auxiliaryModel: 'corp-aux-lite',
  }).value;
  const teardownFixed = apply(createHostCtx(), fixedConfig);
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
