/**
 * The sign-in inside the shell: the authentication window the main window
 * owns, its toolbar and size, the exact callback it accepts, what it refuses
 * and how it is cancelled, and how each attempt is logged. Driven through the
 * Electron stand-in; each case starts a whole shell world and looks at what
 * reached the interface, the sessions and the log.
 */

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

import { DARK_BACKGROUND, LIGHT_BACKGROUND } from '../src/window-chrome.mjs';
import { ORIGIN, tick, temp, world, toldOf, desktopLogin, iamCallback, iamState, iamCallbackWithCode, iamAuthorizationUrl, iamNavigation, iamFetchFixture, assertPermission } from './helpers/fake-electron.mjs';

test('desktop IAM sign-in passes only the workspace session to Host and accepts only a committed exact callback', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  const workspace = fx.windows[0].page.webContents;
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true, 'duplicate click is intercepted');
  await tick();

  const [owner, modal] = fx.windows;
  assert.equal(modal.options.parent, owner);
  assert.equal(modal.options.modal, false);
  assert.equal(modal.options.resizable, true);
  assert.deepEqual(
    { width: modal.options.width, height: modal.options.height, minWidth: modal.options.minWidth, minHeight: modal.options.minHeight },
    { width: 1180, height: 840, minWidth: 880, minHeight: 640 },
  );
  const login = modal.page.webContents;
  assert.deepEqual(login.loads, [iamAuthorizationUrl()]);
  const [partition] = fx.sessions;
  assert.ok(!partition.partition.startsWith('persist:'));
  assert.notEqual(login.session, workspace.session);
  assert.deepEqual(modal.page.options.webPreferences, {
    session: partition, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, devTools: false,
  });
  assert.equal(partition.check({}, 'camera'), false);
  assertPermission(partition, login, 'clipboard-sanitized-write',
    { requestingUrl: login.getURL(), isMainFrame: true }, false, 'isolated IAM sign-in');
  assert.equal(iam.requests.length, 1);
  assert.equal(iam.requests[0].url, `${ORIGIN}/api/forge-iam/sign-in`);
  assert.equal(iam.requests[0].init.credentials, 'include');
  assert.equal(iam.requests[0].init.redirect, 'error');
  assert.equal(iam.requests[0].init.method, 'POST');
  assert.deepEqual(iam.requests[0].init.headers, {
    'content-type': 'application/json',
    'x-forge-iam-request': '1',
    'x-forge-iam-desktop': '1',
  });
  for (const path of ['/login', '/mfa']) {
    const url = `https://iam.corp.example${path}`;
    assert.equal(iamNavigation(login, 'will-frame-navigate', url), false);
    login.emit('did-navigate', {}, url, 401);
    await tick();
    assert.equal(modal.destroyed, false, `IAM can render a retry form for ${path}`);
    assert.equal(iam.requests.length, 1, 'IAM form errors must preserve the original Host attempt');
  }
  assert.equal(iamNavigation(login, 'will-frame-navigate', 'https://iam.corp.example/mfa'), false);
  login.emit('did-navigate', {}, 'https://iam.corp.example/mfa', 200);
  assert.equal(modal.destroyed, false);
  assert.equal(iamNavigation(login, 'will-redirect', iamCallbackWithCode), false);
  const beforeRequest = (resourceType, method, url) => {
    let decision;
    partition.webRequest.beforeRequest({ resourceType, method, url }, (value) => { decision = value; });
    return decision;
  };
  assert.deepEqual(beforeRequest('xhr', 'GET', iamCallbackWithCode), { cancel: true });
  assert.deepEqual(beforeRequest('mainFrame', 'GET', iamCallbackWithCode), { cancel: false });
  assert.equal(modal.destroyed, false, 'the callback must receive an HTTP answer before closing');
  login.emit('did-navigate', {}, iamCallbackWithCode, 200);
  await tick();
  assert.equal(modal.destroyed, true);
  assert.equal(partition.storageCleared, true);
  assert.equal(partition.cacheCleared, true);
  assert.equal(partition.connectionsClosed, true);
  assert.equal(iam.requests.length, 1, 'a successful login must not cancel the Host attempt');
  assert.deepEqual(fx.externals, []);
});

test('the main window regains focus while an IAM attempt is open', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch, platform: 'darwin' } });
  assert.equal((await fx.shell.outcome).started, true);
  const [owner] = fx.windows;
  const workspace = owner.page.webContents;
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true);
  await tick();
  const authWindow = fx.windows[1];
  authWindow.focused = false;

  const before = workspace.focusCount;
  owner.own.focus();
  assert.equal(workspace.focusCount, before + 1);
  assert.equal(authWindow.focused, false, 'the main window focus event leaves IAM in the background');

  fx.handlers['second-instance'][0]();
  assert.equal(workspace.focusCount, before + 2);
  assert.equal(authWindow.focused, false, 'launching the app again keeps the IAM window in the background');

  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true);
  assert.equal(authWindow.focused, true, 'the trusted login action raises the existing attempt');
  assert.equal(fx.windows.length, 2);
  assert.equal(iam.requests.length, 1, 'the existing Host attempt is reused');
});

test('Escape cancels desktop IAM from the focused authentication page or toolbar', async (t) => {
  for (const surface of ['authentication page', 'toolbar']) {
    await t.test(surface, async (t) => {
      const iam = iamFetchFixture();
      const fx = world(t, { electron: { iamFetch: iam.fetch } });
      assert.equal((await fx.shell.outcome).started, true);
      iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
      await tick();
      const [, authWindow] = fx.windows;
      const contents = surface === 'toolbar' ? authWindow.webContents : authWindow.page.webContents;
      const sendKey = (changes) => {
        const event = { prevented: false, preventDefault() { this.prevented = true; } };
        contents.emit('before-input-event', event, { type: 'keyDown', key: 'Escape', ...changes });
        return event.prevented;
      };

      for (const changes of [{ type: 'keyUp' }, { key: 'Enter' }, { isAutoRepeat: true }, { isComposing: true }, { shift: true }]) {
        assert.equal(sendKey(changes), false);
      }
      assert.equal(authWindow.destroyed, false);
      assert.equal(sendKey({}), true);
      await tick();

      assert.equal(authWindow.destroyed, true);
      assert.equal(fx.sessions[0].storageCleared, true);
      assert.deepEqual(iam.requests.map(({ url }) => new URL(url).pathname), [
        '/api/forge-iam/sign-in', '/api/forge-iam/cancel',
      ]);
    });
  }
});

