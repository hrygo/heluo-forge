import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountPanel } from './support/client-panel.mjs';

const signedOut = { state: 'signed-out', canSignIn: true };
const ready = { state: 'ready', principal: 'synthetic-person', gatewayCredential: { state: 'unconfigured' } };
const nodes = (node) => node && typeof node === 'object' ? [node, ...(node.children ?? []).flatMap(nodes)] : [];
const markerKey = 'forge-iam.onboarding.v1';
const configured = {
  ...ready,
  principal: 'synthetic-person',
  sessionBinding: 'synthetic-original-login',
  gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gw.corp.example/v1' },
};
const model = { id: 'alpha', name: 'Alpha', streaming: true, enabled: true, isDefault: true };
const available = { state: 'ready', defaultModelId: model.id, models: [model] };
const preferencePath = '/api/forge-iam/models/preference';
const finishPath = `${preferencePath}/finish`;
const attemptIdFor = (id) => `attempt-for-${id}`;
const modelAttempt = (path, init) => path === preferencePath && init?.method === 'POST'
  ? Response.json({ attemptId: attemptIdFor(JSON.parse(init.body).defaultModelId) }) : undefined;

async function mountModelStep(t, initialAccess, { storage, fetch: extraFetch } = {}) {
  const view = { ...configured, modelAccess: initialAccess };
  // 登录即导航：客户端不再请求 sign-in，已登录视图经轮询送达。
  let signedInSeen = false;
  const panel = await mountPanel(async (path, init) => {
    const result = await extraFetch?.(path, init);
    if (result) return result;
    const attempt = modelAttempt(path, init);
    if (attempt) return attempt;
    if (path === '/api/forge-iam/view') return Response.json(signedInSeen ? view : signedOut);
    if (path === '/api/forge-iam/cancel') return Response.json({ view });
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding', storage });
  t.after(() => panel.close());
  const login = async () => {
    const loginButton = panel.findButton(panel.render(), '登录企业账号');
    assert.ok(loginButton, 'missing the onboarding login button');
    await loginButton.props.onClick();
    assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
    signedInSeen = true;
    await panel.tick();
  };
  return {
    panel,
    login,
    button: (name) => panel.findButton(panel.render(), name),
    card: (name) => nodes(panel.render()).find((node) => node.props?.role === 'radio' && panel.text(node).includes(name)),
  };
}

for (const [name, access, instruction] of [
  ['empty', { ...available, models: [] }, /暂无可选/],
  ['stale', { ...available, stale: true }, /刷新模型目录/],
  ['missing preferred ID', { ...available, defaultModelId: 'removed' }, /选择.*首选企业模型/],
  ['non-streaming', { ...available, models: [{ ...model, streaming: false }] }, /暂无可选/],
  ['disabled', { ...available, models: [{ ...model, enabled: false }] }, /选择.*首选企业模型/],
  ['loading', { ...available, state: 'loading' }, /正在同步/],
  ['failed', { ...available, state: 'error', error: 'ENTERPRISE_GATEWAY_UNAVAILABLE' }, /刷新模型目录/],
  ['selection write error', { ...available, selectionError: 'IAM_MODEL_SELECTION_UNWRITTEN' }, /保存首选企业模型/],
]) {
  test(`step 3 offers recovery or an explicit skip for a ${name} catalogue`, async (t) => {
    const { panel, button, login } = await mountModelStep(t, access);
    await login();
    assert.equal(button('开始使用小原 Work'), undefined);
    assert.match(panel.text(panel.render()), instruction);
    assert.equal(button('刷新模型目录').props.disabled, false);
    await button('稍后设置').props.onClick();
    assert.equal(panel.storage.get(markerKey), 'skipped');
  });
}

test('only the first tour completion asks the host to initialize chat, and only marks done after confirmation', async t => {
  const view = { ...configured, modelAccess: available };
  const submissions = [];
  const { panel, button, login } = await mountModelStep(t, available, {
    fetch(path, init) {
      if (path === preferencePath) return Response.json({ view, persistedDefaultModelId: model.id });
      if (path !== finishPath) return;
      submissions.push({ method: init.method, header: init.headers['x-forge-iam-request'], body: JSON.parse(init.body) });
      return Response.json({ view, persistedDefaultModelId: model.id, hostDefaultModel: submissions.length === 1 ? 'failed' : 'aligned' });
    },
  });
  await login();
  assert.equal(submissions.length, 0);
  await button('开始使用小原 Work').props.onClick();
  assert.deepEqual(submissions, [{ method: 'POST', header: '1', body: {
    defaultModelId: 'alpha', expectedBinding: {
      principal: configured.principal, sessionBinding: configured.sessionBinding,
      baseURL: configured.gatewayCredential.baseURL, generation: null,
    },
  } }]);
  assert.equal(panel.storage.get(markerKey), undefined);
  assert.match(panel.text(panel.render()), /手动选择/);
  assert.ok(button('稍后设置'));
  await button('开始使用小原 Work').props.onClick();
  assert.equal(panel.storage.get(markerKey), 'done');
});

test('signing in after onboarding only verifies the preference without reinitializing chat', async t => {
  const requests = [];
  const { panel, button, login } = await mountModelStep(t, available, {
    storage: { [markerKey]: 'done' },
    fetch(path, init) {
      if (!path.startsWith(preferencePath)) return;
      requests.push([path, init?.method ?? 'GET']);
      return Response.json({ view: { ...configured, modelAccess: available }, persistedDefaultModelId: model.id });
    },
  });
  await login();
  await button('开始使用小原 Work').props.onClick();
  assert.deepEqual(requests, [[preferencePath, 'GET']]);
  assert.equal(panel.render(), null);
});

test('a fresh tour resumes step 3 after saving a credential when the preferred model is still missing', async (t) => {
  let access = { state: 'loading', models: [] };
  const { panel } = await mountModelStep(t, access, {
    fetch: (path) => path === '/api/forge-iam/view' && Response.json({ ...configured, modelAccess: access }),
  });
  assert.equal(panel.render(), null);
  access = { state: 'ready', models: [] };
  await panel.tick();
  assert.match(panel.text(panel.render()), /步骤 3 \/ 3/);
  assert.equal(panel.storage.get(markerKey), undefined);
});

test('an existing usable preference suppresses automatic onboarding even without a browser marker', async (t) => {
  let access = { state: 'loading', models: [] };
  const { panel } = await mountModelStep(t, available, {
    fetch: (path) => path === '/api/forge-iam/view' && Response.json({ ...configured, modelAccess: access }),
  });
  assert.equal(panel.render(), null);
  access = available;
  await panel.tick();
  assert.equal(panel.render(), null);
  assert.equal(panel.storage.get(markerKey), undefined);
});

test('previous completion and explicit skip both suppress automatic model setup', async (t) => {
  for (const marker of ['done', 'skipped']) {
    const { panel } = await mountModelStep(t, { state: 'loading' }, {
      storage: { [markerKey]: marker },
      fetch: (path) => path === '/api/forge-iam/view' && Response.json(configured),
    });
    assert.equal(panel.render(), null);
    assert.equal(panel.storage.get(markerKey), marker);
  }
});

test('step 3 checks a non-persisted preferred model before letting the employee choose again', async (t) => {
  const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
  const initial = { ...available, models: [model, beta] };
  const betaAccess = { ...initial, defaultModelId: beta.id, models: [{ ...model, isDefault: false }, { ...beta, isDefault: true }] };
  let currentView = signedOut;
  let writes = 0;
  let confirmations = 0;
  let ticketChecks = 0;
  const { panel, button, card, login } = await mountModelStep(t, initial, {
    fetch: (path, init) => {
      if (path === '/api/forge-iam/view') {
        return Response.json(currentView);
      }
      if (path === finishPath && init?.method === 'POST') {
        confirmations++;
        assert.equal(JSON.parse(init.body).defaultModelId, beta.id);
        return Response.json({ view: currentView, persistedDefaultModelId: beta.id, hostDefaultModel: 'aligned' });
      }
      if (path === `${preferencePath}/check`) {
        ticketChecks++;
        assert.deepEqual(JSON.parse(init.body), { attemptId: attemptIdFor(beta.id) });
        return Response.json({ state: 'inactive', view: currentView, persistedDefaultModelId: model.id });
      }
      if (path !== '/api/forge-iam/models' || init?.method !== 'PUT') return;
      assert.deepEqual(JSON.parse(init.body), { defaultModelId: beta.id, attemptId: attemptIdFor(beta.id) });
      writes++;
      currentView = { ...configured, modelAccess: betaAccess };
      return Response.json({ persisted: writes === 2, view: currentView });
    },
  });
  await login();
  currentView = { ...configured, modelAccess: initial };
  await panel.tick();
  await card('Beta').props.onClick();
  await panel.tick(); // The host may publish the in-memory result before it is durable.
  assert.equal(button('开始使用小原 Work'), undefined);
  assert.equal(panel.storage.get(markerKey), undefined);
  assert.equal(card('Beta').props.disabled, true);
  await card('Beta').props.onClick();
  assert.equal(writes, 1);
  await button('核对保存结果').props.onClick();
  assert.equal(ticketChecks, 1);
  assert.equal(card('Beta').props.disabled, false);
  assert.equal(button('开始使用小原 Work'), undefined);
  await card('Beta').props.onClick();
  assert.equal(writes, 2);
  const finish = button('开始使用小原 Work');
  assert.ok(finish);
  const previousConfirmations = confirmations;
  currentView = { ...configured, modelAccess: { ...betaAccess, models: [] } };
  await finish.props.onClick();
  assert.equal(confirmations, previousConfirmations + 1);
  assert.equal(panel.storage.get(markerKey), undefined);
  assert.equal(button('开始使用小原 Work'), undefined);
  currentView = { ...configured, modelAccess: betaAccess };
  await panel.tick();
  await button('开始使用小原 Work').props.onClick();
  assert.equal(panel.storage.get(markerKey), 'done');
});

test('a stalled directory refresh can be retried and its late result cannot overwrite the recovery', async (t) => {
  const stalled = Promise.withResolvers();
  let reads = 0;
  const { panel, button, login } = await mountModelStep(t, { state: 'loading', models: [] }, {
    fetch: (path) => {
      if (path !== '/api/forge-iam/models') return;
      reads++;
      return reads === 1 ? stalled.promise : Response.json({ view: { ...configured, modelAccess: available } });
    },
  });
  await login();
  const refreshing = button('刷新模型目录').props.onClick();
  assert.equal(button('刷新模型目录').props.disabled, true);
  assert.equal(button('开始使用小原 Work'), undefined);
  assert.equal(button('稍后设置').props.disabled, false);
  panel.advanceTime(30000);
  await refreshing;
  assert.match(panel.text(panel.render()), /模型目录同步超时/);
  await button('刷新模型目录').props.onClick();
  stalled.resolve(Response.json({ view: { ...configured, modelAccess: { state: 'error', models: [] } } }));
  await new Promise(setImmediate);
  assert.equal(reads, 2);
  assert.ok(button('开始使用小原 Work'));
});

test('the final model check rejects an empty persisted record even while the view is still ready', async (t) => {
  const view = { ...configured, modelAccess: available };
  let hostView = signedOut;
  let preferenceReads = 0;
  const { panel, button, login } = await mountModelStep(t, available, {
    fetch: (path) => {
      if (path === '/api/forge-iam/view') return Response.json(hostView);
      if (path === finishPath) {
        preferenceReads++;
        return Response.json({ view, persistedDefaultModelId: null });
      }
    },
  });
  await login();
  hostView = view;
  await panel.tick();
  await button('开始使用小原 Work').props.onClick();
  assert.equal(panel.storage.get(markerKey), undefined);
  assert.equal(preferenceReads, 1);
});

for (const failure of ['request timeout', 'response body timeout', 'connection failure']) {
  test(`model selection ${failure} requires durable readback without resending the write`, async (t) => {
    const stalled = Promise.withResolvers();
    const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
    const access = { ...available, models: [model, beta] };
    const gatewayCredential = { ...configured.gatewayCredential, generation: 'credential-1' };
    const firstView = { ...configured, gatewayCredential, modelAccess: access };
    const selectedView = { ...firstView, modelAccess: { ...access, defaultModelId: beta.id } };
    let hostView = null;
    let checkedView = firstView;
    let persistedDefaultModelId = model.id;
    let checkedState = 'applied';
    const writes = [];
    let signal;
    const { panel, button, card, login } = await mountModelStep(t, access, {
      fetch: (path, init) => {
        if (path === '/api/forge-iam/view') return Response.json(hostView ?? signedOut);
        if (path === finishPath && init?.method === 'POST') return Response.json({ view: hostView, persistedDefaultModelId, hostDefaultModel: 'aligned' });
        if (path === `${preferencePath}/check`) {
          assert.equal(init?.method, 'POST');
          assert.equal(init?.headers['x-forge-iam-request'], '1');
          assert.deepEqual(JSON.parse(init.body), { attemptId: attemptIdFor(beta.id) });
          return Response.json({ state: checkedState, view: checkedView, persistedDefaultModelId });
        }
        if (path !== '/api/forge-iam/models') return;
        if (init?.method !== 'PUT') return Response.json({ view: checkedView });
        writes.push(JSON.parse(init.body).defaultModelId);
        signal = init.signal;
        return failure === 'response body timeout' ? { ok: true, status: 200, json: () => stalled.promise } : stalled.promise;
      },
    });
    // 已登录视图经轮询送达：向导先在未登录视图上开出登录步，登录后进入模型步。
    await login();
    hostView = firstView;
    await panel.tick();
    const selecting = card('Beta').props.onClick();
    assert.equal(button('开始使用小原 Work').props.disabled, true);
    await new Promise(setImmediate);
    if (failure === 'connection failure') stalled.reject(new TypeError('connection closed'));
    else {
      panel.advanceTime(29_999);
      assert.equal(card('Beta').props.disabled, true);
      panel.advanceTime(1);
    }
    await new Promise(setImmediate);
    assert.equal(card('Beta').props.disabled, true);
    assert.equal(signal?.aborted, failure !== 'connection failure');
    assert.equal(button('开始使用小原 Work'), undefined);
    assert.equal(button('核对保存结果').props.disabled, false);
    assert.match(panel.text(panel.render()), /保存.*未确认/);
    assert.equal(panel.storage.get(markerKey), undefined);
    await selecting;

    for (const [view, storedId, state = 'applied'] of [
      [firstView, model.id],
      [selectedView, model.id],
      [{ ...selectedView, principal: 'other-person' }, beta.id, 'inactive'],
      [{ ...selectedView, gatewayCredential: { ...gatewayCredential, generation: 'credential-2' } }, beta.id],
      [{ ...selectedView, modelAccess: { ...selectedView.modelAccess, selectionError: 'IAM_MODEL_SELECTION_UNWRITTEN' } }, beta.id],
    ]) {
      checkedView = view;
      persistedDefaultModelId = storedId;
      checkedState = state;
      await button('核对保存结果').props.onClick();
      await card('Alpha').props.onClick();
      await card('Beta').props.onClick();
      assert.deepEqual(writes, ['beta']);
      assert.equal(button('开始使用小原 Work'), undefined);
    }

    // A confirmed write may still be ahead of the catalogue projection.
    checkedView = { ...selectedView, modelAccess: { ...selectedView.modelAccess, state: 'loading' } };
    persistedDefaultModelId = beta.id;
    await button('核对保存结果').props.onClick();
    assert.match(panel.text(panel.render()), /已核对保存记录/);
    assert.equal(button('开始使用小原 Work'), undefined);
    hostView = checkedView = selectedView;
    await button('刷新模型目录').props.onClick();
    assert.equal(button('开始使用小原 Work'), undefined);
    if (failure === 'connection failure') checkedState = 'inactive';
    await button('核对保存结果').props.onClick();
    if (failure !== 'connection failure') {
      const lateReceipt = { persisted: false, view: firstView };
      stalled.resolve(failure === 'request timeout' ? Response.json(lateReceipt) : lateReceipt);
    }
    await new Promise(setImmediate);
    assert.equal(card('Beta').props['aria-checked'], true);
    await button('开始使用小原 Work').props.onClick();
    assert.equal(panel.storage.get(markerKey), 'done');
    assert.deepEqual(writes, ['beta']);
  });
}

for (const terminalState of ['not-applied', 'inactive']) test(`a terminal ${terminalState} attempt can be retried with a new ticket`, async (t) => {
  const droppedPut = Promise.withResolvers();
  const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
  const access = { ...available, models: [model, beta] };
  const view = { ...configured, modelAccess: access };
  const writes = [];
  const issued = [];
  let result = { state: 'pending' };
  const { panel, button, card, login } = await mountModelStep(t, access, {
    fetch: (path, init) => {
      if (path === preferencePath && init?.method === 'POST') {
        assert.equal(init.headers['x-forge-iam-request'], '1');
        const { defaultModelId } = JSON.parse(init.body);
        const attemptId = `attempt-${issued.length + 1}`;
        issued.push({ defaultModelId, attemptId });
        return Response.json({ attemptId });
      }
      if (path === `${preferencePath}/check`) {
        assert.deepEqual(JSON.parse(init.body), { attemptId: issued[0].attemptId });
        return Response.json(result);
      }
      if (path !== '/api/forge-iam/models' || init?.method !== 'PUT') return;
      writes.push(JSON.parse(init.body));
      return writes.length === 1 ? droppedPut.promise : Response.json({ persisted: true, view: {
        ...view, modelAccess: { ...access, defaultModelId: beta.id },
      } });
    },
  });
  await login();
  const selection = card('Beta').props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(issued, [{ defaultModelId: beta.id, attemptId: 'attempt-1' }]);
  assert.deepEqual(writes, issued);
  panel.advanceTime(30_000);
  await selection;
  await button('核对保存结果').props.onClick();
  assert.equal(card('Beta').props.disabled, true);
  assert.equal(writes.length, 1);
  result = terminalState === 'inactive'
    ? { state: terminalState, view, persistedDefaultModelId: model.id } : { state: terminalState, view };
  await button('核对保存结果').props.onClick();
  assert.equal(card('Beta').props.disabled, false);
  if (terminalState === 'inactive') assert.match(panel.text(panel.render()), /此次保存尝试已结束，可以重新选择/);
  await card('Beta').props.onClick();
  assert.deepEqual(writes, [issued[0], { defaultModelId: beta.id, attemptId: 'attempt-2' }]);
  assert.equal(card('Beta').props['aria-checked'], true);
});

test('a saved model removed from a fresh catalogue can be replaced after a timed-out write', async (t) => {
  const putStarted = Promise.withResolvers();
  const delayedPut = Promise.withResolvers();
  const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
  const initial = { ...available, models: [model, beta] };
  const withdrawn = { ...configured, modelAccess: { ...available, defaultModelId: beta.id } };
  const writes = [];
  const { panel, button, card, login } = await mountModelStep(t, initial, {
    fetch: (path, init) => {
      if (path === `${preferencePath}/check`) {
        return Response.json({ state: 'applied', persistedDefaultModelId: beta.id, view: withdrawn });
      }
      if (path === '/api/forge-iam/models' && init?.method === 'PUT') {
        const { defaultModelId } = JSON.parse(init.body);
        writes.push(defaultModelId);
        if (defaultModelId === beta.id) {
          putStarted.resolve();
          return delayedPut.promise;
        }
        return Response.json({ persisted: true, view: { ...configured, modelAccess: available } });
      }
    },
  });
  t.after(() => delayedPut.resolve(Response.json({ persisted: true, view: withdrawn })));
  await login();
  const selecting = card('Beta').props.onClick();
  await putStarted.promise;
  panel.advanceTime(30_000);
  await selecting;
  await button('核对保存结果').props.onClick();
  assert.equal(card('Alpha').props.disabled, false);
  assert.equal(button('核对保存结果'), undefined);
  assert.equal(button('开始使用小原 Work'), undefined);
  assert.equal(panel.storage.get(markerKey), undefined);
  await card('Alpha').props.onClick();
  assert.deepEqual(writes, [beta.id, model.id]);
  assert.ok(button('开始使用小原 Work'));
});

for (const changed of ['principal', 'baseURL', 'generation', 'sessionBinding']) test(`Host rejects a selection from the older ${changed} before issuing a ticket`, async (t) => {
  const refreshedView = Promise.withResolvers();
  const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
  const access = { ...available, models: [model, beta] };
  const originalBinding = {
    principal: configured.principal, baseURL: configured.gatewayCredential.baseURL, generation: null,
    sessionBinding: configured.sessionBinding,
  };
  const newBinding = { ...originalBinding, [changed]: {
    principal: 'person-bob', baseURL: 'https://next.corp.example/v1', generation: 'credential-new',
    sessionBinding: 'synthetic-next-login',
  }[changed] };
  let hostView = signedOut;
  let loginSeen = false;
  // 登录后、刷新视图到达前，轮询先送出旧绑定的已登录视图。
  const startView = { ...configured, modelAccess: access };
  const issues = [];
  const writes = [];
  const { panel, button, card, login } = await mountModelStep(t, access, {
    fetch: (path, init) => {
      if (path === '/api/forge-iam/view') {
        if (hostView !== signedOut) return refreshedView.promise;
        return Response.json(loginSeen ? startView : signedOut);
      }
      if (path === preferencePath && init?.method === 'POST') {
        const request = JSON.parse(init.body);
        issues.push(request);
        if (request.expectedBinding && Object.keys(newBinding).some((key) => request.expectedBinding[key] !== newBinding[key])) {
          return Response.json({ error: { code: 'IAM_MODEL_CONTEXT_CHANGED' } }, { status: 409 });
        }
        return Response.json({ attemptId: attemptIdFor(beta.id) });
      }
      if (path === '/api/forge-iam/models' && init?.method === 'PUT') {
        writes.push(JSON.parse(init.body));
        return Response.json({ persisted: true, view: { ...hostView, modelAccess: { ...access, defaultModelId: beta.id } } });
      }
    },
  });
  await login();
  loginSeen = true;
  await panel.tick();
  hostView = {
    ...configured, principal: newBinding.principal, sessionBinding: newBinding.sessionBinding, modelAccess: access,
    gatewayCredential: { ...configured.gatewayCredential, baseURL: newBinding.baseURL, generation: newBinding.generation },
  };
  t.after(() => refreshedView.resolve(Response.json(hostView)));
  await card('Beta').props.onClick();
  assert.deepEqual(writes, []);
  assert.deepEqual(issues, [{ defaultModelId: beta.id, expectedBinding: originalBinding }]);
  assert.match(panel.text(panel.render()), /账号或凭证已变化/);
  assert.equal(button('核对保存结果'), undefined);
  refreshedView.resolve(Response.json(hostView));
  await new Promise(setImmediate);
  await card('Beta').props.onClick();
  assert.deepEqual(issues.at(-1), { defaultModelId: beta.id, expectedBinding: newBinding });
  assert.deepEqual(writes, [{ defaultModelId: beta.id, attemptId: attemptIdFor(beta.id) }]);
  assert.equal(card('Beta').props['aria-checked'], true);
});

test('a stalled attempt issuance never sends a delayed model write', async (t) => {
  const issuance = Promise.withResolvers();
  const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
  const access = { ...available, models: [model, beta] };
  let writes = 0;
  let signal;
  const { panel, button, card, login } = await mountModelStep(t, access, {
    fetch: (path, init) => {
      if (path === preferencePath && init?.method === 'POST') {
        signal = init.signal;
        return issuance.promise;
      }
      if (path !== '/api/forge-iam/models' || init?.method !== 'PUT') return;
      writes++;
      return Response.json({ persisted: true, view: { ...configured, modelAccess: access } });
    },
  });
  await login();
  const selecting = card('Beta').props.onClick();
  await new Promise(setImmediate);
  panel.advanceTime(30_000);
  await selecting;
  assert.equal(signal?.aborted, true);
  assert.equal(card('Beta').props.disabled, false);
  assert.equal(button('核对保存结果'), undefined);
  issuance.resolve(Response.json({ attemptId: 'late-ticket' }));
  await new Promise(setImmediate);
  assert.equal(writes, 0);
});

test('a selection interrupted by temporary session loss still offers a check on the same binding', async (t) => {
  const put = Promise.withResolvers();
  const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
  const access = { ...available, models: [model, beta] };
  const attached = { ...configured, modelAccess: access };
  let view = signedOut;
  const { panel, button, card, login } = await mountModelStep(t, access, {
    fetch: (path, init) => {
      if (path === '/api/forge-iam/view') return Response.json(view);
      if (path === '/api/forge-iam/models' && init?.method === 'PUT') return put.promise;
    },
  });
  await login();
  view = attached;
  await panel.tick();
  const selecting = card('Beta').props.onClick();
  await new Promise(setImmediate);
  view = { ...attached, state: 'expired' };
  await panel.tick();
  view = attached;
  await panel.tick();
  put.resolve(Response.json({ persisted: true, view: { ...attached, modelAccess: { ...access, defaultModelId: beta.id } } }));
  await selecting;
  assert.equal(card('Beta').props.disabled, true);
  assert.ok(button('核对保存结果'));
  assert.equal(button('开始使用小原 Work'), undefined);
});

test('step 3 returns to sign-in when the shared session signs out', async (t) => {
  let view = { ...configured, modelAccess: { ...available, defaultModelId: null } };
  const panel = await mountPanel(async (path) => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(view);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  assert.match(panel.text(panel.render()), /步骤 3 \/ 3/);

  view = { ...signedOut, gatewayCredential: ready.gatewayCredential };
  await panel.tick();
  assert.match(panel.text(panel.render()), /步骤 1 \/ 3/);
  assert.ok(panel.findButton(panel.render(), '登录企业账号'));
  assert.equal(panel.findButton(panel.render(), '完成'), undefined);
  assert.equal(panel.storage.get(markerKey), undefined);

  view = ready;
  await panel.tick();
  assert.match(panel.text(panel.render()), /步骤 2 \/ 3/);
  assert.ok(panel.findButton(panel.render(), '保存并继续'));
});

test('step 3 reopens credential setup after temporary uncertainty resolves to a removed credential', async (t) => {
  let view = { ...configured, modelAccess: { ...available, defaultModelId: null } };
  const panel = await mountPanel(async (path) => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(view);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  assert.match(panel.text(panel.render()), /步骤 3 \/ 3/);

  view = { ...view, gatewayCredential: { state: 'unknown' } };
  await panel.tick();
  assert.match(panel.text(panel.render()), /步骤 3 \/ 3/);

  view = { ...view, gatewayCredential: ready.gatewayCredential };
  await panel.tick();
  assert.match(panel.text(panel.render()), /步骤 2 \/ 3/);
  assert.equal(panel.findButton(panel.render(), '保存并继续').props.disabled, false);
  assert.equal(panel.storage.get(markerKey), undefined);
});

test('an account switch waits for gateway status and skips credential setup when already configured', async (t) => {
  const first = { ...configured, modelAccess: { ...available, defaultModelId: null } };
  const other = { ...first, principal: 'other-person', sessionBinding: 'other-login' };
  let view = first;
  const panel = await mountPanel(async (path) => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(view);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  assert.match(panel.text(panel.render()), /步骤 3 \/ 3/);

  view = { ...other, gatewayCredential: null };
  await panel.tick();
  assert.match(panel.text(panel.render()), /other-person/);
  assert.equal(panel.findButton(panel.render(), '保存并继续').props.disabled, true);

  view = other;
  await panel.tick();
  assert.match(panel.text(panel.render()), /步骤 3 \/ 3/);
  assert.equal(panel.findButton(panel.render(), '保存并继续'), undefined);
  assert.equal(panel.storage.get(markerKey), undefined);
});

test('switching accounts at step 3 lets the new account configure credentials while the old selection settles', async (t) => {
  const writeStarted = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
  const access = { ...available, models: [model, beta] };
  let view = signedOut;
  const { panel, button, card, login } = await mountModelStep(t, access, {
    fetch: (path, init) => {
      if (path === '/api/forge-iam/view') return Response.json(view);
      if (path === '/api/forge-iam/models' && init?.method === 'PUT') {
        writeStarted.resolve();
        return pending.promise;
      }
    },
  });
  t.after(() => pending.resolve(Response.json({ persisted: false, view: configured })));
  await login();
  view = { ...configured, modelAccess: access };
  await panel.tick();
  const selecting = card('Beta').props.onClick();
  await writeStarted.promise;

  view = { ...ready, principal: 'other-person', sessionBinding: 'other-login' };
  await panel.tick();
  assert.match(panel.text(panel.render()), /步骤 2 \/ 3/);
  assert.equal(button('保存并继续').props.disabled, false);
  assert.equal(button('完成'), undefined);

  pending.resolve(Response.json({ persisted: true, view: { ...configured, modelAccess: { ...access, defaultModelId: beta.id } } }));
  await selecting;
  assert.match(panel.text(panel.render()), /步骤 2 \/ 3/);
  assert.equal(panel.storage.get(markerKey), undefined);
});

test('an older selection receipt cannot restore model readiness after a newer view for the same account', async (t) => {
  const pending = Promise.withResolvers();
  const putStarted = Promise.withResolvers();
  const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
  const initial = { ...available, models: [model, beta] };
  let currentView = signedOut;
  const { panel, button, card, login } = await mountModelStep(t, initial, {
    fetch: (path, init) => {
      if (path === '/api/forge-iam/view') return Response.json(currentView);
      if (path === '/api/forge-iam/models' && init?.method === 'PUT') {
        putStarted.resolve(JSON.parse(init.body));
        return pending.promise;
      }
    },
  });
  await login();
  currentView = { ...configured, modelAccess: initial };
  await panel.tick();
  const originalFinish = button('开始使用小原 Work');
  const selecting = card('Beta').props.onClick();
  assert.equal(button('开始使用小原 Work').props.disabled, true);
  await originalFinish.props.onClick();
  assert.equal(panel.storage.get(markerKey), undefined);
  assert.deepEqual(await putStarted.promise, { defaultModelId: beta.id, attemptId: attemptIdFor(beta.id) });
  currentView = { ...configured, modelAccess: { ...available, models: [] } };
  await panel.tick();
  pending.resolve(Response.json({ persisted: true, view: {
    ...configured, modelAccess: { ...initial, defaultModelId: beta.id },
  } }));
  await selecting;
  assert.equal(button('开始使用小原 Work'), undefined);
  assert.match(panel.text(panel.render()), /暂无可选/);
  assert.equal(panel.storage.get(markerKey), undefined);
});

for (const change of ['account', 'gateway credential']) {
  test(`a pending selection remains scoped across a confirmed ${change} change`, async (t) => {
    const stalled = Promise.withResolvers();
    const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
    const gamma = { id: 'gamma', name: 'Gamma', streaming: true, enabled: true };
    const first = { ...configured, gatewayCredential: { ...configured.gatewayCredential, generation: 'first' },
      modelAccess: { ...available, models: [model, beta] } };
    const next = { ...first,
      principal: change === 'account' ? 'other-person' : first.principal,
      gatewayCredential: { ...first.gatewayCredential, generation: 'second' },
      modelAccess: { ...available, models: [model, gamma] } };
    let view = signedOut;
    const writes = [];
    const { panel, button, card, login } = await mountModelStep(t, first.modelAccess, {
      fetch: (path, init) => {
        if (path === '/api/forge-iam/view') return Response.json(view);
        if (path !== '/api/forge-iam/models' || init?.method !== 'PUT') return;
        const id = JSON.parse(init.body).defaultModelId;
        writes.push(id);
        if (writes.length === 1) return stalled.promise;
        return Response.json({ persisted: true, view: { ...next, modelAccess: { ...next.modelAccess, defaultModelId: id } } });
      },
    });
    await login();
    view = first;
    await panel.tick();
    const selecting = card('Beta').props.onClick();
    view = { ...first, state: 'expired', gatewayCredential: { state: 'unknown' } };
    await panel.tick();
    view = first;
    await panel.tick();
    assert.equal(card('Beta').props.disabled, true);
    view = next;
    await panel.tick();
    assert.equal(card('Gamma').props.disabled, false);
    await card('Gamma').props.onClick();
    assert.deepEqual(writes, ['beta', 'gamma']);
    stalled.resolve(Response.json({ persisted: false, view: first }));
    await selecting;
    assert.equal(card('Gamma').props['aria-checked'], true);

    view = first;
    await panel.tick();
    assert.equal(card('Beta').props.disabled, true);
    await card('Beta').props.onClick();
    assert.deepEqual(writes, ['beta', 'gamma']);
    assert.ok(button('核对保存结果'));
    assert.equal(button('开始使用小原 Work'), undefined);
  });
}

test('the banner allows an explicitly skipped, unfinished model step to be reopened', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  const view = { ...configured, modelAccess: { ...available, models: [] } };
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/cancel') return Response.json({ view });
    throw new Error(`unexpected request: ${path}`);
  });
  t.after(() => page.close());
  const tour = 'forge-iam-onboarding';
  const banner = 'forge-iam-banner';
  const button = (id, label) => nodes(page.render(id)).find((node) => node.type === 'button' && node.children.includes(label));
  page.mount(tour);
  page.mount(banner);
  await page.settled();
  await button(tour, '稍后设置').props.onClick();
  assert.equal(page.storage.get(markerKey), 'skipped');
  assert.equal(page.render(tour), null);
  await page.tick();
  button(banner, '继续配置').props.onClick();
  assert.ok(button(tour, '刷新模型目录'));
  assert.equal(page.storage.get(markerKey), 'skipped');
});

test('the first screen identifies the next activation step and withdraws the banner once ready', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  let view = signedOut;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/cancel') return Response.json({ view });
    throw new Error(`unexpected request: ${path}`);
  });
  t.after(() => page.close());
  const tour = 'forge-iam-onboarding';
  const banner = 'forge-iam-banner';
  const launcher = 'forge-iam-launcher';
  const text = (node) => typeof node === 'string' ? node : node?.type === 'style' ? '' : (node?.children ?? []).map(text).join('');
  const bannerButtons = () => nodes(page.render(banner)).filter((node) => node.type === 'button');
  const tourButton = (label) => nodes(page.render(tour)).find((node) => node.type === 'button' && text(node) === label);
  page.storage.set(markerKey, 'skipped');
  page.mount(tour);
  page.mount(banner);
  page.mount(launcher, { wide: true });
  await page.settled();
  // Step 1 is mandatory even with a legacy skipped marker.
  assert.match(text(page.render(tour)), /步骤 1 \/ 3/);
  assert.equal(tourButton('跳过'), undefined);
  assert.equal(text(page.render(banner)), '尚未登录企业账号登录');
  assert.deepEqual(bannerButtons().map(text), ['登录']);
  assert.match(text(page.render(launcher)), /企业账号未登录/);

  view = ready;
  await page.tick();
  assert.equal(text(page.render(banner)), '尚未保存个人访问凭证。继续配置');
  assert.match(text(page.render(launcher)), /已登录 · 凭证待配置/);
  assert.deepEqual(bannerButtons().map(text), ['继续配置']);
  assert.match(text(page.render(tour)), /步骤 2 \/ 3/);
  assert.ok(tourButton('保存并继续'));
  assert.equal(tourButton('稍后配置'), undefined);

  view = { ...configured, modelAccess: { ...available, defaultModelId: null } };
  await page.tick();
  assert.equal(text(page.render(banner)), '请选择首选企业模型。继续配置');
  assert.match(text(page.render(launcher)), /已登录 · 模型待配置/);
  assert.deepEqual(bannerButtons().map(text), ['继续配置']);
  await bannerButtons()[0].props.onClick();
  assert.match(text(page.render(tour)), /步骤 3 \/ 3/);
  assert.ok(tourButton('刷新模型目录'));
  await tourButton('稍后设置').props.onClick();

  view = { ...configured, modelAccess: available };
  await page.tick();
  assert.equal(page.render(banner), null);
  assert.match(text(page.render(launcher)), /AI 服务已就绪/);
});

