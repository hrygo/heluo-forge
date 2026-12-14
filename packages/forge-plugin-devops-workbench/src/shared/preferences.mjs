/**
 * DOP 工作台个人定制偏好持久化与校验（CORP-DSH-DESIGN-028 §4.1 & §6）。
 *
 * 严格约束：
 *   1. 拒绝遗留 squadId / activeSquadId / groupId 与任何凭据字段，仅允许个人布局与所选分队标识 activeTeamId；
 *   2. 只持久化 rolePreset、三大进展板/六大领域页签的显隐与排序（默认展示 requirement / dev / delivery / insight）及 activeTeamId，绝不混存凭据或业务正文。
 */
import { ERROR_CODES, WorkbenchError } from './errors.mjs';

export const BOARD_KEYS = Object.freeze(['requirement', 'implementation', 'project']);
export const DOMAIN_KEYS = Object.freeze(['requirement', 'project', 'dev', 'test', 'delivery', 'insight']);
export const DEFAULT_VISIBLE_DOMAINS = Object.freeze(['requirement', 'dev', 'delivery', 'insight']);
export const LEGACY_DOMAIN_ALIASES = Object.freeze({
  efficiency: 'insight',
});

export const ROLE_PRESETS = Object.freeze({
  biz_mgr: Object.freeze({
    visibleBoards: ['requirement', 'project'],
    boardOrder: ['requirement', 'project', 'implementation'],
    visibleDomains: [...DEFAULT_VISIBLE_DOMAINS],
    domainOrder: ['requirement', 'project', 'test', 'dev', 'delivery', 'insight'],
  }),
  req_mgr: Object.freeze({
    visibleBoards: ['requirement', 'implementation', 'project'],
    boardOrder: ['requirement', 'implementation', 'project'],
    visibleDomains: [...DEFAULT_VISIBLE_DOMAINS],
    domainOrder: ['requirement', 'project', 'dev', 'test', 'delivery', 'insight'],
  }),
  dev_owner: Object.freeze({
    visibleBoards: ['implementation', 'requirement', 'project'],
    boardOrder: ['implementation', 'requirement', 'project'],
    visibleDomains: [...DEFAULT_VISIBLE_DOMAINS],
    domainOrder: ['requirement', 'dev', 'delivery', 'test', 'project', 'insight'],
  }),
  tech_lead: Object.freeze({
    visibleBoards: ['project', 'implementation', 'requirement'],
    boardOrder: ['project', 'implementation', 'requirement'],
    visibleDomains: [...DEFAULT_VISIBLE_DOMAINS],
    domainOrder: ['requirement', 'project', 'dev', 'delivery', 'insight', 'test'],
  }),
  custom: null,
});

export const VALID_ROLE_PRESETS = Object.freeze(Object.keys(ROLE_PRESETS));

export const DEFAULT_PREFERENCES = Object.freeze({
  rolePreset: 'req_mgr',
  visibleBoards: Object.freeze(['requirement', 'implementation', 'project']),
  boardOrder: Object.freeze(['requirement', 'implementation', 'project']),
  visibleDomains: DEFAULT_VISIBLE_DOMAINS,
  domainOrder: Object.freeze(['requirement', 'project', 'dev', 'test', 'delivery', 'insight']),
  activeTeamId: '',
});

const ALLOWED_PATCH_KEYS = new Set([
  'rolePreset',
  'visibleBoards',
  'boardOrder',
  'visibleDomains',
  'domainOrder',
  'activeTeamId',
]);

const FORBIDDEN_PATCH_KEYS = new Set([
  'squadId',
  'activeSquadId',
  'squad',
  'teamId',
  'groupId',
  'token',
  'authorization',
  'credential',
  '_tk',
]);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function resolveAlias(item, aliases) {
  return aliases && Object.prototype.hasOwnProperty.call(aliases, item) ? aliases[item] : item;
}

