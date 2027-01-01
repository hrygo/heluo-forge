import { isAbsolute } from "node:path";
function registeredWorkspacePaths(ctx) {
  try {
    const registry = typeof ctx.get === "function" ? ctx.get("workspaceRegistry") : void 0;
    if (!registry || typeof registry.list !== "function" || !registry.environments || typeof registry.environments.get !== "function") {
      return void 0;
    }
    const workspaces = registry.list();
    if (!Array.isArray(workspaces)) return void 0;
    const seen = /* @__PURE__ */ new Set();
    const paths = [];
    let resolvedAnyEnvironment = false;
    for (const workspace of workspaces) {
      const envId = typeof workspace?.defaultEnvironmentId === "string" ? workspace.defaultEnvironmentId.trim() : "";
      if (!envId) continue;
      const environment = registry.environments.get(envId);
      if (!environment || !Array.isArray(environment.resources)) continue;
      resolvedAnyEnvironment = true;
      for (const resource of environment.resources) {
        if (resource?.kind !== "dir" || typeof resource.path !== "string") continue;
        const trimmed = resource.path.trim();
        if (!trimmed || !isAbsolute(trimmed) || seen.has(trimmed)) continue;
        seen.add(trimmed);
        paths.push(trimmed);
      }
    }
    if (workspaces.length > 0 && !resolvedAnyEnvironment) return void 0;
    return paths;
  } catch {
    return void 0;
  }
}
function activeSession(ctx, sessionId) {
  if (typeof sessionId !== "string" || !sessionId.trim()) return void 0;
  const sessions = ctx.sessions || (typeof ctx.get === "function" ? ctx.get("sessions") : void 0);
  if (!sessions) return void 0;
  return typeof sessions.get === "function" ? sessions.get(sessionId) : (typeof sessions.list === "function" ? sessions.list() : []).find((item) => (item.id ?? item.header?.id) === sessionId);
}
function activeSessionCwds(ctx, sessionId) {
  const cwd = activeSession(ctx, sessionId)?.header?.cwd;
  return typeof cwd === "string" && cwd.trim() ? [cwd.trim()] : [];
}
function activeSessionPreset(ctx, agent) {
  const agentRecord = agent && typeof agent === "object" ? agent : void 0;
  const sessionId = typeof agent === "string" ? agent : agentRecord?.id;
  const agentPresets = typeof ctx.get === "function" ? ctx.get("agentPresets") : void 0;
  if (typeof agentPresets?.composedPreset === "function") {
    let agentCtx = agentRecord?.ctx;
    if (!agentCtx && typeof sessionId === "string" && sessionId.trim()) {
      const agents = typeof ctx.get === "function" ? ctx.get("agents") : void 0;
      agentCtx = typeof agents?.list === "function" ? agents.list().find((item) => item?.id === sessionId)?.ctx : void 0;
    }
    if (agentCtx) {
      const composed = agentPresets.composedPreset(agentCtx);
      if (typeof composed === "string" && composed.trim()) return composed.trim();
    }
  }
  const preset = activeSession(ctx, sessionId)?.header?.agentPreset;
  return typeof preset === "string" && preset.trim() ? preset.trim() : void 0;
}
export {
  activeSessionCwds,
  activeSessionPreset,
  registeredWorkspacePaths
};
