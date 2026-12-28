/**
 * 新会话变更选择器的客户端半（r19）：模板填空、插入语义、清单读取与首屏结构。
 *
 * 这里只钉**离线可判定**的契约：
 *   - 模板与产品口径逐字一致，变更号里的 `$&`/`$1` 不会被当成替换模式；
 *   - 选中即用模板**整体替换**草稿（`setDraft`），连续切换不叠加；缺整段写入面才退回位点插入；
 *   - 读清单的失败一律收敛成原因词，不把服务端中文消息或异常文本搬上屏；
 *   - 首屏收起，按钮可点开（真实宿主槽位渲染与实机外观见设计 §10 的手工项）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadClient } from './support/readiness-harness.mjs';

const CLIENT_SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const { module: CLIENT } = loadClient({ react: renderReact() });

/** 默认模板：来自客户端常量（与宿主 `DEFAULT_PROMPT_TEMPLATE` 由 prompt-template 用例静态比对）。 */
const TEMPLATE = CLIENT.DEFAULT_PROMPT_TEMPLATE;

/** 渲染夹具：记录 element 树，hook 一律给初值（本文件不驱动状态迁移）。 */
function renderReact() {
  return {
    Fragment: 'Fragment',
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
  };
}

/* ------------------------------------------------------------------ *
 * 1. 模板                                                             *
 * ------------------------------------------------------------------ */

test('模板填空：与产品口径逐字一致，只替换变更号', () => {
  const fill = (code) => TEMPLATE.split('{code}').join(code);
  const prompt = CLIENT.buildChangePrompt('ARD384859');
  assert.equal(prompt, fill('ARD384859'));
  assert.equal(CLIENT.buildChangePrompt('  MST302881  '), fill('MST302881'), '编号两端空白剪掉');
  assert.equal(CLIENT.buildChangePrompt(null), fill(''), '空编号只留空白位置，不抛');
  assert.equal(CLIENT.buildChangePrompt('X', '自定义 {code} 模板'), '自定义 X 模板', '传入模板优先于默认值');
});

test('模板填空：变更号里的替换模式字符原样保留', () => {
  const fill = (code) => TEMPLATE.split('{code}').join(code);
  assert.equal(CLIENT.buildChangePrompt('A$&B'), fill('A$&B'));
  assert.equal(CLIENT.buildChangePrompt('$1$2'), fill('$1$2'));
});

/* ------------------------------------------------------------------ *
 * 2. 插入语义                                                         *
 * ------------------------------------------------------------------ */

test('整体替换：走 setDraft 覆盖整段草稿，不在光标处追加', () => {
  const calls = [];
  let text = '用户已经写了一半的内容';
  const actions = {
    setDraft: (next) => {
      calls.push(['setDraft', next]);
      text = next;
    },
    persistDraft: () => calls.push('persist'),
    captureInsertion: () => calls.push('capture'),
    insertText: () => calls.push('insert'),
  };
  assert.deepEqual(CLIENT.insertPrompt(actions, '模板A'), { ok: true });
  assert.equal(text, '模板A', '整段替换：旧草稿不留在编辑器里');
  assert.deepEqual(calls, [['setDraft', '模板A'], 'persist'], '只用整段写入面，不追加');
});

test('整体替换：连续切换多次只保留最后一次模板，不叠加', () => {
  let text = '';
  const actions = { setDraft: (next) => { text = next; } };
  CLIENT.insertPrompt(actions, '模板A');
  CLIENT.insertPrompt(actions, '模板B');
  CLIENT.insertPrompt(actions, '模板C');
  assert.equal(text, '模板C');
  assert.equal((text.match(/模板/g) ?? []).length, 1, '编辑器里不允许出现两份模板');
});

test('整体替换：host 抛错 → locked；没有整段写入面时退回位点插入', () => {
  const throwing = { setDraft: () => { throw new Error('editor locked'); } };
  assert.deepEqual(CLIENT.insertPrompt(throwing, 'X'), { ok: false, reason: 'locked' });

  let attempt = 0;
  const spans = [];
  const fallback = {
    captureInsertion: () => {
      attempt += 1;
      const span = { start: attempt, end: attempt, draftRev: attempt };
      spans.push(span);
      return span;
    },
    insertText: (_text, span) => span.draftRev === 2,
  };
  assert.deepEqual(CLIENT.insertPrompt(fallback, 'X'), { ok: true });
  assert.equal(attempt, 2);
  assert.notDeepEqual(spans[0], spans[1], '退回路径也只在位点写，不复用过期 span');
});

