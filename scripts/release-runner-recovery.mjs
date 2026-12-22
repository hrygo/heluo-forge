import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const RELEASE_WORKFLOW_PATH = '.github/workflows/release-bundle.yml';
export const RUNNER_NOT_ACQUIRED_MESSAGE = 'The job was not acquired by Runner of type hosted even after multiple attempts';
export const INCOMPLETE_RELEASE_STEP = 'Refuse an incomplete release workflow';
export const MAX_RETRIABLE_ATTEMPT = 2;
export const RETRY_DELAYS_MS = Object.freeze([5 * 60_000, 15 * 60_000]);

const skip = (reason) => ({ action: 'skip', reason });

export function isEligibleWorkflowRun({ eventName, event, repository, ref }) {
  const run = event?.workflow_run;
  const defaultBranch = event?.repository?.default_branch;
  return eventName === 'workflow_run' &&
    typeof defaultBranch === 'string' && defaultBranch.length > 0 &&
    ref === `refs/heads/${defaultBranch}` &&
    event?.repository?.full_name === repository &&
    run?.path === RELEASE_WORKFLOW_PATH &&
    run?.head_repository?.full_name === repository &&
    typeof run?.head_branch === 'string' && run.head_branch.startsWith('v') &&
    (run?.event === 'push' || run?.event === 'workflow_dispatch') &&
    Number.isSafeInteger(run?.id) && run.id > 0 &&
    Number.isSafeInteger(run?.run_attempt) && run.run_attempt > 0;
}

export function isUnacquiredCancellation(job, annotations) {
  return job?.status === 'completed' &&
    job?.conclusion === 'cancelled' &&
    job?.runner_id === 0 &&
    job?.runner_name === '' &&
    Array.isArray(job?.steps) && job.steps.length === 0 &&
    Array.isArray(annotations) &&
    annotations.some((annotation) => annotation?.message === RUNNER_NOT_ACQUIRED_MESSAGE);
}

export function isIncompleteReleaseGateFailure(job) {
  return job?.conclusion === 'failure' &&
    Array.isArray(job?.steps) &&
    job.steps.some((step) => step?.name === INCOMPLETE_RELEASE_STEP && step?.conclusion === 'failure');
}

export function decideRecovery({ run, jobs, annotationsByJob }) {
  if (run?.status !== 'completed' || run?.conclusion !== 'failure') return skip('run-not-failed');
  if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) return skip('invalid-attempt');
  if (run.run_attempt > MAX_RETRIABLE_ATTEMPT) return skip('attempt-limit');
  if (!Array.isArray(jobs)) throw new Error('jobs must be an array');
  const cancelled = jobs.filter((job) => job?.conclusion === 'cancelled');
  if (cancelled.length !== 1) return skip(cancelled.length === 0 ? 'no-cancelled-job' : 'multiple-cancelled-jobs');
  const cancelledJob = cancelled[0];
  if (!isUnacquiredCancellation(cancelledJob, annotationsByJob?.get(cancelledJob.id) ?? [])) {
    return skip('cancelled-job-not-unacquired');
  }
  const failed = jobs.filter((job) => job?.conclusion === 'failure');
  if (failed.length === 0 || failed.some((job) => !isIncompleteReleaseGateFailure(job))) {
    return skip('unrelated-failure');
  }
  const unexpected = jobs.filter((job) => ['timed_out', 'startup_failure', 'action_required', 'stale'].includes(job?.conclusion));
  if (unexpected.length > 0) return skip('unrelated-conclusion');
  if (!Number.isSafeInteger(cancelledJob.id) || cancelledJob.id < 1) throw new Error('job id must be a positive integer');
  return {
    action: 'retry',
    jobId: cancelledJob.id,
    jobName: cancelledJob.name,
    delayMs: RETRY_DELAYS_MS[run.run_attempt - 1],
    nextAttempt: run.run_attempt + 1,
  };
}

