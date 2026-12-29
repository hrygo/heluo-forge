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

test('launcher omits diagnostics/guard/pill clutter and supports D1 sign-out while Panel keeps diagnostics', () => {
  assert.doesNotMatch(clientSource, /fiam-launcher-zodiac-pill/);
  assert.doesNotMatch(clientSource, /小原守护 ·/);
  assert.doesNotMatch(clientSource, /复制排障诊断信息/);
  assert.match(clientSource, /const copyDiagnostic = \(\) => copyText\(JSON\.stringify\(diagnosticSnapshot\(state\)\)\);/);
  assert.match(clientSource, /clipboard\.writeText\(/);
  assert.match(clientSource, /postJson\(['"]\/api\/forge-iam\/sign-out['"]\)/);
});


test('Panel diagnostics exclude account identifiers, URLs and device labels', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  let copied;
  const view = {
    state: 'ready', configured: true, signedIn: true, subject: 'private-person', issuer: 'https://private.example',
    gatewayCredential: { state: 'configured', deviceLabel: 'private-device' },
    error: 'IAM_DISCOVERY_FAILED',
  };
  const panel = await mountPanel(async () => new Response(JSON.stringify(view), {
    status: 503,
    headers: { 'content-type': 'application/json' },
  }), {
    componentId: 'forge-iam',
    navigator: { clipboard: { writeText: async text => { copied = text; } } },
  });
  t.after(() => panel.close());
  const copyBtn = panel.findButton(panel.render(), '复制问题信息');
  assert.ok(copyBtn, 'Panel error state should expose copy diagnostics button');
  await copyBtn.props.onClick();
  assert.ok(copied, 'diagnostic payload should be copied');
  assert.doesNotMatch(copied, /private-person|private.example|private-device/);
  assert.equal(JSON.parse(copied).pagePhase, 'error');
});

test('a new launcher notice keeps its full display time after a previous avatar update', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
  };
  const findAll = (node, predicate, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (predicate(node)) out.push(node);
    for (const child of node.children ?? []) findAll(child, predicate, out);
    return out;
  };
  const panel = await mountPanel(async () => Response.json({ state: 'ready', principal: 'E90210' }), {
    componentId: 'forge-iam-launcher', componentProps: { wide: true },
  });
  t.after(() => panel.close());
  const launcher = find(panel.render(), node => node?.props?.className === 'fiam-launcher-btn');
  const menu = () => find(panel.render(), node => node?.type?.name === 'IamLauncherMenu');
  launcher.props.onClick({ stopPropagation() {} });
  find(menu().type(menu().props), n => n.type === 'button' && panel.text(n).includes('设置头像')).props.onClick();

  const options = findAll(menu().type(menu().props), n => n.type === 'button' && String(n.props?.className || '').includes('fiam-avatar-option'));
  const otherOption = options.find(opt => !opt.props['aria-pressed']);
  assert.ok(otherOption);
  otherOption.props.onClick();
  assert.equal(menu().props.notice, '头像已更新');

  panel.advanceTime(1200);
  const resetBtn = find(menu().type(menu().props), n => n.type === 'button' && n.props?.['aria-label'] === '恢复默认');
  assert.ok(resetBtn);
  resetBtn.props.onClick();
  assert.equal(menu().props.notice, '已恢复默认头像');
  panel.advanceTime(1000);
  assert.equal(menu().props.notice, '已恢复默认头像');
  panel.advanceTime(800);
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
  test(`the ${wide ? 'wide' : 'collapsed'} account launcher renders a zodiac SVG avatar and layered settings card`, async t => {
    const { mountPanel } = await import('./support/client-panel.mjs');
    const panel = await mountPanel(async () => Response.json({
      state: 'ready', principal: 'E90210', gatewayCredential: { state: 'unconfigured' },
    }), { componentId: 'forge-iam-launcher', componentProps: { wide } });
    t.after(() => panel.close());
    const main = panel.render().children.find((node) => node?.props?.className === 'fiam-launcher-btn');
    assert.match(main.props['aria-label'], /E90210.*已登录/u);
    const [launcherAvatar] = main.children[0].children;
    assert.equal(typeof launcherAvatar?.type, 'function', 'the launcher renders a zodiac SVG avatar');
    const launcherSvg = launcherAvatar.type(launcherAvatar.props);
    assert.equal(launcherSvg.type, 'svg');
    assert.equal(launcherSvg.props.viewBox, '0 0 64 64');
    assert.match(launcherSvg.props.className, /\bfiam-mosaic-avatar\b/u);
    assert.ok(launcherSvg.children.length > 8, 'zodiac SVG renders layered vector artwork');
    assert.equal(launcherSvg.children[0].type, 'defs');

    main.props.onClick({ stopPropagation() {} });
    const menu = panel.render().children.find((node) => node?.type?.name === 'IamLauncherMenu');
    const menuTree = menu.type(menu.props);
    const header = menuTree.children.find((node) => node?.props?.className === 'fiam-launcher-menu-header');
    assert.ok(header.children.some((child) => child?.props?.className === 'fiam-launcher-menu-userinfo'));
    assert.ok(header.children.some((child) => child?.props?.className === 'fiam-launcher-header-avatar-btn'));
    assert.match(panel.text(header), /E90210.*企业账号已登录/u);
    assert.doesNotMatch(panel.text(menuTree), /马赛克/u, 'UI copy must not expose internal mosaic terminology');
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
  const toggleBtn = find(menuTree, (n) => n.type === 'button' && panel.text(n).includes('设置头像'));
  assert.ok(toggleBtn, 'menu should include set avatar button');
  toggleBtn.props.onClick();

  menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
  menuTree = menuEl.type(menuEl.props);
  assert.doesNotMatch(panel.text(menuTree), /马赛克/u, 'expanded avatar picker must not expose mosaic text');
  const options = findAll(menuTree, (n) => n.type === 'button' && String(n.props?.className || '').includes('fiam-avatar-option'));
  assert.equal(options.length, 12, 'avatar picker should render 12 zodiac presets');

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
  const randomBtn = find(menuTree, (n) => n.type === 'button' && n.props?.['aria-label'] === '随机换一个');
  assert.ok(randomBtn);
  assert.equal(panel.text(randomBtn), '随机');
  randomBtn.props.onClick();
  const randomId = currentAvatarId();
  assert.match(randomId, /^seed:[0-9a-f]+$/u);
  assert.equal(JSON.parse(panel.storage.get('forge-iam.user-avatar.v1')).E90210, randomId);

  // Restore default
  menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
  menuTree = menuEl.type(menuEl.props);
  const resetBtn = find(menuTree, (n) => n.type === 'button' && n.props?.['aria-label'] === '恢复默认');
  assert.ok(resetBtn);
  assert.equal(panel.text(resetBtn), '默认');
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
    const toggleBtn = find(menuTree, (n) => n.type === 'button' && panel.text(n).includes('设置头像'));
    toggleBtn.props.onClick();
  };
  const getMenuTree = () => {
    const menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
    return menuEl.type(menuEl.props);
  };

  openPicker();

  // Default state disables reset button and displays compact caption row with hover preview
  let menuTree = getMenuTree();
  const captionRow = find(menuTree, (n) => n.props?.className === 'fiam-avatar-caption-row');
  assert.ok(captionRow, 'compact picker should render caption row');
  const initialResetBtn = find(menuTree, (n) => n.type === 'button' && n.props?.['aria-label'] === '恢复默认');
  assert.equal(initialResetBtn.props.disabled, true);
  assert.equal(panel.text(initialResetBtn), '默认');
  const initialAvatarId = renderAvatar().props['data-avatar-id'];
  const hoveredOption = find(menuTree, (n) => n.type === 'button' && String(n.props?.className || '').includes('fiam-avatar-option') && !n.props['aria-pressed']);
  const hoveredLabel = String(hoveredOption.props['aria-label']).replace(/^选择头像：/u, '');
  hoveredOption.props.onMouseEnter();
  assert.match(panel.text(find(getMenuTree(), (n) => n.props?.className === 'fiam-avatar-caption-row')), new RegExp(hoveredLabel));
  assert.equal(renderAvatar().props['data-avatar-id'], initialAvatarId, 'hovering must not persist or change active avatar');
  hoveredOption.props.onMouseLeave();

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
  assert.match(panel.text(find(menuTree, (n) => n.props?.className === 'fiam-avatar-caption-row')), /自定义图片.*自定义/u);
  const replaceBtn = find(menuTree, (n) => n.type === 'button' && n.props?.['aria-label'] === '更换自定义图片');
  assert.ok(replaceBtn);
  assert.equal(panel.text(replaceBtn), '更换');
  assert.equal(find(menuTree, (n) => n.type === 'button' && n.props?.['aria-label'] === '恢复默认').props.disabled, false);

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
  find(menuTree, (n) => n.type === 'button' && n.props?.['aria-label'] === '恢复默认').props.onClick();
  assert.equal(renderAvatar().type, 'svg');
  assert.equal(JSON.parse(panel.storage.get('forge-iam.user-avatar.v1')).E90210, undefined);
});

test('launcher keeps the previous avatar and reports an error when persistence fails', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const found = find(child, predicate);
      if (found) return found;
    }
    return undefined;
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

  const renderMain = () => find(panel.render(), (n) => n.props?.className === 'fiam-launcher-btn');
  const renderAvatar = () => {
    const [avatarEl] = renderMain().children[0].children;
    return avatarEl.type(avatarEl.props);
  };
  const menuTree = () => {
    const menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
    return menuEl.type(menuEl.props);
  };
  const openPicker = () => {
    renderMain().props.onClick({ stopPropagation() {} });
    const toggle = find(menuTree(), (n) => n.type === 'button' && panel.text(n).includes('设置头像'));
    toggle.props.onClick();
  };

  openPicker();
  const options = findAll(menuTree(), (n) => n.type === 'button' && String(n.props?.className || '').includes('fiam-avatar-option'));
  const before = renderAvatar().props['data-avatar-id'];
  const target = options.find((option) => !option.props['aria-pressed']);
  assert.ok(target, 'an inactive preset should be available');

  const originalSetItem = panel.window.localStorage.setItem;
  panel.window.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  target.props.onClick();

  const tree = menuTree();
  assert.match(panel.text(find(tree, (n) => n.props?.role === 'alert')), /本地存储空间不足，头像保存失败/u);
  const notices = findAll(tree, (n) => String(n.props?.className || '').includes('fiam-notice'));
  assert.equal(notices.length, 1);
  assert.match(panel.text(notices[0]), /本地存储空间不足，头像保存失败/u);
  assert.doesNotMatch(panel.text(notices[0]), /头像已更新|已设为自定义头像|已恢复默认头像/u);
  assert.match(String(notices[0].props.className), /\bfiam-notice-warn\b/u);
  assert.equal(renderAvatar().props['data-avatar-id'], before);
  assert.equal(panel.storage.has('forge-iam.user-avatar.v1'), false);

  // Also verify persistence failure on custom upload keeps state unchanged and avoids false success
  const validPngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  panel.window.FileReader = class MockFileReader {
    readAsDataURL(file) {
      this.result = file.__dataUrl;
      queueMicrotask(() => this.onload?.());
    }
  };
  find(menuTree(), (n) => n.type === 'input' && n.props?.type === 'file').props.onChange({
    target: { value: 'fail.png', files: [{ name: 'fail.png', type: 'image/png', size: 1024, __dataUrl: validPngDataUrl }] },
  });
  await new Promise(setImmediate);
  const uploadFailTree = menuTree();
  assert.match(panel.text(find(uploadFailTree, (n) => n.props?.role === 'alert')), /本地存储空间不足，头像保存失败/u);
  const uploadNotices = findAll(uploadFailTree, (n) => String(n.props?.className || '').includes('fiam-notice'));
  assert.doesNotMatch(panel.text(uploadNotices[0]), /已设为自定义头像|头像已更新/u);
  assert.equal(renderAvatar().props['data-avatar-id'], before);
  assert.equal(panel.storage.has('forge-iam.user-avatar.v1'), false);

  // Once storage recovers, retrying succeeds and clears the prior error alert
  panel.window.localStorage.setItem = originalSetItem;
  target.props.onClick();
  const recoveredTree = menuTree();
  assert.equal(find(recoveredTree, (n) => n.props?.role === 'alert'), undefined);
  assert.notEqual(renderAvatar().props['data-avatar-id'], before);
  assert.equal(
    JSON.parse(panel.storage.get('forge-iam.user-avatar.v1')).E90210,
    `preset:${renderAvatar().props['data-avatar-id']}`,
  );
});

