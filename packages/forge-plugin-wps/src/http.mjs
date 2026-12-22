/**
 * 给 Client 半读的本地端点。
 *
 * 这一层只回答"界面上要显示什么"和"按钮按下后做什么"，**不代理任何云文档数据**：
 * 搜索结果、文档详情只能由模型调工具拿，卡片也只用 `presentationMeta`。界面若绕过模型
 * 自己拉数据，用户就看不到"模型查了什么"，历史会话也无法复现（设计 §5.5）。
 *
 * 所以这里只有四个端点：状态、发起登录、断开、就绪探活。全部不回传 token 原文。
 */

import { normalizeError } from './errors.mjs';
import { openTrustedAuthorization } from './trusted-open.mjs';

export const DOCS_API_PREFIX = '/api/forge-docs';

/** 请求体上限：这四个端点都不需要正文，给 8 KiB 已经过多。 */
const MAX_BODY_BYTES = 8 * 1024;

const JSON_TYPE = 'application/json; charset=utf-8';

function ok(value) {
  return { status: 200, body: { ok: true, value } };
}

/**
 * 业务失败一律回 200 + `ok:false`：Client 半只判断 `ok`，不区分 HTTP 层与业务层。
 * 只有"路由不存在""请求体过大"这类**协议层**问题才用 4xx。
 */
function fail(err) {
  const e = normalizeError(err);
  return {
    status: 200,
    body: {
      ok: false,
      error: { code: e.code, message: e.message, kind: e.kind, reason: e.reason, retryable: e.retryable },
    },
  };
}

