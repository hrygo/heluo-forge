import assert from 'node:assert/strict';
import test from 'node:test';

import { createWorkbenchService } from '../src/service.mjs';
import {
  createDopOidcExchanger,
  DOP_OIDC_EXCHANGE_PATH,
} from '../src/shared/dop-oidc-exchange.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';

function jsonResp(status, payload, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (k) => {
        const lower = String(k).toLowerCase();
        if (lower === 'content-type') return headers['content-type'] ?? 'application/json';
        return headers[lower] ?? null;
      },
    },
    text: async () => JSON.stringify(payload),
  };
}

test('dop-oidc-exchange: 使用 Bearer IAM 令牌换取短期 DOP 令牌、按 sessionKey 缓存并并发单飞去重', async () => {
  let exchangeCalls = 0;
  let capturedAuthHeader = '';
  let capturedMethod = '';
  let nowMs = 1_700_000_000_000;
  const logs = [];

  const exchanger = createDopOidcExchanger({
    apiBaseUrl: 'https://dop.corp.example',
    requestTimeoutMs: 5000,
    getIamToken: async () => 'iam-oidc-secret-token-123',
    now: () => nowMs,
    logger: (event, fields) => logs.push({ event, fields }),
    fetchImpl: async (url, init) => {
      assert.equal(url, `https://dop.corp.example${DOP_OIDC_EXCHANGE_PATH}`);
      capturedMethod = init.method;
      capturedAuthHeader = init.headers.authorization;
      exchangeCalls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return jsonResp(200, {
        token: `dop-session-uuid-${exchangeCalls}`,
        loginCode: '000001',
        expiresIn: 18000,
        mode: 'oidc',
      });
    },
  });

  // 并发 3 路同 sessionKey 应合并为 1 次换票
  const [t1, t2, t3] = await Promise.all([
    exchanger.resolveDopToken({ sessionKey: 'iam:000001' }),
    exchanger.resolveDopToken({ sessionKey: 'iam:000001' }),
    exchanger.resolveDopToken({ sessionKey: 'iam:000001' }),
  ]);
  assert.equal(exchangeCalls, 1);
  assert.equal(capturedMethod, 'POST');
  assert.equal(capturedAuthHeader, 'Bearer iam-oidc-secret-token-123');
  assert.equal(t1, 'dop-session-uuid-1');
  assert.equal(t2, 'dop-session-uuid-1');
  assert.equal(t3, 'dop-session-uuid-1');

  // 日志严禁包含任何令牌原文
  const serializedLogs = JSON.stringify(logs);
  assert.equal(serializedLogs.includes('iam-oidc-secret-token-123'), false);
  assert.equal(serializedLogs.includes('dop-session-uuid-1'), false);

  // 未过期前命中内存缓存
  nowMs += 60 * 60 * 1000;
  const cached = await exchanger.resolveDopToken({ sessionKey: 'iam:000001' });
  assert.equal(cached, 'dop-session-uuid-1');
  assert.equal(exchangeCalls, 1);

  // forceRefresh 强制失效并重新换票
  const refreshed = await exchanger.resolveDopToken({ sessionKey: 'iam:000001', forceRefresh: true });
  assert.equal(refreshed, 'dop-session-uuid-2');
  assert.equal(exchangeCalls, 2);

  // 过期后重新换票（18000s - 60s margin = 17940s）
  nowMs += 18000 * 1000;
  const afterExpire = await exchanger.resolveDopToken({ sessionKey: 'iam:000001' });
  assert.equal(afterExpire, 'dop-session-uuid-3');
  assert.equal(exchangeCalls, 3);

  exchanger.dispose();
});

