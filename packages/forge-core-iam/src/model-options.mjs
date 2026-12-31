import { IamError, IAM_GATEWAY_URL_INVALID_MESSAGE } from './errors.mjs';
import { hasQueryOrFragment, parseHttpUrl } from './http-url.mjs';

export const NO_RETRY_POLICY = Object.freeze({
  mode: 'normal',
  maxRetries: 0,
  retryableCodes: Object.freeze([]),
  initialDelayMs: 500,
  maxDelayMs: 10000,
  jitterRatio: 0.1,
});

export const THINKING_LEVELS = Object.freeze(['off', 'low', 'medium', 'high', 'xhigh', 'max']);
export const REASONING_EFFORT_LEVELS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
// The standalone client.js bundle mirrors these fallbacks. Its rendering tests guard parity.
export const DEFAULT_CONTEXT_WINDOW = 256000;
export const MAX_USER_CONTEXT_WINDOW = 256000;
export const DEFAULT_MAX_TOKENS = 32000;
// DSH 0.4 compaction-basic budget mirror. Note: `summaryMaxTokens` is the
// compaction summary output cap (12,000), distinct from a model's per-turn `maxTokens`.
export const DEFAULT_COMPACTION_BUDGET = Object.freeze({
  headroomTokens: 32768,
  thresholdRatio: 0.9,
  retainTail: false,
  quoteRatio: 0.16,
  quoteTokens: 32768,
  summaryMaxTokens: 12000,
  minSummaryTokens: 12000,
});
export const MIN_CONTEXT_WINDOW = DEFAULT_COMPACTION_BUDGET.headroomTokens + 1;
export const MAX_MODEL_ID_LENGTH = 200;
export const MAX_MANUAL_MODELS = 100;

export function minContextWindowFor(compactionBudget = DEFAULT_COMPACTION_BUDGET) {
  const headroom = Number.isFinite(compactionBudget?.headroomTokens) && compactionBudget.headroomTokens >= 0
    ? compactionBudget.headroomTokens
    : DEFAULT_COMPACTION_BUDGET.headroomTokens;
  return Math.floor(headroom) + 1;
}

/** A catalogue identifier is opaque apart from its length; do not narrow the charset. */
export const isModelId = value => typeof value === 'string'
  && value.length > 0 && value.length <= MAX_MODEL_ID_LENGTH;

const CAPACITY_PATTERN = /^(\d+(?:\.\d+)?)([km])?$/i;
const CAPACITY_SCALE = { k: 1000, m: 1000000 };

/**
 * Validate an OpenAI-compatible root. The path is kept as the operator entered
 * it: a gateway that serves under `/v1` must be given `/v1`, and nothing is
 * appended. HTTP and HTTPS are accepted for any host.
 */
export function normalizeGatewayBaseURL(input) {
  const url = parseHttpUrl(input);
  if (!url || url.username || url.password || hasQueryOrFragment(url)) {
    throw new IamError('IAM_GATEWAY_URL_INVALID', IAM_GATEWAY_URL_INVALID_MESSAGE);
  }
  url.pathname = url.pathname.replace(/\/+$/u, '');
  return url.href.replace(/\/$/u, '');
}

export function validateManagedModels(input) {
  if (input === undefined || input === null) return { value: null };
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => key !== 'baseURL')) {
    return { issues: [{ path: ['managedModels'], message: 'managedModels must contain only baseURL' }] };
  }
  const address = input.baseURL;
  if (address === undefined || address === null || address === '') {
    return { issues: [{ path: ['managedModels', 'baseURL'], message: 'managedModels.baseURL is required' }] };
  }
  try {
    return { value: { baseURL: normalizeGatewayBaseURL(address) } };
  } catch (error) {
    if (!(error instanceof IamError) || error.code !== 'IAM_GATEWAY_URL_INVALID') throw error;
    return { issues: [{ path: ['managedModels', 'baseURL'], message: 'managedModels.baseURL must be an absolute HTTP or HTTPS URL without credentials, query or fragment' }] };
  }
}

