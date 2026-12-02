import { createHash } from 'node:crypto';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { isIncrementalApproval, publishApproval, readApprovalReceipt, reconcileMainApprovals, recordWorkflowWithdrawal } from './pr-agent-approval.mjs';
import { hasNoSecurityConcerns, matchesSensitivePathGuard } from './pr-agent-approval-policy.mjs';
import { hasCompleteReviewFiles, isGitPath, reviewCoverageDiagnostic, verifyGitHubReviewFileModes, verifyReviewCoverage } from './pr-agent-coverage.mjs';
import { getReviewCommentKey, planReviewComments, reviewPriority } from './pr-agent-review-comments.mjs';
import { approvalThreadReason, baselineKey, captureReviewContext, hasConfirmedApprovalCoverage, hasHistoricalReviewEvidence,
  hasReviewIdentity, isConfirmedThreadFailure, openBlockers, readReviewThreads, reviewFindingLimit, reviewMarker,
  reviewReceipt } from './pr-agent-review-context.mjs';
import { handleChangeRequests, parseChangeRequest } from './pr-agent-change-request.mjs';
import { hasCurrentCommandComment, isBranch, isCurrent, isSha, listReviews, pages, readPull, sameUser, targetTip, validId } from './pr-agent-github.mjs';

const allowedAssociations = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const pauseLabel = 'luoshen:pause';
const signalPath = '.github/workflows/pr-agent-signal.yml';
const summaryMarker = '<!-- pr-agent:describe:persistent -->';
const scopeOnlyMarker = '<!-- heluo-forge-pr-agent-review-scope-only:v1 -->';
const diffMediaType = 'application/vnd.github.diff';
const diffResponseTypes = new Set([diffMediaType, 'application/vnd.github.v3.diff']);

