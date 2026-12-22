/**
 * Gitee 配置端点（T1 / TECHNICAL §3.2）：状态码矩阵、预检头、体积上限、零泄漏。
 *
 * 这一组用例只回答 HTTP 面上的事，不碰磁盘：`access` 是内存假实现，`now` 显式注入。
 * 契约里写死的几条在这里逐条锁住——缺预检头 400、超 64KB **413**、冲突 409、非法 422、
 * 不可用 503、只 GET/POST、全响应 `no-store` + `nosniff`、`applied` 原样透传。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GITEE_API_PREFIX,
  GITEE_CONFIG_ROUTE,
  GITEE_MAX_BODY,
  GITEE_REQUEST_HEADER,
  createGiteeApi,
  toNodeRoute,
} from '../src/http.mjs';
import { GITEE_ACCESS_REASONS } from '../src/config-access.mjs';

const AT = '2026-11-06T10:00:00.000Z';
const SNAPSHOT = Object.freeze({ revision: 'abcdef0123456789', ready: true, entries: {} });
const WRITE_HEADERS = Object.freeze({ [GITEE_REQUEST_HEADER]: '1', 'content-type': 'application/json' });

/** 假 access：`save` 的返回值由用例指定，`calls` 记录被问了几次。 */
function makeAccess({ save = null, snapshot = () => SNAPSHOT } = {}) {
  const calls = { snapshot: 0, save: 0, last: null };
  const access = {
    entryId: 'heluo-gitee',
    revision: () => SNAPSHOT.revision,
    snapshot(options) {
      calls.snapshot += 1;
      return snapshot(options);
    },
    describe: () => ({ entryId: 'heluo-gitee', entries: {} }),
    async save(options) {
      calls.save += 1;
      calls.last = options;
      return save === null ? { ok: true, snapshot: SNAPSHOT } : save(options);
    },
  };
  return { access, calls };
}

const makeApi = (options = {}) => createGiteeApi({ access: options.access, snapshot: options.snapshot, now: () => Date.parse(AT) });

const post = (api, body, headers = WRITE_HEADERS) =>
  api.handlePost({ headers, rawBody: typeof body === 'string' ? body : JSON.stringify(body) });

test('常量：前缀 / 端点 / 预检头 / 上限与契约逐字一致', () => {
  assert.equal(GITEE_API_PREFIX, '/api/forge-gitee');
  assert.equal(GITEE_CONFIG_ROUTE, '/api/forge-gitee/config');
  assert.equal(GITEE_REQUEST_HEADER, 'x-forge-gitee-request');
  assert.equal(GITEE_MAX_BODY, 64 * 1024);
});

test('GET: 200 + no-store/nosniff + 时间戳头，响应体就是快照', () => {
  const { access } = makeAccess();
  const result = makeApi({ access }).handleGet({ query: undefined });

  assert.equal(result.status, 200);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.equal(result.headers['x-content-type-options'], 'nosniff');
  assert.equal(result.headers['x-forge-gitee-at'], AT);
  assert.equal(result.headers['access-control-allow-origin'], undefined, '不设 CORS 头');
  assert.deepEqual(result.body, SNAPSHOT);
});

test('GET ?refresh=1 把重建交给注入源（路由不知道"重建读面"这件事）', () => {
  const seen = [];
  const api = createGiteeApi({
    access: makeAccess().access,
    snapshot: (request) => {
      seen.push(request);
      return SNAPSHOT;
    },
    now: () => Date.parse(AT),
  });

  api.handleGet({ query: new URLSearchParams('refresh=1') });
  api.handleGet({ query: new URLSearchParams('') });

  assert.deepEqual(seen, [{ refresh: true }, { refresh: false }], '只有 refresh=1 才重建');
});

test('GET: 无 access → 503（装配未完成不是 500）', () => {
  const result = makeApi().handleGet({});
  assert.equal(result.status, 503);
  assert.equal(result.body.code, GITEE_ACCESS_REASONS.UNAVAILABLE);
});

