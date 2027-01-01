import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { ShellError } from './errors.mjs';

export const DESKTOP_PROFILE = 'heluo-desktop';
export const STATE_BACKUP_SCHEMA = 'heluo-dsh-state-backup/1';
export const STATE_CURRENT_SCHEMA = 'heluo-dsh-state-current/1';
export const STATE_RESTORE_RECEIPT_SCHEMA = 'heluo-dsh-state-restore/1';
export const MIN_ACCEPTED_UNIT_VERSION = 3;
export const MAX_RETAINED_SNAPSHOTS = 3;
export const SNAPSHOT_HEADROOM_BYTES = 1024 * 1024;

const STATE_UNITS = Object.freeze([
  Object.freeze({ unit: 'workspace', relativePath: 'storages/workspace.json' }),
  Object.freeze({ unit: 'schedule', relativePath: 'storages/schedule.json' }),
]);

const SHA256_HEX = /^[0-9a-f]{64}$/u;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function defaultAppVersion() {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim() !== '') return pkg.version.trim();
  } catch {
    // Fall back to deterministic version marker when package metadata cannot be read.
  }
  return '0.0.0';
}

export function resolveUpgradeDshHome({ dshHome, env = process.env, home = homedir() } = {}) {
  if (typeof dshHome === 'string' && dshHome.trim() !== '') {
    return resolve(dshHome.trim());
  }
  const configured = env?.DSH_HOME === undefined ? '' : String(env.DSH_HOME).trim();
  if (configured !== '') return resolve(configured);
  if (typeof home !== 'string' || home.trim() === '') {
    throw new ShellError('UPGRADE_STATE_UNREADABLE', 'cannot resolve DSH_HOME for upgrade state check');
  }
  return join(resolve(home.trim()), '.dsh');
}

