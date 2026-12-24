
import type { Archive,CatalogInstallation,CatalogInstallRecord,CatalogPendingUpgrade,CatalogUpgradeReceipt,CodedError,FileDigest,InstallRecord,InstallSource,Log,MutationOptions,Repository,RepositoryCopyView,RepositoryDetailView,RepositoryListItem,RepositoryPreviewResult,RepositorySkill,RepositorySource,RepositoryState,SkillRoot,TrashDisplayMeta } from "./types.js";
// Local installation, repository tracking, update/rollback, recovery and trash transactions.
import { createHash,randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname,join,resolve } from "node:path";
import type { indexRegisteredWorkspaces } from "./core.js";
import type { InstallationPort } from "./local-ports.js";
import type { MutationInspection } from "./install-operations.js";
import { createPortablePathSet,isPortableFileSegment,isSafeAncestorDirectory } from "./filesystem-paths.js";
import { isExpectedOperationError } from "./operation-errors.js";
import { changesBetween,computeCatalogUpgradeToken,createInstallationRecords,fileIndex,installationSourceKey,isRepositoryRootKey,readSkillTree,readSkillManifest,validSkillEntries,skillManifestFingerprint,signature } from "./installation-records.js";
import { parseGitRepoUrl } from "./git-url.js";
import { parseGitUrl } from "./legacy-sources.js";
import { isEnterpriseSkillName,reservedSkillError } from "./skill-policy.js";
import { estimateTokens,truncateCatalogDescription } from "./token-count.js";


