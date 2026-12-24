import { createHash } from "node:crypto";
import { parseSkillDoc } from "./skill-document.js";
import type { Archive, CatalogInstallation, FileDigest, Log, UploadInput } from "./types.js";
import { readZip, ZipReadError } from "./zip.js";
import { createPortablePathSet,isPortableFileSegment } from "./filesystem-paths.js";

/** 列表补查元数据的并发上限。只影响只读请求，安装等写入仍各自串行。 */
const LIST_CONCURRENCY = 6;
/** 肯定式在线缓存的存活时间与条数上限。下线、未发布等否定结论不缓存。 */
const ONLINE_TTL_MS = 60_000;
const ONLINE_CACHE_LIMIT = 200;
/** 不计数详情的响应上限。超过时改走下载校验，由 ZIP 规则给出最终结论。 */
const PREVIEW_LIMIT = 16 << 20;
/** 预览的时限占配置超时的这一分之一。到期即回退，回退的下载重新计时。 */
const PREVIEW_DEADLINE_DIVISOR = 3;
/**
 * 「实例未提供版本详情接口」这一结论的存活时间。HTTP 404 也可能来自资源恰好被删或网关误路由，
 * 所以只保留一段时间，到期后重新探测，避免一次误判让不计数详情在进程内永久停用。
 */
const MISSING_ENDPOINT_TTL_MS = 60_000;
/** 下载包与不计数详情共用的资源预算，口径与 ZIP 读取器一致。 */
const MAX_FILES = 1000;
const MAX_FILE_BYTES = 32 << 20;
const MAX_TOTAL_BYTES = 64 << 20;
const MAX_DOCUMENT_BYTES = 256 << 10;

