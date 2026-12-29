import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { createGrantStore, DESKTOP_GRANT_KEY } from '../src/store.mjs';
import { refreshBaseId } from '../src/session-identity.mjs';
import { MemoryCredentials } from './support/memory-credentials.mjs';
import { startMockOidc } from './support/mock-oidc.mjs';
import { createIamService } from './support/trusted-service.mjs';

test('a real connect refusal restores the same grant and permits a later rotation', async (t) => {
  let posts = 0;
  const endpoint = createServer((request, response) => {
    posts++;
    request.resume();
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({
      access_token: 'rotated-access', refresh_token: 'rotated-refresh', token_type: 'Bearer', expires_in: 120,
    }));
  });
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  const { port } = endpoint.address();
  await new Promise((resolve) => endpoint.close(resolve));
  t.after(() => { if (endpoint.listening) return new Promise((resolve) => endpoint.close(resolve)); });
  const oidc = await startMockOidc();
  t.after(() => oidc.close());
  const credentials = new MemoryCredentials();
  const store = createGrantStore(credentials);
  const now = Date.now();
  const grant = {
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: oidc.issuer,
    subject: 'E1001', clientId: oidc.clientId, scope: 'openid',
    accessToken: 'original-access', refreshToken: 'original-refresh',
    obtainedAt: new Date(now).toISOString(), accessExpiresAt: new Date(now + 40_000).toISOString(),
    refreshExpiresAt: new Date(now + 100_000).toISOString(),
  };
  await store.write(grant);
  const config = { ...oidc.endpoints, tokenEndpoint: `http://127.0.0.1:${port}/token`, clientId: oidc.clientId,
    redirectUri: 'http://127.0.0.1:4567/iam/callback' };
  const service = createIamService(config, { credentials, now: () => now });
  const observer = createIamService(config, { credentials, now: () => now });
  const waiter = createIamService(config, { credentials, now: () => now });
  const restoreStarted = Promise.withResolvers();
  const resumeRestore = Promise.withResolvers();
  const modify = credentials.modifyRecord.bind(credentials);
  let mutations = 0;
  credentials.modifyRecord = async (...args) => {
    if (++mutations === 2) {
      restoreStarted.resolve();
      await resumeRestore.promise;
    }
    return modify(...args);
  };
  t.after(() => service.dispose());
  t.after(() => observer.dispose());
  t.after(() => waiter.dispose());
  t.after(() => resumeRestore.resolve());
  await service.hydrate();
  const refresh = service.getAccessToken();
  await Promise.race([restoreStarted.promise, refresh.then(() => assert.fail('restoration was not attempted'))]);
  assert.equal((await observer.hydrate()).error, 'IAM_REAUTH_REQUIRED');
  const waiting = waiter.getAccessToken();
  // The waiter reads the pending record before the owner restores it.
  await new Promise(resolve => setImmediate(resolve));
  resumeRestore.resolve();
  assert.equal(await refresh, grant.accessToken);
  assert.equal(await waiting, grant.accessToken);
  assert.equal((await observer.syncFromStore()).state, 'ready');
  assert.deepEqual((await store.read()).grant, grant);
  assert.equal(service.getView().state, 'ready');
  assert.equal(posts, 0);

  endpoint.listen(port, '127.0.0.1');
  await once(endpoint, 'listening');
  assert.equal(await service.getAccessToken(), 'rotated-access');
  assert.equal(posts, 1);
  assert.equal((await store.read()).grant.refreshOperation.state, 'complete');
});

