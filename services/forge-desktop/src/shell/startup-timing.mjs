/**
 * How long a boot took, stage by stage, told once the workspace page has
 * loaded or failed to. The line is what tells a slow start from a broken one;
 * it carries durations and cache enablement. A boot that measured nothing says nothing.
 *
 * One recorder per boot, made by `shell.mjs`: every stage that measures itself
 * reports its duration here, and nothing else holds it.
 */

/**
 * @param {{log: object, telemetry?: object, elapsedMs: (startedAt: number) => number, envSource?: () => string|null|undefined}} shell the shell's log, clock and env source
 */
export function createStartupTiming({ log, elapsedMs, envSource, telemetry }) {
  let bootAt = 0;
  const timings = {};
  let told = false;

  /** The boot begins; every stage is measured from here. */
  function begin() {
    bootAt = performance.now();
  }

  /** A stage ended: how long it took, under its own name. */
  function stage(name, startedAt) {
    timings[name] = elapsedMs(startedAt);
  }

  function verificationStage(name, ms) {
    if (['treeHashMs', 'hostVersionMs', 'dumpConfigMs'].includes(name) && Number.isSafeInteger(ms) && ms >= 0) {
      timings[name] = ms;
    }
  }

  function hostLoaded({ hostModuleLoadMs, compileCacheEnabled, hostProcessInitMs, hostHookSetupMs }) {
    timings.hostModuleLoadMs = hostModuleLoadMs;
    timings.compileCacheEnabled = compileCacheEnabled;
    if (Number.isSafeInteger(hostProcessInitMs) && hostProcessInitMs >= 0) {
      timings.hostProcessInitMs = hostProcessInitMs;
    }
    if (Number.isSafeInteger(hostHookSetupMs) && hostHookSetupMs >= 0) {
      timings.hostHookSetupMs = hostHookSetupMs;
    }
  }

  /** First time the window was shown, measured from process start. */
  function windowReady() {
    timings.windowReadyMs ??= Math.round(performance.now());
  }

  /** The boot's durations, told once: a later call, or a boot that measured nothing, says nothing. */
  function tell(outcome) {
    if (told || Object.keys(timings).length === 0) return;
    told = true;
    const { windowReadyMs, envMs, firstRunMs, verifyMs, assetsVerifyMs, updateCheckMs, runtimeMs, loadMs } = timings;
    const source = envSource?.();
    const bootMs = elapsedMs(bootAt);
    telemetry?.record?.({ action: 'launch', outcome: outcome === 'loaded' ? 'success' : 'failed', duration_ms: bootMs });
    log.info('startup.timing', {
      outcome, bootMs, windowReadyMs, envMs,
      ...(source == null ? {} : { envSource: source }),
      firstRunMs, verifyMs, assetsVerifyMs, updateCheckMs, runtimeMs, loadMs,
      cliPrepareMs: timings.cliPrepareMs, treeHashMs: timings.treeHashMs,
      hostVersionMs: timings.hostVersionMs, dumpConfigMs: timings.dumpConfigMs,
      orphanReclaimMs: timings.orphanReclaimMs, hostProcessInitMs: timings.hostProcessInitMs,
      hostHookSetupMs: timings.hostHookSetupMs, hostModuleLoadMs: timings.hostModuleLoadMs,
      compileCacheEnabled: timings.compileCacheEnabled,
      verifyWaitMs: timings.verifyWaitMs, hostSpawnMs: timings.hostSpawnMs,
      hostReadyMs: timings.hostReadyMs, handoffMs: timings.handoffMs,
    });
  }

  return { begin, stage, verificationStage, hostLoaded, windowReady, tell };
}
