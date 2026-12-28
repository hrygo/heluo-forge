import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

function loadClientModule({ react, fetchImpl, eventSourceImpl, documentImpl } = {}) {
  let loaded = null;
  const ReactMock = react ?? createMinimalReact();
  const windowListeners = new Map();
  const addWindowListener = (type, fn, capture = false) => {
    if (!windowListeners.has(type)) windowListeners.set(type, []);
    windowListeners.get(type).push({ fn, capture: Boolean(capture) });
  };
  const removeWindowListener = (type, fn, capture = false) => {
    const list = windowListeners.get(type);
    if (!list) return;
    const idx = list.findIndex((entry) => entry.fn === fn && entry.capture === Boolean(capture));
    if (idx >= 0) list.splice(idx, 1);
  };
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
      addEventListener: addWindowListener,
      removeEventListener: removeWindowListener,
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
  return { mod: loaded, ReactMock, windowListeners };
}

function createMinimalReact() {
  let states = [];
  let refs = [];
  let effects = [];
  let prevCleanups = [];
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
      for (const cleanup of prevCleanups.splice(0)) cleanup();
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
      for (const cleanup of prevCleanups.splice(0)) cleanup();
      for (const fn of effects.splice(0)) {
        const res = fn();
        if (typeof res === 'function') prevCleanups.push(res);
      }
      return prevCleanups;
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

/**
 * Minimal DOM focus & event-bubbling harness for commit-phase ref attachment,
 * activeElement tracking, and ancestor keydown bubbling without bypassing focus.
 */
function createDomHarness() {
  const byTestId = new Map();
  const focusCounts = new Map();
  let activeElement = null;

  function makeElement(node, parent) {
    const testId = node.props?.['data-testid'] ?? null;
    const existing = testId ? byTestId.get(testId) : null;
    const el = existing ?? {
      testId,
      node,
      parent,
      focus() {
        activeElement = el;
        if (testId) focusCounts.set(testId, (focusCounts.get(testId) ?? 0) + 1);
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parent;
        }
        return false;
      },
      getBoundingClientRect() {
        return { top: 720, bottom: 752, left: 100, right: 240, width: 140, height: 32 };
      },
    };
    el.node = node;
    el.parent = parent;
    if (testId) byTestId.set(testId, el);
    return el;
  }

  function commit(tree) {
    const seen = new Set();
    function walk(node, parent) {
      if (!node || typeof node !== 'object') return;
      const el = makeElement(node, parent);
      if (el.testId) seen.add(el.testId);
      if (node.props?.ref && typeof node.props.ref === 'object') {
        node.props.ref.current = el;
      }
      for (const child of node.children ?? []) {
        walk(child, el);
      }
    }
    walk(tree, null);
    for (const key of [...byTestId.keys()]) {
      if (!seen.has(key)) {
        const removed = byTestId.get(key);
        if (removed?.node?.props?.ref && removed.node.props.ref.current === removed) {
          removed.node.props.ref.current = null;
        }
        if (activeElement === removed) activeElement = null;
        byTestId.delete(key);
      }
    }
  }

  function dispatchKeyDown(init) {
    assert.ok(activeElement, 'keydown requires an activeElement');
    let stopped = false;
    let prevented = false;
    const event = {
      ...init,
      target: activeElement,
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
    };
    let cur = activeElement;
    while (cur && !stopped) {
      if (typeof cur.node?.props?.onKeyDown === 'function') {
        cur.node.props.onKeyDown(event);
      }
      cur = cur.parent;
    }
    return { stopped, prevented };
  }

  return {
    commit,
    dispatchKeyDown,
    get activeElement() { return activeElement; },
    getFocusCount(testId) { return focusCounts.get(testId) ?? 0; },
    getElement(testId) { return byTestId.get(testId) ?? null; },
  };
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

test('ExpertSessionPicker routes focus & keydown bubbling for <= 6 candidates, respects IME, and cleans up window listeners', async () => {
  const candidates = [
    { expertId: 'exp-1', displayName: '研发验收专家', responsibility: '核验代码', scopeEpoch: 2, viewVersion: 1 },
    { expertId: 'exp-2', displayName: '邮件整理专家', responsibility: '提取待办', scopeEpoch: 2, viewVersion: 1 },
  ];
  const { mod, ReactMock, windowListeners } = loadClientModule({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates }) }),
  });
  const dom = createDomHarness();
  const controllerRef = { current: null };
  const props = { sessionId: 'sess-kbd-1', dispatchEnabled: true, isStreamReady: () => true, controllerRef };
  const renderAndCommit = ({ flush = false } = {}) => {
    const nextTree = ReactMock._render(mod.ExpertSessionPicker, props);
    dom.commit(nextTree);
    if (flush) ReactMock._flushEffects();
    return nextTree;
  };

  let tree = renderAndCommit({ flush: true });
  // Simulate user focusing trigger before opening menu
  dom.getElement('fexp-picker-trigger').focus();
  assert.equal(dom.activeElement?.testId, 'fexp-picker-trigger');

  // Open menu and load <= 6 candidates
  findByTestId(tree, 'fexp-picker-trigger').props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  tree = renderAndCommit({ flush: true });

  const menu = findByTestId(tree, 'fexp-picker-menu');
  assert.ok(menu, 'menu should be open');
  assert.equal(menu.props.tabIndex, -1, 'menu container must be programmatically focusable');
  assert.equal(menu.props['aria-activedescendant'], 'fexp-picker-opt-local');
  assert.equal(dom.activeElement?.testId, 'fexp-picker-menu', 'focus must move to menu container when candidates <= 6');
  assert.equal(windowListeners.get('resize')?.length, 1, 'resize listener must register when menu opens');
  assert.equal(windowListeners.get('scroll')?.length, 1, 'scroll listener must register when menu opens');

  // Search input must not attach a duplicate onKeyDown (DOM bubbling reaches menu)
  const searchInput = findByTestId(tree, 'fexp-picker-search');
  assert.equal(searchInput.props.onKeyDown, undefined);
  assert.equal(searchInput.props['aria-activedescendant'], 'fexp-picker-opt-local');

  // Dispatch keydown to activeElement (menu) via DOM bubbling: End -> exp-2, ArrowUp -> exp-1
  dom.dispatchKeyDown({ key: 'End' });
  tree = renderAndCommit();
  assert.equal(findByTestId(tree, 'fexp-picker-menu').props['aria-activedescendant'], 'fexp-picker-opt-exp-2');

  dom.dispatchKeyDown({ key: 'ArrowUp' });
  tree = renderAndCommit();
  assert.equal(findByTestId(tree, 'fexp-picker-menu').props['aria-activedescendant'], 'fexp-picker-opt-exp-1');

  // Even if focus stays on trigger while menu is open, trigger forwards navigation keys
  dom.getElement('fexp-picker-trigger').focus();
  dom.dispatchKeyDown({ key: 'Home' });
  tree = renderAndCommit();
  assert.equal(findByTestId(tree, 'fexp-picker-menu').props['aria-activedescendant'], 'fexp-picker-opt-local');

  // Move focus back into search input and verify IME composing Enter bubbles to menu and is ignored
  dom.getElement('fexp-picker-search').focus();
  dom.dispatchKeyDown({ key: 'Enter', isComposing: true });
  tree = renderAndCommit();
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.MENU_OPEN);

  // Escape bubbles from search input to menu, closes menu, restores focus to trigger, and cleans up window listeners
  const escResult = dom.dispatchKeyDown({ key: 'Escape' });
  tree = renderAndCommit({ flush: true });
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.IDLE_LOCAL);
  assert.equal(escResult.stopped, true);
  assert.equal(dom.activeElement?.testId, 'fexp-picker-trigger', 'Escape must return focus to trigger');
  assert.equal(windowListeners.get('resize')?.length ?? 0, 0, 'resize listener must clean up on close');
  assert.equal(windowListeners.get('scroll')?.length ?? 0, 0, 'scroll listener must clean up on close');

  // Reopen -> activeElement moves to menu -> ArrowDown -> Enter selects exp-1
  findByTestId(tree, 'fexp-picker-trigger').props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  tree = renderAndCommit({ flush: true });
  assert.equal(dom.activeElement?.testId, 'fexp-picker-menu');
  dom.dispatchKeyDown({ key: 'ArrowDown' });
  tree = renderAndCommit();
  dom.dispatchKeyDown({ key: 'Enter' });
  tree = renderAndCommit({ flush: true });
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

