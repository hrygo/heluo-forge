import assert from 'node:assert/strict';
import test from 'node:test';

import { apply } from '../src/index.mjs';

const write = { action: 'gitee.issue.write', target: 'issue', category: 'dev-write' };

function host(config = {}) {
  const services = new Map(), listeners = new Map(), commands = new Map(), guards = [];
  services.set('iam', { getView: () => ({ signedIn: true, principal: { subject: 'svc-policy-test' } }) });
  const ctx = {
    get: (key) => key === 'commands' ? { register: (definition) => {
      commands.set(definition.name, definition);
      return () => commands.delete(definition.name);
    } } : services.get(key),
    provide: (key, value) => (services.set(key, value), () => services.delete(key)),
    effect: (callback) => callback(),
    on: (event, listener) => (listeners.set(event, listener), () => listeners.delete(event)),
    tools: { guard: (callback) => (guards.push(callback), () => guards.splice(guards.indexOf(callback), 1)) },
  };
  const dispose = apply(ctx, { catalog: [write], tools: { synthetic: write.action }, ...config });
  return { ctx, policy: services.get('policy'), guards, commands, listeners, dispose };
}

const execution = (args = { target: 'repo-A' }) => ({ name: 'synthetic', arguments: args, callId: 'call-1', agent: { kind: 'agent' }, signal: new AbortController().signal });
const invocation = () => ({ commandId: 'command-1', target: 'repo-A', rawInput: 'repo-A', signal: new AbortController().signal });
const allow = async () => ({ kind: 'allow' });
const accept = async () => ({ kind: 'accept' });

for (const failure of ['missing', 'failing', 'timeout']) {
  test(`a ${failure} audit sink refuses commands with zero body calls`, async () => {
    const h = host({ audit: { sink: 'memory', timeoutMs: 10 } });
    let runs = 0;
    if (failure === 'missing') h.policy.setAuditSink(null);
    if (failure === 'failing') h.policy.setAuditSink({ durable: true, append() { throw new Error('synthetic failure'); } });
    if (failure === 'timeout') h.policy.setAuditSink({ durable: true, append: () => new Promise(() => {}) });
    h.policy.registerCommand(h.ctx, { name: 'synthetic-write', description: 'Write a synthetic issue', action: write.action,
      handler: async () => (++runs, { kind: 'success', text: 'written' }) });
    const keepAlive = setTimeout(() => {}, 1_000);
    try {
      const result = await h.commands.get('synthetic-write').handler(invocation());
      assert.equal(result.kind, 'error');
      assert.equal(result.text.includes('审计'), false, 'user copy must not mention the audit word');
      assert.match(result.text, /记录|存储|重试/u);
      assert.equal(runs, 0);
    } finally { clearTimeout(keepAlive); h.dispose(); }
  });
}

test('a guard cannot allow a call that no pre-execute stage admitted', () => {
  const h = host();
  assert.match(String(h.guards[0](execution())), /not admitted/u);
  assert.deepEqual(h.policy.auditRecords(), []);
  h.dispose();
});

test('a receipt is specific to one execution and its audited arguments', async () => {
  const h = host();
  const exec = execution();
  await h.listeners.get('tools/pre-execute')(exec, allow);
  assert.match(String(h.guards[0](execution())), /already admitted/u, 'another object cannot reuse a call id');
  exec.arguments.target = 'repo-B';
  assert.match(String(h.guards[0](exec)), /changed/u);
  const fresh = execution();
  await h.listeners.get('tools/pre-execute')(fresh, allow);
  assert.equal(h.guards[0](fresh), undefined);
  assert.match(String(h.guards[0](fresh)), /used/u);
  h.dispose();
});

test('an audited tool has one admission and cannot replay its receipt', async () => {
  const h = host();
  const exec = execution();
  await h.listeners.get('tools/pre-execute')(exec, allow);
  assert.equal(h.guards[0](exec), undefined);
  assert.match(String(h.guards[0](exec)), /used|consumed/u);
  await h.listeners.get('tools/post-execute')(exec, { isError: false }, accept);
  assert.equal(h.policy.auditRecords().length, 2);
  h.dispose();
});