async function readBody(req) {
  if (req.method !== 'POST') return '';
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * @param {{
 *   config: object,
 *   broker: { status: Function, disconnect: Function },
 *   login: { begin: Function, result: Function, isPending: Function },
 *   openTrusted?: Function,
 *   probe?: () => Promise<object>,
 *   signMode?: 'local',
 *   repairIdentity?: Function,
 *   logger?: Function,
 * }} deps
 */
export function createDocsApi({ config, broker, login, openTrusted, probe, signMode = 'local', repairIdentity, admit, logger }) {
  const log = logger ?? (() => {});

  /**
   * 访问准入：/api/forge-docs/* 是宿主管理面的一部分，只允许本机所有者
   * （`connection.admit` 判定的 owner）访问。拒绝时用标准 HTTP 状态码回答，
   * 不泄露任何配置或账号信息。
   */
  function rejectionOf(request) {
    if (typeof admit !== 'function') return undefined;
    try {
      return admit(request);
    } catch {
      return 503;
    }
  }

  function rejected(status) {
    const code = status === 401 ? 'DOCS_AUTH_REQUIRED' : status === 403 ? 'DOCS_FORBIDDEN' : 'DOCS_HOST_UNAVAILABLE';
    const message = status === 401
      ? '未通过宿主访问校验：需要本机会话凭据'
      : status === 403
        ? '仅允许本机所有者访问云文档设置接口'
        : '宿主访问校验服务暂不可用';
    return { status, body: { ok: false, error: { code, message, kind: 'auth', retryable: false } } };
  }

  async function dispatch({ method, pathname, headers, request }) {
    const admitted = rejectionOf(request ?? { headers: headers ?? {}, method, url: pathname });
    if (admitted !== undefined) return rejected(admitted);
    // 前缀注册时宿主可能把完整路径透传过来，也可能已剥掉前缀，两种都认。
    const route = pathname.startsWith(DOCS_API_PREFIX)
      ? pathname.slice(DOCS_API_PREFIX.length) || '/'
      : pathname;

    if (method === 'GET' && route === '/status') {
      try {
        let status = await broker.status();
        // 老记录里可能没存昵称（登录链路修好之前写下的）。补一次，失败就算了：
        // 设置页显示"—"是缺信息，不该变成报错。
        if (status.connected === true && !status.userName && typeof repairIdentity === 'function') {
          try {
            const repaired = await repairIdentity();
            if (repaired === true) status = await broker.status();
          } catch {
            // 补不齐就照旧返回，界面显示 "—"
          }
        }
        // 白名单取字段，不 spread。下游今天不返回 token，不代表明天也不返回——
        // 这层是浏览器能直接读到的地方，默认必须是"什么都不给"。
        return ok({
          connected: status.connected === true,
          state: String(status.state ?? 'disconnected'),
          /*
           * `binding` 与 `connected` 是两个维度，必须分开给：
           *   verified   = 工号与 IAM 主体一致（硬校验）
           *   tagged     = 该实例不返回工号，只能靠发起人标签（软校验）
           *   unverified = 没有 IAM 会话，离线部署
           *   mismatch   = 凭据属于别人，connected 同时为 false
           * 界面要把这五种显示成不同的话，不能都写成「已连接」。
           */
          binding: String(status.binding ?? 'unverified'),
          // 脱敏工号（***86）：界面够认出「是不是我」，又不构成完整工号。
          account: String(status.exUserIdMasked ?? ''),
          userId: String(status.userId ?? ''),
          userName: String(status.userName ?? ''),
          scope: String(status.scope ?? ''),
          expiresAt: typeof status.expiresAt === 'number' ? status.expiresAt : null,
          site: config.ksoBaseUrl,
          appId: config.appId,
          // 签名恒为本进程算（CS 下线后没有第二条路），露出来是为了让排障时
          // 不必再从"没有别的值"去反推。
          signMode,
          pending: login.isPending(),
          lastResult: login.result(),
        });
      } catch (err) {
        return fail(err);
      }
    }

    if (method === 'POST' && route === '/login') {
      try {
        const started = await login.begin();
        /*
         * 回环已开始监听、state 已生成后再尝试壳内受信打开：失败不能让授权失败，
         * 一律回退到客户端既有的内置 browser 页签 / 系统浏览器路径。
         */
        const opened = await openTrustedAuthorization({
          openTrusted,
          authorizeUrl: started.authorizeUrl,
          logger: log,
        });
        log('docs.api.login_started', { port: started.port, openedVia: opened.openedVia });
        return ok({ ...started, ...opened });
      } catch (err) {
        return fail(err);
      }
    }

    if (method === 'POST' && route === '/logout') {
      try {
        await broker.disconnect();
        login.stop();
        log('docs.api.disconnected', {});
        return ok({ disconnected: true });
      } catch (err) {
        return fail(err);
      }
    }

    if (method === 'GET' && route === '/healthz') {
      /*
       * 就绪探活**只查本地**：站点、appId、密钥在不在。不发网络请求——
       * 界面要回答的是"现在能不能签名/换票"，而不是"对端服务活着吗"。
       * 密钥只回布尔，不回值，也不回长度。
       */
      let local = { keyPresent: false, site: config.ksoBaseUrl, appId: config.appId };
      try {
        if (typeof probe === 'function') local = { ...local, ...(await probe()) };
      } catch (err) {
        local.error = normalizeError(err).code;
      }
      return ok({ local });
    }

    return { status: 404, body: { ok: false, error: { code: 'DOCS_API_NOT_FOUND', message: '未知接口', kind: 'param' } } };
  }

  return { dispatch };
}

/** 适配 `webServer.register({ handler })`：Node 的 `(req, res)`。 */
export function toNodeRoute(api) {
  return async function handleForgeDocsRequest(req, res) {
    let result;
    try {
      const body = await readBody(req);
      if (body === null) {
        result = { status: 413, body: { ok: false, error: { code: 'DOCS_BODY_TOO_LARGE', message: '请求体过大', kind: 'param' } } };
      } else {
        let pathname = '/';
        try {
          pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        } catch {
          pathname = '/';
        }
        result = await api.dispatch({
          method: String(req.method ?? 'GET').toUpperCase(),
          pathname,
          headers: req.headers ?? {},
          request: req,
          rawBody: body,
        });
      }
    } catch {
      result = fail(new Error('internal'));
    }
    try {
      res.writeHead(result.status, { 'content-type': JSON_TYPE, 'cache-control': 'no-store' });
      res.end(JSON.stringify(result.body));
    } catch {
      // 连接已断，忽略
    }
  };
}
