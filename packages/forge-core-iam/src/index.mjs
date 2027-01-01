import { bindAuxiliaryModelPreferences } from './auxiliary-model.mjs';
import { createManagedModelRuntime } from './managed-models.mjs';
import { createModelFailureLogger } from './model-failure-log.mjs';
import { createSessionRenewalLogger, renewalErrorFields } from './session-renewal-log.mjs';
import { createCallbackManager } from './callback-listener.mjs';
import { Config, validateConfig } from './config.mjs';
import { IamError } from './errors.mjs';
import { checkExclusive, detectEnvBypass, formatEnvBypassWarning } from './exclusive.mjs';
import { readProfileIamConfig } from './enterprise-config-file.mjs';
import { bindConnectionAdmission } from '@heluo/forge-core-policy/connection-admission';
import { mountDesktopChannel } from './desktop-channel.mjs';
import { createIamRoutes } from './routes.mjs';
import { createIamService } from './service.mjs';

export const name = 'forge-iam';

// `profileContext` is where the plugin finds its profile's directory, for the
// unified enterprise configuration file its row may name as the carrier of its
// configuration (./enterprise-config-file.mjs). The host provides it before any
// plugin loads; the enterprise base and its management row inject it the same
// way. The service still loads without credentials or webServer: those
// capabilities are checked when sign-in/callback actually needs them, so a
// misconfigured profile fails closed instead of staying pending forever.
export const inject = ['profileContext'];

export { Config, IamError, createIamService };

