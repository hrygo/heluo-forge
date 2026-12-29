import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_WAITING_USER_NOTICE,
  EXPERT_TOOL_NAMES,
  createExpertToolBridge,
  projectExpertResultEnvelope,
} from '../src/tool.mjs';
import { apply } from '../src/index.mjs';
import { ExpertsError } from '../src/errors.mjs';
import { encodeNativeSelection } from '../src/native-host.mjs';

function makeBridge({ dispatchEnabled = true, overrides = {} } = {}) {
  const calls = {
    dispatchTask: [],
    getTask: [],
    getTaskResult: [],
    reconcileByRequest: [],
    followupTask: [],
    cancelTask: [],
  };

  const bridge = createExpertToolBridge({
    isDispatchEnabled: () => dispatchEnabled,
    dispatchTask: async (body) => {
      calls.dispatchTask.push(body);
      return {
        taskId: 'task-101',
        requestId: 'req-101',
        status: 'queued',
        originSessionRef: body.sessionId,
      };
    },
    getTask: async (params) => {
      calls.getTask.push(params);
      return { taskId: params.taskId, status: 'running', runId: 'run-1', runGeneration: 1 };
    },
    getTaskResult: async (params) => {
      calls.getTaskResult.push(params);
      return {
        taskId: params.taskId,
        runId: 'run-1',
        runGeneration: 2,
        resultVersion: 3,
        status: 'succeeded',
        summary: 'Expert analysis complete',
        rawResult: 'Full raw expert transcript...',
        sources: [
          { title: 'Authorized Doc', uri: 'https://docs.example.test/a', authorized: true },
          { title: 'Restricted Doc', uri: 'https://docs.example.test/secret', authorized: false },
          { title: 'Untagged Doc', uri: 'https://docs.example.test/untagged' },
          { title: 'Truthy String Flag', uri: 'https://docs.example.test/truthy', authorized: 'true' },
          'https://docs.example.test/bare-string',
        ],
        artifacts: [
          { name: 'report.md', authorized: true },
          { name: 'internal-dump.json', authorized: false },
          { name: 'untagged-artifact.txt' },
          'bare-artifact.txt',
        ],
      };
    },
    reconcileByRequest: async (params) => {
      calls.reconcileByRequest.push(params);
      return { taskId: 'task-101', status: 'queued', correlation: { originSessionRef: 'sess-1', expertId: 'exp-1' } };
    },
    followupTask: async (params) => {
      calls.followupTask.push(params);
      return { taskId: params.taskId, status: 'queued', runGeneration: 2 };
    },
    cancelTask: async (params) => {
      calls.cancelTask.push(params);
      return { taskId: params.taskId, status: 'cancelling' };
    },
    ...overrides,
  });

  return { bridge, calls };
}

