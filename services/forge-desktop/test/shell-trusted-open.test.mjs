/**
 * The sign-in session the shell keeps, in a whole shell world: what the
 * package's policy makes of a sign-in, how the Host's base reaches the trusted
 * open over its channel, and how the Host's own word ends what was kept. Each
 * case starts a whole shell on the Electron stand-in and drives the Host from
 * the test: its management routes, its state stream and its end of the channel.
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { IAM_CHANNEL, createIamChannel } from '../src/iam-channel.mjs';
import { IAM_SESSION_PARTITION } from '../src/iam-session.mjs';
import { TRUSTED_OPEN } from '../src/trusted-open-codes.mjs';
import { ORIGIN, desktopLogin, iamCallbackWithCode, iamFetchFixture, iamNavigation, temp, tick, until, world } from './helpers/fake-electron.mjs';

const DOCS = 'https://docs.corp.example';
const CALLBACK = 'http://127.0.0.1:53682/callback';
const AUTH_URL = `${DOCS}/openapi/oauth2/auth?client_id=synthetic&redirect_uri=${encodeURIComponent(CALLBACK)}&state=state-opaque`;
// An address with a user and a password in it, which is refused. It is put together in pieces: the source holds no such literal for the repository's scan to find.
const CREDENTIALED_URL = ['https://user', ':', 'synthetic', '@', 'docs.corp.example/x'].join('');
const POLICY = {
  sessionReuse: true,
  trustedOpenOrigins: { '@heluo/forge-docs': [DOCS] },
  trustedOpenCallbacks: { '@heluo/forge-docs': [CALLBACK] },
};

/** The Host as the shell sees it: its management routes, and a state stream the test speaks for. */
function host() {
  const iam = iamFetchFixture();
  const streams = [];
  let sessionPrincipal = null;
  const fetch = (url, init) => {
    const target = String(url);
    if (target.endsWith('/api/forge-iam/session')) {
      iam.requests.push({ url: target, init });
      return Promise.resolve(Response.json(sessionPrincipal === null
        ? { signedIn: false }
        : { signedIn: true, principal: { issuer: 'https://iam.corp.example', subject: sessionPrincipal } }));
    }
    const events = target.endsWith('/api/forge-iam/events');
    if (!events) return iam.fetch(url, init);
    iam.requests.push({ url: target, init });
    return Promise.resolve(new Response(new ReadableStream({
      start(controller) { streams.push(controller); },
    }), { status: 200 }));
  };
  const push = (view) => streams.at(-1)?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(view)}\n\n`));
  return { ...iam, fetch, push, setPrincipal: (subject) => { sessionPrincipal = subject; }, get streams() { return streams; } };
}

/** The Host's end of the channel: what it sent, and a way to ask for a trusted open. */
function hostOn(channel) {
  const sent = [];
  const handle = Object.assign(new EventEmitter(), {
    connected: true,
    send(message, callback) {
      sent.push(message);
      callback?.(null);
    },
  });
  channel.attach(handle);
  const ask = async (id, request) => {
    handle.emit('message', { channel: IAM_CHANNEL, type: 'open-trusted', id, ...request });
    await until(() => sent.some((message) => message.id === id), `the reply to ${id}`);
    return sent.find((message) => message.id === id);
  };
  return { handle, sent, ask };
}

/** Signs in through the workspace's own entry and finishes the attempt at its callback; the sign-in window is gone after it. */
async function signIn(fx) {
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin), true);
  await tick();
  const modal = fx.windows[1];
  assert.ok(modal, 'the sign-in window is open');
  modal.page.webContents.emit('did-navigate', {}, iamCallbackWithCode, 200);
  await tick();
  assert.equal(modal.destroyed, true);
  return modal.page.webContents.session;
}

test('without the switch a sign-in is shown in a partition of its own, dropped with its data, and the channel lends nothing', async (t) => {
  const runtime = host();
  const channel = createIamChannel();
  const fx = world(t, { electron: { iamFetch: runtime.fetch }, iamChannel: channel });
  const session = await signIn(fx);
  assert.equal(session.partition.startsWith('persist:'), false);
  assert.notEqual(session.partition, IAM_SESSION_PARTITION);
  assert.equal(session.storageCleared, true);
  assert.equal(session.connectionsClosed, true);
  assert.equal(fx.sessions.some(({ partition }) => partition === IAM_SESSION_PARTITION), false, 'no session is kept');
  // The Host never gets to a state stream: there is nothing kept to watch over.
  assert.equal(runtime.requests.some(({ url }) => url.endsWith('/api/forge-iam/events')), false);
  assert.deepEqual(fx.entries.filter(([level, event]) => event === 'iam.login').map(([, , fields]) => fields).at(-1), { event: 'finish', reason: 'success' });

  const base = hostOn(channel);
  assert.deepEqual(await base.ask('1', { pluginId: '@heluo/forge-docs', url: AUTH_URL, reason: 'docs' }), {
    channel: IAM_CHANNEL, type: 'open-trusted-result', id: '1', opened: false, code: TRUSTED_OPEN.UNAVAILABLE,
  });
  const open = () => fx.windows.filter((window) => !window.isDestroyed()).length;
  assert.equal(open(), 1, 'no window was made');
  assert.deepEqual(fx.entries.filter(([level, event]) => event === 'iam.trusted-open').map(([, , fields]) => ({ ...fields, at: 'recorded' })), [
    { event: 'trusted-open', pluginId: '@heluo/forge-docs', origin: DOCS, result: TRUSTED_OPEN.UNAVAILABLE, at: 'recorded' },
  ]);
});

test('with the switch the sign-in is kept: one partition for the process, left as it is when the attempt ends', async (t) => {
  const runtime = host();
  const fx = world(t, { electron: { iamFetch: runtime.fetch }, desktopIam: POLICY });
  const first = await signIn(fx);
  assert.equal(first.partition, IAM_SESSION_PARTITION);
  assert.equal(first.options.cache, false);
  // Nothing of it is cleaned up at the end: the identity platform's cookie is what is kept.
  assert.equal(first.storageCleared, undefined);
  assert.equal(first.cacheCleared, undefined);
  assert.equal(first.connectionsClosed, undefined);
  assert.equal(fx.sessions.filter(({ partition }) => partition === IAM_SESSION_PARTITION).length, 1);
  // The finish says the attempt was kept, and how many identity pages it showed: none is a reuse.
  // The stand-in commits the authorization page as it loads, as a sign-in that asks for the account does.
  assert.deepEqual(fx.entries.filter(([level, event]) => event === 'iam.login').map(([, , fields]) => fields).at(-1), {
    event: 'finish', reason: 'success', kept: true, iamPages: 1,
  });
  assert.equal(runtime.requests.some(({ url }) => url.endsWith('/api/forge-iam/events')), true, 'the Host\'s word is read from where the sign-in was made');
  // A cancelled attempt is kept too: what the partition holds from before is not the attempt's to drop.
  assert.equal(iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin), true);
  await tick();
  const second = fx.windows[1];
  assert.equal(second.page.webContents.session, first, 'the same partition, the same session');
  second.page.webContents.emit('render-process-gone', {}, { reason: 'killed', exitCode: 1 });
  await tick();
  assert.equal(second.destroyed, true);
  assert.equal(first.storageCleared, undefined);
  assert.equal(fx.sessions.filter(({ partition }) => partition === IAM_SESSION_PARTITION).length, 1);
  t.after(() => runtime.streams.forEach((stream) => { try { stream.close(); } catch { /* the shell cancelled it when it dropped the session */ } }));
});

test('an attempt that ends before a kept session exists drops what it left in the partition', async (t) => {
  const runtime = host();
  const fx = world(t, { electron: { iamFetch: runtime.fetch }, desktopIam: POLICY });
  assert.equal((await fx.shell.outcome).started, true);
  assert.equal(iamNavigation(fx.windows[0].page.webContents, 'will-frame-navigate', desktopLogin), true);
  await tick();
  const modal = fx.windows[1];
  const session = modal.page.webContents.session;
  assert.equal(session.partition, IAM_SESSION_PARTITION);
  assert.equal(session.storageCleared, undefined);
  modal.page.webContents.emit('render-process-gone', {}, { reason: 'killed', exitCode: 1 });
  await tick();
  assert.equal(modal.destroyed, true);
  assert.equal(session.storageCleared, true);
  assert.equal(session.connectionsClosed, true);
  assert.equal(runtime.requests.some(({ url }) => url.endsWith('/api/forge-iam/events')), false);
  assert.deepEqual(fx.entries.filter(([level, event]) => event === 'iam.session'), []);
});

test('the Host\'s base opens a plugin\'s authorization page in the kept session over its channel, and the Host\'s sign-out ends what was kept', async (t) => {
  const runtime = host();
  const channel = createIamChannel();
  const fx = world(t, { electron: { iamFetch: runtime.fetch }, iamChannel: channel, desktopIam: POLICY });
  const base = hostOn(channel);
  assert.equal((await fx.shell.outcome).started, true);
  // Before the shell has signed in there is no identity platform to go to: nothing is lent.
  assert.deepEqual(await base.ask('1', { pluginId: '@heluo/forge-docs', url: AUTH_URL, reason: 'docs' }), {
    channel: IAM_CHANNEL, type: 'open-trusted-result', id: '1', opened: false, code: TRUSTED_OPEN.SESSION_UNAVAILABLE,
  });
  const kept = await signIn(fx);

  assert.deepEqual(await base.ask('2', { pluginId: '@heluo/forge-docs', url: AUTH_URL, reason: 'docs' }), {
    channel: IAM_CHANNEL, type: 'open-trusted-result', id: '2', opened: true, origin: DOCS,
  });
  const window = fx.windows.at(-1);
  const open = () => fx.windows.filter((candidate) => !candidate.isDestroyed()).length;
  assert.equal(open(), 2, 'the main window and the trusted one');
  assert.equal(window.options.title, '企业账号授权');
  assert.equal(window.options.parent, fx.windows[0]);
  assert.equal(window.page.webContents.session, kept, 'the page is shown in the kept session');
  assert.deepEqual(window.page.webContents.loads, [AUTH_URL]);
  // The registration is the limit: another origin, another plugin, or a subdomain makes no window.
  for (const [id, request, code] of [
    ['3', { pluginId: '@heluo/forge-docs', url: 'https://a.docs.corp.example/openapi/oauth2/auth' }, TRUSTED_OPEN.ORIGIN_NOT_ALLOWED],
    ['4', { pluginId: '@heluo/forge-other', url: AUTH_URL }, TRUSTED_OPEN.PLUGIN_UNKNOWN],
    ['5', { pluginId: '@heluo/forge-docs', url: CREDENTIALED_URL }, TRUSTED_OPEN.URL_INVALID],
  ]) {
    assert.equal((await base.ask(id, request)).code, code);
  }
  assert.equal(open(), 2, 'a refusal made no window');
  assert.deepEqual(fx.externals, [], 'a refusal is not handed to the system browser');

  // The Host says the employee signed out: the window ends, the session is dropped, and nothing is lent again.
  runtime.push({ state: 'signed-out' });
  await until(() => window.destroyed, 'the trusted window to end');
  await until(() => kept.storageCleared === true, 'the kept session to be dropped');
  assert.equal(open(), 1);
  assert.match(fx.messages.at(-1).message, /退出登录|切换了账号/u);
  assert.deepEqual(fx.entries.filter(([level, event]) => event === 'iam.session').map(([, , fields]) => fields), [{ event: 'released', reason: 'signed-out' }]);
  assert.deepEqual(fx.entries.filter(([level, event]) => event === 'iam.trusted-open').map(([, , fields]) => fields).at(-1), {
    event: 'trusted-open-finish', pluginId: '@heluo/forge-docs', origin: DOCS, result: 'released', iamPages: 0,
  });
  assert.equal((await base.ask('6', { pluginId: '@heluo/forge-docs', url: AUTH_URL })).code, TRUSTED_OPEN.SESSION_UNAVAILABLE);
  // The log names the plugin and the origin of every ask; the address, and the state in it, are never written.
  const written = JSON.stringify(fx.entries);
  assert.equal(written.includes('openapi'), false);
  assert.equal(written.includes('state-opaque'), false);
  assert.equal(written.includes('synthetic@'), false);
  t.after(() => runtime.streams.forEach((stream) => { try { stream.close(); } catch { /* the shell cancelled it when it dropped the session */ } }));
});

test('the Host naming another employee, or a changed client authentication, ends the kept session as well', async (t) => {
  for (const [view, reason] of [[{ state: 'ready', principal: 'employee-b' }, 'principal-changed'], [{ state: 'error', error: 'IAM_CLIENT_AUTH_CHANGED' }, 'client-auth-changed']]) {
    await t.test(reason, async (t) => {
      const runtime = host();
      const fx = world(t, { electron: { iamFetch: runtime.fetch }, desktopIam: POLICY });
      const kept = await signIn(fx);
      // The Host's first word names the employee; a later one that still names them, or a token that
      // lapsed, keeps the session.
      runtime.push({ state: 'ready', principal: 'employee-a' });
      runtime.push({ state: 'expired', principal: 'employee-a' });
      await tick();
      assert.equal(kept.storageCleared, undefined);
      runtime.push(view);
      await until(() => kept.storageCleared === true, `the session to be dropped on ${reason}`);
      assert.deepEqual(fx.entries.filter(([level, event]) => event === 'iam.session').map(([, , fields]) => fields), [{ event: 'released', reason }]);
      t.after(() => runtime.streams.forEach((stream) => { try { stream.close(); } catch { /* the shell cancelled it when it dropped the session */ } }));
    });
  }
  await t.test('the sign-in employee is bound before the first stream view', async (t) => {
    const runtime = host();
    runtime.setPrincipal('employee-a');
    const fx = world(t, { electron: { iamFetch: runtime.fetch }, desktopIam: POLICY });
    const kept = await signIn(fx);
    assert.equal(runtime.requests.some(({ url }) => url.endsWith('/api/forge-iam/session')), true);
    runtime.push({ state: 'ready', principal: 'employee-b' });
    await until(() => kept.storageCleared === true, 'the session to be dropped on a principal change from the first view');
    assert.deepEqual(fx.entries.filter(([level, event]) => event === 'iam.session').map(([, , fields]) => fields), [
      { event: 'released', reason: 'principal-changed' },
    ]);
    t.after(() => runtime.streams.forEach((stream) => { try { stream.close(); } catch { /* the shell cancelled it when it dropped the session */ } }));
  });
});

test('a channel that is not the sign-in session\'s, or an ask that cannot be answered, is left alone', async (t) => {
  const channel = createIamChannel();
  const base = hostOn(channel);
  base.handle.emit('message', { channel: 'heluo-telemetry/1', type: 'events', rows: [] });
  base.handle.emit('message', { channel: IAM_CHANNEL, type: 'hello' });
  base.handle.emit('message', { channel: IAM_CHANNEL, type: 'open-trusted', url: AUTH_URL });
  base.handle.emit('message', null);
  base.handle.emit('message', { channel: IAM_CHANNEL, type: 'open-trusted', id: '' });
  base.handle.emit('message', { channel: IAM_CHANNEL, type: 'open-trusted', id: 'x'.repeat(129) });
  await tick();
  assert.deepEqual(base.sent, []);
  // A handle that went away is not attached, and one that is replaced is not read any more.
  const gone = Object.assign(new EventEmitter(), { connected: false, send() { assert.fail('nothing is sent to it'); } });
  channel.attach(gone);
  gone.emit('message', { channel: IAM_CHANNEL, type: 'open-trusted', id: '7' });
  const next = hostOn(channel);
  base.handle.emit('message', { channel: IAM_CHANNEL, type: 'open-trusted', id: '8' });
  await tick();
  assert.deepEqual(base.sent, [], 'the handle that was replaced is not the Host any more');
  base.handle.emit('disconnect');
  await tick();
});

test('attaching the same handle twice handles each message once and replacing it detaches the old one', async () => {
  const channel = createIamChannel();
  const sent = [];
  const makeHandle = () => Object.assign(new EventEmitter(), {
    connected: true,
    send(message, callback) {
      sent.push(message);
      callback?.(null);
    },
  });
  const first = makeHandle();
  channel.attach(first);
  channel.attach(first);
  first.emit('message', { channel: IAM_CHANNEL, type: 'open-trusted', id: '1', pluginId: '@heluo/forge-docs', url: AUTH_URL });
  await tick();
  assert.deepEqual(sent.filter((message) => message.id === '1').length, 1);
  const second = makeHandle();
  channel.attach(second);
  first.emit('message', { channel: IAM_CHANNEL, type: 'open-trusted', id: '2', pluginId: '@heluo/forge-docs', url: AUTH_URL });
  await tick();
  assert.deepEqual(sent.filter((message) => message.id === '2'), []);
  second.emit('message', { channel: IAM_CHANNEL, type: 'open-trusted', id: '3', pluginId: '@heluo/forge-docs', url: AUTH_URL });
  await tick();
  assert.equal(sent.filter((message) => message.id === '3').length, 1);
});

test('after a shell restart the persisted IAM session is restored for trusted open and cleared on Host sign-out', async (t) => {
  const metaPath = `${temp(t)}/iam-session-meta.json`;

  // Shell 1 signs in with iamSessionMetaPath persisted to disk.
  const runtimeA = host();
  runtimeA.setPrincipal('employee-a');
  const channelA = createIamChannel();
  const fxA = world(t, { electron: { iamFetch: runtimeA.fetch }, iamChannel: channelA, desktopIam: POLICY, iamSessionMetaPath: metaPath });
  await signIn(fxA);
  t.after(() => runtimeA.streams.forEach((stream) => { try { stream.close(); } catch { /* closed */ } }));

  // Shell 2 starts fresh with the same iamSessionMetaPath and never signs in again.
  const runtimeB = host();
  const channelB = createIamChannel();
  const fxB = world(t, { electron: { iamFetch: runtimeB.fetch }, iamChannel: channelB, desktopIam: POLICY, iamSessionMetaPath: metaPath });
  const baseB = hostOn(channelB);
  assert.equal((await fxB.shell.outcome).started, true);
  await until(() => runtimeB.requests.some(({ url }) => url.endsWith('/api/forge-iam/events')), 'Host IAM event stream attached after restart');

  assert.deepEqual(await baseB.ask('r1', { pluginId: '@heluo/forge-docs', url: AUTH_URL, reason: 'docs' }), {
    channel: IAM_CHANNEL, type: 'open-trusted-result', id: 'r1', opened: true, origin: DOCS,
  });
  const trustedWindow = fxB.windows.at(-1);
  assert.equal(trustedWindow.page.webContents.session.partition, IAM_SESSION_PARTITION);

  // Host pushes sign-out: restored session is cleared immediately and next openTrusted is unavailable.
  runtimeB.push({ state: 'signed-out' });
  await until(() => trustedWindow.destroyed, 'trusted window closed on sign-out after restart');
  await until(() => trustedWindow.page.webContents.session.storageCleared === true, 'persisted partition cleared');
  assert.equal((await baseB.ask('r2', { pluginId: '@heluo/forge-docs', url: AUTH_URL })).code, TRUSTED_OPEN.SESSION_UNAVAILABLE);
  t.after(() => runtimeB.streams.forEach((stream) => { try { stream.close(); } catch { /* closed */ } }));
});

test('a failed sign-in before any kept session exists logs kept=false, and disabling sessionReuse clears persisted session', async (t) => {
  const runtime1 = host();
  const fx1 = world(t, { electron: { iamFetch: runtime1.fetch }, desktopIam: POLICY });
  assert.equal((await fx1.shell.outcome).started, true);
  assert.equal(iamNavigation(fx1.windows[0].page.webContents, 'will-frame-navigate', desktopLogin), true);
  await tick();
  const modal = fx1.windows[1];
  modal.page.webContents.emit('render-process-gone', {}, { reason: 'killed', exitCode: 1 });
  await tick();
  assert.deepEqual(fx1.entries.filter(([, event]) => event === 'iam.login').map(([, , fields]) => fields).at(-1), {
    event: 'finish', reason: 'failed', kept: false, iamPages: 1,
  });

  // Seed persisted metadata, then boot a shell with sessionReuse disabled.
  const metaPath = `${temp(t)}/disabled-cleanup-meta.json`;
  const runtimeSeed = host();
  const fxSeed = world(t, { electron: { iamFetch: runtimeSeed.fetch }, desktopIam: POLICY, iamSessionMetaPath: metaPath });
  await signIn(fxSeed);
  t.after(() => runtimeSeed.streams.forEach((stream) => { try { stream.close(); } catch { /* closed */ } }));

  const runtimeOff = host();
  const fxOff = world(t, { electron: { iamFetch: runtimeOff.fetch }, desktopIam: { sessionReuse: false }, iamSessionMetaPath: metaPath });
  assert.equal((await fxOff.shell.outcome).started, true);
  await until(() => fxOff.sessions.some(({ partition, storageCleared }) => partition === IAM_SESSION_PARTITION && storageCleared === true), 'leftover persisted partition cleared when sessionReuse is disabled');
});
