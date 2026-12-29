import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import {
  COREMAIL_HTTP_CODES,
  createMailProbeFetch,
  executeCoremailHttpRequest,
} from '../src/coremail-http-proxy.mjs';

const BASE = 'https://mail.corp.example';

function createMockNet(onRequest) {
  const calls = [];
  const netModule = {
    request(options) {
      const req = new EventEmitter();
      req.headers = {};
      req.written = [];
      req.aborted = false;
      req.ended = false;
      req.setHeader = (key, value) => {
        req.headers[key] = value;
      };
      req.write = (chunk) => {
        req.written.push(String(chunk));
      };
      req.abort = () => {
        if (req.aborted) return;
        req.aborted = true;
        req.emit('abort');
      };
      req.end = () => {
        req.ended = true;
        queueMicrotask(() => onRequest(req, options));
      };
      calls.push({ req, options });
      return req;
    },
  };
  return { netModule, calls };
}

test('coremail-http-proxy: probe handles 302 redirect and 200 without following or downloading body', async () => {
  const redirectNet = createMockNet((req) => {
    req.emit('redirect', 302, 'GET', `${BASE}/coremail/index.jsp`, {});
  });
  const redirectRes = await executeCoremailHttpRequest(
    { kind: 'probe', method: 'GET', url: `${BASE}/` },
    { netModule: redirectNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(redirectRes.ok, true);
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers.location, `${BASE}/coremail/index.jsp`);
  assert.equal(redirectRes.bodyText, '');
  assert.equal(redirectNet.calls[0].options.redirect, 'manual');
  assert.equal(redirectNet.calls[0].options.useSessionCookies, false);
  assert.equal(redirectNet.calls[0].req.aborted, true);

  const okNet = createMockNet((req) => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { 'content-type': 'text/html; charset=utf-8' };
    req.emit('response', res);
  });
  const okRes = await executeCoremailHttpRequest(
    { kind: 'probe', method: 'GET', url: `${BASE}/` },
    { netModule: okNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.bodyText, '');
  assert.equal(okNet.calls[0].req.aborted, true);
});

test('coremail-http-proxy: api forwards whitelisted headers and returns 202 JSON body', async () => {
  const { netModule, calls } = createMockNet((req) => {
    const res = new EventEmitter();
    res.statusCode = 202;
    res.headers = { 'content-type': 'application/json; charset=UTF-8' };
    req.emit('response', res);
    res.emit('data', Buffer.from('{"code":"FA_UNAUTHORIZED","messages":[{"summary":"No sid"}]}'));
    res.emit('end');
  });

  const result = await executeCoremailHttpRequest(
    {
      kind: 'api',
      method: 'POST',
      url: `${BASE}/coremail/s/json?sid=abc&func=mbox%3AlistMessages`,
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'Coremail=xyz',
        Referer: `${BASE}/XT5/index.jsp?sid=abc`,
      },
      body: '{"fid":1,"limit":1}',
    },
    { netModule, allowedOrigin: BASE },
  );

  assert.equal(result.ok, true);
  assert.equal(result.status, 202);
  assert.equal(result.headers['content-type'], 'application/json; charset=UTF-8');
  assert.match(result.bodyText, /FA_UNAUTHORIZED/u);
  assert.equal(calls[0].options.redirect, 'manual');
  assert.equal(calls[0].options.useSessionCookies, false);
  assert.deepEqual(calls[0].req.headers, {
    'content-type': 'application/json',
    cookie: 'Coremail=xyz',
    referer: `${BASE}/XT5/index.jsp?sid=abc`,
  });
  assert.deepEqual(calls[0].req.written, ['{"fid":1,"limit":1}']);
});

