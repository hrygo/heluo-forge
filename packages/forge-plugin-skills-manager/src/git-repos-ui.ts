import type * as React from "react";
import type { ApiCall, ModalProps, SourceSelectProps, Translate } from "./client-types.js";
import type { WorkspaceRow } from "./core.js";
import type { DestinationKit, DestinationValue, UserDestination } from "./destination-types.js";
import type {
  RepositoryCopyView,
  RepositoryDetailView,
  RepositoryListItem,
  RepositoryListView,
  RepositoryPreviewResult,
  RepositorySkillSummary,
} from "./types.js";
import { decodeOperationOutcome, isConfirmedRejection, isInstallReceipt } from "./api-errors.js";
import { gitReposCss } from "./git-repos-styles.js";
import { defaultMarketDestination, preferredProjectWorkspace } from "./manager-navigation.js";
import { SkillDocument } from "./nacos-detail.js";

export const gitReposLocales = {
  zh: {
    "scope.git-repos": "技能仓库",
    "gitRepos.addMenu": "从技能仓库拉取",
    "gitRepos.title": "技能仓库",
    "gitRepos.subtitle": "订阅支持 HTTP/HTTPS 域名的 Git 仓库（如 GitHub、Gitee 或自建 Git），按需拉取技能到本地。",
    "gitRepos.add": "添加仓库",
    "gitRepos.manage": "管理仓库",
    "gitRepos.refreshAll": "全部刷新",
    "gitRepos.refreshRepo": "刷新",
    "gitRepos.stop": "停止",
    "gitRepos.remove": "移除",
    "gitRepos.confirmRemove": "确定移除",
    "gitRepos.removeHint": "仅移除仓库订阅和本地扫描缓存，已安装到本地的技能文件会保留。",
    "gitRepos.loading": "正在读取技能仓库…",
    "gitRepos.failedTitle": "暂时无法读取技能仓库",
    "gitRepos.disabledTitle": "技能仓库功能已停用",
    "gitRepos.disabledDesc": "当前环境已通过配置停用外部 Git 技能仓库拉取；已安装的本地技能仍可在全局或项目技能页管理。",
    "gitRepos.emptyTitle": "尚未添加技能仓库",
    "gitRepos.emptyDesc": "添加 GitHub、Gitee 或其他支持 HTTP/HTTPS 域名的 Git 仓库地址，即可扫描仓库中的 Agent Skills 并安装到小原 Work 全局或已登记项目。",
    "gitRepos.search": "搜索技能名称或描述",
    "gitRepos.allRepos": "全部仓库",
    "gitRepos.allStatus": "全部状态",
    "gitRepos.status.available": "可安装",
    "gitRepos.status.installed": "已安装",
    "gitRepos.status.update": "有更新",
    "gitRepos.status.modified": "本地已修改",
    "gitRepos.status.conflict": "同名冲突",
    "gitRepos.status.invalid": "格式异常",
    "gitRepos.status.pending": "待确认",
    "gitRepos.status.unavailable": "目录暂不可用",
    "gitRepos.noMatch": "没有匹配的仓库技能，请调整筛选条件。",
    "gitRepos.unscanned": "尚未扫描该仓库，点击「刷新」拉取技能列表。",
    "gitRepos.emptyRepo": "该仓库下未发现包含 SKILL.md 的技能目录。",
    "gitRepos.skillCount": "{count} 个技能",
    "gitRepos.defaultBranch": "默认分支",
    "gitRepos.subdir": "目录：{subdir}",
    "gitRepos.noDescription": "暂无技能简介",
    "gitRepos.scanErrorPrefix": "上次刷新失败（保留此前扫描结果）：",
    "gitRepos.copyGlobal": "全局技能",
    "gitRepos.copyProject": "项目：{name}",
    "gitRepos.reviewUpdate": "审查更新",
    "gitRepos.rollback": "回退上一版",
    "gitRepos.uninstall": "卸载",
    "gitRepos.addTitle": "添加技能仓库",
    "gitRepos.urlLabel": "仓库地址",
    "gitRepos.urlPlaceholder": "例如 https://github.com/owner/repo、http://git.corp.example/org/repo 或 owner/repo",
    "gitRepos.urlHint": "支持 HTTP/HTTPS 域名仓库链接、owner/repo 简写，以及 /tree/分支/子目录 链接。",
    "gitRepos.refLabel": "分支或标签（可选）",
    "gitRepos.refPlaceholder": "留空使用仓库默认分支",
    "gitRepos.subdirLabel": "限定子目录（可选）",
    "gitRepos.subdirPlaceholder": "例如 skills 或 skills/my-skill",
    "gitRepos.addSubmit": "添加并扫描",
    "gitRepos.adding": "正在验证并扫描仓库…",
    "gitRepos.manageTitle": "管理已订阅仓库",
    "gitRepos.manageEmpty": "当前没有已订阅的技能仓库。",
    "gitRepos.detailLoading": "正在读取技能说明与资源列表…",
    "gitRepos.enableHint": "安装后保持停用，需在「全局技能」或「项目技能」页签手动启用。",
    "gitRepos.enableAfterInstall": "安装后自动启用（取消勾选则保持停用）",
    "gitRepos.localOnly": "本地修改不会上传到远程仓库。",
    "gitRepos.install": "安装到本地",
    "gitRepos.installing": "正在安装…",
    "gitRepos.installed": "已安装",
    "gitRepos.checkResult": "核对安装结果",
    "gitRepos.pending": "安装结果尚待确认，请核对结果或到「全局技能」或「项目技能」页签查看，勿重复安装。",
    "gitRepos.done": "已安装 {name}，当前为停用状态。",
    "gitRepos.doneEnabled": "已安装并启用 {name}。",
    "gitRepos.confirmed": "已确认 {name} 已安装，请在「全局技能」或「项目技能」页签查看当前启用状态。",
    "gitRepos.refreshWarning": "技能已安装且保持停用，但本地列表刷新失败。请刷新技能页，勿重复安装。",
    "gitRepos.refreshWarningEnabled": "技能已安装并启用，但本地列表刷新失败。请刷新技能页，勿重复安装。",
    "gitRepos.confirmedRefreshWarning": "已确认技能已安装，但本地列表刷新失败。请刷新技能页查看状态，勿重复安装。",
    "gitRepos.openGlobal": "前往全局技能",
    "gitRepos.openProject": "前往项目技能",
    "gitRepos.choose": "安装位置",
    "gitRepos.files": "完整资源（{count} 个文件）",
    "gitRepos.path": "查看本地保存路径",
    "gitRepos.global": "全局技能",
    "gitRepos.project": "项目技能",
    "gitRepos.chooseProject": "选择项目",
    "gitRepos.globalHint": "安装到当前用户的 DSH 全局技能目录，跨项目可用。",
    "gitRepos.globalUnavailable": "全局技能目录暂不可用，请刷新详情或选择项目。",
    "gitRepos.projectHint": "仅安装在所选项目目录中，文件可能随项目提交到代码库。",
    "gitRepos.noProjects": "暂无已登记项目。请先在侧栏添加工作区，或选择全局技能。",
    "gitRepos.projectUnavailable": "目录不可用",
    "gitRepos.cancelHint": "取消仅中止尚未落盘的安装；若本地写入已开始，请核对结果。",
    "gitRepos.invalidSkillHint": "该技能格式校验未通过，无法安装：",
    "gitRepos.previewUpdateTitle": "审查更新：{name}",
    "gitRepos.previewRollbackTitle": "审查回退：{name}",
    "gitRepos.previewLoading": "正在比对文件变更…",
    "gitRepos.previewTarget": "目标位置：{target}",
    "gitRepos.previewCommit": "目标提交：{commit}",
    "gitRepos.previewSummary": "变更概览：新增 {added} · 修改 {modified} · 删除 {removed}",
    "gitRepos.previewNoDiff": "本地文件与目标版本内容一致，仅更新版本记录。",
    "gitRepos.previewModifiedWarn": "检测到本地副本已被手动修改。继续操作前将先自动备份当前本地副本，再执行替换。",
    "gitRepos.previewConfirmOverwrite": "我已知晓并确认先备份本地修改再替换",
    "gitRepos.applyUpdate": "确认更新",
    "gitRepos.applyUpdateOverwrite": "备份并更新",
    "gitRepos.applyRollback": "确认回退",
    "gitRepos.applyRollbackOverwrite": "备份并回退",
    "gitRepos.applying": "正在替换…",
    "gitRepos.updated": "已更新技能 {name}（原版本已备份，可随时回退）。",
    "gitRepos.rolledBack": "已回退技能 {name} 到上一版本。",
    "gitRepos.uninstallTitle": "卸载仓库技能？",
    "gitRepos.uninstallDesc": "“{name}”将从「{target}」移入回收站，后续可在回收站恢复并保留仓库来源。",
    "gitRepos.uninstalling": "正在卸载…",
    "gitRepos.uninstalled": "已将技能 {name} 移入回收站。",
    "gitRepos.clearPending": "清除待确认状态",
    "gitRepos.clearingPending": "正在清除…",
    "gitRepos.pendingCleared": "已清除未完成的安装记录，现在可以重新安装。",
    "gitRepos.pendingRecovered": "已核实技能 {name} 已安装，列表已刷新。",
    "gitRepos.retry": "重试",
    "gitRepos.refreshed": "已刷新仓库 {repo}。",
    "gitRepos.removed": "已移除仓库订阅。",
    "error.repo.disabled": "技能仓库功能已通过配置停用。",
    "error.repo.busy": "该仓库正在刷新中，请稍候。",
    "error.repo.config": "技能仓库配置无效，请检查超时与体积配额设置。",
    "error.repo.url": "仓库地址无效。仅支持合法域名的 HTTP/HTTPS 仓库地址或 owner/repo，不支持 IP、localhost、本地路径、SSH 或包含凭据的链接。",
    "error.repo.auth": "该仓库需要鉴权或无权访问，请确认仓库公开可访问。",
    "error.repo.ref": "指定的分支或标签名称无效。",
    "error.repo.subdir": "指定的子目录路径无效。",
    "error.repo.noGit": "未检测到 Git 命令行工具，请先安装 Git 后重试。",
    "error.repo.network": "无法连接远程仓库，请检查网络、代理设置或仓库是否公开可访问。",
    "error.repo.timeout": "拉取仓库超时，请检查网络或缩小子目录范围后重试。",
    "error.repo.tooLarge": "仓库或技能体积超出安全配额限制。",
    "error.repo.transientTooLarge": "仓库临时下载体积超出安全配额限制。",
    "error.repo.disk": "可用磁盘空间不足，已中止拉取。",
    "error.repo.cancelled": "操作已取消；如涉及本地写入请核对结果。",
    "error.repo.duplicate": "该技能仓库已添加。",
    "error.repo.conflict": "同名技能已存在，不会覆盖本地文件。",
    "error.repo.notFound": "目标仓库或技能不存在，请刷新后重试。",
    "error.repo.cacheMissing": "仓库本地缓存缺失或已失效，请刷新该仓库后重试。",
    "error.repo.modified": "本地技能已修改，请先审查差异并确认备份后替换。",
    "error.repo.invalid": "仓库技能格式无效、包含不安全路径或与当前状态不匹配。",
    "error.repo.state": "仓库状态或本地备份操作失败，请检查磁盘权限后重试。",
    "error.repo.installState": "操作结果待确认，请刷新或核对本地技能状态，勿重复操作。",
    "error.repo.capacity": "本地存储容量受限，操作已中止。",
  },
  en: {
    "scope.git-repos": "Skill repositories",
    "gitRepos.addMenu": "Pull from skill repository",
    "gitRepos.title": "Skill repositories",
    "gitRepos.subtitle": "Subscribe to HTTP/HTTPS domain Git repositories (such as GitHub, Gitee, or self-hosted Git) and install skills locally.",
    "gitRepos.add": "Add repository",
    "gitRepos.manage": "Manage repositories",
    "gitRepos.refreshAll": "Refresh all",
    "gitRepos.refreshRepo": "Refresh",
    "gitRepos.stop": "Stop",
    "gitRepos.remove": "Remove",
    "gitRepos.confirmRemove": "Confirm remove",
    "gitRepos.removeHint": "Removes the repository subscription and local scan cache only. Installed local skills remain untouched.",
    "gitRepos.loading": "Loading skill repositories…",
    "gitRepos.failedTitle": "Could not load skill repositories",
    "gitRepos.disabledTitle": "Skill repositories disabled",
    "gitRepos.disabledDesc": "Pulling from external Git skill repositories is disabled by configuration. Installed skills remain manageable in global or project skills.",
    "gitRepos.emptyTitle": "No skill repositories yet",
    "gitRepos.emptyDesc": "Add a GitHub, Gitee, or other HTTP/HTTPS domain Git repository URL to scan Agent Skills and install them into XiaoYuan Work global or registered project skills.",
    "gitRepos.search": "Search skill names or descriptions",
    "gitRepos.allRepos": "All repositories",
    "gitRepos.allStatus": "All statuses",
    "gitRepos.status.available": "Available",
    "gitRepos.status.installed": "Installed",
    "gitRepos.status.update": "Update available",
    "gitRepos.status.modified": "Modified locally",
    "gitRepos.status.conflict": "Name conflict",
    "gitRepos.status.invalid": "Invalid",
    "gitRepos.status.pending": "Pending confirmation",
    "gitRepos.status.unavailable": "Unavailable",
    "gitRepos.noMatch": "No matching repository skills. Adjust your filters.",
    "gitRepos.unscanned": "This repository has not been scanned yet. Click Refresh to fetch its skills.",
    "gitRepos.emptyRepo": "No skill directories containing SKILL.md were found in this repository.",
    "gitRepos.skillCount": "{count} skills",
    "gitRepos.defaultBranch": "Default branch",
    "gitRepos.subdir": "Dir: {subdir}",
    "gitRepos.noDescription": "No description provided",
    "gitRepos.scanErrorPrefix": "Last refresh failed (keeping previous scan): ",
    "gitRepos.copyGlobal": "Global skills",
    "gitRepos.copyProject": "Project: {name}",
    "gitRepos.reviewUpdate": "Review update",
    "gitRepos.rollback": "Rollback",
    "gitRepos.uninstall": "Uninstall",
    "gitRepos.addTitle": "Add skill repository",
    "gitRepos.urlLabel": "Repository URL",
    "gitRepos.urlPlaceholder": "e.g. https://github.com/owner/repo, http://git.corp.example/org/repo, or owner/repo",
    "gitRepos.urlHint": "Supports HTTP/HTTPS domain URLs, owner/repo shorthand, and /tree/branch/subdir URLs.",
    "gitRepos.refLabel": "Branch or tag (optional)",
    "gitRepos.refPlaceholder": "Leave blank to use default branch",
    "gitRepos.subdirLabel": "Subdirectory (optional)",
    "gitRepos.subdirPlaceholder": "e.g. skills or skills/my-skill",
    "gitRepos.addSubmit": "Add and scan",
    "gitRepos.adding": "Verifying and scanning repository…",
    "gitRepos.manageTitle": "Manage subscribed repositories",
    "gitRepos.manageEmpty": "No subscribed skill repositories.",
    "gitRepos.detailLoading": "Loading skill instructions and files…",
    "gitRepos.enableHint": "Installed disabled. Enable manually in the Global skills or Project skills tab.",
    "gitRepos.enableAfterInstall": "Enable automatically after installing (uncheck to keep disabled)",
    "gitRepos.localOnly": "Local changes are never uploaded to the remote repository.",
    "gitRepos.install": "Install locally",
    "gitRepos.installing": "Installing…",
    "gitRepos.installed": "Installed",
    "gitRepos.checkResult": "Check install result",
    "gitRepos.pending": "Install result is unconfirmed. Check its status or open the Global skills or Project skills tab; do not install again.",
    "gitRepos.done": "Installed {name}, currently disabled.",
    "gitRepos.doneEnabled": "Installed and enabled {name}.",
    "gitRepos.confirmed": "Confirmed that {name} was installed. Check its enabled state in the Global skills or Project skills tab.",
    "gitRepos.refreshWarning": "Installed and disabled, but the local list could not refresh. Refresh the Global skills or Project skills tab; do not install again.",
    "gitRepos.refreshWarningEnabled": "Installed and enabled, but the local list could not refresh. Refresh the Global skills or Project skills tab; do not install again.",
    "gitRepos.confirmedRefreshWarning": "Install confirmed, but the local list could not refresh. Refresh the Global skills or Project skills tab; do not install again.",
    "gitRepos.openGlobal": "Go to global skills",
    "gitRepos.openProject": "Go to project skills",
    "gitRepos.choose": "Install destination",
    "gitRepos.files": "Complete resources ({count} files)",
    "gitRepos.path": "Show local save path",
    "gitRepos.global": "Global skills",
    "gitRepos.project": "Project skills",
    "gitRepos.chooseProject": "Select a project",
    "gitRepos.globalHint": "Save to your DSH global skills for use across projects.",
    "gitRepos.globalUnavailable": "Global skills directory unavailable. Reload details or choose a project.",
    "gitRepos.projectHint": "Available in this project only. Files may be committed with the project.",
    "gitRepos.noProjects": "No registered projects. Add a workspace in the sidebar or choose global skills.",
    "gitRepos.projectUnavailable": "Directory unavailable",
    "gitRepos.cancelHint": "Cancellation stops uncommitted installs. If a local write has started, check local skills.",
    "gitRepos.invalidSkillHint": "This skill failed validation and cannot be installed:",
    "gitRepos.previewUpdateTitle": "Review update: {name}",
    "gitRepos.previewRollbackTitle": "Review rollback: {name}",
    "gitRepos.previewLoading": "Comparing file changes…",
    "gitRepos.previewTarget": "Destination: {target}",
    "gitRepos.previewCommit": "Target commit: {commit}",
    "gitRepos.previewSummary": "Changes: +{added} added · ~{modified} modified · -{removed} removed",
    "gitRepos.previewNoDiff": "Local files already match the target version. Only version metadata will update.",
    "gitRepos.previewModifiedWarn": "Local modifications detected. Your current local copy will be backed up automatically before replacement.",
    "gitRepos.previewConfirmOverwrite": "I understand and confirm backing up local edits before replacing",
    "gitRepos.applyUpdate": "Apply update",
    "gitRepos.applyUpdateOverwrite": "Backup and update",
    "gitRepos.applyRollback": "Apply rollback",
    "gitRepos.applyRollbackOverwrite": "Backup and rollback",
    "gitRepos.applying": "Applying…",
    "gitRepos.updated": "Updated {name} (previous copy backed up for rollback).",
    "gitRepos.rolledBack": "Rolled back {name} to the previous version.",
    "gitRepos.uninstallTitle": "Uninstall repository skill?",
    "gitRepos.uninstallDesc": "“{name}” will be moved from “{target}” to Trash. You can restore it later with its repository provenance.",
    "gitRepos.uninstalling": "Uninstalling…",
    "gitRepos.uninstalled": "Moved {name} to Trash.",
    "gitRepos.clearPending": "Clear pending state",
    "gitRepos.clearingPending": "Clearing…",
    "gitRepos.pendingCleared": "Cleared the incomplete install record. You can install again.",
    "gitRepos.pendingRecovered": "Confirmed {name} is installed and refreshed the list.",
    "gitRepos.retry": "Retry",
    "gitRepos.refreshed": "Refreshed {repo}.",
    "gitRepos.removed": "Removed repository subscription.",
    "error.repo.disabled": "Skill repositories are disabled by configuration.",
    "error.repo.busy": "This repository is already refreshing.",
    "error.repo.config": "Invalid skill repository configuration. Check timeout and size quota settings.",
    "error.repo.url": "Invalid repository URL. Only valid domain HTTP/HTTPS URLs or owner/repo shorthand are accepted; IP addresses, localhost, local paths, SSH, and embedded credentials are rejected.",
    "error.repo.auth": "This repository requires authentication or access is denied. Confirm it is publicly accessible.",
    "error.repo.ref": "Invalid branch or tag reference.",
    "error.repo.subdir": "Invalid subdirectory path.",
    "error.repo.noGit": "Git CLI was not found. Install Git and try again.",
    "error.repo.network": "Could not reach the remote repository. Check network, proxy, or repository visibility.",
    "error.repo.timeout": "Repository fetch timed out. Retry or narrow the subdirectory.",
    "error.repo.tooLarge": "Repository or skill exceeds the safety size quota.",
    "error.repo.transientTooLarge": "Temporary repository download exceeds the safety quota.",
    "error.repo.disk": "Insufficient free disk space to fetch repository.",
    "error.repo.cancelled": "Operation cancelled. Check local skills if a write had started.",
    "error.repo.duplicate": "This skill repository has already been added.",
    "error.repo.conflict": "A skill with this name already exists and will not be overwritten.",
    "error.repo.notFound": "Repository or skill was not found. Refresh and try again.",
    "error.repo.cacheMissing": "Local repository cache is missing or stale. Refresh the repository and try again.",
    "error.repo.modified": "Local skill has been modified. Review changes and confirm backup before replacing.",
    "error.repo.invalid": "Invalid repository skill, unsafe path, or stale state.",
    "error.repo.state": "Repository state or backup failed. Check disk permissions and retry.",
    "error.repo.installState": "Operation outcome is unconfirmed. Refresh and check local skills before retrying.",
    "error.repo.capacity": "Local storage limit reached.",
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
  translateError: (t: Translate, payload: unknown) => string;
  renderBrandIcon: (url?: string | null, repo?: string | null) => React.ReactNode;
}

export interface GitInstalledTarget {
  name: string;
  scope: "user" | "workspace";
  workspace: string;
}

interface Options {
  active: boolean;
  pendingMutation?: boolean;
  sessionDirectory?: string;
  t: Translate;
  onInstalled?: (target: GitInstalledTarget) => unknown;
  onNavigate?: (target: GitInstalledTarget) => void;
}

interface SelectedSkill {
  repo: RepositoryListItem;
  skill: RepositorySkillSummary;
}

interface ReviewTarget {
  repo: RepositoryListItem;
  skill: RepositorySkillSummary;
  copy: RepositoryCopyView;
  rollback: boolean;
}

interface UninstallTarget {
  repo: RepositoryListItem;
  skill: RepositorySkillSummary;
  copy: RepositoryCopyView;
}

function samePath(left: string, right: string) {
  return /^[A-Za-z]:|^\\\\/.test(left)
    ? left.replace(/\\/g, "/").toLowerCase() === right.replace(/\\/g, "/").toLowerCase()
    : left === right;
}

function shortCommit(commit: string | null | undefined) {
  return commit ? commit.slice(0, 7) : "";
}

function workspaceBasename(workspacePath: string) {
  const trimmed = workspacePath.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || workspacePath;
}

export function createGitReposUI({
  react,
  Modal,
  Input,
  Button,
  SourceSelect,
  destination,
  api,
  headers,
  translateError,
  renderBrandIcon,
}: Dependencies) {
  const h = react.createElement;
  const pendingInstalls = new Map<string, { id: string; target: GitInstalledTarget }>();
  const { defaultDestination, destinationPayload, destinationReady } = destination;
  const chevron = (open: boolean) =>
    h(
      "svg",
      { className: open ? "dssm-fold-chevron is-open" : "dssm-fold-chevron", viewBox: "0 0 12 12", width: 12, height: 12, "aria-hidden": true },
      h("path", { d: "M3 4.5L6 7.5L9 4.5", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" }),
    );

  return function useGitReposUI({ active, pendingMutation, sessionDirectory, t, onInstalled, onNavigate }: Options) {
    const [listing, setListing] = react.useState<RepositoryListView | null>(null);
    const [listLoading, setListLoading] = react.useState(false);
    const [listError, setListError] = react.useState<string | null>(null);
    const [notice, setNotice] = react.useState<{ text: string; target?: GitInstalledTarget; warning?: boolean } | null>(null);

    const [searchQuery, setSearchQuery] = react.useState("");
    const [repoFilter, setRepoFilter] = react.useState("");
    const [statusFilter, setStatusFilter] = react.useState("");
    const [collapsed, setCollapsed] = react.useState<Record<string, boolean>>({});

    // Add repository modal state
    const [addOpen, setAddOpen] = react.useState(false);
    const [addUrl, setAddUrl] = react.useState("");
    const [addRef, setAddRef] = react.useState("");
    const [addSubdir, setAddSubdir] = react.useState("");
    const [addBusy, setAddBusy] = react.useState(false);
    const [addError, setAddError] = react.useState<string | null>(null);

    // Manage repositories modal state
    const [manageOpen, setManageOpen] = react.useState(false);
    const [confirmRemoveId, setConfirmRemoveId] = react.useState<string | null>(null);
    const [removingId, setRemovingId] = react.useState<string | null>(null);

    // Refresh tracking
    const [refreshingIds, setRefreshingIds] = react.useState<Record<string, boolean>>({});
    const refreshControllers = react.useRef<Map<string, AbortController>>(new Map());
    const addController = react.useRef<AbortController | null>(null);

    // Detail & Install modal state
    const [selected, setSelected] = react.useState<SelectedSkill | null>(null);
    const [detail, setDetail] = react.useState<RepositoryDetailView | null>(null);
    const [detailLoading, setDetailLoading] = react.useState(false);
    const [detailError, setDetailError] = react.useState<string | null>(null);
    const [detailRevision, setDetailRevision] = react.useState(0);
    const [target, setTarget] = react.useState<DestinationValue>(defaultDestination);
    const [workspaces, setWorkspaces] = react.useState<WorkspaceRow[]>([]);
    const [roots, setRoots] = react.useState<UserDestination[]>([]);
    const [installing, setInstalling] = react.useState(false);
    const [enableAfterInstall, setEnableAfterInstall] = react.useState(true);
    const [checking, setChecking] = react.useState(false);
    const [, setOperationRevision] = react.useState(0);

    // Phase 2 Review (Update / Rollback) modal state
    const [reviewTarget, setReviewTarget] = react.useState<ReviewTarget | null>(null);
    const [preview, setPreview] = react.useState<RepositoryPreviewResult | null>(null);
    const [previewLoading, setPreviewLoading] = react.useState(false);
    const [previewError, setPreviewError] = react.useState<string | null>(null);
    const [confirmOverwrite, setConfirmOverwrite] = react.useState(false);
    const [applyingUpdate, setApplyingUpdate] = react.useState(false);

    // Phase 2 Uninstall confirm modal state
    const [uninstallTarget, setUninstallTarget] = react.useState<UninstallTarget | null>(null);
    const [uninstalling, setUninstalling] = react.useState(false);
    const [uninstallError, setUninstallError] = react.useState<string | null>(null);
    const [clearingPendingKey, setClearingPendingKey] = react.useState<string | null>(null);

    const listEpoch = react.useRef(0);
    const detailEpoch = react.useRef(0);
    const reviewEpoch = react.useRef(0);
    const installController = react.useRef<AbortController | null>(null);
    const reviewController = react.useRef<AbortController | null>(null);
    const mounted = react.useRef(true);
    const targetTouchedRef = react.useRef(false);
    const sessionDirectoryRef = react.useRef(sessionDirectory || "");
    sessionDirectoryRef.current = sessionDirectory || "";
    const preferredWorkspace = preferredProjectWorkspace(workspaces, sessionDirectory);

    react.useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
        installController.current?.abort();
        reviewController.current?.abort();
        addController.current?.abort();
        for (const controller of refreshControllers.current.values()) controller.abort();
        refreshControllers.current.clear();
      };
    }, []);

    const loadRepos = react.useCallback(async () => {
      const epoch = ++listEpoch.current;
      setListLoading(true);
      setListError(null);
      try {
        const [data, projects] = await Promise.all([
          api("/repos"),
          api("/workspaces").catch(() => null),
        ]);
        if (mounted.current && epoch === listEpoch.current) {
          setListing(data);
          if (projects?.items) setWorkspaces(projects.items);
        }
      } catch (caught) {
        if (mounted.current && epoch === listEpoch.current) setListError(translateError(t, caught));
      } finally {
        if (mounted.current && epoch === listEpoch.current) setListLoading(false);
      }
    }, [api, t, translateError]);

    react.useEffect(() => {
      if (!pendingMutation) return;
      reviewEpoch.current++;
      reviewController.current?.abort();
      reviewController.current = null;
      setReviewTarget(null);
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      setUninstallTarget(null);
      setUninstallError(null);
    }, [pendingMutation]);

    react.useEffect(() => {
      if (!active) {
        installController.current?.abort();
        reviewController.current?.abort();
        return;
      }
      loadRepos();
    }, [active, loadRepos]);

    react.useEffect(() => {
      if (!selected || !active) return;
      const controller = new AbortController();
      const epoch = ++detailEpoch.current;
      setDetail(null);
      setRoots([]);
      setDetailLoading(true);
      setDetailError(null);
      Promise.all([
        api("/repos/detail", {
          method: "POST",
          headers,
          body: JSON.stringify({ id: selected.repo.id, path: selected.skill.path }),
          signal: controller.signal,
        }),
        api("/workspaces", { signal: controller.signal }),
        api("/state", { signal: controller.signal }),
      ])
        .then(([value, projects, localState]) => {
          if (!mounted.current || epoch !== detailEpoch.current || controller.signal.aborted) return;
          setDetail(value);
          setWorkspaces(projects.items);
          setRoots(
            localState.roots
              .filter((root) => root.key === "dsh")
              .map((root) => ({ key: "dsh", path: root.path, label: "DSH", available: root.mutable !== false })),
          );
          if (!targetTouchedRef.current) {
            setTarget(defaultMarketDestination(projects.items, sessionDirectoryRef.current));
          }
        })
        .catch((caught) => {
          if (mounted.current && epoch === detailEpoch.current && !controller.signal.aborted) {
            setDetailError(translateError(t, caught));
          }
        })
        .finally(() => {
          if (mounted.current && epoch === detailEpoch.current && !controller.signal.aborted) {
            setDetailLoading(false);
          }
        });
      return () => {
        detailEpoch.current++;
        controller.abort();
      };
    }, [selected, active, detailRevision]);

    // Derived install modal status
    const installKey = JSON.stringify([selected?.repo.id, selected?.skill.path, target.scope, target.workspace]);
    const pendingInstall = pendingInstalls.get(installKey);
    const uncertain = !!pendingInstall && !installing;
    react.useEffect(() => {
      if (!active || !selected || !detail || installing || uncertain || targetTouchedRef.current || !sessionDirectory || !workspaces.length) return;
      setTarget(defaultMarketDestination(workspaces, sessionDirectory));
    }, [active, selected, detail, installing, uncertain, sessionDirectory, workspaces]);
    const chosenWorkspace = workspaces.find((row) => row.registeredPaths[0] === target.workspace);
    const workspacePath = chosenWorkspace?.projectRoot || chosenWorkspace?.path;
    const matchedCopy = detail?.installations?.find((item) =>
      target.scope === "workspace"
        ? !!item.installedWorkspace && !!workspacePath && samePath(item.installedWorkspace, workspacePath)
        : item.installedWorkspace === undefined,
    );
    const alreadyInstalled = matchedCopy?.state === "installed" || matchedCopy?.state === "update" || matchedCopy?.state === "modified";

    function copyTargetLabel(copy: RepositoryCopyView) {
      if (!copy.installedWorkspace) return t("gitRepos.copyGlobal");
      return t("gitRepos.copyProject", { name: workspaceBasename(copy.installedWorkspace) });
    }

    function registeredWorkspaceFor(installedWorkspace?: string) {
      if (!installedWorkspace) return undefined;
      const matched =
        workspaces.find((row) => row.available && row.registeredPaths[0] && samePath(row.projectRoot || row.path, installedWorkspace)) ||
        workspaces.find((row) => row.registeredPaths[0] && samePath(row.projectRoot || row.path, installedWorkspace));
      return matched?.registeredPaths[0] || installedWorkspace;
    }

    function pendingCopyKey(repoId: string, skillPath: string, installedWorkspace?: string) {
      return JSON.stringify([repoId, skillPath, installedWorkspace || ""]);
    }

    function stopRepoRefresh(id: string) {
      const controller = refreshControllers.current.get(id);
      if (controller) {
        controller.abort();
        refreshControllers.current.delete(id);
      }
    }

    async function refreshOneRepo(repo: RepositoryListItem, silentNotice = false) {
      if (refreshControllers.current.has(repo.id)) return;
      const controller = new AbortController();
      refreshControllers.current.set(repo.id, controller);
      setRefreshingIds((prev) => ({ ...prev, [repo.id]: true }));
      try {
        const updated = await api("/repos/refresh", {
          method: "POST",
          headers,
          body: JSON.stringify({ id: repo.id }),
          signal: controller.signal,
        });
        if (!mounted.current) return;
        await loadRepos();
        if (!silentNotice) {
          if (updated.error) {
            setNotice({ text: translateError(t, updated.error), warning: true });
          } else {
            setNotice({ text: t("gitRepos.refreshed", { repo: `${repo.owner}/${repo.name}` }) });
          }
        }
      } catch (caught) {
        if (mounted.current && !controller.signal.aborted) {
          setNotice({ text: translateError(t, caught), warning: true });
        }
      } finally {
        refreshControllers.current.delete(repo.id);
        if (mounted.current) {
          setRefreshingIds((prev) => {
            const next = { ...prev };
            delete next[repo.id];
            return next;
          });
        }
      }
    }

    async function refreshAllRepos() {
      const repos = listing?.repositories || [];
      for (const repo of repos) {
        if (!mounted.current) break;
        await refreshOneRepo(repo, true);
      }
    }

    async function submitAddRepo() {
      if (addBusy || !addUrl.trim()) return;
      const controller = new AbortController();
      addController.current = controller;
      setAddBusy(true);
      setAddError(null);
      try {
        const added = await api("/repos/add", {
          method: "POST",
          headers,
          body: JSON.stringify({
            url: addUrl.trim(),
            ...(addRef.trim() ? { ref: addRef.trim() } : {}),
            ...(addSubdir.trim() ? { subdirectory: addSubdir.trim() } : {}),
          }),
          signal: controller.signal,
        });
        if (!mounted.current) return;
        // Immediately trigger initial scan after subscription
        refreshControllers.current.set(added.id, controller);
        setRefreshingIds((prev) => ({ ...prev, [added.id]: true }));
        try {
          const refreshed = await api("/repos/refresh", {
            method: "POST",
            headers,
            body: JSON.stringify({ id: added.id }),
            signal: controller.signal,
          });
          if (!mounted.current) return;
          if (refreshed.error) {
            setNotice({ text: translateError(t, refreshed.error), warning: true });
          } else {
            setNotice({ text: t("gitRepos.refreshed", { repo: `${added.owner}/${added.name}` }) });
          }
        } catch (scanCaught) {
          if (mounted.current && !controller.signal.aborted) {
            setNotice({ text: translateError(t, scanCaught), warning: true });
          }
        } finally {
          if (refreshControllers.current.get(added.id) === controller) {
            refreshControllers.current.delete(added.id);
          }
          if (mounted.current) {
            setRefreshingIds((prev) => {
              const next = { ...prev };
              delete next[added.id];
              return next;
            });
          }
        }
        if (mounted.current) {
          setAddOpen(false);
          setAddUrl("");
          setAddRef("");
          setAddSubdir("");
          await loadRepos();
        }
      } catch (caught) {
        if (mounted.current) {
          setAddError(controller.signal.aborted ? t("error.repo.cancelled") : translateError(t, caught));
        }
      } finally {
        addController.current = null;
        if (mounted.current) setAddBusy(false);
      }
    }

    async function removeRepo(id: string) {
      if (removingId) return;
      stopRepoRefresh(id);
      setRemovingId(id);
      try {
        await api("/repos/remove", { method: "POST", headers, body: JSON.stringify({ id }) });
        if (!mounted.current) return;
        setConfirmRemoveId(null);
        setNotice({ text: t("gitRepos.removed") });
        await loadRepos();
      } catch (caught) {
        if (mounted.current) setNotice({ text: translateError(t, caught), warning: true });
      } finally {
        if (mounted.current) setRemovingId(null);
      }
    }

    async function completeInstall(result: { name: string; enabled?: boolean }, installedTarget: GitInstalledTarget, reconciled = false) {
      setSelected(null);
      setDetail(null);
      const completed = { ...installedTarget, name: result.name };
      const enabled = !reconciled && result.enabled === true;
      setNotice({ text: t(reconciled ? "gitRepos.confirmed" : enabled ? "gitRepos.doneEnabled" : "gitRepos.done", { name: result.name }), target: completed });
      await loadRepos();
      try {
        await onInstalled?.(completed);
      } catch {
        if (mounted.current) {
          setNotice({
            text: t(reconciled ? "gitRepos.confirmedRefreshWarning" : enabled ? "gitRepos.refreshWarningEnabled" : "gitRepos.refreshWarning"),
            target: completed,
            warning: true,
          });
        }
      }
    }

    async function checkInstallResult() {
      if (!pendingInstall || checking) return;
      const epoch = detailEpoch.current;
      setChecking(true);
      try {
        const outcome = decodeOperationOutcome(
          await api(`/repos/install-status?operationId=${encodeURIComponent(pendingInstall.id)}`),
          (result): result is { name: string; root: string } => isInstallReceipt(result) && result.name === pendingInstall.target.name,
        );
        if (outcome.state === "pending") {
          if (mounted.current && detailEpoch.current === epoch) setDetailError(t("gitRepos.pending"));
          return;
        }
        pendingInstalls.delete(installKey);
        if (!mounted.current || detailEpoch.current !== epoch) return;
        setOperationRevision((prev) => prev + 1);
        if (outcome.state === "succeeded") await completeInstall(outcome.result, pendingInstall.target, true);
        else setDetailError(translateError(t, outcome.failure));
      } catch {
        if (mounted.current && detailEpoch.current === epoch) setDetailError(t("gitRepos.pending"));
      } finally {
        if (mounted.current) setChecking(false);
      }
    }

    async function performInstall() {
      if (!selected || !detail || !detail.valid || installController.current || uncertain || matchedCopy || !destinationReady(target, workspaces, roots)) return;
      const controller = new AbortController();
      const installedTarget: GitInstalledTarget = {
        name: selected.skill.name,
        scope: target.scope === "workspace" ? "workspace" : "user",
        workspace: target.workspace,
      };
      const operationId = crypto.randomUUID();
      pendingInstalls.set(installKey, { id: operationId, target: installedTarget });
      installController.current = controller;
      setInstalling(true);
      setDetailError(null);
      try {
        const result = await api("/repos/install", {
          method: "POST",
          headers,
          body: JSON.stringify({
            id: selected.repo.id,
            path: selected.skill.path,
            ...destinationPayload(target),
            enableAfterInstall,
            operationId,
          }),
          signal: controller.signal,
        });
        if (!isInstallReceipt(result) || result.name !== installedTarget.name) {
          if (mounted.current) setDetailError(t("gitRepos.pending"));
          return;
        }
        if (!controller.signal.aborted) pendingInstalls.delete(installKey);
        if (!mounted.current) return;
        if (controller.signal.aborted) {
          setDetailError(t("error.repo.cancelled"));
          return;
        }
        await completeInstall(result, installedTarget);
      } catch (caught) {
        if (isConfirmedRejection(caught)) pendingInstalls.delete(installKey);
        if (mounted.current) {
          setDetailError(controller.signal.aborted ? t("error.repo.cancelled") : translateError(t, caught));
        }
      } finally {
        installController.current = null;
        if (mounted.current) setInstalling(false);
      }
    }

    function closeReview() {
      if (applyingUpdate) return;
      reviewEpoch.current++;
      reviewController.current?.abort();
      reviewController.current = null;
      setReviewTarget(null);
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
    }

    async function openReview(repo: RepositoryListItem, skill: RepositorySkillSummary, copy: RepositoryCopyView, rollback: boolean) {
      reviewController.current?.abort();
      const controller = new AbortController();
      reviewController.current = controller;
      const epoch = ++reviewEpoch.current;
      setReviewTarget({ repo, skill, copy, rollback });
      setPreview(null);
      setPreviewError(null);
      setConfirmOverwrite(false);
      setPreviewLoading(true);
      try {
        const resolvedWorkspace = registeredWorkspaceFor(copy.installedWorkspace);
        const result = await api("/repos/preview", {
          method: "POST",
          headers,
          body: JSON.stringify({
            id: repo.id,
            path: skill.path,
            root: "dsh",
            ...(resolvedWorkspace ? { workspace: resolvedWorkspace } : {}),
            rollback,
          }),
          signal: controller.signal,
        });
        if (mounted.current && epoch === reviewEpoch.current && !controller.signal.aborted) {
          setPreview(result);
        }
      } catch (caught) {
        if (mounted.current && epoch === reviewEpoch.current && !controller.signal.aborted) {
          setPreviewError(translateError(t, caught));
        }
      } finally {
        if (reviewController.current === controller) reviewController.current = null;
        if (mounted.current && epoch === reviewEpoch.current && !controller.signal.aborted) {
          setPreviewLoading(false);
        }
      }
    }

    async function applyReview() {
      if (!reviewTarget || !preview || applyingUpdate) return;
      if (preview.localModified && !confirmOverwrite) return;
      setApplyingUpdate(true);
      setPreviewError(null);
      try {
        const resolvedWorkspace = registeredWorkspaceFor(reviewTarget.copy.installedWorkspace);
        const endpoint = reviewTarget.rollback ? "/repos/rollback" : "/repos/update";
        await api(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({
            id: reviewTarget.repo.id,
            path: reviewTarget.skill.path,
            root: "dsh",
            ...(resolvedWorkspace ? { workspace: resolvedWorkspace } : {}),
            token: preview.token,
            overwrite: preview.localModified ? confirmOverwrite : false,
          }),
        });
        if (!mounted.current) return;
        const doneName = reviewTarget.skill.name;
        const isRollback = reviewTarget.rollback;
        const syncTarget: GitInstalledTarget = {
          name: doneName,
          scope: resolvedWorkspace ? "workspace" : "user",
          workspace: resolvedWorkspace || "",
        };
        setReviewTarget(null);
        setPreview(null);
        setNotice({ text: t(isRollback ? "gitRepos.rolledBack" : "gitRepos.updated", { name: doneName }), target: syncTarget });
        await loadRepos();
        await Promise.resolve(onInstalled?.(syncTarget)).catch(() => undefined);
      } catch (caught) {
        if (mounted.current) setPreviewError(translateError(t, caught));
      } finally {
        if (mounted.current) setApplyingUpdate(false);
      }
    }

    async function confirmUninstall() {
      if (!uninstallTarget || uninstalling) return;
      setUninstalling(true);
      setUninstallError(null);
      try {
        const resolvedWorkspace = registeredWorkspaceFor(uninstallTarget.copy.installedWorkspace);
        await api("/repos/uninstall", {
          method: "POST",
          headers,
          body: JSON.stringify({
            id: uninstallTarget.repo.id,
            path: uninstallTarget.skill.path,
            root: "dsh",
            ...(resolvedWorkspace ? { workspace: resolvedWorkspace } : {}),
          }),
        });
        if (!mounted.current) return;
        const removedName = uninstallTarget.skill.name;
        const syncTarget: GitInstalledTarget = {
          name: removedName,
          scope: resolvedWorkspace ? "workspace" : "user",
          workspace: resolvedWorkspace || "",
        };
        setUninstallTarget(null);
        setNotice({ text: t("gitRepos.uninstalled", { name: removedName }) });
        await loadRepos();
        await Promise.resolve(onInstalled?.(syncTarget)).catch(() => undefined);
      } catch (caught) {
        if (mounted.current) setUninstallError(translateError(t, caught));
      } finally {
        if (mounted.current) setUninstalling(false);
      }
    }

    async function clearPendingCopy(repo: RepositoryListItem, skill: RepositorySkillSummary, copy: RepositoryCopyView) {
      const key = pendingCopyKey(repo.id, skill.path, copy.installedWorkspace);
      if (clearingPendingKey) return;
      setClearingPendingKey(key);
      setDetailError(null);
      try {
        const resolvedWorkspace = registeredWorkspaceFor(copy.installedWorkspace);
        const result = await api("/repos/clear-pending", {
          method: "POST",
          headers,
          body: JSON.stringify({
            id: repo.id,
            path: skill.path,
            root: "dsh",
            ...(resolvedWorkspace ? { workspace: resolvedWorkspace } : {}),
          }),
        });
        if (!mounted.current) return;
        for (const [pendingKey, entry] of pendingInstalls.entries()) {
          if (
            entry.target.name === skill.name &&
            (copy.installedWorkspace
              ? entry.target.scope === "workspace" &&
                (!resolvedWorkspace || samePath(entry.target.workspace, resolvedWorkspace) || samePath(entry.target.workspace, copy.installedWorkspace))
              : entry.target.scope === "user")
          ) {
            pendingInstalls.delete(pendingKey);
          }
        }
        setOperationRevision((prev) => prev + 1);
        const isCurrentDetail = selected && selected.repo.id === repo.id && selected.skill.path === skill.path;
        if (result.recovered) {
          const syncTarget: GitInstalledTarget = {
            name: result.name || skill.name,
            scope: resolvedWorkspace ? "workspace" : "user",
            workspace: resolvedWorkspace || "",
          };
          setNotice({ text: t("gitRepos.pendingRecovered", { name: result.name || skill.name }), target: syncTarget });
          await loadRepos();
          if (isCurrentDetail) setDetailRevision((prev) => prev + 1);
          await Promise.resolve(onInstalled?.(syncTarget)).catch(() => undefined);
        } else {
          setNotice({ text: t("gitRepos.pendingCleared") });
          await loadRepos();
          if (isCurrentDetail) setDetailRevision((prev) => prev + 1);
        }
      } catch (caught) {
        if (mounted.current) {
          const message = translateError(t, caught);
          if (selected && selected.repo.id === repo.id && selected.skill.path === skill.path) setDetailError(message);
          else setNotice({ text: message, warning: true });
        }
      } finally {
        if (mounted.current) setClearingPendingKey(null);
      }
    }

    function openAddModal() {
      setAddError(null);
      setAddOpen(true);
    }

    function openDetail(repo: RepositoryListItem, skill: RepositorySkillSummary) {
      if (installController.current) return;
      targetTouchedRef.current = false;
      setEnableAfterInstall(true);
      setDetail(null);
      setDetailError(null);
      setDetailLoading(true);
      setTarget(defaultMarketDestination(workspaces, sessionDirectoryRef.current));
      setSelected({ repo, skill });
    }

    function closeDetail() {
      if (installController.current) return;
      detailEpoch.current++;
      setSelected(null);
      setDetail(null);
    }

    const repos = listing?.repositories || [];
    const isEnabled = listing ? listing.enabled : true;
    const anyRefreshing = Object.keys(refreshingIds).length > 0;
    const normalizedQuery = searchQuery.trim().toLowerCase();

    const filteredRepos = repos
      .filter((repo) => !repoFilter || repo.id === repoFilter)
      .map((repo) => {
        const skills = repo.skills.filter((skill) => {
          if (statusFilter === "modified") {
            if (!skill.installations.some((copy) => copy.state === "modified")) return false;
          } else if (statusFilter && skill.status !== statusFilter) {
            return false;
          }
          if (!normalizedQuery) return true;
          return (
            skill.name.toLowerCase().includes(normalizedQuery) ||
            skill.description.toLowerCase().includes(normalizedQuery) ||
            skill.path.toLowerCase().includes(normalizedQuery)
          );
        });
        return { repo, skills };
      })
      .filter(({ repo, skills }) => (!normalizedQuery && !statusFilter) || skills.length > 0 || (repo.error !== null && !normalizedQuery && !statusFilter));

    const repoFilterOptions = [
      { value: "", label: t("gitRepos.allRepos") },
      ...repos.map((repo) => ({ value: repo.id, label: `${repo.owner}/${repo.name}` })),
    ];

    const statusFilterOptions = [
      { value: "", label: t("gitRepos.allStatus") },
      { value: "available", label: t("gitRepos.status.available") },
      { value: "installed", label: t("gitRepos.status.installed") },
      { value: "update", label: t("gitRepos.status.update") },
      { value: "modified", label: t("gitRepos.status.modified") },
      { value: "conflict", label: t("gitRepos.status.conflict") },
      { value: "invalid", label: t("gitRepos.status.invalid") },
    ];

    const detailSavePath = (() => {
      if (target.scope === "workspace") {
        if (!chosenWorkspace?.available || !workspacePath) return "";
        return workspacePath.replace(/[\\/]+$/, "") + (workspacePath.includes("\\") ? "\\.dsh\\skills" : "/.dsh/skills");
      }
      return roots.find((root) => root.key === "dsh")?.path || "";
    })();

    const content = h(
      "div",
      {
        key: "git-repos",
        id: "dssm-scope-panel",
        role: "tabpanel",
        "aria-labelledby": "dssm-tab-git-repos",
        className: "dssm-git",
      },
      h("style", null, gitReposCss),
      h(
        "div",
        { className: "dssm-git-heading" },
        h(
          "div",
          null,
          h("h3", null, t("gitRepos.title")),
          h("p", { className: "dssm-git-subtitle" }, t("gitRepos.subtitle")),
        ),
        isEnabled
          ? h(
              "div",
              { className: "dssm-git-head-actions" },
              repos.length > 0
                ? h(Button, { variant: "outline", size: "sm", disabled: anyRefreshing || listLoading, onClick: refreshAllRepos }, t("gitRepos.refreshAll"))
                : null,
              repos.length > 0
                ? h(Button, { variant: "outline", size: "sm", onClick: () => { setConfirmRemoveId(null); setManageOpen(true); } }, t("gitRepos.manage"))
                : null,
              h(Button, { variant: "primary", size: "sm", onClick: openAddModal }, t("gitRepos.add")),
            )
          : null,
      ),
      notice
        ? h(
            "div",
            { className: "dssm-git-notice" + (notice.warning ? " is-warning" : ""), role: "status" },
            h("span", null, notice.text),
            notice.target && onNavigate
              ? h(
                  Button,
                  { variant: "outline", size: "sm", onClick: () => onNavigate(notice.target!) },
                  t(notice.target.scope === "workspace" ? "gitRepos.openProject" : "gitRepos.openGlobal"),
                )
              : null,
          )
        : null,
      listError
        ? listing
          ? h(
              "div",
              { className: "dssm-git-notice is-error", role: "alert" },
              h("span", null, listError),
              h(Button, { variant: "outline", size: "sm", disabled: listLoading, onClick: loadRepos }, t("gitRepos.retry")),
            )
          : h(
              "div",
              { className: "dssm-git-state", role: "alert" },
              h("strong", null, t("gitRepos.failedTitle")),
              h("p", null, listError),
              h(Button, { variant: "outline", size: "sm", disabled: listLoading, onClick: loadRepos }, t("gitRepos.retry")),
            )
        : null,
      listLoading && !listing
        ? h(
            "div",
            { className: "dssm-git-list", role: "status", "aria-label": t("gitRepos.loading") },
            [0, 1].map((key) => h("div", { key, className: "dssm-git-skeleton", "aria-hidden": true }, h("span"), h("span"))),
          )
        : null,
      listing && !isEnabled
        ? h(
            "div",
            { className: "dssm-git-state", role: "status" },
            h("strong", null, t("gitRepos.disabledTitle")),
            h("p", null, t("gitRepos.disabledDesc")),
          )
        : null,
      listing && isEnabled && repos.length === 0
        ? h(
            "div",
            { className: "dssm-git-state", role: "status" },
            h("strong", null, t("gitRepos.emptyTitle")),
            h("p", null, t("gitRepos.emptyDesc")),
            h(Button, { variant: "primary", size: "sm", onClick: openAddModal }, t("gitRepos.add")),
          )
        : null,
      listing && isEnabled && repos.length > 0
        ? h(
            react.Fragment,
            null,
            h(
              "div",
              { className: "dssm-git-toolbar" },
              h(
                "div",
                { className: "dssm-git-search" },
                h(Input, {
                  value: searchQuery,
                  allowClear: true,
                  placeholder: t("gitRepos.search"),
                  "aria-label": t("gitRepos.search"),
                  onChange: (event: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(event.target.value),
                }),
              ),
              h(
                "div",
                { className: "dssm-git-filter" },
                h(SourceSelect, { value: repoFilter, label: t("gitRepos.allRepos"), options: repoFilterOptions, onChange: setRepoFilter }),
              ),
              h(
                "div",
                { className: "dssm-git-filter" },
                h(SourceSelect, { value: statusFilter, label: t("gitRepos.allStatus"), options: statusFilterOptions, onChange: setStatusFilter }),
              ),
            ),
            filteredRepos.length === 0
              ? h("div", { className: "dssm-git-state", role: "status" }, h("p", null, t("gitRepos.noMatch")))
              : h(
                  "div",
                  { className: "dssm-git-list" },
                  filteredRepos.map(({ repo, skills }) => {
                    const isOpen = !collapsed[repo.id];
                    const isRefreshing = !!refreshingIds[repo.id];
                    const repoLabel = `${repo.owner}/${repo.name}`;
                    return h(
                      "section",
                      { key: repo.id, className: "dssm-git-repo", "data-repo-id": repo.id },
                      h(
                        "div",
                        { className: "dssm-git-repo-head" },
                        h(
                          "button",
                          {
                            type: "button",
                            className: "dssm-git-repo-toggle",
                            "aria-expanded": isOpen,
                            onClick: () => setCollapsed((prev) => ({ ...prev, [repo.id]: isOpen })),
                          },
                          chevron(isOpen),
                          renderBrandIcon(repo.url, repoLabel),
                          h(
                            "div",
                            { className: "dssm-git-repo-info" },
                            h(
                              "div",
                              { className: "dssm-git-repo-title-row" },
                              h("span", { className: "dssm-git-repo-name" }, repoLabel),
                              h("span", { className: "dssm-git-pill" }, repo.ref || t("gitRepos.defaultBranch")),
                              repo.subdirectory ? h("span", { className: "dssm-git-pill" }, t("gitRepos.subdir", { subdir: repo.subdirectory })) : null,
                              repo.commit ? h("span", { className: "dssm-git-pill is-mono" }, shortCommit(repo.commit)) : null,
                              h("span", { className: "dssm-git-pill" }, t("gitRepos.skillCount", { count: repo.skills.length })),
                            ),
                            repo.url ? h("span", { className: "dssm-git-repo-meta", title: repo.url }, repo.url) : null,
                          ),
                        ),
                        h(
                          "div",
                          { className: "dssm-git-repo-actions" },
                          isRefreshing
                            ? h(Button, { variant: "outline", size: "sm", onClick: () => stopRepoRefresh(repo.id) }, t("gitRepos.stop"))
                            : h(Button, { variant: "outline", size: "sm", disabled: removingId === repo.id, onClick: () => refreshOneRepo(repo) }, t("gitRepos.refreshRepo")),
                        ),
                      ),
                      repo.error
                        ? h("div", { className: "dssm-git-repo-error", role: "alert" }, t("gitRepos.scanErrorPrefix") + translateError(t, repo.error))
                        : null,
                      isOpen
                        ? h(
                            "div",
                            { className: "dssm-git-skills" },
                            !repo.commit && repo.skills.length === 0
                              ? h("div", { className: "dssm-empty" }, t("gitRepos.unscanned"))
                              : skills.length === 0
                                ? h("div", { className: "dssm-empty" }, t(normalizedQuery || statusFilter ? "gitRepos.noMatch" : "gitRepos.emptyRepo"))
                                : skills.map((skill) =>
                                    h(
                                      "article",
                                      { key: `${repo.id}:${skill.path}`, className: "dssm-git-skill", "data-repo-skill": skill.name },
                                      h(
                                        "div",
                                        { className: "dssm-git-skill-main" },
                                        h(
                                          "div",
                                          { className: "dssm-git-skill-head" },
                                          h("span", { className: "dssm-git-skill-name" }, skill.name),
                                          h("span", { className: `dssm-git-pill is-${skill.status}` }, t(`gitRepos.status.${skill.status}`)),
                                          typeof skill.descriptionTokens === "number"
                                            ? h("span", { className: "dssm-token-badge" }, "≈" + skill.descriptionTokens.toLocaleString(t("format.locale")))
                                            : null,
                                          skill.path ? h("span", { className: "dssm-git-skill-path" }, skill.path) : null,
                                        ),
                                        h("p", { className: "dssm-git-skill-desc" }, skill.description || t("gitRepos.noDescription")),
                                        skill.installations.length > 0
                                          ? h(
                                              "div",
                                              { className: "dssm-git-copies" },
                                              skill.installations.map((copy, copyIdx) =>
                                                h(
                                                  "div",
                                                  { key: `${copy.installedRoot}:${copy.installedWorkspace || "global"}:${copyIdx}`, className: "dssm-git-copy" },
                                                  h(
                                                    "div",
                                                    { className: "dssm-git-copy-info" },
                                                    h("span", null, copyTargetLabel(copy)),
                                                    h("span", { className: `dssm-git-pill is-${copy.state}` }, t(`gitRepos.status.${copy.state}`)),
                                                  ),
                                                  h(
                                                    "div",
                                                    { className: "dssm-git-copy-actions" },
                                                    copy.tracked && copy.state === "pending"
                                                      ? h(
                                                          Button,
                                                          {
                                                            variant: "outline",
                                                            size: "sm",
                                                            disabled: clearingPendingKey === pendingCopyKey(repo.id, skill.path, copy.installedWorkspace),
                                                            onClick: () => clearPendingCopy(repo, skill, copy),
                                                          },
                                                          t(
                                                            clearingPendingKey === pendingCopyKey(repo.id, skill.path, copy.installedWorkspace)
                                                              ? "gitRepos.clearingPending"
                                                              : "gitRepos.clearPending",
                                                          ),
                                                        )
                                                      : null,
                                                    copy.tracked && (copy.updateAvailable || copy.state === "update" || copy.state === "modified")
                                                      ? h(
                                                          Button,
                                                          { variant: "outline", size: "sm", onClick: () => openReview(repo, skill, copy, false) },
                                                          t("gitRepos.reviewUpdate"),
                                                        )
                                                      : null,
                                                    copy.tracked && copy.canRollback
                                                      ? h(
                                                          Button,
                                                          { variant: "outline", size: "sm", onClick: () => openReview(repo, skill, copy, true) },
                                                          t("gitRepos.rollback"),
                                                        )
                                                      : null,
                                                    copy.tracked && copy.canUninstall
                                                      ? h(
                                                          Button,
                                                          {
                                                            variant: "outline",
                                                            size: "sm",
                                                            className: "dssm-btn-danger",
                                                            onClick: () => {
                                                              setUninstallError(null);
                                                              setUninstallTarget({ repo, skill, copy });
                                                            },
                                                          },
                                                          t("gitRepos.uninstall"),
                                                        )
                                                      : null,
                                                  ),
                                                ),
                                              ),
                                            )
                                          : null,
                                      ),
                                      h(
                                        "div",
                                        { className: "dssm-git-skill-actions" },
                                        h(
                                          Button,
                                          { variant: "outline", size: "sm", disabled: installing, onClick: () => openDetail(repo, skill) },
                                          t("btn.detail"),
                                        ),
                                      ),
                                    ),
                                  ),
                          )
                        : null,
                    );
                  }),
                ),
          )
        : null,

      // Add Repository Modal
      addOpen && active
        ? h(
            Modal,
            {
              title: t("gitRepos.addTitle"),
              closeLabel: t("btn.close"),
              onClose: () => {
                if (addBusy) addController.current?.abort();
                else setAddOpen(false);
              },
              footer: h(
                "div",
                { className: "dssm-git-footer" },
                h(
                  "div",
                  { className: "dssm-git-footer-actions" },
                  h(
                    Button,
                    {
                      variant: "outline",
                      size: "sm",
                      onClick: () => {
                        if (addBusy) addController.current?.abort();
                        else setAddOpen(false);
                      },
                    },
                    t(addBusy ? "gitRepos.stop" : "btn.cancel"),
                  ),
                  h(
                    Button,
                    { variant: "primary", size: "sm", disabled: addBusy || !addUrl.trim(), onClick: submitAddRepo },
                    t(addBusy ? "gitRepos.adding" : "gitRepos.addSubmit"),
                  ),
                ),
              ),
            },
            h(
              "div",
              { className: "dssm-form" },
              h(
                "label",
                { className: "dssm-field" },
                h("span", { className: "dssm-label" }, t("gitRepos.urlLabel")),
                h(Input, {
                  value: addUrl,
                  placeholder: t("gitRepos.urlPlaceholder"),
                  disabled: addBusy,
                  onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
                    setAddUrl(event.target.value);
                    setAddError(null);
                  },
                }),
                h("p", { className: "dssm-help" }, t("gitRepos.urlHint")),
              ),
              h(
                "label",
                { className: "dssm-field" },
                h("span", { className: "dssm-label" }, t("gitRepos.refLabel")),
                h(Input, {
                  value: addRef,
                  placeholder: t("gitRepos.refPlaceholder"),
                  disabled: addBusy,
                  onChange: (event: React.ChangeEvent<HTMLInputElement>) => setAddRef(event.target.value),
                }),
              ),
              h(
                "label",
                { className: "dssm-field" },
                h("span", { className: "dssm-label" }, t("gitRepos.subdirLabel")),
                h(Input, {
                  value: addSubdir,
                  placeholder: t("gitRepos.subdirPlaceholder"),
                  disabled: addBusy,
                  onChange: (event: React.ChangeEvent<HTMLInputElement>) => setAddSubdir(event.target.value),
                }),
              ),
              addError ? h("div", { className: "dssm-git-notice is-error", role: "alert" }, addError) : null,
            ),
          )
        : null,

      // Manage Repositories Modal
      manageOpen && active
        ? h(
            Modal,
            {
              title: t("gitRepos.manageTitle"),
              closeLabel: t("btn.close"),
              onClose: () => {
                setConfirmRemoveId(null);
                setManageOpen(false);
              },
              footer: h(
                "div",
                { className: "dssm-git-footer" },
                h("span", { className: "dssm-git-note" }, t("gitRepos.removeHint")),
                h(
                  "div",
                  { className: "dssm-git-footer-actions" },
                  h(Button, { variant: "outline", size: "sm", onClick: () => setManageOpen(false) }, t("btn.close")),
                ),
              ),
            },
            repos.length === 0
              ? h("div", { className: "dssm-empty" }, t("gitRepos.manageEmpty"))
              : h(
                  "div",
                  { className: "dssm-git-manage-list" },
                  repos.map((repo) => {
                    const isConfirming = confirmRemoveId === repo.id;
                    const isRefreshing = !!refreshingIds[repo.id];
                    return h(
                      "div",
                      { key: repo.id, className: "dssm-git-manage-row" },
                      h(
                        "div",
                        { className: "dssm-git-manage-info" },
                        h("strong", null, `${repo.owner}/${repo.name}`),
                        h(
                          "span",
                          { className: "dssm-git-note" },
                          [repo.ref || t("gitRepos.defaultBranch"), repo.subdirectory, shortCommit(repo.commit)].filter(Boolean).join(" · "),
                        ),
                      ),
                      h(
                        "div",
                        { className: "dssm-git-manage-actions" },
                        h(
                          Button,
                          { variant: "outline", size: "sm", disabled: isRefreshing || removingId === repo.id, onClick: () => refreshOneRepo(repo) },
                          t("gitRepos.refreshRepo"),
                        ),
                        isConfirming
                          ? h(
                              react.Fragment,
                              null,
                              h(Button, { variant: "outline", size: "sm", onClick: () => setConfirmRemoveId(null) }, t("btn.cancel")),
                              h(
                                Button,
                                { variant: "outline", size: "sm", className: "dssm-btn-danger", disabled: removingId === repo.id, onClick: () => removeRepo(repo.id) },
                                t("gitRepos.confirmRemove"),
                              ),
                            )
                          : h(
                              Button,
                              { variant: "outline", size: "sm", className: "dssm-btn-danger", disabled: removingId === repo.id, onClick: () => setConfirmRemoveId(repo.id) },
                              t("gitRepos.remove"),
                            ),
                      ),
                    );
                  }),
                ),
          )
        : null,

      // Detail & Install Modal
      selected && active
        ? h(
            Modal,
            {
              title: selected.skill.name,
              className: "dssm-git-dialog",
              contentClassName: "dssm-git-dialog-content",
              closeLabel: t("btn.close"),
              onClose: closeDetail,
              footer: h(
                "div",
                { className: "dssm-git-footer" },
                !matchedCopy && !enableAfterInstall ? h("span", { className: "dssm-git-note" }, t("gitRepos.enableHint")) : null,
                h(
                  "div",
                  { className: "dssm-git-footer-actions" },
                  uncertain
                    ? h(Button, { variant: "outline", size: "sm", disabled: checking, onClick: checkInstallResult }, t("gitRepos.checkResult"))
                    : null,
                  matchedCopy?.tracked && matchedCopy.state === "pending" && !uncertain && !installing
                    ? h(
                        Button,
                        {
                          variant: "outline",
                          size: "sm",
                          disabled: clearingPendingKey === pendingCopyKey(selected.repo.id, selected.skill.path, matchedCopy.installedWorkspace),
                          onClick: () => clearPendingCopy(selected.repo, selected.skill, matchedCopy),
                        },
                        t(
                          clearingPendingKey === pendingCopyKey(selected.repo.id, selected.skill.path, matchedCopy.installedWorkspace)
                            ? "gitRepos.clearingPending"
                            : "gitRepos.clearPending",
                        ),
                      )
                    : null,
                  alreadyInstalled && onNavigate
                    ? h(
                        Button,
                        {
                          variant: "outline",
                          size: "sm",
                          onClick: () =>
                            onNavigate({
                              name: selected.skill.name,
                              scope: target.scope === "workspace" ? "workspace" : "user",
                              workspace: target.workspace,
                            }),
                        },
                        t(target.scope === "workspace" ? "gitRepos.openProject" : "gitRepos.openGlobal"),
                      )
                    : null,
                  h(
                    Button,
                    { variant: "outline", size: "sm", onClick: installing ? () => installController.current?.abort() : closeDetail },
                    t(installing ? "btn.cancel" : "btn.close"),
                  ),
                  h(
                    Button,
                    {
                      variant: "primary",
                      size: "sm",
                      disabled:
                        !detail ||
                        !detail.valid ||
                        detailLoading ||
                        installing ||
                        uncertain ||
                        !!matchedCopy ||
                        !destinationReady(target, workspaces, roots),
                      onClick: performInstall,
                    },
                    t(installing ? "gitRepos.installing" : alreadyInstalled ? "gitRepos.installed" : "gitRepos.install"),
                  ),
                ),
              ),
            },
            h(
              "div",
              { className: "dssm-git-detail" },
              uncertain ? h("p", { className: "dssm-git-note", role: "status" }, t("gitRepos.pending")) : null,
              h(
                "div",
                { className: "dssm-git-repo-title-row" },
                h("span", { className: "dssm-git-pill" }, `${selected.repo.owner}/${selected.repo.name}`),
                selected.repo.commit ? h("span", { className: "dssm-git-pill is-mono" }, shortCommit(selected.repo.commit)) : null,
                selected.skill.path ? h("span", { className: "dssm-git-pill is-mono" }, selected.skill.path) : null,
              ),
              detailLoading ? h("div", { className: "dssm-git-state", role: "status" }, t("gitRepos.detailLoading")) : null,
              detailError
                ? h(
                    "div",
                    { className: "dssm-git-notice is-error", role: "alert" },
                    h("span", null, detailError),
                    !detail && !detailLoading
                      ? h(Button, { variant: "outline", size: "sm", onClick: () => setDetailRevision((prev) => prev + 1) }, t("gitRepos.retry"))
                      : null,
                  )
                : null,
              detail
                ? h(
                    react.Fragment,
                    null,
                    !detail.valid && detail.issues?.length
                      ? h(
                          "div",
                          { className: "dssm-git-notice is-error", role: "alert" },
                          h("span", null, t("gitRepos.invalidSkillHint") + " " + detail.issues.map((item) => translateError(t, item)).join("；")),
                        )
                      : null,
                    h(SkillDocument, { body: detail.body }),
                    h(
                      "details",
                      { className: "dssm-git-resources" },
                      h("summary", null, t("gitRepos.files", { count: detail.files.length })),
                      h("ul", null, detail.files.map((file) => h("li", { key: file }, h("code", null, file)))),
                    ),
                    h(
                      "section",
                      { className: "dssm-git-destination", "aria-label": t("gitRepos.choose") },
                      h("h3", null, t("gitRepos.choose")),
                      matchedCopy ? h("p", { className: "dssm-git-note", role: "status" }, t(`gitRepos.status.${matchedCopy.state}`)) : null,
                      h(
                        "div",
                        { className: "dssm-git-scope", role: "group", "aria-label": t("gitRepos.choose") },
                        (["workspace", "user"] as const).map((destScope) =>
                          h(
                            Button,
                            {
                              key: destScope,
                              size: "sm",
                              variant: target.scope === destScope ? "primary" : "outline",
                              "aria-pressed": target.scope === destScope,
                              disabled: installing,
                              onClick: () => {
                                targetTouchedRef.current = true;
                                setTarget(
                                  destScope === "workspace"
                                    ? { ...target, scope: "workspace", location: "dsh", workspace: target.scope === "workspace" ? target.workspace : preferredWorkspace, presetKey: "" }
                                    : { ...target, scope: "user", location: "dsh", workspace: "", presetKey: "" },
                                );
                              },
                            },
                            t(destScope === "user" ? "gitRepos.global" : "gitRepos.project"),
                          ),
                        ),
                      ),
                      target.scope === "workspace"
                        ? h(
                            "div",
                            { className: "dssm-git-project" },
                            h("span", { className: "dssm-label" }, t("gitRepos.chooseProject")),
                            h(SourceSelect, {
                              label: t("gitRepos.chooseProject"),
                              value: target.workspace,
                              disabled: installing || !workspaces.length,
                              options: workspaces.map((row) => ({
                                value: row.registeredPaths[0] || "",
                                label: row.name + (!row.available ? " · " + t("gitRepos.projectUnavailable") : ""),
                                disabled: !row.available || !row.registeredPaths[0],
                              })),
                              onChange: (value) => {
                                if (!installing && workspaces.some((row) => row.available && row.registeredPaths[0] === value)) {
                                  targetTouchedRef.current = true;
                                  setTarget({ ...target, workspace: value });
                                }
                              },
                            }),
                            h("p", { className: "dssm-git-note" }, t(workspaces.length ? "gitRepos.projectHint" : "gitRepos.noProjects")),
                          )
                        : h(
                            "p",
                            { className: "dssm-git-note" },
                            t(roots.some((root) => root.key === "dsh" && root.available) ? "gitRepos.globalHint" : "gitRepos.globalUnavailable"),
                          ),
                      detailSavePath
                        ? h("details", { className: "dssm-git-path" }, h("summary", null, t("gitRepos.path")), h("code", null, detailSavePath))
                        : null,
                      !matchedCopy
                        ? h(
                            "label",
                            { className: "dssm-git-overwrite-check" },
                            h("input", {
                              type: "checkbox",
                              checked: enableAfterInstall,
                              disabled: installing || uncertain,
                              onChange: (event: React.ChangeEvent<HTMLInputElement>) => setEnableAfterInstall(event.target.checked),
                            }),
                            h("span", null, t("gitRepos.enableAfterInstall")),
                          )
                        : null,
                      h("p", { className: "dssm-git-note" }, t("gitRepos.localOnly")),
                    ),
                    installing ? h("p", { className: "dssm-git-note", role: "status" }, t("gitRepos.cancelHint")) : null,
                  )
                : null,
            ),
          )
        : null,

      // Phase 2 Update / Rollback Review Modal
      reviewTarget && active
        ? h(
            Modal,
            {
              title: t(reviewTarget.rollback ? "gitRepos.previewRollbackTitle" : "gitRepos.previewUpdateTitle", { name: reviewTarget.skill.name }),
              className: "dssm-git-dialog",
              contentClassName: "dssm-git-dialog-content",
              closeLabel: t("btn.close"),
              onClose: closeReview,
              footer: h(
                "div",
                { className: "dssm-git-footer" },
                h("span", { className: "dssm-git-note" }, t("gitRepos.localOnly")),
                h(
                  "div",
                  { className: "dssm-git-footer-actions" },
                  h(Button, { variant: "outline", size: "sm", disabled: applyingUpdate, onClick: closeReview }, t("btn.cancel")),
                  h(
                    Button,
                    {
                      variant: "primary",
                      size: "sm",
                      disabled: previewLoading || !preview || applyingUpdate || (preview.localModified && !confirmOverwrite),
                      onClick: applyReview,
                    },
                    t(
                      applyingUpdate
                        ? "gitRepos.applying"
                        : reviewTarget.rollback
                          ? preview?.localModified
                            ? "gitRepos.applyRollbackOverwrite"
                            : "gitRepos.applyRollback"
                          : preview?.localModified
                            ? "gitRepos.applyUpdateOverwrite"
                            : "gitRepos.applyUpdate",
                    ),
                  ),
                ),
              ),
            },
            h(
              "div",
              { className: "dssm-git-detail" },
              h("p", { className: "dssm-git-note" }, t("gitRepos.previewTarget", { target: copyTargetLabel(reviewTarget.copy) })),
              previewLoading ? h("div", { className: "dssm-git-state", role: "status" }, t("gitRepos.previewLoading")) : null,
              previewError ? h("div", { className: "dssm-git-notice is-error", role: "alert" }, previewError) : null,
              preview
                ? h(
                    react.Fragment,
                    null,
                    preview.commit ? h("p", { className: "dssm-git-note" }, t("gitRepos.previewCommit", { commit: shortCommit(preview.commit) })) : null,
                    h(
                      "p",
                      { className: "dssm-git-note" },
                      t("gitRepos.previewSummary", {
                        added: preview.changes.filter((c) => c.kind === "added").length,
                        modified: preview.changes.filter((c) => c.kind === "modified").length,
                        removed: preview.changes.filter((c) => c.kind === "removed").length,
                      }),
                    ),
                    preview.changes.length === 0
                      ? h("p", { className: "dssm-git-note" }, t("gitRepos.previewNoDiff"))
                      : h(
                          "div",
                          { className: "dssm-git-diff-list" },
                          preview.changes.map((change) =>
                            h(
                              "div",
                              { key: `${change.kind}:${change.path}`, className: `dssm-git-diff-item dssm-git-diff-${change.kind}` },
                              h("span", null, change.kind === "added" ? "+" : change.kind === "removed" ? "-" : "~"),
                              h("span", null, change.path),
                            ),
                          ),
                        ),
                    preview.localModified
                      ? h(
                          react.Fragment,
                          null,
                          h("div", { className: "dssm-git-notice is-warning", role: "alert" }, t("gitRepos.previewModifiedWarn")),
                          h(
                            "label",
                            { className: "dssm-git-overwrite-check" },
                            h("input", {
                              type: "checkbox",
                              checked: confirmOverwrite,
                              disabled: applyingUpdate,
                              onChange: (event: React.ChangeEvent<HTMLInputElement>) => setConfirmOverwrite(event.target.checked),
                            }),
                            h("span", null, t("gitRepos.previewConfirmOverwrite")),
                          ),
                        )
                      : null,
                  )
                : null,
            ),
          )
        : null,

      // Phase 2 Uninstall Confirm Modal
      uninstallTarget && active
        ? h(
            Modal,
            {
              title: t("gitRepos.uninstallTitle"),
              description: t("gitRepos.uninstallDesc", {
                name: uninstallTarget.skill.name,
                target: copyTargetLabel(uninstallTarget.copy),
              }),
              closeLabel: t("btn.close"),
              onClose: () => {
                if (!uninstalling) setUninstallTarget(null);
              },
              footer: h(
                "div",
                { className: "dssm-git-footer-actions" },
                h(Button, { variant: "outline", size: "sm", disabled: uninstalling, onClick: () => setUninstallTarget(null) }, t("btn.cancel")),
                h(
                  Button,
                  { variant: "outline", size: "sm", className: "dssm-btn-danger", disabled: uninstalling, onClick: confirmUninstall },
                  t(uninstalling ? "gitRepos.uninstalling" : "gitRepos.uninstall"),
                ),
              ),
            },
            uninstallError ? h("div", { className: "dssm-git-notice is-error", role: "alert" }, uninstallError) : null,
          )
        : null,
    );

    return { content, openAdd: openAddModal, reload: loadRepos };
  };
}
