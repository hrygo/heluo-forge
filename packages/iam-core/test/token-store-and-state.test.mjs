import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import {
  assertTokenStore,
  createMemoryTokenStore,
  createStandaloneIamSession,
  transition,
  createView,
} from '../src/index.mjs';

function makeRsaFixture() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid-1', use: 'sig', alg: 'RS256' };
  const jwks = { keys: [jwk] };
  function signIdToken(claims) {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const input = `${header}.${payload}`;
    const sig = createSign('RSA-SHA256').update(input).sign(privateKey).toString('base64url');
    return `${input}.${sig}`;
  }
  return { jwks, signIdToken };
}

function makeResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
    async text() { return typeof body === 'string' ? body : JSON.stringify(body); },
    body: { async cancel() {} },
  };
}

test('assertTokenStore validates required methods', () => {
  assert.throws(() => assertTokenStore(null), { code: 'IAM_CREDENTIALS_UNAVAILABLE' });
  assert.throws(() => assertTokenStore({ read() {} }), { code: 'IAM_CREDENTIALS_UNAVAILABLE' });
  const store = createMemoryTokenStore();
  assert.equal(assertTokenStore(store), store);
});

test('createMemoryTokenStore validates grants and clears state', async () => {
  const store = createMemoryTokenStore();
  assert.equal(store.isPersistent, false);
  assert.equal(await store.read(), null);

  await assert.rejects(() => store.write({ version: 1 }), { code: 'IAM_INVALID_GRANT' });

  const validGrant = {
    version: 1,
    issuer: 'https://iam.invalid',
    subject: 'emp-001',
    clientId: 'coremail-standalone',
    refreshToken: 'rt-1',
    scope: 'openid profile email offline_access',
    obtainedAt: new Date().toISOString(),
    accessToken: 'at-1',
    accessExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    sessionInstanceId: 'A'.repeat(42) + 'A',
  };

  await store.write(validGrant);
  const loaded = await store.read();
  assert.equal(loaded.subject, 'emp-001');

  await store.clear();
  assert.equal(await store.read(), null);
});

test('createStandaloneIamSession hydrates unconfigured, signed-out, ready, expired, and error states', async () => {
  const unconfigured = createStandaloneIamSession({});
  const unconfiguredView = await unconfigured.hydrate();
  assert.equal(unconfiguredView.state, 'unconfigured');
  assert.equal(unconfiguredView.signedIn, false);

  const nowMs = 1_700_000_000_000;
  const store = createMemoryTokenStore();
  const baseConfig = {
    issuer: 'https://iam.invalid',
    authorizationEndpoint: 'https://iam.invalid/auth',
    tokenEndpoint: 'https://iam.invalid/token',
    jwksUri: 'https://iam.invalid/jwks',
    clientId: 'standalone-client',
  };

  // Ready grant
  await store.write({
    version: 1,
    issuer: 'https://iam.invalid',
    subject: 'emp-ready',
    clientId: 'standalone-client',
    refreshToken: 'rt-ready',
    scope: 'openid',
    obtainedAt: new Date(nowMs - 1000).toISOString(),
    accessToken: 'at-ready',
    accessExpiresAt: new Date(nowMs + 600_000).toISOString(),
    sessionInstanceId: 'A'.repeat(42) + 'A',
  });
  const readySession = createStandaloneIamSession(baseConfig, { tokenStore: store, now: () => nowMs });
  assert.equal((await readySession.hydrate()).state, 'ready');
  assert.equal(readySession.summarize().signedIn, true);
  await readySession.dispose();

  // Expired access + usable refresh -> expired
  await store.write({
    version: 1,
    issuer: 'https://iam.invalid',
    subject: 'emp-exp',
    clientId: 'standalone-client',
    refreshToken: 'rt-usable',
    scope: 'openid',
    obtainedAt: new Date(nowMs - 600_000).toISOString(),
    accessToken: 'at-exp',
    accessExpiresAt: new Date(nowMs - 1000).toISOString(),
    refreshExpiresAt: new Date(nowMs + 600_000).toISOString(),
    sessionInstanceId: 'A'.repeat(42) + 'A',
  });
  const expSession = createStandaloneIamSession(baseConfig, { tokenStore: store, now: () => nowMs });
  assert.equal((await expSession.hydrate()).state, 'expired');
  await expSession.dispose();

  // Expired access + expired refresh -> signed-out and cleared
  await store.write({
    version: 1,
    issuer: 'https://iam.invalid',
    subject: 'emp-dead',
    clientId: 'standalone-client',
    refreshToken: 'rt-dead',
    scope: 'openid',
    obtainedAt: new Date(nowMs - 600_000).toISOString(),
    accessToken: 'at-dead',
    accessExpiresAt: new Date(nowMs - 1000).toISOString(),
    refreshExpiresAt: new Date(nowMs - 500).toISOString(),
    sessionInstanceId: 'A'.repeat(42) + 'A',
  });
  const deadSession = createStandaloneIamSession(baseConfig, { tokenStore: store, now: () => nowMs });
  assert.equal((await deadSession.hydrate()).state, 'signed-out');
  assert.equal(await store.read(), null);
  await deadSession.dispose();

  // Store read error -> error state
  const brokenStore = {
    isPersistent: true,
    async read() { const err = new Error('keychain locked'); err.code = 'IAM_CREDENTIALS_UNAVAILABLE'; throw err; },
    async write() {},
    async clear() {},
  };
  const errSession = createStandaloneIamSession(baseConfig, { tokenStore: brokenStore });
  const errView = await errSession.hydrate();
  assert.equal(errView.state, 'error');
  assert.equal(errView.error, 'IAM_CREDENTIALS_UNAVAILABLE');
  await errSession.dispose();
});

