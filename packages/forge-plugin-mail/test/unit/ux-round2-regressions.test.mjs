import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { loadMailSkill, registerMailSkill } from '../../src/skill.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');

function addr(local, domain = 'corp.example') {
  return `${local}@${domain}`;
}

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
    URLSearchParams,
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
  return textOf(node.children ?? node.props?.children);
}

async function settle() {
  await Promise.resolve();
  await new Promise((resolveTick) => setTimeout(resolveTick, 15));
  await Promise.resolve();
}

test('#5 & #9: mail skill returns DSH oneOf directory resourceBase object and KnowledgeWorkbench cleans raw Markdown', async () => {
  const loaded = loadMailSkill();
  assert.equal(typeof loaded.resourceBase, 'object');
  assert.equal(loaded.resourceBase.kind, 'directory');
  assert.equal(typeof loaded.resourceBase.path, 'string');
  assert.ok(loaded.resourceBase.path.endsWith('xiaoyuan-mail'));

  let capturedProvider = null;
  const reg = registerMailSkill({
    registerProvider(factory) {
      capturedProvider = factory();
      return () => {};
    },
  });
  assert.equal(reg.registered, true);
  assert.ok(capturedProvider);
  const listed = await capturedProvider.list();
  assert.equal(listed.length, 1);
  assert.deepEqual(listed[0].resourceBase, { kind: 'directory', path: loaded.resourceBase.path });
  const got = await capturedProvider.get({ name: 'xiaoyuan-mail' });
  assert.deepEqual(got.resourceBase, { kind: 'directory', path: loaded.resourceBase.path });
  reg.dispose();

  const ui = loadClient();
  const cleaned = ui.stripRawMarkdownSyntax('### 概览\n- 第一项\n---\n> 引用说明\n**重点**');
  assert.equal(cleaned.includes('###'), false);
  assert.equal(cleaned.includes('---'), false);
  assert.equal(cleaned.includes('**'), false);
  assert.ok(cleaned.includes('概览'));
  assert.ok(cleaned.includes('第一项'));
  assert.ok(cleaned.includes('重点'));

  const handoffs = [];
  const kbStore = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      bootstrap: {
        bound: true,
        account: { accountId: 'acc_1', email: addr('alice') },
        auth: { state: 'connected', email: addr('alice') },
        capabilities: { supportsOab: true },
        settings: {},
      },
    }),
    subscribe: () => () => {},
    announce() {},
    handoffToSession: async (payload) => {
      handoffs.push(payload);
      return 'embedded';
    },
    apiFetch: async (path) => {
      if (path.startsWith('/knowledge')) {
        return {
          ok: true,
          status: 200,
          data: {
            items: [
              {
                id: 'kb_confirmed_1',
                title: '合规报送口径',
                summary: '### 说明\n- 本次为只读核对\n---',
                status: 'confirmed',
                category: 'policy',
                sourceMessageId: null,
                sourceFolderId: null,
                tags: ['合规'],
                updatedAt: '2027-01-02T06:00:00.000Z',
                version: 1,
              },
            ],
            total: 1,
          },
        };
      }
      return { ok: true, status: 200, data: {} };
    },
  };

  let r;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.KnowledgeWorkbench, { store: kbStore }));
    await settle();
  });
  const aiBtn = r.root.findAllByType('button').find((b) => b.props['aria-label'] === '问小原 · 延伸问答');
  assert.ok(aiBtn, 'confirmed knowledge card should expose 问小原 · 延伸问答');
  await act(async () => {
    aiBtn.props.onClick({ metaKey: false, ctrlKey: false, shiftKey: false });
    await settle();
  });
  assert.equal(handoffs.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(handoffs[0].reference)), {
    source: 'forge-mail',
    ref: 'forge-mail:knowledge:kb_confirmed_1',
    label: '合规报送口径',
    appearance: 'file',
    clipboardText: '知识卡片：合规报送口径',
  });
  assert.equal(handoffs[0].prompt.includes('###'), false);
  assert.equal(handoffs[0].prompt.includes('---'), false);
  await act(async () => r.unmount());
});

