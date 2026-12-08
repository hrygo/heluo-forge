import { createHash } from "node:crypto";
import { isPortableFileSegment } from "./filesystem-paths.js";
import type { CodedError, GitRepoConfig, GitRepoConfigSummary, RepositoryInput, RepositorySource } from "./types.js";

const ALLOWED_CONFIG_KEYS = new Set([
  "enabled",
  "binaryPath",
  "timeoutMs",
  "probeTimeoutMs",
  "maxRepositoryBytes",
  "maxTransientBytes",
]);

const DEFAULT_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 900_000;
const DEFAULT_PROBE_TIMEOUT_MS = 30_000;
const MIN_PROBE_TIMEOUT_MS = 1_000;
const MAX_PROBE_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_REPO_BYTES = 256 << 20;
const MIN_MAX_REPO_BYTES = 1 << 20;
const MAX_MAX_REPO_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_MAX_TRANSIENT_BYTES = 512 << 20;
const MIN_MAX_TRANSIENT_BYTES = 2 << 20;
const MAX_MAX_TRANSIENT_BYTES = 5 * 1024 * 1024 * 1024;

export interface ResolvedGitRepoConfig {
  enabled: boolean;
  binaryPath: string;
  timeoutMs: number;
  probeTimeoutMs: number;
  maxRepositoryBytes: number;
  maxTransientBytes: number;
}

export interface AdmittedGitRepo {
  source: RepositorySource;
  cloneUrl: string;
  host: string;
  id: string;
}

function failure(message: string, code = "error.repo.invalid", statusCode = 400, params?: Record<string, unknown>): CodedError {
  return Object.assign(new Error(message), {
    code,
    statusCode,
    ...(params && typeof params === "object" && !Array.isArray(params) ? { params } : {}),
  });
}

function configError(message: string): CodedError {
  return failure(message, "error.repo.config", 503);
}

/**
 * 校验仓库主机是否为合法 DNS 域名格式：
 * - 至少两级标签（含 `.`），总长不超过 253 字符，每级标签 1–63 字符且符合 RFC 1123 字符集；
 * - 拒绝 IPv4/IPv6 字面量（顶级标签不得为纯数字、拒绝方括号）与 `localhost` / `*.localhost`。
 */
export function isValidRepoDomain(rawHostname: string): boolean {
  if (typeof rawHostname !== "string") return false;
  const hostname = rawHostname.trim().toLowerCase();
  if (!hostname || hostname.length > 253) return false;
  if (hostname.startsWith(".") || hostname.endsWith(".") || hostname.includes("..")) return false;
  if (hostname.includes("[") || hostname.includes("]") || /[\s/?#@*\\\x00-\x1f]/.test(hostname)) return false;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return false;
  const labels = hostname.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!label || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return false;
  }
  const tld = labels[labels.length - 1];
  if (/^[0-9]+$/.test(tld)) return false;
  return true;
}

function validateBinaryPath(raw: unknown): string {
  if (raw === undefined) return "git";
  if (typeof raw !== "string") throw configError("Git 可执行路径配置无效");
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || /[\x00-\x1f]/.test(trimmed) || trimmed.includes("://") || /\.(?:cmd|bat|ps1|com|vbs)$/i.test(trimmed)) {
    throw configError("Git 可执行路径配置不安全");
  }
  return trimmed;
}

function validateInteger(raw: unknown, fallback: number, min: number, max: number, label: string): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min || raw > max) {
    throw configError(`Git 配置项 ${label} 超出允许范围`);
  }
  return raw;
}

