import type { NacosUpgradeDiffResult, RepositoryFileChange, SkillMdDiff } from "./types.js";

/**
 * 对话内企业技能升级确认卡的详情契约。
 * 工具轴（action-tools.ts）用 buildUpgradeConfirmDetail 生成确认问题的 detail，
 * 客户端卡片（query-tool-rows.ts）用 parseUpgradeConfirmDetail 还原结构；问题 ID 与各处标记只在本模块定义。
 * 本模块会进入客户端包，不依赖工具轴的界面名称表：需要指路时由调用方传入界面名称。
 */
export const UPGRADE_CONFIRM_QUESTION_ID = "skills-manager-upgrade-enterprise";
export const UPGRADE_DIFF_HEADING = "### 版本差异";
const BLOCK_SEPARATOR = "\n\n";
const RESOURCE_FILES_TITLE = "**涉及资源文件**：";
/** 有本地修改时的提示首句；客户端据此判断是否要求用户亲自选项，不再预选。 */
const LOCAL_MODIFIED_WARNING_LABEL = "⚠ 检测到本地修改";
const LOCAL_MODIFIED_WARNING = "批准后将覆盖当前本地修改（升级失败自动回滚原版本，本地修改不会上传企业库）。";
const SAFE_REPLACE_NOTE = "说明：升级采用备份替换，失败自动回滚原版本。";
/** 宿主确认卡可能把「（推荐）」后缀单独渲染后再回传；比对与展示都按去掉后缀的文本。 */
const RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
/** 对话内直接展开的 Diff 行数上限；完整 Diff 由发现页弹窗展示。 */
const CHAT_DIFF_LINE_LIMIT = 80;
const CHAT_FILE_LIMIT = 12;

export function splitRecommendedLabel(label: string): { text: string; recommended: boolean } {
  return RECOMMENDED_SUFFIX.test(label) ? { text: label.replace(RECOMMENDED_SUFFIX, ""), recommended: true } : { text: label, recommended: false };
}

/** SKILL.md 行数增减。超出对比上限或内容非文本时没有统计，不报近似值。 */
export function skillMdChangeSummary(diff: SkillMdDiff): string {
  if (diff.identical) return "正文无变化";
  if (diff.fallbackReason === "missingLocal") return diff.addedLines > 0 ? `本地副本缺少 SKILL.md，将写入远端 ${diff.addedLines} 行` : "本地副本缺少 SKILL.md，将写入远端完整文件";
  if (diff.fallbackReason === "binary") return "包含非 UTF-8 内容，无法逐行对比";
  if (diff.fallbackReason === "tooLarge") return "超出在线逐行对比上限，未统计增删行数";
  if (diff.fallbackReason === "tooManyChanges") return "改动幅度较大，未统计增删行数";
  return `+${diff.addedLines} / -${diff.removedLines} 行`;
}

export interface UpgradeConfirmDetailInput {
  fromVersion: string | null;
  toVersion: string;
  namespaceId: string;
  targetLabel: string;
  localModified: boolean;
  preview: NacosUpgradeDiffResult;
  /** 完整 Diff 所在界面的名称；对话内省略部分差异时用它指路。 */
  locations: { page: string; discover: string };
}

/** 由升级预览生成确认问题的 detail：摘要、本地修改警告、可折叠的版本差异与涉及文件。 */
export function buildUpgradeConfirmDetail(input: UpgradeConfirmDetailInput): string {
  const { preview } = input;
  const from = input.fromVersion ? `v${input.fromVersion}` : "旧版（未记录版本号）";
  const meta = [
    `**当前版本**：\`${from}\` → **目标版本**：\`v${input.toVersion}\`（命名空间：\`${input.namespaceId}\`）`,
    `**目标位置**：${input.targetLabel}`,
    `**SKILL.md 变更**：${skillMdChangeSummary(preview.skillMdDiff)}`,
    `**资源文件变更**：新增 ${countKind(preview.fileChanges, "added")} · 修改 ${countKind(preview.fileChanges, "modified")} · 删除 ${countKind(preview.fileChanges, "removed")}`,
  ].map(line => `- ${line}`).join("\n");
  const warning = input.localModified ? `> **${LOCAL_MODIFIED_WARNING_LABEL}**：${LOCAL_MODIFIED_WARNING}` : `> ${SAFE_REPLACE_NOTE}`;
  return [meta, warning, UPGRADE_DIFF_HEADING, diffBody(preview.skillMdDiff, input.locations), filesBody(preview.fileChanges)].join(BLOCK_SEPARATOR);
}