test('ExpertSessionPicker injects --dsw-* styles idempotently and bubbles keydown from auto-focused search when candidates > 6', async () => {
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
  const dom = createDomHarness();
  const props = { sessionId: 'sess-focus-1', dispatchEnabled: true, isStreamReady: () => true };
  const renderAndCommit = ({ flush = false } = {}) => {
    const nextTree = ReactMock._render(mod.ExpertSessionPicker, props);
    dom.commit(nextTree);
    if (flush) ReactMock._flushEffects();
    return nextTree;
  };

  let tree = renderAndCommit({ flush: true });
  assert.equal(appended.length, 1, 'style sheet should be injected once');
  assert.ok(appended[0].textContent.includes('--dsw-alias-border-l3'));
  assert.ok(!appended[0].textContent.includes('--dsw-border-default'));

  // Open menu and verify search input auto-focus + keydown bubbling when > 6 candidates
  findByTestId(tree, 'fexp-picker-trigger').props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  tree = renderAndCommit({ flush: true });
  assert.equal(dom.activeElement?.testId, 'fexp-picker-search', 'search input must auto-focus when candidates.length > 6');
  assert.equal(findByTestId(tree, 'fexp-picker-search').props.onKeyDown, undefined);

  // Dispatch ArrowDown & Enter to activeElement (search input) -> bubbles to menu -> selects exp-1
  dom.dispatchKeyDown({ key: 'ArrowDown' });
  tree = renderAndCommit();
  assert.equal(findByTestId(tree, 'fexp-picker-menu').props['aria-activedescendant'], 'fexp-picker-opt-exp-1');
  dom.dispatchKeyDown({ key: 'Enter' });
  tree = renderAndCommit({ flush: true });
  assert.equal(tree.props['data-picker-phase'], mod.PICKER_STATES.SELECTED_EXPERT);
  assert.equal(tree.props['data-expert-id'], 'exp-1');

  // Mounting another component must not duplicate the style sheet
  ReactMock._reset();
  ReactMock._render(mod.ExpertTaskStatusCard, { initialTask: { taskId: 'tsk_2', status: 'running' } });
  ReactMock._flushEffects();
  assert.equal(appended.length, 1, 'style injection must remain idempotent');
});

