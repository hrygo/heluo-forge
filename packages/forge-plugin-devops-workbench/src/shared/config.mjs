/**
 * `@heluo/forge-plugin-devops-workbench` 配置校验、环境变量读取与 Standard-Schema 定义。
 *
 * 严格遵循零内置 Mock 与纯 IAM 统一认证红线：
 *   1. 公版仅保留脱敏占位符（PLACEHOLDER_API_BASE_URL），绝不硬编码任何真实企业内网域名；
 *   2. 认证方式固定为企业账号（IAM），拒绝任何 mock/credential/分队/明文凭据字段；
 *   3. 支持 3 层内网快速切换：本机连接配置覆写 > 插件配置 (apiBaseUrl) > 环境变量 (FORGE_DEVOPS_DOP_ENDPOINT / FORGE_DEVOPS_TIMEOUT_MS)。
 */

export const PLACEHOLDER_API_BASE_URL = 'https://dop.corp.example';

export const ENV_KEYS = Object.freeze({
  apiBaseUrl: Object.freeze(['FORGE_DEVOPS_DOP_ENDPOINT']),
  requestTimeoutMs: Object.freeze(['FORGE_DEVOPS_TIMEOUT_MS']),
});

export const EKB_ENV_KEYS = Object.freeze({
  tenantId: 'HELUO_EKB_TENANT_ID',
  appId: 'HELUO_EKB_APP_ID',
  userId: 'HELUO_EKB_USER_ID',
  requirementKbIds: 'HELUO_EKB_REQ_KB_ID',
  architectureKbIds: 'HELUO_EKB_ARCH_KB_ID',
  ipPort: 'HELUO_EKB_IP_PORT',
  minScore: 'HELUO_EKB_MIN_SCORE',
});

export const DEFAULT_EKB_IP_PORT = '127.0.0.1:80';
export const DEFAULT_EKB_MIN_SCORE = 0.35;
export const DEFAULT_EKB_CONFIG = Object.freeze({
  tenantId: '741322260231425739',
  appId: 'AIH',
  userId: '',
  requirementKbIds: Object.freeze(['782631951489780631']),
  architectureKbIds: Object.freeze(['794513712233657097']),
  ipPort: DEFAULT_EKB_IP_PORT,
  minScore: DEFAULT_EKB_MIN_SCORE,
});

const NUMERIC_ID_RE = /^\d{6,30}$/u;
const EKB_ALLOWED_KEYS = new Set([
  'tenantId',
  'appId',
  'userId',
  'requirementKbIds',
  'architectureKbIds',
  'ipPort',
  'minScore',
]);
const EKB_FORBIDDEN_KEYS = new Set([
  'token',
  'accessKey',
  'secretKey',
  'secret',
  'password',
  'apiKey',
  'authorization',
]);

export const CONFIG_FIELDS = Object.freeze([
  'enabled',
  'apiBaseUrl',
  'requestTimeoutMs',
]);

export const DEFAULTS = Object.freeze({
  enabled: true,
  apiBaseUrl: '',
  authMode: 'iam',
  requestTimeoutMs: 10000,
});

const FORBIDDEN_KEYS = new Set([
  'allowMock',
  'allow_mock',
  'mock',
  'mockMode',
  'mock_mode',
  'mockEndpoint',
  'fixture',
  'fixturesDir',
  'credentialRef',
  'squadId',
  'activeSquadId',
  'squad',
  'token',
  'authorization',
  'Authorization',
  'secret',
  'password',
]);

const ALLOWED_SET = new Set([...CONFIG_FIELDS, 'authMode', 'ekb']);

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseKbIdList(rawValue, pathName, issues) {
  const arr = Array.isArray(rawValue)
    ? rawValue
    : (typeof rawValue === 'string'
      ? rawValue.split(',').map((s) => s.trim()).filter(Boolean)
      : null);
  if (!arr) {
    issues.push(issue(pathName, `${pathName} must be an array of numeric knowledge base ID strings`));
    return [];
  }
  const normalized = [];
  for (const item of arr) {
    const str = String(item ?? '').trim();
    if (!NUMERIC_ID_RE.test(str)) {
      issues.push(issue(pathName, `${pathName} entries must be pure numeric IDs (6-30 digits, do not join tenantId with '-')`));
      continue;
    }
    if (!normalized.includes(str)) normalized.push(str);
  }
  return Object.freeze(normalized);
}

