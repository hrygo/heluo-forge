import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createIamService } from './support/trusted-service.mjs';
import { createIamService as createRawIamService } from '../src/service.mjs';
import { validateConfig } from '../src/config.mjs';
import { createGrantStore, DESKTOP_GRANT_KEY } from '../src/store.mjs';
import { seedGateway } from './support/atomic-gateway.mjs';
import { MemoryCredentials } from './support/memory-credentials.mjs';
import { startMockOidc } from './support/mock-oidc.mjs';

function configFor(mock, overrides = {}) {
  return validateConfig({
    ...mock.endpoints,
    clientId: mock.clientId,
    gatewayResource: 'https://gateway.corp.example',
    redirectUri: 'http://127.0.0.1:4567/iam/callback',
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

test('a callback write committed then reported failed is tombstoned and cannot hydrate', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  class CommitThenThrow extends MemoryCredentials {
    first = true;
    async modifyRecord(key, mutate) {
      const result = await super.modifyRecord(key, mutate);
      if (key === DESKTOP_GRANT_KEY && this.first) {
        this.first = false;
        throw new Error('synthetic lost commit acknowledgement');
      }
      return result;
    }
  }
  const credentials = new CommitThenThrow();
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  await assert.rejects(service.handleCallback(location), { code: 'IAM_CREDENTIALS_CLEAR_FAILED' });
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), { kind: 'grant', payload: { version: 1, type: 'heluo-iam-session-tombstone' } });
  assert.deepEqual(await createGrantStore(credentials).read(), { ok: true, grant: null });
  const restored = createIamService(configFor(mock), { credentials });
  assert.notEqual((await restored.hydrate()).state, 'ready');
});

test('authorization-code + PKCE completes over HTTP without opt-in and stores only a validated grant', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  const view = await service.handleCallback(location);
  assert.equal(view.state, 'ready');
  assert.equal(view.principal, 'E1001');
  const record = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(record.kind, 'grant');
  assert.equal(record.payload.subject, 'E1001');
  assert.equal(record.payload.idToken, undefined);
  // V1 no longer derives a model credential from the IAM access token.
  assert.equal(await credentials.resolve('ENTERPRISE_ACCESS_TOKEN'), undefined);
});

test('the Host reads only the desktop session and leaves a legacy record intact', async (t) => {
  const mock = await startMockOidc();
  const credentials = new MemoryCredentials();
  let now = Date.now();
  const service = createIamService(configFor(mock), { credentials, now: () => now });
  t.after(async () => { await service.dispose(); await mock.close(); });
  // A grant written by a pre-upgrade release under the retired key is not a session.
  const legacy = { kind: 'grant', payload: {
    version: 1, issuer: mock.issuer, clientId: mock.clientId, subject: 'legacy-user',
    scope: 'openid', obtainedAt: '2030-01-01T00:00:00.000Z', refreshToken: 'legacy-refresh',
    accessToken: 'legacy-access', accessExpiresAt: '2099-01-01T00:00:00.000Z',
    sessionInstanceId: Buffer.alloc(32, 9).toString('base64url'),
  } };
  await credentials.modifyRecord('heluo-iam/session', () => legacy);
  const initial = await service.hydrate();
  assert.equal(initial.state, 'signed-out');
  assert.equal(initial.loginPresentation, 'desktop');
  const login = await authorize(service);
  // The desktop login window reads the attempt deadline; every attempt carries it.
  assert.equal(login.started.attemptExpiresAt, now + 30_000);
  now += 1_000;
  const repeated = await service.startSignIn();
  assert.equal(repeated.authorizationUrl, login.started.authorizationUrl);
  assert.equal(repeated.attemptExpiresAt, login.started.attemptExpiresAt);
  const result = await service.handleCallback(login.location);
  assert.equal(result.state, 'ready');
  assert.equal(result.loginPresentation, 'desktop');
  const grant = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(grant.payload.subject, 'E1001');
  assert.notEqual(grant.payload.sessionInstanceId, legacy.payload.sessionInstanceId);
  // The retired record was never read as a session and never rewritten.
  assert.deepEqual(await credentials.readRecord('heluo-iam/session'), legacy);
  const exit = await service.signOut();
  assert.equal(exit.revocation, 'ok');
  assert.equal(exit.view.state, 'signed-out');
  // RP-initiated logout is retired: the sign-out result carries no logout URL.
  assert.equal('logoutUrl' in exit, false);
  assert.deepEqual(await credentials.readRecord('heluo-iam/session'), legacy);
});

test('a login callback neither reads nor overwrites a legacy record written during authorization', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  t.after(() => service.dispose());
  const { location } = await authorize(service);
  const legacy = { kind: 'grant', payload: {
    version: 1, issuer: mock.issuer, clientId: mock.clientId, subject: 'old-user',
    scope: 'openid', obtainedAt: '2030-01-01T00:00:00.000Z', refreshToken: 'old-refresh',
    accessToken: 'old-access', accessExpiresAt: '2099-01-01T00:00:00.000Z',
    sessionInstanceId: Buffer.alloc(32, 5).toString('base64url'),
  } };
  await credentials.modifyRecord('heluo-iam/session', () => legacy);
  // The retired key is a different record: the callback completes and stores the
  // login under the desktop key instead of adopting or clearing that leftover.
  const view = await service.handleCallback(location);
  assert.equal(view.state, 'ready');
  assert.deepEqual(await credentials.readRecord('heluo-iam/session'), legacy);
  const grant = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(grant.payload.subject, 'E1001');
  assert.equal(mock.counts.refresh, 0);
});

test('resolveToken refreshes a near-expiry access token and rotates the refresh token', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock, { refreshSkewSeconds: 7200 }), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);

  const first = await service.resolveToken();
  assert.equal(first, 'access-2');
  const record = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.notEqual(record.payload.refreshToken, 'refresh-initial');
  assert.equal(record.payload.accessToken, 'access-2');
  assert.equal(await credentials.resolve('ENTERPRISE_ACCESS_TOKEN'), undefined);
  assert.equal(service.getView().state, 'ready');
});

