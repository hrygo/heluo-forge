import * as React from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ModalProps, SourceSelectProps, Translate } from "./client-types.js";
import type { WorkspaceRow } from "./core.js";
import type { DestinationValue, UserDestination } from "./destination-types.js";
import type { NacosDetail, NacosSkill } from "./nacos.js";
import type { CatalogUpdateInfo, NacosUpgradeDiffResult } from "./types.js";

const h = React.createElement;
const markdownPlugins = [remarkGfm];

/** Skill documents are data: no HTML, images, executable protocols or file links. */
export function skillDocumentUrl(url: string) {
  try { const parsed = new URL(url); return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : undefined; }
  catch { return undefined; }
}

export function SkillDocument({ body }: { body: string }) {
  return h("div", { className: "dssm-nacos-markdown" }, h(Markdown, {
    remarkPlugins: markdownPlugins, skipHtml: true, disallowedElements: ["img"], urlTransform: skillDocumentUrl,
    components: {
      a: ({ href, children }) => href ? h("a", { href, target: "_blank", rel: "noopener noreferrer" }, children) : h("span", null, children),
      table: ({ children }) => h("div", { className: "dssm-nacos-table" }, h("table", null, children)),
    }, children: body,
  }));
}

interface Props {
  Modal: React.ComponentType<ModalProps>;
  Button: React.ComponentType<any>;
  SourceSelect: React.ComponentType<SourceSelectProps>;
  t: Translate;
  selected: NacosSkill;
  detail: NacosDetail | null;
  loading: boolean;
  error: string | null;
  staleVersion?: boolean;
  installing: boolean;
  uncertain: boolean;
  uncertainKind?: "download" | "upgrade";
  checking: boolean;
  target: DestinationValue;
  defaultWorkspace?: string;
  workspaces: WorkspaceRow[];
  roots: UserDestination[];
  ready: boolean;
  installed: boolean;
  legacy?: boolean;
  updateAvailable?: CatalogUpdateInfo | null;
  enableAfterInstall: boolean;
  installationStatus: string | null;
  installationStatusKind?: "default" | "update" | "modified" | "legacy";
  onNavigate?: () => void;
  onReviewUpgrade?: () => void;
  onEnableAfterInstall: (value: boolean) => void;
  onTarget: (value: DestinationValue) => void;
  onRetry: () => void;
  onRefreshList: () => void;
  onInstall: () => void;
  onClose: () => void;
  onCancel: () => void;
  onCheck: () => void;
}

export interface NacosUpgradeDialogProps {
  Modal: React.ComponentType<ModalProps>;
  Button: React.ComponentType<any>;
  t: Translate;
  skillName: string;
  targetLabel: string;
  diff: NacosUpgradeDiffResult | null;
  loading: boolean;
  error: string | null;
  stalePreview?: boolean;
  upgrading: boolean;
  uncertain: boolean;
  checking: boolean;
  confirmOverwrite: boolean;
  keepEnabled: boolean;
  onConfirmOverwrite: (value: boolean) => void;
  onKeepEnabled: (value: boolean) => void;
  onReloadDiff: () => void;
  onUpgrade: () => void;
  onBack: () => void;
  onClose: () => void;
  onCancel: () => void;
  onCheck: () => void;
}

