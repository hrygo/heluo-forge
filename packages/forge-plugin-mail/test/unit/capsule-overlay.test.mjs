import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  assertGeometryAndElevation,
  assertLiveDswTokens,
  assertZeroBareColors,
} from '@heluo/forge-ui/testing';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');

function loadComponents(initialSnap) {
  let snap = { ...initialSnap };
  const listeners = new Set();
  const calls = { overlayOpen: [], panelOpens: 0, navs: [] };
  const store = {
    getSnapshot: () => snap,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setQuickOverlayOpen(open) {
      calls.overlayOpen.push(open);
      snap = { ...snap, quickOverlayOpen: open };
      for (const fn of listeners) fn();
    },
    openMailPanel() {
      calls.panelOpens += 1;
      return true;
    },
    requestNavigation(nav) {
      calls.navs.push(nav);
    },
    setUnreadCount() {},
    setActiveDraftCount() {},
    apiFetch: async () => ({
      ok: true,
      status: 200,
      data: {
        counts: { unreadClean: 2, activeDrafts: 1, pendingConfirmations: 0, activeJobs: 0 },
        relayBanner: null,
        items: [],
      },
    }),
    startAuth: async () => {},
  };

  let captured = null;
  const keyListeners = [];
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (render) => render,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: (fn) => { fn(); },
    useLayoutEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useId: () => 'fmail-cap-id',
  };
  const sandbox = {
    window: {
      innerHeight: 760,
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      addEventListener() {},
      removeEventListener() {},
      __ModuleLoader__: { load(def) { captured = def; } },
    },
    document: {
      hidden: false,
      addEventListener(type, fn) {
        if (type === 'keydown') keyListeners.push(fn);
      },
      removeEventListener(type, fn) {
        const idx = keyListeners.indexOf(fn);
        if (idx >= 0) keyListeners.splice(idx, 1);
      },
    },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    AbortController,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  const exported = captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected import: ${name}`);
  });
  return { exported, store, calls, keyListeners, setSnap(next) { snap = { ...snap, ...next }; } };
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (typeof node.type === 'function') return collectText(node.type(node.props ?? {}));
  return collectText(node.children);
}

test('ABS-03: ComposerCapsule and QuickOverlay fail closed before bootstrap and on legacyConflict', () => {
  const uninit = loadComponents({ initialized: false, iamDenied: false, offline: false, bootstrap: null, statusMessage: '', quickOverlayOpen: true });
  assert.equal(uninit.exported.ComposerCapsule({ store: uninit.store }), null);
  assert.equal(uninit.exported.QuickOverlay({ store: uninit.store }), null);
  assert.equal(uninit.keyListeners.length, 0, 'closed/fail-closed overlay must not bind keydown');

  const conflict = loadComponents({
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: {
      bound: true,
      auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
      account: null,
      policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
      sync: { inFlight: false },
      unreadCount: 5,
      activeDraftCount: 1,
      legacyConflict: { detected: true, pluginId: 'dsh-mail' },
    },
    statusMessage: '',
    quickOverlayOpen: true,
  });
  assert.equal(conflict.exported.ComposerCapsule({ store: conflict.store }), null);
  assert.equal(conflict.exported.QuickOverlay({ store: conflict.store }), null);
  assert.equal(conflict.keyListeners.length, 0, 'legacyConflict must not keep any keydown listener');

  // F4 fail-closed: IAM denied with lingering bootstrap must still hide capsule & overlay.
  const iamDenied = loadComponents({
    initialized: true,
    iamDenied: true,
    offline: false,
    bootstrap: {
      bound: true,
      auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
      account: null,
      policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
      sync: { inFlight: false },
      unreadCount: 5,
      activeDraftCount: 1,
      legacyConflict: { detected: false, pluginId: null },
    },
    statusMessage: '',
    quickOverlayOpen: true,
  });
  assert.equal(iamDenied.exported.ComposerCapsule({ store: iamDenied.store }), null);
  assert.equal(iamDenied.exported.QuickOverlay({ store: iamDenied.store }), null);
});

test('ABS-04: capsule renders unread badge, opens panel on Ctrl/Cmd+Click, overlay obeys 3 height tiers and zero fake buttons', () => {
  const env = loadComponents({
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: {
      bound: true,
      auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
      account: null,
      policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
      sync: { inFlight: false },
      unreadCount: 3,
      activeDraftCount: 0,
      legacyConflict: { detected: false, pluginId: null },
    },
    statusMessage: '',
    quickOverlayOpen: false,
  });
  const capsuleTree = env.exported.ComposerCapsule({ store: env.store });
  assert.ok(capsuleTree);
  const mainBtn = capsuleTree.children[0];
  mainBtn.props.onClick({ metaKey: false, ctrlKey: false });
  assert.deepEqual(env.calls.overlayOpen, [true]);
  mainBtn.props.onClick({ metaKey: true, ctrlKey: false });
  assert.equal(env.calls.panelOpens, 1);

  env.setSnap({ quickOverlayOpen: true });
  const normal = env.exported.QuickOverlay({ store: env.store, viewportHeight: 800 });
  const compact = env.exported.QuickOverlay({ store: env.store, viewportHeight: 560 });
  const minimal = env.exported.QuickOverlay({ store: env.store, viewportHeight: 420 });
  assert.equal(normal.props['data-tier'], 'normal');
  assert.equal(compact.props['data-tier'], 'compact');
  assert.equal(minimal.props['data-tier'], 'minimal');

  // Stage 1.5 scope guard: zero Stage 2-4 fake action buttons in overlay.
  const overlayText = collectText(normal);
  assert.ok(!overlayText.includes('插入对话'), 'must not render chat insertion stub');
  assert.ok(!overlayText.includes('一键起草'), 'must not render AI draft stub');

  // IME guard: keydown while composing must not close overlay.
  assert.ok(env.keyListeners.length > 0);
  env.keyListeners[0]({ key: 'Escape', isComposing: true, keyCode: 229, target: {}, preventDefault() {} });
  assert.equal(env.calls.overlayOpen.length, 1, 'IME Escape must not dismiss overlay');

  // F6: 4 capsule states (syncing, warn, unread, offline).
  const baseBoot = {
    bound: true,
    account: null,
    policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
    sync: { inFlight: false },
    unreadCount: 0,
    activeDraftCount: 0,
    legacyConflict: { detected: false, pluginId: null },
  };
  env.setSnap({ iamDenied: false, offline: false, syncInFlight: true, bootstrap: { ...baseBoot, auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' } } });
  assert.ok(collectText(env.exported.ComposerCapsule({ store: env.store })).includes('同步中'));
  env.setSnap({ syncInFlight: false, offline: false, bootstrap: { ...baseBoot, auth: { state: 'needs-login', reason: 'session-expired', lastVerifiedAt: null, message: '' } } });
  assert.ok(collectText(env.exported.ComposerCapsule({ store: env.store })).includes('需验证'));
  env.setSnap({ syncInFlight: false, offline: true, bootstrap: { ...baseBoot, localReadOnly: true, auth: { state: 'needs-login', reason: 'session-expired', lastVerifiedAt: null, message: '' } } });
  assert.ok(collectText(env.exported.ComposerCapsule({ store: env.store })).includes('离线只读'));
  env.setSnap({ syncInFlight: false, offline: false, priorityUnreadCount: 2, bootstrap: { ...baseBoot, unreadCount: 7, auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' } } });
  assert.ok(collectText(env.exported.ComposerCapsule({ store: env.store })).includes('7'), 'capsule unread badge must stay synced with total unreadCount');
});

test('capsule-overlay.css satisfies live DSH token, bare color, and geometry/elevation guards', () => {
  const css = readFileSync(join(PKG_ROOT, 'src/ui/styles/capsule-overlay.css'), 'utf8');
  assertLiveDswTokens(css);
  assertZeroBareColors(css);
  assertGeometryAndElevation(css);
});

test('issue #1410 A3/A4/A5: QuickOverlay never mutates global unread badge, labels outbound rows, and renders handoff fallback', async () => {
  let setUnreadCalls = 0;
  let captured = null;
  let stateSeq = 0;
  const states = [];
  const setters = [];
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (render) => render,
    useState(initial) {
      const idx = stateSeq++;
      if (!(idx in states)) states[idx] = typeof initial === 'function' ? initial() : initial;
      if (!setters[idx]) setters[idx] = (next) => { states[idx] = typeof next === 'function' ? next(states[idx]) : next; };
      return [states[idx], setters[idx]];
    },
    useRef: (initial) => ({ current: initial }),
    useEffect: (fn) => { fn(); },
    useLayoutEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useId: () => 'fmail-cap-1410',
  };
  const sandbox = {
    window: {
      innerHeight: 760,
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      addEventListener() {},
      removeEventListener() {},
      __ModuleLoader__: { load(def) { captured = def; } },
    },
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    AbortController,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  const exported = captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected import: ${name}`);
  });
  const snap = {
    initialized: true,
    iamDenied: false,
    offline: false,
    quickOverlayOpen: true,
    statusMessage: '',
    bootstrap: {
      bound: true,
      auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
      account: null,
      policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
      sync: { inFlight: false },
      unreadCount: 9,
      activeDraftCount: 0,
      legacyConflict: { detected: false, pluginId: null },
    },
  };
  const store = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    setQuickOverlayOpen() {},
    openMailPanel() { return true; },
    openChatView() { return true; },
    requestNavigation() {},
    setUnreadCount() { setUnreadCalls += 1; },
    setActiveDraftCount() {},
    handoffToChatDraft: async () => 'unavailable',
    apiFetch: async () => ({
      ok: true,
      status: 200,
      data: {
        counts: { unreadClean: 2, inboxUnread: 2, activeDrafts: 0, pendingConfirmations: 0, activeJobs: 0 },
        relayBanner: null,
        items: [{
          id: 'm_out_1',
          folderId: 'sent',
          direction: 'outbound',
          toSummary: '李四',
          from: { name: 'Alice', email: ['alice', 'corp.example'].join('@') },
          subject: '外发核对',
          receivedAt: '2026-12-29T01:00:00.000Z',
          isRead: true,
          priority: 'P2',
          hasAttachment: false,
        }],
      },
    }),
    startAuth: async () => {},
  };

  // First render triggers loadSummary effect; second render sees populated summary.
  exported.QuickOverlay({ store, viewportHeight: 760 });
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  stateSeq = 0;
  const tree = exported.QuickOverlay({ store, viewportHeight: 760 });
  assert.equal(setUnreadCalls, 0, 'QuickOverlay must never overwrite sidebar unread badge');
  const txt = collectText(tree);
  assert.ok(txt.includes('已发送'));
  assert.ok(txt.includes('致：李四'));

  // Trigger quick prompt #1 and assert fallback textarea appears when handoff is unavailable.
  function findPromptBtn(node) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const ch of node) {
        const hit = findPromptBtn(ch);
        if (hit) return hit;
      }
      return null;
    }
    if (node.type === 'button' && typeof node.props?.className === 'string' && node.props.className.includes('fmail-quick-bento-card')) return node;
    for (const ch of node.children ?? []) {
      const hit = findPromptBtn(ch);
      if (hit) return hit;
    }
    return null;
  }
  const promptBtn = findPromptBtn(tree);
  assert.ok(promptBtn);
  promptBtn.props.onClick();
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  stateSeq = 0;
  const afterTree = exported.QuickOverlay({ store, viewportHeight: 760 });
  function findTestId(node, id) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const ch of node) {
        const hit = findTestId(ch, id);
        if (hit) return hit;
      }
      return null;
    }
    if (node.props?.['data-testid'] === id) return node;
    for (const ch of node.children ?? []) {
      const hit = findTestId(ch, id);
      if (hit) return hit;
    }
    return null;
  }
  assert.ok(findTestId(afterTree, 'fmail-quick-handoff-fallback'));
});

