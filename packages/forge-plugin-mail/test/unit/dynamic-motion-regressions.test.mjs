import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function loadUiClient(docStub, extraGlobals = {}) {
  let captured = null;
  const winStub = {
    innerWidth: 1280,
    innerHeight: 760,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    __ModuleLoader__: { load(def) { captured = def; } },
    ...(extraGlobals.window ?? {}),
  };
  const sandbox = {
    window: winStub,
    document: docStub,
    HTMLElement: extraGlobals.HTMLElement ?? class FakeHTMLElement {},
    ResizeObserver: extraGlobals.ResizeObserver ?? undefined,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    fetch: extraGlobals.fetch ?? (async () => ({ ok: true, status: 200, text: async () => '{}' })),
    URL: extraGlobals.URL ?? URL,
    URLSearchParams,
    Blob,
    Uint8Array,
    AbortController,
    Date,
    Math,
    Set,
    Map,
    Promise,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    sessionStorage: extraGlobals.sessionStorage,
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

function buttonByText(renderer, label) {
  return renderer.root.findAllByType('button').find((b) => textOf(b).includes(label));
}

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

test('useAnimatedPresence: closing wait, finished unmount, timeout failsafe, interruption, reduced-motion, and headless', async () => {
  let reduced = false;
  const rafQueue = [];
  const docStub = { hidden: false, body: {}, activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector() { return null; }, createElement() { return { dataset: {}, remove() {} }; }, head: { appendChild() {} } };
  const ui = loadUiClient(docStub, {
    window: {
      matchMedia: () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }),
      requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
      cancelAnimationFrame: () => {},
    },
  });

  let resolveAnim = null;
  let animObj = null;
  const elRef = {
    current: {
      getAnimations: () => (animObj ? [animObj] : []),
    },
  };
  let latest = null;
  function Probe({ open, exitMs = 110, useRefNode = true }) {
    latest = ui.useAnimatedPresence(open, { exitMs, elementRef: useRefNode ? elRef : { current: null } });
    return React.createElement('div', { 'data-motion': latest.phase }, latest.mounted ? 'mounted' : 'gone');
  }

  let r = null;
  try {
    animObj = { playState: 'running', finished: new Promise((res) => { resolveAnim = res; }) };
    await act(async () => { r = TestRenderer.create(React.createElement(Probe, { open: true })); });
    assert.equal(latest.mounted, true);
    assert.equal(latest.phase, 'open');
    await act(async () => { r.update(React.createElement(Probe, { open: false })); });
    assert.equal(latest.mounted, true);
    assert.equal(latest.phase, 'closing');
    await act(async () => { while (rafQueue.length) rafQueue.shift()(); await settle(); });
    assert.equal(latest.mounted, true, 'must stay mounted while animation is running');
    await act(async () => { resolveAnim(); await settle(); });
    assert.equal(latest.mounted, false);
    assert.equal(latest.phase, 'closing');

    let resolveSlow = null;
    animObj = { playState: 'running', finished: new Promise((res) => { resolveSlow = res; }) };
    await act(async () => { r.update(React.createElement(Probe, { open: true })); });
    await act(async () => { r.update(React.createElement(Probe, { open: false })); });
    await act(async () => { while (rafQueue.length) rafQueue.shift()(); });
    assert.equal(latest.mounted, true);
    assert.equal(latest.phase, 'closing');
    await act(async () => { r.update(React.createElement(Probe, { open: true })); });
    await act(async () => { resolveSlow(); await settle(); });
    assert.equal(latest.mounted, true);
    assert.equal(latest.phase, 'open');

    animObj = { playState: 'running', finished: new Promise(() => {}) };
    await act(async () => { r.update(React.createElement(Probe, { open: false, exitMs: 30 })); });
    await act(async () => { while (rafQueue.length) rafQueue.shift()(); });
    await act(async () => { await new Promise((res) => setTimeout(res, 110)); await settle(); });
    assert.equal(latest.mounted, false);
    assert.equal(latest.phase, 'closing');

    reduced = true;
    animObj = { playState: 'running', finished: new Promise(() => {}) };
    await act(async () => { r.update(React.createElement(Probe, { open: true })); });
    await act(async () => { r.update(React.createElement(Probe, { open: false })); });
    assert.equal(latest.mounted, false);
    assert.equal(latest.phase, 'closing');

    reduced = false;
    await act(async () => { r.update(React.createElement(Probe, { open: true, useRefNode: false })); });
    await act(async () => { r.update(React.createElement(Probe, { open: false, useRefNode: false })); });
    assert.equal(latest.mounted, false);
    assert.equal(latest.phase, 'closing');
  } finally {
    if (r) await act(async () => r.unmount());
  }
});

