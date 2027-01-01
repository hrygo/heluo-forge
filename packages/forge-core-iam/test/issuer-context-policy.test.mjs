import test from 'node:test';
import assert from 'node:assert/strict';
import { createIamService } from '../src/service.mjs';
import { createGrantStore, DESKTOP_GRANT_KEY, GATEWAY_RECORD_KEY, GATEWAY_REF } from '../src/store.mjs';
import { MemoryCredentials } from './support/memory-credentials.mjs';
import { createAtomicGatewayFixture } from './support/atomic-gateway.mjs';

const issuerA = 'https://issuer-a.corp.example';
const issuerB = 'https://issuer-b.corp.example';
const clock = Date.parse('2026-11-02T00:00:00.000Z');
const config = {
  discoveryUrl: `${issuerA}/.well-known/openid-configuration`,
  clientId: 'synthetic-client',
  managedModels: { baseURL: 'https://gateway.corp.example/v1' },
};
const key = `uag-${'a'.repeat(32)}`;

// `discoveryFailures` lists the outcome of successive Discovery requests:
// `'network'` rejects like an unreachable host, `'captive-portal'` answers
// with a 200 HTML body (a lying but reachable endpoint), `'invalid-document'`
// returns a non-object JSON body, and an integer is returned as that HTTP
// status.
async function fixture(t, { trusted = false, gatewayTrusted = false, pin, grant = {}, discoveredIssuer = issuerA, fetchOther, discoveryFailures = [], discoveryFails = false } = {}) {
  let instant = clock;
  let discoveryGate = null;
  const failures = Array.isArray(discoveryFailures) ? [...discoveryFailures] : [];
  const credentials = new MemoryCredentials();
  const atomic = gatewayTrusted ? createAtomicGatewayFixture(credentials) : null;
  const store = createGrantStore(credentials);
  await store.write({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: issuerA, clientId: config.clientId, subject: 'synthetic-subject',
    refreshToken: 'synthetic-refresh', accessToken: 'synthetic-access', scope: 'openid',
    obtainedAt: new Date(clock - 3600000).toISOString(),
    accessExpiresAt: new Date(clock + 3600000).toISOString(), ...grant,
  });
  const original = structuredClone(await credentials.readRecord(DESKTOP_GRANT_KEY));
  const requests = [];
  const events = [];
  let mutations = 0;
  const modify = credentials.modifyRecord.bind(credentials);
  credentials.modifyRecord = (...args) => { mutations++; return modify(...args); };
  const service = createIamService({ ...config, ...(pin ? { issuer: pin } : {}) }, {
    credentials, now: () => instant, getOrigin: () => 'http://127.0.0.1:4567',
    logRenewal: (event, fields) => { events.push({ event, ...fields }); },
    ...(trusted ? { verifyAtomicStore: (candidate) => candidate === credentials } : {}),
    ...(atomic ? atomic.options : {}),
    fetch: async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method ?? 'GET' });
      if (String(url) === config.discoveryUrl) {
        if (discoveryFails) throw new Error('synthetic discovery failure');
        if (failures.length > 0) {
          const mode = failures.shift();
          if (mode === 'network') throw new Error('synthetic discovery failure');
          if (mode === 'captive-portal') {
            return new Response('<html>captive portal sign-in required</html>',
              { status: 200, headers: { 'content-type': 'text/html' } });
          }
          if (mode === 'invalid-document') return Response.json(null);
          if (Number.isInteger(mode)) return new Response(null, { status: mode });
          throw new Error(`unknown synthetic discovery failure: ${mode}`);
        }
        const gate = discoveryGate;
        discoveryGate = null;
        if (gate) {
          gate.entered.resolve();
          await gate.released.promise;
        }
        const issuer = gate?.issuer ?? discoveredIssuer;
        return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
      }
      if (fetchOther) return fetchOther(String(url), init);
      throw new Error('unexpected synthetic request; no real network is permitted');
    },
  });
  t.after(() => service.dispose());
  return { service, credentials, store, original, requests, events, mutations: () => mutations,
    advance: (milliseconds) => { instant += milliseconds; },
    pauseDiscovery: (issuer) => {
      const gate = { issuer, entered: Promise.withResolvers(), released: Promise.withResolvers() };
      discoveryGate = gate;
      t.after(gate.released.resolve);
      return { entered: gate.entered.promise, release: gate.released.resolve };
    },
  };
}

