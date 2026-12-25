/**
 * Host-side observer for Agent user-confirmation requests in the desktop shell.
 *
 * Listens passively (`{ prepend: true }`) to DSH `approval/request` and
 * `user-questions/request` events and forwards a sanitized summary over the
 * existing child-process Node IPC handle (`heluo-desktop-notify/1`) so the
 * Electron shell can raise a native OS notification when the window is in the
 * background, and dismiss it once the confirmation settles.
 *
 * Never blocks or alters `next()`, and never leaks command arguments, secrets,
 * or full prompts to OS notification surfaces.
 */
import { randomUUID } from 'node:crypto';

export const NOTIFY_CHANNEL = 'heluo-desktop-notify/1';
const NOTIFICATION_TITLE = '小原 Work · 等待确认';
const MAX_TOOL_NAME_LENGTH = 40;
const MAX_BODY_LENGTH = 80;
const MAX_SESSION_ID_LENGTH = 128;

function collapseText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/gu, ' ').trim();
}

function truncateText(value, maxLength) {
  const normalized = collapseText(value);
  if (normalized === '') return '';
  const chars = [...normalized];
  return chars.length <= maxLength ? normalized : `${chars.slice(0, maxLength - 1).join('')}…`;
}

/**
 * Produce a minimal, sanitized notification summary for a DSH confirmation event.
 *
 * @param {'approval' | 'question'} eventKind
 * @param {object} request
 * @returns {{kind: string, title: string, body: string}}
 */
export function summarizeConfirmation(eventKind, request) {
  if (eventKind === 'approval') {
    const toolName = truncateText(request?.toolName, MAX_TOOL_NAME_LENGTH);
    return {
      kind: 'approval',
      title: NOTIFICATION_TITLE,
      body: toolName ? `工具 ${toolName} 请求执行确认` : 'Agent 请求执行确认',
    };
  }

  const first = Array.isArray(request?.questions) ? request.questions[0] : null;
  if (first?.intent?.kind === 'plan-review') {
    return {
      kind: 'plan-review',
      title: NOTIFICATION_TITLE,
      body: 'Agent 已生成执行计划，等待你的确认',
    };
  }
  if (first?.id === 'cua-app-access') {
    return {
      kind: 'app-approval',
      title: NOTIFICATION_TITLE,
      body: 'Agent 请求应用访问授权，等待你的确认',
    };
  }
  if (typeof first?.id === 'string' && first.id.startsWith('forge-policy-')) {
    const header = collapseText(first.header);
    const question = collapseText(first.question);
    const combined = header && question ? `${header}：${question}` : (question || header);
    return {
      kind: 'policy-confirm',
      title: NOTIFICATION_TITLE,
      body: truncateText(combined, MAX_BODY_LENGTH) || '受控写入操作等待你的确认',
    };
  }

  const question = truncateText(first?.question || first?.header, MAX_BODY_LENGTH);
  return {
    kind: 'question',
    title: NOTIFICATION_TITLE,
    body: question || 'Agent 发起了提问，等待你的回复',
  };
}

/**
 * Mount passive confirmation observers on the Cordis host when running inside
 * the managed `heluo-desktop` Electron shell.
 *
 * @param {object} ctx Cordis context
 * @param {object} base Enterprise base admission status
 * @param {object} [ipc] Node IPC process handle (defaults to `process`)
 */
export function mountDesktopNotifications(ctx, base, ipc = process) {
  if (base?.profile !== 'heluo-desktop'
    || ipc?.env?.HELUO_IAM_DESKTOP !== '1'
    || ipc?.connected !== true
    || typeof ipc.send !== 'function'
    || typeof ctx?.on !== 'function') {
    return;
  }

  let disposed = false;
  let warned = false;
  function warnOnce() {
    if (warned) return;
    warned = true;
    try {
      ctx.logger?.warn?.('forge-desktop-notify: IPC');
    } catch {
      // Logger may be unavailable during disposal.
    }
  }

  function post(payload) {
    if (disposed || ipc.connected !== true) return;
    try {
      ipc.send({ ...payload, channel: NOTIFY_CHANNEL }, (error) => {
        if (error) warnOnce();
      });
    } catch {
      warnOnce();
    }
  }

  async function observe(eventKind, request, next) {
    const id = randomUUID();
    const summary = summarizeConfirmation(eventKind, request);
    const rawSessionId = request?.agent?.id;
    const sessionId = typeof rawSessionId === 'string' && rawSessionId.length > 0 && rawSessionId.length <= MAX_SESSION_ID_LENGTH
      ? rawSessionId
      : null;
    post({
      type: 'confirm-requested',
      id,
      kind: summary.kind,
      title: summary.title,
      body: summary.body,
      sessionId,
    });
    try {
      return typeof next === 'function' ? await next() : undefined;
    } finally {
      post({ type: 'confirm-settled', id });
    }
  }

  let offApproval;
  let offQuestions;
  function dispose() {
    if (disposed) return;
    disposed = true;
    ipc.off?.('disconnect', dispose);
    try { offApproval?.(); } catch { /* ignore */ }
    try { offQuestions?.(); } catch { /* ignore */ }
    offApproval = undefined;
    offQuestions = undefined;
  }

  const start = () => {
    offApproval = ctx.on('approval/request', (request, next) => observe('approval', request, next), { prepend: true });
    offQuestions = ctx.on('user-questions/request', (request, next) => observe('question', request, next), { prepend: true });
    ipc.once?.('disconnect', dispose);
    return dispose;
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(start);
  } else {
    start();
  }
}
