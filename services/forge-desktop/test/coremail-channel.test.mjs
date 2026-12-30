import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { COREMAIL_AUTH_CODES, COREMAIL_CHANNEL, COREMAIL_HTTP_CODES, createCoremailChannel } from '../src/coremail-channel.mjs';

function makeChildHandle() {
  const emitter = new EventEmitter();
  const sent = [];
  emitter.connected = true;
  emitter.send = (message, cb) => {
    sent.push(message);
    cb?.();
  };
  emitter.sent = sent;
  return emitter;
}

const HASH = '0123456789abcdef';
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

test('coremail-channel validates accountHash, mode, and emailDomain suffix strictly', async () => {
  let called = 0;
  const channel = createCoremailChannel({ getEmailDomain: () => 'corp.example' });
  channel.serve({
    async authenticate() {
      called += 1;
      return { ok: true, sid: 'sid-1', cookieString: 'Coremail.sid=sid-1', auth: 'sid-1', finalUrl: 'https://mail.corp.example/XT5/index.jsp?sid=sid-1' };
    },
  });
  const child = makeChildHandle();
  channel.attach(child);

  // Bad accountHash
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'authenticate', id: '1', mode: 'interactive', accountHash: 'BAD', canonicalEmail: addr('alice') });
  // Wrong domain
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'authenticate', id: '2', mode: 'interactive', accountHash: HASH, canonicalEmail: addr('alice', 'evil.example') });
  // Invalid mode
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'authenticate', id: '3', mode: 'magic', accountHash: HASH, canonicalEmail: addr('alice') });
  // Unrelated channel ignored
  child.emit('message', { channel: 'other-channel', type: 'authenticate', id: '4', mode: 'interactive', accountHash: HASH, canonicalEmail: addr('alice') });

  await new Promise((r) => setImmediate(r));
  assert.equal(called, 0);
  assert.equal(child.sent.length, 3);
  for (const reply of child.sent) {
    assert.equal(reply.channel, COREMAIL_CHANNEL);
    assert.equal(reply.ok, false);
    assert.equal(reply.code, COREMAIL_AUTH_CODES.INVALID_REQUEST);
  }
});

test('coremail-channel returns tickets only over private IPC and clamps unknown error codes to AUTH_UNAVAILABLE', async () => {
  const channel = createCoremailChannel({ getEmailDomain: () => 'corp.example' });
  channel.serve({
    async authenticate({ mode }) {
      if (mode === 'interactive') {
        return {
          ok: true,
          sid: 'sid-ok',
          cookieString: 'Coremail.sid=sid-ok',
          auth: 'sid-ok',
          finalUrl: 'https://mail.corp.example/XT5/index.jsp?sid=sid-ok',
        };
      }
      return { ok: false, code: 'SOME_UNKNOWN_RAW_ERROR' };
    },
    async abort(hash) {
      assert.equal(hash, HASH);
    },
    async clearPartition(hash) {
      assert.equal(hash, HASH);
    },
  });

  const child = makeChildHandle();
  channel.attach(child);

  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'authenticate', id: 'ok1', mode: 'interactive', accountHash: HASH, canonicalEmail: addr('Alice', 'Corp.Example') });
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'authenticate', id: 'err1', mode: 'silent', accountHash: HASH, canonicalEmail: addr('alice') });
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'abort', id: 'ab1', accountHash: HASH });
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'clear-partition', id: 'cp1', accountHash: HASH });

  await new Promise((r) => setTimeout(r, 20));
  const byId = new Map(child.sent.map((m) => [m.id, m]));
  assert.equal(byId.get('ok1').ok, true);
  assert.equal(byId.get('ok1').sid, 'sid-ok');
  assert.equal(byId.get('err1').ok, false);
  assert.equal(byId.get('err1').code, COREMAIL_AUTH_CODES.UNAVAILABLE);
  assert.equal(byId.get('ab1').ok, true);
  assert.equal(byId.get('cp1').ok, true);
});

