import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import vm from 'node:vm';

import { COREMAIL_AUTH_CODES } from '../src/coremail-channel.mjs';
import {
  buildPrefillLockScript,
  createDesktopCoremailLogin,
  evaluateCoremailCompletion,
  extractSid,
  partitionNameForAccount,
} from '../src/coremail-login.mjs';
import { extractSidFromCookies, formatCookieHeaderFromCookies } from '../src/coremail-login-rules.mjs';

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
  assert.ok(!script.includes('pwd.value'));
  assert.ok(!script.includes('fetch('));
});

test('regression: buildPrefillLockScript supports allowSubframe, name="uid" fallback, input/change events, and preserves focus once locked', () => {
  const script = buildPrefillLockScript(addr('Alice', 'Corp.Example'), { allowSubframe: true });
  assert.ok(!script.includes('window.top !== window.self'));
  assert.ok(script.includes('input[name="uid"]'));
  assert.ok(script.includes("new Event('input'"));
  assert.ok(script.includes("new Event('change'"));
  assert.ok(script.includes('HTMLInputElement.prototype'));
  assert.ok(script.includes('matched'));
  assert.ok(script.includes('passwordFocused'));
  assert.ok(!script.includes('pwd.value'));
  assert.ok(!script.includes('fetch('));
});

