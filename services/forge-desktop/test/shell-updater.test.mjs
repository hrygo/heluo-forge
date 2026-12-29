/**
 * The update, from the check to the installed version: the notice in the
 * corner and its two entries, the download and its retry, a required update
 * that keeps the workspace closed, and the hand-off to the installer and what
 * follows a failed one. Driven through the Electron stand-in; each case starts
 * a whole shell world and looks at what reached the interface, the records and
 * the log.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { ShellError } from '../src/errors.mjs';
import { createUpdateNoticeState } from '../src/update-notice-state.mjs';
import { createUpdater, readUpdateConfig } from '../src/updater.mjs';
import { ORIGIN, LAUNCH, tick, temp, employeePackage, world, toldOf, desktopLogin, iamNavigation, iamFetchFixture, findTrayItem, trayItems, asInstallerModule, sha256Of, until } from './helpers/fake-electron.mjs';

function readyUpdate(action, { currentVersion = '0.2.0', target = '0.3.0', force = false, open, apply } = {}) {
  const available = { version: target, force };
  return {
    getAction: () => action,
    getScopeKey: () => 'example-feed-stable',
    getState: () => ({ currentVersion }),
    checkForUpdates: async () => ({ status: 'available', available }),
    downloadUpdate: async () => ({ status: 'ready', available }),
    openUpdatePackage: open,
    applyUpdate: apply,
  };
}

function signalUpdate(fx, action, url) {
  const { webContents } = fx.views[1];
  const target = new URL(url ?? webContents.getURL());
  target.hash = '#heluo-update-' + action;
  webContents.emit('did-navigate-in-page', {}, target.href, true);
}

test('the update check and its download are logged by their result', async (t) => {
  const fx = world(t, { updater: readyUpdate('open-dmg'), updatePage: '/brand/update.html' });
  assert.equal((await fx.shell.outcome).started, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(toldOf(fx, 'update.check'), ['info update.check {"status":"available","version":"0.3.0"}']);
  assert.deepEqual(toldOf(fx, 'update.download'), ['info update.download {"status":"ready","version":"0.3.0"}']);

  const broken = {
    ...readyUpdate('install-nsis'),
    downloadUpdate: async () => { throw Object.assign(new Error('sha512 mismatch'), { code: 'UPDATE_SHA512_MISMATCH' }); },
  };
  const other = world(t, { updater: broken, updatePage: '/brand/update.html' });
  assert.equal((await other.shell.outcome).started, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(toldOf(other, 'update.download'), ['info update.download {"status":"error","code":"UPDATE_SHA512_MISMATCH"}']);
  assert.deepEqual(toldOf(other, 'update.download-failed'), ['warn update.download-failed {"code":"UPDATE_SHA512_MISMATCH"}']);
});

test('the update notice opens from the tray and from its shortcut, each only once it can be opened', async (t) => {
  const pending = Promise.withResolvers();
  const updater = {
    ...readyUpdate('open-dmg'),
    downloadUpdate: () => pending.promise,
  };
  const fx = world(t, { electron: { platform: 'darwin' }, updater, updatePage: '/brand/update.html' });
  assert.equal((await fx.shell.outcome).started, true);
  const [window] = fx.windows;
  const workspace = window.page.webContents;
  const press = (input) => {
    const event = { prevented: false, preventDefault() { event.prevented = true; } };
    workspace.emit('before-input-event', event, { type: 'keyDown', ...input });
    return event.prevented;
  };
  // Still downloading: there is nothing to open, from the tray or from the keyboard.
  assert.equal(press({ alt: true, meta: true, key: 'u' }), false);
  assert.equal(fx.trays[0].menu.some(({ accelerator }) => accelerator === 'CommandOrControl+Alt+U'), false);
  assert.equal(fx.views.length, 1);
  pending.resolve({ status: 'ready', available: { version: '0.3.0', force: false } });
  await tick();
  assert.equal(fx.trays[0].menu.find(({ label }) => label === '更新待安装 v0.3.0').accelerator, undefined);
  assert.equal(Boolean(findTrayItem(fx, '检查更新')), false);

  // From the tray: a closed window comes back with the notice expanded and focused.
  window.close();
  fx.trays[0].menu.find(({ label }) => label === '更新待安装 v0.3.0').click();
  await tick();
  assert.equal(window.visible, true);
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.expanded, '1');
  assert.equal(fx.views[1].webContents.focusCount, 1);

  // From the keyboard: ⌥⌘U on macOS, and only that.
  window.close();
  assert.equal(press({ alt: true, control: true, key: 'u' }), false, 'Ctrl+Alt+U is the other platforms\' key');
  assert.equal(press({ alt: true, meta: true, key: 'r' }), false);
  assert.equal(press({ alt: true, meta: true, key: 'u', isAutoRepeat: true }), false, 'a held key does not open it again and again');
  assert.equal(press({ type: 'keyUp', alt: true, meta: true, key: 'u' }), false);
  assert.equal(window.visible, false);
  assert.equal(press({ alt: true, meta: true, key: 'u' }), true);
  await tick();
  assert.equal(window.visible, true);
  assert.deepEqual(fx.processes[0].kills, []);

  // A notice that cannot be loaded takes both entrances with it.
  fx.views[1].webContents.loadFile = async () => { throw new Error('notice unavailable'); };
  fx.emitThemeUpdated(true);
  await tick();
  await tick();
  assert.equal(fx.trays[0].menu.some(({ accelerator }) => accelerator === 'CommandOrControl+Alt+U'), false);
  window.close();
  assert.equal(press({ alt: true, meta: true, key: 'u' }), false);
  assert.equal(fx.views[1].visible, false);
  assert.deepEqual(toldOf(fx, 'update.notice-load-failed'), ['error update.notice-load-failed']);
});

test('a ready update appears in the foreground without stealing focus and defers across relaunch', async (t) => {
  const updatePage = '/brand/update.html';
  const updateStatePath = join(temp(t), 'update-notice.json');
  let time = 1_800_000_000_000;
  const now = () => new Date(time);
  const updater = readyUpdate('open-dmg');
  const fx = world(t, { electron: { foreground: false }, updatePage, updateStatePath, updater, now });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  assert.notEqual(fx.views[1]?.visible, true);

  fx.windows[0].focused = true;
  fx.windows[0].own.focus();
  await tick();
  assert.equal(fx.views[1]?.webContents.fileLoads[0].query.expanded, '1');
  assert.equal(fx.views[1].webContents.focusCount ?? 0, 0);
  assert.equal(fx.windows[0].page.webContents.getURL(), LAUNCH);
  signalUpdate(fx, 'snooze');
  await tick();
  assert.equal(fx.views[1].visible, false);

  const reopened = world(t, { updatePage, updateStatePath, updater, now });
  await reopened.shell.outcome;
  await tick();
  assert.notEqual(reopened.views[1]?.visible, true);
  time += 24 * 60 * 60 * 1_000;
  reopened.windows[0].own.focus();
  await tick();
  assert.equal(reopened.views[1].visible, true);
  assert.equal(reopened.views[1].webContents.fileLoads.at(-1).query.expanded, '1');
});

test('the desktop update view asks before it opens a manual package, and opens nothing while the employee keeps working', async (t) => {
  const actions = [];
  const updater = readyUpdate('open-dmg', {
    open: async ({ reveal }) => {
      actions.push(reveal ? 'locate' : 'open');
      return { action: reveal ? 'reveal-dmg' : 'open-dmg' };
    },
  });
  const fx = world(t, { updatePage: '/brand/update.html', updater });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  assert.equal(fx.views[1]?.webContents.fileLoads.at(-1).query.primary, 'open-dmg');
  signalUpdate(fx, 'primary', ORIGIN);
  await tick();
  assert.deepEqual(actions, []);
  // No answer is queued: the dialog's own default, to keep working. The package
  // replaces this copy's files, so opening it ends what runs now — asked first.
  signalUpdate(fx, 'primary');
  await tick();
  assert.deepEqual(actions, [], 'the package stays unopened');
  assert.deepEqual(fx.messages.at(-1).buttons, ['退出并安装', '继续工作']);
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.phase, 'ready');
  assert.deepEqual(fx.processes[0].kills, []);
  assert.equal(fx.windows[0].page.webContents.getURL(), LAUNCH);
  assert.equal(fx.log.includes('quit'), false);
});

test('once the employee agrees the package is opened and the app leaves; a system handler that failed is retried without asking again', async (t) => {
  const actions = [];
  const updater = readyUpdate('open-dmg', {
    open: async ({ reveal }) => {
      actions.push(reveal ? 'locate' : 'open');
      if (!reveal && actions.length === 1) throw Object.assign(new Error('system handler unavailable'), { code: 'UPDATE_OPEN_FAILED' });
      return { action: reveal ? 'reveal-dmg' : 'open-dmg' };
    },
  });
  const fx = world(t, { updatePage: '/brand/update.html', updater, answers: [0] });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  signalUpdate(fx, 'primary');
  await tick();
  // Nothing reached the system, so nothing ends: the way to the package is offered again.
  assert.deepEqual(actions, ['open']);
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.phase, 'open-error');
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.primary, 'retry-open');
  assert.equal(fx.log.includes('quit'), false);
  signalUpdate(fx, 'locate');
  await tick();
  assert.deepEqual(actions, ['open', 'locate']);
  assert.equal(fx.log.includes('quit'), false, 'showing the package where it is starts no install');
  signalUpdate(fx, 'primary');
  await until(() => fx.processes[0].kills.length === 1, 'the workspace to be asked to stop');
  fx.processes[0].exit();
  await until(() => fx.log.includes('quit'), 'the app to leave for the package');
  assert.deepEqual(actions, ['open', 'locate', 'open']);
  assert.equal(fx.messages.length, 1, 'the employee agreed once for this version');
  assert.deepEqual(fx.processes[0].kills, ['SIGTERM'], 'the workspace is stopped on the way out');

  // The system installer may be cancelled: the next start finds the same update, ready to be opened.
  const reopened = world(t, { updatePage: '/brand/update.html', updater: readyUpdate('open-dmg') });
  assert.equal((await reopened.shell.outcome).started, true);
  await tick();
  assert.equal(reopened.views[1].webContents.fileLoads.at(-1).query.phase, 'ready');
  assert.equal(reopened.views[1].webContents.fileLoads.at(-1).query.primary, 'open-dmg');
});

test('a refresh restores an explicitly focused update notice after replacing its document', async (t) => {
  const fx = world(t, { updatePage: '/brand/update.html', updater: readyUpdate('open-dmg') });
  await fx.shell.outcome;
  await tick();
  const notice = fx.views[1].webContents;
  assert.equal(notice.focusCount ?? 0, 0);
  notice.isFocused = () => true;
  fx.emitThemeUpdated(true);
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.dark, '1');
  assert.equal(notice.focusCount, 1);
  assert.match(notice.probes.at(-1), /update-toggle/u);
});

test('a notice remeasures its height when narrower bounds wrap the actions', async (t) => {
  const fx = world(t, { updatePage: '/brand/update.html', updater: readyUpdate('open-dmg') });
  await fx.shell.outcome;
  await tick();
  const [window] = fx.windows;
  const notice = fx.views[1];
  notice.webContents.executeJavaScript = async () => notice.bounds.width < 240 ? 190 : 110;
  fx.emitThemeUpdated(true);
  await tick();
  assert.equal(notice.bounds.height, 117);
  window.size = [240, 700];
  window.own.resize();
  await tick();
  assert.equal(notice.bounds.width, 216);
  assert.equal(notice.bounds.height, 197);
});

test('a theme change during keyboard opening preserves the pending notice focus request', async (t) => {
  const fx = world(t, { updatePage: '/brand/update.html', updater: readyUpdate('open-dmg') });
  await fx.shell.outcome;
  await tick();
  signalUpdate(fx, 'snooze');
  await tick();
  const notice = fx.views[1].webContents;
  const opened = Promise.withResolvers();
  const loadFile = notice.loadFile.bind(notice);
  notice.loadFile = (path, options) => {
    const loaded = loadFile(path, options);
    return options.query.dark === '0' && options.query.expanded === '1' ? opened.promise : loaded;
  };
  const focusCount = notice.focusCount ?? 0;
  // Ctrl+Alt+U: this world runs on Linux.
  fx.windows[0].page.webContents.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', alt: true, control: true, key: 'u' });
  fx.emitThemeUpdated(true);
  await tick();
  opened.resolve();
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.dark, '1');
  assert.equal(notice.fileLoads.at(-1).query.expanded, '1');
  assert.equal(notice.focusCount, focusCount + 1);
});

test('an obsolete installation failure cannot replace a new offer or a withdrawn update', async (t) => {
  const updatePage = '/brand/update.html';
  const updateStatePath = join(temp(t), 'notice.json');
  const preferences = createUpdateNoticeState({ path: updateStatePath, scope: 'example-feed-stable', currentVersion: '0.2.0' });
  preferences.beginInstall('0.3.0');
  preferences.failInstall();

  const withdrawn = readyUpdate(null);
  withdrawn.checkForUpdates = async () => ({ status: 'idle' });
  const first = world(t, { updatePage, updateStatePath, updater: withdrawn });
  await first.shell.outcome;
  await tick();
  assert.equal(first.views[1], undefined);

  const next = world(t, { updatePage, updateStatePath, updater: readyUpdate('install-nsis', { target: '0.4.0' }) });
  await next.shell.outcome;
  await tick();
  const offer = next.views[1].webContents.fileLoads.at(-1).query;
  assert.equal(offer.phase, 'ready');
  assert.equal(offer.version, '0.4.0');
  assert.equal(offer.expanded, '1');
  assert.equal(offer.canSnooze, '1');
});

test('a download retry rechecks the offer, reflects a new required policy, and keeps the active workspace', async (t) => {
  const seen = [];
  let version = '0.3.0';
  const updater = readyUpdate('open-dmg');
  updater.checkForUpdates = async () => {
    seen.push(`check ${version}`);
    return { status: 'available', available: { version, force: version === '0.4.0' } };
  };
  updater.downloadUpdate = async () => {
    seen.push(`download ${version}`);
    if (version === '0.3.0') return { status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } };
    return { status: 'ready', available: { version, force: true } };
  };
  const fx = world(t, { updatePage: '/brand/update.html', updater });
  await fx.shell.outcome;
  await tick();
  assert.notEqual(fx.views[1]?.visible, true);
  fx.trays[0].menu.find(({ label }) => label === '更新未完成').click();
  await tick();
  const view = fx.views[1].webContents;
  assert.equal(view.fileLoads.at(-1).query.phase, 'download-error');
  version = '0.4.0';
  signalUpdate(fx, 'primary');
  await tick();
  assert.deepEqual(seen, ['check 0.3.0', 'download 0.3.0', 'check 0.4.0', 'download 0.4.0']);
  assert.equal(view.fileLoads.at(-1).query.phase, 'ready');
  assert.equal(view.fileLoads.at(-1).query.version, '0.4.0');
  assert.equal(view.fileLoads.at(-1).query.canSnooze, '0');
  assert.deepEqual(fx.processes[0].kills, []);
  assert.deepEqual(fx.windows[0].page.webContents.loads, [LAUNCH]);
});

test('success waits for the matching version and a loaded workspace and appears once', async (t) => {
  const updatePage = '/brand/update.html';
  const updateStatePath = join(temp(t), 'update-notice.json');
  const source = world(t, { updatePage, updateStatePath, updater: readyUpdate('open-dmg') });
  await source.shell.outcome;
  await tick();
  const installed = readyUpdate(null, { currentVersion: '0.3.0' });
  installed.checkForUpdates = async () => ({ status: 'idle' });
  const failed = world(t, { electron: { workspaceStatus: () => 503 }, updatePage, updateStatePath, updater: installed });
  await failed.shell.outcome;
  await tick();
  failed.processes[0].exit();
  await tick();
  assert.equal(failed.views[1], undefined);
  assert.equal(failed.windows[0].page.webContents.fileLoads.at(-1).query.code, 'WORKSPACE_HTTP_ERROR');

  const recovered = world(t, { updatePage, updateStatePath, updater: installed });
  await recovered.shell.outcome;
  await tick();
  assert.equal(recovered.views[1].webContents.fileLoads.at(-1).query.phase, 'updated');
  assert.equal(recovered.views[1].webContents.fileLoads.at(-1).query.expanded, '1');
  assert.equal(recovered.views[1].webContents.focusCount ?? 0, 0);
  const reopened = world(t, { updatePage, updateStatePath, updater: installed });
  await reopened.shell.outcome;
  await tick();
  assert.equal(reopened.views[1], undefined);
});

test('a spawn failure after a confirmed stop restores the workspace with retry available', async (t) => {
  const iam = iamFetchFixture();
  const updater = readyUpdate('install-nsis', {
    apply: async ({ stopRuntime, spawnInstaller }) => {
      await stopRuntime();
      await spawnInstaller('/tmp/setup.exe', ['--updated']);
    },
  });
  const fx = world(t, {
    electron: { platform: 'win32', iamFetch: iam.fetch },
    updatePage: '/brand/update.html',
    updater,
    spawnInstaller: async () => { throw Object.assign(new Error('do not surface a local path'), { code: 'EACCES' }); },
  });
  await fx.shell.outcome;
  await tick();
  fx.answerNext(0);
  signalUpdate(fx, 'primary');
  await tick();
  const workspace = fx.windows[0].page.webContents;
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true);
  assert.deepEqual(iam.requests, [], 'a workspace that is stopping must not begin authentication');
  fx.processes[0].exit();
  await tick();
  assert.equal(fx.processes.length, 2);
  assert.equal(fx.log.includes('quit'), false);
  assert.deepEqual(fx.windows[0].page.webContents.loads, [LAUNCH, LAUNCH]);
  const feedback = fx.views[1].webContents.fileLoads.at(-1).query;
  assert.equal(feedback.phase, 'apply-error');
  assert.equal(feedback.problem, 'permission');
  assert.equal(feedback.primary, 'retry-install');
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.deepEqual(iam.requests.map(({ url }) => new URL(url).pathname), ['/api/forge-iam/sign-in']);
  fx.windows[1].close();
  await tick();
});

test('a forced manual update asks before it opens the system installer, and leaves once the installer is open', async (t) => {
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  let openings = 0;
  const updater = readyUpdate('open-deb', { force: true, open: async () => { openings += 1; return { action: 'open-deb' }; } });
  const fx = world(t, { updatePage: '/brand/update.html', updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'open-deb');
  page.own['did-navigate-in-page']({}, `${statusUrl}#heluo-apply-update`, true);
  await tick();
  assert.equal(openings, 0, 'a URL without the current status render cannot start an action');
  const readyPage = page.getURL();
  // No answer is queued: the dialog's own default, to keep working.
  page.own['did-navigate-in-page']({}, `${readyPage}#heluo-apply-update`, true);
  await tick();
  assert.equal(openings, 0);
  assert.deepEqual(fx.messages.at(-1).buttons, ['退出并安装', '继续工作']);
  assert.equal(page.fileLoads.at(-1).query.updatePhase, 'ready');
  assert.equal(fx.log.includes('quit'), false);
  assert.equal(fx.processes.length, 0);
  fx.answerNext(0);
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-apply-update`, true);
  await until(() => fx.log.includes('quit'), 'the app to leave for the system installer');
  assert.equal(openings, 1);
  const statusHtml = readFileSync(resolve('services/forge-desktop/resources/status.html'), 'utf8');
  assert.ok(statusHtml.includes("['rollback', '无法保留旧版回滚归档，请确认磁盘空间与目录权限后重试。']"));
});

test('required Windows employee update offers admin maintenance without installing or quitting', async (t) => {
  let located = 0;
  const updater = readyUpdate('reveal-managed', {
    force: true,
    open: async () => { located += 1; return { action: 'reveal-managed' }; },
    apply: () => assert.fail('employee shell must not hand off a Windows installer'),
  });
  const fx = world(t, { electron: { platform: 'win32' }, updater, updatePage: '/brand/update.html' });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'locate-managed');
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-apply-update`, true);
  await tick();
  assert.equal(located, 1);
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'locate-managed');
  assert.equal(fx.processes.length, 0);
  assert.equal(fx.log.includes('quit'), false);
});

test('an unknown prior handoff allows retrying a required download and locating its verified package only', async (t) => {
  const updateStatePath = join(temp(t), 'notice.json');
  const preferences = createUpdateNoticeState({ path: updateStatePath, scope: 'example-feed-stable', currentVersion: '0.2.0' });
  preferences.beginInstall('0.3.0');
  let downloads = 0;
  let located = 0;
  const updater = readyUpdate('install-nsis', {
    force: true,
    target: '0.4.0',
    open: async ({ reveal }) => { assert.equal(reveal, true); located += 1; return { action: 'reveal-nsis' }; },
    apply: () => assert.fail('must not start another installer until the prior handoff is confirmed'),
  });
  updater.downloadUpdate = async () => {
    if (++downloads === 1) return { status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } };
    return { status: 'ready', available: { version: '0.4.0', force: true } };
  };
  const fx = world(t, { updateStatePath, updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-update');
  page.own['did-navigate-in-page']({}, page.getURL() + '#heluo-retry', true);
  await tick();
  const status = page.fileLoads.at(-1).query;
  assert.equal(status.updatePhase, 'pending');
  assert.equal(status.updatePrimary, 'locate-package');
  assert.equal(status.updateVersion, '0.3.0');
  assert.equal(status.updatePackageVersion, '0.4.0');
  assert.match(status.reason, /0\.4\.0/u);
  page.own['did-navigate-in-page']({}, page.getURL() + '#heluo-apply-update', true);
  await tick();
  assert.equal(located, 1);
  assert.equal(fx.processes.length, 0);
  assert.equal(fx.log.includes('quit'), false);
});

test('a workspace that exits after the update stop deadline recovers without handing off the installer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const exit = Promise.withResolvers();
  let launches = 0;
  const updater = readyUpdate('install-nsis', {
    apply: async ({ stopRuntime }) => {
      await stopRuntime();
      assert.fail('the expired installation request must not be resumed');
    },
  });
  const fx = world(t, {
    updater, updatePage: '/brand/update.html', failureStopWaitMs: 30,
    makeRuntime: () => ({
      start: async () => {
        launches += 1;
        return { origin: ORIGIN, href: LAUNCH };
      },
      stop: () => exit.promise,
    }),
  });
  await fx.shell.outcome;
  await tick();
  fx.answerNext(0);
  signalUpdate(fx, 'primary');
  await tick();
  t.mock.timers.tick(30);
  await tick();
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.problem, 'stop');
  assert.equal(launches, 1);
  exit.resolve();
  await tick();
  assert.equal(launches, 2);
  assert.equal(fx.windows[0].page.webContents.getURL(), LAUNCH);
  assert.equal(fx.log.includes('quit'), false);
});

test('a previous required status page cannot turn a locate click into a retry-install confirmation', async (t) => {
  const updateStatePath = join(temp(t), 'notice.json');
  const preferences = createUpdateNoticeState({ path: updateStatePath, scope: 'example-feed-stable', currentVersion: '0.2.0' });
  preferences.beginInstall('0.3.0');
  preferences.setInstallerPid(4242);
  let installerRunning = true;
  const fx = world(t, {
    updateStatePath, updater: readyUpdate('install-nsis', { force: true }),
    updateProcessRunning: () => installerRunning,
  });
  await fx.shell.outcome;
  await tick();
  const [window] = fx.windows;
  const page = window.page.webContents;
  const pendingPage = page.getURL();
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'locate-package');
  installerRunning = false;
  window.own.focus();
  await tick();
  assert.equal(page.fileLoads.at(-1).query.updatePrimary, 'retry-install');
  page.own['did-navigate-in-page']({}, `${pendingPage}#heluo-apply-update`, true);
  await tick();
  assert.equal(fx.messages.length, 0);
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-apply-update`, true);
  await tick();
  assert.equal(fx.messages.length, 1);
});

test('an update retry signal cannot restart a later failed workspace', async (t) => {
  const updater = readyUpdate('install-nsis', { force: true });
  updater.downloadUpdate = async () => ({ status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } });
  let launches = 0;
  const fx = world(t, {
    updater,
    makeRuntime: () => ({
      start: async () => {
        launches += 1;
        throw new ShellError('START_TIMEOUT', 'synthetic startup deadline');
      },
      stop: async () => {},
      snapshot: () => ({}),
    }),
  });
  await fx.shell.outcome;
  await tick();
  const page = fx.windows[0].page.webContents;
  const oldUpdateRetry = `${page.getURL()}#heluo-retry`;
  updater.checkForUpdates = async () => ({ status: 'idle' });
  page.own['did-navigate-in-page']({}, oldUpdateRetry, true);
  await tick();
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-workspace');
  assert.equal(launches, 1);
  page.own['did-navigate-in-page']({}, oldUpdateRetry, true);
  await tick();
  assert.equal(launches, 1);
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-retry`, true);
  await tick();
  assert.equal(launches, 2);
});

test('staged optional update adds tray action, stops runtime before spawning installer, and quits', async (t) => {
  const events = [];
  const updater = readyUpdate('install-nsis', {
    apply: async ({ stopRuntime, spawnInstaller }) => {
      await stopRuntime();
      events.push('after-stop');
      await spawnInstaller('/tmp/setup.exe', ['--updated']);
      return { action: 'nsis-install', path: '/tmp/setup.exe' };
    },
  });
  const fx = world(t, {
    updater,
    spawnInstaller: (path, args) => events.push(['spawn', path, args]),
  });
  assert.equal((await fx.shell.outcome).started, true);
  // Allow background update check + download microtasks to settle.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const menu = fx.trays[0].menu;
  const updateItem = menu.find((item) => item.label?.includes('安装更新 0.3.0'));
  assert.ok(updateItem, 'tray menu should include staged update action');
  updateItem.click();
  await tick();
  assert.deepEqual(fx.messages.at(-1).buttons, ['退出并安装', '继续工作']);
  assert.deepEqual(events, []);
  assert.deepEqual(fx.processes[0].kills, []);
  fx.answerNext(0);
  updateItem.click();
  updateItem.click();
  await tick();
  fx.processes[0].exit();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(events[0], 'after-stop');
  assert.deepEqual(events, ['after-stop', ['spawn', '/tmp/setup.exe', ['--updated']]]);
  assert.equal(fx.log.at(-1), 'quit');
});

test('a renderer that ends while the update confirmation is open is reloaded after the user keeps working', async (t) => {
  const gate = Promise.withResolvers();
  let applied = false;
  const updater = readyUpdate('install-nsis', {
    apply: async () => {
      applied = true;
      return { action: 'nsis-install', path: '/tmp/setup.exe' };
    },
  });
  const fx = world(t, { updater, answers: [1], dialogGate: gate.promise });
  assert.equal((await fx.shell.outcome).started, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const menu = fx.trays[0].menu;
  const updateItem = menu.find((item) => item.label?.includes('安装更新 0.3.0'));
  assert.ok(updateItem, 'tray menu should include staged update action');
  const page = fx.windows[0].page.webContents;
  const loads = page.loads.length;

  updateItem.click();
  await tick();
  assert.deepEqual(fx.messages.at(-1).buttons, ['退出并安装', '继续工作']);
  page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  await tick();
  assert.deepEqual(toldOf(fx, 'renderer.recovery-skipped'), [
    'warn renderer.recovery-skipped {"reason":"crashed","exitCode":1,"cause":"update"}',
  ]);
  assert.equal(applied, false);

  gate.resolve();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(applied, false, 'the user kept working');
  assert.deepEqual(toldOf(fx, 'renderer.recovery-resumed'), ['info renderer.recovery-resumed']);
  assert.equal(page.loads.length, loads + 1, 'the dead workspace page is reloaded');
  assert.equal(fx.log.includes('quit'), false);
});

test('delayed forced update blocks workspace before loading URL even when download fails', async (t) => {
  const updater = {
    checkForUpdates: async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { status: 'available', available: { version: '0.4.0', force: true } };
    },
    downloadUpdate: async () => ({ status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } }),
    applyUpdate: async () => ({ action: 'silent-install' }),
  };
  const fx = world(t, { updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fx.processes.length, 0, 'dsh workspace must never start before forced update passes');
  assert.equal(fx.windows[0].page.webContents.urlLoads ?? undefined, undefined);
  const lastFileLoad = fx.windows[0].page.webContents.fileLoads.at(-1);
  assert.ok(lastFileLoad, 'status page must block workspace when forced update download fails');
  assert.equal(lastFileLoad.query.code, 'UPDATE_REQUIRED');
  assert.ok(fx.trays[0].menu.some((item) => item.label === '重试下载更新'));
});

test('分网更新等首启写完区域记录再检查，办公网强制更新在工作台启动前生效', async (t) => {
  const root = temp(t);
  const pkg = employeePackage(join(root, 'assets'));
  const profile = temp(t);
  const entries = { dev: 'https://dev.corp.example', office: 'https://office.corp.example' };
  const update = { dev: { feedUrl: 'https://dev-feed.corp.example' }, office: { feedUrl: 'https://office-feed.corp.example' } };
  const content = JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { desktop: { update } }, install: { networkZones: entries } });
  writeFileSync(join(pkg.directory, 'enterprise-config.json'), content);
  appendFileSync(join(pkg.directory, 'SHA256SUMS'), `${sha256Of(content)}  enterprise-config.json\n`);
  const installing = Promise.withResolvers();
  const reads = [];
  const requests = [];
  let zone = 'dev';
  let resolving = false;
  const fx = world(t, {
    assets: pkg.directory,
    resolveEnv: async () => ({ PATH: '/usr/bin', directory: profile }),
    resolveProfileDir: env => env.directory,
    loadInstaller: () => ({
      ...asInstallerModule(async () => {
        await installing.promise;
        zone = 'office';
        pkg.consumeSecret();
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      }),
      readNetworkZoneRecord: directory => { reads.push([directory, zone]); return { zone, entries }; },
    }),
    resolveUpdater: async (directory, options) => {
      const config = await readUpdateConfig(directory, {
        readNetworkZoneRecord: () => { resolving = true; return options.readNetworkZoneRecord(); },
      });
      return {
        checkForUpdates: async () => {
          requests.push(config.feedUrl);
          return { status: 'available', available: { version: '0.4.0', force: true } };
        },
        downloadUpdate: async () => ({ status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } }),
      };
    },
  });
  await until(() => resolving, '等待更新器请求安装区域');
  assert.deepEqual(reads, []);
  assert.deepEqual(requests, []);
  installing.resolve();
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  assert.deepEqual(reads, [[profile, 'office']]);
  assert.deepEqual(requests, [update.office.feedUrl]);
  assert.equal(fx.processes.length, 0);
});

test('tampered package prevents resolveUpdater from loading untrusted update config', async (t) => {
  let resolverCalled = false;
  const fx = world(t, {
    resolveUpdater: async () => {
      resolverCalled = true;
      return null;
    },
  });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(resolverCalled, true);

  // Subsequent start with marker already present and tampered SHA256SUMS still launches workspace without loading updater.
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const pkg = employeePackage(join(root, 'assets'), { version: '1.0.0' });
  const fxFirst = world(t, { assets: pkg.directory, markerPath });
  assert.equal((await fxFirst.shell.outcome).started, true);
  writeFileSync(join(pkg.directory, 'SHA256SUMS'), '0000000000000000000000000000000000000000000000000000000000000000  employee-manifest.json\n');

  let calledWhenBroken = false;
  const fxSecond = world(t, {
    assets: pkg.directory,
    markerPath,
    resolveUpdater: async () => {
      calledWhenBroken = true;
      return null;
    },
  });
  assert.equal((await fxSecond.shell.outcome).started, true);
  assert.equal(calledWhenBroken, false);
});

test('forced update routes expose only available actions, support #heluo-apply-update, and enter workspace if force is revoked', async (t) => {
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  let phase = 'downloading';
  let finishDownload;
  let finishCheck;
  let checks = 0;
  let downloads = 0;
  let applied = false;
  const updater = {
    getAction: () => 'install-nsis',
    checkForUpdates: async () => {
      checks += 1;
      if (phase === 'checking') return new Promise((resolveCheck) => { finishCheck = resolveCheck; });
      if (phase === 'revoked') return { status: 'idle' };
      return { status: 'available', available: { version: '0.5.0', force: true } };
    },
    downloadUpdate: async () => {
      downloads += 1;
      if (phase === 'downloading') return new Promise((resolveDownload) => { finishDownload = resolveDownload; });
      if (phase === 'download-fail') return { status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } };
      return { status: 'ready', available: { version: '0.5.0', force: true }, downloadedPath: '/tmp/up.exe' };
    },
    applyUpdate: async () => {
      applied = true;
      return { action: 'nsis-install' };
    },
  };
  const fx = world(t, { updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  const page = fx.windows[0].page.webContents;
  const loads = page.fileLoads;
  assert.equal(loads.at(-1).query.action, undefined, 'downloading state has no available action');
  const trayRetry = (fixture = fx) => fixture.trays[0].menu.find((item) => item.label === '重试下载更新');
  const prematureRetry = trayRetry();
  phase = 'revoked';
  prematureRetry?.click();
  page.own['did-navigate-in-page']({}, `${statusUrl}#heluo-retry`, true);
  await tick();
  assert.equal(checks, 1, 'the initial forced download blocks all retry entry points');
  assert.equal(downloads, 1);
  assert.equal(fx.processes.length, 0);
  assert.equal(prematureRetry, undefined, 'the tray does not advertise an unavailable action');
  finishDownload({ status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } });
  await tick();
  assert.equal(loads.at(-1).query.action, 'retry-update');
  const afterFailure = trayRetry();
  assert.ok(afterFailure);
  phase = 'checking';
  afterFailure.click();
  afterFailure.click();
  await tick();
  assert.equal(checks, 2, 'a saved menu action cannot start a duplicate check');
  assert.equal(trayRetry(), undefined);
  assert.equal(loads.at(-1).query.action, undefined);
  finishCheck({ status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } });
  await tick();
  assert.ok(trayRetry(), 'a failed check restores the retry action');

  // Retry via #heluo-retry succeeds download -> action=apply-update -> #heluo-apply-update quits.
  phase = 'download-ready';
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-retry`, true);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(loads.at(-1).query.action, 'apply-update');
  fx.answerNext(0);
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-apply-update`, true);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(applied, true);
  assert.equal(fx.log.at(-1), 'quit');

  // Inconclusive checks retain the force gate and leave both retry entry points.
  phase = 'download-fail';
  const fx2 = world(t, { updater });
  assert.deepEqual(await fx2.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  const recoveryPage = fx2.windows[0].page.webContents;
  phase = 'checking';
  for (const checked of [{ status: 'checking' }, { status: 'available', available: { version: '0.5.0' } }, null]) {
    recoveryPage.own['did-navigate-in-page']({}, `${recoveryPage.getURL()}#heluo-retry`, true);
    finishCheck(checked);
    await tick();
    assert.equal(fx2.processes.length, 0, 'an inconclusive check must not start the workspace');
    assert.equal(recoveryPage.fileLoads.at(-1).query.code, 'UPDATE_REQUIRED');
    assert.equal(recoveryPage.fileLoads.at(-1).query.action, 'retry-update');
    assert.ok(trayRetry(fx2));
  }

  // A completed check confirming no newer version recovers into the workspace.
  phase = 'revoked';
  const checksBeforeRecovery = checks;
  recoveryPage.own['did-navigate-in-page']({}, `${recoveryPage.getURL()}#heluo-retry`, true);
  await new Promise((resolveWait, rejectWait) => {
    const deadline = Date.now() + 5000;
    const timer = setInterval(() => {
      if (fx2.windows[0].page.webContents.loads.length > 0) { clearInterval(timer); resolveWait(); return; }
      if (Date.now() >= deadline) { clearInterval(timer); rejectWait(new Error('timed out waiting for revoked forced-update recovery')); }
    }, 5);
  });
  assert.equal(fx2.windows[0].page.webContents.loads.length, 1);
  assert.equal(checks - checksBeforeRecovery, 1, 'workspace startup reuses the check that lifted the forced update');
});

test('applyPendingUpdate prepares desktop rollback after stopping runtime and recovers if rollback prep fails', async (t) => {
  const events = [];
  const diagnosticLog = join(temp(t), 'logs', 'first-run.log');
  let shouldFailRollback = true;
  const fx = world(t, {
    diagnosticLog,
    updatePage: '/brand/update.html',
    updateStatePath: join(temp(t), 'updates', 'notice.json'),
    updater: readyUpdate('install-nsis', {
      target: '0.3.0',
      apply: async ({ stopRuntime, spawnInstaller }) => {
        await stopRuntime();
        events.push('apply');
        await spawnInstaller('C:\\updates\\setup.exe', ['--updated', '/currentuser']);
        return { action: 'nsis-install', path: 'C:\\updates\\setup.exe', processId: 42 };
      },
    }),
    spawnInstaller: async () => {
      events.push('spawn');
      return 42;
    },
    prepareDesktopRollback: async () => {
      events.push('rollback-prep');
      if (shouldFailRollback) throw Object.assign(new Error('cannot stage rollback archive'), { code: 'UPDATE_ROLLBACK_PREPARE_FAILED' });
    },
  });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();

  // First attempt fails rollback prep: workspace restarts and notice shows rollback guidance.
  fx.answerNext(0);
  signalUpdate(fx, 'primary');
  await tick();
  fx.processes[0].exit();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(events, ['rollback-prep']);
  assert.equal(fx.processes.length, 2, 'workspace must restart when rollback preparation fails');
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.phase, 'apply-error');
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.problem, 'rollback');
  assert.match(readFileSync(diagnosticLog, 'utf8'), /错误码：UPDATE_ROLLBACK_PREPARE_FAILED\n说明：cannot stage rollback archive/);

  // Second attempt succeeds: rollback prep runs before spawnInstaller and quits cleanly.
  shouldFailRollback = false;
  events.length = 0;
  fx.answerNext(0);
  signalUpdate(fx, 'primary');
  await tick();
  fx.processes[1].exit();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(events, ['rollback-prep', 'apply', 'spawn']);
  assert.equal(fx.log.at(-1), 'quit');
});

test('periodic background check and tray manual check detect updates and report when up to date', async (t) => {
  let checks = 0;
  let available = false;
  const updater = {
    getState: () => ({ status: available ? 'ready' : 'idle', currentVersion: '0.2.0', downloadedPath: available ? '/tmp/setup.exe' : null }),
    getAction: () => (available ? 'install-nsis' : null),
    getScopeKey: () => 'https://update.corp.example|stable',
    checkForUpdates: async () => {
      checks += 1;
      if (!available) return { status: 'idle' };
      return { status: 'available', available: { version: '0.3.0', force: false } };
    },
    downloadUpdate: async () => ({ status: 'ready', available: { version: '0.3.0', force: false }, downloadedPath: '/tmp/setup.exe' }),
    openUpdatePackage: async () => ({ action: 'reveal-nsis', path: '/tmp/setup.exe' }),
    applyUpdate: async () => ({ action: 'nsis-install', path: '/tmp/setup.exe', processId: 1 }),
  };

  // Manual tray check when up to date shows info dialog; periodic check later picks up available update.
  const fx = world(t, {
    appVersion: '0.2.0',
    updatePage: '/brand/update.html',
    updateStatePath: join(temp(t), 'updates', 'notice.json'),
    updateCheckIntervalMs: 120,
    updater,
  });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  assert.equal(checks, 1);

  const checkItem = () => findTrayItem(fx, '检查更新');
  assert.ok(checkItem(), 'tray exposes manual check item when updater is active');
  fx.answerNext(0);
  checkItem().click();
  await tick();
  await tick();
  assert.equal(checks, 2);
  assert.equal(fx.messages.at(-1).message, '当前已是最新版本');

  available = true;
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(checks >= 3, 'periodic timer checks for updates in background');
  const notice = fx.views[1].webContents;
  assert.equal(notice.fileLoads.at(-1).query.phase, 'available');
  assert.equal(notice.fileLoads.at(-1).query.version, '0.3.0');
  assert.equal(notice.fileLoads.at(-1).query.primary, 'download');
  assert.equal(trayItems(fx).filter(({ label }) => label === '检查更新' || label?.startsWith('发现新版本')).length, 1);
  assert.ok(fx.trays[0].menu.some(({ label }) => label === '发现新版本 v0.3.0'));

  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'ready');
  assert.equal(notice.fileLoads.at(-1).query.version, '0.3.0');
  assert.equal(notice.fileLoads.at(-1).query.primary, 'install');
  assert.ok(fx.trays[0].menu.some(({ label }) => label === '更新待安装 v0.3.0'));
});

test('periodic check skips when update is already ready and does not show download-error on network failure', async (t) => {
  let checks = 0;
  let shouldFail = true;
  let state = { status: 'idle', currentVersion: '0.2.0', downloadedPath: null };
  const updater = {
    getState: () => state,
    getAction: () => (state.status === 'ready' ? 'install-nsis' : null),
    getScopeKey: () => 'https://update.corp.example|stable',
    checkForUpdates: async () => {
      checks += 1;
      if (checks === 1) return { status: 'idle' };
      if (shouldFail) {
        state = { status: 'error', currentVersion: '0.2.0', downloadedPath: null, error: { code: 'UPDATE_HTTP_ERROR' } };
        return state;
      }
      return { status: 'available', available: { version: '0.3.0', force: false } };
    },
    downloadUpdate: async () => {
      state = { status: 'ready', currentVersion: '0.2.0', downloadedPath: '/tmp/setup.exe', available: { version: '0.3.0', force: false } };
      return state;
    },
    openUpdatePackage: async () => ({ action: 'reveal-nsis', path: '/tmp/setup.exe' }),
    applyUpdate: async () => ({ action: 'nsis-install', path: '/tmp/setup.exe', processId: 1 }),
  };

  const fx = world(t, {
    appVersion: '0.2.0',
    updatePage: '/brand/update.html',
    updateStatePath: join(temp(t), 'updates', 'notice.json'),
    updateCheckIntervalMs: 25,
    updater,
  });
  assert.equal((await fx.shell.outcome).started, true);
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(checks >= 2, 'periodic check ran at least once');
  assert.equal(fx.views[1], undefined, 'periodic check failure must not surface download-error notice');

  // Once an available update is offered (updateAvailable === true), further periodic ticks skip checkForUpdates.
  shouldFail = false;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fx.views[1].webContents.fileLoads.at(-1).query.phase, 'available');
  const checksWhenAvailable = checks;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(checks, checksWhenAvailable, 'periodic check must skip when updateAvailable is already true');
});

test('forced update hides tray manual check and status page renders rollback problem on prep failure', async (t) => {
  const statusUrl = pathToFileURL(resolve('/brand/status.html')).href;
  const fx = world(t, {
    updater: readyUpdate('install-nsis', {
      target: '0.5.0',
      force: true,
      apply: async ({ stopRuntime }) => {
        await stopRuntime();
        return { action: 'nsis-install', path: '/tmp/setup.exe', processId: 1 };
      },
    }),
    prepareDesktopRollback: async () => {
      throw Object.assign(new Error('cannot stage rollback archive'), { code: 'UPDATE_ROLLBACK_PREPARE_FAILED' });
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  assert.equal(findTrayItem(fx, '检查更新'), undefined, 'forced update gate must hide manual check');

  fx.answerNext(0);
  const page = fx.windows[0].page.webContents;
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-apply-update`, true);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(page.fileLoads.at(-1).query.updatePhase, 'apply-error');
  assert.equal(page.fileLoads.at(-1).query.updateProblem, 'rollback');

  const statusHtml = readFileSync(resolve('services/forge-desktop/resources/status.html'), 'utf8');
  assert.ok(statusHtml.includes("['rollback', '无法保留旧版回滚归档，请确认磁盘空间与目录权限后重试。']"));
});

test('collapsing notice during download still auto-expands on ready, retry switches to downloading, and ready updates tray label', async (t) => {
  let resolveDownload;
  let failDownload = true;
  let checkCount = 0;
  const updater = {
    getState: () => ({ status: 'idle', currentVersion: '0.2.0', downloadedPath: null }),
    getAction: () => (checkCount >= 2 ? 'open-dmg' : null),
    getScopeKey: () => 'https://update.corp.example|stable',
    checkForUpdates: async () => {
      checkCount += 1;
      if (checkCount === 1) return { status: 'idle' };
      return { status: 'available', available: { version: '0.3.0', force: false } };
    },
    downloadUpdate: () => new Promise((resolve) => {
      if (failDownload) {
        resolve({ status: 'error', error: { code: 'UPDATE_DOWNLOAD_FAILED' } });
        return;
      }
      resolveDownload = resolve;
    }),
    openUpdatePackage: async () => ({ action: 'open-dmg', path: '/tmp/app.dmg' }),
  };

  const fx = world(t, {
    platform: 'darwin',
    appVersion: '0.2.0',
    updatePage: '/brand/update.html',
    updateStatePath: join(temp(t), 'updates', 'notice.json'),
    updateCheckIntervalMs: 0,
    updater,
    answers: [0],
  });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();

  // Trigger manual check -> available.
  findTrayItem(fx, '检查更新').click();
  await new Promise((r) => setTimeout(r, 20));
  const notice = fx.views[1].webContents;
  assert.equal(notice.fileLoads.at(-1).query.phase, 'available');

  // First download fails -> download-error.
  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'download-error');

  // Retry download -> immediately switches to downloading, then user collapses notice.
  failDownload = false;
  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'downloading');
  signalUpdate(fx, 'toggle');
  await tick();
  assert.equal(fx.views[1].visible, false);

  // Download completes -> auto-expands ready notice even though collapsed during download.
  resolveDownload({ status: 'ready', available: { version: '0.3.0', force: false }, downloadedPath: '/tmp/app.dmg' });
  await tick();
  assert.equal(fx.views[1].visible, true);
  assert.equal(notice.fileLoads.at(-1).query.phase, 'ready');
  assert.ok(fx.trays[0].menu.some(({ label }) => label === '更新待安装 v0.3.0'));

  // Agreeing to open the dmg leaves for it: the notice says opened on the way out.
  signalUpdate(fx, 'primary');
  await until(() => fx.processes[0].kills.length === 1, 'the workspace to be asked to stop');
  fx.processes[0].exit();
  await until(() => fx.log.includes('quit'), 'the app to leave for the package');
  assert.equal(notice.fileLoads.at(-1).query.phase, 'opened');
});

/**
 * An updater whose download stays under way until the test ends it: it hands
 * out what the shell gave it. It offers nothing at the first check, so that the
 * workspace starts, and `available` from then on.
 */
