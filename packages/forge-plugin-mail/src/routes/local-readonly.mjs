/**
 * Pure local read-only admission whitelist & transport barrier for
 * `CORP-DSH-DESIGN-040K §8.3` offline/session-expired workbench degradation.
 *
 * Security invariants:
 * - Eligible ONLY when live `ctx.iam` is valid, an active local `account_binding`
 *   matches `(accountId, employeeScope, mailboxEmail)`, `mismatchBlocked` is false,
 *   and `auth.state !== 'connected'` excluding `account-mismatch`, `config-missing`,
 *   and `email-unmapped`.
 * - Strictly allowlists the minimal local read-only routes consumed by the read-only
 *   workbench UI and already-cached `ready` attachment reads / OS file actions; every
 *   other route (including `/send-jobs*`, `/drafts*`, `/quick-summary`, and all writes)
 *   fails closed (`409 MAIL_NOT_BOUND`).
 * - `createLocalOnlyTransport` restricts the route-level `transport` passed to sub-routers
 *   and native file actions so no remote Coremail method is exposed; `attachmentStore`,
 *   `bodyPrefetcher`, and `sendCoordinator` enforce their own `isConnected` gates directly.
 */
import { resolveIamIdentity } from '../identity.mjs';
import { hasActiveLocalBinding } from '../store/sqlite.mjs';

const LOCAL_READ_ONLY_GET_EXACT = new Set([
  '/folders',
  '/messages',
  '/search',
  '/workspace',
  '/attachments/cache/stats',
]);

const LOCAL_READ_ONLY_GET_PATTERNS = [
  /^\/messages\/[^/]+$/u,
  /^\/messages\/[^/]+\/thread$/u,
  /^\/messages\/[^/]+\/attachments$/u,
  /^\/messages\/[^/]+\/attachments\/[^/]+\/(?:preview|download)$/u,
  /^\/messages\/[^/]+\/briefing-insight$/u,
  /^\/messages\/[^/]+\/entities$/u,
  /^\/resources\/messages\/[^/]+$/u,
  /^\/resources\/messages\/[^/]+\/thread$/u,
  /^\/resources\/messages\/[^/]+\/attachments$/u,
];

const LOCAL_READ_ONLY_POST_PATTERNS = [
  /^\/messages\/[^/]+\/attachments\/[^/]+\/(?:open|reveal|save-as)$/u,
  /^\/messages\/[^/]+\/attachments\/archive$/u,
  /^\/workspace\/open-directory$/u,
];

export function isLocalReadOnlyRoute(method, pathname) {
  if (method === 'GET') {
    if (LOCAL_READ_ONLY_GET_EXACT.has(pathname)) return true;
    return LOCAL_READ_ONLY_GET_PATTERNS.some((re) => re.test(pathname));
  }
  if (method === 'POST') {
    return LOCAL_READ_ONLY_POST_PATTERNS.some((re) => re.test(pathname));
  }
  return false;
}

export function isLocalReadOnlyEligible(db, identity, auth, { mismatchBlocked = false } = {}) {
  if (mismatchBlocked === true) return false;
  if (!identity?.ok || !auth || auth.state === 'connected') return false;
  if (auth.state === 'unavailable' && auth.reason !== 'transport-unavailable') return false;
  return hasActiveLocalBinding(db, {
    accountId: identity.accountId,
    employeeScope: identity.employeeScope,
    mailboxEmail: identity.canonicalEmail,
  });
}

export async function hasOfflineLocalBinding({ db, getIam, getMailConfig, clock }) {
  try {
    const live = await resolveIamIdentity({ getIam, getMailConfig, clock });
    if (!live?.ok) return false;
    return hasActiveLocalBinding(db, {
      accountId: live.accountId,
      employeeScope: live.employeeScope,
      mailboxEmail: live.canonicalEmail,
    });
  } catch {
    return false;
  }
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
