import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function fakeReact(stateList = []) {
  let cursor = 0;
  const base = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (render) => render,
    useState: (initial) => {
      const idx = cursor;
      cursor += 1;
      const val = idx in stateList
        ? stateList[idx]
        : (typeof initial === 'function' ? initial() : initial);
      return [val, (next) => {
        stateList[idx] = typeof next === 'function' ? next(stateList[idx]) : next;
      }];
    },
    useRef: (initial) => ({ current: initial }),
    useEffect: (fn) => {
      fn();
    },
    useLayoutEffect: () => {},
    useCallback: (cb) => cb,
    useMemo: (factory) => factory(),
    useId: () => 'fmail-sched-ui-test',
  };
  return new Proxy(base, {
    get(target, key) {
      if (key in target) return target[key];
      return () => {};
    },
  });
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
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}' }),
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: CLIENT_FILE });
  return captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected require: ${name}`);
  });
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
    for (const c of node) {
      const hit = findByTestId(c, id);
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
    for (const c of node) findButtons(c, out);
    return out;
  }
  if (node.type === 'button') out.push(node);
  findButtons(node.children, out);
  return out;
}

function makeStore({ supportsScheduledBriefing, apiHandler }) {
  const bootstrap = {
    bound: true,
    account: { accountId: 'acct-1', email: addr('alice') },
    auth: { state: 'connected', email: addr('alice'), lastVerifiedAt: '2026-12-31T00:00:00.000Z' },
    transport: { available: true },
    capabilities: {
      supportsFolderRole: true,
      supportsSentLookup: true,
      supportsOab: true,
      supportsScheduledBriefing,
    },
    settings: {
      syncIntervalSec: 60,
      oabSyncIntervalSec: 21600,
      undoDelayMs: 4500,
      autoDownloadMaxBytes: 50 * 1024 * 1024,
      signatureText: '',
      internalDomains: [],
      trustedImageSenders: [],
      updatedAt: null,
    },
    sync: { inFlight: false },
    legacyConflict: { detected: false, pluginId: null },
  };
  return {
    getSnapshot: () => ({
      initialized: true,
      iamDenied: false,
      offline: false,
      bootstrap,
      statusMessage: '',
    }),
    subscribe: () => () => {},
    async refreshBootstrap() { return bootstrap; },
    async startAuth() {},
    async cancelAuth() {},
    announce() {},
    setOffline() {},
    getShortcutCatalog: () => [
      { id: 'forge-mail.open', label: '打开小原邮件', keys: '⌥⌘M', scope: '全局' },
      { id: 'forge-mail.quickOverlay', label: '小原邮件速览浮层', keys: '⌥⌘E', scope: '全局' },
      { id: 'forge-mail.globalSearch', label: '跨文件夹搜索邮件', keys: '⇧⌘F（Web ⌥⇧⌘F）', scope: '全局 / 邮件' },
      { id: 'forge-mail.compose', label: '新建邮件', keys: 'C', scope: '邮件工作台（桌面端）' },
    ],
    apiFetch: apiHandler ?? (async () => ({ ok: false, status: 404, code: 'NOT_FOUND' })),
  };
}

test('BriefingScheduleCard degrades honestly without fake save button when host lacks schedule', () => {
  const mod = loadClient(fakeReact());
  const store = makeStore({ supportsScheduledBriefing: false });
  const tree = mod.BriefingScheduleCard({ store, compact: true });
  assert.ok(findByTestId(tree, 'fmail-briefing-schedule-guide'));
  assert.match(collectText(tree), /暂不支持自动定时调度/);
  assert.equal(findButtons(tree).length, 0);
});

test('BriefingScheduleCard calls GET/PUT/POST run/DELETE schedule endpoints with read-only badge', async () => {
  const apiCalls = [];
  const sampleTask = {
    id: 'sched-1',
    active: true,
    status: 'active',
    kind: 'weekly',
    time: '08:50',
    timeZone: 'Asia/Shanghai',
    weekdays: [1, 2, 3, 4, 5],
    targetSessionId: null,
    updatedAt: '2026-12-31T00:00:00.000Z',
    lastRunAt: null,
    lastRunStatus: null,
  };
  const stateList = [];
  const store = makeStore({
    supportsScheduledBriefing: true,
    apiHandler: async (path, init = {}) => {
      apiCalls.push({ path, method: init.method ?? 'GET', body: init.body });
      if (path === '/briefing/schedule' && (!init.method || init.method === 'GET')) {
        return { ok: true, status: 200, data: { supported: true, task: sampleTask } };
      }
      if (path === '/briefing/schedule' && init.method === 'PUT') {
        return { ok: true, status: 200, data: { supported: true, task: sampleTask } };
      }
      if (path === '/briefing/schedule/run' && init.method === 'POST') {
        return { ok: true, status: 200, data: { ok: true, status: 'triggered' } };
      }
      if (path === '/briefing/schedule' && init.method === 'DELETE') {
        return { ok: true, status: 200, data: { supported: true, task: null } };
      }
      return { ok: false, status: 404, code: 'NOT_FOUND' };
    },
  });

  // Pre-seed task into state slot 1 so we inspect loaded task buttons immediately.
  stateList[0] = store.getSnapshot();
  stateList[1] = sampleTask;
  stateList[2] = false;
  stateList[3] = false;
  stateList[4] = 'weekly';
  stateList[5] = '08:50';
  stateList[6] = [1, 2, 3, 4, 5];
  stateList[7] = true;

  const mod = loadClient(fakeReact(stateList));
  const tree = mod.BriefingScheduleCard({ store });
  assert.ok(findByTestId(tree, 'fmail-briefing-schedule-card'));
  const text = collectText(tree);
  assert.match(text, /只读汇总 · 零自动发信/);

  const buttons = findButtons(tree);
  const saveBtn = buttons.find((b) => collectText(b).includes('保存计划'));
  const runBtn = buttons.find((b) => collectText(b).includes('立即执行'));
  const deleteBtn = buttons.find((b) => collectText(b).includes('删除计划'));
  assert.ok(saveBtn && runBtn && deleteBtn);

  saveBtn.props.onClick();
  runBtn.props.onClick();
  deleteBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 15));

  assert.ok(apiCalls.some((c) => c.path === '/briefing/schedule' && c.method === 'GET'));
  assert.ok(apiCalls.some((c) => c.path === '/briefing/schedule' && c.method === 'PUT'));
  assert.ok(apiCalls.some((c) => c.path === '/briefing/schedule/run' && c.method === 'POST'));
  assert.ok(apiCalls.some((c) => c.path === '/briefing/schedule' && c.method === 'DELETE'));
});

test('Settings renders shortcut catalog card with conflict-free guarantee and schedule diagnostic row', () => {
  const mod = loadClient(fakeReact());
  const store = makeStore({ supportsScheduledBriefing: true });
  const tree = mod.Settings({ store });
  const shortcutCard = findByTestId(tree, 'fmail-settings-shortcuts');
  assert.ok(shortcutCard);
  const cardText = collectText(shortcutCard);
  assert.match(cardText, /快捷键设置 → 小原邮件/);
  assert.match(cardText, /无冲突/);
  assert.match(cardText, /保留全局 ⌘K 与 ⌘B 不被覆盖/);
  assert.match(cardText, /⌥⌘M/);
  assert.match(cardText, /⌥⌘E/);
  assert.match(cardText, /⇧⌘F/);
  const fullText = collectText(tree);
  assert.match(fullText, /自动定时晨报/);
});
