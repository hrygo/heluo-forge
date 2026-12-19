import assert from 'node:assert/strict';
import test from 'node:test';

import { runManagedActivation } from '../src/managed-activation.mjs';

const scope = Object.freeze({
  profile: 'web',
  sessionId: 'session-1',
  generation: 1,
  installId: 'install-1',
});
const requestId = 'attempt-1';
const startTime = 1_000_000;
const proof = Object.freeze({ scope: { ...scope }, expiresAt: startTime + 30_000 });
const lease = Object.freeze({
  scope: { ...scope },
  requestId,
  owned: true,
  healthy: true,
  handle: Symbol('test lease'),
});

function options(overrides) {
  return {
    readScope: () => ({ ...scope }),
    now: () => startTime,
    signal: new AbortController().signal,
    requestId,
    probe: async () => proof,
    acquire: async () => assert.fail('unexpected acquisition'),
    withMount: async () => assert.fail('unexpected mount'),
    release: async () => assert.fail('unexpected release'),
    ...overrides,
  };
}

function recordReleases() {
  const receipts = [];
  return {
    receipts,
    release: async (...args) => {
      assert.equal(args.length, 1, 'cleanup receives the exact receipt without an abort signal');
      receipts.push(args[0]);
    },
  };
}

test('Coremail 拒绝缺失或无效的会话作用域，预先取消也不探测', async (t) => {
  const cases = [
    ['会话未授权', null],
    ['未知 profile', { ...scope, profile: 'terminal' }],
    ['空会话标识', { ...scope, sessionId: '' }],
    ['代次为零', { ...scope, generation: 0 }],
    ['代次超出安全整数范围', { ...scope, generation: Number.MAX_SAFE_INTEGER + 1 }],
    ['空安装标识', { ...scope, installId: '' }],
    ['调用已取消', scope, AbortSignal.abort()],
  ];
  for (const [name, currentScope, signal] of cases) {
    await t.test(name, async () => {
      await runManagedActivation(options({
        readScope: () => currentScope,
        ...(signal && { signal }),
        probe: async () => assert.fail('inactive scope must not be probed'),
      }));
    });
  }
});

test('Coremail 只凭同一安装与会话的短期有效证明取得持有权', async (t) => {
  const cases = [
    ['探测不可达', null],
    ['到期时间为字符串', { ...proof, expiresAt: String(proof.expiresAt) }],
    ['到期时间非有限值', { ...proof, expiresAt: Infinity }],
    ['达到到期时刻', { ...proof, expiresAt: startTime }],
    ['有效期超过 360 秒', { ...proof, expiresAt: startTime + 360_001 }],
    ['证明绑定另一个安装', { ...proof, scope: { ...scope, installId: 'install-2' } }],
    ['证明绑定另一个会话', { ...proof, scope: { ...scope, sessionId: 'session-2' } }],
  ];
  for (const [name, returnedProof] of cases) {
    await t.test(name, async () => {
      await runManagedActivation(options({ probe: async () => returnedProof }));
    });
  }
});

test('Coremail 在探测完成后复查会话代次', async () => {
  const currentScope = { ...scope };
  await runManagedActivation(options({
    readScope: () => currentScope,
    probe: async () => {
      currentScope.generation += 1;
      return proof;
    },
  }));
});

test('Coremail 不挂载或释放归属不明的回执', async (t) => {
  const cases = [
    ['未取得持有权', null],
    ['回执属于同一会话的另一请求', { ...lease, requestId: 'attempt-2' }],
    ['回执属于另一 profile', { ...lease, scope: { ...scope, profile: 'heluo-desktop' } }],
    ['回执属于另一会话代次', { ...lease, scope: { ...scope, generation: 2 } }],
    ['回执没有声明当前请求持有', { ...lease, owned: false }],
  ];
  for (const [name, receipt] of cases) {
    await t.test(name, async () => {
      await runManagedActivation(options({ acquire: async () => receipt }));
    });
  }
});

test('Coremail 服务不健康时仅释放本次取得的持有权', async () => {
  const receipt = { ...lease, healthy: false };
  const { receipts, release } = recordReleases();
  await runManagedActivation(options({ acquire: async () => receipt, release }));
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0], receipt);
});