function validateEkbConfigResult(rawEkb) {
  const issues = [];
  if (!isPlainObject(rawEkb)) {
    issues.push(issue('ekb', 'ekb config must be a plain object'));
    return { issues };
  }
  for (const key of Object.keys(rawEkb)) {
    if (EKB_FORBIDDEN_KEYS.has(key)) {
      issues.push(issue(`ekb.${key}`, `forbidden ekb config field: ${key}`));
    } else if (!EKB_ALLOWED_KEYS.has(key)) {
      issues.push(issue(`ekb.${key}`, `unknown ekb config field: ${key}`));
    }
  }

  let tenantId = '';
  if (rawEkb.tenantId !== undefined && rawEkb.tenantId !== null && String(rawEkb.tenantId).trim() !== '') {
    tenantId = String(rawEkb.tenantId).trim();
    if (!NUMERIC_ID_RE.test(tenantId)) {
      issues.push(issue('ekb.tenantId', 'ekb.tenantId must be a 6-30 digit numeric string'));
    }
  }

  let appId = '';
  if (rawEkb.appId !== undefined && rawEkb.appId !== null && String(rawEkb.appId).trim() !== '') {
    appId = String(rawEkb.appId).trim();
    if (appId.length > 64) {
      issues.push(issue('ekb.appId', 'ekb.appId must not exceed 64 characters'));
    }
  }

  let userId = '';
  if (rawEkb.userId !== undefined && rawEkb.userId !== null && String(rawEkb.userId).trim() !== '') {
    userId = String(rawEkb.userId).trim();
    if (userId.length > 128) {
      issues.push(issue('ekb.userId', 'ekb.userId must not exceed 128 characters'));
    }
  }

  const requirementKbIds = rawEkb.requirementKbIds !== undefined && rawEkb.requirementKbIds !== null
    ? parseKbIdList(rawEkb.requirementKbIds, 'ekb.requirementKbIds', issues)
    : Object.freeze([]);

  const architectureKbIds = rawEkb.architectureKbIds !== undefined && rawEkb.architectureKbIds !== null
    ? parseKbIdList(rawEkb.architectureKbIds, 'ekb.architectureKbIds', issues)
    : Object.freeze([]);

  let ipPort = '';
  if (rawEkb.ipPort !== undefined && rawEkb.ipPort !== null && String(rawEkb.ipPort).trim() !== '') {
    ipPort = String(rawEkb.ipPort).trim();
    if (ipPort.length > 128) {
      issues.push(issue('ekb.ipPort', 'ekb.ipPort must not exceed 128 characters'));
    }
  }

  let minScore;
  if (rawEkb.minScore !== undefined && rawEkb.minScore !== null && rawEkb.minScore !== '') {
    const scoreNum = Number(rawEkb.minScore);
    if (!Number.isFinite(scoreNum) || scoreNum < 0 || scoreNum > 1) {
      issues.push(issue('ekb.minScore', 'ekb.minScore must be a finite number between 0 and 1'));
    } else {
      minScore = scoreNum;
    }
  }

  if (issues.length > 0) return { issues };
  return {
    value: Object.freeze({
      tenantId,
      appId,
      userId,
      requirementKbIds,
      architectureKbIds,
      ipPort,
      minScore,
    }),
  };
}

/**
 * 判定给定基准 URL 是否指向本机回环地址（仅用于 UI 渲染只读防混淆提示，不改变取数行为）。
 *
 * @param {string} urlString
 * @returns {boolean}
 */