test('an injected transport reporting a connect refusal cannot authorize restoring pending', async (t) => {
  const oidc = await startMockOidc();
  const credentials = new MemoryCredentials();
  const store = createGrantStore(credentials);
  const now = Date.now();
  await store.write({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: oidc.issuer,
    subject: 'E1001', clientId: oidc.clientId, scope: 'openid',
    accessToken: 'original-access', refreshToken: 'original-refresh',
    obtainedAt: new Date(now).toISOString(), accessExpiresAt: new Date(now + 40_000).toISOString(),
    refreshExpiresAt: new Date(now + 100_000).toISOString(),
  });
  let posts = 0;
  const service = createIamService({
    ...oidc.endpoints, clientId: oidc.clientId, redirectUri: 'http://127.0.0.1:4567/iam/callback',
  }, {
    credentials, now: () => now,
    async fetch(url, init) {
      if (url !== oidc.endpoints.tokenEndpoint) return fetch(url, init);
      posts++;
      const cause = Object.assign(new Error('synthetic socket failure'), { code: 'ECONNREFUSED', syscall: 'connect' });
      throw new TypeError('synthetic unverified transport failure', { cause });
    },
  });
  t.after(async () => { await service.dispose(); await oidc.close(); });
  await service.hydrate();
  await assert.rejects(service.getAccessToken(), { code: 'IAM_REAUTH_REQUIRED' });
  assert.equal((await store.read()).grant.refreshOperation.state, 'pending');
  assert.equal(posts, 1);
});

for (const expired of [false, true]) test(`an adopted rotation does not inherit the old token backoff (${expired ? 'expired' : 'valid'} access)`, async (t) => {
  const oidc = await startMockOidc({ accessTtl: 30 });
  const credentials = new MemoryCredentials();
  const store = createGrantStore(credentials);
  const time = Date.now();
  let keyRequests = 0;
  const posted = [];
  const original = {
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: oidc.issuer, subject: 'E1001', clientId: oidc.clientId,
    refreshToken: 'refresh-a', accessToken: 'access-a', scope: 'openid',
    obtainedAt: new Date(time).toISOString(), accessExpiresAt: new Date(time + 10_000).toISOString(),
    refreshExpiresAt: new Date(time + 120_000).toISOString(),
  };
  oidc.refreshTokens.set('refresh-a', { subject: 'E1001' });
  oidc.refreshTokens.set('refresh-b', { subject: 'E1001' });
  await store.write(original);
  const service = createIamService({ ...oidc.endpoints, clientId: oidc.clientId,
    redirectUri: 'http://127.0.0.1:4567/iam/callback', refreshSkewSeconds: 60 }, {
    credentials,
    fetch: async (url, init) => {
      if (String(url).endsWith('/jwks') && ++keyRequests === 1) throw new Error('synthetic outage');
      if (String(url).endsWith('/token') && init?.method === 'POST') {
        posted.push(new URLSearchParams(init.body).get('refresh_token'));
      }
      return fetch(url, init);
    },
  });
  t.after(async () => { await service.dispose(); await oidc.close(); });
  await service.hydrate();
  assert.equal(await service.getAccessToken(), 'access-a', 'a still-valid access token is served while renewal backs off');
  const id = Buffer.alloc(32, 7).toString('base64url');
  const deadline = Date.now() + (expired ? -100 : 2000);
  await store.write({ ...original, refreshToken: 'refresh-b', accessToken: 'access-b',
    accessExpiresAt: new Date(deadline).toISOString(),
    refreshOperation: { version: 1, state: 'complete', id, base: refreshBaseId(original, id) } });
  await service.syncFromStore();
  const timeout = expired ? Date.now() + 1000 : deadline - 100;
  while (posted.length === 0 && Date.now() < timeout) await delay(20);
  assert.deepEqual(posted, ['refresh-b'], 'only the adopted token is renewed without inheriting the old backoff');
});