test('desktop IAM keeps the Host deadline after authorization preparation', async (t) => {
  for (const duration of [10_000, 420_000]) {
    await t.test(`${duration} ms after authorization is ready`, async (t) => {
      const begin = Promise.withResolvers();
      const iam = iamFetchFixture({ begin: begin.promise });
      const fx = world(t, { electron: { iamFetch: iam.fetch } });
      await fx.shell.outcome;
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
      iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
      t.mock.timers.tick(20_000);
      begin.resolve(Response.json({
        view: { loginPresentation: 'desktop' },
        authorizationUrl: iamAuthorizationUrl(),
        attemptExpiresAt: Date.now() + duration,
      }));
      await tick();
      const modal = fx.windows[1];
      t.mock.timers.tick(duration - 1);
      assert.equal(modal.destroyed, false);
      t.mock.timers.tick(1);
      await tick();
      assert.equal(modal.destroyed, true);
      assert.deepEqual(iam.requests.map(({ url }) => new URL(url).pathname), [
        '/api/forge-iam/sign-in', '/api/forge-iam/cancel',
      ]);
      assert.match(fx.messages.at(-1).message, /登录已超时/u);
    });
  }
});

test('desktop IAM trusts the Host result when a completed callback arrives after the deadline', async (t) => {
  for (const [view, guidance] of [
    [{ state: 'ready' }, null],
    [{ state: 'error', error: 'IAM_ID_TOKEN_NOT_BEFORE' }, /校准系统时间/u],
  ]) {
    await t.test(view.state, async (t) => {
      const cancel = Promise.withResolvers();
      const iam = iamFetchFixture({ cancel: cancel.promise });
      const fx = world(t, { electron: { iamFetch: iam.fetch } });
      await fx.shell.outcome;
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
      iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
      await tick();
      const modal = fx.windows[1];
      assert.equal(iamNavigation(modal.page.webContents, 'will-redirect', iamCallbackWithCode), false);
      t.mock.timers.tick(300_000);
      await tick();
      assert.equal(modal.destroyed, true);
      assert.equal(iam.requests.at(-1).url, `${ORIGIN}/api/forge-iam/cancel`);
      cancel.resolve(Response.json({ view }));
      await tick();
      if (guidance) assert.match(fx.messages.at(-1).message, guidance);
      else assert.deepEqual(fx.messages, [], 'the Host already completed this sign-in');
    });
  }
});

test('the authentication window is not a sheet and takes its size from the work area', async (t) => {
  const iam = iamFetchFixture();
  const workAreaSize = { width: 1440, height: 900 };
  const fx = world(t, { electron: { iamFetch: iam.fetch, platform: 'darwin', workAreaSize } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  assert.equal(modal.options.modal, false, 'a modal window would become a sheet on macOS');
  assert.equal(modal.options.resizable, true);
  assert.deepEqual(
    { width: modal.options.width, height: modal.options.height, minWidth: modal.options.minWidth, minHeight: modal.options.minHeight },
    { width: 1180, height: 820, minWidth: 880, minHeight: 640 },
  );
  assert.deepEqual({ x: modal.options.x, y: modal.options.y }, { x: 130, y: 40 });
  assert.equal(modal.focused, true, 'the first window takes focus as a normal window');
});

test('linux leaves the authentication window placement to the window manager', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch, workAreaSize: { width: 1440, height: 900 } } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  assert.equal(Object.hasOwn(modal.options, 'x'), false);
  assert.equal(Object.hasOwn(modal.options, 'y'), false);
  assert.equal(modal.options.width, 1180);
});

test('the sign-in view follows the window and is only scaled below the desktop floor', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  const view = modal.page;
  assert.equal(view.webContents.zoomMode, 'isolated');
  // The window opens at 1180: the page shows its own layout at 100%.
  assert.deepEqual(view.bounds, { x: 0, y: 48, width: 1180, height: 792 });
  assert.equal(view.webContents.zoom, 1);
  assert.equal(modal.webContents.zoomFactors, undefined, 'the shell toolbar keeps 100%');

  // A wider work area: the viewport follows up to 1440 and is centred.
  modal.size = [1600, 900];
  modal.own.resize?.();
  assert.deepEqual(view.bounds, { x: 80, y: 48, width: 1440, height: 852 });
  assert.equal(view.webContents.zoom, 1);

  // Between the floor and 1024 the page shrinks just enough to keep its layout.
  modal.size = [960, 640];
  modal.own.resize?.();
  assert.deepEqual(view.bounds, { x: 0, y: 48, width: 960, height: 592 });
  assert.ok(Math.abs(view.webContents.zoom - 960 / 1024) < 1e-9);

  // Narrower than the floor: the page shrinks with the window.
  modal.size = [880, 640];
  modal.own.resize?.();
  assert.deepEqual(view.bounds, { x: 0, y: 48, width: 880, height: 592 });
  assert.ok(Math.abs(view.webContents.zoom - 880 / 1024) < 1e-9);

  // A very narrow window: the zoom stops at 0.8.
  modal.size = [780, 600];
  modal.own.resize?.();
  assert.deepEqual(view.bounds, { x: 0, y: 48, width: 780, height: 552 });
  assert.ok(Math.abs(view.webContents.zoom - 0.8) < 1e-9, 'the floor survives the re-layout');
});

test('IAM resize keeps the desktop breakpoint between bounds and zoom updates', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  const view = modal.page;
  const contents = view.webContents;
  const rendererWidths = [];
  const sample = () => rendererWidths.push(view.bounds.width / contents.zoom);
  const setBounds = view.setBounds.bind(view);
  const setZoom = contents.setZoomFactor.bind(contents);
  view.setBounds = (bounds) => {
    setBounds(bounds);
    sample();
  };
  contents.setZoomFactor = (zoom) => {
    setZoom(zoom);
    sample();
  };

  // The two native updates can reach different renderer frames during a drag.
  for (const width of [1020, 960, 880, 920, 1020, 1024, 1180]) {
    rendererWidths.length = 0;
    modal.size = [width, 700];
    modal.own.resize();
    assert.ok(rendererWidths.length > 0);
    for (const viewport of rendererWidths) {
      assert.ok(viewport >= 1024, 'viewport fell below the desktop breakpoint while resizing to ' + width + ': ' + viewport);
    }
    assert.equal(rendererWidths.at(-1), Math.max(width, 1024));
  }
});

