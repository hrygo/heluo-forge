import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeHostAdapter, encodeNativeSelection } from '../src/native-host.mjs';
import { createPreStepGuard } from '../src/prestep.mjs';
import { createSelectionService } from '../src/selection.mjs';
import { createExpertToolBridge } from '../src/tool.mjs';
import { ExpertsError } from '../src/errors.mjs';

function makeHarness({ send, prepareTurn, readStatus, readResult } = {}) {
  let scope = { instanceId: 'inst-1', orgId: 'org-1', issuer: 'https://iam.corp.example', subject: 'employee-a', scopeEpoch: 1 };
  let signedIn = true;
  const agents = new Map();
  const listeners = new Map();
  const registeredTools = new Map();
  const calls = [];
  const finalized = [];
  const rejected = [];
  const ctx = {
    get(name) {
      return {
        agents,
        iam: { getSession: async () => ({ status: 'ready', signedIn, principal: { issuer: scope.issuer, subject: scope.subject } }) },
        tools: {
          register(definition) {
            assert.equal(typeof definition.execute, 'function');
            assert.equal(typeof definition.output.render, 'function');
            registeredTools.set(definition.name, definition);
            return () => registeredTools.delete(definition.name);
          },
        },
      }[name];
    },
    on(name, listener) {
      const group = listeners.get(name) ?? new Set();
      group.add(listener);
      listeners.set(name, group);
      return () => group.delete(listener);
    },
  };
  const adapter = createNativeHostAdapter({ ctx, onRejected: (event) => rejected.push(event) });
  const selection = createSelectionService({
    isDispatchEnabled: () => true,
    resolveScope: async () => scope,
    assertScopeCurrent: (epoch, expected) => assert.equal(JSON.stringify(expected), JSON.stringify(scope)),
    resolveSessionScope: adapter.resolveSessionScope,
  });
  const guard = createPreStepGuard({
    isDispatchEnabled: () => true,
    resolveScope: async () => scope,
    inspectSelection: selection.inspect,
    discardSelection: selection.discard,
    onTurnFinalized: (event) => finalized.push(event),
  });
  const bridge = createExpertToolBridge({
    isDispatchEnabled: () => true,
    dispatchTask: (input) => guard.runBoundDelegation(input.selectionToken, async () => {
      selection.consume({ ...input, scope, scopeEpoch: scope.scopeEpoch });
      calls.push(input);
      return send ? send(input) : { taskId: 'task-1', requestId: 'request-1', status: 'queued' };
    }),
    getTask: readStatus ?? (async ({ taskId }) => ({ taskId, status: 'running' })),
    getTaskResult: readResult ?? (async ({ taskId }) => ({ taskId, status: 'succeeded', summary: 'Expert result' })),
    reconcileByRequest: async () => ({ taskId: 'task-1', status: 'running' }),
    followupTask: async () => ({ taskId: 'task-1', status: 'queued' }),
    cancelTask: async () => ({ taskId: 'task-1', status: 'cancelling' }),
  });
  const host = { scope: { resolveForRequest: async () => scope }, prestep: prepareTurn ? { ...guard, prepareTurn } : guard };
  const dispose = adapter.install(host);
  for (const definition of bridge.getToolDefinitions()) adapter.registerTool(definition);

  async function emit(name, ...args) {
    for (const listener of listeners.get(name) ?? []) await listener(...args);
  }

  async function createAgent(id = 'session-1', { source = 'startup', header = {} } = {}) {
    const session = { id, header: { id, isSeeded: false, ...header } };
    const agent = { id, session };
    agents.set(id, agent);
    await emit('agent/created', { agent, source });
    return agent;
  }

  async function pick(agent, taskText = '  Review Q4\nKeep exact whitespace.  ') {
    return selection.prepare({ expertId: 'expert-1', sessionId: agent.id, scopeEpoch: scope.scopeEpoch, taskText });
  }

  function message(picked, taskText = '  Review Q4\nKeep exact whitespace.  ', source = { kind: 'user', rpcId: 'rpc-1' }) {
    return { id: 'message-1', role: 'user', source, content: [{ type: 'text', text: encodeNativeSelection({ selectionToken: picked.selectionToken, taskText }) }] };
  }

  async function step(agent, messages, { turn = 1, step: stepNumber = 1, next, signal = new AbortController().signal } = {}) {
    const payload = { agent, turn, step: stepNumber, messages, signal };
    const middleware = [...listeners.get('agent/pre-step')];
    return middleware[0](payload, next ?? (async () => ({ kind: 'enter', messages })));
  }

  function execute(agent, input, name = 'forge_experts_delegate', signal = new AbortController().signal) {
    return registeredTools.get(name).execute(input, { agent, signal });
  }

  function end(agent, turn = 1, kind = 'completed') {
    return emit('session/event', agent.session, { type: 'turn/end', data: { turn, reason: { kind } } });
  }

  return {
    adapter, guard, selection, registeredTools, calls, finalized, rejected, agents, listeners,
    createAgent, pick, message, step, execute, emit, end, dispose,
    getScope: () => scope,
    changeScope: (overrides) => { scope = { ...scope, ...overrides, scopeEpoch: scope.scopeEpoch + 1 }; },
    signOut: () => { signedIn = false; },
    signIn: () => { signedIn = true; },
  };
}

