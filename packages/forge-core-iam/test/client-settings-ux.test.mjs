import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountPanel } from './support/client-panel.mjs';

// DESIGN.md §4 (docs/teamflow/20261109-enterprise-settings-ux/DESIGN.md):
// one expanded step while signed out, a single highest-priority issue, one
// merged credential wording, the diagnostic copy behind 诊断, and one
// authorization disclaimer.
const ready = {
  state: 'ready', configured: true, signedIn: true, canSignIn: false, canSignOut: true,
  principal: 'synthetic-person', error: null, missing: [], exclusive: 'ok',
  gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gateway.corp.example/v1' },
  modelAccess: { configured: true, state: 'ready', models: [{ id: 'corp-chat', name: 'corp-chat' }] },
};
const signedOut = {
  state: 'signed-out', configured: true, signedIn: false, canSignIn: true, canSignOut: false,
  principal: null, error: null, missing: [], exclusive: 'ok', gatewayCredential: { state: 'unknown' },
};

const walk = (node) => node && typeof node === 'object' ? [node, ...(node.children ?? []).flatMap(walk)] : [];
const flat = (node) => typeof node === 'string' ? node : (node?.children ?? []).map(flat).join('');
// Text a reader sees before opening any fold: a closed <details> hides its body.
const unfolded = (node) => {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'details') return '';
  return (node.children ?? []).map(unfolded).join('');
};
const detailsWithSummary = (tree, label) => walk(tree)
  .find((node) => node.type === 'details' && flat(node.children?.[0]) === label);

