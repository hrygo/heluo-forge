
import type { Archive,FileDigest,NacosUpgradeDiffResult,RepositoryFileChange,RepositoryRoot,SkillRoot } from "./types.js";
// Local installation identities, complete file digests and safe root resolution.
import { createHash } from "node:crypto";
import { diffSkillMarkdown } from "./text-diff.js";
import { promises as fs } from "node:fs";
import { dirname,join,resolve } from "node:path";
import type { indexRegisteredWorkspaces } from "./core.js";
import type { InstallationRecordPort } from "./local-ports.js";
import { createPortablePathSet,isPortableFileSegment,isSafeAncestorDirectory } from "./filesystem-paths.js";

const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const repositoryInstallKeys = new Set(["dsh", "agents"]);
/** 纯静态判定是否为合法的仓库安装来源键，专供持久化数据格式校验。 */
export function isRepositoryRootKey(key: unknown): boolean {
  const normalized = key === undefined ? "dsh" : key;
  if (typeof normalized !== "string") return false;
  if (normalized.startsWith("preset-") || normalized === "preset") return true;
  return repositoryInstallKeys.has(normalized);
}
export function createInstallationRecords(local: InstallationRecordPort) {
const { checkedRepositoryRootDefinition,projectRootForRecord,userRoots } = local;
/** 解析 DSH、公共 Agent 以及用户自建的自定义预设模式。缺省和旧记录都属于 DSH。 */
function repositoryInstallRoot(key: unknown = "dsh", presetRoots?: SkillRoot[]) {
  const normalized = key === undefined ? "dsh" : key;
  if (typeof normalized !== "string") throw failure("技能安装位置无效");
  if (normalized.startsWith("preset-") || normalized === "preset") {
    if (presetRoots) {
      const preset = presetRoots.find((item) => item.key === normalized);
      if (preset && preset.mutable && preset.native === false) {
        return { ...preset, key: preset.key as RepositoryRoot };
      }
    }
    throw failure("技能安装位置无效");
  }
  if (!repositoryInstallKeys.has(normalized)) throw failure("技能安装位置无效");
  const root = userRoots().find(item => item.key === normalized);
  if (!root) throw failure("技能安装位置无效");
  return { ...root, key: root.key as RepositoryRoot };
}
/**
 * 解析安装记录所在的可写根：工作区记录按保存的项目根重新校验，其余走用户目录或预设目录。
 * 返回值的 path 即技能所在目录；工作区路径失效时抛出明确错误，不回退到全局。
 */
async function recordInstallRoot(record: { root?: unknown; workspace?: string }, registered?: string[], indexed?: Awaited<ReturnType<typeof indexRegisteredWorkspaces>>, presetRoots?: SkillRoot[]) {
  if (record.workspace === undefined) {
    const root = repositoryInstallRoot(record.root, presetRoots);
    const checked = await checkedRepositoryRootDefinition(root);
    if (!checked) throw failure("技能安装位置不可用", "error.root.unsafe");
    if (checked.ok === false) throw Object.assign(failure(checked.error, checked.code || "error.root.unsafe"), { params: checked.params });
    return root;
  }
  const resolved = await projectRootForRecord(record.workspace, registered, indexed);
  if ("ok" in resolved && resolved.ok === false) throw Object.assign(failure(resolved.error, resolved.code || "error.workspace.unavailable"), { params: resolved.params });
  return (resolved as { root: any }).root;
}
return { repositoryInstallRoot,recordInstallRoot };
}
const targetIdentity = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
export const installationSourceKey = (rootPath: string, name: string) => JSON.stringify([targetIdentity(rootPath), name]);
export const fileIndex = (entries: Archive) => Object.entries(entries!).map(([path, bytes]) => ({ path, hash: hash(bytes) })).sort((a, b) => a.path.localeCompare(b.path, "en"));
export const signature = (files: FileDigest[]) => hash(JSON.stringify([...files].map(({ path, hash }) => ({ path, hash })).sort((a, b) => a.path.localeCompare(b.path, "en"))));
export function changesBetween(before: FileDigest[], after: FileDigest[]): RepositoryFileChange[] {
  const a = new Map(before.map((f) => [f.path, f.hash]));
  const b = new Map(after.map((f) => [f.path, f.hash]));
  return [...new Set([...a.keys(), ...b.keys()])]
    .sort((left, right) => left.localeCompare(right, "en"))
    .filter((p) => a.get(p) !== b.get(p))
    .map((path) => ({ path, kind: !a.has(path) ? "added" : !b.has(path) ? "removed" : "modified" }));
}
export function computeCatalogUpgradeToken(input: {
  seriesId: string;
  fromId: string;
  fromVersion: string | null;
  toId: string;
  toVersion: string;
  root: string;
  workspace: string | null;
  currentFiles: FileDigest[];
  remoteDigest: string;
}): string {
  return hash(JSON.stringify({
    seriesId: input.seriesId,
    fromId: input.fromId,
    fromVersion: input.fromVersion,
    toId: input.toId,
    toVersion: input.toVersion,
    root: input.root,
    workspace: input.workspace,
    currentDigest: signature(input.currentFiles),
    remoteDigest: input.remoteDigest,
  }));
}
/** 本地已装副本的摘要，由安装管理器的 prepareCatalogUpgradePreview 给出。 */
export interface CatalogUpgradeLocalPreview {
  fromId: string;
  fromVersion: string | null;
  workspace?: string;
  currentFiles: FileDigest[];
  localSkillMd?: Uint8Array;
  localModified: boolean;
  currentlyEnabled: boolean;
}
/** 远端版本包的摘要部分，即 Nacos 客户端 previewPackage / load 返回的版本身份、详情与文件集。 */
export interface CatalogUpgradeRemotePackage {
  id: string;
  version: string;
  namespaceId: string;
  detail: { name: string; digest: string };
  files: Archive;
  fileDigests: FileDigest[];
}
/**
 * 升级预览的唯一组装点：SKILL.md Diff、资源文件变更与绑定前后摘要的 token 都只在这里拼。
 * 发现页的 /nacos/diff 与对话工具共用，token 的入参变化只改这一处。
 */
