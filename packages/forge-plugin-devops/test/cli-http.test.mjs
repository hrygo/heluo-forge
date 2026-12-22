/**
 * T3 HTTP 契约（AC-4 / AC-8 / AC-9 / AC-10）：同源 `/api/forge-devops/cli` 的状态码矩阵。
 *
 * 页面塌了的第一个排查面就是这里：状态码 → 页面动作（400 改请求、409 刷新、422 标字段、
 * 503 降级只读）是写死在 client.js 里的，所以服务端这几点必须有用例钉住，而不是靠手点页面。
 *
 * 全部离线：`access` 是假实现，`toNodeRoute` 用假 req/res。宿主 `webServer` 的真实注册、
 * 企业 profile 的 `/api/*` 鉴权都属 NOT RUN，不在此文件断言。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { CLI_PAGE_HINT, CLI_REASONS } from '../src/cli-config.mjs';
import { createCliAccess } from '../src/cli-access.mjs';
import {
  CLI_API_PREFIX,
  CLI_REQUEST_HEADER,
  CLI_ROUTE_PATH,
  CLI_SELFCHECK_PATH,
  createCliApi,
  toNodeRoute,
} from '../src/http.mjs';

const AT = Date.parse('2026-10-29T07:00:00.000Z');
const SECRET = 'C:\\Users\\someone\\profile\\dsh.patch.yml'; // security-scan: allow（夹具：合成路径，非真实主机）
const ENDPOINT = '/api/forge-devops/cli';

const SNAPSHOT = Object.freeze({
  revision: 'rev-example-0001',
  writable: Object.freeze({ ok: true, documentPath: true }),
  ready: true,
  reason: null,
  guidance: '命令行工具已就绪（dop 来自自动发现）',
  entries: Object.freeze({}),
  host: Object.freeze({ platform: 'win32', arch: 'x64', node: process.version }),
});

/** 假 access：记录页面到底带没带 refresh、提交了什么（其余方法只会被现读，不会被调用）。 */
function makeAccess({ snapshotResult = SNAPSHOT, saveResult = null, throwsOn = null } = {}) {
  const calls = { snapshot: [], save: [] };
  return {
    calls,
    revision: () => SNAPSHOT.revision,
    describe: () => ({}),
    snapshot(options) {
      calls.snapshot.push(options ?? null);
      if (throwsOn === 'snapshot') throw new Error(`EACCES: open '${SECRET}'`);
      return typeof snapshotResult === 'function' ? snapshotResult(options) : snapshotResult;
    },
    async save(input) {
      calls.save.push(input);
      if (throwsOn === 'save') throw new Error(`EROFS: open '${SECRET}'`);
      return typeof saveResult === 'function' ? saveResult(input) : saveResult;
    },
  };
}

const buildApi = (accessOptions = {}) => createCliApi({ access: makeAccess(accessOptions), now: () => AT });

// `createCliApi` 冻结返回对象，用例通过注册表拿到那只假 access（看清"带没带 refresh、提交了什么"）。
const accessRegistry = new WeakMap();
const apiAccess = (api) => accessRegistry.get(api);
function trackedApi(options = {}) {
  const access = makeAccess(options);
  const api = createCliApi({ access, now: () => AT });
  accessRegistry.set(api, access);
  return api;
}

const post = (api, { headers = {}, body = '{}' } = {}) =>
  api.handlePost({
    headers: { [CLI_REQUEST_HEADER]: '1', 'content-type': 'application/json', ...headers },
    rawBody: typeof body === 'string' ? body : JSON.stringify(body),
  });

test('端点常量与页面约定一致，路径都由 CLI_API_PREFIX 派生（客户端不再各写一份）', () => {
  assert.equal(CLI_API_PREFIX, '/api/forge-devops');
  assert.equal(CLI_ROUTE_PATH, ENDPOINT);
  assert.equal(CLI_ROUTE_PATH.startsWith(CLI_API_PREFIX), true);
  assert.equal(CLI_REQUEST_HEADER, 'x-forge-devops-request');
});

