import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function fakeReact(stateOverrides = new Map()) {
  const states = [];
  let effectCleanupList = [];
  const base = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (render) => render,
    useState: (initial) => {
      const idx = states.length;
      const val = stateOverrides.has(idx)
        ? stateOverrides.get(idx)
        : (typeof initial === 'function' ? initial() : initial);
      states.push(val);
      return [val, () => {}];
    },
    useRef: (initial) => ({ current: initial }),
    useEffect: (fn) => {
      const cleanup = fn();
      if (typeof cleanup === 'function') effectCleanupList.push(cleanup);
    },
    useLayoutEffect: () => {},
    useCallback: (cb) => cb,
    useMemo: (factory) => factory(),
    useId: () => 'fmail-native-test',
  };
  return {
    react: new Proxy(base, {
      get(target, key) {
        if (key in target) return target[key];
        return () => {};
      },
    }),
    runCleanups: () => {
      for (const fn of effectCleanupList.splice(0)) fn();
    },
  };
}

function loadClientModule(reactOverride) {
  const source = readFileSync(CLIENT_FILE, 'utf8');
  let captured = null;
  const head = [];
  const sandbox = {
    window: {
      __ModuleLoader__: { load(def) { captured = def; } },
      addEventListener() {},
      removeEventListener() {},
    },
    document: {
      hidden: false,
      head: { appendChild(el) { head.push(el); } },
      querySelector() { return null; },
      createElement(tag) {
        return { tagName: tag.toUpperCase(), dataset: {}, textContent: '', remove() {} };
      },
      addEventListener() {},
      removeEventListener() {},
    },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    URLSearchParams,
    fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) }),
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' });
  const exported = captured.factory((name) => {
    if (name === 'react') return reactOverride;
    throw new Error(`unexpected require: ${name}`);
  });
  return exported;
}

function makeConnectedStore(apiHandler) {
  const listeners = new Set();
  let snapshot = {
    initialized: true,
    iamDenied: false,
    offline: false,
    bootstrap: {
      bound: true,
      account: { accountId: 'acct-1', email: addr('alice') },
      auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2026-12-31T00:00:00.000Z' },
      transport: { available: true },
      capabilities: {
        supportsFolderRole: true,
        supportsSentLookup: true,
        supportsOab: true,
      },
      settings: null,
      sync: { inFlight: false },
      legacyConflict: { detected: false, pluginId: null },
    },
    statusMessage: '',
    statusNonce: 0,
    relayBanner: null,
    inputDockMounted: false,
    handoffGuidance: null,
    linkedContext: null,
  };
  const calls = { rightPane: [], nav: [], openPanel: 0, announce: [], api: [], inputDockMounted: [], guidance: [] };
  const emit = (patch) => {
    snapshot = { ...snapshot, ...patch };
    for (const fn of listeners) fn();
  };
  const store = {
    getSnapshot: () => snapshot,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async refreshBootstrap() { return snapshot.bootstrap; },
    async startAuth() {},
    async cancelAuth() {},
    announce(msg) { calls.announce.push(msg); },
    setOffline(v) { emit({ offline: v }); },
    setSummaryCounts(c) { emit(c); },
    requestNavigation(nav) { calls.nav.push(nav); },
    openMailPanel() { calls.openPanel += 1; return true; },
    openRightPane(target) { calls.rightPane.push(target); return true; },
    setInputDockMounted(v) { calls.inputDockMounted.push(v); emit({ inputDockMounted: v }); },
    setHandoffGuidance(v) { calls.guidance.push(v); emit({ handoffGuidance: v }); },
    clearLinkedContext() { emit({ linkedContext: null }); },
    async apiFetch(path, init = {}) {
      calls.api.push({ path, init });
      return apiHandler(path, init);
    },
    _emit: emit,
  };
  return { store, calls };
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  return collectText(node.children);
}

function findByTestId(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByTestId(child, id);
      if (hit) return hit;
    }
    return null;
  }
  if (node.props?.['data-testid'] === id) return node;
  return findByTestId(node.children, id);
}

function findButtons(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findButtons(child, out);
    return out;
  }
  if (node.type === 'button') out.push(node);
  findButtons(node.children, out);
  return out;
}

