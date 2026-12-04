/**
 * `@heluo/forge-brand` Web 客户端（`client.js`）用例。
 *
 * 品牌位走宿主的正式插槽。上游把侧栏品牌标、品牌名与首页品牌位声明为三个 single 槽，由官方插件
 * `@deepseek-ai/dsh-client-ui-brand-official` 以默认优先级占位。遮蔽是否成立、同优先级是否被拒，
 * 这里跑在上游真实的 SlotCore（`@deepseek-ai/dsh-client-ui-slots`，钉在 `.dsh-version` 基线）上，
 * 不是一份照着实现写出来的模型。
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots';

const here = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(here, '..');
const REPO_ROOT = join(PKG_ROOT, '..', '..');
const CLIENT_ID = '@heluo/forge-brand';
const source = await readFile(join(PKG_ROOT, 'client.js'), 'utf8');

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
    /** 宿主一侧的声明：进真实 SlotCore，不计入小原办公占位。 */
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

test('品牌位：等品牌与首页帧槽声明后注册小原办公占位，优先级低于上游默认值', () => {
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

test('遮蔽：上游官方占位仍在时，小原办公占位胜出而不抛错，卸载后原样交还', () => {
  const { core, facade } = applyWithUpstream();
  const singleSeats = [
    ['sidebar.brand.mark', OfficialWhale],
    ['sidebar.brand.name', OfficialWordmark],
    ['conversation.hero.brand.mark', OfficialWhale],
  ];
  for (const [name, upstream] of singleSeats) {
    const heluo = seatRecord(facade, name).component;
    assert.deepEqual(core.entries(name).map((entry) => entry.component), [heluo, upstream], `${name}：小原办公优先级在前`);
    assert.deepEqual(core.entriesOfSlot(name).map((entry) => entry.component), [heluo], `${name}：single 槽只有一个 cell，渲染的是小原办公占位`);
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
  // 品牌名位已被同优先级占住：小原办公在这一位的注册必然冲突。
  core.register({ name: 'sidebar.brand.name', priority: -10 }, OfficialWordmark);
  core.register({ name: 'conversation.hero.brand.mark' }, OfficialWhale);
  const doc = makeDocument();
  const { plugin, warnings } = loadBrandClient({ globals: { document: doc } });
  const ctx = createEffectContext(core);
  plugin.apply(ctx);
  assert.equal(core.entriesOfSlot('sidebar.brand.mark')[0].component, OfficialWhale, '成对的侧栏占位事务安装：品牌名失败时品牌标一并撤回，不留半套品牌');
  assert.equal(core.entriesOfSlot('sidebar.brand.name')[0].component, OfficialWordmark);
  assert.equal(core.entriesOfSlot('conversation.hero.brand.mark')[0].component, seatRecord(ctx.slots, 'conversation.hero.brand.mark').component, '首页品牌位独立注册，不受侧栏冲突影响');
  assert.equal(doc.title, '小原办公', '页面身份不因插槽冲突丢失');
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

test('占位组件按专区渲染小原变体、铭牌锁标与首页苍螭帧层', async () => {
  const { facade } = applyWithUpstream();

  const mark = render(seatRecord(facade, 'sidebar.brand.mark').component({ size: 24 }))[0];
  assert.equal(mark.type, 'img');
  assert.equal(mark.props.width, 24);
  assert.equal(mark.props.height, 24);
  assert.equal(mark.props.alt, '');
  assert.equal(mark.props['aria-hidden'], 'true', '品牌位是装饰图形，宿主容器已对读屏隐藏');
  assert.equal(mark.props.style.objectFit, 'contain');
  assert.match(mark.props.src, /^data:image\/png;base64,/u);

  const hero = render(seatRecord(facade, 'conversation.hero.brand.mark').component({ size: 34, className: 'host-hero-mark' }))[0];
  assert.equal(hero.type, 'span');
  assert.equal(hero.props['data-heluo-hero-brand'], '1');
  assert.equal(findNodes(hero, (n) => n.props?.className === 'heluo-hero-emblem').length, 1, '右侧小原应置于底座化方圆徽章内，消除悬空截断感');
  assert.equal(findNodes(hero, (n) => n.props?.className === 'heluo-hero-divider').length, 1, '右侧整体品牌锁标应包含竖向分隔光丝');
  const heroImgs = findNodes(hero, (n) => n.type === 'img');
  assert.equal(heroImgs.length, 1);
  assert.equal(heroImgs[0].props.width, 34);
  assert.equal(heroImgs[0].props.height, 34);
  assert.equal(heroImgs[0].props.className, 'host-hero-mark heluo-hero-mark-img', '首页品牌位必须保留宿主类名，几何与悬停动效由它维持');
  assert.equal(textOf(hero), '原启新境智能工作台小原办公·XIAOYUAN WORK');

  const name = render(seatRecord(facade, 'sidebar.brand.name').component({}))[0];
  assert.equal(name.type, 'span');
  assert.equal(name.props.title, '小原办公');
  assert.equal(name.props.role, 'img', '按图形字标向读屏呈现完整名称');
  assert.equal(name.props['aria-label'], '小原办公');
  assert.equal(textOf(name), '小原办公');
  assert.deepEqual(name.children.map(textOf), ['小原', '办公']);
  assert.equal(name.children[1].props.className, 'heluo-brand-name-suffix');

  const content = createElement('section', { id: 'scroll' }, 'ok');
  const frame = seatRecord(facade, 'conversation.hero.frame').component;
  const [frameHero] = findNodes(frame({ hero: true, children: content }), (n) => n.props?.className === 'heluo-hero-frame');
  assert.equal(frameHero.props.className, 'heluo-hero-frame');
  assert.equal(findNodes(frameHero, (n) => n.props?.['data-heluo-cangchi-canvas'] === '1').length, 1);
  assert.equal(frameHero.children[2], content);

  const [frameChat] = findNodes(frame({ hero: false, children: content }), (n) => n.props?.className === 'heluo-hero-frame');
  assert.equal(frameChat.type, frameHero.type, '切换首页与对话态时宿主子节点的父级保持稳定');
  assert.equal(frameChat.props.className, 'heluo-hero-frame');
  assert.equal(frameChat.props.onClick, undefined);
  assert.deepEqual(frameChat.children, [null, null, content], '只移除装饰层，宿主子节点保持位置');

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
  reducedMotion = false,
  titleReady = true,
} = {}) {
  const rafQueue = new Map();
  const resizeObservers = [];
  let nextRaf = 0;
  let nowMs = 1000;
  let onTheme;
  let onMotionChange;
  let themeAttributes = [];
  let darkTheme = false;
  let computedStyleCalls = 0;
  let layoutReads = 0;
  const drawCalls = {
    clear: 0, fill: 0, measureText: 0, emblem: 0, mainMask: 0, texts: new Set(),
    bounds: null, paints: [],
  };

  function recordPoint(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    drawCalls.bounds ??= { minX: x, maxX: x, minY: y, maxY: y };
    if (x < drawCalls.bounds.minX) drawCalls.bounds.minX = x;
    if (x > drawCalls.bounds.maxX) drawCalls.bounds.maxX = x;
    if (y < drawCalls.bounds.minY) drawCalls.bounds.minY = y;
    if (y > drawCalls.bounds.maxY) drawCalls.bounds.maxY = y;
  }

  function makeCtx(isMain) {
    const stateStack = [];
    let matrix = [1, 0, 0, 1, 0, 0];
    let path = [];
    let lastPoint;
    let contours = [];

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
      if (!isMain || ctx.globalAlpha < 0.02 || !points.length) return;
      const margin = width * Math.hypot(matrix[0], matrix[1]) / 2;
      const minX = Math.min(...points.map(([x]) => x)) - margin;
      const maxX = Math.max(...points.map(([x]) => x)) + margin;
      const minY = Math.min(...points.map(([, y]) => y)) - margin;
      const maxY = Math.max(...points.map(([, y]) => y)) + margin;
      recordPoint(minX, minY);
      recordPoint(maxX, maxY);
      drawCalls.paints.push({ colors: style?.stops ?? [style], minX, maxX, minY, maxY, contours, width });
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
      clearRect() {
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
      beginPath() { path = []; lastPoint = undefined; contours = []; },
      closePath() {},
      moveTo(x, y) { contours.push([]); this.lineTo(x, y); },
      lineTo(x, y) {
        contours.at(-1)?.push([x, y]);
        lastPoint = point(x, y);
        path.push(lastPoint);
      },
      quadraticCurveTo(cx, cy, x, y) { curveTo([point(cx, cy)], point(x, y)); },
      bezierCurveTo(cx, cy, dx, dy, x, y) { curveTo([point(cx, cy), point(dx, dy)], point(x, y)); },
      arc(x, y, radius, start, end) { this.ellipse(x, y, radius, radius, 0, start, end); },
      ellipse(x, y, rx, ry, rotation = 0, start = 0, end = 2 * Math.PI) {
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
      },
      stroke(pathObject) {
        if (!pathObject) paint(this, path, this.strokeStyle, this.lineWidth);
      },
      fillRect(x, y, w, h) {
        paint(this, [point(x, y), point(x + w, y), point(x, y + h), point(x + w, y + h)], this.fillStyle);
      },
      fillText(text) {
        if (isMain) drawCalls.texts.add(String(text));
      },
      measureText(t) { drawCalls.measureText += 1; return { width: t.length * 5 }; },
      drawImage() {
        if (isMain && this.globalCompositeOperation === 'destination-in') drawCalls.mainMask += 1;
      },
      createLinearGradient() { return { stops: [], addColorStop(_offset, color) { this.stops.push(color); } }; },
    };
  }

  function makeCanvas(doc, isMain = false) {
    const attrs = new Map();
    const ctx = makeCtx(isMain);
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

  const fakeDoc = Object.assign(new EventTarget(), {
    hidden,
    documentElement: {},
    activeElement: null,
    createElement: () => makeCanvas(fakeDoc),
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
  const titleNode = Object.assign(new FakeElement('SPAN'), {
    getBoundingClientRect() { layoutReads += 1; return titleRect; },
    querySelector: (selector) => selector === '.heluo-hero-mark' ? badgeNode : null,
  });
  const badgeNode = Object.assign(new FakeElement('SPAN'), {
    getBoundingClientRect() {
      layoutReads += 1;
      return domRect(titleRect.left, titleRect.top, 44, 44);
    },
  });

  let loaded = null;
  const sandbox = {
    window: {
      __ModuleLoader__: { load(entry) { loaded = entry; } },
      matchMedia: (query) => ({
        get matches() { return query.includes('reduced-motion') ? reducedMotion : false; },
        addEventListener(_type, callback) {
          if (query.includes('reduced-motion')) onMotionChange = callback;
        },
        removeEventListener() {
          if (query.includes('reduced-motion')) onMotionChange = undefined;
        },
      }),
    },
    getComputedStyle: () => {
      computedStyleCalls += 1;
      const vars = darkTheme
        ? {
          '--heluo-cangchi-ink': '#818cf8',
          '--heluo-cangchi-violet': '#c084fc',
          '--heluo-cangchi-cyan': '#22d3ee',
          '--heluo-cangchi-pulse': '#e0f2fe',
          '--heluo-cangchi-current': '#528fff',
          '--heluo-cangchi-body': '#e47953',
          '--heluo-cangchi-shadow': '#8c312f',
          '--heluo-cangchi-edge': '#f8be78',
          '--heluo-cangchi-gold': '#d99b55',
          '--heluo-cangchi-light': '#ffdfa2',
          '--heluo-cangchi-current-core': '#a8e3ff',
          '--heluo-cangchi-digital': '#2c5cb0',
          '--heluo-cangchi-digital-shadow': '#202b69',
          '--heluo-cangchi-digital-edge': '#73d0ff',
          '--heluo-cangchi-digital-light': '#c0f8ff',
          '--heluo-shenlong-body': '#dc2626',
          '--heluo-shenlong-gold': '#f59e0b',
        }
        : {
          '--heluo-cangchi-ink': '#4f46e5',
          '--heluo-cangchi-violet': '#9333ea',
          '--heluo-cangchi-cyan': '#06b6d4',
          '--heluo-cangchi-pulse': '#22d3ee',
          '--heluo-cangchi-current': '#2458ec',
          '--heluo-cangchi-body': '#bd4734',
          '--heluo-cangchi-shadow': '#75292a',
          '--heluo-cangchi-edge': '#813e30',
          '--heluo-cangchi-gold': '#a6612b',
          '--heluo-cangchi-light': '#ffdc91',
          '--heluo-cangchi-current-core': '#87c6ff',
          '--heluo-cangchi-digital': '#204e8a',
          '--heluo-cangchi-digital-shadow': '#192956',
          '--heluo-cangchi-digital-edge': '#155a9f',
          '--heluo-cangchi-digital-light': '#a3eaff',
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
      constructor(callback) { onTheme = callback; }
      observe(_target, { attributeFilter }) { themeAttributes = attributeFilter; }
      disconnect() { themeAttributes = []; }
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
  const [brand] = findNodes(element, (n) => n.props?.['data-heluo-hero-brand'] === '1');
  const [badge] = findNodes(brand, (n) => n.props?.className === 'heluo-hero-emblem');
  const frameNode = Object.assign(new FakeElement(), { contains: (target) => target.parentElement === frameNode });
  const attachTitle = () => {
    badge.props.ref?.(badgeNode);
    brand.props.ref?.(titleNode);
  };
  const canvasNode = makeCanvas(fakeDoc, true);
  if (titleReady) attachTitle();
  canvas.props.ref(canvasNode);
  element.props.ref?.(frameNode);

  return {
    drawCalls,
    replayBeforeAttach,
    replayButton,
    mode: () => canvasNode.getAttribute('data-heluo-cangchi-mode'),
    stage: () => canvasNode.getAttribute('data-heluo-cangchi-stage'),
    styleReads: () => computedStyleCalls,
    layoutReads: () => layoutReads,
    pendingFrames: () => rafQueue.size,
    observedElements: () => resizeObservers.reduce((total, observer) => total + observer.targets.size, 0),
    attachTitle,
    step(ms) {
      nowMs += ms;
      for (const [id, callback] of [...rafQueue]) {
        if (rafQueue.delete(id)) callback(nowMs);
      }
    },
    replay() {
      element.props.onClick({
        button: 0,
        target: { closest: () => null },
        currentTarget: { contains: () => false },
      });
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
        frameNode.dispatchEvent(event);
        return event;
      }
      const handler = eventType === 'compositionstart' ? 'onCompositionStartCapture' : 'onInputCapture';
      element.props[handler]?.(event);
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
      if (themeAttributes.includes('data-ds-dark-theme')) onTheme();
    },
    dispose() {
      element.props.ref?.(null);
      canvas.props.ref(null);
      brand.props.ref?.(null);
    },
  };
}

test('首播金红龙，空白处点击重放数字龙，画布逐帧免读样式或布局', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  frame.step(400);
  assert.equal(frame.mode(), 'pixels');
  assert.ok(frame.drawCalls.bounds, '金红龙应自动显现');
  assert.ok(frame.drawCalls.paints.some(({ colors }) => colors.includes('#bd4734')), '首播采用朱红色板');
  assert.ok(frame.drawCalls.paints.some(({ colors }) => colors.includes('#a6612b')), '首播带有金色描边');
  const firstBounds = frame.drawCalls.bounds;
  const reads = [frame.styleReads(), frame.layoutReads(), frame.drawCalls.measureText];
  frame.drawCalls.texts.clear();
  for (let step = 0; step < 8; step++) frame.step(140);
  assert.notDeepEqual(frame.drawCalls.bounds, firstBounds, '纹理显现期间龙身继续游动');
  assert.ok(!frame.drawCalls.texts.has('AI'), '金红首播在票纹阶段保持实体字形');
  assert.deepEqual([frame.styleReads(), frame.layoutReads(), frame.drawCalls.measureText], reads);

  frame.step(2600);
  assert.equal(frame.stage(), null);
  assert.equal(frame.drawCalls.bounds, null, '首播结束后应清屏');
  frame.replay();
  frame.step(1600);
  assert.equal(frame.mode(), 'code');
  assert.ok(frame.drawCalls.bounds, '重放应重新出现完整数字龙');
  assert.ok(frame.drawCalls.texts.has('AI'), '数字龙票纹应有可读 AI 字样');
  assert.ok(frame.drawCalls.paints.some(({ colors }) => colors.includes('#204e8a')), '数字龙采用冷色色板');
});

test('首页首次可见且画布尺寸有效时自播一次，减动效模式保持静止', (t) => {
  const background = mountCangchiFrame({ hidden: true });
  const visibleTitle = domRect(420, 285, 273, 50);
  const zeroSize = mountCangchiFrame({ width: 0, height: 0, titleRect: visibleTitle });
  const reduced = mountCangchiFrame({ hidden: true, width: 0, height: 0, reducedMotion: true });
  for (const frame of [background, zeroSize, reduced]) {
    t.after(frame.dispose);
    assert.equal(frame.mode(), null);
  }

  background.show(true);
  assert.equal(background.mode(), 'pixels', '后台挂载后回到前台应开始自播');
  zeroSize.resize(1200, 720);
  zeroSize.step(30);
  assert.equal(zeroSize.mode(), 'pixels', '画布获得有效尺寸时应开始自播');

  for (const frame of [background, zeroSize]) {
    frame.step(4200);
    assert.equal(frame.stage(), null, '约四秒后首播结束');
    assert.equal(frame.drawCalls.bounds, null, '播放完后画布还原为空');
    const fills = frame.drawCalls.fill;
    frame.show(false);
    frame.show(true);
    frame.resize(1000, 640);
    frame.step(30);
    assert.equal(frame.mode(), 'pixels');
    assert.equal(frame.drawCalls.fill, fills, '后续可见性和尺寸变化不应再次触发自播');
  }

  reduced.show(true);
  reduced.resize(1200, 720);
  reduced.step(30);
  assert.equal(reduced.mode(), null);
  assert.equal(reduced.drawCalls.fill, 0);
});

test('点阵与代码模式的起势和收势均保留主画布龙印', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  for (const mode of ['pixels', 'code']) {
    assert.equal(frame.mode(), mode);
    for (const [elapsed, phase] of [[400, '起势'], [3200, '收势']]) {
      const before = frame.drawCalls.emblem;
      frame.step(elapsed);
      assert.ok(frame.drawCalls.emblem > before, `${mode} 模式${phase}应绘制龙印`);
      assert.equal(frame.drawCalls.mainMask, 0, `${mode} 模式${phase}应保留主画布轮廓外的龙印`);
    }
    frame.step(600);
    if (mode === 'pixels') frame.replay();
  }
});

test('一次首播绘出三枚票据团花，匹配两端后钴蓝脉冲沿龙脊抵达龙眼', (t) => {
  const frame = mountCangchiFrame({ width: 390, height: 740, titleRect: domRect(64, 282, 255, 50) });
  t.after(frame.dispose);
  const paints = () => frame.drawCalls.paints;
  const matches = () => paints().filter(({ colors, width }) => width === 2.5 && colors.includes('#2458ec'));
  const pulse = () => paints().find(({ colors, width }) => width === 5.8 && colors.includes('#2458ec'));

  frame.step(500);
  assert.equal(frame.stage(), 'materialize');
  assert.equal(pulse(), undefined);
  frame.step(1450);
  assert.equal(frame.stage(), 'ticket');
  const rosettes = paints().filter(({ width, minX, maxX }) => width === 0.95 && maxX - minX > 8 && maxX - minX < 46);
  const petals = rosettes.map(({ contours }) => {
    assert.equal(contours.length, 2, '每枚团花由两条连续刻线组成');
    const radii = contours[0].slice(0, -1).map(([x, y]) => Math.hypot(x, y));
    return radii.filter((r, i) => r >= radii.at(i - 1) && r > radii[(i + 1) % radii.length]).length;
  });
  assert.deepEqual(petals, [6, 4, 6], '首尾团花相同，中间票纹有辨识差异');
  assert.ok(frame.drawCalls.texts.has('¥'), '中间票纹标有币种识别符');
  assert.equal(matches().length, 0);

  frame.step(510);
  assert.equal(frame.stage(), 'match');
  assert.equal(matches().length, 1, '匹配先点亮近端');
  frame.step(320);
  assert.equal(matches().length, 2, '远端随后与近端形成匹配，中间节点保持低亮');
  const startingPulse = pulse();
  assert.ok(startingPulse, '两端匹配后，钴蓝沿龙脊启动');
  frame.step(510);
  const finishingPulse = pulse();
  assert.ok(finishingPulse.maxX - finishingPulse.minX > startingPulse.maxX - startingPulse.minX + 35, '钴蓝脉冲沿脊线延伸');
  assert.ok(paints().some(({ colors, width, minX, maxX }) => width === 0 && colors.includes('#87c6ff') && maxX - minX < 12), '龙眼有独立亮芯');

  frame.step(330);
  assert.equal(frame.stage(), 'settle');
  frame.step(500);
  assert.equal(frame.stage(), null);
  assert.equal(frame.drawCalls.bounds, null);
});

// 画布与标题矩形取自 DSH 0.2.2-rc.5 的实际布局。
for (const { viewport, width, height, left, titleRect } of [
  { viewport: '390×780', width: 390, height: 740, left: 0, titleRect: domRect(64, 282, 255, 50) },
  { viewport: '1280×800', width: 1000, height: 760, left: 280, titleRect: domRect(640, 292, 273, 50) },
  { viewport: '320×600', width: 320, height: 560, left: 0, titleRect: domRect(29.516, 192, 253.953, 50) },
]) {
  test(`${viewport} 首页首播在标题上方留出 16px，各阶段保持可见`, (t) => {
    const canvasTop = 40;
    const frame = mountCangchiFrame({ width, height, left, top: canvasTop, titleRect });
    t.after(frame.dispose);
    const titleTop = titleRect.top - canvasTop;
    let previous = 0;
    for (const elapsed of [400, 1700, 2600, 3650]) {
      frame.step(elapsed - previous);
      previous = elapsed;
      assert.ok(frame.drawCalls.bounds, `${elapsed}ms 应有可见的龙身`);
      const { minX, maxX, minY, maxY } = frame.drawCalls.bounds;
      assert.ok(maxY <= titleTop - 16, `${elapsed}ms 龙身下缘 ${maxY.toFixed(1)}px 应在标题顶缘 ${titleTop}px 之上留出 16px`);
      assert.ok(minX >= 0 && maxX <= width && minY >= 0, `${elapsed}ms 龙身应留在画布内`);
      assert.ok(maxX - minX >= 64 && maxY - minY >= 10, `${elapsed}ms 龙身应保有可辨识的体量`);
    }
  });
}

test('标题晚到或顶部余量不足时保持静态，余量恢复后首播', (t) => {
  const frame = mountCangchiFrame({
    width: 320, height: 400, titleReady: false, titleRect: domRect(32, 121, 255, 50),
  });
  t.after(frame.dispose);
  frame.step(600);
  assert.equal(frame.replayButton(), undefined);
  assert.equal(frame.drawCalls.bounds, null);

  frame.attachTitle();
  frame.step(600);
  assert.equal(frame.replayButton(), undefined);
  assert.equal(frame.drawCalls.bounds, null);

  frame.resize(320, 560, domRect(29.516, 192, 253.953, 50));
  frame.step(30);
  frame.step(500);
  assert.equal(frame.mode(), 'pixels');
  assert.ok(frame.replayButton());
  assert.ok(frame.drawCalls.bounds?.maxY <= 192 - 40 - 16);
});

test('320×320 的实际首页保留静态品牌徽章，空白点击也不启播', (t) => {
  const frame = mountCangchiFrame({ width: 320, height: 280, titleRect: domRect(29.516, 52, 253.953, 50) });
  t.after(frame.dispose);
  frame.step(2600);
  assert.equal(frame.replayButton(), undefined);
  assert.equal(frame.mode(), null);
  frame.replay();
  frame.step(500);
  assert.equal(frame.mode(), null);
  assert.equal(frame.drawCalls.fill, 0);
});

for (const { eventType, label } of [
  { eventType: 'input', label: '实际输入' },
  { eventType: 'compositionstart', label: '中文输入法组合' },
  { eventType: 'beforeinput', label: 'Lexical 拦截的原生 beforeinput' },
]) {
  test(`${label}触发首播及时收势并保留编辑焦点`, (t) => {
    const frame = mountCangchiFrame();
    t.after(frame.dispose);
    frame.step(550);
    const editor = frame.focusEditor(eventType === 'beforeinput');
    const beforeFocus = frame.drawCalls.bounds;
    frame.step(300);
    assert.notDeepEqual(frame.drawCalls.bounds, beforeFocus, '只获得焦点时龙身仍继续游动');
    assert.equal(frame.stage(), 'ticket');

    const event = frame.edit(editor, eventType);
    frame.step(200);
    assert.equal(event.defaultPrevented, false);
    assert.equal(frame.activeElement(), editor);
    assert.equal(frame.stage(), null, `${label}开始后需在 200ms 内收势`);
    assert.equal(frame.drawCalls.bounds, null);
    frame.show(false);
    frame.show(true);
    frame.step(500);
    assert.equal(frame.drawCalls.bounds, null, '从后台恢复后不重新开始被输入打断的首播');
  });
}

test('窄而高的画布为两种游动模式保留边距且不绘制游动轨迹', (t) => {
  const frame = mountCangchiFrame({ width: 320, height: 600 });
  t.after(frame.dispose);
  for (const mode of ['pixels', 'code']) {
    assert.equal(frame.mode(), mode);
    frame.step(2000);
    assert.equal(frame.drawCalls.orbit, undefined, `${mode} 模式不应绘制游动轨迹椭圆`);
    const { minX, maxX, minY, maxY } = frame.drawCalls.bounds;
    assert.ok(minX >= 10 && maxX <= 310, `${mode} 模式的龙身水平绘制应保留安全边距`);
    assert.ok(minY >= 20 && maxY <= 580, `${mode} 模式的龙身垂直绘制应保留安全边距`);
    if (mode === 'pixels') frame.replay();
  }
});

test('宿主切换深色主题标记后更新金红龙与数字龙色板', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  const colors = () => new Set(frame.drawCalls.paints.flatMap(({ colors }) => colors));
  frame.step(400);
  assert.ok(colors().has('#bd4734'));

  frame.setDarkTheme(true);
  frame.step(500);
  assert.ok(colors().has('#e47953'));
  assert.ok(!colors().has('#bd4734'));

  frame.replay();
  frame.step(400);
  assert.equal(frame.mode(), 'code');
  assert.ok(colors().has('#2c5cb0'));
  assert.ok(colors().has('#73d0ff'));

  frame.setDarkTheme(false);
  frame.step(500);
  assert.ok(colors().has('#204e8a'));
  assert.ok(colors().has('#155a9f'));
  assert.ok(!colors().has('#2c5cb0'));
});

test('播放中的画布折叠为零尺寸时暂停，恢复后从同一位置继续', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  frame.step(1600);
  const boundsBeforeCollapse = frame.drawCalls.bounds;
  const clearsBeforeCollapse = frame.drawCalls.clear;

  frame.resize(0, 720);
  frame.setDarkTheme(true);
  frame.step(200);
  frame.show(false);
  frame.show(true);
  frame.step(6000);
  assert.equal(frame.drawCalls.clear, clearsBeforeCollapse, '折叠期间不绘制画布');

  frame.resize(1200, 720);
  assert.deepEqual(frame.drawCalls.bounds, boundsBeforeCollapse, '折叠期间暂停播放进度');
  assert.equal(frame.mode(), 'pixels');
  frame.step(40);
  assert.notDeepEqual(frame.drawCalls.bounds, boundsBeforeCollapse, '尺寸恢复后继续播放');
});

test('切屏隐藏页签时无缝暂停并原位续播，卸载时停止绘制与布局观察', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  frame.step(1400);
  const boundsBeforeHide = frame.drawCalls.bounds;
  const clearsBeforeHide = frame.drawCalls.clear;

  frame.show(false);
  frame.step(4000);
  assert.equal(frame.drawCalls.clear, clearsBeforeHide, '页签隐藏期间应停止绘制');

  frame.show(true);
  assert.deepEqual(frame.drawCalls.bounds, boundsBeforeHide, '回到前台时应从暂停时的精确位置续播而不跳帧');
  frame.step(40);
  assert.notDeepEqual(frame.drawCalls.bounds, boundsBeforeHide, '续播后继续平滑游进');

  frame.replay();
  assert.equal(frame.mode(), 'code');
  assert.ok(frame.pendingFrames() > 0 && frame.observedElements() > 0);
  frame.dispose();
  assert.equal(frame.pendingFrames(), 0);
  assert.equal(frame.observedElements(), 0);
  const clearsAfterDispose = frame.drawCalls.clear;
  frame.show(false);
  frame.show(true);
  frame.step(200);
  assert.equal(frame.drawCalls.clear, clearsAfterDispose, '卸载后页签变化不应再绘制');
});

test('品牌徽章只在帧层可以播放时提供重放按钮', (t) => {
  const frame = mountCangchiFrame();
  const reduced = mountCangchiFrame({ reducedMotion: true });
  for (const mounted of [frame, reduced]) t.after(mounted.dispose);
  assert.ok(!frame.replayBeforeAttach, '品牌标独立渲染时没有重放按钮');
  assert.ok(!reduced.replayButton(), '减动效时徽章是静态图标');

  const button = frame.replayButton();
  assert.equal(button.props['aria-label'], '重放苍螭动效');
  button.props.onClick();
  assert.equal(frame.mode(), 'code', '徽章激活后切换模式重放');

  frame.reduceMotion();
  frame.step(40);
  assert.equal(frame.replayButton(), undefined);
  frame.reduceMotion(false);
  frame.step(40);
  assert.ok(frame.replayButton(), '关闭减动效后恢复重放按钮');

  frame.resize(0, 720);
  assert.equal(frame.replayButton(), undefined);
  frame.resize(1200, 720);
  frame.step(30);
  assert.ok(frame.replayButton());
  frame.dispose();
  assert.equal(frame.replayButton(), undefined, '帧层卸载时撤销重放能力');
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
  assert.equal(doc.title, '小原办公', '页面身份不受影响');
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
  assert.equal(doc.title, '小原办公');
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

  const decodePng = (uri) => {
    const encoded = /^data:image\/png;base64,(.+)$/u.exec(uri);
    assert.ok(encoded, '图标必须是 base64 PNG data URI');
    const buf = Buffer.from(encoded[1], 'base64');
    assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR');
    return buf;
  };

  const headUrls = [...iconLinks.map((link) => link.getAttribute('href')), installIcon.src];
  assert.equal(new Set(headUrls).size, 1, '页面标签、Apple 主屏与 Web 清单共用 192px 主图标');
  const productBuf = decodePng(headUrls[0]);
  assert.equal(productBuf.equals(await readFile(join(REPO_ROOT, 'docs', 'assets', 'branding', 'cyber-long', 'sizes', 'app-icon-192.png'))), true);
  assert.equal(productBuf.readUInt32BE(16), 192);
  assert.equal(productBuf.readUInt32BE(20), 192);

  const sidebarBuf = decodePng(sidebar.props.src);
  assert.equal(sidebarBuf.equals(await readFile(join(REPO_ROOT, 'docs', 'assets', 'branding', 'cyber-long', 'primary', 'sidebar-mark.png'))), true);
  assert.equal(sidebarBuf.readUInt32BE(16), 84);
  assert.equal(sidebarBuf.readUInt32BE(20), 84);

  const heroBuf = decodePng(heroImg.props.src);
  assert.equal(heroBuf.equals(await readFile(join(REPO_ROOT, 'docs', 'assets', 'branding', 'cyber-long', 'primary', 'hero-mark-ai.png'))), true);
  assert.equal(heroBuf.readUInt32BE(16), 144);
  assert.equal(heroBuf.readUInt32BE(20), 144);
});

// ── 页面身份 ──────────────────────────────────────────────────────────────────

test('页面身份：标题、图标链接、Web 清单与安装名接到小原办公，卸载时还原', () => {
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

  assert.equal(doc.title, '小原办公');
  for (const link of [touch, dark, light]) {
    assert.match(link.getAttribute('href'), /^data:image\/png;base64,/u);
    assert.equal(link.getAttribute('type'), 'image/png');
    assert.equal(link.getAttribute('data-heluo-branded'), '1');
  }
  assert.equal(dark.getAttribute('media'), '(prefers-color-scheme: dark)', '只换身份，不动宿主的深浅色选择');
  assert.match(manifest.getAttribute('href'), /^data:application\/manifest\+json,/u);
  const webApp = manifestOf(plugin, doc);
  assert.equal(webApp.name, '小原办公');
  assert.equal(webApp.short_name, '小原办公');
  assert.equal(webApp.start_url, 'http://app.corp.example/', '启动入口取宿主清单所在的应用根');
  assert.equal(webApp.scope, 'http://app.corp.example/');
  assert.doesNotMatch(JSON.stringify(webApp), /deepseek|harness|\bdsh\b/iu, '清单里不得残留上游名称或图标');
  assert.equal(appleTitle.getAttribute('content'), '小原办公', 'iOS 添加到主屏时的名称');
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
  // meta 按名称精确匹配：只有承载安装名的两项接成「小原办公」，能力声明、主题色等一律不碰。
  assert.deepEqual(
    ['apple-mobile-web-app-title', 'Application-Name', 'theme-color', 'mobile-web-app-capable', '', null].map((name) =>
      metaTakeover(name),
    ),
    ['小原办公', '小原办公', null, null, null, null],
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
    assert.equal(webApp.name, '小原办公', label);
  }
  // 清单链接本身不是合法地址：同样省略，而不是让页面身份接管整体失败。
  const broken = manifestAfter({ baseURI: 'http://app.corp.example/', href: 'http://[not-a-host/' });
  assert.equal(broken.start_url, undefined);
  assert.equal(broken.name, '小原办公');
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
  // 链接已是小原办公清单（data: 地址）时沿用接管那一刻算出的应用根。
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
  assert.equal(doc.title, '小原办公');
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

  // 宿主复用同一个 meta 节点、只改 content；图标链接只改了 type：观察器通知后下一帧同步回小原办公。
  const appleTitle = metaOf(doc.head, 'apple-mobile-web-app-title');
  const favicon = linksOf(doc.head, 'icon')[0];
  const brandedHref = favicon.getAttribute('href');
  appleTitle.setAttribute('content', '上游新名字');
  favicon.setAttribute('type', 'image/x-icon');
  observed[0].observer.callback();
  assert.equal(frames.length, 1, '通知合并成一帧');
  frames.shift()();
  assert.equal(appleTitle.getAttribute('content'), '小原办公');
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
  assert.equal(writes, 0, '已是小原办公的值不再写入');
  assert.equal(appleTitle.getAttribute('content'), '小原办公');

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
  assert.equal(appleTitle.getAttribute('content'), '小原办公');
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
