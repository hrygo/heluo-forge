// issue #1033：设置页账号卡片与引导摘要都按姓名优先展示身份。
import assert from 'node:assert/strict';
import test from 'node:test';

import { mountPanel } from './support/client-panel.mjs';

const baseView = (overrides = {}) => ({
  state: 'ready',
  configured: true,
  signedIn: true,
  canSignIn: false,
  canSignOut: true,
  principal: 'E90210',
  identity: null,
  error: null,
  missing: [],
  exclusive: 'ok',
  gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gw.corp.example/v1' },
  modelAccess: { configured: true, state: 'ready', models: [] },
  ...overrides,
});

const find = (node, predicate) => {
  if (!node || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return undefined;
};

async function settingsPanel(t, view) {
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { componentId: 'forge-iam' });
  t.after(() => panel.close());
  return panel;
}

test('设置页账号卡片标题优先显示姓名，账号标识仍保留主体工号', async (t) => {
  const panel = await settingsPanel(t, baseView({
    identity: { name: '张三', workNo: 'A0001', department: '审计部' },
  }));
  const tree = panel.render();
  const title = find(tree, (node) => node.props?.className === 'fiam-card-title');
  assert.ok(title, 'missing account card title');
  assert.equal(panel.text(title), '张三');
  assert.match(panel.text(tree), /账号标识：E90210/);
});

test('设置页账号卡片没有姓名时按工号、principal 到占位文案逐级回退', async (t) => {
  const onlyWorkNo = await settingsPanel(t, baseView({ identity: { workNo: 'A0001' } }));
  const workNoTitle = find(onlyWorkNo.render(), (node) => node.props?.className === 'fiam-card-title');
  assert.equal(onlyWorkNo.text(workNoTitle), 'A0001');

  const noIdentity = await settingsPanel(t, baseView());
  const principalTitle = find(noIdentity.render(), (node) => node.props?.className === 'fiam-card-title');
  assert.equal(noIdentity.text(principalTitle), 'E90210');

  const empty = await settingsPanel(t, baseView({ principal: null }));
  const emptyTitle = find(empty.render(), (node) => node.props?.className === 'fiam-card-title');
  assert.equal(empty.text(emptyTitle), '企业账号认证');
});

test('引导摘要的企业身份徽章优先显示姓名', async (t) => {
  const view = baseView({
    identity: { name: '张三', workNo: 'A0001' },
    gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gw.corp.example/v1' },
    modelAccess: { state: 'ready', models: [], defaultModelId: null },
  });
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/view') return Response.json(view);
    throw new Error(`unexpected synthetic request: ${path}`);
  }, { componentId: 'forge-iam-onboarding' });
  t.after(() => panel.close());
  const text = panel.text(panel.render());
  assert.match(text, /企业身份认证/);
  assert.match(text, /张三/);
  assert.doesNotMatch(text, /E90210/);
});