test('coremail-http-proxy: enforces origin lock, path/method/header whitelist, and byte cap', async () => {
  const { netModule } = createMockNet((req) => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { 'content-type': 'application/json' };
    req.emit('response', res);
    res.emit('data', Buffer.alloc(2048, 'a'));
    res.emit('end');
  });

  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'probe', method: 'GET', url: 'https://evil.example/' },
      { netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.ORIGIN_MISMATCH },
  );

  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'probe', method: 'GET', url: 'http://mail.corp.example/' },
      { netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.ORIGIN_MISMATCH },
  );

  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'probe', method: 'GET', url: `${BASE}/admin` },
      { netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST },
  );

  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'probe', method: 'GET', url: `${BASE}/`, headers: { cookie: 'a=1' } },
      { netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST },
  );

  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'api', method: 'POST', url: `${BASE}/other` },
      { netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST },
  );

  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'api', method: 'POST', url: `${BASE}/coremail/s/json?sid=1` },
      { netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST },
  );

  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'api', method: 'POST', url: `${BASE}/coremail/s/json?func=x`, headers: { 'x-custom': '1' } },
      { netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST },
  );

  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'api', method: 'POST', url: `${BASE}/coremail/s/json?func=x`, headers: { cookie: 'a=1\r\nX-Injected: 1' } },
      { netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST },
  );

  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'api', method: 'POST', url: `${BASE}/coremail/s/json?func=x`, headers: { referer: 'https://evil.example/' } },
      { netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.ORIGIN_MISMATCH },
  );

  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'api', method: 'POST', url: `${BASE}/coremail/s/json?func=x`, maxResponseBytes: 1024 },
      { netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.RESPONSE_TOO_LARGE },
  );

  // Empty func, missing sid on JSP endpoints, wrong func on compose.jsp, and hash fragment are rejected.
  for (const rejectedUrl of [
    `${BASE}/coremail/s/json?func=`,
    `${BASE}/coremail/XT5/jsp/readMessage.jsp`,
    `${BASE}/coremail/XT5/jsp/readMessage.jsp?sid=`,
    `${BASE}/coremail/XT5/jsp/readMessage.jsp?sid=abc#frag`,
    `${BASE}/coremail/common/mbox/compose.jsp?sid=abc`,
    `${BASE}/coremail/common/mbox/compose.jsp?sid=abc&func=mbox%3Adelete`,
    `${BASE}/coremail/common/mbox/compose.jsp?func=mbox%3Acompose`,
    `${BASE}/coremail/XT5/jsp/other.jsp?sid=abc`,
  ]) {
    assert.deepEqual(
      await executeCoremailHttpRequest(
        { kind: 'api', method: 'POST', url: rejectedUrl },
        { netModule, allowedOrigin: BASE },
      ),
      { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST },
      `expected INVALID_REQUEST for ${rejectedUrl}`,
    );
  }
});

test('coremail-http-proxy: allows XT5 readMessage.jsp and compose.jsp POST endpoints with required params', async () => {
  const { netModule, calls } = createMockNet((req) => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { 'content-type': 'text/x-json;charset=UTF-8' };
    req.emit('response', res);
    res.emit('data', Buffer.from('{"code":"S_OK"}'));
    res.emit('end');
  });

  const readRes = await executeCoremailHttpRequest(
    {
      kind: 'api',
      method: 'POST',
      url: `${BASE}/coremail/XT5/jsp/readMessage.jsp?sid=abc`,
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: 'Coremail.sid=abc' },
      body: 'mid=123&mode=html&showImages=true',
    },
    { netModule, allowedOrigin: BASE },
  );
  assert.equal(readRes.ok, true);
  assert.equal(readRes.status, 200);
  assert.equal(calls[0].req.written[0], 'mid=123&mode=html&showImages=true');

  const composeRes = await executeCoremailHttpRequest(
    {
      kind: 'api',
      method: 'POST',
      url: `${BASE}/coremail/common/mbox/compose.jsp?sid=abc&func=mbox%3Acompose`,
      headers: { 'content-type': 'application/json', cookie: 'Coremail.sid=abc' },
      body: JSON.stringify({ action: 'deliver', id: 'cid-1', attrs: { to: [['a', 'corp.example'].join('@')] } }),
    },
    { netModule, allowedOrigin: BASE },
  );
  assert.equal(composeRes.ok, true);
  assert.equal(composeRes.status, 200);
  assert.equal(calls.length, 2);
});

