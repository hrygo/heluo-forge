import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

function createReactHarness() {
  const states = [];
  const refs = [];
  let stateCursor = 0;
  let refCursor = 0;
  let effects = [];
  let cleanups = [];
  const React = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat().filter((child) => child !== null && child !== undefined && child !== false) };
    },
    useState(initial) {
      const idx = stateCursor++;
      if (!(idx in states)) states[idx] = typeof initial === 'function' ? initial() : initial;
      return [states[idx], (next) => { states[idx] = typeof next === 'function' ? next(states[idx]) : next; }];
    },
    useRef(initial) {
      const idx = refCursor++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useMemo(fn) { return fn(); },
    useCallback(fn) { return fn; },
    useEffect(fn) { effects.push(fn); },
    _render(Component, props) {
      stateCursor = 0;
      refCursor = 0;
      effects = [];
      return Component(props);
    },
    _flushEffects() {
      for (const cleanup of cleanups.splice(0)) cleanup();
      for (const fn of effects.splice(0)) {
        const cleanup = fn();
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      }
    },
    _dispose() {
      for (const cleanup of cleanups.splice(0)) cleanup();
      states.length = 0;
      refs.length = 0;
    },
  };
  return React;
}

function loadWithReact(fetchImpl, { fakeTimers = false } = {}) {
  let loaded = null;
  const React = createReactHarness();
  const intervals = new Map();
  let nextIntervalId = 1;
  const timers = {
    setInterval(fn, ms) {
      const id = nextIntervalId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) { intervals.delete(id); },
    delays() { return Array.from(intervals.values()).map((entry) => entry.ms); },
    run() { for (const entry of [...intervals.values()]) entry.fn(); },
  };
  const window = {
    __ModuleLoader__: {
      load(spec) {
        loaded = spec.factory((id) => {
          if (id === 'react') return React;
          throw new Error(`Unexpected require: ${id}`);
        });
      },
    },
    addEventListener() {},
    removeEventListener() {},
    ...(fakeTimers ? { setInterval: timers.setInterval, clearInterval: timers.clearInterval } : {}),
  };
  const sandbox = {
    window, fetch: fetchImpl, URLSearchParams, encodeURIComponent,
    ...(fakeTimers ? { setInterval: timers.setInterval, clearInterval: timers.clearInterval } : {}),
    setTimeout, clearTimeout, console, Date, Math, JSON, Map, Set, WeakMap, Array, Object, Number, String, Boolean, RegExp, Promise,
  };
  vm.runInNewContext(clientSrc, sandbox);
  return { mod: loaded, React, timers };
}

function walk(node, predicate, matches = []) {
  if (!node || typeof node !== 'object') return matches;
  if (predicate(node)) matches.push(node);
  for (const child of node.children ?? []) walk(child, predicate, matches);
  return matches;
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  return (node.children ?? []).map(textOf).join('');
}

function makeCtx(mountedSession = 's1') {
  const registered = [];
  const tabDefs = [];
  const openCalls = [];
  const scopedEffects = [];
  const outerDisposers = [];
  const slots = {
    inject(_name, fn) { return fn(); },
    register(meta, component) {
      registered.push({ meta, component });
      return () => {};
    },
  };
  const scope = {
    slots,
    sidebarRight: {
      openTab(kind) { openCalls.push(kind); },
      mounted: { getSnapshot: () => mountedSession },
      isExpanded: () => true,
      active: () => null,
    },
    sidebarRightTabs: {
      register(def) { tabDefs.push(def); return () => {}; },
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') scopedEffects.push(dispose);
      return undefined;
    },
  };
  const ctx = {
    slots,
    inject(deps, callback) {
      if (deps.includes('sidebarRight') && deps.includes('sidebarRightTabs')) callback(scope);
      return () => {};
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') outerDisposers.push(dispose);
    },
  };
  return { ctx, registered, tabDefs, openCalls, scopedEffects, outerDisposers };
}

