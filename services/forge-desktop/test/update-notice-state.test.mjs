import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createUpdateNoticeState } from '../src/update-notice-state.mjs';

function statePath(t) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-update-notice-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'update-notice.json');
}

const scope = 'https://update.corp.example/|stable';
const oldVersion = '1.0.0';
const targetVersion = '1.1.0';

test('a ready offer retains its deferral across relaunch for exactly 24 hours', (t) => {
  let now = new Date('2026-12-03T11:00:00.000Z');
  const options = { path: statePath(t), scope, currentVersion: oldVersion, now: () => now };
  const state = createUpdateNoticeState(options);
  state.observeOffer(targetVersion);
  state.defer(targetVersion);

  now = new Date('2026-12-04T10:59:59.999Z');
  const reopened = createUpdateNoticeState(options);
  reopened.observeOffer(targetVersion);
  assert.equal(reopened.isDeferred(targetVersion), true);
  assert.equal(reopened.status(), null);

  now = new Date('2026-12-04T11:00:00.000Z');
  assert.equal(reopened.isDeferred(targetVersion), false);
});

test('another version, feed, or channel has its own reminder eligibility', (t) => {
  const path = statePath(t);
  const options = { path, scope, currentVersion: oldVersion };
  const state = createUpdateNoticeState(options);
  state.observeOffer(targetVersion);
  state.defer(targetVersion);
  state.beginInstall(targetVersion);
  for (const otherScope of ['https://update.corp.example/|canary', 'https://other.corp.example/|stable']) {
    const other = createUpdateNoticeState({ ...options, scope: otherScope });
    assert.equal(other.status(), null);
    assert.equal(other.isDeferred(targetVersion), false);
  }

  state.observeOffer('1.2.0');
  assert.equal(state.isDeferred('1.2.0'), false);
  assert.equal(state.isDeferred(targetVersion), false);
  assert.deepEqual(state.status(), { phase: 'pending', version: targetVersion });
});

test('an installation waits without a PID, while running, and when the PID cannot be checked', (t) => {
  let running = true;
  const pid = 42;
  const options = {
    path: statePath(t), scope, currentVersion: oldVersion,
    processRunning: (actualPid) => {
      assert.equal(actualPid, pid);
      return running;
    },
  };
  const state = createUpdateNoticeState(options);
  state.beginInstall(targetVersion);
  state.setInstallerPid(-1);
  state.setInstallerPid(0);
  state.setInstallerPid(1.5);
  state.setInstallerPid('42');
  assert.deepEqual(state.status(), { phase: 'pending', version: targetVersion });

  state.setInstallerPid(pid);
  const reopened = createUpdateNoticeState(options);
  assert.deepEqual(reopened.status(), { phase: 'pending', version: targetVersion });
  running = null;
  assert.deepEqual(reopened.status(), { phase: 'pending', version: targetVersion });
  running = false;
  assert.deepEqual(reopened.status(), { phase: 'failed', version: targetVersion });
  running = true;
  assert.deepEqual(createUpdateNoticeState(options).status(), { phase: 'failed', version: targetVersion });
});

test('a known handoff failure survives relaunch and a retry starts pending', (t) => {
  const options = { path: statePath(t), scope, currentVersion: oldVersion };
  const state = createUpdateNoticeState(options);
  state.beginInstall(targetVersion);
  state.failInstall();

  const reopened = createUpdateNoticeState(options);
  assert.deepEqual(reopened.status(), { phase: 'failed', version: targetVersion });
  reopened.beginInstall(targetVersion);
  assert.deepEqual(reopened.status(), { phase: 'pending', version: targetVersion });
});