function delegateInput(agent, picked, taskText = '  Review Q4\nKeep exact whitespace.  ') {
  return { selectionToken: picked.selectionToken, taskPrompt: taskText };
}

test('native selection wire is exact, preserves whitespace, and refuses empty drafts', () => {
  const selectionToken = 'ab'.repeat(24);
  assert.equal(encodeNativeSelection({ selectionToken, taskText: ' hello\n ' }),
    `<forge-experts-selection token="${selectionToken}">\n hello\n `);
  assert.throws(() => encodeNativeSelection({ selectionToken, taskText: ' ' }), { code: 'EXPERT_SELECTION_INVALID' });
});

test('resumed roots use current IAM and unknown sessions fail closed', async () => {
  const harness = makeHarness();
  const agent = await harness.createAgent();
  assert.deepEqual(await harness.adapter.resolveSessionScope(agent.id, harness.getScope()), { delegationScope: 'org:org-1' });
  const resumed = await harness.createAgent('resumed', { source: 'resume' });
  assert.equal((await harness.pick(resumed)).sessionId, resumed.id);
  harness.agents.set('preexisting', { id: 'preexisting', session: { id: 'preexisting', header: { id: 'preexisting' } } });
  await assert.rejects(harness.adapter.resolveSessionScope('preexisting', harness.getScope()), { code: 'EXPERT_SCOPE_UNVERIFIED' });
  await assert.rejects(harness.adapter.resolveSessionScope('absent', harness.getScope()), { code: 'EXPERT_SCOPE_UNVERIFIED' });
});

test('verified root sessions use organization scope; unknown project contexts never widen to organization', async () => {
  const harness = makeHarness();
  const agent = await harness.createAgent();
  const picked = await harness.pick(agent);
  assert.equal(picked.delegationScope, 'org:org-1');
  assert.equal(picked.sessionId, agent.id);
  const project = await harness.createAgent('project', { header: { projectId: 'unmapped-project' } });
  await assert.rejects(harness.pick(project), { code: 'EXPERT_SCOPE_UNVERIFIED' });
  harness.changeScope({ projectId: 'unmapped-project' });
  await assert.rejects(harness.pick(agent), { code: 'EXPERT_SCOPE_UNVERIFIED' });
});

test('subagents and forks stay blocked while changed employees can make new selections', async () => {
  const harness = makeHarness();
  const agent = await harness.createAgent();
  const child = await harness.createAgent('child', { header: { origin: 'subagent', delegationDepth: 1 } });
  const fork = await harness.createAgent('fork', { header: { isSeeded: true } });
  await assert.rejects(harness.pick(child), { code: 'EXPERT_SCOPE_UNVERIFIED' });
  await assert.rejects(harness.pick(fork), { code: 'EXPERT_SCOPE_UNVERIFIED' });
  const oldScope = harness.getScope();
  harness.changeScope({ subject: 'employee-b' });
  await assert.rejects(harness.adapter.resolveSessionScope(agent.id, oldScope), { code: 'EXPERT_UNAUTHENTICATED' });
  assert.equal((await harness.pick(agent)).sessionId, agent.id);
});

