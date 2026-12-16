/**
 * The desktop shell's channel in the Host: who may ask for a trusted open and
 * what reaches the shell, what the shell's answer becomes here, and what the
 * service exposes when there is no channel at all.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { createDesktopChannel, DESKTOP_CHANNEL, mountDesktopChannel, trustedOpenRefusal } from '../src/desktop-channel.mjs';
import { ERROR_STATUS } from '../src/error-contract.mjs';
import { USER_CODE_BY_INTERNAL } from '../src/gateway-failure.mjs';
import { createIamService } from '../src/service.mjs';
import { SAFE_MESSAGES, safeMessage } from '../src/service-helpers.mjs';

const ASK = Object.freeze({ pluginId: '@heluo/forge-docs', url: 'https://docs.corp.example/openapi/oauth2/auth?state=state-opaque', reason: 'cloud docs' });
const PRINCIPAL = Object.freeze({ issuer: 'https://iam.corp.example', subject: 'emp-10086' });

const refusalOf = (promise) => promise.then(
  () => assert.fail('expected a refusal'),
  (error) => error,
);

/** The shell's end as seen from here: what was sent to it, with the test answering in its place. */
function shellOn({ desktop = true, principal = PRINCIPAL, timers = fakeTimers() } = {}) {
  const ipc = Object.assign(new EventEmitter(), {
    connected: true,
    channel: { unref: () => { ipc.unrefed = true; } },
    sent: [],
    send(message, callback) {
      this.sent.push({ message, callback });
    },
  });
  const asks = [];
  const channel = createDesktopChannel({ ipc, desktop, getPrincipal: () => { asks.push('asked'); return principal; }, ...timers });
  // The channel itself only receives: listening is the mount's job, done here by hand.
  ipc.on('message', channel.receive);
  return { ipc, channel, asks, ...timers };
}

/** Timers a test fires by hand, so a timeout is an event and not a wait. */
function fakeTimers() {
  const timers = new Set();
  return {
    setTimer(fn) {
      const handle = { fn };
      timers.add(handle);
      return handle;
    },
    clearTimer(handle) {
      timers.delete(handle);
    },
    fire() {
      for (const handle of [...timers]) {
        timers.delete(handle);
        handle.fn();
      }
    },
    pending: () => timers.size,
  };
}

test('an ask is refused on this side before anything is sent: not in the shell, no confirmed employee, or not well-formed', () => {
  const refused = (overrides) => trustedOpenRefusal({ desktop: true, connected: true, principal: PRINCIPAL, request: ASK, ...overrides });
  assert.equal(refused({}), null);
  // The capability first.
  for (const overrides of [{ desktop: false }, { connected: false }, { desktop: false, principal: undefined, request: null }]) {
    assert.equal(refused(overrides), 'IAM_TRUSTED_OPEN_UNAVAILABLE', JSON.stringify(overrides));
  }
  // Then the employee: the session lent is theirs, and must be confirmed now. A request that is
  // not well-formed does not come before that.
  for (const principal of [undefined, null, 'emp-10086', 0]) {
    assert.equal(refused({ principal }), 'IAM_NOT_SIGNED_IN', String(principal));
    assert.equal(refused({ principal, request: 'nonsense' }), 'IAM_NOT_SIGNED_IN');
  }
  // Then the request.
  for (const request of [undefined, null, 'nonsense', 7, [], {}, { ...ASK, pluginId: '' }, { ...ASK, pluginId: 42 }, { ...ASK, pluginId: 'p'.repeat(215) },
    { ...ASK, url: '' }, { ...ASK, url: 42 }, { ...ASK, url: `https://docs.corp.example/${'a'.repeat(8192)}` },
    { ...ASK, reason: 7 }, { ...ASK, reason: 'r'.repeat(65) }]) {
    assert.equal(refused({ request }), 'IAM_TRUSTED_OPEN_INVALID', JSON.stringify(request)?.slice(0, 60));
  }
  // A reason is the caller's to give or leave out.
  assert.equal(refused({ request: { pluginId: ASK.pluginId, url: ASK.url } }), null);
  assert.equal(refused({ request: { ...ASK, reason: 'r'.repeat(64) } }), null);
});

