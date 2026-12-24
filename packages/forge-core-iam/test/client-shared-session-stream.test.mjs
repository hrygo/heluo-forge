import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPage } from './support/client-page.mjs';

const ids = ['forge-iam', 'forge-iam-launcher', 'forge-iam-banner', 'forge-iam-onboarding'];
const signedOut = { state: 'signed-out', configured: true, signedIn: false, canSignIn: true, principal: null,
  gatewayCredential: { state: 'unconfigured' }, missing: [], exclusive: 'ok' };
const ready = { ...signedOut, state: 'ready', signedIn: true, canSignIn: false, canSignOut: true,
  principal: 'synthetic-person', gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gateway.corp.example/v1' },
  modelAccess: { state: 'ready', defaultModelId: 'alpha',
    models: [{ id: 'alpha', enabled: true, streaming: true, isDefault: true }] } };
const other = { ...ready, principal: 'synthetic-other' };
const nodes = (node) => node && typeof node === 'object' ? [node, ...(node.children ?? []).flatMap(nodes)] : [];
const text = (node) => typeof node === 'string' ? node : node?.type === 'style' ? '' : (node?.children ?? []).map(text).join('');
const button = (page, id, label) => nodes(page.render(id)).find((node) => node.type === 'button' && text(node) === label);

function events() {
  const streams = [];
  let active = 0;
  let maxActive = 0;
  let available = true;
  class EventSource {
    constructor(path) {
      assert.equal(path, '/api/forge-iam/events');
      if (!available) throw new Error('synthetic stream unavailable');
      this.closed = false;
      streams.push(this);
      active++;
      maxActive = Math.max(maxActive, active);
    }
    close() { if (!this.closed) { this.closed = true; active--; } }
    emit(view) { this.onmessage?.({ data: JSON.stringify(view) }); }
    emitRaw(data) { this.onmessage?.({ data }); }
    fail() { this.onerror?.(new Error('synthetic stream error')); }
  }
  return { EventSource, streams, setAvailable(value) { available = value; }, get active() { return active; }, get maxActive() { return maxActive; } };
}

async function mountAll(page) {
  for (const id of ids) page.mount(id, id === 'forge-iam-launcher' ? { wide: true } : {});
  await page.settled();
}

test('四个同页组件共享一条 SSE，所有订阅者更新，最后卸载关闭连接', async (t) => {
  const stream = events();
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(signedOut);
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  assert.equal(stream.maxActive, 1, 'all four simultaneously mounted components share one active source');
  assert.equal(stream.active, 1);
  const first = stream.streams.at(-1);
  first.emit(ready);
  assert.match(text(page.render('forge-iam')), /synthetic-person/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-person/);
  assert.equal(page.render('forge-iam-banner'), null);
  assert.match(text(page.render('forge-iam-onboarding')), /准备就绪/);

  page.unmount('forge-iam-onboarding');
  page.unmount('forge-iam-banner');
  assert.equal(first.closed, false, 'remaining subscribers keep the connection');
  first.emit(other);
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.equal(page.lateUpdates, 0, 'unmounted subscribers receive no updates');
  page.unmount('forge-iam');
  assert.equal(first.closed, false);
  page.unmount('forge-iam-launcher');
  assert.equal(first.closed, true, 'the last subscriber closes the connection');
  assert.equal(stream.active, 0);
});

test('凭据写入跨越 epoch 时所有组件保留订阅，旧流事件不得覆盖成功', async (t) => {
  const stream = events();
  const pending = Promise.withResolvers();
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(ready);
    if (path === '/api/forge-iam/credential') return pending.promise;
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  assert.equal(stream.active, 1);
  button(page, 'forge-iam', '更换密钥').props.onClick();
  const field = nodes(page.render('forge-iam')).find((node) => node.props['aria-label'] === '个人访问凭证');
  field.props.onChange({ target: { value: 'synthetic-credential' } });
  const saving = button(page, 'forge-iam', '保存凭据').props.onClick();
  const saved = { ...ready, gatewayCredential: { ...ready.gatewayCredential, baseURL: 'https://next.corp.example/v1' } };
  pending.resolve(Response.json({ view: saved }));
  await saving;
  assert.equal(stream.active, 1);
  assert.equal(stream.maxActive, 1);
  assert.ok(stream.streams.length >= 3);
  for (const old of stream.streams.slice(0, -1)) { old.emit(ready); old.fail(); }
  const gateway = nodes(page.render('forge-iam')).find((node) => node.props['aria-label'] === '网关地址');
  assert.equal(gateway.props.value, saved.gatewayCredential.baseURL);
  assert.equal(stream.active, 1, 'stale onerror cannot close the new source');
  stream.streams.at(-1).emit(other);
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
});

test('共享事件流出错后只有一个轮询，更新所有组件并自动重连', async (t) => {
  const stream = events();
  let view = signedOut;
  let reads = 0;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') { reads++; return Response.json(view); }
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  const first = stream.streams.at(-1);
  first.fail();
  assert.equal(stream.active, 0);
  assert.equal(page.intervalCount, 1);
  const before = reads;
  view = other;
  await page.tick();
  assert.equal(reads, before + 1, 'fallback reads once for the whole page');
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.equal(page.render('forge-iam-banner'), null);
  assert.match(text(page.render('forge-iam-onboarding')), /准备就绪/);
  assert.equal(stream.active, 1);
  assert.equal(page.intervalCount, 1, 'keep polling until the new stream delivers');
  stream.streams.at(-1).emit(other);
  assert.equal(page.intervalCount, 0);
  first.emit(signedOut);
  first.fail();
  assert.equal(stream.active, 1, 'old stream callbacks cannot affect the replacement');
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
});