async function fixture(t, view, { navigator } = {}) {
  const requests = [];
  const writes = [];
  const panel = await mountPanel(async (path) => {
    requests.push(path);
    if (path === '/api/forge-iam/view') return Response.json(view);
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { navigator: navigator ?? { clipboard: { writeText: async (text) => { writes.push(text); } } } });
  t.after(() => panel.close());
  return { panel, requests, writes };
}

test('signed out expands only the login step and folds gateway behind 登录后可配置 without rendering models', async (t) => {
  const { panel, requests } = await fixture(t, signedOut);
  let tree = panel.render();
  assert.ok(panel.findButton(tree, '登录企业账号'), 'the login step must stay expanded');
  assert.equal(panel.findButton(tree, '保存凭据'), undefined, 'the credential step must start folded');
  assert.doesNotMatch(panel.text(tree), /企业模型设置/, 'forge-iam panel must not embed models card');

  const current = walk(tree).filter((node) => node.props?.['aria-current'] === 'step');
  assert.equal(current.length, 1);
  assert.match(flat(current[0]), /^身份/);

  const toggle = panel.findButton(tree, '登录后可配置');
  assert.ok(toggle, 'missing the 登录后可配置 row');
  assert.equal(toggle.props['aria-expanded'], false);
  const before = requests.length;
  toggle.props.onClick();
  assert.equal(requests.length, before, 'expanding the fold must not issue a request');

  tree = panel.render();
  assert.ok(panel.findButton(tree, '保存凭据'), 'expanding must reveal the credential step');
  assert.doesNotMatch(panel.text(tree), /企业模型设置/, 'models remain in dedicated 企业模型 section');
});

test('signed in with configured gateway auto-collapses into AI 服务 · 已就绪 and expands on 更换密钥', async (t) => {
  const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  assert.match(clientSource, /\.fiam-gateway-ready-bar\s*\{[^}]*flex-direction:\s*row/);
  const { panel } = await fixture(t, ready);
  let tree = panel.render();
  assert.equal(panel.findButton(tree, '登录后可配置'), undefined);
  assert.match(panel.text(tree), /AI 服务 · 已就绪/);
  assert.equal(panel.findButton(tree, '保存凭据'), undefined, 'configured gateway must auto-collapse when ready');
  assert.doesNotMatch(panel.text(tree), /企业模型设置/, 'models belong to forge-models section');

  const current = walk(tree).filter((node) => node.props?.['aria-current'] === 'step');
  assert.equal(current.length, 1);
  assert.match(flat(current[0]), /^模型/);

  const replaceBtn = panel.findButton(tree, '更换密钥');
  assert.ok(replaceBtn, 'must offer lightweight 更换密钥 toggle');
  replaceBtn.props.onClick();
  tree = panel.render();
  assert.ok(panel.findButton(tree, '保存凭据'), 'expanding must reveal full credential controls');
  panel.findButton(tree, '收起').props.onClick();
  assert.match(panel.text(panel.render()), /AI 服务 · 已就绪/);
});

test('file-backed credentials do not expose storage implementation details', async (t) => {
  const { panel } = await fixture(t, { ...ready, gatewayCredential: { ...ready.gatewayCredential, storage: 'file' } });
  const tree = panel.render();
  const text = panel.text(tree);
  assert.doesNotMatch(text, /凭据保存在本地文件中，保护方式取决于当前配置。/);
  assert.doesNotMatch(text, /凭证未使用系统安全存储，请联系管理员。/);
});

test('other non-keychain storage still displays the security warning', async (t) => {
  const { panel } = await fixture(t, { ...ready, gatewayCredential: { ...ready.gatewayCredential, storage: 'memory' } });
  assert.match(panel.text(panel.render()), /凭证未使用系统安全存储，请联系管理员。/);
});

test('the issue list shows only the highest-priority issue and folds the rest', async (t) => {
  const broken = {
    ...signedOut, state: 'unconfigured', configured: false, canSignIn: false,
    missing: ['clientId'], exclusive: 'exclusive-violation', error: 'exclusive-violation',
  };
  const { panel } = await fixture(t, broken);
  const tree = panel.render();
  const seen = unfolded(tree);
  assert.match(seen, /登录设置有冲突，请联系管理员。/);
  assert.doesNotMatch(seen, /企业登录设置不完整，请联系管理员。/);
  assert.doesNotMatch(seen, /企业登录尚未设置，请联系管理员。/);

  const more = detailsWithSummary(tree, '查看全部问题');
  assert.ok(more, 'missing the 查看全部问题 fold');
  assert.notEqual(more.props.open, true);
  const folded = flat(more);
  assert.match(folded, /企业登录设置不完整，请联系管理员。/);
  assert.match(folded, /企业登录尚未设置，请联系管理员。/);
  assert.ok(folded.indexOf('企业登录设置不完整') < folded.indexOf('企业登录尚未设置'));

  const all = panel.text(tree);
  // The server repeats the conflict as view.error; the same condition must not
  // surface twice (generic 操作未完成 + the issue line above it).
  assert.doesNotMatch(all, /操作未完成/);
  for (const issue of ['登录设置有冲突，请联系管理员。', '企业登录设置不完整，请联系管理员。', '企业登录尚未设置，请联系管理员。']) {
    assert.equal(all.split(issue).length - 1, 1, `${issue} must appear once`);
  }
});

test('a single issue does not offer a fold', async (t) => {
  const { panel } = await fixture(t, { ...signedOut, state: 'unconfigured', configured: false, canSignIn: false });
  const tree = panel.render();
  assert.match(unfolded(tree), /企业登录尚未设置，请联系管理员。/);
  assert.equal(detailsWithSummary(tree, '查看全部问题'), undefined);
});

test('an unknown credential state is stated once as 凭据状态尚未确认', async (t) => {
  const { panel } = await fixture(t, { ...ready, gatewayCredential: { state: 'unknown' } });
  const text = panel.text(panel.render());
  assert.match(text, /个人访问凭证：凭据状态尚未确认/);
  assert.doesNotMatch(text, /状态未知/);
  assert.doesNotMatch(text, /网关凭据状态尚未确认，请刷新核实/);
  assert.equal(text.split('凭据状态尚未确认').length - 1, 1);
});

test('forge-models renders signed-out and unconfigured blockers pointing to 设置 → 企业账号', async (t) => {
  const navigated = [];
  const signedOutModels = await mountPanel(async () => Response.json(signedOut), {
    componentId: 'forge-models',
    componentProps: { navigate: (id) => navigated.push(id) },
  });
  t.after(() => signedOutModels.close());
  const signedOutText = signedOutModels.text(signedOutModels.render());
  assert.match(signedOutText, /请先登录企业账号/);
  assert.match(signedOutText, /设置 → 企业账号/);
  assert.doesNotMatch(signedOutText, /手动添加/);
  signedOutModels.findButton(signedOutModels.render(), '前往「企业账号」').props.onClick();
  assert.deepEqual(navigated, ['forge-iam']);

  const unconfiguredModels = await mountPanel(async () => Response.json({ ...ready, gatewayCredential: { state: 'unconfigured' } }), {
    componentId: 'forge-models',
    componentProps: { navigate: (id) => navigated.push(id) },
  });
  t.after(() => unconfiguredModels.close());
  const text = unconfiguredModels.text(unconfiguredModels.render());
  assert.match(text, /尚未启用 AI 服务/);
  assert.match(text, /设置 → 企业账号/);
  assert.doesNotMatch(text, /下一步：登录企业账号/);
  assert.match(text, /下一步：在上方保存当前账号的个人凭证。/);
});

test('复制问题信息 lives in a collapsed 诊断 fold and still copies', async (t) => {
  const { panel, writes, requests } = await fixture(t, ready);
  const tree = panel.render();
  const diagnostics = detailsWithSummary(tree, '诊断');
  assert.ok(diagnostics, 'missing the 诊断 fold');
  assert.notEqual(diagnostics.props.open, true);

  const buttons = walk(tree).filter((node) => node.type === 'button' && flat(node) === '复制问题信息');
  assert.equal(buttons.length, 1, 'the diagnostic copy must exist once');
  assert.ok(panel.findButton(diagnostics, '复制问题信息'), '复制问题信息 must be inside 诊断');

  const before = requests.length;
  await buttons[0].props.onClick();
  assert.equal(requests.length, before, 'copying must not issue a request');
  assert.equal(JSON.parse(writes[0]).format, 'forge-iam-diagnostic');

  const after = panel.render();
  assert.match(flat(detailsWithSummary(after, '诊断')), /问题信息已复制/);
});

test('the page omits verbose authorization boilerplate', async (t) => {
  const { panel } = await fixture(t, ready);
  const tree = panel.render();
  assert.doesNotMatch(panel.text(tree), /管理企业账号、AI 服务及个人访问凭证/);
  assert.doesNotMatch(panel.text(tree), /登录只建立身份，不代表已获得业务写权限。/);
});

test('model journey step stays non-interactive when section navigation is unavailable', async (t) => {
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(ready);
    throw new Error(`unexpected request: ${path}`);
  });
  t.after(() => panel.close());
  const tree = panel.render();
  const modelStep = walk(tree).find((node) =>
    String(node.props?.className ?? '').includes('fiam-journey-step') && flat(node).includes('模型'));
  assert.ok(modelStep, 'missing the 模型 journey step');
  assert.match(String(modelStep.props?.className ?? ''), /fiam-journey-step-static/);
  assert.equal(modelStep.props?.role, undefined);
  assert.equal(modelStep.props?.onClick, undefined);
});

