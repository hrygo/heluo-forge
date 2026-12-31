import {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_RUNTIME_DEPS,
  mergeRuntimeDepSpecs,
  readUserSettings,
  resolveDshHome,
  runtimeDepsRoot,
  writeUserPreference,
} from './config.mjs';
import { createPnpmRunner } from './pnpm-runner.mjs';
import { resolveDep } from './resolver.mjs';
import { runtimeDepsBinDir, syncExportedBins } from './bin-export.mjs';

const PRIORITIES = Object.freeze({ high: 2, low: 1 });

function normalizePriority(priority) {
  return priority === 'low' ? 'low' : 'high';
}

/**
 * Create the runtime dependency manager.
 *
 * Design guarantees (Issue #1229):
 * - No extra state machine, no `withUse` reference counting.
 * - Real-time stateless checks (`resolve`, `checkUpdate`, `installOrUpdate`).
 * - Parallel version checks (`Promise.allSettled`) + single background async **serial** install queue.
 * - Priority preemption (`high` manual > `low` background) + Singleflight dedup per logical ID.
 * - Controlled `<DSH_HOME>/runtime-deps/bin/` export for declared CLI deps (Windows native `.exe` priority).
 * - Background startup reconcile + 24h `.unref()` timer; `dispose()` never uninstalls packages.
 * - Public `deps` surface has strictly 3 methods: `resolve`, `onChanged`, `install`.
 */