test('refresh preserves the callback session ID across pending and complete', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  let release;
  let entered;
  const waiting = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  const service = createIamService(configFor(mock, { refreshSkewSeconds: 7200 }), {
    credentials,
    fetch: async (url, init) => {
      if (String(url).endsWith('/token') && String(init?.body).includes('grant_type=refresh_token')) {
        entered();
        await gate;
      }
      return fetch(url, init);
    },
  });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const initial = (await credentials.readRecord(DESKTOP_GRANT_KEY)).payload;
  assert.match(initial.sessionInstanceId, /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);
  const refresh = service.resolveToken();
  await waiting;
  const pending = (await credentials.readRecord(DESKTOP_GRANT_KEY)).payload;
  assert.equal(pending.refreshOperation.state, 'pending');
  assert.equal(pending.sessionInstanceId, initial.sessionInstanceId);
  release();
  await refresh;
  const complete = (await credentials.readRecord(DESKTOP_GRANT_KEY)).payload;
  assert.equal(complete.refreshOperation.state, 'complete');
  assert.equal(complete.sessionInstanceId, initial.sessionInstanceId);
});

test('a tombstoned pending grant cannot be revived by a late refresh completion', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  let release;
  let entered;
  const waiting = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  const service = createIamService(configFor(mock, { refreshSkewSeconds: 7200 }), {
    credentials,
    fetch: async (url, init) => {
      if (String(url).endsWith('/token') && String(init?.body).includes('grant_type=refresh_token')) {
        const response = await fetch(url, init);
        entered();
        await gate;
        return response;
      }
      return fetch(url, init);
    },
  });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const original = (await credentials.readRecord(DESKTOP_GRANT_KEY)).payload;
  const refresh = service.resolveToken();
  const rejected = assert.rejects(refresh, { code: 'IAM_REAUTH_REQUIRED' });
  await waiting;
  const pending = (await credentials.readRecord(DESKTOP_GRANT_KEY)).payload;
  assert.equal(pending.refreshOperation.state, 'pending');
  assert.equal(pending.sessionInstanceId, original.sessionInstanceId);
  assert.equal((await createGrantStore(credentials, { verifyAtomicStore: (instance) => instance === credentials }).discardCallbackGrant(original)).ok, true);
  release();
  await rejected;
  assert.deepEqual(await createGrantStore(credentials).read(), { ok: true, grant: null });
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), { kind: 'grant', payload: { version: 1, type: 'heluo-iam-session-tombstone' } });
});

test('login and refresh ID tokens bind at_hash to their corresponding access tokens', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let wrongHash = false;
  let refreshPhase = false;
  let jwksCalls = 0;
  const fakeFetch = async (url, init) => {
    if (String(url).endsWith('/jwks')) {
      jwksCalls += 1;
      return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: refreshPhase ? 'refresh-key' : 'login-key', use: 'sig' }] });
    }
    const response = await fetch(url, init);
    if (!String(url).endsWith('/token') || !response.ok) return response;
    const body = await response.json();
    const claims = JSON.parse(Buffer.from(body.id_token.split('.')[1], 'base64url').toString('utf8'));
    const access = wrongHash ? 'different-access-token' : body.access_token;
    claims.at_hash = createHash('sha256').update(access).digest().subarray(0, 16).toString('base64url');
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: refreshPhase ? 'refresh-key' : 'login-key' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
    body.id_token = `${header}.${payload}.${signature}`;
    return Response.json(body);
  };

  const badCredentials = new MemoryCredentials();
  const badLogin = createIamService(configFor(mock), { credentials: badCredentials, fetch: fakeFetch });
  const badCallback = await authorize(badLogin);
  wrongHash = true;
  await assert.rejects(badLogin.handleCallback(badCallback.location), { code: 'IAM_ID_TOKEN_AT_HASH' });
  assert.equal(await badCredentials.readRecord(DESKTOP_GRANT_KEY), undefined);
  assert.equal(mock.counts.revoke, 1, 'a rejected ID token revokes only its issued access token once');
  assert.equal(mock.revoked.size, 1);

  wrongHash = false;
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock, { refreshSkewSeconds: 7200 }), { credentials, fetch: fakeFetch });
  const { location } = await authorize(service);
  assert.equal((await service.handleCallback(location)).state, 'ready');
  refreshPhase = true;
  assert.equal(await service.resolveToken(), 'access-3');
  assert.equal(jwksCalls, 3, 'refresh retries with the newly rotated signing key');
  wrongHash = true;
  const beforeFailure = structuredClone(await credentials.readRecord(DESKTOP_GRANT_KEY));
  const beforeRequests = mock.counts.token;
  await assert.rejects(service.resolveToken(), { code: 'IAM_REAUTH_REQUIRED' });
  const pending = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(pending.payload.refreshOperation.state, 'pending');
  assert.deepEqual({ ...pending.payload, refreshOperation: beforeFailure.payload.refreshOperation }, beforeFailure.payload);
  assert.notEqual(service.getView().state, 'ready');
  assert.equal(mock.counts.token, beforeRequests + 1);
  await assert.rejects(service.resolveToken(), { code: 'IAM_REAUTH_REQUIRED' });
  assert.equal(mock.counts.token, beforeRequests + 1, 'a pending refresh must not be resent');
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), pending);
});

test('a second service hydrates a stored grant without exposing tokens', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const first = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(first);
  await first.handleCallback(location);

  const second = createIamService(configFor(mock), { credentials });
  const view = await second.hydrate();
  assert.equal(view.state, 'ready');
  assert.equal(view.principal, 'E1001');
  assert.equal('accessToken' in view, false);
  assert.equal('refreshToken' in view, false);
});

test('signOut clears the IAM record and revokes the access token with a GET', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const grant = (await credentials.readRecord(DESKTOP_GRANT_KEY)).payload;

  const result = await service.signOut();
  assert.equal(result.view.state, 'signed-out');
  assert.equal('logoutUrl' in result, false);
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), { kind: 'grant', payload: { version: 1, type: 'heluo-iam-session-tombstone' } });
  assert.equal((await createGrantStore(credentials).read()).grant, null);
  assert.equal(await credentials.resolve('ENTERPRISE_ACCESS_TOKEN'), undefined);
  assert.equal(mock.revoked.has(grant.accessToken), true);
  assert.equal(mock.revoked.has(grant.refreshToken), false, 'the refresh token cannot be revoked');
  assert.equal(mock.counts.revokeAccess, 1);
  assert.equal(mock.counts.revokePost, 0, 'sign-out must not send the RFC 7009 refresh-token request');
  assert.equal(mock.lastRevokeAccess.set.token, grant.accessToken);
  assert.equal(mock.lastRevokeAccess.set.authorization, null, 'revocation must not authenticate the client');
});