test('EGM regression: coremail-channel rejects control chars and suffix-bypass domains', async () => {
  const channel = createCoremailChannel({ getEmailDomain: () => 'corp.test' });
  channel.serve({
    authenticate: async () => ({ ok: true, sid: 's', cookieString: 'a=1', auth: null }),
    abort: async () => {},
    clearPartition: async () => ({ ok: true }),
  });
  const child = makeChildHandle();
  channel.attach(child);
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'authenticate', id: 'req-ctrl', mode: 'interactive', accountHash: HASH, canonicalEmail: addr('alice\0', 'corp.test') });
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'authenticate', id: 'req-suffix', mode: 'interactive', accountHash: HASH, canonicalEmail: addr('alice', 'evilcorp.test') });
  await new Promise((r) => setImmediate(r));
  assert.equal(child.sent.length, 2);
  assert.equal(child.sent[0].code, COREMAIL_AUTH_CODES.INVALID_REQUEST);
  assert.equal(child.sent[1].code, COREMAIL_AUTH_CODES.INVALID_REQUEST);
});

test('coremail-channel proxies http-request without accountHash, enforces concurrency cap, and aborts on http-abort/disconnect', async () => {
  const abortedIds = [];
  const channel = createCoremailChannel({ getEmailDomain: () => 'corp.example', maxInFlightHttp: 2 });
  channel.serve({
    async authenticate() {
      return { ok: true, sid: 'sid-1', cookieString: 'Coremail.sid=sid-1', auth: 'sid-1' };
    },
    async httpRequest(req, { signal }) {
      if (req.kind === 'probe' && req.url === 'https://mail.corp.example/') {
        return { ok: true, status: 302, headers: { location: 'https://mail.corp.example/coremail/index.jsp' }, bodyText: '' };
      }
      if (req.url.includes('raw-unknown-error')) {
        return { ok: false, code: 'UNMAPPED_INTERNAL_ERROR' };
      }
      return new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          abortedIds.push(req.url);
          resolve({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
        }, { once: true });
      });
    },
  });

  const child = makeChildHandle();
  channel.attach(child);

  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'http-request', id: 'h-probe', kind: 'probe', method: 'GET', url: 'https://mail.corp.example/' });
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'http-request', id: 'h-err', kind: 'api', method: 'POST', url: 'https://mail.corp.example/coremail/s/json?func=raw-unknown-error' });
  await new Promise((r) => setTimeout(r, 15));
  const byId = new Map(child.sent.map((m) => [m.id, m]));
  assert.equal(byId.get('h-probe').ok, true);
  assert.equal(byId.get('h-probe').status, 302);
  assert.equal(byId.get('h-err').ok, false);
  assert.equal(byId.get('h-err').code, COREMAIL_HTTP_CODES.UNAVAILABLE);

  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'http-request', id: 'h-slow-1', kind: 'api', method: 'POST', url: 'https://mail.corp.example/coremail/s/json?func=slow1' });
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'http-request', id: 'h-slow-2', kind: 'api', method: 'POST', url: 'https://mail.corp.example/coremail/s/json?func=slow2' });
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'http-request', id: 'h-overflow', kind: 'api', method: 'POST', url: 'https://mail.corp.example/coremail/s/json?func=overflow' });
  await new Promise((r) => setTimeout(r, 10));
  const overflowReply = child.sent.find((m) => m.id === 'h-overflow');
  assert.equal(overflowReply.ok, false);
  assert.equal(overflowReply.code, COREMAIL_HTTP_CODES.UNAVAILABLE);

  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'http-abort', id: 'h-slow-1' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(abortedIds.some((u) => u.includes('slow1')));

  child.connected = false;
  child.emit('disconnect');
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(abortedIds.some((u) => u.includes('slow2')));
});
test('coremail-channel retains concurrency slot on http-abort until handler settles', async () => {
  let releaseFirst;
  const channel = createCoremailChannel({ getEmailDomain: () => 'corp.example', maxInFlightHttp: 1 });
  channel.serve({
    async httpRequest(req, { signal }) {
      if (req.url.includes('func=hold3')) {
        return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, bodyText: '{"code":"S_OK"}' };
      }
      await new Promise((resolve) => {
        releaseFirst = resolve;
      });
      return { ok: false, code: signal.aborted ? COREMAIL_HTTP_CODES.ABORTED : COREMAIL_HTTP_CODES.UNAVAILABLE };
    },
  });

  const child = makeChildHandle();
  channel.attach(child);

  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'http-request', id: 'h-hold-1', kind: 'api', method: 'POST', url: 'https://mail.corp.example/coremail/s/json?func=hold' });
  await new Promise((r) => setTimeout(r, 10));
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'http-abort', id: 'h-hold-1' });
  // Handler has not settled yet; a second request must still hit maxInFlightHttp.
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'http-request', id: 'h-hold-2', kind: 'api', method: 'POST', url: 'https://mail.corp.example/coremail/s/json?func=hold2' });
  await new Promise((r) => setTimeout(r, 10));
  const blocked = child.sent.find((m) => m.id === 'h-hold-2');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, COREMAIL_HTTP_CODES.UNAVAILABLE);

  releaseFirst();
  await new Promise((r) => setTimeout(r, 10));
  const firstReply = child.sent.find((m) => m.id === 'h-hold-1');
  assert.equal(firstReply.ok, false);
  assert.equal(firstReply.code, COREMAIL_HTTP_CODES.ABORTED);

  // Once settled, the concurrency slot must be released for subsequent requests.
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'http-request', id: 'h-hold-3', kind: 'api', method: 'POST', url: 'https://mail.corp.example/coremail/s/json?func=hold3' });
  await new Promise((r) => setTimeout(r, 10));
  const thirdReply = child.sent.find((m) => m.id === 'h-hold-3');
  assert.equal(thirdReply.ok, true);
  assert.equal(thirdReply.status, 200);
});

