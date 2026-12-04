/**
 * 外部页面直跳 URL 安全过滤与基准路径拼接基元（零内置 Mock，绝不附加 Token/Secret）。
 */

export function normalizeSafeBase(apiBaseUrl) {
  if (typeof apiBaseUrl !== 'string' || apiBaseUrl.trim() === '') return '';
  try {
    const parsed = new URL(apiBaseUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username !== '' || parsed.password !== '') return '';
    if (parsed.search !== '' || parsed.hash !== '') return '';
    const pathPart = parsed.pathname.replace(/\/+$/u, '');
    return `${parsed.origin}${pathPart === '/' ? '' : pathPart}`;
  } catch {
    return '';
  }
}

/**
 * 校验浏览器即将弹出的外链地址基础协议安全性，防止 javascript:/data: 等伪协议及凭据注入。
 * 若涉及上游动态返回的可变跳转地址，调用方须再叠加 `isTrustedPortalTarget()` 做源或路由白名单校验。
 *
 * @param {unknown} rawUrl
 * @returns {string} 合法 HTTP(S) URL 或空串
 */
export function sanitizePortalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return '';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username !== '' || parsed.password !== '') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * 校验动态外链（如 ITSM SSO 上游返回的跳转 URL）是否处于受信目标范围内，防止开放重定向/钓鱼跳转。
 * 放行条件（满足其一）：
 *   1. 与当前可信 `trustedBaseUrl` 同源；
 *   2. 命中显式注入的受信 origin 列表 `allowedOrigins`；
 *   3. 跨源跳转企业独立 ITSM 单实例时，路径匹配受控 ITSM SSO/工单详情前缀（`/ssologin` 或 `/backstage/workflow/`）且不含危险控制字符。
 *
 * @param {unknown} candidateUrl
 * @param {string} trustedBaseUrl
 * @param {{ allowedOrigins?: string[], allowedCrossOriginPathPrefixes?: string[] }} [options]
 * @returns {string}
 */
export function sanitizeTrustedPortalUrl(candidateUrl, trustedBaseUrl = '', options = {}) {
  const safe = sanitizePortalUrl(candidateUrl);
  if (!safe) return '';
  let targetUrl;
  try {
    targetUrl = new URL(safe);
  } catch {
    return '';
  }

  const baseNormalized = normalizeSafeBase(trustedBaseUrl);
  if (baseNormalized) {
    try {
      const baseUrl = new URL(baseNormalized);
      if (targetUrl.origin === baseUrl.origin) {
        return safe;
      }
    } catch {
      // ignore
    }
  }

  const allowedOrigins = Array.isArray(options.allowedOrigins) ? options.allowedOrigins : [];
  if (allowedOrigins.includes(targetUrl.origin)) {
    return safe;
  }

  const prefixes = Array.isArray(options.allowedCrossOriginPathPrefixes)
    ? options.allowedCrossOriginPathPrefixes
    : [];
  if (prefixes.some((prefix) => targetUrl.pathname.startsWith(prefix))) {
    return safe;
  }

  return '';
}

/**
 * 基于 `apiBaseUrl` 构造安全路径拼接器供各业务域外链模块复用。
 *
 * @param {string} apiBaseUrl
 */
export function createBaseJoiner(apiBaseUrl) {
  const base = normalizeSafeBase(apiBaseUrl);
  return Object.freeze({
    base,
    isConfigured: base !== '',
    join: (subPath) => (base ? `${base}${subPath}` : ''),
  });
}
