import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const PKG_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CLIENT_PATH = join(PKG_DIR, 'client.js');

function captureClientStyles(source) {
  let loaded = null;
  const headStyles = [];
  const effects = [];

  const reactStub = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: props ?? null, children };
    },
    useState(init) {
      return [typeof init === 'function' ? init() : init, () => {}];
    },
    useEffect(fn) {
      effects.push(fn);
    },
    useRef(init) {
      return { current: init };
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
  };

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(mod) {
          loaded = mod;
        },
      },
      open() {},
    },
    document: {
      head: { appendChild: (el) => headStyles.push(el) },
      getElementById: (id) => headStyles.find((el) => el.id === id) ?? null,
      createElement: (tag) => ({ tag, id: '', textContent: '', dataset: {} }),
    },
    location: { origin: 'http://127.0.0.1:48388' },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, ready: false }) }),
    globalThis: undefined,
    URL,
    URLSearchParams,
    Blob,
    AbortController,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  const plugin = loaded.factory(() => reactStub);

  // 1. 通过 plugins.bundle.config 捕获 CFG_CSS
  const registeredSlots = [];
  const fakeCtx = {
    slots: {
      inject: (_name, fn) => fn(),
      register: (meta, component) => {
        registeredSlots.push({ meta, component });
        return () => {};
      },
    },
    locale: {
      register: () => () => {},
      bind: () => (k) => k,
    },
    effect: (fn) => fn(),
    inject: () => () => {},
  };
  plugin.apply(fakeCtx);
  const cfgSlot = registeredSlots.find((s) => s.meta.name === 'plugins.bundle.config');
  assert.ok(cfgSlot, 'plugins.bundle.config 槽位应已注册');
  const cfgPanelTree = cfgSlot.component();

  function findStyleTextById(node, id) {
    if (!node || typeof node !== 'object') return '';
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = findStyleTextById(child, id);
        if (hit) return hit;
      }
      return '';
    }
    if (node.type === 'style' && node.props?.id === id) {
      return String(node.children?.flat?.().join('') ?? '');
    }
    return node.children ? findStyleTextById(node.children, id) : '';
  }

  const cfgCss = findStyleTextById(cfgPanelTree, 'heluo-forge-devops-workbench-cfg-style');

  // 2. 通过 WorkbenchRoot 捕获 CSS
  const wbTree = plugin.WorkbenchRoot({ ctx: fakeCtx, getHostServices: () => ({}) });
  const mainCss = findStyleTextById(wbTree, 'heluo-forge-devops-workbench-style');

  // 3. 通过 ReqDeliverToolRow 触发 ensureDeliverableStyle 捕获 DELIVERABLE_CARD_CSS
  plugin.ReqDeliverToolRow({ toolName: 'forge_workbench_doc_deliver', state: 'success', result: {} });
  for (const eff of effects.splice(0)) eff();
  const dlvStyleNode = headStyles.find((el) => el.id === 'heluo-forge-devops-workbench-dlv-style');
  const dlvCss = dlvStyleNode?.textContent ?? '';

  return { cfgCss, mainCss, dlvCss };
}

