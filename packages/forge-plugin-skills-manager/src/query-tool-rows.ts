import * as React from "react";
import type { ClientContext, Translate } from "./client-types.js";
import type { ManagerNavigationTarget } from "./manager-navigation.js";

const h = React.createElement;

/** 与 Host 侧 QUERY_TOOL_NAMES 一致；用例核对两处不漂移。 */
export const QUERY_ROW_TOOL_NAMES: readonly string[] = ["skills_search"];
/** 已退役的旧查询工具名：仅保留于客户端工具行与历史轮次事件回放，不向模型注册。 */
export const LEGACY_QUERY_ROW_TOOL_NAMES: readonly string[] = ["skills_detail"];
/** 已退役的旧对话写操作工具名：仅保留于客户端历史会话回放，不向模型注册。 */
export const ACTION_ROW_TOOL_NAMES: readonly string[] = ["skills_install", "skills_toggle", "skills_uninstall", "skills_update"];
export const CHAT_ROW_TOOL_NAMES: readonly string[] = [...QUERY_ROW_TOOL_NAMES, ...LEGACY_QUERY_ROW_TOOL_NAMES, ...ACTION_ROW_TOOL_NAMES];

/** 会话节点定义的种类名、挂在每一轮上的结果键，以及回答下方入口的条目 id。 */
export const QUERY_TURN_KEY = "skills-manager-query";

export const queryRowLocales = {
  zh: {
    "queryRow.search": "搜索技能", "queryRow.searchTitle": "搜索技能「{name}」",
    "queryRow.detail": "读取技能", "queryRow.detailTitle": "读取技能「{name}」",
    "queryRow.preparing": "准备查询", "queryRow.running": "查询中", "queryRow.failed": "查询失败",
    "queryRow.found": "找到 {count} 个技能", "queryRow.foundNone": "没有匹配的技能", "queryRow.more": "还有 {count} 个未显示",
    "queryRow.device": "本地技能", "queryRow.enterprise": "企业技能库", "queryRow.git": "技能仓库", "queryRow.trash": "回收站", "queryRow.scopeFailed": "{scope}暂时无法查询",
    "queryRow.hint": "回到技能管理的入口在回答下方。",
    "actionRow.install": "安装技能", "actionRow.installTitle": "安装技能「{name}」",
    "actionRow.toggle": "启停技能", "actionRow.toggleTitle": "切换技能「{name}」",
    "actionRow.uninstall": "卸载技能", "actionRow.uninstallTitle": "卸载技能「{name}」",
    "actionRow.update": "更新技能", "actionRow.updateTitle": "更新技能「{name}」",
    "actionRow.rollback": "回退技能", "actionRow.rollbackTitle": "回退技能「{name}」",
    "actionRow.running": "等待确认或执行中", "actionRow.succeeded": "已完成", "actionRow.cancelled": "已取消", "actionRow.failed": "操作失败",
    "queryEntry.title": "技能管理", "queryEntry.more": "还有 {count} 个未列出",
    "queryEntry.openLocal": "在技能管理中查看 {name}", "queryEntry.openEnterprise": "到「发现技能」查看 {name}",
    "queryEntry.openGit": "到「技能仓库」查看 {name}", "queryEntry.openTrash": "到「回收站」查看 {name}",
    "queryEntry.open": "打开技能管理",
    "queryEntry.hint": "点击上方技能或前往「技能管理」页面完成安装、启停、更新或卸载。",
    "queryEntry.manual": "可在设置中进入「技能管理」页面管理技能。",
  },
  en: {
    "queryRow.search": "Search skills", "queryRow.searchTitle": "Search skills “{name}”",
    "queryRow.detail": "Read skill", "queryRow.detailTitle": "Read skill “{name}”",
    "queryRow.preparing": "Preparing", "queryRow.running": "Searching", "queryRow.failed": "Query failed",
    "queryRow.found": "{count} skills found", "queryRow.foundNone": "No matching skills", "queryRow.more": "{count} more not shown",
    "queryRow.device": "Local skills", "queryRow.enterprise": "Enterprise library", "queryRow.git": "Skill repositories", "queryRow.trash": "Trash", "queryRow.scopeFailed": "{scope} could not be reached",
    "queryRow.hint": "The way back to Skills Manager is below the answer.",
    "actionRow.install": "Install skill", "actionRow.installTitle": "Install skill “{name}”",
    "actionRow.toggle": "Toggle skill", "actionRow.toggleTitle": "Toggle skill “{name}”",
    "actionRow.uninstall": "Uninstall skill", "actionRow.uninstallTitle": "Uninstall skill “{name}”",
    "actionRow.update": "Update skill", "actionRow.updateTitle": "Update skill “{name}”",
    "actionRow.rollback": "Rollback skill", "actionRow.rollbackTitle": "Rollback skill “{name}”",
    "actionRow.running": "Awaiting confirmation or running", "actionRow.succeeded": "Completed", "actionRow.cancelled": "Cancelled", "actionRow.failed": "Action failed",
    "queryEntry.title": "Skills Manager", "queryEntry.more": "{count} more not listed",
    "queryEntry.openLocal": "Open {name} in Skills Manager", "queryEntry.openEnterprise": "Open {name} in Discover skills",
    "queryEntry.openGit": "Open {name} in Skill repositories", "queryEntry.openTrash": "Open {name} in Trash",
    "queryEntry.open": "Open Skills Manager",
    "queryEntry.hint": "Click a skill above or open Skills Manager to install, toggle, update, or uninstall skills.",
    "queryEntry.manual": "Open Skills Manager under Settings to manage skills.",
  },
};