test('插入：缺能力 → no-composer；位点路径两次都被拒或抛错 → locked', () => {
  assert.deepEqual(CLIENT.insertPrompt(undefined, 'X'), { ok: false, reason: 'no-composer' });
  assert.deepEqual(CLIENT.insertPrompt({}, 'X'), { ok: false, reason: 'no-composer' });
  assert.deepEqual(CLIENT.insertPrompt({ captureInsertion: () => null }, 'X'), { ok: false, reason: 'no-composer' });
  const rejected = {
    captureInsertion: () => ({ start: 0, end: 0, draftRev: 1 }),
    insertText: () => false,
  };
  assert.deepEqual(CLIENT.insertPrompt(rejected, 'X'), { ok: false, reason: 'locked' });
  const throwing = {
    captureInsertion: () => ({ start: 0, end: 0, draftRev: 1 }),
    insertText: () => { throw new Error('editor locked'); },
  };
  assert.deepEqual(CLIENT.insertPrompt(throwing, 'X'), { ok: false, reason: 'locked' });
});

/* ------------------------------------------------------------------ *
 * 3. 读清单                                                           *
 * ------------------------------------------------------------------ */

const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('读清单：同源只读请求，投影成 {id, summary}', async () => {
  const seen = [];
  const result = await CLIENT.fetchChangeList({
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return jsonResponse(200, {
        ok: true,
        items: [
          { id: 'ARD384859', summary: '企业级sdd工具开发' },
          { id: 'A2', summary: '   ' },
          { id: '', summary: '缺编号' },
        ],
        count: 1,
        total: 3,
        truncated: false,
      });
    },
  });
  assert.deepEqual(result.items, [{ id: 'ARD384859', summary: '企业级sdd工具开发' }]);
  assert.equal(result.ok, true);
  assert.equal(result.truncated, false);
  assert.equal(seen[0].url, '/api/forge-devops/changes');
  assert.equal(seen[0].init.method, 'GET');
  assert.equal(seen[0].init.credentials, 'same-origin');
  assert.equal(seen[0].init.cache, 'no-store');
});

test('读清单：失败收敛成原因词，不外溢服务端消息或异常文本', async () => {
  const unavailable = await CLIENT.fetchChangeList({
    fetchImpl: async () => jsonResponse(503, { ok: false, code: 'PICKER_UNAVAILABLE', message: '/opt/homebrew/bin/dop' }),
  });
  assert.deepEqual(unavailable, { ok: false, code: 'unavailable' });

  const signedOut = await CLIENT.fetchChangeList({
    fetchImpl: async () => jsonResponse(403, { ok: false, code: 'READ_FAILED', detail: { reason: 'IAM_SESSION_REQUIRED' }, message: 'untrusted' }),
  });
  assert.deepEqual(signedOut, { ok: false, code: 'iam-session-required' });
  const denied = await CLIENT.fetchChangeList({
    fetchImpl: async () => jsonResponse(403, { ok: false, code: 'READ_FAILED', detail: { reason: 'POLICY_DENIED' } }),
  });
  assert.deepEqual(denied, { ok: false, code: 'failed', status: 403 });

  const failed = await CLIENT.fetchChangeList({ fetchImpl: async () => jsonResponse(500, { ok: false }) });
  assert.deepEqual(failed, { ok: false, code: 'failed', status: 500 });

  const malformed = await CLIENT.fetchChangeList({ fetchImpl: async () => jsonResponse(200, { items: [] }) });
  assert.deepEqual(malformed, { ok: false, code: 'malformed' });

  const unreachable = await CLIENT.fetchChangeList({
    fetchImpl: async () => {
      throw new Error('ENOTFOUND corp.example');
    },
  });
  assert.deepEqual(unreachable, { ok: false, code: 'unreachable' });
});

/* ------------------------------------------------------------------ *
 * 4. 首屏结构                                                         *
 * ------------------------------------------------------------------ */

test('首屏：收起态只渲染一个触发按钮，不提前拉清单', () => {
  const tree = CLIENT.ChangePicker({ t: (key) => key, inputActions: undefined });
  assert.equal(tree.type, 'div');
  assert.equal(tree.props.className, 'fdv-picker');
  const [trigger, panel] = tree.children;
  assert.equal(trigger.props['aria-haspopup'], 'listbox');
  assert.equal(trigger.props['aria-expanded'], false);
  assert.equal(panel, null, '未展开时不渲染面板（也不发请求）');
  assert.ok(trigger.children.length >= 1, '按钮必须有可见文案');
  assert.equal(trigger.children[0].props.className, 'fdv-picker-label', '文案节点挂加粗样式（与宿主选择器同级字重）');
});

