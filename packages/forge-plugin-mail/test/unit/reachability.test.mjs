import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createReachabilityMonitor,
  normalizeWebmailProbeOrigin,
  probeWebmailReachability,
} from '../../src/reachability.mjs';
import { apply } from '../../src/index.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';
import {
  probeMailReachability,
  readMailWebmailOrigin,
} from '../../../../scripts/init-enterprise-plugin.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const MAIL_ORIGIN = ['https:', '', 'mail.corp.test'].join('/');
const IAM_ISSUER = ['https:', '', 'iam.corp.test'].join('/');
const LOCAL_ORIGIN = ['http:', '', '127.0.0.1:4100'].join('/');
const ALICE_EMAIL = ['alice', 'corp.test'].join('@');

function invoke(handler, method, path, body = undefined) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []);
  req.method = method;
  req.url = `/mail/v1${path}`;
  req.headers = {
    host: '127.0.0.1:4100',
    ...(method !== 'GET' && method !== 'HEAD'
      ? {
          origin: LOCAL_ORIGIN,
          'content-type': 'application/json',
          'x-heluo-mail': '1',
        }
      : {}),
  };
  let status = 200;
  let rawBody = '';
  const res = {
    writeHead(code) { status = code; },
    end(chunk = '') { rawBody += String(chunk); },
  };
  return Promise.resolve(handler(req, res)).then(() => ({
    status,
    body: rawBody ? JSON.parse(rawBody) : null,
  }));
}

test('normalizeWebmailProbeOrigin enforces https without credentials and extracts origin', () => {
  assert.equal(normalizeWebmailProbeOrigin(`${MAIL_ORIGIN}/coremail/index.jsp`), MAIL_ORIGIN);
  assert.equal(normalizeWebmailProbeOrigin(['http:', '', 'mail.corp.test'].join('/')), null);
  assert.equal(normalizeWebmailProbeOrigin(''), null);
  assert.equal(normalizeWebmailProbeOrigin(null), null);
  assert.equal(normalizeWebmailProbeOrigin(['https:', '', ['user:pass', 'mail.corp.test'].join('@')].join('/')), null);
});

test('probeWebmailReachability treats any HTTP 1xx-5xx as reachable and errors as unreachable', async () => {
  let cancelled = false;
  let capturedInit = null;
  let capturedUrl = null;
  const ok = await probeWebmailReachability(`${MAIL_ORIGIN}/login`, {
    fetchImpl: async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return {
        status: 302,
        body: { cancel: async () => { cancelled = true; } },
      };
    },
  });
  assert.equal(ok.reachable, true);
  assert.equal(ok.reason, 'ok');
  assert.equal(capturedUrl, `${MAIL_ORIGIN}/`);
  assert.equal(capturedInit.method, 'GET');
  assert.equal(capturedInit.redirect, 'manual');
  assert.equal(capturedInit.credentials, 'omit');
  assert.equal(cancelled, true);

  const failed = await probeWebmailReachability(MAIL_ORIGIN, {
    fetchImpl: async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { cause: { code: 'ENOTFOUND' } });
    },
  });
  assert.deepEqual(failed, { reachable: false, reason: 'unreachable' });

  const missing = await probeWebmailReachability(null, { fetchImpl: async () => { throw new Error('should not call'); } });
  assert.deepEqual(missing, { reachable: false, reason: 'config-missing' });
});

test('createReachabilityMonitor is lazy, caches by TTL, deduplicates single-flight, and honors force refresh', async () => {
  let now = 1000;
  let calls = 0;
  let reachable = false;
  const monitor = createReachabilityMonitor({
    getWebmailUrl: () => MAIL_ORIGIN,
    probe: async () => {
      calls += 1;
      return { reachable, reason: reachable ? 'ok' : 'unreachable' };
    },
    reachableTtlMs: 60_000,
    unreachableTtlMs: 15_000,
    clock: () => now,
  });

  assert.equal(calls, 0, 'must not probe synchronously on construction');
  assert.equal(monitor.getCached(), null);

  const [a, b] = await Promise.all([monitor.check(), monitor.check()]);
  assert.equal(calls, 1, 'concurrent checks share one single-flight probe');
  assert.equal(a.visible, false);
  assert.equal(b.visible, false);

  // Within TTL -> cached.
  now += 5000;
  const c = await monitor.check();
  assert.equal(calls, 1);
  assert.equal(c.visible, false);

  // Force refresh flips to visible.
  reachable = true;
  const d = await monitor.check({ force: true });
  assert.equal(calls, 2);
  assert.equal(d.visible, true);
  assert.equal(d.reachable, true);
});

