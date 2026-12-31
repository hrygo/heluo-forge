import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { DEFAULT_CHECK_TIMEOUT_MS, DEFAULT_INSTALL_TIMEOUT_MS } from './config.mjs';

const execFileAsync = promisify(execFile);

const LOCK_ERROR_PATTERN = /\b(EBUSY|EPERM|ETXTBSY)\b/u;
const TIMEOUT_CODE_PATTERN = /^(ETIMEDOUT|ABORT_ERR)$/u;
const SAFE_PACKAGE_NAME_PATTERN = /^(?!-)(?:@(?!-)[0-9A-Za-z._~-]+\/)?(?!-)[0-9A-Za-z._~-]+$/u;
const SAFE_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,127}$/u;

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

const WORKSPACE_ALLOW_ALL_BUILDS_LINE = 'dangerouslyAllowAllBuilds: true';
const WORKSPACE_ALLOW_ALL_BUILDS_KEY = /^dangerouslyAllowAllBuilds\s*:/mu;
const WORKSPACE_MIN_RELEASE_AGE_LINE = 'minimumReleaseAge: 0';
const WORKSPACE_MIN_RELEASE_AGE_KEY = /^minimumReleaseAge\s*:/mu;

function upsertWorkspaceSetting(content, keyPattern, line) {
  if (keyPattern.test(content)) {
    return content.replace(new RegExp(`${keyPattern.source}.*$`, 'mu'), (matched) => {
      const commentMatch = matched.match(/(\s+#.*)$/u);
      const comment = commentMatch ? commentMatch[1] : '';
      return `${line}${comment}`;
    });
  }
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const prefix = content.length > 0 && !content.endsWith('\n') ? `${content}${eol}` : content;
  return `${prefix}${line}${eol}`;
}

/**
 * Ensure `<DSH_HOME>/runtime-deps/package.json` and `pnpm-workspace.yaml` exist so
 * `pnpm add --dir <rootDir>` works reliably under pnpm 11+, allows build scripts
 * (`postinstall`), and disables `minimumReleaseAge` cooldown for managed runtime
 * dependencies (pnpm 11 ignores `package.json#pnpm` and requires `pnpm-workspace.yaml`).
 */
export function ensureRuntimeDepsManifest(rootDir) {
  mkdirSync(rootDir, { recursive: true });
  const manifestPath = join(rootDir, 'package.json');
  if (!existsSync(manifestPath)) {
    writeFileSync(
      manifestPath,
      `${JSON.stringify({ name: 'heluo-runtime-deps', private: true }, null, 2)}\n`,
      'utf8',
    );
  }

  const defaultYaml = `${WORKSPACE_ALLOW_ALL_BUILDS_LINE}\n${WORKSPACE_MIN_RELEASE_AGE_LINE}\n`;
  const workspacePath = join(rootDir, 'pnpm-workspace.yaml');
  if (!existsSync(workspacePath)) {
    writeFileSync(workspacePath, defaultYaml, 'utf8');
    return;
  }
  try {
    const existing = readFileSync(workspacePath, 'utf8');
    let updated = upsertWorkspaceSetting(existing, WORKSPACE_ALLOW_ALL_BUILDS_KEY, WORKSPACE_ALLOW_ALL_BUILDS_LINE);
    updated = upsertWorkspaceSetting(updated, WORKSPACE_MIN_RELEASE_AGE_KEY, WORKSPACE_MIN_RELEASE_AGE_LINE);
    if (updated !== existing) writeFileSync(workspacePath, updated, 'utf8');
  } catch {
    writeFileSync(workspacePath, defaultYaml, 'utf8');
  }
}

function sanitizeErrorDetail(error, fallback = 'pnpm add failed') {
  const raw = typeof error?.stderr === 'string' && error.stderr.trim() !== ''
    ? error.stderr
    : (typeof error?.message === 'string' ? error.message : '');
  const lines = raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length === 0) return fallback;
  const tail = lines
    .slice(-3)
    .join(' | ')
    .replace(/(https?:\/\/)[^/\s@]+@/giu, '$1***@')
    .replace(/\b(Bearer\s+)\S+/giu, '$1***')
    .replace(/(_authToken|token)=([^\s&|;,"']+)/giu, '$1=***');
  return tail.length > 240 ? `${tail.slice(0, 237)}...` : tail;
}

/**
 * Build child process env for built-in `pnpm`:
 * Reuses the existing `.npmrc` written by installer (`common.packageSources`, PR #1215)
 * without passing `--registry`. When `<profileDir>/.npmrc` exists and neither
 * `npm_config_userconfig` nor `pnpm_config_userconfig` is explicitly set, points
 * `npm_config_userconfig` at `<profileDir>/.npmrc`.
 */
export function buildPnpmEnv({ profileDir, packageManager, baseEnv = process.env } = {}) {
  const pmEnv = packageManager?.env && typeof packageManager.env === 'object' ? packageManager.env : {};
  const env = { ...baseEnv, ...pmEnv };
  const hasUserConfig = Object.keys(env).some(
    (key) => (key.toLowerCase() === 'npm_config_userconfig' || key.toLowerCase() === 'pnpm_config_userconfig') && env[key],
  );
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
    if (!SAFE_PACKAGE_NAME_PATTERN.test(packageName)) {
      return Object.freeze({ ok: false, reason: 'invalid-package', message: 'invalid package name', latestVersion: null });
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
      if (!SAFE_VERSION_PATTERN.test(latestVersion)) {
        return Object.freeze({ ok: false, reason: 'invalid-version', message: 'invalid version returned by registry', latestVersion: null });
      }
      return Object.freeze({ ok: true, reason: null, latestVersion });
    } catch (error) {
      return Object.freeze({
        ok: false,
        reason: isTimeoutError(error) ? 'timeout' : 'network-error',
        message: sanitizeErrorDetail(error, 'pnpm view failed'),
        latestVersion: null,
      });
    }
  }

  /**
   * Install or upgrade a package into `<DSH_HOME>/runtime-deps/` via
   * `pnpm add <pkg>@<version|latest> --prefer-offline=false --dir <rootDir>`.
   * Catches Windows `EBUSY`/`EPERM` file-lock errors cleanly as `{ ok: false, locked: true }`.
   */
  async function installOrUpdate(packageName, { timeoutMs = installTimeoutMs, version = null } = {}) {
    if (typeof packageName !== 'string' || packageName.trim() === '') {
      return Object.freeze({ ok: false, locked: false, reason: 'no-package', message: 'package name is not configured' });
    }
    if (!SAFE_PACKAGE_NAME_PATTERN.test(packageName)) {
      return Object.freeze({ ok: false, locked: false, reason: 'invalid-package', message: 'invalid package name' });
    }
    const normalizedVersion = typeof version === 'string' && version.trim() !== '' ? version.trim() : null;
    if (normalizedVersion !== null && !SAFE_VERSION_PATTERN.test(normalizedVersion)) {
      return Object.freeze({ ok: false, locked: false, reason: 'invalid-version', message: 'invalid target version' });
    }
    ensureRuntimeDepsManifest(rootDir);
    const targetSpec = normalizedVersion !== null ? `${packageName}@${normalizedVersion}` : `${packageName}@latest`;
    try {
      await exec(
        command,
        [...baseArgs, 'add', targetSpec, '--prefer-offline=false', '--dir', rootDir],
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
        message: sanitizeErrorDetail(error),
      });
    }
  }

  return Object.freeze({
    checkUpdate,
    installOrUpdate,
  });
}