/** 严格校验 `config.git`；任何未知键或非法值均 fail closed 返回 `error.repo.config`。 */
export function resolveGitRepoConfig(config?: GitRepoConfig): ResolvedGitRepoConfig {
  if (config === undefined) {
    return {
      enabled: true,
      binaryPath: "git",
      timeoutMs: DEFAULT_TIMEOUT_MS,
      probeTimeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
      maxRepositoryBytes: DEFAULT_MAX_REPO_BYTES,
      maxTransientBytes: DEFAULT_MAX_TRANSIENT_BYTES,
    };
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw configError("Git 仓库配置必须是对象");
  }
  for (const key of Object.keys(config)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) throw configError(`Git 仓库配置包含未知字段: ${key}`);
  }
  if (config.enabled !== undefined && typeof config.enabled !== "boolean") {
    throw configError("Git 仓库开关配置无效");
  }
  const enabled = config.enabled ?? true;
  const binaryPath = validateBinaryPath(config.binaryPath);
  const timeoutMs = validateInteger(config.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, "timeoutMs");
  const probeTimeoutMs = validateInteger(config.probeTimeoutMs, DEFAULT_PROBE_TIMEOUT_MS, MIN_PROBE_TIMEOUT_MS, MAX_PROBE_TIMEOUT_MS, "probeTimeoutMs");
  const maxRepositoryBytes = validateInteger(config.maxRepositoryBytes, DEFAULT_MAX_REPO_BYTES, MIN_MAX_REPO_BYTES, MAX_MAX_REPO_BYTES, "maxRepositoryBytes");
  const defaultTransient = Math.min(MAX_MAX_TRANSIENT_BYTES, Math.max(DEFAULT_MAX_TRANSIENT_BYTES, maxRepositoryBytes * 2));
  const maxTransientBytes = validateInteger(config.maxTransientBytes, defaultTransient, MIN_MAX_TRANSIENT_BYTES, MAX_MAX_TRANSIENT_BYTES, "maxTransientBytes");
  if (maxTransientBytes < maxRepositoryBytes) {
    throw configError("Git 临时下载配额不能小于仓库体积上限");
  }
  return { enabled, binaryPath, timeoutMs, probeTimeoutMs, maxRepositoryBytes, maxTransientBytes };
}

export function summarizeGitRepoConfig(config: ResolvedGitRepoConfig): GitRepoConfigSummary {
  return { enabled: config.enabled };
}

export function safeGitSubpath(value: string, allowEmpty = false): string {
  if (typeof value !== "string" || value.length > 512 || (!value && !allowEmpty)) {
    throw failure("仓库路径无效");
  }
  if (!value) return value;
  const parts = value.split("/");
  if (parts.length > 64 || parts.some((segment) => !isPortableFileSegment(segment))) {
    throw failure("仓库路径不安全");
  }
  return value;
}

function validateRef(ref: string): string {
  if (
    typeof ref !== "string" ||
    ref.length > 200 ||
    (ref && !/^[a-zA-Z0-9_./-]+$/.test(ref)) ||
    ref.includes("..") ||
    ref.includes("@{") ||
    ref.startsWith("/") ||
    ref.endsWith("/") ||
    ref.startsWith("-")
  ) {
    throw failure("仓库分支或标签无效");
  }
  return ref;
}

function extractBlobSubdirectory(rawRest: string): { ref: string; subdirectory: string } {
  const slash = rawRest.indexOf("/");
  if (slash === -1) throw failure("请填写仓库地址、目录链接或 SKILL.md 链接");
  const ref = rawRest.slice(0, slash);
  const filePath = rawRest.slice(slash + 1).replace(/\/+$/, "");
  if (filePath === "SKILL.md") return { ref, subdirectory: "" };
  if (filePath.endsWith("/SKILL.md")) return { ref, subdirectory: filePath.slice(0, -"/SKILL.md".length) };
  throw failure("文件链接仅支持指向 SKILL.md，请改为仓库地址或技能目录链接");
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch (caught) {
    if (caught instanceof URIError) throw failure("仓库路径编码无效");
    throw caught;
  }
}

export function computeRepoId(source: RepositorySource): string {
  return createHash("sha256").update(JSON.stringify(source)).digest("hex").slice(0, 24);
}