test('useFixedPopoverStyle: measures popoverRef width, clamps right edge, and flips to top-right when constrained', async () => {
  const docStub = { hidden: false, body: {}, activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector() { return null; }, createElement() { return { dataset: {}, remove() {} }; }, head: { appendChild() {} } };
  const ui = loadUiClient(docStub);
  const rootEl = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 420, right: 600, bottom: 420 }),
  };
  let anchorRect = { left: 520, top: 340, width: 64, height: 28, right: 584, bottom: 368 };
  const anchorRef = {
    current: {
      getBoundingClientRect: () => anchorRect,
      closest: (sel) => (sel === '.fmail-root' ? rootEl : null),
      parentElement: null,
    },
  };
  const popoverRef = {
    current: {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 240, height: 180, right: 240, bottom: 180 }),
    },
  };
  let latest = null;
  function PopoverProbe({ open }) {
    latest = ui.useFixedPopoverStyle(open, anchorRef, {
      align: 'right',
      minWidth: 148,
      maxWidth: 260,
      zIndex: 100,
      gap: 4,
      popoverRef,
    });
    return React.createElement('div', { 'data-placement': latest.placement, style: latest.style });
  }
  let r = null;
  try {
    await act(async () => { r = TestRenderer.create(React.createElement(PopoverProbe, { open: true })); });
    assert.equal(latest.placement, 'top-right');
    assert.equal(latest.style.left, '344px', 'right-aligned measured popover width (584 - 240)');
    assert.equal(latest.style.bottom, '84px', 'upward flip anchors above trigger (420 - 340 + 4)');
    assert.equal(latest.style.top, 'auto');

    anchorRect = { left: 520, top: 40, width: 64, height: 28, right: 584, bottom: 68 };
    await act(async () => { r.update(React.createElement(PopoverProbe, { open: false })); });
    await act(async () => { r.update(React.createElement(PopoverProbe, { open: true })); });
    assert.equal(latest.placement, 'bottom-right');
    assert.equal(latest.style.top, '72px');
  } finally {
    if (r) await act(async () => r.unmount());
  }
});