/** The directory of the profile the plugin runs in, or undefined where the host names none. */
function profileDirOf(ctx) {
  try {
    // Injected first, as Cordis requires; the lookup stays for plain embeddings.
    const profile = ctx.profileContext ?? (typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined);
    return typeof profile?.dir === 'string' ? profile.dir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The configuration the row spells out. The Host validates the row with the plugin's
 * schema and hands `apply` the normalized value, every default filled in: merged over
 * the file, that value would let the defaults win. The row as the patch layers wrote it
 * is the fiber's raw configuration. A plain embedding has no fiber and passes the row.
 */
function rowConfigOf(ctx, rawConfig) {
  try {
    const raw = ctx.fiber?.rawConfig;
    if (raw !== null && typeof raw === 'object') return raw;
  } catch { /* No fiber here: the argument is the row. */ }
  return rawConfig;
}

/**
 * The configuration the validator sees. A row that names the unified enterprise
 * configuration file as its carrier makes that file required (./enterprise-config-file.mjs);
 * any other row — the public edition, a package whose values a maker wrote
 * into the row — is validated as it was handed over.
 *
 * @returns {{ config: unknown } | { issues: Array<{ message: string, path: string[] }> }}
 */
function enterpriseConfig(ctx, rawConfig) {
  const row = rowConfigOf(ctx, rawConfig);
  if (row === null || typeof row !== 'object' || row.configFrom !== 'unified-file') return { config: rawConfig };
  return readProfileIamConfig(profileDirOf(ctx), row);
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {unknown} rawConfig
 * @param {{ env?: Record<string, string | undefined>, ipc?: object }} [runtime] test seam; the
 *   Host passes exactly two arguments, so `env` defaults to `process.env` and
 *   `ipc` to `process`, whose channel to the shell is there under the desktop shell
 */
export function apply(ctx, rawConfig = {}, { env = process.env, ipc = process } = {}) {
  const resolved = enterpriseConfig(ctx, rawConfig);
  const result = 'issues' in resolved ? resolved : validateConfig(resolved.config);
  if ('issues' in result) {
    // The Host reports a failed activation by the error's message alone — on the console, and
    // without the stack in the diagnostics the Web UI shows; it prints no plugin log record
    // while it starts (verified on the locked DSH). The issues name the fields and a fixed
    // reason each, never a value, so they are what the message carries.
    const reasons = result.issues.map(({ path, message }) => `${path.join('.') || 'config'}: ${message}`).join('; ');
    throw new IamError('IAM_CONFIG_INVALID', `IAM configuration is invalid: ${reasons}`, {
      issues: result.issues,
    });
  }

  if (typeof ctx?.provide !== 'function') {
    throw new IamError('IAM_HOST_UNAVAILABLE', 'ctx.provide is required to register ctx.iam');
  }
  if (typeof ctx?.effect !== 'function') {
    throw new IamError('IAM_HOST_UNAVAILABLE', 'ctx.effect is required to own the IAM lifecycle');
  }

  // Cordis refuses to read a service the plugin did not inject ("cannot get
  // property ... without inject"), and ctx.get() is not an escape hatch. Every
  // lazy dependency is therefore bound through dynamic injection: the callback
  // runs when the service appears and its disposer clears the binding when the
  // service goes away, so a replaced provider can never satisfy the gate.
  const current = { credentials: undefined, atomicStore: undefined };
  const confidential = result.value.authMode === 'confidential';
  let clientSecretBinding;
  const logRenewal = createSessionRenewalLogger({
    warn: () => ctx.logger?.warn?.('forge-iam: session renewal diagnostic could not be written'),
  });
  const logBindingChange = (reason) => logRenewal('binding-changed', {
    reason, credentialsBound: Boolean(current.credentials), atomicStoreBound: Boolean(current.atomicStore),
  });
  const hasDynamicInjection = typeof ctx.inject === 'function';
  // Cordis throws for a mounted service read without injection, while plain
  // embeddings (tests, CLI hosts) expose services as properties or through
  // ctx.get. Injection is the primary binding for the two services the sign-in
  // gate depends on; the legacy reads stay as the embedding fallback and never
  // satisfy the gate on their own.
  const getContextService = (name) => {
    try {
      return ctx?.[name] ?? (typeof ctx?.get === 'function' ? ctx.get(name) : undefined);
    } catch {
      return undefined;
    }
  };
  const readCredentials = () => current.credentials ?? getContextService('credentials');
  const readAtomicStore = () => current.atomicStore ?? getContextService('iam-atomic-store');

  // The atomic-store verdict and the joint adapter come from a separate host
  // service owned by the credentials plugin, not from the provider's own
  // fields. A plain ctx.credentials impostor cannot satisfy the gate unless it
  // also mounts that service, and both disappear together on unload.
  const trustedJointStore = () => readAtomicStore();
  const verifyAtomicStore = (instance) => {
    try {
      const trust = trustedJointStore();
      const bound = () => !hasDynamicInjection
        || (current.credentials === instance && current.atomicStore === trust);
      return trust !== undefined && bound() && trust.verify(instance) === true && bound();
    } catch {
      return false;
    }
  };
  const getAtomicStoreBinding = (instance) => {
    if (!hasDynamicInjection) return trustedJointStore() ?? null;
    // The scope owner changes even if Cordis reinjects the same trust object.
    return current.credentials === instance && current.atomicStore ? atomicStoreOwner ?? null : null;
  };
  const getGatewayAtomicStore = (instance) => {
    const trust = trustedJointStore();
    if (trust === undefined || !verifyAtomicStore(instance) || trustedJointStore() !== trust) {
      throw new IamError('IAM_GATEWAY_ATOMIC_UNVERIFIED', 'no trusted joint store is bound to this credentials instance');
    }
    return trust.adapter();
  };
  const verifyGatewayAtomicStore = (instance, adapter) => {
    try {
      const trust = trustedJointStore();
      return trust !== undefined && verifyAtomicStore(instance)
        && trustedJointStore() === trust && adapter === trust.adapter();
    } catch {
      return false;
    }
  };
  const hasTrustedBinding = () => {
    const credentials = current.credentials;
    const atomicStore = current.atomicStore;
    return Boolean(credentials && atomicStore && verifyAtomicStore(credentials)
      && current.credentials === credentials && current.atomicStore === atomicStore);
  };
  const verifyClientSecretSource = (instance, source, scope) => {
    const binding = clientSecretBinding;
    if (!binding || binding.source !== source || current.credentials !== instance
      || scope.clientId !== result.value.clientId || scope.ref !== result.value.clientSecretRef
      || scope.method !== result.value.clientAuthMethod) return false;
    const trusted = binding.port.verify(instance);
    if (trusted && typeof trusted.then === 'function') Promise.resolve(trusted).catch(() => {});
    return trusted === true && clientSecretBinding === binding && current.credentials === instance;
  };

  // The disabled rows cover Host services; an environment key is a second
  // bypass that no service lookup can see. Enterprise compositions warn once at
  // load with variable names only, and blocking stays a separate decision.
  const exclusive = checkExclusive(ctx, result.value, {
    onUnreadable: (name) => {
      // Without the name, the only trace of a throwing lookup is the fail-closed
      // "unavailable" result, which reads like "no service was mounted".
      try { ctx.logger?.debug?.(`forge-iam: exclusive lookup failed for ${name}`); } catch { /* optional diagnostic */ }
    },
    onMounted: (mounted) => {
      try { ctx.logger?.warn?.(`forge-iam: official service still mounted: ${mounted}`); } catch { /* optional diagnostic */ }
    },
  });

  const envBypass = detectEnvBypass(env);
  if (envBypass.length > 0 && result.value.requireExclusive !== false) {
    try { ctx.logger?.warn?.(formatEnvBypassWarning(envBypass)); } catch { /* optional diagnostic */ }
  }

  let currentWebServer;
  let connectionAdmission;
  let modelServices;
  let managedRuntime;
  // The desktop shell is the only login presentation. Whether this Host runs in it
  // decides one thing: under the shell the base owns the channel to it, a plugin asks
  // `ctx.iam.openTrusted`, and nothing is sent unless the employee's own session is
  // confirmed by the service first; anywhere else every ask is refused.
  const desktopChannel = mountDesktopChannel(ctx, { desktop: env.HELUO_IAM_DESKTOP === '1', ipc, getPrincipal: () => service.getPrincipal() });
  const service = createIamService(result.value, {
    openTrusted: desktopChannel.openTrusted,
    exclusive,
    recheckExclusive: () => checkExclusive(ctx, result.value),
    getCredentials: () => readCredentials(),
    ...(confidential && hasDynamicInjection ? {
      getClientSecretSource: () => clientSecretBinding?.source,
      verifyClientSecretSource,
    } : {}),
    verifyAtomicStore,
    getAtomicStoreBinding,
    getGatewayAtomicStore,
    verifyGatewayAtomicStore,
    logRenewal,
    logGatewayStage: (stage, elapsedMs) => {
      // Only fixed stage names and monotonic elapsed time cross this boundary.
      try { return ctx.logger?.debug?.(`forge-iam: gateway-save ${stage} ${elapsedMs}ms`); } catch { /* optional diagnostic */ }
    },
    getManagedModelRuntime: () => managedRuntime,
    getModelSelectionServices: () => {
      try {
        const currentLlm = getContextService('llm');
        const currentAdm = getContextService('agentDefaultModel');
        return modelServices && currentLlm === modelServices.llm
          && currentAdm === modelServices.agentDefaultModel ? modelServices : undefined;
      } catch { return undefined; }
    },
    getOrigin: () => currentWebServer?.getOrigin?.(),
    openCallback: (owner) => callbackManager?.ensure(owner),
    closeCallback: (owner, responseDone) => callbackManager?.release(owner, responseDone),
    getCallbackOrigin: () => callbackManager?.origin,
  });

  // With callbackPort set the plugin owns the callback: a loopback listener that
  // exists only while an attempt is open. The host port may change between
  // launches and its origin is never used for the redirect.
  let callbackManager;
  if (typeof result.value.callbackPort === 'number') {
    const loopbackRoutes = createIamRoutes(service, {
      callbackPath: result.value.redirectPath,
      getOrigin: () => callbackManager?.origin,
    });
    callbackManager = createCallbackManager({
      port: result.value.callbackPort,
      address: result.value.callbackAddress,
      path: result.value.redirectPath,
      handler: loopbackRoutes,
      responseTimeoutMs: result.value.httpTimeoutMs,
    });
  }

  // Cordis runs a normal function plugin with `new`, so a returned cleanup is
  // not collected as an effect (only `Service.init` is). Register teardown as
  // an explicit effect: unload must dispose the service, stop the injected
  // webServer fiber and unprovide ctx.iam even though apply is a plain
  // function.
  let tornDown = false;
  const teardown = async () => {
    if (tornDown) return;
    tornDown = true;
    // Dispose first: a sign-in waiting on the callback bind must observe the
    // service as gone, not receive a URL for a listener that is about to close.
    await service.dispose();
    logRenewal('host-stop');
    await callbackManager?.close();
    currentWebServer = undefined;
    await connectionAdmission?.dispose();
    connectionAdmission = undefined;
    modelServices = undefined;
    agentDefaultModelService = undefined;
    if (typeof offAuxiliaryModel === 'function') offAuxiliaryModel();
    else offAuxiliaryModel?.dispose?.();
    if (typeof offAgentDefaultModel === 'function') offAgentDefaultModel();
    else offAgentDefaultModel?.dispose?.();
    if (typeof offManagedModels === 'function') await offManagedModels();
    else await offManagedModels?.dispose?.();
    if (typeof offModelServices === 'function') offModelServices();
    else await offModelServices?.dispose?.();
    if (typeof offWebServer === 'function') offWebServer();
    else await offWebServer?.dispose?.();
    if (typeof offAtomicStore === 'function') offAtomicStore();
    else await offAtomicStore?.dispose?.();
    clientSecretBinding = undefined;
    if (typeof offClientSecret === 'function') offClientSecret();
    else await offClientSecret?.dispose?.();
    if (typeof offAttachments === 'function') offAttachments();
    else await offAttachments?.dispose?.();
    if (typeof offCredentials === 'function') offCredentials();
    else await offCredentials?.dispose?.();
    disposeProvide?.();
    disposeBrokerProvide?.();
  };

  let disposeProvide;
  let disposeBrokerProvide;
  let offWebServer;
  let offCredentials;
  let offAtomicStore;
  let offClientSecret;
  let offAttachments;
  let offModelServices;
  let offManagedModels;
  let offAgentDefaultModel;
  let offAuxiliaryModel;
  let agentDefaultModelService;
  let credentialsOwner;
  let atomicStoreOwner;
  let attachmentsOwner;
  let attachmentsService;
  let hydratedBinding;
  const prepareBridge = () => {
    if (!tornDown) void service.bridgeCapability().catch(() => {});
  };
  const hydrateBinding = () => {
    if (tornDown || !hasTrustedBinding() || (confidential && !clientSecretBinding)) return;
    const credentials = current.credentials;
    const atomicStore = current.atomicStore;
    if (hydratedBinding?.credentials === credentials && hydratedBinding.atomicStore === atomicStore) return;
    const binding = { credentials, atomicStore };
    hydratedBinding = binding;
    logBindingChange('trusted-binding');
    void service.hydrate().then(() => {
      // Rebinding the same record may not produce a state transition, but its
      // previous timer may have stopped while the trust service was absent.
      if (!tornDown && hydratedBinding === binding && hasTrustedBinding()) service.notifyView();
    }).catch((cause) => logRenewal('store-sync', { reason: 'hydration-failed', ...renewalErrorFields(cause) }));
  };

  logRenewal('host-start', { authMode: result.value.authMode, issuerPinned: Boolean(result.value.issuer) });
  ctx.effect(() => {
    disposeProvide = ctx.provide('iam', service);
    disposeBrokerProvide = ctx.provide('forgeIamCredentialBroker', service.extCredentialBroker);
    if (typeof ctx.inject === 'function') {
      const resolveUserSelectedDefaultModel = () => {
        const provider = typeof result.value.defaultProvider === 'string' ? result.value.defaultProvider.trim() : '';
        if (!provider) return undefined;
        const view = managedRuntime?.getView?.();
        const hasViewModels = Array.isArray(view?.models);
        const isCallable = (id) => {
          if (!id) return false;
          if (hasViewModels) return view.models.some((item) => item?.id === id && item.enabled === true);
          if (Array.isArray(view?.enabled)) return view.enabled.includes(id);
          // Before `llm` mounts `managedRuntime`, do not trust unverified host selections.
          return false;
        };
        try {
          const adm = agentDefaultModelService ?? getContextService('agentDefaultModel');
          const current = adm?.currentSelection?.();
          const selectedModel = typeof current?.model === 'string' ? current.model.trim() : '';
          if (current?.provider === provider && isCallable(selectedModel)) {
            return { provider, model: selectedModel };
          }
        } catch {
          // Fall back to IAM's persisted defaultModelId when host service is unavailable.
        }
        const iamDefault = typeof view?.defaultModelId === 'string' ? view.defaultModelId.trim() : '';
        if (isCallable(iamDefault)) {
          return { provider, model: iamDefault };
        }
        return undefined;
      };
      offAuxiliaryModel = bindAuxiliaryModelPreferences(ctx, {
        ...result.value,
        resolveDefaultModel: resolveUserSelectedDefaultModel,
      });
      try {
        offAgentDefaultModel = ctx.inject(['agentDefaultModel'], (agentHost) => {
          if (tornDown) return;
          agentDefaultModelService = agentHost.agentDefaultModel;
          if (managedRuntime?.syncDefaultModel) {
            void managedRuntime.syncDefaultModel().catch(() => {});
          }
          return () => {
            if (agentDefaultModelService === agentHost.agentDefaultModel) agentDefaultModelService = undefined;
          };
        });
      } catch {
        // agentDefaultModel is optional in reduced host environments
      }
      offManagedModels = ctx.inject(['llm'], (host) => {
        if (tornDown) return;
        const getHostDefaultModel = () => {
          try {
            return agentDefaultModelService
              ?? host?.agentDefaultModel
              ?? ctx?.agentDefaultModel
              ?? modelServices?.agentDefaultModel
              ?? host?.get?.('agentDefaultModel')
              ?? ctx?.get?.('agentDefaultModel');
          } catch {
            return undefined;
          }
        };
        const runtime = createManagedModelRuntime({
          host,
          iam: service,
          config: result.value,
          getHostDefaultModel,
          // The enterprise route builds its own PiAiAdapter, so the seams the
          // bundled llm-pi-ai plugin wires must be supplied here too. Both read
          // through the live bindings per call, so a service that appears (or is
          // replaced) after model selection still satisfies the current route.
          resolveAttachments: () => attachmentsService ?? getContextService('attachments'),
          prepareHeaders: (request, headers) => {
            try {
              return host.waterfall?.('llm-pi-ai/request-headers', request, headers, () => headers) ?? headers;
            } catch {
              return headers;
            }
          },
          beginModelObservation: () => {
            let report;
            ctx.emit?.('forge-iam/model-start', callback => { report = callback; });
            return report;
          },
          diagnoseFailure: createModelFailureLogger({ warn: () => ctx.logger?.warn?.('forge-iam: model failure diagnostic could not be written') }),
          // P1-3: keep the failure object fixed at { code, message }; the
          // internal code is diagnosis and goes to the host log only. The
          // unknown-failure bucket is the one an administrator has to act on, so
          // it is the one that must be visible without raising the log level
          // first; every mapped failure stays at debug.
          logFailure: (detailCode, code) => {
            const line = `forge-iam: model call failure ${String(detailCode)} -> ${String(code)}`;
            if (code === 'ENTERPRISE_GATEWAY_CALL_FAILED') ctx.logger?.warn?.(line);
            else ctx.logger?.debug?.(line);
          },
          // The catalogue flips loading → ready/error without any IAM
          // transition. Push a view frame so subscribers do not keep a stale
          // "syncing" snapshot until some unrelated event arrives.
          onChange: () => { service.notifyView(); },
        });
        managedRuntime = runtime;
        const release = async () => {
          if (managedRuntime === runtime) managedRuntime = undefined;
          await runtime.dispose();
        };
        host.effect(() => release, 'forge-iam-managed-models');
        return release;
      });
    }
    if (result.value.defaultModel.trim() && typeof ctx.inject === 'function') {
      offModelServices = ctx.inject(['llm', 'agentDefaultModel'], (host) => {
        if (tornDown) return;
        const binding = Object.freeze({ llm: host.llm, agentDefaultModel: host.agentDefaultModel });
        modelServices = binding;
        const observe = () => {
          if (!tornDown && modelServices === binding) void service.reconcileDefaultModel().catch(() => {});
        };
        // The SDK declares this topology notification as payload-free emit.
        const offEvent = host.on?.('llm/adapters-updated', observe);
        observe();
        return () => {
          offEvent?.();
          if (modelServices === binding) modelServices = undefined;
        };
      });
    }
    // Same-origin management API plus the OIDC loopback callback. The callback
    // is a GET route; state/PKCE bind it to the Host attempt. The management
    // API is additionally gated by DSH Connection authentication.
    if (typeof ctx.inject === 'function') {
      offCredentials = ctx.inject(['credentials'], (host) => {
        const binding = host.credentials;
        const owner = {};
        credentialsOwner = owner;
        current.credentials = binding;
        logBindingChange('credentials-bound');
        prepareBridge();
        hydrateBinding();
        return () => {
          if (credentialsOwner !== owner) return;
          credentialsOwner = undefined;
          current.credentials = undefined;
          hydratedBinding = undefined;
          if (!tornDown) {
            logBindingChange('credentials-unbound');
            service.notifyView();
          }
        };
      });
      offAtomicStore = ctx.inject(['iam-atomic-store'], (host) => {
        const binding = host['iam-atomic-store'];
        const owner = {};
        atomicStoreOwner = owner;
        current.atomicStore = binding;
        logBindingChange('atomic-store-bound');
        prepareBridge();
        hydrateBinding();
        return () => {
          if (atomicStoreOwner !== owner) return;
          atomicStoreOwner = undefined;
          current.atomicStore = undefined;
          hydratedBinding = undefined;
          if (!tornDown) {
            logBindingChange('atomic-store-unbound');
            service.notifyView();
          }
        };
      });
      if (confidential) {
        offClientSecret = ctx.inject(['iam-client-secret-source'], (host) => {
          const port = host['iam-client-secret-source'];
          const source = Object.freeze({
            read: (scope) => port.read({ ...scope, method: result.value.clientAuthMethod }),
            isCurrent: (snapshot) => port.isCurrent(snapshot),
            ...(typeof port.retryRead === 'function' ? { retryRead: (snapshot, check) => port.retryRead(snapshot, check) } : {}),
          });
          const binding = { port, source };
          clientSecretBinding = binding;
          hydrateBinding();
          return () => {
            if (clientSecretBinding !== binding) return;
            clientSecretBinding = undefined;
            hydratedBinding = undefined;
            if (!tornDown) service.notifyView();
          };
        });
      }
      // 当前基线起唯一准入接缝是 connection.admit；同一注入作用域必须声明
      // connection:authentication，否则严格代理在 admit 内部读取子服务时抛错。
      connectionAdmission = bindConnectionAdmission(ctx);
      // Images are model input, not a tool: the enterprise route needs the
      // durable attachment service to project every stored image into a request.
      // Bind it through injection like the other lazy dependencies and clear the
      // binding on unload, so a replacement provider can never be read stale.
      offAttachments = ctx.inject(['attachments'], (host) => {
        const binding = host.attachments;
        const owner = {};
        attachmentsOwner = owner;
        attachmentsService = binding;
        return () => {
          if (attachmentsOwner !== owner) return;
          attachmentsOwner = undefined;
          attachmentsService = undefined;
        };
      });
      offWebServer = ctx.inject(['webServer'], (host) => {
        const binding = host.webServer;
        currentWebServer = binding;
        const routes = createIamRoutes(service, {
          callbackPath: result.value.redirectPath,
          getOrigin: () => host.webServer.getOrigin?.(),
          getBridgeSecret: () => service.bridgeCapability().catch(() => undefined),
          getConnection: connectionAdmission?.getConnection,
        });
        // 当前基线的 Web 路由默认要求认证（未带凭据先被 401 拦下），而登录与回调必须匿名可达；
        // 鉴权由处理链自己的会话与 CSRF 校验负责，因此这里显式声明 anonymous。
        const offApi = host.webServer.register({
          kind: 'prefix',
          path: '/api/forge-iam',
          handler: routes,
          auth: 'anonymous',
        });
        // A fixed-port listener owns the callback; registering it here too
        // would expose a second address IAM never registered.
        const offCallback = callbackManager ? undefined : host.webServer.register({
          kind: 'exact',
          path: result.value.redirectPath,
          handler: routes,
          auth: 'anonymous',
        });
        return () => {
          offApi?.();
          offCallback?.();
          if (currentWebServer === binding) currentWebServer = undefined;
        };
      });
    }
    return teardown;
  }, 'forge-iam');

  prepareBridge();
  if (hasDynamicInjection) hydrateBinding();
  else void service.hydrate().catch((cause) => logRenewal('store-sync', { reason: 'hydration-failed', ...renewalErrorFields(cause) }));

  // Returned for direct callers (tests, non-Cordis embeddings); Cordis owns
  // the same idempotent teardown through the effect above.
  return teardown;
}
