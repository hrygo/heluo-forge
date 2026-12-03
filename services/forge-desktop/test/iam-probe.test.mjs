import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { CLIENT_SECRET_BINDING_PATH, CLIENT_SECRET_PATH } from '../src/first-run.mjs';
import { probeIam, readDiagnosisTarget } from '../src/iam-probe.mjs';

function temp(t, prefix = 'forge-iam-probe-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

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

test('readDiagnosisTarget prefers client-secret.json discoveryUrl over reason and never reads secret file', (t) => {
  const root = temp(t);
  const bindingPath = join(root, CLIENT_SECRET_BINDING_PATH);
  const secretPath = join(root, CLIENT_SECRET_PATH);
  mkdirSync(dirname(bindingPath), { recursive: true });
  writeFileSync(
    bindingPath,
    JSON.stringify({
      schema: 'heluo-client-secret/1',
      file: 'iam-client-secret.txt',
      discoveryUrl: 'https://iam.corp.example/oidc/.well-known/openid-configuration',
      issuer: 'https://other.corp.example/oidc',
    }),
  );
  // Put invalid content/marker in secret file; readDiagnosisTarget must not depend on or read it.
  writeFileSync(secretPath, 'SUPER_SECRET_DO_NOT_READ');
  assert.deepEqual(
    readDiagnosisTarget({
      directory: root,
      reason: 'init: 读取 IAM Discovery 失败（fetch failed）：https://fallback.corp.example/oidc/.well-known/openid-configuration',
    }),
    { url: 'https://iam.corp.example/oidc/.well-known/openid-configuration' },
  );
});

test('readDiagnosisTarget derives discovery URL from issuer when discoveryUrl is absent', (t) => {
  const root = temp(t);
  const bindingPath = join(root, CLIENT_SECRET_BINDING_PATH);
  mkdirSync(dirname(bindingPath), { recursive: true });
  writeFileSync(bindingPath, JSON.stringify({ issuer: 'https://iam.corp.example/esc-sso/oidc/' }));
  assert.deepEqual(readDiagnosisTarget({ directory: root }), {
    url: 'https://iam.corp.example/esc-sso/oidc/.well-known/openid-configuration',
  });
});

test('readDiagnosisTarget falls back to trailing URL in reason when binding is missing or unreadable', (t) => {
  const root = temp(t);
  assert.deepEqual(
    readDiagnosisTarget({
      directory: root,
      reason: 'init: 读取 IAM Discovery 失败（fetch failed）：https://iam-fallback.corp.example/oidc/.well-known/openid-configuration',
    }),
    { url: 'https://iam-fallback.corp.example/oidc/.well-known/openid-configuration' },
  );
  assert.equal(readDiagnosisTarget({ directory: root, reason: 'init: 无网址说明' }), null);
});

test('readDiagnosisTarget rejects non-http(s) URLs and URLs carrying userinfo', (t) => {
  const root = temp(t);
  const bindingPath = join(root, CLIENT_SECRET_BINDING_PATH);
  mkdirSync(dirname(bindingPath), { recursive: true });
  writeFileSync(bindingPath, JSON.stringify({ discoveryUrl: 'file:///etc/passwd' }));
  assert.equal(
    readDiagnosisTarget({
      directory: root,
      reason: 'init: 读取 IAM Discovery 失败：https://fallback.corp.example/oidc',
    }),
    null,
  );
  const withUserinfo = ['https://', 'demo', ':value', '@iam.corp.example/.well-known/openid-configuration'].join('');
  writeFileSync(bindingPath, JSON.stringify({ discoveryUrl: withUserinfo }));
  assert.equal(readDiagnosisTarget({ directory: root }), null);
  assert.equal(readDiagnosisTarget({ reason: `init: 失败：${withUserinfo}` }), null);
  assert.equal(readDiagnosisTarget({ reason: 'init: 失败：ftp://iam.corp.example/x' }), null);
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
