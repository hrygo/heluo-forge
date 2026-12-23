import type { createGitRepoClient } from "./git-repos.js";
import type { HostContext, ToolDefinition, ToolRun, UserQuestion, UserQuestionAnswer } from "./host-types.js";
import type { createInstallOperations } from "./install-operations.js";
import { changesBetween, computeCatalogUpgradeToken } from "./installation-records.js";
import type { createInstallationManager } from "./installations.js";
import type { ActionLocalPort } from "./local-ports.js";
import type { createNacosClient } from "./nacos.js";
import { isExpectedOperationError, operationRejection } from "./operation-errors.js";
import { diffSkillMarkdown } from "./text-diff.js";
import type { CodedError, Log, RootView, SkillRoot, SkillView } from "./types.js";
import { activeSessionCwds, activeSessionPreset, registeredWorkspacePaths } from "./workspace-scope.js";
import { UI_LABEL_RULE, uiLabel } from "./ui-labels.js";

/** 本轴向宿主注册的全部受控写操作工具；均强制经过宿主 userQuestions 确认卡片。 */
export const ACTION_TOOL_NAMES: readonly string[] = [
  "skills_install",
  "skills_toggle",
  "skills_uninstall",
  "skills_update",
];

export const CONFIRM_TIMEOUT_MS = 120_000;

export const CONFIRM_LABELS = Object.freeze({
  installAndEnable: "安装并启用",
  installOnly: "仅安装（保持停用）",
  upgradeAndKeepEnabled: "升级并保持启用（推荐）",
  upgradeAndDisable: "升级并安全停用",
  confirm: "确认执行",
  cancel: "取消",
});

export const CONFIRM_CODES = Object.freeze({
  DENIED: "error.confirm.denied",
  TIMEOUT: "error.confirm.timeout",
  UNAVAILABLE: "error.confirm.unavailable",
  INVALID_ANSWER: "error.confirm.invalidAnswer",
  DELEGATED: "error.confirm.delegated",
  CANCELLED: "error.confirm.cancelled",
  ERROR: "error.confirm.error",
});

export interface ActionToolPorts {
  local: ActionLocalPort;
  nacos: Pick<ReturnType<typeof createNacosClient>, "detail" | "load" | "previewPackage" | "identity" | "seriesIdentity">;
  gitRepos?: Pick<ReturnType<typeof createGitRepoClient>, "assertReady" | "readCachedSkill">;
  installations: Pick<
    ReturnType<typeof createInstallationManager>,
    | "installCatalog"
    | "prepareCatalogUpgradePreview"
    | "upgradeCatalog"
    | "repositorySnapshotForInstall"
    | "installRepositorySkill"
    | "previewRepositoryUpdate"
    | "replaceRepositoryInstall"
    | "trashSkill"
  >;
  operations: Pick<ReturnType<typeof createInstallOperations>, "enqueue" | "signal">;
  providers: { getPresetRootsCached: () => Promise<SkillRoot[]>; afterWrite: () => void };
  log?: Log;
  confirmTimeoutMs?: number;
}

export interface ActionToolFailure {
  ok: false;
  action?: ActionRowMeta["action"];
  name?: string;
  reason: string;
  detail: string;
  params?: Record<string, unknown>;
}

export interface ActionRowMeta {
  kind: "action";
  action: "install" | "enable" | "disable" | "uninstall" | "update" | "rollback";
  status: "succeeded" | "cancelled" | "failed";
  name: string;
  source?: string;
  label?: string;
  where?: "local" | "enterprise" | "git" | "trash";
  scope?: "user" | "project";
  workspace?: string;
  enabled?: boolean;
  detail?: string;
  reason?: string;
}

type Read<T> = { ok: true; args: T } | { ok: false; failure: ActionToolFailure };

const INVALID_PARAMS = "error.proto.invalidParams";
const AMBIGUOUS = "error.proto.ambiguous";
const CANCELLED = "error.proto.cancelled";
const TOOL_TIMEOUT_MS = 180_000;
const CONTROL = /[\u0000-\u001f\u007f]/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const CHILD_KINDS = new Set(["child", "subagent", "sub-agent", "worker", "teammate"]);

const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const validKey = (value: unknown): value is string => typeof value === "string" && KEY.test(value) && !value.includes("..");
const validName = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 128 && value.trim() === value && value !== "." && value !== ".." && !CONTROL.test(value) && !/[/\\]/.test(value);
const validRepoPath = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 512 && !CONTROL.test(value) && !value.includes("\\") && !value.startsWith("/") && !value.split("/").some(seg => seg === "..");
const invalid = (field: string, detail: string): ActionToolFailure => ({ ok: false, reason: INVALID_PARAMS, detail, params: { field } });
const fail = (
  reason: string,
  detail: string,
  params?: Record<string, unknown>,
  context?: { action?: ActionRowMeta["action"]; name?: string },
): ActionToolFailure => ({
  ok: false,
  ...(context?.action ? { action: context.action } : {}),
  ...(context?.name ? { name: context.name } : {}),
  reason,
  detail,
  ...(params ? { params } : {}),
});

function readObject(args: unknown, allowed: readonly string[], tool: string): Read<Record<string, unknown>> {
  if (!plain(args)) return { ok: false, failure: invalid("args", `${tool} 的参数必须是对象`) };
  const unknownKey = Object.keys(args).find(key => !allowed.includes(key));
  return unknownKey === undefined ? { ok: true, args } : { ok: false, failure: invalid(unknownKey, `${tool} 不接受参数 ${unknownKey}`) };
}

function isSubagent(agent: unknown): boolean {
  if (!plain(agent)) return false;
  const header = plain(agent.session) && plain(agent.session.header) ? agent.session.header : undefined;
  if (header && header.origin === "subagent") return true;
  if (typeof agent.kind === "string" && CHILD_KINDS.has(agent.kind)) return true;
  if (typeof agent.origin === "string" && CHILD_KINDS.has(agent.origin)) return true;
  return false;
}

function resolveRootAgent(ctx: HostContext, agent: unknown): unknown {
  if (agent === null || agent === undefined) return undefined;
  if (!isSubagent(agent)) return agent;
  const registry = typeof ctx.get === "function" ? ctx.get("agents") : undefined;
  if (!registry || typeof registry.roots !== "function") return undefined;
  const roots = registry.roots();
  if (!Array.isArray(roots) || roots.length === 0) return undefined;
  let current: unknown = agent;
  for (let depth = 0; depth < 32; depth += 1) {
    const header = plain(current) && plain(current.session) && plain(current.session.header) ? current.session.header : undefined;
    const parentId = typeof header?.parentSession === "string" ? header.parentSession : "";
    if (!parentId) break;
    const root = roots.find(candidate => candidate?.id === parentId);
    if (root !== undefined) return root;
    current = typeof registry.get === "function" ? registry.get(parentId) : undefined;
  }
  return roots.length === 1 ? roots[0] : undefined;
}

const RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
const stripRecommended = (label: string) => label.replace(RECOMMENDED_SUFFIX, "");

function readAnswerChoice(
  answer: UserQuestionAnswer | unknown,
  questionId: string,
  allowedChoices: readonly string[],
  cancelLabel: string,
): { decision: "allow"; choice: string } | { decision: "deny"; code: string } {
  if (!plain(answer) || !Array.isArray(answer.answers) || answer.answers.length !== 1) {
    return { decision: "deny", code: CONFIRM_CODES.INVALID_ANSWER };
  }
  const response = answer.answers[0];
  if (!plain(response) || response.id !== questionId) {
    return { decision: "deny", code: CONFIRM_CODES.INVALID_ANSWER };
  }
  if (typeof response.custom === "string" && response.custom.trim() !== "") {
    return { decision: "deny", code: CONFIRM_CODES.INVALID_ANSWER };
  }
  if (!Array.isArray(response.selected) || response.selected.length !== 1 || typeof response.selected[0] !== "string") {
    return { decision: "deny", code: CONFIRM_CODES.INVALID_ANSWER };
  }
  const chosen = response.selected[0];
  if (chosen === cancelLabel || chosen === stripRecommended(cancelLabel)) return { decision: "deny", code: CONFIRM_CODES.DENIED };
  const matched = allowedChoices.find(choice => choice === chosen || stripRecommended(choice) === chosen);
  if (matched !== undefined) return { decision: "allow", choice: matched };
  return { decision: "deny", code: CONFIRM_CODES.INVALID_ANSWER };
}

function codeOfHostError(error: unknown): string {
  const code = plain(error) && typeof error.code === "string" ? error.code : "";
  if (code === "NO_PROVIDER") return CONFIRM_CODES.UNAVAILABLE;
  if (code === "DELEGATED_CALLER" || code === "CALLER_NOT_LIVE") return CONFIRM_CODES.DELEGATED;
  if (code === "ASK_ABORTED") return CONFIRM_CODES.CANCELLED;
  return CONFIRM_CODES.ERROR;
}

