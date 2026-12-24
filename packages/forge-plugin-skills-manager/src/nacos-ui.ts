import type * as React from "react";
import type { ApiCall, ModalProps, SourceSelectProps, Translate } from "./client-types.js";
import type { WorkspaceRow } from "./core.js";
import type { DestinationKit, DestinationValue, UserDestination } from "./destination-types.js";
import type { NacosDetail, NacosPage, NacosSkill } from "./nacos.js";
import { NacosDetailDialog, NacosUpgradeDialog } from "./nacos-detail.js";
import { nacosCss } from "./nacos-styles.js";
import { decodeOperationOutcome, failureDetails, isConfirmedRejection, isInstallReceipt } from "./api-errors.js";
import { defaultNacosDetailDestination, preferredProjectWorkspace, workspaceRowMatchesPath } from "./manager-navigation.js";
import type { NacosUpgradeDiffResult } from "./types.js";

export const nacosLocales = {
  zh: {
    "scope.repositories": "发现技能",
    "nacos.title": "企业技能库", "nacos.subtitle": "发现适合工作的技能",
    "nacos.search": "按技能名称搜索", "nacos.searchAction": "搜索", "nacos.clear": "清空搜索", "nacos.retry": "重试", "nacos.refreshList": "刷新列表",
    "nacos.refreshAction": "刷新企业技能库（重新核对最新状态）",

    "nacos.enableHint": "下载后需手动启用", "nacos.enableAfterInstall": "下载后自动启用（取消勾选则保持停用）", "nacos.localOnly": "本地修改不会上传到企业技能库。",
    "nacos.unconfigured": "企业技能库尚未配置，请联系维护人员。全局、项目和本地 Agent 技能仍可正常管理。",
    "nacos.unconfiguredTitle": "企业技能库尚未配置", "nacos.failedTitle": "暂时无法读取企业技能库",
    "nacos.emptyTitle": "本页暂无可下载技能", "nacos.empty": "本页没有已上线技能，可稍后刷新或浏览其他页面。",
    "nacos.noResults": "没有找到匹配的技能", "nacos.noResultsHint": "请尝试其他技能名称，或清空搜索。",
    "nacos.noDescription": "暂无用途说明", "nacos.count": "本页 {count} 项", "nacos.resultsFor": "名称包含“{query}” · 本页 {count} 项",
    "nacos.sortDownloads": "按下载次数排序", "nacos.namespace": "命名空间：{namespace}", "nacos.downloadCount": "{count} 次下载",
    "nacos.downloadCountHint": "Nacos 资源下载统计，每次下载计一次；不支持详情直读的实例查看详情也会计入，不代表安装人数。",
    "nacos.loading": "正在读取企业技能库…", "nacos.refreshing": "正在刷新，暂时显示上次结果…", "nacos.detailLoading": "正在读取技能说明…",
    "nacos.download": "下载到本地", "nacos.downloading": "正在下载…",
    "nacos.downloaded": "已下载", "nacos.modified": "已下载 · 本地已修改", "nacos.installPending": "下载待确认", "nacos.upgradePendingStatus": "升级待确认", "nacos.installUnavailable": "下载状态暂不可核验，请检查本地技能后刷新。", "nacos.projectCopies": "项目技能（{count}）",
    "nacos.updateBadge": "可更新 v{from} → v{to}", "nacos.updateBadgeModified": "可更新 v{from} → v{to} · 本地已修改",
    "nacos.upgradeToBadge": "可升级至 v{to}", "nacos.upgradeToBadgeModified": "可升级至 v{to} · 本地已修改",
    "nacos.legacyBadge": "版本未知", "nacos.legacyHint": "检测到旧版企业库安装记录（版本未知），请先在「全局技能」或「项目技能」页签移入回收站后重新安装，以启用更新追踪。",
    "nacos.updateAvailableStatus": "当前已安装 v{from}，可升级至 v{to}", "nacos.updateAvailableModifiedStatus": "当前已安装 v{from}（本地已修改），可升级至 v{to}",
    "nacos.upgradeToStatus": "已安装旧版副本，可升级至 v{to}", "nacos.upgradeToModifiedStatus": "已安装旧版副本（本地已修改），可升级至 v{to}",
    "nacos.reviewUpgrade": "查看变更并升级", "nacos.upgradeTitle": "查看变更并升级：{name}", "nacos.upgradeLoading": "正在对比本地与远端变更…",
    "nacos.upgradeVersionRange": "v{from} → v{to}", "nacos.upgradeVersionTo": "升级至 v{to}", "nacos.upgradeTarget": "目标位置：{target}",
    "nacos.upgradeDiffSummary": "SKILL.md 变更：+{added} / -{removed} 行", "nacos.upgradeDiffIdentical": "SKILL.md 内容与远端版本一致，无文本差异。",
    "nacos.upgradeDiffTruncated": "差异内容较长，已截断展示，其余 {count} 行未展开。",
    "nacos.upgradeDiffTooLarge": "SKILL.md 超出在线逐行对比大小或行数上限，请核对资源变更后谨慎升级。",
    "nacos.upgradeDiffTooManyChanges": "SKILL.md 改动幅度较大，未统计增删行数，已省略逐行细节。",
    "nacos.upgradeDiffBinary": "SKILL.md 包含非 UTF-8 内容，无法进行文本逐行对比。",
    "nacos.upgradeDiffMissingLocal": "本地副本缺少 SKILL.md，升级将写入远端完整文件。",
    "nacos.upgradeFileChanges": "资源文件变更：新增 {added} · 修改 {modified} · 删除 {removed}",
    "nacos.upgradeNoFileChanges": "本地资源文件与远端一致，仅更新版本记录。",
    "nacos.upgradeModifiedWarn": "检测到本地文件已被手动修改。继续升级将覆盖本地修改（本地修改不会上传到企业技能库，升级失败将自动回滚原版本）。",
    "nacos.upgradeConfirmOverwrite": "确认覆盖本地修改",
    "nacos.upgradeKeepEnabled": "升级后保持当前启用状态（取消勾选则升级后转为停用）",
    "nacos.upgradeDisabledNote": "当前为停用状态，升级后仍保持停用。",
    "nacos.upgradeSafetyNote": "升级采用备份替换，失败自动回滚原版本。",
    "nacos.upgradeApply": "确认升级", "nacos.upgradeApplyOverwrite": "确认覆盖并升级", "nacos.upgrading": "正在升级…",
    "nacos.upgradeBack": "返回详情", "nacos.upgradeRefreshDiff": "重新获取变更", "nacos.upgradeCheckResult": "核对升级结果",
    "nacos.upgradePending": "升级结果尚待确认，请核对结果或到「全局技能」或「项目技能」页签查看，勿重复升级。",
    "nacos.upgradeDoneDisabled": "已将 {name} 从 v{from} 升级至 v{to}，当前已转为安全停用，请复核后手动启用。",
    "nacos.upgradeDoneEnabled": "已将 {name} 从 v{from} 升级至 v{to}，并保持启用状态。",
    "nacos.upgradeDoneLegacyDisabled": "已将 {name} 升级至 v{to}，当前已转为安全停用，请复核后手动启用。",
    "nacos.upgradeDoneLegacyEnabled": "已将 {name} 升级至 v{to}，并保持启用状态。",
    "nacos.upgradeConfirmed": "已确认 {name} 升级完成，请在「全局技能」或「项目技能」页签查看当前启用状态。",
    "nacos.upgradeRefreshWarning": "技能已升级，但本地列表刷新失败。请刷新技能页查看最新状态，勿重复升级。",
    "nacos.checkResult": "核对下载结果", "nacos.pending": "下载结果尚待确认，请核对结果或到「全局技能」或「项目技能」页签查看，勿重复下载。",
    "nacos.confirmed": "已确认 {name} 已下载，请在「全局技能」或「项目技能」页签查看当前启用状态。",
    "nacos.confirmedRefreshWarning": "已确认技能已下载，但本地列表刷新失败。请刷新技能页查看当前启用状态，勿重复下载。",
    "nacos.done": "已下载 {name}，当前为禁用状态。", "nacos.doneEnabled": "已下载并启用 {name}。", "nacos.refreshWarning": "技能已下载且保持禁用，但本地列表刷新失败。请刷新技能页，勿重复下载。", "nacos.refreshWarningEnabled": "技能已下载并启用，但本地列表刷新失败。请刷新技能页，勿重复下载。",
    "nacos.openGlobal": "前往全局技能", "nacos.openProject": "前往项目技能",
    "nacos.version": "版本 {version}", "nacos.previous": "上一页", "nacos.next": "下一页", "nacos.page": "第 {page} 页",
    "nacos.files": "完整资源（{count} 个文件）", "nacos.choose": "下载位置", "nacos.path": "查看本地保存路径",
    "nacos.global": "全局技能", "nacos.project": "项目技能", "nacos.chooseProject": "选择项目",
    "nacos.globalHint": "保存到当前用户的 DSH 全局技能，供各个项目按需使用。", "nacos.globalUnavailable": "全局技能目录暂不可用，请刷新详情或选择项目。",
    "nacos.projectHint": "只在所选项目中使用，文件可能随项目提交到仓库。", "nacos.noProjects": "暂无已登记项目。请先在侧栏添加工作区，或选择全局技能。", "nacos.projectUnavailable": "目录不可用",
    "nacos.cancelHint": "取消只中止尚未提交的下载；若本地写入已开始，请到技能页确认结果。",
    "error.nacos.query": "搜索条件、技能名称或版本无效。", "error.nacos.config": "企业技能库配置不完整或不安全，请联系维护人员。",
    "error.nacos.unconfigured": "企业技能库尚未配置，请联系维护人员。", "error.nacos.auth": "企业技能库暂时无法访问，请联系维护人员检查访问权限。",
    "error.nacos.timeout": "企业技能库请求超时，请重试。", "error.nacos.cancelled": "下载请求已取消；请到技能页确认是否已完成本地写入。",
    "error.nacos.notFound": "该技能版本已不可用，请刷新企业技能库。", "error.nacos.response": "企业技能库响应格式不兼容，请联系维护人员。",
    "error.nacos.package": "技能资源包无效、内容不匹配或大小超限。", "error.nacos.size": "企业技能库响应超出大小限制。", "error.nacos.unavailable": "企业技能库连接失败，请检查网络或稍后重试。",
    "error.nacos.localModified": "检测到本地文件已被修改，请先勾选“确认覆盖本地修改”后再升级。",
    "error.nacos.stalePreview": "本地文件或远端版本在预览后已变化，请重新获取变更后再升级。",
    "warning.nacos.upgradeInterrupted": "技能「{name}」上次升级在替换文件前中断，已保留原版本；如升级前处于启用状态，请确认启用开关。",
  },
  en: {
    "scope.repositories": "Discover skills",
    "nacos.title": "Enterprise skills", "nacos.subtitle": "Discover skills for your work",
    "nacos.search": "Search by skill name", "nacos.searchAction": "Search", "nacos.clear": "Clear search", "nacos.retry": "Retry", "nacos.refreshList": "Refresh list",
    "nacos.refreshAction": "Refresh enterprise skills (re-verify latest status)",

    "nacos.enableHint": "Enable manually after downloading", "nacos.enableAfterInstall": "Enable automatically after downloading (uncheck to keep disabled)", "nacos.localOnly": "Local changes are never uploaded to the enterprise library.",
    "nacos.unconfigured": "The enterprise library is not configured. Contact your administrator. Global, project and local Agent skills remain available.",
    "nacos.unconfiguredTitle": "Enterprise library not configured", "nacos.failedTitle": "Could not load enterprise skills",
    "nacos.emptyTitle": "No downloads on this page", "nacos.empty": "No published skills on this page. Refresh later or try another page.",
    "nacos.noResults": "No matching skills", "nacos.noResultsHint": "Try another skill name or clear your search.",
    "nacos.noDescription": "No description available", "nacos.count": "{count} on this page", "nacos.resultsFor": "Names containing “{query}” · {count} on this page",
    "nacos.sortDownloads": "Most downloaded first", "nacos.namespace": "Namespace: {namespace}", "nacos.downloadCount": "{count} downloads",
    "nacos.downloadCountHint": "Nacos resource downloads; each download counts once (viewing details also counts on instances without direct detail read), not the number of people who installed this skill.",
    "nacos.loading": "Loading enterprise skills…", "nacos.refreshing": "Refreshing; showing previous results…", "nacos.detailLoading": "Loading skill instructions…",
    "nacos.download": "Download locally", "nacos.downloading": "Downloading…",
    "nacos.downloaded": "Downloaded", "nacos.modified": "Downloaded · Modified locally", "nacos.installPending": "Download awaiting confirmation", "nacos.upgradePendingStatus": "Upgrade awaiting confirmation", "nacos.installUnavailable": "Download status unavailable. Check local skills and refresh.", "nacos.projectCopies": "Projects ({count})",
    "nacos.updateBadge": "Update v{from} → v{to}", "nacos.updateBadgeModified": "Update v{from} → v{to} · Modified locally",
    "nacos.upgradeToBadge": "Upgrade to v{to}", "nacos.upgradeToBadgeModified": "Upgrade to v{to} · Modified locally",
    "nacos.legacyBadge": "Version unknown", "nacos.legacyHint": "Found a legacy enterprise install with unknown version. Move it to Trash from the Global skills or Project skills tab and reinstall to track updates.",
    "nacos.updateAvailableStatus": "Installed v{from}; update to v{to} available", "nacos.updateAvailableModifiedStatus": "Installed v{from} (modified locally); update to v{to} available",
    "nacos.upgradeToStatus": "Legacy copy installed; upgrade to v{to} available", "nacos.upgradeToModifiedStatus": "Legacy copy installed (modified locally); upgrade to v{to} available",
    "nacos.reviewUpgrade": "Review changes & upgrade", "nacos.upgradeTitle": "Review changes & upgrade: {name}", "nacos.upgradeLoading": "Comparing local and remote changes…",
    "nacos.upgradeVersionRange": "v{from} → v{to}", "nacos.upgradeVersionTo": "Upgrade to v{to}", "nacos.upgradeTarget": "Destination: {target}",
    "nacos.upgradeDiffSummary": "SKILL.md changes: +{added} / -{removed} lines", "nacos.upgradeDiffIdentical": "SKILL.md matches the remote version with no text changes.",
    "nacos.upgradeDiffTruncated": "Diff output truncated; {count} more lines omitted.",
    "nacos.upgradeDiffTooLarge": "SKILL.md exceeds the inline diff size or line limit. Review file changes carefully before upgrading.",
    "nacos.upgradeDiffTooManyChanges": "SKILL.md has extensive changes; line counts are not computed and the line-by-line diff is omitted.",
    "nacos.upgradeDiffBinary": "SKILL.md contains non-UTF-8 content and cannot be diffed as text.",
    "nacos.upgradeDiffMissingLocal": "Local copy is missing SKILL.md; upgrading will write the full remote file.",
    "nacos.upgradeFileChanges": "Resource changes: +{added} added · ~{modified} modified · -{removed} removed",
    "nacos.upgradeNoFileChanges": "Local resource files match remote; only version metadata will update.",
    "nacos.upgradeModifiedWarn": "Local modifications detected. Upgrading will overwrite local changes (local edits are never uploaded; failures automatically roll back).",
    "nacos.upgradeConfirmOverwrite": "Confirm overwriting local modifications",
    "nacos.upgradeKeepEnabled": "Keep enabled after upgrade (uncheck to disable after upgrade)",
    "nacos.upgradeDisabledNote": "Currently disabled; will remain disabled after upgrade.",
    "nacos.upgradeSafetyNote": "Upgrades replace via temporary backup and roll back automatically on failure.",
    "nacos.upgradeApply": "Confirm upgrade", "nacos.upgradeApplyOverwrite": "Overwrite & upgrade", "nacos.upgrading": "Upgrading…",
    "nacos.upgradeBack": "Back to details", "nacos.upgradeRefreshDiff": "Reload diff", "nacos.upgradeCheckResult": "Check upgrade result",
    "nacos.upgradePending": "The upgrade result is unconfirmed. Check its status or open the Global skills or Project skills tab; do not upgrade again.",
    "nacos.upgradeDoneDisabled": "Upgraded {name} from v{from} to v{to}. Disabled for review; enable it manually after verification.",
    "nacos.upgradeDoneEnabled": "Upgraded {name} from v{from} to v{to} and kept it enabled.",
    "nacos.upgradeDoneLegacyDisabled": "Upgraded {name} to v{to}. Disabled for review; enable it manually after verification.",
    "nacos.upgradeDoneLegacyEnabled": "Upgraded {name} to v{to} and kept it enabled.",
    "nacos.upgradeConfirmed": "Confirmed that {name} was upgraded. Check its current enabled state in the Global skills or Project skills tab.",
    "nacos.upgradeRefreshWarning": "Upgraded, but local skills could not refresh. Refresh the skills page; do not upgrade again.",
    "nacos.checkResult": "Check download result", "nacos.pending": "The download result is unconfirmed. Check its status or open the Global skills or Project skills tab; do not download again.",
    "nacos.confirmed": "Confirmed that {name} was downloaded. Check its current enabled state in the Global skills or Project skills tab.",
    "nacos.confirmedRefreshWarning": "The download is confirmed, but local skills could not refresh. Refresh to check the current enabled state; do not download again.",
    "nacos.done": "Downloaded {name}, disabled.", "nacos.doneEnabled": "Downloaded and enabled {name}.", "nacos.refreshWarning": "Downloaded and disabled, but the local list could not refresh. Refresh the skills page; do not download again.", "nacos.refreshWarningEnabled": "Downloaded and enabled, but the local list could not refresh. Refresh the skills page; do not download again.",
    "nacos.openGlobal": "Go to global skills", "nacos.openProject": "Go to project skills",
    "nacos.version": "Version {version}", "nacos.previous": "Previous", "nacos.next": "Next", "nacos.page": "Page {page}",
    "nacos.files": "Complete resources ({count} files)", "nacos.choose": "Download destination", "nacos.path": "Show local save path",
    "nacos.global": "Global skills", "nacos.project": "Project skills", "nacos.chooseProject": "Select a project",
    "nacos.globalHint": "Save to your DSH global skills for use across projects.", "nacos.globalUnavailable": "Global skills are unavailable. Reload the details or choose a project.",
    "nacos.projectHint": "Available in this project only. Files may be committed with the project.", "nacos.noProjects": "No registered projects. Add a workspace in the sidebar or choose global skills.", "nacos.projectUnavailable": "Directory unavailable",
    "nacos.cancelHint": "Cancellation stops uncommitted downloads. If a local write has started, check the skills page for its result.",
    "error.nacos.query": "Invalid query, skill name or version.", "error.nacos.config": "The enterprise library configuration is incomplete or unsafe.",
    "error.nacos.unconfigured": "The enterprise library is not configured.", "error.nacos.auth": "The enterprise library is unavailable. Ask your administrator to check access permissions.",
    "error.nacos.timeout": "Enterprise library request timed out.", "error.nacos.cancelled": "Request cancelled. Check local skills in case the download was committed.",
    "error.nacos.notFound": "This skill version is unavailable. Refresh the enterprise library.", "error.nacos.response": "Incompatible enterprise library response.",
    "error.nacos.package": "Invalid, mismatched, unsafe or oversized skill package.", "error.nacos.size": "Enterprise library response exceeds the size limit.", "error.nacos.unavailable": "Could not connect to the enterprise library. Try again later.",
    "error.nacos.localModified": "Local files were modified. Check the overwrite confirmation box before upgrading.",
    "error.nacos.stalePreview": "Local files or the remote version changed since preview. Reload the diff before upgrading.",
    "warning.nacos.upgradeInterrupted": "The previous upgrade of “{name}” was interrupted before replacing files, so the original version was kept. Check its enabled state if it was enabled before.",
  },
};

