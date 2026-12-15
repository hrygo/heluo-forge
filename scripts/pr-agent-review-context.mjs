import { hasCompleteReviewFiles, verifyGitHubReviewFileModes } from './pr-agent-coverage.mjs';
import { isSha, pages, sameUser, validId } from './pr-agent-github.mjs';
import { getReviewCommentBase, getReviewCommentMarker, readFindingFingerprint, reviewPriority } from './pr-agent-review-comments.mjs';

export const reviewFindingLimit = 10;
export const reviewMarker = '<!-- pr-agent:review:full -->';
const receiptPattern = /^<!-- heluo-forge-pr-agent-review-run:v1 ([1-9]\d*) ([1-9]\d*) ([1-9]\d*) ([a-f0-9]{40}) ([a-f0-9]{40}) (\S+) (initial|retry) -->$/u;
const reviewWorkflowPath = '.github/workflows/pr-agent.yml';
export const reviewJobName = '洛神 PR 评审与命令处理 (ubuntu-x64)';
const reviewJobNames = new Set([reviewJobName, '洛神评审 (ubuntu-x64)']);
const threadQuery = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number headRefOid author { login }
      reviewThreads(first: 50, after: $after) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes {
          path line startLine originalLine originalStartLine diffSide startDiffSide isResolved isOutdated
          resolvedBy { login databaseId }
          root: comments(first: 1) {
            nodes { databaseId: fullDatabaseId body originalCommit { oid } author { __typename login ... on Bot { databaseId } } }
          }
          recent: comments(last: 20) {
            nodes { databaseId: fullDatabaseId author { login } bodyText }
          }
        }
      }
    }
  }
}`;

export function baselineKey({ head, base, baseRef, invocation }) {
  return `${head} ${base} ${encodeURIComponent(baseRef)} ${invocation}`;
}

export function reviewReceipt(revision) {
  const { prNumber, runId, runAttempt } = revision;
  return `<!-- heluo-forge-pr-agent-review-run:v1 ${prNumber} ${runId} ${runAttempt} ${baselineKey(revision)} -->`;
}

export function hasReviewIdentity(body) {
  return typeof body === 'string' && body.split('\n\n', 2)[1] === reviewMarker;
}

async function reviewJob(github, runId, runAttempt) {
  const { jobs } = await github.get(`/actions/runs/${runId}/attempts/${runAttempt}/jobs?per_page=100`,
    'Cannot verify a review attempt');
  if (!Array.isArray(jobs)) throw new Error('Invalid review attempt jobs');
  const matching = jobs.filter((job) => reviewJobNames.has(job?.name) && job.run_id === Number(runId) &&
    job.run_attempt === Number(runAttempt));
  if (matching.length === 1) return matching[0];
}

async function isTrustedBaselineRun(github, { prNumber, runId, runAttempt, head }) {
  const run = await github.get(`/actions/runs/${runId}`, 'Cannot verify the baseline workflow run');
  if (run?.id !== Number(runId) || !validId(run.run_attempt) || run.run_attempt < Number(runAttempt) ||
      run.repository?.full_name !== github.repository || run.head_repository?.full_name !== github.repository ||
      run.head_branch !== 'main' || ![reviewWorkflowPath, reviewWorkflowPath + '@main',
        reviewWorkflowPath + '@refs/heads/main'].includes(run.path)) return false;
  const title = `洛神 · PR #${prNumber}`;
  return (run.event === 'workflow_run' && run.display_title === `${title} ${head}`) ||
    (run.event === 'issue_comment' && run.display_title === title);
}

function failedReviewAttemptSince(job, updated) {
  if (job?.status !== 'completed' || typeof job.conclusion !== 'string' || !Array.isArray(job.steps)) return true;
  if (job.conclusion === 'success' ||
      !job.steps.some((step) => step.name === 'Begin native review' && step.conclusion === 'success')) return false;
  const completed = Date.parse(job.completed_at);
  return !Number.isFinite(completed) || completed >= updated;
}