test('native @ trigger source searches clean refs, uses appearance=file, opens targets, and fails closed on serialize', async () => {
  const { react } = fakeReact();
  const mod = loadClientModule(react);

  let registeredSource = null;
  let triggerDisposed = false;
  let registeredCmd = null;
  let cmdDisposed = false;
  let registeredUserTextRule = null;
  let userTextRuleDisposed = false;
  const declaredSlots = new Set([
    'sidebar.panellist', 'main', 'settings.section',
    'conversation.input.dock', 'conversation.composer.dock', 'conversation.input.reference.icon',
    'conversation.user.text.node',
  ]);
  const slotRegs = [];
  let cleanup = null;

  const ctx = {
    effect(cb) {
      cleanup = cb();
      return cleanup;
    },
    inject(names, cb) {
      if (names.length === 1 && names[0] === 'inputTriggers') {
        const ret = cb({
          inputTriggers: {
            registerSource(src) {
              registeredSource = src;
              return () => { triggerDisposed = true; };
            },
          },
        });
        return ret;
      }
      if (names.length === 1 && names[0] === 'commandUi') {
        const ret = cb({
          commandUi: {
            register(contrib) {
              registeredCmd = contrib;
              return () => { cmdDisposed = true; };
            },
          },
        });
        return ret;
      }
      if (names.length === 1 && names[0] === 'uiConversation') {
        return cb({
          uiConversation: {
            userText: {
              register(rule) {
                registeredUserTextRule = rule;
                return () => { userTextRuleDisposed = true; };
              },
            },
            events: { register: () => () => {} },
          },
        });
      }
      return undefined;
    },
    slots: {
      inject(_name, cb) {
        return cb();
      },
      register(opts, comp) {
        assert.ok(declaredSlots.has(opts.name), `unexpected slot ${opts.name}`);
        const entry = { ...opts, comp, released: false };
        slotRegs.push(entry);
        return () => { entry.released = true; };
      },
    },
  };

  // Before availability resolves, trigger and command must NOT be registered.
  mod.apply(ctx);
  assert.equal(registeredSource, null);
  assert.equal(registeredCmd, null);

  await new Promise((r) => setTimeout(r, 20));
  assert.ok(registeredSource, 'inputTriggers source must register once mounted');
  assert.equal(registeredSource.name, 'forge-mail');
  assert.equal(registeredSource.trigger, '@');
  assert.equal(registeredSource.order, 2);
  assert.equal(registeredSource.showGroupTitle, false);
  assert.ok(registeredCmd, 'commandUi /mail must register once mounted');
  assert.equal(registeredCmd.name, 'mail');
  assert.equal(registeredCmd.ui.kind, 'popupSelect');
  assert.ok(registeredUserTextRule, 'userText folding rule must register');
  assert.equal(registeredUserTextRule.id, 'forge-mail-ref');
  assert.ok(slotRegs.some((r) => r.name === 'conversation.input.dock' && r.order === 10));
  assert.ok(slotRegs.some((r) => r.name === 'conversation.input.reference.icon' && r.key === 'forge-mail'));
  assert.ok(slotRegs.some((r) => r.name === 'conversation.user.text.node' && r.key === 'forge-mail-ref' && r.priority === 100));

  cleanup();
  assert.equal(triggerDisposed, true);
  assert.equal(cmdDisposed, true);
  assert.equal(userTextRuleDisposed, true);
  assert.ok(slotRegs.every((r) => r.released));
});

test('MailInputDock renders live undo countdown and cancels via API; MailComposerDock suppresses duplicate relayBanner', async () => {
  const { react, runCleanups } = fakeReact();
  const mod = loadClientModule(react);

  const future = new Date(Date.now() + 9_000).toISOString();
  const { store, calls } = makeConnectedStore(async (path, init) => {
    if (path === '/send-jobs/job-9/cancel' && init.method === 'POST') {
      return { ok: true, status: 200, data: { id: 'job-9', state: 'cancelled' } };
    }
    return { ok: false, status: 404, code: 'NOT_FOUND' };
  });
  store._emit({
    relayBanner: {
      kind: 'job',
      id: 'job-9',
      draftId: 'draft-1',
      state: 'pending_undo',
      label: '邮件将在倒计时后发送',
      cancelBefore: future,
    },
    handoffGuidance: {
      text: '已填入对话草稿，请补充要求后发送',
      messageId: 'msg-42',
      folderId: 'inbox',
    },
  });

  const inputDockTree = mod.MailInputDock({ store });
  assert.equal(store.getSnapshot().inputDockMounted, true);
  assert.ok(findByTestId(inputDockTree, 'fmail-input-dock-countdown'));
  assert.ok(collectText(inputDockTree).includes('撤销发送'));
  assert.ok(collectText(inputDockTree).includes('打开伴读'));

  const buttons = findButtons(inputDockTree);
  const cancelBtn = buttons.find((b) => collectText(b).includes('撤销发送'));
  assert.ok(cancelBtn);
  cancelBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(calls.api.some((c) => c.path === '/send-jobs/job-9/cancel' && c.init.method === 'POST'));
  assert.ok(calls.announce.some((m) => m.includes('已撤销')));

  const openPaneBtn = buttons.find((b) => collectText(b).includes('打开伴读'));
  openPaneBtn.props.onClick();
  assert.deepEqual(
    JSON.parse(JSON.stringify(calls.rightPane)),
    [{ mode: 'read', messageId: 'msg-42', folderId: 'inbox' }],
  );

  // While inputDockMounted is true, MailComposerDock suppresses duplicate relay banner.
  assert.equal(mod.MailComposerDock({ store }), null);

  // Unmounting MailInputDock restores MailComposerDock relay fallback.
  runCleanups();
  assert.equal(store.getSnapshot().inputDockMounted, false);
  store._emit({
    relayBanner: {
      kind: 'confirmation',
      id: 'cnf-1',
      draftId: 'draft-2',
      state: 'pending_confirmation',
      label: '存在待确认的外发邮件',
      cancelBefore: null,
    },
  });
  const fallbackTree = mod.MailComposerDock({ store });
  assert.ok(findByTestId(fallbackTree, 'fmail-composer-dock'));
});