test('a mismatched callback state is rejected without signing in', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  await authorize(service);
  await assert.rejects(
    () => service.handleCallback('http://127.0.0.1:4567/iam/callback?code=x&state=wrong'),
    (error) => error.code === 'IAM_STATE_MISMATCH',
  );
  assert.equal(service.getView().state, 'authenticating');
  assert.equal(await credentials.readRecord(DESKTOP_GRANT_KEY), undefined);
});

test('callback requires the attempt redirect origin, path and port without consuming it', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const service = createIamService(configFor(mock), { credentials: new MemoryCredentials() });
  const { location } = await authorize(service);
  for (const mutate of [
    (url) => { url.port = '4568'; },
    (url) => { url.hostname = 'localhost'; },
    (url) => { url.pathname = '/other/callback'; },
    (url) => { url.protocol = 'https:'; },
  ]) {
    const wrong = new URL(location);
    mutate(wrong);
    await assert.rejects(service.handleCallback(wrong.href), { code: 'IAM_CALLBACK_INVALID' });
    assert.equal(service.getView().state, 'authenticating');
  }
  assert.equal(mock.counts.token, 0);
  assert.equal((await service.handleCallback(location)).state, 'ready');
  assert.equal(mock.counts.token, 1);
});

test('callback issuer is optional but must exactly match the metadata issuer if present', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  for (const issuer of [undefined, mock.issuer, `${mock.issuer}/`, 'https://evil.example']) {
    const credentials = new MemoryCredentials();
    const service = createIamService(configFor(mock), { credentials });
    const { location } = await authorize(service);
    const callback = new URL(location);
    if (issuer !== undefined) callback.searchParams.set('iss', issuer);
    const before = mock.counts.token;
    if (issuer === undefined || issuer === mock.issuer) {
      assert.equal((await service.handleCallback(callback.href)).state, 'ready');
      assert.equal(mock.counts.token, before + 1);
    } else {
      await assert.rejects(service.handleCallback(callback.href), { code: 'IAM_CALLBACK_ISSUER' });
      assert.equal(mock.counts.token, before);
      assert.equal(await credentials.readRecord(DESKTOP_GRANT_KEY), undefined);
    }
  }
});

test('invalid issuer and malformed authorization errors leave a valid attempt usable', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const service = createIamService(configFor(mock), { credentials: new MemoryCredentials() });
  const { location } = await authorize(service);
  const errorCallback = new URL(location);
  errorCallback.searchParams.delete('code');
  errorCallback.searchParams.set('error', 'access_denied');
  errorCallback.searchParams.set('iss', `${mock.issuer}/`);
  await assert.rejects(service.handleCallback(errorCallback.href), { code: 'IAM_CALLBACK_ISSUER' });
  errorCallback.searchParams.delete('iss');
  errorCallback.searchParams.append('state', errorCallback.searchParams.get('state'));
  await assert.rejects(service.handleCallback(errorCallback.href), { code: 'IAM_CALLBACK_INVALID' });
  assert.equal(service.getView().state, 'authenticating');
  assert.equal((await service.handleCallback(location)).state, 'ready');
});

test('an expired attempt rejects a callback without exchanging its code', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let clock = Date.now();
  const service = createIamService(configFor(mock), { credentials: new MemoryCredentials(), now: () => clock });
  const { location } = await authorize(service);
  clock += 31000;
  await assert.rejects(service.handleCallback(location), { code: 'IAM_ATTEMPT_EXPIRED' });
  assert.equal(mock.counts.token, 0);
  assert.equal(service.getView().state, 'error');
});

// A terminal without time sync is a few minutes behind the issuer. The issuer
// stamps `iat` with its own clock, so the callback must still accept the token:
// the exchange, the signature and every claim already proved it genuine, and
// this device being slow says nothing about the token. Tolerance is 300 s.
test('a terminal clock a few minutes behind the issuer still completes sign-in', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let clock = Date.now() - 180_000;
  const service = createIamService(configFor(mock), { credentials: new MemoryCredentials(), now: () => clock });
  const { location } = await authorize(service);
  const view = await service.handleCallback(location);
  assert.equal(view.state, 'ready');
  assert.equal(view.principal, 'E1001');
});

test('a terminal clock beyond the tolerance fails sign-in with the clock code and keeps the cause', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let clock = Date.now() - 420_000;
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials, now: () => clock });
  const { location } = await authorize(service);
  await assert.rejects(service.handleCallback(location), { code: 'IAM_ID_TOKEN_ISSUED_AT' });
  // The view keeps the exact cause so the panel can tell a clock problem from a
  // server one, and no grant was stored.
  assert.equal(service.getView().state, 'error');
  assert.equal(service.getView().error, 'IAM_ID_TOKEN_ISSUED_AT');
  assert.equal(await credentials.readRecord(DESKTOP_GRANT_KEY), undefined);
});

test('an attempt that expires during token exchange cannot persist a late grant', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let clock = Date.now();
  let entered;
  let release;
  const enteredToken = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), {
    credentials, now: () => clock,
    fetch: async (url, init) => {
      if (String(url).endsWith('/token')) { entered(); await gate; }
      return fetch(url, init);
    },
  });
  const { location } = await authorize(service);
  const pending = service.handleCallback(location);
  const rejected = assert.rejects(pending, { code: 'IAM_ATTEMPT_EXPIRED' });
  await enteredToken;
  clock += 31000;
  release();
  await rejected;
  assert.equal(service.getView().state, 'error');
  assert.equal(await credentials.readRecord(DESKTOP_GRANT_KEY), undefined);
});

test('an expired attempt rejects an authorization error as expired', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let clock = Date.now();
  const service = createIamService(configFor(mock), { credentials: new MemoryCredentials(), now: () => clock });
  const { location } = await authorize(service);
  const callback = new URL(location);
  callback.searchParams.delete('code');
  callback.searchParams.set('error', 'access_denied');
  clock += 31000;
  await assert.rejects(service.handleCallback(callback.href), { code: 'IAM_ATTEMPT_EXPIRED' });
  assert.equal(service.getView().error, 'IAM_ATTEMPT_EXPIRED');
  assert.equal(mock.counts.token, 0);
});

