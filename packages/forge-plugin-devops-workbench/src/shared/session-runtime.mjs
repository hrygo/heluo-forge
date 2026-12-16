/**
 * `@heluo/forge-plugin-devops-workbench` 核心运行时与会话状态轴（CORP-DSH-ENG-003 P2）。
 *
 * 职责边界：
 *   1. 唯一持有工作台可写运行状态（config/endpoint/IAM 会话键/profile 缓存/活跃 AbortController/dispose）；
 *   2. 托管统一 IAM Token 解析（无参调用 ctx.iam.getAccessToken()）、DOP/RMP 底层客户端实例生命周期；
 *   3. 暴露 getBootstrap / getRuntimeConfig / updateRuntimeConfig / savePreferences 及受控端口供 domains 消费，
 *      自身绝不反向导入任何业务域模块。
 */
import {
  DEFAULT_EKB_CONFIG,
  isLoopbackUrl,
  networkZoneApiBaseUrl,
  PLACEHOLDER_API_BASE_URL,
  validateConfig,
} from './config.mjs';
import {
  createBrandProfileClient,
  DEFAULT_BRAND_PROFILE,
  getPublicBrandSummary,
} from './brand-profile.mjs';
import { createDopClient } from './dop-client.mjs';
import { createDopOidcExchanger } from './dop-oidc-exchange.mjs';
import { ERROR_CODES, toErrorEnvelope, WorkbenchError } from './errors.mjs';
import { createPreferencesStore, DEFAULT_PREFERENCES } from './preferences.mjs';
import { createRmpClient } from './rmp-sso.mjs';

const PROFILE_CACHE_TTL_MS = 60 * 1000;

function extractTokenValue(result) {
  if (typeof result === 'string') return result.trim();
  if (result && typeof result === 'object') {
    const val = result.token ?? result.accessToken ?? result.value;
    if (typeof val === 'string') return val.trim();
  }
  return '';
}

/**
 * 创建工作台运行时状态管理器。
 *
 * @param {object} options
 */