test('重连已构造但没有有效首帧时继续共享轮询，首帧后才停止', async (t) => {
  const stream = events();
  let view = signedOut;
  let reads = 0;
  const page = await mountPage(async (path) => {
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    reads++;
    return Response.json(view);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  const old = stream.streams.at(-1);
  old.emit(signedOut);
  old.fail();
  view = ready;
  await page.tick();
  const reconnected = stream.streams.at(-1);
  const sourceCount = stream.streams.length;
  assert.notEqual(reconnected, old);
  assert.equal(page.intervalCount, 1, 'constructing a stream does not prove it is delivering');
  reconnected.emitRaw('not-json');
  reconnected.emit(null);
  reconnected.emit({});
  assert.equal(page.intervalCount, 1, 'invalid frames do not stop fallback');
  const previousReads = reads;
  view = { ...other, gatewayCredential: { state: 'unconfigured' } };
  await page.tick();
  assert.equal(reads, previousReads + 1);
  assert.equal(stream.streams.length, sourceCount + 1, 'one successful read replaces the pending source once');
  assert.equal(reconnected.closed, true);
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-banner')), /尚未保存个人访问凭证/);
  assert.match(text(page.render('forge-iam-onboarding')), /synthetic-other/);
  old.emit(signedOut);
  old.fail();
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  reconnected.emit(signedOut);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  stream.streams.at(-1).emit(view);
  assert.equal(page.intervalCount, 0);
  assert.equal(stream.active, 1);
  assert.equal(stream.maxActive, 1);
});

test('轮询已广播新账号后，旧首帧不能使组件恢复旧账号或停止轮询', async (t) => {
  const stream = events();
  let view = signedOut;
  const page = await mountPage(async (path) => {
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    return Response.json(view);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.streams.at(-1).emit(signedOut);
  stream.streams.at(-1).fail();
  view = ready;
  await page.tick();
  const staleSource = stream.streams.at(-1);
  const switched = { ...other, gatewayCredential: { state: 'unconfigured' } };
  view = switched;
  await page.tick();
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  // This source's initial ready snapshot was generated before the later GET.
  staleSource.emit(ready);
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-banner')), /尚未保存个人访问凭证/);
  assert.match(text(page.render('forge-iam-onboarding')), /synthetic-other/);
  assert.equal(staleSource.closed, true);
  assert.equal(page.intervalCount, 1);
  assert.equal(stream.active, 1);
  const current = stream.streams.at(-1);
  current.emit(switched);
  assert.equal(page.intervalCount, 0);
});

test('首帧持续迟到时每次成功轮询最多重建一次，仍持续更新并在卸载时关闭', async (t) => {
  const stream = events();
  let view = ready;
  let failReads = false;
  const page = await mountPage(async (path) => {
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    if (failReads) throw new Error('synthetic view failure');
    return Response.json(view);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  let previous = stream.streams.at(-1);
  for (const principal of ['synthetic-a', 'synthetic-b', 'synthetic-c']) {
    const before = stream.streams.length;
    view = { ...ready, principal };
    await page.tick();
    assert.equal(stream.streams.length, before + 1);
    assert.equal(previous.closed, true);
    previous.emit(ready);
    previous.fail();
    assert.match(text(page.render('forge-iam-launcher')), new RegExp(principal));
    assert.equal(page.intervalCount, 1);
    previous = stream.streams.at(-1);
  }
  failReads = true;
  const before = stream.streams.length;
  await page.tick();
  assert.equal(stream.streams.length, before, 'failed reads do not churn the pending stream');
  assert.equal(stream.active, 1);
  assert.equal(stream.maxActive, 1);
  for (const id of ids) page.unmount(id);
  assert.equal(previous.closed, true);
  assert.equal(page.intervalCount, 0);
  previous.emit(ready);
  assert.equal(page.lateUpdates, 0);
});

test('等待首帧的旧轮询不能跨登录屏障回写', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  let defer = false;
  const page = await mountPage(async (path, options) => {
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    return defer && options?.signal ? delayedView.promise : Response.json(signedOut);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  defer = true;
  const oldPoll = page.tick();
  const oldSource = stream.streams.at(-1);
  // 登录即导航：点击推进登录屏障，不发起 sign-in 请求。
  await button(page, 'forge-iam', '登录企业账号').props.onClick();
  assert.deepEqual(page.locations, ['/__heluo_desktop_iam__/sign-in']);
  const current = stream.streams.at(-1);
  assert.equal(oldSource.closed, true);
  delayedView.resolve(Response.json(ready));
  await oldPoll;
  assert.doesNotMatch(text(page.render('forge-iam-launcher')), /synthetic-person/);
  assert.equal(stream.streams.at(-1), current);
  assert.doesNotMatch(text(page.render('forge-iam')), /synthetic-person/);
  oldSource.emit(ready);
  assert.doesNotMatch(text(page.render('forge-iam-launcher')), /synthetic-person/);
});

test('订阅重建流等待首帧时轮询更新组件，卸载会取消并停止轮询', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  let view = ready;
  let defer = false;
  let oldSignal;
  const page = await mountPage(async (path, options) => {
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    if (defer && options?.signal) { oldSignal = options.signal; return delayedView.promise; }
    return Response.json(view);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  const old = stream.streams.at(-1);
  old.emit(ready);
  page.mount('forge-iam');
  await page.settled();
  const pendingSource = stream.streams.at(-1);
  assert.equal(old.closed, true);
  assert.equal(page.intervalCount, 1);
  view = other;
  await page.tick();
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  const activeSource = stream.streams.at(-1);
  assert.equal(pendingSource.closed, true);
  defer = true;
  const waiting = page.tick();
  page.unmount('forge-iam');
  page.unmount('forge-iam-launcher');
  assert.equal(page.intervalCount, 0);
  assert.equal(activeSource.closed, true);
  assert.equal(oldSignal?.aborted, true);
  delayedView.resolve(Response.json(signedOut));
  await waiting;
  pendingSource.emit(signedOut);
  old.emit(signedOut);
  assert.equal(page.lateUpdates, 0);
});

test('重连首帧优先于同代在途轮询，迟到 GET 不会覆盖该帧', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  let defer = false;
  let pendingReads = 0;
  const page = await mountPage(async (path, options) => {
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    if (defer && options?.signal) { pendingReads++; return delayedView.promise; }
    return Response.json(ready);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  const old = stream.streams.at(-1);
  old.emit(ready);
  old.fail();
  await page.tick();
  const reconnected = stream.streams.at(-1);
  defer = true;
  const waiting = page.tick();
  assert.equal(pendingReads, 1);
  reconnected.emit(other);
  delayedView.resolve(Response.json(ready));
  await waiting;
  assert.equal(page.intervalCount, 0);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
});

test('等待首帧期间的轮询不能跨新订阅者引起的流重建', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  let defer = false;
  const page = await mountPage(async (path, options) => {
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    return defer && options?.signal ? delayedView.promise : Response.json(ready);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  defer = true;
  const waiting = page.tick();
  const previous = stream.streams.at(-1);
  page.mount('forge-iam');
  assert.equal(previous.closed, true);
  delayedView.resolve(Response.json(signedOut));
  await waiting;
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-person/);
  defer = false;
  await page.tick();
  assert.match(text(page.render('forge-iam')), /synthetic-person/);
  assert.equal(stream.active, 1);
});

test('等待首帧期间保存跨 epoch 丢弃旧轮询，新轮询可同步换号', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  const pendingSave = Promise.withResolvers();
  let view = signedOut;
  let defer = false;
  const page = await mountPage(async (path, options) => {
    if (path === '/api/forge-iam/credential') return pendingSave.promise;
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    return defer && options?.signal ? delayedView.promise : Response.json(view);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.streams.at(-1).emit(ready);
  for (const id of ids) page.render(id);
  page.unmount('forge-iam-banner');
  view = ready;
  page.mount('forge-iam-banner');
  await page.settled();
  defer = true;
  const oldPoll = page.tick();
  button(page, 'forge-iam', '更换密钥').props.onClick();
  nodes(page.render('forge-iam')).find((node) => node.props['aria-label'] === '个人访问凭证').props.onChange({ target: { value: 'synthetic-credential' } });
  const saving = button(page, 'forge-iam', '保存凭据').props.onClick();
  delayedView.resolve(Response.json(signedOut));
  await oldPoll;
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-person/);
  defer = false;
  view = { ...other, gatewayCredential: { state: 'unconfigured' } };
  const beforeSwitch = stream.streams.length;
  await page.tick();
  assert.equal(stream.streams.length, beforeSwitch + 1, 'the account change already rebuilt the stream');
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-banner')), /尚未保存个人访问凭证/);
  assert.match(text(page.render('forge-iam-onboarding')), /synthetic-other/);
  pendingSave.resolve(Response.json({ view: ready }));
  await saving;
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.equal(stream.maxActive, 1);
});

test('一个组件正在退出时其余订阅者仍可更新', async (t) => {
  const stream = events();
  const pending = Promise.withResolvers();
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(ready);
    if (path === '/api/forge-iam/sign-out') return pending.promise;
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  const signingOut = button(page, 'forge-iam', '退出').props.onClick();
  assert.equal(stream.active, 1);
  stream.streams.at(-1).emit(other);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.doesNotMatch(text(page.render('forge-iam')), /synthetic-other/);
  pending.resolve(Response.json({ view: signedOut, revocation: 'ok' }));
  await signingOut;
  assert.equal(stream.active, 1);
  assert.equal(stream.maxActive, 1);
});

test('登录与向导关闭推进各自 epoch 后，其余组件仍持续订阅', async (t) => {
  const stream = events();
  let view = signedOut;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/models/preference/finish') return Response.json({ view, persistedDefaultModelId: view.modelAccess?.defaultModelId, hostDefaultModel: 'aligned' });
    if (path === '/api/forge-iam/cancel') return Response.json({ view: signedOut });
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  const beforeLogin = stream.streams.at(-1);
  // 登录即导航：已登录视图经轮询送达，客户端不再请求 sign-in。
  await button(page, 'forge-iam', '登录企业账号').props.onClick();
  assert.deepEqual(page.locations, ['/__heluo_desktop_iam__/sign-in']);
  assert.equal(beforeLogin.closed, true);
  view = { ...other, sessionBinding: 'synthetic-other-login' };
  await page.tick();
  stream.streams.at(-1).emit(view);
  assert.match(text(page.render('forge-iam-onboarding')), /准备就绪/);
  const beforeClose = stream.streams.at(-1);
  await button(page, 'forge-iam-onboarding', '开始使用小原 Work').props.onClick();
  assert.equal(beforeClose.closed, true);
  assert.equal(page.render('forge-iam-onboarding'), null);
  beforeLogin.emit(signedOut);
  beforeClose.fail();
  stream.streams.at(-1).emit(other);
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.equal(stream.active, 1);
  assert.equal(stream.maxActive, 1);
});

test('保存期间 SSE 账号切换重建共享流，旧回执不覆盖新账号', async (t) => {
  const stream = events();
  const pending = Promise.withResolvers();
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(ready);
    if (path === '/api/forge-iam/credential') return pending.promise;
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  button(page, 'forge-iam', '更换密钥').props.onClick();
  nodes(page.render('forge-iam')).find((node) => node.props['aria-label'] === '个人访问凭证').props.onChange({ target: { value: 'synthetic-credential' } });
  const saving = button(page, 'forge-iam', '保存凭据').props.onClick();
  const beforeSwitch = stream.streams.at(-1);
  beforeSwitch.emit(other);
  assert.equal(beforeSwitch.closed, true);
  stream.streams.at(-1).emit(other);
  pending.resolve(Response.json({ view: ready }));
  await saving;
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.doesNotMatch(text(page.render('forge-iam')), /网关地址和个人访问凭证已保存|synthetic-person/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.equal(stream.active, 1);
  assert.equal(stream.maxActive, 1);
});

test('有效换号帧触发同步重建时，所有仍挂载的组件收到同一帧', async (t) => {
  const stream = events();
  const pending = Promise.withResolvers();
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(signedOut);
    if (path === '/api/forge-iam/credential') return pending.promise;
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.streams.at(-1).emit(ready);
  for (const id of ids) page.render(id);
  button(page, 'forge-iam', '更换密钥').props.onClick();
  nodes(page.render('forge-iam')).find((node) => node.props['aria-label'] === '个人访问凭证').props.onChange({ target: { value: 'synthetic-credential' } });
  const saving = button(page, 'forge-iam', '保存凭据').props.onClick();
  const beforeSwitch = stream.streams.at(-1);
  const switched = { ...other, gatewayCredential: { state: 'unconfigured' } };
  beforeSwitch.emit(switched);
  assert.equal(beforeSwitch.closed, true);
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-banner')), /尚未保存个人访问凭证/);
  assert.match(text(page.render('forge-iam-onboarding')), /synthetic-other/);
  // The replacement source deliberately emits no frame; queued old callbacks
  // and the old save receipt cannot replace the already delivered account.
  beforeSwitch.emit(ready);
  beforeSwitch.fail();
  pending.resolve(Response.json({ view: ready }));
  await saving;
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.equal(stream.active, 1);
});

test('无流时保存推进 epoch，所有组件都丢弃操作前发出的迟到轮询', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  const pendingSave = Promise.withResolvers();
  let defer = false;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return defer ? delayedView.promise : Response.json(ready);
    if (path === '/api/forge-iam/credential') return pendingSave.promise;
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.streams.at(-1).fail();
  defer = true;
  const oldPoll = page.tick();
  button(page, 'forge-iam', '更换密钥').props.onClick();
  nodes(page.render('forge-iam')).find((node) => node.props['aria-label'] === '个人访问凭证').props.onChange({ target: { value: 'synthetic-credential' } });
  const saving = button(page, 'forge-iam', '保存凭据').props.onClick();
  delayedView.resolve(Response.json(signedOut));
  await oldPoll;
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-person/);
  assert.match(text(page.render('forge-iam-banner')), /正在确认个人访问凭证保存结果/);
  pendingSave.resolve(Response.json({ view: ready }));
  await saving;
  assert.equal(page.render('forge-iam-banner'), null);
});

test('保存后开始的有效轮询触发同步换号时，所有仍挂载的组件收到该结果', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  const pendingSave = Promise.withResolvers();
  let defer = false;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return defer ? delayedView.promise : Response.json(signedOut);
    if (path === '/api/forge-iam/credential') return pendingSave.promise;
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.streams.at(-1).emit(ready);
  for (const id of ids) page.render(id);
  button(page, 'forge-iam', '更换密钥').props.onClick();
  nodes(page.render('forge-iam')).find((node) => node.props['aria-label'] === '个人访问凭证').props.onChange({ target: { value: 'synthetic-credential' } });
  const saving = button(page, 'forge-iam', '保存凭据').props.onClick();
  stream.streams.at(-1).fail();
  defer = true;
  const currentPoll = page.tick();
  delayedView.resolve(Response.json({ ...other, gatewayCredential: { state: 'unconfigured' } }));
  await currentPoll;
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.match(text(page.render('forge-iam-banner')), /尚未保存个人访问凭证/);
  assert.match(text(page.render('forge-iam-onboarding')), /synthetic-other/);
  pendingSave.resolve(Response.json({ view: ready }));
  await saving;
  assert.match(text(page.render('forge-iam')), /synthetic-other/);
});

test('共享轮询使用每个订阅者的 epoch，旧读取不能覆盖保存回执', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  let defer = false;
  const saved = { ...ready, gatewayCredential: { ...ready.gatewayCredential, baseURL: 'https://next.corp.example/v1' } };
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return defer ? delayedView.promise : Response.json(ready);
    if (path === '/api/forge-iam/credential') return Response.json({ view: saved });
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.streams.at(-1).fail();
  defer = true;
  const oldPoll = page.tick();
  button(page, 'forge-iam', '更换密钥').props.onClick();
  nodes(page.render('forge-iam')).find((node) => node.props['aria-label'] === '个人访问凭证').props.onChange({ target: { value: 'synthetic-credential' } });
  await button(page, 'forge-iam', '保存凭据').props.onClick();
  delayedView.resolve(Response.json(ready));
  await oldPoll;
  assert.equal(nodes(page.render('forge-iam')).find((node) => node.props['aria-label'] === '网关地址').props.value, saved.gatewayCredential.baseURL);
  assert.equal(stream.active, 1);
});

test('共享轮询无响应时仍可重连，迟到轮询不能覆盖新流状态', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  let defer = false;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return defer ? delayedView.promise : Response.json(ready);
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.streams.at(-1).fail();
  defer = true;
  const waiting = page.tick();
  await page.settled();
  await page.tick();
  assert.equal(stream.active, 1, 'a stuck view read must not prevent stream reconnection');
  stream.streams.at(-1).emit(other);
  delayedView.resolve(Response.json(ready));
  await waiting;
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.equal(stream.active, 1);
});

test('共享轮询读取失败不抹去已知状态，后续断流仍可恢复', async (t) => {
  const stream = events();
  let reject = false;
  let view = ready;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') {
      if (reject) throw new Error('synthetic read failure');
      return Response.json(view);
    }
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.streams.at(-1).fail();
  reject = true;
  await page.tick();
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-person/);
  assert.equal(stream.active, 1);
  stream.streams.at(-1).fail();
  reject = false;
  view = other;
  await page.tick();
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.equal(stream.active, 1);
});

test('持续断流时挂起的轮询超时并取消，后续轮询恢复且丢弃迟到结果', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  let defer = false;
  let reads = 0;
  let oldSignal;
  const page = await mountPage(async (path, options) => {
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    if (!defer) return Response.json(ready);
    reads++;
    if (reads === 1) { oldSignal = options?.signal; return delayedView.promise; }
    return Response.json(other);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.setAvailable(false);
  stream.streams.at(-1).fail();
  defer = true;
  const oldPoll = page.tick();
  page.advanceTime(10000);
  await page.settled();
  await page.tick();
  assert.equal(reads, 2, 'a stalled read does not permanently block fallback');
  assert.equal(oldSignal?.aborted, true);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  delayedView.resolve(Response.json(signedOut));
  await oldPoll;
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
});

test('最后卸载取消旧轮询，重新挂载后可继续且不接收旧回执', async (t) => {
  const stream = events();
  const delayedView = Promise.withResolvers();
  let fallback = false;
  let reads = 0;
  let oldSignal;
  const page = await mountPage(async (path, options) => {
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    if (!fallback) return Response.json(ready);
    if (options?.signal) {
      reads++;
      if (reads === 1) { oldSignal = options.signal; return delayedView.promise; }
    }
    return Response.json(other);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.setAvailable(false);
  stream.streams.at(-1).fail();
  fallback = true;
  const oldPoll = page.tick();
  for (const id of ids) page.unmount(id);
  assert.equal(oldSignal?.aborted, true);
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  await page.tick();
  assert.equal(reads, 2);
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  delayedView.resolve(Response.json(signedOut));
  await oldPoll;
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /synthetic-other/);
  assert.equal(page.lateUpdates, 0);
});

test('忽略取消的异常读取不会随轮询无限累积', async (t) => {
  const stream = events();
  const never = new Promise(() => {});
  let fallback = false;
  let reads = 0;
  const page = await mountPage(async (path) => {
    if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
    if (!fallback) return Response.json(ready);
    reads++;
    return never;
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  stream.setAvailable(false);
  stream.streams.at(-1).fail();
  fallback = true;
  void page.tick();
  page.advanceTime(10000);
  await page.settled();
  void page.tick();
  page.advanceTime(10000);
  await page.settled();
  for (let i = 0; i < 5; i++) { void page.tick(); page.advanceTime(10000); await page.settled(); }
  assert.equal(reads, 2, 'at most two uncooperative reads remain outstanding');
});

for (const lateResult of ['success', 'failure']) {
  test(`新订阅者收到当前流视图，首次读取迟到${lateResult === 'success' ? '旧值' : '失败'}不能覆盖`, async (t) => {
    const stream = events();
    const delayedView = Promise.withResolvers();
    let reads = 0;
    const page = await mountPage(async (path) => {
      if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
      reads++;
      return reads === 1 ? Response.json(ready) : delayedView.promise;
    }, { eventSource: stream.EventSource });
    t.after(() => page.close());
    page.mount('forge-iam-launcher', { wide: true });
    await page.settled();
    const previous = stream.streams.at(-1);
    previous.emit(ready);
    page.mount('forge-iam');
    assert.equal(previous.closed, true);
    stream.streams.at(-1).emit(ready);
    assert.match(text(page.render('forge-iam')), /synthetic-person/);
    if (lateResult === 'success') delayedView.resolve(Response.json(signedOut));
    else delayedView.reject(new Error('synthetic view failure'));
    await page.settled();
    assert.match(text(page.render('forge-iam')), /synthetic-person/);
    assert.doesNotMatch(text(page.render('forge-iam')), /无法读取登录状态/);
    assert.equal(stream.active, 1);
    assert.equal(stream.maxActive, 1);
  });
}

for (const lateResult of ['success', 'failure']) {
  for (const id of ['forge-iam-launcher', 'forge-iam-banner', 'forge-iam-onboarding']) {
    test(`${id} 的初始读取迟到${lateResult === 'success' ? '旧值' : '失败'}不能覆盖新订阅流`, async (t) => {
      const stream = events();
      const delayedView = Promise.withResolvers();
      let reads = 0;
      const firstView = id === 'forge-iam-onboarding' ? signedOut : ready;
      const page = await mountPage(async (path) => {
        if (path !== '/api/forge-iam/view') throw new Error(`unexpected synthetic request: ${path}`);
        reads++;
        return reads === 1 ? Response.json(firstView) : delayedView.promise;
      }, { eventSource: stream.EventSource });
      t.after(() => page.close());
      page.mount(id === 'forge-iam-launcher' ? 'forge-iam' : 'forge-iam-launcher', { wide: true });
      await page.settled();
      const oldStream = stream.streams.at(-1);
      oldStream.emit(firstView);
      page.mount(id, { wide: true });
      const newStream = stream.streams.at(-1);
      newStream.emit(id === 'forge-iam-onboarding' ? signedOut : other);
      if (lateResult === 'success') delayedView.resolve(Response.json(id === 'forge-iam-onboarding' ? ready : signedOut));
      else delayedView.reject(new Error('synthetic view failure'));
      oldStream.emit(signedOut);
      await page.settled();
      if (id === 'forge-iam-launcher') assert.match(text(page.render(id)), /synthetic-other/);
      else if (id === 'forge-iam-banner') assert.equal(page.render(id), null);
      else {
        assert.match(text(page.render(id)), /你好，我是小原，你的 AI 助手。/u);
        newStream.emit(other);
        assert.match(text(page.render(id)), /synthetic-other/);
      }
      assert.equal(stream.active, 1);
      assert.equal(stream.maxActive, 1);
    });
  }
}

for (const channel of ['HTTP', 'SSE']) {
  test(`迟到的首次 ${channel} 快照到达时按原期限核验`, async (t) => {
    const stream = events();
    const hostNow = Date.now();
    const first = { ...ready, sampledAt: hostNow, accessExpiresAt: new Date(hostNow + 1000).toISOString() };
    const initial = Promise.withResolvers();
    const confirmation = Promise.withResolvers();
    let reads = 0;
    const page = await mountPage(async (path) => {
      assert.equal(path, '/api/forge-iam/view');
      return ++reads === 1 ? initial.promise : confirmation.promise;
    }, { eventSource: stream.EventSource, now: hostNow + 120_000 });
    const expired = { ...first, state: 'expired', signedIn: false, renewal: 'unavailable', sampledAt: hostNow + 3000 };
    t.after(() => { initial.resolve(Response.json(first)); confirmation.resolve(Response.json(expired)); page.close(); });
    page.mount('forge-iam-launcher', { wide: true });
    await page.settled();
    assert.equal(reads, 1);

    page.advanceTime(3000, { advanceWall: false });
    if (channel === 'HTTP') initial.resolve(Response.json(first));
    else stream.streams.at(-1).emit(first);
    await page.settled();
    assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
    assert.equal(reads, 2);

    confirmation.resolve(Response.json(expired));
    await page.settled();
    assert.match(text(page.render('forge-iam-launcher')), /会话已过期/);
  });
}

for (const [description, confirmed, step] of [
  ['尚未配置凭据', { ...ready, gatewayCredential: { state: 'unconfigured' } }, '步骤 2 / 3'],
  ['已登出', signedOut, '步骤 1 / 3'],
]) {
  test(`首个会话快照待核验时，确认${description}后按当前状态打开向导`, async (t) => {
    const stream = events();
    const hostNow = Date.now();
    const first = { ...ready, sampledAt: hostNow, accessExpiresAt: new Date(hostNow + 1000).toISOString() };
    const initial = Promise.withResolvers();
    const confirmation = Promise.withResolvers();
    let reads = 0;
    const page = await mountPage(async (path) => {
      assert.equal(path, '/api/forge-iam/view');
      return ++reads === 1 ? initial.promise : confirmation.promise;
    }, { eventSource: stream.EventSource, now: hostNow });
    t.after(() => { initial.resolve(Response.json(first)); confirmation.resolve(Response.json(confirmed)); page.close(); });
    page.mount('forge-iam-onboarding');
    await page.settled();
    assert.equal(reads, 1);
    page.advanceTime(3000);
    initial.resolve(Response.json(first));
    await page.settled();
    assert.equal(page.render('forge-iam-onboarding'), null);
    assert.equal(reads, 2);
    confirmation.resolve(Response.json(confirmed));
    await page.settled();
    assert.ok(text(page.render('forge-iam-onboarding')).includes(step));
  });
}

test('首次网关状态待确认时，在确认缺少凭据后打开第二步', async (t) => {
  const stream = events();
  const uncertain = { ...ready, gatewayCredential: { state: 'unknown' } };
  const page = await mountPage((path) => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(uncertain);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  page.mount('forge-iam-onboarding');
  await page.settled();
  assert.equal(page.render('forge-iam-onboarding'), null);
  stream.streams.at(-1).emit({ ...ready, gatewayCredential: { state: 'unconfigured' } });
  await page.settled();
  assert.match(text(page.render('forge-iam-onboarding')), /步骤 2 \/ 3/);
});

test('迟到的共享 HTTP 新期限到达时按请求开始时间核验', async (t) => {
  const stream = events();
  const hostNow = Date.now();
  const lasting = { ...ready, sampledAt: hostNow, accessExpiresAt: new Date(hostNow + 60_000).toISOString() };
  const short = { ...lasting, accessExpiresAt: new Date(hostNow + 1000).toISOString() };
  const expired = { ...short, state: 'expired', signedIn: false, renewal: 'unavailable', sampledAt: hostNow + 3000 };
  const pending = Promise.withResolvers();
  const confirmation = Promise.withResolvers();
  let reads = 0;
  const page = await mountPage((path) => {
    assert.equal(path, '/api/forge-iam/view');
    reads++;
    if (reads === 1) return Response.json(lasting);
    return reads === 2 ? pending.promise : confirmation.promise;
  }, { eventSource: stream.EventSource, now: hostNow + 120_000 });
  t.after(() => { pending.resolve(Response.json(short)); confirmation.resolve(Response.json(expired)); page.close(); });
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  stream.streams.at(-1).emit(lasting);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);

  page.focus();
  assert.equal(reads, 2);
  page.advanceTime(3000, { advanceWall: false });
  pending.resolve(Response.json(short));
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
  assert.equal(reads, 3);

  confirmation.resolve(Response.json(expired));
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /会话已过期/);
});

for (const [description, checking, hostShift] of [
  ['立即核验', false, 0],
  ['保留在途核验', true, 0],
  ['在 Host 墙钟校准后仍保留核验', true, 1600],
]) {
  test(`迟到的后续 SSE 续期帧${description}`, async (t) => {
    const stream = events();
    const hostNow = Date.now();
    const first = { ...ready, sampledAt: hostNow, sampledMonotonicAt: 9600,
      accessExpiresAt: new Date(hostNow + (checking ? 1000 : 5000)).toISOString() };
    const staleRenewal = { ...first, sampledAt: hostNow + 500 + hostShift, sampledMonotonicAt: 10100,
      accessExpiresAt: new Date(hostNow + 2000 + hostShift).toISOString() };
    const expired = { ...staleRenewal, state: 'expired', signedIn: false, renewal: 'unavailable',
      sampledAt: hostNow + 3500 + hostShift, sampledMonotonicAt: 13100 };
    const confirmation = Promise.withResolvers();
    let reads = 0;
    let confirmationSignal;
    const page = await mountPage((path, init) => {
      assert.equal(path, '/api/forge-iam/view');
      if (++reads === 1) return Response.json(first);
      confirmationSignal = init.signal;
      return confirmation.promise;
    }, { eventSource: stream.EventSource, now: hostNow + 120_000 });
    t.after(() => { confirmation.resolve(Response.json(expired)); page.close(); });
    page.mount('forge-iam-launcher', { wide: true });
    await page.settled();
    const source = stream.streams.at(-1);
    source.emit(first);
    assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);

    page.advanceTime(3500, { advanceWall: false });
    assert.equal(reads, checking ? 2 : 1);
    const existingSignal = confirmationSignal;
    source.emit(staleRenewal);
    assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
    assert.equal(reads, 2);
    assert.equal(confirmationSignal.aborted, false);
    if (checking) assert.equal(confirmationSignal, existingSignal);

    confirmation.resolve(Response.json(expired));
    await page.settled();
    assert.match(text(page.render('forge-iam-launcher')), /会话已过期/);
  });
}

test('相同期限的两次 HTTP 回执均迟到时停止自动到期补查', async (t) => {
  const stream = events();
  const hostNow = Date.now();
  const first = { ...ready, sampledAt: hostNow, accessExpiresAt: new Date(hostNow + 1000).toISOString() };
  const reads = [];
  const page = await mountPage((path) => {
    assert.equal(path, '/api/forge-iam/view');
    const response = Promise.withResolvers();
    reads.push(response);
    if (reads.length === 1) response.resolve(Response.json(first));
    return response.promise;
  }, { eventSource: stream.EventSource, now: hostNow + 120_000 });
  t.after(() => { reads.forEach(read => read.resolve(Response.json(first))); page.close(); });
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  stream.streams.at(-1).emit(first);
  page.advanceTime(1000, { advanceWall: false });
  assert.equal(reads.length, 2);

  page.advanceTime(1100, { advanceWall: false });
  reads[1].resolve(Response.json(first));
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
  assert.equal(reads.length, 2);
  page.advanceTime(1999, { advanceWall: false });
  assert.equal(reads.length, 2);
  page.advanceTime(1, { advanceWall: false });
  assert.equal(reads.length, 3);

  page.advanceTime(1100, { advanceWall: false });
  reads[2].resolve(Response.json(first));
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
  page.advanceTime(5000, { advanceWall: false });
  assert.equal(reads.length, 3);
});

test('截止前取样的同期限 SSE 帧保留在途核验', async (t) => {
  const stream = events();
  const hostNow = Date.now();
  const first = { ...ready, sampledAt: hostNow, sampledMonotonicAt: 9600,
    accessExpiresAt: new Date(hostNow + 1000).toISOString() };
  const earlierFrame = { ...first, sampledAt: hostNow - 500, sampledMonotonicAt: 10100 };
  const confirmation = Promise.withResolvers();
  let reads = 0;
  let signal;
  const page = await mountPage((path, init) => {
    assert.equal(path, '/api/forge-iam/view');
    if (++reads === 1) return Response.json(first);
    signal = init.signal;
    return confirmation.promise;
  }, { eventSource: stream.EventSource, now: hostNow + 120_000 });
  t.after(() => { confirmation.resolve(Response.json(first)); page.close(); });
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  const sameStream = stream.streams.at(-1);
  sameStream.emit(first);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);

  page.advanceTime(1200, { advanceWall: false });
  assert.equal(reads, 2);
  const originalReadSignal = signal;
  assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
  // Its own projection lasts until 2000 ms, but it was sampled before the
  // previously adopted deadline at 1000 ms.
  sameStream.emit(earlierFrame);
  assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
  assert.equal(originalReadSignal.aborted, false);
  assert.equal(reads, 2);

  confirmation.resolve(Response.json({ ...first, sampledAt: hostNow + 200, sampledMonotonicAt: 10800 }));
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
  assert.equal(reads, 2);
});

test('无取样时间的同期限 SSE 帧保留最后一次在途核验', async (t) => {
  const stream = events();
  const now = Date.now();
  const first = { ...ready, accessExpiresAt: new Date(now + 1000).toISOString() };
  const expired = { ...first, state: 'expired', signedIn: false, renewal: 'unavailable' };
  const confirmation = Promise.withResolvers();
  let reads = 0;
  let signal;
  const page = await mountPage((path, init) => {
    assert.equal(path, '/api/forge-iam/view');
    if (++reads === 1) return Response.json(first);
    if (reads === 2) return Response.json({}, { status: 503 });
    signal = init.signal;
    return confirmation.promise;
  }, { eventSource: stream.EventSource, now });
  t.after(() => { confirmation.resolve(Response.json(expired)); page.close(); });
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  const sameStream = stream.streams.at(-1);
  sameStream.emit(first);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);

  page.advanceTime(1000);
  await page.settled();
  assert.equal(reads, 2);
  page.advanceTime(2000);
  assert.equal(reads, 3);
  assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
  const originalReadSignal = signal;
  sameStream.emit(first);
  assert.equal(originalReadSignal.aborted, false);
  assert.equal(reads, 3);

  confirmation.resolve(Response.json(expired));
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /会话已过期/);
  assert.equal(reads, 3);
});

test('长连接在投影截止后采样的同期限 SSE 帧确认有效会话', async (t) => {
  const stream = events();
  const hostNow = Date.now();
  const first = { ...ready, sampledAt: hostNow, sampledMonotonicAt: 9600,
    accessExpiresAt: new Date(hostNow + 1000).toISOString() };
  const afterClockCorrection = { ...first, sampledAt: hostNow - 500, sampledMonotonicAt: 11100 };
  let reads = 0;
  const page = await mountPage((path) => {
    assert.equal(path, '/api/forge-iam/view');
    return ++reads === 1 ? Response.json(first) : Response.json({}, { status: 503 });
  }, { eventSource: stream.EventSource, now: hostNow + 120_000 });
  t.after(() => page.close());
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  const sameStream = stream.streams.at(-1);
  sameStream.emit(first);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);

  page.advanceTime(1000, { advanceWall: false });
  await page.settled();
  assert.equal(reads, 2);
  page.advanceTime(500, { advanceWall: false });
  sameStream.emit(first);
  assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);

  sameStream.emit(afterClockCorrection);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
  assert.equal(reads, 2);
  assert.equal(sameStream.closed, false);
});