test('sessions created before login require current IAM at selection', async () => {
  const harness = makeHarness();
  const owned = await harness.createAgent();
  harness.signOut();
  await assert.rejects(harness.pick(owned), { code: 'EXPERT_UNAUTHENTICATED' });
  const unowned = await harness.createAgent('unowned');
  await assert.rejects(harness.pick(unowned), { code: 'EXPERT_UNAUTHENTICATED' });
  harness.signIn();
  assert.equal((await harness.pick(unowned)).sessionId, unowned.id);
});

test('bound native user turn reaches the real bridge once and finalizes as accepted, never completed', async () => {
  const harness = makeHarness();
  const agent = await harness.createAgent();
  const picked = await harness.pick(agent);
  const user = harness.message(picked);
  const context = { id: 'context-1', role: 'user', source: { kind: 'file-change' }, content: [] };
  const decision = await harness.step(agent, [user], { next: async () => ({ kind: 'enter', messages: [user, context], startsRequestSeries: true }) });
  assert.equal(decision.startsRequestSeries, true);
  assert.equal(decision.messages[0], user);
  assert.equal(decision.messages[1], context);
  assert.equal(decision.messages[2].source.kind, 'forge-experts');
  assert.match(decision.messages[2].content[0].text, /Call forge_experts_delegate once/u);
  for (const value of Object.values(delegateInput(agent, picked))) {
    assert.ok(decision.messages[2].content[0].text.includes(JSON.stringify(value)));
  }
  const receipt = await harness.execute(agent, delegateInput(agent, picked));
  assert.equal(receipt.accepted, true);
  assert.equal(receipt.completed, false);
  await assert.rejects(harness.execute(agent, delegateInput(agent, picked)), { code: 'EXPERT_SELECTION_INVALID' });
  await harness.step(agent, [], { step: 2 });
  assert.equal(harness.finalized.length, 0);
  await harness.end(agent, 999);
  assert.equal(harness.finalized.length, 0);
  await harness.end(agent);
  await harness.end(agent);
  assert.equal(harness.finalized.length, 1);
  assert.equal(harness.finalized[0].status, 'delegated');
  assert.equal(harness.calls.length, 1);
  await assert.rejects(harness.execute(agent, delegateInput(agent, picked)), { code: 'EXPERT_SELECTION_INVALID' });
});

test('plain names, quoted markers, and tool or injected sources never authorize delegate execution', async () => {
  const harness = makeHarness();
  const agent = await harness.createAgent();
  const picked = await harness.pick(agent);
  for (const source of [{ kind: 'tool' }, { kind: 'file-change' }, { kind: 'user', principal: { kind: 'guest' } }]) {
    await harness.step(agent, [harness.message(picked, undefined, source)]);
    await assert.rejects(harness.execute(agent, delegateInput(agent, picked)), { code: 'EXPERT_SELECTION_INVALID' });
  }
  for (const text of ['hello @Expert', `quoted ${harness.message(picked).content[0].text}`]) {
    await harness.step(agent, [{ id: 'plain', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }]);
    await assert.rejects(harness.execute(agent, delegateInput(agent, picked)), { code: 'EXPERT_SELECTION_INVALID' });
  }
  assert.equal(harness.calls.length, 0);
});

test('malformed, forged, modified, and cross-session markers fail before outbound dispatch', async () => {
  for (const mode of ['malformed', 'forged', 'modified', 'cross-session', 'attachments']) {
    const harness = makeHarness();
    const agent = await harness.createAgent();
    const other = await harness.createAgent('other');
    const picked = await harness.pick(agent);
    const user = harness.message(picked);
    if (mode === 'malformed') user.content[0].text = '<forge-experts-selection token="NO">\ntext';
    if (mode === 'forged') user.content[0].text = encodeNativeSelection({ selectionToken: 'ff'.repeat(24), taskText: 'text' });
    if (mode === 'modified') user.content[0].text += 'changed';
    if (mode === 'attachments') user.content.push({ type: 'image' });
    await assert.rejects(harness.step(mode === 'cross-session' ? other : agent, [user]), { code: 'EXPERT_SELECTION_INVALID' });
    assert.equal(harness.calls.length, 0);
  }
});