test('an allowed ask carries the plugin, the address and the reason to the shell under an id of its own, and nothing else', async () => {
  const { ipc, channel } = shellOn();
  const answer = channel.openTrusted({ ...ASK, token: 'must-not-travel', cookie: 'must-not-travel' });
  await Promise.resolve();
  assert.equal(ipc.sent.length, 1);
  const { message } = ipc.sent[0];
  assert.equal(message.channel, DESKTOP_CHANNEL);
  assert.equal(message.type, 'open-trusted');
  assert.match(message.id, /^[0-9a-f-]{36}$/u);
  assert.deepEqual(Object.keys(message).sort(), ['channel', 'id', 'pluginId', 'reason', 'type', 'url']);
  assert.equal(message.pluginId, ASK.pluginId);
  assert.equal(message.url, ASK.url);
  assert.equal(message.reason, ASK.reason);
  assert.equal(JSON.stringify(message).includes('must-not-travel'), false);
  // The shell answers with the fact and the origin; nothing of the session comes back with it.
  ipc.emit('message', { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id: message.id, opened: true, origin: 'https://docs.corp.example' });
  assert.deepEqual(await answer, { opened: true, origin: 'https://docs.corp.example' });
  // A reason left out is a field left out.
  const bare = channel.openTrusted({ pluginId: ASK.pluginId, url: ASK.url });
  await Promise.resolve();
  assert.equal(Object.hasOwn(ipc.sent[1].message, 'reason'), false);
  ipc.emit('message', { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id: ipc.sent[1].message.id, opened: true, origin: 'https://docs.corp.example' });
  assert.deepEqual(await bare, { opened: true, origin: 'https://docs.corp.example' });
});

test('what the shell refused with becomes one fixed code here, and what it did not say becomes a failure', async () => {
  const { ipc, channel } = shellOn();
  const cases = [
    ['TRUSTED_OPEN_UNAVAILABLE', 'IAM_TRUSTED_OPEN_UNAVAILABLE'],
    ['TRUSTED_SESSION_UNAVAILABLE', 'IAM_TRUSTED_OPEN_UNAVAILABLE'],
    ['TRUSTED_REQUEST_INVALID', 'IAM_TRUSTED_OPEN_INVALID'],
    ['TRUSTED_URL_INVALID', 'IAM_TRUSTED_OPEN_INVALID'],
    ['TRUSTED_PLUGIN_UNKNOWN', 'IAM_TRUSTED_OPEN_PLUGIN_UNKNOWN'],
    ['TRUSTED_ORIGIN_NOT_ALLOWED', 'IAM_TRUSTED_OPEN_NOT_ALLOWED'],
    ['TRUSTED_WINDOW_FAILED', 'IAM_TRUSTED_OPEN_FAILED'],
    ['SOMETHING_ELSE', 'IAM_TRUSTED_OPEN_FAILED'],
  ];
  for (const [said, thrown] of cases) {
    const ask = channel.openTrusted(ASK);
    await Promise.resolve();
    ipc.emit('message', { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id: ipc.sent.at(-1).message.id, opened: false, code: said });
    const error = await refusalOf(ask);
    assert.equal(error.name, 'IamError');
    assert.equal(error.code, thrown, said);
    assert.equal(error.message, safeMessage(thrown), 'the message is the fixed one, whatever the shell wrote');
    assert.deepEqual(error.details, {});
  }
  // An answer that is not an answer, or not to this ask, ends it as a failure or leaves it waiting.
  for (const reply of [
    { opened: true }, { opened: 'true', origin: 'https://docs.corp.example' }, { opened: false }, { opened: false, code: 7 }, {},
  ]) {
    const ask = channel.openTrusted(ASK);
    await Promise.resolve();
    ipc.emit('message', { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id: ipc.sent.at(-1).message.id, ...reply });
    assert.equal((await refusalOf(ask)).code, 'IAM_TRUSTED_OPEN_FAILED', JSON.stringify(reply));
  }
  const waiting = channel.openTrusted(ASK);
  await Promise.resolve();
  const id = ipc.sent.at(-1).message.id;
  for (const message of [
    null, 'nonsense', { channel: 'heluo-telemetry/1', type: 'events' }, { channel: DESKTOP_CHANNEL, type: 'hello', id },
    { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id: 'another-ask', opened: true, origin: 'https://docs.corp.example' },
  ]) {
    ipc.emit('message', message);
  }
  let settled = false;
  void waiting.then(() => { settled = true; }, () => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false, 'nothing but the answer to this ask ends it');
  ipc.emit('message', { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id, opened: true, origin: 'https://docs.corp.example' });
  assert.deepEqual(await waiting, { opened: true, origin: 'https://docs.corp.example' });
  // An answer that comes twice is the first one's.
  ipc.emit('message', { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id, opened: false, code: 'TRUSTED_WINDOW_FAILED' });
});

