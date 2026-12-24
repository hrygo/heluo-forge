// Issue #1192 回归：桌面壳是唯一登录形态。
//
// 这些用例固定迁移后的宿主侧行为：
// - 不设 HELUO_IAM_DESKTOP 时插件照常装配，ctx.iam 照常提供，登录视图恒为桌面形态；
//   sign-in 路由无条件要求 `x-forge-iam-desktop: 1`，壳外 openTrusted 恒不可用。
// - 旧记录键 `heluo-iam/session` 不再被读取；同一份授权写到桌面键即恢复登录。
// - 授权记录任何配置下都不写 idToken；旧记录携带的 idToken 可读，刷新后不再保留。
// - 退出结果与退出接口响应都不含 RP 登出地址（logoutUrl）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { apply } from '../src/index.mjs';
import { validateConfig } from '../src/config.mjs';
import { createGrantStore, DESKTOP_GRANT_KEY } from '../src/store.mjs';
import { createIamService } from './support/trusted-service.mjs';
import { MemoryCredentials } from './support/memory-credentials.mjs';
import { startMockOidc } from './support/mock-oidc.mjs';

const CALLBACK_ORIGIN = 'http://127.0.0.1:4567';

function configFor(mock, overrides = {}) {
  return validateConfig({
    ...mock.endpoints,
    clientId: mock.clientId,
    gatewayResource: 'https://gateway.corp.example',
    redirectUri: `${CALLBACK_ORIGIN}/iam/callback`,
    refreshSkewSeconds: 60,
    attemptTimeoutSeconds: 30,
    httpTimeoutMs: 5000,
    ...overrides,
  }).value;
}

async function authorize(service) {
  const started = await service.startSignIn();
  assert.equal(started.view.state, 'authenticating');
  const response = await fetch(started.authorizationUrl, { redirect: 'manual' });
  assert.equal(response.status, 302);
  return { started, location: response.headers.get('location') };
}

function grantPayload(mock) {
  return {
    version: 1, issuer: mock.issuer, subject: 'E1001', clientId: mock.clientId,
    resource: 'https://gateway.corp.example',
    scope: 'openid', obtainedAt: '2030-01-01T00:00:00.000Z', refreshToken: 'stored-refresh',
    accessToken: 'stored-access', accessExpiresAt: '2099-01-01T00:00:00.000Z',
    sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'),
  };
}

