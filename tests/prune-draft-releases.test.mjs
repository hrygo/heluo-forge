import assert from 'node:assert/strict';
import process from 'node:process';
import test from 'node:test';

import {
  RetentionError,
  assetSignature,
  exitCodeFor,
  isThrottled,
  parseArguments,
  planFingerprint,
  pruneDraftReleases,
  reportFailure,
  runCli,
  splitDrafts,
} from '../scripts/prune-draft-releases.mjs';

const TOKEN = 'example-token-value-not-a-credential';

/**
 * The two steps the CLI makes an operator run: preview, then apply the plan the
 * preview printed. Deleting without the fingerprint is refused on purpose.
 */
const applyPlan = async (options) => {
  const dry = await pruneDraftReleases({ ...options, apply: false });
  return pruneDraftReleases({ ...options, apply: true, expectPlan: dry.fingerprint });
};

const rejects = async (promise, code, pattern) => {
  await assert.rejects(promise, (error) => {
    assert.equal(error instanceof RetentionError, true);
    assert.equal(error.code, code);
    if (pattern !== undefined) assert.match(error.message, pattern);
    return true;
  });
};

const release = (tag, { draft = true, created, assets = [], name = undefined, body = undefined, target = undefined, prerelease = false } = {}) => ({
  id: Number(tag.replace(/\D/gu, '')),
  tag_name: tag,
  draft,
  created_at: created,
  name,
  body,
  target_commitish: target,
  prerelease,
  assets: assets.map((asset, index) => (typeof asset === 'number'
    ? { id: index + 1, name: `asset-${index}.bin`, size: asset }
    : { id: index + 1, ...asset })),
});

/** A fake API: records every request, and the state is mutable so a race can be staged. */
function fakeGitHub(state) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url: String(url) });
    const path = new URL(String(url)).pathname;
    const reply = (status, body) => ({
      status,
      text: async () => (body === undefined ? '' : JSON.stringify(body)),
    });

    const listMatch = /\/releases$/u.test(path);
    if (listMatch && method === 'GET') {
      const page = Number(new URL(String(url)).searchParams.get('page') ?? '1');
      const perPage = Number(new URL(String(url)).searchParams.get('per_page') ?? '30');
      return reply(200, state.releases.slice((page - 1) * perPage, page * perPage));
    }
    const one = /\/releases\/(\d+)$/u.exec(path);
    if (one !== null) {
      const found = state.releases.find((item) => item.id === Number(one[1]));
      if (method === 'GET') return found === undefined ? reply(404, { message: 'Not Found' }) : reply(200, found);
      if (method === 'DELETE') {
        if (state.refuseDelete === true) return reply(403, { message: 'Forbidden' });
        state.releases = state.releases.filter((item) => item.id !== Number(one[1]));
        state.deleted.push(Number(one[1]));
        return reply(204, undefined);
      }
    }
    return reply(404, { message: 'Not Found' });
  };
  return { fetchImpl, calls };
}

const base = () => ({
  repository: 'owner/name',
  releases: [
    release('v0.0.9', { created: '2026-11-30T09:00:00Z', assets: [10] }),
    release('v0.0.8', { created: '2026-11-30T08:00:00Z', assets: [20, 30] }),
    release('v0.0.7', { created: '2026-11-30T07:00:00Z', assets: [40] }),
    release('v0.0.6', { created: '2026-11-30T06:00:00Z', assets: [50] }),
  ],
  deleted: [],
});

test('the defaults are a dry run that keeps five drafts', () => {
  const options = parseArguments([]);
  assert.deepEqual(options, { keep: 5, repo: undefined, expectPlan: undefined, apply: false, pruneNumbered: false, json: false });
});

test('--keep, --repo, --apply and --json are read', () => {
  assert.deepEqual(parseArguments(['--keep', '2', '--repo', 'owner/name', '--apply', '--expect-plan', 'abc', '--json']), {
    keep: 2,
    repo: 'owner/name',
    expectPlan: 'abc',
    apply: true,
    pruneNumbered: false,
    json: true,
  });

});

test('--keep 0 is refused, because the newest draft is never removed', () => {
  for (const argument of ['0', '-1', '2.5', 'abc', '']) {
    assert.throws(() => parseArguments(['--keep', argument]), (error) => error.code === 'BAD_ARGUMENT');
  }
});

test('an unknown flag and a missing value are refused', () => {
  assert.throws(() => parseArguments(['--applyy']), (error) => error.code === 'BAD_ARGUMENT' && /unknown option --applyy/u.test(error.message));
  assert.throws(() => parseArguments(['--keep']), (error) => error.code === 'BAD_ARGUMENT' && /requires a value/u.test(error.message));
  assert.throws(() => parseArguments(['--repo', 'not-a-repo']), (error) => error.code === 'BAD_ARGUMENT');
});

test('published Releases are never candidates and never count toward the kept set', () => {
  const { kept, removed } = splitDrafts([
    release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
    release('v0.0.8', { draft: false, created: '2026-11-30T08:00:00Z' }),
    release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
  ], 1);
  assert.deepEqual(kept.map((item) => item.tag_name), ['v0.0.9']);
  assert.deepEqual(removed.map((item) => item.tag_name), ['v0.0.7']);
});

test('the kept set is the newest by creation time, not by list order', () => {
  const { kept, removed } = splitDrafts([
    release('v0.0.5', { created: '2026-11-30T05:00:00Z' }),
    release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
    release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
  ], 2);
  assert.deepEqual(kept.map((item) => item.tag_name), ['v0.0.9', 'v0.0.7']);
  assert.deepEqual(removed.map((item) => item.tag_name), ['v0.0.5']);
});

