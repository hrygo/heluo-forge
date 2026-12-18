import assert from 'node:assert/strict';
import test from 'node:test';
import { apply, default as entry, inject, name } from '../src/index.mjs';
import { ERROR_CODES, WorkspaceRecencyError } from '../src/errors.mjs';
import { STARTUP_SYNC_TIMEOUT_MS, createRecencyController } from '../src/recency.mjs';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createHost(options = {}) {
  const order = (options.workspaces ?? []).map((workspace) => ({
    id: workspace.id,
    sessionIds: [...(workspace.sessionIds ?? [])],
  }));
  const archived = options.archivedSessionIds === undefined ? [] : [...options.archivedSessionIds];
  const calls = { insertBefore: [], list: 0 };
  const warnings = [];
  let listeners = [];
  const teardown = [];

  const registry = {
    list() {
      return order.map((workspace) => ({ id: workspace.id, sessionIds: [...workspace.sessionIds] }));
    },
    async insertBefore(id, beforeId) {
      calls.insertBefore.push([id, beforeId]);
      if (options.delayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      if (options.insertError !== undefined) throw options.insertError;
      const from = order.findIndex((workspace) => workspace.id === id);
      if (from < 0) {
        const error = new Error(`unknown workspace ${id}`);
        error.name = 'WorkspaceOrderInvalidError';
        throw error;
      }
      const without = order.filter((workspace) => workspace.id !== id);
      const at = beforeId === undefined ? without.length : without.findIndex((workspace) => workspace.id === beforeId);
      if (at < 0) {
        const error = new Error(`unknown anchor ${beforeId}`);
        error.name = 'WorkspaceOrderInvalidError';
        throw error;
      }
      order.splice(0, order.length, ...without.slice(0, at), order[from], ...without.slice(at));
      return order.map((workspace) => workspace.id);
    },
  };
  if (options.archivedMode === 'malformed') {
    Object.defineProperty(registry, 'archivedSessionIds', { configurable: true, get: () => 'not-an-array' });
  } else if (options.archivedMode === 'throwing') {
    Object.defineProperty(registry, 'archivedSessionIds', {
      configurable: true,
      get: () => { throw new Error('archive state unavailable'); },
    });
  } else if (options.archivedMode !== 'missing') {
    Object.defineProperty(registry, 'archivedSessionIds', { configurable: true, enumerable: true, get: () => archived });
  }

  const sessionController = {
    list(_request, signal) {
      calls.list += 1;
      if (options.hangingList === true) {
        return new Promise((_resolve, reject) => {
          const fail = () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          };
          if (signal?.aborted) fail();
          else signal?.addEventListener('abort', fail, { once: true });
        });
      }
      if (options.hangingListIgnoresAbort === true) return new Promise(() => {});
      if (options.listError !== undefined) return Promise.reject(options.listError);
      if (options.listSyncError !== undefined) throw options.listSyncError;
      signal?.throwIfAborted?.();
      return Promise.resolve({ items: options.summaries ?? [] });
    },
  };

  const ctx = {
    workspaceRegistry: registry,
    sessionController,
    logger: { warn(...args) { warnings.push(args.join(' ')); } },
    on(event, listener) {
      assert.equal(event, 'session/event');
      listeners.push(listener);
      return () => { listeners = listeners.filter((candidate) => candidate !== listener); };
    },
    effect(effect) {
      const stop = effect();
      teardown.push(stop);
      return () => { if (typeof stop === 'function') stop(); };
    },
  };

  return {
    ctx,
    registry,
    sessionController,
    order,
    archived,
    calls,
    warnings,
    emit(event, session = { id: event?.sessionId ?? 's1' }) {
      for (const listener of [...listeners]) listener(session, event);
    },
    listenerCount: () => listeners.length,
    dispose() {
      while (teardown.length > 0) {
        const stop = teardown.pop();
        if (typeof stop === 'function') stop();
      }
    },
  };
}

const userMessage = (sessionId) => ({
  sessionId,
  event: { type: 'user/message', data: { source: { kind: 'user' } } },
});

