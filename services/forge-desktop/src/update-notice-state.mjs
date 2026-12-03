import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { compareSemver } from './updater.mjs';

const SCHEMA = 1;
const DEFER_MS = 24 * 60 * 60 * 1000;

function validVersion(version) {
  try {
    compareSemver(version, version);
    return true;
  } catch {
    return false;
  }
}

function versionIdentity(version) {
  return version.trim().replace(/^v/u, '');
}

function sameVersion(a, b) {
  return typeof a === 'string' && typeof b === 'string' && versionIdentity(a) === versionIdentity(b);
}

function isPid(pid) {
  return Number.isInteger(pid) && pid > 0 && pid <= 0x7fff_ffff;
}

function checkProcess(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'ESRCH' ? false : null;
  }
}

function readRecord(path, scope) {
  const empty = { schema: SCHEMA, scope, offer: null, deferral: null, install: null, updatedVersion: null, acknowledged: [] };
  if (!path) return empty;

  try {
    const record = JSON.parse(readFileSync(path, 'utf8'));
    if (record?.schema !== SCHEMA || record.scope !== scope) return empty;
    if (record.offer !== null && !validVersion(record.offer)) return empty;
    if (record.deferral !== null && (!validVersion(record.deferral?.version) || !Number.isSafeInteger(record.deferral.until))) return empty;
    if (record.install !== null && (!validVersion(record.install?.version)
      || (record.install.pid !== null && !isPid(record.install.pid))
      || typeof record.install.failed !== 'boolean')) return empty;
    if (record.updatedVersion !== null && !validVersion(record.updatedVersion)) return empty;
    if (!Array.isArray(record.acknowledged) || !record.acknowledged.every(validVersion)) return empty;

    return record;
  } catch {
    return empty;
  }
}

function writeRecord(path, record) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  let written = false;
  try {
    writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx', flush: true });
    written = true;
    renameSync(temporary, path);
  } catch (error) {
    if (written || error?.code !== 'EEXIST') {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // Report the write failure even if cleanup also fails.
      }
    }
    throw error;
  }
}

/** Local update notices are owned by the main process and scoped to one feed and channel. */
export function createUpdateNoticeState({ path, scope, currentVersion, now = () => new Date(), processRunning = checkProcess }) {
  let record = readRecord(path, scope);
  const currentVersionIsValid = validVersion(currentVersion);

  function save(next) {
    if (path) writeRecord(path, next);
    record = next;
  }

  function findUpdatedVersion() {
    if (!currentVersionIsValid || record.acknowledged.some((version) => sameVersion(version, currentVersion))) return null;
    return [record.updatedVersion, record.install?.version, record.offer]
      .find((version) => sameVersion(version, currentVersion)) ?? null;
  }

  function failInstall() {
    if (record.install !== null && !record.install.failed) {
      save({ ...record, install: { ...record.install, failed: true } });
    }
  }

  return {
    observeOffer(version) {
      if (!validVersion(version) || sameVersion(record.offer, version)) return;
      save({
        ...record,
        offer: version,
        deferral: sameVersion(record.deferral?.version, version) ? record.deferral : null,
        updatedVersion: findUpdatedVersion(),
      });
    },
    isDeferred(version) {
      return sameVersion(record.deferral?.version, version) && now().getTime() < record.deferral.until;
    },
    defer(version) {
      if (!validVersion(version)) return;
      const until = now().getTime() + DEFER_MS;
      if (!Number.isSafeInteger(until)) throw new RangeError('Invalid update reminder deadline');
      save({ ...record, deferral: { version, until } });
    },
    beginInstall(version) {
      if (!validVersion(version)) return;
      save({ ...record, install: { version, pid: null, failed: false }, updatedVersion: findUpdatedVersion() });
    },
    setInstallerPid(pid) {
      if (record.install === null || record.install.failed || !isPid(pid)) return;
      save({ ...record, install: { ...record.install, pid } });
    },
    failInstall,
    status(targetVersion) {
      const updatedVersion = findUpdatedVersion();
      if (updatedVersion !== null) return { phase: 'updated', version: updatedVersion };
      const install = record.install;
      if (!currentVersionIsValid || install === null || compareSemver(currentVersion, install.version) >= 0) return null;
      if (!install.failed && install.pid !== null && processRunning(install.pid) === false) failInstall();
      if (record.install.failed && targetVersion !== undefined && !sameVersion(install.version, targetVersion)) return null;
      return { phase: record.install.failed ? 'failed' : 'pending', version: install.version };
    },
    acknowledgeUpdated(version) {
      if (!sameVersion(findUpdatedVersion(), version)) return;
      save({
        ...record,
        offer: sameVersion(record.offer, version) ? null : record.offer,
        deferral: sameVersion(record.deferral?.version, version) ? null : record.deferral,
        install: sameVersion(record.install?.version, version) ? null : record.install,
        updatedVersion: null,
        acknowledged: [...record.acknowledged, version],
      });
    },
  };
}