test('a token failure after the attempt deadline is reported as expired', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let clock = Date.now();
  let entered;
  let release;
  const enteredToken = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), {
    credentials, now: () => clock,
    fetch: async (url, init) => {
      if (String(url).endsWith('/token')) {
        entered();
        await gate;
        throw new Error('offline');
      }
      return fetch(url, init);
    },
  });
  const { location } = await authorize(service);
  const rejected = assert.rejects(service.handleCallback(location), { code: 'IAM_ATTEMPT_EXPIRED' });
  await enteredToken;
  clock += 31000;
  release();
  await rejected;
  assert.equal(service.getView().error, 'IAM_ATTEMPT_EXPIRED');
  assert.equal(await credentials.readRecord(DESKTOP_GRANT_KEY), undefined);
});

for (const tokenResult of ['success', 'failure']) {
  test(`real attempt timer preserves expired status after late token ${tokenResult}`, async (t) => {
    const mock = await startMockOidc();
    t.after(() => mock.close());
    let entered;
    let release;
    const enteredToken = new Promise((resolve) => { entered = resolve; });
    const gate = new Promise((resolve) => { release = resolve; });
    const credentials = new MemoryCredentials();
    const service = createIamService(configFor(mock, { attemptTimeoutSeconds: 1 }), {
      credentials,
      fetch: async (url, init) => {
        if (String(url).endsWith('/token')) {
          entered();
          await gate;
          if (tokenResult === 'failure') throw new Error('offline');
        }
        return fetch(url, init);
      },
    });
    const { location } = await authorize(service);
    const rejected = assert.rejects(service.handleCallback(location), { code: 'IAM_ATTEMPT_EXPIRED' });
    await enteredToken;
    const updates = service.watch();
    assert.equal((await updates.next()).value.state, 'authenticating');
    assert.equal((await updates.next()).value.error, 'IAM_ATTEMPT_EXPIRED');
    await updates.return();
    release();
    await rejected;
    assert.equal(service.getView().state, 'error');
    assert.equal(await credentials.readRecord(DESKTOP_GRANT_KEY), undefined);
  });
}

test('expiry while persisting a callback removes the late grant', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let clock = Date.now();
  let entered;
  let release;
  const written = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  class DelayedCredentials extends MemoryCredentials {
    async modifyRecord(key, mutate) {
      const result = await super.modifyRecord(key, mutate);
      if (key === DESKTOP_GRANT_KEY && result?.kind === 'grant') {
        entered();
        await gate;
      }
      return result;
    }
  }
  const credentials = new DelayedCredentials();
  const service = createIamService(configFor(mock), { credentials, now: () => clock });
  const { location } = await authorize(service);
  const rejected = assert.rejects(service.handleCallback(location), { code: 'IAM_ATTEMPT_EXPIRED' });
  await written;
  clock += 31000;
  release();
  await rejected;
  assert.deepEqual(await createGrantStore(credentials).read(), { ok: true, grant: null });
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), { kind: 'grant', payload: { version: 1, type: 'heluo-iam-session-tombstone' } });
  assert.equal(service.getView().state, 'error');
});

test('callback preserves another account’s gateway value and metadata', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const value = `uag-${'a'.repeat(32)}`;
  seedGateway(credentials, { value, ownerSubject: 'E1002', enteredAt: '2030-01-01T00:00:00.000Z' });
  const before = structuredClone(await credentials.readRecord('heluo-iam/gateway-credential'));
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  const view = await service.handleCallback(location);
  assert.equal(view.principal, 'E1001');
  assert.equal(view.gatewayCredential.state, 'owner-mismatch');
  assert.equal((await credentials.resolve('ENTERPRISE_STATIC_KEY')).value, value);
  assert.deepEqual(await credentials.readRecord('heluo-iam/gateway-credential'), before);
});

test('cancel during gateway read preserves its value and metadata and discards the callback grant', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let entered;
  let release;
  const reading = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  class DelayedGatewayCredentials extends MemoryCredentials {
    async readRecord(key) {
      if (key === 'heluo-iam/gateway-credential') { entered(); await gate; }
      return super.readRecord(key);
    }
  }
  const credentials = new DelayedGatewayCredentials();
  const value = `uag-${'b'.repeat(32)}`;
  seedGateway(credentials, { value, ownerSubject: 'E1002', enteredAt: '2030-01-01T00:00:00.000Z' });
  const before = structuredClone(credentials.records.get('heluo-iam/gateway-credential'));
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  const rejected = assert.rejects(service.handleCallback(location), { code: 'IAM_ATTEMPT_CANCELLED' });
  await reading;
  const cancelled = await service.cancelSignIn();
  assert.equal(cancelled.state, 'signed-out');
  assert.equal(cancelled.principal, null, 'cancelled view must not expose an uncommitted principal');
  release();
  await rejected;
  assert.deepEqual(await createGrantStore(credentials).read(), { ok: true, grant: null });
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), { kind: 'grant', payload: { version: 1, type: 'heluo-iam-session-tombstone' } });
  assert.equal((await credentials.resolve('ENTERPRISE_STATIC_KEY')).value, value);
  assert.deepEqual(await credentials.readRecord('heluo-iam/gateway-credential'), before);
  assert.equal(service.getView().state, 'signed-out');
});

test('cancelled callback reports a failed grant cleanup instead of signed-out success', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let entered;
  let release;
  const written = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  class FailedCleanupCredentials extends MemoryCredentials {
    calls = 0;
    async modifyRecord(key, mutate) {
      if (key === DESKTOP_GRANT_KEY && ++this.calls === 2) throw new Error('disk failure');
      const result = await super.modifyRecord(key, mutate);
      if (key === DESKTOP_GRANT_KEY && this.calls === 1) { entered(); await gate; }
      return result;
    }
  }
  const credentials = new FailedCleanupCredentials();
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  const rejected = assert.rejects(service.handleCallback(location), { code: 'IAM_CREDENTIALS_CLEAR_FAILED' });
  await written;
  await service.cancelSignIn();
  release();
  await rejected;
  assert.equal(service.getView().state, 'error');
  assert.equal(service.getView().error, 'IAM_CREDENTIALS_CLEAR_FAILED');
  assert.ok(await credentials.readRecord(DESKTOP_GRANT_KEY), 'failed cleanup leaves a record');
});