function downloadingUpdate({ available, cancelled }) {
  const handed = {};
  let checks = 0;
  return {
    handed,
    getAction: () => null,
    getScopeKey: () => 'example-feed-stable',
    getState: () => ({ currentVersion: '0.2.0' }),
    checkForUpdates: async () => (++checks === 1 ? { status: 'idle', available: null } : { status: 'available', available }),
    downloadUpdate: ({ signal, onProgress } = {}) => new Promise((_resolve, reject) => {
      Object.assign(handed, { signal, onProgress });
      cancelled.push(() => reject(Object.assign(new Error('the update download was cancelled'), { code: 'UPDATE_DOWNLOAD_CANCELLED' })));
    }),
  };
}

const progressCalls = (page) => page.probes.filter((call) => call.startsWith('window.__heluoSetProgress?.('));

test('a download in progress is told in place with the system progress bar, and can be ended from the notice', { timeout: 20_000 }, async (t) => {
  const cancelled = [];
  let ended = 0;
  const updater = {
    ...downloadingUpdate({ available: { version: '0.3.0', force: false, releaseNotes: '修复登录\n启动更快' }, cancelled }),
    cancelDownload: () => {
      ended += 1;
      cancelled.splice(0).forEach((end) => end());
    },
  };
  const fx = world(t, { electron: { platform: 'darwin' }, updatePage: '/brand/update.html', updater });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  // A check asked for by hand finds the update and opens the notice on it.
  findTrayItem(fx, '检查更新').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const [window] = fx.windows;
  const notice = fx.views[1].webContents;
  // The offer says what the update changes, as the updater read it.
  assert.equal(notice.fileLoads.at(-1).query.phase, 'available');
  assert.equal(notice.fileLoads.at(-1).query.notes, '修复登录\n启动更快');

  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'downloading');
  const loads = notice.fileLoads.length;
  assert.equal(window.progressBars, undefined, 'nothing is asked of the system before there is something to show');
  for (const percent of [45, 80]) {
    updater.handed.onProgress({ phase: 'downloading', percent, transferredBytes: percent, totalBytes: 100, bytesPerSecond: 10, incremental: false });
  }
  await tick();
  assert.equal(notice.fileLoads.length, loads, 'the page is not loaded again for a report');
  assert.deepEqual(progressCalls(notice), [
    'window.__heluoSetProgress?.({"percent":45,"transferredBytes":45,"totalBytes":100,"bytesPerSecond":10})',
    'window.__heluoSetProgress?.({"percent":80,"transferredBytes":80,"totalBytes":100,"bytesPerSecond":10})',
  ]);
  assert.deepEqual(window.progressBars, [0.45, 0.8]);

  // A closed notice is told nothing; the system's bar still is.
  signalUpdate(fx, 'toggle');
  await tick();
  assert.equal(fx.views[1].visible, false);
  updater.handed.onProgress({ phase: 'downloading', percent: 90, transferredBytes: 90, totalBytes: 100, bytesPerSecond: 10, incremental: false });
  assert.equal(progressCalls(notice).length, 2);
  assert.equal(window.progressBars.at(-1), 0.9);

  // Opened again from the tray, the notice is told where the download is as soon as it has loaded.
  fx.trays[0].menu.find(({ label }) => label === '正在下载更新 v0.3.0…').click();
  await tick();
  assert.equal(fx.views[1].visible, true);
  assert.equal(notice.fileLoads.at(-1).query.phase, 'downloading');
  assert.equal(progressCalls(notice).at(-1), 'window.__heluoSetProgress?.({"percent":90,"transferredBytes":90,"totalBytes":100,"bytesPerSecond":10})');
  const shown = notice.fileLoads.length;

  // Ending the download: the update is offered again, and the system's bar is let go.
  signalUpdate(fx, 'cancel');
  await tick();
  assert.equal(ended, 1);
  assert.equal(notice.fileLoads.at(-1).query.phase, 'available');
  assert.equal(notice.fileLoads.at(-1).query.primary, 'download');
  assert.equal(notice.fileLoads.at(-1).query.notes, '修复登录\n启动更快');
  assert.equal(window.progressBars.at(-1), -1);
  // The page that follows is not told where the ended download got to, and a cancel that follows ends nothing.
  await tick();
  assert.equal(progressCalls(notice).length, 3);
  signalUpdate(fx, 'cancel');
  await tick();
  assert.equal(ended, 1);
  assert.equal(notice.fileLoads.length, shown + 1);
  assert.deepEqual(toldOf(fx, 'update.action'), ['info update.action {"action":"download","version":"0.3.0"}', 'info update.action {"action":"cancel","version":"0.3.0"}']);
  assert.deepEqual(toldOf(fx, 'update.download'), ['info update.download {"status":"cancelled","version":"0.3.0"}']);
  assert.equal(fx.entries.some(([level, event]) => level === 'warn' && event === 'update.download-failed'), false, 'an ended download is no failure');
  assert.ok(fx.trays[0].menu.some(({ label }) => label === '发现新版本 v0.3.0'));
  assert.deepEqual(fx.processes[0].kills, []);
});