test('right sidebar tab, body, title, and trigger are registered with session-scoped injection', () => {
  const { mod } = loadWithReact(async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) }));
  const { ctx, registered, tabDefs, scopedEffects, outerDisposers } = makeCtx();
  mod.apply(ctx, { dispatchEnabled: true, managementEnabled: true });
  try {
    assert.equal(tabDefs.length, 1);
    assert.equal(tabDefs[0].id, '@heluo/forge-plugin-experts/tasks');
    assert.equal(tabDefs[0].kind, 'forge-experts-tasks');
    assert.equal(tabDefs[0].title(), '专家任务');
    assert.equal(tabDefs[0].guide[0].title(), '专家任务');
    const pane = registered.find(({ meta }) => meta.name === 'sidebar.right.pane.tab');
    assert.ok(pane, 'must register sidebar.right.pane.tab body');
    assert.equal(pane.meta.key, '@heluo/forge-plugin-experts/tasks');
    assert.equal(pane.meta.inject('session-42').sessionId, 'session-42');
    const title = registered.find(({ meta }) => meta.name === 'sidebar.right.pane.tab.title');
    assert.ok(title, 'must register sidebar.right.pane.tab.title');
    assert.equal(title.meta.key, '@heluo/forge-plugin-experts/tasks');
    const trigger = registered.find(({ meta }) => meta.name === 'conversation.input.right' && meta.id === 'forge-experts-tasks-trigger');
    assert.ok(trigger, 'must register a conversation toolbar trigger');
  } finally {
    for (const dispose of outerDisposers.splice(0)) dispose();
    for (const dispose of scopedEffects.splice(0)) dispose();
  }
});