test('#4: measureQuickOverlayAnchorElementRect aligns left edge to ancestor chat composer box with fallback', () => {
  const ui = loadClient();
  const composerEl = {
    tagName: 'DIV',
    parentElement: null,
    querySelector(sel) {
      return sel.includes('textarea') ? { tagName: 'TEXTAREA' } : null;
    },
    getBoundingClientRect: () => ({ left: 240, top: 610, right: 980, bottom: 720, width: 740, height: 110 }),
  };
  const toolbarEl = {
    tagName: 'DIV',
    parentElement: composerEl,
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 256, top: 680, right: 960, bottom: 716, width: 704, height: 36 }),
  };
  const capsuleAnchorEl = {
    tagName: 'DIV',
    parentElement: toolbarEl,
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 418, top: 684, right: 540, bottom: 712, width: 122, height: 28 }),
  };

  const aligned = ui.measureQuickOverlayAnchorElementRect(capsuleAnchorEl);
  assert.equal(aligned.left, 240, 'overlay left edge must align to ancestor composer box');
  assert.equal(aligned.top, 610, 'overlay anchors directly above the composer frame');

  const detachedAnchor = {
    tagName: 'DIV',
    parentElement: null,
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 418, top: 684, right: 540, bottom: 712, width: 122, height: 28 }),
  };
  const fallback = ui.measureQuickOverlayAnchorElementRect(detachedAnchor);
  assert.equal(fallback.left, 418, 'falls back to capsule rect when no composer ancestor exists');
});

test('#6b: extractAssistantVisibleTextFromParts excludes thinking/reasoning and extractChatSnapshotNodes supports Map', () => {
  const ui = loadClient();
  const visible = ui.extractAssistantVisibleTextFromParts([
    { type: 'reasoning', text: 'The briefing returned successfully. Let me think in English...' },
    { type: 'thinking', text: 'Internal chain-of-thought' },
    { type: 'thought', text: 'Hidden thought' },
    { type: 'tool_use', text: 'forge_mail_query' },
    { type: 'text', text: '以下是近 24 小时的邮件晨报摘要。' },
    { type: 'output_text', text: '共需关注 2 项行动。' },
  ]);
  assert.equal(visible, '以下是近 24 小时的邮件晨报摘要。\n共需关注 2 项行动。');
  assert.equal(visible.includes('briefing returned'), false);
  assert.equal(visible.includes('Internal chain-of-thought'), false);

  const mapNodes = ui.extractChatSnapshotNodes({
    nodes: new Map([
      ['n1', { id: 'n1', role: 'assistant', text: 'reply 1' }],
      ['n2', { id: 'n2', role: 'assistant', text: 'reply 2' }],
    ]),
  });
  assert.equal(mapNodes.length, 2);
  assert.equal(mapNodes[1].text, 'reply 2');

  const arrNodes = ui.extractChatSnapshotNodes({ nodes: [{ id: 'a1' }] });
  assert.equal(arrNodes.length, 1);
});

