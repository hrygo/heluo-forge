/**
 * KSO OAuth2 换票的**唯一出口**：直连 `POST {ksoBaseUrl}{apiPrefix}/oauth2/token`。
 *
 * 为什么插件自己发这个请求是安全的、也是必要的：
 *   - 这个端点**不认 KSO-1 签名头**，只认表单里的 `client_id` + `client_secret`。
 *     所以"没有 CS 就换不了票"这个前提本来就不成立——CS 当年把它包一层，是为了把
 *     密钥留在服务端；密钥一旦改为落凭据库（`docs_appKey`），这一跳就没有中间人价值了。
 *   - 反过来说，凡是需要签名头的业务接口，仍然必须先拿到 token，而 token 由本模块产出，
 *     于是"谁持密钥"和"谁能调接口"重新合成一件事，密钥不再有第二个副本。
 *
 * 三种形态必须分开报，因为用户下一步动作完全不同：
 *   - **连不上** → 网络/运维问题，重试有意义；
 *   - **`invalid_client`** → 密钥与应用 ID 不配对（APPKEY 抄错、换了后台应用），重试无用；
 *   - **`invalid_grant`** → code 用过了/过期了、refresh_token 被吊销，只能重新授权。
 *   混成一个"换票失败"会让三种人去做同一件错事。
 *
 * 表单而非 JSON：官方与 CS 的 Go 实现（`cs/main.go` 的 `exchangeWithKSO`）都是
 * `application/x-www-form-urlencoded`。用 JSON 会被判为缺参数，报错文案只有
 * `invalid_request`，从日志上看不出是编码问题。
 */

import { DocsError, KIND, REASON, fromFetchError, normalizeError } from './errors.mjs';
import { clientSecretSec } from './kso-sign.mjs';

const FORM_TYPE = 'application/x-www-form-urlencoded';

/** 换票端点相对 `apiPrefix` 的路径。授权端点是 `oauth2/auth`，这里是 `oauth2/token`。 */
export const TOKEN_PATH = '/oauth2/token';

/**
 * 上游响应可能是 JSON，也可能是 `access_token=...&expires_in=...` 这种 form-encoded
 * （部分私有化实例如此）。两种都要认，否则"换票成功但解析失败"会被当成密钥问题排查。
 */
export function parseTokenBody(text) {
  if (typeof text !== 'string' || text.trim() === '') return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // 落到 form-encoded
  }
  try {
    const params = new URLSearchParams(text);
    const out = {};
    for (const [key, value] of params) out[key] = value;
    return out;
  } catch {
    return {};
  }
}

