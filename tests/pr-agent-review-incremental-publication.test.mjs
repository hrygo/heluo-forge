/**
 * Incremental approval, baseline history, native publication, and persistent summaries.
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

test('incremental approval requires explicit opt-in both at validation and publication', async () => {
  await withGitHub(async ({ state, env }) => {
    const { candidate, runApproval, validate } = await prepareIncrementalApproval(state, env, []);
    assert.equal(await validate({ PR_AGENT_EXPANDED_APPROVAL: '' }), undefined);
    const { stdout } = await runApproval(candidate, { PR_AGENT_EXPANDED_APPROVAL: '' });
    assert.match(stdout, /expanded_approval_disabled/u);
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('a real bare review rechecks an earlier incremental approval for reopened threads', async () => {
  await withGitHub(async ({ state, env }) => {
    const thread = historicalThread({ sha: replayPrevious, resolvedBy: { login: maintainer.login, databaseId: maintainer.id } });
    const { candidate, runApproval } = await prepareIncrementalApproval(state, env, [thread]);
    assert.match((await runApproval(candidate)).stdout, /"status":"approved"/u);
    const [incrementalApproval] = state.reviews;
    const fullApproval = addMatchingFullApproval(state, incrementalApproval);
    thread.isResolved = false;

    const runId = String(Number(env.GITHUB_RUN_ID) + 1);
    const manual = await commentEvent({ ...env, ...approvalEnv, GITHUB_RUN_ID: runId,
      PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.full', PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' }, '/review');
    const revision = await capture(manual);
    assert.equal(JSON.parse(await readFile(revision.review_context, 'utf8')).mode, 'full');
    state.comments.push(persistentReview(replayHead, replayBase, { runId }));
    const proof = { files: state.files.map(({ filename, status, patch }) => {
      const [, line] = /@@ -(\d+)/u.exec(patch);
      return { path: filename, status, left: digest(`${line}\told row\n`), right: digest(`${line}\tnew row\n`) };
    }) };
    const decision = await approvalRevision(manual, revision, cleanReview(), proof);
    assert.equal(decision?.withdrawal, 'incremental_threads');
    assert.match((await runApproval(decision, manual)).stdout, /"status":"dismissed-threads"/u);
    assert.equal(incrementalApproval.state, 'DISMISSED');
    assert.equal(fullApproval.state, 'APPROVED');
  });
});

test('a confirmed reopened thread withdraws only the incremental approval of the same revision', async () => {
  await withGitHub(async ({ state, env }) => {
    const thread = historicalThread({ sha: replayPrevious, resolvedBy: { login: maintainer.login, databaseId: maintainer.id } });
    const { candidate, runApproval, validate } = await prepareIncrementalApproval(state, env, [thread]);
    assert.match((await runApproval(candidate)).stdout, /"status":"approved"/u);
    const [incrementalApproval] = state.reviews;
    const fullApproval = addMatchingFullApproval(state, incrementalApproval);
    state.threadStatus = 503;
    assert.match((await runApproval(candidate)).stdout, /"status":"skipped-threads-unverified"/u);
    assert.equal(incrementalApproval.state, 'APPROVED');
    state.threadStatus = 200;
    thread.isResolved = false;
    const decision = await validate();
    assert.equal(decision?.allowApproval, false);
    assert.match((await runApproval(decision)).stdout, /"status":"dismissed-threads"/u);
    assert.equal(incrementalApproval.state, 'DISMISSED');
    assert.equal(fullApproval.state, 'APPROVED');
  });
});

test('a thread resolved again before the pending withdrawal write preserves the approval', async (t) => {
  for (const scheduled of [false, true]) await t.test(scheduled ? 'cleanup' : 'review', async () => {
    await withGitHub(async ({ state, env }) => {
      const thread = historicalThread({ sha: replayPrevious, resolvedBy: { login: maintainer.login, databaseId: maintainer.id } });
      const { candidate, runApproval, validate, reconcile } = await prepareIncrementalApproval(state, env, [thread]);
      assert.match((await runApproval(candidate)).stdout, /"status":"approved"/u);
      thread.isResolved = false;
      state.beforeReadReview = () => { thread.isResolved = true; };
      if (scheduled) await reconcile();
      else await runApproval(await validate());
      assert.equal(state.reviews[0].state, 'APPROVED');
      assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['APPROVE']);
    });
  });
});

test('a confirmed resolver downgrade withdraws only the matching incremental approval', async (t) => {
  const cases = [
    { name: 'validation with an unavailable lookup' },
    { name: 'validation with a missing resolver identity', missingIdentity: true },
    { name: 'scheduled reconciliation with an unavailable lookup', scheduled: true },
    { name: 'scheduled reconciliation with a stalled lookup', scheduled: true, stalled: true },
  ];
  for (const { name, scheduled, missingIdentity, stalled } of cases) await t.test(name, async () => {
    await withGitHub(async ({ state, env }) => {
      const resolvers = [
        { login: 'reviewer-one', id: 776, type: 'User' },
        { login: 'reviewer-two', id: 777, type: 'User' },
      ];
      const access = resolvers.map((user) => ({ body: { user, permission: 'write' } }));
      state.collaboratorResponses = new Map(resolvers.map(({ login }, index) => [login, access[index]]));
      const threads = resolvers.map(({ login, id }, index) => historicalThread({
        sha: replayPrevious, id: 4725035838 + index * 2, resolvedBy: { login, databaseId: id },
      }));
      const { candidate, runApproval, reconcile, validate } = await prepareIncrementalApproval(state, env, threads);
      assert.match((await runApproval(candidate)).stdout, /"status":"approved"/u);
      const [incrementalApproval] = state.reviews;
      const fullApproval = addMatchingFullApproval(state, incrementalApproval);
      const writes = reviewWrites(state).length;

      if (missingIdentity) threads[1].resolvedBy = null;
      else access[1].status = 503;
      if (!scheduled) {
        assert.equal(await validate(), undefined);
        assert.match((await runApproval(candidate)).stdout, /"status":"skipped-threads-unverified"/u);
      } else {
        await reconcile();
      }
      assert.equal(reviewWrites(state).length, writes);
      assert.equal(incrementalApproval.state, 'APPROVED');

      access[0].body.permission = 'read';
      if (stalled) access[1].stall = true;
      if (!scheduled) {
        const withdrawal = await validate();
        assert.equal(withdrawal?.allowApproval, false);
        assert.equal(withdrawal.withdrawal, 'incremental_threads');
        assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /thread_resolver_unauthorized/u);
        assert.match((await runApproval(withdrawal)).stdout, /"status":"dismissed-threads"/u);
      } else {
        await reconcile();
      }
      assert.equal(incrementalApproval.state, 'DISMISSED');
      assert.equal(fullApproval.state, 'APPROVED');
      assert.deepEqual(reviewWrites(state).slice(writes).filter(({ body }) => body.event === 'DISMISS').map(({ url }) => url),
        [`/repos/corp/example/pulls/42/reviews/${incrementalApproval.id}/dismissals`]);
    });
  });
});

test('post-publication thread checks distinguish an unconfirmed dismissal from an already dismissed approval', async (t) => {
  for (const outcome of ['still approved', 'already dismissed', 'dismissed while saving pending']) await t.test(outcome, async () => {
    await withGitHub(async ({ state, env }) => {
      const thread = historicalThread({ sha: replayPrevious, resolvedBy: { login: maintainer.login, databaseId: maintainer.id } });
      const { candidate, runApproval, reconcile } = await prepareIncrementalApproval(state, env, [thread]);
      state.onReviewPosted = () => {
        thread.isResolved = false;
        if (outcome === 'already dismissed') state.beforeReadReview = (review) => { review.state = 'DISMISSED'; };
        else if (outcome === 'dismissed while saving pending') state.dismissBeforePendingWrite = true;
        else state.ignoreDismissal = true;
      };

      if (outcome !== 'still approved') {
        assert.match((await runApproval(candidate)).stdout, /"status":"skipped-existing"/u);
        assert.equal(state.reviews[0].state, 'DISMISSED');
        assert.equal(reviewWrites(state).some(({ body }) => body.event === 'DISMISS'), false);
      } else {
        await assert.rejects(runApproval(candidate), (error) => {
          assert.match(error.stderr, /Could not confirm dismissal of automatic approval/u);
          assert.match(error.stdout, /"status":"failed"/u);
          assert.doesNotMatch(error.stdout, /dismissed-threads/u);
          return true;
        });
        const [pending] = state.reviews;
        assert.equal(pending.state, 'APPROVED');
        assert.match(pending.body, /approval-dismissal-pending:v1/u);
        state.ignoreDismissal = false;
        state.threadStatus = 503;
        await reconcile();
        assert.equal(pending.state, 'DISMISSED');
      }
    });
  });
});

test('an excluded increment must be binary in the delta rather than only the full PR', async () => {
  await withGitHub(async ({ state, env }) => {
    const { mode } = configureIncrementalReplay(state, env);
    Object.assign(mode, approvalEnv);
    const file = state.files[0];
    const oldPath = 'docs/assets/old.png';
    const filename = 'docs/assets/current.png';
    const binary = `diff --git a/${filename} b/${filename}\nindex e652251..1843a8d 100644\nBinary files a/${filename} and b/${filename} differ\n`;
    const rename = `diff --git a/${oldPath} b/${filename}\nsimilarity index 100%\nrename from ${oldPath}\nrename to ${filename}\n`;
    const asset = { filename, status: 'modified', additions: 0, deletions: 0 };
    state.files = [file, asset];
    state.pr.changed_files = 2;
    state.diff = rawDiff([file]) + binary;
    state.compareResponse.files = [file, { ...asset, status: 'renamed', previous_filename: oldPath }];
    state.compareDiff = rawDiff([file]) + rename;
    const blob = '9'.repeat(40);
    const tree = (value) => value.repeat(40);
    state.gitCommits = {
      [replayPrevious]: { sha: replayPrevious, tree: { sha: tree('1') } },
      [replayHead]: { sha: replayHead, tree: { sha: tree('2') } },
    };
    const asTree = (path, sha) => ({ path, sha, type: 'tree', mode: '040000' });
    const asBlob = (path) => ({ path, sha: blob, type: 'blob', mode: '100644' });
    state.gitTrees = Object.fromEntries([
      ['1', asTree('docs', tree('3'))], ['2', asTree('docs', tree('4'))], ['3', asTree('assets', tree('5'))],
      ['4', asTree('assets', tree('6'))], ['5', asBlob('old.png')], ['6', asBlob('current.png')],
    ].map(([key, entry]) => [tree(key), { sha: tree(key), truncated: false, tree: [entry] }]));
    state.attemptJobs['12101/2'][0].steps.push({
      name: `Confirm approval coverage ${replayPrevious} ${replayBase} main initial`, conclusion: 'success',
    });
    const revision = await capture(mode);
    const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
    assert.equal(context.mode, 'incremental');
    state.comments.push(persistentReview(replayHead, replayBase));
    const proof = { ...incrementalProof([file]), excludedFiles: [filename] };
    assert.equal(await approvalRevision(mode, revision, cleanReview(), proof), undefined);
    assert.doesNotMatch(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^(baseline_key|approval_baseline_key)=/mu);
  });
});

test('a COMMENT response without its anchored root cannot confirm approval coverage', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
    const revision = await capture(mode);
    state.comments.push(persistentReview(head, base));
    state.dropInline = true;
    const findings = JSON.parse(prioritizedReview('P1')).key_issues_to_review;
    const report = cleanReview({ merge_recommendation: 'changes_required', key_issues_to_review: findings });
    await approvalRevision(mode, revision, report);
    const output = await readFile(env.GITHUB_OUTPUT, 'utf8');
    assert.doesNotMatch(output, /^(baseline_key|approval_baseline_key)=/mu);
    assert.match(output, /^publication_failed=true$/mu);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['COMMENTED']);
    assert.deepEqual(state.inlineComments, []);
  });
});

test('a clean delta advances the baseline without inline writes or automatic approval', async (t) => {
  for (const withHistory of [false, true]) await t.test(withHistory ? 'with evidence for both historical blockers' : 'without historical blockers', async () => {
    await withGitHub(async ({ state, env }) => {
      const { mode, files } = configureIncrementalReplay(state, env);
      const history = withHistory ? [
        { thread_id: 4725011058, status: 'fix_evidence_found', evidence: 'The changed guard now handles the missing entry.' },
        { thread_id: 4725149579, status: 'still_present', evidence: 'The changed branch still skips the required verification.' },
      ] : [];
      for (const item of history) {
        state.threads.push(historicalThread({ id: item.thread_id, sha: replayPrevious, resolved: false }));
      }
      const revision = await capture(mode);
      state.comments.push(persistentReview(replayHead, replayBase));
      const review = cleanReview(withHistory ? { history_recheck: history } : {});
      assert.equal(await approvalRevision({ ...mode, ...approvalEnv }, revision, review, incrementalProof(files)), undefined);
      assert.deepEqual(reviewWrites(state), []);
      assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), new RegExp(`^baseline_key=${replayHead} ${replayBase} main initial$`, 'mu'));
    });
  });
});

test('incomplete historical rechecks preserve the ordinary review and make the next push use the full diff', async (t) => {
  const known = { thread_id: 4725011058, status: 'fix_evidence_found', evidence: 'The changed guard now handles the missing entry.' };
  const other = 4725149579;
  const cases = {
    'missing history field': {},
    'unrelated thread': { history: [{ ...known, thread_id: other }] },
    'only one of two blockers is rechecked': { history: [known], extraBlocker: other },
    'insufficient evidence': { history: [{ ...known, status: 'insufficient_evidence' }] },
    'blank evidence': { history: [{ ...known, evidence: ' \t ' }] },
    'conflicting results': { history: [known, { ...known, status: 'still_present' }] },
    'duplicate results': { history: [known, known] },
  };
  for (const [name, { history, extraBlocker }] of Object.entries(cases)) await t.test(name, async () => {
    await withGitHub(async ({ state, env }) => {
      const { mode, files } = configureIncrementalReplay(state, env);
      state.threads.push(historicalThread({ id: known.thread_id, sha: replayPrevious, resolved: false }));
      if (extraBlocker) state.threads.push(historicalThread({ id: extraBlocker, sha: replayPrevious, resolved: false }));
      const revision = await capture(mode);
      assert.equal(JSON.parse(await readFile(revision.review_context, 'utf8')).mode, 'incremental');
      state.comments.push(persistentReview(replayHead, replayBase));
      const review = cleanReview({ history_recheck: history });
      assert.equal(await approvalRevision({ ...mode, ...approvalEnv }, revision, review, incrementalProof(files)), undefined);
      const output = await readFile(env.GITHUB_OUTPUT, 'utf8');
      assert.match(output, /^review_key=/mu);

      const laterHead = '7'.repeat(40);
      state.pr.head.sha = laterHead;
      state.compareResponse.base_commit.sha = replayHead;
      state.compareResponse.merge_base_commit.sha = replayHead;
      const priorKey = /^baseline_key=(.+)$/mu.exec(output)?.[1];
      state.attemptJobs['12345/1'] = [{ name: reviewJobName, run_id: 12345, run_attempt: 1, conclusion: 'success',
        steps: priorKey ? [{ name: `Confirm incremental baseline ${priorKey}`, conclusion: 'success' }] : [] }];
      const next = { ...mode, GITHUB_RUN_ID: '12346', EVENT_HEAD: laterHead,
        PR_AGENT_REVIEW_CONTEXT_PATH: mode.PR_AGENT_REVIEW_CONTEXT_PATH + '.next' };
      const refreshed = await capture(next);
      assert.equal(JSON.parse(await readFile(refreshed.review_context, 'utf8')).mode, 'full');
      assert.equal(priorKey, undefined);
      assert.deepEqual(reviewWrites(state), []);
    });
  });
});

test('a settled full review can still confirm a baseline with historical threads', async () => {
  await withGitHub(async ({ state, env }) => {
    const scoped = { ...env, PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
    const manual = await commentEvent(scoped, '/review');
    state.threads = [historicalThread({ resolved: false })];
    const revision = await capture(manual);
    state.comments.push(persistentReview(head, base));
    assert.equal(await approvalRevision(manual, revision, cleanReview()), undefined);
    assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^baseline_key=/mu);
  });
});

test('reruns inspect earlier attempts of the same run before reusing a baseline', async (t) => {
  const cases = [
    { name: 'a failed native attempt since the baseline', jobs: ['failure'], expected: 'full', firstUsedFull: true },
    { name: 'a later skipped attempt does not hide an earlier failure', jobs: ['failure', 'skipped'], expected: 'full' },
    { name: 'a missing previous review job', jobs: [null], expected: 'full' },
    { name: 'a known skipped prior review job', jobs: ['skipped'], expected: 'incremental' },
    { name: 'failure predates the latest confirmed summary', jobs: ['failure'], expected: 'incremental', older: true },
  ];
  for (const { name, jobs, expected, firstUsedFull, older } of cases) await t.test(name, async () => {
    await withGitHub(async ({ state, env }) => {
      const { mode } = configureIncrementalReplay(state, env);
      if (firstUsedFull) {
        state.threadStatus = 503;
        const first = await capture(mode);
        assert.equal(JSON.parse(await readFile(first.review_context, 'utf8')).mode, 'full');
        state.threadStatus = 200;
      }
      const completed = new Date(Date.now() + (older ? -30_000 : 30_000)).toISOString();
      const runAttempt = jobs.length + 1;
      state.runs[12345] = { id: 12345, run_attempt: runAttempt, event: 'workflow_run', status: 'in_progress', conclusion: null,
        display_title: `洛神 · PR #42 ${replayHead}`, updated_at: completed };
      for (const [index, conclusion] of jobs.entries()) {
        if (conclusion === null) continue;
        const attempt = index + 1;
        state.attemptJobs[`12345/${attempt}`] = [{ name: reviewJobName, run_id: 12345, run_attempt: attempt, status: 'completed',
          completed_at: completed, conclusion, steps: conclusion === 'skipped' ? [] : [{ name: 'Begin native review', conclusion: 'success' }] }];
      }
      const rerun = { ...mode, GITHUB_RUN_ATTEMPT: String(runAttempt), PR_AGENT_REVIEW_CONTEXT_PATH: mode.PR_AGENT_REVIEW_CONTEXT_PATH + '.rerun' };
      const revision = await capture(rerun);
      assert.equal(JSON.parse(await readFile(revision.review_context, 'utf8')).mode, expected);
      assert.ok(state.requests.some(({ url }) => url.includes('/actions/runs/12345/attempts/1/jobs')));
    });
  });
});

test('a later push checks previous runs whose latest attempt can hide a native review failure', async (t) => {
  const cases = [
    { name: 'stale rerun ends successfully after skipping review', status: 'completed', conclusion: 'success', simulateStaleRetry: true },
    { name: 'a rerun that failed without starting review', status: 'completed', conclusion: 'failure' },
    { name: 'a queued rerun', status: 'queued', conclusion: null },
    { name: 'a missing earlier job', status: 'completed', conclusion: 'success', prior: null },
    { name: 'the earlier job skipped review too', status: 'completed', conclusion: 'success', prior: 'skipped', expected: 'incremental' },
    { name: 'the earlier failure predates the confirmed summary', status: 'completed', conclusion: 'success', older: true, expected: 'incremental' },
  ];
  for (const { name, status, conclusion, simulateStaleRetry, prior = 'failure', older, expected = 'full' } of cases) {
    await t.test(name, async () => {
      await withGitHub(async ({ state, env }) => {
        const { mode } = configureIncrementalReplay(state, env);
        const failedHead = '8'.repeat(40);
        if (simulateStaleRetry) {
          const previous = { ...mode, GITHUB_RUN_ID: '13000', EVENT_HEAD: failedHead,
            PR_AGENT_REVIEW_CONTEXT_PATH: mode.PR_AGENT_REVIEW_CONTEXT_PATH + '.previous' };
          state.pr.head.sha = failedHead;
          state.threadStatus = 503;
          const first = await capture(previous);
          assert.equal(JSON.parse(await readFile(first.review_context, 'utf8')).mode, 'full');
          await assert.rejects(submit(previous, first, cleanReview()), /summary and review were not both refreshed/u);
          state.pr.head.sha = replayHead;
          state.threadStatus = 200;
          assert.deepEqual(await capture({ ...previous, GITHUB_RUN_ATTEMPT: '2' }), {});
        }
        const updated = new Date(Date.now() + 60_000).toISOString();
        state.runs[13000] = { id: 13000, run_attempt: 2, event: 'workflow_run', status, conclusion,
          display_title: `洛神 · PR #42 ${failedHead}`, updated_at: updated };
        if (prior) {
          const completed = new Date(Date.now() + (older ? -30_000 : 30_000)).toISOString();
          state.attemptJobs['13000/1'] = [{ name: reviewJobName, run_id: 13000, run_attempt: 1,
            status: 'completed', conclusion: prior, completed_at: completed,
            steps: prior === 'skipped' ? [] : [{ name: 'Begin native review', conclusion: 'success' }] }];
        }
        if (status === 'completed') {
          state.attemptJobs['13000/2'] = [{ name: reviewJobName, run_id: 13000, run_attempt: 2,
            status: 'completed', conclusion, completed_at: updated, steps: [] }];
        }
        const next = await capture(mode);
        assert.equal(JSON.parse(await readFile(next.review_context, 'utf8')).mode, expected);
        assert.ok(state.requests.some(({ url }) => url.includes('/actions/runs/13000/attempts/1/jobs')));
      });
    });
  }
});

test('a baseline on the first page requires verified workflow history from later pages', async (t) => {
  const cases = [
    { name: 'a failed rerun of an older run on the second page', outcome: 'failure', mode: 'full', jobRead: true },
    { name: 'a fully checked second page with no failure', outcome: 'success', mode: 'incremental', jobRead: true },
    { name: 'the second page is unavailable', status: 503, mode: 'full' },
    { name: 'the second page is shorter than reported', omitRun: true, mode: 'full' },
    { name: 'a run is repeated across the two pages', repeatRun: true, mode: 'full' },
    { name: 'the total count changes across pages', secondTotal: 102, mode: 'full' },
    { name: 'the total count exceeds the page budget', firstTotal: 10_001, readSecond: false, mode: 'full' },
  ];
  for (const row of cases) {
    const { name, outcome = 'success', mode: expected, jobRead, status, omitRun, repeatRun, readSecond = true,
      firstTotal = 101, secondTotal = 101 } = row;
    await t.test(name, async () => {
      await withGitHub(async ({ state, env }) => {
        const { mode } = configureIncrementalReplay(state, env);
        const confirmedAt = state.comments.at(-1).updated_at;
        const before = new Date(Date.parse(confirmedAt) - 60_000).toISOString();
        const after = new Date(Date.parse(confirmedAt) + 60_000).toISOString();
        const baseline = { id: 12101, run_attempt: 2, event: 'workflow_run', status: 'completed', conclusion: 'success',
          display_title: `洛神 · PR #42 ${replayPrevious}`, created_at: confirmedAt, updated_at: confirmedAt };
        const recent = Array.from({ length: 99 }, (_, index) => ({ ...baseline, id: 13100 - index,
          display_title: '洛神 · PR #17', created_at: after, updated_at: after }));
        const older = { ...baseline, id: 12000, created_at: before, updated_at: after, conclusion: outcome,
          display_title: `洛神 · PR #42 ${'8'.repeat(40)}` };
        const secondPage = omitRun ? [] : [repeatRun ? baseline : older];
        state.runHistoryPages = {
          1: { data: { workflow_runs: [...recent, baseline], total_count: firstTotal } },
          2: { status, data: { workflow_runs: secondPage, total_count: secondTotal } },
        };
        state.attemptJobs['12000/1'] = [{ name: reviewJobName, run_id: 12000, run_attempt: 1, status: 'completed',
          conclusion: 'success', completed_at: before, steps: [] }];
        state.attemptJobs['12000/2'] = [{ name: reviewJobName, run_id: 12000, run_attempt: 2, status: 'completed',
          conclusion: outcome, completed_at: after, steps: [{ name: 'Begin native review', conclusion: 'success' }] }];

        const revision = await capture(mode);
        const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
        assert.equal(context.mode, expected);
        assert.equal(context.previousHead, expected === 'incremental' ? replayPrevious : undefined);
        assert.equal(state.requests.some(({ url }) => url.includes('/actions/workflows/pr-agent.yml/runs?per_page=100&page=2')), readSecond);
        if (jobRead) {
          const attempt = outcome === 'failure' ? 2 : 1;
          assert.ok(state.requests.some(({ url }) => url.includes(`/actions/runs/12000/attempts/${attempt}/jobs`)));
        }
      });
    });
  }
});

test('an unconfirmed newest review, invalid delta or missing thread state falls back to full review', async (t) => {
  const cases = {
    'latest attempt has no successful marker': (state) => state.comments.push({
      ...persistentReview('c'.repeat(40), replayBase, { runId: '13000' }), updated_at: new Date(Date.now() + 3000).toISOString(),
    }),
    'newer native attempt failed before updating the old summary': (state) => {
      const completed = new Date(Date.now() + 3000).toISOString();
      state.runs[13000] = { id: 13000, run_attempt: 1, event: 'workflow_run', status: 'completed', conclusion: 'failure',
        display_title: `洛神 · PR #42 ${'d'.repeat(40)}`, updated_at: completed };
      state.attemptJobs['13000/1'] = [{ name: reviewJobName, run_id: 13000, run_attempt: 1, status: 'completed',
        conclusion: 'failure', completed_at: completed,
        steps: [{ name: 'Begin native review', conclusion: 'success' }] }];
    },
    'rebase or force push': (state) => { state.compareResponse.merge_base_commit.sha = base; },
    'raw diff lacks compared rows': (state) => { state.compareDiff = state.compareDiff.replace('+new row', '+different'); },
    'GraphQL temporarily unavailable': (state) => { state.threadStatus = 503; },
    'GraphQL partial data with errors': (state) => { state.threadErrors = [{ type: 'FORBIDDEN' }]; },
    'twenty-one open blockers cannot fit': (state) => {
      state.threads = Array.from({ length: 21 }, (_, index) => historicalThread({ id: 1000 + index, resolved: false }));
    },
  };
  for (const [name, change] of Object.entries(cases)) await t.test(name, async () => {
    await withGitHub(async ({ state, env }) => {
      const { mode } = configureIncrementalReplay(state, env);
      change(state);
      const revision = await capture(mode);
      const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
      assert.equal(context.mode, 'full');
      assert.equal(context.previousHead, undefined);
    });
  });
});

test('the native publisher checks subsequent GraphQL pages and the current attempt marker', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
    state.threadPages = {
      first: { totalCount: 1, nodes: [], pageInfo: { hasNextPage: true, endCursor: 'next' } },
      next: { totalCount: 1, nodes: [historicalThread()], pageInfo: { hasNextPage: false, endCursor: null } },
    };
    const revision = await capture(mode);
    const reviewContext = JSON.parse(await readFile(revision.review_context, 'utf8'));
    assert.equal(reviewContext.threads.length, 1);
    state.comments.push(persistentReview(head, base, { attempt: '7' }));
    await assert.rejects(submit(mode, revision, cleanReview()), /summary and review were not both refreshed/u);
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('a modified-file deletion publishes an explicitly scoped LEFT comment', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    state.files[0].patch = '@@ -1,2 +1 @@\n function count() {\n-  runRequiredCheck();';
    const output = prioritizedReview('P1', {
      issue_header: '[P1] [LEFT 2-2] Required check removed', start_line: 0, end_line: 0,
    });
    await submit(env, revision, output);
    const [write] = reviewWrites(state);
    assert.equal(write?.body.event, 'COMMENT');
    assert.deepEqual(write.body.comments.map(({ path, line, side }) => ({ path, line, side })),
      [{ path: 'src/example.js', line: 2, side: 'LEFT' }]);
  });
});

test('LEFT publication is scoped to the target commit when head and finding stay the same', async () => {
  await withGitHub(async ({ state, env }) => {
    const result = JSON.parse(prioritizedReview('P1'));
    result.key_issues_to_review.push({ ...result.key_issues_to_review[0],
      issue_header: '[P1] [LEFT 2-2] Required check removed', start_line: 0, end_line: 0 });
    const output = JSON.stringify(result);
    const original = await capture(env);
    await submit(env, original, output);
    await submit(env, original, output);
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.comments.map(({ side }) => side)), [['RIGHT', 'LEFT']]);

    const advanced = 'e'.repeat(40);
    state.pr.base.sha = state.refs.main = advanced;
    const current = await capture(env);
    assert.equal(current.head, original.head);
    assert.equal(current.base, advanced);
    state.comments = [freshComment('pr-agent:describe:persistent'), freshComment('pr-agent:review:full')];
    await submit(env, current, output);
    await submit(env, current, output);

    assert.deepEqual(reviewWrites(state).map(({ body }) => body.comments.map(({ side }) => side)), [['RIGHT', 'LEFT'], ['LEFT']]);
    const targets = state.inlineComments.filter(({ side }) => side === 'LEFT').map(({ body }) =>
      /<!-- heluo-forge-pr-agent-comment-base:v1 ([a-f0-9]{40}) -->/u.exec(body)?.[1]);
    assert.deepEqual(targets, [base, advanced]);
  });
});

test('a legacy LEFT comment without a target marker cannot suppress a scoped comment', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    const output = prioritizedReview('P1', {
      issue_header: '[P1] [LEFT 2-2] Required check removed', start_line: 0, end_line: 0,
    });
    await submit(env, revision, output);
    const [legacy] = state.inlineComments;
    legacy.body = legacy.body.replace(/<!-- heluo-forge-pr-agent-comment-base:v1 [a-f0-9]{40} -->\n\n/u, '');
    await submit(env, revision, output);
    await submit(env, revision, output);
    assert.equal(reviewWrites(state).length, 2);
    assert.match(state.inlineComments[1].body, new RegExp(`comment-base:v1 ${base}`, 'u'));
  });
});

test('ambiguous findings stay in the already published summary', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    for (const issue of [
      { issue_header: '[P1] Unspecified side' },
      { end_line: 4 },
      { relevant_file: 'src/absent.js' },
      { issue_content: '' },
    ]) {
      await writeFile(env.GITHUB_OUTPUT, '');
      await submit(env, revision, prioritizedReview('P1', issue));
      assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^review_key=[a-f0-9]{40} main$/mu);
    }
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('a manual review with arguments stays on the upstream command path', async () => {
  await withGitHub(async ({ state, env }) => {
    for (const command of ['/review -i', '/review --pr_reviewer.extra_instructions=override']) {
      const manual = await commentEvent(env, command);
      const revision = await capture(manual);
      assert.equal(revision.upstream_inline, 'true');
      await submit(manual, revision, prioritizedReview('P1'));
    }
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('a quoted or uppercase review command without options uses the same side-aware publisher', async () => {
  await withGitHub(async ({ state, env }) => {
    const manual = await commentEvent(env, '/"ReVIEW"');
    const revision = await capture(manual);
    assert.equal(revision.upstream_inline, 'false');
    await submit(manual, revision, prioritizedReview('P1'));
    assert.equal(reviewWrites(state)[0]?.body.event, 'COMMENT');
  });
});

test('retries reuse exactly matching comments already posted by the bot to this head', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    const output = prioritizedReview('P1');
    await submit(env, revision, output);
    state.inlineComments.unshift(...Array.from({ length: 100 }, () =>
      ({ ...state.inlineComments[0], user: { login: 'other-person' } })));
    await submit(env, revision, output);
    assert.equal(reviewWrites(state).length, 1);
    assert.ok(state.requests.some(({ url }) => url.endsWith('/comments?per_page=100&page=2')));
  });
});

test('a head push while reading comment history prevents publication to the old revision', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    state.headAfterInlineList = 'c'.repeat(40);
    await assert.rejects(submit(env, revision, prioritizedReview('P1')), /PR revision changed during review/u);
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('only an authenticated standalone maintainer command can post a native change request', async () => {
  await withGitHub(async ({ state, env }) => {
    const manual = await commentEvent(env, '/request-changes P1 ' + head + ' ' + base + ' main');
    state.permission = 'read';
    await assert.rejects(capture(manual), /cannot request changes/u);
    assert.deepEqual(reviewWrites(state), []);
    state.permission = 'write';
    assert.deepEqual(await capture(manual), {});
    assert.equal(state.reviews[0].state, 'CHANGES_REQUESTED');
    assert.doesNotMatch(state.reviews[0].body, /尚待确认/u);
    assert.match(state.reviews[0].body, /仓库维护者/u);
    await capture({ ...manual, GITHUB_RUN_ATTEMPT: '2' });
    assert.equal(reviewWrites(state).filter(({ method }) => method === 'POST').length, 1);
  });
});

test('a clean model review does not dismiss an earlier formal review', async () => {
  await withGitHub(async ({ state, env }) => {
    const earlier = { id: 100, state: 'CHANGES_REQUESTED', user: { login: 'github-actions[bot]' },
      commit_id: head, body: '<!-- heluo-forge-pr-agent-priority-rc:v1 ' + head + ' ' + base + ' -->' };
    state.reviews.push(earlier);
    await submit(env, await capture(env), '{"merge_recommendation":"no_concerns_found"}');
    assert.deepEqual(reviewWrites(state), []);
    assert.equal(earlier.state, 'CHANGES_REQUESTED');
  });
});

test('PR lifecycle events and pushes run the summary and review in separate steps', async () => {
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  assert.match(settings, /push_commands = \["\/describe", "\/review"\]/u);
  assert.match(settings, /publish_description_as_comment_persistent = true/u);
  const summary = stepDefinition('Run PR-Agent summary');
  const review = stepDefinition('Run PR-Agent');
  assert.match(summary, /GITHUB_ACTION_CONFIG__AUTO_DESCRIBE: "true"/u);
  assert.match(summary, /GITHUB_ACTION_CONFIG__AUTO_REVIEW: "false"/u);
  assert.match(summary, /GITHUB_ACTION_CONFIG__PUSH_COMMANDS: "\/describe"/u);
  assert.match(review, /GITHUB_ACTION_CONFIG__AUTO_DESCRIBE: "false"/u);
  assert.match(review, /GITHUB_ACTION_CONFIG__AUTO_REVIEW: "true"/u);
  assert.match(review, /GITHUB_ACTION_CONFIG__PUSH_COMMANDS: "\/review"/u);
});

test('a push fails when either persistent summary or review was not refreshed', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    const fresh = (marker) => ({
      user: { login: 'github-actions[bot]' },
      updated_at: new Date(Date.now() + 1000).toISOString(),
      body: `<!-- ${marker} -->`,
    });
    const summary = fresh('pr-agent:describe:persistent');
    const review = fresh('pr-agent:review:full');
    const output = JSON.stringify({ merge_recommendation: 'no_concerns_found' });
    state.comments = [...Array.from({ length: 100 }, () => fresh('unrelated')), summary, review];
    await submit({ ...env, EVENT_ACTION: 'synchronize' }, revision, output);
    summary.updated_at = '2020-01-01T00:00:00Z';
    await assert.rejects(submit({ ...env, EVENT_ACTION: 'synchronize' }, revision, output));
    summary.updated_at = review.updated_at;
    review.body = '<!-- an unrelated comment -->';
    await assert.rejects(submit({ ...env, EVENT_ACTION: 'synchronize' }, revision, output));
    review.body = '<!-- pr-agent:review:full -->';
    review.user.login = 'other';
    await assert.rejects(submit({ ...env, EVENT_ACTION: 'synchronize' }, revision, output));
    review.user.login = 'github-actions[bot]';
    state.headAfterCommentList = 'd'.repeat(40);
    await assert.rejects(submit({ ...env, EVENT_ACTION: 'synchronize' }, revision, output));
  });
});

test('incidental issue references do not become whole-ticket compliance requirements', async () => {
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  assert.match(settings, /require_ticket_analysis_review = false/u);
  assert.match(workflow, /PR_REVIEWER__REQUIRE_TICKET_ANALYSIS_REVIEW: "false"/u);
});

test('a finding absent from a later AI review is not labeled automatically resolved', async () => {
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  assert.match(settings, /persistent_finding_state = false/u);
  assert.match(workflow, /PR_REVIEWER__PERSISTENT_FINDING_STATE: "false"/u);
});

test('updating the persistent review does not add a redundant notification', async () => {
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  assert.match(settings, /final_update_message = false/u);
  assert.match(workflow, /PR_REVIEWER__FINAL_UPDATE_MESSAGE: "false"/u);
});