const STATE_LIMIT = 16 << 20;
const STATE_READ_LIMIT = 64 << 20;
const NACOS_SERIES_RE = /^nacos-series:[a-f0-9]{64}$/;
const NACOS_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const NACOS_NAMESPACE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export interface CatalogQueryTarget {
  id: string;
  seriesId: string;
  name: string;
  version: string;
}
const queuesKey = Symbol.for("heluo.forge-skills-manager.installations");
const queues = ((globalThis as typeof globalThis & { [queuesKey]?: Map<string, Promise<unknown>> })[queuesKey] ??= new Map());
const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function failure(message: string, code = "error.repo.invalid", params?: unknown) {
  return Object.assign(new Error(message), { code, statusCode: 400, ...(params && typeof params === "object" && !Array.isArray(params) ? { params } : {}) });
}
function safePath(value: string, allowEmpty = false) {
  if (typeof value !== "string" || value.length > 512 || (!value && !allowEmpty)) throw failure("仓库路径无效");
  if (!value) return value;
  const parts = value.split("/");
  if (parts.length > 64 || parts.some((p) => !p || p === "." || p === ".." || /[\\:<>"|?*\x00-\x1f]/.test(p) || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw failure("仓库路径不安全");
  return value;
}

function storedRepoCandidateSources(input: { url?: string; ref?: string; subdirectory?: string }): RepositorySource[] {
  const candidates: RepositorySource[] = [];
  let lastError: unknown;
  try {
    candidates.push(parseGitRepoUrl(input).source);
  } catch (caught) {
    if (!isExpectedOperationError(caught)) throw caught;
    lastError = caught;
  }
  try {
    candidates.push(parseGitUrl(input));
  } catch (caught) {
    if (!isExpectedOperationError(caught)) throw caught;
    if (!candidates.length) lastError = caught;
  }
  if (!candidates.length) throw lastError ?? failure("仓库状态来源无效");
  return candidates;
}

function parseStoredRepoSource(input: { url?: string; ref?: string; subdirectory?: string }): RepositorySource {
  return storedRepoCandidateSources(input)[0];
}

function validateStoredState(input: unknown): asserts input is RepositoryState {
  // 所有字段仍逐项运行时验证；断言仅在全部检查通过后生效。
  const value = input as RepositoryState;
  if (!value || value.version !== 1 || !Array.isArray(value.repositories) || value.repositories.length > 30 || !Array.isArray(value.installs)) throw failure("仓库状态格式无效");
  for (const repo of value.repositories) {
    if (!repo || typeof repo.id !== "string" || !Array.isArray(repo.skills) || repo.skills.length > 500) throw failure("仓库状态格式无效");
    // 兼容旧版本按原始 url（含 .git、尾斜杠或大写主机名）算出的 repo.id：新旧解析器任一匹配即放行。
    const candidates = storedRepoCandidateSources({ url: repo.url || `${repo.owner}/${repo.name}`, ref: repo.ref, subdirectory: repo.subdirectory });
    const idMatched = candidates.some((source) => hash(JSON.stringify(source)).slice(0, 24) === repo.id);
    if (!idMatched || (repo.commit !== null && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(repo.commit))) throw failure("仓库状态来源无效");
    for (const skill of repo.skills) {
      if (!skill || typeof skill.name !== "string" || typeof skill.description !== "string" || typeof skill.body !== "string" || typeof skill.valid !== "boolean" || !/^[a-f0-9]{64}$/.test(skill.documentHash)) throw failure("仓库技能状态无效");
      safePath(skill.path, true);
      if (skill.files !== undefined) {
        if (!Array.isArray(skill.files) || skill.files.length > 1000) throw failure("仓库技能文件摘要无效");
        for (const entry of skill.files) {
          if (!entry || !/^[a-f0-9]{64}$/.test(entry.hash)) throw failure("仓库技能文件摘要无效");
          safePath(entry.path);
        }
      }
      if (skill.issues !== undefined && (!Array.isArray(skill.issues) || skill.issues.length > 16)) throw failure("仓库技能诊断状态无效");
    }
  }
  for (const record of value.installs) {
    if (!record || typeof record.id !== "string" || typeof record.complete !== "boolean" || !Array.isArray(record.files) || !record.files.length || record.files.length > 1000 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(record.commit || "")) throw failure("仓库安装记录无效");
    if (!isRepositoryRootKey(record.root)) throw failure("技能安装位置无效");
    if (record.workspace !== undefined && (typeof record.workspace !== "string" || !record.workspace || record.workspace.length > 1024 || record.root === "agents")) throw failure("仓库安装工作区无效");
    if (record.disabledOnInstall !== undefined && typeof record.disabledOnInstall !== "boolean") throw failure("仓库安装策略无效");
    if (record.trashId !== undefined && (typeof record.trashId !== "string" || !/^\d+-[a-f0-9-]{36}$/.test(record.trashId))) throw failure("仓库回收记录无效");
    if (record.restoreFingerprint !== undefined && (typeof record.restoreFingerprint !== "string" || !record.trashId || !/^[a-f0-9]{64}$/.test(record.restoreFingerprint))) throw failure("仓库恢复记录无效");
    if (record.uninstallFingerprint !== undefined && (!record.trashId || !/^[a-f0-9]{64}$/.test(record.uninstallFingerprint))) throw failure("仓库卸载记录无效");
    if (record.trashEntries !== undefined && (!record.trashId || !validSkillEntries(record.trashEntries, record.name))) throw failure("回收资源形态无效");
    if (record.backup !== undefined) {
      const backup = record.backup;
      if (!backup || typeof backup !== "object" || typeof backup.key !== "string" || !/^[a-f0-9-]{36}$/.test(backup.key) || typeof backup.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(backup.fingerprint) || !backup.record || typeof backup.record !== "object") {
        throw failure("仓库备份记录无效");
      }
    }
    safePath(record.path, true);
    safePath(record.name);
    if (record.name.includes("/")) throw failure("仓库安装名称无效");
    for (const entry of record.files) {
      if (!entry || !/^[a-f0-9]{64}$/.test(entry.hash)) throw failure("仓库安装摘要无效");
      safePath(entry.path);
    }
  }
  if (value.catalogInstalls !== undefined) {
    if (!Array.isArray(value.catalogInstalls)) throw failure("目录安装状态格式无效");
    for (const item of value.catalogInstalls) {
      if (typeof item === "string") {
        if (!/^(?:clawhub|skillsh):[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}){1,2}$/.test(item)) throw failure("目录安装记录格式无效");
      } else if (item && typeof item === "object") {
        if (typeof item.id !== "string" || !/^(?:nacos:[a-f0-9]{64}$|(?:clawhub|skillsh):[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}){1,2}$)/.test(item.id)) throw failure("目录安装记录格式无效");
        if (typeof item.name !== "string" || !item.name.trim() || item.name.length > 128) throw failure("目录安装技能名称无效");
        safePath(item.name);
        if (item.name.includes("/")) throw failure("目录安装技能名称无效");
        if (item.root !== undefined && !isRepositoryRootKey(item.root)) throw failure("技能安装位置无效");
        if (item.workspace !== undefined && (item.root !== "dsh" || typeof item.workspace !== "string" || !item.workspace || item.workspace.length > 1024)) throw failure("目录安装工作区无效");
        if (item.trashId !== undefined && (typeof item.trashId !== "string" || !/^\d+-[a-f0-9-]{36}$/.test(item.trashId))) throw failure("目录回收记录无效");
        if (item.restoreFingerprint !== undefined && (!item.trashId || !/^[a-f0-9]{64}$/.test(item.restoreFingerprint))) throw failure("目录恢复记录无效");
        if (item.uninstallFingerprint !== undefined && (!item.trashId || !/^[a-f0-9]{64}$/.test(item.uninstallFingerprint))) throw failure("目录回收记录无效");
        if (item.trashEntries !== undefined && (!item.trashId || !validSkillEntries(item.trashEntries, item.name))) throw failure("目录回收资源形态无效");
        if (item.disabledOnInstall !== undefined && typeof item.disabledOnInstall !== "boolean") throw failure("目录安装策略无效");
        if (item.seriesId !== undefined && (typeof item.seriesId !== "string" || !NACOS_SERIES_RE.test(item.seriesId))) throw failure("目录安装系列标识无效");
        if (item.installedVersion !== undefined && (typeof item.installedVersion !== "string" || !NACOS_VERSION_RE.test(item.installedVersion))) throw failure("目录安装版本无效");
        if (item.namespaceId !== undefined && (typeof item.namespaceId !== "string" || !NACOS_NAMESPACE_RE.test(item.namespaceId))) throw failure("目录安装命名空间无效");
        if (item.complete !== undefined && typeof item.complete !== "boolean") throw failure("目录安装确认状态无效");
        if (item.complete === false && (!item.root || !item.files?.length)) throw failure("目录安装意图无效");
        if (item.files !== undefined) {
          if (!Array.isArray(item.files) || !item.files.length || item.files.length > 1000) throw failure("目录安装摘要无效");
          for (const file of item.files) {
            if (!file || !/^[a-f0-9]{64}$/.test(file.hash)) throw failure("目录安装摘要无效");
            safePath(file.path);
          }
        }
        if (item.pendingUpgrade !== undefined) {
          const pu = item.pendingUpgrade;
          if (!pu || typeof pu !== "object" || Array.isArray(pu) || item.complete !== true || item.trashId !== undefined || item.root !== "dsh") {
            throw failure("目录升级意图状态无效");
          }
          if (typeof pu.id !== "string" || !/^nacos:[a-f0-9]{64}$/.test(pu.id) || typeof pu.installedVersion !== "string" || !NACOS_VERSION_RE.test(pu.installedVersion)) {
            throw failure("目录升级目标标识无效");
          }
          if (pu.seriesId !== undefined && (typeof pu.seriesId !== "string" || !NACOS_SERIES_RE.test(pu.seriesId))) {
            throw failure("目录升级系列标识无效");
          }
          if (pu.namespaceId !== undefined && (typeof pu.namespaceId !== "string" || !NACOS_NAMESPACE_RE.test(pu.namespaceId))) {
            throw failure("目录升级命名空间无效");
          }
          if (pu.previousDiskFingerprint !== undefined && (typeof pu.previousDiskFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(pu.previousDiskFingerprint))) {
            throw failure("目录升级快照摘要无效");
          }
          if (pu.keepEnabled !== undefined && typeof pu.keepEnabled !== "boolean") {
            throw failure("目录升级启用策略无效");
          }
          if (!Array.isArray(pu.files) || !pu.files.length || pu.files.length > 1000) throw failure("目录升级摘要无效");
          for (const file of pu.files) {
            if (!file || !/^[a-f0-9]{64}$/.test(file.hash)) throw failure("目录升级摘要无效");
            safePath(file.path);
          }
        }
      } else {
        throw failure("目录安装记录格式无效");
      }
    }
  }
  if (value.pendingTrashDeletes !== undefined) {
    // 每个事务会触发若干次 lstat，条数必须有上限；但上限过低会让磁盘故障期间
    // 累积的事务把整份状态判为损坏、连页面都打不开，所以放宽到 256 同时仍是有界的。
    if (!Array.isArray(value.pendingTrashDeletes) || value.pendingTrashDeletes.length > 256) throw failure("永久删除事务无效");
    const ids = new Set<string>();
    for (const pending of value.pendingTrashDeletes) {
      if (!pending || typeof pending.id !== "string" || !/^\d+-[a-f0-9-]{36}$/.test(pending.id) || ids.has(pending.id) || !Array.isArray(pending.installs) || !Array.isArray(pending.catalogInstalls) || !pending.installs.length && !pending.catalogInstalls.length) throw failure("永久删除事务无效");
      ids.add(pending.id);
      if ([...pending.installs, ...pending.catalogInstalls].some(record => !record || record.trashId !== pending.id) || value.installs.some(record => record.trashId === pending.id) || value.catalogInstalls?.some(record => typeof record !== "string" && record.trashId === pending.id)) throw failure("永久删除事务身份无效");
      validateStoredState({ version: 1, repositories: [], installs: pending.installs, catalogInstalls: pending.catalogInstalls });
    }
  }
}

export function createInstallationManager({ local, log, registeredWorkspaces, onWorkspaceIndexBuild, getPresetRoots }: {
  local: InstallationPort;
  log?: Log; registeredWorkspaces?: () => string[] | undefined;
  onWorkspaceIndexBuild?: () => void; getPresetRoots?: () => Promise<SkillRoot[] | undefined>;
}) {
  const { createWorkspaceIndex,deleteSkill,importUploadedSkill,listTrash,managerHomePath,permanentlyDeleteTrash,projectRootForRecord,readManagerState,renameWithRetry,resolveWorkspaceTarget,restoreTrash: restoreSkillTrash,setSkillEnabled,state,trashLocationKey,trashRootPath } = local;
  const { recordInstallRoot,repositoryInstallRoot } = createInstallationRecords(local);
  const fetchPresetRoots = async () => (getPresetRoots ? (await getPresetRoots()) || [] : []);
  const file = join(managerHomePath(), "repositories.json");
  const managerPath = resolve(managerHomePath());
  const queueKey = process.platform === "win32" ? managerPath.toLowerCase() : managerPath;
  const refreshVersions = new Map<string, number>();
  let catalogWarnings: Array<{ id: string; code: string; error: string; params?: Record<string, unknown> }> = [];
  const recoveryNotices: Array<{ id: string; code: string; error: string; params?: Record<string, unknown> }> = [];
  let activeIndex: ReturnType<typeof createWorkspaceIndex> | undefined;
  const serialize = <T>(task: () => T | Promise<T>, recover = true, recoverDeletes = true): Promise<T> => {
    const run = async () => {
      stateCache = undefined;
      const index = createWorkspaceIndex(registeredWorkspaces?.(), { onBuild: onWorkspaceIndexBuild });
      const previous = activeIndex;
      activeIndex = index;
      try {
        if (recoverDeletes) await recoverTrashDeletes(await preloadedState());
        if (recover) await recoverPending(await preloadedState());
        return await task();
      } finally { activeIndex = previous; }
    };
    const next = (queues.get(queueKey) ?? Promise.resolve()).then(run, run);
    queues.set(queueKey, next);
    const release = () => { if (queues.get(queueKey) === next) queues.delete(queueKey); };
    void next.then(release, release);
    return next;
  };
  function requestIndex() { return activeIndex ?? createWorkspaceIndex(registeredWorkspaces?.(), { onBuild: onWorkspaceIndexBuild }); }
  async function indexedFor(record: { workspace?: string }) { return record.workspace === undefined ? undefined : requestIndex().load(); }
  const resolveInstallRoot = async (
    record: { root?: unknown; workspace?: string },
    registered?: string[],
    indexed?: Awaited<ReturnType<typeof indexRegisteredWorkspaces>>,
    presetRoots?: SkillRoot[],
  ) => {
    const presets = presetRoots ?? await fetchPresetRoots();
    return recordInstallRoot(record, registered, indexed, presets);
  };
  async function read(): Promise<RepositoryState> {
    try {
      const homeInfo = await fs.lstat(managerHomePath());
      if (homeInfo.isSymbolicLink() || !homeInfo.isDirectory()) throw failure("仓库状态目录不安全");
      const info = await fs.lstat(file);
      if (info.isSymbolicLink() || !info.isFile() || info.size > STATE_READ_LIMIT) throw failure("仓库状态文件不安全");
      const value: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      validateStoredState(value);
      for (const repo of value.repositories) {
        if (repo.url) {
          try {
            const fresh = parseStoredRepoSource({ url: repo.url, ref: repo.ref, subdirectory: repo.subdirectory });
            repo.owner = fresh.owner;
            repo.name = fresh.name;
          } catch (error) { if (!isExpectedOperationError(error)) throw error; }
        }
      }
      return value;
    } catch (caught) { const error = caught as CodedError;
      if (!(caught instanceof SyntaxError) && !isExpectedOperationError(caught)) throw caught;
      if (error.code === "ENOENT") return { version: 1, repositories: [], installs: [] };
      throw failure("仓库状态文件损坏或无法读取，请保留文件并修复后重试", "error.repo.state");
    }
  }
  async function write(value: RepositoryState, allowShrink = false, deleteCommit?: RepositoryState, compact = false) {
    validateStoredState(value);
    // 只有永久删除事务用紧凑格式腾出临时空间。其他清理路径必须保持缩进，
    // 否则「压缩后必然变小」会让 16 MiB 闸门对它们形同虚设。
    const indent = compact ? undefined : 2;
    const text = JSON.stringify(value, null, indent);
    const bytes = Buffer.byteLength(text, "utf8");
    const currentBytes = allowShrink ? await currentStateBytes() : 0;
    // The prepared delete can grow briefly, but only if its exact commit shrinks
    // the pre-transaction file; the hard read limit still applies to both writes.
    const commitBytes = deleteCommit ? Buffer.byteLength(JSON.stringify(deleteCommit, null, indent), "utf8") : Infinity;
    if (bytes > STATE_READ_LIMIT || bytes > STATE_LIMIT && !(allowShrink && (bytes < currentBytes || deleteCommit && commitBytes < currentBytes))) throw failure("安装来源状态超过 16 MiB。请先清理不需要的回收记录或旧身份，仍有效的安装副本会保留。", "error.repo.capacity");
    await fs.mkdir(managerHomePath(), { recursive: true });
    if ((await fs.lstat(managerHomePath())).isSymbolicLink()) throw failure("仓库状态目录不能是链接");
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, text, { encoding: "utf8", flag: "wx" });
      await fs.rename(temporary, file);
      // 失效缓存是防呆：当前所有写入都是就地改缓存里的同一个对象，这次清空观察不到差别；
      // 留给将来把写出对象做成副本的调用方，避免它们读到写盘前的解析结果。
      stateGeneration += 1;
      stateCache = undefined;
    } finally { await fs.rm(temporary, { force: true }); }
  }
  async function currentStateBytes() {
    try { return (await fs.lstat(file)).size; } catch (error) { if (isExpectedOperationError(error) && error.code === "ENOENT") return 0; throw error; }
  }
  // 同一次 serialize 内复用同一次解析：恢复流程与任务体都要读状态，重复解析在
  // 接近 16 MiB 时是每请求上百毫秒。
  // 作用域严格是一次请求：run 开始时清空、每次写盘后清空。否则写失败留下的
  // 脏对象会被下一次请求当成真实状态复用，恢复重试就被静默吞掉了。
  let stateGeneration = 0;
  let stateCache: { generation: number; value: RepositoryState } | undefined;
  async function preloadedState(): Promise<RepositoryState> {
    if (stateCache && stateCache.generation === stateGeneration) return stateCache.value;
    const value = await read();
    stateCache = { generation: stateGeneration, value };
    return value;
  }
  async function matches(record: InstallRecord, fingerprint = signature(record.files), registered = registeredWorkspaces?.(), indexed?: Awaited<ReturnType<typeof indexRegisteredWorkspaces>>) {
    try {
      safePath(record.name);
      const rootPath = (await resolveInstallRoot(record, registered, indexed)).path;
      if (record.trashEntries) return (await readSkillManifest(rootPath, record.name)).fingerprint === fingerprint;
      // 一次完整遍历同时检查链接、额外文件和内容变化，不能只检查已知文件。
      return signature(fileIndex(await readSkillTree(join(rootPath, record.name)))) === fingerprint;
    } catch (error) { if (!isExpectedOperationError(error)) throw error; return false; }
  }
  async function absentTrashPath(path: string) {
    try { await fs.lstat(path); return false; }
    catch (error) { if (!isExpectedOperationError(error)) throw error; return error.code === "ENOENT"; }
  }
  async function recoverTrashDeletes(loaded?: RepositoryState) {
    const data = loaded ?? await read();
    if (!data.pendingTrashDeletes?.length) return;
    for (const pending of data.pendingTrashDeletes) {
      let exists: boolean;
      try { await fs.lstat(join(trashRootPath(), pending.id)); exists = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; exists = false; }
      if (exists) {
        data.installs.push(...pending.installs);
        (data.catalogInstalls ||= []).push(...pending.catalogInstalls);
      }
    }
    delete data.pendingTrashDeletes;
    await write(data, true, undefined, true);
  }
  async function hasRestoreReceipt(record: InstallRecord | CatalogInstallRecord) {
    try {
      const receipt = join(trashRootPath(), `.restored-${record.trashId}`);
      const directory = await fs.lstat(receipt), file = await fs.lstat(join(receipt, "metadata.json"));
      if (!directory.isDirectory() || directory.isSymbolicLink() || !file.isFile() || file.isSymbolicLink() || file.size > 32 << 10) return false;
      const metadata = JSON.parse(await fs.readFile(join(receipt, "metadata.json"), "utf8"));
      return metadata.id === record.trashId && metadata.name === record.name && (record.workspace ? metadata.root?.scope === "project" && metadata.root.projectRoot === record.workspace : (metadata.root?.scope === "user" || metadata.root?.scope === "preset") && metadata.root.key === (record.root || "dsh")) && ("path" in record ? metadata.repository?.id === record.id && metadata.repository.path === record.path : Array.isArray(metadata.catalog) && metadata.catalog.includes(record.id)) && validSkillEntries(metadata.entries, record.name) && (!record.trashEntries || JSON.stringify(metadata.entries.slice().sort()) === JSON.stringify(record.trashEntries.slice().sort()));
    } catch (error) { if (!(error instanceof SyntaxError) && !isExpectedOperationError(error)) throw error; return false; }
  }
  async function rollbackCatalogStage(record: CatalogInstallRecord) {
    if (!record.trashId || !record.uninstallFingerprint || !record.trashEntries) return;
    const stage = join(trashRootPath(), `.stage-${record.trashId}`);
    if (await absentTrashPath(stage) || !await absentTrashPath(join(trashRootPath(), record.trashId))) return;
    const info = await fs.lstat(stage);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    const children = await fs.readdir(stage);
    if (children.some(name => !record.trashEntries!.includes(name) && name !== 'metadata.json')) return;
    if (children.includes('metadata.json')) {
      const metadataInfo = await fs.lstat(join(stage, 'metadata.json'));
      if (!metadataInfo.isFile() || metadataInfo.isSymbolicLink() || metadataInfo.size > 32 << 10) return;
      const metadata = JSON.parse(await fs.readFile(join(stage, 'metadata.json'), 'utf8'));
      if (metadata.id !== record.trashId || metadata.name !== record.name || !metadata.catalog?.includes(record.id)) return;
    }
    const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
    const optional = async (parent: string) => {
      try { return await readSkillManifest(parent, record.name); }
      catch (error) { if (isExpectedOperationError(error) && error.code === 'ENOENT') return { entries: [], files: [] }; throw error; }
    };
    const original = await optional(root.path), staged = await optional(stage);
    const entries = [...original.entries, ...staged.entries];
    if (new Set(entries).size !== entries.length || skillManifestFingerprint(entries, [...original.files, ...staged.files]) !== record.uninstallFingerprint) return;
    for (const entry of staged.entries) await moveEntryAcrossDevices(join(stage, entry), join(root.path, entry));
    if (children.includes('metadata.json')) await fs.unlink(join(stage, 'metadata.json'));
    await fs.rmdir(stage);
  }
  async function rollbackInstallStage(record: InstallRecord) {
    if (!record.trashId || !record.uninstallFingerprint || !record.trashEntries) return;
    const stage = join(trashRootPath(), `.stage-${record.trashId}`);
    if (await absentTrashPath(stage) || !await absentTrashPath(join(trashRootPath(), record.trashId))) return;
    const info = await fs.lstat(stage);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    const children = await fs.readdir(stage);
    if (children.some(name => !record.trashEntries!.includes(name) && name !== 'metadata.json')) return;
    if (children.includes('metadata.json')) {
      const metadataInfo = await fs.lstat(join(stage, 'metadata.json'));
      if (!metadataInfo.isFile() || metadataInfo.isSymbolicLink() || metadataInfo.size > 32 << 10) return;
      const metadata = JSON.parse(await fs.readFile(join(stage, 'metadata.json'), 'utf8'));
      if (metadata.id !== record.trashId || metadata.name !== record.name || metadata.repository?.id !== record.id || metadata.repository?.path !== record.path) return;
    }
    const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
    const optional = async (parent: string) => {
      try { return await readSkillManifest(parent, record.name); }
      catch (error) { if (isExpectedOperationError(error) && error.code === 'ENOENT') return { entries: [], files: [] }; throw error; }
    };
    const original = await optional(root.path), staged = await optional(stage);
    const entries = [...original.entries, ...staged.entries];
    if (new Set(entries).size !== entries.length || skillManifestFingerprint(entries, [...original.files, ...staged.files]) !== record.uninstallFingerprint) return;
    for (const entry of staged.entries) await moveEntryAcrossDevices(join(stage, entry), join(root.path, entry));
    if (children.includes('metadata.json')) await fs.unlink(join(stage, 'metadata.json'));
    await fs.rmdir(stage);
  }
  async function recoverPending(loaded?: RepositoryState) {
    catalogWarnings = [];
    const data = loaded ?? await read(); let recovered = false;
    const recoveredCatalogIds: string[] = [];
    const recoveredInstallIds: string[] = [];
    const restoredIds: string[] = [];
    const registered = requestIndex().registered;
    for (const record of data.installs.filter(item => item.trashId && item.uninstallFingerprint && !item.restoreFingerprint)) {
      const id = record.trashId!;
      try { await rollbackInstallStage(record); }
      catch (error) {
        if (!(error instanceof SyntaxError) && !isExpectedOperationError(error)) throw error;
        catalogWarnings.push({ id: record.id, code: "error.repo.installState", error: "回收暂存资源仍待核验，请恢复磁盘写入后重试" });
        continue;
      }
      const occupied = data.installs.some(other => other !== record && !other.trashId && (other.root || "dsh") === (record.root || "dsh") && (other.workspace ?? null) === (record.workspace ?? null) && other.name.toLowerCase() === record.name.toLowerCase());
      if (!occupied && await absentTrashPath(join(trashRootPath(), id)) && await absentTrashPath(join(trashRootPath(), `.stage-${id}`)) && await matches(record, record.uninstallFingerprint, registered, await indexedFor(record))) {
        delete record.trashId; delete record.uninstallFingerprint; delete record.trashEntries;
        for (const item of catalogRecords(data).filter(item => item.trashId === id)) { delete item.trashId; delete item.uninstallFingerprint; delete item.trashEntries; }
        recovered = true; recoveredInstallIds.push(`${record.id}:${record.path}`);
      }
    }
    for (const record of catalogRecords(data).filter(item => item.trashId && item.uninstallFingerprint && !item.restoreFingerprint)) {
      const id = record.trashId!;
      try { await rollbackCatalogStage(record); }
      catch (error) {
        if (!(error instanceof SyntaxError) && !isExpectedOperationError(error)) throw error;
        catalogWarnings.push({ id: record.id, code: "error.repo.installState", error: "回收暂存资源仍待核验，请恢复磁盘写入后重试" });
        continue;
      }
      const occupied = catalogRecords(data).some(other => other !== record && !other.trashId && locationKey(other) === locationKey(record));
      if (!occupied && await absentTrashPath(join(trashRootPath(), id)) && await absentTrashPath(join(trashRootPath(), `.stage-${id}`)) && await catalogMatches(record, record.uninstallFingerprint!)) {
        delete record.trashId; delete record.uninstallFingerprint; delete record.trashEntries;
        recovered = true; recoveredCatalogIds.push(record.id);
      }
    }
    for (const record of data.installs.filter(record => !record.complete && !record.trashId)) {
      if (await matches(record, signature(record.files), registered, await indexedFor(record))) {
        try {
          if (record.disabledOnInstall === false) {
            const root = await resolveInstallRoot(record, registered, await indexedFor(record));
            await enableCatalog(root, record.name, true);
          }
          record.complete = true; recovered = true; recoveredInstallIds.push(`${record.id}:${record.path}`);
        } catch (error) {
          if (!isExpectedOperationError(error)) throw error;
          catalogWarnings.push({ id: record.id, code: "error.repo.installState", error: "技能文件和安装意图已保留，启用策略暂时不可写；修复策略后重试" });
        }
      }
    }
    for (const record of data.installs.filter(record => record.trashId && record.restoreFingerprint)) {
      // Intent or Trash absence alone cannot authorize a same-name replacement.
      // Require the atomic successful-restore receipt and exact restored files.
      if (await hasRestoreReceipt(record) && await matches(record, record.restoreFingerprint, registered, await indexedFor(record))) {
        restoredIds.push(record.trashId!);
        delete record.trashId; delete record.restoreFingerprint; delete record.uninstallFingerprint; delete record.trashEntries; recovered = true;
      }
    }
    for (const record of catalogRecords(data)) {
      if (record.complete === false && !record.trashId && record.files?.length && record.root) {
        if (await catalogMatches(record, signature(record.files))) {
          try {
            const root = await resolveInstallRoot(record, registered, await indexedFor(record));
            if (!record.disabledOnInstall) await enableCatalog(root, record.name, true);
            record.complete = true; recovered = true; recoveredCatalogIds.push(record.id);
          } catch (error) {
            if (!isExpectedOperationError(error)) throw error;
            // 单个副本恢复失败不能拦截列表或无关事务；持久意图仍保留未确认状态。
            catalogWarnings.push({ id: record.id, code: "error.repo.installState", error: "技能文件和安装意图已保留，启用策略暂时不可写；修复策略后重试" });
          }
        }
      }
    }
    for (const record of catalogRecords(data).filter(record => record.root && record.trashId && record.restoreFingerprint)) {
      if (await hasRestoreReceipt(record) && await catalogMatches(record, record.restoreFingerprint!)) {
        restoredIds.push(record.trashId!);
        delete record.trashId; delete record.restoreFingerprint; delete record.uninstallFingerprint; delete record.trashEntries; recovered = true;
      }
    }
    const recoveredOldUpgrades: Array<{ id: string; name: string }> = [];
    for (const record of catalogRecords(data).filter(record => record.pendingUpgrade && !record.trashId && record.root)) {
      const pu = record.pendingUpgrade!;
      if (await catalogMatches(record, signature(pu.files))) {
        try {
          const root = await resolveInstallRoot(record, registered, await indexedFor(record));
          if (!pu.keepEnabled && root.toggleable !== false && root.kind !== "preset") {
            const disabled = await setSkillEnabled(root, record.name, false, log);
            if (disabled && "ok" in disabled && disabled.ok === false) throw failure(disabled.error, disabled.code || "error.repo.installState");
          }
          record.id = pu.id;
          if (pu.seriesId) record.seriesId = pu.seriesId;
          record.installedVersion = pu.installedVersion;
          if (pu.namespaceId) record.namespaceId = pu.namespaceId;
          record.files = pu.files;
          record.disabledOnInstall = true;
          delete record.pendingUpgrade;
          recovered = true;
          recoveredCatalogIds.push(record.id);
        } catch (error) {
          if (!isExpectedOperationError(error)) throw error;
          catalogWarnings.push({ id: record.id, code: "error.repo.installState", error: "技能升级文件已保留，启用策略暂时不可写；修复策略后重试" });
        }
      } else if (await upgradeKeptOriginal(record, pu)) {
        delete record.pendingUpgrade;
        recovered = true;
        recoveredCatalogIds.push(record.id);
        recoveredOldUpgrades.push({ id: record.id, name: record.name });
      }
    }
    const settledMergeBackups: string[] = [];
    const normalizedRecordLocation = (item: InstallRecord | CatalogInstallRecord) =>
      "path" in item
        ? locationKey({ root: item.root || "dsh", workspace: item.workspace, name: item.name })
        : locationKey(item);
    for (const record of [...data.installs, ...catalogRecords(data)].filter(record => record.trashId && record.uninstallFingerprint && !record.restoreFingerprint)) {
      // 合并卸载的收尾：副本已并入回收站的同内容条目，而这次登记的条目与暂存都不存在、原位置也没有该技能时，结清来源记录。
      // 只结清能与回收站现存记录按身份、位置和摘要对上的，其余悬空记录保持不动。
      if (!(await absentTrashPath(join(trashRootPath(), record.trashId!)) && await absentTrashPath(join(trashRootPath(), `.stage-${record.trashId!}`)))) continue;
      if (await copyPresent(record)) continue;
      const twin = [...data.installs, ...catalogRecords(data)].find(other => other !== record && other.trashId && other.uninstallFingerprint === record.uninstallFingerprint
        && normalizedRecordLocation(other) === normalizedRecordLocation(record)
        && ("path" in record
          ? "path" in other && other.id === record.id && other.path === record.path && other.commit === record.commit
          : !("path" in other) && other.id === record.id && other.seriesId === record.seriesId && other.installedVersion === record.installedVersion && other.namespaceId === record.namespaceId));
      if (!twin || await absentTrashPath(join(trashRootPath(), twin.trashId!))) continue;
      if ("path" in record) data.installs = data.installs.filter(item => item !== record);
      else data.catalogInstalls = (data.catalogInstalls || []).filter(item => item !== record);
      if ("backup" in record && record.backup?.key) settledMergeBackups.push(record.backup.key);
      recovered = true;
    }
    // 仅恢复与安装/恢复意图完全相同的目录；保留任何本地修改，不删除或覆盖文件。
    if (recovered) {
      try { await write(data, true); }
      catch (error) {
        if (!isExpectedOperationError(error)) throw error;
        for (const id of [...new Set([...recoveredCatalogIds, ...restoredIds, ...recoveredInstallIds])]) catalogWarnings.push({ id, code: "error.repo.installState", error: "技能文件已保留，恢复确认暂时无法写入；恢复磁盘写入后重试" });
        return; // 不删除恢复凭据，让下一次读取仍可重试。
      }
      for (const item of recoveredOldUpgrades) {
        recoveryNotices.push({
          id: item.id,
          code: "warning.nacos.upgradeInterrupted",
          params: { name: item.name },
          error: `技能「${item.name}」上次升级在替换文件前中断，已保留原版本；如升级前处于启用状态，请确认启用开关。`,
        });
        log?.("nacos.upgrade.recoveredOldVersion", { name: item.name });
      }
      for (const id of restoredIds) await fs.rm(join(trashRootPath(), `.restored-${id}`), { recursive: true, force: true }).catch(() => undefined);
      if (settledMergeBackups.length) await removeSupersededBackups(settledMergeBackups, data);
    }
  }
  function catalogRecords(data: RepositoryState): CatalogInstallRecord[] {
    return (data.catalogInstalls || []).filter((record): record is CatalogInstallRecord => typeof record !== "string");
  }
  const locationKey = (record: { root?: string; workspace?: string; name: string }) => JSON.stringify([
    record.root, record.workspace === undefined ? null : process.platform === "win32" ? resolve(record.workspace).toLowerCase() : resolve(record.workspace), record.name,
  ]);
  async function catalogLocation(input: { root?: unknown; workspace?: string } = {}, allowProjectRoot = false) {
    if (input.workspace !== undefined) {
      if (input.root !== undefined && input.root !== "dsh") throw failure("工作区只能安装到项目 DSH skills");
      const registered = requestIndex().registered;
      const target = await resolveWorkspaceTarget(input.workspace, registered);
      if ("ok" in target && target.ok === false) {
        if (allowProjectRoot && target.code === "error.workspace.unregistered") {
          const byProjectRoot = await projectRootForRecord(input.workspace, registered, await requestIndex().load());
          if (!("ok" in byProjectRoot)) {
            return { root: "dsh" as const, workspace: byProjectRoot.root.projectRoot };
          }
        }
        throw failure(target.error, target.code, target.params);
      }
      return { root: "dsh" as const, workspace: (target as { root: { projectRoot: string } }).root.projectRoot };
    }
    const presetRoots = await fetchPresetRoots();
    return { root: repositoryInstallRoot(input.root, presetRoots).key };
  }
  async function isCatalogSkillEnabled(root: SkillRoot, name: string): Promise<boolean> {
    const policy = await readManagerState();
    if (!policy.writable) return false;
    const sourceEnabled = root.kind === "project-dsh" || policy.state.sources[root.key] !== false;
    if (!sourceEnabled) return false;
    return !(policy.state.disabledSkills[root.key] || []).includes(name);
  }
  function restoreCatalogRecord(record: CatalogInstallRecord, snapshot: CatalogInstallRecord) {
    for (const key of Object.keys(record) as Array<keyof CatalogInstallRecord>) {
      if (!(key in snapshot)) delete record[key];
    }
    Object.assign(record, snapshot);
  }
  function selectCatalogSeriesCopy(
    records: CatalogInstallRecord[],
    seriesId: string,
    name: string,
    location: { root: string; workspace?: string },
  ): CatalogInstallRecord {
    const sameLocation = (record: CatalogInstallRecord) =>
      !record.trashId &&
      record.root === location.root &&
      (location.workspace !== undefined
        ? record.workspace !== undefined && targetIdentity(record.workspace) === targetIdentity(location.workspace)
        : record.workspace === undefined);
    const hits = records.filter((record) => sameLocation(record) && record.seriesId === seriesId);
    if (!hits.length) {
      const legacy = records.some((record) => sameLocation(record) && !record.seriesId && record.id.startsWith("nacos:") && record.name === name);
      if (legacy) {
        throw Object.assign(
          failure("检测到旧版企业技能安装记录（版本与来源不可核验），请先移入回收站后重新安装", "error.repo.invalid"),
          { statusCode: 409 },
        );
      }
    }
    if (hits.length !== 1) {
      throw Object.assign(
        failure(hits.length ? "同源企业技能安装记录不唯一，请明确选择位置" : "未找到可升级的企业技能安装记录，请先从企业技能库安装", "error.nacos.notFound"),
        { statusCode: hits.length ? 409 : 404 },
      );
    }
    const record = hits[0];
    if (record.complete !== true || record.pendingUpgrade) {
      throw Object.assign(failure("该技能已有未确认的安装或升级操作，请先核对结果", "error.proto.busy"), { statusCode: 409 });
    }
    if (!record.files?.length) {
      throw Object.assign(failure("旧版安装记录缺少文件摘要，请移入回收站后重新安装", "error.repo.invalid"), { statusCode: 400 });
    }
    return record;
  }
  async function enableCatalog(root: SkillRoot, name: string, respectDisabled = false) {
    try {
      if (respectDisabled) {
        const current = await readManagerState();
        if (!current.writable) throw failure("启用策略不可写", "error.repo.installState");
        // 来源确认失败后，用户的新停用选择优先于原安装的启用意图。
        if (current.state.disabledSkills[root.key]?.includes(name)) return;
      }
      if (root.toggleable !== false && root.kind !== "preset") {
        const result = await setSkillEnabled(root, name, true, log);
        if (result && "ok" in result && result.ok === false) throw failure(result.error, result.code || "error.repo.installState");
      }
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      throw Object.assign(failure("技能文件和安装意图已保留，启用状态无法写入；恢复磁盘写入后重新打开发现页", "error.repo.installState"), { statusCode: 500 });
    }
  }
  async function catalogMatches(record: CatalogInstallRecord, fingerprint: string) {
    try {
      const presetRoots = await fetchPresetRoots();
      const root = await recordInstallRoot(record, requestIndex().registered, await indexedFor(record), presetRoots);
      if (record.trashEntries) return (await readSkillManifest(root.path, record.name)).fingerprint === fingerprint;
      return signature(fileIndex(await readSkillTree(join(root.path, record.name)))) === fingerprint;
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      return false;
    }
  }
  async function treeDigestMatches(dir: string, fingerprint: string) {
    try { return signature(fileIndex(await readSkillTree(dir))) === fingerprint; }
    catch (error) { if (!isExpectedOperationError(error)) throw error; return false; }
  }
  /** 技能（目录或同名 .md）是否仍在原位置；原位置无法核验时按「仍在」处理。 */
  async function copyPresent(record: { root?: unknown; workspace?: string; name: string }) {
    try {
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      for (const entry of [record.name, `${record.name}.md`]) {
        try { await fs.lstat(join(root.path, entry)); return true; }
        catch (error) { if (!isExpectedOperationError(error) || error.code !== "ENOENT") throw error; }
      }
      return false;
    } catch (error) { if (!isExpectedOperationError(error)) throw error; return true; }
  }
  /**
   * 升级中断后原版本是否仍在：目标位本来就是原版本；或替换到一半中断——目标位空缺、原版本还在临时备份里，此时把备份放回原位。
   * 目标位留有未知内容、或找不到摘要相符的备份时不处理，记录保持待确认，不覆盖任何文件。
   */
  async function upgradeKeptOriginal(record: CatalogInstallRecord, intent: CatalogPendingUpgrade) {
    if ((intent.previousDiskFingerprint && await catalogMatches(record, intent.previousDiskFingerprint)) || (record.files?.length && await catalogMatches(record, signature(record.files)))) return true;
    if (!record.files?.length) return false;
    const original = intent.previousDiskFingerprint ?? signature(record.files);
    try {
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      const targetDir = join(root.path, record.name);
      if (!(await absentTrashPath(targetDir))) return false;
      const upgradeRoot = join(managerHomePath(), "catalog-upgrades");
      const listed = await fs.readdir(upgradeRoot).catch(error => { if (isExpectedOperationError(error) && error.code === "ENOENT") return []; throw error; });
      const siblings = await fs.readdir(dirname(targetDir)).catch(error => { if (isExpectedOperationError(error) && error.code === "ENOENT") return []; throw error; });
      // 跨盘移动第一步会把原目录旁置为同盘隐藏目录，在那一步中断时原版本留在技能根下。
      const candidates = [
        ...listed.filter(name => name.startsWith(".backup-")).map(name => join(upgradeRoot, name)),
        ...siblings.filter(name => name.startsWith(".dsh-exdev-src-")).map(name => join(dirname(targetDir), name)),
      ];
      let restored = false;
      for (const candidate of candidates) {
        if (!(await treeDigestMatches(candidate, original))) continue;
        await moveDirectoryAcrossDevices(candidate, targetDir);
        restored = true;
        break;
      }
      if (restored) {
        // 新版本的暂存副本只是远端包的一份拷贝，原版本回位后即可清理。
        for (const name of listed) {
          if (!name.startsWith(".stage-")) continue;
          const stageDir = join(upgradeRoot, name);
          if (await treeDigestMatches(stageDir, signature(intent.files))) await rmWithRetry(stageDir).catch(() => undefined);
        }
      }
      return restored;
    } catch (error) { if (!isExpectedOperationError(error)) throw error; return false; }
  }
  /**
   * 副本已并入回收站的同内容条目：这次登记的事务记录随之结清。写入失败时不动已落盘的回收事务记录，
   * 下一次读取由 recoverPending 对照回收站里的同内容记录收尾。
   */
  async function settleMergedTrash(data: RepositoryState, catalogs: CatalogInstallRecord[], installs: InstallRecord[]) {
    const removedCatalogs = new Set(catalogs), removedInstalls = new Set(installs);
    data.installs = data.installs.filter((record) => !removedInstalls.has(record));
    if (data.catalogInstalls) data.catalogInstalls = data.catalogInstalls.filter((record) => typeof record === "string" || !removedCatalogs.has(record));
    try { await write(data, true); }
    catch (error) { if (!isExpectedOperationError(error)) throw error; return; }
    await removeSupersededBackups(installs.map((record) => record.backup?.key), data);
  }
  function catalogCopies(data: RepositoryState, root: SkillRoot, name: string) {
    const target = { root: root.scope === "project" ? "dsh" : root.key, workspace: root.projectRoot, name };
    return catalogRecords(data).filter(record => record.root && !record.trashId && locationKey(record) === locationKey(target));
  }
  function installCopies(data: RepositoryState, root: SkillRoot, name: string) {
    const target = { root: root.scope === "project" ? "dsh" : root.key, workspace: root.projectRoot, name };
    return data.installs.filter(record => !record.trashId && locationKey({ root: record.root || "dsh", workspace: record.workspace, name: record.name }) === locationKey(target));
  }
  const targetIdentity = (path: string) => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path));
  function repositoryOf(data: RepositoryState, id: string): Repository {
    if (typeof id !== "string" || !id) throw failure("仓库标识无效");
    const repo = data.repositories.find((item) => item.id === id);
    if (!repo) throw failure("仓库不存在", "error.repo.notFound");
    return repo;
  }
  async function dshTargetLocation(input: { root?: unknown; workspace?: string } = {}, allowProjectRoot = false): Promise<{ root: "dsh"; workspace?: string }> {
    if (input.root !== undefined && input.root !== "dsh") {
      throw failure("Git 仓库技能只能安装到全局 DSH 或已登记项目的 .dsh/skills", "error.repo.invalid");
    }
    if (input.workspace !== undefined) {
      const registered = requestIndex().registered;
      const target = await resolveWorkspaceTarget(input.workspace, registered);
      if ("ok" in target && target.ok === false) {
        if (allowProjectRoot && target.code === "error.workspace.unregistered") {
          const byProjectRoot = await projectRootForRecord(input.workspace, registered, await requestIndex().load());
          if (!("ok" in byProjectRoot)) {
            return { root: "dsh", workspace: byProjectRoot.root.projectRoot };
          }
        }
        throw failure(target.error, target.code, target.params);
      }
      return { root: "dsh", workspace: (target as { root: { projectRoot: string } }).root.projectRoot };
    }
    return { root: "dsh" };
  }
  async function selectInstallCopy(
    records: InstallRecord[],
    input: { id: string; path: string; root?: unknown; workspace?: string },
    missing: string,
  ): Promise<InstallRecord> {
    const location = await dshTargetLocation(input, true);
    const hits = records.filter(
      (record) =>
        record.id === input.id &&
        record.path === input.path &&
        record.complete &&
        !record.trashId &&
        (record.root || "dsh") === location.root &&
        (location.workspace !== undefined
          ? record.workspace !== undefined && targetIdentity(record.workspace) === targetIdentity(location.workspace)
          : record.workspace === undefined),
    );
    if (hits.length !== 1) throw failure(hits.length ? "安装记录不唯一，请明确选择安装位置" : missing, "error.repo.invalid");
    return hits[0];
  }
  async function ensureSafeBackupDir(dir: string): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
    for (let p = resolve(dir); ; p = dirname(p)) {
      const info = await fs.lstat(p);
      if (!(await isSafeAncestorDirectory(p, info))) throw failure("备份目录包含不安全链接", "error.repo.state");
      if (dirname(p) === p) break;
    }
  }
  async function rmWithRetry(target: string, retries = 8, delay = 40): Promise<void> {
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        await fs.rm(target, { recursive: true, force: true });
        return;
      } catch (caught) {
        const code = (caught as NodeJS.ErrnoException)?.code;
        if (attempt === retries - 1 || (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES")) throw caught;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  async function copyDirectoryPreservingMeta(srcDir: string, dstDir: string): Promise<void> {
    const seen = createPortablePathSet();
    async function walk(currSrc: string, currDst: string, relPrefix = ""): Promise<void> {
      const entries = await fs.readdir(currSrc, { withFileTypes: true });
      for (const item of entries) {
        if (!isPortableFileSegment(item.name)) {
          throw failure(`目录包含不安全或不可移植的路径名：${item.name}`, "error.repo.invalid");
        }
        const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
        safePath(rel);
        if (!seen.add(rel)) {
          throw failure(`目录包含大小写或规范化重复路径：${rel}`, "error.repo.invalid");
        }
        const fullSrc = join(currSrc, item.name);
        const fullDst = join(currDst, item.name);
        const info = await fs.lstat(fullSrc);
        if (info.isSymbolicLink()) {
          throw failure(`目录包含符号链接，已拒绝：${rel}`, "error.repo.invalid");
        }
        if (info.isDirectory()) {
          await fs.mkdir(fullDst, { recursive: true });
          await walk(fullSrc, fullDst, rel);
          if (process.platform !== "win32") {
            const dirMode = (info.mode & 0o777) | 0o700;
            await fs.chmod(fullDst, dirMode).catch(() => undefined);
          }
        } else if (info.isFile()) {
          const bytes = await fs.readFile(fullSrc);
          await fs.writeFile(fullDst, bytes, { flag: "wx" });
          if (process.platform !== "win32") {
            const fileMode = info.mode & 0o777;
            if (fileMode) await fs.chmod(fullDst, fileMode).catch(() => undefined);
          }
        } else {
          throw failure(`目录包含非常规文件：${rel}`, "error.repo.invalid");
        }
      }
    }
    await walk(srcDir, dstDir);
  }
  async function moveDirectoryAcrossDevices(src: string, dst: string): Promise<void> {
    try {
      await renameWithRetry(src, dst);
      return;
    } catch (caught) {
      if (!isExpectedOperationError(caught) || (caught as CodedError).code !== "EXDEV") throw caught;
    }
    // 跨盘符/跨文件系统回退：
    // 1. 先在源盘内原子旁置（同盘重命名遇文件锁直接原子失败，不破坏原目录）；
    const stagedSrc = join(dirname(src), `.dsh-exdev-src-${randomUUID()}`);
    await renameWithRetry(src, stagedSrc);
    const tmpDst = join(dirname(dst), `.dsh-exdev-${randomUUID()}`);
    try {
      // 2. 完整复制目录（保留空目录与文件可执行位）并逐字节核对内容摘要，再在目标盘原子落位；
      const sourceDigest = signature(fileIndex(await readSkillTree(stagedSrc)));
      await fs.mkdir(tmpDst);
      await copyDirectoryPreservingMeta(stagedSrc, tmpDst);
      const copiedDigest = signature(fileIndex(await readSkillTree(tmpDst)));
      if (copiedDigest !== sourceDigest) {
        throw Object.assign(failure("跨磁盘迁移校验失败，已保留原目录", "error.repo.state"), { statusCode: 500 });
      }
      await renameWithRetry(tmpDst, dst);
    } catch (copyErr) {
      await rmWithRetry(tmpDst).catch(() => undefined);
      await renameWithRetry(stagedSrc, src).catch(() => undefined);
      throw copyErr;
    }
    // 3. 目标副本已完整校验落位且原路径已腾空；尽力清理旁置目录，遇 EBUSY 绝不回删唯一完整目标副本。
    await rmWithRetry(stagedSrc).catch(() => undefined);
  }
  async function moveEntryAcrossDevices(src: string, dst: string): Promise<void> {
    try {
      await renameWithRetry(src, dst);
      return;
    } catch (caught) {
      if (!isExpectedOperationError(caught) || (caught as CodedError).code !== "EXDEV") throw caught;
    }
    const info = await fs.lstat(src);
    if (info.isDirectory()) {
      await moveDirectoryAcrossDevices(src, dst);
      return;
    }
    if (info.isFile()) {
      const stagedSrc = join(dirname(src), `.dsh-exdev-src-${randomUUID()}`);
      await renameWithRetry(src, stagedSrc);
      const tmpDst = join(dirname(dst), `.dsh-exdev-${randomUUID()}`);
      try {
        const bytes = await fs.readFile(stagedSrc);
        await fs.writeFile(tmpDst, bytes, { flag: "wx" });
        if (process.platform !== "win32") {
          const fileMode = info.mode & 0o777;
          if (fileMode) await fs.chmod(tmpDst, fileMode).catch(() => undefined);
        }
        await renameWithRetry(tmpDst, dst);
      } catch (copyErr) {
        await rmWithRetry(tmpDst).catch(() => undefined);
        await renameWithRetry(stagedSrc, src).catch(() => undefined);
        throw copyErr;
      }
      await rmWithRetry(stagedSrc).catch(() => undefined);
      return;
    }
    throw Object.assign(failure("无法跨磁盘迁移非常规条目", "error.repo.state"), { statusCode: 500 });
  }
  async function removeSupersededBackups(keys: Array<string | undefined>, data: RepositoryState): Promise<void> {
    const candidates = [...new Set(keys.filter((key): key is string => typeof key === "string" && /^[a-f0-9-]{36}$/.test(key)))];
    if (!candidates.length) return;
    const backupRoot = join(managerHomePath(), "repository-backups");
    const referenced = new Set<string>();
    for (const record of data.installs) {
      if (record.backup?.key) referenced.add(record.backup.key);
    }
    for (const pending of data.pendingTrashDeletes || []) {
      for (const record of pending.installs) {
        if (record.backup?.key) referenced.add(record.backup.key);
      }
    }
    // 仅精准清理明确被替换或永久删除的旧备份 key，绝不扫盘删除未登记的异常恢复备份。
    for (const key of candidates) {
      if (!referenced.has(key)) {
        await rmWithRetry(join(backupRoot, key)).catch(() => undefined);
      }
    }
  }
  async function projectRepoInstallations(data: RepositoryState, repoId: string, skill: RepositorySkill): Promise<RepositoryCopyView[]> {
    const copies: RepositoryCopyView[] = [];
    const registered = requestIndex().registered;
    const records = data.installs.filter((record) => record.id === repoId && record.path === skill.path && record.name === skill.name && !record.trashId);
    for (const record of records) {
      if ((record.root || "dsh") !== "dsh") continue;
      if (!record.complete) {
        copies.push({
          installedRoot: "dsh",
          ...(record.workspace !== undefined ? { installedWorkspace: record.workspace } : {}),
          state: "pending",
          tracked: false,
          updateAvailable: false,
          canRollback: false,
          canUninstall: false,
        });
        continue;
      }
      try {
        const root = await resolveInstallRoot(record, registered, await indexedFor(record));
        const targetDir = join(root.path, record.name);
        try { await fs.lstat(targetDir); }
        catch (caught) {
          if (isExpectedOperationError(caught) && caught.code === "ENOENT") continue;
          throw caught;
        }
        const localFiles = fileIndex(await readSkillTree(targetDir));
        const localUnmodified = signature(localFiles) === signature(record.files);
        const updateAvailable = !!skill.files?.length && signature(record.files) !== signature(skill.files);
        copies.push({
          installedRoot: "dsh",
          ...(record.workspace !== undefined ? { installedWorkspace: record.workspace } : {}),
          state: !localUnmodified ? "modified" : updateAvailable ? "update" : "installed",
          tracked: true,
          updateAvailable,
          canRollback: !!record.backup,
          canUninstall: true,
        });
      } catch (caught) {
        if (!isExpectedOperationError(caught)) throw caught;
        copies.push({
          installedRoot: "dsh",
          ...(record.workspace !== undefined ? { installedWorkspace: record.workspace } : {}),
          state: "unavailable",
          tracked: false,
          updateAvailable: false,
          canRollback: false,
          canUninstall: false,
        });
      }
    }
    return copies;
  }
  async function prepareRepositoryUpdate(
    input: { id: string; path: string; root?: unknown; workspace?: string; rollback?: boolean },
    data: RepositoryState,
  ) {
    const record = await selectInstallCopy(data.installs, input, "没有可追溯的安装记录，不能更新或回退");
    const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
    const target = join(root.path, record.name);
    const current = fileIndex(await readSkillTree(target));
    let backupEntries: Archive | undefined;
    let next: FileDigest[];
    let commit: string | null;
    let repo: Repository | undefined;
    let skill: RepositorySkill | undefined;
    if (input.rollback === true) {
      const backup = record.backup;
      if (
        !backup ||
        !/^[a-f0-9-]{36}$/.test(backup.key || "") ||
        backup.record?.name !== record.name ||
        backup.record?.id !== input.id ||
        backup.record?.path !== input.path ||
        (backup.record.root || "dsh") !== (record.root || "dsh") ||
        (backup.record.workspace ?? "") !== (record.workspace ?? "") ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(backup.record?.commit || "") ||
        !Array.isArray(backup.record?.files)
      ) {
        throw failure("没有有效的上一版备份", "error.repo.invalid");
      }
      backupEntries = await readSkillTree(join(managerHomePath(), "repository-backups", backup.key));
      next = fileIndex(backupEntries);
      if (signature(next) !== backup.fingerprint) throw failure("备份内容已变化，拒绝回退", "error.repo.invalid");
      commit = backup.record.commit;
    } else {
      repo = repositoryOf(data, input.id);
      skill = repo.skills.find((item) => item.path === input.path);
      if (repo.error || !skill?.valid || skill.name !== record.name || !skill.files?.length) {
        throw failure("请先成功刷新仓库；技能改名、无效或已移除时不能直接替换", "error.repo.invalid");
      }
      if (isEnterpriseSkillName(skill.name)) {
        const reserved = reservedSkillError(skill.name);
        throw failure(reserved.error, reserved.code, reserved.params);
      }
      next = skill.files;
      commit = repo.commit;
    }
    const token = hash(JSON.stringify({ id: input.id, path: input.path, root: record.root || "dsh", workspace: record.workspace ?? null, commit, current, next, rollback: input.rollback === true }));
    return { record, target, backupEntries, next, current, token, commit, repo, skill, localModified: signature(current) !== signature(record.files), changes: changesBetween(current, next) };
  }
  async function restoreCatalogTrash(id: string, options: MutationOptions) {
      const metadata = (await listTrash()).find(item => item.id === id);
      const data = await read();
      const records = catalogRecords(data).filter(record => record.trashId === id && metadata?.catalog?.includes(record.id));
      if (!records.length) return restoreSkillTrash(id, log, options);
      for (const record of records) {
        if (metadata!.name !== record.name || (record.workspace ? metadata!.root?.projectRoot !== record.workspace || metadata!.root.scope !== "project" : (metadata!.root?.scope !== "user" && metadata!.root?.scope !== "preset") || metadata!.root.key !== record.root)) throw failure("回收站来源与目录身份不一致");
        if (!validSkillEntries(metadata!.entries, record.name)) throw failure("回收资源形态无效");
        record.restoreFingerprint = (await readSkillManifest(join(trashRootPath(), id), record.name)).fingerprint;
        record.trashEntries = metadata!.entries;
      }
      await write(data);
      const result = await restoreSkillTrash(id, log, { ...options, repositoryRestore: true });
      if ("ok" in result && result.ok === false) {
        if (result.code === "error.repo.installState") return result;
        for (const record of records) delete record.restoreFingerprint;
        await write(data); return result;
      }
      for (const record of records) { delete record.trashId; delete record.restoreFingerprint; delete record.uninstallFingerprint; delete record.trashEntries; }
      try { await write(data); }
      catch (error) { if (!isExpectedOperationError(error)) throw error; throw failure("技能已恢复，目录身份等待校验；恢复磁盘写入后重新打开发现页", "error.repo.installState"); }
      await fs.rm(join(trashRootPath(), `.restored-${id}`), { recursive: true, force: true });
      return result;
  }
  /** 来源、已装版本与回收站展示信息都是对安装记录的只读投影：读一次状态一并给出，状态文件大时不重复解析。 */
  async function installProjections() {
    const data = await read();
    const sources: Record<string, InstallSource> = Object.create(null);
    const versions: Record<string, string> = Object.create(null);
    const trashMetadata: Record<string, TrashDisplayMeta> = Object.create(null);
    for (const record of catalogRecords(data)) {
      if (!record.trashId || trashMetadata[record.trashId]) continue;
      trashMetadata[record.trashId] = { originType: "enterprise", ...(record.installedVersion ? { skillVersion: record.installedVersion } : {}) };
    }
    for (const record of data.installs) {
      if (!record.trashId) continue;
      const repo = data.repositories.find((r) => r.id === record.id) || record.source;
      trashMetadata[record.trashId] = { originType: "git", originLabel: repo?.owner && repo?.name ? `${repo.owner}/${repo.name}` : record.id, ...(record.commit ? { skillVersion: record.commit.slice(0, 7) } : {}) };
    }
    // 工作区索引只在有带工作区的记录时建立。
    let index: ReturnType<typeof createWorkspaceIndex> | undefined;
    const rootOf = async (record: { root?: unknown; workspace?: string }) => {
      index ??= createWorkspaceIndex(registeredWorkspaces?.(), { onBuild: onWorkspaceIndexBuild });
      return recordInstallRoot(record, index.registered, record.workspace === undefined ? undefined : await index.load(), await fetchPresetRoots());
    };
    for (const record of data.installs.filter(i => i.complete && !i.trashId)) {
      const source = record.source || data.repositories.find(r => r.id === record.id);
      if (!source) continue;
      try {
        const parsed = parseStoredRepoSource({ url: source.url || `${source.owner}/${source.name}`, ref: source.ref, subdirectory: source.subdirectory });
        const realRoot = await fs.realpath((await rootOf(record)).path);
        sources[installationSourceKey(realRoot, record.name)] = { ...parsed, id: record.id, path: record.path, commit: record.commit, root: record.root || "dsh", ...(record.workspace ? { workspace: record.workspace } : {}) };
      } catch (error) { if (!isExpectedOperationError(error)) throw error; }
    }
    for (const record of catalogRecords(data).filter(item => item.complete === true && !item.trashId && item.installedVersion && item.root)) {
      try {
        const realRoot = await fs.realpath((await rootOf(record)).path);
        versions[installationSourceKey(realRoot, record.name)] = record.installedVersion!;
      } catch (error) { if (!isExpectedOperationError(error)) throw error; }
    }
    return { sources, versions, trashMetadata };
  }
  async function buildTrashDisplayMeta(
    data: RepositoryState,
    root: SkillRoot,
    name: string,
    fingerprint: string,
    catalogs: CatalogInstallRecord[],
    installs: InstallRecord[],
  ): Promise<TrashDisplayMeta> {
    let diskDigest: string | undefined;
    try { diskDigest = signature(fileIndex(await readSkillTree(join(root.path, name)))); }
    catch (caught) {
      if (!isExpectedOperationError(caught)) throw caught;
      diskDigest = undefined;
    }
    if (installs.length > 0) {
      const rec = installs[0];
      const repo = data.repositories.find((r) => r.id === rec.id) || rec.source;
      const originLabel = repo?.owner && repo?.name ? `${repo.owner}/${repo.name}` : rec.id;
      const localModified = diskDigest !== undefined && rec.files?.length ? diskDigest !== signature(rec.files) : false;
      return {
        fingerprint,
        originType: "git",
        originLabel,
        ...(rec.commit ? { skillVersion: rec.commit.slice(0, 7) } : {}),
        localModified,
      };
    }
    if (catalogs.length > 0) {
      const rec = catalogs[0];
      const localModified = diskDigest !== undefined && rec.files?.length ? diskDigest !== signature(rec.files) : false;
      return {
        fingerprint,
        originType: "enterprise",
        ...(rec.installedVersion ? { skillVersion: rec.installedVersion } : {}),
        localModified,
      };
    }
    return { fingerprint };
  }

  async function findMergeableTrashEntry(
    data: RepositoryState,
    root: SkillRoot,
    name: string,
    fingerprint: string,
    catalogs: CatalogInstallRecord[],
    installs: InstallRecord[],
  ) {
    // 位置身份与 core 的 deleteSkill 共用同一判定：这里认定可合并的条目，deleteSkill 复核时一定也认。
    const location = trashLocationKey(root);
    const expectedCatalogIds = [...catalogs.map((item) => item.id)].sort();
    const expectedRepo = installs[0] ? { id: installs[0].id, path: installs[0].path } : null;
    const existingItems = await listTrash();
    for (const item of existingItems) {
      if (item.name !== name || trashLocationKey(item.root) !== location) continue;
      if (item.fingerprint && item.fingerprint !== fingerprint) continue;
      const itemCatalogIds = [...(item.catalog || [])].sort();
      if (itemCatalogIds.length !== expectedCatalogIds.length || itemCatalogIds.some((id, index) => id !== expectedCatalogIds[index])) continue;
      if ((item.repository?.id ?? null) !== (expectedRepo?.id ?? null) || (item.repository?.path ?? null) !== (expectedRepo?.path ?? null)) continue;
      const hasMatchingCatalog = catalogs.every((rec) =>
        catalogRecords(data).some((existing) =>
          existing.trashId === item.id &&
          existing.id === rec.id &&
          existing.seriesId === rec.seriesId &&
          existing.installedVersion === rec.installedVersion &&
          existing.namespaceId === rec.namespaceId,
        ),
      );
      if (!hasMatchingCatalog) continue;
      const hasMatchingInstall = installs.every((rec) =>
        data.installs.some((existing) =>
          existing.trashId === item.id &&
          existing.id === rec.id &&
          existing.path === rec.path &&
          existing.commit === rec.commit,
        ),
      );
      if (!hasMatchingInstall) continue;
      const verified = await readSkillManifest(join(trashRootPath(), item.id), item.name).catch((caught) => {
        if (!isExpectedOperationError(caught)) throw caught;
        return null;
      });
      if (verified?.fingerprint === fingerprint) return item;
    }
    return null;
  }

 const sources = async () => (await installProjections()).sources;
 const catalogVersions = async () => (await installProjections()).versions;

return {
 managerPath,
 sources,
 catalogVersions,
 installProjections,
 async inventorySources() {
    const data = await read();
    const origins = new Map<string, string>();
    for (const item of data.installs) {
      if (item.complete && !item.trashId) origins.set(locationKey({ ...item, root: item.root ?? "dsh" }), "git");
    }
    for (const item of catalogRecords(data)) {
      if (item.root && item.complete && !item.trashId) origins.set(locationKey(item), "nacos");
    }
    return (root: SkillRoot, name: string) => origins.get(locationKey({
      root: root.projectRoot ? "dsh" : root.key, workspace: root.projectRoot, name,
    }));
 },
prepareTrashInspection: (root: SkillRoot | undefined, name: string) => serialize(async () => {
      if (!root) return undefined;
      const dataBefore = await read();
      const beforeCatalog = catalogCopies(dataBefore, root, name);
      const beforeInstalls = installCopies(dataBefore, root, name);
      if (!beforeCatalog.length && !beforeInstalls.length) return undefined;
      const fingerprint = (await readSkillManifest(root.path, name)).fingerprint;
      return (): Promise<MutationInspection | undefined> => serialize(async () => {
        const data = await read();
        const currentCatalog = beforeCatalog.map(item => catalogRecords(data).find(record => record.id === item.id && locationKey(record) === locationKey(item)));
        const currentInstalls = beforeInstalls.map(item => data.installs.find(record => record.id === item.id && record.path === item.path && locationKey({ root: record.root || "dsh", workspace: record.workspace, name: record.name }) === locationKey({ root: item.root || "dsh", workspace: item.workspace, name: item.name })));
        if (currentCatalog.some(record => !record || record.trashId || !record.complete) || currentInstalls.some(record => !record || record.trashId || !record.complete)) return undefined;
        const probe = currentCatalog[0] ?? currentInstalls[0];
        const checked = await resolveInstallRoot(probe!, requestIndex().registered, await indexedFor(probe!));
        if ((await readSkillManifest(checked.path, name)).fingerprint !== fingerprint) return undefined;
        return { state: "rejected", code: "error.trash.notMoved", error: "技能未移入回收站，请重试" };
      }, false, false);
    }, false, false),
prepareRepositoryReplaceInspection: (input: { id: string; path: string; root?: unknown; workspace?: string; rollback?: boolean }) => serialize(async () => {
      const dataBefore = await read();
      const planBefore = await prepareRepositoryUpdate({ ...input, rollback: input.rollback === true }, dataBefore).catch((error) => {
        if (isExpectedOperationError(error)) return undefined;
        throw error;
      });
      if (!planBefore) return undefined;
      const beforeCommit = planBefore.record.commit;
      const beforeBackupKey = planBefore.record.backup?.key;
      const beforeDigest = signature(planBefore.current);
      const expectedCommit = planBefore.commit;
      const expectedDigest = signature(planBefore.next);
      const recordIdentity = {
        id: planBefore.record.id,
        path: planBefore.record.path,
        name: planBefore.record.name,
        root: planBefore.record.root || "dsh",
        workspace: planBefore.record.workspace,
      };
      return (): Promise<MutationInspection | undefined> => serialize(async () => {
        const data = await read();
        const current = data.installs.find(
          (item) =>
            item.id === recordIdentity.id &&
            item.path === recordIdentity.path &&
            !item.trashId &&
            locationKey({ root: item.root || "dsh", workspace: item.workspace, name: item.name }) === locationKey(recordIdentity),
        );
        if (!current || !current.complete) return undefined;
        const root = await resolveInstallRoot(current, requestIndex().registered, await indexedFor(current));
        const diskDigest = signature(fileIndex(await readSkillTree(join(root.path, current.name))));
        if (current.commit === expectedCommit && current.backup?.key && current.backup.key !== beforeBackupKey && diskDigest === expectedDigest) {
          return { state: "succeeded", result: { name: current.name, commit: expectedCommit } };
        }
        if (current.commit === beforeCommit && current.backup?.key === beforeBackupKey && diskDigest === beforeDigest) {
          return { state: "rejected", code: "error.repo.state", error: "更新或回退未提交，请重试" };
        }
        return undefined;
      }, false, false);
    }, false, false),
prepareRepositoryRemoveInspection: (id: string) => serialize(async () => {
      if (!id) return undefined;
      const dataBefore = await read();
      if (!dataBefore.repositories.some((item) => item.id === id)) return undefined;
      return (): Promise<MutationInspection | undefined> => serialize(async () => {
        const current = await read();
        if (!current.repositories.some((item) => item.id === id)) {
          return { state: "succeeded", result: { id } };
        }
        return { state: "rejected", code: "error.repo.state", error: "仓库尚未移除，请重试" };
      }, false, false);
    }, false, false),
prepareClearPendingInspection: (input: { id: string; path: string; root?: unknown; workspace?: string }) => serialize(async () => {
      const location = await dshTargetLocation(input, true).catch((error) => {
        if (isExpectedOperationError(error)) return undefined;
        throw error;
      });
      if (!location) return undefined;
      const skillPath = safePath(input.path, true);
      const dataBefore = await read();
      const pendingBefore = dataBefore.installs.find(
        (record) =>
          !record.trashId &&
          !record.complete &&
          record.id === input.id &&
          record.path === skillPath &&
          (record.root || "dsh") === location.root &&
          record.workspace === location.workspace,
      );
      if (!pendingBefore) return undefined;
      const beforeName = pendingBefore.name;
      return (): Promise<MutationInspection | undefined> => serialize(async () => {
        const current = await read();
        const stillPending = current.installs.some(
          (record) =>
            !record.trashId &&
            !record.complete &&
            record.id === input.id &&
            record.path === skillPath &&
            (record.root || "dsh") === location.root &&
            record.workspace === location.workspace,
        );
        if (stillPending) {
          return { state: "rejected", code: "error.repo.state", error: "待确认记录尚未清除，请重试" };
        }
        const recovered = current.installs.find(
          (record) =>
            !record.trashId &&
            record.complete &&
            record.id === input.id &&
            record.path === skillPath &&
            (record.root || "dsh") === location.root &&
            record.workspace === location.workspace,
        );
        if (recovered) {
          return { state: "succeeded", result: { cleared: false, recovered: true, name: recovered.name } };
        }
        return { state: "succeeded", result: { cleared: true, name: beforeName } };
      }, false, false);
    }, false, false),
prepareRepositoryUninstallInspection: (input: { id: string; path: string; root?: unknown; workspace?: string }) => serialize(async () => {
      const dataBefore = await read();
      const recordBefore = await selectInstallCopy(dataBefore.installs, input, "没有可追溯的安装记录，不能卸载").catch((error) => {
        if (isExpectedOperationError(error)) return undefined;
        throw error;
      });
      if (!recordBefore) return undefined;
      const root = await resolveInstallRoot(recordBefore, requestIndex().registered, await indexedFor(recordBefore)).catch((error) => {
        if (isExpectedOperationError(error)) return undefined;
        throw error;
      });
      if (!root) return undefined;
      const fingerprint = (await readSkillManifest(root.path, recordBefore.name)).fingerprint;
      return (): Promise<MutationInspection | undefined> => serialize(async () => {
        const data = await read();
        const current = data.installs.find((item) => item.id === recordBefore.id && item.path === recordBefore.path && locationKey({ root: item.root || "dsh", workspace: item.workspace, name: item.name }) === locationKey({ root: recordBefore.root || "dsh", workspace: recordBefore.workspace, name: recordBefore.name }));
        if (!current || current.trashId || !current.complete) return undefined;
        const checked = await resolveInstallRoot(current, requestIndex().registered, await indexedFor(current));
        if ((await readSkillManifest(checked.path, current.name)).fingerprint !== fingerprint) return undefined;
        return { state: "rejected", code: "error.trash.notMoved", error: "技能未移入回收站，请重试" };
      }, false, false);
    }, false, false),
prepareDeleteInspection: (id: string) => serialize(async () => {
      const metadata = (await listTrash()).find(item => item.id === id);
      if (!metadata) return undefined;
      const data = await read();
      const tracked = [...data.installs, ...catalogRecords(data)].filter(record => record.trashId === id);
      if (!tracked.length) return undefined;
      return (): Promise<MutationInspection | undefined> => serialize(async () => {
        const current = await read();
        if (!await absentTrashPath(join(trashRootPath(), id)) || !await absentTrashPath(join(trashRootPath(), `.stage-${id}`)) || !await absentTrashPath(join(trashRootPath(), `.restored-${id}`))) return undefined;
        if (current.pendingTrashDeletes?.some(item => item.id === id) || [...current.installs, ...catalogRecords(current)].some(record => record.trashId === id)) return undefined;
        return { state: "succeeded", result: { id, name: metadata.name } };
      }, false, false);
    }, false, false),
prepareRestoreInspection: (id: string) => serialize(async () => {
      const metadata = (await listTrash()).find(item => item.id === id);
      if (!metadata || !validSkillEntries(metadata.entries, metadata.name) || (!metadata.repository && !metadata.catalog?.length)) return undefined;
      const data = await read();
      const installs = data.installs.filter(record => record.trashId === id && record.id === metadata.repository?.id && record.path === metadata.repository.path);
      const catalogs = catalogRecords(data).filter(record => record.trashId === id && metadata.catalog?.includes(record.id));
      if (!installs.length && !catalogs.length) return undefined;
      const fingerprint = (await readSkillManifest(join(trashRootPath(), id), metadata.name)).fingerprint;
      // Capture the exact pre-restore identities and resource digest, including local edits.
      // Status reads verify the recovered records and files; they never perform recovery.
      return (): Promise<MutationInspection | undefined> => serialize(async () => {
        const current = await read();
        if (!await absentTrashPath(join(trashRootPath(), id))) return undefined;
        for (const before of installs) {
          const record = current.installs.find(item => item.id === before.id && item.path === before.path && item.commit === before.commit && locationKey(item) === locationKey(before));
          if (!record?.complete || record.trashId || record.restoreFingerprint || record.uninstallFingerprint || (await readSkillManifest((await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record))).path, record.name)).fingerprint !== fingerprint) return undefined;
        }
        for (const before of catalogs) {
          const record = catalogRecords(current).find(item => item.id === before.id && locationKey(item) === locationKey(before));
          if (record?.complete !== true || record.trashId || record.restoreFingerprint || (await readSkillManifest((await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record))).path, record.name)).fingerprint !== fingerprint) return undefined;
        }
        return { state: "succeeded", result: { id, name: metadata.name, root: metadata.root } };
      }, false, false);
    }, false, false),
