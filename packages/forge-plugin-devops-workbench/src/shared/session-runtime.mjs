/**
 * `@heluo/forge-plugin-devops-workbench` 核心运行时与会话状态轴（CORP-DSH-ENG-003 P2）。
 *
 * 职责边界：
 *   1. 唯一持有工作台可写运行状态（config/endpoint/IAM 会话键/profile 缓存/活跃 AbortController/dispose）；
 *   2. 托管统一 IAM Token 解析（无参调用 ctx.iam.getAccessToken()）、DOP/RMP 底层客户端实例生命周期；
 *   3. 暴露 getBootstrap / getRuntimeConfig / updateRuntimeConfig / savePreferences 及受控端口供 domains 消费，
 *      自身绝不反向导入任何业务域模块。
 */
import { isLoopbackUrl, networkZoneApiBaseUrl, PLACEHOLDER_API_BASE_URL, validateConfig } from './config.mjs';
import { createDopClient } from './dop-client.mjs';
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

  let dopClient;
  let rmpClient;

  function applyRuntimeConfig(nextCfg, nextOverride) {
    const nextHasOverride = Boolean(nextOverride);
    // 已配置的地址原样保留（本机覆写、插件配置、环境变量），没有配置地址时才取网络区域入口。
    const nextZoneBaseUrl = nextCfg.apiBaseUrl === '' ? networkZoneApiBaseUrl(getNetwork()) : '';
    const nextEffectiveBaseUrl = nextZoneBaseUrl === '' ? nextCfg.apiBaseUrl : nextZoneBaseUrl;
    const nextDopClient = createDopClient({
      apiBaseUrl: nextEffectiveBaseUrl,
      requestTimeoutMs: nextCfg.requestTimeoutMs,
      getToken: resolveRawToken,
      fetchImpl,
      logger,
    });
    const nextRmpClient = createRmpClient({
      apiBaseUrl: nextEffectiveBaseUrl,
      requestTimeoutMs: nextCfg.requestTimeoutMs,
      getSsoToken: resolveRawToken,
      fetchImpl,
      now,
      logger,
    });

    const prevRmpClient = rmpClient;
    config = nextCfg;
    hasConfigOverride = nextHasOverride;
    zoneBaseUrl = nextZoneBaseUrl;
    effectiveBaseUrl = nextEffectiveBaseUrl;
    configSource = zoneBaseUrl !== '' ? 'network-zone' : hasConfigOverride ? 'local-override' : inheritedSource;
    isLoopbackEndpoint = isLoopbackUrl(effectiveBaseUrl);
    endpointKind = isLoopbackEndpoint ? 'local-loopback' : 'enterprise';
    portalLinks = buildPortalLinks(effectiveBaseUrl);
    dopClient = nextDopClient;
    rmpClient = nextRmpClient;

    if (prevRmpClient) {
      try {
        if (typeof prevRmpClient.dispose === 'function') prevRmpClient.dispose();
        else prevRmpClient.clearCache();
      } catch {
        // ignore
      }
    }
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
      const prefs = await preferencesStore.get('default').catch(() => DEFAULT_PREFERENCES);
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
        preferences: prefs,
        capabilities,
      };
    }

    const tracked = trackController();
    let profile = null;
    let profileError = null;
    try {
      profile = await loadCachedProfile(authState.sessionKey, { refresh, signal: tracked.controller.signal });
    } catch (err) {
      const env = toErrorEnvelope(err, { endpointKind });
      profileError = env.error;
    } finally {
      tracked.release();
    }

    const userKey = await resolvePreferenceUserKey(authState, { profile, fetchIfMissing: false });
    const preferences = await preferencesStore.get(userKey);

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
        preferences,
        capabilities,
      };
    }

    return {
      ok: true,
      ready: true,
      reason: null,
      apiBaseUrl: config.apiBaseUrl,
      configSource,
      inheritedEnvKey,
      hasConfigOverride,
      isLoopbackEndpoint,
      endpointKind,
      authMode: 'iam',
      authState: 'ready',
      profile,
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
    if (typeof rmpClient.dispose === 'function') rmpClient.dispose();
    else rmpClient.clearCache();
  }

  return Object.freeze({
    get apiBaseUrl() {
      return effectiveBaseUrl;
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
