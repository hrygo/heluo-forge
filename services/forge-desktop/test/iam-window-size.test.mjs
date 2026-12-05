import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  IAM_WINDOW_MIN,
  IAM_WINDOW_PREFERRED,
  IAM_WINDOW_SIZE_SCHEMA,
  createIamWindowSizeStore,
  parseWindowSize,
  windowBounds,
} from '../src/iam-window-size.mjs';

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'heluo-iam-size-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('a display with room gets the preferred window, centred and capped', () => {
  assert.deepEqual(windowBounds({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), {
    width: 1180, height: 840, x: 370, y: 120, minWidth: 880, minHeight: 640,
  });
  assert.deepEqual(windowBounds({ workArea: { x: 0, y: 0, width: 1366, height: 768 } }), {
    width: 1180, height: 688, x: 93, y: 40, minWidth: 880, minHeight: 640,
  });
});

test('a work area smaller than the preferred window wins over the margin and the minimum', () => {
  assert.deepEqual(windowBounds({ workArea: { x: 0, y: 0, width: 960, height: 800 } }), {
    width: 880, height: 720, x: 40, y: 40, minWidth: 880, minHeight: 640,
  });
  assert.deepEqual(windowBounds({ workArea: { x: 0, y: 0, width: 860, height: 570 } }), {
    width: 860, height: 570, x: 0, y: 0, minWidth: 860, minHeight: 570,
  });
  // 80 DIP of margin on each axis cannot fit: the window takes the work area.
  assert.deepEqual(windowBounds({ workArea: { x: 0, y: 0, width: 800, height: 500 } }), {
    width: 800, height: 500, x: 0, y: 0, minWidth: 800, minHeight: 500,
  });
});

test('a remembered size is used while it fits and clamped when it does not', () => {
  assert.deepEqual(windowBounds({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, saved: { width: 1280, height: 780 } }), {
    width: 1280, height: 780, x: 320, y: 150, minWidth: 880, minHeight: 640,
  });
  assert.deepEqual(windowBounds({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, saved: { width: 4000, height: 3000 } }), {
    width: 1920, height: 1080, x: 0, y: 0, minWidth: 880, minHeight: 640,
  });
  assert.deepEqual(windowBounds({ workArea: { x: 0, y: 0, width: 1920, height: 1080 }, saved: { width: 600, height: 400 } }), {
    width: IAM_WINDOW_MIN.width, height: IAM_WINDOW_MIN.height, x: 520, y: 220, minWidth: 880, minHeight: 640,
  });
});

test('a display left of the primary one keeps its own coordinates', () => {
  assert.deepEqual(windowBounds({ workArea: { x: -1920, y: 0, width: 1920, height: 1080 } }), {
    width: IAM_WINDOW_PREFERRED.width, height: IAM_WINDOW_PREFERRED.height, x: -1550, y: 120, minWidth: 880, minHeight: 640,
  });
});

test('an empty or malformed work area has no window to place', () => {
  assert.equal(windowBounds({ workArea: { width: 0, height: 0 } }), null);
  assert.equal(windowBounds({}), null);
});

test('only a complete record of the current schema reads as a preference', () => {
  assert.deepEqual(parseWindowSize(JSON.stringify({ schema: 1, width: 1180, height: 840 })), { width: 1180, height: 840 });
  for (const text of [
    'not json',
    'null',
    '[]',
    JSON.stringify({ schema: 2, width: 1180, height: 840 }),
    JSON.stringify({ schema: 1, width: 1180 }),
    JSON.stringify({ schema: 1, width: 0, height: 840 }),
    JSON.stringify({ schema: 1, width: -1, height: 840 }),
    JSON.stringify({ schema: 1, width: 1180.5, height: 840 }),
    JSON.stringify({ schema: 1, width: '1180', height: 840 }),
  ]) {
    assert.equal(parseWindowSize(text), null, text);
  }
});

test('a saved size is written atomically and read back', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'nested', 'iam-window-size.json');
  const store = createIamWindowSizeStore({ path });

  assert.equal(store.load(), null);
  assert.equal(store.save({ width: 1280, height: 780 }), true);
  assert.deepEqual(store.load(), { width: 1280, height: 780 });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { schema: IAM_WINDOW_SIZE_SCHEMA, width: 1280, height: 780 });
  assert.equal(statSync(path).isFile(), true);
});

test('a corrupt record reads as no preference and is replaced on the next save', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'iam-window-size.json');
  writeFileSync(path, '{"schema":1,"width":');
  const store = createIamWindowSizeStore({ path });

  assert.equal(store.load(), null);
  assert.equal(store.save({ width: 1180, height: 840 }), true);
  assert.deepEqual(store.load(), { width: 1180, height: 840 });
});

test('an invalid size is never written', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'iam-window-size.json');
  const store = createIamWindowSizeStore({ path });

  for (const size of [null, {}, { width: 0, height: 840 }, { width: 1180, height: 0 }, { width: 1.5, height: 840 }]) {
    assert.equal(store.save(size), false);
  }
  assert.throws(() => statSync(path), { code: 'ENOENT' });
});

test('an unwritable record reports one controlled code and keeps the sign-in going', (t) => {
  const directory = temporary(t);
  const blocker = join(directory, 'not-a-directory');
  writeFileSync(blocker, 'occupied');
  const codes = [];
  const store = createIamWindowSizeStore({ path: join(blocker, 'iam-window-size.json'), onError: (code) => codes.push(code) });

  assert.equal(store.save({ width: 1180, height: 840 }), false);
  assert.deepEqual(codes, ['IAM_WINDOW_SIZE_UNWRITABLE']);
  assert.equal(store.load(), null);
});

test('a store without a path reads nothing and writes nothing', () => {
  const codes = [];
  const store = createIamWindowSizeStore({ path: '', onError: (code) => codes.push(code) });

  assert.equal(store.load(), null);
  assert.equal(store.save({ width: 1180, height: 840 }), false);
  assert.deepEqual(codes, []);
});