/* ------------------------------------------------------------------ *
 * 5. 横向贴靠与箭头                                                  *
 * ------------------------------------------------------------------ */

test('横向贴靠：位移 = 容器左缘 − 模式按钮右缘 − 工具栏行 gap', () => {
  assert.equal(CLIENT.pickerRowShift(500, 120), 378, '默认 gap 2px，贴到模式按钮右侧');
  assert.equal(CLIENT.pickerRowShift(500, 120, 8), 372, 'gap 可替换');
  assert.equal(CLIENT.pickerRowShift(120, 118), 0, '容器本来就贴边时不位移');
  assert.equal(CLIENT.pickerRowShift(100, 300), 0, '容器在按钮左侧（窄屏换行）时退回 0');
  assert.equal(CLIENT.pickerRowShift(Number.NaN, 120), 0, '几何值缺失时退回 0');
  assert.equal(CLIENT.pickerRowShift(500, undefined), 0, '右缘缺失时退回 0');
});

test('箭头：与宿主选择器同一条 chevron 路径，且不再渲染文字箭头', () => {
  assert.equal(
    CLIENT.PICKER_CHEVRON_PATH,
    'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6',
    '路径必须与宿主工作区/模式选择器的 chevron 逐字一致',
  );
  const tree = CLIENT.ChangePicker({ t: (key) => key, inputActions: undefined });
  const [trigger] = tree.children;
  const svg = trigger.children.find((child) => child !== null && child !== undefined && child.type === 'svg');
  assert.ok(svg, '触发按钮里必须是矢量箭头');
  assert.equal(svg.props.viewBox, '0 0 16 16');
  assert.equal(svg.props.width, 14);
  assert.equal(svg.props.fill, 'none');
  assert.equal(svg.props['aria-hidden'], 'true');
  const path = svg.children[0];
  assert.equal(path.type, 'path');
  assert.equal(path.props.d, CLIENT.PICKER_CHEVRON_PATH);
  assert.equal(path.props.stroke, 'currentColor');
  assert.equal(
    JSON.stringify(tree).includes('▾'),
    false,
    '不再用文字符号当箭头（与会话栏两个官方选择器的字形不一致）',
  );
});

test('横向锚点：跳过宿主 display:contents 槽位壳，取模式选择器右缘', () => {
  const boxed = (left, right, top = 0) => ({ getBoundingClientRect: () => ({ left, right, top, width: right - left, height: 16 }) });
  const shell = (children = [], siblings = []) => ({
    getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, width: 0, height: 0 }),
    firstElementChild: children[0] ?? null,
    nextElementSibling: null,
    children,
  });

  // elementBox：零盒返回 null，有盒返回矩形。
  assert.equal(CLIENT.elementBox({ getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, width: 0, height: 0 }) }), null);
  assert.equal(CLIENT.elementBox({ getBoundingClientRect: () => ({ left: 5, right: 9, top: 0, width: 4, height: 2 }) }).right, 9);
  assert.equal(CLIENT.elementBox(null), null);

  // hostEdgeRight：紧邻的兄弟是 display:contents 壳时下钻到它的子元素（官方模式选择器就是这样挂上来的）。
  const seat = boxed(593, 699);
  const presetShell = { getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, width: 0, height: 0 }), firstElementChild: seat };
  const holder = { previousElementSibling: presetShell };
  assert.equal(CLIENT.hostEdgeRight(holder), 699);

  // 壳里还没挂上子元素时退回到更前面的兄弟（工作区选择器），不返回 null。
  const presetsEmpty = { getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, width: 0, height: 0 }), firstElementChild: null };
  const chip = boxed(464, 589);
  const holder2 = { previousElementSibling: presetsEmpty };
  presetsEmpty.previousElementSibling = chip;
  assert.equal(CLIENT.hostEdgeRight(holder2), 589);

  // anchorHolder：从组件往上，跳过所有零盒壳，停在第一个有盒的祖先。
  const heroOptions = boxed(1144, 1203);
  const slotShell = { getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, width: 0, height: 0 }), parentElement: heroOptions };
  const picker = { parentElement: slotShell };
  assert.equal(CLIENT.anchorHolder(picker), heroOptions);
  assert.equal(CLIENT.anchorHolder(null), null);
  assert.ok(shell !== undefined, '夹具只为说明结构');
});

