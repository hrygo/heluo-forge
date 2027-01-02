import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { createMailActionCardKind } from '../../src/domain/action-cards.mjs';
import { upsertBriefingSchedule } from '../../src/domain/briefing-schedule.mjs';
import { createDraft } from '../../src/domain/drafts.mjs';
import { getSendJob } from '../../src/domain/send-coordinator.mjs';
import { buildTodaySnapshot } from '../../src/domain/today.mjs';
import { isLocalReadOnlyRoute } from '../../src/routes/local-readonly.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { buildMailTools } from '../../src/tools.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');

function loadClient(extraGlobals = {}) {
  let captured = null;
  const sandbox = {
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    window: {
      innerHeight: extraGlobals.innerHeight ?? 800,
      innerWidth: extraGlobals.innerWidth ?? 1280,
      setTimeout: (fn) => setTimeout(fn, 0),
      clearTimeout: (id) => clearTimeout(id),
      setInterval: () => 1,
      clearInterval: () => {},
      addEventListener() {},
      removeEventListener() {},
      getSelection: () => null,
      __ModuleLoader__: { load(def) { captured = def; } },
    },
    document: {
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
      createElement: () => ({ click() {}, remove() {}, style: {} }),
      body: { appendChild() {} },
      querySelector: () => null,
    },
    URL,
    Blob,
    Headers,
    Response,
    AbortController,
    Date,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    fetch: extraGlobals.fetch ?? (async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })),
    ...extraGlobals.sandbox,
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

function makeConnectedSnap(overrides = {}) {
  const email = ['alice', 'corp.example'].join('@');
  return {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    quickOverlayOpen: true,
    globalToastMounted: false,
    bootstrap: {
      bound: true,
      account: { accountId: 'acc_1', email },
      auth: { state: 'connected', email, lastVerifiedAt: '2026-12-30T00:00:00.000Z' },
      transport: { available: true },
      capabilities: {
        supportsFolderRole: true,
        supportsSentLookup: true,
        supportsOab: true,
        supportsRecall: true,
        supportsScheduledBriefing: true,
      },
      settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, embeddedChatEnabled: true, updatedAt: null },
      sync: { inFlight: false },
      unreadCount: 2,
      activeDraftCount: 1,
      legacyConflict: { detected: false, pluginId: null },
    },
    chatSendCardBySession: {},
    ...overrides,
  };
}

function makeStore(initialSnap, apiHandler = async () => ({ ok: true, status: 200, data: {} })) {
  let snap = initialSnap;
  const listeners = new Set();
  const calls = { navs: [], panelOpens: 0, rightPane: [], handoffs: [], announcements: [], cards: [], relays: [] };
  const store = {
    calls,
    getSnapshot: () => snap,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit(patch) { snap = { ...snap, ...patch }; for (const fn of listeners) fn(); },
    setSummaryCounts(patch) { calls.relays.push(patch.relayBanner); store.emit(patch); },
    setChatSendCard(card, sid) {
      calls.cards.push({ card, sid });
      store.emit({ chatSendCardBySession: { ...(snap.chatSendCardBySession ?? {}), [sid || 's1']: card } });
    },
    requestNavigation(nav) { calls.navs.push(nav); },
    openMailPanel() { calls.panelOpens += 1; return true; },
    openRightPane(target, sid) { calls.rightPane.push({ target, sid }); return true; },
    setQuickOverlayOpen(open) { store.emit({ quickOverlayOpen: open }); },
    setLinkedContext() {},
    setHandoffGuidance() {},
    handoffToSession: async (payload) => { calls.handoffs.push(payload); return 'embedded'; },
    handoffToChatDraft: async (payload) => { calls.handoffs.push({ fallback: true, payload }); return 'draft'; },
    announce(msg) { calls.announcements.push(msg); },
    refreshBootstrap: async () => snap.bootstrap,
    apiFetch: apiHandler,
  };
  return store;
}