test('an entry repeated across pages is counted once', () => {
  // A Release created while the pages are being read shifts the list by one, and
  // the last entry of page 1 shows up again at the top of page 2.
  const pages = [
    release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
    release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
    release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
  ];
  const { kept, removed } = splitDrafts(pages, 2);
  assert.deepEqual(kept.map((item) => item.tag_name), ['v0.0.9', 'v0.0.8']);
  assert.deepEqual(removed.map((item) => item.tag_name), ['v0.0.7']);
});

test('a duplicated kept entry never reaches the delete', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const receipt = await applyPlan({ keep: 2, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.7']);
  assert.deepEqual(state.deleted, [7]);
});

test('a 503 while re-reading is reported, and the item is not deleted', async (t) => {
  // Treating every non-200 as "gone" would report an outage as a vanished
  // Release and skip it without a word.
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\/8$/u.test(new URL(String(url)).pathname)) {
      return { status: 503, text: async () => '{"message":"unavailable"}' };
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(state.deleted, []);
  assert.deepEqual(receipt.deleted, []);
  assert.match(receipt.failed[0].reason, /HTTP 503/u);
});

test('a request that dies after one deletion keeps the deletions already made', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let deletes = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'DELETE') {
      deletes += 1;
      if (deletes === 2) throw new Error(`connection reset while deleting ${String(url)}`);
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  assert.equal(receipt.aborted, true);
  // The request left the client, so the outcome is unknown, not "not deleted".
  assert.deepEqual(receipt.failed, []);
  assert.deepEqual(receipt.unknown.map((item) => item.tag), ['v0.0.7']);
  assert.equal(exitCodeFor(receipt), 1);
});

test('a failing re-read after the deletions keeps the receipt', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let listed = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\?/u.test(String(url))) {
      listed += 1;
      // Listing 1 is the preview, 2 is the apply, 3 is the re-read after the deletes.
      if (listed > 2) return { status: 503, text: async () => '{"message":"unavailable"}' };
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  assert.match(receipt.recheckFailed, /HTTP 503/u);
  assert.equal(receipt.needsRePreview, undefined);
  assert.equal(exitCodeFor(receipt), 1);
});

test('a plan that changed since the dry run is not executed', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });

  // A new draft arrives after the preview: v0.0.8 is now inside `--keep 1` and
  // must not be deleted, so the confirmed plan no longer describes this state.
  state.releases.unshift(release('v0.1.0', { created: '2026-11-30T10:00:00Z' }));
  await assert.rejects(
    pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl: github.fetchImpl }),
    (error) => error.code === 'PLAN_CHANGED',
  );
  assert.deepEqual(state.deleted, []);

  // The same fingerprint still works while the plan is unchanged.
  const again = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: again.fingerprint, fetchImpl: github.fetchImpl });
  // v0.1.0 is kept, so both older drafts are now outside the keep set.
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.9', 'v0.0.8']);
});

test('the fingerprint covers the assets, so a replaced asset is also a new plan', () => {
  const one = planFingerprint({ repo: 'owner/name', keep: 1, removed: [release('v0.0.8', { created: '2026-11-30T08:00:00Z', assets: [100] })] });
  const two = planFingerprint({ repo: 'owner/name', keep: 1, removed: [release('v0.0.8', { created: '2026-11-30T08:00:00Z', assets: [100, { id: 99, name: 'heluo-forge-employee-assets.zip', size: 1695018 }] })] });
  assert.notEqual(one, two);
  // Same plan, same fingerprint: the order the entries come in must not matter.
  const a = planFingerprint({ repo: 'owner/name', keep: 1, removed: [release('v0.0.9', { created: '2026-11-30T09:00:00Z' }), release('v0.0.8', { created: '2026-11-30T08:00:00Z' })] });
  const b = planFingerprint({ repo: 'owner/name', keep: 1, removed: [release('v0.0.8', { created: '2026-11-30T08:00:00Z' }), release('v0.0.9', { created: '2026-11-30T09:00:00Z' })] });
  assert.equal(a, b);
  // A different keep count is a different plan.
  assert.notEqual(a, planFingerprint({ repo: 'owner/name', keep: 2, removed: [release('v0.0.9', { created: '2026-11-30T09:00:00Z' }), release('v0.0.8', { created: '2026-11-30T08:00:00Z' })] }));
});

test('an entry that contradicts itself takes neither a keep slot nor a delete slot', async (t) => {
  // `draft: true` with a `published_at` is not a draft by the stricter rule, so it
  // must not push a real draft out of `--keep` nor appear in the delete list.
  const contradictory = { ...release('v0.0.9', { created: '2026-11-30T09:00:00Z' }), published_at: '2026-11-30T09:30:00Z' };
  const state = {
    releases: [contradictory, release('v0.0.8', { created: '2026-11-30T08:00:00Z' })],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });
  assert.deepEqual(receipt.kept.map((item) => item.tag_name), ['v0.0.8']);
  assert.deepEqual(receipt.removed, []);
  assert.deepEqual(state.deleted, []);
});

test('the re-check counts the drafts kept for their build number', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let listed = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\?/u.test(String(url))) {
      listed += 1;
      if (listed > 2) {
        // After the run: one deletable draft came back, plus a numbered one that
        // the rule keeps. The total must count both.
        return {
          status: 200,
          text: async () => JSON.stringify([
            ...state.releases,
            release('v0.0.6', { created: '2026-11-30T06:00:00Z' }),
            release('v0.0.5', { created: '2026-11-30T05:00:00Z', assets: [{ id: 15, name: 'heluo-forge-enterprise-bundle-0.0.5-corp.2.tgz', size: 1024 }] }),
          ]),
        };
      }
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.needsRePreview.remaining, ['v0.0.6']);
  // v0.0.9 (kept) + v0.0.6 (deletable) + v0.0.5 (kept for its build number).
  assert.equal(receipt.needsRePreview.stillDrafts, 3);
});