interface Dependencies {
  react: typeof React;
  Modal: React.ComponentType<ModalProps>;
  Input: React.ComponentType<any>;
  Button: React.ComponentType<any>;
  SourceSelect: React.ComponentType<SourceSelectProps>;
  destination: DestinationKit;
  api: ApiCall;
  headers: Record<string, string>;
  translateError: (t: Translate, error: unknown) => string;
}
export interface NacosInstalled { name: string; scope: "user" | "workspace"; workspace: string }
/** 对话工具行发起的一次搜索：nonce 变化即用 query 重新搜索。 */
export interface NacosSearchRequest { query: string; nonce: number }
interface Options { active: boolean; t: Translate; sessionDirectory?: string; onInstalled?: (target: NacosInstalled) => unknown; onNavigate?: (target: NacosInstalled) => void; searchRequest?: NacosSearchRequest | null }

export function createNacosUI({ react, Modal, Input, Button, SourceSelect, destination, api, headers, translateError }: Dependencies) {
  const h = react.createElement;
  const pendingDownloads = new Map<string, { id: string; target: NacosInstalled }>();
  const pendingUpgrades = new Map<string, { id: string; target: NacosInstalled }>();
  const { defaultDestination, destinationPayload, destinationReady } = destination;
  const icon = (path: string, size = 16) => h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: path }));
  return function useNacosUI({ active, t, sessionDirectory, onInstalled, onNavigate, searchRequest }: Options) {
    const [query, setQuery] = react.useState("");
    // fresh 只在手动刷新时为真：那一次列表请求要跳过 Host 的在线缓存。
    const [requested, setRequested] = react.useState({ query: "", page: 1, revision: 0, fresh: false });
    const [listing, setListing] = react.useState<{ data: NacosPage; query: string } | null>(null);
    const [listLoading, setListLoading] = react.useState(true);
    const [listError, setListError] = react.useState<string | null>(null);
    const [notice, setNotice] = react.useState<{ text: string; target: NacosInstalled; warning?: boolean } | null>(null);
    const [selected, setSelected] = react.useState<NacosSkill | null>(null);
    const [detail, setDetail] = react.useState<NacosDetail | null>(null);
    const [detailLoading, setDetailLoading] = react.useState(false);
    const [detailError, setDetailError] = react.useState<string | null>(null);
    const [detailErrorCode, setDetailErrorCode] = react.useState<string | null>(null);
    const [detailRevision, setDetailRevision] = react.useState(0);
    const [target, setTarget] = react.useState<DestinationValue>(defaultDestination);
    const [workspaces, setWorkspaces] = react.useState<WorkspaceRow[]>([]);
    const [roots, setRoots] = react.useState<UserDestination[]>([]);
    const [installing, setInstalling] = react.useState(false);
    const [, setOperationRevision] = react.useState(0);
    const [checking, setChecking] = react.useState(false);
    const [upgradeOpen, setUpgradeOpen] = react.useState(false);
    const [diffData, setDiffData] = react.useState<NacosUpgradeDiffResult | null>(null);
    const [diffLoading, setDiffLoading] = react.useState(false);
    const [diffError, setDiffError] = react.useState<string | null>(null);
    const [diffErrorCode, setDiffErrorCode] = react.useState<string | null>(null);
    const [confirmOverwrite, setConfirmOverwrite] = react.useState(false);
    const [keepEnabled, setKeepEnabled] = react.useState(true);
    const [enableAfterInstall, setEnableAfterInstall] = react.useState(true);
    const listEpoch = react.useRef(0);
    const consumedFreshRevision = react.useRef(0);
    const detailEpoch = react.useRef(0);
    const diffEpoch = react.useRef(0);
    const diffController = react.useRef<AbortController | null>(null);
    const operation = react.useRef<AbortController | null>(null);
    const mounted = react.useRef(true);
    const targetTouchedRef = react.useRef(false);
    const sessionDirectoryRef = react.useRef(sessionDirectory || "");
    sessionDirectoryRef.current = sessionDirectory || "";
    const preferredWorkspace = preferredProjectWorkspace(workspaces, sessionDirectory);
    const page = listing?.data;
    const downloadKey = JSON.stringify([selected?.name, selected?.version, target.scope, target.workspace]);
    const upgradeKey = JSON.stringify(["upgrade", selected?.name, selected?.version, target.scope, target.workspace]);
    const pendingDownload = pendingDownloads.get(downloadKey);
    const pendingUpgrade = pendingUpgrades.get(upgradeKey);
    const uncertain = !!pendingDownload && !installing;
    const upgradeUncertain = !!pendingUpgrade && !installing;
    const detailUncertain = uncertain || upgradeUncertain;
    const chosenWorkspace = workspaces.find(row => row.registeredPaths[0] === target.workspace);
    const targetDisplayLabel = target.scope === "workspace"
      ? `${t("nacos.project")} · ${chosenWorkspace?.name || target.workspace}`
      : t("nacos.global");
    const installation = detail?.installations?.find(item => target.scope === "workspace"
      ? workspaceRowMatchesPath(chosenWorkspace, item.workspace) : item.workspace === undefined);
    const updateInfo = installation?.updateAvailable ?? null;
    const legacyInstall = installation?.state === "legacy";
    const installed = !updateInfo && (installation?.state === "downloaded" || installation?.state === "modified");
    const canNavigateCopy = installed || !!updateInfo || legacyInstall;
    const statusKey = (value: NonNullable<NacosSkill["installations"]>[number]["state"]) =>
      value === "downloaded" ? "nacos.downloaded" : value === "modified" ? "nacos.modified" : value === "legacy" ? "nacos.legacyBadge" : value === "pending" ? "nacos.installPending" : "nacos.installUnavailable";
    const installationStatusText = installation
      ? updateInfo
        ? updateInfo.from
          ? t(updateInfo.localModified ? "nacos.updateAvailableModifiedStatus" : "nacos.updateAvailableStatus", { from: updateInfo.from, to: updateInfo.to })
          : t(updateInfo.localModified ? "nacos.upgradeToModifiedStatus" : "nacos.upgradeToStatus", { to: updateInfo.to })
        : installation.state === "pending" && upgradeUncertain
          ? t("nacos.upgradePendingStatus")
          : t(statusKey(installation.state))
      : null;
    const installationStatusKind: "default" | "update" | "modified" | "legacy" = updateInfo
      ? (updateInfo.localModified ? "modified" : "update")
      : legacyInstall
        ? "legacy"
        : installation?.state === "modified"
          ? "modified"
          : "default";

    function downloadBadges(item: NacosSkill) {
      const groups = new Map<string, {
        state: NonNullable<NacosSkill["installations"]>[number]["state"];
        project: boolean;
        count: number;
        updateAvailable?: NonNullable<NacosSkill["installations"]>[number]["updateAvailable"];
      }>();
      for (const entry of item.installations || []) {
        const project = entry.workspace !== undefined;
        const key = JSON.stringify([entry.state, project, entry.updateAvailable?.from ?? "", entry.updateAvailable?.to ?? "", entry.updateAvailable?.localModified ?? false]);
        const group = groups.get(key);
        if (group) group.count++;
        else groups.set(key, { state: entry.state, project, count: 1, updateAvailable: entry.updateAvailable });
      }
      return groups.size ? h("div", { className: "dssm-nacos-installations", role: "status" }, [...groups].map(([key, group]) => {
        const label = group.updateAvailable
          ? group.updateAvailable.from
            ? t(group.updateAvailable.localModified ? "nacos.updateBadgeModified" : "nacos.updateBadge", { from: group.updateAvailable.from, to: group.updateAvailable.to })
            : t(group.updateAvailable.localModified ? "nacos.upgradeToBadgeModified" : "nacos.upgradeToBadge", { to: group.updateAvailable.to })
          : t(statusKey(group.state));
        const modifier = group.updateAvailable
          ? (group.updateAvailable.localModified ? " is-modified" : " is-update")
          : group.state === "legacy"
            ? " is-legacy"
            : "";
        return h("span", { key, className: "dssm-nacos-installation" + modifier }, label + " · " + t(group.project ? "nacos.projectCopies" : "nacos.global", { count: group.count }));
      })) : null;
    }

    async function complete(result: { name: string; enabled?: boolean }, installedTarget: NacosInstalled, reconciled = false) {
      setSelected(null); setDetail(null); setUpgradeOpen(false); setDiffData(null);
      const completed = { ...installedTarget, name: result.name };
      const enabled = !reconciled && result.enabled === true;
      setNotice({ text: t(reconciled ? "nacos.confirmed" : enabled ? "nacos.doneEnabled" : "nacos.done", { name: result.name }), target: completed });
      setRequested(previous => ({ ...previous, revision: previous.revision + 1, fresh: false }));
      try { await onInstalled?.(completed); }
      catch { if (mounted.current) setNotice({ text: t(reconciled ? "nacos.confirmedRefreshWarning" : enabled ? "nacos.refreshWarningEnabled" : "nacos.refreshWarning"), target: completed, warning: true }); }
    }
    async function completeUpgrade(
      result: { name: string; fromVersion?: string | null; toVersion?: string; enabled?: boolean },
      installedTarget: NacosInstalled,
      reconciled = false,
    ) {
      setSelected(null); setDetail(null); setUpgradeOpen(false); setDiffData(null);
      const completed = { ...installedTarget, name: result.name };
      const text = reconciled
        ? t("nacos.upgradeConfirmed", { name: result.name })
        : result.fromVersion
          ? t(result.enabled ? "nacos.upgradeDoneEnabled" : "nacos.upgradeDoneDisabled", {
              name: result.name,
              from: result.fromVersion,
              to: result.toVersion ?? "",
            })
          : t(result.enabled ? "nacos.upgradeDoneLegacyEnabled" : "nacos.upgradeDoneLegacyDisabled", {
              name: result.name,
              to: result.toVersion ?? "",
            });
      setNotice({ text, target: completed });
      setRequested(previous => ({ ...previous, revision: previous.revision + 1, fresh: false }));
      try { await onInstalled?.(completed); }
      catch { if (mounted.current) setNotice({ text: t("nacos.upgradeRefreshWarning"), target: completed, warning: true }); }
    }
    async function checkResult() {
      if (!pendingDownload || checking) return;
      const epoch = detailEpoch.current;
      setChecking(true);
      try {
        const outcome = decodeOperationOutcome(await api(`/nacos/install-status?operationId=${encodeURIComponent(pendingDownload.id)}`), (result): result is { name: string; root: string } => isInstallReceipt(result) && result.name === pendingDownload.target.name);
        if (outcome.state === "pending") {
          if (mounted.current && detailEpoch.current === epoch) { setDetailError(t("nacos.pending")); setDetailErrorCode(null); }
          return;
        }
        pendingDownloads.delete(downloadKey);
        if (!mounted.current || detailEpoch.current !== epoch) return;
        setOperationRevision(previous => previous + 1);
        if (outcome.state === "succeeded") await complete(outcome.result, pendingDownload.target, true);
        else { setDetailError(translateError(t, outcome.failure)); setDetailErrorCode(failureDetails(outcome.failure).code ?? null); }
      } catch { if (mounted.current && detailEpoch.current === epoch) { setDetailError(t("nacos.pending")); setDetailErrorCode(null); } }
      finally { if (mounted.current) setChecking(false); }
    }
    async function checkUpgradeResult() {
      if (!pendingUpgrade || checking) return;
      const inUpgradeDialog = upgradeOpen;
      const epoch = inUpgradeDialog ? diffEpoch.current : detailEpoch.current;
      const isCurrent = () => mounted.current && (inUpgradeDialog ? diffEpoch.current === epoch : detailEpoch.current === epoch);
      const reportError = (message: string, code: string | null) => {
        if (inUpgradeDialog) {
          setDiffError(message);
          setDiffErrorCode(code);
        } else {
          setDetailError(message);
          setDetailErrorCode(code);
        }
      };
      setChecking(true);
      try {
        const outcome = decodeOperationOutcome(
          await api(`/nacos/install-status?operationId=${encodeURIComponent(pendingUpgrade.id)}`),
          (result): result is { name: string; root: string } => isInstallReceipt(result) && result.name === pendingUpgrade.target.name,
        );
        if (outcome.state === "pending") {
          if (isCurrent()) reportError(t("nacos.upgradePending"), null);
          return;
        }
        pendingUpgrades.delete(upgradeKey);
        if (!isCurrent()) return;
        setOperationRevision(previous => previous + 1);
        if (outcome.state === "succeeded") {
          await completeUpgrade(outcome.result, pendingUpgrade.target, true);
        } else {
          reportError(translateError(t, outcome.failure), failureDetails(outcome.failure).code ?? null);
          if (!inUpgradeDialog && installation?.state === "pending" && selected) {
            api("/nacos/detail", {
              method: "POST",
              headers,
              body: JSON.stringify({ skillName: selected.name, version: selected.version }),
            }).then(fresh => {
              if (isCurrent()) setDetail(fresh);
            }).catch(caught => {
              if (isCurrent()) {
                setDetailError(translateError(t, caught));
                setDetailErrorCode(failureDetails(caught).code ?? null);
              }
            });
          }
        }
      } catch { if (isCurrent()) reportError(t("nacos.upgradePending"), null); }
      finally { if (mounted.current) setChecking(false); }
    }
    async function loadDiff() {
      if (!selected || operation.current || upgradeUncertain) return;
      diffController.current?.abort();
      const controller = new AbortController();
      diffController.current = controller;
      const epoch = ++diffEpoch.current;
      setUpgradeOpen(true);
      setDiffData(null);
      setDiffError(null);
      setDiffErrorCode(null);
      setConfirmOverwrite(false);
      setKeepEnabled(true);
      setDiffLoading(true);
      try {
        const result = await api("/nacos/diff", {
          method: "POST",
          headers,
          body: JSON.stringify({ skillName: selected.name, version: selected.version, ...destinationPayload(target) }),
          signal: controller.signal,
        });
        if (mounted.current && diffEpoch.current === epoch && !controller.signal.aborted) {
          setDiffData(result);
        }
      } catch (caught) {
        if (mounted.current && diffEpoch.current === epoch && !controller.signal.aborted) {
          setDiffError(translateError(t, caught));
          setDiffErrorCode(failureDetails(caught).code ?? null);
        }
      } finally {
        if (diffController.current === controller) diffController.current = null;
        if (mounted.current && diffEpoch.current === epoch && !controller.signal.aborted) {
          setDiffLoading(false);
        }
      }
    }
    async function applyUpgrade() {
      if (!selected || !diffData || operation.current || upgradeUncertain) return;
      if (diffData.localModified && !confirmOverwrite) return;
      const controller = new AbortController();
      const installedTarget: NacosInstalled = { name: selected.name, scope: target.scope === "workspace" ? "workspace" : "user", workspace: target.workspace };
      const operationId = crypto.randomUUID();
      pendingUpgrades.set(upgradeKey, { id: operationId, target: installedTarget });
      operation.current = controller;
      setInstalling(true);
      setDiffError(null);
      setDiffErrorCode(null);
      try {
        const result = await api("/nacos/upgrade", {
          method: "POST",
          headers,
          body: JSON.stringify({
            skillName: selected.name,
            version: selected.version,
            ...destinationPayload(target),
            token: diffData.token,
            remoteDigest: diffData.remoteDigest,
            confirmOverwriteModified: diffData.localModified ? confirmOverwrite : false,
            keepEnabled: diffData.currentlyEnabled ? keepEnabled : false,
            operationId,
          }),
          signal: controller.signal,
        });
        if (!isInstallReceipt(result) || result.name !== installedTarget.name) {
          if (mounted.current) { setDiffError(t("nacos.upgradePending")); setDiffErrorCode(null); }
          return;
        }
        if (!controller.signal.aborted) pendingUpgrades.delete(upgradeKey);
        if (!mounted.current) return;
        if (controller.signal.aborted) { setDiffError(t("error.nacos.cancelled")); setDiffErrorCode(null); return; }
        await completeUpgrade(result, installedTarget);
      } catch (caught) {
        if (isConfirmedRejection(caught)) pendingUpgrades.delete(upgradeKey);
        if (mounted.current) {
          setDiffError(controller.signal.aborted ? t("error.nacos.cancelled") : translateError(t, caught));
          setDiffErrorCode(controller.signal.aborted ? null : failureDetails(caught).code ?? null);
        }
      } finally {
        operation.current = null;
        if (mounted.current) setInstalling(false);
      }
    }

    // 对话工具行定位搜索的序号：尚未应用时列表请求先等一等，避免先取一次空搜索再被作废。
    const searchNonce = react.useRef<number | null>(null);
    const pendingSearch = () => (!searchRequest || searchNonce.current === searchRequest.nonce || operation.current ? null : searchRequest);
    react.useEffect(() => {
      if (!active) return;
      if (pendingSearch()) return;
      const controller = new AbortController();
      const epoch = ++listEpoch.current;
      // 手动刷新带 refresh=1。该次请求拿到结果才算消费：在途时被切页中止的刷新，重入后仍会重新核对。
      const fresh = requested.fresh && consumedFreshRevision.current !== requested.revision;
      const consumed = () => { if (fresh && !controller.signal.aborted) consumedFreshRevision.current = requested.revision; };
      setListLoading(true); setListError(null);
      api(`/nacos/list?q=${encodeURIComponent(requested.query)}&page=${requested.page}${fresh ? "&refresh=1" : ""}`, { signal: controller.signal }).then(data => {
        consumed();
        if (epoch === listEpoch.current && !controller.signal.aborted) setListing({ data, query: requested.query });
      }).catch(error => {
        consumed();
        if (epoch === listEpoch.current && !controller.signal.aborted) setListError(translateError(t, error));
      }).finally(() => { if (epoch === listEpoch.current && !controller.signal.aborted) setListLoading(false); });
      return () => { listEpoch.current++; controller.abort(); };
    }, [active, requested]);

    react.useEffect(() => {
      if (!selected || !active) return;
      const controller = new AbortController();
      const epoch = ++detailEpoch.current;
      setDetail(null); setRoots([]); setWorkspaces([]); setDetailLoading(true); setDetailError(null); setDetailErrorCode(null);
      Promise.all([
        api("/nacos/detail", { method: "POST", headers, body: JSON.stringify({ skillName: selected.name, version: selected.version }), signal: controller.signal }),
        api("/workspaces", { signal: controller.signal }), api("/state", { signal: controller.signal }),
      ]).then(([value, projects, local]) => {
        if (epoch !== detailEpoch.current || controller.signal.aborted) return;
        setDetail(value); setWorkspaces(projects.items);
        setRoots(local.roots.filter(root => root.key === "dsh").map(root => ({ key: "dsh", path: root.path, label: "DSH", available: root.mutable !== false })));
        if (!targetTouchedRef.current) setTarget(defaultNacosDetailDestination(projects.items, sessionDirectoryRef.current, value.installations));
      }).catch(error => {
        if (epoch === detailEpoch.current && !controller.signal.aborted) {
          setDetailError(translateError(t, error));
          setDetailErrorCode(failureDetails(error).code ?? null);
        }
      })
        .finally(() => { if (epoch === detailEpoch.current && !controller.signal.aborted) setDetailLoading(false); });
      return () => { detailEpoch.current++; controller.abort(); };
    }, [selected, active, detailRevision]);

    react.useEffect(() => {
      if (!active || !selected || !detail || installing || uncertain || upgradeUncertain || upgradeOpen || targetTouchedRef.current || !sessionDirectory || !workspaces.length) return;
      setTarget(defaultNacosDetailDestination(workspaces, sessionDirectory, detail.installations));
    }, [active, selected, detail, installing, uncertain, upgradeUncertain, upgradeOpen, sessionDirectory, workspaces]);

    react.useEffect(() => { if (!active) { operation.current?.abort(); diffController.current?.abort(); } }, [active]);
    // 对话工具行的定位请求：nonce 变化就用指定名称搜索一次；安装进行中暂存请求不打断当前操作，结束后补做最新一次定位。
    react.useEffect(() => {
      const pending = pendingSearch();
      if (!pending) return;
      searchNonce.current = pending.nonce;
      detailEpoch.current++;
      diffEpoch.current++;
      diffController.current?.abort();
      setUpgradeOpen(false);
      setDiffData(null);
      setSelected(null);
      setDetail(null);
      search(pending.query);
    }, [searchRequest?.nonce, installing]);
    react.useEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current?.abort(); diffController.current?.abort(); }; }, []);

    async function install() {
      // A ref closes the same-event-turn gap before React publishes installing=true.
      if (!selected || !detail || operation.current || uncertain || upgradeUncertain || installation || !destinationReady(target, workspaces, roots)) return;
      const controller = new AbortController();
      const installedTarget: NacosInstalled = { name: selected.name, scope: target.scope === "workspace" ? "workspace" : "user", workspace: target.workspace };
      const operationId = crypto.randomUUID();
      pendingDownloads.set(downloadKey, { id: operationId, target: installedTarget });
      operation.current = controller; setInstalling(true); setDetailError(null); setDetailErrorCode(null);
      try {
        const result = await api("/nacos/install", { method: "POST", headers, body: JSON.stringify({ skillName: selected.name, version: selected.version, ...destinationPayload(target), enableAfterInstall, operationId }), signal: controller.signal });
        if (!isInstallReceipt(result) || result.name !== installedTarget.name) {
          if (mounted.current) { setDetailError(t("nacos.pending")); setDetailErrorCode(null); }
          return;
        }
        if (!controller.signal.aborted) pendingDownloads.delete(downloadKey);
        if (!mounted.current) return;
        // An aborted transport may resolve after the Host commits. Never infer success.
        if (controller.signal.aborted) { setDetailError(t("error.nacos.cancelled")); setDetailErrorCode(null); return; }
        await complete(result, installedTarget);
      } catch (error) {
        if (isConfirmedRejection(error)) pendingDownloads.delete(downloadKey);
        if (mounted.current) {
          setDetailError(controller.signal.aborted ? t("error.nacos.cancelled") : translateError(t, error));
          setDetailErrorCode(controller.signal.aborted ? null : failureDetails(error).code ?? null);
        }
      } finally {
        operation.current = null;
        if (mounted.current) setInstalling(false);
      }
    }
    function close() {
      if (!operation.current) {
        detailEpoch.current++;
        diffEpoch.current++;
        diffController.current?.abort();
        setUpgradeOpen(false);
        setDiffData(null);
        setDiffError(null);
        setDiffErrorCode(null);
        setSelected(null);
        setDetail(null);
        setDetailError(null);
        setDetailErrorCode(null);
      }
    }
    function backToDetail() {
      if (operation.current) return;
      diffEpoch.current++;
      diffController.current?.abort();
      setUpgradeOpen(false);
      setDiffData(null);
      setDiffError(null);
      setDiffErrorCode(null);
    }
    function selectTarget(next: DestinationValue) {
      targetTouchedRef.current = true;
      setTarget(next);
    }
    function open(item: NacosSkill) {
      if (operation.current) return;
      diffEpoch.current++;
      diffController.current?.abort();
      setUpgradeOpen(false);
      setDiffData(null);
      setDiffError(null);
      setDiffErrorCode(null);
      targetTouchedRef.current = false;
      setEnableAfterInstall(true);
      setDetail(null); setDetailError(null); setDetailErrorCode(null); setDetailLoading(true); setTarget(defaultDestination()); setSelected(item);
    }
    function search(value = query) {
      setQuery(value);
      setRequested(previous => ({ query: value.trim(), page: 1, revision: previous.revision + 1, fresh: false }));
    }
    function refresh() { setRequested(previous => ({ ...previous, revision: previous.revision + 1, fresh: true })); }
    function refreshFromDetail() {
      if (operation.current) return;
      close();
      refresh();
    }
    const button = (key: string, onClick: () => void, disabled = false) => h(Button, { variant: "outline", size: "sm", onClick, disabled }, t(key));
    const state = (title: string, text: string, action?: React.ReactNode) => h("div", { className: "dssm-nacos-state", role: "status" },
      h("span", { className: "dssm-nacos-icon" }, icon("M4 5h6l2 2h8v12H4z")), h("strong", null, t(title)), h("p", null, text), action);

    const content = h("div", { key: "nacos", id: "dssm-scope-panel", role: "tabpanel", "aria-labelledby": "dssm-tab-repositories", className: "dssm-nacos" },
      h("style", null, nacosCss),
      h("div", { className: "dssm-nacos-heading" }, h("div", null, h("h3", null, t("nacos.title")), h("p", { className: "dssm-nacos-subtitle" }, t("nacos.subtitle")))),
      h("form", { className: "dssm-nacos-tools", onSubmit: (event: React.FormEvent) => { event.preventDefault(); if (!operation.current) search(); } },
        h("div", { className: "dssm-nacos-search" },
          h(Input, { value: query, maxLength: 100, placeholder: t("nacos.search"), "aria-label": t("nacos.search"), disabled: installing, onChange: (event: React.ChangeEvent<HTMLInputElement>) => setQuery(event.target.value) }),
          query || requested.query ? h(Button, { variant: "ghost", size: "sm", type: "button", "aria-label": t("nacos.clear"), disabled: installing, onClick: () => search("") }, icon("M6 6l12 12M18 6 6 18")) : null),
        h(Button, { variant: "outline", size: "sm", type: "submit", disabled: installing }, t("nacos.searchAction")),
        h(Button, { variant: "ghost", size: "sm", type: "button", className: "dssm-nacos-refresh" + (listLoading ? " is-loading" : ""), "aria-label": t("nacos.refreshAction"), title: t("nacos.refreshAction"), disabled: listLoading || installing, onClick: refresh }, icon("M20 7v5h-5M4 17v-5h5M5.5 7a7 7 0 0 1 12-1L20 9M4 15l2.5 3a7 7 0 0 0 12-1"))),
      notice ? h("div", { className: "dssm-nacos-notice" + (notice.warning ? " is-warning" : ""), role: "status" },
        h("span", null, notice.text), onNavigate ? button(notice.target.scope === "workspace" ? "nacos.openProject" : "nacos.openGlobal", () => onNavigate(notice.target), installing) : null) : null,
      listError ? page ? h("div", { className: "dssm-nacos-notice is-error", role: "alert" }, h("span", null, listError), button("nacos.retry", refresh, listLoading))
        : state("nacos.failedTitle", listError, button("nacos.retry", refresh, listLoading)) : null,
      listLoading && !page ? h("div", { role: "status", "aria-label": t("nacos.loading"), className: "dssm-nacos-grid" },
        [0, 1, 2].map(key => h("div", { key, className: "dssm-nacos-card dssm-nacos-skeleton", "aria-hidden": true }, h("span"), h("span"), h("span")))) : null,
      page?.configured === false ? state("nacos.unconfiguredTitle", t("nacos.unconfigured"), button("nacos.retry", refresh, listLoading)) : null,
      page?.configured ? h(react.Fragment, null,
        h("div", { className: "dssm-nacos-summary" },
          h("p", { className: "dssm-nacos-count", role: "status", "aria-live": "polite" },
            t(listing?.query ? "nacos.resultsFor" : "nacos.count", { count: page.items.length, query: listing?.query }), listLoading ? " · " + t("nacos.refreshing") : ""),
          h("span", { className: "dssm-nacos-sort" }, t("nacos.sortDownloads"))),
        !page.items.length && !listLoading ? state(listing?.query && !page.total ? "nacos.noResults" : "nacos.emptyTitle", t(listing?.query && !page.total ? "nacos.noResultsHint" : "nacos.empty"),
          listing?.query ? button("nacos.clear", () => search(""), installing) : button("btn.refresh", refresh, installing)) : null,
        h("div", { className: "dssm-nacos-grid", "aria-busy": listLoading }, page.items.map(item => h("article", { className: "dssm-nacos-card", key: item.name + ":" + item.version },
          h("div", { className: "dssm-nacos-card-head" },
            h("span", { className: "dssm-nacos-icon" }, icon("M14 3H6v18h12V7zM14 3v5h5M9 12h6M9 16h4")),
            h("h4", null, item.name), h("span", { className: "dssm-nacos-version" }, t("nacos.version", { version: item.version }))),
          h("p", { className: "dssm-nacos-description" }, item.description || t("nacos.noDescription")),
          downloadBadges(item),
          h("div", { className: "dssm-nacos-card-actions" },
            h("div", { className: "dssm-nacos-meta" },
              item.namespaceId ? h("span", { className: "dssm-nacos-namespace", title: t("nacos.namespace", { namespace: item.namespaceId }), "aria-label": t("nacos.namespace", { namespace: item.namespaceId }) },
                icon("M4 5h6l2 2h8v12H4z", 14), h("span", null, item.namespaceId)) : null,
              item.downloadCount !== undefined ? h("span", { className: "dssm-nacos-downloads", title: t("nacos.downloadCountHint"), "aria-label": t("nacos.downloadCount", { count: item.downloadCount }) + ". " + t("nacos.downloadCountHint") },
                icon("M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5", 14), t("nacos.downloadCount", { count: item.downloadCount.toLocaleString() })) : null),
            h(Button, { variant: "outline", size: "sm", disabled: installing, onClick: () => open(item) }, t("btn.detail")))))),
        page.page > 1 || page.total > page.pageSize ? h("nav", { className: "dssm-nacos-pagination", "aria-label": t("nacos.page", { page: page.page }) },
          button("nacos.previous", () => setRequested(previous => ({ ...previous, query: listing!.query, page: page.page - 1, fresh: false })), listLoading || installing || page.page <= 1),
          h("span", null, t("nacos.page", { page: page.page })),
          button("nacos.next", () => setRequested(previous => ({ ...previous, query: listing!.query, page: page.page + 1, fresh: false })), listLoading || installing || page.page * page.pageSize >= page.total)) : null) : null,
      selected && active && !upgradeOpen ? h(NacosDetailDialog, {
        Modal, Button, SourceSelect, t, selected, detail, loading: detailLoading, error: detailError, staleVersion: detailErrorCode === "error.nacos.notFound", installing,
        uncertain: detailUncertain, uncertainKind: upgradeUncertain ? "upgrade" : "download", checking,
        target, defaultWorkspace: preferredWorkspace, workspaces, roots, ready: destinationReady(target, workspaces, roots) && !installation, onTarget: selectTarget,
        installed, legacy: legacyInstall, updateAvailable: updateInfo, enableAfterInstall, installationStatus: installationStatusText, installationStatusKind,
        onNavigate: canNavigateCopy && onNavigate ? () => onNavigate({ name: selected.name, scope: target.scope === "workspace" ? "workspace" : "user", workspace: target.workspace }) : undefined,
        onReviewUpgrade: updateInfo ? loadDiff : undefined,
        onEnableAfterInstall: setEnableAfterInstall,
        onInstall: install, onClose: close, onCancel: () => operation.current?.abort(), onRetry: () => setDetailRevision(previous => previous + 1), onRefreshList: refreshFromDetail,
        onCheck: upgradeUncertain ? checkUpgradeResult : checkResult,
      }) : null,
      selected && active && upgradeOpen ? h(NacosUpgradeDialog, {
        Modal, Button, t, skillName: selected.name, targetLabel: targetDisplayLabel, diff: diffData, loading: diffLoading, error: diffError,
        stalePreview: diffErrorCode === "error.nacos.stalePreview", upgrading: installing, uncertain: upgradeUncertain, checking,
        confirmOverwrite, keepEnabled, onConfirmOverwrite: setConfirmOverwrite, onKeepEnabled: setKeepEnabled,
        onReloadDiff: loadDiff, onUpgrade: applyUpgrade, onBack: backToDetail, onClose: close,
        onCancel: () => operation.current?.abort(), onCheck: checkUpgradeResult,
      }) : null);
    return { content, actions: null };
  };
}