export function NacosDetailDialog(props: Props) {
  const { Modal, Button, SourceSelect, t, selected, detail, loading, error, installing, uncertain, target, workspaces, roots } = props;
  const project = target.scope === "workspace";
  const chosen = workspaces.find(row => row.registeredPaths[0] === target.workspace);
  const projectPath = chosen?.projectRoot || chosen?.path;
  const path = project
    ? chosen?.available && projectPath ? projectPath.replace(/[\\/]+$/, "") + (projectPath.includes("\\") ? "\\.dsh\\skills" : "/.dsh/skills") : ""
    : roots.find(root => root.key === "dsh")?.path || "";
  const showEnableChoice = !props.updateAvailable && !props.installed && !props.legacy;
  const footerNote = props.updateAvailable
    ? t("nacos.upgradeSafetyNote")
    : showEnableChoice && !props.enableAfterInstall
      ? t("nacos.enableHint")
      : null;
  return h(Modal, {
    title: selected.name, className: "dssm-nacos-dialog", contentClassName: "dssm-nacos-dialog-content",
    closeLabel: t("btn.close"), onClose: props.onClose,
    footer: h("div", { className: "dssm-nacos-footer" },
      footerNote ? h("span", { className: "dssm-nacos-note" }, footerNote) : null,
      h("div", { className: "dssm-nacos-actions" },
        uncertain ? h(Button, { variant: "outline", size: "sm", disabled: props.checking, onClick: props.onCheck }, t(props.uncertainKind === "upgrade" ? "nacos.upgradeCheckResult" : "nacos.checkResult")) : null,
        props.onNavigate ? h(Button, { variant: "outline", size: "sm", onClick: props.onNavigate }, t(project ? "nacos.openProject" : "nacos.openGlobal")) : null,
        h(Button, { variant: "outline", size: "sm", onClick: installing ? props.onCancel : props.onClose }, t(installing ? "btn.cancel" : "btn.close")),
        props.updateAvailable && props.onReviewUpgrade
          ? h(Button, { variant: "primary", size: "sm", disabled: !detail || loading || installing || uncertain, onClick: props.onReviewUpgrade }, t("nacos.reviewUpgrade"))
          : h(Button, { variant: "primary", size: "sm", disabled: !detail || loading || installing || uncertain || !props.ready, onClick: props.onInstall }, t(installing ? "nacos.downloading" : props.installed ? "nacos.downloaded" : "nacos.download")))),
  },
  h("div", { className: "dssm-nacos-detail" },
    uncertain ? h("p", { className: "dssm-nacos-note", role: "status" }, t(props.uncertainKind === "upgrade" ? "nacos.upgradePending" : "nacos.pending")) : null,
    h("div", { className: "dssm-nacos-overview" },
      h("span", { className: "dssm-nacos-version" }, t("nacos.version", { version: selected.version })),
      h("p", null, selected.description || t("nacos.noDescription"))),
    loading ? h("div", { className: "dssm-nacos-loading", role: "status" }, t("nacos.detailLoading")) : null,
    error ? h("div", { className: "dssm-nacos-notice is-error", role: "alert" },
      h("span", null, error),
      !loading && !installing ? (
        props.staleVersion
          ? h(Button, { variant: "outline", size: "sm", onClick: props.onRefreshList }, t("nacos.refreshList"))
          : !detail ? h(Button, { variant: "outline", size: "sm", onClick: props.onRetry }, t("nacos.retry")) : null
      ) : null) : null,
    detail ? h(React.Fragment, null,
      h(SkillDocument, { body: detail.body }),
      h("details", { className: "dssm-nacos-resources" },
        h("summary", null, t("nacos.files", { count: detail.files.length })),
        h("ul", null, detail.files.map(file => h("li", { key: file }, h("code", null, file))))),
      h("section", { className: "dssm-nacos-destination", "aria-label": t("nacos.choose") },
        h("h3", null, t("nacos.choose")),
        props.installationStatus
          ? h("p", {
              className: "dssm-nacos-installation" + (props.installationStatusKind === "update" ? " is-update" : props.installationStatusKind === "modified" ? " is-modified" : props.installationStatusKind === "legacy" ? " is-legacy" : ""),
              role: "status",
            }, props.installationStatus)
          : null,
        props.legacy ? h("p", { className: "dssm-nacos-note", role: "status" }, t("nacos.legacyHint")) : null,
        h("div", { className: "dssm-nacos-scope", role: "group", "aria-label": t("nacos.choose") },
          (["workspace", "user"] as const).map(scope => h(Button, {
            key: scope, size: "sm", variant: target.scope === scope ? "primary" : "outline",
            "aria-pressed": target.scope === scope, disabled: installing,
            onClick: () => props.onTarget(
              scope === "workspace"
                ? { ...target, scope: "workspace", location: "dsh", workspace: target.scope === "workspace" ? target.workspace : (props.defaultWorkspace || ""), presetKey: "" }
                : { ...target, scope: "user", location: "dsh", workspace: "", presetKey: "" },
            ),
          }, t(scope === "user" ? "nacos.global" : "nacos.project")))),
        project ? h("div", { className: "dssm-nacos-project" },
          h("span", { className: "dssm-label" }, t("nacos.chooseProject")),
          h(SourceSelect, {
            label: t("nacos.chooseProject"), value: target.workspace, disabled: installing || !workspaces.length,
            options: workspaces.map(row => ({ value: row.registeredPaths[0] || "", label: row.name + (!row.available ? " · " + t("nacos.projectUnavailable") : ""), disabled: !row.available || !row.registeredPaths[0] })),
            onChange: value => { if (!installing && workspaces.some(row => row.available && row.registeredPaths[0] === value)) props.onTarget({ ...target, workspace: value }); },
          }),
          h("p", { className: "dssm-nacos-note" }, t(workspaces.length ? "nacos.projectHint" : "nacos.noProjects")))
          : h("p", { className: "dssm-nacos-note" }, t(roots.some(root => root.key === "dsh" && root.available) ? "nacos.globalHint" : "nacos.globalUnavailable")),
        path ? h("details", { className: "dssm-nacos-path" }, h("summary", null, t("nacos.path")), h("code", null, path)) : null,
        showEnableChoice
          ? h("label", { className: "dssm-nacos-check" },
              h("input", {
                type: "checkbox",
                checked: props.enableAfterInstall,
                disabled: installing || uncertain,
                onChange: (event: React.ChangeEvent<HTMLInputElement>) => props.onEnableAfterInstall(event.target.checked),
              }),
              h("span", null, t("nacos.enableAfterInstall")))
          : null,
        h("p", { className: "dssm-nacos-note" }, t("nacos.localOnly"))),
      installing ? h("p", { className: "dssm-nacos-note", role: "status" }, t("nacos.cancelHint")) : null) : null));
}

