/**
 * Runtime owner for recent-session workspace ordering (P2/P6): keeps the
 * startup summary read off the serial write queue, serializes every reorder
 * write, and reports sanitized failures without throwing out of event delivery.
 */
import { ERROR_CODES, describeFailure } from './errors.mjs';
import { isHiddenSessionOrigin, isUserMessageEvent, latestActiveWorkspaceId, ownerWorkspaceId } from './plan.mjs';

/** Error name thrown by the registry when the workspace or anchor vanished before the write. */
const ORDER_INVALID_NAME = 'WorkspaceOrderInvalidError';

/** Abortable timeout for the one-time startup summary read (10 seconds). */
export const STARTUP_SYNC_TIMEOUT_MS = 10_000;

function abortError(message) {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/**
 * Race a Host promise against an abort signal. The underlying promise always
 * keeps a rejection handler, so an abandoned slow read cannot become an
 * unhandled rejection after cancellation or timeout.
 */
function raceWithAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortError('startup session summary read aborted'));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

/**
 * Create the runtime controller. `start()` asynchronously reads history
 * summaries without entering the write queue; `onSessionEvent` handles user
 * messages; `dispose()` stops both.
 *
 * @param {{
 *   workspaceRegistry: {list: Function, insertBefore: Function, archivedSessionIds: readonly string[]},
 *   sessionController: {list: Function},
 *   reportFailure?: (failure: {code: string, name: string, message: string}) => void,
 *   startupTimeoutMs?: number,
 * }} ports - Host services, failure sink and optional test timeout.
 */
export function createRecencyController({
  workspaceRegistry,
  sessionController,
  reportFailure = () => {},
  startupTimeoutMs = STARTUP_SYNC_TIMEOUT_MS,
}) {
  let disposed = false;
  let startupCancelled = false;
  let cancelStartupRead = null;
  let tail = Promise.resolve();

  const report = (code, error) => {
    const failure = describeFailure(error, code);
    try {
      reportFailure(failure);
    } catch {
      // A failing log sink must never poison the serial reorder queue (P6).
    }
  };

  const readArchivedSessionIds = () => {
    try {
      const value = workspaceRegistry.archivedSessionIds;
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  };

  const isArchived = (sessionId) => readArchivedSessionIds().includes(sessionId);

  // Serial write queue: each task reads fresh registry order, so rapid messages
  // settle on the last workspace that actually received activity.
  const schedule = (task) => {
    const run = tail
      .then(async () => {
        if (disposed) return;
        await task();
      })
      .catch((error) => {
        if (disposed) return;
        report(ERROR_CODES.REORDER_FAILED, error);
      });
    tail = run;
    return run;
  };

  const moveToFront = async (workspaceId) => {
    if (disposed || typeof workspaceId !== 'string' || workspaceId === '') return false;
    const workspaces = workspaceRegistry.list();
    if (!Array.isArray(workspaces) || workspaces.length < 2) return false;
    const front = workspaces[0];
    if (front === null || typeof front !== 'object' || typeof front.id !== 'string' || front.id === '') return false;
    if (front.id === workspaceId) return false;
    if (!workspaces.some((workspace) => workspace?.id === workspaceId)) return false;
    try {
      await workspaceRegistry.insertBefore(workspaceId, front.id);
    } catch (error) {
      // The registry rejects ids missing from the durable order; that is a
      // concurrent delete between list() and insertBefore(), not a failure to retry.
      if (error?.name === ORDER_INVALID_NAME) return false;
      throw error;
    }
    return true;
  };

  const cancelStartup = () => {
    startupCancelled = true;
    const cancel = cancelStartupRead;
    cancelStartupRead = null;
    if (cancel !== null) cancel();
  };

  const onSessionEvent = (session, event) => {
    if (disposed || !isUserMessageEvent(event)) return;
    const sessionId = session?.id;
    if (typeof sessionId !== 'string' || sessionId === '') return;
    if (isHiddenSessionOrigin(session?.header?.origin)) return;
    // A qualifying user message abandons any in-flight startup history read.
    cancelStartup();
    if (isArchived(sessionId)) return;
    schedule(async () => {
      if (disposed) return;
      // Archived state can change between event delivery and task execution.
      if (isArchived(sessionId)) return;
      const owner = ownerWorkspaceId(workspaceRegistry.list(), sessionId);
      if (owner === undefined) return;
      await moveToFront(owner);
    });
  };

  const start = async () => {
    if (disposed || startupCancelled) return;
    let initial;
    try {
      initial = workspaceRegistry.list();
    } catch (error) {
      report(ERROR_CODES.REORDER_FAILED, error);
      return;
    }
    if (!Array.isArray(initial) || initial.length < 2) return;

    const timeoutMs = Number.isFinite(startupTimeoutMs) && startupTimeoutMs > 0
      ? startupTimeoutMs
      : STARTUP_SYNC_TIMEOUT_MS;
    const readAbort = new AbortController();
    const cancel = () => readAbort.abort();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      readAbort.abort();
    }, timeoutMs);
    cancelStartupRead = cancel;
    const cleanup = () => {
      clearTimeout(timer);
      if (cancelStartupRead === cancel) cancelStartupRead = null;
    };

    let listPromise;
    try {
      listPromise = Promise.resolve(sessionController.list({}, readAbort.signal));
    } catch (error) {
      cleanup();
      if (disposed || startupCancelled) return;
      report(ERROR_CODES.REORDER_FAILED, error);
      return;
    }

    let result;
    try {
      result = await raceWithAbort(listPromise, readAbort.signal);
    } catch (error) {
      cleanup();
      if (disposed || startupCancelled) return;
      if (timedOut) {
        const timeoutError = new Error('startup session summary read timed out');
        timeoutError.name = 'TimeoutError';
        report(ERROR_CODES.REORDER_FAILED, timeoutError);
        return;
      }
      report(ERROR_CODES.REORDER_FAILED, error);
      return;
    }
    cleanup();
    if (disposed || startupCancelled) return;

    const summaries = Array.isArray(result?.items) ? result.items : [];
    let current;
    try {
      // Re-read the latest durable order after the await; the pre-await snapshot
      // may be stale by the time summaries arrive.
      current = workspaceRegistry.list();
    } catch (error) {
      report(ERROR_CODES.REORDER_FAILED, error);
      return;
    }
    if (!Array.isArray(current) || current.length < 2) return;
    const target = latestActiveWorkspaceId(current, summaries, readArchivedSessionIds());
    if (target === undefined) return;
    // Enqueue the target exactly once; if a user message arrived meanwhile,
    // startupCancelled discards this stale result before it writes.
    await schedule(async () => {
      if (disposed || startupCancelled) return;
      await moveToFront(target);
    });
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    const cancel = cancelStartupRead;
    cancelStartupRead = null;
    if (cancel !== null) cancel();
  };

  return { start, onSessionEvent, dispose };
}