test('#6a, #7 & #8: MailSendLifecycleCard auto-edits empty recipients with OAB RecipientPicker, validates unmatched names, single primary CTA, and close/discard', async () => {
  const ui = loadClient();
  const suggestQueries = [];
  const clearedSessions = [];
  let snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: {
      bound: true,
      account: { accountId: 'acc_1', email: addr('alice') },
      auth: { state: 'connected', email: addr('alice') },
      capabilities: { supportsOab: true, supportsRecall: true },
      settings: { undoDelayMs: 4500 },
    },
    chatSendCardBySession: {
      s_draft: {
        phase: 'draft',
        sessionId: 's_draft',
        draftId: 'dr_empty_to',
        revision: 1,
        to: [],
        subject: '',
        text: '请查收本周项目进展汇报。',
        updatedAt: '2027-01-02T06:00:00.000Z',
      },
    },
  };
  const listeners = new Set();
  const store = {
    getSnapshot: () => snap,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    setChatSendCard(card, sid = 's_draft') {
      snap = { ...snap, chatSendCardBySession: { ...snap.chatSendCardBySession, [sid]: card } };
      for (const fn of listeners) fn();
    },
    clearChatSendCard(sid = 's_draft') {
      clearedSessions.push(sid);
      const next = { ...snap.chatSendCardBySession };
      delete next[sid];
      snap = { ...snap, chatSendCardBySession: next };
      for (const fn of listeners) fn();
    },
    announce() {},
    apiFetch: async (path) => {
      if (path.startsWith('/contacts/suggest')) {
        suggestQueries.push(path);
        return {
          ok: true,
          status: 200,
          data: {
            candidates: [
              {
                name: '林小宇',
                email: addr('lin.xiaoyu'),
                dept: '产品部',
                orgRelation: 'same_dept',
                badges: ['oab'],
                highlightRanges: { name: [], email: [] },
              },
            ],
          },
        };
      }
      return { ok: true, status: 200, data: {} };
    },
  };

  let r;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.MailSendLifecycleCard, { store, sessionId: 's_draft' }));
    await settle();
  });

  // Auto-entered edit mode because `to` is empty; RecipientPicker combobox is mounted immediately.
  const combo = r.root.find((n) => n.type === 'input' && n.props.role === 'combobox');
  assert.ok(combo, 'empty-recipient draft card must open inline edit with RecipientPicker combobox');

  // Only one primary button in the action bar (确认发送).
  const primaryBtns = r.root.findAllByType('button').filter((b) => b.props['data-variant'] === 'primary');
  assert.equal(primaryBtns.length, 1);
  assert.ok(textOf(primaryBtns[0]).includes('确认发送'));

  // Typing a name triggers OAB /contacts/suggest lookup.
  await act(async () => {
    combo.props.onChange({ target: { value: '林小宇' } });
  });
  await act(async () => {
    await settle();
  });
  assert.ok(suggestQueries.some((q) => q.includes('/contacts/suggest')), 'typing recipient name must query /contacts/suggest');
  assert.ok(textOf(r.toJSON()).includes(addr('lin.xiaoyu')), 'directory candidate email must appear in suggestion menu');

  // Saving with an unmatched plain name surfaces accurate validation instead of generic empty-recipient notice.
  await act(async () => {
    const saveBtn = r.root.findAllByType('button').find((b) => textOf(b).includes('保存修改'));
    assert.ok(saveBtn);
    await saveBtn.props.onClick();
    await settle();
  });
  assert.ok(textOf(r.toJSON()).includes('尚未匹配到有效邮箱地址'), 'unmatched plain name must show precise guidance');

  // Close button & discard button exist and dismiss the card cleanly.
  assert.ok(r.root.findByProps({ 'data-testid': 'fmail-send-card-discard' }));
  const closeBtn = r.root.findByProps({ 'data-testid': 'fmail-send-card-close' });
  await act(async () => {
    closeBtn.props.onClick();
    await settle();
  });
  assert.deepEqual(clearedSessions, ['s_draft']);
  assert.equal(r.toJSON(), null);
  await act(async () => r.unmount());
});

test('#10: topbar 小原 button and toolbar icons enlarge hit targets in layout.css', () => {
  const layoutCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/layout.css'), 'utf8');
  assert.match(layoutCss, /\.fmail-topbar\s+\.fmail-topbar-ai-btn\s*\{[^}]*min-height:\s*34px;[^}]*height:\s*34px;[^}]*min-width:\s*78px;/su);
  assert.match(layoutCss, /\.fmail-topbar\s+\.fmail-btn-toolbar\s*\{[^}]*min-height:\s*34px;[^}]*height:\s*34px;/su);
  assert.match(layoutCss, /\.fmail-topbar\s+\.fmail-btn-icon\.fmail-btn-toolbar\s*\{[^}]*width:\s*34px;[^}]*min-width:\s*34px;[^}]*height:\s*34px;/su);
});