catalogInstallations: (items: Array<string | CatalogQueryTarget>) => serialize(async () => {
      const data = await read();
      const result: Record<string, CatalogInstallation[]> = Object.create(null);
      const records = catalogRecords(data).filter(record => record.root === "dsh" && !record.trashId);
      const targets: Array<{ key: string; id: string; seriesId?: string; name?: string; version?: string }> = items.map(item =>
        typeof item === "string" ? { key: item, id: item } : { key: item.id, id: item.id, seriesId: item.seriesId, name: item.name, version: item.version },
      );
      const workspaceKey = (workspace?: string) => (workspace === undefined ? "" : targetIdentity(workspace));
      for (const target of targets) {
        const seenLocations = new Set<string>();
        const pushEntry = (record: CatalogInstallRecord, entry: CatalogInstallation) => {
          seenLocations.add(workspaceKey(record.workspace));
          (result[target.key] ||= []).push(entry);
        };
        const projectRecord = async (record: CatalogInstallRecord, mode: "exact" | "series" | "legacy") => {
          if (seenLocations.has(workspaceKey(record.workspace))) return;
          if (record.complete !== true || record.pendingUpgrade) {
            pushEntry(record, {
              ...(record.workspace === undefined ? {} : { workspace: record.workspace }),
              state: "pending",
            });
            return;
          }
          if (!record.files?.length) return;
          try {
            const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
            const path = join(root.path, record.name);
            try { await fs.lstat(path); }
            catch (error) { if (isExpectedOperationError(error) && error.code === "ENOENT") return; throw error; }
            const files = fileIndex(await readSkillTree(path));
            const localModified = signature(files) !== signature(record.files);
            if (mode === "exact") {
              pushEntry(record, {
                ...(record.workspace === undefined ? {} : { workspace: record.workspace }),
                state: localModified ? "modified" : "downloaded",
              });
            } else if (mode === "series") {
              if (target.version && record.installedVersion !== target.version) {
                pushEntry(record, {
                  ...(record.workspace === undefined ? {} : { workspace: record.workspace }),
                  state: localModified ? "modified" : "update",
                  updateAvailable: { ...(record.installedVersion ? { from: record.installedVersion } : {}), to: target.version, localModified },
                });
              }
            } else {
              // pre-#800 旧版记录（缺 seriesId）：无法核验原始 Nacos 地址与命名空间，仅降级提示版本未知，拒绝盲升级。
              pushEntry(record, {
                ...(record.workspace === undefined ? {} : { workspace: record.workspace }),
                state: "legacy",
                versionUnknown: true,
              });
            }
          } catch (error) {
            if (!isExpectedOperationError(error)) throw error;
            pushEntry(record, {
              ...(record.workspace === undefined ? {} : { workspace: record.workspace }),
              state: "unavailable",
            });
          }
        };
        // 1. 优先精确命中同版本记录
        for (const record of records) {
          if (record.id === target.id) await projectRecord(record, "exact");
        }
        // 2. 同源不同版本（seriesId 命中）
        if (target.seriesId) {
          for (const record of records) {
            if (record.id !== target.id && record.seriesId === target.seriesId) await projectRecord(record, "series");
          }
        }
        // 3. pre-#800 旧记录降级提示（缺 seriesId 的 nacos:* 同名记录，仅提示版本未知，绝不盲升级）
        if (target.name) {
          for (const record of records) {
            if (record.id !== target.id && !record.seriesId && record.id.startsWith("nacos:") && record.name === target.name) {
              await projectRecord(record, "legacy");
            }
          }
        }
      }
      return result;
    }),
