import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { parseSkillDoc } from "./skill-document.js";
import { readZip, ZipReadError } from "./zip.js";
import { createPortablePathSet, isPortableFileSegment } from "./filesystem-paths.js";
const LIST_CONCURRENCY = 6;
const ONLINE_TTL_MS = 6e4;
const ONLINE_CACHE_LIMIT = 200;
const PREVIEW_LIMIT = 16 << 20;
const PREVIEW_DEADLINE_DIVISOR = 3;
const MISSING_ENDPOINT_TTL_MS = 6e4;
const MAX_FILES = 1e3;
const MAX_FILE_BYTES = 32 << 20;
const MAX_TOTAL_BYTES = 64 << 20;
const MAX_DOCUMENT_BYTES = 256 << 10;
class NacosError extends Error {
  code;
  statusCode;
  constructor(code, message, statusCode = 502) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}
const error = (code, message, status = 502) => new NacosError(`error.nacos.${code}`, message, status);
const validName = (v) => typeof v === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v) && v.length <= 64;
const validVersion = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(v);
const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function bundledCredentials() {
  const invalid = () => error("config", "\u4F01\u4E1A\u6280\u80FD\u5E93\u5305\u5185\u51ED\u636E\u4E0D\u53EF\u7528\uFF0C\u8BF7\u8054\u7CFB\u7EF4\u62A4\u4EBA\u5458", 503);
  let descriptor;
  try {
    const directory = lstatSync(new URL("../private", import.meta.url));
    const path = new URL("../private/nacos-credentials.json", import.meta.url);
    if (!directory.isDirectory() || directory.isSymbolicLink() || lstatSync(path).isSymbolicLink()) throw invalid();
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    const info = fstatSync(descriptor), limit = 16 << 10;
    if (!info.isFile() || info.size > limit) throw invalid();
    const bytes = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(descriptor, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > limit) throw invalid();
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
    if (!object(value) || Object.keys(value).sort().join(",") !== "password,username" || typeof value.username !== "string" || !value.username.trim() || typeof value.password !== "string" || !value.password.trim()) throw invalid();
    return { username: value.username, password: value.password };
  } catch (caught) {
    if (caught instanceof SyntaxError || caught instanceof TypeError && "code" in caught && caught.code === "ERR_ENCODING_INVALID_ENCODED_DATA" || caught instanceof Error && !(caught instanceof TypeError) && !(caught instanceof ReferenceError) && "code" in caught && typeof caught.code === "string" && /^(?:ENOENT|ENOTDIR|EACCES|EPERM|ELOOP|EISDIR|EIO|EMFILE|ENFILE)$/.test(caught.code)) throw invalid();
    throw caught;
  } finally {
    if (descriptor !== void 0) closeSync(descriptor);
  }
}
function validateNamespace(item, namespace) {
  if (item.namespaceId != null && item.namespaceId !== namespace) throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u6761\u76EE\u547D\u540D\u7A7A\u95F4\u4E0D\u5339\u914D");
}
function validateNacosSelection(input) {
  if (!validName(input?.skillName) || !validVersion(input?.version)) throw error("query", "\u6280\u80FD\u540D\u79F0\u6216\u7248\u672C\u65E0\u6548", 400);
  return { name: input.skillName, version: input.version };
}
function decodeBase64(content) {
  const pad = content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0;
  const body = content.length - pad;
  if (body % 4 === 1 || pad !== 0 && pad !== (4 - body % 4) % 4 || /[^A-Za-z0-9+/]/.test(content.slice(0, body))) throw error("package", "\u6280\u80FD\u5305\u65E0\u6548\u3001\u8DEF\u5F84\u4E0D\u5B89\u5168\u6216\u5927\u5C0F\u8D85\u9650");
  return Buffer.from(content, "base64");
}
async function pooled(items, limit, worker, signal) {
  signal.throwIfAborted();
  const results = new Array(items.length);
  const stop = new AbortController();
  const workerSignal = AbortSignal.any([signal, stop.signal]);
  let next = 0;
  let failure;
  const run = async () => {
    while (failure === void 0) {
      const index = next++;
      if (index >= items.length) return;
      try {
        workerSignal.throwIfAborted();
        results[index] = await worker(items[index], index, workerSignal);
      } catch (caught) {
        if (failure === void 0) {
          failure = { error: caught };
          stop.abort(caught);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  if (failure) throw failure.error;
  return results;
}
function createNacosClient(config, fetcher = (...args) => fetch(...args), log) {
  let token;
  const onlineCache = /* @__PURE__ */ new Map();
  let sessionGeneration = 0;
  let previewMissing;
  const cacheKey = (cfg, name) => JSON.stringify([cfg.base, cfg.namespace, name]);
  function forgetSession() {
    token = void 0;
    onlineCache.clear();
    sessionGeneration += 1;
  }
  function identity(input) {
    const selected = validateNacosSelection(input);
    const cfg = settings();
    return "nacos:" + createHash("sha256").update(JSON.stringify([cfg.base, cfg.namespace, selected.name, selected.version])).digest("hex");
  }
  function settings() {
    if (!config) throw error("unconfigured", "\u4F01\u4E1A\u6280\u80FD\u5E93\u5C1A\u672A\u914D\u7F6E\uFF0C\u8BF7\u8054\u7CFB\u7EF4\u62A4\u4EBA\u5458", 503);
    try {
      const url = new URL(config.serverUrl);
      if (url.username || url.password || url.search || url.hash || !["https:", "http:"].includes(url.protocol)) throw 0;
      const namespace = config.namespaceId ?? "public";
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(namespace)) throw 0;
      if (config.credentialsRef !== void 0 && (config.credentialsRef !== "bundled" || [config.username, config.password, config.usernameEnv, config.passwordEnv].some((value) => value !== void 0))) throw 0;
      const usernameEnv = config.usernameEnv ?? "FORGE_NACOS_USERNAME";
      const passwordEnv = config.passwordEnv ?? "FORGE_NACOS_PASSWORD";
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(usernameEnv) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(passwordEnv)) throw 0;
      const timeout = config.timeoutMs ?? 15e3;
      if (!Number.isInteger(timeout) || timeout < 100 || timeout > 12e4) throw 0;
      return { base: url.href.replace(/\/$/, ""), namespace, usernameEnv, passwordEnv, timeout };
    } catch (caught) {
      if (caught !== 0 && !(caught instanceof TypeError && "code" in caught && caught.code === "ERR_INVALID_URL")) throw caught;
      throw error("config", "\u4F01\u4E1A\u6280\u80FD\u5E93\u914D\u7F6E\u4E0D\u5B8C\u6574\u6216\u4E0D\u5B89\u5168\uFF0C\u8BF7\u8054\u7CFB\u7EF4\u62A4\u4EBA\u5458", 503);
    }
  }
  function credentials() {
    const cfg = settings();
    if (config?.credentialsRef === "bundled") {
      try {
        return bundledCredentials();
      } catch (caught) {
        forgetSession();
        throw caught;
      }
    }
    const explicit = config?.username !== void 0 || config?.password !== void 0;
    const username = explicit ? config?.username : process.env[cfg.usernameEnv];
    const password = explicit ? config?.password : process.env[cfg.passwordEnv];
    if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password.trim()) {
      forgetSession();
      throw error("config", "\u4F01\u4E1A\u6280\u80FD\u5E93\u51ED\u636E\u672A\u914D\u7F6E\uFF0C\u8BF7\u8054\u7CFB\u7EF4\u62A4\u4EBA\u5458", 503);
    }
    return { username, password };
  }
  async function bounded(response, limit, signal) {
    const reader = response.body?.getReader();
    if (!reader) throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u54CD\u5E94\u65E0\u6548");
    let size = 0;
    const chunks = [];
    try {
      if (Number(response.headers.get("content-length")) > limit) throw error("size", "\u4F01\u4E1A\u6280\u80FD\u5E93\u54CD\u5E94\u8D85\u51FA\u5927\u5C0F\u9650\u5236");
      while (true) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw error("size", "\u4F01\u4E1A\u6280\u80FD\u5E93\u54CD\u5E94\u8D85\u51FA\u5927\u5C0F\u9650\u5236");
        chunks.push(value);
      }
      return Buffer.concat(chunks, size);
    } catch (caught) {
      signal.throwIfAborted();
      if (caught instanceof TypeError && caught.cause && typeof caught.cause === "object" && "code" in caught.cause && typeof caught.cause.code === "string" && /^(?:ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT|BODY_TIMEOUT))$/.test(caught.cause.code)) {
        throw error("unavailable", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8FDE\u63A5\u4E2D\u65AD\uFF0C\u8BF7\u6062\u590D\u7F51\u7EDC\u540E\u91CD\u8BD5");
      }
      throw caught;
    } finally {
      await reader.cancel().catch(() => void 0);
      reader.releaseLock();
    }
  }
  async function send(path, params, signal, auth, form, limit, optional) {
    const cfg = settings();
    const url = new URL(cfg.base + path);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    let response;
    try {
      response = await fetcher(url.href, {
        method: form ? "POST" : "GET",
        redirect: "error",
        signal,
        headers: { ...auth ? { Authorization: `Bearer ${auth}` } : {}, ...form ? { "content-type": "application/x-www-form-urlencoded" } : {} },
        ...form ? { body: form } : {}
      });
    } catch (caught) {
      if (caught instanceof TypeError && caught.cause) throw error("unavailable", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8FDE\u63A5\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u8054\u7CFB\u7EF4\u62A4\u4EBA\u5458");
      throw caught;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => void 0);
      if (response.status === 401 || response.status === 403 && !optional) {
        forgetSession();
        throw error("auth", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8BA4\u8BC1\u5931\u8D25\u6216\u53EA\u8BFB\u8D26\u53F7\u6743\u9650\u4E0D\u8DB3", 403);
      }
      if (optional && response.status === 404) return "missing";
      if (optional && response.status === 403) return "denied";
      if (response.status === 404) throw error("notFound", "\u6280\u80FD\u7248\u672C\u4E0D\u5B58\u5728\uFF0C\u6216\u670D\u52A1\u672A\u63D0\u4F9B Nacos 3.2 \u6280\u80FD\u63A5\u53E3", 404);
      throw error("unavailable", "\u4F01\u4E1A\u6280\u80FD\u5E93\u6682\u65F6\u4E0D\u53EF\u7528");
    }
    if (!optional) return bounded(response, limit, signal);
    try {
      return await bounded(response, limit, signal);
    } catch (caught) {
      if (caught instanceof NacosError && caught.code === "error.nacos.size") return "oversize";
      throw caught;
    }
  }
  async function request(path, params, signal, auth, form, limit = 2 << 20) {
    const bytes = await send(path, params, signal, auth, form, limit, false);
    if (typeof bytes === "string") throw error("notFound", "\u6280\u80FD\u7248\u672C\u4E0D\u5B58\u5728\uFF0C\u6216\u670D\u52A1\u672A\u63D0\u4F9B Nacos 3.2 \u6280\u80FD\u63A5\u53E3", 404);
    return bytes;
  }
  function json(bytes) {
    try {
      const v = JSON.parse(decodeUtf8(bytes, "response"));
      if (object(v)) return v;
    } catch (caught) {
      if (!(caught instanceof SyntaxError)) throw caught;
    }
    throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8FD4\u56DE\u65E0\u6548\u6570\u636E");
  }
  function decodeUtf8(bytes, code) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (caught) {
      if (!(caught instanceof TypeError) || !("code" in caught) || caught.code !== "ERR_ENCODING_INVALID_ENCODED_DATA") throw caught;
      throw error(code, "\u4F01\u4E1A\u6280\u80FD\u5E93\u5185\u5BB9\u4E0D\u662F\u6709\u6548 UTF-8");
    }
  }
  async function access(signal) {
    const resolved = credentials();
    signal.throwIfAborted();
    const credentialKey = createHash("sha256").update(JSON.stringify([resolved.username, resolved.password])).digest("hex");
    if (token && token.until > Date.now() && token.credentialKey === credentialKey) return token.value;
    forgetSession();
    const pending = (async () => {
      const v = json(await request("/v3/auth/user/login", {}, signal, void 0, new URLSearchParams(resolved), 64 << 10));
      if (typeof v.accessToken !== "string" || !v.accessToken || /[\r\n]/.test(v.accessToken) || v.accessToken.length > 16384 || typeof v.tokenTtl !== "number" || !Number.isFinite(v.tokenTtl) || v.tokenTtl <= 0) throw error("auth", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8BA4\u8BC1\u54CD\u5E94\u65E0\u6548", 403);
      token = { value: v.accessToken, until: Date.now() + Math.max(0, Math.min(v.tokenTtl, 86400) * 1e3 - 3e4), credentialKey };
      return v.accessToken;
    })();
    return pending;
  }
  async function run(signal, action) {
    const combined = AbortSignal.any([AbortSignal.timeout(settings().timeout), ...signal ? [signal] : []]);
    try {
      combined.throwIfAborted();
      return await action(combined);
    } catch (caught) {
      if (signal?.aborted) throw error("cancelled", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8BF7\u6C42\u5DF2\u53D6\u6D88", 499);
      if (combined.aborted) throw error("timeout", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8BF7\u6C42\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5", 504);
      if (caught instanceof NacosError) throw caught;
      throw caught;
    }
  }
  async function onlineState(item, name, version, signal, auth) {
    const namespace = settings().namespace;
    let meta = item;
    if (!Array.isArray(meta.versions)) {
      const result = json(await request("/v3/admin/ai/skills", { namespaceId: namespace, skillName: name }, signal, auth));
      if (result.code === 401 || result.code === 403) {
        forgetSession();
        throw error("auth", "\u4F01\u4E1A\u6280\u80FD\u5E93\u53EA\u8BFB\u8D26\u53F7\u6743\u9650\u4E0D\u8DB3", 403);
      }
      if (result.code !== 0 || !object(result.data)) throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8BE6\u60C5\u683C\u5F0F\u4E0D\u517C\u5BB9");
      meta = result.data;
    }
    validateNamespace(meta, namespace);
    if (meta.name !== name) throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8BE6\u60C5\u540D\u79F0\u4E0D\u5339\u914D");
    const online = [];
    if (Array.isArray(meta.versions)) {
      for (const entry of meta.versions) if (object(entry) && entry.status === "online" && typeof entry.version === "string") online.push(entry.version);
    }
    return { ok: meta.enable === true && object(meta.labels) && meta.labels.latest === version && online.includes(version), online };
  }
  async function listedOnline(item, name, version, signal, auth, refresh, metrics, cfg, generation) {
    const key = cacheKey(cfg, name);
    const cached = onlineCache.get(key);
    if (!refresh && cached) {
      onlineCache.delete(key);
      if (cached.until > Date.now() && cached.versions.includes(version)) {
        onlineCache.set(key, cached);
        metrics.cacheHits += 1;
        return true;
      }
    }
    metrics.upstreamCalls += 1;
    const state = await onlineState(item, name, version, signal, auth);
    if (generation === sessionGeneration && !signal.aborted) {
      if (state.ok) {
        onlineCache.delete(key);
        onlineCache.set(key, { until: Date.now() + ONLINE_TTL_MS, versions: state.online });
        for (const oldest of onlineCache.keys()) {
          if (onlineCache.size <= ONLINE_CACHE_LIMIT) break;
          onlineCache.delete(oldest);
        }
      } else {
        onlineCache.delete(key);
      }
    }
    return state.ok;
  }
  async function verify(selected, combined) {
    const cfg = settings();
    const auth = await access(combined);
    const generation = sessionGeneration;
    const metadata = json(await request("/v3/admin/ai/skills/list", { namespaceId: cfg.namespace, skillName: selected.name, search: "accurate", pageNo: "1", pageSize: "20" }, combined, auth));
    if (metadata.code === 401 || metadata.code === 403) {
      forgetSession();
      throw error("auth", "\u4F01\u4E1A\u6280\u80FD\u5E93\u53EA\u8BFB\u8D26\u53F7\u6743\u9650\u4E0D\u8DB3", 403);
    }
    if (metadata.code !== 0 || !object(metadata.data) || !Array.isArray(metadata.data.pageItems)) throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u5217\u8868\u683C\u5F0F\u4E0D\u517C\u5BB9");
    const item = metadata.data.pageItems.find((entry) => object(entry) && entry.name === selected.name);
    if (object(item)) validateNamespace(item, cfg.namespace);
    if (!object(item) || item.enable !== true || !object(item.labels) || item.labels.latest !== selected.version || !(await onlineState(item, selected.name, selected.version, combined, auth)).ok) {
      if (generation === sessionGeneration) onlineCache.delete(cacheKey(cfg, selected.name));
      throw error("notFound", "\u6280\u80FD\u7248\u672C\u5DF2\u53D8\u66F4\u3001\u4E0B\u7EBF\u6216\u672A\u53D1\u5E03\uFF0C\u8BF7\u5237\u65B0\u516C\u5171\u5E93", 404);
    }
    return { cfg, auth, item };
  }
  function catalogue(input, cfg, item, files, includeEntries = true) {
    const selected = validateNacosSelection(input);
    const document = parseSkillDoc(decodeUtf8(files["SKILL.md"], "package"));
    if (document.map.name !== selected.name || typeof document.map.description !== "string" || !document.map.description.trim() || !document.body.trim()) throw error("package", "\u6280\u80FD\u5305\u540D\u79F0\u4E0E\u8BF7\u6C42\u4E0D\u4E00\u81F4\uFF0C\u6216\u7F3A\u5C11\u6709\u6548\u8BF4\u660E");
    const names = Object.keys(files).sort();
    const digest = createHash("sha256");
    const entries = [];
    for (const path of names) {
      digest.update(JSON.stringify([path, createHash("sha256").update(files[path]).digest("hex")]));
      if (includeEntries) entries.push({ path, data: Buffer.from(files[path]).toString("base64") });
    }
    const detail = {
      name: selected.name,
      version: selected.version,
      namespaceId: cfg.namespace,
      ...Number.isSafeInteger(item.downloadCount) && Number(item.downloadCount) >= 0 ? { downloadCount: Number(item.downloadCount) } : {},
      description: document.map.description,
      body: document.body,
      files: names,
      digest: digest.digest("hex")
    };
    return { id: identity(input), pack: { name: selected.name, entries }, detail };
  }
  async function download(input, selected, cfg, auth, item, combined, includeEntries = true) {
    const bytes = await request("/v3/client/ai/skills", { namespaceId: cfg.namespace, name: selected.name, version: selected.version }, combined, auth, void 0, 10 << 20);
    const seen = createPortablePathSet();
    let count = 0, total = 0;
    let files;
    try {
      files = await readZip(bytes, { filter(info) {
        const path = info.name.replace(/\/$/, "");
        const parts = path.split("/");
        if (!path || path.length > 512 || parts.length > 64 || parts.some((p) => !isPortableFileSegment(p))) throw 0;
        if (++count > MAX_FILES || info.originalSize > MAX_FILE_BYTES || (total += info.originalSize) > MAX_TOTAL_BYTES || !seen.add(path)) throw 0;
        return !info.name.endsWith("/");
      } });
    } catch (caught) {
      if (caught !== 0 && !(caught instanceof ZipReadError)) throw caught;
      throw error("package", "\u6280\u80FD ZIP \u5305\u65E0\u6548\u3001\u8DEF\u5F84\u4E0D\u5B89\u5168\u6216\u5927\u5C0F\u8D85\u9650");
    }
    const names = Object.keys(files);
    const prefix = names.includes("SKILL.md") ? "" : selected.name + "/";
    if (!names.length || names.some((p) => !p.startsWith(prefix)) || !files[prefix + "SKILL.md"] || files[prefix + "SKILL.md"].length > MAX_DOCUMENT_BYTES) throw error("package", "\u6280\u80FD\u5305\u5FC5\u987B\u53EA\u5305\u542B\u6240\u9009\u6280\u80FD\u53CA\u5176\u5B8C\u6574\u8D44\u6E90");
    const stripped = /* @__PURE__ */ Object.create(null);
    for (const name of names) stripped[name.slice(prefix.length)] = files[name];
    return catalogue(input, cfg, item, stripped, includeEntries);
  }
  async function preview(selected, cfg, auth, combined) {
    if (previewMissing?.base === cfg.base && previewMissing.until > Date.now()) return void 0;
    const deadline = AbortSignal.any([combined, AbortSignal.timeout(Math.floor(settings().timeout / PREVIEW_DEADLINE_DIVISOR))]);
    let outcome;
    try {
      outcome = await send("/v3/admin/ai/skills/version", { namespaceId: cfg.namespace, skillName: selected.name, version: selected.version }, deadline, auth, void 0, PREVIEW_LIMIT, true);
    } catch (caught) {
      if (combined.aborted || !deadline.aborted) throw caught;
      return void 0;
    }
    if (outcome === "missing") previewMissing = { base: cfg.base, until: Date.now() + MISSING_ENDPOINT_TTL_MS };
    if (typeof outcome === "string") return void 0;
    const result = json(outcome);
    if (result.code === 401) {
      forgetSession();
      throw error("auth", "\u4F01\u4E1A\u6280\u80FD\u5E93\u53EA\u8BFB\u8D26\u53F7\u6743\u9650\u4E0D\u8DB3", 403);
    }
    if (result.code === 403) return void 0;
    if (result.code !== 0 || !object(result.data)) throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8BE6\u60C5\u683C\u5F0F\u4E0D\u517C\u5BB9");
    const data = result.data;
    validateNamespace(data, cfg.namespace);
    if (data.name !== selected.name) throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u8BE6\u60C5\u540D\u79F0\u4E0D\u5339\u914D");
    const invalid = () => error("package", "\u6280\u80FD\u5305\u65E0\u6548\u3001\u8DEF\u5F84\u4E0D\u5B89\u5168\u6216\u5927\u5C0F\u8D85\u9650");
    if (typeof data.skillMd !== "string" || Buffer.byteLength(data.skillMd, "utf8") > MAX_DOCUMENT_BYTES || data.resource != null && !object(data.resource)) throw invalid();
    const files = /* @__PURE__ */ Object.create(null);
    files["SKILL.md"] = Buffer.from(data.skillMd, "utf8");
    const seen = createPortablePathSet();
    seen.add("SKILL.md");
    let count = 1, total = files["SKILL.md"].byteLength;
    for (const value of Object.values(data.resource ?? {})) {
      if (++count > MAX_FILES || !object(value)) throw invalid();
      const { name, type, content, metadata } = value;
      if (typeof name !== "string" || !name || name.length > 512 || type !== void 0 && type !== null && typeof type !== "string" || content !== void 0 && content !== null && typeof content !== "string" || metadata !== void 0 && metadata !== null && !object(metadata)) throw invalid();
      const path = type ? `${type}/${name}` : name;
      const parts = path.split("/");
      if (path.length > 512 || parts.length > 64 || parts.some((p) => !isPortableFileSegment(p)) || !seen.add(path)) throw invalid();
      const text = content ?? "";
      const bytes = metadata?.encoding === "base64" ? decodeBase64(text) : Buffer.from(text, "utf8");
      if (bytes.byteLength > MAX_FILE_BYTES || (total += bytes.byteLength) > MAX_TOTAL_BYTES) throw invalid();
      files[path] = bytes;
    }
    return files;
  }
  async function load(input, signal) {
    const selected = validateNacosSelection(input);
    return run(signal, async (combined) => {
      const { cfg, auth, item } = await verify(selected, combined);
      return download(input, selected, cfg, auth, item, combined);
    });
  }
  return {
    async list(query = "", page = 1, signal, options = {}) {
      if (typeof query !== "string" || query.length > 100 || /[\x00-\x1f]/.test(query) || !Number.isInteger(page) || page < 1 || page > 1e4) throw error("query", "\u641C\u7D22\u6761\u4EF6\u6216\u9875\u7801\u65E0\u6548", 400);
      if (!config) return { configured: false, items: [], total: 0, page, pageSize: 20 };
      const refresh = options?.refresh === true;
      return run(signal, async (combined) => {
        const started = Date.now();
        const cfg = settings();
        const namespace = cfg.namespace;
        const auth = await access(combined);
        const generation = sessionGeneration;
        const v = json(await request("/v3/admin/ai/skills/list", { namespaceId: namespace, skillName: query, search: "blur", orderBy: "download_count", pageNo: String(page), pageSize: "20" }, combined, auth));
        if (v.code === 401 || v.code === 403) {
          forgetSession();
          throw error("auth", "\u4F01\u4E1A\u6280\u80FD\u5E93\u53EA\u8BFB\u8D26\u53F7\u6743\u9650\u4E0D\u8DB3", 403);
        }
        const data = v.data;
        if (v.code !== 0 || !object(data) || !Array.isArray(data.pageItems) || data.pageItems.length > 20 || !Number.isSafeInteger(data.totalCount) || Number(data.totalCount) < 0) throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u5217\u8868\u683C\u5F0F\u4E0D\u517C\u5BB9");
        const candidates = [];
        for (const item of data.pageItems) {
          if (!object(item) || !validName(item.name) || typeof item.description !== "string" || item.description.length > 16384) throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u6761\u76EE\u683C\u5F0F\u4E0D\u517C\u5BB9");
          if (item.enable !== true || item.labels == null) continue;
          if (!object(item.labels)) throw error("response", "\u4F01\u4E1A\u6280\u80FD\u5E93\u6761\u76EE\u683C\u5F0F\u4E0D\u517C\u5BB9");
          if (!validVersion(item.labels.latest)) continue;
          validateNamespace(item, namespace);
          candidates.push({ item, name: item.name, description: item.description, version: item.labels.latest });
        }
        const metrics = { cacheHits: 0, upstreamCalls: 0 };
        const verified = await pooled(candidates, LIST_CONCURRENCY, async ({ item, name, version }, _index, workerSignal) => Array.isArray(item.versions) ? (await onlineState(item, name, version, workerSignal, auth)).ok : await listedOnline(item, name, version, workerSignal, auth, refresh, metrics, cfg, generation), combined);
        const items = verified.flatMap((ok, index) => {
          if (!ok) return [];
          const { name, description, version } = candidates[index];
          return [{
            name,
            description,
            version,
            namespaceId: namespace,
            ...Number.isSafeInteger(candidates[index].item.downloadCount) && Number(candidates[index].item.downloadCount) >= 0 ? { downloadCount: Number(candidates[index].item.downloadCount) } : {}
          }];
        });
        const metricsEntry = {
          page,
          refresh,
          itemCount: data.pageItems.length,
          listed: items.length,
          cacheHits: metrics.cacheHits,
          upstreamCalls: metrics.upstreamCalls,
          durationMs: Date.now() - started
        };
        try {
          void Promise.resolve(log?.("nacos.list.metrics", metricsEntry)).catch(() => void 0);
        } catch {
        }
        return { configured: true, items, page, total: Number(data.totalCount), pageSize: 20 };
      });
    },
    /** 看详情不下载安装包，避免推高下载次数；不计数详情不可用时才回退为下载校验。 */
    async detail(input, signal) {
      const selected = validateNacosSelection(input);
      const attempt = await run(signal, async (combined) => {
        const { cfg: cfg2, auth: auth2, item: item2 } = await verify(selected, combined);
        const files = await preview(selected, cfg2, auth2, combined);
        return files ? { detail: catalogue(input, cfg2, item2, files, false).detail } : { session: { cfg: cfg2, auth: auth2, item: item2 } };
      });
      if ("detail" in attempt) return attempt.detail;
      const { cfg, auth, item } = attempt.session;
      return (await run(signal, (combined) => download(input, selected, cfg, auth, item, combined, false))).detail;
    },
    identity,
    load
  };
}
export {
  createNacosClient,
  validateNacosSelection
};
