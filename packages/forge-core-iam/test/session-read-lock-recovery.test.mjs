import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createCredentialStore, createJointStore, createKeychainProvider, namespacePrefixes } from '@heluo/forge-core-credentials-keychain';
import { createIamRoutes } from '../src/routes.mjs';
import { createIamService } from '../src/service.mjs';
import { refreshBaseId } from '../src/session-identity.mjs';
import { createGrantStore, GATEWAY_RECORD_KEY, GATEWAY_REF, DESKTOP_GRANT_KEY } from '../src/store.mjs';
import { startMockOidc } from './support/mock-oidc.mjs';
import { hold } from './support/client-auth-service.mjs';

const sqliteTestOptions = { timeout: 60_000 };
const start = Date.parse('2030-01-01T00:00:00.000Z');
const accessLifetimeMs = 300_000;
const issuer = 'https://iam.corp.example';
const config = {
  issuer, clientId: 'synthetic-client', authorizationEndpoint: `${issuer}/authorize`,
  tokenEndpoint: `${issuer}/token`, jwksUri: `${issuer}/jwks`, refreshSkewSeconds: 1,
  redirectUri: 'http://127.0.0.1:4567/iam/callback',
};
const original = {
  version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'),
  issuer, clientId: config.clientId, subject: 'synthetic-subject', scope: 'openid',
  obtainedAt: new Date(start).toISOString(), accessExpiresAt: new Date(start + accessLifetimeMs).toISOString(),
  refreshExpiresAt: new Date(start + 360_000).toISOString(),
  accessToken: 'synthetic-original-access', refreshToken: 'synthetic-original-refresh',
};
const rotated = {
  access_token: 'synthetic-rotated-access', refresh_token: 'synthetic-rotated-refresh',
  token_type: 'Bearer', expires_in: 120, refresh_expires_in: 180,
};
const shortRefresh = { ...original, refreshExpiresAt: new Date(start + 6000).toISOString() };

async function startHost(t, initial = original, {
  refreshSkewSeconds = config.refreshSkewSeconds, getManagedModelRuntime, hydratedState = 'ready',
  liveEndpoints, failFirstJwks = false,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'forge-iam-read-lock-'));
  const directory = join(root, 'store');
  // A zero wait budget still exercises the actual SQLite busy error.
  const backend = createCredentialStore({ directory, lockTimeoutMs: 0 });
  const credentials = createKeychainProvider(backend);
  let activeCredentials = credentials;
  let atomicStoreBinding = {};
  const joint = createJointStore(backend, namespacePrefixes());
  const store = createGrantStore(credentials);
  const posts = [];
  const events = [];
  const renewalLog = new EventEmitter();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  const service = createIamService({ ...config, ...liveEndpoints, refreshSkewSeconds }, {
    credentials,
    getCredentials: () => activeCredentials,
    getOrigin: () => new URL(config.redirectUri).origin,
    getManagedModelRuntime,
    monotonic: () => Date.now(),
    verifyAtomicStore: (candidate) => candidate === activeCredentials && atomicStoreBinding !== null,
    getAtomicStoreBinding: (candidate) => candidate === activeCredentials ? atomicStoreBinding : null,
    getGatewayAtomicStore: (candidate) => candidate === credentials ? joint : undefined,
    verifyGatewayAtomicStore: (candidate, adapter) => candidate === credentials && adapter === joint,
    logRenewal(event, fields) {
      events.push({ event, ...fields });
      renewalLog.emit('entry');
    },
    fetch: liveEndpoints ? undefined : async (url, init) => {
      if (url === config.jwksUri) {
        if (failFirstJwks) {
          failFirstJwks = false;
          return new Response(null, { status: 503 });
        }
        return Response.json({ keys: [] });
      }
      assert.equal(url, config.tokenEndpoint);
      assert.equal(init.method, 'POST');
      posts.push(new URLSearchParams(init.body).get('refresh_token'));
      return Response.json(rotated);
    },
  });
  let blocker;
  let peer;
  let replacement;
  t.after(async () => {
    blocker?.close();
    await service.dispose();
    await peer?.close();
    await replacement?.close();
    await backend.close();
    await rm(root, { recursive: true, force: true });
  });
  await store.write(initial);
  assert.equal((await service.hydrate()).state, hydratedState);
  blocker = new DatabaseSync(join(directory, 'credentials.sqlite'));
  const handler = createIamRoutes(service, { getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }) });
  function openPeerStore() {
    peer = createCredentialStore({ directory, lockTimeoutMs: 0 });
    return createGrantStore(createKeychainProvider(peer));
  }
  function replaceCredentials() {
    replacement = createCredentialStore({ directory: join(root, 'replacement'), lockTimeoutMs: 0 });
    activeCredentials = createKeychainProvider(replacement);
    atomicStoreBinding = {};
    return createGrantStore(activeCredentials);
  }
  function setAtomicStoreBinding(binding) {
    atomicStoreBinding = binding;
  }
  async function waitForRenewalLog(predicate) {
    while (!predicate()) await once(renewalLog, 'entry', { signal: t.signal });
  }
  return { blocker, store, service, credentials, posts, events, handler, openPeerStore, replaceCredentials, setAtomicStoreBinding, waitForRenewalLog };
}

function scheduledRenewal(events) {
  const scheduled = events.findLast((row) => row.event === 'renewal-scheduled');
  assert.ok(scheduled, 'expected a scheduled renewal');
  return scheduled;
}

function fireRenewal(t, events) {
  const scheduled = scheduledRenewal(events);
  t.mock.timers.tick(scheduled.dueAtMs - Date.now());
}

async function waitForView(t, service, predicate) {
  for await (const view of service.watch(t.signal)) {
    if (predicate(view)) return view;
  }
  assert.fail(`expected background state change, got ${service.getView().state}`);
}

async function callRoute(handler, method, path) {
  const response = {
    setHeader() {},
    end(payload) { this.body = JSON.parse(payload); },
  };
  await handler({ method, url: `/api/forge-iam/${path}`, headers: {
    'content-type': 'application/json', 'x-forge-iam-request': '1',
    // The desktop shell is the only login presentation; only sign-in reads this.
    'x-forge-iam-desktop': '1',
  } }, response);
  return response;
}

function assertUnavailable(service, view) {
  assert.equal(view.state, 'unreachable');
  assert.equal(view.error, 'IAM_CREDENTIALS_UNAVAILABLE');
  assert.equal(view.principal, null);
  assert.equal(view.signedIn, false);
  assert.equal(service.getSession().signedIn, false);
  assert.equal(service.getPrincipal(), undefined);
}

