import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createView } from '../src/state.mjs';

const ready = { state: 'ready', configured: true, signedIn: true, canSignIn: false, canSignOut: true, principal: 'synthetic-user', error: null };
const failed = { state: 'error', configured: true, signedIn: false, canSignIn: true, canSignOut: false, principal: null, error: 'IAM_CREDENTIALS_CLEAR_FAILED' };
const signedOut = { ...failed, state: 'signed-out', error: null };

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function mountPanel(fetch) {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  const cells = [];
  const effects = [];
  const cleanups = [];
  const timers = new Map();
  const deadlines = new Map();
  const locations = [];
  let cursor = 0;
  let nextTimer = 0;
  let Panel;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const index = cursor++;
      if (!(index in cells)) cells[index] = initial;
      return [cells[index], (next) => { cells[index] = typeof next === 'function' ? next(cells[index]) : next; }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in cells)) cells[index] = { current: initial };
      return cells[index];
    },
    useCallback(fn) { cursor++; return fn; },
    useEffect(fn) {
      const index = cursor++;
      if (!(index in cells)) { cells[index] = true; effects.push(fn); }
    },
  };
  const window = {
    __ModuleLoader__: { load(definition) {
      const plugin = definition.factory((name) => {
        assert.equal(name, 'react');
        return React;
      });
      plugin.apply({ slots: {
        inject(_name, register) { register(); },
        register(options, component) { if (options.name === 'settings.section' && options.id === 'forge-iam') Panel = component; },
      } });
    } },
    location: { assign: (url) => locations.push(url) },
  };
  runInNewContext(source, {
    window, fetch, AbortController,
    setInterval: (fn) => { const id = ++nextTimer; timers.set(id, fn); return id; },
    clearInterval: (id) => timers.delete(id),
    setTimeout: (fn) => { const id = ++nextTimer; deadlines.set(id, fn); return id; },
    clearTimeout: (id) => deadlines.delete(id),
  });
  assert.ok(Panel);
  const render = () => { cursor = 0; return Panel(); };
  render();
  for (const effect of effects.splice(0)) {
    const cleanup = effect();
    if (typeof cleanup === 'function') cleanups.push(cleanup);
  }
  await new Promise(setImmediate);
  const text = (node) => typeof node === 'string' ? node : node?.children?.map(text).join('') ?? '';
  const findButton = (node, label) => {
    if (!node || typeof node !== 'object') return undefined;
    if (node.type === 'button' && text(node) === label) return node;
    for (const child of node.children ?? []) {
      const found = findButton(child, label);
      if (found) return found;
    }
    return undefined;
  };
  return {
    render, text, findButton, locations,
    tick() { assert.equal(timers.size, 1); return [...timers.values()][0](); },
    close() { for (const cleanup of cleanups) cleanup(); assert.equal(timers.size, 0); },
  };
}

for (const [state, label] of [
  ['configured', '已保存'],
  ['unconfigured', '未保存'],
  ['unknown', '凭据状态尚未确认'],
  ['owner-mismatch', '属于其他账号，请核对记录'],
  ['invalid', '记录不一致，已保留'],
]) {
  test(`account page reports credential state ${state} without guessing`, async (t) => {
    const panel = await mountPanel(async () => Response.json({ ...ready, gatewayCredential: { state } }));
    t.after(() => panel.close());
    if (state === 'configured') {
      assert.match(panel.text(panel.render()), /AI 服务 · 已就绪/);
      panel.findButton(panel.render(), '更换密钥').props.onClick();
    }
    assert.ok(panel.text(panel.render()).includes(`个人访问凭证：${label}`));
  });
}

