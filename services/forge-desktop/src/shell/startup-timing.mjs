/**
 * How long a boot took, stage by stage, told once the workspace page has
 * loaded or failed to. The line is what tells a slow start from a broken one;
 * it carries durations only. A boot that measured nothing says nothing.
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
    try {
      telemetry?.record?.({ action: 'launch', outcome: outcome === 'loaded' ? 'success' : 'failed', duration_ms: bootMs });
    } catch { /* optional telemetry must not block startup timing or window presentation */ }
    log.info('startup.timing', {
      outcome, bootMs, windowReadyMs, envMs,
      ...(source == null ? {} : { envSource: source }),
      firstRunMs, verifyMs, assetsVerifyMs, updateCheckMs, runtimeMs, loadMs,
    });
  }

  return { begin, stage, windowReady, tell };
}
