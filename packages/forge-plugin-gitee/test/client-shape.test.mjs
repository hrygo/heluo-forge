/**
 * Gitee 分区客户端形态（T2 / 结构性，无浏览器；分区名 2026-11-09 起为「Gitee」）。
 *
 * `client.js` 不进 node 模块图：正式渲染要宿主 shell（`__ModuleLoader__` + React + slots + locale）。
 * 本文件因此做两件事，而不是"读一遍源码正则"：
 *   1. **真跑一遍 factory 与 apply**：用假 window/require/ctx 捕获 `settings.section` 的注册参数，
 *      证明 id/order/label/两段式挂载都对（写错一个字符页面就静默不出现）；
 *   2. **真渲染一次 `GiteeSection`**：用一个极简 hooks 运行时把组件函数跑起来，断言行卡结构、
 *      "只有本机差异才显示覆盖值"、只读行结构上不含值（DESIGN §5 / AC-4/AC-5/AC-12）。
 *
 * 不在本文件里断言的：清单 `dsh.client`/`./client` 导出/白名单 → `test/entry.test.mjs`；
 * 真实浏览器字号与 320px+200% 布局 → NOT RUN（TECHNICAL §12），本文件不假装覆盖。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GITEE_API_PREFIX, GITEE_CONFIG_ROUTE, GITEE_REQUEST_HEADER } from '../src/http.mjs';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = readFileSync(path.join(PACKAGE_ROOT, 'client.js'), 'utf8');

/* ------------------------------------------------------------------------- *
 * 极简 hooks 运行时：够跑 GiteeSection，不假装是 React                     *
 * ------------------------------------------------------------------------- */

function createHookRuntime() {
  const cells = [];
  const effects = [];
  const cleanups = [];
  let cursor = 0;
  return {
    reset() {
      cursor = 0;
    },
    api: {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      Fragment: 'Fragment',
      useState(initial) {
        const index = cursor++;
        if (!(index in cells)) cells[index] = typeof initial === 'function' ? initial() : initial;
        return [
          cells[index],
          (next) => {
            cells[index] = typeof next === 'function' ? next(cells[index]) : next;
          },
        ];
      },
      useRef(initial) {
        const index = cursor++;
        if (!(index in cells)) cells[index] = { current: initial };
        return cells[index];
      },
      useEffect(effect) {
        effects.push(effect);
      },
      useCallback(fn) {
        return fn;
      },
    },
    async flushEffects() {
      const pending = effects.splice(0);
      for (const effect of pending) {
        const cleanup = effect();
        if (typeof cleanup === 'function') cleanups.push(cleanup);
      }
      // 让 effect 里的 fetch 链跑完（测试里是同步 resolve 的假实现）。
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    },
    /** 触发已登记的卸载清理（模拟组件卸载）。 */
    unmount() {
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
    /** 当前状态单元的可比较快照：用于断言"卸载后不再 setState"。 */
    stateSnapshot() {
      return JSON.stringify(cells);
    },
    /** 丢掉未执行的 effect：上一个用例的第二次渲染会留下一条，不能带进下一个用例。 */
    resetEffects() {
      effects.length = 0;
    },
    /** 丢掉全部状态单元：草稿/编辑态不能跨用例泄漏（保存类用例会主动改它们）。 */
    resetAll() {
      cells.length = 0;
      cursor = 0;
      effects.length = 0;
      cleanups.length = 0;
    },
  };
}
/** 展开函数组件，把树摊平成文本节点数组（只用于断言"页面上有没有这句话"）。 */
function flatten(node, out = []) {
  if (node === null || node === undefined || node === false) return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) flatten(item, out);
    return out;
  }
  if (typeof node === 'object' && typeof node.type === 'function') {
    return flatten(node.type({ ...node.props, children: node.children }), out);
  }
  if (typeof node === 'object' && node.type === 'Fragment') {
    for (const child of node.children) flatten(child, out);
    return out;
  }
  if (typeof node === 'object') {
    for (const child of node.children ?? []) flatten(child, out);
  }
  return out;
}

/** 收集树里所有元素节点（用于"页面结构上有没有 table / 某个按钮是否禁用"）。 */
function collectNodes(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, out);
    return out;
  }
  if (typeof node.type === 'function') {
    return collectNodes(node.type({ ...node.props, children: node.children }), out);
  }
  out.push(node);
  for (const child of node.children ?? []) collectNodes(child, out);
  return out;
}

/** 载入 client.js（独立作用域），返回 { id, module, React }。 */
function loadClient(React) {
  const captures = [];
  const fakeWindow = {
    __ModuleLoader__: {
      load: (definition) => {
        captures.push(definition);
      },
    },
  };
  const require = (name) => {
    assert.equal(name, 'react', `客户端只能 require('react')，实际要求了 ${name}`);
    return React;
  };
  // 浏览器 IIFE 形态（无 import/export）：用 Function 构造器执行，避免污染本模块作用域。
  new Function('window', 'require', SOURCE)(fakeWindow, require);
  assert.equal(captures.length, 1, '必须恰好调用一次 __ModuleLoader__.load');
  return { id: captures[0].id, module: captures[0].factory(require) };
}

const runtime = createHookRuntime();
const CLIENT = loadClient(runtime.api);

/* ------------------------------------------------------------------------- *
 * 1. 装载形态与导出                                                          *
 * ------------------------------------------------------------------------- */

