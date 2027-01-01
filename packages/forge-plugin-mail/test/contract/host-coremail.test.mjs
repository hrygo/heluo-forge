import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { probeWebmailReachability } from '../../src/reachability.mjs';
import {
  COREMAIL_CHANNEL,
  createCoremailIpcClient,
  createCoremailIpcFetch,
  createHostCoremailTransport,
  extractWhitelistedHeaders,
  normalizeCoremailAttachments,
  parseCoremailAddress,
  parseCoremailAddressList,
  parseCoremailDate,
} from '../../src/transport/host-coremail.mjs';
import { createKeepaliveRunner } from '../../src/transport/keepalive.mjs';
import { createMailSessionStore, sessionCredentialRef } from '../../src/transport/session-store.mjs';

const HASH = '0123456789abcdef';
const BASE = 'https://mail.corp.example';
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

async function downloadToBuffer(transport, { accountId, serverMid, attachmentId }) {
  const dir = mkdtempSync(join(tmpdir(), 'fmail-hc-dl-'));
  const relTempPath = '.tmp/test.part';
  try {
    const res = await transport.downloadAttachmentToFile({
      accountId,
      serverMid,
      attachmentId,
      destAccountDir: dir,
      relTempPath,
      maxBytes: 25 * 1024 * 1024,
    });
    const buffer = readFileSync(join(dir, relTempPath));
    return { buffer, contentType: res.contentType, byteSize: buffer.byteLength };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeMemoryCredentials() {
  const store = new Map();
  return {
    store,
    async resolve(key) {
      return store.has(key) ? { value: store.get(key), source: 'memory' } : undefined;
    },
    async set(key, value) {
      if (typeof value !== 'string' || value.length === 0) throw new Error('non-empty string required');
      store.set(key, value);
    },
    async unset(key) {
      store.delete(key);
    },
  };
}

test('M2-A1: session-store persists single versioned JSON string under mail_session_<hash> and fails closed on corruption', async () => {
  const creds = makeMemoryCredentials();
  const store = createMailSessionStore({ getCredentials: () => creds });
  const ref = sessionCredentialRef(HASH);
  assert.equal(ref, `mail_session_${HASH}`);

  const written = await store.write(HASH, {
    sid: 'sid_abc',
    cookieString: 'Coremail.sid=sid_abc',
    auth: 'sid_abc',
    canonicalEmail: addr('Alice', 'Corp.Example'),
    updatedAt: '2026-12-26T08:00:00.000Z',
  });
  assert.equal(written.ok, true);
  assert.equal(typeof creds.store.get(ref), 'string');
  assert.equal(JSON.parse(creds.store.get(ref)).version, 1);

  const loaded = await store.read(HASH);
  assert.equal(loaded.status, 'ok');
  assert.equal(loaded.session.canonicalEmail, addr('alice'));

  // Unknown version -> fail-closed without auto-clearing.
  creds.store.set(ref, JSON.stringify({ version: 99, sid: 'x', cookieString: 'y', canonicalEmail: addr('a'), updatedAt: '2026-12-26T08:00:00.000Z' }));
  const badVer = await store.read(HASH);
  assert.equal(badVer.status, 'unavailable');
  assert.ok(creds.store.has(ref));

  // Malformed JSON -> fail-closed without auto-clearing.
  creds.store.set(ref, '{not-json');
  const corrupt = await store.read(HASH);
  assert.equal(corrupt.status, 'unavailable');
  assert.ok(creds.store.has(ref));

  // Non-string resolved.value -> fail-closed as corrupted.
  const nonStringStore = createMailSessionStore({
    getCredentials: () => ({
      async resolve() { return { value: 12345, source: 'memory' }; },
      async set() {},
      async unset() {},
    }),
  });
  assert.deepEqual(await nonStringStore.read(HASH), { status: 'unavailable', reason: 'corrupted', session: null });

  // remove() calls unset().
  assert.equal(await store.remove(HASH), true);
  assert.equal(creds.store.has(ref), false);

  // Legacy { get, set, delete } without resolve() is rejected (single authoritative contract).
  const legacyCreds = {
    async get() { return null; },
    async set() {},
    async delete() {},
  };
  const legacyStore = createMailSessionStore({ getCredentials: () => legacyCreds });
  assert.deepEqual(await legacyStore.write(HASH, {
    sid: 'sid_legacy',
    cookieString: 'Coremail.sid=sid_legacy',
    auth: null,
    canonicalEmail: addr('alice'),
    updatedAt: '2026-12-26T08:00:00.000Z',
  }), { ok: false, reason: 'credentials-missing' });
  assert.deepEqual(await legacyStore.read(HASH), { status: 'unavailable', reason: 'credentials-missing', session: null });
  assert.equal(await legacyStore.remove(HASH), false);
});

test('M2-A2: keepalive 3-state triage never refreshes on network/inconclusive and expires on AUTH_INTERACTIVE_REQUIRED', async () => {
  let refreshes = 0;
  let expired = 0;
  let nextPing = { status: 'request-error' };
  let renewResult = { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' };

  const runner = createKeepaliveRunner({
    intervalSec: 900,
    ping: async () => nextPing,
    onApiRejected: async () => {
      refreshes += 1;
      return renewResult;
    },
    onSessionExpired: () => {
      expired += 1;
    },
    setTimer: () => ({ unref() {} }),
    clearTimer: () => {},
  });

  // Network error & health-inconclusive NEVER trigger silent refresh or session expiry.
  assert.equal((await runner.runOnce()).status, 'inconclusive');
  nextPing = { status: 'health-inconclusive' };
  assert.equal((await runner.runOnce()).status, 'inconclusive');
  assert.equal(refreshes, 0);
  assert.equal(expired, 0);

  // api-rejected triggers silent refresh -> succeeds -> keeps running.
  nextPing = { status: 'api-rejected' };
  renewResult = { ok: true };
  assert.equal((await runner.runOnce()).status, 'renewed');
  assert.equal(refreshes, 1);
  assert.equal(expired, 0);

  // api-rejected -> AUTH_INTERACTIVE_REQUIRED stops runner and notifies expiry.
  renewResult = { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' };
  assert.equal((await runner.runOnce()).status, 'session-expired');
  assert.equal(expired, 1);
  assert.equal(runner.isStopped(), true);
});

test('host-coremail verifies mailbox owner (clear-partition on mismatch), blocks 3xx, and never auto-retries delivery', async () => {
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const cleared = [];
  const fetchCalls = [];
  let ownerEmail = addr('wrong');
  let deliverBehavior = 'timeout';
  let listCount = 0;

  const ipcClient = {
    async authenticate() {
      return {
        ok: true,
        sid: 'sid_1',
        cookieString: 'Coremail.sid=sid_1',
        auth: 'sid_1',
        finalUrl: `${BASE}/XT5/index.jsp?sid=sid_1`,
      };
    },
    async abort() { return { ok: true }; },
    async clearPartition(hash) { cleared.push(hash); },
  };

  const fetchImpl = async (url, init) => {
    fetchCalls.push({ url, redirect: init?.redirect, headers: init?.headers });
    assert.equal(new URL(url).origin, BASE);
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.headers?.referer, `${BASE}/coremail/XT5/index.jsp?sid=sid_1`);

    if (url.includes('user%3AgetAttrs')) {
      return new Response(JSON.stringify({ code: 'S_OK', var: { email: ownerEmail } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('mbox%3AgetAllFolders')) {
      listCount += 1;
      if (listCount === 1) {
        return new Response('', { status: 302, headers: { location: 'https://evil.example/login' } });
      }
      return new Response(JSON.stringify({ code: 'S_OK', var: [{ id: 1, name: '收件箱', specialType: 1 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('mbox%3Acompose')) {
      if (deliverBehavior === 'timeout') throw new Error('timeout');
      return new Response(JSON.stringify({ code: 'S_OK', var: 'cmp_mock_1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/coremail/common/mbox/compose.jsp')) {
      if (deliverBehavior === 'timeout') throw new Error('timeout');
      return new Response(JSON.stringify({ code: 'S_OK', savedSent: { mid: 'srv_m1' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ code: 'S_OK', var: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    fetchImpl,
  });

  // Account mismatch refuses persistence and clears partition!
  const mismatch = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') });
  assert.deepEqual(mismatch, { ok: false, code: 'AUTH_ACCOUNT_MISMATCH' });
  assert.deepEqual(cleared, [HASH]);
  assert.equal((await sessionStore.read(HASH)).status, 'absent');

  // Matching owner persists encrypted session.
  ownerEmail = addr('alice');
  const okAuth = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') });
  assert.equal(okAuth.ok, true);
  assert.equal((await sessionStore.read(HASH)).status, 'ok');

  // Cross-origin 3xx on idempotent read triggers single silent renewal and replays once.
  const folders = await transport.syncFolders({ accountId: `acc_${HASH}` });
  assert.equal(folders.folders.length, 1);

  // Delivery timeout returns unknown and executes strictly ONCE (no auto-retry).
  const beforeDeliver = fetchCalls.filter((c) => c.url.includes('mbox%3Acompose') || c.url.includes('compose.jsp')).length;
  const deliv = await transport.deliver({
    draftSnapshot: { to: [addr('bob')], cc: [], bcc: [], subject: 'Hi', text: 'Body' },
    attemptCorrelationId: 'att_1',
  });
  assert.deepEqual(deliv, { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' });
  assert.equal(fetchCalls.filter((c) => c.url.includes('mbox%3Acompose') || c.url.includes('compose.jsp')).length - beforeDeliver, 1);
});

test('EGM regression: reset() invalidates stale in-flight auth via sessionEpoch and normalizes mixed-case canonicalEmail', async () => {
  let resolveAuth;
  const creds = new Map();
  const aliceLower = ['alice', 'corp.test'].join('@');
  const aliceMixed = ['Alice', 'Corp.Test'].join('@');
  const sessionStore = createMailSessionStore({
    getCredentials: () => ({
      resolve: async (k) => (creds.has(k) ? { value: creds.get(k), source: 'memory' } : undefined),
      set: async (k, v) => { creds.set(k, v); },
      unset: async (k) => { creds.delete(k); },
    }),
  });
  const transport = createHostCoremailTransport({
    config: { webmailUrl: 'https://mail.corp.test', emailDomain: 'corp.test' },
    sessionStore,
    ipcClient: {
      authenticate: () => new Promise((r) => { resolveAuth = r; }),
      abort: async () => ({ ok: true }),
      clearPartition: async () => ({ ok: true }),
    },
    fetchImpl: async () => new Response(JSON.stringify({ code: 'S_OK', var: { email: aliceLower } }), { status: 200 }),
  });
  const inflight = transport.startInteractiveAuth({ accountHash: '0123456789abcdef', canonicalEmail: aliceMixed });
  transport.reset();
  resolveAuth({ ok: true, sid: 'sid-old', cookieString: 'Coremail.sid=sid-old', auth: null, finalUrl: 'https://mail.corp.test/?sid=sid-old' });
  const res = await inflight;
  assert.equal(res.ok, false);
  assert.equal(res.code, 'AUTH_CANCELLED');
  assert.equal(creds.size, 0);
});

test('EGM R2 regression: accountId isolation, restoreSession generation race, and keepalive stop-during-reject', async () => {
  const emailA = ['alice', 'corp.test'].join('@');
  const hashA = 'aaaa1111bbbb2222';
  const hashB = 'cccc3333dddd4444';
  const webmailUrl = ['https:', '', 'mail.corp.test'].join('/');

  let resolveSlowRead;
  const slowStore = {
    read: () => new Promise((r) => { resolveSlowRead = r; }),
    write: async () => ({ ok: true }),
    delete: async () => ({ ok: true }),
  };

  const transport = createHostCoremailTransport({
    config: { webmailUrl, emailDomain: 'corp.test' },
    sessionStore: slowStore,
    ipcClient: {
      authenticate: async ({ accountHash }) => ({
        ok: true,
        sid: `sid_fresh_${accountHash}`,
        cookieString: 'Coremail.sid=fresh',
        finalUrl: `${webmailUrl}/XT5/index.jsp?sid=sid_fresh_${accountHash}`,
      }),
      abort: async () => ({ ok: true }),
      clearPartition: async () => ({ ok: true }),
    },
    fetchImpl: async (url) => {
      if (String(url).includes('func=user%3AgetAttrs')) {
        return new Response(JSON.stringify({ code: 'S_OK', var: { email: emailA } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 'S_OK', var: [{ id: 1, name: 'Inbox', specialType: 1 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  // Start slow restoreSession, then complete fresher interactive login before restore finishes.
  const slowRestore = transport.restoreSession(hashA);
  const authRes = await transport.startInteractiveAuth({ accountHash: hashA, canonicalEmail: emailA });
  assert.equal(authRes.ok, true);
  resolveSlowRead({
    status: 'ok',
    session: { sid: 'sid_stale_old', cookieString: 'Coremail.sid=old', canonicalEmail: emailA, updatedAt: '2025-01-01T00:00:00.000Z' },
  });
  await slowRestore;

  // Cross-account syncFolders / deliver / ping must fail closed with SESSION_EXPIRED.
  await assert.rejects(() => transport.syncFolders({ accountId: `acc_${hashB}` }), (err) => err?.code === 'SESSION_EXPIRED');
  const deliverWrong = await transport.deliver({
    accountId: `acc_${hashB}`,
    draftSnapshot: { to: [emailA], cc: [], bcc: [], subject: 's', text: 't' },
    attemptCorrelationId: 'corr-r2',
  });
  assert.equal(deliverWrong.outcome, 'rejected_known');
  assert.equal(deliverWrong.errorCode, 'SESSION_EXPIRED');
  const pingWrong = await transport.ping({ accountId: `acc_${hashB}` });
  assert.equal(pingWrong.status, 'api-rejected');

  // Matching account succeeds.
  const okFolders = await transport.syncFolders({ accountId: `acc_${hashA}` });
  assert.equal(okFolders.folders.length, 1);

  // Keepalive stop() during rejected ping must not emit onInconclusive or reschedule.
  let rejectPing;
  let inconclusiveCalls = 0;
  let scheduledCount = 0;
  const runner = createKeepaliveRunner({
    intervalSec: 300,
    ping: () => new Promise((_res, rej) => { rejectPing = rej; }),
    onInconclusive: () => { inconclusiveCalls += 1; },
    setTimer: () => { scheduledCount += 1; return 1; },
    clearTimer: () => {},
  });
  const pendingRun = runner.runOnce();
  runner.stop();
  rejectPing(new Error('network down'));
  const runOutcome = await pendingRun;
  assert.equal(runOutcome.status, 'stopped');
  assert.equal(inconclusiveCalls, 0);
  assert.equal(scheduledCount, 0);
});

test('Scheme 1 IPC fetch adapter routes probe, JSON API, AbortSignal, and fail-closed delivery over heluo-coremail-auth', async () => {
  const proc = new EventEmitter();
  proc.connected = true;
  const sent = [];
  let deliverDisconnect = false;

  proc.send = (msg) => {
    sent.push(msg);
    if (msg.channel !== COREMAIL_CHANNEL) return;
    if (msg.type === 'http-request') {
      if (msg.kind === 'probe') {
        queueMicrotask(() => proc.emit('message', {
          channel: COREMAIL_CHANNEL,
          type: 'http-request-result',
          id: msg.id,
          ok: true,
          status: 302,
          headers: { location: `${BASE}/coremail/index.jsp` },
          bodyText: '',
        }));
        return;
      }
      if (msg.url.includes('func=slow_abort')) {
        return;
      }
      if (msg.url.includes('func=mbox%3Acompose') && deliverDisconnect) {
        queueMicrotask(() => {
          proc.connected = false;
          proc.emit('disconnect');
        });
        return;
      }
      const bodyText = msg.url.includes('func=user%3AgetAttrs')
        ? JSON.stringify({ code: 'S_OK', var: { email: addr('alice') } })
        : JSON.stringify({ code: 'S_OK', var: [{ id: 1, name: 'Inbox', specialType: 1 }] });
      queueMicrotask(() => proc.emit('message', {
        channel: COREMAIL_CHANNEL,
        type: 'http-request-result',
        id: msg.id,
        ok: true,
        status: 200,
        headers: { 'content-type': 'application/json' },
        bodyText,
      }));
    } else if (msg.type === 'authenticate') {
      queueMicrotask(() => proc.emit('message', {
        channel: COREMAIL_CHANNEL,
        type: 'authenticate-result',
        id: msg.id,
        ok: true,
        sid: 'sid_ipc_1',
        cookieString: 'Coremail.sid=sid_ipc_1',
        auth: 'sid_ipc_1',
        finalUrl: `${BASE}/XT5/index.jsp?sid=sid_ipc_1`,
      }));
    }
  };

  const ipcClient = createCoremailIpcClient(proc);
  const ipcFetch = createCoremailIpcFetch(ipcClient);

  const probeRes = await probeWebmailReachability(BASE, { fetchImpl: ipcFetch });
  assert.deepEqual(probeRes, { reachable: true, reason: 'ok', status: 302 });

  const abortController = new AbortController();
  const slowPromise = ipcFetch(`${BASE}/coremail/s/json?func=slow_abort`, { method: 'POST', body: '{}', signal: abortController.signal });
  await new Promise((r) => setTimeout(r, 5));
  abortController.abort();
  await assert.rejects(() => slowPromise, (err) => err?.name === 'AbortError' && err?.code === 'HTTP_ABORTED');
  assert.ok(sent.some((m) => m.type === 'http-abort'));

  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    fetchImpl: ipcFetch,
  });
  const auth = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') });
  assert.equal(auth.ok, true);
  const folders = await transport.syncFolders({ accountId: `acc_${HASH}` });
  assert.equal(folders.folders.length, 1);
  const ping = await transport.ping({ accountId: `acc_${HASH}` });
  assert.equal(ping.status, 'alive');

  deliverDisconnect = true;
  const composeBefore = sent.filter((m) => m.type === 'http-request' && m.url.includes('mbox%3Acompose')).length;
  const deliv = await transport.deliver({
    accountId: `acc_${HASH}`,
    draftSnapshot: { to: [addr('bob')], cc: [], bcc: [], subject: 'Hi', text: 'Body' },
    attemptCorrelationId: 'att_ipc_1',
  });
  assert.deepEqual(deliv, { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' });
  const composeAfter = sent.filter((m) => m.type === 'http-request' && m.url.includes('mbox%3Acompose')).length;
  assert.equal(composeAfter - composeBefore, 1);

  ipcClient.dispose();
});

test('host-coremail supports var.mainEmail/primaryEmail owner fields and emits redacted diagnostics', async () => {
  const events = [];
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const ipcClient = {
    async authenticate() {
      return {
        ok: true,
        sid: 'sid_secret_xyz',
        cookieString: 'Coremail.sid=sid_secret_xyz',
        auth: 'sid_secret_xyz',
        finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_secret_xyz`,
      };
    },
    async abort() { return { ok: true }; },
    async clearPartition() {},
  };
  let ownerPayload = { code: 'S_OK', var: { mainEmail: addr('alice') } };
  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    onEvent: (ev) => events.push(ev),
    fetchImpl: async () => new Response(JSON.stringify(ownerPayload), { status: 200, headers: { 'content-type': 'application/json' } }),
  });

  const ok = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') });
  assert.equal(ok.ok, true);
  assert.ok(events.some((e) => e.type === 'coremail.verify-owner' && e.field === 'var.mainEmail' && e.mismatch === false));
  assert.ok(events.some((e) => e.type === 'coremail.session-save' && e.ok === true));

  ownerPayload = { code: 'S_OK', var: {} };
  const missing = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') });
  assert.deepEqual(missing, { ok: false, code: 'AUTH_ACCOUNT_MISMATCH' });
  const dumped = JSON.stringify(events);
  assert.ok(!dumped.includes('sid_secret_xyz'));
  assert.ok(!dumped.includes(addr('alice')));
});

test('host-coremail verifyMailboxOwner sends optionalAttrIds, falls back on FA_INVALID_PARAMETERS, supports primary_email/user_at_domain, and separates network vs unavailable errors', async () => {
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const ipcClient = {
    async authenticate() {
      return {
        ok: true,
        sid: 'sid_verify_1',
        cookieString: 'Coremail.sid=sid_verify_1',
        auth: 'sid_verify_1',
        finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_verify_1`,
      };
    },
    async abort() { return { ok: true }; },
    async clearPartition() {},
  };

  // 1. Primary payload includes optionalAttrIds; FA_INVALID_PARAMETERS triggers fallback to { attrIds: ['email'] }.
  const seenBodies = [];
  let mode = 'fallback-email';
  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    fetchImpl: async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}'));
      seenBodies.push(parsed);
      if (mode === 'fallback-email') {
        if (parsed.optionalAttrIds) {
          return new Response(JSON.stringify({ code: 'FA_INVALID_PARAMETERS' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('alice') } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (mode === 'primary-email-field') {
        return new Response(JSON.stringify({ code: 'S_OK', var: { primary_email: addr('alice') } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (mode === 'user-at-domain-field') {
        return new Response(JSON.stringify({ code: 'S_OK', var: { user_at_domain: addr('alice') } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (mode === 'api-rejected') {
        return new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (mode === 'inconclusive') {
        return new Response(JSON.stringify({ code: 'FA_UNKNOWN' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error('ECONNRESET');
    },
  });

  const okFallback = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') });
  assert.equal(okFallback.ok, true);
  assert.deepEqual(seenBodies[0], {
    attrIds: ['email'],
    optionalAttrIds: ['primary_email', 'dn_email', 'user_at_domain', 'mainEmail', 'primaryEmail'],
  });
  assert.deepEqual(seenBodies[1], { attrIds: ['email'] });

  // End-to-end restoreSession parity with { resolve, set, unset } provider shape.
  transport.reset();
  const restored = await transport.restoreSession(HASH);
  assert.equal(restored.status, 'ok');
  assert.equal(restored.session.sid, 'sid_verify_1');

  // 2. Recognizes var.primary_email and var.user_at_domain.
  mode = 'primary-email-field';
  assert.equal((await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') })).ok, true);
  mode = 'user-at-domain-field';
  assert.equal((await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') })).ok, true);

  // 3. api-rejected and health-inconclusive map to AUTH_UNAVAILABLE (not AUTH_NETWORK_UNREACHABLE).
  mode = 'api-rejected';
  assert.deepEqual(
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') }),
    { ok: false, code: 'AUTH_UNAVAILABLE' },
  );
  seenBodies.length = 0;
  mode = 'inconclusive';
  assert.deepEqual(
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') }),
    { ok: false, code: 'AUTH_UNAVAILABLE' },
  );
  assert.equal(seenBodies.length, 3);

  // 4. Network error still maps to AUTH_NETWORK_UNREACHABLE without retrying.
  seenBodies.length = 0;
  mode = 'network-error';
  assert.deepEqual(
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') }),
    { ok: false, code: 'AUTH_NETWORK_UNREACHABLE' },
  );
  assert.equal(seenBodies.length, 1);
});

test('regression: verifyMailboxOwner matches dn_email/user_at_domain across multi-address Coremail accounts and rejects mismatch or alt_email', async () => {
  const events = [];
  const cleared = [];
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const ipcClient = {
    async authenticate() {
      return {
        ok: true,
        sid: 'sid_multi_secret',
        cookieString: 'Coremail.sid=sid_multi_secret',
        auth: 'sid_multi_secret',
        finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_multi_secret`,
      };
    },
    async abort() { return { ok: true }; },
    async clearPartition(hash) { cleared.push(hash); },
  };
  let responseVar = {};
  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    onEvent: (ev) => events.push(ev),
    fetchImpl: async () => new Response(JSON.stringify({ code: 'S_OK', var: responseVar }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  });

  // 1. Work-number dn_email matches alongside pinyin email/primary_email.
  events.length = 0;
  responseVar = { email: addr('alice'), primary_email: addr('alice'), dn_email: addr('100001') };
  const okDn = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('100001') });
  assert.equal(okDn.ok, true);
  assert.equal(typeof okDn.verifiedAt, 'string');
  const storedDn = await sessionStore.read(HASH);
  assert.equal(storedDn.status, 'ok');
  assert.equal(storedDn.session.canonicalEmail, addr('100001'));
  assert.ok(events.some((e) => e.type === 'coremail.verify-owner' && e.status === 'alive' && e.hasEmail === true && e.field === 'var.dn_email' && e.mismatch === false));

  // 2. Primary email matches on the same multi-address response.
  events.length = 0;
  const okPrimary = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') });
  assert.equal(okPrimary.ok, true);
  assert.ok(events.some((e) => e.type === 'coremail.verify-owner' && e.status === 'alive' && e.hasEmail === true && e.field === 'var.email' && e.mismatch === false));

  // 3. Non-first field match (var.user_at_domain) proves no early break on first non-empty candidate.
  events.length = 0;
  responseVar = { email: addr('alice'), user_at_domain: addr('100001') };
  const okUserAtDomain = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('100001') });
  assert.equal(okUserAtDomain.ok, true);
  assert.ok(events.some((e) => e.type === 'coremail.verify-owner' && e.status === 'alive' && e.hasEmail === true && e.field === 'var.user_at_domain' && e.mismatch === false));

  // 4. True mismatch fails closed, clears partition, persists nothing, and leaks no PII/SID.
  events.length = 0;
  cleared.length = 0;
  creds.store.clear();
  responseVar = { email: addr('bob'), primary_email: addr('bob'), dn_email: addr('100002') };
  const mismatch = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('100001') });
  assert.deepEqual(mismatch, { ok: false, code: 'AUTH_ACCOUNT_MISMATCH' });
  assert.deepEqual(cleared, [HASH]);
  assert.equal((await sessionStore.read(HASH)).status, 'absent');
  assert.ok(events.some((e) => (
    e.type === 'coremail.verify-owner'
    && e.hasEmail === true
    && e.mismatch === true
    && e.fields === 'var.email,var.primary_email,var.dn_email'
  )));
  const dumpedMismatch = JSON.stringify(events);
  assert.ok(!dumpedMismatch.includes('sid_multi_secret'));
  assert.ok(!dumpedMismatch.includes(addr('bob')));
  assert.ok(!dumpedMismatch.includes(addr('100002')));
  assert.ok(!dumpedMismatch.includes(addr('100001')));

  // 5. Non-authoritative alt_email is never trusted.
  cleared.length = 0;
  responseVar = { email: addr('bob'), alt_email: addr('100001') };
  const altMismatch = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('100001') });
  assert.deepEqual(altMismatch, { ok: false, code: 'AUTH_ACCOUNT_MISMATCH' });
  assert.deepEqual(cleared, [HASH]);
  assert.equal((await sessionStore.read(HASH)).status, 'absent');
});

test('regression: abortAuth cancels post-window verifyMailboxOwner/write without clearing existing valid session', async () => {
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  let releaseVerify = null;
  let verifyCalls = 0;
  let sidCounter = 0;

  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient: {
      async authenticate() {
        sidCounter += 1;
        return {
          ok: true,
          sid: `sid_abort_${sidCounter}`,
          cookieString: `Coremail.sid=sid_abort_${sidCounter}`,
          auth: `sid_abort_${sidCounter}`,
          finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_abort_${sidCounter}`,
        };
      },
      async abort() { return { ok: true }; },
      async clearPartition() {},
    },
    fetchImpl: async (url) => {
      if (String(url).includes('func=user%3AgetAttrs')) {
        verifyCalls += 1;
        if (verifyCalls === 2) {
          await new Promise((resolve) => { releaseVerify = resolve; });
        }
        return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('alice') } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 'S_OK', var: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  // First login succeeds and persists sid_abort_1.
  assert.equal((await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') })).ok, true);
  assert.equal((await sessionStore.read(HASH)).session.sid, 'sid_abort_1');

  // Second login (revalidate) passes desktop window and blocks in verifyMailboxOwner.
  const inflight = transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') });
  await new Promise((r) => setTimeout(r, 10));
  await transport.abortAuth({ accountHash: HASH });
  releaseVerify?.();

  const res = await inflight;
  assert.deepEqual(res, { ok: false, code: 'AUTH_CANCELLED' });
  // Must not persist sid_abort_2, and must preserve sid_abort_1 in store and memory.
  assert.equal((await sessionStore.read(HASH)).session.sid, 'sid_abort_1');
  assert.equal((await transport.ping({ accountId: `acc_${HASH}` })).status, 'alive');
});

test('regression: readIdempotent propagates AUTH_ACCOUNT_MISMATCH on silent renewal and keepalive stops with onAccountMismatch', async () => {
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const cleared = [];
  let ownerEmail = addr('alice');
  let folderStatus = 200;

  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient: {
      async authenticate() {
        return {
          ok: true,
          sid: 'sid_mismatch_1',
          cookieString: 'Coremail.sid=sid_mismatch_1',
          auth: 'sid_mismatch_1',
          finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_mismatch_1`,
        };
      },
      async abort() { return { ok: true }; },
      async clearPartition(h) { cleared.push(h); },
    },
    fetchImpl: async (url) => {
      if (String(url).includes('func=user%3AgetAttrs')) {
        return new Response(JSON.stringify({ code: 'S_OK', var: { email: ownerEmail } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (folderStatus === 401) {
        return new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 'S_OK', var: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  assert.equal((await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') })).ok, true);
  folderStatus = 401;
  ownerEmail = addr('wrong');
  await assert.rejects(
    () => transport.syncFolders({ accountId: `acc_${HASH}` }),
    (err) => err?.code === 'AUTH_ACCOUNT_MISMATCH',
  );
  assert.deepEqual(cleared, [HASH]);
  assert.equal((await transport.ping({ accountId: `acc_${HASH}` })).status, 'api-rejected');

  let mismatchCalls = 0;
  let expiredCalls = 0;
  const runner = createKeepaliveRunner({
    intervalSec: 900,
    ping: async () => ({ status: 'api-rejected' }),
    onApiRejected: async () => ({ ok: false, code: 'AUTH_ACCOUNT_MISMATCH' }),
    onAccountMismatch: () => { mismatchCalls += 1; },
    onSessionExpired: () => { expiredCalls += 1; },
    setTimer: () => ({ unref() {} }),
    clearTimer: () => {},
  });
  assert.equal((await runner.runOnce()).status, 'account-mismatch');
  assert.equal(mismatchCalls, 1);
  assert.equal(expiredCalls, 0);
  assert.equal(runner.isStopped(), true);
});

test('regression: abortAuth mid-write rolls back fresh login credential and restores prior session on revalidate', async () => {
  const creds = makeMemoryCredentials();
  const baseStore = createMailSessionStore({ getCredentials: () => creds });
  let blockNextWrite = false;
  let releaseWrite = null;
  let writeStarted = null;
  const sessionStore = {
    read: (hash) => baseStore.read(hash),
    remove: (hash) => baseStore.remove(hash),
    async write(hash, record) {
      if (blockNextWrite) {
        blockNextWrite = false;
        const written = await baseStore.write(hash, record);
        writeStarted?.();
        await new Promise((resolve) => { releaseWrite = resolve; });
        return written;
      }
      return baseStore.write(hash, record);
    },
  };

  let sidCounter = 0;
  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient: {
      async authenticate() {
        sidCounter += 1;
        return {
          ok: true,
          sid: `sid_midwrite_${sidCounter}`,
          cookieString: `Coremail.sid=sid_midwrite_${sidCounter}`,
          auth: `sid_midwrite_${sidCounter}`,
          finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_midwrite_${sidCounter}`,
        };
      },
      async abort() { return { ok: true }; },
      async clearPartition() {},
    },
    fetchImpl: async (url) => {
      if (String(url).includes('func=user%3AgetAttrs')) {
        return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('alice') } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 'S_OK', var: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  // 1. Fresh login cancelled mid-write must remove the committed credential so restart cannot restore it.
  blockNextWrite = true;
  let startedPromise = new Promise((resolve) => { writeStarted = resolve; });
  const freshInflight = transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') });
  await startedPromise;
  await transport.abortAuth({ accountHash: HASH });
  releaseWrite?.();
  assert.deepEqual(await freshInflight, { ok: false, code: 'AUTH_CANCELLED' });
  assert.equal((await baseStore.read(HASH)).status, 'absent');

  // 2. Establish a valid session (sid_midwrite_2), then cancel a revalidate mid-write -> must restore sid_midwrite_2.
  assert.equal((await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') })).ok, true);
  assert.equal((await baseStore.read(HASH)).session.sid, 'sid_midwrite_2');

  blockNextWrite = true;
  startedPromise = new Promise((resolve) => { writeStarted = resolve; });
  const revalInflight = transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('alice') });
  await startedPromise;
  await transport.abortAuth({ accountHash: HASH });
  releaseWrite?.();
  assert.deepEqual(await revalInflight, { ok: false, code: 'AUTH_CANCELLED' });
  assert.equal((await baseStore.read(HASH)).session.sid, 'sid_midwrite_2');
  assert.equal((await transport.ping({ accountId: `acc_${HASH}` })).status, 'alive');
});

test('XT5 helpers parse Coremail addresses (quoted commas), CST bare dates, and whitelisted headers', () => {
  const msgId = (id, domain = 'corp.example') => `<${addr(id, domain)}>`;
  assert.deepEqual(parseCoremailAddress(`"Zhang, San" <${addr('ZS', 'Corp.Example')}>`), { name: 'Zhang, San', email: addr('zs') });
  assert.deepEqual(parseCoremailAddress(addr('Alice')), { name: '', email: addr('alice') });
  assert.deepEqual(parseCoremailAddress({ name: 'Bob', address: addr('Bob', 'Corp.Example') }), { name: 'Bob', email: addr('bob') });
  assert.deepEqual(
    parseCoremailAddressList(`"Zhang, San" <${addr('zs')}>, Bob <${addr('bob')}>; ${addr('carol')}`),
    [`Zhang, San <${addr('zs')}>`, `Bob <${addr('bob')}>`, addr('carol')],
  );
  assert.equal(parseCoremailDate('2026-12-28 08:30:00'), '2026-12-28T00:30:00.000Z');
  assert.equal(parseCoremailDate('2026-12-28 00:15:00'), '2026-12-27T16:15:00.000Z');
  assert.equal(parseCoremailDate('not-a-date', 'fallback'), 'fallback');
  assert.deepEqual(
    extractWhitelistedHeaders({ 'In-Reply-To': msgId('r1'), References: `${msgId('r0')} ${msgId('r1')}` }, msgId('hmid-1')),
    {
      'message-id': msgId('hmid-1'),
      'in-reply-to': msgId('r1'),
      references: [msgId('r0'), msgId('r1')],
    },
  );
});

test('XT5 protocol: session-store ownerEmails validation, recursive folders, summaryWindowSize sync, readMessage.jsp renewal, and two-step deliver', async () => {
  const msgId = (id, domain = 'corp.example') => `<${addr(id, domain)}>`;
  // 1. session-store optional ownerEmails validation.
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const ref = sessionCredentialRef(HASH);
  const okWithOwners = await sessionStore.write(HASH, {
    sid: 'sid_o1',
    cookieString: 'Coremail.sid=sid_o1',
    auth: 'sid_o1',
    canonicalEmail: addr('100001'),
    ownerEmails: [` ${addr('Alice')} `, addr('100001'), addr('alice')],
    updatedAt: '2026-12-28T08:00:00.000Z',
  });
  assert.equal(okWithOwners.ok, true);
  assert.deepEqual(okWithOwners.session.ownerEmails, [addr('alice'), addr('100001')]);
  assert.equal(Object.isFrozen(okWithOwners.session.ownerEmails), true);

  for (const badOwnerEmails of [[], ['no-at'], [123], Array.from({ length: 17 }, (_, i) => addr(`u${i}`))]) {
    creds.store.set(ref, JSON.stringify({
      version: 1,
      sid: 'sid_o1',
      cookieString: 'Coremail.sid=sid_o1',
      canonicalEmail: addr('100001'),
      ownerEmails: badOwnerEmails,
      updatedAt: '2026-12-28T08:00:00.000Z',
    }));
    const readBad = await sessionStore.read(HASH);
    assert.deepEqual(readBad, { status: 'unavailable', reason: 'schema-invalid', session: null });
  }
  creds.store.clear();

  // 2. Full XT5 transport flow.
  const calls = [];
  let readCalls = 0;
  let deliverStep2Mode = 'ok';
  const ipcClient = {
    async authenticate() {
      return {
        ok: true,
        sid: 'sid_xt5',
        cookieString: 'Coremail.sid=sid_xt5',
        auth: 'sid_xt5',
        finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_xt5`,
      };
    },
    async abort() { return { ok: true }; },
    async clearPartition() {},
  };

  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    fetchImpl: async (url, init) => {
      const parsed = new URL(String(url));
      calls.push({ path: parsed.pathname, func: parsed.searchParams.get('func'), contentType: init?.headers?.['content-type'], body: String(init?.body ?? '') });
      if (parsed.pathname === '/coremail/s/json' && parsed.searchParams.get('func') === 'user:getAttrs') {
        return new Response(JSON.stringify({
          code: 'S_OK',
          var: {
            email: addr('alice'),
            primary_email: addr('alice'),
            dn_email: addr('100001'),
            alt_email: addr('personal', 'external.example'),
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (parsed.pathname === '/coremail/s/json' && parsed.searchParams.get('func') === 'mbox:getAllFolders') {
        return new Response(JSON.stringify({
          code: 'S_OK',
          var: [
            {
              id: 1,
              name: '收件箱',
              stats: { unreadMessageCount: 3 },
              children: [{ id: 101, name: '通知', stats: { unreadMessageCount: 1 } }],
            },
            { id: 6, name: '病毒文件夹', stats: { unreadMessageCount: 0 } },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (parsed.pathname === '/coremail/s/json' && parsed.searchParams.get('func') === 'mbox:listMessages') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (body.mode === 'count' && body.limit === 1) {
          return new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        assert.equal(body.summaryWindowSize, 50);
        assert.equal(body.returnTotal, true);
        return new Response(JSON.stringify({
          code: 'S_OK',
          var: [{
            id: 'mid_1',
            hmid: msgId('hmid-1'),
            from: `"Bob, Li" <${addr('bob')}>`,
            to: `Alice <${addr('alice')}>, ${addr('100001')}`,
            cc: addr('carol'),
            subject: 'XT5 Subject',
            summary: 'XT5 snippet',
            sentDate: '2026-12-28 08:00:00',
            receivedDate: '2026-12-28 08:05:00',
            flags: { read: true },
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (parsed.pathname === '/coremail/XT5/jsp/readMessage.jsp') {
        readCalls += 1;
        assert.equal(init?.headers?.['content-type'], 'application/x-www-form-urlencoded');
        assert.match(String(init?.body ?? ''), /mid=mid_1&mode=html&showImages=true/u);
        if (readCalls === 1) {
          return new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), {
            status: 200,
            headers: { 'content-type': 'text/x-json;charset=UTF-8' },
          });
        }
        return new Response(JSON.stringify({
          code: 'S_OK',
          var: {
            mail: {
              from: [`Bob <${addr('bob')}>`],
              to: [`Alice <${addr('alice')}>`],
              cc: [],
              subject: 'XT5 Subject',
              headers: { 'In-Reply-To': msgId('prev') },
              mainPartData: { content: '<div><p>Hello XT5</p><script>bad()</script><p>Line 2</p></div>' },
            },
            mailInfo: {
              hmid: msgId('hmid-1'),
              sentDate: '2026-12-28 08:00:00',
              receivedDate: '2026-12-28 08:05:00',
              flags: { read: true },
            },
          },
        }), { status: 200, headers: { 'content-type': 'text/x-json;charset=UTF-8' } });
      }
      if (parsed.pathname === '/coremail/s/json' && parsed.searchParams.get('func') === 'mbox:compose') {
        return new Response(JSON.stringify({ code: 'S_OK', var: 'compose_abc' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (parsed.pathname === '/coremail/common/mbox/compose.jsp') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        assert.equal(body.action, 'deliver');
        assert.equal(body.id, 'compose_abc');
        assert.equal(body.returnInfo, true);
        if (deliverStep2Mode === 'timeout') {
          throw new Error('timeout');
        }
        return new Response(JSON.stringify({
          code: 'S_OK',
          var: { savedSent: { mid: 'sent_mid_99' } },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`unexpected ${parsed.href}`);
    },
  });

  const auth = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('100001') });
  assert.equal(auth.ok, true);
  assert.deepEqual(transport.getOwnerEmails({ accountId: `acc_${HASH}` }), [addr('alice'), addr('100001')]);

  const { folders } = await transport.syncFolders({ accountId: `acc_${HASH}` });
  assert.deepEqual(
    folders.map((f) => ({ id: f.id, role: f.role, unreadCount: f.unreadCount })),
    [
      { id: '1', role: 'inbox', unreadCount: 3 },
      { id: '101', role: 'inbox', unreadCount: 1 },
      { id: '6', role: 'spam', unreadCount: 0 },
    ],
  );

  const { items } = await transport.syncMessages({ accountId: `acc_${HASH}`, folderId: '1' });
  assert.equal(items.length, 1);
  assert.equal(items[0].fromName, 'Bob, Li');
  assert.equal(items[0].fromAddr, addr('bob'));
  assert.deepEqual(items[0].to, [`Alice <${addr('alice')}>`, addr('100001')]);
  assert.deepEqual(items[0].cc, [addr('carol')]);
  assert.equal(items[0].sentAt, '2026-12-28T00:00:00.000Z');
  assert.equal(items[0].receivedAt, '2026-12-28T00:05:00.000Z');
  assert.deepEqual(items[0].headersWhitelist, { 'message-id': msgId('hmid-1') });

  // readMessage triggers silent renewal once on api-rejected, then extracts bodyText from HTML.
  const detail = await transport.readMessage({ accountId: `acc_${HASH}`, serverMid: 'mid_1' });
  assert.equal(readCalls, 2);
  assert.equal(detail.bodyText, 'Hello XT5\nLine 2');
  assert.deepEqual(detail.headersWhitelist, {
    'message-id': msgId('hmid-1'),
    'in-reply-to': msgId('prev'),
  });

  // Two-step deliver success.
  const okSend = await transport.deliver({
    accountId: `acc_${HASH}`,
    draftSnapshot: { to: [addr('bob')], cc: [], bcc: [], subject: 'S', text: 'Body' },
    attemptCorrelationId: 'att_ok',
  });
  assert.deepEqual(okSend, { outcome: 'accepted', serverMessageId: 'sent_mid_99' });

  // Two-step deliver timeout on Step 2 -> SENT_UNKNOWN, zero retry.
  deliverStep2Mode = 'timeout';
  const beforeCalls = calls.filter((c) => c.path === '/coremail/common/mbox/compose.jsp').length;
  const timeoutSend = await transport.deliver({
    accountId: `acc_${HASH}`,
    draftSnapshot: { to: [addr('bob')], cc: [addr('carol')], bcc: [], subject: 'S', text: 'Body' },
    attemptCorrelationId: 'att_timeout',
  });
  assert.deepEqual(timeoutSend, { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' });
  assert.equal(calls.filter((c) => c.path === '/coremail/common/mbox/compose.jsp').length - beforeCalls, 1);
});

test('Stage 1.x XT5: pagination cursor, attachment normalization (regular/inline/trs), and updateReadState', async () => {
  const normalized = normalizeCoremailAttachments({
    attachments: [{ id: 'a1', filename: 'report.pdf', contentType: 'application/pdf', contentLength: 2048 }],
    inlineAttachments: [{ id: 'i1', contentType: 'image/png', estimateSize: 512 }],
    trsAttachments: [{ key: 'k1', code: 'c1', name: 'archive.zip', size: 102400 }],
  });
  assert.deepEqual(normalized, [
    { id: 'a1', fileName: 'report.pdf', mimeType: 'application/pdf', byteSize: 2048, isInline: false, kind: 'attachment' },
    { id: 'i1', fileName: 'inline-i1.png', mimeType: 'image/png', byteSize: 512, isInline: true, kind: 'inline' },
    { id: 'trs:key=k1&code=c1', fileName: 'archive.zip', mimeType: 'application/octet-stream', byteSize: 102400, isInline: false, kind: 'trs' },
  ]);

  const seenBodies = [];
  let updateRejectOnce = true;
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const ipcClient = {
    async authenticate() {
      return {
        ok: true,
        sid: 'sid_p1b',
        cookieString: 'Coremail.sid=sid_p1b',
        auth: 'auth_p1b',
        finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_p1b`,
      };
    },
    async abort() { return { ok: true }; },
    async clearPartition() {},
  };
  const fetchImpl = async (url, init) => {
    const parsed = new URL(String(url));
    const func = parsed.searchParams.get('func');
    if (func === 'user:getAttrs') {
      return new Response(JSON.stringify({ code: 'S_OK', var: { mainEmail: addr('owner'), email: addr('owner') } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (func === 'mbox:listMessages') {
      const body = JSON.parse(String(init.body));
      seenBodies.push({ func, start: body.start, limit: body.limit });
      return new Response(JSON.stringify({
        code: 'S_OK',
        total: 120,
        var: [{
          id: `mid_${body.start}`,
          from: `Alice <${addr('alice')}>`,
          to: addr('owner'),
          subject: 'Has attachment',
          summary: 'Summary',
          receivedDate: '2026-12-28 08:00:00',
          flags: { read: false, attached: true },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (parsed.pathname === '/coremail/XT5/jsp/readMessage.jsp') {
      return new Response(JSON.stringify({
        code: 'S_OK',
        var: {
          mailInfo: { flags: { read: false, inlineAttached: true } },
          mail: {
            subject: 'Has attachment',
            from: [`Alice <${addr('alice')}>`],
            to: [addr('owner')],
            mainPartData: { content: '<p>See attached</p>' },
            attachments: [{ id: 'a1', filename: 'spec.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', contentLength: 4096 }],
            inlineAttachments: [{ id: 'i1', contentType: 'image/jpeg', contentLength: 1024 }],
          },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (func === 'mbox:updateMessageInfos') {
      const body = JSON.parse(String(init.body));
      seenBodies.push({ func, mids: body.mids, flags: body.flags });
      if (updateRejectOnce) {
        updateRejectOnce = false;
        return new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 'S_OK', var: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  };

  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    fetchImpl,
  });
  assert.equal(transport.capabilities.supportsReadState, true);
  await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });

  const page1 = await transport.syncMessages({ accountId: `acc_${HASH}`, folderId: '1', cursor: '50', limit: 50 });
  assert.equal(page1.nextCursor, '51');
  assert.equal(page1.total, 120);
  assert.equal(page1.items[0].hasAttachment, true);
  assert.deepEqual(seenBodies[0], { func: 'mbox:listMessages', start: 50, limit: 50 });

  const detail = await transport.readMessage({ accountId: `acc_${HASH}`, serverMid: 'mid_50' });
  assert.equal(detail.hasAttachment, true);
  assert.equal(detail.attachments.length, 2);
  assert.equal(detail.attachments[0].fileName, 'spec.docx');
  assert.equal(detail.attachments[1].kind, 'inline');

  const res = await transport.updateReadState({ accountId: `acc_${HASH}`, serverMid: 'mid_50', isRead: true });
  assert.deepEqual(res, { ok: true });
  assert.equal(seenBodies.filter((x) => x.func === 'mbox:updateMessageInfos').length, 2);
});

test('host-coremail: attachment download (regular + TRS + renewal), UTF-8 IPC honesty, and single-shot recallMessage2', async () => {
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const ipcClient = {
    async authenticate({ mode }) {
      const sid = mode === 'silent' ? 'sid_att_new' : 'sid_att';
      return {
        ok: true,
        sid,
        cookieString: `Coremail.sid=${sid}`,
        auth: sid,
        finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=${sid}`,
      };
    },
    async abort() { return { ok: true }; },
    async clearPartition() {},
    async httpRequest() { return { ok: true, status: 200, headers: {}, bodyText: '{}' }; },
  };

  // Binary buffering via createCoremailIpcFetch is retired; TRS preflight routes as kind=trs-preflight.
  const ipcFetchCalls = [];
  const binIpcClient = {
    ...ipcClient,
    async httpRequest(req) {
      ipcFetchCalls.push(req);
      return {
        ok: true,
        status: 200,
        headers: { 'content-type': 'text/html' },
        setCookies: ['TrsDLKey=k77; Path=/'],
        bodyText: '<html>ok</html>',
      };
    },
    async streamDownload() { return { ok: false, code: 'HTTP_UNAVAILABLE' }; },
    async fileAction() { return { ok: true }; },
  };
  const ipcFetch = createCoremailIpcFetch(binIpcClient);
  const ipcTransport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient: binIpcClient,
    fetchImpl: ipcFetch,
  });
  assert.equal(ipcTransport.capabilities.supportsAttachmentDownload, true);
  assert.equal(ipcTransport.capabilities.supportsNativeFileActions, true);
  assert.equal(ipcTransport.capabilities.supportsRecall, true);
  await assert.rejects(
    () => ipcFetch(`${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`, { method: 'GET', headers: { cookie: 'Coremail.sid=s1' } }),
    (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
  );
  const trsResp = await ipcFetch(`${BASE}/coremail/viewDownloadFile.jsp?sid=s1&key=k77&code=c1`, {
    method: 'GET',
    headers: { cookie: 'Coremail.sid=s1' },
  });
  assert.equal(ipcFetchCalls[0].kind, 'trs-preflight');
  assert.deepEqual(trsResp.headers.getSetCookie(), ['TrsDLKey=k77; Path=/']);

  let recallCalls = 0;
  let recallMode = 'ok';
  let regularCalls = 0;
  const fetchImpl = async (url, init) => {
    const parsed = new URL(String(url));
    const func = parsed.searchParams.get('func');
    if (func === 'user:getAttrs') {
      return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (func === 'mbox:listMessages') {
      const sid = parsed.searchParams.get('sid');
      return new Response(
        JSON.stringify(sid === 'sid_att' ? { code: 'FA_INVALID_SESSION' } : { code: 'S_OK', var: [] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (parsed.pathname === '/coremail/mbox-data') {
      regularCalls += 1;
      if (regularCalls === 1) {
        return new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    }
    if (parsed.pathname === '/coremail/viewDownloadFile.jsp') {
      return new Response('<html>ok</html>', {
        status: 200,
        headers: { 'content-type': 'text/html', 'set-cookie': 'TrsDLKey=k99; Path=/' },
      });
    }
    if (parsed.pathname === '/coremail/downloadFile.jsp') {
      assert.match(String(init?.headers?.cookie ?? ''), /TrsDLKey=k99/u);
      return new Response(new Uint8Array([9, 8, 7]), {
        status: 200,
        headers: { 'content-type': 'application/zip' },
      });
    }
    if (func === 'mbox:recallMessage2') {
      recallCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}'));
      assert.equal(body.mid, 'abc123');
      if (recallMode === 'timeout') throw new Error('timeout');
      return new Response(JSON.stringify({ code: 'S_OK', var: { [addr('bob')]: 0 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  };

  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    fetchImpl,
  });
  assert.equal(transport.capabilities.supportsAttachmentDownload, true);
  await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });

  // Regular download recovers once on HTML login response.
  const reg = await downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: 'p1' });
  assert.equal(regularCalls, 2);
  assert.deepEqual(reg.buffer, Buffer.from([1, 2, 3, 4]));
  assert.equal(reg.contentType, 'application/pdf');

  // TRS two-step download merges TrsDLKey cookie.
  const trs = await downloadToBuffer(transport, {
    accountId: `acc_${HASH}`,
    serverMid: 'm1',
    attachmentId: 'trs:key=k1&code=c1',
  });
  assert.deepEqual(trs.buffer, Buffer.from([9, 8, 7]));
  assert.equal(trs.contentType, 'application/zip');

  // Recall strips 1: prefix and never retries on timeout.
  const okRecall = await transport.recallMessage({ accountId: `acc_${HASH}`, serverMid: '1:abc123' });
  assert.deepEqual(okRecall, { outcome: 'recalled', recipients: [{ emailAddress: addr('bob'), status: 0 }] });
  recallMode = 'timeout';
  const unvRecall = await transport.recallMessage({ accountId: `acc_${HASH}`, serverMid: '1:abc123' });
  assert.deepEqual(unvRecall, { outcome: 'unknown', errorCode: 'RECALL_UNVERIFIED' });
  assert.equal(recallCalls, 2);
});

test('issue #1410 A1: deliver parses top-level savedSent.mid returned by Coremail XT5 compose.jsp', async () => {
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const ipcClient = {
    async authenticate() {
      return {
        ok: true,
        sid: 'sid_top_mid',
        cookieString: 'Coremail.sid=sid_top_mid',
        auth: 'sid_top_mid',
        finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_top_mid`,
      };
    },
    async abort() { return { ok: true }; },
    async clearPartition() {},
  };
  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    fetchImpl: async (url) => {
      const parsed = new URL(String(url));
      if (parsed.searchParams.get('func') === 'user:getAttrs') {
        return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (parsed.pathname === '/coremail/s/json' && parsed.searchParams.get('func') === 'mbox:compose') {
        return new Response(JSON.stringify({ code: 'S_OK', var: 'cmp_123' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (parsed.pathname === '/coremail/common/mbox/compose.jsp') {
        return new Response(JSON.stringify({ code: 'S_OK', savedSent: { mid: '1:xtb_top_mid_01' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    },
  });
  await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
  const res = await transport.deliver({
    accountId: `acc_${HASH}`,
    draftSnapshot: { to: [addr('bob')], cc: [], bcc: [], subject: 'XT5', text: 'hello' },
  });
  assert.deepEqual(res, { outcome: 'accepted', serverMessageId: '1:xtb_top_mid_01' });
});

test('EGM P1-2: deliver rejects Step-1 object shortcut and never treats empty string or composeId as serverMessageId', async () => {
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  const ipcClient = {
    async authenticate() {
      return {
        ok: true,
        sid: 'sid_p12',
        cookieString: 'Coremail.sid=sid_p12',
        auth: 'sid_p12',
        finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_p12`,
      };
    },
    async abort() { return { ok: true }; },
    async clearPartition() {},
  };
  let mode = 'step1-object';
  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    fetchImpl: async (url) => {
      const parsed = new URL(String(url));
      if (parsed.searchParams.get('func') === 'user:getAttrs') {
        return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (parsed.pathname === '/coremail/s/json' && parsed.searchParams.get('func') === 'mbox:compose') {
        return new Response(
          JSON.stringify(mode === 'step1-object' ? { code: 'S_OK', var: { id: 'draft_obj_id' } } : { code: 'S_OK', var: 'cmp_echo' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (parsed.pathname === '/coremail/common/mbox/compose.jsp') {
        const body = mode === 'echo-compose-id'
          ? { code: 'S_OK', id: 'cmp_echo', var: { id: 'cmp_echo' } }
          : { code: 'S_OK', savedSent: { mid: '' }, var: { savedSent: { mid: 'real_mid_after_empty' } } };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    },
  });
  await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });

  assert.deepEqual(
    await transport.deliver({ accountId: `acc_${HASH}`, draftSnapshot: { to: [addr('bob')], cc: [], bcc: [], subject: 'S', text: 'B' } }),
    { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' },
  );
  mode = 'echo-compose-id';
  assert.deepEqual(
    await transport.deliver({ accountId: `acc_${HASH}`, draftSnapshot: { to: [addr('bob')], cc: [], bcc: [], subject: 'S', text: 'B' } }),
    { outcome: 'unknown', errorCode: 'SENT_UNKNOWN' },
  );
  mode = 'empty-first-mid';
  assert.deepEqual(
    await transport.deliver({ accountId: `acc_${HASH}`, draftSnapshot: { to: [addr('bob')], cc: [], bcc: [], subject: 'S', text: 'B' } }),
    { outcome: 'accepted', serverMessageId: 'real_mid_after_empty' },
  );
});

test('host-coremail: binary 302 probes JSON ping, falls back to getMessageData, avoids deadlock/races, and guards readMessage.jsp', async () => {
  // 1. createCoremailIpcFetch rejects retired mbox:getMessageData whole-body buffering.
  const ipcFetch = createCoremailIpcFetch({
    async httpRequest() {
      throw new Error('must not call httpRequest for retired binary route');
    },
  });
  await assert.rejects(
    () => ipcFetch(`${BASE}/coremail/s?func=mbox%3AgetMessageData&sid=s1&mid=m1&part=2`, {
      method: 'GET',
      headers: { cookie: 'Coremail.sid=s1' },
    }),
    (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
  );

  // Helper to build an isolated transport per scenario.
  function setupScenario({ fetchImpl, onAuthenticate }) {
    const creds = makeMemoryCredentials();
    const sessionStore = createMailSessionStore({ getCredentials: () => creds });
    let silentAuthCalls = 0;
    let interactiveSeq = 0;
    const ipcClient = {
      async authenticate(req) {
        if (req.mode === 'silent') silentAuthCalls += 1;
        if (onAuthenticate) return onAuthenticate(req);
        interactiveSeq += 1;
        const sid = req.mode === 'silent' ? 'sid_renewed' : `sid_int_${interactiveSeq}`;
        return {
          ok: true,
          sid,
          cookieString: `Coremail.sid=${sid}`,
          auth: sid,
          finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=${sid}`,
        };
      },
      async abort() { return { ok: true }; },
      async clearPartition() {},
    };
    const transport = createHostCoremailTransport({
      config: { webmailUrl: BASE, emailDomain: 'corp.example' },
      sessionStore,
      ipcClient,
      fetchImpl,
    });
    return { transport, getSilentAuthCalls: () => silentAuthCalls };
  }

  // 2. mbox-data 302 to /coremail/index.jsp while ping=S_OK falls back to getMessageData with 0 silent auth.
  {
    const { transport, getSilentAuthCalls } = setupScenario({
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (func === 'mbox:listMessages') return new Response(JSON.stringify({ code: 'S_OK', var: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (parsed.pathname === '/coremail/mbox-data') return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
        if (parsed.pathname === '/coremail/s' && func === 'mbox:getMessageData') {
          return new Response(new Uint8Array([9, 9, 9]), { status: 200, headers: { 'content-type': 'image/png' } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    const dl = await downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: '3' });
    assert.deepEqual(dl.buffer, Buffer.from([9, 9, 9]));
    assert.equal(getSilentAuthCalls(), 0);
  }

  // 3. Both mbox-data and getMessageData fail while ping=S_OK -> TRANSPORT_UNAVAILABLE, 0 silent auth, syncFolders stays alive.
  {
    const { transport, getSilentAuthCalls } = setupScenario({
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (func === 'mbox:listMessages') return new Response(JSON.stringify({ code: 'S_OK', var: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (func === 'mbox:getAllFolders') return new Response(JSON.stringify({ code: 'S_OK', var: [{ id: 1, name: '收件箱', specialType: 1 }] }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (parsed.pathname === '/coremail/mbox-data') return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
        if (parsed.pathname === '/coremail/s' && func === 'mbox:getMessageData') return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    await assert.rejects(
      () => downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: '3' }),
      (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
    );
    assert.equal(getSilentAuthCalls(), 0);
    const folders = await transport.syncFolders({ accountId: `acc_${HASH}` });
    assert.equal(folders.folders.length, 1);
  }

  // 4. 5 concurrent (> DEFAULT_MAX_CONCURRENCY=4) downloads hitting 302 never deadlock.
  {
    const { transport, getSilentAuthCalls } = setupScenario({
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (func === 'mbox:listMessages') {
          await new Promise((r) => setTimeout(r, 10));
          return new Response(JSON.stringify({ code: 'S_OK', var: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (parsed.pathname === '/coremail/mbox-data') {
          await new Promise((r) => setTimeout(r, 15));
          return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
        }
        if (parsed.pathname === '/coremail/s' && func === 'mbox:getMessageData') {
          const part = parsed.searchParams.get('part');
          return new Response(new Uint8Array([Number(part)]), { status: 200, headers: { 'content-type': 'image/png' } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((p) => downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: String(p) })),
    );
    assert.deepEqual(results.map((r) => [...r.buffer]), [[1], [2], [3], [4], [5]]);
    assert.equal(getSilentAuthCalls(), 0);
  }

  // 5. Real session expiration (mbox-data 302 + ping FA_INVALID_SESSION + silent AUTH_INTERACTIVE_REQUIRED) -> SESSION_EXPIRED & clears memorySession.
  {
    const { transport, getSilentAuthCalls } = setupScenario({
      onAuthenticate: async ({ mode }) => {
        if (mode === 'silent') return { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' };
        return {
          ok: true,
          sid: 'sid_dead',
          cookieString: 'Coremail.sid=sid_dead',
          auth: 'sid_dead',
          finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_dead`,
        };
      },
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (func === 'mbox:listMessages') return new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (parsed.pathname === '/coremail/mbox-data') return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    await assert.rejects(
      () => downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: '1' }),
      (err) => err?.code === 'SESSION_EXPIRED',
    );
    assert.equal(getSilentAuthCalls(), 1);
    const pingAfter = await transport.ping({ accountId: `acc_${HASH}` });
    assert.deepEqual(pingAfter, { status: 'api-rejected', code: 'SESSION_EXPIRED' });
  }

  // 6. Stale sid race: concurrent interactive login swaps sid -> rejected request replays fresh sid without silent auth.
  {
    let releaseStale;
    const staleGate = new Promise((r) => { releaseStale = r; });
    const { transport, getSilentAuthCalls } = setupScenario({
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        const sid = parsed.searchParams.get('sid');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (parsed.pathname === '/coremail/mbox-data') {
          if (sid === 'sid_int_1') {
            await staleGate;
            return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
          }
          return new Response(new Uint8Array([7, 7]), { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (func === 'mbox:listMessages') {
          return new Response(JSON.stringify({ code: 'S_OK', var: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    const inflight = downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: '1' });
    await new Promise((r) => setTimeout(r, 10));
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    releaseStale();
    const res = await inflight;
    assert.deepEqual(res.buffer, Buffer.from([7, 7]));
    assert.equal(getSilentAuthCalls(), 0);
    const pingAfter = await transport.ping({ accountId: `acc_${HASH}` });
    assert.equal(pingAfter.status, 'alive');
  }

  // 7. readMessage.jsp 302 while ping=S_OK -> TRANSPORT_UNAVAILABLE, does not clear global session.
  {
    const { transport, getSilentAuthCalls } = setupScenario({
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (func === 'mbox:listMessages') return new Response(JSON.stringify({ code: 'S_OK', var: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (parsed.pathname === '/coremail/XT5/jsp/readMessage.jsp') {
          return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    await assert.rejects(
      () => transport.readMessage({ accountId: `acc_${HASH}`, serverMid: 'm_weird' }),
      (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
    );
    assert.equal(getSilentAuthCalls(), 0);
    const pingAfter = await transport.ping({ accountId: `acc_${HASH}` });
    assert.equal(pingAfter.status, 'alive');
  }
});

test('host-coremail EGM review fixes: auth races, transient silent-auth errors, single-flight ping, response classification, TRS cookie dedup, and cross-layer proxy E2E', async () => {
  function setupScenario({ fetchImpl, onAuthenticate, maxConcurrency = 4 }) {
    const creds = makeMemoryCredentials();
    const sessionStore = createMailSessionStore({ getCredentials: () => creds });
    let silentAuthCalls = 0;
    let interactiveSeq = 0;
    const ipcClient = {
      async authenticate(req) {
        if (req.mode === 'silent') silentAuthCalls += 1;
        if (onAuthenticate) return onAuthenticate(req);
        interactiveSeq += 1;
        const sid = req.mode === 'silent' ? 'sid_renewed' : `sid_int_${interactiveSeq}`;
        return {
          ok: true,
          sid,
          cookieString: `Coremail.sid=${sid}`,
          auth: sid,
          finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=${sid}`,
        };
      },
      async abort() { return { ok: true }; },
      async clearPartition() {},
    };
    const transport = createHostCoremailTransport({
      config: { webmailUrl: BASE, emailDomain: 'corp.example' },
      sessionStore,
      ipcClient,
      fetchImpl,
      maxConcurrency,
    });
    return { transport, getSilentAuthCalls: () => silentAuthCalls };
  }

  // A. Interactive login finishes while probe is in flight -> currentBeforeRenew replays fresh sid with 0 silent auth.
  {
    let releaseProbe;
    const probeGate = new Promise((r) => { releaseProbe = r; });
    const { transport, getSilentAuthCalls } = setupScenario({
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        const sid = parsed.searchParams.get('sid');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (parsed.pathname === '/coremail/mbox-data') {
          if (sid === 'sid_int_1') return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
          return new Response(new Uint8Array([4, 2]), { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (func === 'mbox:listMessages') {
          if (sid === 'sid_int_1') {
            await probeGate;
            return new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response(JSON.stringify({ code: 'S_OK', var: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    const inflight = downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: '1' });
    await new Promise((r) => setTimeout(r, 10));
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    releaseProbe();
    const res = await inflight;
    assert.deepEqual(res.buffer, Buffer.from([4, 2]));
    assert.equal(getSilentAuthCalls(), 0);
  }

  // B. Interactive login completes while silent renewal is in flight and aborts (AUTH_CANCELLED) -> replays new sid, never kills it.
  {
    let releaseSilent;
    const silentGate = new Promise((r) => { releaseSilent = r; });
    let intSeq = 0;
    const { transport } = setupScenario({
      onAuthenticate: async ({ mode }) => {
        if (mode === 'silent') {
          await silentGate;
          return { ok: false, code: 'AUTH_CANCELLED' };
        }
        intSeq += 1;
        const sid = `sid_race_${intSeq}`;
        return { ok: true, sid, cookieString: `Coremail.sid=${sid}`, auth: sid, finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=${sid}` };
      },
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        const sid = parsed.searchParams.get('sid');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (parsed.pathname === '/coremail/mbox-data') {
          if (sid === 'sid_race_1') return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
          return new Response(new Uint8Array([8, 8]), { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (func === 'mbox:listMessages') {
          return new Response(JSON.stringify(sid === 'sid_race_1' ? { code: 'FA_INVALID_SESSION' } : { code: 'S_OK', var: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    const inflight = downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: '1' });
    await new Promise((r) => setTimeout(r, 10));
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    releaseSilent();
    const res = await inflight;
    assert.deepEqual(res.buffer, Buffer.from([8, 8]));
    assert.equal((await transport.ping({ accountId: `acc_${HASH}` })).status, 'alive');
  }

  // C. Transient silent renewal error (AUTH_NETWORK_UNREACHABLE / AUTH_TIMEOUT) maps to TRANSPORT_UNAVAILABLE and preserves session.
  for (const transientCode of ['AUTH_NETWORK_UNREACHABLE', 'AUTH_TIMEOUT']) {
    let pingAlive = false;
    const { transport } = setupScenario({
      onAuthenticate: async ({ mode }) => {
        if (mode === 'silent') return { ok: false, code: transientCode };
        return { ok: true, sid: 'sid_keep', cookieString: 'Coremail.sid=sid_keep', auth: 'sid_keep', finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_keep` };
      },
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (func === 'mbox:listMessages') return new Response(JSON.stringify(pingAlive ? { code: 'S_OK', var: [] } : { code: 'FA_INVALID_SESSION' }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (parsed.pathname === '/coremail/mbox-data') return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    await assert.rejects(
      () => downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: '1' }),
      (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
    );
    pingAlive = true;
    assert.equal((await transport.ping({ accountId: `acc_${HASH}` })).status, 'alive');
  }

  // D. Single-flight ping & strict maxConcurrency under 10 concurrent suspect-auth downloads + no cascading silent auth when cleared.
  {
    let pingCount = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const { transport, getSilentAuthCalls } = setupScenario({
      maxConcurrency: 3,
      onAuthenticate: async ({ mode }) => {
        if (mode === 'silent') {
          await new Promise((r) => setTimeout(r, 20));
          return { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' };
        }
        return { ok: true, sid: 'sid_sf', cookieString: 'Coremail.sid=sid_sf', auth: 'sid_sf', finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_sf` };
      },
      fetchImpl: async (url) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          const parsed = new URL(String(url));
          const func = parsed.searchParams.get('func');
          if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
          if (parsed.pathname === '/coremail/mbox-data') {
            await new Promise((r) => setTimeout(r, 10));
            return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
          }
          if (func === 'mbox:listMessages') {
            pingCount += 1;
            await new Promise((r) => setTimeout(r, 25));
            return new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response('{}', { status: 404 });
        } finally {
          inFlight -= 1;
        }
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    const settled = await Promise.allSettled(
      Array.from({ length: 10 }, (_, idx) => downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: String(idx + 1) })),
    );
    assert.ok(settled.every((s) => s.status === 'rejected' && s.reason?.code === 'SESSION_EXPIRED'));
    assert.ok(maxInFlight <= 3, `maxInFlight ${maxInFlight} exceeded maxConcurrency 3`);
    assert.ok(pingCount <= 2, `expected coalesced ping, got ${pingCount}`);
    assert.equal(getSilentAuthCalls(), 1, 'must not cascade multiple silent auth windows');
  }

  // E. Silent renewal succeeds, mbox-data still 302, replayProbe alive -> falls back to getMessageData.
  {
    const { transport, getSilentAuthCalls } = setupScenario({
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        const sid = parsed.searchParams.get('sid');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (func === 'mbox:listMessages') {
          return new Response(JSON.stringify(sid === 'sid_int_1' ? { code: 'FA_INVALID_SESSION' } : { code: 'S_OK', var: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (parsed.pathname === '/coremail/mbox-data') return new Response('', { status: 302, headers: { location: `${BASE}/coremail/index.jsp` } });
        if (parsed.pathname === '/coremail/s' && func === 'mbox:getMessageData') {
          return new Response(new Uint8Array([5, 6, 7]), { status: 200, headers: { 'content-type': 'image/png' } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    const dl = await downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: '1' });
    assert.deepEqual(dl.buffer, Buffer.from([5, 6, 7]));
    assert.equal(getSilentAuthCalls(), 1);
  }

  // F. Binary response classification: 200 text/x-json error rejected, real HTML attachment allowed, HTTP_RESPONSE_TOO_LARGE -> INVALID_INPUT, TRS cookie dedup.
  {
    let seenDlCookie = '';
    const { transport } = setupScenario({
      fetchImpl: async (url, init) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        if (func === 'user:getAttrs') return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (func === 'mbox:listMessages') return new Response(JSON.stringify({ code: 'S_OK', var: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (parsed.pathname === '/coremail/mbox-data') {
          const part = parsed.searchParams.get('part');
          if (part === 'json-err') return new Response(JSON.stringify({ code: 'FA_UNKNOWN' }), { status: 200, headers: { 'content-type': 'text/x-json;charset=UTF-8' } });
          if (part === 'real-html') return new Response('<html><body>Report</body></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'content-disposition': 'attachment; filename="note.html"' } });
          if (part === 'too-large') throw Object.assign(new Error('too large'), { code: 'HTTP_RESPONSE_TOO_LARGE' });
        }
        if (parsed.pathname === '/coremail/viewDownloadFile.jsp') {
          return new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html', 'set-cookie': 'Coremail.sid=sid_fresh; Path=/' } });
        }
        if (parsed.pathname === '/coremail/downloadFile.jsp') {
          seenDlCookie = String(init?.headers?.cookie ?? '');
          return new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'content-type': 'application/zip' } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    await assert.rejects(
      () => downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: 'json-err' }),
      (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
    );
    const htmlAtt = await downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: 'real-html' });
    assert.equal(htmlAtt.buffer.toString('utf8'), '<html><body>Report</body></html>');
    await assert.rejects(
      () => downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: 'too-large' }),
      (err) => err?.code === 'INVALID_INPUT',
    );
    await downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: 'trs:key=k1&code=c1' });
    assert.equal(seenDlCookie, 'Coremail.sid=sid_fresh');
  }

  // G. Cross-layer test: old desktop shell rejecting mbox:getMessageData with HTTP_INVALID_REQUEST gracefully degrades to TRANSPORT_UNAVAILABLE.
  {
    const ipcFetchOldShell = createCoremailIpcFetch({
      async httpRequest(req) {
        const parsed = new URL(req.url);
        const func = parsed.searchParams.get('func');
        if (func === 'user:getAttrs') {
          return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }) };
        }
        if (func === 'mbox:listMessages') {
          return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify({ code: 'S_OK', var: [] }) };
        }
        if (parsed.pathname === '/coremail/mbox-data') {
          return { ok: true, status: 302, headers: { location: `${BASE}/coremail/index.jsp` }, bodyBase64: '' };
        }
        if (parsed.pathname === '/coremail/s' && func === 'mbox:getMessageData') {
          return { ok: false, code: 'HTTP_INVALID_REQUEST' };
        }
        return { ok: false, code: 'HTTP_INVALID_REQUEST' };
      },
    });
    const { transport, getSilentAuthCalls } = setupScenario({ fetchImpl: ipcFetchOldShell });
    await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    await assert.rejects(
      () => downloadToBuffer(transport, { accountId: `acc_${HASH}`, serverMid: 'm1', attachmentId: '2' }),
      (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
    );
    assert.equal(getSilentAuthCalls(), 0);
    assert.equal((await transport.ping({ accountId: `acc_${HASH}` })).status, 'alive');
  }
});

test('host-coremail: reset() aborts in-flight streamDownload IPC calls and removes downloadAttachment shim', async () => {
  const creds = makeMemoryCredentials();
  const sessionStore = createMailSessionStore({ getCredentials: () => creds });
  let streamSignalAborted = false;
  let releaseStream;
  const ipcClient = {
    async authenticate() {
      return { ok: true, sid: 'sid_r', cookieString: 'Coremail.sid=sid_r', auth: 'sid_r', finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_r` };
    },
    async abort() { return { ok: true }; },
    async clearPartition() {},
    streamDownload(_req, { signal } = {}) {
      return new Promise((_resolve, reject) => {
        releaseStream = () => reject(Object.assign(new Error('late'), { code: 'HTTP_UNAVAILABLE' }));
        signal?.addEventListener('abort', () => {
          streamSignalAborted = true;
          reject(Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' }));
        }, { once: true });
      });
    },
  };
  const fetchImpl = async (url) => {
    const func = new URL(String(url)).searchParams.get('func');
    if (func === 'user:getAttrs') {
      return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };
  const transport = createHostCoremailTransport({
    config: { webmailUrl: BASE, emailDomain: 'corp.example' },
    sessionStore,
    ipcClient,
    fetchImpl,
  });
  assert.equal(typeof transport.downloadAttachment, 'undefined', 'broken legacy shim must be removed');
  await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });

  const dir = mkdtempSync(join(tmpdir(), 'fmail-hc-abort-'));
  try {
    const pending = transport.downloadAttachmentToFile({
      accountId: `acc_${HASH}`,
      serverMid: 'm1',
      attachmentId: '1',
      destAccountDir: dir,
      relTempPath: '.tmp/a.part',
    });
    await new Promise((r) => setTimeout(r, 15));
    transport.reset();
    await assert.rejects(() => pending, (err) => err?.code === 'HTTP_ABORTED');
    assert.equal(streamSignalAborted, true);
    releaseStream?.();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('host-coremail: readMessage.jsp HTTP 500 or non-JSON 202 routes through canonical ping to recover or expire session without false-expiring live sessions', async () => {
  const runCase = async ({ readResponse, pingResponse, silentAuthResult }) => {
    const creds = makeMemoryCredentials();
    const sessionStore = createMailSessionStore({ getCredentials: () => creds });
    let silentCalls = 0;
    let readCalls = 0;
    let pingCalls = 0;
    const ipcClient = {
      async authenticate({ mode }) {
        if (mode === 'interactive') {
          return {
            ok: true,
            sid: 'sid_initial',
            cookieString: 'Coremail.sid=sid_initial',
            auth: 'sid_initial',
            finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_initial`,
          };
        }
        silentCalls += 1;
        return silentAuthResult;
      },
      async abort() { return { ok: true }; },
      async clearPartition() {},
    };
    const transport = createHostCoremailTransport({
      config: { webmailUrl: BASE, emailDomain: 'corp.example' },
      sessionStore,
      ipcClient,
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        const sid = parsed.searchParams.get('sid');
        if (parsed.pathname === '/coremail/s/json' && func === 'user:getAttrs') {
          return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (parsed.pathname === '/coremail/s/json' && func === 'mbox:listMessages') {
          pingCalls += 1;
          return pingResponse(sid);
        }
        if (parsed.pathname === '/coremail/XT5/jsp/readMessage.jsp') {
          readCalls += 1;
          return readResponse(sid, readCalls);
        }
        return new Response('{}', { status: 404 });
      },
    });
    const auth = await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    assert.equal(auth.ok, true);
    return {
      transport,
      stats: () => ({ silentCalls, readCalls, pingCalls }),
    };
  };

  // A. Expired session causes XT5 readMessage.jsp HTTP 500 -> canonical ping confirms FA_INVALID_SESSION -> silent renewal replays and succeeds.
  {
    const { transport, stats } = await runCase({
      readResponse: (sid) => {
        if (sid === 'sid_initial') return new Response('Internal Server Error', { status: 500 });
        return new Response(JSON.stringify({
          code: 'S_OK',
          var: { mail: { subject: 'Recovered', text: { content: 'Recovered body' } }, mailInfo: { flags: { read: true } } },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
      pingResponse: () => new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), {
        status: 202,
        headers: { 'content-type': 'application/json' },
      }),
      silentAuthResult: {
        ok: true,
        sid: 'sid_renewed',
        cookieString: 'Coremail.sid=sid_renewed',
        auth: 'sid_renewed',
        finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_renewed`,
      },
    });
    const detail = await transport.readMessage({ accountId: `acc_${HASH}`, serverMid: 'm_500_recover' });
    assert.equal(detail.subject, 'Recovered');
    assert.equal(detail.bodyText, 'Recovered body');
    assert.deepEqual(stats(), { silentCalls: 1, readCalls: 2, pingCalls: 1 });
  }

  // B. Expired session causes XT5 readMessage.jsp HTTP 500 -> canonical ping confirms FA_INVALID_SESSION -> silent renewal returns AUTH_INTERACTIVE_REQUIRED -> throws SESSION_EXPIRED and clears memory session.
  {
    const { transport, stats } = await runCase({
      readResponse: () => new Response('Internal Server Error', { status: 500 }),
      pingResponse: () => new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), {
        status: 202,
        headers: { 'content-type': 'application/json' },
      }),
      silentAuthResult: { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' },
    });
    await assert.rejects(
      () => transport.readMessage({ accountId: `acc_${HASH}`, serverMid: 'm_500_expire' }),
      (err) => err?.code === 'SESSION_EXPIRED',
    );
    assert.deepEqual(stats(), { silentCalls: 1, readCalls: 1, pingCalls: 1 });
    assert.deepEqual(await transport.ping({ accountId: `acc_${HASH}` }), { status: 'api-rejected', code: 'SESSION_EXPIRED' });
  }

  // C. Expired session causes XT5 readMessage.jsp HTTP 202 non-JSON XML -> canonical ping confirms FA_INVALID_SESSION -> recovers via silent renewal.
  {
    const { transport, stats } = await runCase({
      readResponse: (sid) => {
        if (sid === 'sid_initial') {
          return new Response('<result><code>FA_INVALID_SESSION</code></result>', {
            status: 202,
            headers: { 'content-type': 'text/xml' },
          });
        }
        return new Response(JSON.stringify({
          code: 'S_OK',
          var: { mail: { subject: 'XML Recovered', text: { content: 'Body after 202 xml' } }, mailInfo: {} },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
      pingResponse: () => new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), {
        status: 202,
        headers: { 'content-type': 'application/json' },
      }),
      silentAuthResult: {
        ok: true,
        sid: 'sid_renewed_xml',
        cookieString: 'Coremail.sid=sid_renewed_xml',
        auth: 'sid_renewed_xml',
        finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_renewed_xml`,
      },
    });
    const detail = await transport.readMessage({ accountId: `acc_${HASH}`, serverMid: 'm_202_xml' });
    assert.equal(detail.subject, 'XML Recovered');
    assert.deepEqual(stats(), { silentCalls: 1, readCalls: 2, pingCalls: 1 });
  }

  // D. Negative guardrail: real server HTTP 500 on readMessage.jsp while session IS alive -> canonical ping returns S_OK -> throws TRANSPORT_UNAVAILABLE with zero silent renewals and session stays alive.
  {
    const { transport, stats } = await runCase({
      readResponse: () => new Response('Server error for malformed message', { status: 500 }),
      pingResponse: () => new Response(JSON.stringify({ code: 'S_OK', var: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
      silentAuthResult: { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' },
    });
    await assert.rejects(
      () => transport.readMessage({ accountId: `acc_${HASH}`, serverMid: 'm_500_alive' }),
      (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
    );
    assert.deepEqual(stats(), { silentCalls: 0, readCalls: 1, pingCalls: 1 });
    assert.equal((await transport.ping({ accountId: `acc_${HASH}` })).status, 'alive');
  }
});

test('host-coremail: remote-deleted readMessage.jsp (S_PARTIAL_OK/404) and attachment download (FA_MAIL_NOT_FOUND/404) map to NOT_FOUND when session is alive', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-mail-notfound-'));
  try {
    const runReadCase = async ({ readResponse, pingResponse, silentAuthResult }) => {
      const creds = makeMemoryCredentials();
      const sessionStore = createMailSessionStore({ getCredentials: () => creds });
      let silentCalls = 0;
      let readCalls = 0;
      let pingCalls = 0;
      const ipcClient = {
        async authenticate({ mode }) {
          if (mode === 'interactive') {
            return {
              ok: true,
              sid: 'sid_nf_init',
              cookieString: 'Coremail.sid=sid_nf_init',
              auth: 'sid_nf_init',
              finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_nf_init`,
            };
          }
          silentCalls += 1;
          return silentAuthResult;
        },
        async abort() { return { ok: true }; },
        async clearPartition() {},
      };
      const transport = createHostCoremailTransport({
        config: { webmailUrl: BASE, emailDomain: 'corp.example' },
        sessionStore,
        ipcClient,
        fetchImpl: async (url) => {
          const parsed = new URL(String(url));
          const func = parsed.searchParams.get('func');
          if (parsed.pathname === '/coremail/s/json' && func === 'user:getAttrs') {
            return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (parsed.pathname === '/coremail/s/json' && func === 'mbox:listMessages') {
            pingCalls += 1;
            return pingResponse();
          }
          if (parsed.pathname === '/coremail/XT5/jsp/readMessage.jsp') {
            readCalls += 1;
            return readResponse();
          }
          if (parsed.pathname === '/coremail/mbox-data') {
            return new Response('<html>error</html>', { status: parsed.searchParams.get('mid') === 'm_404' ? 404 : 500 });
          }
          if (parsed.pathname === '/coremail/s' && func === 'mbox:getMessageData') {
            if (parsed.searchParams.get('mid') === 'm_404') {
              return new Response('error', { status: 500 });
            }
            return new Response('<?xml version="1.0"?><result><code>FA_MAIL_NOT_FOUND</code></result>', {
              status: 202,
              headers: { 'content-type': 'application/xml;charset=UTF-8' },
            });
          }
          return new Response('{}', { status: 404 });
        },
      });
      await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
      return { transport, stats: () => ({ silentCalls, readCalls, pingCalls }) };
    };

    // 1. readMessage.jsp 500 S_PARTIAL_OK + canonical ping alive -> NOT_FOUND (remoteNotFound: true), session stays alive.
    {
      const { transport, stats } = await runReadCase({
        readResponse: () => new Response(JSON.stringify({ result: 'error', errorCode: 'S_PARTIAL_OK' }), {
          status: 500,
          headers: { 'content-type': 'text/x-json;charset=UTF-8' },
        }),
        pingResponse: () => new Response(JSON.stringify({ code: 'S_OK', var: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
        silentAuthResult: { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' },
      });
      await assert.rejects(
        () => transport.readMessage({ accountId: `acc_${HASH}`, serverMid: 'm_gone_500' }),
        (err) => err?.code === 'NOT_FOUND' && err?.remoteNotFound === true,
      );
      assert.deepEqual(stats(), { silentCalls: 0, readCalls: 1, pingCalls: 1 });
    }

    // 2. readMessage.jsp 500 S_PARTIAL_OK + canonical ping api-rejected -> SESSION_EXPIRED (never misclassified as NOT_FOUND).
    {
      const { transport, stats } = await runReadCase({
        readResponse: () => new Response(JSON.stringify({ result: 'error', errorCode: 'S_PARTIAL_OK' }), {
          status: 500,
          headers: { 'content-type': 'text/x-json;charset=UTF-8' },
        }),
        pingResponse: () => new Response(JSON.stringify({ code: 'FA_INVALID_SESSION' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
        silentAuthResult: { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' },
      });
      await assert.rejects(
        () => transport.readMessage({ accountId: `acc_${HASH}`, serverMid: 'm_expired_500' }),
        (err) => err?.code === 'SESSION_EXPIRED',
      );
      assert.deepEqual(stats(), { silentCalls: 1, readCalls: 1, pingCalls: 1 });
    }

    // 3. downloadAttachmentToFile: mbox-data 500 -> ping alive -> getMessageData 202 FA_MAIL_NOT_FOUND -> NOT_FOUND.
    {
      const { transport } = await runReadCase({
        readResponse: () => new Response('{}', { status: 404 }),
        pingResponse: () => new Response(JSON.stringify({ code: 'S_OK', var: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
        silentAuthResult: { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' },
      });
      await assert.rejects(
        () => transport.downloadAttachmentToFile({
          accountId: `acc_${HASH}`,
          serverMid: 'm_gone_att',
          attachmentId: '3',
          destAccountDir: dir,
          relTempPath: '.tmp/nf1.part',
        }),
        (err) => err?.code === 'NOT_FOUND' && err?.remoteNotFound === true,
      );
      // 4. mbox-data 404 -> ping alive -> getMessageData opaque 500 -> TRANSPORT_UNAVAILABLE (must NOT false-lock as NOT_FOUND).
      await assert.rejects(
        () => transport.downloadAttachmentToFile({
          accountId: `acc_${HASH}`,
          serverMid: 'm_404',
          attachmentId: '3',
          destAccountDir: dir,
          relTempPath: '.tmp/nf2.part',
        }),
        (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
      );
    }

    // 5. HTTP 200 JSON with `errorCode: 'FA_MAIL_NOT_FOUND'` (without `code`) maps to NOT_FOUND,
    //    and active memorySession blocks cross-account performFileAction.
    {
      const creds = makeMemoryCredentials();
      const sessionStore = createMailSessionStore({ getCredentials: () => creds });
      const fileActionCalls = [];
      const ipcClient = {
        async authenticate() {
          return {
            ok: true,
            sid: 'sid_errcode',
            cookieString: 'Coremail.sid=sid_errcode',
            auth: 'sid_errcode',
            finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_errcode`,
          };
        },
        async abort() { return { ok: true }; },
        async clearPartition() {},
        async fileAction(req) {
          fileActionCalls.push(req);
          return { ok: true };
        },
      };
      const transport = createHostCoremailTransport({
        config: { webmailUrl: BASE, emailDomain: 'corp.example' },
        sessionStore,
        ipcClient,
        fetchImpl: async (url) => {
          const parsed = new URL(String(url));
          const func = parsed.searchParams.get('func');
          if (parsed.pathname === '/coremail/s/json' && func === 'user:getAttrs') {
            return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (parsed.pathname === '/coremail/s/json' && func === 'mbox:updateMessageInfos') {
            return new Response(JSON.stringify({ result: 'error', errorCode: 'FA_MAIL_NOT_FOUND' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (parsed.pathname === '/coremail/s/json' && func === 'mbox:getAllFolders') {
            return new Response(JSON.stringify({
              padding: 'x'.repeat(5000),
              errorCode: 'FA_MAIL_NOT_FOUND',
            }), {
              status: 500,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('{}', { status: 404 });
        },
      });
      // Local-first: performFileAction succeeds with validated `acc_<16-hex>` even BEFORE memorySession exists.
      const localOpen = await transport.performFileAction({
        accountId: `acc_${HASH}`,
        action: 'open',
        relPath: 'aabbccdd/file.pdf',
        suggestedName: 'file.pdf',
      });
      assert.equal(localOpen.ok, true);
      assert.equal(fileActionCalls.length, 1);
      assert.equal(fileActionCalls[0].accountHash, HASH);

      await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });

      // Cross-account performFileAction MUST be denied while memorySession belongs to HASH.
      const crossAcct = await transport.performFileAction({
        accountId: 'acc_bbbbbbbbbbbbbbbb',
        action: 'open',
        relPath: 'aabbccdd/file.pdf',
        suggestedName: 'file.pdf',
      });
      assert.equal(crossAcct.ok, false);
      assert.equal(crossAcct.code, 'FILE_UNAVAILABLE');
      assert.equal(fileActionCalls.length, 1);

      await assert.rejects(
        () => transport.updateReadState({ accountId: `acc_${HASH}`, serverMid: 'm_gone_200', isRead: true }),
        (err) => err?.code === 'NOT_FOUND' && err?.remoteNotFound === true,
      );

      // Non-200 JSON > 4 KB containing errorCode=FA_MAIL_NOT_FOUND must still map to NOT_FOUND.
      await assert.rejects(
        () => transport.syncFolders({ accountId: `acc_${HASH}` }),
        (err) => err?.code === 'NOT_FOUND' && err?.remoteNotFound === true,
      );
    }

    // 6. Electron ipcClient.streamDownload contract tests (202 XML, 200 JSON errorCode, 500->404, 404->503, 404->500 FA_MAIL_NOT_FOUND).
    {
      const creds = makeMemoryCredentials();
      const sessionStore = createMailSessionStore({ getCredentials: () => creds });
      let streamHandler = () => ({ ok: false, code: 'HTTP_UNAVAILABLE' });
      const ipcClient = {
        async authenticate() {
          return {
            ok: true,
            sid: 'sid_stream_nf',
            cookieString: 'Coremail.sid=sid_stream_nf',
            auth: 'sid_stream_nf',
            finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_stream_nf`,
          };
        },
        async abort() { return { ok: true }; },
        async clearPartition() {},
        async streamDownload(req) {
          return streamHandler(req);
        },
      };
      const transport = createHostCoremailTransport({
        config: { webmailUrl: BASE, emailDomain: 'corp.example' },
        sessionStore,
        ipcClient,
        fetchImpl: async (url) => {
          const parsed = new URL(String(url));
          const func = parsed.searchParams.get('func');
          if (parsed.pathname === '/coremail/s/json' && func === 'user:getAttrs') {
            return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (parsed.pathname === '/coremail/s/json' && func === 'mbox:listMessages') {
            return new Response(JSON.stringify({ code: 'S_OK', var: [] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('{}', { status: 404 });
        },
      });
      await transport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });

      // (a) 202 XML FA_MAIL_NOT_FOUND -> NOT_FOUND.
      streamHandler = () => ({
        ok: true,
        status: 202,
        streamed: false,
        headers: { 'content-type': 'application/xml;charset=UTF-8' },
        bodyText: '<result><code>FA_MAIL_NOT_FOUND</code></result>',
      });
      await assert.rejects(
        () => transport.downloadAttachmentToFile({ accountId: `acc_${HASH}`, serverMid: 'm_s1', attachmentId: '1', destAccountDir: dir, relTempPath: '.tmp/s1.part' }),
        (err) => err?.code === 'NOT_FOUND' && err?.remoteNotFound === true,
      );

      // (b) 200 JSON {"result":"error","errorCode":"FA_MAIL_NOT_FOUND"} -> NOT_FOUND & temp file removed.
      const temp200 = join(dir, '.tmp', 's2.part');
      const errJsonBuf = Buffer.from(JSON.stringify({ result: 'error', errorCode: 'FA_MAIL_NOT_FOUND' }));
      streamHandler = () => {
        mkdirSync(join(dir, '.tmp'), { recursive: true });
        writeFileSync(temp200, errJsonBuf);
        return {
          ok: true,
          status: 200,
          streamed: true,
          byteSize: errJsonBuf.byteLength,
          sha256: 'sha256:fake',
          headers: { 'content-type': 'application/json' },
          headBase64: errJsonBuf.toString('base64'),
        };
      };
      await assert.rejects(
        () => transport.downloadAttachmentToFile({ accountId: `acc_${HASH}`, serverMid: 'm_s2', attachmentId: '1', destAccountDir: dir, relTempPath: '.tmp/s2.part' }),
        (err) => err?.code === 'NOT_FOUND' && err?.remoteNotFound === true,
      );
      assert.equal(existsSync(temp200), false, 'HTTP 200 JSON error body temp file must be deleted');

      // (c) mbox-data 500 -> ping alive -> getMessageData 404 -> NOT_FOUND.
      streamHandler = (req) => ({
        ok: true,
        status: req.url.includes('getMessageData') ? 404 : 500,
        streamed: false,
        headers: { 'content-type': 'text/html' },
        bodyText: 'error',
      });
      await assert.rejects(
        () => transport.downloadAttachmentToFile({ accountId: `acc_${HASH}`, serverMid: 'm_s3', attachmentId: '1', destAccountDir: dir, relTempPath: '.tmp/s3.part' }),
        (err) => err?.code === 'NOT_FOUND' && err?.remoteNotFound === true,
      );

      // (d) mbox-data 404 -> ping alive -> getMessageData 503 -> TRANSPORT_UNAVAILABLE (no false lockout).
      streamHandler = (req) => ({
        ok: true,
        status: req.url.includes('getMessageData') ? 503 : 404,
        streamed: false,
        headers: { 'content-type': 'text/html' },
        bodyText: 'busy',
      });
      await assert.rejects(
        () => transport.downloadAttachmentToFile({ accountId: `acc_${HASH}`, serverMid: 'm_s4', attachmentId: '1', destAccountDir: dir, relTempPath: '.tmp/s4.part' }),
        (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
      );

      // (e) mbox-data 404 -> ping alive -> getMessageData 500 containing FA_MAIL_NOT_FOUND -> NOT_FOUND.
      streamHandler = (req) => ({
        ok: true,
        status: req.url.includes('getMessageData') ? 500 : 404,
        streamed: false,
        headers: { 'content-type': 'application/json' },
        bodyText: req.url.includes('getMessageData') ? '{"errorCode":"FA_MAIL_NOT_FOUND"}' : 'missing',
      });
      await assert.rejects(
        () => transport.downloadAttachmentToFile({ accountId: `acc_${HASH}`, serverMid: 'm_s5', attachmentId: '1', destAccountDir: dir, relTempPath: '.tmp/s5.part' }),
        (err) => err?.code === 'NOT_FOUND' && err?.remoteNotFound === true,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('host-coremail regression: OOXML/SVG/XML/JSON attachments download cleanly while Coremail XML/JSON errors still fail and transient errors retry/fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fmail-ooxml-'));
  const pkZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x64, 0x6f, 0x63, 0x78]);
  try {
    const creds = makeMemoryCredentials();
    const sessionStore = createMailSessionStore({ getCredentials: () => creds });
    let mboxCalls = 0;
    let fallbackCalls = 0;
    let ipcStreamHandler = null;
    const ipcClient = {
      async authenticate() {
        return {
          ok: true,
          sid: 'sid_ooxml',
          cookieString: 'Coremail.sid=sid_ooxml',
          auth: 'sid_ooxml',
          finalUrl: `${BASE}/coremail/XT5/index.jsp?sid=sid_ooxml`,
        };
      },
      async abort() { return { ok: true }; },
      async clearPartition() {},
      async streamDownload(req) {
        return ipcStreamHandler(req);
      },
    };

    // 1. IPC streamDownload path: OOXML (.docx/.xlsx/.pptx), SVG, XML with RFC 5987 filename*, user JSON.
    const ipcTransport = createHostCoremailTransport({
      config: { webmailUrl: BASE, emailDomain: 'corp.example' },
      sessionStore,
      ipcClient,
      downloadRetryDelaysMs: [5, 5],
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        if (func === 'user:getAttrs') {
          return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (func === 'mbox:listMessages') {
          return new Response(JSON.stringify({ code: 'S_OK', var: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await ipcTransport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });

    const validSamples = [
      { id: 'docx', ct: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', cd: "attachment; filename*=UTF-8''%E5%91%A8%E6%8A%A5.docx", data: pkZip },
      { id: 'xlsx', ct: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', cd: 'attachment; filename="sheet.xlsx"', data: pkZip },
      { id: 'pptx', ct: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', cd: 'attachment; filename="deck.pptx"', data: pkZip },
      { id: 'svg', ct: 'image/svg+xml', cd: 'inline; filename="chart.svg"', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') },
      { id: 'xml', ct: 'application/xml; charset=utf-8', cd: "attachment; filename*=UTF-8''%E9%85%8D%E7%BD%AE.xml", data: Buffer.from('<config><item>ok</item></config>') },
      { id: 'json', ct: 'application/json', cd: '', data: Buffer.from('{"code":"001","status":"active"}') },
    ];
    for (const sample of validSamples) {
      ipcStreamHandler = () => ({
        ok: true,
        status: 200,
        streamed: true,
        headers: { 'content-type': sample.ct, ...(sample.cd ? { 'content-disposition': sample.cd } : {}) },
        byteSize: sample.data.length,
        sha256: `sha256:${'a'.repeat(64)}`,
        headBase64: sample.data.toString('base64'),
      });
      const out = await ipcTransport.downloadAttachmentToFile({
        accountId: `acc_${HASH}`,
        serverMid: 'm_ooxml',
        attachmentId: sample.id,
        destAccountDir: dir,
        relTempPath: `.tmp/${sample.id}.part`,
      });
      assert.equal(out.byteSize, sample.data.length, `${sample.id} must download intact via IPC`);
      assert.deepEqual(out.headBuffer, sample.data, `${sample.id} magic bytes preserved`);
    }

    // Coremail 200 text/xml error envelope without attachment disposition MUST still be rejected.
    ipcStreamHandler = () => ({
      ok: true,
      status: 200,
      streamed: true,
      headers: { 'content-type': 'text/xml;charset=UTF-8' },
      byteSize: 48,
      sha256: `sha256:${'b'.repeat(64)}`,
      headBase64: Buffer.from('<result><code>FA_MAIL_NOT_FOUND</code></result>').toString('base64'),
    });
    await assert.rejects(
      () => ipcTransport.downloadAttachmentToFile({ accountId: `acc_${HASH}`, serverMid: 'm_xml_err', attachmentId: '9', destAccountDir: dir, relTempPath: '.tmp/xerr.part' }),
      (err) => err?.code === 'NOT_FOUND',
    );

    // Coremail text/x-json error MUST fail immediately without pointless retries.
    let jsonErrCalls = 0;
    ipcStreamHandler = () => {
      jsonErrCalls += 1;
      return {
        ok: true,
        status: 200,
        streamed: true,
        headers: { 'content-type': 'text/x-json;charset=UTF-8' },
        byteSize: 21,
        sha256: `sha256:${'c'.repeat(64)}`,
        headBase64: Buffer.from('{"code":"FA_UNKNOWN"}').toString('base64'),
      };
    };
    await assert.rejects(
      () => ipcTransport.downloadAttachmentToFile({ accountId: `acc_${HASH}`, serverMid: 'm_jerr', attachmentId: '10', destAccountDir: dir, relTempPath: '.tmp/jerr.part' }),
      (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
    );
    assert.equal(jsonErrCalls, 1, 'non-retryable JSON error must not retry');

    // Transient 502 on mbox-data falls back to getMessageData on same session and succeeds.
    mboxCalls = 0;
    fallbackCalls = 0;
    ipcStreamHandler = (req) => {
      if (req.url.includes('/coremail/mbox-data')) {
        mboxCalls += 1;
        return { ok: true, status: 502, streamed: false, headers: { 'content-type': 'text/html' }, bodyText: 'bad gateway' };
      }
      fallbackCalls += 1;
      return {
        ok: true,
        status: 200,
        streamed: true,
        headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
        byteSize: pkZip.length,
        sha256: `sha256:${'d'.repeat(64)}`,
        headBase64: pkZip.toString('base64'),
      };
    };
    const recovered = await ipcTransport.downloadAttachmentToFile({
      accountId: `acc_${HASH}`,
      serverMid: 'm_502',
      attachmentId: '11',
      destAccountDir: dir,
      relTempPath: '.tmp/r502.part',
    });
    assert.equal(recovered.byteSize, pkZip.length);
    assert.equal(mboxCalls, 1);
    assert.equal(fallbackCalls, 1);

    // Repeated transient HTTP_NETWORK_ERROR retries up to retryDelays length and recovers on 3rd attempt.
    let netAttempt = 0;
    ipcStreamHandler = () => {
      netAttempt += 1;
      if (netAttempt <= 4) return { ok: false, code: 'HTTP_NETWORK_ERROR' };
      return {
        ok: true,
        status: 200,
        streamed: true,
        headers: { 'content-type': 'application/pdf' },
        byteSize: 4,
        sha256: `sha256:${'e'.repeat(64)}`,
        headBase64: Buffer.from('%PDF').toString('base64'),
      };
    };
    const retried = await ipcTransport.downloadAttachmentToFile({
      accountId: `acc_${HASH}`,
      serverMid: 'm_net',
      attachmentId: '12',
      destAccountDir: dir,
      relTempPath: '.tmp/net.part',
    });
    assert.equal(retried.byteSize, 4);
    assert.ok(netAttempt === 5, `expected 2 failed rounds (mbox+fallback each) + 1 success, got ${netAttempt}`);

    // AbortSignal cancels backoff wait immediately.
    let abortAttempt = 0;
    const slowAbortTransport = createHostCoremailTransport({
      config: { webmailUrl: BASE, emailDomain: 'corp.example' },
      sessionStore,
      ipcClient: {
        ...ipcClient,
        async streamDownload() {
          abortAttempt += 1;
          return { ok: false, code: 'HTTP_NETWORK_ERROR' };
        },
      },
      downloadRetryDelaysMs: [5000],
      fetchImpl: async (url) => {
        const func = new URL(String(url)).searchParams.get('func');
        if (func === 'user:getAttrs') {
          return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await slowAbortTransport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const t0 = Date.now();
    await assert.rejects(
      () => slowAbortTransport.downloadAttachmentToFile({
        accountId: `acc_${HASH}`,
        serverMid: 'm_abort',
        attachmentId: '13',
        destAccountDir: dir,
        relTempPath: '.tmp/abort.part',
        signal: ac.signal,
      }),
      (err) => err?.code === 'HTTP_ABORTED' || err?.name === 'AbortError',
    );
    assert.ok(Date.now() - t0 < 1000, 'abort must cancel retry sleep immediately');
    assert.equal(abortAttempt, 2, 'only initial mbox+fallback before abort');

    // 2. Node fetchImpl path: OOXML .docx downloads cleanly via streaming fallback too.
    const nodeTransport = createHostCoremailTransport({
      config: { webmailUrl: BASE, emailDomain: 'corp.example' },
      sessionStore,
      ipcClient: {
        authenticate: ipcClient.authenticate,
        abort: ipcClient.abort,
        clearPartition: ipcClient.clearPartition,
      },
      downloadRetryDelaysMs: [5],
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        const func = parsed.searchParams.get('func');
        if (func === 'user:getAttrs') {
          return new Response(JSON.stringify({ code: 'S_OK', var: { email: addr('owner') } }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (parsed.pathname === '/coremail/mbox-data') {
          return new Response(pkZip, {
            status: 200,
            headers: {
              'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'content-disposition': "attachment; filename*=UTF-8''%E5%91%A8%E6%8A%A5.docx",
            },
          });
        }
        return new Response('{}', { status: 404 });
      },
    });
    await nodeTransport.startInteractiveAuth({ accountHash: HASH, canonicalEmail: addr('owner') });
    const nodeDocx = await downloadToBuffer(nodeTransport, { accountId: `acc_${HASH}`, serverMid: 'm_nd', attachmentId: 'docx' });
    assert.deepEqual(nodeDocx.buffer, pkZip);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
