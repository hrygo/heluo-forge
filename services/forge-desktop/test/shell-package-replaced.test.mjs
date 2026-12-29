/**
 * A package replaced while the app runs (issue #1330): an installer writes a
 * new version over a running copy — a deb on Linux, a drag to Applications on
 * macOS — and what runs, the profile and the command-line registration stay
 * with the old version until the app starts again. A launch that finds another
 * package on disk asks the employee to restart; one that finds the package as
 * it was, or none that can be read, only brings the window back. Driven
 * through the Electron stand-in.
 */

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { employeePackage, tick, toldOf, until, world } from './helpers/fake-electron.mjs';

const RESTART = ['立即重启', '稍后'];
const anotherVersion = (directory) => employeePackage(directory, { version: '1.2.4' });

/** The workspace page has loaded: from here a launch may be told the package changed. */
async function workspaceUp(fx) {
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
}

/** The workspace is asked to leave and goes when it has exited; then the app leaves. */
async function leaveForRestart(fx, label) {
  await until(() => fx.processes[0].kills.length === 1, 'the workspace to be asked to stop');
  fx.processes[0].exit();
  await until(() => fx.log.includes('quit'), label);
}

test('a launch that finds another package on disk asks to restart, and the app starts again when the employee agrees', async (t) => {
  const fx = world(t, { answers: [0] });
  await workspaceUp(fx);
  anotherVersion(fx.pkg.directory);
  fx.handlers['second-instance'][0]();
  await leaveForRestart(fx, 'the app to leave for its restart');
  assert.deepEqual(fx.messages.at(-1).buttons, RESTART);
  // Asked for first: the platform starts the new copy once this one has left.
  assert.deepEqual(fx.log.filter((entry) => entry === 'relaunch' || entry === 'quit'), ['relaunch', 'quit']);
  assert.deepEqual(toldOf(fx, 'app.package-replaced'), ['info app.package-replaced']);
  assert.deepEqual(toldOf(fx, 'app.relaunch'), ['info app.relaunch {"reason":"package-replaced"}']);
  assert.deepEqual(fx.processes[0].kills, ['SIGTERM'], 'the workspace is stopped on the way out');
});

test('a launch with the package as it was brings the window back and asks nothing; "later" keeps the app running, and the next launch asks again', async (t) => {
  // No answer is queued: the dialog's own default, "later".
  const fx = world(t);
  await workspaceUp(fx);
  const [window] = fx.windows;
  window.close();
  fx.handlers['second-instance'][0]();
  await tick();
  assert.equal(window.visible, true);
  assert.deepEqual(fx.messages, [], 'the package is the one this copy started from');

  window.close();
  anotherVersion(fx.pkg.directory);
  fx.handlers['second-instance'][0]();
  await until(() => fx.messages.length === 1, 'the restart prompt');
  await tick();
  assert.equal(window.visible, true, 'the window comes back while the employee decides');
  assert.deepEqual(fx.messages[0].buttons, RESTART);
  assert.equal(fx.log.includes('relaunch'), false);
  assert.equal(fx.log.includes('quit'), false);
  assert.deepEqual(fx.processes[0].kills, [], 'nothing is stopped');

  fx.handlers['second-instance'][0]();
  await until(() => fx.messages.length === 2, 'the next launch to ask again');
});

test('a package that cannot be read — an install under way — and a setup still running prove nothing: the window comes back without asking', async (t) => {
  const fx = world(t);
  await workspaceUp(fx);
  rmSync(join(fx.pkg.directory, 'employee-manifest.json'));
  fx.handlers['second-instance'][0]();
  await tick();
  assert.deepEqual(fx.messages, []);
  assert.equal(fx.log.includes('quit'), false);

  const settingUp = world(t, { installer: () => new Promise(() => {}) });
  anotherVersion(settingUp.pkg.directory);
  settingUp.handlers['second-instance'][0]();
  await tick();
  assert.deepEqual(settingUp.messages, []);
  assert.equal(settingUp.log.includes('quit'), false);
});
