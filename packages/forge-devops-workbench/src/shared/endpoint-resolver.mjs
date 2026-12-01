/**
 * DOP 多环境域名派生与 200 竞速探测器（办公网 +bg 后缀 vs 测试网原域名）。
 *
 * 严格约束：
 *   1. 不内置任何真实企业域名，仅基于当前合法配置的 baseUrl 规则派生；
 *   2. 跳过本地回环（127.0.0.1 / localhost / ::1）、纯 IP 与单段域名；
 *   3. 竞速探测仅发送无认证轻量 GET / 请求（redirect: 'manual'），最快收到 HTTP 200 即锁定胜出地址并取消其余请求。
 */
import { validateConfigResult } from './config.mjs';

const DEFAULT_PROBE_TIMEOUT_MS = 4000;
const MIN_PROBE_TIMEOUT_MS = 1000;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const TWO_LABEL_PUBLIC_SUFFIX_RE = /^(?:com|net|org|gov|edu|ac|mil)\.[a-z]{2}$|^co\.(?:uk|jp|kr|nz|za|id|il|th)$|^(?:org|gov|ac|ltd|plc)\.uk$/u;

function isNonDerivableHost(hostname) {
  const lower = String(hostname ?? '').toLowerCase();
  if (!lower) return true;
  if (lower === 'localhost' || lower.includes(':') || IPV4_RE.test(lower)) return true;
  const labels = lower.split('.').filter(Boolean);
  // 禁止仅两段域名（如 corp.example）跨注册父域派生；若末两段为公共二级后缀（如 com.cn），至少要求 4 段（sub.org.com.cn）
  if (labels.length < 3) return true;
  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  if (TWO_LABEL_PUBLIC_SUFFIX_RE.test(lastTwo) && labels.length < 4) return true;
  return false;
}

function normalizeUrlBase(urlString) {
  if (typeof urlString !== 'string' || urlString.trim() === '') return '';
  const res = validateConfigResult({ apiBaseUrl: urlString.trim() });
  return 'value' in res ? res.value.apiBaseUrl : '';
}

function normalizeOrigin(urlString) {
  const clean = normalizeUrlBase(urlString);
  if (!clean) return '';
  try {
    return new URL(clean).origin;
  } catch {
    return '';
  }
}

/**
 * 若 baseUrl 具备独立企业父域（普通后缀 ≥ 3 段、公共二级后缀 ≥ 4 段）且首段子域名不以 `bg` 结尾，
 * 在首个 `.` 前追加 `bg` 后缀生成同父域办公网候选地址。
 * 示例：`https://devops.corp.example` -> `https://devopsbg.corp.example`。
 * 拒绝：`https://corp.example` 或 `https://org.com.cn`（防止改变可注册父域）。
 *
 * @param {string} baseUrl
 * @returns {string} 派生的 bg 域名 URL；不满足条件返回空串
 */
export function deriveBgVariantUrl(baseUrl) {
  const clean = normalizeUrlBase(baseUrl);
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    const hostname = parsed.hostname;
    if (isNonDerivableHost(hostname)) return '';
    const dotIdx = hostname.indexOf('.');
    if (dotIdx <= 0) return '';
    const firstLabel = hostname.slice(0, dotIdx);
    const rest = hostname.slice(dotIdx);
    if (/bg$/iu.test(firstLabel)) return '';

    const variant = new URL(clean);
    variant.hostname = `${firstLabel}bg${rest}`;
    const normalized = normalizeUrlBase(variant.toString());
    if (!normalized) return '';
    // 二次校验同协议、同端口且去掉首段后的企业父域未改变
    const variantParsed = new URL(normalized);
    if (variantParsed.protocol !== parsed.protocol || variantParsed.port !== parsed.port) return '';
    if (variantParsed.hostname.slice(variantParsed.hostname.indexOf('.')) !== rest.toLowerCase()) return '';
    return normalized;
  } catch {
    return '';
  }
}

/**
 * 校验目标端点是否被允许接收当前会话的 IAM 凭据：
 * - 若显式提供 `allowedOrigins`（企业策略批准来源清单），仅精确匹配白名单中的 `origin`；
 * - 否则仅允许显式配置的 `baseUrl` 本身，或其满足同父域/同协议/同端口规则的唯一 `+bg` 派生 `origin`。
 *
 * @param {string} baseUrl
 * @param {string} candidateUrl
 * @param {{ allowedOrigins?: Iterable<string> | null }} [options]
 * @returns {boolean}
 */
