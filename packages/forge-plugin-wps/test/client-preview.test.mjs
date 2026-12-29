/**
 * 客户端插件的**装配契约**：卡片、设置页，以及授权页的浏览器落点。
 *
 * 右侧预览页签已按需求移除；输入框右侧快捷入口也早已移除。
 * 这一层不渲染 DOM（宿主才做），只验证"该注册的东西注册了、不该注册的没有、
 * 缺服务时不炸"。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const REACT_STUB = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
  Fragment: 'Fragment',
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
  useRef: () => ({ current: null }),
};

/** 在测试生成的轻量 vnode 树里找第一个满足条件的节点。 */
function findNode(node, pred) {
  if (!node || typeof node !== 'object') return null;
  if (pred(node)) return node;
  for (const child of node.children ?? []) {
    const hit = findNode(child, pred);
    if (hit) return hit;
  }
  return null;
}

async function loadPlugin(stateOverride = null) {
  const source = await readFile(join(ROOT, 'client.js'), 'utf8');
  let captured = null;
  const previousWindow = globalThis.window;
  globalThis.window = { __ModuleLoader__: { load: (def) => { captured = def; } } };
  try {
    // eslint-disable-next-line no-new-func
    new Function(source)();
  } finally {
    globalThis.window = previousWindow;
  }
  assert.ok(captured, 'client.js 必须通过 window.__ModuleLoader__.load 注册');
  const react = stateOverride === null ? REACT_STUB : {
    ...REACT_STUB,
    useState: (init) => [
      typeof init === 'object' && init !== null && 'loading' in init ? stateOverride
        : (typeof init === 'function' ? init() : init),
      () => {},
    ],
  };
  return captured.factory((id) => {
    assert.equal(id, 'react', `客户端只允许 require('react')，实际取了 ${id}`);
    return react;
  });
}

function makeCtx({ withSidebarRight = true, withBrowserTab = true, withUiConversation = true, withTurnTail = true } = {}) {
  const tabs = [];
  const registered = [];
  const opened = [];
  const effects = [];
  const definitions = [];

  const slots = {
    inject: (name, factory) => {
      if (name === 'conversation.chat.turnTail' && !withTurnTail) return () => {};
      const dispose = factory();
      return typeof dispose === 'function' ? dispose : () => {};
    },
    register: (meta, component) => {
      registered.push({ meta, component });
      return () => {};
    },
  };

  const ctx = {
    locale: { bind: () => (key) => key, register: () => {} },
    effect: (fn) => {
      const dispose = fn();
      effects.push(dispose);
      return () => {};
    },
    slots,
    inject: (names, callback) => {
      if (!withSidebarRight && names.includes('sidebarRight')) return () => {};
      const scope = {
        slots,
        effect: ctx.effect,
        sidebarRight: { openTab: (kind, options) => opened.push({ kind, options }) },
        sidebarRightTabs: {
          register: (def) => {
            tabs.push(def);
            return () => {};
          },
          // 宿主的注册表接口：`get(kind)` 用来判断某个页签类型在不在。
          get: (kind) => {
            if (kind === 'browser') return withBrowserTab ? { kind: 'browser' } : undefined;
            return tabs.find((def) => def.kind === kind);
          },
          subscribe: () => () => {},
        },
        ...(withUiConversation ? {
          uiConversation: {
            events: {
              register: (def) => {
                definitions.push(def);
                return () => {};
              },
            },
          },
        } : {}),
      };
      return callback(scope);
    },
  };

  return { ctx, tabs, registered, opened, definitions };
}

