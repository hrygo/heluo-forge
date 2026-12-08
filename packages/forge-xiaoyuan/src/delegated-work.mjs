// DSH delivers a child's settlement to a running parent before emitting subagent/end.
// At the stop boundary, new next-step input makes DSH continue the same turn.
export function followDelegatedWork(ctx, root, turn, dispatching, signal, report) {
  const runs = new Map();
  const issued = new Set();
  const waiting = new Map();
  let cancelled = false;
  let closed = false;

  function hasWork(parentId) {
    for (const { parentSessionId, local, id } of runs.values()) {
      if (parentSessionId !== parentId) continue;
      const child = local && ctx.get('agents')?.get(id);
      // A cancelled local agent can stay resident with parked input until explicitly resumed.
      if (child?.status === 'idle' && child.inbox.hasPending) continue;
      return true;
    }
    return false;
  }

  function wakeIfFinished(parentId) {
    if (waiting.has(parentId) && !hasWork(parentId)) waiting.get(parentId)();
  }

  function interrupt(id) {
    try { ctx.get('subagents').interrupt(id, { kind: 'ancestor', agent: root }); }
    catch (error) { report(error); }
  }

  function childMessage(message, children) {
    const source = message.source;
    return (source?.kind === 'subagent-settled' || source?.kind === 'agent-message')
      && children.has(source.senderSessionId);
  }

  const listeners = [
    ctx.on('subagent/start', (run) => {
      if (run.parentSessionId === root.id ? closed || !dispatching() : !runs.has(run.parentSessionId)) return;
      runs.set(run.id, run);
      issued.add(run.id);
      if (cancelled) interrupt(run.id);
    }),
    ctx.on('subagent/end', ({ id, runId, parentSessionId }) => {
      if (runs.get(id)?.runId !== runId) return;
      runs.delete(id);
      wakeIfFinished(parentSessionId);
      if (closed && runs.size === 0) dispose();
    }),
    ctx.on('agent/status', ({ agent, status }) => {
      const run = runs.get(agent.id);
      if (run && status === 'idle') wakeIfFinished(run.parentSessionId);
    }),
    ctx.on('agent/disposed', ({ agent }) => {
      if (agent === root) dispose();
    }),
    ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (cancelled && (agent === root || runs.has(agent.id)) && childMessage(message, runs)) {
        agent.inbox.remove(message.id);
      } else if (waiting.has(agent.id) && agent.inbox.nextStep.length > 0) waiting.get(agent.id)();
    }),
    ctx.on('agent/turn-stopping', async ({ agent, turn: at, signal: nativeSignal }) => {
      if (closed || cancelled || nativeSignal.aborted || signal.aborted) return;
      if (agent === root ? at !== turn : !runs.has(agent.id)) return;
      if (!hasWork(agent.id) || agent.inbox.nextStep.length > 0) return;
      const { promise, resolve } = Promise.withResolvers();
      waiting.set(agent.id, resolve);
      nativeSignal.addEventListener('abort', resolve, { once: true });
      try { await promise; } finally {
        nativeSignal.removeEventListener('abort', resolve);
        waiting.delete(agent.id);
      }
    }),
  ];

  function dispose() {
    for (const wake of waiting.values()) wake();
    for (const detach of listeners.splice(0)) detach();
    signal.removeEventListener('abort', dispose);
  }
  signal.addEventListener('abort', dispose, { once: true });
  return {
    cancel() {
      if (cancelled) return;
      cancelled = true;
      for (const wake of waiting.values()) wake();
      if (issued.size > 0) {
        for (const message of [...root.inbox.nextStep, ...root.inbox.nextTurn]) {
          if (childMessage(message, issued)) root.inbox.remove(message.id);
        }
      }
      for (const id of runs.keys()) interrupt(id);
    },
    close() {
      closed = true;
      // Cancelled children can notify an already idle parent. Drop only their own
      // pending notices until DSH ends each recorded run, or the channel closes.
      if (!cancelled || runs.size === 0) dispose();
    },
  };
}
