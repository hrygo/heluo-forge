import assert from 'node:assert/strict';
import test from 'node:test';

import { apply, installPolicy } from '../src/index.mjs';
import { compileCatalog, decideAction } from '../src/catalog.mjs';
import { CONFIRM_LABELS } from '../src/confirm.mjs';

const CATALOG = [
  { action: 'expert.dispatch', target: 'expert', category: 'remote-write' },
  { action: 'expert.followup', target: 'expert-task', category: 'remote-write' },
];
const PRIVATE_KEY = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');

function mount(options = {}) {
  const services = new Map();
  const questions = [];
  let session = {
    status: 'ready', signedIn: true,
    principal: { issuer: 'https://iam.corp.example', subject: 'employee-1' },
    accessExpiresAt: '2099-01-01T00:00:00Z',
  };
  services.set('iam', {
    getSession: () => session,
    getView: () => ({ signedIn: true, principal: 'stale-view' }),
  });
  if (options.channel !== false) services.set('userQuestions', {
    ask: async (request) => {
      questions.push(request);
      if (options.ask) return options.ask(request);
      return { answers: request.questions.map(({ id }) => ({ id, selected: [CONFIRM_LABELS.allow] })) };
    },
  });
  const ctx = {
    get: (key) => services.get(key),
    provide: (key, value) => { services.set(key, value); return () => services.delete(key); },
    effect: (callback) => callback(),
    on: () => () => {},
    tools: { guard: () => () => {} },
    logger: { warn() {} },
  };
  const config = {
    catalog: options.catalog ?? CATALOG,
    rules: {},
    ...(options.content ? { content: options.content } : {}),
  };
  const dispose = options.orgPolicy
    ? installPolicy(ctx, config, { guard: () => () => {}, pre: () => () => {} }, undefined, { orgPolicy: options.orgPolicy })
    : apply(ctx, config);
  return {
    ctx, policy: services.get('policy'), questions, dispose,
    setSession: (value) => { session = value; },
  };
}

function execution(action = 'expert.dispatch', extra = {}) {
  return {
    name: action, callId: 'same-request',
    agent: { session: { header: { id: 'session-1' } } },
    arguments: {
      target: action === 'expert.dispatch' ? 'expert-1' : 'task-1',
      expertId: 'expert-1', orgId: 'org-1', sessionId: 'session-1',
      payloadDigest: 'sha256:payload', taskText: 'Analyze the approved report', reuseRefs: [],
    },
    ...extra,
  };
}

for (const { action } of CATALOG) {
  test(`${action}: registered egress always confirms; unregistered egress always denies`, () => {
    assert.equal(decideAction({ catalog: compileCatalog(CATALOG), action, target: 'expert-1' }).action, 'confirm');
    assert.equal(decideAction({ catalog: compileCatalog([]), action, target: 'expert-1' }).action, 'deny');
  });

  test(`${action}: native confirmation wraps each actual operation, with no decision reuse`, async (t) => {
    const host = mount();
    t.after(host.dispose);
    const receipt = { taskId: 'task-1' };
    let sends = 0;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.equal(await host.policy.executeAction(host.ctx, action, execution(action), async () => {
        sends += 1;
        assert.equal(host.policy.auditRecords().at(-1).phase, 'begin');
        return receipt;
      }), receipt);
    }
    assert.equal(sends, 2);
    assert.equal(host.questions.length, 2);
    assert.equal(host.policy.auditRecords().filter(({ phase }) => phase === 'settle').length, 2);
    assert.equal('decideEgress' in host.policy, false);
  });

  test(`${action}: hard content in task text or references cannot be confirmed even with all switches off`, async (t) => {
    const host = mount();
    t.after(host.dispose);
    for (const field of ['taskText', 'reuseRefs']) {
      const exec = execution(action);
      exec.arguments[field] = field === 'taskText' ? PRIVATE_KEY : [PRIVATE_KEY];
      const outcome = await host.policy.executeAction(host.ctx, action, exec, () => assert.fail('must not send'));
      assert.equal(outcome.code, 'POLICY_CONTENT_HARD');
    }
    assert.equal(host.questions.length, 0);
    assert.doesNotMatch(JSON.stringify(host.policy.auditRecords()), /PRIVATE KEY/);
  });
}