test('scheduled renewal retries a real SQLite read timeout before sending any refresh', sqliteTestOptions, async (t) => {
  const { blocker, store, service, posts, events, waitForRenewalLog } = await startHost(t);
  blocker.exec('BEGIN EXCLUSIVE');
  const { renewalId } = scheduledRenewal(events);
  fireRenewal(t, events);
  await waitForRenewalLog(() => events.some((row) => row.event === 'renewal-failed'));
  await assert.rejects(store.read(), { code: 'CRED_LOCK_TIMEOUT' });
  assert.deepEqual(posts, []);
  assert.equal(service.getView().state, 'ready');
  assert.equal(service.getView().accessExpiresAt, original.accessExpiresAt);

  t.mock.timers.tick(1000);
  await waitForRenewalLog(() => events.filter((row) => row.event === 'store-sync' && row.reason === 'read-lock-timeout').length === 2);
  assert.equal(service.getView().state, 'ready');

  blocker.exec('COMMIT');
  assert.deepEqual((await store.read()).grant, original);
  t.mock.timers.tick(999);
  await setImmediate();
  assert.equal(service.getView().state, 'ready');
  assert.deepEqual(posts, []);
  t.mock.timers.tick(1);
  await waitForRenewalLog(() => scheduledRenewal(events).renewalId !== renewalId);
  // The successful read re-arms the due renewal in a separate timer turn.
  t.mock.timers.tick(1);
  await waitForView(t, service, (view) => view.state === 'ready' && view.accessExpiresAt !== original.accessExpiresAt);
  assert.deepEqual(posts, [original.refreshToken]);
  const renewed = (await store.read()).grant;
  assert.equal(renewed.sessionInstanceId, original.sessionInstanceId);
  assert.equal(renewed.refreshToken, rotated.refresh_token);
  assert.equal(renewed.refreshOperation.state, 'complete');
});

test('panel reads honor a shared backoff and the Host recovers without another request', sqliteTestOptions, async (t) => {
  const initial = { ...original, accessExpiresAt: new Date(start + 60_000).toISOString() };
  const { blocker, store, service, credentials, posts, events, handler } = await startHost(t, initial);
  const { dueAtMs } = scheduledRenewal(events);
  const readRecord = credentials.readRecord.bind(credentials);
  let sessionReads = 0;
  let otherReads = 0;
  t.mock.method(credentials, 'readRecord', (key) => {
    if (key === DESKTOP_GRANT_KEY) sessionReads += 1;
    else otherReads += 1;
    return readRecord(key);
  });

  blocker.exec('BEGIN EXCLUSIVE');
  const panel = await callRoute(handler, 'GET', 'view');
  assert.equal(panel.statusCode, 200);
  assert.equal(sessionReads, 1);
  assert.equal(otherReads, 0);
  assertUnavailable(service, panel.body);
  const token = await callRoute(handler, 'POST', 'token');
  assert.equal(token.statusCode, 503);
  assert.equal(token.body.error.code, 'IAM_CREDENTIALS_UNAVAILABLE');
  assert.equal(Object.hasOwn(token.body, 'token'), false);
  assert.deepEqual(posts, []);

  blocker.exec('COMMIT');
  const readsBeforePolls = sessionReads;
  const panels = await Promise.all([callRoute(handler, 'GET', 'view'), callRoute(handler, 'GET', 'view')]);
  for (const response of panels) assertUnavailable(service, response.body);
  assert.equal(sessionReads, readsBeforePolls);
  assert.equal(otherReads, 0);

  t.mock.timers.tick(1000);
  const restored = await waitForView(t, service, (view) => view.state === 'ready');
  assert.equal(sessionReads, readsBeforePolls + 1);
  assert.equal(restored.principal, initial.subject);
  assert.equal(restored.accessExpiresAt, initial.accessExpiresAt);
  assert.deepEqual(posts, []);
  assert.deepEqual((await store.read()).grant, initial);

  t.mock.timers.tick(dueAtMs - Date.now() - 1);
  await setImmediate();
  assert.deepEqual(posts, []);
  t.mock.timers.tick(1);
  await waitForView(t, service, (view) => view.state === 'ready' && view.accessExpiresAt !== initial.accessExpiresAt);
  assert.deepEqual(posts, [initial.refreshToken]);
});

test('panel read recovery restores a due preflight retry after access expires', sqliteTestOptions, async (t) => {
  const initial = { ...original, accessExpiresAt: new Date(start + 2200).toISOString(),
    refreshExpiresAt: new Date(start + 3200).toISOString() };
  const { blocker, store, service, posts, events, handler } = await startHost(t, initial, { failFirstJwks: true });

  t.mock.timers.setTime(start + 1700);
  assert.equal(await service.getAccessToken(), initial.accessToken);
  const preflightRetry = scheduledRenewal(events);
  assert.equal(preflightRetry.dueAtMs, start + 2700);
  blocker.exec('BEGIN EXCLUSIVE');
  assertUnavailable(service, (await callRoute(handler, 'GET', 'view')).body);
  await assert.rejects(service.getAccessToken(), { code: 'IAM_CREDENTIALS_UNAVAILABLE' });
  blocker.exec('COMMIT');
  assert.deepEqual((await store.read()).grant, initial);
  assert.deepEqual(posts, []);

  t.mock.timers.tick(1000);
  assert.equal((await waitForView(t, service, (view) => view.state === 'expired')).renewal, 'available');
  const recoveryRenewal = scheduledRenewal(events);
  assert.notEqual(recoveryRenewal.renewalId, preflightRetry.renewalId);
  assert.equal(recoveryRenewal.dueAtMs, preflightRetry.dueAtMs);
  assert.deepEqual(posts, []);
  fireRenewal(t, events);
  await waitForView(t, service, (view) => view.state === 'ready' && view.accessExpiresAt !== initial.accessExpiresAt);
  assert.ok(Date.now() < Date.parse(initial.refreshExpiresAt));
  assert.deepEqual(posts, [initial.refreshToken]);
  const renewed = (await store.read()).grant;
  assert.equal(renewed.sessionInstanceId, initial.sessionInstanceId);
  assert.equal(renewed.refreshOperation.state, 'complete');
  assert.equal(await service.getAccessToken(), rotated.access_token);
});

