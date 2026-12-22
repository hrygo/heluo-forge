/**
 * 换票客户端的线格式与错误分支。
 *
 * CS 下线后这一跳直接面对 KSO，因此"发什么表单、怎么解读失败"没有第二道缓冲：
 * 一个字段名写错就是 `invalid_request`，一段错误映射写错就是让用户去查网络。
 *
 * 用本地假端点而不是桩掉 fetch：要钉的是**线上形状**（form-encoded、SEC 形式、
 * snake_case 键名），桩掉 fetch 就只在测自己。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

import { createOAuthClient, TOKEN_PATH } from '../src/oauth.mjs';
import { ksoDate } from '../src/kso-sign.mjs';

const APP_ID = 'AK-demo';
const APP_KEY = 'unit-key-demo';

/** 起一个只收换票请求的端点，把表单记下来。 */
async function withTokenEndpoint(handler, fn) {
  const seen = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const form = new URLSearchParams(raw);
      seen.push({
        url: req.url,
        contentType: req.headers['content-type'],
        form: Object.fromEntries(form),
      });
      handler(form, res);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`, seen);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function client(baseUrl, key = APP_KEY) {
  return createOAuthClient({
    ksoBaseUrl: baseUrl,
    apiPrefix: '/openapi',
    appId: APP_ID,
    resolveAppKey: async () => key,
    timeoutMs: 5000,
  });
}

test('换票打的是 /openapi/oauth2/token，表单是 form-encoded 且不带签名头', async () => {
  await withTokenEndpoint(
    (form, res) => json(res, 200, { access_token: 'at', refresh_token: 'rt', expires_in: 7200 }),
    async (baseUrl, seen) => {
      const out = await client(baseUrl).exchange({ code: 'C0DE', redirectUri: 'http://127.0.0.1:17890/callback' });

      assert.equal(seen.length, 1);
      assert.equal(seen[0].url, `/openapi${TOKEN_PATH}`);
      // 这个端点不认 KSO-1：用 JSON 会被判缺参数，而错误只有 invalid_request
      assert.match(seen[0].contentType, /application\/x-www-form-urlencoded/u);
      assert.equal(seen[0].form.grant_type, 'authorization_code');
      assert.equal(seen[0].form.code, 'C0DE');
      assert.equal(seen[0].form.redirect_uri, 'http://127.0.0.1:17890/callback');
      assert.equal(seen[0].form.client_id, APP_ID);
      assert.equal(out.accessToken, 'at');
      assert.equal(out.expiresIn, 7200);
    },
  );
});

test('HTTP 站点的 client_secret 必须是 SEC 形式（哈希可复算）', async () => {
  await withTokenEndpoint(
    (form, res) => json(res, 200, { access_token: 'at', refresh_token: 'rt', expires_in: 60 }),
    async (baseUrl, seen) => {
      await client(baseUrl).exchange({ code: 'C', redirectUri: 'http://127.0.0.1:17890/callback' });

      const secret = seen[0].form.client_secret;
      const m = /^SEC ([0-9a-f]{64});(.+)$/u.exec(secret);
      assert.ok(m, `HTTP 下必须是 SEC 形式，实际：${secret}`);
      const [, hex, utcTime] = m;
      const expect = createHash('sha256').update(`${APP_ID}:${APP_KEY}:${utcTime}`, 'utf8').digest('hex');
      assert.equal(hex, expect, '哈希必须与 client_id:client_secret:utc 自洽');
      // 形如 `Thu, 14 Dec 2026 07:20:00 GMT`：与服务端同一个格式，差一个字符就是无效凭证
      assert.match(utcTime, /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/u);
    },
  );
});

test('响应是 form-encoded 时也认（部分私有化实例如此）', async () => {
  await withTokenEndpoint(
    (form, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('access_token=at-form&refresh_token=rt-form&expires_in=3600&scope=kso.file.read');
    },
    async (baseUrl) => {
      const out = await client(baseUrl).exchange({ code: 'C', redirectUri: 'http://127.0.0.1:17890/callback' });
      assert.equal(out.accessToken, 'at-form');
      assert.equal(out.refreshToken, 'rt-form');
      assert.equal(out.expiresIn, 3600);
      assert.equal(out.scope, 'kso.file.read');
    },
  );
});

test('invalid_client → DOCS_KEY_MISMATCH：重试永远不会成功，文案指向换密钥', async () => {
  await withTokenEndpoint(
    (form, res) => json(res, 401, { error: 'invalid_client' }),
    async (baseUrl) => {
      await assert.rejects(
        () => client(baseUrl).exchange({ code: 'C', redirectUri: 'http://127.0.0.1:17890/callback' }),
        (err) => {
          assert.equal(err.code, 'DOCS_KEY_MISMATCH');
          assert.equal(err.reason, 'KEY_MISMATCH');
          assert.match(err.message, /APPKEY/u);
          return true;
        },
      );
    },
  );
});

test('invalid_grant → DOCS_NEED_REAUTH：code 用过了或过期了，只能重新授权', async () => {
  await withTokenEndpoint(
    (form, res) => json(res, 400, { error: 'invalid_grant' }),
    async (baseUrl) => {
      await assert.rejects(
        () => client(baseUrl).exchange({ code: 'C', redirectUri: 'http://127.0.0.1:17890/callback' }),
        (err) => {
          assert.equal(err.code, 'DOCS_NEED_REAUTH');
          assert.equal(err.reason, 'NEED_REAUTH');
          return true;
        },
      );
    },
  );
});

test('200 但缺 refresh_token 不能当成功——否则存下一条续不了期的记录', async () => {
  await withTokenEndpoint(
    (form, res) => json(res, 200, { access_token: 'at', expires_in: 7200 }),
    async (baseUrl) => {
      await assert.rejects(
        () => client(baseUrl).exchange({ code: 'C', redirectUri: 'http://127.0.0.1:17890/callback' }),
        (err) => {
          assert.equal(err.code, 'DOCS_OAUTH_BAD_RESPONSE');
          assert.equal(err.detail.hasRefresh, false);
          return true;
        },
      );
    },
  );
});

test('刷新只带 grant_type 与 refresh_token，不再需要 userKey', async () => {
  await withTokenEndpoint(
    (form, res) => json(res, 200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 7200 }),
    async (baseUrl, seen) => {
      const out = await client(baseUrl).refresh({ refreshToken: 'rt-old' });

      assert.equal(seen[0].form.grant_type, 'refresh_token');
      assert.equal(seen[0].form.refresh_token, 'rt-old');
      assert.equal(Object.prototype.hasOwnProperty.call(seen[0].form, 'user_key'), false);
      assert.equal(out.accessToken, 'at2');
      assert.equal(out.refreshToken, 'rt2');
    },
  );
});

test('缺密钥时一次网络都不发：报 DOCS_KEY_MISSING', async () => {
  await withTokenEndpoint(
    (form, res) => json(res, 200, { access_token: 'at', refresh_token: 'rt', expires_in: 60 }),
    async (baseUrl, seen) => {
      await assert.rejects(
        () => client(baseUrl, '').exchange({ code: 'C', redirectUri: 'http://127.0.0.1:17890/callback' }),
        (err) => {
          assert.equal(err.code, 'DOCS_KEY_MISSING');
          assert.match(err.message, /员工包/u);
          assert.match(err.message, /凭据库/u);
          return true;
        },
      );
      assert.equal(seen.length, 0, '没有密钥就不该打端点');
    },
  );
});

test('端点不存在时指向 apiPrefix，而不是报成授权失败', async () => {
  await withTokenEndpoint(
    (form, res) => json(res, 404, {}),
    async (baseUrl) => {
      await assert.rejects(
        () => client(baseUrl).exchange({ code: 'C', redirectUri: 'http://127.0.0.1:17890/callback' }),
        (err) => {
          assert.equal(err.code, 'DOCS_TOKEN_ENDPOINT_NOT_FOUND');
          assert.match(err.message, /apiPrefix/u);
          return true;
        },
      );
    },
  );
});

test('probe 只读本地：不回密钥值，只回在不在', async () => {
  const out = await client('http://kso.example.com').probe();
  assert.equal(out.keyPresent, true);
  assert.equal(out.sec, true, 'HTTP 站点应当标出 SEC 形式');
  assert.equal(JSON.stringify(out).includes(APP_KEY), false);

  const missing = await client('http://kso.example.com', '').probe();
  assert.equal(missing.keyPresent, false);
});

// ksoDate 与 SEC 用的是同一个格式化函数：两者若漂移，SEC 就是 10 秒内必然失效的凭证。
test('SEC 里的时间与 Kso-Date 同一格式', () => {
  assert.equal(ksoDate(new Date('2026-12-14T07:20:00Z')), 'Mon, 14 Dec 2026 07:20:00 GMT');
});
