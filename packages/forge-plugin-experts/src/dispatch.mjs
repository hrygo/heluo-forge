/**
 * Trusted expert dispatch, Forge Policy egress gate, and #247 request correlation store
 * (CORP-DSH-DESIGN-023 §3.6 / CORP-DSH-EXPERT-001 §7).
 *
 * Independent axis (P2): zero cross-axis imports. Persists only minimal requestId
 * correlation metadata before outbound delivery (never raw tokens or task body text),
 * runs final authorization/preference re-verification inside the preference serial boundary,
 * and keeps authoritative readback/cancel open even after dispatchEnabled is turned off (§9.2).
 */
import { createHash, randomUUID } from 'node:crypto';
import { computeCanonicalDigest } from './digest.mjs';
import { ExpertsError } from './errors.mjs';
import { MAX_TASK_TEXT_CHARS, isValidExpertTaskText, sanitizeExpertDisplayName } from './context.mjs';

export const REQUEST_CORRELATIONS_DOMAIN_NAME = 'forge_experts_requests';
export const REQUEST_CORRELATIONS_DOMAIN_VERSION = 1;
export const REQUEST_CORRELATIONS_TABLE = 'correlations';
export const REQUEST_PENDING_INDEX_TABLE = 'pending_index';
export const REQUEST_SESSION_TASKS_TABLE = 'session_tasks';
export const REQUEST_TASK_EXPERTS_TABLE = 'task_experts';
export const MAX_TASK_EXPERTS_PER_SCOPE = 512;
export const TASK_EXPERT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SESSION_TASKS = 50;

const MAX_REUSE_REFS = 20;
const MAX_PENDING_INDEX_IDS = 100;
const VALID_CORRELATION_STATUSES = new Set([
  'pending_delivery',
  'accepted',
  'unknown',
  'rejected',
  'aborted_before_delivery',
  'not_found',
]);

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPendingStatus(status) {
  return status === 'pending_delivery' || status === 'unknown';
}

function isReconcilableStatus(status) {
  return isPendingStatus(status) || status === 'not_found';
}

function normalizeReuseRefs(reuseRefs) {
  if (reuseRefs === undefined || reuseRefs === null) return Object.freeze([]);
  if (!Array.isArray(reuseRefs) || reuseRefs.length > MAX_REUSE_REFS) return null;
  const out = [];
  for (const item of reuseRefs) {
    if (!isNonEmptyString(item) || item.trim().length > 256) return null;
    out.push(item.trim());
  }
  return Object.freeze(out);
}

function computeDispatchDigest({ expertId, delegationScope, taskText, reuseRefs = [] }) {
  return computeCanonicalDigest({
    expertId: String(expertId ?? '').trim(),
    delegationScope: String(delegationScope ?? '').trim(),
    taskText: String(taskText ?? ''),
    reuseRefs: Array.isArray(reuseRefs) ? [...reuseRefs] : [],
  });
}

export function deriveCorrelationKey({ instanceId, orgId, issuer, subject, requestId }) {
  return createHash('sha256')
    .update(JSON.stringify(['request_correlation', instanceId, orgId, issuer, subject, requestId]))
    .digest('hex');
}

export function derivePendingIndexKey({ instanceId, orgId, issuer, subject }) {
  return createHash('sha256')
    .update(JSON.stringify(['request_pending_index', instanceId, orgId, issuer, subject]))
    .digest('hex');
}

export function deriveSessionTasksKey({ instanceId, orgId, issuer, subject }, sessionId) {
  return createHash('sha256')
    .update(JSON.stringify(['session_tasks', instanceId, orgId, issuer, subject, sessionId]))
    .digest('hex');
}

export function deriveTaskExpertKey({ instanceId, orgId, issuer, subject }, taskId) {
  return createHash('sha256')
    .update(JSON.stringify(['task_expert', instanceId, orgId, issuer, subject, taskId]))
    .digest('hex');
}

export function deriveTaskExpertsKey({ instanceId, orgId, issuer, subject }) {
  return createHash('sha256')
    .update(JSON.stringify(['task_experts', instanceId, orgId, issuer, subject]))
    .digest('hex');
}

export const RequestCorrelationSchema = Object.freeze({
  safeParse(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { success: false, error: 'Correlation record must be a plain object' };
    }
    const allowedKeys = new Set([
      'schemaVersion',
      'requestId',
      'instanceId',
      'orgId',
      'issuer',
      'subject',
      'originSessionRef',
      'expertId',
      'delegationScope',
      'payloadDigest',
      'taskId',
      'status',
      'createdAt',
      'updatedAt',
    ]);
    for (const key of Object.keys(value)) {
      if (!allowedKeys.has(key)) return { success: false, error: `Unexpected field: ${key}` };
    }
    if (value.schemaVersion !== 1) return { success: false, error: 'Unsupported schemaVersion' };
    for (const field of ['requestId', 'instanceId', 'orgId', 'issuer', 'subject', 'originSessionRef', 'expertId', 'delegationScope', 'payloadDigest']) {
      if (!isNonEmptyString(value[field])) return { success: false, error: `${field} must be non-empty string` };
    }
    if (value.taskId !== null && !isNonEmptyString(value.taskId)) {
      return { success: false, error: 'taskId must be null or non-empty string' };
    }
    if (!VALID_CORRELATION_STATUSES.has(value.status)) {
      return { success: false, error: `Invalid correlation status: ${value.status}` };
    }
    if (typeof value.createdAt !== 'string' || Number.isNaN(Date.parse(value.createdAt))) {
      return { success: false, error: 'createdAt must be ISO datetime string' };
    }
    if (typeof value.updatedAt !== 'string' || Number.isNaN(Date.parse(value.updatedAt))) {
      return { success: false, error: 'updatedAt must be ISO datetime string' };
    }
    return {
      success: true,
      data: Object.freeze({
        schemaVersion: 1,
        requestId: value.requestId.trim(),
        instanceId: value.instanceId.trim(),
        orgId: value.orgId.trim(),
        issuer: value.issuer.trim(),
        subject: value.subject.trim(),
        originSessionRef: value.originSessionRef.trim(),
        expertId: value.expertId.trim(),
        delegationScope: value.delegationScope.trim(),
        payloadDigest: value.payloadDigest.trim(),
        taskId: value.taskId ? value.taskId.trim() : null,
        status: value.status,
        createdAt: value.createdAt,
        updatedAt: value.updatedAt,
      }),
    };
  },
});

function parseCorrelationRecord(value) {
  const parsed = RequestCorrelationSchema.safeParse(value);
  if (!parsed.success) {
    const error = new Error(`Invalid request correlation record: ${parsed.error}`);
    error.code = 'invalid-record';
    throw error;
  }
  return parsed.data;
}

function parsePendingIndexRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schemaVersion !== 1 || !Array.isArray(value.requestIds)) {
    const error = new Error('Invalid pending request index record');
    error.code = 'invalid-record';
    throw error;
  }
  const ids = [];
  for (const id of value.requestIds) {
    if (isNonEmptyString(id) && ids.length < MAX_PENDING_INDEX_IDS) ids.push(id.trim());
  }
  return Object.freeze({ schemaVersion: 1, requestIds: Object.freeze(ids) });
}

function parseSessionTasksRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schemaVersion !== 1 || !Array.isArray(value.tasks)) {
    throw new Error('Invalid session task index record');
  }
  const seen = new Set();
  const tasks = [];
  for (const raw of value.tasks) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const taskId = typeof raw.taskId === 'string' ? raw.taskId.trim() : '';
    const requestId = typeof raw.requestId === 'string' ? raw.requestId.trim() : '';
    const expertId = typeof raw.expertId === 'string' ? raw.expertId.trim() : '';
    if (!taskId || !requestId || !expertId || seen.has(taskId)) continue;
    if (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt))) continue;
    if (typeof raw.updatedAt !== 'string' || Number.isNaN(Date.parse(raw.updatedAt))) continue;
    seen.add(taskId);
    tasks.push(Object.freeze({
      taskId,
      requestId,
      expertId,
      expertName: sanitizeExpertDisplayName(raw.expertName) || null,
      status: typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim().slice(0, 64) : 'accepted',
      runGeneration: Number.isInteger(raw.runGeneration) && raw.runGeneration >= 0 ? raw.runGeneration : null,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
    }));
    if (tasks.length >= MAX_SESSION_TASKS) break;
  }
  return Object.freeze({ schemaVersion: 1, tasks: Object.freeze(tasks) });
}

function parseTaskExpertEntry(raw, { legacy = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const taskId = typeof raw.taskId === 'string' ? raw.taskId.trim() : '';
  const expertId = typeof raw.expertId === 'string' ? raw.expertId.trim() : '';
  if (!taskId || !expertId) return null;
  const expertName = sanitizeExpertDisplayName(raw.expertName) || null;
  if (legacy) {
    return Object.freeze({ taskId, expertId, expertName, sessionId: null, createdAt: null, updatedAt: null });
  }
  const createdAt = typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt)) ? raw.createdAt : null;
  const updatedAt = typeof raw.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt)) ? raw.updatedAt : null;
  if (!createdAt || !updatedAt) return null;
  const sessionId = typeof raw.sessionId === 'string' && raw.sessionId.trim() ? raw.sessionId.trim().slice(0, 256) : null;
  return Object.freeze({ taskId, expertId, expertName, sessionId, createdAt, updatedAt });
}