test('GET 快照：200 + 快照原样返回 + no-store，且不带任何 access-control-*', () => {
  const api = buildApi();
  const response = api.handleGet();

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, SNAPSHOT, '页面直接吃快照结构（含 revision 与 entries）');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(response.headers['content-type'], /application\/json/u);
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(
    Object.keys(response.headers).some((key) => key.toLowerCase().startsWith('access-control-')),
    false,
    '同源端点不开 CORS：放开等于把路径外泄给任意站点（AC-10）',
  );
  assert.equal(response.headers['x-forge-devops-at'], new Date(AT).toISOString());
});

test('GET ?refresh=1：四种 query 形态都收敛到同一次重扫，其余取值都不扫（AC-4）', () => {
  const api = trackedApi();

  for (const query of [new URLSearchParams('refresh=1'), 'refresh=1', { refresh: '1' }, { refresh: true }]) {
    api.handleGet({ query });
  }
  assert.deepEqual(
    apiAccess(api).calls.snapshot,
    [{ refresh: true }, { refresh: true }, { refresh: true }, { refresh: true }],
    'refresh=1 是页面唯一的重扫动作',
  );

  for (const query of [undefined, {}, new URLSearchParams(''), new URLSearchParams('refresh=0')]) {
    api.handleGet({ query });
  }
  assert.deepEqual(
    apiAccess(api).calls.snapshot.slice(4),
    [{ refresh: false }, { refresh: false }, { refresh: false }, { refresh: false }],
    '普通读取绝不触发扫描',
  );
});

// 上面两条用例已通过注册表断言过 refresh 语义，这里不再重复取 access。

test('GET 读面失败：500 + 固定文案，绝不回显宿主异常里的路径（AC-10）', () => {
  const api = createCliApi({ access: makeAccess({ throwsOn: 'snapshot' }), now: () => AT });
  const response = api.handleGet();

  assert.equal(response.status, 500);
  assert.equal(response.body.ok, false);
  assert.equal(response.body.code, 'CLI_SNAPSHOT_FAILED');
  assert.deepEqual(
    response.body.detail,
    { reason: 'CLI_SNAPSHOT_FAILED', next: CLI_PAGE_HINT },
    'r9：失败面给"为什么 + 下一步"，页面不再靠猜',
  );
  assert.equal(JSON.stringify(response.body).includes(SECRET), false);
  assert.equal(JSON.stringify(response.body).includes('C:'), false);
});

test('刷新走注入的快照源：`?refresh=1` 原样交给源，路由不再自己读 access（r9 / AC-8 同源）', () => {
  const sourceCalls = [];
  const access = makeAccess();
  const api = createCliApi({
    access,
    snapshot: (options) => {
      sourceCalls.push(options ?? null);
      return { ...SNAPSHOT, revision: 'fedcba9876543210' };
    },
    now: () => AT,
  });

  const refreshed = api.handleGet({ query: new URLSearchParams('refresh=1') });
  assert.equal(refreshed.status, 200);
  assert.deepEqual(sourceCalls, [{ refresh: true }], '刷新标志原样交给注入源（由装配层决定怎么重建）');
  assert.equal(refreshed.body.revision, 'fedcba9876543210');
  assert.equal(access.calls.snapshot.length, 0, '路由不得绕过注入源直读 access：那会变成"只重扫不重建"');

  api.handleGet();
  assert.deepEqual(sourceCalls, [{ refresh: true }, { refresh: false }], '普通读取同样走注入源');
  assert.equal(access.calls.snapshot.length, 0);
});

