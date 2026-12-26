import { buildActionTools, type ActionToolPorts } from "./action-tools.js";
import { buildQueryTools, type QueryToolPorts } from "./query-tools.js";
import type { HostContext } from "./host-types.js";

const NOOP = () => {};
const NOOP_PROXY = new Proxy({}, { get: () => NOOP }) as never;

/**
 * Pure side-effect-free resident context declaration for @heluo/forge-plugin-skills-manager.
 * Consumes the exact same `buildQueryTools` and `buildActionTools` definitions registered by `apply(ctx)`.
 */
export function describeResidentContext() {
  const queryDefs = buildQueryTools(NOOP_PROXY as QueryToolPorts, { projectCwds: () => [] });
  const noopCtx = { get: () => undefined, on: () => NOOP } as unknown as HostContext;
  const noopPorts = {
    confirmTimeoutMs: 1000,
    operations: { signal: new AbortController().signal },
    local: NOOP_PROXY,
    remote: NOOP_PROXY,
    audit: NOOP_PROXY,
  } as unknown as ActionToolPorts;
  const builtActions = buildActionTools(noopCtx, noopPorts, {
    projectCwds: () => [],
    registeredWorkspaces: () => [],
  });
  try {
    return {
      schemaVersion: 1,
      package: "@heluo/forge-plugin-skills-manager",
      tools: [
        ...queryDefs.map((def) => ({
          name: def.name,
          description: def.description,
          parameters: def.parameters,
          loadingTier: "resident" as const,
          registrationMode: "static" as const,
          sourceFile: "packages/forge-plugin-skills-manager/src/query-tools.ts",
        })),
        ...builtActions.definitions.map((def) => ({
          name: def.name,
          description: def.description,
          parameters: def.parameters,
          loadingTier: "resident" as const,
          registrationMode: "static" as const,
          sourceFile: "packages/forge-plugin-skills-manager/src/action-tools.ts",
        })),
      ],
    };
  } finally {
    builtActions.dispose();
  }
}