export interface NacosConfig {
  serverUrl: string;
  namespaceId?: string;
  username?: string;
  password?: string;
  usernameEnv?: string;
  passwordEnv?: string;
  credentialRefs?: { username: string; password: string };
  timeoutMs?: number;
}
export interface EnterpriseNacosEnvironment {
  serverUrl: string;
  namespaceId: string;
}
export interface EnterpriseSkillsManagerConfig {
  dev?: EnterpriseNacosEnvironment;
  office?: EnterpriseNacosEnvironment;
}
export interface NacosCredentialStore {
  resolve?: (ref: string) => Promise<{ value?: unknown } | undefined>;
}
export interface NacosHost {
  fiber?: { rawConfig?: unknown };
  get?: {
    (key: "forgeEnterpriseBase"): {
      network?: { zone?: "dev" | "office" | null } | null;
      skillsManager?: EnterpriseSkillsManagerConfig;
    } | undefined;
    (key: "credentials"): NacosCredentialStore | undefined;
  };
}
export interface NacosSkill { name: string; description: string; version: string; namespaceId?: string; downloadCount?: number; installations?: CatalogInstallation[] }
export interface NacosPage { configured: boolean; items: NacosSkill[]; page: number; total: number; pageSize: number }
export interface NacosDetail extends NacosSkill { body: string; files: string[]; digest: string }
export type NacosSelection = { skillName?: unknown; version?: unknown };
/** 列表选项：refresh 为真时跳过在线缓存，向上游重新核对。 */
export interface NacosListOptions { refresh?: boolean }
/** 可选接口不可用的原因：调用方据此决定回退，并把「实例未提供」记在客户端实例内。 */
type Unavailable = "missing" | "denied" | "oversize";
class NacosError extends Error {
  readonly code: string;
  readonly statusCode: number;
  constructor(code: string, message: string, statusCode = 502) { super(message); this.code = code; this.statusCode = statusCode; }
}
const error = (code: string, message: string, status = 502) => new NacosError(`error.nacos.${code}`, message, status);
const validName = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v) && v.length <= 64;
const validVersion = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(v);
const NAMESPACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export function isValidNacosServerUrl(raw: unknown): raw is string {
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
/**
 * Validate the enterprise `skillsManager` namespace published on `forgeEnterpriseBase`
 * (and written to `.heluo-enterprise-config.json` by the employee build): per-network
 * `serverUrl` and `namespaceId` under `dev` and `office`. Secrets travel separately.
 */
export function validateEnterpriseConfig(input: unknown): { value?: EnterpriseSkillsManagerConfig; issues?: Array<{ path: string[]; message: string }> } {
  if (!object(input)) return { issues: [{ path: [], message: "Expected skills-manager configuration object" }] };
  const issues: Array<{ path: string[]; message: string }> = [];
  const value: EnterpriseSkillsManagerConfig = {};
  for (const key of Object.keys(input)) {
    if (key !== "dev" && key !== "office") issues.push({ path: [key], message: "Unknown enterprise configuration field" });
  }
  for (const zone of ["dev", "office"] as const) {
    if (input[zone] === undefined) continue;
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
    if (issues.every(issue => issue.path[0] !== zone)) {
      value[zone] = { serverUrl: raw.serverUrl as string, namespaceId: raw.namespaceId as string };
    }
  }
  return issues.length > 0 ? { issues } : { value };
}
function validateNamespace(item: Record<string, unknown>, namespace: string) {
  if (item.namespaceId != null && item.namespaceId !== namespace) throw error("response", "企业技能库条目命名空间不匹配");
}
export function validateNacosSelection(input: NacosSelection) {
  if (!validName(input?.skillName) || !validVersion(input?.version)) throw error("query", "技能名称或版本无效", 400);
  return { name: input.skillName, version: input.version };
}
/**
 * Nacos 以标准 base64 存二进制资源，导出时交给 Java 的严格解码器。这里按同一接受集合校验：
 * 只放宽它同样接受的省略填充，其余非法输入一律拒绝，避免预览摘要与安装包不一致。
 * 校验是一次线性扫描：逐段回溯的正则在数 MiB 内容上会耗尽 V8 的回溯栈。
 */
function decodeBase64(content: string): Uint8Array {
  const pad = content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0;
  const body = content.length - pad;
  if (body % 4 === 1 || (pad !== 0 && pad !== (4 - body % 4) % 4) || /[^A-Za-z0-9+/]/.test(content.slice(0, body))) throw error("package", "技能包无效、路径不安全或大小超限");
  return Buffer.from(content, "base64");
}

/**
 * 有界并发：按输入顺序映射，最多同时运行 limit 个任务。任一任务失败即停止派发并中止在途任务；
 * 被中止的任务只放弃各自的结果，调用方拿到的是首个失败的原始错误。
 */
async function pooled<T, R>(items: T[], limit: number, worker: (item: T, index: number, signal: AbortSignal) => Promise<R>, signal: AbortSignal): Promise<R[]> {
  signal.throwIfAborted();
  const results: R[] = new Array(items.length);
  const stop = new AbortController();
  const workerSignal = AbortSignal.any([signal, stop.signal]);
  let next = 0;
  let failure: { error: unknown } | undefined;
  const run = async () => {
    while (failure === undefined) {
      const index = next++;
      if (index >= items.length) return;
      try {
        workerSignal.throwIfAborted();
        results[index] = await worker(items[index], index, workerSignal);
      } catch (caught) { if (failure === undefined) { failure = { error: caught }; stop.abort(caught); } }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  if (failure) throw failure.error;
  return results;
}

/** No configurable request paths or mutation methods. Only login and read APIs. */
export function createNacosClient(
  config?: NacosConfig,
  fetcher: typeof fetch = (...args) => fetch(...args),
  logOrHost?: Log | NacosHost,
  hostArg?: NacosHost,
) {
  const log = typeof logOrHost === "function" ? logOrHost : undefined;
  const host = typeof logOrHost === "function" ? hostArg : logOrHost;
  let token: { value: string; until: number; credentialKey: string } | undefined;
  // 肯定式在线缓存：键为 [服务根, 命名空间, 技能名]，值是过期时间与已核对为 online 的版本。Map 的插入顺序即淘汰顺序。
  const onlineCache = new Map<string, { until: number; versions: string[] }>();
  let sessionGeneration = 0;
  /** 最近一次判定为「未提供版本详情接口」（HTTP 404）的服务根及其到期时间；到期后该服务根重新探测。 */
  let previewMissing: { base: string; until: number } | undefined;
  const cacheKey = (cfg: { base: string; namespace: string }, name: string) => JSON.stringify([cfg.base, cfg.namespace, name]);
  /** 丢弃缓存的令牌与在线结论。凭据变化或认证失败后，旧会话看到的可见范围不再可信。 */
  function forgetSession() { token = undefined; onlineCache.clear(); sessionGeneration += 1; }
  function resolvedConfig(): NacosConfig | undefined {
    const rawRow = host?.fiber !== undefined ? (host.fiber.rawConfig as { nacos?: NacosConfig } | undefined)?.nacos : config;
    const base = host?.get?.("forgeEnterpriseBase");
    const zone = base?.network?.zone;
    const enterpriseZone = (zone === "dev" || zone === "office") ? base?.skillsManager?.[zone] : undefined;
    if (!enterpriseZone) return rawRow;
    const rowHasCredentials = rawRow !== undefined && (
      rawRow.username !== undefined || rawRow.password !== undefined ||
      rawRow.usernameEnv !== undefined || rawRow.passwordEnv !== undefined ||
      rawRow.credentialRefs !== undefined || "credentialsRef" in rawRow
    );
    if (rowHasCredentials) return { ...enterpriseZone, ...rawRow };
    return {
      ...enterpriseZone,
      ...rawRow,
      credentialRefs: {
        username: `skills_manager_${zone}_username`,
        password: `skills_manager_${zone}_password`,
      },
    };
  }
  function identity(input: NacosSelection) {
    const selected = validateNacosSelection(input);
    const cfg = settings();
    return "nacos:" + createHash("sha256").update(JSON.stringify([cfg.base, cfg.namespace, selected.name, selected.version])).digest("hex");
  }
  function seriesIdentity(skillName: unknown) {
    if (!validName(skillName)) throw error("query", "技能名称或版本无效", 400);
    const cfg = settings();
    return "nacos-series:" + createHash("sha256").update(JSON.stringify([cfg.base, cfg.namespace, skillName])).digest("hex");
  }
  function settings() {
    const active = resolvedConfig();
    if (!active) throw error("unconfigured", "企业技能库尚未配置，请联系维护人员", 503);
    try {
      if (!isValidNacosServerUrl(active.serverUrl)) throw 0;
      const url = new URL(active.serverUrl);
      const namespace = active.namespaceId ?? (active.credentialRefs !== undefined ? "" : "public");
      if (!NAMESPACE_ID_RE.test(namespace)) throw 0;
      if ("credentialsRef" in active && (active as { credentialsRef?: unknown }).credentialsRef !== undefined) throw 0;
      if (active.credentialRefs !== undefined) {
        if (!object(active.credentialRefs) ||
            typeof active.credentialRefs.username !== "string" || !IDENTIFIER_RE.test(active.credentialRefs.username) ||
            typeof active.credentialRefs.password !== "string" || !IDENTIFIER_RE.test(active.credentialRefs.password) ||
            [active.username, active.password, active.usernameEnv, active.passwordEnv].some(value => value !== undefined)) throw 0;
      }
      const usernameEnv = active.usernameEnv ?? "FORGE_NACOS_USERNAME";
      const passwordEnv = active.passwordEnv ?? "FORGE_NACOS_PASSWORD";
      if (!IDENTIFIER_RE.test(usernameEnv) || !IDENTIFIER_RE.test(passwordEnv)) throw 0;
      const timeout = active.timeoutMs ?? 15000;
      if (!Number.isInteger(timeout) || timeout < 100 || timeout > 120000) throw 0;
      return { active, base: url.href.replace(/\/$/, ""), namespace, usernameEnv, passwordEnv, timeout };
    } catch (caught) {
      if (caught !== 0 && !(caught instanceof TypeError && "code" in caught && caught.code === "ERR_INVALID_URL")) throw caught;
      throw error("config", "企业技能库配置不完整或不安全，请联系维护人员", 503);
    }
  }
  async function credentials(cfg = settings()) {
    if (cfg.active.credentialRefs !== undefined) {
      const store = host?.get?.("credentials");
      if (!store || typeof store.resolve !== "function") {
        forgetSession();
        throw error("config", "企业技能库凭据存储不可用，请联系维护人员", 503);
      }
      const [userEntry, passEntry] = await Promise.all([
        store.resolve(cfg.active.credentialRefs.username),
        store.resolve(cfg.active.credentialRefs.password),
      ]);
      const username = userEntry?.value;
      const password = passEntry?.value;
      if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password.trim()) {
        forgetSession();
        throw error("config", "企业技能库凭据未配置，请联系维护人员", 503);
      }
      return { username, password };
    }
    const explicit = cfg.active.username !== undefined || cfg.active.password !== undefined;
    const username = explicit ? cfg.active.username : process.env[cfg.usernameEnv];
    const password = explicit ? cfg.active.password : process.env[cfg.passwordEnv];
    if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password.trim()) {
      forgetSession();
      throw error("config", "企业技能库凭据未配置，请联系维护人员", 503);
    }
    return { username, password };
  }
  async function bounded(response: Response, limit: number, signal: AbortSignal) {
    const reader = response.body?.getReader();
    if (!reader) throw error("response", "企业技能库响应无效");
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
      if (Number(response.headers.get("content-length")) > limit) throw error("size", "企业技能库响应超出大小限制");
      while (true) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw error("size", "企业技能库响应超出大小限制");
        chunks.push(value);
      }
      return Buffer.concat(chunks, size);
    } catch (caught) {
      // Abort/timeout classification belongs to run(); programming defects stay visible.
      signal.throwIfAborted();
      if (caught instanceof TypeError && caught.cause && typeof caught.cause === "object" && "code" in caught.cause &&
          typeof caught.cause.code === "string" && /^(?:ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT|BODY_TIMEOUT))$/.test(caught.cause.code)) {
        throw error("unavailable", "企业技能库连接中断，请恢复网络后重试");
      }
      throw caught;
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
  /**
   * 单一请求出口。optional 只用于版本详情：接口缺失（404）、只读账号无权（403）或响应超出预览上限时
   * 返回不可用的原因，由调用方决定是否改走下载；其余接口与失败照常抛出。
   */
  async function send(path: string, params: Record<string, string>, signal: AbortSignal, auth: string | undefined, form: URLSearchParams | undefined, limit: number, optional: boolean): Promise<Uint8Array | Unavailable> {
    const cfg = settings();
    const url = new URL(cfg.base + path);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    // Nacos default auth accepts Authorization: Bearer; never put tokens in URLs.
    let response: Response;
    try { response = await fetcher(url.href, { method: form ? "POST" : "GET", redirect: "error", signal,
      headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      ...(form ? { body: form } : {}) }); }
    catch (caught) {
      // Native fetch reports network failures as TypeError with a system cause.
      // Programming errors in providers remain visible rather than becoming network errors.
      if (caught instanceof TypeError && caught.cause) throw error("unavailable", "企业技能库连接失败，请检查网络或联系维护人员");
      throw caught;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 || (response.status === 403 && !optional)) { forgetSession(); throw error("auth", "企业技能库认证失败或只读账号权限不足", 403); }
      // 只有可选接口把 404 与 403 当作「不计数详情不可用」：不重置会话，令牌是否真失效留给必需的下载接口判定。
      if (optional && response.status === 404) return "missing";
      if (optional && response.status === 403) return "denied";
      if (response.status === 404) throw error("notFound", "技能版本不存在，或服务未提供 Nacos 3.2 技能接口", 404);
      throw error("unavailable", "企业技能库暂时不可用");
    }
    if (!optional) return bounded(response, limit, signal);
    try { return await bounded(response, limit, signal); }
    catch (caught) {
      // 只接管超出预览上限这一种失败；取消、中断与编程缺陷保持原样。
      if (caught instanceof NacosError && caught.code === "error.nacos.size") return "oversize";
      throw caught;
    }
  }
  async function request(path: string, params: Record<string, string>, signal: AbortSignal, auth?: string, form?: URLSearchParams, limit = 2 << 20): Promise<Uint8Array> {
    const bytes = await send(path, params, signal, auth, form, limit, false);
    // 非可选接口的 404 已由 send 抛出 notFound，不会走到这里；只为收窄类型。
    if (typeof bytes === "string") throw error("notFound", "技能版本不存在，或服务未提供 Nacos 3.2 技能接口", 404);
    return bytes;
  }
  function json(bytes: Uint8Array): Record<string, unknown> {
    try { const v: unknown = JSON.parse(decodeUtf8(bytes, "response")); if (object(v)) return v; }
    catch (caught) { if (!(caught instanceof SyntaxError)) throw caught; }
    throw error("response", "企业技能库返回无效数据");
  }
  function decodeUtf8(bytes: Uint8Array, code: "response" | "package") {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch (caught) {
      if (!(caught instanceof TypeError) || !("code" in caught) || caught.code !== "ERR_ENCODING_INVALID_ENCODED_DATA") throw caught;
      throw error(code, "企业技能库内容不是有效 UTF-8");
    }
  }
  async function access(signal: AbortSignal) {
    const cfg = settings();
    const zone = host?.get?.("forgeEnterpriseBase")?.network?.zone ?? null;
    const refs = cfg.active.credentialRefs;
    const keyOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    const refKey = refs ? keyOf([cfg.base, cfg.namespace, zone, refs.username, refs.password]) : undefined;
    if (refKey !== undefined && token && token.until > Date.now() && token.credentialKey === refKey) return token.value;
    const resolved = await credentials(cfg);
    signal.throwIfAborted();
    const credentialKey = refKey ?? keyOf([cfg.base, cfg.namespace, zone, resolved.username, resolved.password]);
    if (token && token.until > Date.now() && token.credentialKey === credentialKey) return token.value;
    forgetSession();
    const pending = (async () => {
      const v = json(await request("/v3/auth/user/login", {}, signal, undefined, new URLSearchParams(resolved), 64 << 10));
      if (typeof v.accessToken !== "string" || !v.accessToken || /[\r\n]/.test(v.accessToken) || v.accessToken.length > 16384 || typeof v.tokenTtl !== "number" || !Number.isFinite(v.tokenTtl) || v.tokenTtl <= 0) throw error("auth", "企业技能库认证响应无效", 403);
      token = { value: v.accessToken, until: Date.now() + Math.max(0, Math.min(v.tokenTtl, 86400) * 1000 - 30000), credentialKey };
      return v.accessToken;
    })();
    return pending;
  }
  async function run<T>(signal: AbortSignal | undefined, action: (combined: AbortSignal) => Promise<T>) {
    const combined = AbortSignal.any([AbortSignal.timeout(settings().timeout), ...(signal ? [signal] : [])]);
    try { combined.throwIfAborted(); return await action(combined); }
    catch (caught) {
      if (signal?.aborted) throw error("cancelled", "企业技能库请求已取消", 499);
      if (combined.aborted) throw error("timeout", "企业技能库请求超时，请重试", 504);
      if (caught instanceof NacosError) throw caught;
      throw caught;
    }
  }
  /** 读取技能元数据并判定精确版本是否 online。返回判定依据里的在线版本表，供列表的肯定式缓存复用。 */
  async function onlineState(item: Record<string, unknown>, name: string, version: string, signal: AbortSignal, auth: string) {
    const namespace = settings().namespace;
    let meta = item;
    if (!Array.isArray(meta.versions)) {
      const result = json(await request("/v3/admin/ai/skills", { namespaceId: namespace, skillName: name }, signal, auth));
      if (result.code === 401 || result.code === 403) { forgetSession(); throw error("auth", "企业技能库只读账号权限不足", 403); }
      if (result.code !== 0 || !object(result.data)) throw error("response", "企业技能库详情格式不兼容");
      meta = result.data;
    }
    validateNamespace(meta, namespace);
    if (meta.name !== name) throw error("response", "企业技能库详情名称不匹配");
    const online: string[] = [];
    if (Array.isArray(meta.versions)) for (const entry of meta.versions) if (object(entry) && entry.status === "online" && typeof entry.version === "string") online.push(entry.version);
    return { ok: meta.enable === true && object(meta.labels) && meta.labels.latest === version && online.includes(version), online };
  }
  /** 列表用的在线核对：60 秒内已核对为 online 的技能版本直接肯定，其余情况都重新向上游核对。 */
  async function listedOnline(
    item: Record<string, unknown>,
    name: string,
    version: string,
    signal: AbortSignal,
    auth: string,
    refresh: boolean,
    metrics: { cacheHits: number; upstreamCalls: number },
    cfg: { base: string; namespace: string },
    generation: number,
  ) {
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
        for (const oldest of onlineCache.keys()) { if (onlineCache.size <= ONLINE_CACHE_LIMIT) break; onlineCache.delete(oldest); }
      } else {
        // 手动刷新或复核观察到下线时淘汰旧条目，避免后续非刷新请求复活已下线技能。
        onlineCache.delete(key);
      }
    }
    return state.ok;
  }
  /** 详情与安装前的复核：精确列表、启用状态、latest 标签与版本在线状态都重新读取，不使用列表缓存。 */
  async function verify(selected: { name: string; version: string }, combined: AbortSignal) {
    const cfg = settings();
    const auth = await access(combined);
    const generation = sessionGeneration;
    const metadata = json(await request("/v3/admin/ai/skills/list", { namespaceId: cfg.namespace, skillName: selected.name, search: "accurate", pageNo: "1", pageSize: "20" }, combined, auth));
    if (metadata.code === 401 || metadata.code === 403) { forgetSession(); throw error("auth", "企业技能库只读账号权限不足", 403); }
    if (metadata.code !== 0 || !object(metadata.data) || !Array.isArray(metadata.data.pageItems)) throw error("response", "企业技能库列表格式不兼容");
    const item = metadata.data.pageItems.find((entry: unknown) => object(entry) && entry.name === selected.name);
    if (object(item)) validateNamespace(item, cfg.namespace);
    if (!object(item) || item.enable !== true || !object(item.labels) || item.labels.latest !== selected.version ||
        !(await onlineState(item, selected.name, selected.version, combined, auth)).ok) {
      if (generation === sessionGeneration) onlineCache.delete(cacheKey(cfg, selected.name));
      throw error("notFound", "技能版本已变更、下线或未发布，请刷新公共库", 404);
    }
    return { cfg, auth, item: item as Record<string, unknown> };
  }
  /** 复核结论：回退的下载沿用的连接配置、令牌与条目。 */
  type Verified = Awaited<ReturnType<typeof verify>>;
  /** 由技能文件集生成详情与可选的安装条目。下载校验与不计数详情共用，保证两者的 files 与 digest 逐项一致。 */
  function catalogue(input: NacosSelection, cfg: { base?: string; namespace: string }, item: Record<string, unknown>, files: Archive, includeEntries = true) {
    const selected = validateNacosSelection(input);
    const document = parseSkillDoc(decodeUtf8(files["SKILL.md"], "package"));
    if (document.map.name !== selected.name || typeof document.map.description !== "string" || !document.map.description.trim() || !document.body.trim()) throw error("package", "技能包名称与请求不一致，或缺少有效说明");
    const names = Object.keys(files).sort();
    const digest = createHash("sha256");
    const entries: NonNullable<UploadInput["entries"]> = [];
    const fileDigests: FileDigest[] = [];
    for (const path of names) {
      const fileHash = createHash("sha256").update(files[path]).digest("hex");
      digest.update(JSON.stringify([path, fileHash]));
      fileDigests.push({ path, hash: fileHash });
      if (includeEntries) entries.push({ path, data: Buffer.from(files[path]).toString("base64") });
    }
    fileDigests.sort((a, b) => a.path.localeCompare(b.path, "en"));
    const detail: NacosDetail = {
      name: selected.name,
      version: selected.version,
      namespaceId: cfg.namespace,
      ...(Number.isSafeInteger(item.downloadCount) && Number(item.downloadCount) >= 0 ? { downloadCount: Number(item.downloadCount) } : {}),
      description: document.map.description,
      body: document.body,
      files: names,
      digest: digest.digest("hex"),
    };
    return {
      id: identity(input),
      seriesId: seriesIdentity(selected.name),
      version: selected.version,
      namespaceId: cfg.namespace,
      pack: { name: selected.name, entries } satisfies UploadInput,
      detail,
      files,
      fileDigests,
    };
  }
  /** 经 Client API 下载完整安装包。服务端在下载时再次校验该版本在线，并计入下载次数。 */
  async function download(input: NacosSelection, selected: { name: string; version: string }, cfg: { namespace: string }, auth: string, item: Record<string, unknown>, combined: AbortSignal, includeEntries = true) {
    const bytes = await request("/v3/client/ai/skills", { namespaceId: cfg.namespace, name: selected.name, version: selected.version }, combined, auth, undefined, 10 << 20);
    const seen = createPortablePathSet();
    let count = 0, total = 0;
    let files: Record<string, Uint8Array>;
    try {
      files = await readZip(bytes, { filter(info) {
        const path = info.name.replace(/\/$/, "");
        const parts = path.split("/");
        if (!path || path.length > 512 || parts.length > 64 || parts.some(p => !isPortableFileSegment(p))) throw 0;
        if (++count > MAX_FILES || info.originalSize > MAX_FILE_BYTES || (total += info.originalSize) > MAX_TOTAL_BYTES || !seen.add(path)) throw 0;
        return !info.name.endsWith("/");
      } });
    } catch (caught) {
      if (caught !== 0 && !(caught instanceof ZipReadError)) throw caught;
      throw error("package", "技能 ZIP 包无效、路径不安全或大小超限");
    }
    // Nacos wraps exports in <skillName>/. Accept root layout too, without flattening resources.
    const names = Object.keys(files);
    const prefix = names.includes("SKILL.md") ? "" : selected.name + "/";
    if (!names.length || names.some(p => !p.startsWith(prefix)) || !files[prefix + "SKILL.md"] || files[prefix + "SKILL.md"].length > MAX_DOCUMENT_BYTES) throw error("package", "技能包必须只包含所选技能及其完整资源");
    const stripped: Record<string, Uint8Array> = Object.create(null);
    for (const name of names) stripped[name.slice(prefix.length)] = files[name];
    return catalogue(input, cfg, item, stripped, includeEntries);
  }
  /**
   * 不计数详情：读取版本的 SKILL.md 与资源表并还原文件集。Nacos 的下载包取自同一份内容，
   * 所以还原结果与安装包逐字节相同。返回 undefined 表示不计数详情不可用、调用方回退为下载：
   * 实例未提供该接口（客户端实例内记住一段时间）、只读账号无权访问、响应超出预览上限，或未在预览时限内完成。
   */
  async function preview(selected: { name: string; version: string }, cfg: { base: string; namespace: string }, auth: string, combined: AbortSignal) {
    if (previewMissing?.base === cfg.base && previewMissing.until > Date.now()) return undefined;
    // 预览只占配置超时的一部分：被放弃的预览不挤占回退下载的时间。
    const deadline = AbortSignal.any([combined, AbortSignal.timeout(Math.floor(settings().timeout / PREVIEW_DEADLINE_DIVISOR))]);
    let outcome: Uint8Array | Unavailable;
    try { outcome = await send("/v3/admin/ai/skills/version", { namespaceId: cfg.namespace, skillName: selected.name, version: selected.version }, deadline, auth, undefined, PREVIEW_LIMIT, true); }
    catch (caught) {
      // 只接管预览自身时限到期这一种失败；调用方取消、总超时与编程缺陷保持原样。
      if (combined.aborted || !deadline.aborted) throw caught;
      return undefined;
    }
    if (outcome === "missing") previewMissing = { base: cfg.base, until: Date.now() + MISSING_ENDPOINT_TTL_MS };
    if (typeof outcome === "string") return undefined;
    const result = json(outcome);
    if (result.code === 401) { forgetSession(); throw error("auth", "企业技能库只读账号权限不足", 403); }
    // 响应体的 403 与 HTTP 403 同义：只读账号无权读取版本详情，不重置会话，回退为下载。
    if (result.code === 403) return undefined;
    if (result.code !== 0 || !object(result.data)) throw error("response", "企业技能库详情格式不兼容");
    const data = result.data;
    validateNamespace(data, cfg.namespace);
    if (data.name !== selected.name) throw error("response", "企业技能库详情名称不匹配");
    const invalid = () => error("package", "技能包无效、路径不安全或大小超限");
    if (typeof data.skillMd !== "string" || Buffer.byteLength(data.skillMd, "utf8") > MAX_DOCUMENT_BYTES || (data.resource != null && !object(data.resource))) throw invalid();
    const files: Record<string, Uint8Array> = Object.create(null);
    files["SKILL.md"] = Buffer.from(data.skillMd, "utf8");
    const seen = createPortablePathSet();
    seen.add("SKILL.md");
    let count = 1, total = files["SKILL.md"].byteLength;
    for (const value of Object.values(data.resource ?? {})) {
      if (++count > MAX_FILES || !object(value)) throw invalid();
      const { name, type, content, metadata } = value;
      if (typeof name !== "string" || !name || name.length > 512 ||
          (type !== undefined && type !== null && typeof type !== "string") ||
          (content !== undefined && content !== null && typeof content !== "string") ||
          (metadata !== undefined && metadata !== null && !object(metadata))) throw invalid();
      const path = type ? `${type}/${name}` : name;
      const parts = path.split("/");
      if (path.length > 512 || parts.length > 64 || parts.some(p => !isPortableFileSegment(p)) || !seen.add(path)) throw invalid();
      const text = content ?? "";
      const bytes = metadata?.encoding === "base64" ? decodeBase64(text) : Buffer.from(text, "utf8");
      if (bytes.byteLength > MAX_FILE_BYTES || (total += bytes.byteLength) > MAX_TOTAL_BYTES) throw invalid();
      files[path] = bytes;
    }
    return files;
  }
  async function load(input: NacosSelection, signal?: AbortSignal) {
    const selected = validateNacosSelection(input);
    return run(signal, async combined => {
      const { cfg, auth, item } = await verify(selected, combined);
      // Client API enforces the exact version's online state again at download.
      return download(input, selected, cfg, auth, item, combined);
    });
  }
  /** 不计数版本包预览：复用详情接口并保留原始文件集与文件摘要，供 Diff 预览与防 TOCTOU 核验使用。 */
  async function previewPackage(input: NacosSelection, signal?: AbortSignal) {
    const selected = validateNacosSelection(input);
    const attempt = await run(signal, async (combined): Promise<{ pkg: ReturnType<typeof catalogue> } | { session: Verified }> => {
      const { cfg, auth, item } = await verify(selected, combined);
      const files = await preview(selected, cfg, auth, combined);
      return files ? { pkg: catalogue(input, cfg, item, files, false) } : { session: { cfg, auth, item } };
    });
    if ("pkg" in attempt) return attempt.pkg;
    // 回退的下载单独计时、单独归类：预览已用掉的时间与状态都不影响它。
    const { cfg, auth, item } = attempt.session;
    return run(signal, combined => download(input, selected, cfg, auth, item, combined, false));
  }
  return {
    async list(query = "", page = 1, signal?: AbortSignal, options: NacosListOptions = {}): Promise<NacosPage> {
      if (typeof query !== "string" || query.length > 100 || /[\x00-\x1f]/.test(query) || !Number.isInteger(page) || page < 1 || page > 10000) throw error("query", "搜索条件或页码无效", 400);
      if (!resolvedConfig()) return { configured: false, items: [], total: 0, page, pageSize: 20 };
      const refresh = options?.refresh === true;
      return run(signal, async combined => {
        const started = Date.now();
        const cfg = settings();
        const namespace = cfg.namespace;
        const auth = await access(combined);
        const generation = sessionGeneration;
        const v = json(await request("/v3/admin/ai/skills/list", { namespaceId: namespace, skillName: query, search: "blur", orderBy: "download_count", pageNo: String(page), pageSize: "20" }, combined, auth));
        if (v.code === 401 || v.code === 403) { forgetSession(); throw error("auth", "企业技能库只读账号权限不足", 403); }
        const data = v.data;
        if (v.code !== 0 || !object(data) || !Array.isArray(data.pageItems) || data.pageItems.length > 20 || !Number.isSafeInteger(data.totalCount) || Number(data.totalCount) < 0) throw error("response", "企业技能库列表格式不兼容");
        const candidates: Array<{ item: Record<string, unknown>; name: string; description: string; version: string }> = [];
        for (const item of data.pageItems) {
          if (!object(item) || !validName(item.name) || typeof item.description !== "string" || item.description.length > 16384) throw error("response", "企业技能库条目格式不兼容");
          // Expose only enabled skills with a published latest label; never offer drafts.
          if (item.enable !== true || item.labels == null) continue;
          if (!object(item.labels)) throw error("response", "企业技能库条目格式不兼容");
          if (!validVersion(item.labels.latest)) continue;
          validateNamespace(item, namespace);
          candidates.push({ item, name: item.name, description: item.description, version: item.labels.latest });
        }
        const metrics = { cacheHits: 0, upstreamCalls: 0 };
        // 条目自带版本表时无需联网，直接判定；否则走肯定式缓存或并发补查。
        const verified = await pooled(candidates, LIST_CONCURRENCY, async ({ item, name, version }, _index, workerSignal) =>
          Array.isArray(item.versions) ? (await onlineState(item, name, version, workerSignal, auth)).ok
            : await listedOnline(item, name, version, workerSignal, auth, refresh, metrics, cfg, generation), combined);
        const items = verified.flatMap((ok, index) => {
          if (!ok) return [];
          const { name, description, version } = candidates[index];
          return [{ name, description, version, namespaceId: namespace,
            ...(Number.isSafeInteger(candidates[index].item.downloadCount) && Number(candidates[index].item.downloadCount) >= 0
              ? { downloadCount: Number(candidates[index].item.downloadCount) } : {}) } satisfies NacosSkill];
        });
        // 诊断只记录计数与耗时，不含地址、令牌和搜索词；日志失败（含同步抛错）不影响列表。
        const metricsEntry = { page, refresh, itemCount: data.pageItems.length, listed: items.length, cacheHits: metrics.cacheHits,
          upstreamCalls: metrics.upstreamCalls, durationMs: Date.now() - started };
        try { void Promise.resolve(log?.("nacos.list.metrics", metricsEntry)).catch(() => undefined); } catch { /* 诊断日志失败不阻塞列表返回 */ }
        return { configured: true, items, page, total: Number(data.totalCount), pageSize: 20 };
      });
    },
    /** 看详情不下载安装包，避免推高下载次数；不计数详情不可用时才回退为下载校验。 */
    async detail(input: NacosSelection, signal?: AbortSignal): Promise<NacosDetail> {
      return (await previewPackage(input, signal)).detail;
    },
    previewPackage,
    identity,
    seriesIdentity,
    load,
  };
}
