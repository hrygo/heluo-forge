import { randomUUID } from 'node:crypto';
import { IamError } from './errors.mjs';

export const CLAIM_ENDPOINT_PATH = '/v1/keys/claim';
export const DEFAULT_CLAIM_TIMEOUT_MS = 120_000;
export const DEFAULT_CLAIM_MAX_RETRIES = 2;
export const DEFAULT_CLAIM_RETRY_DELAY_MS = 2_000;
const MAX_REQUEST_BODY_BYTES = 65_536;
const MAX_RETRY_AFTER_MS = 10_000;
const MIN_RETRY_AFTER_MS = 500;
const MAX_FIELD_CHARS = 128;

/**
 * Resolve the claim endpoint URL. Accepts either the service base URL
 * (e.g. `https://claim.corp.example:8080`) or a full endpoint URL already
 * ending in `/v1/keys/claim`.
 */
export function resolveClaimEndpoint(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') return null;
  const pathname = parsed.pathname.replace(/\/+$/u, '');
  parsed.pathname = pathname.endsWith(CLAIM_ENDPOINT_PATH)
    ? pathname
    : `${pathname}${CLAIM_ENDPOINT_PATH}`;
  return parsed.href;
}

function normalizeOptionalField(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_FIELD_CHARS);
}

function parseRetryAfterMs(headers, fallbackMs) {
  const raw = headers?.get?.('retry-after');
  if (typeof raw !== 'string' || !/^\d+$/u.test(raw.trim())) return fallbackMs;
  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) return fallbackMs;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, seconds * 1000));
}

function isRetryableStatus(status, remoteCode) {
  if (status === 409 && remoteCode === 'REQUEST_IN_PROGRESS') return true;
  if (status === 429) return true;
  if (status === 502 && remoteCode === 'GATEWAY_ERROR') return true;
  if (status === 500 || status === 503 || status === 504) return true;
  return false;
}

function mapRemoteError(status, body, requestId) {
  const remoteError = body && typeof body === 'object' && !Array.isArray(body) ? body.error : null;
  const remoteCode = typeof remoteError?.code === 'string' ? remoteError.code : '';
  const remoteDetails = remoteError?.details && typeof remoteError.details === 'object' ? remoteError.details : {};
  const details = {
    requestId,
    status,
    ...(remoteCode ? { remoteCode } : {}),
    ...(typeof remoteDetails.key_hint === 'string' && remoteDetails.key_hint ? { keyHint: remoteDetails.key_hint } : {}),
    ...(typeof remoteDetails.credential_id === 'string' && remoteDetails.credential_id ? { credentialId: remoteDetails.credential_id } : {}),
    ...(typeof remoteDetails.team_name === 'string' && remoteDetails.team_name ? { teamName: remoteDetails.team_name } : {}),
  };

  if (status === 403 && remoteCode === 'USER_NOT_WHITELISTED') {
    return new IamError(
      'IAM_GATEWAY_CLAIM_NOT_WHITELISTED',
      '当前账号尚未加入大模型凭证白名单，请联系管理员将你的工号加入白名单并绑定团队，或手动填写个人访问凭证。',
      details,
    );
  }
  if (status === 400 && remoteCode === 'TEAM_NOT_BOUND') {
    return new IamError(
      'IAM_GATEWAY_CLAIM_TEAM_NOT_BOUND',
      '当前账号尚未绑定可用团队，请联系管理员绑定团队后重试，或手动填写个人访问凭证。',
      details,
    );
  }
  if (status === 409 && remoteCode === 'CREDENTIAL_EXISTS_NO_KEY') {
    return new IamError(
      'IAM_GATEWAY_CLAIM_KEY_UNAVAILABLE',
      '检测到你的账号在 AI 网关已有有效凭证，但换票服务无法取回明文 Key；请联系管理员在网关控制台重置凭证，或手动填写你保存的个人访问凭证。',
      details,
    );
  }
  if (status === 409 && remoteCode === 'GATEWAY_USER_CONFLICT') {
    return new IamError(
      'IAM_GATEWAY_CLAIM_USER_CONFLICT',
      '当前账号在 AI 网关存在状态冲突或已被禁用，请联系管理员处理，或手动填写个人访问凭证。',
      details,
    );
  }
  if (status === 401 || remoteCode === 'UNAUTHORIZED') {
    return new IamError(
      'IAM_GATEWAY_CLAIM_UNAUTHORIZED',
      '自动获取凭证服务鉴权失败，请联系管理员检查换票令牌配置，或手动填写个人访问凭证。',
      details,
    );
  }
  if (status === 502 && remoteCode === 'GATEWAY_AUTH_FAILED') {
    return new IamError(
      'IAM_GATEWAY_CLAIM_GATEWAY_AUTH_FAILED',
      '换票服务连接 AI 网关鉴权失败，请联系管理员处理，或手动填写个人访问凭证。',
      details,
    );
  }
  if (status === 409 && remoteCode === 'REQUEST_IN_PROGRESS') {
    return new IamError(
      'IAM_GATEWAY_CLAIM_IN_PROGRESS',
      '当前账号的凭证正在后台签发中，请稍后点击“重新获取”，或手动填写个人访问凭证。',
      details,
    );
  }
  if (status === 429 || remoteCode === 'RATE_LIMITED') {
    return new IamError(
      'IAM_GATEWAY_CLAIM_RATE_LIMITED',
      '自动获取凭证请求过于频繁，请稍后重试，或手动填写个人访问凭证。',
      details,
    );
  }
  if ([400, 404, 405, 413, 415].includes(status)) {
    return new IamError(
      'IAM_GATEWAY_CLAIM_REQUEST_INVALID',
      '自动获取凭证请求参数或服务地址配置异常，请联系管理员检查配置，或手动填写个人访问凭证。',
      details,
    );
  }
  if (status === 502 || status === 500 || status === 503 || status === 504) {
    return new IamError(
      'IAM_GATEWAY_CLAIM_UNAVAILABLE',
      '自动获取凭证服务暂时不可用，请稍后重试，或手动填写个人访问凭证。',
      details,
    );
  }
  return new IamError(
    'IAM_GATEWAY_CLAIM_FAILED',
    '自动获取个人访问凭证失败，请稍后重试或手动填写个人访问凭证。',
    details,
  );
}