test('the toolbar shows the verified origin and distinguishes HTTPS from allowed HTTP', async (t) => {
  for (const { origin, state } of [
    { origin: 'https://iam.corp.example', state: 'https' },
    { origin: 'http://iam.corp.example:8080', state: 'http' },
  ]) {
    await t.test(state, async (t) => {
      const authorizationUrl = iamAuthorizationUrl(origin);
      const iam = iamFetchFixture({ authorizationUrl });
      const fx = world(t, {
        electron: { iamFetch: iam.fetch },
        ...(state === 'http' ? { allowedHttpOrigin: origin } : {}),
      });
      assert.equal((await fx.shell.outcome).started, true);
      iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
      await tick();

      const authWindow = fx.windows[1];
      const status = authWindow.webContents.probes ?? [];
      assert.equal(status.length, 2, 'chrome sync runs on toolbar load, then target is announced once before page loads');
      const slots = { label: {}, site: {} };
      const body = { dataset: {} };
      assert.equal(runInNewContext(status.at(-1), { document: { body, getElementById: (id) => slots[id] } }), true);
      assert.equal(slots.label.textContent, '统一身份认证平台');
      assert.equal(slots.site.textContent, new URL(origin).host);
      assert.equal(slots.site.title, origin);
      assert.equal(body.dataset.state, state);
      assert.equal(body.dataset.loading, 'true');
      assert.equal(authWindow.page.webContents.probes, undefined, 'the sign-in page is not injected into');
      assert.deepEqual(authWindow.page.webContents.loads, [authorizationUrl]);
    });
  }
});

test('a toolbar update that finishes after the window closes is discarded', async (t) => {
  const begin = Promise.withResolvers();
  const iam = iamFetchFixture({ begin: begin.promise });
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  // Hold the status write, then close the window while it is still pending.
  const modal = fx.windows[1];
  const pending = [];
  modal.webContents.executeJavaScript = () => new Promise((resolve) => pending.push(resolve));
  begin.resolve(Response.json({
    view: { loginPresentation: 'desktop' },
    authorizationUrl: iamAuthorizationUrl(),
    attemptExpiresAt: Date.now() + 300_000,
  }));
  await tick();
  modal.close();
  await tick();
  for (const release of pending) release(true);
  await tick();

  assert.deepEqual(modal.page.webContents.loads, [], 'no page is loaded after the window is gone');
  assert.equal(iam.requests.at(-1).url, `${ORIGIN}/api/forge-iam/cancel`);
  assert.equal(fx.messages.length, 0, 'a cancelled attempt stays quiet');
});

test('the package can name the sign-in platform without touching the IAM plugin', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch }, iamDisplayName: '集团统一认证' });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const status = fx.windows[1].webContents.probes ?? [];
  assert.ok(status.at(-1).includes('集团统一认证'));
  assert.equal(status.at(-1).includes('统一身份认证平台'), false, 'the package name replaces the default');
  assert.ok(status.at(-1).includes('iam.corp.example'));
});

test('a broken presentation record falls back to the product default', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch }, iamDisplayName: '' });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const status = fx.windows[1].webContents.probes ?? [];
  assert.ok(status.at(-1).includes('统一身份认证平台'));
});

test('the last user-chosen size is remembered and restored on the next sign-in', async (t) => {
  const path = join(temp(t), 'iam-window-size.json');
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch }, iamWindowSizePath: path });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  assert.equal(modal.isVisible(), true);
  modal.size = [920, 720];
  modal.own.resize?.();
  modal.close();
  await tick();
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { schema: 1, width: 920, height: 720 });

  const again = iamFetchFixture();
  const next = world(t, { electron: { iamFetch: again.fetch }, iamWindowSizePath: path });
  await next.shell.outcome;
  iamNavigation(next.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  const restored = next.windows[1];
  assert.deepEqual([restored.options.width, restored.options.height], [920, 720]);
});

test('a size record that cannot be written is reported once and never blocks the sign-in', async (t) => {
  const directory = temp(t);
  const blocker = join(directory, 'occupied');
  writeFileSync(blocker, 'not a directory');
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch }, iamWindowSizePath: join(blocker, 'iam-window-size.json') });
  assert.equal((await fx.shell.outcome).started, true);

  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  const modal = fx.windows[1];
  modal.size = [900, 700];
  modal.own.resize?.();
  modal.close();
  await tick();

  assert.deepEqual(toldOf(fx, 'iam.windowSize'), ['warn iam.windowSize {"code":"IAM_WINDOW_SIZE_UNWRITABLE"}']);
  assert.equal(iam.requests.filter(({ url }) => url.endsWith('/sign-in')).length, 1, 'the sign-in itself was unaffected');
});