test('a notice that has no summary to show says nothing of one, and a report of another download is not shown', { timeout: 20_000 }, async (t) => {
  const cancelled = [];
  const updater = {
    ...downloadingUpdate({ available: { version: '0.3.0', force: false }, cancelled }),
    cancelDownload: () => { cancelled.splice(0).forEach((end) => end()); },
  };
  const fx = world(t, { updatePage: '/brand/update.html', updater });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  findTrayItem(fx, '检查更新').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const notice = fx.views[1].webContents;
  assert.equal(notice.fileLoads.at(-1).query.phase, 'available');
  assert.equal(notice.fileLoads.at(-1).query.notes, '');

  signalUpdate(fx, 'primary');
  await tick();
  // A report that is not the shell's to pass on is not passed on as anything else.
  updater.handed.onProgress({ phase: 'downloading', percent: '<img src=x>', transferredBytes: 'alert(1)', totalBytes: {}, bytesPerSecond: null, incremental: false });
  await tick();
  assert.deepEqual(progressCalls(notice), ['window.__heluoSetProgress?.({"percent":null,"transferredBytes":0,"totalBytes":null,"bytesPerSecond":null})']);
});

test('a required update being downloaded is told in place on its status page, and cannot be ended', { timeout: 20_000 }, async (t) => {
  const cancelled = [];
  let ended = 0;
  const updater = {
    ...downloadingUpdate({ available: { version: '0.5.0', force: true }, cancelled }),
    cancelDownload: () => { ended += 1; },
  };
  Object.assign(updater, { checkForUpdates: async () => ({ status: 'available', available: { version: '0.5.0', force: true } }) });
  const fx = world(t, { updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  const [window] = fx.windows;
  const page = window.page.webContents;
  assert.equal(page.fileLoads.at(-1).query.updatePhase, 'downloading');
  const loads = page.fileLoads.length;

  updater.handed.onProgress({ phase: 'downloading', percent: 30, transferredBytes: 30, totalBytes: 100, bytesPerSecond: 10, incremental: true });
  await tick();
  assert.equal(page.fileLoads.length, loads, 'the page is not loaded again for a report');
  assert.deepEqual(progressCalls(page), ['window.__heluoSetProgress?.({"percent":30,"transferredBytes":30,"totalBytes":100,"bytesPerSecond":10})']);
  assert.deepEqual(window.progressBars, [0.3]);
  // A download of unknown length asks nothing of a system whose bar cannot be moved back afterwards.
  updater.handed.onProgress({ phase: 'downloading', percent: null, transferredBytes: 50, totalBytes: null, bytesPerSecond: 10, incremental: true });
  assert.deepEqual(window.progressBars, [0.3]);

  // What is not a number is told as nothing of the kind.
  updater.handed.onProgress({ phase: 'downloading', percent: '<img src=x>', transferredBytes: 'alert(1)', totalBytes: {}, bytesPerSecond: null, incremental: true });
  assert.equal(progressCalls(page).at(-1), 'window.__heluoSetProgress?.({"percent":null,"transferredBytes":0,"totalBytes":null,"bytesPerSecond":null})');
  // The page of a required update has no way to end it; a signal that is not one of its own ends nothing.
  assert.equal(updater.cancelDownload.length, 0);
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-cancel-update`, true);
  await tick();
  assert.equal(ended, 0);
  assert.equal(page.fileLoads.length, loads);
});

test('a download of unknown length moves the system’s bar only where it can be moved back', { timeout: 20_000 }, async (t) => {
  for (const [platform, bars] of [['win32', [2]], ['darwin', undefined], ['linux', undefined]]) {
    const updater = downloadingUpdate({ available: { version: '0.5.0', force: true }, cancelled: [] });
    updater.checkForUpdates = async () => ({ status: 'available', available: { version: '0.5.0', force: true } });
    const fx = world(t, { electron: { platform }, updater });
    assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' }, platform);
    updater.handed.onProgress({ phase: 'downloading', percent: null, transferredBytes: 50, totalBytes: null, bytesPerSecond: 10, incremental: true });
    assert.deepEqual(fx.windows[0].progressBars, bars, platform);
    updater.handed.onProgress({ phase: 'downloading', percent: 40, transferredBytes: 40, totalBytes: 100, bytesPerSecond: 10, incremental: true });
    assert.deepEqual(fx.windows[0].progressBars, [...(bars ?? []), 0.4], platform);
  }
});

test('a status page that finishes loading after its download began is told where the download is', { timeout: 20_000 }, async (t) => {
  let downloads = 0;
  const handed = {};
  const updater = {
    getAction: () => null,
    checkForUpdates: async () => ({ status: 'available', available: { version: '0.5.0', force: true } }),
    downloadUpdate: ({ signal, onProgress } = {}) => {
      downloads += 1;
      // The first attempt fails at once; the one the retry starts stays under way and hands out what the shell gave it.
      if (downloads === 1) return Promise.resolve({ status: 'error', error: { code: 'UPDATE_HTTP_ERROR' } });
      return new Promise(() => { Object.assign(handed, { signal, onProgress }); });
    },
  };
  const fx = world(t, { updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  await tick();
  const page = fx.windows[0].page.webContents;
  assert.equal(page.fileLoads.at(-1).query.action, 'retry-update');
  const loaded = Promise.withResolvers();
  const loadFile = page.loadFile.bind(page);
  page.loadFile = (path, options) => {
    const loading = loadFile(path, options);
    return options.query.updatePhase === 'downloading' ? loaded.promise : loading;
  };
  page.own['did-navigate-in-page']({}, `${page.getURL()}#heluo-retry`, true);
  await tick();
  assert.equal(page.fileLoads.at(-1).query.updatePhase, 'downloading');
  const loads = page.fileLoads.length;
  const told = 'window.__heluoSetProgress?.({"percent":30,"transferredBytes":30,"totalBytes":100,"bytesPerSecond":10})';
  handed.onProgress({ phase: 'downloading', percent: 30, transferredBytes: 30, totalBytes: 100, bytesPerSecond: 10, incremental: true });
  // Said as it goes, though the page has not loaded and may not have heard.
  assert.deepEqual(progressCalls(page), [told]);
  loaded.resolve();
  await tick();
  assert.deepEqual(progressCalls(page), [told, told]);
  assert.equal(page.fileLoads.length, loads, 'and the page is not loaded again for it');
});

test('a notice still loading is told where the download is once it has loaded, and not before', { timeout: 20_000 }, async (t) => {
  const updater = downloadingUpdate({ available: { version: '0.3.0', force: false }, cancelled: [] });
  const fx = world(t, { updatePage: '/brand/update.html', updater });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  findTrayItem(fx, '检查更新').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const notice = fx.views[1].webContents;
  const loaded = Promise.withResolvers();
  const loadFile = notice.loadFile.bind(notice);
  notice.loadFile = (path, options) => {
    const loading = loadFile(path, options);
    return options.query.phase === 'downloading' ? loaded.promise : loading;
  };
  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'downloading');
  updater.handed.onProgress({ phase: 'downloading', percent: 60, transferredBytes: 60, totalBytes: 100, bytesPerSecond: 10, incremental: false });
  await tick();
  assert.deepEqual(progressCalls(notice), []);
  loaded.resolve();
  await tick();
  assert.deepEqual(progressCalls(notice), ['window.__heluoSetProgress?.({"percent":60,"transferredBytes":60,"totalBytes":100,"bytesPerSecond":10})']);
});

test('what the update changes stays with the offer until the update is ready to install', { timeout: 20_000 }, async (t) => {
  let finish;
  const updater = {
    ...downloadingUpdate({ available: { version: '0.3.0', force: false, releaseNotes: '修复登录\n启动更快' }, cancelled: [] }),
    getAction: () => 'open-dmg',
    downloadUpdate: () => new Promise((resolve) => { finish = resolve; }),
  };
  const fx = world(t, { updatePage: '/brand/update.html', updater });
  assert.equal((await fx.shell.outcome).started, true);
  await tick();
  findTrayItem(fx, '检查更新').click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const notice = fx.views[1].webContents;
  assert.equal(notice.fileLoads.at(-1).query.phase, 'available');
  signalUpdate(fx, 'primary');
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'downloading');
  finish({ status: 'ready', available: { version: '0.3.0', force: false }, downloadedPath: '/cache/example.dmg' });
  await tick();
  assert.equal(notice.fileLoads.at(-1).query.phase, 'ready');
  assert.equal(notice.fileLoads.at(-1).query.notes, '修复登录\n启动更快');
});

