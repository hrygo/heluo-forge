import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, posix, win32 } from 'node:path';

import { resolveDep } from './resolver.mjs';

export const RUNTIME_DEPS_BIN_DIR = 'bin';

/**
 * Controlled export directory `<DSH_HOME>/runtime-deps/bin`.
 * Contains ONLY declared CLI entrypoints (never exposes `node_modules/.bin` transitive binaries).
 */
export function runtimeDepsBinDir(rootDir) {
  return join(rootDir, RUNTIME_DEPS_BIN_DIR);
}

function safeUnlink(targetPath) {
  try {
    rmSync(targetPath, { force: true });
  } catch { /* ignore */ }
}

function exportNameFor(spec, binPath, platform) {
  const baseName = typeof spec?.bin === 'string' && spec.bin.trim() !== ''
    ? spec.bin.trim()
    : basename(binPath, extname(binPath));
  if (platform === 'win32') {
    const ext = extname(binPath).toLowerCase();
    // Skip .cmd/.ps1 shims on Windows — export native .exe directly.
    if (ext !== '.exe') return null;
    return baseName.toLowerCase().endsWith('.exe') ? baseName : `${baseName}.exe`;
  }
  return baseName;
}

function writeExportedEntry(linkPath, targetPath, platform) {
  if (platform === 'win32') {
    // Hardlink native .exe (zero extra disk copy); fall back to copy if cross-device (EXDEV).
    safeUnlink(linkPath);
    try {
      linkSync(targetPath, linkPath);
    } catch {
      copyFileSync(targetPath, linkPath);
    }
    return;
  }
  try {
    const stat = lstatSync(linkPath);
    if (stat.isSymbolicLink() && readlinkSync(linkPath) === targetPath) {
      return;
    }
  } catch { /* not present yet */ }
  safeUnlink(linkPath);
  symlinkSync(targetPath, linkPath);
}

/**
 * Synchronize `<DSH_HOME>/runtime-deps/bin/` from the active declared CLI dependencies.
 * - Exports only `kind === 'cli'` specs that resolve to a ready binary.
 * - On Windows, exports native `.exe` directly (skipping `.cmd`/`.ps1` shims).
 * - Removes stale entries from `bin/` that are no longer declared or ready.
 * - Never touches system/user global PATH or `.zshrc`.
 */
export function syncExportedBins({
  rootDir,
  specs = {},
  platform = process.platform,
  resolveDepFn = resolveDep,
  fs,
} = {}) {
  if (typeof rootDir !== 'string' || rootDir === '') {
    return Object.freeze({ binDir: null, exported: Object.freeze([]) });
  }
  const binDir = runtimeDepsBinDir(rootDir);
  const desired = new Map();
  const exported = [];

  for (const spec of Object.values(specs)) {
    if (!spec || spec.kind !== 'cli') continue;
    const resolved = resolveDepFn(spec, { rootDir, platform, ...(fs ? { fs } : {}) });
    if (!resolved?.ready || typeof resolved.binPath !== 'string' || resolved.binPath === '') continue;
    const name = exportNameFor(spec, resolved.binPath, platform);
    if (!name || desired.has(name)) continue;
    desired.set(name, { id: spec.id, name, target: resolved.binPath, linkPath: join(binDir, name) });
  }

  if (desired.size > 0) {
    mkdirSync(binDir, { recursive: true });
    for (const item of desired.values()) {
      try {
        writeExportedEntry(item.linkPath, item.target, platform);
        exported.push(Object.freeze(item));
      } catch {
        // EBUSY/EPERM on Windows if the exported .exe is currently running: skip silently until next cycle.
      }
    }
  }

  // Prune stale entries in binDir that are no longer in desired set.
  if (existsSync(binDir)) {
    try {
      for (const entry of readdirSync(binDir)) {
        if (!desired.has(entry)) {
          safeUnlink(join(binDir, entry));
        }
      }
    } catch { /* ignore cleanup errors */ }
  }

  return Object.freeze({ binDir, exported: Object.freeze(exported) });
}

function withBinDirOnPath(
  baseEnv = process.env,
  binDir,
  { platform = process.platform, position = 'append' } = {},
) {
  const nextEnv = { ...(baseEnv && typeof baseEnv === 'object' ? baseEnv : {}) };
  if (typeof binDir !== 'string' || binDir === '') return nextEnv;

  const delimiter = platform === 'win32' ? ';' : ':';
  const pathKey = platform === 'win32'
    ? (Object.keys(nextEnv).find((key) => key.toLowerCase() === 'path') ?? 'Path')
    : 'PATH';

  const current = typeof nextEnv[pathKey] === 'string' ? nextEnv[pathKey] : '';
  const segments = current.split(delimiter).filter((segment) => segment !== '');
  const normalizedTarget = platform === 'win32' ? binDir.toLowerCase() : binDir;
  const alreadyPresent = segments.some((segment) => (platform === 'win32' ? segment.toLowerCase() : segment) === normalizedTarget);

  if (!alreadyPresent) {
    if (position === 'prepend') segments.unshift(binDir);
    else segments.push(binDir);
  }

  nextEnv[pathKey] = segments.join(delimiter);
  return nextEnv;
}

function ensureProcessBinDirOnPath(
  binDir,
  { env = process.env, platform = process.platform } = {},
) {
  if (!env || typeof env !== 'object' || typeof binDir !== 'string' || binDir === '') return false;
  const updated = withBinDirOnPath(env, binDir, { platform, position: 'append' });
  const pathKey = platform === 'win32'
    ? (Object.keys(updated).find((key) => key.toLowerCase() === 'path') ?? 'Path')
    : 'PATH';
  if (env[pathKey] === updated[pathKey]) return false;
  env[pathKey] = updated[pathKey];
  return true;
}

