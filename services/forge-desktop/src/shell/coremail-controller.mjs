/**
 * Desktop shell Coremail fusion login controller (`CORP-DSH-DESIGN-040K §4`).
 *
 * Isolates lazy asset config reading, lazy `coremail-login.mjs` loading,
 * global/per-account abort epochs, and `coremailChannel` IPC wiring from `shell.mjs`.
 */
import { COREMAIL_AUTH_CODES, COREMAIL_HTTP_CODES } from '../coremail-channel.mjs';
import { executeCoremailHttpRequest } from '../coremail-http-proxy.mjs';
import { readEnterpriseConfig } from '../enterprise-config-file.mjs';

const SAFE_FUNC_RE = /^[A-Za-z0-9:_-]{1,64}$/u;

function extractSafeFunc(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl === '') return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname === '/coremail/XT5/jsp/readMessage.jsp') return 'jsp:readMessage';
    if (parsed.pathname === '/coremail/common/mbox/compose.jsp') return 'jsp:compose';
    if (parsed.pathname === '/coremail/mbox-data') return 'bin:mbox-data';
    if (parsed.pathname === '/coremail/s' && parsed.searchParams.get('func') === 'mbox:getMessageData') return 'bin:getMessageData';
    if (parsed.pathname === '/coremail/viewDownloadFile.jsp') return 'bin:trs-view';
    if (parsed.pathname === '/coremail/downloadFile.jsp') return 'bin:trs-download';
    const fn = parsed.searchParams.get('func');
    return fn && SAFE_FUNC_RE.test(fn) ? fn : null;
  } catch {
    return null;
  }
}

function summarizeRedirectTarget(location, allowedOrigin) {
  if (typeof location !== 'string' || location.trim() === '') return null;
  try {
    const parsed = allowedOrigin ? new URL(location, allowedOrigin) : new URL(location);
    if (allowedOrigin && parsed.origin === new URL(allowedOrigin).origin) {
      return parsed.pathname;
    }
    return 'cross-origin';
  } catch {
    return 'invalid';
  }
}

export function createCoremailController({
  electron,
  coremailChannel,
  getVerifiedAssets,
  getOwnerWindow,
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
      const kind = request?.kind === 'probe' || request?.kind === 'api' || request?.kind === 'binary' ? request.kind : null;
      const func = kind === 'api' || kind === 'binary' ? extractSafeFunc(request?.url) : null;
      let allowedOrigin = null;
      const logHttp = (result) => {
        if (kind === 'api' || kind === 'binary' || result?.ok !== true) {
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
  });

  return {
    abortAll,
    abortAccount,
    loadConfigFromAssets,
  };
}
