import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

function loadClientModule({ react, fetchImpl, eventSourceImpl, documentImpl } = {}) {
  let loaded = null;
  const ReactMock = react ?? createMinimalReact();
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) {
          loaded = spec.factory((id) => {
            if (id === 'react') return ReactMock;
            throw new Error(`Unexpected require: ${id}`);
          });
        },
      },
      EventSource: eventSourceImpl,
      innerWidth: 1280,
      innerHeight: 800,
    },
    ...(documentImpl ? { document: documentImpl } : {}),
    fetch: fetchImpl ?? (async () => ({ ok: true, status: 200, json: async () => ({}) })),
    URLSearchParams,
    setTimeout,
    clearTimeout,
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    WeakMap,
    Array,
    Object,
    Number,
    String,
    Boolean,
    RegExp,
    encodeURIComponent,
  };
  vm.runInNewContext(clientSrc, sandbox);
  return { mod: loaded, ReactMock };
}

function createMinimalReact() {
  let states = [];
  let refs = [];
  let effects = [];
  let stateCursor = 0;
  let refCursor = 0;
  let rerenderCb = null;

  const React = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat().filter((c) => c !== null && c !== undefined && c !== false) };
    },
    useState(initial) {
      const idx = stateCursor++;
      if (!(idx in states)) {
        states[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (next) => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next;
        rerenderCb?.();
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refCursor++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useEffect(fn) {
      effects.push(fn);
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
    _reset() {
      states = [];
      refs = [];
      effects = [];
      stateCursor = 0;
      refCursor = 0;
      rerenderCb = null;
    },
    _render(Component, props) {
      stateCursor = 0;
      refCursor = 0;
      effects = [];
      return Component(props);
    },
    _flushEffects() {
      const cleanups = [];
      for (const fn of effects.splice(0)) {
        const res = fn();
        if (typeof res === 'function') cleanups.push(res);
      }
      return cleanups;
    },
    _onRerender(cb) {
      rerenderCb = cb;
    },
  };
  return React;
}

function findByTestId(node, testId) {
  if (!node || typeof node !== 'object') return null;
  if (node.props?.['data-testid'] === testId) return node;
  for (const child of node.children ?? []) {
    const found = findByTestId(child, testId);
    if (found) return found;
  }
  return null;
}

test('computePortalMenuPosition clamps anchored portal coordinates within viewport bounds', () => {
  const { mod } = loadClientModule();
  const nearRightEdge = mod.computePortalMenuPosition({ top: 720, left: 1100 }, { width: 1280, height: 800 }, 340);
  assert.equal(nearRightEdge.position, 'fixed');
  assert.equal(nearRightEdge.left, '928px');
  assert.equal(nearRightEdge.bottom, '86px');
  assert.equal(nearRightEdge.width, '340px');
  assert.equal(nearRightEdge.maxHeight, '340px');

  const narrowScreen = mod.computePortalMenuPosition({ top: 240, left: 4 }, { width: 320, height: 480 }, 340);
  assert.equal(narrowScreen.left, '12px');
  assert.equal(narrowScreen.width, '296px');
  assert.equal(narrowScreen.maxHeight, '216px');

  const highAnchor = mod.computePortalMenuPosition({ top: 100, bottom: 132, left: 24 }, { width: 1280, height: 800 }, 340);
  assert.equal(highAnchor.position, 'fixed');
  assert.equal(highAnchor.top, '138px');
  assert.equal(highAnchor.bottom, undefined);
  assert.equal(highAnchor.left, '24px');
  assert.equal(highAnchor.maxHeight, '340px');
});

test('deriveTaskStageProgress distinguishes accepted/queued from completed and flags pending_delivery', () => {
  const { mod } = loadClientModule();
  const stageStates = (status) => Array.from(mod.deriveTaskStageProgress(status), (s) => s.state);

  assert.deepEqual(stageStates('accepted'), ['done', 'active', 'pending']);
  assert.deepEqual(stageStates('queued'), ['done', 'active', 'pending']);
  assert.deepEqual(stageStates('running'), ['done', 'active', 'pending']);
  assert.deepEqual(stageStates('completed'), ['done', 'done', 'done']);
  assert.deepEqual(stageStates('succeeded'), ['done', 'done', 'done']);
  assert.deepEqual(stageStates('pending_delivery'), ['warn', 'pending', 'pending']);
  assert.deepEqual(stageStates('unknown'), ['warn', 'pending', 'pending']);
  assert.deepEqual(stageStates('waiting_user'), ['done', 'warn', 'pending']);
  assert.deepEqual(stageStates('failed'), ['done', 'warn', 'warn']);
  assert.deepEqual(stageStates('not_found'), ['warn', 'warn', 'warn']);
});

test('ExpertTaskStatusCard renders 3-stage progress track alongside existing task card assertions', () => {
  const { mod, ReactMock } = loadClientModule();
  const tree = ReactMock._render(mod.ExpertTaskStatusCard, {
    initialTask: { taskId: 'tsk_1', requestId: 'req_1', expertName: '研发验收专家', status: 'accepted' },
  });
  const stagesNode = findByTestId(tree, 'fexp-task-stages');
  assert.ok(stagesNode, 'fexp-task-stages should render');
  assert.equal(stagesNode.children.length, 3);
  assert.equal(stagesNode.children[0].props['data-stage-state'], 'done');
  assert.equal(stagesNode.children[1].props['data-stage-state'], 'active');
  assert.equal(stagesNode.children[2].props['data-stage-state'], 'pending');
});

test('ExpertSessionPicker supports keyboard navigation without duplicate input handler, respects IME composition, and closes on Escape', async () => {
  const candidates = [
    { expertId: 'exp-1', displayName: '研发验收专家', responsibility: '核验代码', scopeEpoch: 2, viewVersion: 1 },
    { expertId: 'exp-2', displayName: '邮件整理专家', responsibility: '提取待办', scopeEpoch: 2, viewVersion: 1 },
  ];
  const { mod, ReactMock } = loadClientModule({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates }) }),
  });

  const controllerRef = { current: null };
  const props = { sessionId: 'sess-kbd-1', dispatchEnabled: true, isStreamReady: () => true, controllerRef };
  let tree = ReactMock._render(mod.ExpertSessionPicker, props);
  ReactMock._flushEffects();

  // Open menu and load <= 6 candidates
  const trigger = findByTestId(tree, 'fexp-picker-trigger');
  let triggerFocusCount = 0;
  trigger.props.ref.current = { focus() { triggerFocusCount += 1; } };
  trigger.props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  tree = ReactMock._render(mod.ExpertSessionPicker, props);

  const menu = findByTestId(tree, 'fexp-picker-menu');
  assert.ok(menu, 'menu should be open');
  assert.equal(menu.props.tabIndex, -1, 'menu container must be programmatically focusable');
  assert.equal(menu.props['aria-activedescendant'], 'fexp-picker-opt-local');

  // For <= 6 candidates, opening menu must still move focus into menu container
  let menuFocusCount = 0;
  menu.props.ref.current = { focus() { menuFocusCount += 1; } };
  ReactMock._flushEffects();
  assert.equal(menuFocusCount, 1, 'menu container must receive focus when candidates <= 6');

  // Trigger also forwards navigation keys while menu is open (fallback if focus remains on trigger)
  const openTrigger = findByTestId(tree, 'fexp-picker-trigger');
  assert.equal(typeof openTrigger.props.onKeyDown, 'function');
  openTrigger.props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(findByTestId(tree, 'fexp-picker-menu').props['aria-activedescendant'], 'fexp-picker-opt-exp-1');
  findByTestId(tree, 'fexp-picker-trigger').props.onKeyDown({ key: 'Home', preventDefault() {} });
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(findByTestId(tree, 'fexp-picker-menu').props['aria-activedescendant'], 'fexp-picker-opt-local');

  // Search input must not attach a duplicate onKeyDown (DOM bubbling already reaches menu)
  const searchInput = findByTestId(tree, 'fexp-picker-search');
  assert.equal(searchInput.props.onKeyDown, undefined);
  assert.equal(searchInput.props['aria-activedescendant'], 'fexp-picker-opt-local');

  // End jumps to last option, ArrowUp moves to exp-1, Home returns to local
  menu.props.onKeyDown({ key: 'End', preventDefault() {} });
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(findByTestId(tree, 'fexp-picker-menu').props['aria-activedescendant'], 'fexp-picker-opt-exp-2');

  findByTestId(tree, 'fexp-picker-menu').props.onKeyDown({ key: 'ArrowUp', preventDefault() {} });
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(findByTestId(tree, 'fexp-picker-menu').props['aria-activedescendant'], 'fexp-picker-opt-exp-1');

  // IME composing Enter must be ignored so CJK input does not prematurely select
  findByTestId(tree, 'fexp-picker-menu').props.onKeyDown({ key: 'Enter', isComposing: true, preventDefault() {} });
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.MENU_OPEN);

  // Escape closes menu and returns focus to trigger
  let stopped = false;
  findByTestId(tree, 'fexp-picker-menu').props.onKeyDown({
    key: 'Escape',
    preventDefault() {},
    stopPropagation() { stopped = true; },
  });
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.IDLE_LOCAL);
  assert.equal(stopped, true);
  assert.equal(triggerFocusCount, 1);

  // Reopen, ArrowDown -> exp-1, Enter selects it
  findByTestId(tree, 'fexp-picker-trigger').props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  findByTestId(tree, 'fexp-picker-menu').props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  findByTestId(tree, 'fexp-picker-menu').props.onKeyDown({ key: 'Enter', preventDefault() {} });
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.SELECTED_EXPERT);
  assert.equal(tree.props['data-expert-id'], 'exp-1');
});

