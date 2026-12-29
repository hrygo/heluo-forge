import { buildMailTools } from './tools.mjs';

/**
 * Pure side-effect-free resident context declaration for @heluo/forge-plugin-mail.
 * Consumes the exact same `buildMailTools` definitions registered by `apply(ctx)`.
 */
export function describeResidentContext() {
  const defs = buildMailTools({});
  return {
    schemaVersion: 1,
    package: '@heluo/forge-plugin-mail',
    tools: defs.map((def) => ({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      loadingTier: 'resident',
      registrationMode: 'static',
      sourceFile: 'packages/forge-plugin-mail/src/tools.mjs',
    })),
  };
}
