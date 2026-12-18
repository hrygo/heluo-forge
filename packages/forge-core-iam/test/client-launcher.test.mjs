import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

test('client declares settings.launcher injection and registration', () => {
  assert.match(clientSource, /ctx\.slots\.inject\(['"]settings\.launcher['"]/);
  assert.match(clientSource, /name:\s*['"]settings\.launcher['"]/);
  assert.match(clientSource, /id:\s*['"]forge-iam-launcher['"]/);
});

test('client contains IamLauncher component and shield icon renderer', () => {
  assert.match(clientSource, /function IamLauncher\(/);
  assert.match(clientSource, /fiam-launcher/);
  assert.match(clientSource, /IamShieldIcon/);
});

test('launcher renders composite status indicator for gateway and session', () => {
  assert.match(clientSource, /getLauncherStatus/);
  assert.match(clientSource, /fiam-launcher-menu/);
  assert.match(clientSource, /fiam-launcher-dot/);
});

test('launcher supports desensitized diagnostics and D1 sign-out', () => {
  assert.match(clientSource, /navigator\.clipboard\.writeText/);
  assert.match(clientSource, /postJson\(['"]\/api\/forge-iam\/sign-out['"]\)/);
});


test('launcher diagnostics exclude account identifiers, URLs and device labels', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  let copied;
  const view = { state: 'ready', configured: true, signedIn: true, subject: 'private-person', issuer: 'https://private.example',
    gatewayCredential: { state: 'configured', deviceLabel: 'private-device' } };
  const panel = await mountPanel(async () => Response.json(view), {
    componentId: 'forge-iam-launcher', componentProps: { wide: true },
    navigator: { clipboard: { writeText: async text => { copied = text; } } },
  });
  t.after(() => panel.close());
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
  };
  find(panel.render(), node => node.type === 'button' && node.props.className === 'fiam-launcher-btn').props.onClick({ stopPropagation() {} });
  const menu = find(panel.render(), node => node.type?.name === 'IamLauncherMenu');
  assert.ok(menu);
  await menu.props.onCopyDiagnostics();
  assert.doesNotMatch(copied, /private-person|private.example|private-device/);
  assert.equal(JSON.parse(copied).iamState, 'ready');
});

test('a new launcher notice keeps its full display time after a previous copy', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  let clipboardBlocked = false;
  const panel = await mountPanel(async () => Response.json({ state: 'ready', principal: 'E90210' }), {
    componentId: 'forge-iam-launcher', componentProps: { wide: true },
    navigator: { clipboard: { async writeText() {
      if (clipboardBlocked) throw new Error('Clipboard unavailable');
    } } },
  });
  t.after(() => panel.close());
  const launcher = panel.render().children.find(node => node?.props?.className === 'fiam-launcher-btn');
  const menu = () => panel.render().children.find(node => node?.type?.name === 'IamLauncherMenu');
  launcher.props.onClick({ stopPropagation() {} });

  await menu().props.onCopyDiagnostics();
  assert.equal(menu().props.notice, '脱敏诊断信息已复制');
  panel.advanceTime(2000);
  clipboardBlocked = true;
  await menu().props.onCopyDiagnostics();
  panel.advanceTime(500);
  assert.equal(menu().props.notice, '复制失败');
  panel.advanceTime(1500);
  assert.equal(menu().props.notice, null);
});

test('launcher displays principal in wide mode and distinguishes owner-mismatch and model counts', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const view = {
    state: 'ready',
    configured: true,
    signedIn: true,
    principal: 'E90210',
    gatewayCredential: { state: 'owner-mismatch', deviceLabel: 'MacBook-Pro' },
    modelAccess: { state: 'ready', models: [{ id: 'corp-chat' }, { id: 'corp-coder' }] },
  };
  const panel = await mountPanel(async () => Response.json(view), {
    componentId: 'forge-iam-launcher',
    componentProps: { wide: true },
  });
  t.after(() => panel.close());
  const text = panel.text(panel.render());
  assert.match(text, /E90210/);
  assert.match(text, /凭据账号不匹配/);
});

for (const wide of [true, false]) {
  test(`the ${wide ? 'wide' : 'collapsed'} account launcher uses the XiaoYuan Guard icon`, async t => {
    const { mountPanel } = await import('./support/client-panel.mjs');
    const panel = await mountPanel(async () => Response.json({
      state: 'ready', principal: 'E90210', gatewayCredential: { state: 'unconfigured' },
    }), { componentId: 'forge-iam-launcher', componentProps: { wide } });
    t.after(() => panel.close());
    const main = panel.render().children.find((node) => node?.props?.className === 'fiam-launcher-btn');
    assert.match(main.props['aria-label'], /E90210.*已登录/u);
    const [launcherAvatar] = main.children[0].children;
    assert.equal(typeof launcherAvatar?.type, 'function', 'the launcher renders a guard avatar');
    const launcherIcon = launcherAvatar.type(launcherAvatar.props);
    assert.equal(launcherIcon.type, 'img');
    assert.equal(launcherIcon.props.className, 'fiam-guard-icon');
    assert.ok(launcherIcon.props.src?.startsWith('data:image/png;base64,'));

    main.props.onClick({ stopPropagation() {} });
    const menu = panel.render().children.find((node) => node?.type?.name === 'IamLauncherMenu');
    const header = menu.type(menu.props).children.find((node) => node?.props?.className === 'fiam-launcher-menu-header');
    const [headerAvatar] = header.children[0].children;
    assert.equal(typeof headerAvatar?.type, 'function', 'the menu header renders a guard avatar');
    const headerIcon = headerAvatar.type(headerAvatar.props);
    assert.equal(headerIcon.type, 'img');
    assert.ok(headerIcon.props.src === launcherIcon.props.src, 'the menu and launcher use the same icon');
    assert.match(panel.text(header), /E90210.*企业账号已登录/u);
  });
}

for (const [gatewayCredential, modelAccess, expectedStatus, expectedDot] of [
  [undefined, undefined, '已登录 · 凭据状态需核对', 'warn'],
  [{ state: 'unconfigured' }, undefined, '已登录 · 凭证待配置', 'warn'],
  [{ state: 'configured' }, undefined, '已登录 · 模型状态待确认', 'warn'],
  [{ state: 'configured' }, { state: 'ready', models: [] }, '已登录 · 模型待配置', 'warn'],
  [{ state: 'configured' }, {
    state: 'ready', defaultModelId: 'corp-chat', models: [{ id: 'corp-chat', enabled: true, streaming: true }],
  }, 'AI 服务已就绪', 'success'],
]) {
  test(`the launcher indicates ${expectedStatus}`, async t => {
    const { mountPanel } = await import('./support/client-panel.mjs');
    const panel = await mountPanel(async () => Response.json({
      state: 'ready', principal: 'E1001', gatewayCredential, modelAccess,
    }), { componentId: 'forge-iam-launcher', componentProps: { wide: true } });
    t.after(() => panel.close());
    const launcher = panel.render();
    const main = launcher.children.find((node) => node?.props?.className === 'fiam-launcher-btn');
    assert.ok(panel.text(main).includes(expectedStatus));
    assert.ok(main.children[0].children.some((node) => node.props?.className === `fiam-launcher-dot ${expectedDot}`));
  });
}

test('an unavailable login status is distinct from a confirmed sign-out', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  let view;
  const paths = [];
  const panel = await mountPanel(async (path) => {
    paths.push(path);
    return view ? Response.json(view) : new Response(null, { status: 503 });
  }, {
    componentId: 'forge-iam-launcher', componentProps: { wide: true },
  });
  t.after(() => panel.close());
  const button = panel.findButton(panel.render(), '企业账号登录状态待确认');
  assert.ok(button);
  view = { state: 'signed-out', canSignIn: true };
  button.props.onClick({ stopPropagation() {} });
  await new Promise(setImmediate);
  assert.deepEqual(paths, ['/api/forge-iam/view', '/api/forge-iam/view']);
  assert.match(panel.text(panel.render()), /企业账号未登录/);
});

test('launcher closes open menu and resets sign-out confirmation when session transitions away from ready', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  let currentView = {
    state: 'ready',
    configured: true,
    signedIn: true,
    principal: 'E90210',
    gatewayCredential: { state: 'configured' },
    modelAccess: { state: 'ready', models: [{ id: 'corp-chat' }] },
  };
  const panel = await mountPanel(async () => Response.json(currentView), {
    componentId: 'forge-iam-launcher',
    componentProps: { wide: true },
  });
  t.after(() => panel.close());
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
  };
  find(panel.render(), node => node.type === 'button' && node.props.className === 'fiam-launcher-btn').props.onClick({ stopPropagation() {} });
  let menu = find(panel.render(), node => node.type?.name === 'IamLauncherMenu');
  assert.ok(menu);
  await menu.props.onSignOut({ stopPropagation() {} });
  menu = find(panel.render(), node => node.type?.name === 'IamLauncherMenu');
  assert.equal(menu.props.confirmSignOut, true);

  currentView = { state: 'signed-out', configured: true, signedIn: false, gatewayCredential: { state: 'unconfigured' } };
  await panel.tick();
  assert.equal(find(panel.render(), node => node.type?.name === 'IamLauncherMenu'), undefined);
});

test('launcher shows that model synchronization is underway and omits token refresh timings', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const view = {
    state: 'ready',
    configured: true,
    signedIn: true,
    principal: 'E1001',
    accessExpiresAt: new Date(Date.now() + 120000).toISOString(),
    gatewayCredential: { state: 'configured', deviceLabel: 'MacBook-Pro' },
    modelAccess: { state: 'loading', models: [{ id: 'corp-chat' }] },
  };
  const panel = await mountPanel(async () => Response.json(view), {
    componentId: 'forge-iam-launcher',
    componentProps: { wide: true },
  });
  t.after(() => panel.close());
  const text = panel.text(panel.render());
  assert.match(text, /已登录 · 模型同步中/);
  assert.doesNotMatch(text, /AI 服务已就绪/);

  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
  };
  find(panel.render(), node => node.type === 'button' && node.props.className === 'fiam-launcher-btn').props.onClick({ stopPropagation() {} });
  const menu = find(panel.render(), node => node.type?.name === 'IamLauncherMenu');
  assert.ok(menu);
  const menuText = panel.text(menu.type(menu.props));

  assert.doesNotMatch(menuText, /登录会话/);
  assert.doesNotMatch(menuText, /分钟后刷新/);
  assert.match(menuText, /企业账号已登录/);
  assert.match(menuText, /正在同步…/);
});

test('launcher names an unreachable sign-in and an empty-catalogue sync failure', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const base = { configured: true, signedIn: true, principal: 'E1001', gatewayCredential: { state: 'configured' } };
  const unreachable = await mountPanel(async () => Response.json({ ...base, state: 'unreachable' }), {
    componentId: 'forge-iam-launcher', componentProps: { wide: true },
  });
  t.after(() => unreachable.close());
  assert.match(unreachable.text(unreachable.render()), /连接登录受阻/);

  const failing = await mountPanel(async () => Response.json({
    ...base, state: 'ready',
    modelAccess: { state: 'error', error: 'ENTERPRISE_GATEWAY_UNAVAILABLE', models: [] },
  }), { componentId: 'forge-iam-launcher', componentProps: { wide: true } });
  t.after(() => failing.close());
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
  };
  const text = failing.text(failing.render());
  assert.match(text, /模型同步异常/);
  find(failing.render(), node => node.type === 'button' && node.props.className === 'fiam-launcher-btn').props.onClick({ stopPropagation() {} });
  const menu = find(failing.render(), node => node.type?.name === 'IamLauncherMenu');
  assert.match(failing.text(menu.type(menu.props)), /同步异常/);
});