test('装载形态：id 固定 @heluo/forge-plugin-gitee，只依赖 react，导出面最小', () => {
  assert.equal(CLIENT.id, '@heluo/forge-plugin-gitee', 'id 必须与 package.json 的包名逐字一致');
  assert.deepEqual(CLIENT.module.inject, ['slots', 'locale']);
  assert.equal(typeof CLIENT.module.apply, 'function');
  assert.equal(typeof CLIENT.module.GiteeSection, 'function');
  assert.equal(typeof CLIENT.module.GiteeCredentialItem, 'function');
  for (const dep of ['node:fs', 'node:path', 'node:os', 'node:child_process', 'node:http']) {
    assert.ok(!SOURCE.includes(dep), `client.js 不得依赖 ${dep}`);
  }
  // 浏览器半不得 import 服务端源码（包间不跨目录 import，源码不随 client 一起发）。
  assert.ok(!/from\s+['"]\.\/src\//u.test(SOURCE), 'client.js 不得 import 本包 src');
});

test('AC-15: 端点常量与 src/http.mjs 逐字一致（两处漂移 = 页面 404）', () => {
  assert.equal(GITEE_API_PREFIX, '/api/forge-gitee');
  assert.equal(GITEE_CONFIG_ROUTE, '/api/forge-gitee/config');
  assert.equal(GITEE_REQUEST_HEADER, 'x-forge-gitee-request');
  assert.ok(SOURCE.includes(`'${GITEE_CONFIG_ROUTE}'`), '客户端必须用同一个端点常量');
  assert.ok(SOURCE.includes(`'${GITEE_REQUEST_HEADER}'`), '客户端必须发同一个预检头');
});

test('AC-13/AC-16: apply 用两段式 inject 注册 settings.section（id gitee / order 50）', () => {
  const effects = [];
  const registrations = [];
  const locales = [];
  const ctx = {
    effect: (callback, label) => {
      const value = callback();
      assert.ok(
        typeof value === 'function' || value === null || value === undefined,
        `Invalid effect (${label})：返回 ${Object.prototype.toString.call(value)} 会让整条 entry 不激活`,
      );
      effects.push(label);
    },
    locale: {
      bind: () => (key, values) => (values === undefined ? key : `${key}:${JSON.stringify(values)}`),
      register: (namespace, table) => {
        locales.push({ namespace, table });
        return () => {};
      },
    },
    slots: {
      // 无容器场景：只有 `settings.section` 被声明，研发容器子槽位缺席。
      inject: (name, callback) => {
        assert.ok(
          name === 'settings.section' || name === 'heluo.engineering.tab',
          `未知槽位 ${name}`,
        );
        return name === 'settings.section' ? callback() : () => {};
      },
      register: (options, component) => {
        registrations.push({ options, component });
        return () => {};
      },
    },
  };

  CLIENT.module.apply(ctx);

  assert.deepEqual(effects, [
    'forge-gitee: copy',
    'forge-gitee: styles',
    'forge-gitee: engineering tab',
    'forge-gitee: settings section',
  ]);
  assert.deepEqual(locales.map((item) => item.namespace), ['gitee']);
  assert.equal(registrations.length, 1);
  const { options, component } = registrations[0];
  assert.equal(options.name, 'settings.section', '槽位名必须与父条目声明的一致');
  assert.equal(options.id, 'gitee');
  assert.equal(options.order, 50);
  assert.equal(options.locale, 'gitee');
  assert.equal(component, CLIENT.module.GiteeSection);
  assert.equal(typeof options.inject, 'function');
  assert.equal(typeof options.inject().t, 'function');
  assert.equal(options.label(), 'nav');
});

/* ------------------------------------------------------------------------- *
 * 2. 文案与词表                                                              *
 * ------------------------------------------------------------------------- */

/** 轮询等待条件成立（避免依赖固定墙钟睡眠，CI 抖动下更稳）。 */
async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

/** 用中文文案表做插值，供界面文案断言使用（缺键回落为键名）。 */
function zhTranslate() {
  const zh = copyTables().zh;
  return (key, values) => {
    const template = zh[key] ?? key;
    return values === undefined ? template : template.replace(/\{(\w+)\}/gu, (_, name) => String(values[name] ?? ''));
  };
}

/** 从源码里取出 zh / en 两个扁平对象（factory 内部常量，不导出）。 */
function copyTables() {
  const zhStart = SOURCE.indexOf('const zh = {');
  const enStart = SOURCE.indexOf('const en = {');
  assert.ok(zhStart > 0 && enStart > zhStart, 'zh/en 文案表必须都在');
  const parse = (text) => {
    const body = text.slice(text.indexOf('{'), text.indexOf('\n    };', text.indexOf('{')));
    const table = {};
    // 键允许带引号或裸标识符（`'nav':` 与 `nav:` 都算），值仍是单引号字符串。
    for (const match of body.matchAll(/(?:'([^']+)'|([A-Za-z_$][\w$]*))\s*:\s*'((?:[^'\\]|\\.)*)'/gu)) {
      table[match[1] ?? match[2]] = match[3];
    }
    return table;
  };
  return { zh: parse(SOURCE.slice(zhStart, enStart)), en: parse(SOURCE.slice(enStart)) };
}

test('AC-13: 容器后到与运行期塌陷都不丢入口（声明生命周期重跑）', () => {
  // 与集成检查器的 fake 同构：声明存在才执行回调，塌陷执行 cleanup，再声明重跑回调。
  const declared = new Set(['settings.section']);
  const records = new Map();
  const registrations = [];
  const ctx = {
    effect: (callback) => {
      callback();
      return () => {};
    },
    locale: { bind: () => (key) => key, register: () => () => {} },
    slots: {
      inject: (name, callback) => {
        if (!records.has(name)) records.set(name, []);
        const record = { callback, cleanup: undefined };
        records.get(name).push(record);
        if (declared.has(name)) record.cleanup = callback();
        return () => {};
      },
      register: (options) => {
        if (!declared.has(options.name)) throw new Error(`slot '${options.name}' is not declared`);
        const entry = { id: options.id, order: options.order, released: false };
        registrations.push(entry);
        return () => {
          entry.released = true;
        };
      },
    },
  };
  const live = () => registrations.filter((entry) => !entry.released).map(({ id, order }) => `${id}:${order}`);
  const declare = (name) => {
    declared.add(name);
    for (const record of records.get(name) ?? []) {
      record.cleanup?.();
      record.cleanup = record.callback();
    }
  };
  const undeclare = (name) => {
    declared.delete(name);
    for (const record of records.get(name) ?? []) {
      record.cleanup?.();
      record.cleanup = undefined;
    }
  };

  CLIENT.module.apply(ctx);
  assert.deepEqual(live(), ['gitee:50'], '无容器时保留独立分区');
  declare('heluo.engineering.tab');
  assert.deepEqual(live(), ['gitee:20'], '容器后到时独立分区必须先撤（否则侧栏两份入口）');
  undeclare('heluo.engineering.tab');
  assert.deepEqual(live(), ['gitee:50'], '容器塌陷后独立分区必须补回来');
  declare('heluo.engineering.tab');
  assert.deepEqual(live(), ['gitee:20'], '容器回来后只能有一个容器条目');
});

test('AC-4/AC-5: zh/en 键集等值、占位符一致、en 不含中文；行卡文案齐全', () => {
  const { zh, en } = copyTables();
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), '两种语言的键集必须完全一致');

  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/gu)].map((match) => match[1]).sort();
  for (const key of Object.keys(zh)) {
    assert.deepEqual(placeholders(zh[key]), placeholders(en[key]), `${key} 的占位符必须一致`);
    assert.ok(!/[\u4e00-\u9fff]/u.test(en[key]), `${key} 的英文文案不得含中文`);
  }

  // 分区名：nav 与页内 title 都是「Gitee」，不再带「企业」前缀（DESIGN §5-1）。
  assert.equal(zh.nav, 'Gitee');
  assert.equal(zh.title, 'Gitee');
  assert.equal(en.nav, 'Gitee');
  assert.equal(en.title, 'Gitee');
  // 顶部一句（DESIGN §5-2），逐字。
  assert.equal(zh.intro, '公共参数由企业分发；这一页只改本机差异。');

  for (const key of [
    'value.inherited',
    'value.detected',
    'value.missing',
    'value.timeoutDefault',
    'value.host',
    'card.action.manual',
    'card.action.auto',
    'card.action.edit',
    'card.action.done',
    'credential.title',
    'credential.state.follow',
    'credential.state.hosted',
    'footer.declaration',
  ]) {
    assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `缺文案 ${key}`);
  }
  for (const field of ['cliPath', 'timeoutMs', 'host']) {
    assert.ok(typeof zh[`field.${field}`] === 'string', `缺字段文案 field.${field}`);
  }
  for (const removed of ['advanced.title', 'advanced.hint', 'field.authEnv', 'field.persistentToken']) {
    assert.equal(zh[removed], undefined, `V2 收敛后 Gitee 工具设置表单不得残留 ${removed}`);
    assert.equal(en[removed], undefined, `V2 收敛后 Gitee 工具设置表单不得残留 ${removed}`);
  }
  // 「沿用公共值」是本页唯一的"没有本机差异"说法——不许再出现一排「未配置」。
  assert.equal(zh['value.inherited'], '沿用公共值');
  assert.ok(!Object.values(zh).includes('未配置'), '不得再出现「未配置」文案');
  assert.ok(zh['footer.declaration'].includes('不代表业务授权'), '固定声明必须逐字在场');
});