async function until(predicate, message) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(message);
}

function assertNoIdentity(service) {
  const view = service.getView();
  assert.notEqual(view.state, 'ready');
  assert.equal(view.principal, null);
}

test('concurrent cold syncs share one discovery resolution', async (t) => {
  const f = await fixture(t);
  const gate = f.pauseDiscovery(issuerA);
  const first = f.service.syncFromStore();
  const second = f.service.syncFromStore();
  await gate.entered;
  gate.release();
  await Promise.all([first, second]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.service.getView().state, 'ready');
  assert.equal(f.service.getView().principal, 'synthetic-subject');
  assert.equal(f.mutations(), 0);
});

test('a failed cold discovery attempt is not repeated by later syncs in the same process', async (t) => {
  const f = await fixture(t, { discoveryFails: true });
  await f.credentials.deleteRecord(DESKTOP_GRANT_KEY);
  await f.service.syncFromStore();
  await f.service.syncFromStore();
  assert.equal(f.service.getView().state, 'signed-out');
  assert.equal(f.requests.length, 1);
});

test('a transient cold discovery failure enters a retryable recovery state and preserves a saved grant', async (t) => {
  const f = await fixture(t, { discoveryFailures: ['network'] });
  await f.service.hydrate();
  const view = f.service.getView();
  assert.equal(view.state, 'unreachable');
  assert.equal(view.error, 'IAM_CREDENTIALS_UNAVAILABLE');
  assert.equal(view.signedIn, false);
  assert.equal(view.canSignIn, true);
  assert.equal(view.principal, null);
  assert.equal(f.requests.length, 1);
  assert.equal(f.mutations(), 0);
  assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
  const entry = f.events.find((row) => row.event === 'store-sync' && row.reason === 'discovery-unreachable');
  assert.ok(entry, 'the transient failure must be recorded');
  assert.equal(entry.stage, 'discovery');
  assert.equal(entry.causeCode, 'IAM_UNREACHABLE');
  assert.equal(entry.code, 'IAM_CREDENTIALS_UNAVAILABLE');
  assert.equal(entry.state, 'unreachable');
  assert.equal(entry.delayMs, 5000);
});

for (const [label, options] of [
  ['a malformed discovery document', { discoveryFailures: ['invalid-document'] }],
  ['a non-retryable discovery HTTP status', { discoveryFailures: [404] }],
]) {
  test(`a permanent cold discovery failure (${label}) still fails closed and preserves a saved grant`, async (t) => {
    const f = await fixture(t, options);
    await f.service.hydrate();
    assertNoIdentity(f.service);
    assert.equal(f.service.getView().state, 'error');
    assert.equal(f.service.getView().error, 'IAM_GRANT_CONTEXT_MISMATCH');
    assert.equal(f.requests.length, 1);
    assert.equal(f.mutations(), 0);
    assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
    assert.equal(f.events.some((row) => row.reason === 'discovery-unreachable'), false);
    // A permanent document failure is never retried by later syncs.
    await f.service.syncFromStore();
    assert.equal(f.requests.length, 1);
  });
}