for (const startsExpired of [true, false]) {
  const scenario = startsExpired ? 'access already expired when the timer fires' : 'the claim outlives access';
  test(`a confirmed unsent renewal retries when ${scenario}`, sqliteTestOptions, async (t) => {
    const oidc = await startMockOidc();
    t.after(() => oidc.close());
    const posts = [];
    const tokenEndpoint = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      posts.push(new URLSearchParams(Buffer.concat(chunks).toString()).get('refresh_token'));
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(rotated));
    });
    tokenEndpoint.listen(0, '127.0.0.1');
    await once(tokenEndpoint, 'listening');
    const { port } = tokenEndpoint.address();
    await new Promise((resolve) => tokenEndpoint.close(resolve));
    t.after(() => { if (tokenEndpoint.listening) return new Promise((resolve) => tokenEndpoint.close(resolve)); });
    const initial = { ...original, accessExpiresAt: new Date(start + 3000).toISOString(),
      refreshExpiresAt: new Date(start + 3550).toISOString() };
    const { credentials, events, service, store, waitForRenewalLog } = await startHost(t, initial, {
      refreshSkewSeconds: startsExpired ? 0 : 1,
      liveEndpoints: { jwksUri: oidc.endpoints.jwksUri, tokenEndpoint: `http://127.0.0.1:${port}/token` },
    });

    const restore = hold();
    t.after(restore.release);
    const modifyRecord = credentials.modifyRecord.bind(credentials);
    let writes = 0;
    t.mock.method(credentials, 'modifyRecord', async (...args) => {
      if (++writes === 2) await restore.pause();
      return modifyRecord(...args);
    });
    const { renewalId } = scheduledRenewal(events);
    fireRenewal(t, events);
    await restore.entered;
    assert.equal((await store.read()).grant.refreshOperation.state, 'pending');
    if (!startsExpired) t.mock.timers.tick(1000);
    assert.equal(service.notifyView().state, 'expired');
    assert.equal(Date.parse(initial.refreshExpiresAt) - Date.now(), 550);
    const waiter = assert.rejects(service.getAccessToken(), { code: 'IAM_UNREACHABLE' });
    restore.release();
    await waiter;
    await waitForRenewalLog(() => events.some((row) => row.event === 'renewal-failed' && row.renewalId === renewalId));
    assert.equal(service.getView().state, 'expired');
    assert.deepEqual((await store.read()).grant, initial);
    assert.deepEqual(posts, []);

    tokenEndpoint.listen(port, '127.0.0.1');
    await once(tokenEndpoint, 'listening');
    const retryAt = scheduledRenewal(events).dueAtMs;
    assert.ok(retryAt > Date.now() && retryAt < Date.parse(initial.refreshExpiresAt));
    fireRenewal(t, events);
    await waitForView(t, service, (view) => view.state === 'ready' && view.accessExpiresAt !== initial.accessExpiresAt);
    assert.deepEqual(posts, [initial.refreshToken]);
    const renewed = (await store.read()).grant;
    assert.equal(renewed.sessionInstanceId, initial.sessionInstanceId);
    assert.equal(renewed.refreshOperation.state, 'complete');
    assert.equal(await service.getAccessToken(), rotated.access_token);
  });
}

test('a recovered grant renews before its refresh deadline while the gateway summary is stalled', sqliteTestOptions, async (t) => {
  const { blocker, store, service, credentials, posts, events, handler, waitForRenewalLog } = await startHost(t, shortRefresh, {
    refreshSkewSeconds: 3,
    getManagedModelRuntime: () => ({ getView: () => ({ managed: true, state: 'ready', models: [] }) }),
  });
  await service.saveGatewayCredential({ key: 'synthetic-gateway-key', baseURL: 'https://gateway.corp.example/v1' });
  assert.equal((await service.resolveGatewayConnection()).subject, shortRefresh.subject);
  assert.equal(service.getView().modelAccess.state, 'ready');

  const gatewayRead = hold();
  t.after(gatewayRead.release);
  const readRecord = credentials.readRecord.bind(credentials);
  let holdingGateway = false;
  t.mock.method(credentials, 'readRecord', async (key) => {
    const record = await readRecord(key);
    if (key === GATEWAY_RECORD_KEY && !holdingGateway) {
      holdingGateway = true;
      await gatewayRead.pause();
    }
    return record;
  });

  blocker.exec('BEGIN EXCLUSIVE');
  fireRenewal(t, events);
  await waitForRenewalLog(() => events.some((row) => row.event === 'renewal-failed'));
  assert.equal(service.getView().state, 'ready');
  blocker.exec('COMMIT');
  t.mock.timers.tick(1000);
  await gatewayRead.entered;
  t.mock.timers.tick(1);
  const view = await waitForView(t, service, (current) => current.state === 'ready' && current.accessExpiresAt !== shortRefresh.accessExpiresAt);
  assert.ok(Date.now() < Date.parse(shortRefresh.refreshExpiresAt));
  assert.deepEqual(posts, [shortRefresh.refreshToken]);
  assert.equal(service.getSession().signedIn, true);
  assert.equal(service.getSession().status, view.state);
  assert.equal(service.getSession().accessExpiresAt, view.accessExpiresAt);
  assert.equal((await store.read()).grant.refreshOperation.state, 'complete');

  const panel = await callRoute(handler, 'GET', 'view');
  assert.equal(panel.statusCode, 200);
  assert.equal(panel.body.signedIn, service.getSession().signedIn);
  assert.equal(panel.body.state, service.getSession().status);
  assert.equal(panel.body.accessExpiresAt, service.getSession().accessExpiresAt);
  assert.equal(panel.body.modelAccess.state, 'unconfigured');

  // A cached gateway summary cannot authorize a mismatched stored value.
  await credentials.set(GATEWAY_REF, 'synthetic-different-key');
  await assert.rejects(service.resolveGatewayConnection(), { code: 'IAM_GATEWAY_CREDENTIAL_REQUIRED' });
  gatewayRead.release();
  await waitForView(t, service, (current) => current.gatewayCredential?.state === 'invalid');
  assert.deepEqual(posts, [shortRefresh.refreshToken]);
});

test('a late gateway summary leaves a due renewal able to run before refresh expiry', sqliteTestOptions, async (t) => {
  const initial = { ...shortRefresh, accessExpiresAt: new Date(start + 5000).toISOString() };
  const { blocker, store, service, credentials, posts, events, handler } = await startHost(t, initial, { refreshSkewSeconds: 0 });
  const { dueAtMs } = scheduledRenewal(events);
  assert.equal(dueAtMs, Date.parse(initial.accessExpiresAt));
  const gatewayRead = hold();
  t.after(gatewayRead.release);
  const readRecord = credentials.readRecord.bind(credentials);
  let holdingGateway = false;
  t.mock.method(credentials, 'readRecord', async (key) => {
    const record = await readRecord(key);
    if (key === GATEWAY_RECORD_KEY && !holdingGateway) {
      holdingGateway = true;
      await gatewayRead.pause();
    }
    return record;
  });

  t.mock.timers.tick(2000);
  blocker.exec('BEGIN EXCLUSIVE');
  assertUnavailable(service, (await callRoute(handler, 'GET', 'view')).body);
  blocker.exec('COMMIT');
  t.mock.timers.tick(1000);
  await gatewayRead.entered;
  assert.deepEqual(posts, []);

  // Let the summary publish after access expiry, before dispatching due timers.
  t.mock.timers.setTime(dueAtMs + 100);
  gatewayRead.release();
  await waitForView(t, service, (view) => view.gatewayCredential?.state === 'unconfigured');
  const refreshExpiry = Date.parse(initial.refreshExpiresAt);
  t.mock.timers.tick(refreshExpiry - Date.now() - 1);
  await waitForView(t, service, (view) => view.state === 'ready' && view.accessExpiresAt !== initial.accessExpiresAt);
  assert.ok(Date.now() < refreshExpiry);
  assert.deepEqual(posts, [initial.refreshToken]);
  assert.equal((await store.read()).grant.refreshOperation.state, 'complete');
});