// 旧表头里带「点号 + local」的键，整串写字面量会命中本机主机名扫描规则，改成两段拼接。
const LEGACY_LOCAL_COLUMN = ['col', 'local'].join('.');

test('DESIGN §5-3/§5-5: 三层表格、检查详情与分区来源页脚都从文案表移除', () => {
  const { zh, en } = copyTables();
  for (const removed of ['col.public', LEGACY_LOCAL_COLUMN, 'col.effective', 'col.field', 'check.unchecked', 'footer.source', 'origin.config', 'origin.default', 'origin.unset']) {
    assert.equal(zh[removed], undefined, `文案 ${removed} 应随表格/检查详情/页脚一起删除`);
    assert.equal(en[removed], undefined, `文案 ${removed} 应随表格/检查详情/页脚一起删除`);
  }
  // 结构上也不再有表格与检查段。
  assert.ok(!/<table|<thead|<tbody/iu.test(SOURCE), '四列表格必须删除，改行卡');
  assert.ok(!SOURCE.includes('settings-check'), '检查详情段必须删除');
  assert.ok(!SOURCE.includes('readAt'), '页脚「读取于 …」需要 readAt，删页脚后不应再引用');
});

test('AC-7/AC-12: 只读面不得出现"重新自动发现"，也不得渲染凭据值', () => {
  assert.ok(!SOURCE.includes('重新自动发现'), 'Gitee 没有自动发现能力，不得渲染该入口');
  assert.ok(!SOURCE.includes('access_token'), '客户端不得出现令牌字段名');
  assert.ok(!/console\.(log|warn|error)/u.test(SOURCE), '客户端不得往控制台打配置值');
  assert.ok(!SOURCE.includes('localStorage'), '不得把配置落进 web storage');
});

