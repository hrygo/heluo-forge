/**
 * The renderer health state machine on its own: how many endings in a window
 * are still retried, when the user is given the status page instead, and how an
 * unresponsive page is waited for. The clock and the timers are the test's, so
 * a whole minute of crashes happens at once.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { RENDERER_CRASH_LOOP, createRendererHealth, rendererGoneCode } from '../src/renderer-health.mjs';

/** A clock whose timers run only when it advances. */
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimer(fn, ms) {
      const id = nextId;
      nextId += 1;
      timers.set(id, { id, fn, at: now + ms });
      return { id, unref() { return this; } };
    },
    clearTimer(timer) {
      if (timer !== null && typeof timer === 'object') timers.delete(timer.id);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.values()]
          .filter((timer) => timer.at <= target)
          .sort((left, right) => left.at - right.at)[0];
        if (due === undefined) break;
        timers.delete(due.id);
        now = due.at;
        due.fn();
      }
      now = target;
    },
    pending: () => timers.size,
  };
}

test('a renderer ending has the code of its Electron reason', () => {
  assert.equal(rendererGoneCode('crashed'), 'RENDERER_CRASHED');
  assert.equal(rendererGoneCode('oom'), 'RENDERER_OOM');
  assert.equal(rendererGoneCode('killed'), 'RENDERER_KILLED');
  assert.equal(rendererGoneCode('abnormal-exit'), 'RENDERER_ABNORMAL_EXIT');
  assert.equal(rendererGoneCode('launch-failed'), 'RENDERER_LAUNCH_FAILED');
  assert.equal(rendererGoneCode('integrity-failure'), 'RENDERER_INTEGRITY_FAILURE');
  assert.equal(rendererGoneCode('clean-exit'), 'RENDERER_CLEAN_EXIT');
  assert.equal(rendererGoneCode('not-a-reason'), 'RENDERER_GONE');
  assert.equal(rendererGoneCode(undefined), 'RENDERER_GONE');
});

test('a clean exit is normal and is not counted as a crash', () => {
  const clock = fakeClock();
  const health = createRendererHealth({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  assert.deepEqual(health.onGone({ reason: 'clean-exit' }), { action: 'ignore', code: 'RENDERER_CLEAN_EXIT', reason: 'clean-exit' });
  assert.deepEqual(health.onGone({ reason: 'crashed' }), {
    action: 'reload', code: 'RENDERER_CRASHED', reason: 'crashed', attempt: 1, delayMs: 1_000,
  });
});

test('two crashes reload with backoff; the third in the window falls back to the status page', () => {
  const clock = fakeClock();
  const health = createRendererHealth({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    maxAutoReloads: 2, windowMs: 60_000, backoffMs: [1_000, 3_000],
  });
  assert.deepEqual(health.onGone({ reason: 'crashed', exitCode: 139 }), {
    action: 'reload', code: 'RENDERER_CRASHED', reason: 'crashed', attempt: 1, delayMs: 1_000,
  });
  assert.deepEqual(health.onGone({ reason: 'oom', exitCode: 137 }), {
    action: 'reload', code: 'RENDERER_OOM', reason: 'oom', attempt: 2, delayMs: 3_000,
  });
  assert.deepEqual(health.onGone({ reason: 'killed', exitCode: 9 }), {
    action: 'fallback', code: RENDERER_CRASH_LOOP, reasonCode: 'RENDERER_KILLED', reason: 'killed', attempt: 3,
  });
});

test('a crash older than the window no longer counts', () => {
  const clock = fakeClock();
  const health = createRendererHealth({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    maxAutoReloads: 2, windowMs: 60_000, backoffMs: [1_000, 3_000],
  });
  assert.equal(health.onGone({ reason: 'crashed' }).attempt, 1);
  assert.equal(health.onGone({ reason: 'crashed' }).attempt, 2);
  clock.advance(60_001);
  // The two crashes have left the window: the next two are reloaded again.
  assert.equal(health.onGone({ reason: 'crashed' }).attempt, 1);
  assert.equal(health.onGone({ reason: 'crashed' }).attempt, 2);
  assert.equal(health.snapshot().crashes, 2);
});

test('a renderer that cannot launch or fails integrity falls back at once with its own code', () => {
  const clock = fakeClock();
  const health = createRendererHealth({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    maxAutoReloads: 2, windowMs: 60_000,
  });
  // First ending: not retried, and the code is the cause's own, not the loop's.
  assert.deepEqual(health.onGone({ reason: 'launch-failed' }), {
    action: 'fallback', code: 'RENDERER_LAUNCH_FAILED', reasonCode: 'RENDERER_LAUNCH_FAILED', reason: 'launch-failed', attempt: 1,
  });
  assert.deepEqual(health.onGone({ reason: 'integrity-failure' }), {
    action: 'fallback', code: 'RENDERER_INTEGRITY_FAILURE', reasonCode: 'RENDERER_INTEGRITY_FAILURE', reason: 'integrity-failure', attempt: 2,
  });
});

test('a reset lets the next crash be reloaded again', () => {
  const clock = fakeClock();
  const health = createRendererHealth({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    maxAutoReloads: 2, windowMs: 60_000,
  });
  health.onGone({ reason: 'crashed' });
  health.onGone({ reason: 'crashed' });
  health.reset();
  assert.equal(health.snapshot().crashes, 0);
  assert.equal(health.onGone({ reason: 'crashed' }).attempt, 1);
});

test('an unresponsive page is waited for; responsive ends the wait and the timeout never fires', () => {
  const clock = fakeClock();
  let timeouts = 0;
  const health = createRendererHealth({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    unresponsiveGraceMs: 15_000, onUnresponsiveTimeout: () => { timeouts += 1; },
  });
  assert.equal(health.onUnresponsive(), true);
  assert.equal(health.onUnresponsive(), false, 'one prompt per grace period');
  clock.advance(14_999);
  assert.equal(timeouts, 0);
  assert.equal(health.onResponsive(), true);
  assert.equal(health.onResponsive(), false, 'nothing is waiting any more');
  clock.advance(15_000);
  assert.equal(timeouts, 0);
});

test('a timeout is told once; waiting again arms a new period; dispose stops it', () => {
  const clock = fakeClock();
  let timeouts = 0;
  const health = createRendererHealth({
    now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    unresponsiveGraceMs: 15_000, onUnresponsiveTimeout: () => { timeouts += 1; },
  });
  health.onUnresponsive();
  clock.advance(15_000);
  assert.equal(timeouts, 1);
  assert.equal(health.waitAgain(), true);
  clock.advance(15_000);
  assert.equal(timeouts, 2);
  health.dispose();
  assert.equal(health.onUnresponsive(), false);
  clock.advance(15_000);
  assert.equal(timeouts, 2);
  assert.equal(health.snapshot().waiting, false);
});