export const QUERY_ROW_STYLE_ID = "dssm-query-row-style";

export const queryRowCss = `
.dssm-qrow{box-sizing:border-box;min-width:0;margin:4px 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.dssm-qrow-line{display:flex;align-items:center;gap:8px;min-height:28px}
.dssm-qrow-toggle{display:flex;align-items:center;gap:8px;flex:1;min-width:0;padding:4px 0;border:0;background:none;color:inherit;font:inherit;text-align:left}
.dssm-qrow-toggle[data-expandable="true"]{cursor:pointer}
.dssm-qrow-toggle:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:2px;border-radius:4px}
.dssm-qrow-icon{display:inline-flex;flex:none;color:var(--dsw-alias-label-secondary)}
.dssm-qrow-title{flex:none;font-weight:500}
.dssm-qrow-summary{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}
.dssm-qrow[data-state="error"] .dssm-qrow-summary{color:var(--dsw-alias-state-error-primary)}
.dssm-qrow-body{display:flex;flex-direction:column;gap:6px;padding:2px 0 8px 24px}
.dssm-qrow-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px}
.dssm-qrow-item{display:flex;align-items:baseline;gap:6px;min-width:0}
.dssm-qrow-name{flex:none;font-weight:500}
.dssm-qrow-meta{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}
.dssm-qrow-item[data-state="disabled"] .dssm-qrow-name{color:var(--dsw-alias-label-secondary)}
.dssm-qrow-more,.dssm-qrow-description,.dssm-qrow-note,.dssm-qrow-hint{margin:0;color:var(--dsw-alias-label-secondary)}
.dssm-qrow-description{white-space:pre-wrap;word-break:break-word}
.dssm-qentry{box-sizing:border-box;display:flex;flex-direction:column;gap:6px;min-width:0;margin:8px 0 4px;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg,10px);font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.dssm-qentry-head{display:flex;align-items:center;gap:8px;min-width:0}
.dssm-qentry-icon{display:inline-flex;flex:none;color:var(--dsw-alias-label-secondary)}
.dssm-qentry-title{flex:1;min-width:0;font-weight:600}
.dssm-qentry-open{flex:none;margin-inline-start:8px}
.dssm-qentry-skills{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.dssm-qentry-skill{display:inline-flex;align-items:baseline;gap:6px;box-sizing:border-box;min-width:0;max-width:100%;margin:0;padding:2px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;corner-shape:round;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;text-align:left}
button.dssm-qentry-skill{cursor:pointer}
button.dssm-qentry-skill:hover{background:var(--dsw-alias-interactive-bg-hover)}
button.dssm-qentry-skill:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:1px}
.dssm-qentry-skill-name{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssm-qentry-skill-where{color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dssm-qentry-skill[data-state="disabled"] .dssm-qentry-skill-name{color:var(--dsw-alias-label-secondary)}
.dssm-qentry-more,.dssm-qentry-note,.dssm-qentry-hint{margin:0;color:var(--dsw-alias-label-secondary)}
.dssm-qentry-more{align-self:center}
`;

export function ensureQueryRowStyle(): () => void {
  if (typeof document === "undefined") return () => {};
  if (document.getElementById(QUERY_ROW_STYLE_ID) !== null) return () => {};
  const style = document.createElement("style");
  style.id = QUERY_ROW_STYLE_ID;
  style.textContent = queryRowCss;
  (document.head ?? document.documentElement).appendChild(style);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    style.remove?.();
  };
}

const plain = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const firstLine = (value: unknown) => text(value).split("\n")[0] ?? "";
const SUBJECT_MAX = 80;