/**
 * Which model to enable when this person has never chosen one.
 *
 * The admin-configured `defaultModel` wins while the gateway still advertises
 * it; otherwise the first catalogue entry is taken. The catalogue is sorted, so
 * "first" is stable across refreshes instead of depending on response order.
 */
export function pickDefaultModel(models, preferred, selectable = () => true) {
  if (!Array.isArray(models)) return undefined;
  // A model the host cannot stream or whose context window is below the 0.4
  // compaction minimum must not become the first-run default.
  const ids = models
    .filter(item => item && typeof item.id === 'string' && item.id.length > 0 && selectable(item.id))
    .map(item => item.id);
  if (ids.length === 0) return undefined;
  const wanted = typeof preferred === 'string' ? preferred.trim() : '';
  if (wanted && ids.includes(wanted)) return wanted;
  return ids[0];
}

/** Parse numeric capacity with optional K / M suffix. */
export function parseCapacity(text) {
  if (typeof text === 'number') {
    if (!Number.isFinite(text) || text <= 0) return undefined;
    const rounded = Math.round(text);
    return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : undefined;
  }
  if (typeof text !== 'string') return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const match = CAPACITY_PATTERN.exec(trimmed);
  if (!match) return undefined;
  const suffix = match[2]?.toLowerCase();
  if (!suffix && match[1].includes('.')) return undefined;
  const scale = suffix === 'k' || suffix === 'm' ? CAPACITY_SCALE[suffix] : 1;
  const scaled = Number(match[1]) * scale;
  if (!Number.isFinite(scaled) || scaled <= 0) return undefined;
  const rounded = Math.round(scaled);
  return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : undefined;
}

/** Format numeric capacity to compact K / M representation. */
export function formatCapacity(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '';
  if (value % CAPACITY_SCALE.m === 0) return `${value / CAPACITY_SCALE.m}M`;
  if (value % CAPACITY_SCALE.k === 0) return `${value / CAPACITY_SCALE.k}K`;
  return String(value);
}

const isBlankCapacity = raw => raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');

// Bounds apply to explicit user overrides. Restoring an old selection and
// validating a new submission share the same capacity parsing rules.
export function contextWindowIssue(raw, limit = MAX_USER_CONTEXT_WINDOW, minLimit = MIN_CONTEXT_WINDOW) {
  if (isBlankCapacity(raw)) return null;
  if (typeof raw === 'number' && (!Number.isSafeInteger(raw) || raw <= 0)) return 'invalid';
  const parsed = parseCapacity(raw);
  if (parsed === undefined || !Number.isSafeInteger(parsed) || parsed <= 0) return 'invalid';
  if (parsed < minLimit) return 'below_min';
  return parsed > limit ? 'exceeds_max' : null;
}

export function maxTokensIssue(raw) {
  if (isBlankCapacity(raw)) return null;
  if (typeof raw === 'number' && (!Number.isSafeInteger(raw) || raw <= 0)) return 'invalid';
  const parsed = parseCapacity(raw);
  return parsed === undefined || !Number.isSafeInteger(parsed) || parsed <= 0 ? 'invalid' : null;
}

/**
 * Evaluate DSH 0.4 `@deepseek-ai/dsh-compaction-basic` solvability for an effective (W, O) pair.
 * Under the enterprise `retainTail: false` policy:
 *   thresholdTokens = floor(min(W * thresholdRatio, W - headroomTokens))
 *   roomTokens = W - thresholdTokens
 *   summaryCapTokens = min(summaryMaxTokens, floor(roomTokens - min(32768, roomTokens / 4)))
 *   solvable = W > headroomTokens && summaryCapTokens >= minSummaryTokens
 *
 * The model's per-turn output limit `maxTokens` (O) is preserved on the return
 * record for display parity and does not constrain compaction solvability.
 */
