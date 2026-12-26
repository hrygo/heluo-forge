import { buildDevopsTools } from './tools.mjs';

/**
 * Pure side-effect-free resident context declaration for @heluo/forge-plugin-devops.
 * Consumes the exact same `buildDevopsTools` definitions registered by `apply(ctx)`.
 */
export function describeResidentContext() {
  const defs = buildDevopsTools({});
  return {
    schemaVersion: 1,
    package: '@heluo/forge-plugin-devops',
    tools: defs.map((def) => ({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      loadingTier: 'resident',
      registrationMode: 'static',
      sourceFile: 'packages/forge-plugin-devops/src/tools.mjs',
    })),
  };
}