function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Claim an AI gateway personal credential (`api_key`) from the whitelist-mode
 * ticket-exchange service (`POST /v1/keys/claim`).
 *
 * Security invariants:
 * - Never includes `api_key` or `bearerToken` in any thrown error or detail object.
 * - Sets explicit `Content-Length` (no chunked transfer encoding) and `Content-Type`.
 * - Reuses the same `X-Request-Id` across bounded retries of one logical claim.
 * - Never retries non-retryable business/config errors or empty `api_key` responses.
 */
export async function claimGatewayKey({
  claimUrl,
  username,
  displayName,
  teamName,
  bearerToken,
  requestId = `forge-claim-${randomUUID()}`,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_CLAIM_TIMEOUT_MS,
  maxRetries = DEFAULT_CLAIM_MAX_RETRIES,
  retryDelayMs = DEFAULT_CLAIM_RETRY_DELAY_MS,
  sleep = defaultSleep,
  signal,
} = {}) {
  const endpoint = resolveClaimEndpoint(claimUrl);
  if (!endpoint) {
    throw new IamError('IAM_GATEWAY_CLAIM_UNCONFIGURED', '未配置有效的自动获取凭证服务地址。');
  }
  const normalizedUsername = typeof username === 'string' ? username.trim() : '';
  if (!normalizedUsername || normalizedUsername.length > MAX_FIELD_CHARS) {
    throw new IamError(
      'IAM_GATEWAY_CLAIM_IDENTITY_MISSING',
      '无法获取当前账号的工号信息，无法自动领取凭证；请手动填写个人访问凭证或联系管理员检查身份字段映射。',
      { requestId },
    );
  }
  const payload = { username: normalizedUsername };
  const normalizedDisplayName = normalizeOptionalField(displayName);
  if (normalizedDisplayName) payload.display_name = normalizedDisplayName;
  const normalizedTeamName = normalizeOptionalField(teamName);
  if (normalizedTeamName) payload.team_name = normalizedTeamName;

  const bodyText = JSON.stringify(payload);
  const bodyBytes = Buffer.byteLength(bodyText, 'utf8');
  if (bodyBytes > MAX_REQUEST_BODY_BYTES) {
    throw new IamError('IAM_GATEWAY_CLAIM_REQUEST_INVALID', '自动获取凭证请求体超过大小限制。', { requestId });
  }

  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(bodyBytes),
    Accept: 'application/json',
    'X-Request-Id': requestId,
  };
  if (typeof bearerToken === 'string' && bearerToken.trim() !== '') {
    headers.Authorization = `Bearer ${bearerToken.trim()}`;
  }

  const attempts = Math.max(1, Math.trunc(maxRetries) + 1);
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (signal?.aborted) {
      throw new IamError('IAM_GATEWAY_CLAIM_UNAVAILABLE', '自动获取凭证请求已取消。', { requestId });
    }
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
    timer.unref?.();

    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: bodyText,
        signal: controller.signal,
      });
    } catch {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
      if (signal?.aborted) {
        throw new IamError('IAM_GATEWAY_CLAIM_UNAVAILABLE', '自动获取凭证请求已取消。', { requestId });
      }
      lastError = new IamError(
        'IAM_GATEWAY_CLAIM_UNAVAILABLE',
        '暂时无法连接自动获取凭证服务，请稍后重试，或手动填写个人访问凭证。',
        { requestId },
      );
      if (attempt + 1 < attempts) {
        await sleep(retryDelayMs * (attempt + 1), signal).catch(() => {});
        continue;
      }
      throw lastError;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }

    const echoedRequestId = response.headers?.get?.('x-request-id')?.trim() || requestId;
    let body = null;
    try {
      const text = await response.text();
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }

    if (response.status === 200 || response.status === 201) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new IamError(
          'IAM_GATEWAY_CLAIM_FAILED',
          '自动获取凭证服务返回格式异常，请稍后重试或手动填写个人访问凭证。',
          { requestId: echoedRequestId, status: response.status },
        );
      }
      const apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
      const keyHint = typeof body.key_hint === 'string' && body.key_hint ? body.key_hint : null;
      const credentialId = typeof body.credential_id === 'string' && body.credential_id ? body.credential_id : null;
      const responseTeamName = typeof body.team_name === 'string' && body.team_name ? body.team_name : null;
      const gatewayUrl = typeof body.gateway_url === 'string' && body.gateway_url.trim() ? body.gateway_url.trim() : null;
      const expiresAt = typeof body.expires_at === 'string' && body.expires_at ? body.expires_at : null;
      const created = body.created === true;
      const createdAt = typeof body.created_at === 'string' && body.created_at ? body.created_at : null;

      // Spec requirement: if api_key is empty or null, do NOT save or retry;
      // prompt the user to contact admin to reset/reissue on AI gateway console.
      if (!apiKey) {
        throw new IamError(
          'IAM_GATEWAY_CLAIM_EMPTY_KEY',
          '换票服务未返回可用的明文访问凭证；请联系管理员在 AI 网关控制台重置并重新签发，或手动填写你保存的个人访问凭证。',
          {
            requestId: echoedRequestId,
            status: response.status,
            ...(keyHint ? { keyHint } : {}),
            ...(credentialId ? { credentialId } : {}),
            ...(responseTeamName ? { teamName: responseTeamName } : {}),
          },
        );
      }

      return {
        apiKey,
        keyHint,
        credentialId,
        teamName: responseTeamName,
        gatewayUrl,
        expiresAt,
        created,
        createdAt,
        requestId: echoedRequestId,
      };
    }

    const remoteCode = typeof body?.error?.code === 'string' ? body.error.code : '';
    const mappedError = mapRemoteError(response.status, body, echoedRequestId);
    if (isRetryableStatus(response.status, remoteCode) && attempt + 1 < attempts) {
      lastError = mappedError;
      const delayMs = parseRetryAfterMs(response.headers, retryDelayMs * (attempt + 1));
      await sleep(delayMs, signal).catch(() => {});
      continue;
    }
    throw mappedError;
  }

  throw lastError ?? new IamError('IAM_GATEWAY_CLAIM_UNAVAILABLE', '自动获取凭证服务暂时不可用，请稍后重试。', { requestId });
}