test('P0-1/P0-2: App hoists AttachmentLightbox & RecallModal directly under .fmail-root, and filter popover aligns ARIA + focus restore', async () => {
  const winListeners = new Map();
  const docListeners = new Map();
  const docStub = {
    hidden: false,
    body: { tagName: 'BODY' },
    activeElement: null,
    addEventListener(t, fn) {
      if (!docListeners.has(t)) docListeners.set(t, new Set());
      docListeners.get(t).add(fn);
    },
    removeEventListener(t, fn) { docListeners.get(t)?.delete(fn); },
    querySelector() { return null; },
    createElement() { return { dataset: {}, textContent: '', remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub, {
    window: {
      addEventListener(t, fn) {
        if (!winListeners.has(t)) winListeners.set(t, new Set());
        winListeners.get(t).add(fn);
      },
      removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'image/png' },
      blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    }),
  });
  const sentMsg = {
    id: 'm_out_1',
    folderId: 'sent',
    direction: 'outbound',
    subject: '带附件已发邮件',
    from: { name: 'Alice', email: addr('alice') },
    to: [addr('bob')],
    cc: [],
    receivedAt: '2026-12-29T01:00:00.000Z',
    isRead: true,
    spamState: 'clean',
    priority: 'P1',
    triageState: 'open',
    hasAttachment: true,
    attachments: [{ id: 'a1', fileName: 'chart.png', mimeType: 'image/png', byteSize: 1024, isInline: false, kind: 'attachment' }],
    bodyView: { kind: 'text', text: '正文内容' },
  };
  const appStore = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      statusMessage: '',
      statusNonce: 0,
      globalToastMounted: false,
      bootstrap: {
        bound: true,
        account: { accountId: 'acc_h1', email: addr('alice') },
        auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
        capabilities: { supportsFolderRole: true, supportsSentLookup: true, supportsOab: true, supportsReadState: true, supportsAttachmentDownload: true, supportsRecall: true },
        settings: { syncIntervalSec: 60, undoDelayMs: 4500, trustedImageSenders: [] },
        sync: { inFlight: false },
        unreadCount: 0,
        activeDraftCount: 0,
      },
    }),
    subscribe: () => () => {},
    refreshBootstrap: async () => null,
    announce: () => {},
    setUnreadCount: () => {},
    setActiveDraftCount: () => {},
    consumeNavigation: () => null,
    apiFetch: async (path) => {
      if (path === '/folders') return { ok: true, status: 200, data: { folders: [{ id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 0 }] } };
      if (path.startsWith('/messages?')) return { ok: true, status: 200, data: { items: [sentMsg], totalCount: 1, nextCursor: null } };
      if (path === '/messages/m_out_1') return { ok: true, status: 200, data: sentMsg };
      if (path.startsWith('/send-jobs?')) return { ok: true, status: 200, data: { items: [] } };
      return { ok: true, status: 200, data: { items: [] } };
    },
  };

  let filterTriggerFocused = 0;
  let r = null;
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.App, { store: appStore }), {
        createNodeMock: (el) => {
          if (el.type === 'button' && el.props.className === 'fmail-filter-trigger') {
            return { focus: () => { filterTriggerFocused += 1; }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }) };
          }
          return null;
        },
      });
      await settle();
    });

    const trigger = r.root.findByProps({ className: 'fmail-filter-trigger' });
    assert.equal(trigger.props['aria-haspopup'], 'dialog');
    await act(async () => { trigger.props.onClick(); });
    const pop = r.root.findByProps({ 'data-testid': 'fmail-filter-popover' });
    assert.equal(pop.props.role, 'dialog');
    await act(async () => {
      for (const fn of [...(winListeners.get('keydown') ?? [])]) {
        fn({ key: 'Escape', preventDefault() {} });
      }
      await settle();
    });
    assert.equal(filterTriggerFocused, 1, 'Escape on filter popover must restore trigger focus');

    await act(async () => {
      buttonByText(r, '带附件已发邮件').props.onClick();
      await settle();
    });

    await act(async () => {
      buttonByText(r, '预览').props.onClick();
      await settle();
    });
    const readerCol = r.root.findByProps({ className: 'fmail-reader-col' });
    assert.equal(readerCol.findAllByProps({ 'data-testid': 'fmail-attachment-lightbox' }).length, 0);
    assert.equal(r.root.findAllByProps({ 'data-testid': 'fmail-attachment-lightbox' }).length, 1);
    await act(async () => {
      const lbClose = buttonByText({ root: r.root.findByProps({ 'data-testid': 'fmail-attachment-lightbox' }) }, 'Esc 关闭');
      lbClose.props.onClick();
      await settle();
    });

    await act(async () => {
      buttonByText(r, '更多').props.onClick();
      await settle();
    });
    await act(async () => {
      buttonByText(r, '撤回邮件').props.onClick();
      await settle();
    });
    assert.equal(readerCol.findAllByProps({ 'data-testid': 'fmail-recall-modal' }).length, 0);
    assert.equal(r.root.findAllByProps({ 'data-testid': 'fmail-recall-modal' }).length, 1);
  } finally {
    if (r) await act(async () => r.unmount());
  }
});

