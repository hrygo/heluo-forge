import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  INCOMPLETE_RELEASE_STEP,
  MAX_RETRIABLE_ATTEMPT,
  RETRY_DELAYS_MS,
  RUNNER_NOT_ACQUIRED_MESSAGE,
  decideRecovery,
  githubApi,
  isEligibleWorkflowRun,
  isUnacquiredCancellation,
  recoverReleaseRunner,
  recoverySummary,
} from '../scripts/release-runner-recovery.mjs';
import { checkReleaseRunnerRecoveryWorkflow } from '../scripts/lib/repo-rules.mjs';

const unacquiredJob = () => ({
  id: 157608013018,
  name: 'build and upload macOS arm64 desktop installer to draft Release (macos-15)',
  status: 'completed',
  conclusion: 'cancelled',
  runner_id: 0,
  runner_name: '',
  steps: [],
  labels: ['macos-15'],
});
const gateJob = () => ({
  id: 157617735301,
  name: 'verify assets on the bound draft Release (ubuntu-x64)',
  status: 'completed',
  conclusion: 'failure',
  steps: [
    { name: 'Set up job', conclusion: 'success' },
    { name: INCOMPLETE_RELEASE_STEP, conclusion: 'failure' },
  ],
});
const successJob = () => ({ id: 1, name: 'stage the employee bundle', status: 'completed', conclusion: 'success', steps: [{ name: 'upload', conclusion: 'success' }] });
const incidentRun = () => ({ id: 51043865943, status: 'completed', conclusion: 'failure', run_attempt: 2 });
const annotationsFor = (job = unacquiredJob()) => new Map([[job.id, [{ message: RUNNER_NOT_ACQUIRED_MESSAGE }]]]);
const incidentJobs = () => [unacquiredJob(), gateJob(), successJob()];
const incidentEvent = () => ({
  repository: { full_name: 'hrygo/heluo-forge', default_branch: 'main' },
  workflow_run: {
    id: 51043865943,
    run_attempt: 2,
    head_branch: 'v0.3.1-test.4',
    path: '.github/workflows/release-bundle.yml',
    event: 'push',
    head_repository: { full_name: 'hrygo/heluo-forge' },
  },
});

test('retries the incident only after checking that the cancelled job never received a runner', () => {
  const decision = decideRecovery({ run: incidentRun(), jobs: incidentJobs(), annotationsByJob: annotationsFor() });
  assert.equal(decision.action, 'retry');
  assert.equal(decision.jobId, 157608013018);
  assert.equal(decision.delayMs, RETRY_DELAYS_MS[1]);
  assert.equal(decision.nextAttempt, 3);
  assert.equal(isUnacquiredCancellation(unacquiredJob(), annotationsFor().get(157608013018)), true);
});

test('never retries a real failure, a manual cancellation, or an exhausted run', () => {
  const wrongAnnotation = annotationsFor();
  wrongAnnotation.set(157608013018, [{ message: 'Cancelled by a maintainer' }]);
  assert.equal(decideRecovery({ run: incidentRun(), jobs: incidentJobs(), annotationsByJob: wrongAnnotation }).reason, 'cancelled-job-not-unacquired');

  const assigned = unacquiredJob();
  assigned.runner_id = 123;
  assert.equal(decideRecovery({ run: incidentRun(), jobs: [assigned, gateJob()], annotationsByJob: annotationsFor() }).reason, 'cancelled-job-not-unacquired');

  const started = unacquiredJob();
  started.steps = [{ name: 'Checkout the tagged commit', conclusion: 'cancelled' }];
  assert.equal(decideRecovery({ run: incidentRun(), jobs: [started, gateJob()], annotationsByJob: annotationsFor() }).reason, 'cancelled-job-not-unacquired');

  const realFailure = { id: 2, name: 'build the employee bundle', status: 'completed', conclusion: 'failure', steps: [{ name: 'Build the employee package', conclusion: 'failure' }] };
  assert.equal(decideRecovery({ run: incidentRun(), jobs: [...incidentJobs(), realFailure], annotationsByJob: annotationsFor() }).reason, 'unrelated-failure');

  const wrongGate = gateJob();
  wrongGate.steps[1].name = 'Verify the assets of the bound draft Release';
  assert.equal(decideRecovery({ run: incidentRun(), jobs: [unacquiredJob(), wrongGate], annotationsByJob: annotationsFor() }).reason, 'unrelated-failure');

  const atLimit = incidentRun();
  atLimit.run_attempt = MAX_RETRIABLE_ATTEMPT + 1;
  assert.equal(decideRecovery({ run: atLimit, jobs: incidentJobs(), annotationsByJob: annotationsFor() }).reason, 'attempt-limit');

  assert.equal(decideRecovery({ run: { ...incidentRun(), conclusion: 'cancelled' }, jobs: incidentJobs(), annotationsByJob: annotationsFor() }).reason, 'run-not-failed');
  assert.equal(decideRecovery({ run: incidentRun(), jobs: [unacquiredJob(), successJob()], annotationsByJob: annotationsFor() }).reason, 'unrelated-failure');
  assert.equal(decideRecovery({ run: incidentRun(), jobs: [successJob()], annotationsByJob: annotationsFor() }).reason, 'no-cancelled-job');
  assert.equal(decideRecovery({ run: incidentRun(), jobs: [...incidentJobs(), { ...unacquiredJob(), id: 2 }], annotationsByJob: new Map([[157608013018, annotationsFor().get(157608013018)], [2, annotationsFor().get(157608013018)]]) }).reason, 'multiple-cancelled-jobs');
});

