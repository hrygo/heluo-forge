import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join, resolve } from "node:path";
import { createPortablePathSet, isPortableFileSegment, isSafeAncestorDirectory } from "./filesystem-paths.js";
import {
  parseGitRepoUrl,
  resolveGitRepoConfig,
  safeGitSubpath,
  summarizeGitRepoConfig
} from "./git-url.js";
import { isExpectedOperationError } from "./operation-errors.js";
import { parseSkillDoc } from "./skill-document.js";
import { isEnterpriseSkillName } from "./skill-policy.js";
import { estimateTokens, truncateCatalogDescription } from "./token-count.js";
const SKILL_DOC_SUFFIX = "/SKILL.md";
const EMPTY_CHECKOUT_PATTERN = "/.dsh-skills-manager-empty/**";
const DISK_PREFLIGHT_BYTES = 256 << 20;
const MAX_SKILLS_PER_REPO = 500;
const MAX_SKILL_DOC_BYTES = 256 << 10;
const MAX_SKILL_FILES = 1e3;
const MAX_SKILL_FILE_BYTES = 32 << 20;
const MAX_SKILL_TOTAL_BYTES = 64 << 20;
const STALE_STAGE_AGE_MS = 36e5;
const MAX_GIT_STDOUT_BYTES = 16 << 20;
const MAX_GIT_STDERR_BYTES = 64 << 10;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function failure(message, code = "error.repo.invalid", statusCode = 400, params) {
  return Object.assign(new Error(message), {
    code,
    statusCode,
    ...params && typeof params === "object" && !Array.isArray(params) ? { params } : {}
  });
}
function abortedRepoFailure() {
  return failure("\u4ED3\u5E93\u62C9\u53D6\u5DF2\u53D6\u6D88\u6216\u63D2\u4EF6\u5DF2\u505C\u7528", "error.repo.cancelled", 499);
}
function isAbortedError(err, signal) {
  return Boolean(signal?.aborted) || err?.code === "error.repo.cancelled";
}
function checkoutPatternFor(directory) {
  return `/${directory.replace(/[[\]]/g, "\\$&")}/**`;
}
function skillCheckoutPatterns(paths, subdirectory = "") {
  const collected = [];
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
  return directories.filter((directory) => !directories.some((other) => other !== directory && directory.startsWith(`${other}/`))).map(checkoutPatternFor);
}
function mapGitError(stderr) {
  const low = stderr.toLowerCase();
  if (low.includes("could not read username") || low.includes("terminal prompts disabled") || low.includes("authentication failed") || low.includes("permission denied") || low.includes("invalid username or password") || low.includes("http basic: access denied")) {
    return failure("Git \u4ED3\u5E93\u9700\u8981\u9274\u6743\u6216\u65E0\u6743\u8BBF\u95EE\uFF0C\u8BF7\u786E\u8BA4\u4ED3\u5E93\u516C\u5F00\u53EF\u8BBF\u95EE", "error.repo.auth", 403);
  }
  if (low.includes("couldn't find remote ref") || low.includes("unknown revision") || low.includes("repository not found") || low.includes("not found") || low.includes("does not appear to be a git repository")) {
    return failure("Git \u4ED3\u5E93\u3001\u5206\u652F\u6216\u6807\u7B7E\u4E0D\u5B58\u5728", "error.repo.notFound", 404);
  }
  if (low.includes("timed out") || low.includes("operation timed out")) {
    return failure("Git \u4ED3\u5E93\u8BF7\u6C42\u8D85\u65F6\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5", "error.repo.timeout", 504);
  }
  if (low.includes("could not resolve host") || low.includes("connection refused") || low.includes("network is unreachable") || low.includes("failed to connect") || low.includes("ssl") || low.includes("gnutls")) {
    return failure("\u65E0\u6CD5\u8FDE\u63A5\u5230 Git \u4ED3\u5E93\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u4E3B\u673A\u7B56\u7565", "error.repo.network", 502);
  }
  return failure("Git \u4ED3\u5E93\u8BF7\u6C42\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u4ED3\u5E93\u5730\u5740", "error.repo.network", 502);
}
function killProcessTree(child, onDone) {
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
async function getDirectorySize(dir) {
  let total = 0;
  async function walk(current) {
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
async function rmWithRetry(target, retries = 10, delay = 50) {
  for (let i = 0; i < retries; i++) {
    try {
      await fs.rm(target, { recursive: true, force: true });
      return;
    } catch (caught) {
      const code = caught?.code;
      if (i === retries - 1 || code !== "EBUSY" && code !== "EPERM" && code !== "EACCES") throw caught;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return String(bytes);
  const units = ["B", "KiB", "MiB", "GiB"];
  let value = bytes, unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 || value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
async function ensureDiskSpace(dir, requiredBytes) {
  let free;
  try {
    const stats = await fs.statfs(dir);
    free = Number(stats.bavail) * Number(stats.bsize);
  } catch (caught) {
    if (isExpectedOperationError(caught)) return;
    return;
  }
  if (!Number.isFinite(free) || free >= requiredBytes) return;
  throw failure(
    `\u78C1\u76D8\u5269\u4F59\u7A7A\u95F4\u4E0D\u8DB3\uFF08\u5269\u4F59 ${formatBytes(free)}\uFF0C\u81F3\u5C11\u9700\u8981 ${formatBytes(requiredBytes)}\uFF09`,
    "error.repo.disk",
    507,
    { available: free, required: requiredBytes }
  );
}
const SAFE_HOOKS_PATH = process.platform === "win32" ? "NUL" : "/dev/null";
function defaultGitRunner(args, cwd, options) {
  if (options.signal?.aborted) return Promise.reject(abortedRepoFailure());
  return new Promise((resolvePromise, rejectPromise) => {
    const hardenedArgs = [
      "-c",
      "protocol.ext.allow=never",
      ...options.allowFileProtocol ? [] : ["-c", "protocol.file.allow=never"],
      "-c",
      "protocol.ssh.allow=never",
      "-c",
      "core.symlinks=false",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.longpaths=true",
      "-c",
      "core.fsmonitor=false",
      "-c",
      `core.hooksPath=${SAFE_HOOKS_PATH}`,
      "-c",
      "submodule.recurse=false",
      "-c",
      "lfs.fetchexclude=*",
      "-c",
      "filter.lfs.smudge=",
      "-c",
      "filter.lfs.clean=",
      "-c",
      "filter.lfs.process=",
      "-c",
      "filter.lfs.required=false",
      "-c",
      "advice.detachedHead=false",
      "-c",
      "credential.helper=",
      "-c",
      "http.lowSpeedLimit=1000",
      "-c",
      "http.lowSpeedTime=30",
      ...args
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
        LANGUAGE: "C"
      },
      stdio: options.input === void 0 ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32"
    });
    let stdoutBytes = 0;
    const stdoutChunks = [];
    let stderr = "";
    let killed = false;
    let aborted = false;
    let spawnFailed = false;
    let settled = false;
    let childClosed = false;
    let treeKilled = false;
    let abortTimer;
    if (options.input !== void 0 && child.stdin) {
      child.stdin.on("error", () => void 0);
      child.stdin.end(options.input);
    }
    let measuring = false;
    const quota = options.quota;
    const watchdog = quota ? setInterval(() => {
      if (measuring || killed || settled) return;
      measuring = true;
      getDirectorySize(quota.dir).then(
        (size) => {
          measuring = false;
          if (killed || settled || size <= quota.limit) return;
          killed = true;
          killProcessTree(child);
          finishReject(
            failure("\u4ED3\u5E93\u4E34\u65F6\u4E0B\u8F7D\u4F53\u79EF\u8FC7\u5927\uFF08\u5305\u542B Git \u5386\u53F2\u5BF9\u8C61\uFF09", "error.repo.transientTooLarge", 413, {
              limit: quota.limit,
              actual: size
            })
          );
        },
        () => {
          measuring = false;
        }
      );
    }, 800) : void 0;
    const cleanup = () => {
      clearTimeout(timer);
      if (abortTimer) clearTimeout(abortTimer);
      if (watchdog) clearInterval(watchdog);
      options.signal?.removeEventListener("abort", onAbort);
    };
    const finishResolve = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(value);
    };
    const finishReject = (err) => {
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
      abortTimer = setTimeout(() => finishReject(abortedRepoFailure()), 2e3);
      abortTimer.unref?.();
      killProcessTree(child, () => {
        treeKilled = true;
        maybeFinishAbort();
      });
    };
    child.stdout.on("data", (chunk) => {
      if (killed || settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buf.length;
      if (stdoutBytes > MAX_GIT_STDOUT_BYTES) {
        killed = true;
        killProcessTree(child);
        finishReject(
          failure("Git \u4ED3\u5E93\u8F93\u51FA\u4F53\u79EF\u8D85\u51FA\u5B89\u5168\u4E0A\u9650", "error.repo.tooLarge", 413, {
            limit: MAX_GIT_STDOUT_BYTES,
            actual: stdoutBytes
          })
        );
        return;
      }
      stdoutChunks.push(buf);
    });
    child.stderr.on("data", (chunk) => {
      if (killed || settled) return;
      stderr += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (stderr.length > MAX_GIT_STDERR_BYTES) {
        stderr = stderr.slice(-MAX_GIT_STDERR_BYTES);
      }
    });
    const timer = setTimeout(() => {
      if (settled || aborted) return;
      killed = true;
      killProcessTree(child);
      finishReject(failure("Git \u4ED3\u5E93\u8BF7\u6C42\u8D85\u65F6\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5", "error.repo.timeout", 504));
    }, options.timeoutMs);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    child.on("error", (err) => {
      childClosed = true;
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
        fs.lstat(cwd).then(
          (info) => {
            if (info.isDirectory() && !info.isSymbolicLink()) {
              finishReject(failure("\u672A\u68C0\u6D4B\u5230 Git \u547D\u4EE4\u884C\u5DE5\u5177\uFF0C\u8BF7\u5148\u5B89\u88C5 Git \u540E\u91CD\u8BD5", "error.repo.noGit", 503));
            } else {
              finishReject(failure("\u4ED3\u5E93\u6682\u5B58\u76EE\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u8BD5\u5237\u65B0", "error.repo.state", 409));
            }
          },
          () => finishReject(failure("\u4ED3\u5E93\u6682\u5B58\u76EE\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u8BD5\u5237\u65B0", "error.repo.state", 409))
        );
      } else {
        finishReject(failure("\u65E0\u6CD5\u542F\u52A8 Git \u547D\u4EE4\u884C\u5DE5\u5177", "error.repo.network", 502));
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
      if (spawnFailed) return;
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      if (code === 0) finishResolve({ stdout, stderr });
      else finishReject(mapGitError(stderr || stdout));
    });
  });
}
function decodeUtf8(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (caught) {
    if (caught instanceof TypeError && "code" in caught && caught.code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
      throw failure("\u6280\u80FD\u6587\u4EF6\u5185\u5BB9\u4E0D\u662F\u6709\u6548 UTF-8 \u7F16\u7801", "error.repo.invalid", 400);
    }
    throw caught;
  }
}
async function scanSkillsFromDirectory(dir, subdirectory = "", repoName = "") {
  const normalizedSubdir = safeGitSubpath(subdirectory, true);
  const scanRoot = normalizedSubdir ? join(dir, ...normalizedSubdir.split("/")) : dir;
  const rootStat = await fs.lstat(scanRoot).catch(() => null);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];
  const skills = [];
  const skillDirs = [];
  async function discover(current, prefix) {
    const list = await fs.readdir(current, { withFileTypes: true });
    let hasSkillDoc = false;
    const subdirs = [];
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
  for (const directory of skillDirs) {
    if (directory) safeGitSubpath(directory);
    if (skills.length >= MAX_SKILLS_PER_REPO) {
      throw failure("\u4ED3\u5E93\u5185\u6280\u80FD\u6570\u91CF\u8D85\u51FA\u4E0A\u9650\uFF08\u6700\u591A 500 \u4E2A\uFF09", "error.repo.invalid", 400);
    }
    const skillRoot = directory ? join(dir, ...directory.split("/")) : dir;
    const skillMdPath = join(skillRoot, "SKILL.md");
    const skillMdInfo = await fs.lstat(skillMdPath);
    if (skillMdInfo.isSymbolicLink() || !skillMdInfo.isFile()) {
      throw failure("SKILL.md \u4E0D\u662F\u5E38\u89C4\u6587\u4EF6", "error.repo.invalid", 400);
    }
    if (skillMdInfo.size > MAX_SKILL_DOC_BYTES) {
      throw failure("SKILL.md \u8BF4\u660E\u6587\u4EF6\u8D85\u51FA 256 KiB \u9650\u5236", "error.repo.invalid", 400);
    }
    const bytes = await fs.readFile(skillMdPath);
    const parsed = parseSkillDoc(decodeUtf8(bytes));
    const declaredName = String(parsed.map.name || "").trim();
    const description = String(parsed.map.description || "").trim();
    const skillPathSet = createPortablePathSet();
    const digests = [];
    let skillTotalBytes = 0;
    async function walkSkill(curr, relPrefix = "") {
      const list = await fs.readdir(curr, { withFileTypes: true });
      for (const item of list) {
        if (!isPortableFileSegment(item.name)) {
          throw failure(`\u6280\u80FD\u5305\u542B\u4E0D\u5B89\u5168\u6216\u4E0D\u53EF\u79FB\u690D\u7684\u8DEF\u5F84\u540D\uFF1A${item.name}`, "error.repo.invalid", 400);
        }
        const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
        const full = join(curr, item.name);
        const st = await fs.lstat(full);
        if (st.isSymbolicLink()) {
          throw failure(`\u6280\u80FD\u5305\u542B\u7B26\u53F7\u94FE\u63A5\uFF0C\u5DF2\u62D2\u7EDD\uFF1A${rel}`, "error.repo.invalid", 400);
        }
        if (!skillPathSet.add(rel)) {
          throw failure(`\u6280\u80FD\u5305\u542B\u5927\u5C0F\u5199\u6216\u89C4\u8303\u5316\u91CD\u590D\u8DEF\u5F84\uFF1A${rel}`, "error.repo.invalid", 400);
        }
        if (st.isDirectory()) {
          await walkSkill(full, rel);
        } else if (st.isFile()) {
          safeGitSubpath(rel);
          if (digests.length >= MAX_SKILL_FILES) {
            throw failure("\u5355\u4E2A\u6280\u80FD\u6587\u4EF6\u6570\u91CF\u8D85\u8FC7 1000 \u4E2A\u4E0A\u9650", "error.repo.invalid", 400);
          }
          if (st.size > MAX_SKILL_FILE_BYTES) {
            throw failure("\u6280\u80FD\u5355\u4E2A\u6587\u4EF6\u8D85\u51FA 32 MiB \u9650\u5236", "error.repo.tooLarge", 413);
          }
          skillTotalBytes += st.size;
          if (skillTotalBytes > MAX_SKILL_TOTAL_BYTES) {
            throw failure("\u5355\u4E2A\u6280\u80FD\u8D44\u6E90\u5408\u8BA1\u8D85\u51FA 64 MiB \u9650\u5236", "error.repo.tooLarge", 413);
          }
          const fileBytes = await fs.readFile(full);
          digests.push({ path: rel, hash: hash(fileBytes) });
        } else {
          throw failure(`\u6280\u80FD\u5305\u542B\u975E\u5E38\u89C4\u6587\u4EF6\uFF1A${rel}`, "error.repo.invalid", 400);
        }
      }
    }
    await walkSkill(skillRoot);
    digests.sort((a, b) => a.path.localeCompare(b.path, "en"));
    const issues = [];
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
      ...issues.length ? { issues } : {}
    });
  }
  return skills;
}
function createGitRepoClient(rawConfig, options = { managerHomePath: () => "" }) {
  let cachedConfig;
  let configFailure;
  try {
    cachedConfig = resolveGitRepoConfig(rawConfig);
  } catch (caught) {
    if (!isExpectedOperationError(caught)) throw caught;
    configFailure = caught;
  }
  const runner = options.runner ?? defaultGitRunner;
  function settings() {
    if (configFailure) throw configFailure;
    return cachedConfig;
  }
  function assertEnabled() {
    const cfg = settings();
    if (!cfg.enabled) throw failure("Git \u6280\u80FD\u4ED3\u5E93\u529F\u80FD\u5DF2\u6309\u914D\u7F6E\u505C\u7528", "error.repo.disabled", 503);
    return cfg;
  }
  function combinedSignal(requestSignal) {
    if (options.signal && requestSignal) return AbortSignal.any([options.signal, requestSignal]);
    return requestSignal ?? options.signal;
  }
  async function cacheDirectory() {
    const home = resolve(options.managerHomePath());
    await fs.mkdir(home, { recursive: true });
    const homeInfo = await fs.lstat(home);
    if (!await isSafeAncestorDirectory(home, homeInfo)) {
      throw failure("\u7F13\u5B58\u6839\u76EE\u5F55\u4E0D\u5B89\u5168", "error.repo.state", 500);
    }
    const dir = join(home, "repository-cache");
    await fs.mkdir(dir, { recursive: true });
    const dirInfo = await fs.lstat(dir);
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
      throw failure("\u4ED3\u5E93\u7F13\u5B58\u76EE\u5F55\u4E0D\u5B89\u5168", "error.repo.state", 500);
    }
    return dir;
  }
  function parseAndAdmit(input) {
    assertEnabled();
    return parseGitRepoUrl(input);
  }
  function cloneUrlOf(repo) {
    return parseAndAdmit({ url: repo.url || `${repo.owner}/${repo.name}`, ref: repo.ref, subdirectory: repo.subdirectory });
  }
  async function probe(cloneUrl, requestSignal) {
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
      signal
    });
  }
  async function fetchRepositoryToStage(repo, stageDir, signal) {
    const cfg = assertEnabled();
    if (signal?.aborted) throw abortedRepoFailure();
    const admitted = cloneUrlOf(repo);
    if (options.gitFetch) {
      return options.gitFetch(repo, stageDir, {
        maxBytes: cfg.maxRepositoryBytes,
        maxTransientBytes: cfg.maxTransientBytes,
        timeoutMs: cfg.timeoutMs,
        signal
      });
    }
    const deadline = Date.now() + cfg.timeoutMs;
    const remainingOptions = () => {
      if (signal?.aborted) throw abortedRepoFailure();
      const remain = deadline - Date.now();
      if (remain <= 0) throw failure("Git \u4ED3\u5E93\u8BF7\u6C42\u8D85\u65F6\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5", "error.repo.timeout", 504);
      return {
        timeoutMs: remain,
        gitBinary: cfg.binaryPath,
        quota: { dir: stageDir, limit: cfg.maxTransientBytes },
        signal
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
      let lastError;
      for (const candidateRef of refsToTry) {
        try {
          await runner(["fetch", "--progress", "--depth", "1", "--no-tags", "--filter=blob:none", "--", "origin", candidateRef], stageDir, remainingOptions());
          fetched = true;
          filtered = true;
          break;
        } catch (err) {
          if (isAbortedError(err, signal) || err?.code === "error.repo.noGit" || err?.code === "error.repo.auth" || err?.code === "error.repo.transientTooLarge" || err?.code === "error.repo.timeout") throw err;
          lastError = err;
          try {
            await runner(["fetch", "--progress", "--depth", "1", "--no-tags", "--", "origin", candidateRef], stageDir, remainingOptions());
            fetched = true;
            break;
          } catch (err2) {
            if (isAbortedError(err2, signal) || err2?.code === "error.repo.noGit" || err2?.code === "error.repo.auth" || err2?.code === "error.repo.transientTooLarge" || err2?.code === "error.repo.timeout") throw err2;
            lastError = err2;
            if (candidateRef === refsToTry[refsToTry.length - 1]) {
              try {
                await runner(["fetch", "--progress", "--no-tags", "--", "origin", candidateRef], stageDir, remainingOptions());
                fetched = true;
              } catch (err3) {
                const code3 = err3?.code;
                if (isAbortedError(err3, signal) || code3 === "error.repo.noGit" || code3 === "error.repo.auth" || code3 === "error.repo.transientTooLarge" || code3 === "error.repo.timeout") {
                  throw err3;
                }
                throw err2;
              }
            }
          }
        }
      }
      if (!fetched) throw lastError || failure("Git \u5206\u652F\u6216\u6807\u7B7E\u4E0D\u5B58\u5728", "error.repo.notFound", 404);
      const { stdout: commitOut } = await runner(["rev-parse", "FETCH_HEAD^{commit}"], stageDir, remainingOptions());
      const commit = commitOut.trim();
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) {
        throw failure("\u65E0\u6CD5\u89E3\u6790\u4ED3\u5E93\u63D0\u4EA4\u7248\u672C\u53F7", "error.repo.network", 502);
      }
      if (!filtered) {
        const { stdout: sizeOut } = await runner(["ls-tree", "-r", "-l", "-z", "--", "FETCH_HEAD"], stageDir, remainingOptions());
        let totalBlobBytes = 0;
        for (const record of sizeOut.split("\0")) {
          const match = /^\d{6} blob [0-9a-f]{40,64}\s+(\d+)\t/.exec(record);
          if (match) totalBlobBytes += Number(match[1]);
        }
        if (totalBlobBytes > cfg.maxRepositoryBytes) {
          throw failure("\u4ED3\u5E93\u8D85\u8FC7\u5927\u5C0F\u9650\u5236", "error.repo.tooLarge", 413, { limit: cfg.maxRepositoryBytes, actual: totalBlobBytes });
        }
      }
      const { stdout: listOut } = await runner(["ls-tree", "-r", "-z", "--name-only", "--", "FETCH_HEAD"], stageDir, remainingOptions());
      const patterns = skillCheckoutPatterns(listOut.split("\0").filter(Boolean), repo.subdirectory);
      if (patterns) {
        try {
          await runner(["sparse-checkout", "set", "--no-cone", "--stdin"], stageDir, {
            ...remainingOptions(),
            input: `${patterns.join("\n")}
`
          });
        } catch (err) {
          const code = err?.code;
          if (isAbortedError(err, signal) || code === "error.repo.noGit" || code === "error.repo.timeout" || code === "error.repo.transientTooLarge") throw err;
          for (const key of ["core.sparseCheckout", "core.sparseCheckoutCone"]) {
            await runner(["config", "--unset-all", key], stageDir, remainingOptions()).catch(() => void 0);
          }
          await fs.rm(join(stageDir, ".git", "info", "sparse-checkout"), { force: true }).catch(() => void 0);
        }
      }
      await runner(["checkout", "-q", "FETCH_HEAD"], stageDir, remainingOptions());
      if (signal?.aborted) throw abortedRepoFailure();
      const rawSize = await getDirectorySize(stageDir);
      if (rawSize > cfg.maxTransientBytes) {
        throw failure("\u4ED3\u5E93\u4E34\u65F6\u4E0B\u8F7D\u4F53\u79EF\u8FC7\u5927\uFF08\u5305\u542B Git \u5386\u53F2\u5BF9\u8C61\uFF09", "error.repo.transientTooLarge", 413, {
          limit: cfg.maxTransientBytes,
          actual: rawSize
        });
      }
      await rmWithRetry(join(stageDir, ".git"));
      if (signal?.aborted) throw abortedRepoFailure();
      const totalSize = await getDirectorySize(stageDir);
      if (totalSize > cfg.maxRepositoryBytes) {
        throw failure("\u4ED3\u5E93\u8D85\u8FC7\u5927\u5C0F\u9650\u5236", "error.repo.tooLarge", 413, {
          limit: cfg.maxRepositoryBytes,
          actual: totalSize
        });
      }
      return { commit };
    } catch (caught) {
      await rmWithRetry(stageDir).catch(() => void 0);
      throw caught;
    }
  }
  async function fetchAndScan(repo, requestSignal) {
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
      await rmWithRetry(stageDir).catch(() => void 0);
      throw caught;
    }
  }
  function assertValidRepoId(repoId) {
    if (typeof repoId !== "string" || !/^[a-f0-9]{24}$/.test(repoId)) {
      throw failure("\u4ED3\u5E93\u6807\u8BC6\u65E0\u6548", "error.repo.invalid", 400);
    }
  }
  function assertValidCommit(commit) {
    if (typeof commit !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) {
      throw failure("\u4ED3\u5E93\u5C1A\u672A\u626B\u63CF\u6216\u63D0\u4EA4\u54C8\u5E0C\u65E0\u6548\uFF0C\u8BF7\u5237\u65B0\u4ED3\u5E93", "error.repo.cacheMissing", 409);
    }
  }
  async function commitStage(repoId, commit, stageDir) {
    assertValidRepoId(repoId);
    assertValidCommit(commit);
    const dir = await cacheDirectory();
    const targetDir = join(dir, `${repoId}-${commit}`);
    const hasStage = await fs.lstat(stageDir).then((s) => s.isDirectory() && !s.isSymbolicLink(), () => false);
    if (hasStage) {
      const displaced = join(dir, `.old-${repoId}-${randomUUID()}`);
      const hadTarget = await fs.lstat(targetDir).then(() => true, () => false);
      if (hadTarget) {
        await fs.rename(targetDir, displaced).catch(() => rmWithRetry(targetDir).catch(() => void 0));
      }
      await fs.rename(stageDir, targetDir);
      if (hadTarget) await rmWithRetry(displaced).catch(() => void 0);
    }
    const keepDir = `${repoId}-${commit}`;
    const now = Date.now();
    for (const name of await fs.readdir(dir)) {
      if (name.startsWith(`${repoId}-`) && name !== keepDir) {
        await rmWithRetry(join(dir, name)).catch(() => void 0);
      } else if (name.startsWith(".stage-") || name.startsWith(".old-")) {
        const st = await fs.lstat(join(dir, name)).catch(() => null);
        if (st && now - st.mtimeMs > STALE_STAGE_AGE_MS) {
          await rmWithRetry(join(dir, name)).catch(() => void 0);
        }
      }
    }
  }
  async function discardStage(stageDir) {
    await rmWithRetry(stageDir).catch(() => void 0);
  }
  async function removeCache(repoId) {
    assertValidRepoId(repoId);
    let dir;
    try {
      dir = await cacheDirectory();
    } catch (caught) {
      if (isExpectedOperationError(caught)) return;
      throw caught;
    }
    for (const name of await fs.readdir(dir)) {
      if (name.startsWith(`${repoId}-`) || name.startsWith(`.stage-${repoId}-`) || name.startsWith(`.old-${repoId}-`)) {
        await rmWithRetry(join(dir, name)).catch(() => void 0);
      }
    }
  }
  async function readCachedSkill(repo, skill, skillPath) {
    assertValidRepoId(repo.id);
    assertValidCommit(repo.commit);
    const safeSkillPath = safeGitSubpath(skillPath, true);
    const dir = await cacheDirectory();
    const repoDir = join(dir, `${repo.id}-${repo.commit}`);
    const info = await fs.lstat(repoDir).catch(() => null);
    if (!info || !info.isDirectory() || info.isSymbolicLink()) {
      throw failure("\u4ED3\u5E93\u672C\u5730\u7F13\u5B58\u7F3A\u5931\u6216\u5DF2\u5931\u6548\uFF0C\u8BF7\u5237\u65B0\u8BE5\u4ED3\u5E93\u540E\u91CD\u8BD5", "error.repo.cacheMissing", 409);
    }
    const targetBase = safeSkillPath ? join(repoDir, ...safeSkillPath.split("/")) : repoDir;
    const baseInfo = await fs.lstat(targetBase).catch(() => null);
    if (!baseInfo || !baseInfo.isDirectory() || baseInfo.isSymbolicLink()) {
      throw failure("\u4ED3\u5E93\u6280\u80FD\u7F13\u5B58\u5DF2\u5931\u6548\uFF0C\u8BF7\u5237\u65B0\u8BE5\u4ED3\u5E93\u540E\u91CD\u8BD5", "error.repo.cacheMissing", 409);
    }
    const raw = /* @__PURE__ */ Object.create(null);
    const seen = createPortablePathSet();
    let totalBytes = 0;
    async function walk(curr, relPrefix = "") {
      const items = await fs.readdir(curr, { withFileTypes: true });
      for (const item of items) {
        if (!isPortableFileSegment(item.name)) {
          throw failure("\u4ED3\u5E93\u6280\u80FD\u5305\u542B\u4E0D\u5B89\u5168\u6587\u4EF6\u540D", "error.repo.invalid", 400);
        }
        const rel = relPrefix ? `${relPrefix}/${item.name}` : item.name;
        if (!seen.add(rel)) {
          throw failure("\u4ED3\u5E93\u6280\u80FD\u5305\u542B\u91CD\u590D\u8DEF\u5F84", "error.repo.invalid", 400);
        }
        const full = join(curr, item.name);
        const st = await fs.lstat(full);
        if (st.isSymbolicLink()) {
          throw failure("\u4ED3\u5E93\u6280\u80FD\u5305\u542B\u7B26\u53F7\u94FE\u63A5", "error.repo.invalid", 400);
        }
        if (st.isDirectory()) {
          await walk(full, rel);
        } else if (st.isFile()) {
          if (st.size > MAX_SKILL_FILE_BYTES) throw failure("\u6280\u80FD\u6587\u4EF6\u8FC7\u5927", "error.repo.tooLarge", 413);
          totalBytes += st.size;
          if (totalBytes > MAX_SKILL_TOTAL_BYTES || Object.keys(raw).length >= MAX_SKILL_FILES) {
            throw failure("\u6280\u80FD\u6587\u4EF6\u6570\u91CF\u6216\u5927\u5C0F\u8D85\u9650", "error.repo.tooLarge", 413);
          }
          raw[rel] = await fs.readFile(full);
        }
      }
    }
    try {
      await walk(targetBase);
    } catch (caught) {
      const code = caught?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        throw failure("\u4ED3\u5E93\u672C\u5730\u7F13\u5B58\u5DF2\u53D8\u66F4\u6216\u5931\u6548\uFF0C\u8BF7\u5237\u65B0\u8BE5\u4ED3\u5E93\u540E\u91CD\u8BD5", "error.repo.cacheMissing", 409);
      }
      throw caught;
    }
    const docBytes = raw["SKILL.md"];
    if (!docBytes || hash(docBytes) !== skill.documentHash) {
      throw failure("\u4ED3\u5E93\u6280\u80FD\u5185\u5BB9\u4E0E\u626B\u63CF\u7248\u672C\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u5237\u65B0\u8BE5\u4ED3\u5E93\u540E\u91CD\u8BD5", "error.repo.cacheMissing", 409);
    }
    const sortedPaths = Object.keys(raw).sort((a, b) => a.localeCompare(b, "en"));
    const files = sortedPaths.map((p) => ({ path: p, hash: hash(raw[p]) }));
    const entries = sortedPaths.map((p) => ({ path: p, data: Buffer.from(raw[p]).toString("base64") }));
    return { entries, raw, files };
  }
  return {
    configSummary: () => summarizeGitRepoConfig(settings()),
    assertReady: () => {
      assertEnabled();
    },
    parseAndAdmit,
    cloneUrlOf,
    probe,
    fetchAndScan,
    commitStage,
    discardStage,
    removeCache,
    readCachedSkill
  };
}
export {
  abortedRepoFailure,
  createGitRepoClient,
  defaultGitRunner,
  skillCheckoutPatterns
};