test('P0 QuickOverlay compact height renders single-row chips, Esc stack hint, confirmation continue, and prompt handoffToSession', async () => {
  const ui = loadClient({ innerHeight: 600, innerWidth: 1280 });
  const store = makeStore(
    makeConnectedSnap({
      relayBanner: { kind: 'confirmation', id: 'cnf_1', draftId: 'dr_cnf', state: 'pending_confirmation', label: '待确认发送', cancelBefore: null },
    }),
    async (path) => {
      if (path === '/quick-summary') {
        return {
          ok: true, status: 200,
          data: {
            counts: {
              unreadClean: 2,
              priorityUnread: 1,
              activeDrafts: 1,
              activeJobs: 0,
              pendingConfirmations: 1,
              outstandingCommitments: 0,
            },
            items: [
              { id: 'm1', folderId: 'inbox', subject: '审批通知', from: { name: 'Bob', email: ['bob', 'corp.example'].join('@') }, snippet: '请确认', receivedAt: '2026-12-30T08:00:00.000Z', priority: 'P0', isRead: false },
            ],
            relayBanner: { kind: 'confirmation', id: 'cnf_1', draftId: 'dr_cnf', state: 'pending_confirmation', label: '待确认发送', cancelBefore: null },
            latestDraft: { draftId: 'dr_last', subject: '未完成草稿', toSummary: 'Bob' },
          },
        };
      }
      return { ok: true, status: 200, data: {} };
    },
  );

  let r;
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.QuickOverlay, { store }));
      await new Promise((res) => setTimeout(res, 10));
    });
    const text = textOf(r.toJSON());
    assert.ok(text.includes('Esc 返回上一级'));
    assert.ok(text.includes('Bob'));
    assert.equal(r.root.findAllByProps({ className: 'fmail-quick-bento-compact-row' }).length, 1);

    const continueBtns = r.root.findAllByType('button').filter((b) => textOf(b).includes('原地继续'));
    assert.ok(continueBtns.length >= 2);
    await act(async () => { continueBtns[0].props.onClick(); });
    assert.equal(store.calls.rightPane.at(-1)?.target?.draftId, 'dr_cnf');

    await act(async () => { store.setQuickOverlayOpen(true); });
    const promptChip = r.root.findAllByType('button').find((b) => typeof b.props?.className === 'string' && b.props.className.includes('fmail-quick-bento-card'));
    assert.ok(promptChip);
    await act(async () => { promptChip.props.onClick(); });
    assert.ok(store.calls.handoffs.length >= 1);
    assert.equal(store.calls.handoffs[0]?.fallback, undefined);
  } finally {
    if (r) await act(async () => { r.unmount(); });
  }
});

