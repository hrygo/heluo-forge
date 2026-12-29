import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

function loadClientModule({ eventSources = [], fetchImpl = null, react = null } = {}) {
  let moduleDef = null;
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;

  class FakeEventSource {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;

    constructor(url) {
      this.url = url;
      this.closed = false;
      this.readyState = FakeEventSource.CONNECTING;
      this.onmessage = null;
      this.onerror = null;
      eventSources.push(this);
    }
    emit(payload) {
      this.readyState = FakeEventSource.OPEN;
      this.onmessage?.({ data: JSON.stringify(payload) });
    }
    fail(readyState = FakeEventSource.CONNECTING) {
      this.readyState = readyState;
      this.onerror?.(new Error('sse-drop'));
    }
    close() {
      this.closed = true;
      this.readyState = FakeEventSource.CLOSED;
    }
  }

  globalThis.window = {
    __ModuleLoader__: {
      load(def) { moduleDef = def; },
    },
    EventSource: FakeEventSource,
  };
  if (fetchImpl) globalThis.fetch = fetchImpl;

  const runner = new Function(clientSource);
  runner();

  const exported = moduleDef.factory((dep) => {
    if (dep === 'react') {
      return react ?? {
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
        useRef: (init) => ({ current: init }),
        useCallback: (fn) => fn,
        useEffect: () => {},
      };
    }
    throw new Error(`Unexpected client require: ${dep}`);
  });

  const restore = () => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  };

  return { moduleDef, exported, restore };
}

test('DSH native @ source uses the isolated preview without binding a submission', async () => {
  const requests = [];
  let previewEnabled = true;
  const { exported, restore } = loadClientModule({
    fetchImpl: async (url, options) => {
      requests.push({ url: new URL(url, 'http://localhost'), signal: options?.signal });
      if (!previewEnabled) return Response.json({ error: { code: 'EXPERT_MENTIONS_DISABLED' } }, { status: 404 });
      return Response.json({ candidates: [{ expertId: 'research', displayName: 'Research expert' }] });
    },
  });
  try {
    let source;
    let disposeSource;
    let disposed = false;
    exported.apply({
      inject(services, apply) {
        if (services[0] !== 'inputTriggers') return;
        assert.deepEqual(services, ['inputTriggers']);
        apply({
          get: () => ({ registerSource(spec) { source = spec; return () => { disposed = true; }; } }),
          effect(register) { disposeSource = register(); },
        });
      },
      effect(register) { register(); },
    }, { legacyNativeClaims: true });
    assert.equal(source?.trigger, '@');
    const signal = new AbortController().signal;
    assert.deepEqual(await source.candidates({ sessionId: 'session-1' }, { query: 'research', signal }), [
      { name: 'research', label: 'Research expert' },
    ]);
    assert.equal(requests[0].url.searchParams.get('sessionId'), 'session-1');
    assert.equal(requests[0].url.searchParams.get('query'), 'research');
    assert.equal(requests[0].url.searchParams.get('previewOnly'), '1');
    assert.equal(requests[0].signal, signal);
    previewEnabled = false;
    assert.deepEqual(await source.candidates({ sessionId: 'session-1' }, { query: '' }), []);
    assert.deepEqual(source.onPick({ candidate: { name: 'research', label: 'Research expert' } }), {
      text: '@Research expert ',
    });
    assert.deepEqual(source.onPick({ candidate: { name: 'research' } }), { text: '@research ' });
    assert.equal(source.onPick(), undefined);
    assert.equal(source.onPick({ candidate: {} }), undefined);
    assert.equal(source.prepareSubmit, undefined);
    disposeSource();
    assert.equal(disposed, true);
  } finally {
    restore();
  }
});

test('native expert pick claims the real DSH submit and binds the exact draft before forwarding', async () => {
  const requests = [];
  const sent = [];
  const { exported, restore } = loadClientModule({
    fetchImpl: async (url, options = {}) => {
      requests.push({ url, options });
      if (String(url).includes('/mentions?')) return Response.json({
        dispatchEnabled: true, scopeEpoch: 3, viewVersion: 7,
        candidates: [{ expertId: 'ceo', displayName: 'CEO', scopeEpoch: 3, viewVersion: 7 }],
      });
      if (String(url).endsWith('/selections')) return Response.json({
        selectionToken: 'a'.repeat(48), expertId: 'ceo', sessionId: 'session-1', scopeEpoch: 3,
      }, { status: 201 });
      throw new Error(`Unexpected request: ${url}`);
    },
  });
  try {
    let source;
    exported.apply({
      inject(_services, register) {
        if (_services[0] !== 'inputTriggers') return;
        register({
          get: () => ({ registerSource(spec) { source = spec; return () => {}; } }),
          effect(registerEffect) { registerEffect(); },
        });
      },
      effect(registerEffect) { registerEffect(); },
    }, { legacyNativeClaims: true });
    const [candidate] = await source.candidates({ sessionId: 'session-1' }, { query: '', position: 'leading' });
    const picked = source.onPick({ candidate, session: { sessionId: 'session-1' }, position: 'leading' });
    assert.ok(picked.claim, 'A production pick must claim native submission rather than insert plain text');
    assert.equal(picked.claim.token, '@CEO ');
    assert.equal(requests.length, 1, 'Picking does not create a task');
    const outcome = await picked.claim.submit('Calculate 17 * 23', {
      get: (name) => name === 'conversation' ? { send: async (text) => { sent.push(text); } }
        : name === 'sessions' ? { scopeOf: () => 'session-1' } : undefined,
    }, []);
    assert.deepEqual(outcome, { kind: 'success' });
    assert.deepEqual(JSON.parse(requests[1].options.body), {
      expertId: 'ceo', sessionId: 'session-1', scopeEpoch: 3, viewVersion: 7, taskText: 'Calculate 17 * 23',
    });
    assert.equal(sent.length, 1);
    assert.ok(sent[0].includes('a'.repeat(48)));
    assert.ok(sent[0].includes('name="CEO"'));
    assert.ok(sent[0].endsWith('Calculate 17 * 23'));
    await assert.rejects(() => picked.claim.submit('task', {}, [{ type: 'file', receiptId: 'file-1' }]), /attachment/i);
  } finally {
    restore();
  }
});

function nativeSubmitHarness({ options = { legacyNativeClaims: true }, send = async () => {}, prepare = null } = {}) {
  const requests = [];
  const eventSources = [];
  const registered = [];
  const effects = [];
  const stateSlots = [];
  let stateIndex = 0;
  let sessionId = 'session-1';
  let source;
  const conversation = {
    send,
    input: {
      requestDraftInitialization(binding, options) {
        restored.push({ binding, options });
        return 'applied';
      },
    },
  };
  const restored = [];
  const binding = { sessionId: 'session-1' };
  const sessions = { scopeOf: () => sessionId, binding: (id) => id === binding.sessionId ? binding : undefined };
  const loaded = loadClientModule({
    eventSources,
    react: {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState(initial) {
        const index = stateIndex++;
        if (!(index in stateSlots)) stateSlots[index] = typeof initial === 'function' ? initial() : initial;
        return [stateSlots[index], (next) => { stateSlots[index] = typeof next === 'function' ? next(stateSlots[index]) : next; }];
      },
      useRef: (initial) => ({ current: initial }),
      useCallback: (callback) => callback,
      useEffect(register) { const dispose = register(); if (typeof dispose === 'function') effects.push(dispose); },
    },
    fetchImpl: async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url).includes('/mentions?')) return Response.json({
        dispatchEnabled: true, scopeEpoch: 3, viewVersion: 7,
        candidates: [{ expertId: 'ceo', displayName: 'CEO' }],
      });
      if (String(url).endsWith('/selections')) return prepare ? prepare() : Response.json({
        selectionToken: 'a'.repeat(48), expertId: 'ceo', sessionId: 'session-1', scopeEpoch: 3,
        draftRecoveryId: 'b'.repeat(32), draftDigest: 'digest-1',
      }, { status: 201 });
      if (String(url).endsWith('/turns/finalized')) return Response.json({ turns: [] });
      if (String(url).endsWith('/tasks/reconcile')) return Response.json({ reconciled: [] });
      throw new Error(`Unexpected request: ${url}`);
    },
  });
  const actx = { get: (name) => name === 'conversation' ? conversation : name === 'sessions' ? sessions : undefined };
  loaded.exported.apply({
    slots: {
      inject(_name, register) { register(); return () => {}; },
      register(meta, component) { registered.push({ meta, component }); return () => {}; },
    },
    inject(_services, register) {
      if (_services[0] !== 'inputTriggers') return;
      register({
        get: () => ({ registerSource(spec) { source = spec; return () => {}; } }),
        effect(registerEffect) { const dispose = registerEffect(); if (typeof dispose === 'function') effects.push(dispose); },
      });
    },
    effect(registerEffect) { const dispose = registerEffect(); if (typeof dispose === 'function') effects.push(dispose); },
  }, options);
  return {
    candidates: () => source.candidates({ sessionId: 'session-1' }, { query: '', position: 'leading' }),
    ...loaded, requests, eventSources, registered, actx, restored,
    setSession(value) { sessionId = value; },
    renderNotice(node) { stateIndex = 0; return node.type(node.props); },
    async pick() {
      const [candidate] = await source.candidates({ sessionId: 'session-1' }, { query: '', position: 'leading' });
      return source.onPick({ candidate, session: { sessionId: 'session-1' }, position: 'leading' }).claim;
    },
    renderDock() {
      stateIndex = 0;
      const entry = registered.find(({ meta }) => meta.name === 'conversation.composer.dock');
      assert.ok(entry, 'Native submission status must have a real composer slot');
      return entry.component({ sessionId: 'session-1', useSession: (select) => select({ sessionId: 'session-1' }) });
    },
    dispose() { for (const dispose of effects.splice(0)) dispose(); loaded.restore(); },
  };
}

function findClientNodes(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) findClientNodes(child, predicate, found);
  return found;
}

test('DSH synced references enable native @ only when the Host confirms delegation', async () => {
  const options = new Proxy({}, { get: () => ({ getSnapshot: () => undefined }) });
  const harness = nativeSubmitHarness({ options });
  try {
    const stream = harness.eventSources[0];
    const ready = { type: 'ready', scopeEpoch: 3, viewVersion: 7 };
    assert.deepEqual(await harness.candidates(), []);
    stream.emit(ready);
    assert.deepEqual(await harness.candidates(), []);
    assert.equal(harness.requests.some(({ url }) => url.includes('/mentions?')), false);
    stream.emit({ ...ready, nativeMentionsEnabled: true });
    const claim = await harness.pick();
    assert.equal(claim.token, '@CEO ');
    stream.emit({ ...ready, nativeMentionsEnabled: false });
    await assert.rejects(() => claim.submit('stale task', harness.actx), /选择/u);
    assert.equal(harness.requests.some(({ url }) => url.endsWith('/selections')), false);
    assert.deepEqual(await harness.candidates(), []);
  } finally {
    harness.dispose();
  }
});

test('native @ can retry after the Host disables delegation while preparing a selection', async () => {
  let finish;
  const harness = nativeSubmitHarness({
    options: { legacyNativeClaims: { getSnapshot: () => undefined } },
    prepare: () => new Promise((resolve) => { finish = resolve; }),
  });
  try {
    const ready = (nativeMentionsEnabled) => harness.eventSources[0].emit({
      type: 'ready', scopeEpoch: 3, viewVersion: 7, nativeMentionsEnabled,
    });
    ready(true);
    const claim = await harness.pick();
    const pending = claim.submit('first task', harness.actx);
    ready(false);
    finish(Response.json({}));
    await assert.rejects(pending, /选择/u);
    ready(true);
    const next = await harness.pick();
    const retry = next.submit('retry', harness.actx);
    finish(Response.json({ error: { code: 'EXPERT_SELECTION_INVALID' } }, { status: 409 }));
    await assert.rejects(retry, /选择/u);
    assert.equal(harness.requests.filter(({ url }) => url.endsWith('/selections')).length, 2);
  } finally {
    harness.dispose();
  }
});

test('native submit verifies actual scope before preparing and after asynchronous preparation', async () => {
  let finishPrepare;
  let delayed = false;
  const sent = [];
  const harness = nativeSubmitHarness({
    send: async (text) => sent.push(text),
    prepare: () => delayed ? new Promise((resolve) => { finishPrepare = resolve; }) : Response.json({
      selectionToken: 'a'.repeat(48), expertId: 'ceo', sessionId: 'session-1', scopeEpoch: 3,
    }),
  });
  try {
    const claim = await harness.pick();
    harness.setSession('session-2');
    await assert.rejects(() => claim.submit('cross-session task', harness.actx), /会话|选择/u);
    assert.equal(harness.requests.filter(({ url }) => url.endsWith('/selections')).length, 0);
    harness.setSession('session-1');
    delayed = true;
    const pending = claim.submit('original task', harness.actx);
    await Promise.resolve();
    harness.setSession('session-2');
    finishPrepare(Response.json({ selectionToken: 'a'.repeat(48), expertId: 'ceo', sessionId: 'session-1', scopeEpoch: 3 }));
    await assert.rejects(() => pending, /会话|选择/u);
    assert.equal(sent.length, 0);
  } finally { harness.dispose(); }
});

test('native acceptance-unknown blocks duplicate submission and a fresh pick without creating a second selection', async () => {
  let sends = 0;
  const harness = nativeSubmitHarness({ send: async () => { sends += 1; throw new TypeError('connection lost'); } });
  try {
    const claim = await harness.pick();
    await assert.rejects(() => claim.submit('ambiguous task', harness.actx), /受理|确认|未知/u);
    await assert.rejects(() => claim.submit('ambiguous task', harness.actx), /受理|确认|未知/u);
    const repicked = await harness.pick();
    await assert.rejects(() => repicked.submit('ambiguous task', harness.actx), /受理|确认|未知/u);
    assert.equal(sends, 1);
    assert.equal(harness.requests.filter(({ url }) => url.endsWith('/selections')).length, 1);
    const dock = harness.renderDock();
    assert.match(JSON.stringify(dock), /受理|确认|未知/u);
    assert.equal(findClientNodes(dock, (node) => node.props?.['data-testid'] === 'fexp-native-recover').length, 0);
  } finally { harness.dispose(); }
});

test('native finalized turn offers explicit draft recovery through the real input API and clears it on scope change', async () => {
  const harness = nativeSubmitHarness();
  try {
    harness.renderDock();
    const claim = await harness.pick();
    assert.deepEqual(await claim.submit('recover this exact task', harness.actx), { kind: 'success' });
    const stream = harness.eventSources[0];
    stream.emit({ type: 'turn-finalized', sessionId: 'session-1', scopeEpoch: 3,
      draftRecoveryId: 'b'.repeat(32), status: 'model_did_not_delegate', preserveDraft: true });
    const recover = findClientNodes(harness.renderDock(), (node) => node.props?.['data-testid'] === 'fexp-native-recover')[0];
    assert.ok(recover, 'A real composer action must recover an accepted draft');
    assert.equal(harness.restored.length, 0, 'Recovery never overwrites input automatically');
    recover.props.onClick();
    assert.deepEqual(harness.restored[0].options, { prompt: 'recover this exact task', whenDraftExists: 'append' });
    stream.emit({ type: 'scope-changed', scopeEpoch: 4 });
    recover.props.onClick();
    assert.equal(harness.restored.length, 1, 'An old recovery action cannot restore another identity’s draft');
    assert.equal(harness.renderDock(), null);
  } finally { harness.dispose(); }
});

test('expert labels survive host text redraws and remounts without touching assistant replies', () => {
  const start = clientSource.indexOf('function mountExpertMessageLabels()');
  const end = clientSource.indexOf('function NativeSubmissionDock', start);
  let notify;
  const makeNode = () => {
    const text = { data: '', replaceData(i, n, value) { this.data = value + this.data.slice(n); } };
    const node = { nodeType: 1, text, closest: selector => selector.includes('data-slot')
      ? node : { querySelector: () => node } };
    text.parentElement = node;
    return node;
  };
  const node = makeNode();
  const document = { body: { nodeType: 1, closest: () => null, querySelectorAll: () => [node] },
    createTreeWalker: el => ({ nextNode: () => el.text }) };
  const observer = class {
    constructor(fn) { notify = fn; }
    observe() {}
    disconnect() {}
  };
  const header = '<forge-experts-selection token="' + 'a'.repeat(48) + '" name="Demo%20Expert">\n';
  node.text.data = header + 'draft';
  const stop = new Function('document', 'MutationObserver', 'NodeFilter',
    clientSource.slice(start, end) + '; return mountExpertMessageLabels()')(document, observer, { SHOW_TEXT: 4 });
  try {
    assert.equal(node.text.data, '@Demo Expert draft');
    node.text.data = header + 'edited';
    notify([{ type: 'characterData', target: node.text }]);
    notify([{ type: 'characterData', target: node.text }]);
    assert.equal(node.text.data, '@Demo Expert edited');
    const restored = makeNode();
    restored.text.data = header + 'history';
    notify([{ type: 'childList', addedNodes: [restored] }]);
    assert.equal(restored.text.data, '@Demo Expert history');
    restored.closest = selector => selector.includes('data-slot') ? restored : null;
    restored.text.data = header + 'quoted';
    notify([{ type: 'childList', addedNodes: [restored] }]);
    assert.equal(restored.text.data, header + 'quoted');
  } finally { stop(); }
});

test('background wait notice expires, can be dismissed and stays hidden on replay', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const harness = nativeSubmitHarness();
  try {
    const wait = harness.registered.find(({ meta }) => meta.key === 'forge_experts_wait_result');
    const result = { taskId: 'task-1', status: 'running', waitTimedOut: true, waitTimedOutAt: Date.now() };
    const node = wait.component({ phase: 'result', block: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
    const first = harness.renderNotice(node);
    assert.equal(first.props.role, 'status');
    first.children[1].props.onClick();
    assert.equal(harness.renderNotice(node), null);
    assert.ok(node.type(node.props));
    t.mock.timers.tick(6000);
    assert.equal(node.type(node.props), null);
    assert.equal(harness.requests.length, 0);
  } finally { harness.dispose(); }
});

test('native task presentation registers supported keyed tool views and reads actual tool result content', () => {
  const harness = nativeSubmitHarness();
  try {
    assert.equal(harness.registered.some(({ meta }) => meta.name === 'chat.taskCard'), false);
    const view = harness.registered.find(({ meta }) => meta.name === 'tool.call.toolview' && meta.key === 'forge_experts.delegate');
    assert.ok(view);
    assert.equal(view.component({ phase: 'result', block: { isError: true, content: [] } }), null);
    assert.equal(view.component({ phase: 'running', block: { isError: false, content: [] } }), null);
    assert.equal(view.component({ phase: 'call', block: { isError: false, content: [] } }), null);
    const wait = harness.registered.find(({ meta }) => meta.key === 'forge_experts_wait_result');
    const legacy = { taskId: 'task-1', status: 'running', waitTimedOut: true };
    assert.equal(wait.component({ phase: 'result', block: { content: [{ type: 'text', text: JSON.stringify(legacy) }] } }), null);
    for (const state of ['failed', 'waiting_user', 'cancelled']) {
      const result = { taskId: 'task-1', status: state };
      const notice = wait.component({ phase: 'result', block: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
      assert.equal(notice.type(notice.props).props.role, 'status');
    }
    const waitDone = wait.component({ phase: 'result', sessionId: 'session-1', block: { isError: false, content: [{
      type: 'text',
      text: JSON.stringify({ taskId: 'task-1', status: 'completed', artifacts: [{ id: 'a1', label: 'report.pdf', authorized: true, downloadable: true }] }),
    }] } });
    assert.equal(waitDone, null, 'wait_result must not render a duplicate status card');
    const resultView = harness.registered.find(({ meta }) => meta.key === 'forge_experts.get_result');
    assert.ok(resultView);
    const getDone = resultView.component({ phase: 'result', sessionId: 'session-1', block: { isError: false, content: [{
      type: 'text',
      text: JSON.stringify({ taskId: 'task-1', status: 'completed', summary: 'done' }),
    }] } });
    assert.equal(getDone, null, 'get_result must not render a duplicate status card');
    const rendered = view.component({ phase: 'result', block: { isError: false, content: [
      { type: 'text', text: JSON.stringify({ taskId: 'task-1', requestId: 'request-1', status: 'running' }) },
    ] } });
    assert.equal(rendered.type, harness.exported.ExpertTaskStatusCard);
    assert.equal(rendered.props.initialTask.taskId, 'task-1');
    assert.equal(rendered.props.initialTask.status, 'running');
  } finally { harness.dispose(); }
});

test('client single bundle registers settings.section, keeps production @ trigger closed, and disposes cleanly', () => {
  const { moduleDef, exported, restore } = loadClientModule();
  try {
    assert.equal(moduleDef?.id, '@heluo/forge-plugin-experts');
    assert.deepEqual(exported.inject, ['slots']);
    const registeredSections = [];
    let disposedCount = 0;
    let triggerCalled = false;
    const disposers = [];
    const ctx = {
      slots: {
        inject(_slotName, fn) {
          fn();
          return () => { disposedCount += 1; };
        },
        register(meta, component) {
          registeredSections.push({ meta, component });
          return () => {};
        },
      },
      inputTriggers: {
        registerSource() {
          triggerCalled = true;
          return () => {};
        },
      },
      effect(register) {
        const disposer = register();
        if (typeof disposer === 'function') disposers.push(disposer);
      },
    };

    exported.apply(ctx);
    assert.equal(registeredSections.length, 4);
    assert.equal(registeredSections[0].meta.name, 'settings.section');
    assert.equal(registeredSections[0].meta.id, 'forge-experts');
    assert.equal(registeredSections[0].meta.label(), '专家智能体');
    assert.equal(registeredSections[1].meta.name, 'sidebar.footer.action');
    assert.equal(registeredSections[2].meta.name, 'shell.overlay');
    assert.equal(registeredSections[3].meta.name, 'chat.taskCard');
    assert.equal(registeredSections[3].meta.id, 'forge-experts-task-card');
    assert.equal(registeredSections[3].meta.label(), '专家任务状态');
    assert.equal(triggerCalled, false, 'production @ trigger must remain closed by default');

    for (const fn of disposers) fn();
    assert.equal(disposedCount, 4, 'all slot registrations must be released through the Cordis effect');
  } finally {
    restore();
  }
});

test('isolated mentions preview registers @ group, validates onPick version, resets version on dropGroup, drops group on SSE invalidation/disconnect without touching native groups, and restores on ready', async () => {
  const eventSources = [];
  let releaseDelayedFetch;
  let callIndex = 0;

  const fetchImpl = async (url) => {
    callIndex += 1;
    if (url.includes('query=slow')) {
      await new Promise((resolve) => { releaseDelayedFetch = resolve; });
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          scopeEpoch: 2,
          viewVersion: callIndex,
          candidates: [
            {
              expertId: 'exp-1',
              displayName: '经营分析专家',
              disambiguation: '财务组',
              responsibility: '报表分析',
              scopeEpoch: 2,
              viewVersion: callIndex,
            },
          ],
        };
      },
    };
  };

  const { exported, restore } = loadClientModule({ eventSources, fetchImpl });
  try {
    const activeGroups = new Map([
      ['native-files', { id: 'native-files', trigger: '@' }],
      ['native-sessions', { id: 'native-sessions', trigger: '@' }],
    ]);
    let registerCalls = 0;
    let unregisterCalls = 0;
    const disposeCallbacks = [];

    const ctx = {
      slots: {
        inject(_name, fn) { fn(); return () => {}; },
        register() { return () => {}; },
      },
      inputTriggers: {
        registerSource(spec) {
          registerCalls += 1;
          activeGroups.set(spec.id, spec);
          return () => {
            unregisterCalls += 1;
            activeGroups.delete(spec.id);
          };
        },
      },
      effect(register) {
        const disposer = register();
        if (typeof disposer === 'function') disposeCallbacks.push(disposer);
      },
    };

    exported.apply(ctx, { isolatedMentionsPreview: true });
    assert.equal(registerCalls, 1);
    assert.equal(activeGroups.has('forge-experts-mentions'), false, 'legacy @ expert mention group must be retired (V1.1.0 §3.1)');
    assert.equal(activeGroups.has('forge-experts-submit-bridge'), true);
    assert.equal(activeGroups.has('native-files'), true);

    // Track B zero-candidate adapter: query() always returns [] and onPick() rejects @ expert picks.
    const source = activeGroups.get('forge-experts-submit-bridge');
    assert.deepEqual(await source.query('', { sessionId: 'sess-1' }), []);
    assert.deepEqual(source.onPick({ expertId: 'exp-1', scopeEpoch: 2, viewVersion: 3 }), { accepted: false, reason: 'EXPERT_AT_MENTIONS_RETIRED' });

    // SSE disconnect drops the submit bridge without touching native @ groups.
    assert.equal(eventSources.length, 1);
    eventSources[0].fail();
    assert.equal(unregisterCalls, 1);
    assert.equal(activeGroups.has('forge-experts-submit-bridge'), false);
    assert.equal(activeGroups.has('native-files'), true, 'native file group must remain untouched');
    assert.equal(activeGroups.has('native-sessions'), true, 'native session group must remain untouched');

    // Reconnect ready re-registers the submit bridge; preference-updated drops and refreshes it.
    eventSources[0].emit({ type: 'ready', scopeEpoch: 2, viewVersion: 3 });
    assert.equal(registerCalls, 2);
    assert.equal(activeGroups.has('forge-experts-submit-bridge'), true);

    eventSources[0].emit({ type: 'preference-updated', scopeEpoch: 2, viewVersion: 4 });
    assert.equal(unregisterCalls, 2);
    assert.equal(registerCalls, 3);

    for (const fn of disposeCallbacks) fn();
    assert.equal(activeGroups.has('forge-experts-submit-bridge'), false);
    assert.equal(eventSources[0].closed, true);
  } finally {
    restore();
  }
});

test('production dispatchEnabled mounts @ source with disambiguated homonymous labels, prepareSubmit binding, and draft preservation on revocation/stale pick (#245/#246)', async () => {
  const eventSources = [];
  const postBodies = [];
  let nextSelectionResponse = {
    ok: true,
    status: 201,
    body: {
      selectionToken: 'sel-prod-1',
      expertId: 'exp-fin-2',
      sessionId: 'sess-1',
      draftDigest: 'sha256:abc',
      expiresAt: '2030-01-01T00:02:00.000Z',
    },
  };

  const fetchImpl = async (url, init) => {
    if (url.includes('/mentions')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            scopeEpoch: 5,
            viewVersion: 7,
            candidates: [
              { expertId: 'exp-fin-1', displayName: '经营分析专家', disambiguation: '华东区', responsibility: '区域报表', scopeEpoch: 5, viewVersion: 7 },
              { expertId: 'exp-fin-2', displayName: '经营分析专家', responsibility: '集团汇总', scopeEpoch: 5, viewVersion: 7 },
            ],
          };
        },
      };
    }
    if (url.includes('/selections') && init?.method === 'POST') {
      postBodies.push(JSON.parse(init.body));
      const res = nextSelectionResponse;
      return { ok: res.ok, status: res.status, async json() { return res.body; } };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const { exported, restore } = loadClientModule({ eventSources, fetchImpl });
  try {
    let registeredSpec = null;
    const disposeCallbacks = [];
    const ctx = {
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      inputTriggers: {
        registerSource(spec) {
          registeredSpec = spec;
          return () => { registeredSpec = null; };
        },
      },
      effect(register) {
        const d = register();
        if (typeof d === 'function') disposeCallbacks.push(d);
      },
    };

    exported.apply(ctx, { dispatchEnabled: true });
    assert.ok(registeredSpec && typeof registeredSpec.prepareSubmit === 'function');
    assert.equal(registeredSpec.id, 'forge-experts-submit-bridge');
    assert.deepEqual(await registeredSpec.query('', { sessionId: 'sess-1' }), []);
    assert.deepEqual(registeredSpec.onPick({ expertId: 'exp-fin-2' }), { accepted: false, reason: 'EXPERT_AT_MENTIONS_RETIRED' });

    eventSources[0].emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    const rows = [
      { expertId: 'exp-fin-1', scopeEpoch: 5, viewVersion: 7 },
      { expertId: 'exp-fin-2', scopeEpoch: 5, viewVersion: 7 },
    ];

    // Valid pick -> prepareSubmit returns selectionToken and buffers draft for SSE recovery
    const recoveredEvents = [];
    registeredSpec.onDraftRecovery((evt) => recoveredEvents.push(evt));
    const ok = await registeredSpec.prepareSubmit({
      picked: rows[1],
      sessionId: 'sess-1',
      taskText: 'Summarize group revenue',
      draftVersion: 4,
      reuseRefs: ['ref-1'],
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.selectionToken, 'sel-prod-1');
    assert.equal(ok.preserveDraft, false);
    assert.equal(postBodies.length, 1);
    assert.equal(postBodies[0].expertId, 'exp-fin-2');
    assert.equal(postBodies[0].draftVersion, 4);

    // SSE turn-finalized with preserveDraft: true restores buffered draft & surfaces notice
    eventSources[0].emit({
      type: 'turn-finalized',
      sessionId: 'sess-1',
      expertId: 'exp-fin-2',
      status: 'model_did_not_delegate',
      preserveDraft: true,
      notice: '主助手未调用所选专家，已保留草稿。',
    });
    assert.equal(recoveredEvents.length, 1);
    assert.equal(recoveredEvents[0].draft.taskText, 'Summarize group revenue');
    assert.equal(recoveredEvents[0].notice, '主助手未调用所选专家，已保留草稿。');

    // Server revocation/conflict -> draft preserved with clear notice
    nextSelectionResponse = {
      ok: false,
      status: 403,
      body: { error: { code: 'EXPERT_CALL_FORBIDDEN', message: 'revoked' } },
    };
    const revoked = await registeredSpec.prepareSubmit({
      picked: rows[1],
      sessionId: 'sess-1',
      taskText: 'Important unsent draft',
      draftVersion: 5,
    });
    assert.equal(revoked.ok, false);
    assert.equal(revoked.code, 'EXPERT_CALL_FORBIDDEN');
    assert.equal(revoked.preserveDraft, true);
    assert.equal(revoked.draft.taskText, 'Important unsent draft');
    assert.match(revoked.notice, /查看权限/u);

    // Stale pick after SSE invalidation -> rejected locally with draft preserved and zero POST
    eventSources[0].emit({ type: 'scope-changed', scopeEpoch: 6, viewVersion: 8 });
    const stale = await registeredSpec.prepareSubmit({
      picked: rows[1],
      sessionId: 'sess-1',
      taskText: 'Draft after switch',
      draftVersion: 6,
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'EXPERT_SELECTION_INVALID');
    assert.equal(stale.preserveDraft, true);
    assert.equal(stale.draft.taskText, 'Draft after switch');
    assert.equal(postBodies.length, 2, 'stale pick must not issue a new POST /selections');

    for (const fn of disposeCallbacks) fn();
    assert.equal(registeredSpec, null);
  } finally {
    restore();
  }
});

test('ExpertTaskStatusCard & deriveTaskCardState distinguish queued/succeeded/waiting_user/cancelled/unknown, collapse rawResult by default, and trigger reconnect reconcile (#247)', async () => {
  const eventSources = [];
  const reconcileCalls = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('/tasks/reconcile') && init?.method === 'POST') {
      reconcileCalls.push(url);
      return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [] }; } };
    }
    return { ok: true, status: 200, async json() { return { candidates: [] }; } };
  };

  const { exported, restore } = loadClientModule({ eventSources, fetchImpl });
  try {
    // 1. queued != completed
    const queued = exported.deriveTaskCardState({ taskId: 't-1', status: 'queued' });
    assert.equal(queued.completed, false);
    assert.equal(queued.showCancelAction, true);
    assert.match(queued.statusLabel, /尚未完成/u);

    // 2. succeeded: fail-closed sources/artifacts & collapsed raw output by default
    const succeeded = exported.deriveTaskCardState({
      taskId: 't-2',
      status: 'succeeded',
      summary: 'Q4 growth 18%',
      rawResult: 'Full transcript',
      sources: [{ title: 'OK', authorized: true }, { title: 'Hidden' }, { title: 'Denied', authorized: false }],
      artifacts: [
        { name: 'out.md', authorized: true, contentBase64: 'QUJDRA==', bytes: [1, 2, 3], data: 'raw-data' },
        { name: 'secret.json', authorized: false },
      ],
    });
    assert.equal(succeeded.completed, true);
    assert.equal(succeeded.rawResultCollapsedDefault, true);
    assert.equal(succeeded.authorizedSources.length, 1);
    assert.equal(succeeded.authorizedArtifacts.length, 1);
    assert.deepEqual(succeeded.authorizedArtifacts[0], { name: 'out.md', authorized: true });
    assert.equal(JSON.stringify(succeeded.authorizedArtifacts).includes('QUJDRA'), false);

    const cardTree = exported.ExpertTaskStatusCard({
      task: {
        taskId: 't-2',
        status: 'succeeded',
        summary: 'Q4 growth 18%',
        rawResult: 'Full transcript',
        sources: [{ title: 'OK', authorized: true }],
      },
    });
    const renderedJson = JSON.stringify(cardTree);
    assert.match(renderedJson, /展开专家原文/u);
    assert.doesNotMatch(renderedJson, /Full transcript/u, 'rawResult must remain collapsed by default');

    // 3. waiting_user: read-only notice + explicit followup box
    const waiting = exported.deriveTaskCardState({
      taskId: 't-3',
      status: 'waiting_user',
      waitingUserNotice: { readOnly: true, message: '请确认目标区域' },
    });
    assert.equal(waiting.showFollowupInput, true);
    assert.equal(waiting.waitingUserNotice, '请确认目标区域');

    // 4. cancelled: explicitly states external actions are not reverted
    const cancelled = exported.deriveTaskCardState({ taskId: 't-4', status: 'cancelled' });
    assert.match(cancelled.cancellationNotice, /外部动作不会被自动撤销/u);

    // 5. unknown: shows reconcile button
    const unknown = exported.deriveTaskCardState({ requestId: 'req-9', status: 'unknown' });
    assert.equal(unknown.isUnknown, true);
    assert.equal(unknown.showReconcileAction, true);

    // 6. SSE ready in dispatchEnabled mode triggers POST /tasks/reconcile
    const ctx = {
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      inputTriggers: { registerSource() { return () => {}; } },
      effect() {},
    };
    exported.apply(ctx, { dispatchEnabled: true });
    eventSources[0].emit({ type: 'ready', scopeEpoch: 1, viewVersion: 1 });
    await Promise.resolve();
    assert.equal(reconcileCalls.length, 1);
  } finally {
    restore();
  }
});

