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

const draft = (assets) => reply(200, [{ tag_name: 'v1.2.3', draft: true, assets }]);

const rejects = (promise, code, pattern) => assert.rejects(promise, (error) => {
  assert.equal(error instanceof BuildNumberError, true);
  assert.equal(error.code, code);
  if (pattern !== undefined) assert.match(error.message, pattern);
  return true;
});

test('the highest build number of this tag\'s own asset wins', () => {
  assert.equal(buildNumberIn([], 'v1.2.3'), 0);
  assert.equal(buildNumberIn([{ name: 'heluo-forge-enterprise-bundle-1.2.3-corp.2.tgz' }, { name: 'heluo-forge-employee-assets.zip' }], 'v1.2.3'), 2);
  assert.equal(buildNumberIn([{ name: 'heluo-forge-enterprise-bundle-1.2.3-corp.10.tgz' }, { name: 'heluo-forge-enterprise-bundle-1.2.3-corp.9.tgz' }], 'v1.2.3'), 10);
  // Another tag's tarball on the same draft must not raise the floor, and a
  // neutral name carries no build number at all.
  assert.equal(buildNumberIn([{ name: 'heluo-forge-enterprise-bundle-1.2.2-corp.9.tgz' }, { name: 'heluo-forge-engineering-bundle-1.2.3.tgz' }], 'v1.2.3'), 0);
  assert.equal(buildNumberIn([{ name: 'corp.7' }], 'v1.2.3'), 0);
});

test('no Release for the tag yet means nothing to be behind', async () => {
  const result = await checkPrivateBuildNumber({ tag: 'v1.2.3', privateBuild: 1, repo: 'owner/name', token: TOKEN, fetchImpl: async () => reply(200, []) });
  assert.deepEqual(result, { existing: 0, behind: false });
});

test('a draft is found through the list, which the tags endpoint would not return', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return reply(200, [{ tag_name: 'v1.2.3', draft: true, assets: [{ name: 'heluo-forge-enterprise-bundle-1.2.3-corp.2.tgz' }] }]);
  };
  await rejects(
    checkPrivateBuildNumber({ tag: 'v1.2.3', privateBuild: 1, repo: 'owner/name', token: TOKEN, fetchImpl }),
    'BUILD_NUMBER_BEHIND',
  );
  assert.equal(calls.some((url) => url.includes('/releases/tags/')), false, 'the tags endpoint does not return drafts');
  assert.equal(calls[0].includes('/releases?per_page=100'), true);
});

test('running out of pages is a failure, not "no draft"', async () => {
  // Every page is full and the tag never shows up: the tag could be page 101, so
  // treating the empty result as "nothing to be behind" would be a guess.
  const fetchImpl = async () => reply(200, Array.from({ length: 100 }, (_, index) => ({ tag_name: `v0.0.${index}`, assets: [] })));
  await rejects(
    checkPrivateBuildNumber({ tag: 'v1.2.3', privateBuild: 1, repo: 'owner/name', token: TOKEN, fetchImpl }),
    'RELEASE_READ_FAILED',
    /did not finish within 100 pages/u,
  );
});

test('a short page ends the listing', async () => {
  let pages = 0;
  const fetchImpl = async () => {
    pages += 1;
    return reply(200, [{ tag_name: 'v0.0.1', assets: [] }]);
  };
  const result = await checkPrivateBuildNumber({ tag: 'v1.2.3', privateBuild: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(result, { existing: 0, behind: false });
  assert.equal(pages, 1);
});

test('a Release for another tag is not this tag\'s floor', async () => {
  const result = await checkPrivateBuildNumber({
    tag: 'v1.2.3',
    privateBuild: 1,
    repo: 'owner/name',
    token: TOKEN,
    fetchImpl: async () => reply(200, [{ tag_name: 'v1.2.2', assets: [{ name: 'heluo-forge-enterprise-bundle-1.2.2-corp.9.tgz' }] }]),
  });
  assert.deepEqual(result, { existing: 0, behind: false });
});

test('a build number equal to the delivered one is allowed', async () => {
  const result = await checkPrivateBuildNumber({ tag: 'v1.2.3', privateBuild: 2, repo: 'owner/name', token: TOKEN, fetchImpl: async () => draft([{ name: 'heluo-forge-enterprise-bundle-1.2.3-corp.2.tgz' }]) });
  assert.deepEqual(result, { existing: 2, behind: false });
});

test('a build number below the delivered one is refused', async () => {
  await rejects(
    checkPrivateBuildNumber({ tag: 'v1.2.3', privateBuild: 1, repo: 'owner/name', token: TOKEN, fetchImpl: async () => draft([{ name: 'heluo-forge-enterprise-bundle-1.2.3-corp.2.tgz' }]) }),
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
    fetchImpl: async () => draft([{ name: 'heluo-forge-enterprise-bundle-1.2.3-corp.3.tgz' }]),
  });
  assert.deepEqual(result, { existing: 3, behind: false });
  assert.match(chunks.join(''), /existing build number: 3; requested: 3/u);

  await assert.rejects(
    runCli({ argv: ['--tag', 'v1.2.3', '--corp', '1', '--repo', 'owner/name'], env: { GH_TOKEN: TOKEN }, stdout, fetchImpl: async () => draft([{ name: 'heluo-forge-enterprise-bundle-1.2.3-corp.2.tgz' }]) }),
    (error) => error.code === 'BUILD_NUMBER_BEHIND',
  );
});

test('the CLI demands a tag, a build number and a repository', async () => {
  for (const argv of [[], ['--corp', '1'], ['--tag', 'v1.2.3'], ['--tag', 'v1.2.3', '--corp', '0'], ['--tag', 'v1.2.3', '--corp', '1', '--jsonn']]) {
    await assert.rejects(runCli({ argv, env: { GH_TOKEN: TOKEN }, fetchImpl: async () => draft([]) }), (error) => error instanceof BuildNumberError && error.code === 'BAD_ARGUMENT', argv.join(' '));
  }
});