test('trigger codec serialize throws plain Chinese copy on DLP block; /mail popupSelect returns 2 groups with plain labels', async () => {
  const { react } = fakeReact();
  const mod = loadClientModule(react);

  let failSerializeCode = null;
  const { store, calls } = makeConnectedStore(async (path, init) => {
    if (path.startsWith('/references/search')) {
      return {
        ok: true,
        status: 200,
        data: {
          items: [
            {
              ref: 'forge-mail:msg:m-1',
              kind: 'message',
              id: 'm-1',
              folderId: 'inbox',
              title: '季度预算复核',
              subtitle: '财务部',
              badge: '紧急',
              categoryLabel: '邮件',
              meta: '12/31 09:00',
              spamState: 'clean',
            },
          ],
        },
      };
    }
    if (path === '/references/serialize' && init.method === 'POST') {
      if (failSerializeCode) return { ok: false, status: 403, code: failSerializeCode };
      return { ok: true, status: 200, data: { text: '[引用邮件]\n季度预算复核' } };
    }
    if (path === '/quick-summary' && init.method === 'POST') {
      return {
        ok: true,
        status: 200,
        data: {
          counts: { unreadClean: 2, activeDrafts: 0, pendingConfirmations: 0, activeJobs: 0 },
          relayBanner: null,
          items: [
            {
              id: 'm-1',
              folderId: 'inbox',
              subject: '季度预算复核',
              from: { name: '张三', email: addr('zhangsan') },
              receivedAt: '2026-12-31T01:00:00.000Z',
              isRead: false,
              priority: 'P0',
            },
          ],
        },
      };
    }
    return { ok: false, status: 404, code: 'NOT_FOUND' };
  });

  // Extract trigger source & command contribution via apply()
  let src = null;
  let cmd = null;
  const ctx = {
    effect(cb) { return cb(); },
    inject(names, cb) {
      if (names[0] === 'inputTriggers') return cb({ inputTriggers: { registerSource(s) { src = s; return () => {}; } } });
      if (names[0] === 'commandUi') return cb({ commandUi: { register(c) { cmd = c; return () => {}; } } });
      return undefined;
    },
    slots: { inject: (_n, cb) => cb(), register: () => () => {} },
  };
  mod.apply(ctx);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(src && cmd);

  // Verify createMailReferenceTriggerSource directly via exported helper test through store override
  // (using apply's internal store isn't connected without /bootstrap mock, so assert via api call guard first)
  assert.equal((await src.candidates({ sessionId: 's1' }, { query: '预算', quoted: true })).length, 0);

  // Build isolated store with mocked fetch inside sandbox for full candidate/serialize/command assertions
  const sourceText = readFileSync(CLIENT_FILE, 'utf8');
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
    fetch: async (url, init = {}) => {
      const path = String(url).replace(/^\/mail\/v1/u, '');
      if (path === '/availability') return { ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) };
      if (path === '/bootstrap') return { ok: true, status: 200, text: async () => JSON.stringify(store.getSnapshot().bootstrap) };
      const res = await store.apiFetch(path, init);
      return {
        ok: res.ok,
        status: res.status,
        text: async () => JSON.stringify(res.ok ? res.data : { error: { code: res.code } }),
      };
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(sourceText, sandbox, { filename: 'lib/client.js' });
  const m = captured.factory((name) => (name === 'react' ? react : null));
  let liveSrc = null;
  let liveCmd = null;
  m.apply({
    effect: (cb) => cb(),
    inject: (names, cb) => {
      if (names[0] === 'inputTriggers') return cb({ inputTriggers: { registerSource(s) { liveSrc = s; return () => {}; } } });
      if (names[0] === 'commandUi') return cb({ commandUi: { register(c) { liveCmd = c; return () => {}; } } });
      return undefined;
    },
    slots: { inject: (_n, cb) => cb(), register: () => () => {} },
  });
  await new Promise((r) => setTimeout(r, 30));

  const candidates = await liveSrc.candidates({ sessionId: 's1' }, { query: '预算', quoted: false });
  assert.equal(candidates.length, 2, 'flat query returns matched item plus drillable directory entry');
  assert.equal(candidates[0].name, '季度预算复核');
  assert.equal(candidates[0].label, undefined, 'must omit label so host MenuView never leaks internal ref as itemAlias');
  assert.equal(candidates[0].section, '小原邮件');
  assert.equal(candidates[0].name.includes('forge-mail:'), false);
  assert.equal(candidates[1].drill, true);
  assert.match(candidates[1].name, /按目录浏览/);

  const drillResult = liveSrc.onPick({ candidate: candidates[1], action: 'drill' });
  assert.deepEqual(JSON.parse(JSON.stringify(drillResult)), { text: '@mail/', continue: true });

  const rootCrumbs = liveSrc.header({ sessionId: 's1' }, { query: 'mail/', drilled: true });
  assert.equal(rootCrumbs.length, 1);
  assert.equal(rootCrumbs[0].label, '小原邮件');

  const rootDirs = await liveSrc.candidates({ sessionId: 's1' }, { query: 'mail/', drilled: true });
  assert.equal(rootDirs.length, 3);
  assert.equal(rootDirs.every((d) => d.drill === true), true);

  const subCrumbs = liveSrc.header({ sessionId: 's1' }, { query: 'mail/inbox/', drilled: true });
  assert.equal(subCrumbs.length, 2);
  assert.equal(subCrumbs[1].label, '收件箱');

  const picked = liveSrc.onPick({ candidate: candidates[0], action: 'pick' });
  assert.equal(picked.insert.appearance, 'file');
  assert.equal(picked.insert.source, 'forge-mail');
  assert.equal(picked.insert.ref, 'forge-mail:msg:m-1');
  assert.equal(liveSrc.codec.clipboardText('forge-mail:msg:m-1'), '邮件：季度预算复核');
  assert.equal(await liveSrc.codec.serialize('forge-mail:msg:m-1'), '[引用邮件]\n季度预算复核');

  failSerializeCode = 'DLP_BLOCKED';
  await assert.rejects(
    () => liveSrc.codec.serialize('forge-mail:msg:m-1'),
    (err) => {
      assert.match(err.message, /敏感信息/);
      assert.doesNotMatch(err.message, /DLP|fail-closed/i);
      return true;
    },
  );

  // /mail popupSelect returns 2 groups with native badge + plain-language labels (no P0)
  const opts = await liveCmd.ui.options({ sessionId: 's1' });
  assert.equal(opts.length, 5);
  assert.equal(opts[0].group.name, 'priority');
  assert.equal(opts[0].badge, '紧急');
  assert.match(opts[0].detail, /张三/);
  assert.doesNotMatch(opts[0].detail, /P0/);
  assert.equal(opts.slice(1).every((o) => o.group.name === 'actions'), true);
  assert.ok(calls.api.length >= 3);
});

