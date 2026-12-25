import { createHash } from 'node:crypto';
import { ChannelError } from './errors.mjs';
import { mobileReplyText } from './mobile-text.mjs';
import { mobileToolName } from './tool-names.mjs';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
const TOPIC = /^persistent:\/\/[a-z\d_.-]+\/[a-z\d_.-]+\/[a-z\d_.-]+$/iu;
const decoder = new TextDecoder('utf-8', { fatal: true });
const truncated = '（内容过长已截断）';
const HEARTBEAT_TTL_MS = 30000;
export const MAX_CONTENT_BYTES = 65536;
export const MAX_MESSAGE_BYTES = 1048576;
export const isTopic = (value) => typeof value === 'string' && value.length <= 512 && TOPIC.test(value);
export const populated = (value) => typeof value === 'string' && value.trim().length > 0;
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isUuid = (value) => typeof value === 'string' && UUID.test(value);

function replyTarget(value) {
  if (!object(value) || !isUuid(value.requestId) || !isUuid(value.interactionId)) {
    throw new ChannelError('INVALID_MESSAGE');
  }
  return { requestId: value.requestId, interactionId: value.interactionId };
}

function readAnswers(value) {
  if (!Array.isArray(value) || value.length === 0) throw new ChannelError('INVALID_MESSAGE');
  const ids = new Set();
  return value.map((item) => {
    if (!object(item)) throw new ChannelError('INVALID_MESSAGE');
    const { id, selected } = item;
    const custom = item.custom ?? undefined;
    if (!populated(id) || ids.has(id) || !Array.isArray(selected) || !selected.every(populated)
      || new Set(selected).size !== selected.length
      || (custom !== undefined && !populated(custom))) throw new ChannelError('INVALID_MESSAGE');
    ids.add(id);
    return { id, selected, ...(custom !== undefined && { custom }) };
  });
}

export function decodeInput(bytes, binding) {
  let message;
  try {
    if (bytes.byteLength > MAX_MESSAGE_BYTES) throw new ChannelError('INVALID_MESSAGE');
    message = JSON.parse(decoder.decode(bytes));
  } catch (error) {
    // Malformed UTF-8 or JSON is a protocol rejection.
    if (error instanceof SyntaxError || error instanceof TypeError) throw new ChannelError('INVALID_MESSAGE');
    throw error;
  }
  if (!object(message) || message.schemaVersion !== 1 || !populated(message.type)) {
    throw new ChannelError('INVALID_MESSAGE');
  }
  if (message.type !== 'input' && message.type !== 'card_action') throw new ChannelError('UNSUPPORTED_TYPE');
  if (message.userId !== binding.userId || message.botId !== binding.botId) {
    throw new ChannelError('WRONG_BINDING');
  }
  const { type, data, requestId, conversationId, seq, timestamp, botId, userId } = message;
  if (!isUuid(requestId) || !populated(conversationId) || conversationId.length > 512 || !integer(seq)
    || !integer(timestamp) || !object(data)) throw new ChannelError('INVALID_MESSAGE');
  const input = { botId, userId, requestId, conversationId, seq };
  const prefix = [userId, botId, conversationId, seq];
  if (type === 'card_action') {
    const replyTo = replyTarget(data.replyTo);
    const answers = readAnswers(data.answers);
    const fingerprint = createHash('sha256').update(JSON.stringify([...prefix, type, replyTo, answers])).digest('hex');
    return { ...input, replyTo, answers, fingerprint };
  }
  const { content, deadlineAt } = data;
  if (!object(content) || content.type !== 'text' || !populated(content.text)
    || (deadlineAt !== undefined && !integer(deadlineAt))) {
    throw new ChannelError('INVALID_MESSAGE');
  }
  const { text } = content;
  const replyTo = data.replyTo === undefined ? undefined : replyTarget(data.replyTo);
  const fingerprint = createHash('sha256')
    // Ordinary input retains its persisted fingerprint format.
    .update(JSON.stringify(replyTo === undefined ? [...prefix, text] : [...prefix, type, replyTo, text]))
    .digest('hex');
  return { ...input, text, deadlineAt, ...(replyTo && { replyTo }), fingerprint };
}

