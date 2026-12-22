/**
 * 授权编排：起回环、收 code、直连换票、写凭据。
 *
 * 换票这一步现在由插件自己发（`oauth.mjs`）：端点只认表单里的 `client_id` +
 * `client_secret`，不认 KSO-1 签名头，所以不需要任何中间服务。密钥从凭据库按引用取，
 * 与签名用的是同一把（按当前网络推导出的凭据引用），两边不会出现"签名对、换票错"的不一致。
 *
 * 为什么要回环：`redirect_uri` 已登记为 `http://127.0.0.1:17890/callback`（设计 §1 结论 4），
 * 浏览器授权完会跳回这个地址，而它只能由**本机进程**接住——浏览器里的 JS 起不了 TCP 服务。
 * 所以接收 code 的是 Host 半，不是 Client 半。
 *
 * 端口固定、**不切备用端口**：后台只登记了 17890，换到 17891 虽然能起来，但回调会失败，
 * 用户看到的是"授权成功但没反应"。宁可明确报端口被占（设计 §8）。
 *
 * `state` 是必须的：回环地址是本机任意进程都能访问的，不带 state 就无法区分"这次授权是
 * 我发起的"还是"别人塞给我一个 code"。用 32 字节随机串，比对后立即作废。
 *
 * 回调还要多做一件事：**确认这份凭据属于当前登录的人**。
 * 授权页走企业统一认证，浏览器里的 SSO 会话未必是 DSH 里登录的那个人（共享机器、
 * 上一个人没登出、浏览器多账号）。KSO 服务端知道 token 属于谁，但客户端只拿得到
 * `ex_user_id`（工号）。所以这里在**写入前**用工号与 `principal.subject` 严格比对，
 * 不等就拒绝落库——这是唯一能在"凭据进库那一刻"挡住串号的位置。
 */

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { DocsError, KIND, REASON } from './errors.mjs';
import { bindingOf, isBlocked, readPrincipal } from './binding.mjs';

/**
 * 授权端点路径。**不是** 通用的 `/oauth2/authorize`，KSO 用的是 `auth`：
 *   - 私有化：`{配置域名}/openapi/oauth2/auth`（《wps 开放平台调用流程》"构造授权跳转链接"）
 *   - 公网：`https://openapi.wps.cn/oauth2/auth`（官方《用户授权流程》）
 * 两者都是 `oauth2/auth`，只是私有化多一个 `/openapi` 前缀。写成 `authorize` 会 404，
 * 而 404 出现在浏览器里，用户只看到"打不开授权页"，从日志看不出是路径写错。
 */
export const AUTHORIZE_PATH = '/openapi/oauth2/auth';

/**
 * scope 的分隔符是**英文逗号**，不是 OAuth 常见的空格。
 *
 * 官方原文：「需要获取的用户数据的权限范围，多个需使用英文逗号分隔，如：kso.doclib.readwrite,kso.drive.read」。
 * 用空格拼时授权页会回 `invalid_scope`（把整串当一个 scope 名），症状是"权限申请了却授权失败"。
 */
export const SCOPE_SEPARATOR = ',';

/** 等用户点授权的上限。超过就关掉回环，避免端口被长期占着。 */
const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;

