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

function isNonDerivableHost(hostname) {
  const lower = String(hostname ?? '').toLowerCase();
  if (!lower) return true;
  if (lower === 'localhost' || lower.includes(':') || IPV4_RE.test(lower)) return true;
  return !lower.includes('.');
}

function normalizeUrlBase(urlString) {
  if (typeof urlString !== 'string' || urlString.trim() === '') return '';
  const res = validateConfigResult({ apiBaseUrl: urlString.trim() });
  return 'value' in res ? res.value.apiBaseUrl : '';
}

/**
 * 若 baseUrl 为多段域名且首段子域名不以 `bg` 结尾，在首个 `.` 前追加 `bg` 后缀生成办公网候选地址。
 * 示例：`https://devops.corp.example` -> `https://devopsbg.corp.example`。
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
    return normalizeUrlBase(variant.toString());
  } catch {
    return '';
  }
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
  } = options;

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
