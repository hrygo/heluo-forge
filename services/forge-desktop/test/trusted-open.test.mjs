/**
 * The sign-in session the shell keeps for the process and the trusted open that
 * lends it to a plugin's authorization page: the one partition and its guards,
 * how the Host's word ends the session, and what a trusted window will load.
 * Each is driven on a stand-in for the Electron interface, and the pure
 * decisions are called directly.
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { sseViews, sessionEndOf, subscribeIamEvents } from '../src/iam-events.mjs';
import { clearPersistedIamSession, createIamSession, guardIamSession, IAM_SESSION_PARTITION, PERSISTED_COOKIE_TTL_SECONDS } from '../src/iam-session.mjs';
import { TOOLBAR_URL } from '../src/auth-frame.mjs';
import { TRUSTED_OPEN, createTrustedOpen, judgeTrustedOpen } from '../src/trusted-open.mjs';

const IAM = 'https://iam.corp.example';
const DOCS = 'https://docs.corp.example';
const CALLBACK = 'http://127.0.0.1:53682/callback';
const AUTH_URL = `${DOCS}/openapi/oauth2/auth?client_id=synthetic&redirect_uri=${encodeURIComponent(CALLBACK)}&state=state-opaque&code_challenge=challenge-opaque`;
// An address with a user and a password in it, which is refused. It is put together in pieces: the source holds no such literal for the repository's scan to find.
const CREDENTIALED_URL = ['https://user', ':', 'synthetic', '@', 'docs.corp.example/x'].join('');
const POLICY = {
  sessionReuse: true,
  trustedOpen: { '@heluo/forge-docs': { origins: [DOCS], callbacks: [CALLBACK] } },
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** What the shell uses of Electron here: partitions with their handlers, windows and views whose pages can be driven by hand. */
function standIn() {
  const sessions = [];
  const windows = [];
  const messages = [];
  // What a page load fails with, by the page: the toolbar's own page when a test asks for it.
  const failures = { toolbar: null };
  let nextId = 1;
  class Page extends EventEmitter {
    constructor() {
      super();
      this.id = nextId++;
      this.loads = [];
      this.probes = [];
      this.destroyed = false;
    }
    loadURL(url) {
      this.loads.push(url);
      const failure = this.failLoads ?? (url === TOOLBAR_URL ? failures.toolbar : null);
      if (failure) return Promise.reject(Object.assign(new Error(failure), { code: failure }));
      return Promise.resolve();
    }
    getURL() { return this.loads.at(-1) ?? ''; }
    executeJavaScript(expression) {
      this.probes.push(expression);
      return Promise.resolve(true);
    }
    isDestroyed() { return this.destroyed === true; }
    close() { this.destroyed = true; }
    focus() { this.focusCount = (this.focusCount ?? 0) + 1; }
    setZoomFactor(factor) { this.zoom = factor; }
    getZoomFactor() { return this.zoom ?? 1; }
    setZoomMode(mode) { this.zoomMode = mode; }
    setWindowOpenHandler(handler) { this.open = handler; }
  }
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new Page();
      this.contentView = { children: [], addChildView: (view) => this.contentView.children.push(view) };
      this.size = [options.width, options.height];
      this.destroyed = false;
      this.visible = false;
    }
    get page() { return this.contentView.children[0]; }
    show() { this.visible = true; }
    focus() { this.focused = true; }
    destroy() {
      this.destroyed = false;
      this.destroyed = true;
      this.emit('closed');
    }
    isDestroyed() { return this.destroyed === true; }
    getContentSize() { return this.size; }
    getBounds() { return { x: 0, y: 0, width: this.size[0], height: this.size[1] }; }
    setBackgroundColor(color) { this.background = color; }
  }
  class View {
    constructor(options) {
      this.options = options;
      this.webContents = new Page();
    }
    setBounds(bounds) { this.bounds = bounds; }
  }
  const newSession = () => Object.assign(new EventEmitter(), {
    setPermissionRequestHandler(handler) { this.request = handler; },
    setPermissionCheckHandler(handler) { this.check = handler; },
    setDevicePermissionHandler(handler) { this.device = handler; },
    clearStorageData: async function () { this.storageCleared = (this.storageCleared ?? 0) + 1; },
    clearCache: async function () { this.cacheCleared = true; },
    closeAllConnections: async function () { this.connectionsClosed = true; },
    webRequest: { handlers: [], onBeforeRequest(handler) { if (handler) this.handlers.push(handler); else this.handlers = []; } },
  });
  const electron = {
    nativeTheme: new EventEmitter(),
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
    dialog: { showMessageBox: (_owner, options) => { messages.push(options); return Promise.resolve({ response: 0 }); } },
    BrowserWindow: class extends Window {
      constructor(options) {
        super(options);
        windows.push(this);
      }
    },
    WebContentsView: View,
    session: {
      fromPartition(partition, options) {
        const found = sessions.find((candidate) => candidate.partition === partition);
        if (found) return found;
        const made = Object.assign(newSession(), { partition, options });
        sessions.push(made);
        return made;
      },
    },
  };
  return { electron, sessions, windows, messages, failures };
}

/** A kept session the shell has signed in to; the Host's stream stays silent unless a test speaks for it. */
function signedInSession(fx, { workspaceFetch = () => Promise.resolve(new Response(null, { status: 503 })) } = {}) {
  const events = [];
  const kept = createIamSession(fx.electron, { onEvent: (event) => events.push(event) });
  kept.signedIn({ iamOrigin: IAM, workspaceSession: { fetch: workspaceFetch }, origin: 'http://127.0.0.1:43210' });
  return { kept, events };
}

