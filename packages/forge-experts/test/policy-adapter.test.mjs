import assert from 'node:assert/strict';
import test from 'node:test';

import { createExpertPolicyAdapter } from '../src/policy-adapter.mjs';
import { ExpertsError } from '../src/errors.mjs';

function input(extra = {}) {
  return {
    action: 'expert.dispatch', expertId: 'expert-1', orgId: 'org-1', sessionId: 'session-1',
    payloadDigest: 'sha256:payload', taskText: 'approved task', reuseRefs: ['artifact-1'],
    ...extra,
  };
}

function setup(executeAction = async (ctx, action, exec, operation) => operation()) {
  let policy = {
    catalog: new Map([
      ['expert.dispatch', { action: 'expert.dispatch', target: 'expert', category: 'remote-write' }],
      ['expert.followup', { action: 'expert.followup', target: 'expert-task', category: 'remote-write' }],
    ]),
    executeAction,
  };
  const ctx = { get: () => undefined };
  const agent = { session: { header: { id: 'session-1' } } };
  const adapter = createExpertPolicyAdapter({ getPolicy: () => policy, resolveAgent: () => ({ ctx, agent }) });
  return { adapter, ctx, agent, setPolicy: (value) => { policy = value; } };
}

test('adapter passes immutable explicit egress arguments to the real execution port and returns the actual operation value', async () => {
  let observed;
  const host = setup(async (ctx, action, exec, operation) => {
    observed = { ctx, action, exec };
    assert.equal(Object.isFrozen(exec), true);
    assert.equal(Object.isFrozen(exec.arguments), true);
    assert.equal(Object.isFrozen(exec.arguments.reuseRefs), true);
    return operation();
  });
  const source = input({ confirmationToken: 'never-forward', authorization: 'never-forward' });
  const receipt = { taskId: 'task-1' };
  assert.equal(await host.adapter.executeEgress(source, () => receipt), receipt);
  assert.equal(observed.ctx, host.ctx);
  assert.equal(observed.exec.agent, host.agent);
  assert.equal(observed.exec.arguments.target, 'expert-1');
  assert.equal(observed.action, 'expert.dispatch');
  assert.deepEqual(observed.exec.arguments.reuseRefs, ['artifact-1']);
  assert.doesNotMatch(JSON.stringify(observed.exec.arguments), /never-forward/);
  source.reuseRefs.push('later-edit');
  assert.deepEqual(observed.exec.arguments.reuseRefs, ['artifact-1']);
});

test('followup binds its task, expert and origin session to the execution', async () => {
  const host = setup(async (ctx, action, exec, operation) => {
    assert.equal(action, 'expert.followup');
    assert.equal(exec.arguments.target, 'task-1');
    assert.equal(exec.arguments.taskId, 'task-1');
    assert.equal(exec.arguments.sessionId, 'session-1');
    return operation();
  });
  assert.equal(await host.adapter.executeEgress(input({ action: 'expert.followup', taskId: 'task-1' }), () => 42), 42);
});

test('missing policy, unregistered actions and missing trusted agent resolution deny without calling operation', async () => {
  const host = setup();
  for (const policy of [null, { executeAction() {}, catalog: new Map() }]) {
    host.setPolicy(policy);
    await assert.rejects(() => host.adapter.executeEgress(input(), () => assert.fail('must not send')), { code: 'EXPERT_POLICY_DENIED' });
  }
  const adapter = createExpertPolicyAdapter({ getPolicy: () => ({}), resolveAgent: () => null });
  await assert.rejects(() => adapter.executeEgress(input(), () => assert.fail('must not send')), { code: 'EXPERT_POLICY_DENIED' });
});

test('policy refusal and malformed no-operation outcomes map to ExpertsError', async () => {
  for (const outcome of [{ kind: 'error', code: 'POLICY_CONFIRM_DENIED' }, { decision: 'allow' }, undefined]) {
    const host = setup(async () => outcome);
    await assert.rejects(() => host.adapter.executeEgress(input(), () => assert.fail('must not send')),
      (error) => error instanceof ExpertsError && error.code === 'EXPERT_POLICY_DENIED');
  }
});

test('operation failures retain their original identity and policy cannot invoke an operation twice', async () => {
  const failure = new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'reconcile this request');
  await assert.rejects(() => setup().adapter.executeEgress(input(), () => { throw failure; }), (error) => error === failure);
  let sends = 0;
  const host = setup(async (ctx, action, exec, operation) => {
    await operation();
    return operation();
  });
  await assert.rejects(() => host.adapter.executeEgress(input(), () => { sends += 1; return {}; }));
  assert.equal(sends, 1);
});

test('cancellation or policy replacement before the execution callback prevents transport', async () => {
  for (const change of ['cancel', 'replace']) {
    const controller = new AbortController();
    const host = setup(async (ctx, action, exec, operation) => {
      assert.equal(exec.signal, controller.signal);
      if (change === 'cancel') controller.abort();
      else host.setPolicy(null);
      return operation();
    });
    await assert.rejects(() => host.adapter.executeEgress(input({ signal: controller.signal }), () => assert.fail('must not send')), { code: 'EXPERT_POLICY_DENIED' });
  }
});

test('a policy failure after delivery reports uncertain acceptance instead of a safe-to-retry denial', async () => {
  const host = setup(async (ctx, action, exec, operation) => {
    await operation();
    return { kind: 'error', text: 'identity changed after execution' };
  });
  await assert.rejects(() => host.adapter.executeEgress(input(), () => ({ taskId: 'task-1' })), { code: 'EXPERT_ACCEPTANCE_UNKNOWN' });
});