/** 回调页。不带任何脚本，纯静态，避免把 code 暴露给 XSS。 */
function page(title, body, tone = 'ok') {
  const color = tone === 'ok' ? '#0f6e56' : '#a32d2d';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
 body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
  font:14px/1.6 -apple-system,"Segoe UI",sans-serif;background:#f7f7f5;color:#2c2c2a}
 .card{max-width:420px;padding:32px;background:#fff;border:1px solid #e2e8f0;border-radius:12px;text-align:center}
 h1{margin:0 0 12px;font-size:16px;font-weight:500;color:${color}}
 p{margin:0;color:#5f5e5a}
</style></head><body><div class="card"><h1>${title}</h1><p>${body}</p></div></body></html>`;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/gu, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

/**
 * @param {{
 *   config: object,
 *   oauth: { exchange: Function },
 *   broker: { saveGrant: Function, patchIdentity: Function },
 *   kso: { whoami: Function },
 *   iam?: { getSession: Function } | null,
 *   identityStrict?: boolean,
 *   logger?: Function,
 * }} deps
 */
export function createLoginFlow({ config, oauth, broker, kso, iam = null, identityStrict = true, logger }) {
  const log = logger ?? (() => {});
  const redirect = new URL(config.redirectUri);
  const callbackPath = redirect.pathname;

  /** @type {{ state: string, url: string, server: import('node:http').Server, timer: NodeJS.Timeout, principal: object | null, settle: Function } | null} */
  let pending = null;
  let lastResult = null;

  function closePending() {
    if (pending === null) return;
    const { server, timer } = pending;
    pending = null;
    clearTimeout(timer);
    try {
      server.close();
    } catch {
      // 已经关了，忽略
    }
  }

  async function handleCallback(req, res, url) {
    const state = url.searchParams.get('state') ?? '';
    const code = url.searchParams.get('code') ?? '';
    const error = url.searchParams.get('error') ?? '';

    if (pending === null || state !== pending.state) {
      // state 不匹配视为伪造或过期，不回显收到的东西。
      log('docs.login.state_mismatch', {});
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page('授权校验失败', '这次授权请求已失效，请回到 DSH 重新发起登录。', 'err'));
      return;
    }

    if (error !== '') {
      lastResult = { ok: false, reason: 'AUTHORIZE_DENIED' };
      closePending();
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page('授权未完成', `授权页返回：${escapeHtml(error)}`, 'err'));
      return;
    }
    if (code === '') {
      lastResult = { ok: false, reason: 'NO_CODE' };
      closePending();
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page('授权未完成', '没有收到授权码，请重新发起登录。', 'err'));
      return;
    }

    // code 只能用一次：先把回环关掉，再换票。换票失败也不能再重试这个 code。
    const current = pending;
    closePending();

    try {
      log('docs.login.exchanging', {});
      const out = await oauth.exchange({ code, redirectUri: config.redirectUri });
      let identity = { userKey: out.userKey ?? '', userId: out.userId ?? '', userName: '', exUserId: '' };
      try {
        // 补 userKey：跨窗口的续期互斥仍按它归组（同机事务之外只剩这一条线索）。
        // **必须显式带上刚换到的 token**：此时 grant 还没写进 store，走 broker 只会拿到
        // NOT_LOGGED_IN，昵称与 userId 就永远空着。
        const me = await kso.whoami({ accessToken: out.accessToken });
        // 上游可能回空串而不是缺字段：`??` 会放过空串，用 `||` 才能回落到 whoami 的值。
        identity = {
          userKey: out.userKey || me.id || '',
          userId: out.userId || me.id || '',
          userName: me.name ?? '',
          // 工号：唯一能与 IAM subject 硬比对的字段。取不到时留空，走发起人标签兜底。
          exUserId: me.exUserId ?? '',
        };
        if (identity.userName === '') {
          // 键名不对时把真实键名记下来（不含值），否则只能看到"账号那一栏是空的"。
          log('docs.login.identity_empty', { keys: me.keys ?? [] });
        }
      } catch (err) {
        // 取不到实名不影响授权本身，退化成 csHost+appId 派生值，保证租约可用。
        identity.userKey = identity.userKey || `local:${config.appId}`;
        log('docs.login.identity_failed', { reason: err?.reason ?? 'UNKNOWN' });
      }

      /*
       * 写入前的身份闸门。
       *
       * 建立绑定的这一刻不存在"历史记录用旧编码写的"这种可能，工号不等就是不等。
       * 若这里放宽成"标签一致就放行"，那么"张三在 DSH 登录、浏览器 SSO 却是李四"
       * 这个最该拦的场景，会因为发起人标签本来就和当前主体一致而溜过去。
       *
       * 拒绝时不写 grant，旧记录保持原样——用户下次读到的仍是那条 mismatch，
       * 界面会继续要求重新授权，不会出现"被拒了一次但记录已经被改坏"的状态。
       */
      const principalNow = readPrincipal(iam);
      const initiatedBy = current?.principal ?? null;
      const binding = bindingOf(
        { exUserId: identity.exUserId, boundPrincipal: initiatedBy },
        principalNow,
        { strictIdentity: identityStrict },
      );

      if (isBlocked(binding)) {
        // 只记布尔与原因，不记工号/subject：它们会进日志落盘。
        log('docs.login.identity_mismatch', {
          hasExUserId: identity.exUserId !== '',
          hasPrincipal: principalNow !== null,
          issuerChanged: Boolean(
            initiatedBy && principalNow && initiatedBy.issuer !== principalNow.issuer,
          ),
        });
        lastResult = { ok: false, reason: REASON.IDENTITY_MISMATCH };
        res.writeHead(409, { 'content-type': 'text/html; charset=utf-8' });
        res.end(page(
          '账号不一致',
          '这次授权用的云文档账号，与当前 DSH 登录的账号不是同一个人。'
          + '请确认 DSH 里登录的是你自己的账号，并检查浏览器是否还留着别人的统一认证会话，然后重新授权。',
          'err',
        ));
        return;
      }

      await broker.saveGrant(out, {
        ...identity,
        // 发起人标签：没有工号可比时，它是唯一的兜底依据。
        boundPrincipal: principalNow ?? initiatedBy,
        binding,
      });
      lastResult = { ok: true, userName: identity.userName, binding };
      log('docs.login.succeeded', { binding });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      // 授权页可能在系统浏览器，也可能在桌面壳的**内置浏览器页签**里（客户端优先拿
      // `sidebarRight.openTab('browser')`）。后者关不掉页签，所以文案不能只说"关闭此页"。
      res.end(page('已连接云文档', '授权完成。可以关闭此页（若是内置浏览器页签，直接切回对话即可）。'));
    } catch (err) {
      lastResult = { ok: false, reason: err?.reason ?? 'EXCHANGE_FAILED', message: err?.message };
      log('docs.login.failed', { reason: err?.reason ?? 'UNKNOWN' });
      res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page('连接失败', escapeHtml(err?.message ?? '换票失败，请回到 DSH 查看原因。'), 'err'));
    } finally {
      if (current) current.settle?.();
    }
  }

  return {
    /**
     * 开始一次登录。重复调用返回同一个地址，不会占两次端口。
     * @returns {Promise<{ authorizeUrl: string, port: number }>}
     */
    async begin() {
      if (pending !== null) return { authorizeUrl: pending.url, port: config.loopbackPort };

      const state = randomBytes(32).toString('hex');
      const server = createServer((req, res) => {
        let url;
        try {
          url = new URL(req.url ?? '/', `http://127.0.0.1:${config.loopbackPort}`);
        } catch {
          res.writeHead(400).end();
          return;
        }
        if (url.pathname !== callbackPath) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('not found');
          return;
        }
        void handleCallback(req, res, url);
      });

      await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.off('listening', onListening);
          if (err?.code === 'EADDRINUSE') {
            reject(new DocsError(
              'DOCS_PORT_IN_USE',
              `端口 ${config.loopbackPort} 被占用，请关闭占用该端口的程序后重试`,
              { kind: KIND.NETWORK, reason: REASON.NETWORK_UNREACHABLE, detail: { code: 'EADDRINUSE' } },
            ));
            return;
          }
          if (err?.code === 'EACCES' || err?.code === 'EPERM') {
            reject(new DocsError(
              'DOCS_PORT_BLOCKED',
              '登录被安全软件拦截，请联系 IT',
              { kind: KIND.NETWORK, reason: REASON.NETWORK_UNREACHABLE, detail: { code: err.code } },
            ));
            return;
          }
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(config.loopbackPort, '127.0.0.1');
      });

      const params = new URLSearchParams({
        client_id: config.appId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        state,
      });
      if (config.scopes.length > 0) params.set('scope', config.scopes.join(SCOPE_SEPARATOR));
      // 授权页与业务接口共用同一个路径前缀（私有化 `/openapi`，公有云为空串），
      // 否则改一处前缀会出现「授权能开、调用全 404」这种半通状态。
      const authorizePath = `${config.apiPrefix ?? '/openapi'}/oauth2/auth`;
      /*
       * URLSearchParams 会把 scope 里的逗号编码成 `%2C`。部分私有化网关的
       * 授权页只按原始查询串切分 scope，看到 `%2C` 时会把整串当成一个 scope 名
       * 并报 `invalid_scope`。逗号本身是 RFC 3986 允许的查询字符，这里还原成
       * 原始逗号，既保持可读也避免网关误解。
       */
      const query = params.toString().replace(/%2C/giu, ',');
      const url = `${config.ksoBaseUrl.replace(/\/+$/, '')}${authorizePath}?${query}`;

      const timer = setTimeout(() => {
        log('docs.login.timeout', {});
        lastResult = { ok: false, reason: 'TIMEOUT' };
        closePending();
      }, CALLBACK_TIMEOUT_MS);
      timer.unref?.();

      // 记下**发起这次授权的人**。回调时用它做兜底比对：即便实例不返回工号，
      // 也能发现「授权过程中 DSH 账号被换掉了」。
      const principal = readPrincipal(iam);
      pending = { state, url, server, timer, principal, settle: () => {} };
      log('docs.login.started', { port: config.loopbackPort, identity: principal ? 'iam' : 'none' });
      return { authorizeUrl: url, port: config.loopbackPort };
    },

    /** 最近一次回调的结局，供界面轮询。 */
    result() {
      return lastResult;
    },

    isPending() {
      return pending !== null;
    },

    stop() {
      closePending();
    },
  };
}
