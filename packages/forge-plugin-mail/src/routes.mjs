/**
 * Authoritative `/mail/v1` Host API dispatcher orchestrating focused sub-routers.
 *
 * Security invariants:
 * - Every request (except lightweight `/availability`) verifies live IAM session via `identity.mjs`.
 * - Mutations enforce same-origin + JSON content-type + CSRF custom header (`x-heluo-mail`).
 * - Body size is strictly capped before parsing; unknown / privilege-override fields are rejected.
 * - Cross-account lookups uniformly return `404 NOT_FOUND`.
 * - No route ever returns `sid`, Cookie, tokens, passwords, or raw upstream errors.
 */
import { connectionRejection } from '@heluo/forge-enterprise-bundle/connection-admission';

import { createAttachmentStore } from './domain/attachment-store.mjs';
import { isScheduleServiceAvailable } from './domain/briefing-schedule.mjs';
import { resolveInternalDomains } from './domain/entities.mjs';
import { getSettings } from './domain/settings.mjs';
import {
  CSRF_HEADER,
  isSameOriginMutation,
  MAIL_API_PREFIX,
  MAX_REQUEST_BODY_BYTES,
} from './http-utils.mjs';
import { resolveIamIdentity, resolveLiveIamAccount } from './identity.mjs';
import { handleComposeSendRoutes } from './routes/compose-send-routes.mjs';
import {
  assertOnlyKeys,
  queryActiveDraftCount,
  queryCapsuleSummary,
  queryInboxUnreadCount,
  readJsonBody,
  writeJson,
} from './routes/helpers.mjs';
import { handleMailboxRoutes } from './routes/mailbox-routes.mjs';
import { handleRecallAttachmentRoutes } from './routes/recall-attachment-routes.mjs';
import { handleWorkbenchRoutes } from './routes/workbench-routes.mjs';
import {
  createLocalOnlyTransport,
  hasOfflineLocalBinding,
  isLocalReadOnlyEligible,
  isLocalReadOnlyRoute,
} from './routes/local-readonly.mjs';
import { ensureAccountBinding, toIsoUtc } from './store/sqlite.mjs';
import { createSyncRunner } from './sync-runner.mjs';
import { MailError, toErrorResponse } from './transport/error-map.mjs';

export { CSRF_HEADER, MAIL_API_PREFIX, MAX_REQUEST_BODY_BYTES };

/**
 * Create the HTTP request handler for `/mail/v1`.
 */
