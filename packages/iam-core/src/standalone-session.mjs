import { createCallbackManager } from './callback-listener.mjs';
import { isConfigured, validateConfig } from './config.mjs';
import { IamError } from './errors.mjs';
import {
  buildAuthorizationUrl,
  createPkce,
  exchangeCode,
  fetchJson,
  loadMetadata,
  parseCallbackUrl,
  randomToken,
  refreshTokens,
  revokeSessionToken,
  safeStateEqual,
  verifyIdToken,
} from './oidc.mjs';
import { isAccessExpired, isRefreshUsable, shouldRefresh, summarizeGrant } from './record.mjs';
import { createView, initialState, transition } from './state.mjs';
import { assertTokenStore, createMemoryTokenStore } from './token-store.mjs';
import { fetchUserInfo, normalizeProfileFields, projectUserInfo } from './userinfo.mjs';

const DEFAULT_SKEW_SECONDS = 60;

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.includes('@') ? trimmed : null;
}

function extractCanonicalEmail(claims, profile) {
  return normalizeEmail(profile?.email)
    ?? normalizeEmail(claims?.email)
    ?? normalizeEmail(claims?.preferred_username)
    ?? normalizeEmail(claims?.upn)
    ?? null;
}

function isTransientNetworkError(error) {
  if (error?.code === 'IAM_UNREACHABLE') return true;
  const status = error?.details?.status;
  return error?.code === 'IAM_HTTP_ERROR' && (status === 408 || status === 429 || (status >= 500 && status <= 599));
}

/**
 * Standalone, zero-DSH IAM session controller for the independent desktop app.
 * Encapsulates OIDC Discovery, Authorization Code + PKCE S256, temporary
 * loopback callback listening, token refresh/revocation, and pluggable TokenStore.
 */
