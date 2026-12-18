/**
 * 云文档插件的错误归一：把「宿主缺服务 / 换票被拒 / KSO 业务码 / 网络异常」收敛成
 * **四类可归因原因**（network / auth / permission / param），外加一个细分 `reason`。
 *
 * 设计 §2 的判据是「失败能归因到网络 / 授权 / 权限 / 参数四类之一，而不是笼统的调用失败」。
 * 因此 `kind` 只有这四个值；`reason` 才携带具体码（`DOCS_KEY_MISMATCH`、`KSO_403000001` 等），
 * 供日志与界面提示使用。二者不可混用：把「密钥不存在」塞进 `kind: 'network'` 会让用户
 * 按网络问题排查，而实际是他忘了写凭据库。
 */

/** 四类可归因原因。 */
export const KIND = Object.freeze({
  NETWORK: 'network',
  AUTH: 'auth',
  PERMISSION: 'permission',
  PARAM: 'param',
});

/** 细分原因（进日志、进错误码，不进 kind）。 */
export const REASON = Object.freeze({
  /*
   * 密钥三态必须分开：缺、不配对、被拒。
   * 只有第一种是用户自己能改的（写一次凭据库），后两种是后台配置问题。
   */
  KEY_MISSING: 'KEY_MISSING',
  KEY_MISMATCH: 'KEY_MISMATCH',
  OAUTH_REJECTED: 'OAUTH_REJECTED',
  OAUTH_BAD_RESPONSE: 'OAUTH_BAD_RESPONSE',
  NEED_REAUTH: 'NEED_REAUTH',
  NOT_LOGGED_IN: 'NOT_LOGGED_IN',
  // 凭据属于别人：与「过期」是两件事，用户动作也不同（不是重新登录 IAM，而是重新授权云文档）。
  IDENTITY_MISMATCH: 'IDENTITY_MISMATCH',
  CONFIG_INCOMPLETE: 'CONFIG_INCOMPLETE',
  CONFIG_INVALID: 'CONFIG_INVALID',
  HOST_UNAVAILABLE: 'HOST_UNAVAILABLE',
  CREDENTIALS_UNAVAILABLE: 'CREDENTIALS_UNAVAILABLE',
  NETWORK_TIMEOUT: 'NETWORK_TIMEOUT',
  NETWORK_UNREACHABLE: 'NETWORK_UNREACHABLE',
  TOKEN_CLOCK_SKEW: 'TOKEN_CLOCK_SKEW',
  UNSIGNED_REQUEST: 'UNSIGNED_REQUEST',
  SIGN_URI_MISMATCH: 'SIGN_URI_MISMATCH',
  PAYLOAD_SHAPE: 'PAYLOAD_SHAPE',
  NOT_FOUND: 'NOT_FOUND',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  NETWORK_NOT_ALLOWED: 'NETWORK_NOT_ALLOWED',
  POLICY_ACTION_UNKNOWN: 'POLICY_ACTION_UNKNOWN',
});

/** 是否值得让用户「再试一次」。只读操作不自动重试，这个标记只用于界面文案。 */
const RETRYABLE = new Set([
  REASON.NETWORK_TIMEOUT,
  REASON.NETWORK_UNREACHABLE,
]);

export class DocsError extends Error {
  /**
   * @param {string} code 稳定错误码（`DOCS_*` 或 `KSO_*`），进 `error.code`
   * @param {string} message 面向用户的一句话，不含 URL、token、正文
   * @param {{ kind?: string, reason?: string, status?: number, detail?: object }} [meta]
   */
  constructor(code, message, meta = {}) {
    super(message);
    this.name = 'DocsError';
    this.code = code;
    this.kind = meta.kind ?? KIND.NETWORK;
    this.reason = meta.reason ?? code;
    this.status = meta.status ?? null;
    this.detail = meta.detail ?? null;
    this.retryable = RETRYABLE.has(this.reason);
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      kind: this.kind,
      reason: this.reason,
      status: this.status,
      retryable: this.retryable,
    };
  }
}

/**
 * KSO 业务码 → 归一原因。
 *
 * 这四个码来自设计 §8 的失败模式表。命中不了的业务码统一按 `param`（请求本身有问题）处理，
 * 因为既不是网络也不是权限，重试无意义。
 */