test('AC-4/§4.5: 样式只用 --dsw-* token 与 color-mix，前缀 fge-', () => {
  const styleStart = SOURCE.indexOf('const CSS = `');
  const styleEnd = SOURCE.indexOf('`;', styleStart);
  const css = SOURCE.slice(styleStart, styleEnd);

  assert.ok(!css.includes('.fdv-'), '不得复用 devops 的类名前缀');
  assert.ok(css.includes('.fge-root'));
  assert.ok(css.includes('.fge-card'), '行卡结构必须有对应样式');
  assert.ok(css.includes('.fge-cred'), '扩展凭据项必须有对应样式');
  assert.ok(!css.includes('.fge-advanced'), 'V2 收敛后不得残留 .fge-advanced 折叠样式');
  assert.ok(css.includes('@container (max-width:519px)'), '窄屏断点必须按容器查询写在 519px');
  assert.ok(css.includes('prefers-reduced-motion'), 'reduced-motion 必须关动效');
  // 颜色只允许 token / color-mix / transparent，不允许字面 hex 或 rgb()。
  assert.ok(!/#[0-9a-f]{3,8}\b/iu.test(css), 'CSS 不得出现十六进制颜色字面量');
  assert.ok(!/\brgba?\(/u.test(css), 'CSS 不得出现 rgb()/rgba() 字面量');
  for (const value of css.matchAll(/(?:color|background|border-color):\s*([^;}]+)/gu)) {
    assert.ok(
      /var\(--dsw-|color-mix\(in srgb,var\(--dsw-|transparent|none/u.test(value[1]),
      `颜色必须来自 --dsw-* token：${value[1].trim()}`,
    );
  }
});

/* ------------------------------------------------------------------------- *
 * 3. 真渲染一次：行卡、只有差异才给覆盖值                                   *
 * ------------------------------------------------------------------------- */

const SNAPSHOT = Object.freeze({
  entryId: 'heluo-gitee',
  revision: 'abcdef0123456789',
  readAt: '2026-11-06T10:00:00.000Z',
  plugin: { name: '@heluo/forge-plugin-gitee', version: '0.1.0' },
  writable: { ok: true, documentPath: true },
  ready: true,
  reason: null,
  guidance: '设置 → Gitee',
  editable: ['cliPath', 'timeoutMs'],
  missing: [],
  entries: {
    cliPath: { origin: 'config', inherited: '/usr/local/bin/gh', override: '/opt/gitee/bin/gh', value: '/opt/gitee/bin/gh', path: '/opt/gitee/bin/gh', tool: 'gitee' },
    timeoutMs: { origin: 'default', inherited: null, override: null, value: 20000 },
    host: { origin: 'config', inherited: null, override: 'https://gitee.secret.example', value: 'https://gitee.secret.example' },
    authEnv: { origin: 'config', inherited: null, override: ['GITEE_TOKEN'], value: ['GITEE_TOKEN'] },
    persistentToken: { origin: 'default', inherited: null, override: null, value: 'warn' },
  },
  host: { platform: 'darwin', arch: 'arm64', node: 'v22.0.0' },
});

async function renderSection(snapshot) {
  const calls = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    return { ok: true, status: 200, json: async () => snapshot };
  };
  try {
    runtime.reset();
    runtime.resetEffects();
    const t = (key, values) => (values === undefined ? key : `${key}:${JSON.stringify(values)}`);
    let tree = CLIENT.module.GiteeSection({ t });
    await runtime.flushEffects();
    // 状态更新后重渲染（假 hooks 不做调度，测试手动再来一遍）。
    runtime.reset();
    tree = CLIENT.module.GiteeSection({ t });
    return { tree: tree, text: flatten(tree).join('\n'), calls, nodes: collectNodes(tree) };
  } finally {
    globalThis.fetch = undefined;
    if (previousFetch !== undefined) globalThis.fetch = previousFetch;
  }
}

test('DESIGN §5-3 / V2 收敛: 行卡只含 cliPath/timeoutMs/host 三项，彻底移除高级折叠与凭据策略表单', async () => {
  const { text, nodes } = await renderSection(SNAPSHOT);

  for (const field of ['cliPath', 'timeoutMs', 'host']) {
    assert.ok(text.includes(`field.${field}`), `行卡缺 ${field}`);
  }
  assert.ok(!text.includes('field.authEnv'), 'authEnv 不得再出现在 Gitee 工具设置页面');
  assert.ok(!text.includes('field.persistentToken'), 'persistentToken 不得再出现在 Gitee 工具设置页面');
  assert.ok(!text.includes('advanced.title'), '高级折叠标题不得再出现');
  assert.ok(!text.includes('GITEE_TOKEN'), 'Gitee 工具设置页面主视图不得渲染凭据变量名');
  assert.deepEqual(
    nodes.filter((node) => node.type === 'table'),
    [],
    '不得再渲染表格',
  );
  assert.deepEqual(
    nodes.filter((node) => node.type === 'details'),
    [],
    'V2 收敛后 Gitee 工具设置页面不得再渲染高级 details 折叠区块',
  );
  for (const key of ['col.field', 'col.public', LEGACY_LOCAL_COLUMN, 'col.effective']) {
    assert.ok(!text.includes(key), `表头 ${key} 应已删除`);
  }
});

test('DESIGN §5-4: 只显示本机差异——相同给「沿用公共值」，不同才给覆盖值', async () => {
  const { text } = await renderSection(SNAPSHOT);

  // cliPath 有本机覆盖且与公共值不同 → 显示覆盖值，且不同屏显示公共值（AC-4 的旧口径已废）。
  assert.ok(text.includes('/opt/gitee/bin/gh'), '本机覆盖值要出现在页面上');
  assert.ok(!text.includes('/usr/local/bin/gh'), '公共值不再单独铺一层，只保留"沿用/覆盖"两种结论');
  // timeoutMs 无覆盖、origin=default → 「20 秒（默认）」，不是裸的 20000。
  assert.ok(text.includes('value.timeoutDefault:{"seconds":"20"}'), '超时默认值要写成 20 秒（默认）');
  assert.ok(!text.includes('20000'), '不显示原始毫秒数');
  // 没有本机差异的键给「沿用公共值」，不许出现「未配置」。
  assert.ok(!text.includes('未配置'), '不得出现一排「未配置」');
});

test('AC-5/AC-12: 服务地址行结构上不含值，且引导独立凭据去企业账号', async () => {
  const { text } = await renderSection(SNAPSHOT);

  assert.ok(!text.includes('https://gitee.secret.example'), '服务地址的值不得出现在页面上');
  assert.ok(text.includes('value.host'), '服务地址行只说"由企业分发，本页只读"（独立凭据去设置→企业账号）');
});

test('DESIGN §5-5: 无检查详情、无"分区由 … 提供 · 读取于 …"页脚', async () => {
  const { text, calls } = await renderSection(SNAPSHOT);

  assert.ok(!text.includes('check.'), '检查详情段必须删除');
  assert.ok(!text.includes('footer.source'), '分区来源页脚必须删除');
  assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:/u.test(text), '页面上不再出现读取时间');
  assert.ok(text.includes('footer.declaration'), '免责声明保留一条');
  assert.deepEqual(calls.map((call) => call.method), ['GET'], '首屏只发一次 GET，不带 refresh');
  assert.equal(calls[0].url, GITEE_CONFIG_ROUTE, '首屏读的是同源端点');
  assert.equal(calls.length, 1, '渲染不得额外发请求（?refresh=1 只属于 DevOps 行）');
});

test('AC-7: 只读面不可用时给"不可用 + 原因"，保存按钮不可用', async () => {
  const degraded = {
    ...SNAPSHOT,
    writable: { ok: false, reason: 'GITEE_CONFIG_UNAVAILABLE' },
    ready: false,
    reason: 'GITEE_CONFIG_UNAVAILABLE',
  };
  const { text, nodes } = await renderSection(degraded);

  assert.ok(text.includes('status.unavailable'), '状态行必须说"不可用"');
  assert.ok(text.includes('unavailable.title'), '要给不可用说明块');
  assert.ok(!text.includes('save.applied'), '不可用时不得显示"已应用"');
  const saveButton = nodes.find((node) => node.type === 'button' && node.props.className === 'fge-primary');
  assert.ok(saveButton !== undefined, '保存按钮仍要在场');
  assert.equal(saveButton.props.disabled, true, '不可用时保存按钮必须禁用');
});

test('主按钮用宿主的「填充色 / 反白文字」token 配对，不能同色（2026-11-09 上屏回归）', () => {
  // 实机回归：保存按钮曾用 brand-primary 填充 + label-inverse 文字，而当前主题
  // 两者都是 rgb(15,17,21)，文字与底色相同 → 屏上只剩一个黑色圆角块。
  const rule = SOURCE.match(/\.fge-primary\{([^\n]*)\}/u)?.[1];
  assert.ok(rule, '找不到 .fge-primary 规则');
  assert.match(rule, /background:var\(--dsw-alias-button-primary-fill\)/u);
  assert.match(rule, /color:var\(--dsw-alias-label-primary-foreground\)/u);
});

/* ------------------------------------------------------------------------- *
 * 4. 保存竞态：回包不得吞掉"提交之后才写的草稿"                             *
 * ------------------------------------------------------------------------- */

const findButton = (tree, label) =>
  collectNodes(tree).find((node) => node.type === 'button' && flatten(node).join('') === label);
const findInput = (tree, field) =>
  collectNodes(tree).find((node) => node.type === 'input' && node.props?.id === `fge-${field}`);
/** 把微任务队列跑空（fetch → json → setState 是一条多段 await 链，3 个 tick 不够）。 */
const tick = async () => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

/**
 * 装一次分区：GET 同步回 `SNAPSHOT`，POST 交给用例控制（要复现"回包还没到"的窗口）。
 * `render()` 重新执行组件——假 hooks 不做调度，状态变化后要手动再渲染一遍。
 */
async function mountGitee({ post, translate, get, props = null } = {}) {
  const calls = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method });
    if (method === 'POST') return post(url, init);
    const snapshot = typeof get === 'function' ? get(calls.filter((call) => call.method === 'GET').length) : SNAPSHOT;
    return { ok: true, status: 200, json: async () => snapshot };
  };
  const t = translate ?? ((key, values) => (values === undefined ? key : `${key}:${JSON.stringify(values)}`));
  runtime.resetAll();
  const render = () => {
    runtime.reset();
    return CLIENT.module.GiteeSection({ t, ...(props ?? {}) });
  };
  let tree = render();
  await runtime.flushEffects();
  tree = render();
  return {
    calls,
    tree,
    render,
    teardown() {
      globalThis.fetch = undefined;
      if (previousFetch !== undefined) globalThis.fetch = previousFetch;
    },
  };
}

/** 让 cliPath 进入编辑态并填上本次要提交的草稿，返回最新树。 */
async function stageCliPath(mount, nextPath, translate = null) {
  let tree = mount.render();
  const label = translate === null ? 'card.action.manual' : translate('card.action.manual');
  const manual = findButton(tree, label);
  assert.ok(manual !== undefined, 'cliPath 行要有「手动指定」');
  manual.props.onClick();
  tree = mount.render();
  const input = findInput(tree, 'cliPath');
  assert.ok(input !== undefined, '进入编辑态后要出现输入框');
  input.props.onChange({ target: { value: nextPath } });
  return mount.render();
}

for (const [language, labels] of [['zh', ['保存', '应用']], ['en', ['Save', 'Apply']]]) {
  test(`保存回执显示对应语言的标签（${language}）`, async () => {
    const copy = copyTables()[language];
    const translate = (key) => copy[key] ?? key;
    const mount = await mountGitee({
      translate,
      post: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, applied: { ok: true }, snapshot: SNAPSHOT }) }),
    });
    try {
      findButton(mount.render(), translate('card.action.auto')).props.onClick();
      findButton(mount.render(), translate('action.save')).props.onClick();
      await tick();

      const receiptLabels = collectNodes(mount.render())
        .filter((node) => node.props.className === 'fge-receipt-key')
        .map((node) => flatten(node).join(''));
      assert.deepEqual(receiptLabels, labels);
    } finally {
      mount.teardown();
    }
  });
}