test('the authentication window syncs theme backgroundColor, waits for toolbar load, focuses the page, and avoids redundant zoom calls', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;

  // Delay toolbar loadURL until after Host sign-in resolves to verify race protection.
  const originalBrowserWindow = fx.electron.BrowserWindow;
  let releaseToolbar;
  fx.electron.BrowserWindow = class DelayedToolbarWindow extends originalBrowserWindow {
    constructor(options) {
      super(options);
      const originalLoad = this.webContents.loadURL.bind(this.webContents);
      this.webContents.loadURL = (url) => new Promise((resolve) => {
        releaseToolbar = () => originalLoad(url).then(resolve);
      });
    }
  };

  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  const modal = fx.windows[1];
  assert.equal(modal.options.backgroundColor, LIGHT_BACKGROUND);
  assert.equal(modal.page.webContents.loads.length, 0, 'sign-in page waits for toolbar load');

  await releaseToolbar();
  await tick();
  assert.deepEqual(modal.page.webContents.loads, [iamAuthorizationUrl()]);
  assert.equal(modal.page.webContents.focusCount, 1, 'sign-in page receives focus after loading');

  fx.emitThemeUpdated(true);
  assert.equal(modal.backgroundColors?.at(-1), DARK_BACKGROUND);

  // Resizing within >= 1024 keeps zoom at 1 without redundant setZoomFactor calls.
  const zoomCallsBefore = modal.page.webContents.zoomFactors.length;
  modal.size = [1300, 860];
  modal.own.resize?.();
  modal.size = [1500, 880];
  modal.own.resize?.();
  assert.equal(modal.page.webContents.zoomFactors.length, zoomCallsBefore);

  // Callback error switches toolbar button text to 关闭窗口.
  assert.equal(iamNavigation(modal.page.webContents, 'will-redirect', iamCallbackWithCode), false);
  modal.page.webContents.emit('did-navigate', {}, iamCallbackWithCode, 401);
  await tick();
  assert.match(modal.webContents.probes.at(-1), /关闭窗口/u);
  modal.close();
  await tick();
});

test('the authentication window removes its theme listener when it closes', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  const before = fx.themeListenerCount();
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  assert.equal(fx.themeListenerCount(), before + 1, 'the open window follows the system appearance');
  modal.close();
  await tick();
  assert.equal(fx.themeListenerCount(), before, 'a closed window leaves no listener behind');
});

test('desktop IAM leaves the Host callback failure page visible until dismissal', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  const modal = fx.windows[1];
  assert.equal(iamNavigation(modal.page.webContents, 'will-redirect', iamCallbackWithCode), false);
  modal.page.webContents.emit('did-navigate', {}, iamCallbackWithCode, 401);
  t.mock.timers.tick(300_000);
  await tick();
  assert.equal(modal.destroyed, false, 'the Host page contains the recovery instructions');
  assert.deepEqual(fx.messages, []);
  assert.equal(iam.requests.length, 1);
  modal.close();
  await tick();
  assert.equal(iam.requests.at(-1).url, `${ORIGIN}/api/forge-iam/cancel`);
});

test('desktop IAM explains a Host sign-in failure without echoing its response message', async (t) => {
  const iam = iamFetchFixture({ begin: Promise.resolve(Response.json({
    error: { code: 'IAM_CALLBACK_PORT_UNAVAILABLE', message: 'synthetic local detail' },
  }, { status: 503 })) });
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.equal(fx.windows[1].destroyed, true);
  assert.deepEqual(fx.windows[1].page.webContents.loads, []);
  assert.match(fx.messages.at(-1).message, /登录回调端口被占用/u);
  assert.doesNotMatch(fx.messages.at(-1).message, /synthetic local detail/u);
});

test('desktop IAM refuses reserved URLs from subframes, other initiators, queries, redirects and popups', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  const workspace = fx.windows[0].page.webContents;
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin, { isMainFrame: false }), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin, { initiator: { url: ORIGIN } }), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin, { initiator: null }), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', `${desktopLogin}?extra=1`), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', `${desktopLogin}#after`), true);
  assert.equal(iamNavigation(workspace, 'will-redirect', desktopLogin), true);
  assert.deepEqual(workspace.open({ url: desktopLogin }), { action: 'deny' });
  assert.equal(iamNavigation(workspace, 'will-navigate', iamAuthorizationUrl()), true);
  assert.deepEqual(workspace.open({ url: iamAuthorizationUrl() }), { action: 'deny' });
  assert.equal(iamNavigation(workspace, 'will-navigate', 'https://docs.corp.example/guide'), true);
  assert.equal(iam.requests.length, 0);
  assert.equal(fx.windows.length, 1);
  assert.deepEqual(fx.externals, ['https://docs.corp.example/guide']);
});

test('desktop IAM rejects crossed callbacks, foreign login origins and new windows, then cancels the Host attempt', async (t) => {
  const blockedNavigations = [
    (login) => iamNavigation(login, 'will-redirect', `${iamCallback}?state=wrong&code=synthetic-code`),
    (login) => iamNavigation(login, 'will-redirect', `${iamCallbackWithCode}&state=${iamState}`),
    (login) => iamNavigation(login, 'will-redirect', `${iamCallbackWithCode}#`),
    (login) => iamNavigation(login, 'will-frame-navigate', iamCallbackWithCode, { isMainFrame: false }),
    (login) => iamNavigation(login, 'will-redirect', 'https://unapproved.corp.example/mfa'),
    (login) => login.open({ url: 'https://iam.corp.example/mfa' }).action === 'deny',
  ];
  for (const blocked of blockedNavigations) {
    const iam = iamFetchFixture();
    const fx = world(t, { electron: { iamFetch: iam.fetch } });
    await fx.shell.outcome;
    const workspace = fx.windows[0].page.webContents;
    iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
    await tick();
    const modal = fx.windows[1];
    assert.equal(blocked(modal.page.webContents), true);
    await tick();
    assert.equal(modal.destroyed, true);
    assert.deepEqual(iam.requests.map(({ url }) => url), [`${ORIGIN}/api/forge-iam/sign-in`, `${ORIGIN}/api/forge-iam/cancel`]);
    assert.deepEqual(fx.externals, []);
  }
});

test('desktop IAM cancel stays single-flight until the Host answers, then the next click opens a fresh session', async (t) => {
  const begin = Promise.withResolvers();
  const cancel = Promise.withResolvers();
  const iam = iamFetchFixture({ begin: begin.promise, cancel: cancel.promise });
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  const workspace = fx.windows[0].page.webContents;
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  const modal = fx.windows[1];
  const toolbar = modal.webContents.loads[0];
  assert.match(decodeURIComponent(toolbar), /取消登录/u);
  modal.webContents.emit('did-navigate-in-page', {}, `${toolbar}#cancel`, true);
  assert.equal(modal.destroyed, true, 'the app-level close is immediate');
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  begin.resolve(Response.json({
    view: { loginPresentation: 'desktop' }, authorizationUrl: iamAuthorizationUrl(), attemptExpiresAt: Date.now() + 300_000,
  }));
  await tick();
  assert.deepEqual(iam.requests.map(({ url }) => url), [`${ORIGIN}/api/forge-iam/sign-in`, `${ORIGIN}/api/forge-iam/cancel`]);
  assert.deepEqual(modal.page.webContents.loads, []);
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  assert.equal(fx.windows.length, 2);
  cancel.resolve(Response.json({ view: { state: 'signed-out' } }));
  await tick();
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  assert.equal(fx.windows.length, 3);
  assert.notEqual(fx.sessions[0].partition, fx.sessions[1].partition);
  fx.windows[2].close();
  await tick();
});

