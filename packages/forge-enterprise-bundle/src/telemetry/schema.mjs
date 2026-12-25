import { createHash } from 'node:crypto';

// One protocol for producer, queue and sender. The desktop archive carries this exact file.
const one = (...values) => value => values.includes(value);
const version = value => typeof value === 'string' && /^\d+\.\d+\.\d+(?:-(?:rc|alpha|beta|corp|dev|pre)(?:[.-]?\d+)*(?:\.corp\.\d+)?)?$/u.test(value);
const desktopVersion = value => version(value) || (typeof value === 'string' && /^\d+\.\d+\.\d+-test\.\d+$/u.test(value));
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
const duration = value => Number.isSafeInteger(value) && value >= 0;
const utc = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export const zone = one('dev', 'office');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
export const user = digest;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const error = one('timeout', 'network', 'stream', 'auth', 'denied', 'budget', 'limited', 'gateway', 'content', 'invalid', 'other');
const outcome = one('success', 'failed', 'cancelled', 'unknown');
export const modelIds = Object.freeze(['deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-pro', 'deepseek-v4-flash']);
export const known = one(
  '@heluo/forge-enterprise-bundle', '@heluo/forge-engineering-bundle',
  '@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee', '@heluo/forge-plugin-devops-workbench',
  '@heluo/forge-plugin-skills-manager', '@heluo/forge-plugin-experts', '@heluo/forge-plugin-xiaoyuan',
  '@heluo/forge-plugin-egm', '@heluo/forge-plugin-ppt-report',
  '@heluo/forge-plugin-desktop-actions', '@heluo/forge-plugin-market',
  'skills_search', 'skills_detail', 'skills_install', 'skills_toggle', 'skills_update', 'skills_uninstall',
  'forge_experts.delegate', 'forge_experts.followup', 'forge_experts.get_status', 'forge_experts.get_result',
  'forge_experts.reconcile', 'forge_experts.cancel', 'skill', 'bash', 'read', 'write', 'edit', 'grep', 'glob',
  ...modelIds, 'coremail',
);
const id = value => known(value) || (typeof value === 'string' && /^(?:private|custom):[0-9a-f]{16}$/u.test(value));
// Accept actual names, never paths, request URLs, multiline text or credential-shaped strings.
const name = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit
  && value === value.trim() && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\\?<>|]/u.test(value)
  && !/^(?:Bearer |Basic |sk-[\w-]{16}|(?:api[-_]?key|token|password)\s*[:=])/iu.test(value);
