/**
 * Mail authentication state machine (`needs-login` / `authorizing` / `connected` / `unavailable`).
 * Extracted from `index.mjs` for single responsibility and isolated testability.
 */
import { clearAllContactsCaches } from './domain/contacts-ranking.mjs';
import { ensureAccountBinding, toIsoUtc } from './store/sqlite.mjs';

const AUTH_ERROR_REASON = Object.freeze({
  AUTH_ACCOUNT_MISMATCH: 'account-mismatch',
  AUTH_CANCELLED: 'cancelled',
  AUTH_TIMEOUT: 'timeout',
  AUTH_NETWORK_UNREACHABLE: 'network',
});

export function createAuthStateController({
  getMailConfig,
  getTransport,
  db,
  clock,
  onConnected = () => {},
  onSessionExpired = () => {},
  onReset,
}) {
  let activeKey = null; // `${issuer}:${subject}:${canonicalEmail}`
  let state = 'needs-login';
  let reason = 'initial';
  let lastVerifiedAt = null;
  let inFlightPromise = null;
  let restoreInFlight = null;
  let restoredAttemptedForKey = null;

  function reset(nextReason = 'initial') {
    activeKey = null;
    state = 'needs-login';
    reason = nextReason;
    lastVerifiedAt = null;
    inFlightPromise = null;
    restoreInFlight = null;
    restoredAttemptedForKey = null;
    clearAllContactsCaches();
    onReset();
  }

  function syncPrincipal(identity) {
    if (!identity.ok) {
      if (activeKey !== null) reset('initial');
      return;
    }
    const key = `${identity.issuer}:${identity.subject}:${identity.canonicalEmail}`;
    if (activeKey !== null && activeKey !== key) {
      reset('initial');
    }
    activeKey = key;
  }

  function getAuthSnapshot(identity) {
    syncPrincipal(identity);
    const config = getMailConfig();
    if (!config) {
      return { state: 'unavailable', email: null, reason: 'config-missing', lastVerifiedAt: null };
    }
    if (!identity.ok) {
      return {
        state: 'unavailable',
        email: null,
        reason: identity.reason === 'config-missing' ? 'config-missing' : 'email-unmapped',
        lastVerifiedAt: null,
      };
    }
    const transport = getTransport();
    if (!transport?.capabilities?.available) {
      return {
        state: 'unavailable',
        email: identity.canonicalEmail,
        reason: 'transport-unavailable',
        lastVerifiedAt: null,
      };
    }
    if (state === 'connected') {
      return { state: 'connected', email: identity.canonicalEmail, lastVerifiedAt };
    }
    if (state === 'authorizing') {
      return { state: 'authorizing', email: identity.canonicalEmail, lastVerifiedAt };
    }
    if (state === 'unavailable') {
      return { state: 'unavailable', email: identity.canonicalEmail, reason, lastVerifiedAt: null };
    }
    return { state: 'needs-login', email: identity.canonicalEmail, reason, lastVerifiedAt };
  }

  async function startLogin(identity) {
    syncPrincipal(identity);
    const snapshot = getAuthSnapshot(identity);
    const canRetryMismatch = snapshot.state === 'unavailable' && snapshot.reason === 'account-mismatch';
    if (snapshot.state === 'connected' || (snapshot.state === 'unavailable' && !canRetryMismatch)) {
      return snapshot;
    }
    if (inFlightPromise) {
      return { state: 'authorizing', email: identity.canonicalEmail, lastVerifiedAt };
    }
    const transport = getTransport();
    if (typeof transport?.startInteractiveAuth !== 'function') {
      return { state: 'unavailable', email: identity.canonicalEmail, reason: 'transport-unavailable', lastVerifiedAt: null };
    }

    state = 'authorizing';
    reason = null;

    const keyAtStart = activeKey;
    inFlightPromise = Promise.resolve()
      .then(() => transport.startInteractiveAuth({
        accountHash: identity.accountHash,
        canonicalEmail: identity.canonicalEmail,
      }))
      .then((res) => {
        if (activeKey !== keyAtStart) return;
        if (res?.ok) {
          state = 'connected';
          reason = null;
          lastVerifiedAt = res.verifiedAt ?? toIsoUtc(clock());
          ensureAccountBinding(db, {
            accountId: identity.accountId,
            employeeScope: identity.employeeScope,
            mailboxEmail: identity.canonicalEmail,
            nowIso: lastVerifiedAt,
          });
          onConnected();
        } else if (res?.code === 'AUTH_ACCOUNT_MISMATCH') {
          state = 'unavailable';
          reason = AUTH_ERROR_REASON.AUTH_ACCOUNT_MISMATCH;
        } else {
          state = 'needs-login';
          reason = AUTH_ERROR_REASON[res?.code] ?? 'network';
        }
      })
      .catch(() => {
        if (activeKey !== keyAtStart) return;
        state = 'needs-login';
        reason = 'network';
      })
      .finally(() => {
        if (activeKey === keyAtStart) inFlightPromise = null;
      });

    return { state: 'authorizing', email: identity.canonicalEmail, lastVerifiedAt };
  }

  async function cancelLogin(identity) {
    syncPrincipal(identity);
    const transport = getTransport();
    if (state === 'authorizing') {
      state = 'needs-login';
      reason = 'cancelled';
      inFlightPromise = null;
      if (identity.ok && typeof transport?.abortAuth === 'function') {
        try {
          await transport.abortAuth({ accountHash: identity.accountHash });
        } catch {
          // Best-effort abort.
        }
      }
    }
    return getAuthSnapshot(identity);
  }

  async function ensureRestored(identity) {
    syncPrincipal(identity);
    if (!identity.ok || state !== 'needs-login' || reason !== 'initial') return;
    if (restoredAttemptedForKey === activeKey) return;
    const transport = getTransport();
    if (typeof transport?.restoreSession !== 'function') return;
    if (restoreInFlight) return restoreInFlight;
    const keyAtStart = activeKey;
    restoredAttemptedForKey = keyAtStart;
    restoreInFlight = Promise.resolve()
      .then(() => transport.restoreSession(identity.accountHash))
      .then((loaded) => {
        if (activeKey !== keyAtStart) return;
        if (loaded?.status === 'ok' && loaded.session) {
          state = 'connected';
          reason = null;
          lastVerifiedAt = loaded.session.updatedAt ?? toIsoUtc(clock());
          ensureAccountBinding(db, {
            accountId: identity.accountId,
            employeeScope: identity.employeeScope,
            mailboxEmail: identity.canonicalEmail,
            nowIso: lastVerifiedAt,
          });
          onConnected();
        }
      })
      .catch(() => {
        // Fail closed into needs-login.
      })
      .finally(() => {
        if (activeKey === keyAtStart) restoreInFlight = null;
      });
    return restoreInFlight;
  }

  return {
    getAuthSnapshot,
    ensureRestored,
    startLogin,
    cancelLogin,
    markConnected(verifiedAt) {
      state = 'connected';
      reason = null;
      lastVerifiedAt = verifiedAt;
      onConnected();
    },
    markSessionExpired() {
      state = 'needs-login';
      reason = 'session-expired';
      clearAllContactsCaches();
      onSessionExpired();
    },
    markVerified(verifiedAt) {
      lastVerifiedAt = verifiedAt;
    },
    reset,
  };
}
