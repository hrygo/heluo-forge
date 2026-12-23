import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { DEFAULT_CHECK_TIMEOUT_MS, DEFAULT_INSTALL_TIMEOUT_MS } from './config.mjs';

const execFileAsync = promisify(execFile);

const LOCK_ERROR_PATTERN = /\b(EBUSY|EPERM|ETXTBSY)\b/u;
const TIMEOUT_CODE_PATTERN = /^(ETIMEDOUT|ABORT_ERR)$/u;

function defaultExec(command, args, options) {
  return execFileAsync(command, args, {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    ...options,
  });
}

function isFileLockError(error) {
  if (error === null || error === undefined) return false;
  if (typeof error.code === 'string' && LOCK_ERROR_PATTERN.test(error.code)) return true;
  const text = `${error.stderr ?? ''}\n${error.stdout ?? ''}\n${error.message ?? ''}`;
  return LOCK_ERROR_PATTERN.test(text);
}

function isTimeoutError(error) {
  if (error === null || error === undefined) return false;
  if (error.killed === true && error.signal === 'SIGTERM') return true;
  if (typeof error.code === 'string' && TIMEOUT_CODE_PATTERN.test(error.code)) return true;
  return /timed out/iu.test(String(error.message ?? ''));
}

/**
 * Ensure `<DSH_HOME>/runtime-deps/package.json` exists so `pnpm add --dir <rootDir>` works reliably,
 * and allow build scripts (`postinstall`) strictly for declared managed packages under
 * `pnpm.onlyBuiltDependencies` (so Go-binary wrapper CLIs can download/extract their native binaries
 * under pnpm 10/11 without enabling arbitrary transitive dependency scripts).
 */
export function ensureRuntimeDepsManifest(rootDir, { allowBuildPackages = [] } = {}) {
  mkdirSync(rootDir, { recursive: true });
  const manifestPath = join(rootDir, 'package.json');
  let manifest = { name: 'heluo-runtime-deps', private: true };
  let existed = false;
  if (existsSync(manifestPath)) {
    existed = true;
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        manifest = parsed;
      }
    } catch { /* fall back to minimal manifest */ }
  }

  const requested = allowBuildPackages
    .filter((name) => typeof name === 'string' && name.trim() !== '')
    .map((name) => name.trim());

  let changed = !existed;
  if (requested.length > 0) {
    const pnpmSection = manifest.pnpm !== null && typeof manifest.pnpm === 'object' && !Array.isArray(manifest.pnpm)
      ? { ...manifest.pnpm }
      : {};
    const current = Array.isArray(pnpmSection.onlyBuiltDependencies)
      ? pnpmSection.onlyBuiltDependencies.filter((name) => typeof name === 'string' && name.trim() !== '')
      : [];
    const next = [...new Set([...current, ...requested])].sort();
    if (next.length !== current.length || next.some((name, idx) => name !== current[idx])) {
      manifest = {
        ...manifest,
        pnpm: {
          ...pnpmSection,
          onlyBuiltDependencies: next,
        },
      };
      changed = true;
    }
  }

  if (changed) {
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }
}

/**
 * Build child process env for built-in `pnpm`:
 * Reuses the existing `.npmrc` written by installer (`common.packageSources`, PR #1215)
 * without passing `--registry`. When `<profileDir>/.npmrc` exists and `npm_config_userconfig`
 * is not explicitly set, points `npm_config_userconfig` at `<profileDir>/.npmrc`.
 */
export function buildPnpmEnv({ profileDir, packageManager, baseEnv = process.env } = {}) {
  const pmEnv = packageManager?.env && typeof packageManager.env === 'object' ? packageManager.env : {};
  const env = { ...baseEnv, ...pmEnv };
  const hasUserConfig = Object.keys(env).some((key) => key.toLowerCase() === 'npm_config_userconfig' && env[key]);
  if (!hasUserConfig && typeof profileDir === 'string' && profileDir !== '') {
    const profileNpmrc = join(profileDir, '.npmrc');
    if (existsSync(profileNpmrc)) {
      env.npm_config_userconfig = profileNpmrc;
    }
  }
  return env;
}

