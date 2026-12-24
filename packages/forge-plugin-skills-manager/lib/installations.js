import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createPortablePathSet, isPortableFileSegment, isSafeAncestorDirectory } from "./filesystem-paths.js";
import { isExpectedOperationError } from "./operation-errors.js";
import { changesBetween, computeCatalogUpgradeToken, createInstallationRecords, fileIndex, installationSourceKey, isRepositoryRootKey, readSkillTree, readSkillManifest, validSkillEntries, skillManifestFingerprint, signature } from "./installation-records.js";
import { parseGitRepoUrl } from "./git-url.js";
import { parseGitUrl } from "./legacy-sources.js";
import { isEnterpriseSkillName, reservedSkillError } from "./skill-policy.js";
import { estimateTokens, truncateCatalogDescription } from "./token-count.js";
const STATE_LIMIT = 16 << 20;
const STATE_READ_LIMIT = 64 << 20;
const NACOS_SERIES_RE = /^nacos-series:[a-f0-9]{64}$/;
const NACOS_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const NACOS_NAMESPACE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const queuesKey = Symbol.for("heluo.forge-skills-manager.installations");
const queues = globalThis[queuesKey] ??= /* @__PURE__ */ new Map();
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function failure(message, code = "error.repo.invalid", params) {
  return Object.assign(new Error(message), { code, statusCode: 400, ...params && typeof params === "object" && !Array.isArray(params) ? { params } : {} });
}
function safePath(value, allowEmpty = false) {
  if (typeof value !== "string" || value.length > 512 || !value && !allowEmpty) throw failure("\u4ED3\u5E93\u8DEF\u5F84\u65E0\u6548");
  if (!value) return value;
  const parts = value.split("/");
  if (parts.length > 64 || parts.some((p) => !p || p === "." || p === ".." || /[\\:<>"|?*\x00-\x1f]/.test(p) || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw failure("\u4ED3\u5E93\u8DEF\u5F84\u4E0D\u5B89\u5168");
  return value;
}
function storedRepoCandidateSources(input) {
  const candidates = [];
  let lastError;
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
  if (!candidates.length) throw lastError ?? failure("\u4ED3\u5E93\u72B6\u6001\u6765\u6E90\u65E0\u6548");
  return candidates;
}
function parseStoredRepoSource(input) {
  return storedRepoCandidateSources(input)[0];
}
function validateStoredState(input) {
  const value = input;
  if (!value || value.version !== 1 || !Array.isArray(value.repositories) || value.repositories.length > 30 || !Array.isArray(value.installs)) throw failure("\u4ED3\u5E93\u72B6\u6001\u683C\u5F0F\u65E0\u6548");
  for (const repo of value.repositories) {
    if (!repo || typeof repo.id !== "string" || !Array.isArray(repo.skills) || repo.skills.length > 500) throw failure("\u4ED3\u5E93\u72B6\u6001\u683C\u5F0F\u65E0\u6548");
    const candidates = storedRepoCandidateSources({ url: repo.url || `${repo.owner}/${repo.name}`, ref: repo.ref, subdirectory: repo.subdirectory });
    const idMatched = candidates.some((source) => hash(JSON.stringify(source)).slice(0, 24) === repo.id);
    if (!idMatched || repo.commit !== null && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(repo.commit)) throw failure("\u4ED3\u5E93\u72B6\u6001\u6765\u6E90\u65E0\u6548");
    for (const skill of repo.skills) {
      if (!skill || typeof skill.name !== "string" || typeof skill.description !== "string" || typeof skill.body !== "string" || typeof skill.valid !== "boolean" || !/^[a-f0-9]{64}$/.test(skill.documentHash)) throw failure("\u4ED3\u5E93\u6280\u80FD\u72B6\u6001\u65E0\u6548");
      safePath(skill.path, true);
      if (skill.files !== void 0) {
        if (!Array.isArray(skill.files) || skill.files.length > 1e3) throw failure("\u4ED3\u5E93\u6280\u80FD\u6587\u4EF6\u6458\u8981\u65E0\u6548");
        for (const entry of skill.files) {
          if (!entry || !/^[a-f0-9]{64}$/.test(entry.hash)) throw failure("\u4ED3\u5E93\u6280\u80FD\u6587\u4EF6\u6458\u8981\u65E0\u6548");
          safePath(entry.path);
        }
      }
      if (skill.issues !== void 0 && (!Array.isArray(skill.issues) || skill.issues.length > 16)) throw failure("\u4ED3\u5E93\u6280\u80FD\u8BCA\u65AD\u72B6\u6001\u65E0\u6548");
    }
  }
  for (const record of value.installs) {
    if (!record || typeof record.id !== "string" || typeof record.complete !== "boolean" || !Array.isArray(record.files) || !record.files.length || record.files.length > 1e3 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(record.commit || "")) throw failure("\u4ED3\u5E93\u5B89\u88C5\u8BB0\u5F55\u65E0\u6548");
    if (!isRepositoryRootKey(record.root)) throw failure("\u6280\u80FD\u5B89\u88C5\u4F4D\u7F6E\u65E0\u6548");
    if (record.workspace !== void 0 && (typeof record.workspace !== "string" || !record.workspace || record.workspace.length > 1024 || record.root === "agents")) throw failure("\u4ED3\u5E93\u5B89\u88C5\u5DE5\u4F5C\u533A\u65E0\u6548");
    if (record.disabledOnInstall !== void 0 && typeof record.disabledOnInstall !== "boolean") throw failure("\u4ED3\u5E93\u5B89\u88C5\u7B56\u7565\u65E0\u6548");
    if (record.trashId !== void 0 && (typeof record.trashId !== "string" || !/^\d+-[a-f0-9-]{36}$/.test(record.trashId))) throw failure("\u4ED3\u5E93\u56DE\u6536\u8BB0\u5F55\u65E0\u6548");
    if (record.restoreFingerprint !== void 0 && (typeof record.restoreFingerprint !== "string" || !record.trashId || !/^[a-f0-9]{64}$/.test(record.restoreFingerprint))) throw failure("\u4ED3\u5E93\u6062\u590D\u8BB0\u5F55\u65E0\u6548");
    if (record.uninstallFingerprint !== void 0 && (!record.trashId || !/^[a-f0-9]{64}$/.test(record.uninstallFingerprint))) throw failure("\u4ED3\u5E93\u5378\u8F7D\u8BB0\u5F55\u65E0\u6548");
    if (record.trashEntries !== void 0 && (!record.trashId || !validSkillEntries(record.trashEntries, record.name))) throw failure("\u56DE\u6536\u8D44\u6E90\u5F62\u6001\u65E0\u6548");
    if (record.backup !== void 0) {
      const backup = record.backup;
      if (!backup || typeof backup !== "object" || typeof backup.key !== "string" || !/^[a-f0-9-]{36}$/.test(backup.key) || typeof backup.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(backup.fingerprint) || !backup.record || typeof backup.record !== "object") {
        throw failure("\u4ED3\u5E93\u5907\u4EFD\u8BB0\u5F55\u65E0\u6548");
      }
    }
    safePath(record.path, true);
    safePath(record.name);
    if (record.name.includes("/")) throw failure("\u4ED3\u5E93\u5B89\u88C5\u540D\u79F0\u65E0\u6548");
    for (const entry of record.files) {
      if (!entry || !/^[a-f0-9]{64}$/.test(entry.hash)) throw failure("\u4ED3\u5E93\u5B89\u88C5\u6458\u8981\u65E0\u6548");
      safePath(entry.path);
    }
  }
  if (value.catalogInstalls !== void 0) {
    if (!Array.isArray(value.catalogInstalls)) throw failure("\u76EE\u5F55\u5B89\u88C5\u72B6\u6001\u683C\u5F0F\u65E0\u6548");
    for (const item of value.catalogInstalls) {
      if (typeof item === "string") {
        if (!/^(?:clawhub|skillsh):[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}){1,2}$/.test(item)) throw failure("\u76EE\u5F55\u5B89\u88C5\u8BB0\u5F55\u683C\u5F0F\u65E0\u6548");
      } else if (item && typeof item === "object") {
        if (typeof item.id !== "string" || !/^(?:nacos:[a-f0-9]{64}$|(?:clawhub|skillsh):[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}){1,2}$)/.test(item.id)) throw failure("\u76EE\u5F55\u5B89\u88C5\u8BB0\u5F55\u683C\u5F0F\u65E0\u6548");
        if (typeof item.name !== "string" || !item.name.trim() || item.name.length > 128) throw failure("\u76EE\u5F55\u5B89\u88C5\u6280\u80FD\u540D\u79F0\u65E0\u6548");
        safePath(item.name);
        if (item.name.includes("/")) throw failure("\u76EE\u5F55\u5B89\u88C5\u6280\u80FD\u540D\u79F0\u65E0\u6548");
        if (item.root !== void 0 && !isRepositoryRootKey(item.root)) throw failure("\u6280\u80FD\u5B89\u88C5\u4F4D\u7F6E\u65E0\u6548");
        if (item.workspace !== void 0 && (item.root !== "dsh" || typeof item.workspace !== "string" || !item.workspace || item.workspace.length > 1024)) throw failure("\u76EE\u5F55\u5B89\u88C5\u5DE5\u4F5C\u533A\u65E0\u6548");
        if (item.trashId !== void 0 && (typeof item.trashId !== "string" || !/^\d+-[a-f0-9-]{36}$/.test(item.trashId))) throw failure("\u76EE\u5F55\u56DE\u6536\u8BB0\u5F55\u65E0\u6548");
        if (item.restoreFingerprint !== void 0 && (!item.trashId || !/^[a-f0-9]{64}$/.test(item.restoreFingerprint))) throw failure("\u76EE\u5F55\u6062\u590D\u8BB0\u5F55\u65E0\u6548");
        if (item.uninstallFingerprint !== void 0 && (!item.trashId || !/^[a-f0-9]{64}$/.test(item.uninstallFingerprint))) throw failure("\u76EE\u5F55\u56DE\u6536\u8BB0\u5F55\u65E0\u6548");
        if (item.trashEntries !== void 0 && (!item.trashId || !validSkillEntries(item.trashEntries, item.name))) throw failure("\u76EE\u5F55\u56DE\u6536\u8D44\u6E90\u5F62\u6001\u65E0\u6548");
        if (item.disabledOnInstall !== void 0 && typeof item.disabledOnInstall !== "boolean") throw failure("\u76EE\u5F55\u5B89\u88C5\u7B56\u7565\u65E0\u6548");
        if (item.seriesId !== void 0 && (typeof item.seriesId !== "string" || !NACOS_SERIES_RE.test(item.seriesId))) throw failure("\u76EE\u5F55\u5B89\u88C5\u7CFB\u5217\u6807\u8BC6\u65E0\u6548");
        if (item.installedVersion !== void 0 && (typeof item.installedVersion !== "string" || !NACOS_VERSION_RE.test(item.installedVersion))) throw failure("\u76EE\u5F55\u5B89\u88C5\u7248\u672C\u65E0\u6548");
        if (item.namespaceId !== void 0 && (typeof item.namespaceId !== "string" || !NACOS_NAMESPACE_RE.test(item.namespaceId))) throw failure("\u76EE\u5F55\u5B89\u88C5\u547D\u540D\u7A7A\u95F4\u65E0\u6548");
        if (item.complete !== void 0 && typeof item.complete !== "boolean") throw failure("\u76EE\u5F55\u5B89\u88C5\u786E\u8BA4\u72B6\u6001\u65E0\u6548");
        if (item.complete === false && (!item.root || !item.files?.length)) throw failure("\u76EE\u5F55\u5B89\u88C5\u610F\u56FE\u65E0\u6548");
        if (item.files !== void 0) {
          if (!Array.isArray(item.files) || !item.files.length || item.files.length > 1e3) throw failure("\u76EE\u5F55\u5B89\u88C5\u6458\u8981\u65E0\u6548");
          for (const file of item.files) {
            if (!file || !/^[a-f0-9]{64}$/.test(file.hash)) throw failure("\u76EE\u5F55\u5B89\u88C5\u6458\u8981\u65E0\u6548");
            safePath(file.path);
          }
        }
        if (item.pendingUpgrade !== void 0) {
          const pu = item.pendingUpgrade;
          if (!pu || typeof pu !== "object" || Array.isArray(pu) || item.complete !== true || item.trashId !== void 0 || item.root !== "dsh") {
            throw failure("\u76EE\u5F55\u5347\u7EA7\u610F\u56FE\u72B6\u6001\u65E0\u6548");
          }
          if (typeof pu.id !== "string" || !/^nacos:[a-f0-9]{64}$/.test(pu.id) || typeof pu.installedVersion !== "string" || !NACOS_VERSION_RE.test(pu.installedVersion)) {
            throw failure("\u76EE\u5F55\u5347\u7EA7\u76EE\u6807\u6807\u8BC6\u65E0\u6548");
          }
          if (pu.seriesId !== void 0 && (typeof pu.seriesId !== "string" || !NACOS_SERIES_RE.test(pu.seriesId))) {
            throw failure("\u76EE\u5F55\u5347\u7EA7\u7CFB\u5217\u6807\u8BC6\u65E0\u6548");
          }
          if (pu.namespaceId !== void 0 && (typeof pu.namespaceId !== "string" || !NACOS_NAMESPACE_RE.test(pu.namespaceId))) {
            throw failure("\u76EE\u5F55\u5347\u7EA7\u547D\u540D\u7A7A\u95F4\u65E0\u6548");
          }
          if (pu.previousDiskFingerprint !== void 0 && (typeof pu.previousDiskFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(pu.previousDiskFingerprint))) {
            throw failure("\u76EE\u5F55\u5347\u7EA7\u5FEB\u7167\u6458\u8981\u65E0\u6548");
          }
          if (pu.keepEnabled !== void 0 && typeof pu.keepEnabled !== "boolean") {
            throw failure("\u76EE\u5F55\u5347\u7EA7\u542F\u7528\u7B56\u7565\u65E0\u6548");
          }
          if (!Array.isArray(pu.files) || !pu.files.length || pu.files.length > 1e3) throw failure("\u76EE\u5F55\u5347\u7EA7\u6458\u8981\u65E0\u6548");
          for (const file of pu.files) {
            if (!file || !/^[a-f0-9]{64}$/.test(file.hash)) throw failure("\u76EE\u5F55\u5347\u7EA7\u6458\u8981\u65E0\u6548");
            safePath(file.path);
          }
        }
      } else {
        throw failure("\u76EE\u5F55\u5B89\u88C5\u8BB0\u5F55\u683C\u5F0F\u65E0\u6548");
      }
    }
  }
  if (value.pendingTrashDeletes !== void 0) {
    if (!Array.isArray(value.pendingTrashDeletes) || value.pendingTrashDeletes.length > 256) throw failure("\u6C38\u4E45\u5220\u9664\u4E8B\u52A1\u65E0\u6548");
    const ids = /* @__PURE__ */ new Set();
    for (const pending of value.pendingTrashDeletes) {
      if (!pending || typeof pending.id !== "string" || !/^\d+-[a-f0-9-]{36}$/.test(pending.id) || ids.has(pending.id) || !Array.isArray(pending.installs) || !Array.isArray(pending.catalogInstalls) || !pending.installs.length && !pending.catalogInstalls.length) throw failure("\u6C38\u4E45\u5220\u9664\u4E8B\u52A1\u65E0\u6548");
      ids.add(pending.id);
      if ([...pending.installs, ...pending.catalogInstalls].some((record) => !record || record.trashId !== pending.id) || value.installs.some((record) => record.trashId === pending.id) || value.catalogInstalls?.some((record) => typeof record !== "string" && record.trashId === pending.id)) throw failure("\u6C38\u4E45\u5220\u9664\u4E8B\u52A1\u8EAB\u4EFD\u65E0\u6548");
      validateStoredState({ version: 1, repositories: [], installs: pending.installs, catalogInstalls: pending.catalogInstalls });
    }
  }
}
function createInstallationManager({ local, log, registeredWorkspaces, onWorkspaceIndexBuild, getPresetRoots }) {
  const { createWorkspaceIndex, deleteSkill, importUploadedSkill, listTrash, managerHomePath, permanentlyDeleteTrash, projectRootForRecord, readManagerState, renameWithRetry, resolveWorkspaceTarget, restoreTrash: restoreSkillTrash, setSkillEnabled, state, trashLocationKey, trashRootPath } = local;
  const { recordInstallRoot, repositoryInstallRoot } = createInstallationRecords(local);
  const fetchPresetRoots = async () => getPresetRoots ? await getPresetRoots() || [] : [];
  const file = join(managerHomePath(), "repositories.json");
  const managerPath = resolve(managerHomePath());
  const queueKey = process.platform === "win32" ? managerPath.toLowerCase() : managerPath;
  const refreshVersions = /* @__PURE__ */ new Map();
  let catalogWarnings = [];
  const recoveryNotices = [];
  let activeIndex;
  const serialize = (task, recover = true, recoverDeletes = true) => {
    const run = async () => {
      stateCache = void 0;
      const index = createWorkspaceIndex(registeredWorkspaces?.(), { onBuild: onWorkspaceIndexBuild });
      const previous = activeIndex;
      activeIndex = index;
      try {
        if (recoverDeletes) await recoverTrashDeletes(await preloadedState());
        if (recover) await recoverPending(await preloadedState());
        return await task();
      } finally {
        activeIndex = previous;
      }
    };
    const next = (queues.get(queueKey) ?? Promise.resolve()).then(run, run);
    queues.set(queueKey, next);
    const release = () => {
      if (queues.get(queueKey) === next) queues.delete(queueKey);
    };
    void next.then(release, release);
    return next;
  };
  function requestIndex() {
    return activeIndex ?? createWorkspaceIndex(registeredWorkspaces?.(), { onBuild: onWorkspaceIndexBuild });
  }
  async function indexedFor(record) {
    return record.workspace === void 0 ? void 0 : requestIndex().load();
  }
  const resolveInstallRoot = async (record, registered, indexed, presetRoots) => {
    const presets = presetRoots ?? await fetchPresetRoots();
    return recordInstallRoot(record, registered, indexed, presets);
  };
  async function read() {
    try {
      const homeInfo = await fs.lstat(managerHomePath());
      if (homeInfo.isSymbolicLink() || !homeInfo.isDirectory()) throw failure("\u4ED3\u5E93\u72B6\u6001\u76EE\u5F55\u4E0D\u5B89\u5168");
      const info = await fs.lstat(file);
      if (info.isSymbolicLink() || !info.isFile() || info.size > STATE_READ_LIMIT) throw failure("\u4ED3\u5E93\u72B6\u6001\u6587\u4EF6\u4E0D\u5B89\u5168");
      const value = JSON.parse(await fs.readFile(file, "utf8"));
      validateStoredState(value);
      for (const repo of value.repositories) {
        if (repo.url) {
          try {
            const fresh = parseStoredRepoSource({ url: repo.url, ref: repo.ref, subdirectory: repo.subdirectory });
            repo.owner = fresh.owner;
            repo.name = fresh.name;
          } catch (error) {
            if (!isExpectedOperationError(error)) throw error;
          }
        }
      }
      return value;
    } catch (caught) {
      const error = caught;
      if (!(caught instanceof SyntaxError) && !isExpectedOperationError(caught)) throw caught;
      if (error.code === "ENOENT") return { version: 1, repositories: [], installs: [] };
      throw failure("\u4ED3\u5E93\u72B6\u6001\u6587\u4EF6\u635F\u574F\u6216\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u8BF7\u4FDD\u7559\u6587\u4EF6\u5E76\u4FEE\u590D\u540E\u91CD\u8BD5", "error.repo.state");
    }
  }
  async function write(value, allowShrink = false, deleteCommit, compact = false) {
    validateStoredState(value);
    const indent = compact ? void 0 : 2;
    const text = JSON.stringify(value, null, indent);
    const bytes = Buffer.byteLength(text, "utf8");
    const currentBytes = allowShrink ? await currentStateBytes() : 0;
    const commitBytes = deleteCommit ? Buffer.byteLength(JSON.stringify(deleteCommit, null, indent), "utf8") : Infinity;
    if (bytes > STATE_READ_LIMIT || bytes > STATE_LIMIT && !(allowShrink && (bytes < currentBytes || deleteCommit && commitBytes < currentBytes))) throw failure("\u5B89\u88C5\u6765\u6E90\u72B6\u6001\u8D85\u8FC7 16 MiB\u3002\u8BF7\u5148\u6E05\u7406\u4E0D\u9700\u8981\u7684\u56DE\u6536\u8BB0\u5F55\u6216\u65E7\u8EAB\u4EFD\uFF0C\u4ECD\u6709\u6548\u7684\u5B89\u88C5\u526F\u672C\u4F1A\u4FDD\u7559\u3002", "error.repo.capacity");
    await fs.mkdir(managerHomePath(), { recursive: true });
    if ((await fs.lstat(managerHomePath())).isSymbolicLink()) throw failure("\u4ED3\u5E93\u72B6\u6001\u76EE\u5F55\u4E0D\u80FD\u662F\u94FE\u63A5");
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, text, { encoding: "utf8", flag: "wx" });
      await fs.rename(temporary, file);
      stateGeneration += 1;
      stateCache = void 0;
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
  async function currentStateBytes() {
    try {
      return (await fs.lstat(file)).size;
    } catch (error) {
      if (isExpectedOperationError(error) && error.code === "ENOENT") return 0;
      throw error;
    }
  }
  let stateGeneration = 0;
  let stateCache;
  async function preloadedState() {
    if (stateCache && stateCache.generation === stateGeneration) return stateCache.value;
    const value = await read();
    stateCache = { generation: stateGeneration, value };
    return value;
  }
  async function matches(record, fingerprint = signature(record.files), registered = registeredWorkspaces?.(), indexed) {
    try {
      safePath(record.name);
      const rootPath = (await resolveInstallRoot(record, registered, indexed)).path;
      if (record.trashEntries) return (await readSkillManifest(rootPath, record.name)).fingerprint === fingerprint;
      return signature(fileIndex(await readSkillTree(join(rootPath, record.name)))) === fingerprint;
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      return false;
    }
  }
  async function absentTrashPath(path) {
    try {
      await fs.lstat(path);
      return false;
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      return error.code === "ENOENT";
    }
  }
  async function recoverTrashDeletes(loaded) {
    const data = loaded ?? await read();
    if (!data.pendingTrashDeletes?.length) return;
    for (const pending of data.pendingTrashDeletes) {
      let exists;
      try {
        await fs.lstat(join(trashRootPath(), pending.id));
        exists = true;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        exists = false;
      }
      if (exists) {
        data.installs.push(...pending.installs);
        (data.catalogInstalls ||= []).push(...pending.catalogInstalls);
      }
    }
    delete data.pendingTrashDeletes;
    await write(data, true, void 0, true);
  }
  async function hasRestoreReceipt(record) {
    try {
      const receipt = join(trashRootPath(), `.restored-${record.trashId}`);
      const directory = await fs.lstat(receipt), file2 = await fs.lstat(join(receipt, "metadata.json"));
      if (!directory.isDirectory() || directory.isSymbolicLink() || !file2.isFile() || file2.isSymbolicLink() || file2.size > 32 << 10) return false;
      const metadata = JSON.parse(await fs.readFile(join(receipt, "metadata.json"), "utf8"));
      return metadata.id === record.trashId && metadata.name === record.name && (record.workspace ? metadata.root?.scope === "project" && metadata.root.projectRoot === record.workspace : (metadata.root?.scope === "user" || metadata.root?.scope === "preset") && metadata.root.key === (record.root || "dsh")) && ("path" in record ? metadata.repository?.id === record.id && metadata.repository.path === record.path : Array.isArray(metadata.catalog) && metadata.catalog.includes(record.id)) && validSkillEntries(metadata.entries, record.name) && (!record.trashEntries || JSON.stringify(metadata.entries.slice().sort()) === JSON.stringify(record.trashEntries.slice().sort()));
    } catch (error) {
      if (!(error instanceof SyntaxError) && !isExpectedOperationError(error)) throw error;
      return false;
    }
  }
  async function rollbackCatalogStage(record) {
    if (!record.trashId || !record.uninstallFingerprint || !record.trashEntries) return;
    const stage = join(trashRootPath(), `.stage-${record.trashId}`);
    if (await absentTrashPath(stage) || !await absentTrashPath(join(trashRootPath(), record.trashId))) return;
    const info = await fs.lstat(stage);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    const children = await fs.readdir(stage);
    if (children.some((name) => !record.trashEntries.includes(name) && name !== "metadata.json")) return;
    if (children.includes("metadata.json")) {
      const metadataInfo = await fs.lstat(join(stage, "metadata.json"));
      if (!metadataInfo.isFile() || metadataInfo.isSymbolicLink() || metadataInfo.size > 32 << 10) return;
      const metadata = JSON.parse(await fs.readFile(join(stage, "metadata.json"), "utf8"));
      if (metadata.id !== record.trashId || metadata.name !== record.name || !metadata.catalog?.includes(record.id)) return;
    }
    const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
    const optional = async (parent) => {
      try {
        return await readSkillManifest(parent, record.name);
      } catch (error) {
        if (isExpectedOperationError(error) && error.code === "ENOENT") return { entries: [], files: [] };
        throw error;
      }
    };
    const original = await optional(root.path), staged = await optional(stage);
    const entries = [...original.entries, ...staged.entries];
    if (new Set(entries).size !== entries.length || skillManifestFingerprint(entries, [...original.files, ...staged.files]) !== record.uninstallFingerprint) return;
    for (const entry of staged.entries) await moveEntryAcrossDevices(join(stage, entry), join(root.path, entry));
    if (children.includes("metadata.json")) await fs.unlink(join(stage, "metadata.json"));
    await fs.rmdir(stage);
  }
  async function rollbackInstallStage(record) {
    if (!record.trashId || !record.uninstallFingerprint || !record.trashEntries) return;
    const stage = join(trashRootPath(), `.stage-${record.trashId}`);
    if (await absentTrashPath(stage) || !await absentTrashPath(join(trashRootPath(), record.trashId))) return;
    const info = await fs.lstat(stage);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    const children = await fs.readdir(stage);
    if (children.some((name) => !record.trashEntries.includes(name) && name !== "metadata.json")) return;
    if (children.includes("metadata.json")) {
      const metadataInfo = await fs.lstat(join(stage, "metadata.json"));
      if (!metadataInfo.isFile() || metadataInfo.isSymbolicLink() || metadataInfo.size > 32 << 10) return;
      const metadata = JSON.parse(await fs.readFile(join(stage, "metadata.json"), "utf8"));
      if (metadata.id !== record.trashId || metadata.name !== record.name || metadata.repository?.id !== record.id || metadata.repository?.path !== record.path) return;
    }
    const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
    const optional = async (parent) => {
      try {
        return await readSkillManifest(parent, record.name);
      } catch (error) {
        if (isExpectedOperationError(error) && error.code === "ENOENT") return { entries: [], files: [] };
        throw error;
      }
    };
    const original = await optional(root.path), staged = await optional(stage);
    const entries = [...original.entries, ...staged.entries];
    if (new Set(entries).size !== entries.length || skillManifestFingerprint(entries, [...original.files, ...staged.files]) !== record.uninstallFingerprint) return;
    for (const entry of staged.entries) await moveEntryAcrossDevices(join(stage, entry), join(root.path, entry));
    if (children.includes("metadata.json")) await fs.unlink(join(stage, "metadata.json"));
    await fs.rmdir(stage);
  }
  async function recoverPending(loaded) {
    catalogWarnings = [];
    const data = loaded ?? await read();
    let recovered = false;
    const recoveredCatalogIds = [];
    const recoveredInstallIds = [];
    const restoredIds = [];
    const registered = requestIndex().registered;
    for (const record of data.installs.filter((item) => item.trashId && item.uninstallFingerprint && !item.restoreFingerprint)) {
      const id = record.trashId;
      try {
        await rollbackInstallStage(record);
      } catch (error) {
        if (!(error instanceof SyntaxError) && !isExpectedOperationError(error)) throw error;
        catalogWarnings.push({ id: record.id, code: "error.repo.installState", error: "\u56DE\u6536\u6682\u5B58\u8D44\u6E90\u4ECD\u5F85\u6838\u9A8C\uFF0C\u8BF7\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5" });
        continue;
      }
      const occupied = data.installs.some((other) => other !== record && !other.trashId && (other.root || "dsh") === (record.root || "dsh") && (other.workspace ?? null) === (record.workspace ?? null) && other.name.toLowerCase() === record.name.toLowerCase());
      if (!occupied && await absentTrashPath(join(trashRootPath(), id)) && await absentTrashPath(join(trashRootPath(), `.stage-${id}`)) && await matches(record, record.uninstallFingerprint, registered, await indexedFor(record))) {
        delete record.trashId;
        delete record.uninstallFingerprint;
        delete record.trashEntries;
        for (const item of catalogRecords(data).filter((item2) => item2.trashId === id)) {
          delete item.trashId;
          delete item.uninstallFingerprint;
          delete item.trashEntries;
        }
        recovered = true;
        recoveredInstallIds.push(`${record.id}:${record.path}`);
      }
    }
    for (const record of catalogRecords(data).filter((item) => item.trashId && item.uninstallFingerprint && !item.restoreFingerprint)) {
      const id = record.trashId;
      try {
        await rollbackCatalogStage(record);
      } catch (error) {
        if (!(error instanceof SyntaxError) && !isExpectedOperationError(error)) throw error;
        catalogWarnings.push({ id: record.id, code: "error.repo.installState", error: "\u56DE\u6536\u6682\u5B58\u8D44\u6E90\u4ECD\u5F85\u6838\u9A8C\uFF0C\u8BF7\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5" });
        continue;
      }
      const occupied = catalogRecords(data).some((other) => other !== record && !other.trashId && locationKey(other) === locationKey(record));
      if (!occupied && await absentTrashPath(join(trashRootPath(), id)) && await absentTrashPath(join(trashRootPath(), `.stage-${id}`)) && await catalogMatches(record, record.uninstallFingerprint)) {
        delete record.trashId;
        delete record.uninstallFingerprint;
        delete record.trashEntries;
        recovered = true;
        recoveredCatalogIds.push(record.id);
      }
    }
    for (const record of data.installs.filter((record2) => !record2.complete && !record2.trashId)) {
      if (await matches(record, signature(record.files), registered, await indexedFor(record))) {
        try {
          if (record.disabledOnInstall === false) {
            const root = await resolveInstallRoot(record, registered, await indexedFor(record));
            await enableCatalog(root, record.name, true);
          }
          record.complete = true;
          recovered = true;
          recoveredInstallIds.push(`${record.id}:${record.path}`);
        } catch (error) {
          if (!isExpectedOperationError(error)) throw error;
          catalogWarnings.push({ id: record.id, code: "error.repo.installState", error: "\u6280\u80FD\u6587\u4EF6\u548C\u5B89\u88C5\u610F\u56FE\u5DF2\u4FDD\u7559\uFF0C\u542F\u7528\u7B56\u7565\u6682\u65F6\u4E0D\u53EF\u5199\uFF1B\u4FEE\u590D\u7B56\u7565\u540E\u91CD\u8BD5" });
        }
      }
    }
    for (const record of data.installs.filter((record2) => record2.trashId && record2.restoreFingerprint)) {
      if (await hasRestoreReceipt(record) && await matches(record, record.restoreFingerprint, registered, await indexedFor(record))) {
        restoredIds.push(record.trashId);
        delete record.trashId;
        delete record.restoreFingerprint;
        delete record.uninstallFingerprint;
        delete record.trashEntries;
        recovered = true;
      }
    }
    for (const record of catalogRecords(data)) {
      if (record.complete === false && !record.trashId && record.files?.length && record.root) {
        if (await catalogMatches(record, signature(record.files))) {
          try {
            const root = await resolveInstallRoot(record, registered, await indexedFor(record));
            if (!record.disabledOnInstall) await enableCatalog(root, record.name, true);
            record.complete = true;
            recovered = true;
            recoveredCatalogIds.push(record.id);
          } catch (error) {
            if (!isExpectedOperationError(error)) throw error;
            catalogWarnings.push({ id: record.id, code: "error.repo.installState", error: "\u6280\u80FD\u6587\u4EF6\u548C\u5B89\u88C5\u610F\u56FE\u5DF2\u4FDD\u7559\uFF0C\u542F\u7528\u7B56\u7565\u6682\u65F6\u4E0D\u53EF\u5199\uFF1B\u4FEE\u590D\u7B56\u7565\u540E\u91CD\u8BD5" });
          }
        }
      }
    }
    for (const record of catalogRecords(data).filter((record2) => record2.root && record2.trashId && record2.restoreFingerprint)) {
      if (await hasRestoreReceipt(record) && await catalogMatches(record, record.restoreFingerprint)) {
        restoredIds.push(record.trashId);
        delete record.trashId;
        delete record.restoreFingerprint;
        delete record.uninstallFingerprint;
        delete record.trashEntries;
        recovered = true;
      }
    }
    const recoveredOldUpgrades = [];
    for (const record of catalogRecords(data).filter((record2) => record2.pendingUpgrade && !record2.trashId && record2.root)) {
      const pu = record.pendingUpgrade;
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
          catalogWarnings.push({ id: record.id, code: "error.repo.installState", error: "\u6280\u80FD\u5347\u7EA7\u6587\u4EF6\u5DF2\u4FDD\u7559\uFF0C\u542F\u7528\u7B56\u7565\u6682\u65F6\u4E0D\u53EF\u5199\uFF1B\u4FEE\u590D\u7B56\u7565\u540E\u91CD\u8BD5" });
        }
      } else if (await upgradeKeptOriginal(record, pu)) {
        delete record.pendingUpgrade;
        recovered = true;
        recoveredCatalogIds.push(record.id);
        recoveredOldUpgrades.push({ id: record.id, name: record.name });
      }
    }
    const settledMergeBackups = [];
    const normalizedRecordLocation = (item) => "path" in item ? locationKey({ root: item.root || "dsh", workspace: item.workspace, name: item.name }) : locationKey(item);
    for (const record of [...data.installs, ...catalogRecords(data)].filter((record2) => record2.trashId && record2.uninstallFingerprint && !record2.restoreFingerprint)) {
      if (!(await absentTrashPath(join(trashRootPath(), record.trashId)) && await absentTrashPath(join(trashRootPath(), `.stage-${record.trashId}`)))) continue;
      if (await copyPresent(record)) continue;
      const twin = [...data.installs, ...catalogRecords(data)].find((other) => other !== record && other.trashId && other.uninstallFingerprint === record.uninstallFingerprint && normalizedRecordLocation(other) === normalizedRecordLocation(record) && ("path" in record ? "path" in other && other.id === record.id && other.path === record.path && other.commit === record.commit : !("path" in other) && other.id === record.id && other.seriesId === record.seriesId && other.installedVersion === record.installedVersion && other.namespaceId === record.namespaceId));
      if (!twin || await absentTrashPath(join(trashRootPath(), twin.trashId))) continue;
      if ("path" in record) data.installs = data.installs.filter((item) => item !== record);
      else data.catalogInstalls = (data.catalogInstalls || []).filter((item) => item !== record);
      if ("backup" in record && record.backup?.key) settledMergeBackups.push(record.backup.key);
      recovered = true;
    }
    if (recovered) {
      try {
        await write(data, true);
      } catch (error) {
        if (!isExpectedOperationError(error)) throw error;
        for (const id of [.../* @__PURE__ */ new Set([...recoveredCatalogIds, ...restoredIds, ...recoveredInstallIds])]) catalogWarnings.push({ id, code: "error.repo.installState", error: "\u6280\u80FD\u6587\u4EF6\u5DF2\u4FDD\u7559\uFF0C\u6062\u590D\u786E\u8BA4\u6682\u65F6\u65E0\u6CD5\u5199\u5165\uFF1B\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5" });
        return;
      }
      for (const item of recoveredOldUpgrades) {
        recoveryNotices.push({
          id: item.id,
          code: "warning.nacos.upgradeInterrupted",
          params: { name: item.name },
          error: `\u6280\u80FD\u300C${item.name}\u300D\u4E0A\u6B21\u5347\u7EA7\u5728\u66FF\u6362\u6587\u4EF6\u524D\u4E2D\u65AD\uFF0C\u5DF2\u4FDD\u7559\u539F\u7248\u672C\uFF1B\u5982\u5347\u7EA7\u524D\u5904\u4E8E\u542F\u7528\u72B6\u6001\uFF0C\u8BF7\u786E\u8BA4\u542F\u7528\u5F00\u5173\u3002`
        });
        log?.("nacos.upgrade.recoveredOldVersion", { name: item.name });
      }
      for (const id of restoredIds) await fs.rm(join(trashRootPath(), `.restored-${id}`), { recursive: true, force: true }).catch(() => void 0);
      if (settledMergeBackups.length) await removeSupersededBackups(settledMergeBackups, data);
    }
  }
  function catalogRecords(data) {
    return (data.catalogInstalls || []).filter((record) => typeof record !== "string");
  }
  const locationKey = (record) => JSON.stringify([
    record.root,
    record.workspace === void 0 ? null : process.platform === "win32" ? resolve(record.workspace).toLowerCase() : resolve(record.workspace),
    record.name
  ]);
  async function catalogLocation(input = {}, allowProjectRoot = false) {
    if (input.workspace !== void 0) {
      if (input.root !== void 0 && input.root !== "dsh") throw failure("\u5DE5\u4F5C\u533A\u53EA\u80FD\u5B89\u88C5\u5230\u9879\u76EE DSH skills");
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
      return { root: "dsh", workspace: target.root.projectRoot };
    }
    const presetRoots = await fetchPresetRoots();
    return { root: repositoryInstallRoot(input.root, presetRoots).key };
  }
  async function isCatalogSkillEnabled(root, name) {
    const policy = await readManagerState();
    if (!policy.writable) return false;
    const sourceEnabled = root.kind === "project-dsh" || policy.state.sources[root.key] !== false;
    if (!sourceEnabled) return false;
    return !(policy.state.disabledSkills[root.key] || []).includes(name);
  }
  function restoreCatalogRecord(record, snapshot) {
    for (const key of Object.keys(record)) {
      if (!(key in snapshot)) delete record[key];
    }
    Object.assign(record, snapshot);
  }
  function selectCatalogSeriesCopy(records, seriesId, name, location) {
    const sameLocation = (record2) => !record2.trashId && record2.root === location.root && (location.workspace !== void 0 ? record2.workspace !== void 0 && targetIdentity(record2.workspace) === targetIdentity(location.workspace) : record2.workspace === void 0);
    const hits = records.filter((record2) => sameLocation(record2) && record2.seriesId === seriesId);
    if (!hits.length) {
      const legacy = records.some((record2) => sameLocation(record2) && !record2.seriesId && record2.id.startsWith("nacos:") && record2.name === name);
      if (legacy) {
        throw Object.assign(
          failure("\u68C0\u6D4B\u5230\u65E7\u7248\u4F01\u4E1A\u6280\u80FD\u5B89\u88C5\u8BB0\u5F55\uFF08\u7248\u672C\u4E0E\u6765\u6E90\u4E0D\u53EF\u6838\u9A8C\uFF09\uFF0C\u8BF7\u5148\u79FB\u5165\u56DE\u6536\u7AD9\u540E\u91CD\u65B0\u5B89\u88C5", "error.repo.invalid"),
          { statusCode: 409 }
        );
      }
    }
    if (hits.length !== 1) {
      throw Object.assign(
        failure(hits.length ? "\u540C\u6E90\u4F01\u4E1A\u6280\u80FD\u5B89\u88C5\u8BB0\u5F55\u4E0D\u552F\u4E00\uFF0C\u8BF7\u660E\u786E\u9009\u62E9\u4F4D\u7F6E" : "\u672A\u627E\u5230\u53EF\u5347\u7EA7\u7684\u4F01\u4E1A\u6280\u80FD\u5B89\u88C5\u8BB0\u5F55\uFF0C\u8BF7\u5148\u4ECE\u4F01\u4E1A\u6280\u80FD\u5E93\u5B89\u88C5", "error.nacos.notFound"),
        { statusCode: hits.length ? 409 : 404 }
      );
    }
    const record = hits[0];
    if (record.complete !== true || record.pendingUpgrade) {
      throw Object.assign(failure("\u8BE5\u6280\u80FD\u5DF2\u6709\u672A\u786E\u8BA4\u7684\u5B89\u88C5\u6216\u5347\u7EA7\u64CD\u4F5C\uFF0C\u8BF7\u5148\u6838\u5BF9\u7ED3\u679C", "error.proto.busy"), { statusCode: 409 });
    }
    if (!record.files?.length) {
      throw Object.assign(failure("\u65E7\u7248\u5B89\u88C5\u8BB0\u5F55\u7F3A\u5C11\u6587\u4EF6\u6458\u8981\uFF0C\u8BF7\u79FB\u5165\u56DE\u6536\u7AD9\u540E\u91CD\u65B0\u5B89\u88C5", "error.repo.invalid"), { statusCode: 400 });
    }
    return record;
  }
  async function enableCatalog(root, name, respectDisabled = false) {
    try {
      if (respectDisabled) {
        const current = await readManagerState();
        if (!current.writable) throw failure("\u542F\u7528\u7B56\u7565\u4E0D\u53EF\u5199", "error.repo.installState");
        if (current.state.disabledSkills[root.key]?.includes(name)) return;
      }
      if (root.toggleable !== false && root.kind !== "preset") {
        const result = await setSkillEnabled(root, name, true, log);
        if (result && "ok" in result && result.ok === false) throw failure(result.error, result.code || "error.repo.installState");
      }
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      throw Object.assign(failure("\u6280\u80FD\u6587\u4EF6\u548C\u5B89\u88C5\u610F\u56FE\u5DF2\u4FDD\u7559\uFF0C\u542F\u7528\u72B6\u6001\u65E0\u6CD5\u5199\u5165\uFF1B\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u65B0\u6253\u5F00\u53D1\u73B0\u9875", "error.repo.installState"), { statusCode: 500 });
    }
  }
  async function catalogMatches(record, fingerprint) {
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
  async function treeDigestMatches(dir, fingerprint) {
    try {
      return signature(fileIndex(await readSkillTree(dir))) === fingerprint;
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      return false;
    }
  }
  async function copyPresent(record) {
    try {
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      for (const entry of [record.name, `${record.name}.md`]) {
        try {
          await fs.lstat(join(root.path, entry));
          return true;
        } catch (error) {
          if (!isExpectedOperationError(error) || error.code !== "ENOENT") throw error;
        }
      }
      return false;
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      return true;
    }
  }
  async function upgradeKeptOriginal(record, intent) {
    if (intent.previousDiskFingerprint && await catalogMatches(record, intent.previousDiskFingerprint) || record.files?.length && await catalogMatches(record, signature(record.files))) return true;
    if (!record.files?.length) return false;
    const original = intent.previousDiskFingerprint ?? signature(record.files);
    try {
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      const targetDir = join(root.path, record.name);
      if (!await absentTrashPath(targetDir)) return false;
      const upgradeRoot = join(managerHomePath(), "catalog-upgrades");
      const listed = await fs.readdir(upgradeRoot).catch((error) => {
        if (isExpectedOperationError(error) && error.code === "ENOENT") return [];
        throw error;
      });
      const siblings = await fs.readdir(dirname(targetDir)).catch((error) => {
        if (isExpectedOperationError(error) && error.code === "ENOENT") return [];
        throw error;
      });
      const candidates = [
        ...listed.filter((name) => name.startsWith(".backup-")).map((name) => join(upgradeRoot, name)),
        ...siblings.filter((name) => name.startsWith(".dsh-exdev-src-")).map((name) => join(dirname(targetDir), name))
      ];
      let restored = false;
      for (const candidate of candidates) {
        if (!await treeDigestMatches(candidate, original)) continue;
        await moveDirectoryAcrossDevices(candidate, targetDir);
        restored = true;
        break;
      }
      if (restored) {
        for (const name of listed) {
          if (!name.startsWith(".stage-")) continue;
          const stageDir = join(upgradeRoot, name);
          if (await treeDigestMatches(stageDir, signature(intent.files))) await rmWithRetry(stageDir).catch(() => void 0);
        }
      }
      return restored;
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      return false;
    }
  }
  async function settleMergedTrash(data, catalogs, installs) {
    const removedCatalogs = new Set(catalogs), removedInstalls = new Set(installs);
    data.installs = data.installs.filter((record) => !removedInstalls.has(record));
    if (data.catalogInstalls) data.catalogInstalls = data.catalogInstalls.filter((record) => typeof record === "string" || !removedCatalogs.has(record));
    try {
      await write(data, true);
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      return;
    }
    await removeSupersededBackups(installs.map((record) => record.backup?.key), data);
  }
  function catalogCopies(data, root, name) {
    const target = { root: root.scope === "project" ? "dsh" : root.key, workspace: root.projectRoot, name };
    return catalogRecords(data).filter((record) => record.root && !record.trashId && locationKey(record) === locationKey(target));
  }
  function installCopies(data, root, name) {
    const target = { root: root.scope === "project" ? "dsh" : root.key, workspace: root.projectRoot, name };
    return data.installs.filter((record) => !record.trashId && locationKey({ root: record.root || "dsh", workspace: record.workspace, name: record.name }) === locationKey(target));
  }
  const targetIdentity = (path) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  function repositoryOf(data, id) {
    if (typeof id !== "string" || !id) throw failure("\u4ED3\u5E93\u6807\u8BC6\u65E0\u6548");
    const repo = data.repositories.find((item) => item.id === id);
    if (!repo) throw failure("\u4ED3\u5E93\u4E0D\u5B58\u5728", "error.repo.notFound");
    return repo;
  }
  async function dshTargetLocation(input = {}, allowProjectRoot = false) {
    if (input.root !== void 0 && input.root !== "dsh") {
      throw failure("Git \u4ED3\u5E93\u6280\u80FD\u53EA\u80FD\u5B89\u88C5\u5230\u5168\u5C40 DSH \u6216\u5DF2\u767B\u8BB0\u9879\u76EE\u7684 .dsh/skills", "error.repo.invalid");
    }
    if (input.workspace !== void 0) {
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
      return { root: "dsh", workspace: target.root.projectRoot };
    }
    return { root: "dsh" };
  }
  async function selectInstallCopy(records, input, missing) {
    const location = await dshTargetLocation(input, true);
    const hits = records.filter(
      (record) => record.id === input.id && record.path === input.path && record.complete && !record.trashId && (record.root || "dsh") === location.root && (location.workspace !== void 0 ? record.workspace !== void 0 && targetIdentity(record.workspace) === targetIdentity(location.workspace) : record.workspace === void 0)
    );
    if (hits.length !== 1) throw failure(hits.length ? "\u5B89\u88C5\u8BB0\u5F55\u4E0D\u552F\u4E00\uFF0C\u8BF7\u660E\u786E\u9009\u62E9\u5B89\u88C5\u4F4D\u7F6E" : missing, "error.repo.invalid");
    return hits[0];
  }
  async function ensureSafeBackupDir(dir) {
    await fs.mkdir(dir, { recursive: true });
    for (let p = resolve(dir); ; p = dirname(p)) {
      const info = await fs.lstat(p);
      if (!await isSafeAncestorDirectory(p, info)) throw failure("\u5907\u4EFD\u76EE\u5F55\u5305\u542B\u4E0D\u5B89\u5168\u94FE\u63A5", "error.repo.state");
      if (dirname(p) === p) break;
    }
  }
  async function rmWithRetry(target, retries = 8, delay = 40) {
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        await fs.rm(target, { recursive: true, force: true });
        return;
      } catch (caught) {
        const code = caught?.code;
        if (attempt === retries - 1 || code !== "EBUSY" && code !== "EPERM" && code !== "EACCES") throw caught;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  async function copyDirectoryPreservingMeta(srcDir, dstDir) {
    const seen = createPortablePathSet();
    async function walk(currSrc, currDst, relPrefix = "") {
      const entries = await fs.readdir(currSrc, { withFileTypes: true });
      for (const item of entries) {
        if (!isPortableFileSegment(item.name)) {
          throw failure(`\u76EE\u5F55\u5305\u542B\u4E0D\u5B89\u5168\u6216\u4E0D\u53EF\u79FB\u690D\u7684\u8DEF\u5F84\u540D\uFF1A${item.name}`, "error.repo.invalid");
        }
        const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
        safePath(rel);
        if (!seen.add(rel)) {
          throw failure(`\u76EE\u5F55\u5305\u542B\u5927\u5C0F\u5199\u6216\u89C4\u8303\u5316\u91CD\u590D\u8DEF\u5F84\uFF1A${rel}`, "error.repo.invalid");
        }
        const fullSrc = join(currSrc, item.name);
        const fullDst = join(currDst, item.name);
        const info = await fs.lstat(fullSrc);
        if (info.isSymbolicLink()) {
          throw failure(`\u76EE\u5F55\u5305\u542B\u7B26\u53F7\u94FE\u63A5\uFF0C\u5DF2\u62D2\u7EDD\uFF1A${rel}`, "error.repo.invalid");
        }
        if (info.isDirectory()) {
          await fs.mkdir(fullDst, { recursive: true });
          await walk(fullSrc, fullDst, rel);
          if (process.platform !== "win32") {
            const dirMode = info.mode & 511 | 448;
            await fs.chmod(fullDst, dirMode).catch(() => void 0);
          }
        } else if (info.isFile()) {
          const bytes = await fs.readFile(fullSrc);
          await fs.writeFile(fullDst, bytes, { flag: "wx" });
          if (process.platform !== "win32") {
            const fileMode = info.mode & 511;
            if (fileMode) await fs.chmod(fullDst, fileMode).catch(() => void 0);
          }
        } else {
          throw failure(`\u76EE\u5F55\u5305\u542B\u975E\u5E38\u89C4\u6587\u4EF6\uFF1A${rel}`, "error.repo.invalid");
        }
      }
    }
    await walk(srcDir, dstDir);
  }
  async function moveDirectoryAcrossDevices(src, dst) {
    try {
      await renameWithRetry(src, dst);
      return;
    } catch (caught) {
      if (!isExpectedOperationError(caught) || caught.code !== "EXDEV") throw caught;
    }
    const stagedSrc = join(dirname(src), `.dsh-exdev-src-${randomUUID()}`);
    await renameWithRetry(src, stagedSrc);
    const tmpDst = join(dirname(dst), `.dsh-exdev-${randomUUID()}`);
    try {
      const sourceDigest = signature(fileIndex(await readSkillTree(stagedSrc)));
      await fs.mkdir(tmpDst);
      await copyDirectoryPreservingMeta(stagedSrc, tmpDst);
      const copiedDigest = signature(fileIndex(await readSkillTree(tmpDst)));
      if (copiedDigest !== sourceDigest) {
        throw Object.assign(failure("\u8DE8\u78C1\u76D8\u8FC1\u79FB\u6821\u9A8C\u5931\u8D25\uFF0C\u5DF2\u4FDD\u7559\u539F\u76EE\u5F55", "error.repo.state"), { statusCode: 500 });
      }
      await renameWithRetry(tmpDst, dst);
    } catch (copyErr) {
      await rmWithRetry(tmpDst).catch(() => void 0);
      await renameWithRetry(stagedSrc, src).catch(() => void 0);
      throw copyErr;
    }
    await rmWithRetry(stagedSrc).catch(() => void 0);
  }
  async function moveEntryAcrossDevices(src, dst) {
    try {
      await renameWithRetry(src, dst);
      return;
    } catch (caught) {
      if (!isExpectedOperationError(caught) || caught.code !== "EXDEV") throw caught;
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
          const fileMode = info.mode & 511;
          if (fileMode) await fs.chmod(tmpDst, fileMode).catch(() => void 0);
        }
        await renameWithRetry(tmpDst, dst);
      } catch (copyErr) {
        await rmWithRetry(tmpDst).catch(() => void 0);
        await renameWithRetry(stagedSrc, src).catch(() => void 0);
        throw copyErr;
      }
      await rmWithRetry(stagedSrc).catch(() => void 0);
      return;
    }
    throw Object.assign(failure("\u65E0\u6CD5\u8DE8\u78C1\u76D8\u8FC1\u79FB\u975E\u5E38\u89C4\u6761\u76EE", "error.repo.state"), { statusCode: 500 });
  }
  async function removeSupersededBackups(keys, data) {
    const candidates = [...new Set(keys.filter((key) => typeof key === "string" && /^[a-f0-9-]{36}$/.test(key)))];
    if (!candidates.length) return;
    const backupRoot = join(managerHomePath(), "repository-backups");
    const referenced = /* @__PURE__ */ new Set();
    for (const record of data.installs) {
      if (record.backup?.key) referenced.add(record.backup.key);
    }
    for (const pending of data.pendingTrashDeletes || []) {
      for (const record of pending.installs) {
        if (record.backup?.key) referenced.add(record.backup.key);
      }
    }
    for (const key of candidates) {
      if (!referenced.has(key)) {
        await rmWithRetry(join(backupRoot, key)).catch(() => void 0);
      }
    }
  }
  async function projectRepoInstallations(data, repoId, skill) {
    const copies = [];
    const registered = requestIndex().registered;
    const records = data.installs.filter((record) => record.id === repoId && record.path === skill.path && record.name === skill.name && !record.trashId);
    for (const record of records) {
      if ((record.root || "dsh") !== "dsh") continue;
      if (!record.complete) {
        copies.push({
          installedRoot: "dsh",
          ...record.workspace !== void 0 ? { installedWorkspace: record.workspace } : {},
          state: "pending",
          tracked: false,
          updateAvailable: false,
          canRollback: false,
          canUninstall: false
        });
        continue;
      }
      try {
        const root = await resolveInstallRoot(record, registered, await indexedFor(record));
        const targetDir = join(root.path, record.name);
        try {
          await fs.lstat(targetDir);
        } catch (caught) {
          if (isExpectedOperationError(caught) && caught.code === "ENOENT") continue;
          throw caught;
        }
        const localFiles = fileIndex(await readSkillTree(targetDir));
        const localUnmodified = signature(localFiles) === signature(record.files);
        const updateAvailable = !!skill.files?.length && signature(record.files) !== signature(skill.files);
        copies.push({
          installedRoot: "dsh",
          ...record.workspace !== void 0 ? { installedWorkspace: record.workspace } : {},
          state: !localUnmodified ? "modified" : updateAvailable ? "update" : "installed",
          tracked: true,
          updateAvailable,
          canRollback: !!record.backup,
          canUninstall: true
        });
      } catch (caught) {
        if (!isExpectedOperationError(caught)) throw caught;
        copies.push({
          installedRoot: "dsh",
          ...record.workspace !== void 0 ? { installedWorkspace: record.workspace } : {},
          state: "unavailable",
          tracked: false,
          updateAvailable: false,
          canRollback: false,
          canUninstall: false
        });
      }
    }
    return copies;
  }
  async function prepareRepositoryUpdate(input, data) {
    const record = await selectInstallCopy(data.installs, input, "\u6CA1\u6709\u53EF\u8FFD\u6EAF\u7684\u5B89\u88C5\u8BB0\u5F55\uFF0C\u4E0D\u80FD\u66F4\u65B0\u6216\u56DE\u9000");
    const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
    const target = join(root.path, record.name);
    const current = fileIndex(await readSkillTree(target));
    let backupEntries;
    let next;
    let commit;
    let repo;
    let skill;
    if (input.rollback === true) {
      const backup = record.backup;
      if (!backup || !/^[a-f0-9-]{36}$/.test(backup.key || "") || backup.record?.name !== record.name || backup.record?.id !== input.id || backup.record?.path !== input.path || (backup.record.root || "dsh") !== (record.root || "dsh") || (backup.record.workspace ?? "") !== (record.workspace ?? "") || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(backup.record?.commit || "") || !Array.isArray(backup.record?.files)) {
        throw failure("\u6CA1\u6709\u6709\u6548\u7684\u4E0A\u4E00\u7248\u5907\u4EFD", "error.repo.invalid");
      }
      backupEntries = await readSkillTree(join(managerHomePath(), "repository-backups", backup.key));
      next = fileIndex(backupEntries);
      if (signature(next) !== backup.fingerprint) throw failure("\u5907\u4EFD\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u62D2\u7EDD\u56DE\u9000", "error.repo.invalid");
      commit = backup.record.commit;
    } else {
      repo = repositoryOf(data, input.id);
      skill = repo.skills.find((item) => item.path === input.path);
      if (repo.error || !skill?.valid || skill.name !== record.name || !skill.files?.length) {
        throw failure("\u8BF7\u5148\u6210\u529F\u5237\u65B0\u4ED3\u5E93\uFF1B\u6280\u80FD\u6539\u540D\u3001\u65E0\u6548\u6216\u5DF2\u79FB\u9664\u65F6\u4E0D\u80FD\u76F4\u63A5\u66FF\u6362", "error.repo.invalid");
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
  async function restoreCatalogTrash(id, options) {
    const metadata = (await listTrash()).find((item) => item.id === id);
    const data = await read();
    const records = catalogRecords(data).filter((record) => record.trashId === id && metadata?.catalog?.includes(record.id));
    if (!records.length) return restoreSkillTrash(id, log, options);
    for (const record of records) {
      if (metadata.name !== record.name || (record.workspace ? metadata.root?.projectRoot !== record.workspace || metadata.root.scope !== "project" : metadata.root?.scope !== "user" && metadata.root?.scope !== "preset" || metadata.root.key !== record.root)) throw failure("\u56DE\u6536\u7AD9\u6765\u6E90\u4E0E\u76EE\u5F55\u8EAB\u4EFD\u4E0D\u4E00\u81F4");
      if (!validSkillEntries(metadata.entries, record.name)) throw failure("\u56DE\u6536\u8D44\u6E90\u5F62\u6001\u65E0\u6548");
      record.restoreFingerprint = (await readSkillManifest(join(trashRootPath(), id), record.name)).fingerprint;
      record.trashEntries = metadata.entries;
    }
    await write(data);
    const result = await restoreSkillTrash(id, log, { ...options, repositoryRestore: true });
    if ("ok" in result && result.ok === false) {
      if (result.code === "error.repo.installState") return result;
      for (const record of records) delete record.restoreFingerprint;
      await write(data);
      return result;
    }
    for (const record of records) {
      delete record.trashId;
      delete record.restoreFingerprint;
      delete record.uninstallFingerprint;
      delete record.trashEntries;
    }
    try {
      await write(data);
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      throw failure("\u6280\u80FD\u5DF2\u6062\u590D\uFF0C\u76EE\u5F55\u8EAB\u4EFD\u7B49\u5F85\u6821\u9A8C\uFF1B\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u65B0\u6253\u5F00\u53D1\u73B0\u9875", "error.repo.installState");
    }
    await fs.rm(join(trashRootPath(), `.restored-${id}`), { recursive: true, force: true });
    return result;
  }
  async function installProjections() {
    const data = await read();
    const sources2 = /* @__PURE__ */ Object.create(null);
    const versions = /* @__PURE__ */ Object.create(null);
    const trashMetadata = /* @__PURE__ */ Object.create(null);
    for (const record of catalogRecords(data)) {
      if (!record.trashId || trashMetadata[record.trashId]) continue;
      trashMetadata[record.trashId] = { originType: "enterprise", ...record.installedVersion ? { skillVersion: record.installedVersion } : {} };
    }
    for (const record of data.installs) {
      if (!record.trashId) continue;
      const repo = data.repositories.find((r) => r.id === record.id) || record.source;
      trashMetadata[record.trashId] = { originType: "git", originLabel: repo?.owner && repo?.name ? `${repo.owner}/${repo.name}` : record.id, ...record.commit ? { skillVersion: record.commit.slice(0, 7) } : {} };
    }
    let index;
    const rootOf = async (record) => {
      index ??= createWorkspaceIndex(registeredWorkspaces?.(), { onBuild: onWorkspaceIndexBuild });
      return recordInstallRoot(record, index.registered, record.workspace === void 0 ? void 0 : await index.load(), await fetchPresetRoots());
    };
    for (const record of data.installs.filter((i) => i.complete && !i.trashId)) {
      const source = record.source || data.repositories.find((r) => r.id === record.id);
      if (!source) continue;
      try {
        const parsed = parseStoredRepoSource({ url: source.url || `${source.owner}/${source.name}`, ref: source.ref, subdirectory: source.subdirectory });
        const realRoot = await fs.realpath((await rootOf(record)).path);
        sources2[installationSourceKey(realRoot, record.name)] = { ...parsed, id: record.id, path: record.path, commit: record.commit, root: record.root || "dsh", ...record.workspace ? { workspace: record.workspace } : {} };
      } catch (error) {
        if (!isExpectedOperationError(error)) throw error;
      }
    }
    for (const record of catalogRecords(data).filter((item) => item.complete === true && !item.trashId && item.installedVersion && item.root)) {
      try {
        const realRoot = await fs.realpath((await rootOf(record)).path);
        versions[installationSourceKey(realRoot, record.name)] = record.installedVersion;
      } catch (error) {
        if (!isExpectedOperationError(error)) throw error;
      }
    }
    return { sources: sources2, versions, trashMetadata };
  }
  async function buildTrashDisplayMeta(data, root, name, fingerprint, catalogs, installs) {
    let diskDigest;
    try {
      diskDigest = signature(fileIndex(await readSkillTree(join(root.path, name))));
    } catch (caught) {
      if (!isExpectedOperationError(caught)) throw caught;
      diskDigest = void 0;
    }
    if (installs.length > 0) {
      const rec = installs[0];
      const repo = data.repositories.find((r) => r.id === rec.id) || rec.source;
      const originLabel = repo?.owner && repo?.name ? `${repo.owner}/${repo.name}` : rec.id;
      const localModified = diskDigest !== void 0 && rec.files?.length ? diskDigest !== signature(rec.files) : false;
      return {
        fingerprint,
        originType: "git",
        originLabel,
        ...rec.commit ? { skillVersion: rec.commit.slice(0, 7) } : {},
        localModified
      };
    }
    if (catalogs.length > 0) {
      const rec = catalogs[0];
      const localModified = diskDigest !== void 0 && rec.files?.length ? diskDigest !== signature(rec.files) : false;
      return {
        fingerprint,
        originType: "enterprise",
        ...rec.installedVersion ? { skillVersion: rec.installedVersion } : {},
        localModified
      };
    }
    return { fingerprint };
  }
  async function findMergeableTrashEntry(data, root, name, fingerprint, catalogs, installs) {
    const location = trashLocationKey(root);
    const expectedCatalogIds = [...catalogs.map((item) => item.id)].sort();
    const expectedRepo = installs[0] ? { id: installs[0].id, path: installs[0].path } : null;
    const existingItems = await listTrash();
    for (const item of existingItems) {
      if (item.name !== name || trashLocationKey(item.root) !== location) continue;
      if (item.fingerprint && item.fingerprint !== fingerprint) continue;
      const itemCatalogIds = [...item.catalog || []].sort();
      if (itemCatalogIds.length !== expectedCatalogIds.length || itemCatalogIds.some((id, index) => id !== expectedCatalogIds[index])) continue;
      if ((item.repository?.id ?? null) !== (expectedRepo?.id ?? null) || (item.repository?.path ?? null) !== (expectedRepo?.path ?? null)) continue;
      const hasMatchingCatalog = catalogs.every(
        (rec) => catalogRecords(data).some(
          (existing) => existing.trashId === item.id && existing.id === rec.id && existing.seriesId === rec.seriesId && existing.installedVersion === rec.installedVersion && existing.namespaceId === rec.namespaceId
        )
      );
      if (!hasMatchingCatalog) continue;
      const hasMatchingInstall = installs.every(
        (rec) => data.installs.some(
          (existing) => existing.trashId === item.id && existing.id === rec.id && existing.path === rec.path && existing.commit === rec.commit
        )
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
      const origins = /* @__PURE__ */ new Map();
      for (const item of data.installs) {
        if (item.complete && !item.trashId) origins.set(locationKey({ ...item, root: item.root ?? "dsh" }), "git");
      }
      for (const item of catalogRecords(data)) {
        if (item.root && item.complete && !item.trashId) origins.set(locationKey(item), "nacos");
      }
      return (root, name) => origins.get(locationKey({
        root: root.projectRoot ? "dsh" : root.key,
        workspace: root.projectRoot,
        name
      }));
    },
    prepareTrashInspection: (root, name) => serialize(async () => {
      if (!root) return void 0;
      const dataBefore = await read();
      const beforeCatalog = catalogCopies(dataBefore, root, name);
      const beforeInstalls = installCopies(dataBefore, root, name);
      if (!beforeCatalog.length && !beforeInstalls.length) return void 0;
      const fingerprint = (await readSkillManifest(root.path, name)).fingerprint;
      return () => serialize(async () => {
        const data = await read();
        const currentCatalog = beforeCatalog.map((item) => catalogRecords(data).find((record) => record.id === item.id && locationKey(record) === locationKey(item)));
        const currentInstalls = beforeInstalls.map((item) => data.installs.find((record) => record.id === item.id && record.path === item.path && locationKey({ root: record.root || "dsh", workspace: record.workspace, name: record.name }) === locationKey({ root: item.root || "dsh", workspace: item.workspace, name: item.name })));
        if (currentCatalog.some((record) => !record || record.trashId || !record.complete) || currentInstalls.some((record) => !record || record.trashId || !record.complete)) return void 0;
        const probe = currentCatalog[0] ?? currentInstalls[0];
        const checked = await resolveInstallRoot(probe, requestIndex().registered, await indexedFor(probe));
        if ((await readSkillManifest(checked.path, name)).fingerprint !== fingerprint) return void 0;
        return { state: "rejected", code: "error.trash.notMoved", error: "\u6280\u80FD\u672A\u79FB\u5165\u56DE\u6536\u7AD9\uFF0C\u8BF7\u91CD\u8BD5" };
      }, false, false);
    }, false, false),
    prepareRepositoryReplaceInspection: (input) => serialize(async () => {
      const dataBefore = await read();
      const planBefore = await prepareRepositoryUpdate({ ...input, rollback: input.rollback === true }, dataBefore).catch((error) => {
        if (isExpectedOperationError(error)) return void 0;
        throw error;
      });
      if (!planBefore) return void 0;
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
        workspace: planBefore.record.workspace
      };
      return () => serialize(async () => {
        const data = await read();
        const current = data.installs.find(
          (item) => item.id === recordIdentity.id && item.path === recordIdentity.path && !item.trashId && locationKey({ root: item.root || "dsh", workspace: item.workspace, name: item.name }) === locationKey(recordIdentity)
        );
        if (!current || !current.complete) return void 0;
        const root = await resolveInstallRoot(current, requestIndex().registered, await indexedFor(current));
        const diskDigest = signature(fileIndex(await readSkillTree(join(root.path, current.name))));
        if (current.commit === expectedCommit && current.backup?.key && current.backup.key !== beforeBackupKey && diskDigest === expectedDigest) {
          return { state: "succeeded", result: { name: current.name, commit: expectedCommit } };
        }
        if (current.commit === beforeCommit && current.backup?.key === beforeBackupKey && diskDigest === beforeDigest) {
          return { state: "rejected", code: "error.repo.state", error: "\u66F4\u65B0\u6216\u56DE\u9000\u672A\u63D0\u4EA4\uFF0C\u8BF7\u91CD\u8BD5" };
        }
        return void 0;
      }, false, false);
    }, false, false),
    prepareRepositoryRemoveInspection: (id) => serialize(async () => {
      if (!id) return void 0;
      const dataBefore = await read();
      if (!dataBefore.repositories.some((item) => item.id === id)) return void 0;
      return () => serialize(async () => {
        const current = await read();
        if (!current.repositories.some((item) => item.id === id)) {
          return { state: "succeeded", result: { id } };
        }
        return { state: "rejected", code: "error.repo.state", error: "\u4ED3\u5E93\u5C1A\u672A\u79FB\u9664\uFF0C\u8BF7\u91CD\u8BD5" };
      }, false, false);
    }, false, false),
    prepareClearPendingInspection: (input) => serialize(async () => {
      const location = await dshTargetLocation(input, true).catch((error) => {
        if (isExpectedOperationError(error)) return void 0;
        throw error;
      });
      if (!location) return void 0;
      const skillPath = safePath(input.path, true);
      const dataBefore = await read();
      const pendingBefore = dataBefore.installs.find(
        (record) => !record.trashId && !record.complete && record.id === input.id && record.path === skillPath && (record.root || "dsh") === location.root && record.workspace === location.workspace
      );
      if (!pendingBefore) return void 0;
      const beforeName = pendingBefore.name;
      return () => serialize(async () => {
        const current = await read();
        const stillPending = current.installs.some(
          (record) => !record.trashId && !record.complete && record.id === input.id && record.path === skillPath && (record.root || "dsh") === location.root && record.workspace === location.workspace
        );
        if (stillPending) {
          return { state: "rejected", code: "error.repo.state", error: "\u5F85\u786E\u8BA4\u8BB0\u5F55\u5C1A\u672A\u6E05\u9664\uFF0C\u8BF7\u91CD\u8BD5" };
        }
        const recovered = current.installs.find(
          (record) => !record.trashId && record.complete && record.id === input.id && record.path === skillPath && (record.root || "dsh") === location.root && record.workspace === location.workspace
        );
        if (recovered) {
          return { state: "succeeded", result: { cleared: false, recovered: true, name: recovered.name } };
        }
        return { state: "succeeded", result: { cleared: true, name: beforeName } };
      }, false, false);
    }, false, false),
    prepareRepositoryUninstallInspection: (input) => serialize(async () => {
      const dataBefore = await read();
      const recordBefore = await selectInstallCopy(dataBefore.installs, input, "\u6CA1\u6709\u53EF\u8FFD\u6EAF\u7684\u5B89\u88C5\u8BB0\u5F55\uFF0C\u4E0D\u80FD\u5378\u8F7D").catch((error) => {
        if (isExpectedOperationError(error)) return void 0;
        throw error;
      });
      if (!recordBefore) return void 0;
      const root = await resolveInstallRoot(recordBefore, requestIndex().registered, await indexedFor(recordBefore)).catch((error) => {
        if (isExpectedOperationError(error)) return void 0;
        throw error;
      });
      if (!root) return void 0;
      const fingerprint = (await readSkillManifest(root.path, recordBefore.name)).fingerprint;
      return () => serialize(async () => {
        const data = await read();
        const current = data.installs.find((item) => item.id === recordBefore.id && item.path === recordBefore.path && locationKey({ root: item.root || "dsh", workspace: item.workspace, name: item.name }) === locationKey({ root: recordBefore.root || "dsh", workspace: recordBefore.workspace, name: recordBefore.name }));
        if (!current || current.trashId || !current.complete) return void 0;
        const checked = await resolveInstallRoot(current, requestIndex().registered, await indexedFor(current));
        if ((await readSkillManifest(checked.path, current.name)).fingerprint !== fingerprint) return void 0;
        return { state: "rejected", code: "error.trash.notMoved", error: "\u6280\u80FD\u672A\u79FB\u5165\u56DE\u6536\u7AD9\uFF0C\u8BF7\u91CD\u8BD5" };
      }, false, false);
    }, false, false),
    prepareDeleteInspection: (id) => serialize(async () => {
      const metadata = (await listTrash()).find((item) => item.id === id);
      if (!metadata) return void 0;
      const data = await read();
      const tracked = [...data.installs, ...catalogRecords(data)].filter((record) => record.trashId === id);
      if (!tracked.length) return void 0;
      return () => serialize(async () => {
        const current = await read();
        if (!await absentTrashPath(join(trashRootPath(), id)) || !await absentTrashPath(join(trashRootPath(), `.stage-${id}`)) || !await absentTrashPath(join(trashRootPath(), `.restored-${id}`))) return void 0;
        if (current.pendingTrashDeletes?.some((item) => item.id === id) || [...current.installs, ...catalogRecords(current)].some((record) => record.trashId === id)) return void 0;
        return { state: "succeeded", result: { id, name: metadata.name } };
      }, false, false);
    }, false, false),
    prepareRestoreInspection: (id) => serialize(async () => {
      const metadata = (await listTrash()).find((item) => item.id === id);
      if (!metadata || !validSkillEntries(metadata.entries, metadata.name) || !metadata.repository && !metadata.catalog?.length) return void 0;
      const data = await read();
      const installs = data.installs.filter((record) => record.trashId === id && record.id === metadata.repository?.id && record.path === metadata.repository.path);
      const catalogs = catalogRecords(data).filter((record) => record.trashId === id && metadata.catalog?.includes(record.id));
      if (!installs.length && !catalogs.length) return void 0;
      const fingerprint = (await readSkillManifest(join(trashRootPath(), id), metadata.name)).fingerprint;
      return () => serialize(async () => {
        const current = await read();
        if (!await absentTrashPath(join(trashRootPath(), id))) return void 0;
        for (const before of installs) {
          const record = current.installs.find((item) => item.id === before.id && item.path === before.path && item.commit === before.commit && locationKey(item) === locationKey(before));
          if (!record?.complete || record.trashId || record.restoreFingerprint || record.uninstallFingerprint || (await readSkillManifest((await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record))).path, record.name)).fingerprint !== fingerprint) return void 0;
        }
        for (const before of catalogs) {
          const record = catalogRecords(current).find((item) => item.id === before.id && locationKey(item) === locationKey(before));
          if (record?.complete !== true || record.trashId || record.restoreFingerprint || (await readSkillManifest((await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record))).path, record.name)).fingerprint !== fingerprint) return void 0;
        }
        return { state: "succeeded", result: { id, name: metadata.name, root: metadata.root } };
      }, false, false);
    }, false, false),
    catalogInstallations: (items) => serialize(async () => {
      const data = await read();
      const result = /* @__PURE__ */ Object.create(null);
      const records = catalogRecords(data).filter((record) => record.root === "dsh" && !record.trashId);
      const targets = items.map(
        (item) => typeof item === "string" ? { key: item, id: item } : { key: item.id, id: item.id, seriesId: item.seriesId, name: item.name, version: item.version }
      );
      const workspaceKey = (workspace) => workspace === void 0 ? "" : targetIdentity(workspace);
      for (const target of targets) {
        const seenLocations = /* @__PURE__ */ new Set();
        const pushEntry = (record, entry) => {
          seenLocations.add(workspaceKey(record.workspace));
          (result[target.key] ||= []).push(entry);
        };
        const projectRecord = async (record, mode) => {
          if (seenLocations.has(workspaceKey(record.workspace))) return;
          if (record.complete !== true || record.pendingUpgrade) {
            pushEntry(record, {
              ...record.workspace === void 0 ? {} : { workspace: record.workspace },
              state: "pending"
            });
            return;
          }
          if (!record.files?.length) return;
          try {
            const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
            const path = join(root.path, record.name);
            try {
              await fs.lstat(path);
            } catch (error) {
              if (isExpectedOperationError(error) && error.code === "ENOENT") return;
              throw error;
            }
            const files = fileIndex(await readSkillTree(path));
            const localModified = signature(files) !== signature(record.files);
            if (mode === "exact") {
              pushEntry(record, {
                ...record.workspace === void 0 ? {} : { workspace: record.workspace },
                state: localModified ? "modified" : "downloaded"
              });
            } else if (mode === "series") {
              if (target.version && record.installedVersion !== target.version) {
                pushEntry(record, {
                  ...record.workspace === void 0 ? {} : { workspace: record.workspace },
                  state: localModified ? "modified" : "update",
                  updateAvailable: { ...record.installedVersion ? { from: record.installedVersion } : {}, to: target.version, localModified }
                });
              }
            } else {
              pushEntry(record, {
                ...record.workspace === void 0 ? {} : { workspace: record.workspace },
                state: "legacy",
                versionUnknown: true
              });
            }
          } catch (error) {
            if (!isExpectedOperationError(error)) throw error;
            pushEntry(record, {
              ...record.workspace === void 0 ? {} : { workspace: record.workspace },
              state: "unavailable"
            });
          }
        };
        for (const record of records) {
          if (record.id === target.id) await projectRecord(record, "exact");
        }
        if (target.seriesId) {
          for (const record of records) {
            if (record.id !== target.id && record.seriesId === target.seriesId) await projectRecord(record, "series");
          }
        }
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
    catalogReceipt: (id, target = {}) => serialize(async () => {
      const location = await catalogLocation(target, true);
      const data = await read();
      const record = catalogRecords(data).find((record2) => record2.id === id && record2.root === location.root && (location.workspace !== void 0 ? record2.workspace !== void 0 && targetIdentity(record2.workspace) === targetIdentity(location.workspace) : record2.workspace === void 0) && record2.complete === true && !record2.trashId && !record2.pendingUpgrade);
      if (!record?.files?.length || !await catalogMatches(record, signature(record.files))) return void 0;
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      return { name: record.name, root: root.path };
    }, false, false),
    /** 升级请求的只读核对：已提交给出回执；升级意图已清理、同位置仍是另一版本且磁盘与原记录或升级前本地快照摘要一致，说明升级没有发生，给出明确拒绝，请求不再挡住重试；其余保持待确认。不执行恢复。 */
    catalogUpgradeOutcome: (id, target) => serialize(async () => {
      const location = await catalogLocation(target, true);
      const data = await read();
      const hits = catalogRecords(data).filter((record2) => !record2.trashId && record2.root === location.root && record2.seriesId === target.seriesId && (location.workspace !== void 0 ? record2.workspace !== void 0 && targetIdentity(record2.workspace) === targetIdentity(location.workspace) : record2.workspace === void 0));
      const record = hits.length === 1 ? hits[0] : void 0;
      if (record?.files?.length && record.complete === true && !record.pendingUpgrade) {
        if (record.id === id) {
          if (await catalogMatches(record, signature(record.files))) {
            const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
            return { name: record.name, root: root.path };
          }
        } else {
          const originalIntact = await catalogMatches(record, signature(record.files)) || typeof target.expectedOriginalDigest === "string" && await catalogMatches(record, target.expectedOriginalDigest);
          if (originalIntact) return { rejected: { code: "error.repo.state", error: "\u5347\u7EA7\u672A\u5B8C\u6210\uFF0C\u5DF2\u4FDD\u7559\u539F\u7248\u672C" } };
        }
      }
      return void 0;
    }, false, false),
    prepareCatalogUpgradePreview: (input) => serialize(async () => {
      if (input.root !== void 0 && input.root !== "dsh") {
        throw Object.assign(failure("\u4F01\u4E1A\u6280\u80FD\u53EA\u80FD\u5347\u7EA7 DSH \u5168\u5C40\u6216\u5DF2\u767B\u8BB0\u9879\u76EE\u526F\u672C", "error.nacos.query"), { statusCode: 400 });
      }
      const location = await catalogLocation({ root: "dsh", ...input.workspace === void 0 ? {} : { workspace: input.workspace } }, true);
      const data = await read();
      const record = selectCatalogSeriesCopy(catalogRecords(data), input.seriesId, input.name, location);
      if (record.name !== input.name) {
        throw Object.assign(failure("\u4F01\u4E1A\u6280\u80FD\u540D\u79F0\u4E0E\u5DF2\u5B89\u88C5\u8BB0\u5F55\u4E0D\u4E00\u81F4\uFF0C\u62D2\u7EDD\u5347\u7EA7", "error.nacos.query"), { statusCode: 400 });
      }
      if (record.id === input.targetId || record.installedVersion && record.installedVersion === input.targetVersion) {
        throw Object.assign(failure("\u5F53\u524D\u4F4D\u7F6E\u5DF2\u662F\u8BE5\u7248\u672C\uFF0C\u65E0\u9700\u5347\u7EA7", "error.repo.conflict"), { statusCode: 409 });
      }
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      const targetDir = join(root.path, record.name);
      const localTree = await readSkillTree(targetDir);
      const currentFiles = fileIndex(localTree);
      const localModified = signature(currentFiles) !== signature(record.files);
      const currentlyEnabled = await isCatalogSkillEnabled(root, record.name);
      return {
        name: record.name,
        fromId: record.id,
        fromVersion: record.installedVersion ?? null,
        namespaceId: record.namespaceId,
        root: "dsh",
        workspace: record.workspace,
        currentFiles,
        localSkillMd: localTree["SKILL.md"],
        localModified,
        currentlyEnabled
      };
    }),
    preflightCatalogUpgrade: (input) => serialize(async () => {
      if (input.root !== void 0 && input.root !== "dsh") {
        throw Object.assign(failure("\u4F01\u4E1A\u6280\u80FD\u53EA\u80FD\u5347\u7EA7 DSH \u5168\u5C40\u6216\u5DF2\u767B\u8BB0\u9879\u76EE\u526F\u672C", "error.nacos.query"), { statusCode: 400 });
      }
      const location = await catalogLocation({ root: "dsh", ...input.workspace === void 0 ? {} : { workspace: input.workspace } }, true);
      const data = await read();
      const record = selectCatalogSeriesCopy(catalogRecords(data), input.seriesId, input.name, location);
      if (record.name !== input.name) {
        throw Object.assign(failure("\u4F01\u4E1A\u6280\u80FD\u540D\u79F0\u4E0E\u5DF2\u5B89\u88C5\u8BB0\u5F55\u4E0D\u4E00\u81F4\uFF0C\u62D2\u7EDD\u5347\u7EA7", "error.nacos.query"), { statusCode: 400 });
      }
      if (record.id === input.targetId || record.installedVersion && record.installedVersion === input.targetVersion) {
        throw Object.assign(failure("\u5F53\u524D\u4F4D\u7F6E\u5DF2\u662F\u8BE5\u7248\u672C\uFF0C\u65E0\u9700\u5347\u7EA7", "error.repo.conflict"), { statusCode: 409 });
      }
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      const localTree = await readSkillTree(join(root.path, record.name));
      const currentFiles = fileIndex(localTree);
      const currentDigest = signature(currentFiles);
      const localModified = currentDigest !== signature(record.files);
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
          remoteDigest: input.remoteDigest
        });
        if (input.token !== expectedToken) {
          throw Object.assign(failure("\u672C\u5730\u6587\u4EF6\u6216\u8FDC\u7AEF\u7248\u672C\u5728\u9884\u89C8\u540E\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u53D8\u66F4\u540E\u518D\u5347\u7EA7", "error.nacos.stalePreview"), { statusCode: 409 });
        }
      }
      if (localModified && input.confirmOverwriteModified !== true) {
        throw Object.assign(failure("\u68C0\u6D4B\u5230\u672C\u5730\u6587\u4EF6\u5DF2\u88AB\u4FEE\u6539\uFF0C\u8BF7\u786E\u8BA4\u8986\u76D6\u672C\u5730\u4FEE\u6539\u540E\u518D\u5347\u7EA7", "error.nacos.localModified"), { statusCode: 409 });
      }
      return { fromVersion: record.installedVersion ?? null, workspace: record.workspace, localModified, currentDigest };
    }),
    upgradeCatalog: (input) => serialize(async () => {
      if (input.signal?.aborted) throw Object.assign(new Error("\u5347\u7EA7\u5DF2\u53D6\u6D88"), { code: "error.nacos.cancelled", statusCode: 499 });
      if (input.root !== void 0 && input.root !== "dsh") {
        throw Object.assign(failure("\u4F01\u4E1A\u6280\u80FD\u53EA\u80FD\u5347\u7EA7 DSH \u5168\u5C40\u6216\u5DF2\u767B\u8BB0\u9879\u76EE\u526F\u672C", "error.nacos.query"), { statusCode: 400 });
      }
      if (isEnterpriseSkillName(input.name)) {
        const reserved = reservedSkillError(input.name);
        throw Object.assign(failure(reserved.error, reserved.code, reserved.params), { statusCode: 400 });
      }
      const location = await catalogLocation({ root: "dsh", ...input.workspace === void 0 ? {} : { workspace: input.workspace } }, true);
      const data = await read();
      const record = selectCatalogSeriesCopy(catalogRecords(data), input.seriesId, input.name, location);
      if (record.name !== input.name) {
        throw Object.assign(failure("\u4F01\u4E1A\u6280\u80FD\u540D\u79F0\u4E0E\u5DF2\u5B89\u88C5\u8BB0\u5F55\u4E0D\u4E00\u81F4\uFF0C\u62D2\u7EDD\u5347\u7EA7", "error.nacos.query"), { statusCode: 400 });
      }
      if (record.id === input.id || record.installedVersion && record.installedVersion === input.installedVersion) {
        throw Object.assign(failure("\u5F53\u524D\u4F4D\u7F6E\u5DF2\u662F\u8BE5\u7248\u672C\uFF0C\u65E0\u9700\u5347\u7EA7", "error.repo.conflict"), { statusCode: 409 });
      }
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      const targetDir = join(root.path, record.name);
      const currentTree = await readSkillTree(targetDir);
      const currentFiles = fileIndex(currentTree);
      const currentDigest = signature(currentFiles);
      const localModified = currentDigest !== signature(record.files);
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
        remoteDigest: input.remoteDigest
      });
      if (typeof input.token !== "string" || input.token !== expectedToken) {
        throw Object.assign(failure("\u672C\u5730\u6587\u4EF6\u6216\u8FDC\u7AEF\u7248\u672C\u5728\u9884\u89C8\u540E\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u53D8\u66F4\u540E\u518D\u5347\u7EA7", "error.nacos.stalePreview"), { statusCode: 409 });
      }
      if (localModified && input.confirmOverwriteModified !== true) {
        throw Object.assign(failure("\u68C0\u6D4B\u5230\u672C\u5730\u6587\u4EF6\u5DF2\u88AB\u4FEE\u6539\uFF0C\u8BF7\u786E\u8BA4\u8986\u76D6\u672C\u5730\u4FEE\u6539\u540E\u518D\u5347\u7EA7", "error.nacos.localModified"), { statusCode: 409 });
      }
      const nextFiles = fileIndex(input.files);
      if (!nextFiles.some((entry) => entry.path === "SKILL.md")) {
        throw Object.assign(failure("\u6280\u80FD\u5305\u7F3A\u5C11 SKILL.md", "error.nacos.package"), { statusCode: 400 });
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
      const previousRecord = { ...record };
      try {
        const seen = createPortablePathSet();
        for (const [relPath, bytes] of Object.entries(input.files)) {
          safePath(relPath);
          if (relPath.split("/").some((segment) => !isPortableFileSegment(segment)) || !seen.add(relPath)) {
            throw Object.assign(failure("\u6280\u80FD\u5305\u5305\u542B\u4E0D\u5B89\u5168\u6216\u91CD\u590D\u8DEF\u5F84", "error.nacos.package"), { statusCode: 400 });
          }
          const destFile = join(stageDir, ...relPath.split("/"));
          await fs.mkdir(dirname(destFile), { recursive: true });
          await fs.writeFile(destFile, bytes, { flag: "wx" });
        }
        if (signature(fileIndex(await readSkillTree(stageDir))) !== signature(nextFiles)) {
          throw Object.assign(failure("\u6682\u5B58\u76EE\u5F55\u6821\u9A8C\u5931\u8D25\uFF0C\u672A\u4FEE\u6539\u672C\u5730\u6280\u80FD", "error.repo.state"), { statusCode: 500 });
        }
        if (input.signal?.aborted) throw Object.assign(new Error("\u5347\u7EA7\u5DF2\u53D6\u6D88"), { code: "error.nacos.cancelled", statusCode: 499 });
        await resolveInstallRoot(record, requestIndex().registered);
        if (signature(fileIndex(await readSkillTree(targetDir))) !== currentDigest) {
          throw Object.assign(failure("\u672C\u5730\u6587\u4EF6\u5728\u5347\u7EA7\u524D\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u67E5\u770B\u53D8\u66F4\u540E\u518D\u5347\u7EA7", "error.nacos.stalePreview"), { statusCode: 409 });
        }
        record.pendingUpgrade = {
          id: input.id,
          seriesId: input.seriesId,
          installedVersion: input.installedVersion,
          namespaceId: input.namespaceId,
          files: nextFiles,
          previousDiskFingerprint: currentDigest,
          keepEnabled: finalKeepEnabled
        };
        try {
          await write(data);
          intentWritten = true;
        } catch (caught) {
          if (!isExpectedOperationError(caught)) throw caught;
          if (caught.code === "error.repo.capacity") throw caught;
          let persisted;
          try {
            persisted = await read();
          } catch (verificationError) {
            if (!isExpectedOperationError(verificationError)) throw verificationError;
          }
          if (persisted && !catalogRecords(persisted).some((item) => item.id === record.id && locationKey(item) === locationKey(record) && item.pendingUpgrade)) {
            delete record.pendingUpgrade;
            throw Object.assign(failure("\u5347\u7EA7\u610F\u56FE\u672A\u5199\u5165\uFF0C\u539F\u6280\u80FD\u6587\u4EF6\u672A\u4FEE\u6539\uFF1B\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5", "error.repo.state"), { statusCode: 500 });
          }
          throw Object.assign(failure("\u5347\u7EA7\u610F\u56FE\u5199\u5165\u72B6\u6001\u5F85\u786E\u8BA4\uFF0C\u672A\u4FEE\u6539\u6280\u80FD\u6587\u4EF6", "error.repo.installState"), { statusCode: 500 });
        }
        if (wasEnabled && !finalKeepEnabled && root.toggleable !== false && root.kind !== "preset") {
          const disableRes = await setSkillEnabled(root, record.name, false, log);
          if (disableRes && "ok" in disableRes && disableRes.ok === false) {
            throw Object.assign(failure(disableRes.error, disableRes.code || "error.state.write"), { statusCode: 500 });
          }
          disabledBeforeSwap = true;
        }
        await moveDirectoryAcrossDevices(targetDir, backupDir);
        movedOld = true;
        await moveDirectoryAcrossDevices(stageDir, targetDir);
        movedNew = true;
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
          try {
            await moveDirectoryAcrossDevices(targetDir, stageDir);
            movedNew = false;
            await moveDirectoryAcrossDevices(backupDir, targetDir);
            movedOld = false;
            restoreCatalogRecord(record, previousRecord);
            delete record.pendingUpgrade;
            let cleared = false;
            try {
              await write(data);
              cleared = true;
            } catch (cleanupErr) {
              if (!isExpectedOperationError(cleanupErr)) throw cleanupErr;
            }
            if (cleared) intentWritten = false;
            if (disabledBeforeSwap) {
              await setSkillEnabled(root, record.name, true, log).catch(() => void 0);
              disabledBeforeSwap = false;
            }
          } catch (rollbackErr) {
            if (!isExpectedOperationError(rollbackErr)) throw rollbackErr;
            keepBackup = true;
            recoveryFailed = true;
            throw Object.assign(failure("\u6280\u80FD\u6587\u4EF6\u5DF2\u66FF\u6362\u4F46\u72B6\u6001\u672A\u786E\u8BA4\uFF0C\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u5237\u65B0\u6216\u6838\u5BF9\u5347\u7EA7\u7ED3\u679C", "error.repo.installState"), { statusCode: 500 });
          }
          throw Object.assign(failure("\u5347\u7EA7\u72B6\u6001\u5199\u5165\u5931\u8D25\uFF0C\u5DF2\u81EA\u52A8\u56DE\u6EDA\u81F3\u539F\u7248\u672C", "error.repo.state"), { statusCode: 500 });
        }
        await rmWithRetry(backupDir).catch(() => void 0);
        return {
          name: record.name,
          root: root.path,
          fromVersion,
          toVersion: input.installedVersion,
          enabled: finalKeepEnabled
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
            throw Object.assign(failure("\u5347\u7EA7\u5931\u8D25\u4E14\u81EA\u52A8\u56DE\u6EDA\u5F02\u5E38\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u5728\u4E34\u65F6\u5907\u4EFD\u76EE\u5F55\uFF0C\u8BF7\u52FF\u91CD\u590D\u64CD\u4F5C", "error.repo.installState"), { statusCode: 500 });
          }
        }
        if (disabledBeforeSwap && !recoveryFailed) {
          await setSkillEnabled(root, record.name, true, log).catch(() => void 0);
        }
        if (intentWritten && !recoveryFailed) {
          restoreCatalogRecord(record, previousRecord);
          delete record.pendingUpgrade;
          try {
            await write(data);
          } catch (cleanupErr) {
            if (!isExpectedOperationError(cleanupErr)) throw cleanupErr;
            throw Object.assign(failure("\u5347\u7EA7\u672A\u5B8C\u6210\uFF0C\u5DF2\u4FDD\u7559\u539F\u7248\u672C\uFF1B\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5", "error.repo.state"), { statusCode: 500 });
          }
        }
        if (isExpectedOperationError(caught) && !caught.code?.startsWith("error.")) {
          throw Object.assign(failure("\u76EE\u6807\u76EE\u5F55\u88AB\u5360\u7528\u6216\u78C1\u76D8\u5199\u5165\u5931\u8D25\uFF0C\u5DF2\u4FDD\u7559\u539F\u7248\u672C\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5", "error.repo.state"), { statusCode: 500 });
        }
        throw caught;
      } finally {
        if (!recoveryFailed) {
          await rmWithRetry(stageDir).catch(() => void 0);
          if (!keepBackup) await rmWithRetry(backupDir).catch(() => void 0);
        }
      }
    }),
    installCatalog: (id, pack, target = {}) => serialize(async () => {
      const presetRoots = await fetchPresetRoots();
      const location = await catalogLocation(target);
      const root = await recordInstallRoot(location, requestIndex().registered, await indexedFor(location), presetRoots);
      const data = await read();
      const previousCatalog = data.catalogInstalls;
      let intent;
      let reusedLegacy = false;
      await recordInstallRoot(location, requestIndex().registered, void 0, presetRoots);
      const imported = await importUploadedSkill(pack, log, {
        conflict: "skip",
        root,
        disabledOnImport: target.disabledOnInstall === true,
        beforeImport: async (pending, conflicts, failed) => {
          if (target.signal?.aborted) throw Object.assign(new Error("\u4E0B\u8F7D\u5DF2\u53D6\u6D88"), { code: "error.nacos.cancelled", statusCode: 499 });
          const legacy = (data.catalogInstalls || []).some((record) => typeof record === "string" ? record === id : record.id === id && !record.root);
          const candidate = pending.length === 1 && !conflicts.length ? pending[0] : !pending.length && conflicts.length === 1 && legacy ? { ...conflicts[0], isDir: conflicts[0].isDir } : void 0;
          if (!candidate?.isDir || failed.length) throw failure("\u76EE\u5F55\u5B89\u88C5\u5FC5\u987B\u662F\u5355\u4E2A\u5B8C\u6574\u6280\u80FD\uFF0C\u4E14\u4E0D\u80FD\u8986\u76D6\u5DF2\u6709\u526F\u672C", "error.repo.conflict");
          const files = fileIndex(await readSkillTree(candidate.source));
          if (!files.some((file2) => file2.path === "SKILL.md")) throw failure("\u76EE\u5F55\u5B89\u88C5\u5305\u7F3A\u5C11 SKILL.md", "error.catalog.response");
          if (conflicts.length) {
            const local2 = fileIndex(await readSkillTree(join(root.path, candidate.name)));
            if (signature(local2) !== signature(files)) throw failure("\u65E7\u5B89\u88C5\u5185\u5BB9\u4E0E\u76EE\u5F55\u5305\u4E0D\u4E00\u81F4\uFF0C\u4E0D\u4F1A\u8986\u76D6\u6216\u731C\u6D4B\u8EAB\u4EFD", "error.repo.conflict");
            reusedLegacy = true;
          }
          intent = {
            id,
            ...target.seriesId ? { seriesId: target.seriesId } : {},
            ...target.installedVersion ? { installedVersion: target.installedVersion } : {},
            ...target.namespaceId ? { namespaceId: target.namespaceId } : {},
            name: candidate.name,
            ...location,
            complete: false,
            files,
            ...target.disabledOnInstall ? { disabledOnInstall: true } : {}
          };
          data.catalogInstalls = (data.catalogInstalls || []).filter((record) => typeof record === "string" ? record !== id : record.trashId || (record.root ? locationKey(record) !== locationKey(intent) : record.id !== id));
          data.catalogInstalls.push(intent);
          try {
            await write(data);
          } catch (caught) {
            if (!isExpectedOperationError(caught)) throw caught;
            if (caught.code === "error.repo.capacity") throw caught;
            let persisted;
            try {
              persisted = await read();
            } catch (verificationError) {
              if (!isExpectedOperationError(verificationError)) throw verificationError;
            }
            if (persisted && !catalogRecords(persisted).some((record) => record.id === id && record.root === location.root && record.workspace === location.workspace)) {
              data.catalogInstalls = previousCatalog;
              intent = void 0;
              throw Object.assign(failure("\u5B89\u88C5\u610F\u56FE\u672A\u5199\u5165\uFF0C\u6280\u80FD\u6587\u4EF6\u672A\u590D\u5236\uFF1B\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5", "error.repo.state"), { statusCode: 500 });
            }
            throw failure("\u5B89\u88C5\u610F\u56FE\u65E0\u6CD5\u5199\u5165\uFF0C\u672A\u590D\u5236\u6280\u80FD\u6587\u4EF6", "error.repo.installState");
          }
        }
      });
      const completedName = reusedLegacy ? imported.skipped?.length === 1 ? imported.skipped[0].name : void 0 : imported.imported?.length === 1 ? imported.imported[0].name : void 0;
      if (imported.ok === false && imported.code === "error.repo.installState") throw failure(imported.error || "\u5B89\u88C5\u7ED3\u679C\u5C1A\u5F85\u786E\u8BA4", "error.repo.installState");
      if (imported.ok === false || !intent || completedName !== intent.name) {
        if (intent) {
          data.catalogInstalls = previousCatalog;
          try {
            await write(data);
          } catch (error) {
            if (!isExpectedOperationError(error)) throw error;
            throw failure("\u5B89\u88C5\u672A\u5B8C\u6210\u4E14\u8EAB\u4EFD\u610F\u56FE\u65E0\u6CD5\u64A4\u9500\uFF0C\u8BF7\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5", "error.repo.installState");
          }
        }
        throw Object.assign(failure(imported.error || "\u540C\u540D\u6280\u80FD\u5DF2\u5B58\u5728\uFF0C\u4E0D\u4F1A\u8986\u76D6\u672C\u5730\u6587\u4EF6", imported.code || "error.repo.conflict", imported.params), { statusCode: imported.code === "error.repo.installState" ? 500 : imported.code === "error.repo.capacity" ? 413 : 409 });
      }
      if (!intent.disabledOnInstall) await enableCatalog(root, intent.name);
      intent.complete = true;
      try {
        await write(data);
      } catch (error) {
        if (!isExpectedOperationError(error)) throw error;
        throw Object.assign(failure("\u6280\u80FD\u6587\u4EF6\u5DF2\u5B89\u88C5\u4F46\u8EAB\u4EFD\u672A\u786E\u8BA4\uFF1B\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u65B0\u6253\u5F00\u53D1\u73B0\u9875", "error.repo.installState"), { statusCode: 500 });
      }
      return { name: intent.name, root: root.path };
    }),
    recoverLocal: () => serialize(async () => ({ warnings: [...catalogWarnings, ...recoveryNotices.splice(0)] })),
    listRepositories: (options = {}) => {
      const recover = options.recover !== false;
      return serialize(async () => {
        const data = await read();
        const presetRoots = await fetchPresetRoots();
        const localSnapshot = await state({ presetRoots });
        const globalDshSkills = localSnapshot.roots.filter((root) => root.key === "dsh" && root.scope !== "project").flatMap((root) => root.skills || []);
        const repositories = [];
        for (const repo of data.repositories) {
          const skills = [];
          for (const skill of repo.skills) {
            const installations = await projectRepoInstallations(data, repo.id, skill);
            const { body: _body, ...summary } = skill;
            const hasUpdate = installations.some((item) => item.updateAvailable || item.state === "update");
            const hasInstalled = installations.some((item) => item.state === "installed" || item.state === "modified");
            const globalConflict = globalDshSkills.some(
              (entry) => entry.name.toLowerCase() === skill.name.toLowerCase() || entry.declaredName?.toLowerCase() === skill.name.toLowerCase()
            );
            const status = !skill.valid ? "invalid" : hasUpdate ? "update" : hasInstalled ? "installed" : globalConflict ? "conflict" : "available";
            skills.push({ ...summary, status, installations });
          }
          repositories.push({ ...repo, skills });
        }
        return { repositories, warnings: [...catalogWarnings] };
      }, recover, recover);
    },
    addRepository: (source, id) => serialize(async () => {
      const data = await read();
      if (data.repositories.some((item) => item.id === id)) throw Object.assign(failure("\u8BE5\u6280\u80FD\u4ED3\u5E93\u5DF2\u6DFB\u52A0", "error.repo.duplicate"), { statusCode: 409 });
      if (data.repositories.length >= 30) throw failure("\u6700\u591A\u8BA2\u9605 30 \u4E2A\u6280\u80FD\u4ED3\u5E93", "error.repo.invalid");
      const repo = { ...source, id, skills: [], commit: null, refreshedAt: null, error: null };
      data.repositories.push(repo);
      await write(data);
      return repo;
    }, false),
    beginRepositoryRefresh: (id) => serialize(async () => {
      const repo = { ...repositoryOf(await read(), id) };
      const version = (refreshVersions.get(id) || 0) + 1;
      refreshVersions.set(id, version);
      return { repo, version };
    }, false),
    commitRepositoryRefresh: (id, version, outcome) => serialize(async () => {
      const data = await read();
      const current = data.repositories.find((item) => item.id === id);
      if (!current || refreshVersions.get(id) !== version) {
        if (outcome.ok) await outcome.discardStage();
        if (!current) throw failure("\u4ED3\u5E93\u5DF2\u79FB\u9664\uFF0C\u5237\u65B0\u7ED3\u679C\u5DF2\u4E22\u5F03", "error.repo.notFound");
        return current;
      }
      if (outcome.ok) {
        await outcome.commitStage();
        Object.assign(current, { skills: outcome.skills, commit: outcome.commit, refreshedAt: (/* @__PURE__ */ new Date()).toISOString(), error: null });
      } else {
        current.error = outcome.error;
      }
      await write(data);
      return current;
    }, false),
    removeRepository: (id) => serialize(async () => {
      const data = await read();
      const repo = repositoryOf(data, id);
      for (const record of data.installs.filter((item) => item.id === id)) {
        record.source ||= { owner: repo.owner, name: repo.name, ref: repo.ref, subdirectory: repo.subdirectory, ...repo.url ? { url: repo.url } : {} };
      }
      data.repositories = data.repositories.filter((item) => item.id !== id);
      await write(data, true);
      refreshVersions.set(id, (refreshVersions.get(id) || 0) + 1);
      return { id };
    }, false),
    repositoryDetail: (id, skillPath, options = {}) => {
      const recover = options.recover !== false;
      return serialize(async () => {
        const data = await read();
        const repo = repositoryOf(data, id);
        const skill = repo.skills.find((item) => item.path === skillPath);
        if (!skill) throw failure("\u6280\u80FD\u4E0D\u5728\u8BE5\u4ED3\u5E93\u626B\u63CF\u5217\u8868\u4E2D", "error.repo.notFound");
        const installations = await projectRepoInstallations(data, repo.id, skill);
        return {
          path: skill.path,
          name: skill.name,
          description: skill.description,
          body: skill.body,
          valid: skill.valid,
          documentHash: skill.documentHash,
          ...skill.issues ? { issues: skill.issues } : {},
          descriptionTokens: skill.descriptionTokens ?? (skill.description ? estimateTokens(truncateCatalogDescription(skill.description)) : 0),
          bodyTokens: skill.bodyTokens ?? (skill.body ? estimateTokens(skill.body) : 0),
          commit: repo.commit,
          files: (skill.files || []).map((entry) => entry.path),
          repo: { id: repo.id, owner: repo.owner, name: repo.name, ref: repo.ref, subdirectory: repo.subdirectory, ...repo.url ? { url: repo.url } : {} },
          installations
        };
      }, recover, recover);
    },
    repositorySnapshotForInstall: (id, skillPath) => serialize(async () => {
      const data = await read();
      const repo = repositoryOf(data, id);
      const skill = repo.skills.find((item) => item.path === skillPath);
      if (!skill || !skill.valid) throw failure("\u6280\u80FD\u4E0D\u5B58\u5728\u6216\u683C\u5F0F\u65E0\u6548\uFF0C\u65E0\u6CD5\u5B89\u88C5", "error.repo.invalid");
      if (isEnterpriseSkillName(skill.name)) {
        const reserved = reservedSkillError(skill.name);
        throw failure(reserved.error, reserved.code, reserved.params);
      }
      return { repo: { ...repo }, skill: { ...skill } };
    }, false, false),
    repositoryReceipt: (id, skillPath, target = {}) => serialize(async () => {
      const location = await dshTargetLocation(target);
      const data = await read();
      const record = data.installs.find(
        (item) => item.id === id && item.path === skillPath && (item.root || "dsh") === location.root && (location.workspace !== void 0 ? item.workspace !== void 0 && targetIdentity(item.workspace) === targetIdentity(location.workspace) : item.workspace === void 0) && item.complete === true && !item.trashId
      );
      if (!record?.files?.length || !await matches(record, signature(record.files), requestIndex().registered, await indexedFor(record))) return void 0;
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      return { name: record.name, root: root.path };
    }, false, false),
    installRepositorySkill: (id, skillPath, pack, target = {}) => serialize(async () => {
      const disabledOnInstall = target.disabledOnInstall !== false;
      const location = await dshTargetLocation(target);
      const root = await recordInstallRoot(location, requestIndex().registered, await indexedFor(location));
      const data = await read();
      const repo = repositoryOf(data, id);
      const skill = repo.skills.find((item) => item.path === skillPath);
      if (!skill || !skill.valid || !repo.commit) throw failure("\u6280\u80FD\u4E0D\u5B58\u5728\u3001\u683C\u5F0F\u65E0\u6548\u6216\u4ED3\u5E93\u5C1A\u672A\u626B\u63CF", "error.repo.invalid");
      if (isEnterpriseSkillName(skill.name)) {
        const reserved = reservedSkillError(skill.name);
        throw failure(reserved.error, reserved.code, reserved.params);
      }
      const previousInstalls = data.installs.slice();
      let intent;
      await recordInstallRoot(location, requestIndex().registered);
      const imported = await importUploadedSkill({ name: skill.name, entries: pack.entries }, log, {
        conflict: "skip",
        root,
        disabledOnImport: disabledOnInstall,
        beforeImport: async (pending, conflicts, failed) => {
          if (target.signal?.aborted) throw Object.assign(new Error("\u5B89\u88C5\u5DF2\u53D6\u6D88"), { code: "error.repo.cancelled", statusCode: 499 });
          if (pending.length !== 1 || conflicts.length || failed.length || !pending[0].isDir) {
            throw Object.assign(failure("\u540C\u540D\u6280\u80FD\u5DF2\u5B58\u5728\uFF0C\u4E0D\u4F1A\u8986\u76D6\u672C\u5730\u6587\u4EF6", "error.repo.conflict"), { statusCode: 409 });
          }
          const candidate = pending[0];
          const files = fileIndex(await readSkillTree(candidate.source));
          if (!files.some((entry) => entry.path === "SKILL.md")) throw failure("\u6280\u80FD\u7F3A\u5C11 SKILL.md", "error.repo.invalid");
          intent = {
            id: repo.id,
            path: skillPath,
            root: "dsh",
            ...location.workspace !== void 0 ? { workspace: location.workspace } : {},
            disabledOnInstall,
            source: { owner: repo.owner, name: repo.name, ref: repo.ref, subdirectory: repo.subdirectory, ...repo.url ? { url: repo.url } : {} },
            name: candidate.name,
            commit: repo.commit,
            complete: false,
            files
          };
          data.installs = data.installs.filter(
            (record) => record.trashId || locationKey({ root: record.root || "dsh", workspace: record.workspace, name: record.name }) !== locationKey({ root: "dsh", workspace: location.workspace, name: intent.name })
          );
          data.installs.push(intent);
          try {
            await write(data);
          } catch (caught) {
            if (!isExpectedOperationError(caught)) throw caught;
            if (caught.code === "error.repo.capacity") throw caught;
            let persisted;
            try {
              persisted = await read();
            } catch (verificationError) {
              if (!isExpectedOperationError(verificationError)) throw verificationError;
            }
            if (persisted && !persisted.installs.some((record) => record.id === id && record.path === skillPath && (record.root || "dsh") === location.root && record.workspace === location.workspace)) {
              data.installs = previousInstalls;
              intent = void 0;
              throw Object.assign(failure("\u5B89\u88C5\u610F\u56FE\u672A\u5199\u5165\uFF0C\u6280\u80FD\u6587\u4EF6\u672A\u590D\u5236\uFF1B\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5", "error.repo.state"), { statusCode: 500 });
            }
            throw Object.assign(failure("\u5B89\u88C5\u610F\u56FE\u65E0\u6CD5\u5199\u5165\uFF0C\u672A\u590D\u5236\u6280\u80FD\u6587\u4EF6", "error.repo.installState"), { statusCode: 500 });
          }
        }
      });
      const completedName = imported.imported?.length === 1 ? imported.imported[0].name : void 0;
      if (imported.ok === false && imported.code === "error.repo.installState") {
        throw Object.assign(failure(imported.error || "\u5B89\u88C5\u7ED3\u679C\u5C1A\u5F85\u786E\u8BA4", "error.repo.installState"), { statusCode: 500 });
      }
      if (imported.ok === false || !intent || completedName !== intent.name) {
        if (intent) {
          data.installs = previousInstalls;
          try {
            await write(data);
          } catch (caught) {
            if (!isExpectedOperationError(caught)) throw caught;
            throw Object.assign(failure("\u5B89\u88C5\u672A\u5B8C\u6210\u4E14\u6765\u6E90\u610F\u56FE\u65E0\u6CD5\u64A4\u9500\uFF0C\u8BF7\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5", "error.repo.installState"), { statusCode: 500 });
          }
        }
        throw Object.assign(
          failure(imported.error || "\u540C\u540D\u6280\u80FD\u5DF2\u5B58\u5728\uFF0C\u4E0D\u4F1A\u8986\u76D6\u672C\u5730\u6587\u4EF6", imported.code || "error.repo.conflict", imported.params),
          { statusCode: imported.code === "error.repo.installState" ? 500 : imported.code === "error.repo.capacity" ? 413 : 409 }
        );
      }
      if (!intent.disabledOnInstall) await enableCatalog(root, intent.name);
      intent.complete = true;
      try {
        await write(data);
      } catch (caught) {
        if (!isExpectedOperationError(caught)) throw caught;
        throw Object.assign(failure("\u6280\u80FD\u6587\u4EF6\u5DF2\u5B89\u88C5\u4F46\u6765\u6E90\u72B6\u6001\u672A\u786E\u8BA4\uFF1B\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u5237\u65B0\u6280\u80FD\u4ED3\u5E93", "error.repo.installState"), { statusCode: 500 });
      }
      return { name: intent.name, root: root.path, commit: repo.commit };
    }),
    clearPendingRepositoryInstall: (input) => serialize(async () => {
      const location = await dshTargetLocation(input, true);
      const data = await read();
      const sameCopy = (record) => record.id === input.id && record.path === input.path && !record.trashId && (record.root || "dsh") === location.root && (location.workspace !== void 0 ? record.workspace !== void 0 && targetIdentity(record.workspace) === targetIdentity(location.workspace) : record.workspace === void 0);
      const pending = data.installs.filter((record) => sameCopy(record) && !record.complete);
      if (!pending.length) {
        const completed = data.installs.find((record) => sameCopy(record) && record.complete);
        if (completed) return { cleared: false, recovered: true, name: completed.name };
        throw Object.assign(failure("\u672A\u627E\u5230\u5F85\u786E\u8BA4\u7684\u5B89\u88C5\u8BB0\u5F55", "error.repo.notFound"), { statusCode: 404 });
      }
      for (const record of pending) {
        const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
        const targetDir = join(root.path, record.name);
        let exists = true;
        try {
          await fs.lstat(targetDir);
        } catch (caught) {
          if (isExpectedOperationError(caught) && caught.code === "ENOENT") exists = false;
          else throw caught;
        }
        if (exists) {
          throw Object.assign(
            failure("\u76EE\u6807\u76EE\u5F55\u5DF2\u5B58\u5728\u672C\u5730\u6587\u4EF6\uFF0C\u8BF7\u5230\u300C\u5168\u5C40\u6280\u80FD\u300D\u6216\u300C\u9879\u76EE\u6280\u80FD\u300D\u9875\u7B7E\u6838\u5BF9\u540E\u5904\u7406\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u5220\u9664\u672C\u5730\u6587\u4EF6", "error.repo.conflict"),
            { statusCode: 409 }
          );
        }
      }
      const clearedName = pending[0].name;
      data.installs = data.installs.filter((record) => !pending.includes(record));
      await write(data, true);
      return { cleared: true, name: clearedName };
    }),
    previewRepositoryUpdate: (input) => serialize(async () => {
      const data = await read();
      const plan = await prepareRepositoryUpdate(input, data);
      const source = plan.repo ?? plan.record.source ?? data.repositories.find((item) => item.id === input.id);
      const repoLabel = source ? `${source.owner}/${source.name}` : void 0;
      return {
        token: plan.token,
        commit: plan.commit,
        localModified: plan.localModified,
        changes: plan.changes,
        rollback: input.rollback === true,
        name: plan.record.name,
        ...repoLabel ? { repoLabel } : {}
      };
    }),
    replaceRepositoryInstall: (input, loadCachedRaw) => serialize(async () => {
      const rollback = input.rollback === true;
      const data = await read();
      const plan = await prepareRepositoryUpdate({ ...input, rollback }, data);
      if (typeof input.token !== "string" || input.token !== plan.token) {
        throw Object.assign(failure("\u6587\u4EF6\u6216\u7248\u672C\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8", "error.repo.invalid"), { statusCode: 409 });
      }
      if (plan.localModified && input.overwrite !== true) {
        throw Object.assign(failure("\u5B58\u5728\u672C\u5730\u4FEE\u6539\uFF0C\u8BF7\u786E\u8BA4\u5907\u4EFD\u540E\u66FF\u6362", "error.repo.modified"), { statusCode: 409 });
      }
      const entries = rollback ? plan.backupEntries : await loadCachedRaw(plan.repo, plan.skill, input.path);
      if (!rollback && signature(fileIndex(entries)) !== signature(plan.next)) {
        throw Object.assign(failure("\u7F13\u5B58\u5185\u5BB9\u4E0E\u9884\u89C8\u7248\u672C\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u5237\u65B0\u4ED3\u5E93", "error.repo.cacheMissing"), { statusCode: 409 });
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
          const sourceBackupDir = join(backupRoot, plan.record.backup.key);
          await copyDirectoryPreservingMeta(sourceBackupDir, stageDir);
          if (signature(fileIndex(await readSkillTree(stageDir))) !== signature(plan.next)) {
            throw Object.assign(failure("\u56DE\u9000\u5907\u4EFD\u5185\u5BB9\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8", "error.repo.invalid"), { statusCode: 409 });
          }
        } else {
          const seen = createPortablePathSet();
          for (const [relPath, bytes] of Object.entries(entries)) {
            safePath(relPath);
            if (relPath.split("/").some((segment) => !isPortableFileSegment(segment)) || !seen.add(relPath)) {
              throw failure("\u66F4\u65B0\u5185\u5BB9\u5305\u542B\u4E0D\u5B89\u5168\u6216\u91CD\u590D\u8DEF\u5F84", "error.repo.invalid");
            }
            const destFile = join(stageDir, ...relPath.split("/"));
            await fs.mkdir(dirname(destFile), { recursive: true });
            await fs.writeFile(destFile, bytes, { flag: "wx" });
          }
        }
        if (signature(fileIndex(await readSkillTree(plan.target))) !== signature(plan.current)) {
          throw Object.assign(failure("\u672C\u5730\u6587\u4EF6\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8", "error.repo.invalid"), { statusCode: 409 });
        }
        const supersededBackupKey = plan.record.backup?.key;
        const previous = { ...plan.record };
        delete previous.backup;
        const nextRecord = rollback ? { ...plan.record.backup.record } : { ...previous, commit: plan.commit, files: plan.next };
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
        const idx = data.installs.findIndex((item) => item === plan.record || item.id === plan.record.id && item.path === plan.record.path && item.name === plan.record.name && (item.root || "dsh") === (plan.record.root || "dsh") && item.workspace === plan.record.workspace);
        if (idx !== -1) data.installs[idx] = plan.record;
        if (moved) {
          try {
            if (replaced) await moveDirectoryAcrossDevices(plan.target, stageDir);
            await moveDirectoryAcrossDevices(backupDir, plan.target);
          } catch (recoveryError) {
            if (!isExpectedOperationError(recoveryError)) throw recoveryError;
            recoveryFailed = true;
            throw Object.assign(failure("\u81EA\u52A8\u6062\u590D\u5931\u8D25\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u5728\u5907\u4EFD\u76EE\u5F55\uFF0C\u8BF7\u52FF\u91CD\u590D\u64CD\u4F5C", "error.repo.state"), { statusCode: 500 });
          }
        }
        throw caught;
      } finally {
        if (!recoveryFailed) await fs.rm(stageDir, { recursive: true, force: true }).catch(() => void 0);
      }
    }),
    uninstallRepositorySkill: (input) => serialize(async () => {
      const data = await read();
      const record = await selectInstallCopy(data.installs, input, "\u6CA1\u6709\u53EF\u8FFD\u6EAF\u7684\u5B89\u88C5\u8BB0\u5F55\uFF0C\u4E0D\u80FD\u5378\u8F7D");
      const root = await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
      const manifest = await readSkillManifest(root.path, record.name);
      const catalogs = catalogCopies(data, root, record.name);
      const trashMeta = await buildTrashDisplayMeta(data, root, record.name, manifest.fingerprint, catalogs, [record]);
      const mergeTrashId = (await findMergeableTrashEntry(data, root, record.name, manifest.fingerprint, catalogs, [record]))?.id;
      const trashId = `${Date.now()}-${randomUUID()}`;
      record.trashId = trashId;
      record.uninstallFingerprint = manifest.fingerprint;
      record.trashEntries = manifest.entries;
      for (const item of catalogs) {
        item.trashId = trashId;
        item.uninstallFingerprint = manifest.fingerprint;
        item.trashEntries = manifest.entries;
      }
      await write(data);
      try {
        await resolveInstallRoot(record, requestIndex().registered, await indexedFor(record));
        const result = await deleteSkill(root, record.name, log, {
          repositoryEntryOnly: true,
          repositoryTrash: { id: trashId, repository: { id: input.id, path: input.path } },
          ...catalogs.length ? { catalogTrash: { id: trashId, ids: catalogs.map((item) => item.id) } } : {},
          ...mergeTrashId ? { mergeTrashId } : {},
          trashMeta
        });
        if ("ok" in result && result.ok === false) {
          if (result.code === "error.repo.installState") return result;
          delete record.trashId;
          delete record.uninstallFingerprint;
          delete record.trashEntries;
          for (const item of catalogs) {
            delete item.trashId;
            delete item.uninstallFingerprint;
            delete item.trashEntries;
          }
          await write(data);
          return result;
        }
        if ("merged" in result && result.merged === true) await settleMergedTrash(data, catalogs, [record]);
        return result;
      } catch (error) {
        if (!isExpectedOperationError(error)) throw error;
        if (error.code === "error.repo.installState") throw error;
        if (await absentTrashPath(join(trashRootPath(), trashId)) && await absentTrashPath(join(trashRootPath(), `.stage-${trashId}`)) && (await readSkillManifest(root.path, record.name)).fingerprint === manifest.fingerprint) {
          delete record.trashId;
          delete record.uninstallFingerprint;
          delete record.trashEntries;
          for (const item of catalogs) {
            delete item.trashId;
            delete item.uninstallFingerprint;
            delete item.trashEntries;
          }
          await write(data);
        } else {
          throw failure("\u5378\u8F7D\u7ED3\u679C\u5F85\u786E\u8BA4\uFF0C\u8D44\u6E90\u53CA\u4E8B\u52A1\u8BB0\u5F55\u5DF2\u4FDD\u7559\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u6280\u80FD\u7BA1\u7406\u5668\u6838\u9A8C", "error.repo.installState");
        }
        throw error;
      }
    }, false),
    trashSkill: (root, name) => serialize(async () => {
      const data = await read();
      const catalogs = root ? catalogCopies(data, root, name) : [];
      const installs = root ? installCopies(data, root, name) : [];
      if (!catalogs.length && !installs.length) return deleteSkill(root, name, log);
      const manifest = await readSkillManifest(root.path, name);
      const trashMeta = await buildTrashDisplayMeta(data, root, name, manifest.fingerprint, catalogs, installs);
      const mergeTrashId = (await findMergeableTrashEntry(data, root, name, manifest.fingerprint, catalogs, installs))?.id;
      const id = `${Date.now()}-${randomUUID()}`;
      for (const record of catalogs) {
        record.trashId = id;
        record.uninstallFingerprint = manifest.fingerprint;
        record.trashEntries = manifest.entries;
      }
      for (const record of installs) {
        record.trashId = id;
        record.uninstallFingerprint = manifest.fingerprint;
        record.trashEntries = manifest.entries;
      }
      await write(data);
      try {
        const result = await deleteSkill(root, name, log, {
          ...installs.length ? { repositoryTrash: { id, repository: { id: installs[0].id, path: installs[0].path } } } : {},
          ...catalogs.length ? { catalogTrash: { id, ids: catalogs.map((record) => record.id) } } : {},
          ...mergeTrashId ? { mergeTrashId } : {},
          trashMeta
        });
        if ("ok" in result && result.ok === false) {
          if (result.code === "error.repo.installState") return result;
          for (const record of catalogs) {
            delete record.trashId;
            delete record.uninstallFingerprint;
            delete record.trashEntries;
          }
          for (const record of installs) {
            delete record.trashId;
            delete record.uninstallFingerprint;
            delete record.trashEntries;
          }
          await write(data);
        }
        if ("merged" in result && result.merged === true) await settleMergedTrash(data, catalogs, installs);
        return result;
      } catch (error) {
        if (!isExpectedOperationError(error)) throw error;
        if (error.code === "error.repo.installState") throw error;
        if (await absentTrashPath(join(trashRootPath(), id)) && await absentTrashPath(join(trashRootPath(), `.stage-${id}`)) && (await readSkillManifest(root.path, name)).fingerprint === manifest.fingerprint) {
          for (const record of catalogs) {
            delete record.trashId;
            delete record.uninstallFingerprint;
            delete record.trashEntries;
          }
          for (const record of installs) {
            delete record.trashId;
            delete record.uninstallFingerprint;
            delete record.trashEntries;
          }
          await write(data);
        } else throw failure("\u56DE\u6536\u7ED3\u679C\u5F85\u786E\u8BA4\uFF0C\u8D44\u6E90\u53CA\u4E8B\u52A1\u8BB0\u5F55\u5DF2\u4FDD\u7559\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u6280\u80FD\u7BA1\u7406\u5668\u6838\u9A8C", "error.repo.installState");
        throw error;
      }
    }, false),
    permanentlyDeleteTrash: (id) => serialize(async () => {
      const data = await read();
      const installs = data.installs.filter((record) => record.trashId === id);
      const catalogInstalls = catalogRecords(data).filter((record) => record.trashId === id);
      const hasIdentity = installs.length > 0 || catalogInstalls.length > 0;
      if (hasIdentity) {
        data.pendingTrashDeletes = [...(data.pendingTrashDeletes || []).filter((pending) => pending.id !== id), { id, installs, catalogInstalls }];
        data.installs = data.installs.filter((record) => record.trashId !== id);
        data.catalogInstalls = (data.catalogInstalls || []).filter((record) => typeof record === "string" || record.trashId !== id);
        const afterCommit = data.pendingTrashDeletes.filter((pending) => pending.id !== id);
        const commit = { ...data, pendingTrashDeletes: afterCommit };
        if (!afterCommit.length) delete commit.pendingTrashDeletes;
        await write(data, true, commit, true);
      }
      const rollback = async (original) => {
        if (!hasIdentity) return;
        try {
          await recoverTrashDeletes();
        } catch (rollbackError) {
          throw new Error(`\u6C38\u4E45\u5220\u9664\u5931\u8D25\uFF0C\u4E14\u6765\u6E90\u8EAB\u4EFD\u56DE\u6EDA\u672A\u5B8C\u6210\uFF1B\u8BF7\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5\u3002\u539F\u59CB\u9519\u8BEF\uFF1A${original?.message ?? original}`, { cause: rollbackError });
        }
      };
      let result;
      try {
        result = await permanentlyDeleteTrash(id, log);
      } catch (error) {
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
        const remaining = data.pendingTrashDeletes.filter((pending) => pending.id !== id);
        if (remaining.length) data.pendingTrashDeletes = remaining;
        else delete data.pendingTrashDeletes;
        await write(data, true, void 0, true);
        await removeSupersededBackups(installs.map((record) => record.backup?.key), data);
      }
      return result;
    }, false),
    restoreTrash: (id, options = {}) => serialize(async () => {
      const metadata = (await listTrash()).find((item) => item.id === id);
      if (!metadata?.repository && !metadata?.catalog?.length) return restoreSkillTrash(id, log, options);
      await recoverTrashDeletes();
      if (metadata?.catalog?.length && !metadata.repository) return restoreCatalogTrash(id, options);
      const data = await read();
      const record = data.installs.find((item) => item.trashId === id && item.id === metadata.repository.id && item.path === metadata.repository.path);
      if (!record) return restoreSkillTrash(id, log, options);
      if (metadata.name !== record.name || (record.workspace ? metadata.root?.scope !== "project" || metadata.root.projectRoot !== record.workspace : metadata.root?.scope !== "user" && metadata.root?.scope !== "preset" || metadata.root.key !== (record.root || "dsh")) || !validSkillEntries(metadata.entries, record.name)) throw failure("\u56DE\u6536\u7AD9\u6765\u6E90\u4E0E\u5B89\u88C5\u8BB0\u5F55\u4E0D\u4E00\u81F4");
      record.restoreFingerprint = (await readSkillManifest(join(trashRootPath(), id), record.name)).fingerprint;
      record.trashEntries = metadata.entries;
      const catalog = catalogRecords(data).filter((item) => item.trashId === id && metadata.catalog?.includes(item.id));
      for (const item of catalog) {
        item.restoreFingerprint = record.restoreFingerprint;
        item.trashEntries = metadata.entries;
      }
      await write(data);
      const result = await restoreSkillTrash(id, log, { ...options, repositoryRestore: true });
      if ("ok" in result && result.ok === false) {
        if (result.code === "error.repo.installState") return result;
        delete record.restoreFingerprint;
        for (const item of catalog) delete item.restoreFingerprint;
        await write(data);
        return result;
      }
      delete record.trashId;
      delete record.restoreFingerprint;
      delete record.uninstallFingerprint;
      delete record.trashEntries;
      for (const item of catalog) {
        delete item.trashId;
        delete item.restoreFingerprint;
        delete item.uninstallFingerprint;
        delete item.trashEntries;
      }
      try {
        await write(data);
      } catch (error) {
        if (!isExpectedOperationError(error)) throw error;
        throw failure("\u6280\u80FD\u5DF2\u6062\u590D\uFF0C\u6765\u6E90\u72B6\u6001\u7B49\u5F85\u6821\u9A8C\uFF1B\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u65B0\u6253\u5F00\u4ED3\u5E93\u9875", "error.repo.installState");
      }
      await fs.rm(join(trashRootPath(), `.restored-${id}`), { recursive: true, force: true }).catch(() => void 0);
      return result;
    }, false, false)
  };
}
export {
  createInstallationManager
};