function countKind(changes: readonly RepositoryFileChange[], kind: RepositoryFileChange["kind"]) {
  return changes.filter(change => change.kind === kind).length;
}

function diffBody(diff: SkillMdDiff, locations: { page: string; discover: string }): string {
  if (diff.identical) return "SKILL.md 正文与目标版本一致，无文本差异。";
  const lines: string[] = [];
  let omitted = 0;
  for (const hunk of diff.hunks) {
    const keep = (line: string) => { if (lines.length < CHAT_DIFF_LINE_LIMIT) lines.push(line); else omitted += 1; };
    keep(`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`);
    for (const line of hunk.lines) keep(`${line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}${line.text}`);
  }
  if (!lines.length) {
    if (diff.fallbackReason === "missingLocal") return "本地副本缺少 SKILL.md，升级将写入远端完整文件。";
    if (diff.fallbackReason === "binary") return "SKILL.md 包含非 UTF-8 内容，无法逐行对比。";
    return diff.fallbackReason === "tooLarge" ? "SKILL.md 超出在线逐行对比上限，无法逐行对比。" : "SKILL.md 改动幅度较大，已省略逐行细节。";
  }
  // 正文里出现代码围栏时加长围栏，保证 Diff 始终在一个代码块内。
  let fence = "```";
  while (lines.some(line => line.includes(fence))) fence += "`";
  const rest = omitted + (diff.omittedLines ?? 0);
  return [`${fence}diff\n${lines.join("\n")}\n${fence}`, ...(rest > 0 ? [`…其余 ${rest} 行差异已省略，可在${locations.page} → ${locations.discover}查看完整 Diff。`] : [])].join(BLOCK_SEPARATOR);
}

function filesBody(changes: readonly RepositoryFileChange[]): string {
  if (!changes.length) return "除版本记录外无其他资源文件变更。";
  const listed = changes.slice(0, CHAT_FILE_LIMIT).map(change => `  - \`${change.kind === "added" ? "+" : change.kind === "removed" ? "-" : "~"} ${change.path}\``);
  if (changes.length > CHAT_FILE_LIMIT) listed.push(`  - …另含 ${changes.length - CHAT_FILE_LIMIT} 个文件`);
  return `${RESOURCE_FILES_TITLE}\n${listed.join("\n")}`;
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

function stripInlineMarkdown(raw: string): string {
  return raw.replace(/`([^`]+)`/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").trim();
}

/** 把确认问题的 detail 还原为卡片的摘要、警告与可折叠差异；格式与 buildUpgradeConfirmDetail 成对维护。 */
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

  const marker = BLOCK_SEPARATOR + UPGRADE_DIFF_HEADING + BLOCK_SEPARATOR;
  const markerIdx = detail.indexOf(marker);
  const summaryPart = markerIdx === -1 ? detail : detail.slice(0, markerIdx);
  const diffPart = markerIdx === -1 ? "" : detail.slice(markerIdx + marker.length);
  result.hasDiffSection = markerIdx !== -1;

  for (const rawLine of summaryPart.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("> ")) {
      result.warning = stripInlineMarkdown(line.slice(2));
      result.warningIsLocalModified = result.warning.startsWith(LOCAL_MODIFIED_WARNING_LABEL);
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
      if (!trimmed || trimmed === RESOURCE_FILES_TITLE) continue;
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