test('a cancelled older callback cannot overwrite a later successful sign-in', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let entered;
  let release;
  const enteredToken = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), {
    credentials,
    fetch: async (url, init) => {
      if (String(url).endsWith('/token') && ++calls === 1) { entered(); await gate; }
      return fetch(url, init);
    },
  });
  const first = await authorize(service);
  const old = service.handleCallback(first.location);
  const rejected = assert.rejects(old, { code: 'IAM_ATTEMPT_CANCELLED' });
  await enteredToken;
  await service.cancelSignIn();
  const second = await authorize(service);
  assert.equal((await service.handleCallback(second.location)).state, 'ready');
  const stored = await credentials.readRecord(DESKTOP_GRANT_KEY);
  release();
  await rejected;
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), stored);
  assert.equal(service.getView().state, 'ready');
});

for (const interruption of ['cancel-and-relogin', 'expire']) {
  test(`callback waiting for record lock rejects on ${interruption} without writing`, async (t) => {
    const mock = await startMockOidc();
    t.after(() => mock.close());
    let clock = Date.now();
    let entered;
    let release;
    const waiting = new Promise((resolve) => { entered = resolve; });
    const gate = new Promise((resolve) => { release = resolve; });
    class WaitingCredentials extends MemoryCredentials {
      first = true;
      writes = 0;
      async modifyRecord(key, mutate) {
        if (key === DESKTOP_GRANT_KEY && this.first) {
          this.first = false;
          entered();
          await gate;
        }
        return super.modifyRecord(key, async (current) => {
          const next = await mutate(current);
          if (key === DESKTOP_GRANT_KEY && next !== undefined) this.writes += 1;
          return next;
        });
      }
    }
    const credentials = new WaitingCredentials();
    const service = createIamService(configFor(mock), { credentials, now: () => clock });
    const first = await authorize(service);
    const old = service.handleCallback(first.location);
    const rejected = assert.rejects(old, {
      code: interruption === 'expire' ? 'IAM_ATTEMPT_EXPIRED' : 'IAM_ATTEMPT_CANCELLED',
    });
    await waiting;
    const issuedForOldAttempt = 'access-1';
    let expected;
    if (interruption === 'expire') {
      clock += 31000;
    } else {
      await service.cancelSignIn();
      const second = await authorize(service);
      assert.equal((await service.handleCallback(second.location)).state, 'ready');
      expected = structuredClone(await credentials.readRecord(DESKTOP_GRANT_KEY));
      assert.equal(expected.payload.accessToken, 'access-2');
    }
    release();
    await rejected;
    assert.equal(mock.counts.revoke, 1, 'an interrupted callback must attempt to revoke its own issued access token');
    assert.equal(mock.revoked.has(issuedForOldAttempt), true);
    if (expected) assert.equal(mock.revoked.has(expected.payload.accessToken), false);
    assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), expected);
    assert.equal(credentials.writes, interruption === 'expire' ? 0 : 1);
    assert.equal(service.getView().state, interruption === 'expire' ? 'error' : 'ready');
    if (interruption === 'expire') assert.equal(service.getView().error, 'IAM_ATTEMPT_EXPIRED');
    else assert.equal(await service.resolveToken(), 'access-2');
  });
}

test('cancelling while discovery is pending aborts the sign-in', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let delayed = false;
  // Discovery-only config: the fetch is required because the explicit endpoints
  // are intentionally absent (a complete explicit config no longer fetches it).
  const service = createIamService(validateConfig({
    clientId: mock.clientId,
    discoveryUrl: `${mock.issuer}/.well-known/openid-configuration`,
    redirectUri: 'http://127.0.0.1:4567/iam/callback',
  }).value, {
    credentials: new MemoryCredentials(),
    fetch: async (url, init) => {
      if (!delayed && String(url).includes('.well-known')) {
        delayed = true;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return fetch(url, init);
    },
  });
  const pending = service.startSignIn();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const canceled = await service.cancelSignIn();
  assert.equal(canceled.state, 'signed-out');
  await assert.rejects(pending, (error) => error.code === 'IAM_ATTEMPT_CANCELLED');
});

test('a configured redirect URI must match the live web origin', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const service = createIamService(configFor(mock), {
    credentials: new MemoryCredentials(),
    getOrigin: () => 'http://127.0.0.1:9999',
  });
  await assert.rejects(
    () => service.startSignIn(),
    (error) => error.code === 'IAM_CONFIG_INVALID',
  );
});

test('sign-in refuses to create an authorization URL when the host origin is unavailable', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  for (const options of [
    {},
    { getOrigin: () => undefined },
    { getOrigin: () => { throw new Error('synthetic missing host'); } },
    { getOrigin: () => 'not-an-origin' },
  ]) {
    const credentials = new MemoryCredentials();
    const service = createRawIamService(configFor(mock), {
      credentials,
      verifyAtomicStore: (candidate) => candidate === credentials,
      ...options,
    });
    t.after(() => service.dispose());
    await assert.rejects(() => service.startSignIn(), { code: 'IAM_CALLBACK_UNAVAILABLE' });
    assert.notEqual(service.getView().state, 'authenticating');
  }
});

for (const [scenario, changedOrigin, derivedRedirect, expectedCode] of [
  ['disappears', undefined, false, 'IAM_CALLBACK_UNAVAILABLE'],
  ['changes', 'http://127.0.0.1:9999', false, 'IAM_CONFIG_INVALID'],
  ['becomes invalid', 'not-an-origin', false, 'IAM_CALLBACK_UNAVAILABLE'],
  ['getter throws', new Error('synthetic missing host'), false, 'IAM_CALLBACK_UNAVAILABLE'],
  ['changes for a derived redirect', 'http://127.0.0.1:9999', true, 'IAM_CALLBACK_UNAVAILABLE'],
]) {
  test(`cached authorization URL is rejected when the host origin ${scenario}`, async (t) => {
    const mock = await startMockOidc();
    t.after(() => mock.close());
    const credentials = new MemoryCredentials();
    const originalOrigin = 'http://127.0.0.1:4567';
    let origin = originalOrigin;
    const service = createRawIamService(configFor(mock, derivedRedirect ? { redirectUri: undefined } : {}), {
      credentials,
      verifyAtomicStore: (candidate) => candidate === credentials,
      getOrigin: () => { if (origin instanceof Error) throw origin; return origin; },
    });
    t.after(() => service.dispose());

    const first = await authorize(service);
    origin = changedOrigin;
    await assert.rejects(() => service.startSignIn(), { code: expectedCode });
    assert.notEqual(service.getView().state, 'authenticating');
    await assert.rejects(() => service.handleCallback(first.location), { code: 'IAM_STATE_MISMATCH' });

    origin = originalOrigin;
    const retry = await authorize(service);
    assert.notEqual(retry.started.authorizationUrl, first.started.authorizationUrl);
    await assert.rejects(() => service.handleCallback(first.location), { code: 'IAM_STATE_MISMATCH' });
    assert.equal((await service.handleCallback(retry.location)).state, 'ready');
  });
}

