/**
 * Pure planning helpers for workspace recency ordering (P2): no host calls and
 * no mutable state. The runtime module owns listeners, queueing and writes.
 */

/** Upstream `SessionOrigin` values hidden from sidebar rows (subagent children and side conversations). */
const HIDDEN_SESSION_ORIGINS = new Set(['subagent', 'side']);

/**
 * Whether a session origin is hidden from sidebar session rows.
 * Upstream `SessionSummary.origin` / `Session.header.origin` expose
 * `subagent | side | rewind`; `rewind` is listed like an ordinary session.
 *
 * @param {unknown} origin - session origin field when present.
 * @returns {boolean} true for hidden `subagent` or `side` sessions.
 */
export function isHiddenSessionOrigin(origin) {
  return typeof origin === 'string' && HIDDEN_SESSION_ORIGINS.has(origin);
}

/**
 * Whether a `session/event` payload is a user-authored message.
 * Only those events advance list activity in the Host session controller.
 *
 * @param {unknown} event - event payload passed to the `session/event` listener.
 * @returns {boolean} true for a user-authored `user/message`.
 */
export function isUserMessageEvent(event) {
  return event?.type === 'user/message' && event?.data?.source?.kind === 'user';
}

/**
 * Find the workspace that accounts the named session.
 *
 * @param {readonly {id: string, sessionIds?: readonly string[]}[]} workspaces - current registry order.
 * @param {string} sessionId - session identity from the event.
 * @returns {string | undefined} owning workspace id, or undefined when no workspace accounts it.
 */
export function ownerWorkspaceId(workspaces, sessionId) {
  if (!Array.isArray(workspaces) || typeof sessionId !== 'string' || sessionId === '') return undefined;
  for (const workspace of workspaces) {
    if (typeof workspace?.id !== 'string' || workspace.id === '') continue;
    if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId)) return workspace.id;
  }
  return undefined;
}

/**
 * Pick the workspace with the most recent non-blank, non-archived, visible
 * session activity. Hidden `subagent` and `side` sessions are excluded like
 * the Host sidebar excludes them. Ties keep the earlier workspace in the
 * current registry order, so the front workspace never moves for a tie alone.
 *
 * @param {readonly {id: string, sessionIds?: readonly string[]}[]} workspaces - current registry order.
 * @param {readonly {sessionId?: string, updatedAt?: number, blank?: boolean, origin?: string}[]} summaries - session list rows.
 * @param {readonly string[]} [archivedSessionIds] - registry-global archived session set.
 * @returns {string | undefined} workspace id to move ahead, or undefined when none has activity.
 */
export function latestActiveWorkspaceId(workspaces, summaries, archivedSessionIds = []) {
  if (!Array.isArray(workspaces) || workspaces.length === 0 || !Array.isArray(summaries)) return undefined;
  const archived = new Set(Array.isArray(archivedSessionIds) ? archivedSessionIds : []);
  const latestBySession = new Map();
  for (const summary of summaries) {
    if (summary === null || typeof summary !== 'object') continue;
    if (summary.blank === true || isHiddenSessionOrigin(summary.origin)) continue;
    const sessionId = summary.sessionId;
    if (typeof sessionId !== 'string' || sessionId === '' || archived.has(sessionId)) continue;
    const updatedAt = summary.updatedAt;
    if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) continue;
    const previous = latestBySession.get(sessionId);
    if (previous === undefined || updatedAt > previous) latestBySession.set(sessionId, updatedAt);
  }
  let bestId;
  let bestAt = -Infinity;
  for (const workspace of workspaces) {
    if (workspace === null || typeof workspace !== 'object' || typeof workspace.id !== 'string' || workspace.id === ''
      || !Array.isArray(workspace.sessionIds)) continue;
    let workspaceAt = -Infinity;
    for (const sessionId of workspace.sessionIds) {
      const updatedAt = latestBySession.get(sessionId);
      if (updatedAt !== undefined && updatedAt > workspaceAt) workspaceAt = updatedAt;
    }
    if (workspaceAt > bestAt) {
      bestAt = workspaceAt;
      bestId = workspace.id;
    }
  }
  return bestAt === -Infinity ? undefined : bestId;
}