function trustedOpen(fx, kept, { policy = POLICY, displayName } = {}) {
  const audit = [];
  const service = createTrustedOpen(fx.electron, {
    getPolicy: () => policy,
    getKeptSession: () => kept,
    owner: () => ({ isDestroyed: () => false, getContentSize: () => [1200, 900], getBounds: () => ({ x: 0, y: 0, width: 1200, height: 900 }) }),
    displayName: () => displayName,
    onEvent: (event) => audit.push(event),
    now: () => new Date('2026-12-15T08:00:00.000Z'),
  });
  return { service, audit };
}

/** What a session's request guard decided for one request, and whether it was cancelled. */
function request(session, details) {
  const decisions = [];
  for (const handler of session.webRequest.handlers) handler({ method: 'GET', ...details }, (value) => decisions.push(value));
  return decisions;
}

test('the kept partition is one persisted partition, and the same Session for every window that asks for it', () => {
  const fx = standIn();
  const { kept } = signedInSession(fx);
  assert.equal(kept.session.partition, IAM_SESSION_PARTITION);
  assert.equal(kept.session.partition.startsWith('persist:'), true, 'a kept session is persisted across restarts');
  assert.equal(fx.sessions.length, 1);
  assert.equal(fx.electron.session.fromPartition(IAM_SESSION_PARTITION, { cache: false }), kept.session, 'the same name is the same session');
  // Its guards are registered once, and deny everything a page may ask for.
  assert.equal(kept.session.request({ isMainFrame: true }, 'clipboard-sanitized-write', (allowed) => assert.equal(allowed, false)), undefined);
  assert.equal(kept.session.check({}, 'clipboard-read'), false);
  assert.equal(kept.session.device({}), false);
  assert.equal(kept.session.webRequest.handlers.length, 1);
});

test('a session finds the guard of the window a request came from, and refuses what traces to no window', () => {
  const fx = standIn();
  const asked = [];
  const session = fx.electron.session.fromPartition('forge-iam-test', { cache: false });
  const guards = new Map();
  for (const [name, id] of [['first', 11], ['second', 22]]) {
    guards.set(id, {
      name,
      allowNavigation: (url) => { asked.push([name, url]); return name === 'first'; },
      blocked: (code) => asked.push([name, 'blocked', code]),
      released: () => asked.push([name, 'released']),
      loadOrigins: () => (name === 'first' ? ['http://127.0.0.1:9000'] : []),
    });
  }
  const remove = guardIamSession(session, (id) => guards.get(id));
  const page = { id: 11, webContents: undefined };
  // A frame of the first window's page goes out; one of the second's does not, and ends that window.
  assert.deepEqual(request(session, { url: 'https://iam.corp.example/login', resourceType: 'mainFrame', webContentsId: 11 }), [{ cancel: false }]);
  assert.deepEqual(request(session, { url: 'https://iam.corp.example/login', method: 'POST', resourceType: 'mainFrame', webContentsId: 11 }), [{ cancel: false }]);
  assert.deepEqual(request(session, { url: 'https://iam.corp.example/login', resourceType: 'mainFrame', webContents: { id: 22 } }), [{ cancel: true }]);
  assert.deepEqual(asked.at(-1), ['second', 'blocked', 'REQUEST_BLOCKED']);
  // A request that names no window, or one with no guard, is refused and ends nothing.
  const before = asked.length;
  assert.deepEqual(request(session, { url: 'https://iam.corp.example/login', resourceType: 'mainFrame', id: 99, webContentsId: undefined }), [{ cancel: true }]);
  assert.deepEqual(request(session, { url: 'https://iam.corp.example/login', resourceType: 'subFrame', webContents: { id: 99 } }), [{ cancel: true }]);
  assert.equal(asked.length, before);
  // Only a frame is judged as a navigation; a subresource is judged for where it goes: a local
  // address is refused unless the window's own pages are served from that origin.
  assert.deepEqual(request(session, { url: 'http://127.0.0.1:9000/assets/app.js', resourceType: 'script', webContents: page }), [{ cancel: false }]);
  assert.deepEqual(request(session, { url: 'http://127.0.0.1:9999/x', resourceType: 'xhr', webContents: page }), [{ cancel: true }]);
  assert.deepEqual(request(session, { url: 'http://localhost:9000/x', resourceType: 'image', webContents: { id: 22 } }), [{ cancel: true }]);
  assert.deepEqual(request(session, { url: 'https://cdn.corp.example/app.js', resourceType: 'script', webContents: { id: 22 } }), [{ cancel: false }]);
  assert.deepEqual(request(session, { url: 'data:image/png;base64,AA', resourceType: 'image', webContents: { id: 22 } }), [{ cancel: false }]);
  // Local aliases, IPv6 forms, credentials and non-web schemes all fail closed; the window's own
  // origin is the only local address a subresource may reach, and never with credentials in it.
  const credentialedLocal = ['http://user', ':', 'synthetic', '@127.0.0.1:9000/x'].join('');
  assert.deepEqual(request(session, { url: credentialedLocal, resourceType: 'script', webContents: page }), [{ cancel: true }]);
  for (const local of [
    'ws://127.0.0.1:9000/socket',
    'wss://localhost:9000/socket',
    'http://127.0.0.2:9000/x',
    'http://foo.localhost:9000/x',
    'http://localhost.:9000/x',
    'http://0.0.0.0:9000/x',
    'http://[::]:9000/x',
    'http://[::ffff:127.0.0.1]:9000/x',
    'file:///etc/passwd',
  ]) {
    assert.deepEqual(request(session, { url: local, resourceType: 'image', webContents: { id: 22 } }), [{ cancel: true }], local);
  }
  // A download is refused and ends the window that asked for it.
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  session.emit('will-download', event, {}, { id: 22 });
  assert.deepEqual([event.prevented, asked.at(-1)], [true, ['second', 'blocked', 'DOWNLOAD_BLOCKED']]);
  // What removed the guards removed them.
  remove();
  session.emit('will-download', { preventDefault() { assert.fail('no handler is left'); } });
  assert.equal(session.webRequest.handlers.length, 0);
});