test('reentrant origin getter cancellation rejects the cached authorization URL', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  let service;
  let cancelOnRead = false;
  let cancellation;
  service = createRawIamService(configFor(mock), {
    credentials,
    verifyAtomicStore: (candidate) => candidate === credentials,
    getOrigin: () => {
      if (cancelOnRead) {
        cancelOnRead = false;
        cancellation = service.cancelSignIn();
      }
      return 'http://127.0.0.1:4567';
    },
  });
  t.after(() => service.dispose());

  const first = await authorize(service);
  cancelOnRead = true;
  await assert.rejects(() => service.startSignIn(), { code: 'IAM_ATTEMPT_CANCELLED' });
  await cancellation;
  assert.equal(service.getView().state, 'signed-out');
  await assert.rejects(() => service.handleCallback(first.location), { code: 'IAM_STATE_MISMATCH' });
});

for (const failure of ['undefined', 'throw']) {
  test(`reentrant origin getter ${failure} cannot cancel a replacement login`, async (t) => {
    const mock = await startMockOidc();
    t.after(() => mock.close());
    const credentials = new MemoryCredentials();
    let service;
    let replaceOnRead = false;
    let cancellation;
    let replacement;
    service = createRawIamService(configFor(mock), {
      credentials,
      verifyAtomicStore: (candidate) => candidate === credentials,
      getOrigin: () => {
        if (replaceOnRead) {
          replaceOnRead = false;
          cancellation = service.cancelSignIn();
          replacement = service.startSignIn();
          replacement.catch(() => {});
          if (failure === 'throw') throw new Error('synthetic missing host');
          return undefined;
        }
        return 'http://127.0.0.1:4567';
      },
    });
    t.after(() => service.dispose());

    const first = await authorize(service);
    replaceOnRead = true;
    await assert.rejects(() => service.startSignIn());
    await cancellation;
    const next = await replacement;
    assert.equal(next.view.state, 'authenticating');
    assert.notEqual(next.authorizationUrl, first.started.authorizationUrl);
    await assert.rejects(() => service.handleCallback(first.location), { code: 'IAM_STATE_MISMATCH' });
    const response = await fetch(next.authorizationUrl, { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.equal((await service.handleCallback(response.headers.get('location'))).state, 'ready');
  });
}

test('cancel during the token exchange discards the late grant', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  let delayed = false;
  const service = createIamService(configFor(mock), {
    credentials,
    fetch: async (url, init) => {
      if (!delayed && String(url).endsWith('/token')) {
        delayed = true;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return fetch(url, init);
    },
  });
  const { location } = await authorize(service);
  const pending = service.handleCallback(location);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const canceled = await service.cancelSignIn();
  assert.equal(canceled.state, 'signed-out');
  await assert.rejects(pending, (error) => error.code === 'IAM_ATTEMPT_CANCELLED');
  assert.equal(await credentials.readRecord(DESKTOP_GRANT_KEY), undefined);
  assert.equal(await credentials.resolve('ENTERPRISE_ACCESS_TOKEN'), undefined);
  assert.equal(service.getView().state, 'signed-out');
});

test('concurrent startSignIn calls share one attempt', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  let delayed = false;
  // Discovery-only config: the fetch is required because the explicit endpoints
  // are intentionally absent (a complete explicit config no longer fetches it).
  const service = createIamService(validateConfig({
    clientId: mock.clientId,
    discoveryUrl: `${mock.issuer}/.well-known/openid-configuration`,
    redirectUri: 'http://127.0.0.1:4567/iam/callback',
  }).value, {
    credentials: new MemoryCredentials(),
    fetch: async (url, init) => {
      if (!delayed && String(url).includes('.well-known')) {
        delayed = true;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      return fetch(url, init);
    },
  });
  const [first, second] = await Promise.all([service.startSignIn(), service.startSignIn()]);
  assert.equal(first.authorizationUrl, second.authorizationUrl);
  assert.equal(service.getView().state, 'authenticating');
});

test('cancel returns to signed-out and clears the attempt', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const service = createIamService(configFor(mock), { credentials: new MemoryCredentials() });
  await authorize(service);
  const view = await service.cancelSignIn();
  assert.equal(view.state, 'signed-out');
  await assert.rejects(() => service.cancelSignIn().then((value) => {
    assert.equal(value.state, 'signed-out');
    throw new Error('no-op');
  }), /no-op/);
});
test('concurrent resolveToken calls share one refresh rotation', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock, { refreshSkewSeconds: 7200 }), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);

  const [first, second] = await Promise.all([service.resolveToken(), service.resolveToken()]);
  assert.equal(first, 'access-2');
  assert.equal(second, 'access-2');
  const record = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(record.payload.accessToken, 'access-2');
});

test('a rejected refresh retains pending and requires re-authentication without a retry', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock, { refreshSkewSeconds: 7200 }), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const before = structuredClone(await credentials.readRecord(DESKTOP_GRANT_KEY));
  const beforeRequests = mock.counts.token;
  mock.refreshTokens.clear();

  await assert.rejects(
    () => service.resolveToken(),
    (error) => error.code === 'IAM_REAUTH_REQUIRED',
  );
  const pending = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(pending.payload.refreshOperation.state, 'pending');
  assert.deepEqual({ ...pending.payload, refreshOperation: undefined }, { ...before.payload, refreshOperation: undefined });
  assert.equal(await credentials.resolve('ENTERPRISE_ACCESS_TOKEN'), undefined);
  assert.notEqual(service.getView().state, 'ready');
  assert.equal(mock.counts.token, beforeRequests + 1);
  await assert.rejects(service.resolveToken(), { code: 'IAM_REAUTH_REQUIRED' });
  assert.equal(mock.counts.token, beforeRequests + 1, 'invalid_grant must not trigger a retry');
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), pending);
});
test('signOut reports an unconfirmed revocation instead of claiming success', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  let revocations = 0;
  const service = createIamService(configFor(mock), {
    credentials,
    fetch: async (url, init) => {
      if (String(url).includes('/revoke')) { revocations++; return new Response('', { status: 500 }); }
      return fetch(url, init);
    },
  });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const result = await service.signOut();
  assert.equal(result.view.state, 'error');
  assert.equal(result.view.error, 'IAM_CREDENTIALS_CLEAR_FAILED');
  assert.equal(result.revocation, 'unknown');
  assert.equal(result.revocationError, 'IAM_REVOKE_HTTP_500');
  assert.equal(mock.revoked.size, 0);
  const pending = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(pending.payload.signOutOperation.state, 'pending');
  assert.deepEqual(await createGrantStore(credentials).read(), { ok: false, reason: 'sign-out-pending' });
  await assert.rejects(service.resolveToken());
  assert.notEqual((await service.syncFromStore()).state, 'ready');
  const retried = await service.signOut();
  assert.equal(retried.view.error, 'IAM_CREDENTIALS_CLEAR_FAILED');
  assert.equal(retried.revocation, 'unknown');
  assert.equal(revocations, 2);
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), pending);
});

