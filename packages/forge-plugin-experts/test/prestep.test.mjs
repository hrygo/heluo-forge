import assert from 'node:assert/strict';
import test from 'node:test';
import { createPreStepGuard } from '../src/prestep.mjs';
import { createSelectionService } from '../src/selection.mjs';
import { apply } from '../src/index.mjs';
import { ExpertsError } from '../src/errors.mjs';

function makeScope(overrides = {}) {
  return Object.freeze({
    instanceId: 'inst-1',
    orgId: 'org-1',
    issuer: 'https://iam.corp.example',
    subject: 'emp-alice',
    scopeEpoch: 1,
    ...overrides,
  });
}

function makeHarness({ dispatchEnabled = true, initialScope = makeScope(), turnTtlMs, onTurnFinalized } = {}) {
  let activeScope = initialScope;
  let clock = 1_700_000_000_000;
  let mentionVersion = 1;

  const selection = createSelectionService({
    isDispatchEnabled: () => dispatchEnabled,
    resolveScope: async () => activeScope,
    assertScopeCurrent: (epoch, expected) => {
      if (epoch !== activeScope.scopeEpoch || expected.subject !== activeScope.subject) {
        throw new ExpertsError('EXPERT_SCOPE_MISMATCH', 'Scope changed');
      }
    },
    resolveSessionScope: async (sessionId) => ({ delegationScope: `dsh:session:${sessionId}` }),
    getMentionVersion: () => mentionVersion,
    now: () => clock,
    selectionTtlMs: 60_000,
  });

  const prestep = createPreStepGuard({
    isDispatchEnabled: () => dispatchEnabled,
    resolveScope: async () => activeScope,
    inspectSelection: (params) => selection.inspect(params),
    discardSelection: (token) => selection.discard(token),
    now: () => clock,
    turnTtlMs,
    onTurnFinalized,
  });

  return {
    selection,
    prestep,
    setScope(next) { activeScope = next; },
    advanceTime(ms) { clock += ms; },
    bumpMentionVersion() { mentionVersion += 1; },
    getScope: () => activeScope,
  };
}