/** 一次查询或操作结果里可供展示和定位的一个技能。 */
export interface QuerySkill {
  key: string;
  name: string;
  where: "local" | "enterprise" | "git" | "trash";
  label: string;
  source: string;
  scope: "user" | "project";
  workspace: string;
  version: string;
  state: "enabled" | "disabled" | null;
}

/** Host 投影的展示模型里与定位有关的字段；只读取已知字段，形状不符的条目跳过。 */
function skillsOf(meta: Record<string, unknown>): { skills: QuerySkill[]; failed: { scope: string; reason: string }[] } {
  const skills: QuerySkill[] = [];
  const failed: { scope: string; reason: string }[] = [];
  const of = (item: unknown): QuerySkill | null => {
    if (!plain(item) || typeof item.name !== "string" || !item.name) return null;
    const where: QuerySkill["where"] =
      item.where === "enterprise" ? "enterprise"
        : item.where === "git" ? "git"
          : item.where === "trash" ? "trash"
            : "local";
    const keyPart = where === "git" ? `${text(item.repoId)}:${text(item.path)}` : text(item.source);
    return {
      key: `${where}:${keyPart}:${item.name}`,
      name: item.name,
      where,
      label: where === "enterprise" ? "" : text(item.label),
      source: where === "local" ? text(item.source) : "",
      scope: item.scope === "project" ? "project" : "user",
      workspace: text(item.workspace),
      version: text(item.version),
      state: item.state === "enabled" || item.state === "disabled"
        ? item.state
        : typeof item.enabled === "boolean"
          ? (item.enabled ? "enabled" : "disabled")
          : null,
    };
  };
  if (meta.kind === "search") {
    for (const item of Array.isArray(meta.items) ? meta.items : []) {
      const skill = of(item);
      if (skill) skills.push(skill);
    }
    for (const entry of Array.isArray(meta.failed) ? meta.failed : []) {
      if (plain(entry) && (entry.scope === "local" || entry.scope === "enterprise" || entry.scope === "git") && !failed.some(item => item.scope === entry.scope)) {
        failed.push({ scope: entry.scope as string, reason: text(entry.reason) });
      }
    }
  } else if (meta.kind === "detail") {
    const skill = of(meta);
    if (skill) skills.push(skill);
  } else if (meta.kind === "action" && meta.status === "succeeded") {
    const skill = of(meta);
    if (skill) skills.push(skill);
  }
  return { skills, failed };
}

/**
 * 一轮里若干次查询结果合并出的技能清单：按技能去重，保持首次出现的顺序。
 * Host 对每次查询的投影最多带五个条目，`total` 取各次查询命中数与去重后技能数中的最大值，
 * 入口据此说明还有多少没有列出。
 */
export function mergeQuerySkills(results: readonly unknown[]): { skills: QuerySkill[]; failed: { scope: string; reason: string }[]; total: number } {
  const skills: QuerySkill[] = [];
  const failed: { scope: string; reason: string }[] = [];
  let total = 0;
  for (const result of results) {
    if (!plain(result) || !plain(result.meta)) continue;
    const merged = skillsOf(result.meta);
    for (const skill of merged.skills) if (!skills.some(item => item.key === skill.key)) skills.push(skill);
    for (const entry of merged.failed) if (!failed.some(item => item.scope === entry.scope)) failed.push(entry);
    if (result.meta.kind === "search" && typeof result.meta.total === "number" && result.meta.total > total) total = result.meta.total;
  }
  return { skills, failed, total: Math.max(total, skills.length) };
}

export type QueryRowPhase = "preparing" | "start" | "result";

export interface QueryRowItemView {
  key: string;
  name: string;
  detail: string;
  state: "enabled" | "disabled" | null;
}

/** 思考过程里的工具行只有只读摘要；回到技能管理的入口在回答下方。 */
export type QueryRowModel =
  | { state: "preparing" | "running"; title: string; status: string }
  | { state: "error"; title: string; status: string; detail: string }
  | { state: "ok"; title: string; summary: string; items: QueryRowItemView[]; more: number; notes: string[]; description: string };

function parsedArgsOf(block: Record<string, unknown>): Record<string, unknown> | null {
  const raw = (plain(block.call) ? text(block.call.argsRaw) : "") || text(block.argsRaw);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return plain(parsed) ? parsed : null;
  } catch (caught) {
    // 只吞参数文本不是合法 JSON 这一种情况；此时没有可显示的主题。
    if (!(caught instanceof SyntaxError)) throw caught;
    return null;
  }
}

