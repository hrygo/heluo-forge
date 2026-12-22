import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const RUNTIME_DEPS_DIR_NAME = 'runtime-deps';
export const USER_SETTINGS_FILE = 'user-settings.json';
export const DEP_KINDS = Object.freeze(['cli', 'sdk', 'asset']);
export const USER_ALLOWED_KEYS = Object.freeze(['binPath', 'autoUpdate']);
export const DEFAULT_CHECK_TIMEOUT_MS = 6000;
export const DEFAULT_INSTALL_TIMEOUT_MS = 120000;
export const DEFAULT_POLL_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Built-in L1 public declarations (non-sensitive defaults).
 * Private package names are supplied by L2 enterprise configuration per network.zone.
 */
export const DEFAULT_RUNTIME_DEPS = Object.freeze({
  'devops-cli': Object.freeze({
    kind: 'cli',
    bin: 'dop',
    autoUpdate: true,
  }),
  'gitee-cli': Object.freeze({
    kind: 'cli',
    bin: 'gh',
    autoUpdate: true,
  }),
  'iam-cli': Object.freeze({
    kind: 'cli',
    bin: 'iam',
    autoUpdate: true,
  }),
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmptyString = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/**
 * Resolve `<DSH_HOME>` using the same convention as telemetry:
 * `env.DSH_HOME` when non-empty, otherwise `~/.dsh`.
 */
export function resolveDshHome(env = process.env) {
  const configured = nonEmptyString(env?.DSH_HOME);
  return configured ?? join(homedir(), '.dsh');
}

/**
 * Resolve `<DSH_HOME>/runtime-deps` — decoupled from app install dir and profile dir.
 */
export function runtimeDepsRoot(dshHome = resolveDshHome()) {
  return join(dshHome, RUNTIME_DEPS_DIR_NAME);
}

/**
 * Read L3 user lightweight preferences from `<DSH_HOME>/runtime-deps/user-settings.json`.
 * Only `binPath` and `autoUpdate` are accepted; `installCommand` and any other keys are ignored.
 */
export function readUserSettings(rootDir) {
  if (typeof rootDir !== 'string' || rootDir === '') return Object.freeze({});
  const filePath = join(rootDir, USER_SETTINGS_FILE);
  if (!existsSync(filePath)) return Object.freeze({});
  let raw;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return Object.freeze({});
  }
  if (!isPlainObject(raw)) return Object.freeze({});
  const sanitized = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (!isPlainObject(entry)) continue;
    const item = {};
    if (typeof entry.binPath === 'string' && entry.binPath.trim() !== '') {
      item.binPath = entry.binPath.trim();
    }
    if (typeof entry.autoUpdate === 'boolean') {
      item.autoUpdate = entry.autoUpdate;
    }
    if (Object.keys(item).length > 0) {
      sanitized[id] = Object.freeze(item);
    }
  }
  return Object.freeze(sanitized);
}

/**
 * Validate an L3 user preference patch.
 * Strictly rejects `installCommand` and any key outside `['binPath', 'autoUpdate']`.
 */
export function validateUserPreferencePatch(patch) {
  if (!isPlainObject(patch)) {
    return { ok: false, code: 'INVALID_PATCH', message: 'preferences payload must be an object' };
  }
  for (const key of Object.keys(patch)) {
    if (key === 'installCommand') {
      return {
        ok: false,
        code: 'INSTALL_COMMAND_FORBIDDEN',
        message: 'installCommand is reserved for plugin developers and enterprise configuration only',
      };
    }
    if (!USER_ALLOWED_KEYS.includes(key)) {
      return {
        ok: false,
        code: 'UNKNOWN_PREFERENCE_KEY',
        message: `unsupported preference key: ${key}`,
      };
    }
  }
  const normalized = {};
  if (Object.hasOwn(patch, 'binPath')) {
    if (patch.binPath === null || patch.binPath === '') {
      normalized.binPath = null;
    } else if (typeof patch.binPath === 'string' && patch.binPath.trim() !== '') {
      normalized.binPath = patch.binPath.trim();
    } else {
      return { ok: false, code: 'INVALID_BIN_PATH', message: 'binPath must be a non-empty string or null' };
    }
  }
  if (Object.hasOwn(patch, 'autoUpdate')) {
    if (typeof patch.autoUpdate !== 'boolean') {
      return { ok: false, code: 'INVALID_AUTO_UPDATE', message: 'autoUpdate must be a boolean' };
    }
    normalized.autoUpdate = patch.autoUpdate;
  }
  return { ok: true, value: normalized };
}

/**
 * Persist an L3 user preference update atomically into `<DSH_HOME>/runtime-deps/user-settings.json`.
 */
export function writeUserPreference(rootDir, id, patch) {
  const checked = validateUserPreferencePatch(patch);
  if (!checked.ok) return checked;
  if (typeof id !== 'string' || id.trim() === '') {
    return { ok: false, code: 'INVALID_DEP_ID', message: 'dependency id must be a non-empty string' };
  }
  const current = readUserSettings(rootDir);
  const nextAll = {};
  for (const [key, value] of Object.entries(current)) {
    nextAll[key] = { ...value };
  }
  const existing = { ...(nextAll[id] ?? {}) };
  if (Object.hasOwn(checked.value, 'binPath')) {
    if (checked.value.binPath === null) delete existing.binPath;
    else existing.binPath = checked.value.binPath;
  }
  if (Object.hasOwn(checked.value, 'autoUpdate')) {
    existing.autoUpdate = checked.value.autoUpdate;
  }
  if (Object.keys(existing).length === 0) delete nextAll[id];
  else nextAll[id] = existing;

  const filePath = join(rootDir, USER_SETTINGS_FILE);
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tempPath, `${JSON.stringify(nextAll, null, 2)}\n`, 'utf8');
  renameSync(tempPath, filePath);
  return { ok: true, settings: readUserSettings(rootDir) };
}