test('Coremail 取消后收到迟到成功，只释放旧请求取得的持有权', async () => {
  const controller = new AbortController();
  const acquired = Promise.withResolvers();
  const completeAcquisition = Promise.withResolvers();
  const { receipts, release } = recordReleases();
  let currentScope = scope;
  const activation = runManagedActivation(options({
    readScope: () => currentScope,
    signal: controller.signal,
    acquire: async (_, __, context) => {
      acquired.resolve(context);
      return completeAcquisition.promise;
    },
    release,
  }));

  const context = await Promise.race([acquired.promise, activation.then(() => null)]);
  assert.equal(context?.requestId, requestId);
  controller.abort();
  currentScope = { ...scope, sessionId: 'session-2', generation: 2 };
  completeAcquisition.resolve(lease);
  await activation;

  assert.equal(context.signal.aborted, true);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0], lease);
});

test('Coremail 证明在取得持有权期间到期时关闭入口并释放本次回执', async () => {
  let time = startTime;
  const { receipts, release } = recordReleases();
  await runManagedActivation(options({
    now: () => time,
    acquire: async () => {
      time = proof.expiresAt;
      return lease;
    },
    release,
  }));
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0], lease);
});

test('Coremail 观察到时钟回拨后关闭已提交的入口，时间恢复也不能重新开放', async () => {
  let time = startTime;
  const { receipts, release } = recordReleases();
  await runManagedActivation(options({
    now: () => time,
    acquire: async () => lease,
    withMount: async (_, { commit, isActive }) => {
      assert.equal(commit(), true);
      time += 1_000;
      assert.equal(commit(), true);
      assert.equal(isActive(), true);
      time -= 1;
      assert.equal(isActive(), false);
      time = startTime + 2_000;
      assert.equal(commit(), false);
      assert.equal(isActive(), false);
    },
    release,
  }));
  assert.deepEqual(receipts, [lease]);
});

test('Coremail 延迟挂载期间保持关闭，撤回后拒绝提交并先反挂载再释放', async () => {
  let currentScope = scope;
  const mounted = Promise.withResolvers();
  const completeMount = Promise.withResolvers();
  const attached = new Set();
  const { receipts, release } = recordReleases();
  const activation = runManagedActivation(options({
    readScope: () => currentScope,
    acquire: async () => lease,
    withMount: async (_, { commit, isActive }) => {
      attached.add('host route');
      try {
        mounted.resolve(isActive);
        await completeMount.promise;
        assert.equal(commit(), false);
        assert.equal(isActive(), false);
      } finally {
        attached.delete('host route');
      }
    },
    release: async (...args) => {
      assert.equal(attached.size, 0);
      await release(...args);
    },
  }));

  const isActive = await Promise.race([mounted.promise, activation.then(() => null)]);
  assert.equal(typeof isActive, 'function');
  assert.equal(isActive(), false);
  assert.equal(receipts.length, 0);
  currentScope = null;
  completeMount.resolve();
  await activation;

  assert.equal(isActive(), false);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0], lease);
});

test('Coremail 开放已提交的 Desktop 入口，取消后旧引用立即失效', async () => {
  const desktopScope = { ...scope, profile: 'heluo-desktop' };
  const desktopProof = { ...proof, scope: { ...desktopScope } };
  const desktopLease = { ...lease, scope: { ...desktopScope } };
  const controller = new AbortController();
  const phases = [];
  let oldAccess;

  await runManagedActivation(options({
    readScope: () => ({ ...desktopScope }),
    signal: controller.signal,
    probe: async (probedScope) => {
      assert.deepEqual(probedScope, desktopScope);
      return desktopProof;
    },
    acquire: async (acquiredScope, checkedProof, context) => {
      assert.deepEqual(acquiredScope, desktopScope);
      assert.deepEqual(checkedProof, desktopProof);
      assert.equal(context.requestId, requestId);
      return desktopLease;
    },
    withMount: async (mountedLease, { signal, commit, isActive }) => {
      assert.equal(mountedLease, desktopLease);
      assert.equal(isActive(), false);
      assert.equal(commit(), true);
      oldAccess = () => isActive() && 'available';
      assert.equal(oldAccess(), 'available');
      controller.abort();
      assert.equal(signal.aborted, true);
      assert.equal(oldAccess(), false);
      phases.push('detached');
    },
    release: async (releasedLease) => {
      assert.equal(releasedLease, desktopLease);
      assert.equal(oldAccess(), false);
      phases.push('released');
    },
  }));

  assert.deepEqual(phases, ['detached', 'released']);
  assert.equal(oldAccess(), false);
});

