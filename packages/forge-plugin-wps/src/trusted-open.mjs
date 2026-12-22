/**
 * 壳内登录会话复用（受信打开）：让云文档 OAuth 授权页在桌面壳保留的企业登录会话中打开，
 * 用户不必在授权页二次输入企业账号密码。
 *
 * 边界（issue #907 / PR #1025）：
 *   - 插件只拿到「窗口已打开」这一事实与 origin，拿不到 IAM Cookie、token 或分区句柄；
 *     授权码仍由插件自己的本机回环接收；
 *   - 壳按员工包登记只允许伙伴 origin、壳观测到的 IAM origin 与登记的回调地址，命中回调
 *     自动关窗；登记使用**插件包名**作为 `pluginId`，本模块的常量必须与 `package.json`
 *     的 `name` 一致（测试守住）；
 *   - 开关 `common.desktop.iam.sessionReuse` 缺省关闭，旧宿主没有 `openTrusted`、未登录 IAM、
 *     未登记或壳拒绝时统一回退到既有浏览器路径，不阻断授权。
 */

/** 员工包 `trustedOpenOrigins` / `trustedOpenCallbacks` 里登记的插件包名。 */
export const TRUSTED_OPEN_PLUGIN_ID = '@heluo/forge-plugin-wps';

/** 壳只把 `reason` 放进审计，不解释其内容；上限 64 字符。 */
export const TRUSTED_OPEN_REASON = 'cloud-docs-oauth';

/**
 * 底座 `ctx.iam.openTrusted` 抛出的固定错误码（设计 `forge-iam` §5.8）。
 * 只让这些码进日志：错误消息或自定义异常可能带 URL、query 或凭据，不能落盘。
 */
const KNOWN_CODES = new Set([
  'IAM_TRUSTED_OPEN_UNAVAILABLE',
  'IAM_NOT_SIGNED_IN',
  'IAM_TRUSTED_OPEN_INVALID',
  'IAM_TRUSTED_OPEN_PLUGIN_UNKNOWN',
  'IAM_TRUSTED_OPEN_NOT_ALLOWED',
  'IAM_TRUSTED_OPEN_TIMEOUT',
  'IAM_TRUSTED_OPEN_FAILED',
]);

export function trustedOpenCodeOf(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  return KNOWN_CODES.has(code) ? code : 'IAM_TRUSTED_OPEN_FAILED';
}

/**
 * 在发起授权时尝试受信打开。任何失败都返回 `{ openedVia: 'browser' }`，
 * 由宿主内置 browser 页签或系统浏览器回退，绝不把授权入口变成报错。
 *
 * @param {{
 *   openTrusted?: ((request: { pluginId: string, url: string, reason: string }) => Promise<{ opened: boolean, origin?: string, code?: string }>) | null,
 *   authorizeUrl: string,
 *   logger?: (event: string, fields: object) => void,
 * }} deps
 * @returns {Promise<{ openedVia: 'trusted' | 'browser' }>}
 */
export async function openTrustedAuthorization({ openTrusted, authorizeUrl, logger = () => {} }) {
  if (typeof openTrusted !== 'function' || typeof authorizeUrl !== 'string' || authorizeUrl === '') {
    return { openedVia: 'browser' };
  }
  let result;
  try {
    result = await openTrusted({
      pluginId: TRUSTED_OPEN_PLUGIN_ID,
      url: authorizeUrl,
      reason: TRUSTED_OPEN_REASON,
    });
  } catch (error) {
    logger('docs.login.trusted_open_failed', { code: trustedOpenCodeOf(error) });
    return { openedVia: 'browser' };
  }
  if (result !== null && typeof result === 'object' && result.opened === true) {
    const origin = typeof result.origin === 'string' && result.origin.length <= 512 ? result.origin : '';
    logger('docs.login.trusted_opened', { origin });
    return { openedVia: 'trusted' };
  }
  logger('docs.login.trusted_open_failed', { code: trustedOpenCodeOf(result) });
  return { openedVia: 'browser' };
}