test('刷新重建失败：500 带 detail.reason/next，文案固定、零路径（r9 / AC-10）', () => {
  const api = createCliApi({
    access: makeAccess(),
    // 注入源的失败多半来自发现阶段读目录（fs 错误消息里就带本机绝对路径）：HTTP 层不得透出去。
    snapshot: () => {
      throw new Error(`EACCES: open '${SECRET}'`);
    },
    now: () => AT,
  });

  const response = api.handleGet({ query: new URLSearchParams('refresh=1') });
  assert.equal(response.status, 500);
  assert.equal(response.body.ok, false);
  assert.equal(response.body.code, 'CLI_SNAPSHOT_FAILED');
  assert.deepEqual(response.body.detail, { reason: CLI_REASONS.REBUILD_FAILED, next: CLI_PAGE_HINT });
  const text = JSON.stringify(response.body);
  assert.equal(text.includes(SECRET), false);
  assert.equal(text.includes('EACCES'), false);
  assert.equal(text.includes('C:'), false);
});

test('GET 未装配：503 而不是抛异常（可选服务缺失不得让整片读面炸掉）', () => {
  const api = createCliApi({ access: null, now: () => AT });
  const response = api.handleGet();

  assert.equal(response.status, 503);
  assert.equal(response.body.code, CLI_REASONS.UNAVAILABLE);
});

test('POST 前置校验：缺预检头 / 头值不对 → 400 且一个字节都不保存（CSRF 预检）', async () => {
  const api = trackedApi({ saveResult: { ok: true, snapshot: SNAPSHOT } });

  const missing = await api.handlePost({ headers: { 'content-type': 'application/json' }, rawBody: '{}' });
  assert.equal(missing.status, 400);
  assert.match(missing.body.message, /x-forge-devops-request/u);

  const wrong = await post(api, { headers: { [CLI_REQUEST_HEADER]: '0' } });
  assert.equal(wrong.status, 400);

  const accepted = await post(api, { headers: { [CLI_REQUEST_HEADER]: 'true' } });
  assert.equal(accepted.status, 200, '预检头也接受 "true"，页面只需一致');
  assert.equal(apiAccess(api).calls.save.length, 1, '被拒的两次不得进 save');
});

