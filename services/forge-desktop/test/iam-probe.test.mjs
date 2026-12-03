import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { probeIam, readDiagnosisTarget } from '../src/iam-probe.mjs';

function fakeSocket({ event = 'connect', error } = {}) {
  return () => {
    const socket = new EventEmitter();
    socket.destroyed = false;
    socket.destroy = () => {
      socket.destroyed = true;
    };
    // Dispatch once the probe has installed its listeners.
    queueMicrotask(() => {
      if (event === 'error') socket.emit('error', error ?? new Error('connect failed'));
      else socket.emit(event);
    });
    return socket;
  };
}

test('readDiagnosisTarget reads the configured endpoint from a Discovery failure', () => {
  assert.deepEqual(readDiagnosisTarget({
    reason: 'init: 读取 IAM Discovery 失败（fetch failed）：https://iam.corp.example/oidc/.well-known/openid-configuration',
  }), { url: 'https://iam.corp.example/oidc/.well-known/openid-configuration' });
  assert.deepEqual(readDiagnosisTarget({
    reason: 'init: IAM Discovery 返回 HTTP 503：http://iam.corp.example:8080/oidc/.well-known/openid-configuration',
  }), { url: 'http://iam.corp.example:8080/oidc/.well-known/openid-configuration' });
});

test('readDiagnosisTarget rejects missing, unsupported, or credential-bearing endpoints', () => {
  assert.equal(readDiagnosisTarget(), null);
  assert.equal(readDiagnosisTarget({ reason: 'init: 没有网址的失败原因' }), null);
  assert.equal(readDiagnosisTarget({ reason: 'init: 读取 IAM Discovery 失败（unsupported URL）：file:///example' }), null);
  const withUserinfo = ['https://', 'demo', ':value', '@iam.corp.example/.well-known/openid-configuration'].join('');
  assert.equal(readDiagnosisTarget({ reason: `init: 读取 IAM Discovery 失败（invalid URL）：${withUserinfo}` }), null);
});

test('probeIam: DNS failure marks tcp/http as skipped and returns DNS hint', async () => {
  let tcpCalled = false;
  let fetchCalled = false;
  const result = await probeIam('https://iam.corp.example/oidc/.well-known/openid-configuration', {
    now: () => new Date('2026-12-03T02:00:00.000Z'),
    lookup: async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND iam.corp.example'), { code: 'ENOTFOUND' });
    },
    connect: () => {
      tcpCalled = true;
      return fakeSocket()({});
    },
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error('should not fetch');
    },
  });
  assert.equal(tcpCalled, false);
  assert.equal(fetchCalled, false);
  assert.equal(result.at, '2026-12-03T02:00:00.000Z');
  assert.equal(result.target, 'https://iam.corp.example/oidc/.well-known/openid-configuration');
  assert.equal(result.verdict, 'dns');
  assert.equal(result.hint, '本机解析不到 IAM 域名，请连接企业网络或 VPN 后重试。');
  assert.deepEqual(result.checks, [
    { id: 'dns', label: '域名解析', status: 'fail', detail: 'ENOTFOUND' },
    { id: 'tcp', label: '端口连通', status: 'skipped', detail: '' },
    { id: 'http', label: 'IAM 服务响应', status: 'skipped', detail: '' },
  ]);
});

test('probeIam: TCP ECONNREFUSED returns admin hint and skips HTTP', async () => {
  let fetchCalled = false;
  const result = await probeIam('http://iam.corp.example:8080/oidc/.well-known/openid-configuration', {
    lookup: async () => [{ address: '192.0.2.10', family: 4 }],
    connect: fakeSocket({ event: 'error', error: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }),
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error('should not fetch');
    },
  });
  assert.equal(fetchCalled, false);
  assert.equal(result.verdict, 'tcp');
  assert.equal(result.hint, 'IAM 端口拒绝连接，服务可能未运行，请联系管理员。');
  assert.deepEqual(result.checks, [
    { id: 'dns', label: '域名解析', status: 'ok', detail: '解析到 1 个地址' },
    { id: 'tcp', label: '端口连通', status: 'fail', detail: 'ECONNREFUSED' },
    { id: 'http', label: 'IAM 服务响应', status: 'skipped', detail: '' },
  ]);
});

test('probeIam: TCP timeout returns network/VPN hint', async () => {
  const result = await probeIam('https://iam.corp.example/.well-known/openid-configuration', {
    lookup: async () => [{ address: '192.0.2.10', family: 4 }, { address: '2001:db8::1', family: 6 }],
    connect: fakeSocket({ event: 'timeout' }),
  });
  assert.equal(result.verdict, 'tcp');
  assert.equal(result.hint, '网络不通，请确认企业网络、VPN 或代理已放行。');
  assert.equal(result.checks[0].detail, '解析到 2 个地址');
  assert.deepEqual(result.checks[1], { id: 'tcp', label: '端口连通', status: 'fail', detail: 'ETIMEDOUT' });
  assert.equal(result.checks[2].status, 'skipped');
});