test('Stage C4-B async task status & recovery card renders reconcile, refresh, cancel, waiting_user read-only notice, without custom artifact downloads (#247)', () => {
  const { exported, restore } = loadClientModule();
  try {
    const registered = [];
    const ctx = {
      slots: {
        inject(_slotName, fn) { fn(); return () => {}; },
        register(meta, component) { registered.push({ meta, component }); return () => {}; },
      },
      effect() {},
    };

    exported.apply(ctx, { dispatchEnabled: true });
    const cardEntry = registered.find((r) => r.meta.id === 'forge-experts-task-card');
    assert.ok(cardEntry, 'chat.taskCard slot must be registered');

    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== 'object') return acc;
      if (pred(node)) acc.push(node);
      for (const child of node.children ?? []) findNodes(child, pred, acc);
      return acc;
    };

    const unknownTree = cardEntry.component({
      initialTask: { requestId: 'req-unknown-1', status: 'unknown', expertName: '财务分析专家' },
    });
    assert.equal(unknownTree.props['data-task-status'], 'unknown');
    assert.equal(findNodes(unknownTree, (n) => n.props?.['data-testid'] === 'fexp-task-reconcile').length, 1);
    assert.equal(findNodes(unknownTree, (n) => n.props?.['data-testid'] === 'fexp-task-cancel').length, 0);

    const waitingTree = cardEntry.component({
      initialTask: { taskId: 'task-wait-1', requestId: 'req-2', status: 'waiting_user', runGeneration: 2, expertName: '法务专家' },
    });
    assert.equal(waitingTree.props['data-task-status'], 'waiting_user');
    assert.equal(findNodes(waitingTree, (n) => n.props?.['data-testid'] === 'fexp-task-waiting-notice').length, 1);
    assert.equal(findNodes(waitingTree, (n) => n.props?.['data-testid'] === 'fexp-task-refresh').length, 1);
    assert.equal(findNodes(waitingTree, (n) => n.props?.['data-testid'] === 'fexp-task-cancel').length, 1);

    const doneTree = cardEntry.component({
      initialTask: {
        taskId: 'task-done-1',
        status: 'completed',
        runGeneration: 1,
        result: 'Q4 营收同比增长 18%',
        artifacts: [{ id: 'art-1', label: '经营分析简报.pdf', authorized: true }],
      },
    });
    assert.equal(doneTree.props['data-task-status'], 'completed');
    assert.equal(findNodes(doneTree, (n) => n.props?.['data-testid'] === 'fexp-task-result').length, 1);
    assert.equal(findNodes(doneTree, (n) => n.props?.['data-testid'] === 'fexp-task-artifacts').length, 0);
    assert.equal(findNodes(doneTree, (n) => typeof n.props?.href === 'string' && n.props.href.includes('/attachments/')).length, 0);
    assert.equal(findNodes(doneTree, (n) => n.props?.['data-testid'] === 'fexp-task-cancel').length, 0);
  } finally {
    restore();
  }
});

test('buffered pendingDraft survives preference invalidation and reconnect in the same scope (#481/#483)', async () => {
  const eventSources = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('/mentions')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            scopeEpoch: 5,
            viewVersion: 7,
            candidates: [{ expertId: 'exp-fin-1', displayName: '经营分析专家', scopeEpoch: 5, viewVersion: 7 }],
          };
        },
      };
    }
    if (url.includes('/selections') && init?.method === 'POST') {
      return {
        ok: true,
        status: 201,
        async json() {
          return {
            selectionToken: 'sel-reconnect-1',
            expertId: 'exp-fin-1',
            sessionId: 'sess-reconnect',
            draftDigest: 'sha256:rec',
            expiresAt: '2030-01-01T00:02:00.000Z',
          };
        },
      };
    }
    if (url.includes('/tasks/reconcile')) {
      return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [] }; } };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const { exported, restore } = loadClientModule({ eventSources, fetchImpl });
  try {
    let registeredSpec = null;
    const disposeCallbacks = [];
    const ctx = {
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      inputTriggers: {
        registerSource(spec) {
          registeredSpec = spec;
          return () => { registeredSpec = null; };
        },
      },
      effect(register) {
        const d = register();
        if (typeof d === 'function') disposeCallbacks.push(d);
      },
    };

    exported.apply(ctx, { dispatchEnabled: true });
    eventSources[0].emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    const rows = [{ expertId: 'exp-fin-1', scopeEpoch: 5, viewVersion: 7 }];
    const recovered = [];
    registeredSpec.onDraftRecovery((evt) => recovered.push(evt));

    const prep = await registeredSpec.prepareSubmit({
      picked: rows[0],
      sessionId: 'sess-reconnect',
      taskText: 'Draft preserved across SSE reconnect',
      draftVersion: 9,
    });
    assert.equal(prep.ok, true);

    eventSources[0].emit({ type: 'preference-updated', scopeEpoch: 5, viewVersion: 8 });
    eventSources[0].emit({ type: 'mentions-invalidated', scopeEpoch: 5, viewVersion: 9 });
    eventSources[0].fail();
    eventSources[0].emit({ type: 'ready', scopeEpoch: 5, viewVersion: 9 });
    eventSources[0].emit({
      type: 'turn-finalized',
      sessionId: 'sess-reconnect',
      expertId: 'exp-fin-1',
      status: 'model_did_not_delegate',
      code: 'EXPERT_RATE_LIMITED',
      preserveDraft: true,
    });

    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].draft?.taskText, 'Draft preserved across SSE reconnect');
    assert.match(recovered[0].notice, /请求过多/u);

    for (const fn of disposeCallbacks) fn();
  } finally {
    restore();
  }
});

test('turn-finalized with mismatched draftDigest never restores another window draft in the same session (#484)', async () => {
  const eventSources = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('/mentions')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            scopeEpoch: 5,
            viewVersion: 7,
            candidates: [{ expertId: 'exp-fin-1', displayName: '经营分析专家', scopeEpoch: 5, viewVersion: 7 }],
          };
        },
      };
    }
    if (url.includes('/selections') && init?.method === 'POST') {
      return {
        ok: true,
        status: 201,
        async json() {
          return {
            selectionToken: 'sel-win-b',
            expertId: 'exp-fin-1',
            sessionId: 'sess-shared',
            draftDigest: 'sha256:digest-B',
            expiresAt: '2030-01-01T00:02:00.000Z',
          };
        },
      };
    }
    return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [] }; } };
  };

  const { exported, restore } = loadClientModule({ eventSources, fetchImpl });
  try {
    let registeredSpec = null;
    const disposeCallbacks = [];
    const ctx = {
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      inputTriggers: {
        registerSource(spec) {
          registeredSpec = spec;
          return () => { registeredSpec = null; };
        },
      },
      effect(register) {
        const d = register();
        if (typeof d === 'function') disposeCallbacks.push(d);
      },
    };

    exported.apply(ctx, { dispatchEnabled: true });
    eventSources[0].emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    const rows = [{ expertId: 'exp-fin-1', scopeEpoch: 5, viewVersion: 7 }];
    const recovered = [];
    registeredSpec.onDraftRecovery((evt) => recovered.push(evt));

    const prepB = await registeredSpec.prepareSubmit({
      picked: rows[0],
      sessionId: 'sess-shared',
      taskText: 'Window B draft',
      draftVersion: 2,
    });
    assert.equal(prepB.ok, true);

    // Window A's failure arrives with digest-A: must NOT recover Window B's draft.
    eventSources[0].emit({
      type: 'turn-finalized',
      sessionId: 'sess-shared',
      expertId: 'exp-fin-1',
      draftDigest: 'sha256:digest-A',
      status: 'model_did_not_delegate',
      preserveDraft: true,
    });
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].draft, null, 'mismatched draftDigest must not fall back to another window draft');

    // Window B's own failure later arrives with digest-B: Window B's draft is still intact.
    eventSources[0].emit({
      type: 'turn-finalized',
      sessionId: 'sess-shared',
      expertId: 'exp-fin-1',
      draftDigest: 'sha256:digest-B',
      status: 'model_did_not_delegate',
      preserveDraft: true,
    });
    assert.equal(recovered.length, 2);
    assert.equal(recovered[1].draft?.taskText, 'Window B draft');

    for (const fn of disposeCallbacks) fn();
  } finally {
    restore();
  }
});

test('ExpertTaskStatusCard clears previous generation result, rawResult, sources, and artifacts after followup (#484)', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  let moduleDef = null;

  globalThis.window = {
    __ModuleLoader__: { load(def) { moduleDef = def; } },
  };
  globalThis.fetch = async (url, init) => {
    if (url.includes('/followups') && init?.method === 'POST') {
      return {
        ok: true,
        status: 201,
        async json() {
          return { taskId: 'task-gen-1', status: 'running', runGeneration: 2 };
        },
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    new Function(clientSource)();
    const stateSlots = [];
    const refSlots = [];
    let stateIdx = 0;
    let refIdx = 0;
    const exported = moduleDef.factory((dep) => {
      if (dep === 'react') {
        return {
          createElement: (type, props, ...children) => ({ type, props, children }),
          useState(init) {
            const idx = stateIdx++;
            if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? init() : init;
            return [
              stateSlots[idx],
              (next) => {
                stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next;
              },
            ];
          },
          useRef(init) {
            const idx = refIdx++;
            if (!(idx in refSlots)) refSlots[idx] = { current: init };
            return refSlots[idx];
          },
          useCallback: (fn) => fn,
          useEffect: () => {},
        };
      }
      throw new Error(`Unexpected require: ${dep}`);
    });

    const initialTask = {
      taskId: 'task-gen-1',
      requestId: 'req-gen-1',
      status: 'waiting_user',
      runGeneration: 1,
      summary: 'Generation 1 summary',
      result: 'Generation 1 output',
      rawResult: 'Generation 1 raw transcript',
      sources: [{ id: 's1', title: 'Old Source', authorized: true }],
      artifacts: [{ id: 'a1', label: 'old-report.pdf', authorized: true }],
      waitingUserNotice: { readOnly: true, message: 'Need region filter' },
    };

    const renderCard = () => {
      stateIdx = 0;
      refIdx = 0;
      return exported.ExpertTaskStatusCard({ initialTask });
    };
    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== 'object') return acc;
      if (pred(node)) acc.push(node);
      for (const child of node.children ?? []) findNodes(child, pred, acc);
      return acc;
    };

    const beforeTree = renderCard();
    assert.equal(findNodes(beforeTree, (n) => n.props?.['data-testid'] === 'fexp-task-result').length, 1);
    assert.equal(findNodes(beforeTree, (n) => n.props?.['data-testid'] === 'fexp-task-artifacts').length, 0);

    const inputNode = findNodes(beforeTree, (n) => n.type === 'input')[0];
    inputNode.props.onChange({ target: { value: 'Focus on East China' } });
    const midTree = renderCard();
    const followupBtn = findNodes(midTree, (n) => n.props?.['data-testid'] === 'fexp-followup-btn')[0];
    await followupBtn.props.onClick();

    const afterTree = renderCard();
    assert.equal(afterTree.props['data-task-status'], 'running');
    assert.equal(findNodes(afterTree, (n) => n.props?.['data-testid'] === 'fexp-task-result').length, 0);
    assert.equal(findNodes(afterTree, (n) => n.props?.['data-testid'] === 'fexp-raw-drawer').length, 0);
    assert.equal(findNodes(afterTree, (n) => n.props?.['data-testid'] === 'fexp-task-sources').length, 0);
    assert.equal(findNodes(afterTree, (n) => n.props?.['data-testid'] === 'fexp-task-artifacts').length, 0);
    assert.equal(findNodes(afterTree, (n) => n.props?.['data-testid'] === 'fexp-task-waiting-notice').length, 0);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test('ExpertTaskStatusCard enters unknown reconcile state on followup EXPERT_ACCEPTANCE_UNKNOWN and prevents duplicate submit (#484)', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  let moduleDef = null;
  let followupCalls = 0;
  let reconciledRequestId = null;

  globalThis.window = {
    __ModuleLoader__: { load(def) { moduleDef = def; } },
  };
  globalThis.fetch = async (url, init) => {
    if (url.includes('/followups') && init?.method === 'POST') {
      followupCalls += 1;
      return {
        ok: false,
        status: 503,
        async json() {
          return {
            error: {
              code: 'EXPERT_ACCEPTANCE_UNKNOWN',
              message: 'wire dropped',
              details: { requestId: 'req-followup-unknown-9' },
            },
          };
        },
      };
    }
    if (url.includes('/tasks/by-request/req-followup-unknown-9')) {
      reconciledRequestId = 'req-followup-unknown-9';
      return {
        ok: true,
        status: 200,
        async json() {
          return { taskId: 'task-fu-1', status: 'running', runGeneration: 2 };
        },
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    new Function(clientSource)();
    const stateSlots = [];
    const refSlots = [];
    let stateIdx = 0;
    let refIdx = 0;
    const exported = moduleDef.factory((dep) => {
      if (dep === 'react') {
        return {
          createElement: (type, props, ...children) => ({ type, props, children }),
          useState(init) {
            const idx = stateIdx++;
            if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? init() : init;
            return [
              stateSlots[idx],
              (next) => {
                stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next;
              },
            ];
          },
          useRef(init) {
            const idx = refIdx++;
            if (!(idx in refSlots)) refSlots[idx] = { current: init };
            return refSlots[idx];
          },
          useCallback: (fn) => fn,
          useEffect: () => {},
        };
      }
      throw new Error(`Unexpected require: ${dep}`);
    });

    const initialTask = {
      taskId: 'task-fu-1',
      requestId: 'req-orig-1',
      status: 'waiting_user',
      runGeneration: 1,
    };
    const renderCard = () => {
      stateIdx = 0;
      refIdx = 0;
      return exported.ExpertTaskStatusCard({ initialTask });
    };
    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== 'object') return acc;
      if (pred(node)) acc.push(node);
      for (const child of node.children ?? []) findNodes(child, pred, acc);
      return acc;
    };

    const beforeTree = renderCard();
    const inputNode = findNodes(beforeTree, (n) => n.type === 'input')[0];
    inputNode.props.onChange({ target: { value: 'Add Q4 breakdown' } });
    const midTree = renderCard();
    const followupBtn = findNodes(midTree, (n) => n.props?.['data-testid'] === 'fexp-followup-btn')[0];
    await followupBtn.props.onClick();

    const unknownTree = renderCard();
    assert.equal(unknownTree.props['data-task-status'], 'unknown');
    assert.equal(findNodes(unknownTree, (n) => n.props?.['data-testid'] === 'fexp-followup-btn').length, 0, 'followup submit must be blocked while acceptance is unknown');
    const reconcileBtn = findNodes(unknownTree, (n) => n.props?.['data-testid'] === 'fexp-task-reconcile')[0];
    assert.ok(reconcileBtn, 'card must expose reconcile button with new followup requestId');

    await reconcileBtn.props.onClick();
    const reconciledTree = renderCard();
    assert.equal(reconciledRequestId, 'req-followup-unknown-9');
    assert.equal(followupCalls, 1, 'only one remote followup may be created');
    assert.equal(reconciledTree.props['data-task-status'], 'running');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test('ExpertTaskStatusCard re-reads authoritative status instead of mixing snapshots when runGeneration changes between /tasks/:id and /result (#484)', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  let moduleDef = null;
  let statusCalls = 0;

  globalThis.window = {
    __ModuleLoader__: { load(def) { moduleDef = def; } },
  };
  globalThis.fetch = async (url) => {
    if (url.endsWith('/tasks/task-mix-1')) {
      statusCalls += 1;
      return {
        ok: true,
        status: 200,
        async json() {
          return statusCalls === 1
            ? { taskId: 'task-mix-1', status: 'waiting_user', runGeneration: 1 }
            : { taskId: 'task-mix-1', status: 'running', runGeneration: 2 };
        },
      };
    }
    if (url.endsWith('/tasks/task-mix-1/result')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { taskId: 'task-mix-1', runGeneration: 2, result: 'Gen 2 partial output' };
        },
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    new Function(clientSource)();
    const stateSlots = [];
    const refSlots = [];
    let stateIdx = 0;
    let refIdx = 0;
    const exported = moduleDef.factory((dep) => {
      if (dep === 'react') {
        return {
          createElement: (type, props, ...children) => ({ type, props, children }),
          useState(init) {
            const idx = stateIdx++;
            if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? init() : init;
            return [
              stateSlots[idx],
              (next) => {
                stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next;
              },
            ];
          },
          useRef(init) {
            const idx = refIdx++;
            if (!(idx in refSlots)) refSlots[idx] = { current: init };
            return refSlots[idx];
          },
          useCallback: (fn) => fn,
          useEffect: () => {},
        };
      }
      throw new Error(`Unexpected require: ${dep}`);
    });

    const initialTask = { taskId: 'task-mix-1', status: 'waiting_user', runGeneration: 1, result: 'Gen 1 old output' };
    const renderCard = () => {
      stateIdx = 0;
      refIdx = 0;
      return exported.ExpertTaskStatusCard({ initialTask });
    };
    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== 'object') return acc;
      if (pred(node)) acc.push(node);
      for (const child of node.children ?? []) findNodes(child, pred, acc);
      return acc;
    };

    const beforeTree = renderCard();
    const refreshBtn = findNodes(beforeTree, (n) => n.props?.['data-testid'] === 'fexp-task-refresh')[0];
    await refreshBtn.props.onClick();

    const afterTree = renderCard();
    assert.equal(statusCalls, 2, 'must re-read authoritative status when runGeneration drifts');
    assert.equal(afterTree.props['data-task-status'], 'running');
    assert.equal(findNodes(afterTree, (n) => n.props?.['data-testid'] === 'fexp-followup-btn').length, 0);
    assert.equal(findNodes(afterTree, (n) => n.props?.['data-testid'] === 'fexp-task-result').length, 0);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test('reconnect reconcile stream stays active when dispatchEnabled is false without mounting @ trigger (#484 §9.2)', async () => {
  const eventSources = [];
  const reconcileCalls = [];
  let triggerRegistered = false;
  const fetchImpl = async (url, init) => {
    if (url.includes('/tasks/reconcile') && init?.method === 'POST') {
      reconcileCalls.push(url);
      return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [] }; } };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const { exported, restore } = loadClientModule({ eventSources, fetchImpl });
  try {
    const disposers = [];
    const ctx = {
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      inputTriggers: {
        registerSource() {
          triggerRegistered = true;
          return () => {};
        },
      },
      effect(register) {
        const d = register();
        if (typeof d === 'function') disposers.push(d);
      },
    };

    exported.apply(ctx, { dispatchEnabled: false });
    assert.equal(triggerRegistered, false, '@ trigger must remain closed when dispatchEnabled is false');
    assert.equal(eventSources.length, 1);
    eventSources[0].emit({ type: 'ready', scopeEpoch: 1, viewVersion: 1 });
    await Promise.resolve();
    assert.equal(reconcileCalls.length, 1, 'existing tasks must still auto-reconcile on reconnect after dispatchEnabled is turned off');

    for (const fn of disposers) fn();
    assert.equal(eventSources[0].closed, true);
  } finally {
    restore();
  }
});

test('ExpertTaskStatusCard uses independent followup requestId when fetch drops and clears previous generation on SSE task-reconciled (#484)', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  let moduleDef = null;
  const eventSources = [];
  const followupBodies = [];
  const reconciledIds = [];

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      eventSources.push(this);
    }
    emit(payload) { this.onmessage?.({ data: JSON.stringify(payload) }); }
    close() {}
  }

  globalThis.window = {
    __ModuleLoader__: { load(def) { moduleDef = def; } },
    EventSource: FakeEventSource,
  };
  globalThis.fetch = async (url, init) => {
    if (url.includes('/followups') && init?.method === 'POST') {
      followupBodies.push(JSON.parse(init.body));
      throw new Error('network dropped after server accept');
    }
    if (url.includes('/tasks/by-request/')) {
      const id = decodeURIComponent(url.split('/tasks/by-request/')[1]);
      reconciledIds.push(id);
      return { ok: true, status: 200, async json() { return { taskId: 'task-drop-1', status: 'running', runGeneration: 2 }; } };
    }
    return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [] }; } };
  };

  try {
    new Function(clientSource)();
    const stateSlots = [];
    const refSlots = [];
    const effectCleanups = [];
    let stateIdx = 0;
    let refIdx = 0;
    const exported = moduleDef.factory((dep) => {
      if (dep === 'react') {
        return {
          createElement: (type, props, ...children) => ({ type, props, children }),
          useState(init) {
            const idx = stateIdx++;
            if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? init() : init;
            return [
              stateSlots[idx],
              (next) => {
                stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next;
              },
            ];
          },
          useRef(init) {
            const idx = refIdx++;
            if (!(idx in refSlots)) refSlots[idx] = { current: init };
            return refSlots[idx];
          },
          useCallback: (fn) => fn,
          useEffect(fn) {
            const cleanup = fn();
            if (typeof cleanup === 'function') effectCleanups.push(cleanup);
          },
        };
      }
      throw new Error(`Unexpected require: ${dep}`);
    });

    const disposers = [];
    exported.apply({
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      effect(register) { const d = register(); if (typeof d === 'function') disposers.push(d); },
    }, { dispatchEnabled: false });

    const initialTask = {
      taskId: 'task-drop-1',
      requestId: 'req-orig-old-1',
      status: 'waiting_user',
      runGeneration: 1,
      summary: 'Gen 1 summary',
      result: 'Gen 1 result',
      rawResult: 'Gen 1 raw',
      sources: [{ id: 's1', title: 'Gen 1 source', authorized: true }],
      artifacts: [{ id: 'a1', label: 'gen1.pdf', authorized: true }],
    };
    const renderCard = () => {
      stateIdx = 0;
      refIdx = 0;
      return exported.ExpertTaskStatusCard({ initialTask });
    };
    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== 'object') return acc;
      if (pred(node)) acc.push(node);
      for (const child of node.children ?? []) findNodes(child, pred, acc);
      return acc;
    };

    const t0 = renderCard();
    findNodes(t0, (n) => n.type === 'input')[0].props.onChange({ target: { value: 'Followup text' } });
    const t1 = renderCard();
    await findNodes(t1, (n) => n.props?.['data-testid'] === 'fexp-followup-btn')[0].props.onClick();

    assert.equal(followupBodies.length, 1);
    const sentReqId = followupBodies[0].requestId;
    assert.ok(sentReqId && sentReqId !== 'req-orig-old-1', 'followup must send an independent requestId');

    const tUnknown = renderCard();
    assert.equal(tUnknown.props['data-task-status'], 'unknown');
    assert.equal(findNodes(tUnknown, (n) => n.props?.['data-testid'] === 'fexp-followup-btn').length, 0);
    assert.equal(findNodes(tUnknown, (n) => n.props?.['data-testid'] === 'fexp-task-refresh').length, 0, 'generic refresh must stay locked while followup acceptance is unknown');

    // Auto-reconcile SSE event with runGeneration: 2 converges card and clears Gen 1 results.
    eventSources[0].emit({
      type: 'task-reconciled',
      requestId: sentReqId,
      taskId: 'task-drop-1',
      status: 'running',
      runGeneration: 2,
    });
    const tAfterSse = renderCard();
    assert.equal(tAfterSse.props['data-task-status'], 'running');
    assert.equal(findNodes(tAfterSse, (n) => n.props?.['data-testid'] === 'fexp-task-result').length, 0);
    assert.equal(findNodes(tAfterSse, (n) => n.props?.['data-testid'] === 'fexp-raw-drawer').length, 0);
    assert.equal(findNodes(tAfterSse, (n) => n.props?.['data-testid'] === 'fexp-task-artifacts').length, 0);
    assert.equal(reconciledIds.includes('req-orig-old-1'), false);

    for (const c of effectCleanups) c();
    for (const d of disposers) d();
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

for (const viaSse of [false, true]) {
  test(`follow-up 404 hides cached results and preserves the draft for same-request readback via ${viaSse ? 'SSE' : 'manual reconciliation'} (#484)`, async (t) => {
    const taskId = 'task-unavailable';
    const originalRequest = 'request-original';
    const submittedText = 'Follow-up draft';
    const cached = {
      summary: 'cached summary',
      rawResult: 'cached raw result',
      result: 'cached result',
      sources: [{ authorized: true, title: 'cached source' }],
      artifacts: [{ authorized: true, label: 'cached artifact' }],
    };
    const initialTask = { taskId, requestId: originalRequest, status: 'waiting_user', runGeneration: 1, ...cached };
    let followupId;
    let authorized = false;
    let sends = 0;
    const reconciledRequests = [];
    const card = mountReviewTaskCard(t, {
      initialTask,
      async fetchImpl(url, init) {
        if (url.endsWith('/followups')) {
          sends += 1;
          followupId = JSON.parse(init.body).requestId;
          if (!viaSse) throw new Error('response lost before receipt was read');
          return cardJson(503, { error: { code: 'EXPERT_ACCEPTANCE_UNKNOWN', details: { requestId: followupId } } });
        }
        if (url.includes('/by-request/')) {
          reconciledRequests.push(url);
          return authorized
            ? cardJson(200, { taskId, status: 'waiting_user', runGeneration: 2 })
            : cardJson(404, { error: { code: 'EXPERT_TASK_NOT_FOUND' } });
        }
        if (url.endsWith('/result')) return cardJson(200, { result: 'fresh authorized result', runGeneration: 2 });
        assert.ok(url.endsWith(`/tasks/${taskId}`), url);
        return cardJson(200, { status: 'waiting_user', runGeneration: 2 });
      },
    });

    const initial = card.render();
    assert.equal(cardElement(initial, 'fexp-task-result').children[0], cached.result);
    cardElement(initial, 'fexp-raw-toggle').props.onClick();
    cardElement(initial, 'fexp-followup-box').children[0].props.onChange({ target: { value: submittedText } });
    await cardElement(card.render(), 'fexp-followup-btn').props.onClick();
    const pending = card.render();
    assert.equal(pending.props['data-task-status'], 'unknown');
    assert.ok(followupId && followupId !== originalRequest);
    if (viaSse) card.emitReconciled({ requestId: followupId, notFound: true, status: 'not_found' });
    else await cardElement(pending, 'fexp-task-reconcile').props.onClick();

    const unavailable = card.render();
    assert.equal(unavailable.props['data-task-status'], 'not_found');
    assert.match(cardElement(unavailable, 'fexp-task-notice').children[0], /未找到.*无权查看/u);
    const assertHidden = (tree) => {
      for (const id of ['fexp-task-summary', 'fexp-task-result', 'fexp-task-sources', 'fexp-task-artifacts', 'fexp-raw-drawer', 'fexp-followup-btn', 'fexp-task-cancel']) {
        assert.equal(cardElement(tree, id), null, id);
      }
    };
    assertHidden(unavailable);
    assertHidden(card.render({ ...initialTask }));
    const retainedDraft = cardElement(unavailable, 'fexp-followup-box').children[0];
    assert.equal(retainedDraft.props.value, submittedText);
    assert.equal(retainedDraft.props.readOnly, true);
    assert.equal(sends, 1);

    // Explicitly retry the read, keeping the same requestId. A fresh authorized result can then be displayed.
    authorized = true;
    await cardElement(card.render(), 'fexp-task-reconcile').props.onClick();
    const settled = card.render();
    assert.equal(settled.props['data-task-status'], 'waiting_user');
    assert.equal(cardElement(settled, 'fexp-followup-box').children[0].props.value, '');
    assert.equal(cardElement(settled, 'fexp-task-result'), null);
    await cardElement(settled, 'fexp-task-refresh').props.onClick();
    assert.equal(cardElement(card.render(), 'fexp-task-result').children[0], 'fresh authorized result');
    assert.deepEqual(reconciledRequests, Array(viaSse ? 1 : 2).fill(`/api/forge-experts/tasks/by-request/${followupId}`));
    assert.equal(sends, 1);
  });
}

test('reconnect inside 5s cooldown schedules a single trailing reconcile once cooldown elapses (#484)', async () => {
  const eventSources = [];
  let reconcileCalls = 0;
  const scheduledTimers = [];
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origDateNow = Date.now;
  let fakeNow = 1_700_000_000_000;

  Date.now = () => fakeNow;
  globalThis.setTimeout = (fn, delay) => {
    const token = { fn, delay, cleared: false };
    scheduledTimers.push(token);
    return token;
  };
  globalThis.clearTimeout = (token) => {
    if (token && typeof token === 'object') token.cleared = true;
  };

  const fetchImpl = async (url, init) => {
    if (url.includes('/tasks/reconcile') && init?.method === 'POST') {
      reconcileCalls += 1;
      return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [] }; } };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const { exported, restore } = loadClientModule({ eventSources, fetchImpl });
  try {
    const disposers = [];
    exported.apply({
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      effect(register) { const d = register(); if (typeof d === 'function') disposers.push(d); },
    }, { dispatchEnabled: false });

    eventSources[0].emit({ type: 'ready', scopeEpoch: 1, viewVersion: 1 });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.equal(reconcileCalls, 1);

    // Reconnect 1s later (inside 5s cooldown) -> coalesced into one trailing timer.
    fakeNow += 1_000;
    eventSources[0].emit({ type: 'ready', scopeEpoch: 1, viewVersion: 1 });
    eventSources[0].emit({ type: 'ready', scopeEpoch: 1, viewVersion: 1 });
    assert.equal(reconcileCalls, 1);
    assert.equal(scheduledTimers.length, 1);
    assert.equal(scheduledTimers[0].delay, 4_000);

    // Cooldown elapses and trailing timer fires -> second reconcile runs.
    fakeNow += 4_000;
    scheduledTimers[0].fn();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.equal(reconcileCalls, 2);

    for (const d of disposers) d();
  } finally {
    Date.now = origDateNow;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    restore();
  }
});

