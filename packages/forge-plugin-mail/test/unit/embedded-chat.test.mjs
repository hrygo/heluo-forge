import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const TEST_WS_DIR = ['', 'srv', 'alice', 'Documents', 'xiaoyuan-work', 'xiaoyuan-mail-ws'].join('/');
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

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
      return {
        tagName: String(tagName).toUpperCase(),
        dataset: {},
        textContent: '',
        remove() {
          const index = head.indexOf(this);
          if (index >= 0) head.splice(index, 1);
        },
      };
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

function createFakeReact() {
  let activeCleanups = null;
  const base = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (render) => render,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: (fn) => {
      if (typeof fn !== 'function') return;
      const cleanup = fn();
      if (typeof cleanup === 'function' && Array.isArray(activeCleanups)) {
        activeCleanups.push(cleanup);
      }
    },
    useLayoutEffect: () => {},
    useCallback: (callback) => callback,
    useMemo: (factory) => factory(),
    useId: () => 'fmail-embedded-test-id',
  };
  const proxy = new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key];
      return () => {};
    },
  });
  function mount(component, props = {}) {
    const cleanups = [];
    const prev = activeCleanups;
    activeCleanups = cleanups;
    let element;
    try {
      element = component(props);
    } finally {
      activeCleanups = prev;
    }
    return {
      element,
      unmount() {
        for (const fn of cleanups.splice(0).reverse()) fn();
      },
    };
  }
  return { react: proxy, mount };
}