test('GET: 读失败只回原因码与下一步，不带 error.message（AC-12）', () => {
  const api = createGiteeApi({
    access: makeAccess().access,
    snapshot: () => {
      throw new Error('ENOENT: /srv/qa/.dsh/profiles/qa/dsh.patch.yml');
    },
    now: () => Date.parse(AT),
  });

  const result = api.handleGet({});

  assert.equal(result.status, 500);
  assert.equal(result.body.code, 'GITEE_SNAPSHOT_FAILED');
  const text = JSON.stringify(result.body);
  assert.ok(!text.includes('/srv/qa'), '不得回显绝对路径');
  assert.equal(result.body.detail.reason, 'GITEE_SNAPSHOT_FAILED');
  assert.ok(result.body.detail.next.includes('Gitee'), '下一步给页面入口');
});

test('POST: 缺同源预检头 / 非 JSON 内容类型 / 顶层多键 → 400 且不写盘', async () => {
  const { access, calls } = makeAccess();
  const api = makeApi({ access });

  const noHeader = await post(api, { revision: 'x', fields: {} }, { 'content-type': 'application/json' });
  assert.equal(noHeader.status, 400);

  const wrongType = await post(api, { revision: 'x', fields: {} }, { [GITEE_REQUEST_HEADER]: '1', 'content-type': 'text/plain' });
  assert.equal(wrongType.status, 400);

  const extraKey = await post(api, { revision: 'x', fields: {}, force: true });
  assert.equal(extraKey.status, 400);
  assert.deepEqual(extraKey.body.errors, { force: '未知字段' });

  assert.equal(calls.save, 0, '请求不合法时一次都不写');
});

test('POST: fields 非对象 / revision 非字符串 / 未知配置项 → 400', async () => {
  const { access, calls } = makeAccess();
  const api = makeApi({ access });

  assert.equal((await post(api, { revision: 'x', fields: [] })).status, 400);
  assert.equal((await post(api, { revision: 1, fields: {} })).status, 400);
  assert.equal((await post(api, { revision: 'x', fields: { gitCwd: '/tmp' } })).status, 400);
  assert.equal(calls.save, 0);
});

test('POST: 请求体超 64KB → 413（不是 400：形状没错，只是太大）', async () => {
  const { access, calls } = makeAccess();
  const api = makeApi({ access });
  const oversized = JSON.stringify({ revision: 'x', fields: { cliPath: 'a'.repeat(GITEE_MAX_BODY) } });

  const result = await post(api, oversized);

  assert.equal(result.status, 413);
  assert.equal(result.body.code, 'PAYLOAD_TOO_LARGE');
  assert.equal(calls.save, 0);
});

test('POST: 成功回 {ok,snapshot} 并原样透传 applied（保存 ≠ 已应用）', async () => {
  const { access, calls } = makeAccess({
    save: () => ({ ok: true, snapshot: SNAPSHOT, applied: { ok: false, reason: 'GITEE_REBUILD_FAILED' } }),
  });
  const api = makeApi({ access });

  const result = await post(api, { revision: SNAPSHOT.revision, fields: { timeoutMs: 30000 } });

  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.deepEqual(result.body.snapshot, SNAPSHOT);
  assert.deepEqual(result.body.applied, { ok: false, reason: 'GITEE_REBUILD_FAILED' });
  assert.deepEqual(calls.last, { revision: SNAPSHOT.revision, fields: { timeoutMs: 30000 } });
});

test('POST: 没有 applied 时不编一个"已应用"出来', async () => {
  const { access } = makeAccess();
  const result = await post(makeApi({ access }), { revision: SNAPSHOT.revision, fields: {} });

  assert.equal(result.status, 200);
  assert.equal(result.body.applied, undefined);
});

test('POST: 409 / 422 / 503 三条失败面逐条映射', async () => {
  const conflict = await post(
    makeApi({ access: makeAccess({ save: () => ({ ok: false, code: GITEE_ACCESS_REASONS.CONFLICT, message: '配置已在别处修改' }) }).access }),
    { revision: 'stale', fields: {} },
  );
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, GITEE_ACCESS_REASONS.CONFLICT);

  const invalid = await post(
    makeApi({
      access: makeAccess({
        save: () => ({ ok: false, code: GITEE_ACCESS_REASONS.INVALID, errors: { timeoutMs: '超时必须是 1000–600000' } }),
      }).access,
    }),
    { revision: SNAPSHOT.revision, fields: { timeoutMs: 1 } },
  );
  assert.equal(invalid.status, 422);
  assert.deepEqual(invalid.body.errors, { timeoutMs: '超时必须是 1000–600000' });

  const unavailable = await post(
    makeApi({ access: makeAccess({ save: () => ({ ok: false, code: GITEE_ACCESS_REASONS.UNAVAILABLE }) }).access }),
    { revision: SNAPSHOT.revision, fields: {} },
  );
  assert.equal(unavailable.status, 503);
});