test('dispose releases runtime state without clearing the stored session', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const refreshToken = (await credentials.readRecord(DESKTOP_GRANT_KEY)).payload.refreshToken;

  await service.dispose();
  assert.equal((await credentials.readRecord(DESKTOP_GRANT_KEY)).payload.refreshToken, refreshToken);
  assert.equal(await credentials.resolve('ENTERPRISE_ACCESS_TOKEN'), undefined);
  assert.equal(mock.revoked.has(refreshToken), false);
  assert.equal(service.getView().state, 'signed-out');

  const restored = createIamService(configFor(mock), { credentials });
  assert.equal((await restored.hydrate()).state, 'ready');
  assert.equal(await credentials.resolve('ENTERPRISE_ACCESS_TOKEN'), undefined);
  await service.dispose();
});
test('signOut does not claim success when the record cannot be cleared', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  credentials.modifyRecord = async () => { throw new Error('synthetic storage failure'); };

  const result = await service.signOut();
  assert.equal(result.view.state, 'error');
  assert.equal('logoutUrl' in result, false);
  assert.equal(await credentials.resolve('ENTERPRISE_ACCESS_TOKEN'), undefined);
});

test('a rotated signing key is retried once instead of failing the login', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  let jwksCalls = 0;
  const service = createIamService(configFor(mock), {
    credentials,
    fetch: async (url, init) => {
      if (String(url).endsWith('/jwks')) {
        jwksCalls += 1;
        if (jwksCalls === 1) return Response.json({ keys: [] });
      }
      return fetch(url, init);
    },
  });
  const { location } = await authorize(service);
  const view = await service.handleCallback(location);
  assert.equal(view.state, 'ready');
  assert.equal(jwksCalls, 2);
});

for (const expired of [false, true]) test(`a prefetch failure before a refresh claim ${expired ? 'rejects an expired access token' : 'serves the still-valid access token'}`, async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const before = structuredClone(await credentials.readRecord(DESKTOP_GRANT_KEY));
  const beforeRequests = mock.counts.token;
  let prefetchFailures = 0;
  let refreshPosts = 0;
  let clock = Date.now();
  const gated = createIamService(configFor(mock, { refreshSkewSeconds: 7200 }), {
    credentials,
    now: () => clock,
    fetch: async (url, init) => {
      if (String(url).endsWith('/token') && init?.method === 'POST') refreshPosts += 1;
      if (String(url).endsWith('/jwks')) {
        prefetchFailures += 1;
        throw new Error('offline');
      }
      return fetch(url, init);
    },
  });
  await gated.hydrate();
  if (expired) clock = Date.parse(before.payload.accessExpiresAt) + 1;
  if (expired) await assert.rejects(gated.resolveToken(), { code: 'IAM_UNREACHABLE' });
  else assert.equal(await gated.resolveToken(), before.payload.accessToken,
    'an unexpired access token keeps the conversation usable while renewal backs off');
  assert.equal(prefetchFailures, 1);
  assert.equal(refreshPosts, 0, 'prefetch failure precedes any refresh POST attempt');
  assert.equal(mock.counts.token, beforeRequests, 'prefetch failure precedes the refresh POST');
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), before);
  assert.equal(before.payload.refreshOperation, undefined);
  if (expired) assert.equal(gated.getView().state, 'expired');
  else assert.equal(gated.getView().state, 'ready');
});

test('a lost refresh response leaves pending and cannot resend the token request', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock, { refreshSkewSeconds: 7200 }), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const before = structuredClone(await credentials.readRecord(DESKTOP_GRANT_KEY));
  const beforeRequests = mock.counts.token;
  mock.control.dropRefreshResponse = true;

  await assert.rejects(service.resolveToken(), { code: 'IAM_REAUTH_REQUIRED' });
  const pending = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(pending.payload.refreshOperation.state, 'pending');
  assert.deepEqual({ ...pending.payload, refreshOperation: undefined }, { ...before.payload, refreshOperation: undefined });
  assert.equal(mock.counts.token, beforeRequests + 1);
  assert.equal(mock.counts.refresh, 1, 'the server rotated before dropping the response');
  assert.notEqual(service.getView().state, 'ready');
  await assert.rejects(service.resolveToken(), { code: 'IAM_REAUTH_REQUIRED' });
  assert.equal(mock.counts.token, beforeRequests + 1, 'an unknown result must not be retried');
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), pending);
});

test('the view poll refreshes an expired but refreshable session', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);

  // Force the access token past expiry while keeping the rotated refresh token usable.
  await createGrantStore(credentials).mutate((grant) => ({
    ...grant,
    accessExpiresAt: '2000-01-01T00:00:00.000Z',
  }));
  await service.syncFromStore();
  for (let attempt = 0; attempt < 100 && service.getView().state !== 'ready'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const view = service.getView();
  assert.equal(view.state, 'ready');
  const record = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.notEqual(record.payload.accessToken, 'access-1');
  assert.ok(record.payload.accessExpiresAt > '2020-01-01');
});

