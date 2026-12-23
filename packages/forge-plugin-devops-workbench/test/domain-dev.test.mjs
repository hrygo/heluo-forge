import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { buildPortalLinks } from '../src/portal-links.mjs';
import { createWorkbenchHttpApi, WORKBENCH_REQUEST_HEADER } from '../src/http.mjs';
import { createWorkbenchService } from '../src/service.mjs';

const PKG_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPO_ROOT = resolve(PKG_DIR, '..', '..');
const DEV_FIXTURES_DIR = join(REPO_ROOT, 'scripts', 'probe', 'fixtures', 'dop-workbench', 'dev');
const CLIENT_PATH = join(PKG_DIR, 'client.js');

function readDevFixture(name) {
  return JSON.parse(readFileSync(join(DEV_FIXTURES_DIR, name), 'utf8'));
}

function createMemoryPrefsStore() {
  let state = null;
  return {
    read: () => state,
    write: (next) => {
      state = next;
    },
  };
}

function createFakeIam(token = 'mock-dop-token', { signedIn = true } = {}) {
  return {
    getSession: () => ({ signedIn, subject: '000001', principal: { subject: '000001', name: '示例用户1' } }),
    getAccessToken: async () => token,
  };
}

function createPermissiveConnection() {
  return {
    admit: () => ({ peer: { principal: { kind: 'owner' } } }),
  };
}

function createMockFetchForDev({
  roleOverride = null,
  changesOverride = null,
  modesOverride = null,
} = {}) {
  const calls = [];
  const fetchImpl = async (urlStr, init = {}) => {
    const url = new URL(urlStr);
    calls.push({ url: urlStr, path: url.pathname, query: Object.fromEntries(url.searchParams.entries()), headers: init.headers });
    const makeJson = (body, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
      json: async () => body,
      text: async () => JSON.stringify(body),
    });

    if (url.pathname === '/asd/api/issue/myIssue/list') {
      if (roleOverride) {
        const res = roleOverride(url);
        if (res) return makeJson(res.body, res.status ?? 200);
      }
      if (url.searchParams.get('assignedToMe') === 'true') return makeJson(readDevFixture('story_mine_assigned.json'));
      if (url.searchParams.get('managedByMe') === 'true') return makeJson(readDevFixture('story_mine_managed.json'));
      if (url.searchParams.get('acceptanceByMe') === 'true') return makeJson(readDevFixture('story_mine_acceptance.json'));
      if (url.searchParams.get('createdByMe') === 'true') return makeJson(readDevFixture('story_mine_created.json'));
      return makeJson(readDevFixture('story_kpi_all.json'));
    }

    const chgMatch = /^\/asd\/api\/story\/([^/]+)\/systemChange\/list$/u.exec(url.pathname);
    if (chgMatch) {
      const sid = decodeURIComponent(chgMatch[1]);
      if (changesOverride) {
        const res = changesOverride(sid);
        if (res) return makeJson(res.body, res.status ?? 200);
      }
      if (sid === 'a1b482d506b44a1bad233e210e9df2c7') return makeJson(readDevFixture('change_by_story_multi.json'));
      if (sid === 'e30e39cddd8148689cddf92f1255bfe2') return makeJson(readDevFixture('change_by_story_single.json'));
      return makeJson(readDevFixture('change_by_story_empty.json'));
    }

    if (url.pathname === '/asd/api/systemChange/mode/all') {
      if (modesOverride) {
        const res = modesOverride();
        if (res) return makeJson(res.body, res.status ?? 200);
      }
      return makeJson(readDevFixture('systemChange_mode_all.json'));
    }

    const detailMatch = /^\/asd\/api\/systemChange\/one\/([^/]+)$/u.exec(url.pathname);
    if (detailMatch) {
      const base = readDevFixture('systemChange_detail.json');
      base.id = decodeURIComponent(detailMatch[1]);
      return makeJson(base);
    }

    const storyOneMatch = /^\/asd\/api\/story\/one\/([^/]+)$/u.exec(url.pathname);
    if (storyOneMatch) {
      return makeJson({
        id: decodeURIComponent(storyOneMatch[1]),
        code: 'STORY-MOCK-1003',
        summary: '所属故事标题',
        type: { id: 'main_story', name: '主办故事' },
        storyAC: '<p>1. 接口参数校验完整</p><p>2. 单测覆盖失败降级</p>',
        descAsA: '研发工程师',
        descIWant: '在工作台直接查看验收标准',
        descSoThat: '开发前快速对齐交付口径',
      });
    }

    return makeJson({ error: 'Not Found' }, 404);
  };
  return { fetchImpl, calls };
}

