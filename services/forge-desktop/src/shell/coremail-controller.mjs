/**
 * Desktop shell Coremail fusion login controller (`CORP-DSH-DESIGN-040K §4`).
 *
 * Isolates lazy asset config reading, lazy `coremail-login.mjs` loading,
 * global/per-account abort epochs, and `coremailChannel` IPC wiring from `shell.mjs`.
 */
import { COREMAIL_AUTH_CODES, COREMAIL_FILE_CODES, COREMAIL_HTTP_CODES } from '../coremail-channel.mjs';
import { executeCoremailFileAction, resolveAnchoredAttachmentPath } from '../coremail-file-actions.mjs';
import {
  ALLOWED_API_PATHS,
  ALLOWED_BINARY_PATHS,
  ALLOWED_UPLOAD_PATHS,
  executeCoremailHttpRequest,
  executeCoremailStreamDownload,
} from '../coremail-http-proxy.mjs';
import { readEnterpriseConfig } from '../enterprise-config-file.mjs';

const SAFE_FUNC_RE = /^[A-Za-z0-9:_-]{1,64}$/u;
const LOGIN_OR_AUTH_REDIRECT_RE = /(?:^|\/)(?:index[^/]*\.jsp|main\.jsp|login|logout|auth|sso|cas|reauth|signin|signout)/u;

function stripMatrixParams(pathname) {
  return String(pathname ?? '').replace(/;[^/]*/gu, '');
}

function extractSafeFunc(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl === '') return null;
  try {
    const parsed = new URL(rawUrl);
    const cleanPath = stripMatrixParams(parsed.pathname);
    if (cleanPath === ALLOWED_API_PATHS.READ_MESSAGE_JSP) return 'jsp:readMessage';
    if (cleanPath === ALLOWED_API_PATHS.COMPOSE_JSP) return 'jsp:compose';
    if (cleanPath === ALLOWED_UPLOAD_PATHS.DIRECT_DATA) return 'jsp:upload';
    if (cleanPath === ALLOWED_BINARY_PATHS.MBOX_DATA) return 'bin:mbox-data';
    if (cleanPath === ALLOWED_BINARY_PATHS.MESSAGE_DATA && parsed.searchParams.get('func') === 'mbox:getMessageData') {
      return 'bin:getMessageData';
    }
    if (cleanPath === ALLOWED_BINARY_PATHS.TRS_VIEW) return 'bin:trs-view';
    if (cleanPath === ALLOWED_BINARY_PATHS.TRS_DOWNLOAD) return 'bin:trs-download';
    if (cleanPath === ALLOWED_API_PATHS.JSON_RPC) {
      const fn = parsed.searchParams.get('func');
      return fn && SAFE_FUNC_RE.test(fn) ? fn : null;
    }
    return null;
  } catch {
    return null;
  }
}

function summarizeRedirectTarget(location, allowedOrigin) {
  if (typeof location !== 'string' || location.trim() === '') return null;
  try {
    const originUrl = allowedOrigin ? new URL(allowedOrigin) : null;
    const parsed = originUrl ? new URL(location, originUrl) : new URL(location);
    if (!originUrl || parsed.origin !== originUrl.origin) {
      return 'cross-origin';
    }
    const cleanLower = stripMatrixParams(parsed.pathname).toLowerCase();
    if (cleanLower === ALLOWED_BINARY_PATHS.MBOX_DATA) return 'same-origin:mbox-data';
    if (cleanLower === ALLOWED_BINARY_PATHS.MESSAGE_DATA && parsed.searchParams.get('func') === 'mbox:getMessageData') {
      return 'same-origin:getMessageData';
    }
    if (
      cleanLower === ALLOWED_BINARY_PATHS.TRS_VIEW.toLowerCase()
      || cleanLower === ALLOWED_BINARY_PATHS.TRS_DOWNLOAD.toLowerCase()
    ) {
      return 'same-origin:trs';
    }
    if (
      cleanLower === ALLOWED_API_PATHS.JSON_RPC
      || cleanLower.startsWith('/coremail/s/')
      || cleanLower === ALLOWED_API_PATHS.READ_MESSAGE_JSP.toLowerCase()
      || cleanLower === ALLOWED_API_PATHS.COMPOSE_JSP.toLowerCase()
    ) {
      return 'same-origin:api';
    }
    if (LOGIN_OR_AUTH_REDIRECT_RE.test(cleanLower)) {
      return 'same-origin:login-or-auth';
    }
    return 'same-origin:other';
  } catch {
    return 'invalid';
  }
}

