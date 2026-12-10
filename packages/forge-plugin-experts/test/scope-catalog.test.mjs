import assert from 'node:assert/strict';
import test from 'node:test';
import { createScopeManager } from '../src/scope.mjs';
import { createCatalogService } from '../src/catalog.mjs';

const SCOPE_A = {
  instanceId: 'inst-1',
  orgId: 'org-a',
  issuer: 'https://iam.example',
  subject: 'emp-1',
  validUntil: '2026-12-01T00:00:00Z',
};

const SCOPE_B = {
  instanceId: 'inst-1',
  orgId: 'org-b',
  issuer: 'https://iam.example',
  subject: 'emp-2',
  validUntil: '2026-12-01T00:00:00Z',
};

test('scope manager rejects unauthenticated IAM session and advances epoch on identity switch', async () => {
  let session = { state: 'signed-out' };
  let bound = SCOPE_A;
  const changes = [];
  const scope = createScopeManager({
    getIamSession: () => session,
    resolveDelegraScope: () => bound,
    onScopeChanged: (event) => changes.push(event),
  });

  await assert.rejects(() => scope.resolveForRequest(), (err) => err.code === 'EXPERT_UNAUTHENTICATED');

  session = { state: 'ready', issuer: SCOPE_A.issuer, subject: SCOPE_A.subject };
  const first = await scope.resolveForRequest();
  assert.equal(first.orgId, 'org-a');
  const epochA = first.scopeEpoch;

  // Mismatched Delegra subject must be rejected.
  bound = SCOPE_B;
  await assert.rejects(() => scope.resolveForRequest(), (err) => err.code === 'EXPERT_SCOPE_MISMATCH');

  // Switch to emp-2 -> epoch increments, old epoch assertion fails.
  session = { state: 'ready', issuer: SCOPE_B.issuer, subject: SCOPE_B.subject };
  const second = await scope.resolveForRequest();
  assert.equal(second.orgId, 'org-b');
  assert.ok(second.scopeEpoch > epochA);
  assert.throws(() => scope.assertCurrent(epochA, first), (err) => err.code === 'EXPERT_SCOPE_MISMATCH');
  assert.ok(changes.length >= 2);
});

test('PR #484 review: a conflicting IAM view is denied before Delegra scope verification', async () => {
  const ready = { status: 'ready', signedIn: true, principal: SCOPE_A };
  let session = { ...ready, state: 'signed-out' };
  let verified = 0;
  const manager = createScopeManager({
    getIamSession: () => session,
    resolveDelegraScope: () => {
      verified += 1;
      return SCOPE_A;
    },
  });

  await assert.rejects(() => manager.resolveForRequest(), { code: 'EXPERT_UNAUTHENTICATED' });
  assert.equal(verified, 0);

  session = ready;
  assert.equal((await manager.resolveForRequest()).orgId, SCOPE_A.orgId);
  assert.equal(verified, 1);
});

for (const field of ['issuer', 'subject', 'orgId']) {
  test('PR #484 review: rejects conflicting IAM identity fields (' + field + ')', async () => {
    let verified = 0;
    const manager = createScopeManager({
      getIamSession: () => ({
        state: 'ready', status: 'ready', signedIn: true, ...SCOPE_A,
        principal: { ...SCOPE_A, [field]: 'conflicting-value' },
      }),
      resolveDelegraScope: () => {
        verified += 1;
        return SCOPE_A;
      },
    });
    await assert.rejects(() => manager.resolveForRequest(), { code: 'EXPERT_UNAUTHENTICATED' });
    assert.equal(verified, 0);
  });
}

test('stale Delegra verification cannot replace the newer IAM scope or advance its epoch (#484)', async () => {
  const lookupStarted = Promise.withResolvers();
  const releaseOldLookup = Promise.withResolvers();
  const changes = [];
  let subject = SCOPE_A.subject;
  let delayOldLookup = false;
  const scope = createScopeManager({
    getIamSession: () => ({ state: 'ready', issuer: SCOPE_A.issuer, subject }),
    async resolveDelegraScope(session) {
      if (session.subject === SCOPE_B.subject) return SCOPE_B;
      if (delayOldLookup) {
        lookupStarted.resolve();
        await releaseOldLookup.promise;
      }
      return SCOPE_A;
    },
    onScopeChanged: ({ scope: current }) => changes.push(current.subject),
  });
  await scope.resolveForRequest();

  delayOldLookup = true;
  const stale = scope.resolveForRequest();
  await lookupStarted.promise;
  subject = SCOPE_B.subject;
  const current = await scope.resolveForRequest();
  releaseOldLookup.resolve();

  await assert.rejects(stale, { code: 'EXPERT_SCOPE_MISMATCH' });
  assert.doesNotThrow(() => scope.assertCurrent(current.scopeEpoch, current));
  assert.deepEqual(changes, [SCOPE_A.subject, SCOPE_B.subject]);
});