test('completeCallback handles full OIDC exchange, missing refresh_token, state/iss mismatch, and consecutive sign-ins', async () => {
  const { jwks, signIdToken } = makeRsaFixture();
  const nowMs = 1_700_000_000_000;
  let capturedHandler = null;
  let releaseCount = 0;
  let includeRefresh = false;
  const mockOrigin = ['http', '://', '127.0.0.1', ':49998'].join('');
  const store = createMemoryTokenStore();

  const session = createStandaloneIamSession({
    issuer: 'https://iam.invalid',
    authorizationEndpoint: 'https://iam.invalid/auth',
    tokenEndpoint: 'https://iam.invalid/token',
    jwksUri: 'https://iam.invalid/jwks',
    userInfoEndpoint: 'https://iam.invalid/userinfo',
    clientId: 'standalone-client',
    profileFields: { email: 'mail', name: 'cn' },
  }, {
    tokenStore: store,
    now: () => nowMs,
    callbackManagerFactory: ({ handler }) => {
      capturedHandler = handler;
      return {
        async ensure() { return mockOrigin; },
        async release() { releaseCount += 1; },
        async close() {},
      };
    },
    fetchImpl: async (url) => {
      const href = String(url);
      if (href === 'https://iam.invalid/token') {
        const accessToken = 'at-fresh-1';
        const nonce = new URL(currentAuthUrl).searchParams.get('nonce');
        const atHash = createHash('sha256').update(accessToken, 'ascii').digest().subarray(0, 16).toString('base64url');
        const idToken = signIdToken({
          iss: 'https://iam.invalid',
          aud: 'standalone-client',
          sub: 'emp-007',
          nonce,
          at_hash: atHash,
          iat: Math.floor(nowMs / 1000),
          exp: Math.floor(nowMs / 1000) + 300,
        });
        return makeResponse(200, {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: 300,
          id_token: idToken,
          ...(includeRefresh ? { refresh_token: 'rt-fresh-2', refresh_expires_in: 7200 } : {}),
        });
      }
      if (href === 'https://iam.invalid/jwks') return makeResponse(200, jwks);
      if (href === 'https://iam.invalid/userinfo') {
        return makeResponse(200, { mail: ['User.007', 'example.invalid '].join('@'), cn: 'Agent 007' });
      }
      return makeResponse(404, {});
    },
  });

  // Attempt 1: issuer mismatch rejects cleanly and allows consecutive attempt 2
  const attempt1 = await session.beginSignIn();
  let currentAuthUrl = attempt1.authorizationUrl;
  const state1 = new URL(currentAuthUrl).searchParams.get('state');
  const res1 = { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  await capturedHandler({ url: `/iam/callback?code=c1&state=${state1}&iss=https://evil.invalid` }, res1);
  assert.equal(res1.statusCode, 400);
  await assert.rejects(() => attempt1.waitForCompletion(), { code: 'IAM_CALLBACK_ISSUER' });

  // Attempt 2: state mismatch
  const attempt2 = await session.beginSignIn();
  currentAuthUrl = attempt2.authorizationUrl;
  const res2 = { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  await capturedHandler({ url: '/iam/callback?code=c2&state=wrong-state' }, res2);
  assert.equal(res2.statusCode, 400);
  await assert.rejects(() => attempt2.waitForCompletion(), { code: 'IAM_STATE_MISMATCH' });

  // Attempt 3: success without refresh_token (no fabricated refreshToken)
  includeRefresh = false;
  const attempt3 = await session.beginSignIn();
  currentAuthUrl = attempt3.authorizationUrl;
  const state3 = new URL(currentAuthUrl).searchParams.get('state');
  const res3 = { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
  await capturedHandler({ url: `/iam/callback?code=c3&state=${state3}&iss=https://iam.invalid` }, res3);
  assert.equal(res3.statusCode, 200);
  const done3 = await attempt3.waitForCompletion();
  assert.equal(done3.ok, true);
  assert.equal(done3.canonicalEmail, ['user.007', 'example.invalid'].join('@'));
  assert.equal(done3.view.profile.name, 'Agent 007');
  assert.equal((await store.read()).refreshToken, undefined);
  assert.equal(session.summarize().signedIn, true);
  assert.ok(releaseCount >= 3);

  await session.dispose();
});

test('ensureValidToken deduplicates refresh, handles transient/hard errors, and avoids signOut race', async () => {
  let nowMs = 1_700_000_000_000;
  let refreshCalls = 0;
  let refreshMode = 'ok';
  let resolveSlowRefresh;
  let notifySlowStarted;
  const slowStarted = new Promise((resolve) => { notifySlowStarted = resolve; });
  const store = createMemoryTokenStore();
  await store.write({
    version: 1,
    issuer: 'https://iam.invalid',
    subject: 'emp-1',
    clientId: 'standalone-client',
    refreshToken: 'rt-1',
    scope: 'openid',
    obtainedAt: new Date(nowMs - 300_000).toISOString(),
    accessToken: 'at-old',
    accessExpiresAt: new Date(nowMs + 10_000).toISOString(),
    refreshExpiresAt: new Date(nowMs + 600_000).toISOString(),
    sessionInstanceId: 'A'.repeat(42) + 'A',
  });

  const session = createStandaloneIamSession({
    issuer: 'https://iam.invalid',
    authorizationEndpoint: 'https://iam.invalid/auth',
    tokenEndpoint: 'https://iam.invalid/token',
    jwksUri: 'https://iam.invalid/jwks',
    revocationEndpoint: 'https://iam.invalid/revoke',
    revocationMode: 'access_token_query',
    clientId: 'standalone-client',
    refreshSkewSeconds: 60,
  }, {
    tokenStore: store,
    now: () => nowMs,
    fetchImpl: async (url) => {
      const href = String(url);
      if (href === 'https://iam.invalid/token') {
        refreshCalls += 1;
        if (refreshMode === 'ok') {
          return makeResponse(200, {
            access_token: `at-new-${refreshCalls}`,
            token_type: 'Bearer',
            expires_in: 300,
            refresh_token: `rt-new-${refreshCalls}`,
          });
        }
        if (refreshMode === 'transient') {
          return makeResponse(503, { error: 'temporarily_unavailable' });
        }
        if (refreshMode === 'hard') {
          return makeResponse(400, { error: 'invalid_grant' });
        }
        if (refreshMode === 'slow') {
          notifySlowStarted();
          return await new Promise((resolve) => { resolveSlowRefresh = resolve; });
        }
      }
      if (href.startsWith('https://iam.invalid/revoke')) {
        return makeResponse(200, { result: true });
      }
      return makeResponse(404, {});
    },
  });

  await session.hydrate();

  // Single-flight deduplication
  const [t1, t2] = await Promise.all([session.ensureValidToken(), session.ensureValidToken()]);
  assert.equal(t1, 'at-new-1');
  assert.equal(t2, 'at-new-1');
  assert.equal(refreshCalls, 1);

  // Transient error -> unreachable (keeps grant)
  refreshMode = 'transient';
  await assert.rejects(() => session.ensureValidToken({ forceRefresh: true }), { code: 'IAM_HTTP_ERROR' });
  assert.equal(session.view().state, 'unreachable');
  assert.ok(await store.read());

  // Sign-out race during slow refresh must not resurrect signed-out session
  refreshMode = 'slow';
  const slowFlight = session.ensureValidToken({ forceRefresh: true });
  await slowStarted;
  const signOutResult = await session.signOut({ revokeRemote: true });
  assert.equal(signOutResult.state, 'ok');
  resolveSlowRefresh(makeResponse(200, {
    access_token: 'at-zombie',
    token_type: 'Bearer',
    expires_in: 300,
    refresh_token: 'rt-zombie',
  }));
  await assert.rejects(() => slowFlight, { code: 'IAM_REAUTH_REQUIRED' });
  assert.equal(session.view().state, 'signed-out');
  assert.equal(await store.read(), null);

  // Hard error -> signed-out and clears store
  await store.write({
    version: 1,
    issuer: 'https://iam.invalid',
    subject: 'emp-1',
    clientId: 'standalone-client',
    refreshToken: 'rt-bad',
    scope: 'openid',
    obtainedAt: new Date(nowMs - 300_000).toISOString(),
    accessToken: 'at-old',
    accessExpiresAt: new Date(nowMs - 1000).toISOString(),
    refreshExpiresAt: new Date(nowMs + 600_000).toISOString(),
    sessionInstanceId: 'A'.repeat(42) + 'A',
  });
  await session.hydrate();
  refreshMode = 'hard';
  await assert.rejects(() => session.ensureValidToken(), { code: 'IAM_HTTP_ERROR' });
  assert.equal(session.view().state, 'signed-out');
  assert.equal(await store.read(), null);

  await session.dispose();
});

test('beginSignIn cleans up on openExternalUrl throw and dispose rejects waitForCompletion', async () => {
  let released = false;
  const mockOrigin = ['http', '://', 'localhost', ':49999'].join('');
  const session = createStandaloneIamSession({
    issuer: 'https://iam.invalid',
    authorizationEndpoint: 'https://iam.invalid/auth',
    tokenEndpoint: 'https://iam.invalid/token',
    jwksUri: 'https://iam.invalid/jwks',
    clientId: 'standalone-client',
    callbackPort: 0,
    callbackAddress: '127.0.0.1',
  }, {
    callbackManagerFactory: () => ({
      origin: mockOrigin,
      async ensure() { return mockOrigin; },
      async release() { released = true; },
      async close() {},
    }),
  });

  await session.hydrate();

  await assert.rejects(
    () => session.beginSignIn({
      async openExternalUrl() {
        const err = new Error('browser failed');
        err.code = 'IAM_BROWSER_FAILED';
        throw err;
      },
    }),
    { code: 'IAM_BROWSER_FAILED' },
  );
  assert.equal(released, true);
  assert.equal(session.view().state, 'error');

  // Subsequent attempt succeeds and dispose() rejects waitForCompletion()
  const attempt = await session.beginSignIn();
  const completion = attempt.waitForCompletion();
  await session.dispose();
  await assert.rejects(() => completion, { code: 'IAM_ATTEMPT_CANCELLED' });
});

test('state machine transitions remain pure and token-free', () => {
  const next = transition('signed-out', 'SIGN_IN');
  assert.equal(next.ok, true);
  assert.equal(next.state, 'authenticating');
  const view = createView('ready', { principal: 'emp-001' });
  assert.equal(view.signedIn, true);
  assert.equal(view.principal, 'emp-001');
});