test('coremail-http-proxy: supports AbortSignal cancellation and createMailProbeFetch adapter', async () => {
  const { netModule, calls } = createMockNet(() => {
    // Never responds; waits for abort.
  });
  const controller = new AbortController();
  const pending = executeCoremailHttpRequest(
    { kind: 'probe', method: 'GET', url: `${BASE}/` },
    { netModule, allowedOrigin: BASE, signal: controller.signal },
  );
  await new Promise((r) => setTimeout(r, 5));
  controller.abort();
  assert.deepEqual(await pending, { ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
  assert.equal(calls[0].req.aborted, true);

  const probeNet = createMockNet((req) => {
    req.emit('redirect', 302, 'GET', `${BASE}/coremail/index.jsp`, {});
  });
  const mailProbeFetch = createMailProbeFetch({ netModule: probeNet.netModule });
  const response = await mailProbeFetch(`${BASE}/`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), `${BASE}/coremail/index.jsp`);
});
test('coremail-http-proxy: preserves timeout, network error, missing allowedOrigin, and mailProbeFetch error semantics', async () => {
  // Missing allowedOrigin when requireAllowedOrigin is true -> UNAVAILABLE
  const noopNet = createMockNet(() => {});
  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'probe', method: 'GET', url: `${BASE}/` },
      { netModule: noopNet.netModule, allowedOrigin: null, requireAllowedOrigin: true },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE },
  );

  // Request-level error -> NETWORK_ERROR
  const reqErrNet = createMockNet((req) => {
    req.emit('error', new Error('ERR_CONNECTION_CLOSED'));
  });
  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'api', method: 'POST', url: `${BASE}/coremail/s/json?func=x` },
      { netModule: reqErrNet.netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR },
  );

  // Response-stream error -> NETWORK_ERROR
  const resErrNet = createMockNet((req) => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { 'content-type': 'application/json' };
    req.emit('response', res);
    res.emit('error', new Error('ERR_INCOMPLETE_CHUNKED_ENCODING'));
  });
  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'api', method: 'POST', url: `${BASE}/coremail/s/json?func=x` },
      { netModule: resErrNet.netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.NETWORK_ERROR },
  );

  // Timeout with synchronous abort event must preserve HTTP_TIMEOUT (not HTTP_ABORTED)
  const slowNet = createMockNet(() => {
    // Never responds; triggers internal timeoutMs.
  });
  assert.deepEqual(
    await executeCoremailHttpRequest(
      { kind: 'probe', method: 'GET', url: `${BASE}/`, timeoutMs: 1_000 },
      { netModule: slowNet.netModule, allowedOrigin: BASE },
    ),
    { ok: false, code: COREMAIL_HTTP_CODES.TIMEOUT },
  );
  assert.equal(slowNet.calls[0].req.aborted, true);

  // createMailProbeFetch maps abort/timeout to AbortError and network error to plain Error with code
  const abortProbeNet = createMockNet(() => {});
  const abortProbeFetch = createMailProbeFetch({ netModule: abortProbeNet.netModule });
  const ac = new AbortController();
  const pendingProbe = abortProbeFetch(`${BASE}/`, { signal: ac.signal });
  await new Promise((r) => setTimeout(r, 5));
  ac.abort();
  await assert.rejects(
    () => pendingProbe,
    (err) => err?.name === 'AbortError' && err?.code === COREMAIL_HTTP_CODES.ABORTED,
  );

  const errProbeNet = createMockNet((req) => {
    req.emit('error', new Error('ERR_FAILED'));
  });
  const errProbeFetch = createMailProbeFetch({ netModule: errProbeNet.netModule });
  await assert.rejects(
    () => errProbeFetch(`${BASE}/`),
    (err) => err?.name === 'Error' && err?.code === COREMAIL_HTTP_CODES.NETWORK_ERROR,
  );
});
test('coremail-http-proxy: createMailProbeFetch maps internal timeout to AbortError with HTTP_TIMEOUT', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const timeoutProbeNet = createMockNet(() => {
    // Never responds; triggers createMailProbeFetch internal 4000ms timeout.
  });
  const timeoutProbeFetch = createMailProbeFetch({ netModule: timeoutProbeNet.netModule });
  const pending = timeoutProbeFetch(`${BASE}/`);
  t.mock.timers.tick(4_000);
  await assert.rejects(
    () => pending,
    (err) => err?.name === 'AbortError' && err?.code === COREMAIL_HTTP_CODES.TIMEOUT,
  );
  assert.equal(timeoutProbeNet.calls[0].req.aborted, true);
});

