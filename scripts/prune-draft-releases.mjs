#!/usr/bin/env node
/**
 * Draft Release retention (CORP-DSH-PLAN-026 §4.0).
 *
 * Every `v*` tag leaves a draft Release behind, and drafts keep every asset they
 * ever received. Left alone, the repository accumulates superseded previews: on
 * 2026-11-30 thirteen drafts held 8.05 GiB, of which only the newest mattered.
 * This tool keeps the newest N drafts and removes the rest.
 *
 * Fail-closed rules:
 *
 *   - Published Releases are never candidates and never deleted, whatever
 *     `--keep` says: a published Release is a product, not a preview.
 *   - Only drafts are deleted, and the draft flag is read again immediately
 *     before each delete (`RELEASE_NOT_DRAFT`): a draft published in the
 *     meantime is left alone.
 *   - Deletion is opt-in. Without `--apply` the run prints what it would remove
 *     and sends no write request at all.
 *   - A delete whose answer never arrived is reported as unknown, not as "not
 *     deleted": the server may have carried it out.
 *   - A 403 carrying `Retry-After`, an exhausted quota, or rate-limit wording is a
 *     throttle, not a refusal: the run stops instead of deleting on into the
 *     cool-down.
 *   - The receipt carries ids, tags and asset names — never the release notes.
 *   - The plan covers what a draft says as well as what it holds: `name` and
 *     `body` enter the fingerprint as a digest (never the text itself), so notes
 *     rewritten after the preview make the plan stale instead of being deleted.
 *   - A draft that carries `<tag>-corp.N` (N > 1) is kept: it is the only record
 *     of the build number its tag was delivered with, and
 *     `check-private-build-number.mjs` reads it to refuse a lower one. Deleting
 *     it would let a rebuild roll the version back. `--prune-numbered` overrides
 *     that, per run and on purpose.
 *   - `--keep` is a positive integer; `--keep 0` would delete the newest draft
 *     too, so it is refused (`BAD_ARGUMENT`).
 *   - The token comes from GH_TOKEN only. It is never a parameter and appears in
 *     no message, receipt or log line: a value that cannot be one header value is
 *     refused before any request, and an unexpected failure is reported by class
 *     name only, because Node quotes the offending header value.
 *
 * Order of the reads: per candidate the kept set is re-read first and the
 * candidate itself last, so a publication during the kept reads is still seen.
 * After any deletion the listing is read once more: a Release that disappeared
 * from a page already read can hide the next draft, and the run reports that it
 * needs a new preview instead of deleting from a stale plan.
 * Both fields are checked (`draft` and `published_at`).
 *
 * Residual window: the REST API has no conditional delete (no If-Match on
 * `DELETE /releases/{id}`), so a Release published between that last read and the
 * request is deleted like a draft. No client can close the last instant; closing
 * it needs the publish and the prune to share a lock. That is why deletion is
 * opt-in per run and a dry run is the default.
 *
 * 用法：
 *   GH_TOKEN=<token> node scripts/prune-draft-releases.mjs [--keep 5] \
 *     [--repo <owner/name>] [--prune-numbered] [--json]
 *   GH_TOKEN=<token> node scripts/prune-draft-releases.mjs --apply \
 *     --expect-plan <fingerprint> [same options as the preview, e.g. --keep 5 \
 *     --repo <owner/name> --prune-numbered]
 *
 * Without `--apply` this is a dry run: it lists the drafts that would be deleted,
 * prints the plan fingerprint and exits 0. `--apply` needs that fingerprint and
 * deletes the drafts listed by the run that printed it, together with their
 * assets; the tags stay.
 */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { GITHUB_API } from './upload-draft-release.mjs';
import { stableJson } from './lib/release-support.mjs';

export class RetentionError extends Error {
  constructor(code, message, { throttled = false } = {}) {
    super(message);
    this.name = 'RetentionError';
    this.code = code;
    // A read that hit the limit is a throttle like any other: the run must not go
    // on to spend requests in the cool-down.
    this.throttled = throttled === true;
  }
}

