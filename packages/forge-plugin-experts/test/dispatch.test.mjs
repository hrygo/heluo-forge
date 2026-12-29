import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createExpertsHost } from '../src/index.mjs';
import { API_PREFIX, REQUEST_HEADER, createExpertsRoutes } from '../src/routes.mjs';
import { ExpertsError } from '../src/errors.mjs';
import { createDispatchService, deriveTaskExpertKey, deriveTaskExpertsKey } from '../src/dispatch.mjs';
import { CONTEXT_SUMMARY_PREFIX, CONTEXT_SUMMARY_SUFFIX } from '../src/context.mjs';

async function executionGateHarness(t, executeEgress, overrides = {}) {
  const storage = createMemoryStorage();
  const scope = { instanceId: 'instance-1', orgId: 'org-1', issuer: 'https://iam.corp.example', subject: 'employee-1', scopeEpoch: 1 };
  const sends = [];
  let nextRequest = 0;
  const dispatch = createDispatchService({
    isDispatchEnabled: () => true,
    resolveScope: async () => scope,
    assertScopeCurrent() {},
    assertIamIdentityCurrent: async () => {},
    consumeSelection: () => ({ expertId: 'expert-1', delegationScope: 'project-1', sessionId: 'session-1' }),
    runInPreferenceBoundary: (operation) => operation(),
    listConfirmedEnabled: async () => [{ expertId: 'expert-1', authContinuityDigest: 'continuity-1' }],
    checkDelegraSessionScope: async () => ({
      scopeVerified: true,
      results: [{ expertId: 'expert-1', callableInScope: true, authContinuityDigest: 'continuity-1', acceptingTasks: 'accepting' }],
    }),
    openStorageDomain: (spec) => storage.open(spec),
    generateRequestId: () => `request-${++nextRequest}`,
    evaluatePolicy: () => assert.fail('execution gate must replace the legacy verdict gate'),
    executeEgress,
    createDelegraTask: async (params) => { sends.push(params); return { taskId: 'task-1', status: 'accepted' }; },
    createDelegraFollowup: async (params) => { sends.push(params); return { taskId: params.taskId, status: 'queued' }; },
    ...overrides,
  });
  await dispatch.open();
  t.after(() => dispatch.close());
  return {
    dispatch, sends,
    send: (options) => dispatch.dispatchTask({ selectionToken: 'selection-1', sessionId: 'session-1', taskText: 'Approved task' }, options),
  };
}

test('native turns bind only same-session task references to approval and delivery', async (t) => {
  let sessionId = 'session-1';
  const delivered = [];
  const approved = [];
  const host = await executionGateHarness(t, async (input, operation) => {
    approved.push(input.reuseRefs);
    return operation(() => {});
  }, {
    runBoundDelegation: (_, send) => send(),
    getDelegraTask: async ({ taskId }) => ({ taskId, status: 'completed', runGeneration: 1 }),
    consumeSelection: () => ({ expertId: 'expert-1', delegationScope: 'project-1', sessionId }),
    createDelegraTask: async (input) => {
      delivered.push(input);
      return { taskId: 'task_' + String(delivered.length).padStart(16, '0'), status: 'accepted' };
    },
  });
  await host.send();
  await host.send();
  sessionId = 'session-2';
  await host.send();
  assert.deepEqual(approved, [[], ['dsh-turn:task_0000000000000001'], []]);
  assert.deepEqual(delivered.map(x => x.reuseRefs), approved);
  assert.equal(delivered[1].taskText, 'Approved task');
});

test('switching employees in one restored chat partitions history at approval and delivery', async (t) => {
  const approved = [];
  const delivered = [];
  let subject = 'employee-a';
  const host = await executionGateHarness(t, async (input, operation) => {
    approved.push(input.reuseRefs);
    return operation(() => {});
  }, {
    resolveScope: async () => ({ issuer: 'https://iam.corp.example', instanceId: 'instance-1',
      orgId: 'org-1', subject, scopeEpoch: delivered.length + 1 }),
    runBoundDelegation: (_, send) => send(),
    createDelegraTask: async (input) => {
      delivered.push(input.reuseRefs);
      return { taskId: 'task_' + String(delivered.length).padStart(16, '0'), status: 'completed', runGeneration: 1 };
    },
  });
  await host.send();
  subject = 'employee-b';
  await host.send();
  await host.send();
  subject = 'employee-a';
  await host.send();
  assert.deepEqual(approved, [[], [], ['dsh-turn:task_0000000000000002'], ['dsh-turn:task_0000000000000001']]);
  assert.deepEqual(delivered, approved);
});

test('history pins later generations and skips optional missing tasks', async (t) => {
  let count = 0;
  const host = await executionGateHarness(t, async (_, operation) => operation(() => {}), {
    runBoundDelegation: (_, send) => send(),
    createDelegraTask: async input => {
      if (++count === 3) assert.deepEqual(input.reuseRefs, ['dsh-turn:task_0000000000000001:2']);
      return { taskId: 'task_' + String(count).padStart(16, '0'), status: 'accepted' };
    },
    getDelegraTask: async ({ taskId }) => {
      if (taskId.endsWith('2')) throw Object.assign(new Error('gone'), { code: 'EXPERT_TASK_NOT_FOUND' });
      return { taskId, status: 'completed', runGeneration: 2 };
    },
  });
  await host.send();
  await host.send();
  await host.send();
});

test('history takes six eligible turns by acceptance time even after a run of failures', async (t) => {
  const sent = [];
  const id = n => 'task_' + String(n).padStart(16, '0');
  const host = await executionGateHarness(t, async (_, operation) => operation(() => {}), {
    runBoundDelegation: (_, send) => send(),
    createDelegraTask: async input => {
      const n = sent.push(input);
      return { taskId: id(n), status: 'accepted', acceptedAt: new Date(n === 1 ? 7500 : n * 1000).toISOString() };
    },
    getDelegraTask: async ({ taskId }) => ({ taskId, status: taskId > id(7) ? 'failed' : 'completed', runGeneration: 1 }),
  });
  for (let i = 0; i < 14; i++) await host.send();
  assert.deepEqual(sent.at(-1).reuseRefs, [3, 4, 5, 6, 7, 1].map(n => 'dsh-turn:' + id(n)));
});

test('execution egress gate wraps persisted dispatch and followup and receives bound origin sessions', async (t) => {
  const actions = [];
  const host = await executionGateHarness(t, async (input, operation) => {
    actions.push(input);
    return operation(() => {});
  });
  const receipt = await host.send();
  await host.dispatch.followupTask({ taskId: receipt.taskId, taskText: 'Approved followup' });
  assert.equal(host.sends.length, 2);
  assert.deepEqual(actions.map(({ action }) => action), ['expert.dispatch', 'expert.followup']);
  assert.deepEqual(actions.map(({ sessionId }) => sessionId), ['session-1', 'session-1']);
  assert.equal(actions[1].expertId, 'expert-1');
});

test('execution egress refusal never persists or dispatches an approved-looking no-op', async (t) => {
  const failure = new ExpertsError('EXPERT_POLICY_DENIED', 'Native confirmation refused');
  const host = await executionGateHarness(t, async () => { throw failure; });
  await assert.rejects(() => host.send(), (error) => error === failure);
  assert.equal(host.sends.length, 0);
  assert.deepEqual((await host.dispatch.listPendingRequests()).items, []);
});

for (const change of ['policy-unloaded', 'cancelled']) {
  test(`execution egress ${change} during final scope verification prevents dispatch and followup`, async (t) => {
    let changed = false;
    let interrupt = true;
    const host = await executionGateHarness(t, async (input, operation) => operation(() => {
      if (changed) throw new ExpertsError('EXPERT_POLICY_DENIED', change);
    }), {
      checkDelegraSessionScope: async () => {
        if (interrupt) changed = true;
        return {
          scopeVerified: true,
          results: [{ expertId: 'expert-1', callableInScope: true, authContinuityDigest: 'continuity-1', acceptingTasks: 'accepting' }],
        };
      },
    });
    await assert.rejects(() => host.send(), { code: 'EXPERT_POLICY_DENIED' });
    assert.equal(host.sends.length, 0);
    changed = false;
    interrupt = false;
    await host.send();
    interrupt = true;
    await assert.rejects(() => host.dispatch.followupTask({ taskId: 'task-1', taskText: 'Approved followup' }), { code: 'EXPERT_POLICY_DENIED' });
    assert.equal(host.sends.length, 1);
    assert.deepEqual((await host.dispatch.listPendingRequests()).items, []);
  });
}

test('dispatch forwards the runtime abort signal through execution egress', async (t) => {
  const controller = new AbortController();
  const host = await executionGateHarness(t, async (input, operation) => {
    assert.equal(input.signal, controller.signal);
    controller.abort();
    return operation(() => {
      if (input.signal.aborted) throw new ExpertsError('EXPERT_POLICY_DENIED', 'cancelled');
    });
  });
  await assert.rejects(() => host.send({ signal: controller.signal }), { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(host.sends.length, 0);
});

test('dispatch receipts and task status/result lookups carry expert id and display name', async (t) => {
  const host = await executionGateHarness(t, async (_, operation) => operation(() => {}), {
    resolveExpertName: (_scopeEpoch, expertId) => expertId === 'expert-1' ? '财务分析专家' : null,
    createDelegraTask: async () => ({ taskId: 'task_attr_1', status: 'accepted', runGeneration: 1 }),
    getDelegraTask: async ({ taskId }) => ({ taskId, status: 'completed', runGeneration: 1 }),
    getDelegraTaskResult: async ({ taskId }) => ({ taskId, status: 'completed', runGeneration: 1, summary: '完成' }),
  });
  const receipt = await host.send();
  assert.equal(receipt.expertId, 'expert-1');
  assert.equal(receipt.expertName, '财务分析专家');
  const status = await host.dispatch.getTask({ taskId: 'task_attr_1' });
  assert.equal(status.expertId, 'expert-1');
  assert.equal(status.expertName, '财务分析专家');
  const result = await host.dispatch.getTaskResult({ taskId: 'task_attr_1' });
  assert.equal(result.expertId, 'expert-1');
  assert.equal(result.expertName, '财务分析专家');
});

test('dispatch getTaskResult forwards attachmentId to fetch verified deliverable content', async (t) => {
  const attachmentId = '11111111-1111-4111-8111-111111111111';
  const seen = [];
  const host = await executionGateHarness(t, async (_, operation) => operation(() => {}), {
    getDelegraTaskResult: async (params) => {
      seen.push(params);
      return {
        taskId: params.taskId, status: 'completed',
        artifacts: [{
          id: attachmentId, label: 'report.txt', authorized: true, downloadable: true,
          byteSize: 3, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
          ...(params.attachmentId ? { contentBase64: Buffer.from('abc').toString('base64') } : {}),
        }],
      };
    },
  });
  const result = await host.dispatch.getTaskResult({ taskId: 'task-attach-1', attachmentId });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].taskId, 'task-attach-1');
  assert.equal(seen[0].attachmentId, attachmentId);
  assert.equal(result.artifacts[0].contentBase64, Buffer.from('abc').toString('base64'));
});

function createMemoryStorage({ asyncGet = false, failPutPredicate = null, beforeGet, beforePut, onPut } = {}) {
  const domains = new Map();
  return {
    domains,
    async open(spec) {
      let tables = domains.get(spec.name);
      if (!tables) {
        tables = new Map();
        domains.set(spec.name, tables);
      }
      return {
        table(tableName) {
          let rows = tables.get(tableName);
          if (!rows) {
            rows = new Map();
            tables.set(tableName, rows);
          }
          const schema = spec.tables?.[tableName]?.valueSchema;
          return {
            get(key) {
              const value = rows.get(key);
              const barrier = beforeGet?.(spec.name, tableName, key);
              if (barrier) return barrier.then(() => value);
              return (asyncGet && spec.name === 'forge_experts_requests') ? Promise.resolve(value) : value;
            },
            put(key, value) {
              const commit = () => {
                if (typeof failPutPredicate === 'function' && failPutPredicate(spec.name, tableName, key, value)) {
                  throw new Error('simulated storage write failure');
                }
                const parsed = schema?.parse ? schema.parse(value) : value;
                rows.set(key, parsed);
                onPut?.(spec.name, tableName, parsed);
              };
              const barrier = beforePut?.(spec.name, tableName, value);
              return barrier ? barrier.then(commit) : commit();
            },
          };
        },
        async close() {},
      };
    },
  };
}

function invokeRoute(host, { method = 'GET', path, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')];
    const req = Readable.from(payload);
    req.method = method;
    req.url = path;
    req.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));

    const resHeaders = {};
    const chunks = [];
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headersSent = false;
    res.setHeader = (k, v) => { resHeaders[k.toLowerCase()] = v; };
    res.write = (chunk) => { chunks.push(String(chunk)); };
    res.end = (chunk = '') => {
      if (chunk) chunks.push(String(chunk));
      res.headersSent = true;
      const text = chunks.join('');
      let parsed = null;
      try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
      resolve({ status: res.statusCode, headers: resHeaders, body: parsed });
    };

    host.handleRequest(req, res).catch(reject);
  });
}

function mutationHeaders() {
  return {
    [REQUEST_HEADER]: '1',
    'content-type': 'application/json',
    'sec-fetch-site': 'same-origin',
  };
}