test('a transient cold discovery failure recovers automatically on retry without a new sign-in', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t, { discoveryFailures: ['network'] });
  await f.service.hydrate();
  assert.equal(f.service.getView().state, 'unreachable');
  // Polls keep the recovery view instead of probing Discovery on every read.
  for (let poll = 0; poll < 3; poll += 1) {
    assert.equal((await f.service.syncFromStore()).state, 'unreachable');
  }
  assert.equal(f.requests.length, 1);
  t.mock.timers.tick(4999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.requests.length, 1);
  t.mock.timers.tick(1);
  await until(() => f.service.getView().state === 'ready', 'the scheduled discovery retry did not restore the session');
  assert.deepEqual(f.requests.map((request) => request.url), [config.discoveryUrl, config.discoveryUrl]);
  const view = f.service.getView();
  assert.equal(view.error, null);
  assert.equal(view.signedIn, true);
  assert.equal(view.principal, 'synthetic-subject');
  assert.equal(f.mutations(), 0);
  assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
  assert.equal(await f.service.resolveToken(), 'synthetic-access');
  const recovered = f.events.find((row) => row.event === 'store-sync' && row.reason === 'discovery-recovered');
  assert.ok(recovered, 'the recovery must be recorded');
  assert.equal(recovered.state, 'ready');
});

test('repeated transient discovery failures back off before a later retry restores the session', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t, { discoveryFailures: ['network', 503] });
  await f.service.hydrate();
  assert.equal(f.requests.length, 1);
  t.mock.timers.tick(5000);
  await until(() => f.requests.length === 2, 'the first discovery retry did not run');
  await until(() => f.events.filter((row) => row.reason === 'discovery-unreachable').length === 2,
    'the second transient failure was not recorded');
  assert.equal(f.service.getView().state, 'unreachable');
  const rows = f.events.filter((row) => row.reason === 'discovery-unreachable');
  assert.deepEqual(rows.map((row) => row.delayMs), [5000, 10000]);
  assert.equal(rows[1].causeCode, 'IAM_HTTP_ERROR');
  assert.equal(rows[1].httpStatus, 503);
  t.mock.timers.tick(9999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.requests.length, 2);
  t.mock.timers.tick(1);
  await until(() => f.service.getView().state === 'ready', 'the later discovery retry did not restore the session');
  assert.equal(f.requests.length, 3);
  assert.equal(f.service.getView().principal, 'synthetic-subject');
  assert.equal(f.mutations(), 0);
  assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
});

test('a deferred read after a lock timeout re-probes Discovery instead of reusing the cached transient failure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t, { discoveryFailures: ['network'] });
  // The first durable grant read hits a cross-process lock timeout, the same
  // early exit real SQLite contention produces during a cold start.
  const readRecord = f.credentials.readRecord.bind(f.credentials);
  let lockedReads = 1;
  f.credentials.readRecord = async (key) => {
    if (lockedReads > 0 && key === DESKTOP_GRANT_KEY) {
      lockedReads -= 1;
      const cause = new Error('synthetic read lock timeout');
      cause.code = 'CRED_LOCK_TIMEOUT';
      throw cause;
    }
    return readRecord(key);
  };
  await f.service.hydrate();
  assert.equal(f.service.getView().state, 'unreachable');
  assert.equal(f.service.getView().error, 'IAM_CREDENTIALS_UNAVAILABLE');
  assert.equal(f.requests.length, 1);
  const lockRow = f.events.find((row) => row.reason === 'read-lock-timeout');
  assert.ok(lockRow, 'the deferred read must be recorded');
  assert.equal(lockRow.causeCode, 'CRED_LOCK_TIMEOUT');
  assert.equal(lockRow.delayMs, 1000);
  // The deferred read re-probes Discovery itself; a stale cached transient
  // would keep the old failure and enter the 5s unreachable backoff instead
  // of restoring the session on this read.
  t.mock.timers.tick(1000);
  await until(() => f.service.getView().state === 'ready', 'the deferred read did not re-probe Discovery and restore the session');
  assert.deepEqual(f.requests.map((request) => request.url), [config.discoveryUrl, config.discoveryUrl]);
  assert.equal(f.events.some((row) => row.reason === 'discovery-unreachable'), false);
  assert.equal(f.service.getView().principal, 'synthetic-subject');
  assert.equal(f.mutations(), 0);
});