test('a legacy done marker permits manual model setup once a completed directory reports no preferred model', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  let view = { ...configured, modelAccess: { state: 'loading', models: [] } };
  const page = await mountPage(async (path) => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(view);
  });
  t.after(() => page.close());
  const tour = 'forge-iam-onboarding';
  const banner = 'forge-iam-banner';
  page.storage.set(markerKey, 'done');
  page.mount(tour);
  page.mount(banner);
  await page.settled();
  assert.equal(page.render(tour), null);
  assert.equal(page.render(banner), null);
  view = { ...configured, modelAccess: { state: 'ready', models: [] } };
  await page.tick();
  assert.equal(page.render(tour), null);
  const reopen = nodes(page.render(banner)).find((node) => node.type === 'button' && node.children.includes('继续配置'));
  assert.ok(reopen);
  reopen.props.onClick();
  assert.ok(nodes(page.render(tour)).some((node) => node.children.includes('步骤 3 / 3')));
  assert.equal(page.storage.get(markerKey), 'done');
});

for (const outcome of ['saved after an older poll', 'timed out', 'still in flight']) {
  test(`the banner can reopen a pending change from an already usable model (${outcome})`, async (t) => {
    const { mountPage } = await import('./support/client-page.mjs');
    const put = Promise.withResolvers();
    const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
    const initial = { ...configured, modelAccess: { ...available, models: [model, beta] } };
    let view = signedOut;
    let writes = 0;
    const page = await mountPage(async (path, init) => {
      if (path === '/api/forge-iam/view') return Response.json(view);
      if (path === '/api/forge-iam/cancel') return Response.json({ view: initial });
      const attempt = modelAttempt(path, init);
      if (attempt) return attempt;
      if (path === '/api/forge-iam/models' && init?.method === 'PUT') {
        writes++;
        return put.promise;
      }
      throw new Error(`unexpected request: ${path}`);
    });
    t.after(() => page.close());
    const tour = 'forge-iam-onboarding';
    const banner = 'forge-iam-banner';
    const launcher = 'forge-iam-launcher';
    const button = (id, label) => nodes(page.render(id)).find((node) => node.type === 'button' && node.children.includes(label));
    page.mount(tour);
    page.mount(banner);
    page.mount(launcher, { wide: true });
    await page.settled();
    // 登录即导航：已登录视图经轮询送达，客户端不再请求 sign-in。
    await button(tour, '登录企业账号').props.onClick();
    assert.deepEqual(page.locations, ['/__heluo_desktop_iam__/sign-in']);
    view = initial;
    await page.tick();
    const betaCard = nodes(page.render(tour)).find((node) => node.props?.role === 'radio' && nodes(node).some((child) => child.children.includes(beta.name)));
    const selecting = betaCard.props.onClick();
    await page.settled();
    await page.tick();
    const receipt = () => Response.json({ persisted: true, view: {
      ...initial, modelAccess: { ...initial.modelAccess, defaultModelId: beta.id },
    } });
    if (outcome === 'timed out') page.advanceTime(30_000);
    if (outcome === 'saved after an older poll') put.resolve(receipt());
    if (outcome !== 'still in flight') await selecting;
    assert.ok(button(tour, '核对保存结果'));
    assert.equal(button(tour, '开始使用小原 Work'), undefined);
    assert.ok(nodes(page.render(launcher)).some((node) => node.children.includes('已登录 · 模型待核对')));
    await button(tour, '稍后设置').props.onClick();
    assert.equal(page.render(tour), null);
    await button(banner, '继续配置').props.onClick();
    assert.ok(button(tour, '核对保存结果'));
    assert.equal(page.storage.get(markerKey), 'skipped');
    if (outcome === 'still in flight') {
      put.resolve(receipt());
      await selecting;
      assert.ok(button(tour, '核对保存结果'));
    }
    assert.equal(writes, 1);
  });
}