export function utf8Prefix(text, byteLimit) {
  const bytes = Buffer.from(text);
  let end = Math.min(byteLimit, bytes.length);
  while ((bytes[end] & 0xc0) === 0x80) end -= 1;
  return bytes.toString('utf8', 0, end);
}

function limitText(text) {
  if (Buffer.byteLength(text, 'utf8') <= MAX_CONTENT_BYTES) return text;
  return utf8Prefix(text, MAX_CONTENT_BYTES - Buffer.byteLength(truncated)) + truncated;
}

export const OUTCOME = Object.freeze({
  success: (text) => ({ text }),
  outputTokenLimit: (text) => ({ text, errorCode: 'OUTPUT_TOKEN_LIMIT', error: '已达到模型输出上限，回复未完成。' }),
  newSession: { text: '已开启新会话' },
  unsupportedCommand: { errorCode: 'UNSUPPORTED_COMMAND', error: '暂不支持该命令，请直接描述你想完成的任务。' },
  stopped: { text: '已停止当前任务' },
  noActiveTask: { error: '当前聊天没有可停止的任务' },
  alreadyFinished: { error: '原任务已结束' },
  cancelled: { error: '任务已取消' },
  replaced: { error: '已收到会话切换指令，排队任务已取消' },
  restarted: { error: 'DSH 已重启，任务未执行。请重新交办。' },
  desktopInterrupted: { error: '桌面任务的同步已中断，请在 DSH 查看处理结果。' },
  expired: { error: '任务已超过处理期限' },
  noWorkspace: { error: '所选工作区不可用' },
  failed: { error: 'DSH 未能完成本次任务' },
  empty: { error: '本次任务没有可回传的最终文本' },
  fileResultTooLarge: { error: '文件已生成，但文件列表超过回包大小限制。' },
  fileUnconfirmed: { error: '文件交付未确认，可在工作区查看成品。' },
});

function reply(input, type, data, timestamp) {
  const { botId, userId, requestId, seq } = input;
  return { schemaVersion: 1, type, botId, userId, requestId, seq, timestamp, data };
}

export function heartbeat({ botId, userId }, ready, workspaceName, timestamp) {
  const data = { ready, expiresAt: timestamp + HEARTBEAT_TTL_MS };
  if (populated(workspaceName)) data.workspaceName = workspaceName;
  return { schemaVersion: 1, type: 'heartbeat', botId, userId, timestamp, data };
}

export function replyDelta(input, seqInReply, text, timestamp) {
  return reply(input, 'delta', { seqInReply, text }, timestamp);
}

export function desktopInput(input, timestamp) {
  const data = { content: { type: 'text', text: input.text } };
  return { ...reply(input, 'input', data, timestamp), conversationId: input.conversationId };
}

export function replyReasoning(input, active, seqInReasoning, timestamp) {
  return reply(input, active ? 'reasoning_start' : 'reasoning_end', { seqInReasoning }, timestamp);
}

export function replyToolCall(input, type, { toolName, seqInToolCall }, timestamp) {
  return reply(input, type, { toolName: mobileToolName(toolName), seqInToolCall }, timestamp);
}

export function replyInteraction(input, data, timestamp) {
  return reply(input, 'interaction', data, timestamp);
}

export function finalResult(input, outcome, timestamp) {
  const success = outcome.error === undefined;
  const data = { status: success ? 'SUCCESS' : 'FAILED' };
  if (success || populated(outcome.text)) data.content = { type: 'text', text: limitText(mobileReplyText(outcome.text)) };
  if (!success) {
    data.error = { message: outcome.error };
    if (outcome.errorCode) data.error.code = outcome.errorCode;
  }
  if (success && outcome.files?.length) data.files = outcome.files;
  const message = reply(input, 'result', data, timestamp);
  if (data.files && Buffer.byteLength(JSON.stringify(message)) > MAX_MESSAGE_BYTES) {
    message.data = { status: 'FAILED', error: { message: OUTCOME.fileResultTooLarge.error } };
  }
  return message;
}
