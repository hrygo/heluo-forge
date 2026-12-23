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
    getIdentityProfile: () => ({ workNo, name: 'Test' }),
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
      grant_type: 'employee_profile', issuer, workNo, name: 'Test', subject_token: 'fixture-' + workNo,
    });
    return Response.json({ access_token: 'ticket-' + (++count), token_type: 'Bearer', expires_in: 10 });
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