function makeHarness({
  dispatchEnabled = true,
  storage = createMemoryStorage(),
  evaluatePolicy = async () => ({ decision: 'allow' }),
  backend = null,
  iamOrgId = 'org-alpha',
  beforeCreate,
  lookupByRequest,
  onCorrelationPersistError,
  maxActiveTurns,
} = {}) {
  const scope = {
    instanceId: 'delegra-prod-01',
    orgId: 'org-alpha',
    issuer: 'https://iam.corp.example',
    subject: 'emp-1001',
    verifiedAt: '2026-11-24T00:00:00Z',
    validUntil: '2026-11-24T23:59:59Z',
  };
  let acceptingTasks = 'accepting';
  let callableInScope = true;
  let createCalls = 0;
  let createBehavior = 'accept';
  const followupCalls = [];
  let nextRequestSeq = 0;
  const tasksByRequest = backend?.tasksByRequest ?? new Map();
  const tasksById = backend?.tasksById ?? new Map();

  const host = createExpertsHost({
    config: { managementEnabled: true, dispatchEnabled },
    ...(maxActiveTurns === undefined ? {} : { maxActiveTurns }),
    getIamSession: () => ({ state: 'ready', issuer: scope.issuer, subject: scope.subject, orgId: iamOrgId }),
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
    openStorageDomain: (spec) => storage.open(spec),
    resolveDelegraScope: async () => scope,
    fetchDelegraCatalog: async () => ({
      scope,
      catalogVersion: 'cv-1',
      completeness: 'complete',
      coveredScopes: [scope.orgId],
      items: [{
        expertId: 'exp-fin-1',
        displayName: '经营分析专家',
        disambiguation: '财务分析组',
        summary: { disclosureState: 'available', responsibility: '分析经营报表' },
        access: { readable: true, callableInOrg: true, callableReason: 'granted', authContinuityDigest: 'sha256:cont-1' },
        availability: { acceptingTasks, reason: null },
      }],
      page: { nextCursor: null, hasMore: false },
    }),
    verifyOrgCallable: async () => ({ callableInOrg: true, authContinuityDigest: 'sha256:cont-1' }),
    resolveSessionScope: async (sessionId) => (sessionId === 'sess-1' ? { delegationScope: 'proj-fin' } : null),
    checkDelegraSessionScope: async ({ expertIds }) => ({
      scope,
      scopeVerified: true,
      validUntil: scope.validUntil,
      results: expertIds.map((expertId) => ({
        expertId,
        callableInScope,
        callableReason: callableInScope ? 'granted' : 'revoked',
        acceptingTasks,
        authContinuityDigest: 'sha256:cont-1',
      })),
    }),
    evaluatePolicy,
    onCorrelationPersistError,
    generateRequestId: () => `req-000${++nextRequestSeq}`,
    createDelegraTask: async (params) => {
      createCalls += 1;
      if (beforeCreate) await beforeCreate(params);
      if (createBehavior === 'unknown') {
        // Simulate server committed the task, but response was lost on the wire.
        const committed = {
          scope,
          taskId: 'task-lost-1',
          requestId: params.requestId,
          status: 'accepted',
          acceptedAt: '2026-11-24T00:01:00Z',
          runGeneration: 1,
          resultVersion: 0,
          idempotentReplay: false,
        };
        tasksByRequest.set(params.requestId, committed);
        tasksById.set(committed.taskId, committed);
        throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'Wire dropped after commit', { status: 503, retryable: true });
      }
      const receipt = {
        scope,
        taskId: `task-${createCalls}`,
        requestId: params.requestId,
        status: 'accepted',
        acceptedAt: '2026-11-24T00:01:00Z',
        runGeneration: 1,
        resultVersion: 0,
        idempotentReplay: false,
      };
      tasksByRequest.set(params.requestId, receipt);
      tasksById.set(receipt.taskId, receipt);
      return receipt;
    },
    getDelegraTaskByRequest: lookupByRequest ?? (async ({ requestId }) => {
      const found = tasksByRequest.get(requestId);
      if (!found) throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Not found');
      return found;
    }),
    getDelegraTask: async ({ taskId }) => {
      const found = tasksById.get(taskId);
      if (!found) throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Not found');
      return found;
    },
    getDelegraTaskResult: async ({ taskId }) => {
      const found = tasksById.get(taskId);
      if (!found) throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Not found');
      return {
        scope,
        taskId,
        runId: 'run-1',
        runGeneration: 1,
        resultVersion: 1,
        status: 'completed',
        result: { summary: 'Q4 revenue grew 18%' },
        sources: ['bi-report:q4'],
        artifacts: [],
      };
    },
    createDelegraFollowup: async (params) => {
      followupCalls.push(params);
      return {
        scope,
        taskId: params.taskId,
        requestId: params.requestId,
        status: 'queued',
        runGeneration: 2,
      };
    },
    cancelDelegraTask: async ({ taskId }) => ({
      scope,
      taskId,
      cancelRequested: true,
      status: 'running',
    }),
  });

  return {
    host,
    storage,
    setAccepting: (value) => { acceptingTasks = value; },
    setCallableInScope: (value) => { callableInScope = value; },
    setCreateBehavior: (value) => { createBehavior = value; },
    setSubject: (value) => { scope.subject = value; },
    setIamOrgId: (value) => { iamOrgId = value; },
    getCreateCalls: () => createCalls,
    followupCalls,
    async enableExpert() {
      const cat = await invokeRoute(host, { path: `${API_PREFIX}/catalog?view=callable` });
      const editToken = cat.body.items[0].preference.editToken;
      const put = await invokeRoute(host, {
        method: 'PUT',
        path: `${API_PREFIX}/preferences/exp-fin-1`,
        headers: mutationHeaders(),
        body: { enabled: true, editToken },
      });
      assert.equal(put.status, 200);
      return put.body.editToken;
    },
  };
}

async function submitUnknownTask(h) {
  await h.enableExpert();
  h.setCreateBehavior('unknown');
  const draft = { sessionId: 'sess-1', taskText: 'Pending task' };
  const selected = await invokeRoute(h.host, {
    method: 'POST',
    path: `${API_PREFIX}/selections`,
    headers: mutationHeaders(),
    body: { ...draft, expertId: 'exp-fin-1', scopeEpoch: 2 },
  });
  assert.equal(selected.status, 201);
  const submitted = await invokeRoute(h.host, {
    method: 'POST',
    path: `${API_PREFIX}/tasks`,
    headers: mutationHeaders(),
    body: { ...draft, selectionToken: selected.body.selectionToken },
  });
  assert.equal(submitted.body.error.code, 'EXPERT_ACCEPTANCE_UNKNOWN');
  return submitted.body.error.details.requestId;
}

for (const error of [null, new Error('Host cancelled before invoking the handler')]) {
  test(`a cancelled guarded delegate that never starts restores its draft (${error ? 'host error' : 'no result'}) (#484)`, async (t) => {
    const h = makeHarness();
    await h.host.open();
    t.after(() => h.host.close());
    await h.enableExpert();
    const draft = { sessionId: 'sess-1', taskText: 'Retain this cancelled draft', draftVersion: 2 };
    const selected = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { ...draft, expertId: 'exp-fin-1', scopeEpoch: 2 },
    });
    assert.equal(selected.status, 201);
    const toolInput = { ...draft, selectionToken: selected.body.selectionToken };
    const turn = await h.host.prestep.prepareTurn(toolInput);
    assert.equal(turn.expertBound, true);
    assert.equal(h.host.prestep.beforeToolCall({
      turnId: turn.turnId, toolName: 'forge_experts.delegate', toolInput,
    }).allowed, true);

    const outcome = h.host.prestep.finalizeTurn({ turnId: turn.turnId, error });
    assert.equal(outcome.status, error ? 'failed' : 'model_did_not_delegate');
    assert.equal(outcome.preserveDraft, true);
    assert.equal(outcome.draft.taskText, draft.taskText);
    assert.equal(outcome.draft.draftVersion, draft.draftVersion);

    await assert.rejects(() => h.host.tools.delegate(toolInput), { code: 'EXPERT_SELECTION_INVALID' });
    const pending = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/pending` });
    assert.equal(pending.status, 200);
    assert.deepEqual(pending.body.items, []);
    assert.equal(h.getCreateCalls(), 0);
  });
}

test('a duplicate guarded delegate cannot turn an in-flight first attempt into a retryable draft (#484)', async (t) => {
  const outbound = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const h = makeHarness({
    beforeCreate: ({ requestId }) => {
      outbound.resolve(requestId);
      return reply.promise;
    },
  });
  await h.host.open();
  t.after(() => h.host.close());
  await h.enableExpert();
  const draft = { sessionId: 'sess-1', taskText: 'Keep this delivery single', draftVersion: 2 };
  const selected = await invokeRoute(h.host, {
    method: 'POST',
    path: `${API_PREFIX}/selections`,
    headers: mutationHeaders(),
    body: { ...draft, expertId: 'exp-fin-1', scopeEpoch: 2 },
  });
  assert.equal(selected.status, 201);
  const toolInput = { ...draft, selectionToken: selected.body.selectionToken };
  const turn = await h.host.prestep.prepareTurn(toolInput);
  assert.equal(turn.expertBound, true);
  const call = { turnId: turn.turnId, toolName: 'forge_experts.delegate', toolInput };
  assert.equal(h.host.prestep.beforeToolCall(call).allowed, true);
  const first = h.host.tools.delegate(toolInput);
  let requestId;
  try {
    requestId = await outbound.promise;
    let duplicateError;
    let duplicateReachedTool = false;
    try {
      h.host.prestep.beforeToolCall(call);
      duplicateReachedTool = true;
      await h.host.tools.delegate(toolInput);
    } catch (error) {
      duplicateError = error;
    }
    assert.equal(duplicateError?.code, 'EXPERT_SELECTION_INVALID');
    const outcome = h.host.prestep.finalizeTurn({ turnId: turn.turnId, error: duplicateError });
    assert.equal(outcome.status, 'acceptance_unknown');
    assert.equal(outcome.preserveDraft, false);
    assert.equal(Object.hasOwn(outcome, 'draft'), false);
    assert.equal(duplicateReachedTool, false);

    const pending = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/pending` });
    assert.equal(pending.status, 200);
    assert.deepEqual(pending.body.items.map((item) => item.requestId), [requestId]);
  } finally {
    reply.resolve();
    await first;
  }

  const receipt = await first;
  const reconciled = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/by-request/${requestId}` });
  assert.equal(reconciled.status, 200);
  assert.equal(reconciled.body.taskId, receipt.taskId);
  assert.equal(h.getCreateCalls(), 1);
});

for (const decision of ['deny', 'allow']) {
  test(`the first delegate can publish its ${decision === 'deny' ? 'late refusal' : 'late receipt'} after early finalization (#535)`, async (t) => {
    const policyStarted = Promise.withResolvers();
    const policyReply = Promise.withResolvers();
    const h = makeHarness({
      evaluatePolicy: () => {
        policyStarted.resolve();
        return policyReply.promise;
      },
    });
    await h.host.open();
    t.after(() => h.host.close());
    await h.enableExpert();
    const draft = { sessionId: 'sess-1', taskText: 'Retain this draft until the first response', draftVersion: 3 };
    const selected = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { ...draft, expertId: 'exp-fin-1', scopeEpoch: 2 },
    });
    assert.equal(selected.status, 201);
    const toolInput = { ...draft, selectionToken: selected.body.selectionToken };
    const turn = await h.host.prestep.prepareTurn(toolInput);
    assert.equal(turn.expertBound, true);
    const call = { turnId: turn.turnId, toolName: 'forge_experts.delegate', toolInput };
    assert.equal(h.host.prestep.beforeToolCall(call).allowed, true);
    const first = h.host.tools.delegate(toolInput);
    const result = decision === 'deny' ? assert.rejects(first, { code: 'EXPERT_POLICY_DENIED' }) : first;
    const readFinalized = () => invokeRoute(h.host, { path: `${API_PREFIX}/turns/finalized` });

    try {
      await policyStarted.promise;
      let duplicate;
      assert.throws(() => h.host.prestep.beforeToolCall(call), (error) => {
        duplicate = error;
        return error.code === 'EXPERT_SELECTION_INVALID';
      });
      const interim = h.host.prestep.finalizeTurn({ turnId: turn.turnId, error: duplicate });
      assert.equal(interim.status, 'acceptance_unknown');
      assert.equal(interim.preserveDraft, false);
      assert.equal((await readFinalized()).body.items[0].status, 'acceptance_unknown');
    } finally {
      policyReply.resolve({ decision });
      await result;
    }

    const finalized = await readFinalized();
    assert.equal(finalized.status, 200);
    assert.equal(finalized.body.items.length, 1);
    const [item] = finalized.body.items;
    assert.equal(item.status, decision === 'deny' ? 'failed' : 'delegated');
    assert.equal(item.code, decision === 'deny' ? 'EXPERT_POLICY_DENIED' : undefined);
    assert.equal(item.preserveDraft, decision === 'deny');
    assert.equal(item.draftRecoveryId, selected.body.draftRecoveryId);
    assert.equal(item.sessionId, draft.sessionId);
    assert.equal(Object.hasOwn(item, 'draft'), false);
    assert.equal(h.getCreateCalls(), decision === 'deny' ? 0 : 1);
    assert.equal(h.host.prestep.finalizeTurn({ turnId: turn.turnId }).status, 'unbound');
    const pending = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/pending` });
    assert.deepEqual(pending.body.items, []);
  });
}

test('end-to-end dispatch route flow: prepare, dispatch, readback, result, followup, cancel, and minimal #247 correlation persistence', async () => {
  const h = makeHarness({ dispatchEnabled: true });
  await h.host.open();
  try {
    await h.enableExpert();

    // CSRF header is enforced on POST /selections and POST /tasks.
    const noHeader = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Analyze Q4' },
    });
    assert.equal(noHeader.status, 403);
    assert.equal(noHeader.body.error.code, 'EXPERT_REQUEST_HEADER_REQUIRED');

    const prepared = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Analyze Q4 margins', draftVersion: 1 },
    });
    assert.equal(prepared.status, 201);
    assert.ok(prepared.body.selectionToken);

    const dispatched = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: {
        selectionToken: prepared.body.selectionToken,
        sessionId: 'sess-1',
        taskText: 'Analyze Q4 margins',
        draftVersion: 1,
      },
    });
    assert.equal(dispatched.status, 201);
    assert.equal(dispatched.body.taskId, 'task-1');
    assert.equal(dispatched.body.requestId, 'req-0001');

    const sessionTasks = await invokeRoute(h.host, { path: `${API_PREFIX}/session-tasks?sessionId=sess-1` });
    assert.equal(sessionTasks.status, 200);
    assert.deepEqual(sessionTasks.body.items.map((item) => ({
      taskId: item.taskId, requestId: item.requestId, expertId: item.expertId, status: item.status,
    })), [{ taskId: 'task-1', requestId: 'req-0001', expertId: 'exp-fin-1', status: 'accepted' }]);
    assert.equal('taskText' in sessionTasks.body.items[0], false);
    assert.equal('expertName' in sessionTasks.body.items[0], true);
    const otherSessionTasks = await invokeRoute(h.host, { path: `${API_PREFIX}/session-tasks?sessionId=sess-2` });
    assert.equal(otherSessionTasks.status, 200);
    assert.deepEqual(otherSessionTasks.body.items, []);
    const missingSessionTasks = await invokeRoute(h.host, { path: `${API_PREFIX}/session-tasks` });
    assert.equal(missingSessionTasks.status, 422);
    assert.equal(missingSessionTasks.body.error.code, 'EXPERT_REQUEST_INVALID');

    // Verify #247 persisted correlation stores zero raw taskText and zero tokens.
    const corrTable = h.storage.domains.get('forge_experts_requests').get('correlations');
    const savedRecords = [...corrTable.values()];
    assert.equal(savedRecords.length, 1);
    assert.equal(savedRecords[0].requestId, 'req-0001');
    assert.equal(savedRecords[0].taskId, 'task-1');
    assert.equal(savedRecords[0].status, 'accepted');
    assert.equal('taskText' in savedRecords[0], false);

    // Authoritative status, result, followup, and cancel routes succeed.
    const taskRes = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/task-1` });
    assert.equal(taskRes.status, 200);
    assert.equal(taskRes.body.taskId, 'task-1');

    const resultRes = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/task-1/result` });
    assert.equal(resultRes.status, 200);
    assert.equal(resultRes.body.resultVersion, 1);

    const followupRes = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/task-1/followups`,
      headers: mutationHeaders(),
      body: { taskText: 'Break down by region' },
    });
    assert.equal(followupRes.status, 201);
    assert.equal(followupRes.body.runGeneration, 2);

    // Follow-up also persists minimal #247 correlation without raw taskText.
    const afterFollowupRecords = [...corrTable.values()];
    assert.equal(afterFollowupRecords.length, 2);
    const followupRecord = afterFollowupRecords.find((r) => r.requestId === 'req-0002');
    assert.ok(followupRecord);
    assert.equal(followupRecord.taskId, 'task-1');
    assert.equal(followupRecord.expertId, 'exp-fin-1');
    assert.equal(followupRecord.status, 'accepted');
    assert.equal('taskText' in followupRecord, false);

    const sessionTasksAfterFollowup = await invokeRoute(h.host, { path: `${API_PREFIX}/session-tasks?sessionId=sess-1` });
    assert.equal(sessionTasksAfterFollowup.status, 200);
    assert.equal(sessionTasksAfterFollowup.body.items.length, 1);
    assert.equal(sessionTasksAfterFollowup.body.items[0].taskId, 'task-1');
    assert.equal(sessionTasksAfterFollowup.body.items[0].requestId, 'req-0002');
    assert.equal(sessionTasksAfterFollowup.body.items[0].createdAt, sessionTasks.body.items[0].createdAt);
    assert.equal(sessionTasksAfterFollowup.body.items[0].status, 'queued');
    assert.equal(sessionTasksAfterFollowup.body.items[0].runGeneration, 2);

    const cancelRes = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/task-1/cancel`,
      headers: mutationHeaders(),
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.cancelRequested, true);
    const sessionTasksAfterCancel = await invokeRoute(h.host, { path: `${API_PREFIX}/session-tasks?sessionId=sess-1` });
    assert.equal(sessionTasksAfterCancel.status, 200);
    assert.equal(sessionTasksAfterCancel.body.items[0].status, 'cancelling');
    assert.equal(sessionTasksAfterCancel.body.items[0].runGeneration, 2);
  } finally {
    await h.host.close();
  }
});

test('Forge Policy deny/confirm, paused expert, and concurrent disable block outbound delivery with zero Delegra tasks', async () => {
  let policyDecision = { decision: 'deny', reason: 'C4 restricted content' };
  const h = makeHarness({
    dispatchEnabled: true,
    evaluatePolicy: async () => policyDecision,
  });
  await h.host.open();
  try {
    const nextEditToken = await h.enableExpert();

    // 1. Policy deny -> 403 EXPERT_POLICY_DENIED, zero outbound calls.
    const sel1 = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Restricted payload' },
    });
    const denied = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel1.body.selectionToken, sessionId: 'sess-1', taskText: 'Restricted payload' },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'EXPERT_POLICY_DENIED');
    assert.equal(h.getCreateCalls(), 0);

    // 2. Policy confirm -> 409 EXPERT_POLICY_CONFIRMATION_REQUIRED, zero outbound calls.
    policyDecision = { decision: 'confirm', confirmationScope: 'expert.dispatch', reason: 'Confirm external send' };
    const sel2 = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Needs confirmation' },
    });
    const confirmReq = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel2.body.selectionToken, sessionId: 'sess-1', taskText: 'Needs confirmation' },
    });
    assert.equal(confirmReq.status, 409);
    assert.equal(confirmReq.body.error.code, 'EXPERT_POLICY_CONFIRMATION_REQUIRED');
    assert.equal(confirmReq.body.error.details.confirmationScope, 'expert.dispatch');
    assert.equal(h.getCreateCalls(), 0);

    // 3. Paused expert -> 409 EXPERT_NOT_ACCEPTING, zero outbound calls.
    policyDecision = { decision: 'allow' };
    h.setAccepting('paused');
    const sel3 = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Paused expert task' },
    });
    const pausedRes = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel3.body.selectionToken, sessionId: 'sess-1', taskText: 'Paused expert task' },
    });
    assert.equal(pausedRes.status, 409);
    assert.equal(pausedRes.body.error.code, 'EXPERT_NOT_ACCEPTING');
    assert.equal(h.getCreateCalls(), 0);

    // 4. Disable expert -> invalidates pending selection & blocks dispatch with zero outbound calls.
    h.setAccepting('accepting');
    const sel4 = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Before disable' },
    });
    const disableRes = await invokeRoute(h.host, {
      method: 'PUT',
      path: `${API_PREFIX}/preferences/exp-fin-1`,
      headers: mutationHeaders(),
      body: { enabled: false, editToken: nextEditToken },
    });
    assert.equal(disableRes.status, 200);
    const afterDisable = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel4.body.selectionToken, sessionId: 'sess-1', taskText: 'Before disable' },
    });
    assert.equal(afterDisable.status, 409);
    assert.equal(afterDisable.body.error.code, 'EXPERT_SELECTION_INVALID');
    assert.equal(h.getCreateCalls(), 0);
  } finally {
    await h.host.close();
  }
});

test('unknown acceptance persists requestId and reconciles via by-request even after dispatchEnabled is turned off (§9.2)', async () => {
  const sharedStorage = createMemoryStorage();
  const sharedBackend = { tasksByRequest: new Map(), tasksById: new Map() };
  const h1 = makeHarness({ dispatchEnabled: true, storage: sharedStorage, backend: sharedBackend });
  await h1.host.open();
  let lostRequestId;
  try {
    await h1.enableExpert();
    h1.setCreateBehavior('unknown');
    const sel = await invokeRoute(h1.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Lost receipt task' },
    });
    const unknown = await invokeRoute(h1.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel.body.selectionToken, sessionId: 'sess-1', taskText: 'Lost receipt task' },
    });
    assert.equal(unknown.status, 503);
    assert.equal(unknown.body.error.code, 'EXPERT_ACCEPTANCE_UNKNOWN');
    lostRequestId = unknown.body.error.details.requestId;
    assert.equal(lostRequestId, 'req-0001');
  } finally {
    await h1.host.close();
  }

  // Reopen with dispatchEnabled: false (rollback / kill-switch per §9.2):
  // new dispatches and followups are closed (404), while authoritative by-request
  // reconciliation, task lookup, result readback, and cancel all keep working.
  const h2 = makeHarness({ dispatchEnabled: false, storage: sharedStorage, backend: sharedBackend });
  await h2.host.open();
  try {
    const blockedSel = await invokeRoute(h2.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Should be blocked' },
    });
    assert.equal(blockedSel.status, 404);
    assert.equal(blockedSel.body.error.code, 'EXPERT_DISPATCH_DISABLED');

    const blockedFollowup = await invokeRoute(h2.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/task-lost-1/followups`,
      headers: mutationHeaders(),
      body: { taskText: 'Blocked followup' },
    });
    assert.equal(blockedFollowup.status, 404);
    assert.equal(blockedFollowup.body.error.code, 'EXPERT_DISPATCH_DISABLED');

    const corrTable = sharedStorage.domains.get('forge_experts_requests').get('correlations');
    assert.equal([...corrTable.values()].find((r) => r.requestId === lostRequestId).status, 'unknown');

    // Authoritative by-request reconciliation recovers taskId and converges status to accepted.
    const reconciled = await invokeRoute(h2.host, { path: `${API_PREFIX}/tasks/by-request/${lostRequestId}` });
    assert.equal(reconciled.status, 200);
    assert.equal(reconciled.body.taskId, 'task-lost-1');
    assert.deepEqual(reconciled.body.correlation, { originSessionRef: 'sess-1', expertId: 'exp-fin-1' });
    assert.equal([...corrTable.values()].find((r) => r.requestId === lostRequestId).status, 'accepted');

    // Task status, result, and cancel remain available under dispatchEnabled: false.
    const taskRes = await invokeRoute(h2.host, { path: `${API_PREFIX}/tasks/task-lost-1` });
    assert.equal(taskRes.status, 200);
    assert.equal(taskRes.body.taskId, 'task-lost-1');

    const resultRes = await invokeRoute(h2.host, { path: `${API_PREFIX}/tasks/task-lost-1/result` });
    assert.equal(resultRes.status, 200);
    assert.equal(resultRes.body.resultVersion, 1);

    const cancelRes = await invokeRoute(h2.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/task-lost-1/cancel`,
      headers: mutationHeaders(),
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.cancelRequested, true);
  } finally {
    await h2.host.close();
  }
});

test('missing Forge Policy gate fails closed (403 EXPERT_POLICY_DENIED) for dispatch and followup', async () => {
  const h = makeHarness({ dispatchEnabled: true, evaluatePolicy: null });
  await h.host.open();
  try {
    await h.enableExpert();
    const sel = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'No policy gate' },
    });
    const dispatchRes = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel.body.selectionToken, sessionId: 'sess-1', taskText: 'No policy gate' },
    });
    assert.equal(dispatchRes.status, 403);
    assert.equal(dispatchRes.body.error.code, 'EXPERT_POLICY_DENIED');
    assert.equal(h.getCreateCalls(), 0);

    const followupRes = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/task-1/followups`,
      headers: mutationHeaders(),
      body: { taskText: 'No policy gate followup' },
    });
    assert.equal(followupRes.status, 403);
    assert.equal(followupRes.body.error.code, 'EXPERT_POLICY_DENIED');
  } finally {
    await h.host.close();
  }
});