test('a poll during sign-out cannot restore ready or start a duplicate sign-out', async (t) => {
  const post = deferred();
  let posts = 0;
  const panel = await mountPanel(async (url) => {
    if (url === '/api/forge-iam/view') return Response.json({ ...ready, gatewayCredential: { state: 'configured' } });
    assert.equal(url, '/api/forge-iam/sign-out');
    posts++;
    return post.promise;
  });
  t.after(() => { post.resolve(Response.json({ view: failed }, { status: 503 })); panel.close(); });
  let tree = panel.render();
  assert.match(panel.text(tree), /AI 服务 · 已就绪/);
  const button = panel.findButton(tree, '退出');
  assert.ok(button);
  const first = button.props.onClick();
  await button.props.onClick();
  assert.equal(posts, 1);
  await panel.tick();
  tree = panel.render();
  assert.doesNotMatch(panel.text(tree), /已登录|synthetic-user/);
  assert.equal(panel.findButton(tree, '刷新').props.disabled, true);
  // The credential step folds while signed out; opening it must not change the
  // pending sign-out guard.
  panel.findButton(tree, '登录后可配置').props.onClick();
  tree = panel.render();
  assert.match(panel.text(tree), /个人访问凭证：凭据状态尚未确认/);
  assert.doesNotMatch(panel.text(tree), /个人访问凭证：未保存/);
  assert.equal(panel.findButton(tree, '保存凭据').props.disabled, true);
  post.resolve(Response.json({ view: failed, error: { code: 'IAM_CREDENTIALS_CLEAR_FAILED' } }, { status: 503 }));
  await first;
  tree = panel.render();
  assert.doesNotMatch(panel.text(tree), /已登录|synthetic-user/);
  assert.match(panel.text(tree), /无法清除本设备的登录信息/);
  assert.equal(panel.text(tree).split('无法清除本设备的登录信息').length - 1, 1);
});

test('an earlier manual refresh cannot overwrite a completed sign-out', async (t) => {
  const oldRead = deferred();
  let reads = 0;
  const panel = await mountPanel(async (url) => {
    if (url === '/api/forge-iam/view') return ++reads === 1 ? Response.json(ready) : oldRead.promise;
    assert.equal(url, '/api/forge-iam/sign-out');
    return Response.json({ view: signedOut, logoutUrl: null, revocation: 'ok' });
  });
  t.after(() => { oldRead.resolve(Response.json(ready)); panel.close(); });
  const tree = panel.render();
  const refresh = panel.findButton(tree, '刷新').props.onClick();
  await panel.findButton(tree, '退出').props.onClick();
  oldRead.resolve(Response.json(ready));
  await refresh;
  assert.doesNotMatch(panel.text(panel.render()), /已登录|synthetic-user/);
});

test('a credential operation begun before sign-out cannot revive the old view', async (t) => {
  const credential = deferred();
  const initial = { ...ready, gatewayCredential: { state: 'configured' } };
  const panel = await mountPanel(async (url, init) => {
    if (url === '/api/forge-iam/view') return Response.json(initial);
    if (url === '/api/forge-iam/credential') { assert.equal(init.method, 'DELETE'); return credential.promise; }
    assert.equal(url, '/api/forge-iam/sign-out');
    return Response.json({ view: signedOut, logoutUrl: null, revocation: 'ok' });
  });
  t.after(() => { credential.resolve(Response.json({ view: initial })); panel.close(); });
  let tree = panel.render();
  panel.findButton(tree, '更换密钥').props.onClick();
  tree = panel.render();
  const clearing = panel.findButton(tree, '清除凭据').props.onClick();
  await panel.findButton(tree, '退出').props.onClick();
  credential.resolve(Response.json({ view: initial }));
  await clearing;
  assert.doesNotMatch(panel.text(panel.render()), /已登录|synthetic-user/);
});

test('a login click navigates the workspace to the shell route and never calls sign-in', async (t) => {
  const initial = { ...ready, state: 'expired', canSignIn: true };
  const panel = await mountPanel(async (url) => {
    if (url === '/api/forge-iam/view') return Response.json(initial);
    throw new Error(`unexpected synthetic request: ${url}`);
  });
  t.after(() => panel.close());
  await panel.findButton(panel.render(), '登录企业账号').props.onClick();
  assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
  // 登录即导航：点击后不开窗、不请求 sign-in，等待壳完成并由轮询回传视图。
  assert.doesNotMatch(panel.text(panel.render()), /浏览器未打开|等待浏览器登录/);
});