test('P1-10 + Entity race/Escape: Reader menus mutually exclusive, keyboard accessible, entity lookup ignores stale response and Escape closes', async () => {
  const winListeners = new Map();
  const docStub = { hidden: false, body: {}, activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector() { return null; }, createElement() { return { dataset: {}, remove() {} }; }, head: { appendChild() {} } };
  const ui = loadUiClient(docStub, {
    window: {
      addEventListener(t, fn) {
        if (!winListeners.has(t)) winListeners.set(t, new Set());
        winListeners.get(t).add(fn);
      },
      removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    },
  });
  const focused = [];
  const itemNodes = ['i0', 'i1', 'i2'].map((id) => ({ id, focus: () => { focused.push(id); docStub.activeElement = itemNodes.find((n) => n.id === id); } }));
  let snoozeTriggerFocus = 0;
  const msg = {
    id: 'm_r1',
    folderId: 'inbox',
    direction: 'inbound',
    subject: '菜单测试',
    from: { name: 'Bob', email: addr('bob') },
    to: [addr('alice')],
    cc: [],
    receivedAt: '2026-12-29T01:00:00.000Z',
    isRead: true,
    spamState: 'clean',
    priority: 'P1',
    triageState: 'open',
    attachments: [],
    bodyView: { kind: 'text', text: '正文' },
  };
  let resolveSlow = null;
  let resolveFast = null;
  let r = null;
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.Reader, {
        message: msg,
        loading: false,
        entities: [
          { kind: 'dop_req', value: 'REQ-1' },
          { kind: 'gitee_pr', value: 'PR-2' },
        ],
        peerAvailability: { dop: true, gitee: true },
        onLookupEntity: (entity) => (entity.value === 'REQ-1'
          ? new Promise((res) => { resolveSlow = res; })
          : new Promise((res) => { resolveFast = res; })),
        onUpdateTriage: () => {},
        onSnoozePreset: () => {},
        onCreateTodo: () => {},
        onCreateKnowledge: () => {},
        onBack: () => {},
        onReply: () => {},
      }), {
        createNodeMock: (el) => {
          if (el.type === 'button' && el.props['aria-haspopup'] === 'menu' && textOf(el).includes('更多')) {
            return { focus: () => { snoozeTriggerFocus += 1; }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }) };
          }
          if (el.type === 'div' && el.props.className === 'fmail-more-menu') {
            return { querySelector: () => itemNodes[0], querySelectorAll: () => itemNodes, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }) };
          }
          return null;
        },
      });
    });

    await act(async () => { buttonByText(r, '更多').props.onClick(); });
    assert.equal(r.root.findAllByProps({ className: 'fmail-more-menu' }).length, 1);
    await act(async () => { buttonByText(r, '延后').props.onClick(); });
    assert.equal(r.root.findAllByProps({ className: 'fmail-more-submenu' }).length, 1);
    await act(async () => { await new Promise((res) => setTimeout(res, 5)); });
    const moreMenu = r.root.findByProps({ className: 'fmail-more-menu' });
    docStub.activeElement = itemNodes[0];
    await act(async () => { moreMenu.props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} }); });
    assert.equal(focused.at(-1), 'i1');
    await act(async () => { moreMenu.props.onKeyDown({ key: 'End', preventDefault() {}, stopPropagation() {} }); });
    assert.equal(focused.at(-1), 'i2');
    await act(async () => { moreMenu.props.onKeyDown({ key: 'Home', preventDefault() {}, stopPropagation() {} }); });
    assert.equal(focused.at(-1), 'i0');
    await act(async () => { moreMenu.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} }); });
    assert.equal(r.root.findAllByProps({ className: 'fmail-more-menu' }).length, 0);
    assert.equal(snoozeTriggerFocus, 1);

    // Entity lookup race: slower REQ-1 resolves after PR-2 and must NOT overwrite PR-2.
    await act(async () => { buttonByText(r, 'REQ-1').props.onClick(); });
    await act(async () => { buttonByText(r, 'PR-2').props.onClick(); });
    await act(async () => { resolveFast({ title: 'Fast PR', status: 'open' }); await settle(); });
    await act(async () => { resolveSlow({ title: 'Stale REQ', status: 'closed' }); await settle(); });
    const entityRegion = r.root.findByProps({ className: 'fmail-entity-popover' });
    assert.ok(textOf(entityRegion).includes('Fast PR'));
    assert.equal(textOf(entityRegion).includes('Stale REQ'), false);

    // Escape closes entity popover.
    await act(async () => {
      for (const fn of [...(winListeners.get('keydown') ?? [])]) {
        fn({ key: 'Escape', preventDefault() {} });
      }
      await settle();
    });
    assert.equal(r.root.findAllByProps({ className: 'fmail-entity-popover' }).length, 0);
  } finally {
    if (r) await act(async () => r.unmount());
  }
});