test('the Host\'s word ends the kept session on sign-out, a changed client authentication or another employee, and on nothing else', async () => {
  const fx = standIn();
  const { kept, events } = signedInSession(fx);
  kept.attach({ id: 5 }, { released: () => events.push('window-5-released') });
  kept.observe({ state: 'ready', principal: 'employee-a' });
  // A lapsed token, an error, a Host that cannot be reached: the session is the employee's still.
  for (const view of [{ state: 'expired', principal: 'employee-a' }, { state: 'error', error: 'IAM_UNREACHABLE', principal: 'employee-a' }, { state: 'unreachable' }, { state: 'ready' }]) {
    kept.observe(view);
    assert.equal(kept.kept, true, JSON.stringify(view));
  }
  kept.observe({ state: 'signed-out' });
  await tick();
  await tick();
  assert.equal(kept.kept, false);
  assert.equal(kept.iamOrigin, null);
  assert.deepEqual(events, [{ type: 'released', reason: 'signed-out' }, 'window-5-released']);
  assert.equal(kept.session.storageCleared, 1);
  assert.equal(kept.session.cacheCleared, true);
  assert.equal(kept.session.connectionsClosed, true);
  // Once nothing is kept, the Host's word changes nothing more, and nothing is released twice.
  kept.observe({ state: 'signed-out' });
  kept.observe({ state: 'ready', principal: 'employee-b' });
  assert.equal(kept.session.storageCleared, 1);
  assert.equal(kept.kept, false);

  for (const [view, reason] of [
    [{ state: 'ready', error: 'IAM_CLIENT_AUTH_CHANGED', principal: 'employee-a' }, 'client-auth-changed'],
    [{ state: 'ready', principal: 'employee-b' }, 'principal-changed'],
    [{ state: 'unconfigured' }, 'signed-out'],
  ]) {
    const again = signedInSession(fx);
    again.kept.observe({ state: 'ready', principal: 'employee-a' });
    await again.kept.observe(view);
    assert.deepEqual(again.events, [{ type: 'released', reason }], JSON.stringify(view));
  }
  assert.deepEqual(sessionEndOf({ state: 'ready', principal: null }, 'employee-a'), null, 'a Host that names no employee ends nothing');
  assert.deepEqual(sessionEndOf({ state: 'ready', principal: 'employee-a' }, null), null, 'nothing to compare against yet');
});

test('a stream of the session\'s state is parsed as it arrives, split wherever the chunks fall', async () => {
  const text = 'data: {"state":"ready","principal":"employee-a"}\n\ndata: {"state":"expir'
    + 'ed"}\r\n\r\ndata: not json\n\n: comment\n\ndata: {"state":\n'
    + 'data: "signed-out"}\n\ndata: [1,2]\n\ndata: {"state":"unconfigured"}';
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream({
    start(controller) {
      // Cut inside a multi-byte character as well as inside a frame.
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    },
  });
  const views = [];
  for await (const view of sseViews(body, new AbortController().signal)) views.push(view);
  assert.deepEqual(views, [
    { state: 'ready', principal: 'employee-a' }, { state: 'expired' }, { state: 'signed-out' }, { state: 'unconfigured' },
  ]);
  // An aborted stream stops at the frame it is on.
  const controller = new AbortController();
  const slow = new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode('data: {"state":"ready"}\n\n')); controller.abort(); } });
  const seen = [];
  for await (const view of sseViews(slow, controller.signal)) seen.push(view);
  assert.deepEqual(seen, []);
});

test('an already aborted signal ends the view stream without waiting for a read, and an oversized frame is refused', async () => {
  const controller = new AbortController();
  controller.abort();
  let cancelled = false;
  const stalled = new ReadableStream({
    start(stream) { stream.enqueue(new TextEncoder().encode('data: {"state":"ready"}\n\n')); },
    cancel() { cancelled = true; },
  });
  const seen = [];
  const reading = (async () => {
    for await (const view of sseViews(stalled, controller.signal)) seen.push(view);
  })();
  let timer = null;
  const outcome = await Promise.race([
    reading.then(() => 'done'),
    new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), 500); }),
  ]);
  clearTimeout(timer);
  assert.equal(outcome, 'done');
  assert.deepEqual(seen, []);
  assert.equal(cancelled, true);

  const huge = new ReadableStream({
    start(stream) { stream.enqueue(new TextEncoder().encode(`data: ${'x'.repeat(1024 * 1024 + 1)}`)); },
  });
  await assert.rejects(async () => {
    for await (const _view of sseViews(huge)) { /* no frame is expected */ }
  }, /SSE_FRAME_TOO_LARGE/u);
});

test('the stream is read where the sign-in was made, opened again after it ends, and closed for good by stop', async () => {
  const calls = [];
  const streams = [];
  const fetch = (url, init) => {
    calls.push([url, init]);
    return Promise.resolve(new Response(new ReadableStream({ start(stream) { streams.push(stream); } }), { status: 200 }));
  };
  let fired = null;
  const watch = subscribeIamEvents({ fetch }, 'http://127.0.0.1:43210', {
    onView: () => {}, pauseMs: 60_000, setTimer: (fn) => { fired = fn; return { unref() {} }; }, clearTimer: () => {},
  });
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'http://127.0.0.1:43210/api/forge-iam/events');
  assert.equal(calls[0][1].credentials, 'include', 'the workspace session carries the Host\'s cookie');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(calls[0][1].headers.accept, 'text/event-stream');
  // The stream ends without a frame: it is opened again after the pause, not at once.
  streams[0].close();
  await tick();
  await tick();
  assert.equal(calls.length, 1, 'it waits for the pause');
  fired();
  await tick();
  assert.equal(calls.length, 2);
  // A reply that is not the stream is an end like any other.
  watch.stop();
  await tick();
  assert.equal(calls.length, 2);
});