const skillName = value => name(value, 128) && !/^[.]|[/:*"]|[.]$/u.test(value);
export const modelName = value => name(value, 200) && !/^(?:[./~]|[a-z]:\/)|\/\/|(?:^|\/)\.\.?(?:\/|$)/iu.test(value)
  && !/^(?:private|custom):[0-9a-f]{16}$/u.test(value);
const modelId = value => id(value) || modelName(value);
const catalogId = value => typeof value === 'string' && /^(nacos|egm|skill):[a-f0-9]{32}$/u.test(value);
const assetId = value => id(value) || catalogId(value);

// Preserve the two existing catalog namespaces. Other sources and invocations
// before inventory is available share a stable name without claiming a provider.
export function catalogSkill(source, name) {
  if (!skillName(name)) return;
  const prefix = source === 'nacos' || source === 'egm' ? source : 'skill';
  return { skill_name: name, skill_id: prefix + ':' + createHash('sha256').update(name).digest('hex').slice(0, 32) };
}

const fields = {
  app: {
    action: one('install', 'launch', 'upgrade', 'crash', 'unclean_exit'), outcome,
    crash_source: one('workspace', 'status', 'runtime'),
    crash_reason: one('RENDERER_CRASHED', 'RENDERER_OOM', 'RENDERER_KILLED', 'RENDERER_ABNORMAL_EXIT',
      'RENDERER_LAUNCH_FAILED', 'RENDERER_INTEGRITY_FAILURE', 'RENDERER_GONE',
      'RUNTIME_EXIT', 'RUNTIME_SIGNAL', 'RUNTIME_SIGABRT', 'RUNTIME_SIGBUS', 'RUNTIME_SIGFPE',
      'RUNTIME_SIGILL', 'RUNTIME_SIGKILL', 'RUNTIME_SIGSEGV', 'RUNTIME_SIGTERM', 'RUNTIME_SIGTRAP'),
    exit_code: value => Number.isInteger(value) && value >= -2147483648 && value <= 4294967295,
    os_version: value => typeof value === 'string' && /^\d+(\.\d+){0,3}$/u.test(value),
    memory_bucket: one('lt8', '8-16', '16-32', '32-64', '64+'), previous_version: desktopVersion,
    electron_version: version, duration_ms: duration, error_code: error,
  },
  conversation: {
    session_created_count: count, active_session_count: count, hourly_active_session_count: count, session_key: digest,
    user_message_count: count, assistant_reply_count: count,
  },
  task: {
    task_type: one('turn', 'background_job', 'workflow', 'subagent', 'expert'),
    outcome: one('completed', 'failed', 'cancelled', 'blocked', 'truncated', 'interrupted', 'unknown'),
    duration_ms: duration, step_count: count, tool_call_count: count, error_code: error,
  },
  model: {
    model_id: modelId, purpose: one('inference', 'compaction'), duration_ms: duration, first_response_ms: duration,
    output_tokens: count, decode_ms: duration,
    outcome, retry_count: count, first_error_code: error, error_code: error,
    http_status: value => count(value) && value >= 100 && value <= 599,
  },
  inventory: {
    snapshot_id: uuid, asset_type: one('plugin', 'skill'), asset_id: assetId, skill_name: skillName, version,
    scope: one('profile', 'global', 'agents', 'preset', 'workspace'),
    source: one('bundle', 'suite', 'local', 'preset', 'nacos', 'egm', 'git', 'zip', 'unknown'),
    enabled: value => typeof value === 'boolean', asset_count: count,
  },
  usage: {
    feature_type: one('plugin', 'skill', 'tool', 'business'), feature_id: assetId, skill_name: skillName,
    action: one('open', 'call', 'explicit', 'auto', 'delegate', 'handoff', 'download'), count, failure_count: count,
  },
};
const required = {
  app: ['action', 'outcome'], conversation: [], task: ['task_type', 'outcome'],
  model: ['model_id', 'purpose', 'outcome', 'retry_count'],
  inventory: ['snapshot_id', 'asset_type'], usage: ['feature_type', 'feature_id', 'action', 'count'],
};

// Only the verified IAM projection may contribute these fields to the ES document.
const label = value => typeof value === 'string' && value.length <= 128 && value === value.trim()
  && /\p{L}/u.test(value) && /^[\p{L}\p{M}\p{N} .·'’&()（）【】、，,_\-–—]+$/u.test(value);
const employeeFields = {
  user_name: label, department: label, parent_department: label,
  work_no: value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u.test(value),
};
export function employeeLabels(profile) {
  const labels = {};
  const selected = { user_name: profile?.name, department: profile?.department, work_no: profile?.workNo };
  for (const [field, raw] of Object.entries(selected)) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (employeeFields[field](value)) labels[field] = value;
  }
  // IAM paths run from the root to the employee's department. Never send the path
  // or guess a parent when the last component disagrees with the current department.
  const path = profile?.departmentPath;
  if (labels.department && typeof path === 'string' && path.length <= 512) {
    const parts = path.trim().replace(/^\/|\/$/gu, '').split('/').map(part => part.trim());
    if (parts.every(Boolean) && parts.at(-1) === labels.department && label(parts.at(-2))) {
      labels.parent_department = parts.at(-2);
    }
  }
  return Object.keys(labels).length ? labels : undefined;
}

function valid(object, spec, keys) {
  return record(object) && keys.every(key => Object.hasOwn(object, key))
    && Object.entries(object).every(([key, value]) => Object.hasOwn(spec, key)
      && (typeof value !== 'string' || [label, modelId, skillName].includes(spec[key]) || Buffer.byteLength(value) <= 64) && spec[key](value));
}

export function validData(type, data) {
  if (!Object.hasOwn(fields, type) || !valid(data, fields[type], required[type])) return false;
  if (type === 'model' && (data.output_tokens !== undefined || data.decode_ms !== undefined)) {
    return data.outcome === 'success' && data.output_tokens > 0 && data.decode_ms > 0
      && data.decode_ms === data.duration_ms - data.first_response_ms;
  }
  if (type === 'app' && (data.crash_source || data.crash_reason || data.exit_code !== undefined)) {
    return data.action === 'crash' && data.outcome === 'failed' && Boolean(data.crash_source && data.crash_reason)
      && (data.crash_source === 'runtime') === data.crash_reason.startsWith('RUNTIME_');
  }
  if (type === 'inventory' || type === 'usage') {
    const inventory = type === 'inventory';
    const asset = inventory ? data.asset_id : data.feature_id;
    if (data.skill_name !== undefined || catalogId(asset)) {
      const source = inventory ? data.source : asset.split(':')[0];
      if ((inventory ? data.asset_type : data.feature_type) !== 'skill'
        || !catalogId(asset) || catalogSkill(source, data.skill_name)?.skill_id !== asset) return false;
    }
  }
  if (type === 'inventory') return data.asset_count === undefined
    ? Boolean(data.asset_id && data.scope && data.source) : Object.keys(data).length === 3;
  if (type === 'usage') return data.count > 0 && (data.failure_count ?? 0) <= data.count;
  if (type === 'conversation') {
    if (data.session_key === undefined) return Object.values(data).some(value => value > 0);
    return Object.keys(data).length === 2 && (data.active_session_count === 1 || data.hourly_active_session_count === 1);
  }
  return true;
}

const envelope = {
  schema_version: one(1), event_id: uuid, event_type: one(...Object.keys(fields)), timestamp: utc,
  install_id: uuid, user_id: user, network_zone: zone, app_version: desktopVersion, dsh_version: version,
  platform: one('darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'), data: record,
};
const requiredFields = Object.keys(envelope).filter(key => key !== 'user_id');
const unboundShell = { ...envelope, network_zone: value => value === null };
const documentFields = { ...envelope, ...employeeFields };
export function validEvent(event, { pendingZone = false, queued = false } = {}) {
  const app = event?.event_type === 'app';
  const pending = pendingZone && app && event.network_zone === null;
  const spec = pending ? unboundShell : (app || queued) ? envelope : documentFields;
  return valid(event, spec, requiredFields)
    && (app ? !Object.hasOwn(event, 'user_id') : user(event.user_id))
    && (!Object.hasOwn(event, 'parent_department') || Object.hasOwn(event, 'department'))
    && validData(event.event_type, event.data);
}

// The same fields drive the ES 7 index template. No dynamic asset names or arbitrary keys.
const mapping = spec => Object.fromEntries(Object.entries(spec).map(([key, check]) => [key, {
  type: check === count || check === duration || key === 'exit_code' ? 'long' : key === 'timestamp' ? 'date'
    : key === 'enabled' ? 'boolean' : key === 'schema_version' || key === 'http_status' ? 'integer' : 'keyword',
}]));
export const mappings = {
  dynamic: 'strict',
  properties: { ...mapping(documentFields), data: { type: 'object', dynamic: 'strict', properties: mapping(Object.assign({}, ...Object.values(fields))) } },
};