test('研发域外链构造：区分主办/辅办故事并按 32 位 id 构造系统变更外链（无前缀假设）', () => {
  const links = buildPortalLinks('https://dop.corp.example');
  assert.equal(
    links.devStoryUrl('a1b482d506b44a1bad233e210e9df2c7', 'main_story'),
    'https://dop.corp.example/dop/asd/storyDetail?id=a1b482d506b44a1bad233e210e9df2c7',
  );
  assert.equal(
    links.devStoryUrl('f00112233445566778899aabbccddeef', 'assistance_story'),
    'https://dop.corp.example/dop/asd/assisStoryDetail?id=f00112233445566778899aabbccddeef',
  );
  assert.equal(
    links.systemChangeUrl('239b25060a1e4e48b6b0795139018e04'),
    'https://dop.corp.example/dop/asd/systemChange?id=239b25060a1e4e48b6b0795139018e04',
  );
  assert.equal(links.devStoryUrl('', 'main_story'), '');
  assert.equal(links.systemChangeUrl(''), '');
});

test('研发域服务与同源 HTTP 路由：四角色故事列表(7/7/1/4)、故事下变更三形态与字典翻名', async () => {
  const { fetchImpl, calls } = createMockFetchForDev();
  const service = createWorkbenchService({
    config: { apiBaseUrl: 'https://dop.corp.example', authMode: 'iam', requestTimeoutMs: 5000 },
    getIam: () => createFakeIam(),
    preferencesStore: createMemoryPrefsStore(),
    fetchImpl,
  });
  const api = createWorkbenchHttpApi(service, { getConnection: () => createPermissiveConnection() });

  try {
    // 缺自定义头必须拒绝 403
    const noHdr = await api.dispatch({ method: 'GET', pathname: '/api/forge-devops-workbench/dev/stories', params: new URLSearchParams() });
    assert.equal(noHdr.status, 403);

    // 1. 拉取我经办的故事 + 四角色计数
    const resAssigned = await api.dispatch({
      method: 'GET',
      pathname: '/api/forge-devops-workbench/dev/stories',
      params: new URLSearchParams('role=assignedToMe&includeRoleCounts=1'),
      headers: { [WORKBENCH_REQUEST_HEADER]: '1' },
    });
    assert.equal(resAssigned.status, 200);
    assert.equal(resAssigned.body.ok, true);
    assert.equal(resAssigned.body.role, 'assignedToMe');
    assert.deepEqual(resAssigned.body.roleCounts, {
      assignedToMe: 7,
      managedByMe: 7,
      acceptanceByMe: 1,
      createdByMe: 4,
    });
    assert.equal(resAssigned.body.stories.items.length, 7);
    assert.equal(
      resAssigned.body.stories.items[0].portalUrl,
      'https://dop.corp.example/dop/asd/storyDetail?id=a1b482d506b44a1bad233e210e9df2c7',
    );
    assert.equal(resAssigned.body.stories.items[0].scheduleDelay, 1);

    // 校验所有 DOP 业务请求（/asd/api/**）均使用裸令牌（绝无 Bearer 前缀）
    const dopBizCalls = calls.filter((c) => c.path.startsWith('/asd/api/'));
    assert.ok(dopBizCalls.length >= 4);
    for (const c of dopBizCalls) {
      assert.equal(c.headers?.Authorization ?? c.headers?.authorization, 'mock-dop-token');
    }

    // 2. 非法角色参数应报 400
    const badRole = await api.dispatch({
      method: 'GET',
      pathname: '/api/forge-devops-workbench/dev/stories',
      params: new URLSearchParams('role=invalidRole'),
      headers: { [WORKBENCH_REQUEST_HEADER]: '1' },
    });
    assert.equal(badRole.status, 400);

    // 3. 故事下挂变更三形态：多条(4) / 单条(1) / 空态(0)
    const multiRes = await api.dispatch({
      method: 'GET',
      pathname: '/api/forge-devops-workbench/dev/stories/a1b482d506b44a1bad233e210e9df2c7/changes',
      params: new URLSearchParams(),
      headers: { [WORKBENCH_REQUEST_HEADER]: '1' },
    });
    assert.equal(multiRes.status, 200);
    assert.equal(multiRes.body.items.length, 4);
    assert.equal(multiRes.body.items[0].code, 'CHG-MOCK-1002');
    assert.equal(multiRes.body.items[0].mode, null, '列表样本无 mode 字段时应保持 null，不编造也不 N+1 拉取');
    assert.equal(
      multiRes.body.items[0].portalUrl,
      'https://dop.corp.example/dop/asd/systemChange?id=239b25060a1e4e48b6b0795139018e04',
    );

    const singleRes = await api.dispatch({
      method: 'GET',
      pathname: '/api/forge-devops-workbench/dev/stories/e30e39cddd8148689cddf92f1255bfe2/changes',
      params: new URLSearchParams(),
      headers: { [WORKBENCH_REQUEST_HEADER]: '1' },
    });
    assert.equal(singleRes.status, 200);
    assert.equal(singleRes.body.items.length, 1);
    assert.equal(singleRes.body.items[0].code, 'CHG-MOCK-1021');

    const emptyRes = await api.dispatch({
      method: 'GET',
      pathname: '/api/forge-devops-workbench/dev/stories/00000000000000000000000000000000/changes',
      params: new URLSearchParams(),
      headers: { [WORKBENCH_REQUEST_HEADER]: '1' },
    });
    assert.equal(emptyRes.status, 200);
    assert.deepEqual(emptyRes.body.items, []);
    assert.equal(emptyRes.body.totalItems, 0);

    // 确认模式字典只请求了 1 次（已命中单飞内存缓存）
    const modeCalls = calls.filter((c) => c.path === '/asd/api/systemChange/mode/all');
    assert.equal(modeCalls.length, 1);

    // 3.5 拉取变更详情与验收标准（description 归位为系统变更 AC，所属故事 storyAC 独立放对照区）
    const detailRes = await api.dispatch({
      method: 'GET',
      pathname: '/api/forge-devops-workbench/dev/changes/239b25060a1e4e48b6b0795139018e04/detail',
      params: new URLSearchParams('storyId=a1b482d506b44a1bad233e210e9df2c7'),
      headers: { [WORKBENCH_REQUEST_HEADER]: '1' },
    });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.ok, true);
    assert.equal(detailRes.body.change.code, 'CHG-MOCK-1002');
    assert.equal(detailRes.body.change.mode.name, '代码开发');
    assert.equal(detailRes.body.change.subSystems.length, 2);
    assert.equal(detailRes.body.acceptance.hasCriteria, true);
    assert.equal(detailRes.body.acceptance.sections[0].key, 'change_ac');
    assert.equal(detailRes.body.acceptance.sections[0].text, '示例需求背景与描述文本。');
    assert.ok(detailRes.body.storyContext.storyAc.includes('接口参数校验完整'));

    // 4. 未登录态必须 Fail-Closed 拒绝 401
    const signedOutService = createWorkbenchService({
      config: { apiBaseUrl: 'https://dop.corp.example', authMode: 'iam', requestTimeoutMs: 5000 },
      getIam: () => createFakeIam('mock-dop-token', { signedIn: false }),
      preferencesStore: createMemoryPrefsStore(),
      fetchImpl,
    });
    const signedOutApi = createWorkbenchHttpApi(signedOutService, { getConnection: () => createPermissiveConnection() });
    try {
      const unauthRes = await signedOutApi.dispatch({
        method: 'GET',
        pathname: '/api/forge-devops-workbench/dev/stories',
        params: new URLSearchParams('role=assignedToMe'),
        headers: { [WORKBENCH_REQUEST_HEADER]: '1' },
      });
      assert.equal(unauthRes.status, 401);
      assert.equal(unauthRes.body.error.code, 'UNAUTHORIZED');
    } finally {
      signedOutService.dispose();
    }
  } finally {
    service.dispose();
  }
});

