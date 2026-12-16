import { randomUUID } from 'node:crypto';
import { ExpertsError } from './errors.mjs';

const TARGETS = Object.freeze({ 'expert.dispatch': 'expert', 'expert.followup': 'expert-task' });

function denied(code) {
  const messages = new Map([
    ['POLICY_CONFIRM_TIMEOUT', '本次专家委派等待确认超时，任务未发送。请取回草稿，重新选择专家，在确认框选择允许本次写入并提交。'],
    ['POLICY_CONFIRM_CANCELLED', '本次专家委派确认已取消，任务未发送。'],
    ['POLICY_CONFIRM_DENIED', '本次专家委派未获授权，任务未发送。'],
    ['POLICY_CONFIRM_UNAVAILABLE', '当前会话无法显示委派确认，请回到原会话后重试。'],
    ['POLICY_CONFIRM_INVALID_ANSWER', '无法识别委派确认结果，任务未发送。请重新选择专家并确认。'],
  ]);
  if (messages.has(code)) return new ExpertsError('EXPERT_POLICY_DENIED', messages.get(code));
  return new ExpertsError('EXPERT_POLICY_DENIED', 'Expert egress was refused by Forge Policy');
}

function requiredString(value) {
  if (typeof value !== 'string' || value.trim() === '') throw denied();
  return value;
}

export function createExpertPolicyAdapter({ getPolicy, resolveAgent }) {
  if (typeof getPolicy !== 'function' || typeof resolveAgent !== 'function') {
    throw new TypeError('getPolicy and resolveAgent are required');
  }

  async function executeEgress(input, operation) {
    if (!input || !Object.hasOwn(TARGETS, input.action) || typeof operation !== 'function') throw denied();
    const action = input.action;
    if (input.reuseRefs !== undefined && !Array.isArray(input.reuseRefs)) throw denied();
    const taskId = action === 'expert.followup' ? requiredString(input.taskId) : undefined;
    const expertId = requiredString(input.expertId);
    const args = Object.freeze({
      target: taskId ?? expertId,
      expertId,
      orgId: requiredString(input.orgId),
      sessionId: requiredString(input.sessionId),
      payloadDigest: requiredString(input.payloadDigest),
      taskText: requiredString(input.taskText),
      reuseRefs: Object.freeze((input.reuseRefs ?? []).map(requiredString)),
      ...(taskId === undefined ? {} : { taskId }),
      ...(input.delegationScope === undefined ? {} : { delegationScope: requiredString(input.delegationScope) }),
    });
    const signal = input.signal;
    const policy = getPolicy();
    const registration = policy?.catalog?.get?.(action);
    if (!registration || registration.action !== action || registration.target !== TARGETS[action]
      || registration.category !== 'remote-write' || typeof policy.executeAction !== 'function') throw denied();
    const resolved = await resolveAgent(Object.freeze({ ...args, action }));
    if (!resolved?.ctx || !resolved.agent || resolved.agent.session?.header?.id !== args.sessionId) throw denied();
    const { ctx, agent } = resolved;
    const exec = Object.freeze({ name: action, callId: randomUUID(), agent, arguments: args, signal });
    const assertCurrent = () => {
      if (signal?.aborted === true || getPolicy() !== policy || policy.catalog.get(action) !== registration) throw denied();
    };
    assertCurrent();
    let invoked = false;
    let operationValue;
    let operationFailure;
    let operationFailed = false;
    let result;
    try {
      result = await policy.executeAction(ctx, action, exec, async () => {
        assertCurrent();
        if (invoked) throw denied();
        invoked = true;
        try {
          operationValue = await operation(assertCurrent);
          return operationValue;
        } catch (error) {
          operationFailed = true;
          operationFailure = error;
          throw error;
        }
      });
    } catch (error) {
      if (operationFailed && operationFailure === error) throw error;
      if (!invoked) throw denied();
      throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'Policy could not confirm the delivery outcome; reconcile the original request', { retryable: true });
    }
    if (operationFailed) throw operationFailure;
    if (!invoked) throw denied(result?.kind === 'error' ? result.code : undefined);
    if (result !== operationValue) {
      throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'Policy could not confirm the delivery outcome; reconcile the original request', { retryable: true });
    }
    return operationValue;
  }

  return Object.freeze({ executeEgress });
}