async function readReviewRuns(github) {
  const perPage = 100;
  const pageLimit = 100;
  const batchSize = 12;
  const readPage = (page) => github.get(`/actions/workflows/pr-agent.yml/runs?per_page=${perPage}&page=${page}`,
    'Cannot read review run history');
  const first = await readPage(1);
  const { total_count: total } = first;
  if (!Number.isSafeInteger(total) || total < 0 || total > pageLimit * perPage) {
    throw new Error('Invalid or excessive review run count');
  }
  const runs = new Map();
  function addPage({ workflow_runs: rows, total_count: count }, page) {
    const expected = Math.min(perPage, total - (page - 1) * perPage);
    if (count !== total || !Array.isArray(rows) || rows.length !== expected) {
      throw new Error('Incomplete review run history');
    }
    for (const run of rows) {
      if (!validId(run?.id) || runs.has(run.id)) throw new Error('Invalid or repeated review run');
      runs.set(run.id, run);
    }
  }
  addPage(first, 1);
  const pageCount = Math.ceil(total / perPage);
  for (let page = 2; page <= pageCount; page += batchSize) {
    const remaining = Math.min(batchSize, pageCount - page + 1);
    const batch = await Promise.all(Array.from({ length: remaining }, (_, index) => readPage(page + index)));
    for (const [index, response] of batch.entries()) addPage(response, page + index);
  }
  return [...runs.values()];
}

async function failedReviewSince(github, revision, previousRunId, previousAttempt, updated) {
  const runs = await readReviewRuns(github);
  const title = new RegExp(`^洛神 · PR #${revision.prNumber}(?: [a-f0-9]{40})?$`, 'u');
  const candidates = runs.filter((run) => String(run.id) !== revision.runId &&
    ['workflow_run', 'issue_comment'].includes(run.event) && title.test(run.display_title) &&
    Date.parse(run.updated_at) >= updated);
  const runAttempt = Number(revision.runAttempt);
  if (!validId(runAttempt) || (previousRunId === revision.runId && runAttempt <= Number(previousAttempt)) ||
      candidates.some((run) => !validId(run.run_attempt))) return true;

  // The workflow list exposes only the latest attempt. Earlier attempts can still contain failures.
  const ranges = [
    { id: revision.runId, last: runAttempt - 1 },
    ...candidates.map((run) => ({ id: String(run.id),
      last: run.status === 'completed' && run.conclusion !== 'success' ? run.run_attempt : run.run_attempt - 1 })),
  ];
  const attempts = [];
  for (const { id, last } of ranges) {
    const first = id === previousRunId ? Number(previousAttempt) + 1 : 1;
    const count = last - first + 1;
    if (attempts.length + count > 10) return true;
    for (let attempt = first; attempt <= last; attempt++) attempts.push({ id, attempt });
  }
  const jobs = await Promise.all(attempts.map(({ id, attempt }) => reviewJob(github, id, attempt)));
  return jobs.some((job) => failedReviewAttemptSince(job, updated));
}

function passedStep(job, name) {
  return job?.conclusion === 'success' && job.steps?.some((step) => step.name === name && step.conclusion === 'success');
}

export async function hasConfirmedApprovalCoverage(github, revision) {
  const job = await reviewJob(github, revision.runId, revision.runAttempt);
  return Boolean(passedStep(job, `Confirm approval coverage ${baselineKey(revision)}`));
}

async function previousReviewBaseline(github, revision) {
  let latest;
  for await (const comment of pages(github, `/issues/${revision.prNumber}/comments`, 'Cannot read reviewed head')) {
    if (comment?.user?.login !== 'github-actions[bot]' || !hasReviewIdentity(comment.body)) continue;
    const updated = Date.parse(comment.updated_at);
    if (Number.isFinite(updated) && (!latest || updated >= latest.updated)) latest = { updated, body: comment.body };
  }
  const match = receiptPattern.exec(latest?.body.trimEnd().split('\n').at(-1) ?? '');
  if (!match) return;
  const [, prNumber, runId, runAttempt, head, base, ref, invocation] = match;
  if (Number(prNumber) !== revision.prNumber || ref !== encodeURIComponent(revision.baseRef) ||
      head === revision.head || !validId(Number(runId)) || !validId(Number(runAttempt))) return;
  if (!await isTrustedBaselineRun(github, { prNumber, runId, runAttempt, head })) return;
  const job = await reviewJob(github, runId, runAttempt);
  const key = baselineKey({ head, base, baseRef: revision.baseRef, invocation });
  if (passedStep(job, `Confirm incremental baseline ${key}`) &&
      !await failedReviewSince(github, revision, runId, runAttempt, latest.updated)) {
    return { head, base, approval: base === revision.base && Boolean(passedStep(job, `Confirm approval coverage ${key}`)) };
  }
}

async function readDelta(github, previousHead, head) {
  const path = `/compare/${previousHead}...${head}`;
  const comparison = await github.get(`${path}?per_page=1`, 'Cannot read review delta');
  const { files } = comparison;
  if (comparison.status !== 'ahead' || comparison.base_commit?.sha !== previousHead ||
      comparison.merge_base_commit?.sha !== previousHead || !hasCompleteReviewFiles(files, files?.length) || files.length >= 300) return;
  if (!await verifyGitHubReviewFileModes(github, path, files, { base: previousHead, head, previousHead })) return;
  return files.map(({ filename, previous_filename, status, additions, deletions, patch }) =>
    ({ filename, previous_filename, status, additions, deletions, patch }));
}