test('commands settle successful and throwing outcomes through the same audit barrier', async () => {
  const h = host();
  h.policy.registerCommand(h.ctx, { name: 'synthetic-write', description: 'Write a synthetic issue', action: write.action,
    handler: async () => ({ kind: 'success', text: 'written' }) });
  assert.equal((await h.commands.get('synthetic-write').handler(invocation())).kind, 'success');
  assert.deepEqual(h.policy.auditRecords().map((r) => r.phase), ['begin', 'settle']);
  h.policy.registerCommand(h.ctx, { name: 'synthetic-error', description: 'Exercise an error outcome', action: write.action,
    handler: async () => { throw new Error('synthetic body error'); } });
  await assert.rejects(() => h.commands.get('synthetic-error').handler(invocation()), /synthetic body error/);
  assert.equal(h.policy.auditRecords().at(-1).decision, 'error');
  h.dispose();
});

test('a command settle failure preserves its result and denies the next command', async () => {
  const h = host();
  let writes = 0, runs = 0;
  h.policy.setAuditSink({ durable: true, append() { if (++writes > 1) throw new Error('synthetic settle error'); } });
  h.policy.registerCommand(h.ctx, { name: 'synthetic-write', description: 'Write a synthetic issue', action: write.action,
    handler: async () => (++runs, { kind: 'success', text: 'executed' }) });
  assert.equal((await h.commands.get('synthetic-write').handler(invocation())).kind, 'success');
  assert.equal(h.policy.auditDegraded(), true);
  assert.equal((await h.commands.get('synthetic-write').handler(invocation())).kind, 'error');
  assert.equal(runs, 1);
  h.dispose();
});

test('retained commands fail closed after their policy is disposed', async () => {
  const h = host();
  let runs = 0;
  h.policy.registerCommand(h.ctx, { name: 'retained', description: 'Exercise lifecycle cleanup', action: write.action,
    handler: async () => (++runs, { kind: 'success' }) });
  const retained = h.commands.get('retained').handler;
  h.dispose();
  assert.match((await retained(invocation())).text, /no longer mounted/u);
  assert.equal(runs, 0);
});

test('concurrent preparation and reuse after settlement cannot mint another admission', async () => {
  const h = host();
  let release, writes = 0;
  h.policy.setAuditSink({ durable: true, append() {
    if (++writes === 1) return new Promise((resolve) => { release = resolve; });
  } });
  const exec = execution();
  const first = h.listeners.get('tools/pre-execute')(exec, allow);
  const concurrent = await h.listeners.get('tools/pre-execute')(exec, allow);
  assert.equal(concurrent.kind, 'deny');
  release();
  assert.equal((await first).kind, 'allow');
  assert.equal(h.guards[0](exec), undefined);
  await h.listeners.get('tools/post-execute')(exec, { isError: false }, accept);
  assert.equal((await h.listeners.get('tools/pre-execute')(exec, allow)).kind, 'deny');
  assert.equal(writes, 2, 'one begin and one settle only');
  h.dispose();
});

test('structured command arguments are normalized once and parser errors are redacted', async () => {
  const h = host();
  let runs = 0;
  h.policy.registerCommand(h.ctx, { name: 'structured', description: 'Use a trusted argument parser', action: write.action,
    resolveArguments: () => ({ target: 'repo-normalized' }),
    handler: async (_invocation, args) => (++runs, { kind: 'success', text: args.target }) });
  assert.equal((await h.commands.get('structured').handler(invocation())).text, 'repo-normalized');
  assert.equal(h.policy.auditRecords()[0].target, 'repo-normalized');
  for (const [name, resolver] of [['invalid', () => 'not an argument object'], ['throwing', () => { throw new Error('secret-canary'); }]]) {
    h.policy.registerCommand(h.ctx, { name, description: 'Exercise parser rejection', action: write.action,
      resolveArguments: resolver, handler: async () => (++runs, { kind: 'success' }) });
    const result = await h.commands.get(name).handler(invocation());
    assert.equal(result.kind, 'error');
    assert.equal(result.text.includes('secret-canary'), false);
  }
  assert.equal(runs, 1);
  h.dispose();
});

