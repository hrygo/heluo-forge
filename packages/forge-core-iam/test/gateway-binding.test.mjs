import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ENTERPRISE_CONFIG_SCHEMA, NETWORK_ZONE_RECORD_FILE, PROFILE_ENTERPRISE_CONFIG_FILE, readProfileIamConfig,
} from '../src/enterprise-config-file.mjs';

import { createIamService } from '../src/service.mjs';
import { createIamRoutes } from '../src/routes.mjs';
import { createManagedModelRuntime } from '../src/managed-models.mjs';
import { createGrantStore, createGatewayCredentialStore, GATEWAY_RECORD_KEY, GATEWAY_REF } from '../src/store.mjs';
import { BINDING_REASONS, evaluateGatewayBinding, resolveTargetBaseURL } from '../src/gateway-binding.mjs';
import { createAtomicGatewayFixture } from './support/atomic-gateway.mjs';

const now = Date.parse('2030-01-01T00:00:00.000Z');
const issuer = 'https://iam.corp.example';
const gatewayA = 'https://gateway-a.corp.example/v1';
const gatewayB = 'https://gateway-b.corp.example/v1';
const baseConfig = {
  issuer, clientId: 'synthetic-client',
  authorizationEndpoint: 'https://iam.corp.example/authorize',
  tokenEndpoint: 'https://iam.corp.example/token', jwksUri: 'https://iam.corp.example/jwks',
};
const key = `uag-${'a'.repeat(32)}`;
const record = extra => ({
  version: 3, ownerSubject: 'synthetic-subject', issuer, baseURL: gatewayA,
  enteredAt: '2030-01-01T00:00:00.000Z', writeOperationId: randomUUID(),
  valueDigest: 'a'.repeat(64), ...extra,
});

// ── 纯判定：每条理由都能被单独触发，绑定成立时没有任何理由 ──────────────

test('a v3 record under the same issuer is the only bound case; the address is not an anchor (issues #226, #910)', () => {
  assert.deepEqual(evaluateGatewayBinding({ credential: record(), expectedIssuer: issuer }), { bound: true });
  // A Key entered under another address stays bound: the enterprise
  // configuration decides where it is sent (issue #910).
  assert.deepEqual(evaluateGatewayBinding({ credential: record({ baseURL: gatewayB }), expectedIssuer: issuer }), { bound: true });
});

test('every unprovable binding reports its own reason (issue #226)', () => {
  const cases = [
    [undefined, BINDING_REASONS.LEGACY_UNBOUND],
    [record({ version: 2 }), BINDING_REASONS.LEGACY_UNBOUND],
    [record({ version: 1 }), BINDING_REASONS.LEGACY_UNBOUND],
    [record({ issuer: '' }), BINDING_REASONS.ISSUER_MISSING],
    [record({ issuer: 'https://other-iam.corp.example' }), BINDING_REASONS.ISSUER_CHANGED],
    [record({ baseURL: undefined }), BINDING_REASONS.ADDRESS_MISSING],
  ];
  for (const [credential, reason] of cases) {
    const result = evaluateGatewayBinding({ credential, expectedIssuer: issuer });
    assert.equal(result.bound, false, reason);
    assert.equal(result.reason, reason);
  }
  // A trusted issuer that this instance does not know cannot pin anything.
  assert.equal(evaluateGatewayBinding({ credential: record(), expectedIssuer: '' }).reason, BINDING_REASONS.ISSUER_CHANGED);
});

test('the send target is the enterprise address whenever one is configured (issue #226)', () => {
  assert.equal(resolveTargetBaseURL({ credentialBaseURL: gatewayB, authoritativeBaseURL: gatewayA }), gatewayA);
  assert.equal(resolveTargetBaseURL({ credentialBaseURL: gatewayA }), gatewayA);
  assert.equal(resolveTargetBaseURL({}), undefined);
});

// ── 记录层：v3 必须带 issuer 与地址；v2 可被一次重录替换；v1 仍只读 ─────────