test('the two steps pass the fingerprint when they use the same options', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', assets: [{ id: 11, name: 'heluo-forge-enterprise-bundle-0.0.8-corp.2.tgz', size: 2048 }] }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const dry = await runCli({ argv: ['--repo', 'owner/name', '--keep', '1', '--prune-numbered'], env: { GH_TOKEN: TOKEN }, stdout: { write: () => {} }, fetchImpl: github.fetchImpl });
  const receipt = await runCli({ argv: ['--repo', 'owner/name', '--keep', '1', '--prune-numbered', '--apply', '--expect-plan', dry.fingerprint], env: { GH_TOKEN: TOKEN }, stdout: { write: () => {} }, fetchImpl: github.fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
});

test('a draft carrying an elevated build number is kept, because it is the floor', async (t) => {
  // `check-private-build-number.mjs` reads this draft to refuse a lower build
  // number. Deleting it would erase the floor and let a rebuild roll back.
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', assets: [{ id: 11, name: 'heluo-forge-enterprise-bundle-0.0.8-corp.3.tgz', size: 2048 }] }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });
  assert.deepEqual(state.deleted, []);
  assert.deepEqual(receipt.removed, []);
  assert.deepEqual(receipt.preserved, [{ id: 8, tag: 'v0.0.8', build: 3 }]);
  assert.equal(exitCodeFor(receipt), 0);
});

test('--prune-numbered deletes those drafts, but only when asked', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', assets: [{ id: 11, name: 'heluo-forge-enterprise-bundle-0.0.8-corp.3.tgz', size: 2048 }] }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, pruneNumbered: true, fetchImpl: github.fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  assert.deepEqual(receipt.preserved, []);
});

test('the preview says why a numbered draft is kept', async () => {
  const github = fakeGitHub({
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', assets: [{ id: 11, name: 'heluo-forge-enterprise-bundle-0.0.8-corp.2.tgz', size: 2048 }] }),
    ],
    deleted: [],
  });
  const chunks = [];
  await runCli({ argv: ['--repo', 'owner/name', '--keep', '1'], env: { GH_TOKEN: TOKEN }, stdout: { write: (text) => chunks.push(text) }, fetchImpl: github.fetchImpl });
  assert.match(chunks.join(''), /保留 v0\.0\.8（携带构建号 2/u);
});

test('a draft repointed to another commit is not the draft that was planned', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', target: 'main' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });

  // Only the branch the tag will be created from changes.
  state.releases[1].target_commitish = 'release/0.0.x';
  await rejects(
    pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl: github.fetchImpl }),
    'PLAN_CHANGED',
  );
  assert.deepEqual(state.deleted, []);
});

test('repointing the commit during the run stops the delete', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', target: 'main' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let listed = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\?/u.test(String(url))) listed += 1;
    if (listed > 1 && (init.method ?? 'GET') === 'GET' && /\/releases\/8$/u.test(new URL(String(url)).pathname)) {
      state.releases[1].target_commitish = 'hotfix/urgent';
    }
    return original(url, init);
  };

  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.deepEqual(state.deleted, []);
  assert.match(receipt.failed[0].reason, /notes changed since the listing/u);
  assert.equal(exitCodeFor(receipt), 1);
});

test('a throttled read stops the run without spending the re-check', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let lists = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET' && /\/releases\?/u.test(String(url))) lists += 1;
    // The re-read of the second candidate hits the limit.
    if (method === 'GET' && /\/releases\/7$/u.test(new URL(String(url)).pathname)) {
      return { status: 429, headers: { get: () => null }, text: async () => '{"message":"rate limited"}' };
    }
    return original(url, init);
  };

  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  assert.equal(receipt.throttled, true);
  assert.match(receipt.failed[0].reason, /throttled/u);
  // preview + apply listing; the cool-down gets no further request.
  assert.equal(lists, 2);
});

test('an asset label change is part of the plan', () => {
  const one = assetSignature([{ id: 1, name: 'a.tgz', size: 10, label: undefined }]);
  const two = assetSignature([{ id: 1, name: 'a.tgz', size: 10, label: 'enterprise plugin' }]);
  assert.notEqual(one, two);
});

test('a throttle whose body dies is still a throttle', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let lists = 0;
  let deletes = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET' && /\/releases\?/u.test(String(url))) lists += 1;
    if (method === 'DELETE') {
      deletes += 1;
      if (deletes === 2) {
        return {
          status: 429,
          headers: { get: (name) => (String(name).toLowerCase() === 'retry-after' ? '30' : null) },
          text: async () => { throw new Error('connection reset'); },
        };
      }
    }
    return original(url, init);
  };

  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  assert.equal(receipt.throttled, true);
  assert.equal(lists, 2);
});

test('a 403 with no readable body is unknown, not a refusal', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let deletes = 0;
  let lists = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET' && /\/releases\?/u.test(String(url))) lists += 1;
    if (method === 'DELETE') {
      deletes += 1;
      return {
        status: 403,
        headers: { get: () => null },
        text: async () => { throw new Error('connection reset'); },
      };
    }
    return original(url, init);
  };

  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.equal(deletes, 1);
  assert.deepEqual(receipt.failed, []);
  assert.match(receipt.unknown[0].reason, /no readable body/u);
  assert.equal(lists, 2);
});