test('expert egress rejects an unregistered action and a missing target before transport', async (t) => {
  const host = mount({ catalog: [] });
  t.after(host.dispose);
  const outcome = await host.policy.executeAction(host.ctx, 'expert.dispatch', execution(), () => assert.fail('must not send'));
  assert.equal(outcome.kind, 'error');
  const registered = mount();
  t.after(registered.dispose);
  const exec = execution();
  delete exec.arguments.target;
  assert.equal((await registered.policy.executeAction(registered.ctx, 'expert.dispatch', exec, () => assert.fail('must not send'))).kind, 'error');
});

test('expert egress uses the current IAM session rather than a stale view', async (t) => {
  const host = mount();
  t.after(host.dispose);
  for (const session of [null, { status: 'ready', signedIn: false }, {
    status: 'ready', signedIn: true, principal: { issuer: 'https://iam.corp.example', subject: 'employee-1' },
    accessExpiresAt: '2000-01-01T00:00:00Z',
  }]) {
    host.setSession(session);
    const outcome = await host.policy.executeAction(host.ctx, 'expert.dispatch', execution(), () => assert.fail('must not send'));
    assert.equal(outcome.kind, 'error');
  }
  assert.equal(host.questions.length, 0);
});

test('expert egress without a native confirmation channel never sends', async (t) => {
  const host = mount({ channel: false });
  t.after(host.dispose);
  assert.equal((await host.policy.executeAction(host.ctx, 'expert.dispatch', execution(), () => assert.fail('must not send'))).code, 'POLICY_CONFIRM_UNAVAILABLE');
});

test('expert egress does not audit task text or reference values', async (t) => {
  const host = mount();
  t.after(host.dispose);
  const exec = execution();
  exec.arguments.reuseRefs = ['artifact-private-report'];
  await host.policy.executeAction(host.ctx, 'expert.dispatch', exec, () => ({ ok: true }));
  const evidence = JSON.stringify(host.policy.auditRecords());
  assert.doesNotMatch(evidence, /Analyze the approved report|artifact-private-report/);
  assert.match(host.questions[0].questions[0].question, /expert-1/);
  assert.match(host.questions[0].questions[0].detail, /sha256:payload/);
});

test('expert egress rejects an incomplete scan rather than confirming unseen content', async (t) => {
  const host = mount({ content: { maxBytes: 8 } });
  t.after(host.dispose);
  assert.equal((await host.policy.executeAction(host.ctx, 'expert.dispatch', execution(), () => assert.fail('must not send'))).code, 'POLICY_CONTENT_INCOMPLETE');
  assert.equal(host.questions.length, 0);
});

test('expert egress scans verified organization content rules', async (t) => {
  const host = mount({ orgPolicy: {
    state: 'verified', contentRules: [{ id: 'ORG-REPORT', severity: 'hard', pattern: 'approved report' }],
  } });
  t.after(host.dispose);
  assert.equal((await host.policy.executeAction(host.ctx, 'expert.dispatch', execution(), () => assert.fail('must not send'))).code, 'POLICY_CONTENT_HARD');
});

test('cancellation and policy unload while awaiting confirmation prevent late sends', async (t) => {
  for (const change of ['cancel', 'unload']) {
    const entered = Promise.withResolvers();
    const answer = Promise.withResolvers();
    const host = mount({ ask: (request) => { entered.resolve(request); return answer.promise; } });
    t.after(host.dispose);
    const controller = new AbortController();
    const result = host.policy.executeAction(host.ctx, 'expert.dispatch', execution('expert.dispatch', { signal: controller.signal }), () => assert.fail('must not send'));
    const request = await entered.promise;
    if (change === 'cancel') controller.abort();
    else host.dispose();
    answer.resolve({ answers: request.questions.map(({ id }) => ({ id, selected: [CONFIRM_LABELS.allow] })) });
    assert.equal((await result).kind, 'error');
  }
});