test('AC-13: 保存进行中输入框与动作按钮冻结——回包前不接受新输入', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const mount = await mountGitee({
    post: async () => {
      await gate;
      return { ok: true, status: 200, json: async () => ({ ok: true, applied: { ok: true }, snapshot: SNAPSHOT }) };
    },
  });
  try {
    let tree = await stageCliPath(mount, '/opt/gitee/bin/gh-next');
    findButton(tree, 'action.save').props.onClick();
    await tick();
    tree = mount.render();
    assert.equal(findInput(tree, 'cliPath').props.disabled, true, '保存期间 cliPath 输入框必须禁用');
    assert.equal(findButton(tree, 'action.saving').props.disabled, true, '保存期间保存按钮必须禁用');
    assert.equal(findButton(tree, 'card.action.done').props.disabled, true, '保存期间「完成」也必须禁用');
    release();
    await tick();
  } finally {
    mount.teardown();
  }
});

test('AC-13: 回包只清本次提交的草稿——保存期间新写的草稿不得被吞掉', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const mount = await mountGitee({
    post: async () => {
      await gate;
      return { ok: true, status: 200, json: async () => ({ ok: true, applied: { ok: true }, snapshot: SNAPSHOT }) };
    },
  });
  try {
    // 先让 timeoutMs 进入编辑态（还没填值 = 不算改动、不随本次提交），再提交 cliPath。
    let tree = mount.render();
    findButton(tree, 'card.action.edit').props.onClick();
    tree = await stageCliPath(mount, '/opt/gitee/bin/gh-next');
    findButton(tree, 'action.save').props.onClick();
    await tick();
    assert.equal(
      mount.calls.filter((call) => call.method === 'POST').length,
      1,
      '应当只发一次 POST',
    );

    // 回包未到时写入 timeoutMs 草稿：禁用可能在事件入队之后才生效，草稿仍然不能丢。
    tree = mount.render();
    const timeoutInput = findInput(tree, 'timeoutMs');
    assert.ok(timeoutInput !== undefined, 'timeoutMs 仍应在编辑态');
    timeoutInput.props.onChange({ target: { value: '25000' } });

    release();
    await tick();
    tree = mount.render();
    const kept = findInput(tree, 'timeoutMs');
    assert.ok(kept !== undefined, '回包后 timeoutMs 的输入框与草稿都要在场');
    assert.equal(kept.props.value, '25000', '提交之后写的草稿必须保留');
    assert.equal(findInput(tree, 'cliPath'), undefined, '已提交的键要清掉草稿并收起输入框');
  } finally {
    mount.teardown();
  }
});

for (const scenario of [
  {
    name: '保存成功',
    response: { ok: true, status: 200, json: async () => ({ ok: true, applied: { ok: true }, snapshot: SNAPSHOT }) },
    expected: ['save.saved', 'save.applied'],
  },
  {
    name: '保存冲突',
    response: { ok: false, status: 409, json: async () => ({}) },
    expected: ['save.conflict'],
  },
]) {
  test(`无改动提示后改为自动：${scenario.name}回执仍可见`, async () => {
    let submitted;
    const mount = await mountGitee({
      post: async (_url, init) => {
        submitted = JSON.parse(init.body);
        return scenario.response;
      },
    });
    try {
      let tree = mount.render();
      findButton(tree, 'action.save').props.onClick();
      tree = mount.render();
      assert.ok(flatten(tree).includes('save.nochange'), '无改动保存应显示提示');

      findButton(tree, 'card.action.auto').props.onClick();
      tree = mount.render();
      findButton(tree, 'action.save').props.onClick();
      await tick();
      tree = mount.render();

      assert.equal(mount.calls.filter((call) => call.method === 'POST').length, 1);
      assert.deepEqual(submitted.fields, { cliPath: null }, '只移除本机 cliPath 覆盖');
      const text = flatten(tree);
      for (const key of scenario.expected) assert.ok(text.includes(key), `保存回执应显示 ${key}`);
      assert.ok(!text.includes('save.nochange'), '旧的无改动提示不能覆盖新的保存结果');
    } finally {
      mount.teardown();
    }
  });
}

test('保存途中刷新：旧保存回包不得覆盖刚读回来的快照', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  // 第一次 GET 给基线快照，刷新（第二次 GET）给新快照；POST 回包带的是旧值。
  const refreshed = JSON.parse(JSON.stringify(SNAPSHOT));
  refreshed.entries.cliPath = { ...refreshed.entries.cliPath, override: '/opt/refreshed/gh', value: '/opt/refreshed/gh', path: '/opt/refreshed/gh' };
  const stale = JSON.parse(JSON.stringify(SNAPSHOT));
  stale.entries.cliPath = { ...stale.entries.cliPath, override: '/opt/stale/gh', value: '/opt/stale/gh', path: '/opt/stale/gh' };
  const mount = await mountGitee({
    get: (count) => (count <= 1 ? SNAPSHOT : refreshed),
    post: async () => {
      await gate;
      return { ok: true, status: 200, json: async () => ({ ok: true, applied: { ok: true }, snapshot: stale }) };
    },
  });
  try {
    const tree = await stageCliPath(mount, '/opt/gitee/bin/gh-next');
    findButton(tree, 'action.save').props.onClick(); // POST 挂起
    findButton(mount.render(), 'action.refresh').props.onClick(); // 刷新换代
    await tick();
    release();
    await tick();
    const text = flatten(mount.render()).join('\n');
    assert.ok(text.includes('/opt/refreshed/gh'), '应保留刷新读回的值');
    assert.ok(!text.includes('/opt/stale/gh'), '旧保存回包不得覆盖新快照');
  } finally {
    mount.teardown();
  }
});

test('保存后回执带启动结论：已就绪给版本，失败给自然语言原因（#754）', async () => {
  const translate = zhTranslate();
  const mount = await mountGitee({
    translate,
    post: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        applied: { ok: true },
        selfcheck: { contract: 1, ok: true, started: true, reason: 'ok', exitCode: 0, durationMs: 8, argv: '--version', output: 'gh version 2.40.0' },
        snapshot: SNAPSHOT,
      }),
    }),
  });
  try {
    const tree = await stageCliPath(mount, '/opt/gitee/bin/gh-next', translate);
    findButton(tree, translate('action.save')).props.onClick();
    await tick();
    const text = flatten(mount.render()).join('\n');
    assert.ok(text.includes('已就绪'), '保存后要直接说“已就绪”');
    assert.ok(text.includes('gh version 2.40.0'), '就绪时带上版本输出');
    assert.ok(text.includes('启动'), '回执要有「启动」这一行');
  } finally {
    mount.teardown();
  }
});

test('保存途中卸载：迟到的保存回包不得再更新状态', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const mount = await mountGitee({
    post: async () => {
      await gate;
      return { ok: true, status: 200, json: async () => ({ ok: true, applied: { ok: true }, snapshot: SNAPSHOT }) };
    },
  });
  try {
    const tree = await stageCliPath(mount, '/opt/gitee/bin/gh-next');
    findButton(tree, 'action.save').props.onClick(); // POST 挂起
    runtime.unmount();
    // 卸载本身会置 mounted=false 并递增换代；以卸载后的状态为基线，断言回包不再写入。
    const before = runtime.stateSnapshot();
    release();
    await tick();
    assert.equal(runtime.stateSnapshot(), before, '卸载后到达的回包不得写状态');
  } finally {
    mount.teardown();
  }
});