/** 标题只从调用参数取 query 或 name；参数还没到齐或不是对象时标题不带主题。 */
function subjectOf(block: Record<string, unknown>): string {
  const parsed = parsedArgsOf(block);
  if (!parsed) return "";
  const value = parsed.query ?? parsed.name ?? parsed.path;
  return typeof value === "string" ? value.trim().slice(0, SUBJECT_MAX) : "";
}

/** 失败摘要只取结果正文的第一行；正文不是文本块时留空。 */
function failureText(block: Record<string, unknown>): string {
  for (const part of Array.isArray(block.content) ? block.content : []) {
    if (plain(part) && part.type === "text") return firstLine(part.text);
  }
  return "";
}

/**
 * 思考过程里工具行的唯一读取口：参数只取标题主题，结果只读 Host 投影的展示模型（meta），
 * 不解析模型侧的返回文本。投影缺失或形状不符时按失败展示。
 */
export function queryRowModel(toolName: string, phase: QueryRowPhase, block: unknown, t: Translate): QueryRowModel {
  const record = plain(block) ? block : {};
  const subject = subjectOf(record);
  if (ACTION_ROW_TOOL_NAMES.includes(toolName)) {
    const isRollback =
      toolName === "skills_update" &&
      ((plain(record.meta) && record.meta.action === "rollback") || parsedArgsOf(record)?.action === "rollback");
    const [keyBase, titleKey] =
      toolName === "skills_install" ? ["actionRow.install", "actionRow.installTitle"]
        : toolName === "skills_uninstall" ? ["actionRow.uninstall", "actionRow.uninstallTitle"]
          : isRollback ? ["actionRow.rollback", "actionRow.rollbackTitle"]
            : toolName === "skills_update" ? ["actionRow.update", "actionRow.updateTitle"]
              : ["actionRow.toggle", "actionRow.toggleTitle"];
    const title = subject ? t(titleKey, { name: subject }) : t(keyBase);
    if (phase !== "result") {
      return { state: phase === "preparing" ? "preparing" : "running", title, status: t(phase === "preparing" ? "queryRow.preparing" : "actionRow.running") };
    }
    const meta = record.meta;
    if (!plain(meta) || meta.kind !== "action") {
      return { state: "error", title, status: t("actionRow.failed"), detail: record.isError === true ? failureText(record) : "" };
    }
    const displayName = text(meta.name) || subject;
    const resolvedTitle = displayName ? t(titleKey, { name: displayName }) : title;
    if (meta.status === "failed") {
      return { state: "error", title: resolvedTitle, status: t("actionRow.failed"), detail: text(meta.detail) || text(meta.reason) };
    }
    if (meta.status === "cancelled") {
      return { state: "ok", title: resolvedTitle, summary: t("actionRow.cancelled"), items: [], more: 0, notes: [], description: text(meta.detail) };
    }
    return { state: "ok", title: resolvedTitle, summary: text(meta.detail) || t("actionRow.succeeded"), items: [], more: 0, notes: [], description: "" };
  }
  const parsedArgs = parsedArgsOf(record);
  const isDetailMode =
    toolName === "skills_detail"
    || parsedArgs?.mode === "detail"
    || (parsedArgs?.mode !== "search" && plain(record.meta) && record.meta.kind === "detail");
  const search = !isDetailMode;
  const title = subject
    ? t(search ? "queryRow.searchTitle" : "queryRow.detailTitle", { name: subject })
    : t(search ? "queryRow.search" : "queryRow.detail");
  if (phase !== "result") {
    return { state: phase === "preparing" ? "preparing" : "running", title, status: t(phase === "preparing" ? "queryRow.preparing" : "queryRow.running") };
  }
  const meta = record.meta;
  if (!plain(meta)) return { state: "error", title, status: t("queryRow.failed"), detail: record.isError === true ? failureText(record) : "" };
  // Host 对失败结果的投影：原因以投影为准，不读模型侧文本。
  if (meta.kind === "failure") return { state: "error", title, status: t("queryRow.failed"), detail: text(meta.detail) || text(meta.reason) };
  const merged = skillsOf(meta);
  if ((search ? meta.kind !== "search" : meta.kind !== "detail") || (!search && !merged.skills.length)) {
    return { state: "error", title, status: t("queryRow.failed"), detail: failureText(record) };
  }
  const stateLabel = (state: unknown) => (state === "enabled" ? t("status.enabled") : state === "disabled" ? t("status.disabled") : "");
  const scopeLabel = (scope: string) => scope === "enterprise" ? t("queryRow.enterprise") : scope === "git" ? t("queryRow.git") : t("queryRow.device");
  const detail = (skill: QuerySkill) => [
    skill.where === "enterprise" ? t("queryRow.enterprise") : skill.where === "git" ? [t("queryRow.git"), skill.label].filter(Boolean).join(" · ") : skill.label,
    skill.version,
    stateLabel(skill.state),
  ].filter(Boolean).join(" · ");
  if (search) {
    const total = typeof meta.total === "number" && meta.total >= merged.skills.length ? meta.total : merged.skills.length;
    return {
      state: "ok",
      title,
      summary: total > 0 ? t("queryRow.found", { count: total }) : t("queryRow.foundNone"),
      items: merged.skills.map(skill => ({ key: skill.key, name: skill.name, detail: detail(skill), state: skill.state })),
      more: total - merged.skills.length,
      notes: merged.failed.map(entry => t("queryRow.scopeFailed", { scope: scopeLabel(entry.scope) })),
      description: "",
    };
  }
  const skill = merged.skills[0];
  return {
    state: "ok",
    title,
    summary: detail(skill),
    items: [],
    more: 0,
    notes: [],
    description: text(meta.description),
  };
}