test('Host /availability works without IAM, /bootstrap exposes visibility, and /auth/start blocks when unreachable', async () => {
  let reachable = false;
  let signedIn = false;
  const connection = { admit: () => ({ peer: { principal: { kind: 'owner' } } }) };
  const ctx = {
    iam: {
      getSession: () => (signedIn
        ? { status: 'ready', signedIn: true, accessExpiresAt: Date.now() + 60_000, principal: { issuer: IAM_ISSUER, subject: 'emp-r' } }
        : { status: 'signed-out', signedIn: false }),
      getIdentityProfile: () => ({ email: ALICE_EMAIL }),
    },
    inject(deps, cb) {
      if (deps.includes('connection') && deps.includes('connection:authentication')) {
        cb({ connection, 'connection:authentication': {} });
      }
    },
    on() {},
    effect() {},
  };
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-26T08:00:00.000Z' });
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    mail: { webmailUrl: MAIL_ORIGIN, emailDomain: 'corp.test' },
    transport,
    probeReachability: async () => ({ reachable, reason: reachable ? 'ok' : 'unreachable' }),
  });

  try {
    // Pre-IAM-login availability check must succeed and report invisible when unreachable.
    const avail0 = await invoke(mounted.handler, 'GET', '/availability');
    assert.equal(avail0.status, 200);
    assert.deepEqual(avail0.body, { visible: false, reachable: false, reason: 'unreachable' });

    // Signed-in user still blocked from starting Coremail login when unreachable.
    signedIn = true;
    const boot0 = await invoke(mounted.handler, 'GET', '/bootstrap');
    assert.equal(boot0.status, 200);
    assert.equal(boot0.body.visible, false);
    assert.deepEqual(boot0.body.reachability, { reachable: false, reason: 'unreachable' });

    const authBlocked = await invoke(mounted.handler, 'POST', '/auth/start', {});
    assert.equal(authBlocked.status, 503);
    assert.equal(authBlocked.body.error.code, 'TRANSPORT_UNAVAILABLE');

    // Once webmail becomes reachable, refresh=1 flips visibility to true and allows auth.
    reachable = true;
    const avail1 = await invoke(mounted.handler, 'GET', '/availability?refresh=1');
    assert.equal(avail1.status, 200);
    assert.deepEqual(avail1.body, { visible: true, reachable: true, reason: 'ok' });

    const authOk = await invoke(mounted.handler, 'POST', '/auth/start', {});
    assert.equal(authOk.status, 202);
  } finally {
    mounted.teardown();
  }
});

test('Installer readMailWebmailOrigin & probeMailReachability enforce https and fail-closed verdicts', async () => {
  const origin = readMailWebmailOrigin('/nonexistent', {
    value: { config: { mail: { webmailUrl: `${MAIL_ORIGIN}/coremail` } }, install: {} },
  });
  assert.equal(origin, MAIL_ORIGIN);
  assert.equal(readMailWebmailOrigin('/nonexistent', { value: { config: {}, install: {} } }), null);

  const ok = await probeMailReachability(origin, {
    fetchImpl: async () => ({ status: 200, body: { cancel: async () => {} } }),
  });
  assert.deepEqual(ok, { reachable: true, verdict: 'http-200' });

  const fail = await probeMailReachability(origin, {
    fetchImpl: async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); },
  });
  assert.deepEqual(fail, { reachable: false, verdict: 'timeout' });
});

test('Client entry gates all UI slots on /availability before mounting sidebar, main, or settings', () => {
  const clientTs = readFileSync(join(PKG_ROOT, 'src/client.ts'), 'utf8');
  assert.ok(clientTs.includes("'/availability'"), 'client must query /availability');
  assert.ok(clientTs.includes('mountSlots()'), 'client must defer slot mounting until reachable');
  assert.ok(clientTs.includes('unmountSlots()'), 'client must dispose slots when unreachable');
});