test('execution identity cannot borrow another agent’s bound selection or replace the live agent', async () => {
  const harness = makeHarness();
  const agent = await harness.createAgent();
  const other = await harness.createAgent('other');
  const picked = await harness.pick(agent);
  await harness.step(agent, [harness.message(picked)]);
  await assert.rejects(harness.execute(other, delegateInput(agent, picked)), { code: 'EXPERT_SELECTION_INVALID' });
  await assert.rejects(harness.execute({ ...agent }, delegateInput(agent, picked)), { code: 'EXPERT_SELECTION_INVALID' });
  const aborted = AbortSignal.abort();
  await assert.rejects(harness.execute(agent, delegateInput(agent, picked), undefined, aborted), { name: 'AbortError' });
  assert.equal(harness.calls.length, 0);
});

test('downstream step rejection, message removal, turn error, and disposal finalize unused selections', async () => {
  for (const mode of ['reject', 'remove', 'error', 'dispose', 'session-dispose', 'agent-dispose']) {
    const harness = makeHarness();
    const agent = await harness.createAgent();
    const picked = await harness.pick(agent);
    const options = mode === 'reject' ? { next: async () => ({ kind: 'reject' }) }
      : mode === 'remove' ? { next: async () => ({ kind: 'enter', messages: [] }) } : {};
    if (mode === 'remove') await assert.rejects(harness.step(agent, [harness.message(picked)], options));
    else await harness.step(agent, [harness.message(picked)], options);
    if (mode === 'error') await harness.emit('agent/error', { agent, turn: 1, error: new Error('model failed') });
    if (mode === 'dispose') harness.dispose();
    if (mode === 'session-dispose') await harness.emit('session/disposed', agent.session);
    if (mode === 'agent-dispose') await harness.emit('agent/disposed', { agent });
    await harness.end(agent);
    assert.equal(harness.guard.activeTurnCount(), 0, mode);
    assert.equal(harness.selection.pendingCount(), 0, mode);
    assert.equal(harness.finalized.length, 1, mode);
    assert.equal(harness.finalized[0].preserveDraft, true, mode);
  }
});

test('a turn without delegation reports model_did_not_delegate and retains recovery metadata', async () => {
  const harness = makeHarness();
  const agent = await harness.createAgent();
  const picked = await harness.pick(agent);
  await harness.step(agent, [harness.message(picked)]);
  await harness.end(agent);
  assert.equal(harness.finalized[0].status, 'model_did_not_delegate');
  assert.equal(harness.finalized[0].draftRecoveryId, picked.draftRecoveryId);
  assert.equal(harness.finalized[0].preserveDraft, true);
});

test('pending dispatch finalization preserves acceptance_unknown until the real attempt settles', async () => {
  let settle;
  const pending = new Promise((resolve) => { settle = resolve; });
  const harness = makeHarness({ send: () => pending });
  const agent = await harness.createAgent();
  const picked = await harness.pick(agent);
  await harness.step(agent, [harness.message(picked)]);
  const receipt = harness.execute(agent, delegateInput(agent, picked));
  while (harness.calls.length === 0) await Promise.resolve();
  await harness.end(agent, 1, 'aborted');
  assert.equal(harness.finalized[0].status, 'acceptance_unknown');
  assert.equal(harness.finalized[0].preserveDraft, false);
  settle({ taskId: 'task-late', status: 'queued' });
  await receipt;
  assert.equal(harness.finalized.at(-1).status, 'delegated');
});

test('disposal while prepareTurn awaits cannot leak a late-created binding', async () => {
  let release;
  let entered;
  const waiting = new Promise((resolve) => { release = resolve; });
  const preparing = new Promise((resolve) => { entered = resolve; });
  let harness;
  harness = makeHarness({ prepareTurn: async (input) => {
    entered();
    await waiting;
    return harness.guard.prepareTurn(input);
  } });
  const agent = await harness.createAgent();
  const picked = await harness.pick(agent);
  const step = harness.step(agent, [harness.message(picked)]);
  await preparing;
  harness.dispose();
  release();
  await assert.rejects(step, { code: 'EXPERT_SELECTION_INVALID' });
  assert.equal(harness.guard.activeTurnCount(), 0);
  assert.equal(harness.selection.pendingCount(), 0);
  assert.equal(harness.finalized.length, 1);
});