test('clipboard completion from an older request cannot replace the latest prompt feedback', async (t) => {
  const oldCopy = Promise.withResolvers();
  let requests = 0;
  let signedInSeen = false;
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(signedInSeen ? { ...configured, modelAccess: available } : signedOut);
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding', navigator: { clipboard: { writeText() {
    requests++;
    return requests === 1 ? oldCopy.promise : Promise.resolve();
  } } } });
  t.after(() => panel.close());
  // 登录即导航：已登录视图经轮询送达，客户端不再请求 sign-in。
  await panel.findButton(panel.render(), '登录企业账号').props.onClick();
  assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
  signedInSeen = true;
  await panel.tick();
  const prompt = (text) => nodes(panel.render()).find((node) => node.type === 'button' && panel.text(node).includes(text));
  const copying = prompt('改成一则简短的工作通知').props.onClick();
  await prompt('提取待办、负责人和期限').props.onClick();
  oldCopy.reject(new Error('clipboard denied'));
  await copying;
  assert.match(panel.text(prompt('提取待办、负责人和期限')), /已复制/);
  assert.doesNotMatch(panel.text(panel.render()), /复制失败/);
});

async function onboarding(t, { save, loginView = ready } = {}) {
  const writes = [];
  let view = signedOut;
  const panel = await mountPanel(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/credential') {
      writes.push(JSON.parse(init.body));
      if (save) return save();
      return Response.json({ view: { ...ready, gatewayCredential: { state: 'configured' } } });
    }
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  const button = (name) => {
    const result = panel.findButton(panel.render(), name);
    assert.ok(result, `missing ${name}`);
    return result;
  };
  assert.match(panel.text(panel.render()), /步骤 1 \/ 3/);
  // 登录即导航：点击后由轮询送达已登录视图，客户端不再请求 sign-in。
  await button('登录企业账号').props.onClick();
  assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
  view = loginView;
  await panel.tick();
  assert.match(panel.text(panel.render()), /启用 AI 服务/);
  assert.match(panel.text(panel.render()), /步骤 2 \/ 3/);
  return { panel, button, writes };
}

