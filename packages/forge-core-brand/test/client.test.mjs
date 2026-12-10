/**
 * `@heluo/forge-core-brand` Web 客户端（`client.js`）用例。
 *
 * 品牌位走宿主的正式插槽。上游把侧栏品牌标、品牌名与首页品牌位声明为三个 single 槽，由官方插件
 * `@deepseek-ai/dsh-client-ui-brand-official` 以默认优先级占位。遮蔽是否成立、同优先级是否被拒，
 * 这里跑在上游真实的 SlotCore（`@deepseek-ai/dsh-client-ui-slots`，钉在 `.dsh-version` 基线）上，
 * 不是一份照着实现写出来的模型。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots';

const here = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(here, '..');
const REPO_ROOT = join(PKG_ROOT, '..', '..');
const PRIMARY_BRAND_ASSETS = join(REPO_ROOT, 'docs', 'assets', 'branding', 'cyber-long', 'primary');
const WUYUAN_PHYSICAL_BYTES = readFileSync(join(PRIMARY_BRAND_ASSETS, 'sun-wuyuan-physical-sprite.png'));
const WUYUAN_DIGITAL_BYTES = readFileSync(join(PRIMARY_BRAND_ASSETS, 'sun-wuyuan-digital-sprite.png'));
const CLIENT_ID = '@heluo/forge-core-brand';
const source = await readFile(join(PKG_ROOT, 'client.js'), 'utf8');

function decodePng(uri) {
  const encoded = /^data:image\/png;base64,(.+)$/u.exec(uri);
  assert.ok(encoded, '图标必须是 base64 PNG data URI');
  const buf = Buffer.from(encoded[1], 'base64');
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR');
  return buf;
}

/** 上游 rc.5 声明的品牌位：侧栏两个、首页品牌标与首页帧 HOC 槽。 */
const UPSTREAM_SEATS = Object.freeze({
  'sidebar.brand.mark': { kind: 'single', scope: 'root' },
  'sidebar.brand.name': { kind: 'single', scope: 'root' },
  'conversation.hero.brand.mark': { kind: 'single', scope: 'root' },
  'conversation.hero.frame': { kind: 'hoc', scope: 'root' },
});

// ── 宿主替身：React、SlotCore 之外的 Cordis 面、文档 ──────────────────────────

function createElement(type, props, ...children) {
  return { type, props: props ?? {}, children };
}

const isElement = (value) => value !== null && typeof value === 'object' && 'type' in value && 'props' in value;
const textOf = (node) =>
  Array.isArray(node) ? node.map(textOf).join('') : isElement(node) ? textOf(node.children) : typeof node === 'string' ? node : '';

function makeReact() {
  return {
    createElement,
    createContext(defaultValue) {
      const context = { current: defaultValue };
      context.Provider = { testContext: context };
      return context;
    },
    useContext: (context) => context.current,
    useId: () => ':r0:',
    useRef: (initial) => ({ current: initial }),
    useCallback: (fn) => fn,
    useEffect: () => {},
    useLayoutEffect: () => {},
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
  };
}

/** 把组件类型的元素逐层调用到底，得到一张只有宿主标签与文本的树。 */
function render(node) {
  if (Array.isArray(node)) return node.flatMap(render);
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (!isElement(node)) return [];
  const context = node.type?.testContext;
  if (context) {
    const previous = context.current;
    context.current = node.props.value;
    try { return render(node.children); }
    finally { context.current = previous; }
  }
  if (typeof node.type === 'function') return render(node.type(node.props));
  return [{ ...node, children: render(node.children) }];
}

function loadBrandClient({ globals = {} } = {}) {
  let loaded = null;
  const warnings = [];
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { loaded = entry; } } },
    console: { warn: (...args) => warnings.push(args), error: (...args) => warnings.push(args) },
    URL,
    ...globals,
  };
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  assert.ok(loaded, 'window.__ModuleLoader__.load 应被调用');
  assert.equal(loaded.id, CLIENT_ID);
  const react = makeReact();
  const required = [];
  const plugin = loaded.factory((dep) => {
    required.push(dep);
    if (dep !== 'react') throw new Error(`unexpected require(${dep})`);
    return react;
  });
  return { plugin, required, warnings, sandbox };
}

/**
 * 照 `SlotRegistry.inject` 的契约包一层真实 SlotCore：声明已存在时同步执行回调，否则等声明落地；
 * 生成器回调逐个 yield、逐个安装 disposer，中途抛错时逆序撤回已安装的部分（上游：事务安装、逆序卸载）。
 * 控制器挂在调用方插件的 `ctx.effect` 上：插件卸载即撤回这一席已装的注册、取消尚未等到的声明。
 */
function createSlotsFacade(core, ctx = null) {
  const injected = [];
  const registered = [];
  const delayedFailures = [];
  /** 等待声明的回调：`{ callback, stopped, disposeActive }`。 */
  const waiting = new Map();
  const install = (callback) => {
    const disposers = [];
    try {
      const effect = callback();
      if (typeof effect === 'function') disposers.push(effect);
      else if (effect) for (const dispose of effect) disposers.push(dispose);
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose?.();
      throw error;
    }
    return () => {
      for (const dispose of disposers.reverse()) dispose?.();
    };
  };
  // 上游：声明提交之后才运行等待该槽的回调。一次刷新内不再嵌套刷新——回调里新落的注册
  // 不改变本轮各槽的触发顺序。某个回调失败只终结它自己的等待，不拦住其余回调
  //（上游 `SlotRegistry.inject` 的 changed：stop 后经微任务重新抛出）。
  let flushing = false;
  const runWaiting = () => {
    if (flushing) return;
    flushing = true;
    try {
      for (const [key, entries] of waiting) {
        if (core.spec(key) === undefined) continue;
        waiting.delete(key);
        for (const entry of entries) {
          if (entry.stopped) continue;
          try {
            entry.disposeActive = install(entry.callback);
          } catch (error) {
            delayedFailures.push(error);
          }
        }
      }
    } finally {
      flushing = false;
    }
  };
  const facade = {
    injected,
    registered,
    delayedFailures,
    /** 宿主一侧的声明：进真实 SlotCore，不计入小原 Work 占位。 */
    declare(options, component) {
      const dispose = core.register(options, component);
      runWaiting();
      return dispose;
    },
    register(options, component) {
      const dispose = core.register(options, component);
      registered.push({ options, component, dispose });
      runWaiting();
      return dispose;
    },
    inject(key, callback) {
      injected.push(key);
      // 上游 SlotRegistry.inject：控制器经调用方插件的 ctx.effect 安装，停用即撤回与取消等待。
      const adopt = () => {
        const entry = { callback, stopped: false, disposeActive: null };
        const stop = () => {
          if (entry.stopped) return;
          entry.stopped = true;
          entry.disposeActive?.();
        };
        if (core.spec(key) !== undefined) entry.disposeActive = install(callback);
        else (waiting.get(key) ?? waiting.set(key, []).get(key)).push(entry);
        return stop;
      };
      return ctx ? ctx.effect(adopt) : adopt();
    },
  };
  return facade;
}

const Null = () => null;
function OfficialWhale() {
  return createElement('svg', { 'aria-hidden': 'true' }, createElement('path', { d: 'whale' }));
}
function OfficialWordmark() {
  return createElement('svg', { 'aria-hidden': 'true' }, createElement('path', { d: 'wordmark' }));
}

/** 上游 `@deepseek-ai/dsh-client-ui-brand-official` 做的事：不给 priority（即 0）占品牌位与首页帧。 */
function declareUpstreamSeats(core) {
  core.register({ name: 'root', children: { ...UPSTREAM_SEATS } }, Null);
}
function occupyAsUpstream(core, priority) {
  const options = (name) => (priority === undefined ? { name } : { name, priority });
  core.register(options('sidebar.brand.mark'), OfficialWhale);
  core.register(options('sidebar.brand.name'), OfficialWordmark);
  core.register(options('conversation.hero.brand.mark'), OfficialWhale);
  core.register({ ...options('conversation.hero.frame'), id: 'pixel-whale' }, OfficialWhale);
}

function makeElement(tag, attrs = {}) {
  const attributes = new Map(Object.entries(attrs));
  return {
    tagName: tag.toUpperCase(),
    // 与真实 DOM 一致：id 属性与 attribute 互为映射。
    get id() {
      return attributes.get('id') ?? '';
    },
    set id(value) {
      attributes.set('id', String(value));
    },
    parentElement: null,
    children: [],
    textContent: '',
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
      this.parentElement = null;
    },
    querySelectorAll(selector) {
      return this.children.filter((child) => child.tagName === selector.toUpperCase());
    },
    get isConnected() {
      return this.parentElement === null ? this.tagName === 'HTML' : this.parentElement.isConnected;
    },
  };
}

/** 上游 rc.5 `dsh-web-frontend/dist/index.html` 的 `<head>`，逐条照抄。 */
function upstreamHead() {
  const head = makeElement('head');
  head.appendChild(makeElement('link', { rel: 'manifest', href: './manifest.webmanifest' }));
  head.appendChild(makeElement('link', { rel: 'apple-touch-icon', href: './apple-touch-icon.png' }));
  head.appendChild(makeElement('meta', { name: 'mobile-web-app-capable', content: 'yes' }));
  head.appendChild(makeElement('meta', { name: 'apple-mobile-web-app-title', content: 'DSH' }));
  head.appendChild(makeElement('link', { rel: 'icon', type: 'image/svg+xml', href: './favicon-dark.svg', media: '(prefers-color-scheme: dark)' }));
  head.appendChild(makeElement('link', { rel: 'icon', type: 'image/svg+xml', href: './favicon.svg', media: '(prefers-color-scheme: light)' }));
  return head;
}
const linksOf = (head, rel) => head.querySelectorAll('link').filter((link) => link.getAttribute('rel') === rel);
const metaOf = (head, name) => head.querySelectorAll('meta').find((meta) => meta.getAttribute('name') === name);

function makeDocument({ title = 'DeepSeek Harness', head = upstreamHead(), baseURI = 'http://app.corp.example/' } = {}) {
  const html = makeElement('html');
  html.appendChild(head);
  return {
    title,
    head,
    baseURI,
    documentElement: html,
    createElement: (tag) => makeElement(tag),
    getElementById: (id) => head.children.find((child) => child.getAttribute('id') === id) ?? null,
  };
}

const manifestOf = (plugin, doc) =>
  JSON.parse(decodeURIComponent(linksOf(doc.head, 'manifest')[0].getAttribute('href').slice('data:application/manifest+json,'.length)));

/** 插件的 Cordis 上下文：效果登记在 `disposers`，`slots` 即挂在同一上下文上的替身。 */
function createEffectContext(core) {
  const disposers = [];
  const ctx = {
    disposers,
    slots: null,
    effect(fn) {
      const dispose = fn();
      disposers.push(dispose);
      return dispose;
    },
  };
  ctx.slots = createSlotsFacade(core, ctx);
  return ctx;
}

function seatRecord(facade, name) {
  const records = facade.registered.filter((record) => record.options.name === name);
  assert.equal(records.length, 1, `${name} 应恰好注册一次`);
  return records[0];
}

function applyWithUpstream() {
  const core = new SlotCore();
  declareUpstreamSeats(core);
  occupyAsUpstream(core, undefined);
  const { plugin } = loadBrandClient();
  const facade = createSlotsFacade(core);
  plugin.apply({ slots: facade });
  return { core, plugin, facade };
}

// ── 清单与模块形态 ────────────────────────────────────────────────────────────

