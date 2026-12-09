import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { createPowerMonitor } from '../src/power-monitor.mjs';

function createFakeClock(initialMs = 1_000_000) {
  let currentMs = initialMs;
  let nextId = 1;
  const timers = new Map();

  function setTimer(fn, delayMs) {
    const id = nextId++;
    timers.set(id, { fn, runAt: currentMs + Math.max(0, delayMs) });
    return id;
  }

  function clearTimer(id) {
    timers.delete(id);
  }

  function advanceBy(ms) {
    const targetMs = currentMs + ms;
    while (true) {
      let nextEntry = null;
      for (const [id, entry] of timers.entries()) {
        if (entry.runAt <= targetMs && (nextEntry === null || entry.runAt < nextEntry.runAt)) {
          nextEntry = { id, ...entry };
        }
      }
      if (nextEntry === null) break;
      timers.delete(nextEntry.id);
      currentMs = nextEntry.runAt;
      nextEntry.fn();
    }
    currentMs = targetMs;
  }

  return {
    now: () => currentMs,
    setTimer,
    clearTimer,
    advanceBy,
    pendingCount: () => timers.size,
  };
}

function createSpyLog() {
  const entries = [];
  return {
    entries,
    info: (event, detail) => entries.push({ level: 'info', event, detail }),
    debug: (event, detail) => entries.push({ level: 'debug', event, detail }),
  };
}

test('returns null when powerMonitor is absent or lacks .on()', () => {
  assert.equal(createPowerMonitor({}), null);
  assert.equal(createPowerMonitor({ powerMonitor: null }), null);
  assert.equal(createPowerMonitor({ powerMonitor: {} }), null);
});

test('suspend pauses timers, short sleep probes after 3s without update check, and lock/unlock only log debug', () => {
  const powerMonitor = new EventEmitter();
  const clock = createFakeClock(10_000);
  const log = createSpyLog();
  let suspendCount = 0;
  let resumeCalls = [];
  let probeCalls = [];
  let updateCheckCount = 0;

  const controller = createPowerMonitor({
    powerMonitor,
    log,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    updateIntervalMs: 4 * 60 * 60 * 1000,
    onSuspend: () => { suspendCount += 1; },
    onResume: (info) => resumeCalls.push(info),
    onResumeProbe: (info) => probeCalls.push(info),
    onResumeUpdateCheck: () => { updateCheckCount += 1; },
  });

  assert.ok(controller);

  powerMonitor.emit('lock-screen');
  powerMonitor.emit('unlock-screen');
  assert.deepEqual(
    log.entries.map((entry) => [entry.level, entry.event]),
    [['debug', 'power.lock'], ['debug', 'power.unlock']],
  );
  assert.equal(probeCalls.length, 0);

  powerMonitor.emit('suspend');
  assert.equal(suspendCount, 1);

  clock.advanceBy(60_000);
  powerMonitor.emit('resume');
  assert.deepEqual(resumeCalls, [{ sleepDurationMs: 60_000 }]);
  assert.equal(probeCalls.length, 0);

  clock.advanceBy(2_999);
  assert.equal(probeCalls.length, 0);
  clock.advanceBy(1);
  assert.deepEqual(probeCalls, [{ sleepDurationMs: 60_000 }]);

  clock.advanceBy(20_000);
  assert.equal(updateCheckCount, 0);
  controller.dispose();
});

test('long sleep (>= updateIntervalMs) triggers catch-up update check after 12s', () => {
  const powerMonitor = new EventEmitter();
  const clock = createFakeClock(10_000);
  const log = createSpyLog();
  const intervalMs = 4 * 60 * 60 * 1000;
  let probeCalls = [];
  let updateCheckCount = 0;

  const controller = createPowerMonitor({
    powerMonitor,
    log,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    updateIntervalMs: intervalMs,
    onResumeProbe: (info) => probeCalls.push(info),
    onResumeUpdateCheck: () => { updateCheckCount += 1; },
  });

  powerMonitor.emit('suspend');
  clock.advanceBy(intervalMs + 5_000);
  powerMonitor.emit('resume');

  clock.advanceBy(3_000);
  assert.deepEqual(probeCalls, [{ sleepDurationMs: intervalMs + 5_000 }]);
  assert.equal(updateCheckCount, 0);

  clock.advanceBy(8_999);
  assert.equal(updateCheckCount, 0);
  clock.advanceBy(1);
  assert.equal(updateCheckCount, 1);

  const resumeLog = log.entries.find((entry) => entry.event === 'power.resume');
  assert.deepEqual(resumeLog, {
    level: 'info',
    event: 'power.resume',
    detail: { sleepDurationMs: intervalMs + 5_000 },
  });
  controller.dispose();
});

test('rapid suspend/resume cycles debounce probe and update timers', () => {
  const powerMonitor = new EventEmitter();
  const clock = createFakeClock(10_000);
  const intervalMs = 4 * 60 * 60 * 1000;
  let probeCalls = [];
  let updateCheckCount = 0;

  const controller = createPowerMonitor({
    powerMonitor,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    updateIntervalMs: intervalMs,
    onResumeProbe: (info) => probeCalls.push(info),
    onResumeUpdateCheck: () => { updateCheckCount += 1; },
  });

  powerMonitor.emit('suspend');
  clock.advanceBy(intervalMs);
  powerMonitor.emit('resume');

  // Re-suspend before 3s probe fires.
  clock.advanceBy(1_500);
  powerMonitor.emit('suspend');
  clock.advanceBy(intervalMs);
  powerMonitor.emit('resume');

  clock.advanceBy(2_999);
  assert.equal(probeCalls.length, 0);
  clock.advanceBy(1);
  assert.equal(probeCalls.length, 1);

  clock.advanceBy(9_000);
  assert.equal(updateCheckCount, 1);
  controller.dispose();
});

test('shutdown triggers graceful onOsShutdown and dispose detaches listeners and clears timers', () => {
  const powerMonitor = new EventEmitter();
  const clock = createFakeClock(10_000);
  const log = createSpyLog();
  let shutdownCount = 0;
  let probeCount = 0;

  const controller = createPowerMonitor({
    powerMonitor,
    log,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onResumeProbe: () => { probeCount += 1; },
    onOsShutdown: () => { shutdownCount += 1; },
  });

  powerMonitor.emit('suspend');
  clock.advanceBy(1_000);
  powerMonitor.emit('resume');
  assert.equal(clock.pendingCount(), 1);

  powerMonitor.emit('shutdown');
  assert.equal(shutdownCount, 1);
  assert.ok(log.entries.some((entry) => entry.level === 'info' && entry.event === 'power.shutdown'));

  controller.dispose();
  assert.equal(clock.pendingCount(), 0);
  assert.equal(powerMonitor.listenerCount('suspend'), 0);
  assert.equal(powerMonitor.listenerCount('resume'), 0);
  assert.equal(powerMonitor.listenerCount('lock-screen'), 0);
  assert.equal(powerMonitor.listenerCount('unlock-screen'), 0);
  assert.equal(powerMonitor.listenerCount('shutdown'), 0);

  clock.advanceBy(10_000);
  powerMonitor.emit('shutdown');
  assert.equal(probeCount, 0);
  assert.equal(shutdownCount, 1);
});