test('右侧预览页签已移除：不注册页签定义与右侧槽位，也不导出 openPreview', async () => {
  const plugin = await loadPlugin();
  const { ctx, tabs, registered } = makeCtx();
  plugin.apply(ctx);

  assert.equal(tabs.length, 0, '不应再注册 forge-docs-preview 页签');
  const names = registered.map((r) => r.meta.name);
  for (const slot of ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title']) {
    assert.equal(names.includes(slot), false, `不应再注册槽位 ${slot}`);
  }
  assert.equal(plugin.openPreview, undefined, 'openPreview 不应再导出');
  assert.equal(plugin.PreviewPane, undefined, 'PreviewPane 不应再导出');
  const source = await readFile(join(ROOT, 'client.js'), 'utf8');
  assert.doesNotMatch(source, /PreviewPane|PreviewTabTitle|openPreview|PREVIEW_RELAY_ORIGIN|sidebar\.right\.pane\.tab/u);
});

test('槽位只剩卡片与设置页：输入框右侧入口保持移除', async () => {
  const plugin = await loadPlugin();
  const { ctx, registered } = makeCtx();
  plugin.apply(ctx);
  const names = registered.map((r) => r.meta.name);
  for (const slot of ['tool.call.toolview', 'settings.section']) {
    assert.ok(names.includes(slot), `缺槽位 ${slot}`);
  }
  assert.equal(names.includes('conversation.input.right'), false, '输入框右侧 UI 不应再注册');
  const source = await readFile(join(ROOT, 'client.js'), 'utf8');
  assert.equal(/conversation\.input\.right|DocsMenuButton/u.test(source), false);
});

test('宿主没有 sidebarRight 时仍不抛错——旧版本仍要有设置页与卡片', async () => {
  const plugin = await loadPlugin();
  const { ctx, tabs } = makeCtx({ withSidebarRight: false });
  assert.doesNotThrow(() => plugin.apply(ctx));
  assert.equal(tabs.length, 0);
});

test('上传卡片已注册：冲突提示是上传唯一的可见出口，缺了就等于静默覆盖', async () => {
  const plugin = await loadPlugin();
  const { ctx, registered } = makeCtx();
  plugin.apply(ctx);
  const keys = registered
    .filter((r) => r.meta.name === 'tool.call.toolview')
    .map((r) => r.meta.key);
  assert.ok(keys.includes('forge_docs_upload'), '缺上传卡片时，冲突只会在文字里出现，用户看不到证据');
  // 五个只读卡片一个都不能少（search 与 list 共用组件但各注册一次）
  for (const key of ['forge_docs_search', 'forge_docs_list', 'forge_docs_meta', 'forge_docs_download']) {
    assert.ok(keys.includes(key), `缺卡片 ${key}`);
  }
});

test('文档卡片保留分享链接与「在浏览器打开」，不再有预览按钮', async () => {
  const source = await readFile(join(ROOT, 'client.js'), 'utf8');
  assert.match(source, /card\.shareLink/u);
  assert.match(source, /card\.open/u);
  assert.doesNotMatch(source, /card\.preview/u);
});

// ---------------------------------------------------------------------------
// 授权页落在哪个浏览器：桌面壳里 `window.open` 只会被转成"系统默认浏览器"，
// 而内网精简镜像常常没登记默认浏览器，那种机器上登录按钮等于死的。
// 所以约定是「壳内 browser 页签优先」，不新增宿主协议。
// ---------------------------------------------------------------------------

test('授权页优先在壳内 browser 页签打开，url 通过 params 传过去', async () => {
  const plugin = await loadPlugin();
  const { ctx, opened } = makeCtx();
  plugin.apply(ctx);

  const original = globalThis.open;
  let external = 0;
  globalThis.open = () => { external += 1; return {}; };
  try {
    assert.equal(plugin.openAuthorization('https://v7.kso.net/openapi/oauth2/auth?x=1'), 'tab');
  } finally {
    globalThis.open = original;
  }
  assert.equal(external, 0, '壳内能开就不该同时踢系统浏览器');
  assert.equal(opened.length, 1);
  assert.equal(opened[0].kind, 'browser');
  assert.equal(opened[0].options.params.url, 'https://v7.kso.net/openapi/oauth2/auth?x=1');
});