test('the default probe distinguishes inaccessible and absent processes', (t) => {
  let code = 'EPERM';
  const pid = 42;
  t.mock.method(process, 'kill', (actualPid, signal) => {
    assert.equal(actualPid, pid);
    assert.equal(signal, 0);
    throw Object.assign(new Error(code), { code });
  });
  const state = createUpdateNoticeState({ scope, currentVersion: oldVersion });
  state.beginInstall(targetVersion);
  state.setInstallerPid(pid);

  assert.deepEqual(state.status(), { phase: 'pending', version: targetVersion });
  code = 'ESRCH';
  assert.deepEqual(state.status(), { phase: 'failed', version: targetVersion });
});

test('a matching running app proves the installation and the notice is acknowledged once', (t) => {
  const options = { path: statePath(t), scope, currentVersion: oldVersion };
  const old = createUpdateNoticeState(options);
  old.beginInstall(targetVersion);
  old.failInstall();

  const newer = createUpdateNoticeState({ ...options, currentVersion: '2.0.0' });
  assert.equal(newer.status(), null);
  const installedOptions = { ...options, currentVersion: targetVersion };
  const installed = createUpdateNoticeState(installedOptions);
  assert.deepEqual(installed.status(), { phase: 'updated', version: targetVersion });
  assert.deepEqual(createUpdateNoticeState(installedOptions).status(), { phase: 'updated', version: targetVersion });
  installed.acknowledgeUpdated('2.0.0');
  assert.deepEqual(installed.status(), { phase: 'updated', version: targetVersion });
  installed.acknowledgeUpdated(targetVersion);
  assert.equal(createUpdateNoticeState(installedOptions).status(), null);

  const olderAgain = createUpdateNoticeState(options);
  olderAgain.observeOffer(targetVersion);
  assert.equal(createUpdateNoticeState(installedOptions).status(), null);
});

test('acknowledging a manual upgrade preserves a newer offer and its deferral', (t) => {
  const options = { path: statePath(t), scope, currentVersion: oldVersion };
  createUpdateNoticeState(options).observeOffer(targetVersion);

  let installed = createUpdateNoticeState({ ...options, currentVersion: targetVersion });
  assert.deepEqual(installed.status(), { phase: 'updated', version: targetVersion });
  installed.observeOffer('1.2.0');
  installed.defer('1.2.0');
  installed = createUpdateNoticeState({ ...options, currentVersion: targetVersion });
  assert.deepEqual(installed.status(), { phase: 'updated', version: targetVersion });
  installed.acknowledgeUpdated(targetVersion);

  const next = createUpdateNoticeState({ ...options, currentVersion: targetVersion });
  assert.equal(next.isDeferred('1.2.0'), true);
  assert.equal(next.status(), null);
  assert.deepEqual(createUpdateNoticeState({ ...options, currentVersion: '1.2.0' }).status(), {
    phase: 'updated', version: '1.2.0',
  });
});

test('a different build with equal SemVer precedence does not prove the installed version', () => {
  const state = createUpdateNoticeState({ scope, currentVersion: '1.1.0+other' });
  state.observeOffer('1.1.0+target');
  assert.equal(state.status(), null);
});

test('unsupported or unreadable records are ignored, and failed writes leave memory unchanged', (t) => {
  const path = statePath(t);
  const options = { path, scope, currentVersion: oldVersion };
  for (const contents of ['{', 'null', JSON.stringify({ schema: 0, scope, install: { version: targetVersion } })]) {
    writeFileSync(path, contents);
    const state = createUpdateNoticeState(options);
    assert.equal(state.status(), null);
    assert.equal(state.isDeferred(targetVersion), false);
  }

  rmSync(path);
  mkdirSync(path);
  const state = createUpdateNoticeState(options);
  assert.throws(() => state.defer(targetVersion));
  assert.equal(state.isDeferred(targetVersion), false);
  assert.deepEqual(readdirSync(join(path, '..')), ['update-notice.json']);
  rmSync(path, { recursive: true });
  state.defer(targetVersion);
  assert.equal(createUpdateNoticeState(options).isDeferred(targetVersion), true);
});