test('manual and automatic reconciliation clear accepted followupText even when reconciled status is waiting_user (#484)', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  let moduleDef = null;
  const eventSources = [];
  const sentReqIds = [];

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      eventSources.push(this);
    }
    emit(payload) { this.onmessage?.({ data: JSON.stringify(payload) }); }
    close() {}
  }

  globalThis.window = {
    __ModuleLoader__: { load(def) { moduleDef = def; } },
    EventSource: FakeEventSource,
  };
  globalThis.fetch = async (url, init) => {
    if (url.includes('/followups') && init?.method === 'POST') {
      sentReqIds.push(JSON.parse(init.body).requestId);
      throw new Error('dropped after accept');
    }
    if (url.includes('/tasks/by-request/')) {
      return {
        ok: true,
        status: 200,
        async json() { return { taskId: 'task-clr-1', status: 'waiting_user', runGeneration: 2 }; },
      };
    }
    return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [] }; } };
  };

  try {
    new Function(clientSource)();
    const stateSlots = [];
    const refSlots = [];
    const effectCleanups = [];
    let stateIdx = 0;
    let refIdx = 0;
    const exported = moduleDef.factory((dep) => {
      if (dep === 'react') {
        return {
          createElement: (type, props, ...children) => ({ type, props, children }),
          useState(init) {
            const idx = stateIdx++;
            if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? init() : init;
            return [
              stateSlots[idx],
              (next) => { stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next; },
            ];
          },
          useRef(init) {
            const idx = refIdx++;
            if (!(idx in refSlots)) refSlots[idx] = { current: init };
            return refSlots[idx];
          },
          useCallback: (fn) => fn,
          useEffect(fn) {
            const cleanup = fn();
            if (typeof cleanup === 'function') effectCleanups.push(cleanup);
          },
        };
      }
      throw new Error(`Unexpected require: ${dep}`);
    });

    const disposers = [];
    exported.apply({
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      effect(register) { const d = register(); if (typeof d === 'function') disposers.push(d); },
    }, { dispatchEnabled: false });

    const initialTask = { taskId: 'task-clr-1', requestId: 'req-0', status: 'waiting_user', runGeneration: 1 };
    const renderCard = () => {
      stateIdx = 0;
      refIdx = 0;
      return exported.ExpertTaskStatusCard({ initialTask });
    };
    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== 'object') return acc;
      if (pred(node)) acc.push(node);
      for (const child of node.children ?? []) findNodes(child, pred, acc);
      return acc;
    };

    // 1. Manual reconcile confirms acceptance (status: waiting_user) -> followupText is cleared.
    const t0 = renderCard();
    findNodes(t0, (n) => n.type === 'input')[0].props.onChange({ target: { value: 'Accepted followup 1' } });
    const t1 = renderCard();
    await findNodes(t1, (n) => n.props?.['data-testid'] === 'fexp-followup-btn')[0].props.onClick();
    const tUnknown1 = renderCard();
    await findNodes(tUnknown1, (n) => n.props?.['data-testid'] === 'fexp-task-reconcile')[0].props.onClick();
    const tAfterManual = renderCard();
    assert.equal(tAfterManual.props['data-task-status'], 'waiting_user');
    assert.equal(findNodes(tAfterManual, (n) => n.type === 'input')[0].props.value, '', 'manual reconcile must clear accepted followupText');

    // 2. Auto SSE task-reconciled confirms acceptance (status: waiting_user) -> followupText is cleared.
    findNodes(tAfterManual, (n) => n.type === 'input')[0].props.onChange({ target: { value: 'Accepted followup 2' } });
    const t2 = renderCard();
    await findNodes(t2, (n) => n.props?.['data-testid'] === 'fexp-followup-btn')[0].props.onClick();
    renderCard();
    eventSources[0].emit({
      type: 'task-reconciled',
      requestId: sentReqIds[1],
      taskId: 'task-clr-1',
      status: 'waiting_user',
      runGeneration: 3,
    });
    const tAfterAuto = renderCard();
    assert.equal(tAfterAuto.props['data-task-status'], 'waiting_user');
    assert.equal(findNodes(tAfterAuto, (n) => n.type === 'input')[0].props.value, '', 'auto reconcile must clear accepted followupText');

    for (const c of effectCleanups) c();
    for (const d of disposers) d();
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test('ExpertTaskStatusCard drops stale lower-generation reconcile snapshots, preserves edits made during slow followup, and protects unknown lock on parent re-render (#484)', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  let moduleDef = null;
  const eventSources = [];
  let releaseSlowFollowup = null;
  let followupAttempt = 0;

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      eventSources.push(this);
    }
    emit(payload) { this.onmessage?.({ data: JSON.stringify(payload) }); }
    close() {}
  }

  globalThis.window = {
    __ModuleLoader__: { load(def) { moduleDef = def; } },
    EventSource: FakeEventSource,
  };
  globalThis.fetch = async (url, init) => {
    if (url.includes('/followups') && init?.method === 'POST') {
      followupAttempt += 1;
      if (followupAttempt === 1) {
        await new Promise((resolve) => { releaseSlowFollowup = resolve; });
        return { ok: true, status: 201, async json() { return { taskId: 'task-race-1', status: 'running', runGeneration: 2 }; } };
      }
      throw new Error('wire drop on 2nd followup');
    }
    return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [] }; } };
  };

  try {
    new Function(clientSource)();
    const stateSlots = [];
    const refSlots = [];
    const effectCleanups = [];
    let stateIdx = 0;
    let refIdx = 0;
    const exported = moduleDef.factory((dep) => {
      if (dep === 'react') {
        return {
          createElement: (type, props, ...children) => ({ type, props, children }),
          useState(init) {
            const idx = stateIdx++;
            if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? init() : init;
            return [
              stateSlots[idx],
              (next) => { stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next; },
            ];
          },
          useRef(init) {
            const idx = refIdx++;
            if (!(idx in refSlots)) refSlots[idx] = { current: init };
            return refSlots[idx];
          },
          useCallback: (fn) => fn,
          useEffect(fn) {
            const cleanup = fn();
            if (typeof cleanup === 'function') effectCleanups.push(cleanup);
          },
        };
      }
      throw new Error(`Unexpected require: ${dep}`);
    });

    const disposers = [];
    exported.apply({
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      effect(register) { const d = register(); if (typeof d === 'function') disposers.push(d); },
    }, { dispatchEnabled: false });

    let currentInitial = { taskId: 'task-race-1', requestId: 'req-g1', status: 'waiting_user', runGeneration: 1 };
    const renderCard = () => {
      stateIdx = 0;
      refIdx = 0;
      return exported.ExpertTaskStatusCard({ initialTask: currentInitial });
    };
    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== 'object') return acc;
      if (pred(node)) acc.push(node);
      for (const child of node.children ?? []) findNodes(child, pred, acc);
      return acc;
    };

    // 1. Slow followup disables input and preserves text if modified before response resolves.
    const t0 = renderCard();
    findNodes(t0, (n) => n.type === 'input')[0].props.onChange({ target: { value: 'First followup' } });
    const t1 = renderCard();
    const pendingSubmit = findNodes(t1, (n) => n.props?.['data-testid'] === 'fexp-followup-btn')[0].props.onClick();
    const tBusy = renderCard();
    assert.equal(findNodes(tBusy, (n) => n.type === 'input')[0].props.disabled, true, 'followup input must be disabled while submitting');
    findNodes(tBusy, (n) => n.type === 'input')[0].props.onChange({ target: { value: 'Newer unsent note' } });
    releaseSlowFollowup();
    await pendingSubmit;
    const tAfterFu = renderCard();
    assert.equal(tAfterFu.props['data-task-status'], 'running');

    // 2. Late lower-generation reconcile event (g1 waiting_user) must NOT roll back g2 running.
    eventSources[0].emit({
      type: 'task-reconciled',
      requestId: 'req-g1',
      taskId: 'task-race-1',
      status: 'waiting_user',
      runGeneration: 1,
    });
    const tAfterLateReconcile = renderCard();
    assert.equal(tAfterLateReconcile.props['data-task-status'], 'running', 'stale lower-generation reconcile must not roll back task');

    // 3. Move to g2 waiting_user, trigger wire-drop unknown lock, then parent re-renders with new initialTask object for same taskId -> lock must remain intact.
    currentInitial = { taskId: 'task-race-1', requestId: 'req-g2', status: 'waiting_user', runGeneration: 2 };
    renderCard();
    const tWait2 = renderCard();
    assert.equal(tWait2.props['data-task-status'], 'waiting_user');
    assert.equal(findNodes(tWait2, (n) => n.type === 'input')[0].props.value, 'Newer unsent note');
    await findNodes(tWait2, (n) => n.props?.['data-testid'] === 'fexp-followup-btn')[0].props.onClick();
    const tLocked = renderCard();
    assert.equal(tLocked.props['data-task-status'], 'unknown');

    currentInitial = { taskId: 'task-race-1', requestId: 'req-g2', status: 'waiting_user', runGeneration: 2 };
    renderCard();
    const tAfterParentRerender = renderCard();
    assert.equal(tAfterParentRerender.props['data-task-status'], 'unknown', 'parent re-render must not clobber active unknown reconcile lock');

    for (const c of effectCleanups) c();
    for (const d of disposers) d();
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test('SSE reconnect ready polls /turns/finalized and recovers draft finalized during disconnect (#484)', async () => {
  const eventSources = [];
  let finalizedPolls = 0;
  const fetchImpl = async (url, init) => {
    if (url.includes('/mentions')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            scopeEpoch: 5,
            viewVersion: 7,
            candidates: [{ expertId: 'exp-fin-1', displayName: '经营分析专家', scopeEpoch: 5, viewVersion: 7 }],
          };
        },
      };
    }
    if (url.includes('/selections') && init?.method === 'POST') {
      return {
        ok: true,
        status: 201,
        async json() {
          return {
            selectionToken: 'sel-missed-sse-1',
            expertId: 'exp-fin-1',
            sessionId: 'sess-missed',
            draftDigest: 'sha256:missed-1',
            expiresAt: '2030-01-01T00:02:00.000Z',
          };
        },
      };
    }
    if (url.includes('/turns/finalized')) {
      finalizedPolls += 1;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            scopeEpoch: 5,
            items: [{
              sessionId: 'sess-missed',
              expertId: 'exp-fin-1',
              draftDigest: 'sha256:missed-1',
              status: 'model_did_not_delegate',
              preserveDraft: true,
              notice: '主助手未调用所选专家，已保留您的草稿。',
            }],
          };
        },
      };
    }
    if (url.includes('/tasks/reconcile')) {
      return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [] }; } };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const { exported, restore } = loadClientModule({ eventSources, fetchImpl });
  try {
    let registeredSpec = null;
    const disposers = [];
    exported.apply({
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      inputTriggers: {
        registerSource(spec) {
          registeredSpec = spec;
          return () => { registeredSpec = null; };
        },
      },
      effect(register) { const d = register(); if (typeof d === 'function') disposers.push(d); },
    }, { dispatchEnabled: true });

    eventSources[0].emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    const rows = [{ expertId: 'exp-fin-1', scopeEpoch: 5, viewVersion: 7 }];
    const recovered = [];
    registeredSpec.onDraftRecovery((evt) => recovered.push(evt));

    const prep = await registeredSpec.prepareSubmit({
      picked: rows[0],
      sessionId: 'sess-missed',
      taskText: 'Draft finalized while SSE was disconnected',
      draftVersion: 3,
    });
    assert.equal(prep.ok, true);

    // SSE disconnects while turn finalizes on host, then reconnects with ready (no turn-finalized SSE frame received).
    eventSources[0].fail();
    eventSources[0].emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    assert.equal(finalizedPolls, 1);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].draft?.taskText, 'Draft finalized while SSE was disconnected');

    for (const d of disposers) d();
  } finally {
    restore();
  }
});

for (const reconnect of [false, true]) {
  test('interim acceptance_unknown keeps the exact draft for definite failure over ' + (reconnect ? 'reconnect polling' : 'SSE') + ' (#484)', async (t) => {
    const eventSources = [];
    const calls = [];
    const sessionId = 'sess-late-denial';
    const expertId = 'exp-fin-1';
    const draftDigest = 'sha256:late-denial';
    const draft = { taskText: 'Late policy denial draft', draftVersion: 7, reuseRefs: ['ref-reviewed'] };
    const failed = { sessionId, expertId, draftDigest, status: 'failed', code: 'EXPERT_POLICY_DENIED', preserveDraft: true };
    const { exported, restore } = loadClientModule({
      eventSources,
      async fetchImpl(url) {
        calls.push(url);
        if (url.includes('/mentions')) {
          return cardJson(200, {
            scopeEpoch: 5, viewVersion: 7,
            candidates: [{ expertId, displayName: '经营分析专家', scopeEpoch: 5, viewVersion: 7 }],
          });
        }
        if (url.endsWith('/selections')) return cardJson(201, { selectionToken: 'sel-late-denial', expertId, sessionId, draftDigest });
        if (url.endsWith('/turns/finalized')) return cardJson(200, { scopeEpoch: 5, items: [failed, failed] });
        if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [], stillPending: [] });
        assert.fail(`Unexpected request ${url}`);
      },
    });
    let source;
    let dispose;
    t.after(() => { dispose?.(); restore(); });
    exported.apply({
      slots: { inject(_name, register) { return register(); }, register() { return () => {}; } },
      inputTriggers: {
        registerSource(spec) {
          source = spec;
          return () => { source = null; };
        },
      },
      effect(register) { dispose = register(); },
    }, { dispatchEnabled: true });
    eventSources[0].emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    const picked = { expertId, scopeEpoch: 5, viewVersion: 7 };
    const recovered = [];
    source.onDraftRecovery((event) => recovered.push(event));
    assert.equal((await source.prepareSubmit({ picked, sessionId, ...draft })).ok, true);

    const stream = eventSources[0];
    stream.emit({
      type: 'turn-finalized', sessionId, expertId, draftDigest, status: 'acceptance_unknown',
      code: 'EXPERT_ACCEPTANCE_UNKNOWN', preserveDraft: false,
    });
    assert.deepEqual(recovered, [], 'uncertain acceptance must not restore the draft');
    if (reconnect) stream.fail();
    else stream.emit({ type: 'turn-finalized', ...failed });
    stream.emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].status, 'failed');
    assert.equal(recovered[0].code, 'EXPERT_POLICY_DENIED');
    assert.deepEqual(recovered[0].draft, draft);
    assert.equal(calls.filter((url) => url.endsWith('/turns/finalized')).length, reconnect ? 1 : 0);
    assert.equal(calls.filter((url) => url.endsWith('/selections')).length, 1);
  });
}

for (const reconnect of [false, true]) {
  test(`two selections with the same draft digest recover their own versions via ${reconnect ? 'reconnect' : 'SSE'} (#484)`, async (t) => {
    const eventSources = [];
    const sessionId = 'sess-repeat';
    const expertId = 'exp-fin-1';
    const draftDigest = 'sha256:same-content';
    const drafts = [7, 8].map((draftVersion) => ({ draftVersion, taskText: 'Same text and references', reuseRefs: ['ref-reviewed'] }));
    const recoveryIds = ['draft-first', 'draft-second'];
    const finalEvents = recoveryIds.map((draftRecoveryId) => ({
      sessionId, expertId, draftDigest, draftRecoveryId, status: 'failed', code: 'EXPERT_POLICY_DENIED', preserveDraft: true,
    }));
    let prepareCalls = 0;
    let polls = 0;
    const { exported, restore } = loadClientModule({
      eventSources,
      async fetchImpl(url) {
        if (url.includes('/mentions')) {
          return cardJson(200, {
            scopeEpoch: 5, viewVersion: 7,
            candidates: [{ expertId, displayName: '经营分析专家', scopeEpoch: 5, viewVersion: 7 }],
          });
        }
        if (url.endsWith('/selections')) {
          const index = prepareCalls++;
          return cardJson(201, { selectionToken: `token-${index}`, expertId, sessionId, draftDigest, draftRecoveryId: recoveryIds[index] });
        }
        if (url.endsWith('/turns/finalized')) {
          polls += 1;
          return cardJson(200, { scopeEpoch: 5, items: [finalEvents[0], finalEvents[0], finalEvents[1]] });
        }
        if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [], stillPending: [] });
        assert.fail(`Unexpected request ${url}`);
      },
    });
    let source;
    let dispose;
    t.after(() => { dispose?.(); restore(); });
    exported.apply({
      slots: { inject(_name, register) { return register(); }, register() { return () => {}; } },
      inputTriggers: {
        registerSource(spec) {
          source = spec;
          return () => { source = null; };
        },
      },
      effect(register) { dispose = register(); },
    }, { dispatchEnabled: true });
    eventSources[0].emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    const picked = { expertId, scopeEpoch: 5, viewVersion: 7 };
    const recovered = [];
    source.onDraftRecovery((event) => recovered.push(event.draft));
    assert.equal((await source.prepareSubmit({ picked, sessionId, ...drafts[0] })).ok, true);

    const stream = eventSources[0];
    stream.emit({ type: 'turn-finalized', ...finalEvents[0], status: 'acceptance_unknown', preserveDraft: false });
    assert.equal((await source.prepareSubmit({ picked, sessionId, ...drafts[1] })).ok, true);
    if (reconnect) {
      stream.fail();
    } else {
      stream.emit({ type: 'turn-finalized', ...finalEvents[0], draftRecoveryId: 'unbuffered-attempt' });
      for (const event of [finalEvents[0], finalEvents[0], finalEvents[1]]) stream.emit({ type: 'turn-finalized', ...event });
    }
    stream.emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    for (let i = 0; i < 6; i += 1) await Promise.resolve();

    assert.deepEqual(recovered, drafts);
    assert.equal(polls, reconnect ? 1 : 0);
  });
}

function mountDraftRecovery(t, fetchImpl) {
  const eventSources = [];
  const { exported, restore } = loadClientModule({ eventSources, fetchImpl });
  let source;
  let dispose;
  t.after(() => { dispose?.(); restore(); });
  exported.apply({
    slots: { inject(_name, register) { return register(); }, register() { return () => {}; } },
    inputTriggers: {
      registerSource(spec) {
        source = spec;
        return () => { source = null; };
      },
    },
    effect(register) { dispose = register(); },
  }, { dispatchEnabled: true });
  return { getSource: () => source, stream: eventSources[0], eventSources, dispose: () => dispose?.() };
}

test('an IAM scope change discards buffered and queued drafts and delayed finalized projections (#484)', async (t) => {
  const sessionId = 'sess-reused';
  const expertId = 'exp-fin-1';
  const draftDigest = 'sha256:identical-across-epochs';
  const pollStarted = Promise.withResolvers();
  const pollReply = Promise.withResolvers();
  let scopeEpoch = 5;
  let submissions = 0;
  const finalized = (draftRecoveryId, epoch = 5) => ({
    type: 'turn-finalized', sessionId, expertId, draftDigest, draftRecoveryId, scopeEpoch: epoch,
    status: 'failed', code: 'EXPERT_POLICY_DENIED', preserveDraft: true,
  });
  const { getSource, stream } = mountDraftRecovery(t, (url) => {
    if (url.includes('/mentions')) return cardJson(200, {
      scopeEpoch, viewVersion: 7, candidates: [{ expertId, displayName: '专家', scopeEpoch, viewVersion: 7 }],
    });
    if (url.endsWith('/selections')) {
      submissions += 1;
      return cardJson(201, {
        selectionToken: `token-${submissions}`, expertId, sessionId, draftDigest, scopeEpoch,
        ...(scopeEpoch === 5 ? { draftRecoveryId: `old-${submissions}` } : {}),
      });
    }
    if (url.endsWith('/turns/finalized')) {
      pollStarted.resolve();
      return pollReply.promise;
    }
    if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
    assert.fail(`Unexpected request ${url}`);
  });

  stream.emit({ type: 'ready', scopeEpoch, viewVersion: 7 });
  const oldSource = getSource();
  const picked = { expertId, scopeEpoch, viewVersion: 7 };
  for (const taskText of ['queued draft', 'late SSE draft', 'late poll draft']) {
    assert.equal((await oldSource.prepareSubmit({ picked, sessionId, taskText })).ok, true);
  }
  stream.emit(finalized('old-1'));
  stream.emit({ type: 'ready', scopeEpoch });
  await pollStarted.promise;

  scopeEpoch = 6;
  stream.emit({ type: 'scope-changed', scopeEpoch });
  const stale = [];
  const detachStale = oldSource.onDraftRecovery((event) => stale.push(event));
  const recovered = [];
  const currentSource = getSource();
  currentSource.onDraftRecovery((event) => recovered.push(event));
  detachStale();
  stream.emit(finalized('old-2'));
  pollReply.resolve(cardJson(200, { scopeEpoch: 5, items: [finalized('old-3')] }));
  await new Promise(setImmediate);
  assert.deepEqual(stale, []);
  assert.deepEqual(recovered, []);

  const currentPick = { expertId, scopeEpoch: 6, viewVersion: 7 };
  assert.equal((await currentSource.prepareSubmit({ picked: currentPick, sessionId, taskText: 'current draft' })).ok, true);
  // A legacy frame carries no epoch and can collide with a new account's identical digest.
  stream.emit({ ...finalized(undefined), scopeEpoch: undefined });
  assert.deepEqual(recovered, []);
  stream.emit(finalized(undefined, 6));
  assert.deepEqual(recovered.map(({ draft }) => draft?.taskText), ['current draft']);
});

