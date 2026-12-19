import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { createMailPanelBridge } from '../mail-panel-bridge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOST_DIR = dirname(HERE);
const ORIGIN = ['https', '://workspace.corp.example'].join('');

function loadClientModule() {
  const source = readFileSync(join(HOST_DIR, 'client.js'), 'utf8');
  let loadedDef = null;
  const fakeReact = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: (_sub, get) => get(),
  };
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) {
          loadedDef = def;
        },
      },
      location: { origin: ORIGIN },
    },
    URLSearchParams,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(source, sandbox, { filename: 'coremail-host/client.js' });
  const mod = loadedDef.factory(() => fakeReact);
  return mod;
}

function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/^\s*\/\/.*$/gmu, '');
}

test('T-17 static scan: zero auto-send calls and zero innerHTML in production coremail-host source', () => {
  for (const file of ['client.js', 'mail-panel-bridge.mjs']) {
    const raw = readFileSync(join(HOST_DIR, file), 'utf8');
    const stripped = stripComments(raw);
    assert.equal(/\.(?:submit|requestSubmit)\s*\(/u.test(stripped), false, `${file} must not call submit/requestSubmit`);
    assert.equal(/conversation\.send\s*\(/u.test(stripped), false, `${file} must not call conversation.send`);
    assert.equal(/KeyboardEvent[^;]*Enter/u.test(stripped), false, `${file} must not dispatch synthetic Enter`);
    assert.equal(/innerHTML|dangerouslySetInnerHTML/u.test(stripped), false, `${file} must not use innerHTML`);
  }
});

test('T-17 runtime: valid handoffToAgent acks, switches panel, writes draft without auto-send, and returns to mail', async () => {
  const mod = loadClientModule();
  const posted = [];
  const iframeWindow = { postMessage: (msg, origin) => posted.push({ msg, origin }) };
  const panelCalls = [];
  const navCalls = [];
  let draftValue = '';
  let persistCalls = 0;
  let focusCalls = 0;
  let autoSendCalls = 0;

  const face = {
    getDraft: () => draftValue,
    setDraft: (v) => { draftValue = v; },
    persistDraft: () => { persistCalls += 1; },
    focus: () => { focusCalls += 1; },
    submit: () => { autoSendCalls += 1; },
    requestSubmit: () => { autoSendCalls += 1; },
    notify: () => {},
  };

  const controller = mod.__createAgentHandoffController({
    getIframeWindow: () => iframeWindow,
    getTargetOrigin: () => ORIGIN,
    isActive: () => true,
    layout: { selectPanel: (id) => panelCalls.push(id) },
    sidebarRight: { mounted: { getSnapshot: () => 'sess-1', subscribe: () => () => {} } },
    sessions: { binding: () => ({ ctx: { id: 'ctx-1' } }) },
    conversation: {
      send: () => { autoSendCalls += 1; },
      input: { for: () => face },
    },
    bridge: { navigateToMail: (arg) => navCalls.push(arg) },
  });

  const handled = controller.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: {
      protocol: 'heluo-dsh-mail/v1',
      type: 'handoffToAgent',
      requestId: 'req-1',
      sourceKind: 'email',
      prompt: '请总结这封邮件',
      meta: { title: '季度总结', emailId: 42 },
    },
  });
  assert.equal(handled, true);

  await new Promise((r) => setTimeout(r, 30));

  assert.equal(posted[0].origin, ORIGIN);
  assert.deepEqual(structuredClone(posted[0].msg), {
    protocol: 'heluo-dsh-mail/v1',
    type: 'handoffToAgentAck',
    requestId: 'req-1',
    status: 'accepted',
  });
  assert.deepEqual(panelCalls, [null]);
  assert.equal(draftValue, '请总结这封邮件');
  assert.equal(persistCalls, 1);
  assert.equal(focusCalls, 1);
  assert.equal(autoSendCalls, 0);
  assert.deepEqual(structuredClone(posted[1].msg), {
    protocol: 'heluo-dsh-mail/v1',
    type: 'handoffToAgentResult',
    requestId: 'req-1',
    ok: true,
    delivery: 'draft',
    mode: 'replace',
  });

  const toast = controller.getOverlaySnapshot();
  assert.equal(toast.kind, 'toast');
  toast.onReturnToMail();
  assert.deepEqual(panelCalls, [null, 'coremail-host']);
  assert.deepEqual(structuredClone(navCalls), [{ emailId: 42 }]);

  controller.dispose();
});