test('mailReferenceUserTextRule folds serialized mail references and MailUserTextReference opens right pane for session', () => {
  const { react } = fakeReact();
  const mod = loadClientModule(react);
  const sample = '请比对 @[生产网关 TLS 证书续签](forge-mail:msg:m_42)\n[引用邮件]\n周四 18:00 到期\n[/forge-mail] 的切换窗口。';
  const hit = mod.mailReferenceUserTextRule.match(sample, 0);
  assert.ok(hit);
  assert.equal(hit.id, 'forge-mail-ref');
  assert.equal(hit.data.kind, 'msg');
  assert.equal(hit.data.targetId, 'm_42');
  assert.equal(hit.data.label, '生产网关 TLS 证书续签');
  assert.equal(sample.slice(hit.end), ' 的切换窗口。');

  const opened = [];
  const store = {
    openRightPane: (target, sid) => {
      opened.push({ target, sid });
      return true;
    },
  };
  const btn = mod.MailUserTextReference({ store, sessionId: 'sid-7', node: { data: hit.data }, raw: sample.slice(hit.start, hit.end), interactive: true });
  assert.equal(btn.type, 'button');
  btn.props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), [{ target: { mode: 'read', messageId: 'm_42' }, sid: 'sid-7' }]);

  const staticChip = mod.MailUserTextReference({ store, sessionId: 'sid-7', node: { data: hit.data }, interactive: false });
  assert.equal(staticChip.type, 'span');
});

