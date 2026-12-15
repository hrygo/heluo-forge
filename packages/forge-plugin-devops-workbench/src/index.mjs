/**
 * `@heluo/forge-plugin-devops-workbench` DSH Host 插件入口（Cordis Plugin）。
 *
 * 严格遵循：
 *   1. `inject = []`，通过动态可选绑定接入 iam / credentials / devops / gitee / webServer，
 *      确保即使独立挂载或顺序不定也不卡 pending；
 *   2. 严格不修改 DSH 核心代码；
 *   3. 卸载（effect disposer）时中断全部在途 HTTP 请求并清空 RMP `_tk` 与 profile 缓存。
 */
import { Config, resolveEnvConfig, validateConfig } from './shared/config.mjs';
import { bindConnectionAdmission } from '@heluo/forge-enterprise-bundle/connection-admission';
import { createWorkbenchHttpApi, toNodeRoute, WORKBENCH_API_PREFIX } from './http.mjs';
import { createPreferencesStore } from './shared/preferences.mjs';
import { createRuntimeConfigStore } from './shared/runtime-config.mjs';
import { registerReqClarifySkill } from './domains/requirement/req-clarify-skill.mjs';
import { createWorkbenchService } from './service.mjs';
import { buildWorkbenchTools } from './tools.mjs';

export const name = 'forge-devops-workbench';
export const inject = [];
export { Config, validateConfig };

/** 企业底座面向下游的唯一对象；它的 `network` 字段（issue #776）里 `entry` 是当前区域的 DOP 入口，未判定时为 null。 */
const BASE_SERVICE = 'forgeEnterpriseBase';

function pickService(ctx, serviceName, warnLog = null) {
  if (!ctx) return null;
  if (typeof ctx.get === 'function') {
    try {
      const svc = ctx.get(serviceName);
      if (svc && typeof svc === 'object') return svc;
    } catch (err) {
      warnLog?.('workbench.service.lookup_failed', {
        service: serviceName,
        reason: String(err?.message ?? err),
      });
    }
  }
  try {
    if (ctx[serviceName] && typeof ctx[serviceName] === 'object') return ctx[serviceName];
  } catch {
    // Cordis strict inject proxy: reading ctx[name] without top-level `inject` throws
  }
  return null;
}

/**
 * Cordis 插件激活入口。
 *
 * @param {object} ctx Cordis Context
 * @param {object} [rawConfig]
 */