test('launcher restores persisted avatar on remount and preserves other accounts', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const found = find(child, predicate);
      if (found) return found;
    }
    return undefined;
  };
  const findAll = (node, predicate, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (predicate(node)) out.push(node);
    for (const child of node.children ?? []) findAll(child, predicate, out);
    return out;
  };
  const panel = await mountPanel(async () => Response.json({
    state: 'ready', principal: 'E90210', gatewayCredential: { state: 'configured' },
  }), {
    componentId: 'forge-iam-launcher',
    componentProps: { wide: true },
    storage: {
      'forge-iam.user-avatar.v1': JSON.stringify({ E90210: 'preset:snake', E90211: 'preset:pig' }),
    },
  });
  t.after(() => panel.close());

  const renderMain = () => find(panel.render(), (n) => n.props?.className === 'fiam-launcher-btn');
  const renderAvatar = () => {
    const [avatarEl] = renderMain().children[0].children;
    return avatarEl.type(avatarEl.props);
  };
  const menuTree = () => {
    const menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
    return menuEl.type(menuEl.props);
  };

  assert.equal(renderAvatar().props['data-avatar-id'], 'snake');
  renderMain().props.onClick({ stopPropagation() {} });
  find(menuTree(), (n) => n.type === 'button' && panel.text(n).includes('设置头像')).props.onClick();
  const options = findAll(menuTree(), (n) => n.type === 'button' && String(n.props?.className || '').includes('fiam-avatar-option'));
  const target = options.find((option) => !option.props['aria-pressed']);
  target.props.onClick();

  const saved = JSON.parse(panel.storage.get('forge-iam.user-avatar.v1'));
  assert.equal(saved.E90210, `preset:${renderAvatar().props['data-avatar-id']}`);
  assert.equal(saved.E90211, 'preset:pig');
});