function confirmDenyDetail(code: string): string {
  switch (code) {
    case CONFIRM_CODES.DENIED:
      return "用户已取消本次操作，未做任何修改。";
    case CONFIRM_CODES.TIMEOUT:
      return "等待用户确认超时，本次操作已取消，未做任何修改。";
    case CONFIRM_CODES.UNAVAILABLE:
      return "当前会话无法弹出宿主确认卡片，为保证安全已拒绝执行；请在技能管理页面操作。";
    case CONFIRM_CODES.DELEGATED:
      return "子代理发起的技能修改需要主会话人工确认，但未找到可代问的主会话，已拒绝执行。";
    case CONFIRM_CODES.CANCELLED:
      return "本次确认已取消，未做任何修改。";
    case CONFIRM_CODES.INVALID_ANSWER:
      return "未收到有效的明确批准选项，已拒绝执行。";
    default:
      return "宿主确认通道异常，为保证安全已拒绝执行。";
  }
}

function createConfirmGateway(ctx: HostContext, defaultTimeoutMs = CONFIRM_TIMEOUT_MS) {
  const inflight = new Set<AbortController>();
  let disposed = false;

  async function ask(input: {
    agent: unknown;
    question: UserQuestion;
    allowedChoices: readonly string[];
    cancelLabel?: string;
    signal?: AbortSignal;
  }): Promise<{ decision: "allow"; choice: string } | { decision: "deny"; code: string; detail: string }> {
    const cancelLabel = input.cancelLabel ?? CONFIRM_LABELS.cancel;
    if (disposed) return { decision: "deny", code: CONFIRM_CODES.ERROR, detail: confirmDenyDetail(CONFIRM_CODES.ERROR) };
    if (input.signal?.aborted) return { decision: "deny", code: CONFIRM_CODES.CANCELLED, detail: confirmDenyDetail(CONFIRM_CODES.CANCELLED) };

    let service: ReturnType<NonNullable<HostContext["get"]>> | undefined;
    try {
      service = typeof ctx.get === "function" ? ctx.get("userQuestions") : undefined;
    } catch {
      service = undefined;
    }
    if (!plain(service) || typeof (service as { ask?: unknown }).ask !== "function") {
      return { decision: "deny", code: CONFIRM_CODES.UNAVAILABLE, detail: confirmDenyDetail(CONFIRM_CODES.UNAVAILABLE) };
    }
    if (input.agent === null || input.agent === undefined) {
      return { decision: "deny", code: CONFIRM_CODES.UNAVAILABLE, detail: confirmDenyDetail(CONFIRM_CODES.UNAVAILABLE) };
    }
    const targetAgent = resolveRootAgent(ctx, input.agent);
    if (!targetAgent) {
      return { decision: "deny", code: CONFIRM_CODES.DELEGATED, detail: confirmDenyDetail(CONFIRM_CODES.DELEGATED) };
    }

    const controller = new AbortController();
    inflight.add(controller);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const budget = Number.isFinite(defaultTimeoutMs) && defaultTimeoutMs > 0 ? defaultTimeoutMs : CONFIRM_TIMEOUT_MS;
    try {
      const answered = Promise.resolve()
        .then(() => (service as { ask: (req: unknown) => Promise<UserQuestionAnswer> }).ask({
          questions: [input.question],
          agent: targetAgent,
          signal: controller.signal,
        }))
        .then(
          answer => readAnswerChoice(answer, input.question.id, input.allowedChoices, cancelLabel),
          error => ({ decision: "deny" as const, code: codeOfHostError(error) }),
        );
      const timedOut = new Promise<{ decision: "deny"; code: string }>(resolve => {
        timer = setTimeout(() => resolve({ decision: "deny", code: CONFIRM_CODES.TIMEOUT }), budget);
        timer?.unref?.();
      });
      const cancelled = new Promise<{ decision: "deny"; code: string }>(resolve => {
        if (!input.signal) return;
        onAbort = () => resolve({ decision: "deny", code: CONFIRM_CODES.CANCELLED });
        if (input.signal.aborted) onAbort();
        else input.signal.addEventListener("abort", onAbort, { once: true });
      });
      const verdict = await Promise.race([answered, timedOut, cancelled]);
      if (verdict.decision === "allow") return verdict;
      return { decision: "deny", code: verdict.code, detail: confirmDenyDetail(verdict.code) };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort && input.signal) {
        try { input.signal.removeEventListener("abort", onAbort); } catch { /* ignore */ }
      }
      inflight.delete(controller);
      try { controller.abort(); } catch { /* ignore */ }
    }
  }

  function dispose() {
    disposed = true;
    for (const controller of inflight) {
      try { controller.abort(); } catch { /* ignore */ }
    }
    inflight.clear();
  }

  return { ask, dispose };
}

