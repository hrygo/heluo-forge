/**
 * Gate completeness and review publication contracts.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { approvalReasonLabel } from '../scripts/pr-agent-approval-labels.mjs';
import { approvalJobName } from '../scripts/pr-agent-approval.mjs';
import { reviewFindingLimit, reviewJobName } from '../scripts/pr-agent-review-context.mjs';

import {
  runFile,
  workflow,
  signalWorkflow,
  signalJobName,
  head,
  base,
  longCommentText,
  examplePatch,
  exampleDiff,
  stepDefinition,
  script,
  repository,
  maintainer,
  approver,
  actionsBot,
  usersPath,
  ownerFile,
  ownerBlob,
  owners,
  reviewStates,
  digest,
  approvalEnv,
  freshComment,
  withGitHub,
  signalEvent,
  execute,
  commentEvent,
  capture,
  submit,
  prioritizedReview,
  reviewWrites,
  cleanReview,
  approvalRevision,
  recordAutomaticRun,
  receipt,
  persistentReview,
  historicalThread,
  replayBase,
  replayFirst,
  replayPrevious,
  replayHead,
  replayResolvedPath,
  replayDeltaPaths,
  replayFullPaths,
  fixtureFile,
  rawDiff,
  mockBaselineRun,
  configureIncrementalReplay,
  incrementalProof,
  captureKeys,
  simulatedReviewJob,
  prepareIncrementalApproval,
  addMatchingFullApproval,
} from './support/pr-agent-review-harness.mjs';

test('the approval gate requires a complete live thread query, a complete file list and an exact security conclusion', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    const call = (review) => approvalRevision({ ...env, ...approvalEnv }, revision, review);
    assert.ok(await call(cleanReview({ security_concerns: ' 未发现安全隐患。 ' })));
    assert.ok(await call(cleanReview({ security_concerns: ' NONE. ' })));
    assert.equal(await call(cleanReview({ security_concerns: '无安全问题，但需手动检查权限' })), undefined);
    state.threadStatus = 503;
    assert.equal(await call(cleanReview()), undefined);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /threads_unverified/u);
    state.threadStatus = 200;
    state.pr.changed_files = 2;
    assert.equal(await call(cleanReview()), undefined);
  });
});

test('an invalid security field cannot approve or withdraw a review that is otherwise clean', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const candidate = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(candidate) });
    assert.equal(state.reviews[0]?.state, 'APPROVED');

    const next = await commentEvent({ ...mode, GITHUB_RUN_ID: '12346' }, '/review');
    const revision = await capture(next);
    assert.equal(await approvalRevision(next, revision, cleanReview({ security_concerns: false })), undefined);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /security_concerns_unverified/u);
    assert.equal(state.reviews[0].state, 'APPROVED');
    assert.equal(reviewWrites(state).length, 1);

    const decision = await approvalRevision(next, revision, cleanReview({ security_concerns: 'Explicit security concern' }));
    assert.equal(decision?.allowApproval, false);
    await execute('approve', { ...next, APPROVAL_REVISION: JSON.stringify(decision) });
    assert.equal(state.reviews[0].state, 'DISMISSED');
  });
});

test('a bound multi-chunk diagnostic cannot authorize approval and stale diagnostics cannot describe this attempt', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    const observation = { version: 3, runId: env.GITHUB_RUN_ID, runAttempt: '999', invocation: 'initial', diagnostic: 'multi_chunk_pr' };
    assert.equal(await approvalRevision({ ...env, ...approvalEnv }, revision, cleanReview(), observation), undefined);
    assert.doesNotMatch(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /multi_chunk_pr/u);
    assert.equal(await approvalRevision({ ...env, ...approvalEnv }, revision, cleanReview(), { ...observation, runAttempt: env.GITHUB_RUN_ATTEMPT }), undefined);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /coverage_unverified:multi_chunk_pr/u);
    assert.equal(reviewWrites(state).length, 0);
  });
});

test('GitHub versioned diff responses can authorize an otherwise complete approval', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    state.diffType = 'application/vnd.github.v3.diff; charset=utf-8';
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    assert.equal(eligible?.allowApproval, true);
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['APPROVE']);
  });
});

test('an unlisted code owner blocks automatic approval for an otherwise eligible P3 review', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token', PR_AGENT_HUMAN_CODEOWNERS: 'another-owner' };
    const issue = JSON.parse(prioritizedReview('P3')).key_issues_to_review[0];
    const candidate = await approvalRevision(mode, await capture(mode), cleanReview({ key_issues_to_review: [issue] }));
    assert.equal(candidate?.allowApproval, true);
    const { stdout } = await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(candidate) });
    assert.match(stdout, /skipped-protection/u);
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('code owners limited to unrelated paths cannot authorize an APPROVE', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    state.codeOwners = Buffer.from('/docs/ @maintainer\n');
    const issue = JSON.parse(prioritizedReview('P3')).key_issues_to_review[0];
    const candidate = await approvalRevision(mode, await capture(mode), cleanReview({ key_issues_to_review: [issue] }));
    assert.equal(candidate?.allowApproval, true);
    const { stdout } = await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(candidate) });
    assert.match(stdout, /skipped-protection/u);
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('an effective ruleset requiring an additional approval prevents automatic approval', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    state.approvalRules = [{ type: 'pull_request', parameters: {
      required_approving_review_count: 2, require_last_push_approval: false,
    } }];
    const issue = JSON.parse(prioritizedReview('P3')).key_issues_to_review[0];
    const candidate = await approvalRevision(mode, await capture(mode), cleanReview({ key_issues_to_review: [issue] }));
    assert.equal(candidate?.allowApproval, true);
    const { stdout } = await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(candidate) });
    assert.match(stdout, /skipped-protection/u);
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('unavailable file-mode evidence preserves the completed review key without producing an approval', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv };
    const revision = await capture(mode);
    const issue = JSON.parse(prioritizedReview('P3')).key_issues_to_review[0];
    state.diffStatus = 503;
    assert.equal(await approvalRevision(mode, revision, cleanReview({ key_issues_to_review: [issue] })), undefined);
    assert.equal(state.diffReads, 1);
    assert.deepEqual(reviewWrites(state), []);
    assert.match(await readFile(mode.GITHUB_OUTPUT, 'utf8'), /^review_key=[a-f0-9]{40} main$/mu);

    state.diffStatus = 206;
    assert.equal(await approvalRevision(mode, revision, cleanReview()), undefined);
    state.diffStatus = 200;
    state.diffType = 'application/json';
    assert.equal(await approvalRevision(mode, revision, cleanReview()), undefined);
    assert.equal(state.diffReads, 3);
    assert.match(await readFile(mode.GITHUB_OUTPUT, 'utf8'), /^review_key=[a-f0-9]{40} main$/mu);
  });
});

test('a target branch change while obtaining file-mode evidence causes a retry', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_ALLOW_RETRY: 'true' };
    for (const status of [200, 503]) {
      state.refs.main = base;
      const revision = await capture(mode);
      state.baseAfterDiff = 'c'.repeat(40);
      state.diffStatus = status;
      assert.equal(await approvalRevision(mode, revision, cleanReview()), undefined);
      assert.equal(await readFile(mode.GITHUB_OUTPUT, 'utf8'), 'retry=true\n');
    }
    assert.equal(state.diffReads, 2);
  });
});

test('a reviewer revision mismatch refreshes the captured revision once', async () => {
  await withGitHub(async ({ env }) => {
    const mode = { ...env, PR_AGENT_ALLOW_RETRY: 'true' };
    const revision = await capture(mode);
    const mismatch = (target, invocation) => JSON.stringify({
      version: 3, runId: target.GITHUB_RUN_ID, runAttempt: target.GITHUB_RUN_ATTEMPT, invocation,
      diagnostic: 'revision_mismatch', conditions: ['head'],
    }) + '\n';

    await writeFile(mode.GITHUB_OUTPUT, '');
    await writeFile(mode.PR_AGENT_COVERAGE_PATH, mismatch(mode, 'initial'));
    await submit(mode, revision, '');
    assert.equal(await readFile(mode.GITHUB_OUTPUT, 'utf8'), 'retry=true\n');

    const retry = { ...mode, PR_AGENT_COVERAGE_INVOCATION: 'retry' };
    await writeFile(retry.GITHUB_OUTPUT, '');
    await writeFile(retry.PR_AGENT_COVERAGE_PATH, mismatch(retry, 'retry'));
    await assert.rejects(submit(retry, revision, ''),
      { stderr: /PR-Agent reviewer did not match the captured revision/u });
    assert.doesNotMatch(await readFile(retry.GITHUB_OUTPUT, 'utf8'), /^retry=true$/mu);
  });
});

test('a manual review reports a reviewer revision mismatch without retrying', async () => {
  await withGitHub(async ({ env }) => {
    const mode = await commentEvent(env, '/review');
    const revision = await capture(mode);
    await writeFile(mode.GITHUB_OUTPUT, '');
    await writeFile(mode.PR_AGENT_COVERAGE_PATH, JSON.stringify({
      version: 3, runId: mode.GITHUB_RUN_ID, runAttempt: mode.GITHUB_RUN_ATTEMPT, invocation: 'initial',
      diagnostic: 'revision_mismatch', conditions: ['base'],
    }) + '\n');
    await assert.rejects(submit(mode, revision, ''),
      { stderr: /PR-Agent reviewer did not match the captured revision/u });
    assert.doesNotMatch(await readFile(mode.GITHUB_OUTPUT, 'utf8'), /^retry=true$/mu);
  });
});

test('a mismatch diagnostic from another run attempt does not schedule a retry', async () => {
  await withGitHub(async ({ env }) => {
    const mode = { ...env, PR_AGENT_ALLOW_RETRY: 'true' };
    const revision = await capture(mode);
    await writeFile(mode.GITHUB_OUTPUT, '');
    await writeFile(mode.PR_AGENT_COVERAGE_PATH, JSON.stringify({
      version: 3, runId: mode.GITHUB_RUN_ID, runAttempt: '9', invocation: 'initial',
      diagnostic: 'revision_mismatch', conditions: ['head'],
    }) + '\n');
    await assert.rejects(submit(mode, revision, ''),
      { stderr: /PR-Agent did not produce structured review output/u });
    assert.doesNotMatch(await readFile(mode.GITHUB_OUTPUT, 'utf8'), /^retry=true$/mu);
  });
});

test('a favorable review without coverage proof preserves an existing approval while P1 still withdraws it', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const revision = await capture(mode);
    const approved = await approvalRevision(mode, revision, cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(approved) });
    state.reviews.push({ ...state.reviews[0], id: 102, user: maintainer });

    const next = { ...mode, GITHUB_RUN_ID: '12346' };
    const captured = await capture(next);
    for (const [endpoint, coverage] of [['diffStatus', {}], ['filesStatus', {}], [undefined, null]]) {
      if (endpoint) state[endpoint] = 503;
      const requestStart = state.requests.length;
      assert.equal(await approvalRevision(next, captured, cleanReview(), coverage), undefined, endpoint);
      assert.match(await readFile(next.GITHUB_OUTPUT, 'utf8'), /^review_key=[a-f0-9]{40} main$/mu);
      assert.ok(!state.requests.slice(requestStart).some(({ url }) => url.includes('/pulls/42/reviews')));
      if (endpoint) state[endpoint] = 200;
    }
    assert.deepEqual(state.reviews.map(({ state }) => state), ['APPROVED', 'APPROVED']);

    state.filesStatus = 503;
    const pending = await approvalRevision(next, captured, prioritizedReview('P1'));
    assert.equal(pending?.allowApproval, false);
    assert.match(await readFile(next.GITHUB_OUTPUT, 'utf8'), /^publication_failed=true$/mu);
    await execute('approve', { ...next, APPROVAL_REVISION: JSON.stringify(pending) });
    assert.deepEqual(state.reviews.map(({ state }) => state), ['DISMISSED', 'APPROVED', 'COMMENTED']);
  });
});

test('inline comment failures preserve a P1 review conclusion and withdraw only the Luoshen approval', async (t) => {
  for (const endpoint of ['filesStatus', 'inlineCommentsStatus', 'postStatus']) {
    await t.test(endpoint, () => withGitHub(async ({ state, env }) => {
      const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
      const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
      await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
      state.reviews.push({ ...state.reviews[0], id: 102, user: maintainer });

      const next = { ...mode, GITHUB_RUN_ID: '12346' };
      const captured = await capture(next);
      state[endpoint] = 503;
      const pending = await approvalRevision(next, captured, prioritizedReview('P1'));
      assert.equal(pending?.allowApproval, false);
      const output = await readFile(next.GITHUB_OUTPUT, 'utf8');
      assert.match(output, /^publication_failed=true$/mu);
      assert.doesNotMatch(output, /^(?:review_key|retry)=/mu);

      const { stdout } = await execute('approve', { ...next, APPROVAL_REVISION: JSON.stringify(pending) });
      assert.match(stdout, /dismissed-ineligible/u);
      const expected = ['DISMISSED', 'APPROVED'];
      if (endpoint !== 'postStatus') expected.push('COMMENTED');
      assert.deepEqual(state.reviews.map(({ state }) => state), expected);
    }));
  }
});

test('a bare /review reports an inline POST failure while preserving the summary and withdrawal', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
    state.reviews.push({ ...state.reviews[0], id: 102, user: maintainer });
    const summary = structuredClone(state.comments);

    const manual = await commentEvent({ ...mode, GITHUB_RUN_ID: '12346' }, '/review');
    const captured = await capture(manual);
    state.postStatus = 503;
    const withdrawal = await approvalRevision(manual, captured, prioritizedReview('P1'));
    assert.deepEqual(withdrawal, { prNumber: 42, head, base, baseRef: 'main', allowApproval: false,
      runId: manual.GITHUB_RUN_ID, runAttempt: manual.GITHUB_RUN_ATTEMPT });
    const output = await readFile(manual.GITHUB_OUTPUT, 'utf8');
    assert.match(output, /^publication_failed=true$/mu);
    assert.doesNotMatch(output, /^(?:review_key|retry)=/mu);
    assert.deepEqual(state.comments, summary);
    assert.deepEqual(state.inlineComments, []);

    const result = await execute('approve', { ...manual, APPROVAL_REVISION: JSON.stringify(withdrawal) });
    assert.match(result.stdout, /dismissed-ineligible/u);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['DISMISSED', 'APPROVED']);
    const writes = reviewWrites(state);
    assert.deepEqual(writes.map(({ body }) => body.event ?? 'pending'), ['APPROVE', 'COMMENT', 'COMMENT', 'pending', 'DISMISS']);
    assert.match(writes[2].body.body, /approval-withdrawal:v2/u);
    assert.match(writes[3].body.body, /approval-dismissal-pending:v1/u);
  });
});
