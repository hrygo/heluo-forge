import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { readClientSource } from './support/client-source.mjs';

// The pre-opened login window is the only user-visible surface between the
// click and the identity provider. These guards keep it from becoming a blank
// page: it must show progress, bound the wait, and fall back to this tab when
// the popup navigation is refused.
const source = readClientSource();

test('the login popup renders a visible status page instead of staying blank', () => {
  assert.match(source, /LOGIN_PLACEHOLDER/);
  assert.match(source, /正在打开企业登录/);
  assert.match(source, /function writeLoginMessage\(popup, title, detail = ''\)/);
  assert.match(source, /没有收到企业登录地址/);
});

test('the sign-in request is bounded and reports a timeout', () => {
  assert.match(source, /const SIGN_IN_TIMEOUT_MS = 15000;/);
  assert.match(source, /new AbortController\(\)/);
  assert.match(source, /IAM_REQUEST_TIMEOUT/);
  // Count every sign-in call first, then how many of them pass the timeout. A new
  // unbounded call site must make this guard fail; counting only the bounded form
  // (and asserting a fixed total) would silently accept an added bare call.
  const calls = source.match(/postJson\(\s*'\/api\/forge-iam\/sign-in'/gu) ?? [];
  const bounded = source.match(/postJson\(\s*'\/api\/forge-iam\/sign-in',\s*\{\s*timeoutMs: SIGN_IN_TIMEOUT_MS,?\s*\}\)/gu) ?? [];
  assert.ok(calls.length > 0, 'the client must call the sign-in endpoint');
  assert.equal(bounded.length, calls.length, 'every sign-in call site must pass the timeout');
});

test('a popup that never leaves about:blank falls back to this tab', () => {
  assert.match(source, /popup\.location\.href === 'about:blank'/);
  assert.match(source, /window\.location\.assign\(url\)/);
  assert.match(source, /}, 1500\);/);
});

test('only the dedicated login window is named, so the working tab is never closed', () => {
  // The callback page closes itself only when this name survived the round
  // trip. The popup fallback navigates the working tab instead, and that tab
  // must stay open, so the name is set on the popup path alone.
  assert.match(source, /popup\.name = 'dsh-iam-login'/);
  const open = source.indexOf('function openLoginWindow()');
  const navigate = source.indexOf('function navigateLoginWindow(');
  const nameAt = source.indexOf("popup.name = 'dsh-iam-login'");
  assert.ok(open > 0 && navigate > open && nameAt > open && nameAt < navigate,
    'the marker belongs to the popup-opening path, not to the fallback navigation');
  // The fallback keeps its own contract: it assigns the current tab and never
  // tries to close or rename it.
  assert.doesNotMatch(source, /window\.name\s*=/);
});

test('banner and onboarding expose an inline copy-link fallback via shared clipboard helper', async () => {
  assert.match(source, /async function writeClipboardText\(text\)/);
  const copyButtons = source.match(/onClick: copyLoginLink \}, '复制链接'/gu) ?? [];
  assert.equal(copyButtons.length, 2, 'banner and onboarding must both offer an inline copy-link button');

  const signedOutView = {
    state: 'signed-out',
    configured: true,
    signedIn: false,
    canSignIn: true,
    canSignOut: false,
    principal: null,
    error: null,
    gatewayCredential: { state: 'configured' },
  };
  const authUrl = 'https://iam.corp.example/authorize?state=test-state';
  const authView = { ...signedOutView, state: 'authenticating' };

  async function mountOverlay(slotId, clipboardImpl) {
    const cells = [];
    const effects = [];
    let cursor = 0;
    let Component;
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
    const windowObj = {
      navigator: clipboardImpl === undefined ? {} : { clipboard: clipboardImpl },
      open: () => null,
      location: { assign: () => {} },
      __ModuleLoader__: {
        load(definition) {
          const plugin = definition.factory(() => React);
          plugin.apply({
            slots: {
              inject(_name, register) { register(); },
              register(options, component) { if (options.id === slotId) Component = component; },
            },
          });
        },
      },
    };
    const fetchImpl = async (url) => {
      if (url.endsWith('/view') || url.endsWith('/status')) return { ok: true, status: 200, json: async () => signedOutView };
      if (url.endsWith('/onboarding')) return { ok: true, status: 200, json: async () => ({ seen: false }) };
      if (url.endsWith('/sign-in')) return { ok: true, status: 200, json: async () => ({ view: authView, authorizationUrl: authUrl }) };
      return { ok: true, status: 200, json: async () => ({}) };
    };
    runInNewContext(source, {
      window: windowObj,
      fetch: fetchImpl,
      AbortController,
      setTimeout,
      clearTimeout,
      setInterval: () => 0,
      clearInterval: () => {},
      console,
      URL,
      navigator: windowObj.navigator,
    });
    const render = () => { cursor = 0; return Component(); };
    const collectButtons = (node, out = []) => {
      if (!node || typeof node !== 'object') return out;
      if (Array.isArray(node)) { node.forEach((n) => collectButtons(n, out)); return out; }
      if (typeof node.type === 'function') return collectButtons(node.type(node.props), out);
      if (node.type === 'button') out.push(node);
      if (node.children) collectButtons(node.children, out);
      return out;
    };
    const textOf = (node) => {
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (!node || typeof node !== 'object') return '';
      if (Array.isArray(node)) return node.map(textOf).join('');
      if (typeof node.type === 'function') return textOf(node.type(node.props));
      return textOf(node.children);
    };
    render();
    for (const fn of effects) fn();
    await new Promise((resolve) => setTimeout(resolve, 20));
    let tree = render();
    const loginBtn = collectButtons(tree).find((b) => /登录/.test(textOf(b)));
    assert.ok(loginBtn, `${slotId} must render a login button`);
    await loginBtn.props.onClick();
    tree = render();
    const copyBtn = collectButtons(tree).find((b) => textOf(b) === '复制链接');
    assert.ok(copyBtn, `${slotId} must render 复制链接 after sign-in`);
    return {
      clickCopy: async () => {
        await copyBtn.props.onClick();
        return textOf(render());
      },
    };
  }

  for (const slotId of ['forge-iam-banner', 'forge-iam-onboarding']) {
    const written = [];
    const okHarness = await mountOverlay(slotId, {
      writeText: async (text) => { written.push(text); },
    });
    const okText = await okHarness.clickCopy();
    assert.deepEqual(written, [authUrl]);
    assert.match(okText, /登录链接已复制/);

    const failHarness = await mountOverlay(slotId, {
      writeText: async () => { throw new Error('denied'); },
    });
    const failText = await failHarness.clickCopy();
    assert.match(failText, /未能自动复制/);

    const missingHarness = await mountOverlay(slotId, undefined);
    const missingText = await missingHarness.clickCopy();
    assert.match(missingText, /未能自动复制/);
  }
});