test('cancellation after binding and downstream exceptions finalize the exact turn', async () => {
  for (const mode of ['abort', 'throw']) {
    const harness = makeHarness();
    const agent = await harness.createAgent();
    const picked = await harness.pick(agent);
    const controller = new AbortController();
    const step = harness.step(agent, [harness.message(picked)], {
      signal: controller.signal,
      next: async () => {
        if (mode === 'throw') throw new Error('another middleware failed');
        controller.abort();
        return { kind: 'enter', messages: [harness.message(picked)] };
      },
    });
    await assert.rejects(step);
    assert.equal(harness.finalized.length, 1);
    assert.equal(harness.finalized[0].preserveDraft, true);
    assert.equal(harness.guard.activeTurnCount(), 0);
    assert.equal(harness.calls.length, 0);
  }
});

test('turn-stopping is provisional; its notification cannot prematurely finalize a bound turn', async () => {
  const harness = makeHarness();
  const agent = await harness.createAgent();
  const picked = await harness.pick(agent);
  await harness.step(agent, [harness.message(picked)]);
  await harness.emit('agent/turn-stopping', { agent, turn: 1 });
  assert.equal(harness.finalized.length, 0);
  await harness.execute(agent, delegateInput(agent, picked));
  await harness.end(agent);
  assert.equal(harness.finalized[0].status, 'delegated');
});

test('downstream pre-step cannot reuse a selected message id with altered content, source, or duplicate messages', async () => {
  for (const mode of ['content', 'source', 'duplicate', 'in-place']) {
    const harness = makeHarness();
    const agent = await harness.createAgent();
    const picked = await harness.pick(agent);
    const user = harness.message(picked);
    await assert.rejects(harness.step(agent, [user], {
      next: async () => {
        if (mode === 'in-place') user.content[0].text += 'tampered';
        const replaced = mode === 'content' ? { ...user, content: [{ type: 'text', text: 'tampered' }] }
          : mode === 'source' ? { ...user, source: { kind: 'file-change' } } : user;
        return { kind: 'enter', messages: mode === 'duplicate' ? [user, user] : [replaced] };
      },
    }), { code: 'EXPERT_SELECTION_INVALID' });
    assert.equal(harness.guard.activeTurnCount(), 0);
    assert.equal(harness.finalized.length, 1);
    assert.equal(harness.finalized[0].preserveDraft, true);
    assert.equal(harness.calls.length, 0);
  }
});

test('native tools expose supported parameters, execute and canonical output', async () => {
  const harness = makeHarness();
  const agent = await harness.createAgent();
  assert.deepEqual([...harness.registeredTools.keys()].sort(), [
    'forge_experts_cancel',
    'forge_experts_delegate',
    'forge_experts_followup',
    'forge_experts_get_result',
    'forge_experts_get_status',
    'forge_experts_reconcile',
    'forge_experts_wait_result',
  ]);
  const statusTool = harness.registeredTools.get('forge_experts_get_status');
  assert.equal(statusTool.parameters.properties.taskId.type, 'string');
  assert.equal(statusTool.parameters.properties.taskId.minLength, undefined);
  assert.equal(statusTool.handler, undefined);
  const value = await statusTool.execute({ taskId: 'task-1' }, { agent, signal: new AbortController().signal });
  assert.deepEqual(value, { taskId: 'task-1', status: 'running' });
  assert.deepEqual(statusTool.output.render({}, value), [{ type: 'text', text: JSON.stringify(value) }]);
  harness.dispose();
  assert.ok([...harness.listeners.values()].every((group) => group.size === 0));
  await assert.rejects(harness.execute(agent, { taskId: 'task-1' }, 'forge_experts_get_status'), { code: 'EXPERT_SELECTION_INVALID' });
});

