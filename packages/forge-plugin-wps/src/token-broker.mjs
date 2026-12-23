/**
 * token 生命周期：有效期判断、提前刷新、单飞、同机多窗口互斥。
 *
 * 互斥只剩一层：`modifyRecord` 的读—改—写事务管**同一台机器上的多个窗口**。
 * CS 下线后，"跨终端按 userKey 租约串行"这一层没有了，代价要说清：同一账号在两台
 * 终端同时刷新时，若服务端轮换 refresh_token，后刷的会把先刷的作废，表现是其中
 * 一台突然要求重新授权。这不是本插件能修的东西（要修得有个共享的串行点，也就是 CS），
 * 属于"直连换票"的已知取舍。
 *
 * 刷新放在事务回调**内部**执行，是有意为之：只有这样才能让"判断是否已过期"和"写回新 token"
 * 处在同一个串行区里。代价是持锁期间要多等一次网络往返；换来的是同机不会出现两个窗口都
 * 判定过期、都去刷、后写的把先写的 refresh_token 作废。
 */

import { DocsError, KIND, REASON } from './errors.mjs';
import { BINDING, bindingError, bindingOf, isBlocked, maskId, readPrincipal } from './binding.mjs';

/** 提前刷新的余量：5 分钟。读操作一次往返通常远小于它，留够就不会打到过期边缘。 */
export const FRESH_SKEW_MS = 5 * 60 * 1000;

/**
 * 认证类错误的自助引导：指向设置页真实入口（client.js 的 `settings.section` 与
 * `account.login`），让首次登录、授权失效、切换网络三种情况都能直接照着操作，
 * 而不是只甩一句「请先登录」。错误码与 reason 保持机器可读，文案只补人读的行动路径。
 */
export const LOGIN_GUIDANCE = '请打开「设置 → 云文档」点击「登录云文档」完成授权后重试';
export const REAUTH_GUIDANCE = '请打开「设置 → 云文档」点击「登录云文档」重新授权后重试';

/**
 * @param {{
 *   store: { read: Function, update: Function, clear: Function },
 *   oauth: { refresh: Function },
 *   iam?: { getSession: Function } | Function | null,
 *   identityStrict?: boolean,
 *   site?: string,
 *   appId?: string,
 *   logger?: (event: string, fields: object) => void,
 * }} deps
 */
