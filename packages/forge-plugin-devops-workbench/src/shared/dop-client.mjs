/**
 * DOP 域通用裸头 HTTP 客户端（面向 /uam|asd|ppm|bpm|odo|tmp/api/**）。
 *
 * 严格遵循 CORP-DSH-TOOLS-002 §2 & §3：
 *   1. Authorization 头使用裸令牌格式，严禁添加 Bearer 前缀；
 *   2. HTTP 403（JSON Access Denied 或纯文本 Access Denied）：IAM 模式下刷新令牌重试至多 1 次，
 *      仍失败则归一为 UPSTREAM_AUTH_DENIED；
 *   3. /uam/api/user/myProfile 使用白名单字段投影，全量保留轻量化分队摘要并剥离 roles/permissions 等重型权限数组。
 */
import { Buffer } from 'node:buffer';
import { ERROR_CODES, WorkbenchError } from './errors.mjs';

const HTML_BODY_RE = /^\s*(?:<!doctype\s+html|<html\b)/iu;
const DEFAULT_BINARY_MAX_BYTES = 20 * 1024 * 1024;
const MAX_BINARY_TIMEOUT_MS = 60000;

async function readBoundedBinary(response, { maxBytes, upstream, routeKey, requestId }) {
  const rawLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(rawLength) && rawLength > maxBytes) {
    try {
      await response.body?.cancel?.();
    } catch {
      // ignore cancel errors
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

function linkAbortSignals(outerSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  let outerAborted = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('TIMEOUT'));
  }, timeoutMs);
  timer.unref?.();

  const onOuterAbort = () => {
    outerAborted = true;
    controller.abort(outerSignal?.reason);
  };

  if (outerSignal) {
    if (outerSignal.aborted) {
      onOuterAbort();
    } else {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    wasOuterAborted: () => outerAborted,
    cleanup() {
      clearTimeout(timer);
      if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort);
    },
  };
}

function parseRetryAfter(headers) {
  const raw = headers?.get?.('retry-after');
  if (!raw) return 2;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.ceil(num) : 2;
}

/**
 * 对实测 4.77 MB 的 /uam/api/user/myProfile 响应执行白名单投影，仅保留必要身份摘要与轻量分队摘要。
 * 严格剔除每条分队内的超大 `roles` / `permissions` 数组，避免全量响应泄漏至内存缓存与浏览器。
 *
 * @param {unknown} raw
 */
export function projectMyProfile(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawRoles = Array.isArray(src.roles) ? src.roles : [];
  const roles = [];
  for (let i = 0; i < rawRoles.length && i < 20; i += 1) {
    const r = rawRoles[i];
    if (!r || typeof r !== 'object') continue;
    roles.push({
      code: String(r.code ?? r.roleCode ?? ''),
      name: String(r.name ?? r.roleName ?? ''),
    });
  }

  const rawTeams = Array.isArray(src.teams) ? src.teams : [];
  const seenTeamIds = new Set();
  const preferredAndBelong = [];
  const preferredOnly = [];
  const belongOnly = [];
  const otherTeams = [];
  for (let i = 0; i < rawTeams.length; i += 1) {
    const t = rawTeams[i];
    if (!t || typeof t !== 'object') continue;
    const id = String(t.id ?? '').trim();
    if (!id || seenTeamIds.has(id)) continue;
    seenTeamIds.add(id);
    const projected = Object.freeze({
      id,
      name: String(t.name ?? '').trim() || id,
      parentId: String(t.parent?.id ?? t.parentId ?? '').trim(),
      parentName: String(t.parent?.name ?? t.parentName ?? '').trim(),
      preferred: Boolean(t.preferred),
      belongTo: Boolean(t.belongTo),
      asd: Boolean(t.asd),
      pcm: Boolean(t.pcm),
    });
    if (projected.preferred && projected.belongTo) {
      preferredAndBelong.push(projected);
    } else if (projected.preferred) {
      preferredOnly.push(projected);
    } else if (projected.belongTo) {
      belongOnly.push(projected);
    } else {
      otherTeams.push(projected);
    }
  }
  const teams = [...preferredAndBelong, ...preferredOnly, ...belongOnly, ...otherTeams];

  const defaultTeam = teams.find((t) => t.preferred)
    ?? teams.find((t) => t.belongTo)
    ?? teams[0]
    ?? null;

  return Object.freeze({
    loginCode: String(src.loginCode ?? ''),
    name: String(src.name ?? ''),
    dashboardId: src.dashboardId ?? null,
    simulating: Boolean(src.simulating),
    firstOrgName: String(src.firstOrg?.name ?? src.firstOrg?.orgName ?? ''),
    secondOrgName: String(src.secondOrg?.name ?? src.secondOrg?.orgName ?? ''),
    roles,
    teams: Object.freeze(teams),
    defaultTeamId: defaultTeam?.id ?? '',
  });
}

