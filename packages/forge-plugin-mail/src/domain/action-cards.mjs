/**
 * Host action-card kind for `@heluo/forge-plugin-mail` (`forge-mail.create-todo`).
 *
 * Matches `dsh-action-cards` host contracts (DSH baseline pinned by `.dsh-version`):
 * - Strictly local todo creation (`provenance: 'ai_assisted'`) — never sends, replies, or mutates mail.
 * - Live IAM fail-closed on both `act` and `reconcile`; cross-account decisions are ignored.
 * - `statusFields` strictly whitelists `['todoId', 'todoStatus']` so mail content never flows back to the model.
 */
import { MailError } from '../transport/error-map.mjs';
import { stripBidiControls } from './context-egress.mjs';
import { createTodo } from './todos.mjs';

export const MAIL_CREATE_TODO_ACTION = 'forge-mail.create-todo';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const VALID_PRIORITIES = new Set(['high', 'normal', 'low']);

function isRealCalendarDate(value) {
  const match = DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

/**
 * Zero-dependency validator for `forge-mail.create-todo` action-card details.
 *
 * @param {unknown} raw
 * @returns {{ success: true, data: { title: string, messageId: string | null, dueDate: string | null, priority: 'high' | 'normal' | 'low', waitingOn: string, plannedFor: string | null } } | { success: false, error: { code: string } }}
 */
export function parseCreateTodoCardDetails(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { success: false, error: { code: 'invalid_details' } };
  }
  const title = typeof raw.title === 'string' ? stripBidiControls(raw.title).trim() : '';
  if (!title || title.length > 200) {
    return { success: false, error: { code: 'invalid_title' } };
  }

  let messageId = null;
  if (raw.messageId !== undefined && raw.messageId !== null && raw.messageId !== '') {
    if (typeof raw.messageId !== 'string') {
      return { success: false, error: { code: 'invalid_message_id' } };
    }
    const trimmed = raw.messageId.trim();
    if (!trimmed || trimmed.length > 128) {
      return { success: false, error: { code: 'invalid_message_id' } };
    }
    messageId = trimmed;
  }

  let dueDate = null;
  if (raw.dueDate !== undefined && raw.dueDate !== null && raw.dueDate !== '') {
    if (typeof raw.dueDate !== 'string') {
      return { success: false, error: { code: 'invalid_due_date' } };
    }
    const trimmed = raw.dueDate.trim();
    if (!isRealCalendarDate(trimmed)) {
      return { success: false, error: { code: 'invalid_due_date' } };
    }
    dueDate = trimmed;
  }

  let plannedFor = null;
  if (raw.plannedFor !== undefined && raw.plannedFor !== null && raw.plannedFor !== '') {
    if (typeof raw.plannedFor !== 'string') {
      return { success: false, error: { code: 'invalid_planned_for' } };
    }
    const trimmed = raw.plannedFor.trim();
    if (!isRealCalendarDate(trimmed)) {
      return { success: false, error: { code: 'invalid_planned_for' } };
    }
    plannedFor = trimmed;
  }

  let priority = 'normal';
  if (raw.priority !== undefined && raw.priority !== null && raw.priority !== '') {
    if (typeof raw.priority !== 'string' || !VALID_PRIORITIES.has(raw.priority)) {
      return { success: false, error: { code: 'invalid_priority' } };
    }
    priority = raw.priority;
  }

  let waitingOn = '';
  if (raw.waitingOn !== undefined && raw.waitingOn !== null) {
    if (typeof raw.waitingOn !== 'string') {
      return { success: false, error: { code: 'invalid_waiting_on' } };
    }
    waitingOn = stripBidiControls(raw.waitingOn).trim();
    if (waitingOn.length > 120) {
      return { success: false, error: { code: 'invalid_waiting_on' } };
    }
  }

  return {
    success: true,
    data: {
      title,
      messageId,
      dueDate,
      priority,
      waitingOn,
      plannedFor,
    },
  };
}

function readLatestDecision(actionCards, session, cardId) {
  if (!actionCards || !session || typeof actionCards.view !== 'function') return undefined;
  const view = actionCards.view(session);
  const decisions = view?.decisions;
  if (!decisions || typeof decisions !== 'object') return undefined;
  return Object.hasOwn(decisions, cardId) ? decisions[cardId] : undefined;
}

/**
 * Create the descriptor registered via `ctx.actionCards.register(...)`.
 */