test('launcher sign-out clears the cached catalogue for that person', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const key = 'forge-iam.cached-models.v2:E1001:https://gateway.corp.example/v1';
  const view = {
    state: 'ready', configured: true, signedIn: true, principal: 'E1001',
    gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gateway.corp.example/v1' },
    modelAccess: { configured: true, state: 'ready', models: [{ id: 'corp-chat' }] },
  };
  const panel = await mountPanel(async (path) => {
    if (path === '/api/forge-iam/sign-out') {
      return Response.json({ view: { state: 'signed-out', configured: true, signedIn: false } });
    }
    return Response.json(view);
  }, {
    storage: { [key]: JSON.stringify([{ id: 'corp-chat' }]) },
    componentId: 'forge-iam-launcher', componentProps: { wide: true },
  });
  t.after(() => panel.close());
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
  };
  find(panel.render(), node => node.type === 'button' && node.props.className === 'fiam-launcher-btn').props.onClick({ stopPropagation() { } });
  let menu = find(panel.render(), node => node.type?.name === 'IamLauncherMenu');
  await menu.props.onSignOut({ stopPropagation() { } });
  menu = find(panel.render(), node => node.type?.name === 'IamLauncherMenu');
  await menu.props.onSignOut({ stopPropagation() { } });
  // The shortcut people actually use must leave no other identity's list behind.
  assert.equal(panel.storage.has(key), false);
});

test('launcher exposes frozen versioned window.__heluoDesktopCommand contract and cleans it up on unmount', async (t) => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  let opened = 0;
  const panel = await mountPanel(async () => Response.json({ state: 'ready', principal: 'E1001' }), {
    componentId: 'forge-iam-launcher',
    componentProps: { wide: true, openSettings: () => { opened += 1; } },
  });
  t.after(() => panel.close());

  const bridge = panel.window.__heluoDesktopCommand;
  assert.ok(bridge, 'window.__heluoDesktopCommand is registered while IamLauncher is mounted');
  assert.equal(Object.isFrozen(bridge), true, 'desktop command contract object is frozen');
  assert.equal(bridge.version, 1);
  const result = bridge.openSettings();
  assert.equal(result.ok, true);
  assert.equal(result.version, 1);
  assert.equal(opened, 1);

  panel.close();
  assert.equal(panel.window.__heluoDesktopCommand, undefined, 'desktop command contract is cleaned up on unmount');
});