function windowsEnvValue(env, name) {
  if (!env || typeof env !== 'object') return '';
  const key = Object.keys(env).sort().find((entry) => entry.toUpperCase() === name);
  return key === undefined || typeof env[key] !== 'string' ? '' : env[key];
}

/**
 * Directory where the `heluo-forge` CLI launcher is installed (`cliLayout()` in
 * `scripts/lib/cli-registration.mjs`): `%LOCALAPPDATA%\HeluoForge-CLI\bin` on
 * Windows and `~/.local/bin` on macOS/Linux. Returns `null` when unavailable.
 */
export function heluoForgeCliBinDir({ env = process.env, home = homedir(), platform = process.platform } = {}) {
  if (platform === 'win32') {
    const localAppData = windowsEnvValue(env, 'LOCALAPPDATA').trim();
    if (localAppData === '' || !win32.isAbsolute(localAppData) || win32.parse(localAppData).root.length <= 1) {
      return null;
    }
    return win32.join(localAppData, 'HeluoForge-CLI', 'bin');
  }
  if (platform !== 'darwin' && platform !== 'linux') return null;
  const resolvedHome = (typeof env?.HOME === 'string' && env.HOME.trim() !== '' ? env.HOME.trim() : (typeof home === 'string' ? home.trim() : ''));
  if (resolvedHome === '' || !posix.isAbsolute(resolvedHome)) return null;
  return posix.join(resolvedHome, '.local', 'bin');
}

/**
 * Build a child-process `env` object with `<DSH_HOME>/runtime-deps/bin` injected into `PATH`.
 *
 * - Process-scoped only (never modifies system/user global environment).
 * - Appends by default (`position: 'append'`) so existing host binaries are not hijacked.
 * - Injects zero credentials (CLI handles its own authentication).
 * - Does not mutate the input `baseEnv`.
 */
export function withRuntimeDepsPath(
  baseEnv = process.env,
  rootDir,
  { platform = process.platform, position = 'append' } = {},
) {
  if (typeof rootDir !== 'string' || rootDir === '') {
    return { ...(baseEnv && typeof baseEnv === 'object' ? baseEnv : {}) };
  }
  return withBinDirOnPath(baseEnv, runtimeDepsBinDir(rootDir), { platform, position });
}

/**
 * Append `<DSH_HOME>/runtime-deps/bin` to the current Host process environment in place
 * (process-scoped memory only; never modifies system/user global PATH or rc files).
 * Acts as an idempotent defensive fallback inside the Host process (no-op when the desktop
 * shell already injected it; also covers direct Host integration tests and local harnesses).
 */
export function ensureProcessRuntimeDepsPath(
  rootDir,
  { env = process.env, platform = process.platform } = {},
) {
  if (typeof rootDir !== 'string' || rootDir === '') return false;
  return ensureProcessBinDirOnPath(runtimeDepsBinDir(rootDir), { env, platform });
}

/**
 * Append the `heluo-forge` CLI bin directory (`~/.local/bin` on POSIX,
 * `%LOCALAPPDATA%\HeluoForge-CLI\bin` on Windows) to the current Host process environment
 * in place (process-scoped memory only). Acts as an idempotent fallback when the desktop
 * shell has not already injected it.
 */
export function ensureProcessHeluoForgeCliPath({
  env = process.env,
  home = homedir(),
  platform = process.platform,
} = {}) {
  const binDir = heluoForgeCliBinDir({ env, home, platform });
  if (binDir === null) return false;
  return ensureProcessBinDirOnPath(binDir, { env, platform });
}

/**
 * Executable directories inside the bundled `primary-runtime` payload (Node.js and CPython).
 * Returned in append order so existing user-installed interpreters on PATH are never hijacked.
 */
export function primaryRuntimeBinDirs(
  primaryRuntimeDir,
  { platform = process.platform } = {},
) {
  if (typeof primaryRuntimeDir !== 'string' || primaryRuntimeDir.trim() === '') return [];
  const root = primaryRuntimeDir.trim();
  if (platform === 'win32') {
    return [
      win32.join(root, 'dependencies', 'node', 'bin'),
      win32.join(root, 'dependencies', 'python'),
      win32.join(root, 'dependencies', 'python', 'Scripts'),
    ];
  }
  return [
    posix.join(root, 'dependencies', 'node', 'bin'),
    posix.join(root, 'dependencies', 'python', 'bin'),
  ];
}

/**
 * Append bundled `primary-runtime` Node.js and Python directories to the current Host process
 * `PATH` in place (process-scoped memory only; never modifies global OS PATH).
 *
 * Reads `HELUO_PRIMARY_RUNTIME` first (survives DSH child-process `DSH_*` filtering) and falls
 * back to `DSH_PRIMARY_RUNTIME`. Only appends directories that exist on disk.
 */
export function ensureProcessPrimaryRuntimePath({
  env = process.env,
  platform = process.platform,
  existsSyncFn = existsSync,
} = {}) {
  if (!env || typeof env !== 'object') return false;
  const primaryRuntimeDir = (typeof env.HELUO_PRIMARY_RUNTIME === 'string' && env.HELUO_PRIMARY_RUNTIME.trim() !== ''
    ? env.HELUO_PRIMARY_RUNTIME.trim()
    : (typeof env.DSH_PRIMARY_RUNTIME === 'string' ? env.DSH_PRIMARY_RUNTIME.trim() : ''));
  if (primaryRuntimeDir === '') return false;
  let changed = false;
  for (const dir of primaryRuntimeBinDirs(primaryRuntimeDir, { platform })) {
    if (typeof existsSyncFn === 'function' && !existsSyncFn(dir)) continue;
    if (ensureProcessBinDirOnPath(dir, { env, platform })) changed = true;
  }
  return changed;
}
