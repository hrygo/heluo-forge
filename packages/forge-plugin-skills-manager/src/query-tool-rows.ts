import * as React from "react";
import type { ClientContext, Translate } from "./client-types.js";
import type { ManagerNavigationTarget } from "./manager-navigation.js";

const h = React.createElement;

/** 与 Host 侧 QUERY_TOOL_NAMES 一致；用例核对两处不漂移。 */
export const QUERY_ROW_TOOL_NAMES: readonly string[] = ["skills_search", "skills_detail"];
/** 与 Host 侧 ACTION_TOOL_NAMES 一致；带确认卡片的对话写操作工具。 */
export const ACTION_ROW_TOOL_NAMES: readonly string[] = ["skills_install", "skills_toggle", "skills_uninstall", "skills_update"];
export const CHAT_ROW_TOOL_NAMES: readonly string[] = [...QUERY_ROW_TOOL_NAMES, ...ACTION_ROW_TOOL_NAMES];

/** 会话节点定义的种类名、挂在每一轮上的结果键，以及回答下方入口的条目 id。 */
export const QUERY_TURN_KEY = "skills-manager-query";
/** 对话内企业技能升级确认卡的问题 ID；与 action-tools.ts 保持一致。 */
export const UPGRADE_CONFIRM_QUESTION_ID = "skills-manager-upgrade-enterprise";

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
    "queryEntry.hint": "可在对话中确认执行安装、启停、更新或卸载，也可点击上方入口前往技能管理页面。",
    "queryEntry.manual": "可在对话中确认执行技能操作，或从设置进入「技能管理」页面管理。",
    "upgradeConfirm.header": "升级企业技能确认",
    "upgradeConfirm.viewDiff": "查看版本差异",
    "upgradeConfirm.hideDiff": "收起版本差异",
    "upgradeConfirm.diffRegion": "版本差异对比",
    "upgradeConfirm.filesTitle": "涉及资源文件",
    "upgradeConfirm.recommended": "推荐",
    "upgradeConfirm.submit": "确认",
    "upgradeConfirm.cancel": "取消",
    "upgradeConfirm.submitting": "提交中…",
    "upgradeConfirm.close": "关闭",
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
    "queryEntry.hint": "You can confirm install, toggle, update or uninstall actions in chat, or open Skills Manager above.",
    "queryEntry.manual": "Confirm skill actions in chat or open Skills Manager under Settings.",
    "upgradeConfirm.header": "Confirm enterprise skill upgrade",
    "upgradeConfirm.viewDiff": "View version diff",
    "upgradeConfirm.hideDiff": "Hide version diff",
    "upgradeConfirm.diffRegion": "Version diff",
    "upgradeConfirm.filesTitle": "Changed resource files",
    "upgradeConfirm.recommended": "Recommended",
    "upgradeConfirm.submit": "Confirm",
    "upgradeConfirm.cancel": "Cancel",
    "upgradeConfirm.submitting": "Submitting…",
    "upgradeConfirm.close": "Close",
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
.dssm-qentry-skill{display:inline-flex;align-items:baseline;gap:6px;box-sizing:border-box;min-width:0;max-width:100%;margin:0;padding:2px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;text-align:left}
button.dssm-qentry-skill{cursor:pointer}
button.dssm-qentry-skill:hover{background:var(--dsw-alias-interactive-bg-hover)}
button.dssm-qentry-skill:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:1px}
.dssm-qentry-skill-name{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssm-qentry-skill-where{color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dssm-qentry-skill[data-state="disabled"] .dssm-qentry-skill-name{color:var(--dsw-alias-label-secondary)}
.dssm-qentry-more,.dssm-qentry-note,.dssm-qentry-hint{margin:0;color:var(--dsw-alias-label-secondary)}
.dssm-qentry-more{align-self:center}
.dssm-qup-frame{padding:6px calc(var(--dsh-composer-side-clearance,0px) + 16px) 10px;display:flex;justify-content:center;box-sizing:border-box}
.dssm-qup-card{width:100%;max-width:var(--dsh-chat-content-width,768px);max-height:min(74vh,640px);border-radius:var(--dsw-radius-xl,16px);background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-2));box-shadow:var(--dsw-elevation-panel,0 4px 20px color-mix(in srgb,var(--dsw-alias-label-primary) 10%,transparent));border:0.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box}
.dssm-qup-card *{box-sizing:border-box}
.dssm-qup-head{flex-shrink:0;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:16px 18px 10px 22px;border-bottom:0.5px solid var(--dsw-alias-border-l1)}
.dssm-qup-head-copy{flex:1;min-width:0}
.dssm-qup-eyebrow{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);margin:0 0 4px}
.dssm-qup-title{margin:0;font-size:15px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary);word-break:break-word}
.dssm-qup-head-actions{flex-shrink:0;display:flex;align-items:center;gap:6px}
.dssm-qup-close{width:26px;height:26px;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:16px;line-height:1}
.dssm-qup-close:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dssm-qup-close:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dssm-qup-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:12px 22px 8px;display:flex;flex-direction:column;gap:10px}
.dssm-qup-meta{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dssm-qup-meta-label{font-weight:600;color:var(--dsw-alias-label-primary)}
.dssm-qup-notice{padding:8px 10px;border-radius:var(--dsw-radius-sm,8px);border:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dssm-qup-notice.is-warning{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 10%,transparent);color:var(--dsw-alias-state-warn-primary)}
.dssm-qup-notice.is-error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);color:var(--dsw-alias-state-error-primary)}
.dssm-qup-diff-panel{display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:var(--dsw-radius-md,10px);border:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.dssm-qup-diff-box{max-height:240px;overflow:auto;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-2);font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Consolas,Menlo,monospace);font-size:12px;line-height:18px}
.dssm-qup-diff-line{display:flex;gap:8px;padding:1px 10px;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary)}
.dssm-qup-diff-line.is-hunk{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);color:var(--dsw-alias-label-secondary);font-weight:500;padding:3px 10px}
.dssm-qup-diff-line.is-added{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);color:var(--dsw-alias-label-primary)}
.dssm-qup-diff-line.is-removed{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-label-primary)}
.dssm-qup-diff-files{display:flex;flex-direction:column;gap:3px;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Consolas,Menlo,monospace);font-size:12px;line-height:18px}
.dssm-qup-diff-files-title{font-family:inherit;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dssm-qup-diff-file{color:var(--dsw-alias-label-secondary);padding:1px 6px;border-radius:var(--dsw-radius-xs,4px)}
.dssm-qup-diff-file.is-added{color:var(--dsw-alias-state-success-primary)}
.dssm-qup-diff-file.is-removed{color:var(--dsw-alias-state-error-primary)}
.dssm-qup-diff-file.is-modified{color:var(--dsw-alias-state-warn-primary)}
.dssm-qup-diff-note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dssm-qup-options{display:flex;flex-direction:column;gap:4px}
.dssm-qup-option{width:100%;display:flex;align-items:flex-start;gap:10px;padding:9px 12px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,10px);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background-color 120ms ease,border-color 120ms ease}
.dssm-qup-option:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dssm-qup-option.is-selected{border-color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,transparent)}
.dssm-qup-option:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dssm-qup-option:disabled{opacity:0.6;cursor:default}
.dssm-qup-radio{flex-shrink:0;width:15px;height:15px;margin-top:3px;border-radius:999px;border:1.5px solid var(--dsw-alias-border-l3);display:inline-flex;align-items:center;justify-content:center}
.dssm-qup-option.is-selected .dssm-qup-radio{border-color:var(--dsw-alias-brand-primary)}
.dssm-qup-radio-dot{width:7px;height:7px;border-radius:999px;background:var(--dsw-alias-brand-primary)}
.dssm-qup-option-copy{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dssm-qup-option-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dssm-qup-option-label{font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}
.dssm-qup-rec-badge{font-size:11px;line-height:16px;padding:0 6px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent);color:var(--dsw-alias-brand-primary);font-weight:500}
.dssm-qup-option-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dssm-qup-footer{flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 18px 12px 22px;border-top:0.5px solid var(--dsw-alias-border-l1)}
.dssm-qup-footer-error{flex:1;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.dssm-qup-footer-actions{flex-shrink:0;display:flex;align-items:center;gap:8px;margin-left:auto}
`;

export function ensureQueryRowStyle(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(QUERY_ROW_STYLE_ID) !== null) return;
  const style = document.createElement("style");
  style.id = QUERY_ROW_STYLE_ID;
  style.textContent = queryRowCss;
  (document.head ?? document.documentElement).appendChild(style);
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
  const search = toolName !== "skills_detail";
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

export interface UpgradeConfirmOption {
  label: string;
  description?: string;
}

export interface UpgradeConfirmQuestion {
  id: string;
  header?: string;
  question: string;
  detail?: string;
  options?: readonly UpgradeConfirmOption[];
}

export interface UpgradeConfirmPending {
  kind: string;
  key?: string;
  questions: readonly UpgradeConfirmQuestion[];
  answer: (payload: { answers: { id: string; selected: string[] }[] }) => Promise<unknown>;
  dismiss?: () => Promise<unknown>;
}

export interface UpgradeConfirmMatch {
  pending: UpgradeConfirmPending;
  item: UpgradeConfirmQuestion;
}

export interface ParsedUpgradeDiffLine {
  kind: "hunk" | "added" | "removed" | "context";
  text: string;
}

export interface ParsedUpgradeFileChange {
  kind: "added" | "modified" | "removed";
  path: string;
}

export interface ParsedUpgradeDetail {
  meta: { label: string; value: string }[];
  warning: string | null;
  warningIsLocalModified: boolean;
  diffLines: ParsedUpgradeDiffLine[];
  diffNotices: string[];
  fileChanges: ParsedUpgradeFileChange[];
  hasDiffSection: boolean;
}

const RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
const UPGRADE_DIFF_MARKER = "\n\n### 版本差异\n\n";

function stripInlineMarkdown(raw: string): string {
  return raw.replace(/`([^`]+)`/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").trim();
}

export function parseRecommendedOptionLabel(label: string): { text: string; recommended: boolean } {
  if (!RECOMMENDED_SUFFIX.test(label)) return { text: label, recommended: false };
  return { text: label.replace(RECOMMENDED_SUFFIX, ""), recommended: true };
}

/** 解析 skills_update（enterprise）生成的结构化 Markdown 详情，拆分摘要与可折叠版本差异。 */
export function parseUpgradeConfirmDetail(detail: string | undefined): ParsedUpgradeDetail {
  const result: ParsedUpgradeDetail = {
    meta: [],
    warning: null,
    warningIsLocalModified: false,
    diffLines: [],
    diffNotices: [],
    fileChanges: [],
    hasDiffSection: false,
  };
  if (typeof detail !== "string" || !detail.trim()) return result;

  const markerIdx = detail.indexOf(UPGRADE_DIFF_MARKER);
  const summaryPart = markerIdx === -1 ? detail : detail.slice(0, markerIdx);
  const diffPart = markerIdx === -1 ? "" : detail.slice(markerIdx + UPGRADE_DIFF_MARKER.length);
  result.hasDiffSection = markerIdx !== -1;

  for (const rawLine of summaryPart.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("> ")) {
      const cleaned = stripInlineMarkdown(line.slice(2));
      result.warning = cleaned;
      if (cleaned.includes("本地修改")) result.warningIsLocalModified = true;
      continue;
    }
    const bullet = /^-\s+\*\*([^*]+)\*\*[：:]\s*(.+)$/.exec(line);
    if (bullet) {
      result.meta.push({ label: bullet[1].trim(), value: stripInlineMarkdown(bullet[2]) });
    } else if (line.startsWith("- ")) {
      result.meta.push({ label: "", value: stripInlineMarkdown(line.slice(2)) });
    }
  }

  if (diffPart) {
    let inDiffFence: string | null = null;
    for (const rawLine of diffPart.split("\n")) {
      const trimmed = rawLine.trim();
      if (inDiffFence !== null) {
        if (trimmed === inDiffFence) {
          inDiffFence = null;
        } else if (rawLine.startsWith("@@")) {
          result.diffLines.push({ kind: "hunk", text: rawLine });
        } else if (rawLine.startsWith("+")) {
          result.diffLines.push({ kind: "added", text: rawLine });
        } else if (rawLine.startsWith("-")) {
          result.diffLines.push({ kind: "removed", text: rawLine });
        } else {
          result.diffLines.push({ kind: "context", text: rawLine });
        }
        continue;
      }
      const fenceMatch = /^(`{3,})diff\s*$/.exec(trimmed);
      if (fenceMatch) {
        inDiffFence = fenceMatch[1];
        continue;
      }
      if (!trimmed || /^\*\*涉及资源文件\*\*[：:]?$/.test(trimmed)) continue;
      const fileMatch = /^-\s+`([+~-])\s+(.+)`$/.exec(trimmed);
      if (fileMatch) {
        result.fileChanges.push({
          kind: fileMatch[1] === "+" ? "added" : fileMatch[1] === "-" ? "removed" : "modified",
          path: fileMatch[2],
        });
        continue;
      }
      result.diffNotices.push(stripInlineMarkdown(trimmed.replace(/^-\s+/, "")));
    }
  }
  return result;
}

/** 仅匹配对话内企业技能升级确认问题，其余问题一律返回 null 交由宿主默认卡片呈现。 */
export function selectEnterpriseUpgradeQuestion(pending: unknown): UpgradeConfirmMatch | null {
  if (!plain(pending) || pending.kind !== "question") return null;
  if (!Array.isArray(pending.questions) || pending.questions.length !== 1) return null;
  if (typeof pending.answer !== "function") return null;
  const item = pending.questions[0];
  if (!plain(item) || item.id !== UPGRADE_CONFIRM_QUESTION_ID || typeof item.question !== "string") return null;
  return {
    pending: pending as unknown as UpgradeConfirmPending,
    item: item as unknown as UpgradeConfirmQuestion,
  };
}

export interface EnterpriseUpgradeConfirmCardProps {
  matched: UpgradeConfirmMatch;
  t: Translate;
  Button?: React.ComponentType<RowButtonProps>;
}

/** 对话内企业技能升级确认卡片：「查看版本差异」作为独立按钮，选项区只放升级决策。 */
export function EnterpriseUpgradeConfirmCard({ matched, t, Button = NativeButton }: EnterpriseUpgradeConfirmCardProps) {
  const { pending, item } = matched;
  const allOptions = Array.isArray(item.options) ? item.options : [];
  const cancelOption = allOptions.find(opt => opt.label === "取消" || opt.label.toLowerCase() === "cancel");
  const decisionOptions = cancelOption ? allOptions.filter(opt => opt !== cancelOption) : allOptions;
  const options = decisionOptions.length > 0 ? decisionOptions : allOptions;
  const defaultSelected = options[0]?.label ?? "";
  const [selected, setSelected] = React.useState(defaultSelected);
  const [diffOpen, setDiffOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [errorText, setErrorText] = React.useState<string | null>(null);
  const cardKey = pending.key ?? item.id;

  React.useEffect(() => {
    setSelected(defaultSelected);
    setDiffOpen(false);
    setBusy(false);
    setErrorText(null);
  }, [cardKey, defaultSelected]);

  const parsed = React.useMemo(() => parseUpgradeConfirmDetail(item.detail), [item.detail]);
  const hasDiffContent = parsed.hasDiffSection || parsed.diffLines.length > 0 || parsed.fileChanges.length > 0 || parsed.diffNotices.length > 0;

  const submitAnswer = (label: string) => {
    if (busy || !label) return;
    setBusy(true);
    setErrorText(null);
    Promise.resolve()
      .then(() => pending.answer({ answers: [{ id: item.id, selected: [label] }] }))
      .catch(caught => {
        setBusy(false);
        setErrorText(caught instanceof Error ? caught.message : String(caught));
      });
  };

  const handleCancel = () => {
    if (busy) return;
    if (cancelOption) {
      submitAnswer(cancelOption.label);
      return;
    }
    if (typeof pending.dismiss === "function") {
      setBusy(true);
      setErrorText(null);
      Promise.resolve()
        .then(() => pending.dismiss!())
        .catch(caught => {
          setBusy(false);
          setErrorText(caught instanceof Error ? caught.message : String(caught));
        });
    }
  };

  return h("div", { className: "dssm-qup-frame", "data-upgrade-confirm": cardKey },
    h("section", { className: "dssm-qup-card", role: "region", "aria-label": item.question, "aria-busy": busy },
      h("div", { className: "dssm-qup-head" },
        h("div", { className: "dssm-qup-head-copy" },
          h("p", { className: "dssm-qup-eyebrow" }, item.header || t("upgradeConfirm.header")),
          h("h2", { className: "dssm-qup-title" }, item.question)),
        h("div", { className: "dssm-qup-head-actions" },
          hasDiffContent
            ? h(Button, {
                variant: "outline",
                size: "sm",
                type: "button",
                "aria-expanded": diffOpen,
                disabled: busy,
                onClick: () => setDiffOpen(prev => !prev),
              }, t(diffOpen ? "upgradeConfirm.hideDiff" : "upgradeConfirm.viewDiff"))
            : null,
          h("button", {
            type: "button",
            className: "dssm-qup-close",
            "aria-label": t("upgradeConfirm.close"),
            title: t("upgradeConfirm.close"),
            disabled: busy,
            onClick: handleCancel,
          }, "×"))),
      h("div", { className: "dssm-qup-body" },
        parsed.meta.length > 0
          ? h("ul", { className: "dssm-qup-meta" }, parsed.meta.map((row, idx) =>
              h("li", { key: idx },
                row.label ? h("span", { className: "dssm-qup-meta-label" }, `${row.label}：`) : null,
                row.value)))
          : null,
        parsed.warning
          ? h("div", {
              className: "dssm-qup-notice" + (parsed.warningIsLocalModified ? " is-warning" : ""),
              role: parsed.warningIsLocalModified ? "alert" : "status",
            }, parsed.warning)
          : null,
        diffOpen
          ? h("div", { className: "dssm-qup-diff-panel", role: "region", "aria-label": t("upgradeConfirm.diffRegion") },
              parsed.diffLines.length > 0
                ? h("div", { className: "dssm-qup-diff-box" },
                    parsed.diffLines.map((line, idx) =>
                      h("div", { key: idx, className: `dssm-qup-diff-line is-${line.kind}` }, line.text)))
                : null,
              parsed.diffNotices.map((note, idx) =>
                h("p", { key: `n-${idx}`, className: "dssm-qup-diff-note" }, note)),
              parsed.fileChanges.length > 0
                ? h("div", { className: "dssm-qup-diff-files" },
                    h("span", { className: "dssm-qup-diff-files-title" }, t("upgradeConfirm.filesTitle")),
                    parsed.fileChanges.map((change, idx) =>
                      h("div", { key: `${change.kind}-${idx}`, className: `dssm-qup-diff-file is-${change.kind}` },
                        `${change.kind === "added" ? "+" : change.kind === "removed" ? "-" : "~"} ${change.path}`)))
                : null)
          : null,
        h("div", { className: "dssm-qup-options", role: "radiogroup", "aria-label": item.question },
          options.map((opt, idx) => {
            const isSelected = selected === opt.label;
            const parsedLabel = parseRecommendedOptionLabel(opt.label);
            return h("button", {
              key: `${idx}-${opt.label}`,
              type: "button",
              role: "radio",
              "aria-checked": isSelected,
              disabled: busy,
              className: "dssm-qup-option" + (isSelected ? " is-selected" : ""),
              onClick: () => setSelected(opt.label),
            },
            h("span", { className: "dssm-qup-radio", "aria-hidden": true },
              isSelected ? h("span", { className: "dssm-qup-radio-dot" }) : null),
            h("span", { className: "dssm-qup-option-copy" },
              h("span", { className: "dssm-qup-option-head" },
                h("span", { className: "dssm-qup-option-label" }, parsedLabel.text),
                parsedLabel.recommended ? h("span", { className: "dssm-qup-rec-badge" }, t("upgradeConfirm.recommended")) : null),
              opt.description ? h("span", { className: "dssm-qup-option-desc" }, opt.description) : null));
          }))),
      h("div", { className: "dssm-qup-footer" },
        errorText ? h("span", { className: "dssm-qup-footer-error", role: "alert" }, errorText) : null,
        h("div", { className: "dssm-qup-footer-actions" },
          h(Button, { variant: "outline", size: "sm", type: "button", disabled: busy, onClick: handleCancel }, t("upgradeConfirm.cancel")),
          h(Button, { variant: "primary", size: "sm", type: "button", disabled: busy || !selected, onClick: () => submitAnswer(selected) },
            t(busy ? "upgradeConfirm.submitting" : "upgradeConfirm.submit"))))));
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
  ensureQueryRowStyle();
  const disposers: Array<() => void> = [];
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
  ctx.slots.inject("conversation.composer", () => {
    if (released) return undefined;
    return track(() => ctx.slots.register({
      name: "conversation.composer",
      id: UPGRADE_CONFIRM_QUESTION_ID,
      priority: -1,
      locale: options.ns,
      select: (owner?: Record<string, unknown>) => selectEnterpriseUpgradeQuestion(owner?.pendingInteraction),
    }, (ownerProps?: Record<string, unknown>) => {
      const matched = ownerProps?.matched as UpgradeConfirmMatch | undefined;
      if (!matched) return null;
      return h(EnterpriseUpgradeConfirmCard, {
        matched,
        t,
        ...(options.Button ? { Button: options.Button } : {}),
      });
    }));
  });
  return release;
}
