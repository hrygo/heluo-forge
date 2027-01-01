import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const CSS_MARKER = '@heluo/forge-plugin-mail/client.css';

function makeDocument() {
  const head = [];
  const listeners = new Map();
  const document = {
    hidden: false,
    head: {
      appendChild(element) {
        head.push(element);
      },
    },
    querySelector(selector) {
      const match = /^style\[data-plugin-css="([^"]+)"\]$/u.exec(selector);
      if (!match) return null;
      return head.find((element) => element.dataset?.pluginCss === match[1]) ?? null;
    },
    createElement(tagName) {
      const element = {
        tagName: String(tagName).toUpperCase(),
        dataset: {},
        textContent: '',
        remove() {
          const index = head.indexOf(element);
          if (index >= 0) head.splice(index, 1);
        },
      };
      return element;
    },
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
    },
    removeEventListener(type, callback) {
      listeners.get(type)?.delete(callback);
    },
  };
  return { document, head, listeners };
}

function makeWindow() {
  const listeners = new Map();
  const window = {
    addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
    },
    removeEventListener(type, callback) {
      listeners.get(type)?.delete(callback);
    },
    dispatch(type) {
      for (const callback of [...(listeners.get(type) ?? [])]) callback();
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
  return window;
}

function makeRuntime() {
  const declared = new Set();
  const injections = new Map();
  const registrations = [];
  const calls = [];
  let available = true;

  const ctx = {
    get(name) {
      if (name === 'settingsNavigation') return { open() {} };
      return undefined;
    },
    effect(callback) {
      const cleanup = callback();
      if (typeof cleanup === 'function') effects.push(cleanup);
      return () => {};
    },
    slots: {
      inject(name, callback) {
        const record = { name, callback, cleanup: undefined, active: true };
        if (!injections.has(name)) injections.set(name, []);
        injections.get(name).push(record);
        if (declared.has(name)) record.cleanup = callback();
        return () => {
          if (!record.active) return;
          record.active = false;
          if (typeof record.cleanup === 'function') record.cleanup();
          record.cleanup = undefined;
          const list = injections.get(name) ?? [];
          const index = list.indexOf(record);
          if (index >= 0) list.splice(index, 1);
        };
      },
      register(options, component, ...extra) {
        calls.push({ options, component, extra });
        if (!options || typeof options !== 'object') {
          throw new Error(`register expects an options object, got ${typeof options}`);
        }
        if (typeof options.name !== 'string' || !declared.has(options.name)) {
          throw new Error(`slot "${String(options.name)}" is not declared`);
        }
        if (typeof component !== 'function') {
          throw new Error(`slot "${options.name}" needs a component argument`);
        }
        const entry = { ...options, component, released: false };
        registrations.push(entry);
        return () => {
          entry.released = true;
        };
      },
    },
  };
  const effects = [];

  function declare(name) {
    if (declared.has(name)) return;
    declared.add(name);
    for (const record of [...(injections.get(name) ?? [])]) {
      record.cleanup = record.callback();
    }
  }

  return {
    ctx,
    calls,
    registrations,
    effects,
    declare,
    injections,
    setAvailable(value) { available = value; },
    isAvailable() { return available; },
  };
}

function fakeReact(effectLog = null) {
  const base = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (render) => render,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: (fn) => {
      if (Array.isArray(effectLog)) effectLog.push(fn);
    },
    useLayoutEffect: () => {},
    useCallback: (callback) => callback,
    useMemo: (factory) => factory(),
    useId: () => 'fmail-test-id',
  };
  return new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key];
      return () => {};
    },
  });
}

