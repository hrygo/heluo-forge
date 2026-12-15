/**
 * The channel between the desktop shell and the Host's base, end to end: the
 * two ends are declared apart (the shell has no dependency on a package, the
 * base cannot import from the shell), so they are held to each other here. The
 * shell's end answers what the base's end sends, through a stand-in for the
 * child's IPC handle, and every refusal the shell can give is one the base knows.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { IAM_CHANNEL, createIamChannel } from '../services/forge-desktop/src/iam-channel.mjs';
import { TRUSTED_OPEN } from '../services/forge-desktop/src/trusted-open-codes.mjs';
import { DESKTOP_CHANNEL, THROWN_FOR_SHELL, createDesktopChannel, mountDesktopChannel } from '../packages/forge-core-iam/src/desktop-channel.mjs';

const ASK = Object.freeze({ pluginId: '@heluo/forge-docs', url: 'https://docs.corp.example/openapi/oauth2/auth?state=state-opaque', reason: 'cloud docs' });
const PRINCIPAL = Object.freeze({ issuer: 'https://iam.corp.example', subject: 'emp-10086' });

/** The child's IPC handle as the shell holds it, and the process as the Host holds it: two ends of one pipe. */
function pipe() {
  const hostProcess = Object.assign(new EventEmitter(), { connected: true, channel: { unref() {} } });
  const childHandle = Object.assign(new EventEmitter(), { connected: true });
  hostProcess.send = (message, callback) => {
    // A message takes a tick to arrive, as it does over the real handle.
    setImmediate(() => { if (childHandle.connected) childHandle.emit('message', message); });
    callback?.(null);
  };
  childHandle.send = (message, callback) => {
    setImmediate(() => { if (hostProcess.connected) hostProcess.emit('message', message); });
    callback?.(null);
  };
  return {
    hostProcess, childHandle,
    close() {
      // As when either end goes away: the other is told, after its last message.
      setImmediate(() => {
        hostProcess.connected = false;
        childHandle.connected = false;
        hostProcess.emit('disconnect');
        childHandle.emit('disconnect');
      });
    },
  };
}

test('the two ends name one channel, and every refusal the shell gives is one the base throws', () => {
  assert.equal(DESKTOP_CHANNEL, IAM_CHANNEL);
  assert.equal(DESKTOP_CHANNEL, 'heluo-desktop-iam/1');
  assert.deepEqual(Object.keys(THROWN_FOR_SHELL).sort(), Object.values(TRUSTED_OPEN).sort());
  for (const thrown of new Set(Object.values(THROWN_FOR_SHELL))) assert.match(thrown, /^IAM_TRUSTED_OPEN_[A-Z_]+$/u);
});

test('what the base sends the shell answers, through the handle, with the fact and the origin or one fixed refusal', async () => {
  const { hostProcess, childHandle, close } = pipe();
  const asks = [];
  const shell = createIamChannel();
  shell.serve(async (request) => {
    asks.push(request);
    return request.url.startsWith('https://docs.corp.example/')
      ? { opened: true, origin: 'https://docs.corp.example' }
      : { opened: false, code: TRUSTED_OPEN.ORIGIN_NOT_ALLOWED };
  });
  shell.attach(childHandle);
  const base = createDesktopChannel({ ipc: hostProcess, desktop: true, getPrincipal: () => PRINCIPAL });
  hostProcess.on('message', base.receive);

  assert.deepEqual(await base.openTrusted(ASK), { opened: true, origin: 'https://docs.corp.example' });
  // The shell is asked for exactly the three fields the plugin gave, whatever else the plugin handed in.
  assert.deepEqual(asks, [{ pluginId: ASK.pluginId, url: ASK.url, reason: ASK.reason }]);
  await assert.rejects(
    () => base.openTrusted({ ...ASK, url: 'https://other.corp.example/openapi/oauth2/auth', cookie: 'must-not-travel' }),
    (error) => error.code === 'IAM_TRUSTED_OPEN_NOT_ALLOWED' && error.name === 'IamError',
  );
  assert.equal(asks.length, 2);
  assert.equal(JSON.stringify(asks).includes('must-not-travel'), false);
  // A shell that has nothing to serve yet lends nothing; the plugin that asked is told so.
  const { hostProcess: later, childHandle: handle, close: closeLater } = pipe();
  const unassembled = createIamChannel();
  unassembled.attach(handle);
  let unload = () => {};
  const mounted = mountDesktopChannel({ effect(fn) { unload = fn(); return unload; } }, {
    desktop: true, ipc: later, getPrincipal: () => PRINCIPAL,
  });
  await assert.rejects(() => mounted.openTrusted(ASK), (error) => error.code === 'IAM_TRUSTED_OPEN_UNAVAILABLE');
  // The shell going away ends an ask that is waiting, on the base's side, and ends the listening.
  const cut = mounted.openTrusted(ASK);
  closeLater();
  await assert.rejects(() => cut, (error) => error.code === 'IAM_TRUSTED_OPEN_UNAVAILABLE');
  assert.equal(later.listenerCount('message'), 0);
  close();
  unload();
});

test('an open the shell cannot make is answered with the one code, and the error itself stays in the shell', async () => {
  const { hostProcess, childHandle, close } = pipe();
  const told = [];
  const shell = createIamChannel({ onEvent: (event) => told.push(event) });
  shell.serve(async () => { throw new Error('synthetic-secret-detail'); });
  shell.attach(childHandle);
  const base = createDesktopChannel({ ipc: hostProcess, desktop: true, getPrincipal: () => PRINCIPAL });
  hostProcess.on('message', base.receive);
  await assert.rejects(() => base.openTrusted(ASK), (error) => {
    assert.equal(error.code, 'IAM_TRUSTED_OPEN_FAILED');
    assert.equal(error.message.includes('synthetic-secret-detail'), false);
    return true;
  });
  assert.deepEqual(told, [{ type: 'channel-error', code: 'OPEN_FAILED' }]);
  close();
});