test('get_result tool view observes running results without auto-opening the right sidebar', async () => {
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.includes('/session-tasks')) return { ok: true, status: 200, json: async () => ({ items: [] }) };
    if (href.includes('/tasks/')) return { ok: true, status: 200, json: async () => ({ taskId: 'task_0000000000000001', status: 'running', runGeneration: 1 }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const { mod, React } = loadWithReact(fetchImpl);
  const { ctx, registered, openCalls, outerDisposers, scopedEffects } = makeCtx();
  mod.apply(ctx, { legacyNativeClaims: true, managementEnabled: true });
  try {
    const getResultView = registered.find(({ meta }) => meta.name === 'tool.call.toolview' && meta.key === 'forge_experts_get_result');
    assert.ok(getResultView, 'get_result tool view must be registered');
    mod.markSessionDelegationActivity('s1');
    getResultView.component({ phase: 'result', sessionId: 's1', block: { isError: false, content: [{
      type: 'text', text: JSON.stringify({ taskId: 'task_0000000000000001', status: 'running', runGeneration: 1 }),
    }] } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(openCalls.includes('forge-experts-tasks'), false, 'get_result view must not auto-open the task sidebar');

    const delegateView = registered.find(({ meta }) => meta.name === 'tool.call.toolview' && meta.key === 'forge_experts.delegate');
    assert.ok(delegateView, 'delegate tool view must be registered');
    delegateView.component({ phase: 'result', sessionId: 's1', block: { isError: false, content: [{
      type: 'text', text: JSON.stringify({ taskId: 'task_0000000000000002', status: 'running', runGeneration: 1 }),
    }] } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(openCalls.includes('forge-experts-tasks'), 'delegate view still auto-opens the task sidebar for live running tasks');
  } finally {
    for (const dispose of outerDisposers.splice(0)) dispose();
    for (const dispose of scopedEffects.splice(0)) dispose();
    React._dispose();
  }
});

test('panel renders current session tasks, handles session isolation, polled status, tool observations, and cancel', async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const href = String(url);
    calls.push({ href, method: options.method ?? 'GET', options });
    if (href.includes('/session-tasks?sessionId=s1')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          items: [
            {
              taskId: 'task_aaaaaaaaaaaaaaaa', requestId: 'req-1', expertId: 'exp-1', expertName: 'R10 W7 Expert',
              status: 'accepted', createdAt: new Date(Date.now() - 60000).toISOString(), updatedAt: new Date(Date.now() - 30000).toISOString(),
            },
            {
              taskId: 'task_cccccccccccccccc', requestId: 'req-2', expertId: 'exp-2', expertName: '财务专家',
              status: 'completed', createdAt: '2026-12-29T05:10:00.000Z', updatedAt: '2026-12-29T05:11:00.000Z',
            },
          ],
        }),
      };
    }
    if (href.includes('/session-tasks?sessionId=s2')) {
      return { ok: true, status: 200, json: async () => ({ items: [] }) };
    }
    if (href.endsWith('/tasks/task_aaaaaaaaaaaaaaaa')) {
      return { ok: true, status: 200, json: async () => ({ taskId: 'task_aaaaaaaaaaaaaaaa', status: 'running', runGeneration: 3, resultVersion: 2, cancelRequested: false }) };
    }
    if (href.endsWith('/tasks/task_cccccccccccccccc')) {
      return { ok: true, status: 200, json: async () => ({ taskId: 'task_cccccccccccccccc', status: 'completed', runGeneration: 1, resultVersion: 1 }) };
    }
    if (href.endsWith('/tasks/task_bbbbbbbbbbbbbbbb/cancel')) {
      return { ok: true, status: 200, json: async () => ({ taskId: 'task_bbbbbbbbbbbbbbbb', status: 'cancelling', cancelRequested: true }) };
    }
    if (href.endsWith('/tasks/task_bbbbbbbbbbbbbbbb')) {
      return { ok: true, status: 200, json: async () => ({ taskId: 'task_bbbbbbbbbbbbbbbb', status: 'running', runGeneration: 1 }) };
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const { mod, React } = loadWithReact(fetchImpl);
  const { ctx, outerDisposers, openCalls } = makeCtx();
  mod.apply(ctx, { dispatchEnabled: true, managementEnabled: true });
  try {
    const panel = mod.ExpertTasksPanel;
    let tree = React._render(panel, { sessionId: 's1' });
    React._flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    tree = React._render(panel, { sessionId: 's1' });
    assert.equal(tree.props['data-testid'], 'fexp-tasks-panel');
    const items = walk(tree, (node) => node.props?.['data-testid'] === 'fexp-tasks-item');
    assert.equal(items.length, 2);
    assert.ok(items.some((item) => item.props['data-task-status'] === 'running'));
    assert.ok(items.some((item) => item.props['data-task-status'] === 'completed'));
    assert.match(textOf(tree), /R10 W7 Expert/);
    assert.match(textOf(tree), /执行中/);
    assert.match(textOf(tree), /已完成/);
    assert.match(textOf(tree), /秒/);
    // Replayed stale tool snapshots (accepted) must not downgrade an authoritative running status.
    mod.observeToolTask('s1', {
      taskId: 'task_aaaaaaaaaaaaaaaa', requestId: 'req-1', expertName: 'R10 W7 Expert', status: 'accepted', runGeneration: 3,
    }, { autoOpen: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    tree = React._render(panel, { sessionId: 's1' });
    assert.equal(walk(tree, (node) => node.props?.['data-testid'] === 'fexp-tasks-item' && node.props?.['data-task-status'] === 'running').length, 1);
    const cancelBtn = walk(tree, (node) => node.props?.['data-testid'] === 'fexp-tasks-cancel')[0];
    assert.ok(cancelBtn, 'active task exposes cancel action');
    cancelBtn.props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(calls.some((call) => call.method === 'POST' && call.href.endsWith('/tasks/task_aaaaaaaaaaaaaaaa/cancel')));
    assert.equal(calls.find((call) => call.href.endsWith('/tasks/task_aaaaaaaaaaaaaaaa/cancel')).options.headers['x-forge-experts-request'], '1');

    // Session isolation: s2 has its own empty state and never receives s1's tasks.
    React._dispose();
    tree = React._render(panel, { sessionId: 's2' });
    React._flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    tree = React._render(panel, { sessionId: 's2' });
    assert.match(textOf(tree), /当前会话暂无专家任务/);
    assert.doesNotMatch(textOf(tree), /R10 W7 Expert/);

    // Tool result observation adds a new task and auto-opens the panel only for its session.
    React._dispose();
    mod.markSessionDelegationActivity('s1');
    mod.observeToolTask('s1', {
      taskId: 'task_bbbbbbbbbbbbbbbb', requestId: 'req-3', expertName: '调研专家', status: 'running', acceptedAt: new Date().toISOString(),
    }, { autoOpen: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(openCalls.includes('forge-experts-tasks'));
    tree = React._render(panel, { sessionId: 's1' });
    React._flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    tree = React._render(panel, { sessionId: 's1' });
    assert.match(textOf(tree), /调研专家/);
    mod.observeToolTask('s1', {
      taskId: 'task_bbbbbbbbbbbbbbbb', requestId: 'req-3', expertName: '调研专家', status: 'failed', runGeneration: 1,
    }, { autoOpen: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    tree = React._render(panel, { sessionId: 's1' });
    assert.match(textOf(tree), /失败/);
    assert.match(textOf(tree), /任务执行失败/);
  } finally {
    React._dispose();
    for (const dispose of outerDisposers.splice(0)) dispose();
  }
});

test('task panel sidebar and trigger are not registered and perform no requests when management or dispatch is unavailable', async () => {
  for (const options of [
    { managementEnabled: false, dispatchEnabled: true },
    { managementEnabled: true, dispatchEnabled: false },
    {},
  ]) {
    const calls = [];
    const { mod } = loadWithReact(async (url) => {
      calls.push(String(url));
      return { ok: true, status: 200, json: async () => ({ items: [] }) };
    }, { fakeTimers: true });
    const { ctx, registered, tabDefs, outerDisposers, scopedEffects } = makeCtx();
    mod.apply(ctx, options);
    try {
      assert.equal(tabDefs.length, 0);
      assert.equal(registered.some(({ meta }) => meta.name === 'sidebar.right.pane.tab'), false);
      assert.equal(registered.some(({ meta }) => meta.id === 'forge-experts-tasks-trigger'), false);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(calls.length, 0);
    } finally {
      for (const dispose of outerDisposers.splice(0)) dispose();
      for (const dispose of scopedEffects.splice(0)) dispose();
    }
  }
});

test('empty ordinary conversation performs one load and never schedules polling or re-renders', async () => {
  const calls = [];
  const { mod, React, timers } = loadWithReact(async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => ({ items: [] }) };
  }, { fakeTimers: true });
  const { ctx, registered, outerDisposers, scopedEffects } = makeCtx();
  mod.apply(ctx, { dispatchEnabled: true, managementEnabled: true });
  try {
    const trigger = registered.find(({ meta }) => meta.id === 'forge-experts-tasks-trigger');
    assert.ok(trigger);
    React._render(trigger.component, { sessionId: 'plain-session' });
    React._flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].includes('/session-tasks?sessionId=plain-session'), true);
    assert.deepEqual(timers.delays(), [], 'empty conversation must not schedule any poll or watch timer');
    timers.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls.length, 1, 'no polling request after empty load');
    const node = React._render(trigger.component, { sessionId: 'plain-session' });
    assert.equal(node, null, 'no trigger button is rendered for an empty conversation');
  } finally {
    React._dispose();
    for (const dispose of outerDisposers.splice(0)) dispose();
    for (const dispose of scopedEffects.splice(0)) dispose();
  }
});

test('replayed completed wait/result tool results seed the task trigger and panel without auto-opening or polling', async () => {
  const calls = [];
  const { mod, React, timers } = loadWithReact(async (url) => {
    calls.push(String(url));
    if (String(url).includes('/session-tasks?sessionId=replay-session')) {
      return { ok: true, status: 200, json: async () => ({ items: [] }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  }, { fakeTimers: true });
  const { ctx, registered, outerDisposers, scopedEffects, openCalls } = makeCtx();
  mod.apply(ctx, { legacyNativeClaims: true, managementEnabled: true });
  try {
    const wait = registered.find(({ meta }) => meta.name === 'tool.call.toolview' && meta.key === 'forge_experts_wait_result');
    const resultView = registered.find(({ meta }) => meta.name === 'tool.call.toolview' && meta.key === 'forge_experts_get_result');
    assert.ok(wait && resultView);
    const completed = { taskId: 'task_replay_done', requestId: 'req-replay', expertName: 'NoWarmPool ZT-Off Tester', status: 'completed', runGeneration: 1 };
    for (const view of [wait, resultView]) {
      const rendered = view.component({ phase: 'result', sessionId: 'replay-session', block: { isError: false, content: [{ type: 'text', text: JSON.stringify(completed) }] } });
      assert.equal(rendered, null, 'wait/result views must not render duplicate status cards');
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(openCalls.length, 0, 'historical replay must never auto-open the right sidebar');

    const panel = mod.ExpertTasksPanel;
    React._render(panel, { sessionId: 'replay-session' });
    React._flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const tree = React._render(panel, { sessionId: 'replay-session' });
    assert.match(textOf(tree), /NoWarmPool ZT-Off Tester/);
    assert.match(textOf(tree), /已完成/);
    const trigger = registered.find(({ meta }) => meta.id === 'forge-experts-tasks-trigger');
    React._render(trigger.component, { sessionId: 'replay-session' });
    React._flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const triggerNode = React._render(trigger.component, { sessionId: 'replay-session' });
    assert.ok(triggerNode && textOf(triggerNode).includes('专家任务'));
    assert.deepEqual(timers.delays(), [], 'completed-task replay must not schedule polling');
    assert.ok(calls.some((url) => url.includes('/session-tasks?sessionId=replay-session')));
  } finally {
    React._dispose();
    for (const dispose of outerDisposers.splice(0)) dispose();
    for (const dispose of scopedEffects.splice(0)) dispose();
  }
});

test('opening a session with completed tasks shows the trigger and opens the task tab once without polling', async () => {
  const calls = [];
  const { mod, React, timers } = loadWithReact(async (url) => {
    calls.push(String(url));
    if (String(url).includes('/session-tasks?sessionId=done-session')) {
      return {
        ok: true, status: 200,
        json: async () => ({ items: [{
          taskId: 'task_done_0001', requestId: 'req-done', expertId: 'exp-1', expertName: 'NoWarmPool ZT-Off Tester',
          status: 'completed', runGeneration: 1, createdAt: '2026-12-29T10:36:21.722Z', updatedAt: '2026-12-29T10:36:54.661Z',
        }] }),
      };
    }
    throw new Error('unexpected fetch ' + String(url));
  }, { fakeTimers: true });
  const { ctx, registered, outerDisposers, scopedEffects, openCalls } = makeCtx('done-session');
  mod.apply(ctx, { dispatchEnabled: true, managementEnabled: true });
  try {
    const trigger = registered.find(({ meta }) => meta.id === 'forge-experts-tasks-trigger');
    assert.ok(trigger);
    React._render(trigger.component, { sessionId: 'done-session' });
    React._flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const node = React._render(trigger.component, { sessionId: 'done-session' });
    assert.ok(node && textOf(node).includes('专家任务'));
    assert.ok(openCalls.includes('forge-experts-tasks'), 'session task tab should be revealed once');
    assert.equal(openCalls.filter((kind) => kind === 'forge-experts-tasks').length, 1);
    assert.deepEqual(timers.delays(), [], 'completed task sessions must not poll');
    const panel = mod.ExpertTasksPanel;
    React._render(panel, { sessionId: 'done-session' });
    React._flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const tree = React._render(panel, { sessionId: 'done-session' });
    assert.match(textOf(tree), /已完成/);
    assert.equal(openCalls.filter((kind) => kind === 'forge-experts-tasks').length, 1, 'trigger/tab open is idempotent');
  } finally {
    React._dispose();
    for (const dispose of outerDisposers.splice(0)) dispose();
    for (const dispose of scopedEffects.splice(0)) dispose();
  }
});

test('terminal task recovers to queued/running on followup with generation change, while replayed old results do not auto-open', async () => {
  let phase = 'completed';
  const oldAt = new Date(Date.now() - 120000).toISOString();
  const newAt = new Date().toISOString();
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.includes('/session-tasks?sessionId=followup-session')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          items: [phase === 'completed'
            ? { taskId: 'task_followup_0001', requestId: 'req-1', expertId: 'exp-1', expertName: 'R10 W7 Expert', status: 'completed', runGeneration: 1, createdAt: oldAt, updatedAt: oldAt }
            : { taskId: 'task_followup_0001', requestId: 'req-2', expertId: 'exp-1', expertName: 'R10 W7 Expert', status: 'queued', runGeneration: 2, createdAt: oldAt, updatedAt: newAt }],
        }),
      };
    }
    if (href.endsWith('/tasks/task_followup_0001')) {
      return { ok: true, status: 200, json: async () => ({
        taskId: 'task_followup_0001',
        status: phase === 'completed' ? 'completed' : 'running',
        runGeneration: phase === 'completed' ? 1 : 2,
        resultVersion: phase === 'completed' ? 1 : 1,
      }) };
    }
    throw new Error(`unexpected fetch ${href}`);
  };
  const { mod, React, timers } = loadWithReact(fetchImpl, { fakeTimers: true });
  const { ctx, outerDisposers, scopedEffects, openCalls } = makeCtx('followup-session');
  mod.apply(ctx, { dispatchEnabled: true, managementEnabled: true });
  try {
    const panel = mod.ExpertTasksPanel;
    React._render(panel, { sessionId: 'followup-session' });
    React._flushEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    let tree = React._render(panel, { sessionId: 'followup-session' });
    assert.ok(walk(tree, (node) => node.props?.['data-testid'] === 'fexp-tasks-item' && node.props['data-task-status'] === 'completed').length);
    assert.equal(openCalls.length, 0, 'initial load never auto-opens the sidebar');
    assert.deepEqual(timers.delays(), []);

    // Replay of a historical tool result must neither downgrade completed nor auto-open the panel.
    mod.observeToolTask('followup-session', {
      taskId: 'task_followup_0001', requestId: 'req-1', expertName: 'R10 W7 Expert', status: 'running', runGeneration: 1,
    }, { autoOpen: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    tree = React._render(panel, { sessionId: 'followup-session' });
    assert.ok(walk(tree, (node) => node.props?.['data-testid'] === 'fexp-tasks-item' && node.props['data-task-status'] === 'completed').length);
    assert.equal(openCalls.length, 0);

    // Live followup activity discovers the new generation, overrides the old terminal state, polls and auto-opens.
    phase = 'followup';
    mod.markSessionDelegationActivity('followup-session');
    for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    tree = React._render(panel, { sessionId: 'followup-session' });
    const item = walk(tree, (node) => node.props?.['data-testid'] === 'fexp-tasks-item')[0];
    assert.ok(['queued', 'running'].includes(item.props['data-task-status']), `expected active status after followup, got ${item.props['data-task-status']}`);
    assert.match(textOf(tree), /g2/);
    assert.ok(openCalls.includes('forge-experts-tasks'), 'live delegation auto-opens the task panel');
    assert.ok(timers.delays().includes(3000), 'active followup starts status polling');
  } finally {
    React._dispose();
    for (const dispose of outerDisposers.splice(0)) dispose();
    for (const dispose of scopedEffects.splice(0)) dispose();
  }
});

test('cancel rejection shows an error and a successful subsequent poll clears it', async () => {
  let cancelFails = true;
  const fetchImpl = async (url, options = {}) => {
    const href = String(url);
    if (href.includes('/session-tasks?sessionId=cancel-session')) {
      return { ok: true, status: 200, json: async () => ({
        items: [{ taskId: 'task_cancel_0001', requestId: 'req-1', expertId: 'exp-1', expertName: 'R10 W7 Expert', status: 'running', runGeneration: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
      }) };
    }
    if (href.endsWith('/tasks/task_cancel_0001/cancel') && options.method === 'POST') {
      return cancelFails
        ? { ok: false, status: 503, json: async () => ({ error: { code: 'EXPERT_REQUEST_FAILED' } }) }
        : { ok: true, status: 200, json: async () => ({ taskId: 'task_cancel_0001', status: 'cancelled', runGeneration: 1 }) };
    }
    if (href.endsWith('/tasks/task_cancel_0001')) {
      return { ok: true, status: 200, json: async () => ({ taskId: 'task_cancel_0001', status: 'running', runGeneration: 1 }) };
    }
    throw new Error(`unexpected fetch ${href}`);
  };
  const { mod, React, timers } = loadWithReact(fetchImpl, { fakeTimers: true });
  const { ctx, outerDisposers, scopedEffects } = makeCtx();
  mod.apply(ctx, { dispatchEnabled: true, managementEnabled: true });
  try {
    const panel = mod.ExpertTasksPanel;
    React._render(panel, { sessionId: 'cancel-session' });
    React._flushEffects();
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    let tree = React._render(panel, { sessionId: 'cancel-session' });
    const cancelBtn = walk(tree, (node) => node.props?.['data-testid'] === 'fexp-tasks-cancel')[0];
    assert.ok(cancelBtn);
    cancelBtn.props.onClick();
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    tree = React._render(panel, { sessionId: 'cancel-session' });
    assert.match(textOf(tree), /操作未完成/);
    timers.run();
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    tree = React._render(panel, { sessionId: 'cancel-session' });
    assert.doesNotMatch(textOf(tree), /操作未完成/);
    cancelFails = false;
  } finally {
    React._dispose();
    for (const dispose of outerDisposers.splice(0)) dispose();
    for (const dispose of scopedEffects.splice(0)) dispose();
  }
});