export function createSessionRuntime(options) {
  const {
    getIam,
    preferencesStore = createPreferencesStore(),
    runtimeConfigStore = null,
    envConfig = null,
    cliBridge = null,
    buildPortalLinks = () => Object.freeze({}),
    fetchImpl = globalThis.fetch,
    now = Date.now,
    logger,
    /** 企业底座快照里的 `network`；底座未就绪时返回 null。 */
    getNetwork = () => null,
  } = options;

  const baseConfig = validateConfig(options.baseConfig ?? options.config);
  const envApiBaseUrl = typeof envConfig?.apiBaseUrl === 'string' ? envConfig.apiBaseUrl.trim() : '';
  const envTimeoutMs = Number.isInteger(envConfig?.requestTimeoutMs) ? envConfig.requestTimeoutMs : undefined;

  let inheritedSource = 'unconfigured';
  let inheritedEnvKey = '';
  let inheritedConfig = baseConfig;
  if (baseConfig.apiBaseUrl) {
    inheritedSource = 'plugin-config';
  } else if (envApiBaseUrl) {
    inheritedSource = 'env';
    inheritedEnvKey = String(envConfig?.matchedEnvKey || '');
    inheritedConfig = validateConfig({
      enabled: baseConfig.enabled,
      apiBaseUrl: envApiBaseUrl,
      requestTimeoutMs: envTimeoutMs ?? baseConfig.requestTimeoutMs,
    });
  } else if (envTimeoutMs !== undefined) {
    inheritedConfig = validateConfig({
      enabled: baseConfig.enabled,
      apiBaseUrl: '',
      requestTimeoutMs: envTimeoutMs,
    });
  }

  const initialOverride = runtimeConfigStore?.readOverride?.() ?? null;
  let config = initialOverride ? validateConfig({ ...inheritedConfig, ...initialOverride }) : inheritedConfig;
  const effectiveEkbConfig = (() => {
    const baseEkb = baseConfig.ekb ?? null;
    const envEkb = envConfig?.ekb ?? null;
    const reqIds = baseEkb?.requirementKbIds?.length
      ? baseEkb.requirementKbIds
      : (envEkb?.requirementKbIds?.length ? envEkb.requirementKbIds : DEFAULT_EKB_CONFIG.requirementKbIds);
    const archIds = baseEkb?.architectureKbIds?.length
      ? baseEkb.architectureKbIds
      : (envEkb?.architectureKbIds?.length ? envEkb.architectureKbIds : DEFAULT_EKB_CONFIG.architectureKbIds);
    return Object.freeze({
      tenantId: baseEkb?.tenantId || envEkb?.tenantId || DEFAULT_EKB_CONFIG.tenantId,
      appId: baseEkb?.appId || envEkb?.appId || DEFAULT_EKB_CONFIG.appId,
      userId: baseEkb?.userId || envEkb?.userId || DEFAULT_EKB_CONFIG.userId,
      requirementKbIds: Object.freeze([...reqIds]),
      architectureKbIds: Object.freeze([...archIds]),
      ipPort: baseEkb?.ipPort || envEkb?.ipPort || DEFAULT_EKB_CONFIG.ipPort,
      minScore: Number.isFinite(baseEkb?.minScore)
        ? baseEkb.minScore
        : (Number.isFinite(envEkb?.minScore) ? envEkb.minScore : DEFAULT_EKB_CONFIG.minScore),
    });
  })();
  let hasConfigOverride = Boolean(initialOverride);
  let configSource = hasConfigOverride ? 'local-override' : inheritedSource;
  // 生效地址：已配置的地址原样保留；没有配置地址时取当前网络区域的入口（issue #776）。
  let effectiveBaseUrl = config.apiBaseUrl;
  let zoneBaseUrl = '';
  let isLoopbackEndpoint = isLoopbackUrl(config.apiBaseUrl);
  let endpointKind = isLoopbackEndpoint ? 'local-loopback' : 'enterprise';
  let portalLinks = buildPortalLinks(config.apiBaseUrl);

  let lastSessionKey = '';
  /** @type {Map<string, { expiresAtMs: number, profile: object }>} */
  const profileCache = new Map();
  let disposed = false;

  /** @type {Set<AbortController>} */
  const activeControllers = new Set();
  /** @type {Set<() => void>} */
  const configChangeListeners = new Set();
  /** @type {Set<() => void>} */
  const disposeListeners = new Set();

  function assertActive() {
    if (disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用或正在卸载');
    }
    if (!config.enabled || !effectiveBaseUrl) {
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING, undefined, { upstream: 'workbench' });
    }
  }

  function resetCachesIfSessionChanged(sessionKey) {
    if (lastSessionKey && lastSessionKey !== sessionKey) {
      profileCache.delete(lastSessionKey);
      dopOidcExchanger?.clearCache(lastSessionKey);
      rmpClient?.clearCache(lastSessionKey);
    }
    lastSessionKey = sessionKey;
  }

  function resolveAuthSession({ allowSignedOut = false } = {}) {
    if (!config.enabled || !effectiveBaseUrl) {
      if (allowSignedOut) {
        return { ready: false, reason: ERROR_CODES.CONFIG_MISSING, sessionKey: 'unconfigured' };
      }
      throw new WorkbenchError(ERROR_CODES.CONFIG_MISSING);
    }

    // 统一认证：仅复用 @heluo/forge-core-iam 会话
    const iam = typeof getIam === 'function' ? getIam() : null;
    if (!iam || typeof iam.getSession !== 'function' || typeof iam.getAccessToken !== 'function') {
      if (allowSignedOut) {
        return { ready: false, reason: ERROR_CODES.UNAUTHORIZED, sessionKey: 'iam:unavailable' };
      }
      throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED, '未检测到 @heluo/forge-core-iam 会话服务');
    }

    const session = iam.getSession();
    if (!session || session.signedIn !== true) {
      if (lastSessionKey) {
        dopOidcExchanger?.clearCache(lastSessionKey);
        rmpClient?.clearCache(lastSessionKey);
        profileCache.delete(lastSessionKey);
        lastSessionKey = '';
      }
      if (allowSignedOut) {
        return { ready: false, reason: ERROR_CODES.UNAUTHORIZED, sessionKey: 'iam:signed_out' };
      }
      throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED);
    }

    const subject = String(session.principal?.subject ?? session.subject ?? 'iam-user');
    const sessionKey = `iam:${subject}`;
    resetCachesIfSessionChanged(sessionKey);
    return { ready: true, sessionKey, session };
  }

  async function resolveRawToken() {
    const iam = typeof getIam === 'function' ? getIam() : null;
    if (!iam || typeof iam.getAccessToken !== 'function') {
      throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED);
    }
    // 对齐 @heluo/forge-core-iam 契约（issue #260 §2）：无参调用 getAccessToken()，由 Host IAM 统一按需刷新
    const tokenResult = await iam.getAccessToken();
    const token = extractTokenValue(tokenResult);
    if (!token) throw new WorkbenchError(ERROR_CODES.UNAUTHORIZED);
    return token;
  }

  let dopOidcExchanger;
  let dopClient;
  let rmpClient;

  async function resolveDopToken({ forceRefresh = false } = {}) {
    const auth = resolveAuthSession();
    if (!dopOidcExchanger) return resolveRawToken();
    return dopOidcExchanger.resolveDopToken({
      sessionKey: auth.sessionKey,
      forceRefresh,
    });
  }

  const brandClient = createBrandProfileClient({
    getApiBaseUrl: () => effectiveBaseUrl,
    getOptionalToken: () => resolveOptionalToken(),
    requestTimeoutMs: () => config.requestTimeoutMs,
    fetchImpl,
    now,
    logger,
  });

  function applyRuntimeConfig(nextCfg, nextOverride) {
    const nextHasOverride = Boolean(nextOverride);
    // 已配置的地址原样保留（本机覆写、插件配置、环境变量），没有配置地址时才取网络区域入口。
    const nextZoneBaseUrl = nextCfg.apiBaseUrl === '' ? networkZoneApiBaseUrl(getNetwork()) : '';
    const nextEffectiveBaseUrl = nextZoneBaseUrl === '' ? nextCfg.apiBaseUrl : nextZoneBaseUrl;
    const nextDopOidcExchanger = createDopOidcExchanger({
      apiBaseUrl: nextEffectiveBaseUrl,
      requestTimeoutMs: nextCfg.requestTimeoutMs,
      getIamToken: resolveRawToken,
      fetchImpl,
      now,
      logger,
    });
    const nextDopClient = createDopClient({
      apiBaseUrl: nextEffectiveBaseUrl,
      requestTimeoutMs: nextCfg.requestTimeoutMs,
      getToken: resolveDopToken,
      fetchImpl,
      logger,
    });
    const nextRmpClient = createRmpClient({
      apiBaseUrl: nextEffectiveBaseUrl,
      requestTimeoutMs: nextCfg.requestTimeoutMs,
      getSsoToken: resolveDopToken,
      fetchImpl,
      now,
      logger,
    });

    const prevDopOidcExchanger = dopOidcExchanger;
    const prevRmpClient = rmpClient;
    config = nextCfg;
    hasConfigOverride = nextHasOverride;
    zoneBaseUrl = nextZoneBaseUrl;
    effectiveBaseUrl = nextEffectiveBaseUrl;
    configSource = zoneBaseUrl !== '' ? 'network-zone' : hasConfigOverride ? 'local-override' : inheritedSource;
    isLoopbackEndpoint = isLoopbackUrl(effectiveBaseUrl);
    endpointKind = isLoopbackEndpoint ? 'local-loopback' : 'enterprise';
    portalLinks = buildPortalLinks(effectiveBaseUrl);
    dopOidcExchanger = nextDopOidcExchanger;
    dopClient = nextDopClient;
    rmpClient = nextRmpClient;

    if (prevDopOidcExchanger) {
      try {
        prevDopOidcExchanger.dispose();
      } catch {
        // ignore
      }
    }
    if (prevRmpClient) {
      try {
        if (typeof prevRmpClient.dispose === 'function') prevRmpClient.dispose();
        else prevRmpClient.clearCache();
      } catch {
        // ignore
      }
    }
    brandClient.clearCache();
    profileCache.clear();
    for (const listener of configChangeListeners) {
      try {
        listener();
      } catch {
        // ignore
      }
    }
  }

  applyRuntimeConfig(config, hasConfigOverride);

  /** 底座晚于工作台就绪（或被撤回）时，用它公布网络区域的那一刻重算生效地址；区域没变则不动。 */
  function refreshNetworkZone() {
    if (disposed) return;
    const next = config.apiBaseUrl === '' ? networkZoneApiBaseUrl(getNetwork()) : '';
    if (next !== zoneBaseUrl) applyRuntimeConfig(config, hasConfigOverride);
  }

  function getRuntimeConfig() {
    const net = getNetwork();
    return {
      ok: true,
      config: {
        enabled: config.enabled,
        apiBaseUrl: effectiveBaseUrl,
        authMode: 'iam',
        requestTimeoutMs: config.requestTimeoutMs,
      },
      placeholderApiBaseUrl: PLACEHOLDER_API_BASE_URL,
      configSource,
      inheritedSource,
      inheritedApiBaseUrl: inheritedConfig.apiBaseUrl,
      inheritedEnvKey,
      hasOverride: hasConfigOverride,
      isLoopbackEndpoint,
      endpointKind,
      networkZone: typeof net?.zone === 'string' ? net.zone : null,
    };
  }

  async function updateRuntimeConfig(patch = {}) {
    if (disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用');
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '连接配置请求体必须为对象');
    }
    if (patch.resetToDefault === true) {
      runtimeConfigStore?.clearOverride?.();
      applyRuntimeConfig(inheritedConfig, false);
      return getRuntimeConfig();
    }
    let validated;
    try {
      validated = validateConfig({
        enabled: config.enabled,
        apiBaseUrl: patch.apiBaseUrl !== undefined ? patch.apiBaseUrl : config.apiBaseUrl,
        requestTimeoutMs: patch.requestTimeoutMs !== undefined
          ? Number(patch.requestTimeoutMs)
          : config.requestTimeoutMs,
      });
    } catch (err) {
      throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, err.message, { upstream: 'runtime-config' });
    }
    runtimeConfigStore?.writeOverride?.(validated);
    applyRuntimeConfig(validated, true);
    return getRuntimeConfig();
  }

  async function loadCachedProfile(sessionKey, { refresh = false, signal } = {}) {
    const cached = profileCache.get(sessionKey);
    if (!refresh && cached && cached.expiresAtMs > now()) {
      return cached.profile;
    }
    const profile = await dopClient.getMyProfile({ signal });
    profileCache.set(sessionKey, {
      expiresAtMs: now() + PROFILE_CACHE_TTL_MS,
      profile,
    });
    return profile;
  }

  async function resolvePreferenceUserKey(authState, { profile = null, fetchIfMissing = true, signal } = {}) {
    if (!authState?.ready) return 'default';
    if (profile?.loginCode) return profile.loginCode;
    const cached = profileCache.get(authState.sessionKey);
    if (cached && cached.expiresAtMs > now() && cached.profile?.loginCode) {
      return cached.profile.loginCode;
    }
    if (fetchIfMissing) {
      try {
        const loaded = await loadCachedProfile(authState.sessionKey, { refresh: false, signal });
        if (loaded?.loginCode) return loaded.loginCode;
      } catch {
        // profile 不可达时按 sessionKey 隔离回退
      }
    }
    return authState.sessionKey;
  }

  function trackController() {
    const ac = new AbortController();
    activeControllers.add(ac);
    return {
      controller: ac,
      release() {
        activeControllers.delete(ac);
      },
    };
  }

  function resolveActiveTeam(profile, preferences) {
    const teams = Array.isArray(profile?.teams) ? profile.teams : [];
    if (teams.length === 0) return null;
    const pickedId = typeof preferences?.activeTeamId === 'string' ? preferences.activeTeamId.trim() : '';
    if (pickedId) {
      const matched = teams.find((t) => t.id === pickedId);
      if (matched) return matched;
    }
    const defaultId = typeof profile?.defaultTeamId === 'string' ? profile.defaultTeamId.trim() : '';
    if (defaultId) {
      const def = teams.find((t) => t.id === defaultId);
      if (def) return def;
    }
    return teams[0] ?? null;
  }

  async function loadBrandProfile({ refresh = false, signal } = {}) {
    if (disposed || !config.enabled || !effectiveBaseUrl) {
      return DEFAULT_BRAND_PROFILE;
    }
    return brandClient.loadBrandProfile({ refresh, signal });
  }

  async function getBootstrap({ refresh = false } = {}) {
    if (disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用');
    }
    const started = now();
    const capabilities = cliBridge?.getCapabilities?.() ?? Object.freeze({
      devopsAvailable: false,
      giteeAvailable: false,
    });
    const authState = resolveAuthSession({ allowSignedOut: true });

    if (!authState.ready) {
      const [prefs, brandProfile] = await Promise.all([
        preferencesStore.get('default').catch(() => DEFAULT_PREFERENCES),
        loadBrandProfile({ refresh }).catch(() => DEFAULT_BRAND_PROFILE),
      ]);
      return {
        ok: true,
        ready: false,
        reason: authState.reason,
        apiBaseUrl: effectiveBaseUrl,
        configSource,
        inheritedEnvKey,
        hasConfigOverride,
        isLoopbackEndpoint,
        endpointKind,
        authMode: 'iam',
        authState: authState.reason === ERROR_CODES.CONFIG_MISSING ? 'unconfigured' : 'signed_out',
        profile: null,
        activeTeam: null,
        brand: getPublicBrandSummary(brandProfile),
        preferences: prefs,
        capabilities,
      };
    }

    const tracked = trackController();
    let profile = null;
    let profileError = null;
    let brandProfile = DEFAULT_BRAND_PROFILE;
    try {
      const [profRes, brandRes] = await Promise.allSettled([
        loadCachedProfile(authState.sessionKey, { refresh, signal: tracked.controller.signal }),
        loadBrandProfile({ refresh, signal: tracked.controller.signal }),
      ]);
      if (profRes.status === 'fulfilled') {
        profile = profRes.value;
      } else {
        const env = toErrorEnvelope(profRes.reason, { endpointKind });
        profileError = env.error;
      }
      if (brandRes.status === 'fulfilled' && brandRes.value) {
        brandProfile = brandRes.value;
      }
    } catch (err) {
      const env = toErrorEnvelope(err, { endpointKind });
      profileError = env.error;
    } finally {
      tracked.release();
    }

    const userKey = await resolvePreferenceUserKey(authState, { profile, fetchIfMissing: false });
    const rawPreferences = await preferencesStore.get(userKey);
    const activeTeam = resolveActiveTeam(profile, rawPreferences);
    const effectiveTeamId = activeTeam?.id ?? rawPreferences.activeTeamId ?? '';
    const preferences = effectiveTeamId !== rawPreferences.activeTeamId
      ? Object.freeze({ ...rawPreferences, activeTeamId: effectiveTeamId })
      : rawPreferences;
    const brand = getPublicBrandSummary(brandProfile);

    logger?.('workbench.bootstrap.loaded', {
      authMode: 'iam',
      isLoopbackEndpoint,
      durationMs: Math.max(0, now() - started),
    });

    if (!profile && profileError) {
      return {
        ok: true,
        ready: false,
        reason: profileError.code,
        error: profileError,
        apiBaseUrl: effectiveBaseUrl,
        configSource,
        inheritedEnvKey,
        hasConfigOverride,
        isLoopbackEndpoint,
        endpointKind,
        authMode: 'iam',
        authState: profileError.code === ERROR_CODES.UPSTREAM_AUTH_DENIED ? 'denied' : 'degraded',
        profile: null,
        activeTeam: null,
        brand,
        preferences,
        capabilities,
      };
    }

    return {
      ok: true,
      ready: true,
      reason: null,
      apiBaseUrl: effectiveBaseUrl,
      configSource,
      inheritedEnvKey,
      hasConfigOverride,
      isLoopbackEndpoint,
      endpointKind,
      authMode: 'iam',
      authState: 'ready',
      profile,
      activeTeam,
      brand,
      preferences,
      capabilities,
    };
  }

  async function savePreferences(patch) {
    if (disposed) {
      throw new WorkbenchError(ERROR_CODES.UNAVAILABLE, 'DOP 工作台插件已停用');
    }
    let userKey = 'default';
    try {
      const authState = resolveAuthSession({ allowSignedOut: true });
      if (authState.ready) {
        userKey = await resolvePreferenceUserKey(authState);
      }
    } catch {
      userKey = 'default';
    }
    const saved = await preferencesStore.save(userKey, patch);
    return { ok: true, preferences: saved };
  }

  function onConfigChange(listener) {
    if (typeof listener !== 'function') return () => {};
    configChangeListeners.add(listener);
    return () => configChangeListeners.delete(listener);
  }

  function onDispose(listener) {
    if (typeof listener !== 'function') return () => {};
    disposeListeners.add(listener);
    return () => disposeListeners.delete(listener);
  }

  function dispose() {
    disposed = true;
    for (const ac of activeControllers) {
      ac.abort(new Error('WORKBENCH_DISPOSED'));
    }
    activeControllers.clear();
    for (const listener of disposeListeners) {
      try {
        listener();
      } catch {
        // ignore
      }
    }
    profileCache.clear();
    brandClient.clearCache();
    dopOidcExchanger?.dispose?.();
    if (typeof rmpClient.dispose === 'function') rmpClient.dispose();
    else rmpClient.clearCache();
  }

  function resolveEkbUserId() {
    if (effectiveEkbConfig.userId) return effectiveEkbConfig.userId;
    const auth = resolveAuthSession({ allowSignedOut: true });
    if (auth.ready) {
      const p = auth.session?.principal;
      const fromSession = String(
        p?.email || p?.preferred_username || p?.loginCode || p?.subject || auth.session?.subject || '',
      ).trim();
      if (fromSession) return fromSession;
      const cachedProfile = profileCache.get(auth.sessionKey)?.profile;
      const fromProfile = String(cachedProfile?.loginCode ?? '').trim();
      if (fromProfile) return fromProfile;
    }
    return 'heluo-forge';
  }

  async function resolveOptionalToken() {
    try {
      const auth = resolveAuthSession({ allowSignedOut: true });
      if (!auth.ready) return '';
      return await resolveDopToken();
    } catch {
      return '';
    }
  }

  return Object.freeze({
    get apiBaseUrl() {
      return effectiveBaseUrl;
    },
    get configuredApiBaseUrl() {
      return config.apiBaseUrl;
    },
    get requestTimeoutMs() {
      return config.requestTimeoutMs;
    },
    get ekbConfig() {
      return effectiveEkbConfig;
    },
    get isLoopbackEndpoint() {
      return isLoopbackEndpoint;
    },
    get endpointKind() {
      return endpointKind;
    },
    get portalLinks() {
      return portalLinks;
    },
    get dopClient() {
      return dopClient;
    },
    get rmpClient() {
      return rmpClient;
    },
    get disposed() {
      return disposed;
    },
    fetchImpl,
    resolveEkbUserId,
    resolveOptionalToken,
    loadBrandProfile,
    preferencesStore,
    runtimeConfigStore,
    assertActive,
    resolveAuthSession,
    loadCachedProfile,
    trackController,
    getBootstrap,
    getRuntimeConfig,
    updateRuntimeConfig,
    savePreferences,
    onConfigChange,
    onDispose,
    refreshNetworkZone,
    dispose,
  });
}