test('onboarding displays required credential feedback before any input', async (t) => {
  const { panel, button, writes } = await onboarding(t);
  await button('保存并继续').props.onClick();
  assert.match(panel.text(panel.render()), /请输入个人访问凭证/);
  assert.equal(writes.length, 0);
});

for (const gatewayState of ['unknown', 'owner-mismatch', 'invalid']) {
  test(`mandatory step 2 stays on credential setup without skip for ${gatewayState} state`, async (t) => {
    const { panel, writes } = await onboarding(t, {
      loginView: { ...ready, gatewayCredential: { state: gatewayState } },
    });
    assert.equal(panel.findButton(panel.render(), '稍后配置'), undefined);
    assert.match(panel.text(panel.render()), /步骤 2 \/ 3/);
    assert.equal(writes.length, 0);
  });
}

test('onboarding saves a credential without an optional device label', async (t) => {
  const { panel, button, writes } = await onboarding(t);
  const input = nodes(panel.render()).find((node) => node.props['aria-label'] === '个人访问凭证');
  input.props.onChange({ target: { value: 'uag-00000000000000000000000000000000' } });
  await button('保存并继续').props.onClick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].deviceLabel, '');
  assert.equal(writes[0].expectedPrincipal, ready.principal);
  assert.match(panel.text(panel.render()), /配置企业模型/);
  assert.match(panel.text(panel.render()), /个人访问凭证已保存/);
  assert.doesNotMatch(panel.text(panel.render()), /uag-00000000000000000000000000000000/);
});

test('a pending credential save cannot be repeated and exposes no skip button', async (t) => {
  const pending = Promise.withResolvers();
  const { panel, button, writes } = await onboarding(t, { save: () => pending.promise });
  t.after(() => pending.resolve(Response.json({ view: ready })));
  const input = nodes(panel.render()).find((node) => node.props['aria-label'] === '个人访问凭证');
  input.props.onChange({ target: { value: 'uag-00000000000000000000000000000000' } });
  const originalSave = button('保存并继续');
  assert.equal(panel.findButton(panel.render(), '稍后配置'), undefined);
  const saving = originalSave.props.onClick();
  const duplicate = originalSave.props.onClick();
  assert.equal(writes.length, 1);
  assert.equal(button('正在保存…').props.disabled, true);
  assert.equal(panel.findButton(panel.render(), '稍后配置'), undefined);
  assert.match(panel.text(panel.render()), /启用 AI 服务/);
  pending.resolve(Response.json({ view: { ...ready, gatewayCredential: { state: 'configured' } } }));
  await Promise.all([saving, duplicate]);
  assert.match(panel.text(panel.render()), /配置企业模型/);
  assert.match(panel.text(panel.render()), /步骤 3 \/ 3/);
});

test('onboarding returns from step 2 to step 1 on session loss', async (t) => {
  let polledView = { state: 'signed-out', canSignIn: true };
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(polledView);
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  const button = (name) => panel.findButton(panel.render(), name);
  // 登录即导航：客户端不开窗、不请求 sign-in，等待轮询送达会话结果。
  await button('登录企业账号').props.onClick();
  assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
  assert.doesNotMatch(panel.text(panel.render()), /浏览器未打开|点此继续登录/);

  polledView = ready;
  await panel.tick();
  assert.match(panel.text(panel.render()), /启用 AI 服务/);

  polledView = { state: 'signed-out', canSignIn: true };
  await panel.tick();
  assert.match(panel.text(panel.render()), /登录企业账号/);
  assert.match(panel.text(panel.render()), /步骤 1 \/ 3/);
  assert.match(panel.text(panel.render()), /登录状态已变化，请重新登录企业账号/);
});