test('QuickOverlay anti-drift: pinned stays anchored in place without flying to top-right, and tracks scroll/transition/containing-block', () => {
  const css = readFileSync(join(PKG_ROOT, 'src/ui/styles/capsule-overlay.css'), 'utf8');
  const pinnedLayerMatch = css.match(/\.fmail-quick-overlay-layer\[data-pinned="true"\]\s*\{([^}]*)\}/);
  assert.ok(pinnedLayerMatch, 'must define [data-pinned="true"] layer rule');
  const pinnedLayerBody = pinnedLayerMatch[1];
  assert.ok(!/align-items\s*:\s*flex-start/.test(pinnedLayerBody), 'pinned overlay must NOT jump to top-start');
  assert.ok(!/justify-content\s*:\s*flex-end/.test(pinnedLayerBody), 'pinned overlay must NOT fly to top-right corner');
  assert.ok(/pointer-events\s*:\s*none/.test(pinnedLayerBody), 'pinned overlay backdrop must remain click-through');

  const pinnedCardMatch = css.match(/\.fmail-quick-overlay-layer\[data-pinned="true"\]\s+\.fmail-quick-overlay-card\s*\{([^}]*)\}/);
  if (pinnedCardMatch) {
    assert.ok(!/transform-origin\s*:\s*top right/.test(pinnedCardMatch[1]), 'pinned card must keep bottom-left anchor origin');
  }

  const src = readFileSync(join(PKG_ROOT, 'src/ui/QuickOverlay.tsx'), 'utf8');
  assert.ok(src.includes("addEventListener('scroll'"), 'QuickOverlay must track capturing scroll events');
  assert.ok(src.includes("addEventListener('transitionend'"), 'QuickOverlay must track sidebar/layout transitionend events');
  assert.ok(src.includes('resolveQuickOverlayAnchorRect'), 'QuickOverlay must use pure anchor geometry helper with containing-block offset & hysteresis');

  const env = loadComponents({
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: {
      bound: true,
      auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
      account: null,
      policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
      sync: { inFlight: false },
      unreadCount: 0,
      activeDraftCount: 0,
      legacyConflict: { detected: false, pluginId: null },
    },
    statusMessage: '',
    quickOverlayOpen: true,
  });
  const resolveRect = env.exported.resolveQuickOverlayAnchorRect;
  assert.equal(typeof resolveRect, 'function');

  // 1. Default desktop anchors cleanly above the composer capsule.
  const above = resolveRect({
    anchorRect: { left: 260, top: 700, bottom: 728, width: 108, height: 28 },
    viewportWidth: 1280,
    viewportHeight: 800,
    layoutMaxHeight: 560,
  });
  assert.deepEqual({ ...above }, { left: 260, bottom: 108, maxHeight: 560, placement: 'above' });

  // 2. Fixed containing block offset is subtracted from viewport coordinates.
  const offset = resolveRect({
    anchorRect: { left: 460, top: 750, bottom: 778, width: 108, height: 28 },
    viewportWidth: 1280,
    viewportHeight: 800,
    containingBlockRect: { left: 200, top: 50, width: 1000, height: 740 },
    layoutMaxHeight: 560,
  });
  assert.equal(offset.left, 260);
  assert.equal(offset.bottom, 48);
  assert.equal(offset.placement, 'above');

  // 3. Hysteresis prevents jitter near the flip threshold.
  const stayAbove = resolveRect({
    anchorRect: { left: 260, top: 230, bottom: 258, width: 108, height: 28 },
    viewportWidth: 1280,
    viewportHeight: 800,
    layoutMaxHeight: 560,
    previousPlacement: 'above',
  });
  assert.equal(stayAbove.placement, 'above', 'spaceAbove=214 must stay above when previously above');
  const stayBelow = resolveRect({
    anchorRect: { left: 260, top: 230, bottom: 258, width: 108, height: 28 },
    viewportWidth: 1280,
    viewportHeight: 800,
    layoutMaxHeight: 560,
    previousPlacement: 'below',
  });
  assert.equal(stayBelow.placement, 'below', 'spaceAbove=214 must stay below when previously below');

  // 4. Flips cleanly to below when spaceAbove is genuinely cramped.
  const flippedBelow = resolveRect({
    anchorRect: { left: 260, top: 120, bottom: 148, width: 108, height: 28 },
    viewportWidth: 1280,
    viewportHeight: 800,
    layoutMaxHeight: 560,
    previousPlacement: 'above',
  });
  assert.equal(flippedBelow.placement, 'below');
  assert.equal(flippedBelow.top, 156);

  // 5. Horizontal right-edge clamp & narrow/zero-size guards.
  const clamped = resolveRect({
    anchorRect: { left: 1180, top: 700, bottom: 728, width: 80, height: 28 },
    viewportWidth: 1280,
    viewportHeight: 800,
    layoutMaxHeight: 560,
  });
  assert.equal(clamped.left, 748);
  assert.equal(resolveRect({ anchorRect: { left: 10, top: 10, bottom: 38, width: 80, height: 28 }, viewportWidth: 720, viewportHeight: 800, layoutMaxHeight: 560 }), null);
  assert.equal(resolveRect({ anchorRect: { left: 0, top: 0, bottom: 0, width: 0, height: 0 }, viewportWidth: 1280, viewportHeight: 800, layoutMaxHeight: 560 }), null);
});

