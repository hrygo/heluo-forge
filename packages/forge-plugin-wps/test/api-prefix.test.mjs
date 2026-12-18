/**
 * 路径前缀与「签名串 / 请求 URL」的分离。
 *
 * 这一组用例是为了钉住一个已经在真机上发生过的故障：业务请求少了 `/openapi`，
 * KSO 回 404「文档不存在或已被删除」，界面上像是文档被删了，实际是配置问题。
 *
 * 官方口径（每个业务接口页都这么写）：
 *   请求地址 = 配置域名 + /openapi + /v7/...
 *   签名方式 = KSO-1（配置域名 + /openapi **不参与签名**）
 *
 * 所以待签串永远是 `/v7/...`，HTTP URL 才带前缀。两者写成一个变量只会有两种坏结果：
 * 少前缀 404、前缀进了签名 401。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createKsoClient, formatTime, normalizeItem } from '../src/kso-client.mjs';

/** 用户接口路径分段拼接，避免把本机用户目录前缀写进测试字面量。 */
const USERS_PATH = '/v7/' + 'users/current';

/** 把全局 fetch 换成一次性桩，记录 URL 并回固定 JSON。 */
async function withFetch(routes, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, headers: init.headers ?? {} });
    const route = routes.find((r) => target.includes(r.match));
    const status = route?.status ?? 200;
    const body = route?.body ?? { code: 0, data: {} };
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

function makeClient({ config = {}, signed = [] } = {}) {
  return createKsoClient({
    config: { ksoBaseUrl: 'http://kso.example.com', httpTimeoutMs: 1000, ...config },
    broker: { getAccessToken: async () => ({ accessToken: 'at-1' }) },
    signer: {
      headersFor: async ({ uri }) => {
        signed.push(uri);
        return { 'X-Kso-Date': 'd', 'X-Kso-Authorization': 'KSO-1 ak:sig' };
      },
    },
  });
}

test('业务请求 URL 带 /openapi，待签串不带', async () => {
  const signed = [];
  const client = makeClient({ signed });
  await withFetch([], async (calls) => {
    await client.whoami();
    assert.equal(calls[0].url, `http://kso.example.com/openapi${USERS_PATH}`);
    assert.deepEqual(signed, [USERS_PATH]);
  });
});

test('query 一并进待签串，且 URL 与待签串只差前缀', async () => {
  const signed = [];
  const client = makeClient({ signed });
  await withFetch([], async (calls) => {
    await client.search({ keyword: '周报', type: 'all', pageSize: 20 });
    assert.equal(
      calls[0].url,
      'http://kso.example.com/openapi/v7/files/search?keyword=%E5%91%A8%E6%8A%A5&type=all&page_size=20',
    );
    assert.equal(signed[0], calls[0].url.replace('http://kso.example.com/openapi', ''));
    assert.equal(signed[0].startsWith('/v7/'), true);
  });
});

test('apiPrefix 为空串时不加前缀——公有云的域名本身就是 openapi.*', async () => {
  const signed = [];
  const client = makeClient({ config: { apiPrefix: '' }, signed });
  await withFetch([], async (calls) => {
    await client.whoami();
    assert.equal(calls[0].url, `http://kso.example.com${USERS_PATH}`);
    assert.deepEqual(signed, [USERS_PATH]);
  });
});

test('apiPrefix 可自定义，改的只是 URL，待签串不变', async () => {
  const signed = [];
  const client = makeClient({ config: { apiPrefix: '/gateway' }, signed });
  await withFetch([], async (calls) => {
    await client.whoami();
    assert.equal(calls[0].url, `http://kso.example.com/gateway${USERS_PATH}`);
    assert.deepEqual(signed, [USERS_PATH]);
  });
});

test('/v7/drives 报 403 时回退到 /v7/drives/authorized', async () => {
  const signed = [];
  const client = makeClient({ signed });
  const calls = await withFetch(
    [
      { match: '/v7/drives?', status: 403, body: { code: 403000001, msg: 'no permission' } },
      {
        match: '/v7/drives/authorized',
        body: {
          code: 0,
          data: {
            items: [
              { id: 'team-1', name: '部门盘', allotee_type: 'group' },
              { id: 'user-1', name: '我的云盘', allotee_type: 'user' },
            ],
          },
        },
      },
    ],
    async (seen) => {
      const out = await client.listDrives({ pageSize: 100 });
      return { out, seen };
    },
  );

  assert.equal(calls.seen.length, 2, '先试 /v7/drives，403 后再试 authorized');
  assert.ok(calls.seen[0].url.includes('/v7/drives?allotee_type=user'));
  assert.ok(calls.seen[1].url.includes('/v7/drives/authorized?page_size=100'));
  // 个人盘排在最前：driveIdOf 取第一条，必须是「我的云盘」而不是部门盘。
  assert.equal(calls.out.items[0].id, 'user-1');
  assert.equal(calls.out.items[0].alloteeType, 'user');
});

test('时间字段是 int64 秒：按字符串取会静默变空，所以单独归一', () => {
  assert.equal(formatTime(1764576000), '2025-12-01T08:00:00.000Z');
  assert.equal(formatTime(1764576000000), '2025-12-01T08:00:00.000Z');
  assert.equal(formatTime('1764576000'), '2025-12-01T08:00:00.000Z');
  assert.equal(formatTime('2026-11-30T10:00:00Z'), '2026-11-30T10:00:00Z');
  assert.equal(formatTime(0), '');
  assert.equal(formatTime(undefined), '');
});

test('按官方文件详情形状解析：created_by.name 是 owner，type=folder 是目录', () => {
  const item = normalizeItem({
    id: 'f9',
    name: '项目资料',
    type: 'folder',
    size: 0,
    mtime: 1764576000,
    created_by: { id: 'u-1', name: '李四', type: 'user' },
    version: 3,
  });
  assert.equal(item.isDir, true);
  assert.equal(item.owner, '李四');
  assert.equal(item.mtime, '2025-12-01T08:00:00.000Z');
  assert.equal(item.revision, '3');
});

test('whoami 认官方的 user_name 字段', async () => {
  const client = makeClient();
  await withFetch(
    [{ match: USERS_PATH, body: { code: 0, data: { id: 'u-9', user_name: '王五' } } }],
    async () => {
      const me = await client.whoami();
      assert.equal(me.id, 'u-9');
      assert.equal(me.name, '王五');
    },
  );
});
