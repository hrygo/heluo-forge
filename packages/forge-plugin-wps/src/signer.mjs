/**
 * 签名头获取。CS 下线后只剩**一条路**：本地算 HMAC。
 *
 * 这不是"少了一个分支"，而是把「谁持密钥」和「谁能调接口」重新合成一件事：
 *   - 密钥从凭据库按引用取（`docs_appKey`），**每次签名前现取**，不在启动时读入后沿用
 *     （插件规范 P11 末条：随包交付的密钥在用到它的那一刻才读）；
 *   - 拿不到密钥就**直接失败**（`DOCS_KEY_MISSING`），不再有"请 CS 代签"的退路。
 *     以前缺密钥会静默降级到 CS，症状是"能用但每个请求多一跳"；现在缺密钥必须说出来，
 *     否则错误会推迟到 401 才出现，而 401 的文案只说"签名无效"。
 *
 * 保留 TTL 缓存，但默认 0（不缓存）：带缓存时轮换密钥后最长 `ttlSeconds` 内仍用旧值签，
 * 表现为"改了密钥还 401 一会儿"。除非确认 `Kso-Date` 的服务端容差，否则不要打开。
 *
 * uri 由 `kso-client` 组好传进来，签名与发送必须用**同一个变量**：各自拼 query 会得到
 * 两串不同字符，签名必错（设计 §7）。
 */

import { DocsError, KIND, REASON } from './errors.mjs';
import { bodyDigest, contentTypeOf, sign as signLocally } from './kso-sign.mjs';

/**
 * @param {{
 *   appId?: string | null,
 *   resolveAppKey: () => Promise<string>,
 *   ttlSeconds?: number,
 *   logger?: (event: string, fields: object) => void,
 * }} deps
 */
export function createSigner({ appId, resolveAppKey, ttlSeconds = 0, logger }) {
  /** key → { header, ksoDate, atMs }。只在本进程内有效，跨进程各算各的。 */
  const cache = new Map();

  function cacheKey(method, uri, digest) {
    return `${method}\u0000${uri}\u0000${digest}`;
  }

  async function currentKey() {
    const appKey = String((await resolveAppKey()) ?? '').trim();
    if (typeof appId !== 'string' || appId === '') {
      throw new DocsError('DOCS_CONFIG_INCOMPLETE', '配置缺少必填项：appId', {
        kind: KIND.PARAM,
        reason: REASON.CONFIG_INCOMPLETE,
        detail: { missing: ['appId'] },
      });
    }
    if (appKey === '') {
      throw new DocsError(
        'DOCS_KEY_MISSING',
        '未找到应用密钥 APPKEY：请先执行 heluo-forge credential set --ref docs_appKey 写入凭据库',
        { kind: KIND.PARAM, reason: REASON.KEY_MISSING },
      );
    }
    return appKey;
  }

  return {
    /**
     * 恒为 `'local'`。保留这个 getter 是因为 `/status` 与日志里它是一列：
     * 排障时要能一眼看出"签名是在本进程算的"，而不是靠"没有别的值"去推断。
     */
    get mode() {
      return 'local';
    },

    /**
     * @param {{ method: string, uri: string, body?: string | Buffer | null, contentType?: string }} input
     * @returns {Promise<{ 'X-Kso-Date': string, 'X-Kso-Authorization': string }>}
     */
    async headersFor({ method, uri, body = null, contentType }) {
      const upper = String(method ?? 'GET').toUpperCase();
      const digest = bodyDigest(body);
      const ctype = contentType ?? contentTypeOf(body);

      if (ttlSeconds > 0) {
        const hit = cache.get(cacheKey(upper, uri, digest));
        if (hit && Date.now() - hit.atMs < ttlSeconds * 1000) {
          logger?.('docs.sign.cache_hit', { method: upper, uriPath: uri.split('?')[0], mode: 'local' });
          return { 'X-Kso-Date': hit.ksoDate, 'X-Kso-Authorization': hit.header };
        }
      }

      // 密钥现取：轮换后下一次签名立即生效。
      const appKey = await currentKey();
      // 本地签名：不 await 网络、不发请求。body 只可能是空（v1 全是 GET），
      // 仍然走同一个 `sign()`，将来加写接口时不用改这里。
      const out = signLocally({ appId, appKey, method: upper, uri, contentType: ctype, body });

      if (ttlSeconds > 0) {
        // 只保留少量条目：读操作 uri 种类有限，超过就把最旧的丢掉，避免长会话里无界增长。
        if (cache.size >= 32) cache.delete(cache.keys().next().value);
        cache.set(cacheKey(upper, uri, digest), { header: out.header, ksoDate: out.date, atMs: Date.now() });
      }

      logger?.('docs.sign.issued', { method: upper, uriPath: uri.split('?')[0], cacheHit: false, mode: 'local' });
      // 成对返回：拆开用会导致校验失败，所以这里就不给单独取 ksoDate 的口子。
      return { 'X-Kso-Date': out.date, 'X-Kso-Authorization': out.header };
    },

    /** 测试与配置热更新用。 */
    clearCache() {
      cache.clear();
    },
  };
}