function normalizeOrder(list, validPool, fieldName, aliases = null) {
  if (!Array.isArray(list)) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${fieldName} 必须为数组`);
  }
  const poolSet = new Set(validPool);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${fieldName} 包含未定义标识: ${String(item)}`);
    }
    const mapped = resolveAlias(item, aliases);
    if (!poolSet.has(mapped)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${fieldName} 包含未定义标识: ${String(item)}`);
    }
    if (!seen.has(mapped)) {
      seen.add(mapped);
      out.push(mapped);
    }
  }
  for (const fallback of validPool) {
    if (!seen.has(fallback)) out.push(fallback);
  }
  return out;
}

function normalizeSubset(list, validPool, fieldName, minCount = 0, aliases = null) {
  if (!Array.isArray(list)) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${fieldName} 必须为数组`);
  }
  const poolSet = new Set(validPool);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${fieldName} 包含未定义标识: ${String(item)}`);
    }
    const mapped = resolveAlias(item, aliases);
    if (!poolSet.has(mapped)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${fieldName} 包含未定义标识: ${String(item)}`);
    }
    if (!seen.has(mapped)) {
      seen.add(mapped);
      out.push(mapped);
    }
  }
  if (out.length < minCount) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${fieldName} 至少需要保留 ${minCount} 项`);
  }
  return out;
}

/**
 * 校验并合并用户定制偏好补丁。
 *
 * @param {unknown} input
 * @param {object} [base]
 */
export function validatePreferencesPatch(input, base = DEFAULT_PREFERENCES) {
  if (!isPlainObject(input)) {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '定制参数必须为对象');
  }
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_PATCH_KEYS.has(key) || !ALLOWED_PATCH_KEYS.has(key)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不允许的定制字段: ${key}`);
    }
  }

  let rolePreset = base.rolePreset ?? DEFAULT_PREFERENCES.rolePreset;
  let visibleBoards = [...(base.visibleBoards ?? DEFAULT_PREFERENCES.visibleBoards)];
  let boardOrder = [...(base.boardOrder ?? DEFAULT_PREFERENCES.boardOrder)];
  let visibleDomains = normalizeSubset(
    base.visibleDomains ?? DEFAULT_PREFERENCES.visibleDomains,
    DOMAIN_KEYS,
    'visibleDomains',
    1,
    LEGACY_DOMAIN_ALIASES,
  );
  let domainOrder = normalizeOrder(
    base.domainOrder ?? DEFAULT_PREFERENCES.domainOrder,
    DOMAIN_KEYS,
    'domainOrder',
    LEGACY_DOMAIN_ALIASES,
  );
  let activeTeamId = typeof base.activeTeamId === 'string' ? base.activeTeamId : DEFAULT_PREFERENCES.activeTeamId;

  if (input.rolePreset !== undefined) {
    if (!VALID_ROLE_PRESETS.includes(input.rolePreset)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `不支持的角色预设: ${String(input.rolePreset)}`);
    }
    rolePreset = input.rolePreset;
    const preset = ROLE_PRESETS[rolePreset];
    if (preset) {
      visibleBoards = [...preset.visibleBoards];
      boardOrder = [...preset.boardOrder];
      visibleDomains = [...preset.visibleDomains];
      domainOrder = [...preset.domainOrder];
    }
  }

  if (input.visibleBoards !== undefined) {
    visibleBoards = normalizeSubset(input.visibleBoards, BOARD_KEYS, 'visibleBoards', 0);
  }
  if (input.boardOrder !== undefined) {
    boardOrder = normalizeOrder(input.boardOrder, BOARD_KEYS, 'boardOrder');
  }
  if (input.visibleDomains !== undefined) {
    visibleDomains = normalizeSubset(input.visibleDomains, DOMAIN_KEYS, 'visibleDomains', 1, LEGACY_DOMAIN_ALIASES);
  }
  if (input.domainOrder !== undefined) {
    domainOrder = normalizeOrder(input.domainOrder, DOMAIN_KEYS, 'domainOrder', LEGACY_DOMAIN_ALIASES);
  }
  if (input.activeTeamId !== undefined) {
    if (typeof input.activeTeamId !== 'string') {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'activeTeamId 必须为字符串');
    }
    const cleanTeamId = input.activeTeamId.trim();
    if (cleanTeamId.length > 128 || /[\r\n\0]/u.test(cleanTeamId)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'activeTeamId 格式或长度不合法');
    }
    activeTeamId = cleanTeamId;
  }

  return Object.freeze({
    rolePreset,
    visibleBoards,
    boardOrder,
    visibleDomains,
    domainOrder,
    activeTeamId,
  });
}

/**
 * 将早期单域收敛期保存的内置预设偏好平滑升级为最新预设展示域；
 * custom 手工定制保持用户原选择不覆盖。
 *
 * @param {object} stored
 */
function migrateStoredPreferences(stored) {
  if (!isPlainObject(stored)) return stored;
  const preset = typeof stored.rolePreset === 'string' && stored.rolePreset !== 'custom'
    ? ROLE_PRESETS[stored.rolePreset]
    : null;
  if (
    preset
    && Array.isArray(stored.visibleDomains)
    && stored.visibleDomains.length === 1
    && stored.visibleDomains[0] === 'requirement'
  ) {
    return { ...stored, visibleDomains: [...preset.visibleDomains] };
  }
  return stored;
}

/**
 * 创建个人定制偏好存储。
 * 默认使用进程内存 Map 按 userKey 隔离；支持注入可选 storage（get/set）对接宿主持久化。
 */
export function createPreferencesStore({ storage = null } = {}) {
  const memory = new Map();

  async function get(userKey = 'default', { throwOnError = false } = {}) {
    const key = String(userKey || 'default');
    if (storage && typeof storage.get === 'function') {
      try {
        const stored = await storage.get(key);
        if (isPlainObject(stored)) {
          return validatePreferencesPatch(migrateStoredPreferences(stored), DEFAULT_PREFERENCES);
        }
      } catch (err) {
        if (throwOnError) {
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, '读取工作台已有定制偏好失败，已中止保存', {
            upstream: 'preferences-store',
            retryable: true,
            cause: err,
          });
        }
        // 只读查询失败回退默认布局，不阻塞工作台展示（CORP-DSH-DESIGN-028 §6）
      }
    }
    return memory.get(key) ?? DEFAULT_PREFERENCES;
  }

  async function save(userKey = 'default', patch = {}) {
    const key = String(userKey || 'default');
    const current = await get(key, { throwOnError: true });
    const next = validatePreferencesPatch(patch, current);
    if (storage && typeof storage.set === 'function') {
      try {
        await storage.set(key, next);
      } catch (err) {
        throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, '保存工作台定制偏好失败', {
          upstream: 'preferences-store',
          retryable: true,
          cause: err,
        });
      }
    }
    memory.set(key, next);
    return next;
  }

  function clear() {
    memory.clear();
  }

  return Object.freeze({ get, save, clear });
}
