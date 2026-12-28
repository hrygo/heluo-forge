import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const USER_PLUGINS_SCHEMA = 'heluo-desktop-user-plugins/1';

const DEFAULT_RESTORE_TIMEOUT_MS = 120_000;
const MAX_ERROR_LENGTH = 240;

const SYSTEM_MANAGED_PACKAGES = new Set([
  '@heluo/forge-enterprise-bundle',
  '@heluo/forge-engineering-bundle',
  '@heluo/forge-enterprise',
  '@heluo/forge-plugin-xiaoyuan',
  '@deepseek-ai/dsh-plugin-market',
]);

const DIRECT_SPEC_PREFIXES = ['file:', 'link:', 'git+', 'http://', 'https://', 'github:', '/', '~'];

export function userPluginsStatePath(profileDir) {
  return `${profileDir}.user-plugins.json`;
}

function readCompanionPackages(profileDir) {
  const packages = new Set();
  let entries;
  try {
    entries = readdirSync(profileDir);
  } catch {
    return packages;
  }
  for (const entry of entries) {
    if (!entry.startsWith('.heluo-companion-') || !entry.endsWith('.json')) continue;
    try {
      const record = JSON.parse(readFileSync(join(profileDir, entry), 'utf8'));
      if (record?.schema === 1 && typeof record.package === 'string' && record.package !== '') {
        packages.add(record.package);
      }
    } catch {
      // Ignore unreadable companion receipts.
    }
  }
  return packages;
}

function isManagedFileSpec(name, spec, profileDir) {
  if (typeof spec !== 'string' || !spec.startsWith('file:')) return false;
  if (!name.startsWith('@heluo/forge-')) return false;
  const rawPath = spec.slice(5);
  if (rawPath === '') return false;
  const resolvedProfile = resolve(profileDir);
  const resolvedTarget = resolve(resolvedProfile, rawPath);
  if (resolvedTarget === resolvedProfile || resolvedTarget.startsWith(`${resolvedProfile}/`) || resolvedTarget.startsWith(`${resolvedProfile}\\`)) {
    return true;
  }
  return /[/\\](?:\.heluo-[^/\\]+|resources[/\\]plugin)[/\\]/u.test(resolvedTarget) || rawPath.endsWith('.tgz');
}

function isDirectInstallSpec(spec) {
  return DIRECT_SPEC_PREFIXES.some((prefix) => spec.startsWith(prefix));
}

function sanitizeErrorTail(result) {
  const raw = String(result?.stderr ?? '').trim() || String(result?.stdout ?? '').trim();
  if (raw === '') return `exit code ${result?.code ?? 'unknown'}`;
  const lastLine = raw.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).pop() ?? raw;
  return lastLine.length > MAX_ERROR_LENGTH ? `${lastLine.slice(0, MAX_ERROR_LENGTH - 1)}…` : lastLine;
}

/**
 * Extract user-installed plugin dependencies from a profile directory,
 * excluding system-managed enterprise bundles, companions, and delivered extensions.
 *
 * @param {string} profileDir
 * @param {{ managedPackages?: Iterable<string> }} [options]
 * @returns {Array<{ name: string, spec: string, enabled: boolean }>}
 */
export function extractUserPlugins(profileDir, { managedPackages = [] } = {}) {
  if (typeof profileDir !== 'string' || profileDir === '') return [];
  const manifestPath = join(profileDir, 'package.json');
  let manifest;
  try {
    if (lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile() !== true) return [];
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    return [];
  }
  const deps = manifest?.dependencies;
  if (deps === null || typeof deps !== 'object' || Array.isArray(deps)) return [];

  const managed = new Set(SYSTEM_MANAGED_PACKAGES);
  for (const name of managedPackages ?? []) {
    if (typeof name === 'string' && name !== '') managed.add(name);
  }
  for (const name of readCompanionPackages(profileDir)) managed.add(name);

  const bundles = Array.isArray(manifest?.dsh?.profile?.bundles)
    ? manifest.dsh.profile.bundles.filter((name) => typeof name === 'string' && name !== '')
    : [];
  const bundleSet = new Set(bundles);

  const items = [];
  const seen = new Set();
  const maybeAdd = (name, enabled) => {
    if (seen.has(name) || managed.has(name) || !Object.hasOwn(deps, name)) return;
    const spec = deps[name];
    if (typeof spec !== 'string' || spec.trim() === '') return;
    if (isManagedFileSpec(name, spec, profileDir)) return;
    seen.add(name);
    items.push({ name, spec: spec.trim(), enabled });
  };

  for (const name of bundles) maybeAdd(name, true);
  for (const name of Object.keys(deps)) {
    if (!bundleSet.has(name)) maybeAdd(name, false);
  }
  return items;
}

