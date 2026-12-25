const MESSAGES = Object.freeze({
  MEETING_IAM_REQUIRED: '请先在「设置 → 企业账号」登录',
  MEETING_CONFIG_INCOMPLETE: '会议服务地址未配置，请联系管理员',
  MEETING_CONFIG_INVALID: '会议服务地址配置不正确，请联系管理员',
  MEETING_AUTH_REQUIRED: '需要有效的登录状态',
  MEETING_FORBIDDEN: '请求未获授权',
  MEETING_HOST_UNAVAILABLE: '本机服务暂不可用，请稍后重试',
  MEETING_BAD_REQUEST: '请求格式不正确',
  MEETING_INTERNAL_ERROR: '会议插件发生内部错误',
});

export class MeetingError extends Error {
  constructor(code, options = {}) {
    super(options.message ?? MESSAGES[code], options);
    this.code = code;
  }
}

/**
 * The error as the endpoint may state it. A cause from elsewhere is an internal
 * error: its message stays out of the response.
 */
export function publicError(error) {
  return error instanceof MeetingError ? error : new MeetingError('MEETING_INTERNAL_ERROR', { cause: error });
}
