import { readdir, rm } from 'node:fs/promises';
import { flushCompileCache, getCompileCacheDir } from 'node:module';
import { join, posix, win32 } from 'node:path';

export const COMPILE_CACHE_VARIABLE = 'NODE_COMPILE_CACHE';
export const DISABLE_COMPILE_CACHE_VARIABLE = 'HELUO_DESKTOP_DISABLE_COMPILE_CACHE';
const CACHE_CHANNEL = 'heluo-compile-cache/1';

// Startup diagnostics never hold up navigation or shutdown. Neither side
// transmits a cache path, source, configuration or error message.
function send(peer, fields) {
  if (!peer.connected) return;
  try {
    peer.send({ channel: CACHE_CHANNEL, ...fields }, () => {});
  } catch { /* The other process may already have closed its IPC channel. */ }
}

export function reportHostStartup(ipc, hostModuleLoadUs, extra = {}) {
  const compileCacheEnabled = Boolean(getCompileCacheDir());
  const fields = { type: 'module-loaded', compileCacheEnabled, hostModuleLoadUs };
  if (Number.isSafeInteger(extra?.hostProcessInitMs) && extra.hostProcessInitMs >= 0) {
    fields.hostProcessInitMs = extra.hostProcessInitMs;
  }
  if (Number.isSafeInteger(extra?.hostHookSetupMs) && extra.hostHookSetupMs >= 0) {
    fields.hostHookSetupMs = extra.hostHookSetupMs;
  }
  send(ipc, fields);
  return compileCacheEnabled;
}

export function observeHostStartup(child, onLoaded, onFlush) {
  function detach() {
    child.off('message', receive);
    child.off('disconnect', detach);
  }
  function receive(message) {
    if (message?.channel !== CACHE_CHANNEL) return;
    const { type, compileCacheEnabled, hostModuleLoadUs, hostProcessInitMs, hostHookSetupMs, status, cacheFlushMs } = message;
    if (type === 'module-loaded' && onLoaded && typeof compileCacheEnabled === 'boolean'
        && Number.isSafeInteger(hostModuleLoadUs) && hostModuleLoadUs >= 0) {
      onLoaded({
        compileCacheEnabled,
        hostModuleLoadMs: hostModuleLoadUs / 1000,
        ...(Number.isSafeInteger(hostProcessInitMs) && hostProcessInitMs >= 0 ? { hostProcessInitMs } : {}),
        ...(Number.isSafeInteger(hostHookSetupMs) && hostHookSetupMs >= 0 ? { hostHookSetupMs } : {}),
      });
      onLoaded = null;
      if (!compileCacheEnabled) onFlush = null;
    } else if (type === 'cache-flushed' && onFlush && (status === 'ok' || status === 'failed')
        && Number.isSafeInteger(cacheFlushMs) && cacheFlushMs >= 0) {
      onFlush({ status, cacheFlushMs });
      onFlush = null;
    }
    if (!onLoaded && !onFlush) detach();
  }
  child.on('message', receive);
  child.once('disconnect', detach);
}

// Windows terminates the child without giving Node its normal exit-time flush.
export function requestCacheFlush(child) {
  send(child, { type: 'workspace-loaded' });
}

export function listenForCacheFlush(child, flush = flushCompileCache) {
  function detach() {
    child.off('message', receive);
    child.off('disconnect', detach);
  }
  function receive(message) {
    if (message?.channel !== CACHE_CHANNEL || message.type !== 'workspace-loaded') return;
    detach();
    const started = performance.now();
    let status = 'ok';
    try { flush(); } catch { status = 'failed'; }
    send(child, { type: 'cache-flushed', status, cacheFlushMs: Math.round(performance.now() - started) });
  }
  child.on('message', receive);
  child.once('disconnect', detach);
  return detach;
}

const WINDOWS_LOCAL_APP_DIR = 'HeluoWork';
const COMPILE_CACHE_DIR_NAME = 'node-compile-cache';
const WINDOWS_DRIVE_OR_UNC = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/u;

