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
/** 把组件类型的元素逐层调用到底，得到一张只有宿主标签与文本的树。 */
function render(node) {
  if (Array.isArray(node)) return node.flatMap(render);
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (!isElement(node)) return [];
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
  const react = {
    createElement,
    useId: () => ':r0:',
    useRef: (initial) => ({ current: initial }),
    useCallback: (fn) => fn,
    useEffect: () => {},
  };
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
  const frameHero = frame({ hero: true, children: content });
  assert.equal(frameHero.props.className, 'heluo-hero-frame');
  assert.equal(findNodes(frameHero, (n) => n.props?.['data-heluo-cangchi-canvas'] === '1').length, 1);
  assert.equal(frameHero.children[2], content);

  const frameChat = frame({ hero: false, children: content });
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

function mountCangchiFrame({ hidden = false, width = 1200, height = 720, reducedMotion = false } = {}) {
  const rafQueue = new Map();
  let nextRaf = 0;
  let nowMs = 1000;
  let onResize;
  let onTheme;
  let onMotionChange;
  let themeAttributes = [];
  let darkTheme = false;
  let computedStyleCalls = 0;
  const drawCalls = { clear: 0, fill: 0, stroke: 0, fillRect: 0, measureText: 0, drawImage: 0, emblem: 0, mainMask: 0, codeColors: new Set(), texts: new Set(), codeTexts: new Set(), bounds: null };

  function recordPoint(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    drawCalls.bounds ??= { minX: x, maxX: x, minY: y, maxY: y };
    if (x < drawCalls.bounds.minX) drawCalls.bounds.minX = x;
    if (x > drawCalls.bounds.maxX) drawCalls.bounds.maxX = x;
    if (y < drawCalls.bounds.minY) drawCalls.bounds.minY = y;
    if (y > drawCalls.bounds.maxY) drawCalls.bounds.maxY = y;
  }

  function makeCtx(isMain) {
    const compositeStack = [];
    return {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      setTransform() {},
      clearRect() {
        if (isMain) {
          drawCalls.clear += 1;
          drawCalls.bounds = null;
        }
      },
      save() { compositeStack.push(this.globalCompositeOperation); },
      restore() { this.globalCompositeOperation = compositeStack.pop(); },
      translate() {},
      rotate() {},
      scale() {},
      beginPath() {},
      closePath() {},
      moveTo(x, y) { if (isMain) recordPoint(x, y); },
      lineTo(x, y) { if (isMain) recordPoint(x, y); },
      quadraticCurveTo(_cx, _cy, x, y) { if (isMain) recordPoint(x, y); },
      arc() {},
      ellipse(x, y, rx, ry) { drawCalls.orbit = { x, y, rx, ry }; },
      setLineDash() {},
      fill(path) {
        drawCalls.fill += 1;
        if (isMain && path && this.globalAlpha > 0) drawCalls.emblem += 1;
      },
      stroke() { drawCalls.stroke += 1; },
      fillRect() { drawCalls.fillRect += 1; },
      fillText(text) {
        if (isMain) drawCalls.texts.add(String(text));
        else {
          drawCalls.codeColors.add(this.fillStyle);
          drawCalls.codeTexts.add(String(text));
        }
      },
      measureText(t) { drawCalls.measureText += 1; return { width: t.length * 5 }; },
      drawImage() {
        drawCalls.drawImage += 1;
        if (isMain && this.globalCompositeOperation === 'destination-in') drawCalls.mainMask += 1;
      },
      createLinearGradient(_tailX, _tailY, headX, headY) {
        if (isMain) drawCalls.head = [headX, headY];
        return {
          addColorStop(offset, color) {
            if (isMain && offset === 0) drawCalls.pixelInk = color;
          },
        };
      },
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
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      getContext: () => ctx,
    };
  }

  const offscreenCanvases = [];
  const fakeDoc = Object.assign(new EventTarget(), {
    hidden,
    documentElement: {},
    createElement: () => {
      const offscreen = makeCanvas(fakeDoc);
      offscreenCanvases.push(offscreen);
      return offscreen;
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
    ResizeObserver: class {
      constructor(callback) { onResize = callback; }
      observe() {}
      disconnect() { onResize = undefined; }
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
  const react = {
    createElement,
    useId: () => ':r0:',
    useRef: (initial) => ({ current: initial }),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
  };
  const plugin = loaded.factory(() => react);
  const core = new SlotCore();
  declareUpstreamSeats(core);
  const facade = createSlotsFacade(core);
  plugin.apply({ slots: facade });

  const heroMark = seatRecord(facade, 'conversation.hero.brand.mark').component;
  const replayButton = () => findNodes(render(heroMark({}))[0], (node) => node.type === 'button')[0];
  const replayBeforeAttach = replayButton();
  const element = seatRecord(facade, 'conversation.hero.frame').component({ hero: true, children: null });
  const canvas = findNodes(element, (n) => n.props?.['data-heluo-cangchi-canvas'] === '1')[0];
  const canvasNode = makeCanvas(fakeDoc, true);
  canvas.props.ref(canvasNode);

  return {
    plugin,
    drawCalls,
    offscreenCanvases,
    replayBeforeAttach,
    replayButton,
    mode: () => canvasNode.getAttribute('data-heluo-cangchi-mode'),
    styleReads: () => computedStyleCalls,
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
    show(visible) {
      fakeDoc.hidden = !visible;
      fakeDoc.dispatchEvent(new Event('visibilitychange'));
    },
    resize(nextWidth, nextHeight) {
      canvasNode.clientWidth = nextWidth;
      canvasNode.clientHeight = nextHeight;
      onResize([{ target: canvasNode, contentRect: { width: nextWidth, height: nextHeight } }]);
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
      canvas.props.ref(null);
    },
  };
}

test('苍螭游动动力学与画布控制：蛇形发力、自动播放、点击切换代码模式、性能优化守卫及减动效抑制', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  const { plugin, drawCalls } = frame;

  // 游进曲线严格单调且具备明显的蓄力-发力波动
  let prevS = -1;
  let minThrust = 1;
  let maxThrust = 0;
  for (let p = 0; p <= 1; p += 0.02) {
    const { s, thrust } = plugin.__test__.swimProgression(p);
    assert.ok(s >= prevS, '苍螭游进曲线必须严格单调前行');
    prevS = s;
    minThrust = Math.min(minThrust, thrust);
    maxThrust = Math.max(maxThrust, thrust);
  }
  assert.ok(maxThrust - minThrust > 0.5, '苍螭应具备蓄力到发力前冲的速度变化');

  // 48 节脊柱随时间产生自身蛇形摆动，且传入复用缓冲时零分配且坐标等价
  const spA = plugin.__test__.buildDragonSpine(0.25, 450, 260, 320, 180, 540);
  const spB = plugin.__test__.buildDragonSpine(0.32, 450, 260, 320, 180, 540);
  const pool = Array.from({ length: 48 }, () => ({ x: 0, y: 0, u: 0, r: 0, tx: 1, ty: 0, nx: 0, ny: 1 }));
  const spPooled = plugin.__test__.buildDragonSpine(0.25, 450, 260, 320, 180, 540, pool);
  assert.equal(spA.spine.length, 48);
  assert.notEqual(spA.spine[24].x, spB.spine[24].x);
  assert.equal(spPooled.spine, pool, '复用缓冲模式应原地写入脊柱数组');
  assert.deepEqual({ ...spPooled.spine[24] }, { ...spA.spine[24] }, '复用缓冲与纯函数结果应完全一致');

  // 普通模式自动播放：绘制比特鳞甲与脊柱光脉，且不提前构建离屏代码纹理
  assert.equal(frame.mode(), 'pixels');
  assert.ok(drawCalls.fill > 0 && drawCalls.fillRect > 0 && drawCalls.stroke > 0, '普通模式应自动绘制游动苍螭与数字元素');
  assert.equal(drawCalls.measureText, 0, 'pixels 模式不应提前构建离屏代码纹理');
  const styleCallsAfterInit = frame.styleReads();
  for (let step = 0; step < 5; step++) {
    frame.step(30);
  }
  assert.equal(frame.styleReads(), styleCallsAfterInit, '动画逐帧渲染不得重复调用 getComputedStyle');

  assert.equal(drawCalls.orbit, undefined, '游动轨迹椭圆不应显示');
  assert.equal(drawCalls.pixelInk, '#b91c1c', '实体中国神龙应采用典型朱砂赤红色板');

  // 播放结束后点击重放：切换为 AI-Native 量化与 AI 符号矩阵模式，惰性构建且仅测量 32 条短语一次
  frame.step(6000);
  const drawImageBefore = drawCalls.drawImage;
  frame.replay();
  assert.equal(frame.mode(), 'code');
  frame.step(200);
  assert.ok(drawCalls.drawImage > drawImageBefore, '播放结束后点击应切换至代码矩阵模式并重放');
  assert.equal(drawCalls.measureText, 32, 'code 纹理惰性构建应缓存 32 条量化与 AI 符号短语宽度而非逐次测量');
  assert.equal(drawCalls.orbit, undefined, 'code 模式也不应显示游动轨迹');
  assert.ok(['¥', '$', '€', '₿', 'AI', 'LLM'].some((sym) => drawCalls.codeTexts.has(sym)), '数字化龙纹理应包含量化与 AI 符号');
  assert.ok([...drawCalls.texts].some((t) => /[¥$€₿‰∑∇αβΔλ∞⊗]|AI/u.test(t)), '数字化神龙尾流应呈现量化与 AI 符号');
  assert.ok(drawCalls.codeColors.has('#9333ea') && drawCalls.codeColors.has('#4f46e5'), '数字化神龙应采用 AI-Native 极光紫与电靛色板');

  // 减少动态效果模式下不再触发绘制
  frame.reduceMotion();
  const fillsBefore = drawCalls.fill;
  frame.replay();
  assert.equal(drawCalls.fill, fillsBefore, 'prefers-reduced-motion: reduce 时不应启动动画绘制');
});

test('首页首次可见且画布尺寸有效时自播一次，减动效模式保持静止', (t) => {
  const background = mountCangchiFrame({ hidden: true });
  const zeroSize = mountCangchiFrame({ width: 0, height: 0 });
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
    frame.step(6000);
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
    for (const [elapsed, phase] of [[500, '起势'], [4600, '收势']]) {
      const before = frame.drawCalls.emblem;
      frame.step(elapsed);
      assert.ok(frame.drawCalls.emblem > before, `${mode} 模式${phase}应绘制龙印`);
      assert.equal(frame.drawCalls.mainMask, 0, `${mode} 模式${phase}应保留主画布轮廓外的龙印`);
    }
    frame.step(600);
    if (mode === 'pixels') frame.replay();
  }
});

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

test('宿主切换深色主题标记后更新中国神龙与 AI-Native 数字化双色板和离屏纹理', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  assert.equal(frame.drawCalls.pixelInk, '#b91c1c');

  frame.setDarkTheme(true);
  frame.step(500);
  assert.equal(frame.drawCalls.pixelInk, '#dc2626');

  frame.replay();
  assert.equal(frame.mode(), 'code');
  assert.ok(frame.drawCalls.codeColors.has('#818cf8'));
  assert.ok(frame.drawCalls.codeColors.has('#c084fc'));
  const measures = frame.drawCalls.measureText;
  frame.drawCalls.codeColors.clear();

  frame.setDarkTheme(false);
  frame.step(500);
  assert.ok(frame.drawCalls.codeColors.has('#4f46e5'));
  assert.ok(frame.drawCalls.codeColors.has('#9333ea'));
  assert.ok(!frame.drawCalls.codeColors.has('#818cf8'));
  assert.equal(frame.drawCalls.measureText, measures + 32, '主题切换时只重新构建一次代码纹理');
});

test('播放中的画布折叠为零尺寸时暂停，恢复后从同一位置继续', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  frame.step(1600);
  const headBeforeCollapse = frame.drawCalls.head;
  const clearsBeforeCollapse = frame.drawCalls.clear;

  frame.resize(0, 720);
  frame.setDarkTheme(true);
  frame.step(200);
  frame.show(false);
  frame.show(true);
  frame.step(6000);
  assert.equal(frame.drawCalls.clear, clearsBeforeCollapse, '折叠期间不绘制画布');

  frame.resize(1200, 720);
  frame.step(30);
  assert.deepEqual(frame.drawCalls.head, headBeforeCollapse, '折叠期间暂停播放进度');
  assert.equal(frame.mode(), 'pixels');
  frame.step(40);
  assert.notDeepEqual(frame.drawCalls.head, headBeforeCollapse, '尺寸恢复后继续播放');
});

test('切屏隐藏页签时无缝暂停并原位续播，卸载时释放离屏显存', (t) => {
  const frame = mountCangchiFrame();
  t.after(frame.dispose);
  frame.step(1400);
  const headBeforeHide = frame.drawCalls.head;
  const clearsBeforeHide = frame.drawCalls.clear;

  frame.show(false);
  frame.step(4000);
  assert.equal(frame.drawCalls.clear, clearsBeforeHide, '页签隐藏期间应停止绘制');

  frame.show(true);
  assert.deepEqual(frame.drawCalls.head, headBeforeHide, '回到前台时应从暂停时的精确位置续播而不跳帧');
  frame.step(40);
  assert.notDeepEqual(frame.drawCalls.head, headBeforeHide, '续播后继续平滑游进');

  // 切换至 code 模式构建离屏画布，再卸载验证显存释放
  frame.replay();
  assert.equal(frame.mode(), 'code');
  assert.ok(frame.offscreenCanvases.length >= 2 && frame.offscreenCanvases.every((c) => c.width > 0 && c.height > 0));
  frame.dispose();
  assert.ok(frame.offscreenCanvases.every((c) => c.width === 0 && c.height === 0), '卸载后应清空离屏画布尺寸以释放显存');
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
