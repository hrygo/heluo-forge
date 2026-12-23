import test from 'node:test';
import assert from 'node:assert/strict';

import { createTokenBroker, FRESH_SKEW_MS } from '../src/token-broker.mjs';

/** 内存版 store，语义与 ctx.credentials 的 record 一致（一次事务内读—改—写）。 */
function memoryStore(initial) {
  let payload = initial;
  return {
    async read() {
      return payload;
    },
    async update(mutate) {
      const next = await mutate(payload);
      payload = next;
      return payload;
    },
    async clear() {
      payload = undefined;
    },
    peek() {
      return payload;
    },
  };
}

function grant(overrides = {}) {
  return {
    v: 1,
    accessToken: 'at-old',
    refreshToken: 'rt-old',
    expiresAt: Date.now() + 60 * 60 * 1000,
    scope: 'kso.file.read',
    userKey: 'u1',
    status: 'ok',
    ...overrides,
  };
}

test('有效期充足时不刷新', async () => {
  let calls = 0;
  const store = memoryStore(grant());
  const broker = createTokenBroker({
    store,
    oauth: { async refresh() { calls += 1; return { accessToken: 'x', refreshToken: 'y', expiresIn: 3600 }; } },
  });
  const out = await broker.getAccessToken();
  assert.equal(out.accessToken, 'at-old');
  assert.equal(calls, 0);
});

test('即将过期时提前刷新，并把新记录写回', async () => {
  let calls = 0;
  const store = memoryStore(grant({ expiresAt: Date.now() + FRESH_SKEW_MS / 2 }));
  const broker = createTokenBroker({
    store,
    oauth: {
      async refresh() {
        calls += 1;
        return { accessToken: 'at-new', refreshToken: 'rt-new', expiresIn: 3600, scope: 'kso.file.read' };
      },
    },
  });
  const out = await broker.getAccessToken();
  assert.equal(calls, 1);
  assert.equal(out.accessToken, 'at-new');
  assert.equal(store.peek().refreshToken, 'rt-new');
});

test('单飞：并发 5 次只触发 1 次刷新，否则私有化实例会被自己的窗口打爆', async () => {
  let calls = 0;
  const store = memoryStore(grant({ expiresAt: Date.now() - 1000 }));
  const broker = createTokenBroker({
    store,
    oauth: {
      async refresh() {
        calls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return { accessToken: 'at-new', refreshToken: 'rt-new', expiresIn: 3600 };
      },
    },
  });
  const results = await Promise.all(Array.from({ length: 5 }, () => broker.getAccessToken()));
  assert.equal(calls, 1);
  assert.equal(new Set(results.map((r) => r.accessToken)).size, 1);
});

test('别的进程已刷过时不再重复刷新：事务内二次判断', async () => {
  let calls = 0;
  const store = memoryStore(grant({ expiresAt: Date.now() - 1000 }));
  const broker = createTokenBroker({
    store,
    oauth: {
      async refresh() {
        calls += 1;
        return { accessToken: 'at-new', refreshToken: 'rt-new', expiresIn: 3600 };
      },
    },
  });
  // 模拟"另一个窗口刚写好新 token"：事务回调里读到的已经是新鲜的
  const originalUpdate = store.update;
  store.update = async (mutate) => originalUpdate(async () => {
    const fresh = grant({ accessToken: 'at-other', refreshToken: 'rt-other', expiresAt: Date.now() + 3600_000 });
    return mutate(fresh);
  });
  const out = await broker.getAccessToken();
  assert.equal(calls, 0);
  assert.equal(out.accessToken, 'at-other');
});

test('没有授权时抛 NOT_LOGGED_IN，而不是发一次注定失败的刷新', async () => {
  const broker = createTokenBroker({
    store: memoryStore(undefined),
    oauth: { async refresh() { throw new Error('不该被调用'); } },
  });
  await assert.rejects(() => broker.getAccessToken(), (err) => {
    assert.equal(err.code, 'DOCS_NOT_LOGGED_IN');
    assert.equal(err.reason, 'NOT_LOGGED_IN');
    assert.match(err.message, /设置 → 云文档/);
    assert.match(err.message, /云文档授权/);
    assert.match(err.message, /完成授权/);
    return true;
  });
});

test('刷新失败后标记 need_reauth，并保留记录供界面显示"已失效"', async () => {
  const store = memoryStore(grant({ expiresAt: Date.now() - 1000 }));
  const broker = createTokenBroker({
    store,
    oauth: { async refresh() { throw new Error('refresh_token 失效'); } },
  });
  await assert.rejects(() => broker.getAccessToken(), (err) => {
    assert.equal(err.code, 'DOCS_NEED_REAUTH');
    assert.equal(err.reason, 'NEED_REAUTH');
    assert.match(err.message, /设置 → 云文档/);
    assert.match(err.message, /云文档授权/);
    assert.match(err.message, /重新授权/);
    return true;
  });
  assert.equal(store.peek().status, 'need_reauth');
  // 记录还在，用户能看到"授权已失效"而不是被当成从未登录
  assert.equal(store.peek().accessToken, 'at-old');
});

test('已标记 need_reauth 时直接给出重新授权引导，不发刷新请求', async () => {
  let calls = 0;
  const broker = createTokenBroker({
    store: memoryStore(grant({ status: 'need_reauth' })),
    oauth: { async refresh() { calls += 1; } },
  });
  await assert.rejects(() => broker.getAccessToken(), (err) => {
    assert.equal(err.code, 'DOCS_NEED_REAUTH');
    assert.equal(err.reason, 'NEED_REAUTH');
    assert.match(err.message, /设置 → 云文档/);
    assert.match(err.message, /重新授权/);
    return true;
  });
  assert.equal(calls, 0);
});

test('站点或应用切换后给出重新授权引导，不沿用旧站点的 token', async () => {
  let calls = 0;
  const broker = createTokenBroker({
    store: memoryStore(grant({ site: 'http://site-a', appId: 'app-a' })),
    site: 'http://site-b',
    appId: 'app-b',
    oauth: { async refresh() { calls += 1; } },
  });
  await assert.rejects(() => broker.getAccessToken(), (err) => {
    assert.equal(err.code, 'DOCS_NEED_REAUTH');
    assert.equal(err.reason, 'NEED_REAUTH');
    assert.match(err.message, /当前网络的云文档站点未授权/);
    assert.match(err.message, /设置 → 云文档/);
    assert.match(err.message, /重新授权/);
    return true;
  });
  assert.equal(calls, 0);
  assert.equal((await broker.status()).state, 'expired');
});

test('status() 只吐状态不吐 token', async () => {
  const broker = createTokenBroker({
    store: memoryStore(grant({ userId: 'u1', userName: '张三' })),
    oauth: { async refresh() { throw new Error('n/a'); } },
  });
  const status = await broker.status();
  assert.equal(status.connected, true);
  assert.equal(status.userName, '张三');
  assert.equal(JSON.stringify(status).includes('at-old'), false);
});

test('断开只删本地记录', async () => {
  const store = memoryStore(grant());
  const broker = createTokenBroker({ store, oauth: { async refresh() {} } });
  await broker.disconnect();
  assert.equal(store.peek(), undefined);
  const status = await broker.status();
  assert.equal(status.connected, false);
});
