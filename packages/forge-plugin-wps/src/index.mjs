/**
 * `@heluo/forge-plugin-wps` 的 DSH Host 入口（Cordis Plugin）。
 *
 * 装配顺序与三条纪律：
 *   1. `inject = []`，全部依赖走 `ctx.inject` 动态可选绑定。理由与 forge-devops-workbench 相同：
 *      宿主服务到达顺序不定，静态注入会让插件卡在 pending，而本插件的工具面即使没有
 *      `webServer` 也应该可用（只是没有界面）。
 *   2. **配置不完整不抛装配期异常**。设计 §5.1 原本写"装配期抛 `DOCS_CONFIG_INCOMPLETE`"，
 *      但真实后果比这严重：宿主把 `apply` 抛出的异常当成整条 entry 失败，插件与 6 个工具一起
 *      消失，`--dump-config` 也看不出原因（forge-gitee 的补丁层注释里踩过这个坑）。
 *      所以这里改成**降级**：工具照常注册，每次调用返回带缺失键名的错误信封（REQ-17）。
 *   3. 卸载只做两件事：关回环、清签名缓存。token 留在凭据 seam 里——`apply` 抛错或热重载
 *      不该把用户刚登录的授权抹掉。
 */

import {
  bindConnectionAdmission,
  connectionRejection,
} from '@heluo/forge-enterprise-bundle/connection-admission';
import { Config, mergeConfig, resolveConfig, validateConfig } from './config.mjs';
import { createDocsApi, toNodeRoute, DOCS_API_PREFIX } from './http.mjs';
import { createKsoClient } from './kso-client.mjs';
import { createLoginFlow } from './login.mjs';
import { createOAuthClient } from './oauth.mjs';
import { createSigner } from './signer.mjs';
import { createTokenBroker } from './token-broker.mjs';
import { createTokenStore, readSecret } from './store.mjs';
import { createFileBaselineStore } from './baselines.mjs';
import { buildDocsActions } from './tools.mjs';
import { bindUpload, cloudDocsService } from './publish.mjs';
import { DocsError, KIND, REASON, normalizeError } from './errors.mjs';

export const name = 'forge-wps';
export const inject = [];
export { Config, validateConfig };

/** 可选服务查找：`ctx.get` 优先，`ctx[name]` 兜底（严格注入代理下后者会抛，故包一层）。 */
function pickService(ctx, serviceName) {
  if (!ctx) return null;
  if (typeof ctx.get === 'function') {
    try {
      const svc = ctx.get(serviceName);
      if (svc && typeof svc === 'object') return svc;
    } catch {
      // 服务未注册，继续试属性访问
    }
  }
  try {
    if (ctx[serviceName] && typeof ctx[serviceName] === 'object') return ctx[serviceName];
  } catch {
    // 严格注入代理：未声明 inject 时读 ctx[name] 会抛
  }
  return null;
}

/**
 * @param {object} ctx Cordis Context
 * @param {object} [rawConfig]
 */
