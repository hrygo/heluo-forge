import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  WINDOW_STATE_SCHEMA,
  createWindowStateStore,
  isWindowVisible,
  parseWindowState,
  resolveInitialBounds,
} from '../src/window-state.mjs';

const PRIMARY = { x: 0, y: 0, width: 1920, height: 1080 };
const LEFT = { x: -1920, y: 0, width: 1920, height: 1080 };

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'heluo-window-state-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('first start, with nothing remembered, centres the default size on the primary work area', () => {
  assert.deepEqual(resolveInitialBounds({ saved: null, displays: [PRIMARY], primaryDisplay: PRIMARY }), {
    x: 320, y: 140, width: 1280, height: 800, maximized: false,
  });
});

test('remembered geometry is restored where it still fits', () => {
  assert.deepEqual(
    resolveInitialBounds({ saved: { x: 100, y: 80, width: 1400, height: 900, maximized: false }, displays: [PRIMARY], primaryDisplay: PRIMARY }),
    { x: 100, y: 80, width: 1400, height: 900, maximized: false },
  );
});

test('a window on a secondary display left of the primary keeps its negative coordinates', () => {
  assert.deepEqual(
    resolveInitialBounds({ saved: { x: -1800, y: 60, width: 1280, height: 800, maximized: false }, displays: [PRIMARY, LEFT], primaryDisplay: PRIMARY }),
    { x: -1800, y: 60, width: 1280, height: 800, maximized: false },
  );
});

test('unplugging that display brings the window back to the primary, keeping its size', () => {
  assert.deepEqual(
    resolveInitialBounds({ saved: { x: -1800, y: 60, width: 1280, height: 800, maximized: false }, displays: [PRIMARY], primaryDisplay: PRIMARY }),
    { x: 320, y: 140, width: 1280, height: 800, maximized: false },
  );
});

test('a wider secondary display keeps a window wider than the primary at its saved size', () => {
  const wide = { x: 1920, y: 0, width: 3440, height: 1440 };
  assert.deepEqual(
    resolveInitialBounds({ saved: { x: 2000, y: 100, width: 3000, height: 1000, maximized: false }, displays: [PRIMARY, wide], primaryDisplay: PRIMARY }),
    { x: 2000, y: 100, width: 3000, height: 1000, maximized: false },
  );
});

test('a window straddling two displays picks the display it overlaps most regardless of display order', () => {
  const wide = { x: 1920, y: 0, width: 3440, height: 1440 };
  const saved = { x: 1700, y: 100, width: 3000, height: 1000, maximized: false };
  const expected = { x: 1700, y: 100, width: 3000, height: 1000, maximized: false };
  assert.deepEqual(resolveInitialBounds({ saved, displays: [PRIMARY, wide], primaryDisplay: PRIMARY }), expected);
  assert.deepEqual(resolveInitialBounds({ saved, displays: [wide, PRIMARY], primaryDisplay: PRIMARY }), expected);
});

test('a saved size clamped to the display it lands on is restored there', () => {
  assert.deepEqual(
    resolveInitialBounds({ saved: { x: -1800, y: 60, width: 4000, height: 900, maximized: false }, displays: [PRIMARY, LEFT], primaryDisplay: PRIMARY }),
    { x: -1800, y: 60, width: 1920, height: 900, maximized: false },
  );
});

test('a saved size that only fits once the window really sits on a display falls back', () => {
  // On the left display the clamped window would hang from x=-3800 with only a
  // sliver reachable; the saved place is judged with the size it would really
  // be shown at, not with a pre-clamp that flatters the overlap either way.
  assert.deepEqual(
    resolveInitialBounds({ saved: { x: -3800, y: 60, width: 4000, height: 900, maximized: false }, displays: [PRIMARY, LEFT], primaryDisplay: PRIMARY }),
    { x: 0, y: 90, width: 1920, height: 900, maximized: false },
  );
});

test('a remembered size larger than the work area is clamped into it', () => {
  assert.deepEqual(
    resolveInitialBounds({ saved: { x: 100, y: 80, width: 4000, height: 3000, maximized: false }, displays: [PRIMARY], primaryDisplay: PRIMARY }),
    { x: 100, y: 80, width: 1920, height: 1080, maximized: false },
  );
});

test('a remembered size below the minimum is raised to it', () => {
  assert.deepEqual(
    resolveInitialBounds({ saved: { x: 100, y: 80, width: 600, height: 400, maximized: false }, displays: [PRIMARY], primaryDisplay: PRIMARY }),
    { x: 100, y: 80, width: 960, height: 640, maximized: false },
  );
});

test('a work area smaller than the minimum wins over the default and the minimum', () => {
  const small = { x: 0, y: 0, width: 860, height: 570 };
  assert.deepEqual(resolveInitialBounds({ saved: null, displays: [small], primaryDisplay: small }), {
    x: 0, y: 0, width: 860, height: 570, maximized: false,
  });
});

test('a maximized memory keeps the normal geometry underneath it', () => {
  assert.deepEqual(
    resolveInitialBounds({ saved: { x: 120, y: 90, width: 1400, height: 900, maximized: true }, displays: [PRIMARY], primaryDisplay: PRIMARY }),
    { x: 120, y: 90, width: 1400, height: 900, maximized: true },
  );
});