test('desktop IAM waits for Host to confirm a failed cancellation before sending another sign-in', async (t) => {
  const iam = iamFetchFixture();
  let cancellations = 0;
  const fx = world(t, {
    electron: { iamFetch(url, init) {
      const response = iam.fetch(url, init);
      if (String(url).endsWith('/cancel') && ++cancellations < 3) return Promise.resolve(new Response(null, { status: 503 }));
      return response;
    } },
  });
  await fx.shell.outcome;
  const workspace = fx.windows[0].page.webContents;
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  fx.windows[1].close();
  await tick();
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.equal(fx.windows[2].destroyed, true);
  assert.deepEqual(iam.requests.map(({ url }) => new URL(url).pathname), [
    '/api/forge-iam/sign-in', '/api/forge-iam/cancel', '/api/forge-iam/cancel',
  ]);
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.deepEqual(fx.windows[3].page.webContents.loads, [iamAuthorizationUrl()]);
  assert.deepEqual(iam.requests.map(({ url }) => new URL(url).pathname), [
    '/api/forge-iam/sign-in', '/api/forge-iam/cancel', '/api/forge-iam/cancel', '/api/forge-iam/cancel', '/api/forge-iam/sign-in',
  ]);
  fx.windows[3].close();
  await tick();
});

test('desktop IAM accepts mock HTTP only by explicit opt-in and refuses arbitrary HTTP, unsafe or non-desktop Host replies', async (t) => {
  const credentialsInUrl = new URL('https://iam.corp.example');
  credentialsInUrl.password = 'synthetic-password';
  for (const [authorizationUrl, presentation, allowMockIam, allowed] of [
    [iamAuthorizationUrl('http://127.0.0.1:5599'), 'desktop', false, false],
    [iamAuthorizationUrl('http://127.0.0.1:5599'), 'desktop', true, true],
    [iamAuthorizationUrl('http://iam.corp.example'), 'desktop', true, false],
    [iamAuthorizationUrl(credentialsInUrl), 'desktop', false, false],
    [iamAuthorizationUrl(), 'browser', false, false],
  ]) {
    const iam = iamFetchFixture({ authorizationUrl, presentation });
    const fx = world(t, { electron: { iamFetch: iam.fetch }, allowMockIam });
    await fx.shell.outcome;
    iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
    await tick();
    const modal = fx.windows[1];
    assert.deepEqual(modal.page.webContents.loads, allowed ? [authorizationUrl] : []);
    assert.equal(modal.destroyed, !allowed);
    assert.deepEqual(fx.externals, []);
    modal.close();
    await tick();
  }
});

test('desktop IAM allows only the configured intranet HTTP origin and logs structured failure stages', async (t) => {
  // 1. The packaged enterprise configuration file pins the allowed HTTP origin for IAM: matching origin loads, other HTTP origins are refused.
  const intranetUrl = iamAuthorizationUrl('http://iam.corp.example');
  const foreignHttpUrl = iamAuthorizationUrl('http://other.corp.example');
  const allowedIam = iamFetchFixture({ authorizationUrl: intranetUrl });
  const allowedFx = world(t, { electron: { iamFetch: allowedIam.fetch }, allowedHttpOrigin: 'http://iam.corp.example' });
  await allowedFx.shell.outcome;
  iamNavigation(allowedFx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.deepEqual(allowedFx.windows[1].page.webContents.loads, [intranetUrl]);
  assert.equal(allowedFx.windows[1].destroyed, false);
  allowedFx.windows[1].close();
  await tick();

  // 2. Non-JSON 502, Host error code, foreign HTTP origin, and page load failure each surface a distinct stage and structured log without hostnames/paths/queries.
  const scenarios = [
    {
      name: 'non-json 502',
      iam: iamFetchFixture({ begin: Promise.resolve(new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } })) }),
      allowedHttpOrigin: 'http://iam.corp.example',
      trigger: () => {},
      expectDialog: /HTTP_502/,
      expectLog: ['阶段：host-sign-in-response', '错误码：HTTP_502', 'HTTP 状态：502'],
    },
    {
      name: 'host error',
      iam: iamFetchFixture({ begin: Promise.resolve(Response.json({ error: { code: 'IAM_DISCOVERY_FAILED' } }, { status: 503 })) }),
      allowedHttpOrigin: 'http://iam.corp.example',
      trigger: () => {},
      expectDialog: /Discovery 失败/,
      expectLog: ['阶段：host-sign-in-response', '错误码：IAM_DISCOVERY_FAILED', 'HTTP 状态：503'],
    },
    {
      name: 'foreign http origin rejected',
      iam: iamFetchFixture({ authorizationUrl: foreignHttpUrl }),
      allowedHttpOrigin: 'http://iam.corp.example',
      trigger: () => {},
      expectDialog: /AUTHORIZATION_INSECURE_HTTP/,
      expectLog: ['阶段：target-validation', '错误码：AUTHORIZATION_INSECURE_HTTP'],
    },
    {
      name: 'page load failure',
      iam: iamFetchFixture(),
      trigger: (modal) => modal.page.webContents.emit('did-fail-load', {}, -202, 'ERR_CERT_AUTHORITY_INVALID', 'https://iam.corp.example/oidc/auth?state=secret-state', true),
      expectInWindowError: /NET_-202/,
      expectLog: ['阶段：page-load', '错误码：NET_-202'],
    },
  ];

  for (const scenario of scenarios) {
    const diagnosticLog = join(temp(t), 'logs', 'first-run.log');
    const fx = world(t, { electron: { iamFetch: scenario.iam.fetch }, diagnosticLog, allowedHttpOrigin: scenario.allowedHttpOrigin });
    await fx.shell.outcome;
    iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
    await tick();
    scenario.trigger(fx.windows[1]);
    await tick();
    if (scenario.expectInWindowError) {
      assert.equal(fx.messages.length, 0, `${scenario.name}: keeps failure in-window without modal dialog`);
      assert.equal(fx.windows[1].destroyed, false, `${scenario.name}: window remains open for retry`);
      assert.match(fx.windows[1].webContents.probes.at(-1), scenario.expectInWindowError, `${scenario.name}: error panel message`);
    } else {
      const lastDialog = fx.messages.at(-1);
      assert.match(lastDialog.message, scenario.expectDialog, `${scenario.name}: dialog message`);
    }
    const log = readFileSync(diagnosticLog, 'utf8');
    for (const line of scenario.expectLog) {
      assert.equal(log.includes(line), true, `${scenario.name}: log contains ${line}`);
    }
    assert.match(log, /耗时：\d+ms/u, `${scenario.name}: log contains duration`);
    assert.equal(log.includes('iam.corp.example'), false, `${scenario.name}: hostname is never logged`);
    assert.equal(log.includes('/oidc/auth'), false, `${scenario.name}: path is never logged`);
    assert.equal(log.includes('secret-state'), false, `${scenario.name}: query parameters are never logged`);
  }
});