function storeFixture() {
  const fixture = createAtomicGatewayFixture();
  const store = createGatewayCredentialStore(fixture.credentials, fixture.options);
  return { ...fixture, store };
}

test('saving without a trusted issuer or a target address is refused (issue #226)', async () => {
  const f = storeFixture();
  const base = { value: key, ownerSubject: 'synthetic-subject', enteredAt: '2030-01-01T00:00:00.000Z' };
  for (const input of [{ ...base, baseURL: gatewayA }, { ...base, issuer }, { ...base }]) {
    await assert.rejects(() => f.store.save(input), (error) => error.code === 'IAM_GATEWAY_BINDING_INCOMPLETE');
  }
  assert.equal(f.credentials.refs.size, 0);
  assert.equal(f.credentials.records.size, 0);
});

test('a bound record stores issuer and address and round-trips (issue #226)', async () => {
  const f = storeFixture();
  const saved = await f.store.save({ value: key, issuer, baseURL: gatewayA, ownerSubject: 'synthetic-subject', enteredAt: '2030-01-01T00:00:00.000Z' });
  assert.equal(saved.credential.version, 3);
  assert.equal(saved.credential.issuer, issuer);
  assert.equal(saved.credential.baseURL, gatewayA);
  assert.deepEqual(await f.store.resolve(saved.credential), { value: key, source: 'keychain' });
});

test('an unbound v2 record can be replaced once by a bound v3 record (issue #226)', async () => {
  const f = storeFixture();
  // A record written before the binding existed: same digest rules, no issuer.
  f.credentials.records.set(GATEWAY_RECORD_KEY, {
    kind: 'grant',
    payload: {
      version: 2, ownerSubject: 'synthetic-subject', baseURL: gatewayA, enteredAt: '2030-01-01T00:00:00.000Z',
      writeOperationId: randomUUID(),
      valueDigest: createHash('sha256').update(key).digest('hex'),
    },
  });
  f.credentials.refs.set(GATEWAY_REF, key);
  const saved = await f.store.save({ value: `${key}-new`, issuer, baseURL: gatewayA, ownerSubject: 'synthetic-subject', enteredAt: '2030-01-02T00:00:00.000Z' });
  assert.equal(saved.credential.version, 3);
  assert.equal(f.credentials.refs.get(GATEWAY_REF), `${key}-new`);
});

test('a v1 record is invalid and stays read-only instead of being migrated (issue #226)', async () => {
  const f = storeFixture();
  f.credentials.records.set(GATEWAY_RECORD_KEY, {
    kind: 'grant', payload: { version: 1, ownerSubject: 'synthetic-subject', enteredAt: '2030-01-01T00:00:00.000Z' },
  });
  f.credentials.refs.set(GATEWAY_REF, key);
  // No value digest means the record cannot be verified, so it is not migrated
  // and not repairable in place; the stored pair is untouched.
  const before = f.pair();
  assert.deepEqual(await f.store.read(), { ok: false, reason: 'invalid-credential', errors: ['unsupported gateway credential version'] });
  assert.deepEqual(f.pair(), before);
  await assert.rejects(
    () => f.store.save({ value: key, issuer, baseURL: gatewayA, ownerSubject: 'synthetic-subject', enteredAt: '2030-01-02T00:00:00.000Z' }),
    (error) => error.code === 'IAM_GATEWAY_LEGACY_READ_ONLY',
  );
});

// ── 服务层：保存门禁、发送目标、重录提示与 A→B→A ──────────────────────

/**
 * `catalogue` adds a real managed-model runtime over a synthetic model list.
 * The model gateway is the only network: every request is recorded so a test
 * can assert the address a stored Key actually travelled to. `trusted` marks the
 * model-selection store as verified, without which a selection write is refused
 * before it ever reaches the gateway check.
 */
