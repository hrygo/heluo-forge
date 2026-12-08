import { createHash } from "node:crypto";
import { isPortableFileSegment } from "./filesystem-paths.js";
const ALLOWED_CONFIG_KEYS = /* @__PURE__ */ new Set([
  "enabled",
  "binaryPath",
  "timeoutMs",
  "probeTimeoutMs",
  "maxRepositoryBytes",
  "maxTransientBytes"
]);
const DEFAULT_TIMEOUT_MS = 12e4;
const MIN_TIMEOUT_MS = 5e3;
const MAX_TIMEOUT_MS = 9e5;
const DEFAULT_PROBE_TIMEOUT_MS = 3e4;
const MIN_PROBE_TIMEOUT_MS = 1e3;
const MAX_PROBE_TIMEOUT_MS = 12e4;
const DEFAULT_MAX_REPO_BYTES = 256 << 20;
const MIN_MAX_REPO_BYTES = 1 << 20;
const MAX_MAX_REPO_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_MAX_TRANSIENT_BYTES = 512 << 20;
const MIN_MAX_TRANSIENT_BYTES = 2 << 20;
const MAX_MAX_TRANSIENT_BYTES = 5 * 1024 * 1024 * 1024;
function failure(message, code = "error.repo.invalid", statusCode = 400, params) {
  return Object.assign(new Error(message), {
    code,
    statusCode,
    ...params && typeof params === "object" && !Array.isArray(params) ? { params } : {}
  });
}
function configError(message) {
  return failure(message, "error.repo.config", 503);
}
function isValidRepoDomain(rawHostname) {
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
function validateBinaryPath(raw) {
  if (raw === void 0) return "git";
  if (typeof raw !== "string") throw configError("Git \u53EF\u6267\u884C\u8DEF\u5F84\u914D\u7F6E\u65E0\u6548");
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || /[\x00-\x1f]/.test(trimmed) || trimmed.includes("://") || /\.(?:cmd|bat|ps1|com|vbs)$/i.test(trimmed)) {
    throw configError("Git \u53EF\u6267\u884C\u8DEF\u5F84\u914D\u7F6E\u4E0D\u5B89\u5168");
  }
  return trimmed;
}
function validateInteger(raw, fallback, min, max, label) {
  if (raw === void 0) return fallback;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < min || raw > max) {
    throw configError(`Git \u914D\u7F6E\u9879 ${label} \u8D85\u51FA\u5141\u8BB8\u8303\u56F4`);
  }
  return raw;
}
function resolveGitRepoConfig(config) {
  if (config === void 0) {
    return {
      enabled: true,
      binaryPath: "git",
      timeoutMs: DEFAULT_TIMEOUT_MS,
      probeTimeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
      maxRepositoryBytes: DEFAULT_MAX_REPO_BYTES,
      maxTransientBytes: DEFAULT_MAX_TRANSIENT_BYTES
    };
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw configError("Git \u4ED3\u5E93\u914D\u7F6E\u5FC5\u987B\u662F\u5BF9\u8C61");
  }
  for (const key of Object.keys(config)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) throw configError(`Git \u4ED3\u5E93\u914D\u7F6E\u5305\u542B\u672A\u77E5\u5B57\u6BB5: ${key}`);
  }
  if (config.enabled !== void 0 && typeof config.enabled !== "boolean") {
    throw configError("Git \u4ED3\u5E93\u5F00\u5173\u914D\u7F6E\u65E0\u6548");
  }
  const enabled = config.enabled ?? true;
  const binaryPath = validateBinaryPath(config.binaryPath);
  const timeoutMs = validateInteger(config.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, "timeoutMs");
  const probeTimeoutMs = validateInteger(config.probeTimeoutMs, DEFAULT_PROBE_TIMEOUT_MS, MIN_PROBE_TIMEOUT_MS, MAX_PROBE_TIMEOUT_MS, "probeTimeoutMs");
  const maxRepositoryBytes = validateInteger(config.maxRepositoryBytes, DEFAULT_MAX_REPO_BYTES, MIN_MAX_REPO_BYTES, MAX_MAX_REPO_BYTES, "maxRepositoryBytes");
  const defaultTransient = Math.min(MAX_MAX_TRANSIENT_BYTES, Math.max(DEFAULT_MAX_TRANSIENT_BYTES, maxRepositoryBytes * 2));
  const maxTransientBytes = validateInteger(config.maxTransientBytes, defaultTransient, MIN_MAX_TRANSIENT_BYTES, MAX_MAX_TRANSIENT_BYTES, "maxTransientBytes");
  if (maxTransientBytes < maxRepositoryBytes) {
    throw configError("Git \u4E34\u65F6\u4E0B\u8F7D\u914D\u989D\u4E0D\u80FD\u5C0F\u4E8E\u4ED3\u5E93\u4F53\u79EF\u4E0A\u9650");
  }
  return { enabled, binaryPath, timeoutMs, probeTimeoutMs, maxRepositoryBytes, maxTransientBytes };
}
function summarizeGitRepoConfig(config) {
  return { enabled: config.enabled };
}
function safeGitSubpath(value, allowEmpty = false) {
  if (typeof value !== "string" || value.length > 512 || !value && !allowEmpty) {
    throw failure("\u4ED3\u5E93\u8DEF\u5F84\u65E0\u6548");
  }
  if (!value) return value;
  const parts = value.split("/");
  if (parts.length > 64 || parts.some((segment) => !isPortableFileSegment(segment))) {
    throw failure("\u4ED3\u5E93\u8DEF\u5F84\u4E0D\u5B89\u5168");
  }
  return value;
}
function validateRef(ref) {
  if (typeof ref !== "string" || ref.length > 200 || ref && !/^[a-zA-Z0-9_./-]+$/.test(ref) || ref.includes("..") || ref.includes("@{") || ref.startsWith("/") || ref.endsWith("/") || ref.startsWith("-")) {
    throw failure("\u4ED3\u5E93\u5206\u652F\u6216\u6807\u7B7E\u65E0\u6548");
  }
  return ref;
}
function extractBlobSubdirectory(rawRest) {
  const slash = rawRest.indexOf("/");
  if (slash === -1) throw failure("\u8BF7\u586B\u5199\u4ED3\u5E93\u5730\u5740\u3001\u76EE\u5F55\u94FE\u63A5\u6216 SKILL.md \u94FE\u63A5");
  const ref = rawRest.slice(0, slash);
  const filePath = rawRest.slice(slash + 1).replace(/\/+$/, "");
  if (filePath === "SKILL.md") return { ref, subdirectory: "" };
  if (filePath.endsWith("/SKILL.md")) return { ref, subdirectory: filePath.slice(0, -"/SKILL.md".length) };
  throw failure("\u6587\u4EF6\u94FE\u63A5\u4EC5\u652F\u6301\u6307\u5411 SKILL.md\uFF0C\u8BF7\u6539\u4E3A\u4ED3\u5E93\u5730\u5740\u6216\u6280\u80FD\u76EE\u5F55\u94FE\u63A5");
}
function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch (caught) {
    if (caught instanceof URIError) throw failure("\u4ED3\u5E93\u8DEF\u5F84\u7F16\u7801\u65E0\u6548");
    throw caught;
  }
}
function computeRepoId(source) {
  return createHash("sha256").update(JSON.stringify(source)).digest("hex").slice(0, 24);
}
function parseGitRepoUrl(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw failure("\u4ED3\u5E93\u53C2\u6570\u5FC5\u987B\u662F\u5BF9\u8C61");
  }
  if (["ref", "subdirectory"].some((key) => input[key] !== void 0 && typeof input[key] !== "string")) {
    throw failure("\u4ED3\u5E93\u5206\u652F\u548C\u5B50\u76EE\u5F55\u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
  }
  const raw = typeof input.url === "string" ? input.url.trim() : "";
  if (!raw || raw.length > 2048 || /[%?#\s\x00-\x1f]/.test(raw) || /\\/.test(raw)) {
    throw failure("\u4ED3\u5E93\u5730\u5740\u65E0\u6548");
  }
  if (raw.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(raw)) {
    throw failure("\u4E0D\u652F\u6301\u672C\u5730\u6587\u4EF6\u7CFB\u7EDF\u8DEF\u5F84\uFF0C\u8BF7\u4F7F\u7528\u672C\u5730\u300C\u5BFC\u5165\u6280\u80FD\u300D\u6216\u8F93\u5165 HTTP/HTTPS Git \u4ED3\u5E93\u5730\u5740");
  }
  if (raw.startsWith("-") || raw.includes("::") || raw.includes("@")) {
    throw failure("\u4ED3\u5E93\u5730\u5740\u4E0D\u5B89\u5168\u6216\u5305\u542B\u4E0D\u652F\u6301\u7684\u51ED\u636E\u4FE1\u606F");
  }
  const explicitRef = (input.ref || "").trim();
  const explicitSubdir = (input.subdirectory || "").trim().replace(/^\/+|\/+$/g, "");
  if (!raw.includes("://")) {
    const parts = raw.replace(/\/+$/, "").split("/");
    const owner2 = (parts[0] || "").toLowerCase();
    const name2 = (parts[1] || "").replace(/\.git$/i, "").toLowerCase();
    if (parts.length !== 2 || !/^[a-z0-9][a-z0-9-]{0,38}$/.test(owner2) || !/^[a-z0-9_.-]{1,100}$/.test(name2) || name2 === "." || name2 === "..") {
      throw failure("\u8BF7\u8F93\u5165\u5408\u6CD5\u7684 HTTP/HTTPS Git \u4ED3\u5E93\u5730\u5740\u6216 owner/repo");
    }
    const ref2 = validateRef(explicitRef);
    const subdirectory2 = safeGitSubpath(explicitSubdir, true);
    const source2 = { owner: owner2, name: name2, ref: ref2, subdirectory: subdirectory2 };
    return {
      source: source2,
      cloneUrl: `https://github.com/${owner2}/${name2}.git`,
      host: "github.com",
      id: computeRepoId(source2)
    };
  }
  let urlObj;
  try {
    urlObj = new URL(raw);
  } catch (caught) {
    if (caught instanceof TypeError && "code" in caught && caught.code === "ERR_INVALID_URL") {
      throw failure("\u4ED3\u5E93\u5730\u5740\u65E0\u6548");
    }
    throw caught;
  }
  if (urlObj.protocol !== "https:" && urlObj.protocol !== "http:") {
    throw failure("\u4EC5\u652F\u6301 HTTP \u6216 HTTPS \u534F\u8BAE\u7684 Git \u4ED3\u5E93\u5730\u5740");
  }
  if (urlObj.username || urlObj.password || urlObj.search || urlObj.hash) {
    throw failure("\u4ED3\u5E93\u5730\u5740\u4E0D\u80FD\u5305\u542B\u51ED\u636E\u3001\u67E5\u8BE2\u53C2\u6570\u6216\u951A\u70B9");
  }
  const hostname = urlObj.hostname.toLowerCase();
  if (!isValidRepoDomain(hostname)) {
    throw failure("\u4ED3\u5E93\u57DF\u540D\u683C\u5F0F\u65E0\u6548\uFF0C\u8BF7\u8F93\u5165\u5408\u6CD5\u7684\u57DF\u540D\u5730\u5740\uFF08\u4E0D\u652F\u6301 IP \u5730\u5740\u6216 localhost\uFF09");
  }
  const host = urlObj.host.toLowerCase();
  if (host === "github.com") {
    const stripped = urlObj.pathname.replace(/^\/+|\/+$/g, "");
    const parts = stripped ? stripped.split("/") : [];
    const owner2 = (parts[0] || "").toLowerCase();
    const name2 = (parts[1] || "").replace(/\.git$/i, "").toLowerCase();
    if (parts.length < 2 || !/^[a-z0-9][a-z0-9-]{0,38}$/.test(owner2) || !/^[a-z0-9_.-]{1,100}$/.test(name2) || name2 === "." || name2 === "..") {
      throw failure("\u8BF7\u8F93\u5165\u6709\u6548\u7684 GitHub \u4ED3\u5E93\u5730\u5740\u6216 owner/repo");
    }
    let extractedRef2 = "";
    let extractedSubdir2 = "";
    if (parts.length > 2) {
      if (parts[2] === "tree" && parts[3]) {
        extractedRef2 = decodeSegment(parts[3]);
        extractedSubdir2 = parts.slice(4).map(decodeSegment).join("/");
      } else if (parts[2] === "blob" && parts[3]) {
        const extracted = extractBlobSubdirectory(parts.slice(3).map(decodeSegment).join("/"));
        extractedRef2 = extracted.ref;
        extractedSubdir2 = extracted.subdirectory;
      } else {
        throw failure("\u8BF7\u8F93\u5165\u6709\u6548\u7684 GitHub \u4ED3\u5E93\u3001\u76EE\u5F55\u6216 SKILL.md \u94FE\u63A5");
      }
    }
    const ref2 = validateRef(explicitRef || extractedRef2);
    const subdirectory2 = safeGitSubpath(explicitSubdir || extractedSubdir2, true);
    const source2 = urlObj.protocol === "https:" ? { owner: owner2, name: name2, ref: ref2, subdirectory: subdirectory2 } : { owner: owner2, name: name2, ref: ref2, subdirectory: subdirectory2, url: `http://github.com/${owner2}/${name2}` };
    return {
      source: source2,
      cloneUrl: `${urlObj.protocol}//github.com/${owner2}/${name2}.git`,
      host,
      id: computeRepoId(source2)
    };
  }
  let targetPath = urlObj.pathname;
  let extractedRef = "";
  let extractedSubdir = "";
  const markers = [
    { marker: "/-/tree/", isBlob: false },
    { marker: "/-/blob/", isBlob: true },
    { marker: "/src/branch/", isBlob: false },
    { marker: "/src/tag/", isBlob: false },
    { marker: "/tree/", isBlob: false },
    { marker: "/blob/", isBlob: true }
  ];
  for (const { marker, isBlob } of markers) {
    const idx = targetPath.indexOf(marker);
    if (idx !== -1) {
      const rest = targetPath.slice(idx + marker.length).replace(/\/+$/, "");
      targetPath = targetPath.slice(0, idx);
      if (!rest) throw failure("\u4ED3\u5E93\u5206\u652F\u6216\u76EE\u5F55\u94FE\u63A5\u4E0D\u5B8C\u6574");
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
    throw failure("\u4ED3\u5E93\u5730\u5740\u5FC5\u987B\u5305\u542B\u7EC4\u7EC7/\u7528\u6237\u540D\u4E0E\u4ED3\u5E93\u540D");
  }
  if (segments.some((seg) => !seg || seg === "." || seg === ".." || !/^[A-Za-z0-9_.-]{1,100}$/.test(seg))) {
    throw failure("\u4ED3\u5E93\u8DEF\u5F84\u5305\u542B\u65E0\u6548\u5B57\u7B26");
  }
  const rawName = segments[segments.length - 1].replace(/\.git$/i, "");
  const name = rawName.toLowerCase();
  if (!name || name === "." || name === "..") {
    throw failure("\u4ED3\u5E93\u540D\u79F0\u65E0\u6548");
  }
  const ownerSegments = segments.slice(0, -1);
  const owner = ownerSegments.join("/").toLowerCase();
  const canonicalRepoPath = `/${ownerSegments.join("/")}/${rawName}`;
  const canonicalUrl = `${urlObj.protocol}//${host}${canonicalRepoPath}`;
  const ref = validateRef(explicitRef || extractedRef);
  const subdirectory = safeGitSubpath(explicitSubdir || extractedSubdir, true);
  const source = { owner, name, ref, subdirectory, url: canonicalUrl };
  return {
    source,
    cloneUrl: `${canonicalUrl}.git`,
    host,
    id: computeRepoId(source)
  };
}
export {
  computeRepoId,
  isValidRepoDomain,
  parseGitRepoUrl,
  resolveGitRepoConfig,
  safeGitSubpath,
  summarizeGitRepoConfig
};