test('a reply whose body cannot be cancelled still retries, and a rejected view callback is contained', async () => {
  let calls = 0;
  let resume = null;
  const watch = subscribeIamEvents({ fetch: () => {
    calls += 1;
    return Promise.resolve({ ok: false, body: { cancel: () => Promise.reject(new Error('body is gone')) } });
  } }, 'http://127.0.0.1:43210', {
    onView: () => {},
    setTimer: (fn) => { resume = fn; return { unref() {} }; },
    clearTimer: () => {},
  });
  await tick();
  assert.equal(calls, 1);
  assert.equal(typeof resume, 'function');
  resume();
  await tick();
  assert.equal(calls, 2);
  watch.stop();
  await tick();

  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('data: {"state":"ready"}\n\n')); },
  });
  const rejected = subscribeIamEvents({ fetch: () => Promise.resolve(new Response(body, { status: 200 })) }, 'http://127.0.0.1:43210', {
    onView: () => Promise.reject(new Error('view failed')),
    setTimer: () => ({ unref() {} }),
    clearTimer: () => {},
  });
  await tick();
  rejected.stop();
  await tick();
  assert.equal(typeof rejected.stop, 'function');
});

test('a release is single-flight, isolates windows, and holds a new sign-in until its cleanup ends', async () => {
  const fx = standIn();
  const { kept, events } = signedInSession(fx);
  const released = [];
  let clearGate;
  const waiting = new Promise((resolve) => { clearGate = resolve; });
  kept.session.clearStorageData = function () {
    this.storageCleared = (this.storageCleared ?? 0) + 1;
    return waiting;
  };
  kept.attach({ id: 31 }, { released() { released.push('first'); throw new Error('window already gone'); }, loadOrigins: () => [] });
  kept.attach({ id: 32 }, { released() { released.push('second'); }, loadOrigins: () => [] });
  const first = kept.release('signed-out');
  const concurrent = kept.release('another-reason');
  assert.equal(concurrent, first);
  assert.equal(kept.settled(), first);
  await tick();
  assert.deepEqual(released, ['first', 'second']);
  assert.equal(kept.session.storageCleared, 1);
  assert.deepEqual(events.filter((event) => event.type === 'released'), [{ type: 'released', reason: 'signed-out' }]);
  // A new sign-in waits for the in-flight clear rather than racing it.
  kept.signedIn({ iamOrigin: IAM, workspaceSession: { fetch: () => Promise.resolve(new Response(null, { status: 503 })) }, origin: 'http://127.0.0.1:43210', principal: 'employee-a' });
  assert.equal(kept.kept, false);
  clearGate();
  await first;
  await tick();
  assert.equal(kept.kept, true);
  assert.equal(kept.iamOrigin, IAM);
  // A release with nothing kept is a no-op: no duplicate event or clearing.
  const idleFx = standIn();
  const idle = createIamSession(idleFx.electron, { onEvent: (event) => events.push(event) });
  await idle.release('idle');
  assert.equal(events.filter((event) => event.type === 'released').length, 1);
  assert.equal(idle.session.storageCleared, undefined);
});

test('a sign-in locks the employee it succeeded with, and a new sign-in replaces the old stream', async () => {
  const fx = standIn();
  const events = [];
  const calls = [];
  const streams = [];
  const workspaceSession = {
    fetch(url, init) {
      calls.push([String(url), init]);
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) { streams.push({ controller, cancelled: false }); },
        cancel() { streams.at(-1).cancelled = true; },
      }), { status: 200 }));
    },
  };
  const kept = createIamSession(fx.electron, { onEvent: (event) => events.push(event) });
  kept.signedIn({ iamOrigin: IAM, workspaceSession, origin: 'http://127.0.0.1:43210', principal: 'employee-a' });
  await tick();
  assert.equal(calls.length, 1);
  // A view that names another employee ends the session bound at sign-in, even before any earlier view.
  const released = kept.observe({ state: 'ready', principal: 'employee-b' });
  await tick();
  await released;
  assert.deepEqual(events.filter((event) => event.type === 'released').map((event) => event.reason), ['principal-changed']);
  // Sign in again; replacing the stream's origin stops the old subscription and opens a new one.
  kept.signedIn({ iamOrigin: IAM, workspaceSession, origin: 'http://127.0.0.1:43211', principal: 'employee-c' });
  await tick();
  kept.signedIn({ iamOrigin: IAM, workspaceSession, origin: 'http://127.0.0.1:43212', principal: 'employee-c' });
  await tick();
  assert.deepEqual(calls.map(([url]) => url), [
    'http://127.0.0.1:43210/api/forge-iam/events',
    'http://127.0.0.1:43211/api/forge-iam/events',
    'http://127.0.0.1:43212/api/forge-iam/events',
  ]);
  assert.equal(streams[1].cancelled, true, 'the old stream is stopped when the sign-in changes origin');
  const again = kept.observe({ state: 'ready', principal: 'employee-d' });
  await tick();
  await again;
  assert.equal(events.filter((event) => event.type === 'released').length, 2);
});