test('coremail-http-proxy: kind=binary allows mbox-data & TRS endpoints, returns base64 + setCookies, and blocks unsafe targets', async () => {
  const rawBytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const binNet = createMockNet((req) => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = {
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename="q4.pdf"',
      'set-cookie': ['TrsDLKey=k1; Path=/', 'TrsTrace=t2; Path=/'],
    };
    req.emit('response', res);
    res.emit('data', rawBytes.subarray(0, 4));
    res.emit('data', rawBytes.subarray(4));
    res.emit('end');
  });

  const okMbox = await executeCoremailHttpRequest(
    {
      kind: 'binary',
      method: 'GET',
      url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`,
      headers: { cookie: 'Coremail.sid=s1', referer: `${BASE}/coremail/XT5/index.jsp` },
    },
    { netModule: binNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(okMbox.ok, true);
  assert.equal(okMbox.status, 200);
  assert.deepEqual(Buffer.from(okMbox.bodyBase64, 'base64'), rawBytes);
  assert.deepEqual(okMbox.setCookies, ['TrsDLKey=k1; Path=/', 'TrsTrace=t2; Path=/']);
  assert.equal(okMbox.headers['content-type'], 'application/pdf');

  // TRS view & download endpoints are allowed.
  const okTrsView = await executeCoremailHttpRequest(
    { kind: 'binary', method: 'GET', url: `${BASE}/coremail/viewDownloadFile.jsp?sid=s1&key=k1&code=c1` },
    { netModule: binNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(okTrsView.ok, true);
  const okTrsDl = await executeCoremailHttpRequest(
    { kind: 'binary', method: 'GET', url: `${BASE}/coremail/downloadFile.jsp?key=k1&code=c1` },
    { netModule: binNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(okTrsDl.ok, true);

  // mbox:getMessageData endpoint is allowed; other func values or missing params are blocked.
  const okMsgData = await executeCoremailHttpRequest(
    { kind: 'binary', method: 'GET', url: `${BASE}/coremail/s?func=mbox%3AgetMessageData&sid=s1&mid=m1&part=2` },
    { netModule: binNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(okMsgData.ok, true);
  assert.equal(
    (await executeCoremailHttpRequest(
      { kind: 'binary', method: 'GET', url: `${BASE}/coremail/s?func=mbox%3AlistMessages&sid=s1&mid=m1&part=2` },
      { netModule: binNet.netModule, allowedOrigin: BASE },
    )).code,
    COREMAIL_HTTP_CODES.INVALID_REQUEST,
  );
  assert.equal(
    (await executeCoremailHttpRequest(
      { kind: 'binary', method: 'GET', url: `${BASE}/coremail/s?func=mbox%3AgetMessageData&sid=s1&mid=m1` },
      { netModule: binNet.netModule, allowedOrigin: BASE },
    )).code,
    COREMAIL_HTTP_CODES.INVALID_REQUEST,
  );

  // Reject POST, cross-origin, missing params, and non-whitelisted paths.
  assert.equal(
    (await executeCoremailHttpRequest(
      { kind: 'binary', method: 'POST', url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2` },
      { netModule: binNet.netModule, allowedOrigin: BASE },
    )).code,
    COREMAIL_HTTP_CODES.INVALID_REQUEST,
  );
  assert.equal(
    (await executeCoremailHttpRequest(
      { kind: 'binary', method: 'GET', url: 'https://evil.example/coremail/mbox-data?sid=s1&mid=m1&part=2' },
      { netModule: binNet.netModule, allowedOrigin: BASE },
    )).code,
    COREMAIL_HTTP_CODES.ORIGIN_MISMATCH,
  );
  assert.equal(
    (await executeCoremailHttpRequest(
      { kind: 'binary', method: 'GET', url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1` },
      { netModule: binNet.netModule, allowedOrigin: BASE },
    )).code,
    COREMAIL_HTTP_CODES.INVALID_REQUEST,
  );
  assert.equal(
    (await executeCoremailHttpRequest(
      { kind: 'binary', method: 'GET', url: `${BASE}/coremail/other.jsp?sid=s1` },
      { netModule: binNet.netModule, allowedOrigin: BASE },
    )).code,
    COREMAIL_HTTP_CODES.INVALID_REQUEST,
  );
});

test('coremail-http-proxy: kind=binary follows bounded same-origin non-login 302s and blocks unsafe redirects', async () => {
  const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const followNet = createMockNet((req, options) => {
    if (options.url.startsWith(`${BASE}/coremail/mbox-data`)) {
      req.emit(
        'redirect',
        302,
        'GET',
        '/coremail/s?func=mbox%3AgetMessageData&sid=s1&mid=m1&part=2',
        { 'set-cookie': ['dlToken=hop1; Path=/coremail', 'Coremail.sid=s1_refreshed; Path=/'] },
      );
      return;
    }
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = {
      'content-type': 'image/png',
      'set-cookie': ['finalTag=ok; Path=/'],
    };
    req.emit('response', res);
    res.emit('data', payload);
    res.emit('end');
  });

  const followed = await executeCoremailHttpRequest(
    {
      kind: 'binary',
      method: 'GET',
      url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`,
      headers: {
        cookie: 'Coremail.sid=s1; existing=1',
        referer: `${BASE}/coremail/XT5/index.jsp?sid=s1`,
      },
    },
    { netModule: followNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(followed.ok, true);
  assert.equal(followed.status, 200);
  assert.equal(followed.redirectHops, 1);
  assert.deepEqual(Buffer.from(followed.bodyBase64, 'base64'), payload);
  assert.equal(followNet.calls.length, 2);
  assert.equal(followNet.calls[0].req.aborted, true);
  assert.equal(followNet.calls[1].req.headers.referer, `${BASE}/coremail/XT5/index.jsp?sid=s1`);
  assert.match(followNet.calls[1].req.headers.cookie, /existing=1/u);
  assert.match(followNet.calls[1].req.headers.cookie, /dlToken=hop1/u);
  assert.match(followNet.calls[1].req.headers.cookie, /Coremail\.sid=s1_refreshed/u);
  assert.deepEqual(followed.setCookies, [
    'dlToken=hop1; Path=/coremail',
    'Coremail.sid=s1_refreshed; Path=/',
    'finalTag=ok; Path=/',
  ]);

  // Block cross-origin, login/auth/script pages, matrix params, encoded bypasses, non-HTTPS, loops, and >3 hops.
  const blockedTargets = [
    'https://evil.example/coremail/dl?part=2',
    '//evil.example/coremail/dl?part=2',
    ['https://', 'user', ':', 'pass', '@mail.corp.example/coremail/dl?part=2'].join(''),
    `${BASE}/coremail/dl?part=2#frag`,
    `${BASE}/coremail/index.jsp`,
    `${BASE}/coremail/index.jsp;jsessionid=SECRET`,
    `${BASE}/coremail/XT5/index.jsp?sid=s1`,
    `${BASE}/coremail/XT5/index_cmxt50.jsp`,
    `${BASE}/coremail/XT5/main.jsp`,
    `${BASE}/coremail/XT5/jsp/readMessage.jsp?sid=s1`,
    `${BASE}/coremail/login.jsp`,
    `${BASE}/coremail/cas_login.jsp`,
    `${BASE}/coremail/auth/callback`,
    `${BASE}/coremail/sso_login/step`,
    `${BASE}/coremail/loginPage/step`,
    `${BASE}/coremail//main.jsp`,
    `${BASE}/coremail/%69ndex.jsp`,
    `${BASE}/coremail/index.%6Asp`,
    `${BASE}/coremail/%2e%2e/admin`,
    '../login.jsp',
    `http://mail.corp.example/coremail/dl?part=2`,
    `${BASE}/coremail/s/json?func=mbox:listMessages`,
    `${BASE}/coremail/s/json;x=1?func=mbox:listMessages`,
    `${BASE}/coremail/s?func=user:logout&sid=s1`,
    `${BASE}/coremail/s?func=mbox%3AgetMessageData&func=user%3Alogout&sid=s1`,
  ];
  for (const target of blockedTargets) {
    const blockedNet = createMockNet((req) => {
      req.emit('redirect', 302, 'GET', target, {});
    });
    const res = await executeCoremailHttpRequest(
      { kind: 'binary', method: 'GET', url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2` },
      { netModule: blockedNet.netModule, allowedOrigin: BASE },
    );
    assert.equal(res.ok, true, target);
    assert.equal(res.status, 302, target);
    assert.equal(blockedNet.calls.length, 1, `must not follow ${target}`);
    assert.equal(blockedNet.calls[0].req.aborted, true);
  }

  // Loop protection.
  const loopNet = createMockNet((req, options) => {
    const next = options.url.includes('step=a')
      ? `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`
      : `${BASE}/coremail/dl?step=a`;
    req.emit('redirect', 302, 'GET', next, {});
  });
  const loopRes = await executeCoremailHttpRequest(
    { kind: 'binary', method: 'GET', url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2` },
    { netModule: loopNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(loopRes.status, 302);
  assert.equal(loopRes.redirectHops, 1);
  assert.equal(loopNet.calls.length, 2);

  // Max 3 hops enforced.
  let step = 0;
  const manyNet = createMockNet((req) => {
    step += 1;
    req.emit('redirect', 302, 'GET', `${BASE}/coremail/dl/hop-${step}`, {});
  });
  const manyRes = await executeCoremailHttpRequest(
    { kind: 'binary', method: 'GET', url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2` },
    { netModule: manyNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(manyRes.status, 302);
  assert.equal(manyRes.redirectHops, 3);
  assert.equal(manyNet.calls.length, 4);

  // Redirect status 303/307/308, relative path without leading '/', single/mixed-case Set-Cookie,
  // Max-Age=0 & expired Expires deletion, Domain/Path mismatch skip, and invalid control char skip.
  const cookieEdgeNet = createMockNet((req, options) => {
    if (options.url.startsWith(`${BASE}/coremail/mbox-data`)) {
      req.emit(
        'redirect',
        307,
        'GET',
        's?func=mbox%3AgetMessageData&sid=s1&mid=m1&part=2',
        {
          'Set-Cookie': [
            'keepMe=v2; Path=/coremail; Domain=corp.example',
            'dropMaxAge=gone; Max-Age=0; Path=/',
            'dropExp=old; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/',
            'wrongPath=skip; Path=/other',
            'wrongDomain=skip; Domain=other.example',
            'badVal=a\x01b; Path=/',
          ],
        },
      );
      return;
    }
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { 'content-type': 'image/png', 'Set-Cookie': 'finalOne=1; Path=/' };
    req.emit('response', res);
    res.emit('data', payload);
    res.emit('end');
  });
  const cookieEdgeRes = await executeCoremailHttpRequest(
    {
      kind: 'binary',
      method: 'GET',
      url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`,
      headers: { cookie: 'keepMe=v1; dropMaxAge=stay; dropExp=stay' },
    },
    { netModule: cookieEdgeNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(cookieEdgeRes.ok, true);
  assert.equal(cookieEdgeRes.status, 200);
  assert.equal(cookieEdgeRes.redirectHops, 1);
  assert.equal(cookieEdgeNet.calls[1].req.headers.cookie, 'keepMe=v2');

  // Hop 1 follows, hop 2 blocked by login check -> returns 302 with redirectHops: 1.
  const hop2BlockNet = createMockNet((req, options) => {
    if (options.url.startsWith(`${BASE}/coremail/mbox-data`)) {
      req.emit('redirect', 303, 'GET', '/coremail/dl/part2', {});
      return;
    }
    req.emit('redirect', 302, 'GET', '/coremail/index.jsp;jsessionid=SECRET', {});
  });
  const hop2BlockRes = await executeCoremailHttpRequest(
    { kind: 'binary', method: 'GET', url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2` },
    { netModule: hop2BlockNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(hop2BlockRes.ok, true);
  assert.equal(hop2BlockRes.status, 302);
  assert.equal(hop2BlockRes.redirectHops, 1);
  assert.equal(hop2BlockNet.calls.length, 2);

  // Abort on hop 2 cancels calls[1].req.
  const ac = new AbortController();
  const hop2AbortNet = createMockNet((req, options) => {
    if (options.url.startsWith(`${BASE}/coremail/mbox-data`)) {
      req.emit('redirect', 308, 'GET', '/coremail/dl/slow', {});
      return;
    }
    queueMicrotask(() => ac.abort());
  });
  const hop2AbortRes = await executeCoremailHttpRequest(
    { kind: 'binary', method: 'GET', url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2` },
    { netModule: hop2AbortNet.netModule, allowedOrigin: BASE, signal: ac.signal },
  );
  assert.equal(hop2AbortRes.ok, false);
  assert.equal(hop2AbortRes.code, COREMAIL_HTTP_CODES.ABORTED);
  assert.equal(hop2AbortNet.calls.length, 2);
  assert.equal(hop2AbortNet.calls[1].req.aborted, true);

  // Content-Length pre-check rejects oversized attachments before buffering body.
  const bigClNet = createMockNet((req) => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { 'content-type': 'application/octet-stream', 'content-length': String(30 * 1024 * 1024) };
    req.emit('response', res);
  });
  const bigClRes = await executeCoremailHttpRequest(
    { kind: 'binary', method: 'GET', url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`, maxResponseBytes: 1024 * 1024 },
    { netModule: bigClNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(bigClRes.ok, false);
  assert.equal(bigClRes.code, COREMAIL_HTTP_CODES.RESPONSE_TOO_LARGE);
  assert.equal(bigClNet.calls[0].req.aborted, true);

  // HPP duplicate required query parameter rejected on initial request.
  const hppRes = await executeCoremailHttpRequest(
    { kind: 'binary', method: 'GET', url: `${BASE}/coremail/s?func=mbox%3AgetMessageData&func=other&sid=s1&mid=m1&part=2` },
    { netModule: bigClNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(hppRes.ok, false);
  assert.equal(hppRes.code, COREMAIL_HTTP_CODES.INVALID_REQUEST);

  // Regression: kind=api strictly refuses to follow even same-origin non-login 302.
  const apiRedirectNet = createMockNet((req) => {
    req.emit('redirect', 302, 'POST', `${BASE}/coremail/s/json?func=other`, {});
  });
  const apiRes = await executeCoremailHttpRequest(
    {
      kind: 'api',
      method: 'POST',
      url: `${BASE}/coremail/s/json?sid=s1&func=mbox%3AlistMessages`,
      body: '{}',
    },
    { netModule: apiRedirectNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(apiRes.status, 302);
  assert.equal(apiRedirectNet.calls.length, 1);
});

test('coremail-http-proxy: upload enforces path, multipart content-type, size cap, and never follows redirects', async () => {
  const payload = Buffer.from('--b1\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--b1--\r\n', 'utf8');
  const uploadNet = createMockNet((req) => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = { 'content-type': 'application/json' };
    req.emit('response', res);
    res.emit('data', Buffer.from('{"code":"S_OK","var":{"attachmentId":"att_1","fileName":"a.txt","size":5}}'));
    res.emit('end');
  });
  const okRes = await executeCoremailHttpRequest(
    {
      kind: 'upload',
      method: 'POST',
      url: `${BASE}/coremail/XT5/jsp/upload.jsp?func=directData&sid=s1&composeId=c1`,
      headers: {
        'Content-Type': 'multipart/form-data; boundary=b1',
        Cookie: 'Coremail=xyz',
        Referer: `${BASE}/coremail/XT5/index.jsp?sid=s1`,
      },
      bodyBase64: payload.toString('base64'),
    },
    { netModule: uploadNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.match(okRes.bodyText, /att_1/u);
  assert.equal(uploadNet.calls[0].options.redirect, 'manual');
  assert.equal(uploadNet.calls[0].req.written.length, 1);

  const badCt = await executeCoremailHttpRequest(
    {
      kind: 'upload',
      method: 'POST',
      url: `${BASE}/coremail/XT5/jsp/upload.jsp?func=directData&sid=s1&composeId=c1`,
      headers: { 'Content-Type': 'application/json' },
      bodyBase64: payload.toString('base64'),
    },
    { netModule: uploadNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(badCt.ok, false);
  assert.equal(badCt.code, COREMAIL_HTTP_CODES.INVALID_REQUEST);

  const badPath = await executeCoremailHttpRequest(
    {
      kind: 'upload',
      method: 'POST',
      url: `${BASE}/coremail/XT5/jsp/other.jsp?func=directData&sid=s1&composeId=c1`,
      headers: { 'Content-Type': 'multipart/form-data; boundary=b1' },
      bodyBase64: payload.toString('base64'),
    },
    { netModule: uploadNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(badPath.ok, false);
  assert.equal(badPath.code, COREMAIL_HTTP_CODES.INVALID_REQUEST);

  const tooBig = await executeCoremailHttpRequest(
    {
      kind: 'upload',
      method: 'POST',
      url: `${BASE}/coremail/XT5/jsp/upload.jsp?func=directData&sid=s1&composeId=c1`,
      headers: { 'Content-Type': 'multipart/form-data; boundary=b1' },
      bodyBase64: Buffer.alloc(26 * 1024 * 1024 + 16, 65).toString('base64'),
    },
    { netModule: uploadNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.code, COREMAIL_HTTP_CODES.INVALID_REQUEST);

  const redirNet = createMockNet((req) => {
    req.emit('redirect', 302, 'POST', `${BASE}/coremail/XT5/jsp/upload.jsp?func=directData&sid=s2&composeId=c1`, {});
  });
  const redirRes = await executeCoremailHttpRequest(
    {
      kind: 'upload',
      method: 'POST',
      url: `${BASE}/coremail/XT5/jsp/upload.jsp?func=directData&sid=s1&composeId=c1`,
      headers: { 'Content-Type': 'multipart/form-data; boundary=b1' },
      bodyBase64: payload.toString('base64'),
    },
    { netModule: redirNet.netModule, allowedOrigin: BASE },
  );
  assert.equal(redirRes.status, 302);
  assert.equal(redirNet.calls.length, 1);
});