for (const [replacementHasGrant, readAgain] of [[false, false], [true, false], [false, true], [true, true]]) {
  const replacementState = replacementHasGrant ? 'a newer adopted grant' : 'an empty provider';
  const scenario = readAgain ? 'after concurrent re-adoption' : 'after an ordinary account switch';
  test(`a provider switch to ${replacementState} fences /view ${scenario}`, sqliteTestOptions, async (t) => {
    const { credentials, store, service, handler, replaceCredentials, posts } = await startHost(t);
    const accountSwitch = {
      ...original, subject: 'synthetic-second-subject', sessionInstanceId: Buffer.alloc(32, 10).toString('base64url'),
    };
    const replacementGrant = {
      ...original, subject: 'synthetic-third-subject', sessionInstanceId: Buffer.alloc(32, 11).toString('base64url'),
    };
    await store.write(accountSwitch);
    const releaseGateway = Promise.withResolvers();
    const readingGateway = Promise.withResolvers();
    t.after(releaseGateway.resolve);
    const readRecord = credentials.readRecord.bind(credentials);
    t.mock.method(credentials, 'readRecord', async (key) => {
      const record = await readRecord(key);
      if (key === GATEWAY_RECORD_KEY) {
        readingGateway.resolve();
        await releaseGateway.promise;
      }
      return record;
    });

    const panel = callRoute(handler, 'GET', 'view');
    await readingGateway.promise;
    assert.equal(service.getView().principal, accountSwitch.subject);
    if (readAgain) {
      const concurrentPanel = await callRoute(handler, 'GET', 'view');
      assert.equal(concurrentPanel.body.principal, accountSwitch.subject);
      assert.equal(concurrentPanel.body.signedIn, true);
    }
    const replacement = replaceCredentials();
    if (replacementHasGrant) {
      await replacement.write(replacementGrant);
      assert.equal((await service.syncFromStore()).principal, replacementGrant.subject);
    }
    releaseGateway.resolve();
    const response = await panel;
    const expectedSubject = replacementHasGrant ? replacementGrant.subject : null;
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.principal, expectedSubject);
    assert.equal(response.body.signedIn, replacementHasGrant);
    const session = service.getSession();
    assert.equal(session.signedIn, replacementHasGrant);
    assert.equal(session.principal?.subject ?? null, expectedSubject);
    assert.equal(service.getPrincipal()?.subject ?? null, expectedSubject);
    assert.deepEqual((await replacement.read()).grant, replacementHasGrant ? replacementGrant : null);
    assert.deepEqual((await store.read()).grant, accountSwitch);
    assert.deepEqual(posts, []);
  });
}

test('panel lock recovery keeps the renewal that became due during the read backoff', sqliteTestOptions, async (t) => {
  const { blocker, service, posts, events, handler } = await startHost(t, shortRefresh, { refreshSkewSeconds: 3 });
  const { dueAtMs } = scheduledRenewal(events);
  t.mock.timers.tick(dueAtMs - Date.now() - 1);
  blocker.exec('BEGIN EXCLUSIVE');
  assertUnavailable(service, (await callRoute(handler, 'GET', 'view')).body);
  t.mock.timers.tick(1);
  assert.deepEqual(posts, []);
  blocker.exec('COMMIT');
  t.mock.timers.tick(999);
  await waitForView(t, service, (view) => view.state === 'ready');
  t.mock.timers.tick(1);
  await waitForView(t, service, (view) => view.accessExpiresAt !== shortRefresh.accessExpiresAt && view.state === 'ready');
  t.mock.timers.tick(Date.parse(shortRefresh.refreshExpiresAt) - Date.now());
  await setImmediate();
  assert.deepEqual(posts, [shortRefresh.refreshToken]);
});

async function beginPanelRecoveryWhileTimerFailureIsHeld(t, initial = shortRefresh) {
  const host = await startHost(t, initial, { refreshSkewSeconds: 3 });
  const { blocker, service, credentials, events, handler } = host;
  const { renewalId, dueAtMs } = scheduledRenewal(events);
  const releaseTimeout = Promise.withResolvers();
  const readFailed = Promise.withResolvers();
  t.after(releaseTimeout.resolve);
  const readRecord = credentials.readRecord.bind(credentials);
  let holdTimerRead = true;
  t.mock.method(credentials, 'readRecord', async (key) => {
    if (key !== DESKTOP_GRANT_KEY || !holdTimerRead) return readRecord(key);
    holdTimerRead = false;
    try {
      return await readRecord(key);
    } catch (error) {
      readFailed.resolve(error);
      await releaseTimeout.promise;
      throw error;
    }
  });

  blocker.exec('BEGIN EXCLUSIVE');
  fireRenewal(t, events);
  assert.equal((await readFailed.promise).code, 'CRED_LOCK_TIMEOUT');
  assert.equal(Date.now(), dueAtMs);
  t.mock.timers.tick(800);
  assertUnavailable(service, (await callRoute(handler, 'GET', 'view')).body);
  blocker.exec('COMMIT');
  return { ...host, renewalId, dueAtMs, releaseTimeout: releaseTimeout.resolve };
}