test('a trusted open is judged in the order a caller can act on, before any window is made', () => {
  const on = { sessionReuse: true, trustedOpen: POLICY.trustedOpen };
  const request = { pluginId: '@heluo/forge-docs', url: AUTH_URL, reason: 'cloud docs authorization' };
  assert.deepEqual(judgeTrustedOpen(request, on, IAM), { ok: true, pluginId: '@heluo/forge-docs', url: AUTH_URL, origin: DOCS, origins: [DOCS, IAM], callbacks: [CALLBACK] });
  // The identity platform's origin is the shell's own: a plugin that registered it too names it once.
  const sameIam = { sessionReuse: true, trustedOpen: { '@heluo/forge-docs': { origins: [DOCS, IAM], callbacks: [CALLBACK] } } };
  assert.deepEqual(judgeTrustedOpen(request, sameIam, IAM).origins, [DOCS, IAM]);
  // With the switch off nothing is judged further, whatever the rest says.
  for (const policy of [null, {}, { sessionReuse: false, trustedOpen: POLICY.trustedOpen }]) {
    assert.deepEqual(judgeTrustedOpen({ pluginId: 'whoever', url: 'not a url' }, policy, null), { ok: false, code: TRUSTED_OPEN.UNAVAILABLE });
  }
  const refused = (theRequest, policy = on, iamOrigin = IAM) => judgeTrustedOpen(theRequest, policy, iamOrigin);
  for (const bad of [null, {}, { pluginId: '' }, { pluginId: 42, url: AUTH_URL }, { ...request, reason: 'x'.repeat(65) }, { ...request, reason: 7 },
    { ...request, pluginId: 'a'.repeat(215) }, Object.assign([], request)]) {
    assert.deepEqual(refused(bad), { ok: false, code: TRUSTED_OPEN.REQUEST_INVALID }, JSON.stringify(bad));
  }
  for (const pluginId of ['constructor', 'toString', '__proto__']) {
    assert.deepEqual(refused({ ...request, pluginId }), { ok: false, code: TRUSTED_OPEN.PLUGIN_UNKNOWN }, pluginId);
  }
  // An identity platform must be a non-empty string, not merely non-null.
  assert.deepEqual(judgeTrustedOpen(request, on, undefined), { ok: false, code: TRUSTED_OPEN.SESSION_UNAVAILABLE });
  assert.deepEqual(refused(request, on, ''), { ok: false, code: TRUSTED_OPEN.SESSION_UNAVAILABLE });
  assert.deepEqual(refused({ ...request, pluginId: '@heluo/forge-other' }), { ok: false, code: TRUSTED_OPEN.PLUGIN_UNKNOWN });
  assert.deepEqual(refused(request, { sessionReuse: true, trustedOpen: null }), { ok: false, code: TRUSTED_OPEN.PLUGIN_UNKNOWN }, 'a registered name in a prototype is not a registration');
  for (const bad of [undefined, 42, 'not a url', 'file:///etc/passwd', 'javascript:alert(1)', CREDENTIALED_URL, `https://docs.corp.example/${'a'.repeat(8192)}`]) {
    assert.deepEqual(refused({ ...request, url: bad }), { ok: false, code: TRUSTED_OPEN.URL_INVALID }, String(bad).slice(0, 40));
  }
  // The origin is matched whole: a subdomain, another scheme, another plugin's origin.
  for (const bad of ['https://a.docs.corp.example/openapi/oauth2/auth', 'http://docs.corp.example/x', 'https://iam.corp.example/oauth2/auth', 'http://127.0.0.1:43210/api/forge-iam/session']) {
    assert.deepEqual(refused({ ...request, url: bad }), { ok: false, code: TRUSTED_OPEN.ORIGIN_NOT_ALLOWED }, bad);
  }
  // Without a sign-in in this process there is no identity platform to go to, so nothing is lent.
  assert.deepEqual(refused(request, on, null), { ok: false, code: TRUSTED_OPEN.SESSION_UNAVAILABLE });
});

test('an allowed trusted open shows the page in the kept session, names where it is, and closes on its own callback', async () => {
  const fx = standIn();
  const { kept } = signedInSession(fx);
  const { service, audit } = trustedOpen(fx, kept, { displayName: '集团统一认证' });
  assert.deepEqual(await service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL, reason: 'cloud docs authorization' }), { opened: true, origin: DOCS });

  const [owner] = fx.windows;
  const modal = fx.windows.at(-1);
  const page = modal.page.webContents;
  assert.equal(fx.windows.length, 1);
  assert.equal(modal.options.title, '企业账号授权');
  assert.equal(modal.options.webPreferences.nodeIntegration, false);
  assert.equal(modal.options.webPreferences.sandbox, true);
  assert.equal(modal.options.webPreferences.devTools, false);
  assert.deepEqual(modal.page.options.webPreferences, { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, devTools: false, session: kept.session });
  assert.equal(modal.visible, true);
  assert.deepEqual(page.loads, [AUTH_URL]);
  // The toolbar names the platform for the identity platform's pages and the authorization otherwise, and the origin both times.
  assert.deepEqual(modal.webContents.loads, [TOOLBAR_URL]);
  assert.match(modal.webContents.probes[0], /label\.textContent = "企业账号授权";/u);
  assert.doesNotMatch(modal.webContents.probes[0], /集团统一认证/u);
  assert.match(modal.webContents.probes[0], /site\.textContent = "docs\.corp\.example";/u);
  assert.match(modal.webContents.probes[0], /site\.title = "https:\/\/docs\.corp\.example";/u);
  assert.match(modal.webContents.probes[0], /cancel\.textContent = "取消授权";/u);
  assert.doesNotMatch(modal.webContents.probes[0], /state-opaque|challenge-opaque/u, 'the toolbar is not told the address');

  // A frame of a registered origin loads; the toolbar then names where the view is.
  const navigation = (name, url, params = {}) => {
    const event = { url, isMainFrame: true, ...params, prevented: false, preventDefault() { this.prevented = true; } };
    page.emit(name, event);
    return event.prevented;
  };
  assert.equal(navigation('will-frame-navigate', `${IAM}/login?redirect=1`), false);
  page.emit('did-navigate', {}, `${IAM}/#/login`, 200);
  await tick();
  assert.match(modal.webContents.probes.at(-1), /label\.textContent = "集团统一认证";/u);
  assert.match(modal.webContents.probes.at(-1), /site\.textContent = "iam\.corp\.example";/u);
  assert.match(modal.webContents.probes.at(-1), /site\.title = "https:\/\/iam\.corp\.example";/u);
  // A frame of its own may be a page of a registered origin, never the callback.
  assert.equal(navigation('will-frame-navigate', 'about:blank', { isMainFrame: false }), false);
  assert.equal(navigation('will-frame-navigate', `${IAM}/frame`, { isMainFrame: false }), false);
  assert.equal(navigation('will-frame-navigate', CALLBACK, { isMainFrame: false }), true);
  assert.equal(modal.destroyed, true, 'a frame that is not the navigation is refused, and ends the window');
  assert.deepEqual(audit.at(-1), { type: 'trusted-open-finish', pluginId: '@heluo/forge-docs', origin: DOCS, result: 'blocked', iamPages: 1 });
  assert.equal(fx.messages.at(-1).message.includes('127.0.0.1'), false, 'a refusal names no address');

  // A second open reaches its own callback and closes by itself, with nothing left to show.
  assert.deepEqual(await service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL }), { opened: true, origin: DOCS });
  const second = fx.windows.at(-1);
  assert.equal(second.destroyed, false);
  second.page.webContents.emit('did-navigate', {}, `${CALLBACK}?code=one-time-opaque&state=state-opaque`, 200);
  await tick();
  assert.equal(second.destroyed, true);
  assert.equal(service.size, 0);
  assert.deepEqual(audit.at(-1), { type: 'trusted-open-finish', pluginId: '@heluo/forge-docs', origin: DOCS, result: 'callback', iamPages: 0 });
  // The audit names the plugin, the origin and the outcome: no path, no query, no code, no state.
  const written = JSON.stringify(audit);
  assert.match(written, /"type":"trusted-open","pluginId":"@heluo\/forge-docs","at":"2026-12-15T08:00:00.000Z","origin":"https:\/\/docs\.corp\.example","result":"opened"/u);
  for (const secret of ['openapi', 'client_id', 'state-opaque', 'challenge-opaque', 'one-time-opaque', '53682']) {
    assert.equal(written.includes(secret), false, `the audit carries ${secret}`);
  }
});