test('async table.get reconciles correlation and post-delivery persist errors are surfaced (never silently swallowed)', async () => {
  const persistErrors = [];
  let failAcceptedWrite = true;
  const asyncStorage = createMemoryStorage({
    asyncGet: true,
    failPutPredicate: (domainName, _tableName, _key, value) => (
      domainName === 'forge_experts_requests' && failAcceptedWrite && value?.status === 'accepted'
    ),
  });
  const h = makeHarness({
    dispatchEnabled: true,
    storage: asyncStorage,
    onCorrelationPersistError: (info) => persistErrors.push(info),
  });
  await h.host.open();
  try {
    await h.enableExpert();
    const sel = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Async storage test' },
    });
    const dispatched = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel.body.selectionToken, sessionId: 'sess-1', taskText: 'Async storage test' },
    });
    assert.equal(dispatched.status, 201);
    // Post-delivery convergence failure was observed rather than silently swallowed.
    assert.equal(persistErrors.length, 1);
    assert.equal(persistErrors[0].requestId, 'req-0001');
    assert.equal(persistErrors[0].status, 'accepted');

    // Allow subsequent write and reconcile via async table.get -> converges pending_delivery to accepted.
    failAcceptedWrite = false;
    const reconciled = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/by-request/req-0001` });
    assert.equal(reconciled.status, 200);
    assert.deepEqual(reconciled.body.correlation, { originSessionRef: 'sess-1', expertId: 'exp-fin-1' });
    const corrTable = asyncStorage.domains.get('forge_experts_requests').get('correlations');
    assert.equal([...corrTable.values()][0].status, 'accepted');
  } finally {
    await h.host.close();
  }
});

test('followupTask re-verifies preference boundary and aborts before delivery when expert is disabled', async () => {
  const h = makeHarness({ dispatchEnabled: true });
  await h.host.open();
  try {
    const nextEditToken = await h.enableExpert();
    const sel = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Initial task' },
    });
    const dispatched = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel.body.selectionToken, sessionId: 'sess-1', taskText: 'Initial task' },
    });
    assert.equal(dispatched.status, 201);

    // Disable expert before followup.
    const disableRes = await invokeRoute(h.host, {
      method: 'PUT',
      path: `${API_PREFIX}/preferences/exp-fin-1`,
      headers: mutationHeaders(),
      body: { enabled: false, editToken: nextEditToken },
    });
    assert.equal(disableRes.status, 200);

    const followupRes = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/task-1/followups`,
      headers: mutationHeaders(),
      body: { taskText: 'Followup after disable' },
    });
    assert.equal(followupRes.status, 403);
    assert.equal(followupRes.body.error.code, 'EXPERT_CALL_FORBIDDEN');

    const corrTable = h.storage.domains.get('forge_experts_requests').get('correlations');
    const aborted = [...corrTable.values()].find((r) => r.requestId === 'req-0002');
    assert.ok(aborted);
    assert.equal(aborted.status, 'aborted_before_delivery');
  } finally {
    await h.host.close();
  }
});

test('followupTask fails closed (404 EXPERT_TASK_NOT_FOUND) when task context is missing after restart without persisting placeholders', async () => {
  const sharedStorage = createMemoryStorage();
  const sharedBackend = { tasksByRequest: new Map(), tasksById: new Map() };
  let followupCalls = 0;
  const h1 = makeHarness({ dispatchEnabled: true, storage: sharedStorage, backend: sharedBackend });
  await h1.host.open();
  try {
    await h1.enableExpert();
    const sel = await invokeRoute(h1.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Before restart' },
    });
    const dispatched = await invokeRoute(h1.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel.body.selectionToken, sessionId: 'sess-1', taskText: 'Before restart' },
    });
    assert.equal(dispatched.status, 201);
  } finally {
    await h1.host.close();
  }

  // Fresh host after restart has empty in-memory taskContextById.
  const h2 = makeHarness({ dispatchEnabled: true, storage: sharedStorage, backend: sharedBackend });
  await h2.host.open();
  try {
    const beforeReconcile = await invokeRoute(h2.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/task-1/followups`,
      headers: mutationHeaders(),
      body: { taskText: 'Followup without context' },
    });
    assert.equal(beforeReconcile.status, 404);
    assert.equal(beforeReconcile.body.error.code, 'EXPERT_TASK_NOT_FOUND');

    // Verify no placeholder `task:task-1` correlation record was written.
    const corrTable = sharedStorage.domains.get('forge_experts_requests').get('correlations');
    const records = [...corrTable.values()];
    assert.equal(records.length, 1);
    assert.equal(records.some((r) => r.expertId.startsWith('task:')), false);

    // After reconciling via by-request, task context is restored and followup succeeds.
    const reconciled = await invokeRoute(h2.host, { path: `${API_PREFIX}/tasks/by-request/req-0001` });
    assert.equal(reconciled.status, 200);

    const afterReconcile = await invokeRoute(h2.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/task-1/followups`,
      headers: mutationHeaders(),
      body: { taskText: 'Followup after reconcile' },
    });
    assert.equal(afterReconcile.status, 201);
    assert.equal(followupCalls, 0);
  } finally {
    await h2.host.close();
  }
});

test('startup/reconnect by-request reconciliation recovers pending_delivery/unknown requests from durable pending_index with zero duplicate dispatches (#247)', async () => {
  const sharedStorage = createMemoryStorage();
  const sharedBackend = { tasksByRequest: new Map(), tasksById: new Map() };
  const h1 = makeHarness({ dispatchEnabled: true, storage: sharedStorage, backend: sharedBackend });
  await h1.host.open();
  try {
    await h1.enableExpert();
    h1.setCreateBehavior('unknown');
    const sel = await invokeRoute(h1.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Wire-drop recovery task' },
    });
    const res = await invokeRoute(h1.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel.body.selectionToken, sessionId: 'sess-1', taskText: 'Wire-drop recovery task' },
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.error.code, 'EXPERT_ACCEPTANCE_UNKNOWN');
  } finally {
    await h1.host.close();
  }

  // Reopen after restart (even with dispatchEnabled: false per §9.2):
  // GET /tasks/pending lists the unresolved requestId without raw taskText,
  // and POST /tasks/reconcile reconciles via by-request without calling createDelegraTask.
  const h2 = makeHarness({ dispatchEnabled: false, storage: sharedStorage, backend: sharedBackend });
  await h2.host.open();
  try {
    const pendingBefore = await invokeRoute(h2.host, { path: `${API_PREFIX}/tasks/pending` });
    assert.equal(pendingBefore.status, 200);
    assert.equal(pendingBefore.body.items.length, 1);
    assert.equal(pendingBefore.body.items[0].requestId, 'req-0001');
    assert.equal(pendingBefore.body.items[0].status, 'unknown');
    assert.equal('taskText' in pendingBefore.body.items[0], false);

    // POST /tasks/reconcile enforces CSRF header
    const noHeader = await invokeRoute(h2.host, { method: 'POST', path: `${API_PREFIX}/tasks/reconcile` });
    assert.equal(noHeader.status, 403);
    assert.equal(noHeader.body.error.code, 'EXPERT_REQUEST_HEADER_REQUIRED');

    const reconciled = await invokeRoute(h2.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/reconcile`,
      headers: mutationHeaders(),
    });
    assert.equal(reconciled.status, 200);
    assert.equal(reconciled.body.reconciled.length, 1);
    assert.equal(reconciled.body.reconciled[0].requestId, 'req-0001');
    assert.equal(reconciled.body.reconciled[0].taskId, 'task-lost-1');
    assert.equal(h2.getCreateCalls(), 0, 'startup reconciliation must never blindly re-send createDelegraTask');

    // Pending list is now empty after convergence
    const pendingAfter = await invokeRoute(h2.host, { path: `${API_PREFIX}/tasks/pending` });
    assert.equal(pendingAfter.status, 200);
    assert.deepEqual(pendingAfter.body.items, []);
  } finally {
    await h2.host.close();
  }
});

test('pending_index read failures fail closed (503 EXPERT_STORAGE_UNAVAILABLE) and concurrent dispatches serialize index updates with zero lost requestIds (#482)', async () => {
  let failPendingIndexGet = false;
  const baseStorage = createMemoryStorage({ asyncGet: true });
  const wrappedStorage = {
    domains: baseStorage.domains,
    async open(spec) {
      const domain = await baseStorage.open(spec);
      return {
        table(tableName) {
          const tbl = domain.table(tableName);
          return {
            get(key) {
              if (tableName === 'pending_index' && failPendingIndexGet) {
                throw new Error('simulated pending_index read error');
              }
              return tbl.get(key);
            },
            async put(key, value) {
              return tbl.put(key, value);
            },
          };
        },
        close: () => domain.close(),
      };
    },
  };

  const h = makeHarness({ dispatchEnabled: true, storage: wrappedStorage });
  await h.host.open();
  try {
    await h.enableExpert();
    h.setCreateBehavior('unknown');

    const sel1 = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Concurrent task 1' },
    });
    const sel2 = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Concurrent task 2' },
    });

    const [r1, r2] = await Promise.all([
      invokeRoute(h.host, {
        method: 'POST',
        path: `${API_PREFIX}/tasks`,
        headers: mutationHeaders(),
        body: { selectionToken: sel1.body.selectionToken, sessionId: 'sess-1', taskText: 'Concurrent task 1' },
      }),
      invokeRoute(h.host, {
        method: 'POST',
        path: `${API_PREFIX}/tasks`,
        headers: mutationHeaders(),
        body: { selectionToken: sel2.body.selectionToken, sessionId: 'sess-1', taskText: 'Concurrent task 2' },
      }),
    ]);
    assert.equal(r1.status, 503);
    assert.equal(r2.status, 503);

    const pendingOk = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/pending` });
    assert.equal(pendingOk.status, 200);
    assert.equal(pendingOk.body.items.length, 2, 'serialized pending_index updates must preserve all concurrent requestIds');

    failPendingIndexGet = true;
    const pendingFail = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/pending` });
    assert.equal(pendingFail.status, 503);
    assert.equal(pendingFail.body.error.code, 'EXPERT_STORAGE_UNAVAILABLE');

    const reconcileFail = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/reconcile`,
      headers: mutationHeaders(),
    });
    assert.equal(reconcileFail.status, 503);
    assert.equal(reconcileFail.body.error.code, 'EXPERT_STORAGE_UNAVAILABLE');
  } finally {
    await h.host.close();
  }
});