test('half-completed state (signed in without gateway credential) auto-resumes at step 2', async (t) => {
  const halfDone = {
    state: 'ready',
    principal: 'person-alice',
    gatewayCredential: { state: 'unconfigured', baseURL: 'https://gw.corp.example/v1', addressAuthoritative: true },
  };
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(halfDone);
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  const tree = panel.render();
  assert.match(panel.text(tree), /你好，我是小原，你的 AI 助手。/u);
  const welcome = nodes(tree).find((node) => node.props.className === 'fiam-onboarding-brand');
  const emblem = welcome.children.find((node) => typeof node.type === 'function');
  const avatar = emblem.type(emblem.props);
  assert.equal(avatar.type, 'img');
  assert.equal(avatar.props['aria-hidden'], 'true');
  const source = new URL('../../../docs/assets/branding/cyber-long/sizes/app-icon-32.png', import.meta.url);
  assert.equal(avatar.props.src, `data:image/png;base64,${readFileSync(source).toString('base64')}`);
  assert.match(panel.text(tree), /步骤 2 \/ 3/);
  assert.match(panel.text(tree), /启用 AI 服务/);
  // Authoritative gateway address renders read-only without an editable URL input (issue #226).
  assert.equal(nodes(tree).find((node) => node.props?.['aria-label'] === '网关地址'), undefined);
  assert.match(panel.text(tree), /由企业配置统一下发，此处不可修改/);
  // Password visibility toggle switches input type between password and text.
  const keyInputBefore = nodes(tree).find((node) => node.props?.['aria-label'] === '个人访问凭证');
  assert.equal(keyInputBefore.props.type, 'password');
  const toggleBtn = nodes(tree).find((node) => node.props?.['aria-label'] === '显示个人访问凭证');
  assert.ok(toggleBtn);
  toggleBtn.props.onClick();
  const keyInputAfter = nodes(panel.render()).find((node) => node.props?.['aria-label'] === '个人访问凭证');
  assert.equal(keyInputAfter.props.type, 'text');
});

for (const observed of [true, false]) test(`a changed enterprise address clears the key ${observed ? 'on observation' : 'after Host rejection'}`, async (t) => {
  const oldAddress = 'https://old-gw.corp.example/v1';
  const newAddress = 'https://new-gw.corp.example/v1';
  let view = { ...configured, gatewayCredential: { state: 'unconfigured', baseURL: oldAddress, addressAuthoritative: true } };
  const attempts = [];
  const accepted = [];
  const panel = await mountPanel(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/credential') {
      const body = JSON.parse(init.body);
      attempts.push(body.baseURL);
      // The actual Host accepts an omitted address as its current authoritative address.
      if (body.baseURL !== undefined && body.baseURL !== view.gatewayCredential.baseURL) {
        return Response.json({ error: { code: 'IAM_GATEWAY_URL_MISMATCH' } }, { status: 400 });
      }
      accepted.push(view.gatewayCredential.baseURL);
      return Response.json({ view: { ...view, gatewayCredential: { ...view.gatewayCredential, state: 'configured' } } });
    }
    if (path === '/api/forge-iam/models') return Response.json({ view });
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  const key = () => nodes(panel.render()).find((node) => node.props?.['aria-label'] === '个人访问凭证');
  const save = () => panel.findButton(panel.render(), '保存并继续').props.onClick();
  assert.equal(nodes(panel.render()).some((node) => node.props?.['aria-label'] === '网关地址'), false);
  key().props.onChange({ target: { value: 'uag-old-binding' } });
  const staleSave = panel.findButton(panel.render(), '保存并继续').props.onClick;
  view = { ...view, gatewayCredential: { ...view.gatewayCredential, baseURL: newAddress } };
  if (observed) {
    await panel.tick();
    assert.equal(key().props.value, '');
  }
  await staleSave();
  assert.deepEqual(attempts, observed ? [] : [oldAddress]);
  assert.deepEqual(accepted, []);
  assert.equal(key().props.value, '');
  assert.match(panel.text(panel.render()), /核对网关地址.*重新录入/);
  if (!observed) await panel.tick();
  assert.match(panel.text(panel.render()), /new-gw\.corp\.example/);
  key().props.onChange({ target: { value: 'uag-new-binding' } });
  await save();
  assert.deepEqual(attempts, observed ? [newAddress] : [oldAddress, newAddress]);
  assert.deepEqual(accepted, [newAddress]);
});

for (const changed of [true, false]) test(`an editable prefill ${changed ? 'change requires a fresh key' : 'accepts the original key when unchanged'}`, async (t) => {
  const oldAddress = 'https://old-gw.corp.example/v1';
  const newAddress = changed ? 'https://new-gw.corp.example/v1' : oldAddress;
  const gateway = { state: 'unconfigured', baseURL: oldAddress, addressAuthoritative: false };
  let view = { ...configured, gatewayCredential: gateway };
  const writes = [];
  const panel = await mountPanel(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/credential') {
      writes.push(JSON.parse(init.body));
      return Response.json({ view: { ...view, gatewayCredential: { ...view.gatewayCredential, state: 'configured' } } });
    }
    if (path === '/api/forge-iam/models') return Response.json({ view });
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  const key = () => nodes(panel.render()).find(node => node.props?.['aria-label'] === '个人访问凭证');
  const save = () => panel.findButton(panel.render(), '保存并继续').props.onClick();
  key().props.onChange({ target: { value: 'uag-original-address' } });
  const beforeAddressChanged = panel.findButton(panel.render(), '保存并继续').props.onClick;
  view = { ...view, gatewayCredential: { ...gateway, baseURL: newAddress } };
  await panel.tick();
  if (changed) {
    assert.equal(key().props.value, '');
    assert.match(panel.text(panel.render()), /核对网关地址.*重新录入/);
    await beforeAddressChanged();
    assert.deepEqual(writes, []);
    key().props.onChange({ target: { value: 'uag-new-address' } });
  }
  await save();
  assert.deepEqual(writes.map(({ key, baseURL }) => ({ key, baseURL })), [
    { key: changed ? 'uag-new-address' : 'uag-original-address', baseURL: newAddress },
  ]);
});

test('an address policy change discards the credential and allows a new manual address', async (t) => {
  const oldAddress = 'https://preset.corp.example/v1';
  const manualAddress = 'https://manual.corp.example/v1';
  const enterpriseGateway = { state: 'unconfigured', baseURL: oldAddress, addressAuthoritative: true };
  let view = { ...configured, gatewayCredential: enterpriseGateway };
  const writes = [];
  const panel = await mountPanel(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/credential') {
      const body = JSON.parse(init.body);
      writes.push(body);
      return Response.json({ view: { ...view, gatewayCredential: { state: 'configured', baseURL: body.baseURL } } });
    }
    if (path === '/api/forge-iam/models') return Response.json({ view });
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  const input = (label) => nodes(panel.render()).find((node) => node.props?.['aria-label'] === label);
  const key = () => input('个人访问凭证');
  const save = () => panel.findButton(panel.render(), '保存并继续').props.onClick();
  key().props.onChange({ target: { value: 'uag-from-enterprise-address' } });
  view = { ...view, gatewayCredential: { state: 'unknown' } };
  await panel.tick();
  view = { ...view, gatewayCredential: enterpriseGateway };
  await panel.tick();
  assert.equal(key().props.value, 'uag-from-enterprise-address');
  view = { ...view, gatewayCredential: { state: 'unconfigured', addressAuthoritative: false } };
  await panel.tick();
  await save();
  assert.deepEqual(writes, []);
  assert.equal(key().props.value, '');
  assert.equal(input('网关地址').props.value, '');
  key().props.onChange({ target: { value: 'uag-for-manual-address' } });
  input('网关地址').props.onChange({ target: { value: manualAddress } });
  await save();
  assert.deepEqual(writes, [{
    key: 'uag-for-manual-address', expectedPrincipal: view.principal, expectedSessionBinding: view.sessionBinding,
    baseURL: manualAddress, deviceLabel: '',
  }]);
});

test('SignedOutBanner「继续配置」keeps Onboarding focused cleanly at mandatory step 2', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  const halfDone = {
    state: 'ready',
    principal: 'person-bob',
    gatewayCredential: { state: 'unconfigured', baseURL: 'https://gw.corp.example/v1' },
  };
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(halfDone);
    if (path === '/api/forge-iam/cancel') return Response.json({ view: halfDone });
    throw new Error(`unexpected request: ${path}`);
  });
  t.after(() => page.close());
  page.mount('forge-iam-onboarding');
  page.mount('forge-iam-banner');
  await page.settled();

  const text = (node) => typeof node === 'string' ? node : node?.type === 'style' ? '' : (node?.children ?? []).map(text).join('');
  const findBtn = (id, label) => nodes(page.render(id)).find((node) => node.type === 'button' && text(node) === label);

  // Step 2 is mandatory and cannot be skipped.
  assert.equal(findBtn('forge-iam-onboarding', '稍后配置'), undefined);
  const resumeBtn = findBtn('forge-iam-banner', '继续配置');
  assert.ok(resumeBtn, 'SignedOutBanner should expose 继续配置 recall button');
  resumeBtn.props.onClick();
  const reopened = page.render('forge-iam-onboarding');
  assert.ok(reopened, 'Onboarding should remain open at step 2');
  assert.match(text(reopened), /步骤 2 \/ 3/);
  assert.match(text(reopened), /启用 AI 服务/);
  assert.equal(findBtn('forge-iam-onboarding', '保存并继续').props.disabled, false);
});

test('a credential that must be replaced auto-opens mandatory step 2 with console link and banner (issue #910)', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  const consoleUrl = 'https://uag.corp.example/console';
  const replaced = { ...configured, gatewayConsoleUrl: consoleUrl, modelAccess: available };
  let view = {
    ...configured,
    gatewayConsoleUrl: consoleUrl,
    gatewayCredential: {
      state: 'rebind-required', rebindReason: 'issuer-changed', matchesAccount: true,
      baseURL: configured.gatewayCredential.baseURL, addressAuthoritative: true,
    },
  };
  const writes = [];
  const page = await mountPage(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/credential' && init?.method === 'PUT') {
      writes.push(JSON.parse(init.body));
      view = replaced;
      return Response.json({ view });
    }
    if (path === '/api/forge-iam/cancel') return Response.json({ view });
    throw new Error(`unexpected request: ${path}`);
  });
  t.after(() => page.close());
  const tour = 'forge-iam-onboarding';
  const banner = 'forge-iam-banner';
  const text = (node) => typeof node === 'string' ? node : node?.type === 'style' ? '' : (node?.children ?? []).map(text).join('');
  const button = (id, label) => nodes(page.render(id)).find((node) => node.type === 'button' && text(node) === label);
  // Even with a legacy done marker, rebind-required is mandatory and opens step 2 automatically.
  page.storage.set(markerKey, 'done');
  page.mount(tour);
  page.mount(banner);
  await page.settled();

  assert.match(text(page.render(banner)), /个人访问凭证需要重新录入/u);
  assert.doesNotMatch(text(page.render(banner)), /网关已变更/u);
  assert.match(text(page.render(tour)), /步骤 2 \/ 3/);
  assert.equal(button(tour, '稍后配置'), undefined);
  // Why the stored value cannot simply be entered again, and where to get one.
  assert.match(text(page.render(tour)), /签发方已变更/u);
  assert.match(text(page.render(tour)), /重新创建个人访问凭证/u);
  const link = nodes(page.render(tour)).find((node) => node.type === 'a' && text(node) === '前往企业 AI 网关创建凭证 ↗');
  assert.ok(link, 'the console must be reachable from the tour');
  assert.equal(link.props.href, consoleUrl);
  assert.equal(link.props.rel, 'noopener noreferrer');

  // The recreated credential is saved for the configured address, and the tour
  // continues with the preferred model this person already has.
  nodes(page.render(tour)).find((node) => node.props?.['aria-label'] === '个人访问凭证')
    .props.onChange({ target: { value: 'uag-recreated' } });
  await button(tour, '保存并继续').props.onClick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].key, 'uag-recreated');
  assert.equal(writes[0].baseURL, configured.gatewayCredential.baseURL);
  assert.match(text(page.render(tour)), /步骤 3 \/ 3/);
  assert.ok(button(tour, '开始使用小原 Work'));
});

