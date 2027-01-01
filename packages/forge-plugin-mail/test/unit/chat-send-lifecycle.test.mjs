import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');

function loadClient() {
  let captured = null;
  const sandbox = {
    window: {
      innerHeight: 800,
      innerWidth: 1280,
      setTimeout: (fn) => setTimeout(fn, 0),
      clearTimeout: (id) => clearTimeout(id),
      setInterval: () => 1,
      clearInterval: () => {},
      addEventListener() {},
      removeEventListener() {},
      __ModuleLoader__: { load(def) { captured = def; } },
    },
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    AbortController,
    Date,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  return captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected import: ${name}`);
  });
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
}

function makeBaseSnap(overrides = {}) {
  return {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    bootstrap: {
      bound: true,
      account: { accountId: 'acc_1', email: ['alice', 'corp.example'].join('@') },
      auth: { state: 'connected', email: ['alice', 'corp.example'].join('@'), lastVerifiedAt: '2026-12-30T00:00:00.000Z' },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true, supportsRecall: true },
      settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, updatedAt: null },
      sync: { inFlight: false },
      unreadCount: 1,
      activeDraftCount: 1,
      legacyConflict: { detected: false, pluginId: null },
    },
    chatSendCardBySession: {},
    ...overrides,
  };
}

function makeStore(initialSnap, apiHandler) {
  let snap = initialSnap;
  const listeners = new Set();
  const calls = { navs: [], panelOpens: 0, rightPane: [], relays: [], announcements: [], authStarts: 0 };
  const store = {
    calls,
    getSnapshot: () => snap,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit(patch) { snap = { ...snap, ...patch }; for (const fn of listeners) fn(); },
    setChatSendCard(card, sid) {
      const key = sid || 's1';
      store.emit({ chatSendCardBySession: { ...(snap.chatSendCardBySession ?? {}), [key]: card } });
    },
    clearChatSendCard(sid) {
      const key = sid || 's1';
      const next = { ...(snap.chatSendCardBySession ?? {}) };
      delete next[key];
      store.emit({ chatSendCardBySession: next });
    },
    setSummaryCounts(patch) {
      calls.relays.push(patch.relayBanner);
      store.emit(patch);
    },
    requestNavigation(nav) { calls.navs.push(nav); },
    openMailPanel() { calls.panelOpens += 1; return true; },
    openRightPane(target, sid) { calls.rightPane.push({ target, sid }); return false; },
    announce(msg) { calls.announcements.push(msg); },
    refreshBootstrap: async () => snap.bootstrap,
    startAuth: async () => { calls.authStarts += 1; },
    apiFetch: apiHandler,
  };
  return store;
}

test('F22 MailSendLifecycleCard: 4 states, inline PATCH, undo cancel, sent_unknown reconcile, 2-step recall, and blocked confirm', async () => {
  const ui = loadClient();
  const apiCalls = [];
  const store = makeStore(
    makeBaseSnap({
      chatSendCardBySession: {
        s1: {
          phase: 'draft',
          draftId: 'dr_1',
          revision: 1,
          draftDigest: 'dig_1',
          to: [['bob', 'corp.example'].join('@')],
          subject: '评审意见',
          text: '初稿正文',
          updatedAt: Date.now(),
        },
      },
    }),
    async (path, init) => {
      apiCalls.push({ path, method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
      if (path === '/drafts/dr_1' && init?.method === 'PATCH') {
        return {
          ok: true, status: 200,
          data: { draftId: 'dr_1', kind: 'new', revision: 2, state: 'active', to: [['bob', 'corp.example'].join('@')], cc: [], bcc: [], subject: '评审意见 V2', text: '修订正文', draftDigest: 'dig_2' },
        };
      }
      if (path === '/drafts/dr_1/send') {
        return { ok: true, status: 202, data: { kind: 'job', sendJobId: 'sj_1', state: 'pending_undo', cancelBefore: new Date(Date.now() + 4500).toISOString() } };
      }
      if (path === '/send-jobs/sj_1/cancel') {
        return { ok: true, status: 200, data: { id: 'sj_1', state: 'cancelled' } };
      }
      if (path === '/messages/msg_sent_1/recall-requests' && init?.method === 'POST') {
        return { ok: true, status: 201, data: { id: 'rc_1', messageId: 'msg_sent_1', state: 'pending_approval', recipientsResult: [], errorCode: null, updatedAt: '' } };
      }
      if (path === '/recall-requests/rc_1/confirm' && init?.method === 'POST') {
        return { ok: true, status: 200, data: { id: 'rc_1', messageId: 'msg_sent_1', state: 'recall_unverified', recipientsResult: [], errorCode: null, updatedAt: '' } };
      }
      if (path === '/confirmations/cnf_1/confirm') {
        return { ok: true, status: 202, data: { sendJobId: 'sj_2', state: 'sent_unknown' } };
      }
      return { ok: true, status: 200, data: {} };
    },
  );

  // 1. Draft -> inline edit -> save PATCH -> send -> undo_countdown -> cancel back to draft
  let r;
  await act(async () => { r = TestRenderer.create(React.createElement(ui.MailSendLifecycleCard, { store, sessionId: 's1' })); });
  assert.ok(textOf(r.toJSON()).includes('待发送草稿（未发送）'));
  const editBtn = r.root.findAllByType('button').find((b) => textOf(b).includes('原地微调'));
  await act(async () => { editBtn.props.onClick(); });
  const subjInput = r.root.findByProps({ 'aria-label': '草稿主题' });
  await act(async () => { subjInput.props.onChange({ target: { value: '评审意见 V2' } }); });
  const saveBtn = r.root.findAllByType('button').find((b) => textOf(b) === '保存修改');
  await act(async () => { saveBtn.props.onClick(); });
  assert.ok(apiCalls.some((c) => c.path === '/drafts/dr_1' && c.method === 'PATCH' && c.body?.patch?.subject === '评审意见 V2'));

  const sendBtn = r.root.findAllByType('button').find((b) => textOf(b).includes('确认发送'));
  await act(async () => { sendBtn.props.onClick(); });
  assert.ok(textOf(r.toJSON()).includes('正在提交发送'));
  assert.equal(store.calls.relays.at(-1)?.state, 'pending_undo');

  const undoBtn = r.root.findAllByType('button').find((b) => textOf(b).includes('立即撤销发送'));
  await act(async () => { undoBtn.props.onClick(); });
  assert.ok(apiCalls.some((c) => c.path === '/send-jobs/sj_1/cancel'));
  assert.ok(textOf(r.toJSON()).includes('待发送草稿（未发送）'));

  // 2a. Sent with sentMessageId -> authoritative 2-step recall -> honest 撤回未确认
  await act(async () => {
    store.setChatSendCard({ phase: 'sent', sendJobId: 'sj_1', sentMessageId: 'msg_sent_1', to: [['bob', 'corp.example'].join('@')], subject: '评审意见', text: '正文', updatedAt: Date.now() }, 's1');
  });
  const recallBtn = r.root.findAllByType('button').find((b) => textOf(b).includes('撤回邮件'));
  await act(async () => { recallBtn.props.onClick(); });
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-send-recall-confirm' }));
  const confirmRecall = r.root.findAllByType('button').find((b) => textOf(b) === '确认撤回');
  await act(async () => { confirmRecall.props.onClick(); });
  assert.ok(apiCalls.some((c) => c.path === '/messages/msg_sent_1/recall-requests' && c.method === 'POST'));
  assert.ok(apiCalls.some((c) => c.path === '/recall-requests/rc_1/confirm' && c.method === 'POST'));
  assert.equal(apiCalls.some((c) => c.path === '/recall-requests'), false);
  assert.ok(textOf(r.toJSON()).includes('撤回未确认'));

  // 2b. Sent without sentMessageId -> honest Sent-folder guidance button, never calls bogus POST /recall-requests
  apiCalls.length = 0;
  await act(async () => {
    store.setChatSendCard({ phase: 'sent', sendJobId: 'sj_no_mid', sentMessageId: null, to: [['bob', 'corp.example'].join('@')], subject: '评审意见', text: '正文', updatedAt: Date.now() }, 's1');
  });
  assert.equal(r.root.findAllByType('button').some((b) => textOf(b).includes('撤回邮件')), false);
  const goSentBtn = r.root.findAllByType('button').find((b) => textOf(b).includes('前往发件箱同步后撤回'));
  assert.ok(goSentBtn);
  await act(async () => { goSentBtn.props.onClick(); });
  assert.equal(apiCalls.some((c) => c.path === '/recall-requests'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(store.calls.navs.at(-1))), { view: 'mail', folderId: 'sent' });

  // 3. Blocked confirmable challenge -> confirm -> sent_unknown -> reconcile button
  await act(async () => {
    store.setChatSendCard({
      phase: 'blocked', draftId: 'dr_2', draftDigest: 'dig_b', confirmationId: 'cnf_1',
      to: [['ext', 'partner.example'].join('@')], subject: '外发核对', text: '正文',
      errorCode: 'DLP_CONFIRM_REQUIRED', challenges: [{ kind: 'protected_recipients', matchedAddresses: [['ext', 'partner.example'].join('@')], count: 1 }],
      updatedAt: Date.now(),
    }, 's1');
  });
  assert.ok(textOf(r.toJSON()).includes('受保护收件人'));
  const confirmBtn = r.root.findAllByType('button').find((b) => textOf(b) === '确认发送');
  await act(async () => { confirmBtn.props.onClick(); });
  assert.ok(textOf(r.toJSON()).includes('发送结果待核验'));
  const recBtn = r.root.findAllByType('button').find((b) => textOf(b) === '核对发件箱');
  await act(async () => { recBtn.props.onClick(); });
  assert.deepEqual(JSON.parse(JSON.stringify(store.calls.navs.at(-1))), { view: 'mail', openReconcile: true });
  await act(async () => { r.unmount(); });
});

test('M2-02 & M2-03: MailInputDock sent_unknown opens reconcile, MailChatCards falls back when openRightPane returns false, MailAssistantActions populates chatSendCard', async () => {
  const ui = loadClient();
  const store = makeStore(
    makeBaseSnap({
      relayBanner: { kind: 'job', id: 'sj_u', draftId: 'dr_u', state: 'sent_unknown', label: '发送结果待确认', cancelBefore: null },
      linkedContextBySession: { s1: { messageId: 'm_9', folderId: 'inbox', subject: '季度汇报' } },
    }),
    async () => ({ ok: true, status: 200, data: {} }),
  );

  // MailInputDock sent_unknown -> openReconcile: true
  let dockR;
  await act(async () => { dockR = TestRenderer.create(React.createElement(ui.MailInputDock, { store, sessionId: 's1' })); });
  const verifyBtn = dockR.root.findAllByType('button').find((b) => textOf(b) === '立即核对');
  await act(async () => { verifyBtn.props.onClick(); });
  assert.deepEqual(JSON.parse(JSON.stringify(store.calls.navs.at(-1))), { view: 'mail', openReconcile: true });
  await act(async () => { dockR.unmount(); });

  // MailChatCards falls back when store.openRightPane returns false
  let cardR;
  await act(async () => {
    cardR = TestRenderer.create(React.createElement(ui.MailToolViewCard, {
      store,
      sessionId: 's1',
      block: { meta: { kind: 'mail-context', messageId: 'm_ctx', folderId: 'inbox', subject: '测试 fallback', messageCount: 1 } },
    }));
  });
  const viewBtn = cardR.root.findAllByType('button').find((b) => textOf(b) === '查看原邮件');
  await act(async () => { viewBtn.props.onClick(); });
  assert.equal(store.calls.panelOpens >= 2, true);
  await act(async () => { cardR.unmount(); });

  // MailAssistantActions creates/updates chatSendCard without auto-sending
  let actR;
  await act(async () => {
    actR = TestRenderer.create(React.createElement(ui.MailAssistantActions, {
      store, sessionId: 's1', turnText: '好的，我周五前回复。', isMailTurn: true,
    }));
  });
  const draftBtn = actR.root.findAllByType('button').find((b) => textOf(b).includes('写入回复草稿'));
  await act(async () => { draftBtn.props.onClick(); });
  assert.equal(store.getSnapshot().chatSendCardBySession.s1?.phase, 'draft');
  assert.equal(store.getSnapshot().chatSendCardBySession.s1?.text, '好的，我周五前回复。');
  await act(async () => { actR.unmount(); });
});
