/**
 * `@heluo/forge-plugin-mail` DSH Host entry (Cordis plugin).
 *
 * Follows independent service injection (`ctx.inject(['iam'])`, `ctx.inject(['credentials'])`,
 * `ctx.inject(['policy'])`, `ctx.inject(['webServer'])`) with zero synchronous network calls
 * on startup (`AGENTS.md §4`, `CORP-DSH-DESIGN-040K §3`).
 */
import { join } from 'node:path';

import { computeAccountHash, isValidPrincipal, normalizeCanonicalEmail, validateEnterpriseConfig } from './config.mjs';
import { clearAllContactsCaches } from './domain/contacts-ranking.mjs';
import { createSendCoordinator, recoverOnStartup } from './domain/send-coordinator.mjs';
import { createReachabilityMonitor, probeWebmailReachability } from './reachability.mjs';
import { createMailApiHandler, MAIL_API_PREFIX } from './routes.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase, toIsoUtc } from './store/sqlite.mjs';
import { createCoremailIpcClient, createHostCoremailTransport } from './transport/host-coremail.mjs';
import { createKeepaliveRunner } from './transport/keepalive.mjs';
import { createUnavailableTransport } from './transport/port.mjs';
import { createMailSessionStore } from './transport/session-store.mjs';

export const name = 'forge-mail';
export const inject = [];

function pickService(ctx, serviceName) {
  if (!ctx) return null;
  if (typeof ctx.get === 'function') {
    try {
      const svc = ctx.get(serviceName);
      if (svc && typeof svc === 'object') return svc;
    } catch {
      // Service not registered yet.
    }
  }
  try {
    if (ctx[serviceName] && typeof ctx[serviceName] === 'object') return ctx[serviceName];
  } catch {
    // Strict injection proxy.
  }
  return null;
}

