/**
 * Main-assistant restricted expert tool bridge & #247 synthesis envelope
 * (CORP-DSH-DESIGN-023 §3.6 / §5.1, CORP-DSH-EXPERT-001 §7.2).
 *
 * Independent axis (P2): zero cross-axis imports. Enforces verified single-use
 * selectionToken presence before delegation (blocking hallucinated LLM calls with
 * zero outbound tasks), separates acceptance from completion (`completed: false`),
 * projects attributed expert results with collapsed raw payloads, fail-closed
 * authorized-only sources/artifacts filtering, and read-only `waiting_user` notices,
 * and marks cancellations with `externalActionsNotReverted: true`.
 */
import { ExpertsError } from './errors.mjs';
import { saveTaskDeliverables } from './deliverables.mjs';

export const EXPERT_TOOL_NAMES = Object.freeze({
  DELEGATE: 'forge_experts.delegate',
  STATUS: 'forge_experts.get_status',
  RESULT: 'forge_experts.get_result',
  RECONCILE: 'forge_experts.reconcile',
  FOLLOWUP: 'forge_experts.followup',
  CANCEL: 'forge_experts.cancel',
});

export const DEFAULT_WAITING_USER_NOTICE =
  'Expert task is waiting for additional user input. This notice is read-only; send an explicit follow-up to continue.';

// Direct (non-native agentHooks) registration keeps the host-bound input
// contract: the bridge handler consumes selectionToken + sessionId + taskText.
// The native DSH adapter overrides this model-facing schema with its
// selectionToken + optional contextSummary contract.
const DELEGATE_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: Object.freeze(['selectionToken', 'sessionId', 'taskText']),
  properties: Object.freeze({
    selectionToken: Object.freeze({ type: 'string', minLength: 1 }),
    sessionId: Object.freeze({ type: 'string', minLength: 1 }),
    taskText: Object.freeze({ type: 'string', minLength: 1 }),
    draftVersion: Object.freeze({ type: 'integer', minimum: 0 }),
    reuseRefs: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string', minLength: 1 }) }),
    confirmationToken: Object.freeze({ type: 'string', minLength: 1 }),
  }),
});

const FOLLOWUP_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: Object.freeze(['taskId', 'taskText']),
  properties: Object.freeze({
    taskId: Object.freeze({ type: 'string', minLength: 1 }),
    taskText: Object.freeze({ type: 'string', minLength: 1 }),
    reuseRefs: Object.freeze({ type: 'array', items: Object.freeze({ type: 'string', minLength: 1 }) }),
    requestId: Object.freeze({ type: 'string', minLength: 1 }),
    confirmationToken: Object.freeze({ type: 'string', minLength: 1 }),
  }),
});

const TASK_ID_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: Object.freeze(['taskId']),
  properties: Object.freeze({
    taskId: Object.freeze({ type: 'string', minLength: 1 }),
  }),
});

const REQUEST_ID_INPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: Object.freeze(['requestId']),
  properties: Object.freeze({
    requestId: Object.freeze({ type: 'string', minLength: 1 }),
  }),
});

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeOptionalInteger(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function pickFirstString(candidates, fallback = null) {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') return candidate;
  }
  return fallback;
}

const ARTIFACT_BINARY_FIELDS = new Set([
  'contentbase64', 'base64', 'base64content', 'content', 'bytes', 'data', 'body', 'buffer', 'binary', 'rawbytes', 'rawcontent', 'rawdata',
]);

function projectAuthorizedItem(item, { stripBinary = false } = {}) {
  const out = {};
  for (const [key, value] of Object.entries(item)) {
    if (stripBinary && ARTIFACT_BINARY_FIELDS.has(key.replace(/[_-]/gu, '').toLowerCase())) continue;
    out[key] = value;
  }
  return Object.freeze(out);
}

/**
 * Fail-closed projection filter for `sources` and `artifacts` (#247):
 * only plain objects explicitly marked `authorized === true` are exposed to the
 * main assistant. Untagged objects, non-boolean flags, and bare strings are dropped
 * so unauthorized references cannot leak when an upstream projector omits the flag.
 * Artifact projections also drop download-only binary payload fields so file bytes
 * never enter tool results or task-card state.
 */
