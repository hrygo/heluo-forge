import { Config, validateConfig } from './config.mjs';
import { loadDeploymentEnvironments } from './deployment-environments.mjs';
import { ChannelError, publicError } from './errors.mjs';
import { API_PATH, createRoutes } from './routes.mjs';
import { createService } from './service.mjs';
import { createKeepAwake } from './keep-awake.mjs';

export const name = 'forge-xiaoyuan';
export const inject = ['workspaceRegistry', 'sessionController', 'sessions', 'webServer', 'connection', 'credentials'];
export { Config };

export async function apply(ctx, rawConfig = {}) {
  const parsed = validateConfig(rawConfig);
  if (parsed.issues) throw new ChannelError('CONFIG_INVALID');
  const report = (error) => {
    const { code, message } = publicError(error);
    if (code === 'FILE_DELIVERY_FAILED') console.warn('forge-xiaoyuan:', code, message);
    else console.warn('forge-xiaoyuan:', code);
  };
  const deployment = parsed.value.enabled ? await loadDeploymentEnvironments(ctx.get('credentials')) : undefined;
  const service = createService(ctx, parsed.value, { report, keepAwake: createKeepAwake({ report }), deployment });
  ctx.effect(() => {
    const unregister = ctx.webServer.register({
      kind: 'prefix', path: API_PATH, handler: createRoutes(service, () => ctx.connection, report),
    });
    service.start();
    return async () => {
      unregister();
      await service.close();
    };
  }, name);
}