const KSO_CODES = Object.freeze({
  40100009: { kind: KIND.AUTH, reason: REASON.NEED_REAUTH, message: '授权已失效，请重新登录' },
  403000001: { kind: KIND.PERMISSION, reason: REASON.PERMISSION_DENIED, message: '没有权限：可能是应用能力未开通或 scope 不足' },
  403008070: { kind: KIND.PERMISSION, reason: REASON.NETWORK_NOT_ALLOWED, message: '当前网络不在允许范围' },
});

/** 从响应体里尽量取出业务码；取不到返回 null。 */
export function ksoCodeOf(body) {
  if (!body || typeof body !== 'object') return null;
  const raw = body.code ?? body.errCode ?? body.error_code;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * 一个 HTTP 响应 → DocsError（调用方只处理非 2xx）。
 *
 * @param {number} status
 * @param {unknown} body 已解析的响应体，解析失败时传原始文本
 * @param {{ tool?: string }} [ctx]
 */
export function fromHttpStatus(status, body, ctx = {}) {
  const ksoCode = ksoCodeOf(body);
  const known = ksoCode !== null ? KSO_CODES[ksoCode] : undefined;
  const detail = { status, ksoCode: ksoCode ?? undefined, tool: ctx.tool };

  if (known) {
    return new DocsError(`KSO_${ksoCode}`, known.message, {
      kind: known.kind,
      reason: known.reason,
      status,
      detail,
    });
  }
  if (status === 401) {
    // 没有业务码的 401：签名校验失败或 token 被拒。两者都不该重试。
    return new DocsError('KSO_401', '云文档拒绝了本次请求：签名或 token 无效', {
      kind: KIND.AUTH,
      reason: REASON.NEED_REAUTH,
      status,
      detail,
    });
  }
  if (status === 403) {
    return new DocsError('KSO_403', '没有权限访问该文档', {
      kind: KIND.PERMISSION,
      reason: REASON.PERMISSION_DENIED,
      status,
      detail,
    });
  }
  if (status === 404) {
    return new DocsError('KSO_404', '文档不存在或已被删除', {
      kind: KIND.PARAM,
      reason: REASON.NOT_FOUND,
      status,
      detail,
    });
  }
  if (status >= 500) {
    return new DocsError(`KSO_${status}`, '云文档服务暂时不可用', {
      kind: KIND.NETWORK,
      reason: REASON.NETWORK_UNREACHABLE,
      status,
      detail,
    });
  }
  return new DocsError(`KSO_${status}`, `请求被拒绝（HTTP ${status}）`, {
    kind: KIND.PARAM,
    reason: REASON.PAYLOAD_SHAPE,
    status,
    detail,
  });
}

/** fetch 抛出的异常 → DocsError。超时与不可达分开，用户的下一步动作不同。 */
export function fromFetchError(err, ctx = {}) {
  const name = err?.name ?? '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new DocsError('DOCS_TIMEOUT', '请求超时，请稍后重试', {
      kind: KIND.NETWORK,
      reason: REASON.NETWORK_TIMEOUT,
      detail: { tool: ctx.tool },
    });
  }
  const cause = err?.cause?.code ?? err?.code ?? '';
  const unreachable = ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE'];
  return new DocsError('DOCS_NETWORK', '云文档服务连不上', {
    kind: KIND.NETWORK,
    reason: unreachable.includes(cause) ? REASON.NETWORK_UNREACHABLE : REASON.NETWORK_UNREACHABLE,
    detail: { tool: ctx.tool, cause: cause || undefined },
  });
}

/** 任何非 DocsError 的异常也走这里，保证工具面永远拿到同一种信封。 */
export function normalizeError(err, ctx = {}) {
  if (err instanceof DocsError) return err;
  return new DocsError('DOCS_INTERNAL', '内部错误', {
    kind: KIND.PARAM,
    reason: REASON.PAYLOAD_SHAPE,
    detail: { tool: ctx.tool, message: String(err?.message ?? err) },
  });
}

/** 工具面统一信封：字段固定，便于卡片与日志处理。 */
export function toEnvelope(tool, err) {
  const e = normalizeError(err, { tool });
  return {
    ok: false,
    tool,
    code: e.code,
    kind: e.kind,
    reason: e.reason,
    message: e.message,
    retryable: e.retryable,
  };
}
