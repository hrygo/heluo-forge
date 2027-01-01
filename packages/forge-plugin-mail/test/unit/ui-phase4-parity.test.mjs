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
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function loadClient() {
  let captured = null;
  const keyListeners = [];
  const documentStub = {
    hidden: false,
    body: {},
    activeElement: null,
    addEventListener(type, fn) {
      if (type === 'keydown') keyListeners.push(fn);
    },
    removeEventListener(type, fn) {
      const idx = keyListeners.indexOf(fn);
      if (idx >= 0) keyListeners.splice(idx, 1);
    },
    querySelector() { return null; },
    createElement() { return { dataset: {}, textContent: '', remove() {} }; },
    head: { appendChild() {} },
  };
  const sandbox = {
    window: {
      innerHeight: 760,
      __ModuleLoader__: { load(definition) { captured = definition; } },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: () => 1,
      clearInterval: () => {},
      addEventListener() {},
      removeEventListener() {},
    },
    document: documentStub,
    URLSearchParams,
    AbortController,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: () => 1,
    clearInterval: () => {},
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  const exports = captured.factory((id) => {
    if (id === 'react') return React;
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return {};
    throw new Error(`unexpected import: ${id}`);
  });
  return { exports, keyListeners };
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  return collectText(node.children);
}

function makeStore(apiHandler, snapPatch = {}) {
  const navs = [];
  const handoffs = [];
  const announcements = [];
  const snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    quickOverlayOpen: true,
    priorityUnreadCount: 2,
    outstandingCommitmentsCount: 1,
    bootstrap: {
      account: { accountId: 'acc_p4', email: addr('alice') },
      bound: true,
      auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2026-12-29T00:00:00.000Z' },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: false, supportsReadState: true },
      settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, updatedAt: '2026-12-29T00:00:00.000Z' },
      sync: { inFlight: false },
      unreadCount: 5,
      activeDraftCount: 1,
      legacyConflict: { detected: false, pluginId: null },
    },
    ...snapPatch,
  };
  return {
    navs,
    handoffs,
    announcements,
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refreshBootstrap: async () => snap.bootstrap,
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce: (m) => announcements.push(m),
    setOffline() {},
    setUnreadCount() {},
    setActiveDraftCount() {},
    setQuickOverlayOpen(open) { snap.quickOverlayOpen = open; },
    requestNavigation: (nav) => navs.push(nav),
    openMailPanel: () => true,
    handoffToChatDraft: async (text) => { handoffs.push(text); return 'draft'; },
    apiFetch: apiHandler,
  };
}

test('QuickOverlay renders Zone 1 metrics, Zone 2A headline + metadata, Zone 2B 5 prompts, Zone 3 5-view Dock, and minimal tab toggle', async () => {
  const { exports } = loadClient();
  const apiCalls = [];
  const store = makeStore(async (path, init) => {
    apiCalls.push({ path, method: init?.method });
    if (path === '/quick-summary') {
      return {
        ok: true,
        status: 200,
        data: {
          counts: { unreadClean: 4, priorityUnread: 2, activeDrafts: 1, pendingConfirmations: 0, activeJobs: 0, outstandingCommitments: 1 },
          briefingHeadline: '今日 2 封 P0 待处理，1 项回执临期',
          relayBanner: null,
          items: [{
            id: 'm_q1', folderId: 'inbox', subject: '紧急评审', from: { name: 'Boss', email: addr('boss') },
            receivedAt: '2026-12-29T01:00:00.000Z', isRead: false, priority: 'P0', hasAttachment: true, replied: true,
          }],
        },
      };
    }
    if (path === '/messages/m_q1/handoff-draft') {
      return {
        ok: true,
        status: 200,
        data: {
          prompt: '@[紧急评审](forge-mail:msg:m_q1) 请帮我分析这封邮件。',
          shortPrompt: '请帮我分析这封邮件。',
          reference: { source: 'forge-mail', ref: 'forge-mail:msg:m_q1', label: '紧急评审', appearance: 'file', clipboardText: '邮件：紧急评审' },
        },
      };
    }
    return { ok: false, status: 404, code: 'NOT_FOUND' };
  });

  // Capsule stays synced with total unreadCount (priorityUnread stays in tooltip per F6).
  let capRenderer;
  await act(async () => { capRenderer = TestRenderer.create(React.createElement(exports.ComposerCapsule, { store })); });
  const capBadge = capRenderer.root.findByProps({ className: 'fmail-capsule-badge' });
  assert.equal(collectText(capBadge.children), '5');
  assert.ok(capRenderer.root.findByProps({ className: 'fmail-capsule-main' }).props.title.includes('重点未读 2 封'));
  await act(async () => { capRenderer.unmount(); });

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(exports.QuickOverlay, { store, viewportHeight: 820 }));
  });
  await act(async () => { await Promise.resolve(); });

  const text = collectText(renderer.toJSON());
  assert.ok(text.includes('未读 4'));
  assert.ok(text.includes('重点 2'));
  assert.ok(text.includes('待回执 1'));
  assert.ok(text.includes('今日 2 封 P0 待处理'));
  assert.ok(renderer.root.findByProps({ className: 'fmail-quick-attach-icon', role: 'img', 'aria-label': '含附件' }));
  const listText = collectText(renderer.root.findByProps({ className: 'fmail-quick-list' }));
  assert.equal(listText.includes('附件'), false);
  assert.ok(text.includes('含附件'));
  assert.ok(text.includes('已回复'));
  assert.ok(text.includes('帮我起草回复'));

  // Dock C dispatches openComposeNew (test while overlay is open & pinned or before auto-close).
  const dockCompose = renderer.root.findAllByType('button').find((b) => collectText(b).includes('写邮件'));
  await act(async () => { dockCompose.props.onClick(); });
  assert.ok(store.navs.some((n) => n.openComposeNew === true));
  await act(async () => { renderer.unmount(); });

  // Re-open overlay to verify Card 5 invokes DLP-checked POST /messages/:id/handoff-draft and closes on unpinned handoff.
  store.setQuickOverlayOpen(true);
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(exports.QuickOverlay, { store, viewportHeight: 820 }));
  });
  await act(async () => { await Promise.resolve(); });
  const card5 = renderer.root.findAllByType('button').find((b) => collectText(b).includes('帮我起草回复'));
  await act(async () => { card5.props.onClick(); });
  assert.ok(apiCalls.some((c) => c.path === '/messages/m_q1/handoff-draft' && c.method === 'POST'));
  assert.deepEqual(JSON.parse(JSON.stringify(store.handoffs)), [{
    prompt: '@[紧急评审](forge-mail:msg:m_q1) 请帮我分析这封邮件。',
    shortPrompt: '请帮我分析这封邮件。',
    reference: { source: 'forge-mail', ref: 'forge-mail:msg:m_q1', label: '紧急评审', appearance: 'file', clipboardText: '邮件：紧急评审' },
  }]);
  assert.equal(store.getSnapshot().quickOverlayOpen, false);
  await act(async () => { renderer.unmount(); });

  // Minimal tier (< 520px) exposes segmented Mail / Quick Prompts toggle.
  store.setQuickOverlayOpen(true);
  let minRenderer;
  await act(async () => {
    minRenderer = TestRenderer.create(React.createElement(exports.QuickOverlay, { store, viewportHeight: 460 }));
  });
  await act(async () => { await Promise.resolve(); });
  assert.ok(collectText(minRenderer.toJSON()).includes('快捷提问'));
  await act(async () => { minRenderer.unmount(); });
});