const fail = (code, message, extra) => {
  throw new RetentionError(code, message, extra);
};

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
// A token is one header value. Anything with whitespace or a control character
// cannot be sent, and the failure Node raises for it quotes the value.
const TOKEN = /^[A-Za-z0-9_.-]+$/u;
const SAFE_TEXT = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/gu, ' ');

export function parseArguments(argv) {
  const options = { keep: 5, repo: undefined, expectPlan: undefined, apply: false, pruneNumbered: false, json: false };
  const valued = new Map([
    ['--keep', 'keep'],
    ['--repo', 'repo'],
    ['--expect-plan', 'expectPlan'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (valued.has(argument)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${argument} requires a value`);
      options[valued.get(argument)] = value;
      index += 1;
      continue;
    }
    if (argument === '--apply') {
      options.apply = true;
      continue;
    }
    if (argument === '--prune-numbered') {
      options.pruneNumbered = true;
      continue;
    }
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    // Never echo the argument: a token pasted as an argument (or as `--token=…`)
    // would then sit in the terminal and in the CI log. Only the option's own
    // name is safe to repeat, and a value passed positionally is not.
    const name = /^--[A-Za-z][A-Za-z0-9-]*/u.exec(argument)?.[0];
    fail('BAD_ARGUMENT', name === undefined
      ? 'unexpected positional argument (the value is not echoed: it may be a credential)'
      : `unknown option ${name} (the value is not echoed: it may be a credential)`);
  }
  const rawKeep = String(options.keep).trim();
  if (!/^\d+$/u.test(rawKeep)) fail('BAD_ARGUMENT', '--keep must be a whole number');
  options.keep = Number(rawKeep);
  if (!Number.isSafeInteger(options.keep)) fail('BAD_ARGUMENT', '--keep is too large');
  if (options.keep < 1) fail('BAD_ARGUMENT', '--keep must be at least 1: the newest draft is never removed');
  if (options.repo !== undefined && !REPO.test(options.repo)) fail('BAD_ARGUMENT', '--repo must look like owner/name');
  return options;
}

/**
 * Drafts newest first: the N that stay, and the rest. Published Releases are in
 * neither list.
 *
 * Listed pages can repeat an entry: a Release created while the pages are being
 * read shifts everything by one, so the last item of one page can appear again at
 * the top of the next. Without deduplicating, one draft could be both kept and
 * removed — and the removal wins.
 */
/**
 * What the operator confirmed. A dry run prints it; `--apply` refuses to run
 * against a plan the operator has not seen, because a draft created in between
 * can move a kept draft into the delete set.
 *
 * @param {{repo: string, keep: number, removed: Array}} plan
 * @returns {string}
 */
export function planFingerprint(plan) {
  const candidates = (plan?.removed ?? [])
    .map((release) => ({ id: release.id, tag: release.tag_name, assets: assetSignature(release.assets), meta: metaSignature(release) }))
    .sort((left, right) => left.id - right.id);
  return createHash('sha256').update(stableJson({ repo: plan?.repo ?? '', keep: plan?.keep ?? 0, candidates })).digest('hex');
}

/**
 * Whether a Release is a draft, by the same rule the pre-delete check applies.
 * `draft: true` with a `published_at` is a contradiction the API can return; the
 * stricter answer keeps such an entry from taking a keep slot.
 *
 * @param {{draft?: boolean, published_at?: string|null}} release
 * @returns {boolean}
 */
export function isDraft(release) {
  return release?.draft === true && (release?.published_at === null || release?.published_at === undefined);
}

export function splitDrafts(releases, keep, { pruneNumbered = false } = {}) {
  const unique = new Map();
  for (const release of releases) {
    if (isDraft(release) && !unique.has(release.id)) unique.set(release.id, release);
  }
  const drafts = [...unique.values()].sort((left, right) => (String(right.created_at) > String(left.created_at) ? 1 : String(right.created_at) < String(left.created_at) ? -1 : 0));
  const older = drafts.slice(keep);
  // The draft is the only record of the build number its tag was delivered with:
  // `check-private-build-number.mjs` reads it to refuse a lower one. Deleting a
  // draft that carries `<tag>-corp.N` (N > 1) would erase that floor and let a
  // rebuild roll the version back, so those drafts stay unless asked for.
  const preserved = [];
  const removed = [];
  for (const release of older) {
    if (pruneNumbered || buildNumberInRelease(release) <= 1) removed.push(release);
    else preserved.push(release);
  }
  return { kept: drafts.slice(0, keep), removed, preserved };
}

/**
 * The highest `-corp.<n>` any asset of the draft carries, or 0.
 * @param {{assets?: Array<{name?: string}>}} release
 * @returns {number}
 */
export function buildNumberInRelease(release) {
  let highest = 0;
  for (const asset of Array.isArray(release?.assets) ? release.assets : []) {
    for (const match of String(asset?.name ?? '').matchAll(/-corp\.(\d+)\./gu)) {
      const value = Number(match[1]);
      if (Number.isSafeInteger(value) && value > highest) highest = value;
    }
  }
  return highest;
}

/**
 * The fields a receipt may carry about a draft. `name` and `body` are the
 * maintainer's words: they take part in the fingerprint as a digest, but the
 * receipt is not a place to republish them.
 *
 * @param {{id: number, tag_name?: string, created_at?: string, draft?: boolean, published_at?: string|null, assets?: Array<{id?: number, name?: string, size?: number}>}} release
 * @returns {object}
 */
export function redactRelease(release) {
  return {
    id: release?.id,
    tag_name: release?.tag_name,
    created_at: release?.created_at,
    draft: release?.draft === true,
    published_at: release?.published_at ?? null,
    assets: (Array.isArray(release?.assets) ? release.assets : []).map((asset) => ({ id: asset?.id, name: asset?.name, size: asset?.size })),
  };
}

/**
 * Whether a failed call is a throttle rather than a refusal: GitHub answers the
 * secondary rate limit with 403 (and the primary one with 429), usually with a
 * `Retry-After` or an exhausted quota header, and says so in the message.
 *
 * @param {{status: number, data?: unknown, retryAfter?: string|null, remaining?: string|null}} result
 * @returns {boolean}
 */
export function isThrottled(result) {
  if (result?.status === 429) return true;
  if (result?.status !== 403) return false;
  if (result.retryAfter !== null && result.retryAfter !== undefined) return true;
  if (result.remaining === '0') return true;
  const message = typeof result.data?.message === 'string' ? result.data.message : '';
  return /rate limit|abuse detection/iu.test(message);
}

/**
 * What a draft carried when the plan was made. A build that re-runs the same tag
 * uploads a new employee package, or replaces one in place: the Release stays a
 * draft and `published_at` stays empty, so the asset set is the only signal that
 * the thing being deleted is no longer the thing that was planned.
 *
 * @param {Array<{id?: number, name?: string, size?: number}>} [assets]
 * @returns {string}
 */
/**
 * The editable metadata a draft carries, as a digest: an operator can rewrite the
 * release notes, repoint the target commit, or mark the draft as a prerelease
 * after the preview without touching the tag or the assets, and deleting then
 * throws that work away. The digest is what enters the fingerprint,
 * so the body itself is never echoed or stored in a receipt.
 *
 * @param {{name?: string, body?: string}} release
 * @returns {string}
 */
export function metaSignature(release) {
  // `target_commitish` decides which branch or commit the tag is created from when
  // the draft is published: repointing it is an edit like any other.
  return createHash('sha256')
    .update(`${release?.name ?? ''}\u0000${release?.body ?? ''}\u0000${release?.target_commitish ?? ''}\u0000${release?.prerelease === true ? 'pre' : ''}`)
    .digest('hex')
    .slice(0, 16);
}

export function assetSignature(assets) {
  return (Array.isArray(assets) ? assets : [])
    .map((asset) => `${asset?.id ?? ''}:${asset?.name ?? ''}:${asset?.size ?? ''}:${asset?.label ?? ''}`)
    .sort()
    .join('|');
}

function createClient({ token, repo, fetchImpl = globalThis.fetch, apiBase = GITHUB_API }) {
  const api = (path) => `${apiBase}/repos/${repo}${path}`;
  async function call(method, url) {
    const response = await fetchImpl(url, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'user-agent': 'heluo-forge-retention',
        'x-github-api-version': '2022-11-28',
      },
    });
    const headers = response.headers?.get;
    const header = (name) => (typeof headers === 'function' ? headers.call(response.headers, name) : undefined);
    // The status and the headers are known before the body is. A body that dies
    // mid-read must not take them with it: a 429 with `Retry-After` is still a
    // throttle even when the payload never arrives.
    let data;
    let bodyLost = false;
    try {
      const text = await response.text();
      try {
        data = text === '' ? undefined : JSON.parse(text);
      } catch {
        data = { message: SAFE_TEXT(text).slice(0, 200) };
      }
    } catch {
      bodyLost = true;
    }
    return { status: response.status, data, bodyLost, retryAfter: header('retry-after'), remaining: header('x-ratelimit-remaining') };
  }

  async function listReleases() {
    const all = [];
    for (let page = 1; page <= 100; page += 1) {
      const result = await call('GET', `${api('/releases')}?per_page=100&page=${page}`);
      if (isThrottled(result)) fail('RELEASE_LIST_FAILED', `listing Releases was throttled (HTTP ${result.status})`, { throttled: true });
      if (result.status !== 200) fail('RELEASE_LIST_FAILED', `listing Releases answered HTTP ${result.status}`);
      // A proxy error page arrives as 200 with HTML. Reading it as an empty page
      // would report "nothing to prune" and, on `--apply`, delete from a partial list.
      if (!Array.isArray(result.data)) fail('RELEASE_LIST_FAILED', 'listing Releases answered 200 without an array');
      const batch = result.data;
      all.push(...batch);
      if (batch.length < 100) break;
      if (page === 100) fail('RELEASE_LIST_FAILED', 'listing Releases did not finish within 100 pages');
    }
    return all;
  }

  async function getRelease(id) {
    const result = await call('GET', api(`/releases/${id}`));
    // A 200 with an unreadable body is a failed read: answering `undefined` would
    // be indistinguishable from 404 and would report the draft as gone.
    if (result.status === 200 && (result.bodyLost === true || result.data === undefined)) {
      fail('RELEASE_READ_FAILED', `reading Release ${id} returned 200 without a readable body`);
    }
    if (result.status === 200) {
      // A proxy error page arrives as 200 with HTML: without the fields every
      // caller reads, it is a failed read, not a Release that lost its draft flag.
      if (typeof result.data?.draft !== 'boolean') {
        fail('RELEASE_READ_FAILED', `reading Release ${id} answered 200 without a Release body`);
      }
      return result.data;
    }
    // 404 is the only answer that means "gone". A 429/503 must not be reported as
    // "the Release disappeared": that would hide the outage and skip the item.
    if (result.status === 404) return undefined;
    if (isThrottled(result)) fail('RELEASE_READ_FAILED', `reading Release ${id} was throttled (HTTP ${result.status})`, { throttled: true });
    // Same ambiguity as on the delete path: a 403 whose body never arrived cannot
    // be told from the secondary rate limit, so the run stops spending requests.
    if (result.status === 403 && result.bodyLost === true) {
      fail('RELEASE_READ_FAILED', `reading Release ${id} answered 403 with no readable body; it may have been a throttle`, { throttled: true });
    }
    fail('RELEASE_READ_FAILED', `reading Release ${id} answered HTTP ${result.status}`);
  }

  async function deleteRelease(id) {
    const result = await call('DELETE', api(`/releases/${id}`));
    // 204 means done; 403/404/422 mean the server refused. A gateway or server
    // error (504 after the delete already happened, 502, 5xx) means the outcome
    // is unknown, and calling that "refused" would misreport it as still there.
    if (result.status === 204) return 'deleted';
    // 403 is also how GitHub says "you are being throttled": deleting on into the
    // cool-down would extend it. `Retry-After`, an exhausted quota, or the wording
    // of the message separate that from a permission refusal.
    if (isThrottled(result)) return `throttled: HTTP ${result.status}${result.retryAfter === null || result.retryAfter === undefined ? '' : ` (retry after ${SAFE_TEXT(String(result.retryAfter))}s)`}`;
    // A 403 whose body never arrived cannot be told from the secondary rate limit:
    // the message that would say so is exactly what was lost.
    if (result.status === 403 && result.bodyLost === true) return `unknown: HTTP ${result.status} with no readable body; it may have been a throttle`;
    if ([403, 404, 422].includes(result.status)) return 'refused';
    return `unknown: HTTP ${result.status}`;
  }

  return { listReleases, getRelease, deleteRelease };
}

/**
 * The first kept entry that is no longer an untouched draft, or `undefined`.
 *
 * Re-read before every delete and before the first one: a kept draft published
 * while the plan is running makes the remaining drafts newer than the plan
 * assumed, so the delete set itself is wrong.
 */
async function stalePlan(client, kept) {
  for (const release of kept) {
    const current = await client.getRelease(release.id);
    if (current === undefined || current.draft !== true || current.published_at !== null && current.published_at !== undefined) return release;
  }
  return undefined;
}

/**
 * @param {{
 *   keep?: number, repo: string, apply?: boolean, token: string,
 *   fetchImpl?: typeof fetch, apiBase?: string,
 * }} input
 * @returns {Promise<{kept: Array, removed: Array, deleted: Array, failed: Array, totalBytes: number}>}
 */
export async function pruneDraftReleases(input) {
  if (typeof input?.token !== 'string' || input.token === '') fail('MISSING_TOKEN', 'GH_TOKEN is required to read and delete draft Releases');
  if (!TOKEN.test(input.token)) fail('MISSING_TOKEN', 'GH_TOKEN must be a single token without whitespace or control characters');
  if (typeof input?.repo !== 'string' || !REPO.test(input.repo)) fail('BAD_ARGUMENT', '--repo must look like owner/name');
  const keep = input.keep ?? 5;
  if (!Number.isInteger(keep) || keep < 1) fail('BAD_ARGUMENT', '--keep must be a positive integer');
  const client = createClient({ token: input.token, repo: input.repo, fetchImpl: input.fetchImpl, apiBase: input.apiBase });

  const releases = await client.listReleases();
  const { kept, removed, preserved } = splitDrafts(releases, keep, { pruneNumbered: input.pruneNumbered === true });
  const totalBytes = removed.reduce((sum, release) => sum + (Array.isArray(release.assets) ? release.assets.reduce((inner, asset) => inner + (asset.size ?? 0), 0) : 0), 0);
  const planned = new Map(removed.map((release) => [release.id, assetSignature(release.assets)]));
  const plannedMeta = new Map(removed.map((release) => [release.id, metaSignature(release)]));
  const fingerprint = planFingerprint({ repo: input.repo, keep, removed });
  const keptNumbers = preserved.map((release) => ({ id: release.id, tag: release.tag_name, build: buildNumberInRelease(release) }));
  // The receipt is a report, not a copy of the drafts: `name` and `body` are the
  // maintainer's text and must not travel with it.
  const receipt = {
    kept: kept.map(redactRelease),
    removed: removed.map(redactRelease),
    preserved: keptNumbers,
    fingerprint,
    deleted: [],
    failed: [],
    unknown: [],
    totalBytes,
  };
  if (input.apply !== true) return receipt;
  // The confirmation is the fingerprint: a new draft shifts the keep boundary, so
  // the set the operator approved is not the set this run would delete. Enforced
  // here rather than only in the CLI, so no entry point can skip it.
  if (input.expectPlan === undefined) {
    fail('BAD_ARGUMENT', 'apply requires expectPlan: pass the fingerprint the dry run printed');
  }
  if (input.expectPlan !== fingerprint) {
    fail('PLAN_CHANGED', 'the plan changed since the dry run: run the preview again and confirm the new fingerprint');
  }

  for (const release of removed) {
    try {
      // The plan is a snapshot and `keep` counts drafts: a kept draft that stops
      // being a draft promotes the next one into the kept set, so deleting the
      // planned remainder would delete a draft that now belongs to `keep`.
      // Checked before the target, because only the target's own read must be the
      // last one before the delete.
      const stale = await stalePlan(client, kept);
      if (stale !== undefined) {
        receipt.failed.push({ id: stale.id, tag: stale.tag_name, reason: 'a kept Release is no longer a draft; the plan is stale, nothing more was deleted' });
        break;
      }
      // Read again right before the delete: a draft published since the listing
      // is a product now, and this tool never removes a product.
      const current = await client.getRelease(release.id);
      if (current === undefined) {
        receipt.failed.push({ id: release.id, tag: release.tag_name, reason: 'not found any more' });
        continue;
      }
      // Both fields must say draft: `published_at` is set the moment a Release is
      // published, and a read that catches only one of them should stop the delete.
      if (!isDraft(current)) {
        receipt.failed.push({ id: release.id, tag: release.tag_name, reason: 'no longer a draft' });
        continue;
      }
      // A draft rebound to another tag is no longer the one that was planned: the
      // id still matches, the thing it points at does not.
      if (current.tag_name !== release.tag_name) {
        receipt.failed.push({ id: release.id, tag: release.tag_name, reason: `the draft is now bound to ${SAFE_TEXT(String(current.tag_name))}; the plan is stale` });
        receipt.aborted = true;
        break;
      }
      // The notes or the name were rewritten after the plan was made: the draft is
      // no longer the one the operator agreed to delete.
      if (metaSignature(current) !== plannedMeta.get(release.id)) {
        receipt.failed.push({ id: release.id, tag: release.tag_name, reason: 'the draft notes changed since the listing; the plan is stale, nothing more was deleted' });
        receipt.aborted = true;
        break;
      }
      // A build that ran for this tag meanwhile changed what the draft carries.
      // Deleting it would delete the delivery that just arrived.
      if (assetSignature(current.assets) !== planned.get(release.id)) {
        receipt.failed.push({ id: release.id, tag: release.tag_name, reason: 'the assets changed since the listing; the plan is stale, nothing more was deleted' });
        receipt.aborted = true;
        break;
      }
      let deleted;
      try {
        deleted = await client.deleteRelease(release.id);
      } catch (error) {
        // The request left the client, so the server may have deleted it anyway.
        // "Failed" would be a lie in the one direction that matters.
        receipt.unknown.push({ id: release.id, tag: release.tag_name, reason: `the request was sent but no answer arrived (${SAFE_TEXT(error?.name ?? 'Error')})` });
        receipt.aborted = true;
        break;
      }
      if (deleted === 'deleted') receipt.deleted.push({ id: release.id, tag: release.tag_name });
      else if (deleted === 'refused') receipt.failed.push({ id: release.id, tag: release.tag_name, reason: 'delete was refused' });
      else if (deleted.includes('it may have been a throttle')) {
        // Unknown and possibly throttled: stop, and do not spend the re-check.
        receipt.unknown.push({ id: release.id, tag: release.tag_name, reason: `the outcome is unknown (${deleted.replace('unknown: ', '')})` });
        receipt.aborted = true;
        receipt.throttled = true;
        break;
      } else if (deleted.startsWith('throttled')) {
        // Deleting on into the cool-down extends it, and the outcome of this one
        // is unknown: stop the run rather than retry.
        receipt.unknown.push({ id: release.id, tag: release.tag_name, reason: `the request was throttled; the outcome is unknown (${deleted.replace('throttled: ', '')})` });
        receipt.aborted = true;
        // The cool-down covers the whole token: the re-check must not spend a
        // request in it either.
        receipt.throttled = true;
        break;
      } else {
        receipt.unknown.push({ id: release.id, tag: release.tag_name, reason: `the outcome is unknown (${deleted})` });
        receipt.aborted = true;
        break;
      }
    } catch (error) {
      // A request that dies mid-run must not swallow the deletions already done:
      // the receipt is the record, so the failure joins it and the run ends.
      if (error instanceof RetentionError && error.throttled === true) receipt.throttled = true;
      const reason = error instanceof RetentionError
        ? `${error.code}: ${SAFE_TEXT(error.message)}`
        : `request failed (${SAFE_TEXT(error?.name ?? 'Error')})`;
      receipt.failed.push({ id: release.id, tag: release.tag_name, reason });
      receipt.aborted = true;
      break;
    }
  }
  // Deleting entries while paging can hide a draft: a Release that vanished from a
  // page already read pulls the next one forward, out of sight. The run is checked
  // against a fresh listing instead of deleting more on a guess.
  if (receipt.deleted.length > 0 && receipt.throttled !== true) {
    try {
      const after = splitDrafts(await client.listReleases(), keep, { pruneNumbered: input.pruneNumbered === true });
      if (after.removed.length > 0) {
        receipt.needsRePreview = { keep, stillDrafts: after.kept.length + after.removed.length + after.preserved.length, remaining: after.removed.map((release) => release.tag_name) };
      }
    } catch (error) {
      // The deletions already happened and are the record; a failing re-read must
      // not throw them away with the exception.
      receipt.recheckFailed = error instanceof RetentionError ? `${error.code}: ${SAFE_TEXT(error.message)}` : `request failed (${SAFE_TEXT(error?.name ?? 'Error')})`;
    }
  }
  return receipt;
}

/** A run that reported anything unresolved must not exit 0: a caller that checks only the code would read it as done. */
export const exitCodeFor = (receipt) => {
  if (Array.isArray(receipt?.unknown) && receipt.unknown.length > 0) return 1;
  if (Array.isArray(receipt?.failed) && receipt.failed.length > 0) return 1;
  if (receipt?.recheckFailed !== undefined) return 1;
  return receipt?.needsRePreview === undefined ? 0 : 1;
};

const MiB = (bytes) => `${(bytes / 1048576).toFixed(1)} MiB`;

/** @param {{argv?: string[], env?: NodeJS.ProcessEnv, stdout?: {write: Function}, fetchImpl?: typeof fetch, apiBase?: string}} [input] */
export async function runCli({ argv = process.argv.slice(2), env = process.env, stdout = process.stdout, fetchImpl, apiBase } = {}) {
  const options = parseArguments(argv);
  const repo = options.repo ?? env.GITHUB_REPOSITORY;
  if (repo === undefined) fail('BAD_ARGUMENT', '--repo or GITHUB_REPOSITORY is required');
  const token = env.GH_TOKEN;
  if (token === undefined || token === '') fail('MISSING_TOKEN', 'GH_TOKEN is required to read and delete draft Releases');
  if (!TOKEN.test(token)) fail('MISSING_TOKEN', 'GH_TOKEN must be a single token without whitespace or control characters');

  if (options.apply === true && options.expectPlan === undefined) {
    fail('BAD_ARGUMENT', '--apply requires --expect-plan <fingerprint printed by the dry run>');
  }
  const receipt = await pruneDraftReleases({ keep: options.keep, repo, apply: options.apply, expectPlan: options.expectPlan, pruneNumbered: options.pruneNumbered, token, fetchImpl, apiBase });
  const blind = receipt.kept.length + receipt.removed.length === 0;
  if (options.json) {
    stdout.write(`${JSON.stringify({
      keep: options.keep,
      applied: options.apply,
      fingerprint: receipt.fingerprint,
      kept: receipt.kept.map((release) => release.tag_name),
      preserved: receipt.preserved,
      // The operator confirms a fingerprint: the assets that go with each draft
      // have to be visible, or the confirmation covers something unseen.
      remove: receipt.removed.map((release) => ({
        tag: release.tag_name,
        assets: (Array.isArray(release.assets) ? release.assets : []).map((asset) => ({ name: asset.name, size: asset.size })),
      })),
      deleted: receipt.deleted.map((entry) => entry.tag),
      failed: receipt.failed,
      unknown: receipt.unknown,
      needsRePreview: receipt.needsRePreview ?? null,
      recheckFailed: receipt.recheckFailed ?? null,
      // Drafts are listed only for an identity with push access, so an empty
      // listing is not proof that the retention policy is satisfied.
      warnings: blind ? ['no drafts were listed; drafts are visible only to identities with push access'] : [],
      totalBytes: receipt.totalBytes,
    }, null, 2)}\n`);
    return receipt;
  }

  for (const entry of receipt.preserved) {
    stdout.write(`  保留 ${entry.tag}（携带构建号 ${entry.build}，删除会抹掉构建号下限；确认要删加 --prune-numbered）\n`);
  }
  if (blind) {
    // Drafts are listed only for an identity with push access. An empty listing is
    // therefore not proof that the retention policy is satisfied.
    stdout.write('列表里没有草稿。草稿只对有推送权限的身份可见：若不确定当前令牌的可见性，不要把这次空结果当成保留策略已满足。\n');
  }
  stdout.write(`保留 ${receipt.kept.length} 个草稿：${receipt.kept.map((release) => release.tag_name).join(', ') || '(none)'}\n`);
  if (receipt.removed.length === 0) {
    stdout.write('没有需要清理的草稿。\n');
    return receipt;
  }
  stdout.write(`\n待清理 ${receipt.removed.length} 个草稿（${MiB(receipt.totalBytes)}）：\n`);
  for (const release of receipt.removed) {
    const bytes = Array.isArray(release.assets) ? release.assets.reduce((sum, asset) => sum + (asset.size ?? 0), 0) : 0;
    stdout.write(`  ${release.tag_name}  id=${release.id}  ${release.assets?.length ?? 0} 项  ${MiB(bytes)}\n`);
    for (const asset of Array.isArray(release.assets) ? release.assets : []) {
      stdout.write(`    - ${SAFE_TEXT(String(asset.name))}  ${MiB(asset.size ?? 0)}\n`);
    }
  }
  if (options.apply !== true) {
    // The confirmation runs the same plan: repeating only `--apply` would change
    // the candidate set and fail with PLAN_CHANGED.
    const again = ['--repo', repo, '--keep', String(options.keep)];
    if (options.pruneNumbered === true) again.push('--prune-numbered');
    again.push('--apply', '--expect-plan', receipt.fingerprint);
    stdout.write(`\n计划指纹：${receipt.fingerprint}\n`);
    stdout.write(`这是 dry-run：未删除任何 Release。确认后执行：\n  GH_TOKEN=... node scripts/prune-draft-releases.mjs ${again.join(' ')}\n`);
    return receipt;
  }
  stdout.write(`\n已删除 ${receipt.deleted.length} 个：${receipt.deleted.map((entry) => entry.tag).join(', ') || '(none)'}\n`);
  for (const entry of receipt.unknown) stdout.write(`  结果未知 ${entry.tag}（${entry.reason}）\n`);
  if (receipt.failed.length > 0) {
    for (const entry of receipt.failed) stdout.write(`  未删除 ${entry.tag}（${entry.reason}）\n`);
  }
  if (receipt.recheckFailed !== undefined) {
    stdout.write(`\n删除后的复核没有完成（${receipt.recheckFailed}）：请重新预览，确认剩余草稿数量。\n`);
  }
  if (receipt.needsRePreview !== undefined) {
    stdout.write(`\n仍有 ${receipt.needsRePreview.stillDrafts} 个草稿（保留上限 ${receipt.needsRePreview.keep}）：${receipt.needsRePreview.remaining.join(', ')}\n`);
    stdout.write('清单与计划不一致，请重新运行一次预览再决定是否清理；本次不再扩大删除范围。\n');
  }
  if (receipt.failed.length > 0 || receipt.unknown.length > 0 || receipt.needsRePreview !== undefined) {
    stdout.write('\n本次运行未完全收口：退出码为 1。\n');
  }
  return receipt;
}

/**
 * Print a failure without ever echoing the token. Messages this module raises are
 * written by hand and safe; the message of an unexpected error is not, because
 * Node quotes the offending header value.
 *
 * @param {unknown} error
 * @param {{write: Function}} [stderr]
 */
export function reportFailure(error, stderr = process.stderr) {
  if (error instanceof RetentionError) {
    stderr.write(`prune-draft-releases: ${error.code}: ${SAFE_TEXT(error.message)}\n`);
    return;
  }
  const name = error instanceof Error ? error.name : 'Error';
  stderr.write(`prune-draft-releases: UNEXPECTED: ${SAFE_TEXT(name)} (details withheld: they can echo the token)\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runCli()
    .then((receipt) => {
      process.exitCode = exitCodeFor(receipt);
    })
    .catch((error) => {
      reportFailure(error);
      process.exitCode = 1;
    });
}