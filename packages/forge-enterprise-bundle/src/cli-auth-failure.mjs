/**
 * CLI 认证失效输出的统一判据。
 *
 * dop / gh 的业务命令在登录失效时会以非零退出码结束，并在输出里给出
 * "Not authenticated" / "run dop auth login" 等提示。只读命令命中这里后
 * 可以执行一次各自 CLI 的 `auth login` 并透明重试；写命令不重放。
 */
const CLI_AUTH_FAILURE_PATTERNS = Object.freeze([
  /no saved api keys/iu,
  /not authenticated/iu,
  /\bunauthorized\b/iu,
  /invalid api key/iu,
  /api key[^\n]*expired/iu,
  /token[^\n]*expired/iu,
  /authentication required/iu,
  /auth required/iu,
  /dop auth login|gh auth login/iu,
  /\b401\b/u,
  /未登录|请先登录|认证失败|凭据失效|凭据已过期/u,
]);

/**
 * 判断子进程输出（stderr/stdout）是否属于未认证或凭据失效。
 *
 * @param {string} output
 * @returns {boolean}
 */
export function isCliAuthFailureOutput(output) {
  if (typeof output !== 'string' || output.trim() === '') return false;
  return CLI_AUTH_FAILURE_PATTERNS.some((pattern) => pattern.test(output));
}