test('研发域服务容错：辅办故事外链、mode 字符串字典翻名、非数组契约漂移与局部计数失败降级', async () => {
  const { fetchImpl } = createMockFetchForDev({
    roleOverride: (url) => {
      if (url.searchParams.get('createdByMe') === 'true') {
        return { status: 503, body: { error: 'Service Unavailable' } };
      }
      if (url.searchParams.get('managedByMe') === 'true') {
        return {
          status: 200,
          body: {
            pageNum: 1,
            pageSize: 50,
            totalItems: 1,
            totalPages: 1,
            items: [
              {
                id: 'assist-story-uuid-01',
                code: 'STORY-MOCK-ASSIST-01',
                summary: '辅办示例故事',
                type: { id: 'assistance_story', name: '辅办故事' },
                state: { id: 's1', name: '开发中' },
                progressState: { id: 'p1', name: '规划延期' },
                scheduleDelay: 1,
                releaseDelay: 0,
              },
            ],
          },
        };
      }
      return null;
    },
    changesOverride: (sid) => {
      if (sid === 'drift-story') return { status: 200, body: { unexpected: true } };
      if (sid === 'mode-story') {
        return {
          status: 200,
          body: [
            {
              id: 'chg-mode-01',
              code: 'OCD-MOCK-2001',
              summary: '带模式编码的系统变更',
              parentId: 'mode-story',
              mode: 'code_development',
              state: { id: 'dev', name: '开发中' },
              assignee: { loginCode: '000001', name: '示例用户1' },
              planOnlineDate: '2026-12-30 00:00:00',
            },
          ],
        };
      }
      return null;
    },
  });

  const service = createWorkbenchService({
    config: { apiBaseUrl: 'https://dop.corp.example', authMode: 'iam', requestTimeoutMs: 5000 },
    getIam: () => createFakeIam(),
    preferencesStore: createMemoryPrefsStore(),
    fetchImpl,
  });

  try {
    const out = await service.getDevStories({ role: 'managedByMe', includeRoleCounts: true });
    assert.equal(out.stories.items.length, 1);
    assert.equal(
      out.stories.items[0].portalUrl,
      'https://dop.corp.example/dop/asd/assisStoryDetail?id=assist-story-uuid-01',
    );
    assert.equal(out.roleCounts.createdByMe, null);
    assert.equal(out.partialErrors.length, 1);
    assert.equal(out.partialErrors[0].routeKey, 'dev.stories.createdByMe');

    const chgOut = await service.getDevStoryChanges({ storyId: 'mode-story' });
    assert.equal(chgOut.items.length, 1);
    assert.deepEqual(chgOut.items[0].mode, { id: 'code_development', name: '代码开发' });
    assert.equal(chgOut.items[0].code, 'OCD-MOCK-2001');

    await assert.rejects(
      () => service.getDevStoryChanges({ storyId: 'drift-story' }),
      (err) => err?.code === 'UPSTREAM_SCHEMA_DRIFT',
    );
  } finally {
    service.dispose();
  }
});

