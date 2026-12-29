import { buildQueryTools } from "./query-tools.js";
const NOOP = () => {
};
const NOOP_PROXY = new Proxy({}, { get: () => NOOP });
function describeResidentContext() {
  const queryDefs = buildQueryTools(NOOP_PROXY, { projectCwds: () => [] });
  return {
    schemaVersion: 1,
    package: "@heluo/forge-plugin-skills-manager",
    tools: queryDefs.map((def) => ({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      loadingTier: "resident",
      registrationMode: "static",
      sourceFile: "packages/forge-plugin-skills-manager/src/query-tools.ts"
    }))
  };
}
export {
  describeResidentContext
};