test('toNodeRoute: 未知路径 404、非 GET/POST 405 带 allow 头、HEAD 走 GET', async () => {
  const { access } = makeAccess();
  const route = toNodeRoute(makeApi({ access }));

  const notFound = { status: 0, headers: null, body: '' };
  await route({ url: '/api/forge-gitee/other', method: 'GET' }, notFound);
  assert.equal(notFound.status, 404);

  const rejected = { status: 0, headers: null, body: '' };
  await route({ url: GITEE_CONFIG_ROUTE, method: 'PUT' }, rejected);
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.allow, 'GET, POST, HEAD');

  const read = { status: 0, headers: null, body: '' };
  await route({ url: `${GITEE_CONFIG_ROUTE}?refresh=1`, method: 'GET' }, read);
  const head = { status: 0, headers: null, body: '' };
  await route({ url: `${GITEE_CONFIG_ROUTE}?refresh=1`, method: 'HEAD' }, head);
  assert.equal(head.status, 200, 'HEAD 走同一读面');
  assert.deepEqual(head.headers, read.headers, '响应头与 GET 一致');
  assert.equal(head.body, '', 'HEAD 不得写响应体（RFC 9110 §9.3.2）');
});

test('toNodeRoute: 端点尾斜杠等价，POST 请求体经 Node 流读取后写盘', async () => {
  const { access, calls } = makeAccess();
  const route = toNodeRoute(makeApi({ access }));

  const res = { status: 0, headers: null, body: '' };
  await route(
    {
      url: `${GITEE_CONFIG_ROUTE}/`,
      method: 'POST',
      headers: { ...WRITE_HEADERS },
      body: JSON.stringify({ revision: SNAPSHOT.revision, fields: { cliPath: '/opt/gh' } }),
    },
    res,
  );

  assert.equal(res.status, 200);
  assert.equal(calls.save, 1);
  assert.deepEqual(calls.last.fields, { cliPath: '/opt/gh' });
});

test('toNodeRoute: 流式请求体超限直接 413，不把内容读进内存', async () => {
  const { access, calls } = makeAccess();
  const route = toNodeRoute(makeApi({ access }));
  const chunk = Buffer.alloc(GITEE_MAX_BODY, 0x61);

  async function* body() {
    yield chunk;
    yield chunk;
  }

  const req = { url: GITEE_CONFIG_ROUTE, method: 'POST', headers: { ...WRITE_HEADERS }, [Symbol.asyncIterator]: body };
  const res = { status: 0, headers: null, body: '' };
  await route(req, res);

  assert.equal(res.status, 413);
  assert.equal(calls.save, 0);
});

test('保存成功即自检：响应体带结构化结论，保存本身不受自检影响（#754）', async () => {
  const { access } = makeAccess({ save: async () => ({ ok: true, snapshot: SNAPSHOT }) });
  const api = createGiteeApi({
    access,
    now: () => Date.parse(AT),
    selfcheck: { check: async () => ({ ok: true, started: true, reason: 'ok', exitCode: 0, durationMs: 12, output: 'gh version 2.40.0' }) },
  });
  const result = await post(api, { revision: 'rev', fields: { timeoutMs: 20000 } });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.selfcheck, {
    contract: 1,
    ok: true,
    started: true,
    reason: 'ok',
    exitCode: 0,
    durationMs: 12,
    argv: '--version',
    output: 'gh version 2.40.0',
  });
});

test('自检失败不吞保存结论、也不泄漏 stderr 明细（#754）', async () => {
  const { access } = makeAccess({ save: async () => ({ ok: true, snapshot: SNAPSHOT }) });
  const api = createGiteeApi({
    access,
    now: () => Date.parse(AT),
    selfcheck: {
      check: async () => {
        throw new Error('spawn EACCES (path withheld)');
      },
    },
  });
  const result = await post(api, { revision: 'rev', fields: {} });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.selfcheck.ok, false);
  assert.equal(result.body.selfcheck.reason, 'spawn-failed');
  assert.equal(JSON.stringify(result.body).includes('withheld'), false);
});

