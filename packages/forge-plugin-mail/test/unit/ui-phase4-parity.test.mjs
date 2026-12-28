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
      return { ok: true, status: 200, data: { prompt: 'SAFE_HANDOFF_DRAFT' } };
    }
    return { ok: false, status: 404, code: 'NOT_FOUND' };
  });

  // Capsule shows priorityUnread danger badge.
  let capRenderer;
  await act(async () => { capRenderer = TestRenderer.create(React.createElement(exports.ComposerCapsule, { store })); });
  assert.ok(capRenderer.root.findByProps({ className: 'fmail-capsule-badge fmail-capsule-badge-danger' }));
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
  assert.ok(text.includes('附件'));
  assert.ok(text.includes('已回复'));
  assert.ok(text.includes('将选中邮件安全交接起草回复'));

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
  const card5 = renderer.root.findAllByType('button').find((b) => collectText(b).includes('将选中邮件安全交接起草回复'));
  await act(async () => { card5.props.onClick(); });
  assert.ok(apiCalls.some((c) => c.path === '/messages/m_q1/handoff-draft' && c.method === 'POST'));
  assert.deepEqual(store.handoffs, ['SAFE_HANDOFF_DRAFT']);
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
  assert.ok(todayText.includes('今日已排期 1 / 5'));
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

  // 5. MailList removes duplicate 全部 pill while keeping toggleable P0/P1/P2.
  let listRenderer;
  const prioChanges = [];
  await act(async () => {
    listRenderer = TestRenderer.create(React.createElement(exports.MailList, {
      items: [{ id: 'm1', folderId: 'inbox', spamState: 'clean', isRead: false, from: { name: 'A', email: addr('a') }, subject: 'S', snippet: '', receivedAt: '2026-12-29T00:00:00.000Z', hasHtml: false }],
      selectedId: null,
      priorityFilter: 'P0',
      onPriorityFilterChange: (v) => prioChanges.push(v),
      onSelect() {},
      loading: false,
    }));
  });
  assert.equal(collectText(listRenderer.toJSON()).includes('全部'), false);
  await act(async () => {
    listRenderer.root.findAllByType('button').find((b) => collectText(b) === 'P0').props.onClick();
  });
  assert.deepEqual(prioChanges, ['']);
  await act(async () => { listRenderer.unmount(); });
});