test('a delayed timer read timeout preserves the due renewal when panel recovery is still reading', sqliteTestOptions, async (t) => {
  const { service, credentials, posts, events, renewalId, releaseTimeout, waitForRenewalLog } = await beginPanelRecoveryWhileTimerFailureIsHeld(t);
  const recoveryRead = hold();
  t.after(recoveryRead.release);
  const readRecord = credentials.readRecord.bind(credentials);
  let reading = false;
  t.mock.method(credentials, 'readRecord', async (key) => {
    const record = await readRecord(key);
    if (key === DESKTOP_GRANT_KEY && !reading) {
      reading = true;
      await recoveryRead.pause();
    }
    return record;
  });
  t.mock.timers.tick(1000);
  await recoveryRead.entered;
  releaseTimeout();
  await waitForRenewalLog(() => events.some((row) => row.event === 'renewal-failed' && row.renewalId === renewalId));
  recoveryRead.release();
  await waitForView(t, service, (view) => view.state === 'ready');
  t.mock.timers.tick(1);
  await waitForView(t, service, (view) => view.state === 'ready' && view.accessExpiresAt !== shortRefresh.accessExpiresAt);
  assert.deepEqual(posts, [shortRefresh.refreshToken]);
});

test('a delayed timer read timeout keeps the newly armed renewal after panel recovery adopted the same grant', sqliteTestOptions, async (t) => {
  const { store, service, posts, events, renewalId, releaseTimeout, waitForRenewalLog } = await beginPanelRecoveryWhileTimerFailureIsHeld(t);
  t.mock.timers.tick(1000);
  const restored = await waitForView(t, service, (view) => view.state === 'ready');
  assert.equal(restored.accessExpiresAt, shortRefresh.accessExpiresAt);
  assert.deepEqual((await store.read()).grant, shortRefresh);
  assert.deepEqual(posts, []);
  const recoveredRenewal = scheduledRenewal(events);
  assert.equal(recoveredRenewal.dueAtMs, start + 5400);

  t.mock.timers.tick(400);
  const publications = events.length;
  releaseTimeout();
  await waitForRenewalLog(() => events.some((row) => row.event === 'renewal-failed' && row.renewalId === renewalId));
  assert.equal(service.getView().state, 'ready');
  assert.equal(service.getSession().signedIn, true);
  assert.equal(events.slice(publications).some((row) => row.event === 'session-state' && row.state === 'unreachable'), false);
  const dueAt = scheduledRenewal(events).dueAtMs;
  assert.ok(dueAt <= recoveredRenewal.dueAtMs, 'the old failure must not postpone renewal');
  t.mock.timers.tick(Math.max(1, dueAt - Date.now()));
  await waitForView(t, service, (view) => view.state === 'ready' && view.accessExpiresAt !== shortRefresh.accessExpiresAt);
  assert.ok(Date.now() < Date.parse(shortRefresh.refreshExpiresAt));
  t.mock.timers.tick(Date.parse(shortRefresh.refreshExpiresAt) - Date.now());
  await setImmediate();
  assert.deepEqual(posts, [shortRefresh.refreshToken]);
});

function pendingPeerGrant(grant) {
  const id = Buffer.alloc(32, 9).toString('base64url');
  return { ...grant, refreshOperation: { version: 1, state: 'pending', id, base: refreshBaseId(grant, id) } };
}

async function observePeerPendingAfterReadTimeout(t, beforeDueMs = 0, host) {
  host ??= await startHost(t);
  const { blocker, service, events, handler, openPeerStore, store } = host;
  const { grant } = await store.read();
  const originalDueAt = scheduledRenewal(events).dueAtMs;
  blocker.exec('BEGIN EXCLUSIVE');
  if (beforeDueMs > 0) {
    t.mock.timers.tick(originalDueAt - Date.now() - beforeDueMs);
  } else {
    t.mock.timers.setTime(originalDueAt);
  }
  assertUnavailable(service, (await callRoute(handler, 'GET', 'view')).body);
  blocker.exec('COMMIT');

  const pending = pendingPeerGrant(grant);
  const peerStore = openPeerStore();
  await peerStore.write(pending);
  t.mock.timers.tick(1000);
  const view = await waitForView(t, service, (current) => current.state === 'error');
  assert.equal(view.error, 'IAM_REAUTH_REQUIRED');
  assert.equal(service.getSession().signedIn, false);
  assert.deepEqual(host.posts, []);
  const complete = {
    ...pending,
    accessToken: rotated.access_token,
    refreshToken: rotated.refresh_token,
    accessExpiresAt: new Date(Date.now() + 120_000).toISOString(),
    refreshExpiresAt: new Date(Date.now() + 180_000).toISOString(),
    refreshOperation: { ...pending.refreshOperation, state: 'complete' },
  };
  return { ...host, peerStore, pending, complete, originalDueAt };
}

test('a panel read retry observes a peer pending marker without replaying its refresh token', sqliteTestOptions, async (t) => {
  const { service, store, posts, pending } = await observePeerPendingAfterReadTimeout(t);
  t.mock.timers.tick(1000);
  assert.equal((await service.syncFromStore()).error, 'IAM_REAUTH_REQUIRED');
  assert.deepEqual((await store.read()).grant, pending);
  assert.deepEqual(posts, []);
});

test('a matching peer receipt after lock recovery is adopted in the background', sqliteTestOptions, async (t) => {
  const { service, handler, peerStore, pending, complete, posts, events } = await observePeerPendingAfterReadTimeout(t);
  await peerStore.mutate((current) => {
    assert.deepEqual(current, pending);
    return complete;
  });
  t.mock.timers.tick(1000);
  const view = await waitForView(t, service, (current) => current.state === 'ready');
  assert.equal(view.accessExpiresAt, complete.accessExpiresAt);
  assert.equal(service.getSession().signedIn, true);
  const panel = await callRoute(handler, 'GET', 'view');
  assert.equal(panel.body.state, 'ready');
  assert.equal(panel.body.accessExpiresAt, complete.accessExpiresAt);
  assert.ok(scheduledRenewal(events).dueAtMs > Date.now() + 30_000, 'a rotated grant gets its own renewal deadline');
  assert.deepEqual(posts, []);
});

for (const beforeDueMs of [3000, 0]) {
  const scenario = beforeDueMs > 0 ? 'before its renewal is due' : 'after its renewal is due';
  test(`a peer that restores the exact grant ${scenario} preserves the due renewal`, sqliteTestOptions, async (t) => {
    const { service, store, peerStore, posts, events, originalDueAt } = await observePeerPendingAfterReadTimeout(t, beforeDueMs);
    assert.equal(originalDueAt, start + 150_000);
    await peerStore.write(original);
    t.mock.timers.tick(1000);
    const view = await waitForView(t, service, (current) => current.state === 'ready');
    assert.equal(view.accessExpiresAt, original.accessExpiresAt);
    assert.deepEqual((await store.read()).grant, original);
    const retryAt = scheduledRenewal(events).dueAtMs;
    if (beforeDueMs > 0) {
      assert.equal(retryAt, originalDueAt);
    } else {
      assert.ok(retryAt >= originalDueAt && retryAt <= Date.now() + 30_000,
        `expected the unsent renewal within its normal backoff, got +${retryAt - Date.now()}ms`);
    }

    t.mock.timers.tick(Math.max(1, retryAt - Date.now()));
    await waitForView(t, service, (current) => current.state === 'ready' && current.accessExpiresAt !== original.accessExpiresAt);
    assert.deepEqual(posts, [original.refreshToken]);
    assert.equal((await store.read()).grant.refreshOperation.state, 'complete');
  });
}