test('Round 2: trigger byRef and command messageMap caches clear on account switch and IAM denial', async () => {
  const { react } = fakeReact();
  let activeAccountId = 'acct-a';
  let iamDeniedNow = false;
  let quickSummaryCount = 0;

  const sourceText = readFileSync(CLIENT_FILE, 'utf8');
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
    fetch: async (url) => {
      const path = String(url).replace(/^\/mail\/v1/u, '');
      if (path === '/availability' || path.startsWith('/availability?')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ visible: true, reachable: true }) };
      }
      if (path === '/bootstrap') {
        if (iamDeniedNow) {
          return { ok: false, status: 403, text: async () => JSON.stringify({ error: { code: 'IAM_DENIED' } }) };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            bound: true,
            account: { accountId: activeAccountId, email: addr(activeAccountId) },
            auth: { state: 'connected', email: addr(activeAccountId), lastVerifiedAt: '2026-12-31T00:00:00.000Z' },
            transport: { available: true },
            capabilities: { supportsFolderRole: true },
            settings: null,
            sync: { inFlight: false },
            legacyConflict: { detected: false, pluginId: null },
          }),
        };
      }
      if (path.startsWith('/references/search')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            items: [{
              ref: 'forge-mail:msg:m-secret-a',
              kind: 'message',
              id: 'm-secret-a',
              folderId: 'inbox',
              title: '账号 A 私密邮件',
              subtitle: '财务部',
              categoryLabel: '邮件',
              spamState: 'clean',
            }],
          }),
        };
      }
      if (path === '/quick-summary') {
        quickSummaryCount += 1;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            counts: { unreadClean: 1, activeDrafts: 0, pendingConfirmations: 0, activeJobs: 0 },
            relayBanner: null,
            items: [{
              id: `m-cmd-${quickSummaryCount}`,
              folderId: 'inbox',
              subject: `账号 ${activeAccountId} 邮件`,
              from: { name: '张三', email: addr('zhangsan') },
              receivedAt: '2026-12-31T01:00:00.000Z',
              isRead: false,
              priority: 'P0',
            }],
          }),
        };
      }
      return { ok: false, status: 404, text: async () => '{}' };
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(sourceText, sandbox, { filename: 'lib/client.js' });
  const m = captured.factory((name) => (name === 'react' ? react : null));

  let liveSrc = null;
  let liveCmd = null;
  let overlayComp = null;
  let cleanup = null;
  m.apply({
    effect: (cb) => { cleanup = cb(); return cleanup; },
    inject: (names, cb) => {
      if (names[0] === 'inputTriggers') return cb({ inputTriggers: { registerSource(s) { liveSrc = s; return () => {}; } } });
      if (names[0] === 'commandUi') return cb({ commandUi: { register(c) { liveCmd = c; return () => {}; } } });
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
  await new Promise((r) => setTimeout(r, 30));

  const store = overlayComp({}).children[0].props.store;
  await liveSrc.candidates({ sessionId: 's1' }, { query: '私密', quoted: false });
  assert.equal(liveSrc.codec.clipboardText('forge-mail:msg:m-secret-a'), '邮件：账号 A 私密邮件');

  const cmdOptsA = await liveCmd.ui.options({ sessionId: 's1' });
  const firstMsgOpt = cmdOptsA.find((o) => o.group?.name === 'priority');
  assert.ok(firstMsgOpt);

  // Switch account: cached clipboard label for account A must be cleared.
  activeAccountId = 'acct-b';
  await store.refreshBootstrap();
  assert.equal(liveSrc.codec.clipboardText('forge-mail:msg:m-secret-a'), '小原邮件引用');

  // Execute old command option from account A after switch -> must not navigate to stale message.
  const navBefore = store.getSnapshot().pendingNavigation;
  liveCmd.ui.onSelect?.(firstMsgOpt);
  assert.equal(store.getSnapshot().pendingNavigation, navBefore);

  // IAM denial also keeps trigger/command cache purged.
  iamDeniedNow = true;
  await store.refreshBootstrap();
  assert.equal(store.getSnapshot().iamDenied, true);
  assert.equal(liveSrc.codec.clipboardText('forge-mail:msg:m-secret-a'), '小原邮件引用');
  cleanup?.();
});