test('signed-out journey steps reveal AI 服务 fold or navigate to forge-models instead of silently doing nothing', async (t) => {
  const navigated = [];
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(signedOut);
    throw new Error(`unexpected request: ${path}`);
  }, { componentProps: { navigate: (id) => navigated.push(id) } });
  t.after(() => panel.close());
  const step = (tree, label) => walk(tree).find((node) =>
    String(node.props?.className ?? '').includes('fiam-journey-step') && flat(node).includes(label));
  let tree = panel.render();

  const credential = step(tree, 'AI 服务');
  assert.ok(credential, 'missing the AI 服务 journey step');
  credential.props.onClick();
  tree = panel.render();
  assert.ok(panel.findButton(tree, '保存凭据'), 'clicking AI 服务 must reveal the credential card');
  assert.equal(panel.findButton(tree, '收起个人设置').props['aria-expanded'], true);

  // Once mounted, the identity step still points at its own card and must not
  // fold the personal cards back.
  const identity = step(tree, '身份');
  assert.ok(identity);
  identity.props.onClick();
  tree = panel.render();
  assert.ok(panel.findButton(tree, '保存凭据'));

  const model = step(tree, '模型');
  assert.ok(model, 'missing the 模型 journey step');
  model.props.onClick();
  assert.deepEqual(navigated, ['forge-models']);
});