test('a delayed timer read timeout preserves the due renewal during a peer pending observation', sqliteTestOptions, async (t) => {
  const { dueAtMs, renewalId, releaseTimeout, service, store, events, openPeerStore, posts, waitForRenewalLog } =
    await beginPanelRecoveryWhileTimerFailureIsHeld(t, original);
  const peerStore = openPeerStore();
  const pending = pendingPeerGrant(original);
  await peerStore.write(pending);
  t.mock.timers.tick(1000);
  await waitForView(t, service, (view) => view.error === 'IAM_REAUTH_REQUIRED');

  releaseTimeout();
  await waitForRenewalLog(() => events.some((row) => row.event === 'renewal-failed' && row.renewalId === renewalId));
  assert.deepEqual((await store.read()).grant, pending);
  assert.deepEqual(posts, []);
  await peerStore.write(original);
  t.mock.timers.tick(1000);
  await waitForView(t, service, (view) => view.state === 'ready');
  const retryAt = scheduledRenewal(events).dueAtMs;
  assert.ok(retryAt >= dueAtMs && retryAt <= Date.now() + 30_000,
    `expected the due renewal within its normal backoff, got +${retryAt - Date.now()}ms`);

  t.mock.timers.tick(Math.max(1, retryAt - Date.now()));
  await waitForView(t, service, (view) => view.state === 'ready' && view.accessExpiresAt !== original.accessExpiresAt);
  assert.deepEqual(posts, [original.refreshToken]);
  assert.equal((await store.read()).grant.refreshOperation.state, 'complete');
});

for (const state of ['ready', 'expired']) {
  test(`a session restored by a peer with a short refresh window still renews from ${state} before expiry`, sqliteTestOptions, async (t) => {
    const initial = state === 'ready' ? shortRefresh
      : { ...shortRefresh, accessExpiresAt: new Date(start + 4900).toISOString() };
    const host = await startHost(t, initial, { refreshSkewSeconds: 3 });
    const { credentials, service, store, events, posts } = host;
    const gatewayRead = hold();
    t.after(gatewayRead.release);
    const readRecord = credentials.readRecord.bind(credentials);
    t.mock.method(credentials, 'readRecord', async (key) => {
      const record = await readRecord(key);
      if (key === GATEWAY_RECORD_KEY) await gatewayRead.pause();
      return record;
    });

    const { peerStore } = await observePeerPendingAfterReadTimeout(t, 0, host);
    const expiry = Date.parse(initial.refreshExpiresAt);
    t.mock.timers.tick(expiry - 800 - Date.now());
    await peerStore.write(initial);
    t.mock.timers.tick(50);
    await waitForView(t, service, (view) => view.state === state);
    await gatewayRead.entered;
    assert.equal(expiry - Date.now(), 750);
    assert.deepEqual((await store.read()).grant, initial);
    assert.deepEqual(posts, []);

    const retryAt = scheduledRenewal(events).dueAtMs;
    assert.ok(retryAt >= Date.now() && retryAt < expiry, 'expected a new renewal within the remaining refresh window');
    t.mock.timers.tick(Math.max(1, retryAt - Date.now()));
    await waitForView(t, service, (view) => view.state === 'ready' && view.accessExpiresAt !== initial.accessExpiresAt);
    assert.deepEqual(posts, [initial.refreshToken]);
    assert.equal((await store.read()).grant.refreshOperation.state, 'complete');
  });
}

test('a peer-restored expired grant renews within a short refresh window without a prior timer', sqliteTestOptions, async (t) => {
  const initial = { ...original, accessExpiresAt: new Date(start + 1500).toISOString(),
    refreshExpiresAt: new Date(start + 3800).toISOString() };
  const pending = pendingPeerGrant(initial);
  const { service, store, posts, events, openPeerStore } = await startHost(t, pending, { hydratedState: 'error' });
  assert.equal(service.getView().error, 'IAM_REAUTH_REQUIRED');
  assert.equal(events.some((row) => row.event === 'renewal-scheduled'), false);

  const refreshExpiry = Date.parse(initial.refreshExpiresAt);
  t.mock.timers.tick(refreshExpiry - Date.now() - 600);
  await openPeerStore().mutate((current) => {
    assert.deepEqual(current, pending);
    return initial;
  });
  assert.equal((await service.syncFromStore()).state, 'expired');
  assert.deepEqual(posts, []);
  t.mock.timers.tick(refreshExpiry - Date.now() - 1);
  await waitForView(t, service, (view) => view.state === 'ready' && view.accessExpiresAt !== initial.accessExpiresAt);
  assert.ok(Date.now() < refreshExpiry);
  assert.deepEqual(posts, [initial.refreshToken]);
  assert.equal((await store.read()).grant.refreshOperation.state, 'complete');
});

test('an unmatched peer receipt after lock recovery cannot authorize the session', sqliteTestOptions, async (t) => {
  const { service, peerStore, complete, posts, events, waitForRenewalLog } = await observePeerPendingAfterReadTimeout(t);
  await peerStore.write({
    ...complete, refreshOperation: { ...complete.refreshOperation, base: Buffer.alloc(32, 5).toString('base64url') },
  });
  t.mock.timers.tick(1000);
  await waitForRenewalLog(() => events.some((row) => row.event === 'store-sync' && row.reason === 'pending-result-unmatched'));
  assert.equal(service.getView().error, 'IAM_REAUTH_REQUIRED');
  assert.equal(service.getSession().signedIn, false);
  assert.deepEqual(posts, []);
});

test('a peer receipt after the lock recovery observation window stays rejected', sqliteTestOptions, async (t) => {
  const { service, handler, peerStore, complete, posts } = await observePeerPendingAfterReadTimeout(t);
  t.mock.timers.tick(5000);
  await peerStore.write(complete);
  t.mock.timers.tick(1000);
  const panel = await callRoute(handler, 'GET', 'view');
  assert.equal(panel.body.error, 'IAM_REAUTH_REQUIRED');
  assert.equal(service.getSession().signedIn, false);
  assert.deepEqual(posts, []);
});