test('an ambiguous 403 on the re-read skips the re-check as well', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let lists = 0;
  let deletes = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET' && /\/releases\?/u.test(String(url))) lists += 1;
    if (method === 'DELETE') deletes += 1;
    // The second candidate's pre-delete read: 403, no throttle header, body lost.
    if (method === 'GET' && /\/releases\/7$/u.test(new URL(String(url)).pathname)) {
      return { status: 403, headers: { get: () => null }, text: async () => { throw new Error('connection reset'); } };
    }
    return original(url, init);
  };

  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  assert.equal(deletes, 1);
  assert.equal(receipt.throttled, true);
  assert.equal(exitCodeFor(receipt), 1);
  assert.equal(lists, 2);
});

test('an ambiguous 403 also skips the re-check', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let lists = 0;
  let deletes = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET' && /\/releases\?/u.test(String(url))) lists += 1;
    if (method === 'DELETE') {
      deletes += 1;
      if (deletes === 2) {
        return { status: 403, headers: { get: () => null }, text: async () => { throw new Error('connection reset'); } };
      }
    }
    return original(url, init);
  };

  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  assert.equal(receipt.throttled, true);
  // preview + apply listing; the cool-down gets nothing more.
  assert.equal(lists, 2);
});

test('a proxy error page on the re-read stops the run before any delete', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let deletes = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'DELETE') deletes += 1;
    if (method === 'GET' && /\/releases\/8$/u.test(new URL(String(url)).pathname)) {
      return { status: 200, headers: { get: () => ({ 'content-type': 'text/html' }) }, text: async () => '<html><body>proxy error</body></html>' };
    }
    return original(url, init);
  };

  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.equal(deletes, 0);
  assert.match(receipt.failed[0].reason, /without a Release body/u);
});

test('a 200 whose body never arrived is a read failure, not a vanished draft', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET' && /\/releases\/8$/u.test(new URL(String(url)).pathname)) {
      return { status: 200, headers: { get: () => null }, text: async () => { throw new Error('connection reset'); } };
    }
    return original(url, init);
  };

  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.deepEqual(receipt.deleted, []);
  assert.match(receipt.failed[0].reason, /without a readable body/u);
  assert.equal(receipt.aborted, true);
});

test('the confirmation hint repeats the options the preview used', async () => {
  const github = fakeGitHub({
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', assets: [{ id: 11, name: 'heluo-forge-enterprise-bundle-0.0.8-corp.2.tgz', size: 2048 }] }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  });
  const chunks = [];
  const dry = await runCli({ argv: ['--repo', 'owner/name', '--keep', '2', '--prune-numbered'], env: { GH_TOKEN: TOKEN }, stdout: { write: (text) => chunks.push(text) }, fetchImpl: github.fetchImpl });
  const text = chunks.join('');
  assert.match(text, /--repo owner\/name --keep 2 --prune-numbered --apply --expect-plan/u);
  // And the printed command really works.
  const receipt = await pruneDraftReleases({ keep: 2, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, pruneNumbered: true, fetchImpl: github.fetchImpl });
  // keep 2 of the three drafts, so one goes.
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.7']);
});

test('the preview names the assets that go with each draft', async () => {
  const github = fakeGitHub({
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', assets: [{ id: 1, name: 'heluo-forge-enterprise-bundle-0.0.8-corp.1.tgz', size: 2048 }, { id: 2, name: 'heluo-forge-employee-assets.zip', size: 4096 }] }),
    ],
    deleted: [],
  });
  const chunks = [];
  const receipt = await runCli({ argv: ['--repo', 'owner/name', '--keep', '1'], env: { GH_TOKEN: TOKEN }, stdout: { write: (text) => chunks.push(text) }, fetchImpl: github.fetchImpl });
  const text = chunks.join('');
  assert.match(text, /heluo-forge-enterprise-bundle-0\.0\.8-corp\.1\.tgz/u);
  assert.match(text, /heluo-forge-employee-assets\.zip/u);
  // The dry run still writes nothing.
  assert.equal(github.calls.some((call) => call.method !== 'GET'), false);
  assert.equal(receipt.removed.length, 1);
});

test('a draft marked as a prerelease is not the draft that was planned', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });

  state.releases[1].prerelease = true;
  await rejects(
    pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl: github.fetchImpl }),
    'PLAN_CHANGED',
  );
  assert.deepEqual(state.deleted, []);
});

test('a throttle stops the re-check from spending a request too', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let lists = 0;
  let deletes = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET' && /\/releases\?/u.test(String(url))) lists += 1;
    if (method === 'DELETE') {
      deletes += 1;
      // The first delete goes through, the second hits the limit.
      if (deletes === 2) return { status: 429, headers: { get: () => null }, text: async () => '{"message":"rate limited"}' };
    }
    return original(url, init);
  };

  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.equal(receipt.throttled, true);
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  // preview + apply listing, and no re-check while the token is in the cool-down.
  assert.equal(lists, 2);
  assert.equal(receipt.needsRePreview, undefined);
});

test('the library receipt does not carry the release prose', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z', name: 'Nightly', body: 'internal notes for v0.0.9' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', name: 'Older', body: 'internal notes for v0.0.8' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });
  const serialized = JSON.stringify(dry);
  assert.equal(serialized.includes('internal notes'), false);
  assert.equal(serialized.includes('Nightly'), false);
  // The plan still knows what it is about.
  assert.deepEqual(dry.kept.map((item) => item.tag_name), ['v0.0.9']);
  assert.deepEqual(dry.removed.map((item) => item.tag_name), ['v0.0.8']);
  assert.equal(dry.removed[0].assets.length, 0);
});

test('notes rewritten after the preview are not deleted by the old plan', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', body: 'first draft of the notes' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });

  // Only the body changes: same tag, same assets, same draft state.
  state.releases[1].body = 'notes rewritten after the preview';
  await rejects(
    pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl: github.fetchImpl }),
    'PLAN_CHANGED',
  );
  assert.deepEqual(state.deleted, []);
});