test('清单形态：Web 客户端注入 slots，测试用的 SlotCore 钉在 DSH 基线', async () => {
  const pkg = JSON.parse(await readFile(join(PKG_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./client'], './client.js');
  assert.equal(pkg.files.includes('client.js'), true);
  assert.deepEqual(pkg.dsh?.client, { platform: 'web', immediately: true, inject: ['slots'] }, '品牌位经 ctx.slots 注册，客户端必须声明注入 slots');
  const baseline = (await readFile(join(REPO_ROOT, '.dsh-version'), 'utf8')).trim();
  assert.equal(pkg.devDependencies?.['@deepseek-ai/dsh-client-ui-slots'], baseline, '遮蔽语义随上游版本走，SlotCore 必须钉在基线版本');
  // 浏览器半只向宿主要 React：按发布闭包规则写成可选的宿主 peer，装错环境时报错而不是在页面里炸。
  assert.deepEqual(pkg.peerDependencies, { react: '>=18' });
  assert.deepEqual(pkg.peerDependenciesMeta, { react: { optional: true } });
});

test('插件声明 slots 服务，只向宿主要 React', () => {
  const { plugin, required } = loadBrandClient();
  assert.equal(typeof plugin.apply, 'function');
  assert.deepEqual([...(plugin.inject ?? [])], ['slots'], '未声明的服务读取会被客户端运行器拒绝');
  assert.deepEqual(required, ['react'], '单文件、无构建步骤：除宿主 React 外不 require 任何模块');
});

test('单文件内的边界锚点齐全，段序单向依赖', () => {
  const anchors = ['// §1 品牌常量', '// §2 页面身份：标题、图标链接、Web 应用清单与安装名', '// §3 品牌位占位：上游声明的三个 single 槽', '// §4 装配'];
  const positions = anchors.map((anchor) => {
    const at = source.indexOf(anchor);
    assert.ok(at >= 0, `缺少锚点 ${anchor}`);
    return at;
  });
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), '常量 ← 页面身份 ← 品牌位 ← 装配，顺序不得倒置');
  assert.doesNotMatch(source, /^\s*(?:import|export)\s/mu, '客户端是 __ModuleLoader__ 单文件 bundle，不进 Node 模块图');
});

// ── 品牌位注册 ────────────────────────────────────────────────────────────────

test('品牌位：等品牌与首页帧槽声明后注册小原 Work 占位，优先级低于上游默认值', () => {
  const { facade } = applyWithUpstream();
  assert.deepEqual(facade.injected, Object.keys(UPSTREAM_SEATS), '每个品牌位都经 slots.inject 等待声明，不在声明前注册');
  assert.deepEqual(
    facade.registered.map((record) => record.options.name),
    Object.keys(UPSTREAM_SEATS),
  );
  for (const record of facade.registered) {
    assert.equal(typeof record.component, 'function', `${record.options.name} 的占位应是组件`);
    assert.ok(Number.isInteger(record.options.priority) && record.options.priority < 0, `${record.options.name} 必须带小于 0 的显式优先级，实际 ${record.options.priority}`);
  }
});

test('声明未到时不注册，声明落地后补齐', () => {
  const core = new SlotCore();
  const { plugin } = loadBrandClient();
  const facade = createSlotsFacade(core);
  plugin.apply({ slots: facade });
  assert.deepEqual(facade.registered, [], '上游尚未声明品牌位时不注册，否则 SlotCore 会抛 “slot … is not declared”');
  assert.deepEqual(facade.injected, ['sidebar.brand.mark', 'conversation.hero.brand.mark', 'conversation.hero.frame'], '品牌名随品牌标成对注册，它的等待挂在品牌标的声明之后');
  facade.declare({ name: 'root', children: { ...UPSTREAM_SEATS } }, Null);
  assert.deepEqual(
    facade.registered.map((record) => record.options.name),
    Object.keys(UPSTREAM_SEATS),
  );
});

test('遮蔽：上游官方占位仍在时，小原 Work 占位胜出而不抛错，卸载后原样交还', () => {
  const { core, facade } = applyWithUpstream();
  const singleSeats = [
    ['sidebar.brand.mark', OfficialWhale],
    ['sidebar.brand.name', OfficialWordmark],
    ['conversation.hero.brand.mark', OfficialWhale],
  ];
  for (const [name, upstream] of singleSeats) {
    const heluo = seatRecord(facade, name).component;
    assert.deepEqual(core.entries(name).map((entry) => entry.component), [heluo, upstream], `${name}：小原 Work 优先级在前`);
    assert.deepEqual(core.entriesOfSlot(name).map((entry) => entry.component), [heluo], `${name}：single 槽只有一个 cell，渲染的是小原 Work 占位`);
  }
  const frameLayer = seatRecord(facade, 'conversation.hero.frame').component;
  assert.deepEqual(core.entriesOfSlot('conversation.hero.frame').map((entry) => entry.component), [frameLayer, OfficialWhale]);
  for (const record of facade.registered) record.dispose();
  for (const [name, upstream] of [...singleSeats, ['conversation.hero.frame', OfficialWhale]]) {
    assert.deepEqual(core.entriesOfSlot(name).map((entry) => entry.component), [upstream], `${name}：卸载后交还给上游占位`);
  }
});

test('反向（变异证明）：去掉优先级会被 SlotCore 拒绝，调高优先级则让位给上游', () => {
  const { facade } = applyWithUpstream();
  const { options, component } = seatRecord(facade, 'sidebar.brand.mark');
  const withUpstreamOccupant = () => {
    const core = new SlotCore();
    declareUpstreamSeats(core);
    core.register({ name: 'sidebar.brand.mark' }, OfficialWhale);
    return core;
  };
  assert.doesNotThrow(() => withUpstreamOccupant().register(options, component), '客户端实际给出的优先级应能遮蔽上游');
  assert.throws(
    () => withUpstreamOccupant().register({ ...options, priority: undefined }, component),
    /already has a registration.*register at a different priority to shadow it/u,
    '与上游同优先级会让整个插件激活失败',
  );
  const overshadowed = withUpstreamOccupant();
  overshadowed.register({ ...options, priority: 10 }, component);
  assert.equal(overshadowed.entriesOfSlot('sidebar.brand.mark')[0].component, OfficialWhale, '数值更大即渲染在后，侧栏仍是上游鲸鱼标');
});

test('插槽注册失败不拖垮其余品牌位与页面身份，并把错误留在控制台', () => {
  const core = new SlotCore();
  declareUpstreamSeats(core);
  core.register({ name: 'sidebar.brand.mark' }, OfficialWhale);
  // 品牌名位已被同优先级占住：小原 Work 在这一位的注册必然冲突。
  core.register({ name: 'sidebar.brand.name', priority: -10 }, OfficialWordmark);
  core.register({ name: 'conversation.hero.brand.mark' }, OfficialWhale);
  const doc = makeDocument();
  const { plugin, warnings } = loadBrandClient({ globals: { document: doc } });
  const ctx = createEffectContext(core);
  plugin.apply(ctx);
  assert.equal(core.entriesOfSlot('sidebar.brand.mark')[0].component, OfficialWhale, '成对的侧栏占位事务安装：品牌名失败时品牌标一并撤回，不留半套品牌');
  assert.equal(core.entriesOfSlot('sidebar.brand.name')[0].component, OfficialWordmark);
  assert.equal(core.entriesOfSlot('conversation.hero.brand.mark')[0].component, seatRecord(ctx.slots, 'conversation.hero.brand.mark').component, '首页品牌位独立注册，不受侧栏冲突影响');
  assert.equal(doc.title, '小原 Work', '页面身份不因插槽冲突丢失');
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0].at(-1)?.message ?? warnings[0].at(-1)), /already has a registration/u, '冲突原因必须可见');
});

// ── 占位组件 ──────────────────────────────────────────────────────────────────

function findNodes(node, predicate) {
  if (!node || typeof node !== 'object') return [];
  const hits = predicate(node) ? [node] : [];
  for (const child of node.children ?? []) hits.push(...findNodes(child, predicate));
  return hits;
}

