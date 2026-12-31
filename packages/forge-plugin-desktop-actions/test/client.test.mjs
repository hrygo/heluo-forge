import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

function loadClient() {
  let definition = null;
  const windowObject = {
    __ModuleLoader__: {
      load(mod) {
        definition = mod;
      },
    },
  };
  const sandbox = { window: windowObject, setTimeout, clearTimeout, console };
  vm.runInNewContext(clientSource, sandbox, { filename: 'client.js' });
  assert.ok(definition, 'client.js should register with window.__ModuleLoader__');
  assert.equal(definition.id, '@heluo/forge-plugin-desktop-actions');

  const reactStub = {
    createElement(type, props, ...children) {
      return { type, props: props ?? null, children };
    },
    useState(init) {
      return [typeof init === 'function' ? init() : init, () => {}];
    },
    useEffect() {},
  };
  const plugin = definition.factory((dep) => {
    assert.equal(dep, 'react', `unexpected client require: ${dep}`);
    return reactStub;
  });
  return { plugin, windowObject, reactStub };
}

const { plugin } = loadClient();

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) await tick();
}

async function waitFor(predicate, rounds = 50) {
  for (let i = 0; i < rounds; i += 1) {
    if (predicate()) return;
    await tick();
  }
  assert.fail('condition did not hold in time');
}

const plain = (value) => JSON.parse(JSON.stringify(value));

function createHarness({
  workspaces = [],
  environments,
  withEnvironments = true,
  sessionsById = {},
} = {}) {
  const envRecords = [];
  const normalizedWorkspaces = workspaces.map((workspace, index) => {
    if (!withEnvironments) return { ...workspace };
    const defaultEnvironmentId = workspace.defaultEnvironmentId ?? `env-${workspace.workspaceId ?? index + 1}`;
    if (environments === undefined) {
      const dirs = Array.isArray(workspace.directories)
        ? workspace.directories
        : (typeof workspace.path === 'string' ? [workspace.path] : []);
      envRecords.push({
        environmentId: defaultEnvironmentId,
        resources: dirs.map((dir) => ({ kind: 'dir', path: dir })),
      });
    }
    return {
      ...workspace,
      defaultEnvironmentId,
    };
  });
  const list = { phase: 'ready', items: normalizedWorkspaces };
  let envSnapshot = environments !== undefined ? environments : envRecords;
  const drafts = [];
  const openAttempts = [];
  const opened = [];
  const created = [];
  const focused = [];
  let openCount = 0;
  let initStatus = 'applied';

  const workspacesService = {
    async create({ path }) {
      created.push(path);
      const workspaceId = `new-${created.length}`;
      if (withEnvironments) {
        const defaultEnvironmentId = `env-${workspaceId}`;
        const workspace = { workspaceId, defaultEnvironmentId, path, sessionIds: [] };
        list.items.push(workspace);
        if (Array.isArray(envSnapshot)) {
          envSnapshot = [...envSnapshot, { environmentId: defaultEnvironmentId, resources: [{ kind: 'dir', path }] }];
        }
        return workspace;
      }
      const workspace = { workspaceId, path, sessionIds: [] };
      list.items.push(workspace);
      return workspace;
    },
    list: { getSnapshot: () => ({ phase: list.phase, items: list.items }) },
  };
  if (withEnvironments) {
    workspacesService.environments = {
      getSnapshot: () => envSnapshot,
    };
  }

  const services = {
    uiWorkspace: {
      async openWorkspace(workspaceId, beforeOpen) {
        openCount += 1;
        const sessionId = `session-${openCount}`;
        openAttempts.push({ workspaceId, sessionId });
        beforeOpen?.(sessionId);
        opened.push({ workspaceId, sessionId });
      },
    },
    sessions: {
      binding(sessionId) {
        return { sessionId, ctx: { sessionId } };
      },
      list: { getSnapshot: () => ({ byId: sessionsById }) },
    },
    conversation: {
      input: {
        requestDraftInitialization(binding, initialization) {
          drafts.push({ binding, initialization });
          return initStatus;
        },
        for(bindingCtx) {
          return {
            setDraft() {},
            focus() {
              focused.push(bindingCtx);
            },
          };
        },
      },
    },
    workspaces: workspacesService,
  };

  const store = plugin.createUiStore();
  const notifications = [];
  const notify = store.notify.bind(store);
  store.notify = (text) => {
    notifications.push(text);
    notify(text);
  };
  const controller = plugin.createDesktopActionController({
    services,
    ui: store,
    t: (key) => key,
  });
  return {
    services,
    store,
    controller,
    drafts,
    openAttempts,
    opened,
    created,
    focused,
    notifications,
    setInitStatus(status) {
      initStatus = status;
    },
    setWorkspacePhase(phase) {
      list.phase = phase;
    },
    setEnvironmentsSnapshot(nextSnapshot) {
      envSnapshot = nextSnapshot;
    },
    updateEnvironmentResources(environmentId, dirs) {
      const resources = dirs.map((dir) => (typeof dir === 'string' ? { kind: 'dir', path: dir } : dir));
      if (Array.isArray(envSnapshot)) {
        envSnapshot = envSnapshot.map((item) => (
          (item.environmentId ?? item.id) === environmentId
            ? { ...item, resources }
            : item
        ));
      }
      const targetWs = list.items.find((w) => w.defaultEnvironmentId === environmentId);
      if (targetWs && resources[0]?.path) {
        targetWs.path = resources[0].path;
      }
    },
    addWorkspace(workspace) {
      list.items.push(workspace);
    },
  };
}

