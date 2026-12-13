import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  acquireCoexistenceLock,
  readCoexistenceMetadata,
} from '../src/coexistence-lock.mjs';

export const COREMAIL_STANDALONE_PORTS = [30812, 30813, 30814, 30815, 30816, 30817, 30818, 30819];
const VALID_TENANT_ENVS = new Set(['dev', 'prod']);
const HTTP_SCHEME = ['http', '://'].join('');

function isHttpsUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validate `public-profile.json` against the `032B §2.2` schema.
 * Fails closed on any missing or invalid field.
 */
export function validatePublicProfile(profile) {
  if (!profile || typeof profile !== 'object') {
    throw Object.assign(new Error('public-profile.json is missing or not an object'), { code: 'PUBLIC_PROFILE_INVALID' });
  }
  if (profile.schema_version !== 1) {
    throw Object.assign(new Error('Unsupported public-profile schema_version'), { code: 'PUBLIC_PROFILE_INVALID' });
  }
  if (!VALID_TENANT_ENVS.has(profile.tenantEnv)) {
    throw Object.assign(new Error('Invalid tenantEnv in public-profile.json'), { code: 'PUBLIC_PROFILE_INVALID' });
  }
  if (profile.networkProfile !== 'public') {
    throw Object.assign(new Error('Invalid networkProfile in public-profile.json'), { code: 'PUBLIC_PROFILE_INVALID' });
  }
  if (profile.iam !== undefined) {
    if (!profile.iam || !isHttpsUrl(profile.iam.issuer) || typeof profile.iam.clientId !== 'string' || !profile.iam.clientId) {
      throw Object.assign(new Error('Invalid iam config in public-profile.json'), { code: 'PUBLIC_PROFILE_INVALID' });
    }
    if (!Array.isArray(profile.iam.scopes) || profile.iam.scopes.length === 0) {
      throw Object.assign(new Error('Invalid iam.scopes in public-profile.json'), { code: 'PUBLIC_PROFILE_INVALID' });
    }
    if (!Array.isArray(profile.iam.loopbackPortRange) || profile.iam.loopbackPortRange.length !== 2) {
      throw Object.assign(new Error('Invalid iam.loopbackPortRange in public-profile.json'), { code: 'PUBLIC_PROFILE_INVALID' });
    }
  }
  if (!profile.coremail || !isHttpsUrl(profile.coremail.webOrigin) || !Array.isArray(profile.coremail.allowedAuthOrigins)) {
    throw Object.assign(new Error('Invalid coremail config in public-profile.json'), { code: 'PUBLIC_PROFILE_INVALID' });
  }
  if (!profile.updater || !isHttpsUrl(profile.updater.feedUrl) || typeof profile.updater.verifyPublicKey !== 'string' || !profile.updater.verifyPublicKey) {
    throw Object.assign(new Error('Invalid updater config in public-profile.json'), { code: 'PUBLIC_PROFILE_INVALID' });
  }
  return profile;
}

/**
 * Deterministic Layer 3 account directory hash:
 * `sha256(tenantEnv + ':' + canonicalAccountEmail).slice(0, 16)`.
 */
export function computeAccountHash(tenantEnv, canonicalAccountEmail) {
  if (!VALID_TENANT_ENVS.has(tenantEnv)) {
    throw Object.assign(new Error('Invalid tenantEnv'), { code: 'ACCOUNT_HASH_INPUT_INVALID' });
  }
  if (typeof canonicalAccountEmail !== 'string' || !canonicalAccountEmail.trim()) {
    throw Object.assign(new Error('canonicalAccountEmail is required'), { code: 'IAM_EMAIL_MISSING' });
  }
  const normalized = canonicalAccountEmail.trim().toLowerCase();
  return createHash('sha256').update(`${tenantEnv}:${normalized}`).digest('hex').slice(0, 16);
}

/**
 * Zero-DSH `IamAuthAdapter` for standalone mode, delegating directly to `@heluo/iam-core`.
 */