export function githubApi({ token, repository, apiUrl = 'https://api.github.com', fetchImpl = fetch }) {
  if (!token || !/^[^/\s]+\/[^/\s]+$/u.test(repository ?? '')) throw new Error('Missing GitHub configuration');
  const base = `${apiUrl.replace(/\/+$/u, '')}/repos/${repository}`;
  async function request(path, { method = 'GET', body } = {}) {
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`GitHub API ${method} ${path} failed with HTTP ${response.status}`);
    if (response.status === 204) return null;
    return response.json();
  }
  return {
    getRun(runId) { return request(`/actions/runs/${runId}`); },
    async listAttemptJobs(runId, attempt) {
      const jobs = [];
      for (let page = 1; page <= 10; page += 1) {
        const data = await request(`/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`);
        if (!Array.isArray(data?.jobs)) throw new Error('GitHub API returned an invalid jobs list');
        jobs.push(...data.jobs);
        if (jobs.length >= (data.total_count ?? 0) || data.jobs.length < 100) return jobs;
      }
      throw new Error('GitHub API returned too many job pages');
    },
    async listJobAnnotations(jobId) {
      const annotations = [];
      for (let page = 1; page <= 10; page += 1) {
        const rows = await request(`/check-runs/${jobId}/annotations?per_page=100&page=${page}`);
        if (!Array.isArray(rows)) throw new Error('GitHub API returned an invalid annotation list');
        annotations.push(...rows);
        if (rows.length < 100) return annotations;
      }
      throw new Error('GitHub API returned too many annotation pages');
    },
    async rerunJob(jobId) {
      await request(`/actions/jobs/${jobId}/rerun`, { method: 'POST' });
    },
  };
}

export async function recoverReleaseRunner({ eventName, event, repository, ref, api, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  if (!isEligibleWorkflowRun({ eventName, event, repository, ref })) return skip('ineligible-event');
  const source = event.workflow_run;
  const initial = await api.getRun(source.id);
  if (initial?.id !== source.id || initial?.run_attempt !== source.run_attempt) return skip('stale-event');
  const jobs = await api.listAttemptJobs(source.id, source.run_attempt);
  const annotationsByJob = new Map();
  for (const job of jobs) {
    if (job?.conclusion === 'cancelled') annotationsByJob.set(job.id, await api.listJobAnnotations(job.id));
  }
  const decision = decideRecovery({ run: initial, jobs, annotationsByJob });
  if (decision.action !== 'retry') return decision;
  await sleep(decision.delayMs);
  const current = await api.getRun(source.id);
  if (current?.id !== source.id || current?.run_attempt !== source.run_attempt || current?.status !== 'completed' || current?.conclusion !== 'failure') {
    return skip('attempt-changed-during-delay');
  }
  await api.rerunJob(decision.jobId);
  return {
    action: 'retried',
    jobId: decision.jobId,
    jobName: decision.jobName,
    runId: source.id,
    fromAttempt: source.run_attempt,
    toAttempt: decision.nextAttempt,
    delayMs: decision.delayMs,
  };
}

export function recoverySummary(result) {
  if (result.action === 'retried') {
    return `已重跑未获得 runner 的作业 #${result.jobId}「${result.jobName}」；运行 ${result.runId} 的尝试 ${result.fromAttempt} → ${result.toAttempt}。`;
  }
  return `未自动重跑（${result.reason}）。`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const eventPath = process.env.GITHUB_EVENT_PATH;
    if (!eventPath) throw new Error('GITHUB_EVENT_PATH is not set');
    const event = JSON.parse(readFileSync(eventPath, 'utf8'));
    const repository = process.env.GITHUB_REPOSITORY;
    const api = githubApi({
      token: process.env.GITHUB_TOKEN,
      repository,
      apiUrl: process.env.GITHUB_API_URL || 'https://api.github.com',
    });
    const result = await recoverReleaseRunner({
      eventName: process.env.GITHUB_EVENT_NAME,
      event,
      repository,
      ref: process.env.GITHUB_REF,
      api,
    });
    const summary = recoverySummary(result);
    console.log(`Release runner recovery: ${summary}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Release runner recovery\n\n${summary}\n`);
    }
  } catch (error) {
    console.error(`Release runner recovery failed: ${error.message}`);
    process.exitCode = 1;
  }
}