export function computeStateSourceDigest(stateVersions, files) {
  const canonical = {
    stateVersions: {
      workspace: stateVersions.workspace,
      schedule: stateVersions.schedule,
    },
    files: STATE_UNITS.map(({ unit }) => {
      const entry = files.find((item) => item.unit === unit);
      const present = entry?.present === true;
      return {
        unit,
        present,
        bytes: present ? entry.bytes : 0,
        sha256: present ? entry.sha256 : null,
      };
    }),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function parseStorageUnitBytes(rawBytes, expectedUnit, label) {
  let text;
  try {
    text = rawBytes.toString('utf8');
  } catch {
    throw new ShellError('UPGRADE_STATE_UNREADABLE', `${label} cannot be decoded as UTF-8`);
  }
  if (text.includes('\uFFFD')) {
    throw new ShellError('UPGRADE_STATE_UNREADABLE', `${label} contains invalid UTF-8 sequences`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ShellError('UPGRADE_STATE_UNREADABLE', `${label} is not valid JSON`);
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.unit)) {
    throw new ShellError('UPGRADE_STATE_UNREADABLE', `${label} is missing top-level unit metadata`);
  }
  if (parsed.unit.name !== expectedUnit) {
    throw new ShellError(
      'UPGRADE_STATE_UNREADABLE',
      `${label} declares unit.name "${String(parsed.unit.name ?? '')}", expected "${expectedUnit}"`,
    );
  }
  if (!Number.isSafeInteger(parsed.unit.version) || parsed.unit.version < 0) {
    throw new ShellError('UPGRADE_STATE_UNREADABLE', `${label} declares a non-integer unit.version`);
  }
  return parsed.unit.version;
}

function compactUtcStamp(date) {
  return date.toISOString().replace(/[-:.]/gu, '');
}

function writeAndFsyncFile(filePath, content, mode = 0o600) {
  const fd = openSync(filePath, 'wx', mode);
  try {
    writeFileSync(fd, content);
    try {
      chmodSync(filePath, mode);
    } catch {
      // Windows chmod may no-op; open mode already applied on POSIX.
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function fsyncDirectoryBestEffort(dirPath) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = openSync(dirPath, 'r');
    fsyncSync(fd);
  } catch {
    // Some filesystems do not support directory fsync; file fsyncs already succeeded.
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function ensurePrivateDirectory(dirPath, errorCode) {
  let stat;
  try {
    stat = lstatSync(dirPath, { throwIfNoEntry: false });
  } catch (error) {
    throw new ShellError(errorCode, `could not inspect directory (${error?.code ?? 'UNKNOWN'})`);
  }
  if (stat !== undefined) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new ShellError(errorCode, `${dirPath} must be a real directory, not a file or symbolic link`);
    }
    try {
      chmodSync(dirPath, 0o700);
    } catch {
      // Best-effort permission tightening on existing directory.
    }
    return;
  }
  try {
    mkdirSync(dirPath, { mode: 0o700 });
    chmodSync(dirPath, 0o700);
  } catch (error) {
    throw new ShellError(errorCode, `could not create directory (${error?.code ?? 'UNKNOWN'})`);
  }
}

function isStrictChildPath(parentDir, childPath) {
  const rel = relative(parentDir, childPath);
  return rel !== '' && !rel.startsWith('..') && !rel.includes(`..${sep}`) && !isAbsolute(rel);
}

function lstatOrShellError(path, errorCode, label) {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch (error) {
    throw new ShellError(errorCode, `cannot inspect ${label} (${error?.code ?? 'UNKNOWN'})`);
  }
}

function statOrShellError(path, errorCode, label) {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch (error) {
    throw new ShellError(errorCode, `cannot inspect ${label} (${error?.code ?? 'UNKNOWN'})`);
  }
}

/**
 * Inspect `<DSH_HOME>/storages/workspace.json` and `schedule.json` without modifying disk.
 *
 * @param {string | { dshHome?: string, env?: Record<string, string|undefined>, home?: string }} [input]
 */
export function inspectUpgradeState(input = {}) {
  const options = typeof input === 'string' ? { dshHome: input } : (input ?? {});
  const resolvedDshHome = resolveUpgradeDshHome(options);
  const homeStat = lstatOrShellError(resolvedDshHome, 'UPGRADE_STATE_UNREADABLE', 'DSH_HOME');
  if (homeStat !== undefined) {
    const resolvedHomeStat = homeStat.isSymbolicLink()
      ? statOrShellError(resolvedDshHome, 'UPGRADE_STATE_UNREADABLE', 'DSH_HOME')
      : homeStat;
    if (resolvedHomeStat === undefined || !resolvedHomeStat.isDirectory()) {
      throw new ShellError('UPGRADE_STATE_UNREADABLE', 'DSH_HOME is not a directory');
    }
  }
  const storagesDir = join(resolvedDshHome, 'storages');
  const storagesStat = lstatOrShellError(storagesDir, 'UPGRADE_STATE_UNREADABLE', 'DSH_HOME/storages');
  if (storagesStat !== undefined && (storagesStat.isSymbolicLink() || !storagesStat.isDirectory())) {
    throw new ShellError('UPGRADE_STATE_UNREADABLE', 'DSH_HOME/storages is not a regular directory');
  }

  const files = [];
  const rawByUnit = new Map();
  const stateVersions = { workspace: null, schedule: null };

  for (const { unit, relativePath } of STATE_UNITS) {
    const absolutePath = join(resolvedDshHome, ...relativePath.split('/'));
    let fileStat;
    try {
      fileStat = lstatSync(absolutePath, { throwIfNoEntry: false });
    } catch (error) {
      throw new ShellError('UPGRADE_STATE_UNREADABLE', `cannot stat ${relativePath} (${error?.code ?? 'UNKNOWN'})`);
    }
    if (fileStat === undefined) {
      files.push({ unit, relativePath, present: false, bytes: 0, sha256: null, version: null });
      continue;
    }
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new ShellError('UPGRADE_STATE_UNREADABLE', `${relativePath} must be a regular file`);
    }
    let rawBytes;
    try {
      rawBytes = readFileSync(absolutePath);
    } catch (error) {
      throw new ShellError('UPGRADE_STATE_UNREADABLE', `cannot read ${relativePath} (${error?.code ?? 'UNKNOWN'})`);
    }
    const version = parseStorageUnitBytes(rawBytes, unit, relativePath);
    const digest = sha256Hex(rawBytes);
    stateVersions[unit] = version;
    rawByUnit.set(unit, rawBytes);
    files.push({
      unit,
      relativePath,
      present: true,
      bytes: rawBytes.length,
      sha256: digest,
      version,
    });
  }

  const needsSnapshot = files.some((entry) => entry.present && entry.version < MIN_ACCEPTED_UNIT_VERSION);
  const sourceDigest = computeStateSourceDigest(stateVersions, files);
  const presentBytes = files.reduce((sum, entry) => sum + (entry.present ? entry.bytes : 0), 0);

  return {
    dshHome: resolvedDshHome,
    storagesDirPresent: storagesStat !== undefined,
    needsSnapshot,
    presentBytes,
    stateVersions,
    sourceDigest,
    files: files.map(({ unit, relativePath, present, bytes, sha256 }) => ({
      unit,
      relativePath,
      present,
      bytes,
      sha256,
    })),
    rawByUnit,
  };
}

/**
 * Verify a state snapshot directory's manifest, schema, path boundaries, and SHA-256/byte integrity.
 *
 * @param {string} snapshotDir
 * @param {{ expectedTargetDshVersion?: string }} [options]
 */
export function verifySnapshot(snapshotDir, { expectedTargetDshVersion } = {}) {
  if (typeof snapshotDir !== 'string' || snapshotDir.trim() === '') {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot directory path is required');
  }
  const resolvedDir = resolve(snapshotDir.trim());
  const dirStat = lstatOrShellError(resolvedDir, 'UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot directory');
  if (dirStat === undefined || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot directory does not exist or is a symbolic link');
  }

  const manifestPath = join(resolvedDir, 'manifest.json');
  const manifestStat = lstatOrShellError(manifestPath, 'UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest.json');
  if (manifestStat === undefined || manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest.json is missing or not a regular file');
  }

  let manifestText;
  try {
    manifestText = readFileSync(manifestPath, 'utf8');
  } catch (error) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot manifest.json cannot be read (${error?.code ?? 'UNKNOWN'})`);
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest.json is not valid JSON');
  }

  if (!isPlainObject(manifest) || manifest.schema !== STATE_BACKUP_SCHEMA) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest schema is invalid');
  }
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt))) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest createdAt is invalid');
  }
  if (!isPlainObject(manifest.source) || manifest.source.profile !== DESKTOP_PROFILE) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest source.profile must be heluo-desktop');
  }
  if (typeof manifest.source.appVersion !== 'string' || manifest.source.appVersion.trim() === '') {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest source.appVersion is invalid');
  }
  if (!isPlainObject(manifest.source.stateVersions)) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest source.stateVersions is invalid');
  }
  if (!isPlainObject(manifest.target) || typeof manifest.target.dshVersion !== 'string' || manifest.target.dshVersion.trim() === '') {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest target.dshVersion is invalid');
  }
  if (expectedTargetDshVersion !== undefined && manifest.target.dshVersion !== expectedTargetDshVersion) {
    throw new ShellError(
      'UPGRADE_STATE_INVALID_SNAPSHOT',
      `snapshot target.dshVersion "${manifest.target.dshVersion}" does not match current DSH "${expectedTargetDshVersion}"`,
    );
  }
  if (typeof manifest.sourceDigest !== 'string' || !SHA256_HEX.test(manifest.sourceDigest)) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest sourceDigest is invalid');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length !== STATE_UNITS.length) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest files list is invalid');
  }

  const storagesDir = join(resolvedDir, 'storages');
  const storagesStat = lstatOrShellError(storagesDir, 'UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot storages directory');
  if (storagesStat !== undefined && (storagesStat.isSymbolicLink() || !storagesStat.isDirectory())) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot storages entry is not a regular directory');
  }

  const rawByUnit = new Map();
  for (let index = 0; index < STATE_UNITS.length; index += 1) {
    const expected = STATE_UNITS[index];
    const entry = manifest.files[index];
    if (!isPlainObject(entry) || entry.unit !== expected.unit) {
      throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file entry ${index} does not match unit ${expected.unit}`);
    }
    if (typeof entry.relativePath !== 'string' || entry.relativePath !== expected.relativePath) {
      throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file entry ${expected.unit} has unexpected relativePath`);
    }
    const candidatePath = resolve(resolvedDir, ...entry.relativePath.split('/'));
    if (!isStrictChildPath(resolvedDir, candidatePath)) {
      throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file path escapes snapshot directory: ${entry.relativePath}`);
    }
    const recordedVersion = manifest.source.stateVersions[expected.unit];
    if (entry.present === true) {
      if (!Number.isSafeInteger(recordedVersion) || recordedVersion < 0) {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot stateVersions.${expected.unit} must be a non-negative integer`);
      }
      if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || typeof entry.sha256 !== 'string' || !SHA256_HEX.test(entry.sha256)) {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file metadata for ${expected.unit} is invalid`);
      }
      if (storagesStat === undefined) {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot storages directory is missing for ${expected.unit}`);
      }
      const fileStat = lstatOrShellError(candidatePath, 'UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file ${entry.relativePath}`);
      if (fileStat === undefined || fileStat.isSymbolicLink() || !fileStat.isFile()) {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file ${entry.relativePath} is missing or not a regular file`);
      }
      let rawBytes;
      try {
        rawBytes = readFileSync(candidatePath);
      } catch {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file ${entry.relativePath} cannot be read`);
      }
      if (rawBytes.length !== entry.bytes || sha256Hex(rawBytes) !== entry.sha256) {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file ${entry.relativePath} failed byte/SHA-256 verification`);
      }
      let actualVersion;
      try {
        actualVersion = parseStorageUnitBytes(rawBytes, expected.unit, entry.relativePath);
      } catch {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file ${entry.relativePath} is not a valid ${expected.unit} storage document`);
      }
      if (actualVersion !== recordedVersion) {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file ${entry.relativePath} version does not match manifest`);
      }
      rawByUnit.set(expected.unit, rawBytes);
    } else if (entry.present === false) {
      if (recordedVersion !== null) {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `absent snapshot unit ${expected.unit} must record null version`);
      }
      if (entry.bytes !== 0 || entry.sha256 !== null) {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `absent snapshot unit ${expected.unit} must record 0 bytes and null sha256`);
      }
      if (lstatOrShellError(candidatePath, 'UPGRADE_STATE_INVALID_SNAPSHOT', `absent snapshot unit ${expected.unit}`) !== undefined) {
        throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `absent snapshot unit ${expected.unit} unexpectedly exists on disk`);
      }
    } else {
      throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', `snapshot file entry ${expected.unit} has non-boolean present flag`);
    }
  }

  const expectedSourceDigest = computeStateSourceDigest(manifest.source.stateVersions, manifest.files);
  if (manifest.sourceDigest !== expectedSourceDigest) {
    throw new ShellError('UPGRADE_STATE_INVALID_SNAPSHOT', 'snapshot manifest sourceDigest does not match file entries');
  }

  return { snapshotDir: resolvedDir, manifest, rawByUnit };
}

function isPurePreUpgradeSnapshot(manifest) {
  const versions = manifest?.source?.stateVersions;
  if (!isPlainObject(versions)) return false;
  return STATE_UNITS.every(({ unit }) => {
    const version = versions[unit];
    return version === null || (Number.isSafeInteger(version) && version >= 0 && version < MIN_ACCEPTED_UNIT_VERSION);
  });
}

function tryReuseCurrentSnapshot(snapshotRoot, targetDshVersion, inspected) {
  const currentPath = join(snapshotRoot, 'current.json');
  let currentStat;
  try {
    currentStat = lstatSync(currentPath, { throwIfNoEntry: false });
  } catch {
    return null;
  }
  if (currentStat === undefined || currentStat.isSymbolicLink() || !currentStat.isFile()) return null;
  let pointer;
  try {
    pointer = JSON.parse(readFileSync(currentPath, 'utf8'));
  } catch {
    return null;
  }
  if (
    !isPlainObject(pointer)
    || pointer.schema !== STATE_CURRENT_SCHEMA
    || typeof pointer.snapshotDir !== 'string'
    || pointer.snapshotDir.trim() === ''
    || pointer.targetDshVersion !== targetDshVersion
  ) {
    return null;
  }
  const exactDigestMatch = pointer.sourceDigest === inspected.sourceDigest;
  const hasMigratedUnit = STATE_UNITS.some(({ unit }) => {
    const version = inspected.stateVersions[unit];
    return Number.isSafeInteger(version) && version >= MIN_ACCEPTED_UNIT_VERSION;
  });
  if (!exactDigestMatch && !hasMigratedUnit) return null;

  const candidateDir = resolve(snapshotRoot, pointer.snapshotDir.trim());
  if (!isStrictChildPath(snapshotRoot, candidateDir) || dirname(candidateDir) !== snapshotRoot) {
    return null;
  }
  try {
    const verified = verifySnapshot(candidateDir, { expectedTargetDshVersion: targetDshVersion });
    if (exactDigestMatch && verified.manifest.sourceDigest === inspected.sourceDigest) {
      return verified;
    }
    // DSH 0.4 schedule (`compatibleVersions: [1, 2]`) writes nothing on open/decode until
    // a schedule mutation occurs, while workspace migrates to v3 immediately on startup.
    // Once any active unit is >=3, preserve and reuse the verified pre-0.4 snapshot instead
    // of overwriting current.json (or pruning the pure v2 backup) with a mixed v3/v2 snapshot.
    if (hasMigratedUnit && isPurePreUpgradeSnapshot(verified.manifest)) {
      return verified;
    }
    return null;
  } catch {
    return null;
  }
}

function availableDiskBytes(snapshotRoot, statfsFn) {
  let stats;
  try {
    stats = statfsFn(snapshotRoot);
  } catch (error) {
    throw new ShellError('UPGRADE_STATE_SNAPSHOT_WRITE_FAILED', `cannot inspect available disk space (${error?.code ?? 'UNKNOWN'})`);
  }
  const blockSize = BigInt(stats?.bsize ?? stats?.frsize ?? 0);
  const availBlocks = BigInt(stats?.bavail ?? stats?.bfree ?? -1);
  if (blockSize <= 0n || availBlocks < 0n) {
    throw new ShellError('UPGRADE_STATE_SNAPSHOT_WRITE_FAILED', 'statfs returned invalid block counts');
  }
  return availBlocks * blockSize;
}

function pruneOldSnapshots(snapshotRoot, currentSnapshotDir, maxRetained = MAX_RETAINED_SNAPSHOTS) {
  let entries;
  try {
    entries = readdirSync(snapshotRoot);
  } catch {
    return [];
  }
  const validSnapshots = [];
  for (const name of entries) {
    if (!name.startsWith('snap-')) continue;
    const candidateDir = join(snapshotRoot, name);
    let stat;
    try {
      stat = lstatSync(candidateDir, { throwIfNoEntry: false });
    } catch {
      continue;
    }
    if (stat === undefined || stat.isSymbolicLink() || !stat.isDirectory()) continue;
    try {
      const verified = verifySnapshot(candidateDir);
      validSnapshots.push({
        name,
        dir: verified.snapshotDir,
        createdAtMs: Date.parse(verified.manifest.createdAt),
      });
    } catch {
      // Never delete unverified or unknown directories.
    }
  }
  validSnapshots.sort((left, right) => {
    if (right.createdAtMs !== left.createdAtMs) return right.createdAtMs - left.createdAtMs;
    return right.name.localeCompare(left.name);
  });

  const resolvedCurrent = resolve(currentSnapshotDir);
  const keep = new Set([resolvedCurrent]);
  for (const item of validSnapshots) {
    if (keep.size >= maxRetained) break;
    keep.add(item.dir);
  }

  const removed = [];
  for (const item of validSnapshots) {
    if (keep.has(item.dir)) continue;
    try {
      rmSync(item.dir, { recursive: true, force: true });
      removed.push(item.dir);
    } catch {
      // Best-effort retention cleanup after pointer publication succeeded.
    }
  }
  return removed;
}

/**
 * Gate every product-managed DSH entry before DSH is imported: snapshot & verify
 * any `<3` `workspace.json` / `schedule.json` state files, or fail closed.
 *
 * @param {{
 *   dshHome?: string,
 *   env?: Record<string, string|undefined>,
 *   home?: string,
 *   profile?: string,
 *   targetDshVersion: string,
 *   appVersion?: string,
 *   now?: () => Date | number | string,
 *   statfs?: typeof statfsSync,
 *   onWriteStep?: (step: string, context: object) => void,
 * }} input
 */
export function ensureUpgradeState(input = {}) {
  const {
    profile = DESKTOP_PROFILE,
    targetDshVersion,
    appVersion = defaultAppVersion(),
    now = () => new Date(),
    statfs = statfsSync,
    onWriteStep,
  } = input ?? {};

  if (profile !== DESKTOP_PROFILE) {
    throw new ShellError('UPGRADE_STATE_UNREADABLE', `unsupported profile "${String(profile)}" for upgrade state gate`);
  }
  if (typeof targetDshVersion !== 'string' || targetDshVersion.trim() === '') {
    throw new ShellError('UPGRADE_STATE_UNREADABLE', 'targetDshVersion is required for upgrade state gate');
  }
  const normalizedTargetVersion = targetDshVersion.trim();
  const normalizedAppVersion = typeof appVersion === 'string' && appVersion.trim() !== ''
    ? appVersion.trim()
    : defaultAppVersion();

  const inspected = inspectUpgradeState(input);
  if (!inspected.needsSnapshot) {
    return {
      status: 'no-op',
      snapshotDir: null,
      manifest: null,
      stateVersions: inspected.stateVersions,
    };
  }

  const archivesDir = join(inspected.dshHome, 'enterprise-archives');
  const snapshotRoot = join(archivesDir, 'dsh-state');
  const reused = tryReuseCurrentSnapshot(snapshotRoot, normalizedTargetVersion, inspected);
  if (reused !== null) {
    return {
      status: 'reused',
      snapshotDir: reused.snapshotDir,
      manifest: reused.manifest,
      stateVersions: inspected.stateVersions,
    };
  }

  if (!existsSync(inspected.dshHome)) {
    ensurePrivateDirectory(inspected.dshHome, 'UPGRADE_STATE_SNAPSHOT_WRITE_FAILED');
  }
  ensurePrivateDirectory(archivesDir, 'UPGRADE_STATE_SNAPSHOT_WRITE_FAILED');
  ensurePrivateDirectory(snapshotRoot, 'UPGRADE_STATE_SNAPSHOT_WRITE_FAILED');

  const requiredBytes = BigInt(2 * inspected.presentBytes + SNAPSHOT_HEADROOM_BYTES);
  const freeBytes = availableDiskBytes(snapshotRoot, statfs);
  if (freeBytes < requiredBytes) {
    throw new ShellError(
      'UPGRADE_STATE_SNAPSHOT_NO_SPACE',
      `insufficient disk space for upgrade state snapshot (required ${requiredBytes.toString()} bytes, available ${freeBytes.toString()} bytes)`,
    );
  }

  let stampDate = new Date(now());
  if (Number.isNaN(stampDate.getTime())) stampDate = new Date();
  const digestPrefix = inspected.sourceDigest.slice(0, 12);
  let snapName = `snap-${compactUtcStamp(stampDate)}-${digestPrefix}`;
  const snapshotPathExists = (path) => {
    try {
      return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
    } catch (error) {
      throw new ShellError('UPGRADE_STATE_SNAPSHOT_WRITE_FAILED', `failed to inspect snapshot directory (${error?.code ?? 'UNKNOWN'})`);
    }
  };
  while (snapshotPathExists(join(snapshotRoot, snapName))) {
    stampDate = new Date(stampDate.getTime() + 1);
    snapName = `snap-${compactUtcStamp(stampDate)}-${digestPrefix}`;
  }

  const createdAt = stampDate.toISOString();
  const finalDir = join(snapshotRoot, snapName);
  const tempDir = join(snapshotRoot, `.tmp-${snapName}-${randomUUID()}`);
  const tempCurrent = join(snapshotRoot, `.tmp-current-${randomUUID()}.json`);
  const currentPath = join(snapshotRoot, 'current.json');
  let finalDirCreated = false;

  const manifest = {
    schema: STATE_BACKUP_SCHEMA,
    createdAt,
    source: {
      profile: DESKTOP_PROFILE,
      appVersion: normalizedAppVersion,
      stateVersions: {
        workspace: inspected.stateVersions.workspace,
        schedule: inspected.stateVersions.schedule,
      },
    },
    target: {
      dshVersion: normalizedTargetVersion,
    },
    sourceDigest: inspected.sourceDigest,
    files: inspected.files,
  };

  try {
    mkdirSync(tempDir, { mode: 0o700 });
    chmodSync(tempDir, 0o700);

    if (inspected.files.some((entry) => entry.present)) {
      const tempStorages = join(tempDir, 'storages');
      mkdirSync(tempStorages, { mode: 0o700 });
      chmodSync(tempStorages, 0o700);
      for (const entry of inspected.files) {
        if (!entry.present) continue;
        const targetFile = join(tempDir, ...entry.relativePath.split('/'));
        writeAndFsyncFile(targetFile, inspected.rawByUnit.get(entry.unit), 0o600);
      }
      fsyncDirectoryBestEffort(tempStorages);
    }

    onWriteStep?.('after-files', { tempDir, snapshotRoot });

    writeAndFsyncFile(join(tempDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
    fsyncDirectoryBestEffort(tempDir);

    verifySnapshot(tempDir, { expectedTargetDshVersion: normalizedTargetVersion });

    onWriteStep?.('before-publish', { tempDir, finalDir, snapshotRoot });

    renameSync(tempDir, finalDir);
    finalDirCreated = true;
    fsyncDirectoryBestEffort(snapshotRoot);

    onWriteStep?.('before-pointer', { finalDir, snapshotRoot });

    const pointer = {
      schema: STATE_CURRENT_SCHEMA,
      snapshotDir: finalDir,
      targetDshVersion: normalizedTargetVersion,
      sourceDigest: inspected.sourceDigest,
    };
    writeAndFsyncFile(tempCurrent, `${JSON.stringify(pointer, null, 2)}\n`, 0o600);
    renameSync(tempCurrent, currentPath);
    fsyncDirectoryBestEffort(snapshotRoot);
  } catch (error) {
    try { rmSync(tempDir, { recursive: true, force: true }); } catch {}
    try { rmSync(tempCurrent, { force: true }); } catch {}
    if (finalDirCreated) {
      try { rmSync(finalDir, { recursive: true, force: true }); } catch {}
    }
    if (error instanceof ShellError) throw error;
    throw new ShellError(
      'UPGRADE_STATE_SNAPSHOT_WRITE_FAILED',
      `failed to create upgrade state snapshot (${error?.code ?? error?.message ?? 'UNKNOWN'})`,
    );
  }

  const pruned = pruneOldSnapshots(snapshotRoot, finalDir, MAX_RETAINED_SNAPSHOTS);
  return {
    status: 'created',
    snapshotDir: finalDir,
    manifest,
    stateVersions: inspected.stateVersions,
    pruned,
  };
}

/**
 * Atomically move active `<DSH_HOME>/storages/{workspace,schedule}.json` aside into
 * `enterprise-archives/dsh-state/restore-before-<timestamp>/storages/` and restore
 * the verified snapshot's `present: true` files.
 *
 * @param {{
 *   dshHome?: string,
 *   env?: Record<string, string|undefined>,
 *   home?: string,
 *   snapshotDir: string,
 *   profile?: string,
 *   targetDshVersion: string,
 *   now?: () => Date | number | string,
 *   onRestoreStep?: (step: string, context: object) => void,
 * }} input
 */
export function restoreSnapshot(input = {}) {
  const {
    snapshotDir,
    profile = DESKTOP_PROFILE,
    targetDshVersion,
    now = () => new Date(),
    onRestoreStep,
  } = input ?? {};

  if (profile !== DESKTOP_PROFILE) {
    throw new ShellError('UPGRADE_STATE_RESTORE_FAILED', `unsupported profile "${String(profile)}" for state restore`);
  }
  if (typeof targetDshVersion !== 'string' || targetDshVersion.trim() === '') {
    throw new ShellError('UPGRADE_STATE_RESTORE_FAILED', 'targetDshVersion is required for state restore');
  }
  const normalizedTargetVersion = targetDshVersion.trim();
  const resolvedDshHome = resolveUpgradeDshHome(input);
  const verified = verifySnapshot(snapshotDir, { expectedTargetDshVersion: normalizedTargetVersion });

  const homeStat = lstatOrShellError(resolvedDshHome, 'UPGRADE_STATE_RESTORE_FAILED', 'DSH_HOME');
  if (homeStat !== undefined) {
    const resolvedHomeStat = homeStat.isSymbolicLink()
      ? statOrShellError(resolvedDshHome, 'UPGRADE_STATE_RESTORE_FAILED', 'DSH_HOME')
      : homeStat;
    if (resolvedHomeStat === undefined || !resolvedHomeStat.isDirectory()) {
      throw new ShellError('UPGRADE_STATE_RESTORE_FAILED', 'DSH_HOME is not a directory');
    }
  }
  const storagesDir = join(resolvedDshHome, 'storages');
  const storagesStat = lstatOrShellError(storagesDir, 'UPGRADE_STATE_RESTORE_FAILED', 'DSH_HOME/storages');
  if (storagesStat !== undefined && (storagesStat.isSymbolicLink() || !storagesStat.isDirectory())) {
    throw new ShellError('UPGRADE_STATE_RESTORE_FAILED', 'DSH_HOME/storages is not a regular directory');
  }

  const activeFiles = new Map();
  for (const { unit, relativePath } of STATE_UNITS) {
    const activePath = join(resolvedDshHome, ...relativePath.split('/'));
    const stat = lstatOrShellError(activePath, 'UPGRADE_STATE_RESTORE_FAILED', `active ${relativePath}`);
    if (stat !== undefined && (stat.isSymbolicLink() || !stat.isFile())) {
      throw new ShellError('UPGRADE_STATE_RESTORE_FAILED', `active ${relativePath} is not a regular file`);
    }
    activeFiles.set(unit, { relativePath, activePath, existed: stat !== undefined });
  }

  if (!existsSync(resolvedDshHome)) {
    ensurePrivateDirectory(resolvedDshHome, 'UPGRADE_STATE_RESTORE_FAILED');
  }
  const archivesDir = join(resolvedDshHome, 'enterprise-archives');
  const stateRoot = join(archivesDir, 'dsh-state');
  ensurePrivateDirectory(archivesDir, 'UPGRADE_STATE_RESTORE_FAILED');
  ensurePrivateDirectory(stateRoot, 'UPGRADE_STATE_RESTORE_FAILED');

  const needsStoragesDir = verified.manifest.files.some((entry) => entry.present)
    || [...activeFiles.values()].some((item) => item.existed);
  if (needsStoragesDir) {
    ensurePrivateDirectory(storagesDir, 'UPGRADE_STATE_RESTORE_FAILED');
  }

  let stampDate = new Date(now());
  if (Number.isNaN(stampDate.getTime())) stampDate = new Date();
  let backupDir = join(stateRoot, `restore-before-${compactUtcStamp(stampDate)}`);
  const backupPathExists = (path) => {
    try {
      return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
    } catch (error) {
      throw new ShellError('UPGRADE_STATE_RESTORE_FAILED', `failed to inspect backup directory (${error?.code ?? 'UNKNOWN'})`);
    }
  };
  while (backupPathExists(backupDir)) {
    stampDate = new Date(stampDate.getTime() + 1);
    backupDir = join(stateRoot, `restore-before-${compactUtcStamp(stampDate)}`);
  }
  const backupStoragesDir = join(backupDir, 'storages');
  const receiptPath = join(backupDir, 'restore-receipt.json');

  const stagedTempFiles = new Map();
  const movedAside = [];
  const restored = [];

  const writeReceipt = (payload) => {
    const tmpReceipt = join(backupDir, `.tmp-receipt-${randomUUID()}.json`);
    try {
      writeAndFsyncFile(tmpReceipt, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
      renameSync(tmpReceipt, receiptPath);
    } finally {
      try { rmSync(tmpReceipt, { force: true }); } catch {}
    }
  };

  // Best-effort return to the exact pre-restore active state after a failed transaction:
  // moved-aside originals live in backupDir/storages and restored snapshot files replace
  // active paths; files that did not exist before the restore are removed again.
  const rollbackMovedAside = () => {
    const rolledBack = [];
    const rollbackFailures = [];
    for (const relativePath of [...movedAside].reverse()) {
      const activePath = join(resolvedDshHome, ...relativePath.split('/'));
      const asidePath = join(backupDir, ...relativePath.split('/'));
      try {
        const asideStat = lstatSync(asidePath, { throwIfNoEntry: false });
        if (asideStat === undefined || asideStat.isSymbolicLink() || !asideStat.isFile()) {
          throw Object.assign(new Error('aside backup is missing'), { code: 'ASIDE_MISSING' });
        }
        const activeStat = lstatSync(activePath, { throwIfNoEntry: false });
        let replacedPath = null;
        if (activeStat !== undefined) {
          if (!restored.includes(relativePath) || activeStat.isSymbolicLink() || !activeStat.isFile()) {
            throw Object.assign(new Error('active path is occupied'), { code: 'ACTIVE_OCCUPIED' });
          }
          replacedPath = join(backupDir, `.rollback-replaced-${relativePath.replace(/\//gu, '-')}-${randomUUID()}`);
          renameSync(activePath, replacedPath);
        }
        try {
          renameSync(asidePath, activePath);
        } catch (renameError) {
          if (replacedPath !== null) {
            try { renameSync(replacedPath, activePath); } catch {}
          }
          throw renameError;
        }
        if (replacedPath !== null) {
          try { rmSync(replacedPath, { force: true }); } catch {}
        }
        rolledBack.push(relativePath);
      } catch (error) {
        rollbackFailures.push({ relativePath, code: error?.code ?? error?.message ?? 'UNKNOWN' });
      }
    }
    // Restored files with no moved-aside original were absent before this restore.
    for (const relativePath of [...restored].reverse()) {
      if (movedAside.includes(relativePath)) continue;
      const activePath = join(resolvedDshHome, ...relativePath.split('/'));
      try {
        const activeStat = lstatSync(activePath, { throwIfNoEntry: false });
        if (activeStat !== undefined) {
          if (activeStat.isSymbolicLink() || !activeStat.isFile()) {
            throw Object.assign(new Error('restored path is not a regular file'), { code: 'ACTIVE_OCCUPIED' });
          }
          rmSync(activePath, { force: true });
        }
        rolledBack.push(relativePath);
      } catch (error) {
        rollbackFailures.push({ relativePath, code: error?.code ?? error?.message ?? 'UNKNOWN' });
      }
    }
    if (rolledBack.length > 0 && needsStoragesDir) fsyncDirectoryBestEffort(storagesDir);
    return { rolledBack, rollbackFailures };
  };

  try {
    mkdirSync(backupDir, { mode: 0o700 });
    chmodSync(backupDir, 0o700);
    mkdirSync(backupStoragesDir, { mode: 0o700 });
    chmodSync(backupStoragesDir, 0o700);

    // Pre-stage and re-verify every present snapshot file before moving active files aside,
    // guaranteeing no half-written active state file can ever be left behind.
    for (const entry of verified.manifest.files) {
      if (!entry.present) continue;
      const rawBytes = verified.rawByUnit.get(entry.unit);
      const tempRestorePath = join(storagesDir, `.tmp-restore-${entry.unit}-${randomUUID()}.json`);
      stagedTempFiles.set(entry.unit, tempRestorePath);
      writeAndFsyncFile(tempRestorePath, rawBytes, 0o600);
      const checkBytes = readFileSync(tempRestorePath);
      if (checkBytes.length !== entry.bytes || sha256Hex(checkBytes) !== entry.sha256) {
        throw new ShellError('UPGRADE_STATE_RESTORE_FAILED', `staged restore file for ${entry.unit} failed verification`);
      }
    }

    writeReceipt({
      schema: STATE_RESTORE_RECEIPT_SCHEMA,
      status: 'in-progress',
      startedAt: stampDate.toISOString(),
      snapshot: verified.snapshotDir,
      movedAside: [],
      restored: [],
    });

    for (const { unit, relativePath } of STATE_UNITS) {
      const active = activeFiles.get(unit);
      if (!active.existed) continue;
      const asidePath = join(backupDir, ...relativePath.split('/'));
      renameSync(active.activePath, asidePath);
      movedAside.push(relativePath);
    }
    fsyncDirectoryBestEffort(backupStoragesDir);

    onRestoreStep?.('after-move-aside', { backupDir, storagesDir });

    for (const entry of verified.manifest.files) {
      if (!entry.present) continue;
      const tempRestorePath = stagedTempFiles.get(entry.unit);
      const activePath = activeFiles.get(entry.unit).activePath;
      renameSync(tempRestorePath, activePath);
      stagedTempFiles.delete(entry.unit);
      restored.push(entry.relativePath);
      onRestoreStep?.('after-restore-file', { relativePath: entry.relativePath, backupDir, storagesDir });
    }
    if (needsStoragesDir) fsyncDirectoryBestEffort(storagesDir);

    writeReceipt({
      schema: STATE_RESTORE_RECEIPT_SCHEMA,
      status: 'dsh-state-restored',
      completedAt: new Date().toISOString(),
      snapshot: verified.snapshotDir,
      movedAside,
      restored,
    });
    fsyncDirectoryBestEffort(backupDir);
  } catch (error) {
    for (const tempPath of stagedTempFiles.values()) {
      try { rmSync(tempPath, { force: true }); } catch {}
    }
    const rollback = movedAside.length === 0 && restored.length === 0
      ? { rolledBack: [], rollbackFailures: [] }
      : rollbackMovedAside();
    if (existsSync(backupDir)) {
      try {
        writeReceipt({
          schema: STATE_RESTORE_RECEIPT_SCHEMA,
          status: 'failed',
          failedAt: new Date().toISOString(),
          snapshot: verified.snapshotDir,
          movedAside,
          restored,
          rolledBack: rollback.rolledBack,
          rollbackFailures: rollback.rollbackFailures,
          error: error?.code ?? error?.message ?? 'UNKNOWN',
        });
      } catch {
        // Keep the original failure; rollback evidence stays in the backup receipt when writable.
      }
      fsyncDirectoryBestEffort(backupDir);
    }
    const rollbackDetails = {
      rollback: rollback.rollbackFailures.length === 0 ? 'completed' : 'incomplete',
      ...(rollback.rollbackFailures.length === 0 ? {} : { rollbackFailures: rollback.rollbackFailures }),
    };
    if (error instanceof ShellError) {
      if (existsSync(backupDir)) {
        error.details = {
          ...(isPlainObject(error.details) ? error.details : {}),
          backup: backupDir,
          ...rollbackDetails,
        };
      }
      throw error;
    }
    throw new ShellError(
      'UPGRADE_STATE_RESTORE_FAILED',
      `failed to restore DSH state snapshot (${error?.code ?? error?.message ?? 'UNKNOWN'})`,
      existsSync(backupDir) ? { backup: backupDir, ...rollbackDetails } : undefined,
    );
  }

  return {
    status: 'dsh-state-restored',
    snapshot: verified.snapshotDir,
    restored,
    backup: backupDir,
  };
}