function draftPrompts(harness) {
  return harness.drafts.map(({ initialization }) => initialization.prompt);
}

function flatten(node) {
  if (node === null || node === undefined || typeof node !== 'object') return [node];
  if (Array.isArray(node)) return node.flatMap(flatten);
  return [node, ...(node.children ?? []).flatMap(flatten)];
}

test('路径工具：引用格式、目录内判定、路径归一化与 Windows 盘符根', () => {
  assert.equal(plugin.formatFileMention({ path: '/a/b.txt', kind: 'file' }), '@/a/b.txt');
  assert.equal(plugin.formatFileMention({ path: '/a/dir', kind: 'directory' }), '@/a/dir/');
  assert.equal(plugin.formatFileMention({ path: '/a/c d.txt', kind: 'file' }), '@"/a/c d.txt"');
  assert.equal(plugin.formatFileMention({ path: '/a/c d', kind: 'directory' }), '@"/a/c d/');
  assert.equal(plugin.formatFileMention({ path: '/a/b"c', kind: 'file' }), undefined);
  assert.equal(plugin.formatFileMention({ path: '/a/b\tc', kind: 'file' }), undefined);

  assert.deepEqual(plain(plugin.pathInside('/work/proj', '/work/proj/src/a.ts')), { inside: true, relative: 'src/a.ts' });
  assert.deepEqual(plain(plugin.pathInside('/work/proj/', '/work/proj/src/a.ts')), { inside: true, relative: 'src/a.ts' });
  assert.deepEqual(plain(plugin.pathInside('/work/proj', '/work/proj')), { inside: true, relative: '' });
  assert.deepEqual(plain(plugin.pathInside('/work/proj', '/work/proj2/a')), { inside: false, relative: null });
  assert.deepEqual(plain(plugin.pathInside('/work/proj', '/work/proj/')), { inside: true, relative: '' });
  assert.deepEqual(plain(plugin.pathInside('/', '/a/b')), { inside: true, relative: 'a/b' });

  assert.deepEqual(plain(plugin.pathInside('C:\\Work', 'c:/work/src/a.ts')), { inside: true, relative: 'src/a.ts' });
  assert.deepEqual(plain(plugin.pathInside('C:\\', 'C:\\Work\\proj\\a.txt')), { inside: true, relative: 'Work/proj/a.txt' });
  assert.deepEqual(plain(plugin.pathInside('C:\\', 'D:\\Work\\proj\\a.txt')), { inside: false, relative: null });

  assert.equal(plugin.stripTrailingSlashes('/a/b/'), '/a/b');
  assert.equal(plugin.stripTrailingSlashes('/'), '/');
  assert.equal(plugin.stripTrailingSlashes('C:\\'), 'C:/');
  assert.equal(plugin.stripTrailingSlashes('C:\\work\\'), 'C:/work');
});

