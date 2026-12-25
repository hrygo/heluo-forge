import { randomUUID } from 'node:crypto';
import { ChannelError } from './errors.mjs';
import { createMobileTextFilter } from './mobile-text.mjs';
import {
  decodeInput, desktopInput, finalResult, MAX_CONTENT_BYTES, OUTCOME, replyDelta, replyReasoning, replyToolCall, utf8Prefix,
} from './protocol.mjs';

const sameConversation = (a, b) => a.conversationId === b.conversationId && a.workspace === b.workspace;
const commandPrefix = /^\/[a-z][a-z-]*(?:\s|$)/iu;
const sessionCommands = new Map([['/new', 'new'], ['/stop', 'stop']]);

function createReplyPreview(input, publish, now, report) {
  const frames = [];
  const filterText = createMobileTextFilter();
  let open = true;
  let contentOpen = true;
  let reasoningOpen = false;
  let replyBytes = 0;
  let seqInReply = 0;
  let seqInReasoning = 0;
  let seqInToolCall = 0;
  let sending;

  function stop() {
    open = false;
    frames.length = 0;
  }

  function discardContent() {
    contentOpen = false;
  }

  async function drain() {
    try {
      // Native events can append frames while the broker acknowledges the current send.
      for (const frame of frames) {
        if (!contentOpen && frame.type !== 'tool_call_start' && frame.type !== 'tool_call_end') continue;
        if (!await publish(frame)) {
          stop();
          return;
        }
      }
    } catch (cause) {
      // An uncertain publish may already have reached Pulsar. End the preview at this frame.
      stop();
      report(cause);
    } finally {
      frames.length = 0;
      sending = undefined;
    }
  }

  function enqueue(frame) {
    frames.push(frame);
    sending ??= Promise.resolve().then(drain);
  }

  function setReasoning(active) {
    if (!open || !contentOpen || reasoningOpen === active) return;
    reasoningOpen = active;
    enqueue(replyReasoning(input, active, seqInReasoning++, now()));
  }

  function appendVisible(text) {
    if (text !== '') enqueue(replyDelta(input, seqInReply++, text, now()));
  }

  return {
    append(text) {
      if (!open || !contentOpen || text === '' || replyBytes >= MAX_CONTENT_BYTES) return;
      const remaining = MAX_CONTENT_BYTES - replyBytes;
      replyBytes += Buffer.byteLength(text);
      setReasoning(false);
      appendVisible(filterText(replyBytes > MAX_CONTENT_BYTES ? utf8Prefix(text, remaining) : text));
    },
    setReasoning,
    startTool(toolName) {
      if (!open) return undefined;
      const call = { toolName, seqInToolCall: seqInToolCall++ };
      enqueue(replyToolCall(input, 'tool_call_start', call, now()));
      return call;
    },
    endTool(call) {
      if (open) enqueue(replyToolCall(input, 'tool_call_end', call, now()));
    },
    discardContent,
    async finish(outcome) {
      if (outcome === undefined) stop();
      else if (outcome.text === undefined) discardContent();
      else if (open && contentOpen) appendVisible(filterText('', true));
      open = false;
      await sending;
    },
  };
}