function createSimpleTreeHarness() {
  const instances = new Map();
  let currentPath = '';
  let hookIdx = 0;

  function getStateList(pathKey) {
    if (!instances.has(pathKey)) {
      instances.set(pathKey, { hooks: [], pendingEffects: [], cleanups: [] });
    }
    return instances.get(pathKey);
  }

  const hooksRuntime = {
    useState(init) {
      const inst = getStateList(currentPath);
      const idx = hookIdx++;
      if (!(idx in inst.hooks)) {
        inst.hooks[idx] = typeof init === 'function' ? init() : init;
      }
      const setState = (updater) => {
        inst.hooks[idx] = typeof updater === 'function' ? updater(inst.hooks[idx]) : updater;
      };
      return [inst.hooks[idx], setState];
    },
    useRef(init) {
      const inst = getStateList(currentPath);
      const idx = hookIdx++;
      if (!(idx in inst.hooks)) {
        inst.hooks[idx] = { current: init };
      }
      return inst.hooks[idx];
    },
    useEffect(fn, deps) {
      const inst = getStateList(currentPath);
      const idx = hookIdx++;
      const prev = inst.hooks[idx];
      const changed = !prev || !Array.isArray(deps) || deps.length !== prev.deps?.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      inst.hooks[idx] = { deps };
      if (changed) {
        inst.pendingEffects.push({ idx, fn });
      }
    },
    useCallback(fn, deps) {
      const inst = getStateList(currentPath);
      const idx = hookIdx++;
      const prev = inst.hooks[idx];
      const changed = !prev || !Array.isArray(deps) || deps.length !== prev.deps?.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        inst.hooks[idx] = { fn, deps };
      }
      return inst.hooks[idx].fn;
    },
    useMemo(fn) {
      return fn();
    },
  };

  function expand(node, pathKey = 'root') {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((child, i) => expand(child, `${pathKey}.${i}`));
    if (typeof node.type === 'function') {
      const key = node.props?.key ?? node.type.name ?? 'fn';
      const compPath = `${pathKey}/${key}`;
      const prevPath = currentPath;
      const prevIdx = hookIdx;
      currentPath = compPath;
      hookIdx = 0;
      const rendered = node.type(node.props ?? {});
      currentPath = prevPath;
      hookIdx = prevIdx;
      return expand(rendered, compPath);
    }
    if (node.children) {
      return { ...node, children: node.children.map((child, i) => expand(child, `${pathKey}.${i}`)) };
    }
    return node;
  }

  function flushEffects() {
    for (const inst of instances.values()) {
      const toRun = inst.pendingEffects.splice(0);
      for (const eff of toRun) {
        if (typeof inst.cleanups[eff.idx] === 'function') inst.cleanups[eff.idx]();
        const cleanup = eff.fn();
        inst.cleanups[eff.idx] = typeof cleanup === 'function' ? cleanup : null;
      }
    }
  }

  function renderTree(rootElement) {
    const tree = expand(rootElement, 'root');
    flushEffects();
    return tree;
  }

  function unmountAll() {
    for (const inst of instances.values()) {
      for (const cleanup of inst.cleanups) {
        if (typeof cleanup === 'function') cleanup();
      }
    }
    instances.clear();
  }

  return { hooksRuntime, renderTree, unmountAll };
}