test('右键文件：工作区内写入相对引用，工作区外写入绝对引用且不弹确认框', async () => {
  const harness = createHarness({
    workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }],
  });
  assert.equal(harness.controller.handle({ action: 'file', paths: ['/work/proj/src/a.ts'] }), true);
  await waitFor(() => harness.drafts.length === 1);
  assert.equal(harness.store.getSnapshot().dialog, null);
  assert.deepEqual(harness.opened, [{ workspaceId: 'w1', sessionId: 'session-1' }]);
  assert.deepEqual(draftPrompts(harness), ['@src/a.ts']);
  assert.equal(harness.drafts[0].initialization.whenDraftExists, 'replace');
  assert.equal(harness.focused.length, 1);
  assert.deepEqual(harness.notifications, []);

  const outside = createHarness({
    workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }],
  });
  assert.equal(outside.controller.handle({ action: 'file', paths: ['/tmp/report.csv'] }), true);
  await waitFor(() => outside.drafts.length === 1);
  assert.equal(outside.store.getSnapshot().dialog, null);
  assert.deepEqual(draftPrompts(outside), ['@/tmp/report.csv']);
  assert.deepEqual(outside.opened, [{ workspaceId: 'w1', sessionId: 'session-1' }]);
});

test('右键多个文件：优先取首个位于工作区的文件所属工作区并拼接引用', async () => {
  const harness = createHarness({
    workspaces: [
      { workspaceId: 'w1', path: '/work/a', sessionIds: ['s1'] },
      { workspaceId: 'w2', path: '/work/b', sessionIds: ['s2'] },
    ],
    sessionsById: { s1: { updatedAt: 100 }, s2: { updatedAt: 200 } },
  });
  assert.equal(harness.controller.handle({
    action: 'file',
    paths: ['/tmp/outside.txt', '/work/a/src/x.ts', '/work/a/README.md'],
  }), true);
  await waitFor(() => harness.drafts.length === 1);
  assert.deepEqual(harness.opened, [{ workspaceId: 'w1', sessionId: 'session-1' }]);
  assert.deepEqual(draftPrompts(harness), ['@/tmp/outside.txt @src/x.ts @README.md']);

  const recent = createHarness({
    workspaces: [
      { workspaceId: 'w1', path: '/work/a', sessionIds: ['s1'] },
      { workspaceId: 'w2', path: '/work/b', sessionIds: ['s2'] },
    ],
    sessionsById: { s1: { updatedAt: 100 }, s2: { updatedAt: 200 } },
  });
  assert.equal(recent.controller.handle({ action: 'file', paths: ['/tmp/outside.txt'] }), true);
  await waitFor(() => recent.drafts.length === 1);
  assert.deepEqual(recent.opened, [{ workspaceId: 'w2', sessionId: 'session-1' }]);
  assert.deepEqual(draftPrompts(recent), ['@/tmp/outside.txt']);
});

test('右键文件：工作区不存在、非法路径与含空白路径分别处理，均不发送', async () => {
  const empty = createHarness({ workspaces: [] });
  assert.equal(empty.controller.handle({ action: 'file', paths: ['/tmp/a.txt'] }), true);
  await waitFor(() => empty.notifications.length === 1);
  assert.deepEqual(empty.notifications, ['error.noWorkspace']);
  assert.equal(empty.openAttempts.length, 0);

  const invalid = createHarness({ workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }] });
  assert.equal(invalid.controller.handle({ action: 'file', paths: ['relative/a.txt'] }), true);
  await waitFor(() => invalid.notifications.length === 1);
  assert.deepEqual(invalid.notifications, ['error.invalidPath']);
  assert.equal(invalid.openAttempts.length, 0);

  const quoted = createHarness({ workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }] });
  assert.equal(quoted.controller.handle({ action: 'file', paths: ['/work/proj/src/my file.txt'] }), true);
  await waitFor(() => quoted.drafts.length === 1);
  assert.deepEqual(draftPrompts(quoted), ['@"src/my file.txt"']);
});

