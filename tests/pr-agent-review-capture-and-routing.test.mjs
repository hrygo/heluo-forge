/**
 * Review capture, triggers, commands, deduplication, retries, and routing.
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

test('every approval reason code has a readable label', async () => {
  const source = await readFile(new URL('../scripts/pr-agent-workflow.mjs', import.meta.url), 'utf8');
  const codes = [...new Set([...source.matchAll(/reasons\.add\('([a-z0-9_]+)'/gu)].map((match) => match[1]))];
  assert.ok(codes.length >= 25, `found ${codes.length} reason codes`);
  for (const code of codes) assert.notEqual(approvalReasonLabel(code), code, code);
  assert.equal(approvalReasonLabel('coverage_unverified:file_rows'), '覆盖证明未通过（变更行与证明不符）');
  assert.equal(approvalReasonLabel('coverage_unverified:multi_chunk_pr'), '覆盖证明未通过（分块评审无法逐块核对）');
  assert.equal(approvalReasonLabel('sensitive_path_guard:lockfile'), '触及敏感路径（锁文件）');
  assert.equal(approvalReasonLabel('unmapped_reason'), 'unmapped_reason');
});

test('the workflow name and both check names say what the job does', () => {
  assert.match(workflow, /^name: 洛神 \(PR-Agent\)$/mu);
  for (const jobName of [reviewJobName, approvalJobName]) {
    assert.match(workflow, new RegExp(`^ {4}name: ${jobName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'mu'));
  }
  assert.notEqual(reviewJobName, approvalJobName);
});

test('the review job stays off until the repository variable enables it', () => {
  const folded = /\n    if: >-\n((?: {6}[^\n]*\n)+)/u.exec(workflow)?.[1] ?? '';
  const condition = folded.replace(/\s+/gu, ' ').trim().replaceAll('\\', '\\\\');
  const decide = (vars, event) => {
    const github = { event_name: event.name, repository: 'corp/example', event: event.payload };
    const contains = (haystack, needle) => Array.isArray(haystack)
      ? haystack.includes(needle)
      : String(haystack).toLowerCase().includes(String(needle).toLowerCase());
    return new Function('vars', 'github', 'fromJSON', 'contains', `return (${condition});`)(
      vars, github, JSON.parse, contains,
    );
  };
  const openedPullRequest = {
    name: 'workflow_run',
    payload: { workflow_run: {
      event: 'pull_request', conclusion: 'success',
      head_repository: { full_name: 'corp/example' }, pull_requests: [{ number: 42 }],
    } },
  };
  const reviewComment = {
    name: 'issue_comment',
    payload: {
      sender: { type: 'User', id: 2 },
      issue: { pull_request: {}, user: { id: 1 } },
      comment: { author_association: 'OWNER', body: '/review' },
    },
  };
  // An absent or falsy variable must skip both event types at the top level;
  // a switch moved inside only one event branch would still run the other.
  for (const vars of [{}, { PR_AGENT_ENABLED: '' }, { PR_AGENT_ENABLED: 'false' }, { PR_AGENT_ENABLED: 'no' }]) {
    assert.equal(decide(vars, openedPullRequest), false);
    assert.equal(decide(vars, reviewComment), false);
  }
  const enabled = { PR_AGENT_ENABLED: 'true' };
  assert.equal(decide(enabled, openedPullRequest), true);
  assert.equal(decide(enabled, reviewComment), true);
  for (const invalid of [
    { conclusion: 'failure' },
    { event: 'workflow_dispatch' },
    { head_repository: { full_name: 'other/example' } },
    { pull_requests: [{}] },
  ]) {
    assert.equal(decide(enabled, {
      ...openedPullRequest,
      payload: { workflow_run: { ...openedPullRequest.payload.workflow_run, ...invalid } },
    }), false);
  }
  assert.equal(decide(enabled, {
    ...reviewComment,
    payload: { ...reviewComment.payload, comment: { author_association: 'CONTRIBUTOR', body: '/review pause' } },
  }), false);
  const authorCommand = {
    ...reviewComment,
    payload: { ...reviewComment.payload, sender: { type: 'User', id: 1 },
      comment: { author_association: 'CONTRIBUTOR', body: '/review resume' } },
  };
  assert.equal(decide(enabled, authorCommand), false);
  assert.equal(decide({ ...enabled, PR_AGENT_PAUSE_COMMANDS: 'true' }, authorCommand), true);
});

test('the header documents how to turn the review back on and off', () => {
  assert.match(workflow, /gh variable set PR_AGENT_ENABLED --body true/u);
  assert.match(workflow, /gh variable delete PR_AGENT_ENABLED/u);
  // GitHub compares strings ignoring case, and a skipped job still shows a check.
  assert.match(workflow, /compares strings ignoring case/u);
  assert.match(workflow, /A skipped job still appears as a/u);
  assert.match(workflow, /status `skipped`/u);
});

test('pushes refresh the summary and review, including bot and merge commits', async () => {
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  assert.match(signalWorkflow, /github\.event\.sender\.type != 'Bot' \|\| github\.event\.action == 'synchronize'/u);
  assert.match(workflow, /GITHUB_ACTION_CONFIG__HANDLE_PUSH_TRIGGER: "true"/u);
  assert.match(workflow, /GITHUB_ACTION_CONFIG__PUSH_TRIGGER_IGNORE_BOT_COMMITS: "false"/u);
  assert.match(workflow, /GITHUB_ACTION_CONFIG__PUSH_TRIGGER_IGNORE_MERGE_COMMITS: "false"/u);
  assert.match(settings, /handle_push_trigger = true/u);
  assert.match(settings, /push_commands = \["\/describe", "\/review"\]/u);
  assert.match(settings, /push_trigger_ignore_bot_commits = false/u);
  assert.match(settings, /push_trigger_ignore_merge_commits = false/u);
});

test('the pinned runner reviews with the probed provider and keeps the other as fallback', async () => {
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  const selection = stepDefinition('Select review provider');
  assert.match(selection, /^ {8}id: providers$/mu);
  assert.match(selection, /run: node scripts\/pr-agent-providers\.mjs/u);
  assert.match(selection, /OPENCODE_GO_API_KEY: \$\{\{ secrets\.OPENCODE_GO_API_KEY \}\}/u);
  assert.match(selection, /PR_AGENT_PROVIDER_ORDER: \$\{\{ vars\.PR_AGENT_PROVIDER_ORDER \}\}/u);
  for (const name of ['Run PR-Agent summary', 'Run PR-Agent']) {
    const step = stepDefinition(name);
    assert.match(step, /^ {10}CONFIG__MODEL: \$\{\{ steps\.providers\.outputs\.model \}\}$/mu);
    assert.match(step, /^ {10}CONFIG__FALLBACK_MODELS: \$\{\{ steps\.providers\.outputs\.fallback_models \}\}$/mu);
    assert.match(step, /^ {10}OPENCODE_GO_API_BASE: \$\{\{ steps\.providers\.outputs\.opencode_go_api_base \}\}$/mu);
    assert.doesNotMatch(step, /PR_AGENT_MODEL_ROUTES/u);
  }
  assert.doesNotMatch(workflow, /^ {6}CONFIG__MODEL:/mu);
  assert.doesNotMatch(workflow, /OPENAI__KEY|OPENAI__API_BASE/u);
  assert.match(workflow, /^ {6}CONFIG__ADDITIONAL_REASONING_EFFORT_MODELS: "gpt-6\.2-sol,deepseek-v4\.1-flash"$/mu);
  assert.match(workflow, /^ {6}CONFIG__REASONING_EFFORT: "low"$/mu);
  assert.match(workflow, /^ {6}CONFIG__MAX_OUTPUT_TOKENS: "32000"$/mu);
  assert.match(workflow, /^ {6}CONFIG__NO_TEMPERATURE_MODELS: "gpt-6\.2-sol,deepseek-v4\.1-flash"$/mu);
  assert.match(settings, /^model = "opencode_go\/deepseek-v4\.1-flash"$/mu);
  assert.match(settings, /^fallback_models = \["openai\/gpt-6\.2-sol"\]$/mu);
  assert.match(settings, /^additional_reasoning_effort_models = \["gpt-6\.2-sol", "deepseek-v4\.1-flash"\]$/mu);
  assert.match(settings, /^no_temperature_models = \["gpt-6\.2-sol", "deepseek-v4\.1-flash"\]$/mu);
});

test('reviews use one job environment mapping with low effort and bounded tokens', async () => {
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  const jobEnv = workflow.split('\njobs:\n  run-luoshen-review:\n')[1]?.split('\n    env:\n')[1]?.split('\n    steps:')[0] ?? '';
  const keys = [...jobEnv.matchAll(/^ {6}([A-Z_][A-Z_0-9]*):/gmu)].map(([, key]) => key);
  assert.ok(keys.length > 0, 'missing review job environment');
  assert.deepEqual(keys.filter((key, index) => keys.indexOf(key) !== index), []);
  assert.match(workflow, /^ {6}CONFIG__CUSTOM_MODEL_MAX_TOKENS: "200000"$/mu);
  assert.match(workflow, /^ {6}CONFIG__MAX_MODEL_TOKENS: "64000"$/mu);
  assert.match(workflow, /^ {6}CONFIG__MAX_OUTPUT_TOKENS: "32000"$/mu);
  assert.match(workflow, /^ {6}CONFIG__REASONING_EFFORT: "low"$/mu);
  assert.match(settings, /^custom_model_max_tokens = 200000$/mu);
  assert.match(settings, /^max_model_tokens = 64000$/mu);
  assert.match(settings, /^max_output_tokens = 32000$/mu);
  assert.match(settings, /^reasoning_effort = "low"$/mu);
});

test('capture can execute model-free commands before any probe and model steps require selection', () => {
  assert.ok(workflow.indexOf('- name: Capture PR revision\n') < workflow.indexOf('- name: Select review provider\n'));
  assert.doesNotMatch(stepDefinition('Capture PR revision'), /^ {8}if:.*providers/mu);
  assert.match(stepDefinition('Select review provider'), /^ {8}if: \$\{\{ steps\.revision\.outputs\.head != '' \}\}$/mu);
  for (const name of ['Run PR-Agent summary', 'Run PR-Agent', 'Retry PR-Agent summary', 'Retry PR-Agent',
    'Validate PR-Agent review', 'Validate refreshed PR-Agent review']) {
    assert.match(stepDefinition(name), /^ {8}if:.*steps\.providers\.outcome == 'success'/mu, name);
  }
});

test('repository reviews publish findings inline by default', async () => {
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  const reviewerSettings = settings.split(/^\[pr_reviewer\]$/mu)[1]?.split(/^\[/mu)[0] ?? '';
  assert.match(reviewerSettings, /^inline_key_issues = true$/mu);
  assert.match(stepDefinition('Run PR-Agent'), /PR_REVIEWER__INLINE_KEY_ISSUES: \$\{\{ steps\.revision\.outputs\.upstream_inline == 'true' \}\}/u);
});

test('automatic summaries use low effort, smaller budgets and skip review-only context', () => {
  const summary = stepDefinition('Run PR-Agent summary');
  assert.match(summary, /^ {10}CONFIG__REASONING_EFFORT: "low"$/mu);
  assert.match(summary, /^ {10}CONFIG__MAX_MODEL_TOKENS: "32000"$/mu);
  assert.match(summary, /^ {10}CONFIG__MAX_OUTPUT_TOKENS: "6000"$/mu);
  assert.match(summary, /^ {10}CONFIG__MAX_COMMITS_TOKENS: "-1"$/mu);
  assert.match(summary, /^ {10}CONFIG__REPO_CONTEXT_FILES: '\[\]'$/mu);
  assert.match(workflow, /^ {6}PR_DESCRIPTION__MAX_AI_CALLS: "2"$/mu);
});

test('ordinary PR discussion skips review work, including comments with links', async () => {
  await withGitHub(async ({ state, env }) => {
    for (const body of ['调整好了', '检查记录在 https://corp.example/actions/run', '可以用 /ask 追问']) {
      assert.deepEqual(await capture(await commentEvent(env, body)), {});
    }
    assert.deepEqual(state.requests, []);
  });
  const reviewJob = workflow.split('\njobs:\n  run-luoshen-review:\n')[1]?.split('\n    runs-on:')[0] ?? '';
  assert.match(reviewJob, /contains\(github\.event\.comment\.body, '\/'\) &&/u);
});

test('manual describe commands select only the summary action', async () => {
  const actions = ['Run PR-Agent summary', 'Run PR-Agent'];
  const canRun = actions.map((name) => {
    const condition = /^ {8}if: \$\{\{ (.+) \}\}$/mu.exec(stepDefinition(name))?.[1];
    assert.ok(condition, `missing workflow condition for ${name}`);
    return new Function('github', 'steps', 'cancelled', `return Boolean(${condition});`);
  });
  const cases = [
    ['workflow_run', '', [true, true]],
    ['issue_comment', '/describe', [true, false]],
    ['issue_comment', '/describe\u00a0', [true, false]],
    ['issue_comment', '  /DESCRIBE_PR\n', [true, false]],
    ['issue_comment', '/review', [false, true]],
    ['issue_comment', '/review --pr_reviewer.inline_key_issues=true', [false, true]],
    ['issue_comment', '/ask what does /describe do?', [false, true]],
    ['issue_comment', '\u0085> ![image](example.png)\n\n/ask Can you explain the impact?', [false, true]],
    ['issue_comment', `/ask ${longCommentText}`, [false, true]],
    ['issue_comment', '/describe_extra', [false, true]],
  ];
  await withGitHub(async ({ env }) => {
    for (const [event, body, expected] of cases) {
      const eventEnv = event === 'issue_comment' ? await commentEvent(env, body) : { ...env, EVENT_HEAD: head };
      const revision = await capture(eventEnv);
      const github = { event_name: event, event: { comment: { body } } };
      const steps = { providers: { outcome: 'success' }, revision: { outcome: 'success', outputs: revision } };
      assert.deepEqual(canRun.map((matches) => matches(github, steps, () => false)), expected, body.slice(0, 60) || event);
    }
  });
});

test('manual summary arguments are rejected before either model step can run', async () => {
  const commands = [
    '/describe --config.reasoning_effort=medium --config.max_output_tokens=12000',
    '/describe_pr --config.max_model_tokens=64000',
    '/describe --pr_description.max_ai_calls=5',
    '/describe --pr_description.enable_help_text=true',
    '/de"scribe" --config={max_output_tokens: 12000}',
    '/de\\scribe --config__max_output_tokens=12000',
    '\u0085/describe --config.reasoning_effort=medium',
  ];
  await withGitHub(async ({ env }) => {
    for (const command of commands) {
      const manual = await commentEvent(env, command);
      await assert.rejects(capture(manual), { stderr: /Error: Use \/describe or \/describe_pr without arguments/u });
      assert.equal(await readFile(env.GITHUB_OUTPUT, 'utf8'), '');
    }
  });
});

test('long comment bodies do not enter the runner environment and review validation still reads the command', async () => {
  const review = `/review ${longCommentText}`;
  assert.ok(Buffer.byteLength(review) > 128 * 1024);
  await withGitHub(async ({ env }) => {
    const manual = await commentEvent(env, review);
    const revision = await capture(manual);
    assert.equal(revision.head, head);
    await assert.rejects(submit(manual, revision, ''), /did not produce structured review output/u);
  });
  assert.doesNotMatch(workflow, /^ +[A-Z_]+: \$\{\{ github\.event\.comment\.body \}\}/mu);
});

test('large reviews use bounded chunking and show coverage gaps', async () => {
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  const action = stepDefinition('Run PR-Agent');
  assert.match(action, /^ {10}PR_REVIEWER__ENABLE_LARGE_PR_CHUNKING: "true"$/mu);
  assert.match(action, /^ {10}PR_REVIEWER__MAX_NUMBER_OF_CALLS: "5"$/mu);
  assert.match(action, /^ {10}PR_REVIEWER__ENABLE_REVIEW_COVERAGE_FOOTER: "true"$/mu);
  assert.match(action, /^ {10}PR_REVIEWER__REQUIRE_PRIORITY_FILES: "true"$/mu);
  assert.match(workflow, /^ {6}CONFIG__OUTPUT_RUN_DETAILS: "true"$/mu);
  assert.match(settings, /^enable_large_pr_chunking = true$/mu);
  assert.match(settings, /^max_number_of_calls = 5$/mu);
  assert.match(settings, /^enable_review_coverage_footer = true$/mu);
  assert.match(settings, /^require_priority_files = true$/mu);
  assert.match(settings, /^output_run_details = true$/mu);
});

test('provider retries are bounded and exhausted attempts fail the action', async () => {
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  assert.match(workflow, /^ {6}CONFIG__AI_TIMEOUT: "180"$/mu);
  assert.match(workflow, /^ {6}CONFIG__NUM_RETRIES: "1"$/mu);
  assert.match(workflow, /^ {6}CONFIG__RETRY_SAME_MODEL_ON_TIMEOUT: "false"$/mu);
  assert.match(workflow, /^ {6}CONFIG__PROPAGATE_COMMAND_ERRORS: "true"$/mu);
  assert.match(workflow, /^ {6}GITHUB_ACTION_CONFIG__FAIL_ON_COMMAND_ERRORS: "true"$/mu);
  assert.match(workflow, /^ {6}CONFIG__RETRY_SAME_MODEL_ON_LENGTH: "false"$/mu);
  assert.match(workflow, /^ {6}CONFIG__ENABLE_AUTO_APPROVAL: "false"$/mu);
  assert.match(workflow, /^ {6}CONFIG__SKIP_UNCHANGED_DIFF: "false"$/mu);
  assert.match(settings, /^ai_timeout = 180$/mu);
  assert.match(settings, /^retry_same_model_on_timeout = false$/mu);
  assert.match(settings, /^retry_same_model_on_length = false$/mu);
  assert.match(settings, /^propagate_command_errors = true$/mu);
  assert.match(settings, /^enable_auto_approval = false$/mu);
  assert.match(settings, /^skip_unchanged_diff = false$/mu);
});

test('a failing automatic summary still allows review and keeps the attempt failed', () => {
  for (const { summary, review, revision } of [
    { summary: 'Run PR-Agent summary', review: 'Run PR-Agent', revision: 'revision' },
    { summary: 'Retry PR-Agent summary', review: 'Retry PR-Agent', revision: 'retry_revision' },
  ]) {
    const summaryStep = stepDefinition(summary);
    const reviewStep = stepDefinition(review);
    assert.ok(summaryStep, `${summary} must run independently of ${review}`);
    assert.ok(workflow.indexOf(`- name: ${summary}\n`) < workflow.indexOf(`- name: ${review}\n`));
    assert.match(summaryStep, /github\.event_name == 'workflow_run'/u);
    assert.doesNotMatch(summaryStep, /continue-on-error:/u);
    const condition = /^ {8}if: \$\{\{ (.+) \}\}$/mu.exec(reviewStep)?.[1];
    assert.match(condition ?? '', /!cancelled\(\)/u);
    const canReview = new Function('cancelled', 'steps', `return (${condition});`);
    assert.equal(canReview(() => false, {
      providers: { outcome: 'success' },
      [revision]: { outcome: 'success', outputs: { head } },
    }), true);
    assert.equal(canReview(() => false, {
      providers: { outcome: 'failure' },
      [revision]: { outcome: 'success', outputs: { head } },
    }), false);
    assert.equal(canReview(() => false, {
      providers: { outcome: 'success' },
      [revision]: { outcome: 'failure', outputs: { head } },
    }), false);
    assert.equal(canReview(() => false, {
      providers: { outcome: 'success' },
      [revision]: { outcome: 'success', outputs: { head: '' } },
    }), false);
    assert.equal(canReview(() => true, {
      providers: { outcome: 'success' },
      [revision]: { outcome: 'success', outputs: { head } },
    }), false);
  }
});

test('only PR lifecycle, target branch and commit changes signal automatic review', () => {
  const types = /^  pull_request:\n    types: \[([^\n]+)\]/mu.exec(signalWorkflow)?.[1].split(', ');
  assert.deepEqual(types, ['opened', 'reopened', 'ready_for_review', 'synchronize', 'edited']);
  assert.match(signalWorkflow, /github\.event\.action != 'edited' \|\| github\.event\.changes\.base != null/u);
  assert.match(signalWorkflow, /github\.event\.before != github\.event\.after/u);
  assert.match(workflow, /^  issue_comment:\n    types: \[created\]$/mu);
});

test('runs record the PR number and original head for exact review history lookup', () => {
  assert.match(workflow, /format\('洛神 · PR #\{0\}\{1\}', github\.event\.workflow_run\.pull_requests\[0\]\.number \|\| github\.event\.issue\.number,/u);
  assert.match(workflow, /format\(' \{0\}', github\.event\.workflow_run\.head_sha\)/u);
});

test('signal scope checks canonical workflow, repository, PR and immutable head before any publication', async () => {
  await withGitHub(async ({ state, env }) => {
    const run = signalEvent(env).workflow_run;
    for (const override of [
      { path: '.github/workflows/other.yml' },
      { repository: { full_name: 'elsewhere/example' } },
      { pull_requests: [run.pull_requests[0], run.pull_requests[0]] },
      { pull_requests: [{ number: 42, url: 'https://example.net/untrusted' }] },
    ]) assert.deepEqual(await capture({ ...env, SIGNAL_OVERRIDE: JSON.stringify(override) }), {});
    assert.deepEqual(state.requests, []);

    state.pr.head.sha = 'c'.repeat(40);
    const stale = { pull_requests: [{ ...run.pull_requests[0], head: { sha: state.pr.head.sha } }] };
    assert.deepEqual(await capture({ ...env, SIGNAL_OVERRIDE: JSON.stringify(stale) }), {});
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('authors and maintainers can pause and resume without running the model', async () => {
  await withGitHub(async ({ state, env }) => {
    const author = state.pr.user;
    const mode = { ...env, PR_AGENT_PAUSE_COMMANDS: 'true', PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
    state.pr.labels = [{ name: 'keep-this-label' }];
    state.disconnectLabel = true;
    assert.deepEqual(await capture(await commentEvent(mode, '/review pause', author, 'NONE')), {});
    assert.deepEqual(state.pr.labels.map(({ name }) => name), ['keep-this-label', 'luoshen:pause']);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /pause · confirmed/u);
    assert.deepEqual(await capture(mode), {});
    const manual = await capture(await commentEvent(mode, '/review'));
    assert.equal(JSON.parse(await readFile(manual.review_context, 'utf8')).mode, 'full');

    const command = await commentEvent(mode, '/review resume');
    await capture({ ...command, GITHUB_RUN_ATTEMPT: '2' });
    assert.deepEqual(state.pr.labels.map(({ name }) => name), ['keep-this-label', 'luoshen:pause']);
    assert.deepEqual(await capture(command), {});
    assert.deepEqual(state.pr.labels.map(({ name }) => name), ['keep-this-label']);
    assert.match(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'), /resume · confirmed/u);
    const next = await capture({ ...mode, PR_AGENT_REVIEW_CONTEXT_PATH: mode.PR_AGENT_REVIEW_CONTEXT_PATH + '.next' });
    assert.equal(next.head, head);
    assert.deepEqual(state.requests.filter(({ method, url }) => method !== 'GET' && url.includes('/labels')).map(({ method }) => method),
      ['POST', 'DELETE']);
    assert.ok(signalWorkflow.includes("contains(github.event.pull_request.labels.*.name, 'luoshen:pause')"));
  });
});

test('pause commands have no effect before opt-in and a leftover label does not silence reviews', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, PR_AGENT_PAUSE_COMMANDS: '', PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
    const author = await commentEvent(mode, '/review pause', state.pr.user, 'NONE');
    assert.deepEqual(await capture(author), {});
    const maintainerCommand = await commentEvent(mode, '/review pause');
    assert.deepEqual(await capture(maintainerCommand), {});
    assert.deepEqual(state.pr.labels, []);
    assert.deepEqual(state.requests, []);

    state.pr.labels = [{ name: 'luoshen:pause' }];
    assert.equal((await capture(mode)).head, head);
  });
});

test('pause commands consume edited, unauthorized, misplaced and failed label writes safely', async (t) => {
  for (const name of ['edited comment', 'read-only account', 'wrong PR', 'closed PR', 'fork', 'label write failed']) {
    await t.test(name, async () => {
      await withGitHub(async ({ state, env }) => {
        if (name === 'edited comment') state.currentComment = { body: '/review resume' };
        if (name === 'read-only account') state.permission = 'read';
        if (name === 'wrong PR') state.currentComment = { issue_url: 'https://api.github.com/repos/corp/example/issues/43' };
        if (name === 'closed PR') state.pr.state = 'closed';
        if (name === 'fork') state.pr.head.repo.full_name = 'another/fork';
        if (name === 'label write failed') state.labelStatus = 422;
        const command = await commentEvent({ ...env, PR_AGENT_PAUSE_COMMANDS: 'true' }, '/review pause');
        assert.deepEqual(await capture(command), {});
        assert.deepEqual(state.pr.labels, []);
        const summary = await readFile(env.GITHUB_STEP_SUMMARY, 'utf8');
        assert.match(summary, name === 'label write failed' ? /pause · write_unverified/u : /pause · rejected/u);
        const writes = state.requests.filter(({ method, url }) => method !== 'GET' && url.includes('/labels'));
        assert.equal(writes.length, name === 'label write failed' ? 1 : 0);
      });
    });
  }
});

test('the untrusted author route only consumes standalone pause commands and never dispatches a model', async () => {
  const modelSteps = ['Run PR-Agent summary', 'Run PR-Agent', 'Retry PR-Agent summary', 'Retry PR-Agent'];
  const canRunModel = modelSteps.map((name) => {
    const condition = /^ {8}if: \$\{\{ (.+) \}\}$/mu.exec(stepDefinition(name))?.[1];
    assert.ok(condition, name);
    return new Function('github', 'steps', 'cancelled', `return Boolean(${condition});`);
  });
  await withGitHub(async ({ state, env }) => {
    state.pr.labels = [{ name: 'keep-this-label' }];
    const author = state.pr.user;
    const run = async (body, actor = author) => {
      const result = await capture(await commentEvent({ ...env, PR_AGENT_PAUSE_COMMANDS: 'true' }, body, actor, 'NONE'));
      assert.deepEqual(result, {});
      const github = { event_name: 'issue_comment' };
      const revision = { outcome: 'success', outputs: { head: '', manual_summary: '', ...result } };
      const steps = { providers: { outcome: 'skipped' }, revision, retry_revision: { outcome: 'skipped', outputs: { head: '' } } };
      assert.deepEqual(canRunModel.map((canRun) => canRun(github, steps, () => false)), [false, false, false, false]);
    };

    for (const body of ['I could /review pause', '/review pause after lunch', '/review resume\nPlease confirm',
      '  /review\tPAUSE\r\n']) {
      await run(body);
    }
    await run('/review pause', maintainer);
    assert.deepEqual(state.requests, []);
    assert.deepEqual(state.pr.labels.map(({ name }) => name), ['keep-this-label']);

    await run('/review PAUSE\r\n');
    assert.deepEqual(state.pr.labels.map(({ name }) => name), ['keep-this-label', 'luoshen:pause']);
    await run('/review resume');
    assert.deepEqual(state.pr.labels.map(({ name }) => name), ['keep-this-label']);
    assert.deepEqual(state.requests.filter(({ method }) => method !== 'GET'), [
      { method: 'POST', url: '/repos/corp/example/issues/42/labels', body: { labels: ['luoshen:pause'] } },
      { method: 'DELETE', url: '/repos/corp/example/issues/42/labels/luoshen%3Apause', body: undefined },
    ]);
  });
});

test('a completed workflow with a skipped signal never starts a model review', async () => {
  await withGitHub(async ({ state, env }) => {
    state.jobs[9001][0].conclusion = 'skipped';
    assert.deepEqual(await capture(env), {});
    assert.deepEqual(reviewWrites(state), []);
  });
});

test('the PR agent signal matcher uses the workflow job display name', async () => {
  const name = /^  signal-review-ready:\n    name: (.+)$/mu.exec(signalWorkflow)?.[1];
  const source = await readFile(new URL('../scripts/pr-agent-workflow.mjs', import.meta.url), 'utf8');
  const matcher = /^export const reviewSignalJobName = '([^']+)';$/mu.exec(source)?.[1];
  assert.equal(name, signalJobName);
  assert.equal(matcher, signalJobName);
});

test('the pre-rename signal job still wakes automatic review', async () => {
  await withGitHub(async ({ state, env }) => {
    state.jobs[9001][0].name = 'signal';
    assert.equal((await capture(env)).head, head);
  });
});

test('subsequent automatic events skip a review already completed for the same PR and head', async () => {
  await withGitHub(async ({ state, env }) => {
    recordAutomaticRun(state);
    for (const action of ['opened', 'reopened', 'ready_for_review', 'synchronize']) {
      assert.deepEqual(await capture({ ...env, EVENT_ACTION: action, EVENT_HEAD: head }), {});
    }
  });
});

test('a failed inline review POST allows the same revision to publish once on a later run', async () => {
  await withGitHub(async ({ state, env }) => {
    const review = prioritizedReview('P1');
    const revision = await capture(env);
    state.postStatus = 503;
    await submit(env, revision, review);
    assert.equal(state.inlineComments.length, 0);
    assert.equal(reviewWrites(state).length, 1);
    const failedOutput = await readFile(env.GITHUB_OUTPUT, 'utf8');
    assert.match(failedOutput, /^publication_failed=true$/mu);
    assert.doesNotMatch(failedOutput, /^(?:review_key|retry)=/mu);
    recordAutomaticRun(state, { runId: Number(env.GITHUB_RUN_ID), ranReview: false, conclusion: 'failure' });

    state.postStatus = 200;
    state.comments = [freshComment('pr-agent:describe:persistent'), freshComment('pr-agent:review:full')];
    const next = { ...env, GITHUB_RUN_ID: '12346' };
    const retried = await capture(next);
    assert.equal(retried.head, revision.head, 'a failed COMMENT did not complete the revision');
    assert.equal(retried.base, revision.base);
    await submit(next, retried, review);
    const successfulOutput = await readFile(next.GITHUB_OUTPUT, 'utf8');
    assert.match(successfulOutput, new RegExp(`^review_key=${base} main$`, 'mu'));
    assert.doesNotMatch(successfulOutput, /^publication_failed=/mu);
    await submit(next, retried, review);
    assert.deepEqual(reviewWrites(state).map(({ body }) => body.event), ['COMMENT', 'COMMENT']);
    assert.equal(state.inlineComments.length, 1);
    assert.equal(state.inlineComments[0].commit_id, head);
    assert.match(state.inlineComments[0].body, /Count regression/u);

    recordAutomaticRun(state, { runId: Number(next.GITHUB_RUN_ID), ranReview: /^review_key=/mu.test(successfulOutput) });
    assert.deepEqual(await capture({ ...env, GITHUB_RUN_ID: '12347' }), {});
  });
});

test('a new head is reviewed even when the previous commit was already reviewed', async () => {
  await withGitHub(async ({ state, env }) => {
    recordAutomaticRun(state);
    const newHead = 'c'.repeat(40);
    state.pr.head.sha = newHead;
    const revision = await capture({ ...env, EVENT_ACTION: 'synchronize', EVENT_HEAD: newHead });
    assert.equal(revision.head, newHead);
  });
});

test('reviews for other PRs, manual runs and skipped automatic runs do not satisfy deduplication', async () => {
  await withGitHub(async ({ state, env }) => {
    recordAutomaticRun(state, { number: 43 });
    recordAutomaticRun(state, { runId: 13 });
    state.runs[13].event = 'issue_comment';
    recordAutomaticRun(state, { runId: 14, ranReview: false });
    const revision = await capture({ ...env, EVENT_ACTION: 'ready_for_review', EVENT_HEAD: head });
    assert.equal(revision.head, head);
  });
});

test('an outdated queued event cannot review the new head on behalf of an older commit', async () => {
  await withGitHub(async ({ state, env }) => {
    state.pr.head.sha = 'c'.repeat(40);
    assert.deepEqual(await capture({ ...env, EVENT_ACTION: 'synchronize', EVENT_HEAD: head }), {});
  });
});

test('an explicit manual /review still runs for a previously reviewed head', async () => {
  await withGitHub(async ({ state, env }) => {
    recordAutomaticRun(state);
    const manual = await commentEvent(env, '  /review');
    const revision = await capture(manual);
    assert.equal(revision.head, head);
    await submit(manual, revision, '{"merge_recommendation":"no_concerns_found"}');
    assert.equal(state.requests.some(({ url }) => url.includes('/actions/workflows/')), false);
  });
});

test('unreadable review history fails before starting another automatic review', async () => {
  await withGitHub(async ({ state, env }) => {
    state.runListStatus = 403;
    await assert.rejects(capture({ ...env, EVENT_HEAD: head }), /Cannot read prior automatic reviews \(HTTP 403\)/u);
  });
});

for (const recommendation of ['no_concerns_found', 'needs_review']) {
  test(`${recommendation} does not request changes`, async () => {
    await withGitHub(async ({ state, env }) => {
      const revision = await capture(env);
      await submit(env, revision, JSON.stringify({ merge_recommendation: recommendation }));
      assert.equal(state.requests.filter((request) => request.method === 'POST').length, 0);
    });
  });
}

test('malformed or unknown recommendations fail without changing the review', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    for (const result of ['{', '{}', '{"merge_recommendation":"unknown"}']) {
      await assert.rejects(submit(env, revision, result));
    }
    assert.equal(state.requests.filter((request) => request.method === 'POST').length, 0);
  });
});

test('missing output fails only when a review was expected', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    await assert.rejects(submit(env, revision, ''));
    await assert.rejects(submit(await commentEvent(env, '  /review --some-option'), revision, ''));
    const incremental = await submit(await commentEvent(env, '/review -i'), revision, '');
    assert.match(incremental.stdout, /warning.*Incremental review.*output/iu);
    await submit(await commentEvent(env, '/ask a question'), revision, '');
    state.pr.title = '[Auto] ignored';
    await submit(env, revision, '');
    assert.equal(state.requests.filter((request) => request.method === 'POST').length, 0);
  });
});

test('an empty pull request may finish without structured review output', async () => {
  await withGitHub(async ({ state, env }) => {
    state.pr.changed_files = 0;
    const revision = await capture(env);
    const result = await submit(env, revision, '');
    assert.match(result.stdout, /no changed files/iu);
    assert.equal(state.requests.some((request) => request.method !== 'GET'), false);
  });
});

test('empty-review output requires a verified empty diff and an unchanged target', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    for (const count of [1, null, undefined, '0']) {
      state.pr.changed_files = count;
      await assert.rejects(submit(env, revision, ''), /did not produce structured review output/u);
    }
    state.pr.changed_files = 0;
    state.refStatus = 403;
    await assert.rejects(submit(env, revision, ''), /Cannot verify target branch \(HTTP 403\)/u);
  });
});

test('an empty PR file count must agree with an exact commit comparison', async () => {
  await withGitHub(async ({ state, env }) => {
    state.pr.changed_files = 0;
    const revision = await capture(env);
    state.compareResponse = { status: 'ahead', base_commit: { sha: base }, files: [{ filename: 'src/changed.js' }] };
    await assert.rejects(submit(env, revision, ''), /did not produce structured review output/u);
    state.compareResponse = { status: 'ahead', base_commit: { sha: base } };
    await assert.rejects(submit(env, revision, ''), /Invalid PR comparison/u);
    state.compareResponse = undefined;
    state.compareStatus = 403;
    await assert.rejects(submit(env, revision, ''), /Cannot verify PR comparison \(HTTP 403\)/u);
  });
});

test('automatic reviews and authorized review or RC comments share a queue', () => {
  const concurrency = /^concurrency:\n((?: {2}[^\n]*\n)+)/mu.exec(workflow)?.[1] ?? '';
  assert.match(concurrency, /^  queue: max$/mu);
  assert.doesNotMatch(concurrency, /cancel-in-progress:/u);
  const group = /^  group: >-\n((?: {4}[^\n]*\n)+)/mu.exec(concurrency)?.[1]
    .trim().replace(/\n +/gu, ' ');
  assert.ok(group);
  const groupFor = (github, vars = {}) => group.replace(/\$\{\{ (.*?) \}\}/gu, (_, expression) =>
    new Function('github', 'vars', 'contains', 'fromJSON', 'return (' + expression.replaceAll('\\', '\\\\') + ');')(
      github, vars, (haystack, needle) => Array.isArray(haystack)
        ? haystack.some((value) => value.toLowerCase() === needle.toLowerCase())
        : haystack.toLowerCase().includes(needle.toLowerCase()), JSON.parse,
    ));
  const automatic = (number) => groupFor({
    event_name: 'workflow_run',
    event: { workflow_run: { pull_requests: [{ number }] }, issue: {} },
  });
  const comment = (body, association = 'OWNER', type = 'User', isAuthor = false, pauseEnabled = true) => groupFor({
    event_name: 'issue_comment',
    event: { workflow_run: { pull_requests: [{}] }, issue: { number: 42, user: { id: 1 } },
      sender: { type, id: isAuthor ? 1 : 2 }, comment: { body, author_association: association } },
  }, { PR_AGENT_PAUSE_COMMANDS: String(pauseEnabled) });
  assert.equal(comment('  /review'), automatic(42));
  assert.equal(comment('/"ReVIEW"'), automatic(42));
  assert.equal(comment('/"review" -i'), automatic(42));
  assert.equal(comment('/request-changes P1 ' + head + ' ' + base + ' main'), automatic(42));
  assert.equal(comment('/review pause', 'NONE', 'User', true), automatic(42));
  assert.equal(comment('/review resume', 'CONTRIBUTOR', 'User', true), automatic(42));
  assert.equal(comment('/review PAUSE\r\n', 'NONE', 'User', true), automatic(42));
  assert.notEqual(comment('Discussion about /review pause', 'NONE', 'User', true), automatic(42));
  assert.notEqual(comment('/review pause', 'NONE', 'User', true, false), automatic(42));
  assert.notEqual(comment('/review pause', 'NONE'), automatic(42));
  assert.notEqual(automatic(43), automatic(42));
  assert.notEqual(comment('已更新'), automatic(42));
  assert.notEqual(comment('/review', 'CONTRIBUTOR'), automatic(42));
  assert.notEqual(comment('/review', 'MEMBER', 'Bot'), automatic(42));
});

test('the workflow validates empty output and only marks a verified revision complete', () => {
  const validator = stepDefinition('Validate PR-Agent review');
  assert.match(validator, /if: \$\{\{ !cancelled\(\) && steps\.providers\.outcome == 'success' && steps\.revision\.outputs\.head != '' \}\}/u);
  assert.match(validator, /REVIEW_RESULT: \$\{\{ steps\.pr_agent\.outputs\.review \}\}/u);
  assert.match(workflow, /GITHUB_ACTION_CONFIG__ENABLE_OUTPUT: "true"/u);
  const completion = workflow.split('      - name: Confirm completed automatic review ')[1];
  const condition = /^        if: \$\{\{ (.*) \}\}$/mu.exec(completion)?.[1];
  assert.ok(condition);
  const records = (eventName, reviewKey, retry = '', refreshedKey = '') =>
    new Function('github', 'steps', 'return (' + condition + ');')({ event_name: eventName }, {
      validation: { outputs: { retry, review_key: reviewKey } },
      retry_validation: { outputs: { review_key: refreshedKey } },
    });
  assert.equal(records('workflow_run', 'review key'), true);
  assert.equal(records('workflow_run', '', 'true', 'refreshed key'), true);
  assert.equal(records('workflow_run', 'review key', 'true'), false);
  assert.equal(records('workflow_run', ''), false);
  assert.equal(records('issue_comment', 'review key'), false);
});

test('the workflow posts a persistent PR summary with a diagram before base settings are available', async () => {
  assert.match(workflow, /^ {6}PR_DESCRIPTION__PUBLISH_DESCRIPTION_AS_COMMENT: "true"$/mu);
  assert.match(workflow, /^ {6}PR_DESCRIPTION__PUBLISH_DESCRIPTION_AS_COMMENT_PERSISTENT: "true"$/mu);
  assert.match(workflow, /^ {6}PR_DESCRIPTION__ENABLE_PR_DIAGRAM: "true"$/mu);
  const settings = await readFile(new URL('../.pr_agent.toml', import.meta.url), 'utf8');
  const description = settings.split('[pr_description]\n')[1]?.split('\n[')[0] ?? '';
  assert.match(description, /^enable_pr_diagram = true$/mu);
});

test('a changed head or base reports an out-of-date review', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    state.pr.head.sha = 'c'.repeat(40);
    await assert.rejects(submit(env, revision, '{"merge_recommendation":"changes_required"}'));
    state.pr.head.sha = head;
    state.refs.main = 'd'.repeat(40);
    await assert.rejects(submit(env, revision, '{"merge_recommendation":"changes_required"}'));
    assert.equal(state.requests.filter((request) => request.method === 'POST').length, 0);
  });
});

test('capture uses the current branch tip when the PR base SHA is stale', async () => {
  await withGitHub(async ({ state, env }) => {
    state.pr.base.sha = 'c'.repeat(40);
    const revision = await capture(env);
    assert.equal(revision.base, base);
    assert.equal(revision.base_ref, 'main');
    state.pr.base.sha = 'd'.repeat(40);
    await submit(env, revision, '{"merge_recommendation":"no_concerns_found"}');
  });
});

test('a target branch advance is detected even when the PR base SHA is unchanged', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    state.refs.main = 'd'.repeat(40);
    await assert.rejects(submit(env, revision, '{"merge_recommendation":"no_concerns_found"}'), /PR revision changed during review/u);
    assert.equal(state.pr.base.sha, base);
  });
});

test('an advancing target causes a bounded automatic refresh of the review', async () => {
  await withGitHub(async ({ state, env }) => {
    const oldRevision = await capture(env);
    const newBase = 'd'.repeat(40);
    state.refs.main = newBase;
    const output = '{"merge_recommendation":"no_concerns_found"}';
    await submit({ ...env, PR_AGENT_ALLOW_RETRY: 'true' }, oldRevision, output);
    assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^retry=true$/mu);
    const newRevision = await capture(env);
    assert.equal(newRevision.base, newBase);
    await submit(env, newRevision, output);
    state.refs.main = 'e'.repeat(40);
    await assert.rejects(submit(env, newRevision, output), /PR revision changed during review/u);
  });
});

test('a transient PR API failure reuses the current review and coverage proof', async () => {
  await withGitHub(async ({ state, env }) => {
    const mode = { ...env, ...approvalEnv, PR_AGENT_ALLOW_RETRY: 'true' };
    const revision = await capture(mode);
    state.prReadFailures = [{ status: 503 }];
    const decision = await approvalRevision(mode, revision, cleanReview());
    assert.equal(decision?.allowApproval, true);
    const output = await readFile(env.GITHUB_OUTPUT, 'utf8');
    assert.match(output, /^review_key=/mu);
    assert.doesNotMatch(output, /^retry=true$/mu);
    assert.equal(reviewWrites(state).length, 0);
  });
});

for (const [name, failures, expectedReads] of [
  ['persistent GitHub unavailability', [{ status: 503 }, { status: 503 }], 2],
  ['a server-directed wait', [{ status: 503, retryAfter: '60' }], 1],
  ['rate limiting', [{ status: 429 }], 1],
]) {
  test(`revision verification stops after ${name}`, async () => {
    await withGitHub(async ({ state, env }) => {
      const mode = { ...env, ...approvalEnv, PR_AGENT_ALLOW_RETRY: 'true' };
      const revision = await capture(mode);
      state.prReadFailures = [...failures];
      state.requests.length = 0;
      await assert.rejects(approvalRevision(mode, revision, cleanReview()),
        new RegExp(`Cannot verify PR revision \\(HTTP ${failures[0].status}\\)`, 'u'));
      assert.equal(state.requests.filter(({ method, url }) =>
        method === 'GET' && url === '/repos/corp/example/pulls/42').length, expectedReads);
      assert.doesNotMatch(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^(?:approval_revision|review_key|retry)=/mu);
      assert.equal(reviewWrites(state).length, 0);
    });
  });
}

test('the workflow retries both tools once with the same pinned image and validates the new revision', () => {
  const uses = /^ {8}uses: (\S+)/mu;
  const image = uses.exec(stepDefinition('Run PR-Agent'))?.[1] ?? '';
  assert.match(image, /^docker:\/\/pragent\/pr-agent@sha256:[0-9a-f]{64}$/u);
  const summary = stepDefinition('Run PR-Agent summary');
  const retrySummary = stepDefinition('Retry PR-Agent summary');
  const retry = stepDefinition('Retry PR-Agent');
  assert.match(stepDefinition('Capture refreshed PR revision'), /!cancelled\(\) && steps\.validation\.outputs\.retry == 'true'/u);
  assert.equal(uses.exec(summary)?.[1], image);
  assert.equal(uses.exec(retrySummary)?.[1], image);
  assert.equal(uses.exec(retry)?.[1], image);
  assert.match(summary, /with: &pr_agent_entrypoint\n {10}entrypoint: \/app\/\.venv\/bin\/python/u);
  assert.match(retrySummary, /with: \*pr_agent_entrypoint/u);
  assert.match(retry, /with: \*pr_agent_entrypoint/u);
  assert.match(retrySummary, /env: \*pr_agent_summary_env/u);
  assert.match(retry, /env: \*pr_agent_env/u);
  const recheck = stepDefinition('Validate refreshed PR-Agent review');
  assert.match(recheck, /!cancelled\(\) && steps\.validation\.outputs\.retry == 'true'/u);
  assert.match(recheck, /steps\.retry_revision\.outputs\.base/u);
  assert.match(recheck, /steps\.pr_agent_retry\.outputs\.review/u);
});

test('retry never follows a changed head or retargeted PR', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    const expected = { ...env, EXPECTED_HEAD: revision.head, EXPECTED_BASE_REF: revision.base_ref };
    state.pr.head.sha = 'c'.repeat(40);
    await assert.rejects(capture(expected), /PR revision changed before retry/u);
    state.pr.head.sha = head;
    state.pr.base.ref = 'release';
    state.refs.release = base;
    await assert.rejects(capture(expected), /PR revision changed before retry/u);
  });
});

test('a retried pull request must refresh both persistent comments', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    const output = '{"merge_recommendation":"no_concerns_found"}';
    state.comments.length = 0;
    await assert.rejects(submit(env, revision, output), /summary and review were not both refreshed/u);
    const updated = new Date(Date.now() + 1000).toISOString();
    state.comments.push(...['pr-agent:describe:persistent', 'pr-agent:review:full'].map((marker) => ({
      user: { login: 'github-actions[bot]' }, updated_at: updated, body: `<!-- ${marker} -->`,
    })));
    await submit(env, revision, output);
  });
});

test('retargeting to another branch with the same SHA invalidates a review', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    state.pr.base.ref = 'release';
    state.refs.release = base;
    await assert.rejects(submit(env, revision, '{"merge_recommendation":"no_concerns_found"}'), /PR revision changed during review/u);
  });
});

test('target branch names with slashes and equals signs are captured safely', async () => {
  await withGitHub(async ({ state, env }) => {
    state.pr.base.ref = 'release/candidate=1';
    state.refs[state.pr.base.ref] = base;
    const revision = await capture(env);
    assert.equal(revision.base_ref, state.pr.base.ref);
    assert.equal(revision.base, base);
    await submit(env, revision, '{"merge_recommendation":"no_concerns_found"}');
  });
});

test('missing, unreadable or invalid target branch references fail closed', async () => {
  await withGitHub(async ({ state, env }) => {
    for (const status of [403, 404, 500]) {
      state.refStatus = status;
      await assert.rejects(capture(env));
    }
    state.refStatus = 200;
    state.refs.main = 'invalid-sha';
    await assert.rejects(capture(env));
    state.refs.main = base;
    for (const reference of [
      { ref: 'refs/heads/other', object: { type: 'commit', sha: base } },
      { ref: 'refs/heads/main', object: { type: 'tag', sha: base } },
      { ref: 'refs/heads/main', object: {} },
    ]) {
      state.refResponse = reference;
      await assert.rejects(capture(env));
    }
    state.refResponse = undefined;
    state.pr.base.ref = 'main\ninvalid';
    await assert.rejects(capture(env));
    state.pr.base.ref = 'main';
    state.pr.base.repo.full_name = 'other/repository';
    await assert.rejects(capture(env));
  });
});

test('an unreadable target branch during review fails closed', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    state.refStatus = 403;
    await assert.rejects(submit(env, revision, '{"merge_recommendation":"no_concerns_found"}'), /Cannot verify target branch \(HTTP 403\)/u);
  });
});

test('a target branch advance while checking synchronized comments invalidates the review', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    const updatedAt = new Date(Date.now() + 1000).toISOString();
    for (const marker of ['pr-agent:describe:persistent', 'pr-agent:review:full']) {
      state.comments.push({ user: { login: 'github-actions[bot]' }, updated_at: updatedAt, body: `<!-- ${marker} -->` });
    }
    state.baseAfterCommentList = 'd'.repeat(40);
    await assert.rejects(submit({ ...env, EVENT_ACTION: 'synchronize' }, revision, '{"merge_recommendation":"no_concerns_found"}'), /PR revision changed during review/u);
  });
});

test('manual review of a fork or deleted head repository skips both model steps', async () => {
  await withGitHub(async ({ state, env }) => {
    const manualReview = await commentEvent(env, '/review');
    for (const repo of [{ full_name: 'outside/fork' }, null]) {
      state.pr.head.repo = repo;
      assert.deepEqual(await capture(manualReview), {});
    }
    assert.ok(state.requests.every(({ method }) => method === 'GET'));
  });
});

test('a head repository that changes during a run does not change formal reviews', async () => {
  await withGitHub(async ({ state, env }) => {
    const revision = await capture(env);
    state.pr.head.repo.full_name = 'outside/fork';
    await submit(env, revision, prioritizedReview('P1'));
    assert.equal(state.requests.filter((request) => request.method === 'POST').length, 0);
  });
});

test('only P0 and P1 publish native COMMENT and model results never request changes', async () => {
  for (const [index, priority] of ['P0', 'P1', 'P2', 'P3'].entries()) {
    await withGitHub(async ({ state, env }) => {
      const reviewEnv = index % 2 ? await commentEvent(env, '/review') : env;
      const revision = await capture(reviewEnv);
      const output = JSON.parse(prioritizedReview(priority));
      Object.assign(output, { priority: 'P0', matches_claim: true, event: 'REQUEST_CHANGES' });
      await submit(reviewEnv, revision, JSON.stringify(output));
      const [write, ...other] = reviewWrites(state);
      assert.deepEqual(other, []);
      if (priority === 'P2' || priority === 'P3') {
        assert.equal(write, undefined);
        return;
      }
      assert.equal(write?.body.event, 'COMMENT');
      assert.equal(write.body.commit_id, revision.head);
      assert.equal(write.body.comments[0].side, 'RIGHT');
      assert.match(write.body.comments[0].body, /Count regression/u);
    });
  }
});