catalogReceipt: (id: string, target: { root?: unknown; workspace?: string } = {}) => serialize(async () => {
      const location = await catalogLocation(target, true);
      const data = await read();
      const record = catalogRecords(data).find(record => record.id === id && record.root === location.root && (location.workspace !== undefined ? record.workspace !== undefined && targetIdentity(record.workspace) === targetIdentity(location.workspace) : record.workspace === undefined) && record.complete === true && !record.trashId && !record.pendingUpgrade);
      if (!record?.files?.length || !await catalogMatches(record, signature(record.files))) return undefined;
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      return { name: record.name, root: root.path };
    }, false, false),
/** 升级请求的只读核对：已提交给出回执；升级意图已清理、同位置仍是另一版本且磁盘与原记录或升级前本地快照摘要一致，说明升级没有发生，给出明确拒绝，请求不再挡住重试；其余保持待确认。不执行恢复。 */
catalogUpgradeOutcome: (id: string, target: { seriesId: string; root?: unknown; workspace?: string; expectedOriginalDigest?: string }) => serialize(async () => {
      const location = await catalogLocation(target, true);
      const data = await read();
      const hits = catalogRecords(data).filter(record => !record.trashId && record.root === location.root && record.seriesId === target.seriesId
        && (location.workspace !== undefined ? record.workspace !== undefined && targetIdentity(record.workspace) === targetIdentity(location.workspace) : record.workspace === undefined));
      const record = hits.length === 1 ? hits[0] : undefined;
      if (record?.files?.length && record.complete === true && !record.pendingUpgrade) {
        if (record.id === id) {
          if (await catalogMatches(record, signature(record.files))) {
            const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
            return { name: record.name, root: root.path };
          }
        } else {
          const originalIntact = await catalogMatches(record, signature(record.files))
            || (typeof target.expectedOriginalDigest === "string" && await catalogMatches(record, target.expectedOriginalDigest));
          if (originalIntact) return { rejected: { code: "error.repo.state", error: "升级未完成，已保留原版本" } };
        }
      }
      return undefined;
    }, false, false),