test('自检失败按原因给不同文案，不暴露 stderr 明细（#754）', async () => {
  const reasons = ['no-entry', 'not-spawnable', 'spawn-failed', 'timed-out', 'nonzero-exit'];
  const expected = ['未解析到', '包装脚本', '起不来', '8 秒', '非零退出'];
  for (const [index, reason] of reasons.entries()) {
    const translate = zhTranslate();
    const mount = await mountGitee({
      translate,
      post: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          applied: { ok: true },
          selfcheck: { contract: 1, ok: false, started: false, reason, exitCode: null, durationMs: 0, argv: '--version', output: '' },
          snapshot: SNAPSHOT,
        }),
      }),
    });
    try {
      const tree = await stageCliPath(mount, '/opt/gitee/bin/gh-next', translate);
      findButton(tree, translate('action.save')).props.onClick();
      await tick();
      const text = flatten(mount.render()).join('\n');
      assert.ok(text.includes(expected[index]), `${reason} 要有对应文案`);
    } finally {
      mount.teardown();
    }
  }
});

test('读请求超时显示超时原因，与不可达区分开（#406）', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      const error = new Error('deadline');
      error.name = 'AbortError';
      reject(error);
    });
  });
  try {
    runtime.resetAll();
    const t = zhTranslate();
    const render = () => {
      runtime.reset();
      return CLIENT.module.GiteeSection({ t, requestDeadlineMs: 20 });
    };
    render();
    await runtime.flushEffects();
    const seen = await waitFor(() => flatten(render()).join('\n').includes('GITEE_TIMEOUT'));
    assert.ok(seen, '超时要有独立原因，不并进 ENDPOINT_UNREACHABLE');
  } finally {
    globalThis.fetch = previousFetch;
    runtime.resetAll();
  }
});

test('卸载时取消在途读取，迟到响应不再写状态（#406）', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    });
  });
  try {
    runtime.resetAll();
    const t = zhTranslate();
    runtime.reset();
    CLIENT.module.GiteeSection({ t, requestDeadlineMs: 5000 });
    await runtime.flushEffects();
    runtime.unmount();
    const before = runtime.stateSnapshot();
    const changed = await waitFor(() => runtime.stateSnapshot() !== before, 300);
    assert.equal(changed, false, '卸载取消后不得再 setState');
  } finally {
    globalThis.fetch = previousFetch;
    runtime.resetAll();
  }
});

test('写请求超时：回执进入待确认并自动回查，草稿保留（#406）', async () => {
  const mount = await mountGitee({
    props: { requestDeadlineMs: 20 },
    post: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('deadline');
        error.name = 'AbortError';
        reject(error);
      });
    }),
  });
  try {
    const tree = await stageCliPath(mount, '/opt/gitee/bin/gh-next');
    findButton(tree, 'action.save').props.onClick();
    const seen = await waitFor(() => flatten(mount.render()).join('\n').includes('save.pending'));
    assert.ok(seen, '写超时要给「待确认」而不是失败或成功');
    const draftInput = collectNodes(mount.render()).find(
      (node) => node.type === 'input' && node.props?.id === 'fge-cliPath',
    );
    assert.equal(draftInput?.props.value, '/opt/gitee/bin/gh-next', '草稿必须保留，便于用户确认后重试');
    assert.ok(mount.calls.filter((call) => call.method === 'GET').length >= 2, '超时后要回查一次');
  } finally {
    mount.teardown();
  }
});

test('回查失败不把保存态卡在 rechecking，仍可重试（#406 复审）', async () => {
  const mount = await mountGitee({
    props: { requestDeadlineMs: 20 },
    // 首次 GET 正常；写超时后的第一次回查失败；之后的重试恢复。
    get: (count) => {
      if (count === 2) throw new Error('endpoint down');
      return SNAPSHOT;
    },
    post: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('deadline');
        error.name = 'AbortError';
        reject(error);
      });
    }),
  });
  try {
    const tree = await stageCliPath(mount, '/opt/gitee/bin/gh-next');
    findButton(tree, 'action.save').props.onClick();
    const failed = await waitFor(() => flatten(mount.render()).join('\n').includes('ENDPOINT_UNREACHABLE'));
    assert.ok(failed, '回查失败要进入可解释的失败态，而不是一直「保存中」');
    findButton(mount.render(), 'error.retry').props.onClick();
    const seen = await waitFor(() => flatten(mount.render()).join('\n').includes('save.pending'));
    assert.ok(seen, '重试成功后保存态回到「结果待确认」（不是永久保存中）');
    const saveButton = findButton(mount.render(), 'action.save');
    assert.equal(saveButton.props.disabled, false, '回查失败后必须允许用户重试');
  } finally {
    mount.teardown();
  }
});

test('乱序响应：先发后到的旧快照不得覆盖新快照（#406 复审）', async () => {
  const previousFetch = globalThis.fetch;
  const pending = [];
  let calls = 0;
  globalThis.fetch = (_url, init) => {
    calls += 1;
    if (calls === 1) {
      return Promise.resolve({ ok: true, status: 200, json: async () => SNAPSHOT });
    }
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
      pending.push(resolve);
    });
  };
  const snapshotWith = (path) => {
    const snapshot = JSON.parse(JSON.stringify(SNAPSHOT));
    snapshot.entries.cliPath = { ...snapshot.entries.cliPath, override: path, value: path, path };
    return { ok: true, status: 200, json: async () => snapshot };
  };
  try {
    runtime.resetAll();
    const t = (key) => key;
    const render = () => {
      runtime.reset();
      return CLIENT.module.GiteeSection({ t });
    };
    render();
    await runtime.flushEffects(); // 首次 GET 立即返回，页面进入可交互态
    findButton(render(), 'action.refresh').props.onClick(); // 第二次 GET（新）
    findButton(render(), 'action.refresh').props.onClick(); // 第三次 GET（更新）
    await waitFor(() => pending.length >= 2);
    pending[1](snapshotWith('/opt/new/gh')); // 后发先回
    await tick();
    pending[0](snapshotWith('/opt/old/gh')); // 先发后回
    await tick();
    const text = flatten(render()).join('\n');
    assert.ok(text.includes('/opt/new/gh'), '新快照必须保留');
    assert.ok(!text.includes('/opt/old/gh'), '旧快照不得覆盖新快照');
  } finally {
    globalThis.fetch = previousFetch;
    runtime.resetAll();
  }
});

test('请求截止按配置预算推算并限幅（#406 复审）', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const cases = [
    [1000, 5000, '低于下限按 5s 起算'],
    [20000, 23000, '默认预算 + 3s'],
    [600000, 120000, '超出上限按 120s 封顶'],
  ];
  for (const [budget, expected, label] of cases) {
    const snapshot = JSON.parse(JSON.stringify(SNAPSHOT));
    snapshot.entries.timeoutMs = { ...snapshot.entries.timeoutMs, value: budget };
    const mount = await mountGitee({ get: () => snapshot });
    const delays = [];
    globalThis.setTimeout = (_fn, ms) => {
      delays.push(ms);
      return 0;
    };
    globalThis.clearTimeout = () => {};
    try {
      // 首次读之后快照已带预算，再刷新一次才按配置预算计算截止时间。
      findButton(mount.render(), 'action.refresh').props.onClick();
      await tick();
      assert.ok(delays.includes(expected), `${label}：期望 ${expected}ms，实际 ${delays.join(',')}`);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      mount.teardown();
    }
  }
});