test('an enterprise sign-in is logged by how it ended and by a verified target origin', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  fx.windows[1].page.webContents.emit('did-navigate', {}, iamCallbackWithCode, 200);
  await tick();
  assert.deepEqual(toldOf(fx, 'iam.login'), [
    'info iam.login {"event":"open"}',
    'info iam.login {"event":"target-ready","origin":"https://iam.corp.example"}',
    'info iam.login {"event":"finish","reason":"success"}',
  ]);

  // A Host that refuses the sign-in with its own code is told by that code, and by nothing it said.
  const refused = iamFetchFixture({ begin: Promise.resolve(Response.json({
    error: { code: 'IAM_CALLBACK_PORT_UNAVAILABLE', message: 'synthetic local detail' },
  }, { status: 503 })) });
  const other = world(t, { electron: { iamFetch: refused.fetch } });
  await other.shell.outcome;
  iamNavigation(other.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.deepEqual(toldOf(other, 'iam.login'), [
    'info iam.login {"event":"open"}',
    'info iam.login {"event":"host-error","code":"IAM_CALLBACK_PORT_UNAVAILABLE"}',
    'info iam.login {"event":"finish","reason":"failed"}',
  ]);
  // Dismissed by the user: the same two lines, with that reason.
  const again = world(t, { electron: { iamFetch: iam.fetch } });
  await again.shell.outcome;
  iamNavigation(again.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  again.windows[1].close();
  await tick();
  assert.deepEqual(toldOf(again, 'iam.login'), [
    'info iam.login {"event":"open"}',
    'info iam.login {"event":"target-ready","origin":"https://iam.corp.example"}',
    'info iam.login {"event":"finish","reason":"cancelled"}',
  ]);
  for (const world_ of [fx, other, again]) {
    const text = JSON.stringify(world_.entries);
    assert.equal(text.includes(`${'https://iam.corp.example'}/authorize`), false, 'the authorization address is not told');
    assert.equal(text.includes('client_id'), false, 'nor its query');
    assert.equal(text.includes(iamState), false, 'nor the state of the attempt');
    assert.equal(text.includes('synthetic local detail'), false, 'nor what the Host said');
  }
});

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const urlOf = (name) => pathToFileURL(join(SRC, name)).href;
let heldCopies = 0;

/**
 * A copy of the sign-in module that the shell is made to load in place of the
 * real one. Whole, it holds its own loading until `release` is called, so that
 * an ask made before the module is there can be seen and let go; broken, it
 * cannot be loaded at all, until `mend` is called.
 */
function heldSignIn(t, { broken = false } = {}) {
  const gate = `__heluoReleaseSignIn${++heldCopies}`;
  const directory = temp(t);
  const held = pathToFileURL(join(directory, 'iam-login.mjs')).href;
  const unloadable = pathToFileURL(join(directory, 'iam-login-unloadable.mjs')).href;
  writeFileSync(join(directory, 'iam-login.mjs'), `await new Promise((release) => { globalThis.${gate} = release; });\n${readFileSync(join(SRC, 'iam-login.mjs'), 'utf8')}`);
  writeFileSync(join(directory, 'iam-login-unloadable.mjs'), 'export const broken = ;\n');
  let failing = broken;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      // The sign-in as the shell asks for it is the copy; what the copy asks of its neighbours is the real thing.
      if (specifier === './iam-login.mjs' && context.parentURL === urlOf('shell.mjs')) return { url: failing ? unloadable : held, shortCircuit: true };
      if ([held, unloadable].includes(context.parentURL) && specifier.startsWith('.')) return { url: urlOf(specifier), shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  return { release: () => globalThis[gate]?.(), mend: () => { failing = false; } };
}

test('the sign-in is loaded when it is first asked for: two asks while it loads open one window', async (t) => {
  const held = heldSignIn(t);
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  const workspace = fx.windows[0].page.webContents;
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true);
  assert.equal(iamNavigation(workspace, 'will-frame-navigate', desktopLogin), true, 'a second ask is intercepted while the first is on its way');
  await tick();
  assert.equal(fx.windows.length, 1, 'no window before the module is there');
  assert.deepEqual(iam.requests, []);
  held.release();
  await tick();
  await tick();
  assert.equal(fx.windows.length, 2, 'one window for the two asks');
  assert.equal(toldOf(fx, 'iam.login').filter((line) => line.includes('"event":"open"')).length, 1);
  assert.equal(iam.requests.length, 1, 'and one request to the Host');
});

test('an ask for the sign-in cancelled while its module is still loading opens nothing', async (t) => {
  const held = heldSignIn(t);
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  // The window is closed before the module is there.
  fx.windows[0].close();
  held.release();
  await tick();
  await tick();
  await tick();
  assert.equal(fx.windows.length, 1);
  assert.deepEqual(iam.requests, [], 'the Host was not asked to sign anybody in');
  assert.deepEqual(toldOf(fx, 'iam.login'), []);
});

test('a sign-in module that cannot be loaded is told by one line and opens nothing', async (t) => {
  heldSignIn(t, { broken: true });
  const fx = world(t, { electron: { iamFetch: iamFetchFixture().fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();
  await tick();
  assert.equal(fx.windows.length, 1);
  assert.equal(toldOf(fx, 'iam.login-load-failed').length, 1);
  assert.equal(fx.windows[0].destroyed, false, 'the workspace is left as it is');
});

test('a sign-in module that could not be loaded is loaded again by the next ask', async (t) => {
  const held = heldSignIn(t, { broken: true });
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  assert.equal((await fx.shell.outcome).started, true);
  const workspace = fx.windows[0].page.webContents;
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  await tick();
  assert.equal(fx.windows.length, 1);
  assert.equal(toldOf(fx, 'iam.login-load-failed').length, 1);
  // The module can be had now; it is the next ask that loads it.
  held.mend();
  iamNavigation(workspace, 'will-frame-navigate', desktopLogin);
  await tick();
  assert.equal(fx.windows.length, 1, 'the window still waits for the module');
  held.release();
  await tick();
  await tick();
  assert.equal(fx.windows.length, 2, 'and opens once the module is there');
  assert.equal(iam.requests.length, 1);
  assert.equal(toldOf(fx, 'iam.login-load-failed').length, 1, 'and nothing more was failed');
});

test('auth window uses frameless single-bar chrome on macOS and Windows and native frame on Linux', async (t) => {
  for (const [platform, expectChrome] of [
    ['darwin', (opts) => {
      assert.equal(opts.titleBarStyle, 'hidden');
      assert.deepEqual(opts.trafficLightPosition, { x: 14, y: 16 });
    }],
    ['win32', (opts) => {
      assert.equal(opts.titleBarStyle, 'hidden');
      assert.equal(opts.titleBarOverlay?.height, 48);
    }],
    ['linux', (opts) => {
      assert.equal(opts.titleBarStyle, undefined);
      assert.equal(opts.titleBarOverlay, undefined);
    }],
  ]) {
    await t.test(platform, async (t) => {
      const iam = iamFetchFixture();
      const fx = world(t, { electron: { iamFetch: iam.fetch, platform } });
      await fx.shell.outcome;
      iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
      await tick();
      expectChrome(fx.windows[1].options);
    });
  }
});

test('toolbar unifies enterprise intranet HTTP and HTTPS trust signals without technical jargon', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const html = decodeURIComponent(fx.windows[1].webContents.loads[0].split(',', 2)[1]);
  assert.doesNotMatch(html, /未加密/u, 'intranet HTTP is not labeled as unencrypted');
  assert.doesNotMatch(html, /本机回调/u, 'technical callback jargon is removed');
  assert.match(html, /正在连接企业认证/u);
  assert.match(html, /取消登录 \(Esc\)/u);
  assert.match(html, /body:not\(\[data-state="https"\]\):not\(\[data-state="http"\]\) \.lock-icon/u, 'pinned intranet HTTP shares the lock icon with HTTPS');
});

test('toolbar tracks page loading lifecycle and supports in-window reload and error retry', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  const toolbarUrl = modal.webContents.loads[0];
  const page = modal.page.webContents;

  // Loading lifecycle updates data-loading independently of data-state.
  page.emit('did-stop-loading');
  await tick();
  assert.match(modal.webContents.probes.at(-1), /dataset\.loading = "false"/u);
  page.emit('did-start-loading');
  await tick();
  assert.match(modal.webContents.probes.at(-1), /dataset\.loading = "true"/u);

  // Toolbar reload action triggers contents.reload().
  modal.webContents.emit('did-navigate-in-page', {}, `${toolbarUrl}#reload`, true);
  await tick();
  assert.equal(page.reloads, 1);

  // A main-frame load failure hides the view and shows an in-window retryable error card.
  page.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', iamAuthorizationUrl(), true);
  await tick();
  assert.equal(modal.destroyed, false);
  assert.equal(fx.messages.length, 0);
  assert.equal(modal.page.bounds.height, 0);
  assert.match(modal.webContents.probes.at(-1), /dataset\.state = "error"/u);
  assert.match(modal.webContents.probes.at(-1), /NET_-105/u);

  // Clicking retry restores the view and reloads the validated authorization URL in place.
  modal.webContents.emit('did-navigate-in-page', {}, `${toolbarUrl}#retry`, true);
  await tick();
  assert.ok(modal.page.bounds.height > 0);
  assert.equal(page.loads.length, 2);
  assert.equal(page.loads[1], iamAuthorizationUrl());
  assert.match(modal.webContents.probes.at(-1), /dataset\.loading = "true"/u);
});

test('successful callback shows a brief confirmation transition and focuses the main window', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch }, iamSuccessDelayMs: 20 });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const [owner, modal] = fx.windows;
  const focusBefore = owner.focuses ?? 0;
  modal.page.webContents.emit('did-navigate', {}, iamCallbackWithCode, 200);
  await tick();
  assert.match(modal.webContents.probes.at(-1), /登录成功，正在进入小原 Work/u);
  assert.match(modal.webContents.probes.at(-1), /dataset\.state = "success"/u);
  assert.equal(modal.destroyed, false, 'brief transition stays visible during delay');

  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(modal.destroyed, true);
  assert.ok((owner.focuses ?? 0) >= focusBefore, 'returns focus to owner window');
});