test('没有 browser 页签时不退到自建 iframe 页签，直接交系统浏览器', async () => {
  const plugin = await loadPlugin();
  // 自建页签是 iframe，授权页顶层导航放进去只会是一片空白。
  const { ctx, opened } = makeCtx({ withBrowserTab: false });
  plugin.apply(ctx);

  const original = globalThis.open;
  globalThis.open = () => ({});
  try {
    assert.equal(plugin.openAuthorization('https://v7.kso.net/openapi/oauth2/auth'), 'external');
  } finally {
    globalThis.open = original;
  }
  assert.equal(opened.length, 0, '说到底还是不能往 iframe 里塞');
});

test('壳内与系统浏览器都开不了时返回 blocked，界面据此把链接露出来', async () => {
  const plugin = await loadPlugin();
  const { ctx } = makeCtx();
  ctx.inject = (_names, cb) => cb({
    slots: ctx.slots,
    effect: ctx.effect,
    sidebarRight: { openTab: () => { throw new Error('sidebar not mounted'); } },
    sidebarRightTabs: { get: () => ({ kind: 'browser' }), register: () => () => {}, subscribe: () => () => {} },
  });
  plugin.apply(ctx);

  const original = globalThis.open;
  globalThis.open = () => null; // 弹窗被拦
  try {
    assert.equal(plugin.openAuthorization('https://v7.kso.net/openapi/oauth2/auth'), 'blocked');
    assert.equal(plugin.openAuthorization(''), 'blocked');
  } finally {
    globalThis.open = original;
  }
});

test('Host 已用壳内登录会话打开时，客户端不再开内置页签或系统浏览器', async () => {
  const plugin = await loadPlugin();
  const { ctx, opened } = makeCtx();
  plugin.apply(ctx);

  const original = globalThis.open;
  let external = 0;
  globalThis.open = () => { external += 1; return {}; };
  try {
    assert.equal(
      plugin.authorizePlacement({ authorizeUrl: 'https://v7.kso.net/openapi/oauth2/auth', openedVia: 'trusted' }),
      'trusted',
    );
  } finally {
    globalThis.open = original;
  }
  assert.equal(opened.length, 0, '受信打开成功不应再开右侧 browser 页签');
  assert.equal(external, 0, '受信打开成功不应再开系统浏览器');
});

test('未走受信打开时回退既有浏览器落点：内置 browser 页签优先', async () => {
  const plugin = await loadPlugin();
  const { ctx, opened } = makeCtx();
  plugin.apply(ctx);
  assert.equal(
    plugin.authorizePlacement({ authorizeUrl: 'https://v7.kso.net/openapi/oauth2/auth', openedVia: 'browser' }),
    'tab',
  );
  assert.equal(opened.length, 1);
  assert.equal(opened[0].kind, 'browser');
  // 旧 Host 未返回 openedVia 也按回退路径处理，不会被误当成受信打开。
  assert.equal(plugin.authorizePlacement({ authorizeUrl: 'https://v7.kso.net/openapi/oauth2/auth' }), 'tab');
  assert.equal(opened.length, 2);
});