test('desktop re-sign-in clears the previous sign-out notice on the account page', async (t) => {
  const desktopReady = { ...ready, loginPresentation: 'desktop' };
  let current = desktopReady;
  const panel = await mountPanel(async (url) => {
    if (url === '/api/forge-iam/view') return Response.json(current);
    assert.equal(url, '/api/forge-iam/sign-out');
    current = { ...signedOut, loginPresentation: 'desktop' };
    return Response.json({ view: current, logoutUrl: null, revocation: 'ok' });
  });
  t.after(() => panel.close());
  await panel.findButton(panel.render(), '退出').props.onClick();
  assert.match(panel.text(panel.render()), /已退出，服务器已确认令牌撤销/u);
  await panel.findButton(panel.render(), '登录企业账号').props.onClick();
  assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
  current = desktopReady;
  await panel.tick();
  await new Promise(setImmediate);
  const text = panel.text(panel.render());
  assert.match(text, /synthetic-user/u);
  assert.equal(text.includes('已退出，服务器已确认令牌撤销'), false);
});

for (const [code, notice] of [
  ['IAM_CLIENT_AUTH_UNVERIFIED', /联系管理员核对本机预置的客户端密钥/u],
  ['IAM_CLIENT_AUTH_CHANGED', /客户端认证已变化，请刷新登录状态后重新登录/u],
  ['IAM_CLIENT_AUTH_CONTEXT_INVALID', /当前会话与企业登录配置不匹配，请重新登录/u],
]) {
  test(`the account panel guides recovery when the Host reports ${code}`, async (t) => {
    // sign-in 由桌面壳发起；客户端侧这些错误码经轮询视图的 error 字段到达。
    const panel = await mountPanel(async (url) => {
      if (url === '/api/forge-iam/view') return Response.json({ ...signedOut, error: code });
      throw new Error(`unexpected synthetic request: ${url}`);
    });
    t.after(() => panel.close());
    const text = panel.text(panel.render());
    assert.ok(notice.test(text), `the account panel must show recovery guidance for ${code}`);
    assert.doesNotMatch(text, /操作未完成，请重试/u);
    assert.deepEqual(panel.locations, []);
  });
}

test('sign-out never redirects the workspace even when the response carries a logout URL', async (t) => {
  const panel = await mountPanel(async (url) => {
    if (url === '/api/forge-iam/view') return Response.json(ready);
    assert.equal(url, '/api/forge-iam/sign-out');
    return Response.json({ view: signedOut, revocation: 'ok', logoutUrl: 'https://idp.corp.example/logout' });
  });
  t.after(() => panel.close());
  await panel.findButton(panel.render(), '退出').props.onClick();
  assert.match(panel.text(panel.render()), /已退出，服务器已确认令牌撤销/u);
  assert.deepEqual(panel.locations, []);
});

test('a failed remote revocation remains visible after local sign-out', async (t) => {
  const panel = await mountPanel(async (url) => {
    if (url === '/api/forge-iam/view') return Response.json(ready);
    return Response.json({ view: { ...signedOut, error: 'IAM_REVOCATION_FAILED' }, revocation: 'failed', logoutUrl: null });
  });
  t.after(() => panel.close());
  await panel.findButton(panel.render(), '退出').props.onClick();
  const text = panel.text(panel.render());
  assert.match(text, /已在此设备退出。服务器拒绝撤销令牌/);
  assert.equal(text.split('已在此设备退出。服务器拒绝撤销令牌').length - 1, 1);
  assert.doesNotMatch(text, /synthetic-user/);
});