test('ExpertSessionPicker renders SELECTION_STALE one-click recovery actions and stays fail-closed until user acts', async () => {
  const candidates = [
    { expertId: 'exp-1', displayName: '研发验收专家', responsibility: '核验代码', scopeEpoch: 2, viewVersion: 1 },
  ];
  const { mod, ReactMock } = loadClientModule({
    fetchImpl: async (url) => {
      if (String(url).includes('/selections')) {
        return { ok: false, status: 409, json: async () => ({ error: { code: 'EXPERT_SELECTION_INVALID' } }) };
      }
      return { ok: true, status: 200, json: async () => ({ candidates }) };
    },
  });

  const controllerRef = { current: null };
  const props = { sessionId: 'sess-stale-1', dispatchEnabled: true, isStreamReady: () => true, controllerRef };
  let tree = ReactMock._render(mod.ExpertSessionPicker, props);
  ReactMock._flushEffects();

  // Select exp-1
  findByTestId(tree, 'fexp-picker-trigger').props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  findByTestId(tree, 'fexp-picker-option').props.onClick();
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.SELECTED_EXPERT);

  // Trigger stale state via rejected prepareSubmit
  const submitRes = await controllerRef.current.prepareSubmit({ taskText: '请核验 PR' });
  assert.equal(submitRes.ok, false);
  assert.equal(submitRes.preserveDraft, true);
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.SELECTION_STALE);

  const staleActions = findByTestId(tree, 'fexp-picker-stale-actions');
  assert.ok(staleActions, 'fexp-picker-stale-actions should render in SELECTION_STALE');
  const reselectBtn = findByTestId(tree, 'fexp-picker-reselect');
  const resetLocalBtn = findByTestId(tree, 'fexp-picker-reset-local');
  assert.ok(reselectBtn && resetLocalBtn, 'both recovery buttons should exist');

  // Clicking "重新选择" opens the picker menu
  reselectBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.MENU_OPEN);

  // Closing menu returns to SELECTION_STALE (still fail-closed)
  findByTestId(tree, 'fexp-picker-menu').props.onKeyDown({ key: 'Escape', preventDefault() {} });
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.SELECTION_STALE);

  // Clicking "切回默认助手" explicitly resets to IDLE_LOCAL
  findByTestId(tree, 'fexp-picker-reset-local').props.onClick();
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.IDLE_LOCAL);
  assert.equal(tree.props['data-expert-id'], 'local');
  assert.equal(findByTestId(tree, 'fexp-picker-stale-actions'), null);
});