function loadClient({
  embeddedChatEnabled = true,
  wsStatus = 'ready',
  sessions = [],
  existingLink = null,
} = {}) {
  const source = readFileSync(CLIENT_FILE, 'utf8');
  const doc = makeDocument();
  const { react, mount } = createFakeReact();
  const winListeners = new Map();
  let captured = null;
  let timerSeq = 1;
  const timers = [];

  const registrations = [];
  const declared = new Set();
  const injections = new Map();
  const effects = [];
  const retained = [];
  const released = [];
  const rawRefsBySession = new Map();
  const createdSessions = [];
  const connectedWorkspaces = [];
  const openedInMain = [];
  const editedProjects = [];
  const openWorkspaceCalls = [];
  const fetchCalls = [];
  const activeSessionList = [...sessions];

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    fetchCalls.push({ url: u, method: init.method ?? 'GET', body: init.body });
    const json = (status, data) => ({
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(data),
      json: async () => data,
    });
    if (u.includes('/availability')) return json(200, { visible: true, reachable: true, reason: 'ok' });
    if (u.includes('/bootstrap')) {
      return json(200, {
        visible: true,
        account: { accountId: 'acc_1', email: addr('alice') },
        bound: true,
        auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2027-01-01T00:00:00.000Z' },
        transport: { available: true },
        capabilities: { supportsFolderRole: true, supportsMailWorkspace: true },
        settings: {
          syncIntervalSec: 60,
          oabSyncIntervalSec: 21600,
          undoDelayMs: 4500,
          embeddedChatEnabled,
        },
        sync: { inFlight: false },
      });
    }
    if (u.includes('/workspace/ensure')) {
      return json(200, {
        supported: true,
        status: wsStatus,
        workspaceId: wsStatus === 'ready' ? 'ws_mail' : null,
        title: '小原邮件WS',
        directory: TEST_WS_DIR,
        displayDirectory: '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws',
        defaultDirectory: TEST_WS_DIR,
        directoryAvailable: wsStatus === 'ready',
      });
    }
    if (u.includes('/workspace/sessions?messageId=')) {
      return json(200, { item: existingLink });
    }
    if (u.includes('/workspace/sessions') && (init.method ?? 'GET') === 'POST') {
      return json(201, { item: JSON.parse(String(init.body ?? '{}')) });
    }
    return json(200, {});
  };

  const sandbox = {
    window: {
      __ModuleLoader__: { load(definition) { captured = definition; } },
      addEventListener(type, callback) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type).add(callback);
      },
      removeEventListener(type, callback) {
        winListeners.get(type)?.delete(callback);
      },
    },
    document: doc.document,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout(callback, delay) {
      const id = timerSeq++;
      timers.push({ id, callback, delay, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const timer = timers.find((entry) => entry.id === id);
      if (timer) timer.cleared = true;
    },
    fetch: fetchImpl,
    URL,
    AbortController,
  };
  sandbox.window.window = sandbox.window;

  vm.runInNewContext(source, sandbox, { filename: CLIENT_FILE });
  assert.ok(captured, 'client bundle must call window.__ModuleLoader__.load');
  const exported = captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected browser import: ${name}`);
  });

  const wsSnapshot = {
    items: [
      {
        workspaceId: 'ws_mail',
        title: '小原邮件WS',
        defaultEnvironmentId: 'env_mail',
        sessionIds: activeSessionList.map((s) => s.sessionId),
      },
      {
        workspaceId: 'ws_other',
        title: '代码仓库',
        defaultEnvironmentId: 'env_other',
        sessionIds: ['sid_other'],
      },
    ],
    archivedSessionIds: [],
  };

  const sessionsSvc = {
    retain(sessionId, options) {
      const binding = { ctx: { sessionId }, token: Symbol(`binding:${sessionId}`) };
      const rawRef = {
        sessionId,
        binding,
        ready: Promise.resolve(),
        release() { released.push(sessionId); },
      };
      rawRefsBySession.set(sessionId, rawRef);
      retained.push({ sessionId, options, rawRef });
      return rawRef;
    },
    async create(req) {
      const id = `sid_created_${createdSessions.length + 1}`;
      createdSessions.push({ id, req });
      activeSessionList.push({ sessionId: id, title: '新对话', blank: true });
      wsSnapshot.items[0].sessionIds.push(id);
      return id;
    },
    list: {
      getSnapshot: () => ({
        ids: activeSessionList.map((s) => s.sessionId),
        byId: Object.fromEntries(activeSessionList.map((s) => [s.sessionId, { id: s.sessionId, title: s.title, blank: Boolean(s.blank) }])),
      }),
      subscribe: () => () => {},
    },
  };

  const workspacesSvc = {
    list: {
      getSnapshot: () => wsSnapshot,
      subscribe: () => () => {},
    },
    environments: {
      getSnapshot: () => [{ environmentId: 'env_mail', resources: [{ kind: 'dir', path: TEST_WS_DIR }] }],
      subscribe: () => () => {},
    },
  };

  const uiWorkspaceSvc = {
    async connectWorkspace(wsId) {
      connectedWorkspaces.push(wsId);
      const id = `sid_conn_${connectedWorkspaces.length}`;
      activeSessionList.push({ sessionId: id, title: '新对话', blank: true });
      wsSnapshot.items[0].sessionIds.push(id);
      return id;
    },
    openSession(sid) { openedInMain.push(sid); },
    editProject(wsId) { editedProjects.push(wsId); },
    async openWorkspace(wsId, beforeOpen) {
      openWorkspaceCalls.push(wsId);
      await beforeOpen?.('sid_ext_1');
      return { sessionId: 'sid_ext_1' };
    },
  };

  function declare(name) {
    if (declared.has(name)) return;
    declared.add(name);
    for (const record of [...(injections.get(name) ?? [])]) {
      record.cleanup = record.callback();
    }
  }

  const ctx = {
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
          const idx = list.indexOf(record);
          if (idx >= 0) list.splice(idx, 1);
        };
      },
      register(options, component) {
        registrations.push({ options, component });
        if (options.children) {
          for (const childName of Object.keys(options.children)) declare(childName);
        }
        return () => {
          const idx = registrations.findIndex((r) => r.options === options);
          if (idx >= 0) registrations.splice(idx, 1);
        };
      },
    },
    inject(deps, cb) {
      if (deps.includes('conversation') && deps.includes('sessions')) {
        return cb({ conversation: { input: {} }, sessions: sessionsSvc });
      }
      if (deps.includes('workspaces')) return cb({ workspaces: workspacesSvc });
      if (deps.includes('uiWorkspace')) return cb({ uiWorkspace: uiWorkspaceSvc });
      return undefined;
    },
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === 'function') effects.push(cleanup);
      return () => {};
    },
  };

  function declareAll() {
    for (const name of [
      'sidebar.panellist',
      'main',
      'settings.section',
      'shell.overlay',
      exported.MAIL_EMBEDDED_CONVERSATION_SLOT,
      exported.MAIL_WORKSPACE_MARK_SLOT,
    ]) {
      declare(name);
    }
  }

  return {
    exported,
    ctx,
    mount,
    declareAll,
    registrations,
    retained,
    released,
    rawRefsBySession,
    createdSessions,
    connectedWorkspaces,
    openedInMain,
    editedProjects,
    openWorkspaceCalls,
    fetchCalls,
    cleanup() {
      for (const fn of effects.splice(0).reverse()) fn();
    },
  };
}

async function flush() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

function mountMain(h) {
  const mainReg = h.registrations.find((r) => r.options.name === 'main' && r.options.key === h.exported.MAIN_PANEL_KEY);
  assert.ok(mainReg, 'main slot must be registered');
  const mounted = h.mount(mainReg.component, {
    usePanelInfo: (sel) => sel({ activePanelId: h.exported.MAIN_PANEL_KEY }),
    SessionProvider: ({ children }) => children,
    renderSlot: () => null,
  });
  const appProps = mounted.element.children[0].props;
  return { mounted, mainReg, store: appProps.store, bridge: appProps.embeddedChatBridge };
}

test('embedded chat slot declares child on main, renders conversation.content variant=embedded, and resets host provider readiness on unmount', async () => {
  const h = loadClient({
    sessions: [{ sessionId: 'sid_mail_1', title: 'Q4 结论', blank: false }],
  });
  try {
    h.exported.apply(h.ctx);
    await flush();
    h.declareAll();
    await flush();

    const { mounted, mainReg, bridge } = mountMain(h);
    assert.deepEqual(JSON.parse(JSON.stringify(mainReg.options.children)), {
      [h.exported.MAIL_EMBEDDED_CONVERSATION_SLOT]: { kind: 'single', scope: 'session' },
    });
    assert.equal(bridge.isAvailable(), true);

    const embeddedReg = h.registrations.find((r) => r.options.name === h.exported.MAIL_EMBEDDED_CONVERSATION_SLOT);
    assert.ok(embeddedReg, 'forge.mail.embedded.conversation must be registered');
    const calls = [];
    const el = embeddedReg.component({
      sessionId: 'sid_mail_1',
      headline: '围绕「Q4」开始对话',
      useSession: (sel) => sel({ blank: false, awaitingFirstTurn: false, running: false, promptAttempted: false, openState: 'open' }),
      useConversation: (sel) => sel({ activeTargets: { size: 0 } }),
      useSessions: (sel) => sel({ byId: { sid_mail_1: { blank: false } } }),
      renderFactorySlot: (name, input, opts) => {
        calls.push({ name, input, opts });
        return null;
      },
    });
    assert.ok(el);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, 'conversation.content');
    assert.equal(calls[0].input.variant, 'embedded');
    assert.equal(calls[0].input.phase, 'active');

    // Unmounting MailMain must unconditionally reset embeddedHostProvidersReady = false.
    mounted.unmount();
    assert.equal(bridge.isAvailable(), false);
  } finally {
    h.cleanup();
  }
});

test('retainSession preserves exact raw SessionReference with .binding and release is idempotent', async () => {
  const h = loadClient({
    sessions: [{ sessionId: 'sid_mail_1', title: 'Q4 结论', blank: false }],
  });
  try {
    h.exported.apply(h.ctx);
    await flush();
    h.declareAll();
    await flush();

    const { bridge } = mountMain(h);
    const ref1 = bridge.retainSession('sid_mail_1');
    const raw = h.rawRefsBySession.get('sid_mail_1');
    assert.equal(ref1, raw, 'retainSession must return exact raw SessionReference without wrapping');
    assert.equal(ref1.binding, raw.binding, 'raw .binding identity must be preserved verbatim');
    assert.equal(bridge.retainSession('sid_mail_1'), raw, 'repeat retain on same active session reuses raw handle');
    assert.equal(h.retained.length, 1);

    bridge.releaseActiveSession(ref1);
    bridge.releaseActiveSession(ref1);
    assert.deepEqual(h.released, ['sid_mail_1'], 'release must execute exactly once');

    // After release, retaining again fetches a fresh raw reference.
    const ref2 = bridge.retainSession('sid_mail_1');
    assert.notEqual(ref2, ref1);
    assert.equal(ref2, h.rawRefsBySession.get('sid_mail_1'));
    assert.equal(h.retained.length, 2);
  } finally {
    h.cleanup();
  }
});

test('handoffToSession resumes linked session in embedded pane, forceNewSession calls sessions.create, deleted_by_user enters recovery, and disabled falls back to openWorkspace', async () => {
  // (1) Resumes existing linked session inside mail panel.
  {
    const h = loadClient({
      embeddedChatEnabled: true,
      wsStatus: 'ready',
      sessions: [{ sessionId: 'sid_linked_9', title: '旧讨论', blank: false }],
      existingLink: {
        messageId: 'm_9',
        sessionId: 'sid_linked_9',
        workspaceId: 'ws_mail',
        subjectSnapshot: 'Q4',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    });
    try {
      h.exported.apply(h.ctx);
      await flush();
      h.declareAll();
      await flush();

      const { store } = mountMain(h);
      assert.equal(store.editMailWorkspaceProject('ws_mail'), true);
      assert.deepEqual(h.editedProjects, ['ws_mail']);

      const outcome = await store.handoffToSession({
        prompt: '请延续刚才的分析',
        messageId: 'm_9',
        folderId: 'inbox',
        subject: 'Q4',
        spamState: 'clean',
      });
      assert.equal(outcome, 'embedded');
      const embedded = store.getSnapshot().embeddedChat;
      assert.equal(embedded.open, true);
      assert.equal(embedded.status, 'ready');
      assert.equal(embedded.resumed, true);
      assert.equal(embedded.sessionId, 'sid_linked_9');
      assert.equal(h.createdSessions.length, 0);
      assert.equal(h.connectedWorkspaces.length, 0);
    } finally {
      h.cleanup();
    }
  }

  // (2) forceNewSession bypasses existingLink and calls sessions.create({ workspaceId: 'ws_mail' }).
  {
    const h = loadClient({
      embeddedChatEnabled: true,
      wsStatus: 'ready',
      sessions: [{ sessionId: 'sid_linked_9', title: '旧讨论', blank: false }],
      existingLink: {
        messageId: 'm_9',
        sessionId: 'sid_linked_9',
        workspaceId: 'ws_mail',
        subjectSnapshot: 'Q4',
        updatedAt: '2027-01-01T00:00:00.000Z',
      },
    });
    try {
      h.exported.apply(h.ctx);
      await flush();
      h.declareAll();
      await flush();

      const { store } = mountMain(h);
      const outcome = await store.handoffToSession({
        prompt: '另起一个新对话',
        messageId: 'm_9',
        folderId: 'inbox',
        subject: 'Q4',
        spamState: 'clean',
        forceNewSession: true,
      });
      assert.equal(outcome, 'embedded');
      assert.equal(h.createdSessions.length, 1);
      assert.deepEqual(JSON.parse(JSON.stringify(h.createdSessions[0].req)), { workspaceId: 'ws_mail' });
      const embedded = store.getSnapshot().embeddedChat;
      assert.equal(embedded.resumed, false);
      assert.equal(embedded.sessionId, 'sid_created_1');
    } finally {
      h.cleanup();
    }
  }

  // (3) deleted_by_user enters recovery state without auto-recreate.
  {
    const h = loadClient({ embeddedChatEnabled: true, wsStatus: 'deleted_by_user' });
    try {
      h.exported.apply(h.ctx);
      await flush();
      h.declareAll();
      await flush();

      const { store } = mountMain(h);
      const outcome = await store.handoffToSession({
        prompt: '请总结要点',
        messageId: 'm_11',
        folderId: 'inbox',
        subject: '周报',
        spamState: 'clean',
      });
      assert.equal(outcome, 'embedded');
      const embedded = store.getSnapshot().embeddedChat;
      assert.equal(embedded.open, true);
      assert.equal(embedded.status, 'recovery');
      assert.equal(embedded.sessionId, null);
      assert.equal(h.fetchCalls.some((c) => c.url.includes('/workspace/recreate')), false);
    } finally {
      h.cleanup();
    }
  }

  // (4) When embeddedChatEnabled is false, handoffToSession targets 小原邮件WS via openWorkspace.
  {
    const h = loadClient({ embeddedChatEnabled: false, wsStatus: 'ready' });
    try {
      h.exported.apply(h.ctx);
      await flush();
      h.declareAll();
      await flush();

      const { store } = mountMain(h);
      const outcome = await store.handoffToSession({
        prompt: '请总结要点',
        messageId: 'm_10',
        folderId: 'inbox',
        subject: '周报',
        spamState: 'clean',
      });
      assert.equal(outcome, 'session');
      assert.deepEqual(h.openWorkspaceCalls, ['ws_mail']);
    } finally {
      h.cleanup();
    }
  }
});

test('IAM sign-out immediately releases retained SessionReference once and clears embeddedChat', async () => {
  const h = loadClient({
    sessions: [{ sessionId: 'sid_mail_1', title: 'Q4 结论', blank: false }],
  });
  try {
    h.exported.apply(h.ctx);
    await flush();
    h.declareAll();
    await flush();

    const { store, bridge } = mountMain(h);
    const ref = bridge.retainSession('sid_mail_1');
    store.setEmbeddedChatState({
      open: true,
      sessionId: 'sid_mail_1',
      workspaceId: 'ws_mail',
      status: 'ready',
    });
    assert.equal(store.getSnapshot().embeddedChat.open, true);

    store.handleIamStateChange({ signedIn: false, principalKey: null });
    assert.deepEqual(h.released, ['sid_mail_1']);
    assert.equal(store.getSnapshot().iamDenied, true);
    assert.equal(store.getSnapshot().embeddedChat.open, false);
    assert.equal(store.getSnapshot().embeddedChat.sessionId, null);

    // Subsequent pane cleanup calling releaseActiveSession(ref) must not double-release.
    bridge.releaseActiveSession(ref);
    assert.deepEqual(h.released, ['sid_mail_1']);
  } finally {
    h.cleanup();
  }
});

test('WorkspaceMarkEntry returns icon only for 小原邮件WS sessions and null for other workspaces', async () => {
  const h = loadClient({
    sessions: [{ sessionId: 'sid_mail_1', title: 'Q4 结论', blank: false }],
  });
  try {
    h.exported.apply(h.ctx);
    await flush();
    h.declareAll();
    await flush();

    const { store } = mountMain(h);
    await store.ensureMailWorkspace();
    const markReg = h.registrations.find((r) => r.options.name === h.exported.MAIL_WORKSPACE_MARK_SLOT);
    assert.ok(markReg, 'conversation.hero.workspace.mark must be registered');

    const mailOut = h.mount(markReg.component, { sessionId: 'sid_mail_1' });
    assert.ok(mailOut.element, '小原邮件WS session must render workspace mark');
    assert.equal(mailOut.element.props.className, 'fmail-ws-mark');

    const otherOut = h.mount(markReg.component, { sessionId: 'sid_other' });
    assert.equal(otherOut.element, null, 'other workspace sessions must not render mail workspace mark');
  } finally {
    h.cleanup();
  }
});

test('MailEmbeddedChatPane UI enforces zero engineering jargon in employee-facing copy', () => {
  const paneSrc = readFileSync(join(PKG_ROOT, 'src/ui/MailEmbeddedChatPane.tsx'), 'utf8');
  // Strip `bridge.connectWorkspace(...)` identifier calls; forbid jargon anywhere else in source/copy.
  const copySurface = paneSrc.replaceAll('bridge.connectWorkspace', '');
  for (const forbidden of [
    'conversation.content',
    'connectWorkspace',
    'workspaceRegistry',
    'SQLite',
    'fail-closed',
    'spam_state',
    'P13',
    'R7',
  ]) {
    assert.equal(copySurface.includes(forbidden), false, `MailEmbeddedChatPane must not expose ${forbidden}`);
  }
  assert.match(paneSrc, /仅生成草稿建议，发信须由你确认/u);
  assert.match(paneSrc, /重新创建并绑定小原邮件工作区/u);
});

test('Settings.tsx includes default workspace card, live rename hint, directory actions, toggle, and deletion recovery CTA', () => {
  const settingsSrc = readFileSync(join(PKG_ROOT, 'src/ui/Settings.tsx'), 'utf8');
  assert.match(settingsSrc, /小原邮件默认工作区/u);
  assert.match(settingsSrc, /可在左侧栏自由改名，系统不会强行覆盖你的名称/u);
  assert.match(settingsSrc, /~\/Documents\/xiaoyuan-work\/xiaoyuan-mail-ws/u);
  assert.match(settingsSrc, /打开目录/u);
  assert.match(settingsSrc, /更改目录/u);
  assert.match(settingsSrc, /点击「小原」时在当前页面展开对话栏/u);
  assert.match(settingsSrc, /重新创建并绑定小原邮件工作区/u);
});

test('MailEmbeddedChatPane narrow drawer (<=920px) with bridge exposes dialog role, 全屏 and 收起 actions', async () => {
  const source = readFileSync(CLIENT_FILE, 'utf8');
  const doc = makeDocument();
  const winListeners = new Map();
  let captured = null;
  const roCallbacks = [];

  class MockResizeObserver {
    constructor(cb) { this.cb = cb; roCallbacks.push(cb); }
    observe() { this.cb(); }
    disconnect() {}
  }

  const sandbox = {
    window: {
      innerWidth: 1280,
      __ModuleLoader__: { load(definition) { captured = definition; } },
      addEventListener(type, callback) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type).add(callback);
      },
      removeEventListener(type, callback) {
        winListeners.get(type)?.delete(callback);
      },
    },
    document: doc.document,
    ResizeObserver: MockResizeObserver,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) }),
    URL,
    AbortController,
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(source, sandbox, { filename: CLIENT_FILE });
  const exported = captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected module: ${name}`);
  });

  const openedInMain = [];
  const rightPaneCalls = [];
  let closeCalls = 0;
  let releasedCount = 0;
  let rootWidth = 820;

  const snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: null,
    statusMessage: '',
    statusNonce: 0,
    toastItem: null,
    syncInFlight: false,
    quickOverlayOpen: false,
    pendingNavigation: null,
    embeddedChat: {
      open: true,
      sessionId: 'sid_narrow_1',
      workspaceId: 'ws_mail',
      workspaceTitle: '小原邮件WS',
      linkedMessageId: 'm_99',
      linkedFolderId: 'inbox',
      linkedSubject: '窄屏抽屉测试',
      pendingPrompt: null,
      pendingShortPrompt: null,
      pendingReference: null,
      pendingPromptNonce: 0,
      resumed: false,
      status: 'ready',
      error: null,
    },
    mailWorkspace: {
      supported: true,
      status: 'ready',
      workspaceId: 'ws_mail',
      title: '小原邮件WS',
      directory: TEST_WS_DIR,
      displayDirectory: '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws',
      defaultDirectory: TEST_WS_DIR,
      directoryAvailable: true,
    },
  };

  const store = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    announce() {},
    closeEmbeddedChat() { closeCalls += 1; },
    openRightPane(target, sid, opts) { rightPaneCalls.push({ target, sid, opts }); return true; },
    setEmbeddedChatState() {},
    updateEmbeddedLinkedContext() {},
    clearEmbeddedLinkedContext() {},
  };

  const bridge = {
    getWorkspaceMeta: () => ({ id: 'ws_mail', title: '小原邮件WS' }),
    listWorkspaceSessions: () => [{ sessionId: 'sid_narrow_1', title: '窄屏会话', running: false }],
    subscribeWorkspaceSessions: () => () => {},
    retainSession: (sid) => ({ sessionId: sid, binding: {}, release() { releasedCount += 1; } }),
    releaseActiveSession(ref) { ref.release(); },
    createSession: async () => 'sid_new',
    fillSessionDraft: async () => 'draft',
    openInMain(sid) { openedInMain.push(sid); return true; },
    connectWorkspace: async () => 'sid_narrow_1',
    editWorkspace: () => true,
  };

  const SessionProvider = ({ children }) => React.createElement('div', { 'data-testid': 'mock-session-provider' }, children);
  const renderSlot = () => React.createElement('div', { 'data-testid': 'mock-embedded-slot' });

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      React.createElement(exported.MailEmbeddedChatPane, {
        store,
        bridge,
        SessionProvider,
        renderSlot,
      }),
      {
        createNodeMock(element) {
          if (element.type === 'aside') {
            return {
              closest(sel) {
                if (sel === '.fmail-root') {
                  return { getBoundingClientRect: () => ({ width: rootWidth }) };
                }
                return null;
              },
            };
          }
          return { focus() {}, contains: () => false, setPointerCapture() {} };
        },
      },
    );
  });

  try {
    const pane = renderer.root.findByProps({ 'data-testid': 'fmail-embedded-chat-pane' });
    assert.equal(pane.props['data-narrow'], 'true');
    assert.equal(pane.props.role, 'dialog');
    assert.equal(pane.props['aria-modal'], 'true');

    const treeText = (node) => {
      if (node === null || node === undefined || typeof node === 'boolean') return '';
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(treeText).join('');
      return Array.isArray(node.children) ? node.children.map(treeText).join('') : '';
    };
    const openMainBtn = renderer.root.findByProps({ 'data-testid': 'fmail-embedded-open-main' });
    const closeBtn = renderer.root.findByProps({ 'data-testid': 'fmail-embedded-close' });
    assert.ok(treeText(openMainBtn).includes('全屏'));
    assert.ok(treeText(closeBtn).includes('收起'));

    await act(async () => { openMainBtn.props.onClick(); });
    assert.deepEqual(openedInMain, ['sid_narrow_1']);
    assert.deepEqual(JSON.parse(JSON.stringify(rightPaneCalls)), [{
      target: { mode: 'read', messageId: 'm_99', folderId: 'inbox' },
      sid: 'sid_narrow_1',
      opts: { fallbackToMailPanel: false },
    }]);

    await act(async () => { closeBtn.props.onClick(); });
    assert.equal(closeCalls, 1);

    // Resize back to wide (>920px) removes narrow dialog role.
    rootWidth = 1100;
    await act(async () => {
      for (const cb of roCallbacks) cb();
    });
    const widePane = renderer.root.findByProps({ 'data-testid': 'fmail-embedded-chat-pane' });
    assert.equal(widePane.props['data-narrow'], undefined);
    assert.equal(widePane.props.role, undefined);
    assert.equal(widePane.props['aria-modal'], undefined);
  } finally {
    await act(async () => { renderer?.unmount(); });
  }
  assert.ok(releasedCount >= 1);
});