test('a sliver in a corner is not visible, and neither is a top edge nobody can grab', () => {
  assert.equal(isWindowVisible({ x: 1850, y: 100, width: 1280, height: 800 }, [PRIMARY]), false);
  assert.equal(isWindowVisible({ x: 100, y: 1050, width: 1280, height: 800 }, [PRIMARY]), false);
  assert.equal(isWindowVisible({ x: 100, y: 100, width: 1280, height: 800 }, [PRIMARY]), true);
  assert.deepEqual(
    resolveInitialBounds({ saved: { x: 1850, y: 100, width: 1280, height: 800, maximized: false }, displays: [PRIMARY], primaryDisplay: PRIMARY }),
    { x: 320, y: 140, width: 1280, height: 800, maximized: false },
  );
});

test('no usable display means no bounds at all', () => {
  assert.equal(resolveInitialBounds({ saved: null, displays: [], primaryDisplay: null }), null);
  assert.equal(resolveInitialBounds({ saved: null, displays: [{ width: 0, height: 0 }], primaryDisplay: { width: 0, height: 0 } }), null);
});

test('only a complete record of the current schema reads as a memory', () => {
  assert.deepEqual(
    parseWindowState(JSON.stringify({ schema: 1, x: -100, y: 40, width: 1280, height: 800, maximized: true })),
    { x: -100, y: 40, width: 1280, height: 800, maximized: true },
  );
  for (const text of [
    'not json',
    'null',
    '[]',
    JSON.stringify({ schema: 2, x: 0, y: 0, width: 1280, height: 800, maximized: false }),
    JSON.stringify({ schema: 1, x: 0, y: 0, width: 1280, height: 800 }),
    JSON.stringify({ schema: 1, x: 0, y: 0, width: 1280, height: 800, maximized: 'yes' }),
    JSON.stringify({ schema: 1, x: 0, y: 0, width: 0, height: 800, maximized: false }),
    JSON.stringify({ schema: 1, x: 0, y: 0, width: 1280.5, height: 800, maximized: false }),
    JSON.stringify({ schema: 1, x: 0.5, y: 0, width: 1280, height: 800, maximized: false }),
    JSON.stringify({ schema: 1, x: '0', y: 0, width: 1280, height: 800, maximized: false }),
    JSON.stringify({ schema: 1, y: 0, width: 1280, height: 800, maximized: false }),
  ]) {
    assert.equal(parseWindowState(text), null, text);
  }
});

test('geometry is written atomically, without the minimized or fullscreen state, and read back', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'nested', 'window-state.json');
  const store = createWindowStateStore({ path });

  assert.equal(store.load(), null);
  assert.equal(store.save({ x: -1920, y: 0, width: 1280, height: 800, maximized: false }), true);
  assert.deepEqual(store.load(), { x: -1920, y: 0, width: 1280, height: 800, maximized: false });
  const record = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(record, { schema: WINDOW_STATE_SCHEMA, x: -1920, y: 0, width: 1280, height: 800, maximized: false });
  assert.equal('minimized' in record, false);
  assert.equal('fullscreen' in record, false);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('a corrupt record reports a controlled code, reads as no memory and is replaced on the next save', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'window-state.json');
  writeFileSync(path, '{"schema":1,"x":');
  const codes = [];
  const store = createWindowStateStore({ path, onError: (code) => codes.push(code) });

  assert.equal(store.load(), null);
  assert.deepEqual(codes, ['WINDOW_STATE_INVALID']);
  assert.equal(store.save({ x: 10, y: 20, width: 1280, height: 800, maximized: true }), true);
  assert.deepEqual(store.load(), { x: 10, y: 20, width: 1280, height: 800, maximized: true });
  assert.deepEqual(codes, ['WINDOW_STATE_INVALID']);
});

test('a missing record is silent and an unreadable one reports a controlled code', (t) => {
  const directory = temporary(t);
  const codes = [];
  const missing = createWindowStateStore({ path: join(directory, 'missing.json'), onError: (code) => codes.push(code) });
  assert.equal(missing.load(), null);
  assert.deepEqual(codes, []);

  const unreadable = createWindowStateStore({ path: directory, onError: (code) => codes.push(code) });
  assert.equal(unreadable.load(), null);
  assert.deepEqual(codes, ['WINDOW_STATE_UNREADABLE']);
});

test('invalid geometry is never written', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'window-state.json');
  const store = createWindowStateStore({ path });

  for (const state of [
    null,
    {},
    { x: 0, y: 0, width: 0, height: 800, maximized: false },
    { x: 0, y: 0, width: 1280, height: 800 },
    { x: 0.5, y: 0, width: 1280, height: 800, maximized: false },
    { x: 0, y: 0, width: 1280, height: 800, maximized: 'yes' },
  ]) {
    assert.equal(store.save(state), false);
  }
  assert.equal(existsSync(path), false);
});

test('an unwritable record reports one controlled code and reads as no memory', (t) => {
  const directory = temporary(t);
  const blocker = join(directory, 'not-a-directory');
  writeFileSync(blocker, 'occupied');
  const codes = [];
  const store = createWindowStateStore({ path: join(blocker, 'window-state.json'), onError: (code) => codes.push(code) });

  assert.equal(store.save({ x: 0, y: 0, width: 1280, height: 800, maximized: false }), false);
  assert.deepEqual(codes, ['WINDOW_STATE_UNWRITABLE']);
  assert.equal(store.load(), null);
});

test('a store without a path reads nothing and writes nothing', () => {
  const codes = [];
  const store = createWindowStateStore({ path: '', onError: (code) => codes.push(code) });

  assert.equal(store.load(), null);
  assert.equal(store.save({ x: 0, y: 0, width: 1280, height: 800, maximized: false }), false);
  assert.deepEqual(codes, []);
});
