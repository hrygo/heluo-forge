/**
 * Approval policy, workflow diagnostics, and eligibility contracts.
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

test('the automatic trigger has read-only permissions and the publisher uses the default-branch workflow', async () => {
  assert.match(workflow, /^  workflow_run:\n    workflows: \[pr-agent-signal\]\n    types: \[completed\]$/mu);
  assert.doesNotMatch(workflow, /^  pull_request:/mu);
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}\n\s+persist-credentials: false/u);
  assert.match(workflow, /^ {6}ARTIFACTS__ENABLE: "false"$/mu);
  assert.match(workflow, /^ {6}ARTIFACTS__TARGET_COMMANDS: '\[\]'$/mu);
  const signal = await readFile(new URL('../.github/workflows/pr-agent-signal.yml', import.meta.url), 'utf8');
  assert.match(signal, /^  pull_request:/mu);
  assert.match(signal, /^permissions:\n  contents: read$/mu);
  assert.doesNotMatch(signal, /secrets\.|\bwrite\b|actions\/checkout/u);
});

test('approval diagnostics distinguish a queued review from GitHub posting an approval', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const decision = await approvalRevision(mode, await capture(mode), cleanReview());
    assert.equal(decision?.allowApproval, true);
    const queued = await readFile(env.GITHUB_STEP_SUMMARY, 'utf8');
    assert.match(queued, /Validate.*queued/u);
    assert.doesNotMatch(queued, /\bapproved\b/u);
    assert.deepEqual(reviewWrites(state), []);

    const { stdout } = await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(decision) });
    const summary = await readFile(env.GITHUB_STEP_SUMMARY, 'utf8');
    assert.match(summary, /Approve.*approved/u);
    assert.match(stdout, /"status":"approved"/u);
    assert.doesNotMatch(summary, /approval-test-token/u);
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['APPROVE']);
  });
});

test('a diff change behind the same head rejects approval coverage', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const revision = await capture(mode);
    state.files = [{ ...state.files[0], patch: '@@ -1,2 +1,2 @@\n-old row\n+rewritten row\n' }];
    assert.equal(await approvalRevision(mode, revision, cleanReview()), undefined);
    assert.match(await readFile(mode.GITHUB_STEP_SUMMARY, 'utf8'), /coverage_unverified/u);
  });
});

test('approval diagnostics record missing coverage and branch protection without changing the review summary', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' };
    const captured = await capture(mode);
    assert.equal(await approvalRevision(mode, captured, cleanReview(), null), undefined);
    const labelled = await readFile(env.GITHUB_STEP_SUMMARY, 'utf8');
    assert.match(labelled, /覆盖证明未通过（缺少覆盖证明） · `coverage_unverified:missing`/u);
    const decision = await approvalRevision(mode, captured, cleanReview());
    state.approvalProtection.enforce_admins.enabled = false;

    const { stdout } = await execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(decision) });
    assert.match(stdout, /"approvalGateReasons":\["protection_policy_mismatch"\]/u);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /protection_policy_mismatch/u);
    assert.deepEqual(reviewWrites(state), []);
    assert.equal(state.requests.some(({ method, url }) => method !== 'GET' && url.includes('/issues/42/comments')), false);
  });
});

test('the approval job reports an early workflow failure in the Actions summary', () => {
  const approvalJob = workflow.split('\n  auto-approve-reviewed-pr:\n')[1] ?? '';
  const report = stepDefinition('Report an early approval job failure');
  assert.match(approvalJob, /\n {8}id: reconcile_approval\n/u);
  assert.match(report, /failure\(\) && steps\.reconcile_approval\.outcome != 'failure'/u);
  assert.match(report, /批准作业准备失败 · `approval_job_setup_failed`/u);
  assert.match(report, /\$GITHUB_STEP_SUMMARY/u);
});

test('the approval credential is available only in the trusted, protected approval job', () => {
  const approvalJob = workflow.split('\n  auto-approve-reviewed-pr:\n')[1] ?? '';
  assert.match(workflow, /^  push:\n    branches: \[main\]$/mu);
  assert.match(workflow, /^  branch_protection_rule:\n    types: \[created, edited, deleted\]$/mu);
  assert.match(workflow, /^  schedule:\n    - cron: '17 \* \* \* \*'$/mu);
  assert.match(approvalJob, /^    needs: run-luoshen-review$/mu);
  assert.match(approvalJob, /vars\.PR_AGENT_AUTO_APPROVE == 'true'/u);
  assert.match(approvalJob, /vars\.PR_AGENT_APPROVAL_APP_CLIENT_ID != ''/u);
  assert.match(approvalJob, /github\.event_name == 'schedule' \|\|\s+\(needs\.run-luoshen-review\.outputs\.approval_revision != ''/u);
  assert.match(approvalJob, /github\.ref == 'refs\/heads\/main'/u);
  assert.match(approvalJob, /needs\.run-luoshen-review\.outputs\.approval_revision != ''/u);
  assert.match(approvalJob, /^    environment: luoshen-approval$/mu);
  assert.match(approvalJob, /^    permissions:\n      actions: read\n      contents: read\n      pull-requests: read$/mu);
  assert.match(approvalJob, /ref: \$\{\{ github\.sha \}\}\n\s+persist-credentials: false/u);
  assert.doesNotMatch(approvalJob, /docker:|OPENAI|download-artifact/u);
  assert.equal((workflow.match(/secrets\.PR_AGENT_APPROVAL_APP_PRIVATE_KEY/gu) ?? []).length, 1);
  assert.doesNotMatch(workflow, /secrets\.PR_AGENT_APPROVAL_TOKEN/u);
  assert.match(approvalJob, /actions\/create-github-app-token@[a-f0-9]{40}/u);
  assert.match(approvalJob, /permission-pull-requests: write\n\s+permission-administration: read/u);
  assert.match(approvalJob, /PR_AGENT_HUMAN_CODEOWNERS: \$\{\{ vars\.PR_AGENT_HUMAN_CODEOWNERS \}\}/u);
  const approvalStep = stepDefinition('Reconcile or approve the reviewed PR revision');
  assert.match(approvalStep, /PR_AGENT_APPROVAL_TOKEN: \$\{\{ steps\.approval_app\.outputs\.token \}\}/u);
  assert.match(approvalStep, /PR_AGENT_APPROVAL_APP_SLUG: \$\{\{ steps\.approval_app\.outputs\.app-slug \}\}/u);
  assert.match(approvalStep, /PR_AGENT_APPROVAL_EXPECTED_APP_SLUG: \$\{\{ vars\.PR_AGENT_APPROVAL_EXPECTED_APP_SLUG \}\}/u);
  assert.match(stepDefinition('Run PR-Agent summary'), /args: \/github\/workspace\/scripts\/pr-agent-coverage\.py/u);
  assert.match(stepDefinition('Run PR-Agent'), /with: \*pr_agent_entrypoint/u);
  assert.match(stepDefinition('Run PR-Agent'), /PR_AGENT_COVERAGE_PATH: [^\n]+\.pr-agent-coverage-/u);
  assert.match(stepDefinition('Validate PR-Agent review'), /PR_AGENT_COVERAGE_PATH: [^\n]+-initial\.json/u);
  assert.match(stepDefinition('Validate refreshed PR-Agent review'), /PR_AGENT_COVERAGE_PATH: [^\n]+-retry\.json/u);
});

test('the review job fails only for publication failure from the effective validation step', () => {
  const output = /^ {6}publication_failed: \$\{\{ (.*) \}\}$/mu.exec(workflow)?.[1];
  const report = stepDefinition('Report incomplete review publication');
  const condition = /^ {8}if: \$\{\{ (.*) \}\}$/mu.exec(report)?.[1];
  assert.ok(output);
  assert.ok(condition);
  assert.match(report, /^ {10}exit 1$/mu);
  const jobOutput = new Function('steps', `return (${output});`);
  const failJob = new Function('steps', 'cancelled', `return (${condition});`);
  for (const [retry, first, second, failed] of [
    ['', '', '', false], ['', '', 'true', false], ['', 'true', '', true],
    ['true', 'true', '', false], ['true', '', 'true', true],
  ]) {
    const steps = {
      validation: { outputs: { retry, publication_failed: first } },
      retry_validation: { outputs: { publication_failed: second } },
    };
    assert.equal(jobOutput(steps) === 'true', failed);
    assert.equal(failJob(steps, () => false), failed);
    assert.equal(failJob(steps, () => true), false);
  }
});

test('a failed review job only forwards an explicit publication failure for withdrawal', () => {
  const approvalJob = workflow.split('\n  auto-approve-reviewed-pr:\n')[1] ?? '';
  const condition = /^ {4}if: >-\n((?: {6}.*\n)+)/mu.exec(approvalJob)?.[1];
  const mint = stepDefinition('Mint the dedicated Luoshen approval token');
  const mintCondition = /^ {8}if: \$\{\{ (.*) \}\}$/mu.exec(mint)?.[1];
  assert.ok(condition);
  assert.ok(mintCondition);
  const jsCondition = (value) => value.replace(/\bneeds\.([A-Za-z_][\w-]*)/gu, "needs['$1']");
  const approves = new Function('github', 'needs', 'vars', 'cancelled', 'fromJSON', `return (${jsCondition(condition)});`);
  const mints = new Function('github', 'needs', 'fromJSON', `return (${jsCondition(mintCondition)});`);
  const github = { ref: 'refs/heads/main', event_name: 'issue_comment', run_attempt: '2' };
  const needs = (result, publication_failed, allowApproval, runAttempt = '2') => ({ 'run-luoshen-review': { result, outputs: {
    publication_failed, approval_revision: allowApproval === undefined ? '' : JSON.stringify({ allowApproval, runAttempt }),
  } } });
  const runs = (input, enabled = true, cancelled = false) => approves(github, input, {
    PR_AGENT_APPROVAL_APP_CLIENT_ID: 'app-id', PR_AGENT_AUTO_APPROVE: String(enabled),
  }, () => cancelled, JSON.parse);

  assert.equal(runs(needs('failure', 'true', false), false), true);
  assert.equal(runs(needs('failure', 'true', true)), false);
  assert.equal(runs(needs('failure', '', false)), false);
  assert.equal(runs(needs('failure', 'true')), false);
  assert.equal(runs(needs('failure', 'true', false), true, true), false);
  assert.equal(runs(needs('success', '', false), false), true);
  assert.equal(runs(needs('success', '', true)), true);
  assert.equal(runs(needs('success', 'true', true)), false);
  assert.equal(runs(needs('success', '', true), false), false);
  assert.equal(runs(needs('success', '', true, '1')), false);
  const staleWithdrawal = needs('failure', 'true', false, '1');
  assert.equal(runs(staleWithdrawal), true);
  assert.equal(mints(github, staleWithdrawal, JSON.parse), false);
  assert.equal(mints(github, needs('failure', 'true', false), JSON.parse), true);
});

test('a complete automatic or bare review with zero findings or P3 only emits an approval for that revision', async () => {
  await withGitHub(async ({ state, env }) => {
    const automatic = { ...env, ...approvalEnv };
    const expected = { prNumber: 42, head, base, baseRef: 'main', allowApproval: true,
      runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, mode: 'full', invocation: 'initial' };
    assert.deepEqual(await approvalRevision(automatic, await capture(automatic), cleanReview()), expected);
    const manual = await commentEvent(automatic, '/review');
    const issue = JSON.parse(prioritizedReview('P3')).key_issues_to_review[0];
    assert.deepEqual(await approvalRevision(manual, await capture(manual),
      cleanReview({ key_issues_to_review: [issue] })), expected);
    assert.deepEqual(reviewWrites(state), []);
    assert.equal(state.approverRequests, undefined);
  });
});

test('the existing approval switch alone cannot approve newly eligible verdicts or diff shapes', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_EXPANDED_APPROVAL: '' };
    const revision = await capture(mode);
    assert.equal((await approvalRevision(mode, revision, cleanReview()))?.allowApproval, true);
    const p2 = JSON.parse(prioritizedReview('P2')).key_issues_to_review[0];
    assert.equal(await approvalRevision(mode, revision, cleanReview({ key_issues_to_review: [p2] })), undefined);
    assert.equal(await approvalRevision(mode, revision, cleanReview({ security_concerns: '无安全问题' })), undefined);
    const asset = 'docs/assets/test/logo.png';
    state.files.push({ filename: asset, status: 'added', additions: 0, deletions: 0 });
    state.pr.changed_files++;
    state.diff += `diff --git a/${asset} b/${asset}\nnew file mode 100644\nindex 0000000..aabbccd\nBinary files /dev/null and b/${asset} differ\n`;
    assert.equal(await approvalRevision(mode, revision, cleanReview(), { excludedFiles: [asset] }), undefined);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /expanded_approval_disabled/u);
    assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^baseline_key=/mu);
    assert.equal((await approvalRevision({ ...mode, PR_AGENT_EXPANDED_APPROVAL: 'true' },
      revision, cleanReview(), { excludedFiles: [asset] }))?.allowApproval, true);

    const removed = { filename: 'src/obsolete.js', status: 'removed', additions: 0, deletions: 1,
      patch: '@@ -1 +0,0 @@\n-unused\n' };
    state.files = [removed];
    state.pr.changed_files = 1;
    state.diff = 'diff --git a/src/obsolete.js b/src/obsolete.js\n' +
      'deleted file mode 100644\nindex 9aabbcc..0000000\n--- a/src/obsolete.js\n+++ /dev/null\n' + removed.patch;
    const proof = { files: [{ path: removed.filename, status: 'removed', left: digest('1\tunused\n'), right: digest('') }] };
    assert.equal(await approvalRevision(mode, revision, cleanReview(), proof), undefined);
    assert.equal((await approvalRevision({ ...mode, PR_AGENT_EXPANDED_APPROVAL: 'true' },
      revision, cleanReview(), proof))?.allowApproval, true);
  });
});

test('a severe, ambiguous, or capped finding list does not emit an approval', async () => {
  await withGitHub(async ({ env }) => {
    const mode = { ...env, ...approvalEnv };
    const revision = await capture(mode);
    const finding = (priority) => JSON.parse(prioritizedReview(priority)).key_issues_to_review[0];
    for (const overrides of [
      ...['P0', 'P1', 'P4'].map((priority) => ({ key_issues_to_review: [finding(priority)] })),
      { key_issues_to_review: undefined },
      { key_issues_to_review: 'No issues' },
      { key_issues_to_review: [null] },
      { key_issues_to_review: [{ issue_header: '[P2] Missing finding fields', issue_content: 'A boundary is affected.' }] },
      { key_issues_to_review: [{ ...finding('P2'), relevant_file: '../outside.js' }] },
      { key_issues_to_review: [{ ...finding('P2'), start_line: '2' }] },
      { key_issues_to_review: [{ ...finding('P2'), start_line: 0, end_line: 2 }] },
      { key_issues_to_review: [{ ...finding('P3'), issue_header: '[P3] [P1] Ambiguous priority' }] },
      { key_issues_to_review: Array.from({ length: 10 }, () => finding('P3')) },
      { merge_recommendation: 'needs_review' },
      { security_concerns: 'A concern needs verification' },
      { security_concerns: undefined },
    ]) {
      assert.equal(await approvalRevision(mode, revision, cleanReview(overrides)), undefined, JSON.stringify(overrides));
    }
  });
});

test('approval counts raw P2 findings before rendering and preserves the ten-finding cap', async () => {
  await withGitHub(async ({ env }) => {
    const mode = { ...env, ...approvalEnv };
    const revision = await capture(mode);
    const finding = (priority) => JSON.parse(prioritizedReview(priority)).key_issues_to_review[0];
    const report = (p2, p3) => cleanReview({
      key_issues_to_review: [...Array.from({ length: p2 }, () => finding('P2')),
        ...Array.from({ length: p3 }, () => finding('P3'))],
    });
    assert.ok(await approvalRevision(mode, revision, report(3, 0)));
    assert.ok(await approvalRevision(mode, revision, report(3, 3)));
    assert.equal(await approvalRevision(mode, revision, report(4, 0)), undefined);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'),
      /P2 条数达到人工复核门槛 · `p2_threshold_reached`/u);
    assert.equal(await approvalRevision(mode, revision, report(3, 7)), undefined);
  });
});

test('only a fresh complete review can emit an approval, independently of comment publication', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv };
    const manual = await commentEvent(mode, '/review');
    const revision = await capture(manual);
    // A refreshed public comment cannot substitute for this invocation's missing or mismatched file output.
    for (const evidence of [
      null,
      { version: undefined, markdown: 'No coverage warnings' },
      { review: JSON.parse(prioritizedReview('P1')) },
      { pr: { provider: 'github', number: 42, repo: repository, head: 'c'.repeat(40), base, baseRef: 'main' } },
      { pr: { provider: 'github', number: 43, repo: repository, head, base, baseRef: 'main' } },
      { invocation: 'retry' },
      { runAttempt: '2' },
      { files: [] },
    ]) {
      assert.equal(await approvalRevision(manual, revision, cleanReview(), evidence), undefined);
    }
    assert.equal(await approvalRevision({ ...manual, PR_AGENT_AUTO_APPROVE: '' }, revision, cleanReview()), undefined);
    const configuredReview = await commentEvent(mode, '/review --pr_reviewer.num_max_findings=1');
    assert.equal(await approvalRevision(configuredReview, revision, cleanReview()), undefined);
    await commentEvent(mode, '/review');
    state.pr.draft = true;
    assert.equal(await approvalRevision(manual, revision, cleanReview()), undefined);
    state.pr.draft = false;
    state.pr.user = approver;
    assert.equal(await approvalRevision(manual, revision, cleanReview()), undefined);
  });
});

test('a complete scoped review with approval disabled or a draft still cannot authorize approval', async (t) => {
  for (const scenario of ['approval disabled', 'draft']) await t.test(scenario, async () => {
    await withGitHub(async ({ state, env }) => {
      const scoped = { ...env, ...approvalEnv, PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
      if (scenario === 'approval disabled') scoped.PR_AGENT_AUTO_APPROVE = 'false';
      if (scenario === 'draft') state.pr.draft = true;
      const manual = await commentEvent(scoped, '/review');
      const revision = await capture(manual);
      state.comments.push(persistentReview(head, base));
      assert.equal(await approvalRevision(manual, revision, cleanReview()), undefined);
      assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^baseline_key=/mu);
      assert.deepEqual(reviewWrites(state), []);
    });
  });
});

test('an independently incomplete GitHub diff cannot authorize an approval', async () => {
  await withGitHub(async ({ state, env }) => {
    const manual = await commentEvent({ ...env, ...approvalEnv }, '/review');
    const revision = await capture(manual);
    const [original] = state.files;
    for (const files of [
      [],
      [{ ...original, patch: undefined }],
      [{ ...original, patch: '@@ -1,2 +1,2 @@\n function count() {\n-  return 1;' }],
      [{ ...original, additions: 2 }],
    ]) {
      state.files = files;
      assert.equal(await approvalRevision(manual, revision, cleanReview()), undefined);
    }
    assert.equal(state.diffReads, 0);
  });
});

test('matching review text requires evidence that the file mode was unchanged', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv };
    const revision = await capture(mode);
    state.diff = exampleDiff.replace('index e652251..1843a8d 100644', 'old mode 100644\nnew mode 100755\nindex e652251..1843a8d');
    assert.equal(await approvalRevision(mode, revision, cleanReview()), undefined);
    assert.equal(state.diffReads, 1);
    assert.match(await readFile(mode.GITHUB_OUTPUT, 'utf8'), /^review_key=[a-f0-9]{40} main$/mu);

    state.diff = exampleDiff;
    assert.equal((await approvalRevision(mode, revision, cleanReview()))?.allowApproval, true);
    assert.equal(state.diffReads, 2);
  });
});

test('a pure rename approval uses blobs from the merge base and head, with unchanged regular mode', async () => {
  await withGitHub(async ({ state, env }) => {
    const mergeBase = 'e'.repeat(40);
    const priorTree = '1'.repeat(40);
    const nextTree = '2'.repeat(40);
    const srcTree = '3'.repeat(40);
    const destTree = '4'.repeat(40);
    const blob = '5'.repeat(40);
    state.files = [{ filename: 'dest/tool', previous_filename: 'src/tool', status: 'renamed', additions: 0, deletions: 0 }];
    state.diff = 'diff --git a/src/tool b/dest/tool\nsimilarity index 100%\nrename from src/tool\nrename to dest/tool\n';
    state.compareResponse = { status: 'diverged', base_commit: { sha: base }, merge_base_commit: { sha: mergeBase } };
    state.gitCommits = { [mergeBase]: { sha: mergeBase, tree: { sha: priorTree } }, [head]: { sha: head, tree: { sha: nextTree } } };
    state.gitTrees = {
      [priorTree]: { sha: priorTree, truncated: false, tree: [{ path: 'src', type: 'tree', mode: '040000', sha: srcTree }] },
      [nextTree]: { sha: nextTree, truncated: false, tree: [{ path: 'dest', type: 'tree', mode: '040000', sha: destTree }] },
      [srcTree]: { sha: srcTree, truncated: false, tree: [{ path: 'tool', type: 'blob', mode: '100755', sha: blob }] },
      [destTree]: { sha: destTree, truncated: false, tree: [{ path: 'tool', type: 'blob', mode: '100755', sha: blob }] },
    };
    const evidence = { files: [{ path: 'dest/tool', previousPath: 'src/tool', status: 'renamed', left: digest(''), right: digest('') }] };
    const revision = await capture(env);
    assert.ok(await approvalRevision({ ...env, ...approvalEnv }, revision, cleanReview(), evidence));
    assert.ok(state.requests.some(({ url }) => url.endsWith('/git/commits/' + mergeBase)));
    assert.ok(!state.requests.some(({ url }) => url.endsWith('/git/commits/' + base)));
    state.gitTrees[destTree].tree[0].mode = '100644';
    assert.equal(await approvalRevision({ ...env, ...approvalEnv }, revision, cleanReview(), evidence), undefined);
    state.gitTrees[destTree].tree[0].mode = '100755';
    state.gitTrees[destTree].truncated = true;
    assert.equal(await approvalRevision({ ...env, ...approvalEnv }, revision, cleanReview(), evidence), undefined);
  });
});

test('sensitive paths on either side block approvals and trigger a withdrawal even when publication is unverified', async () => {
  await withGitHub(async ({ state, env }) => {
    state.files = [{ ...state.files[0], status: 'renamed', previous_filename: '.github/workflows/old.yml' }];
    const revision = await capture(env);
    const receipt = '洛神自动审批。完整审查未发现 P0、P1 或 P2 问题。\n\n' +
      '<!-- heluo-forge-pr-agent-approval:v1 42 ' + head + ' ' + base + ' bWFpbg -->';
    state.reviews.push({ id: 101, commit_id: head, state: 'APPROVED', user: approver, body: receipt });
    state.comments = [];
    const decision = await approvalRevision({ ...env, ...approvalEnv }, revision, cleanReview(), null);
    assert.equal(decision?.allowApproval, false);
    const summary = await readFile(env.GITHUB_STEP_SUMMARY, 'utf8');
    assert.match(summary, /sensitive_path_guard:workflows/u);
    assert.doesNotMatch(summary, /old\.yml/u);
  });
});