test('plain text and pasted @-mention strings without a selectionToken pass through unbound with zero delegation', async () => {
  const { prestep } = makeHarness();

  const plain = await prestep.prepareTurn({
    sessionId: 'sess-1',
    taskText: 'Hello @经营分析专家 please summarize Q4',
  });
  assert.equal(plain.allowed, true);
  assert.equal(plain.expertBound, false);
  assert.equal(plain.turnId, null);
  assert.equal(plain.preserveDraft, false);

  // Any hallucinated delegate tool call during an unbound turn fails closed.
  assert.throws(
    () => prestep.beforeToolCall({ turnId: null, toolName: 'forge_experts.delegate', toolInput: { selectionToken: 'forged' } }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_SELECTION_INVALID',
  );
});

test('forged, mutated-draft, expired, or cross-identity selectionTokens fail closed and preserve user draft', async () => {
  const h = makeHarness();
  const prepared = await h.selection.prepare({
    expertId: 'exp-fin-1',
    sessionId: 'sess-1',
    scopeEpoch: 1,
    viewVersion: 1,
    taskText: 'Review Q4 budget',
    draftVersion: 3,
    reuseRefs: ['ref-a'],
  });

  // 1. Forged token
  const forged = await h.prestep.prepareTurn({
    sessionId: 'sess-1',
    selectionToken: 'forged-token-xyz',
    taskText: 'Review Q4 budget',
    draftVersion: 3,
    reuseRefs: ['ref-a'],
  });
  assert.equal(forged.allowed, false);
  assert.equal(forged.code, 'EXPERT_SELECTION_INVALID');
  assert.equal(forged.preserveDraft, true);
  assert.equal(forged.draft.taskText, 'Review Q4 budget');

  // 2. Draft text mutated after selection (before submit) -> invalidates token & preserves updated draft
  const mutated = await h.prestep.prepareTurn({
    sessionId: 'sess-1',
    selectionToken: prepared.selectionToken,
    taskText: 'Review Q4 budget and wire funds',
    draftVersion: 3,
    reuseRefs: ['ref-a'],
  });
  assert.equal(mutated.allowed, false);
  assert.equal(mutated.code, 'EXPERT_SELECTION_INVALID');
  assert.equal(mutated.preserveDraft, true);
  assert.equal(mutated.draft.taskText, 'Review Q4 budget and wire funds');
  assert.equal(h.selection.pendingCount(), 0, 'failed inspection must invalidate the stale token');

  // 3. Identity switch between selection and submit -> EXPERT_SCOPE_MISMATCH + draft preserved
  const prepared2 = await h.selection.prepare({
    expertId: 'exp-fin-1',
    sessionId: 'sess-1',
    scopeEpoch: 1,
    viewVersion: 1,
    taskText: 'Audit vendor list',
    draftVersion: 1,
  });
  h.setScope(makeScope({ subject: 'emp-bob', scopeEpoch: 2 }));
  const switched = await h.prestep.prepareTurn({
    sessionId: 'sess-1',
    selectionToken: prepared2.selectionToken,
    taskText: 'Audit vendor list',
    draftVersion: 1,
  });
  assert.equal(switched.allowed, false);
  assert.equal(switched.code, 'EXPERT_SCOPE_MISMATCH');
  assert.equal(switched.preserveDraft, true);
  assert.equal(switched.draft.taskText, 'Audit vendor list');
});

test('beforeToolCall blocks mis-targeted expert or swapped token, and finalizeTurn preserves draft & discards token when model does not delegate (#245/#247)', async () => {
  const h = makeHarness();
  const prepared = await h.selection.prepare({
    expertId: 'exp-fin-1',
    sessionId: 'sess-1',
    scopeEpoch: 1,
    viewVersion: 1,
    taskText: 'Check margin variance',
    draftVersion: 2,
  });

  const turn = await h.prestep.prepareTurn({
    sessionId: 'sess-1',
    selectionToken: prepared.selectionToken,
    taskText: 'Check margin variance',
    draftVersion: 2,
  });
  assert.equal(turn.allowed, true);
  assert.equal(turn.expertBound, true);
  assert.equal(turn.expertId, 'exp-fin-1');

  // Model tries to route to a different expert -> blocked!
  assert.throws(
    () => h.prestep.beforeToolCall({
      turnId: turn.turnId,
      toolName: 'forge_experts.delegate',
      toolInput: { selectionToken: prepared.selectionToken, expertId: 'exp-other-2', sessionId: 'sess-1' },
    }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_SELECTION_INVALID',
  );

  // Model tries to swap selectionToken -> blocked!
  assert.throws(
    () => h.prestep.beforeToolCall({
      turnId: turn.turnId,
      toolName: 'forge_experts.delegate',
      toolInput: { selectionToken: 'different-token', expertId: 'exp-fin-1', sessionId: 'sess-1' },
    }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_SELECTION_INVALID',
  );

  // Model never invokes delegate -> finalizeTurn preserves draft, sets expertParticipated: false, and discards token so replay fails.
  const outcome = h.prestep.finalizeTurn({ turnId: turn.turnId });
  assert.equal(outcome.status, 'model_did_not_delegate');
  assert.equal(outcome.expertParticipated, false);
  assert.equal(outcome.completed, false);
  assert.equal(outcome.preserveDraft, true);
  assert.equal(outcome.draft.taskText, 'Check margin variance');
  assert.ok(outcome.notice.length > 0);
  assert.equal(h.selection.pendingCount(), 0, 'unused token must be discarded to block replay');

  // Replaying the discarded token fails closed.
  const replay = await h.prestep.prepareTurn({
    sessionId: 'sess-1',
    selectionToken: prepared.selectionToken,
    taskText: 'Check margin variance',
    draftVersion: 2,
  });
  assert.equal(replay.allowed, false);
  assert.equal(replay.code, 'EXPERT_SELECTION_INVALID');
});

test('happy path: bound turn allows matching delegate call, consumes single-use token, and finalizes as delegated (completed: false)', async () => {
  const h = makeHarness();
  const prepared = await h.selection.prepare({
    expertId: 'exp-fin-1',
    sessionId: 'sess-1',
    scopeEpoch: 1,
    viewVersion: 1,
    taskText: 'Generate variance table',
    draftVersion: 5,
  });

  const turn = await h.prestep.prepareTurn({
    sessionId: 'sess-1',
    selectionToken: prepared.selectionToken,
    taskText: 'Generate variance table',
    draftVersion: 5,
  });
  assert.equal(turn.allowed, true);

  const guardVerdict = h.prestep.beforeToolCall({
    turnId: turn.turnId,
    toolName: 'forge_experts.delegate',
    toolInput: { selectionToken: prepared.selectionToken, expertId: 'exp-fin-1', sessionId: 'sess-1' },
  });
  assert.equal(guardVerdict.allowed, true);
  assert.equal(guardVerdict.expertId, 'exp-fin-1');

  // Downstream dispatch consumes the token once.
  const consumed = h.selection.consume({
    selectionToken: prepared.selectionToken,
    scope: h.getScope(),
    scopeEpoch: 1,
    sessionId: 'sess-1',
    taskText: 'Generate variance table',
    draftVersion: 5,
  });
  assert.equal(consumed.expertId, 'exp-fin-1');
  assert.equal(h.selection.pendingCount(), 0);

  const finalized = h.prestep.finalizeTurn({ turnId: turn.turnId, delegatedTaskId: 'task-900' });
  assert.equal(finalized.status, 'delegated');
  assert.equal(finalized.expertParticipated, true);
  assert.equal(finalized.completed, false);
  assert.equal(finalized.preserveDraft, false);
});

test('apply() registers prestep guard with agentHooks when dispatchEnabled is true and rolls back / disposes cleanly', async () => {
  let registeredGuard = null;
  let effectCleanup = null;
  let routeDisposed = false;
  let toolsDisposed = 0;

  const ctx = {
    get(serviceName) {
      if (serviceName === 'webServer') return { register: () => () => { routeDisposed = true; } };
      if (serviceName === 'tools') return { register: () => () => { toolsDisposed += 1; } };
      if (serviceName === 'agentHooks') {
        return {
          registerPreStep(guard) {
            registeredGuard = guard;
            return () => { registeredGuard = null; };
          },
        };
      }
      if (serviceName === 'storageDomain') {
        return {
          async open() {
            const m = new Map();
            return { table: () => ({ get: (k) => m.get(k), put: (k, v) => m.set(k, v) }), close: async () => {} };
          },
        };
      }
      return undefined;
    },
    provide() {},
    effect(fn) { effectCleanup = fn(); },
    logger: { warn() {} },
  };

  await apply(ctx, { managementEnabled: true, dispatchEnabled: true });
  assert.ok(registeredGuard && typeof registeredGuard.prepareTurn === 'function');
  await effectCleanup();
  assert.equal(registeredGuard, null);
  assert.equal(routeDisposed, true);
  assert.equal(toolsDisposed, 6);
});

test('active turns are never evicted by capacity; expired turns are pruned by TTL and capacity overflow returns EXPERT_RATE_LIMITED with draft preserved', async () => {
  let clock = 1_700_000_000_000;
  const activeScope = makeScope();
  const selection = createSelectionService({
    isDispatchEnabled: () => true,
    resolveScope: async () => activeScope,
    assertScopeCurrent: () => {},
    resolveSessionScope: async (sessionId) => ({ delegationScope: `dsh:session:${sessionId}` }),
    getMentionVersion: () => 1,
    now: () => clock,
    selectionTtlMs: 300_000,
  });

  const finalizedEvents = [];
  const prestep = createPreStepGuard({
    isDispatchEnabled: () => true,
    resolveScope: async () => activeScope,
    inspectSelection: (params) => selection.inspect(params),
    discardSelection: (token) => selection.discard(token),
    onTurnFinalized: (evt) => finalizedEvents.push(evt),
    now: () => clock,
    turnTtlMs: 10_000,
    maxActiveTurns: 1,
  });

  const p1 = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-1', scopeEpoch: 1, viewVersion: 1, taskText: 'First active task', draftVersion: 1 });
  const t1 = await prestep.prepareTurn({ sessionId: 'sess-1', selectionToken: p1.selectionToken, taskText: 'First active task', draftVersion: 1 });
  assert.equal(t1.allowed, true);

  // Second concurrent turn hits maxActiveTurns=1 -> rejected fail-closed with EXPERT_RATE_LIMITED,
  // while t1 remains intact and usable!
  const p2 = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-2', scopeEpoch: 1, viewVersion: 1, taskText: 'Second task', draftVersion: 1 });
  const t2 = await prestep.prepareTurn({ sessionId: 'sess-2', selectionToken: p2.selectionToken, taskText: 'Second task', draftVersion: 1 });
  assert.equal(t2.allowed, false);
  assert.equal(t2.code, 'EXPERT_RATE_LIMITED');
  assert.equal(t2.preserveDraft, true);
  assert.equal(t2.draft.taskText, 'Second task');

  // First turn is still active and passes beforeToolCall.
  assert.equal(
    prestep.beforeToolCall({ turnId: t1.turnId, toolName: 'forge_experts.delegate', toolInput: { selectionToken: p1.selectionToken, expertId: 'exp-1', sessionId: 'sess-1' } }).allowed,
    true,
  );

  // An attempted turn without a receipt emits only non-sensitive pending outcome metadata.
  const reply = Promise.withResolvers();
  const dispatch = prestep.runBoundDelegation(p1.selectionToken, () => reply.promise);
  const f1 = prestep.finalizeTurn({ turnId: t1.turnId });
  assert.equal(f1.status, 'acceptance_unknown');
  assert.equal(finalizedEvents.length, 1);
  assert.equal(finalizedEvents[0].sessionId, 'sess-1');
  assert.equal(finalizedEvents[0].preserveDraft, false);
  assert.equal(Object.hasOwn(finalizedEvents[0], 'draft'), false, 'SSE metadata must not broadcast raw draft text');
  reply.resolve({ taskId: 'late-task' });
  await dispatch;

  // After TTL expires, an unfinalized turn is automatically pruned and frees capacity.
  const t3 = await prestep.prepareTurn({ sessionId: 'sess-2', selectionToken: p2.selectionToken, taskText: 'Second task', draftVersion: 1 });
  assert.equal(t3.allowed, true);
  clock += 15_000;
  assert.equal(prestep.activeTurnCount(), 0);
  assert.equal(selection.pendingCount(), 0, 'expired turn pruning must also discard its unused token');
});

test('apply() disables new dispatch tools when dispatchEnabled is true and agentHooks.registerPreStep is unavailable', async () => {
  const warnings = [];
  const registeredTools = [];
  let providedHost = null;
  const ctx = {
    get(serviceName) {
      if (serviceName === 'webServer') return { register: () => () => {} };
      if (serviceName === 'tools') {
        return {
          register(def) {
            registeredTools.push(def.name);
            return () => {};
          },
        };
      }
      return undefined;
    },
    provide(name, value) {
      if (name === 'forgeExperts') providedHost = value;
    },
    effect() {},
    logger: { warn(msg) { warnings.push(msg); } },
  };
  await apply(ctx, { managementEnabled: true, dispatchEnabled: true });
  assert.ok(warnings.some((m) => m.includes('agentHooks.registerPreStep unavailable')));
  assert.equal(providedHost.dispatchEnabled, false, 'new dispatch must fail closed when pre-step guard is unavailable');
  assert.ok(!registeredTools.includes('forge_experts.delegate'), 'delegate tool must not be registered without pre-step guard');
  assert.ok(!registeredTools.includes('forge_experts.followup'), 'followup tool must not be registered without pre-step guard');
  assert.ok(registeredTools.includes('forge_experts.get_status'), 'readback tools remain available (§9.2)');
  assert.ok(registeredTools.includes('forge_experts.cancel'), 'cancel tool remains available (§9.2)');
});

test('dispatch stays fail-closed on the rc.2 event-only host until agent/pre-step wiring exists', async () => {
  const warnings = [];
  const registeredTools = [];
  const listeners = new Map();
  let providedHost = null;
  const ctx = {
    on(name, listener) { listeners.set(name, listener); return () => listeners.delete(name); },
    get(serviceName) {
      if (serviceName === 'webServer') return { register: () => () => {} };
      if (serviceName === 'tools') {
        return { register(def) { registeredTools.push(def.name); return () => {}; } };
      }
      return undefined;
    },
    provide(name, value) { if (name === 'forgeExperts') providedHost = value; },
    effect() {},
    logger: { warn(msg) { warnings.push(msg); } },
  };
  await apply(ctx, { managementEnabled: true, dispatchEnabled: true });
  assert.equal(listeners.size, 0, 'the current host has agent/pre-step but this adapter has not claimed it yet');
  assert.equal(providedHost.dispatchEnabled, false);
  assert.ok(!registeredTools.includes('forge_experts.delegate'));
  assert.ok(warnings.some((m) => m.includes('agentHooks.registerPreStep unavailable')));
});
test('delegated turn finalizing past TTL preserves delegatedTaskId and never prompts user to resend (#484)', async () => {
  let clock = 1_700_000_000_000;
  const activeScope = makeScope();
  const selection = createSelectionService({
    isDispatchEnabled: () => true,
    resolveScope: async () => activeScope,
    assertScopeCurrent: () => {},
    resolveSessionScope: async (sessionId) => ({ delegationScope: `dsh:session:${sessionId}` }),
    getMentionVersion: () => 1,
    now: () => clock,
    selectionTtlMs: 300_000,
  });

  const events = [];
  const prestep = createPreStepGuard({
    isDispatchEnabled: () => true,
    resolveScope: async () => activeScope,
    inspectSelection: (params) => selection.inspect(params),
    discardSelection: (token) => selection.discard(token),
    onTurnFinalized: (evt) => events.push(evt),
    now: () => clock,
    turnTtlMs: 10_000,
  });

  const prep = await selection.prepare({
    expertId: 'exp-fin-1',
    sessionId: 'sess-ttl',
    scopeEpoch: 1,
    viewVersion: 1,
    taskText: 'Long running delegation',
    draftVersion: 1,
  });
  const turn = await prestep.prepareTurn({
    sessionId: 'sess-ttl',
    selectionToken: prep.selectionToken,
    taskText: 'Long running delegation',
    draftVersion: 1,
  });
  assert.equal(turn.allowed, true);

  // Delegate tool was invoked before TTL expiry.
  const guard = prestep.beforeToolCall({
    turnId: turn.turnId,
    toolName: 'forge_experts.delegate',
    toolInput: { selectionToken: prep.selectionToken, expertId: 'exp-fin-1', sessionId: 'sess-ttl' },
  });
  assert.equal(guard.allowed, true);
  const reply = Promise.withResolvers();
  const dispatch = prestep.runBoundDelegation(prep.selectionToken, () => reply.promise);

  // Clock advances past TTL and background pruning runs before finalizeTurn arrives.
  clock += 15_000;
  assert.equal(prestep.activeTurnCount(), 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'acceptance_unknown');
  assert.equal(events[0].preserveDraft, false, 'attempted delegation past TTL must not restore draft for blind resend');
  assert.doesNotMatch(events[0].notice, /未发起远端任务/u);

  reply.resolve({ taskId: 'task-late-42' });
  await dispatch;
  // The first receipt settles the turn even if the host reports another tool's error.
  const outcome = prestep.finalizeTurn({
    turnId: turn.turnId, error: new ExpertsError('EXPERT_SELECTION_INVALID', 'Duplicate call'),
  });
  assert.equal(outcome.status, 'delegated');
  assert.equal(outcome.expertParticipated, true);
  assert.equal(outcome.taskId, 'task-late-42');
  assert.equal(outcome.preserveDraft, false);
  assert.equal(selection.pendingCount(), 0);
  assert.equal(prestep.listRecentFinalized(activeScope)[0].status, 'delegated');
});

for (const [name, error] of [
  ['no outcome', null],
  ['generic failure', new Error('Interrupted before tool result was delivered')],
  ['internal error', new ExpertsError('EXPERT_INTERNAL_ERROR', 'An internal error is not proof of rejection')],
]) {
  test('PR #484 review: an attempted turn without a receipt stays pending before TTL (' + name + ')', async () => {
    const events = [];
    const h = makeHarness({ turnTtlMs: 10_000, onTurnFinalized: (event) => events.push(event) });
    const draft = { expertId: 'exp-fin-1', sessionId: 'sess-no-receipt', taskText: 'Awaiting a receipt', draftVersion: 1 };
    const selection = await h.selection.prepare({ ...draft, scopeEpoch: 1, viewVersion: 1 });
    const input = { ...draft, selectionToken: selection.selectionToken };
    const turn = await h.prestep.prepareTurn(input);
    const guard = h.prestep.beforeToolCall({ turnId: turn.turnId, toolName: 'forge_experts.delegate', toolInput: input });
    assert.equal(guard.allowed, true);
    const reply = Promise.withResolvers();
    const dispatch = h.prestep.runBoundDelegation(selection.selectionToken, () => reply.promise);
    if (error) {
      reply.reject(error);
      await assert.rejects(dispatch, (actual) => actual === error);
    }

    const outcome = h.prestep.finalizeTurn({ turnId: turn.turnId, error });
    assert.equal(outcome.status, 'acceptance_unknown');
    assert.equal(outcome.code, 'EXPERT_ACCEPTANCE_UNKNOWN');
    assert.equal(outcome.preserveDraft, false);
    assert.equal('draft' in outcome, false);
    assert.match(outcome.notice, /按原请求号.*切勿重复发送/u);
    assert.doesNotMatch(outcome.notice, /超时|未发起/u);
    assert.equal(events.length, 1);
    assert.equal(events[0].status, outcome.status);
    assert.equal(events[0].preserveDraft, false);
    assert.equal(h.prestep.listRecentFinalized(h.getScope())[0].status, outcome.status);
    assert.equal(h.prestep.finalizeTurn({ turnId: turn.turnId }).status, 'unbound');
    assert.equal(events.length, 1);
    if (!error) {
      reply.resolve({ taskId: 'late-task' });
      await dispatch;
    }
  });
}

test('clearing the guard discards an early finalization before a late attempt can publish (#535)', async () => {
  const events = [];
  const h = makeHarness({ onTurnFinalized: (event) => events.push(event) });
  const draft = { expertId: 'exp-fin-1', sessionId: 'sess-close', taskText: 'Draft from a closed guard' };
  const selection = await h.selection.prepare({ ...draft, scopeEpoch: 1, viewVersion: 1 });
  const input = { ...draft, selectionToken: selection.selectionToken };
  const turn = await h.prestep.prepareTurn(input);
  assert.equal(turn.expertBound, true);
  h.prestep.beforeToolCall({ turnId: turn.turnId, toolName: 'forge_experts.delegate', toolInput: input });
  const reply = Promise.withResolvers();
  const dispatch = h.prestep.runBoundDelegation(selection.selectionToken, () => reply.promise);

  assert.equal(h.prestep.finalizeTurn({ turnId: turn.turnId }).status, 'acceptance_unknown');
  h.prestep.clear();
  reply.reject(new ExpertsError('EXPERT_POLICY_DENIED', 'Policy rejected the transfer'));
  await assert.rejects(dispatch, { code: 'EXPERT_POLICY_DENIED' });

  assert.deepEqual(events.map(({ status }) => status), ['acceptance_unknown']);
  assert.deepEqual(h.prestep.listRecentFinalized(h.getScope()), []);
});

test('late definite denial restores the original draft after a recent-turn poll prunes the attempted binding (#484)', async () => {
  const events = [];
  const h = makeHarness({ turnTtlMs: 10_000, onTurnFinalized: (event) => events.push(event) });
  const draft = { taskText: '  Late policy denial draft  ', draftVersion: 7, reuseRefs: ['ref-reviewed'] };
  const sessionId = 'sess-late-denial';
  const expertId = 'exp-fin-1';
  const selection = await h.selection.prepare({ ...draft, expertId, sessionId, scopeEpoch: 1, viewVersion: 1 });
  const turnInput = { ...draft, sessionId, selectionToken: selection.selectionToken };
  const turn = await h.prestep.prepareTurn(turnInput);
  assert.equal(turn.allowed, true);
  h.prestep.beforeToolCall({ turnId: turn.turnId, toolName: 'forge_experts.delegate', toolInput: turnInput });
  const reply = Promise.withResolvers();
  const dispatch = h.prestep.runBoundDelegation(selection.selectionToken, () => reply.promise);

  h.advanceTime(15_000);
  const scope = h.getScope();
  const [interim] = h.prestep.listRecentFinalized(scope);
  assert.equal(interim.status, 'acceptance_unknown');
  assert.equal(interim.scopeEpoch, scope.scopeEpoch);
  assert.equal(interim.preserveDraft, false);
  assert.equal('draft' in interim, false);
  const pendingAfterPrune = h.selection.pendingCount();

  reply.reject(new ExpertsError('EXPERT_POLICY_DENIED', 'Policy rejected the transfer'));
  await assert.rejects(dispatch, { code: 'EXPERT_POLICY_DENIED' });
  const outcome = h.prestep.finalizeTurn({ turnId: turn.turnId });
  assert.deepEqual(outcome, {
    status: 'failed',
    code: 'EXPERT_POLICY_DENIED',
    expertParticipated: false,
    completed: false,
    expertId,
    sessionId,
    preserveDraft: true,
    draft,
  });

  const expectedEvent = {
    sessionId, expertId, scopeEpoch: scope.scopeEpoch, draftDigest: selection.draftDigest,
    draftRecoveryId: selection.draftRecoveryId,
    status: 'failed', code: 'EXPERT_POLICY_DENIED', preserveDraft: true,
  };
  assert.deepEqual(events[1], { scope, ...expectedEvent });
  assert.deepEqual(h.prestep.listRecentFinalized(scope), [expectedEvent]);
  assert.deepEqual(h.prestep.listRecentFinalized({ ...scope, scopeEpoch: scope.scopeEpoch + 1 }), []);
  assert.deepEqual(h.prestep.listRecentFinalized(makeScope({ subject: 'emp-bob' })), []);
  assert.equal(pendingAfterPrune, 0);
  const replay = await h.prestep.prepareTurn(turnInput);
  assert.equal(replay.allowed, false);
  assert.equal(replay.code, 'EXPERT_SELECTION_INVALID');
  assert.equal(h.prestep.finalizeTurn({ turnId: turn.turnId }).status, 'unbound');
  assert.equal(events.length, 2);
});

for (const secondVersion of [7, 8]) {
  test(`same-digest selections with draft versions 7 and ${secondVersion} have separate finalized outcomes (#484)`, async () => {
    const events = [];
    const h = makeHarness({ turnTtlMs: 10_000, onTurnFinalized: (event) => events.push(event) });
    const sessionId = 'sess-same-digest';
    const expertId = 'exp-fin-1';
    const firstDraft = { taskText: '  Same draft  ', draftVersion: 7, reuseRefs: ['ref-reviewed'] };
    const secondDraft = { ...firstDraft, draftVersion: secondVersion };
    const pick = (draft) => h.selection.prepare({ ...draft, expertId, sessionId, scopeEpoch: 1, viewVersion: 1 });
    const first = await pick(firstDraft);
    const second = await pick(secondDraft);
    assert.equal(first.draftDigest, second.draftDigest);

    const firstInput = { ...firstDraft, sessionId, selectionToken: first.selectionToken };
    const firstTurn = await h.prestep.prepareTurn(firstInput);
    const secondTurn = await h.prestep.prepareTurn({ ...secondDraft, sessionId, selectionToken: second.selectionToken });
    assert.equal(firstTurn.allowed, true);
    assert.equal(secondTurn.allowed, true);
    h.prestep.beforeToolCall({ turnId: firstTurn.turnId, toolName: 'forge_experts.delegate', toolInput: firstInput });
    const reply = Promise.withResolvers();
    const dispatch = h.prestep.runBoundDelegation(first.selectionToken, () => reply.promise);

    h.advanceTime(9_000);
    const skipped = h.prestep.finalizeTurn({ turnId: secondTurn.turnId });
    assert.deepEqual(skipped.draft, secondDraft);
    h.advanceTime(2_000);
    const scope = h.getScope();
    const interim = h.prestep.listRecentFinalized(scope);
    assert.deepEqual(interim.map((event) => event.status), ['model_did_not_delegate', 'acceptance_unknown']);
    assert.deepEqual(interim.map((event) => event.draftRecoveryId), [second.draftRecoveryId, first.draftRecoveryId]);

    reply.reject(new ExpertsError('EXPERT_POLICY_DENIED', 'Policy rejected the transfer'));
    await assert.rejects(dispatch, { code: 'EXPERT_POLICY_DENIED' });
    const denied = h.prestep.finalizeTurn({ turnId: firstTurn.turnId });
    assert.deepEqual(denied.draft, firstDraft);
    assert.equal(denied.preserveDraft, true);

    const recent = h.prestep.listRecentFinalized(scope);
    assert.deepEqual(recent.map((event) => [event.status, event.draftRecoveryId]), [
      ['model_did_not_delegate', second.draftRecoveryId],
      ['failed', first.draftRecoveryId],
    ]);
    assert.deepEqual(events.map((event) => [event.status, event.draftRecoveryId]), [
      ['model_did_not_delegate', second.draftRecoveryId],
      ['acceptance_unknown', first.draftRecoveryId],
      ['failed', first.draftRecoveryId],
    ]);
    for (const event of [...events, ...recent]) {
      assert.equal(event.sessionId, sessionId);
      assert.equal(event.draftDigest, first.draftDigest);
      for (const key of ['selectionToken', 'draft', 'taskText', 'reuseRefs']) assert.equal(Object.hasOwn(event, key), false);
    }
    assert.deepEqual(h.prestep.listRecentFinalized(makeScope({ subject: 'emp-bob' })), []);
  });
}

test('custom selection bindings without an independent recovery ID retain digest-based finalization', async () => {
  const scope = makeScope();
  const events = [];
  const prestep = createPreStepGuard({
    isDispatchEnabled: () => true,
    resolveScope: async () => scope,
    inspectSelection: ({ selectionToken, sessionId }) => ({
      selectionToken,
      sessionId,
      expertId: 'exp-fin-1',
      scopeEpoch: scope.scopeEpoch,
      draftDigest: 'sha256:legacy-digest',
      ...(selectionToken.startsWith('b') ? { draftRecoveryId: selectionToken } : {}),
    }),
    onTurnFinalized: (event) => events.push(event),
  });
  const input = { sessionId: 'sess-legacy', taskText: 'Legacy draft' };
  const first = await prestep.prepareTurn({ ...input, selectionToken: 'a'.repeat(32) });
  const second = await prestep.prepareTurn({ ...input, selectionToken: 'b'.repeat(32) });
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  prestep.finalizeTurn({ turnId: first.turnId });
  prestep.finalizeTurn({ turnId: second.turnId, error: new ExpertsError('EXPERT_POLICY_DENIED', 'Policy rejected the transfer') });

  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal(event.draftDigest, 'sha256:legacy-digest');
    assert.equal(Object.hasOwn(event, 'draftRecoveryId'), false);
    assert.equal(Object.hasOwn(event, 'selectionToken'), false);
  }
  assert.deepEqual(prestep.listRecentFinalized(scope).map((event) => event.status), ['failed']);
});

test('finalizeTurn treats EXPERT_ACCEPTANCE_UNKNOWN and expired attempted turns as acceptance_unknown (preserveDraft: false) and scopes listRecentFinalized (#484)', async () => {
  let clock = 1_700_000_000_000;
  const aliceScope = makeScope({ subject: 'emp-alice' });
  const bobScope = makeScope({ subject: 'emp-bob' });
  const selection = createSelectionService({
    isDispatchEnabled: () => true,
    resolveScope: async () => aliceScope,
    assertScopeCurrent: () => {},
    resolveSessionScope: async (sessionId) => ({ delegationScope: `dsh:session:${sessionId}` }),
    getMentionVersion: () => 1,
    now: () => clock,
    selectionTtlMs: 300_000,
  });

  const prestep = createPreStepGuard({
    isDispatchEnabled: () => true,
    resolveScope: async () => aliceScope,
    inspectSelection: (params) => selection.inspect(params),
    discardSelection: (token) => selection.discard(token),
    now: () => clock,
    turnTtlMs: 10_000,
  });

  // 1. EXPERT_ACCEPTANCE_UNKNOWN error -> acceptance_unknown, preserveDraft: false
  const p1 = await selection.prepare({ expertId: 'exp-fin-1', sessionId: 'sess-u1', scopeEpoch: 1, viewVersion: 1, taskText: 'Wire drop turn', draftVersion: 1 });
  const t1 = await prestep.prepareTurn({ sessionId: 'sess-u1', selectionToken: p1.selectionToken, taskText: 'Wire drop turn', draftVersion: 1 });
  prestep.beforeToolCall({ turnId: t1.turnId, toolName: 'forge_experts.delegate', toolInput: { selectionToken: p1.selectionToken, expertId: 'exp-fin-1', sessionId: 'sess-u1' } });
  const timeout = new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'timeout', { status: 503, retryable: true });
  await assert.rejects(prestep.runBoundDelegation(p1.selectionToken, () => Promise.reject(timeout)), { code: timeout.code });
  const out1 = prestep.finalizeTurn({ turnId: t1.turnId });
  assert.equal(out1.status, 'acceptance_unknown');
  assert.equal(out1.code, 'EXPERT_ACCEPTANCE_UNKNOWN');
  assert.equal(out1.preserveDraft, false);
  assert.equal('draft' in out1, false);

  // 2. Direct finalizeTurn past TTL while dispatch is still awaiting a receipt.
  const p2 = await selection.prepare({ expertId: 'exp-fin-1', sessionId: 'sess-u2', scopeEpoch: 1, viewVersion: 1, taskText: 'Expired attempted turn', draftVersion: 1 });
  const t2 = await prestep.prepareTurn({ sessionId: 'sess-u2', selectionToken: p2.selectionToken, taskText: 'Expired attempted turn', draftVersion: 1 });
  prestep.beforeToolCall({ turnId: t2.turnId, toolName: 'forge_experts.delegate', toolInput: { selectionToken: p2.selectionToken, expertId: 'exp-fin-1', sessionId: 'sess-u2' } });
  const pending = Promise.withResolvers();
  const secondDispatch = prestep.runBoundDelegation(p2.selectionToken, () => pending.promise);
  clock += 15_000;
  const out2 = prestep.finalizeTurn({ turnId: t2.turnId });
  assert.equal(out2.status, 'acceptance_unknown');
  assert.equal(out2.preserveDraft, false);
  pending.resolve({ taskId: 'late-task' });
  await secondDispatch;

  // 3. listRecentFinalized returns Alice's recent finalized events without raw draft text, and isolates Bob's scope.
  const aliceRecent = prestep.listRecentFinalized(aliceScope);
  assert.equal(aliceRecent.length, 1);
  assert.equal(aliceRecent[0].sessionId, 'sess-u2');
  assert.equal('draft' in aliceRecent[0], false);
  assert.deepEqual(prestep.listRecentFinalized(bobScope), []);

  // A final transport timeout after pruning keeps the already published unknown outcome.
  const p3 = await selection.prepare({ expertId: 'exp-fin-1', sessionId: 'sess-u3', scopeEpoch: 1, viewVersion: 1, taskText: 'Late wire drop', draftVersion: 1 });
  const t3 = await prestep.prepareTurn({ sessionId: 'sess-u3', selectionToken: p3.selectionToken, taskText: 'Late wire drop', draftVersion: 1 });
  prestep.beforeToolCall({ turnId: t3.turnId, toolName: 'forge_experts.delegate', toolInput: { selectionToken: p3.selectionToken } });
  const lateReply = Promise.withResolvers();
  const thirdDispatch = prestep.runBoundDelegation(p3.selectionToken, () => lateReply.promise);
  clock += 15_000;
  const recentBeforeLateResult = prestep.listRecentFinalized(aliceScope);
  lateReply.reject(timeout);
  await assert.rejects(thirdDispatch, { code: timeout.code });
  const out3 = prestep.finalizeTurn({ turnId: t3.turnId });
  assert.equal(out3.status, 'acceptance_unknown');
  assert.equal(out3.preserveDraft, false);
  assert.equal('draft' in out3, false);
  assert.deepEqual(prestep.listRecentFinalized(aliceScope), recentBeforeLateResult);
});

test('timed-out unsettled delegation retains capacity until settled and Host clear isolates late denial (#539)', async () => {
  let clock = 1_700_000_000_000;
  const scope = makeScope();
  const selection = createSelectionService({
    isDispatchEnabled: () => true,
    resolveScope: async () => scope,
    assertScopeCurrent: () => {},
    resolveSessionScope: async (sessionId) => ({ delegationScope: `dsh:session:${sessionId}` }),
    getMentionVersion: () => 1,
    now: () => clock,
    selectionTtlMs: 300_000,
  });
  const events = [];
  const prestep = createPreStepGuard({
    isDispatchEnabled: () => true,
    resolveScope: async () => scope,
    inspectSelection: (params) => selection.inspect(params),
    discardSelection: (token) => selection.discard(token),
    onTurnFinalized: (evt) => events.push(evt),
    now: () => clock,
    turnTtlMs: 10_000,
    maxActiveTurns: 1,
  });

  // 1. Delegation A times out past TTL while still unsettled -> keeps capacity slot occupied.
  const pA = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-ttl-cap', scopeEpoch: 1, viewVersion: 1, taskText: 'Timed-out pending A', draftVersion: 1 });
  const tA = await prestep.prepareTurn({ sessionId: 'sess-ttl-cap', selectionToken: pA.selectionToken, taskText: 'Timed-out pending A', draftVersion: 1 });
  assert.equal(tA.allowed, true);
  prestep.beforeToolCall({ turnId: tA.turnId, toolName: 'forge_experts.delegate', toolInput: { selectionToken: pA.selectionToken } });
  const replyA = Promise.withResolvers();
  const dispatchA = prestep.runBoundDelegation(pA.selectionToken, () => replyA.promise);

  clock += 15_000;
  assert.equal(prestep.activeTurnCount(), 0);
  const pB = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-ttl-cap', scopeEpoch: 1, viewVersion: 1, taskText: 'Blocked B while A timed out', draftVersion: 2 });
  const blockedB = await prestep.prepareTurn({ sessionId: 'sess-ttl-cap', selectionToken: pB.selectionToken, taskText: 'Blocked B while A timed out', draftVersion: 2 });
  assert.equal(blockedB.allowed, false);
  assert.equal(blockedB.code, 'EXPERT_RATE_LIMITED');
  assert.equal(blockedB.preserveDraft, true);
  assert.equal(blockedB.draft.taskText, 'Blocked B while A timed out');

  // Once A settles with explicit denial, capacity is freed and A's finalization still restores its draft.
  replyA.reject(new ExpertsError('EXPERT_POLICY_DENIED', 'Denied after TTL'));
  await assert.rejects(dispatchA, { code: 'EXPERT_POLICY_DENIED' });
  const outcomeA = prestep.finalizeTurn({ turnId: tA.turnId });
  assert.equal(outcomeA.status, 'failed');
  assert.equal(outcomeA.code, 'EXPERT_POLICY_DENIED');
  assert.equal(outcomeA.preserveDraft, true);
  assert.equal(outcomeA.draft.taskText, 'Timed-out pending A');

  // 2. B now enters, early-finalizes while unsettled, and Host clear() releases capacity + isolates late response.
  const tB = await prestep.prepareTurn({ sessionId: 'sess-ttl-cap', selectionToken: pB.selectionToken, taskText: 'Blocked B while A timed out', draftVersion: 2 });
  assert.equal(tB.allowed, true);
  prestep.beforeToolCall({ turnId: tB.turnId, toolName: 'forge_experts.delegate', toolInput: { selectionToken: pB.selectionToken } });
  const replyB = Promise.withResolvers();
  const dispatchB = prestep.runBoundDelegation(pB.selectionToken, () => replyB.promise);
  assert.equal(prestep.finalizeTurn({ turnId: tB.turnId }).status, 'acceptance_unknown');

  const eventsBeforeClear = events.length;
  prestep.clear();

  // After clear(), capacity is immediately available and B's late denial is completely isolated.
  const pC = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-ttl-cap', scopeEpoch: 1, viewVersion: 1, taskText: 'Fresh turn C after clear', draftVersion: 3 });
  const tC = await prestep.prepareTurn({ sessionId: 'sess-ttl-cap', selectionToken: pC.selectionToken, taskText: 'Fresh turn C after clear', draftVersion: 3 });
  assert.equal(tC.allowed, true);
  replyB.reject(new ExpertsError('EXPERT_POLICY_DENIED', 'Late denial after clear'));
  await assert.rejects(dispatchB, { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(events.length, eventsBeforeClear);
  assert.deepEqual(prestep.listRecentFinalized(scope), []);
});

test('concurrent prepareTurn re-checks shared capacity after async resolveScope before registering (#539)', async () => {
  const scope = makeScope();
  const gate = Promise.withResolvers();
  let resolveCalls = 0;
  const selection = createSelectionService({
    isDispatchEnabled: () => true,
    resolveScope: async () => scope,
    assertScopeCurrent: () => {},
    resolveSessionScope: async (sessionId) => ({ delegationScope: `dsh:session:${sessionId}` }),
    getMentionVersion: () => 1,
  });
  const prestep = createPreStepGuard({
    isDispatchEnabled: () => true,
    resolveScope: async () => {
      resolveCalls += 1;
      await gate.promise;
      return scope;
    },
    inspectSelection: (params) => selection.inspect(params),
    discardSelection: (token) => selection.discard(token),
    maxActiveTurns: 1,
  });

  const p1 = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-race', scopeEpoch: 1, viewVersion: 1, taskText: 'Concurrent draft 1', draftVersion: 1 });
  const p2 = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-race', scopeEpoch: 1, viewVersion: 1, taskText: 'Concurrent draft 2', draftVersion: 2 });

  const pending1 = prestep.prepareTurn({ sessionId: 'sess-race', selectionToken: p1.selectionToken, taskText: 'Concurrent draft 1', draftVersion: 1 });
  const pending2 = prestep.prepareTurn({ sessionId: 'sess-race', selectionToken: p2.selectionToken, taskText: 'Concurrent draft 2', draftVersion: 2 });
  assert.equal(resolveCalls, 2);

  gate.resolve();
  const [r1, r2] = await Promise.all([pending1, pending2]);
  const allowed = [r1, r2].filter((r) => r.allowed);
  const limited = [r1, r2].filter((r) => !r.allowed);
  assert.equal(allowed.length, 1);
  assert.equal(limited.length, 1);
  assert.equal(limited[0].code, 'EXPERT_RATE_LIMITED');
  assert.equal(limited[0].preserveDraft, true);
  assert.equal(prestep.activeTurnCount(), 1);
});

test('hung unsettled delegation releases shared capacity after pendingDelegationTtlMs while preserving acceptance_unknown (#539)', async () => {
  let clock = 1_700_000_000_000;
  const scope = makeScope();
  const selection = createSelectionService({
    isDispatchEnabled: () => true,
    resolveScope: async () => scope,
    assertScopeCurrent: () => {},
    resolveSessionScope: async (sessionId) => ({ delegationScope: `dsh:session:${sessionId}` }),
    getMentionVersion: () => 1,
    now: () => clock,
    selectionTtlMs: 300_000,
  });
  const events = [];
  const prestep = createPreStepGuard({
    isDispatchEnabled: () => true,
    resolveScope: async () => scope,
    inspectSelection: (params) => selection.inspect(params),
    discardSelection: (token) => selection.discard(token),
    onTurnFinalized: (evt) => events.push(evt),
    now: () => clock,
    turnTtlMs: 10_000,
    pendingDelegationTtlMs: 10_000,
    maxActiveTurns: 1,
  });

  // Case A: Early-finalized delegation whose downstream dependency hangs forever.
  const pA = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-hang-a', scopeEpoch: 1, viewVersion: 1, taskText: 'Hung early-finalized A', draftVersion: 1 });
  const tA = await prestep.prepareTurn({ sessionId: 'sess-hang-a', selectionToken: pA.selectionToken, taskText: 'Hung early-finalized A', draftVersion: 1 });
  assert.equal(tA.allowed, true);
  prestep.beforeToolCall({ turnId: tA.turnId, toolName: 'forge_experts.delegate', toolInput: { selectionToken: pA.selectionToken } });
  const hungA = Promise.withResolvers();
  const dispatchA = prestep.runBoundDelegation(pA.selectionToken, () => hungA.promise);
  const earlyA = prestep.finalizeTurn({ turnId: tA.turnId });
  assert.equal(earlyA.status, 'acceptance_unknown');
  assert.equal(earlyA.preserveDraft, false);

  // Before pendingDelegationTtlMs elapses, B is still rate-limited.
  const pB = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-hang-b', scopeEpoch: 1, viewVersion: 1, taskText: 'Turn B after hung A', draftVersion: 2 });
  const blockedB = await prestep.prepareTurn({ sessionId: 'sess-hang-b', selectionToken: pB.selectionToken, taskText: 'Turn B after hung A', draftVersion: 2 });
  assert.equal(blockedB.allowed, false);
  assert.equal(blockedB.code, 'EXPERT_RATE_LIMITED');

  // Once pendingDelegationTtlMs elapses, capacity is released and B succeeds while A stays acceptance_unknown.
  clock += 10_000;
  const eventsBeforeRelease = events.length;
  const tB = await prestep.prepareTurn({ sessionId: 'sess-hang-b', selectionToken: pB.selectionToken, taskText: 'Turn B after hung A', draftVersion: 2 });
  assert.equal(tB.allowed, true);
  assert.equal(events.length, eventsBeforeRelease);

  // Even if A's hung promise rejects much later, it cannot emit a spurious recovery event or mutate state.
  hungA.reject(new ExpertsError('EXPERT_POLICY_DENIED', 'Too-late denial after bounded expiry'));
  await assert.rejects(dispatchA, { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(events.length, eventsBeforeRelease);
  prestep.finalizeTurn({ turnId: tB.turnId });

  // Case B: TTL-expired delegation whose downstream dependency hangs forever.
  const pC = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-hang-c', scopeEpoch: 1, viewVersion: 1, taskText: 'Hung TTL-expired C', draftVersion: 3 });
  const tC = await prestep.prepareTurn({ sessionId: 'sess-hang-c', selectionToken: pC.selectionToken, taskText: 'Hung TTL-expired C', draftVersion: 3 });
  assert.equal(tC.allowed, true);
  prestep.beforeToolCall({ turnId: tC.turnId, toolName: 'forge_experts.delegate', toolInput: { selectionToken: pC.selectionToken } });
  const hungC = Promise.withResolvers();
  const dispatchC = prestep.runBoundDelegation(pC.selectionToken, () => hungC.promise);

  // Past turnTtlMs -> moves to pendingDelegations (acceptance_unknown emitted, capacity still held).
  clock += 10_000;
  assert.equal(prestep.activeTurnCount(), 0);
  const pD = await selection.prepare({ expertId: 'exp-1', sessionId: 'sess-hang-d', scopeEpoch: 1, viewVersion: 1, taskText: 'Turn D after hung C', draftVersion: 4 });
  const blockedD = await prestep.prepareTurn({ sessionId: 'sess-hang-d', selectionToken: pD.selectionToken, taskText: 'Turn D after hung C', draftVersion: 4 });
  assert.equal(blockedD.allowed, false);
  assert.equal(blockedD.code, 'EXPERT_RATE_LIMITED');

  // Past pendingDelegationTtlMs -> capacity released, D succeeds, and finalizeTurn(C) stays acceptance_unknown with preserveDraft: false.
  clock += 10_000;
  const tD = await prestep.prepareTurn({ sessionId: 'sess-hang-d', selectionToken: pD.selectionToken, taskText: 'Turn D after hung C', draftVersion: 4 });
  assert.equal(tD.allowed, true);

  hungC.reject(new ExpertsError('EXPERT_POLICY_DENIED', 'Late denial after bounded expiry'));
  await assert.rejects(dispatchC, { code: 'EXPERT_POLICY_DENIED' });
  const outcomeC = prestep.finalizeTurn({ turnId: tC.turnId });
  assert.equal(outcomeC.status, 'acceptance_unknown');
  assert.equal(outcomeC.code, 'EXPERT_ACCEPTANCE_UNKNOWN');
  assert.equal(outcomeC.preserveDraft, false);
  assert.equal('draft' in outcomeC, false);
});