prepareCatalogUpgradePreview: (input: { seriesId: string; targetId: string; targetVersion: string; name: string; root?: unknown; workspace?: string }) => serialize(async () => {
      if (input.root !== undefined && input.root !== "dsh") {
        throw Object.assign(failure("企业技能只能升级 DSH 全局或已登记项目副本", "error.nacos.query"), { statusCode: 400 });
      }
      const location = await catalogLocation({ root: "dsh", ...(input.workspace === undefined ? {} : { workspace: input.workspace }) }, true);
      const data = await read();
      const record = selectCatalogSeriesCopy(catalogRecords(data), input.seriesId, input.name, location);
      if (record.name !== input.name) {
        throw Object.assign(failure("企业技能名称与已安装记录不一致，拒绝升级", "error.nacos.query"), { statusCode: 400 });
      }
      if (record.id === input.targetId || (record.installedVersion && record.installedVersion === input.targetVersion)) {
        throw Object.assign(failure("当前位置已是该版本，无需升级", "error.repo.conflict"), { statusCode: 409 });
      }
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      const targetDir = join(root.path, record.name);
      const localTree = await readSkillTree(targetDir);
      const currentFiles = fileIndex(localTree);
      const localModified = signature(currentFiles) !== signature(record.files!);
      const currentlyEnabled = await isCatalogSkillEnabled(root, record.name);
      return {
        name: record.name,
        fromId: record.id,
        fromVersion: record.installedVersion ?? null,
        namespaceId: record.namespaceId,
        root: "dsh" as const,
        workspace: record.workspace,
        currentFiles,
        localSkillMd: localTree["SKILL.md"],
        localModified,
        currentlyEnabled,
      };
    }),