test('entry module exposes the Cordis host contract and the startup timeout constant', () => {
  assert.equal(name, 'forge-workspace-recency');
  assert.deepEqual([...inject], ['workspaceRegistry', 'sessionController']);
  assert.equal(entry.apply, apply);
  assert.equal(STARTUP_SYNC_TIMEOUT_MS, 10_000);
});

test('activation fails closed when a required Host capability is unavailable', () => {
  const host = createHost();
  delete host.ctx.workspaceRegistry.insertBefore;
  assert.throws(() => apply(host.ctx), (error) => {
    assert.ok(error instanceof WorkspaceRecencyError);
    assert.equal(error.code, ERROR_CODES.HOST_CAPABILITY_UNAVAILABLE);
    assert.match(error.message, /workspaceRegistry\.list, workspaceRegistry\.insertBefore/u);
    return true;
  });

  const missingArchive = createHost({ archivedMode: 'missing' });
  assert.throws(() => apply(missingArchive.ctx), (error) => error.code === ERROR_CODES.HOST_CAPABILITY_UNAVAILABLE
    && /workspaceRegistry\.archivedSessionIds/u.test(error.message));

  const malformedArchive = createHost({ archivedMode: 'malformed' });
  assert.throws(() => apply(malformedArchive.ctx), (error) => error.code === ERROR_CODES.HOST_CAPABILITY_UNAVAILABLE
    && /workspaceRegistry\.archivedSessionIds/u.test(error.message));

  const throwingArchive = createHost({ archivedMode: 'throwing' });
  assert.throws(() => apply(throwingArchive.ctx), (error) => error.code === ERROR_CODES.HOST_CAPABILITY_UNAVAILABLE
    && /workspaceRegistry\.archivedSessionIds/u.test(error.message));

  const noSessions = createHost();
  delete noSessions.ctx.sessionController.list;
  assert.throws(() => apply(noSessions.ctx), (error) => error.code === ERROR_CODES.HOST_CAPABILITY_UNAVAILABLE
    && /sessionController\.list/u.test(error.message));

  const noListener = createHost();
  delete noListener.ctx.on;
  assert.throws(() => apply(noListener.ctx), (error) => error.code === ERROR_CODES.HOST_CAPABILITY_UNAVAILABLE
    && /session\/event/u.test(error.message));
  assert.equal(apply(null), undefined);
});

test('startup sync moves only the workspace with the latest active session to the front', async () => {
  const host = createHost({
    workspaces: [
      { id: 'w1', sessionIds: ['s1'] },
      { id: 'w2', sessionIds: ['s2'] },
      { id: 'w3', sessionIds: ['s3'] },
    ],
    summaries: [
      { sessionId: 's1', updatedAt: 10 },
      { sessionId: 's2', updatedAt: 20 },
      { sessionId: 's3', updatedAt: 30 },
      { sessionId: 's-blank', updatedAt: 999, blank: true },
      { sessionId: 's-archived', updatedAt: 999 },
      { sessionId: 's-side', updatedAt: 999, origin: 'side' },
      { sessionId: 's-subagent', updatedAt: 999, origin: 'subagent' },
    ],
    archivedSessionIds: ['s-archived'],
  });
  apply(host.ctx);
  await settle();
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w3', 'w1', 'w2']);
  assert.deepEqual(host.calls.insertBefore, [['w3', 'w1']]);
  assert.equal(host.calls.list, 1);
  assert.deepEqual(host.warnings, []);
  host.dispose();
});

test('startup sync does not write when the latest workspace is already first or ties', async () => {
  const alreadyFirst = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
    summaries: [{ sessionId: 's1', updatedAt: 50 }, { sessionId: 's2', updatedAt: 10 }],
  });
  apply(alreadyFirst.ctx);
  await settle();
  assert.deepEqual(alreadyFirst.calls.insertBefore, []);
  assert.deepEqual(alreadyFirst.order.map((workspace) => workspace.id), ['w1', 'w2']);

  const tie = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
    summaries: [{ sessionId: 's1', updatedAt: 50 }, { sessionId: 's2', updatedAt: 50 }],
  });
  apply(tie.ctx);
  await settle();
  assert.deepEqual(tie.calls.insertBefore, []);

  const single = createHost({ workspaces: [{ id: 'w1', sessionIds: ['s1'] }], summaries: [{ sessionId: 's1', updatedAt: 50 }] });
  apply(single.ctx);
  await settle();
  assert.equal(single.calls.list, 0);
  assert.deepEqual(single.calls.insertBefore, []);
  alreadyFirst.dispose();
  tie.dispose();
  single.dispose();
});