export function createTokenBroker({ store, oauth, iam = null, identityStrict = true, fallbackScope = '', site = '', appId = '', logger }) {
  /** 进程内单飞：并发工具调用只触发一次刷新。 */
  let inflight = null;

  /**
   * 授权会话版本：登录写入与断开会递增，工具层据此让账号相关的缓存失效
   * （盘 id、当前用户身份）。切号后不重启进程也不会沿用上一个账号的缓存。
   */
  let sessionEpoch = 0;

  /**
   * iam 允许两种形态：直接给服务对象，或给一个 getter。
   * 装配层用 getter——`iam` 可能比 `credentials` 晚到，重建整个 runtime 代价太大，
   * 每次现取即可。**不缓存 principal**：`getSession()` 是快照，用户可能在别处登出。
   */
  const readIam = () => (typeof iam === 'function' ? iam() : iam);

  function isFresh(grant) {
    return Boolean(grant) && Number(grant.expiresAt) - Date.now() > FRESH_SKEW_MS;
  }

  /** 这份授权是不是当前网络与应用的；站点或应用切换后不能沿用旧 token。 */
  function sameSite(grant) {
    return Boolean(grant)
      && (site === '' || grant.site === site)
      && (appId === '' || grant.appId === appId);
  }

  function toGrant(out, previous) {
    return {
      accessToken: out.accessToken,
      refreshToken: out.refreshToken,
      expiresAt: Date.now() + out.expiresIn * 1000,
      site: site || previous?.site || '',
      appId: appId || previous?.appId || '',
      // 换票响应常常不带 scope；记录本次请求的 scope 作为回退，避免状态页/工具显示空串。
      scope: out.scope || previous?.scope || fallbackScope || '',
      userKey: previous?.userKey || out.userKey || '',
      userId: previous?.userId || out.userId || '',
      userName: previous?.userName || '',
      // 刷新只换票，不动身份字段：工号与发起人标签由登录回调写入，刷新时原样继承。
      exUserId: previous?.exUserId || '',
      boundPrincipal: previous?.boundPrincipal ?? null,
      obtainedAt: previous?.obtainedAt || Date.now(),
      status: 'ok',
    };
  }

  async function refreshNow(stale) {
    logger?.('docs.token.refresh_start', { trigger: isFresh(stale) ? 'proactive' : 'passive' });

    // 在事务内判断并刷新：别的进程若已刷过，这里会直接看到新记录并跳过网络。
    await store.update(async (current) => {
      if (isFresh(current)) {
        logger?.('docs.token.refresh_skipped', { reason: 'refreshed_elsewhere' });
        return current;
      }
      // refreshToken 必须进记录：换票端点不会"记得"这次授权，没有别的途径续期。
      const refreshToken = current?.refreshToken || stale?.refreshToken || '';
      let out;
      try {
        out = await oauth.refresh({ refreshToken });
      } catch (err) {
        // 刷新失败不改记录内容，但打上 need_reauth，界面据此提示重新登录。
        const reason = err?.reason ?? REASON.NEED_REAUTH;
        logger?.('docs.token.refresh_failed', { reason });
        return current ? { ...current, status: 'need_reauth' } : current;
      }
      const next = toGrant(out, current ?? stale);
      logger?.('docs.token.refreshed', { expiresAt: next.expiresAt });
      return next;
    });

    const after = await store.read();
    if (!after || after.status === 'need_reauth') {
      throw new DocsError('DOCS_NEED_REAUTH', `云文档授权已失效，${REAUTH_GUIDANCE}`, {
        kind: KIND.AUTH,
        reason: REASON.NEED_REAUTH,
      });
    }
    return after;
  }

  return {
    /** 读当前记录（不做网络）。 */
    async peek() {
      return store.read();
    },

    /**
     * 取一个可用 token。必要时刷新。
     *
     * @returns {Promise<{ accessToken: string, expiresAt: number, userId: string, userName: string }>}
     * @throws {DocsError} `NOT_LOGGED_IN` / `NEED_REAUTH`
     */
    async getAccessToken() {
      const grant = await store.read();
      if (!grant) {
        throw new DocsError('DOCS_NOT_LOGGED_IN', `尚未连接云文档，${LOGIN_GUIDANCE}`, {
          kind: KIND.AUTH,
          reason: REASON.NOT_LOGGED_IN,
        });
      }
      if (grant.status === 'need_reauth') {
        throw new DocsError('DOCS_NEED_REAUTH', `云文档授权已失效，${REAUTH_GUIDANCE}`, {
          kind: KIND.AUTH,
          reason: REASON.NEED_REAUTH,
        });
      }
      if (!sameSite(grant)) {
        throw new DocsError('DOCS_NEED_REAUTH', `当前网络的云文档站点未授权，${REAUTH_GUIDANCE}`, {
          kind: KIND.AUTH,
          reason: REASON.NEED_REAUTH,
        });
      }

      /*
       * 身份闸门。放在**取 token 之前**，而不是等 KSO 回 403：
       * 那份 403 会被解释成「权限不足」，用户去后台加 scope 也修不好，
       * 真正的原因是「这张票不是你的」。
       *
       * 严格程度由 `identityStrict` 决定：默认要求工号等于 subject；若该部署的
       * subject 不是工号（IAM 换了编码），运维关掉它即可退到标签比对，不必改代码。
       */
      const binding = bindingOf(grant, readPrincipal(readIam()), { strictIdentity: identityStrict });
      if (isBlocked(binding)) {
        logger?.('docs.token.identity_mismatch', { binding });
        throw bindingError(binding);
      }

      if (isFresh(grant)) return grant;

      // 单飞：并发调用复用同一次刷新，避免 N 个请求打 N 次 CS。
      if (inflight === null) {
        inflight = refreshNow(grant).finally(() => {
          inflight = null;
        });
      }
      return inflight;
    },

    /** 登录成功后写入。userKey 由调用方（login）在拿到 whoami 后补齐。 */
    async saveGrant(out, extra = {}) {
      const previous = await store.read();
      const grant = {
        ...toGrant(out, previous),
        ...extra,
        status: 'ok',
      };
      await store.update(() => grant);
      sessionEpoch += 1;
      return grant;
    },

    /** 补齐登录后才拿得到的字段（userKey / 实名），不改 token。 */
    async patchIdentity(patch) {
      await store.update((current) => (current ? { ...current, ...patch } : current));
    },

    /** 彻底断开。私有化无撤销端点，删本地记录即是全部语义（设计 §7）。 */
    async disconnect() {
      await store.clear();
      sessionEpoch += 1;
      logger?.('docs.token.disconnected', {});
    },

    /** 当前授权会话版本；工具层用它判断缓存是否还属于同一个账号会话。 */
    epoch() {
      return sessionEpoch;
    },

    /**
     * 设置页用：只给状态，不给 token 原文。
     *
     * `binding` 必须和 `connected` 分开传：界面要把「已连接且身份已核验」和
     * 「已连接但没核验」显示成两句不同的话，混成一句就是把安全状态藏起来。
     * 工号只给脱敏值，界面够认出「是不是我」即可。
     */
    async status() {
      const grant = await store.read();
      if (!grant) return { connected: false, state: 'disconnected', binding: BINDING.UNVERIFIED };
      if (!sameSite(grant)) return { connected: false, state: 'expired', binding: BINDING.UNVERIFIED };
      const binding = bindingOf(grant, readPrincipal(readIam()), { strictIdentity: identityStrict });
      const blocked = isBlocked(binding);
      return {
        connected: grant.status !== 'need_reauth' && !blocked,
        state: blocked ? 'mismatch' : (grant.status === 'need_reauth' ? 'expired' : 'connected'),
        binding,
        userId: grant.userId ?? '',
        userName: grant.userName ?? '',
        exUserIdMasked: maskId(grant.exUserId),
        scope: grant.scope || fallbackScope || '',
        expiresAt: grant.expiresAt ?? null,
      };
    },
  };
}