function rejection(caught: unknown, context?: { action?: ActionRowMeta["action"]; name?: string }): ActionToolFailure {
  if (!isExpectedOperationError(caught)) throw caught;
  const coded = caught as CodedError;
  return {
    ok: false,
    ...(context?.action ? { action: context.action } : {}),
    ...(context?.name ? { name: context.name } : {}),
    reason: typeof coded.code === "string" ? coded.code : INVALID_PARAMS,
    detail: coded.message || String(coded.code),
  };
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** 写操作工具结果到客户端过程区工具行的纯投影；绝不依赖模型正文。 */
export function actionRowMeta(tool: string, value: unknown): ActionRowMeta {
  const defaultAction: ActionRowMeta["action"] =
    tool === "skills_install" ? "install"
      : tool === "skills_uninstall" ? "uninstall"
        : tool === "skills_update" ? "update"
          : "enable";
  if (!plain(value)) {
    return { kind: "action", action: defaultAction, status: "failed", name: "", reason: INVALID_PARAMS, detail: "工具未返回有效结果" };
  }
  const resolvedAction = (
    value.action === "install" || value.action === "enable" || value.action === "disable" || value.action === "uninstall" || value.action === "update" || value.action === "rollback"
      ? value.action
      : defaultAction
  );
  if (value.ok === false) {
    const reason = text(value.reason) || INVALID_PARAMS;
    const isCancelled =
      reason === CONFIRM_CODES.DENIED ||
      reason === CONFIRM_CODES.CANCELLED ||
      reason === CANCELLED ||
      reason === "error.repo.cancelled" ||
      reason === "error.nacos.cancelled";
    return {
      kind: "action",
      action: resolvedAction,
      status: isCancelled ? "cancelled" : "failed",
      name: text(value.name),
      reason,
      detail: text(value.detail),
    };
  }
  return {
    kind: "action",
    action: resolvedAction,
    status: "succeeded",
    name: text(value.name),
    ...(typeof value.source === "string" ? { source: value.source } : {}),
    ...(typeof value.label === "string" ? { label: value.label } : {}),
    ...(value.where === "local" || value.where === "enterprise" || value.where === "git" || value.where === "trash" ? { where: value.where } : {}),
    ...(value.scope === "user" || value.scope === "project" ? { scope: value.scope } : {}),
    ...(typeof value.workspace === "string" ? { workspace: value.workspace } : {}),
    ...(typeof value.enabled === "boolean" ? { enabled: value.enabled } : {}),
    ...(typeof value.detail === "string" ? { detail: value.detail } : {}),
  };
}

/** 界面位置一律按用户实际看到的名称指路：名称取自 ui-labels，英文名只以「中文名」(英文名) 的形式出现。 */
const INSTALL_DESCRIPTION = `Download and install a skill from the enterprise skill library (Nacos, the ${uiLabel("discover")} tab) or a subscribed Git skill repository (the ${uiLabel("repositories")} tab) into a registered project (the ${uiLabel("project")} tab, default when the active session has a registered workspace) or DSH global skills (the ${uiLabel("global")} tab, fallback when no project workspace is available). Always asks the user for explicit confirmation via a host confirmation card with three choices (install & enable, install disabled, or cancel). Never call this without the user asking to install or download a skill; use exact identifiers from skills_search. ${UI_LABEL_RULE}`;
const TOGGLE_DESCRIPTION = `Enable or disable a local skill managed by the ${uiLabel("page")} page. Always asks the user for explicit confirmation via a host confirmation card before changing state. Use exact skill name and source key from skills_search when multiple copies exist. ${UI_LABEL_RULE}`;
const UNINSTALL_DESCRIPTION = `Uninstall a mutable local skill or tracked Git repository skill copy by moving it to the ${uiLabel("trash")} tab of the ${uiLabel("page")} page (recoverable; never permanently deletes). Refuses read-only external agent sources (Codex, Claude Code, etc.) and external directory links. Always asks the user for explicit confirmation via a host confirmation card. ${UI_LABEL_RULE}`;
const UPDATE_DESCRIPTION = `Update a tracked enterprise skill library installation (from the ${uiLabel("discover")} tab, source "enterprise") or update/rollback a tracked Git repository skill installation (from the ${uiLabel("repositories")} tab, source "git"). Generates a diff preview first (including SKILL.md line diff and resource file changes, plus local-modification warning if applicable) and asks for explicit user confirmation via a host confirmation card before replacing files. ${UI_LABEL_RULE}`;

export function buildActionTools(
  ctx: HostContext,
  ports: ActionToolPorts,
  options: {
    projectCwds: (agent: ToolRun["agent"]) => string[];
    activePreset?: (agent: ToolRun["agent"]) => string | undefined;
    registeredWorkspaces: () => string[] | undefined;
  },
): { definitions: ToolDefinition[]; dispose: () => void } {
  const confirm = createConfirmGateway(ctx, ports.confirmTimeoutMs);
  const log: Log = ports.log ?? (() => {});

  const combinedSignal = (signal: AbortSignal) => AbortSignal.any([signal, ports.operations.signal]);

  async function resolveProjectWorkspace(explicit: unknown, exec: ToolRun): Promise<{ ok: true; workspace: string; root: SkillRoot } | { ok: false; failure: ActionToolFailure }> {
    const candidate = typeof explicit === "string" && explicit.trim()
      ? explicit.trim()
      : options.projectCwds(exec.agent)[0] ?? "";
    if (!candidate) {
      return { ok: false, failure: fail("error.workspace.unregistered", "当前会话未绑定工作区且未提供已登记项目路径；请改选全局安装或指定已登记项目路径。") };
    }
    const target = await ports.local.resolveWorkspaceTarget(candidate, options.registeredWorkspaces());
    if (!target || ("ok" in target && target.ok === false)) {
      const rej = target ? operationRejection(target) : { code: "error.workspace.unregistered", error: "目标工作区未登记或不可用" };
      return { ok: false, failure: fail(rej.code, rej.error) };
    }
    return { ok: true, workspace: candidate, root: (target as { root: SkillRoot }).root };
  }

  async function resolveChosenProjectWorkspace(
    chosenRoot: RootView,
    explicitWs: string | undefined,
    exec: ToolRun,
  ): Promise<{ ok: true; workspace: string; root: SkillRoot } | { ok: false; failure: ActionToolFailure }> {
    const matchesChosen = (resolved: { root: SkillRoot }) =>
      !chosenRoot.projectRoot || resolved.root.projectRoot === chosenRoot.projectRoot;

    if (explicitWs !== undefined) {
      const resolved = await resolveProjectWorkspace(explicitWs, exec);
      if (!resolved.ok) return resolved;
      if (!matchesChosen(resolved)) {
        return { ok: false, failure: fail("error.workspace.unregistered", "目标工作区与选中的项目副本不一致，请重新发起操作。") };
      }
      return resolved;
    }

    // 优先使用所选副本自己的 workspaceCwds，避免多工作区会话把操作误落到 projectCwds[0] 的其他项目。
    // 若因路径别名（如 macOS /private/var）未直接匹配登记路径，则仅回退到 projectRoot 严格相等的登记项。
    const candidates: string[] = [];
    const pushUnique = (list?: readonly string[]) => {
      if (!list) return;
      for (const item of list) {
        if (typeof item === "string" && item.trim() && !candidates.includes(item.trim())) {
          candidates.push(item.trim());
        }
      }
    };
    pushUnique(chosenRoot.workspaceCwds);
    pushUnique(options.projectCwds(exec.agent));
    pushUnique(options.registeredWorkspaces());

    let lastFailure: ActionToolFailure | undefined;
    for (const candidate of candidates) {
      const resolved = await resolveProjectWorkspace(candidate, exec);
      if (resolved.ok) {
        if (matchesChosen(resolved)) return resolved;
      } else if (!lastFailure) {
        lastFailure = resolved.failure;
      }
    }
    return {
      ok: false,
      failure: lastFailure ?? fail("error.workspace.unregistered", "目标项目工作区未登记或已失效，请确认工作区状态后重试。"),
    };
  }

  async function resolveDestinationRoot(target: "global" | "project", explicitWorkspace: unknown, exec: ToolRun): Promise<{ ok: true; root: SkillRoot; workspace?: string; label: string } | { ok: false; failure: ActionToolFailure }> {
    if (target === "project") {
      const resolved = await resolveProjectWorkspace(explicitWorkspace, exec);
      if (!resolved.ok) return resolved;
      const projectLabel = resolved.root.projectName || resolved.root.projectRoot || resolved.workspace;
      return { ok: true, root: resolved.root, workspace: resolved.workspace, label: `项目技能（${projectLabel}）` };
    }
    const dshRoot = ports.local.userRoots().find(root => root.key === "dsh");
    if (!dshRoot || dshRoot.mutable === false) {
      return { ok: false, failure: fail("error.root.readonly", "DSH 全局技能目录不可写或暂不可用") };
    }
    return { ok: true, root: dshRoot, label: "全局技能（小原 Work DSH）" };
  }

  async function resolveInstallDestination(
    target: "global" | "project" | undefined,
    explicitWorkspace: unknown,
    exec: ToolRun,
  ): Promise<{ ok: true; target: "global" | "project"; root: SkillRoot; workspace?: string; label: string } | { ok: false; failure: ActionToolFailure }> {
    if (target === "global") {
      const globalDest = await resolveDestinationRoot("global", undefined, exec);
      return globalDest.ok ? { ...globalDest, target: "global" } : globalDest;
    }
    if (target === "project" || explicitWorkspace !== undefined) {
      const projectDest = await resolveDestinationRoot("project", explicitWorkspace, exec);
      return projectDest.ok ? { ...projectDest, target: "project" } : projectDest;
    }
    const projectDest = await resolveDestinationRoot("project", undefined, exec);
    if (projectDest.ok) return { ...projectDest, target: "project" };
    const globalDest = await resolveDestinationRoot("global", undefined, exec);
    return globalDest.ok ? { ...globalDest, target: "global" } : globalDest;
  }

  async function loadSnapshot(exec: ToolRun, explicitWorkspace?: string): Promise<{ roots: RootView[] }> {
    const presetRoots = await ports.providers.getPresetRootsCached();
    const projectCwds = explicitWorkspace ? [explicitWorkspace] : options.projectCwds(exec.agent);
    return ports.local.state({ projectCwds, presetRoots, activePresetId: options.activePreset?.(exec.agent) ?? null });
  }

  async function executeInstall(raw: unknown, exec: ToolRun) {
    const obj = readObject(raw, ["source", "name", "version", "repoId", "path", "target", "workspace"], "skills_install");
    if (!obj.ok) return obj.failure;
    const { source, name, version, repoId, path, target, workspace } = obj.args;
    if (source !== "enterprise" && source !== "git") {
      return invalid("source", "source 必须是 enterprise 或 git");
    }
    if (target !== undefined && target !== "global" && target !== "project") {
      return invalid("target", "target 必须是 global 或 project");
    }
    const requestedTarget: "global" | "project" | undefined = target === "global" || target === "project" ? target : undefined;
    if (workspace !== undefined && (typeof workspace !== "string" || !workspace.trim() || CONTROL.test(workspace))) {
      return invalid("workspace", "workspace 必须是有效的工作区路径");
    }
    if (source === "enterprise") {
      if (!validName(name)) return invalid("name", "安装企业库技能必须提供 skills_search 返回的 name");
      if (typeof version !== "string" || !version || version.length > 128 || CONTROL.test(version)) {
        return invalid("version", "安装企业库技能必须提供 skills_search 返回的 version");
      }
    } else {
      if (!validKey(repoId)) return invalid("repoId", "安装技能仓库技能必须提供 skills_search 返回的 repoId");
      if (!validRepoPath(path)) return invalid("path", "安装技能仓库技能必须提供 skills_search 返回的 path");
    }

    const signal = combinedSignal(exec.signal);
    const fallbackName = source === "enterprise" ? String(name) : (typeof path === "string" && path ? path : String(repoId));
    let skillName = fallbackName;
    if (signal.aborted) return fail(CANCELLED, "操作已取消", undefined, { action: "install", name: skillName });

    try {
      const dest = await resolveInstallDestination(requestedTarget, workspace, exec);
      if (!dest.ok) return { ...dest.failure, action: "install", name: skillName };
      const resolvedTarget = dest.target;

      let sourceDesc = "";
      let fileCount = 0;
      let confirmedDigest: string | undefined;
      let confirmedCommit: string | null | undefined;
      let confirmedDocHash: string | undefined;

      if (source === "enterprise") {
        const detail = await ports.nacos.detail({ skillName: name, version }, signal);
        skillName = detail.name;
        confirmedDigest = detail.digest;
        sourceDesc = `企业技能库（版本 ${detail.version}${detail.namespaceId ? ` · ${detail.namespaceId}` : ""}）`;
        fileCount = detail.files.length;
      } else {
        if (!ports.gitRepos) return fail("error.repo.disabled", "技能仓库功能已停用", undefined, { action: "install", name: skillName });
        ports.gitRepos.assertReady();
        const snap = await ports.installations.repositorySnapshotForInstall(repoId as string, path as string);
        skillName = snap.skill.name;
        confirmedCommit = snap.repo.commit;
        confirmedDocHash = snap.skill.documentHash;
        const shortSha = snap.repo.commit ? snap.repo.commit.slice(0, 7) : "未扫描";
        sourceDesc = `技能仓库 ${snap.repo.owner}/${snap.repo.name}（${shortSha}${path ? ` · ${path}` : ""}）`;
        fileCount = snap.skill.files?.length ?? 1;
      }

      // 预检目标根是否已存在同名技能，避免无意义弹卡。
      const snapshot = await loadSnapshot(exec, dest.workspace);
      const targetView = snapshot.roots.find(root => root.key === dest.root.key && (resolvedTarget === "project" ? root.scope === "project" : root.scope !== "project"));
      if (targetView?.skills.some(skill => skill.name.toLowerCase() === skillName.toLowerCase())) {
        return fail("error.repo.conflict", `目标位置已存在同名技能「${skillName}」，不会覆盖本地文件。`, undefined, { action: "install", name: skillName });
      }

      // 强制宿主确认卡片（三选一）
      const verdict = await confirm.ask({
        agent: exec.agent,
        signal,
        allowedChoices: [CONFIRM_LABELS.installAndEnable, CONFIRM_LABELS.installOnly],
        question: {
          id: "skills-manager-install",
          header: "安装技能确认",
          question: `确认安装技能「${skillName}」？`,
          detail: [
            `来源：${sourceDesc}`,
            `目标：${dest.label}`,
            `资源：共 ${fileCount} 个文件`,
            "说明：同名技能不会覆盖；你可选择安装后立即启用，或保持停用稍后在管理页手动启用。",
          ].join("\n"),
          options: [
            { label: CONFIRM_LABELS.installAndEnable, description: "安装到本地并立即启用，当前及后续对话可调用" },
            { label: CONFIRM_LABELS.installOnly, description: "安装到本地但保持停用，稍后可在技能管理页手动启用" },
            { label: CONFIRM_LABELS.cancel, description: "取消本次安装，不做任何修改" },
          ],
        },
      });
      if (verdict.decision !== "allow") {
        return { ok: false, action: "install", name: skillName, reason: verdict.code, detail: verdict.detail };
      }

      const shouldEnable = verdict.choice === CONFIRM_LABELS.installAndEnable;

      // 远端/缓存读取不占写队列，同时核对确认前后的版本与内容摘要未漂移（防 TOCTOU）。
      let loadedCatalog: Awaited<ReturnType<ActionToolPorts["nacos"]["load"]>> | undefined;
      let loadedGit: Awaited<ReturnType<NonNullable<ActionToolPorts["gitRepos"]>["readCachedSkill"]>> | undefined;
      if (source === "enterprise") {
        loadedCatalog = await ports.nacos.load({ skillName: name, version }, signal);
        if (confirmedDigest && loadedCatalog.detail?.digest !== confirmedDigest) {
          return fail("error.nacos.notFound", "企业技能库内容在确认期间已变化，请重新查询并确认安装。", undefined, { action: "install", name: skillName });
        }
      } else {
        const freshSnap = await ports.installations.repositorySnapshotForInstall(repoId as string, path as string);
        if (freshSnap.repo.commit !== confirmedCommit || freshSnap.skill.documentHash !== confirmedDocHash || freshSnap.skill.name !== skillName) {
          return fail("error.repo.invalid", "仓库技能版本或内容在确认期间已变化，请重新确认安装。", undefined, { action: "install", name: skillName });
        }
        loadedGit = await ports.gitRepos!.readCachedSkill(freshSnap.repo, freshSnap.skill, path as string);
      }

      // 批准后入队原子落盘并按选择启用
      const committed = await ports.operations.enqueue(async () => {
        if (signal.aborted) {
          throw Object.assign(new Error("安装已取消"), { code: CANCELLED, statusCode: 499 });
        }
        let currentRoot = dest.root;
        if (resolvedTarget === "project") {
          const rechecked = await resolveProjectWorkspace(dest.workspace, exec);
          if (!rechecked.ok) throw Object.assign(new Error(rechecked.failure.detail), { code: rechecked.failure.reason, statusCode: 400 });
          if (rechecked.root.projectRoot !== dest.root.projectRoot) {
            throw Object.assign(new Error("项目根已变化，请重新发起安装"), { code: "error.workspace.unregistered", statusCode: 400 });
          }
          currentRoot = rechecked.root;
        }
        const receipt = source === "enterprise"
          ? await ports.installations.installCatalog(loadedCatalog!.id, loadedCatalog!.pack, {
              root: "dsh",
              ...(dest.workspace !== undefined ? { workspace: dest.workspace } : {}),
              disabledOnInstall: true,
              seriesId: loadedCatalog!.seriesId,
              installedVersion: loadedCatalog!.version,
              namespaceId: loadedCatalog!.namespaceId,
              signal,
            })
          : await ports.installations.installRepositorySkill(repoId as string, path as string, { entries: loadedGit!.entries }, {
              root: "dsh",
              ...(dest.workspace !== undefined ? { workspace: dest.workspace } : {}),
              signal,
            });
        let enabled = false;
        let enableWarning: string | undefined;
        if (shouldEnable) {
          try {
            const toggleRes = await ports.local.setSkillEnabled(currentRoot, receipt.name, true, log);
            if (toggleRes && typeof toggleRes === "object" && "ok" in toggleRes && toggleRes.ok === false) {
              enableWarning = operationRejection(toggleRes).error;
            } else {
              enabled = true;
            }
          } catch (toggleCaught) {
            if (!isExpectedOperationError(toggleCaught)) throw toggleCaught;
            const coded = toggleCaught as CodedError;
            enableWarning = coded.message || String(coded.code || "启用状态写入失败");
          }
        }
        ports.providers.afterWrite();
        return { receipt, enabled, enableWarning, rootKey: currentRoot.key };
      }, signal);

      return {
        ok: true,
        action: "install" as const,
        name: committed.receipt.name,
        source: committed.rootKey,
        label: dest.label,
        where: "local" as const,
        scope: resolvedTarget === "project" ? "project" as const : "user" as const,
        ...(dest.workspace ? { workspace: dest.workspace } : {}),
        enabled: committed.enabled,
        ...(committed.enableWarning ? { enableWarning: committed.enableWarning } : {}),
        detail: committed.enableWarning
          ? `技能「${committed.receipt.name}」已安装到${dest.label}，但自动启用失败（${committed.enableWarning}），当前为停用状态。`
          : committed.enabled
            ? `已安装并启用技能「${committed.receipt.name}」（${dest.label}）。`
            : `已安装技能「${committed.receipt.name}」（${dest.label}），当前保持停用状态。`,
      };
    } catch (caught) {
      return rejection(caught, { action: "install", name: skillName });
    }
  }

  async function executeToggle(raw: unknown, exec: ToolRun) {
    const obj = readObject(raw, ["name", "enabled", "source", "workspace"], "skills_toggle");
    if (!obj.ok) return obj.failure;
    const { name, enabled, source, workspace } = obj.args;
    if (!validName(name)) return invalid("name", "name 必须是 skills_search 返回的技能名");
    if (typeof enabled !== "boolean") return invalid("enabled", "enabled 必须是布尔值 true（启用）或 false（停用）");
    if (source !== undefined && !validKey(source)) return invalid("source", "source 必须是本地来源键");
    if (workspace !== undefined && (typeof workspace !== "string" || !workspace.trim() || CONTROL.test(workspace))) {
      return invalid("workspace", "workspace 必须是有效的工作区路径");
    }

    const action: "enable" | "disable" = enabled ? "enable" : "disable";
    const signal = combinedSignal(exec.signal);
    if (signal.aborted) return fail(CANCELLED, "操作已取消", undefined, { action, name });

    try {
      const explicitWs = typeof workspace === "string" ? workspace.trim() : undefined;
      // 显式指定工作区时必须先过登记门禁，避免扫描或修改未登记目录。
      if (explicitWs !== undefined) {
        const checkedWs = await resolveProjectWorkspace(explicitWs, exec);
        if (!checkedWs.ok) return { ...checkedWs.failure, action, name };
      }
      const snapshot = await loadSnapshot(exec, explicitWs);
      const matches: Array<{ root: RootView; skill: SkillView }> = [];
      for (const root of snapshot.roots) {
        if (source !== undefined && root.key !== source) continue;
        const hit = root.skills.find(skill => skill.name === name);
        if (hit) matches.push({ root, skill: hit });
      }
      if (!matches.length) {
        return fail("error.skill.notFound", source ? `在来源「${source}」中未找到技能「${name}」` : `未找到本地技能「${name}」`, undefined, { action, name });
      }
      if (source === undefined && matches.length > 1) {
        const candidates = matches.map(m => `${m.root.key}（${m.root.label}）`).join("、");
        return fail(AMBIGUOUS, `存在多个同名技能副本（${candidates}），请明确指定 source 参数后重试。`, {
          sources: matches.map(m => m.root.key),
        }, { action, name });
      }
      const chosen = matches[0];
      if (chosen.root.toggleable === false) {
        return fail("error.root.readonly", `来源「${chosen.root.label}」不支持启停操作`, undefined, { action, name: chosen.skill.name });
      }
      if (enabled && chosen.skill.loadable === false) {
        return fail("error.skill.notLoadable", `技能「${name}」结构不完整或存在诊断异常，无法启用`, undefined, { action, name: chosen.skill.name });
      }
      let confirmedWorkspace: string | undefined;
      let confirmedProjectRoot: string | undefined;
      if (chosen.root.scope === "project") {
        const proj = await resolveChosenProjectWorkspace(chosen.root, explicitWs, exec);
        if (!proj.ok) return { ...proj.failure, action, name: chosen.skill.name };
        confirmedWorkspace = proj.workspace;
        confirmedProjectRoot = proj.root.projectRoot;
      }
      const currentlyEnabled = chosen.skill.managerEnabled === true;
      if (currentlyEnabled === enabled) {
        return {
          ok: true,
          action,
          changed: false,
          name: chosen.skill.name,
          source: chosen.root.key,
          label: chosen.root.label,
          where: "local" as const,
          scope: chosen.root.scope === "project" ? "project" as const : "user" as const,
          ...(chosen.root.workspaceCwds?.[0] ? { workspace: chosen.root.workspaceCwds[0] } : {}),
          enabled,
          detail: `技能「${chosen.skill.name}」在「${chosen.root.label}」中已处于${enabled ? "启用" : "停用"}状态，无需修改。`,
        };
      }

      const verdict = await confirm.ask({
        agent: exec.agent,
        signal,
        allowedChoices: [CONFIRM_LABELS.confirm],
        question: {
          id: `skills-manager-${action}`,
          header: enabled ? "启用技能确认" : "停用技能确认",
          question: `确认${enabled ? "启用" : "停用"}技能「${chosen.skill.name}」？`,
          detail: [
            `动作：${enabled ? "启用" : "停用"}`,
            `技能：${chosen.skill.name}`,
            `来源：${chosen.root.label}（${chosen.root.key}）`,
            `变更：${currentlyEnabled ? "已启用" : "已停用"} → ${enabled ? "已启用" : "已停用"}`,
          ].join("\n"),
          options: [
            { label: CONFIRM_LABELS.confirm, description: `批准本次${enabled ? "启用" : "停用"}操作` },
            { label: CONFIRM_LABELS.cancel, description: "取消本次操作，不做任何修改" },
          ],
        },
      });
      if (verdict.decision !== "allow") {
        return { ok: false, action, name: chosen.skill.name, reason: verdict.code, detail: verdict.detail };
      }

      const result = await ports.operations.enqueue(async () => {
        if (signal.aborted) throw Object.assign(new Error("操作已取消"), { code: CANCELLED, statusCode: 499 });
        let root: SkillRoot;
        if (chosen.root.scope === "project") {
          const rechecked = await resolveProjectWorkspace(confirmedWorkspace, exec);
          if (!rechecked.ok) throw Object.assign(new Error(rechecked.failure.detail), { code: rechecked.failure.reason, statusCode: 400 });
          if (confirmedProjectRoot && rechecked.root.projectRoot !== confirmedProjectRoot) {
            throw Object.assign(new Error("项目根在确认期间已变化，请重新发起启停"), { code: "error.workspace.unregistered", statusCode: 400 });
          }
          root = await resolveRootByKey(chosen.root, exec, explicitWs ?? rechecked.workspace);
        } else {
          root = await resolveRootByKey(chosen.root, exec, explicitWs);
        }
        const res = await ports.local.setSkillEnabled(root, chosen.skill.name, enabled, log);
        if (res && typeof res === "object" && "ok" in res && res.ok === false) {
          const rej = operationRejection(res);
          throw Object.assign(new Error(rej.error), { code: rej.code, statusCode: 400 });
        }
        ports.providers.afterWrite();
        return res;
      }, signal);

      void result;
      return {
        ok: true,
        action,
        changed: true,
        name: chosen.skill.name,
        source: chosen.root.key,
        label: chosen.root.label,
        where: "local" as const,
        scope: chosen.root.scope === "project" ? "project" as const : "user" as const,
        ...(chosen.root.workspaceCwds?.[0] ? { workspace: chosen.root.workspaceCwds[0] } : {}),
        enabled,
        detail: `已${enabled ? "启用" : "停用"}技能「${chosen.skill.name}」（${chosen.root.label}）。`,
      };
    } catch (caught) {
      return rejection(caught, { action, name });
    }
  }

  async function resolveRootByKey(rootView: RootView, exec: ToolRun, explicitWorkspace?: string): Promise<SkillRoot> {
    if (rootView.scope === "project") {
      const cwds = explicitWorkspace ? [explicitWorkspace] : rootView.workspaceCwds ?? options.projectCwds(exec.agent);
      const found = (await ports.local.projectRoots(cwds)).find(r => r.key === rootView.key);
      if (found) return found;
    }
    const user = ports.local.userRoots().find(r => r.key === rootView.key);
    if (user) return user;
    const preset = (await ports.providers.getPresetRootsCached()).find(r => r.key === rootView.key);
    if (preset) return preset;
    throw Object.assign(new Error(`技能来源已不可用：${rootView.key}`), { code: "error.root.unknown", statusCode: 404 });
  }

  async function executeUninstall(raw: unknown, exec: ToolRun) {
    const obj = readObject(raw, ["name", "source", "workspace"], "skills_uninstall");
    if (!obj.ok) return obj.failure;
    const { name, source, workspace } = obj.args;
    if (!validName(name)) return invalid("name", "name 必须是 skills_search 返回的技能名");
    if (source !== undefined && !validKey(source)) return invalid("source", "source 必须是本地来源键");
    if (workspace !== undefined && (typeof workspace !== "string" || !workspace.trim() || CONTROL.test(workspace))) {
      return invalid("workspace", "workspace 必须是有效的工作区路径");
    }

    const signal = combinedSignal(exec.signal);
    if (signal.aborted) return fail(CANCELLED, "操作已取消", undefined, { action: "uninstall", name });

    try {
      const explicitWs = typeof workspace === "string" ? workspace.trim() : undefined;
      if (explicitWs !== undefined) {
        const checkedWs = await resolveProjectWorkspace(explicitWs, exec);
        if (!checkedWs.ok) return { ...checkedWs.failure, action: "uninstall", name };
      }
      const snapshot = await loadSnapshot(exec, explicitWs);
      const matches: Array<{ root: RootView; skill: SkillView }> = [];
      for (const root of snapshot.roots) {
        if (source !== undefined && root.key !== source) continue;
        const hit = root.skills.find(skill => skill.name === name);
        if (hit) matches.push({ root, skill: hit });
      }
      if (!matches.length) {
        return fail("error.skill.notFound", source ? `在来源「${source}」中未找到技能「${name}」` : `未找到本地技能「${name}」`, undefined, { action: "uninstall", name });
      }
      const mutableMatches = matches.filter(m => m.root.mutable === true && m.skill.linked !== true);
      let chosen: { root: RootView; skill: SkillView };
      if (source !== undefined) {
        chosen = matches[0];
      } else if (mutableMatches.length === 1) {
        chosen = mutableMatches[0];
      } else if (mutableMatches.length > 1) {
        const candidates = mutableMatches.map(m => `${m.root.key}（${m.root.label}）`).join("、");
        return fail(AMBIGUOUS, `存在多个可卸载的同名副本（${candidates}），请明确指定 source 参数后重试。`, {
          sources: mutableMatches.map(m => m.root.key),
        }, { action: "uninstall", name });
      } else {
        chosen = matches[0];
      }
      if (chosen.root.mutable !== true) {
        return fail("error.root.readonly", `来源「${chosen.root.label}」为只读外部来源，不支持卸载或修改对方源文件。`, undefined, { action: "uninstall", name: chosen.skill.name });
      }
      if (chosen.skill.linked === true) {
        return fail("error.skill.linked", `技能「${chosen.skill.name}」为外部目录链接，拒绝卸载。`, undefined, { action: "uninstall", name: chosen.skill.name });
      }
      // 若为项目根，优先按所选副本自己的 workspaceCwds 核验，严禁回退到其他项目根。
      let confirmedWorkspace: string | undefined;
      let confirmedProjectRoot: string | undefined;
      if (chosen.root.scope === "project") {
        const proj = await resolveChosenProjectWorkspace(chosen.root, explicitWs, exec);
        if (!proj.ok) return { ...proj.failure, action: "uninstall", name: chosen.skill.name };
        confirmedWorkspace = proj.workspace;
        confirmedProjectRoot = proj.root.projectRoot;
      }

      const verdict = await confirm.ask({
        agent: exec.agent,
        signal,
        allowedChoices: [CONFIRM_LABELS.confirm],
        question: {
          id: "skills-manager-uninstall",
          header: "卸载技能确认",
          question: `确认将技能「${chosen.skill.name}」移入回收站？`,
          detail: [
            "动作：卸载（移入回收站，不会永久删除）",
            `技能：${chosen.skill.name}`,
            `来源：${chosen.root.label}（${chosen.root.key}）`,
            "说明：移入回收站后，可随时在技能管理「回收站」中恢复并保留原仓库来源。",
          ].join("\n"),
          options: [
            { label: CONFIRM_LABELS.confirm, description: "移入回收站（可恢复）" },
            { label: CONFIRM_LABELS.cancel, description: "取消卸载，保留本地技能" },
          ],
        },
      });
      if (verdict.decision !== "allow") {
        return { ok: false, action: "uninstall", name: chosen.skill.name, reason: verdict.code, detail: verdict.detail };
      }

      await ports.operations.enqueue(async () => {
        if (signal.aborted) throw Object.assign(new Error("操作已取消"), { code: CANCELLED, statusCode: 499 });
        // 确认后在写队列内重新核验工作区登记、可写性与非符号链接，防止确认期间状态漂移（TOCTOU）。
        let root: SkillRoot;
        if (chosen.root.scope === "project") {
          const rechecked = await resolveProjectWorkspace(confirmedWorkspace, exec);
          if (!rechecked.ok) throw Object.assign(new Error(rechecked.failure.detail), { code: rechecked.failure.reason, statusCode: 400 });
          if (confirmedProjectRoot && rechecked.root.projectRoot !== confirmedProjectRoot) {
            throw Object.assign(new Error("项目根在确认期间已变化，请重新发起卸载"), { code: "error.workspace.unregistered", statusCode: 400 });
          }
          root = rechecked.root;
        } else {
          root = await resolveRootByKey(chosen.root, exec, explicitWs);
        }
        const freshSnapshot = await loadSnapshot(exec, explicitWs ?? confirmedWorkspace);
        const freshRoot = freshSnapshot.roots.find(r => r.key === chosen.root.key && (chosen.root.scope === "project" ? r.scope === "project" : r.scope !== "project"));
        const freshSkill = freshRoot?.skills.find(skill => skill.name === chosen.skill.name);
        if (!freshRoot || !freshSkill) {
          throw Object.assign(new Error(`技能「${chosen.skill.name}」在确认期间已不存在`), { code: "error.skill.notFound", statusCode: 404 });
        }
        if (freshRoot.mutable !== true) {
          throw Object.assign(new Error(`来源「${freshRoot.label}」为只读来源，拒绝卸载`), { code: "error.root.readonly", statusCode: 400 });
        }
        if (freshSkill.linked === true) {
          throw Object.assign(new Error(`技能「${freshSkill.name}」在确认期间已变为外部目录链接，拒绝卸载`), { code: "error.skill.linked", statusCode: 400 });
        }
        const res = await ports.installations.trashSkill(root, chosen.skill.name);
        if (res && typeof res === "object" && "ok" in res && res.ok === false) {
          const rej = operationRejection(res);
          throw Object.assign(new Error(rej.error), { code: rej.code, statusCode: 400 });
        }
        ports.providers.afterWrite();
      }, signal);

      return {
        ok: true,
        action: "uninstall" as const,
        name: chosen.skill.name,
        source: chosen.root.key,
        label: chosen.root.label,
        where: "trash" as const,
        scope: chosen.root.scope === "project" ? "project" as const : "user" as const,
        ...(chosen.root.workspaceCwds?.[0] ? { workspace: chosen.root.workspaceCwds[0] } : {}),
        detail: `已将技能「${chosen.skill.name}」从「${chosen.root.label}」移入回收站，可在技能管理「回收站」恢复。`,
      };
    } catch (caught) {
      return rejection(caught, { action: "uninstall", name });
    }
  }

  async function executeUpdate(raw: unknown, exec: ToolRun) {
    const obj = readObject(raw, ["source", "name", "version", "repoId", "path", "action", "target", "workspace"], "skills_update");
    if (!obj.ok) return obj.failure;
    const { source, name, version, repoId, path, action, target, workspace } = obj.args;
    const resolvedSource: "git" | "enterprise" = source === undefined ? "git" : source === "git" || source === "enterprise" ? source : "git";
    if (source !== undefined && source !== "git" && source !== "enterprise") {
      return invalid("source", "source 必须是 git 或 enterprise");
    }
    const resolvedAction: "update" | "rollback" = action === undefined ? "update" : action === "update" || action === "rollback" ? action : "update";
    if (action !== undefined && action !== "update" && action !== "rollback") {
      return invalid("action", "action 必须是 update 或 rollback");
    }
    const resolvedTarget: "global" | "project" = target === undefined ? "global" : target === "global" || target === "project" ? target : "global";
    if (target !== undefined && target !== "global" && target !== "project") {
      return invalid("target", "target 必须是 global 或 project");
    }
    if (workspace !== undefined && (typeof workspace !== "string" || !workspace.trim() || CONTROL.test(workspace))) {
      return invalid("workspace", "workspace 必须是有效的工作区路径");
    }

    const signal = combinedSignal(exec.signal);

    if (resolvedSource === "enterprise") {
      if (resolvedAction === "rollback") {
        return invalid("action", "企业技能库升级暂不支持回退上一版");
      }
      if (repoId !== undefined || path !== undefined) {
        return invalid("repoId", "企业技能库升级请提供 name 与 version，不要传入 repoId 或 path");
      }
      if (!validName(name)) return invalid("name", "升级企业库技能必须提供 skills_search 返回的 name");
      if (typeof version !== "string" || !version || version.length > 128 || CONTROL.test(version)) {
        return invalid("version", "升级企业库技能必须提供目标 version");
      }
      const skillName = name;
      if (signal.aborted) return fail(CANCELLED, "操作已取消", undefined, { action: "update", name: skillName });
      try {
        const dest = await resolveDestinationRoot(resolvedTarget, workspace, exec);
        if (!dest.ok) return { ...dest.failure, action: "update", name: skillName };

        const seriesId = ports.nacos.seriesIdentity(skillName);
        const targetId = ports.nacos.identity({ skillName, version });
        const localPreview = await ports.installations.prepareCatalogUpgradePreview({
          seriesId,
          targetId,
          targetVersion: version,
          name: skillName,
          root: "dsh",
          ...(dest.workspace !== undefined ? { workspace: dest.workspace } : {}),
        });
        const remotePkg = await ports.nacos.previewPackage({ skillName, version }, signal);
        const skillMdDiff = diffSkillMarkdown(localPreview.localSkillMd, remotePkg.files["SKILL.md"]);
        const fileChanges = changesBetween(localPreview.currentFiles, remotePkg.fileDigests);
        const token = computeCatalogUpgradeToken({
          seriesId,
          fromId: localPreview.fromId,
          fromVersion: localPreview.fromVersion,
          toId: remotePkg.id,
          toVersion: remotePkg.version,
          root: "dsh",
          workspace: localPreview.workspace ?? null,
          currentFiles: localPreview.currentFiles,
          remoteDigest: remotePkg.detail.digest,
        });

        const addedFiles = fileChanges.filter(c => c.kind === "added").length;
        const modifiedFiles = fileChanges.filter(c => c.kind === "modified").length;
        const removedFiles = fileChanges.filter(c => c.kind === "removed").length;
        const sampleFilesMarkdown = fileChanges
          .slice(0, 12)
          .map(c => `  - \`${c.kind === "added" ? "+" : c.kind === "removed" ? "-" : "~"} ${c.path}\``)
          .join("\n");
        const moreFilesMarkdown = fileChanges.length > 12 ? `\n  - …另含 ${fileChanges.length - 12} 个文件` : "";

        const MAX_CHAT_DIFF_LINES = 80;
        const unifiedDiffLines: string[] = [];
        let omittedChatDiffLines = 0;
        for (const hunk of skillMdDiff.hunks) {
          if (unifiedDiffLines.length < MAX_CHAT_DIFF_LINES) {
            unifiedDiffLines.push(`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`);
          } else {
            omittedChatDiffLines += 1;
          }
          for (const line of hunk.lines) {
            if (unifiedDiffLines.length < MAX_CHAT_DIFF_LINES) {
              const prefix = line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ";
              unifiedDiffLines.push(`${prefix}${line.text}`);
            } else {
              omittedChatDiffLines += 1;
            }
          }
        }
        const totalOmittedDiff = omittedChatDiffLines + (skillMdDiff.omittedLines ?? 0);
        const diffSummary = skillMdDiff.identical
          ? "SKILL.md 正文无变化"
          : skillMdDiff.fallbackReason
            ? `SKILL.md 已变更（+${skillMdDiff.addedLines} / -${skillMdDiff.removedLines} 行，摘要预览已降级）`
            : `SKILL.md 变更：+${skillMdDiff.addedLines} / -${skillMdDiff.removedLines} 行`;

        const currentVersionText = localPreview.fromVersion ? `v${localPreview.fromVersion}` : "旧版（未记录版本号）";
        const targetVersionText = `v${remotePkg.version}`;
        const baseMetaMarkdown = [
          `- **当前版本**：\`${currentVersionText}\` → **目标版本**：\`${targetVersionText}\`（命名空间：\`${remotePkg.namespaceId}\`）`,
          `- **目标位置**：${dest.label}`,
          `- **SKILL.md 变更**：${diffSummary}`,
          `- **资源文件变更**：新增 ${addedFiles} · 修改 ${modifiedFiles} · 删除 ${removedFiles}`,
        ];
        const warningMarkdown = localPreview.localModified
          ? ["> **⚠ 检测到本地修改**：批准后将覆盖当前本地修改（升级失败自动回滚原版本，本地修改不会上传企业库）。"]
          : ["> 说明：升级采用原子替换，失败自动回滚原版本。"];

        const diffCodeFence = (() => {
          let fence = "```";
          const joined = unifiedDiffLines.join("\n");
          while (joined.includes(fence)) fence += "`";
          return fence;
        })();
        const diffBodyMarkdown = skillMdDiff.identical
          ? ["SKILL.md 正文与目标版本一致，无文本差异。"]
          : unifiedDiffLines.length > 0
            ? [
                `${diffCodeFence}diff\n${unifiedDiffLines.join("\n")}\n${diffCodeFence}`,
                ...(totalOmittedDiff > 0 ? [`…其余 ${totalOmittedDiff} 行差异已省略，可在${uiLabel("page")} → ${uiLabel("discover")}查看完整 Diff。`] : []),
              ]
            : [
                skillMdDiff.fallbackReason === "missingLocal"
                  ? "本地副本缺少 SKILL.md，升级将写入远端完整文件。"
                  : skillMdDiff.fallbackReason === "binary"
                    ? "SKILL.md 包含非 UTF-8 内容，无法逐行对比。"
                    : `SKILL.md 变更较大或超出在线对比上限（+${skillMdDiff.addedLines} / -${skillMdDiff.removedLines} 行）。`,
              ];
        const detailMarkdown = [
          baseMetaMarkdown.join("\n"),
          ...warningMarkdown,
          "### 版本差异",
          ...diffBodyMarkdown,
          ...(sampleFilesMarkdown ? [`**涉及资源文件**：\n${sampleFilesMarkdown}${moreFilesMarkdown}`] : ["除版本记录外无其他资源文件变更。"]),
        ].join("\n\n");

        const allowedChoices = localPreview.currentlyEnabled
          ? [CONFIRM_LABELS.upgradeAndKeepEnabled, CONFIRM_LABELS.upgradeAndDisable]
          : [CONFIRM_LABELS.confirm];
        const optionsList = localPreview.currentlyEnabled
          ? [
              { label: CONFIRM_LABELS.upgradeAndKeepEnabled, description: `从 ${currentVersionText} 升级至 ${targetVersionText} 并保持当前启用状态` },
              { label: CONFIRM_LABELS.upgradeAndDisable, description: `从 ${currentVersionText} 升级至 ${targetVersionText} 后转为安全停用，复核后再手动启用` },
              { label: CONFIRM_LABELS.cancel, description: "取消本次升级，不做任何修改" },
            ]
          : [
              {
                label: CONFIRM_LABELS.confirm,
                description: localPreview.localModified
                  ? `覆盖本地修改，从 ${currentVersionText} 升级至 ${targetVersionText}（保持停用状态）`
                  : `从 ${currentVersionText} 升级至 ${targetVersionText}（保持停用状态）`,
              },
              { label: CONFIRM_LABELS.cancel, description: "取消本次升级，不做任何修改" },
            ];

        const verdict = await confirm.ask({
          agent: exec.agent,
          signal,
          allowedChoices,
          question: {
            id: "skills-manager-upgrade-enterprise",
            header: "升级企业技能确认",
            question: `确认将企业技能「${skillName}」从 ${currentVersionText} 升级至 ${targetVersionText}？`,
            detail: detailMarkdown,
            options: optionsList,
          },
        });
        if (verdict.decision !== "allow") {
          return { ok: false, action: "update" as const, name: skillName, reason: verdict.code, detail: verdict.detail };
        }

        const keepEnabled = localPreview.currentlyEnabled && verdict.choice === CONFIRM_LABELS.upgradeAndKeepEnabled;
        const loadedCatalog = await ports.nacos.load({ skillName, version }, signal);
        if (loadedCatalog.detail.digest !== remotePkg.detail.digest) {
          return fail("error.nacos.stalePreview", "企业技能库内容在确认期间已变化，请重新查看变更后再升级。", undefined, { action: "update", name: skillName });
        }

        const committed = await ports.operations.enqueue(async () => {
          if (signal.aborted) throw Object.assign(new Error("操作已取消"), { code: CANCELLED, statusCode: 499 });
          let currentRoot = dest.root;
          if (resolvedTarget === "project") {
            const rechecked = await resolveProjectWorkspace(dest.workspace, exec);
            if (!rechecked.ok) throw Object.assign(new Error(rechecked.failure.detail), { code: rechecked.failure.reason, statusCode: 400 });
            if (rechecked.root.projectRoot !== dest.root.projectRoot) {
              throw Object.assign(new Error("项目根已变化，请重新发起升级"), { code: "error.workspace.unregistered", statusCode: 400 });
            }
            currentRoot = rechecked.root;
          }
          const receipt = await ports.installations.upgradeCatalog({
            id: loadedCatalog.id,
            seriesId: loadedCatalog.seriesId,
            installedVersion: loadedCatalog.version,
            namespaceId: loadedCatalog.namespaceId,
            name: loadedCatalog.detail.name,
            files: loadedCatalog.files,
            remoteDigest: loadedCatalog.detail.digest,
            token,
            root: "dsh",
            ...(dest.workspace !== undefined ? { workspace: dest.workspace } : {}),
            confirmOverwriteModified: localPreview.localModified,
            keepEnabled,
            signal,
          });
          ports.providers.afterWrite();
          return { receipt, rootKey: currentRoot.key };
        }, signal);

        return {
          ok: true,
          action: "update" as const,
          name: committed.receipt.name,
          source: committed.rootKey,
          label: dest.label,
          where: "local" as const,
          scope: resolvedTarget === "project" ? "project" as const : "user" as const,
          ...(dest.workspace ? { workspace: dest.workspace } : {}),
          fromVersion: committed.receipt.fromVersion,
          toVersion: committed.receipt.toVersion,
          enabled: committed.receipt.enabled,
          changes: fileChanges.length,
          detail: committed.receipt.fromVersion
            ? committed.receipt.enabled
              ? `已将企业技能「${committed.receipt.name}」从 v${committed.receipt.fromVersion} 升级至 v${committed.receipt.toVersion}（${dest.label}），保持启用状态。`
              : `已将企业技能「${committed.receipt.name}」从 v${committed.receipt.fromVersion} 升级至 v${committed.receipt.toVersion}（${dest.label}），当前为安全停用状态。`
            : committed.receipt.enabled
              ? `已将企业技能「${committed.receipt.name}」升级至 v${committed.receipt.toVersion}（${dest.label}），保持启用状态。`
              : `已将企业技能「${committed.receipt.name}」升级至 v${committed.receipt.toVersion}（${dest.label}），当前为安全停用状态。`,
        };
      } catch (caught) {
        return rejection(caught, { action: "update", name: skillName });
      }
    }

    if (!validKey(repoId)) return invalid("repoId", "repoId 必须是 skills_search 返回的技能仓库 ID");
    if (!validRepoPath(path)) return invalid("path", "path 必须是 skills_search 返回的技能相对路径");

    let skillName = path ? String(path) : String(repoId);
    if (signal.aborted) return fail(CANCELLED, "操作已取消", undefined, { action: resolvedAction, name: skillName });

    try {
      if (resolvedAction === "update") {
        if (!ports.gitRepos) return fail("error.repo.disabled", "技能仓库功能已停用", undefined, { action: resolvedAction, name: skillName });
        ports.gitRepos.assertReady();
      }
      const dest = await resolveDestinationRoot(resolvedTarget, workspace, exec);
      if (!dest.ok) return { ...dest.failure, action: resolvedAction, name: skillName };

      const preview = await ports.installations.previewRepositoryUpdate({
        id: repoId as string,
        path: path as string,
        root: "dsh",
        ...(dest.workspace !== undefined ? { workspace: dest.workspace } : {}),
        rollback: resolvedAction === "rollback",
      });

      if (preview.name) skillName = preview.name;
      const added = preview.changes.filter(c => c.kind === "added").length;
      const modified = preview.changes.filter(c => c.kind === "modified").length;
      const removed = preview.changes.filter(c => c.kind === "removed").length;
      const sampleFiles = preview.changes
        .slice(0, 8)
        .map(c => `  ${c.kind === "added" ? "+" : c.kind === "removed" ? "-" : "~"} ${c.path}`)
        .join("\n");
      const moreCount = preview.changes.length > 8 ? `\n  …另含 ${preview.changes.length - 8} 个文件` : "";
      const shortSha = preview.commit ? preview.commit.slice(0, 7) : "未知";
      const actionText = resolvedAction === "rollback" ? "回退上一版" : "更新";

      const detailLines = [
        `动作：技能仓库副本${actionText}`,
        `技能：${skillName}`,
        ...(preview.repoLabel ? [`仓库：${preview.repoLabel}${path ? `（${path}）` : "（根目录）"}`] : []),
        `目标：${dest.label}`,
        `目标提交：${shortSha}`,
        `文件变更：新增 ${added} · 修改 ${modified} · 删除 ${removed}`,
        ...(sampleFiles ? [sampleFiles + moreCount] : ["本地文件与目标版本内容一致，仅更新版本记录。"]),
        ...(preview.localModified ? ["⚠ 检测到本地修改：批准后将先自动备份当前本地副本，再执行替换。"] : ["说明：替换前会自动备份当前版本，支持回退。"]),
      ];

      const verdict = await confirm.ask({
        agent: exec.agent,
        signal,
        allowedChoices: [CONFIRM_LABELS.confirm],
        question: {
          id: `skills-manager-${resolvedAction}`,
          header: resolvedAction === "rollback" ? "回退技能确认" : "更新技能确认",
          question: `确认${actionText}技能「${skillName}」？`,
          detail: detailLines.join("\n"),
          options: [
            {
              label: CONFIRM_LABELS.confirm,
              description: preview.localModified ? `备份本地修改并${actionText}` : `备份当前版本并${actionText}`,
            },
            { label: CONFIRM_LABELS.cancel, description: "取消本次操作，不做任何修改" },
          ],
        },
      });
      if (verdict.decision !== "allow") {
        return { ok: false, action: resolvedAction, name: skillName, reason: verdict.code, detail: verdict.detail };
      }

      const replaced = await ports.operations.enqueue(async () => {
        if (signal.aborted) throw Object.assign(new Error("操作已取消"), { code: CANCELLED, statusCode: 499 });
        const result = await ports.installations.replaceRepositoryInstall(
          {
            id: repoId as string,
            path: path as string,
            root: "dsh",
            ...(dest.workspace !== undefined ? { workspace: dest.workspace } : {}),
            rollback: resolvedAction === "rollback",
            token: preview.token,
            overwrite: preview.localModified,
          },
          (repo, skill, skillPath) => ports.gitRepos!.readCachedSkill(repo, skill, skillPath).then(res => res.raw),
        );
        ports.providers.afterWrite();
        return result;
      }, signal);

      return {
        ok: true,
        action: resolvedAction,
        name: replaced.name,
        source: dest.root.key,
        label: dest.label,
        where: "local" as const,
        scope: resolvedTarget === "project" ? "project" as const : "user" as const,
        ...(dest.workspace ? { workspace: dest.workspace } : {}),
        commit: replaced.commit,
        changes: preview.changes.length,
        localBackupCreated: true,
        detail: resolvedAction === "rollback"
          ? `已将技能「${replaced.name}」回退到提交 ${replaced.commit ? replaced.commit.slice(0, 7) : "上一版"}（${dest.label}）。`
          : `已更新技能「${replaced.name}」到提交 ${replaced.commit ? replaced.commit.slice(0, 7) : "最新版"}（${dest.label}），原版本已自动备份。`,
      };
    } catch (caught) {
      return rejection(caught, { action: resolvedAction, name: skillName });
    }
  }

  const outputFor = (tool: string) => ({
    schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } },
    render: (_args: unknown, value: unknown) => [{ type: "text" as const, text: JSON.stringify(value) }],
    presentationMeta: (_args: unknown, value: unknown) => actionRowMeta(tool, value),
  });

  const definitions: ToolDefinition[] = [
    {
      name: "skills_install",
      description: INSTALL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", enum: ["enterprise", "git"], description: "Source type: \"enterprise\" for Nacos library or \"git\" for subscribed Git skill repository." },
          name: { type: "string", description: "Enterprise only: exact skill name from skills_search." },
          version: { type: "string", description: "Enterprise only: exact version from skills_search." },
          repoId: { type: "string", description: "Git repository only: exact repoId from skills_search." },
          path: { type: "string", description: "Git repository only: exact skill relative path from skills_search (may be empty string for root SKILL.md)." },
          target: { type: "string", enum: ["project", "global"], description: "Install destination: \"project\" (registered project .dsh/skills; default when the active session is in a registered workspace, falling back to \"global\" if none) or \"global\" (DSH global skills)." },
          workspace: { type: "string", description: "Optional registered project workspace path when target is \"project\" or omitted. Defaults to the active session workspace." },
        },
        required: ["source"],
        additionalProperties: false,
      },
      output: outputFor("skills_install"),
      timeoutMs: TOOL_TIMEOUT_MS,
      isConcurrencySafe: () => false,
      execute: executeInstall,
    },
    {
      name: "skills_toggle",
      description: TOGGLE_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Skill name exactly as returned by skills_search." },
          enabled: { type: "boolean", description: "true to enable the skill, false to disable it." },
          source: { type: "string", description: "Optional local source key from skills_search (required when multiple copies with the same name exist)." },
          workspace: { type: "string", description: "Optional registered project workspace path when toggling a project skill." },
        },
        required: ["name", "enabled"],
        additionalProperties: false,
      },
      output: outputFor("skills_toggle"),
      timeoutMs: TOOL_TIMEOUT_MS,
      isConcurrencySafe: () => false,
      execute: executeToggle,
    },
    {
      name: "skills_uninstall",
      description: UNINSTALL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Skill name exactly as returned by skills_search." },
          source: { type: "string", description: "Optional local source key from skills_search (required when multiple mutable copies exist)." },
          workspace: { type: "string", description: "Optional registered project workspace path when uninstalling a project skill." },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: outputFor("skills_uninstall"),
      timeoutMs: TOOL_TIMEOUT_MS,
      isConcurrencySafe: () => false,
      execute: executeUninstall,
    },
    {
      name: "skills_update",
      description: UPDATE_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", enum: ["git", "enterprise"], description: "Source type: \"git\" (default) for a subscribed Git skill repository, or \"enterprise\" for the Nacos enterprise skill library." },
          name: { type: "string", description: "Enterprise only: exact skill name from skills_search." },
          version: { type: "string", description: "Enterprise only: target version from skills_search." },
          repoId: { type: "string", description: "Git repository only: exact repoId of the subscribed Git skill repository from skills_search." },
          path: { type: "string", description: "Git repository only: exact skill relative path inside the Git repository from skills_search." },
          action: { type: "string", enum: ["update", "rollback"], description: "\"update\" (default) to apply latest version, or \"rollback\" (Git repository only) to restore the previous backup." },
          target: { type: "string", enum: ["global", "project"], description: "Installed copy location: \"global\" (default) or \"project\"." },
          workspace: { type: "string", description: "Optional registered project workspace path when target is \"project\"." },
        },
        required: [],
        additionalProperties: false,
      },
      output: outputFor("skills_update"),
      timeoutMs: TOOL_TIMEOUT_MS,
      isConcurrencySafe: () => false,
      execute: executeUpdate,
    },
  ];

  return { definitions, dispose: confirm.dispose };
}

export function installActionTools(ctx: HostContext, ports: ActionToolPorts): void {
  const tools = ctx.tools;
  if (!tools || typeof tools.register !== "function") {
    throw new Error("skills-manager: host tools.register is required for chat skill actions");
  }
  const built = buildActionTools(ctx, ports, {
    projectCwds: agent => activeSessionCwds(ctx, agent?.id),
    activePreset: agent => activeSessionPreset(ctx, agent),
    registeredWorkspaces: () => registeredWorkspacePaths(ctx),
  });
  ctx.effect(() => {
    const disposers: Array<() => void> = [];
    const release = () => {
      built.dispose();
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          dispose();
        } catch (caught) {
          ctx.logger?.warn?.(`skills-manager action tool disposal failed: ${caught instanceof Error ? caught.name : "unknown"}`);
        }
      }
    };
    try {
      for (const definition of built.definitions) disposers.push(tools.register(definition));
    } catch (caught) {
      release();
      throw caught;
    }
    return release;
  }, "skills-manager: chat action tools");
}