test('regression: evaluateCoremailCompletion handles hash sid, cookie sid, #verify 2FA, iframe-only inbox via protocol fallback, and rejects null domState', () => {
  // Fragment sid (#/mail?sid=...) with inbox visible.
  const hashOk = evaluateCoremailCompletion({
    url: `${ORIGIN}/coremail/XT5/index.jsp#/mail?sid=hashSid1`,
    allowedOrigin: ORIGIN,
    domState: { hasTwoFactor: false, hasInbox: true, hasLoginForm: false, readyState: 'complete' },
    cookies: [{ name: 'Coremail.sid', value: 'hashSid1', domain: 'mail.corp.example', secure: true }],
  });
  assert.equal(hashOk.status, 'authenticated');
  assert.equal(hashOk.sid, 'hashSid1');

  // #verify fragment carrying sid MUST be treated as two_factor.
  assert.equal(
    evaluateCoremailCompletion({
      url: `${ORIGIN}/coremail/XT5/index.jsp?sid=sid2fa#verify`,
      allowedOrigin: ORIGIN,
      domState: { hasTwoFactor: false, hasInbox: false, hasLoginForm: false, readyState: 'complete' },
      cookies: [{ name: 'Coremail.sid', value: 'sid2fa', domain: 'mail.corp.example', secure: true }],
    }).status,
    'two_factor',
  );

  // Protocol-level fallback when inbox container is inside an unknown class or iframe (hasInbox=false),
  // page is complete, not on login/2FA, and has valid Coremail.sid cookie.
  const fallbackOk = evaluateCoremailCompletion({
    url: `${ORIGIN}/coremail/XT6/main.jsp`,
    allowedOrigin: ORIGIN,
    domState: { hasTwoFactor: false, hasInbox: false, hasLoginForm: false, readyState: 'complete' },
    cookies: [{ name: 'Coremail.sid', value: 'cookieSid9', domain: '.corp.example', secure: true }],
  });
  assert.equal(fallbackOk.status, 'authenticated');
  assert.equal(fallbackOk.sid, 'cookieSid9');
  assert.equal(fallbackOk.needsStability, true);

  // Login form carrying stale cookie MUST NOT authenticate.
  assert.equal(
    evaluateCoremailCompletion({
      url: `${ORIGIN}/coremail/index.jsp`,
      allowedOrigin: ORIGIN,
      domState: { hasTwoFactor: false, hasInbox: false, hasLoginForm: true, readyState: 'complete' },
      cookies: [{ name: 'Coremail.sid', value: 'staleSid', domain: 'mail.corp.example', secure: true }],
    }).status,
    'login_form',
  );

  // Null domState during navigation MUST stay pending rather than risking 2FA bypass.
  assert.equal(
    evaluateCoremailCompletion({
      url: `${ORIGIN}/coremail/XT5/index.jsp?sid=navSid`,
      allowedOrigin: ORIGIN,
      domState: null,
      cookies: [{ name: 'Coremail.sid', value: 'navSid', domain: 'mail.corp.example', secure: true }],
    }).status,
    'pending',
  );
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

test('regression: interactive login retries prefill on poll/frames, clears stale sid cookies while keeping trust cookies, completes via protocol fallback after stability, and flushes cookie store', async () => {
  const removedCookies = [];
  let flushed = 0;
  const events = [];
  let currentUrl = `${ORIGIN}/coremail/index.jsp`;
  let pollStep = 0;
  const cookieJar = [
    { name: 'Coremail.sid', value: 'stale-old-sid', domain: 'mail.corp.example', path: '/', secure: true },
    { name: 'uid', value: 'alice%40corp.example', domain: 'mail.corp.example', path: '/', secure: true },
    { name: 'saveUsername', value: 'true', domain: 'mail.corp.example', path: '/', secure: true },
  ];
  const prefillRuns = [];
  const mainFrame = {
    url: currentUrl,
    async executeJavaScript(script) {
      if (script.includes('hasTwoFactor')) {
        pollStep += 1;
        if (pollStep === 1) {
          // Still on async login form; prefill should be retried here!
          return { hasTwoFactor: false, hasInbox: false, hasLoginForm: true, readyState: 'complete' };
        }
        if (pollStep === 2) {
          // Simulated login + 2FA completed into SPA/iframe without #mailList in top frame.
          currentUrl = `${ORIGIN}/coremail/XT6/main.jsp`;
          mainFrame.url = currentUrl;
          cookieJar.push({ name: 'Coremail.sid', value: 'fresh-sid-77', domain: 'mail.corp.example', path: '/', secure: true });
          return { hasTwoFactor: false, hasInbox: false, hasLoginForm: false, readyState: 'complete' };
        }
        return { hasTwoFactor: false, hasInbox: false, hasLoginForm: false, readyState: 'complete' };
      }
      prefillRuns.push(script);
      return { matched: pollStep >= 1, locked: pollStep >= 1, valueUpdated: true, trustChecked: true, passwordFocused: true, selector: 'input[name="uid"]' };
    },
    get framesInSubtree() {
      return [
        mainFrame,
        {
          url: 'https://evil.example/tracker',
          async executeJavaScript() {
            throw new Error('must never inject into cross-origin iframe');
          },
        },
      ];
    },
  };
  const part = Object.assign(new EventEmitter(), {
    webRequest: { onBeforeRequest() {} },
    cookies: {
      async get() { return [...cookieJar]; },
      async remove(url, name) {
        removedCookies.push({ url, name });
        const idx = cookieJar.findIndex((c) => c.name === name);
        if (idx >= 0) cookieJar.splice(idx, 1);
      },
      async flushStore() { flushed += 1; },
    },
    async clearStorageData() {},
  });
  class FakeWin extends EventEmitter {
    constructor() {
      super();
      this.destroyed = false;
      this.contentView = { addChildView() {}, removeChildView() {} };
    }
    getContentSize() { return [1080, 760]; }
    show() {}
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  class FakeView {
    constructor() {
      const wc = Object.assign(new EventEmitter(), {
        mainFrame,
        getURL: () => currentUrl,
        setWindowOpenHandler() {},
        async loadURL() {
          mainFrame.url = currentUrl;
          wc.emit('did-finish-load');
        },
        async executeJavaScript(s) { return mainFrame.executeJavaScript(s); },
        setBounds() {},
      });
      this.webContents = wc;
    }
    setBounds() {}
  }

  const login = createDesktopCoremailLogin(
    {
      BrowserWindow: FakeWin,
      WebContentsView: FakeView,
      safeStorage: { isEncryptionAvailable: () => true },
      nativeTheme: { shouldUseDarkColors: false },
      session: { fromPartition: () => part },
    },
    {
      getConfig: () => ({ webmailUrl: ORIGIN, emailDomain: 'corp.example' }),
      onEvent: (ev) => events.push(ev),
      pollIntervalMs: 10,
      interactiveTimeoutMs: 1000,
      stabilityPolls: 2,
    },
  );

  const res = await login.authenticate({ mode: 'interactive', accountHash: HASH, canonicalEmail: addr('alice') });
  assert.equal(res.ok, true);
  assert.equal(res.sid, 'fresh-sid-77');
  assert.match(res.cookieString, /Coremail\.sid=fresh-sid-77/);
  assert.deepEqual(removedCookies, [{ url: 'https://mail.corp.example/', name: 'Coremail.sid' }]);
  assert.ok(cookieJar.some((c) => c.name === 'uid'), 'must preserve device/username cookies');
  assert.ok(prefillRuns.length >= 2, 'must retry prefill during poll while login form is visible');
  assert.equal(flushed, 1, 'must flush cookie store before closing window on success');
  assert.ok(events.some((e) => e.type === 'coremail.auth.prefill'));
  assert.ok(events.some((e) => e.type === 'coremail.auth.poll'));
  const serializedEvents = JSON.stringify(events);
  assert.ok(!serializedEvents.includes('fresh-sid-77'), 'events must never leak sid');
  assert.ok(!serializedEvents.includes(addr('alice')), 'events must never leak email');
});

test('regression: buildPrefillLockScript executes cleanly in sandbox, triggers input/change, locks readonly, checks trust device, and avoids stealing password focus on retry', () => {
  const listeners = new Map();
  const dispatched = [];
  let focusCalls = 0;
  let trustClicked = 0;
  const uid = {
    id: 'uid',
    name: 'uid',
    value: '',
    dataset: {},
    attrs: new Map(),
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    setAttribute(k, v) { this.attrs.set(k, v); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) { dispatched.push(ev.type); },
    getBoundingClientRect() { return { width: 200, height: 32 }; },
  };
  const trust = {
    checked: false,
    click() { trustClicked += 1; this.checked = true; },
    dispatchEvent() {},
  };
  const pwd = {
    id: 'fakePassword',
    focus() { focusCalls += 1; },
  };
  const doc = {
    activeElement: null,
    querySelectorAll(sel) {
      if (sel === 'input[name="uid"]') return [uid];
      return [];
    },
    querySelector(sel) {
      if (sel === 'input.j-authorize-device') return trust;
      if (sel === '#fakePassword') return pwd;
      return null;
    },
  };
  const ctx = {
    window: { top: {}, self: {}, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    document: doc,
    Event: class FakeEvent { constructor(type, opts) { this.type = type; this.bubbles = Boolean(opts?.bubbles); } },
  };
  const script = buildPrefillLockScript(addr('Alice', 'Corp.Example'), { allowSubframe: true });
  const first = vm.runInNewContext(script, ctx);
  assert.equal(first.matched, true);
  assert.equal(first.locked, true);
  assert.equal(first.valueUpdated, true);
  assert.equal(first.trustChecked, true);
  assert.equal(first.passwordFocused, true);
  assert.equal(first.selector, 'input[name="uid"]');
  assert.equal(uid.value, addr('alice'));
  assert.equal(uid.getAttribute('readonly'), 'readonly');
  assert.deepEqual(dispatched, ['input', 'change']);
  assert.equal(trustClicked, 1);
  assert.equal(focusCalls, 1);

  // Second run restores tampered value without stealing focus or re-clicking trust checkbox.
  uid.value = 'tampered';
  const second = vm.runInNewContext(script, ctx);
  assert.equal(second.valueUpdated, true);
  assert.equal(second.passwordFocused, false);
  assert.equal(uid.value, addr('alice'));
  assert.equal(trustClicked, 1);
  assert.equal(focusCalls, 1);
});

test('regression: readOriginCookies captures Path=/coremail sid cookies even when Path=/ cookies exist, and abort during flushStore returns CANCELLED', async () => {
  const removed = [];
  let resolveFlush;
  const cookieJar = [
    { name: 'uid', value: 'u', domain: 'mail.corp.example', path: '/', secure: true },
    { name: 'Coremail.sid', value: 'stale-root', domain: 'mail.corp.example', path: '/', secure: true },
    { name: 'Coremail.sid', value: 'stale-sub', domain: 'mail.corp.example', path: '/coremail', secure: true },
  ];
  let currentUrl = `${ORIGIN}/coremail/index.jsp`;
  let pollStep = 0;
  const part = Object.assign(new EventEmitter(), {
    webRequest: { onBeforeRequest() {} },
    cookies: {
      async get(filter) {
        if (filter?.domain) return cookieJar.filter((c) => c.domain.includes(filter.domain));
        if (filter?.url) return cookieJar.filter((c) => c.path === '/');
        return [...cookieJar];
      },
      async remove(url, name) {
        removed.push({ url, name });
        const path = new URL(url).pathname;
        const idx = cookieJar.findIndex((c) => c.name === name && c.path === path);
        if (idx >= 0) cookieJar.splice(idx, 1);
      },
      flushStore() {
        return new Promise((r) => { resolveFlush = r; });
      },
    },
    async clearStorageData() {},
  });
  class FakeWin extends EventEmitter {
    constructor() { super(); this.destroyed = false; this.contentView = { addChildView() {}, removeChildView() {} }; }
    getContentSize() { return [1080, 760]; }
    show() {}
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  class FakeView {
    constructor() {
      const wc = Object.assign(new EventEmitter(), {
        getURL: () => currentUrl,
        setWindowOpenHandler() {},
        async loadURL() { wc.emit('did-finish-load'); },
        async executeJavaScript(s) {
          if (s.includes('hasTwoFactor')) {
            pollStep += 1;
            if (pollStep === 1) {
              cookieJar.push({ name: 'Coremail.sid', value: 'fresh-subpath', domain: 'mail.corp.example', path: '/coremail', secure: true });
              return { hasTwoFactor: false, hasInbox: true, hasLoginForm: false, readyState: 'complete' };
            }
            return { hasTwoFactor: false, hasInbox: true, hasLoginForm: false, readyState: 'complete' };
          }
          return { matched: false, locked: false, valueUpdated: false, trustChecked: false, passwordFocused: false, selector: null };
        },
        setBounds() {},
      });
      this.webContents = wc;
    }
    setBounds() {}
  }
  const login = createDesktopCoremailLogin(
    {
      BrowserWindow: FakeWin,
      WebContentsView: FakeView,
      safeStorage: { isEncryptionAvailable: () => true },
      nativeTheme: { shouldUseDarkColors: false },
      session: { fromPartition: () => part },
    },
    {
      getConfig: () => ({ webmailUrl: ORIGIN, emailDomain: 'corp.example' }),
      pollIntervalMs: 10,
      interactiveTimeoutMs: 1000,
    },
  );
  const pending = login.authenticate({ mode: 'interactive', accountHash: HASH, canonicalEmail: addr('alice') });
  while (!resolveFlush) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.deepEqual(removed, [
    { url: 'https://mail.corp.example/', name: 'Coremail.sid' },
    { url: 'https://mail.corp.example/coremail', name: 'Coremail.sid' },
  ]);
  login.abort(HASH);
  resolveFlush();
  const res = await pending;
  assert.deepEqual(res, { ok: false, code: COREMAIL_AUTH_CODES.CANCELLED });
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

test('regression (EGM PR #1377): cookie specificity, duplicate query sid fail-closed, readyState complete guard, restore re-entrancy, and trust-device opt-out', () => {
  // 1. Path=/coremail wins over stale Path=/ even when Path=/ appears later; exact host beats parent domain.
  const cookiesPathOrder = [
    { name: 'Coremail.sid', value: 'fresh-subpath', domain: 'mail.corp.example', path: '/coremail', secure: true },
    { name: 'Coremail.sid', value: 'stale-root', domain: 'mail.corp.example', path: '/', secure: true },
  ];
  assert.equal(extractSidFromCookies(cookiesPathOrder, ORIGIN), 'fresh-subpath');
  assert.equal(formatCookieHeaderFromCookies(cookiesPathOrder, ORIGIN), 'Coremail.sid=fresh-subpath');

  const cookiesHostOrder = [
    { name: 'Coremail.sid', value: 'exact-host-sid', domain: 'mail.corp.example', path: '/', secure: true },
    { name: 'Coremail.sid', value: 'dot-host-sid', domain: '.mail.corp.example', path: '/', secure: true },
    { name: 'Coremail.sid', value: 'parent-dom-sid', domain: '.corp.example', path: '/', secure: true },
  ];
  assert.equal(extractSidFromCookies(cookiesHostOrder, ORIGIN), 'exact-host-sid');
  assert.equal(extractSidFromCookies([...cookiesHostOrder].reverse(), ORIGIN), 'exact-host-sid');

  // Unrelated longer path must never beat /coremail; /coremail/s (API ancestor) beats /coremail and /;
  // / beats sibling /coremail/XT5 (not sent to /coremail/s/json); /coremail/XT5 beats unrelated paths;
  // all-slash paths normalize to '/'.
  const cookiesUnrelatedPath = [
    { name: 'Coremail.sid', value: 'valid-coremail', domain: 'mail.corp.example', path: '/coremail', secure: true },
    { name: 'Coremail.sid', value: 'unrelated-long', domain: 'mail.corp.example', path: '/some/unrelated/long/path', secure: true },
  ];
  assert.equal(extractSidFromCookies(cookiesUnrelatedPath, ORIGIN), 'valid-coremail');
  assert.equal(extractSidFromCookies([...cookiesUnrelatedPath].reverse(), ORIGIN), 'valid-coremail');

  const cookiesApiSubpath = [
    { name: 'Coremail.sid', value: 'api-subpath', domain: 'mail.corp.example', path: '/coremail/s', secure: true },
    { name: 'Coremail.sid', value: 'coremail-root', domain: 'mail.corp.example', path: '/coremail', secure: true },
    { name: 'Coremail.sid', value: 'site-root', domain: 'mail.corp.example', path: '/', secure: true },
  ];
  assert.equal(extractSidFromCookies(cookiesApiSubpath, ORIGIN), 'api-subpath');
  assert.equal(extractSidFromCookies([...cookiesApiSubpath].reverse(), ORIGIN), 'api-subpath');

  const cookiesSiblingSubpath = [
    { name: 'Coremail.sid', value: 'root-sid', domain: 'mail.corp.example', path: '/', secure: true },
    { name: 'Coremail.sid', value: 'xt5-sid', domain: 'mail.corp.example', path: '/coremail/XT5', secure: true },
  ];
  assert.equal(extractSidFromCookies(cookiesSiblingSubpath, ORIGIN), 'root-sid');
  assert.equal(extractSidFromCookies([...cookiesSiblingSubpath].reverse(), ORIGIN), 'root-sid');

  const cookiesXt5VsUnrelated = [
    { name: 'Coremail.sid', value: 'xt5-sid', domain: 'mail.corp.example', path: '/coremail/XT5', secure: true },
    { name: 'Coremail.sid', value: 'unrelated-long', domain: 'mail.corp.example', path: '/some/unrelated/long/path', secure: true },
  ];
  assert.equal(extractSidFromCookies(cookiesXt5VsUnrelated, ORIGIN), 'xt5-sid');
  assert.equal(extractSidFromCookies([...cookiesXt5VsUnrelated].reverse(), ORIGIN), 'xt5-sid');

  const cookiesAllSlash = [
    { name: 'Coremail.sid', value: 'double-slash', domain: 'mail.corp.example', path: '//', secure: true },
    { name: 'Coremail.sid', value: 'xt5-sid', domain: 'mail.corp.example', path: '/coremail/XT5', secure: true },
  ];
  assert.equal(extractSidFromCookies(cookiesAllSlash, ORIGIN), 'double-slash');
  assert.equal(extractSidFromCookies([...cookiesAllSlash].reverse(), ORIGIN), 'double-slash');

  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const cookiesMixedExp = [
    { name: 'Coremail.sid', value: 'session-sid', domain: 'mail.corp.example', path: '/coremail', secure: true },
    { name: 'Coremail.sid', value: 'persistent-sid', domain: 'mail.corp.example', path: '/coremail', secure: true, expirationDate: futureExp },
  ];
  assert.equal(extractSidFromCookies(cookiesMixedExp, ORIGIN), 'session-sid');
  assert.equal(extractSidFromCookies([...cookiesMixedExp].reverse(), ORIGIN), 'session-sid');

  // 2. Duplicate query sid fails closed instead of falling through to hash sid.
  assert.equal(extractSid(`${ORIGIN}/coremail/XT5/index.jsp?sid=a&sid=b#sid=c`), null);

  // 3. Protocol fallback rejects empty readyState.
  assert.equal(
    evaluateCoremailCompletion({
      url: `${ORIGIN}/coremail/XT6/main.jsp`,
      allowedOrigin: ORIGIN,
      domState: { hasTwoFactor: false, hasInbox: false, hasLoginForm: false, readyState: '' },
      cookies: [{ name: 'Coremail.sid', value: 'cookieSid9', domain: 'mail.corp.example', path: '/coremail', secure: true }],
    }).status,
    'pending',
  );

  // 4. restore() re-entrancy guard prevents stack overflow when a page listener mutates uid.value;
  //    user unchecking j-authorize-device is preserved across subsequent prefill retries.
  const listeners = new Map();
  const uid = {
    id: 'uid',
    name: 'uid',
    value: '',
    dataset: {},
    attrs: new Map(),
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    setAttribute(k, v) { this.attrs.set(k, v); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) ?? []) fn(ev);
    },
    getBoundingClientRect() { return { width: 200, height: 32 }; },
  };
  // Simulate a Coremail page script that strips @domain on input events.
  uid.addEventListener('input', () => {
    if (uid.value.includes('@')) uid.value = uid.value.split('@')[0];
  });
  let trustClicks = 0;
  const trust = {
    checked: false,
    dataset: {},
    click() { trustClicks += 1; this.checked = !this.checked; },
    dispatchEvent() {},
  };
  const ctx = {
    window: { top: {}, self: {}, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    document: {
      activeElement: null,
      querySelectorAll: (sel) => (sel === '#uid' ? [uid] : []),
      querySelector: (sel) => (sel === 'input.j-authorize-device' ? trust : null),
    },
    Event: class FakeEvent { constructor(type, opts) { this.type = type; this.bubbles = Boolean(opts?.bubbles); } },
  };
  const script = buildPrefillLockScript(addr('alice'), { allowSubframe: true });
  const first = vm.runInNewContext(script, ctx);
  assert.equal(first.error, undefined);
  assert.equal(first.trustChecked, true);
  assert.equal(trustClicks, 1);

  // Trigger capture listener directly while page listener strips @domain; must not throw RangeError and must preserve email.
  uid.value = 'other';
  assert.doesNotThrow(() => uid.dispatchEvent(new ctx.Event('input', { bubbles: true })));
  assert.equal(uid.value, addr('alice'));

  // User explicitly unchecks trust device; subsequent polling prefill must NOT re-check it.
  trust.checked = false;
  const second = vm.runInNewContext(script, ctx);
  assert.equal(second.trustChecked, false);
  assert.equal(trust.checked, false);
  assert.equal(trustClicks, 1);
});
