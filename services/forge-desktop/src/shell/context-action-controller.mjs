/**
 * The shell's side of a system context-menu action: it queues what a launch
 * (cold start) or a second instance (warm start) carried, and hands it to the
 * workspace page once that page is loaded.
 *
 * Delivery is one checked call into the page the shell already owns:
 * `window.__heluoDesktopAction(payload)` is installed by the client plugin
 * `@heluo/forge-plugin-desktop-actions` and answers `true` only after it
 * accepted the action. Until the plugin is ready the call answers false; the
 * controller retries a bounded number of times and drops the action with a log
 * entry rather than keeping a hidden queue forever. Paths never enter the log.
 *
 * Assembled by `shell.mjs` with the shell's state (`context.mjs`) and a bridge
 * to the other controllers; this controller writes only the `actions` group.
 */
import { MAX_CONTEXT_ACTION_PATHS, sameContextAction, toPendingAction } from '../context-action.mjs';

export function createContextActionController({ options, context, log, bridge }) {
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  const retryDelayMs = options.contextActionRetryDelayMs ?? 250;
  // Cold starts on slower Windows machines can spend >10s hydrating the SPA and
  // workspace list before the plugin reports ready; 120 * 250ms gives a 30s ceiling
  // with no extra delay once ready.
  const maxAttempts = options.contextActionMaxAttempts ?? 120;
  // Windows Explorer launches one process per selected file; requests arriving
  // within this window are merged into one multi-file action before delivery.
  const coalesceMs = options.contextActionCoalesceMs ?? 300;
  let sequence = 0;
  let flushing = false;
  let fileBatch = [];
  let fileBatchTimer = null;

  function pageScript(request) {
    const payload = JSON.stringify({ id: request.id, action: request.action, paths: [...request.paths] });
    return [
      '(() => {',
      '  const dispatch = window.__heluoDesktopAction;',
      '  if (typeof dispatch !== "function") return false;',
      '  try {',
      `    return dispatch(${payload}) === true;`,
      '  } catch {',
      '    return false;',
      '  }',
      '})()',
    ].join('\n');
  }

  async function deliver(request) {
    const webContents = context.ui.content?.webContents;
    if (typeof webContents?.executeJavaScript !== 'function') return false;
    try {
      return (await webContents.executeJavaScript(pageScript(request))) === true;
    } catch {
      return false;
    }
  }

  function remove(request) {
    const queue = context.actions.pending;
    const index = queue.indexOf(request);
    if (index >= 0) queue.splice(index, 1);
  }

  function clearFileBatchTimer() {
    if (fileBatchTimer === null) return;
    clearTimer(fileBatchTimer);
    fileBatchTimer = null;
  }

  function enqueue(request) {
    sequence += 1;
    const pending = toPendingAction(request, sequence);
    const duplicate = context.actions.pending.some((entry) => sameContextAction(entry, pending));
    if (!duplicate) context.actions.pending.push(pending);
    return { pending, duplicate };
  }

  function flushFileBatch() {
    clearFileBatchTimer();
    if (fileBatch.length === 0) return;
    const paths = fileBatch;
    fileBatch = [];
    if (context.lifecycle.quitting) return;
    enqueue({ action: 'file', paths });
    void flush();
  }

  function scheduleFileBatch() {
    clearFileBatchTimer();
    fileBatchTimer = setTimer(() => {
      fileBatchTimer = null;
      flushFileBatch();
    }, coalesceMs);
    fileBatchTimer?.unref?.();
  }

  function wait(ms) {
    return new Promise((resolve) => {
      const timer = setTimer(resolve, ms);
      timer?.unref?.();
    });
  }

  async function flush() {
    if (flushing || context.lifecycle.quitting || !context.ui.workspaceLoaded || context.ui.onStatusPage) return;
    const request = context.actions.pending[0];
    if (request === undefined) return;
    flushing = true;
    try {
      let attempts = 0;
      while (!context.lifecycle.quitting && context.ui.workspaceLoaded && context.actions.pending[0] === request) {
        if (await deliver(request)) {
          remove(request);
          try { options.telemetry?.desktopAction?.(); } catch { /* optional telemetry */ }
          log.info('context-action.delivered', { action: request.action, count: request.paths.length });
          break;
        }
        attempts += 1;
        if (attempts >= maxAttempts) break;
        await wait(retryDelayMs);
      }
      // A page that went away mid-wait keeps the action queued for the next load;
      // only a page that stayed and never took it is a delivery that timed out.
      if (context.actions.pending[0] === request && context.ui.workspaceLoaded && !context.lifecycle.quitting) {
        remove(request);
        log.warn('context-action.undelivered', { action: request.action, reason: 'timeout' });
      }
    } finally {
      flushing = false;
    }
    if (context.actions.pending.length > 0 && context.ui.workspaceLoaded && !context.lifecycle.quitting) {
      void flush();
    }
  }

  /** Accept one validated action from a cold or warm launch. */
  function receiveContextAction(request) {
    if (context.lifecycle.quitting) return false;
    if (request === null || typeof request !== 'object' || Array.isArray(request)) return false;
    if (request.action !== 'file' && request.action !== 'folder') return false;
    if (!Array.isArray(request.paths) || request.paths.length === 0) return false;

    const action = request.action;
    const count = request.paths.length;
    if (context.ui.window !== null && !context.ui.window.isDestroyed?.()) bridge.reveal();
    if (action === 'file' && coalesceMs > 0) {
      const pendingDuplicate = context.actions.pending.some((entry) => sameContextAction(entry, { action, paths: request.paths }));
      if (pendingDuplicate) {
        log.info('context-action.received', {
          action,
          count,
          ...(context.ui.workspaceLoaded ? {} : { queued: true }),
          duplicate: true,
        });
        return true;
      }
      const alreadyBuffered = request.paths.every((path) => fileBatch.includes(path));
      let added = false;
      for (const path of request.paths) {
        if (fileBatch.includes(path)) continue;
        if (fileBatch.length >= MAX_CONTEXT_ACTION_PATHS) break;
        fileBatch.push(path);
        added = true;
      }
      if (added || fileBatchTimer === null) scheduleFileBatch();
      log.info('context-action.received', {
        action,
        count,
        ...(context.ui.workspaceLoaded ? {} : { queued: true }),
        ...(alreadyBuffered ? { duplicate: true } : {}),
      });
      return true;
    }

    // A folder action closes an earlier file burst so arrival order is preserved.
    if (action === 'folder') flushFileBatch();
    const { duplicate } = enqueue({ action, paths: request.paths });
    log.info('context-action.received', {
      action,
      count,
      ...(context.ui.workspaceLoaded ? {} : { queued: true }),
      ...(duplicate ? { duplicate: true } : {}),
    });
    void flush();
    return true;
  }

  /** The workspace page has loaded: hand over whatever waited for it. */
  function contextActionReady() {
    void flush();
  }

  return { receiveContextAction, contextActionReady };
}