test('POST 请求体校验：非 JSON content-type、非法 JSON、空体、超大 → 400', async () => {
  const api = trackedApi({ saveResult: { ok: true, snapshot: SNAPSHOT } });

  const form = await post(api, { headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(form.status, 400);

  assert.equal((await post(api, { body: '{not json' })).status, 400);
  assert.equal((await post(api, { body: '   ' })).status, 400);
  assert.equal((await post(api, { body: '[]' })).status, 400, '顶层必须是对象');
  assert.equal((await post(api, { body: { blob: 'x'.repeat(70000) } })).status, 400, '超过上限直接拒');
  assert.equal(apiAccess(api).calls.save.length, 0);
});

test('POST 形状校验：未知顶层键 / 未知配置项 / fields 非对象 / revision 非字符串 → 400 且带字段错误', async () => {
  const api = trackedApi({ saveResult: { ok: true, snapshot: SNAPSHOT } });

  const extra = await post(api, { body: { revision: 'abc', fields: {}, patch: 'rm -rf' } });
  assert.equal(extra.status, 400);
  assert.equal(extra.body.errors.patch, '未知字段');

  const stray = await post(api, { body: { fields: { dopBin: 'x', nope: 'y' } } });
  assert.equal(stray.status, 400);
  assert.equal(stray.body.errors.nope, '未知配置项');

  // r10 收键：ghBin/ghOwner 已随模块删除，请求里再出现就是未知配置项（白名单随 CLI_FIELDS 收紧）。
  for (const legacy of ['ghBin', 'ghOwner']) {
    const retired = await post(api, { body: { fields: { [legacy]: null } } });
    assert.equal(retired.status, 400, `退役键 ${legacy} 必须被拒`);
    assert.equal(retired.body.errors[legacy], '未知配置项');
  }

  assert.equal((await post(api, { body: { fields: [] } })).status, 400);
  assert.equal((await post(api, { body: { revision: 7, fields: {} } })).status, 400);
  assert.equal(apiAccess(api).calls.save.length, 0, '形状不对不进 save');
});

test('POST 成功：200 + { ok:true, snapshot }，回的新 revision 就是页面的下一枚栅栏', async () => {
  const written = { dopBin: 'C:\\company\\dop.exe' };
  const api = trackedApi({
    saveResult: (input) => ({ ok: true, snapshot: { ...SNAPSHOT, revision: 'fedcba9876543210' } }),
  });

  const response = await post(api, { body: { revision: SNAPSHOT.revision, fields: written } });

  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.snapshot.revision, 'fedcba9876543210');
  assert.deepEqual(apiAccess(api).calls.save[0], { revision: SNAPSHOT.revision, fields: written });
  assert.equal(response.headers['cache-control'], 'no-store');
});

test('POST revision 过期：409 + 冲突码，页面据此保留草稿并提示刷新（AC-9）', async () => {
  const api = trackedApi({
    saveResult: { ok: false, code: CLI_REASONS.CONFLICT, message: '配置已在别处修改，请刷新后重试' },
  });

  const response = await post(api, { body: { revision: 'deadbeefdeadbeef', fields: { dopBin: 'x' } } });

  assert.equal(response.status, 409);
  assert.equal(response.body.code, CLI_REASONS.CONFLICT);
  assert.equal(response.headers['cache-control'], 'no-store');
});

test('POST 校验失败：422 + 逐字段 errors（页面逐项标红，不用猜哪一项错）', async () => {
  const errors = { dopBin: '该文件不存在或不可直接执行', timeoutMs: '必须是 1000–600000 的整数' };
  const api = trackedApi({
    saveResult: { ok: false, code: CLI_REASONS.INVALID, message: '有字段未通过校验', errors },
  });

  const response = await post(api, { body: { revision: SNAPSHOT.revision, fields: { dopBin: 'x' } } });

  assert.equal(response.status, 422);
  assert.deepEqual(response.body.errors, errors);
  assert.equal(response.body.ok, false);
});

test('POST 写面不可用：503（无 configEditor / 无条目都归这一类）', async () => {
  const api = trackedApi({
    saveResult: { ok: false, code: CLI_REASONS.UNAVAILABLE, message: '配置文件不可写' },
  });
  const response = await post(api, { body: { revision: '', fields: {} } });
  assert.equal(response.status, 503);
  assert.equal(response.body.code, CLI_REASONS.UNAVAILABLE);
});

test('POST save 抛异常：503 且固定文案，宿主错误里的路径不外泄（AC-10）', async () => {
  const api = createCliApi({ access: makeAccess({ throwsOn: 'save' }), now: () => AT });
  const response = await api.handlePost({
    headers: { [CLI_REQUEST_HEADER]: '1', 'content-type': 'application/json' },
    rawBody: '{"fields":{}}',
  });

  assert.equal(response.status, 503);
  assert.equal(JSON.stringify(response.body).includes(SECRET), false);
});

test('未装配时的 POST：503（与 GET 同一降级口径）', async () => {
  const api = createCliApi({ access: null, now: () => AT });
  const response = await api.handlePost({ headers: { [CLI_REQUEST_HEADER]: '1' }, rawBody: '{}' });
  assert.equal(response.status, 503);
  assert.equal(response.body.ok, false);
});

test('错误体形状统一：ok/code/message 三件套，message 非空（页面只认这三样）', async () => {
  const api = trackedApi({ saveResult: { ok: false, code: CLI_REASONS.CONFLICT, message: '配置已在别处修改' } });
  const responses = [
    api.handleGet({ query: new URLSearchParams('refresh=1') }),
    await post(api, { headers: { [CLI_REQUEST_HEADER]: '0' } }),
    await post(api, { body: { fields: { nope: 1 } } }),
    await post(api, { body: { fields: {} } }),
  ];

  for (const response of responses) {
    if (response.status === 200) continue;
    assert.equal(response.body.ok, false);
    assert.equal(typeof response.body.code, 'string');
    assert.ok(response.body.code.length > 0);
    assert.equal(typeof response.body.message, 'string');
    assert.ok(response.body.message.length > 0);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(JSON.stringify(response.body).includes('C:'), false, '错误体不带盘符路径');
  }
});

/** 假 res：真实 `ServerResponse` 的最小形状（statusCode 初始 200，正好检验适配器有没有写状态）。 */
function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    writableEnded: false,
    setHeader(key, value) {
      res.headers[key.toLowerCase()] = value;
    },
    end(payload) {
      res.body = payload;
      res.writableEnded = true;
    },
  };
  return res;
}