test('a rotation with unchanged deadlines still schedules its new refresh token', async (t) => {
  const oidc = await startMockOidc({ accessTtl: 30 });
  const credentials = new MemoryCredentials();
  const store = createGrantStore(credentials);
  const time = Date.now();
  const original = {
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: oidc.issuer, subject: 'E1001', clientId: oidc.clientId,
    refreshToken: 'refresh-a', accessToken: 'access-a', scope: 'openid',
    obtainedAt: new Date(time).toISOString(), accessExpiresAt: new Date(time + 2200).toISOString(),
    refreshExpiresAt: new Date(time + 120_000).toISOString(),
  };
  oidc.refreshTokens.set('refresh-b', { subject: 'E1001' });
  await store.write(original);
  const posted = [];
  const service = createIamService({ ...oidc.endpoints, clientId: oidc.clientId,
    redirectUri: 'http://127.0.0.1:4567/iam/callback', refreshSkewSeconds: 1 }, {
    credentials,
    fetch: async (url, init) => {
      if (String(url).endsWith('/token') && init?.method === 'POST') {
        posted.push(new URLSearchParams(init.body).get('refresh_token'));
      }
      return fetch(url, init);
    },
  });
  t.after(async () => { await service.dispose(); await oidc.close(); });
  await service.hydrate();
  const id = Buffer.alloc(32, 8).toString('base64url');
  await store.write({ ...original, refreshToken: 'refresh-b', accessToken: 'access-b',
    refreshOperation: { version: 1, state: 'complete', id, base: refreshBaseId(original, id) } });
  await service.syncFromStore();
  const timeout = time + 2100;
  while (posted.length === 0 && Date.now() < timeout) await delay(20);
  assert.deepEqual(posted, ['refresh-b'], 'the current token is renewed despite unchanged deadlines');
});

test('a view notification after access expires preserves the scheduled preflight retry', async (t) => {
  const oidc = await startMockOidc({ accessTtl: 30 });
  const credentials = new MemoryCredentials();
  let clock = Date.now();
  let keyRequests = 0;
  oidc.refreshTokens.set('synthetic-refresh', { subject: 'E1001' });
  await createGrantStore(credentials).write({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: oidc.issuer, subject: 'E1001', clientId: oidc.clientId,
    refreshToken: 'synthetic-refresh', accessToken: 'synthetic-access', scope: 'openid',
    obtainedAt: new Date(clock).toISOString(), accessExpiresAt: new Date(clock + 800).toISOString(),
    refreshExpiresAt: new Date(clock + 10_000).toISOString(),
  });
  const service = createIamService({ ...oidc.endpoints, clientId: oidc.clientId,
    redirectUri: 'http://127.0.0.1:4567/iam/callback' }, {
    credentials, now: () => clock,
    fetch: async (url, init) => {
      if (String(url).endsWith('/jwks') && ++keyRequests === 1) throw new Error('synthetic outage');
      return fetch(url, init);
    },
  });
  t.after(async () => { await service.dispose(); await oidc.close(); });
  await service.hydrate();
  assert.equal(await service.getAccessToken(), 'synthetic-access');
  clock += 850;
  assert.equal(service.notifyView().state, 'expired');
  clock += 250;
  // Each wait owns its budget: a single absolute deadline shared by both loops
  // left the second one only whatever the first did not spend.
  const refreshDeadline = Date.now() + 1800;
  while (oidc.counts.refresh === 0 && Date.now() < refreshDeadline) await delay(20);
  assert.equal(oidc.counts.refresh, 1, 'the retry still runs after the original access expiry');
  const readyDeadline = Date.now() + 1800;
  while (service.getView().state !== 'ready' && Date.now() < readyDeadline) await delay(20);
  assert.equal(service.getView().state, 'ready');
  assert.notEqual(await service.getAccessToken(), 'synthetic-access');
});

