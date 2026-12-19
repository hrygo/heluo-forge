import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import {
  createDesktopCoremailLogin,
  extractSidFromUrl,
  partitionForAccount,
  selectCoremailAuthPayload,
} from '../src/coremail-login.mjs';

function makeElectronMock({ probeScriptHandler, cookies = [] } = {}) {
  const sessions = new Map();
  const windows = [];

  const sessionApi = {
    fromPartition(name) {
      if (!sessions.has(name)) {
        const s = new EventEmitter();
        s.name = name;
        s.setPermissionRequestHandler = () => {};
        s.setPermissionCheckHandler = () => {};
        s.setDevicePermissionHandler = () => {};
        s.webRequest = { onBeforeRequest: () => {} };
        s.cookies = { get: async () => cookies };
        sessions.set(name, s);
      }
      return sessions.get(name);
    },
  };

  class MockWebContents extends EventEmitter {
    constructor() {
      super();
      this._destroyed = false;
      this._url = '';
      this.debugger = Object.assign(new EventEmitter(), {
        _attached: false,
        commands: [],
        isAttached() { return this._attached; },
        attach() { this._attached = true; },
        detach() { this._attached = false; },
        async sendCommand(method, params) {
          this.commands.push({ method, params });
        },
      });
    }
    setWindowOpenHandler() {}
    isDestroyed() { return this._destroyed; }
    getURL() { return this._url; }
    async loadURL(url) {
      this._url = url;
      this.emit('did-finish-load');
    }
    async executeJavaScript(script) {
      if (typeof probeScriptHandler === 'function') {
        return probeScriptHandler(script, this);
      }
      return null;
    }
  }

  class MockBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this._destroyed = false;
      this._focused = false;
      this.bounds = null;
      this.webContents = new MockWebContents();
      this.contentView = {
        children: [],
        addChildView: (view) => { this.contentView.children.push(view); },
      };
      windows.push(this);
    }
    isDestroyed() { return this._destroyed; }
    getContentSize() { return [this.opts.width, this.opts.height]; }
    isMinimized() { return false; }
    restore() {}
    focus() { this._focused = true; }
    destroy() {
      if (this._destroyed) return;
      this._destroyed = true;
      this.webContents._destroyed = true;
    }
  }

  class MockWebContentsView {
    constructor(opts) {
      this.opts = opts;
      this.webContents = new MockWebContents();
    }
    setBounds(b) { this.bounds = b; }
  }

  return {
    electron: {
      BrowserWindow: MockBrowserWindow,
      WebContentsView: MockWebContentsView,
      session: sessionApi,
      nativeTheme: { shouldUseDarkColors: false },
    },
    sessions,
    windows,
  };
}

test('partitionForAccount isolates persisted vs in-memory partitions', () => {
  assert.equal(
    partitionForAccount({ accountHash: 'AbCdEf1234', sessionKeyPresent: true }),
    'persist:coremail-auth-abcdef1234',
  );
  assert.equal(
    partitionForAccount({ accountHash: 'AbCdEf1234', sessionKeyPresent: false }),
    'coremail-auth-mem-abcdef1234',
  );
});

const TEST_DOMAIN = 'corp.example';
const ALICE_EMAIL = ['alice', TEST_DOMAIN].join('@');
const OTHER_EMAIL = ['other', TEST_DOMAIN].join('@');
const ALICE_MIXED = ['Alice', TEST_DOMAIN].join('@');

test('extractSidFromUrl and selectCoremailAuthPayload handle dynamic Coremail.auth.* keys', () => {
  assert.equal(extractSidFromUrl('https://mail.corp.example/coremail/XT5/index.jsp?sid=BAx123#inbox'), 'BAx123');
  assert.equal(extractSidFromUrl('https://mail.corp.example/coremail/'), '');

  const entries = [
    { key: `Coremail.auth.${OTHER_EMAIL}`, value: JSON.stringify({ token: 'other' }) },
    { key: `Coremail.auth.${ALICE_EMAIL}`, value: JSON.stringify({ token: 'alice-tok' }) },
  ];
  const matched = selectCoremailAuthPayload(entries, ALICE_MIXED);
  assert.deepEqual(matched, {
    auth: { token: 'alice-tok' },
    extractedAccount: ALICE_EMAIL,
  });
});

