import assert from 'node:assert/strict';
import test from 'node:test';

import { createAuthStateController } from '../../src/auth-controller.mjs';

const IDENTITY = Object.freeze({
  ok: true,
  issuer: 'https://iam.corp.example',
  subject: '001234',
  employeeScope: 'emp_scope',
  accountId: 'acc_0123456789abcdef',
  accountHash: '0123456789abcdef',
  canonicalEmail: ['alice', 'corp.example'].join('@'),
});

test('auth-controller retries restoreSession after transient unavailable (credentials-missing)', async () => {
  let readAttempts = 0;
  let storeStatus = 'unavailable';
  const controller = createAuthStateController({
    getMailConfig: () => ({ webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' }),
    getTransport: () => ({
      capabilities: { available: true },
      async restoreSession() {
        readAttempts += 1;
        if (storeStatus === 'unavailable') {
          return { status: 'unavailable', reason: 'credentials-missing', session: null };
        }
        return {
          status: 'ok',
          session: { updatedAt: '2026-12-28T03:00:00.000Z' },
        };
      },
    }),
    db: {
      prepare: () => ({ run() {} }),
    },
    clock: () => Date.parse('2026-12-28T03:00:00.000Z'),
    onReset() {},
  });

  await controller.ensureRestored(IDENTITY);
  assert.equal(readAttempts, 1);
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'needs-login');

  storeStatus = 'ok';
  controller.retryRestore();
  await controller.ensureRestored(IDENTITY);
  assert.equal(readAttempts, 2);
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'connected');
});

test('auth-controller keeps thrown restoreSession errors fail-closed until retryRestore and ignores retryRestore outside initial state', async () => {
  let readAttempts = 0;
  let shouldThrow = true;
  const controller = createAuthStateController({
    getMailConfig: () => ({ webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' }),
    getTransport: () => ({
      capabilities: { available: true },
      async restoreSession() {
        readAttempts += 1;
        if (shouldThrow) throw new Error('keychain locked');
        return {
          status: 'ok',
          session: { updatedAt: '2026-12-28T03:00:00.000Z' },
        };
      },
    }),
    db: {
      prepare: () => ({ run() {} }),
    },
    clock: () => Date.parse('2026-12-28T03:00:00.000Z'),
    onReset() {},
  });

  await controller.ensureRestored(IDENTITY);
  assert.equal(readAttempts, 1);
  // Second call stays fail-closed (no unbounded retry loop on thrown error).
  await controller.ensureRestored(IDENTITY);
  assert.equal(readAttempts, 1);
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'needs-login');
  assert.equal(controller.getAuthSnapshot(IDENTITY).reason, 'initial');

  // Explicit retryRestore() clears the lock and restores once healthy.
  shouldThrow = false;
  controller.retryRestore();
  await controller.ensureRestored(IDENTITY);
  assert.equal(readAttempts, 2);
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'connected');

  // Outside needs-login/initial (e.g. session-expired), retryRestore() does not trigger restore.
  controller.markSessionExpired();
  controller.retryRestore();
  await controller.ensureRestored(IDENTITY);
  assert.equal(readAttempts, 2);
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'needs-login');
  assert.equal(controller.getAuthSnapshot(IDENTITY).reason, 'session-expired');
});