/**
 * `subject` 是 provider 自证（Gitee guard 要求 `gitee`，见 `gitee-guard.mjs` 的
 * `GITEE_AUDIT_SUBJECT`），IAM 身份在 `actor`。两者混写会让"写成功"被 Gitee 判成
 * `GITEE_AUDIT_PROVIDER_MISMATCH`。评审 P1 的回归位。
 */
function namedHost(toolName) {
  const services = new Map(), listeners = new Map(), guards = [];
  services.set('iam', { getView: () => ({ signedIn: true, principal: { subject: 'svc-policy-test' } }) });
  const ctx = {
    get: (key) => services.get(key),
    provide: (key, value) => (services.set(key, value), () => services.delete(key)),
    effect: (callback) => callback(),
    on: (event, listener) => (listeners.set(event, listener), () => listeners.delete(event)),
    tools: { guard: (callback) => (guards.push(callback), () => guards.splice(guards.indexOf(callback), 1)) },
  };
  const dispose = apply(ctx, { catalog: [write], tools: { [toolName]: write.action } });
  return { policy: services.get('policy'), listeners, dispose };
}

test('the audit record carries the provider as subject and the IAM identity as actor', async () => {
  const h = namedHost('forge_gitee_issue_write');
  const exec = { ...execution({ target: 'repo-A' }), name: 'forge_gitee_issue_write', callId: 'gitee-1' };
  assert.equal((await h.listeners.get('tools/pre-execute')(exec, allow)).kind, 'allow');
  const [record] = h.policy.auditRecords();
  assert.equal(record.subject, 'gitee', 'Gitee guard 只认 gitee 这个自证值');
  assert.equal(record.actor, 'svc-policy-test', 'IAM 身份单独记录，不被 subject 覆盖');
  assert.notEqual(record.subject, record.actor);
  h.dispose();
});

test('a devops call declares its own provider and never claims gitee', async () => {
  const h = namedHost('forge_devops_change_update');
  const exec = { ...execution({ target: 'CHG-1' }), name: 'forge_devops_change_update', callId: 'devops-1' };
  assert.equal((await h.listeners.get('tools/pre-execute')(exec, allow)).kind, 'allow');
  const [record] = h.policy.auditRecords();
  assert.equal(record.subject, 'devops');
  assert.equal(record.actor, 'svc-policy-test');
  h.dispose();
});

test('the audited digest covers the body, not just the arguments', async () => {
  const h = host();
  const pre = h.listeners.get('tools/pre-execute');
  const first = { ...execution({ target: 'repo-A' }), callId: 'body-1', content: { title: 'title', body: 'first body' } };
  const second = { ...execution({ target: 'repo-A' }), callId: 'body-2', content: { title: 'title', body: 'second body' } };
  const same = { ...execution({ target: 'repo-A' }), callId: 'body-3', content: { title: 'title', body: 'first body' } };
  for (const exec of [first, second, same]) assert.equal((await pre(exec, allow)).kind, 'allow');
  const digests = h.policy.auditRecords().filter((record) => record.phase === 'begin').map((record) => record.contentDigest);
  assert.equal(digests.length, 3);
  assert.notEqual(digests[0], digests[1], '同参数不同正文必须得到不同摘要');
  assert.equal(digests[0], digests[2], '同参数同正文得到同一摘要');
  assert.match(digests[0], /^[0-9a-f]{64}$/u);
  h.dispose();
});