export function createCoremailController({
  electron,
  coremailChannel,
  getVerifiedAssets,
  getOwnerWindow,
  getProfileDir = () => null,
  platform,
  windowIcon,
  onCoremailConfig,
  beginIamWatch = () => () => {},
  log,
}) {
  let coremailLogin = null;
  let coremailLoginLoading = null;
  let coremailConfig = null;
  let coremailEpoch = 0;
  const coremailAccountEpochs = new Map();

  function abortAll() {
    coremailEpoch += 1;
    coremailAccountEpochs.clear();
    coremailLogin?.abortAll();
  }

  function abortAccount(accountHash) {
    if (typeof accountHash === 'string' && accountHash !== '') {
      coremailAccountEpochs.set(accountHash, (coremailAccountEpochs.get(accountHash) ?? 0) + 1);
    }
    coremailLogin?.abort(accountHash);
  }

  function loadConfigFromAssets() {
    if (coremailConfig !== null) return Promise.resolve(coremailConfig);
    return getVerifiedAssets().verify()
      .then((assets) => {
        const read = readEnterpriseConfig(assets.directory);
        const mail = read.status === 'ok' ? read.value.config.mail : null;
        if (mail && typeof mail.webmailUrl === 'string' && typeof mail.emailDomain === 'string') {
          coremailConfig = { webmailUrl: mail.webmailUrl, emailDomain: mail.emailDomain };
          onCoremailConfig?.(coremailConfig);
        }
        return coremailConfig;
      })
      .catch(() => null);
  }

  function loadLoginService() {
    if (coremailLoginLoading !== null) return coremailLoginLoading;
    const loading = import('../coremail-login.mjs').then(({ createDesktopCoremailLogin }) => {
      coremailLogin = createDesktopCoremailLogin(electron, {
        getConfig: () => coremailConfig,
        owner: getOwnerWindow,
        platform,
        windowIcon,
        onEvent: ({ type, ...detail }) => log.info('coremail.login', { event: type, ...detail }),
      });
      return coremailLogin;
    });
    coremailLoginLoading = loading.catch((error) => {
      coremailLoginLoading = null;
      throw error;
    });
    return coremailLoginLoading;
  }

  coremailChannel?.serve({
    async getEmailDomain() {
      const cfg = await loadConfigFromAssets();
      return typeof cfg?.emailDomain === 'string' ? cfg.emailDomain : null;
    },
    async authenticate(request) {
      const epoch = coremailEpoch;
      const acctHash = request?.accountHash;
      const acctEpoch = typeof acctHash === 'string' ? (coremailAccountEpochs.get(acctHash) ?? 0) : 0;
      await loadConfigFromAssets();
      const service = await loadLoginService();
      if (
        epoch !== coremailEpoch
        || (typeof acctHash === 'string' && (coremailAccountEpochs.get(acctHash) ?? 0) !== acctEpoch)
      ) {
        return { ok: false, code: COREMAIL_AUTH_CODES.CANCELLED };
      }
      const releaseIamWatch = beginIamWatch();
      try {
        return await service.authenticate(request);
      } finally {
        releaseIamWatch();
      }
    },
    async abort(accountHash) {
      const hasAccount = typeof accountHash === 'string' && accountHash !== '';
      log?.info?.('coremail.auth.abort', { hasAccount });
      abortAccount(accountHash);
    },
    async clearPartition(accountHash) {
      const hasAccount = typeof accountHash === 'string' && accountHash !== '';
      abortAccount(accountHash);
      const service = await loadLoginService();
      const result = await service.clearPartition(accountHash);
      log?.info?.('coremail.partition.clear', { hasAccount });
      return result;
    },
    async httpRequest(request, { signal } = {}) {
      const startedAt = Date.now();
      const kind = (
        request?.kind === 'probe'
        || request?.kind === 'api'
        || request?.kind === 'trs-preflight'
        || request?.kind === 'upload'
      ) ? request.kind : null;
      const func = kind === 'api' || kind === 'trs-preflight' || kind === 'upload' ? extractSafeFunc(request?.url) : null;
      let allowedOrigin = null;
      const logHttp = (result) => {
        if (kind === 'api' || kind === 'trs-preflight' || kind === 'upload' || result?.ok !== true) {
          const status = Number.isInteger(result?.status) ? result.status : null;
          const extra = {};
          if (result?.ok === true && status !== null && status >= 300 && status < 400) {
            extra.redirectTarget = summarizeRedirectTarget(result?.headers?.location, allowedOrigin);
          }
          if (result?.ok === true && Number.isInteger(result?.redirectHops) && result.redirectHops > 0) {
            extra.redirectHops = result.redirectHops;
          }
          log?.info?.('coremail.http', {
            kind,
            func,
            ok: result?.ok === true,
            status,
            code: result?.ok === true ? null : (result?.code ?? null),
            durationMs: Math.max(0, Date.now() - startedAt),
            ...extra,
          });
        }
        return result;
      };
      const cfg = await loadConfigFromAssets();
      if (signal?.aborted) {
        return logHttp({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
      }
      allowedOrigin = typeof cfg?.webmailUrl === 'string' ? cfg.webmailUrl : null;
      if (allowedOrigin === null) {
        return logHttp({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
      }
      const result = await executeCoremailHttpRequest(request, {
        netModule: electron?.net,
        allowedOrigin,
        requireAllowedOrigin: true,
        signal,
      });
      return logHttp(result);
    },
    async streamDownload(request, { signal, onProgress } = {}) {
      const startedAt = Date.now();
      const func = extractSafeFunc(request?.url);
      let allowedOrigin = null;
      const logStream = (result) => {
        const status = Number.isInteger(result?.status) ? result.status : null;
        const extra = {};
        if (result?.ok === true && status !== null && status >= 300 && status < 400) {
          extra.redirectTarget = summarizeRedirectTarget(result?.headers?.location, allowedOrigin);
        }
        if (result?.ok === true && Number.isInteger(result?.redirectHops) && result.redirectHops > 0) {
          extra.redirectHops = result.redirectHops;
        }
        log?.info?.('coremail.stream', {
          func,
          ok: result?.ok === true,
          status,
          streamed: result?.streamed === true,
          byteSize: result?.streamed === true ? Number(result?.byteSize ?? 0) : null,
          code: result?.ok === true ? null : (result?.code ?? null),
          durationMs: Math.max(0, Date.now() - startedAt),
          ...extra,
        });
        return result;
      };
      const cfg = await loadConfigFromAssets();
      if (signal?.aborted) {
        return logStream({ ok: false, code: COREMAIL_HTTP_CODES.ABORTED });
      }
      allowedOrigin = typeof cfg?.webmailUrl === 'string' ? cfg.webmailUrl : null;
      if (allowedOrigin === null) {
        return logStream({ ok: false, code: COREMAIL_HTTP_CODES.UNAVAILABLE });
      }
      const profileDir = typeof getProfileDir === 'function' ? getProfileDir() : null;
      const destResolved = await resolveAnchoredAttachmentPath({
        profileDir,
        accountHash: request?.accountHash,
        relPath: request?.relTempPath,
        allowTemp: true,
        mustExist: false,
      });
      if (!destResolved.ok) {
        return logStream({
          ok: false,
          code: destResolved.code === COREMAIL_FILE_CODES.UNAVAILABLE
            ? COREMAIL_HTTP_CODES.UNAVAILABLE
            : COREMAIL_HTTP_CODES.INVALID_REQUEST,
        });
      }
      const result = await executeCoremailStreamDownload(
        {
          url: request.url,
          headers: request.headers,
          destFilePath: destResolved.targetPath,
          stallTimeoutMs: request.stallTimeoutMs,
          maxDurationMs: request.maxDurationMs,
          maxResponseBytes: request.maxResponseBytes,
        },
        {
          netModule: electron?.net,
          allowedOrigin,
          requireAllowedOrigin: true,
          signal,
          onProgress,
        },
      );
      return logStream(result);
    },
    async fileAction(request) {
      const action = typeof request?.action === 'string' ? request.action : null;
      const result = await executeCoremailFileAction(request, {
        electron,
        getProfileDir,
        getOwnerWindow,
      });
      log?.info?.('coremail.file-action', {
        action,
        ok: result?.ok === true,
        code: result?.ok === true ? null : (result?.code ?? null),
      });
      return result;
    },
  });

  return {
    abortAll,
    abortAccount,
    loadConfigFromAssets,
  };
}