function resolvePackageForZone(entry, zone) {
  if (!isPlainObject(entry)) return null;
  const zoneMaps = [entry.packages, entry.zones];
  for (const map of zoneMaps) {
    if (isPlainObject(map) && typeof zone === 'string' && zone !== '') {
      const candidate = nonEmptyString(map[zone]);
      if (candidate !== null) return candidate;
    }
  }
  return nonEmptyString(entry.package) ?? nonEmptyString(entry.packageName);
}

function normalizeDepEntry(entry, zone) {
  if (typeof entry === 'string') {
    return { packageName: nonEmptyString(entry) };
  }
  if (isPlainObject(entry)) {
    return {
      kind: DEP_KINDS.includes(entry.kind) ? entry.kind : undefined,
      bin: nonEmptyString(entry.bin) ?? undefined,
      entry: nonEmptyString(entry.entry) ?? undefined,
      packageName: resolvePackageForZone(entry, zone),
      autoUpdate: typeof entry.autoUpdate === 'boolean' ? entry.autoUpdate : undefined,
      installCommand: nonEmptyString(entry.installCommand) ?? undefined,
    };
  }
  return null;
}

/**
 * Normalize L2 enterprise `runtimeDependencies` into a map keyed by logical dependency ID.
 * Supports:
 *   1. `{ [depId]: { kind?, bin?, entry?, package?, packages?: { dev, office }, autoUpdate?, installCommand? } }`
 *   2. `{ [zone]: { [depId]: string | { package, ... } } }` when top-level keys are `'dev'` / `'office'`.
 *   3. `{ zones: { [zone]: { overrides?: { [depId]: string | { package, ... } } } } }`.
 * Ignores any `registry` field (npm registry is inherited from existing `.npmrc`).
 */
export function normalizeEnterpriseDeps(enterpriseConfig, zone) {
  if (!isPlainObject(enterpriseConfig)) return {};
  const result = {};
  if (isPlainObject(enterpriseConfig.zones)) {
    const zoneBlock = typeof zone === 'string' && isPlainObject(enterpriseConfig.zones[zone])
      ? enterpriseConfig.zones[zone]
      : null;
    const sourceMap = zoneBlock !== null && isPlainObject(zoneBlock.overrides)
      ? zoneBlock.overrides
      : zoneBlock;
    if (sourceMap !== null) {
      for (const [id, entry] of Object.entries(sourceMap)) {
        const normalized = normalizeDepEntry(entry, zone);
        if (normalized !== null) result[id] = normalized;
      }
    }
    return result;
  }

  const zoneKeys = new Set(['dev', 'office']);
  const keys = Object.keys(enterpriseConfig);
  const isZoneGrouped = keys.length > 0 && keys.every((key) => zoneKeys.has(key) && isPlainObject(enterpriseConfig[key]));

  if (isZoneGrouped) {
    const activeSection = typeof zone === 'string' && isPlainObject(enterpriseConfig[zone])
      ? enterpriseConfig[zone]
      : null;
    if (activeSection !== null) {
      for (const [id, entry] of Object.entries(activeSection)) {
        const normalized = normalizeDepEntry(entry, zone);
        if (normalized !== null) result[id] = normalized;
      }
    }
    return result;
  }

  for (const [id, entry] of Object.entries(enterpriseConfig)) {
    const normalized = normalizeDepEntry(entry, zone);
    if (normalized !== null) result[id] = normalized;
  }
  return result;
}

/**
 * Merge L1 (public defaults) < L2 (enterprise per-zone config) < L3 (user lightweight preferences).
 * Note: `installCommand` is preserved only as a schema-reserved boolean flag (`hasInstallCommand`)
 * in Phase 1 and is never executed or accepted from L3.
 */
export function mergeRuntimeDepSpecs({
  defaults = DEFAULT_RUNTIME_DEPS,
  enterpriseConfig = null,
  zone = null,
  userSettings = null,
} = {}) {
  const l1 = isPlainObject(defaults) ? defaults : {};
  const l2 = normalizeEnterpriseDeps(enterpriseConfig, zone);
  const l3 = isPlainObject(userSettings) ? userSettings : {};
  const ids = new Set([...Object.keys(l1), ...Object.keys(l2)]);
  const merged = {};

  for (const id of ids) {
    const base = isPlainObject(l1[id]) ? l1[id] : {};
    const ent = isPlainObject(l2[id]) ? l2[id] : {};
    const user = isPlainObject(l3[id]) ? l3[id] : {};

    const kind = DEP_KINDS.includes(ent.kind)
      ? ent.kind
      : DEP_KINDS.includes(base.kind)
        ? base.kind
        : 'cli';
    const bin = ent.bin ?? nonEmptyString(base.bin) ?? null;
    const entry = ent.entry ?? nonEmptyString(base.entry) ?? null;
    const packageName = ent.packageName ?? resolvePackageForZone(base, zone) ?? null;
    const autoUpdate = typeof user.autoUpdate === 'boolean'
      ? user.autoUpdate
      : typeof ent.autoUpdate === 'boolean'
        ? ent.autoUpdate
        : typeof base.autoUpdate === 'boolean'
          ? base.autoUpdate
          : true;
    const binPath = nonEmptyString(user.binPath);
    const hasInstallCommand = Boolean(nonEmptyString(ent.installCommand) ?? nonEmptyString(base.installCommand));

    merged[id] = Object.freeze({
      id,
      kind,
      bin,
      entry,
      packageName,
      autoUpdate,
      binPath,
      zone: typeof zone === 'string' && zone !== '' ? zone : null,
      hasInstallCommand,
    });
  }

  return Object.freeze(merged);
}