test('P0-4/P1-5/P1-7/P1-8/P1-9/M-GPU: QuickOverlay anchor+Tab trap, Search top-align, Drawer split, Toast statusNonce, RightPane focus, Compose Esc/backdrop, SendJob scaleX', async () => {
  const keyListeners = [];
  const docStub = {
    hidden: false,
    body: { tagName: 'BODY' },
    activeElement: null,
    addEventListener(t, fn) { if (t === 'keydown') keyListeners.push(fn); },
    removeEventListener(t, fn) { const i = keyListeners.indexOf(fn); if (i >= 0) keyListeners.splice(i, 1); },
    querySelector(sel) {
      if (sel === '[data-fmail-capsule-anchor="true"]') {
        return { getBoundingClientRect: () => ({ left: 280, top: 680, width: 120, height: 28, right: 400, bottom: 708 }) };
      }
      return null;
    },
    createElement() { return { dataset: {}, remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub);

  let snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '已保存',
    statusNonce: 1,
    quickOverlayOpen: true,
    rightPaneTarget: { mode: 'reply', messageId: 'm_rp1', folderId: 'inbox' },
    bootstrap: { bound: true, auth: { state: 'connected', reason: null, lastVerifiedAt: null }, capabilities: {}, unreadCount: 3, activeDraftCount: 0 },
  };
  const listeners = new Set();
  const store = {
    getSnapshot: () => snap,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    setQuickOverlayOpen(open) { snap = { ...snap, quickOverlayOpen: open }; for (const fn of listeners) fn(); },
    setActiveDraftCount() {},
    setSummaryCounts() {},
    setGlobalToastMounted() {},
    announce(msg) { snap = { ...snap, statusMessage: msg, statusNonce: (snap.statusNonce ?? 0) + 1 }; for (const fn of listeners) fn(); },
    apiFetch: async (path) => {
      if (path === '/quick-summary') {
        return { ok: true, status: 200, data: { counts: { inboxUnread: 3, unreadClean: 3, priorityUnread: 1, activeDrafts: 0, pendingConfirmations: 0, activeJobs: 0, outstandingCommitments: 1 }, relayBanner: null, items: [] } };
      }
      if (path === '/messages/m_rp1') {
        return { ok: true, status: 200, data: { id: 'm_rp1', folderId: 'inbox', subject: '侧栏回复', from: { name: 'A', email: addr('a') }, to: [addr('b')], cc: [], spamState: 'clean', receivedAt: '2026-12-29T01:00:00.000Z', bodyView: { kind: 'text', text: 'Hi' } } };
      }
      if (path.startsWith('/briefing-preview')) {
        return {
          ok: true,
          status: 200,
          data: {
            mode: 'preview',
            sinceHours: 24,
            emptyWindow: true,
            headline: '本窗口无新增邮件',
            counts: { total: 0, p0: 0, p1: 0, p2: 0 },
            signals: { risk_count: 0, action_create_count: 0, action_relate_count: 0, action_suggest_count: 0, gap_count: 0 },
            promotedP2Risks: [],
            actions: [],
          },
        };
      }
      return { ok: true, status: 200, data: { items: [] } };
    },
  };
  let r = null;
  try {
    await act(async () => { r = TestRenderer.create(React.createElement(ui.ComposerCapsule, { store })); });
    assert.equal(r.root.findByProps({ 'data-testid': 'fmail-composer-capsule' }).props['data-fmail-capsule-anchor'], 'true');
    await act(async () => r.unmount());
    r = null;

    let tabFocused = null;
    const firstEl = { focus: () => { tabFocused = 'first'; } };
    const lastEl = { focus: () => { tabFocused = 'last'; } };
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.QuickOverlay, { store, viewportHeight: 760 }), {
        createNodeMock: (el) => {
          if (el.type === 'div' && el.props.className === 'fmail-quick-overlay-card') {
            return { contains: () => true, querySelectorAll: () => [firstEl, lastEl], focus() {} };
          }
          return null;
        },
      });
      await settle();
    });
    const card = r.root.findByProps({ className: 'fmail-quick-overlay-card' });
    assert.equal(card.props.style.left, '280px');
    assert.equal(card.props.style.bottom, '88px');
    assert.equal(card.props['data-motion'], 'open');
    assert.ok(textOf(card).includes('未读 3'));
    assert.equal(textOf(card).includes('收件箱未读 3'), false);
    docStub.activeElement = lastEl;
    await act(async () => { keyListeners[0]({ key: 'Tab', shiftKey: false, isComposing: false, keyCode: 9, target: lastEl, preventDefault() {} }); });
    assert.equal(tabFocused, 'first');
    await act(async () => r.unmount());
    r = null;

    // GlobalToast renders data-motion and keeps mounted when same text is announced with incremented nonce.
    await act(async () => { r = TestRenderer.create(React.createElement(ui.GlobalToast, { store })); });
    const toastNode = r.root.findByProps({ 'data-testid': 'fmail-global-toast' });
    assert.equal(toastNode.props['data-motion'], 'open');
    assert.equal(textOf(toastNode), '已保存');
    await act(async () => { store.announce('已保存'); });
    assert.equal(snap.statusNonce, 2);
    assert.equal(textOf(r.root.findByProps({ 'data-testid': 'fmail-global-toast' })), '已保存');
    await act(async () => r.unmount());
    r = null;

    // F7: GlobalToast renders interactive pending_undo countdown with recipient and 立即撤销发送.
    snap = {
      ...snap,
      relayBanner: {
        kind: 'job',
        id: 'sj_global_1',
        draftId: 'dr_global_1',
        state: 'pending_undo',
        label: '待发送（可撤销）',
        cancelBefore: new Date(Date.now() + 4200).toISOString(),
        recipientSummary: '陈明远',
        undoWindowMs: 4500,
      },
    };
    await act(async () => { r = TestRenderer.create(React.createElement(ui.GlobalToast, { store })); });
    const undoToastText = textOf(r.root.findByProps({ 'data-testid': 'fmail-global-toast' }));
    assert.ok(undoToastText.includes('致 陈明远'), `expected recipient in GlobalToast, got: ${undoToastText}`);
    assert.ok(undoToastText.includes('/ 4.5'), `expected total seconds in GlobalToast, got: ${undoToastText}`);
    assert.ok(undoToastText.includes('立即撤销发送'), `expected 立即撤销发送 button, got: ${undoToastText}`);
    await act(async () => r.unmount());
    r = null;
    snap = { ...snap, relayBanner: null };

    // MailRightPane auto-focuses quick reply textarea when reply opens.
    let replyTextareaFocused = 0;
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.MailRightPane, { store }), {
        createNodeMock: (el) => {
          if (el.type === 'textarea' && el.props['aria-label'] === '快速回复正文') {
            return { focus: () => { replyTextareaFocused += 1; } };
          }
          return null;
        },
      });
      await settle();
    });
    assert.equal(replyTextareaFocused, 1, 'MailRightPane must focus reply textarea when replyOpen is active');
    await act(async () => r.unmount());
    r = null;

    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.GlobalSearchModal, {
        open: true,
        store,
        onClose: () => {},
        onOpenMessage: () => {},
        onOpenTodos: () => {},
        onOpenKnowledge: () => {},
      }));
    });
    const searchBackdrop = r.root.findByProps({ className: 'fmail-modal-backdrop' });
    assert.equal(searchBackdrop.props['data-align'], 'top');
    assert.equal(searchBackdrop.props['data-motion'], 'open');
    await act(async () => r.unmount());
    r = null;

    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.BriefingDrawer, {
        open: true,
        store,
        onClose: () => {},
        onOpenMessage: () => {},
      }));
      await settle();
    });
    assert.equal(r.root.findAllByProps({ className: 'fmail-wb-drawer-head' }).length, 1);
    assert.equal(r.root.findAllByProps({ className: 'fmail-wb-drawer-body' }).length, 1);
    await act(async () => r.unmount());
    r = null;

    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.SendJobStatus, {
        jobs: [{ id: 'sj_gpu', state: 'pending_undo', cancelBefore: new Date(Date.now() + 4000).toISOString(), draftId: 'd_g', revision: 1 }],
        store,
        onJobUpdated: () => {},
      }));
    });
    const prog = r.root.findByProps({ className: 'fmail-job-progress' });
    assert.match(String(prog.props.style?.transform ?? ''), /^scaleX\(/u);
    assert.equal(prog.props.style?.width, undefined);
    await act(async () => r.unmount());
    r = null;

    let composeClosed = 0;
    let confirmCancelled = 0;
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.Compose, {
        draft: { draftId: 'dr_esc', revision: 1, kind: 'new', from: addr('alice'), to: [addr('bob')], cc: [], bcc: [], subject: 'Esc', text: 'Hi', draftDigest: 'sha256:x' },
        store: {
          ...store,
          apiFetch: async (path) => {
            if (path.endsWith('/send')) return { ok: true, status: 200, data: { kind: 'confirmation', confirmationId: 'cnf_1', challenges: [{ kind: 'protected_recipients', count: 1, matchedAddresses: [addr('bob')] }] } };
            if (path.includes('/confirmations/')) { confirmCancelled += 1; return { ok: true, status: 200, data: {} }; }
            return { ok: true, status: 200, data: { items: [], draftId: 'dr_esc', revision: 1, draftDigest: 'sha256:x' } };
          },
        },
        onClose: () => { composeClosed += 1; },
        onJobCreated: () => {},
      }));
      await settle();
    });
    const escFn = keyListeners.at(-1);
    await act(async () => {
      escFn({ key: 'Escape', isComposing: false, keyCode: 27, defaultPrevented: false, target: { closest: (sel) => (sel.includes('.fmail-more-menu') ? {} : null) }, preventDefault() {} });
    });
    assert.equal(composeClosed, 0, 'Escape inside .fmail-more-menu must not close Compose');
    await act(async () => {
      escFn({ key: 'Escape', isComposing: false, keyCode: 27, defaultPrevented: false, target: { closest: (sel) => (sel.includes('.fmail-folder-menu') ? {} : null) }, preventDefault() {} });
    });
    assert.equal(composeClosed, 0, 'Escape inside .fmail-folder-menu must not close Compose');
    await act(async () => { buttonByText(r, '发送').props.onClick(); await settle(); });
    const c3Backdrop = r.root.findByProps({ className: 'fmail-modal-backdrop' });
    await act(async () => { c3Backdrop.props.onClick({ target: c3Backdrop, currentTarget: c3Backdrop }); await settle(); });
    assert.equal(confirmCancelled, 1, 'C3 backdrop click must cancel confirmation when not submitting');
  } finally {
    if (r) await act(async () => r.unmount());
  }
});

