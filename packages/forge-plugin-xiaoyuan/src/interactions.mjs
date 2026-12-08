import { randomUUID } from 'node:crypto';
import { ChannelError } from './errors.mjs';
import { MAX_MESSAGE_BYTES, populated, replyInteraction } from './protocol.mjs';

const APPROVAL = 'approval/request';
const QUESTIONS = 'user-questions/request';
const EMPTY_UPLINK = { async *[Symbol.asyncIterator]() {} };
const APP_LABELS = new Map([
  ['Allow for this task', '本次任务允许'],
  ['Allow for this session', '本会话允许'],
  ['Deny', '拒绝'],
  ['Always allow', '始终允许'],
]);

function projectQuestion(question) {
  if (!populated(question?.id) || !populated(question.question)) return undefined;
  const projected = { id: question.id, question: question.question };
  if (populated(question.detail)) projected.detail = question.detail;
  if (question.options !== undefined) {
    if (!Array.isArray(question.options)) return undefined;
    const labels = question.options.map((option) => option?.label);
    if (!labels.every(populated) || new Set(labels).size !== labels.length) return undefined;
    if (labels.length > 0) projected.options = question.options.map(({ label, description }) => ({
      value: label, label, ...(populated(description) && { description }),
    }));
  }
  if (question.multiSelect === true) projected.multiSelect = true;
  return projected;
}

function projectCard(event, request) {
  if (event === APPROVAL && populated(request?.toolName)) {
    const detail = request.displayReason?.zh ?? request.reason ?? request.displayReason?.en;
    return {
      kind: 'tool_approval',
      questions: [{
        id: 'approval', question: `是否允许工具 ${request.toolName} 执行本次操作？`,
        ...(populated(detail) && { detail }),
        options: [{ value: 'allowed-once', label: '允许一次' }, { value: 'rejected', label: '拒绝' }],
      }],
    };
  }
  if (event !== QUESTIONS || !Array.isArray(request?.questions) || request.questions.length === 0) return undefined;
  const questions = request.questions.map(projectQuestion);
  if (questions.some((question) => question === undefined)
    || new Set(questions.map(({ id }) => id)).size !== questions.length) return undefined;
  const [question] = questions;
  const [native] = request.questions;
  if (questions.length === 1 && native.intent?.kind === 'plan-review') {
    const approve = question.options?.find(({ value }) => value === native.intent.approve);
    if (!approve || approve.value === 'revise' || !populated(question.detail) || question.multiSelect) return undefined;
    question.options = [{ ...approve, label: '同意执行' }, { value: 'revise', label: '要求修改' }];
    return { kind: 'plan_review', questions };
  }
  if (questions.length === 1 && question.id === 'cua-app-access') {
    const options = question.options ?? [];
    if (question.multiSelect || !options.every(({ value }) => APP_LABELS.has(value))
      || !options.some(({ value }) => value === 'Deny')
      || !options.some(({ value }) => value === 'Allow for this task' || value === 'Allow for this session')) return undefined;
    question.options = options.map((option) => ({ ...option, label: APP_LABELS.get(option.value) }));
    return { kind: 'app_approval', questions };
  }
  if (request.questions.some((question) => question.intent !== undefined)) return undefined;
  for (const [index, projected] of questions.entries()) {
    if (request.questions[index].allowCustom !== false) projected.allowCustom = true;
  }
  return { kind: 'question', questions };
}

function nativeAnswer(card, input) {
  const { kind, questions } = card;
  const [question] = questions;
  const freeText = kind === 'question' && questions.length === 1 && question.allowCustom === true;
  const answers = input.answers ?? (freeText && populated(input.text)
    ? [{ id: question.id, selected: [], custom: input.text }]
    : undefined);
  if (answers?.length !== questions.length) throw new ChannelError('INVALID_ANSWER');
  const byId = new Map(questions.map((item) => [item.id, item]));
  for (const answer of answers) {
    const expected = byId.get(answer.id);
    const selected = answer.selected;
    if (!expected || (!expected.multiSelect && selected.length > 1)
      || (answer.custom !== undefined && (!expected.allowCustom || (!expected.multiSelect && selected.length !== 0)))
      || !selected.every((value) => expected.options?.some((option) => option.value === value))
      || (kind !== 'question' && selected.length !== 1)) throw new ChannelError('INVALID_ANSWER');
  }
  if (kind === 'tool_approval') return { kind: 'result', value: answers[0].selected[0] };
  if (kind === 'plan_review' && answers[0].selected[0] === 'revise') {
    return { kind: 'rejected', error: { name: 'UserQuestionError', code: 'ASK_CANCELLED', message: 'the user cancelled plan review' } };
  }
  return { kind: 'result', value: { answers } };
}