test('an ask nobody answers in time, or whose message could not be sent, is refused once and never answered later', async () => {
  const { ipc, channel, fire, pending } = shellOn();
  const slow = channel.openTrusted(ASK);
  await Promise.resolve();
  const sent = ipc.sent[0];
  assert.equal(pending(), 1, 'one ask is one timer');
  // The message went out; the shell never answered it.
  sent.callback(null);
  fire();
  assert.equal((await refusalOf(slow)).code, 'IAM_TRUSTED_OPEN_TIMEOUT');
  assert.equal(pending(), 0);
  // The shell's answer, had it come after, finds nothing waiting and changes nothing.
  ipc.emit('message', { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id: sent.message.id, opened: true, origin: 'https://docs.corp.example' });
  assert.equal(pending(), 0);

  // The message could not be sent.
  const failed = channel.openTrusted(ASK);
  await Promise.resolve();
  ipc.sent.at(-1).callback(new Error('channel closed'));
  assert.equal((await refusalOf(failed)).code, 'IAM_TRUSTED_OPEN_UNAVAILABLE');
  assert.equal(pending(), 0);
  // `send` itself threw.
  const send = ipc.send;
  ipc.send = () => { throw new Error('EOF'); };
  assert.equal((await refusalOf(channel.openTrusted(ASK))).code, 'IAM_TRUSTED_OPEN_UNAVAILABLE');
  assert.equal(pending(), 0);
  ipc.send = send;
  // A send callback that reports nothing is not an answer: the ask waits for the shell.
  const quiet = channel.openTrusted(ASK);
  await Promise.resolve();
  ipc.sent.at(-1).callback(null);
  let settled = false;
  void quiet.then(() => { settled = true; }, () => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  ipc.emit('message', { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id: ipc.sent.at(-1).message.id, opened: true, origin: 'https://docs.corp.example' });
  assert.deepEqual(await quiet, { opened: true, origin: 'https://docs.corp.example' });
  assert.equal(pending(), 0);
});

test('the employee is confirmed at each ask, and a channel that drops refuses every ask that is waiting', async () => {
  let principal = PRINCIPAL;
  const asks = [];
  const { ipc, channel } = shellOn({ principal: undefined });
  // The principal is read from the service each time: what was true at one ask is not assumed at the next.
  const live = createDesktopChannel({ ipc, desktop: true, getPrincipal: () => { asks.push(principal); return principal; } });
  ipc.on('message', live.receive);
  const first = live.openTrusted(ASK);
  await Promise.resolve();
  principal = undefined;
  const second = refusalOf(live.openTrusted(ASK));
  assert.equal((await second).code, 'IAM_NOT_SIGNED_IN');
  assert.equal(ipc.sent.length, 1, 'nothing was sent for the second');
  ipc.emit('message', { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id: ipc.sent[0].message.id, opened: true, origin: 'https://docs.corp.example' });
  assert.deepEqual(await first, { opened: true, origin: 'https://docs.corp.example' });
  // The channel went away: what was waiting is refused, and nothing is answered after that.
  principal = PRINCIPAL;
  const third = live.openTrusted(ASK);
  const fourth = live.openTrusted(ASK);
  await Promise.resolve();
  live.drop();
  assert.deepEqual([(await refusalOf(third)).code, (await refusalOf(fourth)).code], ['IAM_TRUSTED_OPEN_UNAVAILABLE', 'IAM_TRUSTED_OPEN_UNAVAILABLE']);
  ipc.emit('message', { channel: DESKTOP_CHANNEL, type: 'open-trusted-result', id: ipc.sent.at(-1).message.id, opened: true, origin: 'x' });
  // A Host that is not in the shell sends nothing at all.
  const outside = shellOn({ desktop: false });
  assert.equal((await refusalOf(outside.channel.openTrusted(ASK))).code, 'IAM_TRUSTED_OPEN_UNAVAILABLE');
  assert.equal(outside.ipc.sent.length, 0);
});

test('the channel is owned by the plugin\'s lifecycle, looked for only under the desktop shell, and never keeps the Host alive', async () => {
  const ipc = Object.assign(new EventEmitter(), {
    connected: true,
    channel: { unref: () => { ipc.unrefed = true; } },
    sent: [],
    send(message, callback) { this.sent.push(message); callback?.(null); },
  });
  // As the Host runs an effect: at once, and what it returns is what unloads it.
  const disposers = [];
  const ctx = { effect(fn) { const dispose = fn(); disposers.push(dispose); return dispose; } };
  // Not in the desktop shell: there is a channel to call, and it refuses; the IPC handle is not touched.
  const outside = mountDesktopChannel(ctx, { desktop: false, ipc, getPrincipal: () => PRINCIPAL });
  assert.equal((await refusalOf(outside.openTrusted(ASK))).code, 'IAM_TRUSTED_OPEN_UNAVAILABLE');
  assert.equal(disposers.length, 0);
  assert.equal(ipc.listenerCount('message'), 0);
  assert.equal(ipc.unrefed, undefined);
  // In the desktop shell without a channel to the shell, the same.
  const lonely = Object.assign(new EventEmitter(), { connected: false, send() { assert.fail('nothing is sent'); } });
  assert.equal((await refusalOf(mountDesktopChannel(ctx, { desktop: true, ipc: lonely, getPrincipal: () => PRINCIPAL }).openTrusted(ASK))).code, 'IAM_TRUSTED_OPEN_UNAVAILABLE');
  assert.equal(disposers.length, 0);

  const mounted = mountDesktopChannel(ctx, { desktop: true, ipc, getPrincipal: () => PRINCIPAL });
  assert.equal(disposers.length, 1, 'listening is the plugin\'s to own');
  assert.equal(ipc.listenerCount('message'), 1);
  assert.equal(ipc.listenerCount('disconnect'), 1);
  assert.equal(ipc.unrefed, true, 'the channel is not what keeps the Host alive');
  const ask = mounted.openTrusted(ASK);
  await Promise.resolve();
  assert.equal(ipc.sent.length, 1);
  const dispose = disposers[0];
  dispose();
  assert.equal((await refusalOf(ask)).code, 'IAM_TRUSTED_OPEN_UNAVAILABLE', 'unloading the plugin refuses what was waiting');
  assert.equal(ipc.listenerCount('message'), 0);
  assert.equal(ipc.listenerCount('disconnect'), 0);
  dispose();
  // The channel going away ends the listening the same way.
  const again = mountDesktopChannel(ctx, { desktop: true, ipc, getPrincipal: () => PRINCIPAL });
  const pending = again.openTrusted(ASK);
  await Promise.resolve();
  ipc.emit('disconnect');
  assert.equal((await refusalOf(pending)).code, 'IAM_TRUSTED_OPEN_UNAVAILABLE');
  assert.equal(ipc.listenerCount('message'), 0);
});

test('ctx.iam.openTrusted is always there to call: it delegates to the channel, and without one it refuses as unavailable', async () => {
  const bare = createIamService({});
  assert.equal(typeof bare.openTrusted, 'function');
  const error = await refusalOf(bare.openTrusted(ASK));
  assert.equal(error.code, 'IAM_TRUSTED_OPEN_UNAVAILABLE');
  assert.equal(error.message, safeMessage('IAM_TRUSTED_OPEN_UNAVAILABLE'));
  // With the channel, the employee is confirmed by the service itself at the ask.
  const { ipc } = shellOn();
  const sent = [];
  ipc.send = (message, callback) => { sent.push(message); callback?.(null); };
  const service = createIamService({}, { openTrusted: createDesktopChannel({ ipc, desktop: true, getPrincipal: () => service.getPrincipal() }).openTrusted });
  assert.equal((await refusalOf(service.openTrusted(ASK))).code, 'IAM_NOT_SIGNED_IN', 'no session of an employee, nothing sent');
  assert.equal(sent.length, 0);
  const input = { ...ASK };
  const seen = [];
  const port = createIamService({}, { openTrusted: (ask) => { seen.push(ask); return Promise.resolve({ opened: true, origin: 'https://docs.corp.example' }); } });
  assert.deepEqual(await port.openTrusted(input), { opened: true, origin: 'https://docs.corp.example' });
  assert.deepEqual(seen, [input]);
});

test('every trusted open code is registered where every IAM code is, with a fixed message and a user code', () => {
  const codes = Object.keys(ERROR_STATUS).filter((code) => code.startsWith('IAM_TRUSTED_OPEN_'));
  assert.deepEqual(codes.sort(), [
    'IAM_TRUSTED_OPEN_FAILED', 'IAM_TRUSTED_OPEN_INVALID', 'IAM_TRUSTED_OPEN_NOT_ALLOWED',
    'IAM_TRUSTED_OPEN_PLUGIN_UNKNOWN', 'IAM_TRUSTED_OPEN_TIMEOUT', 'IAM_TRUSTED_OPEN_UNAVAILABLE',
  ]);
  for (const code of codes) {
    assert.ok(Object.hasOwn(SAFE_MESSAGES, code), `${code} has a fixed message`);
    assert.equal(safeMessage(code), SAFE_MESSAGES[code]);
    assert.ok(Object.hasOwn(USER_CODE_BY_INTERNAL, code), `${code} maps to a user code`);
    assert.equal(Number.isInteger(ERROR_STATUS[code]), true, `${code} has a status`);
  }
});