test('Coremail 入口察觉会话撤回后永久关闭旧授予', async () => {
  let currentScope = scope;
  const { receipts, release } = recordReleases();
  await runManagedActivation(options({
    readScope: () => currentScope,
    acquire: async () => lease,
    withMount: async (_, { commit, isActive }) => {
      assert.equal(commit(), true);
      assert.equal(isActive(), true);
      currentScope = null;
      assert.equal(isActive(), false);
      currentScope = scope;
      assert.equal(isActive(), false);
      assert.equal(commit(), false);
    },
    release,
  }));

  assert.equal(receipts.length, 1);
  assert.equal(receipts[0], lease);
});

test('Coremail 挂载抛错时清理部分挂载，再释放原回执并传播原异常', async () => {
  const failure = new Error('fixture registration failed');
  const attached = new Set();
  const { receipts, release } = recordReleases();
  let mountControls;

  await assert.rejects(runManagedActivation(options({
    acquire: async () => lease,
    withMount: async (_, controls) => {
      mountControls = controls;
      attached.add('host route');
      try {
        assert.equal(controls.isActive(), false);
        throw failure;
      } finally {
        attached.delete('host route');
      }
    },
    release: async (...args) => {
      assert.equal(attached.size, 0);
      assert.equal(mountControls.isActive(), false);
      await release(...args);
    },
  })), (error) => error === failure);

  assert.equal(receipts.length, 1);
  assert.equal(receipts[0], lease);
  assert.equal(mountControls.commit(), false);
});

test('Coremail 正常退出后旧引用失效，释放失败单独标记为待查证', async () => {
  const failure = new Error('fixture release failed');
  let mountControls;
  let releaseCount = 0;

  await assert.rejects(runManagedActivation(options({
    acquire: async () => lease,
    withMount: async (_, controls) => {
      mountControls = controls;
      assert.equal(controls.commit(), true);
      assert.equal(controls.isActive(), true);
    },
    release: async (releasedLease) => {
      releaseCount += 1;
      assert.equal(releasedLease, lease);
      assert.equal(mountControls.isActive(), false);
      throw failure;
    },
  })), (error) => error.code === 'MANAGED_ACTIVATION_RELEASE_UNCONFIRMED' &&
    error instanceof AggregateError && error.errors.length === 1 && error.errors[0] === failure);

  assert.equal(releaseCount, 1);
  assert.equal(mountControls.isActive(), false);
  assert.equal(mountControls.commit(), false);
});

test('Coremail 卸载前关闭已提交的入口，卸载挂起时仍拒绝旧引用', async () => {
  const closing = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const { receipts, release } = recordReleases();
  const attempt = runManagedActivation(options({
    acquire: async () => lease,
    withMount: async (_lease, controls) => {
      assert.equal(controls.commit(), true);
      controls.revoke();
      closing.resolve(controls);
      await finish.promise;
    },
    release,
  }));

  const controls = await Promise.race([closing.promise, attempt.then(() => null)]);
  try {
    assert.equal(controls.isActive(), false);
    assert.equal(controls.commit(), false);
    assert.equal(receipts.length, 0);
  } finally {
    finish.resolve();
  }
  await attempt;
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0], lease);
});

test('Coremail 取得持有权的结果不明时保留异常且不猜测释放', async () => {
  const failure = new Error('fixture acquisition result unknown');
  await assert.rejects(runManagedActivation(options({
    acquire: async () => { throw failure; },
  })), (error) => error === failure);
});

test('Coremail 挂载与释放均失败时保留两项异常', async () => {
  const mountError = new Error('fixture registration failed');
  const releaseError = new Error('fixture release not confirmed');
  await assert.rejects(runManagedActivation(options({
    acquire: async () => lease,
    withMount: async () => { throw mountError; },
    release: async () => { throw releaseError; },
  })), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.code, 'MANAGED_ACTIVATION_RELEASE_UNCONFIRMED');
    assert.deepEqual(error.errors, [mountError, releaseError]);
    return true;
  });
});
