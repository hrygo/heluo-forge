import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { COREMAIL_AUTH_CODES } from '../src/coremail-channel.mjs';
import {
  buildPrefillLockScript,
  createDesktopCoremailLogin,
  evaluateCoremailCompletion,
  partitionNameForAccount,
} from '../src/coremail-login.mjs';

const HASH = 'abcdef0123456789';
const ORIGIN = 'https://mail.corp.example';

function makeFakeElectron({
  platform = 'darwin',
  encryptionAvailable = true,
  domScriptResult = () => ({ hasTwoFactor: false, hasInbox: true, hasLoginForm: false }),
  urlAfterLoad = `${ORIGIN}/XT5/index.jsp?sid=sid123`,
  cookies = [{ name: 'Coremail.sid', value: 'sid123' }],
  triggerDialog = false,
  triggerCert = false,
  triggerRedirect = null,
} = {}) {
  const partitions = new Map();
  const createdWindows = [];

  function makePartition(name) {
    let p = partitions.get(name);
    if (!p) {
      let beforeRequest = null;
      let cleared = 0;
      p = Object.assign(new EventEmitter(), {
        name,
        cleared: 0,
        beforeRequest: null,
        webRequest: {
          onBeforeRequest(fn) { p.beforeRequest = fn; },
        },
        cookies: {
          async get() { return cookies; },
        },
        async clearStorageData() { p.cleared += 1; },
      });
      partitions.set(name, p);
    }
    return p;
  }

  function makeWebContents() {
    let currentUrl = 'about:blank';
    let windowOpenHandler = null;
    const executed = [];
    let cdpDetached = false;
    const dbg = Object.assign(new EventEmitter(), {
      detached: false,
      attach() {},
      detach() { dbg.detached = true; },
      async sendCommand() {},
    });
    const wc = Object.assign(new EventEmitter(), {
      debugger: dbg,
      executed,
      getURL: () => currentUrl,
      setWindowOpenHandler(fn) { windowOpenHandler = fn; },
      getWindowOpenHandler() { return windowOpenHandler; },
      async loadURL(url) {
        currentUrl = url;
        if (triggerRedirect) {
          const ev = { prevented: false, preventDefault() { this.prevented = true; } };
          wc.emit('will-redirect', ev, triggerRedirect);
          return;
        }
        currentUrl = urlAfterLoad;
        wc.emit('did-finish-load');
        if (triggerDialog) {
          dbg.emit('message', {}, 'Page.javascriptDialogOpening');
        }
        if (triggerCert) {
          const ev = { preventDefault() {} };
          wc.emit('select-client-certificate', ev);
        }
      },
      async executeJavaScript(script) {
        executed.push(script);
        if (script.includes('hasTwoFactor')) {
          return domScriptResult();
        }
        return true;
      },
      setBounds() {},
    });
    return wc;
  }

  class FakeWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.destroyed = false;
      this.webContents = makeWebContents();
      this.children = [];
      this.contentView = { addChildView: (v) => this.children.push(v) };
      createdWindows.push(this);
    }
    getContentBounds() { return { width: 1080, height: 760 }; }
    getContentSize() { return [1080, 760]; }
    show() {}
    isDestroyed() { return this.destroyed; }
    destroy() {
      this.destroyed = true;
      this.emit('closed');
    }
  }

  class FakeView {
    constructor(opts) {
      this.opts = opts;
      this.webContents = makeWebContents();
    }
    setBounds() {}
  }

  return {
    electron: {
      BrowserWindow: FakeWindow,
      WebContentsView: FakeView,
      safeStorage: { isEncryptionAvailable: () => encryptionAvailable },
      nativeTheme: { shouldUseDarkColors: false },
      session: { fromPartition: makePartition },
    },
    partitions,
    createdWindows,
    platform,
  };
}

