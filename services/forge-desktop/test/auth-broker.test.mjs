import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createAuthBroker, importSessionToBackend } from '../src/auth-broker.mjs';

const HTTP_SCHEME = ['http', '://'].join('');
const HTTPS_SCHEME = ['https', '://'].join('');
const COREMAIL_ORIGIN = `${HTTPS_SCHEME}mail.corp.example`;

function createMockServerFactory({ port = 41234 } = {}) {
  let requestListener = null;
  const server = new EventEmitter();
  let listeningAddress = null;
  let closed = false;

  server.listen = (...args) => {
    const cb = args.find((a) => typeof a === 'function');
    if (typeof args[0] === 'number') {
      listeningAddress = { address: '127.0.0.1', port };
    } else {
      listeningAddress = args[0];
    }
    queueMicrotask(() => cb?.());
    return server;
  };
  server.address = () => listeningAddress;
  server.close = (cb) => {
    closed = true;
    queueMicrotask(() => cb?.());
  };

  return {
    createServerFn: (listener) => {
      requestListener = listener;
      return server;
    },
    isClosed: () => closed,
    async dispatch({ method = 'POST', url = '/internal/coremail-auth', headers = {}, body = null }) {
      const req = new EventEmitter();
      req.method = method;
      req.url = url;
      req.headers = headers;
      req.destroy = () => {};

      let statusCode = 0;
      let responseHeaders = {};
      const chunks = [];
      let endedResolve;
      const ended = new Promise((resolve) => {
        endedResolve = resolve;
      });

      const res = {
        headersSent: false,
        writeHead(code, hdrs = {}) {
          statusCode = code;
          responseHeaders = hdrs;
          this.headersSent = true;
        },
        end(chunk) {
          if (chunk !== undefined && chunk !== null) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          }
          endedResolve();
        },
      };

      requestListener(req, res);
      queueMicrotask(() => {
        if (body !== null) {
          const raw = typeof body === 'string' ? body : JSON.stringify(body);
          req.emit('data', Buffer.from(raw));
        }
        req.emit('end');
      });

      await ended;
      const rawBody = Buffer.concat(chunks).toString('utf8');
      return {
        status: statusCode,
        headers: responseHeaders,
        body: rawBody ? JSON.parse(rawBody) : null,
      };
    },
  };
}

const ALICE_EMAIL = ['alice', 'corp.example'].join('@');

test('createAuthBroker loopback enforces Host, token, suspended state, and error status mapping', async () => {
  let suspended = false;
  let nextOutcome = {
    ok: true,
    sid: 'SID_ABC',
    cookieString: 'Coremail.sid=SID_ABC',
    auth: { 'Coremail.sid': 'SID_ABC', Coremail: 'COREMAIL_VAL' },
    finalUrl: `${COREMAIL_ORIGIN}/coremail/XT5/index.jsp?sid=SID_ABC`,
    extractedAccount: ALICE_EMAIL,
  };
  const calls = [];
  const mockHttp = createMockServerFactory({ port: 45123 });

  const broker = createAuthBroker({
    transport: 'loopback',
    brokerToken: 'secret-broker-token-123',
    createServerFn: mockHttp.createServerFn,
    isSuspended: () => suspended,
    getRuntimeConfig: () => ({
      coremailUrl: COREMAIL_ORIGIN,
      accountHash: 'acc-hash-1',
      accountHint: ALICE_EMAIL,
    }),
    coremailLogin: {
      async open(opts) {
        calls.push(opts);
        return nextOutcome;
      },
    },
  });

  const info = await broker.start();
  assert.equal(info.transport, 'loopback-http');
  assert.equal(info.brokerUrl, `${HTTP_SCHEME}127.0.0.1:45123`);
  assert.equal(info.address.port, 45123);

  try {
    // 404 on wrong path or method
    const wrongPath = await mockHttp.dispatch({
      url: '/other',
      method: 'GET',
      headers: { host: '127.0.0.1:45123', 'x-coremail-auth-broker-token': 'secret-broker-token-123' },
    });
    assert.equal(wrongPath.status, 404);

    // 403 on Host mismatch
    const badHost = await mockHttp.dispatch({
      headers: {
        host: 'evil.example:9999',
        'x-coremail-auth-broker-token': 'secret-broker-token-123',
      },
      body: { mode: 'silent' },
    });
    assert.equal(badHost.status, 403);
    assert.equal(badHost.body.code, 'HOST_MISMATCH');

    // 401 on invalid token
    const badToken = await mockHttp.dispatch({
      headers: { host: '127.0.0.1:45123', 'x-coremail-auth-broker-token': 'wrong-token' },
      body: { mode: 'silent' },
    });
    assert.equal(badToken.status, 401);
    assert.equal(badToken.body.code, 'AUTH_BROKER_UNAUTHORIZED');

    // 503 when suspended
    suspended = true;
    const susp = await mockHttp.dispatch({
      headers: {
        host: '127.0.0.1:45123',
        'content-type': 'application/json',
        'x-coremail-auth-broker-token': 'secret-broker-token-123',
      },
      body: { mode: 'silent', requestId: 'req-susp' },
    });
    assert.equal(susp.status, 503);
    assert.equal(susp.body.code, 'AUTH_SUSPENDED');
    suspended = false;

    // 200 success
    const ok = await mockHttp.dispatch({
      headers: {
        host: '127.0.0.1:45123',
        'content-type': 'application/json',
        'x-coremail-auth-broker-token': 'secret-broker-token-123',
      },
      body: { mode: 'interactive', requestId: 'req-1' },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    assert.equal(ok.body.sid, 'SID_ABC');
    assert.equal(ok.body.extractedAccount, ALICE_EMAIL);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].mode, 'interactive');

    // Error status mappings
    for (const [code, expectedStatus] of [
      ['AUTH_INTERACTIVE_REQUIRED', 409],
      ['AUTH_CANCELLED', 499],
      ['AUTH_TIMEOUT', 504],
      ['AUTH_NETWORK_UNREACHABLE', 503],
    ]) {
      nextOutcome = { ok: false, code };
      const res = await mockHttp.dispatch({
        headers: {
          host: '127.0.0.1:45123',
          'content-type': 'application/json',
          'x-coremail-auth-broker-token': 'secret-broker-token-123',
        },
        body: { mode: 'silent' },
      });
      assert.equal(res.status, expectedStatus);
      assert.equal(res.body.code, code);
    }
  } finally {
    await broker.stop();
    assert.equal(mockHttp.isClosed(), true);
  }
});

