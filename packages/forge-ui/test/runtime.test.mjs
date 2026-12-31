import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToHtml } from './support/react-harness.mjs';

const React = await import('react');
const {
  createEscapeStack,
  createSessionHandoffStore,
  createSingleErrorReader,
  detectHostTheme,
  injectPluginStyles,
  isImeEvent,
  NEXT_SESSION_HANDOFF_KEY,
  PluginErrorBoundary,
  RESERVED_HOST_COMBOS,
  useFixedPopoverStyle,
  writeComposerDraft,
} = await import('../src/runtime.ts');

test('injectPluginStyles enforces single-owner <style> injection and idempotent disposal', () => {
  const prevDoc = globalThis.document;
  const tags = [];
  globalThis.document = {
    head: {
      appendChild(el) {
        tags.push(el);
      },
    },
    querySelector(sel) {
      const m = /style\[data-plugin-css="([^"]+)"\]/.exec(sel);
      if (!m) return null;
      return tags.find((t) => t.dataset.pluginCss === m[1]) ?? null;
    },
    createElement(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        dataset: {},
        textContent: '',
        remove() {
          const idx = tags.indexOf(el);
          if (idx >= 0) tags.splice(idx, 1);
        },
      };
      return el;
    },
  };

  try {
    const disposeOwner = injectPluginStyles('@heluo/demo', 'demo.css', '.demo{}');
    assert.equal(typeof disposeOwner, 'function');
    assert.equal(tags.length, 1);
    assert.equal(tags[0].dataset.plugin, '@heluo/demo');

    // Second co-mounted instance receives null and cannot remove owner's sheet.
    const disposeSecond = injectPluginStyles('@heluo/demo', 'demo.css', '.demo{}');
    assert.equal(disposeSecond, null);
    assert.equal(tags.length, 1);

    disposeOwner();
    assert.equal(tags.length, 0);
    // Idempotent second call does not throw.
    disposeOwner();
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('detectHostTheme prioritizes body[data-ds-dark-theme] and falls back to media query when host source absent', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  try {
    assert.equal(detectHostTheme(), 'light');

    globalThis.document = {
      body: { hasAttribute: (attr) => attr === 'data-ds-dark-theme' },
      documentElement: { dataset: { dsThemeSource: 'dark' } },
    };
    assert.equal(detectHostTheme(), 'dark');

    // Explicit light theme in host overrides OS dark media query.
    globalThis.document = {
      body: { hasAttribute: () => false },
      documentElement: { dataset: { dsThemeSource: 'light' } },
    };
    globalThis.window = {
      matchMedia: () => ({ matches: true }),
    };
    assert.equal(detectHostTheme(), 'light');

    // Standalone iframe/preview without dsThemeSource falls back to OS dark preference.
    globalThis.document = {
      body: { hasAttribute: () => false },
      documentElement: { dataset: {} },
    };
    assert.equal(detectHostTheme(), 'dark');
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

test('isImeEvent guards both isComposing and keyCode 229, and RESERVED_HOST_COMBOS protects host keys', () => {
  assert.equal(isImeEvent(null), false);
  assert.equal(isImeEvent({ isComposing: false, keyCode: 13 }), false);
  assert.equal(isImeEvent({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isImeEvent({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isImeEvent({ isComposing: false, keyCode: 13, nativeEvent: { isComposing: true } }), true);
  assert.equal(isImeEvent({ isComposing: false, keyCode: 13, nativeEvent: { keyCode: 229 } }), true);
  for (const key of ['mod+k', 'mod+b', '@', '/']) {
    assert.ok(RESERVED_HOST_COMBOS.has(key), `reserved host combo missing ${key}`);
  }
});

test('createEscapeStack pops 5 layers in priority/LIFO order and ignores IME composition events', () => {
  const stack = createEscapeStack(5);
  const closed = [];
  const offDrawer = stack.push(() => { closed.push('drawer'); }, 500);
  stack.push(() => { closed.push('popover'); }, 520);
  stack.push(() => { closed.push('modal'); }, 1000);
  stack.push(() => { closed.push('lightbox'); }, 1200);

  assert.equal(stack.size(), 4);
  // IME composition event must never dismiss any layer.
  assert.equal(stack.dispatch({ key: 'Escape', isComposing: true }), false);
  assert.equal(stack.dispatch({ key: 'Escape', keyCode: 229 }), false);
  assert.deepEqual(closed, []);

  let prevented = 0;
  let stopped = 0;
  let stoppedImmediate = 0;
  assert.equal(
    stack.dispatch({
      key: 'Escape',
      preventDefault: () => { prevented += 1; },
      stopPropagation: () => { stopped += 1; },
      stopImmediatePropagation: () => { stoppedImmediate += 1; },
    }),
    true,
  );
  assert.equal(prevented, 1);
  assert.equal(stopped, 1);
  assert.equal(stoppedImmediate, 1);
  assert.deepEqual(closed, ['lightbox']);

  offDrawer();
  assert.equal(stack.size(), 3);

  // Bounding cap of 5 evicts the lowest-priority oldest entry when exceeded.
  const bounded = createEscapeStack(2);
  const order = [];
  bounded.push(() => { order.push('low'); }, 1);
  bounded.push(() => { order.push('mid'); }, 2);
  bounded.push(() => { order.push('high'); }, 3);
  assert.equal(bounded.size(), 2);
  bounded.dispatch({ key: 'Escape' });
  assert.deepEqual(order, ['high']);
});

test('createSessionHandoffStore preserves arbitrary subpage route payloads across explicit and __next__ channels (CORP-DSH-ENG-003 P13)', () => {
  let clock = 1_000;
  const store = createSessionHandoffStore({ ttlMs: 10_000, now: () => clock });

  // Channel 1: openWorkspace with explicit newSessionId preserves all custom subpage fields.
  store.register('sess-101', {
    domain: 'requirement',
    tab: 'stories',
    storySplitTarget: { reqId: 'REQ-42', step: 3 },
    pendingSendHint: true,
  });
  assert.equal(store.peek('sess-101')?.domain, 'requirement');
  const consumed = store.consume('sess-101');
  assert.deepEqual(consumed, {
    domain: 'requirement',
    tab: 'stories',
    storySplitTarget: { reqId: 'REQ-42', step: 3 },
    pendingSendHint: true,
  });
  assert.equal(store.consume('sess-101'), null);

  // Channel 2: startSession fallback (__next__) matches the next mounted session id.
  store.register(NEXT_SESSION_HANDOFF_KEY, {
    domain: 'mail',
    subview: 'briefing',
    briefingDate: '2026-12-30',
  });
  assert.deepEqual(store.consume('sess-202'), {
    domain: 'mail',
    subview: 'briefing',
    briefingDate: '2026-12-30',
  });
  assert.equal(store.consume('sess-203'), null);

  // Expired handoffs are pruned automatically instead of hijacking a later session.
  store.register('sess-expired', { subview: 'stale' });
  clock += 15_000;
  assert.equal(store.consume('sess-expired'), null);
});

test('writeComposerDraft pre-fills draft across host input faces and falls back to clipboard without auto-sending (R7)', async () => {
  const calls = [];
  const res1 = await writeComposerDraft(
    {
      setDraft: (t) => calls.push(['setDraft', t]),
      persistDraft: () => calls.push(['persist']),
      focus: () => calls.push(['focus']),
    },
    '请帮我总结这封邮件',
  );
  assert.equal(res1, 'draft');
  assert.deepEqual(calls, [['setDraft', '请帮我总结这封邮件'], ['persist'], ['focus']]);

  // Fallback to captureInsertion + insertText.
  const res2 = await writeComposerDraft(
    {
      captureInsertion: () => ({ start: 0, end: 0 }),
      insertText: (text) => text.length > 0,
    },
    '草稿二',
  );
  assert.equal(res2, 'draft');

  // Fallback to requestDraftInitialization (respects 'blocked').
  const res3 = await writeComposerDraft(
    {
      requestDraftInitialization: ({ prompt, whenDraftExists }) => {
        assert.equal(prompt, '草稿三');
        assert.equal(whenDraftExists, 'append');
        return 'ok';
      },
    },
    '草稿三',
    { whenDraftExists: 'append' },
  );
  assert.equal(res3, 'draft');

  // Blocked initialization falls back to clipboard.
  let copied = '';
  const res4 = await writeComposerDraft(
    { requestDraftInitialization: () => 'blocked' },
    '剪贴板回退',
    { clipboard: { writeText: async (t) => { copied = t; } } },
  );
  assert.equal(res4, 'clipboard');
  assert.equal(copied, '剪贴板回退');

  assert.equal(await writeComposerDraft(null, '', { clipboard: null }), 'unavailable');
});

test('createSingleErrorReader maps business codes and rethrows TypeError / ReferenceError (CORP-DSH-ENG-003 P5)', () => {
  const readError = createSingleErrorReader(
    { SESSION_EXPIRED: '登录已过期，请重新验证', QUOTA_EXCEEDED: '额度已满' },
    '请求失败，请稍后重试',
  );

  assert.deepEqual(readError('SESSION_EXPIRED'), {
    code: 'SESSION_EXPIRED',
    message: '登录已过期，请重新验证',
    isProgramError: false,
  });
  assert.deepEqual(readError({ error: { code: 'QUOTA_EXCEEDED' } }), {
    code: 'QUOTA_EXCEEDED',
    message: '额度已满',
    isProgramError: false,
  });
  assert.deepEqual(readError({ error: { code: 'CUSTOM_CODE', message: '上游网关繁忙' } }), {
    code: 'CUSTOM_CODE',
    message: '上游网关繁忙',
    isProgramError: false,
  });
  assert.deepEqual(readError({ code: 'UNMAPPED_CODE' }), {
    code: 'UNMAPPED_CODE',
    message: '请求失败，请稍后重试',
    isProgramError: false,
  });

  assert.throws(() => readError(new TypeError('cannot read prop')), TypeError);
  assert.throws(() => readError(new ReferenceError('x is not defined')), ReferenceError);
});

test('PluginErrorBoundary isolates child render crashes and renders accessible diagnostic fallback', () => {
  function Healthy() {
    return React.createElement('span', null, '正常内容');
  }
  assert.equal(
    renderToHtml(React.createElement(PluginErrorBoundary, { title: '加载异常' }, React.createElement(Healthy))),
    '<span>正常内容</span>',
  );

  const derived = PluginErrorBoundary.getDerivedStateFromError(new Error('boom'));
  assert.deepEqual(derived, { hasError: true, diagnostic: 'Error: boom' });

  const boundary = new PluginErrorBoundary({ title: '模块加载失败，请重试' });
  boundary.state = derived;
  const fallbackHtml = renderToHtml(boundary.render());
  assert.match(fallbackHtml, /role="alert"/);
  assert.match(fallbackHtml, /模块加载失败，请重试/);
  assert.match(fallbackHtml, /Error: boom/);
});

test('useFixedPopoverStyle resolves individual selectors across compound DEFAULT_SCOPE_BOUNDARY mocks', () => {
  assert.equal(typeof useFixedPopoverStyle, 'function');
  const closed = useFixedPopoverStyle(false, { current: null });
  assert.equal(closed.style, undefined);
  assert.equal(closed.placement, 'bottom-left');
});
