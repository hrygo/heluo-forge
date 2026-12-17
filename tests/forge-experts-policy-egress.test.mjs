import assert from 'node:assert/strict';
import test from 'node:test';

import { apply as applyPolicy } from '../packages/forge-core-policy/src/index.mjs';
import { CONFIRM_LABELS } from '../packages/forge-core-policy/src/confirm.mjs';
import { createExpertPolicyAdapter } from '../packages/forge-plugin-experts/src/policy-adapter.mjs';
import { createDispatchService } from '../packages/forge-plugin-experts/src/dispatch.mjs';

async function mount(t, options = {}) {
  const services = new Map();
  const sends = [];
  const cards = [];
  const scope = { instanceId: 'instance-1', orgId: 'org-1', issuer: 'https://iam.corp.example', subject: 'employee-1', scopeEpoch: 1 };
  let session = {
    status: 'ready', signedIn: true, principal: { issuer: scope.issuer, subject: scope.subject },
    accessExpiresAt: '2099-01-01T00:00:00Z',
  };
  services.set('iam', { getSession: () => session });
  services.set('userQuestions', {
    ask: async (request) => {
      cards.push(request);
      if (options.ask) return options.ask(request);
      return { answers: request.questions.map(({ id }) => ({ id, selected: [CONFIRM_LABELS.allow] })) };
    },
  });
  const ctx = {
    get: (key) => services.get(key),
    provide: (key, value) => { services.set(key, value); return () => services.delete(key); },
    effect: (callback) => callback(), on: () => () => {},
    tools: { guard: () => () => {} }, logger: { warn() {} },
  };
  const dispose = applyPolicy(ctx, {
    catalog: [
      { action: 'expert.dispatch', target: 'expert', category: 'remote-write' },
      { action: 'expert.followup', target: 'expert-task', category: 'remote-write' },
    ],
  });
  t.after(dispose);
  const policy = services.get('policy');
  const agent = { session: { header: { id: 'session-1' } } };
  const adapter = createExpertPolicyAdapter({
    getPolicy: () => services.get('policy'),
    resolveAgent: () => ({ ctx, agent }),
  });
  const domains = new Map();
  const dispatch = createDispatchService({
    isDispatchEnabled: () => true, resolveScope: async () => scope, assertScopeCurrent() {},
    consumeSelection: () => ({ expertId: 'expert-1', delegationScope: 'project-1', sessionId: 'session-1' }),
    runInPreferenceBoundary: (operation) => operation(),
    listConfirmedEnabled: async () => [{ expertId: 'expert-1', authContinuityDigest: 'continuity-1' }],
    checkDelegraSessionScope: async () => {
      await options.beforeScopeCheck?.({ dispose });
      return {
        scopeVerified: true,
        results: [{ expertId: 'expert-1', callableInScope: true, authContinuityDigest: 'continuity-1', acceptingTasks: 'accepting' }],
      };
    },
    openStorageDomain: async ({ name }) => {
      if (!domains.has(name)) domains.set(name, new Map());
      const tables = domains.get(name);
      return { table(tableName) {
        if (!tables.has(tableName)) tables.set(tableName, new Map());
        const rows = tables.get(tableName);
        return { get: (key) => rows.get(key), put: (key, value) => rows.set(key, value), delete: (key) => rows.delete(key) };
      } };
    },
    executeEgress: adapter.executeEgress,
    createDelegraTask: async (params) => {
      assert.equal(policy.auditRecords().at(-1).phase, 'begin');
      sends.push(params);
      return { taskId: 'task-1', status: 'accepted' };
    },
    createDelegraFollowup: async (params) => {
      assert.equal(policy.auditRecords().at(-1).phase, 'begin');
      sends.push(params);
      return { taskId: params.taskId, status: 'queued' };
    },
  });
  await dispatch.open();
  t.after(() => dispatch.close());
  return {
    dispatch, policy, cards, sends, dispose,
    setSession: (value) => { session = value; },
    send: (taskText = 'Approved task', runtime) => dispatch.dispatchTask({ selectionToken: 'selection-1', sessionId: 'session-1', taskText }, runtime),
  };
}

test('real policy and expert adapter execute dispatch and followup only after native per-call confirmation', async (t) => {
  const host = await mount(t);
  await host.send();
  await host.dispatch.followupTask({ taskId: 'task-1', taskText: 'Approved followup', reuseRefs: ['artifact-private'] });
  assert.equal(host.sends.length, 2);
  assert.equal(host.cards.length, 2);
  assert.deepEqual(host.policy.auditRecords().filter(({ phase }) => phase === 'settle').map(({ decision }) => decision), ['executed', 'executed']);
  assert.doesNotMatch(JSON.stringify(host.policy.auditRecords()), /Approved task|Approved followup|artifact-private/);
  assert.equal('decideEgress' in host.policy, false);
});

test('technical vocabulary reaches confirmation while private values are refused', async (t) => {
  const host = await mount(t);
  await host.send('Explain token and password handling at https://corp.example/docs');
  await assert.rejects(host.send('密码：不可外发'), { code: 'EXPERT_POLICY_DENIED' });
  const syntheticAddress = ['svc-ci', 'corp.example'].join('@');
  await assert.rejects(host.send('Email ' + syntheticAddress), { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(host.sends.length, 1);
  assert.equal(host.cards.length, 1);
});

test('real policy hard content never reaches confirmation or delivery', async (t) => {
  const host = await mount(t);
  const privateKey = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
  await assert.rejects(() => host.send(privateKey), { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(host.sends.length, 0);
  assert.equal(host.cards.length, 0);
  assert.deepEqual((await host.dispatch.listPendingRequests()).items, []);
});

test('real policy decline and cancellation cannot produce a late delivery', async (t) => {
  const entered = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const host = await mount(t, { ask: (request) => { entered.resolve(request); return answer.promise; } });
  const controller = new AbortController();
  const result = host.send('Approved task', { signal: controller.signal });
  const request = await entered.promise;
  controller.abort();
  answer.resolve({ answers: request.questions.map(({ id }) => ({ id, selected: [CONFIRM_LABELS.allow] })) });
  await assert.rejects(result, { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(host.sends.length, 0);
});

test('real policy unload during final scope verification records no executed delivery', async (t) => {
  const host = await mount(t, { beforeScopeCheck: ({ dispose }) => dispose() });
  await assert.rejects(() => host.send(), { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(host.sends.length, 0);
  assert.equal(host.cards.length, 1);
  assert.equal(host.policy.auditRecords().some(({ phase, decision }) => phase === 'settle' && decision === 'executed'), false);
  assert.deepEqual((await host.dispatch.listPendingRequests()).items, []);
});

test('real policy rejects a changed IAM issuer even when the subject remains the same', async (t) => {
  let host;
  host = await mount(t, { ask: (request) => {
    host.setSession({
      status: 'ready', signedIn: true,
      principal: { issuer: 'https://other.corp.example', subject: 'employee-1' },
      accessExpiresAt: '2099-01-01T00:00:00Z',
    });
    return { answers: request.questions.map(({ id }) => ({ id, selected: [CONFIRM_LABELS.allow] })) };
  } });
  await assert.rejects(() => host.send(), { code: 'EXPERT_POLICY_DENIED' });
  assert.equal(host.sends.length, 0);
});