test('右键文件夹：未注册自动创建工作区并新开对话，不预填 @ 引用', async () => {
  const harness = createHarness({
    workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }],
  });
  assert.equal(harness.controller.handle({ action: 'folder', paths: ['/work/new'] }), true);
  await waitFor(() => harness.opened.length === 1);
  assert.deepEqual(harness.created, ['/work/new']);
  assert.deepEqual(harness.opened, [{ workspaceId: 'new-1', sessionId: 'session-1' }]);
  assert.deepEqual(harness.drafts, []);
  assert.equal(harness.focused.length, 1);
  assert.equal(harness.store.getSnapshot().dialog, null);
});

test('右键文件夹：等于现有工作区直接打开不预填引用，位于工作区内部弹窗三选一', async () => {
  const exact = createHarness({
    workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }],
  });
  assert.equal(exact.controller.handle({ action: 'folder', paths: ['/work/proj'] }), true);
  await waitFor(() => exact.opened.length === 1);
  assert.equal(exact.store.getSnapshot().dialog, null);
  assert.deepEqual(exact.opened, [{ workspaceId: 'w1', sessionId: 'session-1' }]);
  assert.deepEqual(exact.drafts, []);
  assert.equal(exact.focused.length, 1);

  const nested = createHarness({
    workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }],
  });
  assert.equal(nested.controller.handle({ action: 'folder', paths: ['/work/proj/src'] }), true);
  await waitFor(() => nested.store.getSnapshot().dialog !== null);
  const shown = nested.store.getSnapshot().dialog;
  assert.equal(shown.folder, '/work/proj/src');
  assert.equal(shown.workspacePath, '/work/proj');
  assert.equal(nested.openAttempts.length, 0);
  shown.choose('reuse');
  await waitFor(() => nested.drafts.length === 1);
  assert.equal(nested.store.getSnapshot().dialog, null);
  assert.deepEqual(nested.opened, [{ workspaceId: 'w1', sessionId: 'session-1' }]);
  assert.deepEqual(draftPrompts(nested), ['@src/']);
  assert.deepEqual(nested.created, []);

  const independent = createHarness({
    workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }],
  });
  assert.equal(independent.controller.handle({ action: 'folder', paths: ['/work/proj/src'] }), true);
  await waitFor(() => independent.store.getSnapshot().dialog !== null);
  independent.store.getSnapshot().dialog.choose('independent');
  await waitFor(() => independent.opened.length === 1);
  assert.deepEqual(independent.created, ['/work/proj/src']);
  assert.deepEqual(independent.opened, [{ workspaceId: 'new-1', sessionId: 'session-1' }]);
  assert.deepEqual(independent.drafts, []);
  assert.equal(independent.focused.length, 1);

  const cancelled = createHarness({
    workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }],
  });
  assert.equal(cancelled.controller.handle({ action: 'folder', paths: ['/work/proj/src'] }), true);
  await waitFor(() => cancelled.store.getSnapshot().dialog !== null);
  cancelled.store.getSnapshot().dialog.choose('cancel');
  await settle();
  assert.equal(cancelled.store.getSnapshot().dialog, null);
  assert.equal(cancelled.openAttempts.length, 0);
  assert.deepEqual(cancelled.created, []);
  assert.deepEqual(cancelled.drafts, []);
});