const callRoute = async (route, request) => {
  const res = makeRes();
  await route(request, res);
  // HEAD 的响应体按契约是空串，不能当 JSON 解析。
  const body = res.body === null || res.body === '' ? res.body : JSON.parse(res.body);
  return { status: res.statusCode, headers: res.headers, body };
};

test('toNodeRoute：GET 走快照、POST 走保存、未知路径 404、其他方法 405 + allow', async () => {
  const api = trackedApi({ saveResult: { ok: true, snapshot: SNAPSHOT } });
  const route = toNodeRoute(api);

  const read = await callRoute(route, { method: 'GET', url: `${ENDPOINT}?refresh=1`, headers: {} });
  assert.equal(read.status, 200);
  assert.equal(read.headers['cache-control'], 'no-store');
  assert.equal(read.body.ready, true);
  assert.deepEqual(apiAccess(api).calls.snapshot, [{ refresh: true }]);

  const head = await callRoute(route, { method: 'HEAD', url: `${ENDPOINT}?refresh=1`, headers: {} });
  assert.equal(head.status, read.status, 'HEAD 的状态码与 GET 一致');
  assert.deepEqual(head.headers, read.headers, '必要响应头与 GET 一致');
  assert.equal(head.body, '', 'HEAD 不得写响应体（RFC 9110 §9.3.2）');

  const save = await callRoute(route, {
    method: 'POST',
    url: ENDPOINT,
    headers: { [CLI_REQUEST_HEADER]: '1', 'content-type': 'application/json' },
    body: { revision: SNAPSHOT.revision, fields: { dopEndpoint: null } },
  });
  assert.equal(save.status, 200);
  assert.equal(save.body.ok, true);

  const unknown = await callRoute(route, { method: 'GET', url: `${CLI_API_PREFIX}/other`, headers: {} });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.code, 'NOT_FOUND');

  const wrongMethod = await callRoute(route, { method: 'DELETE', url: ENDPOINT, headers: {} });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.allow, 'GET, POST, HEAD');
});

test('toNodeRoute：流式请求体（无 req.body）也能读出，超限直接 400 且不进 save', async () => {
  const api = trackedApi({ saveResult: { ok: true, snapshot: SNAPSHOT } });
  const route = toNodeRoute(api);

  const stream = (chunks) => ({
    method: 'POST',
    url: ENDPOINT,
    headers: { [CLI_REQUEST_HEADER]: '1', 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield Buffer.from(chunk, 'utf8');
    },
  });

  const ok = await callRoute(route, stream(['{"fields":', '{"dopEndpoint":null}}']));
  assert.equal(ok.status, 200);
  assert.deepEqual(apiAccess(api).calls.save[0], { revision: '', fields: { dopEndpoint: null } });

  const big = await callRoute(route, stream(['x'.repeat(70000)]));
  assert.equal(big.status, 400);
  assert.equal(big.body.message, '请求体过大');
  assert.equal(apiAccess(api).calls.save.length, 1, '超限请求不进 save');
});

test('toNodeRoute：路径带尾斜杠仍命中，options.path 可覆盖端点（prefix/exact 两种注册都通吃）', async () => {
  const api = trackedApi({ saveResult: null });
  const trailing = await callRoute(toNodeRoute(api), { method: 'GET', url: `${ENDPOINT}/?refresh=1`, headers: {} });
  assert.equal(trailing.status, 200);

  const custom = toNodeRoute(api, { path: '/api/forge-devops/status' });
  const hit = await callRoute(custom, { method: 'GET', url: '/api/forge-devops/status', headers: {} });
  assert.equal(hit.status, 200);
  const miss = await callRoute(custom, { method: 'GET', url: ENDPOINT, headers: {} });
  assert.equal(miss.status, 404);
});