test('startup sync re-reads the current registry order after the summary read resolves', async () => {
  const first = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
  });
  let resolveFirst;
  first.ctx.sessionController.list = () => new Promise((resolve) => { resolveFirst = resolve; });
  apply(first.ctx);
  // External reorder while the summary read is pending: w2 already becomes first.
  first.order.splice(0, 2, first.order[1], first.order[0]);
  resolveFirst({ items: [{ sessionId: 's1', updatedAt: 10 }, { sessionId: 's2', updatedAt: 20 }] });
  await settle();
  assert.deepEqual(first.calls.insertBefore, [], 'must not move against the stale pre-await order');
  assert.deepEqual(first.order.map((workspace) => workspace.id), ['w2', 'w1']);
  first.dispose();

  const second = createHost({
    workspaces: [
      { id: 'w1', sessionIds: ['s1'] },
      { id: 'w2', sessionIds: ['s2'] },
      { id: 'w3', sessionIds: ['s3'] },
    ],
  });
  let resolveSecond;
  second.ctx.sessionController.list = () => new Promise((resolve) => { resolveSecond = resolve; });
  apply(second.ctx);
  const [w1, w2, w3] = second.order;
  second.order.splice(0, 3, w3, w1, w2);
  resolveSecond({ items: [{ sessionId: 's1', updatedAt: 10 }, { sessionId: 's2', updatedAt: 50 }, { sessionId: 's3', updatedAt: 5 }] });
  await settle();
  assert.deepEqual(second.calls.insertBefore, [['w2', 'w3']], 'anchor must come from the fresh order');
  assert.deepEqual(second.order.map((workspace) => workspace.id), ['w2', 'w3', 'w1']);
  second.dispose();
});

test('a user message reorders immediately while a hanging startup scan ignores cancellation', async () => {
  const host = createHost({
    workspaces: [
      { id: 'w1', sessionIds: ['s1'] },
      { id: 'w2', sessionIds: ['s2'] },
      { id: 'w3', sessionIds: ['s3'] },
    ],
    hangingListIgnoresAbort: true,
  });
  apply(host.ctx);
  assert.equal(host.calls.list, 1);
  host.emit(userMessage('s3').event, { id: 's3' });
  await settle();
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w3', 'w1', 'w2']);
  assert.deepEqual(host.calls.insertBefore, [['w3', 'w1']]);
  assert.deepEqual(host.warnings, []);

  host.emit(userMessage('s1').event, { id: 's1' });
  await settle();
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w1', 'w3', 'w2']);
  assert.deepEqual(host.warnings, []);
  host.dispose();
});

test('a late startup scan result is discarded after a user message cancelled it', async () => {
  const host = createHost({
    workspaces: [
      { id: 'w1', sessionIds: ['s1'] },
      { id: 'w2', sessionIds: ['s2'] },
      { id: 'w3', sessionIds: ['s3'] },
    ],
  });
  let resolveList;
  let seenSignal;
  host.ctx.sessionController.list = (_request, signal) => {
    seenSignal = signal;
    host.calls.list += 1;
    return new Promise((resolve) => { resolveList = resolve; });
  };
  apply(host.ctx);
  assert.equal(host.calls.list, 1);
  host.emit(userMessage('s3').event, { id: 's3' });
  await settle();
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w3', 'w1', 'w2']);
  assert.equal(seenSignal.aborted, true);
  assert.deepEqual(host.calls.insertBefore, [['w3', 'w1']]);

  resolveList({ items: [{ sessionId: 's2', updatedAt: 999 }] });
  await settle();
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w3', 'w1', 'w2']);
  assert.deepEqual(host.calls.insertBefore, [['w3', 'w1']]);
  assert.deepEqual(host.warnings, []);
  host.dispose();
});

