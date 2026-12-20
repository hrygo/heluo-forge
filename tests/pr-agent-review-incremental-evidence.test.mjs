/**
 * Incremental replay, resolved-thread evidence, finding budgets, and scopes.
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

test('a matching baseline step from the wrong workflow, branch or PR cannot authorize delta review', async (t) => {
  for (const [name, fields] of [
    ['a different workflow', { path: '.github/workflows/other.yml' }],
    ['a different checkout branch', { head_branch: 'topic' }],
    ['a different triggering event', { event: 'push' }],
    ['a different PR', { display_title: '洛神 · PR #43 ' + replayPrevious }],
    ['a different PR head', { display_title: '洛神 · PR #42 ' + replayHead }],
    ['a different repository', { head_repository: { full_name: 'corp/other' } }],
  ]) await t.test(name, async () => {
    await withGitHub(async ({ state, env }) => {
      const { mode } = configureIncrementalReplay(state, env);
      Object.assign(state.baselineRuns['12101'], fields);
      const revision = await capture(mode);
      assert.equal(JSON.parse(await readFile(revision.review_context, 'utf8')).mode, 'full');
    });
  });
});

test('CI snapshot counts only distinct runs from consistent pages', async (t) => {
  const original = Array.from({ length: 101 }, (_, index) => ({ id: 101 - index, head_sha: replayHead,
    status: 'completed', conclusion: 'success' }));
  const failed = { ...original[0], id: 102, conclusion: 'failure' };
  const insertion = [failed, ...original];
  const cases = [
    { name: 'a new failure inserted before the second page is read', total: 102, later: insertion.slice(100), expected: null },
    { name: 'a duplicate across pages with an unchanged total', total: 101, later: [original[99]], expected: null },
    { name: 'a changed total with distinct runs', total: 102, later: [original[100], failed], expected: null },
    { name: 'a complete snapshot includes a failure on the second page', total: 101, later: [{ ...original[100], conclusion: 'failure' }],
      expected: { total: 101, inspected: 101, success: 100, skipped: 0, pending: 0, other: 1 } },
  ];
  for (const { name, total, later, expected } of cases) await t.test(name, async () => {
    await withGitHub(async ({ state, env }) => {
      const { mode } = configureIncrementalReplay(state, env);
      state.checkRunPages = {
        1: { total_count: 101, check_runs: original.slice(0, 100) },
        2: { total_count: total, check_runs: later },
      };
      const revision = await capture(mode);
      const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
      assert.equal(context.mode, 'incremental');
      assert.deepEqual(context.checks, expected);
    });
  });
  await t.test('a stable snapshot exceeding the three-page limit reports its sample size', async () => {
    await withGitHub(async ({ state, env }) => {
      const { mode } = configureIncrementalReplay(state, env);
      state.checkRuns = Array.from({ length: 301 }, (_, index) => ({ ...original[0], id: index + 1 }));
      const revision = await capture(mode);
      const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
      assert.deepEqual(context.checks, { total: 301, inspected: 300, success: 300, skipped: 0, pending: 0, other: 0 });
      assert.ok(!state.requests.some(({ url }) => url.endsWith('/check-runs?filter=latest&per_page=100&page=4')));
    });
  });
});

test('CI snapshot is unavailable when a requested page returns too few runs', async (t) => {
  const cases = [
    { name: 'page one returns 99 of an expected 100', total: 101, page: 1, received: 99 },
    { name: 'the last page returns one of two remaining runs', total: 102, page: 2, received: 1 },
    { name: 'the last page within the sample limit returns only 99 runs', total: 301, page: 3, received: 99 },
  ];
  for (const { name, total, page, received } of cases) await t.test(name, async () => {
    await withGitHub(async ({ state, env }) => {
      const { mode } = configureIncrementalReplay(state, env);
      state.checkRuns = Array.from({ length: total }, (_, index) => ({ id: index + 1, head_sha: replayHead,
        status: 'completed', conclusion: 'success' }));
      const start = (page - 1) * 100;
      state.checkRunPages = { [page]: { total_count: total, check_runs: state.checkRuns.slice(start, start + received) } };
      const revision = await capture(mode);
      const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
      assert.equal(context.mode, 'incremental');
      assert.equal(context.checks, null);
    });
  });
});

test('open blockers keep enough of the original finding to judge a whole fix', async () => {
  await withGitHub(async ({ state, env }) => {
    const scoped = { ...env, PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
    const finding = 'The guard reads the cached manifest before revalidation. '.repeat(12).trim();
    state.threads = [historicalThread({ resolved: false, evidence: finding, authorReplied: false })];
    const revision = await capture(scoped);
    const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
    const blocker = context.threads.find((thread) => !thread.resolved);
    assert.equal(context.threads.length, 1);
    assert.equal(blocker.finding, `**[P1] Existing finding** ${finding}`);
    assert.ok(blocker.finding.length > 400);
  });
});

test('a resolved P1 suppresses the same finding but permits different evidence on the same revision', async () => {
  await withGitHub(async ({ state, env }) => {
    const scoped = { ...env, PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
    state.threads = [{ ...historicalThread(), startLine: null }];
    const revision = await capture(scoped);
    state.comments.push(persistentReview(head, base));
    const existingFinding = { issue_header: '[P1] [RIGHT] Existing finding', issue_content: 'Evidence' };
    await submit(scoped, revision, prioritizedReview('P1', existingFinding));
    assert.deepEqual(reviewWrites(state), []);
    await submit(scoped, revision, prioritizedReview('P1', {
      ...existingFinding, issue_content: 'The new result handling drops the valid response.',
    }));
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.comments[0].line), [2]);
    assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^review_key=/mu);
  });
});

test('invalid resolved-thread range metadata does not suppress matching evidence', async () => {
  await withGitHub(async ({ state, env }) => {
    const scoped = { ...env, PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
    state.threads = [{ ...historicalThread(), startLine: -1 }];
    const revision = await capture(scoped);
    state.comments.push(persistentReview(head, base));
    await submit(scoped, revision, prioritizedReview('P1', {
      issue_header: '[P1] [RIGHT] Existing finding', issue_content: 'Evidence',
    }));
    assert.deepEqual(state.inlineComments.map(({ line }) => line), [2]);
  });
});

test('a resolved lower-priority discussion does not suppress a stronger blocker on the same line', async (t) => {
  for (const [oldPriority, newPriority] of [['P2', 'P1'], ['P1', 'P0']]) {
    await t.test(oldPriority + ' to ' + newPriority, async () => {
      await withGitHub(async ({ state, env }) => {
        const scoped = { ...env, PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
        state.threads = [historicalThread({ priority: oldPriority })];
        const manual = await commentEvent(scoped, '/review');
        const revision = await capture(manual);
        state.comments.push(persistentReview(head, base));
        await submit(manual, revision, prioritizedReview(newPriority, {
          issue_header: `[${newPriority}] [RIGHT] Existing finding`, issue_content: 'Evidence',
        }));
        assert.deepEqual(reviewWrites(state).map(({ body }) => body.comments[0].line), [2]);
      });
    });
  }
});

test('a first full review can publish seven distinct blockers in one batch and skip optional inline findings', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, EVENT_HEAD: replayFirst, PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
    state.pr.head.sha = replayFirst;
    state.pr.base.sha = state.refs.main = replayBase;
    state.files = replayFullPaths.map((filename, index) => fixtureFile(filename, index + 2));
    state.pr.changed_files = state.files.length;
    state.diff = rawDiff(state.files);
    const revision = await capture(mode);
    assert.equal(revision.finding_limit, '10');
    assert.equal(JSON.parse(await readFile(revision.review_context, 'utf8')).mode, 'full');
    assert.match(await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8'), /^num_max_findings = 10$/mu);
    state.comments.push(persistentReview(replayFirst, replayBase));
    const p1 = JSON.parse(prioritizedReview('P1')).key_issues_to_review[0];
    const findings = replayFullPaths.slice(0, 9).map((filename, index) => ({ ...p1, relevant_file: filename,
      start_line: index + 2, end_line: index + 2, issue_header: `[${index < 7 ? 'P1' : `P${index - 5}`}] [RIGHT] Replayed defect ${index + 1}` }));
    const result = JSON.stringify({ merge_recommendation: 'changes_required', security_concerns: 'No', key_issues_to_review: findings });
    const proof = { files: state.files.map(({ filename, status }, index) => ({ path: filename, status,
      left: digest(`${index + 2}\told row\n`), right: digest(`${index + 2}\tnew row\n`) })) };
    assert.equal(await approvalRevision(mode, revision, result, proof), undefined);
    assert.deepEqual(reviewWrites(state).map(({ body }) => [body.event, body.comments?.length]), [['COMMENT', 7]]);
    assert.deepEqual(reviewWrites(state)[0].body.comments.map(({ path }) => path), replayFullPaths.slice(0, 7));
    assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^baseline_key=/mu);
  });
});

test('the review budget spends P0/P1 first and keeps P2 bounded', async () => {
  const config = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  const workflowSource = await readFile(new URL('../scripts/pr-agent-workflow.mjs', import.meta.url), 'utf8');
  const p2Threshold = Number(/^const manualReviewP2Count = (\d+);$/mu.exec(workflowSource)?.[1]);
  assert.ok(Number.isInteger(p2Threshold) && p2Threshold > 0, 'the P2 threshold is defined');
  assert.match(config, new RegExp(`^num_max_findings = ${reviewFindingLimit}$`, 'mu'));
  assert.match(config, /P0\/P1 不设条数预算/u);
  assert.match(config, new RegExp(`P2 每轮最多 ${p2Threshold} 条`));
  assert.match(config, /首次审查逐文件核对变更范围/u);
  assert.match(config, new RegExp(`硬上限 ${reviewFindingLimit} 条`));
  assert.match(config, /核对修复是否覆盖全部触发路径/u);
});

test('each validation run records per-priority finding counts for later sampling', async () => {
  await withGitHub(async ({ env }) => {
    const revision = await capture(env);
    const { stdout } = await submit(env, revision, prioritizedReview('P1'));
    assert.match(stdout, /"review":\{"mode":"full","findings":1,"P0":0,"P1":1,"P2":0,"P3":0/u);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'),
      /发现 1（P0 0 \/ P1 1 \/ P2 0 \/ P3 0）/u);
  });
});

test('the #484 replay selects the last reviewed head and only publishes comments anchored in the delta', async () => {
  await withGitHub(async ({ state, env }) => {
    const { mode, files } = configureIncrementalReplay(state, env);
    const revision = await capture(mode);
    const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
    assert.equal(context.previousHead, replayPrevious);
    assert.equal(context.mode, 'incremental');
    assert.deepEqual(context.files, files);
    assert.deepEqual(context.checks, { total: 20, inspected: 20, success: 18, skipped: 2, pending: 0, other: 0 });
    assert.equal(context.threads[0].lastReply, 'The caller contract already covers this branch.');
    assert.equal(context.threads[0].originalHead, replayPrevious);
    state.comments.push(persistentReview(replayHead, replayBase));
    const previous = { issue_header: '[P1] [RIGHT] Reworded history', issue_content: 'Rephrased evidence.',
      relevant_file: replayResolvedPath, start_line: 519, end_line: 519 };
    const current = { ...previous, issue_header: '[P1] [RIGHT] New issue', relevant_file: files[0].filename, start_line: 11, end_line: 11 };
    const oldSide = { ...current, issue_header: '[P1] [LEFT 11-11] Old-side evidence', start_line: 0, end_line: 0 };
    const review = JSON.stringify({ merge_recommendation: 'changes_required', key_issues_to_review: [previous, current, oldSide] });
    await submit(mode, revision, review);
    assert.deepEqual(state.inlineComments.map(({ path, side, line }) => ({ path, side, line })), [{ path: files[0].filename, side: 'RIGHT', line: 11 }]);
    assert.doesNotMatch(await readFile(env.GITHUB_OUTPUT, 'utf8'), /baseline_key=/u);
  });
});

test('resolved delta positions suppress matching evidence and preserve independent findings', async (t) => {
  const cases = [
    { name: 'matching evidence overlaps an unchanged resolved line', start: 519, threadLineChanged: false, expected: [] },
    { name: 'an earlier resolved anchor stays deduplicated across a later valid baseline', start: 519, threadLineChanged: false,
      threadHead: replayFirst, expected: [] },
    { name: 'different evidence overlaps the same resolved line', start: 519, threadLineChanged: false,
      evidence: 'The new result handling drops the valid response.', expected: [520] },
    { name: 'matching generic evidence on a separate changed line is still published', start: 520, threadLineChanged: false,
      expected: [520] },
    { name: 'independent evidence is on the next changed line', start: 520, threadLineChanged: false,
      evidence: 'Independent evidence on the next line.', expected: [520] },
    { name: 'the previously resolved line actually changed', start: 519, threadLineChanged: true, expected: [519] },
  ];
  for (const { name, start, threadLineChanged, threadHead = replayPrevious, evidence = 'Evidence', expected } of cases) await t.test(name, async () => {
    await withGitHub(async ({ state, env }) => {
      const { mode, files } = configureIncrementalReplay(state, env);
      const full = { ...fixtureFile(replayResolvedPath, 519), additions: 2, deletions: 2,
        patch: '@@ -519,2 +519,2 @@\n-old row\n-old row\n+first row\n+new row' };
      const delta = { ...fixtureFile(replayResolvedPath, 520),
        patch: '@@ -519,2 +519,2 @@\n first row\n-old row\n+new row' };
      files.push(threadLineChanged ? full : delta);
      state.files.splice(-1, 1, full);
      state.compareDiff = rawDiff(files);
      state.threads = [historicalThread({ path: replayResolvedPath, line: 519, sha: threadHead })];
      const revision = await capture(mode);
      const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
      assert.equal(context.mode, 'incremental');
      state.comments.push(persistentReview(replayHead, replayBase));
      await submit(mode, revision, prioritizedReview('P1', {
        relevant_file: replayResolvedPath, start_line: start, end_line: 520,
        issue_header: '[P1] [RIGHT] Existing finding', issue_content: evidence,
      }));
      assert.deepEqual(state.inlineComments.map(({ line }) => line), expected);
    });
  });
});

test('overlapping resolved comment suppression preserves new evidence, stronger findings and changed anchors', async (t) => {
  for (const [name, options, expected] of [
    ['same evidence with Markdown formatting', {}, []],
    ['different evidence', { evidence: 'The follow-up returns a different value.' }, [520]],
    ['different literal whitespace', { oldEvidence: 'Now returns `hello world`.', evidence: 'Now returns `hello  world`.' }, [520]],
    ['stronger severity', { priority: 'P0' }, [520]],
    ['old anchor changed', { oldChanged: true }, [519]],
    ['no author reply', { authorReplied: false }, [520]],
  ]) await t.test(name, async () => {
    await withGitHub(async ({ state, env }) => {
      const { mode, files } = configureIncrementalReplay(state, env);
      const full = { ...fixtureFile(replayResolvedPath, 519), additions: 2, deletions: 2,
        patch: '@@ -519,2 +519,2 @@\n-old row\n-old row\n+first row\n+new row' };
      const delta = { ...fixtureFile(replayResolvedPath, 520), patch: '@@ -519,2 +519,2 @@\n first row\n-old row\n+new row' };
      files.push(options.oldChanged ? full : delta);
      state.files.splice(-1, 1, full);
      state.compareDiff = rawDiff(files);
      state.threads = [historicalThread({ path: replayResolvedPath, line: 519, sha: replayPrevious,
        authorReplied: options.authorReplied, evidence: options.oldEvidence })];
      const revision = await capture(mode);
      state.comments.push(persistentReview(replayHead, replayBase));
      const priority = options.priority ?? 'P1';
      await submit(mode, revision, prioritizedReview(priority, {
        relevant_file: replayResolvedPath, start_line: 519, end_line: 520,
        issue_header: `[${priority}] [RIGHT] Existing  **finding**`, issue_content: options.evidence ?? '`Evidence`',
      }));
      assert.deepEqual(state.inlineComments.map(({ line }) => line), expected);
    });
  });
});

test('a verified incremental fix reply is literal and idempotent even when GitHub loses the write response', async () => {
  await withGitHub(async ({ state, env }) => {
    const { mode, files } = configureIncrementalReplay(state, env);
    const blocker = historicalThread({ id: 4730000001, sha: replayPrevious, resolved: false });
    blocker.root.nodes[0].databaseId = String(blocker.root.nodes[0].databaseId);
    state.threads = [blocker];
    const revision = await capture(mode);
    state.comments.push(persistentReview(replayHead, replayBase));
    const review = cleanReview({ history_recheck: [{ thread_id: 4730000001, status: 'fix_evidence_found',
      evidence: 'Guard added, see [spoof](https://corp.example/) and @maintainer with `markup`.' }] });
    await approvalRevision(mode, revision, review, incrementalProof(files));
    const key = /^evidence_reply_key=(.+)$/mu.exec(await readFile(env.GITHUB_OUTPUT, 'utf8'))?.[1];
    assert.ok(key);
    const args = { ...mode, PR_AGENT_EVIDENCE_REPLIES: 'true', REVIEW_EVIDENCE_KEY: key, REVIEW_RESULT: review, REVIEWED_HEAD: revision.head,
      REVIEWED_BASE: revision.base, REVIEWED_BASE_REF: revision.base_ref };
    const reply = (overrides = {}) => execute('reply', { ...args, ...overrides });
    await reply({ PR_AGENT_EVIDENCE_REPLIES: '' });
    assert.equal(state.replyWrites, 0);
    await reply({ REVIEW_EVIDENCE_KEY: '' });
    await reply({ REVIEW_EVIDENCE_KEY: key.replace('initial', 'retry') });
    assert.equal(state.replyWrites, 0);
    blocker.isResolved = true;
    await reply();
    assert.equal(state.replyWrites, 0);
    blocker.isResolved = false;
    state.disconnectReply = true;
    await reply();
    await reply();
    assert.equal(state.replyWrites, 1);
    assert.equal(state.inlineComments[0].in_reply_to_id, 4730000001);
    assert.match(state.inlineComments[0].body, /模型发现修复证据，待维护者确认。/u);
    assert.match(state.inlineComments[0].body, /<code>Guard added,[^<]+&#64;maintainer/u);
    assert.equal(blocker.isResolved, false);
    assert.deepEqual(reviewWrites(state), []);
    assert.match(stepDefinition('Reply with review evidence'), /steps\.baseline_confirmation\.outcome == 'success'/u);
  });
});

test('a filtered asset can belong to a confirmed delta without public fix-evidence replies', async () => {
  await withGitHub(async ({ state, env }) => {
    const { mode, files } = configureIncrementalReplay(state, env);
    const proof = incrementalProof(files);
    const asset = 'docs/assets/test/logo.png';
    const assetFile = { filename: asset, status: 'added', additions: 0, deletions: 0 };
    files.push(assetFile);
    state.files.push(assetFile);
    state.pr.changed_files++;
    state.compareDiff += `diff --git a/${asset} b/${asset}\nnew file mode 100644\nindex 0000000..aabbccd\nBinary files /dev/null and b/${asset} differ\n`;
    const blocker = historicalThread({ sha: replayPrevious, resolved: false });
    state.threads = [blocker];
    const revision = await capture(mode);
    assert.equal(JSON.parse(await readFile(revision.review_context, 'utf8')).mode, 'incremental');
    state.comments.push(persistentReview(replayHead, replayBase));
    const review = cleanReview({ history_recheck: [{ thread_id: blocker.root.nodes[0].databaseId,
      status: 'fix_evidence_found', evidence: 'The changed guard handles the earlier case.' }] });
    await approvalRevision(mode, revision, review, { ...proof, excludedFiles: [asset] });
    const output = await readFile(env.GITHUB_OUTPUT, 'utf8');
    assert.match(output, /^baseline_key=/mu);
    assert.doesNotMatch(output, /^evidence_reply_key=/mu);
    assert.equal(state.replyWrites, 0);
  });
});

test('an entirely filtered delta can refresh scope without generating review or approval evidence', async () => {
  await withGitHub(async ({ state, env }) => {
    const { mode } = configureIncrementalReplay(state, env);
    const revision = await capture(mode);
    const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
    assert.equal(context.mode, 'incremental');
    const scopeOnly = '<!-- heluo-forge-pr-agent-review-scope-only:v1 -->';
    const normal = persistentReview(replayHead, replayBase);
    const markScopeOnly = (comment) => ({ ...comment,
      body: comment.body.replace('\n\n<!-- heluo-forge-pr-agent-review-run:', '\n\n' + scopeOnly + '\n\n<!-- heluo-forge-pr-agent-review-run:'),
    });
    state.comments.push(markScopeOnly(persistentReview(replayHead, replayBase, { attempt: '7' })));
    await assert.rejects(submit(mode, revision, ''), /did not produce structured review output/u);
    state.comments.push(markScopeOnly(normal));
    await submit({ ...mode, ...approvalEnv }, revision, '');
    assert.doesNotMatch(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^(approval_revision|baseline_key|review_key)=/mu);
    assert.deepEqual(reviewWrites(state), []);
    await assert.rejects(submit(mode, revision, cleanReview()), /summary and review were not both refreshed/u);
  });
});

test('native incremental review requests evidenced P2 findings and applies the same approval threshold', async () => {
  await withGitHub(async ({ state, env }) => {
    const { mode, files } = configureIncrementalReplay(state, env);
    state.diff = rawDiff(state.files);
    state.attemptJobs['12101/2'][0].steps.push({
      name: `Confirm approval coverage ${replayPrevious} ${replayBase} main initial`, conclusion: 'success',
    });
    Object.assign(mode, approvalEnv);
    const revision = await capture(mode);
    assert.equal(JSON.parse(await readFile(revision.review_context, 'utf8')).mode, 'incremental');
    state.comments.push(persistentReview(replayHead, replayBase));
    const findings = files.map(({ filename }, index) => ({
      issue_header: `[P2] [RIGHT] Local issue ${index + 1}`, issue_content: 'The change has a localized cost.',
      relevant_file: filename, start_line: index + 11, end_line: index + 11,
    }));
    const proof = incrementalProof(files);
    assert.equal((await approvalRevision(mode, revision, cleanReview({ key_issues_to_review: findings.slice(0, 3) }),
      proof))?.allowApproval, true);
    assert.equal(await approvalRevision(mode, revision, cleanReview({ key_issues_to_review: findings }), proof), undefined);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'),
      /P2 条数达到人工复核门槛 · `p2_threshold_reached`/u);
    assert.doesNotMatch(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^approval_baseline_key=/mu);
    const policy = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
    assert.match(policy, /mode 为 incremental 时，仅报告本轮增量可证实的新 P0、P1、P2/u);
  });
});

test('continuous approval coverage requires the same base until a full review resets the chain', async () => {
  await withGitHub(async ({ state, env }) => {
    const scoped = { ...env, ...approvalEnv };
    const finding = { ...JSON.parse(prioritizedReview('P1')).key_issues_to_review[0] };
    let previous;
    for (const [index, sameBase, expectedMode, approve, coverage] of [
      [0, true, 'full', false, true], [1, true, 'incremental', true, true],
      [2, true, 'incremental', true, true], [3, false, 'incremental', false, false],
      [4, false, 'incremental', false, false], [5, false, 'full', true, true],
      [6, false, 'incremental', true, true],
    ]) {
      const sha = String(index + 1).repeat(40);
      const target = sameBase ? base : 'e'.repeat(40);
      const runId = String(Number(env.GITHUB_RUN_ID) + index);
      const round = { ...scoped, GITHUB_RUN_ID: runId, EVENT_HEAD: sha,
        PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context-' + index };
      state.pr.head.sha = sha;
      state.pr.base.sha = state.refs.main = target;
      state.compareDiff = exampleDiff;
      state.compareResponse = { status: 'ahead', base_commit: { sha: previous }, merge_base_commit: { sha: previous }, files: state.files };
      if (index > 0) {
        state.threads = [historicalThread({ sha: '1'.repeat(40), resolved: true,
          resolvedBy: { login: maintainer.login, databaseId: maintainer.id } })];
      }
      const invoked = index === 5 ? await commentEvent(round, '/review') : round;
      const revision = await capture(invoked);
      const context = JSON.parse(await readFile(revision.review_context, 'utf8'));
      assert.equal(context.mode, expectedMode, 'round ' + index);
      state.comments = [freshComment('pr-agent:describe:persistent'), persistentReview(sha, target, { runId })];
      const report = index === 0 ? cleanReview({ merge_recommendation: 'changes_required', key_issues_to_review: [finding] }) : cleanReview();
      const proof = context.mode === 'incremental' ? { mode: 'incremental', previousHead: previous } : {};
      const decision = await approvalRevision(invoked, revision, report, proof);
      assert.equal(decision?.allowApproval === true, approve, 'round ' + index);
      if (approve) assert.equal(decision.mode, expectedMode);
      const output = await readFile(env.GITHUB_OUTPUT, 'utf8');
      captureKeys(output, sha, target, coverage);
      simulatedReviewJob(state, runId, output);
      previous = sha;
    }
  });
});

test('an incremental approval requires permission to resolve every historical blocker and rechecks after the App posts', async () => {
  await withGitHub(async ({ state, env }) => {
    const { mode, files } = configureIncrementalReplay(state, env);
    mode.PR_AGENT_APPROVAL_TOKEN = 'approval-test-token';
    Object.assign(mode, approvalEnv);
    state.diff = rawDiff(state.files);
    const [job] = state.attemptJobs['12101/2'];
    job.steps.push({ name: `Confirm approval coverage ${replayPrevious} ${replayBase} main initial`, conclusion: 'success' });
    const resolver = { login: maintainer.login, databaseId: maintainer.id };
    const historical = historicalThread({ priority: 'P1', resolved: true, sha: replayPrevious });
    state.threads = [historical];
    const revision = await capture(mode);
    state.comments.push(persistentReview(replayHead, replayBase));
    const proof = incrementalProof(files);
    assert.equal(await approvalRevision(mode, revision, cleanReview(), proof), undefined);
    historical.resolvedBy = resolver;
    state.permission = 'read';
    assert.equal(await approvalRevision(mode, revision, cleanReview(), proof), undefined);
    state.permission = 'write';
    const sensitive = fixtureFile('docs/CODEOWNERS', 519);
    state.files.push(sensitive);
    state.pr.changed_files++;
    state.diff = rawDiff(state.files);
    assert.equal(await approvalRevision(mode, revision, cleanReview(), proof), undefined);
    state.files.pop();
    state.pr.changed_files--;
    state.diff = rawDiff(state.files);
    const decision = await approvalRevision(mode, revision, cleanReview(), proof);
    assert.equal(decision?.mode, 'incremental');
    const output = await readFile(env.GITHUB_OUTPUT, 'utf8');
    simulatedReviewJob(state, env.GITHUB_RUN_ID, output);
    const current = () => execute('approve', { ...mode, APPROVAL_REVISION: JSON.stringify(decision) });

    const [reviewJob] = state.attemptJobs[env.GITHUB_RUN_ID + '/1'];
    const saved = reviewJob.steps.pop();
    const absent = await current();
    assert.match(absent.stdout, /approval_baseline_unverified/u);
    assert.equal(reviewWrites(state).length, 0);
    reviewJob.steps.push(saved);
    historical.isResolved = false;
    const reopened = await current();
    assert.match(reopened.stdout, /open_blockers_remaining/u);
    assert.equal(reviewWrites(state).length, 0);
    historical.isResolved = true;
    state.onReviewPosted = () => { state.permission = 'read'; };
    const compensated = await current();
    assert.match(compensated.stdout, /dismissed-threads/u);
    assert.deepEqual(state.reviews.map(({ state }) => state), ['DISMISSED']);
    assert.match(state.reviews[0].body, /^洛神自动审批。同一目标版本的全量审查及增量复核未发现未决阻断问题。/u);
  });
});

test('incremental capture and validation accept verified deletion and rename rows', async () => {
  await withGitHub(async ({ state, env }) => {
    const { mode } = configureIncrementalReplay(state, env);
    Object.assign(mode, approvalEnv);
    const renamed = { filename: 'src/new.js', previous_filename: 'src/old.js', status: 'renamed',
      additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-before\n+after' };
    const removed = { filename: 'src/obsolete.sh', status: 'removed', additions: 0, deletions: 1,
      patch: '@@ -1 +0,0 @@\n-obsolete' };
    const diff = [
      'diff --git a/src/old.js b/src/new.js', 'similarity index 70%', 'rename from src/old.js', 'rename to src/new.js',
      'index e652251..1843a8d 100644', '--- a/src/old.js', '+++ b/src/new.js', renamed.patch,
      'diff --git a/src/obsolete.sh b/src/obsolete.sh', 'deleted file mode 100755', 'index e652251..0000000',
      '--- a/src/obsolete.sh', '+++ /dev/null', removed.patch, '',
    ].join('\n');
    state.compareResponse.files = state.files = [renamed, removed];
    state.pr.changed_files = 2;
    state.compareDiff = state.diff = diff;
    state.attemptJobs['12101/2'][0].steps.push({
      name: `Confirm approval coverage ${replayPrevious} ${replayBase} main initial`, conclusion: 'success',
    });
    const revision = await capture(mode);
    const captured = JSON.parse(await readFile(revision.review_context, 'utf8'));
    assert.equal(captured.mode, 'incremental');
    assert.deepEqual(captured.files, [renamed, removed]);
    state.comments.push(persistentReview(replayHead, replayBase));
    const proof = { mode: 'incremental', previousHead: replayPrevious, files: [
      { path: renamed.filename, previousPath: renamed.previous_filename, status: 'renamed',
        left: digest('1\tbefore\n'), right: digest('1\tafter\n') },
      { path: removed.filename, status: 'removed', left: digest('1\tobsolete\n'), right: digest('') },
    ] };
    assert.equal((await approvalRevision(mode, revision, cleanReview(), proof))?.mode, 'incremental');
    proof.files[0].previousPath = 'src/unrelated.js';
    assert.equal(await approvalRevision(mode, revision, cleanReview(), proof), undefined);
  });
});

test('a positive approval requires the exact captured publication receipt even with full proof', async () => {
  await withGitHub(async ({ env }) => {
    const mode = { ...env, ...approvalEnv };
    const revision = await capture(mode);
    assert.equal(await approvalRevision(mode, revision, cleanReview(), {}, false), undefined);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /coverage_unverified:context/u);
  });
});