function githubClient(env, token = env.GH_TOKEN, scopeSignal) {
  const repository = env.GITHUB_REPOSITORY;
  const api = `${env.GITHUB_API_URL}/repos/${repository}`;
  const usersApi = `${env.GITHUB_API_URL}/users`;
  async function request(method, path, body, label, { base = api, accept = 'application/vnd.github+json' } = {}) {
    const requestTimeout = AbortSignal.timeout(15_000);
    const response = await fetch(base + path, {
      method,
      headers: { Accept: accept, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: scopeSignal ? AbortSignal.any([scopeSignal, requestTimeout]) : requestTimeout,
    });
    if (!response.ok) {
      const error = new Error(`${label ?? `${method} ${path} failed`} (HTTP ${response.status})`);
      error.status = response.status;
      throw error;
    }
    if (accept === diffMediaType) {
      const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      if (response.status !== 200 || !diffResponseTypes.has(mediaType)) {
        throw new Error('Invalid GitHub PR diff response');
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(await response.arrayBuffer());
    }
    return response.json();
  }
  return {
    api, repository, serverUrl: env.GITHUB_SERVER_URL,
    withSignal: (signal) => githubClient(env, token, scopeSignal ? AbortSignal.any([scopeSignal, signal]) : signal),
    get: (path, label) => request('GET', path, undefined, label),
    getDiff: (path) => request('GET', path, undefined, 'Cannot read raw diff', { accept: diffMediaType }),
    graphql: (query, variables) => request('POST', '', { query, variables }, 'Cannot read GitHub review threads',
      { base: env.GITHUB_GRAPHQL_URL }),
    getAccount: (login) => request('GET', `/${encodeURIComponent(login)}`, undefined,
      'Cannot verify the GitHub approval identity', { base: usersApi }),
    getInstallationRepositories: () => request('GET', '/installation/repositories?per_page=2', undefined,
      'Cannot verify the approval App installation scope', { base: env.GITHUB_API_URL }),
    post: (path, body) => request('POST', path, body),
    put: (path, body) => request('PUT', path, body),
    delete: (path) => request('DELETE', path),
  };
}

function eventScope(event, eventName, github, pauseCommandsEnabled) {
  if (event.repository?.full_name !== github.repository) return undefined;
  if (eventName === 'workflow_run') {
    const run = event.workflow_run;
    if (event.action !== 'completed' || run?.path !== signalPath || !Number.isSafeInteger(run.id) || run.id < 1 ||
        run.event !== 'pull_request' ||
        run.repository?.full_name !== github.repository || run.head_repository?.full_name !== github.repository ||
        run.conclusion !== 'success' || !isSha(run.head_sha) || run.pull_requests?.length !== 1) return undefined;
    const pr = run.pull_requests[0];
    if (!Number.isSafeInteger(pr.number) || pr.number < 1 || pr.url !== `${github.api}/pulls/${pr.number}`) return undefined;
    return { prNumber: pr.number, head: run.head_sha, signalId: run.id, automatic: true };
  }
  if (eventName === 'issue_comment' && event.action === 'created' && event.issue?.pull_request &&
      Number.isSafeInteger(event.issue.number) && event.issue.number > 0 && event.sender?.type === 'User') {
    const body = typeof event.comment?.body === 'string' ? event.comment.body : '';
    if (!allowedAssociations.has(event.comment?.author_association) &&
        (!pauseCommandsEnabled || !sameUser(event.sender, event.issue.user) ||
          !/^\/review (pause|resume)(?:\r?\n)?$/iu.test(body))) return;
    return { prNumber: event.issue.number, body, automatic: false };
  }
}

function pauseCommand(body) {
  return /^[ \t]*\/review[ \t]+(pause|resume)[ \t]*(?:\r?\n)?$/iu.exec(body)?.[1].toLowerCase();
}

function isReviewPaused(pr) {
  if (!Array.isArray(pr.labels) || pr.labels.some((label) => typeof label?.name !== 'string')) {
    throw new Error('Cannot verify PR labels');
  }
  return pr.labels.some(({ name }) => name.toLowerCase() === pauseLabel);
}

async function setReviewPause(github, prNumber, event, command) {
  const pull = `/pulls/${prNumber}`;
  const pr = await readPull(github, pull, prNumber);
  if (pr.state !== 'open' || pr.head.repo?.full_name !== github.repository ||
      pr.base.repo?.full_name !== github.repository || !await hasCurrentCommandComment(github, prNumber, event)) return 'rejected';
  if (!sameUser(event.sender, pr.user)) {
    const access = await github.get(`/collaborators/${encodeURIComponent(event.sender.login)}/permission`).catch((error) => {
      if (error.status !== 404) throw error;
    });
    if (!sameUser(access?.user, event.sender) || !['write', 'maintain', 'admin'].includes(access.permission)) return 'rejected';
  }
  const paused = command === 'pause';
  if (isReviewPaused(pr) === paused) return 'confirmed';
  const labels = `/issues/${prNumber}/labels`;
  try {
    if (paused) await github.post(labels, { labels: [pauseLabel] });
    else await github.delete(`${labels}/${encodeURIComponent(pauseLabel)}`);
  } catch {
    // Confirm current labels even when GitHub lost a successful write response.
  }
  const observed = await readPull(github, pull, prNumber);
  return isReviewPaused(observed) === paused ? 'confirmed' : 'write_unverified';
}

async function handleReviewPause(github, env, scope, event, command) {
  const status = (env.GITHUB_RUN_ATTEMPT ?? '1') === '1'
    ? await setReviewPause(github, scope.prNumber, event, command).catch(() => 'write_unverified')
    : 'skipped_repeat';
  console.log(JSON.stringify({ command, status }));
  if (env.GITHUB_STEP_SUMMARY) {
    await appendFile(env.GITHUB_STEP_SUMMARY, `## 洛神自动评审命令\n\n${command} · ${status}\n\n`);
  }
}

function revisionKey(base, ref) {
  return `${base} ${encodeURIComponent(ref)}`;
}

function manualCommand(body) {
  // Match the pinned runner's leading slashes, command quoting and whitespace.
  const trimmed = body.replace(/[\u001c-\u001f\u0085]/gu, ' ').trim();
  const word = trimmed.split(/[ \t\r\n]/u, 1)[0];
  if (!trimmed.startsWith('/')) return { name: '', args: '' };
  return {
    name: word.replace(/["\\]/gu, '').replace(/^\/+/u, '').toLowerCase(),
    args: trimmed.slice(word.length).trim(),
  };
}

function usesNativeReview(scope) {
  const { name, args } = manualCommand(scope.body ?? '');
  return scope.automatic || (name === 'review' && !args);
}

const manualReviewP2Count = 4;

function assessReview(review) {
  const rawIssues = review.key_issues_to_review;
  const issues = Array.isArray(rawIssues) ? rawIssues : [];
  const priorities = issues.map(reviewPriority);
  const blockers = issues.filter((_, index) => ['P0', 'P1'].includes(priorities[index]));
  const p2ThresholdReached = priorities.filter((priority) => priority === 'P2').length >= manualReviewP2Count;
  const completeList = Array.isArray(rawIssues) && issues.length < reviewFindingLimit && priorities.every(Boolean) &&
    issues.every(({ issue_content: evidence, relevant_file: path, start_line: start, end_line: end }) =>
      typeof evidence === 'string' && Boolean(evidence.trim()) && isGitPath(path) &&
      ((start === 0 && end === 0) || (validId(start) && validId(end) && end >= start)));
  const clearSecurity = hasNoSecurityConcerns(review.security_concerns);
  const securityUnverified = typeof review.security_concerns !== 'string' || !review.security_concerns.trim();
  const recommendation = review.merge_recommendation.trim();
  const consistent = completeList && !p2ThresholdReached &&
    recommendation === (blockers.length ? 'changes_required' : 'no_concerns_found');
  return { issues, priorities, blockers, p2ThresholdReached, clearSecurity, recommendation, securityUnverified,
    conclusive: consistent && clearSecurity, inconclusiveSecurity: consistent && !blockers.length && securityUnverified };
}

function contextRevision(github, env, prNumber, head, base, baseRef) {
  const { GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: runAttempt, PR_AGENT_COVERAGE_INVOCATION: invocation } = env;
  if (!/^[1-9]\d*$/u.test(runId ?? '') || !/^[1-9]\d*$/u.test(runAttempt ?? '') ||
      !['initial', 'retry'].includes(invocation)) throw new Error('Invalid review context invocation');
  return { repository: github.repository, prNumber, head, base, baseRef, runId, runAttempt, invocation };
}

async function readContext(path, revision) {
  const context = JSON.parse(await readFile(path, 'utf8'));
  if (context?.version !== 1 || Object.entries(revision).some(([key, value]) => context[key] !== value) ||
      context.receipt !== reviewReceipt(revision) || !['full', 'incremental'].includes(context.mode) ||
      (context.mode === 'incremental' && (!isSha(context.previousHead) || context.previousHead === context.head ||
        !isSha(context.baselineBase) || typeof context.approvalBaseline !== 'boolean' ||
        (context.approvalBaseline && context.baselineBase !== context.base) ||
        !hasCompleteReviewFiles(context.files, context.files?.length)))) {
    throw new Error('Invalid captured review context');
  }
  return context;
}

async function readReviewCoverage(path) {
  if (!path) return undefined;
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

function isActionsBot(user) {
  return user?.id === 41898282 && user.type === 'Bot' && user.login === 'github-actions[bot]';
}

async function publishReviewComments(github, prPath, head, comments, currentRevision) {
  const expected = new Map(comments.map((comment) => [getReviewCommentKey(comment), comment]));
  async function presentKeys() {
    const seen = new Set();
    for await (const comment of pages(github, `${prPath}/comments`, 'Cannot read PR review comments')) {
      if (!validId(comment?.id) || !isActionsBot(comment.user) || comment.commit_id !== head || comment.in_reply_to_id != null) continue;
      const key = getReviewCommentKey(comment);
      const wanted = expected.get(key);
      if (wanted && comment.path === wanted.path && comment.side === wanted.side &&
          comment.line === wanted.line && comment.body.trimEnd() === wanted.body) seen.add(key);
    }
    return seen;
  }

  const present = await presentKeys().catch(() => null);
  if (!present) {
    console.log('::warning::Unable to read existing inline comments. Findings are available in the review summary.');
    return 'incomplete';
  }
  const unpublished = [...expected].filter(([key]) => !present.has(key)).map(([, comment]) => comment);
  if (!unpublished.length) return 'complete';
  if (!await currentRevision()) return 'revision-changed';
  try {
    await github.post(`${prPath}/reviews`, { event: 'COMMENT', commit_id: head, body: '洛神审查意见', comments: unpublished });
  } catch {
    // An accepted COMMENT can lose its response. The anchored roots are the publication evidence.
  }
  const confirmed = await presentKeys().catch(() => null);
  if (confirmed?.size === expected.size) return 'complete';
  console.log('::warning::Unable to confirm inline comments. Findings are available in the review summary.');
  return 'incomplete';
}

async function alreadyReviewed(github, env, scope, base, ref) {
  const query = new URLSearchParams({ event: 'workflow_run', status: 'success', per_page: '100' });
  const title = `洛神 · PR #${scope.prNumber} ${scope.head}`;
  const completed = `Confirm completed automatic review ${revisionKey(base, ref)}`;
  for (let page = 1; page <= 10; page++) {
    query.set('page', String(page));
    const { workflow_runs: runs } = await github.get(`/actions/workflows/pr-agent.yml/runs?${query}`, 'Cannot read prior automatic reviews');
    if (!Array.isArray(runs)) throw new Error('Invalid automatic review history');
    for (const run of runs) {
      if (String(run.id) === env.GITHUB_RUN_ID || run.display_title !== title || run.event !== 'workflow_run') continue;
      const { jobs } = await github.get(`/actions/runs/${run.id}/jobs?per_page=100`, 'Cannot verify prior automatic review');
      if (!Array.isArray(jobs)) throw new Error('Invalid automatic review jobs');
      if (jobs.some((job) => job.conclusion === 'success' && job.steps?.some((step) =>
        step.name === completed && step.conclusion === 'success'))) {
        console.log(`Skipping automatic review already completed by run ${run.id}.`);
        return true;
      }
    }
    if (runs.length < 100) return false;
  }
  return false;
}

async function capture(github, env, scope, event) {
  const { prNumber, automatic, body = '' } = scope;
  const pause = !automatic && pauseCommand(body);
  if (pause) {
    if (env.PR_AGENT_PAUSE_COMMANDS === 'true') await handleReviewPause(github, env, scope, event, pause);
    return;
  }
  if (/^\s*\/request-changes(?:\s|$)/iu.test(body)) {
    const command = parseChangeRequest(body);
    if (!command) throw new Error('Use /request-changes P0|P1 <head SHA> <base SHA> <target branch>.');
    // A rerun may recover a prior accepted publication even if its POST response was lost.
    const result = await handleChangeRequests({
      github, prNumber, command: Number(env.GITHUB_RUN_ATTEMPT ?? '1') === 1 ? command : undefined, event,
    });
    if (result?.status === 'rejected') throw new Error('This account or PR revision cannot request changes.');
    return;
  }

  const request = manualCommand(body);
  // Recover pending publications even if this event is stale or the PR is now ineligible.
  if (!env.EXPECTED_HEAD && (automatic || (request.name === 'review' && !request.args))) {
    await handleChangeRequests({ github, prNumber });
  }
  if (automatic && !env.EXPECTED_HEAD) {
    const { jobs } = await github.get(`/actions/runs/${scope.signalId}/jobs?per_page=100`, 'Cannot read PR review signal');
    if (!Array.isArray(jobs)) throw new Error('Invalid PR review signal jobs');
    // A workflow with only skipped jobs can still have a successful conclusion.
    if (!jobs.some((job) => job.name === 'signal' && job.conclusion === 'success')) return;
  }
  const pr = await github.get(`/pulls/${prNumber}`, 'Cannot read PR revision');
  if (pr.head?.repo?.full_name !== github.repository) {
    console.log('Skipping a fork or deleted head repository before running PR-Agent.');
    return;
  }
  const head = pr.head?.sha;
  const baseRef = pr.base?.ref;
  if (!isSha(head) || !isBranch(baseRef) ||
      pr.base?.repo?.full_name !== github.repository) throw new Error('Invalid PR revision');
  if ((env.EXPECTED_HEAD && head !== env.EXPECTED_HEAD) || (env.EXPECTED_BASE_REF && baseRef !== env.EXPECTED_BASE_REF)) {
    throw new Error('PR revision changed before retry');
  }
  if (pr.state !== 'open' || (automatic && (head !== scope.head || pr.draft))) {
    console.log('Skipping an outdated or ineligible review event.');
    return;
  }
  if (automatic && env.PR_AGENT_PAUSE_COMMANDS === 'true' && isReviewPaused(pr)) {
    console.log('Skipping an automatic review while the PR is paused.');
    return;
  }
  const base = await targetTip(github, baseRef, 'Cannot read target branch');
  if (automatic && !env.EXPECTED_HEAD && await alreadyReviewed(github, env, scope, base, baseRef)) return;

  const manualSummary = request.name === 'describe' || request.name === 'describe_pr';
  if (manualSummary && request.args) {
    throw new Error('Use /describe or /describe_pr without arguments. Manual summary budgets are fixed.');
  }
  const upstreamInline = request.name === 'review' && Boolean(request.args);
  const contextPath = usesNativeReview(scope) ? env.PR_AGENT_REVIEW_CONTEXT_PATH : undefined;
  if (contextPath) {
    const context = await captureReviewContext(github, contextRevision(github, env, prNumber, head, base, baseRef), { automatic });
    await writeFile(contextPath, JSON.stringify(context), { flag: 'wx' });
    console.log(context.mode === 'incremental' ? `Reviewing the patch since ${context.previousHead}.` :
      `Reviewing the complete PR diff (${context.fallbackReason ?? 'manual_review'}).`);
  }
  await appendFile(env.GITHUB_OUTPUT, [
    `head=${head}`, `base=${base}`, `base_ref=${baseRef}`, `started=${new Date().toISOString()}`,
    `manual_summary=${manualSummary}`, `upstream_inline=${upstreamInline}`, `finding_limit=${reviewFindingLimit}`,
    `review_context=${contextPath ?? ''}`, '',
  ].join('\n'));
}

async function hasFreshReviewPublications(github, prNumber, { automatic, started, context, scopeOnly = false }) {
  const earliest = Math.floor(started / 1000) * 1000;
  let summaryReady = !automatic;
  let reviewReady = false;
  for await (const comment of pages(github, `/issues/${prNumber}/comments`, 'Cannot verify PR-Agent comments')) {
    if (comment?.user?.login !== 'github-actions[bot]' || typeof comment.body !== 'string' ||
        !(Date.parse(comment.updated_at) >= earliest)) continue;
    summaryReady ||= comment.body.includes(summaryMarker);
    if (context && hasReviewIdentity(comment.body)) {
      const blocks = comment.body.trimEnd().split('\n\n');
      reviewReady ||= blocks.at(-1) === context.receipt && (blocks.at(-2) === scopeOnlyMarker) === scopeOnly;
    } else if (!context) {
      reviewReady ||= comment.body.includes(reviewMarker);
    }
    if (summaryReady && reviewReady) return true;
  }
  return false;
}

const approvalReasonLabels = {
  app_not_configured: '未配置批准用 GitHub App',
  approval_baseline_unverified: '批准基线未核实',
  approval_job_setup_failed: '批准作业准备失败',
  approval_failed: '批准执行失败',
  auto_approve_disabled: '自动批准未开启',
  blocker_publication_unverified: '阻断发现未完整发布',
  changes_requested: '结论为需要修改',
  draft_pr: '草稿 PR 不参与批准',
  expanded_approval_disabled: '扩大批准范围未开启',
  finding_limit_reached: '发现数达到硬上限',
  has_p0_p1: '存在未解决的 P0/P1',
  ineligible_repository: 'PR 来源仓库不符',
  invalid_pr_author: 'PR 作者信息无效',
  no_approval_decision: '未产生批准决定',
  no_native_review: '未取得原生评审结果',
  no_review_result: '本轮无结构化评审结果',
  non_main_base: '目标分支不是 main',
  open_blockers_remaining: '仍有未决阻断线程',
  p2_threshold_reached: 'P2 条数达到人工复核门槛',
  protection_policy_mismatch: '分支保护规则与预期不符',
  publication_unverified: '评审发布未核实',
  review_not_eligible: '评审不满足批准条件',
  revision_changed: '评审版本与捕获版本不一致',
  stale_approval_decision: '批准决定已过期',
  thread_resolver_unauthorized: '线程解决人不在维护者名单',
  thread_verification_changed: '线程状态在核对过程中变化',
  threads_unverified: '评审线程未核实',
  validation_failed: '评审校验失败',
};

const approvalReasonPrefixes = {
  coverage_unverified: ['覆盖证明未通过', {
    base_mismatch: '目标基准不一致',
    context: '评审上下文不符',
    file_count: '文件数与证明不符',
    file_list: '文件清单与证明不符',
    file_modes: '文件模式与证明不符',
    file_rows: '变更行与证明不符',
    missing: '缺少覆盖证明',
    multi_chunk_pr: '分块评审无法逐块核对',
    revision_mismatch: '评审版本与捕获版本不一致',
  }],
  sensitive_path_guard: ['触及敏感路径', {
    codeowners: 'CODEOWNERS',
    credential_keychain: '凭据钥匙串包',
    git_attributes: 'Git 属性',
    iam: 'IAM 包',
    lockfile: '锁文件',
    policy: '策略包',
    review_config: '洛神评审配置',
    review_scripts: '洛神评审脚本',
    sensitive_scan: '敏感扫描脚本',
    workflows: '工作流定义',
  }],
};

export function approvalReasonLabel(reason) {
  const code = String(reason);
  const label = approvalReasonLabels[code];
  if (label) return label;
  const split = code.indexOf(':');
  const [head, detail] = split === -1 ? [code, ''] : [code.slice(0, split), code.slice(split + 1)];
  const mapped = approvalReasonPrefixes[head];
  if (!mapped) return code;
  return detail ? mapped[0] + '（' + (mapped[1][detail] ?? detail) + '）' : mapped[0];
}

async function withApprovalDiagnostics(env, stage, run) {
  const diagnostic = { status: 'skipped', reasons: new Set() };
  try {
    await run(diagnostic);
  } catch (error) {
    diagnostic.status = 'failed';
    diagnostic.reasons.add(stage === 'Validate' ? 'validation_failed' : 'approval_failed');
    throw error;
  } finally {
    const invocation = diagnostic.invocation ?? (env.PR_AGENT_COVERAGE_INVOCATION === 'retry' ? 'retry' : 'initial');
    const approvalGateReasons = [...diagnostic.reasons];
    console.log(JSON.stringify({ stage, invocation, status: diagnostic.status, approvalGateReasons,
      ...(diagnostic.review ? { review: diagnostic.review } : {}) }));
    if (env.GITHUB_STEP_SUMMARY) {
      const reasons = approvalGateReasons.map((reason) =>
        '- ' + approvalReasonLabel(reason) + ' · `' + reason + '`');
      try {
        const reviewed = diagnostic.review;
        await appendFile(env.GITHUB_STEP_SUMMARY, [
          '## 洛神批准判定', '', stage + ' (' + invocation + ') · ' + diagnostic.status, '',
          ...(reviewed ? [`评审: ${reviewed.mode} · 发现 ${reviewed.findings}` +
            `（P0 ${reviewed.P0} / P1 ${reviewed.P1} / P2 ${reviewed.P2} / P3 ${reviewed.P3}）` +
            (reviewed.truncated ? ' · 达到硬上限' : ''), ''] : []),
          ...reasons, '', '',
        ].join('\n'));
      } catch {
        console.log('::warning::Unable to write the approval job summary.');
      }
    }
  }
}

async function validateReview(github, env, scope, diagnostic) {
  const { prNumber, automatic, body = '' } = scope;
  const { REVIEW_RESULT, REVIEWED_HEAD: head, REVIEWED_BASE: base, REVIEWED_BASE_REF: ref } = env;
  const prPath = `/pulls/${prNumber}`;
  const request = manualCommand(body);
  const incremental = request.name === 'review' && /^-i(?:\s|$)/iu.test(request.args);
  const expectReview = (title) => !/^\[Auto\]/u.test(title ?? '') &&
    (automatic || (request.name === 'review' && !incremental));
  if (!REVIEW_RESULT && !expectReview(env.PR_TITLE) && !automatic) {
    diagnostic.reasons.add('no_native_review');
    if (incremental) {
      console.log('::warning::Incremental review produced no structured output; check whether PR-Agent skipped unchanged files.');
    }
    return;
  }
  if (!isSha(head) || !isSha(base) || !isBranch(ref)) {
    throw new Error('Invalid reviewed PR revision');
  }

  async function currentRevision() {
    const pr = await github.get(prPath, 'Cannot verify PR revision');
    if (pr.head?.repo?.full_name !== github.repository) {
      diagnostic.reasons.add('ineligible_repository');
      console.log('Skipping a fork or deleted head repository');
      return undefined;
    }
    if (pr.state !== 'open' || pr.head?.sha !== head || pr.base?.ref !== ref ||
        pr.base?.repo?.full_name !== github.repository) {
      throw new Error('PR revision changed during review; summary and review may need to be refreshed');
    }
    const currentBase = await targetTip(github, ref, 'Cannot verify target branch');
    if (currentBase !== base) {
      diagnostic.reasons.add('revision_changed');
      if (env.PR_AGENT_ALLOW_RETRY === 'true' && automatic) {
        await appendFile(env.GITHUB_OUTPUT, 'retry=true\n');
        console.log('::warning::Target branch advanced during review; retrying the PR-Agent run.');
        return undefined;
      }
      throw new Error('PR revision changed during review; summary and review may need to be refreshed');
    }
    return pr;
  }

  let review;
  if (REVIEW_RESULT) {
    try {
      review = JSON.parse(REVIEW_RESULT);
    } catch {
      throw new Error('PR-Agent review output is not valid JSON');
    }
    if (typeof review?.merge_recommendation !== 'string' ||
        !['changes_required', 'needs_review', 'no_concerns_found'].includes(review.merge_recommendation.trim())) {
      throw new Error('PR-Agent review recommendation is missing or unknown');
    }
  }
  const pr = await currentRevision();
  if (!pr) return;
  const nativeReview = usesNativeReview(scope);
  const context = nativeReview && env.PR_AGENT_REVIEW_CONTEXT_PATH
    ? await readContext(env.PR_AGENT_REVIEW_CONTEXT_PATH, contextRevision(github, env, prNumber, head, base, ref))
    : undefined;
  const started = Date.parse(env.REVIEW_STARTED_AT ?? '');
  if (!review) {
    diagnostic.reasons.add('no_review_result');
    // The observer records a reviewer that moved off the capture instead of
    // publishing. Refresh the capture once; a second mismatch is a real fault.
    const reviewerMismatch = reviewCoverageDiagnostic(await readReviewCoverage(env.PR_AGENT_COVERAGE_PATH), {
      runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, invocation: env.PR_AGENT_COVERAGE_INVOCATION,
    }) === 'revision_mismatch';
    if (reviewerMismatch) {
      diagnostic.reasons.add('revision_changed');
      if (env.PR_AGENT_ALLOW_RETRY === 'true' && automatic && env.PR_AGENT_COVERAGE_INVOCATION !== 'retry') {
        await appendFile(env.GITHUB_OUTPUT, 'retry=true\n');
        console.log('::warning::The native reviewer moved off the captured revision; refreshing the capture once.');
        return;
      }
      throw new Error('PR-Agent reviewer did not match the captured revision');
    }
    if (!expectReview(pr.title ?? env.PR_TITLE)) return;
    if (context?.mode === 'incremental' && Number.isFinite(started) &&
        await hasFreshReviewPublications(github, prNumber, { automatic, started, context, scopeOnly: true })) {
      if (await currentRevision()) console.log('Skipping model review because all delta files were excluded.');
      return;
    }
    if (pr.changed_files === 0) {
      const comparison = await github.get(`/compare/${base}...${head}?per_page=1`, 'Cannot verify PR comparison');
      if (comparison.base_commit?.sha !== base || !Array.isArray(comparison.files) ||
          !['ahead', 'behind', 'diverged', 'identical'].includes(comparison.status)) {
        throw new Error('Invalid PR comparison');
      }
      if (!comparison.files.length) {
        if (await currentRevision()) console.log('Skipping structured review: the pull request has no changed files.');
        return;
      }
    }
    throw new Error('PR-Agent did not produce structured review output');
  }

  const deltaFiles = context?.mode === 'incremental' ? context.files : undefined;
  const checkApprovals = nativeReview && env.PR_AGENT_APPROVAL_CONFIGURED === 'true' &&
    validId(pr.user?.id) && pr.user.type === 'User';
  const canCreateApproval = env.PR_AGENT_AUTO_APPROVE === 'true' && !pr.draft;
  const expandedApprovalEnabled = env.PR_AGENT_EXPANDED_APPROVAL === 'true';
  const { issues, priorities, blockers, p2ThresholdReached, clearSecurity, recommendation, conclusive,
    securityUnverified, inconclusiveSecurity } = assessReview(review);
  const count = (priority) => priorities.filter((value) => value === priority).length;
  diagnostic.review = {
    mode: context?.mode ?? (incremental ? 'incremental' : 'full'),
    findings: issues.length,
    P0: count('P0'), P1: count('P1'), P2: count('P2'), P3: count('P3'),
    truncated: issues.length >= reviewFindingLimit,
    p2ThresholdReached,
  };
  const positiveReview = conclusive && !blockers.length;
  const expandedConclusion = priorities.includes('P2') || (clearSecurity && review.security_concerns.trim() !== 'No');
  const files = [];
  const readFiles = async () => {
    try {
      for await (const file of pages(github, `${prPath}/files`, 'Cannot read PR files')) files.push(file);
      return true;
    } catch {
      files.length = 0;
      console.log('::warning::Unable to read complete PR files for inline comments or approval coverage.');
      return false;
    }
  };
  const approvalScope = checkApprovals && ref === 'main';
  const fileListRead = approvalScope ? await readFiles() : false;
  const completeFiles = fileListRead && hasCompleteReviewFiles(files, pr.changed_files);
  const sensitiveRule = fileListRead && matchesSensitivePathGuard(files);
  if (sensitiveRule) diagnostic.reasons.add('sensitive_path_guard:' + sensitiveRule);
  if (approvalScope && !completeFiles) diagnostic.reasons.add('coverage_unverified:file_list');
  const favorable = ref === 'main' && (positiveReview || inconclusiveSecurity) &&
    !sensitiveRule && (expandedApprovalEnabled || !expandedConclusion);
  const approvalCoverageScope = approvalScope && Boolean(context) && !pr.draft && conclusive && !sensitiveRule && completeFiles;
  if (approvalScope && !context) diagnostic.reasons.add('coverage_unverified:context');
  const eligible = approvalCoverageScope && canCreateApproval && favorable;
  if (!nativeReview) diagnostic.reasons.add('no_native_review');
  if (env.PR_AGENT_APPROVAL_CONFIGURED !== 'true') diagnostic.reasons.add('app_not_configured');
  else if (nativeReview && !checkApprovals) diagnostic.reasons.add('invalid_pr_author');
  if (env.PR_AGENT_AUTO_APPROVE !== 'true') diagnostic.reasons.add('auto_approve_disabled');
  if (pr.draft) diagnostic.reasons.add('draft_pr');
  if (ref !== 'main') diagnostic.reasons.add('non_main_base');
  if (!validId(pr.changed_files)) diagnostic.reasons.add('coverage_unverified:file_count');
  if (deltaFiles && !context.approvalBaseline) {
    diagnostic.reasons.add(context.baselineBase !== base ? 'baseline_base_changed' : 'approval_baseline_unverified');
  }
  if (!positiveReview) {
    if (blockers.length) diagnostic.reasons.add('has_p0_p1');
    if (p2ThresholdReached) diagnostic.reasons.add('p2_threshold_reached');
    if (issues.length >= reviewFindingLimit) diagnostic.reasons.add('finding_limit_reached');
    if (!clearSecurity) diagnostic.reasons.add(securityUnverified ? 'security_concerns_unverified' : 'security_concerns_flagged');
    diagnostic.reasons.add('review_not_eligible');
  }

  let previousReviews;
  const sameRevisionIncremental = (previous) => {
    if (previous?.state !== 'APPROVED' || previous.user?.type !== 'Bot' || !isIncrementalApproval(previous)) return false;
    const receipt = readApprovalReceipt(previous, prNumber);
    return receipt?.head === head && receipt.base === base && receipt.baseRef === ref;
  };

  async function emitApprovalRevision(allowApproval, { withdrawForThreads = false, expanded = false } = {}) {
    if (!checkApprovals) return 'no-work';
    if (!allowApproval) {
      try {
        previousReviews ??= await listReviews(github, prPath);
        if (!previousReviews.some((previous) =>
          withdrawForThreads ? sameRevisionIncremental(previous) :
            previous?.state === 'APPROVED' && previous.user?.type === 'Bot' && readApprovalReceipt(previous, prNumber))) {
          return 'no-work';
        }
      } catch {
        console.log('::warning::Unable to list older automatic approvals; the approval job will retry reconciliation.');
      }
    }
    if (!await currentRevision()) return 'revision-changed';
    const revision = {
      prNumber, head, base, baseRef: ref, allowApproval,
      runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT,
      ...(allowApproval ? { mode: context.mode, invocation: context.invocation } : {}),
      ...(allowApproval && expanded ? { expanded: true } : {}),
      ...(withdrawForThreads ? { withdrawal: 'incremental_threads' } : {}),
      ...(!allowApproval && env.PR_AGENT_COVERAGE_INVOCATION === 'retry' ? { invocation: 'retry' } : {}),
    };
    await appendFile(env.GITHUB_OUTPUT, `approval_revision=${JSON.stringify(revision)}\n`);
    diagnostic.status = allowApproval ? 'queued' : 'withdrawal_queued';
    if (!allowApproval && !withdrawForThreads && ref === 'main') {
      try {
        await recordWorkflowWithdrawal(github, revision, previousReviews);
      } catch {
        console.log('::warning::Unable to persist the withdrawal decision; the approval job will attempt it directly.');
        return 'withdrawal-unrecorded';
      }
    }
    return 'emitted';
  }

  if (automatic || context) {
    if (!Number.isFinite(started)) throw new Error('Invalid PR-Agent run start time');
    try {
      if (!await hasFreshReviewPublications(github, prNumber, { automatic, started, context })) {
        throw new Error('PR-Agent summary and review were not both refreshed for this run');
      }
    } catch (error) {
      diagnostic.reasons.add('publication_unverified');
      if (favorable) throw error;
      const withdrawal = await emitApprovalRevision(false);
      if (withdrawal === 'no-work') throw error;
      if (withdrawal !== 'revision-changed') {
        console.log('::warning::Unable to verify refreshed PR-Agent comments; continuing with automatic approval withdrawal.');
        await appendFile(env.GITHUB_OUTPUT, 'publication_failed=true\n');
      }
      return;
    }
    if (!await currentRevision()) return;
  }

  // Options on a manual review are handled by the pinned upstream runner.
  let confirmBaseline = false;
  let confirmApprovalCoverage = false;
  let evidenceReplyReady = false;
  let threadReason;
  let expanded = Boolean(deltaFiles) || expandedConclusion;
  let inlineCommentStatus = 'complete';
  if (nativeReview) {
    const coverage = (approvalCoverageScope || context) && await readReviewCoverage(env.PR_AGENT_COVERAGE_PATH);
    const reader = github.withSignal(AbortSignal.timeout(12_000));
    const threads = (approvalScope || context?.threads) ? await readReviewThreads(reader, { prNumber, head }).catch(() => null) : null;
    if (approvalCoverageScope && threads === null) diagnostic.reasons.add('threads_unverified');
    if (!fileListRead && (blockers.length || (coverage && !deltaFiles)) && !await readFiles() && blockers.length) {
      inlineCommentStatus = 'incomplete';
    }
    const coverageDiagnostic = reviewCoverageDiagnostic(coverage, {
      runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, invocation: env.PR_AGENT_COVERAGE_INVOCATION,
    });
    if (coverageDiagnostic) diagnostic.reasons.add('coverage_unverified:' + coverageDiagnostic);
    const textCovered = Boolean(coverage) && verifyReviewCoverage(coverage, {
        repository: github.repository, prNumber, head, base, baseRef: ref, review, files,
        ...(deltaFiles ? { files: deltaFiles, changedFileCount: deltaFiles.length, previousHead: context.previousHead }
          : { changedFileCount: pr.changed_files }),
        runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, invocation: env.PR_AGENT_COVERAGE_INVOCATION,
    });
    const { comments, unanchored } = planReviewComments({ issues: blockers, files, head, base,
      previousHead: context?.previousHead, deltaFiles, threads: threads ?? [] });
    if (comments.length) {
      inlineCommentStatus = await publishReviewComments(github, prPath, head, comments, currentRevision);
      if (inlineCommentStatus === 'revision-changed') return;
    }
    const modeReader = github.withSignal(AbortSignal.timeout(12_000));
    const scopeCovered = textCovered && (!deltaFiles ||
      Boolean(await verifyGitHubReviewFileModes(modeReader, `/compare/${context.previousHead}...${head}`, deltaFiles, {
        base: context.previousHead, head, previousHead: context.previousHead, excludedFiles: coverage.excludedFiles,
      }).catch(() => undefined)));
    let verifiedCoverage;
    if (scopeCovered && (!deltaFiles || (approvalCoverageScope && context.approvalBaseline))) {
      verifiedCoverage = await verifyGitHubReviewFileModes(modeReader, prPath, files, {
        base, head, excludedFiles: deltaFiles ? undefined : coverage.excludedFiles,
      }).catch(() => undefined);
    }
    expanded ||= verifiedCoverage?.expanded === true;
    if (approvalScope && expanded && !expandedApprovalEnabled) diagnostic.reasons.add('expanded_approval_disabled');
    if (eligible && (!deltaFiles || context.approvalBaseline) && !verifiedCoverage && !coverageDiagnostic) {
      const detail = !coverage ? 'missing' : textCovered ? 'file_modes' : 'file_rows';
      diagnostic.reasons.add('coverage_unverified:' + detail);
    }
    const historicalBlockers = threads && openBlockers(threads);
    const verifiedHistory = Boolean(historicalBlockers && (
      !context || (Array.isArray(context.threads) &&
        isDeepStrictEqual(historicalBlockers, openBlockers(context.threads)) &&
        (!deltaFiles || hasHistoricalReviewEvidence(review.history_recheck, historicalBlockers)))
    ));
    const publishedBlockers = unanchored === 0 && inlineCommentStatus === 'complete';
    confirmBaseline = Boolean(context && (deltaFiles ? scopeCovered : verifiedCoverage) && verifiedHistory &&
      Array.isArray(review.key_issues_to_review) && priorities.every(Boolean) && issues.length < reviewFindingLimit &&
      publishedBlockers && clearSecurity &&
      (recommendation === 'no_concerns_found' || (recommendation === 'changes_required' && blockers.length > 0)));
    evidenceReplyReady = Boolean(confirmBaseline && deltaFiles && !coverage.excludedFiles.length && historicalBlockers.length);
    if (approvalCoverageScope && threads && !verifiedHistory) diagnostic.reasons.add('historical_evidence_unverified');
    if (approvalCoverageScope && !publishedBlockers) diagnostic.reasons.add('blocker_publication_unverified');
    confirmApprovalCoverage = approvalCoverageScope && (expandedApprovalEnabled || !expanded) &&
      verifiedCoverage && verifiedHistory && publishedBlockers &&
      (!deltaFiles || (confirmBaseline && context.approvalBaseline));
    if (approvalScope && favorable && !deltaFiles && threads?.some(({ priority }) => priority === 'P0' || priority === 'P1')) {
      previousReviews = await listReviews(github, prPath).catch(() => undefined);
    }
    if (approvalScope && (deltaFiles || previousReviews?.some(sameRevisionIncremental))) {
      threadReason = await approvalThreadReason(github.withSignal(AbortSignal.timeout(12_000)), threads);
      if (threadReason) diagnostic.reasons.add(threadReason);
    }
  }
  let publicationFailed = inlineCommentStatus === 'incomplete';
  if (publicationFailed) diagnostic.reasons.add('publication_unverified');
  const withdrawForThreads = favorable && isConfirmedThreadFailure(threadReason);
  if (!favorable || withdrawForThreads || (eligible && confirmApprovalCoverage && !threadReason && !publicationFailed)) {
    const status = await emitApprovalRevision(favorable && !withdrawForThreads, { withdrawForThreads, expanded });
    if (status === 'revision-changed') return;
    publicationFailed ||= status === 'withdrawal-unrecorded';
  } else if (eligible && !await currentRevision()) {
    return;
  }
  if (publicationFailed) {
    await appendFile(env.GITHUB_OUTPUT, 'publication_failed=true\n');
  } else {
    if (confirmBaseline || confirmApprovalCoverage) {
      if (!await currentRevision()) return;
      if (confirmBaseline) {
        const key = baselineKey(context);
        await appendFile(env.GITHUB_OUTPUT, `baseline_key=${key}\n`);
        if (evidenceReplyReady) await appendFile(env.GITHUB_OUTPUT, `evidence_reply_key=${key}\n`);
      }
      if (confirmApprovalCoverage) {
        const key = baselineKey(context);
        await appendFile(env.GITHUB_OUTPUT, `approval_baseline_key=${key}\n`);
      }
    }
    if (automatic) await appendFile(env.GITHUB_OUTPUT, `review_key=${revisionKey(base, ref)}\n`);
  }
}

function evidenceReplyBody(evidence, marker) {
  const text = evidence.trim().replace(/\s+/gu, ' ').slice(0, 400).toWellFormed()
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('@', '&#64;');
  return `模型发现修复证据，待维护者确认。\n\n<pre><code>${text}</code></pre>\n\n${marker}`;
}

async function publishReviewEvidence(github, env, scope) {
  if (env.PR_AGENT_EVIDENCE_REPLIES !== 'true' || !usesNativeReview(scope) ||
      !env.REVIEW_EVIDENCE_KEY || !env.PR_AGENT_REVIEW_CONTEXT_PATH) return;
  const revision = contextRevision(github, env, scope.prNumber, env.REVIEWED_HEAD, env.REVIEWED_BASE, env.REVIEWED_BASE_REF);
  const context = await readContext(env.PR_AGENT_REVIEW_CONTEXT_PATH, revision);
  if (context.mode !== 'incremental' || baselineKey(context) !== env.REVIEW_EVIDENCE_KEY) return;
  const { history_recheck: rechecks } = JSON.parse(env.REVIEW_RESULT);
  const pending = openBlockers(context.threads);
  if (!Array.isArray(rechecks) || !hasHistoricalReviewEvidence(rechecks, pending)) return;
  const evidence = new Map(rechecks.filter((item) =>
    item?.status === 'fix_evidence_found' && pending.some((thread) => thread.id === item.thread_id)).map((item) => [item.thread_id, item.evidence]));
  if (!evidence.size) return;

  const reader = github.withSignal(AbortSignal.timeout(25_000));
  const pull = `/pulls/${context.prNumber}`;
  const commentPath = pull + '/comments';
  const observed = new Map();
  const fromReviewBot = (comment) => validId(comment?.id) && isActionsBot(comment.user);
  async function readExistingReplies() {
    for await (const comment of pages(reader, commentPath, 'Cannot read PR evidence replies')) {
      const root = comment?.in_reply_to_id;
      if (!evidence.has(root) || !fromReviewBot(comment) || typeof comment.body !== 'string') continue;
      if (!observed.has(root)) observed.set(root, new Set());
      observed.get(root).add(comment.body.trimEnd().split('\n').at(-1));
    }
  }
  await readExistingReplies();
  for (const [id, text] of evidence) {
    const key = createHash('sha256').update(JSON.stringify([context.prNumber, context.head, context.base, context.baseRef, id])).digest('hex');
    const marker = `<!-- heluo-forge-pr-agent-fix-evidence:v1 ${key} -->`;
    if (observed.get(id)?.has(marker)) continue;
    const threads = await readReviewThreads(reader, context);
    if (!openBlockers(threads).some((thread) => thread.id === id)) continue;
    if (!await isCurrent(reader, github.repository, pull, context.prNumber, context)) return;
    const body = evidenceReplyBody(text, marker);
    try {
      const response = await reader.post(`${commentPath}/${id}/replies`, { body });
      if (fromReviewBot(response) && response.in_reply_to_id === id && response.body === body) continue;
    } catch {
      // An accepted reply can lose its response. Recover from the PR before attempting any further writes.
    }
    await readExistingReplies();
    if (!observed.get(id)?.has(marker)) console.log('::warning::reply_unverified');
  }
}

function approvalCredential(env) {
  const appSlug = env.PR_AGENT_APPROVAL_EXPECTED_APP_SLUG;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(appSlug ?? '') || appSlug === 'github-actions') {
    throw new Error('Invalid expected approval GitHub App slug');
  }
  if (env.PR_AGENT_APPROVAL_APP_SLUG !== appSlug) {
    throw new Error('Approval GitHub App does not match the expected App');
  }
  if (!env.PR_AGENT_APPROVAL_TOKEN) throw new Error('Missing approval GitHub App installation token');
  return { approver: githubClient(env, env.PR_AGENT_APPROVAL_TOKEN), appSlug };
}

async function approve(github, env, scope, diagnostic) {
  if (env.GITHUB_REF !== 'refs/heads/main' || !usesNativeReview(scope) || !env.APPROVAL_REVISION) {
    diagnostic.reasons.add('no_approval_decision');
    return;
  }
  const revision = JSON.parse(env.APPROVAL_REVISION);
  if (revision?.invocation === 'retry') diagnostic.invocation = 'retry';
  if (revision?.prNumber !== scope.prNumber || (scope.automatic && revision.head !== scope.head) ||
      !isSha(revision.head) || !isSha(revision.base) || !isBranch(revision.baseRef) ||
      typeof revision.allowApproval !== 'boolean' || (revision.withdrawal !== undefined &&
        (revision.allowApproval || revision.withdrawal !== 'incremental_threads'))) {
    throw new Error('Invalid PR revision for approval');
  }
  if (revision.allowApproval && env.PR_AGENT_AUTO_APPROVE !== 'true') {
    diagnostic.reasons.add('auto_approve_disabled');
    return;
  }
  // GitHub can rerun this job using successful dependencies from a previous attempt.
  if (revision.runId !== env.GITHUB_RUN_ID || revision.runAttempt !== env.GITHUB_RUN_ATTEMPT ||
      !/^[1-9][0-9]*$/u.test(env.GITHUB_RUN_ATTEMPT ?? '')) {
    diagnostic.reasons.add('stale_approval_decision');
    if (!revision.allowApproval) throw new Error('An automatic approval withdrawal needs a fresh review. Re-run all jobs to complete it.');
    console.log('Skipping automatic approval without a review from this workflow attempt.');
    return;
  }
  if (revision.allowApproval && (!['full', 'incremental'].includes(revision.mode) ||
      !['initial', 'retry'].includes(revision.invocation) || (revision.expanded !== undefined && revision.expanded !== true))) {
    throw new Error('Invalid approval coverage selection');
  }
  if (revision.allowApproval && (revision.mode === 'incremental' || revision.expanded) &&
      env.PR_AGENT_EXPANDED_APPROVAL !== 'true') {
    diagnostic.reasons.add('expanded_approval_disabled');
    return;
  }
  const credential = approvalCredential(env);
  if (revision.allowApproval && !await hasConfirmedApprovalCoverage(github, revision).catch(() => false)) {
    diagnostic.reasons.add('approval_baseline_unverified');
    return;
  }
  const status = await publishApproval({
    github, ...credential, revision, humanOwners: env.PR_AGENT_HUMAN_CODEOWNERS,
    runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, allowApproval: revision.allowApproval,
  });
  diagnostic.status = status;
  if (status.endsWith('-protection')) diagnostic.reasons.add('protection_policy_mismatch');
  if (status.endsWith('-changes-requested')) diagnostic.reasons.add('changes_requested');
  if (status.endsWith('-stale')) diagnostic.reasons.add('revision_changed');
  if (status === 'skipped-threads-unverified') diagnostic.reasons.add('threads_unverified');
  if (status === 'skipped-open-blockers-remaining') diagnostic.reasons.add('open_blockers_remaining');
  if (status === 'skipped-thread-resolver-unauthorized') diagnostic.reasons.add('thread_resolver_unauthorized');
  if (status === 'dismissed-threads') diagnostic.reasons.add('thread_verification_changed');
  console.log(`GitHub approval for PR #${scope.prNumber}: ${status}`);
}

const env = process.env;
const github = githubClient(env);
const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
const scope = eventScope(event, env.GITHUB_EVENT_NAME, github, env.PR_AGENT_PAUSE_COMMANDS === 'true');
const action = process.argv[2];
const cleanup = env.GITHUB_EVENT_NAME === 'schedule' ||
  (event.repository?.full_name === github.repository &&
   ((env.GITHUB_EVENT_NAME === 'push' && event.ref === env.GITHUB_REF && event.deleted === false) ||
    (env.GITHUB_EVENT_NAME === 'branch_protection_rule' && ['created', 'edited', 'deleted'].includes(event.action))));
if (scope) {
  if (action === 'capture') await capture(github, env, scope, event);
  else if (action === 'validate') await withApprovalDiagnostics(env, 'Validate', (diagnostic) =>
    validateReview(github, env, scope, diagnostic));
  else if (action === 'reply') await publishReviewEvidence(github, env, scope).catch(() =>
    console.log('::warning::reply_unverified'));
  else if (action === 'approve') await withApprovalDiagnostics(env, 'Approve', (diagnostic) =>
    approve(github, env, scope, diagnostic));
  else throw new Error('Unknown PR-Agent workflow command');
} else if (action === 'approve' && env.GITHUB_REF === 'refs/heads/main' && cleanup) {
  await withApprovalDiagnostics(env, 'Approve', async (diagnostic) => {
    const dismissed = await reconcileMainApprovals({
      github, ...approvalCredential(env), humanOwners: env.PR_AGENT_HUMAN_CODEOWNERS,
    });
    diagnostic.status = 'cleanup_complete';
    const trigger = { push: 'main changed', branch_protection_rule: 'branch protection changed', schedule: 'a scheduled check' };
    console.log(`Dismissed ${dismissed} stale Luoshen approval(s) after ${trigger[env.GITHUB_EVENT_NAME]}.`);
  });
}
