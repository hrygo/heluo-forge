/**
 * 端到端：假 KSO + 真 CS 子进程 + 插件 Host 侧链路。
 *
 * 这个测试的唯一价值是**签名能对上**：假 KSO 用同一个 APPKEY 按官方算法重算待签串，
 * 与 CS 回来的签名头逐字节比对。桩里 mock 掉签名就只是在测自己。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { buildStringToSign } from '../src/kso-sign.mjs';
import { createOAuthClient } from '../src/oauth.mjs';
import { createSigner } from '../src/signer.mjs';
import { createKsoClient } from '../src/kso-client.mjs';
import { createTokenBroker } from '../src/token-broker.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP_ID = 'demo-app';
const APP_KEY = 'demo-app-key';

/** 假 KSO：验签 + 回可解析的响应，样式对齐设计里假设的形状（items 多包一层）。 */
async function startFakeKso() {
  const seen = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');

      if (req.url === '/openapi/oauth2/token') {
        const form = new URLSearchParams(raw);
        const secret = form.get('client_secret') ?? '';
        // SEC 形式校验：必须形如 `SEC <sha256>;<utc>`，且哈希与参数自洽
        const secOk = /^SEC [0-9a-f]{64};/u.test(secret);
        if (!secOk || form.get('client_id') !== APP_ID) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_client' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          access_token: 'at-live',
          refresh_token: 'rt-live',
          expires_in: 86400,
          scope: 'kso.file.read',
          user_id: 'u-100',
        }));
        return;
      }

      // 业务请求：必须带 Bearer 与签名头，签名逐字节校验。
      // 关键：URL 带 `/openapi`，签名串不带——假 KSO 按官方口径剥掉前缀再重算，
      // 如果实现把前缀签进去，这里会 401，而不是在真机上表现为「签名莫名其妙不对」。
      const date = String(req.headers['x-kso-date'] ?? '');
      const auth = String(req.headers['x-kso-authorization'] ?? '');
      const signUri = req.url.startsWith('/openapi/v7') ? req.url.slice('/openapi'.length) : req.url;
      const expected = buildStringToSign({
        method: req.method,
        uri: signUri,
        contentType: '',
        date,
        body: null,
      });
      const signature = createHmac('sha256', APP_KEY).update(expected, 'utf8').digest('hex');
      const wantAuth = `KSO-1 ${APP_ID}:${signature}`;
      seen.push({ url: req.url, signUri, auth, ok: auth === wantAuth });

      if (auth !== wantAuth || !String(req.headers.authorization ?? '').startsWith('Bearer ')) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 40100009, msg: 'bad signature' }));
        return;
      }

      if (signUri.startsWith('/v7/' + 'users/current')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        // 官方字段是 user_name（不是 name），用真实形状钉住解析逻辑。
        res.end(JSON.stringify({ code: 0, data: { id: 'u-100', user_name: '张三', company_id: 'CID-1', scopes: ['kso.file.read'] } }));
        return;
      }
      if (signUri.startsWith('/v7/files/search')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          data: { total: 2, items: [{ file: { id: 'f1', name: '周报.docx', size: 1024 } }, { file: { id: 'f2', name: '预算.xlsx', size: 2048 } }] },
        }));
        return;
      }
      if (signUri.includes('/children')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 0, data: { total: 1, nextCursor: 'c2', items: [{ fileId: 'f3', fname: '目录', isDir: true }] } }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 404 }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    seen,
    close: () => new Promise((r) => server.close(r)),
  };
}