test('notes rewritten between the listing and the delete stop the run', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', body: 'first draft of the notes' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let listed = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\?/u.test(String(url))) listed += 1;
    // The apply run's listing has already happened when the notes are rewritten.
    if (listed > 1 && (init.method ?? 'GET') === 'GET' && /\/releases\/8$/u.test(new URL(String(url)).pathname)) {
      state.releases[1].body = 'rewritten while the run was deleting';
    }
    return original(url, init);
  };

  // Both runs go through the wrapper, so the apply listing is the second one.
  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.deepEqual(state.deleted, []);
  assert.match(receipt.failed[0].reason, /notes changed since the listing/u);
  assert.equal(exitCodeFor(receipt), 1);
});

test('a draft rebound to another tag is not the draft that was planned', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const dry = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });

  // The same id now names another tag: matching on the id alone would delete the
  // wrong draft.
  const original = github.fetchImpl;
  const fetchImpl = async (url, init = {}) => {
    const target = state.releases.find((item) => item.id === 8);
    if (target !== undefined && (init.method ?? 'GET') === 'GET' && /\/releases\/8$/u.test(new URL(String(url)).pathname)) target.tag_name = 'v0.1.0';
    return original(url, init);
  };

  const receipt = await pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, expectPlan: dry.fingerprint, fetchImpl });
  assert.deepEqual(state.deleted, []);
  assert.match(receipt.failed[0].reason, /no longer a draft|now bound to v0\.1\.0|plan is stale/u);
  assert.equal(exitCodeFor(receipt), 1);
});

test('the library refuses to delete without the fingerprint too', async () => {
  const state = { releases: [release('v0.0.9', { created: '2026-11-30T09:00:00Z' }), release('v0.0.8', { created: '2026-11-30T08:00:00Z' })], deleted: [] };
  const github = fakeGitHub(state);
  await rejects(
    pruneDraftReleases({ keep: 1, repo: 'owner/name', token: TOKEN, apply: true, fetchImpl: github.fetchImpl }),
    'BAD_ARGUMENT',
    /expectPlan/u,
  );
  assert.deepEqual(state.deleted, []);
});

test('the CLI refuses to delete without the fingerprint the preview printed', async () => {
  const github = fakeGitHub(base());
  await assert.rejects(
    runCli({ argv: ['--repo', 'owner/name', '--apply'], env: { GH_TOKEN: TOKEN }, stdout: { write: () => {} }, fetchImpl: github.fetchImpl }),
    (error) => error.code === 'BAD_ARGUMENT' && /--expect-plan/u.test(error.message),
  );
  assert.equal(github.calls.some((call) => call.method === 'DELETE'), false);
});

test('the dry run prints the fingerprint the apply needs', async () => {
  const github = fakeGitHub(base());
  const chunks = [];
  const dry = await runCli({ argv: ['--repo', 'owner/name', '--keep', '3'], env: { GH_TOKEN: TOKEN }, stdout: { write: (text) => chunks.push(text) }, fetchImpl: github.fetchImpl });
  assert.match(chunks.join(''), new RegExp(`--apply --expect-plan ${dry.fingerprint}`, 'u'));
});

test('a build that uploads to the draft after the listing stops the delete', async (t) => {
  // Re-running the same tag replaces or adds assets without touching `draft` or
  // `published_at`, so the asset set is the only sign that the draft is now the
  // delivery that just arrived.
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z', assets: [100] }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let listed = false;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\?/u.test(String(url))) listed = true;
    if (listed && (init.method ?? 'GET') === 'GET' && /\/releases\/8$/u.test(new URL(String(url)).pathname)) {
      const target = state.releases.find((item) => item.id === 8);
      target.assets = [...target.assets, { id: 99, name: 'heluo-forge-employee-assets.zip', size: 1695018 }];
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.deleted, []);
  assert.deepEqual(state.deleted, []);
  assert.match(receipt.failed[0].reason, /assets changed since the listing/u);
  assert.equal(state.releases.find((item) => item.id === 8).assets.length, 2);
  assert.equal(exitCodeFor(receipt), 1);
});

test('the JSON receipt warns when no draft is listed at all', async () => {
  const github = fakeGitHub({ releases: [], deleted: [] });
  const chunks = [];
  await runCli({ argv: ['--repo', 'owner/name', '--json'], env: { GH_TOKEN: TOKEN }, stdout: { write: (text) => chunks.push(text) }, fetchImpl: github.fetchImpl });
  const parsed = JSON.parse(chunks.join(''));
  assert.deepEqual(parsed.warnings, ['no drafts were listed; drafts are visible only to identities with push access']);
});

test('a gateway error on the delete is unknown, and the run stops there', async (t) => {
  // 504 usually means the server did the work and the answer was lost.
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let deletes = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'DELETE') {
      deletes += 1;
      return { status: 504, text: async () => '{"message":"gateway timeout"}' };
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.deleted, []);
  assert.deepEqual(receipt.failed, []);
  assert.deepEqual(receipt.unknown.map((item) => item.tag), ['v0.0.8']);
  assert.equal(receipt.aborted, true);
  // Not one more DELETE was sent after the unknown outcome.
  assert.equal(deletes, 1);
  assert.equal(exitCodeFor(receipt), 1);
});

test('a throttling 403 stops the run instead of deleting on', async (t) => {
  // GitHub reports the secondary rate limit as 403 with `Retry-After`. Treating it
  // as a plain refusal would keep sending DELETEs into the cool-down.
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let deletes = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'DELETE') {
      deletes += 1;
      return {
        status: 403,
        headers: { get: (name) => (String(name).toLowerCase() === 'retry-after' ? '60' : null) },
        text: async () => '{"message":"You have exceeded a secondary rate limit"}',
      };
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.equal(deletes, 1);
  assert.deepEqual(receipt.failed, []);
  assert.deepEqual(receipt.unknown.map((item) => item.tag), ['v0.0.8']);
  assert.match(receipt.unknown[0].reason, /throttled/u);
  assert.equal(exitCodeFor(receipt), 1);
});