for (const outcome of ['503', '503-no-view', '403', 'network', 'success']) {
  test(`sign-out ${outcome} never allows an older poll to revive the prior view`, async (t) => {
    const poll = deferred();
    let reads = 0;
    const panel = await mountPanel(async (url, init) => {
      if (url === '/api/forge-iam/view') {
        if (++reads === 1) return Response.json(ready);
        return poll.promise;
      }
      assert.equal(url, '/api/forge-iam/sign-out');
      assert.equal(init.method, 'POST');
      if (outcome === 'network') throw new Error('synthetic network failure');
      if (outcome === '503') return Response.json({ view: failed, revocation: 'unknown', error: { code: 'IAM_CREDENTIALS_CLEAR_FAILED' } }, { status: 503 });
      if (outcome === '503-no-view') return Response.json({ error: { code: 'IAM_CREDENTIALS_CLEAR_FAILED' } }, { status: 503 });
      if (outcome === '403') return Response.json({ error: { code: 'IAM_UNAUTHENTICATED' } }, { status: 403 });
      return Response.json({ view: signedOut, logoutUrl: null, revocation: 'ok' });
    });
    t.after(() => { poll.resolve(Response.json(ready)); panel.close(); });
    let tree = panel.render();
    assert.match(panel.text(tree), /已登录/);
    assert.match(panel.text(tree), /synthetic-user/);
    const inFlight = panel.tick();
    const button = panel.findButton(tree, '退出');
    assert.ok(button);
    await button.props.onClick();
    tree = panel.render();
    assert.doesNotMatch(panel.text(tree), /已登录|synthetic-user/);
    assert.equal(panel.findButton(tree, '退出'), undefined);
    if (outcome === '503') assert.match(panel.text(tree), /无法清除本设备的登录信息/);
    if (outcome === 'network') assert.match(panel.text(tree), /无法连接服务/);
    assert.equal(panel.locations.length, 0);
    poll.resolve(Response.json(ready));
    await inFlight;
    tree = panel.render();
    assert.doesNotMatch(panel.text(tree), /已登录|synthetic-user/);
    assert.equal(panel.findButton(tree, '退出'), undefined);
  });
}

test('the account panel retries an unconfirmed sign-out on explicit user action', async (t) => {
  let posts = 0;
  const unconfirmed = createView('error', { error: 'IAM_CREDENTIALS_CLEAR_FAILED' });
  const panel = await mountPanel(async (url, init) => {
    if (url === '/api/forge-iam/view') return Response.json(ready);
    assert.equal(url, '/api/forge-iam/sign-out');
    assert.equal(init.method, 'POST');
    if (++posts === 1) {
      return Response.json({ view: unconfirmed, revocation: 'unknown', error: { code: unconfirmed.error } }, { status: 503 });
    }
    return Response.json({ view: signedOut, logoutUrl: null, revocation: 'ok' });
  });
  t.after(() => panel.close());
  await panel.findButton(panel.render(), '退出').props.onClick();
  assert.equal(posts, 1, 'no background sign-out retry');
  const retry = panel.findButton(panel.render(), '重试退出');
  assert.ok(retry);
  await retry.props.onClick();
  assert.equal(posts, 2);
  assert.equal(panel.findButton(panel.render(), '重试退出'), undefined);
  const text = panel.text(panel.render());
  assert.match(text, /服务器已确认令牌撤销/);
  assert.doesNotMatch(text, /访问令牌|刷新令牌/);
});

test('a cold pending sign-out offers retry and reports an unconfirmed outcome', async (t) => {
  const pending = createView('error', { error: 'IAM_REVOCATION_UNKNOWN' });
  const panel = await mountPanel(async (url) => {
    assert.equal(url, '/api/forge-iam/view');
    return Response.json(pending);
  });
  t.after(() => panel.close());
  const tree = panel.render();
  assert.ok(panel.findButton(tree, '重试退出'));
  assert.match(panel.text(tree), /令牌撤销结果尚未确认/);
  assert.doesNotMatch(panel.text(tree), /已在此设备退出/);
});