test('a captive portal discovery response backs off past the transport cap and still recovers on its own', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t, {
    discoveryFailures: ['captive-portal', 'captive-portal', 'captive-portal', 'captive-portal',
      'captive-portal', 'captive-portal', 'captive-portal'],
  });
  await f.service.hydrate();
  assert.equal(f.service.getView().state, 'unreachable');
  assert.equal(f.requests.length, 1);
  // Escalation keeps growing past the 30s transport cap instead of polling
  // the reachable-but-lying endpoint every 30s forever.
  for (const [index, delay] of [5000, 10000, 20000, 40000, 80000, 160000].entries()) {
    t.mock.timers.tick(delay);
    await until(() => f.events.filter((row) => row.reason === 'discovery-unreachable').length === index + 2
      && f.requests.length === index + 2, `captive-portal retry ${index + 1} did not run`);
  }
  const rows = f.events.filter((row) => row.reason === 'discovery-unreachable');
  assert.deepEqual(rows.map((row) => row.delayMs), [5000, 10000, 20000, 40000, 80000, 160000, 300000]);
  assert.ok(rows.every((row) => row.causeCode === 'IAM_INVALID_RESPONSE'), 'every failure must be the invalid-response cause');
  assert.ok(rows[3].delayMs > 30000, 'the escalation must leave the transport cap behind');
  // Once the portal session completes, the next probe restores the session
  // without a new sign-in.
  t.mock.timers.tick(300000);
  await until(() => f.service.getView().state === 'ready', 'the post-portal probe did not restore the session');
  assert.equal(f.requests.length, 8);
  assert.equal(f.service.getView().principal, 'synthetic-subject');
  assert.equal(f.service.getView().error, null);
  assert.equal(f.mutations(), 0);
  assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
});

test('transport-level discovery failures keep the 30s backoff cap', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t, {
    discoveryFailures: ['network', 'network', 'network', 'network', 'network'],
  });
  await f.service.hydrate();
  assert.equal(f.service.getView().state, 'unreachable');
  for (const [index, delay] of [5000, 10000, 20000, 30000].entries()) {
    t.mock.timers.tick(delay);
    await until(() => f.events.filter((row) => row.reason === 'discovery-unreachable').length === index + 2
      && f.requests.length === index + 2, `transport retry ${index + 1} did not run`);
  }
  const rows = f.events.filter((row) => row.reason === 'discovery-unreachable');
  assert.deepEqual(rows.map((row) => row.delayMs), [5000, 10000, 20000, 30000, 30000]);
  // A dead network probes again sooner than a captive portal would.
  t.mock.timers.tick(30000);
  await until(() => f.service.getView().state === 'ready', 'the post-outage probe did not restore the session');
  assert.equal(f.requests.length, 6);
  assert.equal(f.service.getView().principal, 'synthetic-subject');
  assert.equal(f.mutations(), 0);
});

