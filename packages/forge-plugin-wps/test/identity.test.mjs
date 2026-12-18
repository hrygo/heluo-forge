/**
 * 「授权成功了，设置页里没有用户名」的三条防线。
 *
 * 根因不是字段名写错，而是**时序**：登录回调里先 `whoami()` 再 `saveGrant()`，
 * 而 `whoami` 走 `broker.getAccessToken()`——那一刻 grant 还没落库，必然抛
 * `NOT_LOGGED_IN`，于是 `userName` 永远是空串，界面只剩一个 `—`。
 *
 * 三条防线各管一段：
 *   1. 登录链路：把刚换到的 token 显式传给 `whoami`，能取到就落库；
 *   2. 老记录：`/status` 发现 connected 但没昵称时补一次（节流在装配层）；
 *   3. 读接口本身：`whoami({ accessToken })` 不该再去碰 broker。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';

import { createLoginFlow } from '../src/login.mjs';
import { createKsoClient } from '../src/kso-client.mjs';
import { createDocsApi } from '../src/http.mjs';
import { resolveConfig } from '../src/config.mjs';

async function freePort() {
  const srv = createServer();
  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', resolve);
  });
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

test('登录回调把刚换到的 token 传给 whoami，并把实名写进 grant', async () => {
  const port = await freePort();
  const config = resolveConfig({
    ksoBaseUrl: 'http://kso.example.com',
    appId: 'AKtest',
    loopbackPort: port,
    redirectUri: `http://127.0.0.1:${port}/callback`,
  });

  const seen = [];
  const saved = [];
  const flow = createLoginFlow({
    config,
    oauth: {
      exchange: async () => ({ accessToken: 'AT-new', refreshToken: 'RT-new', expiresIn: 7200, userKey: '' }),
    },
    broker: {
      saveGrant: async (out, identity) => saved.push({ out, identity }),
      patchIdentity: async () => {},
    },
    kso: {
      whoami: async (opts) => {
        seen.push(opts);
        return { id: 'u-42', name: '张三', keys: ['id', 'user_name'] };
      },
    },
  });

  try {
    const { authorizeUrl } = await flow.begin();
    const state = new URL(authorizeUrl).searchParams.get('state');
    const res = await fetch(`http://127.0.0.1:${port}/callback?code=CODE&state=${state}`);
    assert.equal(res.status, 200);
    await res.text();

    // 关键断言：必须带上 token，且就是换票返回的那个。
    assert.deepEqual(seen, [{ accessToken: 'AT-new' }]);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].identity.userName, '张三');
    assert.equal(saved[0].identity.userId, 'u-42');
    assert.equal(saved[0].identity.userKey, 'u-42');
  } finally {
    flow.stop();
  }
});

test('whoami({ accessToken }) 不再读 broker——否则换票后立刻调用必抛 NOT_LOGGED_IN', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), auth: init?.headers?.Authorization });
    return new Response(JSON.stringify({ code: 0, data: { id: 'u-1', user_name: '李四' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const kso = createKsoClient({
      config: { ksoBaseUrl: 'http://kso.example.com', httpTimeoutMs: 3000, apiPrefix: '/openapi' },
      broker: {
        getAccessToken: async () => {
          throw new Error('不该走到这里');
        },
      },
      signer: { headersFor: async () => ({ KsoDate: 'x' }) },
    });
    const me = await kso.whoami({ accessToken: 'AT-explicit' });
    assert.equal(me.name, '李四');
    assert.equal(me.id, 'u-1');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].auth, 'Bearer AT-explicit');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('/status 在 connected 但没有昵称时触发一次补齐，并把新值返回给界面', async () => {
  let name = '';
  let repaired = 0;
  const api = createDocsApi({
    config: { ksoBaseUrl: 'http://kso.example.com', appId: 'AKtest' },
    broker: {
      async status() {
        return { connected: true, state: 'connected', userName: name, userId: 'u-1', expiresAt: null };
      },
      async disconnect() {},
    },
    login: { async begin() { return {}; }, result: () => null, isPending: () => false },
    oauth: { async probe() { return { keyPresent: true }; } },
    async repairIdentity() {
      repaired += 1;
      name = '王五';
      return true;
    },
  });

  const out = await api.dispatch({ method: 'GET', pathname: '/api/forge-docs/status' });
  assert.equal(out.status, 200);
  assert.equal(out.body.value.userName, '王五');
  assert.equal(repaired, 1);
});

test('/status 不因为补齐失败而报错：缺昵称是缺信息，不是故障', async () => {
  const api = createDocsApi({
    config: { ksoBaseUrl: 'http://kso.example.com', appId: 'AKtest' },
    broker: {
      async status() {
        return { connected: true, state: 'connected', userName: '', userId: '', expiresAt: null };
      },
      async disconnect() {},
    },
    login: { async begin() { return {}; }, result: () => null, isPending: () => false },
    oauth: { async probe() { return { keyPresent: true }; } },
    async repairIdentity() {
      throw new Error('kso 500');
    },
  });

  const out = await api.dispatch({ method: 'GET', pathname: '/api/forge-docs/status' });
  assert.equal(out.body.ok, true);
  assert.equal(out.body.value.userName, '');
});

test('whoami 认多种响应形状：私有化实例的嵌套与字段名不一致是常态', async () => {
  const cases = [
    // 官方形状
    [{ code: 0, data: { id: 'u-1', user_name: '官方名' } }, { id: 'u-1', name: '官方名' }],
    // 再套一层 user（部分私有化版本）
    [{ code: 0, data: { user: { user_id: 'u-2', user_name: '嵌套名' } } }, { id: 'u-2', name: '嵌套名' }],
    // 下划线换成驼峰 + 账号 id 换写法
    [{ code: 0, data: { account_id: 'a-3', nickName: '驼峰名' } }, { id: 'a-3', name: '驼峰名' }],
    // 没有 data 包裹
    [{ user_name: '裸名', user_id: 'u-4' }, { id: 'u-4', name: '裸名' }],
    // 姓名在里层、id 在外层
    [{ data: { user_id: 'u-5', profile: { real_name: '真名' } } }, { id: 'u-5', name: '真名' }],
    // 一个都不认识：不抛错，留空交给界面显示 id 或 —
    [{ code: 0, data: { avatar: 'x.png' } }, { id: '', name: '' }],
  ];

  const originalFetch = globalThis.fetch;
  try {
    for (const [payload, expected] of cases) {
      globalThis.fetch = async () => new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
      const kso = createKsoClient({
        config: { ksoBaseUrl: 'http://kso.example.com', httpTimeoutMs: 3000, apiPrefix: '/openapi' },
        broker: { getAccessToken: async () => ({ accessToken: 'AT' }) },
        signer: { headersFor: async () => ({ KsoDate: 'x' }) },
      });
      const me = await kso.whoami({ accessToken: 'AT' });
      assert.equal(me.id, expected.id, `id 不符：${JSON.stringify(payload)}`);
      assert.equal(me.name, expected.name, `name 不符：${JSON.stringify(payload)}`);
      assert.ok(Array.isArray(me.keys), 'keys 要一直返回，昵称落空时靠它排障');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