test('DSH 0.4 多目录工作区：次目录文件/文件夹归属、精确次目录复用、最深根匹配与主目录切换', async () => {
  // 1. 次目录文件与次目录内子文件夹归属到同一工作区，mention 以命中的次目录为相对根
  const multiDir = createHarness({
    workspaces: [{
      workspaceId: 'w-multi',
      defaultEnvironmentId: 'env-multi',
      path: '/work/primary',
      directories: ['/work/primary', '/work/shared-lib'],
      sessionIds: [],
    }],
  });
  assert.equal(multiDir.controller.handle({
    action: 'file',
    paths: ['/work/shared-lib/pkg/index.ts', '/work/primary/app.ts'],
  }), true);
  await waitFor(() => multiDir.drafts.length === 1);
  assert.deepEqual(multiDir.opened, [{ workspaceId: 'w-multi', sessionId: 'session-1' }]);
  assert.deepEqual(draftPrompts(multiDir), ['@pkg/index.ts @app.ts']);
  assert.deepEqual(multiDir.created, []);

  // 精确命中次目录根：直接复用工作区打开会话，不创建重复工作区，也不弹窗
  assert.equal(multiDir.controller.handle({ action: 'folder', paths: ['/work/shared-lib'] }), true);
  await waitFor(() => multiDir.opened.length === 2);
  assert.equal(multiDir.store.getSnapshot().dialog, null);
  assert.equal(multiDir.opened[1].workspaceId, 'w-multi');
  assert.deepEqual(multiDir.created, []);

  // 次目录内部子文件夹：弹窗展示命中的次目录根，选择复用后生成相对于次目录的 @pkg/ui/
  assert.equal(multiDir.controller.handle({ action: 'folder', paths: ['/work/shared-lib/pkg/ui'] }), true);
  await waitFor(() => multiDir.store.getSnapshot().dialog !== null);
  assert.equal(multiDir.store.getSnapshot().dialog.workspacePath, '/work/shared-lib');
  multiDir.store.getSnapshot().dialog.choose('reuse');
  await waitFor(() => multiDir.drafts.length === 2);
  assert.equal(draftPrompts(multiDir)[1], '@pkg/ui/');

  // 2. 主目录切换（环境资源重排后）原主目录与新主目录归属与相对引用均保持准确
  multiDir.updateEnvironmentResources('env-multi', ['/work/shared-lib', '/work/primary']);
  assert.equal(multiDir.controller.handle({ action: 'file', paths: ['/work/primary/src/main.ts'] }), true);
  await waitFor(() => multiDir.drafts.length === 3);
  assert.equal(draftPrompts(multiDir)[2], '@src/main.ts');

  // 3. 多个重叠根（同工作区内嵌套目录 & 跨工作区次目录更深）一律选最深包含根
  const overlapping = createHarness({
    workspaces: [
      {
        workspaceId: 'w-parent',
        defaultEnvironmentId: 'env-parent',
        path: '/work/mono',
        directories: ['/work/mono', '/work/mono/packages/ui'],
        sessionIds: [],
      },
      {
        workspaceId: 'w-nested',
        defaultEnvironmentId: 'env-nested',
        path: '/work/other',
        directories: ['/work/other', '/work/mono/packages/ui/icons'],
        sessionIds: [],
      },
    ],
  });
  assert.equal(overlapping.controller.handle({ action: 'file', paths: ['/work/mono/packages/ui/button.tsx'] }), true);
  await waitFor(() => overlapping.drafts.length === 1);
  assert.equal(overlapping.opened[0].workspaceId, 'w-parent');
  assert.equal(draftPrompts(overlapping)[0], '@button.tsx');

  assert.equal(overlapping.controller.handle({ action: 'file', paths: ['/work/mono/packages/ui/icons/check.svg'] }), true);
  await waitFor(() => overlapping.drafts.length === 2);
  assert.equal(overlapping.opened[1].workspaceId, 'w-nested');
  assert.equal(draftPrompts(overlapping)[1], '@check.svg');
});