test('侧栏横幅在展开时放大完整小原，收起时保留宿主标记尺寸，首页沿用苍螭帧层', async () => {
  const { facade } = applyWithUpstream();

  const mark = render(seatRecord(facade, 'sidebar.brand.mark').component({ size: 24 }))[0];
  assert.equal(mark.type, 'img');
  assert.equal(mark.props.width, 24);
  assert.equal(mark.props.height, 24);
  assert.equal(mark.props.alt, '');
  assert.equal(mark.props['aria-hidden'], 'true', '品牌位是装饰图形，宿主容器已对读屏隐藏');
  assert.equal(mark.props.style.objectFit, 'contain');
  assert.match(mark.props.src, /^data:image\/png;base64,/u);
  const document = makeDocument();
  loadBrandClient({ globals: { document } }).plugin.apply({});
  const { textContent: css } = document.getElementById('heluo-forge-brand-style');
  const expandedRule = /button:has\(\.heluo-brand-name\)\s+\.heluo-sidebar-mark\s*\{([^}]+)\}/u.exec(css);
  assert.ok(expandedRule, '角色放大只发生在带字标的展开按钮内');
  assert.match(expandedRule[1], /inline-size:\s*30px/u);
  assert.match(expandedRule[1], /block-size:\s*30px/u);
  const expandedButtonRule = /button:has\(\.heluo-brand-name\)\s*\{([^}]+)\}/u.exec(css);
  assert.ok(expandedButtonRule, '展开按钮应参与响应式横向伸缩并融入原生侧栏');
  assert.match(expandedButtonRule[1], /flex:\s*1 1 auto/u);
  assert.match(expandedButtonRule[1], /background:\s*transparent/u);
  const brandNameRule = /\.heluo-brand-name\s*\{([^}]+)\}/u.exec(css);
  assert.ok(brandNameRule, '展开品牌名应具备响应式宽度规则');
  assert.match(brandNameRule[1], /inline-size:\s*100%/u);
  assert.match(css, /--heluo-sidebar-text:\s*var\(--dsw-alias-label-primary/u, '侧栏文字应绑定 DSH 主文本语义令牌');
  assert.match(css, /--heluo-sidebar-hero-start:\s*#/u, '侧栏主字标应定义品牌蓝青渐变色值令牌');
  assert.match(css, /--heluo-sidebar-ai-start:\s*#/u, '侧栏应定义智核上标蓝青渐变起始令牌');
  assert.match(css, /--heluo-sidebar-ai-glow:\s*rgba\(/u, '侧栏应定义双主题独立的智核上标光晕令牌');
  assert.match(css, /--heluo-sidebar-mark-filter:\s*none/u, '侧栏小原应保持主标原色，不叠加变色滤镜');
  assert.match(css, /--heluo-sidebar-mark-hover-filter:/u, '侧栏小原悬停滤镜应分主题独立定义');
  assert.match(css, /@keyframes\s+heluo-ai-star-breathe\b/u, '智核上标暖金星芒应配套常开呼吸微动效');
  assert.match(css, /@keyframes\s+heluo-ai-sheen-sweep\b/u, '智核上标应配套克制琉璃扫光动效');
  assert.doesNotMatch(css, /\.heluo-brand-name::before/u, '极简原生方案不叠加拟物胶囊或光晕底板');
  assert.doesNotMatch(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)/u,
    '侧栏品牌的智芒呼吸、琉璃扫光与悬停微动效常开，样式不再按系统减动效关闭',
  );
  assert.doesNotMatch(css, /translateY\(10%\)/u, '瓷白主图标应居于徽章正中，不再沿用透明切底立绘的 10% 下移偏移');
  assert.doesNotMatch(css, /calc\(10%\s*\+/u, '小原姿态容器不应叠加 10% 下移偏移，避免瓷白主图标底部被裁切');
  assert.match(css, /\.heluo-hero-emblem\s*\{[^}]*width:\s*calc\(var\(--heluo-hero-mark-size\)\s*\+\s*10px\)[^}]*background:\s*transparent/u, '小原图标应放大且下方不留深蓝色底块');
  assert.doesNotMatch(css, /\[data-heluo-mascot='away'\]\s+\.heluo-hero-emblem/u, '小原驭龙离位后原地只保留外面光框，不显示底块或星芒');
  assert.match(css, /\[data-heluo-mascot='away'\]\s+\.heluo-hero-frame-svg/u, '小原驭龙离位后外面光框应呈现虚席以待微呼吸');
  assert.match(css, /\.heluo-hero-mark-img\s*\{[^}]*transform:\s*scale\(1\.055\)/u, '瓷白主图标应微幅放大铺满超椭圆边框，消除边缘接缝');
  assert.match(css, /--heluo-hero-badge-dot:/u, '工作台徽章指示点应使用双主题 CSS 变量');
  assert.match(css, /@media\s*\(max-width:\s*480px\)[\s\S]*\.heluo-hero-headline\s*\{[^}]*clamp\(/u, '窄屏下主标题应通过 clamp 自适应缩放');

  const hero = render(seatRecord(facade, 'conversation.hero.brand.mark').component({ size: 34, className: 'host-hero-mark' }))[0];
  assert.equal(hero.type, 'span');
  assert.equal(hero.props['data-heluo-hero-brand'], '1');
  assert.equal(findNodes(hero, (n) => n.props?.className === 'heluo-hero-emblem').length, 1, '右侧小原应置于底座化方圆徽章内，消除悬空截断感');
  assert.equal(findNodes(hero, (n) => n.props?.className === 'heluo-hero-divider').length, 1, '右侧整体品牌锁标应包含竖向分隔光丝');
  assert.equal(findNodes(hero, (n) => n.props?.className === 'heluo-hero-ai-sup').length, 0, '首页锁标不重复显示侧栏 ✦AI 上标');
  const heroImgs = findNodes(hero, (n) => n.type === 'img');
  assert.equal(heroImgs.length, 1);
  assert.equal(heroImgs[0].props.width, 34);
  assert.equal(heroImgs[0].props.height, 34);
  assert.equal(heroImgs[0].props.className, 'host-hero-mark heluo-hero-mark-img', '首页品牌位必须保留宿主类名，几何与悬停动效由它维持');
  assert.equal(textOf(hero), '原启新境小原 Work你的专属智能工作台，让每一个想法快速落地', '首页按「原启新境 + 小原 Work 胶囊 / 你的专属智能工作台，让每一个想法快速落地」呈现，去冗余且不重复英文名');
  const heroBadgeBrand = findNodes(hero, (n) => n.props?.className === 'heluo-hero-badge-brand');
  assert.equal(heroBadgeBrand.length, 1, '首页胶囊应包含品牌名节点');
  assert.equal(textOf(heroBadgeBrand[0]), '小原 Work', '首页胶囊 DOM 文本必须保留标准半角空格，选中复制不得粘连为小原Work');
  assert.equal(heroBadgeBrand[0].props['aria-label'], undefined, '裸 span 不再使用无效 aria-label，直接以真实文本「小原 Work」供读屏与复制');
  assert.equal(findNodes(hero, (n) => n.props?.className === 'heluo-hero-subbrand-en').length, 0, '首页不得出现 小原 Work · XIAOYUAN WORK 叠词');

  const name = render(seatRecord(facade, 'sidebar.brand.name').component({}))[0];
  assert.equal(name.type, 'span');
  assert.equal(name.props.title, '小原 Work');
  assert.equal(name.props.role, 'img', '按图形字标向读屏呈现完整名称');
  assert.equal(name.props['aria-label'], '小原 Work');
  assert.equal(name.children.length, 2, '侧栏字标由一体化转曲矢量「小原 Work」+ 右上角精雕智核上标 ✦AI 组成');
  assert.equal(name.children[0].type, 'svg');
  assert.equal(name.children[0].props.className, 'heluo-brand-hero');
  assert.match(name.children[0].props.viewBox, /^0 0 [0-9]+ [0-9]+$/u);
  assert.equal(name.children[0].props['aria-hidden'], 'true');
  assert.equal(findNodes(name.children[0], (n) => n.type === 'linearGradient').length, 1, '字标「Work」应使用品牌渐变');
  assert.equal(findNodes(name.children[0], (n) => n.type === 'path' && n.props?.d?.length > 100).length, 2, '「小原」与「Work」均应内联完整转曲矢量路径，避免跨平台字体漂移');
  assert.equal(findNodes(name.children[0], (n) => n.type === 'text').length, 0, '侧栏字标 SVG 不应包含活体 <text> 节点');
  assert.equal(name.children[1].type, 'svg');
  assert.equal(name.children[1].props.className, 'heluo-brand-ai-sup');
  assert.equal(name.children[1].props.width, 34);
  assert.equal(name.children[1].props.height, 15);
  assert.equal(name.children[1].props.viewBox, '0 0 68 30');
  assert.equal(name.children[1].props['aria-hidden'], 'true');
  assert.equal(findNodes(name.children[1], (n) => n.props?.className === 'heluo-ai-star').length, 1, '智核上标应包含暖金四角星芒 ✦');
  assert.equal(findNodes(name.children[1], (n) => n.props?.className === 'heluo-ai-sheen').length, 1, '智核上标应包含琉璃斜扫光层');

  const content = createElement('section', { id: 'scroll' }, 'ok');
  const frame = seatRecord(facade, 'conversation.hero.frame').component;
  const [frameHero] = findNodes(frame({ hero: true, children: content }), (n) => n.props?.className === 'heluo-hero-frame');
  assert.equal(frameHero.props.className, 'heluo-hero-frame');
  assert.equal(findNodes(frameHero, (n) => n.props?.['data-heluo-cangchi-canvas'] === '1').length, 1);
  assert.equal(frameHero.children.at(-1), content);

  const [frameChat] = findNodes(frame({ hero: false, children: content }), (n) => n.props?.className === 'heluo-hero-frame');
  assert.equal(frameChat.type, frameHero.type, '切换首页与对话态时宿主子节点的父级保持稳定');
  assert.equal(frameChat.props.className, 'heluo-hero-frame');
  assert.equal(frameChat.props.onClick, undefined);
  assert.equal(frameChat.props.onDoubleClick, undefined);
  assert.deepEqual(frameChat.children, [...frameHero.children.slice(0, -1).map(() => null), content], '只移除装饰层，宿主子节点保持位置');

  const iconSvg = await readFile(join(PKG_ROOT, 'icon.svg'), 'utf8');
  const svgPathMatch = iconSvg.match(/<path d="([^"]+)"/u);
  assert.ok(svgPathMatch, 'icon.svg 应包含苍螭主路径');
  assert.equal(source.includes(svgPathMatch[1].replace(/\s+/gu, ' ').trim().slice(0, 60)), true, 'client.js 应沿用历史苍螭运动路径');
});

test('首页图标尺寸由宿主尺寸驱动', () => {
  const { facade } = applyWithUpstream();
  const mark = seatRecord(facade, 'conversation.hero.brand.mark').component;
  for (const size of [34, 48]) {
    const hero = render(mark({ size }))[0];
    const [badge] = findNodes(hero, (node) => node.props?.className?.split(' ').includes('heluo-hero-mark'));
    assert.equal(badge.props.style?.['--heluo-hero-mark-size'], `${size}px`);
  }
});

test('首页装饰脉冲在五秒内结束', () => {
  const document = makeDocument();
  const { plugin } = loadBrandClient({ globals: { document } });
  plugin.apply({});
  const { textContent } = document.getElementById('heluo-forge-brand-style');
  const pulses = [...textContent.matchAll(/animation:\s*heluo-ai-pulse (\d+(?:\.\d+)?)s ease-in-out ([^;\s]+)/gu)];
  assert.ok(pulses.length > 0, '品牌样式应包含脉冲动效');
  for (const [, seconds, iterations] of pulses) {
    const total = Number(seconds) * Number(iterations);
    assert.ok(total > 0 && total <= 5, '装饰脉冲总时长应在五秒以内');
  }
});

function domRect(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function mountCangchiFrame({
  hidden = false,
  width = 1200,
  height = 720,
  left = 0,
  top = 40,
  titleRect = domRect(left + width * 0.35, top + height * 0.34, width * 0.3, 50),
  badgeRect,
  composerRect,
  reducedMotion = false,
  titleReady = true,
  badgeReady = true,
  physicalRiderReady = true,
  digitalRiderReady = true,
  selectedTextRects,
} = {}) {
  const rafQueue = new Map();
  const resizeObservers = [];
  const mutationObservers = [];
  let nextRaf = 0;
  let nowMs = 1000;
  let onMotionChange;
  let darkTheme = false;
  let computedStyleCalls = 0;
  let layoutReads = 0;
  const drawCalls = {
    clear: 0, fill: 0, measureText: 0, emblem: 0, mainMask: 0, texts: new Set(),
    codeColors: new Set(), codeTexts: new Set(),
    bounds: null, paints: [], flightPaints: [],
  };
  const mascotDraws = { main: [], flight: [] };
  const gloveMaterials = new Map([['#ffe2a2', 'pixels'], ['#84efff', 'code']]);
  const mascotStyles = new Map();
  const mascotAttrs = new Map();

  function recordPoint(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    drawCalls.bounds ??= { minX: x, maxX: x, minY: y, maxY: y };
    if (x < drawCalls.bounds.minX) drawCalls.bounds.minX = x;
    if (x > drawCalls.bounds.maxX) drawCalls.bounds.maxX = x;
    if (y < drawCalls.bounds.minY) drawCalls.bounds.minY = y;
    if (y > drawCalls.bounds.maxY) drawCalls.bounds.maxY = y;
  }

  function makeCtx(layer) {
    const isMain = layer === 'main';
    const stateStack = [];
    let matrix = [1, 0, 0, 1, 0, 0];
    let path = [];
    let lastPoint;
    let ellipseCenter;

    function point(x, y) {
      const [a, b, c, d, e, f] = matrix;
      return [a * x + c * y + e, b * x + d * y + f];
    }

    // 采样曲线本身，以免把路径外的贝塞尔控制点误判成已绘制像素。
    function curveTo(controls, end) {
      const points = [lastPoint ?? controls[0], ...controls, end];
      for (let sample = 1; sample < 8; sample++) {
        const t = sample / 8;
        const interpolated = [...points];
        for (let remaining = points.length - 1; remaining > 0; remaining--) {
          for (let i = 0; i < remaining; i++) {
            const [x, y] = interpolated[i];
            const [nextX, nextY] = interpolated[i + 1];
            interpolated[i] = [x + (nextX - x) * t, y + (nextY - y) * t];
          }
        }
        path.push(interpolated[0]);
      }
      lastPoint = end;
      path.push(end);
    }

    // 记录裁剪前的绘图范围，让遮挡用例也能发现被裁掉的龙身。
    function paint(ctx, points, style, width = 0) {
      if (layer === 'flight' && ctx.globalAlpha >= 0.02 && points.length) {
        drawCalls.flightPaints.push({ colors: style?.stops ?? [style], points });
      }
      if (!isMain || ctx.globalAlpha < 0.02 || !points.length) return;
      const margin = width * Math.hypot(matrix[0], matrix[1]) / 2;
      const minX = Math.min(...points.map(([x]) => x)) - margin;
      const maxX = Math.max(...points.map(([x]) => x)) + margin;
      const minY = Math.min(...points.map(([, y]) => y)) - margin;
      const maxY = Math.max(...points.map(([, y]) => y)) + margin;
      recordPoint(minX, minY);
      recordPoint(maxX, maxY);
      drawCalls.paints.push({ colors: style?.stops ?? [style], points, margin, gradientEnd: style?.end });
    }

    return {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      setTransform(...values) { matrix = values; },
      transform(a, b, c, d, e, f) {
        const [m0, m1, m2, m3] = matrix;
        matrix = [m0 * a + m2 * b, m1 * a + m3 * b, m0 * c + m2 * d, m1 * c + m3 * d, ...point(e, f)];
      },
      clearRect() {
        if (layer) mascotDraws[layer].length = 0;
        if (layer === 'flight') drawCalls.flightPaints.length = 0;
        if (isMain) {
          drawCalls.clear += 1;
          drawCalls.bounds = null;
          drawCalls.paints.length = 0;
        }
      },
      save() {
        const { globalAlpha, globalCompositeOperation, lineWidth, fillStyle, strokeStyle } = this;
        stateStack.push({ matrix, globalAlpha, globalCompositeOperation, lineWidth, fillStyle, strokeStyle });
      },
      restore() {
        const { matrix: previous, ...style } = stateStack.pop();
        matrix = previous;
        Object.assign(this, style);
      },
      translate(x, y) {
        const [a, b, c, d] = matrix;
        matrix = [a, b, c, d, ...point(x, y)];
      },
      rotate(angle) {
        const [a, b, c, d, e, f] = matrix;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        matrix = [a * cos + c * sin, b * cos + d * sin, c * cos - a * sin, d * cos - b * sin, e, f];
      },
      scale(x, y) {
        const [a, b, c, d, e, f] = matrix;
        matrix = [a * x, b * x, c * y, d * y, e, f];
      },
      beginPath() { path = []; lastPoint = undefined; ellipseCenter = undefined; },
      closePath() {},
      moveTo(x, y) { this.lineTo(x, y); },
      lineTo(x, y) {
        lastPoint = point(x, y);
        path.push(lastPoint);
      },
      quadraticCurveTo(cx, cy, x, y) { curveTo([point(cx, cy)], point(x, y)); },
      bezierCurveTo(cx, cy, dx, dy, x, y) { curveTo([point(cx, cy), point(dx, dy)], point(x, y)); },
      arc(x, y, radius, start, end) { this.ellipse(x, y, radius, radius, 0, start, end); },
      ellipse(x, y, rx, ry, rotation = 0, start = 0, end = 2 * Math.PI) {
        ellipseCenter = point(x, y);
        if (isMain && rx > 45 && ry > 20) drawCalls.orbit = { x, y, rx, ry };
        for (let step = 0; step <= 12; step++) {
          const angle = start + (end - start) * step / 12;
          const px = rx * Math.cos(angle);
          const py = ry * Math.sin(angle);
          this.lineTo(x + px * Math.cos(rotation) - py * Math.sin(rotation), y + px * Math.sin(rotation) + py * Math.cos(rotation));
        }
      },
      rect(x, y, w, h) {
        this.moveTo(x, y);
        this.lineTo(x + w, y);
        this.lineTo(x + w, y + h);
        this.lineTo(x, y + h);
      },
      clip() {},
      setLineDash() {},
      fill(pathObject) {
        drawCalls.fill += 1;
        if (isMain && pathObject && this.globalAlpha > 0) drawCalls.emblem += 1;
        if (!pathObject) paint(this, path, this.fillStyle);
        if (layer && ellipseCenter && gloveMaterials.has(this.fillStyle) && this.globalAlpha > 0) {
          mascotDraws[layer].push({ part: 'hand', mode: gloveMaterials.get(this.fillStyle), center: ellipseCenter, seat: point(0, 0) });
        }
      },
      stroke(pathObject) {
        if (!pathObject) paint(this, path, this.strokeStyle, this.lineWidth);
      },
      fillRect(x, y, w, h) {
        paint(this, [point(x, y), point(x + w, y), point(x, y + h), point(x + w, y + h)], this.fillStyle);
      },
      fillText(text, x, y) {
        if (isMain) {
          if (this.globalAlpha >= 0.02) drawCalls.texts.add(String(text));
          paint(this, [point(x, y)], this.fillStyle);
        } else {
          drawCalls.codeColors.add(this.fillStyle);
          drawCalls.codeTexts.add(String(text));
        }
      },
      measureText(t) { drawCalls.measureText += 1; return { width: t.length * 5 }; },
      drawImage(image, ...coords) {
        if (isMain && this.globalCompositeOperation === 'destination-in') drawCalls.mainMask += 1;
        if (layer && image.tagName === 'IMG' && this.globalAlpha > 0) {
          const cropped = coords.length === 8;
          const [sx, sy, sw, sh] = cropped ? coords.slice(0, 4) : [0, 0, image.naturalWidth, image.naturalHeight];
          const [x, y, width = sw, height = sh] = cropped ? coords.slice(4) : coords;
          const draw = { src: image.src, center: point(x + width / 2, y + height / 2) };
          // The middle of the faceplate in the registered 84 px portrait or 192 px Sun Wuyuan master sprite.
          if (image.naturalWidth === 84 && sx <= 42 && sx + sw > 42 && sy <= 50 && sy + sh > 50) {
            draw.visor = point(x + width * (42 - sx) / sw, y + height * (50 - sy) / sh);
          } else if (image.naturalWidth === 192) {
            draw.visor = point(x + width * 0.71, y + height * 0.43);
          }
          mascotDraws[layer].push(draw);
        }
      },
      createLinearGradient(_x0, _y0, x1, y1) {
        return { end: point(x1, y1), stops: [], addColorStop(_offset, color) { this.stops.push(color); } };
      },
      createRadialGradient() { return this.createLinearGradient(0, 0, 0, 0); },
    };
  }

  function makeCanvas(doc, layer) {
    const attrs = new Map();
    const ctx = makeCtx(layer);
    return {
      clientWidth: width,
      clientHeight: height,
      width: 0,
      height: 0,
      ownerDocument: doc,
      getBoundingClientRect() {
        layoutReads += 1;
        return domRect(left, top, this.clientWidth, this.clientHeight);
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
      getContext: () => ctx,
    };
  }

  const offscreenCanvases = [];
  const fakeDoc = Object.assign(new EventTarget(), {
    hidden,
    documentElement: {},
    activeElement: null,
    createElement(tag) {
      if (tag === 'img') return new FakeImage();
      const canvas = makeCanvas(fakeDoc);
      offscreenCanvases.push(canvas);
      return canvas;
    },
  });

  class FakeElement extends EventTarget {
    constructor(tagName = 'DIV') {
      super();
      this.tagName = tagName;
      this.ownerDocument = fakeDoc;
    }
    focus() { fakeDoc.activeElement = this; }
    closest(selectors) {
      const tag = this.tagName.toLowerCase();
      const match = selectors.split(',').some((selector) => {
        const prefix = selector.trim().split(':')[0];
        return prefix === tag || (prefix === '[contenteditable]' && this.isContentEditable);
      });
      return match ? this : null;
    }
  }
  class FakeImage extends FakeElement {
    constructor() { super('IMG'); }
    set src(uri) { this.bitmap = decodePng(uri); this.uri = uri; }
    get src() { return this.uri; }
    get naturalWidth() {
      const width = this.bitmap?.readUInt32BE(16) ?? 0;
      if (!width) return 0;
      if (this.bitmap.equals(WUYUAN_PHYSICAL_BYTES)) return physicalRiderReady ? width : 0;
      if (this.bitmap.equals(WUYUAN_DIGITAL_BYTES)) return digitalRiderReady ? width : 0;
      return badgeReady ? width : 0;
    }
    get naturalHeight() { return this.naturalWidth ? this.bitmap.readUInt32BE(20) : 0; }
    get complete() { return this.naturalWidth > 0; }
  }
  const titleNode = Object.assign(new FakeElement('SPAN'), {
    getBoundingClientRect() { layoutReads += 1; return titleRect; },
    querySelector: (selector) => selector === '.heluo-hero-mark' ? markNode : null,
  });
  const badgeNode = Object.assign(new FakeElement('SPAN'), {
    getBoundingClientRect() {
      layoutReads += 1;
      return badgeRect ?? domRect(titleRect.left, titleRect.top + 3, 44, 44);
    },
  });
  const markNode = Object.assign(new FakeElement('BUTTON'), {
    parentElement: null,
    getBoundingClientRect: () => badgeNode.getBoundingClientRect(),
    querySelector: (selector) => selector === '.heluo-hero-emblem' ? badgeNode : null,
    setAttribute: (key, value) => mascotAttrs.set(key, value),
    getAttribute: (key) => mascotAttrs.get(key) ?? null,
    removeAttribute: (key) => mascotAttrs.delete(key),
    style: {
      setProperty: (key, value) => mascotStyles.set(key, value),
      removeProperty: (key) => mascotStyles.delete(key),
    },
  });

  let loaded = null;
  const sandbox = {
    window: Object.assign(new EventTarget(), {
      __ModuleLoader__: { load(entry) { loaded = entry; } },
      innerWidth: left + width || 1200,
      innerHeight: top + height || 760,
      matchMedia: (query) => ({
        get matches() { return query.includes('reduced-motion') ? reducedMotion : false; },
        addEventListener(_type, callback) {
          if (query.includes('reduced-motion')) onMotionChange = callback;
        },
        removeEventListener() {
          if (query.includes('reduced-motion')) onMotionChange = undefined;
        },
      }),
    }),
    getComputedStyle: () => {
      computedStyleCalls += 1;
      const vars = darkTheme
        ? {
          '--heluo-cangchi-ink': '#818cf8',
          '--heluo-cangchi-violet': '#c084fc',
          '--heluo-cangchi-cyan': '#22d3ee',
          '--heluo-cangchi-pulse': '#e0f2fe',
          '--heluo-shenlong-body': '#dc2626',
          '--heluo-shenlong-gold': '#f59e0b',
        }
        : {
          '--heluo-cangchi-ink': '#4f46e5',
          '--heluo-cangchi-violet': '#9333ea',
          '--heluo-cangchi-cyan': '#06b6d4',
          '--heluo-cangchi-pulse': '#22d3ee',
          '--heluo-shenlong-body': '#b91c1c',
          '--heluo-shenlong-gold': '#d97706',
        };
      return {
        getPropertyValue: (name) => vars[name] ?? '',
        fontFamily: 'monospace',
      };
    },
    performance: { now: () => nowMs },
    requestAnimationFrame(fn) {
      const id = ++nextRaf;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id) => rafQueue.delete(id),
    Element: FakeElement,
    HTMLElement: FakeElement,
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback;
        this.targets = new Set();
        resizeObservers.push(this);
      }
      observe(target) { this.targets.add(target); }
      unobserve(target) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
    },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
        mutationObservers.push(this);
      }
      observe(target, options) { this.target = target; this.options = options; }
      disconnect() { this.target = null; }
    },
    Path2D: class Path2D {},
    Float64Array,
    URL,
    console,
  };
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  const plugin = loaded.factory(makeReact);
  const core = new SlotCore();
  declareUpstreamSeats(core);
  const facade = createSlotsFacade(core);
  plugin.apply({ slots: facade });

  const heroMark = seatRecord(facade, 'conversation.hero.brand.mark').component;
  const replayBeforeAttach = findNodes(render(heroMark({}))[0], (node) => node.type === 'button')[0];
  const frameTree = seatRecord(facade, 'conversation.hero.frame').component({
    hero: true, children: createElement(heroMark, {}),
  });
  const [element] = render(frameTree);
  const replayButton = () => findNodes(render(frameTree)[0], (node) => node.type === 'button')[0];
  const [canvas] = findNodes(element, (n) => n.props?.['data-heluo-cangchi-canvas'] === '1');
  const [flight] = findNodes(element, (n) => n.props?.['data-heluo-rider-flight'] === '1');
  const [brand] = findNodes(element, (n) => n.props?.['data-heluo-hero-brand'] === '1');
  const [badge] = findNodes(brand, (n) => n.props?.className === 'heluo-hero-emblem');
  const composerNode = { getBoundingClientRect() { layoutReads += 1; return composerRect; } };
  const flightNode = flight ? makeCanvas(fakeDoc, 'flight') : null;
  const frameNode = Object.assign(new FakeElement(), {
    contains: (target) => target.parentElement === frameNode,
    querySelector(selector) {
      if (selector === '[data-composer-card]') return composerRect ? composerNode : null;
      if (selector === '.heluo-hero-mark') return titleReady ? markNode : null;
      if (selector === '[data-heluo-hero-brand]') return titleReady ? titleNode : null;
      if (selector === '[data-heluo-rider-flight]') return flightNode;
      return null;
    },
  });
  markNode.parentElement = frameNode;
  if (selectedTextRects) {
    sandbox.window.getSelection = () => ({
      isCollapsed: false,
      anchorNode: { parentElement: frameNode },
      rangeCount: 1,
      getRangeAt: () => ({ getClientRects: () => selectedTextRects }),
    });
  }
  fakeDoc.querySelector = (selector) => frameNode.querySelector(selector);
  const attachTitle = () => {
    titleReady = true;
    badge.props.ref?.(badgeNode);
    brand.props.ref?.(titleNode);
    for (const observer of mutationObservers) {
      if (observer.target === frameNode && observer.options.childList) {
        observer.callback([{ type: 'childList', target: frameNode, addedNodes: [titleNode], removedNodes: [] }]);
      }
    }
  };
  const canvasNode = makeCanvas(fakeDoc, 'main');
  canvasNode.closest = (selector) => selector === '.heluo-hero-frame' ? frameNode : null;
  if (titleReady) attachTitle();
  flight?.props.ref?.(flightNode);
  canvas.props.ref(canvasNode);
  element.props.ref?.(frameNode);

  return {
    plugin,
    drawCalls,
    offscreenCanvases,
    flightCanvas: flightNode,
    replayBeforeAttach,
    replayButton,
    mascotDraws,
    mascotState: () => markNode.getAttribute('data-heluo-mascot'),
    mascotSignal: () => Number(mascotStyles.get('--mascot-star') ?? 0),
    standaloneReplayButton: () => findNodes(render(heroMark({}))[0], (node) => node.type === 'button')[0],
    mode: () => canvasNode.getAttribute('data-heluo-cangchi-mode'),
    styleReads: () => computedStyleCalls,
    scroll() { fakeDoc.dispatchEvent(new Event('scroll')); },
    layoutReads: () => layoutReads,
    pendingFrames: () => rafQueue.size,
    observedElements: () => resizeObservers.reduce((total, observer) => total + observer.targets.size, 0),
    finishImages() { badgeReady = true; physicalRiderReady = true; digitalRiderReady = true; },
    attachTitle,
    step(ms) {
      nowMs += ms;
      for (const [id, callback] of [...rafQueue]) {
        if (rafQueue.delete(id)) callback(nowMs);
      }
    },
    charButton(trigger) {
      return findNodes(render(frameTree)[0], (node) => node.type === 'button' && node.props?.['data-heluo-trigger'] === trigger)[0];
    },
    clickChar(trigger) {
      const button = this.charButton(trigger);
      assert.ok(button, `字标触发按钮 ${trigger} 应已就绪`);
      button.props.onClick({ button: 0, target: new FakeElement('BUTTON'), currentTarget: frameNode });
    },
    replay(clientX = 0, clientY = 0) {
      element.props.onDoubleClick({
        button: 0, clientX, clientY,
        target: frameNode, currentTarget: frameNode,
      });
    },
    activateBadge() {
      const button = replayButton();
      assert.ok(button, '徽章已就绪并提供原生按钮');
      const event = { button: 0, target: markNode, currentTarget: markNode };
      button.props.onClick(event);
      element.props.onDoubleClick({ ...event, currentTarget: frameNode });
    },
    focusEditor(contentEditable = false) {
      const target = new FakeElement(contentEditable ? 'DIV' : 'TEXTAREA');
      target.isContentEditable = contentEditable;
      target.parentElement = frameNode;
      target.focus();
      return target;
    },
    activeElement: () => fakeDoc.activeElement,
    edit(target, eventType) {
      const event = new Event(eventType, { cancelable: true });
      Object.defineProperty(event, 'target', { value: target });
      if (eventType === 'beforeinput') {
        Object.defineProperties(event, { inputType: { value: 'insertText' }, data: { value: '核对条目' } });
      }
      frameNode.dispatchEvent(event);
      return event;
    },
    show(visible) {
      fakeDoc.hidden = !visible;
      fakeDoc.dispatchEvent(new Event('visibilitychange'));
    },
    resize(nextWidth, nextHeight, nextTitleRect = titleRect) {
      titleRect = nextTitleRect;
      canvasNode.clientWidth = nextWidth;
      canvasNode.clientHeight = nextHeight;
      sandbox.window.innerWidth = left + nextWidth;
      sandbox.window.innerHeight = top + nextHeight;
      for (const observer of resizeObservers.filter(({ targets }) => targets.has(canvasNode))) {
        observer.callback([{ target: canvasNode, contentRect: { width: nextWidth, height: nextHeight } }]);
      }
    },
    reduceMotion(enabled = true) {
      reducedMotion = enabled;
      onMotionChange?.();
    },
    setDarkTheme(enabled) {
      darkTheme = enabled;
      for (const observer of mutationObservers) {
        if (observer.target === fakeDoc.documentElement && observer.options.attributeFilter?.includes('data-ds-dark-theme')) {
          observer.callback([{ type: 'attributes', target: fakeDoc.documentElement, attributeName: 'data-ds-dark-theme' }]);
        }
      }
    },
    dispose() {
      element.props.ref?.(null);
      canvas.props.ref(null);
      flight?.props.ref?.(null);
      brand.props.ref?.(null);
    },
  };
}

