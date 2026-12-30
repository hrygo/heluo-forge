import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { COREMAIL_HTTP_CODES } from '../src/coremail-channel.mjs';
import { createCoremailController } from '../src/shell/coremail-controller.mjs';

function makeTempAssets(mailConfig) {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-coremail-ctrl-'));
  writeFileSync(
    join(dir, 'enterprise-config.json'),
    JSON.stringify({
      schema: 'heluo-enterprise-config/1',
      config: {
        mail: mailConfig,
      },
    }),
  );
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function makeFakeNet(handler) {
  return {
    request(opts) {
      const req = new EventEmitter();
      req.headers = {};
      req.setHeader = (k, v) => { req.headers[String(k).toLowerCase()] = String(v); };
      req.write = () => {};
      req.abort = () => { req.emit('abort'); };
      req.end = () => {
        queueMicrotask(() => handler(opts, req));
      };
      return req;
    },
  };
}

test('coremail-controller logs sanitized coremail.http events without leaking credentials or URLs', async () => {
  const assets = makeTempAssets({
    webmailUrl: 'https://mail.corp.example',
    emailDomain: 'corp.example',
  });
  try {
    let served = null;
    const logs = [];
    const secretSid = 'SECRET_SID_VALUE_999';
    const secretCookie = `Coremail.sid=${secretSid}; session=xyz`;
    const secretEmail = ['alice', 'corp.example'].join('@');

    createCoremailController({
      electron: {
        net: makeFakeNet((_opts, req) => {
          const resp = new EventEmitter();
          resp.statusCode = 200;
          resp.headers = { 'content-type': 'application/json' };
          req.emit('response', resp);
          resp.emit('data', Buffer.from(JSON.stringify({ code: 'S_OK', var: { email: secretEmail } })));
          resp.emit('end');
        }),
      },
      coremailChannel: {
        serve(svc) { served = svc; },
      },
      getVerifiedAssets: () => ({
        verify: async () => ({ directory: assets.dir }),
      }),
      getOwnerWindow: () => null,
      platform: 'darwin',
      log: {
        info(name, detail) { logs.push({ name, detail }); },
      },
    });

    assert.ok(served && typeof served.httpRequest === 'function');
    const apiResult = await served.httpRequest({
      kind: 'api',
      method: 'POST',
      url: `https://mail.corp.example/coremail/s/json?sid=${secretSid}&func=user%3AgetAttrs`,
      headers: {
        'content-type': 'application/json',
        cookie: secretCookie,
        referer: `https://mail.corp.example/coremail/XT5/index.jsp?sid=${secretSid}`,
      },
      body: JSON.stringify({ attrIds: ['email'] }),
    });
    assert.equal(apiResult.ok, true);
    assert.equal(apiResult.status, 200);

    // Successful probe is intentionally silent; aborted probe is logged.
    const probeOk = await served.httpRequest({
      kind: 'probe',
      method: 'GET',
      url: 'https://mail.corp.example/',
    });
    assert.equal(probeOk.ok, true);

    const abortController = new AbortController();
    abortController.abort();
    const probeAborted = await served.httpRequest(
      { kind: 'probe', method: 'GET', url: 'https://mail.corp.example/' },
      { signal: abortController.signal },
    );
    assert.deepEqual(probeAborted, { ok: false, code: COREMAIL_HTTP_CODES.ABORTED });

    const readJspResult = await served.httpRequest({
      kind: 'api',
      method: 'POST',
      url: `https://mail.corp.example/coremail/XT5/jsp/readMessage.jsp?sid=${secretSid}`,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: secretCookie,
      },
      body: 'mid=123&mode=html&showImages=true',
    });
    assert.equal(readJspResult.ok, true);

    const composeJspResult = await served.httpRequest({
      kind: 'api',
      method: 'POST',
      url: `https://mail.corp.example/coremail/common/mbox/compose.jsp?sid=${secretSid}&func=mbox%3Acompose`,
      headers: {
        'content-type': 'application/json',
        cookie: secretCookie,
      },
      body: '{}',
    });
    assert.equal(composeJspResult.ok, true);

    await served.abort('0123456789abcdef');

    const httpLogs = logs.filter((l) => l.name === 'coremail.http');
    assert.equal(httpLogs.length, 4);
    assert.equal(httpLogs[0].detail.kind, 'api');
    assert.equal(httpLogs[0].detail.func, 'user:getAttrs');
    assert.equal(httpLogs[0].detail.ok, true);
    assert.equal(httpLogs[0].detail.status, 200);
    assert.equal(httpLogs[0].detail.code, null);
    assert.equal(typeof httpLogs[0].detail.durationMs, 'number');

    assert.equal(httpLogs[1].detail.kind, 'probe');
    assert.equal(httpLogs[1].detail.func, null);
    assert.equal(httpLogs[1].detail.ok, false);
    assert.equal(httpLogs[1].detail.code, COREMAIL_HTTP_CODES.ABORTED);

    assert.equal(httpLogs[2].detail.func, 'jsp:readMessage');
    assert.equal(httpLogs[3].detail.func, 'jsp:compose');

    const abortLogs = logs.filter((l) => l.name === 'coremail.auth.abort');
    assert.equal(abortLogs.length, 1);
    assert.deepEqual(abortLogs[0].detail, { hasAccount: true });

    const dumped = JSON.stringify(logs);
    assert.ok(!dumped.includes(secretSid));
    assert.ok(!dumped.includes(secretCookie));
    assert.ok(!dumped.includes(secretEmail));
    assert.ok(!dumped.includes('mail.corp.example'));
    assert.ok(!dumped.includes('0123456789abcdef'));
  } finally {
    assets.cleanup();
  }
});