test('frameless auth window applies elevated surface, hairline border, and focus/maximize state sync', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch, platform: 'win32' } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  const html = decodeURIComponent(modal.webContents.loads[0].split(',', 2)[1]);
  assert.match(html, /--toolbar-bg: #111827;/u, 'dark toolbar steps one elevation level above main window');
  assert.match(html, /--frame-border: rgba\(255, 255, 255, 0\.16\);/u, 'dark mode uses crisp translucent rim');
  assert.match(html, /box-shadow: inset 0 1px 0 var\(--top-highlight\);/u, 'toolbar includes subtle top inner bevel');
  assert.match(html, /@media \(forced-colors: active\)/u, 'high contrast mode falls back to ActiveBorder');

  // Restored Windows frameless window insets the WebContentsView by 1px so the 4-sided border stays visible.
  assert.deepEqual(modal.page.bounds, { x: 1, y: 48, width: 1178, height: 791 });

  // Focus/blur toggles data-focused for active/inactive border and toolbar dimming.
  modal.own.blur?.();
  await tick();
  assert.match(modal.webContents.probes.at(-1), /dataset\.focused = "false"/u);
  modal.own.focus?.();
  await tick();
  assert.match(modal.webContents.probes.at(-1), /dataset\.focused = "true"/u);

  // Maximizing collapses the 1px inset to 0 and marks data-maximized="true".
  modal.maximized = true;
  modal.own.maximize?.();
  await tick();
  assert.match(modal.webContents.probes.at(-1), /dataset\.maximized = "true"/u);
  assert.deepEqual(modal.page.bounds, { x: 0, y: 48, width: 1180, height: 792 });

  modal.maximized = false;
  modal.own.unmaximize?.();
  await tick();
  assert.match(modal.webContents.probes.at(-1), /dataset\.maximized = "false"/u);
  assert.deepEqual(modal.page.bounds, { x: 1, y: 48, width: 1178, height: 791 });
});