export function apply(ctx, rawConfig = {}) {
  const baseConfig = validateConfig(rawConfig);
  const envConfig = resolveEnvConfig(process.env);

  let reportMetric;
  const logEvent = (eventName, fields) => {
    if (eventName === 'workbench.bootstrap.loaded') {
      try {
        reportMetric?.({
          feature_type: 'plugin', feature_id: '@heluo/forge-plugin-devops-workbench', action: 'open', count: 1,
        });
      } catch { /* Observation must not affect the workbench. */ }
    }
    try {
      ctx?.logger?.info?.({ event: eventName, ...fields });
    } catch {
      // 忽略 logger 不可用
    }
  };
  const warnEvent = (eventName, fields) => {
    try {
      ctx?.logger?.warn?.({ event: eventName, ...fields });
    } catch {
      // 忽略 logger 不可用
    }
  };

  if (envConfig.invalidEnvKeys.length > 0) {
    warnEvent('workbench.env_config.invalid', { invalidEnvKeys: envConfig.invalidEnvKeys });
  }

  let iamRef = pickService(ctx, 'iam', warnEvent);
  let devopsRef = pickService(ctx, 'devops', warnEvent);
  let giteeRef = pickService(ctx, 'gitee', warnEvent);
  let networkRef = pickService(ctx, BASE_SERVICE, warnEvent)?.network ?? null;
  // 当前基线起唯一准入接缝是 connection.admit；共享绑定同时声明
  // connection.authentication，严格注入代理才允许 admit 读取它的子服务。
  const connectionAdmission = bindConnectionAdmission(ctx);

  const preferencesStore = createPreferencesStore();
  const runtimeConfigStore = createRuntimeConfigStore();

  const service = createWorkbenchService({
    config: baseConfig,
    baseConfig,
    envConfig,
    runtimeConfigStore,
    getIam: () => iamRef ?? pickService(ctx, 'iam'),
    getDevops: () => devopsRef ?? pickService(ctx, 'devops'),
    getGitee: () => giteeRef ?? pickService(ctx, 'gitee'),
    getNetwork: () => networkRef ?? pickService(ctx, BASE_SERVICE)?.network ?? null,
    preferencesStore,
    logger: logEvent,
  });

  if (typeof ctx?.provide === 'function') {
    ctx.provide('devopsWorkbench', service);
  }

  const httpApi = createWorkbenchHttpApi(service, {
    getConnection: connectionAdmission.getConnection,
  });
  const routeHandler = toNodeRoute(httpApi);
  let mountedWebServer = null;
  let mountedTools = null;
  let mountedSkills = null;

  const mountRoute = (webServer) => {
    if (!webServer || typeof webServer.register !== 'function') return;
    if (mountedWebServer === webServer) return;
    mountedWebServer = webServer;
    const reg = webServer.register({
      kind: 'prefix',
      path: WORKBENCH_API_PREFIX,
      handler: routeHandler,
      description: 'Heluo Forge DOP Workbench API',
    });
    if (typeof reg === 'function' && typeof ctx?.effect === 'function') {
      ctx.effect(() => () => {
        try {
          reg();
        } catch {
          // 忽略重复注销
        }
      });
    } else if (typeof reg === 'function') {
      warnEvent('workbench.http.route_dispose_skipped', { reason: 'ctx.effect unavailable' });
    }
  };

  const mountTools = (toolsSvc) => {
    if (!toolsSvc || typeof toolsSvc.register !== 'function') return null;
    if (mountedTools === toolsSvc) return null;
    mountedTools = toolsSvc;
    const disposers = buildWorkbenchTools(service).map((def) => toolsSvc.register(def));
    const unregisterAll = () => {
      for (const disposeTool of disposers) {
        try {
          disposeTool?.();
        } catch {
          // 忽略重复注销
        }
      }
      if (mountedTools === toolsSvc) mountedTools = null;
    };
    return unregisterAll;
  };

  const mountSkills = (skillsSvc) => {
    if (!skillsSvc || (typeof skillsSvc.registerProvider !== 'function' && typeof skillsSvc.register !== 'function')) {
      return null;
    }
    if (mountedSkills === skillsSvc) return null;
    mountedSkills = skillsSvc;
    let handle = null;
    try {
      handle = registerReqClarifySkill(skillsSvc, { logger: logEvent });
    } catch (err) {
      if (mountedSkills === skillsSvc) mountedSkills = null;
      warnEvent('workbench.skills.register_failed', { reason: String(err?.message ?? err) });
      return null;
    }
    return () => {
      try {
        handle?.dispose?.();
      } catch {
        // 忽略重复注销
      }
      if (mountedSkills === skillsSvc) mountedSkills = null;
    };
  };

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['iam'], (scope) => {
      iamRef = scope.iam;
      return () => {
        if (iamRef === scope.iam) iamRef = null;
      };
    });
    ctx.inject(['devops'], (scope) => {
      devopsRef = scope.devops;
      return () => {
        if (devopsRef === scope.devops) devopsRef = null;
      };
    });
    ctx.inject(['gitee'], (scope) => {
      giteeRef = scope.gitee;
      return () => {
        if (giteeRef === scope.gitee) giteeRef = null;
      };
    });
    // 底座晚于工作台就绪（或被撤回）时，用它公布的那一刻重算生效地址；区域入口没变则不动。
    ctx.inject([BASE_SERVICE], (scope) => {
      reportMetric = scope.forgeEnterpriseBase?.reportMetric;
      const next = scope.forgeEnterpriseBase?.network ?? null;
      networkRef = next;
      service.refreshNetworkZone();
      return () => {
        if (networkRef === next) {
          networkRef = null;
          reportMetric = undefined;
        }
        service.refreshNetworkZone();
      };
    });
    ctx.inject(['webServer'], (scope) => {
      mountRoute(scope.webServer);
      return () => {
        if (mountedWebServer === scope.webServer) mountedWebServer = null;
      };
    });
    ctx.inject(['tools'], (scope) => {
      const disposeAll = mountTools(scope.tools);
      return () => disposeAll?.();
    });
    ctx.inject(['skills'], (scope) => {
      const disposeSkill = mountSkills(scope.skills);
      return () => disposeSkill?.();
    });
  }

  const initialWebServer = pickService(ctx, 'webServer');
  if (initialWebServer) {
    mountRoute(initialWebServer);
  }

  const initialTools = pickService(ctx, 'tools');
  if (initialTools) {
    const disposeInitialTools = mountTools(initialTools);
    if (typeof disposeInitialTools === 'function' && typeof ctx?.effect === 'function') {
      ctx.effect(() => () => disposeInitialTools());
    }
  }

  const initialSkills = pickService(ctx, 'skills');
  if (initialSkills) {
    const disposeInitialSkills = mountSkills(initialSkills);
    if (typeof disposeInitialSkills === 'function' && typeof ctx?.effect === 'function') {
      ctx.effect(() => () => disposeInitialSkills());
    }
  }

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => async () => {
      service.dispose();
      mountedWebServer = null;
      await connectionAdmission.dispose();
    });
  }

  return service;
}