test('登录按钮不再直接 window.open(授权地址)：作者页要经 authorizePlacement 决策', async () => {
  const source = await readFile(join(ROOT, 'client.js'), 'utf8');
  assert.match(source, /authorizePlacement\(res\.value\)/u);
  assert.match(source, /openedVia === 'trusted'/u);
  assert.match(source, /account\.openedTrusted/u);
  assert.doesNotMatch(source, /globalThis\.open\?\.\(res\.value\.authorizeUrl/u, '绕过决策点就等于退回系统浏览器');
  // blocked 时必须把地址就地渲染成链接，不许静默
  assert.match(source, /blockedUrl/u);
  assert.match(source, /account\.openHere/u);
});

test('对话框里首次未登录的错误卡片带直达登录按钮，点击调 /login 并复用授权落点', async () => {
  const plugin = await loadPlugin();
  const { ctx, opened } = makeCtx();
  plugin.apply(ctx);
  const t = (key) => key;
  const tree = plugin.ErrorLine({
    message: '尚未连接云文档，请打开「设置 → 云文档」点击「云文档授权」完成授权后重试',
    code: 'DOCS_NOT_LOGGED_IN',
    reason: 'NOT_LOGGED_IN',
    t,
  });
  const btn = findNode(tree, (node) => node.type === 'button');
  assert.ok(btn, '未登录错误应就地给一个可点击的登录按钮');
  assert.equal(btn.children[0], 'account.login');

  const prevFetch = globalThis.fetch;
  let called = '';
  globalThis.fetch = async (url, opts) => {
    called = `${opts?.method} ${url}`;
    return {
      json: async () => ({
        ok: true,
        value: { authorizeUrl: 'https://v7.kso.net/openapi/oauth2/auth?x=1', openedVia: 'trusted' },
      }),
    };
  };
  try {
    await btn.props.onClick();
  } finally {
    globalThis.fetch = prevFetch;
  }
  assert.equal(called, 'POST /api/forge-docs/login');
  assert.equal(opened.length, 0, '壳内受信打开时不能再开第二个浏览器');
});

test('连接状态工具也注册了卡片，未登录时在对话里给直达登录按钮', async () => {
  const plugin = await loadPlugin();
  const { ctx, registered } = makeCtx();
  plugin.apply(ctx);
  assert.ok(
    registered.some((r) => r.meta.name === 'tool.call.toolview' && r.meta.key === 'forge_docs_whoami'),
    '模型查连接状态调 forge_docs_whoami，必须给它配卡片，否则对话框只剩纯文字',
  );

  const t = (key) => key;
  const tree = plugin.WhoamiCard({
    phase: 'result',
    t,
    block: {
      meta: {
        kind: 'doc-error',
        code: 'DOCS_NOT_LOGGED_IN',
        reason: 'NOT_LOGGED_IN',
        message: '尚未连接云文档，请打开「设置 → 云文档」点击「云文档授权」完成授权后重试',
      },
    },
  });
  // 轻量 vnode 树不执行函数组件：先确认 WhoamiCard 把认证错误交给 ErrorLine，再直接渲染 ErrorLine。
  const errorLine = tree.children.find((node) => typeof node.type === 'function');
  assert.ok(errorLine, '未登录的连接状态卡应交由 ErrorLine 渲染');
  assert.equal(errorLine.props.code, 'DOCS_NOT_LOGGED_IN');
  const btn = findNode(plugin.ErrorLine({ ...errorLine.props, t }), (node) => node.type === 'button');
  assert.ok(btn, '未登录的连接状态卡也要有可点击的登录按钮');
  assert.equal(btn.children[0], 'account.login');

  const connected = plugin.WhoamiCard({
    phase: 'result',
    t,
    block: {
      meta: { kind: 'doc-account', connected: true, state: 'connected', binding: 'verified', account: '***01' },
    },
  });
  assert.equal(findNode(connected, (node) => node.type === 'button'), null, '已连接时不再显示登录按钮');
});

test('授权失效错误同样给直达按钮；非认证类错误不显示登录按钮', async () => {
  const plugin = await loadPlugin();
  const t = (key) => key;
  const expired = plugin.ErrorLine({
    message: '云文档授权已失效，请打开「设置 → 云文档」点击「云文档授权」重新授权后重试',
    code: 'DOCS_NEED_REAUTH',
    reason: 'NEED_REAUTH',
    t,
  });
  assert.ok(findNode(expired, (node) => node.type === 'button'), '授权失效也要能一键重新授权');

  const network = plugin.ErrorLine({
    message: '云文档服务连不上',
    code: 'DOCS_NETWORK',
    reason: 'NETWORK_UNREACHABLE',
    t,
  });
  assert.equal(findNode(network, (node) => node.type === 'button'), null, '网络错误给登录按钮只会误导用户');
});

test('列表卡与详情卡对 shared:false 显示「未开启分享」，不渲染打开链接', async () => {
  const plugin = await loadPlugin();
  const t = (key) => (key === 'card.notShared' ? '未开启分享' : key);

  const list = plugin.DocListCard({
    phase: 'result',
    block: {
      meta: {
        kind: 'doc-list',
        total: 2,
        items: [
          { id: 'dir1', name: '项目', isDir: true, shared: true, url: 'http://kso.example.com/open/dir1' },
          { id: 'f1', name: '周报.xlsx', isDir: false, shared: false, url: '' },
        ],
      },
    },
    t,
  });
  const links = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'a') links.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(list);
  assert.equal(links.length, 2, '已分享条目有链接文本与「在浏览器打开」两个 a 节点');
  assert.ok(links.every((node) => node.props.href === 'http://kso.example.com/open/dir1'),
    '未分享条目不应渲染任何打开链接');
  assert.ok(findNode(list, (node) => node.children?.includes?.('未开启分享')), '未分享条目应明确显示「未开启分享」');

  const detail = plugin.DocCard({
    phase: 'result',
    block: { meta: { kind: 'doc-meta', name: '周报.xlsx', shared: false, url: '' } },
    t,
  });
  assert.equal(findNode(detail, (node) => node.type === 'a'), null);
  assert.ok(findNode(detail, (node) => node.children?.includes?.('未开启分享')));
});