test('P0/P1 Host domain: sentMessageId lookup, completedTodayCount, localReadOnly GET /workspace, briefing lastDelivery, tools timeoutMs & promotedRisks', async () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, { accountId: 'acc_p', employeeScope: 'emp_p', mailboxEmail: ['alice', 'corp.example'].join('@') });
    const nowIso = '2026-12-31T02:00:00.000Z';

    // send-coordinator getSendJob returns sentMessageId from mail_sent_evidence + outbound mail_message
    db.prepare(`
      INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
      VALUES ('acc_p', 'sent', '已发送', 'sent', 0, ?)
    `).run(nowIso);
    db.prepare(`
      INSERT INTO mail_message (
        account_id, message_id, ingest_seq, server_mid, folder_id, direction, is_read,
        spam_state, spam_source, spam_rule_version, from_name, from_addr,
        to_json, cc_json, subject, received_at, snippet, raw_headers_whitelist_json, updated_at
      ) VALUES (?, ?, 1, 'srv_mid_1', 'sent', 'outbound', 1, 'clean', 'folder_role', 'v1', 'Alice', ?, '[]', '[]', '已发评审', ?, '', '{}', ?)
    `).run('acc_p', 'msg_out_1', ['alice', 'corp.example'].join('@'), nowIso, nowIso);
    const createdDraft = createDraft(db, {
      accountId: 'acc_p',
      employeeScope: 'emp_p',
      fromEmail: ['alice', 'corp.example'].join('@'),
      input: {
        kind: 'new',
        to: [['bob', 'corp.example'].join('@')],
        subject: '已发评审',
        text: '正文',
      },
      nowIso,
    });
    db.prepare(`
      INSERT INTO mail_send_job (
        job_id, account_id, draft_id, revision, idempotency_key, digest, rule_set_version,
        protected_version, state, dispatch_before, created_at, updated_at, sent_at
      ) VALUES ('job_1', 'acc_p', ?, ?, 'idk_1', 'sha256:0000000000000000000000000000000000000000000000000000000000000000', 'v1', 1, 'sent', ?, ?, ?, ?)
    `).run(createdDraft.draftId, createdDraft.revision, nowIso, nowIso, nowIso, nowIso);
    db.prepare(`
      INSERT INTO mail_sent_evidence (account_id, job_id, kind, server_message_id, observed_at)
      VALUES ('acc_p', 'job_1', 'server_ack', 'srv_mid_1', ?)
    `).run(nowIso);
    const job = getSendJob(db, { accountId: 'acc_p', jobId: 'job_1' });
    assert.equal(job.sentMessageId, 'msg_out_1');

    // today.mjs completedTodayCount counts todos marked done today
    const cstToday = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    db.prepare(`
      INSERT INTO mail_todo (todo_id, account_id, title, status, priority, version, created_at, updated_at)
      VALUES ('td_done_1', 'acc_p', '完成复核', 'done', 'normal', 2, ?, ?)
    `).run(`${cstToday}T01:00:00.000Z`, `${cstToday}T02:00:00.000Z`);
    const todaySnap = buildTodaySnapshot(db, { accountId: 'acc_p' });
    assert.equal(todaySnap.counts.completedTodayCount, 1);

    // localReadOnly whitelist allows GET /workspace
    assert.equal(isLocalReadOnlyRoute('GET', '/workspace'), true);
    assert.equal(isLocalReadOnlyRoute('POST', '/workspace'), false);

    // briefing-schedule preserves lastDelivery when upsert returns task without lastDelivery
    const receipt = { scheduledAt: nowIso, deliveredAt: nowIso, messageId: 'msg_sch_1', targetSessionId: 'sid_sch_1' };
    const fakeSchedule = {
      list: async () => ({ tasks: [{ id: 'sch_1', kind: 'weekly', time: '08:50', weekdays: [1, 2, 3, 4, 5], active: true, timeZone: 'Asia/Shanghai', lastDelivery: receipt }] }),
      create: async (p) => ({ ...p, id: 'sch_1', active: true, lastDelivery: null }),
      view: async () => ({ id: 'sch_1', kind: 'weekly', time: '08:50', weekdays: [1, 2, 3, 4, 5], active: true, timeZone: 'Asia/Shanghai', lastDelivery: null }),
      edit: async (id, p) => ({ ...p, id, lastDelivery: null }),
      run: async () => ({ ok: true }),
      history: async () => ({ records: [receipt] }),
    };
    const upserted = await upsertBriefingSchedule({
      schedule: fakeSchedule,
      db,
      accountId: 'acc_p',
      input: { kind: 'weekly', time: '09:00', weekdays: [1, 2, 3, 4, 5], active: true, timeZone: 'Asia/Shanghai' },
    });
    assert.equal(upserted.task.lastDelivery?.deliveredAt, nowIso);

    // tools.mjs declares timeoutMs on both consolidated tools
    const tools = buildMailTools({
      db,
      resolveLiveIdentity: () => ({ accountId: 'acc_p', email: ['alice', 'corp.example'].join('@') }),
      isConnected: () => true,
      clock: () => Date.parse(nowIso),
    });
    const byName = new Map(tools.map((t) => [t.name, t]));
    assert.equal(byName.get('forge_mail_read_context')?.timeoutMs, 30_000);
    assert.equal(byName.get('forge_mail_query')?.timeoutMs, 15_000, 'forge_mail_query must declare timeoutMs=15000');

    // action-cards.mjs refuses act() when isConnected returns false
    const kind = createMailActionCardKind({
      db,
      resolveIdentity: () => ({ accountId: 'acc_p', email: ['alice', 'corp.example'].join('@') }),
      ensureBinding: () => ({ accountId: 'acc_p' }),
      isConnected: () => false,
      getActionCards: () => ({}),
    });
    const refused = await kind.act(
      { session: 's1' },
      { cardId: 'c1', action: 'forge-mail.create-todo', title: '测试', brief: '', details: { title: '跟进评审' } },
      'create',
    );
    assert.equal(refused.status, 'refused');
    assert.equal(refused.reason, 'access-denied');
  } finally {
    closeMailDatabase(db);
  }
});