test('a body supplied by a function is resolved before the digest is written', async () => {
  const h = host();
  const exec = { ...execution({ target: 'repo-A' }), callId: 'fn-1', content: async () => ({ body: 'lazy body' }) };
  assert.equal((await h.listeners.get('tools/pre-execute')(exec, allow)).kind, 'allow');
  const [record] = h.policy.auditRecords();
  assert.match(record.contentDigest, /^[0-9a-f]{64}$/u);
  h.dispose();
});

test('missing or blank callId synthesizes unique verifiable operationId across begin/settle and confirmation phases', async () => {
  const services = new Map(), listeners = new Map(), guards = [];
  services.set('iam', { getView: () => ({ signedIn: true, principal: { subject: 'svc-policy-test' } }) });
  services.set('userQuestions', {
    ask: async (request) => ({
      answers: request.questions.map((question) => ({ id: question.id, selected: [question.options[0].label] })),
    }),
  });
  const ctx = {
    get: (key) => services.get(key),
    provide: (key, value) => (services.set(key, value), () => services.delete(key)),
    effect: (callback) => callback(),
    on: (event, listener) => (listeners.set(event, listener), () => listeners.delete(event)),
    tools: { guard: (callback) => (guards.push(callback), () => guards.splice(guards.indexOf(callback), 1)) },
  };
  const push = { action: 'gitee.git.push', target: 'repository', category: 'remote-write' };
  const dispose = apply(ctx, {
    catalog: [write, push],
    rules: { confirmPush: true },
    tools: { synthetic: write.action, synthetic_push: push.action },
  });
  const policy = services.get('policy');
  try {
    await policy.executeAction(ctx, write.action, { name: 'synthetic', arguments: { target: 'repo-1' }, agent: { kind: 'agent' } }, async () => ({ status: 'done' }));
    await policy.executeAction(ctx, write.action, { name: 'synthetic', arguments: { target: 'repo-2' }, callId: '   ', agent: { kind: 'agent' } }, async () => ({ status: 'done' }));
    await policy.executeAction(ctx, push.action, { name: 'synthetic_push', arguments: { target: 'repo-3' }, agent: { kind: 'agent' } }, async () => ({ status: 'done' }));

    const records = policy.auditRecords();
    const byTarget = (target) => records.filter((item) => item.target === target);
    const r1 = byTarget('repo-1');
    const r2 = byTarget('repo-2');
    const r3 = byTarget('repo-3');

    assert.deepEqual(r1.map((item) => item.phase), ['begin', 'settle']);
    assert.deepEqual(r2.map((item) => item.phase), ['begin', 'settle']);
    assert.deepEqual(r3.map((item) => item.phase), ['asked', 'answered', 'begin', 'settle']);
    assert.match(r1[0].operationId, /^op-[0-9a-f-]{36}$/u);
    assert.equal(r1[0].operationId, r1[1].operationId);
    assert.match(r2[0].operationId, /^op-[0-9a-f-]{36}$/u);
    assert.equal(r2[0].operationId, r2[1].operationId);
    assert.notEqual(r1[0].operationId, r2[0].operationId, 'distinct calls without callId must receive distinct operationIds');
    assert.equal(new Set(r3.map((item) => item.operationId)).size, 1, 'asked/answered/begin/settle share one operationId');
    assert.notEqual(r3[0].operationId, r1[0].operationId);
  } finally {
    dispose();
  }
});