const LOG_SPEC_MAX_LENGTH = 48;
const LOG_PLUGINS_MAX_ITEMS = 20;

function sanitizeSpecForLog(spec) {
  const cleaned = String(spec ?? '').replace(/\s+/gu, ' ').trim();
  if (cleaned === '') return 'unknown';
  if (isDirectInstallSpec(cleaned) || cleaned.includes('\\') || /^[a-zA-Z]:/u.test(cleaned)) {
    return 'local';
  }
  return cleaned.length > LOG_SPEC_MAX_LENGTH ? `${cleaned.slice(0, LOG_SPEC_MAX_LENGTH - 1)}…` : cleaned;
}

/**
 * Summarize non-enterprise user-installed plugins for startup failure logs.
 * Local paths and direct URLs are redacted to `local` so filesystem paths or
 * credentials never enter desktop logs.
 *
 * @param {string} profileDir
 * @param {{ managedPackages?: Iterable<string>, maxItems?: number }} [options]
 * @returns {string[]}
 */
export function summarizeUserPluginsForLog(profileDir, { managedPackages = [], maxItems = LOG_PLUGINS_MAX_ITEMS } = {}) {
  const items = extractUserPlugins(profileDir, { managedPackages });
  if (items.length === 0) return [];
  const limit = Number.isInteger(maxItems) && maxItems > 0 ? maxItems : LOG_PLUGINS_MAX_ITEMS;
  const shown = items.slice(0, limit).map((item) => {
    const name = String(item.name ?? '').replace(/\s+/gu, '').trim();
    const spec = sanitizeSpecForLog(item.spec);
    return `${name}@${spec}${item.enabled ? '' : ' (disabled)'}`;
  }).filter((entry) => !entry.startsWith('@'));
  if (items.length > limit) shown.push(`+${items.length - limit} more`);
  return shown;
}

export function readUserPluginsState(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return null;
  let contents;
  try {
    contents = readFileSync(userPluginsStatePath(profileDir), 'utf8');
  } catch {
    return null;
  }
  try {
    const state = JSON.parse(contents);
    if (state?.schema !== USER_PLUGINS_SCHEMA || !Array.isArray(state.items)) return null;
    return state;
  } catch {
    return null;
  }
}