test('静默 SSE 跨访问截止时，侧栏和账号页共享一次核验且暂时清除成功状态', async (t) => {
  const stream = events();
  const now = Date.now();
  const soon = { ...ready, accessExpiresAt: new Date(now + 1000).toISOString(), renewal: 'unavailable' };
  const response = Promise.withResolvers();
  let hold = false;
  let reads = 0;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/models') return Response.json({});
    assert.equal(path, '/api/forge-iam/view');
    reads++;
    return hold ? response.promise : Response.json(soon);
  }, { eventSource: stream.EventSource, now });
  t.after(() => page.close());
  await mountAll(page);
  page.mount('forge-models');
  await page.settled();
  stream.streams.at(-1).emit(soon);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
  const before = reads;
  hold = true;

  page.advanceTime(1000);
  assert.equal(reads, before + 1);
  for (const id of ['forge-iam', 'forge-iam-launcher']) {
    assert.match(text(page.render(id)), /正在核验企业会话/);
  }
  assert.equal(page.intervalCount, 0);

  const expired = { ...soon, state: 'expired', signedIn: false, canSignIn: true };
  response.resolve(Response.json({ ...expired, renewal: 'available' }));
  await page.settled();
  for (const id of ['forge-iam', 'forge-iam-launcher', 'forge-models']) {
    assert.match(text(page.render(id)), /企业会话待续期/);
  }

  stream.streams.at(-1).emit(expired);
  for (const id of ['forge-iam', 'forge-iam-launcher']) {
    assert.match(text(page.render(id)), /会话已过期/);
  }
});