for (const failure of ['missing', 'failing', 'timeout']) {
  test(`executeAction and pre-execute refuse with zero side effects on ${failure} pre-audit sink`, async () => {
    const h = host({ audit: { sink: 'memory', timeoutMs: 10 } });
    let runs = 0;
    if (failure === 'missing') h.policy.setAuditSink(null);
    if (failure === 'failing') h.policy.setAuditSink({ durable: true, append() { throw new Error('synthetic disk error'); } });
    if (failure === 'timeout') h.policy.setAuditSink({ durable: true, append: () => new Promise(() => {}) });
    const keepAlive = setTimeout(() => {}, 1_000);
    try {
      const execResult = await h.policy.executeAction(
        h.ctx,
        write.action,
        { ...execution({ target: 'repo-fault' }), callId: `fault-${failure}` },
        async () => (++runs, { status: 'done' }),
      );
      assert.equal(execResult.kind, 'error');
      assert.equal(execResult.text.includes('审计'), false);
      assert.match(execResult.text, /记录|存储|重试/u);
      assert.equal(runs, 0, 'pre-audit failure must occur before business execution');
      assert.equal(h.policy.auditDegraded(), false, 'pre-execution refusal is distinct from post-execution settle gap');
      assert.equal(h.policy.auditGaps().length, 0);

      const preDecision = await h.listeners.get('tools/pre-execute')(
        { ...execution({ target: 'repo-fault-2' }), callId: `pre-fault-${failure}` },
        allow,
      );
      assert.equal(preDecision.kind, 'deny');
      assert.equal(preDecision.reason.includes('审计'), false);
    } finally {
      clearTimeout(keepAlive);
      h.dispose();
    }
  });
}

test('executeAction distinguishes post-execution settle failure and unknown outcome with zero replay during recovery', async () => {
  const h = host();
  let writes = 0;
  let originalRuns = 0;
  let recoveryRuns = 0;
  const sinkLog = [];
  h.policy.setAuditSink({
    kind: 'file',
    durable: true,
    append(record) {
      writes += 1;
      if (writes === 2) throw new Error('synthetic post-execution settle I/O failure');
      sinkLog.push(record);
    },
  });

  // 1. 执行体已运行 1 次但 settle 落盘失败：原结果保留，不自动重放；屏障进入降级态。
  const first = await h.policy.executeAction(
    h.ctx,
    write.action,
    { ...execution({ target: 'repo-settle-gap' }), callId: 'call-gap-1' },
    async () => (++originalRuns, { status: 'unknown', detail: 'downstream timeout after submit' }),
  );
  assert.deepEqual(first, { status: 'unknown', detail: 'downstream timeout after submit' });
  assert.equal(originalRuns, 1);
  assert.equal(h.policy.auditDegraded(), true);
  assert.equal(h.policy.auditGaps().length, 1);
  assert.equal(h.policy.auditGaps()[0].outcome, 'unknown');

  // 2. 缺口未确认前，后续调用被拒绝且零执行（证明恢复前不会重复触发业务副作用）。
  const blocked = await h.policy.executeAction(
    h.ctx,
    write.action,
    { ...execution({ target: 'repo-settle-gap' }), callId: 'call-gap-retry' },
    async () => (++originalRuns, { status: 'done' }),
  );
  assert.equal(blocked.kind, 'error');
  assert.match(blocked.text, /尚未回写|缺口/u);
  assert.equal(originalRuns, 1, 'blocked retry during degraded state must not re-run the business port');

  // 3. 人工确认缺口后恢复，仅执行显式新发起的调用，且不会重放原调用。
  assert.equal(h.policy.acknowledgeAuditGaps(), 1);
  assert.equal(h.policy.auditDegraded(), false);
  const recovered = await h.policy.executeAction(
    h.ctx,
    write.action,
    { ...execution({ target: 'repo-after-recovery' }), callId: 'call-after-recovery' },
    async () => (++recoveryRuns, { status: 'done' }),
  );
  assert.deepEqual(recovered, { status: 'done' });
  assert.equal(originalRuns, 1, 'recovery must never replay the earlier unknown call');
  assert.equal(recoveryRuns, 1);
  const recoveryRecords = sinkLog.filter((item) => item.operationId === 'call-after-recovery');
  assert.deepEqual(recoveryRecords.map((item) => item.phase), ['begin', 'settle']);
  assert.equal(recoveryRecords[1].decision, 'executed');
  h.dispose();
});