test('端到端主路径：GET 就绪 → POST 保存落盘 → GET 变 config → 旧 revision 被 409 挡住（真 access + 真路由）', async () => {
  const TOOLDIR = 'C:\\tools';
  const CHOSEN = 'C:\\config\\dop.exe';
  const dirs = { [TOOLDIR]: ['dop.exe'] };
  const files = { [`${TOOLDIR}\\dop.exe`]: true, [CHOSEN]: true };
  const miss = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  const fs = {
    readdirSync(dir) {
      if (!(dir in dirs)) throw miss();
      return [...dirs[dir]];
    },
    statSync(file) {
      if (!(file in files)) throw miss();
      return { isFile: () => true, mode: 0o755 };
    },
  };
  const patch = { override: {}, inherited: {} };
  const editor = {
    documentPath: 'C:\\profile\\dsh.patch.yml',
    configuration() {
      return [{
        entry: { options: { id: 'forge-devops', name: 'forge-devops' } },
        inherited: { ...patch.inherited },
        override: { ...patch.override },
      }];
    },
    async edit(_entry, change) {
      patch.override = { ...change({ ...patch.override }, { ...patch.inherited }) };
    },
  };
  const access = createCliAccess({
    config: {}, env: { Path: TOOLDIR }, platform: 'win32', fs, now: () => AT, configEditor: editor,
  });
  const route = toNodeRoute(createCliApi({ access, now: () => AT }));
  const write = (body) => ({
    method: 'POST',
    url: ENDPOINT,
    headers: { [CLI_REQUEST_HEADER]: '1', 'content-type': 'application/json' },
    body,
  });

  const first = await callRoute(route, { method: 'GET', url: ENDPOINT, headers: {} });
  assert.equal(first.status, 200);
  assert.equal(first.body.ready, true, '自动发现够用，正常情况用户什么都不用填（AG-4）');
  assert.equal(first.body.entries.dopBin.origin, 'discovered');

  const saved = await callRoute(route, write({ revision: first.body.revision, fields: { dopBin: CHOSEN } }));
  assert.equal(saved.status, 200);
  assert.equal(saved.body.snapshot.entries.dopBin.origin, 'config');
  assert.deepEqual(patch.override, { dopBin: CHOSEN }, '磁盘上只多出用户真的改的那一个键');

  const after = await callRoute(route, { method: 'GET', url: ENDPOINT, headers: {} });
  assert.equal(after.body.entries.dopBin.path, CHOSEN, '重新 GET 看得见刚落盘的路径');

  const stale = await callRoute(route, write({ revision: first.body.revision, fields: { dopBin: null } }));
  assert.equal(stale.status, 409, '拿旧 revision 回写必须被挡住');
  assert.equal(stale.body.code, CLI_REASONS.CONFLICT);
  assert.deepEqual(patch.override, { dopBin: CHOSEN }, '被挡住的写一个字节都不落盘');
});

/* ── 启动自检端点（r18）──────────────────────────────────────────────────────────
 * 这条路径会**启动一个真实进程**，所以它的四点边界比读/写面更硬：
 *   1. 只有 POST + 同源请求头才执行（GET 可被链接预取、可被 <img> 触发，不能变成执行触发器）；
 *   2. 未装配 → 503（与读面/写面同一口径，不是 500）；
 *   3. 自检器抛错 → 500 固定文案（异常 message 可能带路径，绝不出网）；
 *   4. 结论走响应体（`state`/`reason`），不把"起不来"映射成 5xx。
 */