function excerpt(value, limit = 400) {
  return typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ').slice(0, limit).toWellFormed() : '';
}

function graphqlDatabaseId(value) {
  const id = typeof value === 'string' && /^[1-9][0-9]*$/u.test(value) ? Number(value) : value;
  if (validId(id)) return id;
}

function readThread(thread, author) {
  const roots = thread?.root?.nodes;
  if (!Array.isArray(roots) || roots.length !== 1 || !graphqlDatabaseId(roots[0]?.databaseId)) {
    throw new Error('Cannot identify a review thread root');
  }
  const [root] = roots;
  const id = graphqlDatabaseId(root.databaseId);
  const marker = getReviewCommentMarker(root?.body);
  if (root?.author?.__typename !== 'Bot' || root.author.login !== 'github-actions' ||
      root.author.databaseId !== 41898282 || !marker) return;
  if (typeof thread.isResolved !== 'boolean' || typeof thread.isOutdated !== 'boolean' ||
      typeof thread.path !== 'string' || !thread.path ||
      !Array.isArray(thread.recent?.nodes)) throw new Error('Invalid Luoshen review thread');
  const heading = root.body.split('\n', 1)[0].replace(/^\*\*|\*\*$/gu, '');
  const priority = reviewPriority({ issue_header: heading });
  if (!priority) return;
  const originalBase = getReviewCommentBase(root.body);
  const reply = thread.recent.nodes.findLast((comment) => graphqlDatabaseId(comment?.databaseId) && graphqlDatabaseId(comment.databaseId) !== id &&
    author && comment?.author?.login === author);
  const end = validId(thread.line) ? thread.line : null;
  const startLine = thread.startLine ?? end;
  const start = validId(startLine) ? startLine : null;
  const side = ['LEFT', 'RIGHT'].includes(thread.diffSide) && start && end && start <= end &&
    (start === end || thread.startDiffSide === thread.diffSide) ? thread.diffSide : null;
  const originalLine = validId(thread.originalLine) ? thread.originalLine : null;
  const originalHead = isSha(root.originalCommit?.oid) ? root.originalCommit.oid : null;
  return {
    id, path: thread.path, side, start, end, marker,
    originalLine, originalStartLine: validId(thread.originalStartLine) ? thread.originalStartLine : null,
    originalHead, originalBase: originalBase ?? null,
    fingerprint: readFindingFingerprint(root.body, { head: originalHead, path: thread.path, side, line: originalLine, originalBase }) ?? null,
    resolved: thread.isResolved, outdated: thread.isOutdated, priority,
    resolvedBy: thread.resolvedBy ? { id: graphqlDatabaseId(thread.resolvedBy.databaseId), login: thread.resolvedBy.login, type: 'User' } : null,
    finding: excerpt(root.body.split('\n\n').slice(0, originalBase ? -2 : -1).join(' '), 1000), lastReply: excerpt(reply?.bodyText),
  };
}

export async function readReviewThreads(github, { prNumber, head }) {
  const [owner, name] = github.repository.split('/');
  const threads = [];
  const seen = new Set();
  let after = null;
  let total;
  for (let page = 0; page < 5; page++) {
    const response = await github.graphql(threadQuery, { owner, name, number: prNumber, after });
    const pr = response.data?.repository?.pullRequest;
    const connection = pr?.reviewThreads;
    const count = connection?.totalCount;
    if (response.errors?.length || pr?.number !== prNumber || pr.headRefOid !== head ||
        !Number.isSafeInteger(count) || count < 0 || (page && count !== total) ||
        !Array.isArray(connection.nodes) || typeof connection.pageInfo?.hasNextPage !== 'boolean') {
      throw new Error('Cannot verify current PR review threads');
    }
    total = count;
    for (const row of connection.nodes) {
      const thread = readThread(row, pr.author?.login);
      const id = graphqlDatabaseId(row.root.nodes[0].databaseId);
      if (seen.has(id)) throw new Error('Repeated review thread');
      seen.add(id);
      if (thread) threads.push(thread);
    }
    if (!connection.pageInfo.hasNextPage && seen.size === total) return threads;
    if (seen.size >= total || !connection.pageInfo.hasNextPage) break;
    const cursor = connection.pageInfo.endCursor;
    if (typeof cursor !== 'string' || !cursor || cursor === after) break;
    after = cursor;
  }
  throw new Error('Review thread history exceeds the pagination limit');
}

