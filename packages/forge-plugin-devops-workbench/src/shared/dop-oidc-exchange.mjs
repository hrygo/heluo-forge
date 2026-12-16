/**
 * DOP UAM OIDC 换票客户端（POST /uam/api/auth/oidcExchange）。
 *
 * 严格约束（遵循 issue #260 §4 与企业 IAM 身份门禁）：
 *   1. 使用 `ctx.iam.getAccessToken()` 取得的 IAM OIDC 访问令牌（Authorization: Bearer <iamToken>）
 *      向 DOP UAM 换取短期 DOP 会话令牌（UUID，存 DOP Redis，不生成永久令牌）；
 *   2. 换取的 DOP 令牌仅按 sessionKey 隔离缓存在进程内存，严禁写入 keyring、配置文件或日志；
 *   3. 同一 sessionKey 并发换票单飞去重；单个调用方取消不得中止共享换票请求；
 *   4. UAM 返回 401/403 时严格失败不回退；仅当目标环境尚未部署换票端点（404/405）或桩响应无令牌字段时，
 *      才兼容回退透传当前 IAM 令牌（仍严格经由 ctx.iam 获取，绝不绕过 IAM）。
 */
import { ERROR_CODES, WorkbenchError } from './errors.mjs';

export const DOP_OIDC_EXCHANGE_PATH = '/uam/api/auth/oidcExchange';
export const DEFAULT_DOP_SESSION_TTL_MS = 4.5 * 60 * 60 * 1000;
export const MAX_DOP_SESSION_TTL_MS = 5 * 60 * 60 * 1000;
const SAFETY_MARGIN_MS = 60 * 1000;
const MIN_CACHE_TTL_MS = 30 * 1000;
const HTML_BODY_RE = /^\s*(?:<!doctype\s+html|<html\b)/iu;

function buildExchangeUrl(apiBaseUrl) {
  const base = String(apiBaseUrl ?? '').trim().replace(/\/+$/u, '');
  return `${base}${DOP_OIDC_EXCHANGE_PATH}`;
}

function linkTimeoutSignal(timeoutMs, disposeSignal) {
  const controller = new AbortController();
  let timedOut = false;
  let disposedAborted = false;

  const onDispose = () => {
    disposedAborted = true;
    controller.abort(new Error('WORKBENCH_DISPOSED'));
  };

  if (disposeSignal) {
    if (disposeSignal.aborted) {
      disposedAborted = true;
      controller.abort(disposeSignal.reason ?? new Error('WORKBENCH_DISPOSED'));
    } else {
      disposeSignal.addEventListener('abort', onDispose, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('DOP_OIDC_EXCHANGE_TIMEOUT'));
  }, Math.max(500, Number(timeoutMs) || 10000));
  timer.unref?.();

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    wasDisposed: () => disposedAborted,
    cleanup() {
      clearTimeout(timer);
      if (disposeSignal) disposeSignal.removeEventListener('abort', onDispose);
    },
  };
}

function waitWithCallerSignal(promise, callerSignal) {
  if (!callerSignal) return promise;
  if (callerSignal.aborted) {
    return Promise.reject(new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '换票请求已被调用方取消', {
      upstream: 'dop-oidc-exchange',
      retryable: false,
    }));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '换票请求已被调用方取消', {
        upstream: 'dop-oidc-exchange',
        retryable: false,
      }));
    };
    callerSignal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        callerSignal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        callerSignal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function extractExchangePayload(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { token: '', loginCode: '', expiresInSec: null, mode: '', hasErrorMarker: false };
  }
  const inner = parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data) ? parsed.data : null;
  const rawToken = typeof parsed.token === 'string'
    ? parsed.token
    : (typeof inner?.token === 'string' ? inner.token : '');
  const rawLoginCode = typeof parsed.loginCode === 'string'
    ? parsed.loginCode
    : (typeof inner?.loginCode === 'string' ? inner.loginCode : '');
  const rawMode = typeof parsed.mode === 'string'
    ? parsed.mode
    : (typeof inner?.mode === 'string' ? inner.mode : '');
  const rawExpires = parsed.expiresIn ?? inner?.expiresIn;
  const expiresInNum = Number(rawExpires);
  const expiresInSec = Number.isFinite(expiresInNum) && expiresInNum > 0 ? expiresInNum : null;

  const hasErrorMarker = Boolean(
    (typeof parsed.error === 'string' && parsed.error.trim() !== '')
    || (typeof parsed.errcode === 'string' && parsed.errcode.trim() !== '')
    || (typeof parsed.errcode === 'number' && parsed.errcode !== 0)
    || (typeof parsed.code === 'string' && parsed.code.trim() !== '' && parsed.code !== '0' && parsed.code !== '000000' && parsed.code !== '200')
    || (typeof parsed.code === 'number' && parsed.code !== 0 && parsed.code !== 200),
  );

  return {
    token: rawToken.trim(),
    loginCode: rawLoginCode.trim(),
    expiresInSec,
    mode: rawMode.trim(),
    hasErrorMarker,
  };
}