export function computeCompactionBudget(contextWindow, maxTokens, compactionBudget = DEFAULT_COMPACTION_BUDGET) {
  const headroomTokens = Number.isFinite(compactionBudget?.headroomTokens) && compactionBudget.headroomTokens >= 0
    ? compactionBudget.headroomTokens : DEFAULT_COMPACTION_BUDGET.headroomTokens;
  const thresholdRatio = Number.isFinite(compactionBudget?.thresholdRatio) && compactionBudget.thresholdRatio > 0 && compactionBudget.thresholdRatio <= 1
    ? compactionBudget.thresholdRatio : DEFAULT_COMPACTION_BUDGET.thresholdRatio;
  const retainTail = typeof compactionBudget?.retainTail === 'boolean'
    ? compactionBudget.retainTail : DEFAULT_COMPACTION_BUDGET.retainTail;
  const quoteRatio = Number.isFinite(compactionBudget?.quoteRatio) && compactionBudget.quoteRatio >= 0 && compactionBudget.quoteRatio <= 1
    ? compactionBudget.quoteRatio : DEFAULT_COMPACTION_BUDGET.quoteRatio;
  const quoteTokens = Number.isFinite(compactionBudget?.quoteTokens) && compactionBudget.quoteTokens >= 0
    ? compactionBudget.quoteTokens : DEFAULT_COMPACTION_BUDGET.quoteTokens;
  const summaryMaxTokens = Number.isFinite(compactionBudget?.summaryMaxTokens) && compactionBudget.summaryMaxTokens > 0
    ? compactionBudget.summaryMaxTokens : DEFAULT_COMPACTION_BUDGET.summaryMaxTokens;
  const minSummaryTokens = Number.isFinite(compactionBudget?.minSummaryTokens) && compactionBudget.minSummaryTokens > 0
    ? compactionBudget.minSummaryTokens : Math.min(16384, summaryMaxTokens);
  const hasWindow = Number.isFinite(contextWindow);
  const validWindow = hasWindow && contextWindow > headroomTokens;
  const thresholdTokens = hasWindow
    ? Math.floor(Math.min(contextWindow * thresholdRatio, contextWindow - headroomTokens))
    : 0;
  const roomTokens = hasWindow ? contextWindow - thresholdTokens : 0;
  const summaryCapTokens = validWindow
    ? Math.max(0, Math.min(summaryMaxTokens, Math.floor(roomTokens - Math.min(32768, roomTokens / 4))))
    : 0;
  const solvable = validWindow && summaryCapTokens >= minSummaryTokens;
  return {
    contextWindow,
    maxTokens,
    headroomTokens,
    thresholdRatio,
    retainTail,
    quoteRatio,
    quoteTokens,
    summaryMaxTokens,
    minSummaryTokens,
    thresholdTokens,
    roomTokens,
    summaryCapTokens,
    solvable,
  };
}

export function defaultMaxTokensForContext(contextWindow) {
  return Math.max(1, Math.min(DEFAULT_MAX_TOKENS, contextWindow - 1));
}

function modelLabel(id, opt, model) {
  const name = (typeof opt?.name === 'string' && opt.name.trim()) || (typeof model?.name === 'string' && model.name.trim());
  return name && name !== id ? `${name}（${id}）` : id;
}

function baseCapacities(model, maxContextWindow = MAX_USER_CONTEXT_WINDOW) {
  const hasGatewayContext = model && Object.hasOwn(model, 'gatewayContextWindow');
  const hasGatewayMaxTokens = model && Object.hasOwn(model, 'gatewayMaxTokens');
  const fallbackContext = Math.min(DEFAULT_CONTEXT_WINDOW, maxContextWindow);
  const contextWindow = (hasGatewayContext ? model.gatewayContextWindow : model?.contextWindow) ?? fallbackContext;
  const maxTokens = (hasGatewayMaxTokens ? model.gatewayMaxTokens : model?.maxTokens) ?? defaultMaxTokensForContext(contextWindow);
  return { contextWindow, maxTokens };
}

