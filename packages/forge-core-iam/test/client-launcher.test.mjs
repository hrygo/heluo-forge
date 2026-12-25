import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

test('client declares settings.launcher injection and registration', () => {
  assert.match(clientSource, /ctx\.slots\.inject\(['"]settings\.launcher['"]/);
  assert.match(clientSource, /name:\s*['"]settings\.launcher['"]/);
  assert.match(clientSource, /id:\s*['"]forge-iam-launcher['"]/);
});

test('client contains IamLauncher component and mosaic SVG avatar renderer', () => {
  assert.match(clientSource, /function IamLauncher\(/);
  assert.match(clientSource, /fiam-launcher/);
  assert.match(clientSource, /function UserMosaicAvatar\(/);
  assert.match(clientSource, /MOSAIC_AVATAR_PRESETS/);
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
  test(`the ${wide ? 'wide' : 'collapsed'} account launcher renders a mosaic SVG avatar and omits the menu header avatar`, async t => {
    const { mountPanel } = await import('./support/client-panel.mjs');
    const panel = await mountPanel(async () => Response.json({
      state: 'ready', principal: 'E90210', gatewayCredential: { state: 'unconfigured' },
    }), { componentId: 'forge-iam-launcher', componentProps: { wide } });
    t.after(() => panel.close());
    const main = panel.render().children.find((node) => node?.props?.className === 'fiam-launcher-btn');
    assert.match(main.props['aria-label'], /E90210.*已登录/u);
    const [launcherAvatar] = main.children[0].children;
    assert.equal(typeof launcherAvatar?.type, 'function', 'the launcher renders a mosaic SVG avatar');
    const launcherSvg = launcherAvatar.type(launcherAvatar.props);
    assert.equal(launcherSvg.type, 'svg');
    assert.equal(launcherSvg.props.className, 'fiam-mosaic-avatar');
    assert.ok(launcherSvg.children.length > 5, 'mosaic SVG renders background and mosaic tile rects');
    assert.ok(launcherSvg.children.every((child) => child.type === 'rect'));

    main.props.onClick({ stopPropagation() {} });
    const menu = panel.render().children.find((node) => node?.type?.name === 'IamLauncherMenu');
    const menuTree = menu.type(menu.props);
    const header = menuTree.children.find((node) => node?.props?.className === 'fiam-launcher-menu-header');
    assert.equal(header.children.length, 1, 'menu header omits the duplicate avatar block');
    assert.equal(header.children[0].props.className, 'fiam-launcher-menu-userinfo');
    assert.match(panel.text(header), /E90210.*企业账号已登录/u);
  });
}

test('launcher supports selecting preset mosaic avatars, randomizing, and restoring default with persistence', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const found = find(child, predicate);
      if (found) return found;
    }
  };
  const findAll = (node, predicate, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (predicate(node)) out.push(node);
    for (const child of node.children ?? []) findAll(child, predicate, out);
    return out;
  };

  const panel = await mountPanel(async () => Response.json({
    state: 'ready', principal: 'E90210', gatewayCredential: { state: 'configured' },
  }), { componentId: 'forge-iam-launcher', componentProps: { wide: true } });
  t.after(() => panel.close());

  const currentAvatarId = () => {
    const main = find(panel.render(), (n) => n.props?.className === 'fiam-launcher-btn');
    const [avatarEl] = main.children[0].children;
    return avatarEl.type(avatarEl.props).props['data-avatar-id'];
  };
  const defaultId = currentAvatarId();
  assert.ok(defaultId, 'should assign a default mosaic avatar');

  // Open launcher menu and expand avatar picker
  find(panel.render(), (n) => n.props?.className === 'fiam-launcher-btn').props.onClick({ stopPropagation() {} });
  let menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
  let menuTree = menuEl.type(menuEl.props);
  const toggleBtn = find(menuTree, (n) => n.type === 'button' && panel.text(n).includes('更换用户头像'));
  assert.ok(toggleBtn, 'menu should include change user avatar button');
  toggleBtn.props.onClick();

  menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
  menuTree = menuEl.type(menuEl.props);
  const options = findAll(menuTree, (n) => n.type === 'button' && String(n.props?.className || '').includes('fiam-avatar-option'));
  assert.equal(options.length, 8, 'avatar picker should render 8 preset mosaic options');

  // Select a different preset and confirm persistence
  const otherOption = options.find((opt) => !opt.props['aria-pressed']);
  assert.ok(otherOption);
  otherOption.props.onClick();
  const selectedId = currentAvatarId();
  assert.notEqual(selectedId, defaultId);
  assert.equal(JSON.parse(panel.storage.get('forge-iam.user-avatar.v1')).E90210, `preset:${selectedId}`);

  // Randomize avatar
  menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
  menuTree = menuEl.type(menuEl.props);
  const randomBtn = find(menuTree, (n) => n.type === 'button' && panel.text(n) === '随机换一个');
  assert.ok(randomBtn);
  randomBtn.props.onClick();
  const randomId = currentAvatarId();
  assert.match(randomId, /^seed:[0-9a-f]+$/u);
  assert.equal(JSON.parse(panel.storage.get('forge-iam.user-avatar.v1')).E90210, randomId);

  // Restore default
  menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
  menuTree = menuEl.type(menuEl.props);
  const resetBtn = find(menuTree, (n) => n.type === 'button' && panel.text(n) === '恢复默认');
  assert.ok(resetBtn);
  resetBtn.props.onClick();
  assert.equal(currentAvatarId(), defaultId);
  assert.equal(JSON.parse(panel.storage.get('forge-iam.user-avatar.v1')).E90210, undefined);
});

test('launcher supports uploading custom avatar images via file picker and drag-and-drop with validation', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const hit = find(child, predicate);
      if (hit) return hit;
    }
    return undefined;
  };
  const validPngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const panel = await mountPanel(async () => Response.json({
    state: 'ready', principal: 'E90210', gatewayCredential: { state: 'configured' },
  }), { componentId: 'forge-iam-launcher', componentProps: { wide: true } });
  t.after(() => panel.close());

  panel.window.FileReader = class MockFileReader {
    readAsDataURL(file) {
      this.result = file.__dataUrl;
      queueMicrotask(() => this.onload?.());
    }
  };

  const renderAvatar = () => {
    const main = find(panel.render(), (n) => n.props?.className === 'fiam-launcher-btn');
    const [avatarEl] = main.children[0].children;
    return avatarEl.type(avatarEl.props);
  };
  const openPicker = () => {
    const main = find(panel.render(), (n) => n.props?.className === 'fiam-launcher-btn');
    main.props.onClick({ stopPropagation() {} });
    let menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
    let menuTree = menuEl.type(menuEl.props);
    const toggleBtn = find(menuTree, (n) => n.type === 'button' && panel.text(n).includes('更换用户头像'));
    toggleBtn.props.onClick();
  };
  const getMenuTree = () => {
    const menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
    return menuEl.type(menuEl.props);
  };

  openPicker();

  // Default state disables reset button and displays preview bar
  let menuTree = getMenuTree();
  assert.ok(find(menuTree, (n) => n.props?.className === 'fiam-avatar-preview-bar'));
  const initialResetBtn = find(menuTree, (n) => n.type === 'button' && panel.text(n) === '恢复默认');
  assert.equal(initialResetBtn.props.disabled, true);

  // Reject unsupported SVG upload with inline alert
  const fileInput = find(menuTree, (n) => n.type === 'input' && n.props?.type === 'file');
  assert.ok(fileInput, 'avatar picker renders hidden file input');
  fileInput.props.onChange({
    target: { value: 'avatar.svg', files: [{ name: 'avatar.svg', type: 'image/svg+xml', size: 128, __dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }] },
  });
  await new Promise(setImmediate);
  menuTree = getMenuTree();
  const svgError = find(menuTree, (n) => n.props?.role === 'alert');
  assert.match(panel.text(svgError), /仅支持 PNG、JPG、WebP 或 GIF 格式图片/);
  assert.equal(renderAvatar().type, 'svg');

  // Reject oversized image (> 5 MB)
  fileInput.props.onChange({
    target: { value: 'huge.png', files: [{ name: 'huge.png', type: 'image/png', size: 6 * 1024 * 1024, __dataUrl: validPngDataUrl }] },
  });
  await new Promise(setImmediate);
  menuTree = getMenuTree();
  assert.match(panel.text(find(menuTree, (n) => n.props?.role === 'alert')), /5 MB 以内/);

  // Upload valid PNG via file input
  fileInput.props.onChange({
    target: { value: 'me.png', files: [{ name: 'me.png', type: 'image/png', size: 1024, __dataUrl: validPngDataUrl }] },
  });
  await new Promise(setImmediate);
  const customAvatar = renderAvatar();
  assert.equal(customAvatar.type, 'img');
  assert.equal(customAvatar.props['data-avatar-id'], 'custom');
  assert.match(customAvatar.props.className, /fiam-custom-avatar/);
  assert.equal(customAvatar.props.src, validPngDataUrl);
  assert.equal(JSON.parse(panel.storage.get('forge-iam.user-avatar.v1')).E90210, `custom:${validPngDataUrl}`);

  menuTree = getMenuTree();
  assert.match(panel.text(find(menuTree, (n) => n.props?.className === 'fiam-avatar-preview-bar')), /自定义图片.*自定义/u);
  assert.ok(find(menuTree, (n) => n.type === 'button' && panel.text(n) === '更换自定义图片'));
  assert.equal(find(menuTree, (n) => n.type === 'button' && panel.text(n) === '恢复默认').props.disabled, false);

  // Drag-and-drop highlight and drop upload
  const picker = find(menuTree, (n) => String(n.props?.className || '').includes('fiam-avatar-picker'));
  picker.props.onDragOver({ preventDefault() {}, stopPropagation() {} });
  menuTree = getMenuTree();
  const draggingPicker = find(menuTree, (n) => String(n.props?.className || '').includes('fiam-avatar-picker'));
  assert.match(draggingPicker.props.className, /is-drag-over/);
  draggingPicker.props.onDrop({
    preventDefault() {},
    stopPropagation() {},
    dataTransfer: { files: [{ name: 'drop.png', type: 'image/png', size: 512, __dataUrl: validPngDataUrl }] },
  });
  await new Promise(setImmediate);
  assert.equal(renderAvatar().type, 'img');

  // Restore default returns to mosaic SVG
  menuTree = getMenuTree();
  find(menuTree, (n) => n.type === 'button' && panel.text(n) === '恢复默认').props.onClick();
  assert.equal(renderAvatar().type, 'svg');
  assert.equal(JSON.parse(panel.storage.get('forge-iam.user-avatar.v1')).E90210, undefined);
});

test('launcher ignores unsafe stored custom avatar data URLs and falls back to mosaic SVG', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const panel = await mountPanel(async () => Response.json({
    state: 'ready', principal: 'E90210', gatewayCredential: { state: 'configured' },
  }), {
    componentId: 'forge-iam-launcher',
    componentProps: { wide: true },
    storage: {
      'forge-iam.user-avatar.v1': JSON.stringify({ E90210: 'custom:data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }),
    },
  });
  t.after(() => panel.close());
  const main = panel.render().children.find((n) => n?.props?.className === 'fiam-launcher-btn');
  const [avatarEl] = main.children[0].children;
  const rendered = avatarEl.type(avatarEl.props);
  assert.equal(rendered.type, 'svg');
  assert.notEqual(rendered.props['data-avatar-id'], 'custom');
});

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