for (const boundary of ['scope-changed', 'reconnect with a different scope', 'disposal']) {
  test(`a pending prepareSubmit cannot register a draft after ${boundary} (#484)`, async (t) => {
    const sessionId = 'sess-prepare';
    const expertId = 'exp-fin-1';
    const started = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const { getSource, stream, dispose } = mountDraftRecovery(t, (url) => {
      if (url.includes('/mentions')) return cardJson(200, {
        scopeEpoch: 5, viewVersion: 7, candidates: [{ expertId, displayName: '专家', scopeEpoch: 5, viewVersion: 7 }],
      });
      if (url.endsWith('/selections')) {
        started.resolve();
        return reply.promise;
      }
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected request ${url}`);
    });
    stream.emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    const oldSource = getSource();
    const picked = { expertId, scopeEpoch: 5, viewVersion: 7 };
    const prepare = oldSource.prepareSubmit({ picked, sessionId, taskText: 'old in-flight draft' });
    await started.promise;
    if (boundary === 'disposal') dispose();
    else if (boundary === 'scope-changed') stream.emit({ type: 'scope-changed', scopeEpoch: 6 });
    else {
      stream.fail();
      stream.emit({ type: 'ready', scopeEpoch: 6 });
    }

    reply.resolve(cardJson(201, { selectionToken: 'old-token', draftRecoveryId: 'old-recovery', expertId, sessionId, scopeEpoch: 5 }));
    const late = await prepare;
    assert.equal(late.ok, false);
    assert.equal(late.preserveDraft, true);
    assert.equal(Object.hasOwn(late, 'draft'), false, 'the stale completion must not export the previous scope draft');
    if (boundary !== 'disposal') {
      const restored = [];
      getSource().onDraftRecovery((event) => restored.push(event));
      stream.emit({
        type: 'turn-finalized', scopeEpoch: 6, sessionId, expertId, draftRecoveryId: 'old-recovery',
        status: 'failed', preserveDraft: true,
      });
      assert.deepEqual(restored, []);
    }
  });
}

test('initial ready binds recovery and a restarted Host with a lower epoch clears the prior scope (#484)', async (t) => {
  const sessionId = 'sess-reused';
  const expertId = 'exp-fin-1';
  const draftDigest = 'sha256:reused-across-hosts';
  let scopeEpoch = 9;
  const { getSource, stream } = mountDraftRecovery(t, (url) => {
    if (url.includes('/mentions')) return cardJson(200, {
      scopeEpoch, viewVersion: 1, candidates: [{ expertId, displayName: '专家', scopeEpoch, viewVersion: 1 }],
    });
    if (url.endsWith('/selections')) return cardJson(201, {
      selectionToken: `selected-${scopeEpoch}`, sessionId, expertId, draftDigest, scopeEpoch,
    });
    if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
    assert.fail(`Unexpected request ${url}`);
  });
  stream.emit({ type: 'ready', scopeEpoch, viewVersion: 1 });
  const oldSource = getSource();
  const previousPick = { expertId, scopeEpoch, viewVersion: 1 };
  assert.equal((await oldSource.prepareSubmit({ picked: previousPick, sessionId, taskText: 'previous draft' })).ok, true);

  stream.fail();
  scopeEpoch = 2;
  stream.emit({ type: 'ready', scopeEpoch, viewVersion: 1 });
  const currentSource = getSource();
  const restored = [];
  currentSource.onDraftRecovery((event) => restored.push(event.draft?.taskText));
  const failed = {
    type: 'turn-finalized', sessionId, expertId, draftDigest, status: 'failed', preserveDraft: true,
  };
  stream.emit({ ...failed, scopeEpoch: 9 });
  assert.deepEqual(restored, []);
  const currentPick = { expertId, scopeEpoch, viewVersion: 1 };
  assert.equal((await currentSource.prepareSubmit({ picked: currentPick, sessionId, taskText: 'restarted host draft' })).ok, true);
  stream.emit(failed);
  stream.emit({ ...failed, scopeEpoch: 9 });
  assert.deepEqual(restored, []);
  stream.emit({ ...failed, scopeEpoch });
  assert.deepEqual(restored, ['restarted host draft']);
});

test('Track B zero-candidate query never calls /mentions and a delayed lower-epoch ready frame cannot discard a draft in the confirmed scope (#484)', async (t) => {
  const sessionId = 'sess-mentions-order';
  const expertId = 'exp-fin-1';
  const { getSource, stream } = mountDraftRecovery(t, (url) => {
    if (url.endsWith('/selections')) return cardJson(201, {
      scopeEpoch: 6, sessionId, expertId, selectionToken: 'selection-current', draftRecoveryId: 'recovery-current',
    });
    if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
    if (url.endsWith('/turns/finalized')) return cardJson(200, { scopeEpoch: 6, items: [] });
    assert.fail(url);
  });
  stream.emit({ type: 'ready', scopeEpoch: 6, viewVersion: 1, hostInstanceId: 'host-instance' });
  const source = getSource();
  assert.deepEqual(await source.query('older', { sessionId }), []);
  const picked = { expertId, scopeEpoch: 6, viewVersion: 1 };
  const recovered = [];
  source.onDraftRecovery(({ draft }) => recovered.push(draft.taskText));
  assert.equal((await source.prepareSubmit({ picked, sessionId, taskText: 'Current draft' })).ok, true);

  // Delayed lower-epoch ready from the same hostInstanceId must be ignored without discarding buffered drafts.
  stream.emit({ type: 'ready', scopeEpoch: 5, viewVersion: 1, hostInstanceId: 'host-instance' });
  stream.emit({
    type: 'turn-finalized', scopeEpoch: 6, sessionId, expertId, draftRecoveryId: 'recovery-current',
    status: 'failed', preserveDraft: true,
  });
  assert.deepEqual(recovered, ['Current draft']);
  assert.equal(getSource(), source);
});

test('ready isolates same-epoch Host instances while same-instance reconnect still recovers drafts (#484)', async (t) => {
  const sessionId = 'sess-instance-restart';
  const expertId = 'exp-fin-1';
  const pendingSubmit = Promise.withResolvers();
  let submissions = 0;
  let polls = 0;
  const failed = (draftRecoveryId) => ({
    type: 'turn-finalized', sessionId, expertId, draftRecoveryId, scopeEpoch: 2, status: 'failed', preserveDraft: true,
  });
  const { getSource, stream } = mountDraftRecovery(t, (url) => {
    if (url.includes('/mentions')) return cardJson(200, {
      scopeEpoch: 2, viewVersion: 1, candidates: [{ expertId, displayName: '专家', scopeEpoch: 2, viewVersion: 1 }],
    });
    if (url.endsWith('/selections')) {
      submissions += 1;
      if (submissions === 3) return pendingSubmit.promise;
      return cardJson(201, {
        scopeEpoch: 2, sessionId, expertId,
        selectionToken: `selection-${submissions}`, draftRecoveryId: `recovery-${submissions}`,
      });
    }
    if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
    if (url.endsWith('/turns/finalized')) {
      polls += 1;
      return cardJson(200, { scopeEpoch: 2, items: [failed('recovery-4')] });
    }
    assert.fail(url);
  });
  stream.emit({ type: 'ready', scopeEpoch: 2, viewVersion: 1, hostInstanceId: 'host-instance-a' });
  const previous = getSource();
  const picked = { expertId, scopeEpoch: 2, viewVersion: 1 };
  assert.equal((await previous.prepareSubmit({ picked, sessionId, taskText: 'Previous queued draft' })).ok, true);
  assert.equal((await previous.prepareSubmit({ picked, sessionId, taskText: 'Previous buffered draft' })).ok, true);
  stream.emit(failed('recovery-1'));
  const lateSubmit = previous.prepareSubmit({ picked, sessionId, taskText: 'Previous in-flight draft' });

  stream.fail();
  stream.emit({ type: 'ready', scopeEpoch: 2, viewVersion: 1, hostInstanceId: 'host-instance-b' });
  const current = getSource();
  const recovered = [];
  current.onDraftRecovery(({ draft }) => recovered.push(draft.taskText));
  stream.emit(failed('recovery-2'));
  assert.deepEqual(recovered, []);
  pendingSubmit.resolve(cardJson(201, {
    scopeEpoch: 2, sessionId, expertId, selectionToken: 'selection-3', draftRecoveryId: 'recovery-3',
  }));
  const late = await lateSubmit;
  assert.equal(late.ok, false);
  assert.equal(Object.hasOwn(late, 'draft'), false);
  assert.equal(polls, 0);

  const newPick = { expertId, scopeEpoch: 2, viewVersion: 1 };
  assert.equal((await current.prepareSubmit({ picked: newPick, sessionId, taskText: 'Current reconnect draft' })).ok, true);
  stream.fail();
  stream.emit({ type: 'ready', scopeEpoch: 2, hostInstanceId: 'host-instance-b' });
  getSource().onDraftRecovery(({ draft }) => recovered.push(draft.taskText));
  await new Promise(setImmediate);
  assert.deepEqual(recovered, ['Current reconnect draft']);
  assert.equal(polls, 1);
});

test('a permanently closed EventSource retries after login without overlapping native retries or surviving disposal (#484)', async (t) => {
  const scheduled = [];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (callback, delay) => {
    const timer = { callback, delay, cleared: false };
    scheduled.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => { timer.cleared = true; };
  try {
    const { getSource, stream, eventSources, dispose } = mountDraftRecovery(t, (url) => {
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(url);
    });
    const staleMessage = stream.onmessage;
    const staleError = stream.onerror;

    stream.fail();
    assert.equal(getSource(), null);
    assert.deepEqual(scheduled, [], 'CONNECTING uses EventSource native retry');

    // A 401 response leaves the native EventSource permanently CLOSED.
    stream.fail(stream.constructor.CLOSED);
    stream.fail(stream.constructor.CLOSED);
    assert.deepEqual(scheduled.map((timer) => timer.delay), [5_000]);
    assert.equal(stream.closed, true);
    scheduled[0].callback();
    assert.equal(eventSources.length, 2);
    const replacement = eventSources[1];

    staleMessage({ data: JSON.stringify({ type: 'ready', scopeEpoch: 1, hostInstanceId: 'old-host' }) });
    staleError();
    assert.equal(getSource(), null, 'callbacks from the replaced connection cannot activate the candidate source');
    assert.equal(scheduled.length, 1);
    replacement.emit({ type: 'ready', scopeEpoch: 2, hostInstanceId: 'current-host' });
    assert.equal(getSource()?.trigger, '@');

    replacement.fail(replacement.constructor.CLOSED);
    assert.equal(scheduled.length, 2);
    dispose();
    assert.equal(scheduled[1].cleared, true);
    scheduled[1].callback();
    assert.equal(eventSources.length, 2);
    assert.equal(getSource(), null);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test('ExpertTaskStatusCard ignores late handleRefresh response when a newer generation arrives via reconcile during /result (#484)', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  let moduleDef = null;
  const eventSources = [];
  let releaseDelayedResult = null;
  let resultStarted = null;
  const resultStartedPromise = new Promise((resolve) => { resultStarted = resolve; });

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      eventSources.push(this);
    }
    emit(payload) { this.onmessage?.({ data: JSON.stringify(payload) }); }
    close() {}
  }

  globalThis.window = {
    __ModuleLoader__: { load(def) { moduleDef = def; } },
    EventSource: FakeEventSource,
  };
  globalThis.fetch = async (url) => {
    if (url.endsWith('/tasks/task-late-ref-1')) {
      return {
        ok: true,
        status: 200,
        async json() { return { taskId: 'task-late-ref-1', status: 'waiting_user', runGeneration: 1 }; },
      };
    }
    if (url.endsWith('/tasks/task-late-ref-1/result')) {
      resultStarted();
      await new Promise((resolve) => { releaseDelayedResult = resolve; });
      return {
        ok: true,
        status: 200,
        async json() { return { taskId: 'task-late-ref-1', runGeneration: 1, result: 'Old Gen 1 result' }; },
      };
    }
    return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [] }; } };
  };

  try {
    new Function(clientSource)();
    const stateSlots = [];
    const refSlots = [];
    const effectCleanups = [];
    let stateIdx = 0;
    let refIdx = 0;
    const exported = moduleDef.factory((dep) => {
      if (dep === 'react') {
        return {
          createElement: (type, props, ...children) => ({ type, props, children }),
          useState(init) {
            const idx = stateIdx++;
            if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? init() : init;
            return [
              stateSlots[idx],
              (next) => { stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next; },
            ];
          },
          useRef(init) {
            const idx = refIdx++;
            if (!(idx in refSlots)) refSlots[idx] = { current: init };
            return refSlots[idx];
          },
          useCallback: (fn) => fn,
          useEffect(fn) {
            const cleanup = fn();
            if (typeof cleanup === 'function') effectCleanups.push(cleanup);
          },
        };
      }
      throw new Error(`Unexpected require: ${dep}`);
    });

    const disposers = [];
    exported.apply({
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      effect(register) { const d = register(); if (typeof d === 'function') disposers.push(d); },
    }, { dispatchEnabled: false });

    const initialTask = { taskId: 'task-late-ref-1', requestId: 'req-late-ref-1', status: 'waiting_user', runGeneration: 1 };
    const renderCard = () => {
      stateIdx = 0;
      refIdx = 0;
      return exported.ExpertTaskStatusCard({ initialTask });
    };
    const findNodes = (node, pred, acc = []) => {
      if (!node || typeof node !== 'object') return acc;
      if (pred(node)) acc.push(node);
      for (const child of node.children ?? []) findNodes(child, pred, acc);
      return acc;
    };

    const t0 = renderCard();
    const refreshPromise = findNodes(t0, (n) => n.props?.['data-testid'] === 'fexp-task-refresh')[0].props.onClick();
    await resultStartedPromise;

    // While /result for g1 is still in flight, SSE reconcile advances card to g2 running.
    eventSources[0].emit({
      type: 'task-reconciled',
      requestId: 'req-late-ref-1',
      taskId: 'task-late-ref-1',
      status: 'running',
      runGeneration: 2,
    });
    renderCard();

    // Delayed g1 /result resolves -> must NOT roll back g2 running to g1 waiting_user.
    releaseDelayedResult();
    await refreshPromise;
    const tAfter = renderCard();
    assert.equal(tAfter.props['data-task-status'], 'running');
    assert.equal(findNodes(tAfter, (n) => n.props?.['data-testid'] === 'fexp-task-result').length, 0);
    assert.equal(findNodes(tAfter, (n) => n.props?.['data-testid'] === 'fexp-followup-btn').length, 0);

    for (const c of effectCleanups) c();
    for (const d of disposers) d();
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test('turn-finalized arriving while draftRecoveryListener is temporarily unregistered queues recovery and delivers once when new listener attaches (#484)', async () => {
  const eventSources = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('/mentions')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            scopeEpoch: 5,
            viewVersion: 7,
            candidates: [{ expertId: 'exp-fin-1', displayName: '经营分析专家', scopeEpoch: 5, viewVersion: 7 }],
          };
        },
      };
    }
    if (url.includes('/selections') && init?.method === 'POST') {
      return {
        ok: true,
        status: 201,
        async json() {
          return {
            selectionToken: 'sel-queued-rec-1',
            expertId: 'exp-fin-1',
            sessionId: 'sess-remount',
            draftDigest: 'sha256:remount-1',
            expiresAt: '2030-01-01T00:02:00.000Z',
          };
        },
      };
    }
    return { ok: true, status: 200, async json() { return { reconciled: [], notFound: [], stillPending: [], items: [] }; } };
  };

  const { exported, restore } = loadClientModule({ eventSources, fetchImpl });
  try {
    let registeredSpec = null;
    const disposers = [];
    exported.apply({
      slots: { inject(_n, fn) { fn(); return () => {}; }, register() { return () => {}; } },
      inputTriggers: {
        registerSource(spec) {
          registeredSpec = spec;
          return () => { registeredSpec = null; };
        },
      },
      effect(register) { const d = register(); if (typeof d === 'function') disposers.push(d); },
    }, { dispatchEnabled: true });

    eventSources[0].emit({ type: 'ready', scopeEpoch: 5, viewVersion: 7 });
    const rows = [{ expertId: 'exp-fin-1', scopeEpoch: 5, viewVersion: 7 }];
    const oldRecovered = [];
    const detachOld = registeredSpec.onDraftRecovery((evt) => oldRecovered.push(evt));

    const prep = await registeredSpec.prepareSubmit({
      picked: rows[0],
      sessionId: 'sess-remount',
      taskText: 'Draft during listener remount',
      draftVersion: 1,
    });
    assert.equal(prep.ok, true);

    // Old listener detaches before turn-finalized arrives.
    detachOld();
    eventSources[0].emit({
      type: 'turn-finalized',
      sessionId: 'sess-remount',
      expertId: 'exp-fin-1',
      draftDigest: 'sha256:remount-1',
      status: 'model_did_not_delegate',
      preserveDraft: true,
      notice: '主助手未调用所选专家，已保留您的草稿。',
    });
    assert.equal(oldRecovered.length, 0);

    // New listener attaches after remount -> receives the queued draft recovery exactly once.
    const newRecovered = [];
    registeredSpec.onDraftRecovery((evt) => newRecovered.push(evt));
    assert.equal(newRecovered.length, 1);
    assert.equal(newRecovered[0].draft?.taskText, 'Draft during listener remount');

    // Attaching another listener later must not replay already-delivered recovery.
    const laterRecovered = [];
    registeredSpec.onDraftRecovery((evt) => laterRecovered.push(evt));
    assert.equal(laterRecovered.length, 0);

    for (const d of disposers) d();
  } finally {
    restore();
  }
});

function mountReviewTaskCard(t, { initialTask, fetchImpl, withMentions = false }) {
  const state = [];
  const refs = [];
  const effects = [];
  let stateIndex;
  let refIndex;
  let effectIndex;
  let pendingEffects;
  let renderAgain;
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const index = stateIndex++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], (update) => {
        const next = typeof update === 'function' ? update(state[index]) : update;
        if (!Object.is(state[index], next)) {
          state[index] = next;
          renderAgain = true;
        }
      }];
    },
    useRef(initial) {
      const index = refIndex++;
      return refs[index] ??= { current: initial };
    },
    useEffect(effect, deps) {
      const index = effectIndex++;
      const previous = effects[index];
      if (previous && deps?.every((value, offset) => Object.is(value, previous.deps?.[offset]))) return;
      pendingEffects.push(() => {
        previous?.cleanup?.();
        effects[index] = { deps, cleanup: effect() };
      });
    },
  };
  const eventSources = [];
  const { exported, restore } = loadClientModule({ eventSources, fetchImpl, react });
  let dispose;
  t.after(() => {
    for (const effect of effects) effect.cleanup?.();
    dispose?.();
    restore();
  });
  exported.apply({
    effect(register) { dispose = register(); },
    inputTriggers: withMentions ? { registerSource: () => () => {} } : undefined,
  }, { dispatchEnabled: withMentions });

  return {
    render(nextTask = initialTask) {
      initialTask = nextTask;
      let tree;
      do {
        stateIndex = refIndex = effectIndex = 0;
        pendingEffects = [];
        renderAgain = false;
        tree = exported.ExpertTaskStatusCard({ initialTask });
        for (const effect of pendingEffects) effect();
      } while (renderAgain);
      return tree;
    },
    emitEvent(payload) {
      eventSources[0].emit(payload);
    },
    emitReconciled(entry) {
      eventSources[0].emit({ type: 'task-reconciled', ...entry });
    },
  };
}

function cardElement(tree, testId) {
  if (!tree || typeof tree !== 'object') return null;
  if (tree.props?.['data-testid'] === testId) return tree;
  for (const child of tree.children ?? []) {
    const found = cardElement(child, testId);
    if (found) return found;
  }
  return null;
}

function cardJson(status, body) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

for (const [deniedAt, statusCode] of [
  ['status', 401], ['result', 403], ['status recheck', 403],
  ['status', 404], ['result', 404], ['status recheck', 404],
]) {
  test(`PR #484 review: clears cached content when ${deniedAt} denies access (${statusCode})`, async (t) => {
    const initialTask = { taskId: 'task-a', requestId: 'request-a', status: 'completed', runGeneration: 1 };
    const cached = {
      runGeneration: 1,
      summary: 'previous summary',
      rawResult: 'previous raw result',
      result: 'previous result',
      sources: [{ authorized: true, title: 'previous source' }],
      artifacts: [{ authorized: true, label: 'previous artifact' }],
    };
    let revoked = false;
    let statusReads = 0;
    let currentResult = cached;
    const code = { 401: 'EXPERT_AUTH_REVOKED', 403: 'EXPERT_ORG_FORBIDDEN', 404: 'EXPERT_TASK_NOT_FOUND' }[statusCode];
    const deny = () => cardJson(statusCode, { error: { code } });
    const card = mountReviewTaskCard(t, {
      initialTask,
      async fetchImpl(url) {
        if (url.endsWith('/tasks/task-a')) {
          statusReads += 1;
          if (revoked && deniedAt === 'status') return deny();
          if (revoked && deniedAt === 'status recheck' && statusReads === 2) return deny();
          return cardJson(200, { status: 'completed', runGeneration: 1 });
        }
        assert.ok(url.endsWith('/tasks/task-a/result'), url);
        if (revoked && deniedAt === 'result') return deny();
        if (revoked && deniedAt === 'status recheck') return cardJson(200, { ...cached, runGeneration: 2 });
        return cardJson(200, currentResult);
      },
    });

    await cardElement(card.render(), 'fexp-task-refresh').props.onClick();
    cardElement(card.render(), 'fexp-raw-toggle').props.onClick();
    assert.equal(cardElement(card.render(), 'fexp-raw-content')?.children[0], cached.rawResult);

    revoked = true;
    statusReads = 0;
    await cardElement(card.render(), 'fexp-task-refresh').props.onClick();
    const assertCleared = (tree) => {
      for (const part of ['fexp-task-summary', 'fexp-task-result', 'fexp-task-sources', 'fexp-task-artifacts', 'fexp-raw-drawer']) {
        assert.equal(cardElement(tree, part), null, part + ' must be removed after authorization is denied');
      }
    };
    const denied = card.render();
    assertCleared(denied);
    assert.match(cardElement(denied, 'fexp-task-notice').children[0], /授权已撤销|无权访问|无权查看/u);
    assertCleared(card.render({ ...initialTask, ...cached }));

    // A successful, authorized result fetch restores only the fresh projection.
    revoked = false;
    currentResult = { runGeneration: 1, rawResult: 'fresh raw result', result: 'fresh result' };
    await cardElement(card.render(), 'fexp-task-refresh').props.onClick();
    const recovered = card.render();
    assert.equal(cardElement(recovered, 'fexp-task-result').children[0], 'fresh result');
    assert.equal(cardElement(recovered, 'fexp-raw-toggle').props['aria-expanded'], false);
    assert.equal(cardElement(recovered, 'fexp-raw-content'), null);
  });
}

for (const [status, code] of [[401, 'EXPERT_AUTH_REVOKED'], [403, 'EXPERT_ORG_FORBIDDEN']]) {
  test('PR #484 review: reconciliation clears cached results on authorization denial (' + status + ')', async (t) => {
    const followupRequest = 'request-followup';
    const draft = 'Draft for the pending follow-up';
    let delivered = 0;
    let reconcileResponse = cardJson(status, { error: { code } });
    const card = mountReviewTaskCard(t, {
      initialTask: {
        taskId: 'task-a', requestId: 'request-a', status: 'waiting_user', runGeneration: 1,
        summary: 'Cached summary', result: 'Cached result', rawResult: 'Cached original',
        sources: [{ authorized: true, title: 'Cached source' }],
        artifacts: [{ authorized: true, label: 'Cached artifact' }],
      },
      async fetchImpl(url) {
        if (url.endsWith('/tasks/task-a/followups')) {
          delivered += 1;
          return cardJson(503, { error: { code: 'EXPERT_ACCEPTANCE_UNKNOWN', details: { requestId: followupRequest } } });
        }
        assert.ok(url.endsWith('/tasks/by-request/' + followupRequest), url);
        return reconcileResponse;
      },
    });

    cardElement(card.render(), 'fexp-raw-toggle').props.onClick();
    cardElement(card.render(), 'fexp-followup-box').children[0].props.onChange({ target: { value: draft } });
    await cardElement(card.render(), 'fexp-followup-btn').props.onClick();
    const pending = card.render();
    assert.equal(pending.props['data-task-status'], 'unknown');
    assert.equal(cardElement(pending, 'fexp-raw-content')?.children[0], 'Cached original');

    await cardElement(pending, 'fexp-task-reconcile').props.onClick();
    const denied = card.render();
    for (const part of ['fexp-task-summary', 'fexp-task-result', 'fexp-task-sources', 'fexp-task-artifacts', 'fexp-raw-drawer']) {
      assert.ok(!cardElement(denied, part), part + ' must be removed after authorization is denied');
    }
    assert.equal(denied.props['data-task-status'], 'unknown');
    assert.equal(cardElement(denied, 'fexp-followup-btn'), null);
    assert.equal(delivered, 1);

    reconcileResponse = cardJson(404, { error: { code: 'EXPERT_TASK_NOT_FOUND' } });
    await cardElement(denied, 'fexp-task-reconcile').props.onClick();
    const inaccessible = card.render();
    assert.equal(inaccessible.props['data-task-status'], 'not_found');
    const retained = cardElement(inaccessible, 'fexp-followup-box').children[0];
    assert.equal(retained.props.value, draft);
    assert.equal(retained.props.readOnly, true);
    assert.equal(delivered, 1);
  });
}

for (const [action, status, code] of [
  ['followups', 401, 'EXPERT_AUTH_REVOKED'],
  ['cancel', 403, 'EXPERT_ORG_FORBIDDEN'],
]) {
  test('PR #484 review: ' + action + ' denial clears cached results and keeps the unsent draft', async (t) => {
    const card = mountReviewTaskCard(t, {
      initialTask: {
        taskId: 'task-a', requestId: 'request-a', status: 'waiting_user', runGeneration: 1,
        summary: 'Cached summary', result: 'Cached result', rawResult: 'Cached original',
        sources: [{ authorized: true, title: 'Cached source' }],
        artifacts: [{ authorized: true, label: 'Cached artifact' }],
      },
      async fetchImpl(url) {
        assert.ok(url.endsWith('/tasks/task-a/' + action), url);
        return cardJson(status, { error: { code } });
      },
    });

    const draft = 'Keep the unsent text';
    cardElement(card.render(), 'fexp-raw-toggle').props.onClick();
    cardElement(card.render(), 'fexp-followup-box').children[0].props.onChange({ target: { value: draft } });
    const before = card.render();
    assert.equal(cardElement(before, 'fexp-raw-content').children[0], 'Cached original');
    const button = action === 'followups' ? 'fexp-followup-btn' : 'fexp-task-cancel';
    await cardElement(before, button).props.onClick();

    const denied = card.render();
    for (const part of ['fexp-task-summary', 'fexp-task-result', 'fexp-task-sources', 'fexp-task-artifacts', 'fexp-raw-drawer']) {
      assert.ok(!cardElement(denied, part), part + ' must be removed after denial');
    }
    assert.equal(cardElement(denied, 'fexp-followup-box').children[0].props.value, draft);
  });
}

for (const withMentions of [false, true]) {
  test('PR #484 review: scope change hides a mounted card and rejects its in-flight response (' + (withMentions ? 'mentions' : 'recovery only') + ')', async (t) => {
    const response = Promise.withResolvers();
    let readbacks = 0;
    let mutations = 0;
    const initialTask = { taskId: 'task-a', requestId: 'request-a', status: 'waiting_user', result: 'Old result', rawResult: 'Old original' };
    const card = mountReviewTaskCard(t, {
      withMentions,
      initialTask,
      async fetchImpl(url) {
        if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
        if (url.endsWith('/tasks/task-a')) return response.promise;
        if (url.endsWith('/tasks/task-a/cancel')) mutations += 1;
        if (url.endsWith('/tasks/task-a/result')) readbacks += 1;
        return cardJson(200, { result: 'Late result' });
      },
    });

    card.render();
    card.emitEvent({ type: 'ready', scopeEpoch: 4, hostInstanceId: 'host-a' });
    cardElement(card.render(), 'fexp-raw-toggle').props.onClick();
    card.emitEvent({ type: 'ready', scopeEpoch: 4, hostInstanceId: 'host-a' });
    const before = card.render();
    assert.equal(cardElement(before, 'fexp-raw-content').children[0], 'Old original');
    const pending = cardElement(before, 'fexp-task-refresh').props.onClick();
    if (withMentions) {
      card.emitEvent({ type: 'ready', scopeEpoch: 4, hostInstanceId: 'host-b' });
    } else {
      card.emitEvent({ type: 'scope-changed', scopeEpoch: 5 });
    }
    const hidden = card.render();
    assert.ok(!hidden, 'the old scope card must be hidden');
    response.resolve(cardJson(200, { status: 'completed', runGeneration: 1 }));
    await pending;
    await cardElement(before, 'fexp-task-cancel').props.onClick();
    assert.equal(card.render({ ...initialTask, result: 'Stale parent projection' }), null);
    assert.equal(readbacks, 0);
    assert.equal(mutations, 0);
  });
}

for (const pendingFollowup of [true, false]) {
  test('PR #484 review: batch reconciliation denial clears cached results (' + (pendingFollowup ? 'retains the pending draft' : 'rejects an older refresh') + ')', async (t) => {
    const pendingRefresh = Promise.withResolvers();
    let followupCalls = 0;
    const draft = 'Keep this draft while reconciling';
    const card = mountReviewTaskCard(t, {
      initialTask: { taskId: 'task-a', requestId: 'request-a', status: 'waiting_user', result: 'Cached result', rawResult: 'Cached original' },
      async fetchImpl(url) {
        if (url.endsWith('/tasks/reconcile')) return cardJson(401, { error: { code: 'EXPERT_AUTH_REVOKED' } });
        if (url.endsWith('/tasks/task-a')) return cardJson(200, { status: 'completed', runGeneration: 1 });
        if (url.endsWith('/tasks/task-a/result')) return pendingRefresh.promise;
        if (url.endsWith('/tasks/task-a/followups')) {
          followupCalls += 1;
          return cardJson(503, { error: { code: 'EXPERT_ACCEPTANCE_UNKNOWN', details: { requestId: 'request-followup' } } });
        }
        assert.ok(url.endsWith('/tasks/by-request/request-followup'), url);
        return cardJson(404, { error: { code: 'EXPERT_TASK_NOT_FOUND' } });
      },
    });

    cardElement(card.render(), 'fexp-raw-toggle').props.onClick();
    let refresh;
    if (pendingFollowup) {
      cardElement(card.render(), 'fexp-followup-box').children[0].props.onChange({ target: { value: draft } });
      await cardElement(card.render(), 'fexp-followup-btn').props.onClick();
    } else {
      refresh = cardElement(card.render(), 'fexp-task-refresh').props.onClick();
    }
    assert.equal(cardElement(card.render(), 'fexp-raw-content').children[0], 'Cached original');

    card.emitEvent({ type: 'ready', scopeEpoch: 4, hostInstanceId: 'host-a' });
    await new Promise(setImmediate);
    const denied = card.render();
    assert.ok(!cardElement(denied, 'fexp-task-result'), 'batch authorization denial must clear the cached result');
    assert.equal(cardElement(denied, 'fexp-raw-drawer'), null);

    if (pendingFollowup) {
      assert.equal(denied.props['data-task-status'], 'unknown');
      assert.equal(cardElement(denied, 'fexp-followup-btn'), null);
      await cardElement(denied, 'fexp-task-reconcile').props.onClick();
      const retained = cardElement(card.render(), 'fexp-followup-box').children[0];
      assert.equal(retained.props.value, draft);
      assert.equal(retained.props.readOnly, true);
      assert.equal(followupCalls, 1);
    } else {
      pendingRefresh.resolve(cardJson(200, { runGeneration: 1, result: 'Older authorized result', rawResult: 'Older original' }));
      await refresh;
      assert.equal(cardElement(card.render(), 'fexp-task-result'), null);
    }
  });
}

test('a matching batch notFound clears a known task projection and invalidates an older result read (#484)', async (t) => {
  const resultStarted = Promise.withResolvers();
  const resultReply = Promise.withResolvers();
  const initialTask = {
    taskId: 'task-a', requestId: 'request-a', status: 'waiting_user', runGeneration: 1,
    summary: 'Cached summary', rawResult: 'Cached original', result: 'Cached result',
    sources: [{ authorized: true, title: 'Cached source' }],
    artifacts: [{ authorized: true, label: 'Cached artifact' }],
  };
  let resultReads = 0;
  let batchReads = 0;
  const card = mountReviewTaskCard(t, {
    initialTask,
    async fetchImpl(url) {
      if (url.endsWith('/tasks/reconcile')) {
        batchReads += 1;
        return cardJson(200, { reconciled: [], notFound: ['request-a'], stillPending: [] });
      }
      if (url.endsWith('/tasks/task-a/result')) {
        if (++resultReads === 1) {
          resultStarted.resolve();
          return resultReply.promise;
        }
        return cardJson(200, { runGeneration: 1, result: 'Fresh authorized result' });
      }
      assert.ok(url.endsWith('/tasks/task-a'), url);
      return cardJson(200, { status: 'waiting_user', runGeneration: 1 });
    },
  });

  cardElement(card.render(), 'fexp-followup-box').children[0].props.onChange({ target: { value: 'Retain this draft' } });
  cardElement(card.render(), 'fexp-raw-toggle').props.onClick();
  assert.equal(cardElement(card.render(), 'fexp-raw-content').children[0], 'Cached original');
  const refresh = cardElement(card.render(), 'fexp-task-refresh').props.onClick();
  await resultStarted.promise;

  card.emitEvent({ type: 'ready', scopeEpoch: 4, hostInstanceId: 'host-a' });
  await new Promise(setImmediate);
  const unavailable = card.render();
  assert.equal(batchReads, 1);
  for (const part of ['fexp-task-summary', 'fexp-task-result', 'fexp-task-sources', 'fexp-task-artifacts', 'fexp-raw-drawer']) {
    assert.equal(cardElement(unavailable, part), null, part);
  }
  assert.match(cardElement(unavailable, 'fexp-task-notice').children[0], /未找到.*无权查看/u);
  assert.match(JSON.stringify(unavailable), /请求号：request-a/u);
  assert.equal(cardElement(unavailable, 'fexp-followup-box').children[0].props.value, 'Retain this draft');

  resultReply.resolve(cardJson(200, { runGeneration: 1, result: 'Late previous result', rawResult: 'Late previous original' }));
  await refresh;
  assert.equal(cardElement(card.render(), 'fexp-task-result'), null);
  assert.equal(cardElement(card.render(), 'fexp-raw-drawer'), null);

  await cardElement(card.render(), 'fexp-task-refresh').props.onClick();
  assert.equal(cardElement(card.render(), 'fexp-task-result').children[0], 'Fresh authorized result');
});

test('PR #484 review: a late refresh cannot roll a reconciled task back in the same generation', async (t) => {
  const resultStarted = Promise.withResolvers();
  const resultReply = Promise.withResolvers();
  const initialTask = { taskId: 'task-a', requestId: 'request-a', status: 'waiting_user', runGeneration: 2 };
  const card = mountReviewTaskCard(t, {
    initialTask,
    async fetchImpl(url) {
      if (url.endsWith('/tasks/task-a/result')) {
        resultStarted.resolve();
        return resultReply.promise;
      }
      assert.ok(url.endsWith('/tasks/task-a'), url);
      return cardJson(200, { status: 'waiting_user', runGeneration: 2 });
    },
  });

  const refresh = cardElement(card.render(), 'fexp-task-refresh').props.onClick();
  await resultStarted.promise;
  card.emitReconciled({ ...initialTask, status: 'completed', result: 'authoritative result' });
  // The late reply can arrive in the same event batch, before the reconciled state is rendered.
  resultReply.resolve(cardJson(200, { runGeneration: 2, result: 'stale partial result' }));
  await refresh;

  const current = card.render();
  assert.equal(current.props['data-task-status'], 'completed');
  assert.equal(cardElement(current, 'fexp-task-result').children[0], 'authoritative result');
  assert.equal(cardElement(current, 'fexp-followup-btn'), null);
});

for (const requestOnly of [false, true]) {
  test('PR #484 review: discards manual reconcile after switching ' + (requestOnly ? 'request-only' : 'identified') + ' task cards', async (t) => {
    const reply = Promise.withResolvers();
    const card = mountReviewTaskCard(t, {
      initialTask: { ...(requestOnly ? {} : { taskId: 'task-a' }), requestId: 'request-a', status: 'unknown', runGeneration: 1 },
      async fetchImpl(url) {
        assert.ok(url.endsWith('/tasks/by-request/request-a'), url);
        return reply.promise;
      },
    });

    const reconcile = cardElement(card.render(), 'fexp-task-reconcile').props.onClick();
    const newTask = {
      ...(requestOnly ? {} : { taskId: 'task-b' }),
      requestId: 'request-b',
      status: requestOnly ? 'unknown' : 'completed',
      runGeneration: 1,
      result: 'result for task B',
    };
    const switched = card.render(newTask);
    const newAction = requestOnly ? 'fexp-task-reconcile' : 'fexp-task-refresh';
    reply.resolve(cardJson(200, { taskId: 'task-a', status: 'failed', runGeneration: 1, result: 'result for task A' }));
    await reconcile;

    const current = card.render();
    assert.equal(current.props['data-task-status'], newTask.status);
    assert.equal(cardElement(current, 'fexp-task-result').children[0], 'result for task B');
    assert.match(JSON.stringify(current), /请求号：request-b/u);
    assert.doesNotMatch(JSON.stringify(current), /任务号：task-a/u);
    assert.equal(cardElement(switched, newAction).props.disabled, false, 'the old task must release the card actions');
  });
}

for (const action of ['followup', 'cancel']) {
  test('PR #484 review: discards a late ' + action + ' after switching tasks', async (t) => {
    const reply = Promise.withResolvers();
    const card = mountReviewTaskCard(t, {
      initialTask: { taskId: 'task-a', requestId: 'request-a', status: 'waiting_user', runGeneration: 1 },
      async fetchImpl(url) {
        assert.ok(url.endsWith(action === 'followup' ? '/tasks/task-a/followups' : '/tasks/task-a/cancel'), url);
        return reply.promise;
      },
    });

    const followupInput = (tree) => cardElement(tree, 'fexp-followup-box').children[0];
    if (action === 'followup') followupInput(card.render()).props.onChange({ target: { value: 'draft for task A' } });
    const actionId = action === 'followup' ? 'fexp-followup-btn' : 'fexp-task-cancel';
    const pending = cardElement(card.render(), actionId).props.onClick();
    const taskB = card.render({ taskId: 'task-b', requestId: 'request-b', status: 'waiting_user', runGeneration: 1 });
    followupInput(taskB).props.onChange({ target: { value: 'draft for task B' } });

    if (action === 'followup') reply.reject(new Error('response lost'));
    else reply.resolve(cardJson(200, { status: 'cancelled', runGeneration: 1, cancelRequested: true }));
    await pending;

    const current = card.render();
    assert.equal(current.props['data-task-status'], 'waiting_user');
    assert.match(JSON.stringify(current), /请求号：request-b/u);
    assert.equal(followupInput(current).props.value, 'draft for task B');
    assert.equal(cardElement(current, 'fexp-task-notice'), null);
  });
}

for (const automatic of [true, false]) {
  test('PR #484 review: first dispatch has an explicit inaccessible state after ' + (automatic ? 'automatic' : 'manual') + ' notFound', async (t) => {
    const calls = [];
    const card = mountReviewTaskCard(t, {
      initialTask: { requestId: 'request-first', status: 'unknown' },
      async fetchImpl(url, init) {
        calls.push([url, init?.method]);
        return cardJson(404, { error: { code: 'EXPERT_TASK_NOT_FOUND' } });
      },
    });

    const pending = card.render();
    assert.equal(pending.props['data-task-status'], 'unknown');
    if (automatic) card.emitReconciled({ requestId: 'request-first', notFound: true, status: 'not_found' });
    else await cardElement(pending, 'fexp-task-reconcile').props.onClick();

    const current = card.render();
    assert.equal(current.props['data-task-status'], 'not_found');
    assert.match(cardElement(current, 'fexp-task-status-badge').children[0], /不可访问/u);
    assert.match(cardElement(current, 'fexp-task-notice').children[0], /未找到.*无权查看/u);
    assert.equal(cardElement(current, 'fexp-followup-btn'), null);
    assert.deepEqual(calls, automatic ? [] : [['/api/forge-experts/tasks/by-request/request-first', 'GET']]);
  });
}

for (const sameTask of [true, false]) {
  test('PR #484 recheck: ' + (sameTask ? 'accepts a newer manual result after learning its task id' : 'rejects a result for a conflicting learned task id'), async (t) => {
    const reply = Promise.withResolvers();
    const card = mountReviewTaskCard(t, {
      initialTask: { taskId: '  ', requestId: 'request-a', status: 'unknown' },
      async fetchImpl(url) {
        assert.ok(url.endsWith('/tasks/by-request/request-a'), url);
        return reply.promise;
      },
    });

    const manual = cardElement(card.render(), 'fexp-task-reconcile').props.onClick();
    card.emitReconciled({ requestId: 'request-a', taskId: 'task-a', status: 'running', runGeneration: 1 });
    reply.resolve(cardJson(200, {
      taskId: sameTask ? 'task-a' : 'task-b',
      status: 'completed',
      runGeneration: 2,
      result: 'manual result',
    }));
    await manual;

    const current = card.render();
    assert.match(JSON.stringify(current), /任务号：task-a/u);
    assert.equal(current.props['data-task-status'], sameTask ? 'completed' : 'running');
    assert.equal(cardElement(current, 'fexp-task-result')?.children[0], sameTask ? 'manual result' : undefined);
  });
}

test('PR #484 recheck: a duplicate notFound cannot discard a successful manual retry', async (t) => {
  const reply = Promise.withResolvers();
  const card = mountReviewTaskCard(t, {
    initialTask: { requestId: 'request-a', status: 'unknown' },
    async fetchImpl(url) {
      assert.ok(url.endsWith('/tasks/by-request/request-a'), url);
      return reply.promise;
    },
  });
  card.render();
  const announcement = { requestId: 'request-a', status: 'not_found', notFound: true };
  card.emitReconciled(announcement);
  const unavailable = card.render();
  assert.equal(unavailable.props['data-task-status'], 'not_found');

  const manual = cardElement(unavailable, 'fexp-task-reconcile').props.onClick();
  card.emitReconciled(announcement);
  reply.resolve(cardJson(200, { taskId: 'task-a', status: 'completed', runGeneration: 1, result: 'found result' }));
  await manual;

  const current = card.render();
  assert.equal(current.props['data-task-status'], 'completed');
  assert.equal(cardElement(current, 'fexp-task-result')?.children[0], 'found result');
});

test('PR #484 recheck: a duplicate completed announcement cannot discard a same-generation result refresh', async (t) => {
  const resultStarted = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const card = mountReviewTaskCard(t, {
    initialTask: { requestId: 'request-a', status: 'unknown' },
    async fetchImpl(url) {
      if (url.endsWith('/tasks/task-a/result')) {
        resultStarted.resolve();
        return reply.promise;
      }
      assert.ok(url.endsWith('/tasks/task-a'), url);
      return cardJson(200, { status: 'completed', runGeneration: 1 });
    },
  });
  card.render();
  const announcement = { requestId: 'request-a', taskId: 'task-a', status: 'completed', runGeneration: 1 };
  card.emitReconciled(announcement);

  const refresh = cardElement(card.render(), 'fexp-task-refresh').props.onClick();
  await resultStarted.promise;
  card.emitReconciled(announcement);
  reply.resolve(cardJson(200, { runGeneration: 1, result: 'first authorized result' }));
  await refresh;

  const current = card.render();
  assert.equal(current.props['data-task-status'], 'completed');
  assert.equal(cardElement(current, 'fexp-task-result')?.children[0], 'first authorized result');
});

test('SM-Picker pure reducer covers full lifecycle, session reset, locked guard, and fail-closed invalidation (§3.7)', () => {
  const { exported, restore } = loadClientModule();
  try {
    const { PICKER_STATES, createPickerInitialState, reducePickerState } = exported;

    // 1. Blank homepage without sessionId starts UNBOUND; binding a session enters IDLE_LOCAL.
    const unbound = createPickerInitialState(null);
    assert.equal(unbound.phase, PICKER_STATES.UNBOUND);
    assert.equal(reducePickerState(unbound, { type: 'OPEN_MENU' }).phase, PICKER_STATES.UNBOUND);

    const idle = reducePickerState(unbound, { type: 'SESSION_CHANGED', sessionId: 'sess-1' });
    assert.equal(idle.phase, PICKER_STATES.IDLE_LOCAL);
    assert.equal(idle.selected, null);

    // 2. Open -> select expert -> close/reopen -> select local -> re-select expert -> submit -> lock.
    const opened = reducePickerState(idle, { type: 'OPEN_MENU' });
    assert.equal(opened.phase, PICKER_STATES.MENU_OPEN);
    assert.equal(reducePickerState(opened, { type: 'CLOSE_MENU' }).phase, PICKER_STATES.IDLE_LOCAL);

    const picked = reducePickerState(opened, {
      type: 'SELECT_EXPERT',
      expert: { expertId: 'exp-fin-1', label: '财务分析专家', scopeEpoch: 3, viewVersion: 2 },
    });
    assert.equal(picked.phase, PICKER_STATES.SELECTED_EXPERT);
    assert.equal(picked.selected.expertId, 'exp-fin-1');

    // 3. Fail-closed: INVALIDATE moves SELECTED_EXPERT -> SELECTION_STALE (never silently back to IDLE_LOCAL).
    const stale = reducePickerState(picked, { type: 'INVALIDATE' });
    assert.equal(stale.phase, PICKER_STATES.SELECTION_STALE);
    assert.equal(stale.selected.expertId, 'exp-fin-1');
    assert.equal(reducePickerState(stale, { type: 'SUBMIT_START' }).phase, PICKER_STATES.SELECTION_STALE);

    // Explicit reset to local is allowed from SELECTION_STALE.
    const backToLocal = reducePickerState(stale, { type: 'SELECT_LOCAL' });
    assert.equal(backToLocal.phase, PICKER_STATES.IDLE_LOCAL);
    assert.equal(backToLocal.selected, null);

    // 4. Submit succeeds -> LOCKED_BOUND ignores subsequent open/select/invalidate.
    const submitting = reducePickerState(picked, { type: 'SUBMIT_START' });
    assert.equal(submitting.phase, PICKER_STATES.PREPARING_SUBMIT);
    const locked = reducePickerState(submitting, { type: 'SUBMIT_SUCCEEDED' });
    assert.equal(locked.phase, PICKER_STATES.LOCKED_BOUND);
    assert.equal(reducePickerState(locked, { type: 'OPEN_MENU' }).phase, PICKER_STATES.LOCKED_BOUND);
    assert.equal(reducePickerState(locked, { type: 'SELECT_LOCAL' }).phase, PICKER_STATES.LOCKED_BOUND);
    assert.equal(reducePickerState(locked, { type: 'INVALIDATE' }).phase, PICKER_STATES.LOCKED_BOUND);

    // Switching to a new session resets back to IDLE_LOCAL.
    const nextSession = reducePickerState(locked, { type: 'SESSION_CHANGED', sessionId: 'sess-2' });
    assert.equal(nextSession.phase, PICKER_STATES.IDLE_LOCAL);
    assert.equal(nextSession.selected, null);
  } finally {
    restore();
  }
});

test('filterAndRankExperts follows DSH search ranking (prefix > substring > word-start fuzzy > description) and disambiguates homonyms (§3.7)', () => {
  const { exported, restore } = loadClientModule();
  try {
    const candidates = [
      { expertId: 'exp-desc', displayName: '法务助手', responsibility: 'review contract cpt clauses', scopeEpoch: 1, viewVersion: 1 },
      { expertId: 'exp-fuzzy', displayName: 'Code Performance Tuner', responsibility: 'benchmarking', scopeEpoch: 1, viewVersion: 1 },
      { expertId: 'exp-sub', displayName: 'My Cpt Helper', responsibility: 'general', scopeEpoch: 1, viewVersion: 1 },
      { expertId: 'exp-prefix', displayName: 'CPT Auditor', responsibility: 'audit', scopeEpoch: 1, viewVersion: 1 },
      { expertId: 'exp-dup-1', displayName: '经营分析专家', disambiguation: '华东区', responsibility: '区域报表', scopeEpoch: 1, viewVersion: 1 },
      { expertId: 'exp-dup-2', displayName: '经营分析专家', responsibility: '集团汇总', scopeEpoch: 1, viewVersion: 1 },
    ];

    const ranked = exported.filterAndRankExperts(candidates, 'ＣＰＴ');
    assert.deepEqual(
      ranked.map((r) => r.expertId),
      ['exp-prefix', 'exp-sub', 'exp-fuzzy', 'exp-desc'],
      'full-width query must normalize and rank prefix -> substring -> word-start fuzzy -> description',
    );

    const all = exported.filterAndRankExperts(candidates, '');
    const dup1 = all.find((r) => r.expertId === 'exp-dup-1');
    const dup2 = all.find((r) => r.expertId === 'exp-dup-2');
    assert.equal(dup1.label, '经营分析专家 · 华东区');
    assert.equal(dup2.label, '经营分析专家 · 集团汇总');
  } finally {
    restore();
  }
});

test('conversation.input.right slot is gated by isolatedMentionsPreview/dispatchEnabled and disposes cleanly (§3.7)', () => {
  const { exported, restore } = loadClientModule();
  try {
    for (const [label, opts, expectPicker] of [
      ['default', {}, false],
      ['isolated', { isolatedMentionsPreview: true }, true],
      ['production', { dispatchEnabled: true }, true],
    ]) {
      const registered = [];
      let disposedCount = 0;
      const disposers = [];
      const ctx = {
        slots: {
          inject(_slotName, fn) {
            fn();
            return () => { disposedCount += 1; };
          },
          register(meta, component) {
            registered.push({ meta, component });
            return () => {};
          },
        },
        inputTriggers: { registerSource: () => () => {} },
        effect(register) {
          const d = register();
          if (typeof d === 'function') disposers.push(d);
        },
      };

      exported.apply(ctx, opts);
      const pickerEntry = registered.find((r) => r.meta.name === 'conversation.input.right');
      assert.equal(Boolean(pickerEntry), expectPicker, `${label} mode picker registration mismatch`);
      if (expectPicker) {
        assert.equal(pickerEntry.meta.id, 'forge-experts-picker');
        assert.equal(pickerEntry.meta.order, 10);
      }
      for (const fn of disposers) fn();
      assert.equal(disposedCount, expectPicker ? 5 : 4, `${label} mode must release every slot registration`);
    }
  } finally {
    restore();
  }
});

test('ExpertSessionPicker defaults to non-blocking local send, enforces single-flight submit, renders menu via portal, and fails closed on SSE invalidation (§3.7)', async (t) => {
  const selectionDeferred = Promise.withResolvers();
  let selectionCalls = 0;
  let mentionsCalls = 0;
  let portalCalls = 0;

  const state = [];
  const refs = [];
  const effects = [];
  let stateIndex;
  let refIndex;
  let effectIndex;
  let pendingEffects;
  let renderAgain;
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const idx = stateIndex++;
      if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
      return [state[idx], (update) => {
        const next = typeof update === 'function' ? update(state[idx]) : update;
        if (!Object.is(state[idx], next)) {
          state[idx] = next;
          renderAgain = true;
        }
      }];
    },
    useRef(initial) {
      const idx = refIndex++;
      return refs[idx] ??= { current: initial };
    },
    useEffect(effect, deps) {
      const idx = effectIndex++;
      const prev = effects[idx];
      if (prev && deps?.every((v, i) => Object.is(v, prev.deps?.[i]))) return;
      pendingEffects.push(() => {
        prev?.cleanup?.();
        effects[idx] = { deps, cleanup: effect() };
      });
    },
  };

  const eventSources = [];
  const { exported, restore } = loadClientModule({
    eventSources,
    react,
    async fetchImpl(url, init) {
      if (url.includes('/session-candidates') || url.includes('/mentions')) {
        mentionsCalls += 1;
        return cardJson(200, {
          scopeEpoch: 4,
          viewVersion: 2,
          candidates: [
            { expertId: 'exp-1', displayName: '经营分析专家', disambiguation: '财务组', responsibility: '报表分析', scopeEpoch: 4, viewVersion: 2 },
          ],
        });
      }
      if (url.endsWith('/selections') && init?.method === 'POST') {
        selectionCalls += 1;
        return selectionDeferred.promise;
      }
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected request: ${url}`);
    },
  });

  let dispose;
  t.after(() => {
    for (const eff of effects) eff.cleanup?.();
    dispose?.();
    restore();
  });

  exported.apply({
    slots: { inject(_n, fn) { return fn(); }, register() { return () => {}; } },
    inputTriggers: { registerSource: () => () => {} },
    effect(register) { dispose = register(); },
  }, { dispatchEnabled: true });

  const controllerRef = { current: null };
  let activeSessionId = 'sess-new-1';
  const renderPicker = (nextSessionId = activeSessionId) => {
    activeSessionId = nextSessionId;
    let tree;
    do {
      stateIndex = refIndex = effectIndex = 0;
      pendingEffects = [];
      renderAgain = false;
      tree = exported.ExpertSessionPicker({
        sessionId: activeSessionId,
        dispatchEnabled: true,
        controllerRef,
        renderPortal(node) {
          portalCalls += 1;
          return { type: 'portal', props: { 'data-testid': 'fexp-portal-host' }, children: [node] };
        },
      });
      for (const eff of pendingEffects) eff();
    } while (renderAgain);
    return tree;
  };

  // 1. Default IDLE_LOCAL: non-blocking send returns mode:'local' with zero HTTP requests.
  const initialTree = renderPicker('sess-new-1');
  assert.equal(initialTree.props['data-picker-phase'], 'IDLE_LOCAL');
  assert.equal(initialTree.props['data-expert-id'], 'local');
  const localRes = await controllerRef.current.prepareSubmit({ taskText: 'Hello local' });
  assert.equal(localRes.ok, true);
  assert.equal(localRes.mode, 'local');
  assert.equal(selectionCalls, 0);
  assert.equal(mentionsCalls, 0);

  // 2. Emit initial trusted SSE ready, then open menu -> loads mentions & renders via portal -> select expert.
  eventSources[0].emit({ type: 'ready', scopeEpoch: 4, hostInstanceId: 'host-4' });
  cardElement(initialTree, 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  const menuTree = renderPicker();
  assert.equal(menuTree.props['data-picker-phase'], 'MENU_OPEN');
  assert.ok(portalCalls >= 1, 'menu must render through portal boundary');
  assert.ok(cardElement(menuTree, 'fexp-picker-option-local'));
  const expertOption = cardElement(menuTree, 'fexp-picker-option');
  assert.ok(expertOption);
  expertOption.props.onClick();

  const selectedTree = renderPicker();
  assert.equal(selectedTree.props['data-picker-phase'], 'SELECTED_EXPERT');
  assert.equal(selectedTree.props['data-expert-id'], 'exp-1');

  // 3. SSE invalidation moves SELECTED_EXPERT -> SELECTION_STALE (fail-closed, zero POST, draft preserved).
  eventSources[0].emit({ type: 'preference-updated', scopeEpoch: 4, viewVersion: 3 });
  const staleTree = renderPicker();
  assert.equal(staleTree.props['data-picker-phase'], 'SELECTION_STALE');
  assert.ok(cardElement(staleTree, 'fexp-picker-notice'));
  const blockedRes = await controllerRef.current.prepareSubmit({ taskText: 'Keep my draft' });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.preserveDraft, true);
  assert.equal(blockedRes.draft.taskText, 'Keep my draft');
  assert.equal(selectionCalls, 0, 'stale selection must never issue POST /selections or silently fall back to local');

  // 4. Re-open & re-select -> concurrent submit is single-flight (only 1 POST) -> LOCKED_BOUND.
  cardElement(staleTree, 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(renderPicker(), 'fexp-picker-option').props.onClick();
  renderPicker();

  const submit1 = controllerRef.current.prepareSubmit({ taskText: 'Run analysis', draftVersion: 1 });
  const submit2 = controllerRef.current.prepareSubmit({ taskText: 'Run analysis', draftVersion: 1 });
  assert.equal(selectionCalls, 1, 'concurrent submit must be serialized (single-flight)');
  const dupRes = await submit2;
  assert.equal(dupRes.inFlight, true);

  selectionDeferred.resolve(cardJson(201, {
    selectionToken: 'sel-picker-1',
    expertId: 'exp-1',
    sessionId: 'sess-new-1',
    draftDigest: 'sha256:picker',
  }));
  const okRes = await submit1;
  assert.equal(okRes.ok, true);
  assert.equal(okRes.mode, 'expert');
  assert.equal(okRes.selectionToken, 'sel-picker-1');

  // Token issuance alone must NOT lock before native acceptance; native rejection unlocks for retry.
  const awaitingNativeTree = renderPicker();
  assert.equal(awaitingNativeTree.props['data-picker-phase'], 'PREPARING_SUBMIT');
  assert.equal(okRes.confirmRejected({ stale: false }), true);
  const unlockedTree = renderPicker();
  assert.equal(unlockedTree.props['data-picker-phase'], 'SELECTED_EXPERT');

  // Re-open menu while valid expert is selected, press Escape -> restores SELECTED_EXPERT; submitting while MENU_OPEN closes & submits.
  cardElement(unlockedTree, 'fexp-picker-trigger').props.onClick();
  const reopenedTree = renderPicker();
  assert.equal(reopenedTree.props['data-picker-phase'], 'MENU_OPEN');
  cardElement(reopenedTree, 'fexp-picker-menu').props.onKeyDown({ key: 'Escape' });
  assert.equal(renderPicker().props['data-picker-phase'], 'SELECTED_EXPERT');

  // Re-open menu and submit while MENU_OPEN -> closes menu and succeeds, then confirmAccepted locks to LOCKED_BOUND.
  cardElement(renderPicker(), 'fexp-picker-trigger').props.onClick();
  renderPicker();
  const retrySubmit = await controllerRef.current.prepareSubmit({ taskText: 'Retry analysis', draftVersion: 2 });
  assert.equal(retrySubmit.ok, true);
  assert.equal(retrySubmit.confirmAccepted(), true);

  const lockedTree = renderPicker();
  assert.equal(lockedTree.props['data-picker-phase'], 'LOCKED_BOUND');
  assert.equal(cardElement(lockedTree, 'fexp-picker-trigger').props.disabled, true);
  assert.equal(cardElement(lockedTree, 'fexp-picker-clear'), null);

  // Subsequent turn in an already-bound session succeeds with mode:'bound' and zero extra /selections POST.
  const boundCountBefore = selectionCalls;
  const boundNext = await controllerRef.current.prepareSubmit({ taskText: 'Follow-up turn' });
  assert.equal(boundNext.ok, true);
  assert.equal(boundNext.mode, 'bound');
  assert.equal(boundNext.expertId, 'exp-1');
  assert.equal(selectionCalls, boundCountBefore);
});

test('PR #543 review fixes: preview mode blocks POST /selections, A->B->A isolates late responses, SSE disconnect recovers on same-scope ready, and native prepareSubmit bridge delegates to picker', async (t) => {
  const deferredA1 = Promise.withResolvers();
  const deferredA2 = Promise.withResolvers();
  let selectionCalls = 0;

  const createHarness = ({ dispatchEnabled }) => {
    const state = [];
    const refs = [];
    const effects = [];
    let stateIndex;
    let refIndex;
    let effectIndex;
    let pendingEffects;
    let renderAgain;
    const react = {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState(initial) {
        const idx = stateIndex++;
        if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
        return [state[idx], (update) => {
          const next = typeof update === 'function' ? update(state[idx]) : update;
          if (!Object.is(state[idx], next)) {
            state[idx] = next;
            renderAgain = true;
          }
        }];
      },
      useRef(initial) {
        const idx = refIndex++;
        return refs[idx] ??= { current: initial };
      },
      useMemo: (fn) => fn(),
      useEffect(effect, deps) {
        const idx = effectIndex++;
        const prev = effects[idx];
        if (prev && deps?.every((v, i) => Object.is(v, prev.deps?.[i]))) return;
        pendingEffects.push(() => {
          prev?.cleanup?.();
          effects[idx] = { deps, cleanup: effect() };
        });
      },
    };
    const eventSources = [];
    let registeredSource = null;
    const { exported, restore } = loadClientModule({
      eventSources,
      react,
      async fetchImpl(url, init) {
        if (url.includes('/session-candidates') || url.includes('/mentions')) {
          return cardJson(200, {
            scopeEpoch: 7,
            viewVersion: 1,
            candidates: [{ expertId: 'exp-a', displayName: '研发专家', scopeEpoch: 7, viewVersion: 1 }],
          });
        }
        if (url.endsWith('/selections') && init?.method === 'POST') {
          selectionCalls += 1;
          return selectionCalls === 1 ? deferredA1.promise : deferredA2.promise;
        }
        if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
        assert.fail(`Unexpected request: ${url}`);
      },
    });
    let dispose;
    t.after(() => {
      for (const eff of effects) eff.cleanup?.();
      dispose?.();
      restore();
    });
    exported.apply({
      slots: { inject(_n, fn) { return fn(); }, register() { return () => {}; } },
      inputTriggers: {
        registerSource(spec) {
          registeredSource = spec;
          return () => { registeredSource = null; };
        },
      },
      effect(register) { dispose = register(); },
    }, dispatchEnabled ? { dispatchEnabled: true } : { isolatedMentionsPreview: true });

    const controllerRef = { current: null };
    let curSession = 'sess-A';
    const render = (nextSession = curSession) => {
      curSession = nextSession;
      let tree;
      do {
        stateIndex = refIndex = effectIndex = 0;
        pendingEffects = [];
        renderAgain = false;
        tree = exported.ExpertSessionPicker({ sessionId: curSession, dispatchEnabled, controllerRef });
        for (const eff of pendingEffects) eff();
      } while (renderAgain);
      return tree;
    };
    return { render, controllerRef, getSource: () => registeredSource, stream: eventSources[0] };
  };

  // 1. Preview mode (dispatchEnabled: false) allows browsing/selecting after ready but rejects prepareSubmit with zero POST.
  const preview = createHarness({ dispatchEnabled: false });
  preview.stream.emit({ type: 'ready', scopeEpoch: 7, hostInstanceId: 'host-1' });
  cardElement(preview.render('sess-preview'), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(preview.render(), 'fexp-picker-option').props.onClick();
  preview.render();
  const previewBlocked = await preview.controllerRef.current.prepareSubmit({ taskText: 'Preview draft' });
  assert.equal(previewBlocked.ok, false);
  assert.equal(previewBlocked.code, 'EXPERT_DISPATCH_DISABLED');
  assert.equal(previewBlocked.preserveDraft, true);
  assert.equal(previewBlocked.draft.taskText, 'Preview draft');
  assert.equal(selectionCalls, 0);

  // 2. Production mode: transient SSE disconnect -> SELECTION_STALE -> same-scope ready recovers to SELECTED_EXPERT.
  const prod = createHarness({ dispatchEnabled: true });
  prod.stream.emit({ type: 'ready', scopeEpoch: 7, hostInstanceId: 'host-1' });
  cardElement(prod.render('sess-A'), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(prod.render(), 'fexp-picker-option').props.onClick();
  assert.equal(prod.render().props['data-picker-phase'], 'SELECTED_EXPERT');

  prod.stream.fail();
  assert.equal(prod.render().props['data-picker-phase'], 'SELECTION_STALE');
  prod.stream.emit({ type: 'ready', scopeEpoch: 7, hostInstanceId: 'host-1' });
  assert.equal(prod.render().props['data-picker-phase'], 'SELECTED_EXPERT');

  // 3. A -> B -> A late response isolation + native prepareSubmit bridge (without picked).
  const reqA1 = prod.getSource().prepareSubmit({ sessionId: 'sess-A', taskText: 'Old A draft', draftVersion: 1 });
  assert.equal(selectionCalls, 1);

  // Switch A -> B -> A and start a new submission A2 before A1 resolves.
  prod.render('sess-B');
  cardElement(prod.render('sess-A'), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(prod.render(), 'fexp-picker-option').props.onClick();
  prod.render();
  const reqA2 = prod.getSource().prepareSubmit({ sessionId: 'sess-A', taskText: 'New A draft', draftVersion: 2 });
  assert.equal(selectionCalls, 2);

  // Late A1 resolves first -> must NOT mutate state or release A2's lock.
  deferredA1.resolve(cardJson(201, { selectionToken: 'tok-A1-stale', expertId: 'exp-a', sessionId: 'sess-A' }));
  const resA1 = await reqA1;
  assert.equal(resA1.ok, false);
  assert.equal(resA1.code, 'EXPERT_SELECTION_INVALID');
  assert.equal(prod.render().props['data-picker-phase'], 'PREPARING_SUBMIT');

  // Now A2 resolves -> accepted cleanly and locks only after confirmAccepted().
  deferredA2.resolve(cardJson(201, { selectionToken: 'tok-A2-fresh', expertId: 'exp-a', sessionId: 'sess-A' }));
  const resA2 = await reqA2;
  assert.equal(resA2.ok, true);
  assert.equal(resA2.selectionToken, 'tok-A2-fresh');
  assert.equal(resA2.confirmAccepted(), true);
  assert.equal(prod.render().props['data-picker-phase'], 'LOCKED_BOUND');
});

test('PR #543 follow-up: guards handleSelectLocal callback, retains LOCKED_BOUND across A->B->A (purged on scope-changed), and auto-refreshes open menu on invalidation/reconnect', async (t) => {
  let mentionsVersion = 1;
  let mentionsCalls = 0;
  const selectionChanges = [];
  const state = [];
  const refs = [];
  const effects = [];
  let stateIndex;
  let refIndex;
  let effectIndex;
  let pendingEffects;
  let renderAgain;
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const idx = stateIndex++;
      if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
      return [state[idx], (update) => {
        const next = typeof update === 'function' ? update(state[idx]) : update;
        if (!Object.is(state[idx], next)) {
          state[idx] = next;
          renderAgain = true;
        }
      }];
    },
    useRef(initial) {
      const idx = refIndex++;
      return refs[idx] ??= { current: initial };
    },
    useMemo: (fn) => fn(),
    useEffect(effect, deps) {
      const idx = effectIndex++;
      const prev = effects[idx];
      if (prev && deps?.every((v, i) => Object.is(v, prev.deps?.[i]))) return;
      pendingEffects.push(() => {
        prev?.cleanup?.();
        effects[idx] = { deps, cleanup: effect() };
      });
    },
  };

  const eventSources = [];
  const { exported, restore } = loadClientModule({
    eventSources,
    react,
    async fetchImpl(url, init) {
      if (url.includes('/session-candidates') || url.includes('/mentions')) {
        mentionsCalls += 1;
        return cardJson(200, {
          scopeEpoch: 9,
          viewVersion: mentionsVersion,
          candidates: [
            { expertId: `exp-v${mentionsVersion}`, displayName: `专家v${mentionsVersion}`, scopeEpoch: 9, viewVersion: mentionsVersion },
          ],
        });
      }
      if (url.endsWith('/selections') && init?.method === 'POST') {
        return cardJson(201, { selectionToken: 'tok-bound-1', expertId: 'exp-v2', sessionId: 'sess-bound-A' });
      }
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected request: ${url}`);
    },
  });

  let dispose;
  t.after(() => {
    for (const eff of effects) eff.cleanup?.();
    dispose?.();
    restore();
  });
  exported.apply({
    slots: { inject(_n, fn) { return fn(); }, register() { return () => {}; } },
    inputTriggers: { registerSource: () => () => {} },
    effect(register) { dispose = register(); },
  }, { dispatchEnabled: true });

  const controllerRef = { current: null };
  let curSession = 'sess-bound-A';
  const render = (nextSession = curSession) => {
    curSession = nextSession;
    let tree;
    do {
      stateIndex = refIndex = effectIndex = 0;
      pendingEffects = [];
      renderAgain = false;
      tree = exported.ExpertSessionPicker({
        sessionId: curSession,
        dispatchEnabled: true,
        controllerRef,
        onSelectionChange: (sel) => selectionChanges.push(sel),
      });
      for (const eff of pendingEffects) eff();
    } while (renderAgain);
    return tree;
  };

  // 1. Open menu from IDLE_LOCAL -> non-disconnect preference-updated auto-reloads fresh candidates.
  eventSources[0].emit({ type: 'ready', scopeEpoch: 9, hostInstanceId: 'host-9' });
  cardElement(render('sess-bound-A'), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  assert.equal(cardElement(render(), 'fexp-picker-option')?.props['data-expert-id'], 'exp-v1');
  const callsAfterOpen = mentionsCalls;

  mentionsVersion = 2;
  eventSources[0].emit({ type: 'preference-updated', scopeEpoch: 9, viewVersion: 2 });
  await new Promise(setImmediate);
  const refreshedMenu = render();
  assert.equal(refreshedMenu.props['data-picker-phase'], 'MENU_OPEN');
  assert.equal(mentionsCalls, callsAfterOpen + 1, 'non-disconnect invalidation must auto-refresh open menu');
  assert.equal(cardElement(refreshedMenu, 'fexp-picker-option')?.props['data-expert-id'], 'exp-v2');

  // 2. Select exp-v2 -> submit -> confirmAccepted -> LOCKED_BOUND.
  const localOptionBeforeLock = cardElement(refreshedMenu, 'fexp-picker-option-local');
  cardElement(refreshedMenu, 'fexp-picker-option').props.onClick();
  render();
  const submitRes = await controllerRef.current.prepareSubmit({ taskText: 'Bind session A' });
  assert.equal(submitRes.ok, true);
  assert.equal(submitRes.confirmAccepted(), true);
  assert.equal(render().props['data-picker-phase'], 'LOCKED_BOUND');

  // Calling stale local option handler after LOCKED_BOUND must NOT invoke onSelectionChange(null).
  const changesBefore = selectionChanges.length;
  localOptionBeforeLock.props.onClick();
  assert.equal(selectionChanges.length, changesBefore, 'ignored SELECT_LOCAL in LOCKED_BOUND must not emit onSelectionChange(null)');

  // 3. Switch A -> B -> A preserves LOCKED_BOUND for A while B starts IDLE_LOCAL, and follow-up submits do not POST /selections.
  const treeB = render('sess-bound-B');
  assert.equal(treeB.props['data-picker-phase'], 'IDLE_LOCAL');
  const treeABack = render('sess-bound-A');
  assert.equal(treeABack.props['data-picker-phase'], 'LOCKED_BOUND');
  assert.equal(treeABack.props['data-expert-id'], 'exp-v2');
  const boundFollowup = await controllerRef.current.prepareSubmit({ taskText: 'Follow-up after A->B->A' });
  assert.equal(boundFollowup.ok, true);
  assert.equal(boundFollowup.mode, 'bound');
  assert.equal(boundFollowup.expertId, 'exp-v2');

  // 4. scope-changed clears bound session cache so switching back does not leak across scopes.
  eventSources[0].emit({ type: 'scope-changed', scopeEpoch: 10 });
  render('sess-bound-B');
  const treeAAfterScope = render('sess-bound-A');
  assert.equal(treeAAfterScope.props['data-picker-phase'], 'IDLE_LOCAL');
});

