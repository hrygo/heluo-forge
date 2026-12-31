import { applyCuaDefaults } from './cua-defaults.mjs';

// Match the name guard on compaction-basic in cordis.patch.yml.
const COMPACTION_PLUGIN = '@deepseek-ai/dsh-compaction-basic';
const HOST_DEFAULT_HEADROOM_TOKENS = 32_768;
const HOST_DEFAULT_MAX_TOKENS = 65_536;
const HOST_DEFAULT_MIN_SUMMARY_CAP = 16_384;

export const name = 'heluo-compaction-defaults';

function derivePolicyMinSummaryTokens(policy, topConfig, mergedMaxTokens) {
  if (topConfig?.minSummaryTokens !== undefined || policy.minSummaryTokens !== undefined) {
    return undefined;
  }
  const effectiveHeadroom = policy.headroomTokens ?? topConfig?.headroomTokens ?? HOST_DEFAULT_HEADROOM_TOKENS;
  const fallbackTopMax = mergedMaxTokens
    ?? (Number.isInteger(topConfig?.headroomTokens) && topConfig.headroomTokens > 0
      ? topConfig.headroomTokens
      : HOST_DEFAULT_MAX_TOKENS);
  const effectiveMaxTokens = policy.maxTokens ?? fallbackTopMax;
  if (!Number.isInteger(effectiveHeadroom) || !Number.isInteger(effectiveMaxTokens)) {
    return undefined;
  }
  const hostDefaultMin = Math.min(HOST_DEFAULT_MIN_SUMMARY_CAP, effectiveMaxTokens);
  const feasibleMin = Math.floor((3 * effectiveHeadroom) / 4);
  const candidate = Math.min(hostDefaultMin, feasibleMin);
  return Number.isInteger(candidate) && candidate >= 1 ? candidate : undefined;
}

export function apply(ctx, { maxTokens } = {}) {
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
    throw new TypeError('heluo-compaction-defaults.maxTokens must be a positive integer');
  }

  applyCuaDefaults(ctx);

  // The prepended handler gets Loader-evaluated, validated settings from next().
  ctx.on('internal/config', (fiber, next) => {
    const config = next();
    const entry = fiber?.entry;
    if (entry?.options?.name !== COMPACTION_PLUGIN) return config;
    // Child fibers can inherit the same Loader entry. Only its owning fiber gets the defaults.
    if (fiber.parent?.fiber?.entry === entry) return config;

    const hasPolicies = Array.isArray(config?.modelPolicies);
    if (maxTokens === undefined && !hasPolicies) return config;

    const merged = { ...(config ?? {}) };
    if (merged.maxTokens === undefined && maxTokens !== undefined) {
      merged.maxTokens = maxTokens;
    }

    if (hasPolicies) {
      merged.modelPolicies = config.modelPolicies.map((policy) => {
        if (policy === null || typeof policy !== 'object' || Array.isArray(policy)) {
          return policy;
        }
        const cloned = { ...policy };
        const derivedMin = derivePolicyMinSummaryTokens(cloned, config, merged.maxTokens);
        if (derivedMin !== undefined) {
          cloned.minSummaryTokens = derivedMin;
        }
        return cloned;
      });
    }

    return merged;
  }, { global: true, prepend: true });
}