test('POST /config/selfcheck：显著式自检返回结论与快照；缺预检头 400（#754）', async () => {
  const { access } = makeAccess();
  const api = createGiteeApi({
    access,
    now: () => Date.parse(AT),
    selfcheck: { check: async () => ({ ok: false, started: false, reason: 'not-spawnable', exitCode: null, durationMs: 0, output: '' }) },
  });
  const ok = await api.handleSelfCheck({ headers: WRITE_HEADERS });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.selfcheck.reason, 'not-spawnable');
  assert.deepEqual(ok.body.snapshot, SNAPSHOT);

  const denied = await api.handleSelfCheck({ headers: {} });
  assert.equal(denied.status, 400);
  assert.equal(denied.body.code, 'BAD_REQUEST');
});

test('未装配自检：保存仍成功但不带 selfcheck；显式端点 503（#754）', async () => {
  const { access } = makeAccess({ save: async () => ({ ok: true, snapshot: SNAPSHOT }) });
  const api = makeApi({ access });
  const saved = await post(api, { revision: 'rev', fields: {} });
  assert.equal(saved.status, 200);
  assert.equal('selfcheck' in saved.body, false, '没有自检器就不编字段');
  const explicit = await api.handleSelfCheck({ headers: WRITE_HEADERS });
  assert.equal(explicit.status, 503);
});

test('IAM CLI 状态：注入 iamReadiness 时 GET 每次重探测并合并 iamCli', async () => {
  let calls = 0;
  const api = createGiteeApi({
    access: makeAccess().access,
    iamReadiness: async () => {
      calls += 1;
      return { state: calls === 1 ? 'not-authenticated' : 'available', ready: calls !== 1, version: '1.0.0' };
    },
  });
  const first = await api.handleGet({ query: new URLSearchParams('') });
  assert.equal(first.status, 200);
  assert.equal(first.body.iamCli.state, 'not-authenticated');
  assert.equal(first.body.ready, true, '原有 Gitee 快照字段不变');
  const second = await api.handleGet({});
  assert.equal(second.body.iamCli.state, 'available');
  assert.equal(calls, 2, '每次 GET 都重新探测');
});

test('Gitee 保存与自检返回的 snapshot 也合并 IAM CLI 状态', async () => {
  const iamReadiness = async () => ({ state: 'not-authenticated', ready: false, fix: '请执行 iam auth login。' });
  const { access } = makeAccess({ save: async () => ({ ok: true, snapshot: { ...SNAPSHOT, revision: 'rev-next' } }) });
  const api = createGiteeApi({ access, now: () => Date.parse(AT), iamReadiness });
  const saved = await post(api, { revision: SNAPSHOT.revision, fields: {} });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.snapshot.iamCli.state, 'not-authenticated');
  assert.equal(saved.body.snapshot.iamCli.ready, false);

  const selfcheckApi = createGiteeApi({
    access,
    now: () => Date.parse(AT),
    iamReadiness,
    selfcheck: { check: async () => ({ ok: false, started: false, reason: 'not-spawnable', exitCode: null, durationMs: 0, output: '' }) },
  });
  const checked = await selfcheckApi.handleSelfCheck({ headers: WRITE_HEADERS });
  assert.equal(checked.status, 200);
  assert.equal(checked.body.snapshot.iamCli.state, 'not-authenticated');
});

test('Gitee IAM CLI 状态探测异常时 GET 与保存均 fail-closed', async () => {
  const { access } = makeAccess({ save: async () => ({ ok: true, snapshot: SNAPSHOT }) });
  const api = createGiteeApi({ access, now: () => Date.parse(AT), iamReadiness: async () => { throw new Error('probe crashed'); } });
  const get = await api.handleGet({});
  assert.equal(get.status, 200);
  assert.equal(get.body.iamCli.state, 'probe-failed');
  assert.equal(get.body.iamCli.ready, false);

  const saved = await post(api, { revision: SNAPSHOT.revision, fields: {} });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.snapshot.iamCli.state, 'probe-failed');
});
