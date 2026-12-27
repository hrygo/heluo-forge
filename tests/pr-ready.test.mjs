import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkPrReady } from '../scripts/check-pr-ready.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const HEAD = 'a'.repeat(40);

function fakeRun({ changelogStatus = 0, pr = { number: 42, body: 'Part of #12', url: 'https://github.com/owner/repo/pull/42', headRefOid: HEAD }, prStatus = 0, issue = { status: 0, stdout: JSON.stringify({ number: 12 }) }, headSha = HEAD } = {}) {
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    if (command === process.execPath && args[1] === 'check-pr') return { status: changelogStatus, stdout: '', stderr: '' };
    if (command === 'gh' && args[0] === '--version') return { status: 0, stdout: 'gh version test\n', stderr: '' };
    if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
      return prStatus === 0
        ? { status: 0, stdout: JSON.stringify(pr), stderr: '' }
        : { status: prStatus, stdout: '', stderr: 'no pull requests found for branch "test"' };
    }
    if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: `${headSha}\n`, stderr: '' };
    if (command === 'gh' && args[0] === 'repo' && args[1] === 'view') return { status: 0, stdout: 'owner/repo\n', stderr: '' };
    if (command === 'gh' && args[0] === 'api') return { ...issue, stderr: issue?.stderr ?? '' };
    throw new Error(`unexpected ${command} ${args.join(' ')}`);
  };
  return { calls, run };
}

test('pr:check accepts a current PR with a valid issue reference', async () => {
  const { calls, run } = fakeRun();
  const result = await checkPrReady({ run });
  assert.equal(result.ok, true);
  assert.match(result.message, /pr: ok \(#42/);
  assert.ok(calls.some((call) => call[0] === 'gh' && call[1] === 'api' && call[2] === 'repos/owner/repo/issues/12'));
});

test('pr:check fails closed for missing fragment, missing issue, PR-number references, stale head, or no PR', async () => {
  const fragment = fakeRun({ changelogStatus: 1 });
  let result = await checkPrReady({ run: fragment.run });
  assert.equal(result.ok, false);
  assert.match(result.message, /changelog PR 预检失败/u);
  assert.equal(fragment.calls.some((call) => call[1] === '--version'), false);

  result = await checkPrReady({ run: fakeRun({ pr: { number: 42, body: 'Related to #12', headRefOid: HEAD } }).run });
  assert.equal(result.ok, false);
  assert.match(result.message, /Closes #编号/u);

  result = await checkPrReady({ run: fakeRun({ issue: { status: 0, stdout: JSON.stringify({ pull_request: {} }) } }).run });
  assert.equal(result.ok, false);

  result = await checkPrReady({ run: fakeRun({ headSha: 'b'.repeat(40) }).run });
  assert.equal(result.ok, false);
  assert.match(result.message, /head/u);

  result = await checkPrReady({ run: fakeRun({ prStatus: 1 }).run });
  assert.equal(result.ok, false);
  assert.match(result.message, /还没有 PR/u);

  result = await checkPrReady({ run: fakeRun({ issue: { status: 1, stderr: 'HTTP 403' } }).run });
  assert.equal(result.ok, false);
  assert.match(result.message, /Issue 引用校验失败/u);
});

test('check:static includes the local PR changelog preflight and the wrapper skips only on GitHub Actions', async () => {
  const { readFile } = await import('node:fs/promises');
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['check:static'], /node scripts\/check-pr-local\.mjs/u);
  assert.equal(pkg.scripts['pr:check'], 'node scripts/check-pr-ready.mjs');
  const skipped = spawnSync(process.execPath, ['scripts/check-pr-local.mjs'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: 'true' },
  });
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /skipped on GitHub Actions/u);
});
