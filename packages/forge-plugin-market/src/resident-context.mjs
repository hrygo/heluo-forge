import { buildMarketTools } from './market-tools.mjs';

/**
 * Pure side-effect-free resident context declaration for @heluo/forge-plugin-market.
 * Consumes the exact same `buildMarketTools` definitions registered by `apply(ctx)`.
 */
export function describeResidentContext() {
  const defs = buildMarketTools(null, {});
  return {
    schemaVersion: 1,
    package: '@heluo/forge-plugin-market',
    tools: defs.map((def) => ({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      loadingTier: 'resident',
      registrationMode: 'static',
      sourceFile: 'packages/forge-plugin-market/src/market-tools.mjs',
    })),
  };
}