export function openBlockers(threads) {
  return threads.filter(({ resolved, priority }) => !resolved && (priority === 'P0' || priority === 'P1'));
}

export async function approvalThreadReason(github, threads) {
  if (!Array.isArray(threads)) return 'threads_unverified';
  const blockers = threads.filter(({ priority }) => priority === 'P0' || priority === 'P1');
  if (blockers.some(({ resolved }) => !resolved)) return 'open_blockers_remaining';
  const resolvers = new Map();
  let unverifiedResolver = false;
  for (const { resolvedBy } of blockers) {
    if (sameUser(resolvedBy, resolvedBy)) resolvers.set(`${resolvedBy.login}:${resolvedBy.id}`, resolvedBy);
    else unverifiedResolver = true;
  }

  const pendingReads = new AbortController();
  const reader = github.withSignal(pendingReads.signal);
  const unauthorized = Promise.withResolvers();
  const checks = [...resolvers.values()].map(async (resolver) => {
    const access = await reader.get(`/collaborators/${encodeURIComponent(resolver.login)}/permission`, 'Cannot verify a thread resolver')
      .catch(() => null);
    if (!sameUser(access?.user, resolver)) return false;
    if (['none', 'read', 'triage'].includes(access.permission)) unauthorized.resolve('thread_resolver_unauthorized');
    return ['write', 'maintain', 'admin'].includes(access.permission);
  });
  const completed = Promise.all(checks).then((verified) => {
    if (unverifiedResolver || verified.includes(false)) return 'threads_unverified';
  });
  try {
    // One verified denial suffices. Leave time to withdraw the approval if another read has stalled.
    return await Promise.race([unauthorized.promise, completed]);
  } finally {
    pendingReads.abort();
  }
}

export function isConfirmedThreadFailure(reason) {
  return reason === 'open_blockers_remaining' || reason === 'thread_resolver_unauthorized';
}

export function hasHistoricalReviewEvidence(rechecks, blockers) {
  if (!blockers.length) return true;
  if (!Array.isArray(rechecks)) return false;
  return blockers.every(({ id }) => {
    const matches = rechecks.filter((item) => item?.thread_id === id);
    if (matches.length !== 1) return false;
    const [{ status, evidence }] = matches;
    return (status === 'fix_evidence_found' || status === 'still_present') &&
      typeof evidence === 'string' && Boolean(evidence.trim());
  });
}

async function readChecks(github, head) {
  const perPage = 100;
  const checks = { total: 0, inspected: 0, success: 0, skipped: 0, pending: 0, other: 0 };
  const seen = new Set();
  for (let page = 1; page <= 3; page++) {
    const response = await github.get(`/commits/${head}/check-runs?filter=latest&per_page=${perPage}&page=${page}`,
      'Cannot read checks for the reviewed head');
    const { total_count: total, check_runs: runs } = response;
    if (!Number.isSafeInteger(total) || total < 0 || (page > 1 && total !== checks.total) ||
        !Array.isArray(runs) || runs.length !== Math.min(perPage, total - checks.inspected)) return null;
    checks.total = total;
    for (const run of runs) {
      if (!validId(run?.id) || seen.has(run.id) || run.head_sha !== head || typeof run.status !== 'string') return null;
      seen.add(run.id);
      const { status, conclusion } = run;
      if (status !== 'completed') checks.pending++;
      else if (conclusion === 'success') checks.success++;
      else if (conclusion === 'skipped') checks.skipped++;
      else checks.other++;
    }
    checks.inspected = seen.size;
    if (checks.inspected === total) break;
  }
  return checks;
}

export async function captureReviewContext(github, revision, { automatic }) {
  const reader = github.withSignal(AbortSignal.timeout(12_000));
  const [threads, checks, previous] = await Promise.all([
    readReviewThreads(reader, revision).catch(() => null),
    readChecks(reader, revision.head).catch(() => null),
    automatic ? previousReviewBaseline(reader, revision).catch(() => undefined) : undefined,
  ]);
  const context = { version: 1, ...revision, receipt: reviewReceipt(revision), mode: 'full', threads, checks };
  if (!automatic) return context;
  if (!previous) return { ...context, fallbackReason: 'no_verified_baseline' };
  if (!threads) return { ...context, fallbackReason: 'threads_unverified' };
  if (openBlockers(threads).length > 20) return { ...context, fallbackReason: 'open_blocker_limit' };
  const files = await readDelta(reader, previous.head, revision.head).catch(() => undefined);
  if (!files) return { ...context, fallbackReason: 'delta_unverified' };
  return { ...context, mode: 'incremental', previousHead: previous.head, baselineBase: previous.base,
    approvalBaseline: previous.approval, files };
}