/** 一条典型自检报告：页面只认 `state`/`reason`/`exitCode`/`output` 与固定 argv。 */
const SELFCHECK_REPORT = Object.freeze({
  contract: 1,
  at: AT,
  state: 'pass',
  ok: true,
  started: true,
  reason: 'ok',
  exitCode: 0,
  durationMs: 12,
  argv: '--version',
  output: 'dop version 1.2.3',
  form: 'native',
});

const selfCheckApi = (options = {}) => {
  const calls = [];
  const selfCheck = typeof options.selfCheck === 'function'
    ? options.selfCheck
    : async () => {
        calls.push(options.now ?? AT);
        return SELFCHECK_REPORT;
      };
  const api = createCliApi({ access: makeAccess(), now: () => AT, ...(options.omit ? {} : { selfCheck }) });
  return { api, calls };
};

const postSelfCheck = (api, headers = { [CLI_REQUEST_HEADER]: '1', 'content-type': 'application/json' }) =>
  callRoute(toNodeRoute(api), { method: 'POST', url: CLI_SELFCHECK_PATH, headers, body: {} });

test('selfcheck 端点常量由 CLI_ROUTE_PATH 派生，不与读/写面抢同一路径', () => {
  assert.equal(CLI_SELFCHECK_PATH, `${CLI_ROUTE_PATH}/selfcheck`);
  assert.equal(CLI_SELFCHECK_PATH.startsWith(CLI_API_PREFIX), true);
  assert.notEqual(CLI_SELFCHECK_PATH, CLI_ROUTE_PATH);
});

test('selfcheck 路由：POST + 同源头 → 200，报告原样交给页面且自检器只跑一次（AC-9）', async () => {
  const { api, calls } = selfCheckApi();
  const response = await postSelfCheck(api);

  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.deepEqual(response.body.selfcheck, SELFCHECK_REPORT, '报告字段即契约，路由不重排也不裁剪');
  assert.equal(calls.length, 1, '一次点击只跑一次');
  assert.equal(response.headers['cache-control'], 'no-store', '结论不缓存：它只对这一次点击有效');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
});

test('selfcheck 路由：缺同源请求头 → 400，且自检器一次都没被调用（AC-10）', async () => {
  const { api, calls } = selfCheckApi();

  for (const headers of [{}, { [CLI_REQUEST_HEADER]: '0' }, { 'content-type': 'application/json' }]) {
    const response = await postSelfCheck(api, headers);
    assert.equal(response.status, 400, JSON.stringify(headers));
    assert.equal(response.body.code, 'BAD_REQUEST');
    assert.equal(response.body.message, `缺少同源请求头 ${CLI_REQUEST_HEADER}: 1`);
    assert.equal(response.headers['cache-control'], 'no-store');
  }
  assert.equal(calls.length, 0, '请求不合格就不该启动任何子进程（这是同源头存在的全部理由）');
});

test('selfcheck 路由：GET/HEAD 一律 405 + allow: POST，绝不因一次读取就启动进程（AC-9）', async () => {
  const { api, calls } = selfCheckApi();
  const route = toNodeRoute(api);

  for (const method of ['GET', 'HEAD']) {
    const response = await callRoute(route, { method, url: CLI_SELFCHECK_PATH, headers: { [CLI_REQUEST_HEADER]: '1' } });
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.allow, 'POST');
    assert.equal(response.body.code, 'METHOD_NOT_ALLOWED');
    assert.equal(response.body.message, '自检只支持 POST');
  }
  // 读/写面各自的方法语义不变：`/cli` 仍只认 GET 与 POST。
  const cliWrong = await callRoute(route, { method: 'DELETE', url: ENDPOINT, headers: {} });
  assert.equal(cliWrong.headers.allow, 'GET, POST, HEAD');
  assert.equal(calls.length, 0);
});

test('selfcheck 路由：未注入自检器 → 503 CLI_CONFIG_UNAVAILABLE（装配缺件不是 500）', async () => {
  const { api } = selfCheckApi({ omit: true });
  const response = await postSelfCheck(api);

  assert.equal(response.status, 503);
  assert.equal(response.body.code, CLI_REASONS.UNAVAILABLE);
  assert.equal(response.body.message, '自检尚未装配');
  assert.equal(JSON.stringify(response.body).includes('C:'), false, '降级文案不带路径');
});

