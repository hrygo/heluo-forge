/**
 * Shared fixtures for the split PR-Agent review suites.
 *
 * Test registration lives in the pr-agent-review-*.test.mjs files so Node
 * native file sharding can distribute the independent review topics.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { approvalReasonLabel } from '../../scripts/pr-agent-approval-labels.mjs';
import { approvalJobName } from '../../scripts/pr-agent-approval.mjs';
import { reviewFindingLimit, reviewJobName } from '../../scripts/pr-agent-review-context.mjs';

export const runFile = promisify(execFile);
export const workflow = await readFile(new URL('../../.github/workflows/pr-agent.yml', import.meta.url), 'utf8');
export const signalWorkflow = await readFile(new URL('../../.github/workflows/pr-agent-signal.yml', import.meta.url), 'utf8');
export const signalJobName = 'signal that a pull request is ready for review processing (ubuntu-x64)';
export const head = 'a'.repeat(40);
export const base = 'b'.repeat(40);
export const longCommentText = '中'.repeat(44_000);
export const examplePatch = '@@ -1,2 +1,2 @@\n function count() {\n-  return 1;\n+  return 0;';
export const exampleDiff = 'diff --git a/src/example.js b/src/example.js\nindex e652251..1843a8d 100644\n' +
  '--- a/src/example.js\n+++ b/src/example.js\n' + examplePatch + '\n';

export function stepDefinition(name) {
  return workflow.split(`      - name: ${name}\n`)[1]?.split('\n      - name: ')[0] ?? '';
}

export const script = fileURLToPath(new URL('../../scripts/pr-agent-workflow.mjs', import.meta.url));
export const repository = 'corp/example';
export const maintainer = { id: 774, login: 'maintainer', type: 'User' };
export const approver = { id: 789, login: 'luoshen[bot]', type: 'Bot' };
export const actionsBot = { id: 41898282, login: 'github-actions[bot]', type: 'Bot' };
export const usersPath = '/users';
export const ownerFile = '.github/CODEOWNERS';
export const ownerBlob = 'd'.repeat(40);
export const owners = Buffer.from('* @maintainer\n');
export const reviewStates = new Map();
export const digest = (value) => createHash('sha256').update(value).digest('hex');
export const approvalEnv = {
  PR_AGENT_AUTO_APPROVE: 'true',
  PR_AGENT_EXPANDED_APPROVAL: 'true',
  PR_AGENT_APPROVAL_CONFIGURED: 'true',
  PR_AGENT_APPROVAL_APP_SLUG: 'luoshen',
  PR_AGENT_APPROVAL_EXPECTED_APP_SLUG: 'luoshen',
  PR_AGENT_HUMAN_CODEOWNERS: 'maintainer',
};

// Simulated publications are fresh relative to each command, not to the moment
// the fixture was created. Refresh them only while the child process is running.
const freshComments = new WeakSet();

const freshUpdatedAt = () => new Date(Date.now() + 1000).toISOString();

export function freshComment(marker) {
  const comment = { user: { login: 'github-actions[bot]' }, updated_at: freshUpdatedAt(), body: '<!-- ' + marker + ' -->' };
  freshComments.add(comment);
  return comment;
}

export async function withGitHub(run) {
  const directory = await mkdtemp(join(tmpdir(), 'pr-agent-review-'));
  const eventPath = join(directory, 'event.json');
  const state = {
    pr: { number: 42, state: 'open', draft: false, labels: [], title: 'Example pull request', changed_files: 1,
      user: { id: 775, login: 'contributor', type: 'User' },
      head: { sha: head, repo: { full_name: repository } }, base: { sha: base, ref: 'main', repo: { full_name: repository } } },
    refs: { main: base },
    refStatus: 200,
    filesStatus: 200,
    diffStatus: 200,
    diffType: 'application/vnd.github.diff; charset=utf-8',
    diff: exampleDiff,
    diffReads: 0,
    codeOwners: owners,
    reviewHistoryStatus: 200,
    approvalIdentityStatus: 200,
    installationStatus: 200,
    transientReviewHistoryFailures: 0,
    disconnectReviewHistory: false,
    inlineCommentsStatus: 200,
    persistentCommentsStatus: 200,
    approvalProtection: { enforce_admins: { enabled: true }, required_pull_request_reviews: {
      require_code_owner_reviews: true, dismiss_stale_reviews: true, required_approving_review_count: 1,
      require_last_push_approval: false,
    } },
    approvalRules: [],
    compareStatus: 200,
    threads: [],
    threadStatus: 200,
    checkRuns: [],
    requests: [],
    approvalBot: approver,
    postStatus: 200,
    permission: 'write',
    files: [{ filename: 'src/example.js', status: 'modified', additions: 1, deletions: 1, patch: examplePatch }],
    reviews: [],
    inlineComments: [],
    replyWrites: 0,
    comments: [freshComment('pr-agent:describe:persistent'), freshComment('pr-agent:review:full')],
    runs: {},
    runListStatus: 200,
    jobs: { 9001: [{ name: signalJobName, conclusion: 'success' }] },
  };
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString();
    const body = rawBody ? JSON.parse(rawBody) : undefined;
    state.requests.push({ method: request.method, url: request.url, body });
    if (request.headers.authorization === 'Bearer approval-test-token') {
      (state.approverRequests ??= []).push({ method: request.method, url: request.url });
    }
    response.setHeader('content-type', 'application/json');
    const url = new URL(request.url, 'http://localhost');
    const path = url.pathname.replace(/^\/repos\/corp\/example/u, '');
    const page = Number(url.searchParams.get('page') ?? '1');
    const pageOf = (items) => items.slice((page - 1) * 100, page * 100);
    if (request.method === 'POST' && path === '/graphql') {
      response.statusCode = state.threadStatus;
      const threads = state.threadPages?.[body.variables.after ?? 'first'] ??
        { totalCount: state.threads.length, nodes: state.threads, pageInfo: { hasNextPage: false, endCursor: null } };
      response.end(JSON.stringify({ data: { repository: { pullRequest: {
        number: 42, headRefOid: state.pr.head.sha, author: { login: state.pr.user.login },
        reviewThreads: threads,
      } } }, errors: state.threadErrors }));
    } else if (request.method === 'GET' && path === `${usersPath}/${encodeURIComponent(state.approvalBot.login)}`) {
      response.statusCode = state.approvalIdentityStatus;
      response.end(JSON.stringify(state.approvalBot));
    } else if (request.method === 'GET' && path === '/installation/repositories') {
      response.statusCode = state.installationStatus;
      response.end(JSON.stringify({ total_count: 1, repositories: [{ full_name: repository }] }));
    } else if (request.method === 'GET' && path === '/branches/main/protection') {
      response.end(JSON.stringify(state.approvalProtection));
    } else if (request.method === 'GET' && path === '/rules/branches/main') {
      response.end(JSON.stringify(pageOf(state.approvalRules)));
    } else if (request.method === 'GET' && path === '/contents/.github') {
      response.end(JSON.stringify([{ path: ownerFile, type: 'file', sha: ownerBlob }]));
    } else if (request.method === 'GET' && path === '/contents/.github/CODEOWNERS') {
      response.end(JSON.stringify({ path: ownerFile, type: 'file', sha: ownerBlob, encoding: 'base64',
        size: state.codeOwners.length, content: state.codeOwners.toString('base64') }));
    } else if (request.method === 'GET' && path === '/codeowners/errors') {
      response.end(JSON.stringify({ errors: [] }));
    } else if (request.method === 'GET' && path === '/pulls' && url.searchParams.get('state') === 'open') {
      const target = url.searchParams.get('base');
      response.end(JSON.stringify(pageOf(!target || state.pr.base.ref === target ? [state.pr] : [])));
    } else if (request.method === 'GET' && path === '/pulls/42') {
      if (request.headers.accept === 'application/vnd.github.diff') {
        state.diffReads++;
        response.statusCode = state.diffStatus;
        response.setHeader('content-type', state.diffType);
        response.end(state.diff);
        if (state.baseAfterDiff) state.refs.main = state.baseAfterDiff;
      } else {
        const failure = state.prReadFailures?.shift();
        if (failure) {
          response.statusCode = failure.status;
          if (failure.retryAfter) response.setHeader('Retry-After', failure.retryAfter);
          response.end('{}');
          return;
        }
        response.end(JSON.stringify(state.pr));
      }
    } else if (request.method === 'GET' && path.startsWith('/git/ref/heads/')) {
      const ref = decodeURIComponent(path.slice('/git/ref/heads/'.length));
      response.statusCode = state.refStatus === 200 && !(ref in state.refs) ? 404 : state.refStatus;
      response.end(JSON.stringify(state.refResponse ?? { ref: 'refs/heads/' + ref, object: { type: 'commit', sha: state.refs[ref] } }));
    } else if (request.method === 'GET' && /^\/compare\/[a-f0-9]{40}\.\.\.[a-f0-9]{40}$/u.test(path)) {
      response.statusCode = state.compareStatus;
      if (request.headers.accept === 'application/vnd.github.diff' && state.compareDiff) {
        response.setHeader('content-type', state.diffType);
        response.end(state.compareDiff);
      } else {
        response.end(JSON.stringify(state.compareResponse ?? { status: 'ahead', base_commit: { sha: path.split('/').at(-1).split('...')[0] }, files: [] }));
      }
    } else if (request.method === 'GET' && /^\/git\/(commits|trees)\/[a-f0-9]{40}$/u.test(path)) {
      const [, , kind, sha] = path.split('/');
      const record = (kind === 'trees' ? state.gitTrees : state.gitCommits)?.[sha];
      response.statusCode = record ? 200 : 404;
      response.end(JSON.stringify(record ?? {}));
    } else if (request.method === 'GET' && /^\/commits\/[a-f0-9]{40}\/check-runs$/u.test(path)) {
      response.end(JSON.stringify(state.checkRunPages?.[page] ??
        { total_count: state.checkRuns.length, check_runs: pageOf(state.checkRuns) }));
    } else if (request.method === 'GET' && path === '/pulls/42/files') {
      response.statusCode = state.filesStatus;
      response.end(JSON.stringify(pageOf(state.files)));
    } else if (request.method === 'GET' && path === '/pulls/42/comments') {
      response.statusCode = state.inlineCommentsStatus;
      response.end(JSON.stringify(pageOf(state.inlineComments)));
      if (state.headAfterInlineList) state.pr.head.sha = state.headAfterInlineList;
    } else if (request.method === 'GET' && path === '/pulls/42/reviews') {
      if (state.disconnectReviewHistory) {
        state.disconnectReviewHistory = false;
        request.socket.destroy();
        return;
      }
      response.statusCode = state.transientReviewHistoryFailures > 0 ? 503 : state.reviewHistoryStatus;
      if (state.transientReviewHistoryFailures > 0) state.transientReviewHistoryFailures--;
      response.end(JSON.stringify(pageOf(state.reviews)));
    } else if (request.method === 'GET' && /^\/pulls\/42\/reviews\/\d+$/u.test(path)) {
      const review = state.reviews.find(({ id }) => id === Number(path.split('/').at(-1)));
      if (review) state.beforeReadReview?.(review);
      response.end(JSON.stringify(review ?? {}));
    } else if (request.method === 'GET' && path === '/issues/42/comments') {
      response.statusCode = state.persistentCommentsStatus;
      response.end(JSON.stringify(pageOf(state.comments)));
      if (state.headAfterCommentList) state.pr.head.sha = state.headAfterCommentList;
      if (state.baseAfterCommentList) state.refs.main = state.baseAfterCommentList;
    } else if (request.method === 'GET' && path === '/issues/comments/340') {
      const event = JSON.parse(await readFile(eventPath, 'utf8'));
      response.end(JSON.stringify({ ...event.comment, issue_url: 'https://api.github.com/repos/corp/example/issues/42', ...state.currentComment }));
    } else if ((request.method === 'POST' && path === '/issues/42/labels') ||
        (request.method === 'DELETE' && path === '/issues/42/labels/luoshen%3Apause')) {
      if (state.labelStatus) {
        response.statusCode = state.labelStatus;
        response.end('{}');
        return;
      }
      if (request.method === 'POST') {
        if (JSON.stringify(body) !== '{"labels":["luoshen:pause"]}') {
          response.statusCode = 400;
          response.end('{}');
          return;
        }
        state.pr.labels.push({ name: 'luoshen:pause' });
      } else {
        state.pr.labels = state.pr.labels.filter(({ name }) => name !== 'luoshen:pause');
      }
      if (state.disconnectLabel) {
        state.disconnectLabel = false;
        request.socket.destroy();
        return;
      }
      response.end(JSON.stringify(state.pr.labels));
    } else if (request.method === 'GET' && path.startsWith('/collaborators/') && path.endsWith('/permission')) {
      const login = decodeURIComponent(path.split('/')[2]);
      const access = state.collaboratorResponses?.get(login) ?? (login === maintainer.login
        ? { body: { user: maintainer, permission: state.permission } } : { status: 404 });
      if (access.stall) return;
      response.statusCode = access.status ?? 200;
      response.end(JSON.stringify(access.body ?? {}));
    } else if (request.method === 'GET' && path === '/actions/workflows/pr-agent.yml/runs') {
      const event = url.searchParams.get('event');
      const status = url.searchParams.get('status');
      const history = !event && !status ? state.runHistoryPages?.[page] : undefined;
      response.statusCode = history?.status ?? state.runListStatus;
      const runs = Object.values(state.runs).filter((run) => (!event || run.event === event) && (!status || run.conclusion === status));
      response.end(JSON.stringify(history?.data ?? { workflow_runs: pageOf(runs), total_count: runs.length }));
    } else if (request.method === 'GET' && /^\/actions\/runs\/\d+$/u.test(path)) {
      const run = state.baselineRuns?.[path.split('/').at(-1)];
      response.statusCode = run ? 200 : 404;
      response.end(JSON.stringify(run ?? {}));
    } else if (request.method === 'GET' && /^\/actions\/runs\/\d+\/jobs$/u.test(path)) {
      const jobs = state.jobs[path.split('/').at(-2)] ?? [];
      response.end(JSON.stringify({ total_count: jobs.length, jobs: pageOf(jobs) }));
    } else if (request.method === 'GET' && /^\/actions\/runs\/\d+\/attempts\/\d+\/jobs$/u.test(path)) {
      const [, , , runId, , runAttempt] = path.split('/');
      const jobs = [...(state.attemptJobs?.[`${runId}/${runAttempt}`] ?? []), { name: approvalJobName, run_id: Number(runId), run_attempt: Number(runAttempt),
        status: 'completed', steps: [{ name: 'Reconcile or approve the reviewed PR revision',
          status: 'completed', conclusion: 'success' }] }];
      response.end(JSON.stringify({ total_count: jobs.length, jobs: pageOf(jobs) }));
    } else if (request.method === 'POST' && /^\/pulls\/42\/comments\/\d+\/replies$/u.test(path)) {
      state.replyWrites++;
      const root = Number(path.split('/').at(-2));
      if (state.replyStatus) {
        response.statusCode = state.replyStatus;
        response.end('{}');
        return;
      }
      const reply = { id: 5000000000 + state.replyWrites, in_reply_to_id: root, user: actionsBot, body: body.body };
      state.inlineComments.push(reply);
      if (state.disconnectReply) {
        state.disconnectReply = false;
        request.socket.destroy();
        return;
      }
      response.statusCode = 201;
      response.end(JSON.stringify(reply));
    } else if (request.method === 'POST' && path === '/pulls/42/reviews') {
      response.statusCode = state.postStatus;
      const review = {
        id: 101 + state.reviews.length,
        state: { APPROVE: 'APPROVED', COMMENT: 'COMMENTED', REQUEST_CHANGES: 'CHANGES_REQUESTED' }[body.event],
        commit_id: body.commit_id,
        user: request.headers.authorization === 'Bearer approval-test-token' ? state.approvalBot : actionsBot,
        body: body.body,
      };
      if (state.postStatus < 300) {
        state.reviews.push(review);
        if (body.event === 'APPROVE') state.onReviewPosted?.();
        if (!state.dropInline) {
          state.inlineComments.push(...(body.comments ?? []).map((comment, index) =>
            ({ ...comment, id: 4000000000 + state.inlineComments.length + index, user: review.user, commit_id: body.commit_id })));
        }
        if (state.disconnectWithdrawalPost && body.body?.includes('approval-withdrawal:v2')) {
          state.disconnectWithdrawalPost = false;
          request.socket.destroy();
          return;
        }
      }
      response.end(JSON.stringify(review));
    } else if (request.method === 'PUT' && /^\/pulls\/42\/reviews\/\d+$/u.test(path)) {
      const id = Number(path.split('/').at(-1));
      const review = state.reviews.find((candidate) => candidate.id === id);
      if (review && state.dismissBeforePendingWrite) {
        review.state = 'DISMISSED';
        response.statusCode = 503;
        response.end('{}');
        return;
      }
      if (review) review.body = body.body;
      response.end(JSON.stringify(review ?? {}));
    } else if (request.method === 'PUT' && /^\/pulls\/42\/reviews\/\d+\/dismissals$/u.test(path)) {
      const id = Number(path.split('/').at(-2));
      const review = state.reviews.find((candidate) => candidate.id === id);
      if (review && body.event === 'DISMISS' && !state.ignoreDismissal) review.state = 'DISMISSED';
      response.end(JSON.stringify(review ?? {}));
    } else {
      response.statusCode = 404;
      response.end('{}');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const env = {
    ...process.env,
    GITHUB_API_URL: 'http://127.0.0.1:' + server.address().port,
    GITHUB_GRAPHQL_URL: 'http://127.0.0.1:' + server.address().port + '/graphql',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: repository,
    GITHUB_OUTPUT: join(directory, 'output'),
    GITHUB_STEP_SUMMARY: join(directory, 'step-summary.md'),
    GITHUB_EVENT_PATH: eventPath,
    PR_AGENT_COVERAGE_PATH: join(directory, 'review-coverage.json'),
    PR_AGENT_COVERAGE_INVOCATION: 'initial',
    GITHUB_EVENT_NAME: 'workflow_run',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_RUN_ATTEMPT: '1',
    GH_TOKEN: 'test-token',
    GITHUB_RUN_ID: '12345',
  };
  reviewStates.set(env.GITHUB_OUTPUT, state);
  try {
    await run({ state, env });
  } finally {
    reviewStates.delete(env.GITHUB_OUTPUT);
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}

export function signalEvent(env) {
  const repo = { full_name: repository };
  const pull = { number: 42, url: env.GITHUB_API_URL + '/repos/corp/example/pulls/42' };
  return {
    action: 'completed', repository: repo,
    workflow_run: {
      id: 9001, event: 'pull_request', conclusion: 'success', path: '.github/workflows/pr-agent-signal.yml',
      repository: repo, head_repository: repo, head_sha: env.EVENT_HEAD ?? head,
      pull_requests: [pull],
    },
  };
}

export async function execute(action, env) {
  const state = reviewStates.get(env.GITHUB_OUTPUT);
  const fresh = (state?.comments ?? []).filter((comment) => freshComments.has(comment));
  const previousUpdatedAt = fresh.map((comment) => comment.updated_at);
  const updatedAt = freshUpdatedAt();
  for (const comment of fresh) comment.updated_at = updatedAt;
  try {
    if (env.GITHUB_EVENT_NAME === 'workflow_run') {
      const event = signalEvent(env);
      Object.assign(event.workflow_run, env.SIGNAL_OVERRIDE ? JSON.parse(env.SIGNAL_OVERRIDE) : {});
      await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify(event));
    } else if (env.GITHUB_EVENT_NAME === 'push') {
      await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({
        ref: env.PUSH_EVENT_REF ?? 'refs/heads/main', deleted: false, repository: { full_name: repository },
      }));
    } else if (env.GITHUB_EVENT_NAME === 'branch_protection_rule') {
      await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({
        action: env.PROTECTION_EVENT_ACTION ?? 'edited',
        repository: { full_name: env.PROTECTION_EVENT_REPO ?? repository },
      }));
    } else if (env.GITHUB_EVENT_NAME === 'schedule') {
      await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({ schedule: '17 * * * *' }));
    }
    return await runFile(process.execPath, [script, action], { env });
  } finally {
    fresh.forEach((comment, index) => { comment.updated_at = previousUpdatedAt[index]; });
  }
}

export async function commentEvent(env, body, actor = maintainer, association = 'COLLABORATOR') {
  const { pr } = reviewStates.get(env.GITHUB_OUTPUT);
  await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({
    action: 'created', repository: { full_name: repository }, sender: actor,
    issue: { number: 42, pull_request: {}, user: pr.user },
    comment: { id: 340, user: actor, author_association: association, body },
  }));
  return { ...env, GITHUB_EVENT_NAME: 'issue_comment' };
}

export async function capture(env) {
  await writeFile(env.GITHUB_OUTPUT, '');
  await execute('capture', env);
  const output = await readFile(env.GITHUB_OUTPUT, 'utf8');
  if (!output) return {};
  return Object.fromEntries(output.trim().split('\n').map((line) => {
    const separator = line.indexOf('=');
    return [line.slice(0, separator), line.slice(separator + 1)];
  }));
}

export async function submit(env, revision, review) {
  return execute('validate', {
    ...env,
    REVIEW_RESULT: review,
    REVIEWED_HEAD: revision.head,
    REVIEWED_BASE: revision.base,
    REVIEWED_BASE_REF: revision.base_ref,
    REVIEW_STARTED_AT: revision.started,
  });
}

export function prioritizedReview(priority, issue = {}) {
  return JSON.stringify({
    merge_recommendation: 'changes_required',
    key_issues_to_review: [{
      relevant_file: 'src/example.js',
      issue_header: '[' + priority + '] [RIGHT] Count regression',
      issue_content: 'The default call now returns zero for a completed check.',
      start_line: 2,
      end_line: 2,
      ...issue,
    }],
  });
}

export function reviewWrites(state) {
  return state.requests.filter(({ method, url }) => method !== 'GET' && url.startsWith('/repos/corp/example/pulls/42/reviews'));
}

export function cleanReview(overrides = {}) {
  return JSON.stringify({
    merge_recommendation: 'no_concerns_found',
    security_concerns: 'No\n',
    key_issues_to_review: [],
    ...overrides,
  });
}

export async function approvalRevision(env, revision, review, evidence = {}, setContext = true) {
  await writeFile(env.GITHUB_OUTPUT, '');
  if (evidence === null) {
    await rm(env.PR_AGENT_COVERAGE_PATH, { force: true });
  } else {
    await writeFile(env.PR_AGENT_COVERAGE_PATH, JSON.stringify({
      version: 3, mode: 'full', excludedFiles: [], runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, invocation: env.PR_AGENT_COVERAGE_INVOCATION,
      pr: { provider: 'github', number: 42, repo: repository, head: revision.head, base: revision.base, baseRef: revision.base_ref },
      review: JSON.parse(review),
      files: [{ path: 'src/example.js', status: 'modified', left: digest('2\t  return 1;\n'), right: digest('2\t  return 0;\n') }],
      ...evidence,
    }) + '\n');
  }
  const state = reviewStates.get(env.GITHUB_OUTPUT);
  const originalComments = state.comments;
  let reviewEnv = env;
  if (setContext && !env.PR_AGENT_REVIEW_CONTEXT_PATH) {
    const contextPath = env.GITHUB_OUTPUT + '.approval-fixture';
    const run = { runId: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT, invocation: env.PR_AGENT_COVERAGE_INVOCATION };
    await writeFile(contextPath, JSON.stringify({
      version: 1, repository, prNumber: 42, head: revision.head, base: revision.base, baseRef: revision.base_ref,
      runId: run.runId, runAttempt: run.attempt, invocation: run.invocation, mode: 'full', threads: [],
      receipt: receipt(revision.head, revision.base, run),
    }));
    state.comments = originalComments.map((comment) => comment.body === '<!-- pr-agent:review:full -->'
      ? { ...persistentReview(revision.head, revision.base, run),
        updated_at: freshComments.has(comment) ? freshUpdatedAt() : comment.updated_at, user: comment.user } : comment);
    reviewEnv = { ...env, PR_AGENT_REVIEW_CONTEXT_PATH: contextPath };
  }
  try {
    await submit(reviewEnv, revision, review);
  } finally {
    state.comments = originalComments;
  }
  const output = await readFile(env.GITHUB_OUTPUT, 'utf8');
  if (output.includes('approval_baseline_key=')) {
    simulatedReviewJob(state, env.GITHUB_RUN_ID, output, env.GITHUB_RUN_ATTEMPT, env.GITHUB_EVENT_NAME);
  }
  const line = output.split('\n').find((item) => item.startsWith('approval_revision='));
  return line ? JSON.parse(line.slice('approval_revision='.length)) : undefined;
}

export function recordAutomaticRun(state, { number = 42, sha = head, runId = 12, ranReview = true, baseSha = base, ref = 'main',
  conclusion = 'success' } = {}) {
  state.runs[runId] = {
    id: runId, event: 'workflow_run', conclusion, head_sha: 'f'.repeat(40),
    display_title: '洛神 · PR #' + number + ' ' + sha, pull_requests: [],
  };
  state.jobs[runId] = [{
    name: reviewJobName, conclusion,
    steps: [{ name: 'Confirm completed automatic review ' + baseSha + ' ' + encodeURIComponent(ref),
      conclusion: ranReview ? 'success' : 'skipped' }],
  }];
}

export function receipt(sha, target, { runId = '12345', attempt = '1', invocation = 'initial' } = {}) {
  return `<!-- heluo-forge-pr-agent-review-run:v1 42 ${runId} ${attempt} ${sha} ${target} main ${invocation} -->`;
}

export function persistentReview(sha, target, run) {
  return { ...freshComment('pr-agent:review:full'),
    body: `## 洛神评审\n\n<!-- pr-agent:review:full -->\n\n${receipt(sha, target, run)}` };
}

export function historicalThread({ path = 'src/example.js', line = 2, sha = head, priority = 'P1', id = 4725035838,
  resolved = true, outdated = false, authorReplied = true, resolvedBy, evidence = 'Evidence' } = {}) {
  const heading = `[${priority}] Existing finding`;
  const marker = digest(JSON.stringify([sha, path, 'RIGHT', line, heading, evidence]));
  const root = { body: `**${heading}**\n\n${evidence}\n\n<!-- heluo-forge-pr-agent-comment:v1 ${marker} -->`,
    author: { __typename: 'Bot', login: 'github-actions', databaseId: 41898282 }, originalCommit: { oid: sha },
    databaseId: id };
  return { path, line, originalLine: line, startLine: line, diffSide: 'RIGHT', startDiffSide: null,
    isResolved: resolved, isOutdated: outdated, resolvedBy, root: { nodes: [root] },
    recent: { nodes: [root, ...(authorReplied ? [{ databaseId: id + 1, author: { login: 'contributor' },
      bodyText: 'The caller contract already covers this branch.' }] : [])], pageInfo: { hasPreviousPage: false } } };
}

export const replayBase = 'f1673d325e51ad4bb2645a25b8ecbfdc2e844974';
export const replayFirst = 'c2cffa560e5f8184b386117957253a10b2046061';
export const replayPrevious = 'f29abe97a0f24812c00b190fc74bf6fdb7b901a9';
export const replayHead = 'a71c3ab83cb23327d82d83b43b7b741eb8d5d9c8';
export const replayResolvedPath = 'tests/forge-experts-enterprise-e2e.test.mjs';
export const replayDeltaPaths = ['packages/forge-plugin-experts/client.js', 'packages/forge-plugin-experts/src/dispatch.mjs',
  'packages/forge-plugin-experts/test/client.test.mjs', 'packages/forge-plugin-experts/test/dispatch.test.mjs'];
export const replayFullPaths = [...replayDeltaPaths, replayResolvedPath, 'docs/design/verification/forge-experts.md',
  ...['delegra-client', 'index', 'prestep', 'routes', 'scope', 'selection', 'tool'].map((name) => `packages/forge-plugin-experts/src/${name}.mjs`),
  ...['prestep', 'structure', 'tool'].map((name) => `packages/forge-plugin-experts/test/${name}.test.mjs`)];

export function fixtureFile(filename, line) {
  return { filename, status: 'modified', additions: 1, deletions: 1, patch: `@@ -${line} +${line} @@\n-old row\n+new row` };
}

export function rawDiff(files) {
  return files.map(({ filename, patch }) => [
    `diff --git a/${filename} b/${filename}`, 'index e652251..1843a8d 100644',
    `--- a/${filename}`, `+++ b/${filename}`, patch, '',
  ].join('\n')).join('');
}

export function mockBaselineRun(state, runId, attempt, sha, event = 'workflow_run') {
  const number = state.pr.number;
  return (state.baselineRuns ??= {})[runId] ??= {
    id: Number(runId), run_attempt: Number(attempt), path: '.github/workflows/pr-agent.yml',
    head_branch: 'main', repository: { full_name: repository }, head_repository: { full_name: repository }, event,
    display_title: '洛神 · PR #' + number + (event === 'workflow_run' ? ' ' + sha : ''),
  };
}

export function configureIncrementalReplay(state, env) {
  const last = { runId: '12101', attempt: '2' };
  const mode = { ...env, EVENT_HEAD: replayHead, PR_AGENT_REVIEW_CONTEXT_PATH: env.GITHUB_OUTPUT + '.context' };
  state.pr.head.sha = replayHead;
  state.pr.base.sha = state.refs.main = replayBase;
  state.comments.push(persistentReview(replayPrevious, replayBase, last));
  mockBaselineRun(state, last.runId, last.attempt, replayPrevious);
  // Existing review receipts may still point at the pre-rename job name.
  state.attemptJobs = { '12101/2': [{ name: '洛神评审 (ubuntu-x64)', run_id: 12101, run_attempt: 2, conclusion: 'success',
    steps: [{ name: `Confirm incremental baseline ${replayPrevious} ${replayBase} main initial`, conclusion: 'success' }] }] };
  const files = replayDeltaPaths.map((filename, index) => fixtureFile(filename, index + 11));
  state.files = [...files, fixtureFile(replayResolvedPath, 519)];
  state.pr.changed_files = state.files.length;
  state.compareResponse = { status: 'ahead', base_commit: { sha: replayPrevious }, merge_base_commit: { sha: replayPrevious }, files };
  state.compareDiff = rawDiff(files);
  state.checkRuns = Array.from({ length: 20 }, (_, index) => ({ id: index + 1, head_sha: replayHead, status: 'completed',
    conclusion: index < 18 ? 'success' : 'skipped' }));
  state.threads = [historicalThread({ path: replayResolvedPath, line: 519, sha: replayPrevious, priority: 'P2' })];
  return { mode, files };
}

export function incrementalProof(files) {
  return { mode: 'incremental', previousHead: replayPrevious, files: files.map(({ filename, status }, index) => ({
    path: filename, status, left: digest(`${index + 11}\told row\n`), right: digest(`${index + 11}\tnew row\n`),
  })) };
}

export function captureKeys(output, head, base, approval, ordinary = true) {
  const key = `${head} ${base} main initial`;
  assert.equal(output.includes(`baseline_key=${key}\n`), ordinary);
  assert.equal(output.includes(`approval_baseline_key=${key}\n`), approval);
}

export function simulatedReviewJob(state, runId, output, attempt = '1', event = 'workflow_run') {
  const names = [['baseline_key', 'Confirm incremental baseline'], ['approval_baseline_key', 'Confirm approval coverage']];
  const steps = names.flatMap(([key, name]) => {
    const value = output.split('\n').find((line) => line.startsWith(key + '='))?.slice(key.length + 1);
    return value ? [{ name: name + ' ' + value, conclusion: 'success' }] : [];
  });
  (state.attemptJobs ??= {})[runId + '/' + attempt] = [{ name: reviewJobName, run_id: Number(runId), run_attempt: Number(attempt),
    status: 'completed', conclusion: 'success', steps }];
  const sha = /^baseline_key=([a-f0-9]{40}) /mu.exec(output)?.[1];
  if (sha) mockBaselineRun(state, runId, attempt, sha, event);
}

export async function prepareIncrementalApproval(state, env, threads) {
  const { mode, files } = configureIncrementalReplay(state, env);
  Object.assign(mode, approvalEnv, { PR_AGENT_APPROVAL_TOKEN: 'approval-test-token' });
  state.diff = rawDiff(state.files);
  state.attemptJobs['12101/2'][0].steps.push({
    name: `Confirm approval coverage ${replayPrevious} ${replayBase} main initial`, conclusion: 'success',
  });
  state.threads = threads;
  const revision = await capture(mode);
  state.comments.push(persistentReview(replayHead, replayBase));
  const validate = (overrides = {}) => approvalRevision({ ...mode, ...overrides }, revision, cleanReview(), incrementalProof(files));
  const candidate = await validate();
  assert.equal(candidate?.mode, 'incremental');
  const runApproval = (decision, overrides = {}) =>
    execute('approve', { ...mode, ...overrides, APPROVAL_REVISION: JSON.stringify(decision) });
  const reconcile = () => execute('approve', { ...mode, GITHUB_EVENT_NAME: 'schedule' });
  return { candidate, runApproval, reconcile, validate };
}

export function addMatchingFullApproval(state, incrementalApproval) {
  const fullApproval = { ...incrementalApproval, id: 117, body: incrementalApproval.body.replace(
    '同一目标版本的全量审查及增量复核未发现未决阻断问题。', '全量审查未发现阻断问题。') };
  state.reviews.push(fullApproval);
  return fullApproval;
}
