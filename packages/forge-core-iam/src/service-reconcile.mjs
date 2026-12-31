import { createHmac } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertClientAuthCurrent } from './client-auth.mjs';
import { IamError } from './errors.mjs';
import { isAccessExpired, isRefreshUsable } from './record.mjs';
import { AUTO_REFRESH_BACKOFF_MS, CREDENTIAL_READ_BACKOFF_MS, grantIdentity, refreshBaseId, REFRESH_TIMEOUT_MS, safeMessage } from './service-helpers.mjs';
import { renewalDeadlines, renewalErrorFields } from './session-renewal-log.mjs';

const PENDING_POLL_MS = 50;
const OBSERVATION_EXPIRED = Symbol('pending observation expired');
// A discovery-only cold start that cannot reach the document retries with an
// exponential backoff up to this cap; a permanent document or config failure
// is never retried in this process.
const DISCOVERY_RETRY_BACKOFF_MS = 5000;
const DISCOVERY_RETRY_MAX_BACKOFF_MS = 30000;
// A captive portal or a misconfigured proxy answers Discovery with a 200 HTML
// page: the endpoint is reachable, so unlike a dead network the probe keeps
// escalating past the transport cap up to this slower limit instead of polling
// it every 30s forever. The portal session can still complete later, so
// probing never stops outright.
const DISCOVERY_INVALID_RESPONSE_MAX_BACKOFF_MS = 300000;

// Only transport-level and retryable status failures can recover on their own.
// A discovery document that violates the config contract will not change by
// waiting, so its failure stays permanent for the life of this process.
function transientDiscoveryFailure(cause) {
  if (cause?.code === 'IAM_UNREACHABLE' || cause?.code === 'IAM_INVALID_RESPONSE') return true;
  const status = cause?.details?.status;
  return cause?.code === 'IAM_HTTP_ERROR'
    && (status === 408 || status === 429 || (status >= 500 && status <= 599));
}

/**
 * The reconciler between the stored record and the live view.
 *
 * It is the only background writer of the session: every adoption, discard and
 * pending observation happens here, gated on an epoch pair that makes a read
 * belonging to a replaced provider unable to publish. The state it publishes is
 * still owned by service-state.mjs; this module only decides when to write.
 */