for (const confirmed of [true, false]) {
  test(`a shared credential view before the settings receipt ${confirmed ? 'resumes the tour on unlock' : 'keeps the tour blocked when the result is unknown'}`, async (t) => {
    const { mountPage } = await import('./support/client-page.mjs');
    const pending = Promise.withResolvers();
    const configuredView = { ...configured, modelAccess: available };
    let view = { ...configured, gatewayCredential: { state: 'unconfigured', baseURL: configured.gatewayCredential.baseURL } };
    let reads = 0;
    let writes = 0;
    const page = await mountPage(async (path, init) => {
      if (path === '/api/forge-iam/view') {
        reads++;
        return Response.json(view);
      }
      if (path === '/api/forge-iam/credential' && init?.method === 'PUT') {
        writes++;
        return pending.promise;
      }
      throw new Error(`unexpected synthetic request: ${path}`);
    }, { trackEffectDeps: true });
    t.after(() => page.close());
    const settings = 'forge-iam';
    const tour = 'forge-iam-onboarding';
    const banner = 'forge-iam-banner';
    const launcher = 'forge-iam-launcher';
    const text = (node) => typeof node === 'string' ? node : node?.type === 'style' ? '' : (node?.children ?? []).map(text).join('');
    const button = (id, label) => nodes(page.render(id)).find((node) => node.type === 'button' && text(node) === label);
    page.storage.set(markerKey, 'skipped');
    page.mount(settings);
    page.mount(tour);
    page.mount(banner);
    page.mount(launcher, { wide: true });
    await page.settled();

    const key = nodes(page.render(settings)).find((node) => node.props?.['aria-label'] === '个人访问凭证');
    key.props.onChange({ target: { value: 'synthetic-settings-credential' } });
    const saving = button(settings, '保存凭据').props.onClick();
    assert.equal(writes, 1);
    await button(banner, '继续配置').props.onClick();
    assert.match(text(page.render(tour)), /步骤 2 \/ 3/);

    view = configuredView;
    await page.tick();
    assert.equal(button(tour, '保存并继续').props.disabled, true);
    assert.match(text(page.render(tour)), /步骤 2 \/ 3/);
    assert.match(text(page.render(launcher)), /已登录 · 凭证待确认/);
    assert.match(text(page.render(banner)), /正在确认个人访问凭证保存结果/);
    const readsBeforeReceipt = reads;
    pending.resolve(confirmed ? Response.json({ view }) : new Response(null, { status: 502 }));
    await saving;
    page.render(tour);

    if (confirmed) {
      assert.match(text(page.render(tour)), /步骤 3 \/ 3/);
      assert.equal(button(tour, '保存并继续'), undefined);
      assert.equal(page.render(banner), null);
      assert.match(text(page.render(launcher)), /AI 服务已就绪/);
    } else {
      assert.match(text(page.render(tour)), /保存结果未确认/);
      assert.equal(button(tour, '保存并继续').props.disabled, true);
      assert.match(text(page.render(banner)), /个人访问凭证保存结果未确认/);
      assert.match(text(page.render(launcher)), /已登录 · 凭证待核对/);
      await button(banner, '继续配置').props.onClick();
      assert.match(text(page.render(tour)), /步骤 2 \/ 3/);
      assert.equal(button(tour, '保存并继续').props.disabled, true);
    }
    assert.equal(reads, readsBeforeReceipt, 'the settled write must not require another view fetch');
    assert.equal(writes, 1);
  });
}

test('the banner recalls onboarding at the step the tour already observed', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  const currentAccount = { ...configured, principal: 'person-bob', modelAccess: { state: 'ready', models: [] } };
  let view = signedOut;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    throw new Error(`unexpected request: ${path}`);
  });
  t.after(() => page.close());
  const tour = 'forge-iam-onboarding';
  const banner = 'forge-iam-banner';
  const button = (id, label) => nodes(page.render(id)).find((node) => node.type === 'button' && node.children.includes(label));
  page.mount(tour);
  await page.settled();
  page.mount(banner);
  await page.settled();
  // 登录即导航：已登录视图经轮询送达，客户端不再请求 sign-in。
  await button(tour, '登录企业账号').props.onClick();
  assert.deepEqual(page.locations, ['/__heluo_desktop_iam__/sign-in']);
  view = currentAccount;
  await page.tick();
  // 向导已观察到该账号并停在模型步；横幅按同一视图提供继续配置入口。
  assert.equal(button(tour, '保存并继续'), undefined);
  assert.ok(button(banner, '继续配置'));
  button(banner, '继续配置').props.onClick();
  assert.ok(button(tour, '刷新模型目录'), 'recall must reopen the observed model step');
  assert.equal(button(tour, '保存并继续'), undefined);
  assert.equal(page.storage.get(markerKey), undefined);
});

for (const [observed, sameAccount] of [[true, false], [false, false], [true, true], [false, true]]) test(`${sameAccount ? 'a new login by the same account' : 'an account change'} ${observed ? 'observed by the tour' : 'rejected by Host'} requires a new credential draft`, async (t) => {
  const alice = { ...ready, principal: 'person-alice', sessionBinding: 'login-1', gatewayCredential: { ...ready.gatewayCredential, baseURL: 'https://gw.corp.example/v1' } };
  const nextPrincipal = sameAccount ? alice.principal : 'person-bob';
  let view = alice;
  const writes = [];
  const panel = await mountPanel(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/credential' && init?.method === 'PUT') {
      const { key, expectedPrincipal, expectedSessionBinding } = JSON.parse(init.body);
      writes.push({ principal: view.principal, key, expectedPrincipal, expectedSessionBinding });
      if (expectedPrincipal !== view.principal || expectedSessionBinding !== view.sessionBinding) {
        return Response.json({ error: { code: 'IAM_GATEWAY_CHANGED' } }, { status: 409 });
      }
      return Response.json({ view: { ...view, gatewayCredential: { ...view.gatewayCredential, state: 'configured' } } });
    }
    if (path === '/api/forge-iam/models') return Response.json({ view });
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  const key = () => nodes(panel.render()).find((node) => node.props?.['aria-label'] === '个人访问凭证');
  const save = () => panel.findButton(panel.render(), '保存并继续').props.onClick;
  const staleInput = key().props.onChange;
  staleInput({ target: { value: 'uag-for-alice' } });
  const staleSave = save();
  view = { ...alice, principal: nextPrincipal, sessionBinding: 'login-2' };
  if (observed) await panel.tick();
  await staleSave();
  assert.deepEqual(writes, observed ? [] : [{ principal: nextPrincipal, key: 'uag-for-alice', expectedPrincipal: 'person-alice', expectedSessionBinding: 'login-1' }]);
  assert.equal(key().props.value, '');
  assert.match(panel.text(panel.render()), /核对当前账号并重新录入/);
  if (!observed) await panel.tick();
  staleInput({ target: { value: 'uag-still-for-alice' } });
  assert.equal(key().props.value, '');
  key().props.onChange({ target: { value: 'uag-for-bob' } });
  await save()();
  assert.equal(writes.length, observed ? 1 : 2);
  assert.deepEqual(writes.at(-1), { principal: nextPrincipal, key: 'uag-for-bob', expectedPrincipal: nextPrincipal, expectedSessionBinding: 'login-2' });
});

test('onboarding cannot save a credential without a confirmed account', async (t) => {
  const { panel, button, writes } = await onboarding(t, { loginView: { ...ready, principal: null } });
  const key = nodes(panel.render()).find((node) => node.props?.['aria-label'] === '个人访问凭证');
  assert.equal(key.props.disabled, true);
  assert.equal(button('保存并继续').props.disabled, true);
  key.props.onChange({ target: { value: 'uag-no-account-binding' } });
  await button('保存并继续').props.onClick();
  assert.deepEqual(writes, []);
});

test('step 3 selects default model via PUT /api/forge-iam/models and copies first-win prompts safely', async (t) => {
  const modelPuts = [];
  const copied = [];
  let failClipboard = false;
  const modelsView = {
    state: 'ready',
    principal: 'person-carol',
    sessionBinding: 'synthetic-carol-login',
    gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gw.corp.example/v1' },
    modelAccess: {
      state: 'ready',
      configured: true,
      defaultModelId: 'model-a',
      modelOptions: { 'model-a': { maxTokens: 4096 }, 'model-b': {} },
      models: [
        { id: 'model-a', name: 'Model A', streaming: true, enabled: true, isDefault: true },
        { id: 'model-b', name: 'Model B', streaming: true, enabled: true, isDefault: false },
        { id: 'model-nostream', name: 'No Stream', streaming: false, isDefault: false },
      ],
    },
  };
  let signedInSeen = false;
  const panel = await mountPanel(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(signedInSeen ? modelsView : signedOut);
    const attempt = modelAttempt(path, init);
    if (attempt) return attempt;
    if (path === '/api/forge-iam/models' && init?.method === 'PUT') {
      const body = JSON.parse(init.body);
      modelPuts.push(body);
      return Response.json({
        persisted: true,
        view: {
          ...modelsView,
          modelAccess: {
            ...modelsView.modelAccess,
            defaultModelId: body.defaultModelId,
            models: modelsView.modelAccess.models.map((m) => ({ ...m, isDefault: m.id === body.defaultModelId })),
          },
        },
      });
    }
    throw new Error(`unexpected request: ${path}`);
  }, {
    componentId: 'forge-iam-onboarding',
    navigator: {
      clipboard: {
        writeText: async (text) => {
          if (failClipboard) throw new Error('clipboard denied');
          copied.push(text);
        },
      },
    },
  });
  t.after(() => panel.close());

  // 登录即导航：已登录视图经轮询送达，客户端不再请求 sign-in。
  await panel.findButton(panel.render(), '登录企业账号').props.onClick();
  assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
  signedInSeen = true;
  await panel.tick();
  const tree = panel.render();
  assert.match(panel.text(tree), /步骤 3 \/ 3/);
  assert.match(panel.text(tree), /开始使用小原 Work/);
  assert.match(panel.text(tree), /新对话将使用首选模型，已有的模型选择会保留/);

  // Non-streamable model card is disabled.
  const noStreamBtn = nodes(tree).find((n) => n.type === 'button' && panel.text(n).includes('No Stream'));
  assert.equal(noStreamBtn.props.disabled, true);

  // The request identifies the preferred model and its attempt. The server merges the enabled set.
  const modelBBtn = nodes(tree).find((n) => n.type === 'button' && panel.text(n).includes('Model B'));
  await modelBBtn.props.onClick();
  assert.equal(modelPuts.length, 1);
  assert.deepEqual(modelPuts[0], { defaultModelId: 'model-b', attemptId: attemptIdFor('model-b') });
  const afterSwitch = panel.render();
  const modelBChecked = nodes(afterSwitch).find((n) => n.type === 'button' && panel.text(n).includes('Model B'));
  assert.equal(modelBChecked.props['aria-checked'], true);

  // First-win prompt card copies to clipboard and falls back gracefully on error.
  const promptBtn = nodes(afterSwitch).find((n) => n.type === 'button' && panel.text(n).includes('改成一则简短的工作通知'));
  await promptBtn.props.onClick();
  assert.deepEqual(copied, ['把这句话改成一则简短的工作通知：明天下午三点开项目例会，请带上本周进展。']);
  assert.match(panel.text(panel.render()), /已复制/);

  failClipboard = true;
  const officeBtn = nodes(panel.render()).find((n) => n.type === 'button' && panel.text(n).includes('提取待办、负责人和期限'));
  await officeBtn.props.onClick();
  assert.match(panel.text(panel.render()), /复制失败，请手动选中上方场景文案复制/);
});