test('launcher locks avatar writes while an upload is in flight', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const found = find(child, predicate);
      if (found) return found;
    }
    return undefined;
  };
  const findAll = (node, predicate, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (predicate(node)) out.push(node);
    for (const child of node.children ?? []) findAll(child, predicate, out);
    return out;
  };
  const validPngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const panel = await mountPanel(async () => Response.json({
    state: 'ready', principal: 'E90210', gatewayCredential: { state: 'configured' },
  }), { componentId: 'forge-iam-launcher', componentProps: { wide: true } });
  t.after(() => panel.close());

  const pendingReaders = [];
  panel.window.FileReader = class PendingFileReader {
    readAsDataURL(file) {
      this.result = file.__dataUrl;
      pendingReaders.push(() => this.onload?.());
    }
  };
  const renderMain = () => find(panel.render(), (n) => n.props?.className === 'fiam-launcher-btn');
  const renderAvatar = () => {
    const [avatarEl] = renderMain().children[0].children;
    return avatarEl.type(avatarEl.props);
  };
  const menuTree = () => {
    const menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
    return menuEl.type(menuEl.props);
  };

  renderMain().props.onClick({ stopPropagation() {} });
  find(menuTree(), (n) => n.type === 'button' && panel.text(n).includes('设置头像')).props.onClick();
  const input = find(menuTree(), (n) => n.type === 'input' && n.props?.type === 'file');
  input.props.onChange({
    target: { value: 'first.png', files: [{ name: 'first.png', type: 'image/png', size: 1024, __dataUrl: validPngDataUrl }] },
  });

  const busyTree = menuTree();
  const options = findAll(busyTree, (n) => n.type === 'button' && String(n.props?.className || '').includes('fiam-avatar-option'));
  assert.ok(options.every((option) => option.props.disabled === true), 'preset buttons must lock during upload');
  assert.equal(find(busyTree, (n) => n.type === 'button' && n.props?.['aria-label'] === '随机换一个').props.disabled, true);
  assert.equal(find(busyTree, (n) => n.type === 'button' && n.props?.['aria-label'] === '恢复默认').props.disabled, true);
  assert.equal(find(busyTree, (n) => n.type === 'input' && n.props?.type === 'file').props.disabled, true);

  const inactiveOption = options.find((option) => !option.props['aria-pressed']);
  assert.equal(inactiveOption.props.onClick(), false);
  const picker = find(busyTree, (n) => String(n.props?.className || '').includes('fiam-avatar-picker'));
  picker.props.onDrop({
    preventDefault() {}, stopPropagation() {},
    dataTransfer: { files: [{ name: 'second.png', type: 'image/png', size: 512, __dataUrl: validPngDataUrl }] },
  });
  find(busyTree, (n) => n.type === 'input' && n.props?.type === 'file').props.onChange({
    target: { value: 'second.png', files: [{ name: 'second.png', type: 'image/png', size: 512, __dataUrl: validPngDataUrl }] },
  });
  assert.equal(pendingReaders.length, 1, 'only the first upload may start');
  assert.equal(panel.storage.has('forge-iam.user-avatar.v1'), false);

  pendingReaders.shift()();
  await new Promise(setImmediate);
  assert.equal(renderAvatar().type, 'img');
  assert.equal(JSON.parse(panel.storage.get('forge-iam.user-avatar.v1')).E90210, `custom:${validPngDataUrl}`);
  assert.equal(find(menuTree(), (n) => n.type === 'input' && n.props?.type === 'file').props.disabled, false);
});