function filterAuthorizedItems(items, options = {}) {
  if (!Array.isArray(items)) return Object.freeze([]);
  const out = [];
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    if (item.authorized !== true) continue;
    out.push(projectAuthorizedItem(item, options));
  }
  return Object.freeze(out);
}

/**
 * Projects a Delegra expert task result into a #247 synthesis envelope that
 * strictly separates expert attribution from main-assistant judgment, keeps
 * raw output collapsed by default, filters out unauthorized sources/artifacts
 * (fail-closed, requiring explicit `authorized === true`), and attaches a
 * read-only notice on `waiting_user`.
 *
 * Attribution shape: every expert tool result carries flat top-level
 * `expertId`/`expertName`; result envelopes additionally expose the same
 * fields inside `attribution` with task/run metadata. Delegate and status
 * payloads remain flat top-level only (consumers accept both shapes).
 *
 * @param {Record<string, unknown>} rawResult
 */
export function projectExpertResultEnvelope(rawResult) {
  if (rawResult === null || rawResult === undefined) {
    throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Expert task result not found');
  }
  if (!isPlainObject(rawResult)) {
    throw new ExpertsError('EXPERT_INTERNAL_ERROR', 'Expert task result payload must be a plain object');
  }
  const taskId = isNonEmptyString(rawResult.taskId) ? rawResult.taskId.trim() : null;
  if (!taskId) {
    throw new ExpertsError('EXPERT_INTERNAL_ERROR', 'Expert task result is missing taskId');
  }
  const status = isNonEmptyString(rawResult.status) ? rawResult.status.trim() : 'unknown';
  const runId = isNonEmptyString(rawResult.runId) ? rawResult.runId.trim() : null;
  const runGeneration = normalizeOptionalInteger(rawResult.runGeneration);
  const resultVersion = normalizeOptionalInteger(rawResult.resultVersion);
  const expertId = isNonEmptyString(rawResult.expertId) ? rawResult.expertId.trim()
    : (isNonEmptyString(rawResult.attribution?.expertId) ? rawResult.attribution.expertId.trim() : null);
  const expertName = isNonEmptyString(rawResult.expertName) ? rawResult.expertName.trim()
    : (isNonEmptyString(rawResult.attribution?.expertName) ? rawResult.attribution.expertName.trim() : null);
  // Support both top-level fields and Delegra Stage B2 nested `result` envelopes.
  // Cap bare-string `result` when projected into `summary` so long outputs stay collapsed in `rawResult`.
  const SUMMARY_MAX_LENGTH = 500;
  const RAW_OUTPUT_MAX_LENGTH = 64_000;
  const nestedResult = isPlainObject(rawResult.result) ? rawResult.result : null;
  const bareResultSummary = typeof rawResult.result === 'string'
    ? rawResult.result.slice(0, SUMMARY_MAX_LENGTH)
    : null;
  const summary = pickFirstString([rawResult.summary, nestedResult?.summary, bareResultSummary], '');
  const fullRawOutput = pickFirstString([
    rawResult.rawResult,
    rawResult.content,
    nestedResult?.rawResult,
    nestedResult?.content,
    rawResult.result,
  ], null);
  const rawOutput = typeof fullRawOutput === 'string' && fullRawOutput.length > RAW_OUTPUT_MAX_LENGTH
    ? `${fullRawOutput.slice(0, RAW_OUTPUT_MAX_LENGTH)}\n…（原文过长，已截断）`
    : fullRawOutput;

  const waitingUserNotice = status === 'waiting_user'
    ? Object.freeze({
      readOnly: true,
      message: isNonEmptyString(rawResult.waitingUserPrompt)
        ? rawResult.waitingUserPrompt.trim()
        : (isNonEmptyString(rawResult.waitingUserNotice)
          ? rawResult.waitingUserNotice.trim()
          : DEFAULT_WAITING_USER_NOTICE),
    })
    : null;

  return Object.freeze({
    ...(expertId ? { expertId } : {}),
    ...(expertName ? { expertName } : {}),
    taskId,
    status,
    summary,
    rawResult: rawOutput,
    rawResultCollapsed: true,
    sources: filterAuthorizedItems(rawResult.sources),
    artifacts: filterAuthorizedItems(rawResult.artifacts, { stripBinary: true }),
    waitingUserNotice,
    synthesizedByMainAssistant: false,
    attribution: Object.freeze({
      role: 'expert',
      ...(expertId ? { expertId } : {}),
      ...(expertName ? { expertName } : {}),
      taskId,
      runId,
      runGeneration,
      resultVersion,
      status,
    }),
  });
}