test('auth-controller maps non-network auth failures to transport-unavailable and emits redacted state events', async () => {
  const events = [];
  let nextResult = { ok: false, code: 'AUTH_UNAVAILABLE' };
  let shouldThrow = false;
  const controller = createAuthStateController({
    getMailConfig: () => ({ webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' }),
    getTransport: () => ({
      capabilities: { available: true },
      async startInteractiveAuth() {
        if (shouldThrow) throw new Error('unexpected boom');
        return nextResult;
      },
    }),
    db: {
      prepare: () => ({ run() {} }),
    },
    clock: () => Date.parse('2026-12-28T06:00:00.000Z'),
    onEvent: (ev) => events.push(ev),
    onReset() {},
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  for (const code of ['AUTH_UNAVAILABLE', 'AUTH_ORIGIN_MISMATCH', 'AUTH_INVALID_REQUEST', 'SOME_UNKNOWN_CODE']) {
    nextResult = { ok: false, code };
    await controller.startLogin(IDENTITY);
    await settle();
    const snap = controller.getAuthSnapshot(IDENTITY);
    assert.equal(snap.state, 'needs-login');
    assert.equal(snap.reason, 'transport-unavailable', `${code} must not masquerade as network`);
  }

  shouldThrow = true;
  await controller.startLogin(IDENTITY);
  await settle();
  assert.equal(controller.getAuthSnapshot(IDENTITY).reason, 'transport-unavailable');

  shouldThrow = false;
  nextResult = { ok: false, code: 'AUTH_NETWORK_UNREACHABLE' };
  await controller.startLogin(IDENTITY);
  await settle();
  assert.equal(controller.getAuthSnapshot(IDENTITY).reason, 'network');

  const dumped = JSON.stringify(events);
  assert.ok(!dumped.includes(IDENTITY.canonicalEmail));
  assert.ok(events.some((e) => e.type === 'coremail.auth.state' && e.code === 'AUTH_UNAVAILABLE' && e.reason === 'transport-unavailable'));
});

test('auth-controller pauses keepalive on authorizing, resumes on cancelled revalidate, ignores stale expiry during authorizing, and handles markAccountMismatch', async () => {
  const lifecycle = [];
  const events = [];
  let releaseAuth = null;
  const controller = createAuthStateController({
    getMailConfig: () => ({ webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' }),
    getTransport: () => ({
      capabilities: { available: true },
      startInteractiveAuth: () => new Promise((resolve) => { releaseAuth = resolve; }),
      abortAuth: async () => ({ ok: true }),
    }),
    db: {
      exec() {},
      prepare: () => ({ get: () => undefined, run: () => ({ changes: 0 }) }),
    },
    clock: () => Date.parse('2026-12-28T06:00:00.000Z'),
    onConnected: () => lifecycle.push('connected'),
    onAuthorizing: () => lifecycle.push('authorizing'),
    onSessionExpired: () => lifecycle.push('expired'),
    onEvent: (ev) => events.push(ev),
    onReset: () => lifecycle.push('reset'),
  });

  // Start initial login -> onAuthorizing called.
  await controller.startLogin(IDENTITY);
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'authorizing');
  assert.deepEqual(lifecycle, ['authorizing']);

  // Stale markSessionExpired while authorizing must be ignored.
  controller.markSessionExpired();
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'authorizing');
  assert.deepEqual(lifecycle, ['authorizing']);

  // Complete login -> connected.
  releaseAuth({ ok: true, verifiedAt: '2026-12-28T06:00:01.000Z' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'connected');
  assert.deepEqual(lifecycle, ['authorizing', 'connected']);

  // Start revalidate -> onAuthorizing pauses keepalive; cancelLogin restores connected and calls onConnected.
  await controller.startLogin(IDENTITY, { revalidate: true });
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'authorizing');
  await controller.cancelLogin(IDENTITY);
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'connected');
  assert.deepEqual(lifecycle, ['authorizing', 'connected', 'authorizing', 'connected']);

  // markAccountMismatch transitions to unavailable(account-mismatch) and calls onSessionExpired.
  controller.markAccountMismatch();
  const mismatchSnap = controller.getAuthSnapshot(IDENTITY);
  assert.equal(mismatchSnap.state, 'unavailable');
  assert.equal(mismatchSnap.reason, 'account-mismatch');
  assert.equal(lifecycle.at(-1), 'expired');
  assert.ok(events.some((e) => e.code === 'AUTH_ACCOUNT_MISMATCH' && e.reason === 'account-mismatch'));
  assert.ok(events.some((e) => e.code === 'AUTH_CANCELLED' && e.state === 'connected'));
});

test('auth-controller clears revalidatingFromConnected on markSessionExpired during authorizing so cancel does not restore dead connected state', async () => {
  const events = [];
  let releaseAuth = null;
  const controller = createAuthStateController({
    getMailConfig: () => ({ webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' }),
    getTransport: () => ({
      capabilities: { available: true },
      startInteractiveAuth: () => new Promise((resolve) => { releaseAuth = resolve; }),
      abortAuth: async () => ({ ok: true }),
    }),
    db: {
      exec() {},
      prepare: () => ({ get: () => undefined, run: () => ({ changes: 0 }) }),
    },
    clock: () => Date.parse('2026-12-28T06:00:00.000Z'),
    onEvent: (ev) => events.push(ev),
    onReset() {},
  });

  // Establish connected state, then start revalidate.
  controller.markConnected('2026-12-28T06:00:00.000Z');
  await controller.startLogin(IDENTITY, { revalidate: true });
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'authorizing');

  // An in-flight API call reports SESSION_EXPIRED while revalidating -> stays authorizing, but cancels to needs-login(cancelled).
  controller.markSessionExpired();
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'authorizing');

  await controller.cancelLogin(IDENTITY);
  const afterCancel = controller.getAuthSnapshot(IDENTITY);
  assert.equal(afterCancel.state, 'needs-login');
  assert.equal(afterCancel.reason, 'cancelled');
  assert.ok(events.some((e) => e.code === 'AUTH_CANCELLED' && e.state === 'needs-login' && e.reason === 'cancelled'));
  releaseAuth?.({ ok: false, code: 'AUTH_CANCELLED' });
});

test('F3: auth-controller.disconnect requires valid IAM, clears session, purges account rows + attachments, and POST /auth/disconnect enforces confirm:true', async () => {
  const { closeMailDatabase, ensureAccountBinding, openMailDatabase, registerAccountAttachmentCleanup } = await import('../../src/store/sqlite.mjs');
  const { createMailApiHandler } = await import('../../src/routes.mjs');
  const { resolveIamIdentity } = await import('../../src/identity.mjs');

  const mailConfig = { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' };
  const fakeIam = {
    getSession: () => ({
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: IDENTITY.issuer, subject: IDENTITY.subject },
    }),
    getIdentityProfile: () => ({ email: IDENTITY.canonicalEmail }),
    resolveIdentityProfile: async () => ({ email: IDENTITY.canonicalEmail }),
  };
  const liveIdentity = await resolveIamIdentity({
    getIam: () => fakeIam,
    getMailConfig: () => mailConfig,
    clock: () => Date.parse('2026-12-30T00:00:00.000Z'),
  });

  const db = openMailDatabase(':memory:');
  try {
    const purgedAccounts = [];
    registerAccountAttachmentCleanup(db, (acctId) => purgedAccounts.push(acctId));
    ensureAccountBinding(db, {
      accountId: liveIdentity.accountId,
      employeeScope: liveIdentity.employeeScope,
      mailboxEmail: liveIdentity.canonicalEmail,
    });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 1, '2026-12-30T00:00:00.000Z')`,
    ).run(liveIdentity.accountId);

    let clearedSessions = 0;
    let resetCalls = 0;
    const events = [];
    const controller = createAuthStateController({
      getMailConfig: () => mailConfig,
      getTransport: () => ({
        capabilities: { available: true },
        clearSession: async () => { clearedSessions += 1; },
        clearMemorySession: () => {},
      }),
      db,
      clock: () => Date.parse('2026-12-30T00:00:00.000Z'),
      onEvent: (ev) => events.push(ev),
      onReset: () => { resetCalls += 1; },
    });

    // IAM missing fails closed without purging.
    const denied = await controller.disconnect({ ok: false, reason: 'signed-out' });
    assert.equal(denied.ok, false);
    assert.equal(purgedAccounts.length, 0);

    controller.markConnected('2026-12-30T00:00:00.000Z');
    const handler = createMailApiHandler({
      db,
      authController: controller,
      getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
      getIam: () => fakeIam,
      getMailConfig: () => mailConfig,
      getTransport: () => ({ capabilities: { available: true } }),
      getPolicy: () => null,
      attachmentStore: { purgeAccountFiles: (acctId) => purgedAccounts.push(acctId) },
      clock: () => Date.parse('2026-12-30T00:00:00.000Z'),
    });

    const invoke = async (bodyObj) => {
      const buf = Buffer.from(JSON.stringify(bodyObj), 'utf8');
      let statusCode = 200;
      let text = '';
      const req = {
        method: 'POST',
        url: '/mail/v1/auth/disconnect',
        headers: {
          host: '127.0.0.1:30810',
          origin: 'http://127.0.0.1:30810',
          'x-heluo-mail': '1',
          'content-type': 'application/json',
        },
        socket: { remoteAddress: '127.0.0.1' },
        async *[Symbol.asyncIterator]() { yield buf; },
      };
      const res = {
        writeHead(s) { statusCode = s; },
        setHeader() {},
        end(chunk) { text += String(chunk ?? ''); },
      };
      await handler(req, res);
      return { statusCode, json: JSON.parse(text) };
    };

    const rejected = await invoke({});
    assert.equal(rejected.statusCode, 400);
    assert.equal(purgedAccounts.length, 0);

    const okRes = await invoke({ confirm: true });
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.json.disconnected, true);
    assert.equal(clearedSessions, 1);
    assert.equal(resetCalls, 1);
    assert.ok(purgedAccounts.includes(liveIdentity.accountId));
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM mail_folder WHERE account_id = ?').get(liveIdentity.accountId).c, 0);
    assert.equal(controller.getAuthSnapshot(liveIdentity).state, 'needs-login');
    assert.ok(events.some((e) => e.code === 'AUTH_DISCONNECTED'));
  } finally {
    closeMailDatabase(db);
  }
});

test('auth-controller disconnect syncs principal, fences in-flight restore, blocks startLogin until teardown completes', async () => {
  const events = [];
  let resolveRestore = null;
  let resolveDisconnect = null;
  const disconnectCalls = [];
  let startAuthCalls = 0;

  const controller = createAuthStateController({
    getMailConfig: () => ({ webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' }),
    getTransport: () => ({
      capabilities: { available: true },
      restoreSession: () => new Promise((resolve) => { resolveRestore = resolve; }),
      startInteractiveAuth: async () => {
        startAuthCalls += 1;
        return { ok: true, email: IDENTITY.canonicalEmail, verifiedAt: '2026-12-28T06:10:00.000Z' };
      },
      disconnect: (opts) => new Promise((resolve) => {
        disconnectCalls.push(opts);
        resolveDisconnect = resolve;
      }),
    }),
    db: {
      exec() {},
      prepare: () => ({ get: () => undefined, run: () => ({ changes: 0 }) }),
    },
    clock: () => Date.parse('2026-12-28T06:00:00.000Z'),
    onEvent: (ev) => events.push(ev),
    onReset() {},
  });

  // Start restoreSession, then immediately disconnect before restore resolves.
  const restorePromise = controller.ensureRestored(IDENTITY);
  const disconnectPromise = controller.disconnect(IDENTITY);

  // Starting login while disconnect is still tearing down must wait / not prematurely overwrite disconnecting state.
  let loginResolved = false;
  const loginPromise = controller.startLogin(IDENTITY).then((snap) => {
    loginResolved = true;
    return snap;
  });
  await Promise.resolve();
  assert.equal(loginResolved, false);
  assert.equal(startAuthCalls, 0);

  // Resolving stale restore after disconnect must NOT flip state back to connected.
  resolveRestore?.({ status: 'ok', session: { updatedAt: '2026-12-28T05:59:00.000Z' } });
  await restorePromise;
  assert.equal(controller.getAuthSnapshot(IDENTITY).state, 'needs-login');

  resolveDisconnect?.({ ok: true });
  await disconnectPromise;
  await loginPromise;
  assert.equal(disconnectCalls.length, 1);
  assert.equal(disconnectCalls[0].accountHash, IDENTITY.accountHash);
  assert.ok(events.some((e) => e.code === 'AUTH_DISCONNECTED'));
  assert.equal(startAuthCalls, 1);
});
