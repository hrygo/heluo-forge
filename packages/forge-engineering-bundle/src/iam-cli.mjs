/**
 * 设置页的 IAM CLI 状态端点（issue #1203）：只读，不写盘、不记录用户名或令牌。
 * 每次 GET 都重读 profile 的工具链记录并重新探测认证状态，页面刷新即可看到最新结论。
 */
import { iamCliReadiness } from '@heluo/forge-enterprise-bundle/iam-cli-readiness';

export const IAM_CLI_API_PREFIX = '/api/forge-engineering/iam-cli';

function respond(res, status, payload) {
  res.statusCode = status;
  res.setHeader?.('content-type', 'application/json; charset=utf-8');
  res.setHeader?.('cache-control', 'no-store');
  res.end(JSON.stringify(payload));
}

const readContextService = (target, key) => {
  if (target === null || target === undefined) return undefined;
  if (typeof target.get === 'function') return target.get(key);
  return target[key];
};

/** 同源 GET：返回当前 IAM CLI 的安装位置、来源、版本、认证状态与修复提示。 */
export function createIamCliHandler({ resolveRuntimeDeps = () => null, resolveProfileDir = () => null, env = process.env, now = () => new Date(), readiness = iamCliReadiness } = {}) {
  return async (req, res) => {
    try {
      const method = String(req?.method ?? 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.setHeader?.('allow', 'GET, HEAD');
        respond(res, 405, { ok: false, error: { code: 'method-not-allowed' } });
        return;
      }
      const runtimeDeps = typeof resolveRuntimeDeps === 'function' ? resolveRuntimeDeps() : null;
      const profileDir = typeof resolveProfileDir === 'function' ? resolveProfileDir() : null;
      const iamCli = await readiness({
        ...(runtimeDeps ? { runtimeDeps } : {}),
        profileDir: typeof profileDir === 'string' && profileDir !== '' ? profileDir : null,
        env,
        now,
      });
      respond(res, 200, { ok: true, iamCli });
    } catch {
      respond(res, 500, { ok: false, error: { code: 'internal-error' } });
    }
  };
}

/** 把路由接到当前 profile；webServer 缺失或同前缀冲突时只是没有 HTTP 入口。 */
export function registerIamCliRoute(ctx) {
  let dispose = null;
  const mount = (scope) => {
    if (dispose !== null) return;
    const server = readContextService(scope ?? ctx, 'webServer');
    if (!server || typeof server.register !== 'function') return;
    try {
      const off = server.register({
        kind: 'prefix',
        path: IAM_CLI_API_PREFIX,
        auth: 'required',
        handler: createIamCliHandler({
          resolveRuntimeDeps: () => readContextService(ctx, 'forgeEnterpriseBase')?.deps ?? null,
          resolveProfileDir: () => readContextService(ctx, 'profileContext')?.dir ?? null,
        }),
        description: '企业研发套件 IAM CLI 状态',
      });
      let active = true;
      const teardown = () => {
        if (!active) return;
        active = false;
        if (dispose === teardown) dispose = null;
        if (typeof off === 'function') off();
      };
      dispose = teardown;
      if (typeof scope?.effect === 'function') scope.effect(() => teardown);
      else if (typeof ctx.effect === 'function') ctx.effect(() => teardown);
    } catch {
      dispose = null;
    }
  };
  mount(ctx);
  if (typeof ctx.inject === 'function') ctx.inject(['webServer'], (host) => mount(host));
  return {
    dispose: () => {
      dispose?.();
    },
  };
}