function loadMailClient({ effectLog = null, fetchImpl = null } = {}) {
  const source = readFileSync(CLIENT_FILE, 'utf8');
  const win = makeWindow();
  const doc = makeDocument();
  let captured = null;
  const timers = [];
  let timerSeq = 1;
  const runtime = makeRuntime();

  const sandbox = {
    window: {
      ...win,
      addEventListener: win.addEventListener,
      removeEventListener: win.removeEventListener,
      __ModuleLoader__: { load(definition) { captured = definition; } },
    },
    document: doc.document,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout(callback, delay) {
      const id = timerSeq;
      timerSeq += 1;
      timers.push({ id, callback, delay, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const timer = timers.find((entry) => entry.id === id);
      if (timer) timer.cleared = true;
    },
    fetch: fetchImpl ?? (async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        visible: runtime.isAvailable(),
        reachable: runtime.isAvailable(),
        reason: runtime.isAvailable() ? 'ok' : 'unreachable',
      }),
    })),
  };
  sandbox.window.window = sandbox.window;
  // Event callbacks are driven explicitly from the test via these helpers.
  const winListeners = new Map();
  sandbox.window.dispatch = (type) => {
    for (const callback of [...(winListeners.get(type) ?? [])]) callback();
  };
  sandbox.window.addEventListener = (type, callback) => {
    if (!winListeners.has(type)) winListeners.set(type, new Set());
    winListeners.get(type).add(callback);
  };
  sandbox.window.removeEventListener = (type, callback) => {
    winListeners.get(type)?.delete(callback);
  };
  sandbox.window.listenerCount = (type) => winListeners.get(type)?.size ?? 0;

  vm.runInNewContext(source, sandbox, { filename: CLIENT_FILE });
  assert.ok(captured, 'client bundle must call window.__ModuleLoader__.load');
  const react = fakeReact(effectLog);
  const exported = captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected browser import: ${name}`);
  });

  return {
    exported,
    runtime,
    window: sandbox.window,
    document: doc,
    timers,
    setFetch(nextFetch) { sandbox.fetch = nextFetch; },
  };
}

async function flush() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

test('client slot contract uses slots.inject + register(options, Component), real ids, and full disposal', async () => {
  const { exported, runtime, window, document, timers } = loadMailClient();
  assert.ok(exported.inject.includes('slots'));
  assert.ok(exported.inject.includes('locale'));

  exported.apply(runtime.ctx);
  await flush();

  assert.equal(runtime.registrations.length, 0, 'slot registrations must wait for the host declaration');
  for (const slot of ['sidebar.panellist', 'main', 'settings.section', 'settings.section.icon', 'sidebar.panellist.trailing']) {
    runtime.declare(slot);
  }

  const active = () => runtime.registrations.filter((entry) => !entry.released);
  const byName = (name) => active().find((entry) => entry.name === name);
  assert.equal(active().length, 5);
  assert.equal(runtime.calls.every((call) => call.extra.length === 0 && typeof call.component === 'function'), true);

  const sidebar = byName('sidebar.panellist');
  assert.equal(sidebar.id, 'forge-mail');
  assert.equal(sidebar.order, 30);
  assert.equal(typeof sidebar.label, 'string');
  assert.equal('render' in sidebar, false);
  assert.equal('panelId' in sidebar, false);

  const main = byName('main');
  assert.equal(main.key, 'forge-mail');
  assert.equal(byName('settings.section').id, 'forge-mail');
  assert.equal(byName('settings.section').order, 58);
  assert.equal(byName('settings.section.icon').id, 'forge-mail');
  assert.equal(byName('sidebar.panellist.trailing').id, 'forge-mail');
  assert.equal(runtime.calls.some((call) => call.options.onSelect), false, 'sidebar list updates its own id panel');
  assert.equal(runtime.calls.some((call) => 'render' in call.options), false);

  const styles = document.head.filter((element) => element.tagName === 'STYLE');
  assert.equal(styles.length, 1);
  assert.equal(styles[0].dataset.pluginCss, CSS_MARKER);
  assert.equal(styles[0].dataset.plugin, '@heluo/forge-plugin-mail');
  assert.ok(styles[0].textContent.includes('--dsw-alias-settings-card-fill'));
  assert.ok(!styles[0].textContent.includes('--dsw-bg-base'));

  // Offline must retain the mounted workspace and schedule a bounded retry.
  window.dispatch('offline');
  await flush();
  assert.equal(active().length, 5, 'offline must not dispose the mounted workspace');
  assert.equal(document.head.filter((element) => element.tagName === 'STYLE').length, 1);
  assert.ok(timers.some((timer) => !timer.cleared && timer.delay === 5_000), 'offline schedules first retry');
  runtime.setAvailable(false);
  const retryTimer = timers.find((timer) => !timer.cleared && timer.delay === 5_000);
  await actWithoutReact(retryTimer.callback);
  assert.equal(active().length, 5, 'a failed background probe keeps the mounted workspace and draft');
  assert.ok(timers.some((timer) => !timer.cleared && timer.delay === 15_000), 'next retry uses capped backoff');

  // Online wakes immediately and removes the pending retry.
  runtime.setAvailable(true);
  window.dispatch('online');
  await flush();
  assert.equal(timers.find((timer) => timer.delay === 15_000)?.cleared, true, 'online clears the pending retry');

  for (const cleanup of runtime.effects) cleanup();
  assert.equal(active().length, 0, 'teardown disposes every slot');
  assert.equal(document.head.length, 0, 'teardown removes the data-plugin-css style tag');
  assert.equal(window.listenerCount('online'), 0);
  assert.equal(window.listenerCount('offline'), 0);
  assert.equal(window.listenerCount('focus'), 0);
});

test('optional conversation.input.left and shell.overlay mount when declared and open main panel via layout', async () => {
  const { exported, runtime, window, document } = loadMailClient();
  const selectedPanels = [];
  let layoutDisposed = false;
  const origInject = runtime.ctx.inject;
  runtime.ctx.inject = (services, cb) => {
    if (Array.isArray(services) && services.includes('layout')) {
      const cleanup = cb({ layout: { selectPanel: (id) => selectedPanels.push(id) } });
      return () => {
        layoutDisposed = true;
        if (typeof cleanup === 'function') cleanup();
      };
    }
    return origInject?.(services, cb);
  };
  exported.apply(runtime.ctx);
  await flush();
  for (const slot of [
    'sidebar.panellist', 'main', 'settings.section', 'settings.section.icon', 'sidebar.panellist.trailing',
    'conversation.input.left', 'shell.overlay',
  ]) {
    runtime.declare(slot);
  }
  const active = () => runtime.registrations.filter((entry) => !entry.released);
  assert.equal(active().length, 7);
  assert.equal(active().find((entry) => entry.name === 'conversation.input.left').order, 25);
  assert.equal(active().find((entry) => entry.name === 'shell.overlay').order, 80);

  const store = exported.createMailStore('/mail/v1', {
    openMailPanel: () => {
      selectedPanels.push('forge-mail');
      return true;
    },
  });
  assert.equal(store.openMailPanel(), true);
  assert.deepEqual(selectedPanels, ['forge-mail']);

  for (const cleanup of runtime.effects) cleanup();
  assert.equal(active().length, 0);
  assert.equal(layoutDisposed, true);
  assert.equal(document.head.length, 0);
  assert.equal(window.listenerCount('focus'), 0);
});

test('chat slots (turnTail, 7 toolviews, uiConversation) and draft-only handoffToChatDraft mount and dispose cleanly', async () => {
  const { exported, runtime } = loadMailClient();
  let uiConvDisposed = false;
  let convDisposed = false;
  const draftCalls = [];
  const origInject = runtime.ctx.inject;
  runtime.ctx.inject = (services, cb) => {
    if (Array.isArray(services) && services.includes('uiConversation')) {
      const cleanup = cb({ uiConversation: { events: { register: () => () => { uiConvDisposed = true; } } } });
      return () => { if (typeof cleanup === 'function') cleanup(); };
    }
    if (Array.isArray(services) && services.includes('conversation')) {
      const cleanup = cb({
        conversation: { input: { for: (sid) => ({ setDraft: (text) => draftCalls.push({ sid, text }) }) } },
        sessions: { getActiveSessionId: () => 'sid-1' },
      });
      return () => { convDisposed = true; if (typeof cleanup === 'function') cleanup(); };
    }
    return origInject?.(services, cb);
  };

  exported.apply(runtime.ctx);
  await flush();
  for (const slot of [
    'sidebar.panellist', 'main', 'settings.section', 'settings.section.icon', 'sidebar.panellist.trailing',
    'conversation.input.left', 'shell.overlay', 'conversation.chat.turnTail', 'tool.call.toolview',
  ]) {
    runtime.declare(slot);
  }
  const active = () => runtime.registrations.filter((entry) => !entry.released);
  assert.equal(active().filter((e) => e.name === 'conversation.chat.turnTail').length, 1);
  assert.equal(active().filter((e) => e.name === 'tool.call.toolview').length, 7);

  const storeWithDraft = exported.createMailStore('/mail/v1', {
    handoffToChatDraft: async (text) => { draftCalls.push({ sid: 'sid-1', text }); return 'draft'; },
  });
  assert.equal(await storeWithDraft.handoffToChatDraft('继续刚才的邮件查询'), 'draft');
  assert.equal(draftCalls.length, 1);

  for (const cleanup of runtime.effects) cleanup();
  assert.equal(active().length, 0);
  assert.equal(uiConvDisposed, true);
  assert.equal(convDisposed, true);
});

async function actWithoutReact(callback) {
  await callback();
  await flush();
}

test('createMailStore exposes offline state and maps network failure to a stable error code', async () => {
  const { exported, setFetch } = loadMailClient();
  const store = exported.createMailStore('/mail/v1');
  assert.equal(store.getSnapshot().offline, false);
  store.setOffline(true);
  assert.equal(store.getSnapshot().offline, true);
  store.setOffline(false);
  assert.equal(store.getSnapshot().offline, false);

  setFetch(async () => { throw new Error('offline'); });
  const result = await store.apiFetch('/messages');
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.equal(result.code, 'TRANSPORT_UNAVAILABLE');
});

test('A3 handoffToChatDraft prefers CapsuleEntry inputActions, then sessions.binding(sid) + requestDraftInitialization, without submit', async () => {
  const { exported, runtime } = loadMailClient();
  const calls = [];
  const bindingCtx = { id: 'ctx-1' };
  const binding = { ctx: bindingCtx };
  const origInject = runtime.ctx.inject;
  runtime.ctx.inject = (services, cb) => {
    if (Array.isArray(services) && services.includes('conversation') && services.includes('sessions')) {
      const cleanup = cb({
        conversation: {
          input: {
            for: (target) => {
              calls.push({ kind: 'for', target });
              if (target === bindingCtx) {
                return {
                  setDraft: (text) => calls.push({ kind: 'boundSetDraft', text }),
                  persistDraft: () => calls.push({ kind: 'persistDraft' }),
                  focus: () => calls.push({ kind: 'focus' }),
                  submit: () => { throw new Error('submit must never be called'); },
                };
              }
              return null;
            },
            requestDraftInitialization: (b, payload) => {
              calls.push({ kind: 'init', binding: b, payload });
              return 'scheduled';
            },
          },
        },
        sessions: {
          getActiveSessionId: () => 'sid-bound',
          binding: (sid) => (sid === 'sid-bound' ? binding : null),
        },
      });
      return () => { if (typeof cleanup === 'function') cleanup(); };
    }
    return origInject?.(services, cb);
  };

  exported.apply(runtime.ctx);
  await flush();
  runtime.declare('conversation.input.left');
  runtime.declare('shell.overlay');
  const capsuleReg = runtime.registrations.find((e) => e.name === 'conversation.input.left');
  assert.ok(capsuleReg);
  const overlayReg = runtime.registrations.find((e) => e.name === 'shell.overlay');
  assert.ok(overlayReg);

  // Extract store passed to QuickOverlay inside ErrorBoundary.
  const overlayTree = overlayReg.component({});
  const mailStore = overlayTree.children[0].props.store;
  assert.equal(typeof mailStore.handoffToChatDraft, 'function');
  assert.equal(typeof mailStore.openChatView, 'function');

  // Without mounted capsule inputActions, uses sessions.binding(sid) -> conversation.input.for(binding.ctx).
  const res1 = await mailStore.handoffToChatDraft('分析这封邮件');
  assert.equal(res1, 'draft');
  assert.equal(calls.some((c) => c.kind === 'for' && c.target === bindingCtx), true);
  assert.equal(calls.some((c) => c.kind === 'boundSetDraft' && c.text === '分析这封邮件'), true);
  assert.equal(calls.some((c) => c.kind === 'persistDraft'), true);

  for (const cleanup of runtime.effects) cleanup();
});

test('CapsuleEntry unmount clears stale inputActions while preserving lastCapsuleSessionId fallback until IAM denial or teardown', async () => {
  const effectLog = [];
  const { exported, runtime, setFetch } = loadMailClient({ effectLog });
  const calls = [];
  let hostActiveSid = null;
  let boundForReturn = true;
  const bindingCtx = { id: 'ctx-last-chat' };
  const binding = { ctx: bindingCtx };
  const origInject = runtime.ctx.inject;
  runtime.ctx.inject = (services, cb) => {
    if (Array.isArray(services) && services.includes('conversation') && services.includes('sessions')) {
      const cleanup = cb({
        conversation: {
          input: {
            for: (target) => {
              calls.push({ kind: 'for', target });
              if (boundForReturn && target === bindingCtx) {
                return {
                  setDraft: (text) => calls.push({ kind: 'boundSetDraft', text }),
                  persistDraft: () => calls.push({ kind: 'persistDraft' }),
                };
              }
              return null;
            },
            requestDraftInitialization: (b, payload) => {
              calls.push({ kind: 'init', binding: b, payload });
              return 'scheduled';
            },
          },
        },
        sessions: {
          getActiveSessionId: () => hostActiveSid,
          binding: (sid) => (sid === 'sid-last-chat' ? binding : null),
        },
      });
      return () => { if (typeof cleanup === 'function') cleanup(); };
    }
    return origInject?.(services, cb);
  };

  exported.apply(runtime.ctx);
  await flush();
  runtime.declare('conversation.input.left');
  runtime.declare('shell.overlay');
  const capsuleReg = runtime.registrations.find((e) => e.name === 'conversation.input.left');
  const overlayReg = runtime.registrations.find((e) => e.name === 'shell.overlay');
  const mailStore = overlayReg.component({}).children[0].props.store;

  // 1. Mounted CapsuleEntry inputActions takes priority over sessions.binding.
  let activeFaceWrites = 0;
  effectLog.length = 0;
  capsuleReg.component({
    sessionId: 'sid-last-chat',
    inputActions: {
      setDraft: () => { activeFaceWrites += 1; },
    },
  });
  const cleanups = effectLog.map((fn) => fn()).filter((fn) => typeof fn === 'function');
  const resWhileMounted = await mailStore.handoffToChatDraft('优先写当前输入框');
  assert.equal(resWhileMounted, 'draft');
  assert.equal(activeFaceWrites, 1, 'mounted inputActions must take priority');
  assert.equal(calls.length, 0, 'sessions.binding must not be touched when inputActions succeeds');

  // 2. Unmount clears stale inputActions while preserving lastCapsuleSessionId fallback.
  for (const cleanup of cleanups) cleanup();
  const resAfterUnmount = await mailStore.handoffToChatDraft('请帮我起草回复');
  assert.equal(resAfterUnmount, 'draft');
  assert.equal(activeFaceWrites, 1, 'unmounted inputActions must not be invoked');
  assert.equal(calls.some((c) => c.kind === 'boundSetDraft' && c.text === '请帮我起草回复'), true);

  // 3. When conversation.input.for(binding.ctx) returns null, fall back to requestDraftInitialization.
  calls.length = 0;
  boundForReturn = false;
  const resInitFallback = await mailStore.handoffToChatDraft('降级初始化起草');
  assert.equal(resInitFallback, 'draft');
  assert.equal(calls.some((c) => c.kind === 'init' && c.binding === binding && c.payload?.prompt === '降级初始化起草'), true);

  // 4. IAM 401 wipes lastCapsuleSessionId so cross-user session fallback cannot survive.
  calls.length = 0;
  setFetch(async () => ({
    ok: false,
    status: 401,
    text: async () => JSON.stringify({ error: { code: 'IAM_DENIED', message: 'denied' } }),
  }));
  await mailStore.apiFetch('/messages');
  const resAfterIamDeny = await mailStore.handoffToChatDraft('不应写入旧会话');
  assert.equal(resAfterIamDeny, 'unavailable');
  assert.equal(calls.length, 0);

  // 5. Re-mount capsule, then plugin teardown() clears all three cached refs.
  setFetch(async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ visible: true, reachable: true, reason: 'ok' }),
  }));
  boundForReturn = true;
  effectLog.length = 0;
  capsuleReg.component({
    sessionId: 'sid-last-chat',
    inputActions: {
      setDraft: () => { activeFaceWrites += 1; },
    },
  });
  effectLog.forEach((fn) => fn());
  for (const cleanup of runtime.effects) cleanup();
  calls.length = 0;
  const resAfterTeardown = await mailStore.handoffToChatDraft('卸载后不应写入');
  assert.equal(resAfterTeardown, 'unavailable');
  assert.equal(activeFaceWrites, 1);
  assert.equal(calls.length, 0);
});

test('Wave C: sidebarRightTabs/pane/title, conversation.composer.dock, locale, and GlobalToast sibling order mount and dispose cleanly', async () => {
  const { exported, runtime, timers } = loadMailClient();
  const openedTabs = [];
  const openedIn = [];
  const toggledExpanded = [];
  const hiddenTabIds = [];
  const settingsCalls = [];
  let expanded = false;
  let activeTab = undefined;
  let localeDisposed = false;
  let tabDefDisposed = false;
  const origInject = runtime.ctx.inject;
  runtime.ctx.locale = {
    register(ns, dict) {
      assert.equal(ns, 'forge-mail');
      assert.ok(dict.zh && dict.en);
      return () => { localeDisposed = true; };
    },
  };
  runtime.ctx.inject = (services, cb) => {
    if (Array.isArray(services) && services.includes('settingsNavigation')) {
      return cb({ settingsNavigation: { open: (target) => { settingsCalls.push(target); } } });
    }
    if (Array.isArray(services) && services.includes('sidebarRight') && services.includes('sidebarRightTabs')) {
      const cleanup = cb({
        sidebarRight: {
          mounted: { getSnapshot: () => 'sid-1' },
          openTab: (kind) => {
            openedTabs.push(kind);
            expanded = true;
            activeTab = { id: 'tab-mail-1', kind };
          },
          openTabIn: (sessionId, kind) => {
            openedIn.push({ sessionId, kind });
            if (sessionId === 'sid-unadopted') return undefined;
            return `tab-in-${sessionId}`;
          },
          isExpanded: () => expanded,
          active: () => activeTab,
          toggleExpanded: () => {
            toggledExpanded.push(true);
            expanded = !expanded;
          },
          hide: (tabId) => { hiddenTabIds.push(tabId); },
        },
        sidebarRightTabs: {
          register: (def) => {
            assert.equal(def.id, '@heluo/forge-plugin-mail');
            assert.equal(def.kind, 'forge-mail');
            return () => { tabDefDisposed = true; };
          },
        },
        slots: runtime.ctx.slots,
      });
      return () => { if (typeof cleanup === 'function') cleanup(); };
    }
    if (Array.isArray(services) && services.includes('layout')) {
      return cb({ layout: { selectPanel: () => {} } });
    }
    return origInject?.(services, cb);
  };

  exported.apply(runtime.ctx);
  await flush();
  for (const slot of [
    'sidebar.panellist', 'main', 'settings.section', 'settings.section.icon', 'sidebar.panellist.trailing',
    'conversation.input.left', 'conversation.composer.dock', 'shell.overlay',
    'sidebar.right.pane.tab', 'sidebar.right.pane.tab.title',
  ]) {
    runtime.declare(slot);
  }
  const active = () => runtime.registrations.filter((entry) => !entry.released);
  assert.equal(active().filter((e) => e.name === 'conversation.composer.dock' && e.id === 'forge-mail-dock' && e.order === 28).length, 1);
  assert.equal(active().filter((e) => e.name === 'sidebar.right.pane.tab' && e.key === '@heluo/forge-plugin-mail').length, 1);
  assert.equal(active().filter((e) => e.name === 'sidebar.right.pane.tab.title' && e.key === '@heluo/forge-plugin-mail').length, 1);
  assert.ok(timers.some((t) => !t.cleared && t.delay >= 120_000), 'low-freq bg refresh uses >=120s setTimeout');

  const mainReg = runtime.registrations.find((e) => e.name === 'main' && e.key === 'forge-mail');
  const mainTree = mainReg.component({});
  mainTree.children[0].props.onOpenSettings();
  assert.deepEqual(JSON.parse(JSON.stringify(settingsCalls)), [{ section: 'forge-mail' }]);

  const overlayReg = runtime.registrations.find((e) => e.name === 'shell.overlay');
  const overlayTree = overlayReg.component({});
  assert.equal(overlayTree.children[0].type, exported.QuickOverlay);
  assert.equal(overlayTree.children[1].props.store, overlayTree.children[0].props.store);
  const mailStore = overlayTree.children[0].props.store;
  assert.equal(mailStore.openRightPane({ mode: 'read', messageId: 'm_1', folderId: 'inbox' }), true);
  assert.deepEqual(openedTabs, ['forge-mail']);
  assert.equal(mailStore.getSnapshot().rightPaneTarget?.messageId, 'm_1');
  assert.equal(mailStore.toggleRightPane(), true);
  assert.equal(toggledExpanded.length, 1, 'expanded+active mail tab toggles via host toggleExpanded()');
  assert.equal(expanded, false);
  assert.equal(mailStore.openRightPane({ mode: 'read', messageId: 'm_2', folderId: 'inbox' }, 'sid-2'), true);
  assert.deepEqual(JSON.parse(JSON.stringify(openedIn[0])), { sessionId: 'sid-2', kind: 'forge-mail' });
  assert.equal(mailStore.toggleRightPane('sid-2'), true);
  assert.deepEqual(hiddenTabIds, ['tab-in-sid-2']);
  assert.equal(mailStore.openRightPane({ mode: 'read', messageId: 'm_3', folderId: 'inbox' }, 'sid-unadopted'), false);

  mailStore.setLinkedContext({ messageId: 'm_1', subject: 'Linked Subject', spamState: 'clean' });
  assert.equal(mailStore.getSnapshot().linkedContext?.subject, 'Linked Subject');
  mailStore.clearLinkedContext();
  assert.equal(mailStore.getSnapshot().linkedContext, null);

  for (const cleanup of runtime.effects) cleanup();
  assert.equal(active().length, 0);
  assert.equal(tabDefDisposed, true);
  assert.equal(localeDisposed, true);
});

test('F2 negative: legacy settings.openSection and sidebarRight.toggleTab/closeTab are ignored', async () => {
  const { exported, runtime } = loadMailClient();
  let legacySettingsCalled = 0;
  let legacyToggleCalled = 0;
  let legacyCloseCalled = 0;
  runtime.ctx.get = (name) => (name === 'settings' ? { openSection: () => { legacySettingsCalled += 1; } } : undefined);
  runtime.ctx.inject = (services, cb) => {
    if (Array.isArray(services) && services.includes('sidebarRight') && services.includes('sidebarRightTabs')) {
      return cb({
        sidebarRight: {
          mounted: { getSnapshot: () => 'sid-1' },
          openTab: () => {},
          toggleTab: () => { legacyToggleCalled += 1; },
          closeTab: () => { legacyCloseCalled += 1; },
        },
        sidebarRightTabs: { register: () => () => {} },
        slots: runtime.ctx.slots,
      });
    }
    return undefined;
  };
  exported.apply(runtime.ctx);
  await flush();
  for (const slot of ['sidebar.panellist', 'main', 'settings.section', 'shell.overlay', 'sidebar.right.pane.tab']) {
    runtime.declare(slot);
  }
  const mainReg = runtime.registrations.find((e) => e.name === 'main' && e.key === 'forge-mail');
  const mainTree = mainReg.component({});
  assert.equal(mainTree.children[0].props.onOpenSettings, undefined, 'absent settingsNavigation degrades honestly');
  const overlayReg = runtime.registrations.find((e) => e.name === 'shell.overlay');
  const mailStore = overlayReg.component({}).children[0].props.store;
  mailStore.toggleRightPane();
  assert.equal(legacySettingsCalled, 0);
  assert.equal(legacyToggleCalled, 0);
  assert.equal(legacyCloseCalled, 0);
  for (const cleanup of runtime.effects) cleanup();
});

test('fail-closed: sidebarRightTabs and right-pane slots do not register when mailbox is unavailable', async () => {
  const { exported, runtime } = loadMailClient();
  runtime.setAvailable(false);
  let tabRegisterCalls = 0;
  const origInject = runtime.ctx.inject;
  runtime.ctx.inject = (services, cb) => {
    if (Array.isArray(services) && services.includes('sidebarRight') && services.includes('sidebarRightTabs')) {
      const cleanup = cb({
        sidebarRight: {
          mounted: { getSnapshot: () => 'sid-1' },
          openTab: () => {},
        },
        sidebarRightTabs: {
          register: () => {
            tabRegisterCalls += 1;
            return () => {};
          },
        },
        slots: runtime.ctx.slots,
      });
      return () => { if (typeof cleanup === 'function') cleanup(); };
    }
    return origInject?.(services, cb);
  };

  exported.apply(runtime.ctx);
  await flush();
  for (const slot of ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title']) {
    runtime.declare(slot);
  }
  assert.equal(tabRegisterCalls, 0, 'right-pane tab must not register before availability passes');
  assert.equal(runtime.registrations.length, 0, 'zero UI slots must register when unavailable');

  for (const cleanup of runtime.effects) cleanup();
});

test('F2 contract: openTabIn trusts TabId | undefined authoritatively without void-host heuristics', async () => {
  const { exported, runtime } = loadMailClient();
  const selectPanelCalls = [];
  const hiddenTabIds = [];
  const origInject = runtime.ctx.inject;
  runtime.ctx.inject = (services, cb) => {
    if (Array.isArray(services) && services.includes('sidebarRight') && services.includes('sidebarRightTabs')) {
      const cleanup = cb({
        sidebarRight: {
          mounted: { getSnapshot: () => 'sid-1' },
          openTabs: {
            getSnapshot: () => [
              { sessionId: 'sid-stale', tabId: 'tab-stale-1', kind: 'forge-mail', contentId: 'page://forge-mail' },
            ],
          },
          isShowingIn: () => false,
          openTab: () => {},
          openTabIn: (sessionId) => (sessionId === 'sid-2' ? 'tab-real-2' : undefined),
          hide: (tabId) => { hiddenTabIds.push(tabId); },
        },
        sidebarRightTabs: { register: () => () => {} },
        slots: runtime.ctx.slots,
      });
      return () => { if (typeof cleanup === 'function') cleanup(); };
    }
    if (Array.isArray(services) && services.includes('layout')) {
      return cb({ layout: { selectPanel: (panelId) => { selectPanelCalls.push(panelId); } } });
    }
    return origInject?.(services, cb);
  };

  exported.apply(runtime.ctx);
  await flush();
  for (const slot of ['sidebar.panellist', 'main', 'settings.section', 'shell.overlay', 'sidebar.right.pane.tab']) {
    runtime.declare(slot);
  }
  const mailStore = runtime.registrations.find((e) => e.name === 'shell.overlay').component({}).children[0].props.store;

  assert.equal(mailStore.openRightPane({ mode: 'read', messageId: 'm_1', folderId: 'inbox' }, 'sid-2'), true);
  assert.deepEqual(selectPanelCalls, [], 'returned TabId confirms adoption without bouncing to main panel');
  assert.equal(mailStore.toggleRightPane('sid-2'), true);
  assert.deepEqual(hiddenTabIds, ['tab-real-2']);

  assert.equal(mailStore.openRightPane({ mode: 'read', messageId: 'm_2', folderId: 'inbox' }, 'sid-stale'), false);
  assert.equal(selectPanelCalls.length, 1, 'undefined return is authoritative even with stale openTabs');

  for (const cleanup of runtime.effects) cleanup();
});

test('P13 anti-bounce: handoffToSession does not bounce back to mail panel when new session is not yet adopted', async () => {
  const { exported, runtime } = loadMailClient();
  const selectPanelCalls = [];
  const origInject = runtime.ctx.inject;
  runtime.ctx.inject = (services, cb) => {
    if (Array.isArray(services) && services.includes('workspaces')) {
      return cb({ workspaces: { activeWorkspaceId: 'ws-mail' } });
    }
    if (Array.isArray(services) && services.includes('uiWorkspace')) {
      return cb({
        uiWorkspace: {
          openWorkspace: async (wsId, beforeOpen) => {
            assert.equal(wsId, 'ws-mail');
            await beforeOpen('sid-new');
            return { sessionId: 'sid-new' };
          },
        },
      });
    }
    if (Array.isArray(services) && services.includes('sidebarRight') && services.includes('sidebarRightTabs')) {
      const cleanup = cb({
        sidebarRight: {
          mounted: { getSnapshot: () => undefined },
          openTab: () => {},
          openTabIn: () => undefined,
        },
        sidebarRightTabs: { register: () => () => {} },
        slots: runtime.ctx.slots,
      });
      return () => { if (typeof cleanup === 'function') cleanup(); };
    }
    if (Array.isArray(services) && services.includes('layout')) {
      return cb({ layout: { selectPanel: (panelId) => { selectPanelCalls.push(panelId); } } });
    }
    return origInject?.(services, cb);
  };

  exported.apply(runtime.ctx);
  await flush();
  for (const slot of ['sidebar.panellist', 'main', 'settings.section', 'shell.overlay', 'sidebar.right.pane.tab']) {
    runtime.declare(slot);
  }
  await flush();
  const mailStore = runtime.registrations.find((e) => e.name === 'shell.overlay').component({}).children[0].props.store;
  const outcome = await mailStore.handoffToSession({
    prompt: '分析这封邮件',
    messageId: 'm_9',
    folderId: 'inbox',
    subject: 'Q4 评审',
    spamState: 'clean',
  });
  assert.equal(outcome, 'session');
  assert.equal(mailStore.getSnapshot().rightPaneTargetBySession?.['sid-new']?.messageId, 'm_9');
  assert.equal(selectPanelCalls.length, 0, 'handoffToSession must not yank the user back to mail workbench');

  assert.equal(mailStore.openRightPane({ mode: 'read', messageId: 'm_9', folderId: 'inbox' }, 'sid-new', { fallbackToMailPanel: false }), false);
  assert.equal(mailStore.getSnapshot().statusMessage, '', 'async adoption scheduling must suppress immediate unavailable toast');

  for (const cleanup of runtime.effects) cleanup();
});

test('async right-pane adoption: openRightPane fallbackToMailPanel=false waits for mounted.subscribe and cancels on teardown', async () => {
  const { exported, runtime } = loadMailClient();
  let mountedSid = 'sid-old';
  const mountedListeners = new Set();
  const openTabCalls = [];
  const origInject = runtime.ctx.inject;
  runtime.ctx.inject = (services, cb) => {
    if (Array.isArray(services) && services.includes('sidebarRight') && services.includes('sidebarRightTabs')) {
      const cleanup = cb({
        sidebarRight: {
          mounted: {
            getSnapshot: () => mountedSid,
            subscribe: (fn) => {
              mountedListeners.add(fn);
              return () => mountedListeners.delete(fn);
            },
          },
          isExpanded: () => openTabCalls.length > 0,
          active: () => (openTabCalls.length > 0 ? { id: 'tab-async', kind: 'forge-mail' } : undefined),
          openTab: (kind) => { openTabCalls.push(kind); },
          openTabIn: () => undefined,
        },
        sidebarRightTabs: { register: () => () => {} },
        slots: runtime.ctx.slots,
      });
      return () => { if (typeof cleanup === 'function') cleanup(); };
    }
    return origInject?.(services, cb);
  };

  exported.apply(runtime.ctx);
  await flush();
  for (const slot of ['sidebar.panellist', 'main', 'settings.section', 'shell.overlay', 'sidebar.right.pane.tab']) {
    runtime.declare(slot);
  }
  const mailStore = runtime.registrations.find((e) => e.name === 'shell.overlay').component({}).children[0].props.store;

  const baseSubs = mountedListeners.size;
  assert.equal(
    mailStore.openRightPane({ mode: 'read', messageId: 'm_async', folderId: 'inbox' }, 'sid-async', { fallbackToMailPanel: false }),
    false,
  );
  assert.equal(mailStore.getSnapshot().statusMessage, '', 'must not emit unavailable toast while waiting for mount');
  assert.equal(mountedListeners.size, baseSubs + 1, 'must subscribe to sidebarRight.mounted');

  // Delayed host adoption switches mounted session to sid-async.
  mountedSid = 'sid-async';
  for (const fn of [...mountedListeners]) fn();
  assert.deepEqual(openTabCalls, ['forge-mail']);
  assert.equal(mailStore.getSnapshot().rightPaneOpenBySession?.['sid-async'], true);
  assert.equal(mountedListeners.size, baseSubs, 'subscription must detach immediately after adoption');

  // Scheduling another pending open and tearing down cancels subscription & timers cleanly.
  assert.equal(
    mailStore.openRightPane({ mode: 'read', messageId: 'm_cancel', folderId: 'inbox' }, 'sid-never', { fallbackToMailPanel: false }),
    false,
  );
  assert.equal(mountedListeners.size, baseSubs + 1);
  for (const cleanup of runtime.effects) cleanup();
  assert.equal(mountedListeners.size, 0, 'teardown must unsubscribe pending right-pane listener');
});

test('MAIL_NOT_BOUND reason=initial keeps localReadOnly active without tearing down resources or looping bootstrap', async () => {
  const email = ['alice', 'corp.example'].join('@');
  let mode = 'local-readonly';
  let bootstrapCalls = 0;
  let teardownCalls = 0;
  const { exported } = loadMailClient({
    fetchImpl: async (url) => {
      const path = String(url);
      if (path.endsWith('/bootstrap')) {
        bootstrapCalls += 1;
        if (mode === 'local-readonly') {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              bound: false,
              localReadOnly: true,
              account: { accountId: 'acc_1', email, displayName: 'Alice' },
              capabilities: {
                supportsSentLookup: false,
                supportsOab: false,
                supportsReadState: false,
                supportsAttachmentDownload: false,
                supportsRecall: false,
              },
              settings: null,
              unreadCount: 2,
              activeDraftCount: 0,
              auth: { state: 'needs-login', email, reason: 'initial', lastVerifiedAt: null },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            bound: true,
            localReadOnly: false,
            account: { accountId: 'acc_1', email, displayName: 'Alice' },
            capabilities: {
              supportsSentLookup: true,
              supportsOab: true,
              supportsReadState: true,
              supportsAttachmentDownload: true,
              supportsRecall: true,
            },
            settings: null,
            unreadCount: 2,
            activeDraftCount: 0,
            auth: { state: 'connected', email, reason: null, lastVerifiedAt: '2027-01-01T00:00:00.000Z' },
          }),
        };
      }
      if (path.endsWith('/send-jobs?activeOnly=1&limit=5')) {
        return {
          ok: false,
          status: 409,
          text: async () => JSON.stringify({
            error: { code: 'MAIL_NOT_BOUND', details: { reason: mode === 'mismatch' ? 'account-mismatch' : 'initial' } },
          }),
        };
      }
      return { ok: true, status: 200, text: async () => '{}' };
    },
  });
  const store = exported.createMailStore('/mail/v1', {
    onResourcesTeardown: () => { teardownCalls += 1; },
  });
  await store.refreshBootstrap();
  assert.equal(bootstrapCalls, 1);
  assert.equal(store.getSnapshot().bootstrap?.localReadOnly, true);

  // Receiving MAIL_NOT_BOUND(reason=initial) in localReadOnly must NOT tear down or re-fetch /bootstrap.
  const r1 = await store.apiFetch('/send-jobs?activeOnly=1&limit=5');
  assert.equal(r1.ok, false);
  await flush();
  assert.equal(store.getSnapshot().bootstrap?.localReadOnly, true);
  assert.equal(teardownCalls, 0);
  assert.equal(bootstrapCalls, 1);

  // Hard unavailable (account-mismatch) still tears down cleanly even from localReadOnly.
  mode = 'mismatch';
  await store.apiFetch('/send-jobs?activeOnly=1&limit=5');
  await flush();
  assert.equal(store.getSnapshot().bootstrap?.localReadOnly, false);
  assert.equal(store.getSnapshot().bootstrap?.auth?.reason, 'account-mismatch');
  assert.equal(teardownCalls, 1);

  // Connected account receiving reason=initial still tears down and refreshes /bootstrap.
  mode = 'bound';
  await store.refreshBootstrap();
  assert.equal(store.getSnapshot().bootstrap?.bound, true);
  const prevBootstraps = bootstrapCalls;
  await store.apiFetch('/send-jobs?activeOnly=1&limit=5');
  await flush();
  assert.equal(teardownCalls, 2);
  assert.ok(bootstrapCalls > prevBootstraps, 'bound -> initial must refresh /bootstrap');
});
