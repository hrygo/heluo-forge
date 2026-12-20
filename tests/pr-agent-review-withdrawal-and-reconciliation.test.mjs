/**
 * Approval withdrawal and reconciliation contracts.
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

test('an optional finding does not try an inline POST or disrupt an existing approval', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });

    const next = { ...mode, GITHUB_RUN_ID: '12346' };
    const captured = await capture(next);
    const issue = JSON.parse(prioritizedReview('P3')).key_issues_to_review[0];
    state.postStatus = 503;
    assert.equal((await approvalRevision(next, captured, cleanReview({ key_issues_to_review: [issue] })))?.allowApproval, true);
    assert.doesNotMatch(await readFile(next.GITHUB_OUTPUT, 'utf8'), /publication_failed=/u);
    assert.deepEqual(state.inlineComments, []);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['APPROVED']);
  });
});

test('a current unfavorable verdict can withdraw an approval when summary verification fails', async (t) => {
  for (const scenario of ['HTTP 503', 'missing review marker', 'HTTP 503 with unavailable approval history']) {
    await t.test(scenario, () => withGitHub(async ({ state, env }) => {
      const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
      const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
      await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
      state.reviews.push({ ...state.reviews[0], id: 102, user: maintainer });

      const next = { ...mode, GITHUB_RUN_ID: '12346', PR_AGENT_AUTO_APPROVE: '' };
      const captured = await capture(next);
      if (scenario === 'missing review marker') state.comments = [freshComment('pr-agent:describe:persistent')];
      else state.persistentCommentsStatus = 503;
      if (scenario === 'HTTP 503 with unavailable approval history') state.transientReviewHistoryFailures = 1;

      await writeFile(next.GITHUB_OUTPUT, '');
      const { stdout } = await submit(next, captured, prioritizedReview('P1'));
      assert.match(stdout, /::warning::Unable to verify refreshed PR-Agent comments/u);
      const [output, failure, ...rest] = (await readFile(next.GITHUB_OUTPUT, 'utf8')).trim().split('\n');
      assert.match(output, /^approval_revision=[^\n]+$/u);
      assert.equal(failure, 'publication_failed=true');
      assert.deepEqual(rest, []);
      const withdrawal = JSON.parse(output.slice('approval_revision='.length));
      assert.deepEqual(withdrawal, { prNumber: 42, head, base, baseRef: 'main', allowApproval: false,
        runId: next.GITHUB_RUN_ID, runAttempt: next.GITHUB_RUN_ATTEMPT });

      const approved = await execute('approve', { ...next, APPROVAL_REVISION: JSON.stringify(withdrawal) });
      assert.match(approved.stdout, /dismissed-ineligible/u);
      assert.deepEqual(state.reviews.map(({ state }) => state), ['DISMISSED', 'APPROVED', 'COMMENTED']);
      assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['APPROVE', 'COMMENT', 'DISMISS']);
    }));
  }
});

test('summary verification failure still fails when only an approval or no withdrawal could be emitted', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv };
    const revision = await capture(mode);
    state.persistentCommentsStatus = 503;
    for (const review of [cleanReview(), prioritizedReview('P1')]) {
      await assert.rejects(approvalRevision(mode, revision, review), /Cannot verify PR-Agent comments \(HTTP 503\)/u);
      assert.equal(await readFile(mode.GITHUB_OUTPUT, 'utf8'), '');
    }
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('a target advance during failed summary verification keeps withdrawal bound to the reviewed revision', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });

    const next = { ...mode, GITHUB_RUN_ID: '12346', PR_AGENT_ALLOW_RETRY: 'true' };
    const captured = await capture(next);
    state.persistentCommentsStatus = 503;
    state.baseAfterCommentList = 'c'.repeat(40);
    assert.equal(await approvalRevision(next, captured, prioritizedReview('P1')), undefined);
    assert.equal(await readFile(next.GITHUB_OUTPUT, 'utf8'), 'retry=true\n');
    assert.deepEqual(state.reviews.map(({ state }) => state), ['APPROVED']);
  });
});

test('a GitHub connection reset reading review history is retried before withdrawal', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
    state.reviews.push({ id: 102, user: maintainer, state: 'CHANGES_REQUESTED', commit_id: head, body: 'Please fix this' });

    const next = { ...mode, GITHUB_RUN_ID: '12346' };
    const fresh = await approvalRevision(next, await capture(next), cleanReview());
    state.disconnectReviewHistory = true;
    const { stdout } = await execute('approve', { ...next, APPROVAL_REVISION: JSON.stringify(fresh) });
    assert.match(stdout, /dismissed-changes-requested/u);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['DISMISSED', 'CHANGES_REQUESTED']);
  });
});

test('a P1 review retains approval cleanup through transient GitHub review-history failures', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
    state.reviews.push({ ...state.reviews[0], id: 102, user: maintainer });

    const next = { ...mode, GITHUB_RUN_ID: '12346' };
    const captured = await capture(next);
    state.transientReviewHistoryFailures = 2;
    const ineligible = await approvalRevision(next, captured, prioritizedReview('P1'));
    assert.match(await readFile(next.GITHUB_OUTPUT, 'utf8'), /^review_key=[a-f0-9]{40} main$/mu);
    assert.deepEqual(ineligible, { prNumber: 42, head, base, baseRef: 'main', allowApproval: false,
      runId: next.GITHUB_RUN_ID, runAttempt: next.GITHUB_RUN_ATTEMPT });

    const priorRequests = state.requests.length;
    await assert.rejects(execute('approve', { ...next, PR_AGENT_APPROVAL_TOKEN: '', APPROVAL_REVISION: JSON.stringify(ineligible) }),
      { stderr: /Missing approval GitHub App installation token/u });
    await assert.rejects(execute('approve', { ...next, GITHUB_RUN_ATTEMPT: '2', APPROVAL_REVISION: JSON.stringify(ineligible) }),
      { stderr: /Withdrawal.*re-run all jobs/iu });
    assert.equal(state.requests.length, priorRequests);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['APPROVED', 'APPROVED', 'COMMENTED', 'COMMENTED']);
    const { stdout } = await execute('approve', {
      ...next, PR_AGENT_AUTO_APPROVE: '', APPROVAL_REVISION: JSON.stringify(ineligible),
    });
    assert.match(stdout, /dismissed-ineligible/u);
    assert.equal(state.requests.slice(priorRequests).filter(({ method, url }) =>
      method === 'GET' && url.startsWith('/repos/corp/example/pulls/42/reviews?')).length, 2);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['DISMISSED', 'APPROVED', 'COMMENTED', 'COMMENTED']);
    const writes = reviewWrites(state);
    assert.deepEqual(writes.map(({ body }) => body.event), ['APPROVE', 'COMMENT', 'COMMENT', 'DISMISS']);
    assert.match(writes[2].body.body, /approval-withdrawal:v2/u);
  });
});

test('the approval entry point uses the dedicated credential for identity and one exact APPROVE only', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv };
    const revision = await capture(mode);
    const eligible = await approvalRevision(mode, revision, cleanReview());
    await execute('approve', {
      ...mode,
      PR_AGENT_APPROVAL_TOKEN: 'approval-test-token',
      APPROVAL_REVISION: JSON.stringify(eligible),
    });
    assert.deepEqual(state.approverRequests, [
      { method: 'GET', url: '/installation/repositories?per_page=2' },
      { method: 'GET', url: '/repos/corp/example/branches/main/protection' },
      { method: 'GET', url: '/repos/corp/example/rules/branches/main?per_page=100&page=1' },
      { method: 'POST', url: '/repos/corp/example/pulls/42/reviews' },
      { method: 'GET', url: '/repos/corp/example/branches/main/protection' },
      { method: 'GET', url: '/repos/corp/example/rules/branches/main?per_page=100&page=1' },
    ]);
    const [write] = reviewWrites(state);
    assert.equal(write.body.event, 'APPROVE');
    assert.equal(write.body.commit_id, head);
    assert.deepEqual(await approvalRevision(mode, revision, prioritizedReview('P2')), {
      prNumber: 42, head, base, baseRef: 'main', allowApproval: false,
      runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT,
    });
  });
});

test('a later cleanup can withdraw an earlier approval when App identity was unavailable', async (t) => {
  for (const endpoint of ['approvalIdentityStatus', 'installationStatus']) {
    await t.test(endpoint, () => withGitHub(async ({ state, env }) => {
      const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
      const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
      await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
      state.reviews.push({ ...state.reviews[0], id: 102, user: maintainer });

      const next = { ...mode, GITHUB_RUN_ID: '12346', GITHUB_RUN_ATTEMPT: '2' };
      state[endpoint] = 503;
      state.disconnectWithdrawalPost = true;
      const captured = await capture(next);
      state.comments = [freshComment('pr-agent:describe:persistent'), freshComment('pr-agent:review:full')];
      const withdrawal = await approvalRevision(next, captured, prioritizedReview('P1'));
      assert.equal(withdrawal?.allowApproval, false);
      assert.match(await readFile(next.GITHUB_OUTPUT, 'utf8'), /^review_key=/mu);
      assert.deepEqual(await approvalRevision(next, captured, prioritizedReview('P1')), withdrawal);
      const decisions = state.reviews.filter(({ body }) => body.includes('approval-withdrawal:v2'));
      assert.equal(decisions.length, 1);
      const [decision] = decisions;
      assert.equal(decision.user.id, actionsBot.id);
      assert.match(decision.body, / 12346 2 -->$/u);
      await assert.rejects(execute('approve', { ...next, APPROVAL_REVISION: JSON.stringify(withdrawal) }),
        { stderr: /HTTP 503/u });
      assert.deepEqual(state.reviews.slice(0, 2).map(({ state }) => state), ['APPROVED', 'APPROVED']);

      state[endpoint] = 200;
      const schedule = { ...mode, GITHUB_EVENT_NAME: 'schedule' };
      decision.user = maintainer;
      assert.match((await execute('approve', schedule)).stdout, /Dismissed 0 stale Luoshen approval/u);
      decision.user = actionsBot;
      const correctBody = decision.body;
      decision.body = correctBody.replace(base, 'c'.repeat(40));
      assert.match((await execute('approve', schedule)).stdout, /Dismissed 0 stale Luoshen approval/u);
      decision.body = correctBody;
      const cleanup = await execute('approve', schedule);
      assert.match(cleanup.stdout, /Dismissed 1 stale Luoshen approval/u);
      assert.deepEqual(state.reviews.slice(0, 2).map(({ state }) => state), ['DISMISSED', 'APPROVED']);
    }));
  }
});

test('a different GitHub App scoped to the same repository cannot publish an APPROVE', async () => {
  await withGitHub(async ({ state, env }) => {
    state.approvalBot = { id: 790, login: 'other-automation[bot]', type: 'Bot' };
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token',
      PR_AGENT_APPROVAL_APP_SLUG: 'other-automation' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    assert.equal(eligible?.allowApproval, true);

    const priorRequests = state.requests.length;
    const result = await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) }).catch((error) => error);
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), []);
    assert.match(result.stderr, /Approval GitHub App does not match the expected App/u);
    assert.equal(state.requests.length, priorRequests);
  });
});

test('a different GitHub App scoped to the same repository cannot reconcile approvals', async () => {
  await withGitHub(async ({ state, env }) => {
    state.approvalBot = { id: 790, login: 'other-automation[bot]', type: 'Bot' };
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token',
      PR_AGENT_APPROVAL_APP_SLUG: 'other-automation' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, PR_AGENT_APPROVAL_EXPECTED_APP_SLUG: 'other-automation',
      APPROVAL_REVISION: JSON.stringify(eligible) });
    assert.equal(state.reviews[0]?.state, 'APPROVED');
    state.refs.main = 'c'.repeat(40);

    const priorRequests = state.requests.length;
    const result = await execute('approve', { ...mode, GITHUB_EVENT_NAME: 'push' }).catch((error) => error);
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['APPROVE']);
    assert.match(result.stderr, /Approval GitHub App does not match the expected App/u);
    assert.equal(state.requests.length, priorRequests);
    assert.equal(state.reviews[0].state, 'APPROVED');
  });
});

test('the approval entry point rejects missing or invalid App slugs before any GitHub requests', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    const approveEnv = { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) };
    const priorRequests = state.requests.length;
    for (const slug of ['', 'luoshen[bot]', 'luoshen\n', 'github-actions']) {
      await assert.rejects(execute('approve', { ...approveEnv, PR_AGENT_APPROVAL_EXPECTED_APP_SLUG: slug }),
        { stderr: /Invalid expected approval GitHub App slug/u });
    }
    for (const slug of ['', 'luoshen[bot]']) {
      await assert.rejects(execute('approve', { ...approveEnv, PR_AGENT_APPROVAL_APP_SLUG: slug }),
        { stderr: /Approval GitHub App does not match the expected App/u });
    }
    assert.equal(state.requests.length, priorRequests);
  });
});

test('a newer P1 review cannot be overridden by rerunning the old approval job', async () => {
  await withGitHub(async ({ state, env }) => {
    const first = { ...env, ...approvalEnv };
    const oldVerdict = await approvalRevision(first, await capture(first), cleanReview());
    assert.ok(oldVerdict?.allowApproval);
    const newer = await commentEvent({ ...first, GITHUB_RUN_ID: '12346' }, '/review');
    assert.equal(await approvalRevision(newer, await capture(newer), prioritizedReview('P1')), undefined);

    await execute('approve', {
      ...first, GITHUB_RUN_ATTEMPT: '2', PR_AGENT_APPROVAL_TOKEN: 'approval-test-token',
      APPROVAL_REVISION: JSON.stringify(oldVerdict),
    });

    assert.equal(state.approverRequests, undefined);
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['COMMENT']);

    const freshAttempt = { ...first, GITHUB_RUN_ATTEMPT: '2' };
    const freshVerdict = await approvalRevision(freshAttempt, await capture(freshAttempt), cleanReview());
    await execute('approve', {
      ...freshAttempt, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token',
      APPROVAL_REVISION: JSON.stringify(freshVerdict),
    });
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['COMMENT', 'APPROVE']);
  });
});

test('a trusted main push still dismisses an older automatic approval when new approvals are switched off', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
    const automatic = state.reviews[0];
    state.reviews.push({ ...automatic, id: 102, user: maintainer });
    state.refs.main = 'c'.repeat(40);

    const credentialReads = state.approverRequests.length;
    await execute('approve', { ...mode, PR_AGENT_AUTO_APPROVE: '', APPROVAL_REVISION: JSON.stringify(eligible) });
    assert.equal(state.approverRequests.length, credentialReads);

    const push = { ...mode, GITHUB_EVENT_NAME: 'push', PR_AGENT_AUTO_APPROVE: '' };
    await execute('approve', { ...push, GITHUB_REF: 'refs/heads/other', PUSH_EVENT_REF: 'refs/heads/other' });
    assert.equal(automatic.state, 'APPROVED');

    const { stdout } = await execute('approve', push);
    assert.match(stdout, /Dismissed 1 stale Luoshen approval/u);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['DISMISSED', 'APPROVED']);
    assert.deepEqual(reviewWrites(state).map(({ method, url }) => [method, url]), [
      ['POST', '/repos/corp/example/pulls/42/reviews'],
      ['PUT', '/repos/corp/example/pulls/42/reviews/101/dismissals'],
    ]);
  });
});

test('a trusted main push clears a retargeted PR’s Luoshen approval with new approvals switched off', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
    state.reviews.push({ ...state.reviews[0], id: 102, user: maintainer });
    state.pr.base.ref = 'release';
    state.refs.release = base;

    const { stdout } = await execute('approve', { ...mode, GITHUB_EVENT_NAME: 'push', PR_AGENT_AUTO_APPROVE: '' });
    assert.match(stdout, /Dismissed 1 stale Luoshen approval/u);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['DISMISSED', 'APPROVED']);
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['APPROVE', 'DISMISS']);
  });
});

test('only trusted branch protection changes reconcile approvals without running a review', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
    state.reviews.push({ ...state.reviews[0], id: 102, user: maintainer });
    state.refs.main = 'c'.repeat(40);

    const protectionChange = { ...mode, GITHUB_EVENT_NAME: 'branch_protection_rule', PR_AGENT_AUTO_APPROVE: '' };
    const before = state.requests.length;
    for (const override of [{ GITHUB_REF: 'refs/heads/other' }, { PROTECTION_EVENT_REPO: 'other/example' },
      { PROTECTION_EVENT_ACTION: 'unknown' }]) {
      await execute('approve', { ...protectionChange, ...override });
    }
    await execute('capture', protectionChange);
    await execute('validate', protectionChange);
    assert.equal(state.requests.length, before);

    const { stdout } = await execute('approve', protectionChange);
    assert.match(stdout, /Dismissed 1 stale Luoshen approval/u);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['DISMISSED', 'APPROVED']);
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['APPROVE', 'DISMISS']);
  });
});

test('scheduled reconciliation clears only the App approval after a ruleset-only change', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const eligible = await approvalRevision(mode, await capture(mode), cleanReview());
    await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(eligible) });
    state.reviews.push({ ...state.reviews[0], id: 102, user: maintainer });
    state.approvalRules = [{ type: 'pull_request', parameters: {
      required_approving_review_count: 2, require_last_push_approval: false,
    } }];

    const scheduled = { ...mode, GITHUB_EVENT_NAME: 'schedule', PR_AGENT_AUTO_APPROVE: '', PR_AGENT_ENABLED: '' };
    const before = state.requests.length;
    await execute('approve', { ...scheduled, GITHUB_REF: 'refs/heads/other' });
    await execute('capture', scheduled);
    await execute('validate', scheduled);
    assert.equal(state.requests.length, before);

    const { stdout } = await execute('approve', scheduled);
    assert.match(stdout, /Dismissed 1 stale Luoshen approval/u);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['DISMISSED', 'APPROVED']);
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['APPROVE', 'DISMISS']);
  });
});

test('the approval entry point refuses a different event revision or branch before using the credential', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const revision = { prNumber: 42, head, base, baseRef: 'main', allowApproval: true };
    for (const mismatch of [{ prNumber: 43 }, { head: 'c'.repeat(40) }]) {
      await assert.rejects(execute('approve', {
        ...mode, APPROVAL_REVISION: JSON.stringify({ ...revision, ...mismatch }),
      }), /Invalid PR revision for approval/u);
    }
    await execute('approve', {
      ...mode, GITHUB_REF: 'refs/heads/other', APPROVAL_REVISION: JSON.stringify(revision),
    });
    const otherCommand = await commentEvent(mode, '/review -i');
    await execute('approve', { ...otherCommand, APPROVAL_REVISION: JSON.stringify(revision) });
    assert.equal(state.approverRequests, undefined);
    assert.deepEqual(reviewWrites(state), []);
  });
});
