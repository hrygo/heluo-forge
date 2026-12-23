import { changesBetween, computeCatalogUpgradeToken } from "./installation-records.js";
import { isExpectedOperationError, operationRejection } from "./operation-errors.js";
import { diffSkillMarkdown } from "./text-diff.js";
import { activeSessionCwds, activeSessionPreset, registeredWorkspacePaths } from "./workspace-scope.js";
import { UI_LABEL_RULE, uiLabel } from "./ui-labels.js";
const ACTION_TOOL_NAMES = [
  "skills_install",
  "skills_toggle",
  "skills_uninstall",
  "skills_update"
];
const CONFIRM_TIMEOUT_MS = 12e4;
const CONFIRM_LABELS = Object.freeze({
  installAndEnable: "\u5B89\u88C5\u5E76\u542F\u7528",
  installOnly: "\u4EC5\u5B89\u88C5\uFF08\u4FDD\u6301\u505C\u7528\uFF09",
  upgradeAndKeepEnabled: "\u5347\u7EA7\u5E76\u4FDD\u6301\u542F\u7528\uFF08\u63A8\u8350\uFF09",
  upgradeAndDisable: "\u5347\u7EA7\u5E76\u5B89\u5168\u505C\u7528",
  confirm: "\u786E\u8BA4\u6267\u884C",
  cancel: "\u53D6\u6D88"
});
const CONFIRM_CODES = Object.freeze({
  DENIED: "error.confirm.denied",
  TIMEOUT: "error.confirm.timeout",
  UNAVAILABLE: "error.confirm.unavailable",
  INVALID_ANSWER: "error.confirm.invalidAnswer",
  DELEGATED: "error.confirm.delegated",
  CANCELLED: "error.confirm.cancelled",
  ERROR: "error.confirm.error"
});
const INVALID_PARAMS = "error.proto.invalidParams";
const AMBIGUOUS = "error.proto.ambiguous";
const CANCELLED = "error.proto.cancelled";
const TOOL_TIMEOUT_MS = 18e4;
const CONTROL = /[\u0000-\u001f\u007f]/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const CHILD_KINDS = /* @__PURE__ */ new Set(["child", "subagent", "sub-agent", "worker", "teammate"]);
const plain = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const validKey = (value) => typeof value === "string" && KEY.test(value) && !value.includes("..");
const validName = (value) => typeof value === "string" && value.length > 0 && value.length <= 128 && value.trim() === value && value !== "." && value !== ".." && !CONTROL.test(value) && !/[/\\]/.test(value);
const validRepoPath = (value) => typeof value === "string" && value.length <= 512 && !CONTROL.test(value) && !value.includes("\\") && !value.startsWith("/") && !value.split("/").some((seg) => seg === "..");
const invalid = (field, detail) => ({ ok: false, reason: INVALID_PARAMS, detail, params: { field } });
const fail = (reason, detail, params, context) => ({
  ok: false,
  ...context?.action ? { action: context.action } : {},
  ...context?.name ? { name: context.name } : {},
  reason,
  detail,
  ...params ? { params } : {}
});
function readObject(args, allowed, tool) {
  if (!plain(args)) return { ok: false, failure: invalid("args", `${tool} \u7684\u53C2\u6570\u5FC5\u987B\u662F\u5BF9\u8C61`) };
  const unknownKey = Object.keys(args).find((key) => !allowed.includes(key));
  return unknownKey === void 0 ? { ok: true, args } : { ok: false, failure: invalid(unknownKey, `${tool} \u4E0D\u63A5\u53D7\u53C2\u6570 ${unknownKey}`) };
}
function isSubagent(agent) {
  if (!plain(agent)) return false;
  const header = plain(agent.session) && plain(agent.session.header) ? agent.session.header : void 0;
  if (header && header.origin === "subagent") return true;
  if (typeof agent.kind === "string" && CHILD_KINDS.has(agent.kind)) return true;
  if (typeof agent.origin === "string" && CHILD_KINDS.has(agent.origin)) return true;
  return false;
}
function resolveRootAgent(ctx, agent) {
  if (agent === null || agent === void 0) return void 0;
  if (!isSubagent(agent)) return agent;
  const registry = typeof ctx.get === "function" ? ctx.get("agents") : void 0;
  if (!registry || typeof registry.roots !== "function") return void 0;
  const roots = registry.roots();
  if (!Array.isArray(roots) || roots.length === 0) return void 0;
  let current = agent;
  for (let depth = 0; depth < 32; depth += 1) {
    const header = plain(current) && plain(current.session) && plain(current.session.header) ? current.session.header : void 0;
    const parentId = typeof header?.parentSession === "string" ? header.parentSession : "";
    if (!parentId) break;
    const root = roots.find((candidate) => candidate?.id === parentId);
    if (root !== void 0) return root;
    current = typeof registry.get === "function" ? registry.get(parentId) : void 0;
  }
  return roots.length === 1 ? roots[0] : void 0;
}
const RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
const stripRecommended = (label) => label.replace(RECOMMENDED_SUFFIX, "");
function readAnswerChoice(answer, questionId, allowedChoices, cancelLabel) {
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
  const matched = allowedChoices.find((choice) => choice === chosen || stripRecommended(choice) === chosen);
  if (matched !== void 0) return { decision: "allow", choice: matched };
  return { decision: "deny", code: CONFIRM_CODES.INVALID_ANSWER };
}
function codeOfHostError(error) {
  const code = plain(error) && typeof error.code === "string" ? error.code : "";
  if (code === "NO_PROVIDER") return CONFIRM_CODES.UNAVAILABLE;
  if (code === "DELEGATED_CALLER" || code === "CALLER_NOT_LIVE") return CONFIRM_CODES.DELEGATED;
  if (code === "ASK_ABORTED") return CONFIRM_CODES.CANCELLED;
  return CONFIRM_CODES.ERROR;
}
function confirmDenyDetail(code) {
  switch (code) {
    case CONFIRM_CODES.DENIED:
      return "\u7528\u6237\u5DF2\u53D6\u6D88\u672C\u6B21\u64CD\u4F5C\uFF0C\u672A\u505A\u4EFB\u4F55\u4FEE\u6539\u3002";
    case CONFIRM_CODES.TIMEOUT:
      return "\u7B49\u5F85\u7528\u6237\u786E\u8BA4\u8D85\u65F6\uFF0C\u672C\u6B21\u64CD\u4F5C\u5DF2\u53D6\u6D88\uFF0C\u672A\u505A\u4EFB\u4F55\u4FEE\u6539\u3002";
    case CONFIRM_CODES.UNAVAILABLE:
      return "\u5F53\u524D\u4F1A\u8BDD\u65E0\u6CD5\u5F39\u51FA\u5BBF\u4E3B\u786E\u8BA4\u5361\u7247\uFF0C\u4E3A\u4FDD\u8BC1\u5B89\u5168\u5DF2\u62D2\u7EDD\u6267\u884C\uFF1B\u8BF7\u5728\u6280\u80FD\u7BA1\u7406\u9875\u9762\u64CD\u4F5C\u3002";
    case CONFIRM_CODES.DELEGATED:
      return "\u5B50\u4EE3\u7406\u53D1\u8D77\u7684\u6280\u80FD\u4FEE\u6539\u9700\u8981\u4E3B\u4F1A\u8BDD\u4EBA\u5DE5\u786E\u8BA4\uFF0C\u4F46\u672A\u627E\u5230\u53EF\u4EE3\u95EE\u7684\u4E3B\u4F1A\u8BDD\uFF0C\u5DF2\u62D2\u7EDD\u6267\u884C\u3002";
    case CONFIRM_CODES.CANCELLED:
      return "\u672C\u6B21\u786E\u8BA4\u5DF2\u53D6\u6D88\uFF0C\u672A\u505A\u4EFB\u4F55\u4FEE\u6539\u3002";
    case CONFIRM_CODES.INVALID_ANSWER:
      return "\u672A\u6536\u5230\u6709\u6548\u7684\u660E\u786E\u6279\u51C6\u9009\u9879\uFF0C\u5DF2\u62D2\u7EDD\u6267\u884C\u3002";
    default:
      return "\u5BBF\u4E3B\u786E\u8BA4\u901A\u9053\u5F02\u5E38\uFF0C\u4E3A\u4FDD\u8BC1\u5B89\u5168\u5DF2\u62D2\u7EDD\u6267\u884C\u3002";
  }
}
function createConfirmGateway(ctx, defaultTimeoutMs = CONFIRM_TIMEOUT_MS) {
  const inflight = /* @__PURE__ */ new Set();
  let disposed = false;
  async function ask(input) {
    const cancelLabel = input.cancelLabel ?? CONFIRM_LABELS.cancel;
    if (disposed) return { decision: "deny", code: CONFIRM_CODES.ERROR, detail: confirmDenyDetail(CONFIRM_CODES.ERROR) };
    if (input.signal?.aborted) return { decision: "deny", code: CONFIRM_CODES.CANCELLED, detail: confirmDenyDetail(CONFIRM_CODES.CANCELLED) };
    let service;
    try {
      service = typeof ctx.get === "function" ? ctx.get("userQuestions") : void 0;
    } catch {
      service = void 0;
    }
    if (!plain(service) || typeof service.ask !== "function") {
      return { decision: "deny", code: CONFIRM_CODES.UNAVAILABLE, detail: confirmDenyDetail(CONFIRM_CODES.UNAVAILABLE) };
    }
    if (input.agent === null || input.agent === void 0) {
      return { decision: "deny", code: CONFIRM_CODES.UNAVAILABLE, detail: confirmDenyDetail(CONFIRM_CODES.UNAVAILABLE) };
    }
    const targetAgent = resolveRootAgent(ctx, input.agent);
    if (!targetAgent) {
      return { decision: "deny", code: CONFIRM_CODES.DELEGATED, detail: confirmDenyDetail(CONFIRM_CODES.DELEGATED) };
    }
    const controller = new AbortController();
    inflight.add(controller);
    let timer;
    let onAbort;
    const budget = Number.isFinite(defaultTimeoutMs) && defaultTimeoutMs > 0 ? defaultTimeoutMs : CONFIRM_TIMEOUT_MS;
    try {
      const answered = Promise.resolve().then(() => service.ask({
        questions: [input.question],
        agent: targetAgent,
        signal: controller.signal
      })).then(
        (answer) => readAnswerChoice(answer, input.question.id, input.allowedChoices, cancelLabel),
        (error) => ({ decision: "deny", code: codeOfHostError(error) })
      );
      const timedOut = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ decision: "deny", code: CONFIRM_CODES.TIMEOUT }), budget);
        timer?.unref?.();
      });
      const cancelled = new Promise((resolve) => {
        if (!input.signal) return;
        onAbort = () => resolve({ decision: "deny", code: CONFIRM_CODES.CANCELLED });
        if (input.signal.aborted) onAbort();
        else input.signal.addEventListener("abort", onAbort, { once: true });
      });
      const verdict = await Promise.race([answered, timedOut, cancelled]);
      if (verdict.decision === "allow") return verdict;
      return { decision: "deny", code: verdict.code, detail: confirmDenyDetail(verdict.code) };
    } finally {
      if (timer !== void 0) clearTimeout(timer);
      if (onAbort && input.signal) {
        try {
          input.signal.removeEventListener("abort", onAbort);
        } catch {
        }
      }
      inflight.delete(controller);
      try {
        controller.abort();
      } catch {
      }
    }
  }
  function dispose() {
    disposed = true;
    for (const controller of inflight) {
      try {
        controller.abort();
      } catch {
      }
    }
    inflight.clear();
  }
  return { ask, dispose };
}
function rejection(caught, context) {
  if (!isExpectedOperationError(caught)) throw caught;
  const coded = caught;
  return {
    ok: false,
    ...context?.action ? { action: context.action } : {},
    ...context?.name ? { name: context.name } : {},
    reason: typeof coded.code === "string" ? coded.code : INVALID_PARAMS,
    detail: coded.message || String(coded.code)
  };
}
const text = (value) => typeof value === "string" ? value : "";
function actionRowMeta(tool, value) {
  const defaultAction = tool === "skills_install" ? "install" : tool === "skills_uninstall" ? "uninstall" : tool === "skills_update" ? "update" : "enable";
  if (!plain(value)) {
    return { kind: "action", action: defaultAction, status: "failed", name: "", reason: INVALID_PARAMS, detail: "\u5DE5\u5177\u672A\u8FD4\u56DE\u6709\u6548\u7ED3\u679C" };
  }
  const resolvedAction = value.action === "install" || value.action === "enable" || value.action === "disable" || value.action === "uninstall" || value.action === "update" || value.action === "rollback" ? value.action : defaultAction;
  if (value.ok === false) {
    const reason = text(value.reason) || INVALID_PARAMS;
    const isCancelled = reason === CONFIRM_CODES.DENIED || reason === CONFIRM_CODES.CANCELLED || reason === CANCELLED || reason === "error.repo.cancelled" || reason === "error.nacos.cancelled";
    return {
      kind: "action",
      action: resolvedAction,
      status: isCancelled ? "cancelled" : "failed",
      name: text(value.name),
      reason,
      detail: text(value.detail)
    };
  }
  return {
    kind: "action",
    action: resolvedAction,
    status: "succeeded",
    name: text(value.name),
    ...typeof value.source === "string" ? { source: value.source } : {},
    ...typeof value.label === "string" ? { label: value.label } : {},
    ...value.where === "local" || value.where === "enterprise" || value.where === "git" || value.where === "trash" ? { where: value.where } : {},
    ...value.scope === "user" || value.scope === "project" ? { scope: value.scope } : {},
    ...typeof value.workspace === "string" ? { workspace: value.workspace } : {},
    ...typeof value.enabled === "boolean" ? { enabled: value.enabled } : {},
    ...typeof value.detail === "string" ? { detail: value.detail } : {}
  };
}
const INSTALL_DESCRIPTION = `Download and install a skill from the enterprise skill library (Nacos, the ${uiLabel("discover")} tab) or a subscribed Git skill repository (the ${uiLabel("repositories")} tab) into a registered project (the ${uiLabel("project")} tab, default when the active session has a registered workspace) or DSH global skills (the ${uiLabel("global")} tab, fallback when no project workspace is available). Always asks the user for explicit confirmation via a host confirmation card with three choices (install & enable, install disabled, or cancel). Never call this without the user asking to install or download a skill; use exact identifiers from skills_search. ${UI_LABEL_RULE}`;
const TOGGLE_DESCRIPTION = `Enable or disable a local skill managed by the ${uiLabel("page")} page. Always asks the user for explicit confirmation via a host confirmation card before changing state. Use exact skill name and source key from skills_search when multiple copies exist. ${UI_LABEL_RULE}`;
const UNINSTALL_DESCRIPTION = `Uninstall a mutable local skill or tracked Git repository skill copy by moving it to the ${uiLabel("trash")} tab of the ${uiLabel("page")} page (recoverable; never permanently deletes). Refuses read-only external agent sources (Codex, Claude Code, etc.) and external directory links. Always asks the user for explicit confirmation via a host confirmation card. ${UI_LABEL_RULE}`;
const UPDATE_DESCRIPTION = `Update a tracked enterprise skill library installation (from the ${uiLabel("discover")} tab, source "enterprise") or update/rollback a tracked Git repository skill installation (from the ${uiLabel("repositories")} tab, source "git"). Generates a diff preview first (including SKILL.md line diff and resource file changes, plus local-modification warning if applicable) and asks for explicit user confirmation via a host confirmation card before replacing files. ${UI_LABEL_RULE}`;
function buildActionTools(ctx, ports, options) {
  const confirm = createConfirmGateway(ctx, ports.confirmTimeoutMs);
  const log = ports.log ?? (() => {
  });
  const combinedSignal = (signal) => AbortSignal.any([signal, ports.operations.signal]);
  async function resolveProjectWorkspace(explicit, exec) {
    const candidate = typeof explicit === "string" && explicit.trim() ? explicit.trim() : options.projectCwds(exec.agent)[0] ?? "";
    if (!candidate) {
      return { ok: false, failure: fail("error.workspace.unregistered", "\u5F53\u524D\u4F1A\u8BDD\u672A\u7ED1\u5B9A\u5DE5\u4F5C\u533A\u4E14\u672A\u63D0\u4F9B\u5DF2\u767B\u8BB0\u9879\u76EE\u8DEF\u5F84\uFF1B\u8BF7\u6539\u9009\u5168\u5C40\u5B89\u88C5\u6216\u6307\u5B9A\u5DF2\u767B\u8BB0\u9879\u76EE\u8DEF\u5F84\u3002") };
    }
    const target = await ports.local.resolveWorkspaceTarget(candidate, options.registeredWorkspaces());
    if (!target || "ok" in target && target.ok === false) {
      const rej = target ? operationRejection(target) : { code: "error.workspace.unregistered", error: "\u76EE\u6807\u5DE5\u4F5C\u533A\u672A\u767B\u8BB0\u6216\u4E0D\u53EF\u7528" };
      return { ok: false, failure: fail(rej.code, rej.error) };
    }
    return { ok: true, workspace: candidate, root: target.root };
  }
  async function resolveChosenProjectWorkspace(chosenRoot, explicitWs, exec) {
    const matchesChosen = (resolved) => !chosenRoot.projectRoot || resolved.root.projectRoot === chosenRoot.projectRoot;
    if (explicitWs !== void 0) {
      const resolved = await resolveProjectWorkspace(explicitWs, exec);
      if (!resolved.ok) return resolved;
      if (!matchesChosen(resolved)) {
        return { ok: false, failure: fail("error.workspace.unregistered", "\u76EE\u6807\u5DE5\u4F5C\u533A\u4E0E\u9009\u4E2D\u7684\u9879\u76EE\u526F\u672C\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u53D1\u8D77\u64CD\u4F5C\u3002") };
      }
      return resolved;
    }
    const candidates = [];
    const pushUnique = (list) => {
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
    let lastFailure;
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
      failure: lastFailure ?? fail("error.workspace.unregistered", "\u76EE\u6807\u9879\u76EE\u5DE5\u4F5C\u533A\u672A\u767B\u8BB0\u6216\u5DF2\u5931\u6548\uFF0C\u8BF7\u786E\u8BA4\u5DE5\u4F5C\u533A\u72B6\u6001\u540E\u91CD\u8BD5\u3002")
    };
  }
  async function resolveDestinationRoot(target, explicitWorkspace, exec) {
    if (target === "project") {
      const resolved = await resolveProjectWorkspace(explicitWorkspace, exec);
      if (!resolved.ok) return resolved;
      const projectLabel = resolved.root.projectName || resolved.root.projectRoot || resolved.workspace;
      return { ok: true, root: resolved.root, workspace: resolved.workspace, label: `\u9879\u76EE\u6280\u80FD\uFF08${projectLabel}\uFF09` };
    }
    const dshRoot = ports.local.userRoots().find((root) => root.key === "dsh");
    if (!dshRoot || dshRoot.mutable === false) {
      return { ok: false, failure: fail("error.root.readonly", "DSH \u5168\u5C40\u6280\u80FD\u76EE\u5F55\u4E0D\u53EF\u5199\u6216\u6682\u4E0D\u53EF\u7528") };
    }
    return { ok: true, root: dshRoot, label: "\u5168\u5C40\u6280\u80FD\uFF08\u5C0F\u539F Work DSH\uFF09" };
  }
  async function resolveInstallDestination(target, explicitWorkspace, exec) {
    if (target === "global") {
      const globalDest2 = await resolveDestinationRoot("global", void 0, exec);
      return globalDest2.ok ? { ...globalDest2, target: "global" } : globalDest2;
    }
    if (target === "project" || explicitWorkspace !== void 0) {
      const projectDest2 = await resolveDestinationRoot("project", explicitWorkspace, exec);
      return projectDest2.ok ? { ...projectDest2, target: "project" } : projectDest2;
    }
    const projectDest = await resolveDestinationRoot("project", void 0, exec);
    if (projectDest.ok) return { ...projectDest, target: "project" };
    const globalDest = await resolveDestinationRoot("global", void 0, exec);
    return globalDest.ok ? { ...globalDest, target: "global" } : globalDest;
  }
  async function loadSnapshot(exec, explicitWorkspace) {
    const presetRoots = await ports.providers.getPresetRootsCached();
    const projectCwds = explicitWorkspace ? [explicitWorkspace] : options.projectCwds(exec.agent);
    return ports.local.state({ projectCwds, presetRoots, activePresetId: options.activePreset?.(exec.agent) ?? null });
  }
  async function executeInstall(raw, exec) {
    const obj = readObject(raw, ["source", "name", "version", "repoId", "path", "target", "workspace"], "skills_install");
    if (!obj.ok) return obj.failure;
    const { source, name, version, repoId, path, target, workspace } = obj.args;
    if (source !== "enterprise" && source !== "git") {
      return invalid("source", "source \u5FC5\u987B\u662F enterprise \u6216 git");
    }
    if (target !== void 0 && target !== "global" && target !== "project") {
      return invalid("target", "target \u5FC5\u987B\u662F global \u6216 project");
    }
    const requestedTarget = target === "global" || target === "project" ? target : void 0;
    if (workspace !== void 0 && (typeof workspace !== "string" || !workspace.trim() || CONTROL.test(workspace))) {
      return invalid("workspace", "workspace \u5FC5\u987B\u662F\u6709\u6548\u7684\u5DE5\u4F5C\u533A\u8DEF\u5F84");
    }
    if (source === "enterprise") {
      if (!validName(name)) return invalid("name", "\u5B89\u88C5\u4F01\u4E1A\u5E93\u6280\u80FD\u5FC5\u987B\u63D0\u4F9B skills_search \u8FD4\u56DE\u7684 name");
      if (typeof version !== "string" || !version || version.length > 128 || CONTROL.test(version)) {
        return invalid("version", "\u5B89\u88C5\u4F01\u4E1A\u5E93\u6280\u80FD\u5FC5\u987B\u63D0\u4F9B skills_search \u8FD4\u56DE\u7684 version");
      }
    } else {
      if (!validKey(repoId)) return invalid("repoId", "\u5B89\u88C5\u6280\u80FD\u4ED3\u5E93\u6280\u80FD\u5FC5\u987B\u63D0\u4F9B skills_search \u8FD4\u56DE\u7684 repoId");
      if (!validRepoPath(path)) return invalid("path", "\u5B89\u88C5\u6280\u80FD\u4ED3\u5E93\u6280\u80FD\u5FC5\u987B\u63D0\u4F9B skills_search \u8FD4\u56DE\u7684 path");
    }
    const signal = combinedSignal(exec.signal);
    const fallbackName = source === "enterprise" ? String(name) : typeof path === "string" && path ? path : String(repoId);
    let skillName = fallbackName;
    if (signal.aborted) return fail(CANCELLED, "\u64CD\u4F5C\u5DF2\u53D6\u6D88", void 0, { action: "install", name: skillName });
    try {
      const dest = await resolveInstallDestination(requestedTarget, workspace, exec);
      if (!dest.ok) return { ...dest.failure, action: "install", name: skillName };
      const resolvedTarget = dest.target;
      let sourceDesc = "";
      let fileCount = 0;
      let confirmedDigest;
      let confirmedCommit;
      let confirmedDocHash;
      if (source === "enterprise") {
        const detail = await ports.nacos.detail({ skillName: name, version }, signal);
        skillName = detail.name;
        confirmedDigest = detail.digest;
        sourceDesc = `\u4F01\u4E1A\u6280\u80FD\u5E93\uFF08\u7248\u672C ${detail.version}${detail.namespaceId ? ` \xB7 ${detail.namespaceId}` : ""}\uFF09`;
        fileCount = detail.files.length;
      } else {
        if (!ports.gitRepos) return fail("error.repo.disabled", "\u6280\u80FD\u4ED3\u5E93\u529F\u80FD\u5DF2\u505C\u7528", void 0, { action: "install", name: skillName });
        ports.gitRepos.assertReady();
        const snap = await ports.installations.repositorySnapshotForInstall(repoId, path);
        skillName = snap.skill.name;
        confirmedCommit = snap.repo.commit;
        confirmedDocHash = snap.skill.documentHash;
        const shortSha = snap.repo.commit ? snap.repo.commit.slice(0, 7) : "\u672A\u626B\u63CF";
        sourceDesc = `\u6280\u80FD\u4ED3\u5E93 ${snap.repo.owner}/${snap.repo.name}\uFF08${shortSha}${path ? ` \xB7 ${path}` : ""}\uFF09`;
        fileCount = snap.skill.files?.length ?? 1;
      }
      const snapshot = await loadSnapshot(exec, dest.workspace);
      const targetView = snapshot.roots.find((root) => root.key === dest.root.key && (resolvedTarget === "project" ? root.scope === "project" : root.scope !== "project"));
      if (targetView?.skills.some((skill) => skill.name.toLowerCase() === skillName.toLowerCase())) {
        return fail("error.repo.conflict", `\u76EE\u6807\u4F4D\u7F6E\u5DF2\u5B58\u5728\u540C\u540D\u6280\u80FD\u300C${skillName}\u300D\uFF0C\u4E0D\u4F1A\u8986\u76D6\u672C\u5730\u6587\u4EF6\u3002`, void 0, { action: "install", name: skillName });
      }
      const verdict = await confirm.ask({
        agent: exec.agent,
        signal,
        allowedChoices: [CONFIRM_LABELS.installAndEnable, CONFIRM_LABELS.installOnly],
        question: {
          id: "skills-manager-install",
          header: "\u5B89\u88C5\u6280\u80FD\u786E\u8BA4",
          question: `\u786E\u8BA4\u5B89\u88C5\u6280\u80FD\u300C${skillName}\u300D\uFF1F`,
          detail: [
            `\u6765\u6E90\uFF1A${sourceDesc}`,
            `\u76EE\u6807\uFF1A${dest.label}`,
            `\u8D44\u6E90\uFF1A\u5171 ${fileCount} \u4E2A\u6587\u4EF6`,
            "\u8BF4\u660E\uFF1A\u540C\u540D\u6280\u80FD\u4E0D\u4F1A\u8986\u76D6\uFF1B\u4F60\u53EF\u9009\u62E9\u5B89\u88C5\u540E\u7ACB\u5373\u542F\u7528\uFF0C\u6216\u4FDD\u6301\u505C\u7528\u7A0D\u540E\u5728\u7BA1\u7406\u9875\u624B\u52A8\u542F\u7528\u3002"
          ].join("\n"),
          options: [
            { label: CONFIRM_LABELS.installAndEnable, description: "\u5B89\u88C5\u5230\u672C\u5730\u5E76\u7ACB\u5373\u542F\u7528\uFF0C\u5F53\u524D\u53CA\u540E\u7EED\u5BF9\u8BDD\u53EF\u8C03\u7528" },
            { label: CONFIRM_LABELS.installOnly, description: "\u5B89\u88C5\u5230\u672C\u5730\u4F46\u4FDD\u6301\u505C\u7528\uFF0C\u7A0D\u540E\u53EF\u5728\u6280\u80FD\u7BA1\u7406\u9875\u624B\u52A8\u542F\u7528" },
            { label: CONFIRM_LABELS.cancel, description: "\u53D6\u6D88\u672C\u6B21\u5B89\u88C5\uFF0C\u4E0D\u505A\u4EFB\u4F55\u4FEE\u6539" }
          ]
        }
      });
      if (verdict.decision !== "allow") {
        return { ok: false, action: "install", name: skillName, reason: verdict.code, detail: verdict.detail };
      }
      const shouldEnable = verdict.choice === CONFIRM_LABELS.installAndEnable;
      let loadedCatalog;
      let loadedGit;
      if (source === "enterprise") {
        loadedCatalog = await ports.nacos.load({ skillName: name, version }, signal);
        if (confirmedDigest && loadedCatalog.detail?.digest !== confirmedDigest) {
          return fail("error.nacos.notFound", "\u4F01\u4E1A\u6280\u80FD\u5E93\u5185\u5BB9\u5728\u786E\u8BA4\u671F\u95F4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u67E5\u8BE2\u5E76\u786E\u8BA4\u5B89\u88C5\u3002", void 0, { action: "install", name: skillName });
        }
      } else {
        const freshSnap = await ports.installations.repositorySnapshotForInstall(repoId, path);
        if (freshSnap.repo.commit !== confirmedCommit || freshSnap.skill.documentHash !== confirmedDocHash || freshSnap.skill.name !== skillName) {
          return fail("error.repo.invalid", "\u4ED3\u5E93\u6280\u80FD\u7248\u672C\u6216\u5185\u5BB9\u5728\u786E\u8BA4\u671F\u95F4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u5B89\u88C5\u3002", void 0, { action: "install", name: skillName });
        }
        loadedGit = await ports.gitRepos.readCachedSkill(freshSnap.repo, freshSnap.skill, path);
      }
      const committed = await ports.operations.enqueue(async () => {
        if (signal.aborted) {
          throw Object.assign(new Error("\u5B89\u88C5\u5DF2\u53D6\u6D88"), { code: CANCELLED, statusCode: 499 });
        }
        let currentRoot = dest.root;
        if (resolvedTarget === "project") {
          const rechecked = await resolveProjectWorkspace(dest.workspace, exec);
          if (!rechecked.ok) throw Object.assign(new Error(rechecked.failure.detail), { code: rechecked.failure.reason, statusCode: 400 });
          if (rechecked.root.projectRoot !== dest.root.projectRoot) {
            throw Object.assign(new Error("\u9879\u76EE\u6839\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u53D1\u8D77\u5B89\u88C5"), { code: "error.workspace.unregistered", statusCode: 400 });
          }
          currentRoot = rechecked.root;
        }
        const receipt = source === "enterprise" ? await ports.installations.installCatalog(loadedCatalog.id, loadedCatalog.pack, {
          root: "dsh",
          ...dest.workspace !== void 0 ? { workspace: dest.workspace } : {},
          disabledOnInstall: true,
          seriesId: loadedCatalog.seriesId,
          installedVersion: loadedCatalog.version,
          namespaceId: loadedCatalog.namespaceId,
          signal
        }) : await ports.installations.installRepositorySkill(repoId, path, { entries: loadedGit.entries }, {
          root: "dsh",
          ...dest.workspace !== void 0 ? { workspace: dest.workspace } : {},
          signal
        });
        let enabled = false;
        let enableWarning;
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
            const coded = toggleCaught;
            enableWarning = coded.message || String(coded.code || "\u542F\u7528\u72B6\u6001\u5199\u5165\u5931\u8D25");
          }
        }
        ports.providers.afterWrite();
        return { receipt, enabled, enableWarning, rootKey: currentRoot.key };
      }, signal);
      return {
        ok: true,
        action: "install",
        name: committed.receipt.name,
        source: committed.rootKey,
        label: dest.label,
        where: "local",
        scope: resolvedTarget === "project" ? "project" : "user",
        ...dest.workspace ? { workspace: dest.workspace } : {},
        enabled: committed.enabled,
        ...committed.enableWarning ? { enableWarning: committed.enableWarning } : {},
        detail: committed.enableWarning ? `\u6280\u80FD\u300C${committed.receipt.name}\u300D\u5DF2\u5B89\u88C5\u5230${dest.label}\uFF0C\u4F46\u81EA\u52A8\u542F\u7528\u5931\u8D25\uFF08${committed.enableWarning}\uFF09\uFF0C\u5F53\u524D\u4E3A\u505C\u7528\u72B6\u6001\u3002` : committed.enabled ? `\u5DF2\u5B89\u88C5\u5E76\u542F\u7528\u6280\u80FD\u300C${committed.receipt.name}\u300D\uFF08${dest.label}\uFF09\u3002` : `\u5DF2\u5B89\u88C5\u6280\u80FD\u300C${committed.receipt.name}\u300D\uFF08${dest.label}\uFF09\uFF0C\u5F53\u524D\u4FDD\u6301\u505C\u7528\u72B6\u6001\u3002`
      };
    } catch (caught) {
      return rejection(caught, { action: "install", name: skillName });
    }
  }
  async function executeToggle(raw, exec) {
    const obj = readObject(raw, ["name", "enabled", "source", "workspace"], "skills_toggle");
    if (!obj.ok) return obj.failure;
    const { name, enabled, source, workspace } = obj.args;
    if (!validName(name)) return invalid("name", "name \u5FC5\u987B\u662F skills_search \u8FD4\u56DE\u7684\u6280\u80FD\u540D");
    if (typeof enabled !== "boolean") return invalid("enabled", "enabled \u5FC5\u987B\u662F\u5E03\u5C14\u503C true\uFF08\u542F\u7528\uFF09\u6216 false\uFF08\u505C\u7528\uFF09");
    if (source !== void 0 && !validKey(source)) return invalid("source", "source \u5FC5\u987B\u662F\u672C\u5730\u6765\u6E90\u952E");
    if (workspace !== void 0 && (typeof workspace !== "string" || !workspace.trim() || CONTROL.test(workspace))) {
      return invalid("workspace", "workspace \u5FC5\u987B\u662F\u6709\u6548\u7684\u5DE5\u4F5C\u533A\u8DEF\u5F84");
    }
    const action = enabled ? "enable" : "disable";
    const signal = combinedSignal(exec.signal);
    if (signal.aborted) return fail(CANCELLED, "\u64CD\u4F5C\u5DF2\u53D6\u6D88", void 0, { action, name });
    try {
      const explicitWs = typeof workspace === "string" ? workspace.trim() : void 0;
      if (explicitWs !== void 0) {
        const checkedWs = await resolveProjectWorkspace(explicitWs, exec);
        if (!checkedWs.ok) return { ...checkedWs.failure, action, name };
      }
      const snapshot = await loadSnapshot(exec, explicitWs);
      const matches = [];
      for (const root of snapshot.roots) {
        if (source !== void 0 && root.key !== source) continue;
        const hit = root.skills.find((skill) => skill.name === name);
        if (hit) matches.push({ root, skill: hit });
      }
      if (!matches.length) {
        return fail("error.skill.notFound", source ? `\u5728\u6765\u6E90\u300C${source}\u300D\u4E2D\u672A\u627E\u5230\u6280\u80FD\u300C${name}\u300D` : `\u672A\u627E\u5230\u672C\u5730\u6280\u80FD\u300C${name}\u300D`, void 0, { action, name });
      }
      if (source === void 0 && matches.length > 1) {
        const candidates = matches.map((m) => `${m.root.key}\uFF08${m.root.label}\uFF09`).join("\u3001");
        return fail(AMBIGUOUS, `\u5B58\u5728\u591A\u4E2A\u540C\u540D\u6280\u80FD\u526F\u672C\uFF08${candidates}\uFF09\uFF0C\u8BF7\u660E\u786E\u6307\u5B9A source \u53C2\u6570\u540E\u91CD\u8BD5\u3002`, {
          sources: matches.map((m) => m.root.key)
        }, { action, name });
      }
      const chosen = matches[0];
      if (chosen.root.toggleable === false) {
        return fail("error.root.readonly", `\u6765\u6E90\u300C${chosen.root.label}\u300D\u4E0D\u652F\u6301\u542F\u505C\u64CD\u4F5C`, void 0, { action, name: chosen.skill.name });
      }
      if (enabled && chosen.skill.loadable === false) {
        return fail("error.skill.notLoadable", `\u6280\u80FD\u300C${name}\u300D\u7ED3\u6784\u4E0D\u5B8C\u6574\u6216\u5B58\u5728\u8BCA\u65AD\u5F02\u5E38\uFF0C\u65E0\u6CD5\u542F\u7528`, void 0, { action, name: chosen.skill.name });
      }
      let confirmedWorkspace;
      let confirmedProjectRoot;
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
          where: "local",
          scope: chosen.root.scope === "project" ? "project" : "user",
          ...chosen.root.workspaceCwds?.[0] ? { workspace: chosen.root.workspaceCwds[0] } : {},
          enabled,
          detail: `\u6280\u80FD\u300C${chosen.skill.name}\u300D\u5728\u300C${chosen.root.label}\u300D\u4E2D\u5DF2\u5904\u4E8E${enabled ? "\u542F\u7528" : "\u505C\u7528"}\u72B6\u6001\uFF0C\u65E0\u9700\u4FEE\u6539\u3002`
        };
      }
      const verdict = await confirm.ask({
        agent: exec.agent,
        signal,
        allowedChoices: [CONFIRM_LABELS.confirm],
        question: {
          id: `skills-manager-${action}`,
          header: enabled ? "\u542F\u7528\u6280\u80FD\u786E\u8BA4" : "\u505C\u7528\u6280\u80FD\u786E\u8BA4",
          question: `\u786E\u8BA4${enabled ? "\u542F\u7528" : "\u505C\u7528"}\u6280\u80FD\u300C${chosen.skill.name}\u300D\uFF1F`,
          detail: [
            `\u52A8\u4F5C\uFF1A${enabled ? "\u542F\u7528" : "\u505C\u7528"}`,
            `\u6280\u80FD\uFF1A${chosen.skill.name}`,
            `\u6765\u6E90\uFF1A${chosen.root.label}\uFF08${chosen.root.key}\uFF09`,
            `\u53D8\u66F4\uFF1A${currentlyEnabled ? "\u5DF2\u542F\u7528" : "\u5DF2\u505C\u7528"} \u2192 ${enabled ? "\u5DF2\u542F\u7528" : "\u5DF2\u505C\u7528"}`
          ].join("\n"),
          options: [
            { label: CONFIRM_LABELS.confirm, description: `\u6279\u51C6\u672C\u6B21${enabled ? "\u542F\u7528" : "\u505C\u7528"}\u64CD\u4F5C` },
            { label: CONFIRM_LABELS.cancel, description: "\u53D6\u6D88\u672C\u6B21\u64CD\u4F5C\uFF0C\u4E0D\u505A\u4EFB\u4F55\u4FEE\u6539" }
          ]
        }
      });
      if (verdict.decision !== "allow") {
        return { ok: false, action, name: chosen.skill.name, reason: verdict.code, detail: verdict.detail };
      }
      const result = await ports.operations.enqueue(async () => {
        if (signal.aborted) throw Object.assign(new Error("\u64CD\u4F5C\u5DF2\u53D6\u6D88"), { code: CANCELLED, statusCode: 499 });
        let root;
        if (chosen.root.scope === "project") {
          const rechecked = await resolveProjectWorkspace(confirmedWorkspace, exec);
          if (!rechecked.ok) throw Object.assign(new Error(rechecked.failure.detail), { code: rechecked.failure.reason, statusCode: 400 });
          if (confirmedProjectRoot && rechecked.root.projectRoot !== confirmedProjectRoot) {
            throw Object.assign(new Error("\u9879\u76EE\u6839\u5728\u786E\u8BA4\u671F\u95F4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u53D1\u8D77\u542F\u505C"), { code: "error.workspace.unregistered", statusCode: 400 });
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
        where: "local",
        scope: chosen.root.scope === "project" ? "project" : "user",
        ...chosen.root.workspaceCwds?.[0] ? { workspace: chosen.root.workspaceCwds[0] } : {},
        enabled,
        detail: `\u5DF2${enabled ? "\u542F\u7528" : "\u505C\u7528"}\u6280\u80FD\u300C${chosen.skill.name}\u300D\uFF08${chosen.root.label}\uFF09\u3002`
      };
    } catch (caught) {
      return rejection(caught, { action, name });
    }
  }
  async function resolveRootByKey(rootView, exec, explicitWorkspace) {
    if (rootView.scope === "project") {
      const cwds = explicitWorkspace ? [explicitWorkspace] : rootView.workspaceCwds ?? options.projectCwds(exec.agent);
      const found = (await ports.local.projectRoots(cwds)).find((r) => r.key === rootView.key);
      if (found) return found;
    }
    const user = ports.local.userRoots().find((r) => r.key === rootView.key);
    if (user) return user;
    const preset = (await ports.providers.getPresetRootsCached()).find((r) => r.key === rootView.key);
    if (preset) return preset;
    throw Object.assign(new Error(`\u6280\u80FD\u6765\u6E90\u5DF2\u4E0D\u53EF\u7528\uFF1A${rootView.key}`), { code: "error.root.unknown", statusCode: 404 });
  }
  async function executeUninstall(raw, exec) {
    const obj = readObject(raw, ["name", "source", "workspace"], "skills_uninstall");
    if (!obj.ok) return obj.failure;
    const { name, source, workspace } = obj.args;
    if (!validName(name)) return invalid("name", "name \u5FC5\u987B\u662F skills_search \u8FD4\u56DE\u7684\u6280\u80FD\u540D");
    if (source !== void 0 && !validKey(source)) return invalid("source", "source \u5FC5\u987B\u662F\u672C\u5730\u6765\u6E90\u952E");
    if (workspace !== void 0 && (typeof workspace !== "string" || !workspace.trim() || CONTROL.test(workspace))) {
      return invalid("workspace", "workspace \u5FC5\u987B\u662F\u6709\u6548\u7684\u5DE5\u4F5C\u533A\u8DEF\u5F84");
    }
    const signal = combinedSignal(exec.signal);
    if (signal.aborted) return fail(CANCELLED, "\u64CD\u4F5C\u5DF2\u53D6\u6D88", void 0, { action: "uninstall", name });
    try {
      const explicitWs = typeof workspace === "string" ? workspace.trim() : void 0;
      if (explicitWs !== void 0) {
        const checkedWs = await resolveProjectWorkspace(explicitWs, exec);
        if (!checkedWs.ok) return { ...checkedWs.failure, action: "uninstall", name };
      }
      const snapshot = await loadSnapshot(exec, explicitWs);
      const matches = [];
      for (const root of snapshot.roots) {
        if (source !== void 0 && root.key !== source) continue;
        const hit = root.skills.find((skill) => skill.name === name);
        if (hit) matches.push({ root, skill: hit });
      }
      if (!matches.length) {
        return fail("error.skill.notFound", source ? `\u5728\u6765\u6E90\u300C${source}\u300D\u4E2D\u672A\u627E\u5230\u6280\u80FD\u300C${name}\u300D` : `\u672A\u627E\u5230\u672C\u5730\u6280\u80FD\u300C${name}\u300D`, void 0, { action: "uninstall", name });
      }
      const mutableMatches = matches.filter((m) => m.root.mutable === true && m.skill.linked !== true);
      let chosen;
      if (source !== void 0) {
        chosen = matches[0];
      } else if (mutableMatches.length === 1) {
        chosen = mutableMatches[0];
      } else if (mutableMatches.length > 1) {
        const candidates = mutableMatches.map((m) => `${m.root.key}\uFF08${m.root.label}\uFF09`).join("\u3001");
        return fail(AMBIGUOUS, `\u5B58\u5728\u591A\u4E2A\u53EF\u5378\u8F7D\u7684\u540C\u540D\u526F\u672C\uFF08${candidates}\uFF09\uFF0C\u8BF7\u660E\u786E\u6307\u5B9A source \u53C2\u6570\u540E\u91CD\u8BD5\u3002`, {
          sources: mutableMatches.map((m) => m.root.key)
        }, { action: "uninstall", name });
      } else {
        chosen = matches[0];
      }
      if (chosen.root.mutable !== true) {
        return fail("error.root.readonly", `\u6765\u6E90\u300C${chosen.root.label}\u300D\u4E3A\u53EA\u8BFB\u5916\u90E8\u6765\u6E90\uFF0C\u4E0D\u652F\u6301\u5378\u8F7D\u6216\u4FEE\u6539\u5BF9\u65B9\u6E90\u6587\u4EF6\u3002`, void 0, { action: "uninstall", name: chosen.skill.name });
      }
      if (chosen.skill.linked === true) {
        return fail("error.skill.linked", `\u6280\u80FD\u300C${chosen.skill.name}\u300D\u4E3A\u5916\u90E8\u76EE\u5F55\u94FE\u63A5\uFF0C\u62D2\u7EDD\u5378\u8F7D\u3002`, void 0, { action: "uninstall", name: chosen.skill.name });
      }
      let confirmedWorkspace;
      let confirmedProjectRoot;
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
          header: "\u5378\u8F7D\u6280\u80FD\u786E\u8BA4",
          question: `\u786E\u8BA4\u5C06\u6280\u80FD\u300C${chosen.skill.name}\u300D\u79FB\u5165\u56DE\u6536\u7AD9\uFF1F`,
          detail: [
            "\u52A8\u4F5C\uFF1A\u5378\u8F7D\uFF08\u79FB\u5165\u56DE\u6536\u7AD9\uFF0C\u4E0D\u4F1A\u6C38\u4E45\u5220\u9664\uFF09",
            `\u6280\u80FD\uFF1A${chosen.skill.name}`,
            `\u6765\u6E90\uFF1A${chosen.root.label}\uFF08${chosen.root.key}\uFF09`,
            "\u8BF4\u660E\uFF1A\u79FB\u5165\u56DE\u6536\u7AD9\u540E\uFF0C\u53EF\u968F\u65F6\u5728\u6280\u80FD\u7BA1\u7406\u300C\u56DE\u6536\u7AD9\u300D\u4E2D\u6062\u590D\u5E76\u4FDD\u7559\u539F\u4ED3\u5E93\u6765\u6E90\u3002"
          ].join("\n"),
          options: [
            { label: CONFIRM_LABELS.confirm, description: "\u79FB\u5165\u56DE\u6536\u7AD9\uFF08\u53EF\u6062\u590D\uFF09" },
            { label: CONFIRM_LABELS.cancel, description: "\u53D6\u6D88\u5378\u8F7D\uFF0C\u4FDD\u7559\u672C\u5730\u6280\u80FD" }
          ]
        }
      });
      if (verdict.decision !== "allow") {
        return { ok: false, action: "uninstall", name: chosen.skill.name, reason: verdict.code, detail: verdict.detail };
      }
      await ports.operations.enqueue(async () => {
        if (signal.aborted) throw Object.assign(new Error("\u64CD\u4F5C\u5DF2\u53D6\u6D88"), { code: CANCELLED, statusCode: 499 });
        let root;
        if (chosen.root.scope === "project") {
          const rechecked = await resolveProjectWorkspace(confirmedWorkspace, exec);
          if (!rechecked.ok) throw Object.assign(new Error(rechecked.failure.detail), { code: rechecked.failure.reason, statusCode: 400 });
          if (confirmedProjectRoot && rechecked.root.projectRoot !== confirmedProjectRoot) {
            throw Object.assign(new Error("\u9879\u76EE\u6839\u5728\u786E\u8BA4\u671F\u95F4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u53D1\u8D77\u5378\u8F7D"), { code: "error.workspace.unregistered", statusCode: 400 });
          }
          root = rechecked.root;
        } else {
          root = await resolveRootByKey(chosen.root, exec, explicitWs);
        }
        const freshSnapshot = await loadSnapshot(exec, explicitWs ?? confirmedWorkspace);
        const freshRoot = freshSnapshot.roots.find((r) => r.key === chosen.root.key && (chosen.root.scope === "project" ? r.scope === "project" : r.scope !== "project"));
        const freshSkill = freshRoot?.skills.find((skill) => skill.name === chosen.skill.name);
        if (!freshRoot || !freshSkill) {
          throw Object.assign(new Error(`\u6280\u80FD\u300C${chosen.skill.name}\u300D\u5728\u786E\u8BA4\u671F\u95F4\u5DF2\u4E0D\u5B58\u5728`), { code: "error.skill.notFound", statusCode: 404 });
        }
        if (freshRoot.mutable !== true) {
          throw Object.assign(new Error(`\u6765\u6E90\u300C${freshRoot.label}\u300D\u4E3A\u53EA\u8BFB\u6765\u6E90\uFF0C\u62D2\u7EDD\u5378\u8F7D`), { code: "error.root.readonly", statusCode: 400 });
        }
        if (freshSkill.linked === true) {
          throw Object.assign(new Error(`\u6280\u80FD\u300C${freshSkill.name}\u300D\u5728\u786E\u8BA4\u671F\u95F4\u5DF2\u53D8\u4E3A\u5916\u90E8\u76EE\u5F55\u94FE\u63A5\uFF0C\u62D2\u7EDD\u5378\u8F7D`), { code: "error.skill.linked", statusCode: 400 });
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
        action: "uninstall",
        name: chosen.skill.name,
        source: chosen.root.key,
        label: chosen.root.label,
        where: "trash",
        scope: chosen.root.scope === "project" ? "project" : "user",
        ...chosen.root.workspaceCwds?.[0] ? { workspace: chosen.root.workspaceCwds[0] } : {},
        detail: `\u5DF2\u5C06\u6280\u80FD\u300C${chosen.skill.name}\u300D\u4ECE\u300C${chosen.root.label}\u300D\u79FB\u5165\u56DE\u6536\u7AD9\uFF0C\u53EF\u5728\u6280\u80FD\u7BA1\u7406\u300C\u56DE\u6536\u7AD9\u300D\u6062\u590D\u3002`
      };
    } catch (caught) {
      return rejection(caught, { action: "uninstall", name });
    }
  }
  async function executeUpdate(raw, exec) {
    const obj = readObject(raw, ["source", "name", "version", "repoId", "path", "action", "target", "workspace"], "skills_update");
    if (!obj.ok) return obj.failure;
    const { source, name, version, repoId, path, action, target, workspace } = obj.args;
    const resolvedSource = source === void 0 ? "git" : source === "git" || source === "enterprise" ? source : "git";
    if (source !== void 0 && source !== "git" && source !== "enterprise") {
      return invalid("source", "source \u5FC5\u987B\u662F git \u6216 enterprise");
    }
    const resolvedAction = action === void 0 ? "update" : action === "update" || action === "rollback" ? action : "update";
    if (action !== void 0 && action !== "update" && action !== "rollback") {
      return invalid("action", "action \u5FC5\u987B\u662F update \u6216 rollback");
    }
    const resolvedTarget = target === void 0 ? "global" : target === "global" || target === "project" ? target : "global";
    if (target !== void 0 && target !== "global" && target !== "project") {
      return invalid("target", "target \u5FC5\u987B\u662F global \u6216 project");
    }
    if (workspace !== void 0 && (typeof workspace !== "string" || !workspace.trim() || CONTROL.test(workspace))) {
      return invalid("workspace", "workspace \u5FC5\u987B\u662F\u6709\u6548\u7684\u5DE5\u4F5C\u533A\u8DEF\u5F84");
    }
    const signal = combinedSignal(exec.signal);
    if (resolvedSource === "enterprise") {
      if (resolvedAction === "rollback") {
        return invalid("action", "\u4F01\u4E1A\u6280\u80FD\u5E93\u5347\u7EA7\u6682\u4E0D\u652F\u6301\u56DE\u9000\u4E0A\u4E00\u7248");
      }
      if (repoId !== void 0 || path !== void 0) {
        return invalid("repoId", "\u4F01\u4E1A\u6280\u80FD\u5E93\u5347\u7EA7\u8BF7\u63D0\u4F9B name \u4E0E version\uFF0C\u4E0D\u8981\u4F20\u5165 repoId \u6216 path");
      }
      if (!validName(name)) return invalid("name", "\u5347\u7EA7\u4F01\u4E1A\u5E93\u6280\u80FD\u5FC5\u987B\u63D0\u4F9B skills_search \u8FD4\u56DE\u7684 name");
      if (typeof version !== "string" || !version || version.length > 128 || CONTROL.test(version)) {
        return invalid("version", "\u5347\u7EA7\u4F01\u4E1A\u5E93\u6280\u80FD\u5FC5\u987B\u63D0\u4F9B\u76EE\u6807 version");
      }
      const skillName2 = name;
      if (signal.aborted) return fail(CANCELLED, "\u64CD\u4F5C\u5DF2\u53D6\u6D88", void 0, { action: "update", name: skillName2 });
      try {
        const dest = await resolveDestinationRoot(resolvedTarget, workspace, exec);
        if (!dest.ok) return { ...dest.failure, action: "update", name: skillName2 };
        const seriesId = ports.nacos.seriesIdentity(skillName2);
        const targetId = ports.nacos.identity({ skillName: skillName2, version });
        const localPreview = await ports.installations.prepareCatalogUpgradePreview({
          seriesId,
          targetId,
          targetVersion: version,
          name: skillName2,
          root: "dsh",
          ...dest.workspace !== void 0 ? { workspace: dest.workspace } : {}
        });
        const remotePkg = await ports.nacos.previewPackage({ skillName: skillName2, version }, signal);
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
          remoteDigest: remotePkg.detail.digest
        });
        const addedFiles = fileChanges.filter((c) => c.kind === "added").length;
        const modifiedFiles = fileChanges.filter((c) => c.kind === "modified").length;
        const removedFiles = fileChanges.filter((c) => c.kind === "removed").length;
        const sampleFilesMarkdown = fileChanges.slice(0, 12).map((c) => `  - \`${c.kind === "added" ? "+" : c.kind === "removed" ? "-" : "~"} ${c.path}\``).join("\n");
        const moreFilesMarkdown = fileChanges.length > 12 ? `
  - \u2026\u53E6\u542B ${fileChanges.length - 12} \u4E2A\u6587\u4EF6` : "";
        const MAX_CHAT_DIFF_LINES = 80;
        const unifiedDiffLines = [];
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
        const diffSummary = skillMdDiff.identical ? "SKILL.md \u6B63\u6587\u65E0\u53D8\u5316" : skillMdDiff.fallbackReason ? `SKILL.md \u5DF2\u53D8\u66F4\uFF08+${skillMdDiff.addedLines} / -${skillMdDiff.removedLines} \u884C\uFF0C\u6458\u8981\u9884\u89C8\u5DF2\u964D\u7EA7\uFF09` : `SKILL.md \u53D8\u66F4\uFF1A+${skillMdDiff.addedLines} / -${skillMdDiff.removedLines} \u884C`;
        const currentVersionText = localPreview.fromVersion ? `v${localPreview.fromVersion}` : "\u65E7\u7248\uFF08\u672A\u8BB0\u5F55\u7248\u672C\u53F7\uFF09";
        const targetVersionText = `v${remotePkg.version}`;
        const baseMetaMarkdown = [
          `- **\u5F53\u524D\u7248\u672C**\uFF1A\`${currentVersionText}\` \u2192 **\u76EE\u6807\u7248\u672C**\uFF1A\`${targetVersionText}\`\uFF08\u547D\u540D\u7A7A\u95F4\uFF1A\`${remotePkg.namespaceId}\`\uFF09`,
          `- **\u76EE\u6807\u4F4D\u7F6E**\uFF1A${dest.label}`,
          `- **SKILL.md \u53D8\u66F4**\uFF1A${diffSummary}`,
          `- **\u8D44\u6E90\u6587\u4EF6\u53D8\u66F4**\uFF1A\u65B0\u589E ${addedFiles} \xB7 \u4FEE\u6539 ${modifiedFiles} \xB7 \u5220\u9664 ${removedFiles}`
        ];
        const warningMarkdown = localPreview.localModified ? ["> **\u26A0 \u68C0\u6D4B\u5230\u672C\u5730\u4FEE\u6539**\uFF1A\u6279\u51C6\u540E\u5C06\u8986\u76D6\u5F53\u524D\u672C\u5730\u4FEE\u6539\uFF08\u5347\u7EA7\u5931\u8D25\u81EA\u52A8\u56DE\u6EDA\u539F\u7248\u672C\uFF0C\u672C\u5730\u4FEE\u6539\u4E0D\u4F1A\u4E0A\u4F20\u4F01\u4E1A\u5E93\uFF09\u3002"] : ["> \u8BF4\u660E\uFF1A\u5347\u7EA7\u91C7\u7528\u539F\u5B50\u66FF\u6362\uFF0C\u5931\u8D25\u81EA\u52A8\u56DE\u6EDA\u539F\u7248\u672C\u3002"];
        const diffCodeFence = (() => {
          let fence = "```";
          const joined = unifiedDiffLines.join("\n");
          while (joined.includes(fence)) fence += "`";
          return fence;
        })();
        const diffBodyMarkdown = skillMdDiff.identical ? ["SKILL.md \u6B63\u6587\u4E0E\u76EE\u6807\u7248\u672C\u4E00\u81F4\uFF0C\u65E0\u6587\u672C\u5DEE\u5F02\u3002"] : unifiedDiffLines.length > 0 ? [
          `${diffCodeFence}diff
${unifiedDiffLines.join("\n")}
${diffCodeFence}`,
          ...totalOmittedDiff > 0 ? [`\u2026\u5176\u4F59 ${totalOmittedDiff} \u884C\u5DEE\u5F02\u5DF2\u7701\u7565\uFF0C\u53EF\u5728${uiLabel("page")} \u2192 ${uiLabel("discover")}\u67E5\u770B\u5B8C\u6574 Diff\u3002`] : []
        ] : [
          skillMdDiff.fallbackReason === "missingLocal" ? "\u672C\u5730\u526F\u672C\u7F3A\u5C11 SKILL.md\uFF0C\u5347\u7EA7\u5C06\u5199\u5165\u8FDC\u7AEF\u5B8C\u6574\u6587\u4EF6\u3002" : skillMdDiff.fallbackReason === "binary" ? "SKILL.md \u5305\u542B\u975E UTF-8 \u5185\u5BB9\uFF0C\u65E0\u6CD5\u9010\u884C\u5BF9\u6BD4\u3002" : `SKILL.md \u53D8\u66F4\u8F83\u5927\u6216\u8D85\u51FA\u5728\u7EBF\u5BF9\u6BD4\u4E0A\u9650\uFF08+${skillMdDiff.addedLines} / -${skillMdDiff.removedLines} \u884C\uFF09\u3002`
        ];
        const detailMarkdown = [
          baseMetaMarkdown.join("\n"),
          ...warningMarkdown,
          "### \u7248\u672C\u5DEE\u5F02",
          ...diffBodyMarkdown,
          ...sampleFilesMarkdown ? [`**\u6D89\u53CA\u8D44\u6E90\u6587\u4EF6**\uFF1A
${sampleFilesMarkdown}${moreFilesMarkdown}`] : ["\u9664\u7248\u672C\u8BB0\u5F55\u5916\u65E0\u5176\u4ED6\u8D44\u6E90\u6587\u4EF6\u53D8\u66F4\u3002"]
        ].join("\n\n");
        const allowedChoices = localPreview.currentlyEnabled ? [CONFIRM_LABELS.upgradeAndKeepEnabled, CONFIRM_LABELS.upgradeAndDisable] : [CONFIRM_LABELS.confirm];
        const optionsList = localPreview.currentlyEnabled ? [
          { label: CONFIRM_LABELS.upgradeAndKeepEnabled, description: `\u4ECE ${currentVersionText} \u5347\u7EA7\u81F3 ${targetVersionText} \u5E76\u4FDD\u6301\u5F53\u524D\u542F\u7528\u72B6\u6001` },
          { label: CONFIRM_LABELS.upgradeAndDisable, description: `\u4ECE ${currentVersionText} \u5347\u7EA7\u81F3 ${targetVersionText} \u540E\u8F6C\u4E3A\u5B89\u5168\u505C\u7528\uFF0C\u590D\u6838\u540E\u518D\u624B\u52A8\u542F\u7528` },
          { label: CONFIRM_LABELS.cancel, description: "\u53D6\u6D88\u672C\u6B21\u5347\u7EA7\uFF0C\u4E0D\u505A\u4EFB\u4F55\u4FEE\u6539" }
        ] : [
          {
            label: CONFIRM_LABELS.confirm,
            description: localPreview.localModified ? `\u8986\u76D6\u672C\u5730\u4FEE\u6539\uFF0C\u4ECE ${currentVersionText} \u5347\u7EA7\u81F3 ${targetVersionText}\uFF08\u4FDD\u6301\u505C\u7528\u72B6\u6001\uFF09` : `\u4ECE ${currentVersionText} \u5347\u7EA7\u81F3 ${targetVersionText}\uFF08\u4FDD\u6301\u505C\u7528\u72B6\u6001\uFF09`
          },
          { label: CONFIRM_LABELS.cancel, description: "\u53D6\u6D88\u672C\u6B21\u5347\u7EA7\uFF0C\u4E0D\u505A\u4EFB\u4F55\u4FEE\u6539" }
        ];
        const verdict = await confirm.ask({
          agent: exec.agent,
          signal,
          allowedChoices,
          question: {
            id: "skills-manager-upgrade-enterprise",
            header: "\u5347\u7EA7\u4F01\u4E1A\u6280\u80FD\u786E\u8BA4",
            question: `\u786E\u8BA4\u5C06\u4F01\u4E1A\u6280\u80FD\u300C${skillName2}\u300D\u4ECE ${currentVersionText} \u5347\u7EA7\u81F3 ${targetVersionText}\uFF1F`,
            detail: detailMarkdown,
            options: optionsList
          }
        });
        if (verdict.decision !== "allow") {
          return { ok: false, action: "update", name: skillName2, reason: verdict.code, detail: verdict.detail };
        }
        const keepEnabled = localPreview.currentlyEnabled && verdict.choice === CONFIRM_LABELS.upgradeAndKeepEnabled;
        const loadedCatalog = await ports.nacos.load({ skillName: skillName2, version }, signal);
        if (loadedCatalog.detail.digest !== remotePkg.detail.digest) {
          return fail("error.nacos.stalePreview", "\u4F01\u4E1A\u6280\u80FD\u5E93\u5185\u5BB9\u5728\u786E\u8BA4\u671F\u95F4\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u53D8\u66F4\u540E\u518D\u5347\u7EA7\u3002", void 0, { action: "update", name: skillName2 });
        }
        const committed = await ports.operations.enqueue(async () => {
          if (signal.aborted) throw Object.assign(new Error("\u64CD\u4F5C\u5DF2\u53D6\u6D88"), { code: CANCELLED, statusCode: 499 });
          let currentRoot = dest.root;
          if (resolvedTarget === "project") {
            const rechecked = await resolveProjectWorkspace(dest.workspace, exec);
            if (!rechecked.ok) throw Object.assign(new Error(rechecked.failure.detail), { code: rechecked.failure.reason, statusCode: 400 });
            if (rechecked.root.projectRoot !== dest.root.projectRoot) {
              throw Object.assign(new Error("\u9879\u76EE\u6839\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u53D1\u8D77\u5347\u7EA7"), { code: "error.workspace.unregistered", statusCode: 400 });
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
            ...dest.workspace !== void 0 ? { workspace: dest.workspace } : {},
            confirmOverwriteModified: localPreview.localModified,
            keepEnabled,
            signal
          });
          ports.providers.afterWrite();
          return { receipt, rootKey: currentRoot.key };
        }, signal);
        return {
          ok: true,
          action: "update",
          name: committed.receipt.name,
          source: committed.rootKey,
          label: dest.label,
          where: "local",
          scope: resolvedTarget === "project" ? "project" : "user",
          ...dest.workspace ? { workspace: dest.workspace } : {},
          fromVersion: committed.receipt.fromVersion,
          toVersion: committed.receipt.toVersion,
          enabled: committed.receipt.enabled,
          changes: fileChanges.length,
          detail: committed.receipt.fromVersion ? committed.receipt.enabled ? `\u5DF2\u5C06\u4F01\u4E1A\u6280\u80FD\u300C${committed.receipt.name}\u300D\u4ECE v${committed.receipt.fromVersion} \u5347\u7EA7\u81F3 v${committed.receipt.toVersion}\uFF08${dest.label}\uFF09\uFF0C\u4FDD\u6301\u542F\u7528\u72B6\u6001\u3002` : `\u5DF2\u5C06\u4F01\u4E1A\u6280\u80FD\u300C${committed.receipt.name}\u300D\u4ECE v${committed.receipt.fromVersion} \u5347\u7EA7\u81F3 v${committed.receipt.toVersion}\uFF08${dest.label}\uFF09\uFF0C\u5F53\u524D\u4E3A\u5B89\u5168\u505C\u7528\u72B6\u6001\u3002` : committed.receipt.enabled ? `\u5DF2\u5C06\u4F01\u4E1A\u6280\u80FD\u300C${committed.receipt.name}\u300D\u5347\u7EA7\u81F3 v${committed.receipt.toVersion}\uFF08${dest.label}\uFF09\uFF0C\u4FDD\u6301\u542F\u7528\u72B6\u6001\u3002` : `\u5DF2\u5C06\u4F01\u4E1A\u6280\u80FD\u300C${committed.receipt.name}\u300D\u5347\u7EA7\u81F3 v${committed.receipt.toVersion}\uFF08${dest.label}\uFF09\uFF0C\u5F53\u524D\u4E3A\u5B89\u5168\u505C\u7528\u72B6\u6001\u3002`
        };
      } catch (caught) {
        return rejection(caught, { action: "update", name: skillName2 });
      }
    }
    if (!validKey(repoId)) return invalid("repoId", "repoId \u5FC5\u987B\u662F skills_search \u8FD4\u56DE\u7684\u6280\u80FD\u4ED3\u5E93 ID");
    if (!validRepoPath(path)) return invalid("path", "path \u5FC5\u987B\u662F skills_search \u8FD4\u56DE\u7684\u6280\u80FD\u76F8\u5BF9\u8DEF\u5F84");
    let skillName = path ? String(path) : String(repoId);
    if (signal.aborted) return fail(CANCELLED, "\u64CD\u4F5C\u5DF2\u53D6\u6D88", void 0, { action: resolvedAction, name: skillName });
    try {
      if (resolvedAction === "update") {
        if (!ports.gitRepos) return fail("error.repo.disabled", "\u6280\u80FD\u4ED3\u5E93\u529F\u80FD\u5DF2\u505C\u7528", void 0, { action: resolvedAction, name: skillName });
        ports.gitRepos.assertReady();
      }
      const dest = await resolveDestinationRoot(resolvedTarget, workspace, exec);
      if (!dest.ok) return { ...dest.failure, action: resolvedAction, name: skillName };
      const preview = await ports.installations.previewRepositoryUpdate({
        id: repoId,
        path,
        root: "dsh",
        ...dest.workspace !== void 0 ? { workspace: dest.workspace } : {},
        rollback: resolvedAction === "rollback"
      });
      if (preview.name) skillName = preview.name;
      const added = preview.changes.filter((c) => c.kind === "added").length;
      const modified = preview.changes.filter((c) => c.kind === "modified").length;
      const removed = preview.changes.filter((c) => c.kind === "removed").length;
      const sampleFiles = preview.changes.slice(0, 8).map((c) => `  ${c.kind === "added" ? "+" : c.kind === "removed" ? "-" : "~"} ${c.path}`).join("\n");
      const moreCount = preview.changes.length > 8 ? `
  \u2026\u53E6\u542B ${preview.changes.length - 8} \u4E2A\u6587\u4EF6` : "";
      const shortSha = preview.commit ? preview.commit.slice(0, 7) : "\u672A\u77E5";
      const actionText = resolvedAction === "rollback" ? "\u56DE\u9000\u4E0A\u4E00\u7248" : "\u66F4\u65B0";
      const detailLines = [
        `\u52A8\u4F5C\uFF1A\u6280\u80FD\u4ED3\u5E93\u526F\u672C${actionText}`,
        `\u6280\u80FD\uFF1A${skillName}`,
        ...preview.repoLabel ? [`\u4ED3\u5E93\uFF1A${preview.repoLabel}${path ? `\uFF08${path}\uFF09` : "\uFF08\u6839\u76EE\u5F55\uFF09"}`] : [],
        `\u76EE\u6807\uFF1A${dest.label}`,
        `\u76EE\u6807\u63D0\u4EA4\uFF1A${shortSha}`,
        `\u6587\u4EF6\u53D8\u66F4\uFF1A\u65B0\u589E ${added} \xB7 \u4FEE\u6539 ${modified} \xB7 \u5220\u9664 ${removed}`,
        ...sampleFiles ? [sampleFiles + moreCount] : ["\u672C\u5730\u6587\u4EF6\u4E0E\u76EE\u6807\u7248\u672C\u5185\u5BB9\u4E00\u81F4\uFF0C\u4EC5\u66F4\u65B0\u7248\u672C\u8BB0\u5F55\u3002"],
        ...preview.localModified ? ["\u26A0 \u68C0\u6D4B\u5230\u672C\u5730\u4FEE\u6539\uFF1A\u6279\u51C6\u540E\u5C06\u5148\u81EA\u52A8\u5907\u4EFD\u5F53\u524D\u672C\u5730\u526F\u672C\uFF0C\u518D\u6267\u884C\u66FF\u6362\u3002"] : ["\u8BF4\u660E\uFF1A\u66FF\u6362\u524D\u4F1A\u81EA\u52A8\u5907\u4EFD\u5F53\u524D\u7248\u672C\uFF0C\u652F\u6301\u56DE\u9000\u3002"]
      ];
      const verdict = await confirm.ask({
        agent: exec.agent,
        signal,
        allowedChoices: [CONFIRM_LABELS.confirm],
        question: {
          id: `skills-manager-${resolvedAction}`,
          header: resolvedAction === "rollback" ? "\u56DE\u9000\u6280\u80FD\u786E\u8BA4" : "\u66F4\u65B0\u6280\u80FD\u786E\u8BA4",
          question: `\u786E\u8BA4${actionText}\u6280\u80FD\u300C${skillName}\u300D\uFF1F`,
          detail: detailLines.join("\n"),
          options: [
            {
              label: CONFIRM_LABELS.confirm,
              description: preview.localModified ? `\u5907\u4EFD\u672C\u5730\u4FEE\u6539\u5E76${actionText}` : `\u5907\u4EFD\u5F53\u524D\u7248\u672C\u5E76${actionText}`
            },
            { label: CONFIRM_LABELS.cancel, description: "\u53D6\u6D88\u672C\u6B21\u64CD\u4F5C\uFF0C\u4E0D\u505A\u4EFB\u4F55\u4FEE\u6539" }
          ]
        }
      });
      if (verdict.decision !== "allow") {
        return { ok: false, action: resolvedAction, name: skillName, reason: verdict.code, detail: verdict.detail };
      }
      const replaced = await ports.operations.enqueue(async () => {
        if (signal.aborted) throw Object.assign(new Error("\u64CD\u4F5C\u5DF2\u53D6\u6D88"), { code: CANCELLED, statusCode: 499 });
        const result = await ports.installations.replaceRepositoryInstall(
          {
            id: repoId,
            path,
            root: "dsh",
            ...dest.workspace !== void 0 ? { workspace: dest.workspace } : {},
            rollback: resolvedAction === "rollback",
            token: preview.token,
            overwrite: preview.localModified
          },
          (repo, skill, skillPath) => ports.gitRepos.readCachedSkill(repo, skill, skillPath).then((res) => res.raw)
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
        where: "local",
        scope: resolvedTarget === "project" ? "project" : "user",
        ...dest.workspace ? { workspace: dest.workspace } : {},
        commit: replaced.commit,
        changes: preview.changes.length,
        localBackupCreated: true,
        detail: resolvedAction === "rollback" ? `\u5DF2\u5C06\u6280\u80FD\u300C${replaced.name}\u300D\u56DE\u9000\u5230\u63D0\u4EA4 ${replaced.commit ? replaced.commit.slice(0, 7) : "\u4E0A\u4E00\u7248"}\uFF08${dest.label}\uFF09\u3002` : `\u5DF2\u66F4\u65B0\u6280\u80FD\u300C${replaced.name}\u300D\u5230\u63D0\u4EA4 ${replaced.commit ? replaced.commit.slice(0, 7) : "\u6700\u65B0\u7248"}\uFF08${dest.label}\uFF09\uFF0C\u539F\u7248\u672C\u5DF2\u81EA\u52A8\u5907\u4EFD\u3002`
      };
    } catch (caught) {
      return rejection(caught, { action: resolvedAction, name: skillName });
    }
  }
  const outputFor = (tool) => ({
    schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } },
    render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
    presentationMeta: (_args, value) => actionRowMeta(tool, value)
  });
  const definitions = [
    {
      name: "skills_install",
      description: INSTALL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", enum: ["enterprise", "git"], description: 'Source type: "enterprise" for Nacos library or "git" for subscribed Git skill repository.' },
          name: { type: "string", description: "Enterprise only: exact skill name from skills_search." },
          version: { type: "string", description: "Enterprise only: exact version from skills_search." },
          repoId: { type: "string", description: "Git repository only: exact repoId from skills_search." },
          path: { type: "string", description: "Git repository only: exact skill relative path from skills_search (may be empty string for root SKILL.md)." },
          target: { type: "string", enum: ["project", "global"], description: 'Install destination: "project" (registered project .dsh/skills; default when the active session is in a registered workspace, falling back to "global" if none) or "global" (DSH global skills).' },
          workspace: { type: "string", description: 'Optional registered project workspace path when target is "project" or omitted. Defaults to the active session workspace.' }
        },
        required: ["source"],
        additionalProperties: false
      },
      output: outputFor("skills_install"),
      timeoutMs: TOOL_TIMEOUT_MS,
      isConcurrencySafe: () => false,
      execute: executeInstall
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
          workspace: { type: "string", description: "Optional registered project workspace path when toggling a project skill." }
        },
        required: ["name", "enabled"],
        additionalProperties: false
      },
      output: outputFor("skills_toggle"),
      timeoutMs: TOOL_TIMEOUT_MS,
      isConcurrencySafe: () => false,
      execute: executeToggle
    },
    {
      name: "skills_uninstall",
      description: UNINSTALL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Skill name exactly as returned by skills_search." },
          source: { type: "string", description: "Optional local source key from skills_search (required when multiple mutable copies exist)." },
          workspace: { type: "string", description: "Optional registered project workspace path when uninstalling a project skill." }
        },
        required: ["name"],
        additionalProperties: false
      },
      output: outputFor("skills_uninstall"),
      timeoutMs: TOOL_TIMEOUT_MS,
      isConcurrencySafe: () => false,
      execute: executeUninstall
    },
    {
      name: "skills_update",
      description: UPDATE_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", enum: ["git", "enterprise"], description: 'Source type: "git" (default) for a subscribed Git skill repository, or "enterprise" for the Nacos enterprise skill library.' },
          name: { type: "string", description: "Enterprise only: exact skill name from skills_search." },
          version: { type: "string", description: "Enterprise only: target version from skills_search." },
          repoId: { type: "string", description: "Git repository only: exact repoId of the subscribed Git skill repository from skills_search." },
          path: { type: "string", description: "Git repository only: exact skill relative path inside the Git repository from skills_search." },
          action: { type: "string", enum: ["update", "rollback"], description: '"update" (default) to apply latest version, or "rollback" (Git repository only) to restore the previous backup.' },
          target: { type: "string", enum: ["global", "project"], description: 'Installed copy location: "global" (default) or "project".' },
          workspace: { type: "string", description: 'Optional registered project workspace path when target is "project".' }
        },
        required: [],
        additionalProperties: false
      },
      output: outputFor("skills_update"),
      timeoutMs: TOOL_TIMEOUT_MS,
      isConcurrencySafe: () => false,
      execute: executeUpdate
    }
  ];
  return { definitions, dispose: confirm.dispose };
}
function installActionTools(ctx, ports) {
  const tools = ctx.tools;
  if (!tools || typeof tools.register !== "function") {
    throw new Error("skills-manager: host tools.register is required for chat skill actions");
  }
  const built = buildActionTools(ctx, ports, {
    projectCwds: (agent) => activeSessionCwds(ctx, agent?.id),
    activePreset: (agent) => activeSessionPreset(ctx, agent),
    registeredWorkspaces: () => registeredWorkspacePaths(ctx)
  });
  ctx.effect(() => {
    const disposers = [];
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
export {
  ACTION_TOOL_NAMES,
  CONFIRM_CODES,
  CONFIRM_LABELS,
  CONFIRM_TIMEOUT_MS,
  actionRowMeta,
  buildActionTools,
  installActionTools
};