test('accepts only the default-branch, v-tag release-bundle workflow_run from this repository', () => {
  const accepted = { eventName: 'workflow_run', event: incidentEvent(), repository: 'hrygo/heluo-forge', ref: 'refs/heads/main' };
  assert.equal(isEligibleWorkflowRun(accepted), true);
  for (const change of [
    { eventName: 'push' },
    { ref: 'refs/heads/other' },
    { repository: 'example/heluo-forge' },
    { event: { ...incidentEvent(), workflow_run: { ...incidentEvent().workflow_run, head_repository: { full_name: 'fork/heluo-forge' } } } },
    { event: { ...incidentEvent(), workflow_run: { ...incidentEvent().workflow_run, path: '.github/workflows/check.yml' } } },
    { event: { ...incidentEvent(), workflow_run: { ...incidentEvent().workflow_run, head_branch: 'feature/test' } } },
    { event: { ...incidentEvent(), workflow_run: { ...incidentEvent().workflow_run, event: 'pull_request' } } },
    { event: { ...incidentEvent(), workflow_run: { ...incidentEvent().workflow_run, run_attempt: 0 } } },
  ]) assert.equal(isEligibleWorkflowRun({ ...accepted, ...change }), false, JSON.stringify(change));
});

test('the recovery runner waits, rechecks the same completed attempt, then re-runs the job', async () => {
  const calls = [];
  const api = {
    async getRun() { calls.push('getRun'); return incidentRun(); },
    async listAttemptJobs(runId, attempt) { calls.push(`jobs:${runId}:${attempt}`); return incidentJobs(); },
    async listJobAnnotations(jobId) { calls.push(`annotations:${jobId}`); return annotationsFor().get(jobId); },
    async rerunJob(jobId) { calls.push(`rerun:${jobId}`); },
  };
  const slept = [];
  const result = await recoverReleaseRunner({
    eventName: 'workflow_run', event: incidentEvent(), repository: 'hrygo/heluo-forge', ref: 'refs/heads/main', api,
    sleep: async (ms) => { slept.push(ms); },
  });
  assert.equal(result.action, 'retried');
  assert.equal(result.fromAttempt, 2);
  assert.equal(result.toAttempt, 3);
  assert.deepEqual(slept, [RETRY_DELAYS_MS[1]]);
  assert.deepEqual(calls, ['getRun', 'jobs:51043865943:2', 'annotations:157608013018', 'getRun', 'rerun:157608013018']);
  assert.match(recoverySummary(result), /157608013018/);
  assert.match(recoverySummary({ action: 'skip', reason: 'unrelated-failure' }), /unrelated-failure/);
});

