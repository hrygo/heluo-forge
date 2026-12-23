import { createHash } from "node:crypto";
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
const NAMESPACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function isValidNacosServerUrl(raw) {
  if (typeof raw !== "string" || !raw.trim() || raw.trim() !== raw) return false;
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const url = new URL(raw);
    return ["http:", "https:"].includes(url.protocol) && Boolean(url.hostname) && !url.username && !url.password && !url.search && !url.hash && url.pathname.endsWith("/nacos");
  } catch (caught) {
    if (caught instanceof TypeError && "code" in caught && caught.code === "ERR_INVALID_URL") return false;
    throw caught;
  }
}
function validateEnterpriseConfig(input) {
  if (!object(input)) return { issues: [{ path: [], message: "Expected skills-manager configuration object" }] };
  const issues = [];
  const value = {};
  for (const key of Object.keys(input)) {
    if (key !== "dev" && key !== "office") issues.push({ path: [key], message: "Unknown enterprise configuration field" });
  }
  for (const zone of ["dev", "office"]) {
    if (input[zone] === void 0) continue;
    const raw = input[zone];
    if (!object(raw)) {
      issues.push({ path: [zone], message: `Invalid ${zone} Nacos configuration` });
      continue;
    }
    for (const key of Object.keys(raw)) {
      if (key !== "serverUrl" && key !== "namespaceId") issues.push({ path: [zone, key], message: `Unknown ${zone} Nacos field` });
    }
    if (!isValidNacosServerUrl(raw.serverUrl)) {
      issues.push({ path: [zone, "serverUrl"], message: `${zone}.serverUrl must be an http or https URL ending with /nacos, without userinfo, query or fragment` });
    }
    if (typeof raw.namespaceId !== "string" || !NAMESPACE_ID_RE.test(raw.namespaceId)) {
      issues.push({ path: [zone, "namespaceId"], message: `${zone}.namespaceId must be 1 to 128 valid characters` });
    }
    if (issues.every((issue) => issue.path[0] !== zone)) {
      value[zone] = { serverUrl: raw.serverUrl, namespaceId: raw.namespaceId };
    }
  }
  return issues.length > 0 ? { issues } : { value };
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
function createNacosClient(config, fetcher = (...args) => fetch(...args), logOrHost, hostArg) {
  const log = typeof logOrHost === "function" ? logOrHost : void 0;
  const host = typeof logOrHost === "function" ? hostArg : logOrHost;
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
  function resolvedConfig() {
    const rawRow = host?.fiber !== void 0 ? host.fiber.rawConfig?.nacos : config;
    const base = host?.get?.("forgeEnterpriseBase");
    const zone = base?.network?.zone;
    const enterpriseZone = zone === "dev" || zone === "office" ? base?.skillsManager?.[zone] : void 0;
    if (!enterpriseZone) return rawRow;
    const rowHasCredentials = rawRow !== void 0 && (rawRow.username !== void 0 || rawRow.password !== void 0 || rawRow.usernameEnv !== void 0 || rawRow.passwordEnv !== void 0 || rawRow.credentialRefs !== void 0 || "credentialsRef" in rawRow);
    if (rowHasCredentials) return { ...enterpriseZone, ...rawRow };
    return {
      ...enterpriseZone,
      ...rawRow,
      credentialRefs: {
        username: `skills_manager_${zone}_username`,
        password: `skills_manager_${zone}_password`
      }
    };
  }
  function identity(input) {
    const selected = validateNacosSelection(input);
    const cfg = settings();
    return "nacos:" + createHash("sha256").update(JSON.stringify([cfg.base, cfg.namespace, selected.name, selected.version])).digest("hex");
  }
  function seriesIdentity(skillName) {
    if (!validName(skillName)) throw error("query", "\u6280\u80FD\u540D\u79F0\u6216\u7248\u672C\u65E0\u6548", 400);
    const cfg = settings();
    return "nacos-series:" + createHash("sha256").update(JSON.stringify([cfg.base, cfg.namespace, skillName])).digest("hex");
  }
  function settings() {
    const active = resolvedConfig();
    if (!active) throw error("unconfigured", "\u4F01\u4E1A\u6280\u80FD\u5E93\u5C1A\u672A\u914D\u7F6E\uFF0C\u8BF7\u8054\u7CFB\u7EF4\u62A4\u4EBA\u5458", 503);
    try {
      if (!isValidNacosServerUrl(active.serverUrl)) throw 0;
      const url = new URL(active.serverUrl);
      const namespace = active.namespaceId ?? (active.credentialRefs !== void 0 ? "" : "public");
      if (!NAMESPACE_ID_RE.test(namespace)) throw 0;
      if ("credentialsRef" in active && active.credentialsRef !== void 0) throw 0;
      if (active.credentialRefs !== void 0) {
        if (!object(active.credentialRefs) || typeof active.credentialRefs.username !== "string" || !IDENTIFIER_RE.test(active.credentialRefs.username) || typeof active.credentialRefs.password !== "string" || !IDENTIFIER_RE.test(active.credentialRefs.password) || [active.username, active.password, active.usernameEnv, active.passwordEnv].some((value) => value !== void 0)) throw 0;
      }
      const usernameEnv = active.usernameEnv ?? "FORGE_NACOS_USERNAME";
      const passwordEnv = active.passwordEnv ?? "FORGE_NACOS_PASSWORD";
      if (!IDENTIFIER_RE.test(usernameEnv) || !IDENTIFIER_RE.test(passwordEnv)) throw 0;
      const timeout = active.timeoutMs ?? 15e3;
      if (!Number.isInteger(timeout) || timeout < 100 || timeout > 12e4) throw 0;
      return { active, base: url.href.replace(/\/$/, ""), namespace, usernameEnv, passwordEnv, timeout };
    } catch (caught) {
      if (caught !== 0 && !(caught instanceof TypeError && "code" in caught && caught.code === "ERR_INVALID_URL")) throw caught;
      throw error("config", "\u4F01\u4E1A\u6280\u80FD\u5E93\u914D\u7F6E\u4E0D\u5B8C\u6574\u6216\u4E0D\u5B89\u5168\uFF0C\u8BF7\u8054\u7CFB\u7EF4\u62A4\u4EBA\u5458", 503);
    }
  }
  async function credentials(cfg = settings()) {
    if (cfg.active.credentialRefs !== void 0) {
      const store = host?.get?.("credentials");
      if (!store || typeof store.resolve !== "function") {
        forgetSession();
        throw error("config", "\u4F01\u4E1A\u6280\u80FD\u5E93\u51ED\u636E\u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u8BF7\u8054\u7CFB\u7EF4\u62A4\u4EBA\u5458", 503);
      }
      const [userEntry, passEntry] = await Promise.all([
        store.resolve(cfg.active.credentialRefs.username),
        store.resolve(cfg.active.credentialRefs.password)
      ]);
      const username2 = userEntry?.value;
      const password2 = passEntry?.value;
      if (typeof username2 !== "string" || typeof password2 !== "string" || !username2.trim() || !password2.trim()) {
        forgetSession();
        throw error("config", "\u4F01\u4E1A\u6280\u80FD\u5E93\u51ED\u636E\u672A\u914D\u7F6E\uFF0C\u8BF7\u8054\u7CFB\u7EF4\u62A4\u4EBA\u5458", 503);
      }
      return { username: username2, password: password2 };
    }
    const explicit = cfg.active.username !== void 0 || cfg.active.password !== void 0;
    const username = explicit ? cfg.active.username : process.env[cfg.usernameEnv];
    const password = explicit ? cfg.active.password : process.env[cfg.passwordEnv];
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
    const cfg = settings();
    const zone = host?.get?.("forgeEnterpriseBase")?.network?.zone ?? null;
    const refs = cfg.active.credentialRefs;
    const keyOf = (parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    const refKey = refs ? keyOf([cfg.base, cfg.namespace, zone, refs.username, refs.password]) : void 0;
    if (refKey !== void 0 && token && token.until > Date.now() && token.credentialKey === refKey) return token.value;
    const resolved = await credentials(cfg);
    signal.throwIfAborted();
    const credentialKey = refKey ?? keyOf([cfg.base, cfg.namespace, zone, resolved.username, resolved.password]);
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
    const fileDigests = [];
    for (const path of names) {
      const fileHash = createHash("sha256").update(files[path]).digest("hex");
      digest.update(JSON.stringify([path, fileHash]));
      fileDigests.push({ path, hash: fileHash });
      if (includeEntries) entries.push({ path, data: Buffer.from(files[path]).toString("base64") });
    }
    fileDigests.sort((a, b) => a.path.localeCompare(b.path, "en"));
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
    return {
      id: identity(input),
      seriesId: seriesIdentity(selected.name),
      version: selected.version,
      namespaceId: cfg.namespace,
      pack: { name: selected.name, entries },
      detail,
      files,
      fileDigests
    };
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
  async function previewPackage(input, signal) {
    const selected = validateNacosSelection(input);
    const attempt = await run(signal, async (combined) => {
      const { cfg: cfg2, auth: auth2, item: item2 } = await verify(selected, combined);
      const files = await preview(selected, cfg2, auth2, combined);
      return files ? { pkg: catalogue(input, cfg2, item2, files, false) } : { session: { cfg: cfg2, auth: auth2, item: item2 } };
    });
    if ("pkg" in attempt) return attempt.pkg;
    const { cfg, auth, item } = attempt.session;
    return run(signal, (combined) => download(input, selected, cfg, auth, item, combined, false));
  }
  return {
    async list(query = "", page = 1, signal, options = {}) {
      if (typeof query !== "string" || query.length > 100 || /[\x00-\x1f]/.test(query) || !Number.isInteger(page) || page < 1 || page > 1e4) throw error("query", "\u641C\u7D22\u6761\u4EF6\u6216\u9875\u7801\u65E0\u6548", 400);
      if (!resolvedConfig()) return { configured: false, items: [], total: 0, page, pageSize: 20 };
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
      return (await previewPackage(input, signal)).detail;
    },
    previewPackage,
    identity,
    seriesIdentity,
    load
  };
}
export {
  createNacosClient,
  isValidNacosServerUrl,
  validateEnterpriseConfig,
  validateNacosSelection
};
