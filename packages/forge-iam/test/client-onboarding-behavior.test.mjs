import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPanel } from './support/client-panel.mjs';

const signedOut = { state: 'signed-out', canSignIn: true };
const ready = { state: 'ready', gatewayCredential: { state: 'unconfigured' } };
const nodes = (node) => node && typeof node === 'object' ? [node, ...(node.children ?? []).flatMap(nodes)] : [];

async function onboarding(t, { save, loginView = ready } = {}) {
  const writes = [];
  const panel = await mountPanel(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(signedOut);
    if (path === '/api/forge-iam/sign-in') return Response.json({ view: loginView });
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
  await button('登录企业账号').props.onClick();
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

for (const [gatewayState, notice] of [
  ['unknown', /无法确认凭证是否已保存/],
  ['owner-mismatch', /凭证属于其他账号/],
  ['invalid', /凭证信息需要检查/],
]) {
  test(`skipping preserves an honest ${gatewayState} credential state`, async (t) => {
    const { panel, button, writes } = await onboarding(t, {
      loginView: { ...ready, gatewayCredential: { state: gatewayState } },
    });
    button('稍后配置').props.onClick();
    const text = panel.text(panel.render());
    assert.match(text, notice);
    assert.doesNotMatch(text, /尚未保存|个人访问凭证已保存/);
    assert.equal(writes.length, 0);
  });
}

test('skipping the credential explains the remaining step and where to return', async (t) => {
  const { panel, button, writes } = await onboarding(t);
  button('稍后配置').props.onClick();
  const text = panel.text(panel.render());
  assert.match(text, /登录完成，尚未配置凭据/);
  assert.match(text, /模型暂不可用/);
  assert.match(text, /个人访问凭证尚未保存/);
  assert.match(text, /设置 → 企业账号/);
  assert.equal(writes.length, 0);
});

test('onboarding saves a credential without an optional device label', async (t) => {
  const { panel, button, writes } = await onboarding(t);
  const input = nodes(panel.render()).find((node) => node.props['aria-label'] === '个人访问凭证');
  input.props.onChange({ target: { value: 'uag-00000000000000000000000000000000' } });
  await button('保存并继续').props.onClick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].deviceLabel, '');
  assert.match(panel.text(panel.render()), /准备就绪/);
  assert.match(panel.text(panel.render()), /个人访问凭证已保存/);
  assert.doesNotMatch(panel.text(panel.render()), /uag-00000000000000000000000000000000/);
});

test('a pending credential save cannot be repeated or skipped', async (t) => {
  const pending = Promise.withResolvers();
  const { panel, button, writes } = await onboarding(t, { save: () => pending.promise });
  t.after(() => pending.resolve(Response.json({ view: ready })));
  const input = nodes(panel.render()).find((node) => node.props['aria-label'] === '个人访问凭证');
  input.props.onChange({ target: { value: 'uag-00000000000000000000000000000000' } });
  const originalSave = button('保存并继续');
  const originalSkip = button('稍后配置');
  const saving = originalSave.props.onClick();
  const duplicate = originalSave.props.onClick();
  originalSkip.props.onClick();
  assert.equal(writes.length, 1);
  assert.equal(button('正在保存…').props.disabled, true);
  assert.equal(button('稍后配置').props.disabled, true);
  assert.match(panel.text(panel.render()), /启用 AI 服务/);
  pending.resolve(Response.json({ view: { ...ready, gatewayCredential: { state: 'configured' } } }));
  await Promise.all([saving, duplicate]);
  assert.match(panel.text(panel.render()), /准备就绪/);
  assert.match(panel.text(panel.render()), /步骤 3 \/ 3/);
});