export function catalogUpgradePreview(local: CatalogUpgradeLocalPreview, remote: CatalogUpgradeRemotePackage, seriesId: string): NacosUpgradeDiffResult {
  return {
    name: remote.detail.name,
    namespaceId: remote.namespaceId,
    fromVersion: local.fromVersion,
    toVersion: remote.version,
    ...(local.workspace !== undefined ? { workspace: local.workspace } : {}),
    localModified: local.localModified,
    currentlyEnabled: local.currentlyEnabled,
    token: computeCatalogUpgradeToken({
      seriesId,
      fromId: local.fromId,
      fromVersion: local.fromVersion,
      toId: remote.id,
      toVersion: remote.version,
      root: "dsh",
      workspace: local.workspace ?? null,
      currentFiles: local.currentFiles,
      remoteDigest: remote.detail.digest,
    }),
    remoteDigest: remote.detail.digest,
    fileChanges: changesBetween(local.currentFiles, remote.fileDigests),
    skillMdDiff: diffSkillMarkdown(local.localSkillMd, remote.files["SKILL.md"]),
  };
}
export function validSkillEntries(entries: unknown, name: string): entries is string[] {
  return Array.isArray(entries) && entries.length > 0 && entries.length <= 2 && new Set(entries).size === entries.length && entries.every(entry => entry === name || entry === `${name}.md`);
}
export const skillManifestFingerprint = (entries: string[], files: FileDigest[]) => hash(JSON.stringify([[...entries].sort(), signature(files)]));
/** Complete permitted on-disk shapes, including the companion flat Markdown file. */
export async function readSkillManifest(parent: string, name: string) {
  safePath(name);
  if (name.includes("/")) throw failure("技能名称无效");
  await safeDirectory(parent);
  const entries: string[] = [], files: FileDigest[] = [];
  let bytes = 0;
  for (const entry of [name, `${name}.md`]) {
    const path = join(parent, entry);
    let info;
    try { info = await fs.lstat(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    if (info.isSymbolicLink()) throw failure("技能包含链接");
    if (entry === name && info.isDirectory()) {
      const tree = await readSkillTree(path);
      bytes += Object.values(tree!).reduce((size, value) => size + value.byteLength, 0);
      files.push(...fileIndex(tree).map(file => ({ ...file, path: `${name}/${file.path}` })));
    } else if (entry === `${name}.md` && info.isFile() && info.size <= 32 << 20) {
      bytes += info.size;
      files.push({ path: entry, hash: hash(await fs.readFile(path)) });
    } else throw failure("技能条目形态无效");
    entries.push(entry);
  }
  if (!entries.length) throw Object.assign(new Error("技能不存在"), { code: "ENOENT" });
  if (files.length > 1000 || bytes > 64 << 20) throw failure("技能完整资源超出限制");
  return { entries, files, fingerprint: skillManifestFingerprint(entries, files) };
}
function failure(message: string, code = "error.repo.invalid") { return Object.assign(new Error(message), { code, statusCode: 400 }); }
function safePath(path: string) {
  if (typeof path !== "string" || !path || path.length > 512 || path.split("/").length > 64 || path.split("/").some(p => !isPortableFileSegment(p))) throw failure("技能文件路径无效");
}
async function safeDirectory(root: string) {
  for (let p = root; ; p = dirname(p)) {
    const info = await fs.lstat(p);
    if (!(await isSafeAncestorDirectory(p, info))) throw failure("技能或备份目录包含链接");
    if (dirname(p) === p) break;
  }
}
/** 完整读取目录，新增文件参与冲突检测，禁止跟随链接。 */
export async function readSkillTree(root: string) {
  await safeDirectory(root);
  const result: Archive = Object.create(null); let size = 0, count = 0;
  const seen = createPortablePathSet();
  async function walk(dir: string, prefix = "") {
    for (const entry of await fs.readdir(dir)) {
      const path = prefix + entry; safePath(path);
      if (!seen.add(path)) throw failure("技能包含重复路径");
      if (++count > 2000) throw failure("技能目录数量超限");
      const target = join(dir, entry), info = await fs.lstat(target);
      if (info.isSymbolicLink()) throw failure("技能包含链接，拒绝更新");
      if (info.isDirectory()) await walk(target, path + "/");
      else {
        if (!info.isFile() || info.size > 32 << 20 || (size += info.size) > 64 << 20 || Object.keys(result).length >= 1000) throw failure("技能文件数量或大小超限");
        result[path] = await fs.readFile(target);
      }
    }
  }
  await walk(root); return result;
}