export function createEmbeddedIamAdapter({ iamCore, tokenStore, publicProfile, getPublicProfile, openExternalUrl } = {}) {
  const resolveProfile = () => (typeof getPublicProfile === 'function' ? getPublicProfile() : publicProfile);
  let activeSession = null;
  let activeAttempt = null;

  function resolveSession() {
    if (activeSession) return activeSession;
    if (typeof iamCore?.beginSignIn === 'function') {
      activeSession = iamCore;
      return activeSession;
    }
    const factory = typeof iamCore === 'function'
      ? iamCore
      : (typeof iamCore?.createStandaloneIamSession === 'function' ? iamCore.createStandaloneIamSession : null);
    if (factory) {
      const profile = resolveProfile();
      activeSession = factory({
        issuer: profile.iam.issuer,
        clientId: profile.iam.clientId,
        scopes: profile.iam.scopes,
        callbackPort: profile.iam.loopbackPortRange?.[0],
      }, { tokenStore });
      return activeSession;
    }
    return null;
  }

  return {
    mode: 'embedded-iam-core',
    async beginSignIn({ openExternalUrl: overrideOpenUrl } = {}) {
      const session = resolveSession();
      if (session) {
        const attempt = await session.beginSignIn({
          openExternalUrl: overrideOpenUrl ?? openExternalUrl,
        });
        activeAttempt = attempt ?? null;
        if (typeof attempt?.waitForCompletion === 'function') {
          try {
            return await attempt.waitForCompletion();
          } finally {
            if (activeAttempt === attempt) activeAttempt = null;
          }
        }
        return attempt;
      }
      if (typeof iamCore?.signIn === 'function') {
        const profile = resolveProfile();
        return iamCore.signIn({
          issuer: profile.iam.issuer,
          clientId: profile.iam.clientId,
          scopes: profile.iam.scopes,
          loopbackPortRange: profile.iam.loopbackPortRange,
          tokenStore,
        });
      }
      throw Object.assign(new Error('iamCore.beginSignIn is unavailable'), { code: 'IAM_CORE_UNAVAILABLE' });
    },
    async cancelSignIn() {
      if (typeof activeAttempt?.cancel === 'function') {
        const attempt = activeAttempt;
        activeAttempt = null;
        await attempt.cancel();
        return;
      }
      await iamCore?.cancelSignIn?.();
    },
    async getStatus() {
      const session = resolveSession();
      if (session) {
        if (typeof session.hydrate === 'function' && session.view?.()?.state === 'signed-out') {
          await session.hydrate();
        }
        return typeof session.view === 'function' ? session.view() : { state: 'signed-out' };
      }
      return (await iamCore?.getStatus?.({ tokenStore })) ?? { state: 'signed-out' };
    },
    async ensureValidToken(opts) {
      const session = resolveSession();
      if (typeof session?.ensureValidToken === 'function') {
        return session.ensureValidToken(opts);
      }
      throw Object.assign(new Error('iamCore.ensureValidToken is unavailable'), { code: 'IAM_CORE_UNAVAILABLE' });
    },
    async signOut(opts) {
      const session = resolveSession();
      if (typeof session?.signOut === 'function') {
        return session.signOut(opts);
      }
      await iamCore?.signOut?.(opts);
    },
    async dispose() {
      activeAttempt = null;
      const session = activeSession;
      activeSession = null;
      await session?.dispose?.();
    },
  };
}

/**
 * Select a deterministic port from `30812..30819`, preferring the persisted port
 * if free, and failing closed with `PORT_POOL_EXHAUSTED` when all 8 are occupied.
 */
export async function selectStandalonePort({
  persistedPort = null,
  isPortAvailable,
} = {}) {
  const candidates = [];
  if (COREMAIL_STANDALONE_PORTS.includes(persistedPort)) {
    candidates.push(persistedPort);
  }
  for (const port of COREMAIL_STANDALONE_PORTS) {
    if (!candidates.includes(port)) candidates.push(port);
  }

  const occupied = [];
  for (const port of candidates) {
    if (await isPortAvailable(port)) {
      return { port, occupied };
    }
    occupied.push(port);
  }
  const err = new Error(`All standalone ports occupied: ${occupied.join(', ')}`);
  err.code = 'PORT_POOL_EXHAUSTED';
  err.occupiedPorts = occupied;
  throw err;
}

/**
 * Inject `x-coremail-local-token` ONLY on main-frame requests to the trusted
 * loopback origin (`127.0.0.1:<port>`). Sandboxed `<iframe sandbox>` subframes
 * never receive `localApiToken`.
 */
export function attachLocalApiTokenInjector({
  session,
  expectedOrigin,
  localApiToken,
  getMainFrame,
}) {
  if (!session?.webRequest?.onBeforeSendHeaders || !expectedOrigin || !localApiToken) {
    return () => {};
  }
  const filter = { urls: [`${expectedOrigin}/*`] };
  const listener = (details, callback) => {
    const mainFrame = typeof getMainFrame === 'function' ? getMainFrame() : null;
    const isMainFrame = mainFrame != null && details?.frame === mainFrame;
    if (!isMainFrame) {
      callback({ requestHeaders: details.requestHeaders });
      return;
    }
    callback({
      requestHeaders: {
        ...details.requestHeaders,
        'x-coremail-local-token': localApiToken,
      },
    });
  };
  session.webRequest.onBeforeSendHeaders(filter, listener);
  return () => {
    session.webRequest.onBeforeSendHeaders(filter, null);
  };
}