async function serviceWith(t, { managedModels = { baseURL: gatewayA }, fixture = createAtomicGatewayFixture(), catalogue, trusted = false } = {}) {
  await createGrantStore(fixture.credentials).write({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer, clientId: baseConfig.clientId, subject: 'synthetic-subject',
    accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh', scope: 'openid',
    obtainedAt: new Date(now - 60000).toISOString(), accessExpiresAt: new Date(now + 3600000).toISOString(),
  });
  const runtime = {};
  const gatewayRequests = [];
  const service = createIamService(
    { ...baseConfig, ...(managedModels === null ? {} : { managedModels }) },
    {
      credentials: fixture.credentials, now: () => now, ...fixture.options, fetch: async () => { throw new Error('no network permitted'); },
      // A trusted model-selection store: an untrusted one refuses the write
      // before it ever reaches the gateway check this harness exists to cover.
      ...(catalogue || trusted ? { verifyAtomicStore: candidate => candidate === fixture.credentials } : {}),
      ...(catalogue ? { getManagedModelRuntime: () => runtime.model } : {}),
    },
  );
  t.after(() => service.dispose());
  if (catalogue) {
    // The startup order of a real Host: adopt the stored session and publish
    // the credential summary before the runtime reads the catalogue.
    await service.hydrate();
    await service.loadGatewayCredential({ force: true });
    runtime.model = createManagedModelRuntime({
      host: { llm: { registerAdapter() {} }, on() {}, emit() {} },
      config: { ...baseConfig, defaultProvider: 'enterprise', managedModels },
      iam: service, async createAdapter() { return {}; }, requestHeaders: async () => ({}),
      async fetch(url, init) {
        gatewayRequests.push({ url: String(url), authorization: new Headers(init?.headers).get('authorization') });
        return Response.json({ data: catalogue.map(id => ({ id })) });
      },
    });
    t.after(() => runtime.model.dispose());
  }
  return { ...fixture, service, runtime: runtime.model, gatewayRequests };
}

test('a save request carrying a different address is rejected and stores nothing (issue #226)', async (t) => {
  const f = await serviceWith(t);
  await assert.rejects(
    () => f.service.saveGatewayCredential({ key, baseURL: gatewayB }),
    (error) => error.code === 'IAM_GATEWAY_URL_MISMATCH' && !JSON.stringify(error).includes(key),
  );
  assert.equal(f.credentials.refs.has(GATEWAY_REF), false);
  assert.equal(f.credentials.records.has(GATEWAY_RECORD_KEY), false);
});

test('a matching save records the authoritative address and issuer (issue #226)', async (t) => {
  const f = await serviceWith(t);
  const view = await f.service.saveGatewayCredential({ key });
  assert.equal(view.gatewayCredential.state, 'configured');
  assert.equal(view.gatewayCredential.baseURL, gatewayA);
  assert.equal(view.gatewayCredential.issuer, issuer);
  assert.equal(view.gatewayCredential.addressAuthoritative, true);
  const payload = f.credentials.records.get(GATEWAY_RECORD_KEY).payload;
  assert.equal(payload.issuer, issuer);
  assert.equal(payload.baseURL, gatewayA);
});