test('T-18: non-empty & unreadable draft confirmations, async mount wait, and single sessions.create', async () => {
  const mod = loadClientModule();
  const posted = [];
  const iframeWindow = { postMessage: (msg, origin) => posted.push({ msg, origin }) };
  let draftValue = '原有草稿';
  const mountListeners = new Set();
  let mountedSession = 'sess-1';
  let sessionCreateCount = 0;

  const face = {
    getDraft: () => draftValue,
    setDraft: (v) => { draftValue = v; },
    persistDraft: () => {},
    focus: () => {},
  };

  const controller = mod.__createAgentHandoffController({
    getIframeWindow: () => iframeWindow,
    getTargetOrigin: () => ORIGIN,
    isActive: () => true,
    layout: { selectPanel: () => {} },
    sidebarRight: {
      mounted: {
        getSnapshot: () => mountedSession,
        subscribe: (fn) => {
          mountListeners.add(fn);
          return () => mountListeners.delete(fn);
        },
      },
    },
    sessions: {
      binding: () => ({ ctx: {} }),
      create: async () => {
        sessionCreateCount += 1;
        mountedSession = 'sess-created';
        for (const fn of mountListeners) fn();
      },
    },
    conversation: { input: { for: () => face } },
  });

  // 1. Append to existing draft
  controller.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: {
      protocol: 'heluo-dsh-mail/v1',
      type: 'handoffToAgent',
      requestId: 'req-append',
      sourceKind: 'thread',
      prompt: '新增指令',
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(posted[0].msg.status, 'awaiting_confirmation');
  const confirm = controller.getOverlaySnapshot();
  assert.equal(confirm.kind, 'confirm');
  assert.equal(confirm.canReadDraft, true);
  assert.equal(confirm.canAppendDraft, true);
  confirm.onChoose('append');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(draftValue, '原有草稿\n\n新增指令');

  // 2. Unreadable draft disables append
  posted.length = 0;
  const unreadableFace = { setDraft: (v) => { draftValue = v; } };
  const c2 = mod.__createAgentHandoffController({
    getIframeWindow: () => iframeWindow,
    getTargetOrigin: () => ORIGIN,
    isActive: () => true,
    layout: { selectPanel: () => {} },
    sidebarRight: { mounted: { getSnapshot: () => 's1', subscribe: () => () => {} } },
    sessions: { binding: () => ({ ctx: {} }) },
    conversation: { input: { for: () => unreadableFace } },
  });
  c2.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: {
      protocol: 'heluo-dsh-mail/v1',
      type: 'handoffToAgent',
      requestId: 'req-unread',
      sourceKind: 'email',
      prompt: '覆盖内容',
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  const c2Confirm = c2.getOverlaySnapshot();
  assert.equal(c2Confirm.canReadDraft, false);
  assert.equal(c2Confirm.canAppendDraft, false);
  c2Confirm.onChoose('cancel');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(posted.at(-1).msg.delivery, 'cancelled');

  // 3. Delayed mount + single sessions.create
  mountedSession = null;
  const c3 = mod.__createAgentHandoffController({
    getIframeWindow: () => iframeWindow,
    getTargetOrigin: () => ORIGIN,
    isActive: () => true,
    layout: { selectPanel: () => {} },
    sidebarRight: {
      mounted: {
        getSnapshot: () => mountedSession,
        subscribe: (fn) => {
          mountListeners.add(fn);
          return () => mountListeners.delete(fn);
        },
      },
    },
    sessions: {
      binding: (id) => (id ? { ctx: {} } : null),
      create: async () => {
        sessionCreateCount += 1;
        mountedSession = 'sess-created';
        for (const fn of mountListeners) fn();
      },
    },
    conversation: { input: { for: () => face } },
  });
  draftValue = '';
  c3.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: {
      protocol: 'heluo-dsh-mail/v1',
      type: 'handoffToAgent',
      requestId: 'req-create',
      sourceKind: 'daily_schedule',
      prompt: '创建会话后写入',
    },
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sessionCreateCount, 1);
  assert.equal(draftValue, '创建会话后写入');

  controller.dispose();
  c2.dispose();
  c3.dispose();
});

test('T-19: 7-step security validation, Bidi sanitization, single in-flight lock, and IAM revoke cleanup', async () => {
  const mod = loadClientModule();
  const posted = [];
  const iframeWindow = { postMessage: (msg, origin) => posted.push({ msg, origin }) };
  let active = true;
  let draftValue = 'existing';

  const controller = mod.__createAgentHandoffController({
    getIframeWindow: () => iframeWindow,
    getTargetOrigin: () => ORIGIN,
    isActive: () => active,
    layout: { selectPanel: () => {} },
    sidebarRight: { mounted: { getSnapshot: () => 's1', subscribe: () => () => {} } },
    sessions: { binding: () => ({ ctx: {} }) },
    conversation: {
      input: {
        for: () => ({
          getDraft: () => draftValue,
          setDraft: (v) => { draftValue = v; },
        }),
      },
    },
  });

  // Cross-origin & wrong source & non-handoff ignored silently
  assert.equal(controller.handleMessage({
    origin: ['https', '://evil.example'].join(''),
    source: iframeWindow,
    data: { protocol: 'heluo-dsh-mail/v1', type: 'handoffToAgent', requestId: 'x', sourceKind: 'email', prompt: 'hi' },
  }), false);
  assert.equal(controller.handleMessage({
    origin: ORIGIN,
    source: {},
    data: { protocol: 'heluo-dsh-mail/v1', type: 'handoffToAgent', requestId: 'x', sourceKind: 'email', prompt: 'hi' },
  }), false);
  assert.equal(controller.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: { protocol: 'heluo-dsh-mail/v1', type: 'ready' },
  }), false);
  assert.equal(posted.length, 0);

  // Blank prompt -> INVALID_PAYLOAD
  controller.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: { protocol: 'heluo-dsh-mail/v1', type: 'handoffToAgent', requestId: 'bad-1', sourceKind: 'email', prompt: '   ' },
  });
  assert.equal(posted.at(-1).msg.reason, 'INVALID_PAYLOAD');

  // > 16384 -> PAYLOAD_TOO_LARGE
  controller.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: { protocol: 'heluo-dsh-mail/v1', type: 'handoffToAgent', requestId: 'big-1', sourceKind: 'email', prompt: 'a'.repeat(16385) },
  });
  assert.equal(posted.at(-1).msg.reason, 'PAYLOAD_TOO_LARGE');

  // Bidi + > 120 chars title sanitized & concurrent request gets DUPLICATE_IN_FLIGHT
  controller.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: {
      protocol: 'heluo-dsh-mail/v1',
      type: 'handoffToAgent',
      requestId: 'inflight-1',
      sourceKind: 'email',
      prompt: 'hello',
      meta: { title: `\u202E${'T'.repeat(140)}`, emailId: 99 },
    },
  });
  const confirm = controller.getOverlaySnapshot();
  assert.equal(confirm.kind, 'confirm');
  assert.equal(confirm.title.includes('\u202E'), false);
  assert.equal(confirm.title.length, 120);

  controller.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: { protocol: 'heluo-dsh-mail/v1', type: 'handoffToAgent', requestId: 'inflight-2', sourceKind: 'email', prompt: 'hello' },
  });
  assert.equal(posted.at(-1).msg.reason, 'DUPLICATE_IN_FLIGHT');

  // IAM revocation clears everything and unlocks
  active = false;
  controller.revoke();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(posted.at(-1).msg.reason, 'GRANT_REVOKED');
  assert.equal(controller.getOverlaySnapshot(), null);
  assert.equal(controller.getLastMailContext(), null);
  assert.equal(controller.isInFlight(), false);
  assert.equal(draftValue, 'existing');

  controller.dispose();
});