for (const outcome of ['迟到', '超时']) {
  test(`到期核验在此前开始的共享读取${outcome}后补发一次`, async (t) => {
    const stream = events();
    const now = Date.now();
    const soon = { ...ready, accessExpiresAt: new Date(now + 1000).toISOString() };
    const expired = { ...soon, state: 'expired', signedIn: false, renewal: 'unavailable' };
    const foreground = Promise.withResolvers();
    const confirmation = Promise.withResolvers();
    let waking = false;
    let wakeReads = 0;
    const page = await mountPage(async (path) => {
      if (path === '/api/forge-iam/models') return Response.json({});
      assert.equal(path, '/api/forge-iam/view');
      if (!waking) return Response.json(soon);
      return ++wakeReads === 1 ? foreground.promise : confirmation.promise;
    }, { eventSource: stream.EventSource, now });
    t.after(() => {
      foreground.resolve(Response.json(soon));
      confirmation.resolve(Response.json(expired));
      page.close();
    });
    page.mount('forge-iam');
    page.mount('forge-iam-launcher', { wide: true });
    await page.settled();
    stream.streams.at(-1).emit(soon);

    waking = true;
    page.focus();
    page.advanceTime(1000);
    assert.equal(wakeReads, 1);
    assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
    if (outcome === '超时') page.advanceTime(9000);
    else foreground.resolve(Response.json(soon));
    await page.settled();

    assert.equal(wakeReads, 2, 'the expired snapshot requires one new shared read');
    assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
    confirmation.resolve(Response.json(expired));
    await page.settled();
    assert.equal(wakeReads, 2);
    for (const id of ['forge-iam', 'forge-iam-launcher']) assert.match(text(page.render(id)), /会话已过期/);
  });
}