function findNodeByTestId(node, targetId) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findNodeByTestId(item, targetId);
      if (hit) return hit;
    }
    return null;
  }
  if (node.props?.['data-testid'] === targetId) return node;
  return node.children ? findNodeByTestId(node.children, targetId) : null;
}

function loadClientInSandbox({ hooksRuntime, fetchImpl }) {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  let loaded = null;
  const reactStub = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? null, children }),
    ...hooksRuntime,
  };
  const openedUrls = [];
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(mod) {
          loaded = mod;
        },
      },
      open(url, target, features) {
        openedUrls.push({ url, target, features });
      },
    },
    location: { origin: 'http://127.0.0.1:48388' },
    fetch: fetchImpl,
    globalThis: undefined,
    URL,
    URLSearchParams,
    Blob,
    AbortController,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  return { plugin: loaded.factory(() => reactStub), openedUrls };
}

test('研发页签客户端：父子卡片渲染、本地筛选、复用 /api/forge-devops/prompt 插入草稿及缺插件显式报错', async () => {
  const harness = createSimpleTreeHarness();
  let promptEndpointMode = 'ok';
  const promptDraftCalls = [];

  const fetchImpl = async (url) => {
    if (url.includes('/api/forge-devops-workbench/bootstrap')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          ready: true,
          profile: { loginCode: '000001', name: '示例用户1', teams: [] },
          preferences: {
            rolePreset: 'dev_owner',
            visibleBoards: [],
            boardOrder: ['requirement', 'implementation', 'project'],
            visibleDomains: ['requirement', 'dev', 'delivery', 'insight'],
            domainOrder: ['requirement', 'project', 'dev', 'test', 'delivery', 'insight'],
          },
        }),
      };
    }
    if (url.includes('/api/forge-devops-workbench/summary')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, todos: { totalCount: 0, categories: {} }, boards: {} }) };
    }
    if (url.includes('/api/forge-devops-workbench/requirements')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, requirements: { items: [] }, stories: { items: [] } }) };
    }
    if (url.includes('/api/forge-devops-workbench/dev/stories/story-1/changes')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          storyId: 'story-1',
          items: [
            {
              id: 'chg-uuid-1',
              code: 'CHG-MOCK-1002',
              summary: '示例系统变更一',
              parentId: 'story-1',
              mode: null,
              state: { id: 'dev', name: '开发中' },
              assignee: { loginCode: '000007', name: '示例用户7' },
              planOnlineDate: '2026-12-29 00:00:00',
              portalUrl: 'https://dop.corp.example/dop/asd/systemChange?id=chg-uuid-1',
            },
          ],
          totalItems: 1,
        }),
      };
    }
    if (url.includes('/api/forge-devops-workbench/dev/stories/story-empty/changes')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, storyId: 'story-empty', items: [], totalItems: 0 }) };
    }
    if (url.includes('/api/forge-devops-workbench/dev/changes/chg-uuid-1/detail')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          change: {
            id: 'chg-uuid-1',
            code: 'CHG-MOCK-1002',
            summary: '示例系统变更一',
            mode: { id: 'code_development', name: '代码开发' },
            state: { id: 'dev', name: '开发中' },
            assignee: { loginCode: '000007', name: '示例用户7' },
            manager: { loginCode: '000002', name: '示例用户2' },
            subSystems: [{ id: 'sub-1', name: '示例子系统1', description: '核心模块' }],
            portalUrl: 'https://dop.corp.example/dop/asd/systemChange?id=chg-uuid-1',
          },
          acceptance: {
            hasCriteria: true,
            sections: [
              { key: 'change_ac', label: '系统变更 AC', text: '1. 系统变更核心验收标准条目' },
            ],
          },
          storyContext: {
            id: 'story-1',
            code: 'STORY-MOCK-1003',
            summary: '研发父卡片示例故事',
            storyAc: '1. 满足接口校验\n2. 通过自动化回归',
            portalUrl: 'https://dop.corp.example/dop/asd/storyDetail?id=story-1',
          },
        }),
      };
    }
    if (url.includes('/api/forge-devops-workbench/dev/stories')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          role: 'assignedToMe',
          roleCounts: { assignedToMe: 2, managedByMe: 7, acceptanceByMe: 1, createdByMe: 4 },
          stories: {
            totalItems: 2,
            items: [
              {
                id: 'story-1',
                code: 'STORY-MOCK-1003',
                summary: '研发父卡片示例故事',
                type: { id: 'main_story', name: '主办故事' },
                state: { id: 'dev', name: '开发中' },
                progressState: { id: 'normal', name: '正常' },
                scheduleDelay: 1,
                releaseDelay: 0,
                portalUrl: 'https://dop.corp.example/dop/asd/storyDetail?id=story-1',
              },
              {
                id: 'story-empty',
                code: 'STORY-MOCK-1004',
                summary: '无变更的故事',
                type: { id: 'assistance_story', name: '辅办故事' },
                state: { id: 'created', name: '新建' },
                progressState: { id: 'normal', name: '正常' },
                scheduleDelay: 0,
                releaseDelay: 0,
                portalUrl: 'https://dop.corp.example/dop/asd/assisStoryDetail?id=story-empty',
              },
            ],
          },
          partialErrors: [],
        }),
      };
    }
    if (url === '/api/forge-devops/prompt') {
      if (promptEndpointMode === 'missing') {
        return { ok: false, status: 404, json: async () => ({ ok: false, code: 'NOT_FOUND' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          template: '变更 {code}：仅复用既有变更提示词模板。',
          placeholder: '{code}',
          source: 'config',
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({ ok: false }) };
  };

  const { plugin, openedUrls } = loadClientInSandbox({ hooksRuntime: harness.hooksRuntime, fetchImpl });

  const fakeCtx = {
    locale: { bind: () => (k) => k },
    sessionInput: {
      setDraft(text) {
        promptDraftCalls.push(text);
      },
      focus() {},
    },
  };

  const renderRoot = () => harness.renderTree({ type: plugin.WorkbenchRoot, props: { ctx: fakeCtx } });
  renderRoot();
  await new Promise((r) => setTimeout(r, 20));
  let tree = renderRoot();

  // 切换到「研发」页签
  const devTab = findNodeByTestId(tree, 'wb-domain-tab-dev');
  assert.ok(devTab);
  devTab.props.onClick();
  tree = renderRoot();
  await new Promise((r) => setTimeout(r, 25));
  tree = renderRoot();

  assert.ok(findNodeByTestId(tree, 'wb-dev-domain'), '应渲染研发域容器');
  assert.ok(findNodeByTestId(tree, 'wb-dev-story-STORY-MOCK-1003'), '应渲染父故事卡');
  assert.ok(findNodeByTestId(tree, 'wb-dev-change-CHG-MOCK-1002'), '应渲染缩进子变更卡');
  assert.ok(findNodeByTestId(tree, 'wb-dev-changes-empty'), '无变更故事应渲染合法空态');

  // 点击故事链接与变更链接安全跳原台
  const storyLink = findNodeByTestId(tree, 'wb-dev-story-link');
  storyLink.props.onClick({ preventDefault() {} });
  const changeLink = findNodeByTestId(tree, 'wb-dev-change-link');
  changeLink.props.onClick({ preventDefault() {} });
  assert.equal(openedUrls.length, 2);
  assert.equal(openedUrls[0].url, 'https://dop.corp.example/dop/asd/storyDetail?id=story-1');
  assert.equal(openedUrls[1].url, 'https://dop.corp.example/dop/asd/systemChange?id=chg-uuid-1');

  // 验证变更卡片分层：人员放在 meta 行，操作区从左到右为「开始开发」「验收标准」
  const chgMeta = findNodeByTestId(tree, 'wb-dev-change-meta');
  assert.ok(chgMeta && JSON.stringify(chgMeta).includes('经办: 示例用户7'));
  const chgActions = findNodeByTestId(tree, 'wb-dev-change-actions');
  assert.ok(chgActions);
  assert.equal(chgActions.children[0].props['data-testid'], 'wb-dev-start-btn');
  assert.equal(chgActions.children[1].props['data-testid'], 'wb-dev-ac-btn');

  // 点击「验收标准」弹出精简弹窗：主区展示系统变更 AC、无变更描述补充区、无底栏去DOP/关闭按钮、支持展开所属故事 AC
  const acBtn = findNodeByTestId(tree, 'wb-dev-ac-btn');
  acBtn.props.onClick();
  tree = renderRoot();
  await new Promise((r) => setTimeout(r, 20));
  tree = renderRoot();
  const acModal = findNodeByTestId(tree, 'wb-dev-ac-modal');
  assert.ok(acModal, '点击「验收标准」应弹出 wb-dev-ac-modal');
  const acSec = findNodeByTestId(tree, 'wb-dev-ac-sec-change_ac');
  assert.ok(acSec && JSON.stringify(acSec).includes('系统变更核心验收标准条目'));
  assert.equal(findNodeByTestId(tree, 'wb-dev-ac-desc'), null, '不应渲染多余的变更描述补充区');
  assert.equal(findNodeByTestId(tree, 'wb-dev-ac-portal-btn'), null, '底栏不应保留前往 DOP 按钮');
  assert.equal(findNodeByTestId(tree, 'wb-dev-ac-close-btn'), null, '底栏不应保留关闭按钮');

  const storyAcToggle = findNodeByTestId(tree, 'wb-dev-ac-story-toggle');
  assert.ok(storyAcToggle, '有 storyAC 时应提供折叠对照开关');
  assert.equal(findNodeByTestId(tree, 'wb-dev-ac-story-box'), null, '所属故事 AC 默认折叠');
  storyAcToggle.props.onClick();
  tree = renderRoot();
  assert.ok(JSON.stringify(findNodeByTestId(tree, 'wb-dev-ac-story-box')).includes('满足接口校验'));

  findNodeByTestId(tree, 'wb-dev-ac-close-x').props.onClick();
  tree = renderRoot();
  assert.equal(findNodeByTestId(tree, 'wb-dev-ac-modal'), null, '点击右上角 × 后验收标准弹窗应卸载');

  // 点击「开始开发」：精确复用 /api/forge-devops/prompt 模板，不含额外拼接内容，绝不自动发送
  const startBtn = findNodeByTestId(tree, 'wb-dev-start-btn');
  await startBtn.props.onClick();
  assert.deepEqual(promptDraftCalls, ['变更 CHG-MOCK-1002：仅复用既有变更提示词模板。']);

  // 模拟未安装 forge-plugin-devops（404）时给出显式错误提示
  promptEndpointMode = 'missing';
  await startBtn.props.onClick();
  tree = renderRoot();
  assert.ok(JSON.stringify(tree).includes('@heluo/forge-plugin-devops'), '缺少 DevOps 插件时必须给出明确提示');

  // 本地轻量筛选：按经办人或编号筛选
  const searchInput = findNodeByTestId(tree, 'wb-dev-search-input');
  searchInput.props.onChange({ target: { value: 'CHG-MOCK-1002' } });
  tree = renderRoot();
  assert.ok(findNodeByTestId(tree, 'wb-dev-story-STORY-MOCK-1003'));
  assert.equal(findNodeByTestId(tree, 'wb-dev-story-STORY-MOCK-1004'), null);

  harness.unmountAll();
});

test('工作台统一 Loading 反馈：首次加载不误显空态、已有数据时切角色仍显示 LoadingBar + 顶栏进度条 + 旧列表柔暗，完成后收起', async () => {
  const harness = createSimpleTreeHarness();
  let resolveSecondStories = null;
  let storiesCallCount = 0;

  const makeStoriesPayload = (role, code) => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      role,
      roleCounts: { assignedToMe: 1, managedByMe: 1, acceptanceByMe: 0, createdByMe: 0 },
      stories: {
        totalItems: 1,
        items: [
          {
            id: `story-${code}`,
            code,
            summary: `故事 ${code}`,
            type: { id: 'main_story', name: '主办故事' },
            state: { id: 'dev', name: '开发中' },
            progressState: { id: 'normal', name: '正常' },
            scheduleDelay: 0,
            releaseDelay: 0,
            portalUrl: `https://dop.corp.example/dop/asd/storyDetail?id=story-${code}`,
          },
        ],
      },
      partialErrors: [],
    }),
  });

  const fetchImpl = async (url) => {
    if (url.includes('/api/forge-devops-workbench/bootstrap')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          ready: true,
          profile: { loginCode: '000001', name: '示例用户1', teams: [] },
          preferences: {
            rolePreset: 'dev_owner',
            visibleBoards: ['requirement'],
            boardOrder: ['requirement', 'implementation', 'project'],
            visibleDomains: ['requirement', 'dev', 'delivery', 'insight'],
            domainOrder: ['requirement', 'project', 'dev', 'test', 'delivery', 'insight'],
          },
        }),
      };
    }
    if (url.includes('/api/forge-devops-workbench/summary')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, todos: { totalCount: 0, categories: {} }, boards: {} }) };
    }
    if (url.includes('/api/forge-devops-workbench/requirements')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, requirements: { items: [] }, stories: { items: [] } }) };
    }
    if (url.includes('/changes')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, items: [], totalItems: 0 }) };
    }
    if (url.includes('/api/forge-devops-workbench/dev/stories')) {
      storiesCallCount += 1;
      if (storiesCallCount === 1) {
        return makeStoriesPayload('assignedToMe', 'STORY-MOCK-A');
      }
      return new Promise((resolve) => {
        resolveSecondStories = () => resolve(makeStoriesPayload('managedByMe', 'STORY-MOCK-B'));
      });
    }
    return { ok: false, status: 404, json: async () => ({ ok: false }) };
  };

  const { plugin } = loadClientInSandbox({ hooksRuntime: harness.hooksRuntime, fetchImpl });
  const fakeCtx = { locale: { bind: () => (k) => k } };
  const renderRoot = () => harness.renderTree({ type: plugin.WorkbenchRoot, props: { ctx: fakeCtx } });

  renderRoot();
  await new Promise((r) => setTimeout(r, 20));
  let tree = renderRoot();

  // 切入研发页签并等待首次加载完成
  findNodeByTestId(tree, 'wb-domain-tab-dev').props.onClick();
  tree = renderRoot();
  await new Promise((r) => setTimeout(r, 25));
  tree = renderRoot();
  tree = renderRoot();
  assert.ok(findNodeByTestId(tree, 'wb-dev-story-STORY-MOCK-A'));
  assert.equal(findNodeByTestId(tree, 'wb-dev-loading'), null, '加载完毕后局部 LoadingBar 应收起');
  assert.equal(findNodeByTestId(tree, 'wb-top-loading-bar'), null, '加载完毕后顶栏进度条应收起');

  // 已有旧数据时切换角色（请求挂起），应立即可见 LoadingBar、顶栏进度条与旧列表柔暗态
  findNodeByTestId(tree, 'wb-dev-role-managedByMe').props.onClick();
  tree = renderRoot();
  tree = renderRoot();
  tree = renderRoot();
  const loadingBar = findNodeByTestId(tree, 'wb-dev-loading');
  assert.ok(loadingBar, '已有旧数据时切换角色必须展示 wb-dev-loading');
  assert.equal(loadingBar.props.role, 'status');
  assert.ok(findNodeByTestId(tree, 'wb-top-loading-bar'), '子域加载中必须联动顶栏 wb-top-loading-bar');
  const storyList = findNodeByTestId(tree, 'wb-dev-story-list');
  assert.ok(storyList && String(storyList.props.className).includes('heluo-wb-dimmed'), '旧列表应保底展示并柔暗');

  // 响应返回后 Loading 指示器全部收起，数据更新为新角色
  assert.equal(typeof resolveSecondStories, 'function');
  resolveSecondStories();
  await new Promise((r) => setTimeout(r, 25));
  tree = renderRoot();
  tree = renderRoot();
  tree = renderRoot();
  assert.equal(findNodeByTestId(tree, 'wb-dev-loading'), null, '新数据到达后 LoadingBar 应收起');
  assert.equal(findNodeByTestId(tree, 'wb-top-loading-bar'), null, '新数据到达后顶栏进度条应收起');
  assert.ok(findNodeByTestId(tree, 'wb-dev-story-STORY-MOCK-B'));

  harness.unmountAll();
});