for (const trusted of [false, true]) {
  test(`cold discovery-only resolveToken refuses V1 without issuer context, atomicTrusted=${trusted}`, async (t) => {
    const f = await fixture(t, { trusted });
    await assert.rejects(f.service.resolveToken(), { code: 'IAM_GRANT_CONTEXT_MISMATCH' });
    assertNoIdentity(f.service);
    assert.equal(f.requests.length, 0);
    assert.equal(f.mutations(), 0);
    assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
  });
  for (const operation of ['hydrate', 'syncFromStore']) {
    test(`cold discovery-only ${operation} resolves the document issuer before restoring V1, atomicTrusted=${trusted}`, async (t) => {
      const f = await fixture(t, { trusted });
      await f.service[operation]();
      assert.equal(f.requests.length, 1);
      assert.equal(f.requests[0].url, config.discoveryUrl);
      const view = f.service.getView();
      assert.equal(view.state, 'ready');
      assert.equal(view.principal, 'synthetic-subject');
      assert.equal(f.mutations(), 0);
      assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
    });
  }
  test(`cold discovery-only hydrate refuses V1 when the document declares another issuer, atomicTrusted=${trusted}`, async (t) => {
    const f = await fixture(t, { trusted, discoveredIssuer: issuerB });
    await f.service.hydrate();
    assertNoIdentity(f.service);
    assert.equal(f.service.getView().error, 'IAM_GRANT_CONTEXT_MISMATCH');
    assert.equal(f.requests.length, 1);
    assert.equal(f.mutations(), 0);
    assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
  });
  test(`cold discovery-only hydrate resolves the issuer but leaves a pending rotation unbound, atomicTrusted=${trusted}`, async (t) => {
    const f = await fixture(t, { trusted, grant: {
      accessExpiresAt: new Date(clock - 60000).toISOString(),
      refreshOperation: { version: 1, state: 'pending', id: 'a'.repeat(42) + 'A', base: 'b'.repeat(42) + 'A' },
    } });
    await f.service.hydrate();
    assertNoIdentity(f.service);
    assert.equal(f.service.getView().error, 'IAM_REAUTH_REQUIRED');
    assert.equal(f.requests.length, 1);
    assert.equal(f.mutations(), 0);
    assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
  });
  for (const state of ['expired', 'pending']) {
    test(`cold discovery-only ${state} resolveToken cannot trigger refresh or claim, atomicTrusted=${trusted}`, async (t) => {
      const f = await fixture(t, { trusted, grant: {
        accessExpiresAt: new Date(clock - 60000).toISOString(),
        ...(state === 'pending' ? { refreshOperation: {
          version: 1, state: 'pending', id: 'a'.repeat(42) + 'A', base: 'b'.repeat(42) + 'A',
        } } : {}),
      } });
      await assert.rejects(f.service.resolveToken(), { code: 'IAM_GRANT_CONTEXT_MISMATCH' });
      assertNoIdentity(f.service);
      assert.equal(f.requests.length, 0);
      assert.equal(f.mutations(), 0);
      assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
    });
  }
  test(`gateway save cannot adopt an unbound V1 subject, atomicTrusted=${trusted}`, async (t) => {
    const f = await fixture(t, { trusted, gatewayTrusted: true });
    await assert.rejects(f.service.saveGatewayCredential({ key }), { code: 'IAM_GRANT_CONTEXT_MISMATCH' });
    assert.equal(await f.credentials.resolve(GATEWAY_REF), undefined);
    assert.equal(await f.credentials.readRecord(GATEWAY_RECORD_KEY), undefined);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
  });
}

for (const operation of ['hydrate', 'syncFromStore', 'resolveToken']) {
  test(`explicit matching issuer preserves offline identified V1 ${operation} without atomic verifier`, async (t) => {
    const f = await fixture(t, { pin: issuerA });
    if (operation === 'resolveToken') assert.equal(await f.service.resolveToken() === 'synthetic-access', true);
    else await f.service[operation]();
    assert.equal(f.service.getView().state, 'ready');
    assert.equal(f.service.getView().principal, 'synthetic-subject');
    assert.equal(f.requests.length, 0);
    assert.equal(f.mutations(), 0);
    assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
  });
  test(`explicit wrong issuer rejects V1 ${operation} offline`, async (t) => {
    const f = await fixture(t, { pin: issuerB });
    if (operation === 'resolveToken') {
      await assert.rejects(f.service.resolveToken(), { code: 'IAM_GRANT_CONTEXT_MISMATCH' });
    } else await f.service[operation]();
    assertNoIdentity(f.service);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
  });
  test(`this instance's verified discovery issuer permits V1 ${operation}`, async (t) => {
    const f = await fixture(t, { trusted: true });
    await f.service.startSignIn();
    await f.service.cancelSignIn();
    assert.equal(f.requests.length, 1);
    if (operation === 'resolveToken') assert.equal(await f.service.resolveToken() === 'synthetic-access', true);
    else await f.service[operation]();
    assert.equal(f.service.getView().state, 'ready');
    assert.equal(f.service.getView().principal, 'synthetic-subject');
    assert.equal(f.requests.length, 1);
    assert.equal(f.mutations(), 0);
    assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
  });
}