test('partitionNameForAccount uses persist partition unless Linux safeStorage is unavailable', () => {
  assert.equal(
    partitionNameForAccount({ safeStorage: { isEncryptionAvailable: () => true } }, HASH, 'darwin'),
    `persist:coremail-auth-${HASH}`,
  );
  assert.equal(
    partitionNameForAccount({ safeStorage: { isEncryptionAvailable: () => false } }, HASH, 'linux'),
    `coremail-auth-mem-${HASH}`,
  );
});

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

test('buildPrefillLockScript locks #uid, checks device trust, focuses password, and never reads password values', () => {
  const script = buildPrefillLockScript(addr('Alice', 'Corp.Example'));
  assert.ok(script.includes('window.top !== window.self'));
  assert.ok(script.includes(addr('alice')));
  assert.ok(script.includes("setAttribute('readonly', 'readonly')"));
  assert.ok(script.includes('j-authorize-device'));
  assert.ok(script.includes('#fakePassword'));
  assert.ok(!script.includes('.value = ') || !script.includes('pwd.value'));
  assert.ok(!script.includes('pwd.value'));
  assert.ok(!script.includes('fetch('));
});

test('evaluateCoremailCompletion rejects 2FA pages carrying sid= and requires all 4 conditions', () => {
  // 2FA page with sid= MUST NOT be treated as authenticated (M0-A4).
  assert.equal(
    evaluateCoremailCompletion({
      url: `${ORIGIN}/XT5/index.jsp?sid=sid123`,
      allowedOrigin: ORIGIN,
      domState: { hasTwoFactor: true, hasInbox: true, hasLoginForm: false },
    }).status,
    'two_factor',
  );
  // Origin mismatch rejected.
  assert.equal(
    evaluateCoremailCompletion({
      url: 'https://evil.example/XT5/index.jsp?sid=sid123',
      allowedOrigin: ORIGIN,
      domState: { hasTwoFactor: false, hasInbox: true, hasLoginForm: false },
    }).status,
    'origin_mismatch',
  );
  // All 4 conditions satisfied.
  const ok = evaluateCoremailCompletion({
    url: `${ORIGIN}/XT5/index.jsp?sid=sid123`,
    allowedOrigin: ORIGIN,
    domState: { hasTwoFactor: false, hasInbox: true, hasLoginForm: false },
  });
  assert.equal(ok.status, 'authenticated');
  assert.equal(ok.sid, 'sid123');
});

test('interactive login returns ticket only after completion and enforces Origin whitelist', async () => {
  const fake = makeFakeElectron();
  const login = createDesktopCoremailLogin(fake.electron, {
    getConfig: () => ({ webmailUrl: ORIGIN, emailDomain: 'corp.example' }),
    pollIntervalMs: 10,
    interactiveTimeoutMs: 500,
  });

  const result = await login.authenticate({ mode: 'interactive', accountHash: HASH, canonicalEmail: addr('alice') });
  assert.equal(result.ok, true);
  assert.equal(result.sid, 'sid123');
  assert.equal(result.cookieString, 'Coremail.sid=sid123');

  const part = fake.partitions.get(`persist:coremail-auth-${HASH}`);
  assert.ok(part);
  await login.clearPartition(HASH);
  assert.equal(part.cleared, 1);
});