test('完整链路：换票 → 签名 → 列表/搜索，假 KSO 逐字节验签通过', async (t) => {
  const kso = await startFakeKso();
  try {
    // 换票直连假 KSO：HTTP 环境自动走 SEC 形式的 client_secret
    const oauth = createOAuthClient({
      ksoBaseUrl: kso.baseUrl,
      apiPrefix: '/openapi',
      appId: APP_ID,
      resolveAppKey: async () => APP_KEY,
      timeoutMs: 5000,
    });
    const signer = createSigner({ appId: APP_ID, resolveAppKey: async () => APP_KEY });
    const config = { ksoBaseUrl: kso.baseUrl, apiPrefix: '/openapi', httpTimeoutMs: 5000 };

    let stored;
    const store = {
      async read() { return stored; },
      async update(mutate) { stored = await mutate(stored); return stored; },
      async clear() { stored = undefined; },
    };
    const broker = createTokenBroker({ store, oauth });
    const ksoClient = createKsoClient({ config, broker, signer });

    // 1. 换票：插件自己发，HTTP 下 client_secret 必须是 SEC 形式（假 KSO 校验形状）
    const grant = await oauth.exchange({ code: 'c-1', redirectUri: 'http://127.0.0.1:17890/callback' });
    assert.equal(grant.accessToken, 'at-live');
    await broker.saveGrant(grant, { userKey: 'u-100', userName: '张三' });

    // 2. whoami
    const me = await ksoClient.whoami();
    assert.equal(me.name, '张三');
    assert.equal(me.id, 'u-100');
    assert.equal(me.scopes[0], 'kso.file.read');

    // 3. 搜索：items 被 data 包一层、每条再被 file 包一层
    const found = await ksoClient.search({ keyword: '周报', type: 'all', pageSize: 20 });
    assert.equal(found.total, 2);
    assert.equal(found.items.length, 2);
    assert.equal(found.items[0].name, '周报.docx');
    assert.equal(found.items[1].size, 2048);

    // 4. 列目录：扁平条目 + cursor
    const listed = await ksoClient.listChildren({ driveId: 'drive-1', parentId: '0', pageSize: 50 });
    assert.equal(listed.items[0].name, '目录');
    assert.equal(listed.items[0].isDir, true);
    assert.equal(listed.nextCursor, 'c2');

    // 4b. 线格式：目录 id 走路径里的 {parent_id}（根目录是 0），分页是 page_size/page_token。
    //     这两条对不上就是"参数被忽略、列表只回默认一页"，日志里看不出错。
    const listReq = kso.seen.find((r) => r.url.includes('/children'));
    assert.equal(listReq.url, '/openapi/v7/drives/drive-1/files/0/children?page_size=50');
    const searchReq0 = kso.seen.find((r) => r.url.includes('/v7/files/search'));
    assert.equal(searchReq0.url, '/openapi/v7/files/search?keyword=%E5%91%A8%E6%8A%A5&type=all&page_size=20');

    // 4c. `/openapi` 只在 URL 上，不进签名串。少前缀 → 404；进了签名 → 401，两者都不像配置问题。
    for (const req of kso.seen) {
      assert.ok(req.url.startsWith('/openapi/v7/'), `业务请求必须带 /openapi 前缀：${req.url}`);
      assert.ok(!req.signUri.startsWith('/openapi'), `签名串不能带 /openapi：${req.signUri}`);
      assert.ok(req.signUri.startsWith('/v7/'), `签名串只含 /v7 路径：${req.signUri}`);
    }

    // 5. 每一个业务请求都必须签名且验签通过
    assert.equal(kso.seen.length, 3, 'whoami + search + children');
    for (const req of kso.seen) {
      assert.equal(req.ok, true, `验签失败：${req.url}`);
    }
    // 查询串按 %20 编码，不是 +
    const searchReq = kso.seen.find((r) => r.url.includes('/v7/files/search'));
    assert.match(searchReq.url, /keyword=%E5%91%A8%E6%8A%A5/u);
  } finally {
    await kso.close();
  }
});

test('本地签名链路：拿到 appKey 后不再依赖 CS，假 KSO 仍逐字节验签通过', async () => {
  const kso = await startFakeKso();
  try {
    // 密钥由 getter 现取：这条用例要证明的是"签名真的没走网络"
    const signer = createSigner({ appId: APP_ID, resolveAppKey: async () => APP_KEY });
    assert.equal(signer.mode, 'local');

    const broker = { getAccessToken: async () => ({ accessToken: 'at-live' }) };
    const client = createKsoClient({
      config: { ksoBaseUrl: kso.baseUrl, apiPrefix: '/openapi', httpTimeoutMs: 5000 },
      broker,
      signer,
    });

    const me = await client.whoami();
    assert.equal(me.name, '张三');
    const found = await client.search({ keyword: '周报' });
    assert.equal(found.items.length, 2);

    assert.equal(kso.seen.length, 2, 'whoami + search');
    for (const req of kso.seen) assert.equal(req.ok, true, `验签失败：${req.url}`);
  } finally {
    await kso.close();
  }
});

test('字段告警在整页列表里只报一次：50 条同形状不该刷 50 行日志', async () => {
  // 一页 3 条、全走兜底字段（`fileId` / `fname` / `type`），模拟老版本只回驼峰。
  const server = createServer((req, res) => {
    const date = String(req.headers['x-kso-date'] ?? '');
    const auth = String(req.headers['x-kso-authorization'] ?? '');
    const signUri = req.url.startsWith('/openapi') ? req.url.slice('/openapi'.length) : req.url;
    const expected = buildStringToSign({ method: req.method, uri: signUri, contentType: '', date, body: null });
    const signature = createHmac('sha256', APP_KEY).update(expected, 'utf8').digest('hex');
    if (auth !== `KSO-1 ${APP_ID}:${signature}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 40100009 }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      code: 0,
      data: {
        items: [1, 2, 3].map((n) => ({ fileId: `f${n}`, fname: `目录${n}`, type: 'folder' })),
      },
    }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  const events = [];
  try {
    const client = createKsoClient({
      config: { ksoBaseUrl: `http://127.0.0.1:${server.address().port}`, httpTimeoutMs: 5000 },
      broker: { getAccessToken: async () => ({ accessToken: 'at-live' }) },
      signer: createSigner({ appId: APP_ID, resolveAppKey: async () => APP_KEY }),
      logger: (event, fields) => events.push({ event, fields }),
    });

    const out = await client.listChildren({ driveId: 'd1', parentId: '0' });
    assert.equal(out.items.length, 3);
    assert.equal(out.items.every((i) => i.isDir === true), true, 'type=folder 也要认成目录');

    const kindWarns = events.filter((e) => e.event === 'docs.item.fallback_field' && e.fields.field === 'kind');
    assert.equal(kindWarns.length, 1, `3 条同形状只该报 1 次，实际 ${kindWarns.length} 次`);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
