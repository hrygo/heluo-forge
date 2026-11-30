import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BuildNumberError,
  buildNumberIn,
  checkPrivateBuildNumber,
  runCli,
} from '../scripts/check-private-build-number.mjs';

const TOKEN = 'example-token-value-not-a-credential';

const reply = (status, body) => ({ status, text: async () => JSON.stringify(body) });

const draft = (assets) => reply(200, { tag_name: 'v1.2.3', draft: true, assets });

const rejects = (promise, code, pattern) => assert.rejects(promise, (error) => {
  assert.equal(error instanceof BuildNumberError, true);
  assert.equal(error.code, code);
  if (pattern !== undefined) assert.match(error.message, pattern);
  return true;
});

test('the highest build number carried by an asset name wins', () => {
  assert.equal(buildNumberIn([]), 0);
  assert.equal(buildNumberIn([{ name: 'heluo-forge-enterprise-1.2.3-corp.2.tgz' }, { name: 'heluo-forge-employee-assets.zip' }]), 2);
  assert.equal(buildNumberIn([{ name: 'a-1.2.3-corp.10.tgz' }, { name: 'a-1.2.3-corp.9.tgz' }]), 10);
  // A neutral name has no build number, and neither does a tag that happens to
  // contain the word.
  assert.equal(buildNumberIn([{ name: 'heluo-forge-engineering-1.2.3.tgz' }, { name: 'corp.7' }]), 0);
});

test('no draft yet means nothing to be behind', async () => {
  const result = await checkPrivateBuildNumber({ tag: 'v1.2.3', privateBuild: 1, repo: 'owner/name', token: TOKEN, fetchImpl: async () => reply(404, {}) });
  assert.deepEqual(result, { existing: 0, behind: false });
});

test('a build number equal to the delivered one is allowed', async () => {
  const result = await checkPrivateBuildNumber({ tag: 'v1.2.3', privateBuild: 2, repo: 'owner/name', token: TOKEN, fetchImpl: async () => draft([{ name: 'heluo-forge-enterprise-1.2.3-corp.2.tgz' }]) });
  assert.deepEqual(result, { existing: 2, behind: false });
});

test('a build number below the delivered one is refused', async () => {
  await rejects(
    checkPrivateBuildNumber({ tag: 'v1.2.3', privateBuild: 1, repo: 'owner/name', token: TOKEN, fetchImpl: async () => draft([{ name: 'heluo-forge-enterprise-1.2.3-corp.2.tgz' }]) }),
    'BUILD_NUMBER_BEHIND',
    /already carries build 2/u,
  );
});

test('a failing read is not mistaken for "no draft"', async () => {
  await rejects(
    checkPrivateBuildNumber({ tag: 'v1.2.3', privateBuild: 1, repo: 'owner/name', token: TOKEN, fetchImpl: async () => reply(503, { message: 'unavailable' }) }),
    'RELEASE_READ_FAILED',
    /HTTP 503/u,
  );
});

test('the CLI reports the numbers and refuses a lower one', async () => {
  const chunks = [];
  const stdout = { write: (text) => chunks.push(text) };
  const result = await runCli({
    argv: ['--tag', 'v1.2.3', '--corp', '3', '--repo', 'owner/name'],
    env: { GH_TOKEN: TOKEN },
    stdout,
    fetchImpl: async () => draft([{ name: 'heluo-forge-enterprise-1.2.3-corp.3.tgz' }]),
  });
  assert.deepEqual(result, { existing: 3, behind: false });
  assert.match(chunks.join(''), /existing build number: 3; requested: 3/u);

  await assert.rejects(
    runCli({ argv: ['--tag', 'v1.2.3', '--corp', '1', '--repo', 'owner/name'], env: { GH_TOKEN: TOKEN }, stdout, fetchImpl: async () => draft([{ name: 'heluo-forge-enterprise-1.2.3-corp.2.tgz' }]) }),
    (error) => error.code === 'BUILD_NUMBER_BEHIND',
  );
});

test('the CLI demands a tag, a build number and a repository', async () => {
  for (const argv of [[], ['--corp', '1'], ['--tag', 'v1.2.3'], ['--tag', 'v1.2.3', '--corp', '0'], ['--tag', 'v1.2.3', '--corp', '1', '--jsonn']]) {
    await assert.rejects(runCli({ argv, env: { GH_TOKEN: TOKEN }, fetchImpl: async () => draft([]) }), (error) => error instanceof BuildNumberError && error.code === 'BAD_ARGUMENT', argv.join(' '));
  }
});