/* ------------------------------------------------------------------ *
 * 6. 本地关键词筛选与视口定位纯函数（#756）                             *
 * ------------------------------------------------------------------ */

test('本地筛选：按变更号与概要大小写不敏感匹配，空关键词原样返回', () => {
  const sample = [
    { id: 'ARD384859', summary: '企业级 SDD 工具开发' },
    { id: 'MST302881', summary: '修复 OAuth 登录回调异常' },
    { id: 'CHG009120', summary: '优化变更选择器键盘导航' },
  ];
  assert.equal(CLIENT.PICKER_FILTER_THRESHOLD, 6);
  assert.equal(CLIENT.filterChangeItems(sample, ''), sample, '空查询保留原引用');
  assert.equal(CLIENT.filterChangeItems(sample, '   '), sample, '纯空白查询保留原引用');
  assert.deepEqual(CLIENT.filterChangeItems(sample, 'mst302'), [sample[1]], '按变更号大小写不敏感匹配');
  assert.deepEqual(CLIENT.filterChangeItems(sample, '  sdd  '), [sample[0]], '按概要大小写不敏感匹配');
  assert.deepEqual(CLIENT.filterChangeItems(sample, '键盘导航'), [sample[2]], '中文概要子串匹配');
  assert.deepEqual(CLIENT.filterChangeItems(sample, '不存在的关键词'), [], '无匹配返回空数组');
  assert.deepEqual(CLIENT.filterChangeItems([], 'abc'), []);
  assert.deepEqual(CLIENT.filterChangeItems(null, 'abc'), []);
});

test('视口防裁切定位：高位向下展开、低位向上翻转、左右钳制与窄窗收缩', () => {
  assert.equal(CLIENT.computePickerPanelPosition(null, { width: 1280, height: 800 }), null);
  assert.equal(CLIENT.computePickerPanelPosition({ top: 100, bottom: 126, left: 400, right: 480 }, null), null);

  // 高位锚点：下方空间充裕，向下展开且右缘对齐触发器
  const high = CLIENT.computePickerPanelPosition(
    { top: 100, bottom: 126, left: 600, right: 680 },
    { width: 1280, height: 800 },
  );
  assert.equal(high.placement, 'bottom');
  assert.equal(high.style.position, 'fixed');
  assert.equal(high.style.top, '134px');
  assert.equal(high.style.bottom, 'auto');
  assert.equal(high.style.right, 'auto');
  assert.equal(high.style.left, '360px');
  assert.equal(high.style.width, '320px');
  assert.equal(high.style.maxHeight, '320px');
  assert.equal(high.style.zIndex, 9999);

  // 低位锚点：下方空间不足且上方更充足，自动向上翻转
  const low = CLIENT.computePickerPanelPosition(
    { top: 720, bottom: 746, left: 600, right: 680 },
    { width: 1280, height: 800 },
  );
  assert.equal(low.placement, 'top');
  assert.equal(low.style.top, 'auto');
  assert.equal(low.style.bottom, '88px');
  assert.equal(low.style.left, '360px');

  // 左侧边界：触发器偏左时向右钳制，不超出左边界
  const leftEdge = CLIENT.computePickerPanelPosition(
    { top: 100, bottom: 126, left: 20, right: 100 },
    { width: 1280, height: 800 },
  );
  assert.equal(leftEdge.style.left, '8px');

  // 右侧边界：触发器紧贴右缘时向左钳制，保留 8px 右边距
  const rightEdge = CLIENT.computePickerPanelPosition(
    { top: 100, bottom: 126, left: 1220, right: 1278 },
    { width: 1280, height: 800 },
  );
  assert.equal(rightEdge.style.left, '952px');

  // 窄视口：面板宽度自动收缩至 vw - 16，防止左右溢出
  const narrow = CLIENT.computePickerPanelPosition(
    { top: 100, bottom: 126, left: 10, right: 90 },
    { width: 300, height: 600 },
  );
  assert.equal(narrow.style.width, '284px');
  assert.equal(narrow.style.left, '8px');
});

/* ------------------------------------------------------------------ *
 * 7. ChangePicker 交互与 Portal DOM 回归（#756）                        *
 * ------------------------------------------------------------------ */