test('gateway save accepts a bound IAM subject with exact gateway capability and no grant verifier', async (t) => {
  const f = await fixture(t, { pin: issuerA, gatewayTrusted: true });
  await f.service.saveGatewayCredential({ key });
  assert.equal((await f.credentials.readRecord(GATEWAY_RECORD_KEY)).payload.ownerSubject, 'synthetic-subject');
  assert.equal(f.requests.length, 0);
  assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
});

test('verified metadata context is instance-local, not inherited by another service over the same record', async (t) => {
  const f = await fixture(t, { trusted: true });
  await f.service.startSignIn();
  await f.service.cancelSignIn();
  assert.equal(await f.service.resolveToken() === 'synthetic-access', true);
  const cold = createIamService(config, { credentials: f.credentials, now: () => clock,
    fetch: async () => { throw new Error('cold instance must not fetch'); } });
  t.after(() => cold.dispose());
  await assert.rejects(cold.resolveToken(), { code: 'IAM_GRANT_CONTEXT_MISMATCH' });
  assertNoIdentity(cold);
  assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
});

for (const discoveredIssuer of [issuerA, issuerB]) {
  test(`gateway save requires matching verified metadata issuer, discovered=${discoveredIssuer === issuerA ? 'matching' : 'wrong'}`, async (t) => {
    const f = await fixture(t, { trusted: true, gatewayTrusted: true, discoveredIssuer });
    await f.service.startSignIn();
    await f.service.cancelSignIn();
    if (discoveredIssuer === issuerA) {
      await f.service.saveGatewayCredential({ key });
      assert.equal((await f.credentials.readRecord(GATEWAY_RECORD_KEY)).payload.ownerSubject, 'synthetic-subject');
    } else {
      await assert.rejects(f.service.saveGatewayCredential({ key }), { code: 'IAM_GRANT_CONTEXT_MISMATCH' });
      assert.equal(await f.credentials.resolve(GATEWAY_REF), undefined);
    }
    assert.equal(f.requests.length, 1);
    assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
  });
}

function pauseGrantRead(t, credentials) {
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  const original = credentials.readRecord.bind(credentials);
  let armed = true;
  credentials.readRecord = async (recordKey) => {
    const record = await original(recordKey);
    if (armed && recordKey === DESKTOP_GRANT_KEY) {
      armed = false;
      entered.resolve();
      await released.promise;
    }
    return record;
  };
  t.after(released.resolve);
  return { entered: entered.promise, release: released.resolve };
}

async function beginLateDiscovery(f, issuer) {
  f.advance(5 * 60 * 1000 + 1);
  const gate = f.pauseDiscovery(issuer);
  const cancelled = f.service.startSignIn().then(() => 'accepted', (error) => error.code);
  await gate.entered;
  await f.service.cancelSignIn();
  // loadMetadata can still validate its result after cancellation. This models
  // an earlier request publishing a new cache without changing the later epoch.
  return async () => {
    gate.release();
    assert.equal(await cancelled, 'IAM_ATTEMPT_CANCELLED');
  };
}

