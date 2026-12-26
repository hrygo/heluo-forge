import { buildGiteeTools } from './gitee-tools.mjs';

const NOOP = () => {};
const PURE_STUB_SERVICE = new Proxy({}, { get: () => NOOP });

/**
 * Pure side-effect-free resident context declaration for @heluo/forge-plugin-gitee.
 * Consumes the exact same `buildGiteeTools` definitions registered by `apply(ctx)`.
 */
export function describeResidentContext() {
  const defs = buildGiteeTools(PURE_STUB_SERVICE, { resolveGitCwd: NOOP });
  return {
    schemaVersion: 1,
    package: '@heluo/forge-plugin-gitee',
    tools: defs.map((def) => ({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      loadingTier: 'resident',
      registrationMode: 'static',
      sourceFile: 'packages/forge-plugin-gitee/src/gitee-tools.mjs',
    })),
  };
}