/**
 * Create a Phase-1 built-in `pnpm` runner for `<DSH_HOME>/runtime-deps/`.
 * Only executes built-in `pnpm view` and `pnpm add` — never runs arbitrary shell commands.
 */
export function createPnpmRunner({
  rootDir,
  profileDir = null,
  packageManager = null,
  baseEnv = process.env,
  exec = defaultExec,
  checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
  installTimeoutMs = DEFAULT_INSTALL_TIMEOUT_MS,
} = {}) {
  const command = typeof packageManager?.command === 'string' && packageManager.command !== ''
    ? packageManager.command
    : 'pnpm';
  const baseArgs = Array.isArray(packageManager?.args) ? packageManager.args : [];

  function runEnv() {
    return buildPnpmEnv({ profileDir, packageManager, baseEnv });
  }

  /**
   * Real-time update check via `pnpm view <pkg> version`.
   * Strict 5-8s timeout (default 6000ms); silently degrades on timeout or network error.
   */
  async function checkUpdate(packageName, { timeoutMs = checkTimeoutMs } = {}) {
    if (typeof packageName !== 'string' || packageName.trim() === '') {
      return Object.freeze({ ok: false, reason: 'no-package', latestVersion: null });
    }
    try {
      const result = await exec(
        command,
        [...baseArgs, 'view', packageName, 'version'],
        {
          cwd: existsSync(rootDir) ? rootDir : (profileDir && existsSync(profileDir) ? profileDir : undefined),
          env: runEnv(),
          timeout: timeoutMs,
          windowsHide: true,
        },
      );
      const latestVersion = String(result?.stdout ?? '').trim().split(/\r?\n/u).pop()?.trim() ?? '';
      if (latestVersion === '') {
        return Object.freeze({ ok: false, reason: 'empty-version', latestVersion: null });
      }
      return Object.freeze({ ok: true, reason: null, latestVersion });
    } catch (error) {
      return Object.freeze({
        ok: false,
        reason: isTimeoutError(error) ? 'timeout' : 'network-error',
        latestVersion: null,
      });
    }
  }

  /**
   * Install or upgrade a package into `<DSH_HOME>/runtime-deps/` via `pnpm add <pkg>@latest --dir <rootDir>`.
   * Catches Windows `EBUSY`/`EPERM` file-lock errors cleanly as `{ ok: false, locked: true }`.
   */
  async function installOrUpdate(packageName, { timeoutMs = installTimeoutMs } = {}) {
    if (typeof packageName !== 'string' || packageName.trim() === '') {
      return Object.freeze({ ok: false, locked: false, reason: 'no-package', message: 'package name is not configured' });
    }
    ensureRuntimeDepsManifest(rootDir, { allowBuildPackages: [packageName] });
    try {
      await exec(
        command,
        [...baseArgs, 'add', `${packageName}@latest`, '--dir', rootDir],
        {
          cwd: rootDir,
          env: runEnv(),
          timeout: timeoutMs,
          windowsHide: true,
        },
      );
      return Object.freeze({ ok: true, locked: false, reason: null });
    } catch (error) {
      if (isFileLockError(error)) {
        return Object.freeze({
          ok: false,
          locked: true,
          reason: 'file-locked',
          code: typeof error?.code === 'string' ? error.code : 'EBUSY',
          message: 'target binary is currently in use',
        });
      }
      return Object.freeze({
        ok: false,
        locked: false,
        reason: isTimeoutError(error) ? 'timeout' : 'install-failed',
        code: typeof error?.code === 'string' ? error.code : 'INSTALL_FAILED',
        message: typeof error?.message === 'string' ? error.message : 'pnpm add failed',
      });
    }
  }

  return Object.freeze({
    checkUpdate,
    installOrUpdate,
  });
}