// ---------------------------------------------------------------------------
// 复制问题信息（诊断复制）。自 client-clipboard-behavior.test.mjs 迁入：桌面壳是
// 唯一登录形态后，浏览器登录与「复制登录链接」已删除，诊断复制仍是面板行为，
// 这些断言继续保护它的投影、门禁与剪贴板语义。
// ---------------------------------------------------------------------------
const settle = () => new Promise(setImmediate);

test('复制问题信息 is a fixed scalar projection and excludes all private fields and input drafts', async (t) => {
  const secret = 'synthetic-private-do-not-export';
  const { panel, requests, writes } = await fixture(t, { ...signedOut, state: 'error', error: 'IAM_GRANT_CONTEXT_MISMATCH',
    principal: secret, issuer: secret, clientId: secret, resource: secret, accessExpiresAt: secret,
    authorizationUrl: secret, accessToken: secret, refreshToken: secret, idToken: secret,
    gatewayConsoleUrl: secret, missing: [secret, secret], gatewayCredential: { state: 'configured', deviceLabel: secret, ownerSubject: secret, storage: secret }, extra: secret });
  // The credential step is folded while signed out; a draft can still be typed
  // once the reader opens it.
  panel.findButton(panel.render(), '登录后可配置').props.onClick();
  const input = walk(panel.render()).find((node) => node.props['aria-label'] === '个人访问凭证');
  input.props.onChange({ target: { value: secret } });
  const before = requests.length;
  assert.equal(panel.findButton(panel.render(), '复制问题信息').props.type, 'button');
  await panel.findButton(panel.render(), '复制问题信息').props.onClick();
  assert.equal(requests.length, before);
  assert.equal(writes.length, 1);
  assert.doesNotMatch(writes[0], /synthetic-private|https:|principal|accessToken|deviceLabel|authorizationUrl/);
  assert.deepEqual(JSON.parse(writes[0]), { format: 'forge-iam-diagnostic', version: 1, pagePhase: 'ready', iamState: 'error', configured: true, signedIn: false, exclusive: 'ok', gatewayState: 'configured', errorCode: 'IAM_GRANT_CONTEXT_MISMATCH', missingConfigCount: 2 });
  assert.match(panel.text(panel.render()), /复制时的状态/);
  assert.ok(walk(panel.render()).some((node) => node.props.role === 'status'));
});

test('复制问题信息 surfaces every IAM code instead of collapsing it to unknown', async (t) => {
  const { panel, writes } = await fixture(t, { ...signedOut, state: 'error', error: 'IAM_HTTP_ERROR' });
  await panel.findButton(panel.render(), '复制问题信息').props.onClick();
  assert.equal(JSON.parse(writes[0]).errorCode, 'IAM_HTTP_ERROR');
});

