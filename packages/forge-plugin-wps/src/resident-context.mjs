import { buildDocsTools } from './tools.mjs';

/**
 * Pure side-effect-free resident context declaration for @heluo/forge-plugin-wps.
 * Consumes the exact same `buildDocsTools` definitions registered by `apply(ctx)`.
 */
export function describeResidentContext() {
  const defs = buildDocsTools({});
  return {
    schemaVersion: 1,
    package: '@heluo/forge-plugin-wps',
    tools: defs.map((def) => ({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      loadingTier: 'resident',
      registrationMode: 'static',
      sourceFile: 'packages/forge-plugin-wps/src/tools.mjs',
    })),
  };
}