export function createTasks({
  store, runtime, owner, now = Date.now, canStart, canObserve, publishPreview, notifyOutbound, report, fileDelivery,
}) {
  const conversations = new Map();
  const desktopTurns = new Map();
  const controller = new AbortController();
  let desktopAdmissions = Promise.resolve();
  let stalled = false;

  function blocked() {
    return stalled || store.unresolved() !== undefined;
  }

  function finish(input, outcome) {
    store.finish(input.requestId, finalResult(input, outcome, now()));
    const stopOutcome = outcome === OUTCOME.cancelled ? OUTCOME.stopped : OUTCOME.alreadyFinished;
    for (const stop of store.pendingStops(input.requestId)) {
      store.finish(stop.requestId, finalResult(stop, stopOutcome, now()));
    }
    notifyOutbound();
  }

  function commitNewSession(input, sessionId) {
    store.atomic(() => {
      store.setSession(input.workspace, input.conversationId, sessionId);
      finish(input, OUTCOME.newSession);
    });
  }

  function restore() {
    store.atomic(() => {
      store.discardInterruptedTasks();
      store.markInterrupted();
      for (const input of store.queued()) {
        if (input.kind === 'stop') finish(input, OUTCOME.alreadyFinished);
        else if (input.kind === 'task' || input.kind === 'new') finish(input, OUTCOME.restarted);
        else if (input.kind === 'desktop') finish(input, OUTCOME.desktopInterrupted);
        else store.finish(input.requestId);
      }
    });
  }

  function prepareFiles(task, agent) {
    task.files = fileDelivery?.begin(agent, {
      root: runtime.workspacePath(task.input.workspace), signal: controller.signal,
      // Manual pairing is not an employee session. canObserve revalidates the
      // original enterprise binding before each upload and before delivery.
      authorize: () => owner.userIdSource !== undefined && canObserve(),
      mark: () => store.markDelivery(task.input.requestId),
    });
    return task.files;
  }

  async function completeTurn(task, native, preview) {
    task.native = native;
    task.cancel = (keepInbox) => {
      preview?.discardContent();
      task.files?.cancel();
      native.cancel(keepInbox);
    };
    let outcome;
    try {
      outcome = await native.completion;
    } finally {
      await preview?.finish(controller.signal.aborted ? undefined : outcome);
    }
    outcome = await task.files?.finish(outcome) ?? outcome;
    store.atomic(() => finish(task.input, outcome));
  }

  function desktopFor(conversationId, workspace) {
    return [...desktopTurns.values()].find(({ input }) => input.conversationId === conversationId
      && (workspace === undefined || input.workspace === workspace));
  }

  function admitDesktop(agent, prompt) {
    const admitted = desktopAdmissions.then(async () => {
      if (controller.signal.aborted || store.lookup(prompt.nativeRequestId)) return undefined;
      const linked = store.findConversation(agent.id);
      if (!linked || !runtime.ownsSession(linked.workspace, agent.id)) return undefined;
      const prior = store.findDesktop(agent.id, prompt.nativeRequestId);
      if (prior) return prior;
      if (!await canObserve() || controller.signal.aborted) return undefined;
      if (store.findSession(linked.workspace, linked.conversationId) !== agent.id
        || !runtime.ownsSession(linked.workspace, agent.id)) return undefined;
      const input = store.atomic(() => {
        const frame = desktopInput({
          ...linked, ...prompt, userId: owner.userId, botId: owner.botId, requestId: randomUUID(),
          seq: store.lastSequence(linked.conversationId) + 1,
        }, now());
        const input = {
          ...decodeInput(Buffer.from(JSON.stringify(frame)), owner),
          workspace: linked.workspace, nativeRequestId: prompt.nativeRequestId,
        };
        store.addDesktop(input, agent.id, frame);
        return { ...input, phase: 'queued' };
      });
      notifyOutbound();
      return input;
    });
    desktopAdmissions = admitted.catch(() => {});
    return admitted;
  }

  async function discardDesktop(agent, prompt) {
    await desktopAdmissions;
    if (controller.signal.aborted) return;
    const input = store.findDesktop(agent.id, prompt.nativeRequestId);
    if (input?.phase === 'queued') store.atomic(() => finish(input, OUTCOME.cancelled));
  }

  async function startDesktop(step, prompts) {
    const { agent, turn, signal } = step;
    const inputs = await Promise.all(prompts.map((prompt) => admitDesktop(agent, prompt)));
    if (controller.signal.aborted) return;
    const first = inputs[0];
    const remote = first && conversations.get(first.conversationId)?.active;
    const tracked = remote?.native?.tracks(agent, turn)
      || [...desktopTurns.values()].some(({ native }) => native.tracks(agent, turn));
    const primary = !tracked && first?.phase === 'queued' ? first : undefined;
    const additional = new Set(inputs.filter((input) => input?.phase === 'queued' && input.requestId !== primary?.requestId)
      .map(({ requestId }) => requestId));
    // Steering can add user messages to an existing native turn. Its final reply belongs to the first input.
    if (additional.size > 0) store.atomic(() => {
      for (const requestId of additional) store.finish(requestId);
    });
    if (!primary || !await canObserve() || controller.signal.aborted) return;
    if (signal.aborted || store.findSession(primary.workspace, primary.conversationId) !== agent.id) {
      store.atomic(() => finish(primary, OUTCOME.cancelled));
      return;
    }
    store.running(primary.requestId, agent.id);
    const task = { input: primary, kind: 'desktop' };
    const native = runtime.track(primary, agent.id, controller.signal, undefined, { publish: publishPreview, now }, {
      claimed: { agent, turn }, onClaim: (claimed) => prepareFiles(task, claimed),
    });
    desktopTurns.set(primary.requestId, task);
    task.pending = completeTurn(task, native).catch((error) => {
      store.unknown(primary.requestId);
      report(error);
    }).finally(() => {
      desktopTurns.delete(primary.requestId);
      wake();
    });
  }

  const unsubscribeDesktop = runtime.watchDesktop({
    admit: admitDesktop, start: startDesktop, discard: discardDesktop, detach: (agent) => fileDelivery?.detach(agent),
  });

  async function execute(task) {
    const { input } = task;
    if (input.deadlineAt !== undefined && now() >= input.deadlineAt) {
      store.atomic(() => finish(input, OUTCOME.expired));
      return;
    }
    if (!await runtime.isAvailable(input.workspace)) {
      store.atomic(() => finish(input, OUTCOME.noWorkspace));
      return;
    }
    if (task.kind === 'new') {
      if (!await canStart() || controller.signal.aborted || blocked()) return false;
      const candidate = 'session-xiaoyuan-' + input.requestId;
      store.running(input.requestId, candidate);
      const sessionId = await runtime.createSession(input.workspace, candidate);
      commitNewSession(input, sessionId);
      return;
    }
    const known = store.findSession(input.workspace, input.conversationId);
    const sessionId = known ?? await runtime.createSession(input.workspace);
    if (!runtime.ownsSession(input.workspace, sessionId)) {
      store.atomic(() => finish(input, OUTCOME.noWorkspace));
      return;
    }
    if (known === undefined) store.setSession(input.workspace, input.conversationId, sessionId);
    const ready = await canStart();
    if (task.cancelled) {
      store.atomic(() => finish(input, OUTCOME.cancelled));
      return;
    }
    if (!ready || controller.signal.aborted || blocked()) return false;
    store.running(input.requestId, sessionId);
    const preview = createReplyPreview(input, publishPreview, now, report);
    const native = runtime.run(input, sessionId, controller.signal, preview, { publish: publishPreview, now },
      (agent) => prepareFiles(task, agent));
    await completeTurn(task, native, preview);
  }

  async function drain(conversationId, conversation) {
    const { queue } = conversation;
    try {
      while (queue.length > 0 && !controller.signal.aborted && !blocked() && await canStart()) {
        if (controller.signal.aborted || blocked() || desktopFor(conversationId)) return;
        const task = queue.shift();
        conversation.active = task;
        try {
          if (await execute(task) === false) {
            queue.unshift(task);
            return;
          }
        } catch (error) {
          // Once marked running, even a lost acknowledgement can mean the native call happened.
          const { input } = task;
          store.atomic(() => {
            if (store.lookup(input.requestId).phase === 'running') store.unknown(input.requestId);
            else finish(input, error?.code === 'WORKSPACE_UNAVAILABLE' ? OUTCOME.noWorkspace : OUTCOME.failed);
          });
          report(error);
        } finally {
          conversation.active = undefined;
        }
      }
    } catch (error) {
      // A failed durable transition stops native execution even when the database cannot be read again.
      stalled = true;
      report(error);
    } finally {
      conversation.pending = undefined;
      if (queue.length === 0) conversations.delete(conversationId);
    }
  }

  function wake() {
    if (controller.signal.aborted) return;
    for (const [conversationId, conversation] of conversations) {
      conversation.pending ??= Promise.resolve().then(() => drain(conversationId, conversation));
    }
  }

  function cancel(task, keepInbox = false) {
    task.cancelled = true;
    task.cancel?.(keepInbox);
  }

  async function accept(input, workspace) {
    const prior = store.lookup(input.requestId);
    if (prior) {
      if (prior.fingerprint !== input.fingerprint) throw new ChannelError('REQUEST_ID_CONFLICT');
      if (prior.reply !== null) {
        store.retry(input.requestId);
        notifyOutbound();
      }
      return;
    }
    let conversation = conversations.get(input.conversationId);
    const active = conversation?.active;
    if (input.replyTo) {
      const target = desktopTurns.get(input.replyTo.requestId) ?? active;
      const native = target?.native;
      store.atomic(() => {
        store.add(input, target?.input.workspace, 'interaction');
        store.finish(input.requestId);
      });
      if (!native || (input.deadlineAt !== undefined && now() >= input.deadlineAt)) {
        throw new ChannelError('TARGET_NOT_ACTIVE');
      }
      await native.answer(input);
      return;
    }
    const admitted = { ...input, workspace };
    const text = input.text.trim();
    const kind = sessionCommands.get(text) ?? (commandPrefix.test(text) ? 'control' : 'task');
    const expired = input.deadlineAt !== undefined && now() >= input.deadlineAt;
    if (expired || kind === 'control') {
      store.atomic(() => {
        store.add(input, workspace, kind);
        finish(input, expired ? OUTCOME.expired : OUTCOME.unsupportedCommand);
      });
      return;
    }
    if (kind === 'stop') {
      const running = desktopFor(input.conversationId) ?? active;
      const phase = running && running.kind !== 'new' ? store.lookup(running.input.requestId)?.phase : undefined;
      const target = phase === 'queued' || phase === 'running' ? running : undefined;
      store.atomic(() => {
        store.add({ ...input, targetRequestId: target?.input.requestId }, target?.input.workspace ?? workspace, kind);
        if (!target) finish(input, OUTCOME.noActiveTask);
      });
      if (target) cancel(target, true);
      return;
    }
    if (text === '允许本次' || text === '拒绝') {
      store.atomic(() => {
        store.add(input, workspace, 'control');
        store.finish(input.requestId);
      });
      return;
    }
    if (kind === 'new') {
      if (!workspace) {
        store.atomic(() => {
          store.add(input, workspace, kind);
          finish(input, OUTCOME.noWorkspace);
        });
        return;
      }
      const queue = conversation?.queue ?? [];
      const replaced = queue.filter((job) => job.kind === 'task' && sameConversation(job.input, admitted));
      store.atomic(() => {
        store.add(input, workspace, kind);
        for (const job of replaced) finish(job.input, OUTCOME.replaced);
      });
      for (const job of replaced) queue.splice(queue.indexOf(job), 1);
      if (active?.kind === 'task' && sameConversation(active.input, admitted)) cancel(active);
      const desktop = desktopFor(input.conversationId, workspace);
      if (desktop) cancel(desktop);
    } else {
      store.add(input, workspace, 'task');
    }
    if (!conversation) {
      conversation = { queue: [], active: undefined, pending: undefined };
      conversations.set(input.conversationId, conversation);
    }
    conversation.queue.push({ input: admitted, kind });
    wake();
  }

  return {
    accept, restore, wake, blocked,
    flushInteractions(reconnected) {
      const active = [...conversations.values()].map(({ active }) => active);
      return Promise.all([...active, ...desktopTurns.values()].map((task) => task?.native?.flushInteractions(reconnected)));
    },
    async review() {
      const input = store.unresolved();
      if (!input) return !stalled;
      if (input.kind === 'new' && runtime.ownsSession(input.workspace, input.sessionId)) {
        commitNewSession(input, input.sessionId);
      } else if (input.kind === 'task' || input.kind === 'desktop') {
        const outcome = await runtime.review(input);
        if (!outcome) return false;
        const needsFileReview = input.deliveryRequested && (outcome.error === undefined || outcome === OUTCOME.empty);
        store.atomic(() => finish(input, needsFileReview ? OUTCOME.fileUnconfirmed : outcome));
      } else return false;
      wake();
      return true;
    },
    async close() {
      controller.abort();
      unsubscribeDesktop();
      await desktopAdmissions;
      await Promise.all([...conversations.values(), ...desktopTurns.values()].map(({ pending }) => pending));
      conversations.clear();
      fileDelivery?.close();
    },
  };
}