function createAuthStateController({ getMailConfig, getTransport, db, clock, onConnected = () => {}, onSessionExpired = () => {}, onReset }) {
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
    if (snapshot.state === 'connected' || snapshot.state === 'unavailable') {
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
          reason = 'account-mismatch';
        } else if (res?.code === 'AUTH_CANCELLED') {
          state = 'needs-login';
          reason = 'cancelled';
        } else if (res?.code === 'AUTH_TIMEOUT') {
          state = 'needs-login';
          reason = 'timeout';
        } else if (res?.code === 'AUTH_NETWORK_UNREACHABLE') {
          state = 'needs-login';
          reason = 'network';
        } else {
          state = 'needs-login';
          reason = 'network';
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

/**
 * Assemble the mail Host plugin. Supports optional test overrides (`dbPath`, `transport`, `clock`).
 */
export function apply(ctx, rawConfig = {}) {
  const clock = typeof rawConfig?.clock === 'function' ? rawConfig.clock : () => Date.now();
  const enterpriseBase = pickService(ctx, 'forgeEnterpriseBase');
  const profileContext = pickService(ctx, 'profileContext');
  const rawMailConfig = rawConfig?.mail ?? enterpriseBase?.mail ?? null;

  let mailConfig = null;
  if (rawMailConfig && typeof rawMailConfig === 'object') {
    const validated = validateEnterpriseConfig(rawMailConfig);
    if (!validated.issues) mailConfig = validated.value;
  }

  const dbPath = typeof rawConfig?.dbPath === 'string' && rawConfig.dbPath !== ''
    ? rawConfig.dbPath
    : (profileContext?.dir ? join(profileContext.dir, 'forge-mail.sqlite') : ':memory:');
  const db = openMailDatabase(dbPath);
  recoverOnStartup(db, { clock });

  let iamRef = pickService(ctx, 'iam');
  let credentialsRef = pickService(ctx, 'credentials');
  let policyRef = pickService(ctx, 'policy');
  let ipcClient = null;
  let activeTransport = rawConfig?.transport ?? null;
  let keepaliveRunner = null;
  let lastIdentityKey = null;

  const sessionStore = createMailSessionStore({ getCredentials: () => credentialsRef });

  if (!activeTransport && mailConfig && (rawConfig?.ipcClient || typeof process.send === 'function')) {
    ipcClient = rawConfig?.ipcClient ?? createCoremailIpcClient(process);
    activeTransport = createHostCoremailTransport({
      config: mailConfig,
      sessionStore,
      ipcClient,
      fetchImpl: rawConfig?.fetchImpl ?? globalThis.fetch,
      clock,
    });
  }
  if (!activeTransport) {
    activeTransport = createUnavailableTransport(mailConfig ? 'transport-unavailable' : 'config-missing');
  }

  const probeReachabilityImpl = typeof rawConfig?.probeReachability === 'function'
    ? rawConfig.probeReachability
    : (rawConfig?.transport
      ? async (url) => (url ? { reachable: true, reason: 'ok' } : { reachable: false, reason: 'config-missing' })
      : (url) => probeWebmailReachability(url, { fetchImpl: rawConfig?.fetchImpl ?? globalThis.fetch }));

  const reachabilityMonitor = createReachabilityMonitor({
    getWebmailUrl: () => mailConfig?.webmailUrl ?? null,
    probe: probeReachabilityImpl,
    clock,
  });

  const startKeepalive = () => {
    try {
      keepaliveRunner?.start();
    } catch {
      // Ignore keepalive start errors.
    }
  };

  const stopKeepalive = () => {
    try {
      keepaliveRunner?.stop();
    } catch {
      // Ignore stop error.
    }
  };

  const authController = createAuthStateController({
    getMailConfig: () => mailConfig,
    getTransport: () => activeTransport,
    db,
    clock,
    onConnected() {
      startKeepalive();
    },
    onSessionExpired() {
      stopKeepalive();
    },
    onReset() {
      lastIdentityKey = null;
      stopKeepalive();
      if (typeof activeTransport?.reset === 'function') {
        void activeTransport.reset();
      }
    },
  });

  function resolveLiveIamAccount() {
    const session = iamRef?.getSession?.();
    if (!session || session.status !== 'ready' || session.signedIn !== true) return null;
    if (typeof session.accessExpiresAt === 'number' && (!Number.isFinite(session.accessExpiresAt) || session.accessExpiresAt <= clock())) return null;
    if (!isValidPrincipal(session.principal)) return null;
    if (!mailConfig) return null;
    const profile = iamRef?.getIdentityProfile?.();
    const canonicalEmail = normalizeCanonicalEmail(profile?.email, mailConfig.emailDomain);
    if (!canonicalEmail) return null;
    const accountHash = computeAccountHash({
      issuer: session.principal.issuer,
      subject: session.principal.subject,
      canonicalEmail,
    });
    return {
      accountHash,
      accountId: `acc_${accountHash}`,
      canonicalEmail,
      identityKey: `${session.principal.issuer}:${session.principal.subject}:${canonicalEmail}`,
    };
  }

  if (typeof activeTransport?.ping === 'function' && typeof activeTransport?.renewSilent === 'function') {
    keepaliveRunner = createKeepaliveRunner({
      intervalSec: rawConfig?.keepaliveIntervalSec,
      ping: () => {
        const live = resolveLiveIamAccount();
        if (!live || (lastIdentityKey !== null && live.identityKey !== lastIdentityKey)) {
          return Promise.resolve({ status: 'api-rejected', code: 'SESSION_EXPIRED' });
        }
        return activeTransport.ping({ accountId: live.accountId, accountHash: live.accountHash });
      },
      isActive: () => Boolean(resolveLiveIamAccount()),
      onAlive: () => {
        authController.markVerified(toIsoUtc(clock()));
      },
      onApiRejected: async () => {
        const live = resolveLiveIamAccount();
        if (!live || !lastIdentityKey || live.identityKey !== lastIdentityKey) {
          return { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' };
        }
        return activeTransport.renewSilent(live.accountHash, live.canonicalEmail);
      },
      onSessionExpired: () => {
        authController.markSessionExpired();
      },
    });
  }

  const coordinator = createSendCoordinator({
    db,
    deliveryPort: () => activeTransport,
    getPolicy: () => policyRef,
    isIamActive: (accountId) => {
      if (!accountId) return false;
      const live = resolveLiveIamAccount();
      return Boolean(live && live.accountId === accountId);
    },
    clock,
  });

  // Independent service injections (never grouped together to avoid deadlocks).
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['iam'], (scope) => {
      iamRef = scope?.iam ?? pickService(scope, 'iam');
      return () => {
        if (iamRef === scope?.iam) {
          iamRef = null;
          authController.reset('initial');
        }
      };
    });
    ctx.inject(['credentials'], (scope) => {
      credentialsRef = scope?.credentials ?? pickService(scope, 'credentials');
      return () => {
        if (credentialsRef === scope?.credentials) {
          credentialsRef = null;
        }
      };
    });
    ctx.inject(['policy'], (scope) => {
      policyRef = scope?.policy ?? pickService(scope, 'policy');
      return () => {
        if (policyRef === scope?.policy) {
          policyRef = null;
        }
      };
    });
  }

  // Listen to IAM sign-out / principal change events when emitted by the Host.
  const eventUnsubscribers = [];
  if (typeof ctx?.on === 'function') {
    const u1 = ctx.on('iam/signed-out', () => {
      lastIdentityKey = null;
      authController.reset('initial');
    });
    const u2 = ctx.on('iam/session-changed', () => {
      const live = resolveLiveIamAccount();
      if (!live) {
        lastIdentityKey = null;
        authController.reset('initial');
        return;
      }
      if (lastIdentityKey !== null && live.identityKey !== lastIdentityKey) {
        authController.reset('initial');
        lastIdentityKey = live.identityKey;
      }
    });
    if (typeof u1 === 'function') eventUnsubscribers.push(u1);
    if (typeof u2 === 'function') eventUnsubscribers.push(u2);
  }

  // Connection admission follows the enterprise bundle contract when available.
  let connectionAdmit = null;
  const enterpriseBundle = pickService(ctx, 'connection');
  if (enterpriseBundle && typeof enterpriseBundle.admit === 'function') {
    connectionAdmit = (req) => enterpriseBundle.admit(req);
  }

  const handler = createMailApiHandler({
    db,
    getIam: () => iamRef,
    getPolicy: () => policyRef,
    getMailConfig: () => mailConfig,
    getTransport: () => activeTransport,
    reachabilityMonitor,
    authController,
    coordinator,
    connectionAdmit,
    onIdentitySeen(identity) {
      const key = identity.ok ? `${identity.issuer}:${identity.subject}:${identity.canonicalEmail}` : null;
      if (lastIdentityKey !== null && key !== lastIdentityKey) {
        authController.reset('initial');
      }
      lastIdentityKey = key;
    },
    clock,
  });

  let unregisterRoute = null;
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['webServer'], (scope) => {
      const server = scope?.webServer ?? pickService(scope, 'webServer');
      if (!server || typeof server.register !== 'function') return undefined;
      unregisterRoute = server.register({
        kind: 'prefix',
        path: MAIL_API_PREFIX,
        handler,
        description: '小原邮件 Stage 1 受控 API（/mail/v1）',
      });
      return typeof unregisterRoute === 'function' ? unregisterRoute : undefined;
    });
  }

  const teardown = () => {
    stopKeepalive();
    keepaliveRunner = null;
    reachabilityMonitor.reset();
    if (typeof activeTransport?.reset === 'function') {
      try {
        activeTransport.reset();
      } catch {
        // Ignore.
      }
    }
    for (const unsub of eventUnsubscribers.splice(0)) {
      try {
        unsub();
      } catch {
        // Ignore.
      }
    }
    if (ipcClient && typeof ipcClient.dispose === 'function') {
      try {
        ipcClient.dispose();
      } catch {
        // Ignore.
      }
      ipcClient = null;
    }
    clearAllContactsCaches();
    if (typeof unregisterRoute === 'function') {
      try {
        unregisterRoute();
      } catch {
        // Ignore.
      }
      unregisterRoute = null;
    }
    closeMailDatabase(db);
  };

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => teardown);
  }
  return { teardown, db, handler, coordinator, authController, setTransport(next) { activeTransport = next; } };
}