/**
 * Restore one saved model override under DSH 0.4 rules:
 * 1. Drop unparseable/non-positive single fields and drop contextWindow overrides
 *    below `MIN_CONTEXT_WINDOW` (falling back to the model's catalogue value).
 * 2. Clamp `exceeds_max` contextWindow overrides to `maxContextWindow` when that
 *    ceiling itself meets `MIN_CONTEXT_WINDOW`; otherwise drop the override.
 * 3. `maxTokens` is validated as a positive safe integer only and is never clamped
 *    against compaction budget.
 */
export function restoreModelOption(opt, {
  maxContextWindow = MAX_USER_CONTEXT_WINDOW,
  compactionBudget = DEFAULT_COMPACTION_BUDGET,
} = {}) {
  const fields = opt && typeof opt === 'object' && !Array.isArray(opt) ? { ...opt } : {};
  const minContextWindow = minContextWindowFor(compactionBudget);
  const ctxIssue = contextWindowIssue(fields.contextWindow, maxContextWindow, minContextWindow);
  if (ctxIssue === 'invalid' || ctxIssue === 'below_min') {
    delete fields.contextWindow;
  } else if (ctxIssue === 'exceeds_max') {
    if (maxContextWindow >= minContextWindow) {
      fields.contextWindow = formatCapacity(maxContextWindow) || String(maxContextWindow);
    } else {
      delete fields.contextWindow;
    }
  }
  if (maxTokensIssue(fields.maxTokens)) delete fields.maxTokens;
  if (!isBlankCapacity(fields.contextWindow)) {
    const parsedW = parseCapacity(fields.contextWindow);
    const parsedO = !isBlankCapacity(fields.maxTokens) ? parseCapacity(fields.maxTokens) : DEFAULT_MAX_TOKENS;
    if (!computeCompactionBudget(parsedW, parsedO, compactionBudget).solvable) {
      delete fields.contextWindow;
    }
  }
  return fields;
}

/**
 * Determine whether a restored model entry remains solvable once the catalogue
 * entry (if any) is known. When the catalogue has not arrived yet (`model` is
 * undefined), defer rejection so valid selections survive cold start.
 */
export function isRestoredModelSolvable(fields, {
  maxContextWindow = MAX_USER_CONTEXT_WINDOW,
  model,
  compactionBudget = DEFAULT_COMPACTION_BUDGET,
} = {}) {
  if (!model) {
    if (isBlankCapacity(fields?.contextWindow)) return true;
    const parsedW = parseCapacity(fields.contextWindow);
    return parsedW !== undefined && computeCompactionBudget(parsedW, DEFAULT_MAX_TOKENS, compactionBudget).solvable;
  }
  const defaults = baseCapacities(model, maxContextWindow);
  const effectiveW = !isBlankCapacity(fields?.contextWindow) ? parseCapacity(fields.contextWindow) : defaults.contextWindow;
  const effectiveO = !isBlankCapacity(fields?.maxTokens) ? parseCapacity(fields.maxTokens) : defaults.maxTokens;
  return computeCompactionBudget(effectiveW, effectiveO, compactionBudget).solvable;
}

/**
 * Validate user-supplied model options against system-configured limits and
 * DSH 0.4 compaction solvability (`MIN_CONTEXT_WINDOW` and summary output room).
 */
