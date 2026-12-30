/**
 * RMP 域（/rdp/vpgatway/**）SSO 换票与 HTTP 客户端（CORP-DSH-TOOLS-002 §2 & §3.4）。
 *
 * 严格约束：
 *   1. IAM 访问令牌不能直接透传 RMP 业务接口；须先 GET /rdp/vpgatway/vrmprovider/rms/api/sso
 *      换取 302 Set-Cookie: _tk=<tk>；
 *   2. 进程内存按 sessionKey 隔离缓存 _tk，TTL 上限不超过 11.5 小时；
 *   3. 业务请求必须携带 Authorization: Bearer <_tk>；
 *   4. getOutlineTree / selectArtInfo 强制发送 application/x-www-form-urlencoded 表单；
 *   5. 任何 RMP 接口返回 HTTP 401（含空响应体）时立即失效缓存并重换 _tk 重试至多 1 次。
 */
import { Buffer } from 'node:buffer';
import { ERROR_CODES, WorkbenchError } from './errors.mjs';

export const DEFAULT_RMP_TK_TTL_MS = 11.5 * 60 * 60 * 1000;
const MAX_RMP_TK_TTL_MS = 11.5 * 60 * 60 * 1000;
const DEFAULT_BINARY_MAX_BYTES = 20 * 1024 * 1024;
const MAX_BINARY_TIMEOUT_MS = 60000;
const HTML_BODY_RE = /^\s*(?:<!doctype\s+html|<html\b)/iu;
const VP_BIZ_ERR_RE = /^VP2\d{2,}(?:_[A-Z0-9_]+)?$/u;

async function readBoundedBinary(response, { maxBytes, upstream, requestId }) {
  const rawLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(rawLength) && rawLength > maxBytes) {
    try {
      await response.body?.cancel?.();
    } catch {
      // ignore
    }
    throw new WorkbenchError(
      ERROR_CODES.PAYLOAD_TOO_LARGE,
      `文件大小（${rawLength} 字节）超出安全上限（${maxBytes} 字节）`,
      { httpStatus: 413, upstream, retryable: false, requestId },
    );
  }
  const ctype = String(response.headers?.get?.('content-type') ?? '').toLowerCase();
  if (ctype.includes('text/html')) {
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, undefined, { upstream, requestId });
  }
  const chunks = [];
  let total = 0;
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        throw new WorkbenchError(
          ERROR_CODES.PAYLOAD_TOO_LARGE,
          `下载流体积超出安全上限（${maxBytes} 字节）`,
          { httpStatus: 413, upstream, retryable: false, requestId },
        );
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } else {
    const ab = await response.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new WorkbenchError(
        ERROR_CODES.PAYLOAD_TOO_LARGE,
        `文件大小（${ab.byteLength} 字节）超出安全上限（${maxBytes} 字节）`,
        { httpStatus: 413, upstream, retryable: false, requestId },
      );
    }
    chunks.push(Buffer.from(ab));
    total = ab.byteLength;
  }
  const buffer = Buffer.concat(chunks, total);
  if (ctype === '' || ctype.includes('text/plain')) {
    const headText = buffer.subarray(0, 256).toString('utf8');
    if (HTML_BODY_RE.test(headText)) {
      throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, undefined, { upstream, requestId });
    }
  }
  return {
    buffer,
    contentType: response.headers?.get?.('content-type') ?? 'application/octet-stream',
    contentDisposition: response.headers?.get?.('content-disposition') ?? '',
    byteSize: buffer.length,
    httpStatus: response.status,
  };
}

function buildUrl(baseUrl, path, query) {
  const url = new URL(`${baseUrl}${path}`);
  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

function linkAbortSignals(outerSignals, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  let outerAborted = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('TIMEOUT'));
  }, timeoutMs);
  timer.unref?.();

  const signals = (Array.isArray(outerSignals) ? outerSignals : [outerSignals]).filter(Boolean);
  const listeners = [];
  for (const sig of signals) {
    const onOuterAbort = () => {
      outerAborted = true;
      if (!controller.signal.aborted) {
        controller.abort(sig.reason);
      }
    };
    if (sig.aborted) {
      onOuterAbort();
      break;
    }
    sig.addEventListener('abort', onOuterAbort, { once: true });
    listeners.push([sig, onOuterAbort]);
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    wasOuterAborted: () => outerAborted,
    cleanup() {
      clearTimeout(timer);
      for (const [sig, fn] of listeners) {
        sig.removeEventListener('abort', fn);
      }
    },
  };
}