export function createRuntimeDepsManager({
  dshHome = resolveDshHome(),
  rootDir = runtimeDepsRoot(dshHome),
  profileDir = null,
  packageManager = null,
  zone = null,
  enterpriseConfig = null,
  defaults = DEFAULT_RUNTIME_DEPS,
  platform = process.platform,
  fs,
  exec,
  runner: injectedRunner = null,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  checkTimeoutMs,
  installTimeoutMs,
  logger = null,
} = {}) {
  const runner = injectedRunner ?? createPnpmRunner({
    rootDir,
    profileDir,
    packageManager,
    exec,
    checkTimeoutMs,
    installTimeoutMs,
  });

  let disposed = false;
  let timer = null;
  let running = false;
  let activeId = null;
  /** @type {Map<string, Promise<object>>} */
  const inFlightViews = new Map();
  /** @type {Map<string, string>} */
  const lastCheckedVersions = new Map();

  /** @type {Map<string, Set<(resolved: object) => void>>} */
  const listeners = new Map();
  /** @type {Map<string, { id: string, priority: 'high' | 'low', promise: Promise<object>, resolve: Function }>} */
  const inFlight = new Map();
  /** @type {Array<{ id: string, priority: 'high' | 'low', resolve: Function }>} */
  const queue = [];

  function logDebug(code, detail = '') {
    try {
      logger?.debug?.(`forge-runtime-deps: ${code}${detail ? ` (${detail})` : ''}`);
    } catch { /* ignore logger unavailability */ }
  }

  function currentSpecs() {
    const userSettings = readUserSettings(rootDir);
    return mergeRuntimeDepSpecs({
      defaults,
      enterpriseConfig,
      zone,
      userSettings,
    });
  }

  function resolveById(id) {
    if (typeof id !== 'string' || id.trim() === '') {
      return Object.freeze({
        id: '',
        ready: false,
        source: 'none',
        packageName: null,
        version: null,
        packageDir: null,
        binPath: null,
        entryPath: null,
      });
    }
    const specs = currentSpecs();
    const spec = specs[id] ?? { id, kind: 'cli', bin: null, entry: null, packageName: null, binPath: null };
    return resolveDep(spec, { rootDir, platform, ...(fs ? { fs } : {}) });
  }

  function syncBins() {
    return syncExportedBins({
      rootDir,
      specs: currentSpecs(),
      platform,
      ...(fs ? { fs } : {}),
    });
  }

  function emitChanged(id, resolved) {
    const callbacks = [
      ...(listeners.get(id) ?? []),
      ...(listeners.get('*') ?? []),
    ];
    for (const listener of callbacks) {
      try {
        listener(resolved);
      } catch {
        // One plugin's listener error must not break notifications to others.
      }
    }
  }

  function onChanged(id, listener) {
    if (typeof id !== 'string' || id === '' || typeof listener !== 'function') {
      return () => {};
    }
    let bucket = listeners.get(id);
    if (!bucket) {
      bucket = new Set();
      listeners.set(id, bucket);
    }
    bucket.add(listener);
    return () => {
      bucket.delete(listener);
      if (bucket.size === 0) listeners.delete(id);
    };
  }

  function pickNextJob() {
    if (queue.length === 0) return null;
    let bestIndex = 0;
    for (let i = 1; i < queue.length; i += 1) {
      if (PRIORITIES[queue[i].priority] > PRIORITIES[queue[bestIndex].priority]) {
        bestIndex = i;
      }
    }
    return queue.splice(bestIndex, 1)[0];
  }

  function clearCheckedVersionIfMatches(id, targetVersion) {
    if (targetVersion !== null && lastCheckedVersions.get(id) === targetVersion) {
      lastCheckedVersions.delete(id);
    }
  }

  async function runJob(job) {
    const { id, priority } = job;
    const specs = currentSpecs();
    const spec = specs[id];
    if (!spec || !spec.packageName) {
      return Object.freeze({
        ok: false,
        id,
        changed: false,
        locked: false,
        reason: 'not-configured',
        message: 'no package is configured for the active network zone',
        resolved: resolveById(id),
      });
    }

    const before = resolveById(id);
    const targetVersion = lastCheckedVersions.get(id) ?? null;
    const result = targetVersion !== null
      ? await runner.installOrUpdate(spec.packageName, { version: targetVersion })
      : await runner.installOrUpdate(spec.packageName);
    const after = resolveById(id);

    if (!result.ok) {
      if (result.locked) {
        logDebug('LOCKED_SKIP', `${id} priority=${priority}`);
        return Object.freeze({
          ok: false,
          id,
          changed: false,
          locked: true,
          reason: 'file-locked',
          message: priority === 'high'
            ? '依赖文件正被占用，请关闭相关进程后重试'
            : 'skipped silent upgrade due to file lock',
          resolved: after,
        });
      }
      clearCheckedVersionIfMatches(id, targetVersion);
      logDebug('INSTALL_FAILED', `${id} reason=${result.reason}${result.message ? ` detail=${result.message}` : ''}`);
      return Object.freeze({
        ok: false,
        id,
        changed: false,
        locked: false,
        reason: result.reason ?? 'install-failed',
        message: result.message ?? 'install failed',
        resolved: after,
      });
    }

    syncBins();
    if (targetVersion !== null && (!after.ready || after.version !== targetVersion)) {
      clearCheckedVersionIfMatches(id, targetVersion);
      logDebug('VERSION_MISMATCH', `${id} expected=${targetVersion} actual=${after.version ?? 'none'}`);
      return Object.freeze({
        ok: false,
        id,
        changed: false,
        locked: false,
        reason: 'version-mismatch',
        message: `安装后版本不符：预期 ${targetVersion}，实际 ${after.version ?? '未安装'}`,
        resolved: after,
      });
    }
    clearCheckedVersionIfMatches(id, targetVersion);
    const changed = before.ready !== after.ready
      || before.version !== after.version
      || before.binPath !== after.binPath
      || before.entryPath !== after.entryPath;
    if (changed) {
      emitChanged(id, after);
    }

    return Object.freeze({
      ok: true,
      id,
      changed,
      locked: false,
      reason: null,
      resolved: after,
    });
  }

  async function drainQueue() {
    if (running || disposed) return;
    running = true;
    try {
      while (!disposed) {
        const job = pickNextJob();
        if (!job) break;
        activeId = job.id;
        let outcome;
        try {
          outcome = await runJob(job);
        } catch (error) {
          outcome = Object.freeze({
            ok: false,
            id: job.id,
            changed: false,
            locked: false,
            reason: 'unexpected-error',
            message: typeof error?.message === 'string' ? error.message : 'unexpected error',
            resolved: resolveById(job.id),
          });
        } finally {
          activeId = null;
          inFlight.delete(job.id);
        }
        job.resolve(outcome);
      }
    } finally {
      running = false;
    }
  }

  /**
   * Enqueue an install/upgrade for `id` with Singleflight dedup and `high` > `low` priority preemption.
   */
  function install(id, { priority = 'high' } = {}) {
    if (disposed) {
      return Promise.resolve(Object.freeze({
        ok: false,
        id: typeof id === 'string' ? id : '',
        changed: false,
        locked: false,
        reason: 'disposed',
        resolved: resolveById(id),
      }));
    }
    const normalizedPriority = normalizePriority(priority);
    const existing = inFlight.get(id);
    if (existing) {
      // Promote queued low-priority job to high when a manual/high request arrives.
      if (PRIORITIES[normalizedPriority] > PRIORITIES[existing.priority]) {
        existing.priority = normalizedPriority;
        const queuedItem = queue.find((item) => item.id === id);
        if (queuedItem) queuedItem.priority = normalizedPriority;
      }
      return existing.promise;
    }

    let settle;
    const promise = new Promise((resolve) => {
      settle = resolve;
    });
    const entry = { id, priority: normalizedPriority, promise, resolve: settle };
    inFlight.set(id, entry);
    queue.push({ id, priority: normalizedPriority, resolve: settle });
    void drainQueue();
    return promise;
  }

  /**
   * Parallel check across all configured dependencies (`Promise.allSettled`).
   * - Missing package → enqueue `'low'` install.
   * - Installed + `autoUpdate !== false` + newer version → enqueue `'low'` upgrade.
   * - Timeout / network error → silent skip (diagnostic log only).
   */
  function checkPackageVersion(packageName) {
    const existing = inFlightViews.get(packageName);
    if (existing) return existing;
    const pending = Promise.resolve(runner.checkUpdate(packageName)).finally(() => {
      if (inFlightViews.get(packageName) === pending) {
        inFlightViews.delete(packageName);
      }
    });
    inFlightViews.set(packageName, pending);
    return pending;
  }

  async function checkUpdates({ autoEnqueue = true, forceCheck = false, priority = 'low' } = {}) {
    if (disposed) return [];
    const effectivePriority = normalizePriority(priority);
    const specs = currentSpecs();
    const entries = Object.values(specs).filter((spec) => spec.packageName !== null);

    const settled = await Promise.allSettled(
      entries.map(async (spec) => {
        const current = resolveById(spec.id);
        if (!current.ready) {
          if (autoEnqueue && !disposed) {
            void install(spec.id, { priority: effectivePriority });
          }
          return Object.freeze({
            id: spec.id,
            status: 'missing',
            currentVersion: null,
            latestVersion: null,
            enqueued: autoEnqueue && !disposed,
          });
        }

        if (spec.autoUpdate === false && forceCheck !== true) {
          return Object.freeze({
            id: spec.id,
            status: 'auto-update-disabled',
            currentVersion: current.version,
            latestVersion: null,
            enqueued: false,
          });
        }

        const checked = await checkPackageVersion(spec.packageName);
        if (!checked.ok) {
          logDebug('CHECK_SKIPPED', `${spec.id} reason=${checked.reason}${checked.message ? ` detail=${checked.message}` : ''}`);
          return Object.freeze({
            id: spec.id,
            status: 'check-skipped',
            reason: checked.reason,
            currentVersion: current.version,
            latestVersion: null,
            enqueued: false,
          });
        }

        if (typeof checked.latestVersion === 'string' && checked.latestVersion !== '') {
          lastCheckedVersions.set(spec.id, checked.latestVersion);
        }
        const needsUpdate = current.version !== checked.latestVersion;
        if (needsUpdate && autoEnqueue && !disposed) {
          void install(spec.id, { priority: effectivePriority });
        }
        return Object.freeze({
          id: spec.id,
          status: needsUpdate ? 'update-available' : 'up-to-date',
          currentVersion: current.version,
          latestVersion: checked.latestVersion,
          enqueued: needsUpdate && autoEnqueue && !disposed,
        });
      }),
    );

    return settled
      .filter((item) => item.status === 'fulfilled')
      .map((item) => item.value);
  }

  function list() {
    const specs = currentSpecs();
    return Object.values(specs).map((spec) => {
      const resolved = resolveById(spec.id);
      return Object.freeze({
        id: spec.id,
        kind: spec.kind,
        zone: spec.zone,
        packageName: spec.packageName,
        ready: resolved.ready,
        source: resolved.source,
        version: resolved.version,
        binPath: resolved.binPath,
        entryPath: resolved.entryPath,
        autoUpdate: spec.autoUpdate,
        busy: activeId === spec.id || inFlight.has(spec.id),
      });
    });
  }

  function updatePreference(id, patch) {
    const specs = currentSpecs();
    if (!Object.hasOwn(specs, id)) {
      return { ok: false, code: 'UNKNOWN_DEP_ID', message: `unknown runtime dependency: ${id}` };
    }
    const saved = writeUserPreference(rootDir, id, patch);
    if (!saved.ok) return saved;
    syncBins();
    const resolved = resolveById(id);
    emitChanged(id, resolved);
    return { ok: true, id, resolved, item: list().find((item) => item.id === id) ?? null };
  }

  function setAllAutoUpdate(enabled) {
    if (typeof enabled !== 'boolean') {
      return { ok: false, code: 'INVALID_AUTO_UPDATE', message: 'autoUpdate must be a boolean' };
    }
    const specs = currentSpecs();
    for (const id of Object.keys(specs)) {
      const saved = writeUserPreference(rootDir, id, { autoUpdate: enabled });
      if (!saved.ok) return saved;
    }
    return { ok: true, autoUpdate: enabled, items: list() };
  }

  function start() {
    if (disposed || timer !== null) return;
    syncBins();
    queueMicrotask(() => {
      if (!disposed) void checkUpdates({ autoEnqueue: true });
    });
    if (typeof pollIntervalMs === 'number' && pollIntervalMs > 0) {
      timer = setInterval(() => {
        if (!disposed) void checkUpdates({ autoEnqueue: true });
      }, pollIntervalMs);
      timer.unref?.();
    }
  }

  /**
   * Stop periodic timer and future background work.
   * Never uninstalls or deletes packages in `<DSH_HOME>/runtime-deps/`.
   */
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    while (queue.length > 0) {
      const job = queue.shift();
      inFlight.delete(job.id);
      job.resolve(Object.freeze({
        ok: false,
        id: job.id,
        changed: false,
        locked: false,
        reason: 'disposed',
        resolved: resolveById(job.id),
      }));
    }
    listeners.clear();
  }

  /** Public contract mounted on `forgeEnterpriseBase.deps` — strictly 3 methods. */
  const deps = Object.freeze({
    resolve: resolveById,
    onChanged,
    install,
  });

  return Object.freeze({
    deps,
    rootDir,
    binDir: runtimeDepsBinDir(rootDir),
    list,
    syncBins,
    checkUpdates,
    updatePreference,
    setAllAutoUpdate,
    start,
    dispose,
  });
}
