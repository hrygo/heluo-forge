export const AUXILIARY_MODEL_TASKS = Object.freeze([
  'session-title',
  'timeline-report',
  'translation',
  'auto-review',
]);

export const FIXED_AUXILIARY_TASKS = Object.freeze([
  'session-title',
  'timeline-report',
  'translation',
]);

const FIXED_AUXILIARY_TASK_SET = new Set(FIXED_AUXILIARY_TASKS);

/**
 * Normalize a dynamically resolved user-selected default model into `{ model: { provider, model } }`.
 *
 * @param {unknown} candidate
 * @param {string} fallbackProvider
 * @returns {{ model: { provider: string, model: string } } | null}
 */
function normalizeResolvedModel(candidate, fallbackProvider) {
  if (typeof candidate === 'string') {
    const model = candidate.trim();
    return model ? Object.freeze({ model: Object.freeze({ provider: fallbackProvider, model }) }) : null;
  }
  if (candidate && typeof candidate === 'object') {
    const model = typeof candidate.model === 'string' ? candidate.model.trim() : '';
    const provider = typeof candidate.provider === 'string' && candidate.provider.trim()
      ? candidate.provider.trim()
      : fallbackProvider;
    return model ? Object.freeze({ model: Object.freeze({ provider, model }) }) : null;
  }
  return null;
}

/**
 * Create the enterprise preference reader for a DSH 0.4 auxiliary task.
 *
 * Auxiliary model selection is never exposed to end users:
 * - When `auxiliaryModel` is configured in enterprise release config,
 *   `session-title`, `timeline-report`, and `translation` use that fixed model.
 * - When `auxiliaryModel` is empty (current default), those three tasks follow
 *   the user's selected default model via `resolveDefaultModel` (falling back
 *   to `'primary'` only when no default model is ready yet).
 * - `auto-review` always follows `'primary'` (the active session model).
 * - `reasoningEffort` is omitted so each task retains its host default policy
 *   (`lowest` or `inherit`).
 *
 * @param {string} task
 * @param {{
 *   defaultProvider?: string,
 *   auxiliaryModel?: string,
 *   resolveDefaultModel?: () => string | { provider?: string, model: string } | null | undefined,
 * }} [config]
 * @returns {() => { model: { provider: string, model: string } | 'primary' }}
 */
export function createAuxiliaryTaskPreferenceReader(task, config = {}) {
  const provider = typeof config?.defaultProvider === 'string' && config.defaultProvider.trim()
    ? config.defaultProvider.trim()
    : 'enterprise';
  const model = typeof config?.auxiliaryModel === 'string' ? config.auxiliaryModel.trim() : '';
  const primary = Object.freeze({ model: 'primary' });
  if (!FIXED_AUXILIARY_TASK_SET.has(task)) {
    return () => primary;
  }
  if (model) {
    const fixed = Object.freeze({ model: Object.freeze({ provider, model }) });
    return () => fixed;
  }
  const resolveDefaultModel = typeof config?.resolveDefaultModel === 'function'
    ? config.resolveDefaultModel
    : null;
  if (!resolveDefaultModel) {
    return () => primary;
  }
  return () => {
    try {
      return normalizeResolvedModel(resolveDefaultModel(), provider) ?? primary;
    } catch {
      return primary;
    }
  };
}

/**
 * Register enterprise preferences for all four built-in auxiliary tasks onto an
 * `AuxiliaryModel` service instance, rolling back partial registrations if any
 * task conflicts.
 *
 * @param {{ registerPreference: (task: string, read: () => { model: { provider: string, model: string } | 'primary' }) => () => void }} auxiliaryModel
 * @param {{
 *   defaultProvider?: string,
 *   auxiliaryModel?: string,
 *   resolveDefaultModel?: () => string | { provider?: string, model: string } | null | undefined,
 * }} [config]
 * @returns {() => void}
 */
export function registerAuxiliaryModelPreferences(auxiliaryModel, config = {}) {
  if (typeof auxiliaryModel?.registerPreference !== 'function') {
    throw new TypeError('auxiliaryModel.registerPreference must be a function');
  }
  const disposers = [];
  try {
    for (const task of AUXILIARY_MODEL_TASKS) {
      const dispose = auxiliaryModel.registerPreference(task, createAuxiliaryTaskPreferenceReader(task, config));
      if (typeof dispose === 'function') disposers.push(dispose);
    }
  } catch (error) {
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose(); } catch { /* rollback best-effort */ }
    }
    throw error;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const dispose of disposers.splice(0).reverse()) {
      dispose();
    }
  };
}

/**
 * Dynamically bind `auxiliaryModel` on a Cordis context and attach enterprise
 * task preferences for the plugin's lifetime.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{
 *   defaultProvider?: string,
 *   auxiliaryModel?: string,
 *   resolveDefaultModel?: () => string | { provider?: string, model: string } | null | undefined,
 * }} [config]
 * @returns {() => void}
 */
export function bindAuxiliaryModelPreferences(ctx, config = {}) {
  if (typeof ctx?.inject !== 'function') return () => {};
  let releasePreferences;
  let tornDown = false;
  const offInject = ctx.inject(['auxiliaryModel'], (host) => {
    if (tornDown || !host?.auxiliaryModel) return undefined;
    const release = registerAuxiliaryModelPreferences(host.auxiliaryModel, config);
    releasePreferences = release;
    const cleanup = () => {
      if (releasePreferences === release) releasePreferences = undefined;
      release();
    };
    if (typeof host.effect === 'function') {
      host.effect(() => cleanup, 'forge-iam-auxiliary-model');
    }
    return cleanup;
  });
  return () => {
    if (tornDown) return;
    tornDown = true;
    const current = releasePreferences;
    releasePreferences = undefined;
    current?.();
    if (typeof offInject === 'function') offInject();
    else offInject?.dispose?.();
  };
}