test('T-20 & mail-panel-bridge: manual copy box fallback and edge-deduped sync + one-shot navigate', async () => {
  const mod = loadClientModule();
  const posted = [];
  const iframeWindow = { postMessage: (msg, origin) => posted.push({ msg, origin }) };

  const controller = mod.__createAgentHandoffController({
    getIframeWindow: () => iframeWindow,
    getTargetOrigin: () => ORIGIN,
    isActive: () => true,
    layout: { selectPanel: () => {} },
    sidebarRight: { mounted: { getSnapshot: () => null, subscribe: () => () => {} } },
    conversation: { input: {} },
    writeClipboard: async () => { throw new Error('clipboard denied'); },
    scheduleTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 20)),
  });

  controller.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: { protocol: 'heluo-dsh-mail/v1', type: 'handoffToAgent', requestId: 'req-fb', sourceKind: 'email', prompt: '手动复制内容' },
  });

  await new Promise((r) => setTimeout(r, 60));
  const box = controller.getOverlaySnapshot();
  assert.equal(box.kind, 'manual_copy');
  assert.equal(box.prompt, '手动复制内容');
  box.onClose();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(posted.at(-1).msg.delivery, 'clipboard_fallback');
  assert.equal(posted.at(-1).msg.reason, 'COMPOSER_UNAVAILABLE');
  controller.dispose();

  // mail-panel-bridge test
  const bridgePosted = [];
  let sidebarState = 'expanded';
  let iframeAlive = false;
  const bridgeIframe = { postMessage: (msg, origin) => bridgePosted.push({ msg, origin }) };

  const bridge = createMailPanelBridge({
    getIframeWindow: () => (iframeAlive ? bridgeIframe : null),
    getTargetOrigin: () => ORIGIN,
    getTheme: () => 'dark',
    getLocale: () => 'zh-CN',
    getTopClearancePx: () => 40,
    isActive: () => true,
    doc: {
      querySelector: () => ({ getAttribute: () => sidebarState }),
    },
  });

  // Queue navigate when iframe is unmounted
  assert.equal(bridge.navigateToMail({ emailId: 77 }), false);
  assert.deepEqual(bridge.getPendingReturnContext(), { emailId: 77 });

  // Iframe remounts and sends ready
  iframeAlive = true;
  assert.equal(bridge.handleMessage({
    origin: ORIGIN,
    source: bridgeIframe,
    data: { protocol: 'heluo-dsh-mail/v1', type: 'ready' },
  }), true);

  assert.equal(bridgePosted.length, 2);
  assert.deepEqual(bridgePosted[0].msg, {
    protocol: 'heluo-dsh-mail/v1',
    type: 'sync',
    theme: 'dark',
    locale: 'zh-CN',
    topClearancePx: 40,
    hostSidebarCollapsed: false,
    capabilities: { agentHandoff: true },
  });
  assert.deepEqual(bridgePosted[1].msg, {
    protocol: 'heluo-dsh-mail/v1',
    type: 'navigate',
    view: 'mail',
    mailId: 77,
  });
  assert.equal(bridge.getPendingReturnContext(), null);

  // Edge deduplication: consecutive same-state pushSync is skipped
  assert.equal(bridge.pushSync({ force: false }), false);
  sidebarState = 'collapsed';
  assert.equal(bridge.pushSync({ force: false }), true);
  assert.equal(bridgePosted.at(-1).msg.hostSidebarCollapsed, true);
  assert.equal(bridge.pushSync({ force: false }), false);

  bridge.dispose();
});

