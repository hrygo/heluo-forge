/** 全局与项目来源共用的目录契约；项目字段只在项目来源存在。 */
export interface SkillRoot {
    key: string;
    path: string;
    label: string;
    rank: number;
    mutable: boolean;
    native: boolean;
    toggleable: boolean;
    scope?: string;
    kind?: string;
    localeKey?: string;
    projectRoot?: string;
    projectName?: string;
    workspaceCwds?: string[];
    ok?: true;
    /** 被 roots.json 改写前的默认目录；只有用户级外部来源会出现。 */
    defaultPath?: string;
    /** 用户在界面登记的自定义来源；只读扫描，不写入、不创建目录。 */
    custom?: boolean;
    /** 自定义来源的归属分组，通常是扫描到的产品总目录名，用于同源来源归拢显示。 */
    group?: string;
    /** 绑定的 Agent 预设 ID（如 cordis、minimal 等），用于多语言词条索引。 */
    presetId?: string;
}
export type RootInput = SkillRoot | string | null | undefined;
export interface Diagnostic {
    code?: string;
    params?: Record<string, unknown>;
    error?: string;
    level?: string;
}
export interface OperationError extends Diagnostic {
    ok: false;
    error: string;
}
export interface CodedError extends Error {
    code?: string;
    params?: Record<string, unknown>;
    statusCode?: number;
    httpStatus?: number;
}
export type Log = (event: string, detail: unknown) => void | Promise<void>;
export interface DiscoveredEntry {
    name?: string;
    kind: string;
    docPath: string;
    entryPath: string;
    realDocPath: string;
    realEntryPath: string;
    linked: boolean;
}
/** 技能简介与正文的近似 token 估算。两者在完整扫描时成对产出，metadataOnly 扫描时不携带。 */
export interface TokenEstimates {
    /** 简介的近似 token 数（按宿主规则截断后估算）。 */
    descriptionTokens: number;
    /** 正文的近似 token 数（技能被调用时才加载）。 */
    bodyTokens: number;
}

export interface SkillEntry extends DiscoveredEntry, Partial<TokenEstimates> {
    name: string;
    declaredName: string;
    description: string;
    modelInvocable: boolean;
    userInvocable: boolean;
    invocationPolicyValid: boolean;
    hasFrontmatter: boolean;
    loadable: boolean;
    diagnostics: Diagnostic[];
    providerRank?: number;
    policyAliases?: {
        rootKey: string;
        name: string;
    }[];
}
export interface ParsedSkill {
    fields: {
        key: string;
        raw: string;
    }[];
    map: Record<string, string>;
    body: string;
    hasFrontmatter: boolean;
}
export interface Scan {
    exists: boolean;
    entries: SkillEntry[];
    truncated?: boolean;
}
export interface SkillCategory {
    id: string;
    name: string;
}
export type EntryLocation = "both" | "sidebar" | "settings";

export interface ManagerState {
    version: number;
    sources: Record<string, boolean>;
    disabledSkills: Record<string, string[]>;
    enabledSkills: Record<string, string[]>;
    /** 功能入口展示位置。默认 "settings"。 */
    entryLocation?: EntryLocation;
    /** 是否在左侧全局侧边栏显示技能直达入口。默认 false。 */
    sidebarEntry?: boolean;
    /** 每个来源自己的列表分类。旧状态文件可以没有这两个字段。 */
    categories: Record<string, SkillCategory[]>;
    categoryMembers: Record<string, Record<string, string>>;
    /** 每个来源、分类（空字符串代表未分类）里的手动排序；旧状态文件可以缺省。 */
    categoryOrder: Record<string, Record<string, string[]>>;
    /** 每个来源、技能的自定义简介/备注。不改写 SKILL.md，旧状态文件可缺省。 */
    customNotes?: Record<string, Record<string, string>>;
}
export interface PolicyResult {
    state: ManagerState;
    writable: boolean;
    warning: Diagnostic | null;
}
export interface Policy {
    override?: boolean;
    sourceEnabled: boolean;
    modelInvocable: boolean;
    userInvocable: boolean;
    enabled: boolean;
}
/**
 * 技能来源。`kind` 说明证据种类（顺序即优先级），`repo` 才是可用于分组的仓库或渠道名。
 * `root` 表示没有仓库证据、只能按目录落点归类，界面上必须与真实仓库区分开。
 */