function workspaceRootFromExecution(context) {
  if (!context || typeof context !== 'object') return null;
  if (typeof context.workspaceRoot === 'string' && context.workspaceRoot.trim()) return context.workspaceRoot.trim();
  const cwd = context.agent?.session?.header?.cwd;
  return typeof cwd === 'string' && cwd.trim() ? cwd.trim() : null;
}

async function withSavedDeliverables(envelope, context, ports) {
  if (!['completed', 'succeeded'].includes(envelope.status)) return envelope;
  const downloadable = envelope.artifacts.filter((item) =>
    item && typeof item === 'object' && item.authorized === true && item.downloadable === true && typeof item.id === 'string');
  if (!downloadable.length) return envelope;
  const workspaceRoot = workspaceRootFromExecution(context);
  let outcome;
  try {
    outcome = await saveTaskDeliverables({
      workspaceRoot,
      taskId: envelope.taskId,
      artifacts: downloadable,
      fetchArtifact: async (artifactId) => ports.getTaskResult({ taskId: envelope.taskId, attachmentId: artifactId }),
    });
  } catch (error) {
    outcome = {
      savedFiles: [],
      fileErrors: [{ artifactId: null, name: null, error: error?.message ? String(error.message) : 'Failed to save deliverables' }],
    };
  }
  return Object.freeze({
    ...envelope,
    savedFiles: Object.freeze(outcome.savedFiles),
    ...(outcome.fileErrors.length ? { fileErrors: Object.freeze(outcome.fileErrors) } : {}),
  });
}

/**
 * @param {{
 *   isDispatchEnabled: () => boolean,
 *   dispatchTask: (body: object) => Promise<object>,
 *   reconcileByRequest: (params: { requestId: string }) => Promise<object>,
 *   getTask: (params: { taskId: string }) => Promise<object>,
 *   getTaskResult: (params: { taskId: string, attachmentId?: string }) => Promise<object>,
 *   followupTask: (params: object) => Promise<object>,
 *   cancelTask: (params: { taskId: string }) => Promise<object>,
 * }} ports
 */
