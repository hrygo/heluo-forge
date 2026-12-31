import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function fakeReact() {
  let cleanups = [];
  const base = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (render) => render,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: (fn) => {
      const c = fn();
      if (typeof c === 'function') cleanups.push(c);
    },
    useLayoutEffect: () => {},
    useCallback: (cb) => cb,
    useMemo: (factory) => factory(),
    useId: () => 'fmail-xsession-test',
  };
  return {
    react: new Proxy(base, {
      get(target, key) {
        if (key in target) return target[key];
        return () => {};
      },
    }),
    runCleanups: () => {
      for (const fn of cleanups.splice(0)) fn();
    },
  };
}

function loadClient(react, fetchImpl) {
  const source = readFileSync(CLIENT_FILE, 'utf8');
  let captured = null;
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { captured = def; } }, addEventListener() {}, removeEventListener() {} },
    document: { hidden: false, head: { appendChild() {} }, querySelector: () => null, createElement: () => ({ dataset: {}, textContent: '', remove() {} }), addEventListener() {}, removeEventListener() {} },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    URLSearchParams,
    fetch: fetchImpl ?? (async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) })),
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: CLIENT_FILE });
  return captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected require: ${name}`);
  });
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  return collectText(node.children);
}

function findButtons(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const c of node) findButtons(c, out);
    return out;
  }
  if (node.type === 'button') out.push(node);
  findButtons(node.children, out);
  return out;
}

function makeConnectedBootstrap() {
  return {
    visible: true,
    bound: true,
    account: { accountId: 'acct-1', email: addr('alice') },
    auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2026-12-31T00:00:00.000Z' },
    transport: { available: true },
    capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true },
    settings: null,
    sync: { inFlight: false },
    legacyConflict: { detected: false, pluginId: null },
  };
}

async function flush() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

test('P13 + R7: handoffToSession preserves full generic payload across openWorkspace and startSession with zero auto-send', async () => {
  const { react } = fakeReact();
  const submitCalls = [];
  const draftWrites = [];
  let wsMode = 'openWorkspace';

  const mod = loadClient(react, async (url) => {
    const p = String(url).replace(/^\/mail\/v1/u, '');
    if (p === '/availability') return { ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) };
    if (p === '/bootstrap') return { ok: true, status: 200, text: async () => JSON.stringify(makeConnectedBootstrap()) };
    return { ok: false, status: 404, text: async () => '{}' };
  });

  let utilityComp = null;
  let actionsComp = null;
  let wsDisposed = false;
  let cleanup = null;

  mod.apply({
    effect(cb) {
      cleanup = cb();
      return cleanup;
    },
    inject(names, cb) {
      if (names.includes('workspaces')) {
        const ret = cb({ workspaces: { activeWorkspaceId: 'ws-1' } });
        return () => {
          wsDisposed = true;
          if (typeof ret === 'function') ret();
        };
      }
      if (names.includes('uiWorkspace')) {
        const ret = cb({
          uiWorkspace: {
            openWorkspace: async (wsId, beforeOpen) => {
              if (wsMode !== 'openWorkspace') throw new Error('force startSession');
              assert.equal(wsId, 'ws-1');
              await beforeOpen('sid-explicit');
              return { sessionId: 'sid-explicit' };
            },
            startSession: async (wsId, opts) => {
              assert.equal(wsId, 'ws-1');
              assert.equal(opts?.whenDraftExists, 'append', 'startSession only initializes draft, never auto-sends');
              assert.equal(opts?.submit, undefined, 'startSession must never auto-send prompt');
              return { sessionId: 'sid-started' };
            },
          },
        });
        return () => {
          wsDisposed = true;
          if (typeof ret === 'function') ret();
        };
      }
      if (names.includes('conversation') && names.includes('sessions')) {
        return cb({
          conversation: {
            input: {
              for: (sid) => ({
                setDraft: (text) => draftWrites.push({ sid, text }),
                persistDraft: () => {},
                focus: () => {},
                submit: () => submitCalls.push('submit'),
                send: () => submitCalls.push('send'),
              }),
            },
          },
          sessions: { getActiveSessionId: () => 'sid-old', binding: () => null },
        });
      }
      if (names.includes('uiConversation')) {
        return cb({
          uiConversation: {
            events: { register: () => () => {} },
            binding: (sid) => ({
              target: () => ({
                getSnapshot: () => [
                  {
                    finalNode: { messageId: 'turn-mail-1' },
                    toolName: 'forge_mail_read_context',
                    closing: { blocks: [{ type: 'text', text: '建议回复：收到预算方案，周五前完成复核。' }] },
                  },
                  {
                    finalNode: { messageId: 'turn-plain-2' },
                    closing: { blocks: [{ type: 'text', text: '今天的天气晴朗。' }] },
                  },
                ],
                sessionId: sid,
              }),
            }),
          },
        });
      }
      return undefined;
    },
    slots: {
      inject: (_n, cb) => cb(),
      register(opts, comp) {
        if (opts.name === 'conversation.session.header.utilities') {
          assert.equal(opts.order, 20);
          utilityComp = comp;
        }
        if (opts.name === 'conversation.chat.assistant-actions') {
          assert.equal(opts.order, 30);
          actionsComp = comp;
        }
        return () => {};
      },
    },
  });
  await flush();

  assert.ok(utilityComp, 'header utility button must register');
  assert.ok(actionsComp, 'assistant actions must register');

  const store = utilityComp({ sessionId: 'sid-old' }).children[0].props.store;

  // 1. openWorkspace explicit sessionId channel (P13 generic payload passthrough)
  const out1 = await store.handoffToSession({
    prompt: '请分析季度预算邮件',
    messageId: 'msg-101',
    folderId: 'inbox',
    subject: '季度预算',
    spamState: 'clean',
    mode: 'reply',
    customMeta: 'keep-me',
  });
  assert.equal(out1, 'session');
  assert.equal(draftWrites.some((w) => w.sid === 'sid-explicit' && w.text.includes('请分析季度预算邮件')), true);
  assert.equal(submitCalls.length, 0);
  const consumed1 = store.consumeSessionHandoff('sid-explicit');
  assert.equal(consumed1.messageId, 'msg-101');
  assert.equal(consumed1.mode, 'reply');
  assert.equal(consumed1.customMeta, 'keep-me');

  // 2. startSession channel (__next__ fallback)
  wsMode = 'startSession';
  const out2 = await store.handoffToSession({
    prompt: '帮我提炼待办',
    messageId: 'msg-202',
    folderId: 'sent',
    subject: '上线排期',
    spamState: 'clean',
    customTag: 'p13-check',
  });
  assert.equal(out2, 'session');
  assert.equal(submitCalls.length, 0);
  const consumed2 = store.consumeSessionHandoff('sid-unrelated-next-key');
  assert.equal(consumed2.messageId, 'msg-202');
  assert.equal(consumed2.customTag, 'p13-check');

  // 3. resolveAssistantTurnText distinguishes mail turns from unrelated turns and isolates by sessionId
  store.setLinkedContext({ messageId: 'msg-101', subject: '季度预算', spamState: 'clean' }, 'sid-explicit');
  const mailTurn = store.resolveAssistantTurnText('sid-explicit', 'turn-mail-1');
  assert.equal(mailTurn.isMailRelated, true);
  assert.match(mailTurn.text, /收到预算方案/);

  // Another session must NOT see sid-explicit's linkedContext.
  const otherPlainTurn = store.resolveAssistantTurnText('sid-other-clean', 'turn-plain-2');
  assert.equal(otherPlainTurn.isMailRelated, false);

  // Clear sid-explicit linkedContext: plain turn without mail tool must be marked non-mail
  store.clearLinkedContext('sid-explicit');
  const plainTurn = store.resolveAssistantTurnText('sid-explicit', 'turn-plain-2');
  assert.equal(plainTurn.isMailRelated, false);

  cleanup();
  assert.equal(wsDisposed, true);
});

test('P13 strict session isolation + SnapshotStore workspaces.list + office startSession + nested chatNode/events', async () => {
  const { react } = fakeReact();
  const startSessionCalls = [];
  const registeredEventDefs = [];

  const mod = loadClient(react, async (url) => {
    const p = String(url).replace(/^\/mail\/v1/u, '');
    if (p === '/availability') return { ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) };
    if (p === '/bootstrap') return { ok: true, status: 200, text: async () => JSON.stringify(makeConnectedBootstrap()) };
    return { ok: false, status: 404, text: async () => '{}' };
  });

  let utilityComp = null;
  let cleanup = null;
  mod.apply({
    effect(cb) { cleanup = cb(); return cleanup; },
    inject(names, cb) {
      if (names.includes('workspaces')) {
        return cb({
          workspaces: {
            list: {
              getSnapshot: () => ({ items: [] }),
            },
          },
        });
      }
      if (names.includes('uiWorkspace')) {
        return cb({
          uiWorkspace: {
            startSession: async (wsId, opts) => {
              startSessionCalls.push({ wsId, opts });
              return undefined;
            },
          },
        });
      }
      if (names.includes('uiConversation')) {
        return cb({
          uiConversation: {
            events: {
              register(def) {
                registeredEventDefs.push(def);
                return () => {};
              },
            },
            binding: () => ({
              target: () => ({
                getSnapshot: () => [
                  {
                    location: { turn: 5 },
                    data: {
                      turn: 5,
                      toolName: 'forge_mail_today',
                    },
                  },
                  {
                    location: { turn: 5 },
                    data: {
                      turn: 5,
                      closing: {
                        finalNode: { messageId: 'nested-mail-msg' },
                        blocks: [{ type: 'text', text: '今日共 2 封紧急邮件。' }],
                      },
                    },
                  },
                  {
                    location: { turn: 6 },
                    data: {
                      turn: 6,
                      closing: {
                        finalNode: { messageId: 'nested-plain-msg' },
                        blocks: [{ type: 'text', text: '普通问答回复。' }],
                      },
                    },
                  },
                ],
              }),
            }),
          },
        });
      }
      return undefined;
    },
    slots: {
      inject: (_n, cb) => cb(),
      register(opts, comp) {
        if (opts.name === 'conversation.session.header.utilities') utilityComp = comp;
        return () => {};
      },
    },
  });
  await flush();

  const store = utilityComp({ sessionId: 'sid-a' }).children[0].props.store;

  // Session isolation: sid-a linkedContext + pane open does NOT leak to sid-b
  const snapMod = loadClient(react, async (url) => {
    const p = String(url).replace(/^\/mail\/v1/u, '');
    if (p === '/availability') return { ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) };
    if (p === '/bootstrap') return { ok: true, status: 200, text: async () => JSON.stringify(makeConnectedBootstrap()) };
    return { ok: false, status: 404, text: async () => '{}' };
  });
  const isoStore = snapMod.createMailStore('/mail/v1');
  await isoStore.refreshBootstrap();
  isoStore.setLinkedContext({ messageId: 'msg-a', subject: '会话 A 邮件', spamState: 'clean' }, 'sid-a');
  isoStore.setRightPaneOpen(true, 'sid-a');
  const dockA = snapMod.MailComposerDock({ store: isoStore, sessionId: 'sid-a' });
  assert.ok(dockA);
  assert.match(collectText(dockA), /伴读已同步/);
  assert.equal(snapMod.MailComposerDock({ store: isoStore, sessionId: 'sid-b' }), null);

  // Office mode (no workspaceId): startSession(undefined, { prompt, whenDraftExists: 'append' })
  const out = await store.handoffToSession({
    prompt: '请总结这封邮件',
    messageId: 'msg-office',
    subject: '办公邮件',
    spamState: 'clean',
  });
  assert.equal(out, 'session');
  assert.equal(startSessionCalls.length, 1);
  assert.equal(startSessionCalls[0].wsId, undefined);
  assert.deepEqual(
    JSON.parse(JSON.stringify(startSessionCalls[0].opts)),
    { prompt: '请总结这封邮件', whenDraftExists: 'append' },
  );

  // Nested DSH chatNode turn attribution: turn 5 mail tool vs turn 6 plain
  assert.equal(store.resolveAssistantTurnText('sid-b', 'nested-mail-msg').isMailRelated, true);
  assert.equal(store.resolveAssistantTurnText('sid-b', 'nested-plain-msg').isMailRelated, false);

  // uiConversation.events tracker fallback records turn metadata via assistant/message
  const metaTracker = registeredEventDefs.find((d) => d.kind === 'forge-mail-turn-meta');
  assert.ok(metaTracker, 'must register forge-mail-turn-meta event definition');
  let st = metaTracker.start();
  st = metaTracker.update({ state: st }, { event: { type: 'tool/call', data: { turn: 9, toolName: 'forge_mail_search' } } });
  metaTracker.update({ state: st }, {
    event: {
      type: 'assistant/message',
      data: {
        turn: 9,
        message: { id: 'ev-msg-9', content: [{ type: 'text', text: '检索到 1 封邮件。' }] },
      },
    },
  });
  const tracked = store.resolveAssistantTurnText('sid-c', 'ev-msg-9');
  assert.equal(tracked.isMailRelated, true);
  assert.match(tracked.text, /检索到 1 封邮件/);

  cleanup();
});

test('MailCompanionHeaderButton hides when signed out/conflict; MailAssistantActions is conditional & draft-only', async () => {
  const { react } = fakeReact();
  const mod = loadClient(react);
  const apiCalls = [];
  const rightPaneCalls = [];
  const announcements = [];
  let toggleCount = 0;

  let snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: makeConnectedBootstrap(),
    statusMessage: '',
    linkedContext: { messageId: 'm-9', folderId: 'inbox', subject: '预算评审', spamState: 'clean' },
    rightPaneTarget: { mode: 'read', messageId: 'm-9', folderId: 'inbox' },
  };
  const store = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    toggleRightPane: () => { toggleCount += 1; return true; },
    openRightPane: (t) => { rightPaneCalls.push(t); return true; },
    announce: (m) => announcements.push(m),
    async apiFetch(path, init = {}) {
      apiCalls.push({ path, init });
      if (path === '/knowledge' && init.method === 'POST') {
        return { ok: true, status: 201, data: { cardId: 'kc-1' } };
      }
      return { ok: false, status: 404, code: 'NOT_FOUND' };
    },
  };

  // Connected: button renders and toggles right pane
  const btnTree = mod.MailCompanionHeaderButton({ store });
  assert.ok(btnTree);
  const btn = findButtons(btnTree)[0];
  btn.props.onClick();
  assert.equal(toggleCount, 1);

  // IAM denied or legacy conflict: hidden
  snap = { ...snap, iamDenied: true };
  assert.equal(mod.MailCompanionHeaderButton({ store }), null);
  snap = {
    ...snap,
    iamDenied: false,
    bootstrap: { ...makeConnectedBootstrap(), legacyConflict: { detected: true, pluginId: 'dsh-mail' } },
  };
  assert.equal(mod.MailCompanionHeaderButton({ store }), null);

  // Restore connected for MailAssistantActions
  snap = { ...snap, bootstrap: makeConnectedBootstrap() };
  assert.equal(
    mod.MailAssistantActions({ store, turnText: '无关回答', isMailTurn: false }),
    null,
    'non-mail turns must hide assistant reverse actions',
  );

  const actionTree = mod.MailAssistantActions({
    store,
    turnText: '同意周五前完成复核并反馈风险点。',
    isMailTurn: true,
  });
  const actionButtons = findButtons(actionTree);
  assert.equal(actionButtons.length, 2);

  // Click "写入回复草稿" -> prefills right pane reply, never sends
  actionButtons[0].props.onClick();
  assert.equal(rightPaneCalls.length, 1);
  assert.equal(rightPaneCalls[0].mode, 'reply');
  assert.equal(rightPaneCalls[0].prefillSource, 'assistant');
  assert.match(rightPaneCalls[0].prefillReplyText, /同意周五前完成复核/);
  assert.equal(apiCalls.length, 0);

  // Click "沉淀为知识" -> POST /knowledge with provenance=ai_assisted, never calls /confirm
  actionButtons[1].props.onClick();
  await flush();
  assert.equal(apiCalls.length, 1);
  assert.equal(apiCalls[0].path, '/knowledge');
  const body = JSON.parse(apiCalls[0].init.body);
  assert.equal(body.provenance, 'ai_assisted');
  assert.equal(body.sourceMessageId, 'm-9');
  assert.equal(apiCalls.some((c) => c.path.includes('/confirm')), false);
  assert.ok(announcements.some((m) => m.includes('知识草稿')));
});

test('MailRightPane consumes session handoff, shows assistant prefill banner, priority, attachments & confirmation gate label', () => {
  const { react } = fakeReact();
  const mod = loadClient(react);
  const consumedFor = [];
  const opened = [];

  const store = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      bootstrap: makeConnectedBootstrap(),
      statusMessage: '',
      rightPaneTarget: {
        mode: 'reply',
        messageId: 'm-1',
        folderId: 'inbox',
        prefillReplyText: '收到，明天回复。',
        prefillSource: 'assistant',
        prefillNonce: 1,
      },
    }),
    subscribe: () => () => {},
    consumeSessionHandoff: (sid) => {
      consumedFor.push(sid);
      return {
        prompt: '分析邮件',
        messageId: 'm-1',
        folderId: 'inbox',
        subject: '季度评审',
        spamState: 'clean',
        mode: 'reply',
      };
    },
    setLinkedContext: () => {},
    setHandoffGuidance: () => {},
    openRightPane: (t) => { opened.push(t); return true; },
    announce: () => {},
    async apiFetch() { return { ok: false, status: 404, code: 'NOT_FOUND' }; },
  };

  const tree = mod.MailRightPane({ store, sessionId: 'sid-new-9' });
  assert.equal(consumedFor[0], 'sid-new-9');
  assert.equal(opened[0].messageId, 'm-1');
  assert.ok(collectText(tree).includes('小原邮件'));
});

test('Commit A regression: claimSessionHandoff atomically populates guidance, linkedContext & rightPane, and toggleRightPane seeds linkedContext', () => {
  const { react } = fakeReact();
  const mod = loadClient(react);
  const openedPanes = [];
  const toggledSids = [];
  let pendingHandoff = {
    prompt: '请分析',
    guidanceText: '已同步至伴读草稿',
    messageId: 'm-handoff-1',
    folderId: 'inbox',
    subject: '评审材料',
    spamState: 'clean',
    mode: 'reply',
  };
  const store = mod.createMailStore('/mail/v1', {
    getActiveSessionId: () => 'sid-active',
    consumeSessionHandoff: (sid) => {
      if (sid !== 'sid-handoff') return null;
      const val = pendingHandoff;
      pendingHandoff = null;
      return val;
    },
    openRightPane: (target, sid) => { openedPanes.push({ target, sid }); return true; },
    toggleRightPane: (sid) => { toggledSids.push(sid); return true; },
  });

  // First caller atomically populates all three slots and opens right pane
  const claimed = store.claimSessionHandoff('sid-handoff');
  assert.equal(claimed?.messageId, 'm-handoff-1');
  assert.equal(store.claimSessionHandoff('sid-handoff'), null);
  const snap1 = store.getSnapshot();
  assert.equal(snap1.handoffGuidanceBySession['sid-handoff']?.text, '已同步至伴读草稿');
  assert.equal(snap1.linkedContextBySession['sid-handoff']?.messageId, 'm-handoff-1');
  assert.equal(snap1.rightPaneTargetBySession['sid-handoff']?.mode, 'reply');
  assert.equal(openedPanes[0]?.sid, 'sid-handoff');

  // openRightPane without explicit sessionId falls back to getActiveSessionId()
  store.openRightPane({ mode: 'read', messageId: 'm-card-1', folderId: 'inbox' });
  assert.equal(store.getSnapshot().rightPaneTargetBySession['sid-active']?.messageId, 'm-card-1');

  // toggleRightPane seeds rightPaneTargetBySession from linkedContext before invoking host toggle
  store.setLinkedContext({ messageId: 'm-seed-1', folderId: 'inbox', subject: '关联邮件', spamState: 'clean' }, 'sid-seed');
  store.toggleRightPane('sid-seed');
  assert.equal(toggledSids[0], 'sid-seed');
  assert.equal(store.getSnapshot().rightPaneTargetBySession['sid-seed']?.messageId, 'm-seed-1');
});

test('Round 2: tool.call.toolview injects sessionId, resolveAssistantTurnText excludes reasoning CoT and checks nested data.root/subCalls/turn', async () => {
  const { react } = fakeReact();
  const toolRegs = [];
  let utilityComp = null;
  let cleanup = null;

  const mod = loadClient(react, async (url) => {
    const p = String(url).replace(/^\/mail\/v1/u, '');
    if (p === '/availability') return { ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) };
    if (p === '/bootstrap') return { ok: true, status: 200, text: async () => JSON.stringify(makeConnectedBootstrap()) };
    return { ok: false, status: 404, text: async () => '{}' };
  });

  mod.apply({
    effect(cb) { cleanup = cb(); return cleanup; },
    inject(names, cb) {
      if (names.includes('uiConversation')) {
        return cb({
          uiConversation: {
            events: { register: () => () => {} },
            binding: () => ({
              target: () => ({
                getSnapshot: () => [
                  {
                    turn: 11,
                    data: {
                      root: {
                        subCalls: [{ name: 'forge_mail_search' }],
                      },
                    },
                  },
                  {
                    turn: 11,
                    closing: {
                      finalNode: { messageId: 'msg-r2-cot' },
                      blocks: [
                        { kind: 'reasoning', type: 'text', text: '内部思考链不应写入草稿。' },
                        { type: 'reasoning', text: '另一个思考块。' },
                        { kind: 'text', type: 'text', text: '这是正式对外答复建议。' },
                      ],
                    },
                  },
                ],
              }),
            }),
          },
        });
      }
      return undefined;
    },
    slots: {
      inject: (_n, cb) => cb(),
      register(opts, comp) {
        if (opts.name === 'tool.call.toolview') toolRegs.push({ opts, comp });
        if (opts.name === 'conversation.session.header.utilities') utilityComp = comp;
        return () => {};
      },
    },
  });
  await flush();

  assert.ok(toolRegs.length >= 7);
  for (const reg of toolRegs) {
    assert.equal(typeof reg.opts.inject, 'function', `toolview ${reg.opts.key} must inject sessionId`);
    assert.deepEqual(JSON.parse(JSON.stringify(reg.opts.inject('sid-tv-9'))), { sessionId: 'sid-tv-9' });
  }

  const tvEntry = toolRegs.find((r) => r.opts.key === 'forge_mail_read_context').comp;
  const tvTree = tvEntry({
    sessionId: 'sid-tv-9',
    phase: 'result',
    block: { meta: { kind: 'mail-context', messageId: 'm-tv-1', folderId: 'inbox', subject: '跨会话卡片' } },
  });
  assert.equal(tvTree.children[0].props.sessionId, 'sid-tv-9');

  const opened = [];
  const cardStore = {
    getSnapshot: () => ({ initialized: true, iamDenied: false, offline: false, bootstrap: makeConnectedBootstrap(), statusMessage: '' }),
    subscribe: () => () => {},
    getActiveSessionId: () => 'sid-wrong-active',
    openRightPane: (target, sid) => { opened.push({ target, sid }); return true; },
  };
  const cardTree = mod.MailToolViewCard({
    store: cardStore,
    phase: 'result',
    sessionId: 'sid-tv-9',
    block: { meta: { kind: 'mail-context', messageId: 'm-tv-1', folderId: 'inbox', subject: '跨会话卡片' } },
  });
  const renderedCard = typeof cardTree?.type === 'function' ? cardTree.type(cardTree.props) : cardTree;
  const viewBtn = findButtons(renderedCard).find((b) => collectText(b).includes('查看原邮件'));
  assert.ok(viewBtn);
  viewBtn.props.onClick();
  assert.equal(opened[0]?.sid, 'sid-tv-9', 'card button must route to its own sessionId, not activeSessionId');

  const store = utilityComp({ sessionId: 'sid-x' }).children[0].props.store;
  const turn = store.resolveAssistantTurnText('sid-x', 'msg-r2-cot');
  assert.equal(turn.isMailRelated, true);
  assert.equal(turn.text, '这是正式对外答复建议。');
  assert.equal(turn.text.includes('内部思考链'), false);
  assert.equal(turn.text.includes('另一个思考块'), false);

  cleanup?.();
});