export function isLoopbackUrl(urlString) {
  if (typeof urlString !== 'string' || urlString.trim() === '') return false;
  try {
    const parsed = new URL(urlString);
    const host = parsed.hostname.toLowerCase();
    // Node.js WHATWG URL.hostname 对 IPv6 字面量保留方括号（如 "[::1]"）
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function issue(path, message) {
  return { path: [path], message };
}

/**
 * 校验并标准化工作台配置；若失败返回 issues 数组。
 *
 * @param {unknown} raw
 * @returns {{ value: object } | { issues: Array<{ path: string[], message: string }> }}
 */
export function validateConfigResult(raw) {
  const input = raw === undefined || raw === null ? {} : raw;
  if (!isPlainObject(input)) {
    return { issues: [issue('config', 'workbench config must be a plain object')] };
  }

  const issues = [];
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEYS.has(key)) {
      issues.push(issue(key, `forbidden config field: ${key}`));
    } else if (!ALLOWED_SET.has(key)) {
      issues.push(issue(key, `unknown config field: ${key}`));
    }
  }

  const enabled = input.enabled === undefined ? DEFAULTS.enabled : input.enabled;
  if (typeof enabled !== 'boolean') {
    issues.push(issue('enabled', 'enabled must be a boolean'));
  }

  const rawAuthMode = input.authMode === undefined ? 'iam' : input.authMode;
  if (rawAuthMode !== 'iam') {
    issues.push(issue('authMode', "authMode must be 'iam' (unified enterprise IAM authentication only)"));
  }

  let apiBaseUrl = input.apiBaseUrl === undefined ? DEFAULTS.apiBaseUrl : input.apiBaseUrl;
  if (typeof apiBaseUrl !== 'string') {
    issues.push(issue('apiBaseUrl', 'apiBaseUrl must be a string'));
    apiBaseUrl = '';
  } else {
    apiBaseUrl = apiBaseUrl.trim();
    if (apiBaseUrl !== '') {
      try {
        const parsed = new URL(apiBaseUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          issues.push(issue('apiBaseUrl', 'apiBaseUrl must use http: or https: scheme'));
        }
        if (parsed.username !== '' || parsed.password !== '') {
          issues.push(issue('apiBaseUrl', 'apiBaseUrl must not contain userinfo'));
        }
        if (parsed.search !== '' || parsed.hash !== '') {
          issues.push(issue('apiBaseUrl', 'apiBaseUrl must not contain query string or hash'));
        }
        if (issues.length === 0) {
          const pathPart = parsed.pathname.replace(/\/+$/u, '');
          apiBaseUrl = `${parsed.origin}${pathPart === '/' ? '' : pathPart}`;
        }
      } catch {
        issues.push(issue('apiBaseUrl', 'apiBaseUrl must be a valid URL'));
      }
    }
  }

  const requestTimeoutMs = input.requestTimeoutMs === undefined
    ? DEFAULTS.requestTimeoutMs
    : input.requestTimeoutMs;
  if (
    typeof requestTimeoutMs !== 'number'
    || !Number.isInteger(requestTimeoutMs)
    || requestTimeoutMs < 1000
    || requestTimeoutMs > 60000
  ) {
    issues.push(issue('requestTimeoutMs', 'requestTimeoutMs must be an integer between 1000 and 60000'));
  }

  let validatedEkb;
  if (input.ekb !== undefined && input.ekb !== null) {
    const ekbRes = validateEkbConfigResult(input.ekb);
    if ('issues' in ekbRes) {
      issues.push(...ekbRes.issues);
    } else {
      validatedEkb = ekbRes.value;
    }
  }

  if (issues.length > 0) return { issues };

  const baseNormalized = {
    enabled,
    apiBaseUrl,
    authMode: 'iam',
    requestTimeoutMs,
  };
  if (validatedEkb) {
    baseNormalized.ekb = validatedEkb;
  }

  return {
    value: Object.freeze(baseNormalized),
  };
}

/**
 * 同步校验并返回规范化配置；不合法直接抛出 TypeError（Fail-Closed）。
 *
 * @param {unknown} raw
 * @returns {Readonly<{ enabled: boolean, apiBaseUrl: string, authMode: 'iam', requestTimeoutMs: number }>}
 */