test('launcher resizes uploaded avatar images through canvas before persisting', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const found = find(child, predicate);
      if (found) return found;
    }
    return undefined;
  };
  const sourcePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const resizedWebp = 'data:image/webp;base64,UklGRg==';
  const panel = await mountPanel(async () => Response.json({
    state: 'ready', principal: 'E90210', gatewayCredential: { state: 'configured' },
  }), { componentId: 'forge-iam-launcher', componentProps: { wide: true } });
  t.after(() => panel.close());

  let drawArgs = null;
  panel.window.FileReader = class MockFileReader {
    readAsDataURL(file) {
      this.result = file.__dataUrl;
      queueMicrotask(() => this.onload?.());
    }
  };
  panel.window.Image = class MockImage {
    set src(value) {
      this._src = value;
      this.naturalWidth = 200;
      this.naturalHeight = 100;
      queueMicrotask(() => this.onload?.());
    }
  };
  panel.window.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            imageSmoothingEnabled: false,
            imageSmoothingQuality: '',
            drawImage(...args) { drawArgs = args; },
          };
        },
        toDataURL(type) {
          return type === 'image/webp' ? resizedWebp : 'data:text/plain;base64,AA==';
        },
      };
    },
  };

  const renderMain = () => find(panel.render(), (n) => n.props?.className === 'fiam-launcher-btn');
  const menuTree = () => {
    const menuEl = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
    return menuEl.type(menuEl.props);
  };
  renderMain().props.onClick({ stopPropagation() {} });
  find(menuTree(), (n) => n.type === 'button' && panel.text(n).includes('设置头像')).props.onClick();
  find(menuTree(), (n) => n.type === 'input' && n.props?.type === 'file').props.onChange({
    target: { value: 'photo.png', files: [{ name: 'photo.png', type: 'image/png', size: 2048, __dataUrl: sourcePng }] },
  });
  await new Promise(setImmediate);
  await new Promise(setImmediate);

  assert.ok(drawArgs, 'the upload should run through canvas resize');
  assert.deepEqual(drawArgs.slice(1), [50, 0, 100, 100, 0, 0, 128, 128]);
  const [avatarEl] = renderMain().children[0].children;
  const avatar = avatarEl.type(avatarEl.props);
  assert.equal(avatar.props.src, resizedWebp);
  assert.equal(JSON.parse(panel.storage.get('forge-iam.user-avatar.v1')).E90210, `custom:${resizedWebp}`);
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
  assert.doesNotMatch(menuText, /网关凭证|企业模型/);
  assert.match(menuText, /企业账号已登录/);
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
  assert.doesNotMatch(failing.text(menu.type(menu.props)), /网关凭证|企业模型/);
});