test('silent renewal immediately destroys hidden window and returns AUTH_INTERACTIVE_REQUIRED on login form, dialog, or cert request', async () => {
  // Login form in silent mode
  {
    const fake = makeFakeElectron({
      domScriptResult: () => ({ hasTwoFactor: false, hasInbox: false, hasLoginForm: true }),
    });
    const login = createDesktopCoremailLogin(fake.electron, {
      getConfig: () => ({ webmailUrl: ORIGIN, emailDomain: 'corp.example' }),
      pollIntervalMs: 10,
      silentTimeoutMs: 500,
    });
    const res = await login.authenticate({ mode: 'silent', accountHash: HASH, canonicalEmail: addr('alice') });
    assert.deepEqual(res, { ok: false, code: COREMAIL_AUTH_CODES.INTERACTIVE_REQUIRED });
    assert.equal(fake.createdWindows[0].destroyed, true);
  }
  // JS dialog in silent mode
  {
    const fake = makeFakeElectron({ triggerDialog: true });
    const login = createDesktopCoremailLogin(fake.electron, {
      getConfig: () => ({ webmailUrl: ORIGIN, emailDomain: 'corp.example' }),
      pollIntervalMs: 50,
      silentTimeoutMs: 500,
    });
    const res = await login.authenticate({ mode: 'silent', accountHash: HASH, canonicalEmail: addr('alice') });
    assert.deepEqual(res, { ok: false, code: COREMAIL_AUTH_CODES.INTERACTIVE_REQUIRED });
    assert.equal(fake.createdWindows[0].webContents.debugger.detached, true);
  }
  // Client certificate request in silent mode
  {
    const fake = makeFakeElectron({ triggerCert: true });
    const login = createDesktopCoremailLogin(fake.electron, {
      getConfig: () => ({ webmailUrl: ORIGIN, emailDomain: 'corp.example' }),
      pollIntervalMs: 50,
      silentTimeoutMs: 500,
    });
    const res = await login.authenticate({ mode: 'silent', accountHash: HASH, canonicalEmail: addr('alice') });
    assert.deepEqual(res, { ok: false, code: COREMAIL_AUTH_CODES.INTERACTIVE_REQUIRED });
  }
  // Cross-origin redirect blocked
  {
    const fake = makeFakeElectron({ triggerRedirect: 'https://evil.example/sso' });
    const login = createDesktopCoremailLogin(fake.electron, {
      getConfig: () => ({ webmailUrl: ORIGIN, emailDomain: 'corp.example' }),
      pollIntervalMs: 50,
      silentTimeoutMs: 500,
    });
    const res = await login.authenticate({ mode: 'silent', accountHash: HASH, canonicalEmail: addr('alice') });
    assert.deepEqual(res, { ok: false, code: COREMAIL_AUTH_CODES.ORIGIN_MISMATCH });
  }
});

test('abortAll closes active login windows on IAM sign-out (M0-A6)', async () => {
  const fake = makeFakeElectron({
    domScriptResult: () => ({ hasTwoFactor: true, hasInbox: false, hasLoginForm: false }),
  });
  const login = createDesktopCoremailLogin(fake.electron, {
    getConfig: () => ({ webmailUrl: ORIGIN, emailDomain: 'corp.example' }),
    pollIntervalMs: 20,
    interactiveTimeoutMs: 5000,
  });
  const pending = login.authenticate({ mode: 'interactive', accountHash: HASH, canonicalEmail: addr('alice') });
  await new Promise((r) => setTimeout(r, 30));
  login.abortAll();
  const res = await pending;
  assert.deepEqual(res, { ok: false, code: COREMAIL_AUTH_CODES.CANCELLED });
  assert.equal(fake.createdWindows[0].destroyed, true);
});

test('EGM R2 regression: clearPartition validates 16-hex hash and closes connections + clears cache; prefill lock is idempotent', async () => {
  const calls = [];
  const fakeElectron = {
    session: {
      fromPartition: (name) => ({
        closeAllConnections: async () => { calls.push(`close:${name}`); },
        clearStorageData: async () => { calls.push(`storage:${name}`); },
        clearCache: async () => { calls.push(`cache:${name}`); },
      }),
    },
    BrowserWindow: class {},
    WebContentsView: class {},
  };
  const service = createDesktopCoremailLogin(fakeElectron, {
    getConfig: () => ({ webmailUrl: ['https:', '', 'mail.corp.test'].join('/'), emailDomain: 'corp.test' }),
  });

  await service.clearPartition('not-a-valid-hash');
  assert.equal(calls.length, 0);

  await service.clearPartition('0123456789abcdef');
  assert.equal(calls.includes('close:persist:coremail-auth-0123456789abcdef'), true);
  assert.equal(calls.includes('storage:persist:coremail-auth-0123456789abcdef'), true);
  assert.equal(calls.includes('cache:persist:coremail-auth-0123456789abcdef'), true);

  const script = buildPrefillLockScript(['alice', 'corp.test'].join('@'));
  assert.equal(script.includes('heluoLocked'), true);
});