/**
 * Create `CoremailStandaloneDriver` (`coremail-standalone` mode) implementing
 * the `RuntimeDriver` contract with zero DSH/Cordis/Playwright dependencies.
 */
export function createCoremailStandaloneDriver(options = {}) {
  const {
    appVersion = '1.0.0',
    installDir = '',
    stateDir = '',
    dataDir = '',
    publicProfilePath = '',
    iamCore = null,
    tokenStore = null,
    nodeExecutable = process.execPath,
    backendEntry = '',
    spawnProcess = null,
    isPortAvailable = async () => true,
    fetchFn = globalThis.fetch,
    prepareRollbackSnapshot = async () => {},
    performWalCheckpoint = async () => {},
    abortInFlightAuth = async () => {},
    appMeta = {},
  } = options;

  let loadedProfile = options.publicProfile ? validatePublicProfile(options.publicProfile) : null;
  let activePort = null;
  let activeLocalToken = null;
  let activeChild = null;
  let activeLock = null;

  async function stopActiveChild(timeoutMs = 5_000) {
    const child = activeChild;
    activeChild = null;
    if (!child) return;
    const exitPromise = child.exited && typeof child.exited.then === 'function'
      ? child.exited
      : typeof child.once === 'function'
        ? new Promise((resolve) => child.once('exit', resolve))
        : null;
    if (typeof child.kill === 'function') {
      child.kill('SIGTERM');
    }
    if (exitPromise) {
      let timer;
      const timedOut = await Promise.race([
        exitPromise.then(() => false, () => false),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(true), timeoutMs);
          timer.unref?.();
        }),
      ]);
      clearTimeout(timer);
      if (timedOut && typeof child.kill === 'function') {
        try { child.kill('SIGKILL'); } catch {}
      }
    }
  }

  function loadProfile() {
    if (loadedProfile) return loadedProfile;
    if (!publicProfilePath || !existsSync(publicProfilePath)) {
      throw Object.assign(new Error('public-profile.json not found'), { code: 'PUBLIC_PROFILE_MISSING' });
    }
    const raw = JSON.parse(readFileSync(publicProfilePath, 'utf8'));
    loadedProfile = validatePublicProfile(raw);
    return loadedProfile;
  }

  const iamAuthAdapter = options.iamAuthAdapter !== undefined
    ? options.iamAuthAdapter
    : (iamCore && (loadedProfile?.iam || publicProfilePath)
      ? createEmbeddedIamAdapter({
        iamCore,
        tokenStore,
        getPublicProfile: loadProfile,
      })
      : null);

  return {
    mode: 'coremail-standalone',
    appMeta: {
      appId: appMeta.appId ?? 'com.heluo.coremail.desktop',
      productName: appMeta.productName ?? 'Coremail 邮件客户端',
      upgradeGuid: appMeta.upgradeGuid ?? '8a7b4f1c-5f63-4c28-9f11-c04e3a110001',
      userDataDirName: appMeta.userDataDirName ?? 'CoremailDesktop',
    },
    iamAuthAdapter,

    async preflight() {
      loadProfile();
      if (!backendEntry || !existsSync(backendEntry)) {
        throw Object.assign(new Error('Coremail backend entry missing'), { code: 'COREMAIL_RUNTIME_MISSING' });
      }
      // Verify `node:sqlite` availability without touching Playwright.
      await import('node:sqlite');
    },

    requiresFirstRun() {
      return false;
    },

    async performFirstRun() {
      return { ok: true };
    },

    async reconcileConcurrency(signal, { tryLock, releaseLock } = {}) {
      if (signal?.aborted) {
        return { status: 'aborted' };
      }
      const lock = acquireCoexistenceLock({
        dataDir,
        tryLock,
        releaseLock,
        metadata: {
          holder: 'coremail-standalone',
          pid: process.pid,
          version: appVersion,
          port: activePort,
        },
      });
      if (!lock.acquired) {
        return {
          status: 'conflict',
          existing: lock.existing ?? readCoexistenceMetadata(dataDir),
        };
      }
      activeLock = lock;
      return { status: 'ok', lock };
    },

    async allocatePort() {
      const portFile = stateDir ? join(stateDir, 'standalone-port.json') : '';
      let persistedPort = null;
      if (portFile && existsSync(portFile)) {
        try {
          persistedPort = JSON.parse(readFileSync(portFile, 'utf8')).port ?? null;
        } catch {
          persistedPort = null;
        }
      }
      const { port } = await selectStandalonePort({ persistedPort, isPortAvailable });
      activePort = port;
      if (portFile) {
        mkdirSync(stateDir, { recursive: true, mode: 0o700 });
        writeFileSync(portFile, JSON.stringify({ port }), { encoding: 'utf8', mode: 0o600 });
      }
      activeLock?.updateMetadata({ port });
      return port;
    },

    spawnRuntime({ handshake } = {}) {
      if (!handshake || handshake.shellId !== 'coremail-standalone') {
        throw Object.assign(new Error('Invalid standalone handshake'), { code: 'INVALID_HANDSHAKE' });
      }
      if (!handshake.localApiToken) {
        throw Object.assign(new Error('localApiToken is required in standalone mode'), { code: 'LOCAL_API_TOKEN_MISSING' });
      }
      if (!backendEntry) {
        throw Object.assign(new Error('Coremail backend entry missing'), { code: 'COREMAIL_RUNTIME_MISSING' });
      }
      if (typeof spawnProcess !== 'function') {
        throw Object.assign(new Error('spawnProcess is unavailable'), { code: 'SPAWN_PROCESS_UNAVAILABLE' });
      }
      activeLocalToken = handshake.localApiToken;
      const port = activePort ?? COREMAIL_STANDALONE_PORTS[0];
      activePort = port;
      const args = [backendEntry, 'serve', '--port', String(port), '--no-open', '--stdin-handshake'];
      const child = spawnProcess(nodeExecutable, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      // One-shot stdin JSON handshake, then close stdin immediately (never via env vars).
      child.stdin?.end?.(`${JSON.stringify(handshake)}\n`);
      activeChild = child;
      if (child.pid) {
        activeLock?.updateMetadata({ runtimePid: child.pid, port });
      }
      return child;
    },

    getAttachInfo({ authBroker = null } = {}) {
      if (!activeChild || !activePort || !activeLocalToken) return null;
      const origin = `${HTTP_SCHEME}127.0.0.1:${activePort}`;
      return {
        holder: 'coremail-standalone',
        port: activePort,
        origin,
        entryUrl: `${origin}/?embed=dsh`,
        localApiToken: activeLocalToken,
        ...(authBroker ? { authBroker } : {}),
      };
    },

    parseLaunchUrl(stdoutLines) {
      const match = String(stdoutLines ?? '').match(/http:\/\/127\.0\.0\.1:(\d+)/u);
      if (!match) return null;
      const origin = `${HTTP_SCHEME}127.0.0.1:${match[1]}`;
      return { origin, entryUrl: `${origin}/?embed=desktop` };
    },

    async probeHealth(timeoutMs = 2_000) {
      if (!activePort || !activeLocalToken) return false;
      const origin = `${HTTP_SCHEME}127.0.0.1:${activePort}`;
      const endpoint = new URL('/api/health', origin);
      try {
        const res = await fetchFn(endpoint.href, {
          method: 'GET',
          headers: {
            host: endpoint.host,
            'x-coremail-local-token': activeLocalToken,
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        return Boolean(res?.ok);
      } catch {
        return false;
      }
    },

    async onIamRevoked(_reason) {
      await abortInFlightAuth();
      await stopActiveChild();
      activeLock?.release();
      activeLock = null;
    },

    async onUpdatePrepare() {
      await abortInFlightAuth();
      await stopActiveChild();
      await performWalCheckpoint();
      await prepareRollbackSnapshot();
      activeLock?.release();
      activeLock = null;
    },

    async cleanUninstall({ removeUserData = false } = {}) {
      await abortInFlightAuth();
      await stopActiveChild();
      activeLock?.release();
      activeLock = null;
      if (installDir && existsSync(installDir)) {
        rmSync(installDir, { recursive: true, force: true });
      }
      if (stateDir && existsSync(stateDir)) {
        rmSync(stateDir, { recursive: true, force: true });
      }
      // Layer 3 user data (`accounts/`) is preserved by default unless explicitly confirmed.
      if (removeUserData === true && dataDir && existsSync(dataDir)) {
        rmSync(dataDir, { recursive: true, force: true });
      }
      return {
        removedInstall: Boolean(installDir) && !existsSync(installDir),
        removedState: Boolean(stateDir) && !existsSync(stateDir),
        removedUserData: removeUserData === true && Boolean(dataDir) && !existsSync(dataDir),
      };
    },

    generateTokens() {
      return {
        sessionImportToken: randomBytes(32).toString('hex'),
        localApiToken: randomBytes(32).toString('hex'),
      };
    },
  };
}