test('throttling is read from the message and the quota header too', () => {
  assert.equal(isThrottled({ status: 403, data: { message: 'API rate limit exceeded' } }), true);
  assert.equal(isThrottled({ status: 403, data: {}, remaining: '0' }), true);
  assert.equal(isThrottled({ status: 429, data: {} }), true);
  assert.equal(isThrottled({ status: 403, data: { message: 'Resource not accessible by integration' } }), false);
  assert.equal(isThrottled({ status: 404, data: {} }), false);
});

test('a 403 on the delete stays a refusal', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  const fetchImpl = async (url, init = {}) => ((init.method ?? 'GET') === 'DELETE'
    ? { status: 403, text: async () => '{"message":"forbidden"}' }
    : original(url, init));

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.unknown, []);
  assert.equal(receipt.failed[0].reason, 'delete was refused');
});

test('an empty listing warns that drafts are only visible to a writer', async () => {
  const github = fakeGitHub({ releases: [], deleted: [] });
  const chunks = [];
  await runCli({ argv: ['--repo', 'owner/name'], env: { GH_TOKEN: TOKEN }, stdout: { write: (text) => chunks.push(text) }, fetchImpl: github.fetchImpl });
  assert.match(chunks.join(''), /草稿只对有推送权限的身份可见/u);
});

test('a listing that answers 200 without an array stops the run', async (t) => {
  const state = { releases: [release('v0.0.9', { created: '2026-11-30T09:00:00Z' })], deleted: [] };
  const github = fakeGitHub(state);
  const fetchImpl = async () => ({ status: 200, text: async () => '<html>proxy error</html>' });
  await assert.rejects(
    applyPlan({ keep: 5, repo: 'owner/name', token: TOKEN, fetchImpl }),
    (error) => error.code === 'RELEASE_LIST_FAILED',
  );
  assert.deepEqual(state.deleted, []);
  assert.equal(github.calls.length, 0);
});

test('a run that leaves more drafts than allowed asks for a new preview', async (t) => {
  // The listing that follows the run shows a draft the plan never saw: it must be
  // reported, not deleted on a guess.
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let listed = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\?/u.test(String(url))) {
      listed += 1;
      // Listing 1 is the preview, 2 is the apply, 3 is the re-read after the deletes.
      if (listed > 2) {
        return { status: 200, text: async () => JSON.stringify([...state.releases, release('v0.0.6', { created: '2026-11-30T06:00:00Z' })]) };
      }
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  assert.deepEqual(receipt.needsRePreview.remaining, ['v0.0.6']);
  assert.equal(exitCodeFor(receipt), 1);
});

test('a clean run does not ask for another preview', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  assert.equal(receipt.needsRePreview, undefined);
  assert.equal(exitCodeFor(receipt), 0);
});

test('refused deletions do not read as a successful run', () => {
  assert.equal(exitCodeFor({ failed: [], deleted: [] }), 0);
  assert.equal(exitCodeFor({ failed: [{ tag: 'v0.0.1', reason: 'delete was refused' }], deleted: [] }), 1);
  assert.equal(exitCodeFor(undefined), 0);
});

test('a run where every delete is refused reports HTTP failures and a non-zero code', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'DELETE') return { status: 403, text: async () => '{"message":"forbidden"}' };
    return original(url, init);
  };

  const stdout = { text: '', write(chunk) { this.text += chunk; } };
  const dry = await runCli({ argv: ['--repo', 'owner/name', '--keep', '1'], env: { GH_TOKEN: TOKEN }, stdout: { write: () => {} }, fetchImpl });
  const receipt = await runCli({ argv: ['--repo', 'owner/name', '--keep', '1', '--apply', '--expect-plan', dry.fingerprint], env: { GH_TOKEN: TOKEN }, stdout, fetchImpl });
  assert.deepEqual(receipt.deleted, []);
  assert.match(stdout.text, /退出码为 1/u);
  assert.equal(exitCodeFor(receipt), 1);
});

test('the target is read after the kept set, so a publication during those reads wins', async (t) => {
  // The kept set is read first and the target last: anything that happens while
  // the kept entries are being read is still visible on the target's own read.
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let keptRead = false;
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    if ((init.method ?? 'GET') === 'GET' && /\/releases\/9$/u.test(path)) keptRead = true;
    if (keptRead && (init.method ?? 'GET') === 'GET' && /\/releases\/8$/u.test(path)) {
      const target = state.releases.find((item) => item.id === 8);
      target.draft = false;
      target.published_at = '2026-11-30T18:00:00Z';
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.deleted, []);
  assert.deepEqual(state.deleted, []);
  assert.equal(receipt.failed.some((entry) => entry.reason === 'no longer a draft'), true);
});

test('a token mistyped as an argument is not echoed back', () => {
  // The three ways a credential can reach the argument list by mistake.
  const token = 'example-token-value-not-a-credential';
  for (const argv of [[token], [`--token=${token}`], ['--repo', 'owner/name', '--token', token]]) {
    assert.throws(() => parseArguments(argv), (error) => {
      assert.equal(error.code, 'BAD_ARGUMENT');
      assert.equal(error.message.includes(token), false, `argv ${JSON.stringify(argv)} echoed the token`);
      assert.match(error.message, /not echoed/u);
      return true;
    });
  }
  // The option name itself is safe and stays useful for the operator.
  assert.throws(() => parseArguments(['--keep', '2', '--tokn', 'x']), (error) => /unknown option --tokn/u.test(error.message));
});