test('execution context isolates trusted agents and cancellation across concurrent asynchronous tool calls', async () => {
  const harness = makeHarness();
  const first = await harness.createAgent();
  const second = await harness.createAgent('second');
  const firstController = new AbortController();
  const secondController = new AbortController();
  const seen = [];
  let release;
  let ready;
  const pending = new Promise((resolve) => { release = resolve; });
  const entered = new Promise((resolve) => { ready = resolve; });
  const stop = harness.adapter.registerTool({
    name: 'context_probe',
    description: 'Inspect execution context',
    inputSchema: { type: 'object' },
    handler: async () => {
      const before = harness.adapter.getExecutionContext();
      seen.push(before);
      if (seen.length === 2) ready();
      await pending;
      assert.equal(harness.adapter.getExecutionContext(), before);
      assert.equal(Object.isFrozen(before), true);
      return { agentId: before.agent.id, aborted: before.signal.aborted };
    },
  });
  assert.equal(harness.adapter.getExecutionContext(), undefined);
  const firstCall = harness.execute(first, { agent: second, signal: 'forged' }, 'context_probe', firstController.signal);
  const secondCall = harness.execute(second, {}, 'context_probe', secondController.signal);
  await entered;
  assert.equal(harness.adapter.getExecutionContext(), undefined);
  firstController.abort();
  release();
  const [firstResult, secondResult] = await Promise.all([firstCall, secondCall]);
  assert.deepEqual(firstResult, { agentId: first.id, aborted: true });
  assert.deepEqual(secondResult, { agentId: second.id, aborted: false });
  assert.equal(harness.adapter.getExecutionContext(), undefined);
  stop();
});

test('DSH drafts the prompt while the bound session and original text stay under host control', async () => {
  let sent;
  const harness = makeHarness({ send: input => {
    sent = { ...input, taskPrompt: harness.adapter.getExecutionContext().taskPrompt };
    return { taskId: 'task-1', requestId: 'request-1', status: 'queued' };
  } });
  const agent = await harness.createAgent();
  const picked = await harness.pick(agent, '只考虑短期');
  await harness.step(agent, [harness.message(picked, '只考虑短期')]);
  const input = { selectionToken: picked.selectionToken, taskPrompt: '为青松项目的80万元闲置资金提供低风险短期建议。' };
  for (const extra of [{ expertId: 'other' }, { sessionId: 'other' }, { taskPrompt: ' ' }, { taskPrompt: 'deliverable:internal' }]) {
    await assert.rejects(harness.execute(agent, { ...input, ...extra }), { code: 'EXPERT_SELECTION_INVALID' });
  }
  assert.equal(harness.calls.length, 0);
  await harness.execute(agent, input);
  assert.equal(sent.taskText, '只考虑短期');
  assert.equal(sent.taskPrompt, input.taskPrompt);
  assert.equal(sent.sessionId, agent.id);
  harness.dispose();
});

test('native technical prompts reach the bound handler', async () => {
  const harness = makeHarness();
  try {
    const agent = await harness.createAgent();
    const picked = await harness.pick(agent);
    await harness.step(agent, [harness.message(picked)]);
    await harness.execute(agent, { ...delegateInput(agent, picked),
      taskPrompt: 'Explain password and token rotation at https://corp.example/docs for abcdef0123456789abcdef0123456789' });
    assert.equal(harness.calls.length, 1);
  } finally { harness.dispose(); }
});

test('native wait reads a finished result and respects cancellation while pending', async () => {
  let status = 'completed';
  const harness = makeHarness({ readStatus: async ({ taskId }) => ({ taskId, status }) });
  try {
    const agent = await harness.createAgent();
    const wait = signal => harness.execute(agent, { taskId: 'task-1' }, 'forge_experts_wait_result', signal);
    assert.equal((await wait()).summary, 'Expert result');
    status = 'running';
    const controller = new AbortController();
    const pending = wait(controller.signal);
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    status = 'failed';
    assert.equal((await wait()).status, 'failed');
  } finally { harness.dispose(); }
});

test('native wait never returns an unversioned or later result for a known generation', async () => {
  for (const runGeneration of [undefined, 3]) {
    const harness = makeHarness({
      readStatus: async ({ taskId }) => ({ taskId, status: 'completed', runGeneration: 2 }),
      readResult: async ({ taskId }) => ({ taskId, status: 'completed', runGeneration }),
    });
    try {
      const agent = await harness.createAgent();
      await assert.rejects(harness.execute(agent, { taskId: 'task-1' }, 'forge_experts_wait_result'),
        { code: 'EXPERT_SELECTION_INVALID' });
    } finally { harness.dispose(); }
  }
});
