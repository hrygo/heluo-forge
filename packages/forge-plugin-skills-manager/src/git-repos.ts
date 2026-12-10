import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join, resolve } from "node:path";
import { createPortablePathSet, isPortableFileSegment, isSafeAncestorDirectory } from "./filesystem-paths.js";
import {
  parseGitRepoUrl,
  resolveGitRepoConfig,
  safeGitSubpath,
  summarizeGitRepoConfig,
  type AdmittedGitRepo,
  type ResolvedGitRepoConfig,
} from "./git-url.js";
import { isExpectedOperationError } from "./operation-errors.js";
import { parseSkillDoc } from "./skill-document.js";
import { isEnterpriseSkillName } from "./skill-policy.js";
import { estimateTokens, truncateCatalogDescription } from "./token-count.js";
import type { CodedError, Diagnostic, FileDigest, GitRepoConfig, Repository, RepositoryInput, RepositorySkill } from "./types.js";

const SKILL_DOC_SUFFIX = "/SKILL.md";
const EMPTY_CHECKOUT_PATTERN = "/.dsh-skills-manager-empty/**";
const DISK_PREFLIGHT_BYTES = 256 << 20;
const MAX_SKILLS_PER_REPO = 500;
const MAX_SKILL_DOC_BYTES = 256 << 10;
const MAX_SKILL_FILES = 1000;
const MAX_SKILL_FILE_BYTES = 32 << 20;
const MAX_SKILL_TOTAL_BYTES = 64 << 20;
const STALE_STAGE_AGE_MS = 3_600_000;
const MAX_GIT_STDOUT_BYTES = 16 << 20;
const MAX_GIT_STDERR_BYTES = 64 << 10;

const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function failure(message: string, code = "error.repo.invalid", statusCode = 400, params?: Record<string, unknown>): CodedError {
  return Object.assign(new Error(message), {
    code,
    statusCode,
    ...(params && typeof params === "object" && !Array.isArray(params) ? { params } : {}),
  });
}

export function abortedRepoFailure(): CodedError {
  return failure("仓库拉取已取消或插件已停用", "error.repo.cancelled", 499);
}

function isAbortedError(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (err as CodedError | undefined)?.code === "error.repo.cancelled";
}

function checkoutPatternFor(directory: string): string {
  return `/${directory.replace(/[[\]]/g, "\\$&")}/**`;
}

/**
 * 把仓库树路径换算成 git sparse-checkout (--no-cone) 规则，仅检出含 SKILL.md 的目录。
 * 根目录存在 SKILL.md 时返回 null（需要完整检出）；零技能时返回空哨兵规则以零 blob 退出。
 */
export function skillCheckoutPatterns(paths: string[], subdirectory = ""): string[] | null {
  const collected: string[] = [];
  for (const path of paths) {
    if (typeof path !== "string" || !path) continue;
    if (path === "SKILL.md") {
      if (!subdirectory) return null;
      continue;
    }
    if (!path.endsWith(SKILL_DOC_SUFFIX)) continue;
    const directory = path.slice(0, -SKILL_DOC_SUFFIX.length);
    if (!directory) continue;
    if (subdirectory && directory !== subdirectory && !directory.startsWith(`${subdirectory}/`)) continue;
    safeGitSubpath(directory);
    collected.push(directory);
  }
  if (!collected.length) return [EMPTY_CHECKOUT_PATTERN];
  const directories = [...new Set(collected)].sort();
  return directories
    .filter((directory) => !directories.some((other) => other !== directory && directory.startsWith(`${other}/`)))
    .map(checkoutPatternFor);
}

function mapGitError(stderr: string): CodedError {
  const low = stderr.toLowerCase();
  if (
    low.includes("could not read username") ||
    low.includes("terminal prompts disabled") ||
    low.includes("authentication failed") ||
    low.includes("permission denied") ||
    low.includes("invalid username or password") ||
    low.includes("http basic: access denied")
  ) {
    return failure("Git 仓库需要鉴权或无权访问，请确认仓库公开可访问", "error.repo.auth", 403);
  }
  if (
    low.includes("couldn't find remote ref") ||
    low.includes("unknown revision") ||
    low.includes("repository not found") ||
    low.includes("not found") ||
    low.includes("does not appear to be a git repository")
  ) {
    return failure("Git 仓库、分支或标签不存在", "error.repo.notFound", 404);
  }
  if (low.includes("timed out") || low.includes("operation timed out")) {
    return failure("Git 仓库请求超时，请检查网络后重试", "error.repo.timeout", 504);
  }
  if (
    low.includes("could not resolve host") ||
    low.includes("connection refused") ||
    low.includes("network is unreachable") ||
    low.includes("failed to connect") ||
    low.includes("ssl") ||
    low.includes("gnutls")
  ) {
    return failure("无法连接到 Git 仓库，请检查网络或主机策略", "error.repo.network", 502);
  }
  return failure("Git 仓库请求失败，请检查网络或仓库地址", "error.repo.network", 502);
}