test('ExpertSessionPicker injects --dsw-* style sheet idempotently and auto-focuses search when candidates > 6', async () => {
  const appended = [];
  const documentImpl = {
    head: { appendChild(el) { appended.push(el); } },
    getElementById(id) { return appended.find((el) => el.id === id) ?? null; },
    createElement(tag) {
      return { tag, id: '', textContent: '', setAttribute() {} };
    },
  };
  const candidates = Array.from({ length: 7 }, (_, i) => ({
    expertId: `exp-${i + 1}`,
    displayName: `专家 ${i + 1}`,
    responsibility: '专项处理',
    scopeEpoch: 3,
    viewVersion: 1,
  }));
  const { mod, ReactMock } = loadClientModule({
    documentImpl,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates }) }),
  });

  const props = { sessionId: 'sess-focus-1', dispatchEnabled: true, isStreamReady: () => true };
  let tree = ReactMock._render(mod.ExpertSessionPicker, props);
  ReactMock._flushEffects();
  assert.equal(appended.length, 1, 'style sheet should be injected once');
  assert.ok(appended[0].textContent.includes('--dsw-border-default'));

  // Open menu and verify search input auto-focus when > 6 candidates
  findByTestId(tree, 'fexp-picker-trigger').props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  tree = ReactMock._render(mod.ExpertSessionPicker, props);
  const searchInput = findByTestId(tree, 'fexp-picker-search');
  let searchFocusCount = 0;
  searchInput.props.ref.current = { focus() { searchFocusCount += 1; } };
  ReactMock._flushEffects();
  assert.equal(searchFocusCount, 1, 'search input should auto-focus when candidates.length > 6');

  // Mounting another component must not duplicate the style sheet
  ReactMock._reset();
  ReactMock._render(mod.ExpertTaskStatusCard, { initialTask: { taskId: 'tsk_2', status: 'running' } });
  ReactMock._flushEffects();
  assert.equal(appended.length, 1, 'style injection must remain idempotent');
});