for (const operation of ['dispatch', 'followup']) {
  test(`pending_index write failure leaves no orphaned ${operation} correlation and no outbound delivery (#484)`, async () => {
    let failIndexWrite = false;
    const storage = createMemoryStorage({
      failPutPredicate: (domain, table) => failIndexWrite
        && domain === 'forge_experts_requests' && table === 'pending_index',
    });
    const h = makeHarness({ storage });
    await h.host.open();
    try {
      await h.enableExpert();
      const prepareDispatch = async () => {
        const selection = await invokeRoute(h.host, {
          method: 'POST',
          path: `${API_PREFIX}/selections`,
          headers: mutationHeaders(),
          body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Original draft' },
        });
        assert.equal(selection.status, 201);
        return () => invokeRoute(h.host, {
          method: 'POST',
          path: `${API_PREFIX}/tasks`,
          headers: mutationHeaders(),
          body: { selectionToken: selection.body.selectionToken, sessionId: 'sess-1', taskText: 'Original draft' },
        });
      };

      let submit = await prepareDispatch();
      let expectedTaskCalls = 0;
      if (operation === 'followup') {
        const accepted = await submit();
        assert.equal(accepted.status, 201);
        expectedTaskCalls = 1;
        submit = () => invokeRoute(h.host, {
          method: 'POST',
          path: `${API_PREFIX}/tasks/${accepted.body.taskId}/followups`,
          headers: mutationHeaders(),
          body: { taskText: 'Follow-up draft', requestId: 'fu-index-write' },
        });
      }

      failIndexWrite = true;
      const rejected = await submit();
      assert.equal(rejected.status, 503);
      assert.equal(rejected.body.error.code, 'EXPERT_STORAGE_UNAVAILABLE');
      assert.equal(h.getCreateCalls(), expectedTaskCalls);
      assert.equal(h.followupCalls.length, 0);
      const correlations = storage.domains.get('forge_experts_requests').get('correlations');
      assert.deepEqual([...correlations.values()].map((row) => row.status), operation === 'followup' ? ['accepted'] : []);

      failIndexWrite = false;
      if (operation === 'dispatch') submit = await prepareDispatch();
      assert.equal((await submit()).status, 201);
      assert.deepEqual([...correlations.values()].map((row) => row.status), operation === 'followup' ? ['accepted', 'accepted'] : ['accepted']);
    } finally {
      await h.host.close();
    }
  });
}

