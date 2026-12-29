import { isDeepStrictEqual } from 'node:util';
import { hasGatewayZones, isConfigured, validateConfig } from './config.mjs';
import { IamError } from './errors.mjs';
import { assertClientAuthConfigured } from './client-auth.mjs';
import { isAccessExpired } from './record.mjs';
import { sessionView } from './session-read.mjs';
import { createServiceState } from './service-state.mjs';
import { createServiceGrant } from './service-grant.mjs';
import { createModelSelection } from './service-model-selection.mjs';
import { createServiceGateway } from './service-gateway.mjs';
import { createTokenResolver } from './service-token.mjs';
import { createReconciler } from './service-reconcile.mjs';
import { createSignIn } from './service-signin.mjs';
import { createSignOut } from './service-signout.mjs';
import { createServiceStore } from './service-store.mjs';
import { transition } from './state.mjs';
import { createConsumptionWitness } from './consumption-witness.mjs';
import { normalizeProfileFields } from './userinfo.mjs';
import { createProfileStore } from './profile-store.mjs';
import { grantIdentity, safeMessage, sameSessionIdentity } from './service-helpers.mjs';
import { createCredentialRegistry } from './credential-registry.mjs';
import { createExtTokenStore } from './ext-token-store.mjs';
import { createExtTokensService, createCredentialBroker } from './service-ext-tokens.mjs';
import { createTokenExchangeService } from './service-token-exchange.mjs';

/**
 * Host-side IAM session. Login is OIDC authorization-code + PKCE against
 * configured endpoints; every unverified capability stays fail closed.
 *
 * @param {Record<string, unknown>} config normalized config
 * @param {{
 *   exclusive?: { ok: boolean, reason?: string },
 *   loginPresentation?: 'desktop',
 *   credentials?: object,
 *   getModelSelectionServices?: () => {llm: object, agentDefaultModel: object} | undefined,
 *   getOrigin?: () => string | undefined,
 *   fetch?: typeof fetch,
 *   now?: () => number,
 *   monotonic?: () => number,
 *   logRenewal?: (event: string, fields?: Record<string, unknown>) => void,
 *   profileFields?: Record<string, string>, // test seam; takes precedence over config.profileFields when explicitly supplied
 * }} [options]
 */