test('双来源就绪门禁与过渡期 path 回退：任一源未就绪均等待，环境源存在时不回退旧 path', async () => {
  const harness = createHarness({
    workspaces: [{
      workspaceId: 'w1',
      defaultEnvironmentId: 'env-w1',
      path: '/work/legacy-stale-path',
      sessionIds: [],
    }],
    environments: null,
  });
  // 环境快照为 null（尚未就绪）时拒绝接收，不误弹“未找到可用工作区”，也不回退读旧 path
  assert.equal(harness.controller.ready(), false);
  assert.equal(harness.controller.handle({ action: 'file', paths: ['/work/real-env/src/a.ts'] }), false);
  assert.equal(harness.notifications.length, 0);

  // 环境流返回空数组但列表已含 defaultEnvironmentId（基线尚未对齐）时同样继续等待
  harness.setEnvironmentsSnapshot([]);
  assert.equal(harness.controller.ready(), false);
  assert.equal(harness.controller.handle({ action: 'file', paths: ['/work/real-env/src/a.ts'] }), false);

  // 环境快照到达但列表本身处于 pending 时同样等待
  harness.setWorkspacePhase('pending');
  harness.setEnvironmentsSnapshot([
    { environmentId: 'env-w1', resources: [{ kind: 'dir', path: '/work/real-env' }] },
  ]);
  assert.equal(harness.controller.ready(), false);
  assert.equal(harness.controller.handle({ action: 'file', paths: ['/work/real-env/src/a.ts'] }), false);

  // 双源均就绪后按环境资源计算归属，完全忽略旧字段 /work/legacy-stale-path
  harness.setWorkspacePhase('ready');
  assert.equal(harness.controller.ready(), true);
  assert.equal(harness.controller.handle({ action: 'file', paths: ['/work/real-env/src/a.ts'] }), true);
  await waitFor(() => harness.drafts.length === 1);
  assert.deepEqual(draftPrompts(harness), ['@src/a.ts']);
  assert.equal(harness.controller.handle({ action: 'file', paths: ['/work/legacy-stale-path/a.ts'] }), true);
  await waitFor(() => harness.drafts.length === 2);
  assert.equal(draftPrompts(harness)[1], '@/work/legacy-stale-path/a.ts');

  // 过渡期回退：仅当宿主未提供 workspaces.environments 可观察源且 list 已就绪时，才回退使用 workspace.path
  const transitional = createHarness({
    withEnvironments: false,
    workspaces: [{ workspaceId: 'w-legacy', path: '/work/transitional', sessionIds: [] }],
  });
  transitional.setWorkspacePhase('pending');
  assert.equal(transitional.controller.ready(), false);
  transitional.setWorkspacePhase('ready');
  assert.equal(transitional.controller.ready(), true);
  assert.equal(transitional.controller.handle({ action: 'file', paths: ['/work/transitional/index.js'] }), true);
  await waitFor(() => transitional.drafts.length === 1);
  assert.deepEqual(draftPrompts(transitional), ['@index.js']);
});

test('同动作去重且并发动作排队执行', async () => {
  const harness = createHarness({
    workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }],
  });
  assert.equal(harness.controller.handle({ action: 'folder', paths: ['/work/proj/src'] }), true);
  await waitFor(() => harness.store.getSnapshot().dialog !== null);
  assert.equal(harness.controller.handle({ action: 'folder', paths: ['/work/proj/src'] }), true);
  assert.equal(harness.controller.handle({ action: 'file', paths: ['/work/proj/a.ts'] }), true);
  await settle();
  assert.equal(harness.openAttempts.length, 0);
  harness.store.getSnapshot().dialog.choose('cancel');
  await waitFor(() => harness.drafts.length === 1);
  assert.deepEqual(harness.opened, [{ workspaceId: 'w1', sessionId: 'session-1' }]);
  assert.deepEqual(draftPrompts(harness), ['@a.ts']);
});