test('failed correlation staging leaves only a reservation that reconciliation can clear after restart (#484)', async () => {
  let failCorrelationRead = false;
  const storage = createMemoryStorage({
    failPutPredicate: (domain, table) => domain === 'forge_experts_requests' && table === 'correlations',
    beforeGet(domain, table) {
      if (failCorrelationRead && domain === 'forge_experts_requests' && table === 'correlations') {
        throw new Error('Temporary correlation read failure');
      }
    },
  });
  const initial = makeHarness({ storage });
  await initial.host.open();
  try {
    await initial.enableExpert();
    const selection = await invokeRoute(initial.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Original draft' },
    });
    const failed = await invokeRoute(initial.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: selection.body.selectionToken, sessionId: 'sess-1', taskText: 'Original draft' },
    });
    assert.equal(failed.body.error.code, 'EXPERT_STORAGE_UNAVAILABLE');
    assert.equal(initial.getCreateCalls(), 0);
    const tables = storage.domains.get('forge_experts_requests');
    assert.equal(tables.get('correlations').size, 0);
    assert.deepEqual([...tables.get('pending_index').values()].flatMap((row) => row.requestIds), ['req-0001']);
  } finally {
    await initial.host.close();
  }

  const reopened = makeHarness({ storage });
  await reopened.host.open();
  try {
    const reconcile = () => invokeRoute(reopened.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/reconcile`,
      headers: mutationHeaders(),
    });
    const index = storage.domains.get('forge_experts_requests').get('pending_index');
    const indexedRequests = () => [...index.values()].flatMap((row) => row.requestIds);
    failCorrelationRead = true;
    const unavailable = await reconcile();
    assert.equal(unavailable.status, 200);
    assert.deepEqual(unavailable.body, { reconciled: [], notFound: [], stillPending: ['req-0001'] });
    assert.deepEqual(indexedRequests(), ['req-0001']);

    failCorrelationRead = false;
    const result = await reconcile();
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { reconciled: [], notFound: [], stillPending: [] });
    assert.deepEqual(indexedRequests(), []);
    assert.equal(reopened.getCreateCalls(), 0);
  } finally {
    await reopened.host.close();
  }
});

test('interleaved reconnect reconcile during in-flight dispatch does not drop pending_index entry; restart still recovers by requestId (#484)', async () => {
  const sharedStorage = createMemoryStorage();
  const sharedBackend = { tasksByRequest: new Map(), tasksById: new Map() };
  let releaseCreate = null;
  let createStarted = null;
  const createStartedPromise = new Promise((resolve) => { createStarted = resolve; });
  let createCalls = 0;

  const scope = {
    instanceId: 'delegra-prod-01',
    orgId: 'org-alpha',
    issuer: 'https://iam.corp.example',
    subject: 'emp-1001',
    verifiedAt: '2026-11-24T00:00:00Z',
    validUntil: '2026-11-24T23:59:59Z',
  };

  const h1 = createExpertsHost({
    config: { managementEnabled: true, dispatchEnabled: true },
    getIamSession: () => ({ state: 'ready', issuer: scope.issuer, subject: scope.subject, orgId: scope.orgId }),
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
    openStorageDomain: (spec) => sharedStorage.open(spec),
    resolveDelegraScope: async () => scope,
    fetchDelegraCatalog: async () => ({
      scope,
      catalogVersion: 'cv-1',
      completeness: 'complete',
      coveredScopes: [scope.orgId],
      items: [{
        expertId: 'exp-fin-1',
        displayName: '经营分析专家',
        disambiguation: '财务分析组',
        summary: { disclosureState: 'available', responsibility: '分析经营报表' },
        access: { readable: true, callableInOrg: true, callableReason: 'granted', authContinuityDigest: 'sha256:cont-1' },
        availability: { acceptingTasks: 'accepting', reason: null },
      }],
      page: { nextCursor: null, hasMore: false },
    }),
    verifyOrgCallable: async () => ({ callableInOrg: true, authContinuityDigest: 'sha256:cont-1' }),
    resolveSessionScope: async () => ({ delegationScope: 'proj-fin' }),
    checkDelegraSessionScope: async ({ expertIds }) => ({
      scope,
      scopeVerified: true,
      validUntil: scope.validUntil,
      results: expertIds.map((expertId) => ({
        expertId,
        callableInScope: true,
        callableReason: 'granted',
        acceptingTasks: 'accepting',
        authContinuityDigest: 'sha256:cont-1',
      })),
    }),
    evaluatePolicy: async () => ({ decision: 'allow' }),
    generateRequestId: () => 'req-interleaved-1',
    createDelegraTask: async (params) => {
      createCalls += 1;
      createStarted();
      await new Promise((resolve) => { releaseCreate = resolve; });
      const committed = {
        scope,
        taskId: 'task-interleaved-1',
        requestId: params.requestId,
        status: 'accepted',
        acceptedAt: '2026-11-24T00:01:00Z',
        runGeneration: 1,
        resultVersion: 0,
        idempotentReplay: false,
      };
      sharedBackend.tasksByRequest.set(params.requestId, committed);
      sharedBackend.tasksById.set(committed.taskId, committed);
      throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'Wire dropped after commit', { status: 503, retryable: true });
    },
    getDelegraTaskByRequest: async ({ requestId }) => {
      const found = sharedBackend.tasksByRequest.get(requestId);
      if (!found) throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Not found');
      return found;
    },
    getDelegraTask: async ({ taskId }) => sharedBackend.tasksById.get(taskId),
    getDelegraTaskResult: async () => ({}),
    createDelegraFollowup: async () => ({}),
    cancelDelegraTask: async () => ({}),
  });

  await h1.open();
  try {
    const cat = await invokeRoute(h1, { path: `${API_PREFIX}/catalog?view=callable` });
    await invokeRoute(h1, {
      method: 'PUT',
      path: `${API_PREFIX}/preferences/exp-fin-1`,
      headers: mutationHeaders(),
      body: { enabled: true, editToken: cat.body.items[0].preference.editToken },
    });
    const sel = await invokeRoute(h1, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Interleaved task' },
    });

    const dispatchPromise = invokeRoute(h1, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel.body.selectionToken, sessionId: 'sess-1', taskText: 'Interleaved task' },
    });
    await createStartedPromise;

    // Another window reconnects while outbound delivery is still in flight.
    const midReconcile = await invokeRoute(h1, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/reconcile`,
      headers: mutationHeaders(),
    });
    assert.equal(midReconcile.status, 200);
    assert.deepEqual(midReconcile.body.notFound, []);
    assert.deepEqual(midReconcile.body.stillPending, ['req-interleaved-1']);

    releaseCreate();
    const dispatchRes = await dispatchPromise;
    assert.equal(dispatchRes.status, 503);
    assert.equal(dispatchRes.body.error.code, 'EXPERT_ACCEPTANCE_UNKNOWN');
  } finally {
    await h1.close();
  }

  // After restart, pending_index still retains req-interleaved-1 and recovers task-interleaved-1 without re-creating.
  const h2 = makeHarness({ dispatchEnabled: false, storage: sharedStorage, backend: sharedBackend });
  await h2.host.open();
  try {
    const afterRestart = await invokeRoute(h2.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/reconcile`,
      headers: mutationHeaders(),
    });
    assert.equal(afterRestart.status, 200);
    assert.equal(afterRestart.body.reconciled.length, 1);
    assert.equal(afterRestart.body.reconciled[0].requestId, 'req-interleaved-1');
    assert.equal(afterRestart.body.reconciled[0].taskId, 'task-interleaved-1');
    assert.equal(createCalls, 1);
    assert.equal(h2.getCreateCalls(), 0);
  } finally {
    await h2.host.close();
  }
});

test('timed-out reconcileByRequest that later succeeds still notifies onTaskReconciled once (#484)', async () => {
  const sharedStorage = createMemoryStorage();
  const scope = {
    instanceId: 'delegra-prod-01',
    orgId: 'org-alpha',
    issuer: 'https://iam.corp.example',
    subject: 'emp-1001',
    verifiedAt: '2026-11-24T00:00:00Z',
    validUntil: '2026-11-24T23:59:59Z',
  };
  let releaseSlowLookup = null;
  const notifications = [];

  const { createDispatchService } = await import('../src/dispatch.mjs');
  const dispatch = createDispatchService({
    isDispatchEnabled: () => true,
    resolveScope: async () => ({ ...scope, scopeEpoch: 1 }),
    assertScopeCurrent: () => {},
    consumeSelection: () => ({ expertId: 'exp-fin-1', delegationScope: 'proj-fin', sessionId: 'sess-1' }),
    runInPreferenceBoundary: (fn) => fn(),
    listConfirmedEnabled: async () => [{ expertId: 'exp-fin-1', authContinuityDigest: 'sha256:c1' }],
    isPreferencePending: () => false,
    checkDelegraSessionScope: async () => ({
      scopeVerified: true,
      results: [{ expertId: 'exp-fin-1', callableInScope: true, authContinuityDigest: 'sha256:c1', acceptingTasks: 'accepting' }],
    }),
    evaluatePolicy: async () => ({ decision: 'allow' }),
    openStorageDomain: (spec) => sharedStorage.open(spec),
    generateRequestId: () => 'req-late-notify-1',
    reconcileTimeoutMs: 20,
    onTaskReconciled: (evt) => notifications.push(evt),
    createDelegraTask: async () => {
      throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'wire dropped', { status: 503, retryable: true });
    },
    getDelegraTaskByRequest: async ({ requestId }) => {
      await new Promise((resolve) => { releaseSlowLookup = resolve; });
      return { taskId: 'task-late-notify-1', requestId, status: 'running' };
    },
    getDelegraTask: async () => ({}),
    getDelegraTaskResult: async () => ({}),
    createDelegraFollowup: async () => ({}),
    cancelDelegraTask: async () => ({}),
  });

  await dispatch.open();
  try {
    await assert.rejects(
      () => dispatch.dispatchTask({ selectionToken: 'tok-1', sessionId: 'sess-1', taskText: 'Slow reconcile test' }),
      (err) => err instanceof ExpertsError && err.code === 'EXPERT_ACCEPTANCE_UNKNOWN',
    );

    const firstPass = await dispatch.reconcilePendingRequests();
    assert.deepEqual(firstPass.reconciled, []);
    assert.deepEqual(firstPass.stillPending, ['req-late-notify-1']);
    assert.equal(notifications.length, 0);

    // Underlying GET finishes after timeout -> still emits onTaskReconciled once so card converges.
    releaseSlowLookup();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].requestId, 'req-late-notify-1');
    assert.equal(notifications[0].taskId, 'task-late-notify-1');
    assert.equal(notifications[0].status, 'running');
  } finally {
    await dispatch.close();
  }
});

test('pending_index fails closed with EXPERT_RATE_LIMITED at capacity (100) without evicting the first unresolved request (#484)', async () => {
  const sharedStorage = createMemoryStorage();
  const scope = {
    instanceId: 'delegra-prod-01',
    orgId: 'org-alpha',
    issuer: 'https://iam.corp.example',
    subject: 'emp-1001',
    verifiedAt: '2026-11-24T00:00:00Z',
    validUntil: '2026-11-24T23:59:59Z',
  };
  let seq = 0;
  let createCalls = 0;

  const { createDispatchService } = await import('../src/dispatch.mjs');
  const dispatch = createDispatchService({
    isDispatchEnabled: () => true,
    resolveScope: async () => ({ ...scope, scopeEpoch: 1 }),
    assertScopeCurrent: () => {},
    consumeSelection: () => ({ expertId: 'exp-fin-1', delegationScope: 'proj-fin', sessionId: 'sess-1' }),
    runInPreferenceBoundary: (fn) => fn(),
    listConfirmedEnabled: async () => [{ expertId: 'exp-fin-1', authContinuityDigest: 'sha256:c1' }],
    isPreferencePending: () => false,
    checkDelegraSessionScope: async () => ({
      scopeVerified: true,
      results: [{ expertId: 'exp-fin-1', callableInScope: true, authContinuityDigest: 'sha256:c1', acceptingTasks: 'accepting' }],
    }),
    evaluatePolicy: async () => ({ decision: 'allow' }),
    openStorageDomain: (spec) => sharedStorage.open(spec),
    generateRequestId: () => `req-cap-${++seq}`,
    createDelegraTask: async () => {
      createCalls += 1;
      throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'wire dropped', { status: 503, retryable: true });
    },
    getDelegraTaskByRequest: async () => ({}),
    getDelegraTask: async () => ({}),
    getDelegraTaskResult: async () => ({}),
    createDelegraFollowup: async () => ({}),
    cancelDelegraTask: async () => ({}),
  });

  await dispatch.open();
  try {
    for (let i = 0; i < 100; i += 1) {
      await assert.rejects(
        () => dispatch.dispatchTask({ selectionToken: `tok-${i}`, sessionId: 'sess-1', taskText: `Task ${i}` }),
        (err) => err instanceof ExpertsError && err.code === 'EXPERT_ACCEPTANCE_UNKNOWN',
      );
    }
    assert.equal(createCalls, 100);

    // 101st dispatch must fail closed before outbound delivery and preserve req-cap-1.
    await assert.rejects(
      () => dispatch.dispatchTask({ selectionToken: 'tok-101', sessionId: 'sess-1', taskText: 'Task 101' }),
      (err) => err instanceof ExpertsError && err.code === 'EXPERT_RATE_LIMITED',
    );
    assert.equal(createCalls, 100, 'capacity-rejected 101st request must not reach Delegra');
    assert.equal(sharedStorage.domains.get('forge_experts_requests').get('correlations').size, 100);

    const pending = await dispatch.listPendingRequests();
    assert.equal(pending.items.length, 100);
    assert.equal(pending.items[0].requestId, 'req-cap-1', 'first unresolved request must remain in pending_index');
  } finally {
    await dispatch.close();
  }
});

test('timed-out in-flight reconcile reads keep occupying concurrency slots and do not launch a 6th upstream read (#484)', async () => {
  const sharedStorage = createMemoryStorage();
  const scope = {
    instanceId: 'delegra-prod-01',
    orgId: 'org-alpha',
    issuer: 'https://iam.corp.example',
    subject: 'emp-1001',
    verifiedAt: '2026-11-24T00:00:00Z',
    validUntil: '2026-11-24T23:59:59Z',
  };
  let seq = 0;
  let byRequestCalls = 0;
  const resolvers = [];

  const { createDispatchService } = await import('../src/dispatch.mjs');
  const dispatch = createDispatchService({
    isDispatchEnabled: () => true,
    resolveScope: async () => ({ ...scope, scopeEpoch: 1 }),
    assertScopeCurrent: () => {},
    consumeSelection: () => ({ expertId: 'exp-fin-1', delegationScope: 'proj-fin', sessionId: 'sess-1' }),
    runInPreferenceBoundary: (fn) => fn(),
    listConfirmedEnabled: async () => [{ expertId: 'exp-fin-1', authContinuityDigest: 'sha256:c1' }],
    isPreferencePending: () => false,
    checkDelegraSessionScope: async () => ({
      scopeVerified: true,
      results: [{ expertId: 'exp-fin-1', callableInScope: true, authContinuityDigest: 'sha256:c1', acceptingTasks: 'accepting' }],
    }),
    evaluatePolicy: async () => ({ decision: 'allow' }),
    openStorageDomain: (spec) => sharedStorage.open(spec),
    generateRequestId: () => `req-conc-${++seq}`,
    reconcileTimeoutMs: 20,
    createDelegraTask: async () => {
      throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'wire dropped', { status: 503, retryable: true });
    },
    getDelegraTaskByRequest: async ({ requestId }) => {
      byRequestCalls += 1;
      await new Promise((resolve) => { resolvers.push(resolve); });
      return { taskId: `task-${requestId}`, requestId, status: 'running' };
    },
    getDelegraTask: async () => ({}),
    getDelegraTaskResult: async () => ({}),
    createDelegraFollowup: async () => ({}),
    cancelDelegraTask: async () => ({}),
  });

  await dispatch.open();
  try {
    for (let i = 0; i < 6; i += 1) {
      await assert.rejects(
        () => dispatch.dispatchTask({ selectionToken: `tok-${i}`, sessionId: 'sess-1', taskText: `Task ${i}` }),
        (err) => err instanceof ExpertsError && err.code === 'EXPERT_ACCEPTANCE_UNKNOWN',
      );
    }

    const res = await dispatch.reconcilePendingRequests();
    assert.equal(byRequestCalls, 5, '6th upstream read must not start while 5 timed-out reads are still in flight');
    assert.equal(res.stillPending.length, 6);

    for (const r of resolvers) r();
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    await dispatch.close();
  }
});

test('manual reconcileByRequest during in-flight delivery returns EXPERT_ACCEPTANCE_UNKNOWN (503) instead of 404, and timed-out reconcile that later gets 404 notifies onTaskReconciled(notFound) (#484)', async () => {
  const sharedStorage = createMemoryStorage();
  const scope = {
    instanceId: 'delegra-prod-01',
    orgId: 'org-alpha',
    issuer: 'https://iam.corp.example',
    subject: 'emp-1001',
    verifiedAt: '2026-11-24T00:00:00Z',
    validUntil: '2026-11-24T23:59:59Z',
  };
  let seq = 0;
  let releaseCreate = null;
  let createStarted = null;
  const createStartedPromise = new Promise((resolve) => { createStarted = resolve; });
  let releaseLate404 = null;
  const notifications = [];

  const { createDispatchService } = await import('../src/dispatch.mjs');
  const dispatch = createDispatchService({
    isDispatchEnabled: () => true,
    resolveScope: async () => ({ ...scope, scopeEpoch: 1 }),
    assertScopeCurrent: () => {},
    consumeSelection: () => ({ expertId: 'exp-fin-1', delegationScope: 'proj-fin', sessionId: 'sess-1' }),
    runInPreferenceBoundary: (fn) => fn(),
    listConfirmedEnabled: async () => [{ expertId: 'exp-fin-1', authContinuityDigest: 'sha256:c1' }],
    isPreferencePending: () => false,
    checkDelegraSessionScope: async () => ({
      scopeVerified: true,
      results: [{ expertId: 'exp-fin-1', callableInScope: true, authContinuityDigest: 'sha256:c1', acceptingTasks: 'accepting' }],
    }),
    evaluatePolicy: async () => ({ decision: 'allow' }),
    openStorageDomain: (spec) => sharedStorage.open(spec),
    generateRequestId: () => `req-guard-${++seq}`,
    reconcileTimeoutMs: 20,
    onTaskReconciled: (evt) => notifications.push(evt),
    createDelegraTask: async ({ requestId }) => {
      if (requestId === 'req-guard-1') {
        createStarted();
        await new Promise((resolve) => { releaseCreate = resolve; });
        return { taskId: 'task-inflight-1', requestId, status: 'accepted' };
      }
      throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'wire dropped', { status: 503, retryable: true });
    },
    getDelegraTaskByRequest: async ({ requestId }) => {
      if (requestId === 'req-guard-2') {
        await new Promise((resolve) => { releaseLate404 = resolve; });
      }
      throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'not found');
    },
    getDelegraTask: async () => ({}),
    getDelegraTaskResult: async () => ({}),
    createDelegraFollowup: async () => ({}),
    cancelDelegraTask: async () => ({}),
  });

  await dispatch.open();
  try {
    // 1. In-flight delivery -> manual reconcileByRequest must return 503 EXPERT_ACCEPTANCE_UNKNOWN, never 404.
    const inFlight = dispatch.dispatchTask({ selectionToken: 'tok-1', sessionId: 'sess-1', taskText: 'In-flight task' });
    await createStartedPromise;
    await assert.rejects(
      () => dispatch.reconcileByRequest({ requestId: 'req-guard-1' }),
      (err) => err instanceof ExpertsError && err.code === 'EXPERT_ACCEPTANCE_UNKNOWN' && err.status === 503,
    );
    releaseCreate();
    const accepted = await inFlight;
    assert.equal(accepted.taskId, 'task-inflight-1');

    // 2. Timed-out reconcilePendingRequests whose underlying read later returns 404 still notifies onTaskReconciled({ notFound: true }).
    await assert.rejects(
      () => dispatch.dispatchTask({ selectionToken: 'tok-2', sessionId: 'sess-1', taskText: 'Late 404 task' }),
      (err) => err instanceof ExpertsError && err.code === 'EXPERT_ACCEPTANCE_UNKNOWN',
    );
    const pass = await dispatch.reconcilePendingRequests();
    assert.deepEqual(pass.stillPending, ['req-guard-2']);
    assert.equal(notifications.length, 0);

    releaseLate404();
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].requestId, 'req-guard-2');
    assert.equal(notifications[0].notFound, true);
    assert.equal(notifications[0].status, 'not_found');
  } finally {
    await dispatch.close();
  }
});

for (const { olderRead, failAcceptanceWrite } of [
  { olderRead: 'batch', failAcceptanceWrite: false },
  { olderRead: 'manual', failAcceptanceWrite: false },
  { olderRead: 'batch', failAcceptanceWrite: true },
]) {
  const storageCase = failAcceptanceWrite ? ' with a failed acceptance write' : '';
  test(`stale ${olderRead} 404 cannot replace a concurrent acceptance or notify notFound${storageCase} (#484)`, async () => {
    const storage = createMemoryStorage({
      failPutPredicate: (domain, table, _key, value) => failAcceptanceWrite
        && domain === 'forge_experts_requests' && table === 'correlations' && value.status === 'accepted',
    });
    const slowLookupStarted = Promise.withResolvers();
    const releaseSlowLookup = Promise.withResolvers();
    const scope = {
      instanceId: 'delegra-prod-01',
      orgId: 'org-alpha',
      issuer: 'https://iam.corp.example',
      subject: 'emp-1001',
      scopeEpoch: 1,
    };
    const requestId = 'req-older-404';
    const lookupResult = { requestId, taskId: 'task-accepted', status: 'running' };
    const notifications = [];
    let lookupCount = 0;
    const { createDispatchService } = await import('../src/dispatch.mjs');
    const dispatch = createDispatchService({
      isDispatchEnabled: () => true,
      resolveScope: async () => scope,
      assertScopeCurrent: () => {},
      consumeSelection: () => ({ expertId: 'exp-fin-1', delegationScope: 'proj-fin', sessionId: 'sess-1' }),
      runInPreferenceBoundary: (fn) => fn(),
      listConfirmedEnabled: async () => [{ expertId: 'exp-fin-1', authContinuityDigest: 'sha256:c1' }],
      isPreferencePending: () => false,
      checkDelegraSessionScope: async () => ({
        scopeVerified: true,
        results: [{ expertId: 'exp-fin-1', callableInScope: true, authContinuityDigest: 'sha256:c1', acceptingTasks: 'accepting' }],
      }),
      evaluatePolicy: async () => ({ decision: 'allow' }),
      openStorageDomain: (spec) => storage.open(spec),
      generateRequestId: () => requestId,
      onTaskReconciled: (event) => notifications.push(event),
      createDelegraTask: async () => {
        throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'receipt dropped', { status: 503, retryable: true });
      },
      getDelegraTaskByRequest: async () => {
        lookupCount += 1;
        if (lookupCount === 1) {
          slowLookupStarted.resolve();
          await releaseSlowLookup.promise;
        } else if (lookupCount === 2) {
          return lookupResult;
        }
        throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Task inaccessible');
      },
    });
    await dispatch.open();
    try {
      await assert.rejects(
        dispatch.dispatchTask({ selectionToken: 'tok-1', sessionId: 'sess-1', taskText: 'Pending task' }),
        { code: 'EXPERT_ACCEPTANCE_UNKNOWN' },
      );
      const manual = () => dispatch.reconcileByRequest({ requestId });
      const batch = () => dispatch.reconcilePendingRequests();
      const stale = olderRead === 'batch' ? batch() : manual();
      const settledStale = stale.then((result) => ({ result }), (error) => ({ error }));
      await slowLookupStarted.promise;
      const fresh = olderRead === 'batch' ? await manual() : (await batch()).reconciled[0];
      assert.equal(fresh.taskId, lookupResult.taskId);
      const latestRecord = await dispatch.getCorrelation(scope, requestId);
      assert.equal(latestRecord.status, failAcceptanceWrite ? 'unknown' : 'accepted');

      releaseSlowLookup.resolve();
      const outcome = await settledStale;
      assert.deepEqual(await dispatch.getCorrelation(scope, requestId), latestRecord);
      assert.equal(notifications.some((event) => event.notFound === true), false);
      if (olderRead === 'batch') {
        assert.deepEqual(outcome.result, { reconciled: [], notFound: [], stillPending: [requestId] });
      } else {
        assert.equal(outcome.error?.code, 'EXPERT_ACCEPTANCE_UNKNOWN');
        assert.equal(outcome.error?.retryable, true);
      }
      const pending = await dispatch.listPendingRequests();
      assert.deepEqual(pending.items.map((entry) => entry.requestId), failAcceptanceWrite ? [requestId] : []);

      // A fresh authoritative 404 still reaches the caller and never returns cached task data.
      await assert.rejects(manual(), { code: 'EXPERT_TASK_NOT_FOUND', status: 404 });
      assert.equal((await dispatch.getCorrelation(scope, requestId)).status, failAcceptanceWrite ? 'not_found' : 'accepted');
    } finally {
      releaseSlowLookup.resolve();
      await dispatch.close();
    }
  });
}

for (const kv of ['synchronous', 'asynchronous']) {
  test(`an overlapping 404 keeps a request discoverable across restart after an acceptance write fails with ${kv} KV (#484)`, async () => {
    const requestId = 'req-0001';
    const receipt = { taskId: 'task-accepted', requestId, status: 'running' };
    const oldLookup = Promise.withResolvers();
    const oldLookupStarted = Promise.withResolvers();
    const newLookup = Promise.withResolvers();
    const newLookupStarted = Promise.withResolvers();
    const oldWriteStarted = Promise.withResolvers();
    const releaseOldWrite = Promise.withResolvers();
    let lookupCount = 0;
    let failAcceptanceWrite = true;
    const storage = createMemoryStorage({
      asyncGet: kv === 'asynchronous',
      failPutPredicate: (domain, table, _key, record) => failAcceptanceWrite
        && domain === 'forge_experts_requests' && table === 'correlations' && record.status === 'accepted',
      beforePut(domain, table, record) {
        if (domain !== 'forge_experts_requests' || table !== 'correlations' || record.status !== 'not_found') return;
        oldWriteStarted.resolve();
        newLookup.resolve(receipt);
        if (kv === 'asynchronous') return releaseOldWrite.promise;
      },
    });
    const reconcile = (host) => invokeRoute(host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/reconcile`,
      headers: mutationHeaders(),
    });
    const h = makeHarness({
      storage,
      lookupByRequest() {
        lookupCount += 1;
        if (lookupCount === 1) {
          oldLookupStarted.resolve();
          return oldLookup.promise;
        }
        assert.equal(lookupCount, 2);
        newLookupStarted.resolve();
        return newLookup.promise;
      },
    });
    await h.host.open();
    try {
      assert.equal(await submitUnknownTask(h), requestId);
      const older = reconcile(h.host);
      await oldLookupStarted.promise;
      const newer = invokeRoute(h.host, { path: `${API_PREFIX}/tasks/by-request/${requestId}` });
      await newLookupStarted.promise;
      oldLookup.reject(new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Task unavailable during older read'));
      // Either the 404 is deferred immediately, or it reaches the storage gate before the newer response settles.
      await Promise.race([older, oldWriteStarted.promise]);
      newLookup.resolve(receipt);
      if (kv === 'asynchronous') await new Promise(setImmediate);
      releaseOldWrite.resolve();

      const [stale, accepted] = await Promise.all([older, newer]);
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body.taskId, receipt.taskId);
      const pending = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/pending` });
      assert.deepEqual(pending.body.items.map(({ requestId, status }) => [requestId, status]), [[requestId, 'unknown']]);
      assert.equal(stale.status, 200);
      assert.deepEqual(stale.body, { reconciled: [], notFound: [], stillPending: [requestId] });
    } finally {
      releaseOldWrite.resolve();
      await h.host.close();
    }

    failAcceptanceWrite = false;
    const reopened = makeHarness({ storage, lookupByRequest: async () => receipt });
    await reopened.host.open();
    try {
      const recovered = await reconcile(reopened.host);
      assert.equal(recovered.status, 200);
      assert.equal(recovered.body.reconciled[0]?.taskId, receipt.taskId);
      assert.deepEqual(recovered.body.stillPending, []);
      assert.equal(reopened.getCreateCalls(), 0);
      const pending = await invokeRoute(reopened.host, { path: `${API_PREFIX}/tasks/pending` });
      assert.deepEqual(pending.body.items, []);
    } finally {
      await reopened.host.close();
    }
  });
}

