import { Config, ENVIRONMENTS, ENVIRONMENT_CONFIG_KEYS, mergeConfig, validateConfig } from './config.mjs';
import { ChannelError, publicError } from './errors.mjs';
import { API_PATH, createRoutes } from './routes.mjs';
import { createService } from './service.mjs';
import { createKeepAwake } from './keep-awake.mjs';

export const name = 'forge-xiaoyuan';
// connection.admit 在内部读取 connection.authentication；当前基线的严格注入代理
// 只允许同一作用域声明过的关联服务（connection:authentication），缺一项就会在每次设置请求上抛错。
export const inject = ['workspaceRegistry', 'sessionController', 'sessions', 'webServer', 'connection', 'connection:authentication', 'credentials', 'forgeEnterpriseBase'];
export { Config };

/**
 * The configuration the plugin runs with (CORP-DSH-ARCH-010 §8.2): the enterprise
 * namespace, `forgeEnterpriseBase.xiaoyuan`, under the raw row configuration, so that a
 * field the patch layers spell out wins. The row is the value the Host hands to `apply`
 * only when there is no fiber to read it from: with a fiber, that value is the row after
 * its schema, defaults included, and would override the namespace field by field.
 *
 * `deployment` is the environments the configuration states, the way the service reads
 * them; undefined when there are none or the channel is off. The tokens are not read
 * here: each connection reads its environment's by reference. Without a namespace the
 * plugin has no enterprise configuration and does not fall back to another source.
 *
 * @param {{namespace?: object, hostConfig?: object, row?: object}} parts
 * @returns {{value: object, deployment: {profiles: object} | undefined}}
 */
export function resolveConfig({ namespace, hostConfig = {}, row }) {
  const parsed = validateConfig(mergeConfig(namespace ?? {}, row ?? hostConfig));
  if (parsed.issues) throw new ChannelError('CONFIG_INVALID');
  const stated = ENVIRONMENTS
    .map((id) => [id, parsed.value[ENVIRONMENT_CONFIG_KEYS[id]]])
    .filter(([, connection]) => connection !== undefined);
  return {
    value: parsed.value,
    deployment: !parsed.value.enabled || stated.length === 0 ? undefined : { profiles: Object.fromEntries(stated) },
  };
}

export async function apply(ctx, hostConfig = {}) {
  const { value, deployment } = resolveConfig({
    namespace: ctx.forgeEnterpriseBase?.xiaoyuan,
    hostConfig,
    row: ctx.fiber?.rawConfig,
  });
  const report = (error) => {
    const { code, message } = publicError(error);
    if (code === 'FILE_DELIVERY_FAILED') console.warn('forge-xiaoyuan:', code, message);
    else console.warn('forge-xiaoyuan:', code);
  };
  const service = createService(ctx, value, { report, keepAwake: createKeepAwake({ report }), deployment });
  ctx.effect(() => {
    // 当前基线的 Web 路由默认要求认证；本插件的处理器自行校验请求来源与令牌（无权时 401/403），
    // 显式声明 anonymous 才能让这层校验保持原语义，而不是被宿主在处理器之前拦成 401。
    const unregister = ctx.webServer.register({
      kind: 'prefix', path: API_PATH, handler: createRoutes(service, () => ctx.connection, report), auth: 'anonymous',
    });
    service.start();
    return async () => {
      unregister();
      await service.close();
    };
  }, name);
}