preflightCatalogUpgrade: (input: { seriesId: string; targetId: string; targetVersion: string; name: string; root?: unknown; workspace?: string; token?: string; remoteDigest?: string; confirmOverwriteModified?: boolean }) => serialize(async () => {
      // 预检与投影查询一样先走本地恢复：上一次升级中断后残留的意图在这里收敛，重试不会被「已有未确认操作」挡住。
      if (input.root !== undefined && input.root !== "dsh") {
        throw Object.assign(failure("企业技能只能升级 DSH 全局或已登记项目副本", "error.nacos.query"), { statusCode: 400 });
      }
      const location = await catalogLocation({ root: "dsh", ...(input.workspace === undefined ? {} : { workspace: input.workspace }) }, true);
      const data = await read();
      const record = selectCatalogSeriesCopy(catalogRecords(data), input.seriesId, input.name, location);
      if (record.name !== input.name) {
        throw Object.assign(failure("企业技能名称与已安装记录不一致，拒绝升级", "error.nacos.query"), { statusCode: 400 });
      }
      if (record.id === input.targetId || (record.installedVersion && record.installedVersion === input.targetVersion)) {
        throw Object.assign(failure("当前位置已是该版本，无需升级", "error.repo.conflict"), { statusCode: 409 });
      }
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      const localTree = await readSkillTree(join(root.path, record.name));
      const currentFiles = fileIndex(localTree);
      const currentDigest = signature(currentFiles);
      const localModified = currentDigest !== signature(record.files!);
      // 预览后磁盘已变化时优先返回 stalePreview（先于 localModified），避免弹窗陷入无勾选框且无「重新获取变更」的死胡同。
      if (typeof input.token === "string" && typeof input.remoteDigest === "string") {
        const expectedToken = computeCatalogUpgradeToken({
          seriesId: input.seriesId,
          fromId: record.id,
          fromVersion: record.installedVersion ?? null,
          toId: input.targetId,
          toVersion: input.targetVersion,
          root: "dsh",
          workspace: record.workspace ?? null,
          currentFiles,
          remoteDigest: input.remoteDigest,
        });
        if (input.token !== expectedToken) {
          throw Object.assign(failure("本地文件或远端版本在预览后已变化，请重新查看变更后再升级", "error.nacos.stalePreview"), { statusCode: 409 });
        }
      }
      if (localModified && input.confirmOverwriteModified !== true) {
        throw Object.assign(failure("检测到本地文件已被修改，请确认覆盖本地修改后再升级", "error.nacos.localModified"), { statusCode: 409 });
      }
      return { fromVersion: record.installedVersion ?? null, workspace: record.workspace, localModified, currentDigest };
    }),
upgradeCatalog: (input: {
      id: string;
      seriesId: string;
      installedVersion: string;
      namespaceId: string;
      name: string;
      files: Archive;
      remoteDigest: string;
      token: string;
      root?: unknown;
      workspace?: string;
      confirmOverwriteModified?: boolean;
      keepEnabled?: boolean;
      signal?: AbortSignal;
    }) => serialize(async (): Promise<CatalogUpgradeReceipt> => {
      if (input.signal?.aborted) throw Object.assign(new Error("升级已取消"), { code: "error.nacos.cancelled", statusCode: 499 });
      if (input.root !== undefined && input.root !== "dsh") {
        throw Object.assign(failure("企业技能只能升级 DSH 全局或已登记项目副本", "error.nacos.query"), { statusCode: 400 });
      }
      if (isEnterpriseSkillName(input.name)) {
        const reserved = reservedSkillError(input.name);
        throw Object.assign(failure(reserved.error, reserved.code, reserved.params), { statusCode: 400 });
      }
      const location = await catalogLocation({ root: "dsh", ...(input.workspace === undefined ? {} : { workspace: input.workspace }) }, true);
      const data = await read();
      const record = selectCatalogSeriesCopy(catalogRecords(data), input.seriesId, input.name, location);
      if (record.name !== input.name) {
        throw Object.assign(failure("企业技能名称与已安装记录不一致，拒绝升级", "error.nacos.query"), { statusCode: 400 });
      }
      if (record.id === input.id || (record.installedVersion && record.installedVersion === input.installedVersion)) {
        throw Object.assign(failure("当前位置已是该版本，无需升级", "error.repo.conflict"), { statusCode: 409 });
      }
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      const targetDir = join(root.path, record.name);
      const currentTree = await readSkillTree(targetDir);
      const currentFiles = fileIndex(currentTree);
      const currentDigest = signature(currentFiles);
      const localModified = currentDigest !== signature(record.files!);
      const fromVersion = record.installedVersion ?? null;
      const expectedToken = computeCatalogUpgradeToken({
        seriesId: input.seriesId,
        fromId: record.id,
        fromVersion,
        toId: input.id,
        toVersion: input.installedVersion,
        root: "dsh",
        workspace: record.workspace ?? null,
        currentFiles,
        remoteDigest: input.remoteDigest,
      });
      if (typeof input.token !== "string" || input.token !== expectedToken) {
        throw Object.assign(failure("本地文件或远端版本在预览后已变化，请重新查看变更后再升级", "error.nacos.stalePreview"), { statusCode: 409 });
      }
      if (localModified && input.confirmOverwriteModified !== true) {
        throw Object.assign(failure("检测到本地文件已被修改，请确认覆盖本地修改后再升级", "error.nacos.localModified"), { statusCode: 409 });
      }
      const nextFiles = fileIndex(input.files);
      if (!nextFiles.some((entry) => entry.path === "SKILL.md")) {
        throw Object.assign(failure("技能包缺少 SKILL.md", "error.nacos.package"), { statusCode: 400 });
      }
      const wasEnabled = await isCatalogSkillEnabled(root, record.name);
      const finalKeepEnabled = wasEnabled && input.keepEnabled === true;

      const upgradeRoot = join(managerHomePath(), "catalog-upgrades");
      await ensureSafeBackupDir(upgradeRoot);
      const stageDir = join(upgradeRoot, `.stage-${randomUUID()}`);
      const backupDir = join(upgradeRoot, `.backup-${randomUUID()}`);
      await fs.mkdir(stageDir);

      let intentWritten = false;
      let disabledBeforeSwap = false;
      let movedOld = false;
      let movedNew = false;
      let recoveryFailed = false;
      let keepBackup = false;
      const previousRecord: CatalogInstallRecord = { ...record };

      try {
        // 1. 将新版本完整写入暂存目录并复核摘要
        const seen = createPortablePathSet();
        for (const [relPath, bytes] of Object.entries(input.files)) {
          safePath(relPath);
          if (relPath.split("/").some((segment) => !isPortableFileSegment(segment)) || !seen.add(relPath)) {
            throw Object.assign(failure("技能包包含不安全或重复路径", "error.nacos.package"), { statusCode: 400 });
          }
          const destFile = join(stageDir, ...relPath.split("/"));
          await fs.mkdir(dirname(destFile), { recursive: true });
          await fs.writeFile(destFile, bytes, { flag: "wx" });
        }
        if (signature(fileIndex(await readSkillTree(stageDir))) !== signature(nextFiles)) {
          throw Object.assign(failure("暂存目录校验失败，未修改本地技能", "error.repo.state"), { statusCode: 500 });
        }
        if (input.signal?.aborted) throw Object.assign(new Error("升级已取消"), { code: "error.nacos.cancelled", statusCode: 499 });

        // 2. 写前再次校验目标根与磁盘摘要
        await resolveInstallRoot(record, requestIndex().registered);
        if (signature(fileIndex(await readSkillTree(targetDir))) !== currentDigest) {
          throw Object.assign(failure("本地文件在升级前已变化，请重新查看变更后再升级", "error.nacos.stalePreview"), { statusCode: 409 });
        }

        // 3. 持久化升级意图，便于崩溃或写确认中断后按磁盘摘要收敛恢复
        record.pendingUpgrade = {
          id: input.id,
          seriesId: input.seriesId,
          installedVersion: input.installedVersion,
          namespaceId: input.namespaceId,
          files: nextFiles,
          previousDiskFingerprint: currentDigest,
          keepEnabled: finalKeepEnabled,
        };
        try {
          await write(data);
          intentWritten = true;
        } catch (caught) {
          if (!isExpectedOperationError(caught)) throw caught;
          if ((caught as CodedError).code === "error.repo.capacity") throw caught;
          let persisted: RepositoryState | undefined;
          try { persisted = await read(); }
          catch (verificationError) { if (!isExpectedOperationError(verificationError)) throw verificationError; }
          if (persisted && !catalogRecords(persisted).some(item => item.id === record.id && locationKey(item) === locationKey(record) && item.pendingUpgrade)) {
            delete record.pendingUpgrade;
            throw Object.assign(failure("升级意图未写入，原技能文件未修改；恢复磁盘写入后重试", "error.repo.state"), { statusCode: 500 });
          }
          throw Object.assign(failure("升级意图写入状态待确认，未修改技能文件", "error.repo.installState"), { statusCode: 500 });
        }

        // 4. 安全默认策略：若升级后不应保持启用，在替换磁盘文件前先置为禁用（fail-closed）
        if (wasEnabled && !finalKeepEnabled && root.toggleable !== false && root.kind !== "preset") {
          const disableRes = await setSkillEnabled(root, record.name, false, log);
          if (disableRes && "ok" in disableRes && disableRes.ok === false) {
            throw Object.assign(failure(disableRes.error, disableRes.code || "error.state.write"), { statusCode: 500 });
          }
          disabledBeforeSwap = true;
        }

        // 5. 备份替换目录：旧目录移至临时备份 -> 暂存目录移至目标位（失败时自动回滚）
        await moveDirectoryAcrossDevices(targetDir, backupDir);
        movedOld = true;
        await moveDirectoryAcrossDevices(stageDir, targetDir);
        movedNew = true;

        // 6. 持久化新记录并清除升级意图
        record.id = input.id;
        record.seriesId = input.seriesId;
        record.installedVersion = input.installedVersion;
        record.namespaceId = input.namespaceId;
        record.files = nextFiles;
        record.disabledOnInstall = true;
        delete record.pendingUpgrade;
        try {
          await write(data);
        } catch (caught) {
          if (!isExpectedOperationError(caught)) throw caught;
          // 磁盘已落位新版且意图已持久化：优先回滚磁盘，保持磁盘与状态文件一致；若无法回滚则保留 pendingUpgrade 供恢复
          try {
            await moveDirectoryAcrossDevices(targetDir, stageDir);
            movedNew = false;
            await moveDirectoryAcrossDevices(backupDir, targetDir);
            movedOld = false;
            restoreCatalogRecord(record, previousRecord);
            delete record.pendingUpgrade;
            let cleared = false;
            try { await write(data); cleared = true; }
            catch (cleanupErr) {
              if (!isExpectedOperationError(cleanupErr)) throw cleanupErr;
              /* 留待外层感知意图未清理或 recoverPending 收敛 */
            }
            if (cleared) intentWritten = false;
            if (disabledBeforeSwap) {
              await setSkillEnabled(root, record.name, true, log).catch(() => undefined);
              disabledBeforeSwap = false;
            }
          } catch (rollbackErr) {
            if (!isExpectedOperationError(rollbackErr)) throw rollbackErr;
            keepBackup = true;
            recoveryFailed = true;
            throw Object.assign(failure("技能文件已替换但状态未确认，恢复磁盘写入后刷新或核对升级结果", "error.repo.installState"), { statusCode: 500 });
          }
          throw Object.assign(failure("升级状态写入失败，已自动回滚至原版本", "error.repo.state"), { statusCode: 500 });
        }

        // 7. 升级成功后清理临时备份
        await rmWithRetry(backupDir).catch(() => undefined);
        return {
          name: record.name,
          root: root.path,
          fromVersion,
          toVersion: input.installedVersion,
          enabled: finalKeepEnabled,
        };
      } catch (caught) {
        if (movedOld) {
          try {
            if (movedNew) await moveDirectoryAcrossDevices(targetDir, stageDir);
            await moveDirectoryAcrossDevices(backupDir, targetDir);
            movedOld = false;
            movedNew = false;
          } catch (rollbackError) {
            if (!isExpectedOperationError(rollbackError)) throw rollbackError;
            keepBackup = true;
            recoveryFailed = true;
            throw Object.assign(failure("升级失败且自动回滚异常，原文件保留在临时备份目录，请勿重复操作", "error.repo.installState"), { statusCode: 500 });
          }
        }
        if (disabledBeforeSwap && !recoveryFailed) {
          await setSkillEnabled(root, record.name, true, log).catch(() => undefined);
        }
        if (intentWritten && !recoveryFailed) {
          restoreCatalogRecord(record, previousRecord);
          delete record.pendingUpgrade;
          try {
            await write(data);
          } catch (cleanupErr) {
            if (!isExpectedOperationError(cleanupErr)) throw cleanupErr;
            // 原版本已回到原位，结果没有歧义，按明确拒绝返回而不是待确认。残留的升级意图会在下一次读取时由 recoverPending 清掉，之后可以直接重试。
            throw Object.assign(failure("升级未完成，已保留原版本；恢复磁盘写入后重试", "error.repo.state"), { statusCode: 500 });
          }
        }
        if (isExpectedOperationError(caught) && !(caught as CodedError).code?.startsWith("error.")) {
          throw Object.assign(failure("目标目录被占用或磁盘写入失败，已保留原版本，请稍后重试", "error.repo.state"), { statusCode: 500 });
        }
        throw caught;
      } finally {
        if (!recoveryFailed) {
          await rmWithRetry(stageDir).catch(() => undefined);
          if (!keepBackup) await rmWithRetry(backupDir).catch(() => undefined);
        }
      }
    }),