test('the first 404 keeps the original request discoverable after access returns and the Host restarts (#484)', async () => {
  const storage = createMemoryStorage();
  const backend = { tasksByRequest: new Map(), tasksById: new Map() };
  const reconcile = (host) => invokeRoute(host, {
    method: 'POST', path: `${API_PREFIX}/tasks/reconcile`, headers: mutationHeaders(),
  });
  const first = makeHarness({
    storage,
    backend,
    lookupByRequest: async () => { throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Task currently inaccessible'); },
  });

  await first.host.open();
  let requestId;
  try {
    requestId = await submitUnknownTask(first);
    assert.equal(first.getCreateCalls(), 1);
    assert.ok(backend.tasksByRequest.has(requestId));
    const denied = await reconcile(first.host);
    assert.equal(denied.status, 200);
    assert.deepEqual(denied.body, { reconciled: [], notFound: [requestId], stillPending: [] });
    const pending = await invokeRoute(first.host, { path: `${API_PREFIX}/tasks/pending` });
    assert.deepEqual(pending.body.items.map((item) => [item.requestId, item.status]), [[requestId, 'not_found']]);
    assert.equal(Object.hasOwn(pending.body.items[0], 'taskId'), false);
  } finally {
    await first.host.close();
  }

  const restarted = makeHarness({ storage, backend, dispatchEnabled: false });
  await restarted.host.open();
  try {
    const recovered = await reconcile(restarted.host);
    assert.equal(recovered.status, 200);
    assert.deepEqual(recovered.body.reconciled.map((item) => [item.requestId, item.taskId]), [[requestId, 'task-lost-1']]);
    assert.deepEqual((await invokeRoute(restarted.host, { path: `${API_PREFIX}/tasks/pending` })).body.items, []);
    assert.equal(restarted.getCreateCalls(), 0);
    assert.equal(backend.tasksByRequest.size, 1);
  } finally {
    await restarted.host.close();
  }
});

test('an authoritative success after a settled 404 reopens recovery if its acceptance write fails (#484)', async () => {
  let failAcceptanceWrite = true;
  let failCorrelationRead = false;
  let failIndexWrite = false;
  let lookupCount = 0;
  const storage = createMemoryStorage({
    beforeGet(domain, table) {
      if (failCorrelationRead && domain === 'forge_experts_requests' && table === 'correlations') {
        throw new Error('Simulated correlation read failure');
      }
    },
    failPutPredicate: (domain, table, _key, record) => domain === 'forge_experts_requests'
      && ((failIndexWrite && table === 'pending_index')
        || (failAcceptanceWrite && table === 'correlations' && record.status === 'accepted')),
  });
  const h = makeHarness({
    storage,
    lookupByRequest: async ({ requestId }) => {
      if (++lookupCount <= 2) throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Task unavailable');
      return { taskId: 'task-accepted', requestId, status: 'running' };
    },
  });
  const batch = () => invokeRoute(h.host, {
    method: 'POST',
    path: `${API_PREFIX}/tasks/reconcile`,
    headers: mutationHeaders(),
  });
  const pending = () => invokeRoute(h.host, { path: `${API_PREFIX}/tasks/pending` });
  await h.host.open();
  try {
    const requestId = await submitUnknownTask(h);
    const notFound = await batch();
    assert.equal(notFound.status, 200);
    assert.deepEqual(notFound.body, { reconciled: [], notFound: [requestId], stillPending: [] });
    const confirmed = await batch();
    assert.equal(confirmed.status, 200);
    assert.deepEqual(confirmed.body, notFound.body);
    assert.deepEqual((await pending()).body.items, []);
    const exhausted = await batch();
    assert.deepEqual(exhausted.body, { reconciled: [], notFound: [], stillPending: [] });
    assert.equal(lookupCount, 2);

    const manual = () => invokeRoute(h.host, { path: `${API_PREFIX}/tasks/by-request/${requestId}` });
    failIndexWrite = true;
    const indexFailure = await manual();
    assert.equal(indexFailure.status, 503);
    assert.equal(indexFailure.body.error.code, 'EXPERT_STORAGE_UNAVAILABLE');
    failIndexWrite = false;

    failCorrelationRead = true;
    const definitive = await manual();
    assert.equal(definitive.status, 200);
    assert.equal(definitive.body.taskId, 'task-accepted');
    assert.equal(definitive.body.correlation, null);
    failCorrelationRead = false;
    assert.deepEqual((await pending()).body.items.map(({ requestId, status }) => [requestId, status]), [[requestId, 'not_found']]);

    const late = await manual();
    assert.equal(late.status, 200);
    assert.equal(late.body.taskId, 'task-accepted');
    assert.deepEqual((await pending()).body.items.map(({ requestId, status }) => [requestId, status]), [[requestId, 'not_found']]);

    failAcceptanceWrite = false;
    const recovered = await batch();
    assert.equal(recovered.status, 200);
    assert.equal(recovered.body.reconciled[0]?.taskId, 'task-accepted');
    assert.deepEqual((await pending()).body.items, []);
  } finally {
    await h.host.close();
  }
});

for (const indexFault of ['write failure', 'capacity']) {
  test(`a durable acceptance keeps authorized readback available after pending_index ${indexFault} (#484)`, async () => {
    let failIndexWrites = false;
    let lookupCount = 0;
    const storage = createMemoryStorage({
      failPutPredicate: (domain, table) => failIndexWrites
        && domain === 'forge_experts_requests' && table === 'pending_index',
    });
    const h = makeHarness({
      storage,
      lookupByRequest: async ({ requestId }) => {
        if (++lookupCount <= 2) throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Task unavailable');
        return { taskId: 'task-recovered', requestId, status: 'completed' };
      },
    });
    await h.host.open();
    try {
      const requestId = await submitUnknownTask(h);
      const manual = () => invokeRoute(h.host, { path: `${API_PREFIX}/tasks/by-request/${requestId}` });
      assert.equal((await manual()).status, 404);
      assert.equal((await manual()).status, 404);
      const index = storage.domains.get('forge_experts_requests').get('pending_index');
      const [scopeKey] = index.keys();
      assert.deepEqual(index.get(scopeKey).requestIds, []);
      const otherPending = indexFault === 'capacity'
        ? Array.from({ length: 100 }, (_, i) => `req-other-${i}`)
        : [];
      index.set(scopeKey, { schemaVersion: 1, requestIds: otherPending });
      failIndexWrites = indexFault === 'write failure';

      const accepted = await manual();
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body.taskId, 'task-recovered');
      const scope = await h.host.scope.resolveForRequest();
      assert.equal((await h.host.dispatch.getCorrelation(scope, requestId)).status, 'accepted');
      assert.deepEqual(index.get(scopeKey).requestIds, otherPending);
    } finally {
      await h.host.close();
    }
  });
}

test('followupTask rejects reused requestId with conflicting payload (409 EXPERT_IDEMPOTENCY_CONFLICT) and GET /turns/finalized returns scoped metadata (#484)', async () => {
  const h = makeHarness({ dispatchEnabled: true });
  await h.host.open();
  try {
    await h.enableExpert();
    const sel = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Initial task for followup conflict' },
    });
    const dispatched = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: sel.body.selectionToken, sessionId: 'sess-1', taskText: 'Initial task for followup conflict' },
    });
    assert.equal(dispatched.status, 201);

    const fu1 = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/task-1/followups`,
      headers: mutationHeaders(),
      body: { taskText: 'Followup payload A', requestId: 'fu-client-1' },
    });
    assert.equal(fu1.status, 201);

    // Reusing the same client requestId with a different payload must fail closed with 409 EXPERT_IDEMPOTENCY_CONFLICT.
    const fuConflict = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/task-1/followups`,
      headers: mutationHeaders(),
      body: { taskText: 'Followup payload B (different)', requestId: 'fu-client-1' },
    });
    assert.equal(fuConflict.status, 409);
    assert.equal(fuConflict.body.error.code, 'EXPERT_IDEMPOTENCY_CONFLICT');

    // GET /turns/finalized returns recent finalized turns for reconnect recovery without raw draft text.
    const sel2 = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Missed SSE turn draft' },
    });
    const turn = await h.host.prestep.prepareTurn({
      sessionId: 'sess-1',
      selectionToken: sel2.body.selectionToken,
      taskText: 'Missed SSE turn draft',
    });
    assert.equal(turn.allowed, true);
    h.host.prestep.finalizeTurn({ turnId: turn.turnId });

    const finalizedRes = await invokeRoute(h.host, { path: `${API_PREFIX}/turns/finalized` });
    assert.equal(finalizedRes.status, 200);
    assert.equal(finalizedRes.body.items.length, 1);
    assert.equal(finalizedRes.body.items[0].status, 'model_did_not_delegate');
    assert.equal(finalizedRes.body.items[0].preserveDraft, true);
    assert.equal('draft' in finalizedRes.body.items[0], false);
  } finally {
    await h.host.close();
  }
});

for (const blockedTable of ['pending_index', 'correlations']) {
  test(`GET /tasks/pending rejects a scope change during the ${blockedTable} read (#484)`, async () => {
    const readStarted = Promise.withResolvers();
    const releaseRead = Promise.withResolvers();
    let blockRead = false;
    const storage = createMemoryStorage({
      beforeGet(domain, table) {
        if (blockRead && domain === 'forge_experts_requests' && table === blockedTable) {
          blockRead = false;
          readStarted.resolve();
          return releaseRead.promise;
        }
      },
    });
    const h = makeHarness({ storage });
    await h.host.open();
    try {
      await h.enableExpert();
      const selection = await invokeRoute(h.host, {
        method: 'POST',
        path: `${API_PREFIX}/selections`,
        headers: mutationHeaders(),
        body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Initial task' },
      });
      h.setCreateBehavior('unknown');
      const dispatch = await invokeRoute(h.host, {
        method: 'POST',
        path: `${API_PREFIX}/tasks`,
        headers: mutationHeaders(),
        body: { selectionToken: selection.body.selectionToken, sessionId: 'sess-1', taskText: 'Initial task' },
      });
      assert.equal(dispatch.body.error.code, 'EXPERT_ACCEPTANCE_UNKNOWN');

      const path = `${API_PREFIX}/tasks/pending`;
      blockRead = true;
      const oldList = invokeRoute(h.host, { path });
      await readStarted.promise;
      h.setSubject('emp-1002');
      releaseRead.resolve();

      const stale = await oldList;
      assert.equal(stale.status, 409);
      assert.equal(stale.body.error.code, 'EXPERT_SCOPE_MISMATCH');
      assert.equal('items' in stale.body, false);
      const currentList = await invokeRoute(h.host, { path });
      assert.equal(currentList.status, 200);
      assert.deepEqual(currentList.body, { scopeEpoch: 3, items: [] });
    } finally {
      releaseRead.resolve();
      await h.host.close();
    }
  });
}

for (const fault of ['read error', 'invalid record']) {
  test('PR #484 review: a follow-up ' + fault + ' preserves correlation and prevents delivery', async () => {
    let failRead = false;
    const storage = createMemoryStorage({
      beforeGet(domain, table) {
        if (failRead && domain === 'forge_experts_requests' && table === 'correlations') {
          throw new Error('Simulated correlation read failure');
        }
      },
    });
    const h = makeHarness({ storage });
    const post = (path, body) => invokeRoute(h.host, {
      method: 'POST', path: API_PREFIX + path, headers: mutationHeaders(), body,
    });
    const requestId = 'preserved-followup';
    const followup = (taskText) => post('/tasks/task-1/followups', { taskText, requestId });
    await h.host.open();
    try {
      await h.enableExpert();
      const draft = { sessionId: 'sess-1', taskText: 'Initial task' };
      const selection = await post('/selections', { ...draft, expertId: 'exp-fin-1', scopeEpoch: 2 });
      assert.equal(selection.status, 201);
      const dispatched = await post('/tasks', { ...draft, selectionToken: selection.body.selectionToken });
      assert.equal(dispatched.status, 201);
      assert.equal((await followup('Original follow-up')).status, 201);

      const correlations = storage.domains.get('forge_experts_requests').get('correlations');
      const [key, accepted] = [...correlations].find(([, record]) => record.requestId === requestId);
      assert.equal(accepted.status, 'accepted');
      if (fault === 'invalid record') correlations.set(key, { ...accepted, payloadDigest: null });
      else failRead = true;
      const before = new Map(correlations);

      const denied = await followup('Different follow-up');
      assert.equal(denied.status, 503);
      assert.equal(denied.body.error.code, 'EXPERT_STORAGE_UNAVAILABLE');
      assert.deepEqual(correlations, before);
      assert.equal(h.followupCalls.length, 1);

      failRead = false;
      if (fault === 'invalid record') correlations.set(key, accepted);
      const conflict = await followup('Different follow-up');
      assert.equal(conflict.status, 409);
      assert.equal(conflict.body.error.code, 'EXPERT_IDEMPOTENCY_CONFLICT');
      assert.equal(correlations.get(key), accepted);
      assert.equal(h.followupCalls.length, 1);
    } finally {
      await h.host.close();
    }
  });
}

test('concurrent followups with the same requestId persist and deliver only the winning payload (#484)', async () => {
  const firstReadStarted = Promise.withResolvers();
  const secondReadStarted = Promise.withResolvers();
  const releaseReads = Promise.withResolvers();
  let readsRemaining = 0;
  const requestId = 'fu-concurrent-1';
  const writes = [];
  const storage = createMemoryStorage({
    beforeGet(domain, table) {
      if (domain === 'forge_experts_requests' && table === 'correlations' && readsRemaining > 0) {
        readsRemaining -= 1;
        (readsRemaining === 1 ? firstReadStarted : secondReadStarted).resolve();
        return releaseReads.promise;
      }
    },
    onPut(domain, table, record) {
      if (domain === 'forge_experts_requests' && table === 'correlations' && record.requestId === requestId) {
        writes.push(record);
      }
    },
  });
  const h = makeHarness({ storage });
  await h.host.open();
  try {
    await h.enableExpert();
    const selection = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Initial task' },
    });
    const dispatch = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks`,
      headers: mutationHeaders(),
      body: { selectionToken: selection.body.selectionToken, sessionId: 'sess-1', taskText: 'Initial task' },
    });
    assert.equal(dispatch.status, 201);
    const submit = (taskText) => invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/${dispatch.body.taskId}/followups`,
      headers: mutationHeaders(),
      body: { taskText, requestId },
    });

    readsRemaining = 2;
    const winner = submit('First payload');
    await firstReadStarted.promise;
    const contender = submit('Different payload');
    await Promise.race([secondReadStarted.promise, contender]);
    releaseReads.resolve();
    const [accepted, busy] = await Promise.all([winner, contender]);
    readsRemaining = 0;

    assert.deepEqual(h.followupCalls.map(({ taskText }) => taskText), ['First payload']);
    assert.equal(accepted.status, 201);
    assert.equal(busy.status, 503);
    assert.equal(busy.body.error.code, 'EXPERT_ACCEPTANCE_UNKNOWN');
    assert.deepEqual(writes.map(({ status, payloadDigest }) => [status, payloadDigest]), [
      ['pending_delivery', h.followupCalls[0].payloadDigest],
      ['accepted', h.followupCalls[0].payloadDigest],
    ]);

    // Once the winner completes, its stored digest still enforces the serial conflict rule.
    const conflict = await submit('Different payload');
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error.code, 'EXPERT_IDEMPOTENCY_CONFLICT');
    assert.equal(writes.length, 2);
    assert.equal(h.followupCalls.length, 1);

    const currentScope = await h.host.scope.resolveForRequest();
    assert.deepEqual(await h.host.dispatch.getCorrelation(currentScope, requestId), writes[1]);
    // The conflicting attempt also releases its reservation for a subsequent matching replay.
    assert.equal((await submit('First payload')).status, 201);
  } finally {
    releaseReads.resolve();
    await h.host.close();
  }
});