test('a token that cannot be a header value is refused before any request', async (t) => {
  const state = { releases: [release('v0.0.9', { created: '2026-11-30T09:00:00Z' })], deleted: [] };
  const github = fakeGitHub(state);
  const broken = 'first-line\nsecond-line';
  await assert.rejects(
    pruneDraftReleases({ keep: 5, repo: 'owner/name', token: broken, fetchImpl: github.fetchImpl }),
    (error) => {
      assert.equal(error.code, 'MISSING_TOKEN');
      assert.equal(error.message.includes(broken), false);
      assert.equal(error.message.includes('second-line'), false);
      return true;
    },
  );
  assert.equal(github.calls.length, 0);
});

test('an unexpected failure is reported without its message', () => {
  const token = 'first-line\nsecond-line';
  const stderr = { text: '', write(chunk) { this.text += chunk; } };
  reportFailure(new Error(`cannot send header value ${token}`), stderr);
  assert.equal(stderr.text.includes(token), false);
  assert.equal(stderr.text.includes('second-line'), false);
  assert.match(stderr.text, /UNEXPECTED: Error \(details withheld/u);
  // A failure this module raises keeps its message: those are written by hand.
  const own = { text: '', write(chunk) { this.text += chunk; } };
  reportFailure(new RetentionError('BAD_ARGUMENT', '--keep must be a positive integer'), own);
  assert.match(own.text, /BAD_ARGUMENT: --keep must be a positive integer/u);
});

test('a kept draft published after the listing stops the whole run', async (t) => {
  // `--keep 1` planned to keep v0.0.9 and delete v0.0.8. Publishing v0.0.9 makes
  // v0.0.8 the newest draft, so deleting it would break the retention promise.
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let listed = false;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases$/u.test(new URL(String(url)).pathname)) {
      listed = true;
      return original(url, init);
    }
    if (listed && (init.method ?? 'GET') === 'GET' && /\/releases\/9$/u.test(new URL(String(url)).pathname)) {
      const target = state.releases.find((item) => item.id === 9);
      target.draft = false;
      target.published_at = '2026-11-30T18:00:00Z';
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.deleted, []);
  assert.deepEqual(state.deleted, []);
  assert.equal(receipt.failed.length, 1);
  assert.match(receipt.failed[0].reason, /plan is stale/u);
  assert.equal(state.releases.some((item) => item.id === 8 && item.draft === true), true);
});

test('a kept draft published between two deletes stops the rest', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  let deletes = 0;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'DELETE') {
      deletes += 1;
      if (deletes === 1) {
        const kept = state.releases.find((item) => item.id === 9);
        kept.draft = false;
        kept.published_at = '2026-11-30T18:00:00Z';
      }
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 1, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.8']);
  assert.deepEqual(state.deleted, [8]);
  assert.match(receipt.failed.at(-1).reason, /plan is stale/u);
  assert.equal(state.releases.some((item) => item.id === 7 && item.draft === true), true);
});

test('a draft whose published_at is set is left alone even when the flag disagrees', async (t) => {
  const state = {
    releases: [
      release('v0.0.9', { created: '2026-11-30T09:00:00Z' }),
      release('v0.0.8', { created: '2026-11-30T08:00:00Z' }),
      release('v0.0.7', { created: '2026-11-30T07:00:00Z' }),
    ],
    deleted: [],
  };
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET' && /\/releases\/7$/u.test(new URL(String(url)).pathname)) {
      const target = state.releases.find((item) => item.id === 7);
      target.published_at = '2026-11-30T18:00:00Z';
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 2, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.failed.map((item) => item.tag), ['v0.0.7']);
  assert.deepEqual(receipt.deleted, []);
  assert.equal(state.releases.some((item) => item.id === 7), true);
});

test('a dry run reads the Releases but writes nothing', async () => {
  const state = base();
  const github = fakeGitHub(state);
  const receipt = await pruneDraftReleases({ keep: 2, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });

  assert.deepEqual(receipt.removed.map((item) => item.tag_name), ['v0.0.7', 'v0.0.6']);
  assert.deepEqual(receipt.deleted, []);
  assert.equal(github.calls.some((call) => call.method !== 'GET'), false, 'a dry run sent a write request');
  assert.equal(state.releases.length, 4);
});

test('--apply deletes exactly the drafts beyond the kept set', async () => {
  const state = base();
  const github = fakeGitHub(state);
  const receipt = await applyPlan({ keep: 2, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });

  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.7', 'v0.0.6']);
  assert.deepEqual(receipt.failed, []);
  assert.deepEqual(state.deleted, [7, 6], 'a draft outside the removal set was deleted');
  assert.deepEqual(state.releases.map((item) => item.tag_name), ['v0.0.9', 'v0.0.8']);
});