const ICON = h("svg", { viewBox: "0 0 16 16", width: 14, height: 14, fill: "none", stroke: "currentColor", strokeWidth: 1.5, "aria-hidden": "true" },
  h("circle", { cx: 7, cy: 7, r: 4 }), h("path", { d: "M10 10l3.5 3.5", strokeLinecap: "round" }));

export interface QueryToolRowProps {
  toolName: string;
  phase: QueryRowPhase;
  block?: unknown;
  t: Translate;
}

export function QueryToolRow(props: QueryToolRowProps) {
  ensureQueryRowStyle();
  const model = queryRowModel(props.toolName, props.phase, props.block, props.t);
  const [expanded, setExpanded] = React.useState(false);
  const expandable = model.state === "ok" && (model.items.length > 0 || model.more > 0 || model.notes.length > 0 || model.description !== "");
  const summary = model.state === "ok" ? model.summary : model.status;
  const toggleFromKeyboard = (event: React.KeyboardEvent) => {
    if (!expandable || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    setExpanded(value => !value);
  };
  return h("div", { className: "dssm-qrow", "data-tool": props.toolName, "data-state": model.state },
    h("div", { className: "dssm-qrow-line" },
      h("div", {
        className: "dssm-qrow-toggle",
        "data-expandable": expandable,
        ...(expandable ? { role: "button", tabIndex: 0, "aria-expanded": expanded, onClick: () => setExpanded(value => !value), onKeyDown: toggleFromKeyboard } : {}),
      },
        h("span", { className: "dssm-qrow-icon" }, ICON),
        h("span", { className: "dssm-qrow-title" }, model.title),
        h("span", { className: "dssm-qrow-summary" }, model.state === "error" && !summary ? "" : summary))),
    model.state === "error" && model.detail ? h("p", { className: "dssm-qrow-note", role: "status" }, model.detail) : null,
    expanded && model.state === "ok" ? h("div", { className: "dssm-qrow-body" },
      model.items.length ? h("ul", { className: "dssm-qrow-list" }, model.items.map(item =>
        h("li", { key: item.key, className: "dssm-qrow-item", "data-state": item.state ?? undefined },
          h("span", { className: "dssm-qrow-name" }, item.name),
          h("span", { className: "dssm-qrow-meta" }, item.detail)))) : null,
      model.more > 0 ? h("p", { className: "dssm-qrow-more" }, props.t("queryRow.more", { count: model.more })) : null,
      model.description ? h("p", { className: "dssm-qrow-description" }, model.description) : null,
      model.notes.map((note, index) => h("p", { key: index, className: "dssm-qrow-note", role: "status" }, note)),
      h("p", { className: "dssm-qrow-hint" }, props.t("queryRow.hint")),
    ) : null);
}

/* ───────────── 回答下方的入口 ───────────── */

/** 一轮里落盘的一次查询结果。 */
export interface QueryTurnResult {
  callId: string;
  tool: string;
  args: unknown;
  meta: unknown;
  isError: boolean;
}

interface QueryTurnState {
  turn: number;
  calls: Map<string, { name: string; args: unknown }>;
  results: QueryTurnResult[];
}

/** 宿主会话事件里本模块读取的部分；标准与紧凑历史事件同形。 */
export interface QueryTurnEvent {
  type: string;
  data?: Record<string, unknown>;
}
interface QueryTurnMatch { event: QueryTurnEvent; role: "start" | "update" }
interface QueryTurnContext { state?: QueryTurnState }
/** 宿主为某一轮或某一步登记的业务值。 */
interface LocationData { kind: "turn" | "step"; turn: number; step?: number; key: string; value: unknown }
/** Host 挂在某一轮上的只读读取口。 */
export interface QueryTurnLocation {
  data?: { get(key: string): unknown };
}

const eventData = (event: QueryTurnEvent) => (plain(event?.data) ? event.data : {});
const isQueryTool = (name: unknown): boolean => CHAT_ROW_TOOL_NAMES.includes(text(name));

function applyQueryEvent(state: QueryTurnState, event: QueryTurnEvent): QueryTurnState {
  const data = eventData(event);
  if (event.type === "tool/call") {
    if (!isQueryTool(data.name) || typeof data.callId !== "string") return state;
    let args: unknown;
    try {
      args = JSON.parse(text(data.arguments));
    } catch (caught) {
      // 参数文本不是合法 JSON 时只记下调用名，结果仍可展示。
      if (!(caught instanceof SyntaxError)) throw caught;
      args = undefined;
    }
    const calls = new Map(state.calls);
    calls.set(data.callId, { name: data.name as string, args });
    return { ...state, calls };
  }
  if (event.type !== "tool/result") return state;
  const callId = plain(data.message) && plain(data.message.source) ? text(data.message.source.callId) : "";
  const call = callId ? state.calls.get(callId) : undefined;
  if (!call) return state;
  return { ...state, results: [...state.results, { callId, tool: call.name, args: call.args, meta: data.meta, isError: plain(data.message) && data.message.isError === true }] };
}

/**
 * 宿主会话引擎的节点定义：在每一轮里累计两个查询工具的调用与结果，并把结果挂到该轮上，
 * 供回答下方的入口读取。它不发布任何视图节点；轮次归属由宿主的会话索引决定。
 */
export const queryTurnDefinition = {
  kind: QUERY_TURN_KEY,
  match(event: QueryTurnEvent): { id: string; role: "start" | "update" } | null {
    const data = eventData(event);
    if (typeof data.turn !== "number" || !Number.isFinite(data.turn)) return null;
    if (event?.type === "tool/call" && isQueryTool(data.name)) return { id: String(data.turn), role: "start" };
    // 结果事件不带工具名，只能先接下再按调用号核对；不是本插件的调用时原样返回状态。
    if (event?.type === "tool/result") return { id: String(data.turn), role: "start" };
    return null;
  },
  start(_context: QueryTurnContext, match: QueryTurnMatch): QueryTurnState {
    return applyQueryEvent({ turn: Number(eventData(match.event).turn), calls: new Map(), results: [] }, match.event);
  },
  update(context: QueryTurnContext & { state: QueryTurnState }, match: QueryTurnMatch): QueryTurnState {
    return applyQueryEvent(context.state, match.event);
  },
  buildLocationData(context: QueryTurnContext, scope: "step" | "turn", previous: LocationData | null): LocationData | null {
    if (scope !== "turn" || !context.state || !context.state.results.length) return null;
    const value = { results: context.state.results };
    if (previous?.kind === "turn" && previous.turn === context.state.turn && previous.key === QUERY_TURN_KEY && plain(previous.value) && previous.value.results === value.results) return previous;
    return { kind: "turn", turn: context.state.turn, key: QUERY_TURN_KEY, value };
  },
};

/** 一轮的回答下方入口要显示的内容；没有可定位或可提及的技能时返回 null。 */
export interface QueryTurnEntryModel {
  skills: QuerySkill[];
  failed: { scope: string; reason: string }[];
  /** 本轮命中总数；不少于 `skills.length`。 */
  total: number;
}

/** 入口的唯一读取口：只读宿主挂在该轮上的查询结果，不回看思考过程里的行。 */
export function queryTurnModel(turn: QueryTurnLocation | undefined): QueryTurnEntryModel | null {
  const data = turn?.data?.get(QUERY_TURN_KEY);
  if (!plain(data) || !Array.isArray(data.results)) return null;
  const merged = mergeQuerySkills(data.results);
  return merged.skills.length || merged.failed.length ? merged : null;
}

/** 入口发起的定位或打开请求：技能对应定位目标，「打开技能管理」对应只打开面板。 */
export type ManagerNavigationOpen = (target: ManagerNavigationTarget) => void;

export interface QueryTurnEntryProps {
  turn?: QueryTurnLocation;
  seq?: number;
  t: Translate;
  /** 技能管理面板当前能否打开；不能时技能只显示为标签，不放通用入口。 */
  canOpen?: boolean;
  /** 动态读取面板可用性；与 subscribeCanOpen 配合，异步就绪或切换入口位置后自动刷新。 */
  getCanOpen?: () => boolean;
  subscribeCanOpen?: (listener: () => void) => () => void;
  openManager?: ManagerNavigationOpen;
  /** 宿主按钮原语，只用于「打开技能管理」；缺省时退回原生按钮。 */
  Button?: React.ComponentType<React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }>;
}
type RowButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string };