test('TodayWorkbench renders pending confirmations, plan capacity N/5, waiting commitment create, reconcile, waive, and recalc receipt', async () => {
  const { exports } = loadClient();
  const calls = [];
  const store = makeStore(async (path, init) => {
    calls.push({ path, method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
    if (path === '/today') {
      return {
        ok: true,
        status: 200,
        data: {
          generatedAt: '2026-12-29T01:00:00.000Z',
          todayDate: '2026-12-29',
          counts: { unreadClean: 2, snoozedCount: 0, openTodoCount: 1, waitingTodoCount: 0, followingTodoCount: 0, todayTodoCount: 1, pendingSends: 1, outstandingCommitments: 1 },
          focusMessages: [{ id: 'm_f1', folderId: 'inbox', subject: '重点事项', from: { name: 'Lead', email: addr('lead') }, snippet: '', receivedAt: '2026-12-29T01:00:00.000Z', isRead: false, priority: 'P0' }],
          pendingConfirmations: [{ confirmationId: 'cnf_1', draftId: 'dr_9', expiresAt: '2026-12-29T02:00:00.000Z', challengeCount: 2 }],
          outstandingCommitments: [],
          views: {
            today: { focusMessages: [], todos: [{ id: 'td_1', messageId: null, messageSubject: null, messageFolderId: null, title: '核对预算', status: 'open', priority: 'high', dueDate: '2026-12-29', lifecycleBucket: 'active', waitingOn: '', waitingSince: null, plannedFor: '2026-12-29', snoozedUntil: null, version: 1 }], urgentCommitments: [], pendingConfirmations: [] },
            waiting: {
              todos: [],
              commitments: [{
                id: 'cm_1', sourceMessageId: 'm_out1', sourceFolderId: 'sent', title: '收集季度总结', status: 'waiting', deadlineDate: '2026-12-30', nextFollowUpAt: null, notes: '', version: 1, createdAt: '', updatedAt: '', reminderTier: 'd1',
                receipts: [{ id: 'rc_1', commitmentId: 'cm_1', recipientEmail: addr('bob'), recipientName: 'Bob', status: 'pending', receiptMessageId: null, receiptSubject: null, receiptReceivedAt: null, matchedBy: 'manual', note: '', updatedAt: '' }],
                counts: { total: 1, confirmed: 0, pendingConfirmation: 0, pending: 1, waived: 0 }, canComplete: false,
              }],
            },
            following: { todos: [] },
          },
          latestRecalcReceipt: { evaluatedCount: 12, changedCount: 3, appliedAt: '2026-12-29T00:50:00.000Z' },
          briefingSummary: { headline: '1 封重点待处理', emptyWindow: false },
        },
      };
    }
    return { ok: true, status: 200, data: {} };
  });

  const draftsOpened = [];
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(exports.TodayWorkbench, {
      store,
      onOpenMessage() {},
      onOpenDraft: (id) => draftsOpened.push(id),
      onOpenBriefing() {},
      onOpenTodos() {},
    }));
  });
  await act(async () => { await Promise.resolve(); });

  const todayText = collectText(renderer.toJSON());
  assert.ok(todayText.includes('待人工确认发送（1）'));
  assert.ok(todayText.includes('今日已承载 1 / 5'));
  assert.equal(todayText.includes('今日已排期'), false);
  assert.ok(todayText.includes('最近规则重算：评估 12 封 · 变更 3 封'));

  const goConfirm = renderer.root.findAllByType('button').find((b) => collectText(b) === '前往确认');
  await act(async () => { goConfirm.props.onClick(); });
  assert.deepEqual(draftsOpened, ['dr_9']);

  // Switch to Waiting tab -> reconcile + waive + open create form.
  const waitingTab = renderer.root.findAllByType('button').find((b) => collectText(b).startsWith('等待中'));
  await act(async () => { waitingTab.props.onClick(); });

  const reconcileBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '自动核对回执');
  await act(async () => { reconcileBtn.props.onClick(); });
  assert.ok(calls.some((c) => c.path === '/commitments/cm_1/reconcile' && c.method === 'POST'));

  const waiveBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '免回');
  await act(async () => { waiveBtn.props.onClick(); });
  assert.ok(calls.some((c) => c.path === '/commitments/cm_1/receipts/rc_1' && c.body?.status === 'waived'));

  const newCmBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '新建派单追踪');
  await act(async () => { newCmBtn.props.onClick(); });
  assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-new-commitment-form' }));
  await act(async () => { renderer.unmount(); });
});