function findNodes(root, predicate, out = []) {
  if (!root || typeof root !== 'object') return out;
  if (Array.isArray(root)) {
    for (const item of root) findNodes(item, predicate, out);
    return out;
  }
  if (predicate(root)) out.push(root);
  if (Array.isArray(root.children)) {
    for (const child of root.children) findNodes(child, predicate, out);
  }
  return out;
}

function makeItems(count) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `CHG${String(idx + 1).padStart(4, '0')}`,
    summary: `变更概要 ${idx + 1}${idx === 6 ? ' 特殊关键字Alpha' : ''}`,
  }));
}

/**
 * 驱动 ChangePicker 的最小 React + DOM + Portal 测试夹具：
 * 支持 useState/useRef/useEffect（含 deps 变化重跑与卸载清理）、ref 挂载、
 * focus/scrollIntoView/contains/getBoundingClientRect、window/document 监听与 Portal 捕获。
 */
async function mountPicker({
  items = [],
  response = null,
  inputActions = undefined,
  triggerRect = { top: 120, bottom: 146, left: 600, right: 680, width: 80, height: 26 },
  viewport = { width: 1280, height: 800 },
  usePortal = true,
} = {}) {
  const states = [];
  const refs = [];
  const effectSlots = [];
  let stateCursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  let dirty = false;
  let activeRect = { ...triggerRect };

  const docListeners = new Map();
  const winListeners = new Map();
  const addListener = (map, type, fn, capture = false) => {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push({ fn, capture: Boolean(capture) });
  };
  const removeListener = (map, type, fn, capture = false) => {
    const list = map.get(type);
    if (!list) return;
    const idx = list.findIndex((item) => item.fn === fn && item.capture === Boolean(capture));
    if (idx >= 0) list.splice(idx, 1);
  };

  const focusLog = [];
  const scrollLog = [];
  const domByKey = new Map();
  let activeElement = null;
  let wrapEl = null;
  let panelEl = null;
  let triggerEl = null;
  let searchEl = null;
  let refreshEl = null;
  const portalCalls = [];

  const getOrCreateDomElement = (vnode, parent = null) => {
    const cls = String(vnode.props?.className ?? '');
    const id = vnode.props?.id ?? '';
    const label = cls.split(/\s+/u)[0] || String(vnode.type);
    const key = id ? `#${id}` : (label.startsWith('fdv-picker') ? `.${label}` : null);
    let el = key ? domByKey.get(key) : null;
    if (!el) {
      el = {
        tag: vnode.type,
        className: cls,
        id,
        parent,
        focus() {
          activeElement = el;
          focusLog.push(el.id || label);
        },
        scrollIntoView(opts) {
          scrollLog.push({ id: el.id || label, opts });
        },
        contains(target) {
          let cur = target;
          while (cur) {
            if (cur === el) return true;
            cur = cur.parent;
          }
          return false;
        },
        getBoundingClientRect() {
          return { ...activeRect };
        },
      };
      if (key) domByKey.set(key, el);
    } else {
      el.className = cls;
      el.parent = parent;
    }
    return el;
  };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevReactDOM = globalThis.ReactDOM;

  const fakeBody = { tag: 'body' };
  const fakeWindow = {
    __ModuleLoader__: {
      load(value) {
        definition = value;
      },
    },
    innerWidth: viewport.width,
    innerHeight: viewport.height,
    addEventListener: (type, fn, capture) => addListener(winListeners, type, fn, capture),
    removeEventListener: (type, fn, capture) => removeListener(winListeners, type, fn, capture),
  };
  let definition = null;
  globalThis.window = fakeWindow;
  globalThis.document = {
    body: fakeBody,
    head: { appendChild: () => {} },
    querySelector: () => null,
    createElement: (tag) => ({ tag, dataset: {}, textContent: '', remove: () => {} }),
    addEventListener: (type, fn, capture) => addListener(docListeners, type, fn, capture),
    removeEventListener: (type, fn, capture) => removeListener(docListeners, type, fn, capture),
  };
  globalThis.ReactDOM = usePortal
    ? {
        createPortal(node, target) {
          portalCalls.push({ node, target });
          return { type: '__PORTAL__', props: { target }, children: [node] };
        },
      }
    : undefined;
  globalThis.fetch = async (url) => {
    if (String(url) === '/api/forge-devops/prompt') {
      return jsonResponse(200, { ok: true, template: TEMPLATE, source: 'default' });
    }
    if (response) return response;
    return jsonResponse(200, { ok: true, items, count: items.length, total: items.length, truncated: false });
  };

  const React = {
    Fragment: 'Fragment',
    createElement: (type, props, ...children) => ({
      type,
      props: props ?? {},
      children: children.flat(),
    }),
    useState(initial) {
      const idx = stateCursor++;
      if (!(idx in states)) states[idx] = typeof initial === 'function' ? initial() : initial;
      const setState = (next) => {
        const value = typeof next === 'function' ? next(states[idx]) : next;
        if (!Object.is(value, states[idx])) {
          states[idx] = value;
          dirty = true;
        }
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refCursor++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useEffect(fn, deps) {
      const idx = effectCursor++;
      const prev = effectSlots[idx];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        effectSlots[idx] = { fn, deps, cleanup: prev?.cleanup ?? null, pending: true };
      }
    },
  };

  const { dictionaries } = loadClient({ react: React });
  new Function('window', 'require', CLIENT_SOURCE)(fakeWindow, (name) => {
    assert.equal(name, 'react');
    return React;
  });
  const mod = definition.factory((name) => {
    assert.equal(name, 'react');
    return React;
  });
  const t = (key, params) => String(dictionaries.devops?.zh?.[key] ?? `MISSING:${key}`).replace(
    /\{(\w+)\}/gu,
    (match, name) => (params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match),
  );
  let tree = null;

  const attachRefs = (node, parent = null) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) attachRefs(child, parent);
      return;
    }
    const isPortal = node.type === '__PORTAL__';
    // Portal 节点脱离 wrap DOM 树，直接挂在 fakeBody 下，精确模拟 document.body Portal 树关系
    const elParent = isPortal ? fakeBody : parent;
    const el = isPortal ? fakeBody : getOrCreateDomElement(node, elParent);
    if (!isPortal) {
      const cls = String(node.props?.className ?? '');
      if (cls.includes('fdv-picker-panel')) panelEl = el;
      else if (cls === 'fdv-picker') wrapEl = el;
      else if (cls.includes('fdv-picker-trigger')) triggerEl = el;
      else if (cls.includes('fdv-picker-search')) searchEl = el;
      else if (cls.includes('fdv-picker-refresh')) refreshEl = el;
      const ref = node.props?.ref;
      if (typeof ref === 'function') ref(el);
      else if (ref && typeof ref === 'object') ref.current = el;
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) attachRefs(child, el);
    }
  };

  const renderOnce = () => {
    stateCursor = 0;
    refCursor = 0;
    effectCursor = 0;
    dirty = false;
    panelEl = null;
    searchEl = null;
    refreshEl = null;
    tree = mod.ChangePicker({ t, inputActions });
    attachRefs(tree, null);
    for (const slot of effectSlots) {
      if (slot && slot.pending) {
        slot.pending = false;
        if (typeof slot.cleanup === 'function') slot.cleanup();
        const res = slot.fn();
        slot.cleanup = typeof res === 'function' ? res : null;
      }
    }
  };

  const settle = async () => {
    for (let pass = 0; pass < 12; pass += 1) {
      renderOnce();
      await new Promise((resolve) => setImmediate(resolve));
      if (!dirty) break;
    }
    renderOnce();
    return tree;
  };

  await settle();

  return {
    t,
    tree: () => tree,
    settle,
    focusLog,
    scrollLog,
    portalCalls,
    activeElement: () => activeElement,
    elements: () => ({ wrapEl, panelEl, triggerEl, searchEl, refreshEl }),
    setTriggerRect(next) {
      activeRect = { ...activeRect, ...next };
    },
    setViewport(next) {
      globalThis.window.innerWidth = next.width;
      globalThis.window.innerHeight = next.height;
    },
    dispatchDoc(type, event) {
      for (const entry of [...(docListeners.get(type) ?? [])]) entry.fn(event);
    },
    dispatchWin(type, event) {
      for (const entry of [...(winListeners.get(type) ?? [])]) entry.fn(event);
    },
    unmount() {
      for (const slot of effectSlots) {
        if (slot && typeof slot.cleanup === 'function') slot.cleanup();
      }
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      globalThis.ReactDOM = prevReactDOM;
    },
  };
}

