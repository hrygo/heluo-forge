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
});

test('capsule-overlay.css satisfies live DSH token, bare color, and geometry/elevation guards', () => {
  const css = readFileSync(join(PKG_ROOT, 'src/ui/styles/capsule-overlay.css'), 'utf8');
  assertLiveDswTokens(css);
  assertZeroBareColors(css);
  assertGeometryAndElevation(css);
});
