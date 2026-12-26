import { buildActionTools } from "./action-tools.js";
import { buildQueryTools } from "./query-tools.js";
const NOOP = () => {
};
const NOOP_PROXY = new Proxy({}, { get: () => NOOP });
function describeResidentContext() {
  const queryDefs = buildQueryTools(NOOP_PROXY, { projectCwds: () => [] });
  const noopCtx = { get: () => void 0, on: () => NOOP };
  const noopPorts = {
    confirmTimeoutMs: 1e3,
    operations: { signal: new AbortController().signal },
    local: NOOP_PROXY,
    remote: NOOP_PROXY,
    audit: NOOP_PROXY
  };
  const builtActions = buildActionTools(noopCtx, noopPorts, {
    projectCwds: () => [],
    registeredWorkspaces: () => []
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
          loadingTier: "resident",
          registrationMode: "static",
          sourceFile: "packages/forge-plugin-skills-manager/src/query-tools.ts"
        })),
        ...builtActions.definitions.map((def) => ({
          name: def.name,
          description: def.description,
          parameters: def.parameters,
          loadingTier: "resident",
          registrationMode: "static",
          sourceFile: "packages/forge-plugin-skills-manager/src/action-tools.ts"
        }))
      ]
    };
  } finally {
    builtActions.dispose();
  }
}
export {
  describeResidentContext
};