export function createIamService(rawConfig, options = {}) {
  const checked = validateConfig(rawConfig);
  if ('issues' in checked) {
    throw new IamError('IAM_CONFIG_INVALID', safeMessage('IAM_CONFIG_INVALID'), { issues: checked.issues });
  }
  const config = checked.value;
  if (hasGatewayZones(config)) {
    throw new IamError('IAM_CONFIG_INVALID', 'Per-network gateways require a resolved employee profile.');
  }
  assertClientAuthConfigured(config, options);
  const configured = isConfigured(config).ok;
  const now = options.now ?? (() => Date.now());
  // Wall-clock jumps (sleep/wake) are diagnosed against this clock.
  const monotonic = options.monotonic ?? (() => performance.now());
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const logRenewal = typeof options.logRenewal === 'function' ? (event, fields) => {
    try { options.logRenewal(event, fields); } catch { /* diagnostics cannot change the session */ }
  } : undefined;
  // Empty by default: IAM has not confirmed field names, so no name is shown.
  // `options.profileFields` is the caller seam used by isolated tests; apply
  // never supplies it, so the plugin config is the production source and the
  // private template writes the same keys through it.
  const profileFields = normalizeProfileFields(options.profileFields ?? config.profileFields ?? Object.freeze({}));
  // 画像持久化（issue #877）。测试可注入 options.profileStore；缺省按 DSH 数据
  // 目录落盘。缓存值只在会话内有效，登出即清，不跨账号残留。
  const profileStore = options.profileStore ?? createProfileStore();
  let cachedProfile = null;
  let cachedProfileIdentity = null;
  // 已经为哪个会话尝试过读盘：后台同步会反复走同一条采用路径，没有这个标记
  // 每次同步都要开一次 SQLite，而结果并不会变。
  let hydratedIdentity = null;

  /** 读面：内存投影优先，其次同一会话的 SQLite 缓存；跨会话一律不返回。 */
  function readIdentityProfile() {
    if (!ctx.lastGrant) return undefined;
    const live = grants.identityProfile;
    if (live && sameSessionIdentity(live.identity, grantIdentity(ctx.lastGrant))) return { ...live.profile };
    if (cachedProfile && sameSessionIdentity(cachedProfileIdentity, grantIdentity(ctx.lastGrant))) return { ...cachedProfile };
    return undefined;
  }

  // Sign-in/out lifetimes: one attempt at a time, and an epoch pair that makes
  // a response belonging to a replaced session unable to publish.
  let signInPromise = null;
  let sessionEpoch = 0;
  let authEpoch = 0;
  let syncPublications = 0;
  let observedPending = null;
  const stopWaiters = new Set();

  // Credentials provider handles and their caches live in one module.
  const provider = createServiceStore({ options });

  // Every published-state read/write goes through ctx: the state module owns
  // the five scalars, the transition path and the listener set.
  const ctx = createServiceState({
    config,
    options,
    configured,
    now,
    monotonic,
    logRenewal,
    getGatewaySummary: () => provider.gatewaySummary,
    getGatewayClaim: () => gateway?.getClaimStatus() ?? null,
    getMetadataIssuer: () => grants.cachedIssuer(),
    isRefreshRefused: (grant) => token.pendingRefused(grant),
    scheduleReconcile: () => selection.schedule(),
    scheduleRenewal: () => token.scheduleRenewal(),
    clearPendingObservation: () => { observedPending = null; },
    onFailReset: () => {
      observedPending = null;
      clearAttempt();
      grants.clearProfile();
    },
    // 画像读面（issue #877）：由 readIdentityProfile 统一裁决存活与回落。
    getIdentityProfile: () => readIdentityProfile() ?? null,
  });

  // Grants and the protocol caches: created after ctx because it depends on it,
  // and referenced lazily from ctx (issuer lookup) so the cycle stays a port.
  const grants = createServiceGrant({
    config,
    options,
    now,
    fetchImpl,
    profileFields,
    state: ctx,
    provider,
    getAuthEpoch: () => authEpoch,
  });

  /**
   * 登录成功后把画像落盘（issue #877）。写失败只影响缓存，不影响登录成功：
   * 界面仍能从内存投影读到身份。写入按 issuer+subject 隔离，切换账号不会串号。
   *
   * 写入可能被安排到成功发布之后（评审 P2：SQLite 锁等待不得消耗登录时限），
   * 所以写入时刻再校验一次会话仍有效——被替换的会话既不写盘也不更新缓存。
   */
  // 画像磁盘操作的串行队列（评审 P1）：save/clear/load 各自有 await 让出点
  // （建库、锁重试等），并发时 clear 可能先完成、在途 save 随后把已登出
  // 账号的画像写回磁盘。所有磁盘操作进同一条队列；前序任务失败不阻断
  // 后续任务——清理必须始终执行。
  let profileQueue = Promise.resolve();
  const enqueueProfileOperation = (operation) => {
    const run = profileQueue.then(operation, operation);
    profileQueue = run.catch(() => {});
    return run;
  };

  async function persistIdentityProfile(grant) {
    if (!grant) return;
    const identity = grantIdentity(grant);
    if (!ctx.lastGrant || !sameSessionIdentity(grantIdentity(ctx.lastGrant), identity)) return;
    const live = grants.identityProfile;
    if (!live || !sameSessionIdentity(live.identity, identity)) return;
    cachedProfile = { ...live.profile };
    cachedProfileIdentity = identity;
    // 内存与磁盘已是本次会话的最新值，后续同步不必再读盘。
    hydratedIdentity = identity;
    // 磁盘写入排队执行（评审 P1）：登出清理可能在本任务等待期间完成，
    // 落盘前按队列时刻复检会话，已登出或被替换的会话不再写盘。
    return enqueueProfileOperation(async () => {
      if (ctx.disposed || !ctx.lastGrant
        || !sameSessionIdentity(grantIdentity(ctx.lastGrant), identity)) return;
      const current = grants.identityProfile;
      if (!current || !sameSessionIdentity(current.identity, identity)) return;
      try {
        await profileStore.save({
          issuer: grant.issuer, subject: grant.subject, profile: current.profile,
          // 登记采集时用的键→claim 映射：恢复会话按它逐键核对，claim 变更即失效。
          claims: profileFields, now: now(),
        });
      } catch { /* the cached profile still serves the current session */ }
    });
  }

  /**
   * 登出清理：内存立即清；磁盘清理与在途写入进同一队列严格串行（评审 P1），
   * 保证「先落盘后清理」的顺序，已登出账号的画像不会被在途 save 复活。
   */
  async function dropIdentityProfile(grant) {
    cachedProfile = null;
    cachedProfileIdentity = null;
    hydratedIdentity = null;
    if (!grant) return;
    return enqueueProfileOperation(async () => {
      try { await profileStore.clear({ issuer: grant.issuer, subject: grant.subject }); }
      catch { /* a stale row cannot leak: reads are bound to the live session */ }
    });
  }

  /**
   * 会话恢复时先读缓存立即展示（issue #877），失败静默，等登录刷新覆盖。
   *
   * 读回后绑定到当前 grant 的会话身份，让 readIdentityProfile 的四元组判定
   * 继续把关：缓存来自磁盘，只能证明「这个 issuer+subject 曾经采过」，不能
   * 证明它属于当前会话，所以绝不写进 grants.identityProfile。
   *
   * 恢复按当前 profileFields 逐键过滤（评审 P2）：只留当前仍映射、且落盘
   * 时登记的 claim 与现在一致的键。清空映射、删键或更换 claim 后，对应旧值
   * 一律不进视图；迁移来的旧行没有 claim 登记，整体视为无法核验。
   *
   * @returns {Promise<boolean>} 本次是否新绑定了缓存画像（供调用方决定要不要再发一次通知）。
   */
  async function hydrateIdentityProfile(grant) {
    if (!grant) return false;
    // 未配置字段映射时没有可恢复的键（评审 P1）：不读盘、不建空库。
    if (Object.keys(profileFields).length === 0) return false;
    const identity = grantIdentity(grant);
    // 同一次会话只读一次盘；会话身份变了（重新登录、换账号）才重新读。
    if (hydratedIdentity && sameSessionIdentity(hydratedIdentity, identity)) return false;
    hydratedIdentity = identity;
    try {
      // 读盘走同一串行队列（评审 P1）：与在途 save/clear 严格有序。
      const stored = await enqueueProfileOperation(() =>
        profileStore.load({ issuer: grant.issuer, subject: grant.subject }));
      // 读盘期间实例可能已销毁、会话可能已被替换（评审 P1）：只接受仍属于
      // 当前 grant 的结果，已销毁实例的闭包不再接收任何画像。
      if (ctx.disposed || !ctx.lastGrant
        || !sameSessionIdentity(grantIdentity(ctx.lastGrant), identity)) return false;
      if (!stored?.profile) return false;
      const restored = {};
      for (const [key, value] of Object.entries(stored.profile)) {
        const claim = profileFields[key];
        if (claim === undefined || stored.claims?.[key] !== claim) continue;
        restored[key] = value;
      }
      if (Object.keys(restored).length === 0) return false;
      cachedProfile = restored;
      cachedProfileIdentity = identity;
      return true;
    } catch {
      // 读盘失败不锁死会话（评审 P1）：会话身份未变时清掉「已恢复」标记，
      // 允许下一次恢复尝试；身份已变则由新会话自己的恢复接管。
      if (sameSessionIdentity(hydratedIdentity, identity)) hydratedIdentity = null;
    }
    return false;
  }

  /**
   * 按需补取画像（issue #1182）：恢复登录后内存投影与磁盘缓存都没有画像时，
   * 以当前访问令牌实时请求一次 UserInfo。同一授权的并发调用共用一次请求；
   * 登录失效、会话被替换、令牌过期或请求后画像仍不可用时返回 undefined。
   * 取到的画像照常按 issue #877 的路径落盘；令牌本身绝不持久化。
   */
  let profileFlight = null;
  async function resolveIdentityProfile() {
    const grant = ctx.lastGrant;
    if (!grant || signout.signingOut || ctx.disposed) return undefined;
    if (isAccessExpired(grant, now())) return undefined;
    const ready = readIdentityProfile();
    if (ready) return ready;
    const epoch = authEpoch;
    if (!profileFlight || profileFlight.epoch !== epoch || !isDeepStrictEqual(profileFlight.grant, grant)) {
      const promise = grants.loadIdentityProfile(grant)
        .then(() => persistIdentityProfile(grant))
        .finally(() => {
          if (profileFlight?.promise === promise) profileFlight = undefined;
        });
      profileFlight = { epoch, grant, promise };
    }
    await profileFlight.promise;
    if (signout.signingOut || ctx.disposed || authEpoch !== epoch
      || !isDeepStrictEqual(ctx.lastGrant, grant) || isAccessExpired(grant, now())) return undefined;
    return readIdentityProfile();
  }


  // Default-model selection: created before the gateway module because the
  // gateway's change hook calls into it; the gateway read is a lazy port.
  const selection = createModelSelection({
    config,
    options,
    ctx,
    provider,
    grants,
    now,
    getAuthEpoch: () => authEpoch,
    isSigningOut: () => signout.signingOut,
    getLoadGateway: () => (opts) => gateway.load(opts),
  });

  // Gateway credential reads: created after selection because its change hook
  // schedules reconciliation; the reverse edge is the lazy port above.
  const gateway = createServiceGateway({
    config,
    ctx,
    provider,
    grants,
    now,
    selection,
    fetchImpl,
    profileFields,
    configured,
    getAuthEpoch: () => authEpoch,
    isSigningOut: () => signout.signingOut,
    resolveToken: () => token.resolveToken(),
    bumpGeneration: () => { selection.generation += 1; },
    getManagedModelRuntime: () => options.getManagedModelRuntime?.(),
    logGatewayStage: options.logGatewayStage,
    syncSession: () => reconcile.syncFromStore(),
    pendingObservationFor: (store, credentials) => reconcile.pendingObservationFor(store, credentials),
    captureModelSession: () => token.captureModelSession(),
    getIdentityProfile: () => readIdentityProfile(),
    resolveIdentityProfile: () => resolveIdentityProfile(),
    claimOptions: options.claimOptions,
  });

  // Token refresh: the flight records its own provider, so it is created after
  // the provider and grant modules it validates against.
  const token = createTokenResolver({
    config,
    ctx,
    provider,
    grants,
    now,
    monotonic,
    fetchImpl,
    logRenewal,
    isSigningOut: () => signout.signingOut,
    getSessionEpoch: () => sessionEpoch,
    getAuthEpoch: () => authEpoch,
    clearObservation: () => { observedPending = null; },
    rememberPendingSignOut: (store, identity) => signout.rememberPendingSignOut(store, identity),
    pendingObservationFor: (store, credentials, sessionId) => reconcile.pendingObservationFor(store, credentials, sessionId),
    deferRead: (attempt) => reconcile.deferRead(attempt),
    beginConsumption,
    adoptConsumption,
  });

  // Sign-out: owns the flight and the "signing out" flag other axes read.
  const signout = createSignOut({
    config,
    loginPresentation: options.loginPresentation,
    ctx,
    provider,
    grants,
    gateway,
    token,
    now,
    fetchImpl,
    getBridgeAtomicStore: options.getGatewayAtomicStore,
    verifyBridgeAtomicStore: options.verifyGatewayAtomicStore,
    bumpAuthEpoch: () => { authEpoch += 1; },
    clearObservation: () => { observedPending = null; },
    clearAttempt,
    invalidateConsumption: () => consumptionWitness?.invalidate(),
    // 画像落盘（issue #877）：登录成功后写入，登出时清理。
    persistIdentityProfile,
    dropIdentityProfile,
  });

  // The reconciler owns every background adoption. It is created after the
  // modules it reads and publishes through.
  const reconcile = createReconciler({
    ctx,
    provider,
    grants,
    gateway,
    token,
    now,
    monotonic,
    configured,
    logRenewal,
    hasSignInAttempt: () => Boolean(signInPromise),
    isSigningOut: () => signout.signingOut,
    getAuthEpoch: () => authEpoch,
    getObservation: () => observedPending,
    setObservation: (next) => { observedPending = next; },
    rememberPendingSignOut: signout.rememberPendingSignOut,
    getPublications: () => syncPublications,
    bumpPublications: () => ++syncPublications,
    beginConsumption,
    adoptConsumption,
    resolveToken: () => service.resolveToken(undefined, 'reconcile'),
    // 会话恢复时先从 SQLite 读缓存（issue #877），登录后由 signin 覆盖。
    hydrateIdentityProfile,
  });

  // Sign-in/out attempt state: the attempt object is the only owner of its
  // verifier and nonce, so it lives in the module that consumes the callback.
  const signin = createSignIn({
    config,
    configured,
    ctx,
    provider,
    grants,
    gateway,
    token,
    now,
    fetchImpl,
    logRenewal,
    openCallback: options.openCallback,
    closeCallback: options.closeCallback,
    recoverCredentialStore: reconcile.recoverCredentialStore,
    isSigningOut: () => signout.signingOut,
    getAuthEpoch: () => authEpoch,
    bumpAuthEpoch: () => { authEpoch += 1; },
    clearObservation: () => { observedPending = null; },
    getSignInPromise: () => signInPromise,
    setSignInPromise: (next) => { signInPromise = next; },
    invalidateConsumption: () => consumptionWitness?.invalidate(),
    beginConsumption,
    adoptConsumption,
    // 登录成功后把画像写入 SQLite（issue #877）。
    persistIdentityProfile,
  });

  // Absent in real apply: do not inspect private binding readers without opt-in.
  const consumptionWitness = typeof options.registerWitness === 'function'
    ? createConsumptionWitness(config, options, (adopted) => {
      ctx.recheckExclusive();
      return !ctx.disposed && !signout.signingOut && ctx.state === 'ready' && ctx.exclusive.ok
        && authEpoch === adopted.binding.authEpoch && sessionEpoch === adopted.binding.sessionEpoch
        && provider.store === adopted.binding.store && provider.storeCredentials === adopted.binding.credentials
        && ctx.lastGrant?.sessionInstanceId === adopted.sessionInstanceId
        && ctx.lastGrant.issuer === adopted.issuer && ctx.lastGrant.subject === adopted.subject
        && ctx.lastGrant.accessExpiresAt === adopted.accessExpiresAt && ctx.lastGrant.version === adopted.version
        && ctx.lastGrant.clientId === adopted.clientId && ctx.lastGrant.resource === adopted.resource
        && isDeepStrictEqual(ctx.lastGrant.authContext, adopted.authContext) && !isAccessExpired(ctx.lastGrant, now());
    }) : undefined;

  function beginConsumption(issuer, target, credentials, expected) {
    return consumptionWitness?.begin(issuer, credentials, target, authEpoch, sessionEpoch, expected);
  }

  function adoptConsumption(ticket, grant) {
    if (!consumptionWitness) return;
    const { issuer, subject, sessionInstanceId, accessExpiresAt, version, clientId, resource } = grant;
    const authContext = grant.authContext ? Object.freeze({ mode: grant.authContext.mode,
      method: grant.authContext.method, secretRef: grant.authContext.secretRef,
      secretRevision: grant.authContext.secretRevision }) : undefined;
    consumptionWitness.adopt(ticket, { issuer, subject, sessionInstanceId, accessExpiresAt,
      version, clientId, resource, authContext });
  }

  // The attempt timer is owned by the sign-in module; cancelling an attempt is
  // its job, so this only forwards.
  function clearAttempt() { signin.clearAttempt(); }

  /**
   * Verify an ID token, retrying once on a missing `kid`: the IdP may have
   * rotated keys after this process cached the JWKS document.
   */

  // The private composition getter keeps one binding object per scoped lifetime.

  const credentialRegistry = createCredentialRegistry();
  // 装配点只拿端口：provider 就绪时序与「换绑后不读旧 store」都由 service-store 负责。
  const extTokenStore = createExtTokenStore(provider.credentialsPort());
  const canUseExtensionCredentials = () => ctx.state === 'ready' && !signout.signingOut && !token.hasObservedRotation();
  const extTokens = createExtTokensService({
    registry: credentialRegistry,
    store: extTokenStore,
    getCurrentSubject: () => (canUseExtensionCredentials() ? (ctx.lastGrant?.subject ?? null) : null),
    // 会话快照：登出/换账号会同时改 state、epoch 与最后一次 grant，因此解析令牌
    // 前后各取一次就能发现「读存储期间用户已登出」——缓存里的 ready 不足以证明。
    getSessionRef: () => (canUseExtensionCredentials() && ctx.lastGrant
      ? {
        subject: ctx.lastGrant.subject,
        epoch: `${authEpoch}:${sessionEpoch}:${ctx.lastGrant.sessionInstanceId ?? ''}:${ctx.lastGrant.version ?? ''}`,
      }
      : null),
  });

  const extCredentialBroker = createCredentialBroker({ extTokens, registry: credentialRegistry });

  const tokenExchange = createTokenExchangeService({
    targets: config.tokenExchangeTargets,
    getSessionRef: () => {
      if (!canUseExtensionCredentials() || !ctx.lastGrant) return null;
      const accessExpiresAt = typeof ctx.lastGrant.accessExpiresAt === 'number'
        ? ctx.lastGrant.accessExpiresAt
        : Date.parse(ctx.lastGrant.accessExpiresAt);
      if (!Number.isFinite(accessExpiresAt)) return null;
      return {
        issuer: ctx.lastGrant.issuer,
        subject: ctx.lastGrant.subject,
        accessExpiresAt,
        // Bind to authEpoch, sessionEpoch, and the persisted grant's
        // sessionInstanceId so a re-login adopted from another Host invalidates
        // old handles, while in-session token refresh keeps the same binding.
        epoch: `${authEpoch}:${sessionEpoch}:${ctx.lastGrant.sessionInstanceId ?? ''}`,
      };
    },
    resolveSubjectToken: () => token.resolveToken(),
    fetchImpl,
    now,
    httpTimeoutMs: config.httpTimeoutMs,
  });

  const service = {
    extCredentialBroker,
    exchangeAudienceCredential: (input) => tokenExchange.exchange({
      target: input?.target,
      scope: input?.scope,
    }),
    listTokenExchangeTargets: () => tokenExchange.listTargets(),
    /** Lends the desktop shell's kept sign-in session to a plugin's authorization page (desktop-channel.mjs); never a token. */
    openTrusted: (input) => (typeof options.openTrusted === 'function'
      ? options.openTrusted(input)
      : Promise.reject(new IamError('IAM_TRUSTED_OPEN_UNAVAILABLE', safeMessage('IAM_TRUSTED_OPEN_UNAVAILABLE')))),
    listExtCredentials: () => extTokens.listProjectedStatuses(),
    saveExtCredential: (input) => extTokens.saveToken(input),
    clearExtCredential: (input) => extTokens.clearToken(input),
    getView() {
      return ctx.view();
    },
    getModelAccessEpoch() { return `${authEpoch}:${sessionEpoch}:${selection.generation}`; },
    getModelSessionIdentity() { return `${sessionEpoch}:${ctx.lastGrant?.sessionInstanceId ?? ''}`; },
    getModelAuthorizationEpoch() { return `${authEpoch}:${sessionEpoch}:${ctx.lastGrant?.sessionInstanceId ?? ''}`; },

    /**
     * Identity and freshness only. Never a token, verifier or ID token: this is
     * the cross-module read surface, and it must not become a token channel by
     * accident. Use `resolveToken()` (or `getAccessToken()`) for the token.
     */
    getSession() {
      ctx.recheckExclusive();
      const grant = ctx.lastGrant;
      // Invalidate the identity immediately; the lifecycle still owns cleanup and status.
      const unavailable = ctx.disposed || signout.signingOut || token.pendingRefused(grant);
      return sessionView(unavailable ? null : grant, ctx.state);
    },

    hydrate: reconcile.hydrate,
    syncFromStore: reconcile.syncFromStore,
    loadGatewayCredential: gateway.load,
    /**
     * Host-only: push the current view after a change that never touched the
     * IAM state machine (the managed model catalogue is the only such source).
     * Without this, subscribers keep the last frame until an unrelated event.
     */
    /** Token resolution lives in service-token.mjs; these are the public edges. */
    resolveToken: token.resolveToken,
    getAccessToken: token.getAccessToken,
    // Host-only model preflight and bound dispatch. No token or identity fields.
    captureModelSession: token.captureModelSession,
    notifyView() { return ctx.notify(); },
    exposePersonalStats: ctx.exposePersonalStats,
    // Host-only observation; intentionally absent from routes and IamView.
    reconcileDefaultModel: selection.reconcile,

    /** Host-only request credential; never exposed by management routes or IamView. */
    async resolveGatewayCredential() { return (await service.resolveGatewayConnection()).key; },

    refreshGatewayModels: gateway.refreshModels,
    readModelPreference: gateway.readModelPreference,
    finishModelPreference: gateway.finishModelPreference,
    issueModelPreference: gateway.issueModelPreference,
    checkModelPreference: gateway.checkModelPreference,
    updateModelOptions: gateway.updateModelOptions,

    async updateManualModel(payload) {
      const runtime = options.getManagedModelRuntime?.();
      if (!runtime) throw new IamError('ENTERPRISE_MODELS_UNAVAILABLE', '企业模型暂不可用，请联系管理员。');
      return gateway.withModelSettings((settings) => runtime.updateManualModel(payload, settings));
    },

    getModelOptions() {
      const runtime = options.getManagedModelRuntime?.();
      return runtime?.getModelOptions?.() ?? {};
    },

    readModelSelection: selection.readSelection,

    /** Persist the enabled set. Never a token channel: only model ids and overrides. */
    saveModelSelection(input) {
      return gateway.withModelSettings((settings) => settings.saveSelection(input),
        { readGateway: false, signedOutCode: 'IAM_NOT_SIGNED_IN' });
    },

    // The runtime also refreshes the catalogue outside management requests.
    captureModelSettings: selection.captureSettings,

resolveGatewayConnection: gateway.resolveConnection,

saveGatewayCredential: gateway.saveCredential,

clearGatewayCredential: gateway.clearCredential,

claimGatewayCredential: gateway.claimCredential,

    /** Minimal principal for Host policy/audit; never tokens. */
    getPrincipal() {
      if (!ctx.lastGrant || token.pendingRefused(ctx.lastGrant)) return undefined;
      return { issuer: ctx.lastGrant.issuer, subject: ctx.lastGrant.subject };
    },

    /** Projected UserInfo for display; falls back to the cached profile. */
    getIdentityProfile() {
      return readIdentityProfile();
    },

    /** On-demand UserInfo fetch for a restored login; concurrent calls share one request. */
    resolveIdentityProfile() {
      return resolveIdentityProfile();
    },

    /** Sign-out owns its flight and cleanup order. */
    signOut: signout.signOut,
    bridgeCapability: signout.bridgeCapability,

    /** Sign-in attempt and its callback live in service-signin.mjs. */
    startSignIn: signin.startSignIn,
    _startSignInOnce: signin.signInOnce,
    handleCallback: signin.handleCallback,
    cancelSignIn: signin.cancelSignIn,



    /**
     * Read (or lazily mint) the loopback bridge capability. The value lives in
     * the credential store, so a caller must already be able to read that store
     * to obtain it; this is not a second authorization model.
     */


    async *watch(signal) {
      const queue = [];
      let waiter = null;
      const stop = () => {
        if (waiter) {
          const resolve = waiter;
          waiter = null;
          resolve(null);
        }
      };
      const listener = (value) => {
        if (waiter) {
          const resolve = waiter;
          waiter = null;
          resolve(value);
        } else {
          queue.push(value);
        }
      };
      const onAbort = () => stop();
      ctx.addListener(listener);
      stopWaiters.add(stop);
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        yield ctx.view();
        for (;;) {
          if (signal?.aborted) return;
          if (queue.length) {
            yield queue.shift();
            continue;
          }
          const value = await new Promise((resolve) => {
            waiter = resolve;
            if (signal?.aborted) {
              waiter = null;
              resolve(null);
            }
          });
          if (value === null || signal?.aborted) return;
          yield value;
        }
      } finally {
        stop();
        ctx.removeListener(listener);
        stopWaiters.delete(stop);
        signal?.removeEventListener('abort', onAbort);
      }
    },

    async dispose() {
      consumptionWitness?.dispose();
      tokenExchange.revokeAll();
      if (ctx.disposed) return;
      ctx.disposed = true;
      token.cancelRenewal('disposed');
      reconcile.cancelReadRetry();
      selection.clearQueue();
      sessionEpoch += 1;
      authEpoch += 1;
      observedPending = null;
      clearAttempt();
      // Stop subscribers before any await so unload cannot leave a watch()
      // caller parked forever. dispose() is lifecycle cleanup, not logout:
      // persisted credentials are cleared only by an explicit signOut() or by
      // the enterprise uninstall flow.
      ctx.clearListeners();
      for (const stop of [...stopWaiters]) stop();
      stopWaiters.clear();
      ctx.lastGrant = null;
      ctx.sessionAuthentication = null;
      grants.clearProfile();
      // 同步清空画像缓存（评审 P1）：在途 load() 返回后的复检会看到
      // disposed 与空 grant，不会再把 PII 写进已销毁实例的闭包。
      cachedProfile = null;
      cachedProfileIdentity = null;
      hydratedIdentity = null;
      gateway.resetClaimState();
      provider.gatewaySummary = null;
      ctx.state = 'signed-out';
      ctx.error = null;
      // Lifecycle cleanup only: the grant and the user's gateway credential
      // stay stored, so unload cannot silently discard them.
    },
  };

  consumptionWitness?.register(service);
  return service;
}
