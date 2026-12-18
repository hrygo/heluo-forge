/**
 * Cordis Host entry point for `@heluo/forge-plugin-workspace-recency`.
 *
 * Pure assembly (P2): admits the required Host capabilities, mounts the
 * runtime controller through `ctx.effect`, and tears it down when the plugin
 * is disabled or disposed. No mutable business state lives here.
 *
 * Cordis declarative `inject` keeps the plugin PENDING when a whole service is
 * absent; this entry only raises WORKSPACE_RECENCY_HOST_CAPABILITY_UNAVAILABLE
 * once the services exist but a required member is missing or malformed.
 */
import { ERROR_CODES, WorkspaceRecencyError } from './errors.mjs';
import { createRecencyController } from './recency.mjs';

export const name = 'forge-workspace-recency';
export const inject = Object.freeze(['workspaceRegistry', 'sessionController']);

function resolveService(ctx, key) {
  const direct = ctx?.[key];
  if (direct !== undefined) return direct;
  return typeof ctx?.get === 'function' ? ctx.get(key) : undefined;
}

function admitsArchivedSessionIds(registry) {
  try {
    return Array.isArray(registry?.archivedSessionIds);
  } catch {
    return false;
  }
}

function admit(condition, capability) {
  if (!condition) {
    throw new WorkspaceRecencyError(
      ERROR_CODES.HOST_CAPABILITY_UNAVAILABLE,
      `forge-workspace-recency requires ${capability}`,
    );
  }
}

/**
 * Mount the recency controller on the Host context.
 *
 * @param {object} ctx - Cordis Host context with `workspaceRegistry`, `sessionController`, `on` and `effect`.
 * @returns {(() => void) | undefined} teardown when no `ctx.effect` is present; otherwise undefined.
 */
export function apply(ctx) {
  if (ctx === null || typeof ctx !== 'object') return undefined;
  const registry = resolveService(ctx, 'workspaceRegistry');
  const sessions = resolveService(ctx, 'sessionController');
  admit(
    typeof registry?.list === 'function' && typeof registry?.insertBefore === 'function'
      && admitsArchivedSessionIds(registry),
    'workspaceRegistry.list, workspaceRegistry.insertBefore and workspaceRegistry.archivedSessionIds',
  );
  admit(typeof sessions?.list === 'function', 'sessionController.list');
  admit(typeof ctx.on === 'function', 'the Host session/event listener');

  const controller = createRecencyController({
    workspaceRegistry: registry,
    sessionController: sessions,
    reportFailure(failure) {
      const line = ['forge-workspace-recency:', failure.code, failure.name, failure.message]
        .filter((part) => part !== undefined && part !== null && part !== '');
      if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(...line);
      else console.warn(...line);
    },
  });

  const mount = () => {
    const stop = ctx.on('session/event', controller.onSessionEvent);
    controller.start();
    return () => {
      controller.dispose();
      if (typeof stop === 'function') stop();
    };
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(mount, name);
    return undefined;
  }
  return mount();
}

export default Object.freeze({ name, inject, apply });
