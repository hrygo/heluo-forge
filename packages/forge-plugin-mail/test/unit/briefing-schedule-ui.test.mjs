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
      { id: 'forge-mail.open', label: '打开小原邮件', keys: '⌥⌘M', scope: '切换至邮件主工作台' },
      { id: 'forge-mail.quickOverlay', label: '邮件速览浮窗', keys: '⌥⌘E', scope: '展开或收起对话内快捷速览' },
      { id: 'forge-mail.globalSearch', label: '全局邮件检索', keys: '⇧⌘F（Web ⌥⇧⌘F）', scope: '跨邮件、待办与已确认知识搜索' },
    ],
    apiFetch: apiHandler ?? (async () => ({ ok: false, status: 404, code: 'NOT_FOUND' })),
  };
}

test('BriefingScheduleCard degrades honestly without fake save button when host lacks schedule', () => {
  const mod = loadClient(fakeReact());
  const store = makeStore({ supportsScheduledBriefing: false });
  const tree = mod.BriefingScheduleCard({ store, compact: true });
  assert.ok(findByTestId(tree, 'fmail-briefing-schedule-guide'));
  assert.match(collectText(tree), /当前环境未开启自动定时时/);
  assert.equal(findButtons(tree).length, 0);
});

test('BriefingScheduleCard renders summary, jump-to-schedules action, and editor CRUD endpoints', async () => {
  const apiCalls = [];
  const peerPanels = [];
  const sampleTask = {
    id: 'sched-1',
    active: true,
    status: 'active',
    executionActive: true,
    kind: 'weekly',
    time: '08:50',
    timeZone: 'Asia/Shanghai',
    weekdays: [1, 2, 3, 4, 5],
    targetSessionId: 'sess-briefing',
    updatedAt: '2026-12-31T00:00:00.000Z',
    lastDelivery: {
      scheduledAt: '2026-12-31T00:50:00.000Z',
      deliveredAt: '2026-12-31T00:50:00.000Z',
      messageId: 'msg-sched-1',
      targetSessionId: 'sess-briefing',
    },
    lastDeliveredAt: '2026-12-31T00:50:00.000Z',
  };
  const stateList = [];
  const store = {
    ...makeStore({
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
    }),
    openPeerPanel: (panelId) => {
      peerPanels.push(panelId);
      return true;
    },
  };

  // Slots: 0 snap, 1 task, 2 loading, 3 editing, 4 busy, 5 kind, 6 time, 7 weekdays, 8 active
  stateList[0] = store.getSnapshot();
  stateList[1] = sampleTask;
  stateList[2] = false;
  stateList[3] = true;
  stateList[4] = false;
  stateList[5] = 'weekly';
  stateList[6] = '08:50';
  stateList[7] = [1, 2, 3, 4, 5];
  stateList[8] = true;

  const mod = loadClient(fakeReact(stateList));
  const tree = mod.BriefingScheduleCard({ store });
  assert.ok(findByTestId(tree, 'fmail-briefing-schedule-card'));
  assert.ok(findByTestId(tree, 'fmail-briefing-schedule-summary'));
  const text = collectText(tree);
  assert.match(text, /晨报定时设置（联动系统定时任务）/);
  assert.match(text, /每个工作日 08:50/);
  assert.match(text, /每日晨报固定对话/);
  assert.match(text, /最近投递/);
  assert.match(text, /已投递至会话/);
  assert.match(text, /只读汇总 · 零自动发信/);

  const buttons = findButtons(tree);
  const saveBtn = buttons.find((b) => collectText(b).includes('保存计划'));
  const runBtn = buttons.find((b) => collectText(b).includes('立即执行'));
  const deleteBtn = buttons.find((b) => collectText(b).includes('删除计划'));
  const jumpBtn = findByTestId(tree, 'fmail-open-schedules-btn');
  assert.ok(saveBtn && runBtn && deleteBtn && jumpBtn);

  jumpBtn.props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(peerPanels)), ['schedules']);

  saveBtn.props.onClick();
  runBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 15));

  // Re-open editor state with a fresh hook cursor to verify 2-step inline delete confirmation.
  stateList[3] = true;
  const deleteReadyTree = loadClient(fakeReact(stateList)).BriefingScheduleCard({ store });
  const deleteBtn2 = findButtons(deleteReadyTree).find((b) => collectText(b).includes('删除计划'));
  assert.ok(deleteBtn2, '删除计划 button must render when editor is open');
  deleteBtn2.props.onClick();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(apiCalls.some((c) => c.path === '/briefing/schedule' && c.method === 'DELETE'), false);

  const armedTree = loadClient(fakeReact(stateList)).BriefingScheduleCard({ store });
  const confirmDelBtn = findButtons(armedTree).find((b) => collectText(b).includes('确认删除'));
  assert.ok(confirmDelBtn, 'second-step 确认删除 button must appear after arming delete');
  confirmDelBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 15));

  assert.ok(apiCalls.some((c) => c.path === '/briefing/schedule' && c.method === 'GET'));
  assert.ok(apiCalls.some((c) => c.path === '/briefing/schedule' && c.method === 'PUT'));
  assert.ok(apiCalls.some((c) => c.path === '/briefing/schedule/run' && c.method === 'POST'));
  assert.ok(apiCalls.some((c) => c.path === '/briefing/schedule' && c.method === 'DELETE'));
});

test('Settings renders layered shortcut catalog (3 editable + 2 read-only panel keys) and schedule diagnostic row', () => {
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
  const panelSection = findByTestId(shortcutCard, 'fmail-settings-panel-shortcuts');
  assert.ok(panelSection);
  assert.match(cardText, /邮件面板内快捷键（只读，不参与全局改键）/);
  assert.match(collectText(panelSection), /写新邮件（仅在邮件工作台内生效）/);
  assert.match(collectText(panelSection), /已读 \/ 未读切换（仅在邮件工作台内生效）/);
  const fullText = collectText(tree);
  assert.match(fullText, /自动定时晨报/);
});