test('silent mode sets backgroundThrottling: false and intercepts CDP JS dialog with AUTH_INTERACTIVE_REQUIRED', async () => {
  const { electron, windows } = makeElectronMock({
    probeScriptHandler: () => ({
      href: 'https://mail.corp.example/coremail/index.jsp',
      smsVisible: false,
      mailReady: false,
      loginFormVisible: false,
      authEntries: [],
    }),
  });

  const login = createDesktopCoremailLogin(electron, { probeIntervalMs: 500, silentTimeoutMs: 5_000 });
  const promise = login.runSilent({
    coremailUrl: 'https://mail.corp.example/coremail/index.jsp',
    accountHash: '11223344aabb',
    accountHint: ALICE_EMAIL,
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(windows.length, 1);
  assert.equal(windows[0].opts.show, false);
  assert.equal(windows[0].opts.webPreferences.backgroundThrottling, false);

  const viewWc = windows[0].contentView.children[0].webContents;
  assert.equal(viewWc.debugger.isAttached(), true);
  viewWc.debugger.emit('message', {}, 'Page.javascriptDialogOpening');

  const outcome = await promise;
  assert.deepEqual(outcome, { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' });
  assert.equal(viewWc.debugger.isAttached(), false);
  assert.equal(windows[0].isDestroyed(), true);
});

test('silent mode succeeds only when sid, mailReady, and !smsVisible all hold, and coalesces Single-Flight requests', async () => {
  let probeCalls = 0;
  const { electron, windows } = makeElectronMock({
    cookies: [{ name: 'Coremail.sid', value: 'SID999' }, { name: 'Coremail', value: 'C123' }],
    probeScriptHandler: () => {
      probeCalls += 1;
      return {
        href: 'https://mail.corp.example/coremail/XT5/index.jsp?sid=SID999',
        smsVisible: false,
        mailReady: true,
        loginFormVisible: false,
        authEntries: [
          { key: `Coremail.auth.${ALICE_EMAIL}`, value: JSON.stringify({ user: 'alice', ok: true }) },
        ],
      };
    },
  });

  const login = createDesktopCoremailLogin(electron, { probeIntervalMs: 20, silentTimeoutMs: 5_000 });
  const p1 = login.runSilent({
    coremailUrl: 'https://mail.corp.example/coremail/',
    accountHash: 'deadbeef1234',
    accountHint: ALICE_EMAIL,
  });
  const p2 = login.runSilent({
    coremailUrl: 'https://mail.corp.example/coremail/',
    accountHash: 'deadbeef1234',
    accountHint: ALICE_EMAIL,
  });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(windows.length, 1);
  assert.equal(r1, r2);
  assert.equal(r1.ok, true);
  assert.equal(r1.sid, 'SID999');
  assert.equal(r1.cookieString, 'Coremail.sid=SID999; Coremail=C123');
  assert.deepEqual(r1.auth, { user: 'alice', ok: true });
  assert.equal(r1.extractedAccount, ALICE_EMAIL);
  assert.ok(probeCalls >= 1);
});

test('silent mode rejects when 2FA (.sms-verify-wrap) is visible even if URL has sid=', async () => {
  const { electron } = makeElectronMock({
    probeScriptHandler: () => ({
      href: 'https://mail.corp.example/coremail/XT5/index.jsp?sid=TEMP_SID',
      smsVisible: true,
      mailReady: false,
      loginFormVisible: false,
      authEntries: [],
    }),
  });

  const login = createDesktopCoremailLogin(electron, { probeIntervalMs: 20, silentTimeoutMs: 5_000 });
  const outcome = await login.runSilent({
    coremailUrl: 'https://mail.corp.example/coremail/',
    accountHash: 'deadbeef5678',
  });
  assert.deepEqual(outcome, { ok: false, code: 'AUTH_INTERACTIVE_REQUIRED' });
});

test('silent mode times out cleanly with AUTH_TIMEOUT', async () => {
  const { electron, windows } = makeElectronMock({
    probeScriptHandler: () => ({
      href: 'https://mail.corp.example/coremail/',
      smsVisible: false,
      mailReady: false,
      loginFormVisible: false,
      authEntries: [],
    }),
  });

  const login = createDesktopCoremailLogin(electron, { probeIntervalMs: 50, silentTimeoutMs: 40 });
  const outcome = await login.runSilent({
    coremailUrl: 'https://mail.corp.example/coremail/',
    accountHash: 'timeout1234',
  });
  assert.deepEqual(outcome, { ok: false, code: 'AUTH_TIMEOUT' });
  assert.equal(windows[0].isDestroyed(), true);
});

test("interactive supersedes silent on same account partition, blocks concurrent silent while interactive is active, resizes view, and allows about:blank subframes", async () => {
  const { electron, windows } = makeElectronMock({
    probeScriptHandler: () => ({
      href: "https://mail.corp.example/coremail/index.jsp",
      smsVisible: false,
      mailReady: false,
      loginFormVisible: false,
      authEntries: [],
    }),
  });
  const login = createDesktopCoremailLogin(electron, { probeIntervalMs: 500, silentTimeoutMs: 5_000 });
  const pSilent = login.runSilent({
    coremailUrl: "https://mail.corp.example/coremail/",
    accountHash: "aabbccdd1122",
  });
  const pInteractive = login.runInteractive({
    coremailUrl: "https://mail.corp.example/coremail/",
    accountHash: "aabbccdd1122",
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(windows.length, 2);
  // Silent attempt was superseded immediately so both never run concurrently on the same partition.
  assert.equal(windows[0].isDestroyed(), true);
  assert.equal(windows[1].isDestroyed(), false);
  const rSilentSuperseded = await pSilent;
  assert.deepEqual(rSilentSuperseded, { ok: false, code: "AUTH_CANCELLED" });

  // A silent request arriving while interactive is in-flight is rejected without opening a concurrent window.
  const rSilentDuringInteractive = await login.runSilent({
    coremailUrl: "https://mail.corp.example/coremail/",
    accountHash: "aabbccdd1122",
  });
  assert.deepEqual(rSilentDuringInteractive, { ok: false, code: "AUTH_INTERACTIVE_IN_PROGRESS" });
  assert.equal(windows.length, 2);

  const view = windows[1].contentView.children[0];
  assert.deepEqual(view.bounds, { x: 0, y: 52, width: 1024, height: 668 });
  windows[1].opts.width = 640;
  windows[1].opts.height = 720;
  windows[1].emit("resize");
  assert.deepEqual(view.bounds, { x: 0, y: 52, width: 640, height: 668 });

  let prevented = false;
  view.webContents.emit("will-frame-navigate", { isMainFrame: false, url: "about:blank", preventDefault: () => { prevented = true; } }, "about:blank");
  assert.equal(prevented, false);
  view.webContents.emit("will-frame-navigate", { isMainFrame: false, url: "https://evil.example/", preventDefault: () => { prevented = true; } }, "https://evil.example/");
  assert.equal(prevented, true);

  login.cancelAll();
  const rInteractive = await pInteractive;
  assert.equal(rInteractive.code, "AUTH_CANCELLED");
});

test('interactive mode renders IAM-style toolbar cancel, prefills accountHint, and checks 2FA device trust', async () => {
  const executedScripts = [];
  let probeStep = 0;
  const { electron, windows } = makeElectronMock({
    probeScriptHandler: (script) => {
      executedScripts.push(script);
      if (script.includes('document.getElementById(\'label\')')) return true;
      if (script.includes('dispatchEvent') || script.includes('j-authorize-device')) return undefined;
      probeStep += 1;
      if (probeStep === 1) {
        return {
          href: 'https://mail.corp.example/coremail/',
          smsVisible: false,
          mailReady: false,
          loginFormVisible: true,
          authEntries: [],
        };
      }
      return {
        href: 'https://mail.corp.example/coremail/#verify',
        smsVisible: true,
        mailReady: false,
        loginFormVisible: false,
        authEntries: [],
      };
    },
  });

  const login = createDesktopCoremailLogin(electron, { probeIntervalMs: 15, silentTimeoutMs: 5_000 });
  const pending = login.runInteractive({
    coremailUrl: 'https://mail.corp.example/coremail/',
    accountHash: 'toolbar1234',
    accountHint: ALICE_EMAIL,
  });

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(windows.length, 1);
  assert.equal(windows[0].opts.title, '企业邮箱登录');
  assert.ok(executedScripts.some((s) => s.includes('企业邮箱登录') && s.includes('取消登录')));
  assert.ok(executedScripts.some((s) => s.includes(JSON.stringify(ALICE_EMAIL)) && s.includes('#fakePassword')));
  assert.ok(executedScripts.some((s) => s.includes('j-authorize-device')));

  const { TOOLBAR_URL } = await import('../src/auth-frame.mjs');
  windows[0].webContents.emit('did-navigate-in-page', {}, `${TOOLBAR_URL}#cancel`, true);
  const outcome = await pending;
  assert.deepEqual(outcome, { ok: false, code: 'AUTH_CANCELLED' });
  assert.equal(windows[0].isDestroyed(), true);
});