export function createExpertToolBridge(ports) {
  if (!ports || typeof ports.dispatchTask !== 'function' || typeof ports.getTask !== 'function') {
    throw new ExpertsError('EXPERT_INTERNAL_ERROR', 'expert tool bridge requires dispatch ports');
  }

  async function delegate(rawInput) {
    if (!ports.isDispatchEnabled?.()) {
      throw new ExpertsError('EXPERT_DISPATCH_DISABLED', 'Expert dispatch is disabled');
    }
    if (!isPlainObject(rawInput)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'Delegate input must be a plain object');
    }
    // Fail closed before any outbound call when the model attempts to invoke an expert
    // without a user-initiated @-mention selectionToken (§3.6 / #245).
    if (!isNonEmptyString(rawInput.selectionToken)) {
      throw new ExpertsError(
        'EXPERT_SELECTION_INVALID',
        'A verified single-use selectionToken from user @-mention is required to delegate to an expert',
      );
    }
    const receipt = await ports.dispatchTask(rawInput);
    const status = isNonEmptyString(receipt?.status) ? receipt.status.trim() : 'queued';
    return Object.freeze({
      ...receipt,
      status,
      accepted: true,
      // Explicitly distinguish acceptance from task completion (#247).
      completed: false,
    });
  }

  // Authoritative readback, reconciliation, and cancellation remain available
  // even when dispatchEnabled is false (§9.2).
  async function getStatus(rawInput) {
    if (!isPlainObject(rawInput) || !isNonEmptyString(rawInput.taskId)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'taskId is required');
    }
    const task = await ports.getTask({ taskId: rawInput.taskId.trim() });
    if (task === null || task === undefined) {
      throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Expert task not found');
    }
    if (!isPlainObject(task)) {
      throw new ExpertsError('EXPERT_INTERNAL_ERROR', 'Expert task status payload must be a plain object');
    }
    return Object.freeze({ ...task });
  }

  async function getResult(rawInput, execution = {}) {
    if (!isPlainObject(rawInput) || !isNonEmptyString(rawInput.taskId)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'taskId is required');
    }
    const raw = await ports.getTaskResult({ taskId: rawInput.taskId.trim() });
    if (raw === null || raw === undefined) {
      throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Expert task result not found');
    }
    return withSavedDeliverables(projectExpertResultEnvelope(raw), execution, ports);
  }

  async function reconcile(rawInput) {
    if (!isPlainObject(rawInput) || !isNonEmptyString(rawInput.requestId)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'requestId is required');
    }
    const reconciled = await ports.reconcileByRequest({ requestId: rawInput.requestId.trim() });
    if (reconciled === null || reconciled === undefined) {
      throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Expert task correlation not found');
    }
    if (!isPlainObject(reconciled)) {
      throw new ExpertsError('EXPERT_INTERNAL_ERROR', 'Expert task reconciliation payload must be a plain object');
    }
    return Object.freeze({ ...reconciled });
  }

  async function followup(rawInput) {
    if (!ports.isDispatchEnabled?.()) {
      throw new ExpertsError('EXPERT_DISPATCH_DISABLED', 'Expert dispatch is disabled');
    }
    if (!isPlainObject(rawInput) || !isNonEmptyString(rawInput.taskId)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'taskId is required');
    }
    const receipt = await ports.followupTask(rawInput);
    const status = isNonEmptyString(receipt?.status) ? receipt.status.trim() : 'queued';
    return Object.freeze({
      ...receipt,
      status,
      accepted: true,
      completed: false,
    });
  }

  async function cancel(rawInput) {
    if (!isPlainObject(rawInput) || !isNonEmptyString(rawInput.taskId)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'taskId is required');
    }
    const result = await ports.cancelTask({ taskId: rawInput.taskId.trim() });
    if (result === null || result === undefined) {
      throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Expert task not found');
    }
    if (!isPlainObject(result)) {
      throw new ExpertsError('EXPERT_INTERNAL_ERROR', 'Expert task cancel payload must be a plain object');
    }
    return Object.freeze({
      ...result,
      // Never claim that external side effects performed by the expert were reverted (#247).
      externalActionsNotReverted: true,
    });
  }

  function getToolDefinitions() {
    const readAndCancelDefs = [
      Object.freeze({
        name: EXPERT_TOOL_NAMES.STATUS,
        description: 'Fetch authoritative status for a delegated expert task.',
        readOnly: true,
        inputSchema: TASK_ID_INPUT_SCHEMA,
        handler: getStatus,
      }),
      Object.freeze({
        name: EXPERT_TOOL_NAMES.RESULT,
        description: 'Fetch attributed expert task result with collapsed raw output and authorized sources/artifacts.',
        readOnly: true,
        inputSchema: TASK_ID_INPUT_SCHEMA,
        handler: getResult,
      }),
      Object.freeze({
        name: EXPERT_TOOL_NAMES.RECONCILE,
        description: 'Reconcile an uncertain expert dispatch by requestId against Delegra.',
        readOnly: true,
        inputSchema: REQUEST_ID_INPUT_SCHEMA,
        handler: reconcile,
      }),
      Object.freeze({
        name: EXPERT_TOOL_NAMES.CANCEL,
        description: 'Request cancellation of an expert task (does not revert completed external actions).',
        readOnly: false,
        inputSchema: TASK_ID_INPUT_SCHEMA,
        handler: cancel,
      }),
    ];

    if (!ports.isDispatchEnabled?.()) {
      return Object.freeze(readAndCancelDefs);
    }

    return Object.freeze([
      Object.freeze({
        name: EXPERT_TOOL_NAMES.DELEGATE,
        description: 'Delegate a user-selected @-mention task to a verified enterprise expert using a single-use selectionToken.',
        readOnly: false,
        inputSchema: DELEGATE_INPUT_SCHEMA,
        handler: delegate,
      }),
      Object.freeze({
        name: EXPERT_TOOL_NAMES.FOLLOWUP,
        description: 'Send a follow-up instruction to an existing delegated expert task.',
        readOnly: false,
        inputSchema: FOLLOWUP_INPUT_SCHEMA,
        handler: followup,
      }),
      ...readAndCancelDefs,
    ]);
  }

  return Object.freeze({
    delegate,
    getStatus,
    getResult,
    reconcile,
    followup,
    cancel,
    getToolDefinitions,
  });
}