test('useInlineConfirm: arms, disarms on Escape (IME-safe), auto-disarms on timeout, and cleans timers on unmount', async () => {
  const docListeners = new Set();
  const docStub = {
    hidden: false,
    body: {},
    activeElement: null,
    addEventListener(t, fn) { if (t === 'keydown') docListeners.add(fn); },
    removeEventListener(t, fn) { if (t === 'keydown') docListeners.delete(fn); },
    querySelector() { return null; },
    createElement() { return { dataset: {}, remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub);
  let ctl = null;
  function Probe() {
    ctl = ui.useInlineConfirm(50);
    return React.createElement('div', null, ctl.armed ?? 'none');
  }
  let r = null;
  try {
    await act(async () => { r = TestRenderer.create(React.createElement(Probe)); });
    assert.equal(ctl.armed, null);
    await act(async () => { ctl.arm('target-a'); });
    assert.equal(ctl.isArmed('target-a'), true);
    assert.equal(docListeners.size, 1);
    await act(async () => { for (const fn of [...docListeners]) fn({ key: 'Escape', isComposing: true, keyCode: 229 }); });
    assert.equal(ctl.isArmed('target-a'), true, 'IME Escape must not disarm');
    await act(async () => { for (const fn of [...docListeners]) fn({ key: 'Escape', isComposing: false, keyCode: 27 }); });
    assert.equal(ctl.armed, null);
    assert.equal(docListeners.size, 0);

    await act(async () => { ctl.arm('target-b'); });
    await act(async () => { await new Promise((res) => setTimeout(res, 90)); });
    assert.equal(ctl.armed, null, 'must auto-disarm after timeout');
  } finally {
    if (r) await act(async () => r.unmount());
  }
  assert.equal(docListeners.size, 0);
});

test('AttachmentLightbox: keeps blobUrl alive during closing animation and revokes once closed', async () => {
  const rafQueue = [];
  const revoked = [];
  let createdCount = 0;
  let resolveAnim = null;
  const animObj = { playState: 'running', finished: new Promise((res) => { resolveAnim = res; }) };
  const docStub = { hidden: false, body: {}, activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector() { return null; }, createElement() { return { dataset: {}, remove() {} }; }, head: { appendChild() {} } };
  const FakeURL = class extends URL {
    static createObjectURL() { createdCount += 1; return `blob:mock-${createdCount}`; }
    static revokeObjectURL(u) { revoked.push(u); }
  };
  const ui = loadUiClient(docStub, {
    URL: FakeURL,
    window: {
      requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
      cancelAnimationFrame: () => {},
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'image/png' },
      blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    }),
  });
  const att = { id: 'a_keep', fileName: 'keep.png', mimeType: 'image/png', byteSize: 512, isInline: false, kind: 'attachment' };
  let r = null;
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.AttachmentLightbox, {
        messageId: 'm_lb',
        attachment: att,
        onClose: () => {},
      }), {
        createNodeMock: (el) => (el.type === 'div' && String(el.props.className ?? '').includes('fmail-lightbox-backdrop')
          ? { getAnimations: () => [animObj] }
          : null),
      });
      await settle();
    });
    assert.equal(revoked.length, 0);
    assert.equal(r.root.findByType('img').props.src, 'blob:mock-1');

    // Close starts closing animation: img src must remain intact and URL not yet revoked.
    await act(async () => {
      r.update(React.createElement(ui.AttachmentLightbox, {
        messageId: 'm_lb',
        attachment: null,
        onClose: () => {},
      }));
    });
    await act(async () => {
      while (rafQueue.length) rafQueue.shift()();
      await settle();
    });
    assert.equal(r.root.findByType('img').props.src, 'blob:mock-1');
    assert.equal(revoked.length, 0);

    // Finish closing animation: now modal unmounts and URL is revoked cleanly.
    await act(async () => { resolveAnim(); await settle(); });
    assert.equal(revoked.length, 1);
    assert.equal(revoked[0], 'blob:mock-1');
    assert.equal(r.toJSON(), null);
  } finally {
    if (r) await act(async () => r.unmount());
  }
});