test('P1 UI parity: MailActionCardBody degraded state & Folded, BriefingDrawer empty-actions handoff, MailRightPane CC toggle, TodosPanel commitment evidence, MailInputDock undo card sync', async () => {
  const ui = loadClient();

  // 1. MailActionCardBody degraded mode + Folded + todoId
  const degradedStore = makeStore(makeConnectedSnap({ iamDenied: true }));
  let acR;
  const FoldedStub = ({ text }) => React.createElement('span', { 'data-testid': 'folded-brief' }, text);
  await act(async () => {
    acR = TestRenderer.create(React.createElement(ui.MailActionCardBody, {
      store: degradedStore,
      proposal: { cardId: 'c1', action: 'forge-mail.create-todo', title: '跟进合同', brief: '摘要文本', details: { title: '跟进合同', priority: 'high' } },
      Folded: FoldedStub,
      act: async () => ({ status: 'settled', decision: { cardId: 'c1', action: 'forge-mail.create-todo', phase: 'created', data: { todoId: 'td_99' } } }),
    }));
  });
  assert.ok(acR.root.findByProps({ 'data-testid': 'fmail-action-card-degraded' }));
  assert.ok(acR.root.findByProps({ 'data-testid': 'folded-brief' }));
  assert.equal(acR.root.findAllByProps({ 'data-testid': 'fmail-action-card-create-btn' }).length, 0);
  assert.equal(acR.root.findAllByProps({ 'data-testid': 'fmail-action-card-dismiss-btn' }).length, 1);
  await act(async () => { acR.unmount(); });

  const connectedStore = makeStore(makeConnectedSnap());
  await act(async () => {
    acR = TestRenderer.create(React.createElement(ui.MailActionCardBody, {
      store: connectedStore,
      proposal: { cardId: 'c2', action: 'forge-mail.create-todo', title: '跟进合同', brief: '', details: { title: '跟进合同', priority: 'normal' } },
      decision: { cardId: 'c2', action: 'forge-mail.create-todo', phase: 'created', data: { todoId: 'td_42', todoStatus: 'open' } },
      act: async () => undefined,
    }));
  });
  await act(async () => { acR.root.findByProps({ 'data-testid': 'fmail-action-card-view-todos' }).props.onClick(); });
  assert.deepEqual(JSON.parse(JSON.stringify(connectedStore.calls.navs.at(-1))), { view: 'todos', todoId: 'td_42' });
  await act(async () => { acR.unmount(); });

  // 2. BriefingDrawer empty-actions handoff calls handoffToSession + onClose
  let closed = false;
  const brStore = makeStore(makeConnectedSnap(), async (path) => {
    if (path.startsWith('/briefing/schedule')) return { ok: true, status: 200, data: { supported: false, task: null } };
    if (path.startsWith('/briefing/history')) return { ok: true, status: 200, data: { items: [] } };
    if (path.startsWith('/briefing')) {
      return {
        ok: true, status: 200,
        data: { headline: '仅派单提醒', emptyWindow: false, counts: { total: 0, p0: 0, p1: 0, p2: 0 }, signals: { risk_count: 0, gap_count: 0 }, actions: [], promotedP2Risks: [], outstandingCommitments: [{ id: 'cm_1', title: '回执追踪', counts: { confirmed: 0, total: 1, waived: 0, pendingConfirmation: 0 }, receipts: [], reminderTier: 'due_today', canComplete: false, version: 1 }] },
      };
    }
    if (path === '/today') return { ok: true, status: 200, data: { todayDate: '2026-12-31', views: { today: { todos: [] }, waiting: { todos: [] }, following: { todos: [] } } } };
    return { ok: true, status: 200, data: {} };
  });
  let brR;
  await act(async () => {
    brR = TestRenderer.create(React.createElement(ui.BriefingDrawer, {
      open: true, store: brStore, onClose: () => { closed = true; }, onOpenMessage() {},
    }));
    await new Promise((res) => setTimeout(res, 15));
  });
  const xiaoBtn = brR.root.findAllByType('button').find((b) => textOf(b).includes('小原') && !textOf(b).includes('晨报'));
  assert.ok(xiaoBtn);
  await act(async () => { xiaoBtn.props.onClick(); await new Promise((res) => setTimeout(res, 10)); });
  assert.equal(brStore.calls.handoffs.length, 1);
  assert.equal(closed, true);
  await act(async () => { brR.unmount(); });

  // 3. MailInputDock undo syncs matching chatSendCard back to draft
  const dockStore = makeStore(makeConnectedSnap({
    relayBanner: { kind: 'job', id: 'sj_sync', draftId: 'dr_s', state: 'pending_undo', label: '待发送（可撤销）', cancelBefore: new Date(Date.now() + 4500).toISOString() },
    chatSendCardBySession: { s1: { phase: 'undo_countdown', draftId: 'dr_s', sendJobId: 'sj_sync', to: [['bob', 'corp.example'].join('@')], subject: '测试', text: '正文', updatedAt: Date.now() } },
  }), async () => ({ ok: true, status: 200, data: { id: 'sj_sync', state: 'cancelled' } }));
  let dockR;
  await act(async () => { dockR = TestRenderer.create(React.createElement(ui.MailInputDock, { store: dockStore, sessionId: 's1' })); });
  const undoBtn = dockR.root.findAllByType('button').find((b) => textOf(b) === '撤销发送');
  await act(async () => { undoBtn.props.onClick(); await new Promise((res) => setTimeout(res, 10)); });
  assert.equal(dockStore.getSnapshot().chatSendCardBySession.s1.phase, 'draft');
  assert.equal(dockStore.getSnapshot().chatSendCardBySession.s1.sendJobId, undefined);
  await act(async () => { dockR.unmount(); });

  // 4. MailRightPane CC toggle switches draft creation kind between reply and reply_all
  const draftKinds = [];
  const rpStore = makeStore(makeConnectedSnap({
    rightPaneTargetBySession: { s1: { mode: 'reply', messageId: 'm_cc' } },
  }), async (path, init) => {
    if (path === '/messages/m_cc') {
      return {
        ok: true, status: 200,
        data: {
          id: 'm_cc', folderId: 'inbox', subject: '多方邮件', spamState: 'clean',
          from: { name: 'Bob', email: ['bob', 'corp.example'].join('@') },
          to: [{ name: 'Alice', email: ['alice', 'corp.example'].join('@') }],
          cc: [{ name: 'Carol', email: ['carol', 'corp.example'].join('@') }],
          receivedAt: '2026-12-30T08:00:00.000Z',
          bodyView: { kind: 'text', text: '正文' },
          attachments: [],
        },
      };
    }
    if (path === '/drafts' && init?.method === 'POST') {
      draftKinds.push(JSON.parse(init.body).kind);
      return { ok: true, status: 201, data: { draftId: 'dr_cc', revision: 1, draftDigest: 'dig_cc' } };
    }
    if (path === '/drafts/dr_cc' && !init?.method) {
      return { ok: true, status: 200, data: { draftId: 'dr_cc', kind: draftKinds.at(-1), revision: 1, state: 'active', to: [['bob', 'corp.example'].join('@')], cc: draftKinds.at(-1) === 'reply_all' ? [['carol', 'corp.example'].join('@')] : [], bcc: [], subject: 'Re: 多方邮件', text: '', draftDigest: 'dig_cc' } };
    }
    if (path === '/drafts/dr_cc' && init?.method === 'PATCH') {
      return { ok: true, status: 200, data: { draftId: 'dr_cc', kind: draftKinds.at(-1), revision: 2, state: 'active', to: [['bob', 'corp.example'].join('@')], cc: [['carol', 'corp.example'].join('@')], bcc: [], subject: 'Re: 多方邮件', text: '好的', draftDigest: 'dig_cc2' } };
    }
    return { ok: true, status: 200, data: {} };
  });
  let rpR;
  await act(async () => {
    rpR = TestRenderer.create(React.createElement(ui.MailRightPane, { store: rpStore, sessionId: 's1' }));
    await new Promise((res) => setTimeout(res, 15));
  });
  const ccToggle = rpR.root.findByProps({ 'data-testid': 'fmail-right-pane-reply-all-toggle' });
  await act(async () => { ccToggle.props.onClick(); });
  const ta = rpR.root.findByProps({ 'aria-label': '快速回复正文' });
  await act(async () => { ta.props.onChange({ target: { value: '好的' } }); });
  const saveReply = rpR.root.findAllByType('button').find((b) => textOf(b) === '保存草稿');
  await act(async () => { saveReply.props.onClick(); await new Promise((res) => setTimeout(res, 15)); });
  assert.deepEqual(draftKinds, ['reply_all']);
  await act(async () => { rpR.unmount(); });

  // 5. TodosPanel shows commitment in 'all' tab count and opens commitment evidence drawer
  const tdStore = makeStore(makeConnectedSnap({ globalToastMounted: true }), async (path) => {
    if (path.startsWith('/todos?')) {
      return { ok: true, status: 200, data: { items: [], counts: { open: 0, waiting: 0, done: 0, dismissed: 0, all: 0 } } };
    }
    if (path.startsWith('/commitments')) {
      return { ok: true, status: 200, data: { items: [{ id: 'cm_t1', title: '核对合同条款', notes: '待法务反馈', counts: { confirmed: 0, total: 2 }, sourceMessageId: null }] } };
    }
    return { ok: true, status: 200, data: {} };
  });
  let tdR;
  await act(async () => {
    tdR = TestRenderer.create(React.createElement(ui.TodosPanel, { store: tdStore }));
    await new Promise((res) => setTimeout(res, 15));
  });
  const allTab = tdR.root.findAllByType('button').find((b) => textOf(b).includes('全部'));
  assert.ok(textOf(allTab).includes('1'), 'all tab count must include commitments');
  await act(async () => { allTab.props.onClick(); await new Promise((res) => setTimeout(res, 15)); });
  const evBtn = tdR.root.findAllByType('button').find((b) => textOf(b) === '依据');
  assert.ok(evBtn);
  await act(async () => { evBtn.props.onClick(); await new Promise((res) => setTimeout(res, 10)); });
  assert.ok(tdR.root.findByProps({ 'data-testid': 'fmail-commitment-evidence-card' }));
  assert.ok(textOf(tdR.root.findByProps({ 'data-testid': 'fmail-commitment-evidence-card' })).includes('待法务反馈'));
  await act(async () => { tdR.unmount(); });
});

