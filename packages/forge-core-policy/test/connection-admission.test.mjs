import test from 'node:test';
import assert from 'node:assert/strict';

import { bindConnectionAdmission, connectionRejection } from '../src/connection-admission.mjs';

const ownerPeer = () => ({ principal: { kind: 'owner' } });
const request = () => ({ headers: { host: '127.0.0.1:4567' }, method: 'GET', url: '/api/x' });
const rejectionFor = (connection) => connectionRejection(request(), () => connection);
const admitting = { admit: () => ({ peer: ownerPeer() }) };

test('connection.admit for the owner Peer is the only success path', () => {
  assert.equal(rejectionFor(admitting), undefined);
  assert.equal(rejectionFor({ admit: () => ({ peer: { principal: { kind: 'owner' }, id: 'synthetic' } }) }), undefined);
  // 嵌套形状、旧 requestRejection 与只验凭据的 authentication 都不再是降级通路。
  for (const legacy of [
    { connection: admitting },
    { requestRejection: () => undefined },
    { authentication: { authenticate: () => ({ peer: ownerPeer() }) } },
    { 'connection.authentication': { authenticate: () => ({ peer: ownerPeer() }) } },
  ]) assert.equal(rejectionFor(legacy), 503);
});

test('a non-owner Peer is refused with 403 after the source policy admitted it', () => {
  for (const peer of [
    { principal: { kind: 'guest' } },
    { principal: { kind: 'anonymous' } },
    { principal: {} },
    {},
  ]) assert.equal(rejectionFor({ admit: () => ({ peer }) }), 403, JSON.stringify(peer));
});

test('explicit admission rejection statuses are passed through', () => {
  assert.equal(rejectionFor({ admit: () => ({ rejection: 401 }) }), 401);
  assert.equal(rejectionFor({ admit: () => ({ rejection: 403 }) }), 403);
  assert.equal(rejectionFor({ admit: () => ({ rejection: 503 }) }), 503);
  for (const status of [400, 402, 404, 500, '401', undefined, null]) {
    assert.equal(rejectionFor({ admit: () => ({ rejection: status }) }), 503, `status ${String(status)}`);
  }
});

test('malformed admission answers fail closed', () => {
  for (const answer of [undefined, null, true, 0, '', 'peer', [], { admitted: true }, {}]) {
    assert.equal(rejectionFor({ admit: () => answer }), 503, `answer ${JSON.stringify(answer)}`);
  }
  for (const peer of [null, undefined, false, 0, '', 'synthetic', [], true, 1]) {
    assert.equal(rejectionFor({ admit: () => ({ peer }) }), 503, `peer ${String(peer)}`);
  }
});

test('a likely Promise is never treated as an admission', async () => {
  let unhandled;
  const onUnhandled = (reason) => { unhandled = reason; };
  process.once('unhandledRejection', onUnhandled);
  try {
    assert.equal(rejectionFor({ admit: () => Promise.resolve({ peer: ownerPeer() }) }), 503);
    assert.equal(rejectionFor({ admit: () => Promise.reject(new Error('synthetic')) }), 503);
    await new Promise(setImmediate);
    assert.equal(unhandled, undefined);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('a throwing Connection seam or getter fails closed', () => {
  assert.equal(connectionRejection(request(), () => { throw new Error('boom'); }), 503);
  assert.equal(connectionRejection(request(), undefined), 503);
  assert.equal(connectionRejection(request(), () => null), 503);
  assert.equal(rejectionFor({ admit() { throw new Error('boom'); } }), 503);
  assert.equal(rejectionFor(Object.defineProperty({}, 'admit', { get() { throw new Error('boom'); } })), 503);
  assert.equal(rejectionFor(undefined), 503);
});

test('admit receives the carrier facts, including cancellation and disconnection', () => {
  let received;
  const signal = new AbortController().signal;
  const connection = {
    flag: 'connection-this',
    admit(input) {
      received = input;
      assert.equal(this.flag, 'connection-this');
      return { peer: ownerPeer() };
    },
  };
  assert.equal(connectionRejection({
    ...request(), signal, socket: { destroyed: true, remoteAddress: '127.0.0.1' },
  }, () => connection), undefined);
  assert.equal(received.method, 'GET');
  assert.equal(received.url, '/api/x');
  assert.equal(received.headers.host, '127.0.0.1:4567');
  assert.equal(received.signal, signal);
  assert.deepEqual(received.socket, { destroyed: true });
});

test('a missing or non-object headers bag is normalized instead of throwing', () => {
  let received;
  const connection = { admit(input) { received = input; return { peer: ownerPeer() }; } };
  assert.equal(connectionRejection(undefined, () => connection), undefined);
  assert.deepEqual(received.headers, {});
  assert.equal(connectionRejection({ headers: 'not-an-object' }, () => connection), undefined);
  assert.deepEqual(received.headers, {});
});

test('bindConnectionAdmission declares both services and releases the binding', async () => {
  let deps;
  let mount;
  let disposed = false;
  const ctx = {
    inject(names, callback) {
      deps = names;
      mount = callback;
      return () => { disposed = true; };
    },
  };
  const admission = bindConnectionAdmission(ctx);
  assert.deepEqual(deps, ['connection', 'connection.authentication']);
  assert.equal(admission.getConnection(), undefined);
  const connection = { admit: () => ({ peer: ownerPeer() }) };
  mount({ connection });
  assert.equal(admission.getConnection(), connection);
  assert.equal(connectionRejection(request(), admission.getConnection), undefined);
  await admission.dispose();
  assert.equal(disposed, true);
  assert.equal(admission.getConnection(), undefined);
});

test('bindConnectionAdmission fails closed when dynamic injection is unavailable', async () => {
  const admission = bindConnectionAdmission(undefined);
  assert.equal(admission.getConnection(), undefined);
  await admission.dispose();
  const throwing = bindConnectionAdmission({ inject() { throw new Error('strict proxy'); } });
  assert.equal(throwing.getConnection(), undefined);
  await throwing.dispose();
});
