import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { COREMAIL_AUTH_CODES, COREMAIL_CHANNEL, createCoremailChannel } from '../src/coremail-channel.mjs';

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