test('插件说明页与界面提示不出现应用密钥/凭据库等内部术语', async () => {
  for (const rel of ['docs/DETAIL.zh.md', 'docs/DETAIL.md', 'client.js']) {
    const text = await readFile(join(ROOT, rel), 'utf8');
    assert.doesNotMatch(
      text,
      /应用密钥|凭据库|密钥清单|app key|credential store/iu,
      `${rel} 面向使用者，不应出现密钥实现术语`,
    );
  }
});

// ---------------------------------------------------------------------------
// 最终回答下方的授权入口：`tool.call.toolview` 的卡片只在思考过程里显示，
// 认证错误还要经会话引擎节点累计到 turn.data，再由 turnTail 渲染一次。
// ---------------------------------------------------------------------------

test('回答下方注册授权入口：认证错误来自本轮 tool/result 的 meta 快照', async () => {
  const plugin = await loadPlugin();
  const { ctx, registered, definitions } = makeCtx();
  plugin.apply(ctx);

  const tail = registered.find((r) => r.meta.name === 'conversation.chat.turnTail');
  assert.ok(tail, '最终结果下方应有轮次尾槽位');
  assert.equal(tail.meta.id, 'forge-docs-auth');
  assert.equal(tail.component, plugin.AuthTurnCard);
  assert.ok(definitions.includes(plugin.authTurnDefinition), '应注册宿主会话节点定义');

  const def = plugin.authTurnDefinition;
  const authEvent = {
    type: 'tool/result',
    data: {
      turn: 7,
      meta: {
        kind: 'doc-error', code: 'DOCS_NOT_LOGGED_IN', reason: 'NOT_LOGGED_IN', message: '尚未连接云文档',
      },
    },
  };
  const match = def.match(authEvent);
  assert.deepEqual(match, { id: '7', role: 'start' });
  assert.equal(def.match({ type: 'tool/result', data: { meta: authEvent.data.meta } }), null, '没有轮次号不认');
  assert.equal(def.match({ type: 'tool/call', data: { turn: 7, name: 'forge_docs_list' } }), null, '只看结果事件');

  let state = def.start({}, { event: authEvent, ...match });
  state = def.update({ state }, { event: authEvent, ...match });
  const published = def.buildLocationData({ state }, 'turn', null);
  assert.equal(published.kind, 'turn');
  assert.equal(published.turn, 7);
  assert.equal(published.key, 'forge-docs-auth');
  assert.equal(published.value.error.code, 'DOCS_NOT_LOGGED_IN');
  assert.equal(def.buildLocationData({ state }, 'step', null), null, '只挂到轮上，不挂到步上');
  assert.equal(def.buildLocationData({ state }, 'turn', published), published, '结果没变不重新发布');

  const t = (key) => key;
  const turn = { data: { get: (key) => (key === 'forge-docs-auth' ? published.value : null) } };
  const tree = plugin.AuthTurnCard({ turn, t });
  const errorLine = tree.children.find((node) => typeof node.type === 'function');
  assert.ok(errorLine, '轮次尾卡片应交由 ErrorLine 渲染');
  assert.equal(errorLine.props.message, 'turn.auth.hint');
  const btn = findNode(plugin.ErrorLine({ ...errorLine.props, t }), (node) => node.type === 'button');
  assert.ok(btn, '回答下方应给出「云文档授权」按钮');
  assert.equal(btn.children[0], 'account.login');
});