test('forge-devops-workbench CSS adopts host --dsw-* design tokens and reduced-motion without hardcoded hex/rgba', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const { cfgCss, mainCss, dlvCss } = captureClientStyles(source);

  assert.ok(cfgCss.length > 0, 'CFG_CSS 不得为空');
  assert.ok(mainCss.length > 0, 'CSS 不得为空');
  assert.ok(dlvCss.length > 0, 'DELIVERABLE_CARD_CSS 不得为空');

  const combinedCss = `${cfgCss}\n${mainCss}\n${dlvCss}`;
  for (const token of [
    '--dsw-alias-settings-card-fill',
    '--dsw-alias-settings-card-stroke',
    '--dsw-alias-bg-layer-1',
    '--dsw-alias-bg-layer-2',
    '--dsw-alias-bg-mask-1',
    '--dsw-alias-border-l2',
    '--dsw-alias-border-l3',
    '--dsw-alias-border-l4',
    '--dsw-alias-button-primary-fill',
    '--dsw-alias-button-primary-hover',
    '--dsw-alias-button-floating-hover',
    '--dsw-alias-label-primary',
    '--dsw-alias-label-primary-foreground',
    '--dsw-alias-label-secondary',
    '--dsw-alias-label-tertiary',
    '--dsw-alias-state-business-primary',
    '--dsw-alias-state-success-primary',
    '--dsw-alias-state-warn-primary',
    '--dsw-alias-state-error-primary',
    '--dsw-alias-state-idle-primary',
    '--dsw-radius-xl',
    '--dsw-radius-lg',
    '--dsw-radius-md',
    '--dsw-radius-sm',
    '--dsw-radius-xs',
    '--dsw-font-mono',
    '--dsw-font-s-14',
    '--dsw-focus-ring-width',
  ]) {
    assert.ok(combinedCss.includes(token), `工作台样式缺少宿主设计 Token: ${token}`);
  }

  for (const [label, css] of [['CFG_CSS', cfgCss], ['CSS', mainCss], ['DELIVERABLE_CARD_CSS', dlvCss]]) {
    assert.ok(css.includes('prefers-reduced-motion'), `${label} 应支持 prefers-reduced-motion: reduce`);
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/u, `${label} 不得包含裸 Hex 色值`);
    assert.doesNotMatch(css, /rgba?\(/u, `${label} 不得包含 rgba()/rgb() 硬编码色值`);
    assert.doesNotMatch(
      css,
      /--dsw-static-|--dsw-alias-brand-primary|--dsw-alias-label-primary-inverted|--dsw-alias-border-secondary|--dsw-alias-radius-m\b|--dsw-alias-bg-surface|--dsw-alias-bg-hover/u,
      `${label} 不得包含已废弃或未验证的旧版 Token`,
    );
    assert.doesNotMatch(css, /\bundefinedpx\b|\bNaN(?:px|%)?\b/u, `${label} 不得存在 undefinedpx 或 NaN`);
  }

  // 所有 font: var(--dsw-font-s-14, ...) 回退必须含合法 <font-size>/<line-height>，防止宿主未定义 Token 时整条 font 声明作废
  const fontDecls = [...combinedCss.matchAll(/font:var\(--dsw-font-s-14,([^)]+)\)/gu)];
  assert.ok(fontDecls.length >= 3, '三份样式应声明完整的 font:var(--dsw-font-s-14, ...)');
  for (const m of fontDecls) {
    assert.match(m[1].trim(), /^\d+(?:\.\d+)?px\/\d+(?:\.\d+)?\s+/u, `font 简写回退缺少合法字号与行高: ${m[0]}`);
  }

  // reduced-motion 仅允许作用于插件容器自身，禁止裸全局 * 规则污染宿主
  assert.equal(/\n\*\s*\{/u.test(combinedCss), false, 'reduced-motion 规则必须限定在插件类作用域内');
});

test('forge-devops-workbench client.js keeps Cyber-Long brand stops intact with zero remaining hex/rgba in inline styles and SVG rails', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');

  // 品牌玄螭中枢渐变白名单常量（AGENTS.md §1 品牌视觉资产不可破坏红线）
  for (const brandHex of ['#1D4ED8', '#2563EB', '#00D2FE', '#00F5FF']) {
    assert.ok(source.includes(brandHex), `玄螭中枢品牌渐变色值应完好保留: ${brandHex}`);
  }

  const brandBlockRe = /const CYBER_LONG_GRADIENT_STOPS\s*=\s*Object\.freeze\(\[[\s\S]*?\]\);/u;
  assert.match(source, brandBlockRe, '缺少 CYBER_LONG_GRADIENT_STOPS 白名单常量定义');
  const sourceWithoutBrandStops = source.replace(brandBlockRe, '');

  const residualHex = sourceWithoutBrandStops.match(/#[0-9a-fA-F]{3,8}\b/gu) ?? [];
  assert.deepEqual(residualHex, [], `剥离品牌渐变常量后 client.js 不得残留任何 Hex 色值: ${residualHex.join(', ')}`);

  const residualRgba = sourceWithoutBrandStops.match(/rgba?\(/gu) ?? [];
  assert.deepEqual(residualRgba, [], 'client.js 不得残留任何 rgba()/rgb() 硬编码色值');

  assert.doesNotMatch(
    source,
    /rgba\(|--dsw-static-|--dsw-alias-brand-primary|--dsw-alias-label-primary-inverted/u,
  );
});
