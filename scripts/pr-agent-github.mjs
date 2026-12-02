import { setTimeout as delay } from 'node:timers/promises';

const sha = /^[a-f0-9]{40}$/u;
const transientNetworkCodes = new Set(['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN']);

export async function readWithRetry(read, retryDelays, signal) {
  for (const delayMs of retryDelays) {
    try {
      return await read();
    } catch (error) {
      const networkFailure = error instanceof TypeError && transientNetworkCodes.has(error.cause?.code);
      const serverFailure = error.status >= 500 && error.status < 600;
      if (error.retryDeferred || (!networkFailure && error.name !== 'TimeoutError' && !serverFailure)) throw error;
      await delay(delayMs, undefined, { signal });
    }
  }
  return read();
}

export function validId(id) {
  return Number.isSafeInteger(id) && id > 0;
}

export function isSha(value) {
  return typeof value === 'string' && sha.test(value);
}

export function isBranch(ref) {
  return typeof ref === 'string' && ref.length > 0 &&
    !/[\u0000-\u0020\u007f~^:?*\[\\]|\.\.|@\{/u.test(ref) && !ref.endsWith('.') &&
    ref.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock'));
}

export function sameUser(left, right) {
  return validId(left?.id) && left.id === right?.id && left.login === right.login &&
    left.type === 'User' && right.type === 'User' && /^[a-zA-Z0-9_-]+$/u.test(left.login ?? '');
}

export async function hasCurrentCommandComment(github, prNumber, event) {
  const comment = event?.comment;
  if (event?.action !== 'created' || event.repository?.full_name !== github.repository ||
      event.issue?.number !== prNumber || !event.issue?.pull_request ||
      !validId(comment?.id) || !sameUser(event.sender, comment.user)) return false;
  const current = await github.get(`/issues/comments/${comment.id}`);
  if (current?.id !== comment.id || current.body !== comment.body ||
      !sameUser(current.user, event.sender) || typeof current.issue_url !== 'string') return false;
  try {
    return new URL(current.issue_url).pathname.endsWith(`/repos/${github.repository}/issues/${prNumber}`);
  } catch {
    return false;
  }
}

export async function* pages(github, path, label) {
  const separator = path.includes('?') ? '&' : '?';
  for (let page = 1; page <= 100; page++) {
    const rows = await github.get(`${path}${separator}per_page=100&page=${page}`, label);
    if (!Array.isArray(rows)) throw new Error(`Invalid ${label.toLowerCase()} response`);
    yield* rows;
    if (rows.length < 100) return;
  }
  throw new Error(`${label} exceeds the pagination limit`);
}

export async function listReviews(github, pull) {
  const reviews = [];
  for await (const review of pages(github, `${pull}/reviews`, 'Pull request review list')) reviews.push(review);
  return reviews;
}

export async function readPull(github, pull, prNumber) {
  const pr = await github.get(pull);
  if (pr?.number !== prNumber || !['open', 'closed'].includes(pr.state) || typeof pr.draft !== 'boolean' ||
      !isSha(pr.head?.sha) || !isBranch(pr.base?.ref) ||
      ![pr.head.repo, pr.base.repo].every((repo) => repo === null || typeof repo?.full_name === 'string')) {
    throw new Error('Invalid pull request revision response');
  }
  return pr;
}

function matchesPull(pr, repository, revision, allowDraft) {
  return pr.state === 'open' && (allowDraft || !pr.draft) &&
    pr.head.repo?.full_name === repository && pr.base.repo?.full_name === repository &&
    pr.head.sha === revision.head && pr.base.ref === revision.baseRef;
}

export async function targetTip(github, ref, label) {
  const reference = await github.get(`/git/ref/heads/${encodeURIComponent(ref)}`, label);
  if (reference?.ref !== `refs/heads/${ref}` || reference.object?.type !== 'commit' ||
      !isSha(reference.object.sha)) throw new Error('Invalid target branch revision');
  return reference.object.sha;
}

export async function isCurrent(github, repository, pull, prNumber, revision, { observed, allowDraft = false } = {}) {
  const first = observed ?? await readPull(github, pull, prNumber);
  if (!matchesPull(first, repository, revision, allowDraft)) return false;
  let base;
  let readError;
  try {
    base = await targetTip(github, revision.baseRef);
  } catch (error) {
    readError = error;
  }
  // A retarget can remove the first ref. The second PR read distinguishes it from a ref API failure.
  const latest = await readPull(github, pull, prNumber);
  if (!matchesPull(latest, repository, revision, allowDraft)) return false;
  if (readError) throw readError;
  return base === revision.base && await targetTip(github, revision.baseRef) === revision.base;
}