test('TemplatesPanel supports CRUD with inline delete confirm and KnowledgeWorkbench filters + source mail link', async () => {
  const { exports } = loadClient();
  const calls = [];
  const store = makeStore(async (path, init) => {
    calls.push({ path, method: init?.method });
    if (path === '/templates' && (!init?.method || init.method === 'GET')) {
      return {
        ok: true,
        status: 200,
        data: {
          builtin: [{ id: 'office-standard', name: '日常正式办公', description: '通用', source: 'builtin' }],
          custom: [{ id: 'tpl_1', name: '季度盘点', description: '盘点模板', bodyTemplate: '日期 {{date}} 发件 {{sender}}', version: 1, source: 'custom' }],
        },
      };
    }
    if (path === '/knowledge') {
      return {
        ok: true,
        status: 200,
        data: {
          items: [
            { id: 'k1', kind: 'decision', title: '架构决议', summary: '通过', tags: ['v2'], sourceMessageId: 'm_src1', status: 'confirmed', version: 1 },
            { id: 'k2', kind: 'summary', title: '草稿纪要', summary: '待审', tags: [], sourceMessageId: null, status: 'draft', version: 1 },
          ],
        },
      };
    }
    return { ok: true, status: 200, data: { deleted: true } };
  });

  const openedMsgs = [];
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(exports.KnowledgeWorkbench, {
      store,
      onOpenMessage: (fid, mid) => openedMsgs.push([fid, mid]),
    }));
  });
  await act(async () => { await Promise.resolve(); });

  const srcBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '查看原邮件');
  await act(async () => { srcBtn.props.onClick(); });
  assert.deepEqual(openedMsgs, [['', 'm_src1']]);

  // Filter to draft hides confirmed card.
  const statusSelect = renderer.root.findByProps({ 'aria-label': '筛选知识状态' });
  await act(async () => { statusSelect.props.onChange({ target: { value: 'draft' } }); });
  assert.equal(collectText(renderer.toJSON()).includes('架构决议'), false);
  assert.ok(collectText(renderer.toJSON()).includes('草稿纪要'));

  // Switch to 办公模板 tab & inline two-step delete.
  const tplTab = renderer.root.findAllByType('button').find((b) => collectText(b) === '办公模板');
  await act(async () => { tplTab.props.onClick(); });
  await act(async () => { await Promise.resolve(); });
  assert.ok(collectText(renderer.toJSON()).includes('季度盘点'));
  const delBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '删除');
  await act(async () => { delBtn.props.onClick(); });
  const confirmDelBtn = renderer.root.findAllByType('button').find((b) => collectText(b) === '确认删除');
  await act(async () => { confirmDelBtn.props.onClick(); });
  assert.ok(calls.some((c) => c.path === '/templates/tpl_1' && c.method === 'DELETE'));
  await act(async () => { renderer.unmount(); });
});