export function createMailApiHandler({
  db,
  getIam,
  getPolicy,
  getDevopsWorkbench = () => null,
  getGiteeAdapter = () => null,
  getSchedule = () => null,
  getMailConfig,
  getTransport,
  attachmentStore = null,
  bodyPrefetcher = null,
  reachabilityMonitor = null,
  authController,
  coordinator,
  getConnection = undefined,
  remoteImageFetch = undefined,
  remoteImageLookup = undefined,
  detectLegacyConflict = () => ({ detected: false, pluginId: null }),
  onIdentitySeen = () => {},
  clock = () => Date.now(),
}) {
  const effectiveAttachmentStore = attachmentStore ?? createAttachmentStore({
    db,
    getTransport,
    isIamActive: (accountId) => {
      const live = resolveLiveIamAccount({ iam: getIam?.(), mailConfig: getMailConfig?.(), clock });
      return Boolean(accountId && live && live.accountId === accountId);
    },
    clock,
  });
  async function checkAvailability({ force = false } = {}) {
    if (typeof reachabilityMonitor?.check === 'function') return reachabilityMonitor.check({ force });
    const hasConfig = Boolean(getMailConfig?.()?.webmailUrl);
    return { visible: hasConfig, reachable: hasConfig, reason: hasConfig ? 'ok' : 'config-missing' };
  }
  const syncRunner = createSyncRunner({
    db,
    getTransport,
    getMailConfig,
    attachmentStore: effectiveAttachmentStore,
    bodyPrefetcher,
    clock,
  });
  const { syncAccountMailbox } = syncRunner;

  function resolveRouteAccess(identity, method, pathname) {
    if (!identity.ok) {
      throw new MailError('MAIL_NOT_BOUND', { details: { reason: identity.reason } });
    }
    const auth = authController.getAuthSnapshot(identity);
    if (auth.state === 'connected') {
      ensureAccountBinding(db, {
        accountId: identity.accountId,
        employeeScope: identity.employeeScope,
        mailboxEmail: identity.canonicalEmail,
        nowIso: toIsoUtc(clock()),
      });
      return { accountId: identity.accountId, localOnly: false };
    }
    if (isLocalReadOnlyEligible(db, identity, auth, { mismatchBlocked: Boolean(authController.isMismatchBlocked?.()) }) && isLocalReadOnlyRoute(method, pathname)) {
      return { accountId: identity.accountId, localOnly: true };
    }
    throw new MailError('MAIL_NOT_BOUND', { details: { reason: auth.reason ?? auth.state, authState: auth.state } });
  }

  return async function handleMailApi(req, res) {
    let requestConnectionSeq = null;
    try {
      const rejected = connectionRejection(req, getConnection);
      if (rejected !== undefined) {
        if (rejected === 503) throw new MailError('TRANSPORT_UNAVAILABLE');
        throw new MailError('IAM_DENIED', { status: rejected });
      }

      const method = String(req.method ?? 'GET').toUpperCase();
      const rawUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      let pathname = rawUrl.pathname;
      if (pathname.startsWith(MAIL_API_PREFIX)) {
        pathname = pathname.slice(MAIL_API_PREFIX.length);
      }
      if (pathname === '') pathname = '/';

      if (method !== 'GET' && method !== 'HEAD') {
        if (!isSameOriginMutation(req)) {
          throw new MailError('IAM_DENIED', { status: 403 });
        }
      }

      // 0. GET /availability — lightweight reachability gate (no IAM required, zero URL/PII leak).
      if (method === 'GET' && pathname === '/availability') {
        const availability = await checkAvailability({ force: rawUrl.searchParams.get('refresh') === '1' });
        const visible = availability.visible === true || (availability.reason !== 'config-missing' && hasOfflineLocalBinding({ db, getIam, getMailConfig, clock }));
        return writeJson(res, 200, { visible, reachable: availability.reachable === true, reason: availability.reason });
      }

      // Live IAM check on EVERY request.
      const identity = await resolveIamIdentity({ getIam, getMailConfig, clock });
      onIdentitySeen(identity);

      const transport = getTransport();
      const transportSnapshot = {
        available: Boolean(transport?.capabilities?.available),
        ...(transport?.capabilities?.reason ? { reason: transport.capabilities.reason } : {}),
      };

      // 1. GET /bootstrap
      if (method === 'GET' && pathname === '/bootstrap') {
        const availability = await checkAvailability();
        if (availability.reachable && typeof authController.ensureRestored === 'function') {
          await authController.ensureRestored(identity);
        }
        const auth = authController.getAuthSnapshot(identity);
        const bound = auth.state === 'connected';
        const localReadOnly = !bound && isLocalReadOnlyEligible(db, identity, auth, { mismatchBlocked: Boolean(authController.isMismatchBlocked?.()) });
        const canReadLocal = bound || localReadOnly;
        if (bound && identity.ok) {
          ensureAccountBinding(db, {
            accountId: identity.accountId,
            employeeScope: identity.employeeScope,
            mailboxEmail: identity.canonicalEmail,
            nowIso: toIsoUtc(clock()),
          });
        }
        const settings = canReadLocal && identity.ok ? getSettings(db, identity.accountId) : null;
        const nowMs = clock();
        const capsule = bound && identity.ok
          ? queryCapsuleSummary(db, { accountId: identity.accountId, nowIso: toIsoUtc(nowMs), nowMs })
          : { priorityUnread: 0, outstandingCommitments: 0, relayBanner: null };
        const effectiveInternalDomains = resolveInternalDomains({
          mailConfig: getMailConfig?.(),
          accountEmail: identity.ok ? identity.canonicalEmail : '',
          settingsInternalDomains: settings?.internalDomains,
        });
        const caps = transport?.capabilities;
        const legacyRaw = (() => {
          try { return detectLegacyConflict(); } catch { return null; }
        })();
        return writeJson(res, 200, {
          visible: availability.visible === true || localReadOnly,
          reachability: { reachable: availability.reachable === true, reason: availability.reason },
          account: canReadLocal && identity.ok ? { accountId: identity.accountId, email: identity.canonicalEmail } : null,
          bound,
          localReadOnly,
          auth,
          transport: transportSnapshot,
          capabilities: {
            supportsFolderRole: Boolean(caps?.supportsFolderRole),
            supportsSentLookup: bound && Boolean(caps?.supportsSentLookup),
            supportsOab: bound && Boolean(caps?.supportsOab),
            supportsReadState: bound && Boolean(caps?.supportsReadState),
            supportsAttachmentDownload: bound && Boolean(caps?.supportsAttachmentDownload),
            supportsNativeFileActions: Boolean(caps?.supportsNativeFileActions),
            supportsRecall: bound && Boolean(caps?.supportsRecall),
            supportsScheduledBriefing: bound && isScheduleServiceAvailable(getSchedule?.()),
          },
          settings,
          effectiveInternalDomains,
          sync: { inFlight: identity.ok ? syncRunner.isInFlight(identity.accountId) : false },
          unreadCount: canReadLocal && identity.ok ? queryInboxUnreadCount(db, identity.accountId) : null,
          priorityUnreadCount: capsule.priorityUnread,
          outstandingCommitmentsCount: capsule.outstandingCommitments,
          relayBanner: capsule.relayBanner,
          activeDraftCount: bound && identity.ok ? queryActiveDraftCount(db, identity.accountId) : 0,
          legacyConflict: legacyRaw?.detected === true
            ? { detected: true, pluginId: typeof legacyRaw.pluginId === 'string' && legacyRaw.pluginId ? legacyRaw.pluginId : 'dsh-mail' }
            : { detected: false, pluginId: null },
        });
      }

      // 2. POST /auth/start
      if (method === 'POST' && pathname === '/auth/start') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['revalidate']));
        if (body.revalidate !== undefined && typeof body.revalidate !== 'boolean') {
          throw new MailError('INVALID_INPUT', { details: { field: 'revalidate' } });
        }
        const availability = await checkAvailability();
        if (!availability.reachable) {
          throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: availability.reason } });
        }
        const current = authController.getAuthSnapshot(identity);
        if (current.state === 'connected' && body.revalidate !== true) {
          return writeJson(res, 200, { auth: current });
        }
        if (current.state === 'unavailable' && current.reason !== 'account-mismatch') {
          throw new MailError('MAIL_NOT_BOUND', { details: { reason: current.reason } });
        }
        const next = await authController.startLogin(identity, { revalidate: body.revalidate === true });
        if (next.state === 'unavailable') {
          throw new MailError('MAIL_NOT_BOUND', { details: { reason: next.reason } });
        }
        return writeJson(res, next.state === 'connected' ? 200 : 202, { auth: next });
      }

      // 3. POST /auth/cancel
      if (method === 'POST' && pathname === '/auth/cancel') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set());
        const next = await authController.cancelLogin(identity);
        return writeJson(res, 200, { auth: next });
      }

      // 3b. POST /auth/disconnect (explicit confirmed local wipe & session disconnect)
      if (method === 'POST' && pathname === '/auth/disconnect') {
        const body = await readJsonBody(req);
        assertOnlyKeys(body, new Set(['confirm']));
        if (body.confirm !== true) {
          throw new MailError('INVALID_INPUT', { details: { field: 'confirm' } });
        }
        if (typeof authController.disconnect !== 'function') {
          throw new MailError('TRANSPORT_UNAVAILABLE');
        }
        const out = await authController.disconnect(identity);
        return writeJson(res, 200, out);
      }

      // Remaining endpoints require a bound & connected account, or an active local binding
      // on the strict local read-only route whitelist (`CORP-DSH-DESIGN-040K §8.3`).
      const { accountId, localOnly } = resolveRouteAccess(identity, method, pathname);
      requestConnectionSeq = !localOnly && typeof authController.getConnectionSeq === 'function'
        ? authController.getConnectionSeq()
        : null;
      const effectiveTransport = localOnly ? createLocalOnlyTransport(transport) : transport;
      const shared = {
        req, res, method, pathname, rawUrl, db, accountId, identity,
        transport: effectiveTransport, localOnly, networkOffline: reachabilityMonitor?.getCached?.()?.reachable === false,
        attachmentStore: effectiveAttachmentStore, bodyPrefetcher, syncAccountMailbox, coordinator,
        getPolicy, getMailConfig, getDevopsWorkbench, getGiteeAdapter, getSchedule,
        ...(remoteImageFetch ? { remoteImageFetch } : {}),
        ...(remoteImageLookup ? { remoteImageLookup } : {}),
        clock,
      };

      if (await handleMailboxRoutes(shared)) return undefined;
      if (await handleRecallAttachmentRoutes(shared)) return undefined;
      if (await handleComposeSendRoutes(shared)) return undefined;
      if (await handleWorkbenchRoutes(shared)) return undefined;

      throw new MailError('NOT_FOUND');
    } catch (error) {
      if (error?.code === 'AUTH_ACCOUNT_MISMATCH') {
        authController.markAccountMismatch();
        const mapped = toErrorResponse(new MailError('MAIL_NOT_BOUND', { details: { reason: 'account-mismatch' } }));
        return writeJson(res, mapped.status, mapped.body);
      }
      if (error?.code === 'SESSION_EXPIRED' && error?.staleSession !== true) {
        authController.markSessionExpired(
          Number.isInteger(requestConnectionSeq) ? { expectedConnectionSeq: requestConnectionSeq } : undefined,
        );
      }
      const mapped = toErrorResponse(error);
      return writeJson(res, mapped.status, mapped.body);
    }
  };
}

/**
 * Helper exposed for unit/integration tests that trigger `coordinator.processDueJobs`.
 */
export function getCoordinatorHook(coordinator) {
  return coordinator;
}
