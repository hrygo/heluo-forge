/**
 * Mail authentication state machine (`needs-login` / `authorizing` / `connected` / `unavailable`).
 * Extracted from `index.mjs` for single responsibility and isolated testability.
 */
import { clearAllContactsCaches } from './domain/contacts-ranking.mjs';
import { ensureAccountBinding, purgeAccountData, toIsoUtc } from './store/sqlite.mjs';

const AUTH_ERROR_REASON = Object.freeze({
  AUTH_ACCOUNT_MISMATCH: 'account-mismatch',
  AUTH_CANCELLED: 'cancelled',
  AUTH_TIMEOUT: 'timeout',
  AUTH_NETWORK_UNREACHABLE: 'network',
  AUTH_UNAVAILABLE: 'transport-unavailable',
  AUTH_ORIGIN_MISMATCH: 'transport-unavailable',
  AUTH_INVALID_REQUEST: 'transport-unavailable',
});

export function createAuthStateController({
  getMailConfig,
  getTransport,
  db,
  clock,
  onConnected = () => {},
  onAuthorizing = () => {},
  onSessionExpired = () => {},
  onAccountMismatch = () => {},
  onEvent = () => {},
  onReset,
}) {
  let activeKey = null; // `${issuer}:${subject}:${canonicalEmail}`
  let state = 'needs-login';
  let reason = 'initial';
  let lastVerifiedAt = null;
  let revalidatingFromConnected = false;
  let mismatchBlocked = false;
  let authAttemptSeq = 0;
  let connectionSeq = 0;
  let inFlightPromise = null;
  let restoreInFlight = null;
  let disconnectInFlight = null;
  let restoredAttemptedForKey = null;

  function reset(nextReason = 'initial') {
    activeKey = null;
    state = 'needs-login';
    reason = nextReason;
    lastVerifiedAt = null;
    revalidatingFromConnected = false;
    mismatchBlocked = false;
    authAttemptSeq += 1;
    connectionSeq += 1;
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

  async function startLogin(identity, { revalidate = false } = {}) {
    if (disconnectInFlight) {
      try {
        await disconnectInFlight;
      } catch {
        // Proceed after prior disconnect teardown settles.
      }
    }
    syncPrincipal(identity);
    const snapshot = getAuthSnapshot(identity);
    const canRetryMismatch = snapshot.state === 'unavailable' && snapshot.reason === 'account-mismatch';
    const isRevalidating = snapshot.state === 'connected' && revalidate === true;
    if ((snapshot.state === 'connected' && !isRevalidating) || (snapshot.state === 'unavailable' && !canRetryMismatch)) {
      return snapshot;
    }
    if (inFlightPromise) {
      return { state: 'authorizing', email: identity.canonicalEmail, lastVerifiedAt };
    }
    const transport = getTransport();
    if (typeof transport?.startInteractiveAuth !== 'function') {
      return { state: 'unavailable', email: identity.canonicalEmail, reason: 'transport-unavailable', lastVerifiedAt: null };
    }

    revalidatingFromConnected = isRevalidating;
    state = 'authorizing';
    reason = null;
    onAuthorizing();

    const keyAtStart = activeKey;
    const attemptId = ++authAttemptSeq;
    inFlightPromise = Promise.resolve()
      .then(() => transport.startInteractiveAuth({
        accountHash: identity.accountHash,
        canonicalEmail: identity.canonicalEmail,
      }))
      .then((res) => {
        if (activeKey !== keyAtStart || attemptId !== authAttemptSeq) return;
        if (res?.ok) {
          revalidatingFromConnected = false;
          mismatchBlocked = false;
          state = 'connected';
          reason = null;
          connectionSeq += 1;
          lastVerifiedAt = res.verifiedAt ?? toIsoUtc(clock());
          ensureAccountBinding(db, {
            accountId: identity.accountId,
            employeeScope: identity.employeeScope,
            mailboxEmail: identity.canonicalEmail,
            nowIso: lastVerifiedAt,
          });
          onConnected();
          onEvent({ type: 'coremail.auth.state', state, reason, code: null });
        } else if (res?.code === 'AUTH_ACCOUNT_MISMATCH') {
          revalidatingFromConnected = false;
          mismatchBlocked = true;
          state = 'unavailable';
          reason = AUTH_ERROR_REASON.AUTH_ACCOUNT_MISMATCH;
          onSessionExpired();
          onAccountMismatch();
          onEvent({ type: 'coremail.auth.state', state, reason, code: res.code });
        } else if (res?.code === 'AUTH_CANCELLED' && revalidatingFromConnected) {
          revalidatingFromConnected = false;
          mismatchBlocked = false;
          state = 'connected';
          reason = null;
          onConnected();
          onEvent({ type: 'coremail.auth.state', state, reason, code: res.code });
        } else {
          revalidatingFromConnected = false;
          if (mismatchBlocked) {
            state = 'unavailable';
            reason = AUTH_ERROR_REASON.AUTH_ACCOUNT_MISMATCH;
          } else {
            state = 'needs-login';
            reason = AUTH_ERROR_REASON[res?.code] ?? 'transport-unavailable';
          }
          onEvent({ type: 'coremail.auth.state', state, reason, code: res?.code ?? null });
        }
      })
      .catch(() => {
        if (activeKey !== keyAtStart || attemptId !== authAttemptSeq) return;
        revalidatingFromConnected = false;
        if (mismatchBlocked) {
          state = 'unavailable';
          reason = AUTH_ERROR_REASON.AUTH_ACCOUNT_MISMATCH;
        } else {
          state = 'needs-login';
          reason = 'transport-unavailable';
        }
        onEvent({ type: 'coremail.auth.state', state, reason, code: 'AUTH_UNAVAILABLE' });
      })
      .finally(() => {
        if (activeKey === keyAtStart && attemptId === authAttemptSeq) inFlightPromise = null;
      });

    return { state: 'authorizing', email: identity.canonicalEmail, lastVerifiedAt };
  }

  async function cancelLogin(identity) {
    syncPrincipal(identity);
    const transport = getTransport();
    if (state === 'authorizing') {
      authAttemptSeq += 1;
      if (revalidatingFromConnected) {
        revalidatingFromConnected = false;
        mismatchBlocked = false;
        state = 'connected';
        reason = null;
        onConnected();
      } else if (mismatchBlocked) {
        state = 'unavailable';
        reason = AUTH_ERROR_REASON.AUTH_ACCOUNT_MISMATCH;
      } else {
        state = 'needs-login';
        reason = 'cancelled';
      }
      inFlightPromise = null;
      onEvent({ type: 'coremail.auth.state', state, reason, code: 'AUTH_CANCELLED' });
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
    const attemptSeqAtStart = authAttemptSeq;
    const connSeqAtStart = connectionSeq;
    restoredAttemptedForKey = keyAtStart;
    restoreInFlight = Promise.resolve()
      .then(() => transport.restoreSession(identity.accountHash))
      .then((loaded) => {
        if (activeKey !== keyAtStart || attemptSeqAtStart !== authAttemptSeq || connSeqAtStart !== connectionSeq) return;
        if (loaded?.status === 'unavailable') {
          if (restoredAttemptedForKey === keyAtStart) {
            restoredAttemptedForKey = null;
          }
          return;
        }
        if (loaded?.status === 'ok' && loaded.session) {
          state = 'connected';
          reason = null;
          connectionSeq += 1;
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
        // Fail closed into needs-login; explicit recovery uses retryRestore().
      })
      .finally(() => {
        if (activeKey === keyAtStart && attemptSeqAtStart === authAttemptSeq) restoreInFlight = null;
      });
    return restoreInFlight;
  }

  async function disconnect(identity) {
    if (!identity?.ok) {
      return { ok: false, disconnected: false, auth: getAuthSnapshot(identity) };
    }
    syncPrincipal(identity);
    revalidatingFromConnected = false;
    mismatchBlocked = false;
    authAttemptSeq += 1;
    connectionSeq += 1;
    inFlightPromise = null;
    restoreInFlight = null;
    restoredAttemptedForKey = activeKey;
    state = 'needs-login';
    reason = 'initial';
    lastVerifiedAt = null;
    clearAllContactsCaches();
    // Stop keepalive and abort background prefetcher/coordinator before clearing/purging local data.
    try {
      onSessionExpired();
    } catch {
      // Best-effort stop.
    }
    const transport = getTransport();
    let purged = {};
    const runTeardown = async () => {
      if (typeof transport?.disconnect === 'function') {
        try {
          await transport.disconnect({ accountHash: identity.accountHash });
        } catch {
          // Best-effort transport disconnect.
        }
      } else {
        if (typeof transport?.abortAuth === 'function') {
          try {
            await transport.abortAuth({ accountHash: identity.accountHash });
          } catch {
            // Best-effort abort.
          }
        }
        if (typeof transport?.clearSession === 'function') {
          try {
            await transport.clearSession(identity.accountHash);
          } catch {
            // Best-effort remote/keychain clear.
          }
        }
        if (typeof transport?.clearMemorySession === 'function') {
          try {
            transport.clearMemorySession();
          } catch {
            // Best-effort memory clear.
          }
        } else if (typeof transport?.reset === 'function') {
          try {
            transport.reset();
          } catch {
            // Best-effort transport reset.
          }
        }
      }
      if (identity.accountId && typeof db?.exec === 'function') {
        purged = purgeAccountData(db, identity.accountId, { deleteAudit: false });
      }
      reset('initial');
      onEvent({ type: 'coremail.auth.state', state: 'needs-login', reason: 'initial', code: 'AUTH_DISCONNECTED' });
    };
    const p = runTeardown();
    disconnectInFlight = p;
    try {
      await p;
    } finally {
      if (disconnectInFlight === p) disconnectInFlight = null;
    }
    return {
      ok: true,
      disconnected: true,
      purged,
      auth: getAuthSnapshot(identity),
    };
  }

  return {
    getAuthSnapshot,
    getConnectionSeq() {
      return connectionSeq;
    },
    isMismatchBlocked() {
      return mismatchBlocked;
    },
    ensureRestored,
    startLogin,
    cancelLogin,
    disconnect,
    markConnected(verifiedAt) {
      revalidatingFromConnected = false;
      mismatchBlocked = false;
      state = 'connected';
      reason = null;
      connectionSeq += 1;
      lastVerifiedAt = verifiedAt;
      onConnected();
    },
    markSessionExpired({ expectedConnectionSeq } = {}) {
      if (state === 'authorizing') {
        revalidatingFromConnected = false;
        return;
      }
      if (Number.isInteger(expectedConnectionSeq) && expectedConnectionSeq !== connectionSeq) {
        return;
      }
      revalidatingFromConnected = false;
      state = 'needs-login';
      reason = 'session-expired';
      connectionSeq += 1;
      clearAllContactsCaches();
      onSessionExpired();
      onEvent({ type: 'coremail.auth.state', state, reason, code: 'SESSION_EXPIRED' });
    },
    markAccountMismatch() {
      revalidatingFromConnected = false;
      mismatchBlocked = true;
      authAttemptSeq += 1;
      connectionSeq += 1;
      inFlightPromise = null;
      state = 'unavailable';
      reason = AUTH_ERROR_REASON.AUTH_ACCOUNT_MISMATCH;
      clearAllContactsCaches();
      onSessionExpired();
      onAccountMismatch();
      onEvent({ type: 'coremail.auth.state', state, reason, code: 'AUTH_ACCOUNT_MISMATCH' });
    },
    markVerified(verifiedAt) {
      lastVerifiedAt = verifiedAt;
    },
    retryRestore() {
      if (state === 'needs-login' && reason === 'initial') {
        restoredAttemptedForKey = null;
      }
    },
    reset,
  };
}