function createPanelHarness({ fetchImpl, documentImpl } = {}) {
  const appended = [];
  const doc = documentImpl ?? {
    head: { appendChild(el) { appended.push(el); } },
    getElementById(id) { return appended.find((el) => el.id === id) ?? null; },
    createElement(tag) {
      return { tag, id: '', textContent: '', setAttribute() {} };
    },
  };
  const states = [];
  const refs = [];
  const effects = [];
  let stateIndex = 0;
  let refIndex = 0;
  let effectIndex = 0;
  let pendingEffects = [];
  let renderAgain = false;

  const react = {
    createElement(type, props, ...children) {
      return {
        type,
        props: props ?? {},
        children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
      };
    },
    useState(initial) {
      const idx = stateIndex++;
      if (!(idx in states)) states[idx] = typeof initial === 'function' ? initial() : initial;
      return [states[idx], (update) => {
        const next = typeof update === 'function' ? update(states[idx]) : update;
        if (!Object.is(states[idx], next)) {
          states[idx] = next;
          renderAgain = true;
        }
      }];
    },
    useRef(initial) {
      const idx = refIndex++;
      return refs[idx] ??= { current: initial };
    },
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useEffect(effect, deps) {
      const idx = effectIndex++;
      const prev = effects[idx];
      if (prev && Array.isArray(deps) && Array.isArray(prev.deps)
        && deps.length === prev.deps.length
        && deps.every((v, i) => Object.is(v, prev.deps[i]))) {
        return;
      }
      pendingEffects.push(() => {
        prev?.cleanup?.();
        effects[idx] = { deps, cleanup: effect() };
      });
    },
  };

  const { mod } = loadClientModule({ react, fetchImpl, documentImpl: doc });
  let Panel = null;
  mod.apply({
    slots: {
      inject(_slot, fn) { return fn(); },
      register(meta, comp) {
        if (meta.name === 'settings.section' && meta.id === 'forge-experts') Panel = comp;
        return () => {};
      },
    },
    effect() {},
  }, { dispatchEnabled: true });

  return {
    appended,
    render(props = { dispatchEnabled: true }) {
      let tree;
      do {
        stateIndex = 0;
        refIndex = 0;
        effectIndex = 0;
        pendingEffects = [];
        renderAgain = false;
        const el = Panel(props);
        tree = typeof el?.type === 'function' ? el.type(el.props) : el;
        for (const eff of pendingEffects) eff();
      } while (renderAgain);
      return tree;
    },
    unmount() {
      for (const eff of effects) eff?.cleanup?.();
    },
  };
}