function awaitWithSignal(promise, signal, requestId = '') {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(
      new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '请求已被调用方取消', {
        upstream: 'rmp-sso',
        retryable: false,
        requestId,
      }),
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(
        new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '请求已被调用方取消', {
          upstream: 'rmp-sso',
          retryable: false,
          requestId,
        }),
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * 从 Fetch Response Headers 拆解全部 `Set-Cookie` 原文列表（兼容 `getSetCookie()` 与合并头）。
 *
 * @param {Headers | Record<string, unknown>} headers
 * @returns {string[]}
 */
function collectSetCookieLines(headers) {
  if (!headers) return [];
  const candidates = [];
  if (typeof headers.getSetCookie === 'function') {
    candidates.push(...headers.getSetCookie());
  } else {
    const single = typeof headers.get === 'function' ? headers.get('set-cookie') : headers['set-cookie'];
    if (typeof single === 'string' && single !== '') {
      // 仅当无 getSetCookie() 且为多条合并字符串时按 cookie 前瞻拆段（容许逗号后带空白），避免 Expires 逗号截断
      candidates.push(...single.split(/,\s*(?=[^;,\s]+=)/u));
    } else if (Array.isArray(single)) {
      candidates.push(...single);
    }
  }
  return candidates;
}

/**
 * 从 Fetch Response Headers 提取 `_tk` Cookie 值及有效 TTL（毫秒）。
 * 优先逐条读取 `headers.getSetCookie()`，只提取分号前的 `name=value`，避免 `Expires=Wed, ...` 日期逗号干扰。
 *
 * @param {Headers | Record<string, unknown>} headers
 * @param {number} [nowMs]
 * @param {number} [maxTtlMs]
 * @returns {{ tk: string, ttlMs: number }}
 */
function extractTkCookieMeta(headers, nowMs = Date.now(), maxTtlMs = MAX_RMP_TK_TTL_MS) {
  const candidates = collectSetCookieLines(headers);

  for (const rawCookie of candidates) {
    const line = String(rawCookie ?? '').trim();
    const parts = line.split(';');
    const nameVal = (parts[0] ?? '').trim();
    if (!nameVal.startsWith('_tk=')) continue;
    const tk = nameVal.slice(4).trim();
    if (!tk) continue;

    let parsedTtlMs = maxTtlMs;
    for (let i = 1; i < parts.length; i += 1) {
      const attr = parts[i].trim();
      const lower = attr.toLowerCase();
      if (lower.startsWith('max-age=')) {
        const sec = Number(attr.slice(8).trim());
        if (Number.isFinite(sec)) {
          parsedTtlMs = Math.min(parsedTtlMs, Math.max(1000, Math.floor(sec * 1000)));
        }
      } else if (lower.startsWith('expires=')) {
        const expMs = Date.parse(attr.slice(8).trim());
        if (Number.isFinite(expMs)) {
          parsedTtlMs = Math.min(parsedTtlMs, Math.max(1000, expMs - nowMs));
        }
      }
    }
    return { tk, ttlMs: Math.min(maxTtlMs, parsedTtlMs) };
  }
  return { tk: '', ttlMs: maxTtlMs };
}

/**
 * 从 SSO 响应的 `_u_info` Cookie（Base64 编码 JSON）提取当前登录人的顶层身份元数据：
 *   - `rdpUserId`: 顶层 19 位 RDP 用户 ID（`userid`）
 *   - `userName`: 顶层工号（`username`）
 *   - `nickName`: 顶层姓名（`nickName`）
 * 严禁读取 `extraInfo` 空壳占位，且不将任何原始 Cookie 内容写入日志。
 *
 * @param {Headers | Record<string, unknown>} headers
 * @returns {{ rdpUserId: string, userName: string, nickName: string }}
 */
export function extractUInfoMeta(headers) {
  const candidates = collectSetCookieLines(headers);
  for (const rawCookie of candidates) {
    const line = String(rawCookie ?? '').trim();
    const nameVal = (line.split(';')[0] ?? '').trim();
    if (!nameVal.startsWith('_u_info=')) continue;
    let encoded = nameVal.slice(8).trim();
    if (encoded.startsWith('"') && encoded.endsWith('"') && encoded.length >= 2) {
      encoded = encoded.slice(1, -1).trim();
    }
    if (!encoded) continue;
    try {
      if (encoded.includes('%')) {
        encoded = decodeURIComponent(encoded);
      }
    } catch {
      // 保留原文继续尝试 Base64 解码
    }
    try {
      const normalized = encoded.replace(/-/gu, '+').replace(/_/gu, '/');
      const text = Buffer.from(normalized, 'base64').toString('utf8').trim();
      if (!text.startsWith('{')) continue;
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object') continue;
      const rawUserId = parsed.userid;
      const cleanId = typeof rawUserId === 'string' && /^\d{6,30}$/u.test(rawUserId.trim())
        ? rawUserId.trim()
        : '';
      const rawUserName = parsed.username;
      const cleanUserName = typeof rawUserName === 'string' ? rawUserName.trim() : '';
      const rawNickName = parsed.nickName;
      const cleanNickName = typeof rawNickName === 'string' ? rawNickName.trim() : '';
      if (cleanId || cleanUserName) {
        return { rdpUserId: cleanId, userName: cleanUserName, nickName: cleanNickName };
      }
    } catch {
      // 忽略损坏的 Cookie 值
    }
  }
  return { rdpUserId: '', userName: '', nickName: '' };
}

/**
 * 从 SSO 响应的 `_u_info` Cookie（Base64 编码 JSON）提取当前登录人的顶层 19 位 RDP 用户 ID（`userid`）。
 * 严禁读取 `extraInfo` 空壳占位，且不将任何原始 Cookie 内容写入日志。
 *
 * @param {Headers | Record<string, unknown>} headers
 * @returns {string}
 */
export function extractUInfoUserId(headers) {
  return extractUInfoMeta(headers).rdpUserId;
}

/**
 * 从 Fetch Response Headers 提取 `_tk` Cookie 值。
 *
 * @param {Headers | Record<string, unknown>} headers
 * @returns {string}
 */
export function extractTkCookie(headers) {
  return extractTkCookieMeta(headers).tk;
}

function parseRetryAfter(headers) {
  const raw = headers?.get?.('retry-after');
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.ceil(num) : 2;
}

/**
 * 创建 RMP 域客户端（含进程内存 _tk 缓存与单飞换票）。
 */
export function createRmpClient(options) {
  const {
    apiBaseUrl,
    requestTimeoutMs = 10000,
    getSsoToken,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    ttlMs = DEFAULT_RMP_TK_TTL_MS,
    disposeSignal = null,
    logger,
  } = options;

  const effectiveTtlMs = Math.min(
    MAX_RMP_TK_TTL_MS,
    Math.max(1000, Number.isFinite(ttlMs) ? ttlMs : DEFAULT_RMP_TK_TTL_MS),
  );

  const disposeController = new AbortController();
  if (disposeSignal) {
    if (disposeSignal.aborted) {
      disposeController.abort(disposeSignal.reason);
    } else {
      disposeSignal.addEventListener('abort', () => disposeController.abort(disposeSignal.reason), { once: true });
    }
  }

  /** @type {Map<string, { tk: string, rdpUserId: string, userName: string, nickName: string, expiresAtMs: number }>} */
  const tkCache = new Map();
  /** @type {Map<string, Promise<string>>} */
  const inFlightExchange = new Map();
  /** @type {Map<string, Promise<string>>} */
  const inFlightForceExchange = new Map();
  let epochSeq = 0;
  let globalEpoch = 0;
  /** @type {Map<string, number>} */
  const sessionEpochs = new Map();
  /** @type {Map<string, number>} */
  const normalEpochs = new Map();

  function epochOf(sessionKey) {
    return Math.max(globalEpoch, sessionEpochs.get(sessionKey) ?? 0);
  }

  function normalEpochOf(sessionKey) {
    return Math.max(epochOf(sessionKey), normalEpochs.get(sessionKey) ?? 0);
  }

  // 仅失效普通换票代次与 in-flight 占位，不动 sessionEpochs，避免并发 401 复用同条强刷 flight 时互相作废
  function invalidateNormalExchange(sessionKey) {
    tkCache.delete(sessionKey);
    inFlightExchange.delete(sessionKey);
    epochSeq += 1;
    normalEpochs.set(sessionKey, epochSeq);
  }

  function throwIfDisposed(upstream, requestId, cause) {
    if (disposeController.signal.aborted) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用或正在卸载', {
        upstream,
        retryable: false,
        requestId,
        ...(cause ? { cause } : {}),
      });
    }
  }

  function clearCache(sessionKey) {
    epochSeq += 1;
    if (sessionKey) {
      tkCache.delete(sessionKey);
      inFlightExchange.delete(sessionKey);
      inFlightForceExchange.delete(sessionKey);
      sessionEpochs.set(sessionKey, epochSeq);
      normalEpochs.delete(sessionKey);
    } else {
      globalEpoch = epochSeq;
      tkCache.clear();
      inFlightExchange.clear();
      inFlightForceExchange.clear();
      sessionEpochs.clear();
      normalEpochs.clear();
    }
  }

  function dispose() {
    if (!disposeController.signal.aborted) {
      disposeController.abort(new Error('RMP_CLIENT_DISPOSED'));
    }
    clearCache();
  }

  async function exchangeTk({ sessionKey = 'default', forceRefresh = false, signal, requestId = '' } = {}) {
    if (!apiBaseUrl) {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'rmp-api', requestId });
    }
    if (typeof fetchImpl !== 'function') {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, '当前运行时缺少 fetch 支持', { upstream: 'rmp-api', requestId });
    }
    throwIfDisposed('rmp-sso', requestId);

    if (!forceRefresh) {
      const hit = tkCache.get(sessionKey);
      if (hit && hit.expiresAtMs > now()) {
        logger?.('workbench.rmp.sso_exchange', { outcome: 'hit', httpStatus: 200, requestId });
        return hit.tk;
      }
      tkCache.delete(sessionKey);
      const existingForceFlight = inFlightForceExchange.get(sessionKey);
      if (existingForceFlight) return awaitWithSignal(existingForceFlight, signal, requestId);
      const existingFlight = inFlightExchange.get(sessionKey);
      if (existingFlight) return awaitWithSignal(existingFlight, signal, requestId);
    } else {
      invalidateNormalExchange(sessionKey);
      // 并发 401 强制刷新复用同一条 in-flight，避免缓存踩踏
      const existingForceFlight = inFlightForceExchange.get(sessionKey);
      if (existingForceFlight) return awaitWithSignal(existingForceFlight, signal, requestId);
    }

    const capturedEpoch = epochOf(sessionKey);
    const capturedNormalEpoch = normalEpochOf(sessionKey);
    const targetMap = forceRefresh ? inFlightForceExchange : inFlightExchange;
    const flight = (async () => {
      const ssoToken = await getSsoToken({ forceRefresh });
      throwIfDisposed('rmp-sso', requestId);
      if (typeof ssoToken !== 'string' || ssoToken.trim() === '') {
        logger?.('workbench.rmp.sso_exchange', { outcome: 'failed', httpStatus: 401, requestId });
        throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, undefined, { upstream: 'rmp-sso', requestId });
      }
      const cleanToken = ssoToken.trim().replace(/^bearer\s+/iu, '');
      // 上游 RMP /sso 契约要求 query 传 token=；严禁将该 URL 写入日志或 WorkbenchError
      const url = buildUrl(apiBaseUrl, '/rdp/vpgatway/vrmprovider/rms/api/sso', {
        page: 'createRequirement',
        token: cleanToken,
      });

      const linked = linkAbortSignals(disposeController.signal, requestTimeoutMs);
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          redirect: 'manual',
          signal: linked.signal,
        });

        const { tk, ttlMs: cookieTtlMs } = extractTkCookieMeta(response.headers, now(), effectiveTtlMs);
        const uInfo = extractUInfoMeta(response.headers);
        if (!tk || (response.status !== 302 && response.status !== 301 && response.status !== 200)) {
          logger?.('workbench.rmp.sso_exchange', { outcome: 'failed', httpStatus: response.status, requestId });
          throw new WorkbenchError(ERROR_CODES.RMP_SSO_EXCHANGE_FAILED, undefined, {
            httpStatus: response.status === 401 || response.status === 403 ? 401 : 502,
            upstream: 'rmp-sso',
            retryable: false,
            requestId,
          });
        }

        const epochStillValid = forceRefresh
          ? epochOf(sessionKey) === capturedEpoch
          : normalEpochOf(sessionKey) === capturedNormalEpoch;
        if (!disposeController.signal.aborted && epochStillValid) {
          tkCache.set(sessionKey, {
            tk,
            rdpUserId: uInfo.rdpUserId,
            userName: uInfo.userName,
            nickName: uInfo.nickName,
            expiresAtMs: now() + cookieTtlMs,
          });
        }
        logger?.('workbench.rmp.sso_exchange', {
          outcome: forceRefresh ? 'refreshed' : 'exchanged',
          httpStatus: response.status,
          requestId,
        });
        return tk;
      } catch (err) {
        if (err instanceof WorkbenchError) throw err;
        throwIfDisposed('rmp-sso', requestId, err);
        if (linked.wasOuterAborted()) {
          throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '请求已被调用方取消', {
            upstream: 'rmp-sso',
            retryable: false,
            requestId,
            cause: err,
          });
        }
        throw new WorkbenchError(ERROR_CODES.RMP_SSO_EXCHANGE_FAILED, 'RMP SSO 换票连接失败', {
          httpStatus: 502,
          upstream: 'rmp-sso',
          retryable: true,
          requestId,
          cause: err,
        });
      } finally {
        linked.cleanup();
      }
    })();

    // 确保共享 flight 始终挂有 rejection handler，避免孤儿 flight 触发 unhandledRejection
    flight.catch(() => {});
    targetMap.set(sessionKey, flight);
    const cleanupFlight = () => {
      if (targetMap.get(sessionKey) === flight) {
        targetMap.delete(sessionKey);
      }
    };
    const safeFinally = flight.finally(cleanupFlight);
    safeFinally.catch(() => {});
    return awaitWithSignal(flight, signal, requestId);
  }

  async function requestRmp({
    method = 'POST',
    path,
    query = null,
    jsonBody = undefined,
    formBody = undefined,
    multipartBody = undefined,
    extraHeaders = null,
    timeoutMs = undefined,
    sessionKey = 'default',
    signal,
    routeKey = path,
    requestId = '',
  }) {
    if (!apiBaseUrl) {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'rmp-api', requestId });
    }
    throwIfDisposed('rmp-api', requestId);
    const effectiveTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs >= 1000 ? timeoutMs : requestTimeoutMs;

    let attempt = 0;
    while (attempt < 2) {
      const tk = await exchangeTk({ sessionKey, forceRefresh: attempt > 0, signal, requestId });
      throwIfDisposed('rmp-api', requestId);
      const url = buildUrl(apiBaseUrl, path, query);
      const headers = {
        authorization: `Bearer ${tk}`,
        accept: 'application/json',
        ...(extraHeaders && typeof extraHeaders === 'object' ? extraHeaders : {}),
      };
      const init = { method, headers, redirect: 'manual' };

      if (multipartBody !== undefined) {
        const fd = new FormData();
        for (const [k, v] of Object.entries(multipartBody)) {
          if (v && typeof v === 'object' && v.blob instanceof Blob) {
            fd.append(k, v.blob, String(v.fileName ?? 'document.docx'));
          } else if (v instanceof Blob) {
            fd.append(k, v);
          } else {
            fd.append(k, v === undefined || v === null ? '' : String(v));
          }
        }
        init.body = fd;
      } else if (formBody !== undefined) {
        headers['content-type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(formBody)) {
          params.set(k, v === undefined || v === null ? '' : String(v));
        }
        init.body = params.toString();
      } else if (jsonBody !== undefined) {
        headers['content-type'] = 'application/json';
        init.body = JSON.stringify(jsonBody);
      }

      const linked = linkAbortSignals([signal, disposeController.signal], effectiveTimeoutMs);
      init.signal = linked.signal;
      let response;
      try {
        response = await fetchImpl(url, init);
      } catch (err) {
        linked.cleanup();
        throwIfDisposed('rmp-api', requestId, err);
        if (linked.wasOuterAborted()) {
          throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '请求已被调用方取消', {
            upstream: 'rmp-api',
            retryable: false,
            requestId,
            cause: err,
          });
        }
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          linked.wasTimedOut() ? `RMP 接口超时（${routeKey}）` : `RMP 接口连接失败（${routeKey}）`,
          { upstream: 'rmp-api', retryable: true, requestId, cause: err },
        );
      }

      try {
        if (response.status >= 300 && response.status < 400) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'RMP 接口返回非预期重定向，已阻断转发票据', {
            httpStatus: 502,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }
        const text = await response.text();
        throwIfDisposed('rmp-api', requestId);

        if (response.status === 401) {
          invalidateNormalExchange(sessionKey);
          if (attempt === 0) {
            logger?.('workbench.rmp.token_expired_retry', { routeKey, requestId });
            attempt += 1;
            continue;
          }
          throw new WorkbenchError(ERROR_CODES.RMP_SSO_EXCHANGE_FAILED, undefined, {
            httpStatus: 401,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }

        if (response.status === 403) {
          throw new WorkbenchError(ERROR_CODES.FORBIDDEN, undefined, {
            httpStatus: 403,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }

        if (response.status === 429) {
          throw new WorkbenchError(ERROR_CODES.RATE_LIMITED, undefined, {
            httpStatus: 429,
            upstream: 'rmp-api',
            retryable: true,
            retryAfterSec: parseRetryAfter(response.headers),
            requestId,
          });
        }

        if (response.status >= 500) {
          // RDP 文档校验类业务异常（如 VP203 修订模式/非可信 Word/扩展名或体积超限）以 HTTP 500 + JSON 壳返回，透出明确中文提示
          if (text && !HTML_BODY_RE.test(text)) {
            try {
              const errJson = JSON.parse(text);
              const infoCode = typeof errJson?.infocode === 'string' ? errJson.infocode.trim() : '';
              const bizMsg = typeof errJson?.msg === 'string' ? errJson.msg.trim() : '';
              if (bizMsg && VP_BIZ_ERR_RE.test(infoCode)) {
                throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${bizMsg}（${infoCode}）`, {
                  httpStatus: 400,
                  upstream: 'rmp-api',
                  retryable: false,
                  requestId,
                });
              }
            } catch (parseOrBizErr) {
              if (parseOrBizErr instanceof WorkbenchError) throw parseOrBizErr;
            }
          }
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `RMP 上游返回 HTTP ${response.status}（${routeKey}）`, {
            httpStatus: 503,
            upstream: 'rmp-api',
            retryable: true,
            requestId,
          });
        }

        if (response.status === 400 || response.status === 404) {
          throw new WorkbenchError(
            response.status === 404 ? ERROR_CODES.NOT_FOUND : ERROR_CODES.BAD_REQUEST,
            `RMP 请求参数被拒绝（HTTP ${response.status}）`,
            { httpStatus: response.status, upstream: 'rmp-api', retryable: false, requestId },
          );
        }

        if (!response.ok) {
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `RMP 返回异常状态 HTTP ${response.status}`, {
            httpStatus: response.status,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }

        if (HTML_BODY_RE.test(text)) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, undefined, {
            upstream: 'rmp-api',
            requestId,
          });
        }

        let parsed;
        try {
          parsed = text.trim() === '' ? {} : JSON.parse(text);
        } catch {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, undefined, {
            upstream: 'rmp-api',
            requestId,
          });
        }
        return parsed;
      } finally {
        linked.cleanup();
      }
    }
  }

  async function requestRmpBinary({
    method = 'GET',
    path,
    query = null,
    sessionKey = 'default',
    signal,
    routeKey = path,
    requestId = '',
    maxBytes = DEFAULT_BINARY_MAX_BYTES,
    timeoutMs,
  }) {
    if (!apiBaseUrl) {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'rmp-api', requestId });
    }
    throwIfDisposed('rmp-api', requestId);
    const effectiveTimeoutMs = Math.min(
      MAX_BINARY_TIMEOUT_MS,
      Math.max(1000, Number.isFinite(timeoutMs) ? timeoutMs : Math.max(requestTimeoutMs, 30000)),
    );

    let attempt = 0;
    while (attempt < 2) {
      const tk = await exchangeTk({ sessionKey, forceRefresh: attempt > 0, signal, requestId });
      throwIfDisposed('rmp-api', requestId);
      const url = buildUrl(apiBaseUrl, path, query);
      const linked = linkAbortSignals([signal, disposeController.signal], effectiveTimeoutMs);
      let response;
      try {
        response = await fetchImpl(url, {
          method,
          headers: { authorization: `Bearer ${tk}`, accept: '*/*' },
          redirect: 'manual',
          signal: linked.signal,
        });
      } catch (err) {
        linked.cleanup();
        throwIfDisposed('rmp-api', requestId, err);
        if (linked.wasOuterAborted()) {
          throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '请求已被调用方取消', {
            upstream: 'rmp-api',
            retryable: false,
            requestId,
            cause: err,
          });
        }
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          linked.wasTimedOut() ? `RMP 文件下载超时（${routeKey}）` : `RMP 文件下载连接失败（${routeKey}）`,
          { upstream: 'rmp-api', retryable: true, requestId, cause: err },
        );
      }

      try {
        throwIfDisposed('rmp-api', requestId);
        if (response.status >= 300 && response.status < 400) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'RMP 接口返回非预期重定向，已阻断转发票据', {
            httpStatus: 502,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 401) {
          invalidateNormalExchange(sessionKey);
          if (attempt === 0) {
            logger?.('workbench.rmp.token_expired_retry', { routeKey, requestId });
            attempt += 1;
            continue;
          }
          throw new WorkbenchError(ERROR_CODES.RMP_SSO_EXCHANGE_FAILED, undefined, {
            httpStatus: 401,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 403) {
          throw new WorkbenchError(ERROR_CODES.FORBIDDEN, undefined, {
            httpStatus: 403,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 404) {
          throw new WorkbenchError(ERROR_CODES.ITEM_NOT_FOUND, undefined, {
            httpStatus: 404,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 400) {
          throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `RMP 请求参数被拒绝（HTTP 400）`, {
            httpStatus: 400,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 429) {
          throw new WorkbenchError(ERROR_CODES.RATE_LIMITED, undefined, {
            httpStatus: 429,
            upstream: 'rmp-api',
            retryable: true,
            retryAfterSec: parseRetryAfter(response.headers),
            requestId,
          });
        }
        if (response.status >= 500) {
          // RDP 文档校验类业务异常（如 VP203 修订模式/非可信 Word/扩展名或体积超限）以 HTTP 500 + JSON 壳返回，透出明确中文提示
          if (text && !HTML_BODY_RE.test(text)) {
            try {
              const errJson = JSON.parse(text);
              const infoCode = typeof errJson?.infocode === 'string' ? errJson.infocode.trim() : '';
              const bizMsg = typeof errJson?.msg === 'string' ? errJson.msg.trim() : '';
              if (bizMsg && VP_BIZ_ERR_RE.test(infoCode)) {
                throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${bizMsg}（${infoCode}）`, {
                  httpStatus: 400,
                  upstream: 'rmp-api',
                  retryable: false,
                  requestId,
                });
              }
            } catch (parseOrBizErr) {
              if (parseOrBizErr instanceof WorkbenchError) throw parseOrBizErr;
            }
          }
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `RMP 上游返回 HTTP ${response.status}（${routeKey}）`, {
            httpStatus: 503,
            upstream: 'rmp-api',
            retryable: true,
            requestId,
          });
        }
        if (!response.ok) {
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `RMP 返回异常状态 HTTP ${response.status}`, {
            httpStatus: response.status,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }
        const result = await readBoundedBinary(response, { maxBytes, upstream: 'rmp-api', requestId });
        throwIfDisposed('rmp-api', requestId);
        return result;
      } finally {
        linked.cleanup();
      }
    }
  }

  return Object.freeze({
    clearCache,
    dispose,
    exchangeTk,
    request: requestRmp,
    requestBinary: requestRmpBinary,

    listAllTodoTask({ sessionKey = 'default', userName = '', currentPage = 1, numPerPage = 20, signal, requestId } = {}) {
      return requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/rms/api/listAllTodoTask',
        jsonBody: { userName, currentPage, numPerPage },
        sessionKey,
        routeKey: 'rmp.todoTask',
        signal,
        requestId,
      });
    },

    listAllVerDoc({
      sessionKey = 'default',
      reqCode = '',
      userIds = '',
      quickSearch = '',
      currentPage = 1,
      numPerPage = 10,
      signal,
      requestId,
    } = {}) {
      return requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/rms/api/listAllVerDoc',
        jsonBody: { reqCode, userIds, quickSearch, currentPage, numPerPage },
        sessionKey,
        routeKey: 'rmp.listAllVerDoc',
        signal,
        requestId,
      });
    },

    listAllNewVerDoc({
      sessionKey = 'default',
      reqCode = '',
      userIds = '',
      quickSearch = '',
      currentPage = 1,
      numPerPage = 10,
      signal,
      requestId,
    } = {}) {
      return requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/rms/api/listAllNewVerDoc',
        jsonBody: { reqCode, userIds, quickSearch, currentPage, numPerPage },
        sessionKey,
        routeKey: 'rmp.listAllNewVerDoc',
        signal,
        requestId,
      });
    },

    listRelDocByReqCode({ sessionKey = 'default', reqCode, signal, requestId } = {}) {
      return requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/rms/api/listRelDocByReqCode',
        jsonBody: { reqCode: String(reqCode ?? '').trim() },
        sessionKey,
        routeKey: 'rmp.listRelDocByReqCode',
        signal,
        requestId,
      });
    },

    async listAllVerArts({
      sessionKey = 'default',
      reqCode = '',
      quickSearch = '',
      docName = '',
      currentPage = 1,
      numPerPage = 50,
      signal,
      requestId,
    } = {}) {
      try {
        return await requestRmp({
          method: 'POST',
          path: '/rdp/vpgatway/vrmprovider/rms/api/listAllVerArts',
          jsonBody: {
            reqCode: String(reqCode ?? '').trim(),
            quickSearch: String(quickSearch ?? '').trim(),
            docName: String(docName ?? '').trim(),
            currentPage: Number(currentPage) || 1,
            numPerPage: Number(numPerPage) || 50,
          },
          sessionKey,
          routeKey: 'rmp.listAllVerArts',
          signal,
          requestId,
        });
      } catch (err) {
        // RDP 在分页越界（page > totalPages）时返回 HTTP 500 / VP300500，按空页容错避免阻断拆分流程
        const msg = String(err?.message ?? '');
        if ((Number(currentPage) || 1) > 1 && (msg.includes('VP300500') || err?.httpStatus === 503)) {
          return {
            infocode: 'VP000000',
            data: { currentPage: Number(currentPage) || 1, numPerPage: Number(numPerPage) || 50, totalPages: 0, totalRows: 0, resultList: [] },
          };
        }
        throw err;
      }
    },

    getOutlineTree({
      sessionKey = 'default',
      docId,
      associatedSystem = '',
      currentPage = 1,
      numPerPage = 100,
      signal,
      requestId,
    } = {}) {
      const cleanDocId = String(docId ?? '').trim();
      if (cleanDocId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少 RMP 文档 docId', { requestId });
      }
      return requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/vrm/docArt/getOutlineTree',
        formBody: {
          selectType: '1',
          docId: cleanDocId,
          associatedSystem,
          currentPage: String(currentPage),
          numPerPage: String(numPerPage),
        },
        sessionKey,
        routeKey: 'rmp.getOutlineTree',
        signal,
        requestId,
      });
    },

    selectArtInfo({
      sessionKey = 'default',
      docId,
      associatedSystem = '',
      currentPage = 1,
      numPerPage = 100,
      signal,
      requestId,
    } = {}) {
      const cleanDocId = String(docId ?? '').trim();
      if (cleanDocId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少 RMP 文档 docId', { requestId });
      }
      return requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/vrm/docArt/selectArtInfo',
        formBody: {
          selectType: '1',
          docId: cleanDocId,
          associatedSystem,
          currentPage: String(currentPage),
          numPerPage: String(numPerPage),
        },
        sessionKey,
        routeKey: 'rmp.selectArtInfo',
        signal,
        requestId,
      });
    },

    getTabContent({ sessionKey = 'default', iid, entityid = '56', emptyContent, signal, requestId } = {}) {
      const cleanIid = String(iid ?? '').trim();
      if (cleanIid === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少 RMP 条目 iid', { requestId });
      }
      return requestRmp({
        method: 'GET',
        path: '/rdp/vpgatway/vrmprovider/vrm/docArt/getTabContent',
        query: { entityid, iid: cleanIid, emptyContent },
        sessionKey,
        routeKey: 'rmp.getTabContent',
        signal,
        requestId,
      });
    },

    listPageByDocVer({
      sessionKey = 'default',
      docName = '',
      docType = '',
      systemId = '',
      demandManager = '',
      knowledgeBaseStatus = '',
      folderIds = '',
      inamerole = '',
      isnew = '',
      rang = '',
      currentPage = 1,
      numPerPage = 20,
      signal,
      requestId,
    } = {}) {
      const formBody = {
        currentPage: String(currentPage),
        numPerPage: String(numPerPage),
      };
      const optionalFields = {
        docName,
        docType,
        systemId,
        demandManager,
        knowledgeBaseStatus,
        folderIds,
        inamerole,
        isnew,
        rang,
      };
      for (const [k, v] of Object.entries(optionalFields)) {
        if (v === undefined || v === null) continue;
        const clean = String(v).trim();
        if (clean !== '') formBody[k] = clean;
      }
      return requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/rms/newService/listPageByDocVer',
        formBody,
        sessionKey,
        routeKey: 'rmp.listPageByDocVer',
        signal,
        requestId,
      });
    },

    queryPageData({
      sessionKey = 'default',
      entityid,
      reqCode = '',
      currentPage = 1,
      numPerPage = 20,
      signal,
      requestId,
    } = {}) {
      const cleanEntityId = String(entityid ?? '').trim();
      if (cleanEntityId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少 RMP 实体标识 entityid', { requestId });
      }
      return requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/api/all/pageData',
        query: {
          entityid: cleanEntityId,
          reqCode: String(reqCode ?? '').trim(),
          currentPage: String(currentPage),
          numPerPage: String(numPerPage),
        },
        jsonBody: {},
        sessionKey,
        routeKey: 'rmp.queryPageData',
        signal,
        requestId,
      });
    },

    async getRdpUserInfo({ sessionKey = 'default', forceRefresh = false, signal, requestId = '' } = {}) {
      if (!forceRefresh) {
        const hit = tkCache.get(sessionKey);
        if (hit && hit.expiresAtMs > now() && (hit.rdpUserId || hit.userName)) {
          return {
            rdpUserId: hit.rdpUserId ?? '',
            userName: hit.userName ?? '',
            nickName: hit.nickName ?? '',
          };
        }
      }
      await exchangeTk({ sessionKey, forceRefresh, signal, requestId });
      const latest = tkCache.get(sessionKey);
      return {
        rdpUserId: latest?.rdpUserId ?? '',
        userName: latest?.userName ?? '',
        nickName: latest?.nickName ?? '',
      };
    },

    async getRdpUserId({ sessionKey = 'default', forceRefresh = false, signal, requestId = '' } = {}) {
      if (!forceRefresh) {
        const hit = tkCache.get(sessionKey);
        if (hit && hit.expiresAtMs > now() && hit.rdpUserId) {
          return hit.rdpUserId;
        }
      }
      await exchangeTk({ sessionKey, forceRefresh, signal, requestId });
      const latest = tkCache.get(sessionKey);
      return latest?.rdpUserId ?? '';
    },

    async listReqDoc({ sessionKey = 'default', userId, listAll = false, signal, requestId = '' } = {}) {
      const cleanUserId = String(userId ?? '').trim();
      if (!cleanUserId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '查询未提出需求文档缺少用户工号 userId', { requestId });
      }
      const jsonBody = listAll ? { userId: cleanUserId, listAll: true } : { userId: cleanUserId };
      const parsed = await requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/rms/api/listReqDoc',
        jsonBody,
        sessionKey,
        routeKey: 'rmp.listReqDoc',
        signal,
        requestId,
      });
      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      if (infoCode && infoCode !== 'VP000000') {
        const msg = typeof parsed?.msg === 'string' && parsed.msg.trim()
          ? `未提出需求文档查询失败（${infoCode}）：${parsed.msg.trim()}`
          : `未提出需求文档查询失败（${infoCode}）`;
        throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, msg, {
          httpStatus: 502,
          upstream: 'rmp-api',
          retryable: false,
          requestId,
        });
      }
      return parsed;
    },

    async createBusinessTask({ sessionKey = 'default', sparam, signal, requestId = '' } = {}) {
      if (!sparam || typeof sparam !== 'object') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '创建业务需求申请单缺少 sparam 参数', { requestId });
      }
      const parsed = await requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/vrm/business/createBusinessTask',
        multipartBody: { sparam: JSON.stringify(sparam) },
        sessionKey,
        routeKey: 'rmp.createBusinessTask',
        signal,
        requestId,
      });
      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      const createdId = String(parsed?.data?.iid ?? '').trim();
      if ((infoCode && infoCode !== 'VP000000') || !createdId) {
        const reason = typeof parsed?.msg === 'string' && parsed.msg.trim() ? `：${parsed.msg.trim()}` : '';
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          `创建业务需求申请单失败（${infoCode || 'NO_IID'}）${reason}`,
          {
            httpStatus: 502,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          },
        );
      }
      return parsed;
    },

    async demandSynchronization({ sessionKey = 'default', busReqId, files, signal, requestId = '' } = {}) {
      const cleanBusReqId = String(busReqId ?? '').trim();
      if (!cleanBusReqId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '同步 OA 审批缺少业务需求单号 busReqId', { requestId });
      }
      if (!Array.isArray(files) || files.length === 0) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '同步 OA 审批缺少待关联需求文档列表 files', { requestId });
      }
      const parsed = await requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/rms/dataSync/demandSynchronization',
        multipartBody: {
          busReqId: cleanBusReqId,
          filesStr: JSON.stringify(files),
        },
        sessionKey,
        routeKey: 'rmp.demandSynchronization',
        signal,
        requestId,
      });
      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      const flag = parsed?.data?.flag === true;
      if ((infoCode && infoCode !== 'VP000000') || !flag) {
        const reason = typeof parsed?.msg === 'string' && parsed.msg.trim() ? `：${parsed.msg.trim()}` : '';
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          `同步 OA 审批失败（${infoCode || 'FLAG_FALSE'}）${reason}`,
          {
            httpStatus: 502,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          },
        );
      }
      return parsed;
    },

    async listReqDocsPage({
      sessionKey = 'default',
      currentPage = 1,
      numPerPage = 10,
      conditions = [],
      signal,
      requestId = '',
    } = {}) {
      const normalizedConditions = [];
      if (conditions !== undefined && conditions !== null) {
        if (!Array.isArray(conditions)) {
          throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'listPage condition 必须为数组', { requestId });
        }
        for (const item of conditions) {
          if (!item || typeof item !== 'object') {
            throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'listPage condition 条目必须为对象', { requestId });
          }
          if (item.expression !== undefined && item.expression !== null && String(item.expression).trim() !== '') {
            throw new WorkbenchError(
              ERROR_CODES.BAD_REQUEST,
              'listPage condition 禁止传入 expression（实测会触发上游 500）',
              { requestId },
            );
          }
          const fieldName = String(item.field_name ?? '').trim();
          const fieldValue = String(item.field_value ?? '');
          if (!fieldName) {
            throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, 'listPage condition 条目缺少 field_name', { requestId });
          }
          normalizedConditions.push({ field_name: fieldName, field_value: fieldValue });
        }
      }

      const formBody = {
        currentPage: String(currentPage),
        numPerPage: String(numPerPage),
      };
      if (normalizedConditions.length > 0) {
        formBody.condition = JSON.stringify(normalizedConditions);
      }

      const parsed = await requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/vrm/doc/listPage',
        formBody,
        sessionKey,
        routeKey: 'rmp.vrmDocListPage',
        signal,
        requestId,
      });

      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      if (infoCode && infoCode !== 'VP000000') {
        const msg = typeof parsed?.msg === 'string' && parsed.msg.trim()
          ? `RDP 文档列表查询失败（${infoCode}）：${parsed.msg.trim()}`
          : `RDP 文档列表查询失败（${infoCode}）`;
        throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, msg, {
          httpStatus: 502,
          upstream: 'rmp-api',
          retryable: false,
          requestId,
        });
      }
      return parsed;
    },

    downloadDoc({ sessionKey = 'default', docId, maxBytes, signal, requestId } = {}) {
      const cleanDocId = String(docId ?? '').trim();
      if (cleanDocId === '') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '缺少 RMP 文档标识 docId', { requestId });
      }
      return requestRmpBinary({
        method: 'GET',
        path: '/rdp/vpgatway/vrmprovider/rms/api/downloadDoc',
        query: { docId: cleanDocId },
        sessionKey,
        maxBytes,
        routeKey: 'rmp.downloadDoc',
        signal,
        requestId,
      });
    },

    async getUploadFileSize({ sessionKey = 'default', code = 'file_size', signal, requestId = '' } = {}) {
      const cleanCode = String(code ?? 'file_size').trim() || 'file_size';
      const parsed = await requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/vrm/doc/getUploadFileSize',
        formBody: { code: cleanCode },
        sessionKey,
        routeKey: 'rmp.getUploadFileSize',
        signal,
        requestId,
      });
      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      if (infoCode && infoCode !== 'VP000000') {
        const msg = typeof parsed?.msg === 'string' && parsed.msg.trim()
          ? `获取上传大小配置失败（${infoCode}）：${parsed.msg.trim()}`
          : `获取上传大小配置失败（${infoCode}）`;
        throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, msg, {
          httpStatus: 502,
          upstream: 'rmp-api',
          retryable: false,
          requestId,
        });
      }
      return parsed;
    },

    async getFolderTreeData({ sessionKey = 'default', authTree = true, signal, requestId = '' } = {}) {
      const parsed = await requestRmp({
        method: 'GET',
        path: '/rdp/vpgatway/vrmprovider/vrm/documentfolder/getFolderTreeData',
        query: authTree ? { authTree: 'true' } : null,
        sessionKey,
        routeKey: 'rmp.getFolderTreeData',
        signal,
        requestId,
      });
      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      if (infoCode && infoCode !== 'VP000000') {
        const msg = typeof parsed?.msg === 'string' && parsed.msg.trim()
          ? `获取需求文档目录树失败（${infoCode}）：${parsed.msg.trim()}`
          : `获取需求文档目录树失败（${infoCode}）`;
        throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, msg, {
          httpStatus: 502,
          upstream: 'rmp-api',
          retryable: false,
          requestId,
        });
      }
      return parsed;
    },

    async uploadDocFile({
      sessionKey = 'default',
      fileBuffer,
      fileName,
      mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      signal,
      requestId = '',
    } = {}) {
      const buf = Buffer.isBuffer(fileBuffer) ? fileBuffer : Buffer.from(fileBuffer ?? []);
      const cleanName = String(fileName ?? '').trim();
      if (!cleanName || buf.length === 0) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '上传文件缺少有效文件名或文件内容为空', { requestId });
      }
      const parsed = await requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/vrm/upload',
        multipartBody: {
          file: { blob: new Blob([buf], { type: mimeType }), fileName: cleanName },
          name: cleanName,
          type: mimeType,
          size: String(buf.length),
        },
        timeoutMs: Math.max(requestTimeoutMs, 60000),
        sessionKey,
        routeKey: 'rmp.uploadDocFile',
        signal,
        requestId,
      });
      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      const fileid = String(parsed?.data?.fileid ?? '').trim();
      if ((infoCode && infoCode !== 'VP000000') || !fileid) {
        const reason = typeof parsed?.msg === 'string' && parsed.msg.trim() ? `：${parsed.msg.trim()}` : '';
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          `上传需求文档文件失败（${infoCode || 'NO_FILEID'}）${reason}`,
          { httpStatus: 502, upstream: 'rmp-api', retryable: false, requestId },
        );
      }
      return parsed;
    },

    async saveDoc({
      sessionKey = 'default',
      sparam,
      entityid = '55',
      viewcode = 'all',
      signal,
      requestId = '',
    } = {}) {
      if (!sparam || typeof sparam !== 'object') {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '保存需求文档缺少 sparam 参数', { requestId });
      }
      const operateInfo = encodeURI(JSON.stringify({
        uniqueKey: new Date().toISOString(),
        menu: '需求编写',
        button: '创建需求',
      }));
      const parsed = await requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/vrm/doc/saveDoc',
        multipartBody: {
          sparam: JSON.stringify(sparam),
          entityid: String(entityid),
          viewcode: String(viewcode),
        },
        extraHeaders: { operateInfo },
        timeoutMs: Math.max(requestTimeoutMs, 60000),
        sessionKey,
        routeKey: 'rmp.saveDoc',
        signal,
        requestId,
      });
      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      const docId = String(parsed?.data?.docId ?? '').trim();
      const iid = String(parsed?.data?.iid ?? '').trim();
      if ((infoCode && infoCode !== 'VP000000') || (!docId && !iid)) {
        const reason = typeof parsed?.msg === 'string' && parsed.msg.trim() ? `：${parsed.msg.trim()}` : '';
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          `创建需求文档记录失败（${infoCode || 'NO_DOC_ID'}）${reason}`,
          { httpStatus: 502, upstream: 'rmp-api', retryable: false, requestId },
        );
      }
      return parsed;
    },

    async listDocVersions({ sessionKey = 'default', docId, signal, requestId = '' } = {}) {
      const cleanDocId = String(docId ?? '').trim();
      if (!cleanDocId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '查询文档版本历史缺少 docId', { requestId });
      }
      const parsed = await requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/vrm/doc/listVer',
        formBody: { docId: cleanDocId },
        sessionKey,
        routeKey: 'rmp.listDocVersions',
        signal,
        requestId,
      });
      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      if (infoCode && infoCode !== 'VP000000') {
        const msg = typeof parsed?.msg === 'string' && parsed.msg.trim()
          ? `查询文档版本历史失败（${infoCode}）：${parsed.msg.trim()}`
          : `查询文档版本历史失败（${infoCode}）`;
        throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, msg, {
          httpStatus: 502,
          upstream: 'rmp-api',
          retryable: false,
          requestId,
        });
      }
      return parsed;
    },

    async getDraftVerInfo({ sessionKey = 'default', docId, signal, requestId = '' } = {}) {
      const cleanDocId = String(docId ?? '').trim();
      if (!cleanDocId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '查询草稿版本信息缺少 docId', { requestId });
      }
      const parsed = await requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/vrm/doc/getDraftVerInfo',
        formBody: { docId: cleanDocId },
        sessionKey,
        routeKey: 'rmp.getDraftVerInfo',
        signal,
        requestId,
      });
      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      if (infoCode && infoCode !== 'VP000000') {
        const msg = typeof parsed?.msg === 'string' && parsed.msg.trim()
          ? `查询草稿版本信息失败（${infoCode}）：${parsed.msg.trim()}`
          : `查询草稿版本信息失败（${infoCode}）`;
        throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, msg, {
          httpStatus: 502,
          upstream: 'rmp-api',
          retryable: false,
          requestId,
        });
      }
      return parsed;
    },

    async saveRequirementDocVersion({
      sessionKey = 'default',
      docId,
      reqDocId = '',
      verType = 4,
      docverdescr = '',
      distributeType = 4,
      yc = '',
      signal,
      requestId = '',
    } = {}) {
      const cleanDocId = String(docId ?? '').trim();
      const cleanReqDocId = String(reqDocId ?? '').trim();
      if (!cleanDocId && !cleanReqDocId) {
        throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '发版缺少必填参数 docId 或 reqDocId', { requestId });
      }
      const operateInfo = encodeURIComponent(JSON.stringify({
        uniqueKey: new Date().toISOString(),
        menu: '需求编写',
        button: '发版',
      }));
      const multipartBody = {
        docId: cleanDocId,
        reqDocId: cleanReqDocId,
        verType: String(verType),
        docverdescr: String(docverdescr ?? ''),
        distributeType: String(distributeType),
      };
      if (yc !== undefined && yc !== null && String(yc).trim() !== '') {
        multipartBody.yc = String(yc).trim();
      }
      const parsed = await requestRmp({
        method: 'POST',
        path: '/rdp/vpgatway/vrmprovider/vrm/doc/saveVer',
        multipartBody,
        extraHeaders: { operateInfo },
        timeoutMs: Math.max(requestTimeoutMs, 60000),
        sessionKey,
        routeKey: 'rmp.saveRequirementDocVersion',
        signal,
        requestId,
      });
      const infoCode = typeof parsed?.infocode === 'string' ? parsed.infocode.trim() : '';
      if (infoCode && infoCode !== 'VP000000') {
        const bizMsg = typeof parsed?.msg === 'string' ? parsed.msg.trim() : '';
        if (bizMsg && VP_BIZ_ERR_RE.test(infoCode)) {
          throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `${bizMsg}（${infoCode}）`, {
            httpStatus: 400,
            upstream: 'rmp-api',
            retryable: false,
            requestId,
          });
        }
        const reason = bizMsg ? `：${bizMsg}` : '';
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          `需求文档发版失败（${infoCode}）${reason}`,
          { httpStatus: 502, upstream: 'rmp-api', retryable: false, requestId },
        );
      }
      return parsed;
    },
  });
}
