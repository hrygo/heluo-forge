import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const BOOT_FAILURE_THRESHOLD = 2;

export function readBootWatchdog(watchdogPath) {
  try {
    const raw = readFileSync(watchdogPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      version: typeof parsed.version === 'string' ? parsed.version : '',
      consecutiveBootFailures: Number.isInteger(parsed.consecutiveBootFailures) ? parsed.consecutiveBootFailures : 0,
      blockedVersion: typeof parsed.blockedVersion === 'string' ? parsed.blockedVersion : null,
      lastBootStartedAt: typeof parsed.lastBootStartedAt === 'string' ? parsed.lastBootStartedAt : null,
    };
  } catch {
    return null;
  }
}

export function writeBootWatchdog(watchdogPath, state) {
  mkdirSync(dirname(watchdogPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${watchdogPath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, watchdogPath);
}

/**
 * Record a boot attempt. If `file.version !== currentVersion`, resets
 * `version` to `currentVersion` and `consecutiveBootFailures` to `1` before
 * checking `blockedVersion`. Triggers rollback when `consecutiveBootFailures >= 2`.
 */
export function beginBootWatchdog({
  watchdogPath,
  currentVersion,
  now = () => new Date().toISOString(),
}) {
  const existing = readBootWatchdog(watchdogPath);
  const blockedVersion = existing?.blockedVersion ?? null;
  const sameVersion = existing !== null && existing.version === currentVersion;
  const consecutiveBootFailures = sameVersion ? existing.consecutiveBootFailures + 1 : 1;

  const nextState = {
    version: currentVersion,
    consecutiveBootFailures,
    blockedVersion,
    lastBootStartedAt: now(),
  };
  writeBootWatchdog(watchdogPath, nextState);

  return {
    state: nextState,
    shouldRollback: consecutiveBootFailures >= BOOT_FAILURE_THRESHOLD,
    isBlockedVersion: blockedVersion !== null && blockedVersion === currentVersion,
  };
}

export function markBootHealthy({ watchdogPath, currentVersion, now = () => new Date().toISOString() }) {
  const existing = readBootWatchdog(watchdogPath);
  const nextState = {
    version: currentVersion,
    consecutiveBootFailures: 0,
    blockedVersion: existing?.blockedVersion ?? null,
    lastBootStartedAt: existing?.lastBootStartedAt ?? now(),
  };
  writeBootWatchdog(watchdogPath, nextState);
  return nextState;
}

export function recordBlockedVersion({ watchdogPath, version, now = () => new Date().toISOString() }) {
  const existing = readBootWatchdog(watchdogPath);
  const nextState = {
    version: existing?.version ?? version,
    consecutiveBootFailures: 0,
    blockedVersion: version,
    lastBootStartedAt: existing?.lastBootStartedAt ?? now(),
  };
  writeBootWatchdog(watchdogPath, nextState);
  return nextState;
}

/**
 * `before-quit` may clear the failure counter ONLY when:
 * (a) the main window is ready and `/api/health` returned 200, OR
 * (b) the shell is parked in a healthy pre-boot human gate (`AWAITING_IAM_LOGIN`
 *     or `AWAITING_CONCURRENCY_RELEASE`) with zero boot errors recorded.
 */
export function canClearWatchdogOnBeforeQuit({
  healthReady = false,
  parkedState = null,
  hasBootError = false,
} = {}) {
  if (healthReady) return true;
  if (!hasBootError && (parkedState === 'AWAITING_IAM_LOGIN' || parkedState === 'AWAITING_CONCURRENCY_RELEASE')) {
    return true;
  }
  return false;
}