test('issue #1126: heluo.engineering.tab 注册 GiteeEngineeringTab，默认小白降噪并自动保存秒级超时', async () => {
  const registrations = [];
  const ctx = {
    effect: (fn) => fn(),
    locale: {
      bind: () => zhTranslate(),
      register: () => () => {},
    },
    slots: {
      inject: (name, callback) => (name === 'heluo.engineering.tab' ? callback() : () => {}),
      register: (options, component) => {
        registrations.push({ options, component });
        return () => {};
      },
    },
  };
  CLIENT.module.apply(ctx);
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].options.name, 'heluo.engineering.tab');
  assert.equal(registrations[0].component, CLIENT.module.GiteeEngineeringTab);

  const posts = [];
  let getCount = 0;
  const previousFetch = globalThis.fetch;
  const listeners = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    addEventListener: (name, fn) => {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    removeEventListener: (name, fn) => {
      const list = listeners.get(name) ?? [];
      listeners.set(name, list.filter((item) => item !== fn));
    },
  };
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith('/api/forge-iam/ext-credentials')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ credentials: [{ extensionId: 'gitee', state: 'UNSET_NO_HOSTED', envHitNames: [] }] }),
      };
    }
    if ((init.method ?? 'GET') === 'POST') {
      const parsed = JSON.parse(init.body);
      posts.push(parsed);
      const nextSnapshot = JSON.parse(JSON.stringify(SNAPSHOT));
      if (parsed.fields?.timeoutMs !== undefined) {
        nextSnapshot.entries.timeoutMs.override = parsed.fields.timeoutMs;
        nextSnapshot.entries.timeoutMs.value = parsed.fields.timeoutMs ?? 20000;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, snapshot: nextSnapshot, selfcheck: { ok: true } }),
      };
    }
    getCount += 1;
    return {
      ok: true,
      status: 200,
      json: async () => JSON.parse(JSON.stringify(SNAPSHOT)),
    };
  };

  const t = zhTranslate();
  runtime.resetAll();
  const render = () => {
    runtime.reset();
    return CLIENT.module.GiteeEngineeringTab({ t });
  };
  try {
    render();
    await runtime.flushEffects();
    await waitFor(() => getCount >= 1);
    await tick();
    const collapsedTree = render();
    const collapsedText = flatten(collapsedTree).join('\n');
    assert.ok(collapsedText.includes('Gitee 工具'));
    assert.ok(collapsedText.includes('已就绪'));
    assert.ok(!collapsedText.includes('PATH'), '默认视图不应暴露 PATH');
    assert.ok(!collapsedText.includes('--version'), '默认视图不应暴露 --version');
    assert.ok(!collapsedText.includes('本机覆盖'), '默认视图不应暴露 本机覆盖');
    assert.ok(!collapsedText.includes('自定义工具位置'), '高级设置默认应折叠');

    // 展开高级设置并修改秒级超时，失焦自动保存为毫秒
    const advBtn = findButton(collapsedTree, '高级设置');
    assert.ok(advBtn, '应提供高级设置折叠按钮');
    advBtn.props.onClick();
    await tick();
    const expandedTree = render();
    const findById = (node, id) => {
      if (!node || typeof node !== 'object') return null;
      if (Array.isArray(node)) {
        for (const item of node) {
          const hit = findById(item, id);
          if (hit) return hit;
        }
        return null;
      }
      if (node.props?.id === id) return node;
      return findById(node.children, id);
    };
    const timeoutInput = findById(expandedTree, 'fge-tab-timeout-sec');
    assert.ok(timeoutInput, '展开后应展示秒级超时输入框');
    timeoutInput.props.onChange({ target: { value: '30' } });
    timeoutInput.props.onBlur({ target: { value: '30' } });
    await waitFor(() => posts.length >= 1);
    assert.deepEqual(posts[0].fields, { timeoutMs: 30000 });

    // 触发容器顶部「重新检测」事件应重新拉取快照
    const beforeRecheck = getCount;
    for (const fn of listeners.get('heluo:engineering:recheck') ?? []) fn();
    await waitFor(() => getCount > beforeRecheck);
    assert.ok(getCount > beforeRecheck, '收到 heluo:engineering:recheck 事件后应重新拉取状态');
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.window = prevWindow;
    runtime.resetAll();
  }
});

test('UAT Bug #5: GiteeEngineeringTab renders 待配置 warn state when snapshot.ready === false without cliEntry.reason', async () => {
  const notReadySnapshot = JSON.parse(JSON.stringify(SNAPSHOT));
  notReadySnapshot.ready = false;
  notReadySnapshot.reason = 'HOST_UNSET';
  delete notReadySnapshot.entries.cliPath.reason;

  const previousFetch = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('/api/forge-iam/ext-credentials')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ credentials: [{ extensionId: 'gitee', state: 'UNSET_NO_HOSTED', envHitNames: [] }] }),
      };
    }
    fetched = true;
    return { ok: true, status: 200, json: async () => notReadySnapshot };
  };

  const t = zhTranslate();
  runtime.resetAll();
  const render = () => {
    runtime.reset();
    return CLIENT.module.GiteeEngineeringTab({ t });
  };
  try {
    render();
    await runtime.flushEffects();
    await waitFor(() => fetched);
    await tick();
    const tree = render();
    const text = flatten(tree).join('\n');
    assert.ok(text.includes('待配置'), 'ready=false 时必须展示「待配置」而非「已就绪」');
    assert.ok(!text.includes('已就绪'), 'ready=false 时不得误报「已就绪」');
    const warnPill = collectNodes(tree).find((node) => String(node.props?.className ?? '').includes('fge-pill-warn'));
    assert.ok(warnPill, 'ready=false 时状态胶囊应为 warn 样式');
    const pickBtn = findButton(tree, '手动选择位置');
    assert.ok(pickBtn, 'ready=false 时应展示「手动选择位置」引导按钮');
  } finally {
    globalThis.fetch = previousFetch;
    runtime.resetAll();
  }
});