test('startup sync times out, reports a TimeoutError, and keeps serving user messages', async () => {
  for (const mode of ['hangingList', 'hangingListIgnoresAbort']) {
    const host = createHost({
      workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
      [mode]: true,
    });
    const failures = [];
    const controller = createRecencyController({
      workspaceRegistry: host.registry,
      sessionController: host.sessionController,
      reportFailure: (failure) => failures.push(failure),
      startupTimeoutMs: 20,
    });
    await controller.start();
    assert.equal(failures.length, 1, mode);
    assert.equal(failures[0].code, ERROR_CODES.REORDER_FAILED);
    assert.equal(failures[0].name, 'TimeoutError');
    assert.equal(failures[0].message, 'startup session summary read timed out');

    controller.onSessionEvent({ id: 's2' }, userMessage('s2').event);
    await settle();
    assert.deepEqual(host.order.map((workspace) => workspace.id), ['w2', 'w1'], mode);
    assert.deepEqual(host.calls.insertBefore, [['w2', 'w1']], mode);
    controller.dispose();
  }
});

test('a user message moves its workspace to the front and ignores non-qualifying events', async () => {
  const host = createHost({
    workspaces: [
      { id: 'w1', sessionIds: ['s1'] },
      { id: 'w2', sessionIds: ['s2'] },
      { id: 'w3', sessionIds: ['s3'] },
    ],
    archivedSessionIds: ['s-archived'],
  });
  apply(host.ctx);
  await settle();
  assert.deepEqual(host.calls.insertBefore, []);

  const message = userMessage('s3');
  host.emit(message.event, { id: 's3' });
  await settle();
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w3', 'w1', 'w2']);
  assert.deepEqual(host.calls.insertBefore, [['w3', 'w1']]);

  const before = host.calls.insertBefore.length;
  host.emit({ type: 'assistant/message', data: { source: { kind: 'user' } } }, { id: 's1' });
  host.emit({ type: 'user/message', data: { source: { kind: 'system' } } }, { id: 's1' });
  host.emit(userMessage('s-archived').event, { id: 's-archived' });
  host.emit(userMessage('unowned').event, { id: 'unowned' });
  host.emit(userMessage('s3').event, { id: 's3' });
  host.emit(userMessage('s1').event, { id: '' });
  host.emit(userMessage('s2').event, { id: 's2', header: { origin: 'side' } });
  host.emit(userMessage('s1').event, { id: 's1', header: { origin: 'subagent' } });
  await settle();
  assert.equal(host.calls.insertBefore.length, before);
  assert.deepEqual(host.warnings, []);

  host.emit(userMessage('s2').event, { id: 's2', header: { origin: 'rewind' } });
  await settle();
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w2', 'w3', 'w1']);
  host.dispose();
});

test('a message task rechecks archive state when it actually executes', async () => {
  const host = createHost({
    workspaces: [
      { id: 'w1', sessionIds: ['s1'] },
      { id: 'w2', sessionIds: ['s2'] },
      { id: 'w3', sessionIds: ['s3'] },
    ],
  });
  apply(host.ctx);
  await settle();
  host.emit(userMessage('s2').event, { id: 's2' });
  // The task runs on a later microtask; archive before it executes.
  host.archived.push('s2');
  await settle();
  assert.deepEqual(host.calls.insertBefore, []);
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w1', 'w2', 'w3']);

  host.archived.splice(0);
  host.emit(userMessage('s2').event, { id: 's2' });
  await settle();
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w2', 'w1', 'w3']);
  assert.deepEqual(host.warnings, []);
  host.dispose();
});

test('rapid user messages are serialized and settle on the last active workspace', async () => {
  const host = createHost({
    workspaces: [
      { id: 'w1', sessionIds: ['s1'] },
      { id: 'w2', sessionIds: ['s2'] },
      { id: 'w3', sessionIds: ['s3'] },
    ],
    delayMs: 5,
  });
  apply(host.ctx);
  await settle();
  host.emit(userMessage('s1').event, { id: 's1' });
  host.emit(userMessage('s2').event, { id: 's2' });
  host.emit(userMessage('s3').event, { id: 's3' });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w3', 'w2', 'w1']);
  assert.deepEqual(host.calls.insertBefore, [['w2', 'w1'], ['w3', 'w2']]);
  host.dispose();
});