function dragonBody(paints, mode) {
  const bodyColor = mode === 'pixels' ? '#b91c1c' : '#4f46e5';
  return paints.find(({ colors, gradientEnd }) => gradientEnd && colors[0] === bodyColor && colors.length >= 3);
}

test('苍螭脊柱连续游进并兼容逐帧复用的 48 节缓冲', (t) => {
  const frame = mountCangchiFrame({ reducedMotion: true });
  t.after(frame.dispose);
  const { swimProgression, buildDragonSpine } = frame.plugin.__test__;
  const progress = Array.from({ length: 51 }, (_, index) => swimProgression(index / 50));
  assert.ok(progress.every(({ s }, index) => index === 0 || s > progress[index - 1].s));
  const strengths = progress.map(({ thrust }) => thrust);
  assert.ok(Math.max(...strengths) - Math.min(...strengths) > 0.5, '蓄力和前冲有明显强度差异');

  const first = buildDragonSpine(0.25, 450, 260, 320, 180, 540).spine;
  const later = buildDragonSpine(0.32, 450, 260, 320, 180, 540).spine;
  const pool = Array.from({ length: 48 }, () => ({}));
  const pooled = buildDragonSpine(0.25, 450, 260, 320, 180, 540, pool).spine;
  assert.equal(first.length, 48);
  assert.notEqual(first[24].x, later[24].x);
  assert.equal(pooled, pool);
  assert.deepEqual(pooled[24], { ...first[24] });
});