test('PR #543 round-2 review fixes: in-flight invalidation releases lock, SSE disconnect blocks load/submit while local still works, confirmAccepted enforces pendingToken, and homonymous suffix does not inflate search rank', async (t) => {
  // 1. Homonymous trimmed nameCounts (OCR LOW) + disambiguation suffix never inflates rank above displayName fuzzy match (P2).
  {
    const { exported, restore } = loadClientModule();
    try {
      const candidates = [
        { expertId: 'exp-hom-1', displayName: '专家A ', responsibility: 'cpt 财务核对', scopeEpoch: 1, viewVersion: 1 },
        { expertId: 'exp-hom-2', displayName: '专家A', responsibility: '通用问答', scopeEpoch: 1, viewVersion: 1 },
        { expertId: 'exp-fuzzy', displayName: 'Code Performance Tuner', responsibility: 'benchmarking', scopeEpoch: 1, viewVersion: 1 },
      ];
      const all = exported.filterAndRankExperts(candidates, '');
      assert.equal(all.find((c) => c.expertId === 'exp-hom-1')?.label, '专家A · cpt 财务核对');
      assert.equal(all.find((c) => c.expertId === 'exp-hom-2')?.label, '专家A · 通用问答');
      const ranked = exported.filterAndRankExperts(candidates, 'cpt');
      assert.deepEqual(
        ranked.map((r) => r.expertId),
        ['exp-fuzzy', 'exp-hom-1'],
        'displayName word-start fuzzy match must rank above homonymous responsibility suffix match',
      );
    } finally {
      restore();
    }
  }

  // 2. In-flight invalidation releases lock + strict confirmAccepted token check + SSE disconnect gate.
  const firstDeferred = Promise.withResolvers();
  const secondDeferred = Promise.withResolvers();
  let selectionCalls = 0;
  let mentionsCalls = 0;

  const state = [];
  const refs = [];
  const effects = [];
  let stateIndex;
  let refIndex;
  let effectIndex;
  let pendingEffects;
  let renderAgain;
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const idx = stateIndex++;
      if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
      return [state[idx], (update) => {
        const next = typeof update === 'function' ? update(state[idx]) : update;
        if (!Object.is(state[idx], next)) {
          state[idx] = next;
          renderAgain = true;
        }
      }];
    },
    useRef(initial) {
      const idx = refIndex++;
      return refs[idx] ??= { current: initial };
    },
    useMemo: (fn) => fn(),
    useEffect(effect, deps) {
      const idx = effectIndex++;
      const prev = effects[idx];
      if (prev && deps?.every((v, i) => Object.is(v, prev.deps?.[i]))) return;
      pendingEffects.push(() => {
        prev?.cleanup?.();
        effects[idx] = { deps, cleanup: effect() };
      });
    },
  };

  const eventSources = [];
  const { exported, restore } = loadClientModule({
    eventSources,
    react,
    async fetchImpl(url, init) {
      if (url.includes('/session-candidates') || url.includes('/mentions')) {
        mentionsCalls += 1;
        return cardJson(200, {
          scopeEpoch: 11,
          viewVersion: mentionsCalls,
          candidates: [{ expertId: 'exp-r2', displayName: '风控专家', scopeEpoch: 11, viewVersion: mentionsCalls }],
        });
      }
      if (url.endsWith('/selections') && init?.method === 'POST') {
        selectionCalls += 1;
        return selectionCalls === 1 ? firstDeferred.promise : secondDeferred.promise;
      }
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected request: ${url}`);
    },
  });

  let dispose;
  t.after(() => {
    for (const eff of effects) eff.cleanup?.();
    dispose?.();
    restore();
  });
  exported.apply({
    slots: { inject(_n, fn) { return fn(); }, register() { return () => {}; } },
    inputTriggers: { registerSource: () => () => {} },
    effect(register) { dispose = register(); },
  }, { dispatchEnabled: true });

  const controllerRef = { current: null };
  const render = () => {
    let tree;
    do {
      stateIndex = refIndex = effectIndex = 0;
      pendingEffects = [];
      renderAgain = false;
      tree = exported.ExpertSessionPicker({ sessionId: 'sess-r2', dispatchEnabled: true, controllerRef });
      for (const eff of pendingEffects) eff();
    } while (renderAgain);
    return tree;
  };

  eventSources[0].emit({ type: 'ready', scopeEpoch: 11, hostInstanceId: 'host-11' });
  cardElement(render(), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(render(), 'fexp-picker-option').props.onClick();
  render();

  // Start submission #1 (stays in PREPARING_SUBMIT with pendingToken === null).
  const req1 = controllerRef.current.prepareSubmit({ taskText: 'Draft 1' });
  assert.equal(selectionCalls, 1);
  assert.equal(render().props['data-picker-phase'], 'PREPARING_SUBMIT');

  // Calling confirmAccepted before TOKEN_ISSUED must fail (OCR MEDIUM).
  assert.equal(controllerRef.current.confirmAccepted('forged-token'), false);
  assert.equal(controllerRef.current.confirmAccepted(''), false);
  assert.equal(render().props['data-picker-phase'], 'PREPARING_SUBMIT');

  // SSE invalidation arrives while submission #1 is in flight -> transitions to SELECTION_STALE & releases lock.
  eventSources[0].emit({ type: 'preference-updated', scopeEpoch: 11, viewVersion: 2 });
  assert.equal(render().props['data-picker-phase'], 'SELECTION_STALE');

  // User re-opens menu, selects fresh expert, and starts submission #2 -> must NOT be blocked by inFlight!
  cardElement(render(), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(render(), 'fexp-picker-option').props.onClick();
  render();
  const req2 = controllerRef.current.prepareSubmit({ taskText: 'Draft 2' });
  assert.equal(selectionCalls, 2);

  // Late response for submission #1 resolves -> rejected, does NOT return token, does NOT release req2's lock.
  firstDeferred.resolve(cardJson(201, { selectionToken: 'tok-stale-1', expertId: 'exp-r2', sessionId: 'sess-r2' }));
  const res1 = await req1;
  assert.equal(res1.ok, false);
  assert.equal(res1.code, 'EXPERT_SELECTION_INVALID');
  assert.equal(render().props['data-picker-phase'], 'PREPARING_SUBMIT');

  // While req2 is still in flight, a 3rd concurrent submit is still blocked by req2's active lock.
  const dupWhileReq2 = await controllerRef.current.prepareSubmit({ taskText: 'Draft 3' });
  assert.equal(dupWhileReq2.inFlight, true);

  // Resolve req2, then reject natively to return to SELECTED_EXPERT so we can test SSE disconnect gate.
  secondDeferred.resolve(cardJson(201, { selectionToken: 'tok-fresh-2', expertId: 'exp-r2', sessionId: 'sess-r2' }));
  const res2 = await req2;
  assert.equal(res2.ok, true);
  assert.equal(res2.confirmRejected({ stale: false }), true);
  assert.equal(render().props['data-picker-phase'], 'SELECTED_EXPERT');

  // SSE disconnects -> opening menu must NOT call /mentions, and expert submit must fail closed with 0 POST; local send still works.
  const mentionsBeforeDrop = mentionsCalls;
  const selectionsBeforeDrop = selectionCalls;
  eventSources[0].fail();
  assert.equal(render().props['data-picker-phase'], 'SELECTION_STALE');

  cardElement(render(), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  const offlineMenu = render();
  assert.equal(offlineMenu.props['data-picker-phase'], 'MENU_OPEN');
  assert.equal(mentionsCalls, mentionsBeforeDrop, 'offline menu must not fetch /mentions before SSE ready');
  assert.ok(cardElement(offlineMenu, 'fexp-picker-load-error'));

  // Expert submit while SSE disconnected is blocked with draft preserved & 0 POST.
  const offlineSubmit = await controllerRef.current.prepareSubmit({ taskText: 'Offline expert draft' });
  assert.equal(offlineSubmit.ok, false);
  assert.equal(offlineSubmit.preserveDraft, true);
  assert.equal(offlineSubmit.draft.taskText, 'Offline expert draft');
  assert.equal(selectionCalls, selectionsBeforeDrop);

  // Switching to local during SSE disconnect still allows immediate local send.
  cardElement(render(), 'fexp-picker-clear').props.onClick();
  render();
  const offlineLocal = await controllerRef.current.prepareSubmit({ taskText: 'Offline local draft' });
  assert.equal(offlineLocal.ok, true);
  assert.equal(offlineLocal.mode, 'local');
  assert.equal(selectionCalls, selectionsBeforeDrop);

  // Reconnect ready restores stream -> opening menu reloads candidates.
  cardElement(render(), 'fexp-picker-trigger').props.onClick();
  render();
  eventSources[0].emit({ type: 'ready', scopeEpoch: 11, hostInstanceId: 'host-11' });
  await new Promise(setImmediate);
  assert.equal(mentionsCalls, mentionsBeforeDrop + 1, 'SSE ready must reload open menu');
  assert.ok(cardElement(render(), 'fexp-picker-option'));
});

test('PR #543 round-3 review fixes: pre-ready gate, post-token SSE disconnect retains lock until confirmAccepted, unmount revokes in-flight token, async host boundExpert locks same session, and reducer idempotency', async (t) => {
  // 1. Reducer idempotency (OCR MEDIUM/LOW): repeated SELECT_LOCAL / OPEN_MENU returns same object reference.
  {
    const { exported, restore } = loadClientModule();
    try {
      const { createPickerInitialState, reducePickerState } = exported;
      const idle = createPickerInitialState('sess-idem');
      assert.equal(reducePickerState(idle, { type: 'SELECT_LOCAL' }), idle, 'SELECT_LOCAL in IDLE_LOCAL must be idempotent');
      const open = reducePickerState(idle, { type: 'OPEN_MENU' });
      assert.equal(reducePickerState(open, { type: 'OPEN_MENU' }), open, 'OPEN_MENU in MENU_OPEN must be idempotent');
    } finally {
      restore();
    }
  }

  // 2. Pre-ready gate + post-token SSE disconnect + async boundExpert + actual unmount/remount isolation.
  const unmountDeferred = Promise.withResolvers();
  let mentionsCalls = 0;
  let selectionCalls = 0;
  let nextTokenIndex = 0;

  const eventSources = [];
  const { exported, restore } = loadClientModule({
    eventSources,
    react: null,
    async fetchImpl(url, init) {
      if (url.includes('/session-candidates') || url.includes('/mentions')) {
        mentionsCalls += 1;
        return cardJson(200, {
          scopeEpoch: 15,
          viewVersion: 1,
          candidates: [{ expertId: 'exp-r3', displayName: '合规专家', scopeEpoch: 15, viewVersion: 1 }],
        });
      }
      if (url.endsWith('/selections') && init?.method === 'POST') {
        selectionCalls += 1;
        const body = JSON.parse(init.body);
        if (body.sessionId === 'sess-unmount') return unmountDeferred.promise;
        nextTokenIndex += 1;
        return cardJson(201, { selectionToken: `tok-r3-${nextTokenIndex}`, expertId: 'exp-r3', sessionId: body.sessionId });
      }
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected request: ${url}`);
    },
  });
  restore();

  const mountInstance = () => {
    const state = [];
    const refs = [];
    const effects = [];
    let stateIndex;
    let refIndex;
    let effectIndex;
    let pendingEffects;
    let renderAgain;
    const react = {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState(initial) {
        const idx = stateIndex++;
        if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
        return [state[idx], (update) => {
          const next = typeof update === 'function' ? update(state[idx]) : update;
          if (!Object.is(state[idx], next)) {
            state[idx] = next;
            renderAgain = true;
          }
        }];
      },
      useRef(initial) {
        const idx = refIndex++;
        return refs[idx] ??= { current: initial };
      },
      useMemo: (fn) => fn(),
      useEffect(effect, deps) {
        const idx = effectIndex++;
        const prev = effects[idx];
        if (prev && deps?.every((v, i) => Object.is(v, prev.deps?.[i]))) return;
        pendingEffects.push(() => {
          prev?.cleanup?.();
          effects[idx] = { deps, cleanup: effect() };
        });
      },
    };
    return {
      react,
      renderWith(Component, props) {
        let tree;
        do {
          stateIndex = refIndex = effectIndex = 0;
          pendingEffects = [];
          renderAgain = false;
          const rendered = Component(props);
          tree = typeof rendered?.type === 'function' ? rendered.type(rendered.props) : rendered;
          for (const eff of pendingEffects) eff();
        } while (renderAgain);
        return tree;
      },
      unmount() {
        for (const eff of effects) eff?.cleanup?.();
      },
    };
  };

  const instA = mountInstance();
  const streams = [];
  const loaded = loadClientModule({
    eventSources: streams,
    react: instA.react,
    async fetchImpl(url, init) {
      if (url.includes('/session-candidates') || url.includes('/mentions')) {
        mentionsCalls += 1;
        return cardJson(200, {
          scopeEpoch: 15,
          viewVersion: 1,
          candidates: [{ expertId: 'exp-r3', displayName: '合规专家', scopeEpoch: 15, viewVersion: 1 }],
        });
      }
      if (url.endsWith('/selections') && init?.method === 'POST') {
        selectionCalls += 1;
        const body = JSON.parse(init.body);
        if (body.sessionId === 'sess-unmount') return unmountDeferred.promise;
        nextTokenIndex += 1;
        return cardJson(201, { selectionToken: `tok-r3-${nextTokenIndex}`, expertId: 'exp-r3', sessionId: body.sessionId });
      }
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected request: ${url}`);
    },
  });
  let registeredPicker = null;
  let dispose;
  t.after(() => {
    instA.unmount();
    dispose?.();
    loaded.restore();
  });
  loaded.exported.apply({
    slots: {
      inject(_n, fn) { return fn(); },
      register(meta, comp) {
        if (meta.id === 'forge-experts-picker') registeredPicker = comp;
        return () => {};
      },
    },
    inputTriggers: { registerSource: () => () => {} },
    effect(register) { dispose = register(); },
  }, { dispatchEnabled: true });
  assert.ok(registeredPicker, 'picker slot must be registered');

  // 2a. Before first SSE ready: opening menu performs 0 /mentions, local send still works.
  const ctrlA = { current: null };
  const preReadyTree = instA.renderWith(registeredPicker, { sessionId: 'sess-post-tok', controllerRef: ctrlA });
  const preReadyLocal = await ctrlA.current.prepareSubmit({ taskText: 'Local before ready' });
  assert.equal(preReadyLocal.ok, true);
  assert.equal(preReadyLocal.mode, 'local');
  cardElement(preReadyTree, 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  const preReadyMenu = instA.renderWith(registeredPicker, { sessionId: 'sess-post-tok', controllerRef: ctrlA });
  assert.equal(mentionsCalls, 0, 'before first ready, opening menu must issue zero /mentions');
  assert.ok(cardElement(preReadyMenu, 'fexp-picker-load-error'));

  // 2b. First ready arrives -> open menu reloads -> select -> issue token -> SSE drops & reconnects -> lock stays held & late confirmAccepted locks to LOCKED_BOUND!
  streams[0].emit({ type: 'ready', scopeEpoch: 15, hostInstanceId: 'host-15' });
  await new Promise(setImmediate);
  assert.equal(mentionsCalls, 1);
  cardElement(instA.renderWith(registeredPicker, { sessionId: 'sess-post-tok', controllerRef: ctrlA }), 'fexp-picker-option').props.onClick();
  instA.renderWith(registeredPicker, { sessionId: 'sess-post-tok', controllerRef: ctrlA });

  const issued = await ctrlA.current.prepareSubmit({ taskText: 'Post-token disconnect test' });
  assert.equal(issued.ok, true);
  assert.equal(selectionCalls, 1);
  assert.equal(instA.renderWith(registeredPicker, { sessionId: 'sess-post-tok', controllerRef: ctrlA }).props['data-picker-phase'], 'PREPARING_SUBMIT');

  // SSE disconnects & reconnects while awaiting native acceptance -> must NOT unlock or allow a 2nd POST!
  streams[0].fail();
  assert.equal(instA.renderWith(registeredPicker, { sessionId: 'sess-post-tok', controllerRef: ctrlA }).props['data-picker-phase'], 'PREPARING_SUBMIT');
  streams[0].emit({ type: 'ready', scopeEpoch: 15, hostInstanceId: 'host-15' });
  const dupAfterReconnect = await ctrlA.current.prepareSubmit({ taskText: 'Duplicate attempt' });
  assert.equal(dupAfterReconnect.inFlight, true, 'must block duplicate submit while issued token awaits outcome');
  assert.equal(selectionCalls, 1);

  // Late confirmAccepted still succeeds and transitions to LOCKED_BOUND.
  assert.equal(issued.confirmAccepted(), true);
  assert.equal(instA.renderWith(registeredPicker, { sessionId: 'sess-post-tok', controllerRef: ctrlA }).props['data-picker-phase'], 'LOCKED_BOUND');

  // 2c. Same sessionId receives async Host boundExpert update -> transitions to LOCKED_BOUND with 0 /selections.
  const asyncProps = { sessionId: 'sess-async-bind', controllerRef: ctrlA, bindingStatus: 'loading' };
  const loadingTree = instA.renderWith(registeredPicker, asyncProps);
  assert.equal(cardElement(loadingTree, 'fexp-picker-trigger').props.disabled, true);
  const boundTree = instA.renderWith(registeredPicker, {
    sessionId: 'sess-async-bind',
    controllerRef: ctrlA,
    bindingStatus: 'ready',
    boundExpert: { expertId: 'exp-host-bound', displayName: '审计专家', scopeEpoch: 15, viewVersion: 1 },
  });
  assert.equal(boundTree.props['data-picker-phase'], 'LOCKED_BOUND');
  assert.equal(boundTree.props['data-expert-id'], 'exp-host-bound');
  const boundSubmit = await ctrlA.current.prepareSubmit({ taskText: 'Follow-up on reopened bound session' });
  assert.equal(boundSubmit.ok, true);
  assert.equal(boundSubmit.mode, 'bound');
  assert.equal(selectionCalls, 1, 'async boundExpert must prevent extra POST /selections');

  // 2d. Actual unmount while /selections is in-flight revokes late token delivery & cannot pollute remounted session.
  const ctrlUnmount = { current: null };
  cardElement(instA.renderWith(registeredPicker, { sessionId: 'sess-unmount', controllerRef: ctrlUnmount }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(instA.renderWith(registeredPicker, { sessionId: 'sess-unmount', controllerRef: ctrlUnmount }), 'fexp-picker-option').props.onClick();
  instA.renderWith(registeredPicker, { sessionId: 'sess-unmount', controllerRef: ctrlUnmount });
  const pendingUnmountReq = ctrlUnmount.current.prepareSubmit({ taskText: 'Unmounted draft' });
  assert.equal(selectionCalls, 2);

  // Unmount old instance BEFORE /selections resolves.
  instA.unmount();
  unmountDeferred.resolve(cardJson(201, { selectionToken: 'tok-unmounted', expertId: 'exp-r3', sessionId: 'sess-unmount' }));
  const unmountedRes = await pendingUnmountReq;
  assert.equal(unmountedRes.ok, false);
  assert.equal(unmountedRes.code, 'EXPERT_SELECTION_INVALID');

  // Remount a fresh instance for the same sessionId -> starts clean in IDLE_LOCAL.
  const instB = mountInstance();
  t.after(() => instB.unmount());
  const remountedTree = instB.renderWith(registeredPicker, { sessionId: 'sess-unmount' });
  assert.equal(remountedTree.props['data-picker-phase'], 'IDLE_LOCAL');
});

test('PR #543 round-4 review fixes: pending submission survives A->B->A, post-token invalidation stays stale on default confirmRejected, direct host switch ready invalidates old selection/in-flight, bindingStatus loading blocks local send, and menu renders responsibility description', async (t) => {
  const hostSwitchDeferred = Promise.withResolvers();
  let selectionCalls = 0;

  const state = [];
  const refs = [];
  const effects = [];
  let stateIndex;
  let refIndex;
  let effectIndex;
  let pendingEffects;
  let renderAgain;
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const idx = stateIndex++;
      if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
      return [state[idx], (update) => {
        const next = typeof update === 'function' ? update(state[idx]) : update;
        if (!Object.is(state[idx], next)) {
          state[idx] = next;
          renderAgain = true;
        }
      }];
    },
    useRef(initial) {
      const idx = refIndex++;
      return refs[idx] ??= { current: initial };
    },
    useMemo: (fn) => fn(),
    useEffect(effect, deps) {
      const idx = effectIndex++;
      const prev = effects[idx];
      if (prev && deps?.every((v, i) => Object.is(v, prev.deps?.[i]))) return;
      pendingEffects.push(() => {
        prev?.cleanup?.();
        effects[idx] = { deps, cleanup: effect() };
      });
    },
  };

  const streams = [];
  const { exported, restore } = loadClientModule({
    eventSources: streams,
    react,
    async fetchImpl(url, init) {
      if (url.includes('/session-candidates') || url.includes('/mentions')) {
        return cardJson(200, {
          scopeEpoch: 20,
          viewVersion: 1,
          candidates: [
            { expertId: 'exp-r4', displayName: '税务专家', responsibility: '跨境税务筹划与申报复核', scopeEpoch: 20, viewVersion: 1 },
          ],
        });
      }
      if (url.endsWith('/selections') && init?.method === 'POST') {
        selectionCalls += 1;
        const body = JSON.parse(init.body);
        if (body.sessionId === 'sess-host-switch') return hostSwitchDeferred.promise;
        return cardJson(201, { selectionToken: `tok-r4-${selectionCalls}`, expertId: 'exp-r4', sessionId: body.sessionId });
      }
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected request: ${url}`);
    },
  });

  let registeredPicker = null;
  let dispose;
  t.after(() => {
    for (const eff of effects) eff?.cleanup?.();
    dispose?.();
    restore();
  });
  exported.apply({
    slots: {
      inject(_n, fn) { return fn(); },
      register(meta, comp) {
        if (meta.id === 'forge-experts-picker') registeredPicker = comp;
        return () => {};
      },
    },
    inputTriggers: { registerSource: () => () => {} },
    effect(register) { dispose = register(); },
  }, { dispatchEnabled: true });

  const ctrl = { current: null };
  const renderPicker = (props) => {
    let tree;
    do {
      stateIndex = refIndex = effectIndex = 0;
      pendingEffects = [];
      renderAgain = false;
      const el = registeredPicker({ controllerRef: ctrl, ...props });
      tree = typeof el?.type === 'function' ? el.type(el.props) : el;
      for (const eff of pendingEffects) eff();
    } while (renderAgain);
    return tree;
  };

  streams[0].emit({ type: 'ready', scopeEpoch: 20, hostInstanceId: 'host-A' });

  // 1. bindingStatus: 'loading' must NOT return mode: 'local'; once resolved, bound -> 'bound', unbound -> 'local'.
  renderPicker({ sessionId: 'sess-bind-load', bindingStatus: 'loading' });
  const whileLoading = await ctrl.current.prepareSubmit({ taskText: 'Draft while binding loads' });
  assert.equal(whileLoading.ok, false);
  assert.equal(whileLoading.mode, 'binding_pending');
  assert.equal(whileLoading.preserveDraft, true);
  assert.equal(selectionCalls, 0);

  renderPicker({
    sessionId: 'sess-bind-load',
    bindingStatus: 'ready',
    boundExpert: { expertId: 'exp-r4', displayName: '税务专家', scopeEpoch: 20, viewVersion: 1 },
  });
  const afterBound = await ctrl.current.prepareSubmit({ taskText: 'Draft after bound readback' });
  assert.equal(afterBound.ok, true);
  assert.equal(afterBound.mode, 'bound');

  renderPicker({ sessionId: 'sess-confirmed-unbound', bindingStatus: 'ready' });
  const confirmedLocal = await ctrl.current.prepareSubmit({ taskText: 'New unbound local message' });
  assert.equal(confirmedLocal.ok, true);
  assert.equal(confirmedLocal.mode, 'local');

  // 2. Menu renders option.description for non-disambiguated candidates (P2).
  cardElement(renderPicker({ sessionId: 'sess-pend-A' }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  const menuTree = renderPicker({ sessionId: 'sess-pend-A' });
  const descNode = cardElement(menuTree, 'fexp-picker-option-desc');
  assert.ok(descNode, 'menu option must render responsibility description');
  assert.equal(descNode.children[0], '跨境税务筹划与申报复核');

  // 3. Pending submission survives A -> B -> A session switch without falling back to local or issuing a 2nd POST.
  cardElement(menuTree, 'fexp-picker-option').props.onClick();
  renderPicker({ sessionId: 'sess-pend-A' });
  const issuedA = await ctrl.current.prepareSubmit({ taskText: 'Pending A draft' });
  assert.equal(issuedA.ok, true);
  assert.equal(selectionCalls, 1);

  renderPicker({ sessionId: 'sess-pend-B' });
  const returnedA = renderPicker({ sessionId: 'sess-pend-A' });
  assert.equal(returnedA.props['data-picker-phase'], 'PREPARING_SUBMIT', 'switching A->B->A must restore pending submission');
  const dupAfterReturn = await ctrl.current.prepareSubmit({ taskText: 'Retry A while pending' });
  assert.equal(dupAfterReturn.ok, false);
  assert.equal(dupAfterReturn.inFlight, true);
  assert.equal(selectionCalls, 1);
  assert.equal(issuedA.confirmAccepted(), true);
  assert.equal(renderPicker({ sessionId: 'sess-pend-A' }).props['data-picker-phase'], 'LOCKED_BOUND');

  // 4. Token issued -> preference-updated -> native default confirmRejected() moves to SELECTION_STALE (never restores stale selection).
  cardElement(renderPicker({ sessionId: 'sess-stale-rej' }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(renderPicker({ sessionId: 'sess-stale-rej' }), 'fexp-picker-option').props.onClick();
  renderPicker({ sessionId: 'sess-stale-rej' });
  const issuedRej = await ctrl.current.prepareSubmit({ taskText: 'Stale reject draft' });
  assert.equal(issuedRej.ok, true);
  assert.equal(selectionCalls, 2);

  streams[0].emit({ type: 'preference-updated', scopeEpoch: 20, viewVersion: 2 });
  assert.equal(renderPicker({ sessionId: 'sess-stale-rej' }).props['data-picker-phase'], 'PREPARING_SUBMIT');
  assert.equal(issuedRej.confirmRejected(), true);
  assert.equal(renderPicker({ sessionId: 'sess-stale-rej' }).props['data-picker-phase'], 'SELECTION_STALE');
  const retryAfterStaleRej = await ctrl.current.prepareSubmit({ taskText: 'Keep stale draft' });
  assert.equal(retryAfterStaleRej.ok, false);
  assert.equal(retryAfterStaleRej.preserveDraft, true);
  assert.equal(selectionCalls, 2, 'must not POST /selections again after post-token invalidation + reject');

  // 5. Direct Host/scope switch via ready (without prior SSE fail) invalidates old selection & in-flight pre-token request.
  cardElement(renderPicker({ sessionId: 'sess-host-switch' }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(renderPicker({ sessionId: 'sess-host-switch' }), 'fexp-picker-option').props.onClick();
  renderPicker({ sessionId: 'sess-host-switch' });
  const pendingHostSwitch = ctrl.current.prepareSubmit({ taskText: 'Old host draft' });
  assert.equal(selectionCalls, 3);

  // Direct ready from host-B without prior disconnect.
  streams[0].emit({ type: 'ready', scopeEpoch: 20, hostInstanceId: 'host-B' });
  assert.equal(renderPicker({ sessionId: 'sess-host-switch' }).props['data-picker-phase'], 'SELECTION_STALE');

  hostSwitchDeferred.resolve(cardJson(201, { selectionToken: 'tok-old-host', expertId: 'exp-r4', sessionId: 'sess-host-switch' }));
  const oldHostRes = await pendingHostSwitch;
  assert.equal(oldHostRes.ok, false);
  assert.equal(oldHostRes.code, 'EXPERT_SELECTION_INVALID');

  const submitAfterHostSwitch = await ctrl.current.prepareSubmit({ taskText: 'Draft after host switch' });
  assert.equal(submitAfterHostSwitch.ok, false);
  assert.equal(submitAfterHostSwitch.preserveDraft, true);
  assert.equal(selectionCalls, 3, 'old selection must not trigger a new POST after direct host switch');
});

test('PR #543 round-5 review fixes: remounted picker unlocks on late reject/accept, old-scope confirmAccepted cannot pollute new scope, cross-scope reconnect refreshes open menu, and pending capacity fails closed without evicting unsettled entries', async (t) => {
  let selectionCalls = 0;
  let mentionsCalls = 0;
  let activeScopeEpoch = 30;

  const createMountedPicker = (Component, baseReact) => {
    const state = [];
    const refs = [];
    const effects = [];
    let stateIndex;
    let refIndex;
    let effectIndex;
    let pendingEffects;
    let renderAgain;
    const hooks = {
      useState(initial) {
        const idx = stateIndex++;
        if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
        return [state[idx], (update) => {
          const next = typeof update === 'function' ? update(state[idx]) : update;
          if (!Object.is(state[idx], next)) {
            state[idx] = next;
            renderAgain = true;
          }
        }];
      },
      useRef(initial) {
        const idx = refIndex++;
        return refs[idx] ??= { current: initial };
      },
      useMemo: (fn) => fn(),
      useEffect(effect, deps) {
        const idx = effectIndex++;
        const prev = effects[idx];
        if (prev && deps?.every((v, i) => Object.is(v, prev.deps?.[i]))) return;
        pendingEffects.push(() => {
          prev?.cleanup?.();
          effects[idx] = { deps, cleanup: effect() };
        });
      },
    };
    return {
      render(props) {
        Object.assign(baseReact, hooks);
        let tree;
        do {
          stateIndex = refIndex = effectIndex = 0;
          pendingEffects = [];
          renderAgain = false;
          const el = Component(props);
          tree = typeof el?.type === 'function' ? el.type(el.props) : el;
          for (const eff of pendingEffects) eff();
        } while (renderAgain);
        return tree;
      },
      unmount() {
        for (const eff of effects) eff?.cleanup?.();
      },
    };
  };

  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useRef: (init) => ({ current: init }),
    useMemo: (fn) => fn(),
    useEffect: () => {},
  };

  const streams = [];
  const { exported, restore } = loadClientModule({
    eventSources: streams,
    react,
    async fetchImpl(url, init) {
      if (url.includes('/session-candidates') || url.includes('/mentions')) {
        mentionsCalls += 1;
        return cardJson(200, {
          scopeEpoch: activeScopeEpoch,
          viewVersion: 1,
          candidates: [
            { expertId: `exp-e${activeScopeEpoch}`, displayName: `专家E${activeScopeEpoch}`, scopeEpoch: activeScopeEpoch, viewVersion: 1 },
          ],
        });
      }
      if (url.endsWith('/selections') && init?.method === 'POST') {
        selectionCalls += 1;
        const body = JSON.parse(init.body);
        return cardJson(201, {
          selectionToken: `tok-r5-${selectionCalls}`,
          expertId: body.expertId,
          sessionId: body.sessionId,
        });
      }
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected request: ${url}`);
    },
  });

  let registeredPicker = null;
  let dispose;
  t.after(() => {
    dispose?.();
    restore();
  });
  exported.apply({
    slots: {
      inject(_n, fn) { return fn(); },
      register(meta, comp) {
        if (meta.id === 'forge-experts-picker') registeredPicker = comp;
        return () => {};
      },
    },
    inputTriggers: { registerSource: () => () => {} },
    effect(register) { dispose = register(); },
  }, { dispatchEnabled: true });

  streams[0].emit({ type: 'ready', scopeEpoch: 30, hostInstanceId: 'host-30A' });

  // 1a. Unmount & remount before native REJECT -> remounted instance immediately unlocks & allows retry.
  const instRej1 = createMountedPicker(registeredPicker, react);
  const ctrlRej1 = { current: null };
  cardElement(instRej1.render({ sessionId: 'sess-rm-rej', controllerRef: ctrlRej1 }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(instRej1.render({ sessionId: 'sess-rm-rej', controllerRef: ctrlRej1 }), 'fexp-picker-option').props.onClick();
  instRej1.render({ sessionId: 'sess-rm-rej', controllerRef: ctrlRej1 });
  const issuedRej = await ctrlRej1.current.prepareSubmit({ taskText: 'Remount reject draft' });
  assert.equal(issuedRej.ok, true);
  instRej1.unmount();

  const instRej2 = createMountedPicker(registeredPicker, react);
  t.after(() => instRej2.unmount());
  const ctrlRej2 = { current: null };
  assert.equal(instRej2.render({ sessionId: 'sess-rm-rej', controllerRef: ctrlRej2 }).props['data-picker-phase'], 'PREPARING_SUBMIT');
  assert.equal(issuedRej.confirmRejected({ stale: false }), true);
  assert.equal(instRej2.render({ sessionId: 'sess-rm-rej', controllerRef: ctrlRej2 }).props['data-picker-phase'], 'SELECTED_EXPERT');
  const retryAfterRemount = await ctrlRej2.current.prepareSubmit({ taskText: 'Retry after remount unlock' });
  assert.equal(retryAfterRemount.ok, true);
  assert.equal(retryAfterRemount.confirmAccepted(), true);
  assert.equal(instRej2.render({ sessionId: 'sess-rm-rej', controllerRef: ctrlRej2 }).props['data-picker-phase'], 'LOCKED_BOUND');

  // 1b. Unmount & remount before native ACCEPT -> remounted instance transitions to LOCKED_BOUND.
  const instAcc1 = createMountedPicker(registeredPicker, react);
  const ctrlAcc1 = { current: null };
  cardElement(instAcc1.render({ sessionId: 'sess-rm-acc', controllerRef: ctrlAcc1 }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(instAcc1.render({ sessionId: 'sess-rm-acc', controllerRef: ctrlAcc1 }), 'fexp-picker-option').props.onClick();
  instAcc1.render({ sessionId: 'sess-rm-acc', controllerRef: ctrlAcc1 });
  const issuedAcc = await ctrlAcc1.current.prepareSubmit({ taskText: 'Remount accept draft' });
  assert.equal(issuedAcc.ok, true);
  instAcc1.unmount();

  const instAcc2 = createMountedPicker(registeredPicker, react);
  t.after(() => instAcc2.unmount());
  const ctrlAcc2 = { current: null };
  assert.equal(instAcc2.render({ sessionId: 'sess-rm-acc', controllerRef: ctrlAcc2 }).props['data-picker-phase'], 'PREPARING_SUBMIT');
  assert.equal(issuedAcc.confirmAccepted(), true);
  assert.equal(instAcc2.render({ sessionId: 'sess-rm-acc', controllerRef: ctrlAcc2 }).props['data-picker-phase'], 'LOCKED_BOUND');

  // 2. Direct Host switch while token is pending -> picker leaves PREPARING_SUBMIT & late old-scope confirmAccepted is rejected without polluting new scope.
  const instScope = createMountedPicker(registeredPicker, react);
  t.after(() => instScope.unmount());
  const ctrlScope = { current: null };
  cardElement(instScope.render({ sessionId: 'sess-old-scope', controllerRef: ctrlScope }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(instScope.render({ sessionId: 'sess-old-scope', controllerRef: ctrlScope }), 'fexp-picker-option').props.onClick();
  instScope.render({ sessionId: 'sess-old-scope', controllerRef: ctrlScope });
  const oldScopeIssued = await ctrlScope.current.prepareSubmit({ taskText: 'Old scope pending' });
  assert.equal(oldScopeIssued.ok, true);

  activeScopeEpoch = 31;
  streams[0].emit({ type: 'ready', scopeEpoch: 31, hostInstanceId: 'host-31B' });
  assert.equal(instScope.render({ sessionId: 'sess-old-scope', controllerRef: ctrlScope }).props['data-picker-phase'], 'SELECTION_STALE');
  assert.equal(oldScopeIssued.confirmAccepted(), false, 'late old-scope confirmAccepted must be rejected');
  assert.equal(instScope.render({ sessionId: 'sess-old-scope', controllerRef: ctrlScope }).props['data-picker-phase'], 'SELECTION_STALE');
  // Switching away and back must NOT show stale bound session in the new scope.
  instScope.render({ sessionId: 'sess-other', controllerRef: ctrlScope });
  assert.equal(instScope.render({ sessionId: 'sess-old-scope', controllerRef: ctrlScope }).props['data-picker-phase'], 'IDLE_LOCAL');

  // 3. Open menu during SSE disconnect automatically reloads on cross-scope reconnect ready.
  const instMenu = createMountedPicker(registeredPicker, react);
  t.after(() => instMenu.unmount());
  cardElement(instMenu.render({ sessionId: 'sess-menu-xscope' }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  streams[0].fail();
  assert.ok(cardElement(instMenu.render({ sessionId: 'sess-menu-xscope' }), 'fexp-picker-load-error'));
  const mentionsBeforeCrossScope = mentionsCalls;
  activeScopeEpoch = 32;
  streams[0].emit({ type: 'ready', scopeEpoch: 32, hostInstanceId: 'host-32C' });
  await new Promise(setImmediate);
  const refreshedCrossScope = instMenu.render({ sessionId: 'sess-menu-xscope' });
  assert.equal(mentionsCalls, mentionsBeforeCrossScope + 1, 'cross-scope reconnect must reload open menu');
  assert.equal(cardElement(refreshedCrossScope, 'fexp-picker-load-error'), null);
  assert.equal(cardElement(refreshedCrossScope, 'fexp-picker-option')?.props['data-expert-id'], 'exp-e32');

  // 4. Pending submissions cap (64) fails closed on the 65th session without evicting unsettled entries.
  const instCap = createMountedPicker(registeredPicker, react);
  t.after(() => instCap.unmount());
  const ctrlCap = { current: null };
  let firstPending = null;
  for (let i = 0; i < 64; i += 1) {
    const sid = `sess-cap-${i}`;
    cardElement(instCap.render({ sessionId: sid, controllerRef: ctrlCap }), 'fexp-picker-trigger').props.onClick();
    await new Promise(setImmediate);
    cardElement(instCap.render({ sessionId: sid, controllerRef: ctrlCap }), 'fexp-picker-option').props.onClick();
    instCap.render({ sessionId: sid, controllerRef: ctrlCap });
    const res = await ctrlCap.current.prepareSubmit({ taskText: `Cap draft ${i}` });
    assert.equal(res.ok, true);
    if (i === 0) firstPending = res;
  }
  const callsAtCap = selectionCalls;
  cardElement(instCap.render({ sessionId: 'sess-cap-64', controllerRef: ctrlCap }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(instCap.render({ sessionId: 'sess-cap-64', controllerRef: ctrlCap }), 'fexp-picker-option').props.onClick();
  instCap.render({ sessionId: 'sess-cap-64', controllerRef: ctrlCap });
  const capped = await ctrlCap.current.prepareSubmit({ taskText: 'Cap overflow draft' });
  assert.equal(capped.ok, false);
  assert.equal(capped.code, 'EXPERT_RATE_LIMITED');
  assert.equal(capped.preserveDraft, true);
  assert.equal(selectionCalls, callsAtCap, 'capacity overflow must fail closed with zero extra POST');
  assert.equal(firstPending.confirmAccepted(), true, 'first unsettled submission must never be evicted');
});

test('PR #543 round-6 review fixes: scope-changed invalidates currently mounted LOCKED_BOUND picker, and reject while unmounted preserves SELECTED_EXPERT/SELECTION_STALE on remount', async (t) => {
  let selectionCalls = 0;
  let activeScopeEpoch = 40;

  const createMountedPicker = (Component, baseReact) => {
    const state = [];
    const refs = [];
    const effects = [];
    let stateIndex;
    let refIndex;
    let effectIndex;
    let pendingEffects;
    let renderAgain;
    const hooks = {
      useState(initial) {
        const idx = stateIndex++;
        if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
        return [state[idx], (update) => {
          const next = typeof update === 'function' ? update(state[idx]) : update;
          if (!Object.is(state[idx], next)) {
            state[idx] = next;
            renderAgain = true;
          }
        }];
      },
      useRef(initial) {
        const idx = refIndex++;
        return refs[idx] ??= { current: initial };
      },
      useMemo: (fn) => fn(),
      useEffect(effect, deps) {
        const idx = effectIndex++;
        const prev = effects[idx];
        if (prev && deps?.every((v, i) => Object.is(v, prev.deps?.[i]))) return;
        pendingEffects.push(() => {
          prev?.cleanup?.();
          effects[idx] = { deps, cleanup: effect() };
        });
      },
    };
    return {
      render(props) {
        Object.assign(baseReact, hooks);
        let tree;
        do {
          stateIndex = refIndex = effectIndex = 0;
          pendingEffects = [];
          renderAgain = false;
          const el = Component(props);
          tree = typeof el?.type === 'function' ? el.type(el.props) : el;
          for (const eff of pendingEffects) eff();
        } while (renderAgain);
        return tree;
      },
      unmount() {
        for (const eff of effects) eff?.cleanup?.();
      },
    };
  };

  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useRef: (init) => ({ current: init }),
    useMemo: (fn) => fn(),
    useEffect: () => {},
  };

  const streams = [];
  const { exported, restore } = loadClientModule({
    eventSources: streams,
    react,
    async fetchImpl(url, init) {
      if (url.includes('/session-candidates') || url.includes('/mentions')) {
        return cardJson(200, {
          scopeEpoch: activeScopeEpoch,
          viewVersion: 1,
          candidates: [
            { expertId: `exp-r6-e${activeScopeEpoch}`, displayName: `R6专家E${activeScopeEpoch}`, scopeEpoch: activeScopeEpoch, viewVersion: 1 },
          ],
        });
      }
      if (url.endsWith('/selections') && init?.method === 'POST') {
        selectionCalls += 1;
        const body = JSON.parse(init.body);
        return cardJson(201, {
          selectionToken: `tok-r6-${selectionCalls}`,
          expertId: body.expertId,
          sessionId: body.sessionId,
        });
      }
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected request: ${url}`);
    },
  });

  let registeredPicker = null;
  let dispose;
  t.after(() => {
    dispose?.();
    restore();
  });
  exported.apply({
    slots: {
      inject(_n, fn) { return fn(); },
      register(meta, comp) {
        if (meta.id === 'forge-experts-picker') registeredPicker = comp;
        return () => {};
      },
    },
    inputTriggers: { registerSource: () => () => {} },
    effect(register) { dispose = register(); },
  }, { dispatchEnabled: true });

  streams[0].emit({ type: 'ready', scopeEpoch: 40, hostInstanceId: 'host-40A' });

  // 1. Currently mounted LOCKED_BOUND picker must NOT keep reusing old binding after scope-changed.
  const instBound = createMountedPicker(registeredPicker, react);
  t.after(() => instBound.unmount());
  const ctrlBound = { current: null };
  cardElement(instBound.render({ sessionId: 'sess-r6-bound', controllerRef: ctrlBound }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(instBound.render({ sessionId: 'sess-r6-bound', controllerRef: ctrlBound }), 'fexp-picker-option').props.onClick();
  instBound.render({ sessionId: 'sess-r6-bound', controllerRef: ctrlBound });
  const boundIssued = await ctrlBound.current.prepareSubmit({ taskText: 'Bind in old scope' });
  assert.equal(boundIssued.ok, true);
  assert.equal(boundIssued.confirmAccepted(), true);
  assert.equal(instBound.render({ sessionId: 'sess-r6-bound', controllerRef: ctrlBound }).props['data-picker-phase'], 'LOCKED_BOUND');

  // Switch Host/scope while the LOCKED_BOUND picker remains mounted on the same sessionId.
  activeScopeEpoch = 41;
  streams[0].emit({ type: 'ready', scopeEpoch: 41, hostInstanceId: 'host-41B' });
  const afterScopeTree = instBound.render({ sessionId: 'sess-r6-bound', controllerRef: ctrlBound });
  assert.equal(afterScopeTree.props['data-picker-phase'], 'SELECTION_STALE', 'mounted LOCKED_BOUND must leave old binding fail-closed on scope-changed');
  assert.equal(cardElement(afterScopeTree, 'fexp-picker-trigger').props.disabled, false);
  const blockedBoundSubmit = await ctrlBound.current.prepareSubmit({ taskText: 'Must not reuse old bound expert' });
  assert.equal(blockedBoundSubmit.ok, false);
  assert.equal(blockedBoundSubmit.preserveDraft, true);
  assert.equal(selectionCalls, 1);

  // 2a. Native reject while unmounted (non-stale) preserves SELECTED_EXPERT on remount (never silently IDLE_LOCAL).
  const instUnm1 = createMountedPicker(registeredPicker, react);
  const ctrlUnm1 = { current: null };
  cardElement(instUnm1.render({ sessionId: 'sess-r6-unm-ok', controllerRef: ctrlUnm1 }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(instUnm1.render({ sessionId: 'sess-r6-unm-ok', controllerRef: ctrlUnm1 }), 'fexp-picker-option').props.onClick();
  instUnm1.render({ sessionId: 'sess-r6-unm-ok', controllerRef: ctrlUnm1 });
  const issuedUnmOk = await ctrlUnm1.current.prepareSubmit({ taskText: 'Unmounted reject non-stale' });
  assert.equal(issuedUnmOk.ok, true);
  instUnm1.unmount();

  // Reject arrives WHILE unmounted.
  assert.equal(issuedUnmOk.confirmRejected({ stale: false }), true);

  // Remounting restores SELECTED_EXPERT (not IDLE_LOCAL) and retrying submits to expert.
  const instUnm2 = createMountedPicker(registeredPicker, react);
  t.after(() => instUnm2.unmount());
  const ctrlUnm2 = { current: null };
  const remountOkTree = instUnm2.render({ sessionId: 'sess-r6-unm-ok', controllerRef: ctrlUnm2 });
  assert.equal(remountOkTree.props['data-picker-phase'], 'SELECTED_EXPERT');
  assert.equal(remountOkTree.props['data-expert-id'], 'exp-r6-e41');
  const retryUnmOk = await ctrlUnm2.current.prepareSubmit({ taskText: 'Retry after unmounted reject' });
  assert.equal(retryUnmOk.ok, true);
  assert.equal(retryUnmOk.mode, 'expert');
  assert.equal(retryUnmOk.confirmAccepted(), true);

  // 2b. Native reject while unmounted (stale / invalidated) preserves SELECTION_STALE fail-closed on remount.
  const instStale1 = createMountedPicker(registeredPicker, react);
  const ctrlStale1 = { current: null };
  cardElement(instStale1.render({ sessionId: 'sess-r6-unm-stale', controllerRef: ctrlStale1 }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(instStale1.render({ sessionId: 'sess-r6-unm-stale', controllerRef: ctrlStale1 }), 'fexp-picker-option').props.onClick();
  instStale1.render({ sessionId: 'sess-r6-unm-stale', controllerRef: ctrlStale1 });
  const issuedUnmStale = await ctrlStale1.current.prepareSubmit({ taskText: 'Unmounted reject stale' });
  assert.equal(issuedUnmStale.ok, true);
  instStale1.unmount();

  assert.equal(issuedUnmStale.confirmRejected({ stale: true }), true);
  const instStale2 = createMountedPicker(registeredPicker, react);
  t.after(() => instStale2.unmount());
  const ctrlStale2 = { current: null };
  const remountStaleTree = instStale2.render({ sessionId: 'sess-r6-unm-stale', controllerRef: ctrlStale2 });
  assert.equal(remountStaleTree.props['data-picker-phase'], 'SELECTION_STALE');
  const blockedStaleRemount = await ctrlStale2.current.prepareSubmit({ taskText: 'Keep stale draft' });
  assert.equal(blockedStaleRemount.ok, false);
  assert.equal(blockedStaleRemount.preserveDraft, true);
});

test('PR #543 round-7 review fixes: mounted reject survives A->B->A session switch, and authoritative Host unbound (bindingStatus ready + boundExpert null) clears cached LOCKED_BOUND on mounted & remounted instances', async (t) => {
  let selectionCalls = 0;

  const createMountedPicker = (Component, baseReact) => {
    const state = [];
    const refs = [];
    const effects = [];
    let stateIndex;
    let refIndex;
    let effectIndex;
    let pendingEffects;
    let renderAgain;
    const hooks = {
      useState(initial) {
        const idx = stateIndex++;
        if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
        return [state[idx], (update) => {
          const next = typeof update === 'function' ? update(state[idx]) : update;
          if (!Object.is(state[idx], next)) {
            state[idx] = next;
            renderAgain = true;
          }
        }];
      },
      useRef(initial) {
        const idx = refIndex++;
        return refs[idx] ??= { current: initial };
      },
      useMemo: (fn) => fn(),
      useEffect(effect, deps) {
        const idx = effectIndex++;
        const prev = effects[idx];
        if (prev && deps?.every((v, i) => Object.is(v, prev.deps?.[i]))) return;
        pendingEffects.push(() => {
          prev?.cleanup?.();
          effects[idx] = { deps, cleanup: effect() };
        });
      },
    };
    return {
      render(props) {
        Object.assign(baseReact, hooks);
        let tree;
        do {
          stateIndex = refIndex = effectIndex = 0;
          pendingEffects = [];
          renderAgain = false;
          const el = Component(props);
          tree = typeof el?.type === 'function' ? el.type(el.props) : el;
          for (const eff of pendingEffects) eff();
        } while (renderAgain);
        return tree;
      },
      unmount() {
        for (const eff of effects) eff?.cleanup?.();
      },
    };
  };

  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useRef: (init) => ({ current: init }),
    useMemo: (fn) => fn(),
    useEffect: () => {},
  };

  const streams = [];
  const { exported, restore } = loadClientModule({
    eventSources: streams,
    react,
    async fetchImpl(url, init) {
      if (url.includes('/session-candidates') || url.includes('/mentions')) {
        return cardJson(200, {
          scopeEpoch: 50,
          viewVersion: 1,
          candidates: [
            { expertId: 'exp-r7', displayName: 'R7专家', scopeEpoch: 50, viewVersion: 1 },
          ],
        });
      }
      if (url.endsWith('/selections') && init?.method === 'POST') {
        selectionCalls += 1;
        const body = JSON.parse(init.body);
        return cardJson(201, {
          selectionToken: `tok-r7-${selectionCalls}`,
          expertId: body.expertId,
          sessionId: body.sessionId,
        });
      }
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected request: ${url}`);
    },
  });

  let registeredPicker = null;
  let dispose;
  t.after(() => {
    dispose?.();
    restore();
  });
  exported.apply({
    slots: {
      inject(_n, fn) { return fn(); },
      register(meta, comp) {
        if (meta.id === 'forge-experts-picker') registeredPicker = comp;
        return () => {};
      },
    },
    inputTriggers: { registerSource: () => () => {} },
    effect(register) { dispose = register(); },
  }, { dispatchEnabled: true });

  streams[0].emit({ type: 'ready', scopeEpoch: 50, hostInstanceId: 'host-50' });

  // 1a. Mounted native reject (non-stale) -> switch A -> B -> A -> preserves SELECTED_EXPERT and retries expert (never local).
  const instSwitch = createMountedPicker(registeredPicker, react);
  t.after(() => instSwitch.unmount());
  const ctrlSwitch = { current: null };
  cardElement(instSwitch.render({ sessionId: 'sess-r7-A', controllerRef: ctrlSwitch }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(instSwitch.render({ sessionId: 'sess-r7-A', controllerRef: ctrlSwitch }), 'fexp-picker-option').props.onClick();
  instSwitch.render({ sessionId: 'sess-r7-A', controllerRef: ctrlSwitch });
  const issuedA = await ctrlSwitch.current.prepareSubmit({ taskText: 'Mounted reject A' });
  assert.equal(issuedA.ok, true);
  assert.equal(issuedA.confirmRejected({ stale: false }), true);
  assert.equal(instSwitch.render({ sessionId: 'sess-r7-A', controllerRef: ctrlSwitch }).props['data-picker-phase'], 'SELECTED_EXPERT');

  // Switch away to B and back to A -> must stay SELECTED_EXPERT, NOT reset to IDLE_LOCAL.
  assert.equal(instSwitch.render({ sessionId: 'sess-r7-B', controllerRef: ctrlSwitch }).props['data-picker-phase'], 'IDLE_LOCAL');
  const returnedA = instSwitch.render({ sessionId: 'sess-r7-A', controllerRef: ctrlSwitch });
  assert.equal(returnedA.props['data-picker-phase'], 'SELECTED_EXPERT');
  assert.equal(returnedA.props['data-expert-id'], 'exp-r7');
  const retryA = await ctrlSwitch.current.prepareSubmit({ taskText: 'Retry A after switch' });
  assert.equal(retryA.ok, true);
  assert.equal(retryA.mode, 'expert');
  assert.equal(retryA.confirmAccepted(), true);

  // 1b. Mounted native reject (stale) -> switch C -> B -> C -> stays SELECTION_STALE and blocks local fallback.
  cardElement(instSwitch.render({ sessionId: 'sess-r7-C', controllerRef: ctrlSwitch }), 'fexp-picker-trigger').props.onClick();
  await new Promise(setImmediate);
  cardElement(instSwitch.render({ sessionId: 'sess-r7-C', controllerRef: ctrlSwitch }), 'fexp-picker-option').props.onClick();
  instSwitch.render({ sessionId: 'sess-r7-C', controllerRef: ctrlSwitch });
  const issuedC = await ctrlSwitch.current.prepareSubmit({ taskText: 'Mounted stale reject C' });
  assert.equal(issuedC.ok, true);
  assert.equal(issuedC.confirmRejected({ stale: true }), true);
  instSwitch.render({ sessionId: 'sess-r7-B', controllerRef: ctrlSwitch });
  const returnedC = instSwitch.render({ sessionId: 'sess-r7-C', controllerRef: ctrlSwitch });
  assert.equal(returnedC.props['data-picker-phase'], 'SELECTION_STALE');
  const blockedC = await ctrlSwitch.current.prepareSubmit({ taskText: 'Must block stale C' });
  assert.equal(blockedC.ok, false);
  assert.equal(blockedC.preserveDraft, true);

  // 2. Host confirms session is unbound (bindingStatus: 'ready', boundExpert: null) -> clears cache & LOCKED_BOUND on both mounted and remounted instances.
  const instBind = createMountedPicker(registeredPicker, react);
  t.after(() => instBind.unmount());
  const ctrlBind = { current: null };
  const boundTree = instBind.render({
    sessionId: 'sess-r7-unbound',
    controllerRef: ctrlBind,
    bindingStatus: 'ready',
    boundExpert: { expertId: 'exp-r7', displayName: 'R7专家', scopeEpoch: 50, viewVersion: 1 },
  });
  assert.equal(boundTree.props['data-picker-phase'], 'LOCKED_BOUND');
  assert.equal(boundTree.props['data-expert-id'], 'exp-r7');

  // While Host re-reads binding (loading + null), do NOT leak cached bound expert on remount.
  const instLoading = createMountedPicker(registeredPicker, react);
  t.after(() => instLoading.unmount());
  const ctrlLoading = { current: null };
  const loadingTree = instLoading.render({
    sessionId: 'sess-r7-unbound',
    controllerRef: ctrlLoading,
    bindingStatus: 'loading',
    boundExpert: null,
  });
  assert.notEqual(loadingTree.props['data-picker-phase'], 'LOCKED_BOUND');
  const loadingRes = await ctrlLoading.current.prepareSubmit({ taskText: 'While re-reading binding' });
  assert.equal(loadingRes.ok, false);
  assert.equal(loadingRes.mode, 'binding_pending');

  // Host authoritatively confirms unbound: mounted instance leaves LOCKED_BOUND -> IDLE_LOCAL and clears cache.
  const unboundTree = instBind.render({
    sessionId: 'sess-r7-unbound',
    controllerRef: ctrlBind,
    bindingStatus: 'ready',
    boundExpert: null,
  });
  assert.equal(unboundTree.props['data-picker-phase'], 'IDLE_LOCAL');
  assert.equal(unboundTree.props['data-expert-id'], 'local');
  const localAfterUnbound = await ctrlBind.current.prepareSubmit({ taskText: 'Local after host unbound' });
  assert.equal(localAfterUnbound.ok, true);
  assert.equal(localAfterUnbound.mode, 'local');

  // Remounted instance (even without bindingStatus prop) must NOT resurrect old cached expert.
  const instRemount = createMountedPicker(registeredPicker, react);
  t.after(() => instRemount.unmount());
  const ctrlRemount = { current: null };
  const remountTree = instRemount.render({ sessionId: 'sess-r7-unbound', controllerRef: ctrlRemount });
  assert.equal(remountTree.props['data-picker-phase'], 'IDLE_LOCAL');
  assert.equal(remountTree.props['data-expert-id'], 'local');
  const remountSubmit = await ctrlRemount.current.prepareSubmit({ taskText: 'Local on remount' });
  assert.equal(remountSubmit.ok, true);
  assert.equal(remountSubmit.mode, 'local');
});

test('ExpertSessionPicker transitions LOCKED_BOUND -> LOCKED_REVOKED with fail-closed submit, read-only banner, and onStartNewSession escape hatch (V1.1.0 §3.2 / §3.5)', async (t) => {
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useRef: (init) => ({ current: init }),
    useMemo: (fn) => fn(),
    useEffect: () => {},
  };
  const eventSources = [];
  const { exported, restore } = loadClientModule({
    eventSources,
    react,
    async fetchImpl(url) {
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(`Unexpected fetch: ${url}`);
    },
  });
  let registeredPicker = null;
  let dispose = null;
  t.after(() => { dispose?.(); restore(); });
  exported.apply({
    slots: {
      inject(_n, fn) { return fn(); },
      register(meta, comp) {
        if (meta?.id === 'forge-experts-picker') registeredPicker = comp;
        return () => {};
      },
    },
    inputTriggers: { registerSource() { return () => {}; } },
    effect(fn) { dispose = fn(); },
  }, { dispatchEnabled: true });

  const createMountedPicker = (Component, baseReact) => {
    const state = [];
    const refs = [];
    const effects = [];
    let stateIndex;
    let refIndex;
    let effectIndex;
    let pendingEffects;
    let renderAgain;
    const hooks = {
      useState(initial) {
        const idx = stateIndex++;
        if (!(idx in state)) state[idx] = typeof initial === 'function' ? initial() : initial;
        return [state[idx], (update) => {
          const next = typeof update === 'function' ? update(state[idx]) : update;
          if (!Object.is(state[idx], next)) { state[idx] = next; renderAgain = true; }
        }];
      },
      useRef(initial) { const idx = refIndex++; return refs[idx] ??= { current: initial }; },
      useMemo: (fn) => fn(),
      useEffect(effect, deps) {
        const idx = effectIndex++;
        const prev = effects[idx];
        if (prev && deps?.every((v, i) => Object.is(v, prev.deps?.[i]))) return;
        pendingEffects.push(() => { prev?.cleanup?.(); effects[idx] = { deps, cleanup: effect() }; });
      },
    };
    return {
      render(props) {
        Object.assign(baseReact, hooks);
        let tree;
        do {
          stateIndex = refIndex = effectIndex = 0;
          pendingEffects = [];
          renderAgain = false;
          const el = Component(props);
          tree = typeof el?.type === 'function' ? el.type(el.props) : el;
          for (const eff of pendingEffects) eff();
        } while (renderAgain);
        return tree;
      },
      unmount() { for (const eff of effects) eff?.cleanup?.(); },
    };
  };
  const inst = createMountedPicker(registeredPicker, react);
  t.after(() => inst.unmount());
  const ctrl = { current: null };
  const newSessionCalls = [];
  const boundExpert = { expertId: 'exp-revoked-1', displayName: '税务合规专家', scopeEpoch: 3, viewVersion: 2 };

  const boundTree = inst.render({
    sessionId: 'sess-revoked-1',
    controllerRef: ctrl,
    bindingStatus: 'ready',
    boundExpert,
    onStartNewSession: (info) => newSessionCalls.push(info),
  });
  assert.equal(boundTree.props['data-picker-phase'], 'LOCKED_BOUND');

  // Trigger revocation (e.g. 403 / EXPERT_CALL_FORBIDDEN on follow-up).
  ctrl.current.revokeBound('该专家权限已被撤销或已下线，本会话仅可只读回看；请开启新会话继续。');
  const revokedTree = inst.render({
    sessionId: 'sess-revoked-1',
    controllerRef: ctrl,
    bindingStatus: 'ready',
    boundExpert,
    onStartNewSession: (info) => newSessionCalls.push(info),
  });
  assert.equal(revokedTree.props['data-picker-phase'], 'LOCKED_REVOKED');

  // Fail-closed: submit in LOCKED_REVOKED must be blocked and preserve draft without silent local fallback.
  const blocked = await ctrl.current.prepareSubmit({ taskText: 'Follow-up after revocation' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.mode, 'expert');
  assert.equal(blocked.code, 'EXPERT_CALL_FORBIDDEN');
  assert.equal(blocked.preserveDraft, true);
  assert.equal(blocked.draft.taskText, 'Follow-up after revocation');

  // Escape hatch button triggers onStartNewSession.
  const findNode = (node, pred) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = findNode(item, pred);
        if (found) return found;
      }
      return null;
    }
    if (pred(node)) return node;
    const children = [
      ...(Array.isArray(node.children) ? node.children : [node.children]),
      ...(Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]),
    ];
    for (const child of children) {
      const found = findNode(child, pred);
      if (found) return found;
    }
    return null;
  };
  const newSessionBtn = findNode(revokedTree, (n) => n.props?.['data-testid'] === 'fexp-picker-new-session');
  assert.ok(newSessionBtn, 'LOCKED_REVOKED must expose 开启新会话 escape hatch');
  newSessionBtn.props.onClick();
  assert.equal(newSessionCalls.length, 1);
});

test('openEventStream uses bounded exponential backoff on repeated EventSource CLOSED errors and resets on ready (V1.1.0 §6.1)', async (t) => {
  const scheduled = [];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (callback, delay) => {
    const timer = { callback, delay, cleared: false };
    scheduled.push(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => { timer.cleared = true; };
  try {
    const { eventSources, dispose } = mountDraftRecovery(t, (url) => {
      if (url.endsWith('/tasks/reconcile')) return cardJson(200, { reconciled: [], notFound: [] });
      assert.fail(url);
    });
    // Trigger 4 consecutive CLOSED failures -> delays should grow exponentially up to 60_000ms cap.
    for (let i = 0; i < 4; i += 1) {
      const current = eventSources[eventSources.length - 1];
      current.fail(current.constructor.CLOSED);
      scheduled[scheduled.length - 1].callback();
    }
    assert.deepEqual(scheduled.map((tm) => tm.delay), [5_000, 10_000, 20_000, 30_000]);

    // Next failure remains capped at 30_000ms.
    const latest = eventSources[eventSources.length - 1];
    latest.fail(latest.constructor.CLOSED);
    assert.equal(scheduled[scheduled.length - 1].delay, 30_000);
    scheduled[scheduled.length - 1].callback();

    // A ready frame resets the backoff counter back to 5_000ms.
    const recovered = eventSources[eventSources.length - 1];
    recovered.emit({ type: 'ready', scopeEpoch: 3, hostInstanceId: 'host-backoff' });
    recovered.fail(recovered.constructor.CLOSED);
    assert.equal(scheduled[scheduled.length - 1].delay, 5_000);
    dispose();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test('DraftBridge enforces Summon != Submit, protects non-empty drafts, handles copy fallback, and routes LOCKED_BOUND cross-expert summon to a new session (V1.1.0 §3.3.2 / §6.1 Phase 2)', async (t) => {
  const { exported, restore } = loadClientModule();
  t.after(() => restore());

  const setDraftCalls = [];
  let focusCalls = 0;
  let sendCalls = 0;
  const selectPanelCalls = [];
  const newSessionEvents = [];
  const confirmModals = [];
  const copyFallbacks = [];

  const bridge = exported.createDraftBridge({
    getLayout: () => ({ selectPanel: (id) => selectPanelCalls.push(id) }),
    getConversation: () => ({
      input: {
        for: () => ({
          setDraft: (txt) => setDraftCalls.push(txt),
          focus: () => { focusCalls += 1; },
          send: () => { sendCalls += 1; },
          submit: () => { sendCalls += 1; },
        }),
      },
    }),
    getSessions: () => ({ create: () => newSessionEvents.push('created') }),
    onStartNewSession: (payload) => newSessionEvents.push(payload),
    onOpenConfirmModal: (modal) => confirmModals.push(modal),
    onCopyFallback: (txt) => copyFallbacks.push(txt),
  });

  // 1. Summon in UNBOUND stores pending selection, focuses input, never overwrites draft, never auto-sends.
  const summonUnbound = await bridge.summonExpert({
    expert: { expertId: 'exp-fin', displayName: '财务专家' },
    currentSessionId: null,
    currentPickerPhase: exported.PICKER_STATES.UNBOUND,
  });
  assert.equal(summonUnbound.ok, true);
  assert.equal(summonUnbound.deferredToSession, true);
  assert.deepEqual(selectPanelCalls, [null]);
  assert.equal(setDraftCalls.length, 0);
  assert.equal(focusCalls, 1);
  assert.equal(sendCalls, 0);
  assert.equal(bridge.consumePendingSummon()?.expertId, 'exp-fin');
  assert.equal(bridge.consumePendingSummon(), null);

  // 2. Cross-expert summon from LOCKED_BOUND(A) -> starts new session without mutating session A.
  const crossSummon = await bridge.summonExpert({
    expert: { expertId: 'exp-legal', displayName: '法务专家' },
    currentSessionId: 'sess-bound-a',
    currentPickerPhase: exported.PICKER_STATES.LOCKED_BOUND,
    boundExpertId: 'exp-fin',
  });
  assert.equal(crossSummon.ok, true);
  assert.equal(crossSummon.routedToNewSession, true);
  assert.equal(newSessionEvents.length, 1);
  assert.equal(newSessionEvents[0].reason, 'cross_expert_summon');
  assert.equal(sendCalls, 0);

  // 3. applySamplePrompt with empty draft writes directly without auto-sending; non-empty draft requires confirm.
  const emptyRes = bridge.applySamplePrompt({ prompt: '生成季度财务摘要', currentDraft: '' });
  assert.equal(emptyRes.applied, true);
  assert.deepEqual(setDraftCalls, ['生成季度财务摘要']);
  assert.equal(sendCalls, 0);

  const nonEmptyRes = bridge.applySamplePrompt({ prompt: '新示例提示词', currentDraft: '已有草稿内容' });
  assert.equal(nonEmptyRes.applied, false);
  assert.equal(nonEmptyRes.needsConfirm, true);
  assert.equal(confirmModals.length, 1);
  assert.equal(setDraftCalls.length, 1, 'non-empty draft must not be overwritten before confirmation');
  nonEmptyRes.onAppend();
  assert.equal(setDraftCalls[1], '已有草稿内容\n新示例提示词');
  assert.equal(sendCalls, 0);

  // 4. When setDraft is unavailable, fallback exposes explicit copy text without touching clipboard.
  const fallbackBridge = exported.createDraftBridge({ onCopyFallback: (txt) => copyFallbacks.push(txt) });
  const fbRes = fallbackBridge.applySamplePrompt({ prompt: '手动复制示例', currentDraft: '' });
  assert.equal(fbRes.applied, false);
  assert.equal(fbRes.fallbackCopyText, '手动复制示例');
  assert.deepEqual(copyFallbacks, ['手动复制示例']);
});

test('sidebar.panellist + main registers forge-experts-directory, degrades gracefully to shell.overlay with Esc/focus return, and tolerates undefined layout/conversation (V1.1.0 §3.1 / §6.1 Phase 2)', (t) => {
  const effects = [];
  const docKeydownListeners = new Set();
  const originalDocument = globalThis.document;
  globalThis.document = {
    head: { appendChild() {} },
    body: {},
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '', setAttribute() {} }),
    addEventListener(type, fn) { if (type === 'keydown') docKeydownListeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'keydown') docKeydownListeners.delete(fn); },
  };
  const { exported, restore } = loadClientModule({
    react: {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
      useRef: (init) => ({ current: init }),
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
      useEffect: (fn) => { effects.push(fn); },
    },
  });
  t.after(() => {
    globalThis.document = originalDocument;
    restore();
  });

  // Case A: Modern host with layout.selectPanel registers sidebar.panellist + main.
  const modernSlots = [];
  const selectCalls = [];
  const modernDisposers = [];
  const modernCtx = {
    inject(services, cb) {
      if (services.includes('layout')) {
        const cleanup = cb({ layout: { selectPanel: (id) => selectCalls.push(id) } });
        return cleanup;
      }
      // Simulate optional conversation/sessions returning undefined.
      return cb(undefined);
    },
    slots: {
      inject(name, fn) {
        const reg = fn();
        return () => { reg?.(); };
      },
      register(meta, comp) {
        modernSlots.push({ meta, comp });
        return () => {};
      },
    },
    inputTriggers: { registerSource() { return () => {}; } },
    effect(fn) { modernDisposers.push(fn()); },
  };
  exported.apply(modernCtx, { dispatchEnabled: true });
  const mainSlot = modernSlots.find((s) => s.meta.name === 'main');
  const panellistSlot = modernSlots.find((s) => s.meta.name === 'sidebar.panellist');
  assert.ok(mainSlot && mainSlot.meta.panelId === 'forge-experts-directory');
  assert.ok(panellistSlot && panellistSlot.meta.id === 'forge-experts-directory');
  assert.equal(modernSlots.some((s) => s.meta.name === 'shell.overlay'), false);
  assert.equal(panellistSlot.meta.label(), '专家广场');
  assert.equal(panellistSlot.comp().props['aria-hidden'], 'true');
  assert.deepEqual(selectCalls, []);
  for (const d of modernDisposers) d();

  // Case B: Legacy host without layout.selectPanel degrades to sidebar.footer.action + shell.overlay with Esc & focus return.
  const legacySlots = [];
  const legacyDisposers = [];
  const legacyCtx = {
    inject(_services, cb) { return cb(undefined); },
    slots: {
      inject(_name, fn) {
        const reg = fn();
        return () => { reg?.(); };
      },
      register(meta, comp) {
        legacySlots.push({ meta, comp });
        return () => {};
      },
    },
    inputTriggers: { registerSource() { return () => {}; } },
    effect(fn) { legacyDisposers.push(fn()); },
  };
  exported.apply(legacyCtx);
  const footerSlot = legacySlots.find((s) => s.meta.name === 'sidebar.footer.action');
  const overlaySlot = legacySlots.find((s) => s.meta.name === 'shell.overlay');
  assert.ok(footerSlot && overlaySlot);
  let triggerFocused = false;
  footerSlot.comp().props.onClick({ currentTarget: { focus() { triggerFocused = true; } } });
  effects.length = 0;
  const overlayTree = overlaySlot.comp({ forceOpen: true });
  assert.equal(overlayTree.props['data-testid'], 'fexp-overlay-drawer');
  const overlayCleanups = effects.splice(0).map((fn) => fn()).filter((fn) => typeof fn === 'function');
  for (const fn of [...docKeydownListeners]) fn({ key: 'Escape', preventDefault() {} });
  assert.equal(triggerFocused, true, 'closing shell.overlay via Esc must restore focus to trigger button');
  for (const fn of overlayCleanups) fn();
  for (const d of legacyDisposers) d();
});

test('PR #883 review fixes: real apply() draft overwrite protection, async layout dedup/restore, document Esc close, and multi-page catalog pagination', async () => {
  const catalogUrls = [];
  const effects = [];
  const docListeners = new Map();
  const originalDocument = globalThis.document;
  globalThis.document = {
    head: { appendChild() {} },
    body: {},
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '', setAttribute() {} }),
    addEventListener(type, fn) { docListeners.set(type, fn); },
    removeEventListener(type, fn) { if (docListeners.get(type) === fn) docListeners.delete(type); },
  };

  let stateSlots = [];
  let stateIdx = 0;
  const mockReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    Component: class Component { constructor(p) { this.props = p; } },
    useState(init) {
      const idx = stateIdx++;
      if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? init() : init;
      const setState = (next) => {
        stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next;
      };
      return [stateSlots[idx], setState];
    },
    useRef(init) {
      const idx = stateIdx++;
      if (!(idx in stateSlots)) stateSlots[idx] = { current: init };
      return stateSlots[idx];
    },
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useEffect(fn) { effects.push(fn); },
  };

  const fetchImpl = async (url) => {
    catalogUrls.push(String(url));
    const parsed = new URL(String(url), 'http://localhost');
    const cursor = parsed.searchParams.get('cursor');
    if (cursor === 'cur-page-2') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          scopeEpoch: 1,
          viewVersion: 2,
          completeness: 'complete',
          domains: ['legal'],
          items: [{
            expertId: 'exp-2',
            displayName: '合规专家',
            domain: 'legal',
            access: { readable: true, callableInOrg: true, callableReason: 'granted' },
            availability: { acceptingTasks: 'accepting' },
            preference: { enabled: true, editToken: 'tok-2' },
          }],
          page: { nextCursor: null, hasMore: false },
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
        domains: ['finance'],
        items: [{
          expertId: 'exp-1',
          displayName: '财务专家',
          domain: 'finance',
          access: { readable: true, callableInOrg: true, callableReason: 'granted' },
          availability: { acceptingTasks: 'accepting' },
          preference: { enabled: true, editToken: 'tok-1' },
          samplePrompts: [{ id: 'sp-1', title: '月报汇总', prompt: '请汇总本月经营指标' }],
        }],
        page: { nextCursor: 'cur-page-2', hasMore: true },
      }),
    };
  };

  const { exported, restore } = loadClientModule({ fetchImpl, react: mockReact });
  try {
    // 1. Delayed async layout injection deduplicates fallback and restores fallback on layout teardown.
    const activeSlots = new Map();
    const disposers = [];
    let deferredLayoutCb = null;
    let draftValue = '我已经在输入框写了一半的需求';
    const setDraftCalls = [];

    const asyncCtx = {
      inject(services, cb) {
        if (services.includes('layout')) {
          deferredLayoutCb = cb;
          return () => {};
        }
        if (services.includes('conversation')) {
          return cb({
            conversation: {
              input: {
                for: () => ({
                  getDraft: () => draftValue,
                  setDraft: (v) => { setDraftCalls.push(v); draftValue = v; },
                  focus: () => {},
                }),
              },
            },
            sessions: { create() {} },
          });
        }
        return () => {};
      },
      slots: {
        inject(_name, fn) { return fn(); },
        register(meta, comp) {
          const key = `${meta.name}:${meta.id ?? meta.panelId ?? ''}`;
          activeSlots.set(key, { meta, comp });
          return () => { activeSlots.delete(key); };
        },
      },
      inputTriggers: { registerSource() { return () => {}; } },
      effect(fn) { disposers.push(fn()); },
    };

    exported.apply(asyncCtx);
    assert.equal(activeSlots.has('sidebar.footer.action:forge-experts-directory-fallback'), true, 'fallback mounts before delayed layout arrives');
    assert.equal(activeSlots.has('shell.overlay:forge-experts-directory-overlay'), true);
    assert.equal(activeSlots.has('main:forge-experts-directory'), false);

    const unwrap = (el) => {
      if (el && Array.isArray(el.children) && el.children[0] && typeof el.children[0].type === 'function') {
        return el.children[0].type(el.children[0].props);
      }
      return el;
    };

    // 2. Document-level Escape closes shell.overlay even when focus stayed on trigger button.
    let triggerFocused = false;
    unwrap(activeSlots.get('sidebar.footer.action:forge-experts-directory-fallback').comp()).props.onClick({
      currentTarget: { focus() { triggerFocused = true; } },
    });
    stateSlots = [];
    stateIdx = 0;
    effects.length = 0;
    const overlayTree = unwrap(activeSlots.get('shell.overlay:forge-experts-directory-overlay').comp({ forceOpen: true }));
    assert.equal(overlayTree.props['data-testid'], 'fexp-overlay-drawer');
    const cleanups = effects.map((fn) => fn()).filter((fn) => typeof fn === 'function');
    assert.equal(typeof docListeners.get('keydown'), 'function', 'overlay must attach document keydown listener');
    docListeners.get('keydown')({ key: 'Escape', preventDefault() {} });
    assert.equal(triggerFocused, true, 'document Escape must close overlay and restore focus to trigger');
    for (const c of cleanups) c();
    assert.equal(docListeners.has('keydown'), false, 'overlay cleanup must remove document keydown listener');

    // 3. When delayed layout becomes ready, fallback is unmounted (zero duplicate directory buttons) and main mounts.
    const disposeLayoutScope = deferredLayoutCb({ layout: { selectPanel() {} } });
    assert.equal(activeSlots.has('sidebar.footer.action:forge-experts-directory-fallback'), false, 'delayed layout must unmount fallback footer');
    assert.equal(activeSlots.has('shell.overlay:forge-experts-directory-overlay'), false, 'delayed layout must unmount fallback overlay');
    assert.equal(activeSlots.has('sidebar.panellist:forge-experts-directory'), true);
    assert.equal(activeSlots.has('main:forge-experts-directory'), true);

    // 4. Real apply()-mounted ExpertsDirectoryPanel protects non-empty live draft (P1 fix) and supports multi-page pagination (P2 fix).
    const mainSlot = activeSlots.get('main:forge-experts-directory');
    const dirEl = unwrap(mainSlot.comp({}));
    const dirProps = dirEl.props;
    assert.equal(dirProps.getCurrentDraft(), '我已经在输入框写了一半的需求', 'apply() must wire live draft reader');
    const sampleOutcome = dirProps.draftBridge.applySamplePrompt({ prompt: '请汇总本月经营指标' });
    assert.equal(sampleOutcome.needsConfirm, true, 'non-empty live draft must trigger confirmation instead of silent overwrite');
    assert.equal(setDraftCalls.length, 0, 'must not overwrite live draft before confirmation');
    sampleOutcome.onAppend();
    assert.equal(draftValue, '我已经在输入框写了一半的需求\n请汇总本月经营指标');

    // Render ExpertsDirectoryPanel across page 1 -> click Load More -> page 2 merged cleanly.
    const findByTestId = (node, id) => {
      if (!node || typeof node !== 'object') return null;
      if (node.props?.['data-testid'] === id) return node;
      const kids = Array.isArray(node.children) ? node.children : [];
      for (const k of kids) {
        const hit = findByTestId(k, id);
        if (hit) return hit;
      }
      return null;
    };
    const countByTestId = (node, id) => {
      if (!node || typeof node !== 'object') return 0;
      let count = node.props?.['data-testid'] === id ? 1 : 0;
      const kids = Array.isArray(node.children) ? node.children : [];
      for (const k of kids) count += countByTestId(k, id);
      return count;
    };

    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    globalThis.setTimeout = (fn) => { fn(); return 1; };
    globalThis.clearTimeout = () => {};
    try {
      stateSlots = [];
      stateIdx = 0;
      effects.length = 0;
      dirEl.type(dirProps);
      for (const fn of effects.splice(0)) fn();
      await new Promise((r) => originalSetTimeout(r, 10));

      stateIdx = 0;
      const page1Tree = dirEl.type(dirProps);
      assert.equal(countByTestId(page1Tree, 'fexp-dir-card'), 1);
      const loadMoreBtn = findByTestId(page1Tree, 'fexp-dir-load-more');
      assert.ok(loadMoreBtn, 'directory panel must render Load More button when page.hasMore is true');

      await loadMoreBtn.props.onClick();
      assert.ok(catalogUrls.some((u) => u.includes('cursor=cur-page-2')), 'clicking Load More must request next cursor');

      stateIdx = 0;
      const page2Tree = dirEl.type(dirProps);
      assert.equal(countByTestId(page2Tree, 'fexp-dir-card'), 2, 'page 2 must append and merge experts');
      assert.equal(findByTestId(page2Tree, 'fexp-dir-load-more'), null, 'Load More button must hide when hasMore is false');
    } finally {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }

    // 5. Disposing layout scope restores fallback cleanly; disposing plugin cleans up all slots.
    disposeLayoutScope();
    assert.equal(activeSlots.has('main:forge-experts-directory'), false);
    assert.equal(activeSlots.has('sidebar.footer.action:forge-experts-directory-fallback'), true, 'disposing layout must restore fallback directory');
    for (const d of disposers) d();
    assert.equal(activeSlots.size, 0, 'plugin disposal must leave zero mounted slots');
  } finally {
    globalThis.document = originalDocument;
    restore();
  }
});

test('UX/UI polish & PR #899 review fixes: DSH tokens, shared SSE bus, nested Esc/focus-trap/backdrop-drag, async clipboard fallback, and non-masking test harness', async () => {
  // 1. CSS token hygiene (Major #7) & Nit #11 copy consistency.
  assert.doesNotMatch(clientSource, /--dsw-color-/u, 'client.js must use --dsw-alias-* instead of non-existent --dsw-color-*');
  assert.doesNotMatch(clientSource, /--dsw-shadow-/u, 'client.js must use --dsw-elevation-* instead of non-existent --dsw-shadow-*');
  assert.doesNotMatch(clientSource, /font-size:\s*var\(--dsw-font-/u, 'font shorthand tokens must not be passed to font-size');
  assert.doesNotMatch(clientSource, /--dsw-success-(?:soft|border)/u, 'legacy --dsw-success-soft/border tokens must not precede DSH alias tokens');
  assert.match(clientSource, /--dsw-alias-label-primary/u);
  assert.match(clientSource, /--dsw-radius-xl/u);
  assert.match(clientSource, /--dsw-elevation-card/u);
  assert.doesNotMatch(clientSource, /专家 @ 候选投影/u, 'EXPERT_MENTIONS_DISABLED copy must align with V1.1.0');

  const eventSources = [];
  // Multi-listener EventTarget mock (Major #9): preserves registration order and never overwrites same-type listeners.
  const docListeners = new Map();
  const dispatchDocEvent = (type, event) => {
    const evt = {
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      ...event,
    };
    const set = docListeners.get(type);
    if (set) {
      for (const fn of [...set]) fn(evt);
    }
    return evt;
  };

  // Controllable async timer queue (Major #9): never executes setTimeout synchronously.
  let nextTimerId = 1;
  const pendingTimers = new Map();
  const flushTimers = () => {
    const entries = [...pendingTimers.entries()];
    pendingTimers.clear();
    for (const [, fn] of entries) fn();
  };

  const originalDocument = globalThis.document;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalNavigator = globalThis.navigator;
  const copiedTexts = [];
  let clipboardImpl = (t) => {
    copiedTexts.push(t);
    return Promise.resolve();
  };

  globalThis.document = {
    head: { appendChild() {} },
    body: {},
    activeElement: null,
    getElementById: () => null,
    createElement: () => ({ id: '', textContent: '', setAttribute() {} }),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: (t) => clipboardImpl(t) } },
  });

  // Minimal multi-instance React hook harness so OverlayDrawer and ExpertsDirectoryPanel can be mounted concurrently.
  let activeStore = null;
  const createHookStore = () => ({ slots: [], idx: 0, effects: [], cleanups: [] });
  const runWithStore = (store, fn) => {
    const prev = activeStore;
    activeStore = store;
    store.idx = 0;
    try {
      return fn();
    } finally {
      activeStore = prev;
    }
  };
  const flushEffects = (store) => {
    const nextEffects = store.effects.splice(0);
    for (const fn of nextEffects) {
      const cleanup = fn();
      if (typeof cleanup === 'function') store.cleanups.push(cleanup);
    }
  };
  const cleanupStore = (store) => {
    for (const fn of store.cleanups.splice(0)) fn();
  };

  const mockReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    Component: class Component { constructor(p) { this.props = p; } },
    useState(init) {
      const store = activeStore;
      const idx = store.idx++;
      if (!(idx in store.slots)) store.slots[idx] = typeof init === 'function' ? init() : init;
      return [
        store.slots[idx],
        (next) => { store.slots[idx] = typeof next === 'function' ? next(store.slots[idx]) : next; },
      ];
    },
    useRef(init) {
      const store = activeStore;
      const idx = store.idx++;
      if (!(idx in store.slots)) store.slots[idx] = { current: init };
      return store.slots[idx];
    },
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useEffect(fn) { activeStore.effects.push(fn); },
  };

  let catalogCalls = 0;
  const firstCatalogDeferred = Promise.withResolvers();
  const sampleItem = {
    expertId: 'exp-ux-1',
    displayName: '财务分析专家',
    domain: 'finance',
    access: { readable: true, callableInOrg: true, callableReason: 'granted' },
    availability: { acceptingTasks: 'accepting' },
    preference: { enabled: true, editToken: 'tok-ux-1' },
    summary: {
      disclosureState: 'available',
      responsibility: '负责财务报表分析与经营复盘',
      capabilities: ['报表解读', '预算对比'],
      toolScope: ['ERP只读'],
    },
    samplePrompts: [{ id: 'sp-ux-1', title: '月度经营复盘', prompt: '请对比本月与上月毛利率变化' }],
  };
  const fetchImpl = async () => {
    catalogCalls += 1;
    if (catalogCalls === 1) return firstCatalogDeferred.promise;
    return cardJson(200, {
      scopeEpoch: 2,
      viewVersion: catalogCalls,
      completeness: 'complete',
      domains: ['finance'],
      items: [{ ...sampleItem, preference: { ...sampleItem.preference, enabled: false } }],
      page: { nextCursor: null, hasMore: false },
    });
  };

  const findByTestId = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (node.props?.['data-testid'] === id) return node;
    for (const k of (Array.isArray(node.children) ? node.children : [])) {
      const hit = findByTestId(k, id);
      if (hit) return hit;
    }
    return null;
  };

  const { exported, restore } = loadClientModule({ eventSources, fetchImpl, react: mockReact });
  globalThis.setTimeout = (fn) => {
    const id = nextTimerId++;
    pendingTimers.set(id, fn);
    return id;
  };
  globalThis.clearTimeout = (id) => { pendingTimers.delete(id); };

  try {
    // 2. ExpertsManagementPanel V1.1.0 callout copy (no legacy 聊天 @ 专家委派).
    const mgmtStore = createHookStore();
    const mgmtTree = runWithStore(mgmtStore, () => exported.ExpertsManagementPanel({ dispatchEnabled: true, onOpenDirectory: () => {} }));
    const noticeNode = findByTestId(mgmtTree, 'fexp-dispatch-notice');
    assert.ok(noticeNode);
    const noticeText = JSON.stringify(noticeNode);
    assert.match(noticeText, /会话委派选择器/u);
    assert.match(noticeText, /输入框 @ 仅用于文件与上下文引用/u);
    assert.doesNotMatch(noticeText, /聊天 @ 专家委派/u);

    // 3. sidebar.panellist slot label matches button label '专家广场' (Major #8).
    const panelMetaBySlot = new Map();
    const layoutDisposers = [];
    exported.apply({
      inject(services, cb) {
        if (services.includes('layout')) return cb({ layout: { selectPanel() {} } });
        return cb(undefined);
      },
      slots: {
        inject(_n, fn) { return fn(); },
        register(meta, comp) { panelMetaBySlot.set(meta.name, { meta, comp }); return () => {}; },
      },
      inputTriggers: { registerSource() { return () => {}; } },
      effect(fn) { layoutDisposers.push(fn()); },
    });
    assert.equal(panelMetaBySlot.get('sidebar.panellist')?.meta?.label?.(), '专家广场');
    for (const d of layoutDisposers) d();

    // 4. Shared plugin-level SSE bus (Major #5): apply() + ExpertsDirectoryPanel share ONE EventSource.
    const legacySlots = new Map();
    const legacyDisposers = [];
    exported.apply({
      inject(_s, cb) { return cb(undefined); },
      slots: {
        inject(_n, fn) { return fn(); },
        register(meta, comp) { legacySlots.set(meta.name, comp); return () => {}; },
      },
      inputTriggers: { registerSource() { return () => {}; } },
      effect(fn) { legacyDisposers.push(fn()); },
    });
    const eventSourcesAfterApply = eventSources.length;

    let setDraftValue = '';
    const bridgeWithDraft = exported.createDraftBridge({
      getConversation: () => ({
        input: { for: () => ({ getDraft: () => setDraftValue, setDraft: (v) => { setDraftValue = v; }, focus() {} }) },
      }),
    });
    const dirStore = createHookStore();
    const renderDir = (props = {}) => runWithStore(dirStore, () => exported.ExpertsDirectoryPanel({
      draftBridge: bridgeWithDraft,
      onBack: () => {},
      ...props,
    }));

    const loadingTree = renderDir();
    assert.ok(findByTestId(loadingTree, 'fexp-dir-loading'), 'initial loading must render skeleton grid');
    flushEffects(dirStore);
    assert.equal(eventSources.length, eventSourcesAfterApply, 'ExpertsDirectoryPanel must reuse the plugin-level SSE connection');
    assert.equal(catalogCalls, 0, 'async timer queue must not execute load() synchronously');
    flushTimers();
    assert.equal(catalogCalls, 1);

    // Resolve initial catalog load.
    firstCatalogDeferred.resolve(cardJson(200, {
      scopeEpoch: 2,
      viewVersion: 1,
      completeness: 'complete',
      domains: ['finance'],
      items: [{ ...sampleItem, preference: { ...sampleItem.preference, enabled: false } }],
      page: { nextCursor: null, hasMore: false },
    }));
    await new Promise((r) => originalSetTimeout(r, 10));

    // Shared SSE preference-updated triggers directory reload.
    const callsBeforeSse = catalogCalls;
    eventSources[eventSources.length - 1].emit({ type: 'preference-updated', scopeEpoch: 2, viewVersion: 2 });
    await new Promise((r) => originalSetTimeout(r, 10));
    assert.equal(catalogCalls, callsBeforeSse + 1, 'shared SSE preference-updated must refresh directory');

    // Filter to favorites with no favorites -> empty state with 1-click reset button.
    const loadedTree = renderDir();
    findByTestId(loadedTree, 'fexp-dir-filter-enabled').props.onClick();
    const emptyTree = renderDir();
    assert.ok(findByTestId(emptyTree, 'fexp-dir-empty'));
    findByTestId(emptyTree, 'fexp-dir-reset-filters').props.onClick();

    // 5. Blocker #1 + Majors #2/#3/#4: Mount OverlayDrawer AND nested detail modal concurrently.
    const overlayComp = legacySlots.get('shell.overlay');
    const unwrapOverlay = (el) => (el?.children?.[0] && typeof el.children[0].type === 'function' ? el.children[0].type(el.children[0].props) : el);
    const overlayStore = createHookStore();
    let staleCloseCalls = 0;
    let freshCloseCalls = 0;
    const renderOverlay = (props) => runWithStore(overlayStore, () => unwrapOverlay(overlayComp(props)));

    const overlayTree = renderOverlay({ forceOpen: true, onClose: () => { staleCloseCalls += 1; } });
    // Major #2: ARIA dialog semantics & no duplicate Escape onKeyDown prop.
    assert.equal(overlayTree.props.role, 'dialog');
    assert.equal(overlayTree.props['aria-modal'], 'true');
    assert.equal(overlayTree.props['aria-label'], '专家广场');
    assert.equal(overlayTree.props.onKeyDown, undefined, 'OverlayDrawer must not attach duplicate onKeyDown alongside document listener');

    // Attach mock DOM node to drawerRef for Tab focus trap verification (Major #2).
    const focusedLog = [];
    const firstBtn = { focus() { focusedLog.push('first'); globalThis.document.activeElement = firstBtn; } };
    const lastBtn = { focus() { focusedLog.push('last'); globalThis.document.activeElement = lastBtn; } };
    overlayTree.props.ref.current = {
      focus() { focusedLog.push('drawer'); globalThis.document.activeElement = this; },
      contains: (el) => el === firstBtn || el === lastBtn || el === overlayTree.props.ref.current,
      querySelector: () => null,
      querySelectorAll: () => [firstBtn, lastBtn],
    };
    flushEffects(overlayStore);

    // Major #3: re-render with a fresh onClose callback; later Escape must invoke fresh callback (not stale).
    renderOverlay({ forceOpen: true, onClose: () => { freshCloseCalls += 1; } });
    overlayStore.effects.length = 0; // effect deps [visible] unchanged -> simulates real React

    // Tab wraps last -> first; Shift+Tab wraps first -> last (Major #2).
    globalThis.document.activeElement = lastBtn;
    dispatchDocEvent('keydown', { key: 'Tab', shiftKey: false });
    assert.equal(focusedLog[focusedLog.length - 1], 'first', 'Tab from last focusable must wrap to first');
    globalThis.document.activeElement = firstBtn;
    dispatchDocEvent('keydown', { key: 'Tab', shiftKey: true });
    assert.equal(focusedLog[focusedLog.length - 1], 'last', 'Shift+Tab from first focusable must wrap to last');

    // Open nested detail modal inside ExpertsDirectoryPanel while OverlayDrawer is mounted.
    findByTestId(renderDir(), 'fexp-dir-detail-btn').props.onClick();
    dirStore.effects.length = 0;
    const detailTree = renderDir();
    const detailDialog = findByTestId(detailTree, 'fexp-dir-detail-drawer');
    assert.ok(detailDialog);
    assert.equal(detailDialog.props.role, 'dialog');
    assert.equal(detailDialog.props['aria-modal'], 'true');
    const modalCleanups = dirStore.effects.splice(0).map((fn) => fn()).filter((fn) => typeof fn === 'function');

    // Blocker #1: First Escape must close ONLY nested detail modal; OverlayDrawer must stay open!
    dispatchDocEvent('keydown', { key: 'Escape' });
    assert.equal(findByTestId(renderDir(), 'fexp-dir-detail-drawer'), null, 'Escape must close nested detail modal');
    assert.equal(staleCloseCalls, 0);
    assert.equal(freshCloseCalls, 0, 'OverlayDrawer must NOT close when a nested modal is open');
    for (const c of modalCleanups) c();

    // Major #4: Dragging from inner panel and releasing on backdrop must NOT close OverlayDrawer.
    const selfRef = {};
    const innerRef = {};
    const latestOverlayTree = renderOverlay({ forceOpen: true, onClose: () => { freshCloseCalls += 1; } });
    latestOverlayTree.props.onPointerDown({ target: innerRef, currentTarget: selfRef });
    latestOverlayTree.props.onClick({ target: selfRef, currentTarget: selfRef });
    assert.equal(freshCloseCalls, 0, 'drag-out from inner panel to backdrop must not close drawer');
    // Pressing and releasing on backdrop closes exactly once via fresh onClose.
    latestOverlayTree.props.onPointerDown({ target: selfRef, currentTarget: selfRef });
    latestOverlayTree.props.onClick({ target: selfRef, currentTarget: selfRef });
    assert.equal(freshCloseCalls, 1, 'backdrop press + release must close drawer once');

    // Blocker #1 + Major #3: Escape when no nested modal is open closes OverlayDrawer ONCE via fresh onClose.
    dispatchDocEvent('keydown', { key: 'Escape' });
    assert.equal(staleCloseCalls, 0, 'stale onClose closure must never be called');
    assert.equal(freshCloseCalls, 2, 'Escape with no nested modal must invoke fresh onClose exactly once');

    // 6. Sample prompt apply & async clipboard copy + reject fallback (Major #6).
    findByTestId(renderDir(), 'fexp-dir-detail-btn').props.onClick();
    findByTestId(renderDir(), 'fexp-dir-fill-sample').props.onClick();
    const afterSampleTree = renderDir();
    assert.equal(setDraftValue, '请对比本月与上月毛利率变化');
    assert.ok(findByTestId(afterSampleTree, 'fexp-dir-sample-notice'));

    const fallbackBridge = exported.createDraftBridge({});
    findByTestId(renderDir({ draftBridge: fallbackBridge }), 'fexp-dir-detail-btn').props.onClick();
    findByTestId(renderDir({ draftBridge: fallbackBridge }), 'fexp-dir-fill-sample').props.onClick();

    // Pending clipboard Promise must NOT eagerly show '已复制' before resolving.
    const pendingClip = Promise.withResolvers();
    clipboardImpl = (t) => {
      copiedTexts.push(t);
      return pendingClip.promise;
    };
    const copyClickPromise = findByTestId(renderDir({ draftBridge: fallbackBridge }), 'fexp-dir-copy-btn').props.onClick();
    assert.equal(findByTestId(renderDir({ draftBridge: fallbackBridge }), 'fexp-dir-copy-btn').children[0], '复制示例', 'must wait for clipboard promise before showing 已复制');
    pendingClip.resolve();
    await copyClickPromise;
    assert.deepEqual(copiedTexts, ['请对比本月与上月毛利率变化']);
    assert.equal(findByTestId(renderDir({ draftBridge: fallbackBridge }), 'fexp-dir-copy-btn').children[0], '已复制');

    // Rejected clipboard Promise must NOT show '已复制' and must surface manual-copy error hint without unhandled rejection.
    clipboardImpl = () => Promise.reject(new Error('Clipboard blocked'));
    await findByTestId(renderDir({ draftBridge: fallbackBridge }), 'fexp-dir-copy-btn').props.onClick();
    const failedCopyTree = renderDir({ draftBridge: fallbackBridge });
    assert.notEqual(findByTestId(failedCopyTree, 'fexp-dir-copy-btn').children[0], '已复制');
    assert.ok(findByTestId(failedCopyTree, 'fexp-dir-copy-error'), 'rejected clipboard copy must show fallback error hint');

    findByTestId(failedCopyTree, 'fexp-dir-copy-dismiss').props.onClick();
    assert.equal(findByTestId(renderDir({ draftBridge: fallbackBridge }), 'fexp-dir-copy-fallback'), null);

    cleanupStore(overlayStore);
    cleanupStore(dirStore);
    for (const d of legacyDisposers) d();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    globalThis.document = originalDocument;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
    restore();
  }
});