test('轮次尾只认本插件的认证错误，无错误时不渲染卡片', async () => {
  const plugin = await loadPlugin();
  const def = plugin.authTurnDefinition;
  const t = (key) => key;
  const network = {
    type: 'tool/result',
    data: { turn: 2, meta: { kind: 'doc-error', code: 'DOCS_NETWORK', reason: 'NETWORK_UNREACHABLE', message: '连不上' } },
  };
  let state = def.start({}, { event: network, ...def.match(network) });
  assert.equal(state.error, null, '网络错误不应弹授权按钮');
  const foreign = {
    type: 'tool/result',
    data: { turn: 2, meta: { kind: 'other', code: 'DOCS_NOT_LOGGED_IN' } },
  };
  state = def.update({ state }, { event: foreign, ...def.match(foreign) });
  assert.equal(state.error, null, '非本插件 meta 不应误收');
  assert.equal(def.buildLocationData({ state }, 'turn', null), null);
  assert.equal(plugin.AuthTurnCard({ turn: { data: { get: () => null } }, t }), null, '无认证错误时不渲染卡片');

  const reauth = {
    type: 'tool/result',
    data: { turn: 2, meta: { kind: 'doc-error', code: 'DOCS_NEED_REAUTH', reason: 'NEED_REAUTH', message: '授权失效' } },
  };
  state = def.update({ state }, { event: reauth, ...def.match(reauth) });
  assert.equal(state.error.code, 'DOCS_NEED_REAUTH', '授权失效也要给重新授权入口');
});

test('turnTail 与 uiConversation 都就绪时过程区不再重复按钮；老宿主保留降级按钮', async () => {
  const t = (key) => key;
  const plugin = await loadPlugin();
  const full = makeCtx();
  plugin.apply(full.ctx);
  const fullMeta = full.registered.find(
    (r) => r.meta.name === 'tool.call.toolview' && r.meta.key === 'forge_docs_whoami',
  ).meta;
  assert.equal(fullMeta.inject().showLoginButton, false, '回答下方已有唯一入口，过程区不再重复');

  const block = {
    meta: { kind: 'doc-error', code: 'DOCS_NOT_LOGGED_IN', reason: 'NOT_LOGGED_IN', message: '尚未连接云文档' },
  };
  const hidden = plugin.WhoamiCard({ phase: 'result', t, showLoginButton: false, block });
  const hiddenLine = hidden.children.find((node) => typeof node.type === 'function');
  assert.equal(
    findNode(plugin.ErrorLine({ ...hiddenLine.props, t }), (node) => node.type === 'button'),
    null,
    '过程区错误行只保留提示文本',
  );

  const legacyPlugin = await loadPlugin();
  const legacy = makeCtx({ withUiConversation: false, withTurnTail: false });
  legacyPlugin.apply(legacy.ctx);
  const legacyMeta = legacy.registered.find(
    (r) => r.meta.name === 'tool.call.toolview' && r.meta.key === 'forge_docs_whoami',
  ).meta;
  assert.equal(legacyMeta.inject().showLoginButton, true, '老宿主回落过程区按钮，不能没有入口');
  const visible = legacyPlugin.WhoamiCard({ phase: 'result', t, showLoginButton: true, block });
  const visibleLine = visible.children.find((node) => typeof node.type === 'function');
  assert.ok(findNode(legacyPlugin.ErrorLine({ ...visibleLine.props, t }), (node) => node.type === 'button'));
});