test('a failed refresh claim preserves the grant without a POST or old access token fallback', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  class FailingWriteCredentials extends MemoryCredentials {
    constructor() {
      super();
      this.failWrites = false;
    }

    async modifyRecord(key, mutate) {
      if (this.failWrites && key === DESKTOP_GRANT_KEY) {
        const error = new Error('disk full');
        error.code = 'EIO';
        throw error;
      }
      return super.modifyRecord(key, mutate);
    }
  }
  const credentials = new FailingWriteCredentials();
  let refreshPosts = 0;
  const service = createIamService(configFor(mock, { refreshSkewSeconds: 7200 }), {
    credentials,
    fetch: async (url, init) => {
      const isRefresh = String(init?.body ?? '').includes('grant_type=refresh_token');
      if (isRefresh && String(url).endsWith('/token')) refreshPosts += 1;
      const response = await fetch(url, init);
      if (isRefresh && String(url).endsWith('/token')) {
        const body = await response.json();
        delete body.refresh_token;
        return { ok: true, status: 200, json: async () => body };
      }
      return response;
    },
  });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const before = structuredClone(await credentials.readRecord(DESKTOP_GRANT_KEY));
  const beforeRequests = mock.counts.token;
  credentials.failWrites = true;
  await assert.rejects(service.resolveToken(), { code: 'IAM_REAUTH_REQUIRED' });
  const record = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.ok(record, 'the still-valid grant must not be cleared');
  assert.deepEqual(record, before, 'the failed claim did not write pending');
  assert.equal(record.payload.refreshOperation, undefined);
  assert.equal(refreshPosts, 0, 'an unconfirmed claim must not attempt a refresh POST');
  assert.equal(mock.counts.token, beforeRequests, 'an unconfirmed claim must not send a refresh POST');
  assert.notEqual(service.getView().state, 'ready');
});

test('an already-invalid access token still counts as revoked (errcode 2002 is idempotent)', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  mock.control.revokeAccessMode = 'already-invalid';
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const result = await service.signOut();
  assert.equal(result.revocation, 'ok');
  assert.equal(result.view.error, null);
  assert.equal(mock.counts.revokeAccess, 1);
  assert.equal(mock.counts.revokePost, 0);
});

test('a rejected access-token revocation stays failed and never echoes a token', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  mock.control.revokeAccessMode = 'rejected';
  const credentials = new MemoryCredentials();
  const service = createIamService(configFor(mock), { credentials });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const grant = (await credentials.readRecord(DESKTOP_GRANT_KEY)).payload;
  const result = await service.signOut();
  assert.equal(result.revocation, 'failed');
  assert.equal(result.view.error, 'IAM_CREDENTIALS_CLEAR_FAILED');
  assert.equal(result.view.state, 'error');
  const pending = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(pending.payload.signOutOperation.state, 'pending');
  await assert.rejects(service.resolveToken());
  const retried = await service.signOut();
  assert.equal(retried.view.error, 'IAM_CREDENTIALS_CLEAR_FAILED');
  assert.equal(retried.revocation, 'failed');
  assert.equal(mock.counts.revokeAccess, 2);
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), pending);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(grant.accessToken), false);
  assert.equal(serialized.includes(grant.refreshToken), false);
  assert.equal(mock.counts.revokePost, 0);
});

test('a revocation timeout stays unconfirmed instead of claiming success', async (t) => {
  const mock = await startMockOidc();
  t.after(() => mock.close());
  const credentials = new MemoryCredentials();
  let revocations = 0;
  const service = createIamService(configFor(mock), {
    credentials,
    fetch: async (url, init) => {
      if (String(url).includes('/revoke')) { revocations++; throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); }
      return fetch(url, init);
    },
  });
  const { location } = await authorize(service);
  await service.handleCallback(location);
  const result = await service.signOut();
  assert.equal(result.revocation, 'unknown');
  assert.equal(result.view.error, 'IAM_CREDENTIALS_CLEAR_FAILED');
  assert.equal(result.view.state, 'error');
  const pending = await credentials.readRecord(DESKTOP_GRANT_KEY);
  assert.equal(pending.payload.signOutOperation.state, 'pending');
  await assert.rejects(service.resolveToken());
  const retried = await service.signOut();
  assert.equal(retried.view.error, 'IAM_CREDENTIALS_CLEAR_FAILED');
  assert.equal(retried.revocation, 'unknown');
  assert.equal(revocations, 2);
  assert.deepEqual(await credentials.readRecord(DESKTOP_GRANT_KEY), pending);
  assert.equal(mock.counts.revokeAccess, 0);
  assert.equal(mock.counts.revokePost, 0);
});

for (const outcome of ['ok', 'rejected', 'unconfirmed', 'discovery-unavailable']) {
  test(`failed callback uses enterprise access-token revocation with ${outcome} server behavior`, async (t) => {
    const mock = await startMockOidc();
    t.after(() => mock.close());
    mock.control.revokeAccessMode = outcome;
    const credentials = new MemoryCredentials();
    const discover = outcome === 'ok' || outcome === 'discovery-unavailable';
    const config = discover
      ? configFor(mock, { revocationEndpoint: undefined, discoveryUrl: `${mock.issuer}/.well-known/openid-configuration` })
      : configFor(mock);
    let discoveryRequests = 0;
    const service = createIamService(config, {
      credentials,
      async fetch(url, init) {
        if (String(url) === config.discoveryUrl) {
          discoveryRequests += 1;
          if (outcome === 'discovery-unavailable') return new Response(null, { status: 503 });
        }
        const response = await fetch(url, init);
        if (url !== mock.endpoints.tokenEndpoint || !response.ok) return response;
        const tokens = await response.json();
        delete tokens.id_token;
        return Response.json(tokens);
      },
    });
    t.after(() => service.dispose());
    const { location } = await authorize(service);
    assert.equal(discoveryRequests, 0, 'initial sign-in has explicit core metadata');
    await assert.rejects(service.handleCallback(location), { code: 'IAM_ID_TOKEN_INVALID' });
    assert.equal((await createGrantStore(credentials).read()).grant, null);
    const endpointAvailable = outcome !== 'discovery-unavailable';
    assert.equal(discoveryRequests, discover ? 1 : 0);
    assert.equal(mock.counts.revokeAccess, endpointAvailable ? 1 : 0);
    assert.equal(mock.counts.revokePost, 0);
    if (endpointAvailable) {
      assert.equal(mock.lastRevokeAccess.set.token, 'access-1');
      assert.equal(mock.lastRevokeAccess.set.authorization, null);
    }
    assert.equal(mock.revoked.has('access-1'), outcome === 'ok');
  });
}