for (const [field, nextValue] of [['orgId', 'org-next'], ['instanceId', 'inst-next']]) {
  test('a delayed Delegra ' + field + ' verification cannot replace a newer binding for the same IAM identity', async () => {
    const iamRereadStarted = Promise.withResolvers();
    const releaseIamReread = Promise.withResolvers();
    const events = [];
    const session = { state: 'ready', issuer: SCOPE_A.issuer, subject: SCOPE_A.subject };
    let binding = SCOPE_A;
    let delayOldVerification = false;
    let pauseNextIamRead = false;
    const manager = createScopeManager({
      getIamSession() {
        if (!pauseNextIamRead) return session;
        pauseNextIamRead = false;
        iamRereadStarted.resolve();
        return releaseIamReread.promise;
      },
      resolveDelegraScope() {
        if (delayOldVerification) {
          delayOldVerification = false;
          pauseNextIamRead = true;
        }
        return binding;
      },
      onScopeChanged: (event) => events.push(event),
    });
    const initial = await manager.resolveForRequest();

    delayOldVerification = true;
    const stale = manager.resolveForRequest();
    await iamRereadStarted.promise;

    binding = { ...SCOPE_A, [field]: nextValue };
    const current = await manager.resolveForRequest();
    assert.equal(current[field], nextValue);
    assert.equal(current.scopeEpoch, initial.scopeEpoch + 1);
    const snapshot = manager.getSnapshot();

    releaseIamReread.resolve(session);
    await assert.rejects(stale, { code: 'EXPERT_SCOPE_MISMATCH' });
    assert.deepEqual(manager.getSnapshot(), snapshot);
    await manager.assertIamIdentityCurrent(current.scopeEpoch, current);
    assert.equal(events.length, 2);
    assert.equal(events[1].scope[field], nextValue);
  });
}

test('a confirmed new binding can publish after the older concurrent verification completes first (#535)', async () => {
  const oldLookupStarted = Promise.withResolvers();
  const newLookupStarted = Promise.withResolvers();
  const oldReply = Promise.withResolvers();
  const newReply = Promise.withResolvers();
  const next = { ...SCOPE_A, instanceId: 'inst-rebound' };
  const events = [];
  let reads = 0;
  const manager = createScopeManager({
    getIamSession: () => ({ state: 'ready', issuer: SCOPE_A.issuer, subject: SCOPE_A.subject }),
    resolveDelegraScope() {
      reads += 1;
      if (reads === 1) {
        oldLookupStarted.resolve();
        return oldReply.promise;
      }
      if (reads === 2) {
        newLookupStarted.resolve();
        return newReply.promise;
      }
      return next;
    },
    onScopeChanged: (event) => events.push(event),
  });

  const first = manager.resolveForRequest();
  await oldLookupStarted.promise;
  const second = manager.resolveForRequest();
  await newLookupStarted.promise;
  oldReply.resolve(SCOPE_A);
  const older = await first;
  newReply.resolve(next);

  const current = await second;
  assert.equal(current.instanceId, next.instanceId);
  assert.equal(current.scopeEpoch, older.scopeEpoch + 1);
  assert.equal(manager.getSnapshot().scope.instanceId, next.instanceId);
  assert.equal(reads, 3, 'the conflicting result must be verified against the current Delegra binding');
  assert.deepEqual(events.map(({ scope }) => scope.instanceId), [SCOPE_A.instanceId, next.instanceId]);
});

test('overlapping verification of the same binding returns the already committed snapshot', async () => {
  const lookupStarted = Promise.withResolvers();
  const oldBinding = Promise.withResolvers();
  const events = [];
  let first = true;
  const manager = createScopeManager({
    getIamSession: () => ({ state: 'ready', issuer: SCOPE_A.issuer, subject: SCOPE_A.subject }),
    resolveDelegraScope() {
      if (!first) return SCOPE_A;
      first = false;
      lookupStarted.resolve();
      return oldBinding.promise;
    },
    onScopeChanged: (event) => events.push(event),
  });

  const delayed = manager.resolveForRequest();
  await lookupStarted.promise;
  const current = await manager.resolveForRequest();
  oldBinding.resolve({ ...SCOPE_A, validUntil: '2026-11-30T00:00:00Z' });

  assert.deepEqual(await delayed, current);
  assert.equal(manager.getSnapshot().scope.validUntil, SCOPE_A.validUntil);
  assert.equal(events.length, 1);
});