test('<= 6 条不展示筛选框，仍支持 ArrowUp、Home、End、Enter 导航与 Escape 焦点归还', async () => {
  let drafted = '';
  const mounted = await mountPicker({
    items: makeItems(6),
    inputActions: { setDraft: (text) => { drafted = text; } },
  });
  try {
    const trigger = findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-trigger')[0];
    trigger.props.onClick();
    await mounted.settle();

    // <= 6 条不展示筛选框，聚焦面板容器以支持直接键盘导航
    const searches = findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-search');
    assert.equal(searches.length, 0, '条目数 <= 6 时不展示搜索框');
    assert.equal(mounted.activeElement(), mounted.elements().panelEl, '<= 6 条打开后自动聚焦面板容器');

    const getPanel = () => findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-panel')[0];
    const getOptions = () => findNodes(mounted.tree(), (n) => n.props?.role === 'option');
    assert.equal(getOptions().length, 6);
    assert.equal(getOptions()[0].props['aria-selected'], true);
    assert.equal(getPanel().props['aria-activedescendant'], 'fdv-picker-opt-0');

    // ArrowDown -> index 1，触发 scrollIntoView({ block: 'nearest' })
    getPanel().props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
    await mounted.settle();
    assert.equal(getOptions()[1].props['aria-selected'], true);
    assert.match(getOptions()[1].props.className, /fdv-picker-item-active/);
    assert.ok(mounted.scrollLog.some((entry) => entry.id === 'fdv-picker-opt-1' && entry.opts?.block === 'nearest'));

    // End -> 末条 (index 5)，再 ArrowDown 循环回首条 (index 0)
    getPanel().props.onKeyDown({ key: 'End', preventDefault() {} });
    await mounted.settle();
    assert.equal(getOptions()[5].props['aria-selected'], true);
    getPanel().props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
    await mounted.settle();
    assert.equal(getOptions()[0].props['aria-selected'], true);

    // ArrowUp 从首条循环到末条 (index 5)，Home 回到首条 (index 0)
    getPanel().props.onKeyDown({ key: 'ArrowUp', preventDefault() {} });
    await mounted.settle();
    assert.equal(getOptions()[5].props['aria-selected'], true);
    getPanel().props.onKeyDown({ key: 'Home', preventDefault() {} });
    await mounted.settle();
    assert.equal(getOptions()[0].props['aria-selected'], true);

    // IME 组合输入期间按 Enter 不误触发选择
    getPanel().props.onKeyDown({ key: 'Enter', isComposing: true, preventDefault() {} });
    await mounted.settle();
    assert.equal(drafted, '', 'IME 合成态 Enter 不触发写入');
    assert.ok(getPanel(), 'IME 合成态面板保持打开');

    // 焦点在刷新按钮时按 Enter 不劫持为选中变更
    getPanel().props.onKeyDown({ key: 'Enter', target: mounted.elements().refreshEl, preventDefault() {} });
    await mounted.settle();
    assert.equal(drafted, '', '刷新按钮上的 Enter 不误选变更');

    // Escape 关闭浮层并将焦点归还触发按钮
    getPanel().props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    await mounted.settle();
    assert.equal(getPanel(), undefined, 'Escape 关闭面板');
    assert.equal(mounted.activeElement(), mounted.elements().triggerEl, 'Escape 关闭后焦点归还触发器');

    // 重新打开后用 ArrowDown + Enter 选中第 2 条
    findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-trigger')[0].props.onClick();
    await mounted.settle();
    getPanel().props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
    await mounted.settle();
    getPanel().props.onKeyDown({ key: 'Enter', preventDefault() {} });
    await mounted.settle();
    assert.equal(drafted, CLIENT.buildChangePrompt('CHG0002'));
    assert.equal(getPanel(), undefined, 'Enter 选中后自动关闭');
  } finally {
    mounted.unmount();
  }
});