test('all 12 zodiac SVG avatars render unique React keys and distinct auspicious short/long names', async t => {
  const { mountPanel } = await import('./support/client-panel.mjs');
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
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

  find(panel.render(), (n) => n.props?.className === 'fiam-launcher-btn').props.onClick({ stopPropagation() {} });
  let menuTree = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
  menuTree = menuTree.type(menuTree.props);
  find(menuTree, (n) => n.type === 'button' && panel.text(n).includes('设置头像')).props.onClick();
  menuTree = find(panel.render(), (n) => n.type?.name === 'IamLauncherMenu');
  menuTree = menuTree.type(menuTree.props);

  const options = findAll(menuTree, (n) => n.type === 'button' && String(n.props?.className || '').includes('fiam-avatar-option'));
  assert.equal(options.length, 12);

  const prefixes = new Set();
  const suffixes = new Set();
  for (const opt of options) {
    const [avatarEl] = opt.children;
    const svg = avatarEl.type(avatarEl.props);
    assert.equal(svg.type, 'svg');
    assert.match(String(svg.props.key), /^zodiac-[a-z]+$/u, 'each zodiac svg must carry a unique key');
    const childKeys = svg.children.map((child) => child?.props?.key);
    assert.equal(childKeys.filter(Boolean).length, childKeys.length, 'every svg child must have a key');
    assert.equal(new Set(childKeys).size, childKeys.length, `zodiac ${svg.props['data-avatar-id']} has duplicate child keys`);

    const shortName = String(opt.props['data-zodiac-short'] || '');
    const fullLabel = String(opt.props['aria-label']).replace(/^选择头像：/u, '');
    assert.equal(shortName.length, 2);
    assert.equal(fullLabel.length, 4);
    assert.ok(fullLabel.startsWith(shortName));
    prefixes.add(shortName[0]);
    suffixes.add(fullLabel.slice(2));
  }
  assert.equal(prefixes.size, 12, 'all 12 zodiac short names should have distinct prefixes');
  assert.equal(suffixes.size, 12, 'all 12 zodiac long names should have distinct suffixes');
});

