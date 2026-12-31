// A real child process observes the durable pending grant after the owner
// receives a timeout or a malformed successful rotation.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createIamService } from './support/trusted-service.mjs';
import { startMockOidc } from './support/mock-oidc.mjs';
import { configFor, expireAccessToken, runWorker, signIn, storedGrant } from '../spec/fixtures/dual-process-refresh.mjs';

test('a refresh that exceeds five seconds fails instead of hanging', async (t) => {
  const mock = await startMockOidc({ refreshDelayMs: 15_000 });
  t.after(() => mock.close());
  const dir = await mkdtemp(join(tmpdir(), 'iam-slow-'));
  const config = configFor(mock);
  const credentials = await signIn(dir, config);
  await expireAccessToken(credentials);
  const before = await storedGrant(credentials);
  mock.control.refreshDelayMs = 15_000;

  const result = await runWorker(dir, config);

  assert.equal(result.ok, false, 'the refresh must not succeed past the bound');
  assert.ok(result.elapsedMs >= 4500, `gave up too early: ${result.elapsedMs}ms`);
  assert.ok(result.elapsedMs < 12_000, `did not respect the 5s bound: ${result.elapsedMs}ms`);
  const after = await storedGrant(credentials);
  assert.equal(after.refreshToken, before.refreshToken, 'a timed-out refresh must not change the stored grant');
  assert.equal(after.refreshOperation?.state, 'pending');
  const count = mock.counts.token;
  const retry = await runWorker(dir, config);
  assert.equal(retry.ok, false);
  assert.equal(mock.counts.token, count, 'a timeout never permits resending the refresh token');
});

// These malformed successful responses are synthetic local faults, not claims
// about any vendor's refresh-token behavior.
for (const fault of ['missing', 'unchanged']) {
  test(`a ${fault} refresh token in a successful response stays pending and is never replayed`, async (t) => {
    const mock = await startMockOidc();
    t.after(() => mock.close());
    const dir = await mkdtemp(join(tmpdir(), 'iam-invalid-rotation-'));
    const config = configFor(mock);
    const credentials = await signIn(dir, config);
    await expireAccessToken(credentials);
    const before = await storedGrant(credentials);
    const beforeCount = mock.counts.token;
    let injected = false;
    const service = createIamService(config, { credentials, fetch: async (url, init) => {
      const response = await fetch(url, init);
      if (String(url) !== config.tokenEndpoint || new URLSearchParams(init?.body).get('grant_type') !== 'refresh_token') return response;
      const payload = await response.json();
      injected = response.status === 200 && typeof payload.refresh_token === 'string'
        && payload.refresh_token !== before.refreshToken;
      if (fault === 'missing') delete payload.refresh_token;
      else payload.refresh_token = before.refreshToken;
      return new Response(JSON.stringify(payload), { status: response.status, headers: response.headers });
    } });

    const first = await service.resolveToken().then(
      (token) => ({ ok: true, returnedOldAccessToken: token === before.accessToken }),
      (error) => ({ ok: false, code: error?.code, returnedOldAccessToken: false }),
    );
    const afterFirst = await storedGrant(credentials);
    const countAfterFirst = mock.counts.token;
    const retry = await runWorker(dir, config);
    const afterRetry = await storedGrant(credentials);

    assert.deepEqual({
      injected,
      firstRequestCount: countAfterFirst - beforeCount,
      idpConsumedOldRefreshToken: !mock.refreshTokens.has(before.refreshToken),
      firstOk: first.ok,
      firstCode: first.code,
      returnedOldAccessToken: first.returnedOldAccessToken,
      firstReady: service.getView().state === 'ready',
      pendingAfterFirst: afterFirst?.refreshOperation?.state === 'pending',
      retryOk: retry.ok,
      retryCode: retry.code,
      retryReturnedToken: retry.hasToken === true,
      retryReady: retry.state === 'ready',
      additionalTokenRequests: mock.counts.token - countAfterFirst,
      pendingAfterRetry: afterRetry?.refreshOperation?.state === 'pending',
    }, {
      injected: true,
      firstRequestCount: 1,
      idpConsumedOldRefreshToken: true,
      firstOk: false,
      firstCode: 'IAM_REAUTH_REQUIRED',
      returnedOldAccessToken: false,
      firstReady: false,
      pendingAfterFirst: true,
      retryOk: false,
      retryCode: 'IAM_REAUTH_REQUIRED',
      retryReturnedToken: false,
      retryReady: false,
      additionalTokenRequests: 0,
      pendingAfterRetry: true,
    });
  });
}