function NativeButton(props: RowButtonProps) {
  const { variant: _variant, size: _size, ...rest } = props;
  return h("button", { type: "button", ...rest });
}

const LISTED_SKILLS = 5;

/**
 * 回答下方、操作栏之前的入口。技能本身就是可点的胶囊（名称加来源），点它定位到该技能；
 * 「打开技能管理」只打开面板并清掉之前的查询条件。技能横向排列、自动换行，最多列五个并标出未列出数量，
 * 所以技能再多，卡片的高度也有上限。没有可显示的内容时返回 null。
 */
export function QueryTurnEntry(props: QueryTurnEntryProps) {
  ensureQueryRowStyle();
  const readCanOpen = () => (typeof props.getCanOpen === "function" ? props.getCanOpen() === true : props.canOpen === true);
  const currentCanOpen = readCanOpen();
  const [, setAvailabilityTick] = React.useState(0);
  const lastCanOpen = React.useRef(currentCanOpen);
  lastCanOpen.current = currentCanOpen;
  const readCanOpenRef = React.useRef(readCanOpen);
  readCanOpenRef.current = readCanOpen;
  React.useEffect(() => {
    if (typeof props.subscribeCanOpen !== "function") return;
    const sync = () => {
      const next = readCanOpenRef.current();
      if (next !== lastCanOpen.current) {
        lastCanOpen.current = next;
        setAvailabilityTick(value => value + 1);
      }
    };
    sync();
    return props.subscribeCanOpen(sync);
  }, [props.subscribeCanOpen]);
  const model = queryTurnModel(props.turn);
  if (!model) return null;
  const t = props.t;
  const Button = props.Button ?? NativeButton;
  const canOpen = currentCanOpen && typeof props.openManager === "function";
  const open = props.openManager ?? (() => {});
  const targetOf = (skill: QuerySkill): ManagerNavigationTarget =>
    skill.where === "enterprise"
      ? { tab: "enterprise", name: skill.name }
      : skill.where === "git"
        ? { tab: "git", name: skill.name }
        : skill.where === "trash"
          ? { tab: "trash", name: skill.name }
          : { tab: "local", name: skill.name, ...(skill.scope === "project" && skill.workspace ? { scope: "project" as const, workspace: skill.workspace } : {}), ...(skill.source ? { source: skill.source } : {}) };
  const shown = model.skills.slice(0, LISTED_SKILLS);
  const skillNode = (skill: QuerySkill) => {
    const where =
      skill.where === "enterprise"
        ? [t("queryRow.enterprise"), skill.version].filter(Boolean).join(" · ")
        : skill.where === "git"
          ? [t("queryRow.git"), skill.label].filter(Boolean).join(" · ")
          : skill.where === "trash"
            ? t("queryRow.trash")
            : skill.label;
    const labelKey =
      skill.where === "enterprise"
        ? "queryEntry.openEnterprise"
        : skill.where === "git"
          ? "queryEntry.openGit"
          : skill.where === "trash"
            ? "queryEntry.openTrash"
            : "queryEntry.openLocal";
    const label = t(labelKey, { name: skill.name });
    const identity = { key: skill.key, className: "dssm-qentry-skill", "data-where": skill.where, "data-state": skill.state ?? undefined };
    const content = [h("span", { key: "name", className: "dssm-qentry-skill-name" }, skill.name), h("span", { key: "where", className: "dssm-qentry-skill-where" }, where)];
    // 面板打不开时技能只作为标签显示，不放一个点了没反应的按钮。
    return canOpen
      ? h("button", { ...identity, type: "button", title: label, "aria-label": label, onClick: () => open(targetOf(skill)) }, content)
      : h("span", identity, content);
  };
  return h("div", { className: "dssm-qentry", role: "group", "aria-label": t("queryEntry.title"), "data-skills": model.skills.length },
    h("div", { className: "dssm-qentry-head" },
      h("span", { className: "dssm-qentry-icon" }, ICON),
      h("span", { className: "dssm-qentry-title" }, t("queryEntry.title")),
      canOpen ? h("span", { className: "dssm-qentry-open" }, h(Button, { variant: "ghost", size: "sm", onClick: () => open({ tab: "panel" }) }, t("queryEntry.open"))) : null),
    shown.length ? h("div", { className: "dssm-qentry-skills" }, [
      ...shown.map(skillNode),
      model.total > shown.length ? h("span", { key: "more", className: "dssm-qentry-more" }, t("queryEntry.more", { count: model.total - shown.length })) : null,
    ]) : null,
    model.failed.map(entry => h("p", { key: entry.scope, className: "dssm-qentry-note", role: "status" },
      t("queryRow.scopeFailed", { scope: entry.scope === "enterprise" ? t("queryRow.enterprise") : entry.scope === "git" ? t("queryRow.git") : t("queryRow.device") }))),
    h("p", { className: "dssm-qentry-hint" }, t(canOpen ? "queryEntry.hint" : "queryEntry.manual")));
}

