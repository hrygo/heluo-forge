import { DocsError, KIND, REASON } from './errors.mjs';
import { BINDING, readPrincipal } from './binding.mjs';

// Both uploads use the current IAM identity, including the storage request which
// carries a short-lived upload URL and does not go through the OAuth broker.
export function bindUpload({ iam, runtime, active }) {
  return async (signal) => {
    const employee = () => {
      signal?.throwIfAborted();
      const principal = readPrincipal(iam);
      if (!principal?.issuer) {
        throw new DocsError('DOCS_IAM_REQUIRED', '请先登录企业账号', { kind: KIND.AUTH });
      }
      if (!active()) {
        throw new DocsError('DOCS_CREDENTIALS_UNAVAILABLE', '云文档凭据服务未就绪', { kind: KIND.AUTH });
      }
      return principal;
    };
    const initial = employee();
    const { broker, uploadClient } = await runtime();
    const epoch = broker.epoch();
    function check() {
      const current = employee();
      if (initial.issuer !== current.issuer || initial.subject !== current.subject || epoch !== broker.epoch()) {
        throw new DocsError('DOCS_NEED_REAUTH', '账号已切换，请重新连接云文档', {
          kind: KIND.AUTH, reason: REASON.NEED_REAUTH,
        });
      }
    }
    const status = await broker.status();
    check();
    if (!status.connected || ![BINDING.VERIFIED, BINDING.TAGGED].includes(status.binding)) {
      throw new DocsError('DOCS_NEED_REAUTH', '请先连接云文档或重新授权', {
        kind: KIND.AUTH, reason: REASON.NEED_REAUTH,
      });
    }
    return { client: uploadClient({ signal, check }), check };
  };
}

const ERRORS = new Map([
  ['DOCS_IAM_REQUIRED', 'IAM_REQUIRED'],
  ['DOCS_CONFIG_INVALID', 'CONFIG_REQUIRED'],
  ['DOCS_CONFIG_INCOMPLETE', 'CONFIG_REQUIRED'],
  ['DOCS_NETWORK_ZONE_UNKNOWN', 'CONFIG_REQUIRED'],
  ['DOCS_PROTECTED_FILE', 'PROTECTED_FILE'],
  ['DOCS_NO_DRIVE', 'PERSONAL_DRIVE_UNAVAILABLE'],
  ['DOCS_UPLOAD_CONFLICT', 'NAME_CONFLICT'],
  ['DOCS_UPLOAD_NAME_CONFLICT', 'NAME_CONFLICT'],
  ['DOCS_LISTING_TRUNCATED', 'LISTING_TRUNCATED'],
  ['DOCS_CREDENTIALS_UNAVAILABLE', 'CREDENTIALS_UNAVAILABLE'],
  ['DOCS_KEY_MISSING', 'CREDENTIALS_UNAVAILABLE'],
  ['DOCS_TOO_LARGE', 'FILE_TOO_LARGE'],
  ['DOCS_UPLOAD_UNSUPPORTED', 'UPLOAD_UNSUPPORTED'],
  ['DOCS_TIMEOUT', 'UPLOAD_TIMEOUT'],
  ['DOCS_INTERNAL', 'INTERNAL'],
]);

const FALLBACK = new Map([
  [KIND.AUTH, 'WPS_AUTH_REQUIRED'],
  [KIND.PERMISSION, 'FOLDER_FORBIDDEN'],
  [KIND.PARAM, 'INVALID_FILE'],
]);

// Never forward tool envelopes, directory data or conflict tokens to the channel.
export function cloudDocsService(upload) {
  return {
    async publish({ root, path, signal }) {
      const result = await upload({ filePath: path }, root, signal, { personal: true });
      if (signal?.aborted) return { ok: false, code: 'CANCELLED' };
      if (!result.ok) return { ok: false, code: ERRORS.get(result.code) ?? FALLBACK.get(result.kind) ?? 'UPLOAD_FAILED' };
      if (result.status === 'conflict') return { ok: false, code: 'NAME_CONFLICT' };
      if (result.status !== 'uploaded' || !result.fileName || !result.url) {
        return { ok: false, code: 'LINK_UNAVAILABLE' };
      }
      return { ok: true, file: { display: result.fileName, url: result.url } };
    },
  };
}