test('createAuthBroker UDS transport prepares directory, handles requests, and cleans up on stop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hf-auth-broker-'));
  const socketPath = join(dir, 'nested', 'broker.sock');
  const mockHttp = createMockServerFactory();

  const broker = createAuthBroker({
    transport: 'uds',
    socketPath,
    brokerToken: 'uds-token-xyz',
    createServerFn: mockHttp.createServerFn,
    getRuntimeConfig: () => ({ coremailUrl: COREMAIL_ORIGIN }),
    coremailLogin: {
      async open() {
        return {
          ok: true,
          sid: 'SID_UDS',
          cookieString: 'Coremail.sid=SID_UDS',
          auth: { 'Coremail.sid': 'SID_UDS' },
          finalUrl: COREMAIL_ORIGIN,
        };
      },
    },
  });

  try {
    const info = await broker.start();
    assert.equal(info.transport, 'uds');
    assert.equal(info.socketPath, socketPath);
    assert.equal(info.address, socketPath);

    const res = await mockHttp.dispatch({
      headers: {
        'content-type': 'application/json',
        'x-coremail-auth-broker-token': 'uds-token-xyz',
      },
      body: { mode: 'silent' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.sid, 'SID_UDS');
  } finally {
    await broker.stop();
    assert.equal(mockHttp.isClosed(), true);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('importSessionToBackend sends x-coremail-session-import-token to /api/auth/session-import', async () => {
  const captured = [];
  const fakeFetch = async (url, init) => {
    captured.push({ url, init });
    return {
      ok: true,
      status: 200,
      async json() {
        return { ok: true, accountHash: 'acc-1' };
      },
    };
  };

  const origin = `${HTTP_SCHEME}127.0.0.1:30810`;
  const result = await importSessionToBackend({
    origin,
    sessionImportToken: 'import-secret-123',
    payload: { sid: 'SID_1', cookieString: 'Coremail.sid=SID_1', extractedAccount: ALICE_EMAIL },
    fetchFn: fakeFetch,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, `${origin}/api/auth/session-import`);
  assert.equal(captured[0].init.headers['x-coremail-session-import-token'], 'import-secret-123');
  assert.equal(JSON.parse(captured[0].init.body).verifiedAccount, ALICE_EMAIL);
});

test('createAuthBroker rejects unknown transport values fail-closed', () => {
  assert.throws(
    () => createAuthBroker({
      transport: 'websocket',
      coremailLogin: { async open() { return { ok: false }; } },
    }),
    (err) => err instanceof TypeError && err.code === 'INVALID_AUTH_BROKER_TRANSPORT',
  );
});

test("createAuthBroker leaves server unset when listen fails so start() can retry", async () => {
  let attempt = 0;
  const broker = createAuthBroker({
    transport: "loopback",
    createServerFn: () => {
      const s = new EventEmitter();
      s.listen = (_port, _host, cb) => {
        attempt += 1;
        if (attempt === 1) {
          queueMicrotask(() => s.emit("error", new Error("EADDRINUSE")));
        } else {
          queueMicrotask(() => cb?.());
        }
        return s;
      };
      s.address = () => ({ address: "127.0.0.1", port: 49999 });
      s.close = (cb) => queueMicrotask(() => cb?.());
      return s;
    },
    coremailLogin: { async open() { return { ok: false }; } },
  });
  await assert.rejects(() => broker.start(), /EADDRINUSE/);
  const info = await broker.start();
  assert.equal(info.transport, "loopback-http");
  assert.equal(info.address.port, 49999);
  await broker.stop();
});

test('createAuthBroker falls back to validated body.coremailUrl and rejects invalid body.coremailUrl', async () => {
  const calls = [];
  const mockHttp = createMockServerFactory({ port: 45200 });
  const broker = createAuthBroker({
    transport: 'loopback',
    brokerToken: 'tok-fallback',
    createServerFn: mockHttp.createServerFn,
    getRuntimeConfig: () => ({}),
    coremailLogin: {
      async open(opts) {
        calls.push(opts);
        return {
          ok: true,
          sid: 'SID_BODY',
          cookieString: 'Coremail.sid=SID_BODY',
          auth: null,
          finalUrl: opts.coremailUrl,
        };
      },
    },
  });

  await broker.start();
  try {
    const missing = await mockHttp.dispatch({
      headers: {
        host: '127.0.0.1:45200',
        'content-type': 'application/json',
        'x-coremail-auth-broker-token': 'tok-fallback',
      },
      body: { mode: 'silent', coremailUrl: 'javascript:alert(1)' },
    });
    assert.equal(missing.status, 503);
    assert.equal(missing.body.code, 'COREMAIL_URL_UNAVAILABLE');

    const ok = await mockHttp.dispatch({
      headers: {
        host: '127.0.0.1:45200',
        'content-type': 'application/json',
        'x-coremail-auth-broker-token': 'tok-fallback',
      },
      body: {
        mode: 'silent',
        coremailUrl: `${COREMAIL_ORIGIN}/coremail/`,
        accountHash: 'deadbeef9988',
        sessionKeyPresent: false,
      },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.sid, 'SID_BODY');
    assert.equal(calls[0].coremailUrl, `${COREMAIL_ORIGIN}/coremail/`);
    assert.equal(calls[0].accountHash, 'deadbeef9988');
    assert.equal(calls[0].sessionKeyPresent, false);
  } finally {
    await broker.stop();
  }
});

test('createAuthBroker writes instance-lock.json, serves /control/attach-info, and blocks cross-origin coremailUrl', async () => {
  const lockDir = mkdtempSync(join(tmpdir(), 'heluo-auth-lock-'));
  const mockHttp = createMockServerFactory({ port: 45201 });
  const broker = createAuthBroker({
    transport: 'loopback',
    brokerToken: 'tok-main',
    controlToken: 'ctrl-secret-123',
    instanceLockDir: lockDir,
    createServerFn: mockHttp.createServerFn,
    getRuntimeConfig: () => ({ coremailUrl: `${COREMAIL_ORIGIN}/coremail/` }),
    coremailLogin: { async open() { return { ok: false, code: 'AUTH_CANCELLED' }; } },
  });

  try {
    await broker.start();
    const lockPath = join(lockDir, 'instance-lock.json');
    assert.equal(existsSync(lockPath), true);
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    assert.equal(lock.schema_version, 2);
    assert.equal(lock.holder, 'xiaoyuan-work');
    assert.equal(lock.controlToken, 'ctrl-secret-123');
    assert.deepEqual(lock.controlSocketPath, { port: 45201 });

    // Unauthorized attach-info fails closed
    const badCtrl = await mockHttp.dispatch({
      url: '/control/attach-info',
      headers: { host: '127.0.0.1:45201', 'x-coremail-control-token': 'wrong' },
    });
    assert.equal(badCtrl.status, 401);

    // Valid attach-info returns authBroker info without leaking controlToken
    const okCtrl = await mockHttp.dispatch({
      url: '/control/attach-info',
      headers: { host: '127.0.0.1:45201', 'x-coremail-control-token': 'ctrl-secret-123' },
    });
    assert.equal(okCtrl.status, 200);
    assert.equal(okCtrl.body.ok, true);
    assert.equal(okCtrl.body.holder, 'xiaoyuan-work');
    assert.equal(okCtrl.body.authBroker.brokerToken, 'tok-main');
    assert.equal(okCtrl.body.authBroker.controlToken, undefined);

    // Mismatched body.coremailUrl origin fails closed with 403
    const mismatch = await mockHttp.dispatch({
      headers: {
        host: '127.0.0.1:45201',
        'content-type': 'application/json',
        'x-coremail-auth-broker-token': 'tok-main',
      },
      body: { mode: 'interactive', coremailUrl: 'https://evil.example/coremail/' },
    });
    assert.equal(mismatch.status, 403);
    assert.equal(mismatch.body.code, 'COREMAIL_ORIGIN_MISMATCH');

    await broker.stop();
    assert.equal(existsSync(lockPath), false);
  } finally {
    await broker.stop().catch(() => {});
    rmSync(lockDir, { recursive: true, force: true });
  }
});