export function validateModelOptions(options, {
  maxContextWindow = MAX_USER_CONTEXT_WINDOW,
  models,
  compactionBudget = DEFAULT_COMPACTION_BUDGET,
} = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return { ok: true };
  const maxStr = formatCapacity(maxContextWindow) || String(maxContextWindow);
  const minContextWindow = minContextWindowFor(compactionBudget);
  const minStr = String(minContextWindow);
  const headroom = minContextWindow - 1;
  const hasModelsCatalog = Array.isArray(models);
  const baseById = new Map((hasModelsCatalog ? models : []).filter(m => m && typeof m.id === 'string').map(m => [m.id, m]));
  for (const [id, opt] of Object.entries(options)) {
    if (!opt || typeof opt !== 'object' || Array.isArray(opt)) continue;
    const base = baseById.get(id);
    const label = modelLabel(id, opt, base);
    const contextReason = contextWindowIssue(opt.contextWindow, maxContextWindow, minContextWindow);
    if (contextReason === 'invalid') {
      return {
        ok: false,
        modelId: id,
        field: 'contextWindow',
        reason: contextReason,
        message: `${label} 的上下文窗口格式无效，请输入合法容量值（如 64K、128K、${maxStr}）。`,
      };
    }
    if (contextReason === 'below_min') {
      return {
        ok: false,
        modelId: id,
        field: 'contextWindow',
        reason: contextReason,
        minContextWindow,
        headroomTokens: headroom,
        message: `${label} 的上下文窗口不能小于 ${minStr}（需大于压缩预留空间 ${headroom}），请调整后再保存。`,
      };
    }
    if (contextReason === 'exceeds_max') {
      return {
        ok: false,
        modelId: id,
        field: 'contextWindow',
        reason: contextReason,
        maxContextWindow,
        message: `${label} 的上下文窗口不能大于 ${maxStr}，请调整后再保存。`,
      };
    }
    const maxTokensReason = maxTokensIssue(opt.maxTokens);
    if (maxTokensReason === 'invalid') {
      return {
        ok: false,
        modelId: id,
        field: 'maxTokens',
        reason: maxTokensReason,
        message: `${label} 的单次最大输出格式无效，请输入正整数或 K/M（如 16K、32K、64K）。`,
      };
    }
    const hasContextOverride = !isBlankCapacity(opt.contextWindow);
    const hasMaxTokensOverride = !isBlankCapacity(opt.maxTokens);
    const canEvaluateCompaction = !hasModelsCatalog || Boolean(base) || hasContextOverride;
    if (canEvaluateCompaction) {
      const defaults = baseCapacities(base, maxContextWindow);
      const effectiveW = hasContextOverride ? parseCapacity(opt.contextWindow) : defaults.contextWindow;
      const effectiveO = hasMaxTokensOverride ? parseCapacity(opt.maxTokens) : defaults.maxTokens;
      const result = computeCompactionBudget(effectiveW, effectiveO, compactionBudget);
      if (!result.solvable) {
        const wStr = formatCapacity(effectiveW) || String(effectiveW);
        return {
          ok: false,
          modelId: id,
          field: 'contextWindow',
          reason: 'compaction_budget',
          contextWindow: effectiveW,
          maxTokens: effectiveO,
          headroomTokens: result.headroomTokens,
          minContextWindow,
          summaryCapTokens: result.summaryCapTokens,
          minSummaryTokens: result.minSummaryTokens,
          message: `${label} 的生效上下文窗口（${wStr}）不满足压缩预算要求（最低需 ${minStr}，且摘要空间不低于 ${result.minSummaryTokens}），不可启用或保存。`,
        };
      }
    }
  }
  return { ok: true };
}

/**
 * Build a contiguous reasoningEfforts map from lower and upper bounds
 * across ['off', 'low', 'medium', 'high', 'xhigh', 'max'].
 * Automatically normalizes reversed bounds so lower <= upper always holds.
 */
export function buildReasoningEffortRange(lowerBound, upperBound = lowerBound) {
  const normLower = typeof lowerBound === 'string' ? lowerBound.trim().toLowerCase() : '';
  const normUpper = typeof upperBound === 'string' ? upperBound.trim().toLowerCase() : normLower;
  const startIdx = THINKING_LEVELS.indexOf(normLower);
  const endIdx = THINKING_LEVELS.indexOf(normUpper);
  if (startIdx < 0 && endIdx < 0) return undefined;
  const resolvedStart = startIdx >= 0 ? startIdx : endIdx;
  const resolvedEnd = endIdx >= 0 ? endIdx : startIdx;
  const minIdx = Math.min(resolvedStart, resolvedEnd);
  const maxIdx = Math.max(resolvedStart, resolvedEnd);
  if (maxIdx === 0) return undefined;
  const result = { off: minIdx === 0 ? 'off' : null };
  for (let i = Math.max(1, minIdx); i <= maxIdx; i += 1) {
    const level = THINKING_LEVELS[i];
    result[level] = level;
  }
  return result;
}