function collectNodes(node, predicate, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (predicate(node)) acc.push(node);
  for (const child of node.children ?? []) collectNodes(child, predicate, acc);
  return acc;
}

function nodeText(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  return (node.children ?? []).map(nodeText).join('');
}

test('ExpertsManagementPanel injects DSH settings styles, renders capabilities & details, filters status, and paginates', async () => {
  const catalogCalls = [];
  const harness = createPanelHarness({
    fetchImpl: async (url) => {
      catalogCalls.push(url);
      if (url.includes('cursor=cur-2')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            scopeEpoch: 1,
            viewVersion: 2,
            completeness: 'complete',
            page: { nextCursor: null, hasMore: false },
            items: [
              {
                expertId: 'exp-1',
                displayName: '架构评审专家',
                disambiguation: '基础架构组',
                summary: { disclosureState: 'available', responsibility: '架构评审', capabilities: ['架构评审'], toolScope: ['只读分析'] },
                access: { callableInOrg: true },
                availability: { acceptingTasks: 'accepting' },
                preference: { enabled: true, pending: false, editToken: 'tok-1' },
              },
              {
                expertId: 'exp-3',
                displayName: '财务合规专家',
                summary: { disclosureState: 'restricted', responsibility: null, capabilities: [], toolScope: [] },
                access: { callableInOrg: false },
                availability: { acceptingTasks: 'unavailable' },
                preference: null,
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          scopeEpoch: 1,
          viewVersion: 1,
          completeness: 'complete',
          page: { nextCursor: 'cur-2', hasMore: true },
          items: [
            {
              expertId: 'exp-1',
              displayName: '架构评审专家',
              disambiguation: '基础架构组',
              summary: { disclosureState: 'available', responsibility: '架构评审', capabilities: ['架构评审', '技术选型'], toolScope: ['只读分析'] },
              access: { callableInOrg: true },
              availability: { acceptingTasks: 'accepting' },
              preference: { enabled: true, pending: false, editToken: 'tok-1' },
            },
            {
              expertId: 'exp-2',
              displayName: '性能调优专家',
              summary: { disclosureState: 'available', responsibility: '慢查询诊断', capabilities: ['SQL 调优'], toolScope: [] },
              access: { callableInOrg: true },
              availability: { acceptingTasks: 'paused', reason: '例行维护中' },
              preference: { enabled: false, pending: false, editToken: 'tok-2' },
            },
          ],
        }),
      };
    },
  });

  try {
    harness.render();
    assert.equal(harness.appended.length, 1, 'management panel must inject stylesheet idempotently');
    assert.ok(harness.appended[0].textContent.includes('.forge-experts-ui'));
    assert.ok(harness.appended[0].textContent.includes('--dsw-alias-settings-card-fill'));
    assert.ok(harness.appended[0].textContent.includes('--dsw-alias-border-l3'));
    assert.ok(!harness.appended[0].textContent.includes('--dsw-border-default'));

    await new Promise((r) => setTimeout(r, 25));
    let tree = harness.render();
    assert.equal(catalogCalls.length, 1);

    const rows = collectNodes(tree, (n) => n.type === 'li' && Boolean(n.props?.['data-expert-id']));
    assert.equal(rows.length, 2);
    assert.ok(nodeText(rows[0]).includes('架构评审专家'));
    assert.ok(nodeText(rows[0]).includes('能力与权限详情'));
    assert.ok(nodeText(rows[0]).includes('停用'));
    assert.ok(nodeText(rows[1]).includes('启用'));

    // Status filter: 已启用 shows only exp-1
    const enabledChip = collectNodes(tree, (n) => n.type === 'button' && nodeText(n) === '已启用')[0];
    assert.ok(enabledChip);
    enabledChip.props.onClick();
    tree = harness.render();
    assert.equal(collectNodes(tree, (n) => n.type === 'li' && Boolean(n.props?.['data-expert-id'])).length, 1);

    // Reset filter to 全部 and load more page (deduplicates exp-1 and appends exp-3)
    collectNodes(tree, (n) => n.type === 'button' && nodeText(n) === '全部')[0].props.onClick();
    tree = harness.render();
    const loadMoreBtn = collectNodes(tree, (n) => n.type === 'button' && nodeText(n) === '加载更多专家')[0];
    assert.ok(loadMoreBtn);
    await loadMoreBtn.props.onClick();
    tree = harness.render();
    const allRows = collectNodes(tree, (n) => n.type === 'li' && Boolean(n.props?.['data-expert-id']));
    assert.deepEqual(allRows.map((r) => r.props['data-expert-id']), ['exp-1', 'exp-2', 'exp-3']);
    assert.ok(nodeText(allRows[2]).includes('仅可查看'));

    // Switching to 专家广场 reloads directory view and resets filter
    collectNodes(tree, (n) => n.type === 'button' && nodeText(n) === '专家广场')[0].props.onClick();
    harness.render();
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(catalogCalls.some((url) => url.includes('view=directory')));
  } finally {
    harness.unmount();
  }
});