test('> 6 条自适应展示筛选框并聚焦，支持关键词筛选、无匹配空态与键盘选中', async () => {
  let drafted = '';
  const mounted = await mountPicker({
    items: makeItems(8),
    inputActions: { setDraft: (text) => { drafted = text; } },
  });
  try {
    findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-trigger')[0].props.onClick();
    await mounted.settle();

    const getSearch = () => findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-search')[0];
    const getPanel = () => findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-panel')[0];
    const getOptions = () => findNodes(mounted.tree(), (n) => n.props?.role === 'option');

    const search = getSearch();
    assert.ok(search, '条目数 > 6 时展示搜索框');
    assert.equal(search.props.role, 'combobox');
    assert.equal(search.props['aria-controls'], 'fdv-picker-listbox');
    assert.equal(search.props['aria-activedescendant'], 'fdv-picker-opt-0');
    assert.equal(mounted.activeElement(), mounted.elements().searchEl, '> 6 条打开后自动聚焦搜索框');

    // 输入无匹配关键词 -> 明确空态提示
    search.props.onChange({ target: { value: 'ZZZ_NO_HIT' } });
    await mounted.settle();
    assert.equal(getOptions().length, 0);
    const emptyFiltered = findNodes(mounted.tree(), (n) => n.props?.['data-testid'] === 'fdv-picker-empty-filtered');
    assert.equal(emptyFiltered.length, 1, '无匹配时展示明确空态提示');
    assert.equal(emptyFiltered[0].children[0], mounted.t('picker.emptyFiltered'));

    // 输入大小写不敏感关键词命中第 7 条，同时保留搜索框内 Home/End 光标行为
    getSearch().props.onChange({ target: { value: 'alpha' } });
    await mounted.settle();
    assert.equal(getOptions().length, 1);
    assert.equal(getOptions()[0].props.key, 'CHG0007');
    let prevented = false;
    getPanel().props.onKeyDown({
      key: 'Home',
      target: mounted.elements().searchEl,
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, false, '搜索框有输入词时 Home 不抢占文本光标移动');

    // Enter 直接选中筛选出的唯一条目
    getPanel().props.onKeyDown({ key: 'Enter', target: mounted.elements().searchEl, preventDefault() {} });
    await mounted.settle();
    assert.equal(drafted, CLIENT.buildChangePrompt('CHG0007'));
  } finally {
    mounted.unmount();
  }
});

test('空列表与错误态不抢占焦点，Escape 仍关闭并归还触发器焦点', async () => {
  const mounted = await mountPicker({ items: [] });
  try {
    findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-trigger')[0].props.onClick();
    await mounted.settle();

    assert.equal(mounted.focusLog.length, 0, '结果为空时不抢占异常态焦点');
    mounted.dispatchDoc('keydown', { key: 'Escape', preventDefault() {} });
    await mounted.settle();
    assert.equal(findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-panel').length, 0);
    assert.equal(mounted.activeElement(), mounted.elements().triggerEl, '文档级 Escape 同样归还触发器焦点');
  } finally {
    mounted.unmount();
  }
});

test('Portal 渲染、低位翻转/resize 重算与外部点击关闭（排除 wrap 与 panel 双 ref）', async () => {
  const mounted = await mountPicker({
    items: makeItems(4),
    triggerRect: { top: 720, bottom: 746, left: 40, right: 120, width: 80, height: 26 },
    viewport: { width: 1280, height: 800 },
    usePortal: true,
  });
  try {
    findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-trigger')[0].props.onClick();
    await mounted.settle();

    assert.ok(mounted.portalCalls.length >= 1, '可用时经 ReactDOM.createPortal 挂载到 document.body');
    const getPanel = () => findNodes(mounted.tree(), (n) => n.props?.className === 'fdv-picker-panel')[0];
    assert.equal(getPanel().props['data-placement'], 'top', '低位锚点自动向上翻转');
    assert.equal(getPanel().props.style.left, '8px', '偏左锚点横向钳制防左溢出');

    // 点击 Portal 面板内部（不在 wrap 子树内）不得误关闭
    const insidePanelChild = { parent: mounted.elements().panelEl };
    assert.equal(mounted.elements().wrapEl.contains(insidePanelChild), false, 'Portal 面板不在 wrap DOM 子树内');
    assert.equal(mounted.elements().panelEl.contains(insidePanelChild), true);
    mounted.dispatchDoc('pointerdown', { target: insidePanelChild });
    await mounted.settle();
    assert.ok(getPanel(), '点击 Portal 面板内部不关闭');

    // resize/scroll 后触发器移至高位 -> 面板翻回下方展开
    mounted.setTriggerRect({ top: 100, bottom: 126, left: 600, right: 680 });
    mounted.dispatchWin('resize', {});
    await mounted.settle();
    assert.equal(getPanel().props['data-placement'], 'bottom', 'resize 后重算并切回下方展开');

    // 点击外部空白处关闭，且不抢占焦点回触发器
    const focusBefore = mounted.focusLog.length;
    mounted.dispatchDoc('pointerdown', { target: { parent: null } });
    await mounted.settle();
    assert.equal(getPanel(), undefined, '点击外部关闭 Portal 浮层');
    assert.equal(mounted.focusLog.length, focusBefore, '外部点击关闭不把焦点拉回触发器');
  } finally {
    mounted.unmount();
  }
});