test('a vanished workspace is a silent no-op and other failures are reported without stalling the queue', async () => {
  const vanished = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
    insertError: Object.assign(new Error('workspace gone'), { name: 'WorkspaceOrderInvalidError' }),
  });
  apply(vanished.ctx);
  await settle();
  vanished.emit(userMessage('s2').event, { id: 's2' });
  await settle();
  assert.deepEqual(vanished.warnings, []);
  vanished.dispose();

  let failNext = true;
  const host = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }, { id: 'w3', sessionIds: ['s3'] }],
  });
  const originalInsert = host.ctx.workspaceRegistry.insertBefore;
  host.ctx.workspaceRegistry.insertBefore = async (...args) => {
    if (failNext) {
      failNext = false;
      throw Object.assign(new Error('durable write failed'), { name: 'StorageWriteError' });
    }
    return originalInsert(...args);
  };
  apply(host.ctx);
  await settle();
  host.emit(userMessage('s2').event, { id: 's2' });
  await settle();
  assert.equal(host.warnings.length, 1);
  assert.match(host.warnings[0], new RegExp(ERROR_CODES.REORDER_FAILED, 'u'));
  assert.match(host.warnings[0], /StorageWriteError.*durable write failed/u);
  host.emit(userMessage('s3').event, { id: 's3' });
  await settle();
  assert.equal(host.order[0].id, 'w3');
  assert.equal(host.warnings.length, 1);
  host.dispose();
});

test('failure logs redact paths, identifiers and newlines while keeping the exception name', async () => {
  const host = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
  });
  const rawMessage = [
    'write failed at C:\\synthetic\\secret\\workspace.json',
    'session sess_9f8e7d6c5b4a3210 at /synthetic/secret/session.log',
    'uuid 123e4567-e89b-12d3-a456-426614174000',
  ].join('\n');
  host.ctx.workspaceRegistry.insertBefore = async () => {
    throw Object.assign(new Error(rawMessage), { name: 'NativeHostFailure' });
  };
  apply(host.ctx);
  await settle();
  host.emit(userMessage('s2').event, { id: 's2' });
  await settle();
  assert.equal(host.warnings.length, 1);
  const warning = host.warnings[0];
  assert.match(warning, new RegExp(ERROR_CODES.REORDER_FAILED, 'u'));
  assert.match(warning, /NativeHostFailure/u);
  assert.doesNotMatch(warning, /[\r\n]/u);
  assert.doesNotMatch(warning, /synthetic|secret|workspace\.json|session\.log|sess_9f8e7d6c5b4a3210|123e4567/u);
  assert.match(warning, /<path>/u);
  assert.match(warning, /<id>/u);
  host.dispose();
});

test('a throwing failure sink does not poison the serial write queue', async () => {
  const host = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }, { id: 'w3', sessionIds: ['s3'] }],
  });
  const originalInsert = host.ctx.workspaceRegistry.insertBefore;
  let failNext = true;
  host.ctx.workspaceRegistry.insertBefore = async (...args) => {
    if (failNext) {
      failNext = false;
      throw Object.assign(new Error('durable write failed'), { name: 'StorageWriteError' });
    }
    return originalInsert(...args);
  };
  let warnCalls = 0;
  host.ctx.logger.warn = (...args) => {
    warnCalls += 1;
    host.warnings.push(args.join(' '));
    throw new Error('log sink broken');
  };
  apply(host.ctx);
  await settle();
  host.emit(userMessage('s2').event, { id: 's2' });
  await settle();
  assert.equal(warnCalls, 1);

  host.emit(userMessage('s3').event, { id: 's3' });
  await settle();
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w3', 'w1', 'w2']);
  assert.equal(warnCalls, 1);
  host.dispose();
});