for (const channel of ['HTTP', '新 SSE']) {
  test(`浏览器时钟超前时，${channel} 确认的有效会话恢复入口`, async (t) => {
    const stream = events();
    const now = Date.now();
    const stillReady = { ...ready, accessExpiresAt: new Date(now + 1000).toISOString() };
    const verification = Promise.withResolvers();
    let clockAhead = false;
    let verificationReads = 0;
    const page = await mountPage(async (path) => {
      assert.equal(path, '/api/forge-iam/view');
      if (!clockAhead) return Response.json(stillReady);
      verificationReads++;
      return verification.promise;
    }, { eventSource: stream.EventSource, now });
    t.after(() => { verification.resolve(Response.json(stillReady)); page.close(); });
    page.mount('forge-iam');
    page.mount('forge-iam-launcher', { wide: true });
    page.mount('forge-models');
    await page.settled();
    const original = stream.streams.at(-1);
    original.emit(stillReady);

    clockAhead = true;
    page.advanceTime(1200);
    assert.equal(verificationReads, 1);
    assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
    assert.match(text(page.render('forge-models')), /正在核验企业会话/);
    if (channel === 'HTTP') verification.resolve(Response.json(stillReady));
    else {
      original.fail();
      await page.tick();
      const reopened = stream.streams.at(-1);
      assert.notEqual(reopened, original);
      reopened.emit(stillReady);
    }
    await page.settled();

    const source = stream.streams.at(-1);
    source.emit(stillReady);
    page.advanceTime(2000);
    assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
    assert.match(text(page.render('forge-iam')), /已登录企业账号/);
    assert.doesNotMatch(text(page.render('forge-models')), /正在核验企业会话/);
    assert.equal(verificationReads, 1, 'an unchanged deadline must not start a verification loop');
    source.emit({ ...stillReady, state: 'expired', signedIn: false, renewal: 'unavailable' });
    assert.match(text(page.render('forge-iam-launcher')), /会话已过期/);
  });
}