test('coremail-channel resolves emailDomain lazily via handler.getEmailDomain on cold start and reports missing domain', async () => {
  const events = [];
  let cachedDomain = null;
  let loaded = 0;
  const channel = createCoremailChannel({
    getEmailDomain: () => cachedDomain,
    onEvent: (event) => events.push(event),
  });
  channel.serve({
    async getEmailDomain() {
      loaded += 1;
      cachedDomain = 'corp.example';
      return cachedDomain;
    },
    async authenticate({ canonicalEmail }) {
      return {
        ok: true,
        sid: 'sid-cold',
        cookieString: 'Coremail.sid=sid-cold',
        auth: 'sid-cold',
        finalUrl: `https://mail.corp.example/XT5/index.jsp?user=${encodeURIComponent(canonicalEmail)}`,
      };
    },
  });

  const child = makeChildHandle();
  channel.attach(child);

  child.emit('message', {
    channel: COREMAIL_CHANNEL,
    type: 'authenticate',
    id: 'cold-1',
    mode: 'silent',
    accountHash: HASH,
    canonicalEmail: addr('alice'),
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(loaded, 1);
  assert.equal(child.sent.length, 1);
  assert.equal(child.sent[0].ok, true);
  assert.equal(child.sent[0].sid, 'sid-cold');
  assert.equal(events.length, 0);

  // Missing domain emits channel-error instead of failing silently
  const missingEvents = [];
  const missingChannel = createCoremailChannel({
    getEmailDomain: () => null,
    onEvent: (event) => missingEvents.push(event),
  });
  missingChannel.serve({
    async getEmailDomain() {
      return null;
    },
    async authenticate() {
      throw new Error('should not run without domain');
    },
  });
  const child2 = makeChildHandle();
  missingChannel.attach(child2);
  child2.emit('message', {
    channel: COREMAIL_CHANNEL,
    type: 'authenticate',
    id: 'miss-1',
    mode: 'silent',
    accountHash: HASH,
    canonicalEmail: addr('alice'),
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(child2.sent.length, 1);
  assert.equal(child2.sent[0].ok, false);
  assert.equal(child2.sent[0].code, COREMAIL_AUTH_CODES.UNAVAILABLE);
  assert.deepEqual(missingEvents, [{ type: 'channel-error', code: 'EMAIL_DOMAIN_UNAVAILABLE' }]);
});

test('coremail-channel forwards bodyBase64 and setCookies for binary HTTP proxy responses', async () => {
  const channel = createCoremailChannel({ getEmailDomain: () => 'corp.example' });
  channel.serve({
    async httpRequest() {
      return {
        ok: true,
        status: 200,
        headers: { 'content-type': 'application/octet-stream' },
        bodyBase64: Buffer.from([1, 2, 3, 4]).toString('base64'),
        setCookies: ['TrsDLKey=abc; Path=/'],
      };
    },
  });
  const child = makeChildHandle();
  channel.attach(child);
  child.emit('message', {
    channel: COREMAIL_CHANNEL,
    type: 'http-request',
    id: 'bin-1',
    kind: 'binary',
    method: 'GET',
    url: 'https://mail.corp.example/coremail/mbox-data?sid=s1&mid=m1&part=2',
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(child.sent.length, 1);
  assert.equal(child.sent[0].ok, true);
  assert.deepEqual(Buffer.from(child.sent[0].bodyBase64, 'base64'), Buffer.from([1, 2, 3, 4]));
  assert.deepEqual(child.sent[0].setCookies, ['TrsDLKey=abc; Path=/']);
});

test('coremail-channel forwards request bodyBase64 for upload HTTP proxy requests', async () => {
  let received = null;
  const channel = createCoremailChannel({ getEmailDomain: () => 'corp.example' });
  channel.serve({
    async httpRequest(req) {
      received = req;
      return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, bodyText: '{"code":"S_OK"}' };
    },
  });
  const child = makeChildHandle();
  channel.attach(child);
  const b64 = Buffer.from('multipart-payload').toString('base64');
  child.emit('message', {
    channel: COREMAIL_CHANNEL,
    type: 'http-request',
    id: 'up-1',
    kind: 'upload',
    method: 'POST',
    url: 'https://mail.corp.example/coremail/XT5/jsp/upload.jsp?func=directData&sid=s1&composeId=c1',
    headers: { 'content-type': 'multipart/form-data; boundary=b1' },
    bodyBase64: b64,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(received?.kind, 'upload');
  assert.equal(received?.bodyBase64, b64);
  assert.equal(child.sent[0].ok, true);
});

test('coremail-channel streams download progress/results, aborts on stream-download-abort, and validates file-action', async () => {
  const aborted = [];
  const channel = createCoremailChannel({ getEmailDomain: () => 'corp.example', maxInFlightStreams: 1 });
  channel.serve({
    async streamDownload(req, { signal, onProgress }) {
      onProgress({ receivedBytes: 512, totalBytes: 1024 });
      if (req.url.includes('slow')) {
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            aborted.push(req.relTempPath);
            resolve({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
          }, { once: true });
        });
      }
      return {
        ok: true,
        status: 200,
        headers: { 'content-type': 'application/pdf' },
        streamed: true,
        byteSize: 1024,
        sha256: `sha256:${'a'.repeat(64)}`,
        headBase64: Buffer.from('%PDF').toString('base64'),
      };
    },
    async fileAction(req) {
      if (req.action === 'open' && !req.confirmDangerous) {
        return { ok: false, code: 'FILE_CONFIRM_REQUIRED' };
      }
      return { ok: true, ...(req.action === 'save-as' ? { cancelled: false } : {}) };
    },
  });
  const child = makeChildHandle();
  channel.attach(child);

  child.emit('message', {
    channel: COREMAIL_CHANNEL,
    type: 'stream-download',
    id: 'st-1',
    accountHash: HASH,
    relTempPath: '.tmp/a.part',
    url: 'https://mail.corp.example/coremail/mbox-data?sid=s1&mid=m1&part=2',
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(child.sent.some((m) => m.type === 'stream-download-progress' && m.id === 'st-1' && m.receivedBytes === 512));
  const doneMsg = child.sent.find((m) => m.type === 'stream-download-result' && m.id === 'st-1');
  assert.equal(doneMsg?.ok, true);
  assert.equal(doneMsg?.streamed, true);
  assert.equal(doneMsg?.byteSize, 1024);

  // Abort slow stream.
  child.emit('message', {
    channel: COREMAIL_CHANNEL,
    type: 'stream-download',
    id: 'st-slow',
    accountHash: HASH,
    relTempPath: '.tmp/slow.part',
    url: 'https://mail.corp.example/coremail/mbox-data?sid=s1&mid=slow&part=2',
  });
  await new Promise((r) => setTimeout(r, 10));
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'stream-download-abort', id: 'st-slow' });
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(aborted, ['.tmp/slow.part']);

  // File actions validate action/accountHash and preserve confirm error code.
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'file-action', id: 'fa-bad', accountHash: 'BAD', action: 'open', relPath: 'files/a.pdf' });
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'file-action', id: 'fa-confirm', accountHash: HASH, action: 'open', relPath: 'files/a.sh' });
  child.emit('message', { channel: COREMAIL_CHANNEL, type: 'file-action', id: 'fa-save', accountHash: HASH, action: 'save-as', relPath: 'files/a.pdf', suggestedName: 'a.pdf' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(child.sent.find((m) => m.id === 'fa-bad')?.code, 'FILE_PATH_INVALID');
  assert.equal(child.sent.find((m) => m.id === 'fa-confirm')?.code, 'FILE_CONFIRM_REQUIRED');
  assert.equal(child.sent.find((m) => m.id === 'fa-save')?.ok, true);
  assert.equal(child.sent.find((m) => m.id === 'fa-save')?.cancelled, false);
});