/** Minimal Cordis-style Host: provides the rows apply() injects, registers routes. */
function hostHarness(config, { credentials } = {}) {
  const store = credentials ?? new MemoryCredentials();
  const trust = { verify: (candidate) => candidate === store, adapter: () => { throw new Error('no gateway adapter in this fixture'); } };
  const registered = [];
  const provided = {
    credentials: store,
    'iam-atomic-store': trust,
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    'connection.authentication': {},
    webServer: {
      getOrigin: () => CALLBACK_ORIGIN,
      register(route) { registered.push(route); return () => {}; },
    },
  };
  const ctx = {
    get: (name) => provided[name],
    provide(name, value) { provided[name] = value; return () => { delete provided[name]; }; },
    effect(fn) { return fn(); },
    inject(names, fn) {
      if (!names.every((name) => provided[name] !== undefined)) return () => {};
      return fn(provided);
    },
  };
  const dispose = apply(ctx, config, { env: {} });
  const handler = registered.find((route) => route.kind === 'prefix').handler;
  return { service: provided.iam, handler, dispose };
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function request(handler, base, path, { method = 'GET', headers = {} } = {}) {
  const server = createServer((req, res) => { handler(req, res).catch(() => res.destroy()); });
  const url = await listen(server);
  try {
    const response = await fetch(`${url}${path}`, { method, headers, signal: AbortSignal.timeout(10000) });
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const MUTATION_HEADERS = { 'content-type': 'application/json', 'x-forge-iam-request': '1' };

test('apply without HELUO_IAM_DESKTOP keeps ctx.iam, forces the desktop presentation and gates sign-in', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const app = hostHarness(configFor(mock));
  t.after(() => app.dispose());

  // ctx.iam is provided exactly as before; only the login form is fixed now.
  assert.equal(typeof app.service.startSignIn, 'function');
  assert.equal(typeof app.service.openTrusted, 'function');

  // The desktop shell is the only login presentation, also outside the shell env.
  const view = app.service.getView();
  assert.equal(view.loginPresentation, 'desktop');

  // Without the desktop request header the route refuses before any attempt.
  const refused = await request(app.handler, undefined, '/api/forge-iam/sign-in', { method: 'POST', headers: MUTATION_HEADERS });
  assert.equal(refused.status, 403);
  assert.equal(refused.body?.error?.code, 'IAM_DESKTOP_PRESENTATION_REQUIRED');
  assert.equal(app.service.getView().state, 'signed-out', 'no sign-in attempt may start');

  // With the header the same request enters the normal attempt.
  const started = await request(app.handler, undefined, '/api/forge-iam/sign-in',
    { method: 'POST', headers: { ...MUTATION_HEADERS, 'x-forge-iam-desktop': '1' } });
  assert.equal(started.status, 200);
  assert.equal(typeof started.body.authorizationUrl, 'string');
  // Every attempt carries the deadline the desktop login window reads.
  assert.equal(typeof started.body.attemptExpiresAt, 'number');
  assert.equal(app.service.getView().state, 'authenticating');
  const callback = await fetch(started.body.authorizationUrl, { redirect: 'manual' });
  assert.equal(callback.status, 302);
  assert.equal((await app.service.handleCallback(callback.headers.get('location'))).state, 'ready');

  // Outside the desktop shell the trusted-open channel is always refused.
  await assert.rejects(
    () => app.service.openTrusted({ pluginId: 'fixture-plugin', url: 'https://docs.corp.example/guide' }),
    (error) => error.code === 'IAM_TRUSTED_OPEN_UNAVAILABLE',
  );

  // The route-level sign-out answer carries no RP logout address either.
  const exit = await request(app.handler, undefined, '/api/forge-iam/sign-out', { method: 'POST', headers: MUTATION_HEADERS });
  assert.equal(exit.status, 200);
  assert.equal('logoutUrl' in exit.body, false);
  assert.equal(exit.body.view.state, 'signed-out');
});

test('a valid grant under the retired key is not a session; the same grant under the desktop key is', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const payload = grantPayload(mock);
  await credentials.modifyRecord('heluo-iam/session', () => ({ kind: 'grant', payload }));

  const legacyHost = createIamService(configFor(mock), { credentials });
  t.after(() => legacyHost.dispose());
  // The retired key is not read: the Host stays signed out despite a valid grant there.
  const before = await legacyHost.hydrate();
  assert.equal(before.state, 'signed-out');
  assert.equal(before.principal, null);
  assert.deepEqual(await credentials.readRecord('heluo-iam/session'), { kind: 'grant', payload });

  // The identical grant under the desktop key keeps the person signed in after the upgrade.
  await createGrantStore(credentials).write(payload);
  const upgraded = createIamService(configFor(mock), { credentials });
  t.after(() => upgraded.dispose());
  const after = await upgraded.hydrate();
  assert.equal(after.state, 'ready');
  assert.equal(after.principal, 'E1001');
  // The legacy record is still never read or rewritten by the upgraded Host.
  assert.deepEqual(await credentials.readRecord('heluo-iam/session'), { kind: 'grant', payload });
});

test('authorization records never gain an idToken; a legacy record with one stays readable and drops it on refresh', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  // A fresh login writes no idToken under either config shape.
  for (const config of [
    configFor(mock),
    configFor(mock, { discoveryUrl: `${mock.issuer}/.well-known/openid-configuration`,
      issuer: undefined, authorizationEndpoint: undefined, tokenEndpoint: undefined, jwksUri: undefined }),
  ]) {
    const credentials = new MemoryCredentials();
    const service = createIamService(config, { credentials });
    t.after(() => service.dispose());
    const { location } = await authorize(service);
    assert.equal((await service.handleCallback(location)).state, 'ready');
    const record = await credentials.readRecord(DESKTOP_GRANT_KEY);
    assert.equal(record.kind, 'grant');
    assert.equal(Object.hasOwn(record.payload, 'idToken'), false);
  }

  // A pre-upgrade record carrying an idToken still hydrates as the same session.
  // The login above issued the tokens the mock will accept for the refresh.
  const credentials = new MemoryCredentials();
  const login = createIamService(configFor(mock), { credentials });
  t.after(() => login.dispose());
  const { location } = await authorize(login);
  await login.handleCallback(location);
  // Rewrite the stored grant into the pre-upgrade shape: idToken present, access
  // token near expiry so the next resolveToken must refresh.
  await createGrantStore(credentials).mutate((grant) => ({
    ...grant,
    idToken: 'legacy-id-token',
    accessExpiresAt: new Date(Date.now() + 1000).toISOString(),
  }));
  const service = createIamService(configFor(mock, { refreshSkewSeconds: 7200 }), { credentials });
  t.after(() => service.dispose());
  const view = await service.hydrate();
  assert.equal(view.state, 'ready');
  assert.equal(view.principal, 'E1001');

  // Refresh rotates the tokens and the stored record no longer keeps the idToken.
  const token = await service.resolveToken();
  assert.notEqual(token, 'access-1');
  const refreshed = (await credentials.readRecord(DESKTOP_GRANT_KEY)).payload;
  assert.equal(Object.hasOwn(refreshed, 'idToken'), false);
  assert.equal(refreshed.accessToken, token);
});

test('sign-out results and route answers carry no logoutUrl', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  t.after(() => service.dispose());
  const { location } = await authorize(service);
  await service.handleCallback(location);

  const result = await service.signOut();
  assert.equal(result.revocation, 'ok');
  assert.equal(result.view.state, 'signed-out');
  assert.equal('logoutUrl' in result, false);
});