test('默认不自动播放，空白处双击循环触发实体金红龙与数字字符龙，画布逐帧免读样式或布局', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  const { drawCalls } = frame;
  frame.step(400);
  assert.equal(frame.mode(), null, '挂载后默认静默，不自动播放');
  assert.equal(drawCalls.bounds, null);
  assert.equal(frame.pendingFrames(), 0);

  frame.replay();
  frame.step(400);
  assert.equal(frame.mode(), 'pixels');
  assert.ok(dragonBody(drawCalls.paints, 'pixels'), '首次双击空白区域应触发实体金红龙');
  assert.ok(drawCalls.paints.some(({ colors, margin }) => margin > 0 && colors.includes('#d97706')), '实体神龙带有金色描边');
  assert.equal(drawCalls.measureText, 0, '实体龙不会构建数字纹理');
  const firstBounds = drawCalls.bounds;
  const reads = [frame.styleReads(), frame.layoutReads(), drawCalls.measureText];
  for (let step = 0; step < 8; step++) frame.step(140);
  assert.notDeepEqual(drawCalls.bounds, firstBounds, '纹理显现期间龙身继续游动');
  assert.equal(drawCalls.texts.size, 0, '实体龙不绘制数字尾流');
  assert.deepEqual([frame.styleReads(), frame.layoutReads(), drawCalls.measureText], reads);

  frame.step(6850);
  assert.equal(frame.mascotState(), 'notice', '收势时龙回望，徽章内的小原作出回应');
  assert.ok(frame.mascotSignal() > 0.5, '小原的清单星光出现');
  assert.deepEqual(frame.mascotDraws, { main: [], flight: [] }, '独游期间小原留在徽章内');
  frame.step(610);
  assert.ok(drawCalls.bounds, '8980ms 时仍有可见龙身');
  frame.step(20);
  assert.equal(drawCalls.bounds, null, '9000ms 时清屏');
  assert.equal(frame.mascotState(), null);
  assert.equal(frame.mascotSignal(), 0);
  assert.equal(frame.pendingFrames(), 0, '播放结束后无待绘制帧');
  frame.replay();
  frame.step(1600);
  assert.equal(frame.mode(), 'code');
  assert.ok(dragonBody(drawCalls.paints, 'code'), '再次双击空白区域应绘制冷色数字字符龙');
  assert.equal(drawCalls.measureText, 32, '数字龙只测量一次离屏纹理短语');
  assert.ok(['¥', '₿', 'AI', 'LLM'].every((symbol) => drawCalls.codeTexts.has(symbol)), '数字纹理包含量化符号和 AI 词汇');
  assert.ok([...drawCalls.texts].some((text) => /[¥$€₿‰∑∇αβΔλ∞⊗]|AI/u.test(text)), '数字龙尾流包含量化或 AI 符号');
  frame.step(7380);
  assert.ok(drawCalls.bounds, '数字神龙在 8980ms 时仍可见');
  frame.step(20);
  assert.equal(drawCalls.bounds, null, '数字神龙也在 9000ms 时清屏');

  frame.replay();
  frame.step(400);
  assert.equal(frame.mode(), 'pixels', '第三次双击空白区域应循环回到实体神龙');
});

test('双击空白处绕过浏览器自动选中的附近文字，直接双击文字不出动', (t) => {
  const frame = mountCangchiFrame({ selectedTextRects: [domRect(420, 296, 60, 18), domRect(420, 321, 80, 18)] });
  t.after(frame.dispose);

  frame.replay(430, 330);
  assert.equal(frame.mode(), null, '双击选中文字应留在静止状态');

  for (const mode of ['pixels', 'code', 'pixels']) {
    frame.replay(490, 304);
    assert.equal(frame.mode(), mode, '光标落在文字行的实际选区之外时应出动');
  }
});

test('点击「原」触发实体神龙，点击「新」触发数字神龙，且不打乱空白双击循环与小原驭龙顺序', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  const yuanBtn = frame.charButton('pixels');
  const xinBtn = frame.charButton('code');
  assert.equal(textOf(yuanBtn), '原');
  assert.equal(textOf(xinBtn), '新');

  frame.clickChar('code');
  frame.step(400);
  assert.equal(frame.mode(), 'code', '点击「新」应直接触发数字神龙');
  assert.ok(dragonBody(frame.drawCalls.paints, 'code'));
  assert.equal(frame.mascotState(), null);

  frame.clickChar('pixels');
  frame.step(400);
  assert.equal(frame.mode(), 'pixels', '点击「原」应直接触发实体神龙');
  assert.ok(dragonBody(frame.drawCalls.paints, 'pixels'));

  // 空白处双击仍按「实体 → 字符 → 实体」独立循环
  frame.replay();
  assert.equal(frame.mode(), 'pixels', '首次空白双击仍为实体神龙');
  frame.replay();
  assert.equal(frame.mode(), 'code', '再次空白双击切换为字符神龙');
  frame.replay();
  assert.equal(frame.mode(), 'pixels', '第三次空白双击循环回实体神龙');
});

test('首页就绪后等待用户触发，系统减动效下也可手动播放', (t) => {
  const background = mountCangchiFrame({ hidden: true });
  const visibleTitle = domRect(420, 285, 273, 50);
  const zeroSize = mountCangchiFrame({ width: 0, height: 0, titleRect: visibleTitle });
  const reduced = mountCangchiFrame({ reducedMotion: true });
  for (const frame of [background, zeroSize, reduced]) {
    t.after(frame.dispose);
    assert.equal(frame.mode(), null);
  }

  background.show(true);
  assert.equal(background.mode(), null, '后台挂载后回到前台不应自动播放');
  assert.ok(background.replayButton(), '前台就绪后应激活交互按钮');
  zeroSize.resize(1200, 720);
  zeroSize.step(30);
  assert.equal(zeroSize.mode(), null, '画布获得有效尺寸后不应自动播放');
  assert.ok(zeroSize.replayButton(), '获得有效尺寸后应激活交互按钮');

  for (const frame of [background, zeroSize]) {
    frame.replay();
    assert.equal(frame.mode(), 'pixels');
    frame.step(9000);
    assert.equal(frame.drawCalls.bounds, null, '播放完后画布还原为空');
    const fills = frame.drawCalls.fill;
    frame.show(false);
    frame.show(true);
    frame.resize(1000, 640);
    frame.step(30);
    assert.equal(frame.drawCalls.fill, fills, '后续可见性和尺寸变化不应自动触发播放');
  }

  assert.equal(reduced.drawCalls.fill, 0);

  for (const mode of ['pixels', 'code']) {
    reduced.clickChar(mode);
    reduced.step(400);
    assert.equal(reduced.mode(), mode);
    assert.ok(dragonBody(reduced.drawCalls.paints, mode));
  }

  reduced.replay();
  reduced.step(400);
  assert.equal(reduced.mode(), 'pixels');
  assert.ok(dragonBody(reduced.drawCalls.paints, 'pixels'));

  reduced.activateBadge();
  reduced.step(900);
  assert.equal(reduced.mascotState(), 'away');
  assert.ok(reduced.mascotDraws.main.some((draw) => draw.visor));
});

test('点阵与代码模式的起势和收势均保留主画布龙印', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  for (const mode of ['pixels', 'code']) {
    frame.replay();
    assert.equal(frame.mode(), mode);
    for (const [elapsed, phase] of [[700, '起势'], [7500, '收势']]) {
      const before = frame.drawCalls.emblem;
      frame.step(elapsed);
      assert.ok(frame.drawCalls.emblem > before, `${mode} 模式${phase}应绘制龙印`);
      assert.equal(frame.drawCalls.mainMask, 0, `${mode} 模式${phase}应保留主画布轮廓外的龙印`);
    }
    frame.step(900);
  }
});

test('两种模式的龙头从十点钟方向出发顺时针游满一圈', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  for (const mode of ['pixels', 'code']) {
    frame.replay();
    const heads = [];
    let previous = 0;
    for (const elapsed of [180, ...Array.from({ length: 21 }, (_, i) => 520 + 380 * i), 8700]) {
      frame.step(elapsed - previous);
      previous = elapsed;
      const body = dragonBody(frame.drawCalls.paints, mode);
      assert.ok(body, `${mode} ${elapsed}ms 应绘制带有头尾渐变的龙身`);
      heads.push(body.gradientEnd);
    }

    const xs = heads.map(([x]) => x);
    const ys = heads.map(([, y]) => y);
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const angles = heads.map(([x, y]) => Math.atan2((2 * y - top - bottom) / (bottom - top), (2 * x - left - right) / (right - left)));
    assert.ok(right - left > 800 && bottom - top > 400, `${mode} 龙头应覆盖画布外围的四个方向`);
    const tenOClock = -5 * Math.PI / 6;
    assert.ok(Math.abs(angles[0] - tenOClock) < 0.25, `${mode} 起势从十点钟附近出发`);
    let travelled = 0;
    for (let i = 1; i < angles.length; i++) {
      const change = angles[i] - angles[i - 1];
      const clockwise = Math.atan2(Math.sin(change), Math.cos(change));
      assert.ok(clockwise >= -0.01 && clockwise < Math.PI / 2, `${mode} 龙头连续顺时针游进`);
      travelled += clockwise;
    }
    assert.ok(Math.abs(travelled - 2 * Math.PI) < 0.25, `${mode} 完成一圈后在起势附近收尾`);
  }
});

test('实体龙的冷色光纹沿已经绘出的鳞缘几何移动', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  frame.clickChar('pixels');
  for (const elapsed of [1680, 560, 4760]) {
    frame.step(elapsed);
    const { paints } = frame.drawCalls;
    const metalEdges = new Set(paints.filter(({ colors, margin }) => margin > 0 && colors.includes('#a86b37')).map(({ points }) => JSON.stringify(points)));
    const litEdges = paints.filter(({ colors, margin }) => margin > 0 && colors.some((color) => color.startsWith('rgba(37,126,146,')));
    assert.ok(litEdges.length >= 3, '同一帧有多片鳞缘承载流动光纹');
    for (const { points } of litEdges) {
      assert.ok(metalEdges.has(JSON.stringify(points)), '光纹和底层鳞缘经过相同的绘制坐标');
    }
  }
});

// 矩形来自 DSH 0.2.2-rc.5 的实机布局。采样变换后的画布几何，并计入笔画半宽。
for (const { viewport, width, height, left, titleRect, badgeRect, composerRect } of [
  {
    viewport: '1280×800', width: 1000, height: 760, left: 280,
    titleRect: domRect(640.02, 292, 272.95, 50), badgeRect: domRect(640.02, 295, 44, 44),
    composerRect: domRect(420.5, 402, 712, 114),
  },
  {
    viewport: '390×780', width: 390, height: 740, left: 0,
    titleRect: domRect(64.52, 282, 253.95, 50), badgeRect: domRect(64.52, 285, 44, 44),
    composerRect: domRect(16, 392, 351, 114),
  },
  {
    viewport: '320×600', width: 320, height: 560, left: 0,
    titleRect: domRect(29.52, 192, 253.95, 50), badgeRect: domRect(29.52, 195, 44, 44),
    composerRect: domRect(16, 302, 281, 114),
  },
]) {
  test(`${viewport} 两种模式游动时与品牌锁标、输入卡保持间隔`, (t) => {
    const top = 40;
    const frame = mountCangchiFrame({ width, height, left, top, titleRect, badgeRect, composerRect });
    t.after(frame.dispose);
    for (const mode of ['pixels', 'code']) {
      frame.replay();
      assert.equal(frame.mode(), mode);
      let previous = 0;
      for (const elapsed of [180, ...Array.from({ length: 25 }, (_, i) => 480 + 340 * i), 8840]) {
        frame.step(elapsed - previous);
        previous = elapsed;
        const { bounds, paints, orbit } = frame.drawCalls;
        assert.ok(bounds, `${mode} ${elapsed}ms 应绘制可见龙身`);
        assert.ok(bounds.minX >= 0 && bounds.maxX <= width && bounds.minY >= 0 && bounds.maxY <= height,
          `${mode} ${elapsed}ms 绘制范围应完整留在画布内 ${JSON.stringify(bounds)}`);
        assert.equal(orbit, undefined, '画面不展示游动的引导轨迹');
        for (const [label, target] of [['品牌锁标', titleRect], ['输入卡', composerRect]]) {
          const collides = paints.some(({ points, margin }) => points.some(([x, y]) =>
            x + left + margin >= target.left && x + left - margin <= target.right
            && y + top + margin >= target.top && y + top - margin <= target.bottom));
          assert.equal(collides, false, `${mode} ${elapsed}ms 绘制路径应避开${label}`);
        }
      }
    }
  });
}

test('标题未挂载时等待，品牌锁标挂载后启用交互触发', (t) => {
  const frame = mountCangchiFrame({ width: 390, height: 740, titleReady: false });
  t.after(frame.dispose);
  frame.step(600);
  assert.ok(!frame.replayButton(), '锁标挂载前没有可操作的徽章');
  assert.equal(frame.mode(), null);
  assert.equal(frame.drawCalls.bounds, null);

  frame.attachTitle();
  frame.step(30);
  assert.equal(frame.mode(), null, '锁标就绪后默认不自动播放');
  assert.ok(frame.replayButton());
  frame.replay();
  frame.step(500);
  assert.equal(frame.mode(), 'pixels');
  assert.ok(frame.drawCalls.bounds, '品牌锁标与徽章就绪后触发能正常绘制');
});

test('窄屏顶部余量不足时保持静态，尺寸恢复后可触发游龙', (t) => {
  const frame = mountCangchiFrame({
    width: 320, height: 400, titleRect: domRect(32, 121, 255, 50),
  });
  t.after(frame.dispose);
  frame.step(600);
  assert.ok(!frame.replayButton(), '顶部余量不足时没有可操作的徽章');
  assert.equal(frame.mode(), null);
  assert.equal(frame.drawCalls.bounds, null);

  frame.resize(320, 560, domRect(29.516, 192, 253.953, 50));
  frame.step(30);
  assert.ok(frame.replayButton());
  assert.equal(frame.mode(), null, '尺寸恢复后默认静默');
  frame.replay();
  frame.step(500);
  assert.equal(frame.mode(), 'pixels');
  assert.ok(frame.drawCalls.bounds?.maxY < 192 - 40);
});

test('320×320 的实际首页保留静态品牌徽章，空白点击也不启播', (t) => {
  const frame = mountCangchiFrame({ width: 320, height: 280, titleRect: domRect(29.516, 52, 253.953, 50) });
  t.after(frame.dispose);
  frame.step(2600);
  assert.ok(!frame.replayButton(), '极小窗口保留静态徽章');
  assert.equal(frame.mode(), null);
  frame.replay();
  frame.step(500);
  assert.equal(frame.mode(), null);
  assert.equal(frame.drawCalls.fill, 0);
});