test('probeIam: Discovery request rejects redirects and reports an HTTP failure', async () => {
  const url = 'https://iam.corp.example/.well-known/openid-configuration';
  const requests = [];
  const result = await probeIam(url, {
    lookup: async () => [{ address: '192.0.2.10', family: 4 }],
    connect: fakeSocket(),
    fetchImpl: async (target, { redirect }) => {
      requests.push({ target, redirect });
      throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
    },
  });
  assert.deepEqual(requests, [{ target: url, redirect: 'error' }]);
  assert.equal(result.verdict, 'http');
  assert.equal(result.checks[2].status, 'fail');
});

test('probeIam: HTTP non-2xx, socket close, and missing issuer return http verdict', async () => {
  const baseDeps = {
    lookup: async () => [{ address: '192.0.2.10', family: 4 }],
    connect: fakeSocket({ event: 'connect' }),
  };

  const status502 = await probeIam('https://iam.corp.example/.well-known/openid-configuration', {
    ...baseDeps,
    fetchImpl: async () => ({ ok: false, status: 502 }),
  });
  assert.equal(status502.verdict, 'http');
  assert.equal(status502.checks[2].detail, 'HTTP 502');
  assert.equal(status502.hint, 'IAM 有响应但 Discovery 异常，请复制诊断信息发给管理员。');

  const closed = await probeIam('https://iam.corp.example/.well-known/openid-configuration', {
    ...baseDeps,
    fetchImpl: async () => {
      throw Object.assign(new Error('fetch failed'), {
        cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
      });
    },
  });
  assert.equal(closed.verdict, 'http');
  assert.equal(closed.checks[2].detail, 'UND_ERR_SOCKET');

  const noIssuer = await probeIam('https://iam.corp.example/.well-known/openid-configuration', {
    ...baseDeps,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ authorization_endpoint: 'https://x' }) }),
  });
  assert.equal(noIssuer.verdict, 'http');
  assert.equal(noIssuer.checks[2].detail, 'Discovery 缺少 issuer');
});

test('probeIam: distinguishes a Discovery response body timeout from invalid JSON', async (t) => {
  const url = 'https://iam.corp.example/.well-known/openid-configuration';
  let controller = new AbortController();
  const bodyStarted = Promise.withResolvers();
  t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  const deps = {
    lookup: async () => [{ address: '192.0.2.10', family: 4 }],
    connect: fakeSocket(),
  };
  const pending = probeIam(url, {
    ...deps,
    fetchImpl: async (_url, { signal }) => ({
      ok: true,
      status: 200,
      json() {
        bodyStarted.resolve();
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    }),
  });
  await bodyStarted.promise;
  controller.abort(new DOMException('response deadline', 'TimeoutError'));
  const timedOut = await pending;
  assert.equal(timedOut.verdict, 'http');
  assert.equal(timedOut.checks[2].detail, 'Discovery 响应超时');

  controller = new AbortController();
  const invalid = await probeIam(url, {
    ...deps,
    fetchImpl: async () => new Response('{'),
  });
  assert.equal(invalid.verdict, 'http');
  assert.equal(invalid.checks[2].detail, 'Discovery 返回非合法 JSON');
});

test('probeIam: all three checks passing returns verdict ok and retry hint', async () => {
  const result = await probeIam('https://iam.corp.example/oidc/.well-known/openid-configuration?ignored=1', {
    now: () => new Date('2026-12-03T02:01:00.000Z'),
    lookup: async () => [{ address: '192.0.2.10', family: 4 }],
    connect: fakeSocket({ event: 'connect' }),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ issuer: 'https://iam.corp.example/oidc' }),
    }),
  });
  assert.deepEqual(result, {
    at: '2026-12-03T02:01:00.000Z',
    target: 'https://iam.corp.example/oidc/.well-known/openid-configuration',
    checks: [
      { id: 'dns', label: '域名解析', status: 'ok', detail: '解析到 1 个地址' },
      { id: 'tcp', label: '端口连通', status: 'ok', detail: 'iam.corp.example:443' },
      { id: 'http', label: 'IAM 服务响应', status: 'ok', detail: 'HTTP 200' },
    ],
    verdict: 'ok',
    hint: '现在可以访问 IAM，点击「重试企业配置」继续。',
  });
});