test('a draft published between the listing and the delete is left alone', async () => {
  const state = base();
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  const fetchImpl = async (url, init = {}) => {
    // Published just before the re-read that guards the delete.
    if ((init.method ?? 'GET') === 'GET' && /\/releases\/7$/u.test(new URL(String(url)).pathname)) {
      state.releases.find((item) => item.id === 7).draft = false;
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 2, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.6']);
  assert.deepEqual(receipt.failed.map((item) => item.tag), ['v0.0.7']);
  assert.equal(receipt.failed[0].reason, 'no longer a draft');
  assert.equal(state.releases.some((item) => item.id === 7), true, 'a Release that became published was deleted');
});

test('a draft that disappeared before the delete is reported, not retried', async () => {
  const state = base();
  const github = fakeGitHub(state);
  const original = github.fetchImpl;
  const fetchImpl = async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    if ((init.method ?? 'GET') === 'GET' && /\/releases\/7$/u.test(path)) {
      state.releases = state.releases.filter((item) => item.id !== 7);
    }
    return original(url, init);
  };

  const receipt = await applyPlan({ keep: 2, repo: 'owner/name', token: TOKEN, fetchImpl });
  assert.deepEqual(receipt.failed.map((item) => item.tag), ['v0.0.7']);
  assert.equal(receipt.failed[0].reason, 'not found any more');
  assert.deepEqual(receipt.deleted.map((item) => item.tag), ['v0.0.6']);
});

test('a refused delete is reported and the rest still runs', async () => {
  const state = { ...base(), refuseDelete: true };
  const github = fakeGitHub(state);
  const receipt = await applyPlan({ keep: 2, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });
  assert.deepEqual(receipt.deleted, []);
  assert.deepEqual(receipt.failed.map((item) => item.tag), ['v0.0.7', 'v0.0.6']);
  assert.equal(receipt.failed[0].reason, 'delete was refused');
});

test('more than a page of Releases is read completely', async () => {
  const many = Array.from({ length: 130 }, (_, index) => release(`v0.2.${index}`, { created: `2026-11-30T00:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}Z` }));
  const state = { releases: many, deleted: [] };
  const github = fakeGitHub(state);
  const receipt = await pruneDraftReleases({ keep: 5, repo: 'owner/name', token: TOKEN, fetchImpl: github.fetchImpl });
  assert.equal(receipt.kept.length + receipt.removed.length, 130);
  assert.equal(receipt.removed.length, 125);
});

test('a missing token fails closed before any request', async () => {
  const github = fakeGitHub(base());
  await rejects(pruneDraftReleases({ keep: 2, repo: 'owner/name', token: '', fetchImpl: github.fetchImpl }), 'MISSING_TOKEN');
  assert.deepEqual(github.calls, []);
});

test('the CLI prints the plan and the token never appears in it', async () => {
  const state = base();
  const github = fakeGitHub(state);
  const chunks = [];
  const receipt = await runCli({
    argv: ['--keep', '2', '--repo', 'owner/name'],
    env: { GH_TOKEN: TOKEN },
    stdout: { write: (text) => chunks.push(text) },
    fetchImpl: github.fetchImpl,
  });

  const output = chunks.join('');
  assert.match(output, /保留 2 个草稿：v0\.0\.9, v0\.0\.8/u);
  assert.match(output, /待清理 2 个草稿/u);
  assert.match(output, /dry-run/u);
  assert.equal(output.includes(TOKEN), false);
  assert.deepEqual(receipt.deleted, []);
});

test('--json reports the plan as data', async () => {
  const github = fakeGitHub(base());
  const chunks = [];
  await runCli({
    argv: ['--keep', '3', '--repo', 'owner/name', '--json'],
    env: { GH_TOKEN: TOKEN },
    stdout: { write: (text) => chunks.push(text) },
    fetchImpl: github.fetchImpl,
  });
  const parsed = JSON.parse(chunks.join(''));
  assert.equal(typeof parsed.fingerprint, 'string');
  assert.match(parsed.fingerprint, /^[0-9a-f]{64}$/u);
  const { fingerprint, ...rest } = parsed;
  assert.deepEqual(rest, {
    keep: 3,
    applied: false,
    kept: ['v0.0.9', 'v0.0.8', 'v0.0.7'],
    preserved: [],
    remove: [{ tag: 'v0.0.6', assets: [{ name: 'asset-0.bin', size: 50 }] }],
    deleted: [],
    failed: [],
    unknown: [],
    needsRePreview: null,
    recheckFailed: null,
    warnings: [],
    totalBytes: 50,
  });
});

test('the CLI needs a repository, from the flag or the environment', async () => {
  const github = fakeGitHub(base());
  await rejects(runCli({ argv: [], env: { GH_TOKEN: TOKEN }, fetchImpl: github.fetchImpl }), 'BAD_ARGUMENT', /GITHUB_REPOSITORY/u);

  const chunks = [];
  const receipt = await runCli({
    argv: [],
    env: { GH_TOKEN: TOKEN, GITHUB_REPOSITORY: 'owner/name' },
    stdout: { write: (text) => chunks.push(text) },
    fetchImpl: github.fetchImpl,
  });
  assert.equal(receipt.kept.length, 4, 'the default keep of 5 covers four drafts');
});

test('a token is required, and --apply without one stops before any request', async () => {
  const state = base();
  const github = fakeGitHub(state);
  await rejects(runCli({ argv: ['--apply', '--repo', 'owner/name'], env: {}, fetchImpl: github.fetchImpl }), 'MISSING_TOKEN');
  assert.equal(state.releases.length, 4);
  assert.deepEqual(github.calls, []);
});

test('nothing to remove is not an error', async () => {
  const state = { releases: [release('v0.0.9', { created: '2026-11-30T09:00:00Z' })], deleted: [] };
  const github = fakeGitHub(state);
  const chunks = [];
  const receipt = await runCli({
    argv: ['--keep', '5', '--repo', 'owner/name'],
    env: { GH_TOKEN: TOKEN },
    stdout: { write: (text) => chunks.push(text) },
    fetchImpl: github.fetchImpl,
  });
  assert.equal(receipt.removed.length, 0);
  assert.match(chunks.join(''), /没有需要清理的草稿/u);
});

test('a hosting error while listing stops the run', async () => {
  const fetchImpl = async () => ({ status: 500, text: async () => '{"message":"boom"}' });
  await rejects(pruneDraftReleases({ keep: 2, repo: 'owner/name', token: TOKEN, fetchImpl }), 'RELEASE_LIST_FAILED', /HTTP 500/u);
});