test('macOS frameless auth window keeps zero WebContentsView inset to preserve native rounded corners', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch, platform: 'darwin' } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  assert.deepEqual(fx.windows[1].page.bounds, { x: 0, y: 48, width: 1180, height: 792 });
});

test('auth toolbar conforms to CORP-DSH-DESIGN-036 tokens, metrics, icon stroke, and progressive disclosure', async (t) => {
  const iam = iamFetchFixture();
  const fx = world(t, { electron: { iamFetch: iam.fetch } });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const html = decodeURIComponent(fx.windows[1].webContents.loads[0].split(',', 2)[1]);
  // §2.1 dual-mode brand baseline tokens and prefers-color-scheme branch
  assert.match(html, /--bg: #F4F8FC;/u);
  assert.match(html, /--bg: #090E1A;/u);
  assert.match(html, /--surface: #111827;/u);
  assert.match(html, /--ink: #0E2A52;/u);
  assert.match(html, /--ink: #F1F5F9;/u);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/u);
  // §3.2 button heights (26px compact, 32px standard), 1x DPI hairline fallback, and radii
  assert.match(html, /height: 26px;/u);
  assert.match(html, /height: 32px;/u);
  assert.match(html, /@media \(max-resolution: 1\.5dppx\)/u);
  // §4.2 SVG stroke width in [1.5, 1.9]
  assert.doesNotMatch(html, /stroke-width="1\.4"/u);
  assert.match(html, /stroke-width="1\.6"/u);
  // §5.1 / §5.2 skeleton breathing (1200ms), progressive disclosure details, and no forbidden technical jargon
  assert.match(html, /skelBreath 1200ms/u);
  assert.match(html, /<details class="error-details" id="error-details" hidden>/u);
  assert.doesNotMatch(html, /OIDC|Refresh Token|ENTERPRISE_STATIC_KEY|persistentToken/u);
  // §6 accessibility & motion reduction
  assert.match(html, /role="alert"/u);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)/u);
});

test('second-audit UX refinements: skeleton visibility, success card handoff, single error CTA, and reload shortcuts', async (t) => {
  // 1. Preparing state collapses WebContentsView so the skeleton card is never occluded before target-ready.
  const iam = iamFetchFixture();
  let releaseSignIn;
  const pendingSignIn = new Promise((resolve) => { releaseSignIn = resolve; });
  const fx = world(t, {
    electron: {
      platform: 'darwin',
      iamFetch: async (url, init) => {
        if (url.endsWith('/api/forge-iam/sign-in')) await pendingSignIn;
        return iam.fetch(url, init);
      },
    },
    iamSuccessDelayMs: 25,
  });
  await fx.shell.outcome;
  iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin);
  await tick();

  const modal = fx.windows[1];
  const html = decodeURIComponent(modal.webContents.loads[0].split(',', 2)[1]);
  assert.equal(modal.page.bounds.height, 0, 'WebContentsView stays hidden during preparing so skeleton card is visible');
  assert.doesNotMatch(html, /id="retry"/u, 'toolbar omits duplicate primary retry CTA');
  assert.match(html, /class="success-panel"/u, 'includes centered success confirmation panel');
  assert.match(html, /class="status-badge badge-danger"/u, 'error card includes visual status icon badge');
  assert.match(html, /class="details-chevron"/u, 'progressive disclosure summary includes chevron indicator');
  assert.match(html, /body\[data-loading="true"\] \.btn-reload svg \{ animation: spin/u, 'reload icon spins while loading');

  // Release sign-in handshake -> view reveals.
  releaseSignIn();
  await tick();
  assert.ok(modal.page.bounds.height > 0, 'WebContentsView reveals once authorization target is ready');

  // 2. Cmd+R reloads active auth page on macOS; F5 also reloads.
  const page = modal.page.webContents;
  const prevent = () => {};
  page.emit('before-input-event', { preventDefault: prevent }, { type: 'keyDown', key: 'r', meta: true, control: false, alt: false, shift: false });
  page.emit('before-input-event', { preventDefault: prevent }, { type: 'keyDown', key: 'F5', meta: false, control: false, alt: false, shift: false });
  assert.equal(page.reloads, 2);

  // 3. Error state auto-focuses #error-retry and supports Cmd+R to retry in place.
  page.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', iamAuthorizationUrl(), true);
  await tick();
  assert.match(modal.webContents.probes.at(-1), /getElementById\('error-retry'\)\?\.focus/u);
  modal.webContents.emit('before-input-event', { preventDefault: prevent }, { type: 'keyDown', key: 'r', meta: true, control: false, alt: false, shift: false });
  await tick();
  assert.ok(modal.page.bounds.height > 0, 'Cmd+R retries and restores WebContentsView from error state');
  assert.equal(page.loads.length, 2);

  // 4. Success callback hides raw callback page so centered success card takes over during transition.
  page.emit('did-navigate', {}, iamCallbackWithCode, 200);
  await tick();
  assert.equal(modal.page.bounds.height, 0, 'WebContentsView hides during success confirmation transition');
  assert.match(modal.webContents.probes.at(-1), /dataset\.state = "success"/u);
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(modal.destroyed, true);
});