/** 供运行时与持久化记录复用的纯函数 URL 准入：校验 HTTP/HTTPS 协议、合法域名格式与路径安全性。 */
export function parseGitRepoUrl(input: RepositoryInput = {}): AdmittedGitRepo {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw failure("仓库参数必须是对象");
  }
  if (["ref", "subdirectory"].some((key) => input[key as keyof RepositoryInput] !== undefined && typeof input[key as keyof RepositoryInput] !== "string")) {
    throw failure("仓库分支和子目录必须是字符串");
  }
  const raw = typeof input.url === "string" ? input.url.trim() : "";
  if (!raw || raw.length > 2048 || /[%?#\s\x00-\x1f]/.test(raw) || /\\/.test(raw)) {
    throw failure("仓库地址无效");
  }
  if (raw.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(raw)) {
    throw failure("不支持本地文件系统路径，请使用本地「导入技能」或输入 HTTP/HTTPS Git 仓库地址");
  }
  if (raw.startsWith("-") || raw.includes("::") || raw.includes("@")) {
    throw failure("仓库地址不安全或包含不支持的凭据信息");
  }

  const explicitRef = (input.ref || "").trim();
  const explicitSubdir = (input.subdirectory || "").trim().replace(/^\/+|\/+$/g, "");

  // 1. GitHub 简写：owner/repo
  if (!raw.includes("://")) {
    const parts = raw.replace(/\/+$/, "").split("/");
    const owner = (parts[0] || "").toLowerCase();
    const name = (parts[1] || "").replace(/\.git$/i, "").toLowerCase();
    if (parts.length !== 2 || !/^[a-z0-9][a-z0-9-]{0,38}$/.test(owner) || !/^[a-z0-9_.-]{1,100}$/.test(name) || name === "." || name === "..") {
      throw failure("请输入合法的 HTTP/HTTPS Git 仓库地址或 owner/repo");
    }
    const ref = validateRef(explicitRef);
    const subdirectory = safeGitSubpath(explicitSubdir, true);
    const source: RepositorySource = { owner, name, ref, subdirectory };
    return {
      source,
      cloneUrl: `https://github.com/${owner}/${name}.git`,
      host: "github.com",
      id: computeRepoId(source),
    };
  }

  // 2. 标准 HTTP / HTTPS URL + 域名格式验证
  let urlObj: URL;
  try {
    urlObj = new URL(raw);
  } catch (caught) {
    if (caught instanceof TypeError && "code" in caught && caught.code === "ERR_INVALID_URL") {
      throw failure("仓库地址无效");
    }
    throw caught;
  }
  if (urlObj.protocol !== "https:" && urlObj.protocol !== "http:") {
    throw failure("仅支持 HTTP 或 HTTPS 协议的 Git 仓库地址");
  }
  if (urlObj.username || urlObj.password || urlObj.search || urlObj.hash) {
    throw failure("仓库地址不能包含凭据、查询参数或锚点");
  }
  const hostname = urlObj.hostname.toLowerCase();
  if (!isValidRepoDomain(hostname)) {
    throw failure("仓库域名格式无效，请输入合法的域名地址（不支持 IP 地址或 localhost）");
  }
  const host = urlObj.host.toLowerCase();

  // 3. GitHub 标准 URL（https://github.com 保留无 url 字段结构以维持历史 ID 兼容）
  if (host === "github.com") {
    const stripped = urlObj.pathname.replace(/^\/+|\/+$/g, "");
    const parts = stripped ? stripped.split("/") : [];
    const owner = (parts[0] || "").toLowerCase();
    const name = (parts[1] || "").replace(/\.git$/i, "").toLowerCase();
    if (parts.length < 2 || !/^[a-z0-9][a-z0-9-]{0,38}$/.test(owner) || !/^[a-z0-9_.-]{1,100}$/.test(name) || name === "." || name === "..") {
      throw failure("请输入有效的 GitHub 仓库地址或 owner/repo");
    }
    let extractedRef = "";
    let extractedSubdir = "";
    if (parts.length > 2) {
      if (parts[2] === "tree" && parts[3]) {
        extractedRef = decodeSegment(parts[3]);
        extractedSubdir = parts.slice(4).map(decodeSegment).join("/");
      } else if (parts[2] === "blob" && parts[3]) {
        const extracted = extractBlobSubdirectory(parts.slice(3).map(decodeSegment).join("/"));
        extractedRef = extracted.ref;
        extractedSubdir = extracted.subdirectory;
      } else {
        throw failure("请输入有效的 GitHub 仓库、目录或 SKILL.md 链接");
      }
    }
    const ref = validateRef(explicitRef || extractedRef);
    const subdirectory = safeGitSubpath(explicitSubdir || extractedSubdir, true);
    const source: RepositorySource = urlObj.protocol === "https:"
      ? { owner, name, ref, subdirectory }
      : { owner, name, ref, subdirectory, url: `http://github.com/${owner}/${name}` };
    return {
      source,
      cloneUrl: `${urlObj.protocol}//github.com/${owner}/${name}.git`,
      host,
      id: computeRepoId(source),
    };
  }

  // 4. Gitee 及其他合法域名 Git 服务（支持多级组织路径、/tree/、/-/tree/、/blob/、/-/blob/、/src/branch/、/src/tag/）
  let targetPath = urlObj.pathname;
  let extractedRef = "";
  let extractedSubdir = "";

  const markers: Array<{ marker: string; isBlob: boolean }> = [
    { marker: "/-/tree/", isBlob: false },
    { marker: "/-/blob/", isBlob: true },
    { marker: "/src/branch/", isBlob: false },
    { marker: "/src/tag/", isBlob: false },
    { marker: "/tree/", isBlob: false },
    { marker: "/blob/", isBlob: true },
  ];
  for (const { marker, isBlob } of markers) {
    const idx = targetPath.indexOf(marker);
    if (idx !== -1) {
      const rest = targetPath.slice(idx + marker.length).replace(/\/+$/, "");
      targetPath = targetPath.slice(0, idx);
      if (!rest) throw failure("仓库分支或目录链接不完整");
      if (isBlob) {
        const extracted = extractBlobSubdirectory(rest.split("/").map(decodeSegment).join("/"));
        extractedRef = extracted.ref;
        extractedSubdir = extracted.subdirectory;
      } else {
        const slash = rest.indexOf("/");
        if (slash !== -1) {
          extractedRef = decodeSegment(rest.slice(0, slash));
          extractedSubdir = rest.slice(slash + 1).split("/").map(decodeSegment).join("/");
        } else {
          extractedRef = decodeSegment(rest);
        }
      }
      break;
    }
  }

  const cleanPath = targetPath.replace(/^\/+|\/+$/g, "");
  const segments = cleanPath ? cleanPath.split("/").map(decodeSegment) : [];
  if (segments.length < 2) {
    throw failure("仓库地址必须包含组织/用户名与仓库名");
  }
  if (segments.some((seg) => !seg || seg === "." || seg === ".." || !/^[A-Za-z0-9_.-]{1,100}$/.test(seg))) {
    throw failure("仓库路径包含无效字符");
  }
  const rawName = segments[segments.length - 1].replace(/\.git$/i, "");
  const name = rawName.toLowerCase();
  if (!name || name === "." || name === "..") {
    throw failure("仓库名称无效");
  }
  const ownerSegments = segments.slice(0, -1);
  const owner = ownerSegments.join("/").toLowerCase();
  const canonicalRepoPath = `/${ownerSegments.join("/")}/${rawName}`;
  const canonicalUrl = `${urlObj.protocol}//${host}${canonicalRepoPath}`;
  const ref = validateRef(explicitRef || extractedRef);
  const subdirectory = safeGitSubpath(explicitSubdir || extractedSubdir, true);
  const source: RepositorySource = { owner, name, ref, subdirectory, url: canonicalUrl };
  return {
    source,
    cloneUrl: `${canonicalUrl}.git`,
    host,
    id: computeRepoId(source),
  };
}