test('ExpertsManagementPanel preserves reconciliation notice across reload after EXPERT_PREF_SAVE_UNKNOWN', async () => {
  const harness = createPanelHarness({
    fetchImpl: async (url, init) => {
      if (url.includes('/catalog')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            scopeEpoch: 1,
            viewVersion: 1,
            completeness: 'complete',
            page: { nextCursor: null, hasMore: false },
            items: [
              {
                expertId: 'exp-1',
                displayName: '架构评审专家',
                summary: { disclosureState: 'available', responsibility: '架构评审', capabilities: [], toolScope: [] },
                access: { callableInOrg: true },
                availability: { acceptingTasks: 'accepting' },
                preference: { enabled: false, pending: false, editToken: 'tok-save-1' },
              },
            ],
          }),
        };
      }
      if (url.includes('/preferences/exp-1') && init?.method === 'PUT') {
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: { code: 'EXPERT_PREF_SAVE_UNKNOWN' } }),
        };
      }
      if (url.includes('/preferences/exp-1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ settlement: 'saved', enabled: true }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
  });

  try {
    harness.render();
    await new Promise((r) => setTimeout(r, 25));
    let tree = harness.render();
    const enableBtn = collectNodes(tree, (n) => n.type === 'button' && nodeText(n) === '启用')[0];
    assert.ok(enableBtn);
    await enableBtn.props.onClick();
    tree = harness.render();
    const noticeNode = findByTestId(tree, 'fexp-notice');
    assert.ok(noticeNode, 'reconciliation notice must remain visible after reload');
    assert.ok(nodeText(noticeNode).includes('服务端已确认保存'));
  } finally {
    harness.unmount();
  }
});