/**
 * Resolve either a { lower, upper } / { min, max } shorthand or an explicit level map
 * without mistaking the 'max' thinking-level key in a level map for an upper bound.
 */
function resolveReasoningEffortSource(reasoningEfforts) {
  const hasLowerUpper = typeof reasoningEfforts.lower === 'string' || typeof reasoningEfforts.upper === 'string';
  const hasMin = typeof reasoningEfforts.min === 'string';
  const hasOtherLevelKey = THINKING_LEVELS.some(level => level !== 'max' && Object.hasOwn(reasoningEfforts, level));
  const isBareMaxBound = !hasOtherLevelKey
    && typeof reasoningEfforts.max === 'string'
    && reasoningEfforts.max.trim().toLowerCase() !== 'max';
  if (hasLowerUpper || hasMin || isBareMaxBound) {
    const boundLower = reasoningEfforts.lower ?? reasoningEfforts.min;
    const boundUpper = reasoningEfforts.upper ?? reasoningEfforts.max;
    return buildReasoningEffortRange(boundLower, boundUpper) ?? {};
  }
  return reasoningEfforts;
}

/**
 * Inspect a reasoningEfforts configuration and return its active lower/upper bounds.
 */
export function getReasoningEffortBounds(reasoningEfforts) {
  if (!reasoningEfforts || typeof reasoningEfforts !== 'object' || Array.isArray(reasoningEfforts)) {
    return { enabled: false, lower: 'off', upper: 'off', levels: [] };
  }
  const source = resolveReasoningEffortSource(reasoningEfforts);
  const activeLevels = REASONING_EFFORT_LEVELS.filter(level => {
    const val = source[level];
    return typeof val === 'string' && val.trim().length > 0;
  });
  if (activeLevels.length === 0) {
    return { enabled: false, lower: 'off', upper: 'off', levels: [] };
  }
  const hasOff = typeof source.off === 'string' && source.off.trim().length > 0;
  const levels = hasOff ? ['off', ...activeLevels] : activeLevels;
  return {
    enabled: true,
    lower: levels[0],
    upper: levels[levels.length - 1],
    levels,
  };
}

/** Build pi-ai thinkingLevelMap where disabled levels are explicitly null. */
export function buildThinkingLevelMap(reasoningEfforts) {
  if (!reasoningEfforts || typeof reasoningEfforts !== 'object' || Array.isArray(reasoningEfforts)) return undefined;
  const normalizedEfforts = resolveReasoningEffortSource(reasoningEfforts);
  const map = { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null };
  let hasEnabled = false;
  for (const level of THINKING_LEVELS) {
    const val = normalizedEfforts[level];
    // "off" has no OpenAI-compatible wire value: a request means it by omitting
    // reasoning_effort, and pi-ai forwards thinkingLevelMap.off whenever no level is
    // named, so a string here would send `reasoning_effort: "off"` and draw a 400.
    if (level !== 'off' && typeof val === 'string' && val.trim()) {
      map[level] = val.trim();
      hasEnabled = true;
    } else {
      map[level] = null;
    }
  }
  return hasEnabled ? map : undefined;
}

/**
 * Overlay fine-grained user options onto discovered gateway models. Undeclared
 * capacities use DSH defaults capped by the enterprise context window ceiling,
 * so manual routes cannot claim a window larger than the SSOT allows.
 */