export function createTurnInteractions(ctx, { input, now, publish, owns, report }) {
  const lifetime = new AbortController();
  const pending = new Map();
  const frames = [];
  let lastTimestamp = -1;
  let current;
  let sending;
  let worker;
  let client;

  async function drain() {
    try {
      while (frames.length > 0) {
        if (!await publish(frames[0])) return;
        frames.shift();
      }
    } catch (error) {
      // The broker may have received the frame. Retry the same card reference.
      report(error);
    } finally {
      sending = undefined;
    }
  }

  function flush(reconnected = false) {
    if (reconnected && current && !frames.includes(current.open)) frames.push(current.open);
    if (frames.length > 0) sending ??= Promise.resolve().then(drain);
    return sending;
  }

  function showNext() {
    if (current || lifetime.signal.aborted) return;
    for (const card of pending.values()) {
      if (!owns(card.event)) continue;
      const timestamp = Math.max(now(), lastTimestamp + 1);
      lastTimestamp = timestamp;
      card.open = replyInteraction(input, card.data, timestamp);
      current = card;
      frames.push(card.open);
      void flush();
      return;
    }
  }

  function settle(eventId) {
    pending.delete(eventId);
    if (current?.event.eventId !== eventId) return;
    const { interactionId } = current.open.data;
    frames.push(replyInteraction(input, { state: 'closed', interactionId }, current.open.timestamp));
    current = undefined;
    void flush();
    showNext();
  }

  async function sendOutcome(eventId, outcome) {
    const { peer, fetchHandler, clientId } = client;
    const rpcId = randomUUID();
    const endpoint = '$events/result';
    const response = await fetchHandler.fetch(new Request('http://localhost/api/' + endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: lifetime.signal,
      body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args: { clientId, eventId, outcome } } }),
    }), peer);
    const result = response.ok ? await response.json() : undefined;
    if (result?.type !== 'server-response' || result.rpcId !== rpcId || result.result?.ok !== true) {
      throw new ChannelError('INTERACTION_UNAVAILABLE');
    }
  }

  async function consume(gateway, connection) {
    const peer = connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' });
    try {
      const fetchHandler = connection.createSharedFetchHandler('/api');
      const stream = await gateway.wireStream.open('$events', { args: {} }, EMPTY_UPLINK, peer, lifetime.signal);
      for await (const frame of stream) {
        if (lifetime.signal.aborted) break;
        if (!client) {
          if (frame?.type !== 'ready' || !populated(frame.clientId)) throw new ChannelError('INTERACTION_UNAVAILABLE');
          client = { peer, fetchHandler, clientId: frame.clientId };
        } else if (frame.type === 'cancel') {
          settle(frame.eventId);
        } else if (frame.type === 'waterfall') {
          if (pending.has(frame.eventId)) continue;
          const projected = owns(frame) ? projectCard(frame.event, frame.request) : undefined;
          const data = projected && { state: 'open', interactionId: randomUUID(), ...projected };
          if (data && Buffer.byteLength(JSON.stringify(replyInteraction(input, data, now()))) <= MAX_MESSAGE_BYTES) {
            pending.set(frame.eventId, { event: frame, data });
            showNext();
          } else {
            await sendOutcome(frame.eventId, { kind: 'next' });
          }
        }
      }
      if (!lifetime.signal.aborted) throw new ChannelError('INTERACTION_UNAVAILABLE');
    } finally {
      client = undefined;
      pending.clear();
      if (current) settle(current.event.eventId);
      await peer.dispose();
    }
  }

  return {
    listen() {
      if (worker || lifetime.signal.aborted) return;
      const gateway = ctx.get('typertGateway');
      const connection = ctx.connection;
      if (typeof gateway?.wireStream?.open !== 'function' || typeof connection?.createPeer !== 'function'
        || typeof connection.createSharedFetchHandler !== 'function') return;
      worker = consume(gateway, connection).catch((error) => {
        if (!lifetime.signal.aborted) report(error);
      }).finally(() => { worker = undefined; });
    },
    async answer(reply) {
      const card = current;
      if (!client || !card || card.submitting || lifetime.signal.aborted || !owns(card.event)
        || reply.conversationId !== input.conversationId || reply.replyTo.requestId !== input.requestId
        || reply.replyTo.interactionId !== card.data.interactionId) throw new ChannelError('TARGET_NOT_ACTIVE');
      const outcome = nativeAnswer(card.data, reply);
      // An uncertain native result must not be replayed for this wait.
      card.submitting = true;
      await sendOutcome(card.event.eventId, outcome);
      settle(card.event.eventId);
    },
    flush,
    async close() {
      lifetime.abort();
      pending.clear();
      if (current) settle(current.event.eventId);
      await worker;
      await flush();
    },
  };
}