export function NacosUpgradeDialog(props: NacosUpgradeDialogProps) {
  const { Modal, Button, t, skillName, targetLabel, diff, loading, error, upgrading, uncertain, checking } = props;
  const canSubmit = !!diff && !loading && !upgrading && !uncertain && (!diff.localModified || props.confirmOverwrite);
  const addedFiles = diff ? diff.fileChanges.filter(c => c.kind === "added").length : 0;
  const modifiedFiles = diff ? diff.fileChanges.filter(c => c.kind === "modified").length : 0;
  const removedFiles = diff ? diff.fileChanges.filter(c => c.kind === "removed").length : 0;

  const fallback = diff?.skillMdDiff.fallbackReason;
  // 增删行数只在确实统计过时展示：超出对比上限或内容非文本时没有数字，正文一致时只给结论。
  const counted = !!diff && !diff.skillMdDiff.identical && (!fallback || diff.skillMdDiff.addedLines > 0);
  const fallbackText = fallback
    ? fallback === "tooLarge"
      ? t("nacos.upgradeDiffTooLarge")
      : fallback === "tooManyChanges"
        ? t("nacos.upgradeDiffTooManyChanges")
        : fallback === "binary"
          ? t("nacos.upgradeDiffBinary")
          : t("nacos.upgradeDiffMissingLocal")
    : null;

  return h(Modal, {
    title: t("nacos.upgradeTitle", { name: skillName }),
    className: "dssm-nacos-dialog",
    contentClassName: "dssm-nacos-dialog-content",
    closeLabel: t("btn.close"),
    onClose: props.onClose,
    footer: h("div", { className: "dssm-nacos-footer" },
      h("span", { className: "dssm-nacos-note" }, t("nacos.upgradeSafetyNote")),
      h("div", { className: "dssm-nacos-actions" },
        uncertain ? h(Button, { variant: "outline", size: "sm", disabled: checking, onClick: props.onCheck }, t("nacos.upgradeCheckResult")) : null,
        !upgrading ? h(Button, { variant: "outline", size: "sm", onClick: props.onBack }, t("nacos.upgradeBack")) : null,
        h(Button, { variant: "outline", size: "sm", onClick: upgrading ? props.onCancel : props.onClose }, t(upgrading ? "btn.cancel" : "btn.close")),
        h(Button, { variant: "primary", size: "sm", disabled: !canSubmit, onClick: props.onUpgrade },
          t(upgrading ? "nacos.upgrading" : diff?.localModified ? "nacos.upgradeApplyOverwrite" : "nacos.upgradeApply")))),
  },
  h("div", { className: "dssm-nacos-detail" },
    uncertain ? h("p", { className: "dssm-nacos-note", role: "status" }, t("nacos.upgradePending")) : null,
    h("div", { className: "dssm-nacos-upgrade-meta" },
      h("span", null, t("nacos.upgradeTarget", { target: targetLabel })),
      diff ? h("span", { className: "dssm-nacos-version" }, diff.fromVersion
        ? t("nacos.upgradeVersionRange", { from: diff.fromVersion, to: diff.toVersion })
        : t("nacos.upgradeVersionTo", { to: diff.toVersion })) : null),
    loading ? h("div", { className: "dssm-nacos-loading", role: "status" }, t("nacos.upgradeLoading")) : null,
    error ? h("div", { className: "dssm-nacos-notice is-error", role: "alert" },
      h("span", null, error),
      !loading && !upgrading && (props.stalePreview || !diff)
        ? h(Button, { variant: "outline", size: "sm", onClick: props.onReloadDiff }, t(props.stalePreview ? "nacos.upgradeRefreshDiff" : "nacos.retry"))
        : null) : null,
    diff ? h(React.Fragment, null,
      counted
        ? h("p", { className: "dssm-nacos-note", role: "status" },
            t("nacos.upgradeDiffSummary", { added: diff.skillMdDiff.addedLines, removed: diff.skillMdDiff.removedLines }))
        : null,
      fallbackText ? h("div", { className: "dssm-nacos-notice is-warning", role: "status" }, h("span", null, fallbackText)) : null,
      diff.skillMdDiff.identical
        ? h("p", { className: "dssm-nacos-note" }, t("nacos.upgradeDiffIdentical"))
        : diff.skillMdDiff.hunks.length > 0
          ? h("div", { className: "dssm-nacos-diff-box", role: "region", "aria-label": "SKILL.md diff" },
              diff.skillMdDiff.hunks.map((hunk, hunkIdx) => h(React.Fragment, { key: hunkIdx },
                h("div", { className: "dssm-nacos-diff-hunk" }, `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`),
                hunk.lines.map((line, lineIdx) => h("div", {
                  key: `${hunkIdx}-${lineIdx}`,
                  className: `dssm-nacos-diff-line is-${line.kind}`,
                },
                  h("span", { className: "dssm-nacos-diff-ln" }, line.oldLine ?? ""),
                  h("span", { className: "dssm-nacos-diff-ln" }, line.newLine ?? ""),
                  h("span", { className: "dssm-nacos-diff-sign" }, line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "),
                  h("span", { className: "dssm-nacos-diff-text" }, line.text))))))
          : null,
      diff.skillMdDiff.truncated && diff.skillMdDiff.omittedLines && !fallbackText
        ? h("p", { className: "dssm-nacos-note", role: "status" }, t("nacos.upgradeDiffTruncated", { count: diff.skillMdDiff.omittedLines }))
        : null,
      diff.fileChanges.length > 0
        ? h(React.Fragment, null,
            h("p", { className: "dssm-nacos-note" }, t("nacos.upgradeFileChanges", { added: addedFiles, modified: modifiedFiles, removed: removedFiles })),
            h("div", { className: "dssm-nacos-diff-files" },
              diff.fileChanges.map(change => h("div", { key: `${change.kind}:${change.path}`, className: `dssm-nacos-diff-file is-${change.kind}` },
                h("span", null, change.kind === "added" ? "+" : change.kind === "removed" ? "-" : "~"),
                h("span", null, change.path)))))
        : h("p", { className: "dssm-nacos-note" }, t("nacos.upgradeNoFileChanges")),
      diff.localModified
        ? h(React.Fragment, null,
            h("div", { className: "dssm-nacos-notice is-warning", role: "alert" }, h("span", null, t("nacos.upgradeModifiedWarn"))),
            h("label", { className: "dssm-nacos-check" },
              h("input", {
                type: "checkbox",
                checked: props.confirmOverwrite,
                disabled: upgrading || uncertain,
                onChange: (event: React.ChangeEvent<HTMLInputElement>) => props.onConfirmOverwrite(event.target.checked),
              }),
              h("span", null, t("nacos.upgradeConfirmOverwrite"))))
        : null,
      diff.currentlyEnabled
        ? h("label", { className: "dssm-nacos-check" },
            h("input", {
              type: "checkbox",
              checked: props.keepEnabled,
              disabled: upgrading || uncertain,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => props.onKeepEnabled(event.target.checked),
            }),
            h("span", null, t("nacos.upgradeKeepEnabled")))
        : h("p", { className: "dssm-nacos-note" }, t("nacos.upgradeDisabledNote")),
      upgrading ? h("p", { className: "dssm-nacos-note", role: "status" }, t("nacos.cancelHint")) : null) : null));
}