test('#11: resolveMailSessionTargetDecision covers 3-tier session continuity, blank reuse, isolation, and explicit policies', () => {
  const ui = loadClient();
  const plain = (val) => JSON.parse(JSON.stringify(val));
  const wsSessions = [
    { sessionId: 's_mail_a', title: '邮件 A', blank: false },
    { sessionId: 's_blank', title: '空白会话', blank: true },
    { sessionId: 's_busy', title: '晨报分析', blank: false },
  ];

  // 1. Same email with linked session -> resume linked.
  assert.deepEqual(plain(ui.resolveMailSessionTargetDecision({
    policy: 'auto',
    inMailPanel: true,
    messageId: 'm_a',
    linkedSessionId: 's_mail_a',
    currentEmbeddedSessionId: 's_busy',
    activeHostSessionId: null,
    workspaceSessions: wsSessions,
  })), { action: 'reuse', sessionId: 's_mail_a', resumed: true, bindMessageLink: false });

  // 2. Explicit force-new overrides linked session.
  assert.deepEqual(plain(ui.resolveMailSessionTargetDecision({
    policy: 'new',
    inMailPanel: true,
    messageId: 'm_a',
    linkedSessionId: 's_mail_a',
    currentEmbeddedSessionId: 's_mail_a',
    activeHostSessionId: null,
    workspaceSessions: wsSessions,
  })), { action: 'create_new', bindMessageLink: true });

  // 3. New email while a blank embedded session exists -> reuse blank session in place.
  assert.deepEqual(plain(ui.resolveMailSessionTargetDecision({
    policy: 'auto',
    inMailPanel: true,
    messageId: 'm_b',
    linkedSessionId: null,
    currentEmbeddedSessionId: 's_blank',
    activeHostSessionId: null,
    workspaceSessions: wsSessions,
  })), { action: 'reuse', sessionId: 's_blank', resumed: false, bindMessageLink: true });

  // 4. Different email when all workspace sessions are non-blank -> create clean new session.
  const busyOnly = [{ sessionId: 's_mail_a', title: '邮件 A', blank: false }];
  assert.deepEqual(plain(ui.resolveMailSessionTargetDecision({
    policy: 'auto',
    inMailPanel: true,
    messageId: 'm_c',
    linkedSessionId: null,
    currentEmbeddedSessionId: 's_mail_a',
    activeHostSessionId: null,
    workspaceSessions: busyOnly,
  })), { action: 'create_new', bindMessageLink: true });

  // 5. Global prompt from QuickOverlay when active main chat session is blank -> reuse active draft.
  assert.deepEqual(plain(ui.resolveMailSessionTargetDecision({
    policy: 'auto',
    inMailPanel: false,
    messageId: null,
    linkedSessionId: null,
    currentEmbeddedSessionId: null,
    activeHostSessionId: 's_host_blank',
    workspaceSessions: busyOnly,
    hostSessionsById: { s_host_blank: { blank: true } },
  })), { action: 'reuse_active_draft', sessionId: 's_host_blank', resumed: false, bindMessageLink: false });

  // 6. Global prompt from QuickOverlay when active main chat session is non-blank -> create new session.
  assert.deepEqual(plain(ui.resolveMailSessionTargetDecision({
    policy: 'auto',
    inMailPanel: false,
    messageId: null,
    linkedSessionId: null,
    currentEmbeddedSessionId: null,
    activeHostSessionId: 's_host_busy',
    workspaceSessions: busyOnly,
    hostSessionsById: { s_host_busy: { blank: false } },
  })), { action: 'create_new', bindMessageLink: false });

  // 7. Explicit append_current reuses active host session even when non-blank.
  assert.deepEqual(plain(ui.resolveMailSessionTargetDecision({
    policy: 'append_current',
    inMailPanel: false,
    messageId: 'm_d',
    linkedSessionId: null,
    currentEmbeddedSessionId: null,
    activeHostSessionId: 's_host_busy',
    workspaceSessions: busyOnly,
    hostSessionsById: { s_host_busy: { blank: false } },
  })), { action: 'reuse_active_draft', sessionId: 's_host_busy', resumed: true, bindMessageLink: false });
});

