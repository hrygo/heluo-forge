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
  const cleanups = [];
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
    useId: () => 'fmail-menus-test',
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

function loadClient(react) {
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
    fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) }),
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: CLIENT_FILE });
  return captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected require: ${name}`);
  });
}

async function flush() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

const PLATFORMS = ['desktop:macos', 'desktop:windows', 'desktop:linux', 'web:macos', 'web:windows', 'web:linux'];

function createSimulatedShortcutRegistry() {
  const claimed = new Map();
  const entries = new Map();
  const chordKey = (chord) => `${[...chord.modifiers].sort().join('+')}+${chord.code}`;

  function reserve(id, defaults) {
    for (const [plat, chord] of Object.entries(defaults)) {
      if (!chord) continue;
      if (plat.startsWith('web:') || plat === 'desktop:linux') {
        if (!chord.modifiers || chord.modifiers.length === 0) {
          throw new Error(`modifier-required: ${id} on ${plat} uses bare ${chord.code}`);
        }
      }
      const key = `${plat}::${chordKey(chord)}`;
      if (claimed.has(key)) {
        throw new Error(`conflict: ${id} collides with ${claimed.get(key)} on ${key}`);
      }
      claimed.set(key, id);
    }
  }

  // Seed host-reserved bindings across desktop & web platforms.
  const all = (modifiers, code) => Object.fromEntries(PLATFORMS.map((p) => [p, { modifiers, code }]));
  reserve('session.search', all(['primary'], 'KeyK'));
  reserve('sidebar.left.toggle', all(['primary'], 'KeyB'));
  reserve('sidebar.right.toggle', all(['primary', 'alt'], 'KeyB'));
  reserve('session.new', all(['primary'], 'KeyN'));
  reserve('workspace.open', all(['primary'], 'KeyO'));
  reserve('settings.open', all(['primary'], 'Comma'));
  reserve('help.shortcuts', all(['primary'], 'Slash'));
  reserve('tab.new', all(['primary'], 'KeyT'));
  reserve('command.palette', all(['primary'], 'KeyP'));
  reserve('terminal.toggle', all(['ctrl'], 'Backquote'));
  reserve('file.open', all(['primary', 'alt'], 'KeyO'));
  reserve('graph.open', all(['primary', 'alt'], 'KeyG'));
  reserve('ui.toggle', all(['primary', 'shift'], 'KeyU'));
  reserve('session.fork', {
    'web:macos': { modifiers: ['primary', 'shift'], code: 'KeyF' },
    'web:windows': { modifiers: ['primary', 'shift'], code: 'KeyF' },
    'web:linux': { modifiers: ['primary', 'shift'], code: 'KeyF' },
  });

  const webLinuxAllowed = new Set(['primary+Slash', 'primary+shift+Comma', 'primary+shift+Period']);

  return {
    entries,
    register(entry) {
      assert.equal(typeof entry.label, 'function', `shortcut ${entry.id} label must be a function`);
      assert.ok(entry.label().length > 0, `shortcut ${entry.id} label must return non-empty text`);
      assert.ok(Array.isArray(entry.regions), `shortcut ${entry.id} regions must be an array`);
      assert.ok(Array.isArray(entry.modals), `shortcut ${entry.id} modals must be an array`);
      if (entry.defaults?.['web:linux']) {
        const key = chordKey(entry.defaults['web:linux']);
        assert.ok(webLinuxAllowed.has(key), `web:linux binding ${key} for ${entry.id} is outside host allowlist`);
      }
      reserve(entry.id, entry.defaults);
      entries.set(entry.id, entry);
      return () => {
        entries.delete(entry.id);
      };
    },
  };
}

test('native shortcuts pass simulated DSH ShortcutRegistry matrix with zero conflicts and strict Web modifier rules', async () => {
  const { react } = fakeReact();
  const mod = loadClient(react);
  const registry = createSimulatedShortcutRegistry();
  let menuProvider = null;
  let menuDisposed = false;
  let cleanup = null;

  mod.apply({
    effect(cb) {
      cleanup = cb();
      return cleanup;
    },
    inject(names, cb) {
      if (names[0] === 'shortcuts') {
        return cb({ shortcuts: registry });
      }
      if (names[0] === 'contextMenus') {
        return cb({
          contextMenus: {
            register(provider) {
              menuProvider = provider;
              return () => { menuDisposed = true; };
            },
            open() {},
          },
        });
      }
      return undefined;
    },
    slots: { inject: (_n, cb) => cb(), register: () => () => {} },
  });
  await flush();

  assert.equal(registry.entries.size, 3, 'must register strictly 3 editable cross-panel modifier shortcuts');
  assert.ok(registry.entries.has('forge-mail.open'));
  assert.ok(registry.entries.has('forge-mail.quickOverlay'));
  assert.ok(registry.entries.has('forge-mail.globalSearch'));
  assert.equal(registry.entries.has('forge-mail.compose'), false, 'panel-scoped bare C stays read-only');

  const openDef = registry.entries.get('forge-mail.open');
  assert.equal(openDef.defaults['web:linux'], undefined, 'forge-mail.open must omit web:linux');
  assert.equal(openDef.resolve({ isComposing: false }).status, 'handled');
  assert.equal(openDef.resolve({ isComposing: true }).status, 'pass', 'IME composition always passes');

  const overlayDef = registry.entries.get('forge-mail.quickOverlay');
  assert.equal(overlayDef.defaults['web:linux'], undefined, 'forge-mail.quickOverlay must omit web:linux');

  const searchDef = registry.entries.get('forge-mail.globalSearch');
  assert.equal(searchDef.defaults['web:linux'], undefined, 'forge-mail.globalSearch must omit web:linux');
  assert.deepEqual(JSON.parse(JSON.stringify(searchDef.defaults['desktop:macos'].modifiers)), ['primary', 'shift']);
  assert.deepEqual(JSON.parse(JSON.stringify(searchDef.defaults['web:macos'].modifiers)), ['primary', 'alt', 'shift']);
  assert.equal(searchDef.resolve({ isComposing: false }).status, 'handled');

  const catalog = mod.readMailShortcutCatalog();
  assert.equal(catalog.length, 3);
  assert.ok(catalog.every((c) => c.label && c.keys && c.scope));
  const readonlyPanel = mod.readMailPanelReadonlyShortcuts();
  assert.equal(readonlyPanel.length, 5);
  assert.deepEqual(JSON.parse(JSON.stringify(readonlyPanel.map((c) => c.keys))), ['C', 'U', 'J', 'K', '/']);

  assert.ok(menuProvider);
  assert.equal(menuProvider.target, 'forge-mail-message');

  cleanup();
  assert.equal(registry.entries.size, 0, 'all shortcuts dispose on teardown');
  assert.equal(menuDisposed, true, 'contextMenu provider disposes on teardown');
});

test('contextMenus filters spam/unknown/readOnly and exposes nested 小原 submenu for clean mail', async () => {
  const { react } = fakeReact();
  const mod = loadClient(react);
  let menuProvider = null;
  let cleanup = null;

  mod.apply({
    effect(cb) {
      cleanup = cb();
      return cleanup;
    },
    inject(names, cb) {
      if (names[0] === 'contextMenus') {
        return cb({
          contextMenus: {
            register(provider) {
              menuProvider = provider;
              return () => {};
            },
            open() {},
          },
        });
      }
      return undefined;
    },
    slots: { inject: (_n, cb) => cb(), register: () => () => {} },
  });
  await flush();

  const dispatched = [];
  const mainSlot = mod.createMailStore('/mail/v1');
  assert.ok(mainSlot);

  // Extract the live store through shell.overlay or register via MailMain slot? We can test via MailList + apply hook!
  let overlayComp = null;
  const cleanup2 = [];
  mod.apply({
    effect(cb) { cleanup2.push(cb()); },
    inject(names, cb) {
      if (names[0] === 'contextMenus') {
        return cb({ contextMenus: { register(p) { menuProvider = p; return () => {}; }, open() {} } });
      }
      return undefined;
    },
    slots: {
      inject: (_n, cb) => cb(),
      register(opts, comp) {
        if (opts.name === 'shell.overlay') overlayComp = comp;
        return () => {};
      },
    },
  });
  await flush();
  const store = overlayComp({}).children[0].props.store;
  const disposeDispatch = store.registerContextMenuDispatcher((action, item) => dispatched.push({ action, id: item.id }));

  const cleanItem = {
    id: 'm-clean',
    folderId: 'inbox',
    spamState: 'clean',
    isRead: false,
    from: { name: '张三', email: addr('zhangsan') },
    subject: '正常邮件',
    snippet: '内容',
    receivedAt: '2026-12-31T01:00:00.000Z',
    hasHtml: false,
    triageState: 'open',
  };
  // Real DSH contextMenus passes `target.value` directly to `resolve`.
  const actionsClean = menuProvider.resolve({
    item: cleanItem,
    readOnly: false,
    supportsReadState: true,
  });
  assert.ok(actionsClean.some((a) => a.id === 'toggle_read' && a.label === '标为已读' && a.shortcutHint === 'U'));
  const doneAction = actionsClean.find((a) => a.id === 'toggle_done');
  assert.ok(doneAction);
  assert.equal(doneAction.shortcutHint, undefined, 'toggle_done must omit undefined E keycap');
  const handoffGroup = actionsClean.find((a) => a.id === 'handoff_group');
  assert.ok(handoffGroup && handoffGroup.label === '小原' && Array.isArray(handoffGroup.children) && handoffGroup.children.length === 3);
  assert.equal(handoffGroup.children[0].label, '在新对话中问小原');
  assert.equal(handoffGroup.children[0].badge, '默认');
  handoffGroup.children[0].run();
  assert.deepEqual(dispatched, [{ action: 'handoff_new', id: 'm-clean' }]);
  assert.ok(actionsClean.some((a) => a.id === 'create_todo' && a.separatorBefore === true));
  assert.ok(actionsClean.some((a) => a.id === 'create_knowledge'));
  assert.ok(actionsClean.some((a) => a.id === 'archive'));

  // Without supportsReadState, toggle_read is omitted.
  const actionsNoRead = menuProvider.resolve({
    value: { item: cleanItem, readOnly: false, supportsReadState: false },
  });
  assert.equal(actionsNoRead.some((a) => a.id === 'toggle_read'), false);

  // Spam & unknown omit AI handoff / todo / knowledge entries.
  const actionsSpam = menuProvider.resolve({
    data: { item: { ...cleanItem, id: 'm-spam', spamState: 'spam' }, readOnly: false, supportsReadState: true },
  });
  assert.equal(actionsSpam.some((a) => a.id === 'handoff_group'), false);
  assert.equal(actionsSpam.some((a) => a.id === 'create_todo'), false);
  assert.equal(actionsSpam.some((a) => a.id === 'create_knowledge'), false);

  // Read-only returns empty list.
  const actionsRo = menuProvider.resolve({
    item: cleanItem,
    readOnly: true,
    supportsReadState: true,
  });
  assert.equal(actionsRo.length, 0);

  disposeDispatch();
  cleanup();
  for (const fn of cleanup2) if (typeof fn === 'function') fn();
});

test('MailList wires onContextMenu and IME-safe Shift+F10/ContextMenu keyboard invocation', () => {
  const { react } = fakeReact();
  const mod = loadClient(react);
  const opened = [];
  const store = {
    getSnapshot: () => ({ initialized: true, iamDenied: false, offline: false, bootstrap: null, statusMessage: '' }),
    subscribe: () => () => {},
    openMessageContextMenu: (item, point) => {
      opened.push({ id: item.id, point });
      return true;
    },
  };
  const tree = mod.MailList({
    store,
    items: [
      {
        id: 'm-1',
        folderId: 'inbox',
        spamState: 'clean',
        isRead: false,
        from: { name: '李四', email: addr('lisi') },
        subject: '右键菜单测试',
        snippet: '摘要',
        receivedAt: '2026-12-31T01:00:00.000Z',
        hasHtml: false,
      },
    ],
    selectedId: 'm-1',
    loading: false,
    supportsReadState: true,
    onSelect: () => {},
  });

  const findRowBtn = (node) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const c of node) {
        const hit = findRowBtn(c);
        if (hit) return hit;
      }
      return null;
    }
    if (node.type === 'button' && node.props?.['data-mail-row-id'] === 'm-1') return node;
    return findRowBtn(node.children);
  };
  const rowBtn = findRowBtn(tree);
  assert.ok(rowBtn);

  let prevented = false;
  rowBtn.props.onContextMenu({ preventDefault: () => { prevented = true; }, clientX: 120, clientY: 240 });
  assert.equal(prevented, true);
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), [{ id: 'm-1', point: { x: 120, y: 240 } }]);

  // IME composing must be ignored.
  rowBtn.props.onKeyDown({
    key: 'F10',
    shiftKey: true,
    isComposing: true,
    keyCode: 229,
    preventDefault: () => {},
    currentTarget: { getBoundingClientRect: () => ({ left: 10, bottom: 20 }) },
  });
  assert.equal(opened.length, 1);

  // Real Shift+F10 opens context menu at row anchor.
  rowBtn.props.onKeyDown({
    key: 'F10',
    shiftKey: true,
    isComposing: false,
    keyCode: 121,
    preventDefault: () => {},
    currentTarget: { getBoundingClientRect: () => ({ left: 16, bottom: 64 }) },
  });
  assert.equal(opened.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(opened[1].point)), { x: 16, y: 64 });
});

test('MailList binds host provideRoot useContextMenu getTriggerProps when supplied', () => {
  const { react } = fakeReact();
  const mod = loadClient(react);
  const capturedTargets = [];
  const capturedHandlers = [];
  let hookCalls = 0;
  const useContextMenu = () => {
    hookCalls += 1;
    return {
      getTriggerProps(targetFactory, handlers) {
        capturedTargets.push(targetFactory());
        capturedHandlers.push(handlers);
        return { ...handlers, 'data-host-ctx-bound': 'true' };
      },
    };
  };

  // Empty list must still invoke useContextMenu before any early return (Rules of Hooks).
  mod.MailList({
    useContextMenu,
    items: [],
    selectedId: null,
    loading: false,
    onSelect: () => {},
  });
  assert.equal(hookCalls, 1);

  const tree = mod.MailList({
    useContextMenu,
    items: [
      {
        id: 'm-host',
        folderId: 'inbox',
        spamState: 'clean',
        isRead: true,
        from: { name: '王静', email: addr('wang') },
        subject: '宿主右键透传',
        snippet: '摘要',
        receivedAt: '2026-12-31T01:00:00.000Z',
        hasHtml: false,
      },
    ],
    selectedId: 'm-host',
    loading: false,
    supportsReadState: true,
    readOnly: false,
    onSelect: () => {},
  });

  assert.equal(hookCalls, 2);
  assert.equal(capturedTargets.length, 1);
  assert.equal(capturedTargets[0].kind, 'forge-mail-message');
  assert.equal(capturedTargets[0].value.item.id, 'm-host');
  assert.equal(capturedTargets[0].value.supportsReadState, true);
  assert.equal(capturedHandlers[0].onContextMenu, undefined, 'must not preempt host contextMenu with preventDefault');
  assert.equal(capturedHandlers[0].onKeyDown, undefined, 'must not preempt host keyboard contextMenu with preventDefault');

  const findBound = (node) => {
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node)) return node.some(findBound);
    if (node.props?.['data-host-ctx-bound'] === 'true') return true;
    return findBound(node.children);
  };
  assert.equal(findBound(tree), true);
});