test('launcher menu uses fixed viewport positioning, 248px sidebar default width, 6x2 grid, and portal escape', () => {
  const menuBlockStart = clientSource.indexOf('.fiam-launcher-menu {');
  assert.ok(menuBlockStart > 0);
  const menuBlock = clientSource.slice(menuBlockStart, clientSource.indexOf('}', menuBlockStart));
  assert.match(menuBlock, /position:\s*fixed;/);
  assert.match(menuBlock, /width:\s*248px;/);
  assert.match(menuBlock, /overflow-y:\s*auto;/);
  assert.match(menuBlock, /overflow-x:\s*hidden;/);
  const gridStart = clientSource.indexOf('.fiam-avatar-grid {');
  assert.ok(gridStart > 0);
  const gridBlock = clientSource.slice(gridStart, clientSource.indexOf('}', gridStart));
  assert.match(gridBlock, /grid-template-columns:\s*repeat\(6,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(clientSource, /createPortal/);
});

test('launcher menu tracks bottom launcher width via ResizeObserver and clamps collapsed rail mode to 248px', async (t) => {
  const { runInNewContext } = await import('node:vm');
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) { const found = find(child, predicate); if (found) return found; }
  };
  const createRunner = async (wide, initialRect) => {
    const cells = [];
    const effectRecords = [];
    const pendingEffects = [];
    const observers = [];
    const timers = new Map();
    const timeouts = new Map();
    let currentRect = initialRect;
    let cursor = 0;
    let nextTimer = 0;
    let Launcher;
    const depsEqual = (prev, next) => Array.isArray(prev) && Array.isArray(next)
      && prev.length === next.length && prev.every((v, i) => Object.is(v, next[i]));
    const React = {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useState(initial) {
        const index = cursor++;
        if (!(index in cells)) cells[index] = typeof initial === 'function' ? initial() : initial;
        return [cells[index], (next) => { cells[index] = typeof next === 'function' ? next(cells[index]) : next; }];
      },
      useRef(initial) {
        const index = cursor++;
        if (!(index in cells)) cells[index] = { current: initial };
        return cells[index];
      },
      useMemo(create) { cursor++; return create(); },
      useCallback(fn) { cursor++; return fn; },
      useEffect(fn, deps) {
        const index = cursor++;
        const record = effectRecords[index];
        if (!record || !depsEqual(record.deps, deps)) {
          pendingEffects.push({ index, fn, deps });
        }
      },
    };
    class MockResizeObserver {
      constructor(cb) { this.cb = cb; this.disconnected = false; this.observed = null; observers.push(this); }
      observe(el) { this.observed = el; }
      disconnect() { this.disconnected = true; }
    }
    const persisted = new Map();
    const localStorage = {
      get length() { return persisted.size; },
      key: i => [...persisted.keys()][i] ?? null,
      getItem: k => persisted.has(k) ? persisted.get(k) : null,
      setItem: (k, v) => persisted.set(k, String(v)),
      removeItem: k => persisted.delete(k),
    };
    const doc = { addEventListener() {}, removeEventListener() {} };
    const win = {
      innerWidth: 1280,
      innerHeight: 800,
      localStorage,
      AbortSignal: globalThis.AbortSignal,
      location: { assign() {} },
      addEventListener() {},
      removeEventListener() {},
      __ModuleLoader__: {
        load(def) {
          const plugin = def.factory(() => React);
          plugin.apply({
            slots: {
              inject(_name, register) { register(); },
              register(options, component) {
                if (options.id === 'forge-iam-launcher') Launcher = component;
                return () => {};
              },
            },
          });
        },
      },
    };
    runInNewContext(clientSource, {
      window: win,
      document: doc,
      ResizeObserver: MockResizeObserver,
      AbortController,
      fetch: async () => Response.json({ state: 'ready', principal: 'E90210', gatewayCredential: { state: 'configured' } }),
      setTimeout: (fn) => { const id = ++nextTimer; timeouts.set(id, fn); return id; },
      clearTimeout: (id) => timeouts.delete(id),
      setInterval: (fn) => { const id = ++nextTimer; timers.set(id, fn); return id; },
      clearInterval: (id) => timers.delete(id),
    });
    assert.ok(Launcher);
    const render = () => {
      cursor = 0;
      const tree = Launcher({ wide });
      if (tree?.props?.ref && !tree.props.ref.current) {
        tree.props.ref.current = { getBoundingClientRect: () => currentRect, contains: () => false };
      }
      while (pendingEffects.length > 0) {
        const entry = pendingEffects.shift();
        effectRecords[entry.index]?.cleanup?.();
        const cleanup = entry.fn();
        effectRecords[entry.index] = { deps: entry.deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
      }
      return tree;
    };
    render();
    await new Promise(setImmediate);
    render();
    return {
      render,
      observers,
      setRect(next) { currentRect = next; },
      close() {
        for (const rec of effectRecords) rec?.cleanup?.();
        assert.equal(timers.size, 0);
      },
    };
  };

  const wideRunner = await createRunner(true, { left: 6, top: 720, right: 254, bottom: 768, width: 248 });
  t.after(() => wideRunner.close());
  find(wideRunner.render(), (n) => n.props?.className === 'fiam-launcher-btn').props.onClick({ stopPropagation() {} });
  wideRunner.render();
  const wideMenu = find(wideRunner.render(), (n) => n.type?.name === 'IamLauncherMenu');
  assert.equal(wideMenu.props.menuStyle.width, 248);
  assert.equal(wideMenu.props.menuStyle.left, 6);
  assert.equal(wideMenu.props.menuStyle.bottom, 88);
  assert.equal(wideRunner.observers.length, 1);

  wideRunner.setRect({ left: 6, top: 720, right: 274, bottom: 768, width: 268 });
  wideRunner.observers[0].cb();
  const resizedMenu = find(wideRunner.render(), (n) => n.type?.name === 'IamLauncherMenu');
  assert.equal(resizedMenu.props.menuStyle.width, 268);
  assert.equal(resizedMenu.props.menuStyle.left, 6);

  find(wideRunner.render(), (n) => n.props?.className === 'fiam-launcher-btn').props.onClick({ stopPropagation() {} });
  wideRunner.render();
  assert.equal(wideRunner.observers[0].disconnected, true);

  const railRunner = await createRunner(false, { left: 8, top: 720, right: 56, bottom: 768, width: 48 });
  t.after(() => railRunner.close());
  find(railRunner.render(), (n) => n.props?.className === 'fiam-launcher-btn').props.onClick({ stopPropagation() {} });
  railRunner.render();
  const railMenu = find(railRunner.render(), (n) => n.type?.name === 'IamLauncherMenu');
  assert.equal(railMenu.props.menuStyle.width, 248);
  assert.equal(railMenu.props.menuStyle.left, 66);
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