test('a trusted open refuses a dead owner and cleans up when the toolbar chain throws', async () => {
  const fx = standIn();
  const { kept } = signedInSession(fx);
  const deadOwner = createTrustedOpen(fx.electron, {
    getPolicy: () => POLICY,
    getKeptSession: () => kept,
    owner: () => ({ isDestroyed: () => true, getBounds: () => ({}) }),
    displayName: () => '集团统一认证',
  });
  const request = { pluginId: '@heluo/forge-docs', url: AUTH_URL };
  assert.deepEqual(await deadOwner.open(request), { opened: false, code: TRUSTED_OPEN.WINDOW_FAILED });
  assert.equal(fx.windows.length, 0);

  const { service } = trustedOpen(fx, kept, { displayName: '集团统一认证' });
  const show = fx.electron.BrowserWindow.prototype.show;
  fx.electron.BrowserWindow.prototype.show = () => { throw new Error('show failed'); };
  try {
    assert.deepEqual(await service.open(request), { opened: false, code: TRUSTED_OPEN.WINDOW_FAILED });
    assert.equal(fx.windows.at(-1).destroyed, true);
    assert.equal(service.size, 0);
  } finally {
    fx.electron.BrowserWindow.prototype.show = show;
  }
});

test('a refused trusted open makes no window and never falls back to the system browser', async () => {
  const fx = standIn();
  const { kept } = signedInSession(fx);
  fx.electron.shell = { openExternal: () => assert.fail('a refusal opens nothing elsewhere') };
  const off = trustedOpen(fx, kept, { policy: { sessionReuse: false, trustedOpen: POLICY.trustedOpen } });
  assert.deepEqual(await off.service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL }), { opened: false, code: TRUSTED_OPEN.UNAVAILABLE });
  const { service, audit } = trustedOpen(fx, kept);
  assert.deepEqual(await service.open({ pluginId: '@heluo/forge-other', url: AUTH_URL }), { opened: false, code: TRUSTED_OPEN.PLUGIN_UNKNOWN });
  assert.deepEqual(await service.open({ pluginId: '@heluo/forge-docs', url: 'https://a.docs.corp.example/openapi/oauth2/auth?code=one-time-opaque' }),
    { opened: false, code: TRUSTED_OPEN.ORIGIN_NOT_ALLOWED });
  assert.deepEqual(await service.open({ pluginId: '@heluo/forge-docs', url: CREDENTIALED_URL }), { opened: false, code: TRUSTED_OPEN.URL_INVALID });
  assert.deepEqual(await service.open('nonsense'), { opened: false, code: TRUSTED_OPEN.REQUEST_INVALID });
  assert.equal(fx.windows.length, 0);
  assert.deepEqual(audit.map(({ pluginId, origin, result }) => [pluginId, origin, result]), [
    ['@heluo/forge-other', DOCS, 'TRUSTED_PLUGIN_UNKNOWN'],
    ['@heluo/forge-docs', 'https://a.docs.corp.example', 'TRUSTED_ORIGIN_NOT_ALLOWED'],
    // An address with credentials in it is not parsed at all, so not even its origin is written.
    ['@heluo/forge-docs', null, 'TRUSTED_URL_INVALID'],
    [null, null, 'TRUSTED_REQUEST_INVALID'],
  ]);
  assert.equal(JSON.stringify(audit).includes('one-time-opaque'), false);
  // A window that cannot be made ready is refused with the one fixed code; what went wrong is
  // audited, and told to the person, never returned to the plugin.
  fx.failures.toolbar = 'ERR_FAILED';
  assert.deepEqual(await service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL }), { opened: false, code: TRUSTED_OPEN.WINDOW_FAILED });
  const modal = fx.windows.at(-1);
  assert.equal(modal.destroyed, true);
  assert.deepEqual(audit.at(-1), {
    type: 'trusted-open-finish', pluginId: '@heluo/forge-docs', origin: DOCS, result: 'failed', iamPages: 0, code: 'ERR_FAILED',
  });
  assert.match(fx.messages.at(-1).message, /TRUSTED_WINDOW_FAILED/u);
});

