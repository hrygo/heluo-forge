/**
 * The Coremail connection window: the one address it opens, the isolated
 * session it runs in, what it refuses, how it closes itself and how it hands
 * the main window back. Driven through the Electron stand-in.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createDesktopCoremailConnect } from '../src/coremail-connect.mjs';
import { isCoremailConnectTarget } from '../src/navigation.mjs';
import { fakeElectron, tick } from './helpers/fake-electron.mjs';

const HASH = 'a'.repeat(64);
const ORIGIN = 'http://127.0.0.1:30810';
const CONNECT = `${ORIGIN}/coremail/connect#${HASH}`;

function harness(t) {
  const fx = fakeElectron();
  const events = [];
  const owner = new fx.electron.BrowserWindow({ width: 1200, height: 800 });
  const modal = createDesktopCoremailConnect(fx.electron, {
    platform: 'darwin',
    onEvent: (event) => events.push(event),
  });
  t.after(() => modal.cancel());
  return { fx, owner, modal, events };
}

const eventOf = () => {
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  return event;
};

test('the managed connect page is one exact loopback address', () => {
  assert.equal(isCoremailConnectTarget(CONNECT), true);
  assert.equal(isCoremailConnectTarget(`http://127.0.0.1/coremail/connect#${HASH}`), false, 'no port');
  assert.equal(isCoremailConnectTarget(`${ORIGIN}/coremail/connect?next=1#${HASH}`), false, 'query string');
  assert.equal(isCoremailConnectTarget(`${ORIGIN}/coremail/connect#${'a'.repeat(63)}`), false, 'short hash');
  assert.equal(isCoremailConnectTarget(`https://127.0.0.1:30810/coremail/connect#${HASH}`), false, 'not http');
  assert.equal(isCoremailConnectTarget(`http://mail.corp.example:30810/coremail/connect#${HASH}`), false, 'not loopback');
});

test('the connection window keeps its own empty session and refuses what it does not need', async (t) => {
  const { fx, owner, modal, events } = harness(t);
  assert.equal(modal.open({ owner, url: CONNECT }), true);
  await tick();
  const window = fx.windows.at(-1);
  const [partition] = fx.sessions;
  assert.equal(window.options.parent, owner);
  assert.deepEqual(window.options.webPreferences, {
    session: partition, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, devTools: false,
  });
  assert.ok(!partition.partition.startsWith('persist:'), 'the session never outlives the window');
  assert.deepEqual(partition.options, { cache: false });

  const answers = [];
  partition.request({}, 'media', (value) => answers.push(value));
  assert.deepEqual(answers, [false]);
  assert.equal(partition.check({}, 'media'), false);
  assert.equal(partition.device({}, 'usb'), false);
  const download = eventOf();
  partition.emit('will-download', download);
  assert.equal(download.prevented, true);

  const decision = (resourceType, method, url) => {
    let decided;
    partition.webRequest.beforeRequest({ resourceType, method, url }, (value) => { decided = value; });
    return decided;
  };
  assert.deepEqual(decision('mainFrame', 'GET', CONNECT), { cancel: false });
  assert.deepEqual(decision('mainFrame', 'GET', `${ORIGIN}/coremail/other`), { cancel: true });
  assert.deepEqual(decision('subFrame', 'GET', `${ORIGIN}/coremail/connect#${HASH}`), { cancel: true });
  assert.deepEqual(decision('xhr', 'GET', 'http://127.0.0.1:9999/other-service'), { cancel: true });
  assert.deepEqual(decision('xhr', 'GET', `${ORIGIN}/api/state`), { cancel: false });
  assert.deepEqual(decision('websocket', 'GET', 'ws://127.0.0.1:9999/socket'), { cancel: true },
    'a socket to another local service is refused');
  assert.deepEqual(decision('websocket', 'GET', 'ws://svc:secret@127.0.0.1:9999/socket'), { cancel: true },
    'embedded credentials do not hide a local destination');
  assert.deepEqual(decision('websocket', 'GET', `${ORIGIN.replace('http', 'ws')}/socket`), { cancel: false });
  assert.deepEqual(decision('websocket', 'GET', 'wss://mail.corp.example/socket'), { cancel: false });

  const { webContents } = window;
  const navigation = eventOf();
  webContents.emit('will-frame-navigate', navigation, 'https://evil.example/');
  assert.equal(navigation.prevented, true);
  const inPage = eventOf();
  webContents.emit('will-frame-navigate', inPage, `${ORIGIN}/coremail/connect#${'b'.repeat(64)}`);
  assert.equal(inPage.prevented, false, 'the page may move within itself');
  const redirect = eventOf();
  webContents.emit('will-redirect', redirect, `${ORIGIN}/coremail/callback`);
  assert.equal(redirect.prevented, true);

  owner.focus = () => { owner.focused = true; };
  owner.focused = false;
  webContents.emit('did-navigate-in-page', {}, `${ORIGIN}/coremail/connect#heluo-coremail-done`, true);
  await tick();
  assert.equal(window.destroyed, true);
  assert.equal(owner.focused, true, 'the main window takes the focus back');
  assert.deepEqual(events.at(-1), { type: 'closed', reason: 'completed' });
  assert.equal(partition.connectionsClosed, true);
  assert.equal(partition.storageCleared, true);
  assert.equal(partition.cacheCleared, true);
  assert.equal(partition.webRequest.beforeRequest, null);
});

test('Escape closes the window and the main window takes the focus back', async (t) => {
  const { fx, owner, modal, events } = harness(t);
  modal.open({ owner, url: CONNECT });
  await tick();
  const window = fx.windows.at(-1);
  owner.focused = false;
  const input = eventOf();
  window.webContents.emit('before-input-event', input, { type: 'keyDown', key: 'Escape' });
  assert.equal(input.prevented, true);
  assert.equal(window.destroyed, true);
  assert.equal(owner.focused, true);
  assert.deepEqual(events.at(-1), { type: 'closed', reason: 'cancelled' });
});

test('closing the window by hand also gives the focus back', async (t) => {
  const { fx, owner, modal, events } = harness(t);
  modal.open({ owner, url: CONNECT });
  await tick();
  const window = fx.windows.at(-1);
  owner.focused = false;
  window.close();
  await tick();
  assert.equal(owner.focused, true);
  assert.deepEqual(events.at(-1), { type: 'closed', reason: 'window-closed' });
});

test('a page that cannot load is reported by code and closes the window', async (t) => {
  const { fx, owner, modal, events } = harness(t);
  modal.open({ owner, url: CONNECT });
  await tick();
  const window = fx.windows.at(-1);
  window.webContents.emit('did-fail-load', {}, -105, 'NAME_NOT_RESOLVED', CONNECT, true);
  await tick();
  assert.equal(window.destroyed, true);
  assert.deepEqual(events.filter((event) => event.type === 'load-failed'), [{ type: 'load-failed', code: 'NET_-105' }]);
});

test('an inexact address opens nothing, and a second address replaces the first window', async (t) => {
  const { fx, owner, modal, events } = harness(t);
  assert.equal(modal.open({ owner, url: `${ORIGIN}/coremail/connect?next=1#${HASH}` }), false);
  assert.equal(fx.windows.length, 1, 'no window for an address the shell does not own');
  assert.deepEqual(events, [{ type: 'rejected', reason: 'invalid-target' }]);

  assert.equal(modal.open({ owner, url: CONNECT }), true);
  await tick();
  const first = fx.windows.at(-1);
  assert.equal(modal.open({ owner, url: `${ORIGIN}/coremail/connect#${'c'.repeat(64)}` }), true);
  await tick();
  assert.equal(first.destroyed, true, 'only one connection window is open at a time');
  assert.deepEqual(events.find((event) => event.type === 'closed'), { type: 'closed', reason: 'superseded' });
  assert.equal(fx.sessions.length, 2, 'each attempt gets its own session');
  assert.notEqual(fx.sessions[0].partition, fx.sessions[1].partition);
});