for (const changedContext of ['employee', 'organization']) {
  test(`POST /tasks/reconcile rejects a changed IAM ${changedContext} before delivering a batch or SSE (#484)`, async () => {
    const lookupStarted = Promise.withResolvers();
    const releaseLookup = Promise.withResolvers();
    const h = makeHarness({
      iamOrgId: 'iam-org-initial',
      async lookupByRequest({ requestId }) {
        lookupStarted.resolve();
        await releaseLookup.promise;
        return { taskId: 'task-old-employee', requestId, status: 'running' };
      },
    });
    await h.host.open();
    try {
      await h.enableExpert();
      const selection = await invokeRoute(h.host, {
        method: 'POST',
        path: `${API_PREFIX}/selections`,
        headers: mutationHeaders(),
        body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Initial task' },
      });
      assert.equal(selection.status, 201);
      h.setCreateBehavior('unknown');
      const submitted = await invokeRoute(h.host, {
        method: 'POST',
        path: `${API_PREFIX}/tasks`,
        headers: mutationHeaders(),
        body: { selectionToken: selection.body.selectionToken, sessionId: 'sess-1', taskText: 'Initial task' },
      });
      assert.equal(submitted.body.error.code, 'EXPERT_ACCEPTANCE_UNKNOWN');
      // A verified Delegra organization can differ from the IAM context used to resolve it.
      const pending = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/pending` });
      assert.equal(pending.status, 200);
      assert.equal(pending.body.items.length, 1);

      const events = [];
      const stream = Object.assign(new EventEmitter(), { method: 'GET', url: `${API_PREFIX}/events`, headers: {} });
      await h.host.handleRequest(stream, {
        setHeader() {},
        write: (frame) => events.push(String(frame)),
        end() {},
      });
      assert.equal(h.host.routes.clientCount(), 1);

      const inFlight = invokeRoute(h.host, {
        method: 'POST',
        path: `${API_PREFIX}/tasks/reconcile`,
        headers: mutationHeaders(),
      });
      await lookupStarted.promise;
      if (changedContext === 'employee') h.setSubject('emp-1002');
      else h.setIamOrgId('iam-org-next');
      releaseLookup.resolve();

      // No other experts request has advanced the cached scope epoch since the IAM switch.
      const stale = await inFlight;
      assert.equal(stale.status, 409);
      assert.deepEqual(Object.keys(stale.body), ['error']);
      assert.equal(stale.body.error.code, 'EXPERT_SCOPE_MISMATCH');
      assert.doesNotMatch(events.join(''), /task-reconciled|task-old-employee|req-0001/);
    } finally {
      releaseLookup.resolve();
      await h.host.close();
    }
  });
}

test('reconcilePendingRequests pins scope and drops stale lookup results without mutating old pending_index or broadcasting when identity switches mid-pass (#484)', async () => {
  const sharedStorage = createMemoryStorage();
  let activeScope = {
    instanceId: 'delegra-prod-01',
    orgId: 'org-alpha',
    issuer: 'https://iam.corp.example',
    subject: 'emp-alice',
    scopeEpoch: 1,
    verifiedAt: '2026-11-24T00:00:00Z',
    validUntil: '2026-11-24T23:59:59Z',
  };
  let releaseLookup = null;
  let lookupStarted = null;
  const lookupStartedPromise = new Promise((resolve) => { lookupStarted = resolve; });
  const observedLookupScopes = [];
  const notifications = [];

  const { createDispatchService } = await import('../src/dispatch.mjs');
  const dispatch = createDispatchService({
    isDispatchEnabled: () => true,
    resolveScope: async () => activeScope,
    assertScopeCurrent: (epoch, expected) => {
      if (epoch !== activeScope.scopeEpoch || expected?.subject !== activeScope.subject) {
        throw new ExpertsError('EXPERT_SCOPE_MISMATCH', 'Scope switched');
      }
    },
    consumeSelection: () => ({ expertId: 'exp-fin-1', delegationScope: 'proj-fin', sessionId: 'sess-1' }),
    runInPreferenceBoundary: (fn) => fn(),
    listConfirmedEnabled: async () => [{ expertId: 'exp-fin-1', authContinuityDigest: 'sha256:c1' }],
    isPreferencePending: () => false,
    checkDelegraSessionScope: async () => ({
      scopeVerified: true,
      results: [{ expertId: 'exp-fin-1', callableInScope: true, authContinuityDigest: 'sha256:c1', acceptingTasks: 'accepting' }],
    }),
    evaluatePolicy: async () => ({ decision: 'allow' }),
    openStorageDomain: (spec) => sharedStorage.open(spec),
    generateRequestId: () => 'req-scope-switch-1',
    onTaskReconciled: (evt) => notifications.push(evt),
    createDelegraTask: async () => {
      throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'wire dropped', { status: 503, retryable: true });
    },
    getDelegraTaskByRequest: async ({ scope, requestId }) => {
      observedLookupScopes.push(scope.subject);
      lookupStarted();
      await new Promise((resolve) => { releaseLookup = resolve; });
      return { taskId: 'task-stale-1', requestId, status: 'running', runGeneration: 1 };
    },
    getDelegraTask: async () => ({}),
    getDelegraTaskResult: async () => ({}),
    createDelegraFollowup: async () => ({}),
    cancelDelegraTask: async () => ({}),
  });

  await dispatch.open();
  try {
    await assert.rejects(
      () => dispatch.dispatchTask({ selectionToken: 'tok-1', sessionId: 'sess-1', taskText: 'Alice pending task' }),
      (err) => err instanceof ExpertsError && err.code === 'EXPERT_ACCEPTANCE_UNKNOWN',
    );

    const routes = createExpertsRoutes({
      isManagementEnabled: () => true,
      getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
      reconcilePendingTasks: () => dispatch.reconcilePendingRequests(),
    });
    const passPromise = invokeRoute({ handleRequest: routes.handle }, {
      method: 'POST',
      path: `${API_PREFIX}/tasks/reconcile`,
      headers: mutationHeaders(),
    });
    await lookupStartedPromise;

    // Identity switches to Bob while Alice's lookup is in flight.
    const aliceScope = activeScope;
    activeScope = { ...aliceScope, subject: 'emp-bob', scopeEpoch: 2 };
    releaseLookup();

    const result = await passPromise;
    assert.deepEqual(observedLookupScopes, ['emp-alice'], 'batch reconcile must stay pinned to Alice scope');
    assert.equal(result.status, 409);
    assert.equal(result.body.error.code, 'EXPERT_SCOPE_MISMATCH');
    assert.deepEqual(Object.keys(result.body), ['error']);
    assert.doesNotMatch(JSON.stringify(result.body), /req-scope-switch-1|task-stale-1/);
    assert.equal(notifications.length, 0, 'stale result after scope switch must not broadcast onTaskReconciled');

    // Switch back to Alice: her pending_index and correlation remain intact.
    activeScope = { ...aliceScope, scopeEpoch: 3 };
    const pendingAlice = await dispatch.listPendingRequests();
    assert.equal(pendingAlice.items.length, 1);
    assert.equal(pendingAlice.items[0].requestId, 'req-scope-switch-1');
    assert.equal(pendingAlice.items[0].status, 'unknown');
  } finally {
    await dispatch.close();
  }
});

test('unsettled early-finalized delegation retains shared capacity so late policy denial still recovers its draft (#539)', async (t) => {
  const policyStarted = Promise.withResolvers();
  const policyReply = Promise.withResolvers();
  let policyCalls = 0;
  const h = makeHarness({
    maxActiveTurns: 1,
    evaluatePolicy: () => {
      policyCalls += 1;
      if (policyCalls === 1) {
        policyStarted.resolve();
        return policyReply.promise;
      }
      return Promise.resolve({ decision: 'allow' });
    },
  });
  await h.host.open();
  t.after(() => h.host.close());
  await h.enableExpert();

  // 1. Start delegation A, suspend its outbound policy check, and early-finalize A via duplicate call.
  const draftA = { sessionId: 'sess-1', taskText: 'Draft A awaiting policy', draftVersion: 1 };
  const selA = await invokeRoute(h.host, {
    method: 'POST',
    path: `${API_PREFIX}/selections`,
    headers: mutationHeaders(),
    body: { ...draftA, expertId: 'exp-fin-1', scopeEpoch: 2 },
  });
  assert.equal(selA.status, 201);
  const inputA = { ...draftA, selectionToken: selA.body.selectionToken };
  const turnA = await h.host.prestep.prepareTurn(inputA);
  assert.equal(turnA.allowed, true);
  const callA = { turnId: turnA.turnId, toolName: 'forge_experts.delegate', toolInput: inputA };
  assert.equal(h.host.prestep.beforeToolCall(callA).allowed, true);
  const dispatchA = h.host.tools.delegate(inputA);

  const readFinalized = () => invokeRoute(h.host, { path: `${API_PREFIX}/turns/finalized` });
  const draftB = { sessionId: 'sess-1', taskText: 'Draft B while A is pending', draftVersion: 2 };
  let selB;
  try {
    await policyStarted.promise;
    let duplicateError;
    assert.throws(() => h.host.prestep.beforeToolCall(callA), (err) => {
      duplicateError = err;
      return err.code === 'EXPERT_SELECTION_INVALID';
    });
    const earlyA = h.host.prestep.finalizeTurn({ turnId: turnA.turnId, error: duplicateError });
    assert.equal(earlyA.status, 'acceptance_unknown');
    assert.equal(earlyA.preserveDraft, false);

    // 2. While A is still pending policy, B must be rate-limited with its draft preserved.
    selB = await invokeRoute(h.host, {
      method: 'POST',
      path: `${API_PREFIX}/selections`,
      headers: mutationHeaders(),
      body: { ...draftB, expertId: 'exp-fin-1', scopeEpoch: 2 },
    });
    assert.equal(selB.status, 201);
    const blockedB = await h.host.prestep.prepareTurn({
      ...draftB,
      selectionToken: selB.body.selectionToken,
    });
    assert.equal(blockedB.allowed, false);
    assert.equal(blockedB.code, 'EXPERT_RATE_LIMITED');
    assert.equal(blockedB.preserveDraft, true);
    assert.equal(blockedB.draft.taskText, draftB.taskText);
  } finally {
    // 3. Release A with explicit policy denial.
    policyReply.resolve({ decision: 'deny', reason: 'C4 policy blocked' });
    await assert.rejects(dispatchA, { code: 'EXPERT_POLICY_DENIED' });
  }

  // A's draftRecoveryId must be recoverable via GET /turns/finalized with zero remote creates or pending requests.
  const finalized = await readFinalized();
  assert.equal(finalized.status, 200);
  const recoveredA = finalized.body.items.find((item) => item.draftRecoveryId === selA.body.draftRecoveryId);
  assert.ok(recoveredA, 'A must remain recoverable by draftRecoveryId after late policy denial');
  assert.equal(recoveredA.status, 'failed');
  assert.equal(recoveredA.code, 'EXPERT_POLICY_DENIED');
  assert.equal(recoveredA.preserveDraft, true);
  assert.equal(h.getCreateCalls(), 0);
  const pending = await invokeRoute(h.host, { path: `${API_PREFIX}/tasks/pending` });
  assert.deepEqual(pending.body.items, []);

  // 4. Once A settles, capacity is released and B can enter and complete delegation.
  const turnB = await h.host.prestep.prepareTurn({
    ...draftB,
    selectionToken: selB.body.selectionToken,
  });
  assert.equal(turnB.allowed, true);
  assert.equal(turnB.expertBound, true);
  const inputB = { ...draftB, selectionToken: selB.body.selectionToken };
  assert.equal(h.host.prestep.beforeToolCall({ turnId: turnB.turnId, toolName: 'forge_experts.delegate', toolInput: inputB }).allowed, true);
  const receiptB = await h.host.tools.delegate(inputB);
  assert.equal(receiptB.taskId, 'task-1');
  const doneB = h.host.prestep.finalizeTurn({ turnId: turnB.turnId });
  assert.equal(doneB.status, 'delegated');
  assert.equal(doneB.taskId, 'task-1');
});

test('LOCKED_BOUND turn 2+ follow-up enforces Forge Policy decideEgress and HITL confirmationToken on every turn (V1.1.0 B-3)', async (t) => {
  const policyInputs = [];
  const h = makeHarness({
    dispatchEnabled: true,
    evaluatePolicy: async (input) => {
      policyInputs.push(input);
      if (input.action === 'expert.followup') {
        if (input.taskText.includes('FORBIDDEN_C4')) {
          return { decision: 'deny', reason: 'C4 restricted client data on turn 2' };
        }
        if (input.taskText.includes('SENSITIVE_C2') && input.confirmationToken !== 'hitl-turn2-ok') {
          return { decision: 'confirm', confirmationScope: 'expert.followup', reason: 'Confirm C2 egress on turn 2' };
        }
      }
      return { decision: 'allow' };
    },
  });
  await h.host.open();
  t.after(() => h.host.close());
  await h.enableExpert();

  // Turn 1: initial dispatch succeeds.
  const sel = await invokeRoute(h.host, {
    method: 'POST',
    path: `${API_PREFIX}/selections`,
    headers: mutationHeaders(),
    body: { expertId: 'exp-fin-1', sessionId: 'sess-1', scopeEpoch: 2, taskText: 'Turn 1 clean prompt' },
  });
  assert.equal(sel.status, 201);
  const turn1 = await invokeRoute(h.host, {
    method: 'POST',
    path: `${API_PREFIX}/tasks`,
    headers: mutationHeaders(),
    body: { selectionToken: sel.body.selectionToken, sessionId: 'sess-1', taskText: 'Turn 1 clean prompt' },
  });
  assert.equal(turn1.status, 201);

  // Turn 2a: follow-up hitting C2 without confirmationToken -> 409 EXPERT_POLICY_CONFIRMATION_REQUIRED, zero outbound followups.
  const needConfirm = await invokeRoute(h.host, {
    method: 'POST',
    path: `${API_PREFIX}/tasks/task-1/followups`,
    headers: mutationHeaders(),
    body: { taskText: 'Turn 2 with SENSITIVE_C2 attachment' },
  });
  assert.equal(needConfirm.status, 409);
  assert.equal(needConfirm.body.error.code, 'EXPERT_POLICY_CONFIRMATION_REQUIRED');
  assert.equal(needConfirm.body.error.details.confirmationScope, 'expert.followup');
  assert.equal(h.followupCalls.length, 0);
  const lastPolicyInput = policyInputs.at(-1);
  assert.equal(lastPolicyInput.action, 'expert.followup');
  assert.equal(lastPolicyInput.sessionId, 'sess-1');
  assert.equal(lastPolicyInput.expertId, 'exp-fin-1');

  // Turn 2b: retry with fresh HITL confirmationToken -> 201 accepted.
  const confirmed = await invokeRoute(h.host, {
    method: 'POST',
    path: `${API_PREFIX}/tasks/task-1/followups`,
    headers: mutationHeaders(),
    body: { taskText: 'Turn 2 with SENSITIVE_C2 attachment', confirmationToken: 'hitl-turn2-ok' },
  });
  assert.equal(confirmed.status, 201);
  assert.equal(h.followupCalls.length, 1);

  // Turn 3: follow-up hitting C4 deny -> 403 EXPERT_POLICY_DENIED, no additional outbound followups.
  const denied = await invokeRoute(h.host, {
    method: 'POST',
    path: `${API_PREFIX}/tasks/task-1/followups`,
    headers: mutationHeaders(),
    body: { taskText: 'Turn 3 with FORBIDDEN_C4 payload', confirmationToken: 'hitl-turn2-ok' },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, 'EXPERT_POLICY_DENIED');
  assert.equal(h.followupCalls.length, 1);
});


test('host final task text accepts only original or original plus read-only summary and disableHistory skips auto reuseRefs', async (t) => {
  const delivered = [];
  const host = await executionGateHarness(t, async (_, operation) => operation(() => {}), {
    runBoundDelegation: (_, send) => send(),
    consumeSelection: () => ({ expertId: 'expert-1', delegationScope: 'project-1', sessionId: 'session-1',
      taskText: 'Approved task', selectionToken: 'selection-1', reuseRefs: [] }),
    createDelegraTask: async (input) => {
      delivered.push(input);
      return { taskId: 'task_' + String(delivered.length).padStart(16, '0'), status: 'accepted' };
    },
    getDelegraTask: async ({ taskId }) => ({ taskId, status: 'completed', runGeneration: 1 }),
  });
  const composed = `Approved task${CONTEXT_SUMMARY_PREFIX}背景摘要${CONTEXT_SUMMARY_SUFFIX}`;
  await host.send({ finalTaskText: composed });
  assert.equal(delivered.at(-1).taskText, composed);
  assert.equal(delivered.at(-1).reuseRefs.length, 0);

  await assert.rejects(() => host.send({ finalTaskText: '模型改写的任务' }), { code: 'EXPERT_REQUEST_INVALID' });
  assert.equal(delivered.length, 1);

  await host.send();
  assert.deepEqual(delivered.at(-1).reuseRefs, ['dsh-turn:task_0000000000000001']);
  await host.send({ disableHistory: true });
  assert.equal(delivered.at(-1).taskText, 'Approved task');
  assert.deepEqual(delivered.at(-1).reuseRefs, []);
});

function makeAttributionService({
  storage,
  scope: scopeOverrides = {},
  expertId = 'expert-1',
  sessionId = 'session-1',
  fixedTaskId = null,
  taskIdPrefix = 'task',
  now = () => Date.now(),
  resolveExpertName = (_scopeEpoch, id) => `专家-${id}`,
  onSessionTaskIndexError,
  maxTaskExpertsPerScope,
  taskExpertTtlMs,
} = {}) {
  const scope = {
    instanceId: 'inst-1', orgId: 'org-1', issuer: 'https://iam.corp.example',
    subject: 'employee-1', scopeEpoch: 1, ...scopeOverrides,
  };
  let sequence = 0;
  const dispatch = createDispatchService({
    isDispatchEnabled: () => true,
    resolveScope: async () => scope,
    assertScopeCurrent() {},
    assertIamIdentityCurrent: async () => {},
    consumeSelection: () => ({ expertId, delegationScope: 'project-1', sessionId }),
    runInPreferenceBoundary: (operation) => operation(),
    listConfirmedEnabled: async () => [{ expertId, authContinuityDigest: 'continuity-1' }],
    checkDelegraSessionScope: async ({ expertIds }) => ({
      scopeVerified: true,
      results: expertIds.map((id) => ({
        expertId: id, callableInScope: true, authContinuityDigest: 'continuity-1', acceptingTasks: 'accepting',
      })),
    }),
    resolveExpertName,
    evaluatePolicy: async () => ({ decision: 'allow' }),
    openStorageDomain: (spec) => storage.open(spec),
    now,
    onSessionTaskIndexError,
    ...(maxTaskExpertsPerScope === undefined ? {} : { maxTaskExpertsPerScope }),
    ...(taskExpertTtlMs === undefined ? {} : { taskExpertTtlMs }),
    createDelegraTask: async (params) => {
      sequence += 1;
      return {
        taskId: fixedTaskId ?? `${taskIdPrefix}-${sequence}`,
        requestId: params.requestId,
        status: 'accepted',
        acceptedAt: new Date(now()).toISOString(),
        runGeneration: 1,
      };
    },
    getDelegraTask: async ({ taskId }) => ({ taskId, status: 'completed', runGeneration: 1 }),
    getDelegraTaskResult: async ({ taskId }) => ({ taskId, status: 'completed', runGeneration: 1, summary: `summary-${taskId}` }),
    createDelegraFollowup: async ({ taskId }) => ({ taskId, status: 'queued', runGeneration: 2 }),
    cancelDelegraTask: async ({ taskId }) => ({ taskId, status: 'cancelled', runGeneration: 1 }),
  });
  return {
    dispatch,
    scope,
    send: () => dispatch.dispatchTask({ selectionToken: 'selection-1', sessionId, taskText: 'task' }),
  };
}

test('task_experts attribution survives a fresh service restart and legacy single-task rows remain readable', async () => {
  const storage = createMemoryStorage();
  const scope = { instanceId: 'inst-1', orgId: 'org-1', issuer: 'https://iam.corp.example', subject: 'employee-1' };
  const first = makeAttributionService({
    storage, scope, expertId: 'expert-1', resolveExpertName: () => 'Kubernetes-Platform-Expert',
  });
  await first.dispatch.open();
  const receipt = await first.send();
  assert.equal(receipt.expertName, 'Kubernetes-Platform-Expert');
  const rows = storage.domains.get('forge_experts_requests').get('task_experts');
  assert.equal(rows.size, 1);
  const aggregate = rows.get(deriveTaskExpertsKey(scope));
  assert.equal(aggregate.schemaVersion, 1);
  assert.equal(aggregate.entries.length, 1);
  assert.equal(aggregate.entries[0].taskId, receipt.taskId);
  assert.equal(aggregate.entries[0].sessionId, 'session-1');
  assert.ok(Number.isFinite(Date.parse(aggregate.entries[0].updatedAt)));
  await first.dispatch.close();

  const second = makeAttributionService({
    storage, scope, expertId: 'expert-other', resolveExpertName: () => null,
  });
  await second.dispatch.open();
  try {
    const status = await second.dispatch.getTask({ taskId: receipt.taskId });
    assert.equal(status.expertId, 'expert-1');
    assert.equal(status.expertName, 'Kubernetes-Platform-Expert');
    const result = await second.dispatch.getTaskResult({ taskId: receipt.taskId });
    assert.equal(result.expertId, 'expert-1');
    assert.equal(result.expertName, 'Kubernetes-Platform-Expert');
  } finally {
    await second.dispatch.close();
  }

  const legacyStorage = createMemoryStorage();
  const legacyService = makeAttributionService({ storage: legacyStorage, scope, resolveExpertName: () => null });
  await legacyService.dispatch.open();
  const legacyRows = legacyStorage.domains.get('forge_experts_requests').get('task_experts');
  legacyRows.set(deriveTaskExpertKey(scope, 'task-legacy'), {
    schemaVersion: 1, taskId: 'task-legacy', expertId: 'expert-legacy', expertName: '旧记录专家',
  });
  try {
    const legacyStatus = await legacyService.dispatch.getTask({ taskId: 'task-legacy' });
    assert.equal(legacyStatus.expertId, 'expert-legacy');
    assert.equal(legacyStatus.expertName, '旧记录专家');
  } finally {
    await legacyService.dispatch.close();
  }
});

test('task_experts attribution is isolated per scope for the same taskId', async () => {
  const storage = createMemoryStorage();
  const scopeA = { subject: 'employee-a' };
  const scopeB = { subject: 'employee-b' };
  const firstA = makeAttributionService({
    storage, scope: scopeA, expertId: 'expert-a', fixedTaskId: 'task-shared', resolveExpertName: () => '专家A',
  });
  const firstB = makeAttributionService({
    storage, scope: scopeB, expertId: 'expert-b', fixedTaskId: 'task-shared', resolveExpertName: () => '专家B',
  });
  await firstA.dispatch.open();
  assert.equal((await firstA.send()).expertName, '专家A');
  await firstA.dispatch.close();
  await firstB.dispatch.open();
  assert.equal((await firstB.send()).expertName, '专家B');
  await firstB.dispatch.close();

  const reopenedA = makeAttributionService({ storage, scope: scopeA, resolveExpertName: () => null });
  const reopenedB = makeAttributionService({ storage, scope: scopeB, resolveExpertName: () => null });
  await reopenedA.dispatch.open();
  await reopenedB.dispatch.open();
  try {
    assert.deepEqual(
      (({ expertId, expertName }) => ({ expertId, expertName }))(await reopenedA.dispatch.getTask({ taskId: 'task-shared' })),
      { expertId: 'expert-a', expertName: '专家A' },
    );
    assert.deepEqual(
      (({ expertId, expertName }) => ({ expertId, expertName }))(await reopenedB.dispatch.getTask({ taskId: 'task-shared' })),
      { expertId: 'expert-b', expertName: '专家B' },
    );
  } finally {
    await reopenedA.dispatch.close();
    await reopenedB.dispatch.close();
  }
});

test('malformed task_experts records degrade gracefully, skip bad entries, and are reset on the next write', async () => {
  const storage = createMemoryStorage();
  const scope = { instanceId: 'inst-1', orgId: 'org-1', issuer: 'https://iam.corp.example', subject: 'employee-1' };
  const first = makeAttributionService({ storage, scope, expertId: 'expert-1', resolveExpertName: () => '专家1' });
  await first.dispatch.open();
  const original = await first.send();
  await first.dispatch.close();
  const rows = storage.domains.get('forge_experts_requests').get('task_experts');
  rows.set(deriveTaskExpertsKey(scope), { schemaVersion: 1, entries: 'corrupt' });

  const errors = [];
  const second = makeAttributionService({
    storage, scope, expertId: 'expert-2', resolveExpertName: () => null,
    onSessionTaskIndexError: (event) => errors.push(event),
  });
  await second.dispatch.open();
  try {
    const degraded = await second.dispatch.getTask({ taskId: original.taskId });
    assert.equal(degraded.expertId, undefined);
    assert.equal(degraded.expertName, undefined);
    const recovered = await second.send();
    assert.ok(errors.some((event) => event.table === 'task_experts' && /Malformed/u.test(event.message)));
    const status = await second.dispatch.getTask({ taskId: recovered.taskId });
    assert.equal(status.expertId, 'expert-2');
    assert.ok(Array.isArray(rows.get(deriveTaskExpertsKey(scope)).entries));
  } finally {
    await second.dispatch.close();
  }

  const nowIso = new Date().toISOString();
  rows.set(deriveTaskExpertsKey(scope), {
    schemaVersion: 1,
    entries: [
      null,
      { taskId: 'bad', expertId: '' },
      { taskId: 'task-valid', expertId: 'expert-9', expertName: '有效专家', sessionId: 's', createdAt: nowIso, updatedAt: nowIso },
    ],
  });
  const third = makeAttributionService({ storage, scope, resolveExpertName: () => null });
  await third.dispatch.open();
  try {
    const valid = await third.dispatch.getTask({ taskId: 'task-valid' });
    assert.equal(valid.expertId, 'expert-9');
    assert.equal(valid.expertName, '有效专家');
    const bad = await third.dispatch.getTask({ taskId: 'bad' });
    assert.equal(bad.expertId, undefined);
  } finally {
    await third.dispatch.close();
  }
});

test('task_experts applies TTL expiry, per-scope capacity eviction, and session task cleanup', async () => {
  {
    const storage = createMemoryStorage();
    let nowMs = Date.parse('2026-12-29T00:00:00Z');
    const scope = { instanceId: 'inst-1', orgId: 'org-1', issuer: 'https://iam.corp.example', subject: 'employee-1' };
    const service = makeAttributionService({
      storage, scope, now: () => nowMs, expertId: 'expert-1', resolveExpertName: () => '专家1',
      taskExpertTtlMs: 1_000,
    });
    await service.dispatch.open();
    const expired = await service.send();
    nowMs += 1_001;
    const fresh = await service.send();
    await service.dispatch.close();
    const reopened = makeAttributionService({ storage, scope, now: () => nowMs, resolveExpertName: () => null });
    await reopened.dispatch.open();
    try {
      assert.equal((await reopened.dispatch.getTask({ taskId: expired.taskId })).expertName, undefined);
      assert.equal((await reopened.dispatch.getTask({ taskId: fresh.taskId })).expertName, '专家1');
    } finally {
      await reopened.dispatch.close();
    }
  }
  {
    const storage = createMemoryStorage();
    let nowMs = Date.parse('2026-12-29T00:00:00Z');
    const scope = { instanceId: 'inst-1', orgId: 'org-1', issuer: 'https://iam.corp.example', subject: 'employee-1' };
    const service = makeAttributionService({
      storage, scope, now: () => nowMs, expertId: 'expert-1', resolveExpertName: () => '专家1',
      maxTaskExpertsPerScope: 2, taskExpertTtlMs: 60_000,
    });
    await service.dispatch.open();
    const first = await service.send();
    nowMs += 1_000;
    const second = await service.send();
    nowMs += 1_000;
    const third = await service.send();
    await service.dispatch.close();
    const reopened = makeAttributionService({ storage, scope, now: () => nowMs, resolveExpertName: () => null });
    await reopened.dispatch.open();
    try {
      assert.equal((await reopened.dispatch.getTask({ taskId: first.taskId })).expertName, undefined);
      assert.equal((await reopened.dispatch.getTask({ taskId: second.taskId })).expertName, '专家1');
      assert.equal((await reopened.dispatch.getTask({ taskId: third.taskId })).expertName, '专家1');
    } finally {
      await reopened.dispatch.close();
    }
  }
  {
    const storage = createMemoryStorage();
    let nowMs = Date.parse('2026-12-29T00:00:00Z');
    const scope = { instanceId: 'inst-1', orgId: 'org-1', issuer: 'https://iam.corp.example', subject: 'employee-1' };
    const service = makeAttributionService({
      storage, scope, now: () => nowMs, expertId: 'expert-1', resolveExpertName: () => '专家1',
    });
    await service.dispatch.open();
    const taskIds = [];
    for (let index = 0; index < 51; index += 1) {
      nowMs += 1_000;
      taskIds.push((await service.send()).taskId);
    }
    const rows = storage.domains.get('forge_experts_requests').get('task_experts');
    const entries = rows.get(deriveTaskExpertsKey(scope)).entries;
    assert.equal(entries.length, 50);
    assert.equal(entries.some((entry) => entry.taskId === taskIds[0]), false);
    await service.dispatch.close();
    const reopened = makeAttributionService({ storage, scope, now: () => nowMs, resolveExpertName: () => null });
    await reopened.dispatch.open();
    try {
      assert.equal((await reopened.dispatch.getTask({ taskId: taskIds[0] })).expertName, undefined);
      assert.equal((await reopened.dispatch.getTask({ taskId: taskIds[1] })).expertName, '专家1');
      assert.equal((await reopened.dispatch.getTask({ taskId: taskIds[50] })).expertName, '专家1');
    } finally {
      await reopened.dispatch.close();
    }
  }
});

test('task_experts write failure still reports onSessionTaskIndexError without losing the session task list', async () => {
  const storage = createMemoryStorage({
    failPutPredicate: (_domain, table) => table === 'task_experts',
  });
  const errors = [];
  const service = makeAttributionService({
    storage, expertId: 'expert-1', resolveExpertName: () => '专家1',
    onSessionTaskIndexError: (event) => errors.push(event),
  });
  await service.dispatch.open();
  try {
    const receipt = await service.send();
    assert.equal(receipt.taskId, 'task-1');
    assert.ok(errors.some((event) => event.taskId === 'task-1' && event.table === 'task_experts'));
    const list = await service.dispatch.listSessionTasks({ sessionId: 'session-1' });
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].taskId, 'task-1');
  } finally {
    await service.dispatch.close();
  }
});