export function createStandaloneIamSession(rawConfig = {}, {
  tokenStore = createMemoryTokenStore(),
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  callbackManagerFactory = createCallbackManager,
  onViewChange,
} = {}) {
  assertTokenStore(tokenStore);

  const checked = validateConfig(rawConfig);
  if ('issues' in checked) {
    const reasons = checked.issues.map(({ path, message }) => `${path.join('.') || 'config'}: ${message}`).join('; ');
    throw new IamError('IAM_CONFIG_INVALID', `IAM configuration is invalid: ${reasons}`, {
      issues: checked.issues,
    });
  }

  const config = checked.value;
  const { ok: configured, missing } = isConfigured(config);
  const skewSeconds = config.refreshSkewSeconds ?? DEFAULT_SKEW_SECONDS;
  const timeoutMs = config.httpTimeoutMs ?? 10_000;
  const profileFields = normalizeProfileFields(config.profileFields);

  let currentState = configured ? 'signed-out' : 'unconfigured';
  let currentGrant = null;
  let currentProfile = null;
  let currentCanonicalEmail = null;
  let currentError = null;
  let cachedMetadata = null;
  let activeAttempt = null;
  let signInStarting = false;
  let refreshFlight = null;
  let sessionGeneration = 0;
  let callbackManager = null;

  function view() {
    const base = configured
      ? createView(currentState, {
          configured,
          loginPresentation: 'desktop',
          error: currentError,
          principal: currentGrant?.subject ?? null,
          accessExpiresAt: currentGrant?.accessExpiresAt ?? null,
          refreshExpiresAt: currentGrant?.refreshExpiresAt ?? null,
          renewal: currentGrant ? (isRefreshUsable(currentGrant, now()) ? 'active' : 'none') : 'none',
        })
      : initialState(false, missing);

    return {
      ...base,
      canonicalEmail: currentCanonicalEmail,
      profile: currentProfile,
      isPersistentStore: tokenStore.isPersistent !== false,
    };
  }

  function notify() {
    onViewChange?.(view());
  }

  async function ensureMetadata(signal) {
    if (cachedMetadata) return cachedMetadata;
    cachedMetadata = await loadMetadata(config, { fetchImpl, timeoutMs, signal });
    return cachedMetadata;
  }

  async function hydrate() {
    if (!configured) {
      currentState = 'unconfigured';
      notify();
      return view();
    }
    try {
      const stored = await tokenStore.read();
      if (!stored) {
        currentGrant = null;
        currentState = 'signed-out';
        currentError = null;
        notify();
        return view();
      }
      currentGrant = stored;
      currentCanonicalEmail = extractCanonicalEmail(null, { email: stored.email }) ?? currentCanonicalEmail;
      if (isAccessExpired(stored, now())) {
        currentState = isRefreshUsable(stored, now()) ? 'expired' : 'signed-out';
        if (currentState === 'signed-out') {
          currentGrant = null;
          await tokenStore.clear();
        }
      } else {
        currentState = 'ready';
      }
      currentError = null;
      notify();
      return view();
    } catch (error) {
      currentGrant = null;
      currentState = 'error';
      currentError = error?.code ?? 'IAM_CREDENTIALS_UNAVAILABLE';
      notify();
      return view();
    }
  }

  async function completeCallback(reqUrl, attempt) {
    const parsed = parseCallbackUrl(reqUrl);
    if (!safeStateEqual(parsed.state, attempt.state)) {
      throw new IamError('IAM_STATE_MISMATCH', 'OIDC callback state mismatch');
    }
    if (parsed.iss && parsed.iss !== attempt.metadata.issuer) {
      throw new IamError('IAM_CALLBACK_ISSUER', 'OIDC callback issuer mismatch');
    }

    const token = await exchangeCode({
      tokenEndpoint: attempt.metadata.tokenEndpoint,
      code: parsed.code,
      codeVerifier: attempt.pkce.verifier,
      redirectUri: attempt.redirectUri,
      clientId: config.clientId,
      resource: config.gatewayResource || undefined,
      fetchImpl,
      timeoutMs,
    });

    if (attempt.cancelled) {
      throw new IamError('IAM_ATTEMPT_CANCELLED', 'IAM sign-in attempt was cancelled');
    }
    if (!token.idToken) {
      throw new IamError('IAM_ID_TOKEN_INVALID', 'ID token is required');
    }
    const jwks = await fetchJson(attempt.metadata.jwksUri, { fetchImpl, timeoutMs });
    if (attempt.cancelled) {
      throw new IamError('IAM_ATTEMPT_CANCELLED', 'IAM sign-in attempt was cancelled');
    }
    const claims = verifyIdToken(token.idToken, {
      jwks,
      issuer: attempt.metadata.issuer,
      clientId: config.clientId,
      nonce: attempt.nonce,
      accessToken: token.accessToken,
      now: now(),
      skewSeconds,
    });

    let profile;
    if (attempt.metadata.userInfoEndpoint && Object.keys(profileFields).length > 0) {
      try {
        const rawUserInfo = await fetchUserInfo({
          userInfoEndpoint: attempt.metadata.userInfoEndpoint,
          accessToken: token.accessToken,
          fetchImpl,
          timeoutMs,
        });
        profile = projectUserInfo(rawUserInfo, profileFields);
      } catch {
        profile = undefined;
      }
    }

    if (attempt.cancelled) {
      throw new IamError('IAM_ATTEMPT_CANCELLED', 'IAM sign-in attempt was cancelled');
    }

    const obtainedMs = now();
    const grant = {
      version: 1,
      issuer: attempt.metadata.issuer,
      subject: claims.sub,
      clientId: config.clientId,
      ...(token.refreshToken ? { refreshToken: token.refreshToken } : {}),
      scope: token.scope ?? config.scopes.join(' '),
      obtainedAt: new Date(obtainedMs).toISOString(),
      accessToken: token.accessToken,
      accessExpiresAt: new Date(obtainedMs + token.expiresIn * 1000).toISOString(),
      ...(token.refreshExpiresIn
        ? { refreshExpiresAt: new Date(obtainedMs + token.refreshExpiresIn * 1000).toISOString() }
        : {}),
      ...(token.idToken ? { idToken: token.idToken } : {}),
      ...(config.gatewayResource ? { resource: config.gatewayResource } : {}),
      sessionInstanceId: randomToken(32),
    };

    const canonicalEmail = extractCanonicalEmail(claims, profile);
    await tokenStore.write(grant);
    currentGrant = grant;
    currentProfile = profile ?? null;
    currentCanonicalEmail = canonicalEmail;
    currentError = null;
    const next = transition(currentState, 'SIGN_IN_SUCCESS');
    currentState = next.ok ? next.state : 'ready';
    notify();
    return { ok: true, view: view(), canonicalEmail };
  }

  /**
   * Start an interactive OIDC + PKCE sign-in attempt.
   * Opens a temporary loopback listener unless redirectUri is explicitly fixed,
   * and returns `{ authorizationUrl, redirectUri, waitForCompletion, cancel }`.
   */
  async function beginSignIn({ openExternalUrl } = {}) {
    if (!configured) {
      throw new IamError('IAM_UNCONFIGURED', 'IAM configuration is incomplete', { missing });
    }
    if (activeAttempt || signInStarting) {
      throw new IamError('IAM_ATTEMPT_IN_PROGRESS', 'An IAM sign-in attempt is already active');
    }

    signInStarting = true;
    let metadata;
    try {
      metadata = await ensureMetadata();
    } finally {
      signInStarting = false;
    }

    const pkce = createPkce();
    const state = randomToken(32);
    const nonce = randomToken(32);
    const owner = {};
    let settleCompletion;
    let rejectCompletion;
    const completion = new Promise((resolve, reject) => {
      settleCompletion = resolve;
      rejectCompletion = reject;
    });

    let responseDoneResolve;
    const responseDone = new Promise((resolve) => {
      responseDoneResolve = resolve;
    });

    const attempt = {
      owner,
      metadata,
      pkce,
      state,
      nonce,
      redirectUri: config.redirectUri || '',
      cancelled: false,
      rejectCompletion,
      onCallback: async (req, res) => {
        try {
          const result = await completeCallback(req.url ?? '/', attempt);
          res.statusCode = 200;
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.end('<!doctype html><html><body><p>Sign-in completed. You can close this window.</p></body></html>');
          responseDoneResolve();
          if (activeAttempt === attempt) activeAttempt = null;
          await callbackManager?.release(owner, responseDone);
          settleCompletion(result);
        } catch (error) {
          res.statusCode = 400;
          res.setHeader('content-type', 'text/plain; charset=utf-8');
          res.end('Sign-in failed');
          responseDoneResolve();
          if (activeAttempt === attempt) activeAttempt = null;
          await callbackManager?.release(owner, responseDone);
          if (!attempt.cancelled) {
            currentState = 'error';
            currentError = error?.code ?? 'IAM_AUTHORIZATION_ERROR';
            notify();
          }
          rejectCompletion(error);
        }
      },
    };
    activeAttempt = attempt;

    const next = transition(currentState, 'SIGN_IN');
    if (next.ok) {
      currentState = next.state;
      currentError = null;
      notify();
    }

    if (!callbackManager) {
      callbackManager = callbackManagerFactory({
        port: typeof config.callbackPort === 'number' ? config.callbackPort : 0,
        address: config.callbackAddress ?? 'auto',
        path: config.redirectPath,
        responseTimeoutMs: timeoutMs,
        handler: async (req, res) => {
          const current = activeAttempt;
          if (!current?.onCallback) {
            res.statusCode = 400;
            res.setHeader('content-type', 'text/plain; charset=utf-8');
            res.end('No active sign-in attempt');
            return;
          }
          await current.onCallback(req, res);
        },
      });
    }

    try {
      const origin = await callbackManager.ensure(owner);
      attempt.redirectUri = config.redirectUri || `${origin}${config.redirectPath}`;
    } catch (error) {
      if (activeAttempt === attempt) activeAttempt = null;
      currentState = 'error';
      currentError = error?.code ?? 'IAM_CALLBACK_BIND_FAILED';
      notify();
      throw error;
    }

    const authorizationUrl = buildAuthorizationUrl({
      authorizationEndpoint: metadata.authorizationEndpoint,
      clientId: config.clientId,
      redirectUri: attempt.redirectUri,
      scopes: config.scopes,
      state,
      nonce,
      codeChallenge: pkce.challenge,
      resource: config.gatewayResource || undefined,
    });

    if (typeof openExternalUrl === 'function') {
      try {
        await openExternalUrl(authorizationUrl);
      } catch (error) {
        attempt.cancelled = true;
        if (activeAttempt === attempt) activeAttempt = null;
        responseDoneResolve();
        await callbackManager?.release(owner);
        currentState = 'error';
        currentError = error?.code ?? 'IAM_AUTHORIZATION_ERROR';
        notify();
        throw error;
      }
    }

    const cancel = async () => {
      if (attempt.cancelled) return;
      attempt.cancelled = true;
      if (activeAttempt === attempt) activeAttempt = null;
      responseDoneResolve();
      await callbackManager?.release(owner);
      const cancelledNext = transition(currentState, 'CANCEL');
      currentState = cancelledNext.ok ? cancelledNext.state : 'signed-out';
      currentError = null;
      notify();
      rejectCompletion(new IamError('IAM_ATTEMPT_CANCELLED', 'IAM sign-in attempt was cancelled'));
    };

    return {
      authorizationUrl,
      redirectUri: attempt.redirectUri,
      waitForCompletion: () => completion,
      cancel,
    };
  }

  /**
   * Ensure a valid access token is available, refreshing single-flight if needed.
   * Fails closed on revoked/expired refresh tokens or unreachable IAM.
   */
  async function ensureValidToken({ forceRefresh = false } = {}) {
    if (!currentGrant) {
      throw new IamError('IAM_NOT_SIGNED_IN', 'No active IAM grant');
    }
    if (!forceRefresh && !shouldRefresh(currentGrant, now(), skewSeconds) && !isAccessExpired(currentGrant, now())) {
      return currentGrant.accessToken;
    }
    if (!isRefreshUsable(currentGrant, now())) {
      currentState = 'signed-out';
      currentGrant = null;
      await tokenStore.clear();
      notify();
      throw new IamError('IAM_REAUTH_REQUIRED', 'IAM refresh token is no longer usable');
    }
    if (refreshFlight) return refreshFlight;

    const flightGen = sessionGeneration;
    refreshFlight = (async () => {
      try {
        const metadata = await ensureMetadata();
        const refreshed = await refreshTokens({
          tokenEndpoint: metadata.tokenEndpoint,
          refreshToken: currentGrant.refreshToken,
          clientId: config.clientId,
          resource: config.gatewayResource || undefined,
          fetchImpl,
          timeoutMs,
        });
        if (sessionGeneration !== flightGen || !currentGrant) {
          throw new IamError('IAM_REAUTH_REQUIRED', 'IAM session was signed out during refresh');
        }
        const obtainedMs = now();
        const updated = {
          ...currentGrant,
          accessToken: refreshed.accessToken,
          accessExpiresAt: new Date(obtainedMs + refreshed.expiresIn * 1000).toISOString(),
          refreshToken: refreshed.refreshToken ?? currentGrant.refreshToken,
          ...(refreshed.refreshExpiresIn
            ? { refreshExpiresAt: new Date(obtainedMs + refreshed.refreshExpiresIn * 1000).toISOString() }
            : {}),
          ...(refreshed.idToken ? { idToken: refreshed.idToken } : {}),
          obtainedAt: new Date(obtainedMs).toISOString(),
        };
        await tokenStore.write(updated);
        currentGrant = updated;
        currentState = 'ready';
        currentError = null;
        notify();
        return updated.accessToken;
      } catch (error) {
        if (sessionGeneration !== flightGen) {
          throw error;
        }
        if (isTransientNetworkError(error)) {
          currentState = 'unreachable';
          currentError = error.code;
          notify();
          throw error;
        }
        currentGrant = null;
        currentProfile = null;
        currentCanonicalEmail = null;
        currentState = 'signed-out';
        currentError = error?.code ?? 'IAM_REAUTH_REQUIRED';
        await tokenStore.clear();
        notify();
        throw error;
      } finally {
        refreshFlight = null;
      }
    })();

    return refreshFlight;
  }

  async function signOut({ revokeRemote = true } = {}) {
    sessionGeneration += 1;
    const previous = currentGrant;
    currentGrant = null;
    currentProfile = null;
    currentCanonicalEmail = null;
    currentError = null;
    currentState = configured ? 'signed-out' : 'unconfigured';
    await tokenStore.clear();
    notify();

    if (revokeRemote && previous) {
      try {
        const metadata = await ensureMetadata();
        if (metadata.revocationEndpoint) {
          return await revokeSessionToken({
            revocationMode: config.revocationMode,
            revocationEndpoint: metadata.revocationEndpoint,
            accessToken: previous.accessToken,
            refreshToken: previous.refreshToken,
            clientId: config.clientId,
            fetchImpl,
            timeoutMs,
          });
        }
      } catch {
        return { state: 'unknown', code: 'IAM_REVOKE_UNREACHABLE' };
      }
    }
    return { state: 'ok' };
  }

  async function dispose() {
    sessionGeneration += 1;
    if (activeAttempt) {
      activeAttempt.cancelled = true;
      activeAttempt.rejectCompletion?.(new IamError('IAM_ATTEMPT_CANCELLED', 'IAM session was disposed'));
      activeAttempt = null;
    }
    await callbackManager?.close();
    callbackManager = null;
  }

  return {
    config,
    hydrate,
    view,
    summarize: () => summarizeGrant(currentGrant),
    beginSignIn,
    ensureValidToken,
    signOut,
    dispose,
  };
}