export function writeUserPluginsState(profileDir, state) {
  const path = userPluginsStatePath(profileDir);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function clearUserPluginsState(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return;
  rmSync(userPluginsStatePath(profileDir), { force: true });
}

/**
 * Snapshot user-installed plugins before an incompatible profile is archived.
 * Preserves any un-restored items from an earlier failed rebuild.
 */
export function captureUserPluginsSnapshot({
  profileDir, archiveName = null, managedPackages = [], now = () => new Date(),
}) {
  if (typeof profileDir !== 'string' || profileDir === '') return null;
  const extracted = extractUserPlugins(profileDir, { managedPackages });
  const existing = readUserPluginsState(profileDir);
  const existingUnrestored = Array.isArray(existing?.items)
    ? existing.items.filter((item) => item && typeof item.name === 'string' && item.status !== 'restored')
    : [];

  if (extracted.length === 0) {
    return existingUnrestored.length > 0 ? existing : null;
  }

  const merged = [];
  const seen = new Set();
  for (const item of extracted) {
    seen.add(item.name);
    merged.push({
      name: item.name,
      spec: item.spec,
      enabled: item.enabled,
      status: 'pending',
      error: null,
    });
  }
  for (const prev of existingUnrestored) {
    if (seen.has(prev.name)) continue;
    seen.add(prev.name);
    merged.push({
      name: prev.name,
      spec: prev.spec,
      enabled: prev.enabled !== false,
      status: 'pending',
      error: null,
    });
  }

  const state = {
    schema: USER_PLUGINS_SCHEMA,
    archive: existingUnrestored.length > 0 && typeof existing?.archive === 'string' && existing.archive !== ''
      ? existing.archive
      : (typeof archiveName === 'string' && archiveName !== '' ? archiveName : null),
    capturedAt: now().toISOString(),
    items: merged,
  };
  writeUserPluginsState(profileDir, state);
  return state;
}

/** Whether there are pending user plugins waiting to be restored into the rebuilt profile. */
export function hasPendingUserPlugins(profileDir) {
  const state = readUserPluginsState(profileDir);
  return Array.isArray(state?.items) && state.items.some((item) => item?.status === 'pending');
}

/** Backup archive name referenced by an incomplete user-plugin migration, if any. */
export function pendingUserPluginsArchive(profileDir) {
  const state = readUserPluginsState(profileDir);
  if (state === null || typeof state.archive !== 'string' || state.archive === '') return null;
  return state.items.some((item) => item?.status !== 'restored') ? state.archive : null;
}

export function installTargetForUserPlugin(item, { archiveDir = null } = {}) {
  const spec = String(item?.spec ?? '').trim();
  if (spec === '') return String(item?.name ?? '');
  if (spec.startsWith('file:')) {
    const rawPath = spec.slice(5);
    if (rawPath !== '' && !isAbsolute(rawPath) && typeof archiveDir === 'string' && archiveDir !== '') {
      const resolved = resolve(archiveDir, rawPath);
      if (existsSync(resolved)) return `file:${resolved}`;
    }
    return spec;
  }
  if (isDirectInstallSpec(spec)) return spec;
  return `${item.name}@${spec}`;
}

function applyDisabledUserPlugin(profileDir, packageName) {
  const manifestPath = join(profileDir, 'package.json');
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    return;
  }
  const bundles = manifest?.dsh?.profile?.bundles;
  if (!Array.isArray(bundles) || !bundles.includes(packageName)) return;
  const next = {
    ...manifest,
    dsh: {
      ...manifest.dsh,
      profile: {
        ...manifest.dsh.profile,
        bundles: bundles.filter((name) => name !== packageName),
      },
    },
  };
  const temporary = `${manifestPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, manifestPath);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function readInstalledDependencies(profileDir) {
  try {
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
    const deps = manifest?.dependencies;
    return deps !== null && typeof deps === 'object' && !Array.isArray(deps) ? deps : {};
  } catch {
    return {};
  }
}

/**
 * Restore user-installed plugins recorded prior to a profile archive/rebuild.
 * Installs each plugin independently so a single incompatible or offline package
 * never blocks the workspace or prevents remaining compatible plugins from restoring.
 */
export async function restoreUserPlugins({
  profileDir,
  profile,
  dsh,
  env,
  exec,
  signal,
  timeoutMs = DEFAULT_RESTORE_TIMEOUT_MS,
  now = () => new Date(),
} = {}) {
  const state = readUserPluginsState(profileDir);
  if (state === null || !state.items.some((item) => item?.status === 'pending')) {
    return { skipped: true, restored: [], failed: [], pending: [] };
  }
  if (typeof exec !== 'function' || typeof dsh !== 'string' || dsh === '' || typeof profile !== 'string' || profile === '') {
    return { skipped: true, restored: [], failed: [], pending: state.items.filter((item) => item?.status === 'pending').map((item) => item.name) };
  }

  const archiveDir = typeof state.archive === 'string' && state.archive !== ''
    ? join(dirname(profileDir), state.archive)
    : null;
  const currentDeps = readInstalledDependencies(profileDir);
  const restored = [];
  const failed = [];

  for (const item of state.items) {
    if (item?.status !== 'pending') continue;
    if (signal?.aborted) break;

    if (Object.hasOwn(currentDeps, item.name)) {
      if (item.enabled === false) applyDisabledUserPlugin(profileDir, item.name);
      item.status = 'restored';
      item.error = null;
      restored.push(item.name);
      state.updatedAt = now().toISOString();
      writeUserPluginsState(profileDir, state);
      continue;
    }

    const target = installTargetForUserPlugin(item, { archiveDir });
    let result;
    try {
      result = await exec(dsh, ['plugin', '--profile', profile, 'add', target], {
        env,
        shell: false,
        timeout: timeoutMs,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted || error?.code === 'ABORT_ERR') break;
      result = { code: 1, stderr: error?.message ?? String(error) };
    }

    if (signal?.aborted) break;

    if (result?.code === 0) {
      if (item.enabled === false) applyDisabledUserPlugin(profileDir, item.name);
      item.status = 'restored';
      item.error = null;
      restored.push(item.name);
    } else {
      item.status = 'failed';
      item.error = sanitizeErrorTail(result);
      failed.push({ name: item.name, error: item.error });
    }
    state.updatedAt = now().toISOString();
    writeUserPluginsState(profileDir, state);
  }

  const pending = state.items.filter((item) => item?.status === 'pending').map((item) => item.name);
  if (state.items.every((item) => item?.status === 'restored')) {
    clearUserPluginsState(profileDir);
  }
  return { skipped: false, restored, failed, pending };
}