/**
 * 创建 DOP 域通用 HTTP 客户端（仅封装传输与鉴权重试，具体业务 API 由各领域模块封装）。
 *
 * @param {object} options
 */
export function createDopClient(options) {
  const {
    apiBaseUrl,
    requestTimeoutMs = 10000,
    getToken,
    fetchImpl = globalThis.fetch,
    logger,
  } = options;

  async function requestDop({ method = 'GET', path, query = null, body = undefined, signal, routeKey = path, requestId = '' }) {
    if (!apiBaseUrl) {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'dop-api', requestId });
    }
    if (typeof fetchImpl !== 'function') {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, '当前运行时缺少 fetch 支持', { upstream: 'dop-api', requestId });
    }

    let attempt = 0;
    while (attempt < 2) {
      const forceRefresh = attempt > 0;
      const rawToken = await getToken({ forceRefresh });
      if (typeof rawToken !== 'string' || rawToken.trim() === '') {
        throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, undefined, { upstream: 'dop-api', requestId });
      }
      // DOP 域严格使用裸 token，严禁添加 Bearer 前缀
      const bareToken = rawToken.trim().replace(/^bearer\s+/iu, '');
      const url = buildUrl(apiBaseUrl, path, query);
      const headers = {
        authorization: bareToken,
        accept: 'application/json',
      };
      const init = { method, headers, redirect: 'manual' };
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }

      const linked = linkAbortSignals(signal, requestTimeoutMs);
      init.signal = linked.signal;
      const started = Date.now();
      let response;
      try {
        response = await fetchImpl(url, init);
      } catch (err) {
        linked.cleanup();
        if (linked.wasOuterAborted()) {
          throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '请求已被调用方取消', {
            upstream: 'dop-api',
            retryable: false,
            requestId,
            cause: err,
          });
        }
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          linked.wasTimedOut() ? `DOP 接口超时（${routeKey}）` : `DOP 接口连接失败（${routeKey}）`,
          { upstream: 'dop-api', retryable: true, requestId, cause: err },
        );
      }

      try {
        // 禁止自动跟随重定向，防止携带裸 Authorization 令牌跳转到非预期目标
        if (response.status >= 300 && response.status < 400) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'DOP 接口返回非预期重定向，已阻断转发认证头', {
            httpStatus: 502,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }
        const text = await response.text();
        const durationMs = Date.now() - started;

        if (response.status === 403) {
          logger?.('workbench.dop.auth_denied', { routeKey, httpStatus: 403, attempt, durationMs, requestId });
          if (attempt === 0) {
            attempt += 1;
            continue;
          }
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_AUTH_DENIED, undefined, {
            httpStatus: 403,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }

        if (response.status === 401) {
          throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, undefined, {
            httpStatus: 401,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }

        if (response.status === 429) {
          throw new WorkbenchError(ERROR_CODES.RATE_LIMITED, undefined, {
            httpStatus: 429,
            upstream: 'dop-api',
            retryable: true,
            retryAfterSec: parseRetryAfter(response.headers),
            requestId,
          });
        }

        if (response.status >= 500) {
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `DOP 上游返回 HTTP ${response.status}（${routeKey}）`, {
            httpStatus: 503,
            upstream: 'dop-api',
            retryable: true,
            requestId,
          });
        }

        if (response.status === 400 || response.status === 404) {
          let bizMessage = '';
          if (response.status === 400 && text && !HTML_BODY_RE.test(text)) {
            try {
              const errJson = JSON.parse(text);
              const candidate = typeof errJson?.message === 'string'
                ? errJson.message.trim()
                : (typeof errJson?.msg === 'string' ? errJson.msg.trim() : '');
              if (candidate && candidate.length <= 200 && !/\b(?:Exception|StackTrace|java\.|org\.springframework)\b/u.test(candidate)) {
                bizMessage = candidate;
              }
            } catch {
              // 忽略非 JSON 错误体
            }
          }
          throw new WorkbenchError(
            response.status === 404 ? ERROR_CODES.NOT_FOUND : ERROR_CODES.BAD_REQUEST,
            bizMessage || `DOP 请求参数被拒绝（HTTP ${response.status}）`,
            { httpStatus: response.status, upstream: 'dop-api', retryable: false, requestId },
          );
        }

        if (!response.ok) {
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `DOP 返回异常状态 HTTP ${response.status}`, {
            httpStatus: response.status,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }

        if (HTML_BODY_RE.test(text)) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, undefined, {
            upstream: 'dop-api',
            requestId,
          });
        }

        let parsed;
        try {
          parsed = text.trim() === '' ? {} : JSON.parse(text);
        } catch {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, undefined, {
            upstream: 'dop-api',
            requestId,
          });
        }

        if (parsed === null || typeof parsed !== 'object') {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, undefined, {
            upstream: 'dop-api',
            requestId,
          });
        }

        return parsed;
      } finally {
        linked.cleanup();
      }
    }
  }

  async function requestDopBinary({
    method = 'GET',
    path,
    query = null,
    signal,
    routeKey = path,
    requestId = '',
    maxBytes = DEFAULT_BINARY_MAX_BYTES,
    timeoutMs,
  }) {
    if (!apiBaseUrl) {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'dop-api', requestId });
    }
    if (typeof fetchImpl !== 'function') {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, '当前运行时缺少 fetch 支持', { upstream: 'dop-api', requestId });
    }
    const effectiveTimeoutMs = Math.min(
      MAX_BINARY_TIMEOUT_MS,
      Math.max(1000, Number.isFinite(timeoutMs) ? timeoutMs : Math.max(requestTimeoutMs, 30000)),
    );

    let attempt = 0;
    while (attempt < 2) {
      const forceRefresh = attempt > 0;
      const rawToken = await getToken({ forceRefresh });
      if (typeof rawToken !== 'string' || rawToken.trim() === '') {
        throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, undefined, { upstream: 'dop-api', requestId });
      }
      const bareToken = rawToken.trim().replace(/^bearer\s+/iu, '');
      const url = buildUrl(apiBaseUrl, path, query);
      const linked = linkAbortSignals(signal, effectiveTimeoutMs);
      let response;
      try {
        response = await fetchImpl(url, {
          method,
          headers: { authorization: bareToken, accept: '*/*' },
          redirect: 'manual',
          signal: linked.signal,
        });
      } catch (err) {
        linked.cleanup();
        if (linked.wasOuterAborted()) {
          throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '请求已被调用方取消', {
            upstream: 'dop-api',
            retryable: false,
            requestId,
            cause: err,
          });
        }
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          linked.wasTimedOut() ? `DOP 附件下载超时（${routeKey}）` : `DOP 附件下载连接失败（${routeKey}）`,
          { upstream: 'dop-api', retryable: true, requestId, cause: err },
        );
      }

      try {
        if (response.status >= 300 && response.status < 400) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'DOP 接口返回非预期重定向，已阻断转发认证头', {
            httpStatus: 502,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 403) {
          if (attempt === 0) {
            attempt += 1;
            continue;
          }
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_AUTH_DENIED, undefined, {
            httpStatus: 403,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 401) {
          throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, undefined, {
            httpStatus: 401,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 404) {
          throw new WorkbenchError(ERROR_CODES.ITEM_NOT_FOUND, undefined, {
            httpStatus: 404,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 400) {
          const errText = await response.text().catch(() => '');
          if (errText.includes('不存在')) {
            throw new WorkbenchError(ERROR_CODES.ITEM_NOT_FOUND, '目标附件不存在（HTTP 400）', {
              httpStatus: 404,
              upstream: 'dop-api',
              retryable: false,
              requestId,
            });
          }
          throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `DOP 请求参数被拒绝（HTTP 400）`, {
            httpStatus: 400,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 429) {
          throw new WorkbenchError(ERROR_CODES.RATE_LIMITED, undefined, {
            httpStatus: 429,
            upstream: 'dop-api',
            retryable: true,
            retryAfterSec: parseRetryAfter(response.headers),
            requestId,
          });
        }
        if (response.status >= 500) {
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `DOP 上游返回 HTTP ${response.status}（${routeKey}）`, {
            httpStatus: 503,
            upstream: 'dop-api',
            retryable: true,
            requestId,
          });
        }
        if (!response.ok) {
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `DOP 返回异常状态 HTTP ${response.status}`, {
            httpStatus: response.status,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }
        return await readBoundedBinary(response, { maxBytes, upstream: 'dop-api', routeKey, requestId });
      } finally {
        linked.cleanup();
      }
    }
  }

  async function requestDopMultipart({
    path,
    fieldName = 'file',
    buffer,
    fileName = 'image.png',
    mimeType = 'application/octet-stream',
    signal,
    routeKey = path,
    requestId = '',
  }) {
    if (!apiBaseUrl) {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'dop-api', requestId });
    }
    if (typeof fetchImpl !== 'function') {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, '当前运行时缺少 fetch 支持', { upstream: 'dop-api', requestId });
    }
    const rawBuf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
    if (rawBuf.length === 0) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '上传文件内容不能为空', { upstream: 'dop-api', requestId });
    }

    let attempt = 0;
    while (attempt < 2) {
      const forceRefresh = attempt > 0;
      const rawToken = await getToken({ forceRefresh });
      if (typeof rawToken !== 'string' || rawToken.trim() === '') {
        throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, undefined, { upstream: 'dop-api', requestId });
      }
      const bareToken = rawToken.trim().replace(/^bearer\s+/iu, '');
      const url = buildUrl(apiBaseUrl, path, null);
      const form = new FormData();
      const safeName = String(fileName || 'image.png').replace(/[\r\n"]/gu, '_');
      form.append(fieldName, new Blob([rawBuf], { type: mimeType }), safeName);

      const linked = linkAbortSignals(signal, Math.max(requestTimeoutMs, 30_000));
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            authorization: bareToken,
            accept: 'application/json',
          },
          body: form,
          redirect: 'manual',
          signal: linked.signal,
        });
      } catch (err) {
        linked.cleanup();
        if (linked.wasOuterAborted()) {
          throw new WorkbenchError(ERROR_CODES.CONFLICT_BUSY, '请求已被调用方取消', {
            upstream: 'dop-api',
            retryable: false,
            requestId,
            cause: err,
          });
        }
        throw new WorkbenchError(
          ERROR_CODES.UNAVAILABLE,
          linked.wasTimedOut() ? `DOP 文件上传超时（${routeKey}）` : `DOP 文件上传连接失败（${routeKey}）`,
          { upstream: 'dop-api', retryable: true, requestId, cause: err },
        );
      }

      try {
        if (response.status >= 300 && response.status < 400) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, 'DOP 文件上传接口返回非预期重定向，已阻断转发认证头', {
            httpStatus: 502,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }
        const text = await response.text();
        if (response.status === 403) {
          if (attempt === 0) {
            attempt += 1;
            continue;
          }
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_AUTH_DENIED, undefined, {
            httpStatus: 403,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status === 401) {
          throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, undefined, {
            httpStatus: 401,
            upstream: 'dop-api',
            retryable: false,
            requestId,
          });
        }
        if (response.status >= 500) {
          throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, `DOP 文件上传返回 HTTP ${response.status}（${routeKey}）`, {
            httpStatus: 503,
            upstream: 'dop-api',
            retryable: true,
            requestId,
          });
        }
        if (response.status >= 400) {
          let detailMsg = '';
          try {
            const errJson = JSON.parse(text);
            detailMsg = String(errJson?.message ?? errJson?.msg ?? '').trim();
          } catch { /* ignore */ }
          throw new WorkbenchError(
            ERROR_CODES.BAD_REQUEST,
            detailMsg || `DOP 文件上传被拒绝（HTTP ${response.status}）`,
            { httpStatus: response.status, upstream: 'dop-api', retryable: false, requestId },
          );
        }
        try {
          return text.trim() ? JSON.parse(text) : {};
        } catch (err) {
          throw new WorkbenchError(ERROR_CODES.UPSTREAM_SCHEMA_DRIFT, `DOP 文件上传响应非合法 JSON（${routeKey}）`, {
            httpStatus: 502,
            upstream: 'dop-api',
            retryable: false,
            requestId,
            cause: err,
          });
        }
      } finally {
        linked.cleanup();
      }
    }
    throw new WorkbenchError(ERROR_CODES.UPSTREAM_AUTH_DENIED, undefined, { httpStatus: 403, upstream: 'dop-api', requestId });
  }

  return Object.freeze({
    requestDop,
    requestDopBinary,
    requestDopMultipart,
    async getMyProfile({ signal, requestId } = {}) {
      const raw = await requestDop({
        method: 'GET',
        path: '/uam/api/user/myProfile',
        routeKey: 'uam.myProfile',
        signal,
        requestId,
      });
      return projectMyProfile(raw);
    },
  });
}