async function hitPendingReadLock(t, host, afterMs) {
  const { blocker, service, store, pending, posts, events, waitForRenewalLog } = host;
  const lockTimeoutCount = () => events.filter((row) => row.event === 'store-sync' && row.reason === 'read-lock-timeout').length;
  const before = lockTimeoutCount();
  blocker.exec('BEGIN EXCLUSIVE');
  t.mock.timers.tick(afterMs);
  await waitForRenewalLog(() => lockTimeoutCount() > before);
  assert.equal(service.getView().error, 'IAM_REAUTH_REQUIRED');
  assert.equal(service.getSession().signedIn, false);
  assert.deepEqual(posts, []);
  blocker.exec('COMMIT');
  assert.deepEqual((await store.read()).grant, pending);
}

test('a retry after a second SQLite read timeout still adopts a receipt in the original window', sqliteTestOptions, async (t) => {
  const host = await observePeerPendingAfterReadTimeout(t);
  await hitPendingReadLock(t, host, 100);
  await host.peerStore.write(host.complete);
  t.mock.timers.tick(1000);
  const view = await waitForView(t, host.service, (current) => current.state === 'ready');
  assert.equal(view.accessExpiresAt, host.complete.accessExpiresAt);
  assert.deepEqual(host.posts, []);
});

test('a second SQLite read timeout does not extend the peer receipt window', sqliteTestOptions, async (t) => {
  const host = await observePeerPendingAfterReadTimeout(t);
  const deadline = Date.now() + 5000;
  await hitPendingReadLock(t, host, 4800);
  t.mock.timers.tick(deadline - Date.now());
  await host.peerStore.write(host.complete);
  t.mock.timers.tick(1000);
  const panel = await callRoute(host.handler, 'GET', 'view');
  assert.equal(panel.body.error, 'IAM_REAUTH_REQUIRED');
  assert.equal(host.service.getSession().signedIn, false);
  assert.deepEqual(host.posts, []);
});

async function holdMatchingPeerReceipt(t, { credentials, peerStore, complete }) {
  await peerStore.write(complete);
  const receiptRead = hold();
  t.after(receiptRead.release);
  const readRecord = credentials.readRecord.bind(credentials);
  let holdingReceipt = false;
  t.mock.method(credentials, 'readRecord', async (key) => {
    const record = await readRecord(key);
    if (key === DESKTOP_GRANT_KEY && record?.payload?.refreshOperation?.state === 'complete' && !holdingReceipt) {
      holdingReceipt = true;
      await receiptRead.pause();
    }
    return record;
  });
  t.mock.timers.tick(1000);
  await receiptRead.entered;
  return receiptRead.release;
}

for (const [scenario, binding] of [['withdrawn', null], ['replaced', {}]]) {
  test(`a matching peer receipt is fenced when same-provider atomic trust is ${scenario}`, sqliteTestOptions, async (t) => {
    const host = await observePeerPendingAfterReadTimeout(t);
    const { service, store, complete, posts, handler, setAtomicStoreBinding } = host;
    const releaseReceipt = await holdMatchingPeerReceipt(t, host);
    setAtomicStoreBinding(binding);
    releaseReceipt();
    await setImmediate();
    const panel = await callRoute(handler, 'GET', 'view');
    assert.equal(panel.body.error, 'IAM_REAUTH_REQUIRED');
    assert.equal(panel.body.principal, null);
    assert.equal(service.getSession().signedIn, false);
    assert.equal(service.getSession().principal, undefined);
    assert.equal(service.getPrincipal(), undefined);
    assert.deepEqual((await store.read()).grant, complete);
    assert.deepEqual(posts, []);
  });
}

test('sign-out fences a matching peer receipt already read by lock recovery', sqliteTestOptions, async (t) => {
  const host = await observePeerPendingAfterReadTimeout(t);
  const { service, store, posts } = host;
  const releaseReceipt = await holdMatchingPeerReceipt(t, host);
  assert.equal((await service.signOut()).view.state, 'signed-out');
  releaseReceipt();
  await setImmediate();
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(service.getView().state, 'signed-out');
  assert.equal(service.getSession().signedIn, false);
  assert.equal((await store.read()).grant, null);
  assert.deepEqual(posts, []);
});

test('dispose fences a matching peer receipt already read by lock recovery', sqliteTestOptions, async (t) => {
  const host = await observePeerPendingAfterReadTimeout(t);
  const { service, store, complete, posts } = host;
  const releaseReceipt = await holdMatchingPeerReceipt(t, host);
  await service.dispose();
  releaseReceipt();
  await setImmediate();
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(service.getView().state, 'signed-out');
  assert.equal(service.getSession().signedIn, false);
  assert.deepEqual((await store.read()).grant, complete);
  assert.deepEqual(posts, []);
});

test('a matching peer receipt from the previous SQLite provider cannot authorize the replacement', sqliteTestOptions, async (t) => {
  const host = await observePeerPendingAfterReadTimeout(t);
  const { service, store, complete, posts } = host;
  const releaseReceipt = await holdMatchingPeerReceipt(t, host);
  const replacement = host.replaceCredentials();
  await service.loadGatewayCredential({ force: true });
  releaseReceipt();
  await setImmediate();
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(service.getView().error, 'IAM_REAUTH_REQUIRED');
  assert.equal(service.getSession().signedIn, false);
  assert.deepEqual((await store.read()).grant, complete);
  assert.equal((await replacement.read()).grant, null);
  assert.deepEqual(posts, []);
});

function expireRefreshAfterClaim(t, credentials, refreshExpiry) {
  const modifyRecord = credentials.modifyRecord.bind(credentials);
  t.mock.method(credentials, 'modifyRecord', async (...args) => {
    const result = await modifyRecord(...args);
    if (args[0] === DESKTOP_GRANT_KEY && result?.payload?.refreshOperation?.state === 'pending') {
      assert.ok(Date.now() < refreshExpiry);
      // The claim is durable, but the caller has yet to resume from the await.
      t.mock.timers.setTime(refreshExpiry);
    }
    return result;
  });
}

for (const cold of [false, true]) {
  test(`refresh expiry after a durable claim prevents sending from ${cold ? 'a cold restored session' : 'an ordinary timer'}`, sqliteTestOptions, async (t) => {
    const initial = { ...original,
      accessExpiresAt: new Date(start + (cold ? 1500 : 5000)).toISOString(),
      refreshExpiresAt: new Date(start + (cold ? 3800 : 6000)).toISOString(),
    };
    const pending = cold ? pendingPeerGrant(initial) : initial;
    const { credentials, service, store, posts, events, openPeerStore } = await startHost(t, pending, {
      hydratedState: cold ? 'error' : 'ready',
      refreshSkewSeconds: 0,
    });
    const refreshExpiry = Date.parse(initial.refreshExpiresAt);
    if (cold) {
      t.mock.timers.tick(refreshExpiry - Date.now() - 600);
      await openPeerStore().mutate((current) => {
        assert.deepEqual(current, pending);
        return initial;
      });
      assert.equal((await service.syncFromStore()).state, 'expired');
    }

    expireRefreshAfterClaim(t, credentials, refreshExpiry);
    fireRenewal(t, events);
    await waitForView(t, service, (view) => view.state === 'error' || Date.parse(view.accessExpiresAt) > refreshExpiry);
    assert.deepEqual(posts, []);
    assert.equal(service.getView().error, 'IAM_REAUTH_REQUIRED');
    assert.deepEqual((await store.read()).grant, initial);
  });
}