test('Stitch F28/F30 UI alignment regressions: topbar no-drag descendants, ref chip clamping, compact assistant actions, capsule suppression, input-dock starters, and footer shrink guard', async () => {
  const layoutCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/layout.css'), 'utf8');
  const capsuleCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/capsule-overlay.css'), 'utf8');
  const chatCardsCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/chat-cards.css'), 'utf8');

  // 1. Topbar button descendants stay no-drag and button text cannot flicker I-beam.
  assert.match(layoutCss, /\.fmail-topbar button,\s*\.fmail-topbar button \*,[\s\S]*?-webkit-app-region:\s*no-drag;/u);
  assert.match(layoutCss, /\.fmail-btn\s*\{[^}]*user-select:\s*none;/su);

  // 2. Reference chip never overflows narrow user bubbles.
  assert.match(capsuleCss, /\.fmail-user-ref-chip\s*\{[^}]*max-width:\s*min\(280px,\s*100%\);[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;/su);
  assert.match(capsuleCss, /\.fmail-user-ref-chip\s*>\s*svg\s*\{[^}]*flex-shrink:\s*0;/su);

  // 3. Assistant actions stay single-row and support compact embedded mode.
  assert.match(chatCardsCss, /\.fmail-assistant-actions\s*\{[^}]*flex-wrap:\s*nowrap;/su);
  assert.match(chatCardsCss, /\.fmail-assistant-actions\[data-compact="true"\]\s*\{[^}]*gap:\s*4px;/su);

  // 4. Embedded chat header/context/starters/foot-hint never shrink-clip, slot-wrap uses flex: 1 1 0%.
  assert.match(layoutCss, /\.fmail-embedded-chat-header\s*\{[^}]*flex-shrink:\s*0;/su);
  assert.match(layoutCss, /\.fmail-embedded-chat-context\s*\{[^}]*flex-shrink:\s*0;/su);
  assert.match(layoutCss, /\.fmail-embedded-chat-foot-hint\s*\{[^}]*flex-shrink:\s*0;/su);
  assert.match(layoutCss, /\.fmail-embedded-chat-slot-wrap,\s*\.fmail-embedded-conversation-slot\s*\{[^}]*flex:\s*1 1 0%;/su);
  assert.match(layoutCss, /\.fmail-embedded-chat-header\s+\.fmail-btn-icon\.fmail-btn-toolbar\.fmail-btn-compact\s*\{[^}]*width:\s*28px;/su);

  // 5. Runtime behavior via compiled lib/client.js.
  const source = readFileSync(CLIENT_FILE, 'utf8');
  const doc = makeDocument();
  let captured = null;
  const sandbox = {
    window: {
      innerWidth: 1280,
      __ModuleLoader__: { load(definition) { captured = definition; } },
      addEventListener() {},
      removeEventListener() {},
    },
    document: doc.document,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) }),
    URL,
    AbortController,
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(source, sandbox, { filename: CLIENT_FILE });
  const exported = captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected module: ${name}`);
  });

  const treeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(treeText).join('');
    return Array.isArray(node.children) ? node.children.map(treeText).join('') : '';
  };

  const embeddedPatches = [];
  let snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    inputDockMounted: true,
    bootstrap: {
      auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
      unreadCount: 3,
      activeDraftCount: 0,
      legacyConflict: { detected: false, pluginId: null },
    },
    statusMessage: '',
    statusNonce: 0,
    toastItem: null,
    syncInFlight: false,
    quickOverlayOpen: false,
    pendingNavigation: null,
    embeddedChat: {
      open: true,
      sessionId: 'sid_emb_1',
      workspaceId: 'ws_mail',
      workspaceTitle: '小原邮件工作区',
      linkedMessageId: 'm_42',
      linkedFolderId: 'inbox',
      linkedSubject: '移动APP性能月报',
      pendingPrompt: null,
      pendingShortPrompt: null,
      pendingReference: null,
      pendingPromptNonce: 0,
      resumed: false,
      sessionBlank: false,
      status: 'ready',
      error: null,
    },
    mailWorkspace: {
      supported: true,
      status: 'ready',
      workspaceId: 'ws_mail',
      title: '小原邮件工作区',
      directory: TEST_WS_DIR,
      displayDirectory: '~/Documents/xiaoyuan-work/xiaoyuan-mail-ws',
      defaultDirectory: TEST_WS_DIR,
      directoryAvailable: true,
    },
  };
  const listeners = new Set();
  const store = {
    getSnapshot: () => snap,
    subscribe: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    announce() {},
    setInputDockMounted() {},
    closeEmbeddedChat() {},
    clearEmbeddedLinkedContext() {},
    updateEmbeddedLinkedContext() {},
    setEmbeddedChatState(patch) {
      embeddedPatches.push(patch);
      snap = { ...snap, embeddedChat: { ...snap.embeddedChat, ...patch } };
      for (const cb of listeners) cb();
    },
    resolveAssistantTurnText: () => ({ text: '建议回复正文', isMailRelated: true }),
    apiFetch: async () => ({ ok: true, data: {} }),
    refreshBootstrap: async () => {},
  };

  // 5a. ComposerCapsule hidden in active embedded session, visible in main chat.
  let embCapsuleR;
  await act(async () => {
    embCapsuleR = TestRenderer.create(React.createElement(exported.ComposerCapsule, { store, sessionId: 'sid_emb_1' }));
  });
  assert.equal(embCapsuleR.toJSON(), null, 'ComposerCapsule must hide inside active embedded mail chat session');
  await act(async () => { embCapsuleR.unmount(); });

  let mainCapsuleR;
  await act(async () => {
    mainCapsuleR = TestRenderer.create(React.createElement(exported.ComposerCapsule, { store, sessionId: 'sid_main_1' }));
  });
  assert.ok(mainCapsuleR.root.findByProps({ 'data-testid': 'fmail-composer-capsule' }), 'ComposerCapsule must stay visible in main chat');
  await act(async () => { mainCapsuleR.unmount(); });

  // 5b. MailAssistantActions compact in embedded chat, full in main chat.
  let embActR;
  await act(async () => {
    embActR = TestRenderer.create(React.createElement(exported.MailAssistantActions, {
      store,
      sessionId: 'sid_emb_1',
      turnText: '建议回复正文',
      isMailTurn: true,
    }));
  });
  const embActRoot = embActR.root.findByProps({ 'data-testid': 'fmail-assistant-actions' });
  assert.equal(embActRoot.props['data-compact'], 'true');
  assert.equal(treeText(embActRoot).includes('写草稿'), true);
  assert.equal(treeText(embActRoot).includes('存知识'), true);
  const embBtns = embActRoot.findAllByType('button');
  assert.equal(embBtns[0].props['aria-label'], '写入回复草稿');
  assert.equal(embBtns[1].props['aria-label'], '沉淀为知识');
  await act(async () => { embActR.unmount(); });

  let mainActR;
  await act(async () => {
    mainActR = TestRenderer.create(React.createElement(exported.MailAssistantActions, {
      store,
      sessionId: 'sid_main_1',
      turnText: '建议回复正文',
      isMailTurn: true,
    }));
  });
  const mainActRoot = mainActR.root.findByProps({ 'data-testid': 'fmail-assistant-actions' });
  assert.equal(mainActRoot.props['data-compact'], undefined);
  assert.equal(treeText(mainActRoot).includes('写入回复草稿'), true);
  assert.equal(treeText(mainActRoot).includes('沉淀为知识'), true);
  await act(async () => { mainActR.unmount(); });

  // 5c. MailInputDock renders quick starter pills above composer in linked non-blank embedded session.
  let dockR;
  await act(async () => {
    dockR = TestRenderer.create(React.createElement(exported.MailInputDock, { store, sessionId: 'sid_emb_1' }));
  });
  const startersBar = dockR.root.findByProps({ 'data-testid': 'fmail-input-dock-starters' });
  const starterText = treeText(startersBar);
  assert.ok(starterText.includes('总结要点') && starterText.includes('起草回复') && starterText.includes('提取待办'));
  const draftBtn = startersBar.findAllByType('button').find((b) => treeText(b) === '起草回复');
  await act(async () => { draftBtn.props.onClick(); });
  const lastPatch = embeddedPatches.at(-1);
  assert.ok(lastPatch && lastPatch.pendingPromptNonce > 0);
  assert.equal(lastPatch.pendingReference?.ref, 'forge-mail:msg:m_42');
  assert.ok(String(lastPatch.pendingPrompt).includes('@[移动APP性能月报](forge-mail:msg:m_42)'));
  await act(async () => { dockR.unmount(); });

  // 5d. MailEmbeddedChatPane suppresses duplicate bottom chips when inputDockMounted=true, keeps fallback when false,
  //     and renders lightweight toolbar header buttons + compact "取消" context action.
  const bridge = {
    getWorkspaceMeta: () => ({ id: 'ws_mail', title: '小原邮件工作区' }),
    listWorkspaceSessions: () => [{ sessionId: 'sid_emb_1', title: '性能月报', blank: false, running: false }],
    subscribeWorkspaceSessions: () => () => {},
    retainSession: (sid) => ({ sessionId: sid, binding: {}, release() {} }),
    releaseActiveSession(ref) { ref.release(); },
    createSession: async () => 'sid_new',
    fillSessionDraft: async () => 'draft',
    openInMain: () => true,
    connectWorkspace: async () => 'sid_emb_1',
    editWorkspace: () => true,
  };
  const SessionProvider = ({ children }) => React.createElement('div', null, children);
  const renderSlot = () => React.createElement('div', { 'data-testid': 'mock-embedded-slot' });

  let paneDockedR;
  await act(async () => {
    paneDockedR = TestRenderer.create(React.createElement(exported.MailEmbeddedChatPane, {
      store, bridge, SessionProvider, renderSlot,
    }));
  });
  assert.equal(
    paneDockedR.root.findAllByProps({ className: 'fmail-embedded-chat-starters fmail-embedded-chat-anchored-chips' }).length,
    0,
    'bottom anchored chips must be suppressed when inputDockMounted=true',
  );
  const headerCloseBtn = paneDockedR.root.findByProps({ 'data-testid': 'fmail-embedded-close' });
  assert.ok(headerCloseBtn.props.className.includes('fmail-btn-toolbar'), 'header actions must use lightweight toolbar style');
  const ctxBar = paneDockedR.root.findByProps({ 'data-testid': 'fmail-embedded-context-bar' });
  const unlinkBtn = ctxBar.findAllByType('button').find((b) => b.props['aria-label'] === '取消关联当前邮件');
  assert.equal(treeText(unlinkBtn), '取消');
  await act(async () => { paneDockedR.unmount(); });

  snap = { ...snap, inputDockMounted: false };
  let paneFallbackR;
  await act(async () => {
    paneFallbackR = TestRenderer.create(React.createElement(exported.MailEmbeddedChatPane, {
      store, bridge, SessionProvider, renderSlot,
    }));
  });
  assert.equal(
    paneFallbackR.root.findAllByProps({ className: 'fmail-embedded-chat-starters fmail-embedded-chat-anchored-chips' }).length,
    1,
    'bottom anchored chips fallback must remain when inputDockMounted=false',
  );
  await act(async () => { paneFallbackR.unmount(); });
});