/** 两种键名都认：官方 JSON 是 snake_case，个别实例给 camelCase。 */
function pick(body, ...keys) {
  for (const key of keys) {
    const value = body?.[key];
    if (typeof value === 'string' && value !== '') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

/**
 * @param {{
 *   ksoBaseUrl: string | null,
 *   apiPrefix?: string,
 *   appId: string | null,
 *   resolveAppKey: () => Promise<string>,
 *   timeoutMs?: number,
 *   logger?: (event: string, fields: object) => void,
 * }} deps
 */
export function createOAuthClient({
  ksoBaseUrl, apiPrefix = '/openapi', appId, resolveAppKey, timeoutMs = 15000, logger,
}) {
  const root = String(ksoBaseUrl ?? '').replace(/\/+$/, '');
  const prefix = apiPrefix ?? '';
  const tokenUrl = `${root}${prefix}${TOKEN_PATH}`;
  /*
   * 非 HTTPS 必须把 `client_secret` 换成 SEC 形式，否则会持续报"客户端凭证无效"，
   * 而那个错误不会指向 SEC。判定按**实际协议**而不是配置开关：私有化内网就是 HTTP，
   * 公有云与反代就是 HTTPS，没有第三种需要人工指定。
   */
  let secure = true;
  try {
    secure = new URL(root).protocol === 'https:';
  } catch {
    // 地址非法时由请求本身失败，这里的默认值只影响 SEC 与否
  }

  async function post(form) {
    if (typeof appId !== 'string' || appId === '') {
      throw new DocsError('DOCS_CONFIG_INCOMPLETE', '配置缺少必填项：appId', {
        kind: KIND.PARAM,
        reason: REASON.CONFIG_INCOMPLETE,
        detail: { missing: ['appId'] },
      });
    }
    const appKey = String((await resolveAppKey()) ?? '').trim();
    if (appKey === '') {
      throw new DocsError(
        'DOCS_KEY_MISSING',
        '未找到应用密钥 APPKEY：请先执行 heluo-forge credential set --ref docs_appKey 写入凭据库',
        { kind: KIND.PARAM, reason: REASON.KEY_MISSING },
      );
    }

    form.set('client_id', appId);
    // HTTP 下 `clientSecretSec` 已带 `SEC ` 前缀；HTTPS 下发明文密钥。
    form.set('client_secret', secure ? appKey : clientSecretSec({
      clientId: appId,
      clientSecret: appKey,
    }));

    let res;
    try {
      res = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': FORM_TYPE },
        body: form.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw fromFetchError(err, { tool: 'oauth' });
    }

    const text = await res.text();
    const body = parseTokenBody(text);

    if (res.status < 200 || res.status > 299) {
      const code = pick(body, 'error', 'code', 'errCode');
      const description = pick(body, 'error_description', 'message', 'msg');
      if (code === 'invalid_client' || res.status === 401) {
        // 密钥与应用不配对：这一类重试永远不会成功，文案必须指向"换密钥"。
        throw new DocsError('DOCS_KEY_MISMATCH', '应用密钥被拒（APPKEY 与 appId 不匹配），请核对后再写入凭据库', {
          kind: KIND.AUTH,
          reason: REASON.KEY_MISMATCH,
          status: res.status,
          detail: { code: code || undefined },
        });
      }
      if (code === 'invalid_grant') {
        throw new DocsError('DOCS_NEED_REAUTH', '授权已失效，请重新授权云文档', {
          kind: KIND.AUTH,
          reason: REASON.NEED_REAUTH,
          status: res.status,
          detail: { code },
        });
      }
      if (res.status === 404) {
        // 路径不对是配置问题：多半 apiPrefix 与该实例不一致，报成"授权失败"会查错方向。
        throw new DocsError('DOCS_TOKEN_ENDPOINT_NOT_FOUND', `换票端点不存在（${prefix}${TOKEN_PATH}），请检查 apiPrefix`, {
          kind: KIND.PARAM,
          reason: REASON.CONFIG_INVALID,
          status: 404,
          detail: { path: `${prefix}${TOKEN_PATH}` },
        });
      }
      throw new DocsError('DOCS_OAUTH_REJECTED', `换票被拒绝：${description || code || `HTTP ${res.status}`}`, {
        kind: KIND.AUTH,
        reason: REASON.OAUTH_REJECTED,
        status: res.status,
        detail: { code: code || undefined },
      });
    }

    const accessToken = pick(body, 'access_token', 'accessToken');
    const refreshToken = pick(body, 'refresh_token', 'refreshToken');
    const expiresIn = Number(pick(body, 'expires_in', 'expiresIn'));
    if (accessToken === '' || refreshToken === '' || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      // 缺 refresh_token 不能当成功：存下来就是一个"看起来已连接、实际续不了期"的记录。
      throw new DocsError('DOCS_OAUTH_BAD_RESPONSE', '换票响应不完整（缺 access_token / refresh_token / expires_in）', {
        kind: KIND.AUTH,
        reason: REASON.OAUTH_BAD_RESPONSE,
        detail: {
          hasAccess: accessToken !== '',
          hasRefresh: refreshToken !== '',
          hasExpires: Number.isFinite(expiresIn),
        },
      });
    }

    return {
      accessToken,
      refreshToken,
      expiresIn,
      scope: pick(body, 'scope'),
      // 私有化实例在换票响应里回 `user_id`；它不是必填，取不到就由 whoami 补。
      userKey: pick(body, 'user_id', 'userId'),
      userId: pick(body, 'user_id', 'userId'),
    };
  }

  return {
    /** `{ code, redirectUri }` → `{ accessToken, refreshToken, expiresIn, scope }` */
    async exchange({ code, redirectUri }) {
      if (typeof code !== 'string' || code === '') {
        throw new DocsError('DOCS_OAUTH_BAD_RESPONSE', '回调没有携带授权码', {
          kind: KIND.AUTH,
          reason: REASON.NEED_REAUTH,
        });
      }
      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: String(redirectUri ?? ''),
      });
      logger?.('docs.oauth.exchange_start', { sec: !secure });
      const out = await post(form);
      logger?.('docs.oauth.exchanged', { expiresIn: out.expiresIn });
      return out;
    },

    /**
     * `{ refreshToken }` → 同 exchange。
     *
     * **不再需要 `userKey`**：CS 当年用它做跨终端租约，直连之后那一层消失了。
     * 代价写在这里而不是藏着：同一账号在两台终端同时刷新时，若服务端轮换 refresh_token，
     * 后刷的会把先刷的作废。本地仍用 `modifyRecord` 串行化同机多窗口。
     */
    async refresh({ refreshToken }) {
      if (typeof refreshToken !== 'string' || refreshToken === '') {
        throw new DocsError('DOCS_GRANT_INCOMPLETE', '授权记录缺少 refreshToken，请重新登录', {
          kind: KIND.AUTH,
          reason: REASON.NEED_REAUTH,
        });
      }
      const out = await post(new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }));
      logger?.('docs.oauth.refreshed', { expiresIn: out.expiresIn });
      return out;
    },

    /**
     * 本地就绪探针：不发网络请求，只回答"密钥在不在"。
     * 替代原来的 CS `/healthz` —— 界面要的是"能不能签"，不是"隔壁服务活着吗"。
     */
    async probe() {
      try {
        const key = String((await resolveAppKey()) ?? '').trim();
        return { keyPresent: key !== '', site: root, appId: appId ?? null, sec: !secure };
      } catch (err) {
        const e = normalizeError(err);
        return { keyPresent: false, site: root, appId: appId ?? null, sec: !secure, error: e.code };
      }
    },
  };
}