test('Commit H: QuickOverlay flips below top-edge anchors and GlobalToast clamps remainSec <= totalSec', async () => {
  const docStub = {
    hidden: false,
    body: { tagName: 'BODY' },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector(sel) {
      if (sel === '[data-fmail-capsule-anchor="true"]') {
        return { getBoundingClientRect: () => ({ left: 260, top: 8, width: 120, height: 28, right: 380, bottom: 36 }) };
      }
      return null;
    },
    createElement() { return { dataset: {}, remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub);
  let snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    statusMessage: '',
    statusNonce: 0,
    quickOverlayOpen: true,
    relayBanner: null,
    bootstrap: { bound: true, auth: { state: 'connected', reason: null, lastVerifiedAt: null }, capabilities: {}, unreadCount: 2, activeDraftCount: 0 },
  };
  const listeners = new Set();
  const store = {
    getSnapshot: () => snap,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    setQuickOverlayOpen() {},
    setActiveDraftCount() {},
    setSummaryCounts() {},
    setGlobalToastMounted() {},
    announce() {},
    apiFetch: async (path) => {
      if (path === '/quick-summary') {
        return { ok: true, status: 200, data: { counts: { inboxUnread: 2, unreadClean: 2, priorityUnread: 1, activeDrafts: 0, pendingConfirmations: 0, activeJobs: 0, outstandingCommitments: 0 }, relayBanner: null, items: [] } };
      }
      return { ok: true, status: 200, data: { items: [] } };
    },
  };
  let r = null;
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.QuickOverlay, { store, viewportHeight: 900 }));
      await settle();
    });
    const card = r.root.findByProps({ className: 'fmail-quick-overlay-card' });
    assert.equal(card.props.style.left, '260px');
    assert.equal(card.props.style.top, '44px');
    assert.equal(card.props.style.bottom, undefined);
    await act(async () => r.unmount());
    r = null;

    snap = {
      ...snap,
      relayBanner: {
        kind: 'job',
        id: 'sj_clamp_1',
        draftId: 'dr_clamp_1',
        state: 'pending_undo',
        label: '待发送（可撤销）',
        cancelBefore: new Date(Date.now() + 12_000).toISOString(),
        recipientSummary: 'Bob',
        undoWindowMs: 4500,
      },
    };
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.GlobalToast, { store }));
    });
    const toastNode = r.root.findByProps({ 'data-testid': 'fmail-global-toast' });
    const toastText = textOf(toastNode);
    const m = /(\d+\.\d+)\s*\/\s*(\d+\.\d+)/u.exec(toastText);
    assert.ok(m, `expected countdown remain/total in GlobalToast, got: ${toastText}`);
    const remainSec = Number(m[1]);
    const totalSec = Number(m[2]);
    assert.ok(remainSec <= totalSec, `expected remainSec (${remainSec}) <= totalSec (${totalSec})`);
    const bar = r.root.findByProps({ className: 'fmail-global-toast-progress' });
    const sx = /scaleX\(([^)]+)\)/u.exec(String(bar.props.style?.transform ?? ''));
    assert.ok(sx && Number(sx[1]) <= 1, `expected progress scaleX <= 1, got: ${bar.props.style?.transform}`);
  } finally {
    if (r) await act(async () => r.unmount());
  }
});