test('selfcheck 路由：自检器抛错 → 500 固定文案，响应体不含异常 message（AC-10）', async () => {
  const { api } = selfCheckApi({
    selfCheck: async () => {
      throw new Error(`EACCES: open '${SECRET}'`);
    },
  });
  const response = await postSelfCheck(api);

  assert.equal(response.status, 500);
  assert.equal(response.body.ok, false);
  assert.equal(response.body.code, 'CLI_SNAPSHOT_FAILED');
  assert.equal(response.body.message, '自检执行失败', '固定文案：不猜原因，也不回显异常');
  const wire = JSON.stringify(response.body);
  assert.equal(wire.includes('EACCES'), false);
  assert.equal(wire.includes(SECRET), false, '异常 message 里的路径绝不出网');
});

test('selfcheck 路由：请求体超限直接 400，不进自检器（与保存面同一上限）', async () => {
  const { api, calls } = selfCheckApi();
  const oversized = {
    method: 'POST',
    url: CLI_SELFCHECK_PATH,
    headers: { [CLI_REQUEST_HEADER]: '1', 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from('x'.repeat(70_000), 'utf8');
    },
  };
  const response = await callRoute(toNodeRoute(api), oversized);

  assert.equal(response.status, 400);
  assert.equal(response.body.message, '请求体过大');
  assert.equal(calls.length, 0);
});

test('IAM CLI 状态：注入 iamReadiness 时 GET 每次重探测并合并 iamCli', async () => {
  let calls = 0;
  const api = createCliApi({
    snapshot: () => SNAPSHOT,
    iamReadiness: async () => {
      calls += 1;
      return { state: calls === 1 ? 'not-authenticated' : 'available', ready: calls !== 1, version: '1.0.0' };
    },
  });
  const first = await api.handleGet({ query: new URLSearchParams('') });
  assert.equal(first.status, 200);
  assert.equal(first.body.iamCli.state, 'not-authenticated');
  assert.equal(first.body.ready, true, '原有 DOP 快照字段不变');
  const second = await api.handleGet({});
  assert.equal(second.body.iamCli.state, 'available');
  assert.equal(calls, 2, '每次 GET 都重新探测');
});

test('POST 保存返回的 snapshot 也合并 IAM CLI 状态', async () => {
  const access = makeAccess({
    saveResult: { ok: true, snapshot: { ...SNAPSHOT, revision: 'rev-next' }, applied: { ok: true } },
  });
  const api = createCliApi({
    access,
    now: () => AT,
    iamReadiness: async () => ({ state: 'not-authenticated', ready: false, fix: '请执行 iam auth login。' }),
  });
  const response = await post(api, { body: { revision: SNAPSHOT.revision, fields: {} } });
  assert.equal(response.status, 200);
  assert.equal(response.body.snapshot.revision, 'rev-next');
  assert.equal(response.body.snapshot.iamCli.state, 'not-authenticated');
  assert.equal(response.body.snapshot.iamCli.ready, false);
  assert.equal(response.body.applied.ok, true);
});

test('IAM CLI 状态探测异常时 GET 与 POST 均 fail-closed 写入 probe-failed', async () => {
  const api = createCliApi({
    access: makeAccess({ saveResult: { ok: true, snapshot: SNAPSHOT } }),
    now: () => AT,
    iamReadiness: async () => { throw new Error('probe crashed'); },
  });
  const get = await api.handleGet({});
  assert.equal(get.status, 200);
  assert.equal(get.body.iamCli.state, 'probe-failed');
  assert.equal(get.body.iamCli.ready, false);

  const saved = await post(api, { body: { revision: SNAPSHOT.revision, fields: {} } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.snapshot.iamCli.state, 'probe-failed');
  assert.equal(saved.body.snapshot.iamCli.ready, false);
});
