/**
 * The environment the shell hands its children: resolved from the login shell
 * at most once per boot (`shell-env.mjs` does the reading), and the profile
 * directory as that environment places it. Shared by every stage that starts
 * something, so no two of them resolve it twice.
 *
 * One environment per boot, made by `shell.mjs` and shared by every controller.
 */
import { resolve } from 'node:path';

const LOGIN_ENV_REFRESH_DELAY_MS = 5_000;

/**
 * @param {object} options the shell's: `env`, `resolveEnv`, `envSource`, `refreshEnv`, `envRefreshDelayMs`, `profileDir`, `resolveProfileDir`
 */
export function createEnvironment(options) {
  let resolvedEnv = options.env ?? null;
  let envPromise = null;
  let envRefresh = null;
  let envRefreshTimer = null;

  /** Idempotent async environment resolver shared across boot and retry flows. */
  async function ensureEnv() {
    if (resolvedEnv !== null) return resolvedEnv;
    if (typeof options.resolveEnv !== 'function') {
      resolvedEnv = options.env ?? {};
      return resolvedEnv;
    }
    if (envPromise === null) {
      envPromise = Promise.resolve()
        .then(() => options.resolveEnv())
        .then((resolved) => {
          resolvedEnv = resolved;
          return resolved;
        })
        .catch((error) => {
          envPromise = null;
          throw error;
        });
    }
    return envPromise;
  }

  /**
   * The login shell asked again. One asking serves whoever asks while it is
   * under way. Null when there is nobody to ask or the shell said nothing, and
   * then the environment of this start is all there is.
   */
  function refreshEnv() {
    if (typeof options.refreshEnv !== 'function') return Promise.resolve(null);
    if (envRefresh === null) {
      envRefresh = Promise.resolve()
        .then(() => {
          clearTimeout(envRefreshTimer);
          envRefreshTimer = null;
          return options.refreshEnv();
        })
        .catch(() => null)
        .finally(() => {
          envRefresh = null;
        });
    }
    return envRefresh;
  }

  /**
   * Once the workspace is up, the login shell is asked again where this start
   * used its kept answer, so that the next start finds a fresh one. The
   * environment of the running workspace is not touched: a start keeps what it
   * began with. It happens once a start, a moment after the page has loaded.
   */
  function scheduleLoginEnvRefresh() {
    if (envRefresh !== null || envRefreshTimer !== null || typeof options.refreshEnv !== 'function') return;
    if (options.envSource?.() !== 'cache') return;
    const timer = setTimeout(() => {
      envRefreshTimer = null;
      void refreshEnv();
    }, options.envRefreshDelayMs ?? LOGIN_ENV_REFRESH_DELAY_MS);
    timer.unref?.();
    envRefreshTimer = timer;
  }

  function stopLoginEnvRefresh() {
    if (envRefreshTimer === null) return;
    clearTimeout(envRefreshTimer);
    envRefreshTimer = null;
  }

  function resolvedProfileDir() {
    const resolver = options.resolveProfileDir ?? options.driver?.resolveProfileDir;
    const directory = (resolvedEnv === null ? undefined : resolver?.(resolvedEnv)) ?? options.profileDir ?? options.driver?.profileDir;
    return typeof directory === 'string' && directory !== '' ? resolve(directory) : directory;
  }

  return { ensureEnv, refreshEnv, scheduleLoginEnvRefresh, stopLoginEnvRefresh, resolvedProfileDir };
}