test('GlobalSearchModal transitions from open=false to open=true without violating Rules of Hooks', async () => {
  const docStub = {
    hidden: false,
    body: { tagName: 'BODY' },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    createElement() { return { dataset: {}, remove() {} }; },
    head: { appendChild() {} },
  };
  const ui = loadUiClient(docStub);
  const store = {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      bootstrap: { bound: true, auth: { state: 'connected', reason: null, lastVerifiedAt: null }, capabilities: {}, unreadCount: 0, activeDraftCount: 0 },
    }),
    subscribe: () => () => {},
    apiFetch: async () => ({ ok: true, status: 200, data: { mail: [], todos: [], knowledge: [], totalMail: 0, hasMore: false } }),
  };
  const baseProps = {
    store,
    onClose: () => {},
    onOpenMessage: () => {},
    onOpenTodos: () => {},
    onOpenKnowledge: () => {},
  };
  let r = null;
  try {
    await act(async () => {
      r = TestRenderer.create(React.createElement(ui.GlobalSearchModal, { ...baseProps, open: false }));
    });
    assert.equal(r.toJSON(), null, 'closed GlobalSearchModal should render null');
    await act(async () => {
      r.update(React.createElement(ui.GlobalSearchModal, { ...baseProps, open: true }));
      await settle();
    });
    const modal = r.root.findByProps({ 'data-testid': 'fmail-global-search-modal' });
    assert.ok(modal, 'opened GlobalSearchModal must mount cleanly after transitioning from closed');
  } finally {
    if (r) await act(async () => r.unmount());
  }
});