test('credential PUT rejects a draft from another account before changing the stored key', async (t) => {
  const f = await serviceWith(t);
  const handler = createIamRoutes(f.service, { getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }) });
  const server = createServer(handler);
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/api/forge-iam/credential`;
  const put = (value, expectedPrincipal) => fetch(endpoint, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Forge-Iam-Request': '1' },
    body: JSON.stringify({ key: value, baseURL: gatewayA, expectedPrincipal }),
  });

  assert.equal((await put(key, 'synthetic-subject')).status, 200);
  const before = f.credentials.records.get(GATEWAY_RECORD_KEY);
  const otherKey = `uag-${'b'.repeat(32)}`;
  const rejected = await put(otherKey, 'previous-subject');
  assert.equal(rejected.status, 409);
  const reply = await rejected.json();
  assert.equal(reply.error.code, 'IAM_GATEWAY_CHANGED');
  assert.equal(JSON.stringify(reply).includes(otherKey), false);
  assert.deepEqual(f.credentials.records.get(GATEWAY_RECORD_KEY), before);
  assert.equal(f.credentials.refs.get(GATEWAY_REF), key);
});

test('the call target is the authoritative address (issue #226)', async (t) => {
  const f = await serviceWith(t);
  await f.service.saveGatewayCredential({ key });
  const connection = await f.service.resolveGatewayConnection();
  assert.equal(connection.baseURL, gatewayA);
  assert.equal(connection.key, key);
});

// ── 网关迁移：地址不是绑定锚点，已保存的 Key 发往企业配置的当前地址（issue #910） ──

test('a gateway migration keeps the stored Key usable at the new address without re-entry (issue #910)', async (t) => {
  const saved = createAtomicGatewayFixture();
  const first = await serviceWith(t, { fixture: saved });
  await first.service.saveGatewayCredential({ key });
  // The same stored credentials are now read by an instance configured for B:
  // the enterprise gateway moved, and B still accepts the Keys issued under A.
  const second = await serviceWith(t, { managedModels: { baseURL: gatewayB }, fixture: saved });
  const connection = await second.service.resolveGatewayConnection();
  assert.equal(connection.baseURL, gatewayB);
  assert.equal(connection.key, key);
  const view = await second.service.loadGatewayCredential({ force: true });
  assert.equal(view.state, 'configured');
  assert.equal(view.baseURL, gatewayB);
  assert.equal(view.addressAuthoritative, true);
  assert.equal(view.rebindReason, undefined);
  // A migration is a configuration change: the stored record is not rewritten.
  assert.equal(saved.credentials.records.get(GATEWAY_RECORD_KEY).payload.baseURL, gatewayA);
  assert.equal(saved.credentials.refs.get(GATEWAY_REF), key);
  // Replacing the Key stays possible: rotating it at the new gateway re-enters it.
  const rotated = await second.service.saveGatewayCredential({ key: `${key}-for-b` });
  assert.equal(rotated.gatewayCredential.state, 'configured');
  assert.equal((await second.service.resolveGatewayConnection()).key, `${key}-for-b`);
});

test('reselecting the installation network keeps the saved Key and sends it only to the selected catalogue', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'iam-gateway-zone-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const entries = { dev: 'https://dev-dop.corp.example', office: 'https://office-dop.corp.example' };
  const iam = {
    ...baseConfig, defaultProvider: 'enterprise',
    dev: { managedModels: { baseURL: gatewayA }, gatewayConsoleUrl: 'https://dev.corp.example/keys' },
    office: { managedModels: { baseURL: gatewayB }, gatewayConsoleUrl: 'https://office.corp.example/keys' },
  };
  writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), JSON.stringify({
    schema: ENTERPRISE_CONFIG_SCHEMA, config: { iam }, install: { networkZones: entries },
  }));
  const fixture = createAtomicGatewayFixture();
  const first = await serviceWith(t, { fixture });
  await first.service.saveGatewayCredential({ key });
  const original = structuredClone(fixture.credentials.records.get(GATEWAY_RECORD_KEY));
  for (const zone of ['office', 'dev']) {
    writeFileSync(join(dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone, entries, detectedAt: new Date(now).toISOString() }));
    const { config } = readProfileIamConfig(dir, { configFrom: 'unified-file' });
    const active = await serviceWith(t, { fixture, managedModels: config.managedModels, catalogue: ['corp-model'] });
    await active.runtime.ready;
    assert.ok(active.gatewayRequests.length > 0);
    for (const request of active.gatewayRequests) {
      assert.equal(request.url, `${iam[zone].managedModels.baseURL}/models`);
      assert.equal(request.authorization, `Bearer ${key}`);
    }
    assert.deepEqual(fixture.credentials.records.get(GATEWAY_RECORD_KEY), original);
  }
});

test('the migrated Key travels to the configured address, and only there (issue #910)', async (t) => {
  const saved = createAtomicGatewayFixture();
  const first = await serviceWith(t, { fixture: saved });
  await first.service.saveGatewayCredential({ key });
  const second = await serviceWith(t, { managedModels: { baseURL: gatewayB }, fixture: saved, catalogue: ['corp-model'] });
  await second.runtime.ready;
  assert.ok(second.gatewayRequests.length > 0, 'the catalogue must have been read at the new address');
  for (const request of second.gatewayRequests) {
    assert.equal(request.url, `${gatewayB}/models`);
    assert.equal(request.authorization, `Bearer ${key}`);
  }
});

test('after a migration the preferred model still saves for the same person (issue #910)', async (t) => {
  const saved = createAtomicGatewayFixture();
  const first = await serviceWith(t, { fixture: saved });
  await first.service.saveGatewayCredential({ key });
  const second = await serviceWith(t, { managedModels: { baseURL: gatewayB }, fixture: saved, catalogue: ['corp-model'] });
  await second.runtime.ready;
  const { attemptId } = second.service.issueModelPreference('corp-model');
  const result = await second.service.updateModelOptions(undefined, { defaultModelId: 'corp-model', attemptId });
  assert.equal(result.persisted, true);
  assert.equal((await second.service.checkModelPreference(attemptId)).state, 'applied');
  // Saving a model is not a credential write: the record still carries A.
  assert.equal(saved.credentials.records.get(GATEWAY_RECORD_KEY).payload.baseURL, gatewayA);
});

test('the model selection made before a migration is still in effect after it (issue #910)', async (t) => {
  const saved = createAtomicGatewayFixture();
  const first = await serviceWith(t, { fixture: saved, trusted: true });
  await first.service.saveGatewayCredential({ key });
  await first.service.saveModelSelection({ models: { 'corp-model': {} }, defaultModelId: 'corp-model' });
  // The upgraded installation starts with the enterprise configuration pointing
  // at B and the person doing nothing.
  const second = await serviceWith(t, { managedModels: { baseURL: gatewayB }, fixture: saved, catalogue: ['corp-model'] });
  await second.runtime.ready;
  const access = second.runtime.getView();
  assert.equal(access.state, 'ready', access.error);
  assert.deepEqual(access.enabled, ['corp-model']);
  assert.equal(access.defaultModelId, 'corp-model');
});

test('A → B → A keeps the same Key usable at every step (issue #910)', async (t) => {
  const saved = createAtomicGatewayFixture();
  const a = await serviceWith(t, { fixture: saved });
  await a.service.saveGatewayCredential({ key });
  const b = await serviceWith(t, { managedModels: { baseURL: gatewayB }, fixture: saved });
  assert.equal((await b.service.resolveGatewayConnection()).key, key);
  const back = await serviceWith(t, { fixture: saved });
  const connection = await back.service.resolveGatewayConnection();
  assert.equal(connection.baseURL, gatewayA);
  assert.equal(connection.key, key);
  // Nothing was re-entered, so the original record is still the stored one.
  assert.equal(saved.credentials.refs.get(GATEWAY_REF), key);
});

test('a migration does not loosen the identity binding: a changed issuer still stops the migrated Key (issue #910)', async (t) => {
  const saved = createAtomicGatewayFixture();
  const first = await serviceWith(t, { fixture: saved });
  await first.service.saveGatewayCredential({ key });
  const movedIssuer = 'https://iam-2.corp.example';
  await createGrantStore(saved.credentials).write({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: movedIssuer, clientId: baseConfig.clientId, subject: 'synthetic-subject',
    accessToken: 'synthetic-access-2', refreshToken: 'synthetic-refresh-2', scope: 'openid',
    obtainedAt: new Date(now - 60000).toISOString(), accessExpiresAt: new Date(now + 3600000).toISOString(),
  });
  const moved = createIamService(
    { ...baseConfig, issuer: movedIssuer, managedModels: { baseURL: gatewayB } },
    { credentials: saved.credentials, now: () => now, ...saved.options, fetch: async () => { throw new Error('no network permitted'); } },
  );
  t.after(() => moved.dispose());
  // The address moved and so did the issuer: only the address is forgiven.
  await assert.rejects(
    () => moved.resolveGatewayConnection(),
    (error) => error.code === 'IAM_GATEWAY_CREDENTIAL_REBIND_REQUIRED' && error.details?.reason === BINDING_REASONS.ISSUER_CHANGED,
  );
  assert.equal(saved.credentials.refs.get(GATEWAY_REF), key);
});

test('a record written before the binding existed asks for one re-entry and is not sent (issue #226)', async (t) => {
  const fixture = createAtomicGatewayFixture();
  const f = await serviceWith(t, { fixture });
  // v2 payload: the shape older releases wrote, with a valid value digest.
  fixture.credentials.records.set(GATEWAY_RECORD_KEY, {
    kind: 'grant',
    payload: {
      version: 2, ownerSubject: 'synthetic-subject', baseURL: gatewayA, enteredAt: '2030-01-01T00:00:00.000Z',
      writeOperationId: randomUUID(),
      valueDigest: createHash('sha256').update(key).digest('hex'),
    },
  });
  fixture.credentials.refs.set(GATEWAY_REF, key);
  await assert.rejects(
    () => f.service.resolveGatewayConnection(),
    (error) => error.code === 'IAM_GATEWAY_CREDENTIAL_REBIND_REQUIRED' && error.details?.reason === BINDING_REASONS.LEGACY_UNBOUND,
  );
  const view = await f.service.loadGatewayCredential({ force: true });
  assert.equal(view.state, 'rebind-required');
  // One re-entry binds it and the Key is usable again.
  const bound = await f.service.saveGatewayCredential({ key });
  assert.equal(bound.gatewayCredential.state, 'configured');
});

test('a changed trusted issuer stops the call without touching the stored Key (issue #226)', async (t) => {
  const saved = createAtomicGatewayFixture();
  const first = await serviceWith(t, { fixture: saved });
  await first.service.saveGatewayCredential({ key });
  const movedIssuer = 'https://iam-2.corp.example';
  // Seed a grant for the new issuer too, so the refusal comes from the credential
  // binding rather than from an earlier grant-context mismatch: otherwise this
  // test would pass even if the binding check stopped working (issue #226 review).
  await createGrantStore(saved.credentials).write({
    version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), issuer: movedIssuer, clientId: baseConfig.clientId, subject: 'synthetic-subject',
    accessToken: 'synthetic-access-2', refreshToken: 'synthetic-refresh-2', scope: 'openid',
    obtainedAt: new Date(now - 60000).toISOString(), accessExpiresAt: new Date(now + 3600000).toISOString(),
  });
  const moved = createIamService(
    { ...baseConfig, issuer: movedIssuer, managedModels: { baseURL: gatewayA } },
    { credentials: saved.credentials, now: () => now, ...saved.options, fetch: async () => { throw new Error('no network permitted'); } },
  );
  t.after(() => moved.dispose());
  // The grant is valid for the new issuer, so only the stale binding can refuse.
  await assert.rejects(
    () => moved.resolveGatewayConnection(),
    (error) => error.code === 'IAM_GATEWAY_CREDENTIAL_REBIND_REQUIRED' && error.details?.reason === BINDING_REASONS.ISSUER_CHANGED,
  );
  const view = await moved.loadGatewayCredential({ force: true });
  assert.equal(view.state, 'rebind-required');
  assert.equal(view.rebindReason, BINDING_REASONS.ISSUER_CHANGED);
  assert.equal(saved.credentials.refs.get(GATEWAY_REF), key);
});

test('without an enterprise preset the saved address is the target (issue #226)', async (t) => {
  const f = await serviceWith(t, { managedModels: null });
  await assert.rejects(() => f.service.saveGatewayCredential({ key }), (error) => error.code === 'IAM_GATEWAY_BINDING_INCOMPLETE');
  const view = await f.service.saveGatewayCredential({ key, baseURL: gatewayA });
  assert.equal(view.gatewayCredential.state, 'configured');
  assert.equal(view.gatewayCredential.addressAuthoritative, false);
  assert.equal((await f.service.resolveGatewayConnection()).baseURL, gatewayA);
});

test('an enterprise preset makes the very first configuration address read-only (issue #226 review)', async (t) => {
  const f = await serviceWith(t);
  const view = await f.service.loadGatewayCredential({ force: true });
  assert.equal(view.state, 'unconfigured');
  // Before any record exists the UI must already know who owns the target.
  assert.equal(view.addressAuthoritative, true);
  assert.equal(view.baseURL, gatewayA);
});

test('without a preset the first configuration still owns its address (issue #226 review)', async (t) => {
  const f = await serviceWith(t, { managedModels: null });
  const view = await f.service.loadGatewayCredential({ force: true });
  assert.equal(view.state, 'unconfigured');
  assert.equal(view.addressAuthoritative, false);
  assert.equal(view.baseURL, null);
});

test('a saved Key only inherits the address of the same account and issuer (issue #226 review)', async (t) => {
  // Another person's record must not lend its target to this save.
  const foreign = createAtomicGatewayFixture();
  foreign.credentials.records.set(GATEWAY_RECORD_KEY, {
    kind: 'grant',
    payload: {
      version: 3, ownerSubject: 'someone-else', issuer, baseURL: gatewayB,
      enteredAt: '2030-01-01T00:00:00.000Z', writeOperationId: randomUUID(),
      valueDigest: createHash('sha256').update(key).digest('hex'),
    },
  });
  foreign.credentials.refs.set(GATEWAY_REF, key);
  const foreignService = await serviceWith(t, { managedModels: null, fixture: foreign });
  await assert.rejects(
    () => foreignService.service.saveGatewayCredential({ key }),
    (error) => error.code === 'IAM_GATEWAY_BINDING_INCOMPLETE',
  );

  // A legacy (v2) record is not a usable anchor either.
  const legacy = createAtomicGatewayFixture();
  legacy.credentials.records.set(GATEWAY_RECORD_KEY, {
    kind: 'grant',
    payload: {
      version: 2, ownerSubject: 'synthetic-subject', baseURL: gatewayB,
      enteredAt: '2030-01-01T00:00:00.000Z', writeOperationId: randomUUID(),
      valueDigest: createHash('sha256').update(key).digest('hex'),
    },
  });
  legacy.credentials.refs.set(GATEWAY_REF, key);
  const legacyService = await serviceWith(t, { managedModels: null, fixture: legacy });
  await assert.rejects(
    () => legacyService.service.saveGatewayCredential({ key }),
    (error) => error.code === 'IAM_GATEWAY_BINDING_INCOMPLETE',
  );

  // The same account rotating its Key at the same target may reuse that target.
  const own = createAtomicGatewayFixture();
  own.credentials.records.set(GATEWAY_RECORD_KEY, {
    kind: 'grant',
    payload: {
      version: 3, ownerSubject: 'synthetic-subject', issuer, baseURL: gatewayB,
      enteredAt: '2030-01-01T00:00:00.000Z', writeOperationId: randomUUID(),
      valueDigest: createHash('sha256').update(key).digest('hex'),
    },
  });
  own.credentials.refs.set(GATEWAY_REF, key);
  const ownService = await serviceWith(t, { managedModels: null, fixture: own });
  const view = await ownService.service.saveGatewayCredential({ key: `${key}-rotated` });
  assert.equal(view.gatewayCredential.state, 'configured');
  assert.equal(view.gatewayCredential.baseURL, gatewayB);
});