test('a scheduled renewal that crosses access expiry during its first read keeps its flight', { timeout: 5000 }, async (t) => {
  const oidc = await startMockOidc({ accessTtl: 120 });
  const credentials = new MemoryCredentials();
  const read = credentials.readRecord.bind(credentials);
  const readStarted = Promise.withResolvers();
  const releaseRead = Promise.withResolvers();
  let holdNextRead = false;
  credentials.readRecord = async (key) => {
    if (key === DESKTOP_GRANT_KEY && holdNextRead) {
      holdNextRead = false;
      readStarted.resolve();
      await releaseRead.promise;
    }
    return read(key);
  };
  const start = Date.now();
  let clock = start;
  oidc.refreshTokens.set('synthetic-refresh', { subject: 'E1001' });
  await createGrantStore(credentials).write({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'),
    issuer: oidc.issuer, subject: 'E1001', clientId: oidc.clientId, scope: 'openid',
    refreshToken: 'synthetic-refresh', accessToken: 'synthetic-access', obtainedAt: new Date(start).toISOString(),
    accessExpiresAt: new Date(start + 1000).toISOString(), refreshExpiresAt: new Date(start + 120_000).toISOString(),
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const service = createIamService({ ...oidc.endpoints, clientId: oidc.clientId,
    redirectUri: 'http://127.0.0.1:4567/iam/callback' }, {
    credentials, now: () => clock, monotonic: () => clock - start,
  });
  t.after(async () => { releaseRead.resolve(); await service.dispose(); t.mock.timers.reset(); await oidc.close(); });
  assert.equal((await service.hydrate()).state, 'ready');
  const tick = (ms) => { clock += ms; t.mock.timers.tick(ms); };
  holdNextRead = true;
  tick(500);
  await readStarted.promise;
  tick(501);
  const view = service.notifyView();
  assert.equal(view.state, 'expired');
  assert.equal(view.renewal, 'available');
  releaseRead.resolve();

  const deadline = Date.now() + 1000;
  while (service.getView().state !== 'ready' && Date.now() < deadline) await delay(10);
  assert.equal(oidc.counts.refresh, 1, 'the original read must refresh without waiting for another timer');
  assert.equal(service.getView().state, 'ready');
  tick(30_000);
  await delay(25);
  assert.equal(oidc.counts.refresh, 1, 'the superseded fallback must not refresh again');
});

test('a replacement session does not inherit the previous session preflight backoff', async (t) => {
  const oidc = await startMockOidc({ subject: 'E2002', accessTtl: 30 });
  const credentials = new MemoryCredentials();
  const store = createGrantStore(credentials);
  const now = Date.now();
  let keyRequests = 0;
  oidc.refreshTokens.set('refresh-a', { subject: 'E1001' });
  oidc.refreshTokens.set('refresh-b', { subject: 'E2002' });
  const grant = (subject, refreshToken) => ({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: oidc.issuer, subject, clientId: oidc.clientId, refreshToken, scope: 'openid',
    obtainedAt: new Date(now).toISOString(), refreshExpiresAt: new Date(now + 10_000).toISOString(),
  });
  await store.write(grant('E1001', 'refresh-a'));
  const service = createIamService({ ...oidc.endpoints, clientId: oidc.clientId,
    redirectUri: 'http://127.0.0.1:4567/iam/callback' }, {
    credentials,
    fetch: async (url, init) => {
      if (String(url).endsWith('/jwks') && ++keyRequests === 1) throw new Error('synthetic outage');
      return fetch(url, init);
    },
  });
  t.after(async () => { await service.dispose(); await oidc.close(); });
  await service.hydrate();
  const failureDeadline = Date.now() + 1000;
  while (keyRequests === 0 && Date.now() < failureDeadline) await delay(20);
  await delay(30);
  assert.equal(keyRequests, 1);
  assert.equal(service.getView().state, 'expired');
  await store.write(grant('E2002', 'refresh-b'));
  await service.syncFromStore();
  // Separate budgets keep the second wait from inheriting what the first spent.
  const recoveryDeadline = Date.now() + 1000;
  while (oidc.counts.refresh === 0 && Date.now() < recoveryDeadline) await delay(20);
  assert.equal(oidc.counts.refresh, 1, 'the newly adopted session starts its own recovery');
  const adoptedDeadline = Date.now() + 1000;
  while (service.getView().state !== 'ready' && Date.now() < adoptedDeadline) await delay(20);
  assert.equal(service.getView().principal, 'E2002');
  assert.equal(service.getView().state, 'ready');
});

test('an old recovery timer does not refresh a replacement session in the same store', async (t) => {
  const oidc = await startMockOidc({ subject: 'E2002', accessTtl: 30 });
  const credentials = new MemoryCredentials();
  const store = createGrantStore(credentials);
  const now = Date.now();
  let keyRequests = 0;
  oidc.refreshTokens.set('refresh-a', { subject: 'E1001' });
  oidc.refreshTokens.set('refresh-b', { subject: 'E2002' });
  const grant = (subject, refreshToken, ttl) => ({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: oidc.issuer, subject, clientId: oidc.clientId, refreshToken, scope: 'openid',
    obtainedAt: new Date(now).toISOString(), refreshExpiresAt: new Date(now + ttl).toISOString(),
  });
  await store.write(grant('E1001', 'refresh-a', 2400));
  const service = createIamService({ ...oidc.endpoints, clientId: oidc.clientId,
    redirectUri: 'http://127.0.0.1:4567/iam/callback' }, {
    credentials,
    fetch: async (url, init) => {
      if (String(url).endsWith('/jwks') && ++keyRequests === 1) throw new Error('synthetic outage');
      return fetch(url, init);
    },
  });
  t.after(async () => { await service.dispose(); await oidc.close(); });
  await service.hydrate();
  const failureDeadline = Date.now() + 1000;
  while (keyRequests === 0 && Date.now() < failureDeadline) await delay(20);
  await delay(30);
  const replacement = grant('E2002', 'refresh-b', 10_000);
  await store.write(replacement);
  await delay(1600);
  assert.equal(oidc.counts.refresh, 0, 'the old timer must not claim the replacement session');
  assert.deepEqual((await store.read()).grant, replacement);
  await service.syncFromStore();
  const recoveryDeadline = Date.now() + 1000;
  while (oidc.counts.refresh === 0 && Date.now() < recoveryDeadline) await delay(20);
  assert.equal(oidc.counts.refresh, 1, 'the replacement session can recover after adoption');
});

test('replacing a session during retry preflight does not strand the replacement', async (t) => {
  const oidc = await startMockOidc({ subject: 'E2002', accessTtl: 30 });
  const credentials = new MemoryCredentials();
  const store = createGrantStore(credentials);
  const now = Date.now();
  let keyRequests = 0;
  const retryStarted = Promise.withResolvers();
  const release = Promise.withResolvers();
  oidc.refreshTokens.set('refresh-a', { subject: 'E1001' });
  oidc.refreshTokens.set('refresh-b', { subject: 'E2002' });
  const grant = (subject, refreshToken, ttl) => ({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: oidc.issuer, subject, clientId: oidc.clientId, refreshToken, scope: 'openid',
    obtainedAt: new Date(now).toISOString(), refreshExpiresAt: new Date(now + ttl).toISOString(),
  });
  await store.write(grant('E1001', 'refresh-a', 2400));
  const service = createIamService({ ...oidc.endpoints, clientId: oidc.clientId,
    redirectUri: 'http://127.0.0.1:4567/iam/callback' }, {
    credentials,
    fetch: async (url, init) => {
      if (String(url).endsWith('/jwks')) {
        keyRequests += 1;
        if (keyRequests === 1) throw new Error('synthetic outage');
        if (keyRequests === 2) { retryStarted.resolve(); await release.promise; }
      }
      return fetch(url, init);
    },
  });
  t.after(async () => { release.resolve(); await service.dispose(); await oidc.close(); });
  await service.hydrate();
  await retryStarted.promise;
  const replacement = grant('E2002', 'refresh-b', 10_000);
  await store.write(replacement);
  release.resolve();
  await delay(100);
  assert.equal(oidc.counts.refresh, 0);
  assert.deepEqual((await store.read()).grant, replacement);
  assert.notEqual(service.getView().state, 'error');
  await service.syncFromStore();
  const timeout = Date.now() + 1000;
  while (oidc.counts.refresh === 0 && Date.now() < timeout) await delay(20);
  assert.equal(oidc.counts.refresh, 1);
});