for (const phase of ['loading', 'error']) {
  test(`${phase} can copy an honest unknown diagnostic without a new request`, async (t) => {
    const gate = Promise.withResolvers();
    const requests = [];
    const writes = [];
    const panel = await mountPanel(async () => {
      requests.push('/api/forge-iam/view');
      return phase === 'loading' ? gate.promise : Promise.reject(new Error('synthetic view failure'));
    }, { navigator: { clipboard: { writeText: async (text) => { writes.push(text); } } } });
    t.after(() => panel.close());
    await panel.findButton(panel.render(), '复制问题信息').props.onClick();
    const data = JSON.parse(writes[0]);
    assert.equal(data.pagePhase, phase);
    assert.equal(data.iamState, 'unknown');
    assert.equal(data.configured, null);
    assert.equal(data.signedIn, null);
    assert.doesNotMatch(writes[0], /synthetic/);
    assert.equal(requests.length, 1);
    if (phase === 'loading') { gate.resolve(Response.json(signedOut)); await settle(); }
  });
}

test('unexpected strings and non-boolean values do not escape diagnostic enums', async (t) => {
  const { panel, writes } = await fixture(t, { ...signedOut, state: 'toString', configured: 'synthetic-private-do-not-export', signedIn: 1, exclusive: {}, error: 'IAM_toString', missing: 'synthetic-private-do-not-export', gatewayCredential: { state: '__proto__' } });
  await panel.findButton(panel.render(), '复制问题信息').props.onClick();
  const data = JSON.parse(writes[0]);
  assert.equal(data.iamState, 'unknown');
  assert.equal(data.gatewayState, 'unknown');
  assert.equal(data.errorCode, 'unknown');
  assert.equal(data.exclusive, 'unknown');
  assert.equal(data.configured, null);
  assert.equal(data.signedIn, null);
  assert.equal(data.missingConfigCount, null);
  assert.doesNotMatch(writes[0], /synthetic-private|toString|__proto__/);
});

for (const failure of ['missing', 'throw', 'reject', 'unconfirmed']) {
  test(`clipboard ${failure} of a diagnostic copy is generic and does not retry`, async (t) => {
    const writes = [];
    const write = () => {
      if (failure === 'throw') throw new Error('synthetic-private-do-not-export');
      if (failure === 'reject') return Promise.reject(new Error('synthetic-private-do-not-export'));
      return undefined;
    };
    const panel = await mountPanel(async () => Response.json(signedOut), {
      navigator: failure === 'missing' ? {} : { clipboard: { writeText: (text) => { writes.push(text); return write(); } } },
    });
    t.after(() => panel.close());
    await panel.findButton(panel.render(), '复制问题信息').props.onClick();
    await settle();
    assert.match(panel.text(panel.render()), /未确认复制/);
    assert.doesNotMatch(panel.text(panel.render()), /synthetic-private|已复制/);
    assert.equal(writes.length, failure === 'missing' ? 0 : 1);
    // 失败后不自动重试：再次写入只发生在下一次显式点击。
    await panel.findButton(panel.render(), '复制问题信息').props.onClick();
    await settle();
    assert.equal(writes.length, failure === 'missing' ? 0 : 2);
  });
}

test('pending copy synchronously rejects duplicate handlers without blocking sign-out', async (t) => {
  const gate = Promise.withResolvers();
  const writes = [];
  const panel = await mountPanel(async () => Response.json({ ...signedOut, canSignOut: true }), {
    navigator: { clipboard: { writeText: (text) => { writes.push(text); return gate.promise; } } },
  });
  t.after(() => panel.close());
  const copy = panel.findButton(panel.render(), '复制问题信息');
  const pending = copy.props.onClick();
  await copy.props.onClick();
  await panel.findButton(panel.render(), '复制问题信息').props.onClick();
  assert.equal(writes.length, 1);
  assert.equal(panel.findButton(panel.render(), '复制问题信息').props.disabled, true);
  await panel.findButton(panel.render(), '退出').props.onClick();
  gate.resolve(); await pending;
  assert.doesNotMatch(panel.text(panel.render()), /已复制/);
  assert.equal(panel.lateUpdates, 0);
});