for (const retrySucceeds of [true, false]) {
  test(`到期 GET 超时后共享补查${retrySucceeds ? '确认过期' : '达到重试上限'}`, async (t) => {
    const stream = events();
    const now = Date.now();
    const soon = { ...ready, accessExpiresAt: new Date(now + 1000).toISOString() };
    const expired = { ...soon, state: 'expired', signedIn: false, renewal: 'unavailable' };
    const stalled = Promise.withResolvers();
    let checking = false;
    let reads = 0;
    const page = await mountPage(async (path) => {
      assert.equal(path, '/api/forge-iam/view');
      if (!checking) return Response.json(soon);
      if (++reads === 1) return stalled.promise;
      return retrySucceeds ? Response.json(expired) : Response.json({}, { status: 503 });
    }, { eventSource: stream.EventSource, now });
    t.after(() => { stalled.resolve(Response.json(soon)); page.close(); });
    page.mount('forge-iam-launcher', { wide: true });
    await page.settled();
    stream.streams.at(-1).emit(soon);

    checking = true;
    page.advanceTime(1000);
    assert.equal(reads, 1);
    page.advanceTime(10000);
    await page.settled();
    assert.equal(reads, 1);
    page.advanceTime(1999);
    assert.equal(reads, 1, 'a failed verification must back off before retrying');
    page.advanceTime(1);
    await page.settled();
    assert.equal(reads, 2);
    assert.match(text(page.render('forge-iam-launcher')), retrySucceeds ? /会话已过期/ : /正在核验企业会话/);
    page.advanceTime(30000);
    await page.settled();
    assert.equal(reads, 2, 'a quiet live stream must not trigger unlimited verification retries');
  });
}

for (const holdEarlyRead of [false, true]) {
  test(`按 Host 剩余期限复核有效会话${holdEarlyRead ? '且迟到快照不延长期限' : '且无需唤醒或 SSE'}`, async (t) => {
    const stream = events();
    const hostStart = Date.now();
    const duration = 4000;
    const readyView = { ...ready, sampledAt: hostStart, accessExpiresAt: new Date(hostStart + duration).toISOString() };
    const early = Promise.withResolvers();
    const confirmation = Promise.withResolvers();
    let hostNow = hostStart;
    let reads = 0;
    let waking = false;
    const page = await mountPage(async (path) => {
      if (path === '/api/forge-iam/models') return Response.json({});
      assert.equal(path, '/api/forge-iam/view');
      reads++;
      if (hostNow >= hostStart + duration) return confirmation.promise;
      if (waking) return early.promise;
      return Response.json(readyView);
    }, { eventSource: stream.EventSource, now: hostStart + 120_000 });
    t.after(() => {
      early.resolve(Response.json(readyView));
      confirmation.resolve(Response.json({ ...readyView, state: 'expired', signedIn: false, renewal: 'unavailable' }));
      page.close();
    });
    page.mount('forge-iam');
    page.mount('forge-iam-launcher', { wide: true });
    await page.settled();
    stream.streams.at(-1).emit(readyView);
    assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
    const before = reads;

    if (holdEarlyRead) {
      waking = true;
      page.focus();
      assert.equal(reads, before + 1);
    }
    hostNow += duration - 1;
    page.advanceTime(duration - 1, { advanceWall: false });
    assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
    hostNow++;
    page.advanceTime(1, { advanceWall: false });
    assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);

    if (holdEarlyRead) {
      early.resolve(Response.json(readyView));
      await page.settled();
      assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
    }
    assert.equal(reads, before + (holdEarlyRead ? 2 : 1));
    confirmation.resolve(Response.json({ ...readyView, sampledAt: hostNow, state: 'expired', signedIn: false, renewal: 'unavailable' }));
    await page.settled();
    for (const id of ['forge-iam', 'forge-iam-launcher']) assert.match(text(page.render(id)), /会话已过期/);
  });
}

test('共享读取失败后迟到的待核验目录保留当前视图和 SSE', async (t) => {
  const stream = events();
  const now = Date.now();
  const first = { ...ready, sampledAt: now, sampledMonotonicAt: 9600, accessExpiresAt: new Date(now + 120_000).toISOString() };
  const lateDirectory = { ...first, accessExpiresAt: new Date(now + 1000).toISOString() };
  const expired = { ...lateDirectory, state: 'expired', signedIn: false, renewal: 'unavailable',
    sampledAt: now + 2000, sampledMonotonicAt: 11600 };
  const directory = Promise.withResolvers();
  let waking = false;
  let reads = 0;
  let directoryReads = 0;
  const page = await mountPage((path) => {
    if (path === '/api/forge-iam/models') {
      if (!waking) return Response.json({});
      directoryReads++;
      return directory.promise;
    }
    assert.equal(path, '/api/forge-iam/view');
    if (!waking) return Response.json(first);
    reads++;
    return Response.json({}, { status: 503 });
  }, { eventSource: stream.EventSource, now });
  t.after(() => { directory.resolve(Response.json({ view: lateDirectory })); page.close(); });
  page.mount('forge-iam');
  await page.settled();
  const source = stream.streams.at(-1);
  source.emit(first);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);

  waking = true;
  page.focus();
  await page.settled();
  assert.equal(reads, 1);
  assert.equal(directoryReads, 1);
  page.advanceTime(2000);
  directory.resolve(Response.json({ view: lateDirectory }));
  await page.settled();
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);
  assert.equal(source.closed, false);
  assert.equal(reads, 1);

  source.emit(expired);
  assert.match(text(page.render('forge-iam')), /会话已过期/);
});

