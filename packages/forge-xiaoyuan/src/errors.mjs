const MESSAGES = Object.freeze({
  DISABLED: '小原AI助手通道未启用',
  CONFIG_INVALID: '通道配置缺失或格式不正确',
  HOST_UNAVAILABLE: '当前 DSH 缺少通道所需的服务',
  SIGN_IN_REQUIRED: '请先在 DSH 登录企业账号',
  WORK_NO_UNAVAILABLE: '当前 DSH 登录没有可用的工号或用户名',
  MANUAL_USER_REQUIRED: '请输入工号后扫码绑定',
  MANUAL_BINDING_EXISTS: '该工号已有绑定，请解除原绑定后重新扫码',
  CREDENTIALS_UNAVAILABLE: '无法读取通道凭据或回复加密密钥',
  BINDING_OFFLINE: '无法连接小原AI助手绑定服务',
  BINDING_HTTPS_REQUIRED: '企业绑定需要使用 HTTPS 绑定服务地址',
  BINDING_TOKEN_UNAVAILABLE: '无法获取企业绑定所需的登录令牌',
  BINDING_REJECTED: '小原AI助手绑定请求被拒绝',
  BINDING_INVALID: '小原AI助手返回了不符合契约的绑定信息',
  SDK_UNAVAILABLE: '当前运行环境无法加载已核验的 Pulsar SDK',
  BROKER_OFFLINE: '无法连接 Pulsar 通道',
  POWER_INHIBIT_UNAVAILABLE: '系统未能阻止空闲休眠',
  AUTH_REQUIRED: '需要有效的 DSH 登录状态',
  FORBIDDEN: '管理请求未获授权',
  BAD_REQUEST: '管理请求格式不正确',
  WORKSPACE_UNAVAILABLE: '请先在 DSH 选择可用的工作区',
  INVALID_MESSAGE: '收到不符合契约的消息',
  UNSUPPORTED_TYPE: '收到当前阶段未接入的消息类型',
  WRONG_BINDING: '消息与当前绑定不匹配',
  REQUEST_ID_CONFLICT: '请求编号已用于另一条输入',
  TARGET_NOT_ACTIVE: '原卡片已失效',
  INVALID_ANSWER: '答复与原卡片不一致',
  INTERACTION_UNAVAILABLE: 'DSH 原生等待项暂不可用',
  FILE_DELIVERY_DENIED: '当前任务无法登记交付文件',
  FILE_DELIVERY_INVALID: '请选择工作区内可读取的普通文件',
  FILE_DELIVERY_FAILED: '文件上传未取得可用链接',
  FILE_DELIVERY_INTERNAL: '文件交付发生内部错误，请查看 DSH Host 日志。',
  OUTCOME_UNKNOWN: '上次执行结果待核对',
  STORE_UNAVAILABLE: '无法打开或更新通道记录',
  INTERNAL_ERROR: '通道发生内部错误',
});

export class ChannelError extends Error {
  constructor(code, options = {}) {
    super(options.message ?? MESSAGES[code], options);
    this.code = code;
    if (options.details !== undefined) this.details = options.details;
  }
}

export function publicError(error) {
  return error instanceof ChannelError ? error : new ChannelError('INTERNAL_ERROR', { cause: error });
}