export function validateConfig(raw) {
  const result = validateConfigResult(raw);
  if ('issues' in result) {
    const summary = result.issues.map((item) => `${item.path.join('.')}: ${item.message}`).join('; ');
    throw new TypeError(`Invalid workbench config: ${summary}`);
  }
  return result.value;
}

export const normalizeConfig = validateConfig;

/**
 * 从环境变量解析 DOP 工作台连接配置（直接复用 @heluo/forge-plugin-devops 的 FORGE_DEVOPS_DOP_ENDPOINT / FORGE_DEVOPS_TIMEOUT_MS），
 * 用于企业内网统一切换，格式不合法的环境变量不盲用。
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveEnvConfig(env = process.env) {
  const src = env && typeof env === 'object' ? env : {};
  let apiBaseUrl = '';
  let matchedEnvKey = '';
  let requestTimeoutMs;
  const matchedEnvKeys = [];
  const invalidEnvKeys = [];

  for (const key of ENV_KEYS.apiBaseUrl) {
    const raw = src[key];
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const res = validateConfigResult({ apiBaseUrl: raw.trim() });
    if ('value' in res && res.value.apiBaseUrl !== '') {
      apiBaseUrl = res.value.apiBaseUrl;
      matchedEnvKey = key;
      matchedEnvKeys.push(key);
      break;
    }
    invalidEnvKeys.push(key);
  }

  for (const key of ENV_KEYS.requestTimeoutMs) {
    const raw = src[key];
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const num = Number(raw.trim());
    const res = validateConfigResult({ requestTimeoutMs: num });
    if ('value' in res) {
      requestTimeoutMs = res.value.requestTimeoutMs;
      matchedEnvKeys.push(key);
      break;
    }
    invalidEnvKeys.push(key);
  }

  const ekbDraft = {};
  const ekbValidKeys = [];
  for (const [field, envKey] of Object.entries(EKB_ENV_KEYS)) {
    const raw = src[envKey];
    if (typeof raw !== 'string' || raw.trim() === '') continue;
    const trimmed = raw.trim();
    const candidate = {};
    if (field === 'requirementKbIds' || field === 'architectureKbIds') {
      candidate[field] = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (field === 'minScore') {
      candidate[field] = Number(trimmed);
    } else {
      candidate[field] = trimmed;
    }
    const check = validateEkbConfigResult(candidate);
    if ('issues' in check) {
      invalidEnvKeys.push(envKey);
    } else {
      ekbDraft[field] = check.value[field];
      ekbValidKeys.push(envKey);
    }
  }

  let ekb = null;
  if (ekbValidKeys.length > 0) {
    const mergedEkb = validateEkbConfigResult(ekbDraft);
    if ('value' in mergedEkb) {
      ekb = mergedEkb.value;
      matchedEnvKeys.push(...ekbValidKeys);
    }
  }

  return Object.freeze({
    apiBaseUrl,
    requestTimeoutMs,
    matchedEnvKey,
    matchedEnvKeys: Object.freeze(matchedEnvKeys),
    invalidEnvKeys: Object.freeze(invalidEnvKeys),
    ekb,
  });
}

/**
 * 网络区域入口（issue #776）。企业底座把安装器判定的网络区域放在准入对象 `forgeEnterpriseBase`
 * 的 `network` 字段上公布，`entry` 是当前区域的 DOP 入口，公布前已校验为 http(s) origin；
 * 区域未判定或记录不可信时为空串。校验只在底座做一次，本插件不重复、不猜、不补默认值。
 *
 * @param {object|null} [network] 准入对象的 `network` 字段
 * @returns {string}
 */
export function networkZoneApiBaseUrl(network) {
  const entry = network?.entry;
  return typeof entry === 'string' ? entry : '';
}

/**
 * Cordis 兼容 Standard-Schema 对象。
 */
export const Config = Object.freeze({
  '~standard': Object.freeze({
    version: 1,
    vendor: 'heluo-forge',
    validate(input) {
      return validateConfigResult(input);
    },
  }),
});