test('catalog separates directory vs callable views, deduplicates in-flight reads, and discards late responses after scope change', async () => {
  let activeSession = { state: 'ready', issuer: SCOPE_A.issuer, subject: SCOPE_A.subject };
  let activeBound = SCOPE_A;
  let fetchCount = 0;
  let releaseDelayed;

  const scope = createScopeManager({
    getIamSession: () => activeSession,
    resolveDelegraScope: () => activeBound,
  });

  const catalog = createCatalogService({
    resolveScope: () => scope.resolveForRequest(),
    assertScopeCurrent: (epoch, s) => scope.assertCurrent(epoch, s),
    async fetchDelegraCatalog({ scope: reqScope, query }) {
      fetchCount += 1;
      if (query === 'delayed') {
        await new Promise((resolve) => { releaseDelayed = resolve; });
      }
      return {
        scope: reqScope,
        catalogVersion: 'cv-1',
        completeness: 'complete',
        items: [
          {
            expertId: 'exp-1',
            displayName: '经营分析专家',
            disambiguation: '财务组',
            summary: { disclosureState: 'available', responsibility: '报表分析' },
            access: { readable: true, callableInOrg: true, callableReason: 'granted', authContinuityDigest: 'dig-1' },
            availability: { acceptingTasks: 'accepting' },
          },
          {
            expertId: 'exp-2',
            displayName: '经营分析专家',
            disambiguation: '审计组',
            summary: { disclosureState: 'missing' },
            access: { readable: true, callableInOrg: false, callableReason: 'view_only', authContinuityDigest: null },
            availability: { acceptingTasks: 'paused' },
          },
        ],
        page: { nextCursor: null, hasMore: false },
      };
    },
  });

  // Concurrent identical reads coalesce to a single upstream fetch.
  const [dir1, dir2] = await Promise.all([catalog.list({ view: 'directory' }), catalog.list({ view: 'directory' })]);
  assert.equal(fetchCount, 1);
  assert.equal(dir1.items.length, 2);
  assert.equal(dir2.items.length, 2);
  assert.equal(dir1.items[0].disambiguation, '财务组');
  assert.equal(dir1.items[1].summary.disclosureState, 'missing');

  // Callable view excludes view-only expert.
  const callable = await catalog.list({ view: 'callable' });
  assert.equal(callable.items.length, 1);
  assert.equal(callable.items[0].expertId, 'exp-1');

  // Late response arriving after scope switch must be rejected.
  const delayedPromise = catalog.list({ view: 'directory', query: 'delayed' });
  await new Promise((r) => setTimeout(r, 10));
  activeSession = { state: 'ready', issuer: SCOPE_B.issuer, subject: SCOPE_B.subject };
  activeBound = SCOPE_B;
  await scope.resolveForRequest();
  releaseDelayed();
  await assert.rejects(() => delayedPromise, (err) => err.code === 'EXPERT_SCOPE_MISMATCH');
});

test('catalog passes through optional domain and up to 3 samplePrompts and filters by domain (V1.1.0 §6.1 Phase 2)', async () => {
  const scope = createScopeManager({
    getIamSession: async () => ({ state: 'ready', issuer: SCOPE_A.issuer, subject: SCOPE_A.subject }),
    resolveDelegraScope: async () => SCOPE_A,
  });
  const catalog = createCatalogService({
    resolveScope: () => scope.resolveForRequest(),
    assertScopeCurrent: (e, s) => scope.assertCurrent(e, s),
    fetchDelegraCatalog: async () => ({
      scope: SCOPE_A,
      completeness: 'complete',
      items: [
        {
          expertId: 'exp-fin',
          displayName: '财务分析专家',
          domain: 'finance',
          samplePrompts: [
            { id: 's1', title: '月报汇总', prompt: '汇总本月收入支出' },
            { id: 's2', title: '异常波动', prompt: '排查成本波动' },
            { id: 's3', title: '预算对比', prompt: '对比实际与预算' },
            { id: 's4', title: '超出上限', prompt: '第4条应被截断' },
          ],
          access: { readable: true, callableInOrg: true, authContinuityDigest: 'd1' },
          availability: { acceptingTasks: 'accepting' },
        },
        {
          expertId: 'exp-legal',
          displayName: '合规审查专家',
          domain: 'legal',
          access: { readable: true, callableInOrg: true, authContinuityDigest: 'd2' },
          availability: { acceptingTasks: 'accepting' },
        },
      ],
    }),
  });

  const all = await catalog.list({ view: 'directory' });
  assert.deepEqual(all.domains, ['finance', 'legal']);
  assert.equal(all.items[0].domain, 'finance');
  assert.equal(all.items[0].samplePrompts.length, 3, 'samplePrompts must be capped at 3');
  assert.equal(all.items[1].samplePrompts.length, 0);

  const finOnly = await catalog.list({ view: 'directory', domain: 'finance' });
  assert.equal(finOnly.items.length, 1);
  assert.equal(finOnly.items[0].expertId, 'exp-fin');
});
