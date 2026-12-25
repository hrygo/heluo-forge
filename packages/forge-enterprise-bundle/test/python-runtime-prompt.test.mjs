import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PYTHON_RUNTIME_PROMPT_ORDER,
  PYTHON_RUNTIME_PROMPT_SECTION,
  PYTHON_RUNTIME_PROMPT_TEXT,
  schedulePythonRuntimePrompt,
} from '../src/python-runtime-prompt.mjs';

test('DSH_PRIMARY_RUNTIME 与 HELUO_PRIMARY_RUNTIME 均未设置或为空时不注入 systemPrompt', () => {
  for (const env of [{}, { DSH_PRIMARY_RUNTIME: '' }, { DSH_PRIMARY_RUNTIME: '   ' }, { HELUO_PRIMARY_RUNTIME: '  ' }]) {
    let injected = false;
    schedulePythonRuntimePrompt({ inject: () => { injected = true; } }, env);
    assert.equal(injected, false);
  }
});

test('DSH_PRIMARY_RUNTIME 已设置时注册内置 Python 指引并在销毁时清理', () => {
  const sections = [];
  const effects = [];
  let requestedDeps;
  let disposed = false;

  const ctx = {
    inject(deps, callback) {
      requestedDeps = deps;
      callback({
        systemPrompt: {
          section(entry) {
            sections.push(entry);
            return () => { disposed = true; };
          },
        },
        effect(fn) {
          effects.push(fn);
        },
      });
    },
  };

  schedulePythonRuntimePrompt(ctx, { DSH_PRIMARY_RUNTIME: '/resources/primary-runtime' });

  assert.deepEqual(requestedDeps, ['systemPrompt']);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, PYTHON_RUNTIME_PROMPT_SECTION);
  assert.equal(sections[0].order, PYTHON_RUNTIME_PROMPT_ORDER);
  assert.equal(sections[0].text, PYTHON_RUNTIME_PROMPT_TEXT);
  assert.match(sections[0].text, /load_workspace_dependencies/u);
  assert.match(sections[0].text, /AGENTS\.md/u);
  assert.match(sections[0].text, /WindowsApps/u);
  assert.match(sections[0].text, /\/usr\/bin\/python3/u);
  assert.equal(effects.length, 1);
  const cleanup = effects[0]();
  assert.equal(disposed, false);
  cleanup();
  assert.equal(disposed, true);
});

test('仅设置 HELUO_PRIMARY_RUNTIME 时同样注册内置 Python 指引', () => {
  const sections = [];
  schedulePythonRuntimePrompt({
    inject(_deps, callback) {
      callback({
        systemPrompt: {
          section(entry) {
            sections.push(entry);
          },
        },
      });
    },
  }, { HELUO_PRIMARY_RUNTIME: '/resources/primary-runtime' });
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, PYTHON_RUNTIME_PROMPT_SECTION);
});

test('缺少 inject 或 systemPrompt.section 时静默跳过不抛错', () => {
  assert.doesNotThrow(() => schedulePythonRuntimePrompt({}, { DSH_PRIMARY_RUNTIME: '/resources/primary-runtime' }));
  assert.doesNotThrow(() => schedulePythonRuntimePrompt({
    inject(_deps, callback) {
      callback({ systemPrompt: {} });
    },
  }, { DSH_PRIMARY_RUNTIME: '/resources/primary-runtime' }));
});