test('到期前的旧目录快照保留第二次在途核验', async (t) => {
  const stream = events();
  const now = Date.now();
  const soon = { ...ready, sampledAt: now, sampledMonotonicAt: 9600, accessExpiresAt: new Date(now + 1000).toISOString() };
  const expired = { ...soon, state: 'expired', signedIn: false, renewal: 'unavailable', sampledAt: now + 3000 };
  const directory = Promise.withResolvers();
  const secondCheck = Promise.withResolvers();
  let waking = false;
  let reads = 0;
  let directoryReads = 0;
  let signal;
  const page = await mountPage((path, init) => {
    if (path === '/api/forge-iam/models') {
      if (!waking) return Response.json({});
      directoryReads++;
      return directory.promise;
    }
    assert.equal(path, '/api/forge-iam/view');
    if (!waking) return Response.json(soon);
    if (++reads <= 2) return Response.json({}, { status: 503 });
    signal = init.signal;
    return secondCheck.promise;
  }, { eventSource: stream.EventSource, now });
  t.after(() => { directory.resolve(Response.json({ view: soon })); secondCheck.resolve(Response.json(expired)); page.close(); });
  page.mount('forge-iam');
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  stream.streams.at(-1).emit(soon);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);

  waking = true;
  page.focus();
  await page.settled();
  assert.equal(directoryReads, 1);
  assert.equal(reads, 1);
  page.advanceTime(1000);
  await page.settled();
  assert.equal(reads, 2);
  page.advanceTime(2000);
  await page.settled();
  assert.equal(reads, 3);

  directory.resolve(Response.json({ view: soon }));
  await page.settled();
  secondCheck.resolve(Response.json(expired));
  await page.settled();
  for (const id of ['forge-iam', 'forge-iam-launcher']) assert.match(text(page.render(id)), /会话已过期/);
  assert.equal(signal.aborted, false);
  assert.equal(reads, 3);
});

test('目录确认续期并废弃旧读取后为仍待核验的订阅者补查', async (t) => {
  const stream = events();
  const now = Date.now();
  const soon = { ...ready, accessExpiresAt: new Date(now + 1000).toISOString() };
  const renewed = { ...soon, accessExpiresAt: new Date(now + 120_000).toISOString() };
  const expired = { ...soon, state: 'expired', signedIn: false, renewal: 'unavailable' };
  const directory = Promise.withResolvers();
  const deadlineRead = Promise.withResolvers();
  let waking = false;
  let reads = 0;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/models') return waking ? directory.promise : Response.json({});
    assert.equal(path, '/api/forge-iam/view');
    if (!waking) return Response.json(soon);
    reads++;
    if (reads === 1) return Response.json({}, { status: 503 });
    return reads === 2 ? deadlineRead.promise : Response.json(renewed);
  }, { eventSource: stream.EventSource, now });
  t.after(() => { directory.resolve(Response.json({ view: renewed })); deadlineRead.resolve(Response.json(expired)); page.close(); });
  page.mount('forge-iam');
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  stream.streams.at(-1).emit(soon);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);

  waking = true;
  page.focus();
  await page.settled();
  page.advanceTime(1000);
  assert.equal(reads, 2);
  directory.resolve(Response.json({ view: renewed }));
  await page.settled();
  deadlineRead.resolve(Response.json(expired));
  await page.settled();
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);
  assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);

  page.advanceTime(2000);
  await page.settled();
  assert.equal(reads, 3);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
});

for (const frame of ['同期限', '已退出']) {
  test(`到期共享读取遇到旧流的${frame}帧时按当前会话处理`, async (t) => {
    const stream = events();
    const now = Date.now();
    const soon = { ...ready, accessExpiresAt: new Date(now + 1000).toISOString() };
    const response = Promise.withResolvers();
    let checking = false;
    let reads = 0;
    let signal;
    const page = await mountPage(async (path, init) => {
      assert.equal(path, '/api/forge-iam/view');
      if (!checking) return Response.json(soon);
      reads++;
      signal = init.signal;
      return Response.json(await response.promise);
    }, { eventSource: stream.EventSource, now });
    t.after(() => { response.resolve(soon); page.close(); });
    page.mount('forge-iam-launcher', { wide: true });
    await page.settled();
    const original = stream.streams.at(-1);
    original.emit(soon);

    checking = true;
    page.advanceTime(1000);
    assert.equal(reads, 1);
    original.emit(frame === '同期限' ? soon : signedOut);
    assert.equal(signal.aborted, frame === '已退出');
    if (frame === '同期限') {
      assert.equal(original.closed, false);
      assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
    }
    response.resolve(soon);
    await page.settled();
    assert.equal(reads, 1);
    assert.match(text(page.render('forge-iam-launcher')), frame === '同期限' ? /AI 服务已就绪/ : /企业账号未登录/);
    assert.equal(stream.maxActive, 1);
  });
}

test('恢复前台时共用一次视图读取，新 SSE 帧优先于迟到的读取', async (t) => {
  const stream = events();
  const response = Promise.withResolvers();
  let hold = false;
  let reads = 0;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/models') return Response.json({});
    assert.equal(path, '/api/forge-iam/view');
    reads++;
    return hold ? response.promise : Response.json(ready);
  }, { eventSource: stream.EventSource });
  t.after(() => page.close());
  await mountAll(page);
  const source = stream.streams.at(-1);
  source.emit(ready);
  const before = reads;
  hold = true;

  page.visibility('hidden');
  assert.equal(reads, before);
  page.visibility('visible');
  page.focus();
  assert.equal(reads, before + 1);
  assert.equal(stream.active, 1);
  source.emit(other);
  response.resolve(Response.json(ready));
  await page.settled();
  for (const id of ['forge-iam', 'forge-iam-launcher']) {
    assert.match(text(page.render(id)), /synthetic-other/);
  }
});

test('前台核验先采纳新视图时废弃原 SSE 排队的旧帧', async (t) => {
  const stream = events();
  const now = Date.now();
  const first = { ...ready, accessExpiresAt: new Date(now + 60_000).toISOString() };
  const renewed = { ...first, accessExpiresAt: new Date(now + 120_000).toISOString() };
  let view = first;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/models') return Response.json({});
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(view);
  }, { eventSource: stream.EventSource, now });
  t.after(() => page.close());
  await mountAll(page);
  const source = stream.streams.at(-1);
  source.emit(first);
  view = renewed;
  page.focus();
  await page.settled();

  source.emit({ ...first, state: 'expired', signedIn: false, renewal: 'available' });
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
  assert.doesNotMatch(text(page.render('forge-iam')), /待续期/);
  assert.equal(source.closed, true);
  assert.equal(stream.active, 1);
  stream.streams.at(-1).emit(signedOut);
  assert.match(text(page.render('forge-iam-launcher')), /企业账号未登录/);
});

test('SSE 首帧迟到时初始读取的访问期限触发一次共享核验', async (t) => {
  const stream = events();
  const now = Date.now();
  const first = { ...ready, accessExpiresAt: new Date(now + 1000).toISOString() };
  const response = Promise.withResolvers();
  let reads = 0;
  let waiting = false;
  const page = await mountPage(async (path) => {
    assert.equal(path, '/api/forge-iam/view');
    reads++;
    return waiting ? response.promise : Response.json(first);
  }, { eventSource: stream.EventSource, now });
  t.after(() => { response.resolve(Response.json(first)); page.close(); });
  page.mount('forge-iam-launcher', { wide: true });
  page.mount('forge-iam');
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);
  const before = reads;
  waiting = true;

  page.advanceTime(1000);
  assert.equal(reads, before + 1, 'the initial GET must be enough to start the shared deadline read');
  for (const id of ['forge-iam', 'forge-iam-launcher']) {
    assert.match(text(page.render(id)), /正在核验企业会话/);
  }
  response.resolve(Response.json({ ...first, state: 'expired', signedIn: false, renewal: 'unavailable' }));
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /会话已过期/);
});

test('恢复前台的旧目录响应不能覆盖已经核验的会话视图', async (t) => {
  const stream = events();
  const now = Date.now();
  const beforeWake = { ...ready, accessExpiresAt: new Date(now + 2000).toISOString() };
  const renewed = { ...ready, accessExpiresAt: new Date(now + 120_000).toISOString() };
  const directory = Promise.withResolvers();
  let waking = false;
  let directoryReads = 0;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/models') {
      directoryReads++;
      return waking ? directory.promise : Response.json({});
    }
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(waking ? renewed : beforeWake);
  }, { eventSource: stream.EventSource, now });
  t.after(() => page.close());
  page.mount('forge-iam');
  await page.settled();
  stream.streams.at(-1).emit(beforeWake);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);
  const before = directoryReads;
  waking = true;
  page.focus();
  await page.settled();
  assert.equal(directoryReads, before + 1, 'the catalogue read must start before the session read resolves');
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);

  page.advanceTime(2000);
  directory.resolve(Response.json({ view: beforeWake }));
  await page.settled();
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);
  assert.doesNotMatch(text(page.render('forge-iam')), /正在核验企业会话/);
});

