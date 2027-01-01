/**
 * 受控 CLI 出口脱敏与有界截断纯内核（`@heluo/forge-enterprise-bundle/cli-runner/redaction`）。
 *
 * 零 `child_process`、零 `node:fs`、零 `process.env` 依赖，供 `@heluo/forge-plugin-devops` 与
 * `@heluo/forge-plugin-gitee` 通过企业底座 peer 依赖共用同一份脱敏、分类与截断实现，消除双侧漂移。
 *
 * 安全不变量（#926 / R8）：出口封口严格遵循 **先脱敏再截断**（`sealOutput`），避免跨截断边界的
 * 令牌被切成前缀残留而绕过逐字替换与形状兜底。
 */

/** 替换后的占位符：看得出被脱敏过，但看不出原值（长度也不泄露）。 */
export const REDACTED = '***';

/** 形状兜底：即使未显式点名凭据变量，输出中形似平台令牌的串仍统一抹掉。 */
export const SECRET_SHAPE = /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|gitee_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,})\b/g;

/** 代理 URL 内嵌凭据（双斜杠与 `@` 之间的用户口令段）不是令牌形状，但同样是凭据。 */
export const PROXY_CREDENTIALS = /(\/\/)[^/@\s]+@/g;

const GENERIC_ERROR_CREDENTIAL_KEYS = Object.freeze([
  'authorization',
  'x-devops-key',
  'x-api-key',
  'apikey',
  'api_key',
  'token',
  'access_token',
]);

function toText(value) {
  if (typeof value === 'string') return value;
  return value === null || value === undefined ? '' : String(value);
}

/**
 * 归一化待脱敏令牌列表：去空、去空白串、去重、长串优先（短令牌是长令牌子串时先换长串，
 * 不漏出长串后缀）。
 *
 * @param {string | Iterable<unknown> | null | undefined} values
 * @returns {string[]}
 */
export function normalizeTokens(values) {
  if (values === null || values === undefined) return [];
  const list = typeof values === 'string'
    ? [values]
    : Array.isArray(values)
      ? values
      : (typeof values[Symbol.iterator] === 'function' ? [...values] : []);
  const seen = [];
  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    const token = entry.trim();
    if (token.length === 0) continue;
    if (!seen.includes(token)) seen.push(token);
  }
  return seen.sort((left, right) => right.length - left.length);
}

/** 抹除代理 URL 中内嵌的用户凭据段，保留协议与主机便于网络排障。 */
export function redactProxyCredentials(text) {
  if (typeof text !== 'string' || text.length === 0) return text;
  PROXY_CREDENTIALS.lastIndex = 0;
  return text.replace(PROXY_CREDENTIALS, '$1***@');
}

/**
 * 出口脱敏：注入凭据逐字替换成 `***`（长串优先、`split/join` 不构造正则），
 * 再按平台令牌形状兜底，最后抹除代理内嵌凭据。
 *
 * @param {unknown} text
 * @param {string | Iterable<unknown> | null | undefined} [tokens]
 * @returns {string}
 */
export function scrubSecrets(text, tokens = []) {
  const source = toText(text);
  if (source.length === 0) return source;
  let scrubbed = source;
  for (const token of normalizeTokens(tokens)) {
    scrubbed = scrubbed.split(token).join(REDACTED);
  }
  SECRET_SHAPE.lastIndex = 0;
  return redactProxyCredentials(scrubbed.replace(SECRET_SHAPE, REDACTED));
}

/**
 * 脱敏分类：只报告「被替换的是哪一类凭据」，不保留原值（封闭词表）。
 *
 * @param {unknown} text 脱敏前的原始文本
 * @param {string | Iterable<unknown> | null | undefined} [tokens] 点名的令牌值
 * @returns {('token' | 'credential-url')[]}
 */
export function redactionKinds(text, tokens = []) {
  const source = toText(text);
  if (source.length === 0) return [];
  const kinds = [];
  const list = normalizeTokens(tokens);
  let hasToken = list.some((token) => source.includes(token));
  if (!hasToken) {
    SECRET_SHAPE.lastIndex = 0;
    hasToken = SECRET_SHAPE.test(source);
  }
  if (hasToken) kinds.push('token');
  PROXY_CREDENTIALS.lastIndex = 0;
  if (PROXY_CREDENTIALS.test(source)) kinds.push('credential-url');
  return kinds;
}

/**
 * 自动从环境/错误对象回收凭据值时的最小长度阈值：
 * 防止误配单字符或极短值（如 `"1"`、`"a"`、`"ok"`）在出口 `split/join` 替换时大面积污染结构化 JSON 输出。
 * 显式调用 `scrubSecrets(text, tokens)` 不受此阈值限制，保留调用方完全控制。
 */
export const MIN_CREDENTIAL_SCRUB_LENGTH = 4;