test('M1 F21/F23: capsule data-open/sep/icon, overlay copy & elevated 1x border guard, filter chips, latestDraft strip, and right-pane compose', async () => {
  const css = readFileSync(join(PKG_ROOT, 'src/ui/styles/capsule-overlay.css'), 'utf8');
  assert.ok(!/@media\s*\(max-resolution:\s*1\.5dppx\)\s*\{[^}]*\.fmail-quick-overlay-card[^}]*border-width:\s*1px/s.test(css),
    'elevated border:0 quick overlay card must not gain border-width:1px in 1x DPI media query');
  assert.ok(css.includes('.fmail-capsule[data-open="true"]'));
  assert.ok(css.includes('.fmail-capsule-sep'));

  const env = loadComponents({
    initialized: true,
    iamDenied: false,
    offline: false,
    quickOverlayOpen: true,
    bootstrap: {
      bound: true,
      auth: { state: 'connected', reason: null, lastVerifiedAt: null, message: '' },
      account: null,
      policy: { state: 'absent', ruleSetVersion: null, maxPayloadBytes: 0 },
      sync: { inFlight: false },
      unreadCount: 3,
      activeDraftCount: 1,
      legacyConflict: { detected: false, pluginId: null },
    },
    statusMessage: '',
  });
  const capTree = env.exported.ComposerCapsule({ store: env.store });
  assert.equal(capTree.props['data-open'], 'true');
  assert.ok(capTree.children.some((ch) => ch?.props?.className === 'fmail-capsule-sep'));

  const qTree = env.exported.QuickOverlay({ store: env.store, viewportHeight: 800 });
  const qText = collectText(qTree);
  assert.ok(!qText.includes('已固定右侧'), 'must replace outdated right-pin wording');
  assert.ok(qText.includes('固定展开'));
  assert.ok(qText.includes('高优'));
  assert.ok(qText.includes('主送'));
  assert.ok(qText.includes('含附件'));
  assert.ok(qText.includes('梳理今日重点'));
  assert.ok(qText.includes('帮我起草回复'));
  assert.ok(qText.includes('原地展开右侧工作台'));
  assert.ok(!qText.includes('紧急与重要'), 'compact segmented track uses 高优');
  assert.ok(!qText.includes('紧急主送'), 'compact segmented track uses 主送');
});
