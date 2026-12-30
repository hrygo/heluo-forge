/**
 * Pure local read-only admission whitelist & transport barrier for
 * `CORP-DSH-DESIGN-040K §8.3` offline/session-expired workbench degradation.
 *
 * Security invariants:
 * - Eligible ONLY when live `ctx.iam` is valid, an active local `account_binding`
 *   matches `(accountId, employeeScope, mailboxEmail)`, and `auth.state !== 'connected'`
 *   excluding `account-mismatch`, `config-missing`, and `email-unmapped`.
 * - Strictly allowlists local read-only routes and already-cached `ready` attachment
 *   reads / OS file actions; every remote/mutating route fails closed (`409 MAIL_NOT_BOUND`).
 * - The local-only transport wrapper omits every remote method so no accidental
 *   Coremail network call can occur even inside shared helpers.
 */
import { hasActiveLocalBinding } from '../store/sqlite.mjs';

const LOCAL_READ_ONLY_GET_EXACT = new Set([
  '/folders',
  '/messages',
  '/attachments/cache/stats',
  '/search',
  '/today',
  '/briefing-preview',
  '/briefings',
  '/todos',
  '/commitments',
  '/knowledge',
  '/priority-rules',
  '/templates',
  '/settings',
  '/contact-bindings',
  '/protected-recipients',
  '/drafts',
  '/send-jobs',
  '/recall-requests',
]);

const LOCAL_READ_ONLY_GET_PATTERNS = [
  /^\/messages\/[^/]+$/u,
  /^\/messages\/[^/]+\/thread$/u,
  /^\/messages\/[^/]+\/attachments$/u,
  /^\/messages\/[^/]+\/attachments\/[^/]+\/(?:preview|download)$/u,
  /^\/briefings\/[^/]+$/u,
  /^\/messages\/[^/]+\/briefing-insight$/u,
  /^\/messages\/[^/]+\/entities$/u,
  /^\/knowledge\/[^/]+$/u,
  /^\/drafts\/[^/]+$/u,
  /^\/send-jobs\/[^/]+$/u,
];

const LOCAL_READ_ONLY_POST_PATTERNS = [
  /^\/messages\/[^/]+\/attachments\/[^/]+\/(?:open|reveal|save-as)$/u,
  /^\/messages\/[^/]+\/attachments\/archive$/u,
];

export function isLocalReadOnlyRoute(method, pathname) {
  if (method === 'GET') {
    if (LOCAL_READ_ONLY_GET_EXACT.has(pathname)) return true;
    return LOCAL_READ_ONLY_GET_PATTERNS.some((re) => re.test(pathname));
  }
  if (method === 'POST') {
    if (pathname === '/quick-summary') return true;
    return LOCAL_READ_ONLY_POST_PATTERNS.some((re) => re.test(pathname));
  }
  return false;
}

export function isLocalReadOnlyEligible(db, identity, auth) {
  if (!identity?.ok || !auth || auth.state === 'connected') return false;
  if (auth.state === 'unavailable' && auth.reason !== 'transport-unavailable') return false;
  return hasActiveLocalBinding(db, {
    accountId: identity.accountId,
    employeeScope: identity.employeeScope,
    mailboxEmail: identity.canonicalEmail,
  });
}

export function createLocalOnlyTransport(transport) {
  const supportsNativeFileActions = Boolean(
    transport?.capabilities?.supportsNativeFileActions === true
    && typeof transport?.performFileAction === 'function',
  );
  const capabilities = Object.freeze({
    available: false,
    supportsFolderRole: Boolean(transport?.capabilities?.supportsFolderRole),
    supportsSentLookup: false,
    supportsOab: false,
    supportsReadState: false,
    supportsAttachmentDownload: false,
    supportsNativeFileActions,
    supportsRecall: false,
  });
  return {
    capabilities,
    ...(supportsNativeFileActions
      ? { performFileAction: (args) => transport.performFileAction(args) }
      : {}),
  };
}