test("review fixes: safe-integer emailId, post-clipboard revoke check, inFlight lock race, and bridge sync retry", async () => {
  const mod = loadClientModule();
  const posted = [];
  const iframeWindow = { postMessage: (msg, origin) => posted.push({ msg, origin }) };
  let active = true;
  let resolveClipboard;
  const controller = mod.__createAgentHandoffController({
    getIframeWindow: () => iframeWindow,
    getTargetOrigin: () => ORIGIN,
    isActive: () => active,
    layout: { selectPanel: () => {} },
    sidebarRight: { mounted: { getSnapshot: () => null, subscribe: () => () => {} } },
    conversation: { input: {} },
    writeClipboard: () => new Promise((r) => { resolveClipboard = r; }),
    scheduleTimer: (fn, ms) => setTimeout(fn, Math.min(ms, 10)),
  });

  // [38] Non-safe-integer emailId is ignored, attachmentId number is kept
  controller.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: {
      protocol: "heluo-dsh-mail/v1",
      type: "handoffToAgent",
      requestId: "req-meta",
      sourceKind: "email",
      prompt: "test",
      meta: { emailId: 1.5, attachmentId: 7 },
    },
  });
  assert.equal(controller.getLastMailContext(), null);

  // [35] & [34]: Revoke while clipboard write is pending, then immediately start a new handoff
  await new Promise((r) => setTimeout(r, 40));
  active = false;
  controller.revoke();
  active = true;
  // Start a second handoff before first writeClipboard resolves
  controller.handleMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: {
      protocol: "heluo-dsh-mail/v1",
      type: "handoffToAgent",
      requestId: "req-2",
      sourceKind: "email",
      prompt: "second",
    },
  });
  assert.equal(controller.isInFlight(), true);
  // Resolving stale clipboard must NOT clear inFlight of req-2 or show toast
  resolveClipboard();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(controller.isInFlight(), true);
  controller.dispose();

  // [37] pushSync does not cache lastSidebarCollapsed when postToIframe returns false
  const bridgePosted = [];
  let mounted = false;
  const bridge = createMailPanelBridge({
    getIframeWindow: () => (mounted ? { postMessage: (m, o) => bridgePosted.push({ m, o }) } : null),
    getTargetOrigin: () => ORIGIN,
    isActive: () => true,
    doc: { querySelector: () => ({ getAttribute: () => "collapsed" }) },
  });
  assert.equal(bridge.pushSync({ force: false }), false);
  mounted = true;
  assert.equal(bridge.pushSync({ force: false }), true);
  assert.equal(bridgePosted.length, 1);
  assert.equal(bridgePosted[0].m.hostSidebarCollapsed, true);
  bridge.dispose();
});