test('refresh expiry after a durable claim keeps the still-valid access grant', sqliteTestOptions, async (t) => {
  const { credentials, service, store, posts } = await startHost(t, shortRefresh);
  const refreshExpiry = Date.parse(shortRefresh.refreshExpiresAt);
  expireRefreshAfterClaim(t, credentials, refreshExpiry);
  t.mock.timers.setTime(refreshExpiry - 500);

  assert.equal(await service.getAccessToken(), shortRefresh.accessToken);
  assert.equal(service.getView().state, 'ready');
  assert.equal(service.getView().renewal, 'unavailable');
  assert.deepEqual(posts, []);
  assert.deepEqual((await store.read()).grant, shortRefresh);
});

test('sign-out during SQLite read backoff fences the deferred renewal', sqliteTestOptions, async (t) => {
  const { blocker, store, service, posts, events, waitForRenewalLog } = await startHost(t);
  blocker.exec('BEGIN EXCLUSIVE');
  fireRenewal(t, events);
  await waitForRenewalLog(() => events.some((row) => row.event === 'renewal-failed'));
  assert.equal(service.getView().state, 'ready');
  blocker.exec('COMMIT');

  assert.equal((await service.signOut()).view.state, 'signed-out');
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(service.getView().state, 'signed-out');
  assert.equal((await store.read()).grant, null);
  assert.deepEqual(posts, []);
});

test('explicit sign-in waits for the trusted store after repeated SQLite read timeouts', sqliteTestOptions, async (t) => {
  const { blocker, store, service, posts, events, handler, setAtomicStoreBinding, waitForRenewalLog } = await startHost(t);
  const initial = service.getView();
  assert.equal(initial.state, 'ready');
  blocker.exec('BEGIN EXCLUSIVE');
  const { body: blocked } = await callRoute(handler, 'GET', 'view');
  assertUnavailable(service, blocked);
  assert.equal(blocked.canSignIn, true, 'the user can request a verified recovery');
  for (let i = 0; i < 2; i += 1) {
    const reply = await callRoute(handler, 'POST', 'sign-in');
    assert.equal(reply.statusCode, 503);
    assert.equal(reply.body.error.code, 'IAM_CREDENTIALS_UNAVAILABLE');
    assertUnavailable(service, service.getView());
    t.mock.timers.tick(1000);
    await waitForRenewalLog(() => events.filter((event) => event.reason === 'read-lock-timeout').length >= i + 2);
  }
  assert.deepEqual(posts, []);
  blocker.exec('COMMIT');
  await store.clear();
  setAtomicStoreBinding(null);
  const unverified = await callRoute(handler, 'POST', 'sign-in');
  assert.equal(unverified.statusCode, 503);
  assert.equal(unverified.body.error.code, 'IAM_CREDENTIALS_UNAVAILABLE');
  assertUnavailable(service, service.getView());

  setAtomicStoreBinding({});
  t.mock.timers.tick(1000);
  const recovered = await callRoute(handler, 'POST', 'sign-in');
  assert.equal(recovered.statusCode, 200);
  assert.equal(recovered.body.view.state, 'authenticating');
  assert.ok(recovered.body.authorizationUrl);
  assert.deepEqual(posts, []);
});

test('explicit recovery shares a durable read after a persistent storage error', sqliteTestOptions, async (t) => {
  const { credentials, service, handler, posts } = await startHost(t);
  const readRecord = credentials.readRecord.bind(credentials);
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  let available = false;
  let recoveryReads = 0;
  t.mock.method(credentials, 'readRecord', async (key) => {
    if (key === DESKTOP_GRANT_KEY) {
      if (!available) throw Object.assign(new Error('synthetic storage unavailable'), { code: 'CRED_LOCK_RECOVERY_FAILED' });
      recoveryReads += 1;
      entered.resolve();
      await resume.promise;
    }
    return readRecord(key);
  });

  await service.syncFromStore();
  assert.equal(service.getView().error, 'IAM_CREDENTIALS_UNAVAILABLE');
  const blocked = await callRoute(handler, 'POST', 'sign-in');
  assert.equal(blocked.statusCode, 503);
  assert.equal(blocked.body.error.code, 'IAM_CREDENTIALS_UNAVAILABLE');
  assert.equal(service.getView().signedIn, false);

  available = true;
  const retry = callRoute(handler, 'POST', 'sign-in');
  await entered.promise;
  const duplicate = callRoute(handler, 'POST', 'sign-in');
  assert.equal(service.getView().signedIn, false, 'a restored binding still needs its durable result');
  resume.resolve();
  for (const result of await Promise.all([retry, duplicate])) {
    assert.equal(result.statusCode, 200);
    assert.equal(result.body.authorizationUrl, null);
    assert.equal(result.body.view.state, 'ready');
  }
  assert.equal(recoveryReads, 1);
  assert.deepEqual(posts, []);
});

test('cancelling an explicit sign-in leaves the shared SQLite read able to recover', sqliteTestOptions, async (t) => {
  const { blocker, store, credentials, service, handler, posts } = await startHost(t);
  blocker.exec('BEGIN EXCLUSIVE');
  assertUnavailable(service, (await callRoute(handler, 'GET', 'view')).body);
  blocker.exec('COMMIT');
  await store.clear();

  const readRecord = credentials.readRecord.bind(credentials);
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  t.mock.method(credentials, 'readRecord', async (key) => {
    if (key === DESKTOP_GRANT_KEY) {
      entered.resolve();
      await resume.promise;
    }
    return readRecord(key);
  });
  t.mock.timers.tick(1000);
  await entered.promise;
  const retry = callRoute(handler, 'POST', 'sign-in');
  await setImmediate();
  await callRoute(handler, 'POST', 'cancel');
  resume.resolve();

  const result = await retry;
  assert.equal(result.statusCode, 409);
  assert.equal(result.body.error.code, 'IAM_ATTEMPT_CANCELLED');
  assert.equal(service.getView().state, 'signed-out');
  assert.deepEqual(posts, []);
});