test('craftsmanship regression guards: Chinese chat card labels, inline delete confirms, rule bounds, Settings diagnostics, and single All chip', async () => {
  const { exports } = loadClient();
  const apiCalls = [];
  const store = makeStore(async (path, init) => {
    apiCalls.push({ path, method: init?.method });
    if (path === '/knowledge') return { ok: true, status: 200, data: { items: [] } };
    if (path === '/folders') return { ok: true, status: 200, data: { folders: [{ id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 0 }] } };
    if (path.startsWith('/send-jobs')) return { ok: true, status: 200, data: { items: [] } };
    if (path.startsWith('/messages')) return { ok: true, status: 200, data: { items: [], nextCursor: null } };
    if (path.startsWith('/todos')) {
      return {
        ok: true,
        status: 200,
        data: {
          items: [{ id: 'td_del', messageId: 'm_1', messageSubject: '主题', messageFolderId: 'inbox', title: '待删除任务', status: 'open', priority: 'high', dueDate: null, lifecycleBucket: 'active', waitingOn: '', plannedFor: null, version: 1 }],
        },
      };
    }
    if (path === '/priority-rules') {
      return {
        ok: true,
        status: 200,
        data: {
          rules: [
            { id: 'r1', label: '规则一', mode: 'watch', targetPriority: 'P1', enabled: true, ordinal: 1, match: { fromDomains: ['corp.example'], fromEmails: [], subjectKeywords: [], toOnly: true } },
            { id: 'r2', label: '规则二', mode: 'watch', targetPriority: 'P1', enabled: true, ordinal: 2, match: { fromDomains: [], fromEmails: [], subjectKeywords: ['周报'], toOnly: false } },
          ],
          latestReceipt: null,
        },
      };
    }
    if (path === '/settings') {
      return { ok: true, status: 200, data: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, signatureText: '', internalDomains: ['corp.example'], updatedAt: null } };
    }
    if (path === '/contact-bindings') return { ok: true, status: 200, data: { bindings: [] } };
    if (path === '/protected-recipients') return { ok: true, status: 200, data: { status: 'ready', version: 1, recipients: [], available: true } };
    return { ok: true, status: 200, data: { deleted: true } };
  }, {
    bootstrap: {
      account: { accountId: 'acc_craft', email: addr('alice') },
      bound: true,
      auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2026-12-29T00:00:00.000Z' },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: false, supportsReadState: true, supportsAttachmentDownload: true, supportsRecall: true },
      settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, updatedAt: '2026-12-29T00:00:00.000Z' },
      sync: { inFlight: false },
      unreadCount: 1,
      activeDraftCount: 0,
      legacyConflict: { detected: false, pluginId: null },
    },
  });

  // 1. MailChatCards maps raw enums to natural Chinese labels.
  let cardRenderer;
  await act(async () => {
    cardRenderer = TestRenderer.create(React.createElement(React.Fragment, null,
      React.createElement(exports.MailToolViewCard, { store, block: { meta: { kind: 'mail-knowledge', cardCount: 1, ruleCount: 2, cards: [{ id: 'k1', title: '决议', kind: 'contact_note' }] } } }),
      React.createElement(exports.MailToolViewCard, { store, block: { meta: { kind: 'mail-todos', total: 1, items: [{ id: 't1', title: '核查', priority: 'high' }] } } }),
      React.createElement(exports.MailToolViewCard, { store, block: { meta: { kind: 'mail-context', messageId: 'm1', subject: '已发', messageCount: 1, recallStatus: 'recall_unverified' } } }),
    ));
  });
  const cardText = collectText(cardRenderer.toJSON());
  assert.ok(cardText.includes('联系人备注') && !cardText.includes('contact_note'));
  assert.ok(cardText.includes('高优') && !cardText.includes('high'));
  assert.ok(cardText.includes('撤回待核验') && !cardText.includes('recall_unverified'));
  await act(async () => { cardRenderer.unmount(); });

  // 2. TodosPanel inline two-step delete confirm (via App 待办 tab).
  let todoRenderer;
  await act(async () => {
    todoRenderer = TestRenderer.create(React.createElement(exports.App, { store }));
    await Promise.resolve();
  });
  await act(async () => {
    todoRenderer.root.findAllByType('button').find((b) => collectText(b) === '待办').props.onClick();
    await Promise.resolve();
  });
  await act(async () => { await Promise.resolve(); });
  await act(async () => {
    todoRenderer.root.findAllByType('button').find((b) => collectText(b) === '删除').props.onClick();
  });
  assert.equal(apiCalls.some((c) => c.method === 'DELETE'), false);
  await act(async () => {
    todoRenderer.root.findAllByType('button').find((b) => collectText(b) === '确认删除').props.onClick();
  });
  assert.ok(apiCalls.some((c) => c.path === '/todos/td_del' && c.method === 'DELETE'));
  await act(async () => { todoRenderer.unmount(); });

  // 3. PriorityRulesPanel disables first 上移 and last 下移, uses inline two-step delete (via KnowledgeWorkbench tab).
  let rulesRenderer;
  await act(async () => { rulesRenderer = TestRenderer.create(React.createElement(exports.KnowledgeWorkbench, { store })); });
  await act(async () => { await Promise.resolve(); });
  await act(async () => {
    rulesRenderer.root.findAllByType('button').find((b) => collectText(b) === '优先级规则').props.onClick();
    await Promise.resolve();
  });
  await act(async () => { await Promise.resolve(); });
  const moveUps = rulesRenderer.root.findAllByType('button').filter((b) => collectText(b) === '上移');
  const moveDowns = rulesRenderer.root.findAllByType('button').filter((b) => collectText(b) === '下移');
  assert.equal(moveUps[0].props.disabled, true);
  assert.equal(moveUps[1].props.disabled, false);
  assert.equal(moveDowns[0].props.disabled, false);
  assert.equal(moveDowns[1].props.disabled, true);
  await act(async () => {
    rulesRenderer.root.findAllByType('button').find((b) => collectText(b) === '删除').props.onClick();
  });
  assert.ok(rulesRenderer.root.findAllByType('button').some((b) => collectText(b) === '确认删除'));
  await act(async () => { rulesRenderer.unmount(); });

  // 4. Settings diagnostics exposes attachment download & recall capability rows.
  let settingsRenderer;
  await act(async () => { settingsRenderer = TestRenderer.create(React.createElement(exports.Settings, { store })); });
  await act(async () => { await Promise.resolve(); });
  const settingsText = collectText(settingsRenderer.toJSON());
  assert.ok(settingsText.includes('附件安全下载'));
  assert.ok(settingsText.includes('发后撤回'));
  await act(async () => { settingsRenderer.unmount(); });

  // 5. MailList keeps the list scroll clean with zero inline filter chip rows or P0/P1/P2 jargon.
  let listRenderer;
  await act(async () => {
    listRenderer = TestRenderer.create(React.createElement(exports.MailList, {
      items: [{ id: 'm1', folderId: 'inbox', spamState: 'clean', isRead: false, priority: 'P0', from: { name: 'A', email: addr('a') }, subject: 'S', snippet: '', receivedAt: '2026-12-29T00:00:00.000Z', hasHtml: false }],
      selectedId: null,
      onSelect() {},
      loading: false,
    }));
  });
  const listText = collectText(listRenderer.toJSON());
  assert.ok(listText.includes('紧急'));
  assert.equal(listText.includes('P0'), false);
  assert.equal(listRenderer.root.findAllByProps({ className: 'fmail-prio-filters' }).length, 0);
  await act(async () => { listRenderer.unmount(); });
});