export function isAuthorizedAuthTarget(baseUrl, candidateUrl, options = {}) {
  const cleanBase = normalizeUrlBase(baseUrl);
  const candidateOrigin = normalizeOrigin(candidateUrl);
  if (!cleanBase || !candidateOrigin) return false;

  const { allowedOrigins = null } = options;
  if (allowedOrigins !== null && allowedOrigins !== undefined) {
    const allowedSet = new Set();
    for (const item of allowedOrigins) {
      const org = normalizeOrigin(item);
      if (org) allowedSet.add(org);
    }
    return allowedSet.has(candidateOrigin);
  }

  const baseOrigin = normalizeOrigin(cleanBase);
  if (candidateOrigin === baseOrigin) return true;
  const bgUrl = deriveBgVariantUrl(cleanBase);
  const bgOrigin = bgUrl ? normalizeOrigin(bgUrl) : '';
  return Boolean(bgOrigin && candidateOrigin === bgOrigin);
}

/**
 * 推导待探测的端点候选列表：[原始地址, (可选)首段+bg 地址]。
 *
 * @param {string} baseUrl
 * @returns {string[]}
 */
export function deriveEndpointCandidates(baseUrl) {
  const clean = normalizeUrlBase(baseUrl);
  if (!clean) return [];
  const bgUrl = deriveBgVariantUrl(clean);
  if (!bgUrl || bgUrl === clean) return [clean];
  return [clean, bgUrl];
}

/**
 * 对多个候选端点并发发起轻量探测，返回最先响应 HTTP 200 的地址。
 * 若只有一个候选、缺少 fetchImpl、或所有候选均未返回 200，则安全回落首个候选并标记 `matched: false`。
 *
 * @param {string[]} candidates
 * @param {{ fetchImpl?: Function, timeoutMs?: number, signal?: AbortSignal, probePath?: string }} [options]
 * @returns {Promise<{ resolvedUrl: string, probed: boolean, matched: boolean }>}
 */
export async function raceEndpoint200(candidates, options = {}) {
  const list = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
  if (list.length === 0) {
    return { resolvedUrl: '', probed: false, matched: false };
  }
  const {
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    signal: outerSignal,
    probePath = '/',
    allowedOrigins = null,
  } = options;

  let allowedOriginSet = null;
  if (allowedOrigins !== null && allowedOrigins !== undefined) {
    allowedOriginSet = new Set();
    for (const item of allowedOrigins) {
      const org = normalizeOrigin(item);
      if (org) allowedOriginSet.add(org);
    }
  }

  if (list.length === 1 || typeof fetchImpl !== 'function') {
    return { resolvedUrl: list[0], probed: false, matched: false };
  }

  if (outerSignal?.aborted) {
    const abortErr = new Error('Endpoint probe aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const effectiveTimeoutMs = Math.min(
    DEFAULT_PROBE_TIMEOUT_MS,
    Math.max(MIN_PROBE_TIMEOUT_MS, Number.isFinite(timeoutMs) ? Number(timeoutMs) : DEFAULT_PROBE_TIMEOUT_MS),
  );
  const pathSuffix = probePath.startsWith('/') ? probePath : `/${probePath}`;
  const controllers = list.map(() => new AbortController());
  const abortAll = (reason) => {
    for (const ac of controllers) {
      if (!ac.signal.aborted) ac.abort(reason);
    }
  };

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abortAll(new Error('PROBE_TIMEOUT'));
  }, effectiveTimeoutMs);
  timer.unref?.();

  const onOuterAbort = () => abortAll(outerSignal?.reason ?? new Error('OUTER_ABORT'));
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });

  const tasks = list.map(async (candidate, idx) => {
    const childAc = controllers[idx];
    const probeUrl = `${candidate.replace(/\/+$/u, '')}${pathSuffix}`;
    const res = await fetchImpl(probeUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: childAc.signal,
    });
    const status = Number(res?.status ?? 0);
    await res?.body?.cancel?.().catch?.(() => {});
    if (status === 200) {
      if (allowedOriginSet && !allowedOriginSet.has(normalizeOrigin(candidate))) {
        throw new Error(`Probe unauthorized candidate ${candidate}`);
      }
      return candidate;
    }
    throw new Error(`Probe non-200 status (${status}) for ${candidate}`);
  });

  try {
    const winner = await Promise.any(tasks);
    abortAll(new Error('ENDPOINT_PROBE_WON'));
    return { resolvedUrl: winner, probed: true, matched: true };
  } catch {
    if (outerSignal?.aborted && !timedOut) {
      const abortErr = new Error('Endpoint probe aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    return { resolvedUrl: list[0], probed: true, matched: false };
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}