test('Enter submits the latest key only from the credential field or dialog, ignoring advanced inputs and Chinese IME', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  const writes = [];
  const halfDone = {
    state: 'ready',
    principal: 'person-dave',
    gatewayCredential: { state: 'unconfigured', baseURL: 'https://gw.corp.example/v1' },
  };
  const page = await mountPage(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(halfDone);
    if (path === '/api/forge-iam/credential') {
      writes.push(JSON.parse(init.body));
      return Response.json({ view: { ...halfDone, gatewayCredential: { state: 'configured', matchesAccount: true } } });
    }
    if (path === '/api/forge-iam/models') return Response.json({ view: { ...halfDone, gatewayCredential: { state: 'configured', matchesAccount: true } } });
    throw new Error(`unexpected request: ${path}`);
  }, { trackEffectDeps: true });
  t.after(() => page.close());
  page.mount('forge-iam-onboarding');
  await page.settled();

  const tree = page.render('forge-iam-onboarding');
  const keyInput = nodes(tree).find((node) => node.props?.['aria-label'] === '个人访问凭证');
  keyInput.props.onChange({ target: { value: 'uag-enter-shortcut-test-key' } });
  page.render('forge-iam-onboarding');

  const field = (isCredential) => ({
    closest(selector) { return selector === 'input' ? this : null; },
    hasAttribute(name) { return name === 'data-fiam-credential-key' && isCredential; },
  });
  // Chinese IME and Enter in an advanced field do not submit the credential.
  page.keyDown({ key: 'Enter', target: field(true), isComposing: true });
  page.keyDown({ key: 'Enter', target: field(true), keyCode: 229 });
  page.keyDown({ key: 'Enter', target: field(false) });
  await page.settled();
  assert.equal(writes.length, 0);

  // Regular Enter submits the latest keyValue (no stale closure).
  page.keyDown({ key: 'Enter', target: field(true), isComposing: false, keyCode: 13 });
  await page.settled();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].key, 'uag-enter-shortcut-test-key');
});

test('reopening Onboarding resets stale baseURL draft to updated host preset', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  const writes = [];
  let currentView = {
    state: 'ready',
    principal: 'person-erin',
    gatewayCredential: { state: 'unconfigured', baseURL: 'https://old-gw.corp.example/v1' },
  };
  const page = await mountPage(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(currentView);
    if (path === '/api/forge-iam/cancel') return Response.json({ view: currentView });
    if (path === '/api/forge-iam/credential') {
      writes.push(JSON.parse(init.body));
      return Response.json({ view: { ...currentView, gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: currentView.gatewayCredential.baseURL } } });
    }
    if (path === '/api/forge-iam/models') return Response.json({ view: currentView });
    throw new Error(`unexpected request: ${path}`);
  });
  t.after(() => page.close());
  page.mount('forge-iam-onboarding');
  page.mount('forge-iam-banner');
  await page.settled();

  const text = (node) => typeof node === 'string' ? node : node?.type === 'style' ? '' : (node?.children ?? []).map(text).join('');
  const findBtn = (id, label) => nodes(page.render(id)).find((node) => node.type === 'button' && text(node) === label);

  // Edit baseURL draft while on mandatory step 2.
  const urlInput = nodes(page.render('forge-iam-onboarding')).find((n) => n.props?.['aria-label'] === '网关地址');
  urlInput.props.onChange({ target: { value: 'https://stale-draft.corp.example/v1' } });

  // Host updates preset URL and user triggers SignedOutBanner recall.
  currentView = {
    ...currentView,
    gatewayCredential: { state: 'unconfigured', baseURL: 'https://new-gw.corp.example/v1' },
  };
  await page.tick();
  findBtn('forge-iam-banner', '继续配置').props.onClick();

  const keyInput = nodes(page.render('forge-iam-onboarding')).find((n) => n.props?.['aria-label'] === '个人访问凭证');
  keyInput.props.onChange({ target: { value: 'uag-fresh-preset-key' } });
  await findBtn('forge-iam-onboarding', '保存并继续').props.onClick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].baseURL, 'https://new-gw.corp.example/v1');
});

test('step 3 does not mark done when models failed/unset and allows selecting first streamable model when no host default exists', async (t) => {
  const modelPuts = [];
  const pendingPut = Promise.withResolvers();
  const noDefaultView = {
    state: 'ready',
    principal: 'person-frank',
    sessionBinding: 'synthetic-frank-login',
    gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gw.corp.example/v1' },
    modelAccess: {
      state: 'ready',
      configured: true,
      models: [
        { id: 'alpha', name: 'Alpha', streaming: true, enabled: true },
        { id: 'beta', name: 'Beta', streaming: true },
      ],
    },
  };
  let view = signedOut;
  const panel = await mountPanel(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/cancel') return Response.json({ view: noDefaultView });
    if (path === finishPath && init?.method === 'POST') return Response.json({ view, persistedDefaultModelId: 'alpha', hostDefaultModel: 'aligned' });
    const attempt = modelAttempt(path, init);
    if (attempt) return attempt;
    if (path === '/api/forge-iam/models' && init?.method === 'PUT') {
      modelPuts.push(JSON.parse(init.body));
      return pendingPut.promise;
    }
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());

  // 登录即导航：已登录视图经轮询送达，客户端不再请求 sign-in。
  await panel.findButton(panel.render(), '登录企业账号').props.onClick();
  assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
  view = noDefaultView;
  await panel.tick();
  const tree = panel.render();
  // Alpha is not pre-checked and the user can leave the tour unfinished.
  assert.ok(panel.findButton(tree, '稍后设置'));
  assert.equal(panel.findButton(tree, '开始使用小原 Work'), undefined);
  const alphaBtn = nodes(tree).find((n) => n.type === 'button' && panel.text(n).includes('Alpha'));
  assert.equal(alphaBtn.props['aria-checked'], false);

  // Clicking Alpha sends the issued attempt and keeps completion unavailable.
  const selecting = alphaBtn.props.onClick();
  assert.equal(panel.findButton(panel.render(), '开始使用小原 Work'), undefined);
  assert.equal(panel.storage.get(markerKey), undefined);
  view = { ...noDefaultView, modelAccess: { ...noDefaultView.modelAccess, defaultModelId: 'alpha' } };
  pendingPut.resolve(Response.json({ persisted: true, view }));
  await selecting;
  assert.deepEqual(modelPuts, [{ defaultModelId: 'alpha', attemptId: attemptIdFor('alpha') }]);
  // Once host confirms defaultModelId, primary becomes '开始使用小原 Work' and writes 'done'.
  await panel.findButton(panel.render(), '开始使用小原 Work').props.onClick();
  assert.equal(panel.storage.get('forge-iam.onboarding.v1'), 'done');
});

test('mandatory steps 1 and 2 cannot be skipped or dismissed with Escape, while step 3 allows Escape', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  let view = signedOut;
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/cancel') return Response.json({ view });
    throw new Error(`unexpected request: ${path}`);
  }, { trackEffectDeps: true });
  t.after(() => page.close());
  const tour = 'forge-iam-onboarding';
  const text = (node) => typeof node === 'string' ? node : node?.type === 'style' ? '' : (node?.children ?? []).map(text).join('');
  const findBtn = (label) => nodes(page.render(tour)).find((node) => node.type === 'button' && text(node) === label);
  page.storage.set(markerKey, 'done');
  page.mount(tour);
  await page.settled();

  // Step 1 opens despite legacy done marker and blocks Escape.
  assert.match(text(page.render(tour)), /步骤 1 \/ 3/);
  assert.equal(findBtn('跳过'), undefined);
  page.keyDown({ key: 'Escape' });
  await page.settled();
  assert.ok(page.render(tour), 'Escape must not dismiss mandatory step 1');

  // Step 2 opens without skip button and blocks Escape.
  view = ready;
  await page.tick();
  page.render(tour);
  assert.match(text(page.render(tour)), /步骤 2 \/ 3/);
  assert.equal(findBtn('稍后配置'), undefined);
  page.keyDown({ key: 'Escape' });
  await page.settled();
  assert.ok(page.render(tour), 'Escape must not dismiss mandatory step 2');

  // Step 3 can still be dismissed via Escape.
  view = { ...configured, modelAccess: { state: 'ready', models: [] } };
  await page.tick();
  page.render(tour);
  assert.match(text(page.render(tour)), /步骤 3 \/ 3/);
  page.keyDown({ key: 'Escape' });
  await page.settled();
  assert.equal(page.render(tour), null);
});

test('step 2 shows prominent gateway console link card when configured and fallback text when absent', async (t) => {
  const consoleUrl = 'https://uag.corp.example/console?tab=keys#/tokens';
  const withUrl = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json({ ...ready, gatewayConsoleUrl: consoleUrl });
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => withUrl.close());
  const treeWithUrl = withUrl.render();
  const card = nodes(treeWithUrl).find((node) => node.props?.className === 'fiam-onboarding-console-card');
  assert.ok(card, 'console card should render when gatewayConsoleUrl is set');
  const link = nodes(card).find((node) => node.type === 'a');
  assert.ok(link);
  assert.equal(link.props.href, consoleUrl);
  assert.equal(link.props.target, '_blank');
  assert.equal(link.props.rel, 'noopener noreferrer');
  assert.match(withUrl.text(link), /前往企业 AI 网关创建凭证/);

  const withoutUrl = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json({ ...ready, gatewayConsoleUrl: null });
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => withoutUrl.close());
  const treeWithoutUrl = withoutUrl.render();
  assert.equal(nodes(treeWithoutUrl).find((node) => node.type === 'a'), undefined);
  assert.match(withoutUrl.text(treeWithoutUrl), /请前往企业 AI 网关控制台创建个人访问凭证/);
});

test('step 3 automatically selects the first enabled streamable model so the user is immediately ready', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  const modelPuts = [];
  let view = {
    ...configured,
    modelAccess: {
      state: 'ready',
      configured: true,
      defaultModelId: null,
      models: [
        { id: 'alpha-nostream', name: 'No Stream', streaming: false, enabled: true },
        { id: 'beta-disabled', name: 'Beta Disabled', streaming: true, enabled: false },
        { id: 'gamma-enabled', name: 'Gamma Enabled', streaming: true, enabled: true },
      ],
    },
  };
  const page = await mountPage(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    const attempt = modelAttempt(path, init);
    if (attempt) return attempt;
    if (path === '/api/forge-iam/models' && init?.method === 'PUT') {
      const body = JSON.parse(init.body);
      modelPuts.push(body);
      view = {
        ...view,
        modelAccess: {
          ...view.modelAccess,
          defaultModelId: body.defaultModelId,
          models: view.modelAccess.models.map((m) => ({ ...m, isDefault: m.id === body.defaultModelId })),
        },
      };
      return Response.json({ persisted: true, view });
    }
    throw new Error(`unexpected request: ${path}`);
  }, { trackEffectDeps: true });
  t.after(() => page.close());
  const tour = 'forge-iam-onboarding';
  const text = (node) => typeof node === 'string' ? node : node?.type === 'style' ? '' : (node?.children ?? []).map(text).join('');
  const findBtn = (label) => nodes(page.render(tour)).find((node) => node.type === 'button' && text(node) === label);
  page.mount(tour);
  await page.settled();
  page.render(tour);
  await page.settled();

  assert.deepEqual(modelPuts, [{ defaultModelId: 'gamma-enabled', attemptId: attemptIdFor('gamma-enabled') }]);
  assert.ok(findBtn('开始使用小原 Work'), 'primary button should be ready immediately after auto-selection');
  const gammaCard = nodes(page.render(tour)).find((node) => node.props?.role === 'radio' && text(node).includes('Gamma Enabled'));
  assert.equal(gammaCard.props['aria-checked'], true);
});

