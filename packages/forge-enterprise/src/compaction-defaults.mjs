// Match the name guard on compaction-basic in cordis.patch.yml.
const COMPACTION_PLUGIN = '@deepseek-ai/dsh-compaction-basic';

export const name = 'heluo-compaction-defaults';

export function apply(ctx, { headroomTokens, maxTokens } = {}) {
  if (headroomTokens === undefined && maxTokens === undefined) return;
  // DSH validates headroom and the explicit summary limit independently.
  if (headroomTokens !== undefined && (!Number.isInteger(headroomTokens) || headroomTokens < 0)) {
    throw new TypeError('heluo-compaction-defaults.headroomTokens must be a non-negative integer');
  }
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
    throw new TypeError('heluo-compaction-defaults.maxTokens must be a positive integer');
  }

  // The prepended handler gets Loader-evaluated, validated settings from next().
  ctx.on('internal/config', (fiber, next) => {
    const config = next();
    const entry = fiber.entry;
    if (entry?.options.name !== COMPACTION_PLUGIN) return config;
    // Child fibers can inherit the same Loader entry. Only its owning fiber gets the defaults.
    if (fiber.parent?.fiber?.entry === entry) return config;
    // Without a summary limit, DSH would derive it from the zero headroom and reject the engine.
    if (headroomTokens === 0 && maxTokens === undefined && config.maxTokens === undefined) return config;

    const merged = { ...config };
    if (merged.headroomTokens === undefined && headroomTokens !== undefined) merged.headroomTokens = headroomTokens;
    if (merged.maxTokens === undefined && maxTokens !== undefined) merged.maxTokens = maxTokens;
    return merged;
  }, { global: true, prepend: true });
}