export function createReconciler(env) {
  const {
    ctx, provider, grants, gateway, token, now, monotonic,
    configured, hasSignInAttempt, isSigningOut, getAuthEpoch, getObservation, setObservation, rememberPendingSignOut,
    getPublications, bumpPublications, beginConsumption, adoptConsumption, resolveToken, logRenewal,
    // 画像读盘端口（issue #877）：会话恢复时把已缓存的用户信息带回视图。
    hydrateIdentityProfile,
  } = env;
  // A discovery-only process resolves the document issuer through one shared
  // promise, so concurrent cold syncs wait for the same fetch instead of
  // asserting an empty context. A permanent failure stays cached for this
  // process, so background syncs do not probe a broken document; a transient
  // failure is reset when a saved grant is waiting, letting the scheduled
  // retry resolve it and restore the session without a fresh sign-in.
  let issuerResolution = null;

  let readRetry = null;
  let recoveryFlight = null;

  function resolveIssuer() {
    issuerResolution ??= grants.metadata().then(
      () => ({ resolved: true }),
      (cause) => transientDiscoveryFailure(cause)
        ? { transient: true, cause }
        : { permanent: true, cause },
    );
    return issuerResolution;
  }

  function credentialsUnavailable() {
    return (ctx.state === 'error' || ctx.state === 'unreachable') && ctx.error === 'IAM_CREDENTIALS_UNAVAILABLE';
  }

  function recoverCredentialStore() {
    if (!credentialsUnavailable() || ctx.disposed || isSigningOut() || !configured || !ctx.exclusive.ok) return ctx.view();
    recoveryFlight ??= Promise.resolve().then(() => {
      if (!credentialsUnavailable() || ctx.disposed || isSigningOut()) return ctx.view();
      const authEpoch = getAuthEpoch();
      const store = provider.ensure();
      const credentials = provider.storeCredentials;
      const binding = provider.atomicBinding(store, credentials);
      if (!binding) return ctx.view();
      return syncFromStore(null, { store, credentials, binding, authEpoch });
    }).finally(() => { recoveryFlight = null; });
    return recoveryFlight;
  }

  function cancelReadRetry() {
    if (!readRetry) return;
    clearTimeout(readRetry.timer);
    readRetry = null;
  }

  function runReadRetry(retry) {
    if (retry.flight) return retry.flight;
    clearTimeout(retry.timer);
    retry.flight = Promise.resolve().then(() => syncFromStore(retry)).finally(() => {
      if (readRetry === retry) cancelReadRetry();
    });
    return retry.flight;
  }

  function scheduleRead(scope, delay) {
    cancelReadRetry();
    const retry = { ...scope, timer: null, flight: null };
    readRetry = retry;
    retry.timer = setTimeout(() => { void runReadRetry(retry).catch(() => {}); }, delay);
    retry.timer.unref?.();
  }

  function scheduleDiscoveryRetry(targetStore, targetCredentials, authEpoch, attempt, cause = null) {
    // A reachable endpoint that lies about its document (captive portal) keeps
    // escalating past the transport cap; a genuinely unreachable one stops at
    // the transport cap and probes again sooner.
    const delay = Math.min(
      DISCOVERY_RETRY_BACKOFF_MS * 2 ** attempt,
      cause?.code === 'IAM_INVALID_RESPONSE'
        ? DISCOVERY_INVALID_RESPONSE_MAX_BACKOFF_MS
        : DISCOVERY_RETRY_MAX_BACKOFF_MS,
    );
    scheduleRead({ store: targetStore, credentials: targetCredentials, authEpoch, observation: null,
      grant: null, discovery: true, discoveryAttempt: attempt + 1 }, delay);
    return delay;
  }

  function pendingTimeLeft(observation) {
    return observation.deadline - monotonic();
  }

  function pollPending(retry, observation) {
    scheduleRead({ store: retry.store, credentials: retry.credentials, authEpoch: retry.authEpoch,
      observation, grant: retry.grant, renewAt: retry.renewAt, polling: true }, Math.min(PENDING_POLL_MS, pendingTimeLeft(observation)));
  }

  function pendingObservationFor(store, credentials, sessionId) {
    const observation = getObservation();
    if (!observation || ctx.state !== 'error' || ctx.error !== 'IAM_REAUTH_REQUIRED') return null;
    if (sessionId && observation.identity.sessionInstanceId !== sessionId) return null;
    const canWait = observation.store === store && observation.credentials === credentials
      && observation.authEpoch === getAuthEpoch() && pendingTimeLeft(observation) > 0
      && provider.atomicBinding(store, credentials) === observation.atomicBinding;
    if (getObservation() !== observation) return null;
    if (!canWait) {
      setObservation(null);
      return null;
    }
    return {
      atomicBinding: observation.atomicBinding,
      async readReplacement() {
        // A new request can discover a different login before joining the old
        // observation. The read remains bounded by the original deadline.
        const remaining = pendingTimeLeft(observation);
        if (remaining <= 0) return null;
        let timer;
        try {
          const record = await Promise.race([
            store.read(),
            new Promise(resolve => { timer = setTimeout(resolve, remaining, null); }),
          ]);
          if (pendingTimeLeft(observation) > 0 && record?.ok && record.grant
            && record.grant.sessionInstanceId !== observation.identity.sessionInstanceId) return record;
        } catch {
          // The shared observation owns store errors and their retry policy.
        } finally {
          clearTimeout(timer);
        }
        return null;
      },
      wait() {
        observation.flight ??= Promise.resolve().then(async () => {
          while (getObservation() === observation && pendingTimeLeft(observation) > 0) {
            await syncFromStore();
            const remaining = pendingTimeLeft(observation);
            if (getObservation() !== observation || remaining <= 0) break;
            await new Promise(resolve => setTimeout(resolve, Math.min(PENDING_POLL_MS, remaining)));
          }
          return observation.result;
        });
        return observation.flight;
      },
    };
  }

  // All callers share one deferred read. Only a fresh durable read can restore
  // the view or put a renewal back on the timer after a storage timeout.
  function deferRead({ targetStore, targetCredentials, authEpoch, grant, renewalDue = false, observation = null, recovery = null }, previous = null) {
    if (ctx.disposed || !configured || !ctx.exclusive.ok || isSigningOut() || hasSignInAttempt()
      || ctx.state === 'authenticating' || getAuthEpoch() !== authEpoch
      || provider.store !== targetStore || provider.storeCredentials !== targetCredentials) return false;
    if (!observation && renewalDue && ctx.state === 'error' && ctx.error === 'IAM_REAUTH_REQUIRED') {
      const pending = getObservation();
      // A panel retry may already be observing a peer's pending write. Attach
      // the due time to that read; only its matching durable result can renew.
      if (pending && readRetry !== previous && readRetry?.observation === pending) observation = pending;
    }
    if (observation ? getObservation() !== observation || pendingTimeLeft(observation) <= 0
      : ctx.state === 'error' && !(recovery && credentialsUnavailable())) return false;
    if (readRetry && readRetry !== previous) {
      if (readRetry.store !== targetStore || readRetry.credentials !== targetCredentials
        || readRetry.authEpoch !== authEpoch || readRetry.observation !== observation
        || !isDeepStrictEqual(readRetry.grant, grant)) return false;
      // Keep the earliest due time across deferred reads and pending polls.
      if (renewalDue) {
        readRetry.renewAt = Math.min(readRetry.renewAt ?? Infinity, now());
      }
      return true;
    }
    if (ctx.lastGrant !== grant) {
      // A newer durable read may already have adopted the exact same grant.
      // Retain that publication and let a due timer read the current store.
      if (!renewalDue || !['ready', 'expired'].includes(ctx.state) || grants.ownerOf(ctx.lastGrant) !== targetStore
        || !isDeepStrictEqual(ctx.lastGrant, grant)) return false;
      token.scheduleRenewal({ resumeAt: now() });
      return true;
    }
    // Snapshot the existing timer before a deferred read changes its schedule.
    const renewAt = previous ? previous.renewAt : renewalDue ? now()
      : token.scheduledRenewalAt(grant, targetStore, targetCredentials);
    const keepReady = previous?.keepReady || (renewalDue && ctx.state === 'ready' && !isAccessExpired(grant, now()));
    const delay = observation ? Math.min(CREDENTIAL_READ_BACKOFF_MS, pendingTimeLeft(observation)) : CREDENTIAL_READ_BACKOFF_MS;
    scheduleRead({ store: targetStore, credentials: targetCredentials, authEpoch, observation,
      grant: previous ? previous.grant : grant, renewAt, polling: false, recovery, keepReady }, delay);
    if (!observation && !keepReady && (ctx.state !== 'unreachable' || ctx.error !== 'IAM_CREDENTIALS_UNAVAILABLE')) {
      setObservation(null);
      ctx.lastGrant = null;
      ctx.state = 'unreachable';
      ctx.error = 'IAM_CREDENTIALS_UNAVAILABLE';
      bumpPublications();
      ctx.notify();
    }
    logRenewal?.('store-sync', { stage: 'store-read', reason: 'read-lock-timeout',
      causeCode: 'CRED_LOCK_TIMEOUT', delayMs: delay, state: ctx.state });
    return true;
  }

  async function syncFromStore(retry = null, recovery = retry?.recovery) {
    if (retry && readRetry !== retry) return ctx.view();
    if (ctx.disposed || isSigningOut()) return ctx.view();
    if (!configured || !ctx.exclusive.ok) return ctx.view();
    // A user-triggered sign-in owns the state machine until its callback,
    // cancellation, or timeout; a background hydration must not clobber it.
    if (ctx.state === 'authenticating' || hasSignInAttempt()) return ctx.view();
    if (recovery && getAuthEpoch() !== recovery.authEpoch) return ctx.view();
    // A scheduled discovery retry owns the next fetch. Polls keep the
    // published recovery view instead of probing Discovery on every read.
    if (!retry && !recovery && readRetry?.discovery
      && ctx.state === 'unreachable' && ctx.error === 'IAM_CREDENTIALS_UNAVAILABLE') return ctx.view();
    // Only local pending observation and explicit verified storage recovery
    // may read through an error state.
    const recoveringStorage = () => recovery && credentialsUnavailable();
    let observation = ctx.state === 'error' && ctx.error === 'IAM_REAUTH_REQUIRED' ? getObservation() : null;
    if (ctx.state === 'error' && !recoveringStorage() && (!observation
      || observation.authEpoch !== getAuthEpoch() || pendingTimeLeft(observation) <= 0)) {
      if (observation) logRenewal?.('store-sync', { reason: 'pending-window-ended', state: ctx.state, code: ctx.error });
      setObservation(null);
      return ctx.view();
    }
    let expectedIssuer = ctx.knownIssuer();
    const syncEpoch = getAuthEpoch();
    let publication = getPublications();
    let expectedGrant = ctx.lastGrant;
    const lifecycleCurrent = () => !ctx.disposed && !isSigningOut() && ctx.exclusive.ok && getAuthEpoch() === syncEpoch;
    const isActive = () => lifecycleCurrent()
      && getPublications() === publication && ctx.lastGrant === expectedGrant
      && (observation ? ctx.state === 'error' && ctx.error === 'IAM_REAUTH_REQUIRED'
        && getObservation() === observation && pendingTimeLeft(observation) > 0
        : ctx.state !== 'authenticating' && (ctx.state !== 'error' || recoveringStorage()) && !hasSignInAttempt());
    const published = () => {
      publication = bumpPublications();
      expectedGrant = ctx.lastGrant;
    };
    const discardIdentity = (reason, grant = expectedGrant) => {
      if (grant && ctx.lastGrant === grant && grants.had(grant)) {
        ctx.lastGrant = null;
        ctx.state = 'signed-out';
        ctx.error = null;
        published();
        logRenewal?.('store-sync', { reason, ...renewalDeadlines(grant) });
        ctx.notify();
      }
    };
    let discoveryFailure = null;
    if (!expectedIssuer) {
      // Resolve it before reading the saved grant; otherwise every restart
      // rejects a valid session as a context mismatch. A permanent failure
      // leaves the issuer empty, so the assertion below still fails closed for
      // a saved grant; a transient one is handled after the grant read, where
      // the view can enter a retryable recovery state.
      const outcome = await resolveIssuer();
      if (!isActive()) return ctx.view();
      expectedIssuer = ctx.knownIssuer();
      if (!expectedIssuer && outcome?.transient) discoveryFailure = outcome.cause;
    }
    const targetStore = provider.ensure();
    if (!isActive()) return ctx.view();
    const targetCredentials = provider.storeCredentials;
    if (readRetry) {
      const current = readRetry.store === targetStore && readRetry.credentials === targetCredentials
        && readRetry.authEpoch === syncEpoch && readRetry.observation === observation
        && (observation || (readRetry.keepReady && ctx.lastGrant === readRetry.grant)
          || (ctx.state === 'unreachable' && ctx.error === 'IAM_CREDENTIALS_UNAVAILABLE'));
      if (!current) {
        cancelReadRetry();
        if (retry) return ctx.view();
      } else if (!retry) {
        if (readRetry.polling) return runReadRetry(readRetry);
        return (recovery && readRetry.flight) || ctx.view();
      }
    }
    if (!targetStore || (observation && (targetStore !== observation.store || targetCredentials !== observation.credentials))) {
      if (!targetStore) discardIdentity('credentials-unavailable');
      setObservation(null);
      return ctx.view();
    }
    const consumption = beginConsumption(expectedIssuer, targetStore, targetCredentials);
    // Re-read the live provider after each await; the lookup itself may also
    // synchronously dispose this service or start a newer auth operation.
    const isCurrent = () => {
      if (!isActive()) return false;
      const currentStore = provider.ensure();
      if (!isActive()) return false;
      if (currentStore !== targetStore || provider.storeCredentials !== targetCredentials) {
        discardIdentity('provider-changed');
        if (observation && getObservation() === observation) setObservation(null);
        return false;
      }
      if (recovery && (targetStore !== recovery.store || targetCredentials !== recovery.credentials
        || provider.atomicBinding(targetStore, targetCredentials) !== recovery.binding || !isActive())) return false;
      if (observation) {
        const binding = provider.atomicBinding(targetStore, targetCredentials);
        if (!isActive()) return false;
        if (binding !== observation.atomicBinding) {
          setObservation(null);
          logRenewal?.('store-sync', { reason: 'atomic-store-unverified', state: ctx.state, code: ctx.error });
          return false;
        }
      }
      return true;
    };
    const discardOutgoingGrant = () => {
      // Another panel read can re-adopt an outgoing store's grant while the
      // display read waits. Check ownership of the current publication.
      const grant = ctx.lastGrant;
      const currentPublication = getPublications();
      const ownsGrant = () => lifecycleCurrent() && !hasSignInAttempt()
        && (ctx.state === 'ready' || ctx.state === 'expired') && grant && ctx.lastGrant === grant
        && getPublications() === currentPublication && grants.ownerOf(grant) === targetStore;
      if (!ownsGrant()) return;
      const currentStore = provider.ensure();
      if (ownsGrant() && (currentStore !== targetStore || provider.storeCredentials !== targetCredentials)) {
        discardIdentity('provider-changed', grant);
      }
    };
    if ((observation || recovery) && !isCurrent()) return ctx.view();
    let reading = true;
    let observationTimer;
    const expiration = observation && new Promise((resolve) => {
      observationTimer = setTimeout(resolve, pendingTimeLeft(observation), OBSERVATION_EXPIRED);
      observationTimer.unref?.();
    });
    const beforeDeadline = (operation) => expiration ? Promise.race([operation, expiration]) : operation;
    try {
      const record = await beforeDeadline(targetStore.read({ includeSignOutIdentity: !expectedGrant && !observation }));
      reading = false;
      if (record === OBSERVATION_EXPIRED) return ctx.view();
      ctx.recheckExclusive();
      if (!isCurrent()) return ctx.view();
      if (retry && !retry.polling && !retry.discovery) logRenewal?.('store-sync', { stage: 'store-read', reason: 'store-read-recovered' });
      if (!record.ok) {
        const signOutPending = record.reason === 'sign-out-pending';
        const code = signOutPending ? 'IAM_REVOCATION_UNKNOWN' : 'IAM_GRANT_INVALID';
        if (signOutPending) rememberPendingSignOut(targetStore, observation?.identity ?? record.signOutIdentity);
        logRenewal?.('store-sync', { reason: signOutPending ? 'sign-out-pending' : 'grant-invalid', code });
        setObservation(null);
        ctx.lastGrant = null;
        ctx.error = code;
        ctx.state = 'error';
        published();
        ctx.notify();
        return ctx.view();
      }
      if (!record.grant) {
        if (observation) {
          setObservation(null);
          return ctx.view();
        }
        const changed = ctx.lastGrant !== null || ctx.state !== 'signed-out';
        ctx.lastGrant = null;
        published();
        if (changed) {
          logRenewal?.('store-sync', { reason: 'grant-missing' });
          ctx.error = null;
          ctx.state = 'signed-out';
          ctx.notify();
        }
        return ctx.view();
      }
      if (!observation && token.pendingRefused(record.grant)) return ctx.view();
      if (discoveryFailure) {
        // The saved grant is intact; the issuer could not be resolved yet.
        // Publish a retryable recovery state instead of a terminal context
        // mismatch so the next backoff can restore the session on its own.
        const delay = scheduleDiscoveryRetry(targetStore, targetCredentials, syncEpoch, retry?.discoveryAttempt ?? 0, discoveryFailure);
        // The scheduled retry must fetch again instead of reusing this failure.
        issuerResolution = null;
        const entering = ctx.state !== 'unreachable' || ctx.error !== 'IAM_CREDENTIALS_UNAVAILABLE'
          || ctx.lastGrant !== null;
        setObservation(null);
        ctx.lastGrant = null;
        ctx.state = 'unreachable';
        ctx.error = 'IAM_CREDENTIALS_UNAVAILABLE';
        published();
        logRenewal?.('store-sync', { stage: 'discovery', reason: 'discovery-unreachable',
          code: ctx.error, state: ctx.state, delayMs: delay, ...renewalErrorFields(discoveryFailure) });
        if (entering) ctx.notify();
        return ctx.view();
      }
      grants.assertGrantContext(record.grant, expectedIssuer);
      const authentication = await beforeDeadline(grants.prepareAuthentication(expectedIssuer, targetStore, targetCredentials, { grant: record.grant, guard: () => {
        if (!isCurrent()) throw new IamError('IAM_CLIENT_AUTH_CHANGED', safeMessage('IAM_CLIENT_AUTH_CHANGED'));
      } }));
      if (authentication === OBSERVATION_EXPIRED || !isCurrent()) return ctx.view();
      assertClientAuthCurrent(authentication);
      const marker = record.grant.refreshOperation;
      const identity = grantIdentity(record.grant);
      // The token resolver owns confirmation for this already-adopted login.
      // Other logins and missing records still take the normal invalidation path.
      if (!observation && marker?.state !== 'pending' && expectedGrant && token.hasObservedRotation()
        && isDeepStrictEqual(identity, grantIdentity(expectedGrant))) return ctx.view();
      const refreshDigest = (grant, id) => createHmac('sha256', id).update(grant.refreshToken).digest('base64url');
      const restored = observation && marker?.state !== 'pending' && isDeepStrictEqual(identity, observation.identity)
        && refreshBaseId(record.grant, observation.id) === observation.base
        && (!isAccessExpired(record.grant, now()) || isRefreshUsable(record.grant, now()));
      let rejected = false;
      if (observation && !restored) {
        if (!marker || marker.version !== observation.version || marker.id !== observation.id
          || marker.base !== observation.base || !isDeepStrictEqual(identity, observation.identity)) {
          logRenewal?.('store-sync', { reason: 'pending-result-unmatched' });
          setObservation(null);
          return ctx.view();
        }
        const sameRefresh = refreshDigest(record.grant, marker.id) === observation.refreshDigest;
        if (marker.state === 'pending' && sameRefresh) {
          if (retry) pollPending(retry, observation);
          return ctx.view();
        }
        rejected = marker.state === 'rejected' && sameRefresh
          && refreshBaseId({ ...record.grant, refreshOperation: { ...marker, state: 'pending' } }, marker.id) === observation.pendingDigest;
        if (isAccessExpired(record.grant, now())
          || (!rejected && (marker.state !== 'complete' || sameRefresh || !isRefreshUsable(record.grant, now())))) {
          logRenewal?.('store-sync', { reason: 'pending-result-unmatched' });
          setObservation(null);
          return ctx.view();
        }
      } else if (marker?.state === 'pending') {
        const ownFlight = token.ownedPendingFlight(targetStore, targetCredentials, record.grant);
        if (ownFlight) {
          // Avoid presenting our own in-progress rotation as a sign-out. Wait
          // only a bounded time; an unconfirmed operation still fails closed.
          let timer;
          const finished = await Promise.race([
            ownFlight.then(() => true, () => true),
            new Promise((resolve) => { timer = setTimeout(() => resolve(false), REFRESH_TIMEOUT_MS); }),
          ]).finally(() => clearTimeout(timer));
          if (!isCurrent() || finished) return ctx.view();
        }
        const observing = !ownFlight && token.observePendingRotation(targetStore, targetCredentials, record.grant);
        logRenewal?.('store-sync', { reason: ownFlight ? 'local-pending-timeout' : 'peer-pending',
          code: observing ? undefined : 'IAM_REAUTH_REQUIRED', ...renewalDeadlines(record.grant) });
        if (observing) return ctx.view();
        const atomicBinding = provider.atomicBinding(targetStore, targetCredentials);
        if (!isCurrent()) return ctx.view();
        const observed = atomicBinding ? { version: marker.version, id: marker.id, base: marker.base,
          pendingDigest: refreshBaseId(record.grant, marker.id),
          identity, refreshDigest: refreshDigest(record.grant, marker.id), authEpoch: getAuthEpoch(),
          store: targetStore, credentials: targetCredentials, atomicBinding,
          deadline: monotonic() + REFRESH_TIMEOUT_MS } : null;
        setObservation(observed);
        token.refusePending(record.grant);
        ctx.lastGrant = null;
        ctx.state = 'error';
        ctx.error = 'IAM_REAUTH_REQUIRED';
        published();
        if (retry && observed) pollPending(retry, observed);
        ctx.notify();
        return ctx.view();
      }
      const previousGrant = ctx.lastGrant;
      const previousSubject = ctx.lastGrant?.subject ?? null;
      const previousExpiry = ctx.lastGrant?.accessExpiresAt ?? null;
      const previousRefreshExpiry = ctx.lastGrant?.refreshExpiresAt ?? null;
      const previousRefreshToken = ctx.lastGrant?.refreshToken ?? null;
      const previous = `${ctx.state}|${ctx.error}|${previousSubject}`;
      const fromObservation = observation !== null;
      const accountChanged = previousSubject !== null && record.grant.subject !== previousSubject;
      grants.rememberAuthentication(authentication, record.grant);
      grants.own(record.grant, targetStore);
      if (fromObservation) {
        observation.result = { grant: record.grant, authentication };
        token.confirmPending(record.grant);
        setObservation(null);
        observation = null;
      }
      if (retry) cancelReadRetry();
      // `expired` means the access token is no longer usable, not merely inside
      // the refresh skew: a token request renews the latter, and showing "expired"
      // while the token still works would send the user through a needless login.
      ctx.lastGrant = record.grant;
      ctx.state = isAccessExpired(record.grant, now()) ? 'expired' : 'ready';
      ctx.error = null;
      published();
      if (retry?.discovery) {
        logRenewal?.('store-sync', { stage: 'discovery', reason: 'discovery-recovered', state: ctx.state });
      }
      const gatewayRefresh = retry || recovery || fromObservation || accountChanged ? gateway.refreshSessionSummary() : null;
      adoptConsumption(consumption, record.grant);
      if (logRenewal && (fromObservation || (marker?.state === 'complete' && previousGrant
        && previousRefreshToken !== record.grant.refreshToken && isDeepStrictEqual(grantIdentity(previousGrant), identity)))) {
        logRenewal('store-sync', { reason: restored ? 'peer-restored' : rejected ? 'peer-rejected' : 'peer-complete',
          state: ctx.state, ...renewalDeadlines(record.grant) });
      }
      if (restored) token.lastBackgroundRefreshAt = now();
      // With a usable refresh token an expired session is recoverable; without
      // this, the interim client would only ever offer a full re-login.
      if (ctx.state === 'expired' && isRefreshUsable(record.grant, now())
        && now() - token.lastBackgroundRefreshAt >= AUTO_REFRESH_BACKOFF_MS
        && provider.atomicVerified(targetCredentials)) {
        if (!isCurrent()) return ctx.view();
        token.lastBackgroundRefreshAt = now();
        logRenewal?.('store-sync', { reason: 'expired-recovery', state: ctx.state, ...renewalDeadlines(record.grant) });
        void resolveToken().catch(() => {});
      }
      if (previous !== `${ctx.state}|${ctx.error}|${ctx.lastGrant.subject ?? ''}`
        || previousExpiry !== (ctx.lastGrant.accessExpiresAt ?? null)
        || previousRefreshExpiry !== (ctx.lastGrant.refreshExpiresAt ?? null)
        || previousRefreshToken !== (ctx.lastGrant.refreshToken ?? null)
        || (previousGrant?.refreshOperation?.state === 'rejected') !== (marker?.state === 'rejected')) ctx.notify();
      // 会话已发布，此时把已缓存的画像带进视图（issue #877）。读盘是异步的，
      // 期间会话可能已被替换，所以只在仍是本次发布的那份 grant 时才通知一次。
      if (hydrateIdentityProfile && ctx.lastGrant === record.grant) {
        const adopted = record.grant;
        void hydrateIdentityProfile(adopted).then((hydrated) => {
          if (hydrated && ctx.lastGrant === adopted && !ctx.disposed) ctx.notify();
        }).catch(() => {}).finally(() => {
          if (ctx.lastGrant === adopted && ctx.state === 'ready' && !ctx.disposed) gateway.scheduleAutoClaim?.();
        });
      } else if (ctx.lastGrant === record.grant && ctx.state === 'ready' && !ctx.disposed) {
        gateway.scheduleAutoClaim?.();
      }
      const renewAt = retry?.renewAt != null && isDeepStrictEqual(retry.grant, record.grant) ? retry.renewAt : null;
      // A cold observer can confirm an unsent attempt with no saved timer.
      if (restored && (renewAt === null || renewAt <= now()) && isCurrent()) {
        token.scheduleRenewal({ retry: true, restored: true });
      } else if (renewAt !== null && isCurrent()) {
        // The durable match can resume while access is expired and refresh is usable.
        token.scheduleRenewal({ resumeAt: renewAt });
      }
      // A normal account switch also returns the updated gateway match. The
      // session and its timer are already published before this display read.
      if (accountChanged && !retry && !fromObservation) {
        await gatewayRefresh;
        if (!isActive()) {
          discardOutgoingGrant();
          return ctx.view();
        }
        if (!isCurrent()) return ctx.view();
        assertClientAuthCurrent(authentication);
      }
    } catch (cause) {
      // A transient discovery failure must not outlive a sync that failed to
      // read its grant: the deferred read after a lock timeout and every later
      // recovery sync must re-probe a possibly recovered Discovery instead of
      // reusing the stale result. A sync that ends without a failed grant read
      // (signed out, pending refusal) keeps the cache, so background syncs do
      // not probe a broken document without a session waiting for it.
      if (discoveryFailure) issuerResolution = null;
      if (!isCurrent()) return ctx.view();
      if (reading && cause?.code === 'CRED_LOCK_TIMEOUT' && deferRead({ targetStore, targetCredentials,
        authEpoch: syncEpoch, grant: expectedGrant, observation, recovery }, retry)) return ctx.view();
      if (retry?.keepReady && ctx.lastGrant === retry.grant) {
        logRenewal?.('store-sync', { reason: reading ? 'store-read-failed' : 'rejected',
          state: ctx.state, ...renewalErrorFields(cause) });
        return ctx.view();
      }
      setObservation(null);
      ctx.lastGrant = null;
      ctx.error = ['IAM_GRANT_CONTEXT_MISMATCH', 'IAM_CLIENT_AUTH_CONTEXT_INVALID', 'IAM_CLIENT_AUTH_UNVERIFIED', 'IAM_CLIENT_AUTH_CHANGED', 'CRED_KEY_UNAVAILABLE', 'CRED_DECRYPT_FAILED'].includes(cause?.code)
        ? cause.code : 'IAM_CREDENTIALS_UNAVAILABLE';
      logRenewal?.('store-sync', { reason: reading ? 'store-read-failed' : 'rejected',
        code: ctx.error, ...renewalErrorFields(cause) });
      if (readRetry?.discovery) cancelReadRetry();
      ctx.state = 'error';
      published();
      ctx.notify();
    } finally {
      clearTimeout(observationTimer);
      if (observation && getObservation() === observation && pendingTimeLeft(observation) <= 0) {
        setObservation(null);
        logRenewal?.('store-sync', { reason: 'pending-window-ended', state: ctx.state, code: ctx.error });
      }
    }
    return ctx.view();
  }
  async function hydrate() {
    // Preserve any pre-existing legacy reference; its migration or deletion
    // requires a separate decision and does not make it safe to consume.
    await syncFromStore();
    await gateway.load({ force: true });
    if (ctx.state === 'ready' && !ctx.disposed) gateway.scheduleAutoClaim?.();
    return ctx.view();
  }

  return { syncFromStore, hydrate, deferRead, recoverCredentialStore, cancelReadRetry, pendingObservationFor };
}