for (const { eventType, label } of [
  { eventType: 'input', label: '实际输入' },
  { eventType: 'compositionstart', label: '中文输入法组合' },
  { eventType: 'beforeinput', label: 'Lexical 拦截的原生 beforeinput 事件' },
]) {
  test(`${label}触发播放中游龙及时收势并保留编辑焦点`, (t) => {
    const frame = mountCangchiFrame();
    t.after(frame.dispose);
    frame.replay();
    frame.step(550);
    const editor = frame.focusEditor(eventType === 'beforeinput');
    const beforeFocus = frame.drawCalls.bounds;
    frame.step(300);
    assert.notDeepEqual(frame.drawCalls.bounds, beforeFocus, '只获得焦点时龙身仍继续游动');
    assert.ok(frame.drawCalls.bounds, '输入开始前龙身仍可见');

    const event = frame.edit(editor, eventType);
    frame.step(200);
    assert.equal(event.defaultPrevented, false);
    assert.equal(frame.activeElement(), editor);
    assert.equal(frame.drawCalls.bounds, null, `${label}开始后需在 200ms 内收势`);
    frame.show(false);
    frame.show(true);
    frame.step(500);
    assert.equal(frame.drawCalls.bounds, null, '从后台恢复后不重新开始被输入打断的首播');
  });
}

test('原生 beforeinput 取消尚未等到品牌锁标的首播', (t) => {
  const frame = mountCangchiFrame({ titleReady: false });
  t.after(frame.dispose);
  const editor = frame.focusEditor(true);
  const event = frame.edit(editor, 'beforeinput');
  assert.equal(event.defaultPrevented, false);
  assert.equal(frame.activeElement(), editor);

  frame.attachTitle();
  frame.step(30);
  frame.step(500);
  assert.ok(frame.replayButton(), '布局就绪后仍可主动重放');
  assert.equal(frame.mode(), null, '输入后就绪的布局不会再触发首播');
  assert.equal(frame.drawCalls.bounds, null);
});

test('窄而高的画布为两种游动模式保留边距且不绘制游动轨迹', (t) => {
  const frame = mountCangchiFrame({ width: 320, height: 600 });
  t.after(frame.dispose);
  for (const mode of ['pixels', 'code']) {
    frame.replay();
    assert.equal(frame.mode(), mode);
    frame.step(2000);
    assert.equal(frame.drawCalls.orbit, undefined, `${mode} 模式不应绘制游动轨迹椭圆`);
    const { minX, maxX, minY, maxY } = frame.drawCalls.bounds;
    assert.ok(minX >= 10 && maxX <= 310, `${mode} 模式的龙身水平绘制应保留安全边距`);
    assert.ok(minY > 0 && maxY < 600, `${mode} 模式的龙身应完整留在画布内，垂直范围 ${minY}–${maxY}`);
  }
});

test('宿主切换深色主题标记后更新金红龙、数字龙与离屏纹理色板', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  const colors = () => new Set(frame.drawCalls.paints.flatMap(({ colors }) => colors));
  frame.replay();
  frame.step(400);
  assert.ok(colors().has('#b91c1c'));

  frame.setDarkTheme(true);
  frame.step(500);
  assert.ok(colors().has('#dc2626'));
  assert.ok(!colors().has('#b91c1c'));

  frame.replay();
  frame.step(400);
  assert.equal(frame.mode(), 'code');
  assert.ok(colors().has('#818cf8'));
  assert.ok(colors().has('#22d3ee'));
  assert.ok(frame.drawCalls.codeColors.has('#818cf8') && frame.drawCalls.codeColors.has('#c084fc'));
  const measures = frame.drawCalls.measureText;
  frame.drawCalls.codeColors.clear();

  frame.setDarkTheme(false);
  frame.step(500);
  assert.ok(colors().has('#4f46e5'));
  assert.ok(colors().has('#06b6d4'));
  assert.ok(!colors().has('#818cf8'));
  assert.ok(frame.drawCalls.codeColors.has('#4f46e5') && frame.drawCalls.codeColors.has('#9333ea'));
  assert.ok(!frame.drawCalls.codeColors.has('#818cf8'));
  assert.equal(frame.drawCalls.measureText, measures + 32, '主题切换时只重新测量一套数字纹理');
});

test('播放中的画布折叠为零尺寸时暂停，恢复后从同一位置继续', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  frame.replay();
  frame.step(1600);
  const boundsBeforeCollapse = frame.drawCalls.bounds;
  const clearsBeforeCollapse = frame.drawCalls.clear;

  frame.resize(0, 720);
  frame.setDarkTheme(true);
  frame.step(200);
  frame.show(false);
  frame.show(true);
  frame.step(9500);
  assert.equal(frame.drawCalls.clear, clearsBeforeCollapse, '折叠期间不绘制画布');

  frame.resize(1200, 720);
  frame.step(30);
  assert.deepEqual(frame.drawCalls.bounds, boundsBeforeCollapse, '折叠期间暂停播放进度');
  assert.equal(frame.mode(), 'pixels');
  frame.step(40);
  assert.notDeepEqual(frame.drawCalls.bounds, boundsBeforeCollapse, '尺寸恢复后继续播放');
});

test('页签隐藏时改变画布尺寸也保留暂停进度，卸载时释放绘制资源', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  frame.replay();
  frame.step(1400);
  const boundsBeforeHide = frame.drawCalls.bounds;
  const clearsBeforeHide = frame.drawCalls.clear;

  frame.show(false);
  frame.step(2000);
  frame.resize(1120, 700);
  frame.step(30);
  frame.resize(1200, 720);
  frame.step(2000);
  assert.equal(frame.drawCalls.clear, clearsBeforeHide, '页签隐藏期间应停止绘制');

  frame.show(true);
  assert.deepEqual(frame.drawCalls.bounds, boundsBeforeHide, '回到前台时应从暂停时的精确位置续播而不跳帧');
  frame.step(40);
  assert.notDeepEqual(frame.drawCalls.bounds, boundsBeforeHide, '续播后继续平滑游进');

  frame.replay();
  assert.equal(frame.mode(), 'code');
  assert.equal(frame.offscreenCanvases.length, 2);
  assert.ok(frame.offscreenCanvases.every(({ width, height }) => width > 0 && height > 0));
  assert.ok(frame.pendingFrames() > 0 && frame.observedElements() > 0);
  frame.dispose();
  assert.equal(frame.pendingFrames(), 0);
  assert.equal(frame.observedElements(), 0);
  assert.ok(frame.offscreenCanvases.every(({ width, height }) => width === 0 && height === 0));
  const clearsAfterDispose = frame.drawCalls.clear;
  frame.show(false);
  frame.show(true);
  frame.step(200);
  assert.equal(frame.drawCalls.clear, clearsAfterDispose, '卸载后页签变化不应再绘制');
});

test('品牌徽章只在帧层可以播放时提供原生驭龙按钮', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  assert.ok(!frame.replayBeforeAttach, '品牌标独立渲染时没有重放按钮');
  assert.ok(!frame.standaloneReplayButton(), '其他帧的可播状态不会启用独立品牌标');

  const button = frame.replayButton();
  assert.equal(button.type, 'button', '原生按钮支持 Enter 和空格激活');
  assert.equal(button.props.type, 'button');
  assert.equal(button.props['aria-label'], '小原驭龙');
  assert.equal(button.props.title, '小原驭龙');

  frame.activateBadge();
  frame.step(900);
  frame.reduceMotion();
  frame.step(40);
  assert.ok(frame.replayButton(), '开启减动效后徽章仍可激活');
  assert.equal(frame.mascotState(), 'away', '开启减动效后当前骑乘继续');
  assert.ok(frame.mascotDraws.main.some((draw) => draw.visor));

  frame.resize(0, 720);
  assert.equal(frame.replayButton(), undefined);
  frame.resize(1200, 720);
  frame.step(30);
  assert.ok(frame.replayButton());
  frame.dispose();
  assert.equal(frame.replayButton(), undefined, '帧层卸载时撤销重放能力');
});

test('第一次点击徽章骑实体金龙，空白处的独游重播不消耗骑乘顺序', (t) => {
  for (const replayBlankFirst of [false, true]) {
    const frame = mountCangchiFrame();
    t.after(frame.dispose);
    if (replayBlankFirst) frame.replay();
    for (const mode of ['pixels', 'code']) {
      frame.activateBadge();
      frame.step(900);
      assert.equal(frame.mode(), mode);
      assert.equal(frame.mascotState(), 'away');
      assert.ok(dragonBody(frame.drawCalls.paints, mode));
      frame.step(10000);
      frame.replay();
    }
  }
});

test('跃出徽章后变身孙悟原双模母版，随金龙和数字龙换色，归位时恢复徽章', async (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  const { main, flight } = frame.mascotDraws;
  const badge = await readFile(join(PRIMARY_BRAND_ASSETS, 'hero-mark-ai.png'));
  const wuyuanSprites = {
    pixels: await readFile(join(PRIMARY_BRAND_ASSETS, 'sun-wuyuan-physical-sprite.png')),
    code: await readFile(join(PRIMARY_BRAND_ASSETS, 'sun-wuyuan-digital-sprite.png')),
  };
  function assertBadge(draws) {
    assert.equal(draws.length, 1, '起落交接只绘制一个徽章形象');
    assert.ok(decodePng(draws[0].src).equals(badge));
  }
  function assertRider(draws, mode) {
    const images = draws.filter((draw) => draw.src);
    assert.ok(images.some((draw) => draw.visor), '真正绘制孙悟原母版中的面罩');
    assert.ok(images.every((draw) => decodePng(draw.src).equals(wuyuanSprites[mode])), '骑姿按双龙形态切换对应的孙悟原母版精灵图');
    assert.ok(draws.some((draw) => draw.part === 'hand' && draw.mode === mode), '前拳灵光接到对应形态的反光');
  }
  for (const mode of ['pixels', 'code']) {
    frame.activateBadge();
    frame.step(100);
    assert.equal(frame.mode(), mode);
    assert.equal(frame.mascotState(), 'away');
    assert.equal(main.length, 0);
    assertBadge(flight);

    frame.step(400);
    assert.equal(main.length, 0, '起跳时骑手只在飞行层');
    assertRider(flight, mode);
    frame.step(1500);
    assert.equal(flight.length, 0);
    assert.ok(dragonBody(frame.drawCalls.paints, mode));
    assertRider(main, mode);
    const mountedHand = main.find((draw) => draw.part === 'hand').center;
    frame.step(300);
    assert.notDeepEqual(main.find((draw) => draw.part === 'hand').center, mountedHand, '手与龙肩一起移动');

    frame.step(7700);
    assert.equal(main.length, 0, '还位时龙身上没有第二个骑手');
    assertRider(flight, mode);
    frame.step(360);
    assertBadge(flight);
    frame.step(180);
    assert.equal(frame.mascotState(), null);
    assert.deepEqual(frame.mascotDraws, { main: [], flight: [] });
    assert.equal(frame.pendingFrames(), 0);
  }
});

test('骑手转向时两种材质的手都伸向真实龙头', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  for (const mode of ['pixels', 'code']) {
    frame.activateBadge();
    frame.step(760);
    const facing = new Set();
    for (let step = 0; step < 35; step++) {
      frame.step(240);
      const head = dragonBody(frame.drawCalls.paints, mode).gradientEnd;
      const hand = frame.mascotDraws.main.find((draw) => draw.part === 'hand' && draw.mode === mode);
      const visor = frame.mascotDraws.main.find((draw) => draw.visor)?.visor;
      assert.ok(hand, '两种龙都有可辨认的骑手');
      assert.ok(visor);
      const dx = head[0] - hand.seat[0];
      const dy = head[1] - hand.seat[1];
      const gripX = hand.center[0] - hand.seat[0];
      const gripY = hand.center[1] - hand.seat[1];
      assert.ok(dx * gripX + dy * gripY > 0, '转弯时扶手始终落在朝龙头的一侧');
      if (Math.abs(dx) > Math.abs(dy)) {
        const side = Math.sign(dx);
        assert.equal(Math.sign(gripX), side, '骑手的近手与龙头位于座心同侧');
        assert.equal(Math.sign(visor[0] - hand.seat[0]), side, '原画面罩也朝向龙头');
        facing.add(side);
      }
    }
    assert.deepEqual([...facing].sort(), [-1, 1], '完整经过向左和向右的路段');
    frame.step(1500);
  }
});

test('徽章或孙悟原母版未就绪时保留单龙，解码后仍可首次骑金龙', (t) => {
  for (const image of ['badgeReady', 'physicalRiderReady', 'digitalRiderReady']) {
    const frame = mountCangchiFrame({ [image]: false });
    t.after(frame.dispose);
    frame.activateBadge();
    frame.step(1600);
    assert.ok(dragonBody(frame.drawCalls.paints, frame.mode()));
    assert.equal(frame.mascotState(), null, '小原留在徽章内');
    assert.deepEqual(frame.mascotDraws, { main: [], flight: [] });
    frame.finishImages();
    frame.activateBadge();
    frame.step(900);
    assert.equal(frame.mode(), 'pixels');
    assert.equal(frame.mascotState(), 'away');
    assert.ok(frame.mascotDraws.main.some((draw) => draw.visor));
  }
});