export interface SkillProvenance {
    kind: 'install' | 'lock' | 'meta' | 'root';
    /** 仓库全名（owner/name）或渠道名；目录落点时为 null。 */
    repo: string | null;
    /** 唯一分组键；未知为 null。 */
    identity: string | null;
    /** 可安全展示的 HTTPS 链接；未知为 null。 */
    url: string | null;
    /** 仓库内类别目录（skillPath 的第一段，如 engineering）。 */
    category: string | null;
    /** 仓库内技能路径，如 skills/engineering/code-review。 */
    path: string | null;
}
export interface SkillView extends Omit<SkillEntry, 'docPath' | 'entryPath' | 'realDocPath' | 'realEntryPath' | 'linked'> {
    path: string;
    managerEnabled: boolean;
    managerOverride: boolean | null;
    effectiveModelInvocable: boolean;
    effectiveUserInvocable: boolean;
    enabled?: boolean;
    winner?: boolean;
    canonicalName?: string;
    shadowedBy?: {
        root: string;
        name: string;
    };
    fallbackTo?: {
        root: string;
        name: string;
        scope: string;
    };
    installSource?: InstallSource | null;
    /** 已追踪企业技能安装记录的版本号（如 "0.0.2"）；非企业库或旧记录缺省时为 null。 */
    installedVersion?: string | null;
    /** 来源证据；`/state` 与 `/workspace-skills` 都会返回，缺失表示尚未挂载。 */
    provenance?: SkillProvenance | null;
    categoryId?: string | null;
    /** 用户自定义简介/备注。若未设置则为 null。 */
    customNote?: string | null;
    /** 可写根里的顶层目录链接。详情和启停可用，删除与覆盖不可用。 */
    linked?: boolean;
}
export interface RootView extends SkillRoot {
    exists: boolean;
    truncated: boolean;
    enabled: boolean;
    skills: SkillView[];
    categories: SkillCategory[];
    categoryOrder?: Record<string, string[]>;
    /** 该来源当前使用 roots.json 里的自定义目录。 */
    overridden?: boolean;
}
export interface SkillItem {
    root: SkillRoot;
    entry: SkillEntry;
    policy: Policy;
}
export interface ViewItem extends SkillItem {
    view: SkillView;
    managerEnabled: boolean;
}
export interface FileDigest {
    path: string;
    hash: string;
}
export type Archive = Record<string, Uint8Array>;
export interface RepositorySource {
    owner: string;
    name: string;
    ref: string;
    subdirectory: string;
    url?: string;
}
export interface GitRepoConfig {
    enabled?: boolean;
    binaryPath?: string;
    timeoutMs?: number;
    probeTimeoutMs?: number;
    maxRepositoryBytes?: number;
    maxTransientBytes?: number;
}
export interface GitRepoConfigSummary {
    enabled: boolean;
}
export interface RepositorySkill extends Partial<TokenEstimates> {
    path: string;
    name: string;
    description: string;
    body: string;
    valid: boolean;
    documentHash: string;
    files?: FileDigest[];
    issues?: Diagnostic[];
}
export interface RepositoryCopyView {
    installedRoot: RepositoryRoot;
    installedWorkspace?: string;
    state: "installed" | "modified" | "update" | "pending" | "unavailable";
    tracked: boolean;
    updateAvailable: boolean;
    canRollback: boolean;
    canUninstall: boolean;
}
export interface RepositorySkillSummary extends Omit<RepositorySkill, "body"> {
    status: "available" | "installed" | "update" | "conflict" | "invalid";
    installations: RepositoryCopyView[];
}
export interface RepositoryListItem extends Omit<Repository, "skills"> {
    skills: RepositorySkillSummary[];
}
export interface RepositoryListView {
    enabled: boolean;
    repositories: RepositoryListItem[];
    warnings: Diagnostic[];
}
export interface RepositoryDetailView extends Omit<RepositorySkill, "files"> {
    commit: string | null;
    files: string[];
    repo: {
        id: string;
        owner: string;
        name: string;
        ref: string;
        subdirectory: string;
        url?: string;
    };
    installations: RepositoryCopyView[];
}
export interface RepositoryFileChange {
    path: string;
    kind: "added" | "removed" | "modified";
}
export interface RepositoryPreviewResult {
    token: string;
    commit: string | null;
    localModified: boolean;
    changes: RepositoryFileChange[];
    rollback: boolean;
    name?: string;
    repoLabel?: string;
}
export interface Repository extends RepositorySource {
    id: string;
    skills: RepositorySkill[];
    commit: string | null;
    refreshedAt: string | null;
    error: Diagnostic | null;
}
export type RepositoryRoot = 'dsh' | 'agents' | (string & {});
export interface RepositoryDestination {
    key: RepositoryRoot;
    path: string;
    label: string;
    localeKey?: string;
    available: boolean;
    error?: Diagnostic;
}
export interface InstallSource extends RepositorySource {
    root?: RepositoryRoot;
    workspace?: string;
    id: string;
    path: string;
    commit: string | null;
}
export interface InstallRecord {
    /** Missing in legacy records: defaults to DSH. */
    root?: RepositoryRoot;
    /** 安装到已登记工作区时保存的项目根；缺省表示用户目录。更新、回滚、卸载都按它定位。 */
    workspace?: string;
    /** 为 `true` 时安装后保持停用，恢复未完成的安装时也不启用；省略或为 `false` 表示安装完成后启用，恢复流程同样补做启用。 */
    disabledOnInstall?: boolean;
    id: string;
    path: string;
    name: string;
    commit: string | null;
    complete: boolean;
    /** Retired ownership: retained only for explicit Trash restore. */
    trashId?: string;
    uninstallFingerprint?: string;
    trashEntries?: string[];
    restoreFingerprint?: string;
    files: FileDigest[];
    source?: RepositorySource;
    backup?: {
        key: string;
        fingerprint: string;
        record: InstallRecord;
    };
}
export interface CatalogUpdateInfo {
    from?: string;
    to: string;
    localModified: boolean;
}
export interface CatalogInstallation {
    workspace?: string;
    state: "downloaded" | "modified" | "update" | "legacy" | "pending" | "unavailable";
    updateAvailable?: CatalogUpdateInfo;
    versionUnknown?: boolean;
}
export interface CatalogPendingUpgrade {
    id: string;
    seriesId?: string;
    installedVersion: string;
    namespaceId?: string;
    files: FileDigest[];
    previousDiskFingerprint?: string;
    keepEnabled?: boolean;
}
export interface CatalogInstallRecord {
    id: string;
    /** 同源企业技能跨版本系列标识（nacos-series:<sha256([base, namespace, name])>），旧记录可缺省。 */
    seriesId?: string;
    /** 已安装的语义化版本明文，旧记录可缺省。 */
    installedVersion?: string;
    /** 所属 Nacos 命名空间标识，旧记录可缺省。 */
    namespaceId?: string;
    /** 升级落盘前的持久化意图，用于崩溃或写确认中断后的摘要收敛恢复。 */
    pendingUpgrade?: CatalogPendingUpgrade;
    /**
     * 为 `true` 时安装后保持停用，恢复未完成的安装时也不启用。省略或为 `false` 表示安装完成后启用，恢复流程同样补做启用。
     */
    disabledOnInstall?: boolean;
    name: string;
    /** 旧记录缺少位置时保留，但不猜测其安装归属。 */
    root?: RepositoryRoot;
    workspace?: string;
    /** 回收站中的副本不会把后来创建的同名技能认作原安装。 */
    trashId?: string;
    restoreFingerprint?: string;
    uninstallFingerprint?: string;
    trashEntries?: string[];
    /** 文件落盘前记录精确摘要，确认失败后只恢复完全匹配的副本。 */
    complete?: boolean;
    files?: FileDigest[];
}
export interface SkillDiffLine {
    kind: "context" | "added" | "removed";
    oldLine: number | null;
    newLine: number | null;
    text: string;
}
export interface SkillDiffHunk {
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
    lines: SkillDiffLine[];
}
export interface SkillMdDiff {
    identical: boolean;
    /** 增删行数。`fallbackReason` 为 `tooLarge`、`tooManyChanges` 或 `binary` 时不统计，恒为 0。 */
    addedLines: number;
    removedLines: number;
    contextLines: number;
    hunks: SkillDiffHunk[];
    truncated: boolean;
    omittedLines?: number;
    fallbackReason?: "tooLarge" | "tooManyChanges" | "binary" | "missingLocal";
}
export interface NacosUpgradeDiffResult {
    name: string;
    namespaceId: string;
    fromVersion: string | null;
    toVersion: string;
    workspace?: string;
    localModified: boolean;
    currentlyEnabled: boolean;
    token: string;
    remoteDigest: string;
    fileChanges: RepositoryFileChange[];
    skillMdDiff: SkillMdDiff;
}
export interface CatalogUpgradeReceipt {
    name: string;
    root: string;
    fromVersion: string | null;
    toVersion: string;
    enabled: boolean;
    enableWarning?: string;
}
export interface RepositoryState {
    version: number;
    repositories: Repository[];
    installs: InstallRecord[];
    catalogInstalls?: (CatalogInstallRecord | string)[];
    pendingTrashDeletes?: { id: string; installs: InstallRecord[]; catalogInstalls: CatalogInstallRecord[] }[];
}
export interface RepositoryInput {
    url?: string;
    ref?: string;
    subdirectory?: string;
}
export type Serialize = <T>(task: () => T | Promise<T>, recover?: boolean) => Promise<T>;
export interface ScopeOptions {
    projectCwds?: string[];
    cwd?: string;
    signal?: AbortSignal;
    /** 宿主登记的工作区环境目录列表（由 workspaceRegistry 及其 environments 解析），供回收站恢复冲突检测解析项目目标。 */
    registeredWorkspaces?: string[];
    /** 宿主各 Agent 预设模式（内置创造模式与自定义模式）专属的技能根目录。 */
    presetRoots?: SkillRoot[];
    /**
     * 传入当前会话激活的预设 ID（`null` 表示无激活预设）时，快照按该会话实际生效的候选集
     * （项目 + 全局非预设 + 匹配该预设的根）计算 `winner`，供对话查询准确反映 `loadedByHost`。
     * 缺省（`undefined`）保持管理页按全局/项目分别计算覆盖的既有语义。
     */
    activePresetId?: string | null;
}
export interface RenameOptions {
    rename?: (source: string, destination: string) => Promise<void>;
    maxAttempts?: number;
    delayMs?: number;
}
export interface TrashDisplayMeta {
    /** 内容指纹（readSkillManifest(...).fingerprint），用于同内容去重。 */
    fingerprint?: string;
    /** 企业技能版本号（如 "1.0.0"）或 Git 技能短提交哈希（如 "a1b2c3d"）。 */
    skillVersion?: string;
    /** 技能来源类型：企业技能库或 Git 技能仓库。 */
    originType?: "enterprise" | "git";
    /** 来源展示标签（Git 仓库为 "owner/repo"）。 */
    originLabel?: string;
    /** 移入回收站时本地内容是否与安装记录摘要不一致。 */
    localModified?: boolean;
}
export interface MutationOptions extends ScopeOptions {
    /** 宿主登记的工作区环境目录列表，由路由从 workspaceRegistry.environments 读取；缺省表示不允许写项目。 */
    registeredWorkspaces?: string[];
    /** Internal installer policy, persisted before publishing files. */
    disabledOnImport?: boolean;
    repositoryEntryOnly?: boolean;
    repositoryTrash?: { id: string; repository: { id: string; path: string } };
    /** 内部目录副本回收凭据，不从 HTTP 请求体读取。 */
    catalogTrash?: { id: string; ids: string[] };
    /** 内部去重合并目标条目 ID（由安装管理器核验来源一致后传入）。 */
    mergeTrashId?: string;
    /** 写入回收站 metadata.json 的来源、版本与本地修改标记。 */
    trashMeta?: TrashDisplayMeta;
    repositoryRestore?: boolean;
    root?: RootInput;
    renameOptions?: RenameOptions;
    conflict?: string;
    dryRun?: boolean;
    /** 内部安装事务在文件复制前持久化意图，不接受请求体回调。 */
    beforeImport?: (pending: ImportPending[], conflicts: ImportConflict[], failed: ImportFailure[]) => Promise<void>;
}
export interface UploadInput {
    name?: string;
    zip?: string;
    entries?: {
        path: string;
        data: string;
    }[];
}
export interface CreateInput {
    name?: string;
    description?: string;
    body?: string;
}
export interface ImportCandidate {
    source: string;
    kebab: string;
    rawName: string;
    isDir: boolean;
}
export interface ImportPending {
    name: string;
    source: string;
    isDir: boolean;
    dest: string;
}
export interface ImportConflict {
    name: string;
    source: string;
    isDir: boolean;
    paths: string[];
}
export interface ImportFailure extends Diagnostic {
    source: string;
    error: string;
}
export interface ImportResult extends Diagnostic {
    ok?: boolean;
    kind?: string;
    imported?: {
        name: string;
        overwritten: boolean;
        warnings: Diagnostic[];
    }[];
    skipped?: {
        name: string;
        source: string;
    }[];
    failed?: ImportFailure[];
    pending?: ImportPending[];
    conflicts?: ImportConflict[];
}