test('#12: redesigned Settings renders 4 segmented tabs, preset-only controls, collapsible domains, and global sticky save bar', async () => {
  const ui = loadClient();
  const patchBodies = [];
  const store = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      statusMessage: '',
      bootstrap: {
        bound: true,
        account: { accountId: 'acc_1', email: addr('alice') },
        auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2027-01-02T05:00:00.000Z' },
        transport: { available: true },
        capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true, supportsAttachmentDownload: true, supportsRecall: true },
        settings: { syncIntervalSec: 60, oabSyncIntervalSec: 21600, undoDelayMs: 4500, autoDownloadMaxBytes: 50 * 1024 * 1024, signatureText: '', internalDomains: [], trustedImageSenders: [], embeddedChatEnabled: true },
        legacyConflict: { detected: false },
      },
    }),
    subscribe: () => () => {},
    refreshBootstrap: async () => null,
    announce() {},
    apiFetch: async (path, init = {}) => {
      if (path === '/settings' && !init.method) {
        return {
          ok: true,
          status: 200,
          data: {
            syncIntervalSec: 60,
            oabSyncIntervalSec: 21600,
            undoDelayMs: 4500,
            autoDownloadMaxBytes: 50 * 1024 * 1024,
            signatureText: '',
            internalDomains: [],
            trustedImageSenders: [],
            embeddedChatEnabled: true,
            updatedAt: null,
          },
        };
      }
      if (path === '/settings' && init.method === 'PATCH') {
        const body = JSON.parse(init.body);
        patchBodies.push(body);
        return { ok: true, status: 200, data: { ...body, trustedImageSenders: [], updatedAt: '2027-01-02T06:10:00.000Z' } };
      }
      if (path === '/contact-bindings') return { ok: true, status: 200, data: { bindings: [] } };
      if (path === '/protected-recipients') return { ok: true, status: 200, data: { status: 'ready', version: 1, recipients: [addr('compliance')], available: true } };
      if (path === '/attachments/cache/stats') return { ok: true, status: 200, data: { readyCount: 1, usedBytes: 1024 * 1024, quotaBytes: 0, protectedCount: 0 } };
      return { ok: true, status: 200, data: {} };
    },
  };

  let r;
  await act(async () => {
    r = TestRenderer.create(React.createElement(ui.Settings, { store }));
    await settle();
  });

  // 4 segmented tabs, default general visible and other 3 hidden.
  const tablist = r.root.findByProps({ 'data-testid': 'fmail-settings-tabs' });
  assert.equal(tablist.props.role, 'tablist');
  const generalPanel = r.root.findByProps({ id: 'fmail-tabpanel-general' });
  const assistantPanel = r.root.findByProps({ id: 'fmail-tabpanel-assistant' });
  const securityPanel = r.root.findByProps({ id: 'fmail-tabpanel-security' });
  const storagePanel = r.root.findByProps({ id: 'fmail-tabpanel-storage' });
  assert.equal(generalPanel.props.hidden, false);
  assert.equal(assistantPanel.props.hidden, true);
  assert.equal(securityPanel.props.hidden, true);
  assert.equal(storagePanel.props.hidden, true);

  // Zero raw <input type="number"> exposed.
  assert.equal(r.root.findAll((n) => n.type === 'input' && n.props.type === 'number').length, 0);

  // Tab switching via ArrowRight and click.
  await act(async () => {
    r.root.findByProps({ 'data-testid': 'fmail-settings-tab-general' }).props.onKeyDown({
      key: 'ArrowRight',
      preventDefault() {},
    });
  });
  assert.equal(r.root.findByProps({ id: 'fmail-tabpanel-assistant' }).props.hidden, false);
  assert.equal(r.root.findByProps({ id: 'fmail-tabpanel-general' }).props.hidden, true);

  await act(async () => {
    r.root.findByProps({ 'data-testid': 'fmail-settings-tab-security' }).props.onClick();
  });
  assert.equal(r.root.findByProps({ id: 'fmail-tabpanel-security' }).props.hidden, false);

  // Internal domains textarea is collapsed by default and expands via toggle button.
  assert.equal(r.root.findAll((n) => n.type === 'textarea' && n.props.id === 'fmail-internal-domains').length, 0);
  await act(async () => {
    r.root.findByProps({ 'data-testid': 'fmail-settings-domains-toggle' }).props.onClick();
  });
  const domainsArea = r.root.find((n) => n.type === 'textarea' && n.props.id === 'fmail-internal-domains');
  await act(async () => {
    domainsArea.props.onChange({ target: { value: 'sub.corp.example' } });
  });

  // Sticky save bar appears when dirty on non-general tab and persists settings via PATCH /settings.
  const stickyBar = r.root.findByProps({ 'data-testid': 'fmail-settings-sticky-bar' });
  assert.ok(stickyBar);
  const stickySaveBtn = stickyBar.findAllByType('button').find((b) => textOf(b) === '保存更改');
  assert.ok(stickySaveBtn);
  await act(async () => {
    await stickySaveBtn.props.onClick();
    await settle();
  });
  assert.equal(patchBodies.length, 1);
  assert.deepEqual(patchBodies[0].internalDomains, ['sub.corp.example']);
  assert.equal(r.root.findAllByProps({ 'data-testid': 'fmail-settings-sticky-bar' }).length, 0);
  await act(async () => r.unmount());
});