// One bounded per-scope index record holds task -> expert attribution. The
// aggregate row supports TTL pruning, per-scope capacity eviction and session
// cleanup without requiring key enumeration/deletion from KvTable; legacy
// single-task rows remain readable as a fallback.
function parseTaskExpertsRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schemaVersion !== 1) {
    throw new Error('Invalid task expert index record');
  }
  if (Array.isArray(value.entries)) {
    const entries = [];
    const seen = new Set();
    for (const raw of value.entries) {
      const entry = parseTaskExpertEntry(raw);
      if (!entry || seen.has(entry.taskId)) continue;
      seen.add(entry.taskId);
      entries.push(entry);
    }
    return Object.freeze({ schemaVersion: 1, entries: Object.freeze(entries) });
  }
  if (Object.hasOwn(value, 'taskId') || Object.hasOwn(value, 'expertId')) {
    const legacy = parseTaskExpertEntry(value, { legacy: true });
    if (!legacy) throw new Error('Invalid task expert index record');
    return Object.freeze({ schemaVersion: 1, entries: Object.freeze([legacy]) });
  }
  throw new Error('Invalid task expert index record');
}

export const REQUEST_CORRELATIONS_DOMAIN_SPEC = Object.freeze({
  name: REQUEST_CORRELATIONS_DOMAIN_NAME,
  version: REQUEST_CORRELATIONS_DOMAIN_VERSION,
  tables: Object.freeze({
    [REQUEST_CORRELATIONS_TABLE]: Object.freeze({
      valueSchema: Object.freeze({ parse: parseCorrelationRecord }),
    }),
    [REQUEST_PENDING_INDEX_TABLE]: Object.freeze({
      valueSchema: Object.freeze({ parse: parsePendingIndexRecord }),
    }),
    [REQUEST_SESSION_TASKS_TABLE]: Object.freeze({
      valueSchema: Object.freeze({ parse: parseSessionTasksRecord }),
    }),
    [REQUEST_TASK_EXPERTS_TABLE]: Object.freeze({
      valueSchema: Object.freeze({ parse: parseTaskExpertsRecord }),
    }),
  }),
});

export const DispatchTaskBodySchema = Object.freeze({
  safeParse(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { success: false, error: 'Body must be a plain object' };
    }
    const allowedKeys = new Set([
      'selectionToken',
      'sessionId',
      'taskText',
      'draftVersion',
      'reuseRefs',
      'confirmationToken',
    ]);
    for (const key of Object.keys(value)) {
      if (!allowedKeys.has(key)) return { success: false, error: `Unexpected field: ${key}` };
    }
    if (!isNonEmptyString(value.selectionToken) || value.selectionToken.trim().length > 256) {
      return { success: false, error: 'selectionToken must be a non-empty string' };
    }
    if (!isNonEmptyString(value.sessionId) || value.sessionId.trim().length > 128) {
      return { success: false, error: 'sessionId must be a non-empty string' };
    }
    if (typeof value.taskText !== 'string' || value.taskText.trim().length === 0 || value.taskText.length > MAX_TASK_TEXT_CHARS) {
      return { success: false, error: `taskText must be 1..${MAX_TASK_TEXT_CHARS} chars` };
    }
    if (value.draftVersion !== undefined && (!Number.isInteger(value.draftVersion) || value.draftVersion < 0)) {
      return { success: false, error: 'draftVersion must be a non-negative integer when provided' };
    }
    const reuseRefs = normalizeReuseRefs(value.reuseRefs);
    if (!reuseRefs) {
      return { success: false, error: `reuseRefs must be an array of up to ${MAX_REUSE_REFS} non-empty strings` };
    }
    if (value.confirmationToken !== undefined && (!isNonEmptyString(value.confirmationToken) || value.confirmationToken.trim().length > 256)) {
      return { success: false, error: 'confirmationToken must be a non-empty string when provided' };
    }
    return {
      success: true,
      data: Object.freeze({
        selectionToken: value.selectionToken.trim(),
        sessionId: value.sessionId.trim(),
        taskText: value.taskText,
        draftVersion: value.draftVersion ?? null,
        reuseRefs,
        confirmationToken: value.confirmationToken ? value.confirmationToken.trim() : null,
      }),
    };
  },
});

export const FollowupTaskBodySchema = Object.freeze({
  safeParse(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { success: false, error: 'Body must be a plain object' };
    }
    const allowedKeys = new Set(['taskText', 'reuseRefs', 'requestId', 'confirmationToken']);
    for (const key of Object.keys(value)) {
      if (!allowedKeys.has(key)) return { success: false, error: `Unexpected field: ${key}` };
    }
    if (typeof value.taskText !== 'string' || value.taskText.trim().length === 0 || value.taskText.length > MAX_TASK_TEXT_CHARS) {
      return { success: false, error: `taskText must be 1..${MAX_TASK_TEXT_CHARS} chars` };
    }
    const reuseRefs = normalizeReuseRefs(value.reuseRefs);
    if (!reuseRefs) {
      return { success: false, error: `reuseRefs must be an array of up to ${MAX_REUSE_REFS} non-empty strings` };
    }
    if (value.requestId !== undefined && (!isNonEmptyString(value.requestId) || value.requestId.trim().length > 128)) {
      return { success: false, error: 'requestId must be a non-empty string when provided' };
    }
    if (value.confirmationToken !== undefined && (!isNonEmptyString(value.confirmationToken) || value.confirmationToken.trim().length > 256)) {
      return { success: false, error: 'confirmationToken must be a non-empty string when provided' };
    }
    return {
      success: true,
      data: Object.freeze({
        taskText: value.taskText,
        reuseRefs,
        requestId: value.requestId ? value.requestId.trim() : null,
        confirmationToken: value.confirmationToken ? value.confirmationToken.trim() : null,
      }),
    };
  },
});

/**
 * @param {{
 *   isDispatchEnabled: () => boolean,
 *   resolveScope: () => Promise<object>,
 *   assertScopeCurrent: (epoch: number, scope: object) => void,
 *   assertIamIdentityCurrent?: (epoch: number, scope: object) => Promise<void>,
 *   consumeSelection: (params: object) => object,
 *   runBoundDelegation?: (selectionToken: string, send: () => Promise<object>) => Promise<object>,
 *   runInPreferenceBoundary: <T>(fn: () => Promise<T>) => Promise<T>,
 *   listConfirmedEnabled: (params: { scope: object, expertIds: string[] }) => Promise<Array<object>>,
 *   isPreferencePending: (params: { scope: object, expertId: string }) => boolean,
 *   checkDelegraSessionScope: (params: object) => Promise<object>,
 *   evaluatePolicy?: (params: object) => Promise<{ decision: 'allow' | 'deny' | 'confirm', reason?: string, confirmationScope?: string }>,
 *   executeEgress?: (params: object, operation: (assertCurrent: Function) => Promise<object>) => Promise<object>,
 *   openStorageDomain?: (spec: object) => Promise<object>,
 *   createDelegraTask: (params: object) => Promise<object>,
 *   getDelegraTaskByRequest: (params: object) => Promise<object>,
 *   getDelegraTask: (params: object) => Promise<object>,
 *   getDelegraTaskResult: (params: object) => Promise<object>,
 *   createDelegraFollowup: (params: object) => Promise<object>,
 *   cancelDelegraTask: (params: object) => Promise<object>,
 *   now?: () => number,
 *   generateRequestId?: () => string,
 * }} ports
 */
