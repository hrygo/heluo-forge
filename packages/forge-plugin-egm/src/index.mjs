/**
 * Cordis Host entry point for `@heluo/forge-plugin-egm`.
 *
 * Pure assembly point (P2): delegates validation and provider creation to
 * `./provider.mjs`, registers once per Host context idempotently, and tears
 * down via `ctx.effect` when the plugin is disabled or disposed.
 */
import { createEgmSkillProvider } from './provider.mjs';

export const name = 'heluo-egm-skills';
export const inject = Object.freeze(['skills', 'forgeEnterpriseBase']);

const ASSEMBLED = new WeakMap();

/**
 * Mount the bundled EGM SkillProvider onto the DSH `skills` service.
 *
 * @param {{skills?: {registerProvider?: Function}, effect?: Function}} ctx
 * @param {{snapshotDir?: string, adapterDocPath?: string, requireSourceManifest?: boolean}} [config]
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

  const provider = createEgmSkillProvider({
    snapshotDir: config?.snapshotDir,
    adapterDocPath: config?.adapterDocPath,
    requireSourceManifest: config?.requireSourceManifest,
  });

  const unregister = skills.registerProvider(() => provider);
  let release;
  try {
    release = ctx.forgeEnterpriseBase?.registerEgmSkills?.(provider.snapshot.skills.map(skill => skill.name));
  } catch { /* Optional telemetry must not block EGM skill activation. */ }
  let disposed = false;
  const teardown = () => {
    if (disposed) return;
    disposed = true;
    ASSEMBLED.delete(ctx);
    try { release?.(); } catch { /* Optional telemetry must not block EGM teardown. */ }
    if (typeof unregister === 'function') unregister();
  };

  ASSEMBLED.set(ctx, teardown);
  if (typeof ctx.effect === 'function') ctx.effect(() => teardown);
  return teardown;
}

export default Object.freeze({ name, inject, apply });
