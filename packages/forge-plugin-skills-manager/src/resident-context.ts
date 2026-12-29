import { buildQueryTools, type QueryToolPorts } from "./query-tools.js";

const NOOP = () => {};
const NOOP_PROXY = new Proxy({}, { get: () => NOOP }) as never;

/**
 * Pure side-effect-free resident context declaration for @heluo/forge-plugin-skills-manager.
 * Consumes the exact same `buildQueryTools` definition registered by `apply(ctx)`.
 */
export function describeResidentContext() {
  const queryDefs = buildQueryTools(NOOP_PROXY as QueryToolPorts, { projectCwds: () => [] });
  return {
    schemaVersion: 1,
    package: "@heluo/forge-plugin-skills-manager",
    tools: queryDefs.map((def) => ({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      loadingTier: "resident" as const,
      registrationMode: "static" as const,
      sourceFile: "packages/forge-plugin-skills-manager/src/query-tools.ts",
    })),
  };
}