export function applyModelOptions(rawModels, options = {}, maxContextWindow = MAX_USER_CONTEXT_WINDOW) {
  if (!Array.isArray(rawModels)) return [];
  const contextCeiling = Number.isSafeInteger(maxContextWindow) && maxContextWindow > 0
    ? maxContextWindow : MAX_USER_CONTEXT_WINDOW;
  return rawModels.map(item => {
    const opt = options?.[item.id] || {};
    const parsedContext = parseCapacity(opt.contextWindow);
    const parsedMaxTokens = parseCapacity(opt.maxTokens);
    const contextWindow = parsedContext ?? item.contextWindow ?? Math.min(DEFAULT_CONTEXT_WINDOW, contextCeiling);
    const maxTokens = parsedMaxTokens ?? item.maxTokens ?? defaultMaxTokensForContext(contextWindow);
    const name = typeof opt.name === 'string' && opt.name.trim() ? opt.name.trim() : (item.name || item.id);
    const input = Array.isArray(opt.inputModalities) && opt.inputModalities.length > 0
      ? opt.inputModalities.filter(m => m === 'text' || m === 'image')
      : (Array.isArray(opt.input) && opt.input.length > 0 ? opt.input.filter(m => m === 'text' || m === 'image') : (item.input ?? ['text']));
    const inputModalities = input.length > 0 ? input : ['text'];
    const hasExplicitEfforts = Boolean(opt.reasoningEfforts && typeof opt.reasoningEfforts === 'object' && !Array.isArray(opt.reasoningEfforts));
    const rawEfforts = hasExplicitEfforts
      ? opt.reasoningEfforts : (item.reasoningEfforts ?? buildReasoningEffortRange('off', 'high'));
    const thinkingLevelMap = buildThinkingLevelMap(rawEfforts);
    const normalizedEfforts = thinkingLevelMap
      ? ((typeof (rawEfforts?.lower ?? rawEfforts?.min) === 'string' || typeof (rawEfforts?.upper ?? rawEfforts?.max) === 'string')
        ? buildReasoningEffortRange(rawEfforts.lower ?? rawEfforts.min, rawEfforts.upper ?? rawEfforts.max)
        : rawEfforts)
      : null;
    const reasoningEfforts = normalizedEfforts;
    const reasoning = Boolean(thinkingLevelMap || (!hasExplicitEfforts && (opt.reasoning || item.reasoning)));
    return {
      ...item,
      id: item.id,
      name,
      contextWindow,
      maxTokens,
      input: inputModalities,
      inputModalities,
      reasoning,
      reasoningEfforts,
      ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    };
  });
}

/**
 * Merge gateway-discovered models with user-declared manual models without
 * mutating inputs. Gateway entries always win on id and carry `source: 'gateway'`;
 * A matching manual declaration is retained as `hasManualEntry` so it can be
 * removed without changing the gateway source; manual-only entries follow in
 * declaration order with `source: 'manual'`.
 */
export function mergeAvailableModels(catalog, manual) {
  const catalogList = Array.isArray(catalog) ? catalog : [];
  const manualList = Array.isArray(manual) ? manual : [];
  const manualIds = new Set(manualList.map(entry => typeof entry === 'string' ? entry : entry?.id).filter(isModelId));
  const merged = [];
  const seen = new Set();

  for (const item of catalogList) {
    const id = item?.id;
    // Same boundary as the selection store and the manual-add path: an id that
    // `isModelId` rejects must never reach the enabled set or the adapter.
    if (!isModelId(id) || seen.has(id)) continue;
    seen.add(id);
    const gatewayItem = { ...item, source: 'gateway' };
    // The presence marker comes only from the saved manual list, never the
    // gateway's metadata.
    delete gatewayItem.hasManualEntry;
    if (manualIds.has(id)) gatewayItem.hasManualEntry = true;
    merged.push(gatewayItem);
  }

  for (const entry of manualList) {
    const id = typeof entry === 'string' ? entry : entry?.id;
    if (!isModelId(id) || seen.has(id)) continue;
    seen.add(id);
    merged.push({
      id,
      name: id,
      source: 'manual',
      ...(typeof entry?.addedAt === 'string' ? { addedAt: entry.addedAt } : {}),
    });
  }

  return merged;
}