for (const action of ['退出', 'unmount']) {
  for (const outcome of ['resolve', 'reject']) {
    test(`late ${outcome} after ${action} cannot publish a clipboard notice`, async (t) => {
      const gate = Promise.withResolvers();
      const writes = [];
      const panel = await mountPanel(async () => Response.json({ ...signedOut, canSignOut: true }), {
        navigator: { clipboard: { writeText: (text) => { writes.push(text); return gate.promise; } } },
      });
      t.after(() => panel.close());
      const pending = panel.findButton(panel.render(), '复制问题信息').props.onClick();
      if (action === 'unmount') panel.close();
      else await panel.findButton(panel.render(), action).props.onClick();
      gate[outcome](outcome === 'reject' ? new Error('synthetic rejection') : undefined);
      await pending;
      assert.doesNotMatch(panel.text(panel.render()), /已复制|未确认复制/);
      assert.equal(panel.lateUpdates, 0);
    });
  }
}

test('a new explicit login invalidates an older diagnostic acknowledgement', async (t) => {
  const gate = Promise.withResolvers();
  const writes = [];
  const panel = await mountPanel(async () => Response.json(signedOut), {
    navigator: { clipboard: { writeText: (text) => { writes.push(text); return gate.promise; } } },
  });
  t.after(() => panel.close());
  const pending = panel.findButton(panel.render(), '复制问题信息').props.onClick();
  await panel.findButton(panel.render(), '登录企业账号').props.onClick();
  assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
  gate.resolve(); await pending;
  assert.doesNotMatch(panel.text(panel.render()), /问题信息已复制/);
});

test('clipboard accessor failures do not escape private exception contents', async (t) => {
  const navigator = { get clipboard() { throw new Error('synthetic-private-do-not-export'); } };
  const panel = await mountPanel(async () => Response.json(signedOut), { navigator });
  t.after(() => panel.close());
  await panel.findButton(panel.render(), '复制问题信息').props.onClick();
  assert.match(panel.text(panel.render()), /未确认复制/);
  assert.doesNotMatch(panel.text(panel.render()), /synthetic-private/);
});

test('only an explicit second click retries after a browser rejection', async (t) => {
  let calls = 0;
  const panel = await mountPanel(async () => Response.json(signedOut), {
    navigator: { clipboard: { writeText: () => ++calls === 1 ? Promise.reject(new Error('denied')) : Promise.resolve() } },
  });
  t.after(() => panel.close());
  await panel.findButton(panel.render(), '复制问题信息').props.onClick();
  await settle();
  assert.equal(calls, 1);
  assert.match(panel.text(panel.render()), /未确认复制/);
  await panel.findButton(panel.render(), '复制问题信息').props.onClick();
  assert.equal(calls, 2);
  assert.match(panel.text(panel.render()), /问题信息已复制/);
});

test('native clipboard receiver is retained and clipboard is never read', async (t) => {
  const values = [];
  const clipboard = {
    readText() { throw new Error('clipboard must not be read'); },
    writeText(text) { assert.equal(this, clipboard); values.push(text); return Promise.resolve(); },
  };
  const panel = await mountPanel(async () => Response.json(signedOut), { navigator: { clipboard } });
  t.after(() => panel.close());
  await panel.findButton(panel.render(), '复制问题信息').props.onClick();
  assert.equal(values.length, 1);
  assert.equal(JSON.parse(values[0]).format, 'forge-iam-diagnostic');
});

test('an arbitrary exclusive reason is reduced to a constant, not exported', async (t) => {
  const { panel, writes } = await fixture(t, { ...signedOut, exclusive: 'synthetic-private-do-not-export' });
  await panel.findButton(panel.render(), '复制问题信息').props.onClick();
  assert.equal(JSON.parse(writes[0]).exclusive, 'not-ok');
  assert.doesNotMatch(writes[0], /synthetic-private/);
});