test('输入和卸载均能恢复中央小原并清除骑乘图像', (t) => {
  for (const [label, interrupt] of [
    ['输入', (frame) => {
      const editor = frame.focusEditor(true);
      const event = frame.edit(editor, 'beforeinput');
      assert.equal(event.defaultPrevented, false);
      assert.equal(frame.activeElement(), editor);
    }],
    ['卸载', (frame) => frame.dispose()],
  ]) {
    const frame = mountCangchiFrame();
    t.after(frame.dispose);
    frame.activateBadge();
    frame.step(1200);
    assert.ok(frame.mascotDraws.main.length > 0, `${label}前骑手已经上龙`);
    assert.equal(frame.mascotState(), 'away');
    interrupt(frame);
    frame.step(200);
    assert.equal(frame.mascotState(), null, `${label}后徽章恢复静态小原`);
    assert.deepEqual(frame.mascotDraws, { main: [], flight: [] });
    assert.equal(frame.pendingFrames(), 0);
  }
});

test('声明稍后才到时某一席冲突：其余席位照常注册，页面身份不变，原因留在控制台', () => {
  const core = new SlotCore();
  const doc = makeDocument();
  const { plugin, warnings } = loadBrandClient({ globals: { document: doc } });
  const ctx = createEffectContext(core);
  const facade = ctx.slots;
  // 另一个插件同样在等首页品牌位声明，而且排在前面：声明一到，它先以同优先级占住。
  facade.inject('conversation.hero.brand.mark', () => core.register({ name: 'conversation.hero.brand.mark', priority: -10 }, OfficialWhale));
  plugin.apply(ctx);
  assert.deepEqual(facade.registered, [], '上游尚未声明品牌位时不注册');
  facade.declare({ name: 'root', children: { ...UPSTREAM_SEATS } }, Null);

  assert.deepEqual(
    facade.registered.map((record) => record.options.name),
    ['sidebar.brand.mark', 'sidebar.brand.name', 'conversation.hero.frame'],
    '首页品牌标冲突不拦住侧栏两位与首页帧层',
  );
  assert.equal(core.entriesOfSlot('conversation.hero.brand.mark')[0].component, OfficialWhale, '冲突的席位保留原占位');
  assert.equal(doc.title, '小原 Work', '页面身份不受影响');
  assert.equal(warnings.length, 1, '注册发生在最初那次调用返回之后，也要报告一次');
  assert.match(String(warnings[0][0]), /brand seat not taken.*already has a registration/u);
  assert.equal(facade.delayedFailures.length, 1, '错误照常抛回给宿主，由它终结这一席的等待');
});

test('声明稍后才到时侧栏品牌名冲突：成对的侧栏两位一起撤回，首页席位与页面身份不受影响', () => {
  const core = new SlotCore();
  const doc = makeDocument();
  const { plugin, warnings } = loadBrandClient({ globals: { document: doc } });
  const ctx = createEffectContext(core);
  const facade = ctx.slots;
  // 另一个插件同样在等侧栏品牌标声明，而且排在前面：声明一到，它先以同优先级占住品牌名。
  facade.inject('sidebar.brand.mark', () => core.register({ name: 'sidebar.brand.name', priority: -10 }, OfficialWordmark));
  plugin.apply(ctx);
  facade.declare({ name: 'root', children: { ...UPSTREAM_SEATS } }, Null);

  assert.deepEqual(core.entries('sidebar.brand.mark'), [], '品牌名占不上时，已装上的品牌标一并撤回，侧栏不留半套品牌');
  assert.equal(core.entriesOfSlot('sidebar.brand.name')[0].component, OfficialWordmark);
  assert.equal(
    core.entriesOfSlot('conversation.hero.brand.mark')[0].component,
    seatRecord(facade, 'conversation.hero.brand.mark').component,
    '首页席位独立注册',
  );
  assert.equal(doc.title, '小原 Work');
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0][0]), /brand seat not taken.*already has a registration/u);
  assert.equal(facade.delayedFailures.length, 1);
});

test('清单链接的读取失败只有 URL 解析一种可以被吞掉，其余错误保持可见', () => {
  const { plugin } = loadBrandClient();
  // 解析应用根时读到的文档地址本身就出错（try 内部、`new URL` 之外）：不得伪装成“拿不到应用根”。
  const unreadable = makeDocument();
  Object.defineProperty(unreadable, 'baseURI', {
    get() {
      throw new Error('boom: baseURI unreadable');
    },
  });
  assert.throws(() => plugin.__test__.applyBranding(unreadable, new Map()), /boom: baseURI unreadable/u);
  // 清单链接上的读取失败发生在解析之外，同样照常暴露。
  const doc = makeDocument();
  const [manifest] = linksOf(doc.head, 'manifest');
  const getAttribute = manifest.getAttribute;
  manifest.getAttribute = (name) => {
    if (name === 'href') throw new Error('boom: link unreadable');
    return getAttribute(name);
  };
  assert.throws(() => plugin.__test__.applyBranding(doc, new Map()), /boom: link unreadable/u);
});

test('专区图标、浏览器图标与 Web 清单分别与登记品牌资产逐字节一致', async () => {
  const { facade, plugin } = applyWithUpstream();
  const doc = makeDocument();
  plugin.__test__.applyBranding(doc, new Map());

  const sidebar = render(seatRecord(facade, 'sidebar.brand.mark').component({ size: 24 }))[0];
  const hero = render(seatRecord(facade, 'conversation.hero.brand.mark').component({ size: 34 }))[0];
  const heroImg = findNodes(hero, (n) => n.type === 'img')[0];
  const iconLinks = [...linksOf(doc.head, 'icon'), ...linksOf(doc.head, 'apple-touch-icon')];
  const webApp = manifestOf(plugin, doc);
  const [installIcon] = webApp.icons;
  assert.equal(installIcon.sizes, '192x192');
  assert.equal(installIcon.type, 'image/png');
  assert.equal(installIcon.purpose, 'any');

  const headUrls = [...iconLinks.map((link) => link.getAttribute('href')), installIcon.src];
  assert.equal(new Set(headUrls).size, 1, '页面标签、Apple 主屏与 Web 清单共用 192px 主图标');
  const productBuf = decodePng(headUrls[0]);
  assert.equal(productBuf.equals(await readFile(join(REPO_ROOT, 'docs', 'assets', 'branding', 'cyber-long', 'sizes', 'app-icon-192.png'))), true);
  assert.equal(productBuf.readUInt32BE(16), 192);
  assert.equal(productBuf.readUInt32BE(20), 192);

  const sidebarBuf = decodePng(sidebar.props.src);
  const heroAsset = await readFile(join(PRIMARY_BRAND_ASSETS, 'hero-mark-ai.png'));
  assert.ok(sidebarBuf.equals(heroAsset), '侧栏小原直接使用主标原色 144×144 透明 PNG，不做变色处理');
  assert.equal(sidebarBuf.readUInt32BE(16), 144);
  assert.equal(sidebarBuf.readUInt32BE(20), 144);

  assert.ok(decodePng(heroImg.props.src).equals(productBuf), '首页徽章使用瓷白底产品主图标');
});

// ── 页面身份 ──────────────────────────────────────────────────────────────────

test('页面身份：标题、图标链接、Web 清单与安装名接到小原 Work，卸载时还原', () => {
  const { plugin } = loadBrandClient();
  const doc = makeDocument();
  const [manifest] = linksOf(doc.head, 'manifest');
  const [touch] = linksOf(doc.head, 'apple-touch-icon');
  const [dark] = linksOf(doc.head, 'icon');
  const [light] = linksOf(doc.head, 'icon').slice(1);
  const [appleTitle] = [metaOf(doc.head, 'apple-mobile-web-app-title')];
  const capable = metaOf(doc.head, 'mobile-web-app-capable');
  const restorers = new Map();
  plugin.__test__.applyBranding(doc, restorers);

  assert.equal(doc.title, '小原 Work');
  for (const link of [touch, dark, light]) {
    assert.match(link.getAttribute('href'), /^data:image\/png;base64,/u);
    assert.equal(link.getAttribute('type'), 'image/png');
    assert.equal(link.getAttribute('data-heluo-branded'), '1');
  }
  assert.equal(dark.getAttribute('media'), '(prefers-color-scheme: dark)', '只换身份，不动宿主的深浅色选择');
  assert.match(manifest.getAttribute('href'), /^data:application\/manifest\+json,/u);
  const webApp = manifestOf(plugin, doc);
  assert.equal(webApp.name, '小原 Work');
  assert.equal(webApp.short_name, '小原 Work');
  assert.equal(webApp.start_url, 'http://app.corp.example/', '启动入口取宿主清单所在的应用根');
  assert.equal(webApp.scope, 'http://app.corp.example/');
  assert.doesNotMatch(JSON.stringify(webApp), /deepseek|harness|\bdsh\b/iu, '清单里不得残留上游名称或图标');
  assert.equal(appleTitle.getAttribute('content'), '小原 Work', 'iOS 添加到主屏时的名称');
  assert.equal(capable.getAttribute('content'), 'yes', '能力声明类 meta 不碰');

  plugin.__test__.applyBranding(doc, restorers);
  assert.equal(restorers.size, 6, '重复同步不叠加还原器：标题、四条链接与一条安装名 meta');

  for (const restore of restorers.values()) restore();
  assert.equal(doc.title, 'DeepSeek Harness');
  assert.deepEqual(
    doc.head.querySelectorAll('link').map((link) => [link.getAttribute('href'), link.getAttribute('type')]),
    [
      ['./manifest.webmanifest', null],
      ['./apple-touch-icon.png', null],
      ['./favicon-dark.svg', 'image/svg+xml'],
      ['./favicon.svg', 'image/svg+xml'],
    ],
  );
  assert.equal(appleTitle.getAttribute('content'), 'DSH');
  for (const node of [...doc.head.querySelectorAll('link'), ...doc.head.querySelectorAll('meta')]) {
    assert.equal(node.hasAttribute('data-heluo-branded'), false);
  }
});

test('没有图标链接时补一条，并随卸载移除', () => {
  const { plugin } = loadBrandClient();
  const head = makeElement('head');
  head.appendChild(makeElement('link', { rel: 'stylesheet', href: './assets/vendor.css' }));
  const doc = makeDocument({ head });
  const restorers = new Map();
  plugin.__test__.applyBranding(doc, restorers);
  const icons = () => head.querySelectorAll('link').filter((link) => link.getAttribute('rel') === 'icon');
  assert.equal(icons().length, 1);
  assert.match(icons()[0].getAttribute('href'), /^data:image\/png;base64,/u);
  assert.equal(icons()[0].getAttribute('type'), 'image/png');
  assert.equal(head.children[0].getAttribute('href'), './assets/vendor.css', '样式表等其他链接不碰');
  plugin.__test__.applyBranding(doc, restorers);
  assert.equal(icons().length, 1, '重复同步不重复补链接');
  for (const restore of restorers.values()) restore();
  assert.equal(icons().length, 0);
});

test('链接与 meta 的分类按词元和名称：图标类、清单与安装名各自接管，其余不碰', () => {
  const { plugin } = loadBrandClient();
  const { linkKind, linkTakeover, metaTakeover } = plugin.__test__;
  const kinds = Object.fromEntries(['manifest', 'icon', 'shortcut icon', 'apple-touch-icon', 'Icon', 'stylesheet', 'modulepreload', '', null].map((rel) => [String(rel), linkKind(rel)]));
  assert.deepEqual(kinds, {
    manifest: 'manifest',
    icon: 'icon',
    'shortcut icon': 'icon',
    'apple-touch-icon': 'icon',
    Icon: 'icon',
    stylesheet: null,
    modulepreload: null,
    '': null,
    null: null,
  });
  assert.match(linkTakeover('icon').href, /^data:image\/png;base64,/u);
  assert.match(linkTakeover('manifest').href, /^data:application\/manifest\+json,/u);
  // meta 按名称精确匹配：只有承载安装名的两项接成「小原 Work」，能力声明、主题色等一律不碰。
  assert.deepEqual(
    ['apple-mobile-web-app-title', 'Application-Name', 'theme-color', 'mobile-web-app-capable', '', null].map((name) =>
      metaTakeover(name),
    ),
    ['小原 Work', '小原 Work', null, null, null, null],
  );
});