/**
 * 创建 DOP OIDC 换票器。
 *
 * @param {object} options
 */
export function createDopOidcExchanger(options) {
  const {
    apiBaseUrl,
    requestTimeoutMs = 10000,
    getIamToken,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    logger,
  } = options;

  /** @type {Map<string, { token: string, expiresAtMs: number, loginCode: string }>} */
  const cache = new Map();
  /** @type {Map<string, { epoch: number, promise: Promise<string> }>} */
  const inFlight = new Map();
  /** @type {Map<string, number>} */
  const epochs = new Map();
  let endpointUnsupported = false;
  let disposed = false;
  const disposeController = new AbortController();

  function nextEpoch(sessionKey) {
    const next = (epochs.get(sessionKey) ?? 0) + 1;
    epochs.set(sessionKey, next);
    return next;
  }

  function currentEpoch(sessionKey) {
    return epochs.get(sessionKey) ?? 0;
  }

  function clearCache(sessionKey) {
    if (typeof sessionKey === 'string' && sessionKey !== '') {
      cache.delete(sessionKey);
      inFlight.delete(sessionKey);
      nextEpoch(sessionKey);
      return;
    }
    const keys = new Set([...cache.keys(), ...inFlight.keys(), ...epochs.keys()]);
    cache.clear();
    inFlight.clear();
    for (const k of keys) nextEpoch(k);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearCache();
    disposeController.abort(new Error('WORKBENCH_DISPOSED'));
  }

  async function doExchange(sessionKey, capturedEpoch) {
    if (disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用或正在卸载', {
        upstream: 'dop-oidc-exchange',
        retryable: false,
      });
    }
    if (!apiBaseUrl) {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'dop-oidc-exchange' });
    }
    if (typeof fetchImpl !== 'function') {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, '当前运行时缺少 fetch 支持', { upstream: 'dop-oidc-exchange' });
    }

    let previousIamToken = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const rawIamToken = await getIamToken();
      const cleanIamToken = typeof rawIamToken === 'string'
        ? rawIamToken.trim().replace(/^bearer\s+/iu, '')
        : '';
      if (!cleanIamToken) {
        throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, undefined, { upstream: 'dop-oidc-exchange' });
      }
      if (attempt > 0 && cleanIamToken === previousIamToken) {
        throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, '企业账号认证令牌已失效，请前往企业账号重新登录后重试', {
          httpStatus: 401,
          upstream: 'dop-oidc-exchange',
          retryable: false,
        });
      }
      previousIamToken = cleanIamToken;

      if (endpointUnsupported) {
        return cleanIamToken;
      }

      const url = buildExchangeUrl(apiBaseUrl);
      const linked = linkTimeoutSignal(requestTimeoutMs, disposeController.signal);
      const started = now();
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${cleanIamToken}`,
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: '{}',
          redirect: 'manual',
          signal: linked.signal,
        });
      } catch (err) {
        linked.cleanup();
        if (disposed || linked.wasDisposed()) {
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用或正在卸载', {
            upstream: 'dop-oidc-exchange',
            retryable: false,
            cause: err,
          });
        }
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          linked.wasTimedOut() ? 'DOP OIDC 换票超时，请稍后重试' : 'DOP OIDC 换票服务连接失败',
          { upstream: 'dop-oidc-exchange', retryable: true, cause: err },
        );
      }

      try {
        if (response.status >= 300 && response.status < 400) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'DOP 换票接口返回非预期重定向，已阻断转发认证头', {
            httpStatus: 502,
            upstream: 'dop-oidc-exchange',
            retryable: false,
          });
        }

        const text = await response.text();
        const durationMs = Math.max(0, now() - started);

        if (response.status === 401) {
          logger?.('workbench.dop.oidc_exchange_unauthorized', { httpStatus: 401, attempt, durationMs });
          if (attempt === 0) {
            continue;
          }
          throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, '企业账号认证令牌已失效，请前往企业账号重新登录后重试', {
            httpStatus: 401,
            upstream: 'dop-oidc-exchange',
            retryable: false,
          });
        }

        if (response.status === 403) {
          logger?.('workbench.dop.oidc_exchange_denied', { httpStatus: 403, durationMs });
          throw new WorkbenchError(
            ERROR_CODES.UPSTREAM_AUTH_DENIED,
            '当前企业账号无 DOP 访问权限或账号已冻结，请联系管理员核对',
            { httpStatus: 403, upstream: 'dop-oidc-exchange', retryable: false },
          );
        }

        if (response.status === 404 || response.status === 405) {
          endpointUnsupported = true;
          logger?.('workbench.dop.oidc_exchange_unsupported', { httpStatus: response.status, durationMs });
          return cleanIamToken;
        }

        if (response.status < 200 || response.status >= 300) {
          logger?.('workbench.dop.oidc_exchange_failed', { httpStatus: response.status, durationMs });
          throw new WorkbenchError(
            ERROR_CODES.UNAVAILABLE,
            `DOP OIDC 换票服务异常（HTTP ${response.status}）`,
            { httpStatus: response.status, upstream: 'dop-oidc-exchange', retryable: response.status >= 500 },
          );
        }

        const ctype = String(response.headers?.get?.('content-type') ?? '').toLowerCase();
        if (ctype.includes('text/html') || HTML_BODY_RE.test(text.slice(0, 256))) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'DOP OIDC 换票返回非预期 HTML 页面', {
            httpStatus: 502,
            upstream: 'dop-oidc-exchange',
            retryable: false,
          });
        }

        let parsed;
        try {
          parsed = text.trim() === '' ? {} : JSON.parse(text);
        } catch (err) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'DOP OIDC 换票响应不是合法 JSON', {
            httpStatus: 502,
            upstream: 'dop-oidc-exchange',
            retryable: false,
            cause: err,
          });
        }

        const extracted = extractExchangePayload(parsed);
        if (extracted.token) {
          const ttlMs = extracted.expiresInSec !== null
            ? Math.min(MAX_DOP_SESSION_TTL_MS, Math.max(MIN_CACHE_TTL_MS, extracted.expiresInSec * 1000 - SAFETY_MARGIN_MS))
            : DEFAULT_DOP_SESSION_TTL_MS;
          if (!disposed && currentEpoch(sessionKey) === capturedEpoch) {
            cache.set(sessionKey, {
              token: extracted.token,
              expiresAtMs: now() + ttlMs,
              loginCode: extracted.loginCode,
            });
          }
          logger?.('workbench.dop.oidc_exchanged', {
            durationMs,
            expiresInSec: extracted.expiresInSec,
            mode: extracted.mode || 'oidc',
          });
          return extracted.token;
        }

        if (extracted.hasErrorMarker) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_AUTH_DENIED, 'DOP OIDC 换票被上游拒绝', {
            httpStatus: 403,
            upstream: 'dop-oidc-exchange',
            retryable: false,
          });
        }

        // 兼容未实现换票端点的桩服务（返回空对象且无错误标记）
        endpointUnsupported = true;
        logger?.('workbench.dop.oidc_exchange_stub_fallback', { durationMs });
        return cleanIamToken;
      } finally {
        linked.cleanup();
      }
    }

    throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, '企业账号认证令牌已失效，请前往企业账号重新登录后重试', {
      httpStatus: 401,
      upstream: 'dop-oidc-exchange',
      retryable: false,
    });
  }

  async function resolveDopToken({ sessionKey = 'iam:default', forceRefresh = false, signal } = {}) {
    if (disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用或正在卸载', {
        upstream: 'dop-oidc-exchange',
        retryable: false,
      });
    }
    const key = String(sessionKey || 'iam:default');

    if (forceRefresh) {
      cache.delete(key);
      inFlight.delete(key);
      nextEpoch(key);
    } else {
      const cached = cache.get(key);
      if (cached && cached.expiresAtMs > now()) {
        return cached.token;
      }
    }

    const existing = inFlight.get(key);
    if (existing && !forceRefresh) {
      return waitWithCallerSignal(existing.promise, signal);
    }

    const capturedEpoch = currentEpoch(key);
    const flightPromise = doExchange(key, capturedEpoch);
    const entry = { epoch: capturedEpoch, promise: flightPromise };
    inFlight.set(key, entry);
    const clearFlight = () => {
      if (inFlight.get(key) === entry) {
        inFlight.delete(key);
      }
    };
    flightPromise.then(clearFlight, clearFlight);

    return waitWithCallerSignal(flightPromise, signal);
  }

  return Object.freeze({
    resolveDopToken,
    clearCache,
    dispose,
  });
}