function readEnvValue(env, targetName) {
  if (!env || typeof env !== 'object') return '';
  if (typeof env[targetName] === 'string') return env[targetName];
  const lower = targetName.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower && typeof value === 'string') return value;
  }
  return '';
}

function sanitizeToken(value, fallback = 'unknown') {
  const text = typeof value === 'string' ? value.trim() : '';
  const cleaned = text.replace(/[^A-Za-z0-9._-]+/gu, '_').replace(/^_+|_+$/gu, '');
  return cleaned || fallback;
}

/**
 * Resolve the base directory for Node.js V8 compile caches.
 *
 * On Windows virtual desktops (VDI), `%APPDATA%` (`app.getPath('userData')`) is
 * frequently backed by a slow roaming profile share, whereas `%LOCALAPPDATA%`
 * stays on local non-roaming storage. Prefer `%LOCALAPPDATA%` on Windows when
 * it points to an absolute drive or UNC path, falling back to `userData/cache`.
 */
export function resolveCompileCacheRoot({ platform = process.platform, env = process.env, userData } = {}) {
  const userDataPath = typeof userData === 'string' ? userData.trim() : '';
  if (platform === 'win32') {
    const localAppData = readEnvValue(env, 'LOCALAPPDATA').trim();
    if (localAppData !== '' && WINDOWS_DRIVE_OR_UNC.test(localAppData)) {
      return win32.join(localAppData, WINDOWS_LOCAL_APP_DIR, COMPILE_CACHE_DIR_NAME);
    }
    return userDataPath !== '' ? win32.join(userDataPath, 'cache', COMPILE_CACHE_DIR_NAME) : null;
  }
  return userDataPath !== '' ? posix.join(userDataPath, 'cache', COMPILE_CACHE_DIR_NAME) : null;
}

/**
 * Version-scoped cache directory segment so upgrades to the desktop shell,
 * embedded DSH runtime, Node.js/V8 bytecode format, or CPU architecture never
 * reuse stale bytecode entries.
 */
export function compileCacheKey({ appVersion, dshVersion, nodeVersion = process.versions.node, arch = process.arch } = {}) {
  return [
    `v${sanitizeToken(appVersion)}`,
    `dsh-${sanitizeToken(dshVersion)}`,
    `node-${sanitizeToken(nodeVersion)}`,
    sanitizeToken(arch),
  ].join('-');
}

export function compileCacheDirectory({
  platform = process.platform,
  env = process.env,
  userData,
  appVersion,
  dshVersion,
  nodeVersion = process.versions.node,
  arch = process.arch,
} = {}) {
  const root = resolveCompileCacheRoot({ platform, env, userData });
  const key = compileCacheKey({ appVersion, dshVersion, nodeVersion, arch });
  if (root === null) return { root: null, key, directory: null };
  const pathApi = platform === 'win32' ? win32 : posix;
  return { root, key, directory: pathApi.join(root, key) };
}

/**
 * Environment entry that enables Node's persistent V8 compile cache for child
 * processes (`NODE_COMPILE_CACHE`), unless explicitly opted out via
 * `HELUO_DESKTOP_DISABLE_COMPILE_CACHE=1`.
 */
export function compileCacheEnvironment({ env = process.env, directory } = {}) {
  if (env?.[DISABLE_COMPILE_CACHE_VARIABLE] === '1') return {};
  const target = typeof directory === 'string' ? directory.trim() : '';
  return target !== '' ? { [COMPILE_CACHE_VARIABLE]: target } : {};
}

/**
 * Best-effort asynchronous cleanup of stale version directories under `root`.
 * Never throws; locked or inaccessible entries are skipped silently.
 */
export async function pruneStaleCompileCaches(root, activeKey) {
  if (typeof root !== 'string' || root.trim() === '' || typeof activeKey !== 'string' || activeKey.trim() === '') {
    return { removed: [] };
  }
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return { removed: [] };
  }
  const removed = [];
  for (const entry of entries) {
    if (entry.name === activeKey) continue;
    try {
      await rm(join(root, entry.name), { recursive: true, force: true });
      removed.push(entry.name);
    } catch {
      // Ignore locked or in-use cache directories (common on Windows).
    }
  }
  return { removed };
}
