import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { recordingLog, temp, tick, world } from './helpers/fake-electron.mjs';

function statePath(dir) {
  return join(dir, 'window-state.json');
}

function readState(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

test('a dragged or resized window is written after the debounce, and immediately on hide', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = temp(t);
  const path = statePath(dir);
  const fx = world(t, { windowStatePath: path, electron: { platform: 'win32' } });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];
  assert.equal(window.options.x, 320);
  assert.equal(window.options.y, 140);

  window.position = { x: 200, y: 100 };
  window.size = [1100, 700];
  window.own.move();
  window.own.resize();
  // Still inside the 300ms debounce: nothing is on disk yet.
  assert.throws(() => readFileSync(path, 'utf8'), { code: 'ENOENT' });
  window.hide();
  assert.deepEqual(readState(path), { schema: 1, x: 200, y: 100, width: 1100, height: 700, maximized: false });

  // The cleared timer does not write a second time over the flushed record:
  // the atomic replace swaps in a fresh inode, so the same inode after the
  // debounce window proves there was no second write.
  const inode = statSync(path).ino;
  t.mock.timers.tick(350);
  assert.equal(statSync(path).ino, inode);
  assert.deepEqual(readState(path), { schema: 1, x: 200, y: 100, width: 1100, height: 700, maximized: false });
});

test('maximizing does not overwrite the remembered normal bounds, and unmaximizing restores them', async (t) => {
  const dir = temp(t);
  const path = statePath(dir);
  const fx = world(t, { windowStatePath: path, electron: { platform: 'win32' } });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];

  window.position = { x: 150, y: 90 };
  window.size = [1200, 750];
  // The drag lands before the maximize, as the OS reports it.
  window.own.move();
  window.own.resize();
  window.maximize();
  window.own.maximize();
  assert.deepEqual(readState(path), { schema: 1, x: 150, y: 90, width: 1200, height: 750, maximized: true });

  // What the display shows while maximized is not the user's normal geometry.
  window.position = { x: 0, y: 0 };
  window.size = [1920, 1040];
  window.own.resize();
  await tick();
  assert.deepEqual(readState(path), { schema: 1, x: 150, y: 90, width: 1200, height: 750, maximized: true });

  window.position = { x: 150, y: 90 };
  window.size = [1200, 750];
  window.unmaximize();
  window.own.unmaximize();
  assert.deepEqual(readState(path), { schema: 1, x: 150, y: 90, width: 1200, height: 750, maximized: false });
});

test('a remembered maximized window reopens maximized over its normal bounds', async (t) => {
  const dir = temp(t);
  const path = statePath(dir);
  writeFileSync(path, `${JSON.stringify({ schema: 1, x: 120, y: 90, width: 1400, height: 900, maximized: true })}\n`);
  const fx = world(t, { windowStatePath: path, electron: { platform: 'win32' } });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];

  assert.deepEqual(
    { x: window.options.x, y: window.options.y, width: window.options.width, height: window.options.height },
    { x: 120, y: 90, width: 1400, height: 900 },
  );
  assert.equal(window.isMaximized(), true);
  // Maximized before the first show, in call order, so the first frame the
  // user sees is already the restored maximized window.
  assert.equal(window.shows >= 1, true);
  assert.ok(window.calls.indexOf('maximize') >= 0, 'maximize was called');
  assert.ok(window.calls.indexOf('maximize') < window.calls.indexOf('show'), 'maximize precedes the first show');
  assert.equal(window.maximized, true);
});

test('a window left on a display that is unplugged returns to the primary work area', async (t) => {
  const dir = temp(t);
  const path = statePath(dir);
  const secondary = { x: -1920, y: 0, width: 1920, height: 1080 };
  const fx = world(t, {
    windowStatePath: path,
    electron: { platform: 'win32', displays: [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }, { workArea: secondary }] },
  });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];

  window.position = { x: -1800, y: 60 };
  window.size = [1280, 800];
  fx.setDisplays([{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }]);
  assert.deepEqual(window.setBoundsCalls, [{ x: 320, y: 140, width: 1280, height: 800 }]);
});