test('回答下方的授权按钮点击调 /login 并复用壳内受信打开', async () => {
  const plugin = await loadPlugin();
  const { ctx, opened } = makeCtx();
  plugin.apply(ctx);
  const def = plugin.authTurnDefinition;
  const event = {
    type: 'tool/result',
    data: { turn: 1, meta: { kind: 'doc-error', code: 'DOCS_NOT_LOGGED_IN', reason: 'NOT_LOGGED_IN', message: '尚未连接' } },
  };
  const state = def.start({}, { event, ...def.match(event) });
  const published = def.buildLocationData({ state }, 'turn', null);
  const t = (key) => key;
  const tree = plugin.AuthTurnCard({ turn: { data: { get: () => published.value } }, t });
  const line = tree.children.find((node) => typeof node.type === 'function');
  const btn = findNode(plugin.ErrorLine({ ...line.props, t }), (node) => node.type === 'button');
  assert.ok(btn, '回答下方的按钮必须可点击');

  const prevFetch = globalThis.fetch;
  let called = '';
  globalThis.fetch = async (url, opts) => {
    called = `${opts?.method} ${url}`;
    return {
      json: async () => ({
        ok: true,
        value: { authorizeUrl: 'https://v7.kso.net/openapi/oauth2/auth', openedVia: 'trusted' },
      }),
    };
  };
  try {
    await btn.props.onClick();
  } finally {
    globalThis.fetch = prevFetch;
  }
  assert.equal(called, 'POST /api/forge-docs/login');
  assert.equal(opened.length, 0, '受信打开不能再开第二个浏览器');
});

test('设置区样式对齐 DSH 原生 Token，零硬编码色值与废弃变量', async () => {
  const source = await readFile(join(ROOT, 'client.js'), 'utf8');
  const css = source.match(/const CSS = `([\s\S]*?)`;/)?.[1] ?? '';
  assert.ok(css.length > 0, 'client.js 应注入样式表');

  for (const token of [
    '--dsw-alias-settings-card-fill', '--dsw-alias-settings-card-stroke',
    '--dsw-alias-bg-skeleton', '--dsw-alias-border-l2', '--dsw-alias-border-l3', '--dsw-alias-border-l4',
    '--dsw-alias-button-primary-fill', '--dsw-alias-button-primary-hover', '--dsw-alias-button-floating-hover',
    '--dsw-alias-label-primary', '--dsw-alias-label-primary-foreground', '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary',
    '--dsw-alias-state-business-primary', '--dsw-alias-state-success-primary',
    '--dsw-alias-state-warn-primary', '--dsw-alias-state-error-primary', '--dsw-alias-state-idle-primary',
    '--dsw-radius-xs', '--dsw-radius-sm', '--dsw-radius-md', '--dsw-radius-xl',
    '--dsw-focus-ring-width', '--dsw-font-s-14',
  ]) {
    assert.ok(css.includes(token), `设置区样式应消费宿主 Token ${token}`);
  }
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/iu, '宿主内插件样式禁止硬编码色值');
  assert.doesNotMatch(css, /--dsw-static-|--dsw-alias-brand-primary|--dsw-alias-label-primary-inverted|--dsw-alias-interactive-bg-hover|--dsw-alias-border-subtle/u, '禁止废弃与非标变量');
  assert.match(css, /\.hfd-set-root\{[^}]*max-width:720px[^}]*container-type:inline-size/u, '设置分区内容区按 720px 单列并声明容器查询');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\{\.hfd-set-root \*/u, '动效降级必须限定在插件根类作用域内');
  assert.match(css, /@container \(max-width: 519px\)/u, '窄容器须折行防溢出');
  assert.match(css, /:focus-visible\{outline:var\(--dsw-focus-ring-width/u, '可交互控件须保留焦点环');
  assert.match(source, /const STYLE_ID = '@heluo\/forge-plugin-wps\/client\.css'/u, '样式表标识应按规范命名');
  assert.match(source, /tag\.dataset\.pluginCss = STYLE_ID/u, '样式应按 data-plugin-css 注入并随 effect 释放');
});

