import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  COREMAIL_HTTP_CODES,
  createMailProbeFetch,
  executeCoremailHttpRequest,
  executeCoremailStreamDownload,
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

test('coremail-http-proxy: retires kind=binary buffering, allows trs-preflight, and streams binary attachments to disk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-stream-dl-'));
  try {
    const rawBytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    const binNet = createMockNet((req) => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = {
        'content-type': 'application/pdf',
        'content-disposition': 'attachment; filename="q4.pdf"',
        'set-cookie': ['TrsDLKey=k1; Path=/', 'TrsTrace=t2; Path=/'],
      };
      res.pause = () => {};
      res.resume = () => {};
      req.emit('response', res);
      res.emit('data', rawBytes.subarray(0, 4));
      res.emit('data', rawBytes.subarray(4));
      res.emit('end');
    });

    // Legacy kind=binary buffering is strictly rejected.
    assert.deepEqual(
      await executeCoremailHttpRequest(
        { kind: 'binary', method: 'GET', url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2` },
        { netModule: binNet.netModule, allowedOrigin: BASE },
      ),
      { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST },
    );

    // Lightweight TRS preflight returns text + setCookies (never bodyBase64).
    const trsNet = createMockNet((req) => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = { 'content-type': 'text/html', 'set-cookie': ['TrsDLKey=k1; Path=/'] };
      req.emit('response', res);
      res.emit('data', Buffer.from('<html>ok</html>'));
      res.emit('end');
    });
    const okTrsView = await executeCoremailHttpRequest(
      { kind: 'trs-preflight', method: 'GET', url: `${BASE}/coremail/viewDownloadFile.jsp?sid=s1&key=k1&code=c1` },
      { netModule: trsNet.netModule, allowedOrigin: BASE },
    );
    assert.equal(okTrsView.ok, true);
    assert.equal(okTrsView.bodyBase64, undefined);
    assert.deepEqual(okTrsView.setCookies, ['TrsDLKey=k1; Path=/']);
    assert.equal(
      (await executeCoremailHttpRequest(
        { kind: 'trs-preflight', method: 'GET', url: `${BASE}/coremail/downloadFile.jsp?key=k1&code=c1` },
        { netModule: trsNet.netModule, allowedOrigin: BASE },
      )).code,
      COREMAIL_HTTP_CODES.INVALID_REQUEST,
    );

    const dest = join(dir, 'att.part');
    const progressEvents = [];
    const okMbox = await executeCoremailStreamDownload(
      {
        url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`,
        headers: { cookie: 'Coremail.sid=s1', referer: `${BASE}/coremail/XT5/index.jsp` },
        destFilePath: dest,
      },
      {
        netModule: binNet.netModule,
        allowedOrigin: BASE,
        onProgress: (p) => progressEvents.push(p),
      },
    );
    assert.equal(okMbox.ok, true);
    assert.equal(okMbox.status, 200);
    assert.equal(okMbox.streamed, true);
    assert.equal(okMbox.byteSize, rawBytes.length);
    assert.match(okMbox.sha256, /^sha256:[a-f0-9]{64}$/u);
    assert.deepEqual(Buffer.from(okMbox.headBase64, 'base64'), rawBytes);
    assert.deepEqual(readFileSync(dest), rawBytes);
    assert.deepEqual(okMbox.setCookies, ['TrsDLKey=k1; Path=/', 'TrsTrace=t2; Path=/']);
    assert.ok(progressEvents.length >= 1);

    // >25 MB streaming download succeeds without buffering whole body in IPC.
    const bigDest = join(dir, 'big.part');
    const bigChunk = Buffer.alloc(1024 * 1024, 0x41);
    const bigNet = createMockNet((req) => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = { 'content-type': 'application/octet-stream', 'content-length': String(26 * bigChunk.length) };
      res.pause = () => {};
      res.resume = () => {};
      req.emit('response', res);
      for (let i = 0; i < 26; i += 1) res.emit('data', bigChunk);
      res.emit('end');
    });
    const bigRes = await executeCoremailStreamDownload(
      { url: `${BASE}/coremail/downloadFile.jsp?key=k1&code=c1`, destFilePath: bigDest },
      { netModule: bigNet.netModule, allowedOrigin: BASE },
    );
    assert.equal(bigRes.ok, true);
    assert.equal(bigRes.streamed, true);
    assert.equal(bigRes.byteSize, 26 * 1024 * 1024);
    assert.equal(Buffer.from(bigRes.headBase64, 'base64').length, 8192);

    // Non-200 never creates target file.
    const nfDest = join(dir, 'non200.part');
    const nfNet = createMockNet((req) => {
      const res = new EventEmitter();
      res.statusCode = 404;
      res.headers = { 'content-type': 'text/plain' };
      req.emit('response', res);
      res.emit('data', Buffer.from('missing'));
      res.emit('end');
    });
    const nfRes = await executeCoremailStreamDownload(
      { url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`, destFilePath: nfDest },
      { netModule: nfNet.netModule, allowedOrigin: BASE },
    );
    assert.equal(nfRes.ok, true);
    assert.equal(nfRes.status, 404);
    assert.equal(nfRes.streamed, false);
    assert.equal(nfRes.bodyText, 'missing');
    assert.equal(existsSync(nfDest), false);

    // Blocked origins / paths.
    assert.equal(
      (await executeCoremailStreamDownload(
        { url: 'https://evil.example/coremail/mbox-data?sid=s1&mid=m1&part=2', destFilePath: join(dir, 'x.part') },
        { netModule: binNet.netModule, allowedOrigin: BASE },
      )).code,
      COREMAIL_HTTP_CODES.ORIGIN_MISMATCH,
    );
    assert.equal(
      (await executeCoremailStreamDownload(
        { url: `${BASE}/coremail/s?func=mbox%3AlistMessages&sid=s1&mid=m1&part=2`, destFilePath: join(dir, 'x.part') },
        { netModule: binNet.netModule, allowedOrigin: BASE },
      )).code,
      COREMAIL_HTTP_CODES.INVALID_REQUEST,
    );
    assert.equal(
      (await executeCoremailStreamDownload(
        { url: `${BASE}/coremail/other.jsp?sid=s1`, destFilePath: join(dir, 'x.part') },
        { netModule: binNet.netModule, allowedOrigin: BASE },
      )).code,
      COREMAIL_HTTP_CODES.INVALID_REQUEST,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('coremail-http-proxy: executeCoremailStreamDownload follows bounded same-origin redirects and removes partial files on abort/overrun', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-stream-redir-'));
  try {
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
      res.headers = { 'content-type': 'image/png', 'set-cookie': ['finalTag=ok; Path=/'] };
      res.pause = () => {};
      res.resume = () => {};
      req.emit('response', res);
      res.emit('data', payload);
      res.emit('end');
    });

    const followedDest = join(dir, 'followed.part');
    const followed = await executeCoremailStreamDownload(
      {
        url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`,
        headers: { cookie: 'Coremail.sid=s1; existing=1', referer: `${BASE}/coremail/XT5/index.jsp?sid=s1` },
        destFilePath: followedDest,
      },
      { netModule: followNet.netModule, allowedOrigin: BASE },
    );
    assert.equal(followed.ok, true);
    assert.equal(followed.status, 200);
    assert.equal(followed.streamed, true);
    assert.equal(followed.redirectHops, 1);
    assert.deepEqual(readFileSync(followedDest), payload);
    assert.equal(followNet.calls.length, 2);
    assert.match(followNet.calls[1].req.headers.cookie, /Coremail\.sid=s1_refreshed/u);
    assert.deepEqual(followed.setCookies, [
      'dlToken=hop1; Path=/coremail',
      'Coremail.sid=s1_refreshed; Path=/',
      'finalTag=ok; Path=/',
    ]);

    const blockedTargets = [
      'https://evil.example/coremail/dl?part=2',
      `${BASE}/coremail/index.jsp;jsessionid=SECRET`,
      `${BASE}/coremail/login.jsp`,
      `${BASE}/coremail/%2e%2e/admin`,
      `${BASE}/coremail/s?func=user:logout&sid=s1`,
    ];
    for (const target of blockedTargets) {
      const blockedNet = createMockNet((req) => {
        req.emit('redirect', 302, 'GET', target, {});
      });
      const res = await executeCoremailStreamDownload(
        { url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`, destFilePath: join(dir, 'blocked.part') },
        { netModule: blockedNet.netModule, allowedOrigin: BASE },
      );
      assert.equal(res.status, 302, target);
      assert.equal(res.streamed, false, target);
      assert.equal(blockedNet.calls.length, 1, `must not follow ${target}`);
    }

    // Abort mid-stream cleans up partial temp file.
    const abortDest = join(dir, 'abort.part');
    const ac = new AbortController();
    const abortNet = createMockNet((req) => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = { 'content-type': 'application/octet-stream' };
      res.pause = () => {};
      res.resume = () => {};
      req.emit('response', res);
      res.emit('data', Buffer.alloc(1024, 0x42));
      setTimeout(() => ac.abort(), 10);
    });
    const abortRes = await executeCoremailStreamDownload(
      { url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`, destFilePath: abortDest },
      { netModule: abortNet.netModule, allowedOrigin: BASE, signal: ac.signal },
    );
    assert.equal(abortRes.ok, false);
    assert.equal(abortRes.code, COREMAIL_HTTP_CODES.ABORTED);
    assert.equal(existsSync(abortDest), false);

    // Overrun cleans up partial temp file.
    const bigClDest = join(dir, 'overrun.part');
    const bigClNet = createMockNet((req) => {
      const res = new EventEmitter();
      res.statusCode = 200;
      res.headers = { 'content-type': 'application/octet-stream', 'content-length': String(30 * 1024 * 1024) };
      req.emit('response', res);
    });
    const bigClRes = await executeCoremailStreamDownload(
      { url: `${BASE}/coremail/mbox-data?sid=s1&mid=m1&part=2`, destFilePath: bigClDest, maxResponseBytes: 1024 * 1024 },
      { netModule: bigClNet.netModule, allowedOrigin: BASE },
    );
    assert.equal(bigClRes.ok, false);
    assert.equal(bigClRes.code, COREMAIL_HTTP_CODES.RESPONSE_TOO_LARGE);
    assert.equal(existsSync(bigClDest), false);

    // Regression: kind=api strictly refuses to follow same-origin 302.
    const apiRedirectNet = createMockNet((req) => {
      req.emit('redirect', 302, 'POST', `${BASE}/coremail/s/json?func=other`, {});
    });
    const apiRes = await executeCoremailHttpRequest(
      { kind: 'api', method: 'POST', url: `${BASE}/coremail/s/json?sid=s1&func=mbox%3AlistMessages`, body: '{}' },
      { netModule: apiRedirectNet.netModule, allowedOrigin: BASE },
    );
    assert.equal(apiRes.status, 302);
    assert.equal(apiRedirectNet.calls.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