export function createMailActionCardKind({
  db,
  resolveIdentity,
  resolveIdentityAsync = null,
  ensureBinding,
  isConnected = () => true,
  getActionCards,
  clock = () => Date.now(),
}) {
  return {
    action: MAIL_CREATE_TODO_ACTION,
    details: { safeParse: parseCreateTodoCardDetails },
    verbs: { create: {} },
    openPhases: ['failed'],
    // Strict whitelist: zero mail body, sender, subject, or internal accountHash returned to model.
    statusFields: ['todoId', 'todoStatus'],
    statusGuidance: 'created 与 reconciled 仅代表本机邮件待办的当前状态，绝不代表已发送、回复或修改任何邮件；收到 dismissed 后本会话内不要重复提议同一待办。',

    reconcile(agent, proposal) {
      const actionCards = getActionCards?.();
      if (!actionCards || typeof actionCards.record !== 'function') return;
      const live = resolveIdentity?.();
      if (!live) return;

      const latest = readLatestDecision(actionCards, agent?.session, proposal.cardId);
      if (!latest || (latest.phase !== 'created' && latest.phase !== 'reconciled')) return;

      const data = latest.data && typeof latest.data === 'object' ? latest.data : {};
      const todoId = typeof data.todoId === 'string' && data.todoId ? data.todoId : '';
      if (!todoId) return;
      if (typeof data.accountHash !== 'string' || data.accountHash !== live.accountHash) {
        return;
      }

      const row = db.prepare(
        'SELECT status FROM mail_todo WHERE account_id = ? AND todo_id = ?',
      ).get(live.accountId, todoId);
      const nextStatus = row ? String(row.status) : 'deleted';
      if (nextStatus === data.todoStatus) return;

      actionCards.record(agent, {
        cardId: proposal.cardId,
        action: MAIL_CREATE_TODO_ACTION,
        phase: 'reconciled',
        data: {
          todoId,
          todoStatus: nextStatus,
          accountHash: live.accountHash,
        },
      });
    },

    async act(agent, proposal, verb) {
      if (verb !== 'create') {
        return { status: 'refused', reason: 'unavailable' };
      }
      let liveRaw = null;
      try {
        liveRaw = typeof resolveIdentityAsync === 'function'
          ? await resolveIdentityAsync()
          : await resolveIdentity?.();
      } catch (err) {
        if (err && typeof err === 'object' && err.code === 'IAM_DENIED') {
          return { status: 'refused', reason: 'access-denied' };
        }
        throw err;
      }
      const live = liveRaw && typeof liveRaw === 'object' && 'ok' in liveRaw
        ? (liveRaw.ok ? liveRaw : null)
        : liveRaw;
      if (!live || !isConnected(live.accountId)) {
        return { status: 'refused', reason: 'access-denied' };
      }
      const actionCards = getActionCards?.();
      if (!actionCards || typeof actionCards.record !== 'function') {
        return { status: 'refused', reason: 'unavailable' };
      }

      const previous = readLatestDecision(actionCards, agent?.session, proposal.cardId);
      if (previous && (previous.phase === 'created' || previous.phase === 'reconciled')) {
        return { status: 'settled', decision: previous };
      }

      const parsed = parseCreateTodoCardDetails(proposal.details);
      if (!parsed.success) {
        return { status: 'refused', reason: 'unavailable' };
      }
      // Anti-TOCTOU: if proposal.title is provided, it must match the exact title being persisted.
      if (typeof proposal.title === 'string' && proposal.title.trim() !== '') {
        if (stripBidiControls(proposal.title).trim() !== parsed.data.title) {
          return { status: 'refused', reason: 'unavailable' };
        }
      }

      try {
        ensureBinding(live);
        const created = createTodo(db, {
          accountId: live.accountId,
          title: parsed.data.title,
          messageId: parsed.data.messageId,
          priority: parsed.data.priority,
          dueDate: parsed.data.dueDate,
          waitingOn: parsed.data.waitingOn,
          plannedFor: parsed.data.plannedFor,
          provenance: 'ai_assisted',
          clock,
        });
        const decision = {
          cardId: proposal.cardId,
          action: MAIL_CREATE_TODO_ACTION,
          phase: 'created',
          data: {
            todoId: created.id,
            todoStatus: created.status,
            accountHash: live.accountHash,
            ...(created.dueDate ? { dueDate: created.dueDate } : {}),
            ...(created.messageId ? { messageId: created.messageId } : {}),
          },
        };
        actionCards.record(agent, decision);
        return { status: 'settled', decision };
      } catch (err) {
        if (err instanceof MailError && (err.code === 'NOT_FOUND' || err.code === 'INVALID_INPUT')) {
          const decision = {
            cardId: proposal.cardId,
            action: MAIL_CREATE_TODO_ACTION,
            phase: 'failed',
            data: { errorCode: err.code },
          };
          actionCards.record(agent, decision);
          return { status: 'settled', decision };
        }
        return { status: 'refused', reason: 'unavailable' };
      }
    },
  };
}