installCatalog: (id: string, pack: import("./types.js").UploadInput, target: { root?: unknown; workspace?: string; disabledOnInstall?: boolean; seriesId?: string; installedVersion?: string; namespaceId?: string; signal?: AbortSignal } = {}) => serialize(async () => {
      const presetRoots = await fetchPresetRoots();
      const location = await catalogLocation(target);
      const root = await recordInstallRoot(location, requestIndex().registered, await indexedFor(location), presetRoots);
      const data = await read();
      const previousCatalog = data.catalogInstalls;
      let intent: CatalogInstallRecord | undefined;
      let reusedLegacy = false;
      // 下载或状态读写可能让出执行权；在实际写入前再次校验目标路径。
      await recordInstallRoot(location, requestIndex().registered, undefined, presetRoots);
      const imported = await importUploadedSkill(pack, log, {
        conflict: "skip", root, disabledOnImport: target.disabledOnInstall === true,
        beforeImport: async (pending, conflicts, failed) => {
          if (target.signal?.aborted) throw Object.assign(new Error("下载已取消"), { code: "error.nacos.cancelled", statusCode: 499 });
          const legacy = (data.catalogInstalls || []).some(record => typeof record === "string" ? record === id : record.id === id && !record.root);
          const candidate = pending.length === 1 && !conflicts.length ? pending[0] :
            !pending.length && conflicts.length === 1 && legacy ? { ...conflicts[0], isDir: conflicts[0].isDir } : undefined;
          if (!candidate?.isDir || failed.length) throw failure("目录安装必须是单个完整技能，且不能覆盖已有副本", "error.repo.conflict");
          const files = fileIndex(await readSkillTree(candidate.source));
          if (!files.some(file => file.path === "SKILL.md")) throw failure("目录安装包缺少 SKILL.md", "error.catalog.response");
          if (conflicts.length) {
            const local = fileIndex(await readSkillTree(join(root.path, candidate.name)));
            if (signature(local) !== signature(files)) throw failure("旧安装内容与目录包不一致，不会覆盖或猜测身份", "error.repo.conflict");
            reusedLegacy = true;
          }
          intent = {
            id,
            ...(target.seriesId ? { seriesId: target.seriesId } : {}),
            ...(target.installedVersion ? { installedVersion: target.installedVersion } : {}),
            ...(target.namespaceId ? { namespaceId: target.namespaceId } : {}),
            name: candidate.name,
            ...location,
            complete: false,
            files,
            ...(target.disabledOnInstall ? { disabledOnInstall: true } : {}),
          };
          data.catalogInstalls = (data.catalogInstalls || []).filter(record => typeof record === "string" ? record !== id :
            record.trashId || (record.root ? locationKey(record) !== locationKey(intent!) : record.id !== id));
          data.catalogInstalls.push(intent);
          try { await write(data); }
          catch (caught) {
            if (!isExpectedOperationError(caught)) throw caught;
            if ((caught as CodedError).code === "error.repo.capacity") throw caught;
            let persisted: RepositoryState | undefined;
            try { persisted = await read(); }
            catch (verificationError) { if (!isExpectedOperationError(verificationError)) throw verificationError; }
            if (persisted && !catalogRecords(persisted).some(record => record.id === id && record.root === location.root && record.workspace === location.workspace)) {
              data.catalogInstalls = previousCatalog;
              intent = undefined; // Nothing was committed, so a rollback write is unnecessary.
              throw Object.assign(failure("安装意图未写入，技能文件未复制；恢复磁盘写入后重试", "error.repo.state"), { statusCode: 500 });
            }
            throw failure("安装意图无法写入，未复制技能文件", "error.repo.installState");
          }
        },
      });
      const completedName = reusedLegacy ? imported.skipped?.length === 1 ? imported.skipped[0].name : undefined : imported.imported?.length === 1 ? imported.imported[0].name : undefined;
      if (imported.ok === false && imported.code === "error.repo.installState") throw failure(imported.error || "安装结果尚待确认", "error.repo.installState");
      if (imported.ok === false || !intent || completedName !== intent.name) {
        if (intent) {
          data.catalogInstalls = previousCatalog;
          try { await write(data); }
          catch (error) { if (!isExpectedOperationError(error)) throw error; throw failure("安装未完成且身份意图无法撤销，请恢复磁盘写入后重试", "error.repo.installState"); }
        }
        throw Object.assign(failure(imported.error || "同名技能已存在，不会覆盖本地文件", imported.code || "error.repo.conflict", imported.params), { statusCode: imported.code === "error.repo.installState" ? 500 : imported.code === "error.repo.capacity" ? 413 : 409 });
      }
      if (!intent.disabledOnInstall) await enableCatalog(root, intent.name);
      intent.complete = true;
      try { await write(data); }
      catch (error) { if (!isExpectedOperationError(error)) throw error; throw Object.assign(failure("技能文件已安装但身份未确认；恢复磁盘写入后重新打开发现页", "error.repo.installState"), { statusCode: 500 }); }
      return { name: intent.name, root: root.path };
    }),
recoverLocal: () => serialize(async () => ({ warnings: [...catalogWarnings, ...recoveryNotices.splice(0)] })),
listRepositories: (options: { recover?: boolean } = {}) => {
      const recover = options.recover !== false;
      return serialize(async (): Promise<{ repositories: RepositoryListItem[]; warnings: import("./types.js").Diagnostic[] }> => {
        const data = await read();
        const presetRoots = await fetchPresetRoots();
        const localSnapshot = await state({ presetRoots });
        const globalDshSkills = localSnapshot.roots
          .filter((root) => root.key === "dsh" && root.scope !== "project")
          .flatMap((root) => root.skills || []);
        const repositories: RepositoryListItem[] = [];
        for (const repo of data.repositories) {
          const skills = [];
          for (const skill of repo.skills) {
            const installations = await projectRepoInstallations(data, repo.id, skill);
            const { body: _body, ...summary } = skill;
            const hasUpdate = installations.some((item) => item.updateAvailable || item.state === "update");
            const hasInstalled = installations.some((item) => item.state === "installed" || item.state === "modified");
            const globalConflict = globalDshSkills.some(
              (entry) => entry.name.toLowerCase() === skill.name.toLowerCase() || entry.declaredName?.toLowerCase() === skill.name.toLowerCase(),
            );
            const status = !skill.valid
              ? "invalid" as const
              : hasUpdate
                ? "update" as const
                : hasInstalled
                  ? "installed" as const
                  : globalConflict
                    ? "conflict" as const
                    : "available" as const;
            skills.push({ ...summary, status, installations });
          }
          repositories.push({ ...repo, skills });
        }
        return { repositories, warnings: [...catalogWarnings] };
      }, recover, recover);
    },
addRepository: (source: RepositorySource, id: string) => serialize(async () => {
      const data = await read();
      if (data.repositories.some((item) => item.id === id)) throw Object.assign(failure("该技能仓库已添加", "error.repo.duplicate"), { statusCode: 409 });
      if (data.repositories.length >= 30) throw failure("最多订阅 30 个技能仓库", "error.repo.invalid");
      const repo: Repository = { ...source, id, skills: [], commit: null, refreshedAt: null, error: null };
      data.repositories.push(repo);
      await write(data);
      return repo;
    }, false),
beginRepositoryRefresh: (id: string) => serialize(async () => {
      const repo = { ...repositoryOf(await read(), id) };
      const version = (refreshVersions.get(id) || 0) + 1;
      refreshVersions.set(id, version);
      return { repo, version };
    }, false),
commitRepositoryRefresh: (
      id: string,
      version: number,
      outcome: { ok: true; commit: string; skills: RepositorySkill[]; commitStage: () => Promise<void>; discardStage: () => Promise<void> }
        | { ok: false; error: { code: string; error: string } },
    ) => serialize(async () => {
      const data = await read();
      const current = data.repositories.find((item) => item.id === id);
      if (!current || refreshVersions.get(id) !== version) {
        if (outcome.ok) await outcome.discardStage();
        if (!current) throw failure("仓库已移除，刷新结果已丢弃", "error.repo.notFound");
        return current;
      }
      if (outcome.ok) {
        await outcome.commitStage();
        Object.assign(current, { skills: outcome.skills, commit: outcome.commit, refreshedAt: new Date().toISOString(), error: null });
      } else {
        current.error = outcome.error;
      }
      await write(data);
      return current;
    }, false),
removeRepository: (id: string) => serialize(async () => {
      const data = await read();
      const repo = repositoryOf(data, id);
      for (const record of data.installs.filter((item) => item.id === id)) {
        record.source ||= { owner: repo.owner, name: repo.name, ref: repo.ref, subdirectory: repo.subdirectory, ...(repo.url ? { url: repo.url } : {}) };
      }
      data.repositories = data.repositories.filter((item) => item.id !== id);
      await write(data, true);
      refreshVersions.set(id, (refreshVersions.get(id) || 0) + 1);
      return { id };
    }, false),
repositoryDetail: (id: string, skillPath: string, options: { recover?: boolean } = {}) => {
      const recover = options.recover !== false;
      return serialize(async (): Promise<RepositoryDetailView> => {
        const data = await read();
        const repo = repositoryOf(data, id);
        const skill = repo.skills.find((item) => item.path === skillPath);
        if (!skill) throw failure("技能不在该仓库扫描列表中", "error.repo.notFound");
        const installations = await projectRepoInstallations(data, repo.id, skill);
        return {
          path: skill.path,
          name: skill.name,
          description: skill.description,
          body: skill.body,
          valid: skill.valid,
          documentHash: skill.documentHash,
          ...(skill.issues ? { issues: skill.issues } : {}),
          descriptionTokens: skill.descriptionTokens ?? (skill.description ? estimateTokens(truncateCatalogDescription(skill.description)) : 0),
          bodyTokens: skill.bodyTokens ?? (skill.body ? estimateTokens(skill.body) : 0),
          commit: repo.commit,
          files: (skill.files || []).map((entry) => entry.path),
          repo: { id: repo.id, owner: repo.owner, name: repo.name, ref: repo.ref, subdirectory: repo.subdirectory, ...(repo.url ? { url: repo.url } : {}) },
          installations,
        };
      }, recover, recover);
    },
repositorySnapshotForInstall: (id: string, skillPath: string) => serialize(async () => {
      const data = await read();
      const repo = repositoryOf(data, id);
      const skill = repo.skills.find((item) => item.path === skillPath);
      if (!skill || !skill.valid) throw failure("技能不存在或格式无效，无法安装", "error.repo.invalid");
      if (isEnterpriseSkillName(skill.name)) {
        const reserved = reservedSkillError(skill.name);
        throw failure(reserved.error, reserved.code, reserved.params);
      }
      return { repo: { ...repo }, skill: { ...skill } };
    }, false, false),
repositoryReceipt: (id: string, skillPath: string, target: { root?: unknown; workspace?: string } = {}) => serialize(async () => {
      const location = await dshTargetLocation(target);
      const data = await read();
      const record = data.installs.find(
        (item) =>
          item.id === id &&
          item.path === skillPath &&
          (item.root || "dsh") === location.root &&
          (location.workspace !== undefined
            ? item.workspace !== undefined && targetIdentity(item.workspace) === targetIdentity(location.workspace)
            : item.workspace === undefined) &&
          item.complete === true &&
          !item.trashId,
      );
      if (!record?.files?.length || !(await matches(record, signature(record.files), requestIndex().registered, await indexedFor(record)))) return undefined;
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      return { name: record.name, root: root.path };
    }, false, false),
installRepositorySkill: (
      id: string,
      skillPath: string,
      pack: { entries: Array<{ path: string; data: string }> },
      target: { root?: unknown; workspace?: string; disabledOnInstall?: boolean; signal?: AbortSignal } = {},
    ) => serialize(async () => {
      const disabledOnInstall = target.disabledOnInstall !== false;
      const location = await dshTargetLocation(target);
      const root = await recordInstallRoot(location, requestIndex().registered, await indexedFor(location));
      const data = await read();
      const repo = repositoryOf(data, id);
      const skill = repo.skills.find((item) => item.path === skillPath);
      if (!skill || !skill.valid || !repo.commit) throw failure("技能不存在、格式无效或仓库尚未扫描", "error.repo.invalid");
      if (isEnterpriseSkillName(skill.name)) {
        const reserved = reservedSkillError(skill.name);
        throw failure(reserved.error, reserved.code, reserved.params);
      }
      const previousInstalls = data.installs.slice();
      let intent: InstallRecord | undefined;
      await recordInstallRoot(location, requestIndex().registered);
      const imported = await importUploadedSkill({ name: skill.name, entries: pack.entries }, log, {
        conflict: "skip",
        root,
        disabledOnImport: disabledOnInstall,
        beforeImport: async (pending, conflicts, failed) => {
          if (target.signal?.aborted) throw Object.assign(new Error("安装已取消"), { code: "error.repo.cancelled", statusCode: 499 });
          if (pending.length !== 1 || conflicts.length || failed.length || !pending[0].isDir) {
            throw Object.assign(failure("同名技能已存在，不会覆盖本地文件", "error.repo.conflict"), { statusCode: 409 });
          }
          const candidate = pending[0];
          const files = fileIndex(await readSkillTree(candidate.source));
          if (!files.some((entry) => entry.path === "SKILL.md")) throw failure("技能缺少 SKILL.md", "error.repo.invalid");
          intent = {
            id: repo.id,
            path: skillPath,
            root: "dsh",
            ...(location.workspace !== undefined ? { workspace: location.workspace } : {}),
            disabledOnInstall,
            source: { owner: repo.owner, name: repo.name, ref: repo.ref, subdirectory: repo.subdirectory, ...(repo.url ? { url: repo.url } : {}) },
            name: candidate.name,
            commit: repo.commit,
            complete: false,
            files,
          };
          data.installs = data.installs.filter(
            (record) => record.trashId || locationKey({ root: record.root || "dsh", workspace: record.workspace, name: record.name }) !== locationKey({ root: "dsh", workspace: location.workspace, name: intent!.name }),
          );
          data.installs.push(intent);
          try { await write(data); }
          catch (caught) {
            if (!isExpectedOperationError(caught)) throw caught;
            if ((caught as CodedError).code === "error.repo.capacity") throw caught;
            let persisted: RepositoryState | undefined;
            try { persisted = await read(); }
            catch (verificationError) { if (!isExpectedOperationError(verificationError)) throw verificationError; }
            if (persisted && !persisted.installs.some((record) => record.id === id && record.path === skillPath && (record.root || "dsh") === location.root && record.workspace === location.workspace)) {
              data.installs = previousInstalls;
              intent = undefined;
              throw Object.assign(failure("安装意图未写入，技能文件未复制；恢复磁盘写入后重试", "error.repo.state"), { statusCode: 500 });
            }
            throw Object.assign(failure("安装意图无法写入，未复制技能文件", "error.repo.installState"), { statusCode: 500 });
          }
        },
      });
      const completedName = imported.imported?.length === 1 ? imported.imported[0].name : undefined;
      if (imported.ok === false && imported.code === "error.repo.installState") {
        throw Object.assign(failure(imported.error || "安装结果尚待确认", "error.repo.installState"), { statusCode: 500 });
      }
      if (imported.ok === false || !intent || completedName !== intent.name) {
        if (intent) {
          data.installs = previousInstalls;
          try { await write(data); }
          catch (caught) {
            if (!isExpectedOperationError(caught)) throw caught;
            throw Object.assign(failure("安装未完成且来源意图无法撤销，请恢复磁盘写入后重试", "error.repo.installState"), { statusCode: 500 });
          }
        }
        throw Object.assign(
          failure(imported.error || "同名技能已存在，不会覆盖本地文件", imported.code || "error.repo.conflict", imported.params),
          { statusCode: imported.code === "error.repo.installState" ? 500 : imported.code === "error.repo.capacity" ? 413 : 409 },
        );
      }
      if (!intent.disabledOnInstall) await enableCatalog(root, intent.name);
      intent.complete = true;
      try { await write(data); }
      catch (caught) {
        if (!isExpectedOperationError(caught)) throw caught;
        throw Object.assign(failure("技能文件已安装但来源状态未确认；恢复磁盘写入后刷新技能仓库", "error.repo.installState"), { statusCode: 500 });
      }
      return { name: intent.name, root: root.path, commit: repo.commit };
    }),