export function apply(ctx, rawConfig = {}) {
  const log = (event, fields) => {
    try {
      ctx?.logger?.info?.({ event, ...fields });
    } catch {
      // logger 不可用不影响功能
    }
  };
  const warn = (event, fields) => {
    try {
      ctx?.logger?.warn?.({ event, ...fields });
    } catch {
      // 同上
    }
  };

  const enterpriseBase = pickService(ctx, 'forgeEnterpriseBase');
  /*
   * 界面数据端点的访问准入：只允许本机所有者（`connection.admit`）。
   * 声明 `connection.authentication` 是严格注入代理的要求——admit 内部会读它。
   * 拿不到 connection 时一律 503（fail closed），不退化成"只靠凭据"。
   */
  const connectionAdmission = bindConnectionAdmission(ctx);
  let config = null;
  let configError = null;
  try {
    const row = ctx.fiber?.rawConfig ?? rawConfig;
    config = resolveConfig(mergeConfig(enterpriseBase?.docs ?? {}, row ?? {}), {
      zone: enterpriseBase?.network?.zone ?? null,
    });
  } catch (err) {
    configError = normalizeError(err);
    warn('docs.config.incomplete', { code: configError.code, detail: configError.detail });
  }

  let credentialsRef = pickService(ctx, 'credentials');
  let iamRef = pickService(ctx, 'iam');
  // 下载基线落在 Profile 数据目录（V0.5 §6）。缺这个服务时降级为无基线，不阻断工具。
  let profileContextRef = pickService(ctx, 'profileContext');

  /**
   * 给 broker / login 用的身份视图。
   *
   * 为什么不直接把 `iamRef` 传进去：`iam` 服务可能比 `credentials` 晚到，
   * 若在装配时捕获快照，晚到之后整个 runtime 要重建。包一层 getter，每次现取，
   * 两种到达顺序都能工作。
   *
   * 也不缓存 principal：`getSession()` 本身是快照且不刷新，用户可能在别处登出，
   * 缓存等于让「已登出」这个事实晚一步生效。
   */
  const iamView = {
    getSession() {
      try {
        return iamRef?.getSession?.() ?? null;
      } catch {
        // 严格注入代理下读未声明服务会抛；这里已经声明了 iam，仍兜一层防宿主异常
        return null;
      }
    },
  };

  /**
   * 惰性装配：只有真的要用时才建客户端，配置缺失时把错误留给调用点。
   *
   * **装配不再需要网络**：CS 下线后，`ksoBaseUrl` / `appId` 由配置直接给出，
   * 没有"问谁要配置"这一步，所以这里没有 await fetch、没有单飞、没有失败重试。
   * 唯一还是异步的是凭据服务——它可能比本插件晚到。
   */
  let runtime = null;
  let runtimePromise = null;
  let runtimeError = configError;

  async function ensureRuntime() {
    if (runtime !== null) return runtime;
    if (runtimeError) throw runtimeError;
    if (!credentialsRef) {
      throw new DocsError('DOCS_CREDENTIALS_UNAVAILABLE', '凭据服务不可用，无法保存或读取授权', {
        kind: KIND.AUTH,
        reason: REASON.CREDENTIALS_UNAVAILABLE,
      });
    }
    if (runtimePromise !== null) return runtimePromise;

    runtimePromise = (async () => {
      const store = createTokenStore({ credentials: credentialsRef });
      /*
       * 下载基线（V0.5）：从凭据库迁到 Profile 状态文件。
       * 断开连接只清 token，不动基线；缺 profileContext / 目录不可写 / 文件损坏时
       * 退化为无基线（冲突判定落 unknown），记一次 docs.baseline.store_unavailable。
       */
      const baselines = createFileBaselineStore({
        profileContext: profileContextRef,
        onUnavailable: (reason) => warn('docs.baseline.store_unavailable', { reason }),
      });

      /*
       * 密钥**按引用现取**，两处共用同一个 getter：签名与换票用同一把 key，
       * 也就不会出现"签名对、换票错"这种只在某一跳暴露的不一致。
       * getter 每次调用都去凭据库读，轮换后下一次请求立即生效（P11 末条）。
       */
      const resolveAppKey = async () => {
        const fromStore = await readSecret({
          credentials: credentialsRef,
          refName: config.credentialRefs.appKey,
        });
        return fromStore;
      };

      const oauth = createOAuthClient({
        ksoBaseUrl: config.ksoBaseUrl,
        apiPrefix: config.apiPrefix,
        appId: config.appId,
        resolveAppKey,
        timeoutMs: config.httpTimeoutMs,
        logger: log,
      });

      const broker = createTokenBroker({
        store, oauth, iam: iamView, identityStrict: config.identityStrict,
        site: config.ksoBaseUrl, appId: config.appId,
        fallbackScope: config.scopes.join(','), logger: log,
      });
      const signer = createSigner({
        appId: config.appId,
        resolveAppKey,
        ttlSeconds: config.signCacheTtlSeconds,
        logger: log,
      });
      const createClient = options => createKsoClient({ config, broker, signer, logger: log, ...options });
      const kso = createClient();
      const login = createLoginFlow({
        config,
        oauth,
        broker,
        kso,
        iam: iamView,
        identityStrict: config.identityStrict,
        logger: log,
      });

      /**
       * 给老记录补昵称。登录链路修好之前落库的 grant 里 `userName` 是空的，
       * 设置页会一直显示"—"，除非用户重新授权一次。
       *
       * 节流 60 秒：`/status` 在授权等待期间每 1.5 秒被轮询一次，不节流等于拿界面
       * 刷新频率去打 KSO。失败也返回 false 且不抛——缺昵称是缺信息，不是故障。
       */
      let identityRepairAt = 0;
      let identityRepairInflight = null;
      const repairIdentity = async () => {
        const now = Date.now();
        if (now - identityRepairAt < 60 * 1000) return false;
        if (identityRepairInflight !== null) return identityRepairInflight;
        identityRepairAt = now;
        identityRepairInflight = (async () => {
          try {
            const me = await kso.whoami();
            if (!me.name && !me.id) return false;
            await broker.patchIdentity({
              ...(me.name ? { userName: me.name } : {}),
              ...(me.id ? { userId: me.id, userKey: me.id } : {}),
            });
            log('docs.identity.repaired', { hasName: Boolean(me.name), hasId: Boolean(me.id) });
            return Boolean(me.name || me.id);
          } catch (err) {
            log('docs.identity.repair_failed', { reason: err?.reason ?? 'UNKNOWN' });
            return false;
          } finally {
            identityRepairInflight = null;
          }
        })();
        return identityRepairInflight;
      };

      const api = createDocsApi({
        config,
        broker,
        login,
        /*
         * 壳内登录会话复用（受信打开）：`iam` 可能晚到或来自没有该能力的旧宿主，
         * 这里按调用时现取；缺失或未实现时拒绝码为「不可用」，端点自动回退浏览器路径。
         */
        openTrusted: (request) => {
          const iam = iamRef;
          if (!iam || typeof iam.openTrusted !== 'function') {
            return Promise.reject(Object.assign(
              new Error('trusted open unavailable'),
              { code: 'IAM_TRUSTED_OPEN_UNAVAILABLE' },
            ));
          }
          return iam.openTrusted(request);
        },
        probe: () => oauth.probe(),
        signMode: signer.mode,
        repairIdentity,
        admit: (request) => connectionRejection(request, connectionAdmission.getConnection),
        logger: log,
      });

      log('docs.runtime.ready', {
        ksoBaseUrl: config.ksoBaseUrl,
        appId: config.appId,
        // 只记模式，不记密钥：日志会落盘。
        signMode: signer.mode,
      });
      return { store, baselines, oauth, broker, signer, kso, uploadClient: createClient, login, api, config };
    })();

    try {
      runtime = await runtimePromise;
    } catch (err) {
      runtimePromise = null;
      throw err;
    }
    runtimePromise = null;
    return runtime;
  }

  /**
   * 工具面用的代理：任何一个方法调用都会先逼出运行时。
   * 这样"配置缺失"发生在工具调用时，而不是让整个包从宿主里消失。
   * 这里的方法本身都返回 promise，所以包一层 await 不改变调用方看到的东西。
   */
  function lazy(target, methods) {
    const out = {};
    for (const method of methods) {
      out[method] = async (...args) => {
        const rt = await ensureRuntime();
        return rt[target][method](...args);
      };
    }
    return out;
  }

  const ksoProxy = lazy('kso', [
    'whoami', 'listDrives', 'listChildren', 'listAllChildren', 'search', 'meta',
    'download', 'fetchBytes',
  ]);
  const brokerProxy = lazy('broker', ['status', 'getAccessToken', 'saveGrant', 'patchIdentity', 'disconnect', 'epoch']);
  // 基线也要惰性：它和 kso 一样依赖 credentials 服务到齐，不能在 apply 期就建。
  const baselinesProxy = {
    get: async (fileId) => (await ensureRuntime()).baselines.get(fileId),
    set: async (fileId, data) => (await ensureRuntime()).baselines.set(fileId, data),
  };

  let disposed = false;
  const { tools: toolDefs, upload } = buildDocsActions({
    openUpload: bindUpload({ iam: iamView, runtime: ensureRuntime, active: () => !disposed && !!credentialsRef }),
    kso: ksoProxy, broker: brokerProxy, baselines: baselinesProxy, config, logger: log,
  });

  ctx.provide('forgeCloudDocs', cloudDocsService(upload));

  // ---- 工具面 ----------------------------------------------------------------
  let mountedTools = null;
  const mountTools = (toolsSvc) => {
    if (!toolsSvc || typeof toolsSvc.register !== 'function') return null;
    if (mountedTools === toolsSvc) return null;
    mountedTools = toolsSvc;
    const disposers = toolDefs.map((def) => {
      try {
        return toolsSvc.register(def);
      } catch (err) {
        // 单个工具注册失败不该带垮其余几个；错误必须留痕，否则"少了一个工具"无从查起。
        warn('docs.tools.register_failed', { tool: def.name, reason: String(err?.message ?? err) });
        return null;
      }
    });
    return () => {
      for (const dispose of disposers) {
        try {
          dispose?.();
        } catch {
          // 重复注销，忽略
        }
      }
      if (mountedTools === toolsSvc) mountedTools = null;
    };
  };

  // ---- 界面数据端点 -----------------------------------------------------------
  let mountedWebServer = null;
  const mountRoute = (webServer) => {
    if (!webServer || typeof webServer.register !== 'function') return;
    if (mountedWebServer === webServer) return;
    mountedWebServer = webServer;

    // 路由处理器必须能在配置缺失时也回答：界面要靠它显示"缺什么配置"。
    const handler = async (req, res) => {
      let api;
      try {
        api = (await ensureRuntime()).api;
      } catch (err) {
        const e = normalizeError(err);
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({
          ok: false,
          error: { code: e.code, message: e.message, kind: e.kind, reason: e.reason, retryable: false },
        }));
        return;
      }
      await toNodeRoute(api)(req, res);
    };

    const reg = webServer.register({
      kind: 'prefix',
      path: DOCS_API_PREFIX,
      handler,
      // 宿主 Web 路由默认要认证；本插件处理器自己经 connection.admit 校验并回 401/403/503，
      // 声明 anonymous 才能让请求到达处理器而不是被宿主提前拦掉。
      auth: 'anonymous',
      description: 'Heluo Forge cloud docs API',
    });
    if (typeof reg === 'function') {
      const disposer = () => {
        try {
          reg();
        } catch {
          // 已注销
        }
      };
      if (typeof ctx?.effect === 'function') ctx.effect(() => disposer);
    }
  };

  // ---- 动态注入 ---------------------------------------------------------------
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['credentials'], (scope) => {
      credentialsRef = scope.credentials;
      // 凭据服务晚到时，之前记录下来的"不可用"要失效，允许重新装配。
      if (runtimeError?.reason === REASON.CREDENTIALS_UNAVAILABLE) runtimeError = configError;
      return () => {
        if (credentialsRef === scope.credentials) credentialsRef = null;
      };
    });
    /*
     * `iam` **必须单独 inject**，不能和 credentials 写进同一个数组。
     * 同一数组的语义是「这些服务都到齐才回调」：在没接统一认证的旧宿主上 `iam` 永远不到，
     * 连带 credentials 也不触发，插件与 6 个工具会整条消失，而 `--dump-config` 看不出原因。
     * 分开后仍可独立装配；上传入口必须在每次调用时确认 IAM 身份。
     */
    ctx.inject(['iam'], (scope) => {
      iamRef = scope.iam;
      return () => {
        if (iamRef === scope.iam) iamRef = null;
      };
    });
    /*
     * profileContext 是可选服务：缺席时基线降级为无（不阻断工具），晚到时若能重建
     * 就把基线 store 换成落盘版本。runtime 尚未建立时只更新引用，ensureRuntime 会用到。
     */
    ctx.inject(['profileContext'], (scope) => {
      profileContextRef = scope.profileContext;
      if (runtime !== null) {
        runtime.baselines = createFileBaselineStore({
          profileContext: profileContextRef,
          onUnavailable: (reason) => warn('docs.baseline.store_unavailable', { reason }),
        });
      }
      return () => {
        if (profileContextRef === scope.profileContext) profileContextRef = null;
      };
    });
    ctx.inject(['tools'], (scope) => {
      const disposeAll = mountTools(scope.tools);
      return () => disposeAll?.();
    });
    ctx.inject(['webServer'], (scope) => {
      mountRoute(scope.webServer);
      return () => {
        if (mountedWebServer === scope.webServer) mountedWebServer = null;
      };
    });
  }

  // 服务可能已经在场，先尝试挂一次，再让 inject 处理后续变化。
  const initialTools = pickService(ctx, 'tools');
  if (initialTools) {
    const dispose = mountTools(initialTools);
    if (typeof dispose === 'function' && typeof ctx?.effect === 'function') ctx.effect(() => dispose);
  }
  const initialWebServer = pickService(ctx, 'webServer');
  if (initialWebServer) mountRoute(initialWebServer);

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {
      disposed = true;
      // 只关回环与缓存：token 属于用户，不随插件生命周期清除。
      try {
        runtime?.login?.stop();
      } catch {
        // 未装配过，忽略
      }
      try {
        runtime?.signer?.clearCache();
      } catch {
        // 同上
      }
      try {
        connectionAdmission.dispose();
      } catch {
        // 注入已释放
      }
      runtime = null;
    });
  }

  /*
   * 必须返回 undefined（或清理函数/清理函数集合）：
   * Cordis 的 `Fiber._execute` 把 `apply` 的返回值当作 effect 处理，普通对象
   * 会直接抛 `TypeError: Invalid effect`，整条 entry 启动失败，前面注册的工具
   * 随 fiber 卸载一起消失——表现是"插件能显示、能授权，但模型工具列表里空无一物"。
   * 清理逻辑已经通过 `ctx.effect` 注册，这里不再返回业务对象。
   */
  return undefined;
}