test('onboarding clears stale authorization link on timeout and returns from step 2 to step 1 on session loss', async (t) => {
  let polledView = { state: 'signed-out', canSignIn: true };
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(polledView);
    if (path === '/api/forge-iam/sign-in') {
      return Response.json({
        view: { state: 'authenticating', canSignIn: false },
        authorizationUrl: 'https://idp.corp.example/authorize?state=1',
      });
    }
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  const button = (name) => panel.findButton(panel.render(), name);
  await button('登录企业账号').props.onClick();
  assert.match(panel.text(panel.render()), /点此继续登录/);

  polledView = { state: 'error', error: 'IAM_ATTEMPT_EXPIRED', canSignIn: true };
  await panel.tick();
  assert.doesNotMatch(panel.text(panel.render()), /点此继续登录/);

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
  assert.match(panel.text(tree), /欢迎来到河洛/);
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

test('SignedOutBanner「继续配置」reopens Onboarding cleanly at step 2 after dismissal', async (t) => {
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

  // Dismiss onboarding via 稍后配置 -> 完成 (records skipped marker and closes).
  findBtn('forge-iam-onboarding', '稍后配置').props.onClick();
  await findBtn('forge-iam-onboarding', '完成').props.onClick();
  assert.equal(page.render('forge-iam-onboarding'), null);

  // Reopen from SignedOutBanner 「继续配置」.
  const resumeBtn = findBtn('forge-iam-banner', '继续配置');
  assert.ok(resumeBtn, 'SignedOutBanner should expose 继续配置 recall button');
  resumeBtn.props.onClick();
  const reopened = page.render('forge-iam-onboarding');
  assert.ok(reopened, 'Onboarding should reopen');
  assert.match(text(reopened), /步骤 2 \/ 3/);
  assert.match(text(reopened), /启用 AI 服务/);
  assert.equal(findBtn('forge-iam-onboarding', '保存并继续').props.disabled, false);
});

test('step 3 selects default model via PUT /api/forge-iam/models and copies first-win prompts safely', async (t) => {
  const modelPuts = [];
  const copied = [];
  let failClipboard = false;
  const modelsView = {
    state: 'ready',
    principal: 'person-carol',
    gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gw.corp.example/v1' },
    modelAccess: {
      state: 'ready',
      configured: true,
      defaultModelId: 'model-a',
      modelOptions: { 'model-a': { maxTokens: 4096 }, 'model-b': {} },
      models: [
        { id: 'model-a', name: 'Model A', streaming: true, isDefault: true },
        { id: 'model-b', name: 'Model B', streaming: true, isDefault: false },
        { id: 'model-nostream', name: 'No Stream', streaming: false, isDefault: false },
      ],
    },
  };
  const panel = await mountPanel(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(signedOut);
    if (path === '/api/forge-iam/sign-in') return Response.json({ view: modelsView });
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

  await panel.findButton(panel.render(), '登录企业账号').props.onClick();
  const tree = panel.render();
  assert.match(panel.text(tree), /步骤 3 \/ 3/);
  assert.match(panel.text(tree), /开始使用河洛/);

  // Non-streamable model card is disabled.
  const noStreamBtn = nodes(tree).find((n) => n.type === 'button' && panel.text(n).includes('No Stream'));
  assert.equal(noStreamBtn.props.disabled, true);

  // Clicking Model B sends only { defaultModelId } so the server merges against authoritative enabled models.
  const modelBBtn = nodes(tree).find((n) => n.type === 'button' && panel.text(n).includes('Model B'));
  await modelBBtn.props.onClick();
  assert.equal(modelPuts.length, 1);
  assert.deepEqual(modelPuts[0], { defaultModelId: 'model-b' });
  const afterSwitch = panel.render();
  const modelBChecked = nodes(afterSwitch).find((n) => n.type === 'button' && panel.text(n).includes('Model B'));
  assert.equal(modelBChecked.props['aria-checked'], true);

  // First-win prompt card copies to clipboard and falls back gracefully on error.
  const promptBtn = nodes(afterSwitch).find((n) => n.type === 'button' && panel.text(n).includes('梳理当前仓库结构'));
  await promptBtn.props.onClick();
  assert.equal(copied.length, 1);
  assert.match(panel.text(panel.render()), /已复制/);

  failClipboard = true;
  const officeBtn = nodes(panel.render()).find((n) => n.type === 'button' && panel.text(n).includes('汇总本周重要邮件'));
  await officeBtn.props.onClick();
  assert.match(panel.text(panel.render()), /复制失败，请手动选中上方场景文案复制/);
});

test('Enter shortcut submits current keyValue without stale closure and ignores Chinese IME composition', async (t) => {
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

  // Chinese IME composition Enter events must be ignored.
  page.keyDown({ key: 'Enter', isComposing: true });
  page.keyDown({ key: 'Enter', keyCode: 229 });
  await page.settled();
  assert.equal(writes.length, 0);

  // Regular Enter submits the latest keyValue (no stale closure).
  page.keyDown({ key: 'Enter', isComposing: false, keyCode: 13 });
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

  // Edit baseURL draft, then dismiss onboarding.
  const urlInput = nodes(page.render('forge-iam-onboarding')).find((n) => n.props?.['aria-label'] === '网关地址');
  urlInput.props.onChange({ target: { value: 'https://stale-draft.corp.example/v1' } });
  findBtn('forge-iam-onboarding', '稍后配置').props.onClick();
  await findBtn('forge-iam-onboarding', '完成').props.onClick();

  // Host updates preset URL before user resumes from SignedOutBanner.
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
    gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gw.corp.example/v1' },
    modelAccess: {
      state: 'ready',
      configured: true,
      models: [
        { id: 'alpha', name: 'Alpha', streaming: true },
        { id: 'beta', name: 'Beta', streaming: true },
      ],
    },
  };
  const panel = await mountPanel(async (path, init) => {
    if (path === '/api/forge-iam/view') return Response.json(signedOut);
    if (path === '/api/forge-iam/sign-in') return Response.json({ view: noDefaultView });
    if (path === '/api/forge-iam/cancel') return Response.json({ view: noDefaultView });
    if (path === '/api/forge-iam/models' && init?.method === 'PUT') {
      modelPuts.push(JSON.parse(init.body));
      return pendingPut.promise;
    }
    throw new Error(`unexpected request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());

  await panel.findButton(panel.render(), '登录企业账号').props.onClick();
  const tree = panel.render();
  // Without a host-confirmed default model, primary is '完成' (not '开始使用河洛') and Alpha is NOT pre-checked.
  assert.ok(panel.findButton(tree, '完成'));
  assert.equal(panel.findButton(tree, '开始使用河洛'), undefined);
  const alphaBtn = nodes(tree).find((n) => n.type === 'button' && panel.text(n).includes('Alpha'));
  assert.equal(alphaBtn.props['aria-checked'], false);

  // Clicking Alpha triggers PUT { defaultModelId: 'alpha' } and disables primary while in-flight.
  const selecting = alphaBtn.props.onClick();
  assert.equal(panel.findButton(panel.render(), '完成').props.disabled, true);
  pendingPut.resolve(Response.json({
    persisted: true,
    view: {
      ...noDefaultView,
      modelAccess: { ...noDefaultView.modelAccess, defaultModelId: 'alpha' },
    },
  }));
  await selecting;
  assert.deepEqual(modelPuts, [{ defaultModelId: 'alpha' }]);
  // Once host confirms defaultModelId, primary becomes '开始使用河洛' and writes 'done'.
  await panel.findButton(panel.render(), '开始使用河洛').props.onClick();
  assert.equal(panel.storage.get('forge-iam.onboarding.v1'), 'done');
});