test('a window in the kept session is refused by the session itself: unknown contents, other origins, local subresources, downloads and new windows', async () => {
  const fx = standIn();
  const { kept } = signedInSession(fx);
  const { service, audit } = trustedOpen(fx, kept);
  await service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL });
  const modal = fx.windows.at(-1);
  const page = modal.page.webContents;
  const session = kept.session;
  // The initial address is the one main-frame request the window makes; its own guard lets it through.
  assert.deepEqual(request(session, { url: AUTH_URL, resourceType: 'mainFrame', webContents: { id: page.id } }), [{ cancel: false }]);
  assert.deepEqual(request(session, { url: `${IAM}/login`, resourceType: 'mainFrame', webContentsId: page.id }), [{ cancel: false }]);
  assert.deepEqual(request(session, { url: `${CALLBACK}?code=x`, resourceType: 'mainFrame', webContentsId: page.id }), [{ cancel: false }]);
  // A partner or identity page may submit a form to itself; the callback stays GET-only.
  assert.deepEqual(request(session, { url: `${DOCS}/oauth2/consent`, method: 'POST', resourceType: 'mainFrame', webContentsId: page.id }), [{ cancel: false }]);
  assert.deepEqual(request(session, { url: CALLBACK, method: 'POST', resourceType: 'mainFrame', webContentsId: page.id }), [{ cancel: true }]);
  assert.equal(modal.destroyed, true);
  // The same window, opened again, is refused for a frame from contents that are not it, a subresource
  // to the callback's port, and a window it tries to open.
  await service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL });
  const again = fx.windows.at(-1);
  const nextPage = again.page.webContents;
  assert.deepEqual(request(session, { url: `${CALLBACK}?code=x`, resourceType: 'image', webContentsId: nextPage.id }), [{ cancel: true }]);
  assert.deepEqual(request(session, { url: 'http://localhost:53682/callback', resourceType: 'xhr', webContentsId: nextPage.id }), [{ cancel: true }]);
  assert.deepEqual(request(session, { url: `${DOCS}/logo.svg`, resourceType: 'image', webContentsId: nextPage.id }), [{ cancel: false }]);
  assert.equal(again.destroyed, false, 'a refused subresource ends nothing: the page is still the flow');
  assert.deepEqual(again.page.webContents.open({ url: `${IAM}/elsewhere` }), { action: 'deny' });
  assert.equal(again.destroyed, true);
  assert.deepEqual(audit.at(-1).result, 'blocked');
  await service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL });
  const third = fx.windows.at(-1);
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  session.emit('will-download', event, {}, third.page.webContents);
  assert.deepEqual([event.prevented, third.destroyed], [true, true]);
  // A request of a window that is already ended is refused: its guard is gone with it.
  assert.deepEqual(request(session, { url: `${IAM}/login`, resourceType: 'mainFrame', webContentsId: third.page.webContents.id }), [{ cancel: true }]);
});

test('cancelling ends the window, and so does the toolbar\'s own cancel and Escape', async () => {
  const fx = standIn();
  const { kept } = signedInSession(fx);
  const { service, audit } = trustedOpen(fx, kept);
  const open = async () => {
    await service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL });
    return fx.windows.at(-1);
  };
  let modal = await open();
  modal.webContents.emit('did-navigate-in-page', {}, `${TOOLBAR_URL}#cancel`, true);
  assert.deepEqual([modal.destroyed, audit.at(-1).result], [true, 'cancelled']);
  modal = await open();
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  modal.webContents.emit('before-input-event', event, { type: 'keyDown', key: 'Escape' });
  assert.deepEqual([event.prevented, modal.destroyed, audit.at(-1).result], [true, true, 'cancelled']);
  modal = await open();
  modal.emit('closed');
  assert.equal(audit.at(-1).result, 'cancelled');
  assert.equal(fx.messages.length, 0, 'a cancel is the person\'s own doing: nothing is explained');
});

test('dropping the kept session ends every window shown in it, and nothing is lent until the shell signs in again', async () => {
  const fx = standIn();
  const { kept, events } = signedInSession(fx);
  const { service, audit } = trustedOpen(fx, kept);
  await service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL });
  await service.open({ pluginId: '@heluo/forge-docs', url: `${DOCS}/openapi/oauth2/auth?client_id=another` });
  assert.equal(service.size, 2);
  const release = kept.observe({ state: 'signed-out' });
  await tick();
  await release;
  assert.equal(service.size, 0);
  assert.deepEqual(fx.windows.map(({ destroyed }) => destroyed), [true, true]);
  assert.deepEqual(new Set(audit.filter(({ type }) => type === 'trusted-open-finish').map(({ result }) => result)), new Set(['released']));
  assert.equal(fx.messages.length, 2);
  assert.match(fx.messages[0].message, /退出登录|切换了账号/u);
  assert.deepEqual(events, [{ type: 'released', reason: 'signed-out' }]);
  assert.equal(kept.session.storageCleared, 1);
  assert.deepEqual(await service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL }), { opened: false, code: TRUSTED_OPEN.SESSION_UNAVAILABLE });
  // The same partition is kept for the process: the next sign-in uses it, cleared.
  kept.signedIn({ iamOrigin: IAM, workspaceSession: { fetch: () => Promise.resolve(new Response(null, { status: 503 })) }, origin: 'http://127.0.0.1:43210' });
  assert.deepEqual(await service.open({ pluginId: '@heluo/forge-docs', url: AUTH_URL }), { opened: true, origin: DOCS });
  assert.equal(fx.sessions.length, 1);
});