test('auto-start opens mandatory steps on expiredUnrenewable, error, owner-mismatch and invalid states', async (t) => {
  const cases = [
    [{ state: 'expired', renewal: 'unavailable', canSignIn: true }, /步骤 1 \/ 3/],
    [{ state: 'error', error: 'IAM_ATTEMPT_EXPIRED', canSignIn: true }, /步骤 1 \/ 3/],
    [{ ...ready, gatewayCredential: { state: 'owner-mismatch', matchesAccount: false } }, /步骤 2 \/ 3/],
    [{ ...ready, gatewayCredential: { state: 'invalid', matchesAccount: true } }, /步骤 2 \/ 3/],
  ];
  for (const [initialView, expectedStep] of cases) {
    const panel = await mountPanel(async (path) => {
      if (path === '/api/forge-iam/view') return Response.json(initialView);
      throw new Error(`unexpected request: ${path}`);
    }, { componentId: 'forge-iam-onboarding', storage: { [markerKey]: 'done' } });
    t.after(() => panel.close());
    assert.match(panel.text(panel.render()), expectedStep);
  }
});

test('runtime rebind-required automatically reopens a previously closed onboarding dialog at step 2', async (t) => {
  const { mountPage } = await import('./support/client-page.mjs');
  let view = { ...configured, modelAccess: available };
  const page = await mountPage(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    throw new Error(`unexpected request: ${path}`);
  });
  t.after(() => page.close());
  const tour = 'forge-iam-onboarding';
  const text = (node) => typeof node === 'string' ? node : node?.type === 'style' ? '' : (node?.children ?? []).map(text).join('');
  page.storage.set(markerKey, 'done');
  page.mount(tour);
  await page.settled();
  assert.equal(page.render(tour), null);

  view = {
    ...configured,
    gatewayConsoleUrl: 'https://uag.corp.example/console',
    gatewayCredential: {
      state: 'rebind-required', rebindReason: 'issuer-changed', matchesAccount: true,
      baseURL: configured.gatewayCredential.baseURL, addressAuthoritative: true,
    },
  };
  await page.tick();
  assert.ok(page.render(tour), 'onboarding should auto-reopen when rebind-required occurs at runtime');
  assert.match(text(page.render(tour)), /步骤 2 \/ 3/);
  assert.match(text(page.render(tour)), /前往企业 AI 网关创建凭证/);
});

test('step 1 disables primary button with waiting label while the Host reports an active attempt and allows cancel', async (t) => {
  let view = signedOut;
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/cancel') { view = signedOut; return Response.json({ view: signedOut }); }
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());

  // 登录即导航：sign-in 由桌面壳完成，客户端经轮询看到 authenticating 视图。
  await panel.findButton(panel.render(), '登录企业账号').props.onClick();
  assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
  view = { state: 'authenticating', canSignIn: false };
  await panel.tick();
  const waitingBtn = panel.findButton(panel.render(), '等待登录完成…');
  assert.ok(waitingBtn, 'primary button should switch to waiting label during authentication');
  assert.equal(waitingBtn.props.disabled, true);
  const cancelBtn = panel.findButton(panel.render(), '取消本次登录');
  assert.ok(cancelBtn);
  await cancelBtn.props.onClick();
  assert.ok(panel.findButton(panel.render(), '登录企业账号'));
});

test('step 2 fallback callout copies troubleshooting summary when gatewayConsoleUrl is absent', async (t) => {
  const copied = [];
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') {
      return Response.json({
        ...ready,
        gatewayConsoleUrl: null,
        gatewayCredential: { state: 'unconfigured', baseURL: 'https://gw.corp.example/v1' },
      });
    }
    throw new Error(`unexpected request: ${path}`);
  }, {
    componentId: 'forge-iam-onboarding',
    navigator: { clipboard: { writeText: async (text) => { copied.push(text); } } },
  });
  t.after(() => panel.close());

  const copyBtn = panel.findButton(panel.render(), '复制排查信息');
  assert.ok(copyBtn);
  await copyBtn.props.onClick();
  assert.equal(copied.length, 1);
  assert.match(copied[0], /企业账号：synthetic-person/);
  assert.match(copied[0], /网关地址：https:\/\/gw\.corp\.example\/v1/);
  assert.match(copied[0], /凭证状态：unconfigured/);
  assert.ok(panel.findButton(panel.render(), '已复制排查信息'));
});

test('step 3 distinguishes auto-selection spinner copy from manual model switch copy', async (t) => {
  const pendingPut = Promise.withResolvers();
  const beta = { id: 'beta', name: 'Beta', streaming: true, enabled: true };
  const initial = { ...available, models: [model, beta] };
  const { panel, button, card, login } = await mountModelStep(t, initial, {
    fetch: (path, init) => {
      if (path === '/api/forge-iam/models' && init?.method === 'PUT') return pendingPut.promise;
    },
  });
  t.after(() => pendingPut.resolve(Response.json({ persisted: true, view: { ...configured, modelAccess: initial } })));
  await login();
  const switching = card('Beta').props.onClick();
  assert.match(panel.text(panel.render()), /正在保存首选企业模型…/);
  assert.doesNotMatch(panel.text(panel.render()), /正在为你自动配置首选企业模型…/);
  pendingPut.resolve(Response.json({ persisted: true, view: { ...configured, modelAccess: { ...initial, defaultModelId: beta.id } } }));
  await switching;
});

test('step 3 returns to step 1 when session transitions to failed state', async (t) => {
  let view = { ...configured, modelAccess: { ...available, defaultModelId: null } };
  const panel = await mountPanel(async (path) => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(view);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  assert.match(panel.text(panel.render()), /步骤 3 \/ 3/);

  view = { state: 'error', error: 'IAM_SESSION_EXPIRED', canSignIn: true };
  await panel.tick();
  assert.match(panel.text(panel.render()), /步骤 1 \/ 3/);
  assert.ok(panel.findButton(panel.render(), '登录企业账号'));
});

test('cancelLogin is single-flight and preserves current view when cancel response omits view', async (t) => {
  const pendingCancel = Promise.withResolvers();
  let cancelCalls = 0;
  let view = signedOut;
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    if (path === '/api/forge-iam/cancel') {
      cancelCalls++;
      return pendingCancel.promise;
    }
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => { pendingCancel.resolve(Response.json({})); panel.close(); });

  // 登录即导航：壳登录期间轮询送达 authenticating 视图，取消按钮随之出现。
  await panel.findButton(panel.render(), '登录企业账号').props.onClick();
  assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
  view = { state: 'authenticating', canSignIn: false };
  await panel.tick();
  const cancelBtn = panel.findButton(panel.render(), '取消本次登录');
  const first = cancelBtn.props.onClick();
  const second = cancelBtn.props.onClick();
  assert.equal(cancelCalls, 1, 'concurrent cancel clicks must be single-flight');
  const cancelingBtn = panel.findButton(panel.render(), '正在取消…');
  assert.ok(cancelingBtn);
  assert.equal(cancelingBtn.props.disabled, true);

  // Cancel returns 200 without a view payload: state.view must not be clobbered to null.
  pendingCancel.resolve(Response.json({ ok: true }));
  await Promise.all([first, second]);
  assert.ok(panel.render(), 'dialog must remain intact without clobbering view to null');
  assert.ok(panel.findButton(panel.render(), '等待登录完成…'));
});



test('step 2 adapts UI to show optional gatewayConsoleUrl and gatewayCredentialGuideUrl independently', async (t) => {
  const readyBase = {
    state: 'ready', configured: true, signedIn: true, canSignIn: false, canSignOut: true,
    principal: 'alice', exclusive: 'ok', missing: [], error: null,
    gatewayCredential: { state: 'unconfigured', addressAuthoritative: true, baseURL: 'https://gw.corp.example/v1' },
    modelAccess: { state: 'unconfigured', configured: false, baseURL: 'https://gw.corp.example/v1', models: [], modelOptions: {} },
  };
  const consoleUrl = 'https://uag.corp.example/console?tab=keys';
  const guideUrl = 'https://docs.corp.example/gateway-guide#step-1';

  // Case 1: Both configured -> renders both links inside console card, no troubleshoot button.
  {
    const panel = await mountPanel(async (path) => {
      if (path === '/api/forge-iam/view') return Response.json({ ...readyBase, gatewayConsoleUrl: consoleUrl, gatewayCredentialGuideUrl: guideUrl });
      throw new Error(`unexpected request: ${path}`);
    }, { componentId: 'forge-iam-onboarding' });
    const tree = panel.render();
    assert.ok(nodes(tree).find((n) => n.props?.className === 'fiam-onboarding-console-card fiam-onboarding-console-card-stacked'));
    assert.ok(nodes(tree).find((n) => n.props?.className === 'fiam-onboarding-console-actions-dual'));
    const links = nodes(tree).filter((node) => node.type === 'a');
    const consoleLink = links.find((l) => panel.text(l).includes('前往企业 AI 网关创建凭证'));
    const guideLink = links.find((l) => panel.text(l).includes('查看创建凭证教程'));
    assert.equal(consoleLink?.props?.href, consoleUrl);
    assert.equal(consoleLink?.props?.className, 'fiam-onboarding-console-link');
    assert.equal(guideLink?.props?.href, guideUrl);
    assert.equal(guideLink?.props?.className, 'fiam-onboarding-guide-link');
    assert.equal(panel.findButton(tree, '复制排查信息'), undefined);
    panel.close();
  }

  // Case 2: Only guideUrl configured -> renders guide link + troubleshoot button, no console link.
  {
    const panel = await mountPanel(async (path) => {
      if (path === '/api/forge-iam/view') return Response.json({ ...readyBase, gatewayConsoleUrl: null, gatewayCredentialGuideUrl: guideUrl });
      throw new Error(`unexpected request: ${path}`);
    }, { componentId: 'forge-iam-onboarding' });
    const tree = panel.render();
    assert.ok(nodes(tree).find((n) => n.props?.className === 'fiam-onboarding-console-actions-dual'));
    const links = nodes(tree).filter((node) => node.type === 'a');
    assert.equal(links.find((l) => panel.text(l).includes('前往企业 AI 网关创建凭证')), undefined);
    const guideLink = links.find((l) => panel.text(l).includes('查看创建凭证教程'));
    assert.equal(guideLink?.props?.href, guideUrl);
    assert.equal(guideLink?.props?.className, 'fiam-onboarding-console-link');
    assert.ok(panel.findButton(tree, '复制排查信息'));
    panel.close();
  }

  // Case 3: rebindRequired uses contextual title instead of first-time prompt.
  {
    const panel = await mountPanel(async (path) => {
      if (path === '/api/forge-iam/view') {
        return Response.json({
          ...readyBase,
          gatewayConsoleUrl: consoleUrl,
          gatewayCredentialGuideUrl: guideUrl,
          gatewayCredential: {
            state: 'rebind-required',
            reason: 'issuer-changed',
            addressAuthoritative: true,
            baseURL: 'https://gw.corp.example/v1',
          },
        });
      }
      throw new Error(`unexpected request: ${path}`);
    }, { componentId: 'forge-iam-onboarding' });
    const tree = panel.render();
    const card = nodes(tree).find((n) => n.props?.className?.includes('fiam-onboarding-console-card'));
    assert.ok(card);
    assert.match(panel.text(card), /需要重新创建个人访问凭证/);
    assert.doesNotMatch(panel.text(card), /还没有个人访问凭证？/);
    panel.close();
  }
});