test('dop-oidc-exchange: 401/403 严格失败不回退，401 若 IAM 刷出新令牌自动重试一次，404 兼容回退', async () => {
  let ex401FetchCount = 0;
  const ex401 = createDopOidcExchanger({
    apiBaseUrl: 'https://dop.corp.example',
    getIamToken: async () => 'iam-expired',
    fetchImpl: async () => {
      ex401FetchCount += 1;
      return jsonResp(401, { error: 'expired_accessToken' });
    },
  });
  await assert.rejects(
    () => ex401.resolveDopToken({ sessionKey: 'iam:u1' }),
    (err) => err.code === ERROR_CODES.UNAUTHORIZED && err.httpStatus === 401,
  );
  assert.equal(ex401FetchCount, 1, 'IAM 未刷新出新令牌时不应重复发第二次 401 请求');

  let iamCall = 0;
  const ex401Retry = createDopOidcExchanger({
    apiBaseUrl: 'https://dop.corp.example',
    getIamToken: async () => {
      iamCall += 1;
      return iamCall === 1 ? 'iam-stale-1' : 'iam-fresh-2';
    },
    fetchImpl: async (_url, init) => {
      if (init.headers.authorization === 'Bearer iam-stale-1') {
        return jsonResp(401, { error: 'expired_accessToken' });
      }
      return jsonResp(200, { token: 'dop-fresh-after-retry', loginCode: '000001', expiresIn: 18000, mode: 'oidc' });
    },
  });
  assert.equal(await ex401Retry.resolveDopToken({ sessionKey: 'iam:u1-retry' }), 'dop-fresh-after-retry');
  assert.equal(iamCall, 2);

  const ex403 = createDopOidcExchanger({
    apiBaseUrl: 'https://dop.corp.example',
    getIamToken: async () => 'iam-blocked',
    fetchImpl: async () => jsonResp(403, { error: 'user_blocked' }),
  });
  await assert.rejects(
    () => ex403.resolveDopToken({ sessionKey: 'iam:u2' }),
    (err) => err.code === ERROR_CODES.UPSTREAM_AUTH_DENIED && err.httpStatus === 403,
  );

  let count404 = 0;
  const ex404 = createDopOidcExchanger({
    apiBaseUrl: 'https://dop.corp.example',
    getIamToken: async () => 'iam-fallback-token',
    fetchImpl: async () => {
      count404 += 1;
      return jsonResp(404, { error: 'Not Found' });
    },
  });
  assert.equal(await ex404.resolveDopToken({ sessionKey: 'iam:u3' }), 'iam-fallback-token');
  // 同一实例记为不支持后不再重复打 404
  assert.equal(await ex404.resolveDopToken({ sessionKey: 'iam:u3' }), 'iam-fallback-token');
  assert.equal(count404, 1);
});

test('session-runtime 集成: 工作台自动换票访问 myProfile，遇 403 自动重换一次，切账号清空旧票', async () => {
  let subject = '000001';
  let exchangeRound = 0;
  let staleRejectedOnce = false;
  const profileAuthHeaders = [];

  const svc = createWorkbenchService({
    config: { enabled: true, apiBaseUrl: 'https://dop.corp.example', authMode: 'iam', requestTimeoutMs: 5000 },
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { issuer: 'https://iam.corp.example', subject } }),
      getAccessToken: async () => `iam-tok-${subject}`,
    }),
    fetchImpl: async (url, init) => {
      const target = String(url);
      if (target.endsWith(DOP_OIDC_EXCHANGE_PATH)) {
        assert.equal(init.headers.authorization, `Bearer iam-tok-${subject}`);
        exchangeRound += 1;
        return jsonResp(200, {
          token: `dop-tok-${subject}-r${exchangeRound}`,
          loginCode: subject,
          expiresIn: 18000,
          mode: 'oidc',
        });
      }
      if (target.includes('/uam/api/user/myProfile')) {
        const auth = init.headers.authorization;
        profileAuthHeaders.push(auth);
        if (auth === 'dop-tok-000001-r1' && !staleRejectedOnce) {
          staleRejectedOnce = true;
          return jsonResp(403, { error: 'Access Denied' });
        }
        return jsonResp(200, { loginCode: subject, name: `员工-${subject}` });
      }
      return jsonResp(200, {});
    },
  });

  // 首次访问：r1 换出后遭遇模拟 403 -> 自动 forceRefresh 重换 r2 -> myProfile 成功
  const boot1 = await svc.getBootstrap();
  assert.equal(boot1.ready, true);
  assert.equal(boot1.profile.loginCode, '000001');
  assert.deepEqual(profileAuthHeaders, ['dop-tok-000001-r1', 'dop-tok-000001-r2']);
  assert.equal(exchangeRound, 2);

  // 切换企业账号：旧账号缓存清空，为新账号重新换票
  subject = '000002';
  const boot2 = await svc.getBootstrap();
  assert.equal(boot2.ready, true);
  assert.equal(boot2.profile.loginCode, '000002');
  assert.equal(profileAuthHeaders[2], 'dop-tok-000002-r3');
  assert.equal(exchangeRound, 3);

  svc.dispose();
});