export function createDispatchService(ports) {
  if (!ports || typeof ports.resolveScope !== 'function' || typeof ports.assertScopeCurrent !== 'function') {
    throw new ExpertsError('EXPERT_INTERNAL_ERROR', 'dispatch service requires scope ports');
  }

  const now = typeof ports.now === 'function' ? ports.now : () => Date.now();
  const generateRequestId = typeof ports.generateRequestId === 'function' ? ports.generateRequestId : () => randomUUID();
  const maxTaskExpertsPerScope = Number.isInteger(ports.maxTaskExpertsPerScope) && ports.maxTaskExpertsPerScope > 0
    ? ports.maxTaskExpertsPerScope : MAX_TASK_EXPERTS_PER_SCOPE;
  const taskExpertTtlMs = Number.isInteger(ports.taskExpertTtlMs) && ports.taskExpertTtlMs > 0
    ? ports.taskExpertTtlMs : TASK_EXPERT_TTL_MS;

  let domainHandle = null;
  let table = null;
  let pendingIndexTable = null;
  let sessionTasksTable = null;
  let taskExpertsTable = null;
  let closed = false;
  const requestStorageQueues = new Map();
  const activeReadbacks = new Map();
  const inFlightReconciles = new Map();
  const inFlightDeliveries = new Set();
  const inFlightReconcileReadsByScope = new Map();
  const reconcileTimeoutMs = Number.isInteger(ports.reconcileTimeoutMs) && ports.reconcileTimeoutMs > 0
    ? ports.reconcileTimeoutMs
    : 10_000;
  const policyTimeoutMs = Number.isInteger(ports.policyTimeoutMs) && ports.policyTimeoutMs > 0
    ? ports.policyTimeoutMs
    : 30_000;
  const RECONCILE_CONCURRENCY = 5;
  // Bounded in-memory taskId -> { originSessionRef, expertId, delegationScope } index
  // populated by local dispatches/reconciliations so follow-ups reuse full preference
  // and scope re-verification without reading raw task payloads.
  const taskContextById = new Map();
  const MAX_TASK_CONTEXT_CACHE = 512;

  function rememberTaskContext(scope, taskId, context) {
    if (!isNonEmptyString(taskId)) return;
    const key = deriveCorrelationKey({ ...scope, requestId: `task:${taskId.trim()}` });
    const existing = taskContextById.get(key);
    taskContextById.set(key, Object.freeze({
      taskId: taskId.trim(),
      acceptedAt: existing?.acceptedAt ?? context.acceptedAt,
      status: context.status ?? existing?.status,
      runGeneration: context.runGeneration ?? existing?.runGeneration,
      deliveredPrompt: context.deliveredPrompt ?? (context.runGeneration === existing?.runGeneration
        ? existing?.deliveredPrompt : undefined),
      cancelRequested: context.cancelRequested ?? existing?.cancelRequested,
      originSessionRef: context.originSessionRef,
      expertId: context.expertId,
      expertName: context.expertName ?? existing?.expertName ?? null,
      delegationScope: context.delegationScope,
    }));
    while (taskContextById.size > MAX_TASK_CONTEXT_CACHE) {
      const oldest = taskContextById.keys().next().value;
      if (oldest === undefined) break;
      taskContextById.delete(oldest);
    }
  }

  function lookupTaskContext(scope, taskId) {
    if (!isNonEmptyString(taskId)) return null;
    const key = deriveCorrelationKey({ ...scope, requestId: `task:${taskId.trim()}` });
    return taskContextById.get(key) ?? null;
  }

  function isTaskExpertFresh(entry, currentMs) {
    if (!entry?.updatedAt) return true; // legacy single-task rows had no timestamp
    const updated = Date.parse(entry.updatedAt);
    if (!Number.isFinite(updated)) return false;
    return currentMs - updated <= taskExpertTtlMs;
  }

  async function lookupPersistedTaskExpert(scope, taskId) {
    if (!taskExpertsTable) return null;
    const currentMs = now();
    try {
      const raw = await taskExpertsTable.get(deriveTaskExpertsKey(scope));
      if (raw !== undefined && raw !== null) {
        const parsed = parseTaskExpertsRecord(raw);
        const entry = parsed.entries.find((item) => item.taskId === taskId && isTaskExpertFresh(item, currentMs));
        if (entry) return entry;
      }
    } catch { /* malformed aggregate degrades to legacy lookup / no attribution */ }
    try {
      const raw = await taskExpertsTable.get(deriveTaskExpertKey(scope, taskId));
      if (raw === undefined || raw === null) return null;
      const parsed = parseTaskExpertsRecord(raw);
      return parsed.entries.find((item) => item.taskId === taskId && isTaskExpertFresh(item, currentMs)) ?? null;
    } catch {
      return null;
    }
  }

  async function resolveTaskAttribution(scope, taskId) {
    const cleanTaskId = isNonEmptyString(taskId) ? taskId.trim() : '';
    if (!cleanTaskId) return null;
    const context = lookupTaskContext(scope, cleanTaskId);
    let expertId = context?.expertId ?? null;
    let expertName = context?.expertName ?? null;
    if (!expertId || !expertName) {
      const persisted = await lookupPersistedTaskExpert(scope, cleanTaskId);
      if (persisted) {
        expertId = expertId ?? persisted.expertId;
        expertName = expertName ?? persisted.expertName;
      }
    }
    if (expertId && !expertName) {
      expertName = ports.resolveExpertName?.(scope.scopeEpoch, expertId) ?? null;
    }
    if (!expertId && !expertName) return null;
    return Object.freeze({ expertId, expertName });
  }

  function applyTaskAttribution(payload, attribution) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !attribution) return payload;
    const expertId = isNonEmptyString(payload.expertId) ? payload.expertId.trim() : attribution.expertId;
    const expertName = isNonEmptyString(payload.expertName) ? payload.expertName.trim() : attribution.expertName;
    if (!expertId && !expertName) return payload;
    const patch = {};
    if (expertId && !isNonEmptyString(payload.expertId)) patch.expertId = expertId;
    if (expertName && !isNonEmptyString(payload.expertName)) patch.expertName = expertName;
    if (payload.attribution && typeof payload.attribution === 'object' && !Array.isArray(payload.attribution)) {
      const attributionPatch = {};
      if (expertId && !isNonEmptyString(payload.attribution.expertId)) attributionPatch.expertId = expertId;
      if (expertName && !isNonEmptyString(payload.attribution.expertName)) attributionPatch.expertName = expertName;
      if (Object.keys(attributionPatch).length) patch.attribution = { ...payload.attribution, ...attributionPatch };
    }
    return Object.keys(patch).length ? Object.freeze({ ...payload, ...patch }) : payload;
  }

  async function getContinuation({ scope, sessionId, expertId, delegationScope }) {
    const candidate = [...taskContextById.values()].reverse().find(entry =>
      entry.originSessionRef === sessionId && entry.expertId === expertId
      && entry.delegationScope === delegationScope && entry.deliveredPrompt
      && lookupTaskContext(scope, entry.taskId) === entry);
    if (!candidate || candidate.cancelRequested || !Number.isSafeInteger(candidate.runGeneration)
      || candidate.runGeneration < 1) return null;
    const result = await withTimeout(ports.getDelegraTaskResult({ scope, taskId: candidate.taskId }), 3500);
    await ports.assertIamIdentityCurrent?.(scope.scopeEpoch, scope);
    ports.assertScopeCurrent(scope.scopeEpoch, scope);
    if (result.taskId !== candidate.taskId || result.status !== 'completed'
      || result.runGeneration !== candidate.runGeneration || lookupTaskContext(scope, candidate.taskId) !== candidate) return null;
    if (result.cancelRequested) return null;
    if (candidate.status !== 'completed') {
      rememberTaskContext(scope, candidate.taskId, { ...candidate, status: 'completed' });
    }
    return Object.freeze({
      taskId: candidate.taskId,
      runGeneration: candidate.runGeneration,
      prompt: candidate.deliveredPrompt.slice(0, 500),
      summary: typeof result.result?.summary === 'string' ? result.result.summary.slice(0, 500) : '',
    });
  }

  async function open() {
    if (domainHandle && !closed) return;
    closed = false;
    if (typeof ports.openStorageDomain !== 'function') return;
    try {
      domainHandle = await ports.openStorageDomain(REQUEST_CORRELATIONS_DOMAIN_SPEC);
      table = domainHandle.table(REQUEST_CORRELATIONS_TABLE);
      pendingIndexTable = domainHandle.table(REQUEST_PENDING_INDEX_TABLE);
      sessionTasksTable = domainHandle.table(REQUEST_SESSION_TASKS_TABLE);
      taskExpertsTable = domainHandle.table(REQUEST_TASK_EXPERTS_TABLE);
    } catch {
      domainHandle = null;
      table = null;
      pendingIndexTable = null;
      sessionTasksTable = null;
      taskExpertsTable = null;
      throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Request correlation storage domain is unavailable', {
        retryable: true,
      });
    }
  }

  async function close() {
    closed = true;
    taskContextById.clear();
    requestStorageQueues.clear();
    activeReadbacks.clear();
    inFlightReconciles.clear();
    inFlightDeliveries.clear();
    inFlightReconcileReadsByScope.clear();
    if (domainHandle) {
      const closing = domainHandle;
      domainHandle = null;
      table = null;
      pendingIndexTable = null;
      sessionTasksTable = null;
      taskExpertsTable = null;
      await closing.close?.();
    }
  }

  async function readPendingIndex(scope) {
    if (closed || !pendingIndexTable) {
      throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Pending request index storage is unavailable', {
        retryable: true,
      });
    }
    try {
      const raw = await pendingIndexTable.get(derivePendingIndexKey(scope));
      if (raw === undefined || raw === null) return [];
      if (typeof raw !== 'object' || !Array.isArray(raw.requestIds)) return [];
      return raw.requestIds.filter((id) => isNonEmptyString(id)).map((id) => id.trim());
    } catch (error) {
      if (error instanceof ExpertsError) throw error;
      throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Failed to read pending request index', {
        retryable: true,
      });
    }
  }

  async function readSessionTasks(scope, sessionId) {
    if (closed || !sessionTasksTable) return [];
    try {
      const raw = await sessionTasksTable.get(deriveSessionTasksKey(scope, sessionId));
      if (raw === undefined || raw === null) return [];
      return parseSessionTasksRecord(raw).tasks;
    } catch (error) {
      if (error instanceof ExpertsError) throw error;
      throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Failed to read session task index', {
        retryable: true,
      });
    }
  }

  async function syncSessionTaskBestEffort(scope, input) {
    if (closed || !sessionTasksTable || !isNonEmptyString(input?.sessionId) || !isNonEmptyString(input?.taskId)) return;
    try {
      await runInRequestStorageBoundary(scope, async () => {
        if (closed || !sessionTasksTable) return;
        const sessionId = input.sessionId.trim();
        const key = deriveSessionTasksKey(scope, sessionId);
        const raw = await sessionTasksTable.get(key);
        const existing = raw === undefined || raw === null ? [] : parseSessionTasksRecord(raw).tasks;
        const nowMs = now();
        const nowIso = new Date(nowMs).toISOString();
        const prev = existing.find((entry) => entry.taskId === input.taskId.trim()) ?? null;
        const taskId = input.taskId.trim();
        const requestId = typeof input.requestId === 'string' && input.requestId.trim()
          ? input.requestId.trim() : prev?.requestId ?? '';
        const expertId = typeof input.expertId === 'string' && input.expertId.trim()
          ? input.expertId.trim() : prev?.expertId ?? '';
        if (!requestId || !expertId) return;
        const entry = {
          taskId,
          requestId,
          expertId,
          expertName: sanitizeExpertDisplayName(input.expertName) || prev?.expertName || null,
          status: typeof input.status === 'string' && input.status.trim()
            ? input.status.trim().slice(0, 64) : (prev?.status ?? 'accepted'),
          runGeneration: Number.isInteger(input.runGeneration) && input.runGeneration >= 0
            ? input.runGeneration : (Number.isInteger(prev?.runGeneration) ? prev.runGeneration : null),
          createdAt: prev?.createdAt ?? (typeof input.createdAt === 'string' && !Number.isNaN(Date.parse(input.createdAt))
            ? input.createdAt : nowIso),
          updatedAt: typeof input.updatedAt === 'string' && !Number.isNaN(Date.parse(input.updatedAt))
            ? input.updatedAt : nowIso,
        };
        const tasks = existing.filter((item) => item.taskId !== taskId);
        tasks.push(entry);
        while (tasks.length > MAX_SESSION_TASKS) tasks.shift();
        await sessionTasksTable.put(key, {
          schemaVersion: 1,
          tasks,
        });
        if (taskExpertsTable && expertId) {
          try {
            const aggregateKey = deriveTaskExpertsKey(scope);
            const rawExperts = await taskExpertsTable.get(aggregateKey);
            let existingEntries = [];
            let resetMalformed = false;
            if (rawExperts !== undefined && rawExperts !== null) {
              try {
                existingEntries = parseTaskExpertsRecord(rawExperts).entries;
              } catch {
                resetMalformed = true;
              }
            }
            if (resetMalformed) {
              try {
                ports.onSessionTaskIndexError?.({
                  taskId,
                  table: REQUEST_TASK_EXPERTS_TABLE,
                  message: 'Malformed task_experts index record was reset',
                });
              } catch { /* diagnostics isolation */ }
            }
            const sessionTaskIds = new Set(tasks.map((item) => item.taskId));
            const previous = existingEntries.find((item) => item.taskId === taskId) ?? null;
            const entries = existingEntries.filter((item) => {
              if (item.taskId === taskId) return false;
              if (!isTaskExpertFresh(item, nowMs)) return false;
              if (item.sessionId === sessionId && !sessionTaskIds.has(item.taskId)) return false;
              return true;
            });
            entries.push({
              taskId,
              expertId,
              expertName: entry.expertName,
              sessionId,
              createdAt: previous?.createdAt ?? entry.createdAt,
              updatedAt: entry.updatedAt,
            });
            while (entries.length > maxTaskExpertsPerScope) {
              let oldestIndex = -1;
              let oldestTime = Infinity;
              for (let idx = 0; idx < entries.length - 1; idx += 1) {
                const item = entries[idx];
                const stamp = Date.parse(item.updatedAt ?? item.createdAt ?? '');
                const time = Number.isFinite(stamp) ? stamp : 0;
                if (time < oldestTime) {
                  oldestTime = time;
                  oldestIndex = idx;
                }
              }
              if (oldestIndex < 0) break;
              entries.splice(oldestIndex, 1);
            }
            await taskExpertsTable.put(aggregateKey, {
              schemaVersion: 1,
              entries,
            });
          } catch (error) {
            try {
              ports.onSessionTaskIndexError?.({
                taskId,
                table: REQUEST_TASK_EXPERTS_TABLE,
                message: error?.message ?? String(error),
              });
            } catch { /* diagnostics isolation */ }
          }
        }
      });
    } catch (error) {
      try {
        ports.onSessionTaskIndexError?.({
          taskId: input.taskId,
          table: REQUEST_SESSION_TASKS_TABLE,
          message: error?.message ?? String(error),
        });
      } catch { /* diagnostics isolation */ }
    }
  }

  function runInRequestStorageBoundary(scope, run) {
    // Both tables share one short, scope-local write boundary. Upstream reads and deliveries run outside it.
    const key = derivePendingIndexKey(scope);
    const previous = requestStorageQueues.get(key) ?? Promise.resolve();
    const next = previous.then(run);
    const tail = next.catch(() => {});
    requestStorageQueues.set(key, tail);
    tail.finally(() => {
      if (requestStorageQueues.get(key) === tail) requestStorageQueues.delete(key);
    });
    return next;
  }

  async function syncPendingIndex(scope, requestId, status, { strict = false } = {}) {
    try {
      const existing = await readPendingIndex(scope);
      const filtered = existing.filter((id) => id !== requestId);
      if (isPendingStatus(status)) {
        if (filtered.length >= MAX_PENDING_INDEX_IDS) {
          if (strict) {
            throw new ExpertsError('EXPERT_RATE_LIMITED', 'Pending request index capacity reached; reconcile pending requests before dispatching more', {
              retryable: true,
            });
          }
        } else {
          filtered.push(requestId);
        }
      }
      const unchanged = existing.length === filtered.length
        && existing.every((id, idx) => id === filtered[idx]);
      if (unchanged) return;
      await pendingIndexTable.put(derivePendingIndexKey(scope), {
        schemaVersion: 1,
        requestIds: filtered,
      });
    } catch (error) {
      try {
        ports.onPendingIndexError?.({
          requestId,
          status,
          message: error?.message ?? String(error),
        });
      } catch { /* diagnostics isolation */ }
      if (strict) {
        if (error instanceof ExpertsError) throw error;
        throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Failed to persist pending request index before outbound delivery', {
          retryable: true,
        });
      }
    }
  }

  async function writeCorrelation(scope, record, { stagePending = false, preservePendingIndex = false } = {}) {
    if (closed || !table) {
      throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Request correlation storage is unavailable', {
        retryable: true,
      });
    }
    const validated = RequestCorrelationSchema.safeParse(record);
    if (!validated.success) {
      throw new ExpertsError('EXPERT_INTERNAL_ERROR', `Invalid correlation record: ${validated.error}`);
    }
    const { requestId, status } = validated.data;
    const key = deriveCorrelationKey({ ...scope, requestId });
    // Reserve discovery before staging a pending record. If the record write fails, reconciliation
    // can inspect the reservation and clear it once storage confirms the record is absent.
    if (stagePending) await syncPendingIndex(scope, requestId, status, { strict: true });
    try {
      await table.put(key, validated.data);
    } catch {
      throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Failed to persist request correlation', {
        retryable: true,
      });
    }
    if (!stagePending && !preservePendingIndex) await syncPendingIndex(scope, requestId, status);
  }

  function stagePendingCorrelation(scope, record) {
    return runInRequestStorageBoundary(scope, () => writeCorrelation(scope, record, { stagePending: true }));
  }

  async function writeCorrelationBestEffort(scope, record, options) {
    try {
      await writeCorrelation(scope, record, options);
      return true;
    } catch (persistError) {
      // Surface minimal diagnostic metadata so stuck pending records remain observable.
      try {
        ports.onCorrelationPersistError?.({
          requestId: record.requestId,
          status: record.status,
          message: persistError?.message ?? String(persistError),
        });
      } catch { /* diagnostics isolation */ }
      return false;
    }
  }

  function persistCorrelationBestEffort(scope, record) {
    return runInRequestStorageBoundary(scope, () => writeCorrelationBestEffort(scope, record));
  }

  async function readCorrelationFromStorage(scope, requestId) {
    if (closed || !table) throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Request correlation storage is unavailable', {
      retryable: true,
    });
    // Await table.get so both synchronous KvTable.get and async adapters work.
    let raw;
    try {
      raw = await table.get(deriveCorrelationKey({ ...scope, requestId }));
    } catch {
      throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Failed to read request correlation', { retryable: true });
    }
    if (raw == null) return null;
    const parsed = RequestCorrelationSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Stored request correlation is invalid', { retryable: true });
    }
    return parsed.data;
  }

  async function readCorrelation(scope, requestId) {
    try {
      return await readCorrelationFromStorage(scope, requestId);
    } catch {
      return null;
    }
  }

  function noteAccepted(key) {
    const observations = activeReadbacks.get(key);
    if (observations) observations.accepted += 1;
  }

  async function checkPolicy(policyInput) {
    if (typeof ports.evaluatePolicy !== 'function') {
      // Fail closed (P3): outbound dispatch/followup must never bypass Forge Policy when the gate is absent.
      throw new ExpertsError('EXPERT_POLICY_DENIED', 'Forge Policy egress gate is not configured; dispatch is fail-closed');
    }
    let verdict;
    let policyTimer = null;
    try {
      const policyPromise = Promise.resolve().then(() => ports.evaluatePolicy(policyInput));
      // Sink late rejections after timeout so a hung policy adapter never triggers unhandledRejection.
      policyPromise.catch(() => {});
      const policyTimeout = new Promise((_, reject) => {
        policyTimer = setTimeout(() => {
          reject(new ExpertsError('EXPERT_POLICY_DENIED', 'Forge Policy egress check timed out; dispatch is fail-closed'));
        }, policyTimeoutMs);
      });
      verdict = await Promise.race([policyPromise, policyTimeout]);
    } catch (error) {
      if (error instanceof ExpertsError) throw error;
      throw new ExpertsError('EXPERT_POLICY_DENIED', 'Forge Policy egress check failed closed');
    } finally {
      if (policyTimer) clearTimeout(policyTimer);
    }
    const decision = verdict?.decision;
    if (decision === 'allow') return;
    if (decision === 'confirm') {
      throw new ExpertsError(
        'EXPERT_POLICY_CONFIRMATION_REQUIRED',
        verdict?.reason ?? 'Human confirmation is required by Forge Policy before dispatching to this expert',
        {
          details: {
            ...(verdict?.confirmationScope ? { confirmationScope: verdict.confirmationScope } : {}),
          },
        },
      );
    }
    throw new ExpertsError(
      'EXPERT_POLICY_DENIED',
      verdict?.reason ?? 'Expert dispatch blocked by Forge Policy',
    );
  }

  async function executeEgress(policyInput, operation) {
    if (typeof ports.executeEgress === 'function') return ports.executeEgress(policyInput, operation);
    await checkPolicy(policyInput);
    return operation(() => {});
  }

  async function verifyInPreferenceBoundary({ scope, startEpoch, expertId, delegationScope }) {
    const runBoundary = typeof ports.runInPreferenceBoundary === 'function'
      ? ports.runInPreferenceBoundary
      : (fn) => fn();

    return runBoundary(async () => {
      ports.assertScopeCurrent(startEpoch, scope);
      if (!isNonEmptyString(expertId) || !isNonEmptyString(delegationScope)) {
        throw new ExpertsError('EXPERT_SCOPE_UNVERIFIED', 'Missing expert or delegation scope context; verification cannot be skipped');
      }
      if (ports.isPreferencePending?.({ scope, expertId })) {
        throw new ExpertsError('EXPERT_CALL_FORBIDDEN', 'Expert preference update is pending; re-confirm before sending');
      }
      const enabled = await ports.listConfirmedEnabled({ scope, expertIds: [expertId] });
      const pref = enabled.find((item) => item.expertId === expertId);
      if (!pref) {
        throw new ExpertsError('EXPERT_CALL_FORBIDDEN', 'Expert is no longer enabled in personal preferences');
      }
      const check = await ports.checkDelegraSessionScope({
        scope,
        delegationScope,
        expertIds: [expertId],
      });
      ports.assertScopeCurrent(startEpoch, scope);
      if (check?.scopeVerified !== true) {
        throw new ExpertsError('EXPERT_SCOPE_UNVERIFIED', 'Delegra did not verify session delegation scope');
      }
      const row = Array.isArray(check.results)
        ? check.results.find((entry) => entry?.expertId === expertId)
        : null;
      if (!row || row.callableInScope !== true) {
        throw new ExpertsError('EXPERT_CALL_FORBIDDEN', 'Employee is not authorized to call this expert in current scope');
      }
      if (!row.authContinuityDigest || row.authContinuityDigest !== pref.authContinuityDigest) {
        throw new ExpertsError('EXPERT_CALL_FORBIDDEN', 'Expert authorization continuity changed; re-enable before sending');
      }
      if (row.acceptingTasks !== 'accepting') {
        throw new ExpertsError('EXPERT_NOT_ACCEPTING', 'Expert is currently not accepting new tasks');
      }
      return check;
    });
  }

  async function dispatchTask(rawInput, { signal, finalTaskText, continuation, disableHistory = false, knownExpertNames } = {}) {
    if (!ports.isDispatchEnabled?.()) {
      throw new ExpertsError('EXPERT_DISPATCH_DISABLED', 'Expert dispatch is disabled');
    }
    const parsed = DispatchTaskBodySchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', parsed.error);
    }
    const input = parsed.data;

    const scope = await ports.resolveScope();
    const send = () => dispatchSelected(input, scope, signal, finalTaskText, continuation, disableHistory, knownExpertNames);
    return ports.runBoundDelegation ? ports.runBoundDelegation(input.selectionToken, send) : send();
  }

  async function dispatchSelected(input, scope, signal, finalTaskText, continuation, disableHistory = false, knownExpertNames = []) {
    const startEpoch = scope.scopeEpoch;

    // 1. Consume single-use selection binding (verifies scope, session, expiry, and draft digest).
    const binding = ports.consumeSelection({
      selectionToken: input.selectionToken,
      scope,
      scopeEpoch: startEpoch,
      sessionId: input.sessionId,
      taskText: input.taskText,
      draftVersion: input.draftVersion,
      reuseRefs: input.reuseRefs,
    });

    // Verify the original draft first. The host may only send the bound user
    // original plus an optional read-only context_summary block; no model-authored
    // replacement prompt is accepted. HTTP clients cannot set this out-of-band option.
    if (finalTaskText !== undefined) {
      if (!ports.runBoundDelegation || typeof finalTaskText !== 'string'
        || finalTaskText.length > MAX_TASK_TEXT_CHARS
        || !isValidExpertTaskText(binding.taskText ?? input.taskText, finalTaskText, {
          selectionToken: binding.selectionToken,
          knownExpertNames,
        })) {
        throw new ExpertsError('EXPERT_REQUEST_INVALID', 'Invalid expert task text');
      }
      input = { ...input, taskText: finalTaskText };
    }

    // Only the host may attach prior receipts. Bind them to the outbound
    // policy decision and digest without changing the employee's draft.
    if (ports.runBoundDelegation && !disableHistory && input.reuseRefs.length === 0 && binding.sessionId) {
      const history = [...taskContextById.values()].filter((entry) =>
        entry.originSessionRef === binding.sessionId &&
        entry.expertId === binding.expertId &&
        entry.delegationScope === binding.delegationScope &&
        lookupTaskContext(scope, entry.taskId) === entry &&
        /^task_[a-f0-9]{16}$/u.test(entry.taskId));
      const acceptedTime = entry => Date.parse(entry.acceptedAt) || 0;
      history.sort((a, b) => acceptedTime(b) - acceptedTime(a));
      const deadline = Date.now() + 3500;
      const refs = [];
      for (const entry of history) {
        if (refs.length === 6) break;
        let state = entry;
        if (!['completed', 'cancelled', 'failed'].includes(entry.status)) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) continue;
          try {
            state = await withTimeout(ports.getDelegraTask({ scope, taskId: entry.taskId }), Math.min(1200, remaining));
          } catch (error) {
            if (['EXPERT_NOT_FOUND', 'EXPERT_TASK_NOT_FOUND'].includes(error?.code)
              || (error?.code === 'EXPERT_DIRECTORY_UNAVAILABLE' && error.retryable !== false)) continue;
            throw error;
          }
          ports.assertScopeCurrent(scope.scopeEpoch, scope);
          if (lookupTaskContext(scope, entry.taskId) !== entry) continue;
          if (state.taskId !== entry.taskId) throw new ExpertsError('EXPERT_REQUEST_INVALID', 'Unexpected task receipt');
          rememberTaskContext(scope, entry.taskId, { ...entry, deliveredPrompt: undefined, status: state.status,
            runGeneration: state.runGeneration, cancelRequested: state.cancelRequested });
        }
        if (state.status === 'completed' && Number.isSafeInteger(state.runGeneration)
          && state.runGeneration >= 1 && !state.cancelRequested) {
          refs.unshift('dsh-turn:' + entry.taskId + (state.runGeneration === 1 ? '' : ':' + state.runGeneration));
        }
      }
      input = { ...input, reuseRefs: Object.freeze(refs) };
    }
    const payloadDigest = computeDispatchDigest({
      expertId: binding.expertId,
      delegationScope: binding.delegationScope,
      taskText: input.taskText,
      reuseRefs: input.reuseRefs,
    });

    // 2. Evaluate Forge Policy outside the preference serial boundary (§3.6).
    return executeEgress({
      action: 'expert.dispatch',
      expertId: binding.expertId,
      orgId: scope.orgId,
      delegationScope: binding.delegationScope,
      sessionId: binding.sessionId,
      payloadDigest,
      taskText: input.taskText,
      reuseRefs: input.reuseRefs,
      confirmationToken: input.confirmationToken,
      signal,
    }, (assertEgressCurrent) => dispatchAdmitted(input, scope, binding, payloadDigest, assertEgressCurrent, continuation));
  }

  async function dispatchAdmitted(input, scope, binding, payloadDigest, assertEgressCurrent, continuation) {
    const startEpoch = scope.scopeEpoch;
    const expertName = ports.resolveExpertName?.(scope.scopeEpoch, binding.expertId) ?? null;
    assertEgressCurrent();

    // 3. Persist minimal #247 request correlation BEFORE outbound delivery.
    const requestId = generateRequestId();
    const createdAt = new Date(now()).toISOString();
    const baseRecord = {
      schemaVersion: 1,
      requestId,
      instanceId: scope.instanceId,
      orgId: scope.orgId,
      issuer: scope.issuer,
      subject: scope.subject,
      originSessionRef: binding.sessionId,
      expertId: binding.expertId,
      delegationScope: binding.delegationScope,
      payloadDigest,
      taskId: null,
      status: 'pending_delivery',
      createdAt,
      updatedAt: createdAt,
    };
    const deliveryKey = deriveCorrelationKey({ ...scope, requestId });
    inFlightDeliveries.add(deliveryKey);
    try {
      await stagePendingCorrelation(scope, baseRecord);

      // 4. Final serialized re-verification in the same boundary as preference updates (§3.6).
      // A preference disable submitted earlier wins and aborts this dispatch before outbound transport.
      let scopeCheck;
      try {
        scopeCheck = await verifyInPreferenceBoundary({
          scope,
          startEpoch,
          expertId: binding.expertId,
          delegationScope: binding.delegationScope,
        });
        if (continuation) {
          const current = await getContinuation({ scope, sessionId: binding.sessionId,
            expertId: binding.expertId, delegationScope: binding.delegationScope });
          if (current?.taskId !== continuation.taskId || current.runGeneration !== continuation.runGeneration) {
            throw new ExpertsError('EXPERT_TASK_STATE_CONFLICT', 'Expert history changed. Submit the current request again.');
          }
        }
        await ports.assertIamIdentityCurrent?.(startEpoch, scope);
        ports.assertScopeCurrent(startEpoch, scope);
        assertEgressCurrent();
      } catch (error) {
        await persistCorrelationBestEffort(scope, {
          ...baseRecord,
          status: 'aborted_before_delivery',
          updatedAt: new Date(now()).toISOString(),
        });
        throw error;
      }

      // 5. Outbound atomic delivery (outside preference lock so network I/O never stalls preferences).
      if (!scopeCheck) {
        throw new ExpertsError('EXPERT_INTERNAL_ERROR', 'Missing verified scope check before delivery');
      }
      try {
        const receipt = await ports.createDelegraTask({
          scope,
          expertId: binding.expertId,
          delegationScope: binding.delegationScope,
          requestId,
          originSessionRef: binding.sessionId,
          taskText: input.taskText,
          reuseRefs: input.reuseRefs,
          payloadDigest,
        });
        noteAccepted(deliveryKey);
        rememberTaskContext(scope, receipt.taskId, {
          acceptedAt: receipt.acceptedAt ?? createdAt,
          status: receipt.status,
          runGeneration: receipt.runGeneration,
          deliveredPrompt: input.taskText.slice(0, 500),
          originSessionRef: binding.sessionId,
          expertId: binding.expertId,
          expertName,
          delegationScope: binding.delegationScope,
        });
        await persistCorrelationBestEffort(scope, {
          ...baseRecord,
          taskId: receipt.taskId ?? null,
          status: 'accepted',
          updatedAt: new Date(now()).toISOString(),
        });
        await syncSessionTaskBestEffort(scope, {
          sessionId: binding.sessionId,
          taskId: receipt.taskId,
          requestId,
          expertId: binding.expertId,
          expertName,
          status: receipt.status ?? 'accepted',
          runGeneration: receipt.runGeneration,
          createdAt: receipt.acceptedAt ?? createdAt,
          updatedAt: new Date(now()).toISOString(),
        });
        return Object.freeze({
          ...receipt,
          requestId,
          originSessionRef: binding.sessionId,
          expertId: binding.expertId,
          ...(expertName ? { expertName } : {}),
        });
      } catch (error) {
        if (error instanceof ExpertsError && error.code === 'EXPERT_ACCEPTANCE_UNKNOWN') {
          await persistCorrelationBestEffort(scope, {
            ...baseRecord,
            status: 'unknown',
            updatedAt: new Date(now()).toISOString(),
          });
          throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', error.message, {
            status: 503,
            retryable: true,
            details: { ...(error.details ?? {}), requestId },
          });
        }
        await persistCorrelationBestEffort(scope, {
          ...baseRecord,
          status: 'rejected',
          updatedAt: new Date(now()).toISOString(),
        });
        throw error;
      }
    } finally {
      inFlightDeliveries.delete(deliveryKey);
    }
  }

  // Authoritative readback & cancel remain available even when dispatchEnabled is false (§5 / §9.2).
  async function reconcileByRequestInternal({ requestId, fixedScope = null, onReconciled, onNotFound }) {
    if (!isNonEmptyString(requestId)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'requestId is required');
    }
    const cleanId = requestId.trim();
    const scope = fixedScope ?? await ports.resolveScope();
    const startEpoch = scope.scopeEpoch;
    ports.assertScopeCurrent(startEpoch, scope);
    const deliveryKey = deriveCorrelationKey({ ...scope, requestId: cleanId });
    const unresolved = () => new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'Task request has overlapping outcomes; retry reconciliation shortly', {
      status: 503,
      retryable: true,
      details: { requestId: cleanId },
    });
    if (inFlightDeliveries.has(deliveryKey)) throw unresolved();

    // Register under the same local boundary as a 404 settlement. The network read runs after releasing it.
    const { observations, acceptedAtStart } = await runInRequestStorageBoundary(scope, () => {
      ports.assertScopeCurrent(startEpoch, scope);
      if (inFlightDeliveries.has(deliveryKey)) throw unresolved();
      const active = activeReadbacks.get(deliveryKey) ?? { readers: 0, accepted: 0 };
      activeReadbacks.set(deliveryKey, active);
      active.readers += 1;
      return { observations: active, acceptedAtStart: active.accepted };
    });
    try {
      let authoritative;
      let notFound;
      try {
        authoritative = await ports.getDelegraTaskByRequest({ scope, requestId: cleanId });
      } catch (error) {
        if (!(error instanceof ExpertsError) || error.code !== 'EXPERT_TASK_NOT_FOUND') throw error;
        notFound = error;
      }
      const assertReadbackCurrent = () => {
        ports.assertScopeCurrent(startEpoch, scope);
        if (inFlightDeliveries.has(deliveryKey)
          || (notFound && (observations.readers > 1 || observations.accepted !== acceptedAtStart))) {
          throw unresolved();
        }
      };
      const assertActiveReadback = async () => {
        await ports.assertIamIdentityCurrent?.(startEpoch, scope);
        assertReadbackCurrent();
      };
      await assertActiveReadback();
      if (!notFound) noteAccepted(deliveryKey);

      const current = await runInRequestStorageBoundary(scope, async () => {
        assertReadbackCurrent();
        let record = null;
        try {
          record = await readCorrelationFromStorage(scope, cleanId);
        } catch {
          // Preserve authorized readback and keep a potentially unsettled local row discoverable.
          assertReadbackCurrent();
          if (!notFound) await syncPendingIndex(scope, cleanId, 'unknown');
        }
        assertReadbackCurrent();
        if (notFound) {
          if (isPendingStatus(record?.status)) {
            // A 404 can hide a committed task under its ACL. Keep the index for one more lookup.
            await writeCorrelationBestEffort(scope, {
              ...record,
              status: 'not_found',
              updatedAt: new Date(now()).toISOString(),
            }, { preservePendingIndex: true });
          } else if (record?.status === 'not_found') {
            await syncPendingIndex(scope, cleanId, 'not_found');
          }
          await assertActiveReadback();
          onNotFound?.();
          throw notFound;
        }
        if (record) {
          rememberTaskContext(scope, authoritative.taskId ?? record.taskId, {
            acceptedAt: authoritative.acceptedAt ?? record.createdAt,
            status: authoritative.status,
            runGeneration: authoritative.runGeneration,
            cancelRequested: authoritative.cancelRequested,
            originSessionRef: record.originSessionRef,
            expertId: record.expertId,
            expertName: ports.resolveExpertName?.(scope.scopeEpoch, record.expertId) ?? null,
            delegationScope: record.delegationScope,
          });
          if (isReconcilableStatus(record.status)) {
            let reservationError = null;
            if (record.status === 'not_found') {
              // Restore recovery for a late acceptance. A durable accepted record also settles the request.
              try {
                await syncPendingIndex(scope, cleanId, 'unknown', { strict: true });
              } catch (error) {
                reservationError = error;
              }
              assertReadbackCurrent();
            }
            const persisted = await writeCorrelationBestEffort(scope, {
              ...record,
              taskId: authoritative.taskId ?? record.taskId,
              status: 'accepted',
              updatedAt: new Date(now()).toISOString(),
            });
            if (!persisted && reservationError) throw reservationError;
          }
        }
        return record;
      });
      await assertActiveReadback();
      if (current?.originSessionRef && (authoritative.taskId ?? current.taskId)) {
        await syncSessionTaskBestEffort(scope, {
          sessionId: current.originSessionRef,
          taskId: authoritative.taskId ?? current.taskId,
          requestId: cleanId,
          expertId: current.expertId,
          expertName: ports.resolveExpertName?.(scope.scopeEpoch, current.expertId) ?? null,
          status: authoritative.status ?? current.status,
          runGeneration: authoritative.runGeneration,
          createdAt: current.createdAt,
          updatedAt: new Date(now()).toISOString(),
        });
      }
      const result = Object.freeze({
        ...authoritative,
        correlation: current ? Object.freeze({ originSessionRef: current.originSessionRef, expertId: current.expertId }) : null,
      });
      onReconciled?.(result);
      return result;
    } finally {
      observations.readers -= 1;
      if (observations.readers === 0 && activeReadbacks.get(deliveryKey) === observations) {
        activeReadbacks.delete(deliveryKey);
      }
    }
  }

  async function reconcileByRequest({ requestId }) {
    return reconcileByRequestInternal({ requestId });
  }

  async function getTask({ taskId }) {
    if (!isNonEmptyString(taskId)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'taskId is required');
    }
    const cleanTaskId = taskId.trim();
    const scope = await ports.resolveScope();
    const result = await ports.getDelegraTask({ scope, taskId: cleanTaskId });
    return applyTaskAttribution(result, await resolveTaskAttribution(scope, cleanTaskId));
  }

  async function getTaskResult({ taskId, attachmentId }) {
    if (!isNonEmptyString(taskId)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'taskId is required');
    }
    const cleanTaskId = taskId.trim();
    const scope = await ports.resolveScope();
    const result = await ports.getDelegraTaskResult({ scope, taskId: cleanTaskId, ...(attachmentId ? { attachmentId } : {}) });
    if (attachmentId) {
      await ports.assertIamIdentityCurrent?.(scope.scopeEpoch, scope);
      ports.assertScopeCurrent(scope.scopeEpoch, scope);
    }
    return applyTaskAttribution(result, await resolveTaskAttribution(scope, cleanTaskId));
  }

  async function followupTask({ taskId, ...rawBody }, { signal } = {}) {
    if (!ports.isDispatchEnabled?.()) {
      throw new ExpertsError('EXPERT_DISPATCH_DISABLED', 'Expert dispatch is disabled');
    }
    if (!isNonEmptyString(taskId)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'taskId is required');
    }
    const cleanTaskId = taskId.trim();
    const parsed = FollowupTaskBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', parsed.error);
    }
    const input = parsed.data;
    const scope = await ports.resolveScope();
    const requestId = input.requestId ?? generateRequestId();
    const knownContext = lookupTaskContext(scope, cleanTaskId);
    const payloadDigest = computeCanonicalDigest({
      taskId: cleanTaskId,
      taskText: input.taskText,
      reuseRefs: input.reuseRefs,
    });

    // 1. Evaluate Forge Policy outside the preference serial boundary (§3.6).
    return executeEgress({
      action: 'expert.followup',
      taskId: cleanTaskId,
      ...(knownContext ? {
        sessionId: knownContext.originSessionRef,
        expertId: knownContext.expertId,
        delegationScope: knownContext.delegationScope,
      } : {}),
      orgId: scope.orgId,
      payloadDigest,
      taskText: input.taskText,
      reuseRefs: input.reuseRefs,
      confirmationToken: input.confirmationToken,
      signal,
    }, async (assertEgressCurrent) => {
      assertEgressCurrent();
      return followupAdmitted(input, scope, cleanTaskId, requestId, knownContext, payloadDigest, assertEgressCurrent);
    });
  }

  async function followupAdmitted(input, scope, cleanTaskId, requestId, knownContext, payloadDigest, assertEgressCurrent) {
    const startEpoch = scope.scopeEpoch;

    // Fail closed if task context is absent (e.g. after restart before by-request reconciliation):
    // never persist placeholder identities or bypass preference/scope verification.
    if (!knownContext || !isNonEmptyString(knownContext.expertId) || !isNonEmptyString(knownContext.delegationScope)) {
      throw new ExpertsError('EXPERT_TASK_NOT_FOUND', 'Task context is unavailable; reconcile the task before sending follow-ups');
    }

    // 2. Persist minimal #247 request correlation BEFORE outbound followup delivery.
    const createdAt = new Date(now()).toISOString();
    const baseRecord = {
      schemaVersion: 1,
      requestId,
      instanceId: scope.instanceId,
      orgId: scope.orgId,
      issuer: scope.issuer,
      subject: scope.subject,
      originSessionRef: knownContext.originSessionRef,
      expertId: knownContext.expertId,
      delegationScope: knownContext.delegationScope,
      payloadDigest,
      taskId: cleanTaskId,
      status: 'pending_delivery',
      createdAt,
      updatedAt: createdAt,
    };
    const deliveryKey = deriveCorrelationKey({ ...scope, requestId });
    if (inFlightDeliveries.has(deliveryKey)) {
      throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'Follow-up request is already in flight; reconcile before retrying', {
        status: 503,
        retryable: true,
        details: { requestId },
      });
    }
    inFlightDeliveries.add(deliveryKey);
    try {
      if (input.requestId) {
        const existing = await readCorrelationFromStorage(scope, requestId);
        if (existing && existing.payloadDigest !== payloadDigest) {
          throw new ExpertsError('EXPERT_IDEMPOTENCY_CONFLICT', 'Follow-up requestId was already used with a different payload');
        }
      }
      await stagePendingCorrelation(scope, baseRecord);

      // 3. Final serialized re-verification in the preference boundary before outbound delivery (§3.6).
      try {
        await verifyInPreferenceBoundary({
          scope,
          startEpoch,
          expertId: knownContext.expertId,
          delegationScope: knownContext.delegationScope,
        });
        await ports.assertIamIdentityCurrent?.(startEpoch, scope);
        ports.assertScopeCurrent(startEpoch, scope);
        assertEgressCurrent();
      } catch (error) {
        await persistCorrelationBestEffort(scope, {
          ...baseRecord,
          status: 'aborted_before_delivery',
          updatedAt: new Date(now()).toISOString(),
        });
        throw error;
      }

      // 4. Outbound followup delivery with correlation status convergence.
      try {
        const receipt = await ports.createDelegraFollowup({
          scope,
          taskId: cleanTaskId,
          requestId,
          taskText: input.taskText,
          reuseRefs: input.reuseRefs,
          payloadDigest,
        });
        noteAccepted(deliveryKey);
        await persistCorrelationBestEffort(scope, {
          ...baseRecord,
          status: 'accepted',
          updatedAt: new Date(now()).toISOString(),
        });
        await syncSessionTaskBestEffort(scope, {
          sessionId: knownContext.originSessionRef,
          taskId: cleanTaskId,
          requestId,
          expertId: knownContext.expertId,
          expertName: ports.resolveExpertName?.(scope.scopeEpoch, knownContext.expertId) ?? null,
          status: receipt?.status ?? 'queued',
          runGeneration: receipt?.runGeneration,
          createdAt: knownContext.acceptedAt ?? createdAt,
          updatedAt: new Date(now()).toISOString(),
        });
        return receipt;
      } catch (error) {
        if (error instanceof ExpertsError && error.code === 'EXPERT_ACCEPTANCE_UNKNOWN') {
          await persistCorrelationBestEffort(scope, {
            ...baseRecord,
            status: 'unknown',
            updatedAt: new Date(now()).toISOString(),
          });
          throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', error.message, {
            status: 503,
            retryable: true,
            details: { ...(error.details ?? {}), requestId },
          });
        }
        await persistCorrelationBestEffort(scope, {
          ...baseRecord,
          status: 'rejected',
          updatedAt: new Date(now()).toISOString(),
        });
        throw error;
      }
    } finally {
      inFlightDeliveries.delete(deliveryKey);
    }
  }

  async function cancelTask({ taskId }) {
    if (!isNonEmptyString(taskId)) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'taskId is required');
    }
    const cleanTaskId = taskId.trim();
    const scope = await ports.resolveScope();
    const knownContext = lookupTaskContext(scope, cleanTaskId);
    try {
      const result = await ports.cancelDelegraTask({ scope, taskId: cleanTaskId });
      if (knownContext?.originSessionRef) {
        const terminalCancel = ['completed', 'succeeded', 'failed', 'cancelled', 'not_found'].includes(result?.status);
        const cancelStatus = terminalCancel ? result.status
          : (result?.cancelRequested === true || result?.status === 'cancelling' || result?.status === undefined
            ? 'cancelling' : result.status);
        await syncSessionTaskBestEffort(scope, {
          sessionId: knownContext.originSessionRef,
          taskId: cleanTaskId,
          expertId: knownContext.expertId,
          expertName: ports.resolveExpertName?.(scope.scopeEpoch, knownContext.expertId) ?? null,
          status: cancelStatus,
          runGeneration: result?.runGeneration,
          updatedAt: new Date(now()).toISOString(),
        });
      }
      return result;
    } catch (error) {
      if (knownContext?.originSessionRef && error instanceof ExpertsError && error.code === 'EXPERT_TASK_NOT_FOUND') {
        await syncSessionTaskBestEffort(scope, {
          sessionId: knownContext.originSessionRef,
          taskId: cleanTaskId,
          expertId: knownContext.expertId,
          status: 'not_found',
          updatedAt: new Date(now()).toISOString(),
        });
      }
      throw error;
    }
  }

  async function listSessionTasks({ sessionId } = {}) {
    if (!isNonEmptyString(sessionId) || sessionId.trim().length > 256) {
      throw new ExpertsError('EXPERT_REQUEST_INVALID', 'sessionId is required');
    }
    if (closed || !sessionTasksTable) {
      throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Session task list storage is unavailable', {
        retryable: true,
      });
    }
    const scope = await ports.resolveScope();
    const tasks = await readSessionTasks(scope, sessionId.trim());
    await ports.assertIamIdentityCurrent?.(scope.scopeEpoch, scope);
    ports.assertScopeCurrent(scope.scopeEpoch, scope);
    return Object.freeze({
      scopeEpoch: scope.scopeEpoch,
      items: Object.freeze(tasks.map((task) => Object.freeze({
        taskId: task.taskId,
        requestId: task.requestId,
        expertId: task.expertId,
        expertName: task.expertName ?? null,
        status: task.status,
        runGeneration: task.runGeneration ?? null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      }))),
    });
  }

  async function listPendingRequests() {
    const scope = await ports.resolveScope();
    const requestIds = await readPendingIndex(scope);
    const items = [];
    for (let idx = 0; idx < requestIds.length; idx += RECONCILE_CONCURRENCY) {
      const batch = requestIds.slice(idx, idx + RECONCILE_CONCURRENCY);
      const records = await Promise.all(batch.map((requestId) => readCorrelation(scope, requestId)));
      for (const record of records) {
        if (!record) continue;
        if (!isReconcilableStatus(record.status)) continue;
        items.push(Object.freeze({
          requestId: record.requestId,
          originSessionRef: record.originSessionRef,
          expertId: record.expertId,
          status: record.status,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
        }));
      }
    }
    await ports.assertIamIdentityCurrent?.(scope.scopeEpoch, scope);
    ports.assertScopeCurrent(scope.scopeEpoch, scope);
    return Object.freeze({ scopeEpoch: scope.scopeEpoch, items: Object.freeze(items) });
  }

  function withTimeout(promise, ms) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new ExpertsError('EXPERT_DIRECTORY_UNAVAILABLE', 'Pending task reconciliation timed out', { retryable: true }));
      }, ms);
    });
    // NOTE: Promise.race bounds the HTTP wait window without cancelling an in-flight
    // upstream by-request read (idempotent GET); timed-out IDs stay in stillPending for next pass.
    return Promise.race([promise, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  // Startup/reconnect recovery (#247): reconciles indexed request IDs
  // against Delegra via by-request with per-scope in-flight dedup, bounded concurrency,
  // and per-call timeout, without ever blindly re-sending createDelegraTask.
  async function reconcilePendingRequests() {
    const scope = await ports.resolveScope();
    const startEpoch = scope.scopeEpoch;
    const scopeKey = derivePendingIndexKey(scope);
    const passKey = `${scopeKey}:${startEpoch}`;
    const existingPass = inFlightReconciles.get(passKey);
    if (existingPass) {
      const result = await existingPass;
      await ports.assertIamIdentityCurrent?.(startEpoch, scope);
      ports.assertScopeCurrent(startEpoch, scope);
      return result;
    }

    const isScopeStillCurrent = () => {
      try {
        ports.assertScopeCurrent(startEpoch, scope);
        return true;
      } catch {
        return false;
      }
    };

    const pass = (async () => {
      const requestIds = await readPendingIndex(scope);
      const reconciled = [];
      const notFound = [];
      const stillPending = [];

      const reconcileOne = async (requestId) => {
        if (!isScopeStillCurrent()) {
          stillPending.push(requestId);
          return;
        }
        const readKey = deriveCorrelationKey({ ...scope, requestId });
        const existingReads = inFlightReconcileReadsByScope.get(scopeKey);
        if (inFlightDeliveries.has(readKey)
          || existingReads?.has(readKey)
          || (existingReads?.size ?? 0) >= RECONCILE_CONCURRENCY) {
          stillPending.push(requestId);
          return;
        }
        let record;
        try {
          record = await runInRequestStorageBoundary(scope, async () => {
            ports.assertScopeCurrent(startEpoch, scope);
            const current = await readCorrelationFromStorage(scope, requestId);
            ports.assertScopeCurrent(startEpoch, scope);
            if (inFlightDeliveries.has(readKey)) {
              throw new ExpertsError('EXPERT_ACCEPTANCE_UNKNOWN', 'Task delivery is still in flight', { retryable: true });
            }
            if (isReconcilableStatus(current?.status)) return current;
            await syncPendingIndex(scope, requestId, 'accepted');
            return null;
          });
        } catch {
          stillPending.push(requestId);
          return;
        }
        if (!record) return;
        let activeReads = inFlightReconcileReadsByScope.get(scopeKey);
        if (!activeReads) {
          activeReads = new Set();
          inFlightReconcileReadsByScope.set(scopeKey, activeReads);
        }
        if (activeReads.has(readKey) || activeReads.size >= RECONCILE_CONCURRENCY) {
          stillPending.push(requestId);
          return;
        }
        let notified = false;
        const buildAndNotify = (result) => {
          if (!isScopeStillCurrent()) return null;
          const entry = Object.freeze({
            requestId,
            taskId: result?.taskId ?? record.taskId ?? null,
            status: result?.status ?? 'queued',
            ...(Number.isInteger(result?.runGeneration) ? { runGeneration: result.runGeneration } : {}),
            originSessionRef: record.originSessionRef,
            expertId: record.expertId,
          });
          if (!notified) {
            notified = true;
            try { ports.onTaskReconciled?.({ ...entry, scope }); } catch { /* best effort */ }
          }
          return entry;
        };
        const notifyNotFoundOnce = () => {
          if (notified || !isScopeStillCurrent()) return;
          notified = true;
          try {
            ports.onTaskReconciled?.({
              requestId,
              taskId: null,
              status: 'not_found',
              notFound: true,
              scope,
            });
          } catch { /* best effort */ }
        };
        try {
          activeReads.add(readKey);
          const readPromise = reconcileByRequestInternal({
            requestId,
            fixedScope: scope,
            onReconciled: buildAndNotify,
            onNotFound: notifyNotFoundOnce,
          }).finally(() => {
            activeReads.delete(readKey);
            if (activeReads.size === 0 && inFlightReconcileReadsByScope.get(scopeKey) === activeReads) {
              inFlightReconcileReadsByScope.delete(scopeKey);
            }
          });
          // Sink late rejections after timeout so timed-out background reads never cause unhandled rejections.
          readPromise.catch(() => {});
          const result = await withTimeout(readPromise, reconcileTimeoutMs);
          const entry = buildAndNotify(result);
          if (entry) reconciled.push(entry);
          else stillPending.push(requestId);
        } catch (error) {
          if (error instanceof ExpertsError && error.code === 'EXPERT_TASK_NOT_FOUND' && !inFlightDeliveries.has(readKey) && isScopeStillCurrent()) {
            notFound.push(requestId);
          } else {
            stillPending.push(requestId);
          }
        }
      };

      for (let idx = 0; idx < requestIds.length; idx += RECONCILE_CONCURRENCY) {
        const batch = requestIds.slice(idx, idx + RECONCILE_CONCURRENCY);
        await Promise.all(batch.map((requestId) => reconcileOne(requestId)));
      }

      if (requestIds.length > 0) {
        ports.assertScopeCurrent(startEpoch, scope);
        // IAM can switch while Delegra reads are in flight, before another route updates our epoch.
        await ports.resolveScope();
      }
      return Object.freeze({
        reconciled: Object.freeze(reconciled),
        notFound: Object.freeze(notFound),
        stillPending: Object.freeze(stillPending),
      });
    })().finally(() => {
      if (inFlightReconciles.get(passKey) === pass) inFlightReconciles.delete(passKey);
    });

    inFlightReconciles.set(passKey, pass);
    const result = await pass;
    await ports.assertIamIdentityCurrent?.(startEpoch, scope);
    ports.assertScopeCurrent(startEpoch, scope);
    return result;
  }

  return Object.freeze({
    open,
    close,
    dispatchTask,
    getContinuation,
    reconcileByRequest,
    listSessionTasks,
    listPendingRequests,
    reconcilePendingRequests,
    getTask,
    getTaskResult,
    followupTask,
    cancelTask,
    getCorrelation: (scope, requestId) => readCorrelation(scope, requestId),
  });
}