function killProcessTree(child: ChildProcess, onDone?: () => void) {
  if (!child.pid) {
    onDone?.();
    return;
  }
  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true });
      if (onDone) {
        killer.once("error", onDone);
        killer.once("close", onDone);
      }
      return;
    } catch {
      child.kill("SIGKILL");
      onDone?.();
      return;
    }
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
  onDone?.();
}

async function getDirectorySize(dir: string): Promise<number> {
  let total = 0;
  async function walk(current: string) {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const info = await fs.lstat(full);
        total += info.size;
      }
    }
  }
  await walk(dir);
  return total;
}

async function rmWithRetry(target: string, retries = 10, delay = 50): Promise<void> {
  for (let i = 0; i < retries; i++) {
    try {
      await fs.rm(target, { recursive: true, force: true });
      return;
    } catch (caught) {
      const code = (caught as NodeJS.ErrnoException)?.code;
      if (i === retries - 1 || (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES")) throw caught;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return String(bytes);
  const units = ["B", "KiB", "MiB", "GiB"];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${unit === 0 || value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

async function ensureDiskSpace(dir: string, requiredBytes: number): Promise<void> {
  let free: number;
  try {
    const stats = await fs.statfs(dir);
    free = Number(stats.bavail) * Number(stats.bsize);
  } catch (caught) {
    if (isExpectedOperationError(caught)) return;
    return;
  }
  if (!Number.isFinite(free) || free >= requiredBytes) return;
  throw failure(
    `磁盘剩余空间不足（剩余 ${formatBytes(free)}，至少需要 ${formatBytes(requiredBytes)}）`,
    "error.repo.disk",
    507,
    { available: free, required: requiredBytes },
  );
}

interface RunGitOptions {
  timeoutMs: number;
  gitBinary: string;
  input?: string;
  quota?: { dir: string; limit: number };
  signal?: AbortSignal;
  allowFileProtocol?: boolean;
  /** 测试接缝：替换进程启动函数，用于确定性地驱动启动失败。 */
  launchProcess?: typeof spawn;
}

export type GitCommandRunner = (args: string[], cwd: string, options: RunGitOptions) => Promise<{ stdout: string; stderr: string }>;

const SAFE_HOOKS_PATH = process.platform === "win32" ? "NUL" : "/dev/null";

export function defaultGitRunner(args: string[], cwd: string, options: RunGitOptions): Promise<{ stdout: string; stderr: string }> {
  if (options.signal?.aborted) return Promise.reject(abortedRepoFailure());
  return new Promise((resolvePromise, rejectPromise) => {
    const hardenedArgs = [
      "-c", "protocol.ext.allow=never",
      ...(options.allowFileProtocol ? [] : ["-c", "protocol.file.allow=never"]),
      "-c", "protocol.ssh.allow=never",
      "-c", "core.symlinks=false",
      "-c", "core.autocrlf=false",
      "-c", "core.longpaths=true",
      "-c", "core.fsmonitor=false",
      "-c", `core.hooksPath=${SAFE_HOOKS_PATH}`,
      "-c", "submodule.recurse=false",
      "-c", "lfs.fetchexclude=*",
      "-c", "filter.lfs.smudge=",
      "-c", "filter.lfs.clean=",
      "-c", "filter.lfs.process=",
      "-c", "filter.lfs.required=false",
      "-c", "advice.detachedHead=false",
      "-c", "credential.helper=",
      "-c", "http.lowSpeedLimit=1000",
      "-c", "http.lowSpeedTime=30",
      ...args,
    ];
    const launch = options.launchProcess ?? spawn;
    const child = launch(options.gitBinary, hardenedArgs, {
      cwd,
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
        GIT_ASKPASS: "echo",
        LC_ALL: "C",
        LANGUAGE: "C",
      },
      stdio: (options.input === undefined ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"]) as ["ignore" | "pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    }) as ChildProcessWithoutNullStreams;

    let stdoutBytes = 0;
    const stdoutChunks: Buffer[] = [];
    let stderr = "";
    let killed = false;
    let aborted = false;
    let spawnFailed = false;
    let settled = false;
    let childClosed = false;
    let treeKilled = false;
    let abortTimer: ReturnType<typeof setTimeout> | undefined;

    if (options.input !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(options.input);
    }

    let measuring = false;
    const quota = options.quota;
    const watchdog = quota
      ? setInterval(() => {
          if (measuring || killed || settled) return;
          measuring = true;
          getDirectorySize(quota.dir).then(
            (size) => {
              measuring = false;
              if (killed || settled || size <= quota.limit) return;
              killed = true;
              killProcessTree(child);
              finishReject(
                failure("仓库临时下载体积过大（包含 Git 历史对象）", "error.repo.transientTooLarge", 413, {
                  limit: quota.limit,
                  actual: size,
                }),
              );
            },
            () => {
              measuring = false;
            },
          );
        }, 800)
      : undefined;

    const cleanup = () => {
      clearTimeout(timer);
      if (abortTimer) clearTimeout(abortTimer);
      if (watchdog) clearInterval(watchdog);
      options.signal?.removeEventListener("abort", onAbort);
    };
    const finishResolve = (value: { stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(value);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectPromise(err);
    };
    const maybeFinishAbort = () => {
      if (aborted && childClosed && treeKilled) finishReject(abortedRepoFailure());
    };
    const onAbort = () => {
      if (settled || aborted) return;
      aborted = true;
      killed = true;
      clearTimeout(timer);
      if (watchdog) clearInterval(watchdog);
      abortTimer = setTimeout(() => finishReject(abortedRepoFailure()), 2000);
      abortTimer.unref?.();
      killProcessTree(child, () => {
        treeKilled = true;
        maybeFinishAbort();
      });
    };

    child.stdout.on("data", (chunk: Buffer | string) => {
      if (killed || settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buf.length;
      if (stdoutBytes > MAX_GIT_STDOUT_BYTES) {
        killed = true;
        killProcessTree(child);
        finishReject(
          failure("Git 仓库输出体积超出安全上限", "error.repo.tooLarge", 413, {
            limit: MAX_GIT_STDOUT_BYTES,
            actual: stdoutBytes,
          }),
        );
        return;
      }
      stdoutChunks.push(buf);
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      if (killed || settled) return;
      stderr += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      // 保留尾部 64 KiB，避免 --progress 持续刷屏导致内存无界增长同时保留最终错误文本。
      if (stderr.length > MAX_GIT_STDERR_BYTES) {
        stderr = stderr.slice(-MAX_GIT_STDERR_BYTES);
      }
    });

    const timer = setTimeout(() => {
      if (settled || aborted) return;
      killed = true;
      killProcessTree(child);
      finishReject(failure("Git 仓库请求超时，请检查网络后重试", "error.repo.timeout", 504));
    }, options.timeoutMs);

    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();

    child.on("error", (err: NodeJS.ErrnoException) => {
      childClosed = true;
      // 未启动成功的进程仍会紧跟一个 "close"（code 为负数或 null）。若在此处之外
      // 结算该关闭事件，会与下方异步的 cwd 判定竞速，把启动失败误报成
      // error.repo.network。
      spawnFailed = true;
      if (aborted) {
        maybeFinishAbort();
        return;
      }
      if (killed) {
        cleanup();
        return;
      }
      if (err.code === "ENOENT") {
        // Node spawn 在 cwd 目录被并发移除时同样抛 ENOENT；先核对 cwd 存在性再判定是否缺少 Git。
        fs.lstat(cwd).then(
          (info) => {
            if (info.isDirectory() && !info.isSymbolicLink()) {
              finishReject(failure("未检测到 Git 命令行工具，请先安装 Git 后重试", "error.repo.noGit", 503));
            } else {
              finishReject(failure("仓库暂存目录已失效，请重试刷新", "error.repo.state", 409));
            }
          },
          () => finishReject(failure("仓库暂存目录已失效，请重试刷新", "error.repo.state", 409)),
        );
      } else {
        finishReject(failure("无法启动 Git 命令行工具", "error.repo.network", 502));
      }
    });

    child.on("close", (code) => {
      childClosed = true;
      if (aborted) {
        maybeFinishAbort();
        return;
      }
      if (killed) {
        cleanup();
        return;
      }
      // 失败原因已由 "error" 判定；这次关闭不携带输出，不能覆盖它。
      if (spawnFailed) return;
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      if (code === 0) finishResolve({ stdout, stderr });
      else finishReject(mapGitError(stderr || stdout));
    });
  });
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (caught) {
    if (caught instanceof TypeError && "code" in caught && caught.code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
      throw failure("技能文件内容不是有效 UTF-8 编码", "error.repo.invalid", 400);
    }
    throw caught;
  }
}

async function scanSkillsFromDirectory(dir: string, subdirectory = "", repoName = ""): Promise<RepositorySkill[]> {
  const normalizedSubdir = safeGitSubpath(subdirectory, true);
  const scanRoot = normalizedSubdir ? join(dir, ...normalizedSubdir.split("/")) : dir;
  const rootStat = await fs.lstat(scanRoot).catch(() => null);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];

  const skills: RepositorySkill[] = [];
  const skillDirs: string[] = [];

  // 阶段一：从限定子目录（或仓库根）发现含常规文件 SKILL.md 的技能目录；
  // 跳过仓库内非技能区域的符号链接与不可移植路径，避免无关文件（如 .claude 软链或文档）阻断合法技能扫描。
  async function discover(current: string, prefix: string) {
    const list = await fs.readdir(current, { withFileTypes: true });
    let hasSkillDoc = false;
    const subdirs: Array<{ full: string; rel: string }> = [];
    for (const item of list) {
      const full = join(current, item.name);
      const st = await fs.lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (item.name === "SKILL.md" && st.isFile()) {
        hasSkillDoc = true;
        continue;
      }
      if (!isPortableFileSegment(item.name)) continue;
      if (st.isDirectory()) {
        const rel = prefix ? `${prefix}/${item.name}` : item.name;
        subdirs.push({ full, rel });
      }
    }
    if (hasSkillDoc) skillDirs.push(prefix);
    for (const sub of subdirs) await discover(sub.full, sub.rel);
  }

  await discover(scanRoot, normalizedSubdir);

  // 阶段二：对每个命中的技能目录执行严格校验（禁止符号链接、非可移植路径、大小写/NFC 重复与超限资源）。
  for (const directory of skillDirs) {
    if (directory) safeGitSubpath(directory);
    if (skills.length >= MAX_SKILLS_PER_REPO) {
      throw failure("仓库内技能数量超出上限（最多 500 个）", "error.repo.invalid", 400);
    }
    const skillRoot = directory ? join(dir, ...directory.split("/")) : dir;
    const skillMdPath = join(skillRoot, "SKILL.md");
    const skillMdInfo = await fs.lstat(skillMdPath);
    if (skillMdInfo.isSymbolicLink() || !skillMdInfo.isFile()) {
      throw failure("SKILL.md 不是常规文件", "error.repo.invalid", 400);
    }
    if (skillMdInfo.size > MAX_SKILL_DOC_BYTES) {
      throw failure("SKILL.md 说明文件超出 256 KiB 限制", "error.repo.invalid", 400);
    }
    const bytes = await fs.readFile(skillMdPath);
    const parsed = parseSkillDoc(decodeUtf8(bytes));
    const declaredName = String(parsed.map.name || "").trim();
    const description = String(parsed.map.description || "").trim();

    const skillPathSet = createPortablePathSet();
    const digests: FileDigest[] = [];
    let skillTotalBytes = 0;

    async function walkSkill(curr: string, relPrefix = "") {
      const list = await fs.readdir(curr, { withFileTypes: true });
      for (const item of list) {
        if (!isPortableFileSegment(item.name)) {
          throw failure(`技能包含不安全或不可移植的路径名：${item.name}`, "error.repo.invalid", 400);
        }
        const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
        const full = join(curr, item.name);
        const st = await fs.lstat(full);
        if (st.isSymbolicLink()) {
          throw failure(`技能包含符号链接，已拒绝：${rel}`, "error.repo.invalid", 400);
        }
        if (!skillPathSet.add(rel)) {
          throw failure(`技能包含大小写或规范化重复路径：${rel}`, "error.repo.invalid", 400);
        }
        if (st.isDirectory()) {
          await walkSkill(full, rel);
        } else if (st.isFile()) {
          safeGitSubpath(rel);
          if (digests.length >= MAX_SKILL_FILES) {
            throw failure("单个技能文件数量超过 1000 个上限", "error.repo.invalid", 400);
          }
          if (st.size > MAX_SKILL_FILE_BYTES) {
            throw failure("技能单个文件超出 32 MiB 限制", "error.repo.tooLarge", 413);
          }
          skillTotalBytes += st.size;
          if (skillTotalBytes > MAX_SKILL_TOTAL_BYTES) {
            throw failure("单个技能资源合计超出 64 MiB 限制", "error.repo.tooLarge", 413);
          }
          const fileBytes = await fs.readFile(full);
          digests.push({ path: rel, hash: hash(fileBytes) });
        } else {
          throw failure(`技能包含非常规文件：${rel}`, "error.repo.invalid", 400);
        }
      }
    }

    await walkSkill(skillRoot);
    digests.sort((a, b) => a.path.localeCompare(b.path, "en"));

    const issues: Diagnostic[] = [];
    if (!parsed.hasFrontmatter) issues.push({ code: "diagnostic.frontmatter.missing" });
    if (!declaredName) issues.push({ code: "diagnostic.name.missing" });
    else if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(declaredName) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(declaredName) || declaredName.length > 64) {
      issues.push({ code: "diagnostic.name.invalid", params: { name: declaredName } });
    } else if (isEnterpriseSkillName(declaredName)) {
      issues.push({ code: "error.enterprise.reserved", params: { name: declaredName } });
    }
    if (!description) issues.push({ code: "diagnostic.description.missing" });

    const body = parsed.body.trim();
    skills.push({
      path: directory,
      files: digests,
      name: declaredName || directory.split("/").pop() || repoName,
      description,
      body,
      descriptionTokens: estimateTokens(truncateCatalogDescription(description)),
      bodyTokens: estimateTokens(body),
      documentHash: hash(bytes),
      valid: issues.length === 0,
      ...(issues.length ? { issues } : {}),
    });
  }

  return skills;
}

export interface GitRepoClientOptions {
  managerHomePath: () => string;
  signal?: AbortSignal;
  runner?: GitCommandRunner;
  diskPreflightBytes?: number;
  gitFetch?: (repo: Repository, destinationDir: string, options: { maxBytes: number; maxTransientBytes: number; timeoutMs: number; signal?: AbortSignal }) => Promise<{ commit: string }>;
  probeRemote?: (cloneUrl: string, options: { timeoutMs: number; signal?: AbortSignal }) => Promise<void>;
}

/** Git 仓库传输、缓存与技能扫描轴（不持有 repositories.json 写入权，不 import 其他 Host 轴）。 */
export function createGitRepoClient(rawConfig?: GitRepoConfig, options: GitRepoClientOptions = { managerHomePath: () => "" }) {
  let cachedConfig: ResolvedGitRepoConfig | undefined;
  let configFailure: CodedError | undefined;
  try {
    cachedConfig = resolveGitRepoConfig(rawConfig);
  } catch (caught) {
    if (!isExpectedOperationError(caught)) throw caught;
    configFailure = caught;
  }

  const runner = options.runner ?? defaultGitRunner;

  function settings(): ResolvedGitRepoConfig {
    if (configFailure) throw configFailure;
    return cachedConfig!;
  }

  function assertEnabled(): ResolvedGitRepoConfig {
    const cfg = settings();
    if (!cfg.enabled) throw failure("Git 技能仓库功能已按配置停用", "error.repo.disabled", 503);
    return cfg;
  }

  function combinedSignal(requestSignal?: AbortSignal): AbortSignal | undefined {
    if (options.signal && requestSignal) return AbortSignal.any([options.signal, requestSignal]);
    return requestSignal ?? options.signal;
  }

  async function cacheDirectory(): Promise<string> {
    const home = resolve(options.managerHomePath());
    await fs.mkdir(home, { recursive: true });
    const homeInfo = await fs.lstat(home);
    if (!(await isSafeAncestorDirectory(home, homeInfo))) {
      throw failure("缓存根目录不安全", "error.repo.state", 500);
    }
    const dir = join(home, "repository-cache");
    await fs.mkdir(dir, { recursive: true });
    const dirInfo = await fs.lstat(dir);
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
      throw failure("仓库缓存目录不安全", "error.repo.state", 500);
    }
    return dir;
  }

  function parseAndAdmit(input: RepositoryInput): AdmittedGitRepo {
    assertEnabled();
    return parseGitRepoUrl(input);
  }

  function cloneUrlOf(repo: Pick<Repository, "owner" | "name" | "ref" | "subdirectory" | "url">): AdmittedGitRepo {
    return parseAndAdmit({ url: repo.url || `${repo.owner}/${repo.name}`, ref: repo.ref, subdirectory: repo.subdirectory });
  }

  async function probe(cloneUrl: string, requestSignal?: AbortSignal): Promise<void> {
    const cfg = assertEnabled();
    const signal = combinedSignal(requestSignal);
    if (signal?.aborted) throw abortedRepoFailure();
    if (options.probeRemote) {
      await options.probeRemote(cloneUrl, { timeoutMs: cfg.probeTimeoutMs, signal });
      return;
    }
    await runner(["ls-remote", "--heads", "--tags", "-q", "--", cloneUrl], process.cwd(), {
      timeoutMs: cfg.probeTimeoutMs,
      gitBinary: cfg.binaryPath,
      signal,
    });
  }

  async function fetchRepositoryToStage(repo: Repository, stageDir: string, signal?: AbortSignal): Promise<{ commit: string }> {
    const cfg = assertEnabled();
    if (signal?.aborted) throw abortedRepoFailure();
    const admitted = cloneUrlOf(repo);
    if (options.gitFetch) {
      return options.gitFetch(repo, stageDir, {
        maxBytes: cfg.maxRepositoryBytes,
        maxTransientBytes: cfg.maxTransientBytes,
        timeoutMs: cfg.timeoutMs,
        signal,
      });
    }

    const deadline = Date.now() + cfg.timeoutMs;
    const remainingOptions = (): RunGitOptions => {
      if (signal?.aborted) throw abortedRepoFailure();
      const remain = deadline - Date.now();
      if (remain <= 0) throw failure("Git 仓库请求超时，请检查网络后重试", "error.repo.timeout", 504);
      return {
        timeoutMs: remain,
        gitBinary: cfg.binaryPath,
        quota: { dir: stageDir, limit: cfg.maxTransientBytes },
        signal,
      };
    };

    const ref = repo.ref && repo.ref !== "HEAD" ? repo.ref : "HEAD";
    await fs.mkdir(stageDir, { recursive: true });
    await ensureDiskSpace(stageDir, options.diskPreflightBytes ?? Math.min(cfg.maxTransientBytes, DISK_PREFLIGHT_BYTES));

    try {
      await runner(["init", "-q"], stageDir, remainingOptions());
      await runner(["remote", "add", "origin", admitted.cloneUrl], stageDir, remainingOptions());

      const refsToTry = ref === "HEAD" ? ["HEAD"] : [`refs/heads/${ref}`, `refs/tags/${ref}`, ref];
      let fetched = false;
      let filtered = false;
      let lastError: unknown;

      for (const candidateRef of refsToTry) {
        try {
          await runner(["fetch", "--progress", "--depth", "1", "--no-tags", "--filter=blob:none", "--", "origin", candidateRef], stageDir, remainingOptions());
          fetched = true;
          filtered = true;
          break;
        } catch (err) {
          if (isAbortedError(err, signal) || (err as CodedError)?.code === "error.repo.noGit" || (err as CodedError)?.code === "error.repo.auth" || (err as CodedError)?.code === "error.repo.transientTooLarge" || (err as CodedError)?.code === "error.repo.timeout") throw err;
          lastError = err;
          try {
            await runner(["fetch", "--progress", "--depth", "1", "--no-tags", "--", "origin", candidateRef], stageDir, remainingOptions());
            fetched = true;
            break;
          } catch (err2) {
            if (isAbortedError(err2, signal) || (err2 as CodedError)?.code === "error.repo.noGit" || (err2 as CodedError)?.code === "error.repo.auth" || (err2 as CodedError)?.code === "error.repo.transientTooLarge" || (err2 as CodedError)?.code === "error.repo.timeout") throw err2;
            lastError = err2;
            if (candidateRef === refsToTry[refsToTry.length - 1]) {
              try {
                await runner(["fetch", "--progress", "--no-tags", "--", "origin", candidateRef], stageDir, remainingOptions());
                fetched = true;
              } catch (err3) {
                const code3 = (err3 as CodedError)?.code;
                if (
                  isAbortedError(err3, signal) ||
                  code3 === "error.repo.noGit" ||
                  code3 === "error.repo.auth" ||
                  code3 === "error.repo.transientTooLarge" ||
                  code3 === "error.repo.timeout"
                ) {
                  throw err3;
                }
                throw err2;
              }
            }
          }
        }
      }
      if (!fetched) throw lastError || failure("Git 分支或标签不存在", "error.repo.notFound", 404);

      const { stdout: commitOut } = await runner(["rev-parse", "FETCH_HEAD^{commit}"], stageDir, remainingOptions());
      const commit = commitOut.trim();
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) {
        throw failure("无法解析仓库提交版本号", "error.repo.network", 502);
      }

      if (!filtered) {
        const { stdout: sizeOut } = await runner(["ls-tree", "-r", "-l", "-z", "--", "FETCH_HEAD"], stageDir, remainingOptions());
        let totalBlobBytes = 0;
        for (const record of sizeOut.split("\0")) {
          const match = /^\d{6} blob [0-9a-f]{40,64}\s+(\d+)\t/.exec(record);
          if (match) totalBlobBytes += Number(match[1]);
        }
        if (totalBlobBytes > cfg.maxRepositoryBytes) {
          throw failure("仓库超过大小限制", "error.repo.tooLarge", 413, { limit: cfg.maxRepositoryBytes, actual: totalBlobBytes });
        }
      }

      const { stdout: listOut } = await runner(["ls-tree", "-r", "-z", "--name-only", "--", "FETCH_HEAD"], stageDir, remainingOptions());
      const patterns = skillCheckoutPatterns(listOut.split("\0").filter(Boolean), repo.subdirectory);
      if (patterns) {
        try {
          await runner(["sparse-checkout", "set", "--no-cone", "--stdin"], stageDir, {
            ...remainingOptions(),
            input: `${patterns.join("\n")}\n`,
          });
        } catch (err) {
          const code = (err as CodedError)?.code;
          // sparse-checkout 为纯本地子命令，旧版 Git 不支持时会经 mapGitError 落入默认 error.repo.network；
          // 仅对取消、缺 git、超时或体积超限透传，其余按不支持 sparse-checkout 清理半写配置并退回完整检出。
          if (isAbortedError(err, signal) || code === "error.repo.noGit" || code === "error.repo.timeout" || code === "error.repo.transientTooLarge") throw err;
          // 兼容不支持 sparse-checkout 子命令的旧版 Git：清理半写配置并退回完整检出。
          for (const key of ["core.sparseCheckout", "core.sparseCheckoutCone"]) {
            await runner(["config", "--unset-all", key], stageDir, remainingOptions()).catch(() => undefined);
          }
          await fs.rm(join(stageDir, ".git", "info", "sparse-checkout"), { force: true }).catch(() => undefined);
        }
      }

      await runner(["checkout", "-q", "FETCH_HEAD"], stageDir, remainingOptions());
      if (signal?.aborted) throw abortedRepoFailure();

      const rawSize = await getDirectorySize(stageDir);
      if (rawSize > cfg.maxTransientBytes) {
        throw failure("仓库临时下载体积过大（包含 Git 历史对象）", "error.repo.transientTooLarge", 413, {
          limit: cfg.maxTransientBytes,
          actual: rawSize,
        });
      }

      await rmWithRetry(join(stageDir, ".git"));
      if (signal?.aborted) throw abortedRepoFailure();

      const totalSize = await getDirectorySize(stageDir);
      if (totalSize > cfg.maxRepositoryBytes) {
        throw failure("仓库超过大小限制", "error.repo.tooLarge", 413, {
          limit: cfg.maxRepositoryBytes,
          actual: totalSize,
        });
      }

      return { commit };
    } catch (caught) {
      await rmWithRetry(stageDir).catch(() => undefined);
      throw caught;
    }
  }

  async function fetchAndScan(repo: Repository, requestSignal?: AbortSignal): Promise<{ commit: string; skills: RepositorySkill[]; stageDir: string }> {
    assertEnabled();
    const signal = combinedSignal(requestSignal);
    if (signal?.aborted) throw abortedRepoFailure();
    const dir = await cacheDirectory();
    const stageDir = join(dir, `.stage-${repo.id}-${randomUUID()}`);
    try {
      const { commit } = await fetchRepositoryToStage(repo, stageDir, signal);
      if (signal?.aborted) throw abortedRepoFailure();
      const skills = await scanSkillsFromDirectory(stageDir, repo.subdirectory, repo.name);
      if (signal?.aborted) throw abortedRepoFailure();
      return { commit, skills, stageDir };
    } catch (caught) {
      await rmWithRetry(stageDir).catch(() => undefined);
      throw caught;
    }
  }

  function assertValidRepoId(repoId: string): void {
    if (typeof repoId !== "string" || !/^[a-f0-9]{24}$/.test(repoId)) {
      throw failure("仓库标识无效", "error.repo.invalid", 400);
    }
  }

  function assertValidCommit(commit: string | null | undefined): asserts commit is string {
    if (typeof commit !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) {
      throw failure("仓库尚未扫描或提交哈希无效，请刷新仓库", "error.repo.cacheMissing", 409);
    }
  }

  async function commitStage(repoId: string, commit: string, stageDir: string): Promise<void> {
    assertValidRepoId(repoId);
    assertValidCommit(commit);
    const dir = await cacheDirectory();
    const targetDir = join(dir, `${repoId}-${commit}`);
    const hasStage = await fs.lstat(stageDir).then((s) => s.isDirectory() && !s.isSymbolicLink(), () => false);
    if (hasStage) {
      const displaced = join(dir, `.old-${repoId}-${randomUUID()}`);
      const hadTarget = await fs.lstat(targetDir).then(() => true, () => false);
      if (hadTarget) {
        await fs.rename(targetDir, displaced).catch(() => rmWithRetry(targetDir).catch(() => undefined));
      }
      await fs.rename(stageDir, targetDir);
      if (hadTarget) await rmWithRetry(displaced).catch(() => undefined);
    }
    const keepDir = `${repoId}-${commit}`;
    const now = Date.now();
    // 仅清理当前仓库的旧 commit 缓存与超过陈旧阈值的历史暂存目录，绝不删除同仓库并发中的活跃 .stage-*。
    for (const name of await fs.readdir(dir)) {
      if (name.startsWith(`${repoId}-`) && name !== keepDir) {
        await rmWithRetry(join(dir, name)).catch(() => undefined);
      } else if (name.startsWith(".stage-") || name.startsWith(".old-")) {
        const st = await fs.lstat(join(dir, name)).catch(() => null);
        if (st && now - st.mtimeMs > STALE_STAGE_AGE_MS) {
          await rmWithRetry(join(dir, name)).catch(() => undefined);
        }
      }
    }
  }

  async function discardStage(stageDir: string): Promise<void> {
    await rmWithRetry(stageDir).catch(() => undefined);
  }

  async function removeCache(repoId: string): Promise<void> {
    assertValidRepoId(repoId);
    let dir: string;
    try {
      dir = await cacheDirectory();
    } catch (caught) {
      if (isExpectedOperationError(caught)) return;
      throw caught;
    }
    for (const name of await fs.readdir(dir)) {
      if (name.startsWith(`${repoId}-`) || name.startsWith(`.stage-${repoId}-`) || name.startsWith(`.old-${repoId}-`)) {
        await rmWithRetry(join(dir, name)).catch(() => undefined);
      }
    }
  }

  async function readCachedSkill(
    repo: Repository,
    skill: RepositorySkill,
    skillPath: string,
  ): Promise<{ entries: Array<{ path: string; data: string }>; raw: Record<string, Uint8Array>; files: FileDigest[] }> {
    assertValidRepoId(repo.id);
    assertValidCommit(repo.commit);
    const safeSkillPath = safeGitSubpath(skillPath, true);
    const dir = await cacheDirectory();
    const repoDir = join(dir, `${repo.id}-${repo.commit}`);
    const info = await fs.lstat(repoDir).catch(() => null);
    if (!info || !info.isDirectory() || info.isSymbolicLink()) {
      throw failure("仓库本地缓存缺失或已失效，请刷新该仓库后重试", "error.repo.cacheMissing", 409);
    }
    const targetBase = safeSkillPath ? join(repoDir, ...safeSkillPath.split("/")) : repoDir;
    const baseInfo = await fs.lstat(targetBase).catch(() => null);
    if (!baseInfo || !baseInfo.isDirectory() || baseInfo.isSymbolicLink()) {
      throw failure("仓库技能缓存已失效，请刷新该仓库后重试", "error.repo.cacheMissing", 409);
    }
    const raw: Record<string, Uint8Array> = Object.create(null);
    const seen = createPortablePathSet();
    let totalBytes = 0;

    async function walk(curr: string, relPrefix = "") {
      const items = await fs.readdir(curr, { withFileTypes: true });
      for (const item of items) {
        if (!isPortableFileSegment(item.name)) {
          throw failure("仓库技能包含不安全文件名", "error.repo.invalid", 400);
        }
        const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
        if (!seen.add(rel)) {
          throw failure("仓库技能包含重复路径", "error.repo.invalid", 400);
        }
        const full = join(curr, item.name);
        const st = await fs.lstat(full);
        if (st.isSymbolicLink()) {
          throw failure("仓库技能包含符号链接", "error.repo.invalid", 400);
        }
        if (st.isDirectory()) {
          await walk(full, rel);
        } else if (st.isFile()) {
          if (st.size > MAX_SKILL_FILE_BYTES) throw failure("技能文件过大", "error.repo.tooLarge", 413);
          totalBytes += st.size;
          if (totalBytes > MAX_SKILL_TOTAL_BYTES || Object.keys(raw).length >= MAX_SKILL_FILES) {
            throw failure("技能文件数量或大小超限", "error.repo.tooLarge", 413);
          }
          raw[rel] = await fs.readFile(full);
        }
      }
    }

    try {
      await walk(targetBase);
    } catch (caught) {
      const code = (caught as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        throw failure("仓库本地缓存已变更或失效，请刷新该仓库后重试", "error.repo.cacheMissing", 409);
      }
      throw caught;
    }
    const docBytes = raw["SKILL.md"];
    if (!docBytes || hash(docBytes) !== skill.documentHash) {
      throw failure("仓库技能内容与扫描版本不一致，请刷新该仓库后重试", "error.repo.cacheMissing", 409);
    }
    const sortedPaths = Object.keys(raw).sort((a, b) => a.localeCompare(b, "en"));
    const files: FileDigest[] = sortedPaths.map((p) => ({ path: p, hash: hash(raw[p]) }));
    const entries = sortedPaths.map((p) => ({ path: p, data: Buffer.from(raw[p]).toString("base64") }));
    return { entries, raw, files };
  }

  return {
    configSummary: () => summarizeGitRepoConfig(settings()),
    assertReady: () => { assertEnabled(); },
    parseAndAdmit,
    cloneUrlOf,
    probe,
    fetchAndScan,
    commitStage,
    discardStage,
    removeCache,
    readCachedSkill,
  };
}