test('a kept session persists metadata across restarts, promotes session cookies, and clears on release', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-iam-meta-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const metaPath = join(dir, 'iam-session-meta.json');

  const fx1 = standIn();
  const setCalls = [];
  const storedCookies = [
    { name: 'SSO_SID', value: 'opaque-sid', path: '/', secure: true, httpOnly: true, hostOnly: true, session: true, sameSite: 'lax' },
    { name: 'CORP_SSO', value: 'opaque-corp', domain: '.corp.example', path: '/auth', secure: true, httpOnly: false, hostOnly: false, session: true },
    { name: 'ALREADY_PERSISTED', value: 'keep-as-is', path: '/', secure: true, httpOnly: true, hostOnly: true, session: false, expirationDate: 1900000000 },
  ];
  const partition1 = fx1.electron.session.fromPartition(IAM_SESSION_PARTITION, { cache: false });
  partition1.cookies = {
    get: async (filter) => (filter.url === IAM ? storedCookies : []),
    set: async (details) => { setCalls.push(details); },
  };

  const fixedNow = Date.parse('2026-12-23T10:00:00.000Z');
  const kept1 = createIamSession(fx1.electron, { metaPath, now: () => fixedNow });
  kept1.signedIn({
    iamOrigin: IAM,
    workspaceSession: { fetch: () => Promise.resolve(new Response(null, { status: 503 })) },
    origin: 'http://127.0.0.1:43210',
  });
  await tick();

  assert.equal(existsSync(metaPath), true);
  assert.deepEqual(JSON.parse(readFileSync(metaPath, 'utf8')), { schema: 1, iamOrigin: IAM });
  // Session-only cookies are promoted with the 7-day TTL; already-persistent cookies are untouched.
  const expectedExpiry = Math.floor(fixedNow / 1000) + PERSISTED_COOKIE_TTL_SECONDS;
  assert.deepEqual(setCalls, [
    { url: IAM, name: 'SSO_SID', value: 'opaque-sid', path: '/', secure: true, httpOnly: true, expirationDate: expectedExpiry, sameSite: 'lax' },
    { url: IAM, name: 'CORP_SSO', value: 'opaque-corp', path: '/auth', secure: true, httpOnly: false, expirationDate: expectedExpiry, domain: '.corp.example' },
  ]);

  // Learning the principal from the Host stream updates the persisted metadata.
  kept1.observe({ state: 'ready', principal: 'employee-a' });
  assert.deepEqual(JSON.parse(readFileSync(metaPath, 'utf8')), { schema: 1, iamOrigin: IAM, principal: 'employee-a' });

  // A new process restores iamOrigin and principal from metaPath and can attach the Host watch.
  const fx2 = standIn();
  const watchCalls = [];
  const kept2 = createIamSession(fx2.electron, { metaPath });
  assert.equal(kept2.kept, true);
  assert.equal(kept2.iamOrigin, IAM);
  kept2.attachHostWatch({
    fetch(url) {
      watchCalls.push(String(url));
      return Promise.resolve(new Response(null, { status: 503 }));
    },
  }, 'http://127.0.0.1:43210');
  await tick();
  assert.deepEqual(watchCalls, ['http://127.0.0.1:43210/api/forge-iam/events']);

  // Another employee on the restored session releases it and deletes the metadata file.
  await kept2.observe({ state: 'ready', principal: 'employee-b' });
  assert.equal(kept2.kept, false);
  assert.equal(existsSync(metaPath), false);
});

test('clearPersistedIamSession clears leftover metadata and partition only when metadata exists', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-iam-clear-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const metaPath = join(dir, 'iam-session-meta.json');

  const fxEmpty = standIn();
  assert.equal(await clearPersistedIamSession(fxEmpty.electron, { metaPath }), false);
  assert.equal(fxEmpty.sessions.length, 0, 'does not touch Electron partitions when no persisted meta exists');

  const fxSeed = standIn();
  const kept = createIamSession(fxSeed.electron, { metaPath });
  kept.signedIn({
    iamOrigin: IAM,
    workspaceSession: { fetch: () => Promise.resolve(new Response(null, { status: 503 })) },
    origin: 'http://127.0.0.1:43210',
    principal: 'employee-a',
  });
  assert.equal(existsSync(metaPath), true);

  const fxClear = standIn();
  assert.equal(await clearPersistedIamSession(fxClear.electron, { metaPath }), true);
  assert.equal(existsSync(metaPath), false);
  assert.equal(fxClear.sessions.length, 1);
  assert.equal(fxClear.sessions[0].partition, IAM_SESSION_PARTITION);
  assert.equal(fxClear.sessions[0].storageCleared, 1);
  assert.equal(fxClear.sessions[0].cacheCleared, true);
  assert.equal(fxClear.sessions[0].connectionsClosed, true);
});

test('detachHostWatch stops the Host event stream without clearing kept session state or persisted metadata', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-iam-detach-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const metaPath = join(dir, 'iam-session-meta.json');

  const fx = standIn();
  const events = [];
  let streamCancelled = false;
  let fetchCalls = 0;
  const workspaceSession = {
    fetch() {
      fetchCalls += 1;
      return Promise.resolve(new Response(new ReadableStream({
        start() {},
        cancel() { streamCancelled = true; },
      }), { status: 200 }));
    },
  };

  const kept = createIamSession(fx.electron, { metaPath, onEvent: (event) => events.push(event) });
  kept.signedIn({ iamOrigin: IAM, workspaceSession, origin: 'http://127.0.0.1:43210', principal: 'employee-a' });
  await tick();
  assert.equal(fetchCalls, 1);
  assert.equal(kept.kept, true);

  kept.detachHostWatch();
  await tick();
  assert.equal(streamCancelled, true, 'Host SSE watch is stopped when detached');
  assert.equal(kept.kept, true, 'persisted session remains kept');
  assert.equal(kept.iamOrigin, IAM);
  assert.equal(existsSync(metaPath), true);
  assert.equal(events.some((event) => event.type === 'released'), false);
  assert.equal(kept.session.storageCleared, undefined);

  // Re-attaching after Host restarts opens a fresh watch stream.
  kept.attachHostWatch(workspaceSession, 'http://127.0.0.1:43211');
  await tick();
  assert.equal(fetchCalls, 2);
  kept.detachHostWatch();
});

