import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmployeeLogin } from '../src/employee-login.mjs';

const origin = 'https://experts.example.test';
const issuer = 'https://iam.example.test';
const orgId = 'test-company';
const api = origin + '/api/v1/employee/experts';

test('one exchange for concurrent reads, renewed after expiry and invalidated on account change', async () => {
  let count = 0;
  let clock = 0;
  let workNo = '00123';
  const iam = {
    getSession: () => ({ status: 'ready', signedIn: true, principal: { issuer, subject: 'id-' + workNo } }),
    getAccessToken: () => 'fixture-' + workNo,
  };
  const transport = async (target, options) => {
    assert.equal(options.redirect, 'error');
    if (String(target) === api) {
      assert.equal(options.headers.get('Authorization'), 'Bearer ticket-' + count);
      return Response.json({});
    }
    assert.equal(target, origin + '/oauth/token-exchange');
    assert.deepEqual(JSON.parse(options.body), {
      grant_type: 'employee_profile', subject_token: 'fixture-' + workNo,
    });
    return Response.json({ access_token: 'ticket-' + (++count), token_type: 'Bearer', expires_in: 10,
      employee: { issuer, subject: workNo, orgId } });
  };
  const client = createEmployeeLogin({ iam, origin, orgId, transport, now: () => clock });
  const exchange = () => client.exchange({ orgId });
  const [first, second] = await Promise.all([exchange(), exchange()]);
  assert.equal(count, 1);
  assert.equal((await client.session()).subject, workNo);
  await first.fetch(api);
  await assert.rejects(second.fetch(issuer + '/api/v1/employee/experts'));
  clock = 10001;
  const renewed = await exchange();
  assert.equal(count, 2);
  workNo = '00124';
  await assert.rejects(renewed.fetch(api));
  await (await exchange()).fetch(api);
  assert.equal(count, 3);
});

test('session uses verified company and employee number without local profile or configured company', async () => {
  let subject = 'account';
  const iam = {
    getSession: () => ({ status: 'ready', signedIn: true, principal: { issuer, subject } }),
    getAccessToken: () => ({ accessToken: 'opaque' }),
  };
  const employee = { issuer, subject: '00017', orgId };
  const result = () => Response.json({ employee, access_token: 'ticket', expires_in: 90, token_type: 'Bearer' });
  const client = createEmployeeLogin({ iam, origin, transport: async () => result() });
  assert.deepEqual(await client.session(), { state: 'ready', signedIn: true, ...employee });
  await assert.rejects(client.exchange({ orgId: 'other' }));
  await assert.rejects(createEmployeeLogin({ iam, origin, orgId: 'other', transport: async () => result() }).session());
  await assert.rejects(createEmployeeLogin({ iam, origin, transport: async () => {
    subject = 'changed';
    return result();
  } }).session());
});