test('EGM fixes [3] & [11]: optional ctx.inject, runtime mailPanelBridge, and styled overlay Escape/select', () => {
  const source = readFileSync(join(HOST_DIR, 'client.js'), 'utf8');
  const effectCallbacks = [];
  const keyListeners = new Map();
  let selectCalled = 0;
  let loadedDef = null;
  const fakeReact = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: (_sub, get) => get(),
    useRef: (initial) => ({ current: initial }),
    useEffect: (fn) => { effectCallbacks.push(fn); },
  };
  const sandbox = {
    window: {
      __ModuleLoader__: { load(def) { loadedDef = def; } },
      location: { origin: ORIGIN },
      addEventListener: (type, fn) => keyListeners.set(type, fn),
      removeEventListener: (type) => keyListeners.delete(type),
    },
    URLSearchParams,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(source, sandbox, { filename: 'coremail-host/client.js' });
  const mod = loadedDef.factory(() => fakeReact);

  // [11] Styled confirm dialog + Escape cancels
  let chosen = null;
  const Overlay = mod.__handoffOverlayComponent({
    subscribeOverlay: () => () => {},
    getOverlaySnapshot: () => ({
      kind: 'confirm',
      canReadDraft: true,
      title: 'Test',
      existingPreview: 'Draft',
      onChoose: (c) => { chosen = c; },
    }),
  });
  const confirmTree = Overlay();
  assert.equal(confirmTree.props['data-coremail-overlay-backdrop'], '1');
  assert.equal(confirmTree.props.style.position, 'fixed');
  effectCallbacks.at(-1)();
  keyListeners.get('keydown')({ key: 'Escape', preventDefault() {} });
  assert.equal(chosen, 'cancel');

  // [11] manual_copy textarea supports onFocus .select() and Escape close
  let closed = false;
  const ManualOverlay = mod.__handoffOverlayComponent({
    subscribeOverlay: () => () => {},
    getOverlaySnapshot: () => ({
      kind: 'manual_copy',
      prompt: 'Prompt text',
      onClose: () => { closed = true; },
    }),
  });
  const manualTree = ManualOverlay();
  assert.equal(manualTree.props['data-coremail-overlay-backdrop'], '1');
  const dialog = manualTree.children[0];
  const textarea = dialog.children[1];
  textarea.props.onFocus({ target: { select: () => { selectCalled += 1; } } });
  assert.equal(selectCalled, 1);
  effectCallbacks.at(-1)();
  keyListeners.get('keydown')({ key: 'Escape', preventDefault() {} });
  assert.equal(closed, true);

  // [3] Dynamic service getters via getLayout/getSidebarRight/getConversation/getSessions
  let lateLayoutCalls = [];
  let lateLayout = null;
  const dynamicCtrl = mod.__createAgentHandoffController({
    getLayout: () => lateLayout,
  });
  lateLayout = { selectPanel: (id) => lateLayoutCalls.push(id) };
  dynamicCtrl.returnToMail();
  assert.deepEqual(lateLayoutCalls, ['coremail-host']);
  dynamicCtrl.dispose();

  // Dynamic theme/locale sync behavior on mail-panel-bridge
  const syncPosted = [];
  let currentTheme = 'light';
  let currentLocale = 'zh-CN';
  const observerCallbacks = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.disconnected = false; }
    observe(target, opts) { observerCallbacks.push({ target, opts, cb: this.cb }); }
    disconnect() { this.disconnected = true; }
  }
  const fakeRoot = { tag: 'html' };
  const fakeSidebar = { getAttribute: () => 'expanded' };
  const syncBridge = createMailPanelBridge({
    getIframeWindow: () => ({ postMessage: (msg, origin) => syncPosted.push({ msg, origin }) }),
    getTargetOrigin: () => ORIGIN,
    getTheme: () => currentTheme,
    getLocale: () => currentLocale,
    isActive: () => true,
    doc: { documentElement: fakeRoot, querySelector: () => fakeSidebar },
    MutationObserverCtor: FakeMutationObserver,
  });
  syncBridge.observeSidebar();
  assert.equal(syncBridge.pushSync({ force: false }), true);
  assert.equal(syncBridge.pushSync({ force: false }), false);
  // Theme mutation triggers new sync even when sidebar state is unchanged
  currentTheme = 'dark';
  const themeWatcher = observerCallbacks.find((entry) => entry.target === fakeRoot);
  assert.ok(themeWatcher);
  assert.deepEqual(themeWatcher.opts, { attributes: true, attributeFilter: ['class'] });
  themeWatcher.cb();
  assert.equal(syncPosted.at(-1).msg.theme, 'dark');
  // Locale change triggers new sync
  currentLocale = 'en-US';
  assert.equal(syncBridge.pushSync({ force: false }), true);
  assert.equal(syncPosted.at(-1).msg.locale, 'en-US');
  assert.equal(syncBridge.pushSync({ force: false }), false);
  syncBridge.dispose();
});
