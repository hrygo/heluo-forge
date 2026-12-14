import test from 'node:test';
import assert from 'node:assert/strict';

import { connectionRejection } from '../src/connection-admission.mjs';

const request = () => ({ headers: { host: '127.0.0.1:4567' }, method: 'GET', url: '/api/x' });
const rejectionFor = (connection) => connectionRejection(request(), () => connection);
const admitting = { admit: () => ({ peer: { id: 'synthetic' } }) };

test('connection.admit peer admission is the only success path', () => {
  assert.equal(rejectionFor(admitting), undefined);
  assert.equal(rejectionFor({ connection: admitting }), undefined);
  assert.equal(rejectionFor({ authentication: { authenticate: () => ({ peer: { id: 'synthetic' } }) } }), undefined);
  assert.equal(rejectionFor({ authentication: { authenticate: () => ({ peer: {} }) } }), undefined);
});

test('explicit admission rejection statuses are passed through', () => {
  assert.equal(rejectionFor({ admit: () => ({ rejection: 401 }) }), 401);
  assert.equal(rejectionFor({ admit: () => ({ rejection: 403 }) }), 403);
  assert.equal(rejectionFor({ admission: { rejection: 503 } }), 503);
  assert.equal(rejectionFor({ connection: { admit: () => ({ rejection: 403 }) } }), 403);
  assert.equal(rejectionFor({ authentication: { authenticate: () => ({ rejection: 401 }) } }), 401);
  for (const status of [400, 402, 404, 500, 503, '401', undefined, null]) {
    assert.equal(rejectionFor({ admit: () => ({ rejection: status }) }), 503, `status ${String(status)}`);
  }
});

test('malformed admission answers fail closed', () => {
  for (const answer of [undefined, null, true, 0, '', 'peer', [], { admitted: true }, {}]) {
    assert.equal(rejectionFor({ admit: () => answer }), 503, `answer ${JSON.stringify(answer)}`);
    assert.equal(rejectionFor({ authentication: { authenticate: () => answer } }), 503, `authenticate ${JSON.stringify(answer)}`);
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
    assert.equal(rejectionFor({ admit: () => Promise.resolve({ peer: { id: 'async' } }) }), 503);
    assert.equal(rejectionFor({ admit: () => Promise.reject(new Error('synthetic')) }), 503);
    assert.equal(rejectionFor({ authentication: { authenticate: () => Promise.resolve({ peer: {} }) } }), 503);
    await new Promise(setImmediate);
    assert.equal(unhandled, undefined);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('a throwing Connection seam, getter or verifier fails closed', () => {
  assert.equal(connectionRejection(request(), () => { throw new Error('boom'); }), 503);
  assert.equal(connectionRejection(request(), undefined), 503);
  assert.equal(connectionRejection(request(), () => null), 503);
  assert.equal(rejectionFor({ admit() { throw new Error('boom'); } }), 503);
  assert.equal(rejectionFor({ authentication: { authenticate() { throw new Error('boom'); } } }), 503);
  assert.equal(rejectionFor(Object.defineProperty({}, 'admit', { get() { throw new Error('boom'); } })), 503);
  assert.equal(rejectionFor(Object.defineProperty({}, 'authentication', { get() { throw new Error('boom'); } })), 503);
  assert.equal(rejectionFor(undefined), 503);
});

test('legacy requestRejection keeps its explicit-undefined-admits contract', () => {
  assert.equal(rejectionFor({ requestRejection: () => undefined }), undefined);
  assert.equal(rejectionFor({ requestRejection: () => 401 }), 401);
  assert.equal(rejectionFor({ requestRejection: () => 403 }), 403);
  assert.equal(rejectionFor({ requestRejection: () => 503 }), 503);
  for (const result of [false, null, 0, '', '401', 200, true, {}, NaN]) {
    assert.equal(rejectionFor({ requestRejection: () => result }), 503, `result ${String(result)}`);
  }
  assert.equal(rejectionFor({ requestRejection: () => Promise.resolve(undefined) }), 503);
  assert.equal(rejectionFor({ requestRejection() { throw new Error('boom'); } }), 503);
});

test('the first available seam is authoritative and keeps its method receiver', () => {
  let received;
  const host = {
    flag: 'host-this',
    admit(input) { received = input; assert.equal(this.flag, 'host-this'); return { peer: { id: 'x' } }; },
    connection: { admit() { throw new Error('must not be called'); } },
    authentication: { authenticate() { throw new Error('must not be called'); } },
    requestRejection() { throw new Error('must not be called'); },
  };
  assert.equal(connectionRejection(request(), () => host), undefined);
  assert.equal(received.method, 'GET');
  assert.equal(received.url, '/api/x');
  assert.equal(received.headers.host, '127.0.0.1:4567');

  const connection = {
    flag: 'connection-this',
    admit(input) { received = input; assert.equal(this.flag, 'connection-this'); return { peer: { id: 'x' } }; },
  };
  assert.equal(connectionRejection(request(), () => ({ connection })), undefined);

  const authentication = {
    flag: 'auth-this',
    authenticate(input) { received = input; assert.equal(this.flag, 'auth-this'); return { peer: { id: 'x' } }; },
  };
  assert.equal(connectionRejection(request(), () => ({ authentication })), undefined);

  let legacyArgument;
  assert.equal(connectionRejection(request(), () => ({
    requestRejection(input) { legacyArgument = input; return undefined; },
    authentication: { authenticate() { throw new Error('must not be called'); } },
  })), undefined);
  assert.equal(legacyArgument.method, 'GET');
  assert.equal(legacyArgument.url, '/api/x');
  assert.equal(legacyArgument.headers.host, '127.0.0.1:4567');
});

test('a missing or non-object headers bag is normalized instead of throwing', () => {
  let received;
  const host = { admit(input) { received = input; return { peer: { id: 'x' } }; } };
  assert.equal(connectionRejection(undefined, () => host), undefined);
  assert.deepEqual(received.headers, {});
  assert.equal(connectionRejection({ headers: 'not-an-object' }, () => host), undefined);
  assert.deepEqual(received.headers, {});
});