test('malformed registry.list results and runtime archive reads do not crash or write', async () => {
  for (const malformed of [null, undefined, 'not-a-list', 42, {}, [null, 7, { id: 'x' }], [{ id: 'w1', sessionIds: 'bad' }]]) {
    const host = createHost({
      workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
    });
    host.ctx.workspaceRegistry.list = () => malformed;
    apply(host.ctx);
    await settle();
    host.emit(userMessage('s2').event, { id: 's2' });
    await settle();
    assert.deepEqual(host.warnings, [], `malformed list ${JSON.stringify(malformed)}`);
    assert.deepEqual(host.calls.insertBefore, [], `malformed list ${JSON.stringify(malformed)}`);
    host.dispose();
  }

  const runtime = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
  });
  apply(runtime.ctx);
  await settle();
  Object.defineProperty(runtime.ctx.workspaceRegistry, 'archivedSessionIds', {
    configurable: true,
    get: () => { throw new Error('archive read failed'); },
  });
  runtime.emit(userMessage('s2').event, { id: 's2' });
  await settle();
  assert.deepEqual(runtime.order.map((workspace) => workspace.id), ['w2', 'w1']);
  assert.deepEqual(runtime.warnings, []);
  runtime.dispose();
});

test('malformed sessionController.list results do not crash or write', async () => {
  const malformedResults = [
    null,
    undefined,
    42,
    'text',
    {},
    { items: null },
    { items: 'bad' },
    { items: [null, 7, { sessionId: '', updatedAt: 10 }, { sessionId: 's1', updatedAt: Number.NaN }, { sessionId: 's2', updatedAt: 'not-number' }] },
  ];
  for (const result of malformedResults) {
    const host = createHost({
      workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
    });
    host.ctx.sessionController.list = () => Promise.resolve(result);
    apply(host.ctx);
    await settle();
    assert.deepEqual(host.warnings, [], `malformed list result ${JSON.stringify(result)}`);
    assert.deepEqual(host.calls.insertBefore, [], `malformed list result ${JSON.stringify(result)}`);
    host.dispose();
  }

  const syncThrow = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
    listSyncError: Object.assign(new Error('list exploded'), { name: 'SessionListSyncError' }),
  });
  apply(syncThrow.ctx);
  await settle();
  assert.equal(syncThrow.warnings.length, 1);
  assert.match(syncThrow.warnings[0], /SessionListSyncError.*list exploded/u);
  syncThrow.emit(userMessage('s2').event, { id: 's2' });
  await settle();
  assert.deepEqual(syncThrow.order.map((workspace) => workspace.id), ['w2', 'w1']);
  syncThrow.dispose();
});

test('startup sync failure is reported and does not block message-driven reordering', async () => {
  const host = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
    listError: Object.assign(new Error('session list unavailable'), { name: 'SessionListError' }),
  });
  apply(host.ctx);
  await settle();
  assert.equal(host.warnings.length, 1);
  assert.match(host.warnings[0], /SessionListError.*session list unavailable/u);
  assert.deepEqual(host.calls.insertBefore, []);
  host.emit(userMessage('s2').event, { id: 's2' });
  await settle();
  assert.deepEqual(host.order.map((workspace) => workspace.id), ['w2', 'w1']);
  host.dispose();
});

test('dispose removes the listener and aborts an in-flight startup sync without warnings', async () => {
  const host = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
    hangingList: true,
  });
  apply(host.ctx);
  assert.equal(host.listenerCount(), 1);
  host.dispose();
  await settle();
  assert.equal(host.listenerCount(), 0);
  assert.deepEqual(host.warnings, []);
  assert.deepEqual(host.calls.insertBefore, []);
  host.emit(userMessage('s2').event, { id: 's2' });
  await settle();
  assert.deepEqual(host.calls.insertBefore, []);
  await wait(10);
});

test('without ctx.effect the mount returns a teardown function', async () => {
  const host = createHost({
    workspaces: [{ id: 'w1', sessionIds: ['s1'] }, { id: 'w2', sessionIds: ['s2'] }],
  });
  delete host.ctx.effect;
  const stop = apply(host.ctx);
  assert.equal(typeof stop, 'function');
  await settle();
  stop();
  assert.equal(host.listenerCount(), 0);
  host.emit(userMessage('s2').event, { id: 's2' });
  await settle();
  assert.deepEqual(host.calls.insertBefore, []);
});
