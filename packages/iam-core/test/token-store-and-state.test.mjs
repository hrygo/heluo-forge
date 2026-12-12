import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertTokenStore,
  createMemoryTokenStore,
  createStandaloneIamSession,
  transition,
  createView,
} from '../src/index.mjs';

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

test('createStandaloneIamSession hydrates unconfigured, signed-out, and handles cancel', async () => {
  const unconfigured = createStandaloneIamSession({});
  const unconfiguredView = await unconfigured.hydrate();
  assert.equal(unconfiguredView.state, 'unconfigured');
  assert.equal(unconfiguredView.signedIn, false);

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

  try {
    const initial = await session.hydrate();
    assert.equal(initial.state, 'signed-out');
    assert.equal(initial.loginPresentation, 'desktop');

    const attempt = await session.beginSignIn();
    assert.ok(attempt.authorizationUrl.includes('code_challenge_method=S256'));
    assert.equal(attempt.redirectUri, `${mockOrigin}/iam/callback`);
    await attempt.cancel();
    assert.equal(released, true);
    await assert.rejects(() => attempt.waitForCompletion(), { code: 'IAM_ATTEMPT_CANCELLED' });
    assert.equal(session.view().state, 'signed-out');
  } finally {
    await session.dispose();
  }
});

test('state machine transitions remain pure and token-free', () => {
  const next = transition('signed-out', 'SIGN_IN');
  assert.equal(next.ok, true);
  assert.equal(next.state, 'authenticating');
  const view = createView('ready', { principal: 'emp-001' });
  assert.equal(view.signedIn, true);
  assert.equal(view.principal, 'emp-001');
});
