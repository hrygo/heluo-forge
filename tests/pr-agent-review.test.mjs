/**
 * Approval policy and workflow contracts.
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
