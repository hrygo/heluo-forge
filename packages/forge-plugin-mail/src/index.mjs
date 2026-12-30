/**
 * `@heluo/forge-plugin-mail` DSH Host entry (Cordis plugin).
 *
 * Follows independent service injection (`ctx.inject(['iam'])`, `ctx.inject(['credentials'])`,
 * `ctx.inject(['policy'])`, `ctx.inject(['webServer'])`) with zero synchronous network calls
 * on startup (`AGENTS.md §4`, `CORP-DSH-DESIGN-040K §3`).
 */
import { join } from 'node:path';

import { bindConnectionAdmission } from '@heluo/forge-enterprise-bundle/connection-admission';

import { createAuthStateController } from './auth-controller.mjs';
import { validateEnterpriseConfig } from './config.mjs';
import { createAttachmentStore } from './domain/attachment-store.mjs';
import { createBodyPrefetcher } from './domain/body-prefetch.mjs';
import { clearAllContactsCaches } from './domain/contacts-ranking.mjs';
import { createSendCoordinator, recoverOnStartup } from './domain/send-coordinator.mjs';
import { resolveLiveIamAccount as resolveLiveIamAccountFromIdentity } from './identity.mjs';
import { createReachabilityMonitor, probeWebmailReachability } from './reachability.mjs';
import { createMailApiHandler, MAIL_API_PREFIX } from './routes.mjs';
import { registerMailSkill } from './skill.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase, toIsoUtc } from './store/sqlite.mjs';
import { buildMailTools } from './tools.mjs';
import { createCoremailIpcClient, createCoremailIpcFetch, createHostCoremailTransport } from './transport/host-coremail.mjs';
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
  let devopsWorkbenchRef = rawConfig?.devopsWorkbench ?? pickService(ctx, 'devopsWorkbench');
  let giteeAdapterRef = rawConfig?.giteeAdapter ?? pickService(ctx, 'giteeAdapter');
  let scheduleRef = rawConfig?.schedule ?? pickService(ctx, 'schedule');
  let ipcClient = null;
  let activeTransport = rawConfig?.transport ?? null;
  let keepaliveRunner = null;
  let lastIdentityKey = null;
  let lastLiveAccountId = null;

  const emitMailLog = (event) => {
    try {
      if (!event || typeof event !== 'object') return;
      const logger = pickService(ctx, 'logger') ?? ctx?.logger;
      if (!logger) return;
      const isFailure = (event.type === 'coremail.session-save' && event.ok === false)
        || (event.type === 'coremail.verify-owner' && (event.status !== 'alive' || event.mismatch === true))
        || (event.type === 'coremail.auth.state' && event.state !== 'connected')
        || event.type === 'attachment.store.error'
        || event.type === 'attachment.store.failed'
        || event.type === 'attachment.store.evict_rm_failed'
        || event.type === 'body.prefetch.error';
      const level = isFailure ? 'warn' : 'info';
      const detail = {};
      for (const [k, v] of Object.entries(event)) {
        if (k === 'type') continue;
        if (v === null || typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') {
          detail[k] = v;
        }
      }
      if (typeof logger[level] === 'function') {
        logger[level](`forge-mail: ${event.type} ${JSON.stringify(detail)}`);
      }
    } catch {
      // Diagnostics must never disrupt mail auth or transport.
    }
  };

  function resolveLiveIamAccount() {
    return resolveLiveIamAccountFromIdentity({ iam: iamRef, mailConfig, clock });
  }

  const isIamActiveForAccount = (accountId) => {
    if (!accountId) return false;
    const live = resolveLiveIamAccount();
    return Boolean(live && live.accountId === accountId);
  };

  let authController = null;
  let coordinator = null;

  const isConnectedForAccount = (accountId) => {
    if (!accountId) return false;
    const live = resolveLiveIamAccount();
    if (!live || live.accountId !== accountId) return false;
    if (!authController) return false;
    return authController.getAuthSnapshot(live)?.state === 'connected';
  };

  const attachmentStore = createAttachmentStore({
    db,
    getTransport: () => activeTransport,
    isIamActive: isIamActiveForAccount,
    isConnected: isConnectedForAccount,
    getConnectionSeq: () => authController?.getConnectionSeq?.() ?? null,
    onSessionExpired: (opts) => authController?.markSessionExpired?.(opts),
    onAccountMismatch: () => authController?.markAccountMismatch?.(),
    onEvent: emitMailLog,
    rootDir: rawConfig?.attachmentRootDir ?? null,
    dbPath,
    profileDir: profileContext?.dir ?? null,
    clock,
  });
  attachmentStore.recoverOnStartup();

  const bodyPrefetcher = createBodyPrefetcher({
    db,
    getTransport: () => activeTransport,
    getMailConfig: () => mailConfig,
    isIamActive: isIamActiveForAccount,
    isConnected: isConnectedForAccount,
    attachmentStore,
    getConnectionSeq: () => authController?.getConnectionSeq?.() ?? null,
    onSessionExpired: (opts) => authController?.markSessionExpired?.(opts),
    onAccountMismatch: () => authController?.markAccountMismatch?.(),
    onEvent: emitMailLog,
    clock,
  });

  const abortBackgroundTasks = () => {
    coordinator?.pauseAll?.();
    bodyPrefetcher.abortAll();
    attachmentStore.abortAllTasks();
  };

  const sessionStore = createMailSessionStore({ getCredentials: () => credentialsRef });

  const hasParentIpc = Boolean(rawConfig?.ipcClient || (typeof process.send === 'function' && process.connected !== false));
  if (mailConfig && hasParentIpc && !activeTransport) {
    ipcClient = rawConfig?.ipcClient ?? createCoremailIpcClient(process);
  }
  const effectiveFetchImpl = rawConfig?.fetchImpl
    ?? (ipcClient && typeof ipcClient.httpRequest === 'function' ? createCoremailIpcFetch(ipcClient) : globalThis.fetch);

  if (!activeTransport && mailConfig && ipcClient) {
    activeTransport = createHostCoremailTransport({
      config: mailConfig,
      sessionStore,
      ipcClient,
      fetchImpl: effectiveFetchImpl,
      onEvent: emitMailLog,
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
      : (url) => probeWebmailReachability(url, { fetchImpl: effectiveFetchImpl }));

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

  authController = createAuthStateController({
    getMailConfig: () => mailConfig,
    getTransport: () => activeTransport,
    db,
    clock,
    onEvent: emitMailLog,
    onConnected() {
      const live = resolveLiveIamAccount();
      if (live) {
        lastIdentityKey = live.identityKey;
        lastLiveAccountId = live.accountId;
      }
      startKeepalive();
    },
    onAuthorizing() {
      stopKeepalive();
      abortBackgroundTasks();
    },
    onSessionExpired() {
      stopKeepalive();
      abortBackgroundTasks();
      if (typeof activeTransport?.clearMemorySession === 'function') {
        activeTransport.clearMemorySession();
      }
    },
    onAccountMismatch() {
      stopKeepalive();
      abortBackgroundTasks();
      const targetAccountId = resolveLiveIamAccount()?.accountId ?? lastLiveAccountId;
      if (targetAccountId) attachmentStore.purgeAccountFiles(targetAccountId);
    },
    onReset() {
      abortBackgroundTasks();
      lastIdentityKey = null;
      lastLiveAccountId = null;
      stopKeepalive();
      if (typeof activeTransport?.reset === 'function') {
        void activeTransport.reset();
      }
    },
  });

  if (typeof activeTransport?.ping === 'function' && typeof activeTransport?.renewSilent === 'function') {
    let keepaliveConnectionSeq = null;
    keepaliveRunner = createKeepaliveRunner({
      intervalSec: rawConfig?.keepaliveIntervalSec,
      ping: () => {
        keepaliveConnectionSeq = typeof authController.getConnectionSeq === 'function'
          ? authController.getConnectionSeq()
          : null;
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
      onAccountMismatch: () => {
        authController.markAccountMismatch();
      },
      onSessionExpired: () => {
        authController.markSessionExpired(
          Number.isInteger(keepaliveConnectionSeq) ? { expectedConnectionSeq: keepaliveConnectionSeq } : undefined,
        );
      },
    });
  }

  coordinator = createSendCoordinator({
    db,
    deliveryPort: () => activeTransport,
    getPolicy: () => policyRef,
    isIamActive: (accountId) => {
      if (!accountId) return false;
      const live = resolveLiveIamAccount();
      return Boolean(live && live.accountId === accountId);
    },
    isMailConnected: isConnectedForAccount,
    clock,
  });

  // Independent service injections (never grouped together to avoid deadlocks).
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['iam'], (scope) => {
      iamRef = scope?.iam ?? pickService(scope, 'iam');
      const live = resolveLiveIamAccount();
      if (live) {
        lastIdentityKey = live.identityKey;
        lastLiveAccountId = live.accountId;
      }
      return () => {
        if (iamRef === scope?.iam) {
          iamRef = null;
          abortBackgroundTasks();
          authController.reset('initial');
        }
      };
    });
    ctx.inject(['credentials'], (scope) => {
      credentialsRef = scope?.credentials ?? pickService(scope, 'credentials');
      authController.retryRestore();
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
    ctx.inject(['devopsWorkbench'], (scope) => {
      const svc = scope?.devopsWorkbench ?? pickService(scope, 'devopsWorkbench');
      if (svc) devopsWorkbenchRef = svc;
      return () => {
        if (devopsWorkbenchRef === svc && !rawConfig?.devopsWorkbench) {
          devopsWorkbenchRef = null;
        }
      };
    });
    ctx.inject(['giteeAdapter'], (scope) => {
      const svc = scope?.giteeAdapter ?? pickService(scope, 'giteeAdapter');
      if (svc) giteeAdapterRef = svc;
      return () => {
        if (giteeAdapterRef === svc && !rawConfig?.giteeAdapter) {
          giteeAdapterRef = null;
        }
      };
    });
    ctx.inject(['schedule'], (scope) => {
      const svc = scope?.schedule ?? pickService(scope, 'schedule');
      if (svc) scheduleRef = svc;
      return () => {
        if (scheduleRef === svc && !rawConfig?.schedule) {
          scheduleRef = null;
        }
      };
    });
  }

  // Listen to IAM sign-out / principal change events when emitted by the Host.
  const eventUnsubscribers = [];
  if (typeof ctx?.on === 'function') {
    const u1 = ctx.on('iam/signed-out', () => {
      lastIdentityKey = null;
      lastLiveAccountId = null;
      abortBackgroundTasks();
      authController.reset('initial');
    });
    const u2 = ctx.on('iam/session-changed', () => {
      const live = resolveLiveIamAccount();
      if (!live) {
        lastIdentityKey = null;
        lastLiveAccountId = null;
        abortBackgroundTasks();
        authController.reset('initial');
        return;
      }
      const changed = (lastIdentityKey !== null && live.identityKey !== lastIdentityKey)
        || (lastLiveAccountId !== null && live.accountId !== lastLiveAccountId);
      if (changed) {
        abortBackgroundTasks();
        authController.reset('initial');
      } else {
        attachmentStore.abortOtherAccountTasks(live.accountId);
      }
      lastIdentityKey = live.identityKey;
      lastLiveAccountId = live.accountId;
    });
    if (typeof u1 === 'function') eventUnsubscribers.push(u1);
    if (typeof u2 === 'function') eventUnsubscribers.push(u2);
  }

  // connection.admit is the single admission seam. Declaring connection.authentication
  // beside connection is part of the contract: the strict Cordis proxy rejects the
  // nested service read inside admit otherwise.
  const connectionAdmission = bindConnectionAdmission(ctx);

  const resolveLegacyConflict = () => {
    if (typeof rawConfig?.detectLegacyConflict === 'function') {
      return rawConfig.detectLegacyConflict();
    }
    const svc = pickService(ctx, 'zymail');
    if (!svc) return { detected: false, pluginId: null };
    const pluginId = typeof svc.pluginId === 'string' && svc.pluginId.trim() !== ''
      ? svc.pluginId.trim()
      : 'dsh-mail';
    return { detected: true, pluginId };
  };

  const handler = createMailApiHandler({
    db,
    getIam: () => iamRef,
    getPolicy: () => policyRef,
    getDevopsWorkbench: () => devopsWorkbenchRef,
    getGiteeAdapter: () => giteeAdapterRef,
    getSchedule: () => scheduleRef,
    getMailConfig: () => mailConfig,
    getTransport: () => activeTransport,
    attachmentStore,
    bodyPrefetcher,
    reachabilityMonitor,
    authController,
    coordinator,
    getConnection: connectionAdmission.getConnection,
    detectLegacyConflict: resolveLegacyConflict,
    onIdentitySeen(identity) {
      const key = identity.ok ? `${identity.issuer}:${identity.subject}:${identity.canonicalEmail}` : null;
      if (lastIdentityKey !== null && key !== lastIdentityKey) {
        abortBackgroundTasks();
        authController.reset('initial');
      }
      lastIdentityKey = key;
      lastLiveAccountId = identity.ok ? identity.accountId : null;
    },
    clock,
  });

  const mailTools = buildMailTools({
    db,
    authController,
    resolveIdentity: resolveLiveIamAccount,
    getPolicy: () => policyRef,
    getDevopsWorkbench: () => devopsWorkbenchRef,
    getGiteeAdapter: () => giteeAdapterRef,
    getSchedule: () => scheduleRef,
    getMailConfig: () => mailConfig,
    getTransport: () => activeTransport,
    ensureBinding: (identity) => {
      ensureAccountBinding(db, {
        accountId: identity.accountId,
        employeeScope: identity.employeeScope,
        mailboxEmail: identity.canonicalEmail,
        nowIso: toIsoUtc(clock()),
      });
      return identity.accountId;
    },
    clock,
  });

  const disposeToolHandles = [];
  const mountTools = (toolsSvc) => {
    if (!toolsSvc || typeof toolsSvc.register !== 'function') return () => {};
    if (!mailConfig || resolveLegacyConflict().detected) return () => {};
    const disposers = [];
    for (const def of mailTools) {
      try {
        const d = toolsSvc.register(def);
        if (typeof d === 'function') disposers.push(d);
      } catch {
        // One tool failing registration must not break the mailbox plugin.
      }
    }
    const disposeAll = () => {
      for (const d of disposers.splice(0).reverse()) {
        try { d(); } catch { /* ignore */ }
      }
    };
    disposeToolHandles.push(disposeAll);
    return disposeAll;
  };

  const mountSkill = (skillsSvc) => {
    if (!mailConfig || resolveLegacyConflict().detected) return () => {};
    try {
      const handle = registerMailSkill(skillsSvc);
      disposeToolHandles.push(handle.dispose);
      return handle.dispose;
    } catch {
      return () => {};
    }
  };

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['tools'], (scope) => mountTools(scope?.tools ?? pickService(scope, 'tools')));
    ctx.inject(['skills'], (scope) => mountSkill(scope?.skills ?? pickService(scope, 'skills')));
  }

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
    for (const disposeFn of disposeToolHandles.splice(0).reverse()) {
      try {
        disposeFn();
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
    bodyPrefetcher.dispose();
    attachmentStore.dispose();
    coordinator.dispose?.();
    // Teardown stays synchronous for direct callers/tests; ignore async dispose rejections during host shutdown.
    void connectionAdmission.dispose().catch(() => {});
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
  return { teardown, db, handler, coordinator, authController, attachmentStore, bodyPrefetcher, setTransport(next) { activeTransport = next; } };
}