test('P1 AttachmentLightbox: dangerousOpen tab marker and OOXML timeout auto-fallback to fast mode', async () => {
  const ui = loadClient({
    fetch: async (url) => {
      if (String(url).includes('mode=high-fidelity')) {
        return new Response(JSON.stringify({ error: { code: 'TRANSPORT_UNAVAILABLE', details: { reason: 'parse-timeout' } } }), {
          status: 504,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ preview: { kind: 'docx', blocks: [{ type: 'paragraph', runs: [{ text: '极速预览正文' }] }], truncated: false }, highFidelityAvailable: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const atts = [
    { id: 'a_docx', fileName: 'report.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', byteSize: 1024, cache: { status: 'ready' } },
    { id: 'a_sh', fileName: 'run.sh', mimeType: 'text/plain', byteSize: 120, cache: { status: 'ready', dangerousOpen: true } },
  ];
  let lbR;
  await act(async () => {
    lbR = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
      messageId: 'm_lb',
      attachment: atts[0],
      attachments: atts,
      onSelectAttachment() {},
      supportsAttachmentDownload: true,
      onClose() {},
    }));
    await new Promise((res) => setTimeout(res, 20));
  });
  const tabs = lbR.root.findAllByProps({ role: 'tab' });
  const dangerTab = tabs.find((t) => textOf(t).includes('run.sh'));
  assert.ok(dangerTab);
  assert.equal(dangerTab.props['data-danger'], 'true');
  assert.ok(textOf(dangerTab).includes('需确认'));

  const hifiBtn = lbR.root.findByProps({ 'data-testid': 'fmail-lightbox-mode-hifi' });
  await act(async () => { hifiBtn.props.onClick(); await new Promise((res) => setTimeout(res, 30)); });
  assert.ok(textOf(lbR.root.findByProps({ 'data-testid': 'fmail-hifi-fallback-bar' })).includes('超时'));
  await act(async () => { lbR.unmount(); });
});

test('P0 client.ts static contract guards: turnTail inject(sessionId) + environments.getSnapshot normalization', () => {
  const src = readFileSync(join(PKG_ROOT, 'src/client.ts'), 'utf8');
  assert.match(src, /inject:\s*\(sessionId[^)]*\)\s*=>\s*\(\{\s*sessionId\s*\}\)/u);
  assert.ok(src.includes('latestTurnSeqBySession'));
  assert.ok(src.includes('environmentId'));
});

test('CORP-DSH-PLAN-055 Gate 2 regressions: MailEmbeddedChatPane hook order & compact starters, QuickOverlay anchor-height effectiveTier, and Compose/EmbeddedChat mutual exclusion', async () => {
  // 1. Static + runtime hook-order guard on MailEmbeddedChatPane (prevents React #310 on open=false -> open=true)
  const embeddedSrc = readFileSync(join(PKG_ROOT, 'src/ui/MailEmbeddedChatPane.tsx'), 'utf8');
  const earlyReturnIdx = embeddedSrc.indexOf('if (!open || snap.iamDenied) return null;');
  assert.ok(earlyReturnIdx > 0, 'MailEmbeddedChatPane must keep early return guard');
  const afterEarlyReturn = embeddedSrc.slice(earlyReturnIdx);
  assert.doesNotMatch(
    afterEarlyReturn,
    /\bReact\.(useEffect|useLayoutEffect|useMemo|useCallback|useState|useRef)\s*\(/u,
    'MailEmbeddedChatPane must not invoke React hooks after early return (prevents React Error #310)',
  );

  // Runtime transition: mount closed (open=false), then open (open=true) with long subject
  const ui = loadClient();
  const baseSnap = makeConnectedSnap({
    embeddedChat: { open: false, status: 'idle', workspaceId: 'ws_1', workspaceTitle: '小原邮件工作区', sessionId: null },
  });
  const embeddedStore = makeStore(baseSnap);
  let ecR;
  await act(async () => {
    ecR = TestRenderer.create(React.createElement(ui.MailEmbeddedChatPane, {
      store: embeddedStore,
      bridge: null,
      activeMessage: { id: 'm1', folderId: '1', subject: '【年度架构治理与平台演进】2027年第一季度跨部门协同方案评审与关键里程碑确认通知', spamState: 'clean' },
    }));
  });
  assert.equal(ecR.toJSON(), null, 'Closed MailEmbeddedChatPane renders null');

  await act(async () => {
    embeddedStore.emit({
      embeddedChat: {
        open: true,
        status: 'ready',
        workspaceId: 'ws_1',
        workspaceTitle: '小原邮件工作区',
        sessionId: 'sid_1',
        linkedMessageId: 'm1',
        linkedSubject: '【年度架构治理与平台演进】2027年第一季度跨部门协同方案评审与关键里程碑确认通知',
      },
    });
  });
  assert.ok(ecR.root.findByProps({ 'data-testid': 'fmail-embedded-chat-pane' }), 'Opening MailEmbeddedChatPane renders cleanly without React #310');
  await act(async () => { ecR.unmount(); });

  // 2. MailEmbeddedChatPane compact 3-col starter grid & 24-char headline truncation
  assert.ok(embeddedSrc.includes('embedded.linkedSubject.length > 24'), 'MailEmbeddedChatPane must truncate long subjects in empty headline');
  const layoutCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/layout.css'), 'utf8');
  assert.match(layoutCss, /\.fmail-embedded-chat-starter-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/u);

  // 3. QuickOverlay derives effectiveTier from anchorPos.maxHeight & minimal CSS hides secondary bars
  const quickSrc = readFileSync(join(PKG_ROOT, 'src/ui/QuickOverlay.tsx'), 'utf8');
  assert.ok(quickSrc.includes('anchorPos && anchorPos.maxHeight <= 310'), 'QuickOverlay must downgrade to minimal when anchor maxHeight <= 310');
  assert.ok(quickSrc.includes('anchorPos && anchorPos.maxHeight <= 460'), 'QuickOverlay must downgrade to compact when anchor maxHeight <= 460');
  assert.ok(quickSrc.includes('data-tier={effectiveTier}'), 'QuickOverlay layer must bind data-tier to effectiveTier');
  const capsuleCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/capsule-overlay.css'), 'utf8');
  assert.match(capsuleCss, /\.fmail-quick-overlay-layer\[data-tier="minimal"\]\s+\.fmail-quick-scope-bar/u);

  // 4. App.tsx mutual exclusion (openDraftFor / openDraftById close embeddedChat; topbar 小原 guards < 1440px when composeDraft active)
  const appSrc = readFileSync(join(PKG_ROOT, 'src/ui/App.tsx'), 'utf8');
  const openDraftByIdBlock = appSrc.slice(appSrc.indexOf('const openDraftById'), appSrc.indexOf('const openDraftFor'));
  const openDraftForBlock = appSrc.slice(appSrc.indexOf('const openDraftFor'), appSrc.indexOf('const refreshDrafts'));
  assert.ok(openDraftByIdBlock.includes('store.closeEmbeddedChat?.()'), 'openDraftById must close embeddedChat');
  assert.ok(openDraftForBlock.includes('store.closeEmbeddedChat?.()'), 'openDraftFor must close embeddedChat');
  assert.ok(appSrc.includes('请先保存或收起当前草稿，再展开小原对话'), 'topbar 小原 must guard opening over composeDraft at < 1440px');

  // 5. workbench.css collapses multi-column Today/Todos/Knowledge grids when embeddedChat is open at <= 1320px
  const workbenchCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/workbench.css'), 'utf8');
  assert.match(
    workbenchCss,
    /@container\s+fmail-root\s+\(max-width:\s*1320px\)[\s\S]*?\[data-embedded-chat-open="true"\]\s+\.fmail-todos-layout\[data-has-evidence="true"\]/u,
    'workbench.css must collapse multi-column workbenches when embeddedChat is open at <= 1320px',
  );

  // 6. G1–G7 gap-closure ratchets: Reader stage min-height, Lightbox single-row tabs & 小原 button, TodosPanel 2-col placeholder, brand CTA
  const listReaderCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/list-reader.css'), 'utf8');
  assert.match(listReaderCss, /\.fmail-reader-stage\s*\{[^}]*flex:\s*1\s+0\s+auto;[^}]*min-height:\s*360px/u, 'G1: .fmail-reader-stage must never crush iframe to min-height: 0');
  const overlaysCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/overlays.css'), 'utf8');
  assert.match(overlaysCss, /\.fmail-lightbox-tabs\s*\{[^}]*flex-wrap:\s*nowrap/u, 'G5: .fmail-lightbox-tabs must keep single-row horizontal scroll');
  assert.match(appSrc, /data-compact-sr=\{canBrowseLocal \? 'true' : undefined\}/u, 'G2: topbar brand title must compact-sr when workspace tabs are visible');
  assert.match(appSrc, /data-variant="brand"[\s\S]*?写邮件/u, 'G2: topbar compose button must use brand CTA variant');
  assert.match(workbenchCss, /\.fmail-floating-island\s*\{[^}]*border-radius:\s*999px/u, 'G4: floating multi-select island must use frosted glass pill radius');

  // 7. AttachmentLightbox renders 小原 button when onAskInChat is provided and calls it after closing
  let lightboxClosed = 0;
  let lightboxAskArgs = null;
  let lbR;
  await act(async () => {
    lbR = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
      messageId: 'm_lb_1',
      attachment: {
        id: 'att_1',
        fileName: '架构评审.txt',
        mimeType: 'text/plain',
        byteSize: 128,
        cache: { status: 'failed', errorCode: 'NOT_FOUND' },
      },
      onAskInChat: (forceNew) => { lightboxAskArgs = forceNew; },
      onClose: () => { lightboxClosed += 1; },
    }));
  });
  const askBtn = lbR.root.findByProps({ 'data-testid': 'fmail-lightbox-ask-ai-btn' });
  assert.equal(askBtn.props.title, '问小原 · 总结或拟稿');
  await act(async () => {
    askBtn.props.onClick({ metaKey: false, ctrlKey: false, shiftKey: false });
  });
  assert.equal(lightboxClosed, 1, 'Lightbox 小原 click must close modal first');
  assert.equal(lightboxAskArgs, false, 'Lightbox 小原 click must invoke onAskInChat');
  await act(async () => { lbR.unmount(); });

  // 8. TodosPanel renders 2-col placeholder inspector before row click and swaps to active evidence drawer on click
  const todoPlaceholderStore = {
    getSnapshot: () => ({ globalToastMounted: false }),
    subscribe: () => () => {},
    announce: () => {},
    apiFetch: async (path) => {
      if (path.startsWith('/todos')) {
        return {
          ok: true,
          status: 200,
          data: {
            items: [{
              id: 'td_p1',
              title: '复核 Q4 评审方案',
              status: 'open',
              priority: 'high',
              messageId: 'm_p1',
              messageFolderId: '1',
              messageSubject: 'Q4 方案',
              lifecycleBucket: 'active',
            }],
          },
        };
      }
      if (path.startsWith('/commitments')) return { ok: true, status: 200, data: { items: [] } };
      if (path === '/messages/m_p1') {
        return {
          ok: true,
          status: 200,
          data: { id: 'm_p1', folderId: '1', spamState: 'clean', from: { name: '张伟', email: ['zhang.wei', 'corp.example'].join('@') }, subject: 'Q4 方案', bodyView: { kind: 'text', text: '详情摘要' } },
        };
      }
      return { ok: true, status: 200, data: {} };
    },
  };
  let tpR;
  await act(async () => {
    tpR = TestRenderer.create(React.createElement(ui.TodosPanel, { store: todoPlaceholderStore }));
  });
  assert.equal(tpR.root.findAllByProps({ className: 'fmail-evidence-drawer fmail-evidence-placeholder' }).length, 1, 'G7: TodosPanel must render empty 2-col placeholder before selection');
  assert.equal(tpR.root.findAllByProps({ 'data-testid': 'fmail-todo-evidence-drawer' }).length, 0);
  const evidenceBtn = tpR.root.findAllByType('button').find((b) => textOf(b) === '依据');
  await act(async () => { evidenceBtn.props.onClick(); });
  assert.equal(tpR.root.findAllByProps({ 'data-testid': 'fmail-todo-evidence-drawer' }).length, 1, 'G7: clicking 依据 must open active evidence drawer');
  assert.equal(tpR.root.findAllByProps({ className: 'fmail-evidence-drawer fmail-evidence-placeholder' }).length, 0);
  await act(async () => { tpR.unmount(); });

  // 9. U1–U5 Stitch craftsmanship ratchets: de-boxed Reader contact header, MailList aligned sender axis, progressive hover row actions, 880px search split
  assert.match(listReaderCss, /\.fmail-contact-card\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/u, 'U1: .fmail-contact-card must stay borderless and transparent at rest');
  assert.match(workbenchCss, /\.fmail-linked-todos-row\s*\{[^}]*padding:\s*0;/u, 'U1: .fmail-linked-todos-row must not double-indent inside reader header');
  const mailListSrc = readFileSync(join(PKG_ROOT, 'src/ui/MailList.tsx'), 'utf8');
  const senderBlock = mailListSrc.slice(mailListSrc.indexOf('<span className="fmail-list-sender">'), mailListSrc.indexOf('<span className="fmail-list-meta-right">'));
  assert.doesNotMatch(senderBlock, /fmail-prio-badge/u, 'U2: MailList must keep priority badge out of Row 1 sender axis');
  assert.match(workbenchCss, /\.fmail-row-hover-actions/u, 'U3: workbench.css must support progressive hover row actions');
  assert.match(workbenchCss, /\.fmail-modal\.fmail-search-modal\s*\{[^}]*width:\s*min\(880px,/u, 'U5: GlobalSearchModal must use 880px split width matching F12');
});