test('a relocated window keeps at least the minimum size on the primary work area', async (t) => {
  const dir = temp(t);
  const path = statePath(dir);
  const secondary = { x: -1920, y: 0, width: 1920, height: 1080 };
  const fx = world(t, {
    windowStatePath: path,
    electron: { platform: 'win32', displays: [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }, { workArea: secondary }] },
  });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];

  window.position = { x: -1800, y: 60 };
  window.size = [300, 200];
  fx.setDisplays([{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }]);
  assert.deepEqual(window.setBoundsCalls, [{ x: 480, y: 220, width: 960, height: 640 }]);
});

test('a minimized window is not relocated and its placeholder bounds are not written', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = temp(t);
  const path = statePath(dir);
  const secondary = { x: -1920, y: 0, width: 1920, height: 1080 };
  const fx = world(t, {
    windowStatePath: path,
    electron: { platform: 'win32', displays: [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }, { workArea: secondary }] },
  });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];

  window.minimize();
  window.position = { x: -32000, y: -32000 };
  window.size = [160, 28];
  window.own.resize();
  fx.setDisplays([{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }]);
  t.mock.timers.tick(350);
  assert.equal(window.setBoundsCalls, undefined);
  assert.throws(() => readFileSync(path, 'utf8'), { code: 'ENOENT' });
});

test('a start-up fallback does not overwrite the remembered geometry when hidden or closed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dir = temp(t);
  const path = statePath(dir);
  const record = `${JSON.stringify({ schema: 1, x: 2000, y: 100, width: 3000, height: 1000, maximized: false })}\n`;
  writeFileSync(path, record);
  const fx = world(t, { windowStatePath: path, electron: { platform: 'win32' } });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];
  assert.deepEqual(
    { x: window.options.x, y: window.options.y, width: window.options.width, height: window.options.height },
    { x: 0, y: 40, width: 1920, height: 1000 },
  );

  window.hide();
  window.close();
  assert.equal(readFileSync(path, 'utf8'), record);
  t.mock.timers.tick(350);
  assert.equal(readFileSync(path, 'utf8'), record);
});

test('toggling maximize after a start-up fallback changes only the flag and keeps the original geometry', async (t) => {
  const dir = temp(t);
  const path = statePath(dir);
  writeFileSync(path, `${JSON.stringify({ schema: 1, x: 2000, y: 100, width: 3000, height: 1000, maximized: false })}\n`);
  const fx = world(t, { windowStatePath: path, electron: { platform: 'win32' } });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];

  window.maximize();
  window.own.maximize();
  assert.deepEqual(readState(path), { schema: 1, x: 2000, y: 100, width: 3000, height: 1000, maximized: true });

  window.unmaximize();
  window.own.unmaximize();
  assert.deepEqual(readState(path), { schema: 1, x: 2000, y: 100, width: 3000, height: 1000, maximized: false });
});

test('on linux the remembered size is restored but the position is left to the window manager', async (t) => {
  const dir = temp(t);
  const path = statePath(dir);
  writeFileSync(path, `${JSON.stringify({ schema: 1, x: 500, y: 300, width: 1100, height: 700, maximized: false })}\n`);
  const fx = world(t, { windowStatePath: path, electron: { platform: 'linux' } });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];

  assert.equal(window.options.width, 1100);
  assert.equal(window.options.height, 700);
  assert.equal(Object.hasOwn(window.options, 'x'), false);
  assert.equal(Object.hasOwn(window.options, 'y'), false);
});

test('a corrupt window-state record starts the window at the default and never blocks the boot', async (t) => {
  const dir = temp(t);
  const path = statePath(dir);
  writeFileSync(path, '{"schema":1,"x":');
  const log = recordingLog();
  const fx = world(t, { windowStatePath: path, electron: { platform: 'win32' }, log });
  assert.equal((await fx.shell.outcome).started, true);
  const window = fx.windows[0];

  assert.deepEqual(
    { x: window.options.x, y: window.options.y, width: window.options.width, height: window.options.height },
    { x: 320, y: 140, width: 1280, height: 800 },
  );
  assert.deepEqual(
    log.entries.filter(([level, event]) => level === 'warn' && event === 'window.state-error').map(([, , fields]) => fields),
    [{ code: 'WINDOW_STATE_INVALID' }],
  );
});