test('a notice that lists what the update changes may grow taller than one that does not', { timeout: 20_000 }, async (t) => {
  for (const [releaseNotes, tallest] of [['一\n二\n三\n四\n五\n六', 280], [undefined, 225]]) {
    const available = { version: '0.3.0', force: false, ...(releaseNotes === undefined ? {} : { releaseNotes }) };
    const fx = world(t, { updatePage: '/brand/update.html', updater: downloadingUpdate({ available, cancelled: [] }) });
    assert.equal((await fx.shell.outcome).started, true);
    await tick();
    findTrayItem(fx, '检查更新').click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const notice = fx.views[1];
    notice.webContents.executeJavaScript = async () => 400;
    fx.emitThemeUpdated(true);
    await tick();
    assert.equal(notice.webContents.fileLoads.at(-1).query.notes, releaseNotes ?? '', JSON.stringify(available));
    assert.equal(notice.bounds.height, tallest, JSON.stringify(available));
  }
});

test('leaving the application ends the download under way', { timeout: 20_000 }, async (t) => {
  const cancelled = [];
  const updater = downloadingUpdate({ available: { version: '0.5.0', force: true }, cancelled });
  updater.checkForUpdates = async () => ({ status: 'available', available: { version: '0.5.0', force: true } });
  const fx = world(t, { updater });
  assert.deepEqual(await fx.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  assert.equal(updater.handed.signal.aborted, false);
  fx.trays[0].menu.find((item) => item.label === '退出').click();
  await tick();
  assert.equal(updater.handed.signal.aborted, true);
  assert.equal(fx.log.at(-1), 'quit');
});

test('persisted forced update blocks workspace across offline restarts, missing updater config, and offline retries until lifted', async (t) => {
  const root = temp(t);
  const cacheDir = join(root, 'updates');
  const updateStatePath = join(cacheDir, 'notice.json');
  const payload = Buffer.from('forced-installer-payload');
  const sha512 = createHash('sha512').update(payload).digest('base64');
  let feedMode = 'forced';
  const makeUpdater = ({ currentVersion = '0.1.0', downloadFail = true } = {}) => createUpdater({
    currentVersion,
    platform: 'win32',
    resolveNsisScope: async () => '/currentuser',
    feedUrl: 'https://update.corp.example/desktop',
    cacheDir,
    fetchText: async () => {
      if (feedMode === 'offline') throw new Error('ECONNREFUSED');
      if (feedMode === 'lifted') return 'version: 0.1.0\npath: setup-0.1.0.exe\nsha512: ' + sha512 + '\n';
      return `version: 0.6.0\npath: setup-0.6.0.exe\nsha512: ${sha512}\nminSupportedVersion: 0.6.0\n`;
    },
    fetchBuffer: async () => { throw new Error('no blockmap'); },
    downloadFile: async (_url, dest) => {
      if (downloadFail) throw new Error('ECONNREFUSED');
      writeFileSync(dest, payload);
    },
  });

  const waitForLoad = async (page, predicate) => {
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      const last = page.fileLoads.at(-1);
      if (last && predicate(last)) return last;
      await new Promise((r) => setTimeout(r, 5));
    }
    return page.fileLoads.at(-1);
  };

  // 1. Online forced update persists policy.json and blocks workspace when download fails.
  const fx1 = world(t, { updater: makeUpdater({ downloadFail: true }), updateStatePath, appVersion: '0.1.0' });
  assert.deepEqual(await fx1.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  assert.equal(fx1.processes.length, 0);

  // 2. Offline restart still blocks workspace and keeps retry-update even after retrying while offline.
  feedMode = 'offline';
  const fx2 = world(t, { updater: makeUpdater({ downloadFail: true }), updateStatePath, appVersion: '0.1.0' });
  assert.deepEqual(await fx2.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  assert.equal(fx2.processes.length, 0);
  const page2 = fx2.windows[0].page.webContents;
  assert.equal((await waitForLoad(page2, (l) => l.query.action === 'retry-update')).query.action, 'retry-update');
  page2.own['did-navigate-in-page']({}, `${page2.getURL()}#heluo-retry`, true);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(fx2.processes.length, 0);
  assert.equal(page2.fileLoads.at(-1).query.code, 'UPDATE_REQUIRED');
  assert.equal((await waitForLoad(page2, (l) => l.query.action === 'retry-update')).query.action, 'retry-update');

  // 3. Even if update config / resolver returns null on restart, persisted policy.json still blocks entry.
  const fxMissingConfig = world(t, { resolveUpdater: async () => null, updateStatePath, appVersion: '0.1.0' });
  assert.deepEqual(await fxMissingConfig.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  assert.equal(fxMissingConfig.processes.length, 0);
  assert.equal((await waitForLoad(fxMissingConfig.windows[0].page.webContents, (l) => l.query.action === 'retry-update')).query.action, 'retry-update');

  // 4. After downloading the forced package while online, an offline restart allows installing the verified local package.
  feedMode = 'forced';
  const downloader = makeUpdater({ downloadFail: false });
  await downloader.checkForUpdates();
  assert.equal((await downloader.downloadUpdate()).status, 'ready');
  feedMode = 'offline';
  const fxCachedOffline = world(t, { updater: makeUpdater({ downloadFail: true }), updateStatePath, appVersion: '0.1.0' });
  assert.deepEqual(await fxCachedOffline.shell.outcome, { started: false, code: 'UPDATE_REQUIRED' });
  assert.equal(fxCachedOffline.processes.length, 0);
  const readyLoad = await waitForLoad(fxCachedOffline.windows[0].page.webContents, (l) => l.query.action === 'apply-update');
  assert.equal(readyLoad.query.action, 'apply-update');
  assert.equal(readyLoad.query.updatePhase, 'ready');

  // 5. A trusted manifest lifting the requirement allows workspace entry.
  feedMode = 'lifted';
  const fxLifted = world(t, { updater: makeUpdater({ downloadFail: true }), updateStatePath, appVersion: '0.1.0' });
  assert.equal((await fxLifted.shell.outcome).started, true);
  assert.equal(fxLifted.processes.length, 1);
});