/**
 * 从多个环境对象中按凭据键名收集待脱敏值（每个来源在被覆盖前各收一份，出口一并抹除）。
 * 低于 `MIN_CREDENTIAL_SCRUB_LENGTH` 的极短值不纳入自动替换，避免误配污染 JSON 输出。
 *
 * @param {Iterable<string>} credentialEnvNames
 * @param {...(Record<string, unknown> | null | undefined)} sources
 * @returns {string[]}
 */
export function collectCredentialValues(credentialEnvNames, ...sources) {
  const names = [...new Set(Array.from(credentialEnvNames ?? []).filter((name) => typeof name === 'string' && name.length > 0))];
  const values = [];
  for (const source of sources) {
    if (source === null || typeof source !== 'object') continue;
    for (const name of names) {
      const value = source[name];
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.length >= MIN_CREDENTIAL_SCRUB_LENGTH) {
          values.push(trimmed);
        }
      }
    }
  }
  return values;
}

/**
 * 抛错路径凭据回收：托管解析器可能先取到新凭据再抛错，并把值写进错误对象字段或 `cause` 链。
 * 只按凭据键名递归收集字符串值（含 `Bearer ` 前缀剥离，且遵守 `MIN_CREDENTIAL_SCRUB_LENGTH`），
 * 深度与节点数设界，遇抛错 getter/Proxy 静默降级。
 *
 * @param {unknown} err
 * @param {Iterable<string>} [credentialEnvNames]
 * @returns {string[]}
 */
export function collectErrorCredentialValues(err, credentialEnvNames = []) {
  const values = [];
  const seen = new Set();
  const credentialKeys = new Set([
    ...GENERIC_ERROR_CREDENTIAL_KEYS,
    ...Array.from(credentialEnvNames ?? []).flatMap((name) => (
      typeof name === 'string' && name.length > 0 ? [name, name.toLowerCase()] : []
    )),
  ]);

  function visit(node, depth) {
    if (node === null || typeof node !== 'object' || depth > 4 || seen.has(node)) return;
    seen.add(node);
    if (seen.size > 64) return;
    let keys;
    try {
      keys = Object.keys(node);
    } catch {
      keys = [];
    }
    for (const key of keys) {
      let value;
      try {
        value = node[key];
      } catch {
        continue;
      }
      if (key === 'cause' && value !== null && typeof value === 'object') {
        visit(value, depth + 1);
        continue;
      }
      if (typeof value !== 'string' || value.length === 0) {
        if (value !== null && typeof value === 'object') visit(value, depth + 1);
        continue;
      }
      if (!credentialKeys.has(key.toLowerCase())) continue;
      const bearer = /^Bearer\s+(.+)$/i.exec(value);
      const candidate = (bearer ? bearer[1] : value).trim();
      if (candidate.length >= MIN_CREDENTIAL_SCRUB_LENGTH) {
        values.push(candidate);
      }
    }
    let cause;
    try {
      cause = node.cause;
    } catch {
      cause = null;
    }
    if (cause !== null && typeof cause === 'object') visit(cause, depth + 1);
    let aggregateErrors;
    try {
      aggregateErrors = node.errors;
    } catch {
      aggregateErrors = null;
    }
    if (Array.isArray(aggregateErrors)) {
      for (const child of aggregateErrors) visit(child, depth + 1);
    }
  }

  try {
    visit(err, 0);
  } catch {
    // 错误对象带抛错 getter 或 Proxy 时不得中断失败结果：已收集凭据照常用于脱敏。
  }
  return values;
}

/**
 * 按 UTF-8 字节上限截断，并清理末尾被切坏的多字节替换字符（`U+FFFD`）。
 *
 * @param {unknown} value
 * @param {number} limit
 * @returns {{ text: string, truncated: boolean }}
 */
export function capText(value, limit) {
  const text = toText(value);
  if (Buffer.byteLength(text, 'utf8') <= limit) return { text, truncated: false };
  let sliced = Buffer.from(text, 'utf8').subarray(0, limit).toString('utf8');
  if (sliced.endsWith('\uFFFD')) sliced = sliced.slice(0, -1);
  return { text: sliced, truncated: true };
}

/**
 * 出口封口：严格先脱敏再按字节截断，并同步给出脱敏状态与分类（供内容闸使用）。
 *
 * @param {unknown} value
 * @param {number} limit
 * @param {string | Iterable<unknown> | null | undefined} [tokens]
 * @returns {{ text: string, truncated: boolean, redacted: boolean, redactionKinds: string[] }}
 */
export function sealOutput(value, limit, tokens = []) {
  const raw = toText(value);
  const scrubbed = scrubSecrets(raw, tokens);
  const redacted = scrubbed !== raw;
  const kinds = redacted ? redactionKinds(raw, tokens) : [];
  const capped = capText(scrubbed, limit);
  return {
    text: capped.text,
    truncated: capped.truncated,
    redacted,
    redactionKinds: redacted ? (kinds.length > 0 ? kinds : ['unknown']) : [],
  };
}
