// Background observation stays read-only. Only onboarding completion may
// initialize a profile that still inherits DSH's disabled official default.

export const HOST_DEFAULT_RESULTS = Object.freeze({
  ALIGNED: 'aligned',
  KEPT: 'kept',
  NO_TARGET: 'no-target',
  UNSUPPORTED: 'unsupported',
  UNKNOWN: 'unknown',
  STALE: 'stale',
  FAILED: 'failed',
});

const isSelection = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && typeof value.provider === 'string' && typeof value.model === 'string';

/**
 * DSH reports an inherited model even on a fresh profile. Check the user layer
 * and use the settings revision so a concurrent choice wins over onboarding.
 * saveSelection() has no revision guard.
 */
export async function initializeHostDefaultModel({ settings, service, provider, target, isCurrent }) {
  if (typeof settings?.describe !== 'function' || typeof settings.update !== 'function'
    || typeof service?.currentSelection !== 'function') return HOST_DEFAULT_RESULTS.UNSUPPORTED;
  try {
    const row = settings.describe({ redactSecrets: true }).find(item => item.ns === 'agent-default-model');
    if (!row || !Number.isSafeInteger(row.revision) || !row.user || typeof row.user !== 'object'
      || Array.isArray(row.user)) return HOST_DEFAULT_RESULTS.UNKNOWN;
    if (Object.keys(row.user).length > 0) return HOST_DEFAULT_RESULTS.KEPT;
    const current = service.currentSelection();
    if (!isSelection(current) || !isSelection(row.base)) return HOST_DEFAULT_RESULTS.UNKNOWN;
    if (current.provider !== 'deepseek-official' || current.provider !== row.base.provider
      || current.model !== row.base.model || current.reasoningEffort !== undefined) return HOST_DEFAULT_RESULTS.KEPT;
    if (!isCurrent()) return HOST_DEFAULT_RESULTS.STALE;
    await settings.update(row.ns, { provider, model: target }, row.revision);
    if (!isCurrent()) return HOST_DEFAULT_RESULTS.STALE;
    const saved = service.currentSelection();
    return saved?.provider === provider && saved.model === target ? HOST_DEFAULT_RESULTS.ALIGNED : HOST_DEFAULT_RESULTS.FAILED;
  } catch {
    // A revision conflict or a failed editor must not cause an unconditional retry.
    return HOST_DEFAULT_RESULTS.FAILED;
  }
}

/**
 * Decide whether a non-enterprise selection is routable right now.
 * @returns {Promise<boolean|null>} true usable, false provably unusable, null unknown.
 */
async function foreignUsable(llm, selection) {
  let providers;
  try { providers = llm.listProviders(); } catch { return null; }
  if (!Array.isArray(providers)) return null;
  if (!providers.some(item => item?.id === selection.provider)) return false;
  try {
    const list = await llm.listModels(selection.provider);
    return Array.isArray(list) ? list.some(item => item?.id === selection.model) : null;
  } catch { return null; }
}

/**
 * @param {{ service: unknown, llm: unknown, provider: string, target: string|null,
 *   enterpriseUsable: (model: string) => boolean, isCurrent: () => boolean }} input
 * @returns {Promise<string>} one of HOST_DEFAULT_RESULTS.
 */
export async function alignHostDefaultModel({ service, llm, provider, target, enterpriseUsable, isCurrent }) {
  if (typeof service?.currentSelection !== 'function'
    || typeof llm?.listProviders !== 'function' || typeof llm?.listModels !== 'function') {
    return HOST_DEFAULT_RESULTS.UNSUPPORTED;
  }
  if (typeof target !== 'string' || !target || !enterpriseUsable(target)) return HOST_DEFAULT_RESULTS.NO_TARGET;
  let current;
  try { current = service.currentSelection(); } catch { return HOST_DEFAULT_RESULTS.UNKNOWN; }
  if (current && typeof current.then === 'function') {
    Promise.resolve(current).catch(() => {});
    return HOST_DEFAULT_RESULTS.UNKNOWN;
  }
  if (!isSelection(current)) return HOST_DEFAULT_RESULTS.UNKNOWN;
  const usable = current.provider === provider
    ? enterpriseUsable(current.model)
    : await foreignUsable(llm, current);
  if (usable === null) return HOST_DEFAULT_RESULTS.UNKNOWN;
  if (usable) return HOST_DEFAULT_RESULTS.KEPT;
  if (!isCurrent() || !enterpriseUsable(target)) return HOST_DEFAULT_RESULTS.STALE;
  return HOST_DEFAULT_RESULTS.KEPT;
}