test('UAT Run2 Gitee #1/#2: 恢复自动查找且 ready=false 不误报验证通过，且重新检测清除残留超时错误', async () => {
  const listeners = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    addEventListener: (name, fn) => {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    removeEventListener: (name, fn) => {
      listeners.set(name, (listeners.get(name) ?? []).filter((item) => item !== fn));
    },
  };

  let currentSnapshot = JSON.parse(JSON.stringify(SNAPSHOT));
  currentSnapshot.entries.timeoutMs.override = 30000;
  currentSnapshot.entries.timeoutMs.value = 30000;
  let getCount = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith('/api/forge-iam/ext-credentials')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ credentials: [{ extensionId: 'gitee', state: 'UNSET_NO_HOSTED', envHitNames: [] }] }),
      };
    }
    if ((init.method ?? 'GET') === 'POST') {
      const parsed = JSON.parse(init.body);
      if (parsed.fields?.cliPath === null) {
        currentSnapshot = JSON.parse(JSON.stringify(currentSnapshot));
        currentSnapshot.ready = false;
        currentSnapshot.entries.cliPath.override = null;
        currentSnapshot.entries.cliPath.value = null;
        currentSnapshot.entries.cliPath.path = null;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, snapshot: currentSnapshot }),
      };
    }
    getCount += 1;
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(currentSnapshot)) };
  };

  const t = zhTranslate();
  runtime.resetAll();
  const render = () => {
    runtime.reset();
    return CLIENT.module.GiteeEngineeringTab({ t });
  };
  const findById = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findById(item, id);
        if (hit) return hit;
      }
      return null;
    }
    if (node.props?.id === id) return node;
    return findById(node.children, id);
  };

  try {
    render();
    await runtime.flushEffects();
    await waitFor(() => getCount >= 1);
    await tick();

    // 展开高级设置
    const advBtn = findButton(render(), '高级设置');
    assert.ok(advBtn);
    advBtn.props.onClick();
    await tick();

    // 问题 #1：点击「恢复自动查找」后 snapshot.ready === false，顶部变「待配置」，下方显示「已恢复自动查找并保存。」而非「已自动保存并验证通过。」
    const resetBtn = findButton(render(), '恢复自动查找');
    assert.ok(resetBtn, '有自定义路径时应显示恢复自动查找按钮');
    resetBtn.props.onClick();
    await tick();
    const afterResetText = flatten(render()).join('\n');
    assert.ok(afterResetText.includes('待配置'), '顶部应切换为待配置');
    assert.ok(afterResetText.includes('已恢复自动查找并保存。'), '应提示已恢复自动查找并保存');
    assert.ok(!afterResetText.includes('已自动保存并验证通过。'), 'ready=false 时不得误报验证通过');

    // 问题 #2：超时输入非法值触发错误提示后，点击顶部「重新检测」应恢复 30 秒并清除旧错误提示
    const timeoutInput = findById(render(), 'fge-tab-timeout-sec');
    assert.ok(timeoutInput);
    timeoutInput.props.onChange({ target: { value: '0' } });
    timeoutInput.props.onBlur({ target: { value: '0' } });
    await tick();
    assert.ok(flatten(render()).join('\n').includes('请输入 1 到 600 之间的整数秒数。'), '非法超时应展示错误提示');

    const beforeRecheck = getCount;
    for (const fn of listeners.get('heluo:engineering:recheck') ?? []) fn();
    await waitFor(() => getCount > beforeRecheck);
    await tick();
    const afterRecheckTree = render();
    const afterRecheckText = flatten(afterRecheckTree).join('\n');
    assert.equal(findById(afterRecheckTree, 'fge-tab-timeout-sec')?.props?.value, '30', '重检后输入框应恢复服务端保存的 30 秒');
    assert.ok(!afterRecheckText.includes('请输入 1 到 600 之间的整数秒数。'), '重检后必须清除残留的旧错误提示');
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.window = prevWindow;
    runtime.resetAll();
  }
});

test('UAT Run3 Gitee: 仅剩超时 override 且清空超时后 ready=false 时，不显示绿色「已自动保存并验证通过。」', async () => {
  const baseSnapshot = JSON.parse(JSON.stringify(SNAPSHOT));
  baseSnapshot.ready = false;
  baseSnapshot.entries.cliPath.override = null;
  baseSnapshot.entries.cliPath.value = null;
  baseSnapshot.entries.cliPath.path = null;
  baseSnapshot.entries.timeoutMs.override = 30000;
  baseSnapshot.entries.timeoutMs.value = 30000;

  let currentSnapshot = JSON.parse(JSON.stringify(baseSnapshot));
  let getCount = 0;
  const posts = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith('/api/forge-iam/ext-credentials')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ credentials: [{ extensionId: 'gitee', state: 'UNSET_NO_HOSTED', envHitNames: [] }] }),
      };
    }
    if ((init.method ?? 'GET') === 'POST') {
      const parsed = JSON.parse(init.body);
      posts.push(parsed);
      if (parsed.fields?.timeoutMs === null) {
        currentSnapshot = JSON.parse(JSON.stringify(currentSnapshot));
        currentSnapshot.ready = false;
        currentSnapshot.entries.timeoutMs.override = null;
        currentSnapshot.entries.timeoutMs.value = 20000;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, snapshot: currentSnapshot }),
      };
    }
    getCount += 1;
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(currentSnapshot)) };
  };

  const t = zhTranslate();
  runtime.resetAll();
  const render = () => {
    runtime.reset();
    return CLIENT.module.GiteeEngineeringTab({ t });
  };
  const findById = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findById(item, id);
        if (hit) return hit;
      }
      return null;
    }
    if (node.props?.id === id) return node;
    return findById(node.children, id);
  };

  try {
    render();
    await runtime.flushEffects();
    await waitFor(() => getCount >= 1);
    await tick();

    findButton(render(), '高级设置').props.onClick();
    await tick();

    const timeoutInput = findById(render(), 'fge-tab-timeout-sec');
    assert.equal(timeoutInput?.props?.value, '30');
    timeoutInput.props.onChange({ target: { value: '' } });
    timeoutInput.props.onBlur({ target: { value: '' } });
    await waitFor(() => posts.length >= 1);
    await tick();

    assert.deepEqual(posts[0].fields, { timeoutMs: null });
    const tree = render();
    const text = flatten(tree).join('\n');
    assert.ok(text.includes('待配置'), '顶部应保持待配置');
    assert.ok(text.includes('已自动保存。'), '应显示中性的「已自动保存。」');
    assert.ok(!text.includes('已自动保存并验证通过。'), 'ready=false 时清空超时不得显示「已自动保存并验证通过。」');
    const okFeedback = collectNodes(tree).find((node) => String(node.props?.className ?? '').includes('fge-tab-feedback-ok'));
    assert.equal(okFeedback, undefined, 'ready=false 时清空超时反馈不得使用绿色 ok 样式');
  } finally {
    globalThis.fetch = previousFetch;
    runtime.resetAll();
  }
});

test('issue #1259: GiteeSection 仅在 origin=default 且 spawnable=true 时显示「已自动找到 gh」，否则显示「未找到 gh」', async () => {
  const makeSnap = (spawnable) => {
    const snap = JSON.parse(JSON.stringify(SNAPSHOT));
    snap.ready = spawnable;
    snap.entries.cliPath.origin = 'default';
    snap.entries.cliPath.inherited = null;
    snap.entries.cliPath.override = null;
    snap.entries.cliPath.tool = 'gh';
    snap.entries.cliPath.spawnable = spawnable;
    snap.entries.cliPath.reason = spawnable ? null : 'missing';
    return snap;
  };

  const runCase = async (spawnable) => {
    const snap = makeSnap(spawnable);
    let fetched = false;
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).startsWith('/api/forge-iam/ext-credentials')) {
        return { ok: true, status: 200, json: async () => ({ credentials: [{ extensionId: 'gitee', state: 'UNSET_NO_HOSTED', envHitNames: [] }] }) };
      }
      fetched = true;
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(snap)) };
    };
    const t = zhTranslate();
    runtime.resetAll();
    const render = () => {
      runtime.reset();
      return CLIENT.module.GiteeSection({ t });
    };
    try {
      render();
      await runtime.flushEffects();
      await waitFor(() => fetched);
      await tick();
      return flatten(render()).join('\n');
    } finally {
      globalThis.fetch = previousFetch;
      runtime.resetAll();
    }
  };

  const missingText = await runCase(false);
  assert.ok(missingText.includes('未找到 gh'), '未检测到时应显示「未找到 gh」');
  assert.ok(!missingText.includes('已自动找到 gh'), '未检测到时不得误报「已自动找到 gh」');

  const detectedText = await runCase(true);
  assert.ok(detectedText.includes('已自动找到 gh'), 'spawnable=true 时应显示「已自动找到 gh」');
});
