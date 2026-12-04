import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import { mountPanel } from './support/client-panel.mjs';
import { readClientSource } from './support/client-source.mjs';

// The pre-opened login window is the only user-visible surface between the
// click and the identity provider. These guards keep it from becoming a blank
// page: it must show progress, bound the wait, and fall back to this tab when
// the popup navigation is refused.
const source = readClientSource();

test('desktop account, banner and onboarding issue only a shell login intent', async (t) => {
  const view = {
    state: 'signed-out', configured: true, canSignIn: true, loginPresentation: 'desktop',
    gatewayCredential: { state: 'unconfigured' },
  };
  for (const [componentId, label] of [
    ['forge-iam', '登录企业账号'],
    ['forge-iam-banner', '登录'],
    ['forge-iam-onboarding', '登录企业账号'],
  ]) {
    await t.test(componentId, async (t) => {
      const fetches = [];
      let popups = 0;
      const panel = await mountPanel(async (url) => {
        fetches.push(url);
        const body = url.endsWith('/onboarding') ? { seen: false } : view;
        return { ok: true, status: 200, json: async () => body };
      }, { componentId, open: () => { popups++; return null; } });
      t.after(() => panel.close());
      const button = panel.findButton(panel.render(), label);
      assert.ok(button);
      await button.props.onClick();
      assert.deepEqual(panel.locations, ['/__heluo_desktop_iam__/sign-in']);
      assert.equal(popups, 0);
      assert.equal(fetches.some(url => url.endsWith('/sign-in')), false);
    });
  }
});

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

function findManualLoginLink(node) {
  if (node?.type === 'input' && node.props['aria-label'] === '登录链接') return node;
  for (const child of node?.children ?? []) {
    const input = findManualLoginLink(child);
    if (input) return input;
  }
  return undefined;
}

for (const [componentId, loginLabel] of [
  ['forge-iam-banner', '登录'],
  ['forge-iam-onboarding', '登录企业账号'],
]) {
  test(`${componentId} exposes the selectable login link after clipboard denial until authorization expires`, async (t) => {
    const authorizationUrl = 'https://iam.corp.example/authorize?state=test-state';
    let view = { state: 'signed-out', configured: true, canSignIn: true };
    const panel = await mountPanel(async (path) => {
      if (path === '/api/forge-iam/view') return Response.json(view);
      if (path === '/api/forge-iam/sign-in') {
        view = { ...view, state: 'authenticating', canSignIn: false };
        return Response.json({ view, authorizationUrl });
      }
      throw new Error(`unexpected request: ${path}`);
    }, {
      componentId,
      navigator: { clipboard: { writeText: async () => { throw new Error('denied'); } } },
    });
    t.after(() => panel.close());
    const button = (label) => panel.findButton(panel.render(), label);
    const manualLink = () => findManualLoginLink(panel.render());

    await button(loginLabel).props.onClick();
    assert.equal(manualLink(), undefined, 'the URL is not shown as text before an explicit copy attempt');
    await button('复制链接').props.onClick();

    const input = manualLink();
    assert.ok(input, 'clipboard denial must expose a login URL for keyboard copying');
    assert.equal(input.props.value, authorizationUrl);
    assert.equal(input.props.readOnly, true);
    assert.ok([undefined, 'text', 'url'].includes(input.props.type));
    assert.notEqual(input.props.disabled, true);
    assert.ok((input.props.tabIndex ?? 0) >= 0, 'the employee can focus the URL with the keyboard');

    view = { state: 'error', error: 'IAM_ATTEMPT_EXPIRED', configured: true, canSignIn: true };
    await panel.tick();
    assert.equal(manualLink(), undefined);
    assert.equal(button('复制链接'), undefined);
  });

  test(`${componentId} ignores an authorization response that arrives after expiration`, async (t) => {
    const signedOut = { state: 'signed-out', configured: true, canSignIn: true, sampledAt: 1 };
    const authorizing = { ...signedOut, state: 'authenticating', canSignIn: false, sampledAt: 2 };
    const authorizationUrl = 'https://iam.corp.example/authorize?state=expired-state';
    let signIn = Promise.withResolvers();
    let stream;
    class EventSource {
      constructor() { stream = this; }
      close() {}
      emit(view) { this.onmessage?.({ data: JSON.stringify(view) }); }
    }
    const panel = await mountPanel(async (path) => {
      if (path === '/api/forge-iam/view') return Response.json(signedOut);
      if (path === '/api/forge-iam/sign-in') return signIn.promise;
      throw new Error(`unexpected request: ${path}`);
    }, { componentId, eventSource: EventSource });
    t.after(() => panel.close());
    const button = (label) => panel.findButton(panel.render(), label);

    const starting = button(loginLabel).props.onClick();
    stream.emit(authorizing);
    stream.emit({ ...signedOut, state: 'error', error: 'IAM_ATTEMPT_EXPIRED', sampledAt: 3 });
    signIn.resolve(Response.json({ view: authorizing, authorizationUrl }));
    await starting;

    assert.equal(button('复制链接'), undefined);
    assert.equal(findManualLoginLink(panel.render()), undefined);
    assert.ok(button(loginLabel));

    signIn = Promise.withResolvers();
    const retry = button(loginLabel).props.onClick();
    const activeAttempt = { ...authorizing, sampledAt: 5 };
    stream.emit(activeAttempt);
    signIn.resolve(Response.json({
      view: { ...activeAttempt, sampledAt: 4 },
      authorizationUrl: 'https://iam.corp.example/authorize?state=active-state',
    }));
    await retry;
    assert.ok(button('复制链接'), 'an early event for an active attempt keeps its browser fallback');
  });
}