test('a new attempt during the wait, or an ineligible event, never issues a rerun', async () => {
  let getCount = 0;
  const api = {
    async getRun() { getCount += 1; return getCount === 1 ? incidentRun() : { ...incidentRun(), run_attempt: 3 }; },
    async listAttemptJobs() { return incidentJobs(); },
    async listJobAnnotations() { return annotationsFor().get(157608013018); },
    async rerunJob() { throw new Error('must not rerun'); },
  };
  const result = await recoverReleaseRunner({
    eventName: 'workflow_run', event: incidentEvent(), repository: 'hrygo/heluo-forge', ref: 'refs/heads/main', api,
    sleep: async () => {},
  });
  assert.equal(result.reason, 'attempt-changed-during-delay');

  const unused = { getRun() { throw new Error('must not call the API'); } };
  const skipped = await recoverReleaseRunner({
    eventName: 'workflow_run', event: { ...incidentEvent(), repository: { ...incidentEvent().repository, default_branch: 'trunk' } },
    repository: 'hrygo/heluo-forge', ref: 'refs/heads/main', api: unused,
  });
  assert.equal(skipped.reason, 'ineligible-event');
});

test('GitHub client reads the attempt jobs and annotations and posts the single-job rerun', async () => {
  const calls = [];
  const replies = [
    { status: 200, body: { id: 7, run_attempt: 2 } },
    { status: 200, body: { total_count: 1, jobs: [{ id: 8 }] } },
    { status: 200, body: [{ message: RUNNER_NOT_ACQUIRED_MESSAGE }] },
    { status: 201, body: null },
  ];
  const api = githubApi({
    token: 'test-token', repository: 'example/repo', apiUrl: 'https://api.example.test',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      const reply = replies.shift();
      return { ok: reply.status < 400, status: reply.status, json: async () => reply.body };
    },
  });
  assert.equal((await api.getRun(7)).id, 7);
  assert.deepEqual(await api.listAttemptJobs(7, 2), [{ id: 8 }]);
  assert.deepEqual(await api.listJobAnnotations(8), [{ message: RUNNER_NOT_ACQUIRED_MESSAGE }]);
  await api.rerunJob(8);
  assert.match(calls[0].url, /\/repos\/example\/repo\/actions\/runs\/7$/u);
  assert.match(calls[1].url, /\/actions\/runs\/7\/attempts\/2\/jobs\?per_page=100&page=1$/u);
  assert.match(calls[2].url, /\/check-runs\/8\/annotations\?per_page=100&page=1$/u);
  assert.match(calls[3].url, /\/actions\/jobs\/8\/rerun$/u);
  assert.equal(calls[3].options.method, 'POST');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-token');
  const failing = githubApi({ token: 'test-token', repository: 'example/repo', fetchImpl: async () => ({ ok: false, status: 403 }) });
  await assert.rejects(failing.rerunJob(8), /HTTP 403/u);
});

test('the recovery workflow has one additive permission grant and the expected narrow trigger', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release-runner-recovery.yml', import.meta.url), 'utf8');
  assert.deepEqual(checkReleaseRunnerRecoveryWorkflow(workflow.split('\n')), []);
  assert.match(workflow, /^on:\n  workflow_run:\n    workflows: \[release-bundle\]\n    types: \[completed\]\n/mu);
  assert.match(workflow, /^permissions:\n  actions: write\n  checks: read\n  contents: read\n/mu);
  assert.match(workflow, /persist-credentials: false/u);
  assert.match(workflow, /head_repository\.full_name == github\.repository/u);
  assert.match(workflow, /startsWith\(github\.event\.workflow_run\.head_branch, 'v'\)/u);
  assert.match(workflow, /workflow_run\.path == '\.github\/workflows\/release-bundle\.yml'/u);
  assert.doesNotMatch(workflow, /\$\{\{\s*secrets\./u);
  assert.doesNotMatch(workflow, /pull_request_target/u);
  assert.ok(checkReleaseRunnerRecoveryWorkflow(workflow.replace('  actions: write\n', '  actions: write\n  packages: write\n').split('\n')).some((problem) => /exactly/u.test(problem)));
  assert.ok(checkReleaseRunnerRecoveryWorkflow(workflow.replace('    types: [completed]\n', '    types: [completed]\n  push:\n').split('\n')).some((problem) => /workflow_run/u.test(problem)));
});