test('非法载荷被拒绝，草稿写入受阻时提示且不当作成功打开', async () => {
  const harness = createHarness({
    workspaces: [{ workspaceId: 'w1', path: '/work/proj', sessionIds: [] }],
  });
  for (const payload of [
    null,
    'file',
    [],
    {},
    { action: 'other', paths: ['/work/proj/a.ts'] },
    { action: 'file', paths: [] },
    { action: 'file', paths: 'x' },
    { action: 'file', paths: [''] },
    { action: 'file', paths: [42] },
    { action: 'file', paths: Array.from({ length: 17 }, (_, index) => `/work/proj/${index}.txt`) },
    { action: 'folder', paths: ['/a', '/b'] },
  ]) {
    assert.equal(harness.controller.handle(payload), false, `payload should be rejected: ${JSON.stringify(payload)}`);
  }
  assert.equal(harness.openAttempts.length, 0);

  harness.setInitStatus('blocked');
  assert.equal(harness.controller.handle({ action: 'file', paths: ['/work/proj/a.ts'] }), true);
  await waitFor(() => harness.notifications.length === 1);
  assert.deepEqual(harness.notifications, ['error.openSession']);
  assert.equal(harness.drafts.length, 1);
});

test('浮层渲染：冲突弹窗含三种选择，提示可关闭', () => {
  const store = plugin.createUiStore();
  assert.equal(store.getSnapshot().dialog, null);
  assert.equal(store.getSnapshot().toast, null);
  const Overlay = plugin.createOverlayComponent({ store, t: (key) => key });
  const plainTree = flatten(Overlay());
  assert.equal(plainTree.some((node) => node?.props?.['data-testid'] === 'heluo-desktop-action-dialog'), false);

  const pending = store.ask({ folder: '/work/proj/src', workspacePath: '/work/proj' });
  const tree = flatten(Overlay());
  const dialog = tree.find((node) => node?.props?.['data-testid'] === 'heluo-desktop-action-dialog');
  assert.ok(dialog);
  assert.equal(dialog.props.role, 'dialog');
  const actions = tree
    .filter((node) => node?.type === 'button' && node.props?.['data-action'])
    .map((node) => node.props['data-action']);
  assert.deepEqual(actions, ['cancel', 'independent', 'reuse']);
  assert.ok(tree.some((node) => typeof node === 'string' && node.includes('dialog.labelSeparator')));
  const reuse = tree.find((node) => node?.props?.['data-action'] === 'reuse');
  reuse.props.onClick();
  assert.equal(store.getSnapshot().dialog, null);

  store.notify('提示内容');
  const withToast = flatten(Overlay());
  const toast = withToast.find((node) => node?.props?.['data-testid'] === 'heluo-desktop-action-toast');
  assert.ok(toast);
  assert.equal(store.getSnapshot().toast.text, '提示内容');
  store.dismissToast();
  assert.equal(store.getSnapshot().toast, null);

  const counted = plugin.createUiStore();
  const second = plugin.createOverlayComponent({ store: counted, t: (key) => key });
  flatten(second());
  return pending.then(() => {});
});