clearPendingRepositoryInstall: (input: { id: string; path: string; root?: unknown; workspace?: string }) => serialize(async () => {
      const location = await dshTargetLocation(input, true);
      const data = await read();
      const sameCopy = (record: InstallRecord) =>
        record.id === input.id &&
        record.path === input.path &&
        !record.trashId &&
        (record.root || "dsh") === location.root &&
        (location.workspace !== undefined
          ? record.workspace !== undefined && targetIdentity(record.workspace) === targetIdentity(location.workspace)
          : record.workspace === undefined);
      const pending = data.installs.filter((record) => sameCopy(record) && !record.complete);
      if (!pending.length) {
        const completed = data.installs.find((record) => sameCopy(record) && record.complete);
        if (completed) return { cleared: false, recovered: true, name: completed.name };
        throw Object.assign(failure("未找到待确认的安装记录", "error.repo.notFound"), { statusCode: 404 });
      }
      for (const record of pending) {
        const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
        const targetDir = join(root.path, record.name);
        let exists = true;
        try {
          await fs.lstat(targetDir);
        } catch (caught) {
          if (isExpectedOperationError(caught) && (caught as CodedError).code === "ENOENT") exists = false;
          else throw caught;
        }
        if (exists) {
          throw Object.assign(
            failure("目标目录已存在本地文件，请到「全局技能」或「项目技能」页签核对后处理，不会自动删除本地文件", "error.repo.conflict"),
            { statusCode: 409 },
          );
        }
      }
      const clearedName = pending[0].name;
      data.installs = data.installs.filter((record) => !pending.includes(record));
      await write(data, true);
      return { cleared: true, name: clearedName };
    }),
previewRepositoryUpdate: (input: { id: string; path: string; root?: unknown; workspace?: string; rollback?: boolean }) => serialize(async (): Promise<RepositoryPreviewResult> => {
      const data = await read();
      const plan = await prepareRepositoryUpdate(input, data);
      const source = plan.repo ?? plan.record.source ?? data.repositories.find((item) => item.id === input.id);
      const repoLabel = source ? `${source.owner}/${source.name}` : undefined;
      return {
        token: plan.token,
        commit: plan.commit,
        localModified: plan.localModified,
        changes: plan.changes,
        rollback: input.rollback === true,
        name: plan.record.name,
        ...(repoLabel ? { repoLabel } : {}),
      };
    }),
replaceRepositoryInstall: (
      input: { id: string; path: string; root?: unknown; workspace?: string; rollback?: boolean; token?: unknown; overwrite?: boolean },
      loadCachedRaw: (repo: Repository, skill: RepositorySkill, skillPath: string) => Promise<Archive>,
    ) => serialize(async () => {
      const rollback = input.rollback === true;
      const data = await read();
      const plan = await prepareRepositoryUpdate({ ...input, rollback }, data);
      if (typeof input.token !== "string" || input.token !== plan.token) {
        throw Object.assign(failure("文件或版本已变化，请重新预览", "error.repo.invalid"), { statusCode: 409 });
      }
      if (plan.localModified && input.overwrite !== true) {
        throw Object.assign(failure("存在本地修改，请确认备份后替换", "error.repo.modified"), { statusCode: 409 });
      }
      const entries: Archive = rollback
        ? plan.backupEntries!
        : await loadCachedRaw(plan.repo!, plan.skill!, input.path);
      if (!rollback && signature(fileIndex(entries)) !== signature(plan.next)) {
        throw Object.assign(failure("缓存内容与预览版本不一致，请重新刷新仓库", "error.repo.cacheMissing"), { statusCode: 409 });
      }
      const backupRoot = join(managerHomePath(), "repository-backups");
      await ensureSafeBackupDir(backupRoot);
      const key = randomUUID();
      const backupDir = join(backupRoot, key);
      const stageDir = join(backupRoot, `.stage-${randomUUID()}`);
      await fs.mkdir(stageDir);
      let moved = false;
      let replaced = false;
      let recoveryFailed = false;
      try {
        if (rollback) {
          const sourceBackupDir = join(backupRoot, plan.record.backup!.key);
          await copyDirectoryPreservingMeta(sourceBackupDir, stageDir);
          if (signature(fileIndex(await readSkillTree(stageDir))) !== signature(plan.next)) {
            throw Object.assign(failure("回退备份内容已变化，请重新预览", "error.repo.invalid"), { statusCode: 409 });
          }
        } else {
          const seen = createPortablePathSet();
          for (const [relPath, bytes] of Object.entries(entries)) {
            safePath(relPath);
            if (relPath.split("/").some((segment) => !isPortableFileSegment(segment)) || !seen.add(relPath)) {
              throw failure("更新内容包含不安全或重复路径", "error.repo.invalid");
            }
            const destFile = join(stageDir, ...relPath.split("/"));
            await fs.mkdir(dirname(destFile), { recursive: true });
            await fs.writeFile(destFile, bytes, { flag: "wx" });
          }
        }
        if (signature(fileIndex(await readSkillTree(plan.target))) !== signature(plan.current)) {
          throw Object.assign(failure("本地文件已变化，请重新预览", "error.repo.invalid"), { statusCode: 409 });
        }
        const supersededBackupKey = plan.record.backup?.key;
        const previous: InstallRecord = { ...plan.record };
        delete previous.backup;
        const nextRecord: InstallRecord = rollback
          ? { ...plan.record.backup!.record }
          : { ...previous, commit: plan.commit, files: plan.next };
        nextRecord.backup = { key, fingerprint: signature(plan.current), record: previous };
        await moveDirectoryAcrossDevices(plan.target, backupDir);
        moved = true;
        await moveDirectoryAcrossDevices(stageDir, plan.target);
        replaced = true;
        const idx = data.installs.indexOf(plan.record);
        if (idx !== -1) data.installs[idx] = nextRecord;
        await write(data);
        await removeSupersededBackups([supersededBackupKey], data);
        return { name: plan.record.name, commit: plan.commit };
      } catch (caught) {
        const idx = data.installs.findIndex((item) => item === plan.record || (item.id === plan.record.id && item.path === plan.record.path && item.name === plan.record.name && (item.root || "dsh") === (plan.record.root || "dsh") && item.workspace === plan.record.workspace));
        if (idx !== -1) data.installs[idx] = plan.record;
        if (moved) {
          try {
            if (replaced) await moveDirectoryAcrossDevices(plan.target, stageDir);
            await moveDirectoryAcrossDevices(backupDir, plan.target);
          } catch (recoveryError) {
            if (!isExpectedOperationError(recoveryError)) throw recoveryError;
            recoveryFailed = true;
            throw Object.assign(failure("自动恢复失败，原文件保留在备份目录，请勿重复操作", "error.repo.state"), { statusCode: 500 });
          }
        }
        throw caught;
      } finally {
        if (!recoveryFailed) await fs.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }),
uninstallRepositorySkill: (input: { id: string; path: string; root?: unknown; workspace?: string }) => serialize(async () => {
      const data = await read();
      const record = await selectInstallCopy(data.installs, input, "没有可追溯的安装记录，不能卸载");
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      const manifest = await readSkillManifest(root.path, record.name);
      const catalogs = catalogCopies(data, root, record.name);
      const trashMeta = await buildTrashDisplayMeta(data, root, record.name, manifest.fingerprint, catalogs, [record]);
      // 回收站已有同位置、同来源、同内容的条目时并入该条目。成立与否由 deleteSkill 按同一套位置与摘要判定再核一次；
      // 不成立就按下面登记的事务照常建立新条目，所以意图先落盘，与普通回收保持同一顺序。
      const mergeTrashId = (await findMergeableTrashEntry(data, root, record.name, manifest.fingerprint, catalogs, [record]))?.id;
      const trashId = `${Date.now()}-${randomUUID()}`;
      record.trashId = trashId;
      record.uninstallFingerprint = manifest.fingerprint;
      record.trashEntries = manifest.entries;
      for (const item of catalogs) { item.trashId = trashId; item.uninstallFingerprint = manifest.fingerprint; item.trashEntries = manifest.entries; }
      await write(data);
      try {
        await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
        const result = await deleteSkill(root, record.name, log, {
          repositoryEntryOnly: true,
          repositoryTrash: { id: trashId, repository: { id: input.id, path: input.path } },
          ...(catalogs.length ? { catalogTrash: { id: trashId, ids: catalogs.map((item) => item.id) } } : {}),
          ...(mergeTrashId ? { mergeTrashId } : {}),
          trashMeta,
        });
        if ("ok" in result && result.ok === false) {
          if (result.code === "error.repo.installState") return result;
          delete record.trashId; delete record.uninstallFingerprint; delete record.trashEntries;
          for (const item of catalogs) { delete item.trashId; delete item.uninstallFingerprint; delete item.trashEntries; }
          await write(data);
          return result;
        }
        if ("merged" in result && result.merged === true) await settleMergedTrash(data, catalogs, [record]);
        return result;
      } catch (error) {
        if (!isExpectedOperationError(error)) throw error;
        if (error.code === "error.repo.installState") throw error;
        if (await absentTrashPath(join(trashRootPath(), trashId)) && await absentTrashPath(join(trashRootPath(), `.stage-${trashId}`)) && (await readSkillManifest(root.path, record.name)).fingerprint === manifest.fingerprint) {
          delete record.trashId; delete record.uninstallFingerprint; delete record.trashEntries;
          for (const item of catalogs) { delete item.trashId; delete item.uninstallFingerprint; delete item.trashEntries; }
          await write(data);
        } else {
          throw failure("卸载结果待确认，资源及事务记录已保留，请重新打开技能管理器核验", "error.repo.installState");
        }
        throw error;
      }
    }, false),
trashSkill: (root: SkillRoot | undefined, name: string) => serialize(async () => {
      const data = await read();
      const catalogs = root ? catalogCopies(data, root, name) : [];
      const installs = root ? installCopies(data, root, name) : [];
      if (!catalogs.length && !installs.length) return deleteSkill(root, name, log);
      const manifest = await readSkillManifest(root!.path, name);
      const trashMeta = await buildTrashDisplayMeta(data, root!, name, manifest.fingerprint, catalogs, installs);
      // 回收站已有同位置、同来源、同内容的条目时并入该条目，判定口径同 uninstallRepositorySkill：意图先落盘，合并与否由 deleteSkill 复核。
      const mergeTrashId = (await findMergeableTrashEntry(data, root!, name, manifest.fingerprint, catalogs, installs))?.id;
      const id = `${Date.now()}-${randomUUID()}`;
      for (const record of catalogs) { record.trashId = id; record.uninstallFingerprint = manifest.fingerprint; record.trashEntries = manifest.entries; }
      for (const record of installs) { record.trashId = id; record.uninstallFingerprint = manifest.fingerprint; record.trashEntries = manifest.entries; }
      await write(data);
      try {
        const result = await deleteSkill(root, name, log, {
          ...(installs.length ? { repositoryTrash: { id, repository: { id: installs[0].id, path: installs[0].path } } } : {}),
          ...(catalogs.length ? { catalogTrash: { id, ids: catalogs.map(record => record.id) } } : {}),
          ...(mergeTrashId ? { mergeTrashId } : {}),
          trashMeta,
        });
        if ("ok" in result && result.ok === false) {
          if (result.code === "error.repo.installState") return result;
          for (const record of catalogs) { delete record.trashId; delete record.uninstallFingerprint; delete record.trashEntries; }
          for (const record of installs) { delete record.trashId; delete record.uninstallFingerprint; delete record.trashEntries; }
          await write(data);
        }
        if ("merged" in result && result.merged === true) await settleMergedTrash(data, catalogs, installs);
        return result;
      } catch (error) {
        if (!isExpectedOperationError(error)) throw error;
        if (error.code === "error.repo.installState") throw error;
        if (await absentTrashPath(join(trashRootPath(), id)) && await absentTrashPath(join(trashRootPath(), `.stage-${id}`)) && (await readSkillManifest(root!.path, name)).fingerprint === manifest.fingerprint) {
          for (const record of catalogs) { delete record.trashId; delete record.uninstallFingerprint; delete record.trashEntries; }
          for (const record of installs) { delete record.trashId; delete record.uninstallFingerprint; delete record.trashEntries; }
          await write(data);
        } else throw failure("回收结果待确认，资源及事务记录已保留，请重新打开技能管理器核验", "error.repo.installState");
        throw error;
      }
    }, false),
permanentlyDeleteTrash: (id: string) => serialize(async () => {
      const data = await read();
      const installs = data.installs.filter(record => record.trashId === id);
      const catalogInstalls = catalogRecords(data).filter(record => record.trashId === id);
      const hasIdentity = installs.length > 0 || catalogInstalls.length > 0;
      if (hasIdentity) {
        // 不覆盖其他实例已登记的事务，否则它们退回的身份会丢失。
        data.pendingTrashDeletes = [...(data.pendingTrashDeletes || []).filter(pending => pending.id !== id), { id, installs, catalogInstalls }];
        data.installs = data.installs.filter(record => record.trashId !== id);
        data.catalogInstalls = (data.catalogInstalls || []).filter(record => typeof record === "string" || record.trashId !== id);
        const afterCommit = data.pendingTrashDeletes.filter(pending => pending.id !== id);
        const commit: RepositoryState = { ...data, pendingTrashDeletes: afterCommit };
        if (!afterCommit.length) delete commit.pendingTrashDeletes;
        await write(data, true, commit, true);
      }
      // 回滚失败不能顶替真正的失败原因：附在 cause 上，让调用方仍看到原始错误。
      const rollback = async (original: unknown) => {
        if (!hasIdentity) return;
        try { await recoverTrashDeletes(); }
        catch (rollbackError) {
          throw new Error(`永久删除失败，且来源身份回滚未完成；请恢复磁盘写入后重试。原始错误：${(original as Error)?.message ?? original}`, { cause: rollbackError });
        }
      };
      let result: Awaited<ReturnType<typeof permanentlyDeleteTrash>>;
      try { result = await permanentlyDeleteTrash(id, log); }
      catch (error) {
        if (!isExpectedOperationError(error) || error.code === "error.repo.installState") throw error;
        await rollback(error);
        throw error;
      }
      if ("ok" in result && result.ok === false) {
        if (result.code === "error.repo.installState") return result;
        await rollback(result.error);
        return result;
      }
      if (hasIdentity) {
        const remaining = data.pendingTrashDeletes!.filter(pending => pending.id !== id);
        if (remaining.length) data.pendingTrashDeletes = remaining;
        else delete data.pendingTrashDeletes;
        await write(data, true, undefined, true);
        await removeSupersededBackups(installs.map((record) => record.backup?.key), data);
      }
      return result;
    }, false),
restoreTrash: (id: string, options: MutationOptions = {}) => serialize(async () => {
      const metadata = (await listTrash()).find(item => item.id === id);
      // Ordinary trash remains restorable even if repository state is corrupt.
      // Provenance-bearing entries must recover pending deletes under the lock first.
      if (!metadata?.repository && !metadata?.catalog?.length) return restoreSkillTrash(id, log, options);
      await recoverTrashDeletes();
      if (metadata?.catalog?.length && !metadata.repository) return restoreCatalogTrash(id, options);
        const data = await read();
        const record = data.installs.find(item => item.trashId === id && item.id === metadata.repository!.id && item.path === metadata.repository!.path);
        if (!record) return restoreSkillTrash(id, log, options);
        if (metadata.name !== record.name || (record.workspace ? metadata.root?.scope !== "project" || metadata.root.projectRoot !== record.workspace : (metadata.root?.scope !== "user" && metadata.root?.scope !== "preset") || metadata.root.key !== (record.root || "dsh")) || !validSkillEntries(metadata.entries, record.name)) throw failure("回收站来源与安装记录不一致");
        // Journal the exact local edits being restored before moving any files.
        record.restoreFingerprint = (await readSkillManifest(join(trashRootPath(), id), record.name)).fingerprint;
        record.trashEntries = metadata.entries;
        const catalog = catalogRecords(data).filter(item => item.trashId === id && metadata.catalog?.includes(item.id));
        for (const item of catalog) { item.restoreFingerprint = record.restoreFingerprint; item.trashEntries = metadata.entries; }
        await write(data);
        const result = await restoreSkillTrash(id, log, { ...options, repositoryRestore: true });
        if ("ok" in result && result.ok === false) {
          if (result.code === "error.repo.installState") return result;
          delete record.restoreFingerprint;
          for (const item of catalog) delete item.restoreFingerprint;
          await write(data); return result;
        }
        delete record.trashId; delete record.restoreFingerprint; delete record.uninstallFingerprint; delete record.trashEntries;
        for (const item of catalog) { delete item.trashId; delete item.restoreFingerprint; delete item.uninstallFingerprint; delete item.trashEntries; }
        try { await write(data); }
        catch (error) { if (!isExpectedOperationError(error)) throw error; throw failure("技能已恢复，来源状态等待校验；恢复磁盘写入后重新打开仓库页", "error.repo.installState"); }
        await fs.rm(join(trashRootPath(), `.restored-${id}`), { recursive: true, force: true }).catch(() => undefined);
        return result;
    }, false, false)
};
}
