const UPGRADE_CONFIRM_QUESTION_ID = "skills-manager-upgrade-enterprise";
const UPGRADE_DIFF_HEADING = "### \u7248\u672C\u5DEE\u5F02";
const BLOCK_SEPARATOR = "\n\n";
const RESOURCE_FILES_TITLE = "**\u6D89\u53CA\u8D44\u6E90\u6587\u4EF6**\uFF1A";
const LOCAL_MODIFIED_WARNING_LABEL = "\u26A0 \u68C0\u6D4B\u5230\u672C\u5730\u4FEE\u6539";
const LOCAL_MODIFIED_WARNING = "\u6279\u51C6\u540E\u5C06\u8986\u76D6\u5F53\u524D\u672C\u5730\u4FEE\u6539\uFF08\u5347\u7EA7\u5931\u8D25\u81EA\u52A8\u56DE\u6EDA\u539F\u7248\u672C\uFF0C\u672C\u5730\u4FEE\u6539\u4E0D\u4F1A\u4E0A\u4F20\u4F01\u4E1A\u5E93\uFF09\u3002";
const SAFE_REPLACE_NOTE = "\u8BF4\u660E\uFF1A\u5347\u7EA7\u91C7\u7528\u5907\u4EFD\u66FF\u6362\uFF0C\u5931\u8D25\u81EA\u52A8\u56DE\u6EDA\u539F\u7248\u672C\u3002";
const RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
const CHAT_DIFF_LINE_LIMIT = 80;
const CHAT_FILE_LIMIT = 12;
function splitRecommendedLabel(label) {
  return RECOMMENDED_SUFFIX.test(label) ? { text: label.replace(RECOMMENDED_SUFFIX, ""), recommended: true } : { text: label, recommended: false };
}
function skillMdChangeSummary(diff) {
  if (diff.identical) return "\u6B63\u6587\u65E0\u53D8\u5316";
  if (diff.fallbackReason === "missingLocal") return diff.addedLines > 0 ? `\u672C\u5730\u526F\u672C\u7F3A\u5C11 SKILL.md\uFF0C\u5C06\u5199\u5165\u8FDC\u7AEF ${diff.addedLines} \u884C` : "\u672C\u5730\u526F\u672C\u7F3A\u5C11 SKILL.md\uFF0C\u5C06\u5199\u5165\u8FDC\u7AEF\u5B8C\u6574\u6587\u4EF6";
  if (diff.fallbackReason === "binary") return "\u5305\u542B\u975E UTF-8 \u5185\u5BB9\uFF0C\u65E0\u6CD5\u9010\u884C\u5BF9\u6BD4";
  if (diff.fallbackReason === "tooLarge") return "\u8D85\u51FA\u5728\u7EBF\u9010\u884C\u5BF9\u6BD4\u4E0A\u9650\uFF0C\u672A\u7EDF\u8BA1\u589E\u5220\u884C\u6570";
  if (diff.fallbackReason === "tooManyChanges") return "\u6539\u52A8\u5E45\u5EA6\u8F83\u5927\uFF0C\u672A\u7EDF\u8BA1\u589E\u5220\u884C\u6570";
  return `+${diff.addedLines} / -${diff.removedLines} \u884C`;
}
function buildUpgradeConfirmDetail(input) {
  const { preview } = input;
  const from = input.fromVersion ? `v${input.fromVersion}` : "\u65E7\u7248\uFF08\u672A\u8BB0\u5F55\u7248\u672C\u53F7\uFF09";
  const meta = [
    `**\u5F53\u524D\u7248\u672C**\uFF1A\`${from}\` \u2192 **\u76EE\u6807\u7248\u672C**\uFF1A\`v${input.toVersion}\`\uFF08\u547D\u540D\u7A7A\u95F4\uFF1A\`${input.namespaceId}\`\uFF09`,
    `**\u76EE\u6807\u4F4D\u7F6E**\uFF1A${input.targetLabel}`,
    `**SKILL.md \u53D8\u66F4**\uFF1A${skillMdChangeSummary(preview.skillMdDiff)}`,
    `**\u8D44\u6E90\u6587\u4EF6\u53D8\u66F4**\uFF1A\u65B0\u589E ${countKind(preview.fileChanges, "added")} \xB7 \u4FEE\u6539 ${countKind(preview.fileChanges, "modified")} \xB7 \u5220\u9664 ${countKind(preview.fileChanges, "removed")}`
  ].map((line) => `- ${line}`).join("\n");
  const warning = input.localModified ? `> **${LOCAL_MODIFIED_WARNING_LABEL}**\uFF1A${LOCAL_MODIFIED_WARNING}` : `> ${SAFE_REPLACE_NOTE}`;
  return [meta, warning, UPGRADE_DIFF_HEADING, diffBody(preview.skillMdDiff, input.locations), filesBody(preview.fileChanges)].join(BLOCK_SEPARATOR);
}
function countKind(changes, kind) {
  return changes.filter((change) => change.kind === kind).length;
}
function diffBody(diff, locations) {
  if (diff.identical) return "SKILL.md \u6B63\u6587\u4E0E\u76EE\u6807\u7248\u672C\u4E00\u81F4\uFF0C\u65E0\u6587\u672C\u5DEE\u5F02\u3002";
  const lines = [];
  let omitted = 0;
  for (const hunk of diff.hunks) {
    const keep = (line) => {
      if (lines.length < CHAT_DIFF_LINE_LIMIT) lines.push(line);
      else omitted += 1;
    };
    keep(`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`);
    for (const line of hunk.lines) keep(`${line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}${line.text}`);
  }
  if (!lines.length) {
    if (diff.fallbackReason === "missingLocal") return "\u672C\u5730\u526F\u672C\u7F3A\u5C11 SKILL.md\uFF0C\u5347\u7EA7\u5C06\u5199\u5165\u8FDC\u7AEF\u5B8C\u6574\u6587\u4EF6\u3002";
    if (diff.fallbackReason === "binary") return "SKILL.md \u5305\u542B\u975E UTF-8 \u5185\u5BB9\uFF0C\u65E0\u6CD5\u9010\u884C\u5BF9\u6BD4\u3002";
    return diff.fallbackReason === "tooLarge" ? "SKILL.md \u8D85\u51FA\u5728\u7EBF\u9010\u884C\u5BF9\u6BD4\u4E0A\u9650\uFF0C\u65E0\u6CD5\u9010\u884C\u5BF9\u6BD4\u3002" : "SKILL.md \u6539\u52A8\u5E45\u5EA6\u8F83\u5927\uFF0C\u5DF2\u7701\u7565\u9010\u884C\u7EC6\u8282\u3002";
  }
  let fence = "```";
  while (lines.some((line) => line.includes(fence))) fence += "`";
  const rest = omitted + (diff.omittedLines ?? 0);
  return [`${fence}diff
${lines.join("\n")}
${fence}`, ...rest > 0 ? [`\u2026\u5176\u4F59 ${rest} \u884C\u5DEE\u5F02\u5DF2\u7701\u7565\uFF0C\u53EF\u5728${locations.page} \u2192 ${locations.discover}\u67E5\u770B\u5B8C\u6574 Diff\u3002`] : []].join(BLOCK_SEPARATOR);
}
function filesBody(changes) {
  if (!changes.length) return "\u9664\u7248\u672C\u8BB0\u5F55\u5916\u65E0\u5176\u4ED6\u8D44\u6E90\u6587\u4EF6\u53D8\u66F4\u3002";
  const listed = changes.slice(0, CHAT_FILE_LIMIT).map((change) => `  - \`${change.kind === "added" ? "+" : change.kind === "removed" ? "-" : "~"} ${change.path}\``);
  if (changes.length > CHAT_FILE_LIMIT) listed.push(`  - \u2026\u53E6\u542B ${changes.length - CHAT_FILE_LIMIT} \u4E2A\u6587\u4EF6`);
  return `${RESOURCE_FILES_TITLE}
${listed.join("\n")}`;
}
function stripInlineMarkdown(raw) {
  return raw.replace(/`([^`]+)`/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").trim();
}
function parseUpgradeConfirmDetail(detail) {
  const result = {
    meta: [],
    warning: null,
    warningIsLocalModified: false,
    diffLines: [],
    diffNotices: [],
    fileChanges: [],
    hasDiffSection: false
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
    let inDiffFence = null;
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
          path: fileMatch[2]
        });
        continue;
      }
      result.diffNotices.push(stripInlineMarkdown(trimmed.replace(/^-\s+/, "")));
    }
  }
  return result;
}
export {
  UPGRADE_CONFIRM_QUESTION_ID,
  UPGRADE_DIFF_HEADING,
  buildUpgradeConfirmDetail,
  parseUpgradeConfirmDetail,
  skillMdChangeSummary,
  splitRecommendedLabel
};