test('恢复前台的旧会话响应不能覆盖目录已确认的续期', async (t) => {
  const stream = events();
  const now = Date.now();
  const beforeWake = { ...ready, accessExpiresAt: new Date(now + 2000).toISOString() };
  const renewed = { ...ready, accessExpiresAt: new Date(now + 120_000).toISOString() };
  const session = Promise.withResolvers();
  let waking = false;
  let sessionReads = 0;
  let directoryReads = 0;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/models') {
      if (!waking) return Response.json({});
      directoryReads++;
      return Response.json({ view: renewed });
    }
    assert.equal(path, '/api/forge-iam/view');
    if (!waking) return Response.json(beforeWake);
    sessionReads++;
    return session.promise;
  }, { eventSource: stream.EventSource, now });
  t.after(() => { session.resolve(Response.json(beforeWake)); page.close(); });
  page.mount('forge-iam');
  await page.settled();
  stream.streams.at(-1).emit(beforeWake);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);

  waking = true;
  page.focus();
  await page.settled();
  assert.equal(sessionReads, 1);
  assert.equal(directoryReads, 1);
  page.advanceTime(2000);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);

  session.resolve(Response.json(beforeWake));
  await page.settled();
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);
  assert.doesNotMatch(text(page.render('forge-iam')), /正在核验企业会话/);
});

test('目录先确认续期后旧 SSE 帧不能覆盖账号状态', async (t) => {
  const stream = events();
  const now = Date.now();
  const beforeWake = { ...ready, sampledAt: now, accessExpiresAt: new Date(now + 2000).toISOString() };
  const stale = { ...beforeWake, sampledAt: now + 2000, state: 'expired', signedIn: false, renewal: 'available',
    refreshExpiresAt: new Date(now + 240_000).toISOString() };
  const renewed = { ...beforeWake, sampledAt: now + 2001, accessExpiresAt: new Date(now + 120_000).toISOString() };
  const session = Promise.withResolvers();
  let waking = false;
  let sessionReads = 0;
  let directoryReads = 0;
  let sessionSignal;
  const page = await mountPage(async (path, init) => {
    if (path === '/api/forge-iam/models') {
      if (!waking) return Response.json({});
      directoryReads++;
      return Response.json({ view: renewed });
    }
    assert.equal(path, '/api/forge-iam/view');
    if (!waking) return Response.json(beforeWake);
    sessionReads++;
    sessionSignal = init.signal;
    return session.promise;
  }, { eventSource: stream.EventSource, now });
  t.after(() => { session.resolve(Response.json(stale)); page.close(); });
  page.mount('forge-iam');
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  const original = stream.streams.at(-1);
  original.emit(beforeWake);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);

  waking = true;
  page.focus();
  await page.settled();
  assert.equal(sessionReads, 1);
  assert.equal(directoryReads, 1);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);

  original.emit(stale);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);
  assert.equal(original.closed, true);
  assert.equal(sessionSignal.aborted, true);
  session.resolve(Response.json(stale));
  await page.settled();
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);

  stream.streams.at(-1).emit(renewed);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
  assert.equal(stream.maxActive, 1);
});

test('纯轮询时目录先确认续期会废弃所有订阅者的旧共享读取', async (t) => {
  const now = Date.now();
  const beforeWake = { ...ready, sampledAt: now, accessExpiresAt: new Date(now + 2000).toISOString() };
  const renewed = { ...beforeWake, sampledAt: now + 2001, accessExpiresAt: new Date(now + 120_000).toISOString() };
  const stale = { ...beforeWake, sampledAt: now + 2000, state: 'expired', signedIn: false, renewal: 'unavailable' };
  const pending = Promise.withResolvers();
  let waking = false;
  let reads = 0;
  let directoryReads = 0;
  let signal;
  const page = await mountPage((path, init) => {
    if (path === '/api/forge-iam/models') {
      if (waking) directoryReads++;
      return Response.json(waking ? { view: renewed } : {});
    }
    assert.equal(path, '/api/forge-iam/view');
    if (!waking) return Response.json(beforeWake);
    if (++reads > 1) return Response.json(renewed);
    signal = init.signal;
    return pending.promise;
  }, { now });
  t.after(() => { pending.resolve(Response.json(stale)); page.close(); });
  page.mount('forge-iam');
  page.mount('forge-iam-launcher', { wide: true });
  await page.settled();
  assert.equal(page.intervalCount, 1);
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);

  waking = true;
  page.focus();
  await page.settled();
  assert.equal(reads, 1);
  assert.equal(directoryReads, 1);
  pending.resolve(Response.json(stale));
  await page.settled();
  assert.match(text(page.render('forge-iam')), /已登录企业账号/);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
  assert.equal(signal.aborted, true);

  await page.tick();
  assert.equal(reads, 2);
  page.advanceTime(2000);
  assert.match(text(page.render('forge-iam-launcher')), /AI 服务已就绪/);
});

test('已过期的会话跨过续期窗口后共享核验并显示重新登录入口', async (t) => {
  const stream = events();
  const now = Date.now();
  const renewable = { ...ready, state: 'expired', signedIn: false, renewal: 'available',
    accessExpiresAt: new Date(now - 1000).toISOString(), refreshExpiresAt: new Date(now + 1000).toISOString() };
  const response = Promise.withResolvers();
  let waiting = false;
  let reads = 0;
  const page = await mountPage(async (path) => {
    assert.equal(path, '/api/forge-iam/view');
    reads++;
    return waiting ? response.promise : Response.json(renewable);
  }, { eventSource: stream.EventSource, now });
  t.after(() => { response.resolve(Response.json(renewable)); page.close(); });
  page.mount('forge-iam-launcher', { wide: true });
  page.mount('forge-iam');
  await page.settled();
  stream.streams.at(-1).emit(renewable);
  assert.match(text(page.render('forge-iam-launcher')), /企业会话待续期/);
  const before = reads;
  waiting = true;

  page.advanceTime(1000);
  assert.equal(reads, before + 1);
  assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
  response.resolve(Response.json({ ...renewable, renewal: 'unavailable', canSignIn: true }));
  await page.settled();
  assert.match(text(page.render('forge-iam-launcher')), /会话已过期/);
  assert.ok(button(page, 'forge-iam', '登录企业账号'));
});

for (const [scenario, canSignIn, verify] of [
  ['已核验过期且可重新登录', true, false],
  ['已核验过期且暂不可登录', false, false],
  ['正在核验本地期限', true, true],
]) {
  test(`侧栏在${scenario}时按 Host 会话状态执行主动作`, async (t) => {
    const stream = events();
    const now = Date.now();
    const renewable = { ...ready, state: 'expired', signedIn: false, renewal: 'available', canSignIn,
      refreshExpiresAt: new Date(now + 1000).toISOString() };
    const requests = [];
    const page = await mountPage(async (path, init) => {
      requests.push([path, init?.method ?? 'GET']);
      if (verify && requests.length > 1) return Response.json({}, { status: 503 });
      return Response.json(renewable);
    }, { eventSource: stream.EventSource, now });
    t.after(() => page.close());
    page.mount('forge-iam-launcher', { wide: true });
    await page.settled();
    stream.streams.at(-1).emit(renewable);
    if (verify) {
      page.advanceTime(1000);
      await page.settled();
      assert.match(text(page.render('forge-iam-launcher')), /正在核验企业会话/);
    }
    const primary = nodes(page.render('forge-iam-launcher')).find(node => node.props?.className === 'fiam-launcher-btn');
    if (canSignIn && !verify) assert.match(primary.props['aria-label'], /点击重新登录/);
    requests.length = 0;
    primary.props.onClick({ stopPropagation() {} });
    await page.settled();
    if (canSignIn && !verify) {
      // 重新登录 = 导航到壳登录路由，不发任何请求。
      assert.deepEqual(page.locations, ['/__heluo_desktop_iam__/sign-in']);
      assert.deepEqual(requests, []);
    } else {
      assert.deepEqual(page.locations, []);
      assert.deepEqual(requests, [['/api/forge-iam/view', 'GET']]);
    }
  });
}
