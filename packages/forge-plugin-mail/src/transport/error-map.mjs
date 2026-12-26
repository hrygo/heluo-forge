/**
 * Stable 15 error codes and HTTP status mappings (`CORP-DSH-DESIGN-040H §5.1`).
 * Never leaks upstream raw errors, URLs, credentials, or mail bodies.
 */

export const MAIL_ERROR_SPECS = Object.freeze({
  IAM_DENIED: Object.freeze({ status: 401, retryable: false, message: '请先登录企业账号' }),
  SESSION_EXPIRED: Object.freeze({ status: 401, retryable: false, message: '邮箱连接已过期，重新验证后继续' }),
  MAIL_NOT_BOUND: Object.freeze({ status: 409, retryable: false, message: '当前企业邮箱尚未连接' }),
  INVALID_INPUT: Object.freeze({ status: 400, retryable: false, message: '请求参数不合法' }),
  NOT_FOUND: Object.freeze({ status: 404, retryable: false, message: '未找到目标对象' }),
  STALE_REVISION: Object.freeze({ status: 409, retryable: false, message: '内容状态已变化，请刷新后重试' }),
  CONFIRMATION_STALE: Object.freeze({ status: 409, retryable: false, message: '发送确认已失效，请重新发起' }),
  SEND_NOT_CANCELLABLE: Object.freeze({ status: 409, retryable: false, message: '当前发送已无法取消' }),
  DLP_BLOCKED: Object.freeze({ status: 422, retryable: false, message: '内容命中阻断规则，无法发送' }),
  DLP_CONFIRM_REQUIRED: Object.freeze({ status: 409, retryable: false, message: '内容需要确认后发送' }),
  PROTECTED_CONFIRM_REQUIRED: Object.freeze({ status: 409, retryable: false, message: '收件人需要确认后发送' }),
  SAFETY_UNAVAILABLE: Object.freeze({ status: 503, retryable: false, message: '安全检查暂不可用，已阻断发送' }),
  TRANSPORT_UNAVAILABLE: Object.freeze({ status: 503, retryable: true, message: '邮箱连接服务暂不可用，请稍后重试' }),
  SENT_UNKNOWN: Object.freeze({ status: 504, retryable: false, message: '发送结果待确认，请勿重复发送' }),
  RATE_LIMITED: Object.freeze({ status: 429, retryable: true, message: '操作过于频繁，请稍后重试' }),
});

export const MAIL_ERROR_CODES = Object.freeze(Object.keys(MAIL_ERROR_SPECS));

export class MailError extends Error {
  /**
   * @param {keyof typeof MAIL_ERROR_SPECS} code
   * @param {{ status?: number, message?: string, retryable?: boolean, details?: object }} [options]
   */
  constructor(code, options = {}) {
    const spec = MAIL_ERROR_SPECS[code] ?? MAIL_ERROR_SPECS.TRANSPORT_UNAVAILABLE;
    super(options.message ?? spec.message);
    this.name = 'MailError';
    this.code = MAIL_ERROR_SPECS[code] ? code : 'TRANSPORT_UNAVAILABLE';
    this.status = options.status ?? spec.status;
    this.retryable = options.retryable ?? spec.retryable;
    if (options.details !== undefined) this.details = options.details;
  }
}

/**
 * Convert any thrown value into a safe HTTP status + JSON error envelope.
 * Guarantees no raw error text, stack trace, URL, or credential leaks.
 */
export function toErrorResponse(error) {
  if (error instanceof MailError) {
    const spec = MAIL_ERROR_SPECS[error.code] ?? MAIL_ERROR_SPECS.TRANSPORT_UNAVAILABLE;
    return {
      status: error.status ?? spec.status,
      body: {
        error: {
          code: error.code,
          message: spec.message,
          retryable: Boolean(error.retryable),
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      },
    };
  }
  const code = typeof error?.code === 'string' && Object.hasOwn(MAIL_ERROR_SPECS, error.code)
    ? error.code
    : 'TRANSPORT_UNAVAILABLE';
  const spec = MAIL_ERROR_SPECS[code];
  return {
    status: spec.status,
    body: {
      error: {
        code,
        message: spec.message,
        retryable: spec.retryable,
      },
    },
  };
}