test('设置区注册描边侧栏图标并渲染原生同构卡片与骨架屏', async () => {
  const plugin = await loadPlugin();
  const { ctx, registered } = makeCtx();
  plugin.apply(ctx);
  const byKey = (name, id) => registered.find((entry) => entry.meta.name === name && entry.meta.id === id);
  const icon = byKey('settings.section.icon', 'forge-docs');
  const section = byKey('settings.section', 'forge-docs');
  assert.ok(icon && section, '设置分区与侧栏图标均应经 slots.inject 注册');
  assert.equal(plugin.SettingsNavIcon().props.strokeWidth, 1.6, '设置侧栏图标须为 1.6 描边矢量图标');
  assert.equal(plugin.SettingsNavIcon().props['aria-hidden'], 'true', '纯装饰图标须对读屏隐藏');

  const loading = plugin.AccountSection({ t: (key) => key });
  assert.equal(loading.props.className, 'hfd-set-root');
  assert.equal(loading.props.role, 'status');
  assert.equal(loading.props['aria-live'], 'polite');
  assert.ok(findNode(loading, (node) => node.props?.className === 'hfd-set-skeleton'), '加载态应为同构骨架屏');
  assert.ok(findNode(loading, (node) => node.props?.className === 'hfd-set-avatar'), '骨架屏应保留卡片头头像位');
});

test('设置区已连接与未连接态复用原生徽章、按钮层级与状态语义', async () => {
  const t = (key) => key;
  const connected = loadPlugin({
    loading: false, connected: true, site: 'https://docs.example',
    userName: '张三', binding: 'verified', expiresAt: '2026-12-30T00:00:00Z',
  }).then((plugin) => plugin.AccountSection({ t }));
  const disconnected = loadPlugin({ loading: false, connected: false, state: 'disconnected' })
    .then((plugin) => plugin.AccountSection({ t }));
  const [ok, off] = await Promise.all([connected, disconnected]);

  assert.ok(findNode(ok, (node) => node.props?.className === 'hfd-set-badge hfd-set-badge-success'), '已连接显示成功徽章');
  assert.ok(findNode(off, (node) => node.props?.className === 'hfd-set-badge hfd-set-badge-idle'), '未连接显示空闲徽章');
  assert.ok(findNode(ok, (node) => node.type === 'button' && node.props?.className === 'hfd-set-primary'), '主操作使用 32px 主按钮');
  assert.ok(findNode(ok, (node) => node.type === 'button' && node.props?.className === 'hfd-set-btn'), '断开使用次级描边按钮');
  assert.ok(findNode(off, (node) => node.type === 'button' && node.props?.className === 'hfd-set-primary' && node.children.includes('account.login')), '未连接主按钮为云文档授权');
  assert.equal(findNode(off, (node) => node.type === 'button' && node.props?.className === 'hfd-set-btn'), null, '未连接不显示断开按钮');
  assert.ok(findNode(ok, (node) => node.props?.className === 'hfd-set-callout'), '保留断开口径说明');
});

test('设置区字典中英键集完全一致', async () => {
  const source = await readFile(join(ROOT, 'client.js'), 'utf8');
  const dict = (name) => {
    const body = source.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\n    \\};`))?.[1];
    assert.ok(body, `缺少 ${name} 字典`);
    // eslint-disable-next-line no-new-func
    return new Function(`return {${body}}`)();
  };
  assert.deepEqual(Object.keys(dict('zh')).sort(), Object.keys(dict('en')).sort(), '中英字典键集必须一致');
});
