import type { HostContext } from "./host-types.js";
export function registeredWorkspacePaths(ctx: HostContext): string[] | undefined {
  try {
    const registry = typeof ctx.get === "function" ? ctx.get("workspaceRegistry") : undefined;
    if (!registry || typeof registry.list !== "function") return undefined;
    return [...registry.list()].flatMap((item) => {
      const path = item?.path ?? item?.cwd;
      return typeof path === "string" && path.trim() ? [path.trim()] : [];
    });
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