for (const operation of ['syncFromStore', 'saveGatewayCredential', 'resolveToken']) {
  for (const contextAtStart of ['unknown', 'issuer-a']) {
    test(`${operation} freezes its ${contextAtStart} context before awaiting a grant read`, async (t) => {
      const f = await fixture(t, { trusted: true, gatewayTrusted: operation === 'saveGatewayCredential' });
      if (contextAtStart === 'issuer-a') {
        await f.service.startSignIn();
        await f.service.cancelSignIn();
      }
      const finishDiscovery = await beginLateDiscovery(f, contextAtStart === 'unknown' ? issuerA : issuerB);
      const readGate = pauseGrantRead(t, f.credentials);
      const pending = (operation === 'saveGatewayCredential'
        ? f.service.saveGatewayCredential({ key }) : f.service[operation]())
        .then((value) => ({ value }), (error) => ({ error: error.code }));
      await readGate.entered;
      await finishDiscovery();
      readGate.release();
      const result = await pending;
      if (contextAtStart === 'unknown') {
        if (operation === 'syncFromStore') {
          // The cold start owns the context: it resolves Discovery before the
          // grant read, so the later publication of the same issuer cannot
          // change the outcome.
          assert.equal(f.service.getView().state, 'ready');
          assert.equal(f.service.getView().principal, 'synthetic-subject');
          assert.equal(await f.service.resolveToken() === 'synthetic-access', true);
        } else {
          assert.equal(result.error, 'IAM_GRANT_CONTEXT_MISMATCH');
          assert.equal(await f.credentials.resolve(GATEWAY_REF), undefined);
          // A new operation may use the metadata now known to this instance.
          assert.equal(await f.service.resolveToken() === 'synthetic-access', true);
        }
      } else {
        assert.equal(result.error, undefined);
        if (operation === 'saveGatewayCredential') {
          assert.equal((await f.credentials.readRecord(GATEWAY_RECORD_KEY)).payload.ownerSubject, 'synthetic-subject');
        } else {
          assert.equal(f.service.getView().state, 'ready');
          if (operation === 'resolveToken') assert.equal(result.value === 'synthetic-access', true);
        }
        // The newer issuer B context must not authorize the issuer A record.
        await assert.rejects(f.service.resolveToken(), { code: 'IAM_GRANT_CONTEXT_MISMATCH' });
      }
      assert.deepEqual(await f.credentials.readRecord(DESKTOP_GRANT_KEY), f.original);
      assert.equal(f.requests.length, contextAtStart === 'issuer-a' || operation === 'syncFromStore' ? 2 : 1);
    });
  }
}

test('an issuer B caller cannot join an issuer A refresh promise after late metadata publication', async (t) => {
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  t.after(released.resolve);
  const f = await fixture(t, { trusted: true,
    grant: { accessExpiresAt: new Date(clock + 60000).toISOString() },
    fetchOther: async (url, init) => {
      if (url === `${issuerA}/jwks`) return Response.json({ keys: [] });
      if (url === `${issuerA}/token` && init.method === 'POST') {
        entered.resolve();
        await released.promise;
        return Response.json({ access_token: 'synthetic-rotated-access',
          refresh_token: 'synthetic-rotated-refresh', token_type: 'Bearer', expires_in: 3600 });
      }
      throw new Error('unexpected synthetic issuer endpoint');
    },
  });
  await f.service.startSignIn();
  await f.service.cancelSignIn();
  const finishDiscoveryB = await beginLateDiscovery(f, issuerB);
  const first = f.service.resolveToken().then((token) => ({ accepted: token === 'synthetic-rotated-access' }),
    (error) => ({ error: error.code }));
  await entered.promise;
  await finishDiscoveryB();
  const second = f.service.resolveToken().then(() => 'accepted', (error) => error.code);
  released.resolve();
  assert.deepEqual(await first, { accepted: true });
  assert.equal(await second, 'IAM_GRANT_CONTEXT_MISMATCH');
  const persisted = await f.credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(persisted.payload.issuer, issuerA);
  assert.equal(persisted.payload.refreshToken === 'synthetic-rotated-refresh', true);
  assert.equal(persisted.payload.refreshOperation.state, 'complete');
  assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
});