test('清单保留宿主的启动入口：start_url 与 scope 取宿主清单所在的应用根', () => {
  const { plugin } = loadBrandClient();
  const manifestAfter = ({ baseURI, href = './manifest.webmanifest' } = {}) => {
    const head = upstreamHead();
    linksOf(head, 'manifest')[0].setAttribute('href', href);
    const doc = makeDocument({ head });
    // baseURI 传 null 表示文档根本没有地址可用。
    if (baseURI === null) delete doc.baseURI;
    else doc.baseURI = baseURI;
    plugin.__test__.applyBranding(doc, new Map());
    return manifestOf(plugin, doc);
  };
  // 上游清单写的是 `./`：应用根就是清单所在目录。
  const atRoot = manifestAfter({ baseURI: 'http://app.corp.example/' });
  assert.equal(atRoot.start_url, 'http://app.corp.example/');
  assert.equal(atRoot.scope, 'http://app.corp.example/');
  // 从深层路由安装：启动地址仍是应用根，而不是安装时所在的页面。
  const deep = manifestAfter({ baseURI: 'http://app.corp.example/session/abc?tab=chat' });
  assert.equal(deep.start_url, 'http://app.corp.example/session/');
  assert.equal(deep.scope, 'http://app.corp.example/session/');
  // 宿主把清单挂在带路径的地址下：应用根跟着清单走，而不是跟着页面走。
  const nested = manifestAfter({ baseURI: 'http://app.corp.example/', href: './assets/manifest.webmanifest' });
  assert.equal(nested.start_url, 'http://app.corp.example/assets/');
  // 拿不到文档地址时省略这两项，交给浏览器取当前页面；名称与图标照常接管。
  for (const [label, baseURI] of [['没有 baseURI', null], ['空地址', ''], ['不可解析的地址', 'about:blank']]) {
    const webApp = manifestAfter({ baseURI });
    assert.equal(webApp.start_url, undefined, label);
    assert.equal(webApp.scope, undefined, label);
    assert.equal(webApp.name, '小原 Work', label);
  }
  // 清单链接本身不是合法地址：同样省略，而不是让页面身份接管整体失败。
  const broken = manifestAfter({ baseURI: 'http://app.corp.example/', href: 'http://[not-a-host/' });
  assert.equal(broken.start_url, undefined);
  assert.equal(broken.name, '小原 Work');
  // 清单链接先没有地址、随后宿主补上：第一次同步拿不到应用根，之后的同步补齐启动入口。
  const head = upstreamHead();
  const link = linksOf(head, 'manifest')[0];
  link.removeAttribute('href');
  const doc = makeDocument({ baseURI: 'http://app.corp.example/', head });
  plugin.__test__.applyBranding(doc, new Map());
  assert.equal(manifestOf(plugin, doc).start_url, undefined);
  link.setAttribute('href', './manifest.webmanifest');
  plugin.__test__.applyBranding(doc, new Map());
  assert.equal(manifestOf(plugin, doc).start_url, 'http://app.corp.example/', '解析失败不缓存，链接就绪后重算');
  // 宿主在同一文档里把清单换到另一个目录：应用根跟着新地址走，而不是沿用先前算出的值。
  link.setAttribute('href', './ui/manifest.webmanifest');
  plugin.__test__.applyBranding(doc, new Map());
  assert.equal(manifestOf(plugin, doc).start_url, 'http://app.corp.example/ui/');
  // 链接已是小原 Work 清单（data: 地址）时沿用接管那一刻算出的应用根。
  plugin.__test__.applyBranding(doc, new Map());
  assert.equal(manifestOf(plugin, doc).start_url, 'http://app.corp.example/ui/');
  // 清单地址由合法变为无法解析：本轮省略启动入口，过期的应用根也不会在本插件自己触发的下一轮被写回。
  link.setAttribute('href', 'http://[not-a-host/');
  plugin.__test__.applyBranding(doc, new Map());
  assert.equal(manifestOf(plugin, doc).start_url, undefined);
  plugin.__test__.applyBranding(doc, new Map());
  assert.equal(manifestOf(plugin, doc).start_url, undefined, '链接已是 data: 地址，不读回过期的应用根');
});

// ── 生命周期与结构守卫 ────────────────────────────────────────────────────────

test('apply：品牌位与页面身份都挂在插件效果下，只观察 head，卸载后全部撤回', () => {
  const core = new SlotCore();
  declareUpstreamSeats(core);
  occupyAsUpstream(core, undefined);
  const doc = makeDocument();
  const observed = [];
  const frames = [];
  let disconnected = 0;
  class MutationObserver {
    constructor(callback) {
      this.callback = callback;
    }
    observe(target, options) {
      observed.push({ observer: this, target, options });
    }
    disconnect() {
      disconnected += 1;
    }
  }
  const { plugin } = loadBrandClient({
    globals: {
      document: doc,
      MutationObserver,
      requestAnimationFrame: (callback) => {
        frames.push(callback);
        return frames.length;
      },
      cancelAnimationFrame: () => {},
    },
  });
  const ctx = createEffectContext(core);
  plugin.apply(ctx);

  assert.equal(ctx.slots.registered.length, 4);
  assert.equal(doc.title, '小原 Work');
  assert.equal(observed.length, 1, '只装一个观察器');
  assert.equal(observed[0].target, doc.head, '对话正文每帧都在变，品牌客户端不观察它');
  assert.equal(
    JSON.stringify(observed[0].options),
    JSON.stringify({
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['href', 'content', 'rel', 'type'],
    }),
    'head 内的增删、标题文本变化，以及宿主复用节点时对链接与 meta 的属性改写，都要触发重新同步',
  );
  assert.ok(doc.getElementById('heluo-forge-brand-style'), '品牌样式随插件注入');

  // 宿主复用同一个 meta 节点、只改 content；图标链接只改了 type：观察器通知后下一帧同步回小原 Work。
  const appleTitle = metaOf(doc.head, 'apple-mobile-web-app-title');
  const favicon = linksOf(doc.head, 'icon')[0];
  const brandedHref = favicon.getAttribute('href');
  appleTitle.setAttribute('content', '上游新名字');
  favicon.setAttribute('type', 'image/x-icon');
  observed[0].observer.callback();
  assert.equal(frames.length, 1, '通知合并成一帧');
  frames.shift()();
  assert.equal(appleTitle.getAttribute('content'), '小原 Work');
  assert.equal(favicon.getAttribute('href'), brandedHref);
  assert.equal(favicon.getAttribute('type'), 'image/png', '只改 type 也会重新同步');
  // 同步本身就是属性写入：再通知一轮不会再次写入，不会成环。
  let writes = 0;
  const setAttribute = appleTitle.setAttribute;
  appleTitle.setAttribute = function (name, value) {
    writes += 1;
    return setAttribute.call(this, name, value);
  };
  observed[0].observer.callback();
  frames.shift()();
  assert.equal(writes, 0, '已是小原 Work 的值不再写入');
  assert.equal(appleTitle.getAttribute('content'), '小原 Work');

  // 只经插件卸载入口：席位注册随 inject 的控制器撤回，页面身份随效果还原。
  // 卸载写回的是宿主最近一次设置的值，而不是首次接管时的旧值。
  for (const dispose of ctx.disposers.reverse()) dispose();
  assert.equal(disconnected, 1);
  assert.equal(doc.title, 'DeepSeek Harness');
  assert.equal(appleTitle.getAttribute('content'), '上游新名字', '宿主后来写入的安装名在卸载时保留');
  assert.equal(favicon.getAttribute('href'), linksOf(upstreamHead(), 'icon')[0].getAttribute('href'));
  assert.equal(favicon.getAttribute('type'), 'image/x-icon', '宿主后来换上的图标类型在卸载时保留');
  assert.equal(doc.getElementById('heluo-forge-brand-style'), null);
  for (const [name, upstream] of [
    ['sidebar.brand.mark', OfficialWhale],
    ['sidebar.brand.name', OfficialWordmark],
    ['conversation.hero.brand.mark', OfficialWhale],
    ['conversation.hero.frame', OfficialWhale],
  ]) {
    assert.deepEqual(core.entriesOfSlot(name).map((entry) => entry.component), [upstream], `${name}：卸载后交还给上游占位`);
  }
});

test('宿主改写后、下一帧还没跑就卸载：保留宿主刚写入的值', () => {
  const core = new SlotCore();
  declareUpstreamSeats(core);
  const doc = makeDocument();
  const { plugin } = loadBrandClient({ globals: { document: doc, MutationObserver: class { observe() {} disconnect() {} } } });
  const ctx = createEffectContext(core);
  plugin.apply(ctx);
  const appleTitle = metaOf(doc.head, 'apple-mobile-web-app-title');
  const favicon = linksOf(doc.head, 'icon')[0];
  assert.equal(appleTitle.getAttribute('content'), '小原 Work');
  appleTitle.setAttribute('content', '上游刚写的名字');
  favicon.setAttribute('href', './favicon-latest.svg');
  for (const dispose of ctx.disposers.reverse()) dispose();
  assert.equal(appleTitle.getAttribute('content'), '上游刚写的名字');
  assert.equal(favicon.getAttribute('href'), './favicon-latest.svg');
  assert.equal(favicon.hasAttribute('data-heluo-branded'), false, '节点上不再留本插件的标记');
  assert.equal(doc.title, 'DeepSeek Harness', '没被动过的属性照常还原');
});

test('只经插件卸载：尚未等到的声明在卸载后出现，也不再注册', () => {
  const core = new SlotCore();
  const { plugin } = loadBrandClient();
  const ctx = createEffectContext(core);
  plugin.apply(ctx);
  assert.deepEqual(ctx.slots.injected, ['sidebar.brand.mark', 'conversation.hero.brand.mark', 'conversation.hero.frame']);
  for (const dispose of ctx.disposers.reverse()) dispose();
  ctx.slots.declare({ name: 'root', children: { ...UPSTREAM_SEATS } }, Null);
  assert.deepEqual(ctx.slots.registered, [], '卸载取消了等待，迟到的声明不会把品牌位占回去');
  for (const name of Object.keys(UPSTREAM_SEATS)) assert.deepEqual(core.entries(name), []);
});

test('品牌客户端不扫描、不改写页面正文（变异证明）', () => {
  const bodyAccess = /\b(?:document|doc)\.body\b/u;
  const wholeTreeScan = /querySelectorAll\(\s*['"`]\*['"`]/u;
  const hostLabelGuess = /(?:aria-label|alt)\*=/u;
  for (const [label, guard] of [
    ['正文访问', bodyAccess],
    ['整树扫描', wholeTreeScan],
    ['按 alt / aria-label 猜宿主标志', hostLabelGuess],
  ]) {
    assert.doesNotMatch(source, guard, label);
    assert.match(`${source}\n// ${label}: document.body querySelectorAll('*') alt*=`, guard, `守卫自身要能认出${label}`);
  }
});

test('骑乘飞行画布按需分配显存，独游与收势后保持零尺寸释放', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  assert.ok(frame.flightCanvas, '帧层应挂载飞行画布');
  frame.step(400);
  assert.equal(frame.flightCanvas.width, 0, '首播独游期间不分配飞行画布像素缓冲');
  assert.equal(frame.flightCanvas.height, 0);

  frame.activateBadge();
  frame.step(80);
  assert.ok(frame.flightCanvas.width > 0 && frame.flightCanvas.height > 0, '进入驭龙模式后按需分配飞行画布');

  frame.step(10600);
  assert.equal(frame.flightCanvas.width, 0, '驭龙收势后即时释放飞行画布显存');
  assert.equal(frame.flightCanvas.height, 0);
});

test('滚动事件只刷新轨道布局，不触发 getComputedStyle 样式重算', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  frame.step(300);
  const stylesBefore = frame.styleReads();
  const layoutsBefore = frame.layoutReads();
  frame.scroll();
  frame.step(20);
  assert.ok(frame.layoutReads() > layoutsBefore, '滚动后应更新轨道几何布局');
  assert.equal(frame.styleReads(), stylesBefore, '滚动事件不应触发 getComputedStyle');
});

test('鳞片合批显著压低单帧绘制指令数，数字模式仅在脉冲波峰局部点亮', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  // pixels 模式脉冲波峰帧（1680ms）与非波峰帧（5100ms）
  frame.clickChar('pixels');
  frame.step(1680);
  const pixelsWavePaints = frame.drawCalls.paints.length;
  assert.ok(pixelsWavePaints < 180, `pixels 波峰帧绘制调用应受合批控制，实际 ${pixelsWavePaints}`);
  frame.step(3420);
  const pixelsCalmPaints = frame.drawCalls.paints.length;
  assert.ok(pixelsCalmPaints < 60, `pixels 非波峰帧应高度合批，实际 ${pixelsCalmPaints}`);

  // code 模式非波峰帧（5100ms）仅保留轻骨架，不堆叠静态鳞片
  frame.step(4000);
  frame.clickChar('code');
  frame.step(5100);
  assert.equal(frame.mode(), 'code');
  const codeCalmPaints = frame.drawCalls.paints.length;
  assert.ok(codeCalmPaints < 60, `code 非波峰帧应避免静态鳞片堆叠，实际 ${codeCalmPaints}`);
});

test('孙悟原驭龙精雕：双模立体丝绸披风、C1 连续双翎、体积筋斗云与死资产清理', (t) => {
  assert.equal(source.includes('RIDER_FACE_ICON'), false, 'client.js 不再内嵌废弃的 84px 骑手面部纹理');
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  for (const [mode, capeColor, capeDeep, featherColor, featherRoot, featherTip, starColor, cloudColor, cloudShade, haloGold] of [
    ['pixels', '#c83424', '#4e1615', '#d93829', '#8c2b22', '#f3c16a', '#ffe694', '#fff7dc', '#ead6ad', '#f5bd41'],
    ['code', '#1e63d6', '#102350', '#38bdf8', '#5da4cc', '#d6f8ff', '#b8f7ff', '#e0faff', '#9cc7e4', '#f7d07a'],
  ]) {
    frame.activateBadge();
    frame.step(220);
    assert.equal(frame.mascotDraws.main.length, 0, '跃出变身瞬间骑手仅在飞行层绘制');
    const burstColors = new Set(frame.drawCalls.flightPaints.flatMap(({ colors }) => colors));
    assert.ok(burstColors.has(cloudColor), `${mode} 变身临界点应绘制筋斗云祥云团`);
    assert.ok(burstColors.has(cloudShade), `${mode} 变身临界点应绘制体积筋斗云暗部阴影`);
    assert.ok(burstColors.has(haloGold), `${mode} 变身临界点应绘制神光与云底金边`);
    assert.ok(burstColors.has(starColor), `${mode} 变身临界点应绘制星芒`);

    frame.step(1680);
    assert.equal(frame.mode(), mode);
    const colors = new Set(frame.drawCalls.paints.flatMap(({ colors }) => colors));
    assert.ok(colors.has(capeColor), `${mode} 驭龙态应绘制对应色系的御风披风主绸`);
    assert.ok(colors.has(capeDeep), `${mode} 驭龙态应绘制披风深层暗褶阴影`);
    assert.ok(colors.has(featherColor), `${mode} 驭龙态应绘制对应色系的双翎流光`);
    assert.ok(colors.has(featherRoot) && colors.has(featherTip), `${mode} 驭龙态应绘制双翎根梢渐变层次`);
    assert.ok(colors.has(starColor), `${mode} 驭龙态应绘制标志性四角星光`);
    frame.step(9000);
  }
});