test('coremail-controller logs sanitized streamDownload redirectTarget, redirectHops, bin:getMessageData, and rejects retired kind=binary', async () => {
  const assets = makeTempAssets({
    webmailUrl: 'https://mail.corp.example',
    emailDomain: 'corp.example',
  });
  const profileDir = mkdtempSync(join(tmpdir(), 'heluo-coremail-prof-'));
  try {
    let served = null;
    const logs = [];
    const secretSid = 'SECRET_REDIR_SID_777';
    const acctHash = '0123456789abcdef';

    createCoremailController({
      electron: {
        net: makeFakeNet((opts, req) => {
          if (opts.url.includes('mid=login-redir')) {
            req.emit('redirect', 302, 'GET', `https://mail.corp.example/coremail/index.jsp;jsessionid=SECRET_JSID_99?sid=${secretSid}`, {});
            return;
          }
          if (opts.url.includes('mid=sensitive-path')) {
            req.emit('redirect', 302, 'GET', `https://mail.corp.example/coremail/dl/tok123/2026薪酬.pdf;jsessionid=SECRET_JSID_88`, {});
            return;
          }
          if (opts.url.includes('mid=hop1-then-login') && opts.url.includes('/coremail/mbox-data')) {
            req.emit('redirect', 302, 'GET', '/coremail/dl/step1', {});
            return;
          }
          if (opts.url.includes('/coremail/dl/step1')) {
            req.emit('redirect', 302, 'GET', `/coremail/login.jsp;jsessionid=SECRET_JSID_77?sid=${secretSid}`, {});
            return;
          }
          if (opts.url.includes('mid=cross-redir')) {
            req.emit('redirect', 302, 'GET', `https://other.example/login?sid=${secretSid}`, {});
            return;
          }
          if (opts.url.includes('mid=hop-ok') && opts.url.includes('/coremail/mbox-data')) {
            req.emit('redirect', 302, 'GET', `/coremail/s?func=mbox%3AgetMessageData&sid=${secretSid}&mid=hop-ok&part=2`, {});
            return;
          }
          const resp = new EventEmitter();
          resp.statusCode = 200;
          resp.headers = { 'content-type': 'image/png' };
          resp.pause = () => {};
          resp.resume = () => {};
          req.emit('response', resp);
          resp.emit('data', Buffer.from([1, 2, 3]));
          resp.emit('end');
        }),
      },
      coremailChannel: {
        serve(svc) { served = svc; },
      },
      getVerifiedAssets: () => ({
        verify: async () => ({ directory: assets.dir }),
      }),
      getOwnerWindow: () => null,
      getProfileDir: () => profileDir,
      platform: 'darwin',
      log: {
        info(name, detail) { logs.push({ name, detail }); },
      },
    });

    const retired = await served.httpRequest({
      kind: 'binary',
      method: 'GET',
      url: `https://mail.corp.example/coremail/mbox-data?sid=${secretSid}&mid=login-redir&part=1`,
    });
    assert.deepEqual(retired, { ok: false, code: COREMAIL_HTTP_CODES.INVALID_REQUEST });

    await served.streamDownload({
      accountHash: acctHash,
      relTempPath: '.tmp/t1.part',
      url: `https://mail.corp.example/coremail/mbox-data?sid=${secretSid}&mid=login-redir&part=1`,
    });
    await served.streamDownload({
      accountHash: acctHash,
      relTempPath: '.tmp/t2.part',
      url: `https://mail.corp.example/coremail/mbox-data?sid=${secretSid}&mid=sensitive-path&part=1`,
    });
    await served.streamDownload({
      accountHash: acctHash,
      relTempPath: '.tmp/t3.part',
      url: `https://mail.corp.example/coremail/mbox-data?sid=${secretSid}&mid=hop1-then-login&part=1`,
    });
    await served.streamDownload({
      accountHash: acctHash,
      relTempPath: '.tmp/t4.part',
      url: `https://mail.corp.example/coremail/mbox-data?sid=${secretSid}&mid=cross-redir&part=1`,
    });
    await served.streamDownload({
      accountHash: acctHash,
      relTempPath: '.tmp/t5.part',
      url: `https://mail.corp.example/coremail/mbox-data?sid=${secretSid}&mid=hop-ok&part=2`,
    });
    await served.streamDownload({
      accountHash: acctHash,
      relTempPath: '.tmp/t6.part',
      url: `https://mail.corp.example/coremail/s?func=mbox%3AgetMessageData&sid=${secretSid}&mid=direct&part=2`,
    });

    const streamLogs = logs.filter((l) => l.name === 'coremail.stream');
    assert.equal(streamLogs.length, 6);
    assert.equal(streamLogs[0].detail.func, 'bin:mbox-data');
    assert.equal(streamLogs[0].detail.status, 302);
    assert.equal(streamLogs[0].detail.redirectTarget, 'same-origin:login-or-auth');
    assert.equal(streamLogs[1].detail.redirectTarget, 'same-origin:other');
    assert.equal(streamLogs[2].detail.status, 302);
    assert.equal(streamLogs[2].detail.redirectHops, 1);
    assert.equal(streamLogs[2].detail.redirectTarget, 'same-origin:login-or-auth');
    assert.equal(streamLogs[3].detail.redirectTarget, 'cross-origin');
    assert.equal(streamLogs[4].detail.status, 200);
    assert.equal(streamLogs[4].detail.streamed, true);
    assert.equal(streamLogs[4].detail.byteSize, 3);
    assert.equal(streamLogs[4].detail.redirectHops, 1);
    assert.equal(streamLogs[5].detail.func, 'bin:getMessageData');

    const dumped = JSON.stringify(logs);
    assert.ok(!dumped.includes(secretSid));
    assert.ok(!dumped.includes('SECRET_JSID'));
    assert.ok(!dumped.includes('tok123'));
    assert.ok(!dumped.includes('薪酬'));
    assert.ok(!dumped.includes('other.example'));
    assert.ok(!dumped.includes('mail.corp.example'));
    assert.ok(!dumped.includes(profileDir));
  } finally {
    assets.cleanup();
    rmSync(profileDir, { recursive: true, force: true });
  }
});