test('Wave C: MailRightPane read/reply/SendGate and MailComposerDock relay/linkedContext chips', async () => {
  const { exports } = loadClient();
  const calls = [];
  const openedRight = [];
  const navs = [];
  let snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: {
      account: { accountId: 'acct_1', email: addr('owner') },
      bound: true,
      auth: { state: 'connected', email: addr('owner'), lastVerifiedAt: '2026-12-29T00:00:00.000Z' },
      transport: { available: true },
      capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true },
      settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, updatedAt: null },
      sync: { inFlight: false },
    },
    statusMessage: '',
    relayBanner: { kind: 'confirmation', id: 'cnf_1', draftId: 'dr_1', state: 'pending_confirmation', label: '1 封待确认发送', cancelBefore: null },
    linkedContext: { messageId: 'm_rp1', folderId: 'inbox', subject: '需求评审', spamState: 'clean' },
    rightPaneTarget: { mode: 'reply', messageId: 'm_rp1', folderId: 'inbox' },
  };
  const listeners = new Set();
  const emit = (patch) => { snap = { ...snap, ...patch }; for (const fn of listeners) fn(); };
  const store = {
    getSnapshot: () => snap,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    refreshBootstrap: async () => snap.bootstrap,
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce: () => {},
    setOffline: () => {},
    requestNavigation: (nav) => navs.push(nav),
    openMailPanel: () => true,
    openRightPane: (t) => { openedRight.push(t); return true; },
    setLinkedContext: (c) => emit({ linkedContext: c }),
    clearLinkedContext: () => emit({ linkedContext: null }),
    apiFetch: async (path, init = {}) => {
      calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (path === '/messages/m_rp1') {
        return {
          ok: true,
          status: 200,
          data: {
            id: 'm_rp1',
            folderId: 'inbox',
            spamState: 'clean',
            isRead: true,
            from: { name: '张三', email: addr('zhang') },
            to: [],
            cc: [],
            subject: '需求评审',
            receivedAt: '2026-12-29T01:00:00.000Z',
            bodyView: { kind: 'text', text: '请确认评审时间。' },
          },
        };
      }
      if (path === '/drafts' && init.method === 'POST') {
        return { ok: true, status: 201, data: { draftId: 'dr_rp1', revision: 1, draftDigest: 'dig1' } };
      }
      if (path === '/drafts/dr_rp1' && (!init.method || init.method === 'GET')) {
        return { ok: true, status: 200, data: { draftId: 'dr_rp1', kind: 'reply', revision: 1, state: 'active', to: [addr('zhang')], cc: [], bcc: [], subject: 'Re: 需求评审', text: '', draftDigest: 'dig1' } };
      }
      if (path === '/drafts/dr_rp1' && init.method === 'PATCH') {
        return { ok: true, status: 200, data: { draftId: 'dr_rp1', kind: 'reply', revision: 2, state: 'active', to: [addr('zhang')], cc: [], bcc: [], subject: 'Re: 需求评审', text: '收到', draftDigest: 'dig2' } };
      }
      if (path === '/drafts/dr_rp1/send') {
        return { ok: true, status: 200, data: { kind: 'confirmation', confirmationId: 'cnf_rp1', challenges: [{ kind: 'protected_recipients', matchedAddresses: [addr('zhang')], count: 1 }] } };
      }
      if (path === '/confirmations/cnf_rp1/confirm') {
        return { ok: true, status: 202, data: { sendJobId: 'sj_rp1', state: 'pending_undo' } };
      }
      return { ok: true, status: 200, data: { ok: true } };
    },
  };

  let dockRenderer;
  await act(async () => { dockRenderer = TestRenderer.create(React.createElement(exports.MailComposerDock, { store })); });
  assert.ok(collectText(dockRenderer.toJSON()).includes('1 封待确认发送'));
  assert.ok(collectText(dockRenderer.toJSON()).includes('需求评审'));
  await act(async () => {
    dockRenderer.root.findByProps({ 'aria-label': '移除关联邮件' }).props.onClick();
  });
  assert.equal(snap.linkedContext, null);
  await act(async () => { dockRenderer.unmount(); });

  let paneRenderer;
  await act(async () => { paneRenderer = TestRenderer.create(React.createElement(exports.MailRightPane, { store })); });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  assert.ok(collectText(paneRenderer.toJSON()).includes('请确认评审时间。'));
  const textarea = paneRenderer.root.findByProps({ 'aria-label': '快速回复正文' });
  await act(async () => { textarea.props.onChange({ target: { value: '收到，明天下午确认。' } }); });
  await act(async () => {
    paneRenderer.root.findAllByType('button').find((b) => collectText(b) === '发送回复（需确认）').props.onClick();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  assert.ok(paneRenderer.root.findByProps({ 'data-testid': 'fmail-right-pane-confirm' }));
  await act(async () => {
    paneRenderer.root.findAllByType('button').find((b) => collectText(b) === '确认发送').props.onClick();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.ok(calls.some((c) => c.path === '/drafts/dr_rp1/send' && c.body?.expectedDigest === 'dig2'));
  assert.ok(calls.some((c) => c.path === '/confirmations/cnf_rp1/confirm' && c.body?.expectedDigest === 'dig2'));
  assert.equal(openedRight.length, 0);
  await act(async () => { paneRenderer.unmount(); });
  assert.ok(Array.isArray(navs));
});

test('Wave D: MailChatCards supports knowledge draft, briefing todo confirm, peer-gated lookup, and right-pane routing', async () => {
  const { exports } = loadClient();
  const calls = [];
  const rightCalls = [];
  const store = {
    getSnapshot: () => ({ initialized: true, iamDenied: false, offline: false, bootstrap: null, statusMessage: '' }),
    subscribe: () => () => {},
    refreshBootstrap: async () => null,
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce: () => {},
    setOffline: () => {},
    requestNavigation: () => {},
    openMailPanel: () => true,
    openRightPane: (target) => { rightCalls.push(target); return true; },
    apiFetch: async (path, init = {}) => {
      calls.push({ path, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (path === '/entities/dop/lookup') {
        return { ok: true, status: 200, data: { title: '预算需求', status: '评审中' } };
      }
      return { ok: true, status: 200, data: { ok: true } };
    },
  };

  let ctxRenderer;
  await act(async () => {
    ctxRenderer = TestRenderer.create(React.createElement(exports.MailToolViewCard, {
      store,
      phase: 'result',
      block: {
        meta: {
          kind: 'mail-context',
          messageId: 'm_d1',
          folderId: 'inbox',
          subject: '预算需求评审',
          messageCount: 1,
          entities: [
            { kind: 'dop_req', value: 'REQ-100', label: 'REQ-100' },
            { kind: 'gitee_ref', value: 'org/repo#12', label: 'org/repo#12', repo: 'org/repo', number: 12 },
          ],
          peers: { dop: true, gitee: false },
        },
      },
    }));
  });
  const ctxText = collectText(ctxRenderer.toJSON());
  assert.ok(ctxText.includes('REQ-100'), 'enabled dop peer entity is rendered');
  assert.equal(ctxText.includes('org/repo#12'), false, 'disabled gitee peer entity is hidden');
  await act(async () => {
    ctxRenderer.root.findAllByType('button').find((b) => collectText(b) === 'REQ-100').props.onClick();
    await Promise.resolve();
  });
  assert.ok(collectText(ctxRenderer.toJSON()).includes('预算需求 · 评审中'));
  await act(async () => {
    ctxRenderer.root.findAllByType('button').find((b) => collectText(b) === '存为知识草稿').props.onClick();
    await Promise.resolve();
  });
  assert.ok(calls.some((c) => c.path === '/knowledge/from-message' && c.body?.messageId === 'm_d1'));
  await act(async () => {
    ctxRenderer.root.findAllByType('button').find((b) => collectText(b) === '查看原邮件').props.onClick();
  });
  assert.deepEqual(JSON.parse(JSON.stringify(rightCalls)), [{ mode: 'read', messageId: 'm_d1', folderId: 'inbox' }]);
  await act(async () => { ctxRenderer.unmount(); });

  let briefRenderer;
  await act(async () => {
    briefRenderer = TestRenderer.create(React.createElement(exports.MailToolViewCard, {
      store,
      phase: 'result',
      block: {
        meta: {
          kind: 'mail-briefing',
          headline: '今日 1 项重点',
          persistedRunId: null,
          topActions: [{ messageId: 'm_b1', folderId: 'inbox', title: '确认预算版本', level: 'P0', deadline: '2026-12-30' }],
        },
      },
    }));
  });
  await act(async () => {
    briefRenderer.root.findAllByType('button').find((b) => collectText(b) === '转待办').props.onClick();
  });
  assert.equal(calls.some((c) => c.path === '/todos'), false, 'must wait for inline confirm');
  await act(async () => {
    briefRenderer.root.findAllByType('button').find((b) => collectText(b) === '确认转待办').props.onClick();
    await Promise.resolve();
  });
  assert.ok(calls.some((c) => c.path === '/todos' && c.body?.messageId === 'm_b1' && c.body?.provenance === 'briefing'));
  assert.ok(collectText(briefRenderer.toJSON()).includes('已转待办'));
  await act(async () => { briefRenderer.unmount(); });
});

test('MailRightPane: save draft followed by send reply does not duplicate reply text or quote', async () => {
  const { exports } = loadClient();
  const calls = [];
  let rev = 1;
  const origQuote = '> 原始邮件引用内容';
  const snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    bootstrap: {
      bound: true,
      unreadCount: 0,
      auth: { state: 'connected', reason: 'ok' },
    },
    rightPaneTarget: { mode: 'reply', messageId: 'm_rp_dup', folderId: 'inbox' },
  };
  const store = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    refreshBootstrap: async () => snap.bootstrap,
    startAuth: async () => {},
    cancelAuth: async () => {},
    announce: () => {},
    setOffline: () => {},
    requestNavigation: () => {},
    openMailPanel: () => true,
    openRightPane: () => true,
    apiFetch: async (path, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ path, method: init.method ?? 'GET', body });
      if (path === '/messages/m_rp_dup') {
        return {
          ok: true,
          status: 200,
          data: {
            id: 'm_rp_dup',
            folderId: 'inbox',
            spamState: 'clean',
            isRead: true,
            from: { name: '张三', email: addr('zhang') },
            to: [],
            cc: [],
            subject: '报价确认',
            receivedAt: '2026-12-29T02:00:00.000Z',
            bodyView: { kind: 'text', text: '请确认最新报价。' },
          },
        };
      }
      if (path === '/drafts' && init.method === 'POST') {
        return { ok: true, status: 201, data: { draftId: 'dr_dup1', revision: rev, draftDigest: `dig_${rev}` } };
      }
      if (path === '/drafts/dr_dup1' && (!init.method || init.method === 'GET')) {
        return { ok: true, status: 200, data: { draftId: 'dr_dup1', kind: 'reply', revision: rev, state: 'active', to: [addr('zhang')], cc: [], bcc: [], subject: 'Re: 报价确认', text: origQuote, draftDigest: `dig_${rev}` } };
      }
      if (path === '/drafts/dr_dup1' && init.method === 'PATCH') {
        rev += 1;
        return { ok: true, status: 200, data: { draftId: 'dr_dup1', kind: 'reply', revision: rev, state: 'active', to: [addr('zhang')], cc: [], bcc: [], subject: 'Re: 报价确认', text: body.patch.text, draftDigest: `dig_${rev}` } };
      }
      if (path === '/drafts/dr_dup1/send') {
        return { ok: true, status: 202, data: { sendJobId: 'sj_dup1', state: 'pending_undo', cancelBefore: null } };
      }
      return { ok: true, status: 200, data: { ok: true } };
    },
  };

  let renderer;
  await act(async () => { renderer = TestRenderer.create(React.createElement(exports.MailRightPane, { store })); });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const replyLine = '收到，明天下午确认。';
  const textarea = renderer.root.findByProps({ 'aria-label': '快速回复正文' });
  await act(async () => { textarea.props.onChange({ target: { value: replyLine } }); });
  await act(async () => {
    renderer.root.findAllByType('button').find((b) => collectText(b) === '保存草稿').props.onClick();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => { await Promise.resolve(); });
  await act(async () => {
    renderer.root.findAllByType('button').find((b) => collectText(b) === '发送回复（需确认）').props.onClick();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  const patches = calls.filter((c) => c.path === '/drafts/dr_dup1' && c.method === 'PATCH');
  assert.equal(patches.length, 2, 'save + send should issue two PATCH requests');
  const secondText = String(patches[1].body?.patch?.text ?? '');
  assert.equal(secondText.split(replyLine).length - 1, 1, 'reply text must appear exactly once');
  assert.equal(secondText.split(origQuote).length - 1, 1, 'original quote must appear exactly once');
  assert.equal(patches[1].body?.expectedRevision, 2);

  const sendCall = calls.find((c) => c.path === '/drafts/dr_dup1/send');
  assert.ok(sendCall, 'POST /drafts/dr_dup1/send must be called');
  assert.equal(sendCall.body?.expectedRevision, 3);
  assert.equal(sendCall.body?.expectedDigest, 'dig_3');
  await act(async () => { renderer.unmount(); });
});

test('issue #1430 regression: BriefingDrawer renders {P0,P1,P2} groups and {topic,note,mail_indices} connections safely without TypeError', async () => {
  const { exports } = loadClient();
  const opened = [];
  const samplePreview = {
    mode: 'deterministic',
    sinceHours: 24,
    emptyWindow: false,
    headline: '共研判 2 封邮件：紧急 1 封、重要 1 封，识别 1 项行动、1 项风险提示',
    counts: { total: 2, p0: 1, p1: 1, p2: 0 },
    signals: {
      risk_count: 1,
      action_create_count: 1,
      action_relate_count: 0,
      action_suggest_count: 0,
      gap_count: 0,
    },
    promotedP2Risks: [],
    actions: [],
    groups: {
      P0: [
        {
          mail_index: 0,
          id: 'm_1430_0',
          folderId: 'inbox',
          subject: '紧急审批 <script>alert(1)</script>',
          summary: '摘要1',
          level: 'P0',
          risk: '逾期风险',
        },
      ],
      P1: [
        {
          mail_index: 1,
          id: 'm_1430_1',
          folderId: 'inbox',
          subject: '同线索跟进',
          summary: '摘要2',
          level: 'P1',
          risk: '',
        },
      ],
      P2: [],
    },
    connections: [
      {
        topic: '同线索往来（2 封）',
        note: '线索 th_01',
        mail_indices: [0, 1],
      },
    ],
    outstandingCommitments: [],
  };
  const archiveRun = {
    ...samplePreview,
    runId: 'br_old_1',
    reportDate: '2026-12-28',
    batchSeq: 2,
  };
  const store = makeStore(async (path) => {
    if (path === '/briefings?limit=20') {
      return {
        ok: true,
        status: 200,
        data: {
          items: [
            { runId: 'br_latest', reportDate: '2026-12-29', batchSeq: 1, status: 'ready', headline: '最新', counts: samplePreview.counts, createdAt: '2026-12-29T01:00:00.000Z' },
            { runId: 'br_old_1', reportDate: '2026-12-28', batchSeq: 2, status: 'ready', headline: '历史', counts: samplePreview.counts, createdAt: '2026-12-28T01:00:00.000Z' },
          ],
        },
      };
    }
    if (path.startsWith('/briefing-preview')) {
      return { ok: true, status: 200, data: samplePreview };
    }
    if (path === '/briefings/br_old_1') {
      return { ok: true, status: 200, data: archiveRun };
    }
    if (path === '/briefings/br_latest') {
      return { ok: true, status: 200, data: { ...samplePreview, runId: 'br_latest', reportDate: '2026-12-29', batchSeq: 1 } };
    }
    return { ok: true, status: 200, data: { ok: true } };
  });

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(exports.BriefingDrawer, {
      open: true,
      store,
      onClose: () => {},
      onOpenMessage: (folderId, messageId) => opened.push({ folderId, messageId }),
    }));
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  const drawerText = collectText(renderer.toJSON());
  assert.ok(drawerText.includes('同线索往来（2 封）'), 'must render connection topic');
  assert.ok(drawerText.includes('线索 th_01'), 'must render connection note');
  assert.ok(drawerText.includes('紧急审批 <script>alert(1)</script>'), 'must render subject literally as plain text');
  assert.ok(drawerText.includes('涉及 2 封'), 'must render connection mail count');
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-briefing-archive-banner' }).length, 0, 'archive banner must stay hidden in live preview');

  const groupSection = renderer.root.findByProps({ 'data-testid': 'fmail-briefing-groups-connections' });
  const jumpBtns = groupSection.findAllByType('button').filter((b) => collectText(b) === '查看原邮件');
  assert.ok(jumpBtns.length >= 2, 'must render jump buttons for grouped messages');
  await act(async () => { jumpBtns[0].props.onClick(); });
  assert.deepEqual(opened[0], { folderId: 'inbox', messageId: 'm_1430_0' });

  const select = renderer.root.findByProps({ 'aria-label': '切换历史晨报' });
  await act(async () => {
    select.props.onChange({ target: { value: 'br_latest' } });
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'fmail-briefing-archive-banner' }).length, 0, 'archive banner must stay hidden for latest run');

  await act(async () => {
    select.props.onChange({ target: { value: 'br_old_1' } });
    await Promise.resolve();
    await Promise.resolve();
  });
  const banners = renderer.root.findAllByProps({ 'data-testid': 'fmail-briefing-archive-banner' });
  assert.equal(banners.length, 1, 'archive banner must appear for historical archive run');
  assert.ok(collectText(banners[0].toJSON ? banners[0].toJSON() : banners[0]).includes('2026-12-28'));
  assert.ok(collectText(banners[0].toJSON ? banners[0].toJSON() : banners[0]).includes('第 2 批'));

  await act(async () => { renderer.unmount(); });
});

test('M4-02: TodosPanel blocks Enter during IME composition on create and edit inputs', async () => {
  const { exports } = loadClient();
  const writes = [];
  const store = makeStore(async (path, init = {}) => {
    if (init.method && init.method !== 'GET') writes.push({ path, method: init.method });
    if (path.startsWith('/todos?status=')) {
      return {
        ok: true,
        status: 200,
        data: {
          items: [
            {
              id: 'td_ime_1',
              messageId: null,
              messageSubject: null,
              messageFolderId: null,
              title: '已有待办',
              status: 'open',
              priority: 'normal',
              dueDate: null,
              lifecycleBucket: 'active',
              waitingOn: '',
              plannedFor: null,
              version: 1,
            },
          ],
        },
      };
    }
    return { ok: true, status: 200, data: { ok: true } };
  });

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(exports.TodosPanel, { store }));
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  await act(async () => {
    renderer.root.findAllByType('button').find((b) => collectText(b).includes('新建待办')).props.onClick();
  });
  const createInput = renderer.root.findByProps({ 'aria-label': '新增待办事项' });
  let createPrevented1 = false;
  createInput.props.onKeyDown({
    key: 'Enter',
    nativeEvent: { isComposing: true, keyCode: 13 },
    preventDefault() { createPrevented1 = true; },
  });
  assert.equal(createPrevented1, true, 'isComposing Enter must be prevented on create input');

  let createPrevented2 = false;
  createInput.props.onKeyDown({
    key: 'Enter',
    nativeEvent: { isComposing: false, keyCode: 229 },
    preventDefault() { createPrevented2 = true; },
  });
  assert.equal(createPrevented2, true, 'keyCode 229 Enter must be prevented on create input');

  const waitingInput = renderer.root.findByProps({ 'aria-label': '等待对象' });
  let waitingPrevented = false;
  waitingInput.props.onKeyDown({
    key: 'Enter',
    nativeEvent: { isComposing: true, keyCode: 13 },
    preventDefault() { waitingPrevented = true; },
  });
  assert.equal(waitingPrevented, true, 'isComposing Enter must be prevented on waitingOn input');

  await act(async () => {
    renderer.root.findAllByType('button').find((b) => collectText(b) === '编辑').props.onClick();
  });
  const editInput = renderer.root.findByProps({ 'aria-label': '编辑待办标题' });
  let editPrevented = false;
  editInput.props.onKeyDown({
    key: 'Enter',
    nativeEvent: { isComposing: true, keyCode: 13 },
    preventDefault() { editPrevented = true; },
  });
  assert.equal(editPrevented, true, 'isComposing Enter must be prevented on edit title input');
  assert.equal(writes.length, 0, 'IME composition Enter must trigger zero POST/PATCH writes');

  await act(async () => { renderer.unmount(); });
});