export interface SetupQueryToolViewsOptions {
  ns: string;
  /** 登记定位或「只打开面板」的请求，并打开技能管理面板。 */
  openManager?: ManagerNavigationOpen;
  /** 技能管理面板当前能否打开；false 时不放入口按钮。 */
  canOpenManager?: () => boolean;
  /** 面板可用性变化通知；提供时回答下方入口自动重渲染，不依赖父组件刷新。 */
  subscribeCanOpenManager?: (listener: () => void) => () => void;
  Button?: React.ComponentType<RowButtonProps>;
  toolNames?: readonly string[];
}

/**
 * 对话查询在会话里的两处呈现：思考过程里的只读工具行，以及回答下方带入口的卡片。
 * 宿主声明相应槽位后各注册一次；返回的函数撤销全部注册。
 */
export function setupQueryToolViews(ctx: ClientContext, options: SetupQueryToolViewsOptions): () => void {
  const disposers: Array<() => void> = [ensureQueryRowStyle()];
  let released = false;
  const release = () => {
    released = true;
    for (const dispose of disposers.splice(0)) {
      try {
        dispose();
      } catch (caught) {
        // 撤销阶段只记录：宿主可能已随槽位声明一并清空条目，残留句柄失效不应阻断其余清理。
        console.warn("skills-manager: query view disposal failed:", caught instanceof Error ? caught.name : "unknown");
      }
    }
  };
  if (typeof ctx.slots?.inject !== "function" || typeof ctx.slots?.register !== "function") return release;
  const t = ctx.locale.bind(options.ns);
  const track = (register: () => unknown) => {
    try {
      const unregister = register();
      const rawDispose: () => void = typeof unregister === "function" ? (unregister as () => void) : () => {};
      let disposed = false;
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        rawDispose();
      };
      if (released) dispose();
      else disposers.push(dispose);
      return dispose;
    } catch (caught) {
      // 宿主拒绝这一条注册（例如同名行已存在）时保留其余呈现，原因进控制台。
      console.warn("skills-manager: register query view failed:", caught instanceof Error ? caught.message : String(caught));
      return undefined;
    }
  };
  for (const toolName of options.toolNames ?? CHAT_ROW_TOOL_NAMES) {
    ctx.slots.inject("tool.call.toolview", () => {
      if (released) return undefined;
      return track(() => ctx.slots.register({ name: "tool.call.toolview", key: toolName, locale: options.ns }, (ownerProps?: Record<string, unknown>) =>
        h(QueryToolRow, { toolName, ...(ownerProps ?? {}), t } as QueryToolRowProps)));
    });
  }
  // 每一轮的查询结果由宿主会话引擎累计并挂到该轮上；服务缺席时没有回答下方的入口，工具行不受影响。
  if (typeof ctx.inject === "function") {
    ctx.inject(["uiConversation"], scoped => {
      const events = scoped.uiConversation?.events;
      if (released || !events || typeof events.register !== "function") return;
      const register = () => track(() => events.register(queryTurnDefinition));
      if (typeof scoped.effect === "function") scoped.effect(register, "skills-manager: query turn definition");
      else register();
    });
  }
  ctx.slots.inject("conversation.chat.turnTail", () => {
    if (released) return undefined;
    return track(() => ctx.slots.register({ name: "conversation.chat.turnTail", id: QUERY_TURN_KEY, order: 30, locale: options.ns }, (ownerProps?: Record<string, unknown>) =>
      h(QueryTurnEntry, {
        ...(ownerProps ?? {}),
        t,
        canOpen: options.canOpenManager?.() === true,
        ...(options.canOpenManager ? { getCanOpen: options.canOpenManager } : {}),
        ...(options.subscribeCanOpenManager ? { subscribeCanOpen: options.subscribeCanOpenManager } : {}),
        openManager: options.openManager,
        ...(options.Button ? { Button: options.Button } : {}),
      } as QueryTurnEntryProps)));
  });
  return release;
}
