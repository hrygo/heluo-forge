import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import {
  NOTIFY_CHANNEL,
  mountDesktopNotifications,
  summarizeConfirmation,
} from '../src/desktop-notifications.mjs';

function createFakeHost() {
  const listeners = new Map();
  const cleanups = [];
  const warnings = [];
  const ctx = {
    logger: { warn: (msg) => warnings.push(msg) },
    on(event, fn, options) {
      if (!listeners.has(event)) listeners.set(event, []);
      const entry = { fn, options };
      listeners.get(event).push(entry);
      return () => {
        const list = listeners.get(event);
        if (!list) return;
        const idx = list.indexOf(entry);
        if (idx >= 0) list.splice(idx, 1);
      };
    },
    effect(setup) {
      const cleanup = setup();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
  };
  const emit = async (event, request, next) => {
    const list = listeners.get(event) ?? [];
    assert.equal(list.length, 1, `expected one listener for ${event}`);
    return await list[0].fn(request, next);
  };
  const dispose = () => {
    for (const fn of cleanups.splice(0)) fn();
  };
  return { ctx, listeners, warnings, emit, dispose };
}

function createFakeIpc({ connected = true, env = { HELUO_IAM_DESKTOP: '1' }, send } = {}) {
  const sent = [];
  const ipc = Object.assign(new EventEmitter(), {
    connected,
    env,
    send: send ?? ((message, cb) => {
      sent.push(message);
      cb?.(null);
    }),
  });
  return { ipc, sent };
}

test('summarizeConfirmation builds sanitized summaries for all confirmation kinds', () => {
  assert.deepEqual(
    summarizeConfirmation('approval', { toolName: 'bash', reason: 'rm -rf /secret/path' }),
    { kind: 'approval', title: '小原 Work · 等待确认', body: '工具 bash 请求执行确认' },
  );
  assert.deepEqual(
    summarizeConfirmation('approval', {}),
    { kind: 'approval', title: '小原 Work · 等待确认', body: 'Agent 请求执行确认' },
  );
  assert.deepEqual(
    summarizeConfirmation('question', { questions: [{ id: 'plan', intent: { kind: 'plan-review' }, question: 'sensitive' }] }),
    { kind: 'plan-review', title: '小原 Work · 等待确认', body: 'Agent 已生成执行计划，等待你的确认' },
  );
  assert.deepEqual(
    summarizeConfirmation('question', { questions: [{ id: 'cua-app-access', question: 'allow?' }] }),
    { kind: 'app-approval', title: '小原 Work · 等待确认', body: 'Agent 请求应用访问授权，等待你的确认' },
  );
  assert.deepEqual(
    summarizeConfirmation('question', {
      questions: [{ id: 'forge-policy-action', header: '受控写入', question: '确认推送到远端仓库？' }],
    }),
    { kind: 'policy-confirm', title: '小原 Work · 等待确认', body: '受控写入：确认推送到远端仓库？' },
  );
  const longQuestion = '请'.repeat(100);
  const truncated = summarizeConfirmation('question', { questions: [{ id: 'q1', question: longQuestion }] });
  assert.equal(truncated.kind, 'question');
  assert.equal([...truncated.body].length, 80);
  assert.equal(truncated.body.endsWith('…'), true);
});

test('mountDesktopNotifications is a no-op outside heluo-desktop or without connected IPC', () => {
  for (const [base, ipcOpts] of [
    [{ profile: 'web' }, {}],
    [{ profile: 'heluo-desktop' }, { env: {} }],
    [{ profile: 'heluo-desktop' }, { connected: false }],
  ]) {
    const host = createFakeHost();
    const { ipc } = createFakeIpc(ipcOpts);
    mountDesktopNotifications(host.ctx, base, ipc);
    assert.equal(host.listeners.size, 0);
  }
});

test('mountDesktopNotifications observes approval and user-questions passively and settles after next()', async () => {
  const host = createFakeHost();
  const { ipc, sent } = createFakeIpc();
  mountDesktopNotifications(host.ctx, { profile: 'heluo-desktop' }, ipc);

  assert.equal(host.listeners.get('approval/request')[0].options?.prepend, true);
  assert.equal(host.listeners.get('user-questions/request')[0].options?.prepend, true);

  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const approvalPromise = host.emit(
    'approval/request',
    { toolName: 'execute_command', agent: { id: 'sess-1' } },
    async () => {
      await pending;
      return 'allowed-once';
    },
  );

  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, NOTIFY_CHANNEL);
  assert.equal(sent[0].type, 'confirm-requested');
  assert.equal(sent[0].kind, 'approval');
  assert.equal(sent[0].body, '工具 execute_command 请求执行确认');
  assert.equal(sent[0].sessionId, 'sess-1');
  const firstId = sent[0].id;
  assert.equal(typeof firstId, 'string');

  release();
  assert.equal(await approvalPromise, 'allowed-once');
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], { channel: NOTIFY_CHANNEL, type: 'confirm-settled', id: firstId });

  // Also settles when next() rejects without swallowing the error.
  await assert.rejects(
    host.emit(
      'user-questions/request',
      { questions: [{ id: 'q1', question: '请选择分支' }], agent: { id: 'sess-2' } },
      async () => { throw new Error('ASK_ABORTED'); },
    ),
    /ASK_ABORTED/u,
  );
  assert.equal(sent.length, 4);
  assert.equal(sent[2].type, 'confirm-requested');
  assert.equal(sent[2].kind, 'question');
  assert.equal(sent[3].type, 'confirm-settled');
  assert.equal(sent[3].id, sent[2].id);

  host.dispose();
  assert.equal(host.listeners.get('approval/request').length, 0);
  assert.equal(host.listeners.get('user-questions/request').length, 0);
});

test('IPC send failures never block confirmation and disconnect detaches observers', async () => {
  const host = createFakeHost();
  const { ipc } = createFakeIpc({
    send: () => { throw new Error('IPC broken'); },
  });
  mountDesktopNotifications(host.ctx, { profile: 'heluo-desktop' }, ipc);

  const outcome = await host.emit('approval/request', { toolName: 'write_file' }, async () => 'rejected');
  assert.equal(outcome, 'rejected');
  assert.deepEqual(host.warnings, ['forge-desktop-notify: IPC']);

  ipc.emit('disconnect');
  assert.equal(host.listeners.get('approval/request').length, 0);
  assert.equal(host.listeners.get('user-questions/request').length, 0);
});