test('M7-02: MailToolViewCard renders mail-status, mail-today, mail-search, and Chinese active label for mail-todos', async () => {
  const { exports } = loadClient();
  const store = makeStore(async () => ({ ok: true, status: 200, data: { ok: true } }));

  // 1. mail-status
  let statusRenderer;
  await act(async () => {
    statusRenderer = TestRenderer.create(React.createElement(exports.MailToolViewCard, {
      store,
      block: {
        meta: {
          kind: 'mail-status',
          email: addr('alice'),
          unreadClean: 4,
          activeDrafts: 2,
          pendingSends: 1,
          outstandingCommitments: 3,
        },
      },
    }));
  });
  const statusText = collectText(statusRenderer.toJSON());
  assert.ok(statusText.includes('未读 4') && statusText.includes('草稿 2') && statusText.includes('待发 1') && statusText.includes('等待回执 3'));
  await act(async () => {
    statusRenderer.root.findAllByType('button').find((b) => collectText(b) === '等待回执 3').props.onClick();
  });
  assert.deepEqual(JSON.parse(JSON.stringify(store.navs.at(-1))), { view: 'today', todaySubTab: 'waiting' });
  await act(async () => { statusRenderer.unmount(); });

  // 2. mail-today
  let todayRenderer;
  await act(async () => {
    todayRenderer = TestRenderer.create(React.createElement(exports.MailToolViewCard, {
      store,
      block: {
        meta: {
          kind: 'mail-today',
          headline: '今日 1 封重点',
          viewCounts: { today: 2, waiting: 1, following: 4 },
          items: [{ id: 'm_t1', folderId: 'inbox', subject: '审批通知', priority: 'P0', replied: true }],
          outstandingCommitments: [{ id: 'cm_1', title: '回执收集', deadlineDate: '2026-12-31' }],
        },
      },
    }));
  });
  const todayText = collectText(todayRenderer.toJSON());
  assert.ok(todayText.includes('今天 2') && todayText.includes('等待 1') && todayText.includes('持续跟进 4') && todayText.includes('审批通知') && todayText.includes('已回复'));
  await act(async () => {
    todayRenderer.root.findAllByType('button').find((b) => collectText(b) === '持续跟进 4').props.onClick();
  });
  assert.deepEqual(JSON.parse(JSON.stringify(store.navs.at(-1))), { view: 'today', todaySubTab: 'following' });
  await act(async () => { todayRenderer.unmount(); });

  // 3. mail-search
  let searchRenderer;
  await act(async () => {
    searchRenderer = TestRenderer.create(React.createElement(exports.MailToolViewCard, {
      store,
      block: {
        meta: {
          kind: 'mail-search',
          q: '预算',
          mailCount: 1,
          todoCount: 1,
          knowledgeCount: 1,
          items: [{ id: 'm_s1', folderId: 'inbox', subject: '预算审批单', priority: 'P1' }],
          todoItems: [{ id: 'td_s1', title: '核对预算', priority: 'high', dueDate: '2026-12-30' }],
          knowledgeItems: [{ id: 'kb_s1', title: '预算规范', kind: 'decision' }],
        },
      },
    }));
  });
  const searchText = collectText(searchRenderer.toJSON());
  assert.ok(searchText.includes('邮件 1') && searchText.includes('待办 1') && searchText.includes('知识 1') && searchText.includes('预算审批单') && searchText.includes('核对预算') && searchText.includes('预算规范'));
  await act(async () => {
    searchRenderer.root.findAllByType('button').find((b) => collectText(b) === '知识 1').props.onClick();
  });
  assert.deepEqual(JSON.parse(JSON.stringify(store.navs.at(-1))), { view: 'knowledge' });
  await act(async () => { searchRenderer.unmount(); });

  // 4. mail-todos: lifecycleBucket 'active' renders Chinese label '处理中', never raw 'active'.
  let todosRenderer;
  await act(async () => {
    todosRenderer = TestRenderer.create(React.createElement(exports.MailToolViewCard, {
      store,
      block: {
        meta: {
          kind: 'mail-todos',
          total: 2,
          items: [
            { id: 'td_a1', title: '整理材料', priority: 'normal', lifecycleBucket: 'active' },
            { id: 'td_w1', title: '等待会签', priority: 'high', lifecycleBucket: 'waiting', waitingOn: '法务部' },
          ],
        },
      },
    }));
  });
  const todosText = collectText(todosRenderer.toJSON());
  assert.ok(todosText.includes('处理中'), 'active bucket must render as 处理中');
  assert.equal(todosText.includes('active'), false, 'must never leak raw English active bucket label');
  assert.ok(todosText.includes('等待中') && todosText.includes('法务部'));
  await act(async () => { todosRenderer.unmount(); });
});