test('客户端注册：注入宿主槽位、登记文案、安装并回收页面调度器', async () => {
  const { plugin: fresh, windowObject } = loadClient();
  const effectDisposers = [];
  const registeredSlots = [];
  const registeredLocales = [];
  let injectCallback = null;
  const scopeServices = {
    uiWorkspace: {
      async openWorkspace(workspaceId, beforeOpen) {
        beforeOpen?.('s-1');
        registeredSlots.push({ opened: workspaceId });
      },
    },
    sessions: {
      binding: (sessionId) => ({ sessionId, ctx: { sessionId } }),
      list: { getSnapshot: () => ({ byId: {} }) },
    },
    workspaces: {
      create: async ({ path }) => ({ workspaceId: 'w-new', defaultEnvironmentId: 'env-new', path }),
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          items: [{ workspaceId: 'w1', defaultEnvironmentId: 'env-w1', path: '/work/proj', sessionIds: [] }],
        }),
      },
      environments: {
        getSnapshot: () => [
          { environmentId: 'env-w1', resources: [{ kind: 'dir', path: '/work/proj' }, { kind: 'dir', path: '/work/extra' }] },
        ],
      },
    },
    conversation: {
      input: {
        requestDraftInitialization: (binding, initialization) => {
          registeredSlots.push({ prompt: initialization.prompt, whenDraftExists: initialization.whenDraftExists });
          return 'applied';
        },
        for: () => ({ focus() {} }),
      },
    },
  };
  const ctx = {
    locale: {
      bind: (ns) => (key) => `${ns}:${key}`,
      register: (ns, dictionaries) => {
        registeredLocales.push({ ns, dictionaries });
        return () => {};
      },
    },
    slots: {
      inject: (name, factory) => {
        assert.equal(name, 'shell.overlay');
        return factory();
      },
      register: (descriptor, component) => {
        registeredSlots.push({ descriptor, component });
        return () => {};
      },
    },
    effect: (factory) => {
      const dispose = factory();
      effectDisposers.push(dispose);
    },
    inject: (names, callback) => {
      assert.deepEqual([...names], ['conversation', 'sessions', 'workspaces', 'uiWorkspace']);
      injectCallback = callback;
      return () => {};
    },
  };

  fresh.apply(ctx);
  assert.deepEqual([...fresh.inject], ['slots', 'locale']);
  assert.equal(typeof windowObject.__heluoDesktopAction, 'function');
  assert.equal(registeredLocales.length, 1);
  assert.equal(registeredLocales[0].ns, 'desktop-actions');
  assert.deepEqual(Object.keys(registeredLocales[0].dictionaries.zh).sort(), Object.keys(registeredLocales[0].dictionaries.en).sort());
  assert.equal(registeredLocales[0].dictionaries.zh['dialog.labelSeparator'], '：');
  assert.equal(registeredLocales[0].dictionaries.en['dialog.labelSeparator'], ': ');
  const slot = registeredSlots.find((entry) => entry.descriptor);
  assert.equal(slot.descriptor.name, 'shell.overlay');
  assert.equal(slot.descriptor.id, 'heluo-desktop-actions');
  assert.equal(typeof slot.component, 'function');

  // 宿主服务尚未注入时调度器拒绝接收，不丢失动作。
  assert.equal(windowObject.__heluoDesktopAction({ action: 'file', paths: ['/work/extra/a.ts'] }), false);
  injectCallback(scopeServices);
  assert.equal(windowObject.__heluoDesktopAction({ action: 'file', paths: ['/work/extra/a.ts'] }), true);
  await waitFor(() => registeredSlots.some((entry) => entry.prompt));
  assert.deepEqual(registeredSlots.find((entry) => entry.opened), { opened: 'w1' });
  assert.equal(registeredSlots.find((entry) => entry.prompt).prompt, '@a.ts');

  for (const dispose of effectDisposers) {
    if (typeof dispose === 'function') dispose();
  }
  assert.equal(windowObject.__heluoDesktopAction, undefined);
  assert.equal(plugin.NS, 'desktop-actions');
});

test('环境快照已就绪时，单个缺失或损坏环境的工作区不锁死其余健康工作区', async () => {
  const harness = createHarness({
    workspaces: [
      { workspaceId: 'w-healthy', defaultEnvironmentId: 'env-healthy', path: '/work/healthy', sessionIds: [] },
      { workspaceId: 'w-dangling', defaultEnvironmentId: 'env-missing', path: '/work/dangling', sessionIds: [] },
      { workspaceId: 'w-no-env', defaultEnvironmentId: '', path: '/work/no-env', sessionIds: [] },
    ],
    environments: [
      { environmentId: 'env-healthy', resources: [{ kind: 'dir', path: '/work/healthy' }] },
      { environmentId: 'env-malformed', resources: null },
    ],
  });
  assert.equal(harness.controller.ready(), true);
  assert.equal(harness.controller.handle({ action: 'file', paths: ['/work/healthy/src/app.ts'] }), true);
  await waitFor(() => harness.drafts.length === 1);
  assert.deepEqual(harness.opened, [{ workspaceId: 'w-healthy', sessionId: 'session-1' }]);
  assert.deepEqual(draftPrompts(harness), ['@src/app.ts']);
});

