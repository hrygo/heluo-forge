import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { validateConfig } from '../src/config.mjs';
import { ENTERPRISE_CONFIG_SCHEMA, NETWORK_ZONE_RECORD_FILE, PROFILE_ENTERPRISE_CONFIG_FILE, readProfileIamConfig } from '../src/enterprise-config-file.mjs';
import { claimGatewayKey, resolveClaimEndpoint } from '../src/gateway-claim.mjs';
import { createIamRoutes } from '../src/routes.mjs';
import { createIamService } from './support/trusted-service.mjs';
import { createGrantStore } from '../src/store.mjs';
import { createAtomicGatewayFixture, seedGateway } from './support/atomic-gateway.mjs';
import { MemoryCredentials } from './support/memory-credentials.mjs';

const noopSleep = async () => {};
const LOOPBACK = ['http:', '//127.0.0.1'].join('');

function jsonResponse(status, body, headers = {}) {
  return new Response(body == null ? '' : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function makeSyntheticIdToken(claims) {
  const encode = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.sig`;
}

function makeReadySessionRecord(overrides = {}) {
  const now = Date.now();
  return {
    version: 1,
    issuer: 'https://iam.corp.example',
    clientId: 'forge-desktop',
    resource: 'https://gateway.corp.example',
    subject: 'E1001',
    scope: 'openid profile',
    obtainedAt: new Date(now).toISOString(),
    sessionInstanceId: 'A'.repeat(43),
    accessToken: 'at-ready-001',
    accessExpiresAt: new Date(now + 3_600_000).toISOString(),
    refreshToken: 'rt-ready-001',
    idToken: makeSyntheticIdToken({
      iss: 'https://iam.corp.example',
      sub: 'E1001',
      aud: 'forge-desktop',
      employeeNumber: 'E1001',
      name: '张三',
      department: '审计部',
    }),
    ...overrides,
  };
}

function createServiceFixture({
  claimUrl = 'https://claim.corp.example:8080',
  claimTokenRef = 'iam_gateway_claim_token',
  claimTokenValue = null,
  fetchImpl,
  initialGatewayKey = null,
  gatewayBaseURL = 'https://gateway.corp.example/v1',
} = {}) {
  const credentials = new MemoryCredentials();
  const atomic = createAtomicGatewayFixture(credentials);
  if (claimTokenValue) {
    credentials.set(claimTokenRef, claimTokenValue);
  }
  const grantStore = createGrantStore(credentials);
  const profileStore = {
    load: async () => ({
      profile: { workNo: 'E1001', name: '张三', department: '审计部' },
      claims: { workNo: 'employeeNumber', name: 'name', department: 'department' },
    }),
    save: async () => {},
    clear: async () => {},
  };
  const service = createIamService({
    issuer: 'https://iam.corp.example',
    authorizationEndpoint: 'https://iam.corp.example/authorize',
    tokenEndpoint: 'https://iam.corp.example/token',
    jwksUri: 'https://iam.corp.example/jwks',
    clientId: 'forge-desktop',
    gatewayResource: 'https://gateway.corp.example',
    redirectUri: `${LOOPBACK}:9/iam/callback`,
    profileFields: { workNo: 'employeeNumber', name: 'name', department: 'department' },
    gatewayClaimUrl: claimUrl,
    gatewayClaimTokenRef: claimTokenRef,
    gatewayClaimTimeoutMs: 5_000,
    managedModels: {
      baseURL: gatewayBaseURL,
    },
  }, {
    credentials,
    ...atomic.options,
    fetch: fetchImpl,
    profileStore,
    claimOptions: { sleep: noopSleep },
  });
  return { credentials, grantStore, service, initialGatewayKey, gatewayBaseURL };
}

async function seedReadySession({ credentials, grantStore, service, initialGatewayKey, gatewayBaseURL }) {
  await grantStore.write(makeReadySessionRecord());
  if (initialGatewayKey) {
    seedGateway(credentials, {
      value: initialGatewayKey,
      ownerSubject: 'E1001',
      enteredAt: new Date().toISOString(),
      issuer: 'https://iam.corp.example',
      baseURL: gatewayBaseURL,
    });
  }
  await service.hydrate();
}

test('resolveClaimEndpoint normalizes base URLs and rejects invalid inputs', () => {
  assert.equal(resolveClaimEndpoint('https://claim.corp.example:8080'), 'https://claim.corp.example:8080/v1/keys/claim');
  assert.equal(resolveClaimEndpoint('https://claim.corp.example:8080/'), 'https://claim.corp.example:8080/v1/keys/claim');
  assert.equal(resolveClaimEndpoint('https://claim.corp.example/api/'), 'https://claim.corp.example/api/v1/keys/claim');
  assert.equal(resolveClaimEndpoint('https://claim.corp.example/v1/keys/claim'), 'https://claim.corp.example/v1/keys/claim');
  assert.equal(resolveClaimEndpoint('https://claim.corp.example/v1/keys/claim/'), 'https://claim.corp.example/v1/keys/claim');
  const plainHttpBase = ['http:', '//claim.corp.example:8080'].join('');
  assert.equal(resolveClaimEndpoint(plainHttpBase), `${plainHttpBase}/v1/keys/claim`);

  assert.equal(resolveClaimEndpoint(''), null);
  assert.equal(resolveClaimEndpoint(null), null);
  assert.equal(resolveClaimEndpoint(['ftp:', '//claim.corp.example'].join('')), null);
  assert.equal(resolveClaimEndpoint(['https://', 'u:p@', 'claim.corp.example'].join('')), null);
  assert.equal(resolveClaimEndpoint('https://claim.corp.example?a=1'), null);
  assert.equal(resolveClaimEndpoint('https://claim.corp.example#frag'), null);
});

test('claimGatewayKey sends UTF-8 Content-Length, supports intranet-trust and Bearer modes, and ignores unknown fields', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    return jsonResponse(201, {
      api_key: 'gw-fixture-claim-key-001',
      key_hint: 'gw-fi...001',
      credential_id: 'cred_001',
      username: 'E1001',
      user_id: 'u_001',
      team_name: '研发团队',
      team_id: 't_001',
      agent_id: 'a_001',
      agent_name: 'demo-agent',
      gateway_url: 'https://gateway.corp.example',
      expires_at: '2027-03-28T00:00:00Z',
      created: true,
      created_at: '2026-12-28T00:00:00Z',
      extra_future_field: 'ignored-safely',
    }, { 'x-request-id': 'req-echo-01' });
  };

  // Intranet-trust mode (no Authorization header)
  const res1 = await claimGatewayKey({
    claimUrl: 'https://claim.corp.example:8080',
    username: 'E1001',
    displayName: '张三',
    teamName: '审计部',
    requestId: 'req-local-01',
    fetchImpl,
    sleep: noopSleep,
  });
  assert.equal(res1.apiKey, 'gw-fixture-claim-key-001');
  assert.equal(res1.keyHint, 'gw-fi...001');
  assert.equal(res1.credentialId, 'cred_001');
  assert.equal(res1.teamName, '研发团队');
  assert.equal(res1.created, true);
  assert.equal(res1.requestId, 'req-echo-01');

  assert.equal(seen[0].url, 'https://claim.corp.example:8080/v1/keys/claim');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(seen[0].init.headers['Content-Length'], String(Buffer.byteLength(seen[0].init.body, 'utf8')));
  assert.equal(seen[0].init.headers['X-Request-Id'], 'req-local-01');
  assert.equal('Authorization' in seen[0].init.headers, false);
  assert.deepEqual(JSON.parse(seen[0].init.body), {
    username: 'E1001',
    display_name: '张三',
    team_name: '审计部',
  });

  // Bearer token mode
  await claimGatewayKey({
    claimUrl: 'https://claim.corp.example:8080/v1/keys/claim',
    username: 'E1001',
    bearerToken: 'fixture-claim-bearer-001',
    fetchImpl,
    sleep: noopSleep,
  });
  assert.equal(seen[1].init.headers.Authorization, 'Bearer fixture-claim-bearer-001');
});

test('claimGatewayKey rejects empty or null api_key without retrying', async () => {
  for (const apiKeyValue of ['', null, '   ']) {
    let calls = 0;
    await assert.rejects(
      () => claimGatewayKey({
        claimUrl: 'https://claim.corp.example',
        username: 'E1001',
        maxRetries: 2,
        sleep: noopSleep,
        fetchImpl: async () => {
          calls += 1;
          return jsonResponse(200, {
            api_key: apiKeyValue,
            key_hint: 'gw-ol...999',
            credential_id: 'cred_old',
            team_name: '研发团队',
            created: false,
          });
        },
      }),
      (err) => {
        assert.equal(err.code, 'IAM_GATEWAY_CLAIM_EMPTY_KEY');
        assert.equal(err.details?.keyHint, 'gw-ol...999');
        assert.equal(err.details?.credentialId, 'cred_old');
        return true;
      },
    );
    assert.equal(calls, 1, 'empty api_key must never be retried');
  }
});

test('claimGatewayKey retries retryable errors with same X-Request-Id and honors Retry-After', async () => {
  const sleepDelays = [];
  const requestIds = [];
  let calls = 0;

  const result = await claimGatewayKey({
    claimUrl: 'https://claim.corp.example',
    username: 'E1001',
    requestId: 'req-retry-42',
    maxRetries: 2,
    retryDelayMs: 1000,
    sleep: async (ms) => { sleepDelays.push(ms); },
    fetchImpl: async (_url, init) => {
      calls += 1;
      requestIds.push(init.headers['X-Request-Id']);
      if (calls === 1) {
        return jsonResponse(409, { error: { code: 'REQUEST_IN_PROGRESS', message: 'busy' } });
      }
      if (calls === 2) {
        return jsonResponse(429, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, { 'Retry-After': '3' });
      }
      return jsonResponse(200, { api_key: 'gw-after-retry', key_hint: 'gw-af...try', created: false });
    },
  });

  assert.equal(calls, 3);
  assert.deepEqual(requestIds, ['req-retry-42', 'req-retry-42', 'req-retry-42']);
  assert.deepEqual(sleepDelays, [1000, 3000]);
  assert.equal(result.apiKey, 'gw-after-retry');
});

test('claimGatewayKey maps non-retryable errors immediately without retry and without secret leakage', async () => {
  const cases = [
    { status: 403, remoteCode: 'USER_NOT_WHITELISTED', expected: 'IAM_GATEWAY_CLAIM_NOT_WHITELISTED' },
    { status: 400, remoteCode: 'TEAM_NOT_BOUND', expected: 'IAM_GATEWAY_CLAIM_TEAM_NOT_BOUND' },
    { status: 409, remoteCode: 'CREDENTIAL_EXISTS_NO_KEY', expected: 'IAM_GATEWAY_CLAIM_KEY_UNAVAILABLE' },
    { status: 409, remoteCode: 'GATEWAY_USER_CONFLICT', expected: 'IAM_GATEWAY_CLAIM_USER_CONFLICT' },
    { status: 401, remoteCode: 'UNAUTHORIZED', expected: 'IAM_GATEWAY_CLAIM_UNAUTHORIZED' },
    { status: 502, remoteCode: 'GATEWAY_AUTH_FAILED', expected: 'IAM_GATEWAY_CLAIM_GATEWAY_AUTH_FAILED' },
    { status: 400, remoteCode: 'INVALID_REQUEST', expected: 'IAM_GATEWAY_CLAIM_REQUEST_INVALID' },
    { status: 413, remoteCode: 'PAYLOAD_TOO_LARGE', expected: 'IAM_GATEWAY_CLAIM_REQUEST_INVALID' },
    { status: 415, remoteCode: 'UNSUPPORTED_MEDIA_TYPE', expected: 'IAM_GATEWAY_CLAIM_REQUEST_INVALID' },
  ];

  const secretBearer = 'fixture-bearer-value-do-not-leak';
  for (const item of cases) {
    let calls = 0;
    await assert.rejects(
      () => claimGatewayKey({
        claimUrl: 'https://claim.corp.example',
        username: 'E1001',
        bearerToken: secretBearer,
        maxRetries: 2,
        sleep: noopSleep,
        fetchImpl: async () => {
          calls += 1;
          return jsonResponse(item.status, {
            error: {
              code: item.remoteCode,
              message: `raw-${item.remoteCode}`,
              details: { key_hint: 'gw-xx...yy' },
            },
          });
        },
      }),
      (err) => {
        assert.equal(err.code, item.expected);
        assert.equal(JSON.stringify(err).includes(secretBearer), false);
        assert.equal(err.message.includes(secretBearer), false);
        return true;
      },
    );
    assert.equal(calls, 1, `${item.status} ${item.remoteCode} must not be retried`);
  }
});

test('validateConfig and readProfileIamConfig support global and per-zone gatewayClaimUrl + token refs', () => {
  const globalOk = validateConfig({
    gatewayClaimUrl: 'https://claim.corp.example:8080/',
    gatewayClaimTokenRef: 'iam_gateway_claim_token',
    gatewayClaimTimeoutMs: 30_000,
  });
  assert.ok('value' in globalOk);
  assert.equal(globalOk.value.gatewayClaimUrl, 'https://claim.corp.example:8080');
  assert.equal(globalOk.value.gatewayClaimTokenRef, 'iam_gateway_claim_token');
  assert.equal(globalOk.value.gatewayClaimTimeoutMs, 30_000);

  const mixedBad = validateConfig({
    gatewayClaimUrl: 'https://claim-global.corp.example',
    dev: {
      managedModels: { baseURL: 'https://gw-dev.corp.example/v1' },
      gatewayConsoleUrl: 'https://console-dev.corp.example',
      gatewayClaimUrl: 'https://claim-dev.corp.example',
    },
    office: {
      managedModels: { baseURL: 'https://gw-office.corp.example/v1' },
      gatewayConsoleUrl: 'https://console-office.corp.example',
    },
  });
  assert.ok('issues' in mixedBad);

  const badTimeout = validateConfig({ gatewayClaimTimeoutMs: 500 });
  assert.ok('issues' in badTimeout);

  const dir = mkdtempSync(join(tmpdir(), 'forge-iam-claim-cfg-'));
  try {
    const rules = { dev: 'https://probe-dev.corp.example', office: 'https://probe-office.corp.example' };
    writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), JSON.stringify({
      schema: ENTERPRISE_CONFIG_SCHEMA,
      config: {
        iam: {
          issuer: 'https://iam.corp.example',
          authorizationEndpoint: 'https://iam.corp.example/authorize',
          tokenEndpoint: 'https://iam.corp.example/token',
          jwksUri: 'https://iam.corp.example/jwks',
          clientId: 'forge-desktop',
          dev: {
            managedModels: { baseURL: 'https://gw-dev.corp.example/v1' },
            gatewayConsoleUrl: 'https://console-dev.corp.example',
            gatewayClaimUrl: 'https://claim-dev.corp.example:8080',
          },
          office: {
            managedModels: { baseURL: 'https://gw-office.corp.example/v1' },
            gatewayConsoleUrl: 'https://console-office.corp.example',
            gatewayClaimUrl: 'https://claim-office.corp.example:8080',
          },
        },
      },
      install: { networkZones: rules },
    }), 'utf8');

    writeFileSync(join(dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'dev', detectedAt: '2026-12-28T00:00:00Z', entries: rules }), 'utf8');
    const devLoaded = readProfileIamConfig(dir);
    assert.ok('config' in devLoaded, JSON.stringify(devLoaded));
    assert.equal(devLoaded.config.gatewayClaimUrl, 'https://claim-dev.corp.example:8080');
    assert.equal(devLoaded.config.gatewayClaimTokenRef, 'iam_dev_gateway_claim_token');

    writeFileSync(join(dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'office', detectedAt: '2026-12-28T00:00:00Z', entries: rules }), 'utf8');
    const officeLoaded = readProfileIamConfig(dir);
    assert.ok('config' in officeLoaded, JSON.stringify(officeLoaded));
    assert.equal(officeLoaded.config.gatewayClaimUrl, 'https://claim-office.corp.example:8080');
    assert.equal(officeLoaded.config.gatewayClaimTokenRef, 'iam_office_gateway_claim_token');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('IAM service skips claim when valid local gateway token already exists', async (t) => {
  let claimCalls = 0;
  const fixture = createServiceFixture({
    fetchImpl: async (url) => {
      if (String(url).includes('/v1/keys/claim')) {
        claimCalls += 1;
        return jsonResponse(200, { api_key: 'gw-should-not-be-called' });
      }
      return jsonResponse(200, { data: [] });
    },
  });
  t.after(() => fixture.service.dispose());

  await seedReadySession({ ...fixture, initialGatewayKey: 'gw-existing-local-key-123456' });
  const result = await fixture.service.claimGatewayCredential({ manual: true });
  assert.equal(result.claimed, false);
  assert.equal(result.skipped, 'already-configured');
  assert.equal(claimCalls, 0);
});

test('IAM service auto-claims on hydrate when local token is missing and never leaks api_key in view', async (t) => {
  const claimedSecret = 'gw-auto-claimed-key-987654321';
  const bearerSecret = 'fixture-claim-bearer-abc';
  let seenAuthHeader = null;
  let seenBody = null;

  const fixture = createServiceFixture({
    claimTokenValue: bearerSecret,
    fetchImpl: async (url, init) => {
      if (String(url).includes('/v1/keys/claim')) {
        seenAuthHeader = init.headers.Authorization ?? null;
        seenBody = JSON.parse(init.body);
        return jsonResponse(201, {
          api_key: claimedSecret,
          key_hint: 'gw-au...321',
          credential_id: 'cred_auto_01',
          team_name: '审计部',
          gateway_url: 'https://gateway.corp.example',
          created: true,
        });
      }
      return jsonResponse(200, { data: [{ id: 'corp-chat' }] });
    },
  });
  t.after(() => fixture.service.dispose());

  await fixture.grantStore.write(makeReadySessionRecord());
  await fixture.service.hydrate();

  // Wait for non-blocking background auto-claim to settle.
  for (let i = 0; i < 40; i += 1) {
    const view = await fixture.service.getView();
    if (view.gatewayCredential?.state === 'configured') break;
    await new Promise((r) => setTimeout(r, 25));
  }

  const view = await fixture.service.getView();
  assert.equal(seenAuthHeader, `Bearer ${bearerSecret}`);
  assert.deepEqual(seenBody, { username: 'E1001', display_name: '张三', team_name: '审计部' });
  assert.equal(view.gatewayCredential.state, 'configured');
  assert.equal(view.gatewayClaim.enabled, true);
  assert.equal(view.gatewayClaim.state, 'succeeded');
  assert.equal(view.gatewayClaim.keyHint, 'gw-au...321');
  assert.equal(view.gatewayClaim.credentialId, 'cred_auto_01');
  assert.equal(view.gatewayClaim.teamName, '审计部');
  assert.equal(JSON.stringify(view).includes(claimedSecret), false);
  assert.equal(JSON.stringify(view).includes(bearerSecret), false);
});

test('POST /api/forge-iam/credential/claim surfaces failure reason, supports retry, and signOut resets claim state', async (t) => {
  let attempt = 0;
  const fixture = createServiceFixture({
    fetchImpl: async (url) => {
      if (String(url).includes('/v1/keys/claim')) {
        attempt += 1;
        if (attempt === 1) {
          return jsonResponse(403, {
            error: { code: 'USER_NOT_WHITELISTED', message: 'not whitelisted' },
          });
        }
        return jsonResponse(200, {
          api_key: 'gw-retried-key-123456',
          key_hint: 'gw-re...456',
          credential_id: 'cred_retry_01',
          created: false,
        });
      }
      return jsonResponse(200, { data: [] });
    },
  });
  t.after(() => fixture.service.dispose());

  await fixture.grantStore.write(makeReadySessionRecord());
  await fixture.service.hydrate();
  for (let i = 0; i < 40; i += 1) {
    const view = await fixture.service.getView();
    if (view.gatewayClaim?.state === 'failed') break;
    await new Promise((r) => setTimeout(r, 25));
  }

  const handle = createIamRoutes(fixture.service, { getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }) });

  // 1. Auto-claim failed with NOT_WHITELISTED
  const failedView = await fixture.service.getView();
  assert.equal(failedView.gatewayClaim.state, 'failed');
  assert.equal(failedView.gatewayClaim.code, 'IAM_GATEWAY_CLAIM_NOT_WHITELISTED');

  // 2. Manual retry via route succeeds
  const req = {
    method: 'POST',
    url: '/api/forge-iam/credential/claim',
    headers: {
      'x-forge-iam-request': '1',
      'content-type': 'application/json',
    },
  };
  let rawPayload = '';
  const res = {
    statusCode: 0,
    headers: {},
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(chunk = '') { rawPayload += String(chunk); this.headersSent = true; },
  };
  await handle(req, res);
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(rawPayload);
  assert.equal(body.claimed, true);
  assert.equal(body.view.gatewayCredential.state, 'configured');
  assert.equal(body.view.gatewayClaim.state, 'succeeded');
  assert.equal(JSON.stringify(body).includes('gw-retried-key-123456'), false);

  // 3. Sign out resets claim state back to idle
  await fixture.service.signOut();
  const signedOutView = await fixture.service.getView();
  assert.equal(signedOutView.gatewayClaim.state, 'idle');
  assert.equal(signedOutView.gatewayClaim.code, null);
});

test('manual POST /api/forge-iam/credential/claim joining a failing in-flight auto-claim returns error HTTP status', async (t) => {
  let releaseClaim;
  const claimGate = new Promise((resolve) => { releaseClaim = resolve; });
  let claimCalls = 0;

  const fixture = createServiceFixture({
    fetchImpl: async (url) => {
      if (String(url).includes('/v1/keys/claim')) {
        claimCalls += 1;
        await claimGate;
        return jsonResponse(403, {
          error: { code: 'USER_NOT_WHITELISTED', message: 'not whitelisted' },
        });
      }
      return jsonResponse(200, { data: [] });
    },
  });
  t.after(() => fixture.service.dispose());

  await fixture.grantStore.write(makeReadySessionRecord());
  await fixture.service.hydrate();

  for (let i = 0; i < 40; i += 1) {
    if (fixture.service.getView().gatewayClaim?.state === 'claiming') break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(fixture.service.getView().gatewayClaim.state, 'claiming');

  const handle = createIamRoutes(fixture.service, { getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }) });
  const req = {
    method: 'POST',
    url: '/api/forge-iam/credential/claim',
    headers: {
      'x-forge-iam-request': '1',
      'content-type': 'application/json',
    },
  };
  let rawPayload = '';
  const res = {
    statusCode: 0,
    headers: {},
    headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(chunk = '') { rawPayload += String(chunk); this.headersSent = true; },
  };

  const routePromise = handle(req, res);
  releaseClaim();
  await routePromise;

  assert.equal(claimCalls, 1);
  assert.equal(res.statusCode, 403);
  const body = JSON.parse(rawPayload);
  assert.equal(body.error?.code, 'IAM_GATEWAY_CLAIM_NOT_WHITELISTED');
  assert.equal(body.view?.gatewayClaim?.state, 'failed');
});

test('clearGatewayCredential resets succeeded claim state to idle so manual claim can be retried', async (t) => {
  let claimCalls = 0;
  const fixture = createServiceFixture({
    fetchImpl: async (url) => {
      if (String(url).includes('/v1/keys/claim')) {
        claimCalls += 1;
        return jsonResponse(201, {
          api_key: `gw-cleared-reclaim-${claimCalls}`,
          key_hint: `gw-cl...00${claimCalls}`,
          credential_id: `cred_clear_${claimCalls}`,
          created: true,
        });
      }
      return jsonResponse(200, { data: [] });
    },
  });
  t.after(() => fixture.service.dispose());

  await fixture.grantStore.write(makeReadySessionRecord());
  await fixture.service.hydrate();
  for (let i = 0; i < 40; i += 1) {
    if (fixture.service.getView().gatewayClaim?.state === 'succeeded') break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(fixture.service.getView().gatewayClaim.state, 'succeeded');

  const clearedView = await fixture.service.clearGatewayCredential();
  assert.equal(clearedView.gatewayCredential.state, 'unconfigured');
  assert.equal(clearedView.gatewayClaim.state, 'idle');
  assert.equal(clearedView.gatewayClaim.code, null);
  assert.equal(clearedView.gatewayClaim.keyHint, null);

  const reclaimed = await fixture.service.claimGatewayCredential({ manual: true });
  assert.equal(reclaimed.claimed, true);
  assert.equal(claimCalls, 2);
  assert.equal(reclaimed.view.gatewayClaim.state, 'succeeded');
});

test('manual saveGatewayCredential aborts in-flight auto-claim and prevents stale overwrite', async (t) => {
  let claimSignal = null;
  let markClaimStarted;
  const claimStarted = new Promise((resolve) => { markClaimStarted = resolve; });
  let releaseClaim;
  const claimGate = new Promise((resolve) => { releaseClaim = resolve; });

  const fixture = createServiceFixture({
    fetchImpl: async (url, init) => {
      if (String(url).includes('/v1/keys/claim')) {
        claimSignal = init.signal;
        markClaimStarted();
        await claimGate;
        return jsonResponse(201, {
          api_key: 'gw-stale-auto-claim-key-000',
          key_hint: 'gw-st...000',
          credential_id: 'cred_stale',
          created: true,
        });
      }
      return jsonResponse(200, { data: [] });
    },
  });
  t.after(() => fixture.service.dispose());

  await fixture.grantStore.write(makeReadySessionRecord());
  await fixture.service.hydrate();
  await claimStarted;
  assert.equal(fixture.service.getView().gatewayClaim.state, 'claiming');
  assert.ok(claimSignal);

  const manualKey = 'gw-manual-override-key-999';
  const savedView = await fixture.service.saveGatewayCredential({ key: manualKey });
  assert.equal(claimSignal.aborted, true);
  assert.equal(savedView.gatewayCredential.state, 'configured');
  assert.equal(savedView.gatewayClaim.state, 'idle');

  releaseClaim();
  await new Promise((r) => setTimeout(r, 30));

  const finalView = fixture.service.getView();
  assert.equal(finalView.gatewayClaim.state, 'idle');
  assert.equal(finalView.gatewayCredential.state, 'configured');
  const storedSnapshot = JSON.stringify([
    ...fixture.credentials.records.values(),
    ...fixture.credentials.refs.values(),
  ]);
  assert.ok(storedSnapshot.includes(manualKey), 'manual key must remain stored');
  assert.equal(storedSnapshot.includes('gw-stale-auto-claim-key-000'), false, 'aborted auto-claim must not overwrite manual key');
});

test('zoned gatewayClaimTokenRef does not implicitly fall back to global iam_gateway_claim_token', async (t) => {
  let seenAuthHeader = 'unset';
  const fixture = createServiceFixture({
    claimTokenRef: 'iam_dev_gateway_claim_token',
    claimTokenValue: null,
    fetchImpl: async (url, init) => {
      if (String(url).includes('/v1/keys/claim')) {
        seenAuthHeader = init.headers.Authorization ?? null;
        return jsonResponse(201, {
          api_key: 'gw-zoned-intranet-key-123',
          key_hint: 'gw-zo...123',
          credential_id: 'cred_zoned_01',
          created: true,
        });
      }
      return jsonResponse(200, { data: [] });
    },
  });
  t.after(() => fixture.service.dispose());

  // Seed global token only — zoned dev ref is intentionally absent.
  await fixture.credentials.set('iam_gateway_claim_token', 'global-token-must-not-be-used');

  await fixture.grantStore.write(makeReadySessionRecord());
  await fixture.service.hydrate();
  for (let i = 0; i < 40; i += 1) {
    if (fixture.service.getView().gatewayClaim?.state === 'succeeded') break;
    await new Promise((r) => setTimeout(r, 20));
  }

  assert.equal(seenAuthHeader, null);
});

test('claimGatewayKey enforces timeoutMs across slow response.text() body reads', async () => {
  let capturedSignal = null;
  const fetchImpl = async (_url, init) => {
    capturedSignal = init.signal;
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () => new Promise((_resolve, reject) => {
        const onAbort = () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (init.signal.aborted) {
          onAbort();
          return;
        }
        init.signal.addEventListener('abort', onAbort, { once: true });
      }),
    };
  };

  await assert.rejects(
    () => claimGatewayKey({
      claimUrl: 'https://claim.corp.example',
      username: 'E1001',
      timeoutMs: 40,
      maxRetries: 0,
      sleep: noopSleep,
      fetchImpl,
    }),
    (err) => {
      assert.equal(err.code, 'IAM_GATEWAY_CLAIM_UNAVAILABLE');
      return true;
    },
  );
  assert.equal(capturedSignal?.aborted, true);
});
