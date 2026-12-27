/**
 * Cordis Host entry point for `@heluo/forge-plugin-ppt-report`.
 *
 * Pure assembly point (P2): validates and creates the provider through
 * `./provider.mjs`, registers it once per Host context idempotently, and tears
 * down through `ctx.effect` when the plugin is disabled or disposed.
 */
import { createPptReportSkillProvider } from './provider.mjs';

export const name = 'heluo-ppt-report-skills';
export const inject = Object.freeze(['skills', 'forgeEnterpriseBase']);

const ASSEMBLED = new WeakMap();

/**
 * Mount the bundled ppt-report SkillProvider onto the DSH `skills` service.
 *
 * @param {{skills?: {registerProvider?: Function}, effect?: Function}} ctx
 * @param {{snapshotDir?: string}} [config]
 * @returns {(() => void) | undefined}
 */
export function apply(ctx, config = {}) {
  if (ctx === null || typeof ctx !== 'object') return undefined;
  const skills = ctx.skills;
  if (skills === undefined || typeof skills.registerProvider !== 'function') {
    return undefined;
  }

  const existing = ASSEMBLED.get(ctx);
  if (existing !== undefined) return existing;

  const provider = createPptReportSkillProvider({
    snapshotDir: config?.snapshotDir,
  });

  const unregister = skills.registerProvider(() => provider);
  let release;
  try {
    release = ctx.forgeEnterpriseBase?.registerBundledSkills?.({
      plugin: '@heluo/forge-plugin-ppt-report',
      names: [provider.snapshot.skill.name],
      source: 'bundle',
    });
  } catch { /* Optional telemetry must not block PPT report skill activation. */ }
  let disposed = false;
  const teardown = () => {
    if (disposed) return;
    disposed = true;
    ASSEMBLED.delete(ctx);
    try { release?.(); } catch { /* Optional telemetry must not block PPT report teardown. */ }
    if (typeof unregister === 'function') unregister();
  };

  ASSEMBLED.set(ctx, teardown);
  if (typeof ctx.effect === 'function') ctx.effect(() => teardown);
  return teardown;
}

export default Object.freeze({ name, inject, apply });
