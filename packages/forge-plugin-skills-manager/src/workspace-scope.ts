import { isAbsolute } from "node:path";
import type { HostContext } from "./host-types.js";

export function registeredWorkspacePaths(ctx: HostContext): string[] | undefined {
  try {
    const registry = typeof ctx.get === "function" ? ctx.get("workspaceRegistry") : undefined;
    if (
      !registry
      || typeof registry.list !== "function"
      || !registry.environments
      || typeof registry.environments.get !== "function"
    ) {
      return undefined;
    }
    const workspaces = registry.list();
    if (!Array.isArray(workspaces)) return undefined;
    const seen = new Set<string>();
    const paths: string[] = [];
    let resolvedAnyEnvironment = false;
    for (const workspace of workspaces) {
      const envId = typeof workspace?.defaultEnvironmentId === "string"
        ? workspace.defaultEnvironmentId.trim()
        : "";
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
    if (workspaces.length > 0 && !resolvedAnyEnvironment) return undefined;
    return paths;
  } catch {
    return undefined;
  }
}

function activeSession(ctx: HostContext, sessionId: unknown) {
  if (typeof sessionId !== "string" || !sessionId.trim()) return undefined;
  const sessions = ctx.sessions || (typeof ctx.get === "function" ? ctx.get("sessions") : undefined);
  if (!sessions) return undefined;
  return typeof sessions.get === "function" ? sessions.get(sessionId) :
    (typeof sessions.list === "function" ? sessions.list() : []).find((item) => (item.id ?? item.header?.id) === sessionId);
}

export function activeSessionCwds(ctx: HostContext, sessionId: unknown) {
  const cwd = activeSession(ctx, sessionId)?.header?.cwd;
  return typeof cwd === "string" && cwd.trim() ? [cwd.trim()] : [];
}

export function activeSessionPreset(ctx: HostContext, agent: { id?: unknown; ctx?: unknown } | unknown): string | undefined {
  const agentRecord = agent && typeof agent === "object" ? (agent as { id?: unknown; ctx?: unknown }) : undefined;
  const sessionId = typeof agent === "string" ? agent : agentRecord?.id;
  const agentPresets = typeof ctx.get === "function" ? ctx.get("agentPresets") : undefined;
  if (typeof agentPresets?.composedPreset === "function") {
    let agentCtx = agentRecord?.ctx;
    if (!agentCtx && typeof sessionId === "string" && sessionId.trim()) {
      const agents = typeof ctx.get === "function" ? ctx.get("agents") : undefined;
      agentCtx = typeof agents?.list === "function"
        ? agents.list().find((item) => item?.id === sessionId)?.ctx
        : undefined;
    }
    if (agentCtx) {
      const composed = agentPresets.composedPreset(agentCtx);
      if (typeof composed === "string" && composed.trim()) return composed.trim();
    }
  }
  const preset = activeSession(ctx, sessionId)?.header?.agentPreset;
  return typeof preset === "string" && preset.trim() ? preset.trim() : undefined;
}