test('hallucinated LLM delegate call without selectionToken fails closed with EXPERT_SELECTION_INVALID and zero outbound calls', async () => {
  const { bridge, calls } = makeBridge({ dispatchEnabled: true });

  await assert.rejects(
    () => bridge.delegate({ sessionId: 'sess-1', taskText: 'Analyze Q4 pipeline' }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_SELECTION_INVALID',
  );
  await assert.rejects(
    () => bridge.delegate({ selectionToken: '   ', sessionId: 'sess-1', taskText: 'Analyze Q4 pipeline' }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_SELECTION_INVALID',
  );
  assert.equal(calls.dispatchTask.length, 0);
});

test('delegate returns explicit acceptance receipt with completed: false', async () => {
  const { bridge, calls } = makeBridge({ dispatchEnabled: true });
  const receipt = await bridge.delegate({
    selectionToken: 'sel-valid-1',
    sessionId: 'sess-1',
    taskText: 'Review architecture draft',
  });

  assert.equal(calls.dispatchTask.length, 1);
  assert.equal(receipt.taskId, 'task-101');
  assert.equal(receipt.status, 'queued');
  assert.equal(receipt.accepted, true);
  assert.equal(receipt.completed, false);
});

test('dispatchEnabled: false fails closed on delegate/followup while keeping status/result/reconcile/cancel open (§9.2)', async () => {
  const { bridge, calls } = makeBridge({ dispatchEnabled: false });

  await assert.rejects(
    () => bridge.delegate({ selectionToken: 'sel-1', sessionId: 'sess-1', taskText: 'hi' }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_DISPATCH_DISABLED',
  );
  await assert.rejects(
    () => bridge.followup({ taskId: 'task-101', taskText: 'more info' }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_DISPATCH_DISABLED',
  );
  assert.equal(calls.dispatchTask.length, 0);
  assert.equal(calls.followupTask.length, 0);

  const status = await bridge.getStatus({ taskId: 'task-101' });
  const result = await bridge.getResult({ taskId: 'task-101' });
  const reconciled = await bridge.reconcile({ requestId: 'req-101' });
  const cancelled = await bridge.cancel({ taskId: 'task-101' });

  assert.equal(status.status, 'running');
  assert.equal(result.taskId, 'task-101');
  assert.equal(reconciled.taskId, 'task-101');
  assert.equal(cancelled.externalActionsNotReverted, true);

  const defs = bridge.getToolDefinitions();
  assert.deepEqual(defs.map((d) => d.name), [
    EXPERT_TOOL_NAMES.STATUS,
    EXPERT_TOOL_NAMES.RESULT,
    EXPERT_TOOL_NAMES.RECONCILE,
    EXPERT_TOOL_NAMES.CANCEL,
  ]);
  for (const def of defs) {
    assert.equal(def.inputSchema?.type, 'object');
    assert.ok(Array.isArray(def.inputSchema?.required) && def.inputSchema.required.length > 0);
  }
});

test('getResult projects #247 synthesis envelope with fail-closed authorized filtering and waiting_user read-only notice', async () => {
  const { bridge } = makeBridge({ dispatchEnabled: true });
  const envelope = await bridge.getResult({ taskId: 'task-101' });

  assert.equal(envelope.rawResultCollapsed, true);
  assert.equal(envelope.synthesizedByMainAssistant, false);
  assert.equal(envelope.waitingUserNotice, null);
  assert.deepEqual(envelope.attribution, {
    role: 'expert',
    taskId: 'task-101',
    runId: 'run-1',
    runGeneration: 2,
    resultVersion: 3,
    status: 'succeeded',
  });
  // Fail-closed: only entries with explicit `authorized === true` survive;
  // untagged objects, non-boolean truthy flags, and bare strings are dropped.
  assert.equal(envelope.sources.length, 1);
  assert.equal(envelope.sources[0].title, 'Authorized Doc');
  assert.equal(envelope.artifacts.length, 1);
  assert.equal(envelope.artifacts[0].name, 'report.md');

  const waiting = projectExpertResultEnvelope({
    taskId: 'task-202',
    runId: 'run-9',
    runGeneration: 1,
    resultVersion: 1,
    status: 'waiting_user',
    summary: 'Need confirmation on target region',
    waitingUserPrompt: 'Please confirm whether to target ap-northeast-1.',
  });
  assert.equal(waiting.rawResultCollapsed, true);
  assert.deepEqual(waiting.waitingUserNotice, {
    readOnly: true,
    message: 'Please confirm whether to target ap-northeast-1.',
  });

  const waitingDefault = projectExpertResultEnvelope({
    taskId: 'task-203',
    status: 'waiting_user',
  });
  assert.deepEqual(waitingDefault.waitingUserNotice, {
    readOnly: true,
    message: DEFAULT_WAITING_USER_NOTICE,
  });

  // Delegra Stage B2 returns summary/rawResult nested under `result` rather than top-level.
  const nestedDelegra = projectExpertResultEnvelope({
    taskId: 'task-204',
    runId: 'run-10',
    runGeneration: 1,
    resultVersion: 2,
    status: 'completed',
    result: {
      summary: 'Q4 营收同比增长 18%',
      rawResult: 'Full Delegra ledger breakdown...',
    },
    sources: [{ id: 's1', authorized: true }],
    artifacts: [{ id: 'a1', label: 'q4.pdf', authorized: true }],
  });
  assert.equal(nestedDelegra.summary, 'Q4 营收同比增长 18%');
  assert.equal(nestedDelegra.rawResult, 'Full Delegra ledger breakdown...');
  assert.equal(nestedDelegra.rawResultCollapsed, true);
  assert.equal(nestedDelegra.sources.length, 1);
  assert.equal(nestedDelegra.artifacts.length, 1);
});

test('null/undefined downstream responses map to EXPERT_TASK_NOT_FOUND (404) while malformed non-object payloads remain EXPERT_INTERNAL_ERROR (500)', async () => {
  const { bridge: nullBridge } = makeBridge({
    dispatchEnabled: true,
    overrides: {
      getTask: async () => null,
      getTaskResult: async () => null,
      reconcileByRequest: async () => undefined,
      cancelTask: async () => null,
    },
  });

  await assert.rejects(
    () => nullBridge.getStatus({ taskId: 'task-missing' }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_TASK_NOT_FOUND' && err.status === 404,
  );
  await assert.rejects(
    () => nullBridge.getResult({ taskId: 'task-missing' }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_TASK_NOT_FOUND' && err.status === 404,
  );
  await assert.rejects(
    () => nullBridge.reconcile({ requestId: 'req-missing' }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_TASK_NOT_FOUND' && err.status === 404,
  );
  await assert.rejects(
    () => nullBridge.cancel({ taskId: 'task-missing' }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_TASK_NOT_FOUND' && err.status === 404,
  );

  const { bridge: corruptBridge } = makeBridge({
    dispatchEnabled: true,
    overrides: {
      getTaskResult: async () => 'not-an-object',
    },
  });
  await assert.rejects(
    () => corruptBridge.getResult({ taskId: 'task-corrupt' }),
    (err) => err instanceof ExpertsError && err.code === 'EXPERT_INTERNAL_ERROR' && err.status === 500,
  );
});

test('cancel explicitly reports externalActionsNotReverted: true', async () => {
  const { bridge } = makeBridge({ dispatchEnabled: true });
  const cancelled = await bridge.cancel({ taskId: 'task-101' });
  assert.equal(cancelled.taskId, 'task-101');
  assert.equal(cancelled.status, 'cancelling');
  assert.equal(cancelled.externalActionsNotReverted, true);
});

test('apply() registers restricted expert tools when dispatchEnabled is true and unregisters on ctx.effect teardown', async () => {
  const registered = new Map();
  let effectCleanup = null;
  let routeDisposed = false;

  const ctx = {
    get(serviceName) {
      if (serviceName === 'webServer') {
        return {
          register() {
            return () => {
              routeDisposed = true;
            };
          },
        };
      }
      if (serviceName === 'tools') {
        return {
          register(def) {
            registered.set(def.name, def);
            return () => {
              registered.delete(def.name);
            };
          },
        };
      }
      if (serviceName === 'agentHooks') {
        return {
          registerPreStep() {
            return () => {};
          },
        };
      }
      if (serviceName === 'storageDomain') {
        return {
          async open() {
            const store = new Map();
            return {
              table: () => ({
                get: (k) => store.get(k),
                put: (k, v) => { store.set(k, v); },
              }),
              close: async () => {},
            };
          },
        };
      }
      return undefined;
    },
    provide() {},
    effect(fn) {
      effectCleanup = fn();
    },
    logger: { warn() {} },
  };

  await apply(ctx, { managementEnabled: true, dispatchEnabled: true });
  assert.equal(registered.size, 6);
  assert.ok(registered.has(EXPERT_TOOL_NAMES.DELEGATE));
  assert.ok(registered.has(EXPERT_TOOL_NAMES.RESULT));
  assert.ok(registered.has(EXPERT_TOOL_NAMES.CANCEL));
  const legacyDelegate = registered.get(EXPERT_TOOL_NAMES.DELEGATE);
  assert.deepEqual([...legacyDelegate.inputSchema.required].sort(), ['selectionToken', 'sessionId', 'taskText']);
  assert.equal(legacyDelegate.inputSchema.properties.contextSummary, undefined);
  assert.equal(typeof legacyDelegate.handler, 'function');

  await effectCleanup();
  assert.equal(registered.size, 0);
  assert.equal(routeDisposed, true);
});

test('apply() logs warn when tool registry is unavailable and rolls back partial registrations on throw', async () => {
  const warnings = [];
  const ctxMissingRegistry = {
    get(serviceName) {
      if (serviceName === 'webServer') return { register: () => () => {} };
      return undefined;
    },
    provide() {},
    effect() {},
    logger: { warn(msg) { warnings.push(msg); } },
  };
  await apply(ctxMissingRegistry, { managementEnabled: true, dispatchEnabled: true });
  assert.ok(warnings.some((m) => m.includes('tool registry unavailable')));

  const registered = new Set();
  let routeDisposed = false;
  let count = 0;
  const ctxThrowingRegistry = {
    get(serviceName) {
      if (serviceName === 'webServer') {
        return {
          register() {
            return () => { routeDisposed = true; };
          },
        };
      }
      if (serviceName === 'tools') {
        return {
          register(def) {
            count += 1;
            if (count === 3) throw new Error('registry full');
            registered.add(def.name);
            return () => { registered.delete(def.name); };
          },
        };
      }
      return undefined;
    },
    provide() {},
    effect() {},
    logger: { warn() {} },
  };

  await assert.rejects(
    () => apply(ctxThrowingRegistry, { managementEnabled: true, dispatchEnabled: true }),
    /registry full/u,
  );
  assert.equal(registered.size, 0);
  assert.equal(routeDisposed, true);
});

test('apply() does not register tools when dispatchEnabled is false', async () => {
  const registered = [];
  const ctx = {
    get(serviceName) {
      if (serviceName === 'webServer') return { register: () => () => {} };
      if (serviceName === 'tools') {
        return {
          register(def) {
            registered.push(def.name);
            return () => {};
          },
        };
      }
      return undefined;
    },
    provide() {},
    effect() {},
    logger: { warn() {} },
  };

  await apply(ctx, { managementEnabled: true, dispatchEnabled: false });
  assert.deepEqual(registered, []);
});

test('apply() mounts native DSH events and strict tool contracts without an agentHooks service', async () => {
  const registered = new Map();
  const listeners = new Map();
  const effects = [];
  const services = new Map([
    ['webServer', { register: () => () => {} }],
    ['agents', { get: () => undefined }],
    ['tools', {
      register(definition) {
        assert.equal(typeof definition.execute, 'function');
        assert.equal(typeof definition.output?.render, 'function');
        assert.equal(definition.parameters?.type, 'object');
        assert.equal(definition.handler, undefined);
        registered.set(definition.name, definition);
        return () => registered.delete(definition.name);
      },
    }],
    ['storageDomain', {
      open: async () => ({ table: () => ({ get: () => undefined, put: async () => {} }), close: async () => {} }),
    }],
  ]);
  const ctx = {
    get: (name) => services.get(name),
    provide: (name, value) => services.set(name, value),
    on(name, listener) {
      listeners.set(name, listener);
      return () => listeners.delete(name);
    },
    effect: (register) => effects.push(register()),
    logger: { warn() {} },
  };
  await apply(ctx, { managementEnabled: true, dispatchEnabled: true });
  assert.equal(services.get('forgeExperts').dispatchEnabled, true);
  assert.equal(registered.size, 7);
  assert.ok(registered.has('forge_experts_wait_result'));
  assert.equal(typeof listeners.get('agent/pre-step'), 'function');
  assert.equal(listeners.has('agent/created'), false);
  for (const dispose of effects.reverse()) await dispose();
  assert.equal(registered.size, 0);
  assert.equal(listeners.size, 0);
});

async function nativeWiringHarness(context, { missing, dispatchEnabled = true } = {}) {
  let scope = { instanceId: 'instance-1', orgId: 'org-1', issuer: 'https://iam.corp.example', subject: 'employee-1' };
  const agents = new Map();
  const listeners = new Map();
  const registered = new Map();
  const tables = new Map();
  const effects = [];
  const policyCalls = [];
  const sends = [];
  let routeActive = false;
  const services = new Map([
    ['agents', agents],
    ['iam', { getSession: () => ({ state: 'ready', ...scope }) }],
    ['connection', { requestRejection: () => undefined }],
    ['webServer', { register() { routeActive = true; return () => { routeActive = false; }; } }],
    ['storageDomain', {
      async open(spec) {
        return {
          table(name) {
            const key = `${spec.name}:${name}`;
            if (!tables.has(key)) tables.set(key, new Map());
            const rows = tables.get(key);
            return { get: (row) => rows.get(row), put: (row, value) => rows.set(row, value) };
          },
          close: async () => {},
        };
      },
    }],
    ['tools', {
      register(definition) {
        assert.equal(typeof definition.output?.render, 'function', 'native SDK requires output.render');
        assert.equal(typeof definition.execute, 'function');
        assert.equal(definition.parameters?.type, 'object');
        registered.set(definition.name, definition);
        return () => registered.delete(definition.name);
      },
    }],
    ['policy', {
      catalog: new Map([
        ['expert.dispatch', { action: 'expert.dispatch', target: 'expert', category: 'remote-write' }],
        ['expert.followup', { action: 'expert.followup', target: 'expert-task', category: 'remote-write' }],
      ]),
      async executeAction(commandContext, action, execution, operation) {
        policyCalls.push({ ctx: commandContext, action, execution });
        return operation();
      },
    }],
  ]);
  services.delete(missing);
  const ctx = {
    get: (name) => services.get(name),
    provide: (name, value) => services.set(name, value),
    on(name, listener) {
      listeners.set(name, listener);
      return () => listeners.delete(name);
    },
    effect: (register) => effects.push(register()),
    logger: { warn() {} },
  };
  await apply(ctx, {
    managementEnabled: true,
    dispatchEnabled,
    resolveDelegraScope: async () => scope,
    verifyOrgCallable: async () => ({ callableInOrg: true, authContinuityDigest: 'continuity-1' }),
    checkDelegraSessionScope: async () => ({
      scope, scopeVerified: true,
      results: [{ expertId: 'expert-1', callableInScope: true, acceptingTasks: 'accepting', authContinuityDigest: 'continuity-1' }],
    }),
    createDelegraTask: async (input) => { sends.push(input); return { taskId: 'task-1', status: 'queued' }; },
    createDelegraFollowup: async (input) => { sends.push(input); return { taskId: input.taskId, status: 'queued' }; },
  });
  context.after(async () => { for (const dispose of effects.reverse()) await dispose(); });
  const host = services.get('forgeExperts');
  async function createAgent(id) {
    const agent = { id, session: { id, header: { id, isSeeded: false } }, ctx: { name: id } };
    agents.set(id, agent);
    return agent;
  }
  async function delegate(agent, { taskText = 'Approved task', contextSummary, priorEvents = [], messageId = 'message-1' } = {}) {
    const resolved = await host.scope.resolveForRequest();
    const preference = await host.preferences.get({ scope: resolved, scopeEpoch: resolved.scopeEpoch, expertId: 'expert-1', authContinuityDigest: 'continuity-1' });
    if (!preference.enabled) {
      await host.preferences.setEnabled({ scope: resolved, scopeEpoch: resolved.scopeEpoch, expertId: 'expert-1', enabled: true, editToken: preference.editToken });
    }
    for (const event of priorEvents) await listeners.get('session/event')(agent.session, event);
    const picked = await host.selection.prepare({ sessionId: agent.id, expertId: 'expert-1', taskText, scopeEpoch: resolved.scopeEpoch });
    const message = { id: messageId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: encodeNativeSelection({ ...picked, taskText }) }] };
    const messages = [message];
    const signal = new AbortController().signal;
    await listeners.get('agent/pre-step')({ agent, turn: 1, step: 1, messages, signal }, async () => ({ kind: 'enter', messages }));
    await listeners.get('session/event')(agent.session, { type: 'user/message', data: message });
    const delegateArgs = { selectionToken: picked.selectionToken, ...(contextSummary === undefined ? {} : { contextSummary }) };
    const receipt = await registered.get('forge_experts_delegate').execute(delegateArgs, { agent, signal });
    await listeners.get('session/event')(agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
    return receipt;
  }
  return { host, agents, registered, services, policyCalls, sends, createAgent, delegate, routeActive: () => routeActive,
    switchEmployee(subject) { scope = { ...scope, subject }; } };
}

test('native delegate sends the user original verbatim plus optional context_summary without adding Delegra fields', async (context) => {
  const h = await nativeWiringHarness(context);
  const agent = await h.createAgent('session-1');
  const priorEvents = [
    { seq: 0, type: 'user/message', data: { id: 'old-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '此前决定：不投高风险产品。' }] } },
    { seq: 1, type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'old-assistant', role: 'assistant', content: [{ type: 'text', text: '已确认风险偏好为稳健。' }] } } },
  ];
  await h.delegate(agent, { taskText: '请给出80万元的短期建议', contextSummary: '用户风险偏好稳健，此前决定不投高风险产品。', priorEvents });
  assert.equal(h.sends.length, 1);
  const sent = h.sends[0];
  assert.ok(sent.taskText.startsWith('请给出80万元的短期建议\n\n<context_summary read_only="true">\n'));
  assert.ok(sent.taskText.endsWith('\n</context_summary>'));
  assert.match(sent.taskText, /用户风险偏好稳健/u);
  assert.equal(Object.hasOwn(sent, 'contextSummary'), false);
  assert.equal(Object.hasOwn(sent, 'taskPrompt'), false);
  assert.deepEqual(Object.keys(sent).sort(), [
    'delegationScope', 'expertId', 'originSessionRef', 'payloadDigest', 'requestId', 'reuseRefs', 'scope', 'taskText',
  ]);
});

test('native delegate drops contextSummary when no background material exists or current message only is requested', async (context) => {
  for (const taskText of ['没有历史材料', '仅当前消息，不用历史']) {
    const h = await nativeWiringHarness(context);
    const agent = await h.createAgent(`session-${taskText}`);
    await h.delegate(agent, { taskText, contextSummary: '不应被附加的摘要' });
    assert.equal(h.sends.length, 1);
    assert.equal(h.sends[0].taskText, taskText);
  }
});

test('same native chat after IAM switch requires fresh preferences and rejects previous employee followup', async (context) => {
  const h = await nativeWiringHarness(context);
  const agent = await h.createAgent('session-1');
  const receipt = await h.delegate(agent);
  const first = await h.host.scope.resolveForRequest();
  h.switchEmployee('employee-2');
  const scope = await h.host.scope.resolveForRequest();
  assert.equal(scope.subject, 'employee-2');
  assert.notEqual(scope.scopeEpoch, first.scopeEpoch);
  const pref = await h.host.preferences.get({ scope, scopeEpoch: scope.scopeEpoch,
    expertId: 'expert-1', authContinuityDigest: 'continuity-1' });
  assert.equal(pref.enabled, false);
  await assert.rejects(h.host.selection.prepare({ sessionId: agent.id, expertId: 'expert-1',
    taskText: 'Previous selection', scopeEpoch: first.scopeEpoch }), { code: 'EXPERT_SCOPE_MISMATCH' });
  await assert.rejects(h.registered.get('forge_experts_followup').execute(
    { taskId: receipt.taskId, taskText: 'Previous task' }, { agent, signal: new AbortController().signal }),
    { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(h.policyCalls.length, 1);
  assert.equal(h.sends.length, 1);
  await h.delegate(agent);
  assert.equal(h.sends.length, 2);
  assert.deepEqual(h.sends.map(input => input.scope.subject), ['employee-1', 'employee-2']);
});

for (const missing of ['agents', 'tools']) {
  test(`native dependency ${missing} unavailable preserves management without registering legacy tool schemas`, async (context) => {
    const harness = await nativeWiringHarness(context, { missing });
    assert.equal(harness.routeActive(), true);
    assert.equal(harness.host.managementEnabled, true);
    assert.equal(harness.host.dispatchEnabled, false);
    assert.equal(harness.registered.size, 0);
    await assert.rejects(() => harness.host.tools.delegate({ selectionToken: 'unused', sessionId: 'session-1', taskText: 'task' }), { code: 'EXPERT_DISPATCH_DISABLED' });
  });
}

test('native dispatch disabled preserves management without registering unsafe tool schemas', async (context) => {
  const harness = await nativeWiringHarness(context, { dispatchEnabled: false });
  assert.equal(harness.routeActive(), true);
  assert.equal(harness.host.dispatchEnabled, false);
  assert.equal(harness.registered.size, 0);
});

test('native policy uses the executing agent context and signal for dispatch and same-session followup', async (context) => {
  const harness = await nativeWiringHarness(context);
  const agent = await harness.createAgent('session-1');
  const receipt = await harness.delegate(agent);
  const signal = new AbortController().signal;
  await harness.registered.get('forge_experts_followup').execute({ taskId: receipt.taskId, taskText: 'Approved followup' }, { agent, signal });
  assert.equal(harness.sends.length, 2);
  assert.deepEqual(harness.policyCalls.map(({ action }) => action), ['expert.dispatch', 'expert.followup']);
  for (const call of harness.policyCalls) {
    assert.equal(call.ctx, agent.ctx);
    assert.equal(call.execution.agent, agent);
    assert.equal(call.execution.arguments.sessionId, agent.id);
  }
  assert.equal(harness.policyCalls[1].execution.signal, signal);
});

test('native followup cannot borrow another live session policy context', async (context) => {
  const harness = await nativeWiringHarness(context);
  const owner = await harness.createAgent('session-1');
  const caller = await harness.createAgent('session-2');
  const receipt = await harness.delegate(owner);
  await assert.rejects(() => harness.registered.get('forge_experts_followup').execute({ taskId: receipt.taskId, taskText: 'Cross-session followup' }, { agent: caller, signal: new AbortController().signal }), { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(harness.policyCalls.length, 1);
  assert.equal(harness.sends.length, 1);
});

test('native egress without a trusted tool execution cannot resolve policy through an arbitrary session id', async (context) => {
  const harness = await nativeWiringHarness(context);
  const owner = await harness.createAgent('session-1');
  const receipt = await harness.delegate(owner);
  await assert.rejects(() => harness.host.tools.followup({ taskId: receipt.taskId, taskText: 'Unbound followup' }), { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(harness.policyCalls.length, 1);
  assert.equal(harness.sends.length, 1);
});

test('native policy rejects a context replaced during asynchronous session verification', async (context) => {
  const harness = await nativeWiringHarness(context);
  const agent = await harness.createAgent('session-1');
  const receipt = await harness.delegate(agent);
  const iam = harness.services.get('iam');
  const getSession = iam.getSession;
  let policyContext = agent.ctx;
  let contextRead = false;
  Object.defineProperty(agent, 'ctx', { get() { contextRead = true; return policyContext; } });
  iam.getSession = () => {
    if (contextRead) policyContext = { name: 'replaced-context' };
    return getSession();
  };
  await assert.rejects(() => harness.registered.get('forge_experts_followup').execute({ taskId: receipt.taskId, taskText: 'Interrupted followup' }, { agent, signal: new AbortController().signal }), { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(harness.policyCalls.length, 1);
  assert.equal(harness.sends.length, 1);
});

test('expert attribution fields are preserved by status and result envelopes', async () => {
  const { bridge } = makeBridge({
    dispatchEnabled: true,
    overrides: {
      getTask: async ({ taskId }) => ({ taskId, status: 'running', expertId: 'expert-ceo', expertName: 'CEO' }),
      getTaskResult: async ({ taskId }) => ({ taskId, status: 'succeeded', summary: 'ok', expertId: 'expert-ceo', expertName: 'CEO' }),
    },
  });
  const status = await bridge.getStatus({ taskId: 'task-101' });
  assert.equal(status.expertId, 'expert-ceo');
  assert.equal(status.expertName, 'CEO');
  const result = await bridge.getResult({ taskId: 'task-101' });
  assert.equal(result.expertId, 'expert-ceo');
  assert.equal(result.expertName, 'CEO');
  assert.equal(result.attribution.expertId, 'expert-ceo');
  assert.equal(result.attribution.expertName, 'CEO');
});

function deliverableFixture(label = '报告.xlsx') {
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0xfe, 0xff, 0x2a]);
  const id = '11111111-1111-4111-8111-111111111111';
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const meta = { id, label, authorized: true, downloadable: true, byteSize: bytes.length, sha256 };
  return { bytes, id, meta, sha256 };
}

test('getResult auto-saves verified deliverables into the execution workspace and returns savedFiles', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'forge-experts-tool-save-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { bytes, id, meta, sha256 } = deliverableFixture('../报告/分析.xlsx');
  const fetchCalls = [];
  const { bridge } = makeBridge({
    dispatchEnabled: true,
    overrides: {
      getTaskResult: async (params) => {
        if (params.attachmentId) {
          fetchCalls.push(params.attachmentId);
          return {
            taskId: params.taskId,
            status: 'completed',
            artifacts: [{ ...meta, contentBase64: bytes.toString('base64') }],
          };
        }
        return {
          taskId: params.taskId, runId: 'run-save', runGeneration: 2, resultVersion: 3,
          status: 'completed', summary: '已生成报告', artifacts: [meta],
        };
      },
    },
  });
  const envelope = await bridge.getResult({ taskId: 'task-save-1' }, { workspaceRoot: root });
  assert.deepEqual(envelope.savedFiles, [{
    name: '报告_分析.xlsx',
    localPath: 'experts/task-save-1/报告_分析.xlsx',
    size: bytes.length,
    sha256,
    artifactId: id,
  }]);
  assert.deepEqual(fetchCalls, [id]);
  assert.equal(Buffer.compare(readFileSync(path.join(root, envelope.savedFiles[0].localPath)), bytes), 0);
  assert.equal(envelope.artifacts.length, 1);
  assert.equal(envelope.artifacts[0].contentBase64, undefined);
  assert.ok(!JSON.stringify(envelope).includes(bytes.toString('base64')));

  // Legacy execution object shape with the session working directory is also accepted.
  const again = await bridge.getResult({ taskId: 'task-save-1' }, {
    agent: { session: { header: { cwd: root } } },
  });
  assert.deepEqual(again.savedFiles, envelope.savedFiles);
  assert.deepEqual(fetchCalls, [id], 'identical existing file is reused without another download');
});

test('getResult does not auto-save running results or results without downloadable artifacts, and reports partial download failures', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'forge-experts-tool-skip-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { bytes, meta } = deliverableFixture('report.txt');
  let status = 'running';
  const fetchCalls = [];
  const { bridge } = makeBridge({
    dispatchEnabled: true,
    overrides: {
      getTaskResult: async (params) => {
        if (params.attachmentId) {
          fetchCalls.push(params.attachmentId);
          return { taskId: params.taskId, status: 'completed', artifacts: [{ ...meta, contentBase64: bytes.toString('base64') }] };
        }
        return { taskId: params.taskId, status, summary: 'progress', artifacts: [meta] };
      },
    },
  });
  const running = await bridge.getResult({ taskId: 'task-skip-1' }, { workspaceRoot: root });
  assert.equal(Object.hasOwn(running, 'savedFiles'), false);
  assert.equal(fetchCalls.length, 0);

  status = 'completed';
  const completed = await bridge.getResult({ taskId: 'task-skip-1' }, { workspaceRoot: root });
  assert.equal(completed.savedFiles.length, 1);
  assert.equal(fetchCalls.length, 1);

  const { bridge: emptyBridge } = makeBridge({
    dispatchEnabled: true,
    overrides: {
      getTaskResult: async (params) => ({ taskId: params.taskId, status: 'completed', summary: 'none', artifacts: [] }),
    },
  });
  const empty = await emptyBridge.getResult({ taskId: 'task-empty' }, { workspaceRoot: root });
  assert.equal(Object.hasOwn(empty, 'savedFiles'), false);

  const failing = makeBridge({
    dispatchEnabled: true,
    overrides: {
      getTaskResult: async (params) => {
        if (params.attachmentId) throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Attachment unavailable');
        return { taskId: params.taskId, status: 'completed', artifacts: [meta] };
      },
    },
  });
  const failed = await failing.bridge.getResult({ taskId: 'task-failed-save' }, { workspaceRoot: root });
  assert.deepEqual(failed.savedFiles, []);
  assert.equal(failed.fileErrors.length, 1);
  assert.equal(failed.fileErrors[0].artifactId, meta.id);
  assert.match(failed.fileErrors[0].error, /Attachment unavailable/u);
});

test('projectExpertResultEnvelope strips download-only binary fields from authorized artifacts', () => {
  const sha256 = 'a'.repeat(64);
  const envelope = projectExpertResultEnvelope({
    taskId: 'task-strip-binary',
    status: 'completed',
    artifacts: [{
      id: '11111111-1111-4111-8111-111111111111',
      label: 'report.xlsx',
      authorized: true,
      downloadable: true,
      byteSize: 123,
      sha256,
      mimeType: 'application/vnd.ms-excel',
      contentBase64: 'QUJDRA==',
      content_base64: 'QUJDRA==',
      base64: 'QUJDRA==',
      base64Content: 'QUJDRA==',
      bytes: [1, 2, 3],
      data: 'raw-data',
      content: 'raw-content',
      body: 'raw-body',
      buffer: 'raw-buffer',
      binary: 'raw-binary',
      rawBytes: 'raw-bytes',
      rawContent: 'raw-content',
      rawData: 'raw-data',
    }],
  });
  assert.deepEqual(envelope.artifacts, [{
    id: '11111111-1111-4111-8111-111111111111',
    label: 'report.xlsx',
    authorized: true,
    downloadable: true,
    byteSize: 123,
    sha256,
    mimeType: 'application/vnd.ms-excel',
  }]);
  const serialized = JSON.stringify(envelope);
  for (const forbidden of ['contentBase64', 'QUJDRA', 'raw-data', 'raw-content', 'raw-body', 'raw-buffer', 'raw-binary', 'raw-bytes']) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});

test('getResult reports fileErrors per deliverable when no execution workspaceRoot is available', async () => {
  const { id, meta } = deliverableFixture('no-cwd-report.txt');
  let downloadCalls = 0;
  const { bridge } = makeBridge({
    dispatchEnabled: true,
    overrides: {
      getTaskResult: async (params) => {
        if (params.attachmentId) downloadCalls += 1;
        return { taskId: params.taskId, status: 'completed', summary: 'done', artifacts: [meta] };
      },
    },
  });
  const result = await bridge.getResult({ taskId: 'task-no-cwd' });
  assert.deepEqual(result.savedFiles, []);
  assert.equal(result.fileErrors.length, 1);
  assert.equal(result.fileErrors[0].artifactId, id);
  assert.equal(result.fileErrors[0].name, 'no-cwd-report.txt');
  assert.match(result.fileErrors[0].error, /Workspace root is unavailable/u);
  assert.equal(downloadCalls, 0, 'must not download when no workspace root is available');
});
