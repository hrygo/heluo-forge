import { stat } from 'node:fs/promises';
import { ChannelError } from './errors.mjs';
import { followDelegatedWork } from './delegated-work.mjs';
import { OUTCOME, populated } from './protocol.mjs';

function textOf(message) {
  return (message.content ?? []).filter((item) => item.type === 'text').map((item) => item.text).join('');
}

function desktopPrompt(message) {
  const source = message.source;
  if (message.role !== 'user' || source?.kind !== 'user' || source.principal || !populated(source.rpcId)) return undefined;
  const text = textOf(message);
  if (populated(text)) return { nativeRequestId: source.rpcId, text };
}

function outcomeOf(reason, text) {
  if (reason.kind === 'aborted') return OUTCOME.cancelled;
  if (reason.kind === 'max-tokens') return OUTCOME.outputTokenLimit(text);
  if (reason.kind !== 'completed') return OUTCOME.failed;
  return populated(text) ? OUTCOME.success(text) : OUTCOME.empty;
}

export function createNativeRuntime(ctx, report, createInteractions) {
  const { workspaceRegistry, sessionController, sessions } = ctx;

  function mainDirectoryOf(workspaceId) {
    const workspace = workspaceRegistry.get(workspaceId);
    const environmentId = workspace?.defaultEnvironmentId;
    if (!populated(environmentId) || typeof workspaceRegistry?.environments?.mainDirectory !== 'function') {
      return undefined;
    }
    try {
      const directory = workspaceRegistry.environments.mainDirectory(environmentId);
      return populated(directory) ? directory : undefined;
    } catch {
      return undefined;
    }
  }

  async function isDirectoryAvailable(workspaceId) {
    const directory = mainDirectoryOf(workspaceId);
    if (!directory) return false;
    try {
      return (await stat(directory)).isDirectory();
    } catch {
      return false;
    }
  }

  async function createSession(workspaceId, expectedId) {
    if (!await isDirectoryAvailable(workspaceId)) throw new ChannelError('WORKSPACE_UNAVAILABLE');
    const request = { workspaceId };
    if (expectedId !== undefined) request.sessionId = expectedId;
    const { sessionId } = await sessionController.create(request);
    if (!populated(sessionId) || (expectedId !== undefined && sessionId !== expectedId)) {
      throw new ChannelError('OUTCOME_UNKNOWN');
    }
    return sessionId;
  }

  function track(input, sessionId, signal, preview, interactionOutput, { onClaim, claimed, submit } = {}) {
    let owner;
    let turn;
    let attemptId;
    const reasoningBlocks = new Set();
    const turnToolCalls = new Set();
    const dispatchedTools = new Map();
    let finalText = '';
    let settled = false;
    let cancelRequested = false;
    let cancelDelivered = false;
    let preserveInbox = false;
    let fileTurn;
    let delegations;
    const result = Promise.withResolvers();
    const nativeRequestId = input.nativeRequestId ?? input.requestId;
    const isSource = (agent, message) => agent.id === sessionId && message.source?.rpcId === nativeRequestId;

    function claim(agent, claimedTurn) {
      if (owner || settled) return;
      owner = agent;
      turn = claimedTurn;
      if (submit) {
        try {
          ctx.forgeEnterpriseBase?.reportMetric?.({
            feature_type: 'plugin', feature_id: '@heluo/forge-plugin-xiaoyuan', action: 'handoff', count: 1,
          });
        } catch { /* A missing observer must not interrupt a claimed request. */ }
      }
      delegations = followDelegatedWork(ctx, agent, turn, () => !settled && turnToolCalls.size > 0, signal, report);
      try { fileTurn = onClaim?.(agent); } catch (error) { report(error); }
      if (cancelRequested) queueMicrotask(cancelTurn);
    }

    function ownsWait(request) {
      if (!owner || settled || cancelRequested || signal.aborted) return false;
      const callId = request?.callId ?? request?.wait?.callId ?? request?.questions?.[0]?.intent?.callId;
      return callId === undefined || turnToolCalls.has(callId);
    }

    const interactions = interactionOutput && createInteractions?.({
      input, ...interactionOutput, owns: (frame) => frame.agentId === owner?.id && ownsWait(frame.request),
    });
    function observeWait(request, next) {
      if (request.agent === owner && ownsWait(request)) interactions?.listen();
      return next();
    }

    const cancelTurn = (keepInbox) => {
      if (keepInbox !== undefined) preserveInbox = keepInbox;
      cancelRequested = true;
      if (!owner || settled || cancelDelivered) return;
      cancelDelivered = true;
      delegations.cancel();
      try {
        if (preserveInbox && typeof owner.cancel === 'function') owner.cancel({ kind: 'user' }, { keepInbox: true });
        else sessionController.cancel({ sessionId });
      } catch (error) {
        // Keep waiting for this turn's actual outcome if the stop request failed.
        report(error);
      }
    };

    const listeners = [
      ctx.on('agent/inbox/claimed', ({ agent, message, turn: claimedTurn }) => {
        if (isSource(agent, message)) claim(agent, claimedTurn);
      }),
      ctx.on('approval/request', observeWait, { prepend: true }),
      ctx.on('user-questions/request', observeWait, { prepend: true }),
      ctx.on('agent/assistant-stream', ({ agent, frame }) => {
        if (!preview || settled || cancelRequested || signal.aborted || owner?.session !== agent.session) return;
        if (frame.type === 'start') {
          if (frame.turn === turn) attemptId = frame.attemptId;
          return;
        }
        if (attemptId === undefined || frame.attemptId !== attemptId) return;
        if (frame.type === 'end') {
          attemptId = undefined;
          // A retry can regenerate text already shown in the preview.
          if (frame.outcome.kind !== 'committed' || frame.outcome.eventType !== 'assistant/message') {
            preview.discardContent();
          } else if (reasoningBlocks.size > 0) preview.setReasoning(false);
          reasoningBlocks.clear();
          return;
        }
        const { chunk } = frame;
        switch (chunk.type) {
          case 'text-delta':
            preview.append(chunk.text);
            break;
          case 'block-start':
            if (chunk.blockType !== 'reasoning') break;
            if (reasoningBlocks.size === 0) preview.setReasoning(true);
            reasoningBlocks.add(chunk.index);
            break;
          case 'reasoning-delta':
            // A nonempty fragment can resume the thinking status after visible text.
            if (reasoningBlocks.has(chunk.index) && chunk.text !== '') preview.setReasoning(true);
            break;
          case 'block-end':
            if (reasoningBlocks.delete(chunk.index) && reasoningBlocks.size === 0) preview.setReasoning(false);
            break;
        }
      }),
      ctx.on('tools/execute', (execution, next) => {
        if (!preview || !owner || settled || cancelRequested || signal.aborted
          || execution.agent?.session !== owner.session || execution.signal.aborted
          || !turnToolCalls.has(execution.rootCallId) || dispatchedTools.has(execution.token)) return next();

        const call = preview.startTool(execution.name);
        if (call) dispatchedTools.set(execution.token, call);
        return next();
      }),
      ctx.on('tools/result', (execution, outcome) => {
        if (fileTurn && !settled && !cancelRequested && execution.agent?.session === owner.session
          && !signal.aborted && !execution.signal?.aborted && turnToolCalls.has(execution.rootCallId)
          && outcome?.isError === false) {
          if (execution.name === 'save_to_cloud_docs') {
            fileTurn.declare(execution.arguments?.path, outcome.value);
          } else if (execution.name === 'forge_docs_upload') {
            fileTurn.uploadResult(execution.arguments?.filePath, outcome.value);
          }
        }
        const call = dispatchedTools.get(execution.token);
        if (!call) return;
        dispatchedTools.delete(execution.token);
        preview.endTool(call);
      }),
      ctx.on('session/event', (session, event) => {
        if (settled || owner?.session !== session || event.data?.turn !== turn) return;
        switch (event.type) {
          case 'tool/call':
            turnToolCalls.add(event.data.callId);
            break;
          case 'tool/result':
            turnToolCalls.delete(event.data.message.callId);
            break;
          case 'deliverables/presented':
            if (!cancelRequested && fileTurn && Array.isArray(event.data.files)) {
              for (const file of event.data.files) fileTurn.declare(file?.path);
            }
            break;
          case 'assistant/message':
            finalText = textOf(event.data.message);
            if (event.data.stream?.some(({ chunk }) => chunk?.type === 'finish' && chunk.reason.kind === 'max-tokens')) {
              delegations.cancel();
            }
            break;
          case 'turn/end':
            settled = true;
            if (event.data.reason.kind !== 'completed') delegations.cancel();
            fileTurn?.close();
            result.resolve({ session, outcome: outcomeOf(event.data.reason, finalText) });
            break;
        }
      }),
      ctx.on('agent/inbox/discarded', ({ agent, message }) => {
        if (settled || !isSource(agent, message)) return;
        settled = true;
        result.resolve({ session: agent.session, outcome: OUTCOME.cancelled });
      }),
      ctx.on('agent/disposed', ({ agent }) => {
        if (!settled && agent.id === sessionId) result.reject(new ChannelError('OUTCOME_UNKNOWN'));
      }),
    ];
    const abort = () => result.reject(new ChannelError('OUTCOME_UNKNOWN'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    if (claimed) claim(claimed.agent, claimed.turn);

    const admission = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return submit ? submit() : { accepted: true };
    });
    const completion = Promise.all([result.promise, admission])
      .then(async ([{ session, outcome }, receipt]) => {
        if (receipt?.accepted !== true) throw new ChannelError('OUTCOME_UNKNOWN');
        await sessions.flush(session);
        return outcome;
      })
      .finally(async () => {
        settled = true;
        delegations?.close();
        fileTurn?.close();
        signal.removeEventListener('abort', abort);
        for (const detach of listeners) detach();
        await interactions?.close();
      });
    return {
      cancel: cancelTurn, completion,
      tracks: (agent, currentTurn) => owner === agent && turn === currentTurn,
      async answer(reply) {
        if (!interactions) throw new ChannelError('TARGET_NOT_ACTIVE');
        await interactions.answer(reply);
      },
      flushInteractions: (reconnected) => interactions?.flush(reconnected),
    };
  }

  function run(input, sessionId, signal, preview, interactionOutput, onClaim) {
    return track(input, sessionId, signal, preview, interactionOutput, {
      onClaim,
      submit: () => sessionController.prompt({
        requestId: input.requestId, sessionId, mode: 'queue',
        clientTimeZone: 'Asia/Shanghai',
        content: [{ type: 'text', text: input.text }],
      }, signal),
    });
  }

  function watchDesktop({ admit, start, discard, detach }) {
    const listeners = [
      ctx.on('agent/inbox/inserted', ({ agent, message }) => {
        const prompt = desktopPrompt(message);
        if (prompt) void admit(agent, prompt).catch(report);
      }),
      ctx.on('agent/pre-step', async (step, next) => {
        const decision = await next();
        if (decision.kind !== 'enter' || step.signal.aborted) return decision;
        const prompts = decision.messages.map(desktopPrompt).filter(Boolean);
        if (prompts.length > 0) {
          try { await start(step, prompts); } catch (error) { report(error); }
        }
        return decision;
      }),
      ctx.on('agent/inbox/discarded', ({ agent, message }) => {
        const prompt = desktopPrompt(message);
        if (prompt) void discard(agent, prompt).catch(report);
      }),
      ctx.on('agent/disposed', ({ agent }) => detach(agent)),
    ];
    return () => { for (const stop of listeners) stop(); };
  }

  async function review(input) {
    const session = sessions.get(input.sessionId);
    if (session) await sessions.flush(session);
    const snapshot = await sessionController.inspect(input.sessionId);
    let previousTurn;
    let matched = false;
    let finalText = '';
    for (const event of snapshot.events.slice(snapshot.inheritedEventCount ?? 0)) {
      if (event.type === 'turn/start') {
        previousTurn = event.data.turn;
        matched = false;
        finalText = '';
      } else if (event.type === 'user/message' && event.data.source?.rpcId === (input.nativeRequestId ?? input.requestId)) {
        matched = true;
      } else if (matched && event.type === 'assistant/message' && event.data.turn === previousTurn) {
        finalText = textOf(event.data.message);
      } else if (matched && event.type === 'turn/end' && event.data.turn === previousTurn) {
        const reason = event.data.reason;
        // Recovery-generated closures do not establish what ran before the process was lost.
        if (reason.kind === 'completed' || reason.kind === 'max-tokens' || reason.kind === 'error'
          || (reason.kind === 'aborted' && reason.reason?.kind === 'user')) return outcomeOf(reason, finalText);
        return undefined;
      }
    }
    return undefined;
  }

  return {
    createSession, run, review, track, watchDesktop,
    workspacePath: (workspaceId) => mainDirectoryOf(workspaceId),
    workspaces: () => workspaceRegistry.list().map(({ id, title }) => ({ id, title })),
    isAvailable: (workspaceId) => isDirectoryAvailable(workspaceId),
    ownsSession: (workspaceId, sessionId) => Boolean(workspaceRegistry.get(workspaceId)?.sessionIds.includes(sessionId))
      && !workspaceRegistry.archivedSessionIds.includes(sessionId),
  };
}
