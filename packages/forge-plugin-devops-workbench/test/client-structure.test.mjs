import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const PKG_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CLIENT_PATH = join(PKG_DIR, 'client.js');

const REQUIRED_ANCHORS = Object.freeze([
  '// §1 Constants & Styles',
  '// §2 Locales & Icons',
  '// §3 Same-Origin HTTP Client',
  '// §4 Host Conversation Draft Bridge',
  '// §5 Progress Boards & Top Bar Components',
  '// §5.5 Shared Modals & Connection Settings',
  '// §6.1 Requirement Domain & Modals',
  '// §6.2 Project Domain (Phase 2 Reserved)',
  '// §6.3 Dev Domain',
  '// §6.4 Testing Domain (Phase 2 Reserved)',
  '// §6.5 Delivery (CICD) Domain (Phase 2 Reserved)',
  '// §6.6 Insight Domain (Phase 2 Reserved)',
  '// §6.7 Domain View Registry',
  '// §6.8 Conversation Deliverables & ToolView',
  '// §7 Workbench Root & Fallback Drawer',
  '// §8 Cordis Client Registration',
]);

function collectMjsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectMjsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.mjs')) {
      out.push(full);
    }
  }
  return out.sort();
}

function createReactStub(hooksRuntime = null) {
  return {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: props ?? null, children };
    },
    useState(init) {
      if (hooksRuntime?.useState) return hooksRuntime.useState(init);
      const val = typeof init === 'function' ? init() : init;
      return [val, () => {}];
    },
    useEffect(fn, deps) {
      if (hooksRuntime?.useEffect) return hooksRuntime.useEffect(fn, deps);
    },
    useRef(init) {
      if (hooksRuntime?.useRef) return hooksRuntime.useRef(init);
      return { current: init };
    },
    useCallback(fn, deps) {
      if (hooksRuntime?.useCallback) return hooksRuntime.useCallback(fn, deps);
      return fn;
    },
    useMemo(fn, deps) {
      if (hooksRuntime?.useMemo) return hooksRuntime.useMemo(fn, deps);
      return fn();
    },
  };
}

function loadClientModule(source, { hooksRuntime = null, fetchImpl = null, sandboxExtras = null } = {}) {
  let loaded = null;
  const reactStub = createReactStub(hooksRuntime);
  const openedUrls = [];
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(mod) {
          loaded = mod;
        },
      },
      open(url, target, features) {
        openedUrls.push({ url, target, features });
      },
    },
    location: { origin: 'http://127.0.0.1:48388' },
    fetch: fetchImpl ?? undefined,
    globalThis: undefined,
    URL,
    URLSearchParams,
    Blob,
    AbortController,
    setTimeout,
    clearTimeout,
    ...(sandboxExtras ?? {}),
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  assert.ok(loaded, 'window.__ModuleLoader__.load should be invoked');
  assert.equal(loaded.id, '@heluo/forge-plugin-devops-workbench');
  const plugin = loaded.factory((dep) => {
    assert.equal(dep, 'react', `unexpected require(${dep})`);
    return reactStub;
  });
  return { plugin, reactStub, openedUrls };
}

function createFakeClientContext({ withSidebarRight = true, withDraftFace = true } = {}) {
  const effects = [];
  const registeredSlots = [];
  const registeredTabs = [];
  const openTabCalls = [];
  const locales = new Map();

  function recordEffect(factory) {
    const disposer = factory();
    effects.push(disposer);
    return () => {
      if (typeof disposer === 'function') disposer();
    };
  }

  const baseCtx = {
    effects,
    registeredSlots,
    registeredTabs,
    openTabCalls,
    slots: {
      inject(_slotName, regFactory) {
        const token = regFactory();
        return () => {
          if (typeof token === 'function') token();
        };
      },
      register(meta, component) {
        const rec = { meta, component, disposed: false };
        registeredSlots.push(rec);
        return () => {
          rec.disposed = true;
        };
      },
    },
    locale: {
      register(ns, bundle) {
        locales.set(ns, bundle);
        return () => locales.delete(ns);
      },
      bind(ns) {
        return (key) => locales.get(ns)?.zh?.[key] ?? key;
      },
    },
    effect: recordEffect,
    inject(deps, cb) {
      if (deps.includes('sidebarRight') && deps.includes('sidebarRightTabs')) {
        if (!withSidebarRight) return () => {};
        const scope = {
          ...baseCtx,
          sidebarRight: {
            openTab(kind) {
              openTabCalls.push(kind);
            },
          },
          sidebarRightTabs: {
            register(def) {
              registeredTabs.push(def);
              return () => {
                def.disposed = true;
              };
            },
          },
        };
        const disposer = cb(scope);
        effects.push(disposer);
        return disposer;
      }
      return () => {};
    },
    ...(withDraftFace
      ? {
        sessionInput: {
          setDraftCalls: [],
          focusCount: 0,
          setDraft(text) {
            this.setDraftCalls.push(text);
          },
          focus() {
            this.focusCount += 1;
          },
          notify() {},
        },
      }
      : {}),
  };

  return baseCtx;
}

test('client.js static guard: single-file, zero mock/squad/auto-send, and structural anchors with mutation test', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');

  // 零相对 ESM 导入与导出
  assert.equal(/^\s*import\s+/mu.test(source), false);
  assert.equal(/^\s*export\s+/mu.test(source), false);

  // 所有必需结构锚点存在，且 §6.8 归属符号完整
  const checkAnchors = (code) => {
    for (const anchor of REQUIRED_ANCHORS) {
      assert.equal(code.includes(anchor), true, `Missing structural anchor: ${anchor}`);
    }
    const start68 = code.indexOf('// §6.8 Conversation Deliverables & ToolView');
    const start7 = code.indexOf('// §7 Workbench Root & Fallback Drawer');
    assert.ok(start68 >= 0 && start7 > start68, '§6.8 必须位于 §7 之前');
    const section68 = code.slice(start68, start7);
    for (const sym of ['forgeReqDeliverablesDefinition', 'ReqDeliverableTailCard', 'ReqDeliverToolRow']) {
      assert.equal(section68.includes(sym), true, `§6.8 区块缺少核心符号: ${sym}`);
    }
  };
  checkAnchors(source);

  // 变异测试：破坏锚点或符号归属必须失败
  const mutated = source.replace('// §4 Host Conversation Draft Bridge', '// broken');
  assert.throws(() => checkAnchors(mutated), /Missing structural anchor/);
  const mutatedSym = source.replace('function ReqDeliverToolRow(', 'function OtherRow(');
  assert.throws(() => checkAnchors(mutatedSym), /§6\.8 区块缺少核心符号/);

  // 绝不允许在客户端调用消息发送接口
  assert.equal(/\.submit\s*\(/u.test(source), false, 'client.js must never call submit()');
  assert.equal(/conversation\.send\s*\(/u.test(source), false, 'client.js must never call conversation.send()');

  // 产品红线：单入口极简弹窗（双业需模板 + 支持点击/拖拽选本地文件同步带入新会话）+ 禁自发消息 + 禁二期写入按钮
  assert.equal(source.includes('wb-one-sentence-btn'), false, '旧入口 wb-one-sentence-btn 应已合并移除');
  assert.equal(source.includes('wb-doc-clarify-btn'), false, '旧入口 wb-doc-clarify-btn 应已合并移除');
  assert.equal(source.includes('wb-clarify-file-dropzone'), true, '缺少本地文件拖拽/点选框 wb-clarify-file-dropzone');
  assert.equal(source.includes('wb-clarify-file-input'), true, '缺少本地文件选择控件 wb-clarify-file-input');
  assert.equal(source.includes('wb-req-clarify-btn'), true, '需求页签顶部应保留单入口 wb-req-clarify-btn');
  assert.equal(source.includes('wb-req-clarify-modal'), true, '缺少极简启动弹窗 wb-req-clarify-modal');
  assert.equal(source.includes('\u4fdd\u5b58\u81f3\u9700\u6c42\u7ba1\u7406\u5e73\u53f0'), false, '一期交付卡片不应暴露二期写入按钮');

  // 需求卡片保留左上角需求编号直跳链接，不再在右下角重复渲染 DOP ↗ 按钮
  assert.equal(source.includes('wb-open-req-portal'), false, '需求卡片右下角不应保留重复的 DOP 跳转按钮');
  assert.equal(source.includes('sanitizePortalHref(req.portalUrl)'), true, '需求卡片左上角编号仍应保留安全外链跳转');

  // UI 文案与 CSS hover 门禁：禁硬编码「原效」及禁止行业占位词，进展板悬停严格限定于 .heluo-wb-clickable:hover
  assert.equal(source.includes('\u793a\u4f8b\u94f6\u884c'), false, 'client.js 不得包含禁用行业占位词');
  assert.equal(source.includes('原效'), false, 'client.js 用户界面文案必须统一使用 DOP / brandStore 动态标签，严禁出现原效');
  for (const hoverCls of ['.heluo-wb-kpi-lite', '.heluo-wb-u-node', '.heluo-wb-rail-tile', '.heluo-wb-hl-item']) {
    const bareRe = new RegExp(`${hoverCls.replace('.', '\\.')}:hover\\b`, 'u');
    const safeRe = new RegExp(`${hoverCls.replace('.', '\\.')}\\.heluo-wb-clickable:hover\\b`, 'u');
    assert.equal(bareRe.test(source), false, `CSS 中 ${hoverCls} 不得使用裸 :hover`);
    assert.equal(safeRe.test(source), true, `CSS 中 ${hoverCls} 必须严格限定在 .heluo-wb-clickable:hover`);
  }
  assert.equal(/\.heluo-wb-inprog-pill(?:\.heluo-wb-clickable)?:hover\b/u.test(source), false, '进行中汇总胶囊不得定义悬停态');
  const extractRuleBody = (selectorRe) => source.match(new RegExp(`${selectorRe.source}\\s*\\{([^}]+)\\}`, 'u'))?.[1] ?? '';
  const uNodeLitBody = extractRuleBody(/\.heluo-wb-u-node\.lit/);
  const uNodeHoverBody = extractRuleBody(/\.heluo-wb-u-node\.heluo-wb-clickable:hover/);
  const opaqueMixRe = /(?:^|;)\s*background\s*:\s*color-mix\(\s*in srgb\s*,\s*var\(--wb-blue\)\s+\d+%\s*,\s*var\(--wb-surface\)\s*\)/u;
  assert.match(uNodeLitBody, opaqueMixRe, 'U 型流点亮节点必须使用基于 --wb-surface 的不透明实色背景以防透视');
  assert.doesNotMatch(uNodeLitBody, /(?:^|;)\s*background\s*:\s*var\(--wb-blue-soft\)\s*(?:;|$)/u);
  assert.match(uNodeHoverBody, opaqueMixRe, 'U 型流悬停节点必须使用基于 --wb-surface 的不透明实色背景以防透视');

  const btnPrimaryHoverBody = extractRuleBody(/\.heluo-wb-btn-sm\.solid:hover:not\(:disabled\)\s*,\s*\.heluo-wb-btn\.heluo-wb-btn-primary:hover:not\(:disabled\)\s*,\s*\.heluo-wb-btn-primary:hover:not\(:disabled\)/);
  assert.match(btnPrimaryHoverBody, /(?:^|;)\s*color\s*:\s*var\(--wb-on-primary\)/u, '主按钮悬停态必须显式声明对比前景色');
  const cfgSolidHoverBody = extractRuleBody(/\.heluo-wb-cfg-btn\.solid:hover:not\(:disabled\)/);
  assert.match(cfgSolidHoverBody, /(?:^|;)\s*color\s*:\s*var\(--dsw-alias-label-primary-foreground\)/u, '配置实心主按钮悬停态必须显式声明前景色');
  const dlvPrimaryHoverBody = extractRuleBody(/\.heluo-wb-dlv-btn\.primary:hover:not\(:disabled\)/);
  assert.match(dlvPrimaryHoverBody, /(?:^|;)\s*color\s*:\s*var\(--dsw-alias-label-primary-foreground\)/u, '交付卡片主按钮悬停态必须显式声明前景色');
  const progActiveHoverBody = extractRuleBody(/\.heluo-wb-prog-pill\.active:hover/);
  assert.match(progActiveHoverBody, /(?:^|;)\s*color\s*:\s*var\(--wb-on-primary\)/u, '进展板激活胶囊悬停态必须显式声明前景色');

  // 扫描包内全部源码与清单：严禁内置 Mock、分队开关、或非允许测试文件
  const filesToScan = [
    join(PKG_DIR, 'package.json'),
    join(PKG_DIR, 'cordis.patch.yml'),
    CLIENT_PATH,
    ...collectMjsFiles(join(PKG_DIR, 'src')),
  ];
  for (const file of filesToScan) {
    const content = readFileSync(file, 'utf8');
    const name = basename(file);
    assert.equal(/\/uam\/api\/group\/list/u.test(content), false, `Forbidden group API in ${file}`);
    assert.equal(/mock-provider/u.test(content), false, `Forbidden mock provider in ${file}`);
    if (name !== 'config.mjs') {
      assert.equal(/allowMock|authMode['"\s:=]+['"]mock['"]/u.test(content), false, `Forbidden mock logic in ${file}`);
    } else {
      assert.equal(/authMode\s*===\s*['"]mock['"]/u.test(content), false, `Forbidden mock branch in ${file}`);
    }
    if (name !== 'config.mjs' && name !== 'preferences.mjs') {
      assert.equal(/\bsquadId\b|\bactiveSquadId\b/u.test(content), false, `Forbidden squad state in ${file}`);
    }
  }
});

test('client.js sandbox execution: mounts right multi-tab when supported and falls back to drawer on baseline host', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const { plugin, openedUrls } = loadClientModule(source);

  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale']);

  // 场景 A：支持 sidebarRightTabs / sidebarRight
  const ctxA = createFakeClientContext({ withSidebarRight: true, withDraftFace: true });
  const mountedA = plugin.apply(ctxA);

  assert.equal(ctxA.registeredTabs.length, 1);
  assert.equal(ctxA.registeredTabs[0].kind, 'forge-devops-workbench');
  assert.equal(ctxA.registeredTabs[0].id, '@heluo/forge-plugin-devops-workbench');

  const slotNamesA = ctxA.registeredSlots.map((s) => s.meta.name);
  assert.ok(slotNamesA.includes('sidebar.footer.action'));
  assert.ok(slotNamesA.includes('shell.overlay'));
  assert.ok(slotNamesA.includes('sidebar.right.pane.tab'));
  assert.ok(slotNamesA.includes('sidebar.right.pane.tab.title'));

  // sidebar.right.pane.tab 的 inject 透传 sessionId
  const paneSlot = ctxA.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  assert.equal(typeof paneSlot.meta.inject, 'function');
  assert.deepEqual({ ...paneSlot.meta.inject('sess-42') }, { sessionId: 'sess-42' });

  // 触发左侧按钮点击 -> openTab('forge-devops-workbench')
  const entrySlot = ctxA.registeredSlots.find((s) => s.meta.name === 'sidebar.footer.action');
  const entryVdom = entrySlot.component({ wide: true });
  assert.equal(typeof entryVdom.props.onClick, 'function');
  const modeA = entryVdom.props.onClick();
  assert.equal(modeA, 'tab');
  assert.deepEqual(ctxA.openTabCalls, ['forge-devops-workbench']);
  assert.equal(mountedA.drawerStore.isOpen(), false);

  // 草稿写入桥：既兼容直接传入 ctxA，也验证 DSH 原生 conversation.input.for(binding.ctx)
  const bridgeA = plugin.resolveDraftBridge(ctxA, null);
  assert.equal(bridgeA.canWriteDraft, true);
  const writeOut = bridgeA.writeDraft('已确认提示词文本', 'replace');
  assert.equal(writeOut.ok, true);
  assert.deepEqual(ctxA.sessionInput.setDraftCalls, ['已确认提示词文本']);
  assert.equal(ctxA.sessionInput.focusCount, 1);

  const actxToken = { isSessionActx: true };
  let capturedDraft = '已有草稿';
  const dshDraftCalls = [];
  const bridgeDsh = plugin.resolveDraftBridge({
    ctx: ctxA,
    sessionId: 'sess-42',
    sessions: {
      binding(id) {
        assert.equal(id, 'sess-42');
        return { ctx: actxToken };
      },
    },
    conversation: {
      input: {
        for(actx) {
          assert.equal(actx, actxToken);
          return {
            state: { getSnapshot: () => ({ draft: capturedDraft }) },
            setDraft(txt) {
              capturedDraft = txt;
              dshDraftCalls.push(txt);
            },
            focus() {},
            notify() {},
          };
        },
      },
    },
  });
  assert.equal(bridgeDsh.canWriteDraft, true);
  assert.equal(bridgeDsh.writeDraft('追加提示词', 'append').ok, true);
  assert.equal(dshDraftCalls[0], '已有草稿\n\n追加提示词');

  // 外部浏览器弹出外链（允许 http/https，拒绝伪协议与含认证 URL）
  assert.equal(plugin.openExternalUrl('http://127.0.0.1:5610/dop/requirement/REQ-1'), true);
  assert.equal(plugin.openExternalUrl('javascript:alert(1)'), false);
  assert.equal(openedUrls.length, 1);
  assert.equal(openedUrls[0].url, 'http://127.0.0.1:5610/dop/requirement/REQ-1');
  assert.equal(openedUrls[0].target, '_blank');
  assert.equal(openedUrls[0].features, 'noopener,noreferrer');

  // 所有 effect 清理必须生效
  for (const disposer of ctxA.effects) {
    if (typeof disposer === 'function') disposer();
  }
  assert.ok(ctxA.registeredSlots.every((s) => s.disposed));

  // 场景 B：基线宿主不支持 sidebarRight
  const ctxB = createFakeClientContext({ withSidebarRight: false, withDraftFace: false });
  const mountedB = plugin.apply(ctxB);
  assert.equal(ctxB.registeredTabs.length, 0);
  const modeB = mountedB.openWorkbench();
  assert.equal(modeB, 'drawer');
  assert.equal(mountedB.drawerStore.isOpen(), true);

  // 场景 C：无草稿桥接口时优雅降级
  const bridgeB = plugin.resolveDraftBridge(ctxB, null);
  assert.equal(bridgeB.canWriteDraft, false);
  assert.deepEqual({ ...bridgeB.writeDraft('abc') }, { ok: false, target: 'unsupported' });
});

test('client.js 还原极简双色轻轨原型样式并严守零原型假数据红线', () => {
  const clientSource = readFileSync(CLIENT_PATH, 'utf8');
  assert.match(clientSource, /function DuotoneIcon\(/);
  for (const iconKey of ['alertTri', 'clock', 'searchDoc', 'inbox', 'clipboard', 'shield', 'gear', 'rocket', 'calendar', 'plane', 'flame', 'refresh', 'radio', 'folderProj', 'filePlus', 'compass', 'codeBox', 'flask', 'checkCircle', 'repeat', 'flag']) {
    assert.ok(clientSource.includes(`'${iconKey}'`), `缺少双色微图标 ${iconKey}`);
  }
  assert.ok(clientSource.includes('heluo-wb-u-212'), '缺少需求进展 2+1+2 U 型流');
  assert.ok(clientSource.includes('heluo-wb-s-333'), '缺少项目进展 3×3 蛇形 S 型流');
  for (const fullStage of ['新建', '需求分析', '立项申请', '项目规划', '设计开发', '系统测试', '验收测试', '回归测试', '投产实施']) {
    assert.ok(clientSource.includes(`'${fullStage}'`), `项目进展缺少完整阶段名: ${fullStage}`);
  }
  for (const abbrStage of ['需分', '设研', '系测', '验测', '回测']) {
    assert.equal(clientSource.includes(`'${abbrStage}'`), false, `项目进展不应再使用简写阶段名: ${abbrStage}`);
  }
  assert.ok(clientSource.includes('heluo-wb-u-rail'), '缺少 SVG U 型导轨');
  assert.ok(clientSource.includes('<polyline') || clientSource.includes("h('polyline'"), '缺少 SVG 流向箭头');
  assert.ok(clientSource.includes('heluo-wb-rail-5') && clientSource.includes('heluo-wb-hbar'), '缺少实施进展 5 列轻轨与故事健康度彩条');
  assert.ok(clientSource.includes('wb-prog-pill-') && clientSource.includes('wb-prog-collapse'), '缺少进展板切换胶囊或折叠开关');
  assert.ok(clientSource.includes('wb-top-loading-bar') && clientSource.includes('wb-req-loading-bar') && clientSource.includes('heluo-wb-dimmed'), '缺少统一 Loading 进度条与旧列表柔暗样式规范实现');
  assert.ok(clientSource.includes('wb-subtab-reqs') && clientSource.includes('wb-subtab-stories'), '缺少需求/用户故事分段子页签');
  assert.ok(clientSource.includes('heluo-wb-todo-capsule') && clientSource.includes('heluo-wb-todo-pop'), '缺少红色待办胶囊或悬浮浮层');
  assert.equal(existsSync(join(PKG_DIR, 'icon.svg')), true, '缺少玄螭中枢图标文件 icon.svg');
  assert.equal(
    Buffer.compare(
      readFileSync(join(PKG_DIR, 'icon.svg')),
      readFileSync(join(PKG_DIR, '..', '..', 'docs', 'assets', 'branding', 'cyber-long', 'components', 'forge-devops-workbench-symbol-on-light.svg')),
    ),
    0,
    'icon.svg 必须与品牌源文档 forge-devops-workbench-symbol.svg 逐字节一致',
  );
  assert.equal(existsSync(join(PKG_DIR, 'icon.png')), false, '插件包禁止包含二进制 icon.png');
  assert.equal(readdirSync(PKG_DIR).some((f) => f.toLowerCase().endsWith('.png')), false, '插件包根不得残留 .png 二进制文件');
  assert.match(clientSource, /function WorkbenchIcon\(/, '缺少侧栏小火箭矢量图标组件 WorkbenchIcon');
  assert.ok(clientSource.includes("'data-icon': 'rocket'"), 'WorkbenchIcon 应使用单色线框小火箭图标');
  assert.equal(clientSource.includes('linearGradient'), false, 'WorkbenchIcon 不应使用彩色渐变，应与同仓侧栏插件统一使用 currentColor 线框风格');
  assert.equal(clientSource.includes('#F97316'), false, 'client.js 不得残留旧版蓝橙火箭配色');
  assert.equal(clientSource.includes('data:image/png;base64,'), false, 'client.js 不得内嵌二进制 PNG Data URI');
  assert.ok(clientSource.includes('plugins.bundle.config'), '缺少插件详情页配置插槽');
  assert.ok(clientSource.includes('sidebar.panellist'), '缺少顶部侧栏 sidebar.panellist 插槽');
  assert.ok(clientSource.includes('wb-kpi-req-total'), '缺少需求进展 KPI 点击测试锚点');
  assert.ok(clientSource.includes('wb-connection-settings'), '缺少可视化连接配置表单测试锚点');
  assert.ok(clientSource.includes('wb-cfg-auth-readonly'), '缺少 IAM 只读认证方式说明栏');
  assert.equal(existsSync(join(PKG_DIR, 'docs', 'DETAIL.zh.md')), true, '缺少面向用户的详情文档 DETAIL.zh.md');
  assert.equal(existsSync(join(PKG_DIR, 'docs', 'DETAIL.en.md')), true, '缺少面向用户的英文详情文档 DETAIL.en.md');

  const zhLocale = JSON.parse(readFileSync(join(PKG_DIR, 'locale', 'zh.json'), 'utf8'));
  const enLocale = JSON.parse(readFileSync(join(PKG_DIR, 'locale', 'en.json'), 'utf8'));
  assert.equal(zhLocale.meta?.title, 'DOP 工作台');
  assert.equal(zhLocale.meta?.detail, 'docs/DETAIL.zh.md');
  for (const kw of ['需求', '项目', '研发', '测试', '交付', '洞察']) {
    assert.ok(zhLocale.meta?.description?.includes(kw), `meta.description 应包含全流程关键词: ${kw}`);
  }
  assert.equal(enLocale.meta?.title, 'DOP Workbench');
  assert.equal(enLocale.meta?.detail, 'docs/DETAIL.en.md');

  // 绝不带入内网/行业真实域名、分队硬编码或静态凭据字段
  for (const match of clientSource.matchAll(/https?:\/\/([A-Za-z0-9.-]+)/gu)) {
    const host = match[1].toLowerCase();
    assert.ok(
      host === '127.0.0.1' || host === 'localhost' || host === 'www.w3.org' || host.endsWith('.example'),
      `client.js 不允许包含非示例域名或内网主机：${host}`,
    );
  }
  for (const forbidden of [
    '智能工程分队',
    'squadId',
    'activeSquadId',
    'credentialRef',
    '静态凭据',
  ]) {
    assert.equal(clientSource.includes(forbidden), false, `禁止包含违禁词或静态凭据字段：${forbidden}`);
  }
});

test('client.js 场景 D（新版 DSH 含 layout 服务）：顶部小火箭唯一入口、插件配置槽及全屏页签切换防误弹抽屉', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const { plugin } = loadClientModule(source);

  const effects = [];
  const registeredSlots = [];
  const registeredTabs = [];
  const openTabCalls = [];
  const selectPanelCalls = [];
  const locales = new Map();
  const panelListeners = new Set();
  const mountedListeners = new Set();

  let activePanelId = 'plugins';
  let mountedSession = null;

  const layoutSvc = {
    panelInfo: {
      getSnapshot: () => ({ activePanelId }),
      subscribe(fn) {
        panelListeners.add(fn);
        return () => panelListeners.delete(fn);
      },
    },
    selectPanel(nextId) {
      if (
        nextId !== null
        && nextId !== 'plugins'
        && !registeredSlots.some((s) => s.meta.name === 'main' && s.meta.key === nextId && !s.disposed)
      ) {
        throw new Error(`layout.selectPanel: main panel "${nextId}" is not registered`);
      }
      selectPanelCalls.push(nextId);
      activePanelId = nextId;
      for (const fn of [...panelListeners]) fn();
    },
  };

  const ctxD = {
    slots: {
      inject(_slotName, regFactory) {
        const token = regFactory();
        return () => {
          if (typeof token === 'function') token();
        };
      },
      register(meta, component) {
        const rec = { meta, component, disposed: false };
        registeredSlots.push(rec);
        return () => {
          rec.disposed = true;
        };
      },
    },
    locale: {
      register(ns, bundle) {
        locales.set(ns, bundle);
        return () => locales.delete(ns);
      },
      bind(ns) {
        return (key) => locales.get(ns)?.zh?.[key] ?? key;
      },
    },
    effect(factory) {
      const disposer = factory();
      effects.push(disposer);
      return () => {
        if (typeof disposer === 'function') disposer();
      };
    },
    inject(deps, cb) {
      if (deps.includes('layout')) {
        const disposer = cb({ layout: layoutSvc });
        effects.push(disposer);
        return disposer;
      }
      if (deps.includes('sidebarRight') && deps.includes('sidebarRightTabs')) {
        const scope = {
          ...ctxD,
          sidebarRight: {
            mounted: {
              getSnapshot: () => mountedSession,
              subscribe(fn) {
                mountedListeners.add(fn);
                return () => mountedListeners.delete(fn);
              },
            },
            openTab(kind) {
              // 模拟全屏插件页时右侧栏尚未重新挂载会抛错
              if (activePanelId !== null || mountedSession === null) {
                throw new Error('sidebarRight not mounted');
              }
              openTabCalls.push(kind);
            },
          },
          sidebarRightTabs: {
            register(def) {
              registeredTabs.push(def);
              return () => {
                def.disposed = true;
              };
            },
          },
        };
        const disposer = cb(scope);
        effects.push(disposer);
        return disposer;
      }
      return () => {};
    },
  };

  const mountedD = plugin.apply(ctxD);

  // 验证注册了顶部 sidebar.panellist (order: 20) 与插件详情页配置插槽，且底部冗余入口被撤销
  const panelSlot = registeredSlots.find((s) => s.meta.name === 'sidebar.panellist' && !s.disposed);
  assert.ok(panelSlot, '新版 DSH 应注册 sidebar.panellist 顶部入口');
  assert.equal(panelSlot.meta.order, 20);
  assert.equal(panelSlot.meta.label(), 'DOP 工作台');
  // 渲染 WorkbenchIcon，应输出与同仓侧栏插件风格一致的 24x24 currentColor 线框小火箭且响应 size 参数
  const iconEl1 = panelSlot.component({ size: 16 });
  const iconEl2 = panelSlot.component({ size: 20 });
  const wb1 = iconEl1.children[0];
  const wb2 = iconEl2.children[0];
  const svg1 = wb1.type(wb1.props);
  const svg2 = wb2.type(wb2.props);
  assert.equal(svg1.type, 'svg');
  assert.equal(svg1.props.viewBox, '0 0 24 24');
  assert.equal(svg1.props.fill, 'none');
  assert.equal(svg1.props.stroke, 'currentColor');
  assert.equal(svg1.props['data-icon'], 'rocket');
  assert.equal(svg1.props.width, 16);
  assert.equal(svg2.props.width, 20);
  assert.equal(JSON.stringify(svg1).includes('linearGradient'), false, '侧栏小火箭图标不应使用彩色渐变');

  const activeFooterSlots = registeredSlots.filter((s) => s.meta.name === 'sidebar.footer.action' && !s.disposed);
  assert.equal(activeFooterSlots.length, 0, '具备顶部入口时不得保留底部重复入口');

  const cfgSlot = registeredSlots.find((s) => s.meta.name === 'plugins.bundle.config' && !s.disposed);
  assert.ok(cfgSlot, '应注册 plugins.bundle.config 插件配置槽');
  assert.equal(cfgSlot.meta.key, '@heluo/forge-plugin-devops-workbench');

  const mainSlot = registeredSlots.find((s) => s.meta.name === 'main' && s.meta.key === 'forge-devops-workbench' && !s.disposed);
  assert.ok(mainSlot, '应同步注册瞬态 main 槽位以通过 DSH LayoutController.selectPanel 校验');

  // 模拟从「插件」全屏页直接点击左侧「DOP 工作台」入口：
  // 1) 自动 selectPanel(null) 切回对话视图；
  // 2) 不立即误弹抽屉，而是等待 sidebarRight.mounted 通知后成功调用 openTab
  layoutSvc.selectPanel('forge-devops-workbench');
  assert.deepEqual(selectPanelCalls, ['forge-devops-workbench', null]);
  assert.equal(mountedD.drawerStore.isOpen(), false, '等待右侧栏挂载期间不得误弹抽屉');

  mountedSession = 'sess-after-switch';
  for (const fn of [...mountedListeners]) fn();

  assert.deepEqual(openTabCalls, ['forge-devops-workbench']);
  assert.equal(mountedD.drawerStore.isOpen(), false, '右侧多页签挂载后应保持关闭抽屉状态');

  for (const disposer of effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('client.js UI & i18n guard: no duplicate CFG_CSS style tag, nested locale parity, safe append reject, and friendly unauthorized view', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');

  // 1. CFG_CSS <style> id 仅在独立的 BundleConfigPanel 出现 1 次
  const cfgStyleMatches = source.match(/heluo-forge-devops-workbench-cfg-style/gu) ?? [];
  assert.equal(cfgStyleMatches.length, 1, 'WorkbenchRoot 与模态框不得重复注入 CFG_CSS style 标签');

  // 2. locale/zh.json 与 locale/en.json 运行期键结构严格同构
  const zhJson = JSON.parse(readFileSync(join(PKG_DIR, 'locale', 'zh.json'), 'utf8'));
  const enJson = JSON.parse(readFileSync(join(PKG_DIR, 'locale', 'en.json'), 'utf8'));
  for (const nsGroup of ['entry', 'banner', 'status', 'topbar']) {
    assert.deepEqual(Object.keys(zhJson[nsGroup]).sort(), Object.keys(enJson[nsGroup]).sort(), `locale ${nsGroup} 中英文键必须对齐`);
    for (const subKey of Object.keys(zhJson[nsGroup])) {
      assert.ok(source.includes(`${subKey}:`), `client.js 内联字典缺少键 ${nsGroup}.${subKey}`);
    }
  }

  // 3. resolveDraftBridge 缺少 state.getSnapshot 时禁止 append 静默覆盖
  const { plugin: bridgePlugin } = loadClientModule(source);
  const noSnapshotCalls = [];
  const bridgeNoSnap = bridgePlugin.resolveDraftBridge({
    ctx: {
      conversation: {
        input: {
          for: () => ({
            setDraft(v) {
              noSnapshotCalls.push(v);
            },
          }),
        },
      },
      sessions: { binding: () => ({ ctx: {} }) },
    },
    sessionId: 's-no-snap',
  });
  assert.equal(bridgeNoSnap.canWriteDraft, true);
  assert.equal(bridgeNoSnap.canAppendDraft, false);
  const appendRes = bridgeNoSnap.writeDraft('new prompt', 'append');
  assert.deepEqual({ ...appendRes }, { ok: false, target: 'append-unsupported' });
  assert.equal(noSnapshotCalls.length, 0, '不支持读取已有草稿时绝对不得调用 setDraft 覆盖');

  // 4. 验证 WorkbenchRoot 未登录 vs CONFIG_MISSING 状态渲染与「前往企业账号登录」跳转行为
  let mockBootstrapResponse = { ok: true, ready: false, reason: 'UNAUTHORIZED' };
  const stateSlots = [];
  const pendingEffects = [];
  let hookCursor = 0;

  const hooksRuntime = {
    useState(init) {
      const idx = hookCursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof init === 'function' ? init() : init;
      }
      const setState = (updater) => {
        stateSlots[idx] = typeof updater === 'function' ? updater(stateSlots[idx]) : updater;
      };
      return [stateSlots[idx], setState];
    },
    useRef(init) {
      const idx = hookCursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = { current: init };
      }
      return stateSlots[idx];
    },
    useEffect(fn) {
      pendingEffects.push(fn);
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
  };

  const { plugin: uiPlugin } = loadClientModule(source, {
    hooksRuntime,
    fetchImpl: async (url) => {
      assert.ok(url.includes('/bootstrap'));
      return {
        ok: true,
        status: 200,
        json: async () => mockBootstrapResponse,
      };
    },
  });

  const openSectionCalls = [];
  let mountedBodyFn = null;
  function buildUiCtx({ withSettings = true } = {}) {
    const fakeCtx = createFakeClientContext({ withSidebarRight: true, withDraftFace: false });
    if (withSettings) {
      fakeCtx.settings = {
        openSection(id) {
          openSectionCalls.push(id);
        },
      };
    }
    return fakeCtx;
  }

  function findByTestId(node, targetId) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findByTestId(item, targetId);
        if (hit) return hit;
      }
      return null;
    }
    if (node.props?.['data-testid'] === targetId) return node;
    if (typeof node.type === 'function') {
      return findByTestId(node.type(node.props ?? {}), targetId);
    }
    if (node.children) return findByTestId(node.children, targetId);
    return null;
  }

  const ctxWithSettings = buildUiCtx({ withSettings: true });
  uiPlugin.apply(ctxWithSettings);
  const tabSlot = ctxWithSettings.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  mountedBodyFn = tabSlot.component;

  function renderWorkbench(ctxObj) {
    hookCursor = 0;
    pendingEffects.length = 0;
    const bodyEl = mountedBodyFn({ sessionId: 's-1' });
    const rootTree = bodyEl.type({ ...bodyEl.props, ctx: ctxObj });
    // 只展开 TopBar 而不破坏其独立 hooks 槽：直接手动以局部游标展开 TopBar 与正文
    return rootTree;
  }

  function renderExpanded(ctxObj) {
    hookCursor = 0;
    pendingEffects.length = 0;
    const bodyEl = mountedBodyFn({ sessionId: 's-1' });
    return bodyEl.type({ ...bodyEl.props, ctx: ctxObj });
  }

  // 初次渲染触发 useEffect 拉取 bootstrap (UNAUTHORIZED)
  renderExpanded(ctxWithSettings);
  for (const eff of pendingEffects) eff();
  await new Promise((r) => setTimeout(r, 10));

  const treeUnauth = renderExpanded(ctxWithSettings);
  assert.equal(findByTestId(treeUnauth, 'wb-connection-settings'), null, '未登录态严禁平铺底层连接配置表单');
  assert.equal(findByTestId(treeUnauth, 'wb-todos-btn'), null, '未就绪态不显示待办 0 胶囊');
  assert.equal(findByTestId(treeUnauth, 'wb-customize-btn'), null, '未登录态不显示定制按钮');
  const goSignInBtn = findByTestId(treeUnauth, 'wb-goto-signin-btn');
  assert.ok(goSignInBtn, '未登录态应展示「前往企业账号登录」主按钮');
  assert.ok(findByTestId(treeUnauth, 'wb-refresh-status-btn'), '未登录态应展示「刷新状态」次按钮');

  // 点击主按钮应跳转设置 -> forge-iam
  goSignInBtn.props.onClick();
  assert.deepEqual(openSectionCalls, ['forge-iam']);

  // 无 settings 服务时点击主按钮应显示人工引导提示
  const ctxNoSettings = buildUiCtx({ withSettings: false });
  const treeNoSettings = renderExpanded(ctxNoSettings);
  const goBtnNoSvc = findByTestId(treeNoSettings, 'wb-goto-signin-btn');
  goBtnNoSvc.props.onClick();
  const treeWithGuide = renderExpanded(ctxNoSettings);
  assert.ok(findByTestId(treeWithGuide, 'wb-signin-manual-guide'), '不支持设置跳转时应展示人工登录路径引导');

  // 切换到 CONFIG_MISSING 态，应展示连接配置表单
  mockBootstrapResponse = { ok: true, ready: false, reason: 'CONFIG_MISSING' };
  const refreshBtn = findByTestId(treeWithGuide, 'wb-refresh-status-btn');
  await refreshBtn.props.onClick();
  const treeConfigMissing = renderExpanded(ctxWithSettings);
  assert.ok(findByTestId(treeConfigMissing, 'wb-connection-settings'), 'CONFIG_MISSING 态应展示连接配置表单');
  assert.ok(findByTestId(treeConfigMissing, 'wb-customize-btn'), 'CONFIG_MISSING 态保留定制入口');
});

test('波次 3：ReqClarifyModal 支持 2 份业务需求模板、点击/拖拽选本地文件、多源组合与「生成提示词」', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const slots = [];
  const effects = [];
  let cursor = 0;

  const hooksRuntime = {
    useState(init) {
      const idx = cursor++;
      if (!(idx in slots)) slots[idx] = typeof init === 'function' ? init() : init;
      return [slots[idx], (upd) => { slots[idx] = typeof upd === 'function' ? upd(slots[idx]) : upd; }];
    },
    useRef(init) {
      const idx = cursor++;
      if (!(idx in slots)) slots[idx] = { current: init };
      return slots[idx];
    },
    useEffect(fn) {
      effects.push(fn);
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
  };

  const fetchCalls = [];
  const { plugin } = loadClientModule(source, {
    hooksRuntime,
    fetchImpl: async (url) => {
      fetchCalls.push(url);
      if (url.includes('/templates')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            items: [
              { templateId: 'software-req-v1', name: 'XX项目_软件需求分析及设计说明书', isDefault: false },
              { templateId: 'business-req-initiation-v1.6', name: '（适用项目立项阶段）业务需求方案V1.6', isDefault: false },
              { templateId: 'business-req-v1.6', name: '（适用需求分析阶段）业务需求说明书V1.6', isDefault: true },
              { templateId: 'detail-design-v1', name: 'XX项目_详细设计说明书', isDefault: false },
            ],
          }),
        };
      }
      if (url.includes('/attachments')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            items: [{ attachmentId: 'att-uuid-1', fileName: '补充方案.docx' }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, items: [] }),
      };
    },
  });

  function findByTestId(node, targetId) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findByTestId(item, targetId);
        if (hit) return hit;
      }
      return null;
    }
    if (node.props?.['data-testid'] === targetId) return node;
    if (typeof node.type === 'function') return findByTestId(node.type(node.props ?? {}), targetId);
    if (node.children) return findByTestId(node.children, targetId);
    return null;
  }

  function findAllFileInputs(node, acc = []) {
    if (!node || typeof node !== 'object') return acc;
    if (Array.isArray(node)) {
      for (const item of node) findAllFileInputs(item, acc);
      return acc;
    }
    if (node.type === 'input' && node.props?.type === 'file') acc.push(node);
    if (node.children) findAllFileInputs(node.children, acc);
    return acc;
  }

  const builtCalls = [];
  const renderModal = (modalOverrides = {}) => {
    cursor = 0;
    effects.length = 0;
    return plugin.ReqClarifyModal({
      initialRequirements: [{ requirementId: 'req-uuid-1', requirementNo: 'REQ-MOCK-1009', requirementName: '跨境汇款优化' }],
      onClose: () => {},
      onBuildPrompt: async (payload, rawFiles, options) => { builtCalls.push({ payload, rawFiles, options }); },
      busy: false,
      ...modalOverrides,
    });
  };

  // filterBusinessReqTemplates 直接验证：纯非业需或空数组均自动回退内置 2 份业务需求模板
  const filteredOnlyNonBiz = plugin.filterBusinessReqTemplates([
    { templateId: 'software-req-x', name: 'XX项目_软件需求分析及设计说明书' },
    { templateId: 'detail-design-x', name: 'XX项目_详细设计说明书' },
  ]);
  assert.equal(filteredOnlyNonBiz.length, 2);
  assert.equal(filteredOnlyNonBiz[0].templateId, 'business-req-v1.6');
  assert.equal(filteredOnlyNonBiz[1].templateId, 'business-req-initiation-v1.6');

  const tree1 = renderModal();
  for (const eff of effects) eff();
  await new Promise((r) => setTimeout(r, 10));

  const tree2 = renderModal();
  assert.ok(findByTestId(tree2, 'wb-req-clarify-modal'));
  const tplSelect = findByTestId(tree2, 'wb-clarify-template-select');
  assert.ok(tplSelect);
  assert.equal(tplSelect.children.flat().length, 2, '前端防御过滤后模板下拉框应仅保留 2 个业务需求模板');
  assert.equal(tplSelect.children.flat()[0].props.value, 'business-req-v1.6', '需求分析阶段应排在首位');
  assert.equal(tplSelect.children.flat()[1].props.value, 'business-req-initiation-v1.6', '项目立项阶段应排在次位');
  assert.ok(findByTestId(tree2, 'wb-clarify-template-stage-hint'));
  assert.ok(findByTestId(tree2, 'wb-clarify-file-dropzone'));
  const newSessCheckbox = findByTestId(tree2, 'wb-clarify-new-session-checkbox');
  assert.ok(newSessCheckbox, '页脚应提供「开启新会话」复选框');
  assert.equal(newSessCheckbox.props.checked, true, '默认应勾选「开启新会话」');
  assert.equal(newSessCheckbox.props.disabled, false);
  const newSessTip = findByTestId(tree2, 'wb-clarify-new-session-tip');
  assert.ok(newSessTip, '「开启新会话」旁应提供小圆圈问号提示');
  assert.ok(String(newSessTip.props.title || '').includes('新会话'), '问号提示应解释推荐开启新会话原因');
  const fileInputs = findAllFileInputs(tree2);
  assert.equal(fileInputs.length, 1, '应提供 1 个隐藏原生 <input type="file"> 供点击弹窗选文件');
  assert.ok(fetchCalls.some((u) => u.includes('/templates')), '打开弹窗应加载模板列表');

  // 按钮文案简化为「生成提示词」
  const submitEmptyBtn = findByTestId(tree2, 'wb-clarify-submit-btn');
  assert.equal(submitEmptyBtn.children.flat().join(''), '生成提示词');

  // 1. 全空拦截提交
  await submitEmptyBtn.props.onClick();
  assert.equal(builtCalls.length, 0, '未填诉求、未选资料且未拖入本地文件时应阻止提交');

  // 2. 点击选文件 + 拖拽文件加入并验证移除/仅文件即可提交
  const mockLocalDoc = { name: '原型流程.pdf', size: 4096, lastModified: 1001, type: 'application/pdf' };
  const mockLocalPng = { name: '界面截图.png', size: 2048, lastModified: 1002, type: 'image/png' };
  fileInputs[0].props.onChange({ target: { files: [mockLocalDoc], value: 'fake' } });
  const treeDrop = renderModal();
  findByTestId(treeDrop, 'wb-clarify-file-dropzone').props.onDrop({
    preventDefault() {},
    stopPropagation() {},
    dataTransfer: { files: [mockLocalPng] },
  });
  const treeWithFiles = renderModal();
  const filesChipWrap = findByTestId(treeWithFiles, 'wb-clarify-local-files');
  assert.ok(filesChipWrap && filesChipWrap.children.flat().length === 2, '应展示已选/拖拽的 2 个本地文件芯片');

  // 仅本地文件（不填文字诉求、不选平台资料）即可合法提交
  await findByTestId(treeWithFiles, 'wb-clarify-submit-btn').props.onClick();
  assert.equal(builtCalls.length, 1);
  assert.equal(builtCalls[0].payload.localFiles.length, 2);
  assert.equal(builtCalls[0].payload.localFiles[0].name, '原型流程.pdf');
  assert.equal(builtCalls[0].rawFiles.length, 2);
  assert.strictEqual(builtCalls[0].rawFiles[1], mockLocalPng);
  assert.equal(builtCalls[0].options?.openNewSession, true);

  // 移除第 2 个本地文件 + 填写自由诉求 + 切换立项模板提交
  const removeBtn = findByTestId(treeWithFiles, 'wb-clarify-remove-file-btn');
  removeBtn.props.onClick({ stopPropagation() {} });
  findByTestId(treeWithFiles, 'wb-clarify-template-select').props.onChange({ target: { value: 'business-req-initiation-v1.6' } });
  findByTestId(treeWithFiles, 'wb-clarify-idea').props.onChange({ target: { value: '新建组织客户协同处理立项方案' } });
  const tree3 = renderModal();
  await findByTestId(tree3, 'wb-clarify-submit-btn').props.onClick();
  assert.equal(builtCalls.length, 2);
  assert.equal(builtCalls[1].payload.actionKey, 'req.clarify.start');
  assert.equal(builtCalls[1].payload.templateId, 'business-req-initiation-v1.6');
  assert.equal(builtCalls[1].payload.idea, '新建组织客户协同处理立项方案');
  assert.equal(builtCalls[1].payload.localFiles.length, 1);

  // 3. 切换到原效需求标签并勾选需求触发附件拉取与提交
  const reqTabBtn = findByTestId(tree3, 'wb-clarify-reftab-req');
  reqTabBtn.props.onClick();
  const tree4 = renderModal();
  function findCheckboxes(node, acc = []) {
    if (!node || typeof node !== 'object') return acc;
    if (Array.isArray(node)) {
      for (const item of node) findCheckboxes(item, acc);
      return acc;
    }
    if (node.type === 'input' && node.props?.type === 'checkbox') acc.push(node);
    if (node.children) findCheckboxes(node.children, acc);
    return acc;
  }
  const boxes1 = findCheckboxes(tree4);
  assert.ok(boxes1.length >= 1, '应展示预载的原效需求复选框');
  boxes1[0].props.onChange();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(fetchCalls.some((u) => u.includes('/requirements/req-uuid-1/attachments')), '勾选需求时应按需加载附件列表');

  const tree5 = renderModal();
  const boxes2 = findCheckboxes(tree5);
  assert.ok(boxes2.length >= 2, '加载附件后应显示附件复选框');
  boxes2[1].props.onChange();
  const tree5Updated = renderModal();
  // 取消勾选「开启新会话」，验证提交选项同步变为 openNewSession: false
  findByTestId(tree5Updated, 'wb-clarify-new-session-checkbox').props.onChange({ target: { checked: false } });
  const tree6 = renderModal();
  assert.equal(findByTestId(tree6, 'wb-clarify-new-session-checkbox').props.checked, false);
  await findByTestId(tree6, 'wb-clarify-submit-btn').props.onClick();
  assert.equal(builtCalls.length, 3);
  assert.equal(builtCalls[2].payload.requirements.length, 1);
  assert.equal(builtCalls[2].payload.requirements[0].attachments[0].attachmentId, 'att-uuid-1');
  assert.equal(builtCalls[2].options?.openNewSession, false);

  // 宿主不支持新建会话时，勾选框禁用且为未勾选
  const treeNoNewSess = renderModal({ canOpenNewSession: false });
  const disabledNewSessBox = findByTestId(treeNoNewSess, 'wb-clarify-new-session-checkbox');
  assert.equal(disabledNewSessBox.props.checked, false);
  assert.equal(disabledNewSessBox.props.disabled, true);
  void tree1;
});

test('resolveDraftBridge 支持通过 uiWorkspace.openWorkspace 新建会话写入提示词并挂载本地附件（绝不自动发送）', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const { plugin } = loadClientModule(source);

  const openCalls = [];
  const initCalls = [];
  const createDraftCalls = [];
  const addAttCalls = [];
  const notifyCalls = [];
  let focusCalls = 0;
  let sendCalls = 0;

  const newActx = { isNewSessionActx: true };
  const fakeFile = { name: '业务规则.docx', size: 1024 };
  const openedSessionCallbacks = [];

  const bridge = plugin.resolveDraftBridge({
    ctx: { get: () => null },
    sessionId: 'sess-old',
    onNewSessionOpened(sid) {
      openedSessionCallbacks.push(sid);
    },
    workspaces: {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          items: [
            { workspaceId: 'ws-alpha', sessionIds: ['sess-other'] },
            { workspaceId: 'ws-target', sessionIds: ['sess-old'] },
          ],
        }),
      },
    },
    sessions: {
      list: { getSnapshot: () => ({ phase: 'ready', byId: {} }) },
      binding(id) {
        return {
          ctx: id === 'sess-new-1' ? newActx : {},
          session: { getSnapshot: () => ({ subagent: null }) },
        };
      },
    },
    uiWorkspace: {
      async openWorkspace(wsId, beforeOpen) {
        openCalls.push(wsId);
        beforeOpen('sess-new-1');
      },
    },
    conversation: {
      send() {
        sendCalls += 1;
      },
      createDrafts(sid, files, ordinary) {
        createDraftCalls.push({ sid, files, ordinary });
        return files.map((f, i) => ({ id: `draft-${i}`, file: f }));
      },
      input: {
        requestDraftInitialization(binding, opts) {
          initCalls.push({ binding, opts });
          return 'applied';
        },
        for(actx) {
          assert.equal(actx, newActx);
          return {
            addAttachments(ids) {
              addAttCalls.push(ids);
              return true;
            },
            focus() {
              focusCalls += 1;
            },
            notify(level, msg) {
              notifyCalls.push({ level, msg });
            },
          };
        },
      },
    },
  });

  assert.equal(bridge.canOpenNewSession, true);
  assert.equal(bridge.canAttachFiles, true);

  const out = await bridge.writeDraftInNewSession('新会话澄清提示词正文', [fakeFile]);
  assert.equal(out.ok, true);
  assert.equal(out.target, 'new-session');
  assert.equal(out.sessionId, 'sess-new-1');
  assert.equal(out.attachedCount, 1);
  assert.equal(out.attachmentWarning, '');
  assert.deepEqual(openCalls, ['ws-target']);
  assert.equal(initCalls.length, 1);
  assert.deepEqual({ ...initCalls[0].opts }, { prompt: '新会话澄清提示词正文', whenDraftExists: 'replace' });
  assert.equal(createDraftCalls.length, 1);
  assert.equal(createDraftCalls[0].sid, 'sess-new-1');
  assert.equal(createDraftCalls[0].ordinary, true);
  assert.deepEqual(addAttCalls.map((a) => [...a]), [['draft-0']]);
  assert.equal(focusCalls, 1);
  assert.equal(notifyCalls.length, 0, '不得调用宿主 notify(info) 产生持久灰条');
  assert.equal(sendCalls, 0, '绝不允许自动发送新会话消息');
  assert.deepEqual(openedSessionCallbacks, ['sess-new-1'], '新建会话写入成功后应回调通知宿主保持右侧工作台开启');

  // 缺少 uiWorkspace 时安全报告不支持而不抛错
  const fallbackBridge = plugin.resolveDraftBridge({ ctx: {} });
  assert.equal(fallbackBridge.canOpenNewSession, false);
  const resUnsupported = await fallbackBridge.writeDraftInNewSession('abc', []);
  assert.deepEqual({ ...resUnsupported }, { ok: false, target: 'new-session-unsupported', attachedCount: 0, attachmentWarning: '' });
});

test('波次 3：§6.8 事件折叠器、turnTail 交付卡片、双通道下载与可选服务生命周期', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const injectedStyles = [];
  const fakeHead = { appendChild: (el) => injectedStyles.push(el) };
  const fakeAnchor = { clickCount: 0, href: '', download: '', style: {}, click() { this.clickCount += 1; }, remove() {} };
  const fakeDoc = {
    head: fakeHead,
    body: { appendChild() {} },
    getElementById: (id) => injectedStyles.find((s) => s.id === id) ?? null,
    createElement: (tag) => (tag === 'a' ? fakeAnchor : { id: '', textContent: '' }),
  };

  const hooksSlots = [];
  let hookIdx = 0;
  const hooksEffects = [];
  const hooksRuntime = {
    useState(init) {
      const idx = hookIdx++;
      if (!(idx in hooksSlots)) hooksSlots[idx] = typeof init === 'function' ? init() : init;
      return [hooksSlots[idx], (upd) => { hooksSlots[idx] = typeof upd === 'function' ? upd(hooksSlots[idx]) : upd; }];
    },
    useRef(init) {
      const idx = hookIdx++;
      if (!(idx in hooksSlots)) hooksSlots[idx] = { current: init };
      return hooksSlots[idx];
    },
    useEffect(fn) {
      hooksEffects.push(fn);
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
  };

  const httpDownloadCalls = [];
  const objectUrls = [];
  const SandboxURL = class extends URL {};
  SandboxURL.createObjectURL = () => {
    const u = 'blob:mock-1';
    objectUrls.push(u);
    return u;
  };
  SandboxURL.revokeObjectURL = () => {};

  const { plugin } = loadClientModule(source, {
    hooksRuntime,
    sandboxExtras: {
      document: fakeDoc,
      URL: SandboxURL,
    },
    fetchImpl: async (url, init) => {
      httpDownloadCalls.push({ url, init });
      return {
        ok: true,
        status: 200,
        headers: { get: () => "attachment; filename=\"doc.docx\"; filename*=UTF-8''doc.docx" },
        blob: async () => new Blob(['PK-DOCX-BYTES'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
      };
    },
  });

  // 1. 验证 apply() 注入 uiConversation / fileActions / remote:workspaceFiles 及完整清理
  const regEvents = [];
  const readBytesCalls = [];
  let activeWorkingDirHostSnapshot = null;
  const baseCtx = createFakeClientContext({ withSidebarRight: false, withDraftFace: false });
  const origInject = baseCtx.inject;
  const injectCleanupCalls = [];
  baseCtx.inject = (deps, cb) => {
    if (deps.includes('uiConversation')) {
      const d = cb({
        slots: baseCtx.slots,
        uiConversation: {
          events: {
            register(def) {
              regEvents.push(def);
              return () => { regEvents.length = 0; };
            },
          },
        },
      });
      injectCleanupCalls.push(d);
      return d;
    }
    if (deps.includes('conversation') && deps.includes('sessions')) {
      const d = cb({
        conversation: {},
        sessions: {
          binding(sid) {
            if (sid === 'sess-no-binding') return null;
            return {
              session: {
                projections: {
                  faceOf(faceName) {
                    assert.equal(faceName, 'workingDirectoryHost');
                    return {
                      getSnapshot: () => activeWorkingDirHostSnapshot,
                    };
                  },
                },
              },
            };
          },
        },
      });
      injectCleanupCalls.push(d);
      return d;
    }
    if (deps.includes('fileActions')) {
      const d = cb({ fileActions: { save: async () => ({ status: 'saved', path: 'C:/tmp/out.docx' }) } });
      injectCleanupCalls.push(d);
      return d;
    }
    if (deps.includes('remote:workspaceFiles')) {
      assert.equal(deps.includes('remote'), true, '严格注入：访问 scope.remote 必须同时声明 remote');
      const d = cb({
        remote: {
          workspaceFiles: {
            readBytes: async (sid, location, opts, sig) => {
              readBytesCalls.push({ sid, location, opts, sig });
              return { ok: true, value: { data: [80, 75] } };
            },
          },
        },
      });
      injectCleanupCalls.push(d);
      return d;
    }
    assert.equal(deps.includes('remote.workspaceFiles'), false, '不得再使用旧版点号关联服务键 remote.workspaceFiles');
    return origInject(deps, cb);
  };

  plugin.apply(baseCtx);
  assert.equal(regEvents.length, 1);
  assert.equal(regEvents[0].kind, 'forge-req-deliverables');
  const tailSlot = baseCtx.registeredSlots.find((s) => s.meta.name === 'conversation.chat.turnTail');
  assert.ok(tailSlot, '应注册 conversation.chat.turnTail 交付卡片');
  const toolSlot = baseCtx.registeredSlots.find((s) => s.meta.name === 'tool.call.toolview' && s.meta.key === 'forge_workbench_doc_deliver');
  assert.ok(toolSlot, '应注册 forge_workbench_doc_deliver 的 toolview 摘要');
  const renderToolSlot = baseCtx.registeredSlots.find((s) => s.meta.name === 'tool.call.toolview' && s.meta.key === 'forge_workbench_doc_render');
  assert.ok(renderToolSlot, '应注册 forge_workbench_doc_render 的 toolview 摘要');

  // 2. 驱动 forgeReqDeliverablesDefinition 状态折叠器（含去重、isError 忽略、其他工具忽略）
  const def = plugin.forgeReqDeliverablesDefinition;
  const mStart = def.match({ type: 'turn/start', data: { turn: 7 } });
  let state = def.start({}, { event: { type: 'turn/start', data: { turn: 7 } }, ...mStart });
  state = def.update({ state }, { event: { type: 'tool/call', data: { turn: 7, callId: 'c1', name: 'forge_workbench_kb_search' } } });
  state = def.update({ state }, { event: { type: 'tool/result', surfaceOp: 'append', data: { turn: 7, message: { source: { callId: 'c1' }, isError: false, content: [{ type: 'text', text: '{"ok":true}' }] } } } });
  assert.equal(state.deliveries.length, 0, '非交付工具结果不得触发交付卡片');

  state = def.update({ state }, { event: { type: 'tool/call', data: { turn: 7, callId: 'c2', name: 'forge_workbench_doc_deliver' } } });
  state = def.update({ state }, { event: { type: 'tool/result', surfaceOp: 'append', data: { turn: 7, message: { source: { callId: 'c2' }, isError: true, content: [{ type: 'text', text: '{"ok":false}' }] } } } });
  assert.equal(state.deliveries.length, 0, '失败的交付结果不得展示卡片');

  const sampleDelivery = {
    deliveryId: 'dlv_0123456789abcdef01234567',
    docTitle: '组织结算批量导出需求说明书',
    fileName: '组织结算批量导出需求说明书.docx',
    templateName: '业务需求说明书（V1.6）',
    docxPath: 'D:/workspace/doc.docx',
    byteSize: 36461,
    sectionCount: 41,
    reqCode: 'REQ-MOCK-1009',
    sourceRefs: ['REQ-MOCK-1009', '《结算参考规范》'],
  };
  state = def.update({ state }, { event: { type: 'tool/call', data: { turn: 7, callId: 'c3', name: 'forge_workbench_doc_deliver' } } });
  state = def.update({ state }, {
    event: {
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        turn: 7,
        message: { source: { callId: 'c3' }, isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: true, delivery: sampleDelivery }) }] },
      },
    },
  });
  const loc1 = def.buildLocationData({ state }, 'turn');
  const locSame = def.buildLocationData({ state }, 'turn', loc1);
  assert.equal(locSame, loc1, '状态未变时 buildLocationData 必须返回同一引用');
  assert.equal(loc1.value.deliveries.length, 1);

  // 分段草稿 stage="append" 中间结果不得提前生成空白交付卡片
  state = def.update({ state }, { event: { type: 'tool/call', data: { turn: 7, callId: 'c3-append', name: 'forge_workbench_doc_render' } } });
  state = def.update({ state }, {
    event: {
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        turn: 7,
        message: {
          source: { callId: 'c3-append' },
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ ok: true, stage: 'append', draftId: 'dft_1234567890abcdef', docTitle: '组织结算批量导出需求说明书', chunkIndex: 1, addedSections: 3, totalSections: 3 }) }],
        },
      },
    },
  });
  assert.equal(state.deliveries.length, 1, 'stage=append 不应新增交付卡片');

  // 同路径经 forge_workbench_doc_render 再次交付应同样覆盖去重
  const sampleDeliveryUpdated = { ...sampleDelivery, deliveryId: 'dlv_fedcba9876543210fedcba98', byteSize: 40000 };
  state = def.update({ state }, { event: { type: 'tool/call', data: { turn: 7, callId: 'c4', name: 'forge_workbench_doc_render' } } });
  state = def.update({ state }, {
    event: {
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        turn: 7,
        message: { source: { callId: 'c4' }, isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: true, delivery: sampleDeliveryUpdated }) }] },
      },
    },
  });
  assert.equal(state.deliveries.length, 1);
  assert.equal(state.deliveries[0].deliveryId, 'dlv_fedcba9876543210fedcba98');

  // 3. 渲染 turnTail 卡片：空 turn 返回 null；有交付则渲染两按钮并支持预览与单飞防重入下载
  const emptyTree = plugin.ReqDeliverableTailCard({ turn: { data: new Map() } });
  assert.equal(emptyTree, null);

  function findByTestId(node, targetId) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findByTestId(item, targetId);
        if (hit) return hit;
      }
      return null;
    }
    if (node.props?.['data-testid'] === targetId) return node;
    if (typeof node.type === 'function') return findByTestId(node.type(node.props ?? {}), targetId);
    if (node.children) return findByTestId(node.children, targetId);
    return null;
  }

  const openedFiles = [];
  const turnDataMap = new Map([[loc1.key, { deliveries: state.deliveries }]]);
  const renderCard = (overrideSvcs = null) => {
    hookIdx = 0;
    hooksEffects.length = 0;
    const boundEl = tailSlot.component({
      turn: { data: turnDataMap },
      sessionId: 'sess-1',
      openFile: (p) => openedFiles.push(p),
      ...(overrideSvcs ?? {}),
    });
    const innerEl = typeof boundEl?.type === 'function' ? boundEl.type(boundEl.props ?? {}) : boundEl;
    return typeof innerEl?.type === 'function' ? innerEl.type(innerEl.props ?? {}) : innerEl;
  };

  const cardTree = renderCard();
  for (const eff of hooksEffects) eff();
  assert.equal(injectedStyles.length, 1, '交付样式表应幂等注入 1 次');
  const dlvCss = String(injectedStyles[0]?.textContent ?? '');
  assert.ok(dlvCss.includes('min-width:200px;flex:1 1 200px'), '窄栏时标题容器不得退缩为 0px 挤扁文字');
  assert.ok(dlvCss.includes('max-width:100%;overflow:hidden;text-overflow:ellipsis'), '长模板徽标不得撑破卡片行宽');
  assert.ok(findByTestId(cardTree, 'wb-req-deliverable-card'));
  const cardText = JSON.stringify(cardTree);
  assert.equal(cardText.includes('\u4fdd\u5b58\u81f3\u9700\u6c42\u7ba1\u7406\u5e73\u53f0'), false);

  const previewBtn = findByTestId(cardTree, 'wb-dlv-preview-btn');
  previewBtn.props.onClick();
  assert.deepEqual(openedFiles, ['D:/workspace/doc.docx']);

  // 4. 下载通道 1（0.4 workspaceFiles.readBytes(sessionId, { path, hostId? }) + fileActions）与单飞防重入
  const dlBtn = findByTestId(cardTree, 'wb-dlv-download-btn');
  const pSlow1 = dlBtn.props.onClick();
  const pSlow2 = dlBtn.props.onClick();
  await Promise.all([pSlow1, pSlow2]);
  assert.equal(httpDownloadCalls.length, 0, '通道 1 成功时不应发 HTTP 兜底请求');
  assert.equal(readBytesCalls.length, 1, '单飞防重入下 readBytes 仅调用 1 次');
  assert.equal(readBytesCalls[0].sid, 'sess-1');
  assert.deepEqual({ ...readBytesCalls[0].location }, { path: 'D:/workspace/doc.docx' }, '本地会话不传 hostId');

  // 远程会话：workingDirectoryHost 快照非空时自动透传 hostId；无打开绑定时按本机处理
  activeWorkingDirHostSnapshot = { id: 'remote-ssh-01', cwd: '/remote/work' };
  const cardTreeRemote = renderCard();
  await findByTestId(cardTreeRemote, 'wb-dlv-download-btn').props.onClick();
  assert.equal(readBytesCalls.length, 2);
  assert.deepEqual(
    { ...readBytesCalls[1].location },
    { path: 'D:/workspace/doc.docx', hostId: 'remote-ssh-01' },
    '远程会话应透传 workingDirectoryHost.id 作为 hostId',
  );

  const cardTreeNoBind = renderCard({ sessionId: 'sess-no-binding' });
  await findByTestId(cardTreeNoBind, 'wb-dlv-download-btn').props.onClick();
  assert.equal(readBytesCalls.length, 3);
  assert.deepEqual({ ...readBytesCalls[2].location }, { path: 'D:/workspace/doc.docx' }, '缺少打开绑定时不得猜测 hostId');
  activeWorkingDirHostSnapshot = null;

  // isAbsoluteFilePath 校验：POSIX / Windows 盘符 / UNC 为 true，相对或畸形路径为 false
  assert.equal(plugin.isAbsoluteFilePath('/var/work/out.docx'), true);
  assert.equal(plugin.isAbsoluteFilePath('C:\\work\\out.docx'), true);
  assert.equal(plugin.isAbsoluteFilePath('D:/workspace/doc.docx'), true);
  assert.equal(plugin.isAbsoluteFilePath('\\\\filesrv\\share\\doc.docx'), true);
  assert.equal(plugin.isAbsoluteFilePath('//bad-posix'), false);
  assert.equal(plugin.isAbsoluteFilePath('relative/doc.docx'), false);
  assert.equal(plugin.isAbsoluteFilePath('./doc.docx'), false);
  assert.equal(plugin.isAbsoluteFilePath(''), false);

  // 非绝对路径直接跳过 RPC 走通道 2
  let relativeRpcCalled = false;
  const relRes = await plugin.downloadDeliverableFile({
    delivery: { ...state.deliveries[0], docxPath: 'relative/doc.docx' },
    sessionId: 'sess-1',
    workspaceFiles: { readBytes: async () => { relativeRpcCalled = true; return { ok: true, value: { data: [80, 75] } }; } },
    fileActions: { save: async () => ({ status: 'saved', path: '/tmp/rel.docx' }) },
  });
  assert.equal(relativeRpcCalled, false, '非绝对路径不得调用 workspaceFiles.readBytes');
  assert.equal(relRes.ok, true);
  assert.equal(relRes.channel, 'same-origin-http');
  assert.equal(httpDownloadCalls.length, 1);

  // 用户在 fileActions.save 中取消保存：返回 cancelled=true 且不降级通道 2
  const cancelRes = await plugin.downloadDeliverableFile({
    delivery: state.deliveries[0],
    sessionId: 'sess-1',
    workspaceFiles: { readBytes: async () => ({ ok: true, value: { data: [80, 75] } }) },
    fileActions: { save: async () => ({ status: 'cancelled' }) },
  });
  assert.deepEqual({ ...cancelRes }, { ok: false, cancelled: true, channel: 'workspace-file-actions' });
  assert.equal(httpDownloadCalls.length, 1, '用户取消保存不得触发通道 2 下载');

  // AbortError 原样抛出，不降级通道 2
  const abortErr = Object.assign(new Error('Aborted by caller'), { name: 'AbortError' });
  await assert.rejects(
    () => plugin.downloadDeliverableFile({
      delivery: state.deliveries[0],
      sessionId: 'sess-1',
      workspaceFiles: { readBytes: async () => { throw abortErr; } },
      fileActions: { save: async () => ({ status: 'saved' }) },
    }),
    (err) => err === abortErr,
  );
  assert.equal(httpDownloadCalls.length, 1, 'AbortError 不得降级触发通道 2 HTTP 下载');

  // 通道 1 失败降级通道 2（带 x-forge-workbench-request: 1）
  const fallbackRes = await plugin.downloadDeliverableFile({
    delivery: state.deliveries[0],
    sessionId: 'sess-1',
    workspaceFiles: { readBytes: async () => ({ ok: false, error: { message: 'RPC read denied' } }) },
    fileActions: null,
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.channel, 'same-origin-http');
  assert.equal(httpDownloadCalls.length, 2);
  assert.equal(httpDownloadCalls[1].init.headers['x-forge-workbench-request'], '1');
  assert.equal(fakeAnchor.clickCount, 1);
  assert.equal(objectUrls.length, 1);

  // 通道 1 与通道 2 同时失败时抛出保留双侧原因的汇总错误
  await assert.rejects(
    () => plugin.downloadDeliverableFile({
      delivery: state.deliveries[0],
      sessionId: 'sess-1',
      workspaceFiles: { readBytes: async () => ({ ok: false, error: { message: '远程主机离线' } }) },
      fileActions: { save: async () => ({ status: 'saved' }) },
      downloadBlob: async () => { throw new Error('HTTP 502 Bad Gateway'); },
    }),
    /工作区文件通道：远程主机离线；同源 HTTP 通道：HTTP 502 Bad Gateway/u,
  );

  // 显式传入 hostId: undefined（调用方已解析本机无远程 hostId）时不再二次调用 sessions.binding
  let bindingLookupCount = 0;
  const countingSessions = {
    binding: () => {
      bindingLookupCount += 1;
      return { session: { projections: { faceOf: () => ({ getSnapshot: () => null }) } } };
    },
  };
  const preResolvedHostId = plugin.resolveSessionHostId(countingSessions, 'sess-local-1');
  assert.equal(preResolvedHostId, undefined);
  assert.equal(bindingLookupCount, 1);
  const localOnceRes = await plugin.downloadDeliverableFile({
    delivery: state.deliveries[0],
    sessionId: 'sess-local-1',
    hostId: preResolvedHostId,
    sessions: countingSessions,
    workspaceFiles: { readBytes: async () => ({ ok: true, value: { data: [80, 75] } }) },
    fileActions: { save: async () => ({ status: 'saved', path: '/tmp/local.docx' }) },
  });
  assert.equal(localOnceRes.ok, true);
  assert.equal(bindingLookupCount, 1, '已显式传入 hostId: undefined 时不得二次调用 resolveSessionHostId');

  // 5. ReqDeliverToolRow 四态渲染验证
  hookIdx = 0;
  const rPrep = plugin.ReqDeliverToolRow({ phase: 'preparing' });
  assert.equal(rPrep.props['data-state'], 'preparing');
  hookIdx = 0;
  const rRun = plugin.ReqDeliverToolRow({ phase: 'started', block: { phase: 'start', callId: 'c3' } });
  assert.equal(rRun.props['data-state'], 'running');
  hookIdx = 0;
  const rErr = plugin.ReqDeliverToolRow({ phase: 'started', block: { kind: 'tool-result', isError: true, error: { message: '格式错误' }, content: [] } });
  assert.equal(rErr.props['data-state'], 'error');
  hookIdx = 0;
  const rOk = plugin.ReqDeliverToolRow({
    phase: 'started',
    block: { kind: 'tool-result', isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: true, delivery: state.deliveries[0] }) }] },
  });
  assert.equal(rOk.props['data-state'], 'ok');
  hookIdx = 0;
  const rAppend = plugin.ReqDeliverToolRow({
    phase: 'started',
    toolName: 'forge_workbench_doc_render',
    block: {
      kind: 'tool-result',
      isError: false,
      content: [{
        type: 'text',
        text: JSON.stringify({
          ok: true,
          stage: 'append',
          draftId: 'dft_1234567890abcdef',
          docTitle: '组织结算批量导出需求说明书',
          chunkIndex: 1,
          addedSections: 3,
          totalSections: 3,
        }),
      }],
    },
  });
  assert.equal(rAppend.props['data-state'], 'ok');
  assert.ok(JSON.stringify(rAppend).includes('已暂存文档草稿（第 1 批，+3 节，累计 3 节） · 《组织结算批量导出需求说明书》'));

  for (const fn of injectCleanupCalls) fn?.();
  assert.equal(regEvents.length, 0);
  assert.equal(tailSlot.disposed, true);
  assert.equal(toolSlot.disposed, true);
  assert.equal(renderToolSlot.disposed, true);
});

function createTreeHooksHarness() {
  const fiberMap = new Map();
  let activePath = 'root';
  let hookIndex = 0;
  let pendingEffects = [];

  function ensureFiber(path) {
    if (!fiberMap.has(path)) {
      fiberMap.set(path, { hooks: [], cleanups: [] });
    }
    return fiberMap.get(path);
  }

  const hooksRuntime = {
    useState(init) {
      const fiber = ensureFiber(activePath);
      const idx = hookIndex++;
      if (!(idx in fiber.hooks)) {
        fiber.hooks[idx] = typeof init === 'function' ? init() : init;
      }
      const setState = (upd) => {
        fiber.hooks[idx] = typeof upd === 'function' ? upd(fiber.hooks[idx]) : upd;
      };
      return [fiber.hooks[idx], setState];
    },
    useRef(init) {
      const fiber = ensureFiber(activePath);
      const idx = hookIndex++;
      if (!(idx in fiber.hooks)) {
        fiber.hooks[idx] = { current: init };
      }
      return fiber.hooks[idx];
    },
    useEffect(fn, deps) {
      const fiber = ensureFiber(activePath);
      const idx = hookIndex++;
      const prev = fiber.hooks[idx];
      const depsChanged = !prev || !Array.isArray(deps) || !Array.isArray(prev.deps)
        || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (depsChanged) {
        fiber.hooks[idx] = { deps: Array.isArray(deps) ? [...deps] : null };
        pendingEffects.push({ path: activePath, idx, fn });
      }
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn, deps) {
      const fiber = ensureFiber(activePath);
      const idx = hookIndex++;
      const prev = fiber.hooks[idx];
      if (
        prev
        && Array.isArray(deps)
        && Array.isArray(prev.deps)
        && deps.length === prev.deps.length
        && deps.every((d, i) => Object.is(d, prev.deps[i]))
      ) {
        return prev.value;
      }
      const value = fn();
      fiber.hooks[idx] = { deps: Array.isArray(deps) ? [...deps] : null, value };
      return value;
    },
  };

  function expandElement(el, path, visitedPaths) {
    if (el == null || typeof el === 'boolean' || typeof el === 'string' || typeof el === 'number') {
      return el;
    }
    if (Array.isArray(el)) {
      return el.map((child, idx) => expandElement(child, `${path}.${idx}`, visitedPaths));
    }
    if (typeof el.type === 'function') {
      const compName = el.type.name || 'Comp';
      const nextPath = `${path}/${compName}`;
      visitedPaths.add(nextPath);
      activePath = nextPath;
      hookIndex = 0;
      const rendered = el.type(el.props ?? {});
      return expandElement(rendered, nextPath, visitedPaths);
    }
    const nextChildren = Array.isArray(el.children)
      ? el.children.map((c, idx) => expandElement(c, `${path}.${idx}`, visitedPaths))
      : [];
    return { ...el, children: nextChildren };
  }

  function renderTree(rootEl) {
    pendingEffects = [];
    const visitedPaths = new Set();
    const expanded = expandElement(rootEl, 'root', visitedPaths);
    for (const [path, fiber] of [...fiberMap.entries()]) {
      if (!visitedPaths.has(path)) {
        for (const cleanup of fiber.cleanups) {
          if (typeof cleanup === 'function') cleanup();
        }
        fiberMap.delete(path);
      }
    }
    for (const eff of pendingEffects) {
      const fiber = fiberMap.get(eff.path);
      if (!fiber) continue;
      const prevCleanup = fiber.cleanups[eff.idx];
      if (typeof prevCleanup === 'function') prevCleanup();
      fiber.cleanups[eff.idx] = eff.fn();
    }
    return expanded;
  }

  function unmountAll() {
    for (const fiber of fiberMap.values()) {
      for (const cleanup of fiber.cleanups) {
        if (typeof cleanup === 'function') cleanup();
      }
    }
    fiberMap.clear();
  }

  return { hooksRuntime, renderTree, unmountAll };
}

function findNodeByTestId(node, targetId) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findNodeByTestId(item, targetId);
      if (hit) return hit;
    }
    return null;
  }
  if (node.props?.['data-testid'] === targetId) return node;
  if (node.children) return findNodeByTestId(node.children, targetId);
  return null;
}

test('点击「生成提示词」一步直达写入新/当前会话草稿箱，不再跳转二次确认页（仅失败时兜底打开）', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();

  const workspaceItems = [{ workspaceId: 'ws-main', sessionIds: ['sess-1'] }];
  const openCalls = [];
  const initCalls = [];
  const draftCalls = [];
  const notifyCalls = [];
  let sendCalls = 0;
  let buildPromptCount = 0;

  let mountedSession = 'sess-1';
  const openTabCalls = [];

  const { plugin } = loadClientModule(source, {
    hooksRuntime: treeHarness.hooksRuntime,
    fetchImpl: async (url) => {
      if (url.includes('/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            ready: true,
            preferences: {
              rolePreset: 'req_mgr',
              visibleBoards: ['requirement'],
              boardOrder: ['requirement'],
              visibleDomains: ['requirement'],
              domainOrder: ['requirement'],
            },
          }),
        };
      }
      if (url.includes('/summary')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, boards: {}, todos: {} }) };
      }
      if (url.includes('/requirements')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, requirements: { items: [], totalItems: 0 }, stories: { items: [], totalItems: 0 } }) };
      }
      if (url.includes('/templates')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            items: [
              { templateId: 'business-req-v1.6', name: '（适用需求分析阶段）业务需求说明书V1.6', isDefault: true },
              { templateId: 'business-req-initiation-v1.6', name: '（适用项目立项阶段）业务需求方案V1.6', isDefault: false },
            ],
          }),
        };
      }
      if (url.includes('/docgen/sessions') && !url.includes('/outline')) {
        buildPromptCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            items: [],
            activeSession: null,
            session: {
              sessionId: `dg_mock_${buildPromptCount}`,
              docTitle: '业务需求说明书',
              templateId: 'business-req-v1.6',
              phase: 'define',
              outline: [{ id: 'sec-1', level: 1, heading: '1 业务理解与背景目标', guidance: '' }],
              chapters: [{ id: 'sec-1', level: 1, heading: '1 业务理解与背景目标', status: 'pending', wordCount: 0, paragraphs: [] }],
              progress: {
                phase: 'define',
                phaseIndex: 1,
                totalPhases: 4,
                percent: 10,
                stepLabel: '已创建业务需求会话',
                completedChapters: 0,
                totalChapters: 1,
                elapsedMs: 1000,
                estimatedRemainingMs: 18000,
                startedAtMs: Date.now() - 1000,
              },
            },
            launchPrompt: `生成的业务需求工作区提示词 #${buildPromptCount}`,
          }),
        };
      }
      if (url.includes('/prompt/build')) {
        buildPromptCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            prompt: `生成的澄清提示词 #${buildPromptCount}`,
            meta: { title: '需求澄清与编写', sourceSummary: '自由诉求' },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  const ctx = createFakeClientContext({ withSidebarRight: false, withDraftFace: false });
  const origInject = ctx.inject;
  ctx.inject = (deps, cb) => {
    if (deps.includes('sidebarRight') && deps.includes('sidebarRightTabs')) {
      return cb({
        ...ctx,
        sidebarRight: {
          mounted: { getSnapshot: () => mountedSession, subscribe: () => () => {} },
          openTab(kind) { openTabCalls.push({ sessionId: mountedSession, kind }); },
        },
        sidebarRightTabs: { register: () => () => {} },
      });
    }
    if (deps.includes('uiWorkspace')) {
      return cb({
        uiWorkspace: {
          async openWorkspace(wsId, beforeOpen) {
            openCalls.push(wsId);
            mountedSession = 'sess-new-direct';
            beforeOpen('sess-new-direct');
          },
        },
      });
    }
    if (deps.includes('workspaces')) {
      return cb({
        workspaces: {
          list: { getSnapshot: () => ({ phase: 'ready', items: workspaceItems }) },
        },
      });
    }
    if (deps.includes('conversation') && deps.includes('sessions')) {
      return cb({
        sessions: {
          list: { getSnapshot: () => ({ phase: 'ready', byId: {} }) },
          binding: (sid) => ({ ctx: { sid }, session: { getSnapshot: () => ({ subagent: null }) } }),
        },
        conversation: {
          send() { sendCalls += 1; },
          input: {
            requestDraftInitialization(binding, opts) {
              initCalls.push({ sid: binding.ctx.sid, opts });
              return 'applied';
            },
            for(actx) {
              return {
                setDraft(text) { draftCalls.push({ sid: actx.sid, text }); },
                focus() {},
                notify(level, msg) { notifyCalls.push({ level, msg }); },
              };
            },
          },
        },
      });
    }
    return origInject(deps, cb);
  };

  plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  assert.ok(tabSlot);

  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: mountedSession }));

  // 首轮加载完成
  rerender();
  await new Promise((r) => setTimeout(r, 15));
  let tree = rerender();

  // 1. 「智能生成业需文档」科技感按钮位于「上传文档」左侧 -> 点击自动收起上方进展板并打开右侧工作区 -> 一步直达新会话后默认保持工作区展开并展示待发送引导
  const clarifyBtn = findNodeByTestId(tree, 'wb-req-clarify-btn');
  assert.ok(clarifyBtn && String(clarifyBtn.props.className).includes('heluo-wb-ai-tech-btn'), '入口按钮应带科技感样式类');
  const treeStr = JSON.stringify(tree);
  assert.ok(
    treeStr.indexOf('wb-req-clarify-btn') < treeStr.indexOf('wb-mydoc-upload-btn'),
    '「智能生成业需文档」按钮应位于「上传文档」左侧',
  );
  clarifyBtn.props.onClick();
  tree = rerender();
  await new Promise((r) => setTimeout(r, 15));
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-req-clarify-modal'), null, '旧澄清弹窗应保持代码级静默');
  assert.ok(findNodeByTestId(tree, 'wb-docgen-workspace'), '点击入口应直接展开右侧业务需求文档工作区');
  assert.equal(findNodeByTestId(tree, 'wb-prog-collapse').children.join(''), '展开 ▾', '进入文档工作区应自动收起顶部进展看板');
  findNodeByTestId(tree, 'wb-docgen-theme-input').props.onChange({ target: { value: '一步直达新会话诉求' } });
  tree = rerender();
  await findNodeByTestId(tree, 'wb-docgen-start-btn').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-awaiting-send'), '写入左侧草稿箱后应展示待发送引导提示条');

  assert.equal(findNodeByTestId(tree, 'wb-copy-prompt-btn'), null, '一步直达成功后不得弹出二次确认弹窗');
  assert.equal(findNodeByTestId(tree, 'wb-deliver-new-session-btn'), null);
  assert.deepEqual(openCalls, ['ws-main']);
  assert.equal(initCalls.length, 1);
  assert.equal(initCalls[0].sid, 'sess-new-direct');
  assert.ok(openTabCalls.some((c) => c.sessionId === 'sess-new-direct' && c.kind === 'forge-devops-workbench'));
  assert.equal(notifyCalls.length, 0, '新会话写入不得触发宿主 notify(info) 持久灰条');
  assert.equal(sendCalls, 0);

  // 2. 切回定义页签 -> 取消勾选「开启新会话」-> 一步直达写入当前会话草稿箱，仍不跳二次确认页
  findNodeByTestId(tree, 'wb-docgen-step-define').props.onClick();
  tree = rerender();
  const newSessCheckbox = (() => {
    const walk = (n) => {
      if (!n || typeof n !== 'object') return null;
      if (Array.isArray(n)) {
        for (const c of n) { const r = walk(c); if (r) return r; }
        return null;
      }
      if (n.type === 'input' && n.props?.type === 'checkbox') return n;
      return n.children ? walk(n.children) : null;
    };
    return walk(findNodeByTestId(tree, 'wb-docgen-panel-define'));
  })();
  assert.ok(newSessCheckbox);
  newSessCheckbox.props.onChange({ target: { checked: false } });
  findNodeByTestId(tree, 'wb-docgen-theme-input').props.onChange({ target: { value: '写入当前会话诉求' } });
  tree = rerender();
  await findNodeByTestId(tree, 'wb-docgen-start-btn').props.onClick();
  tree = rerender();

  assert.equal(findNodeByTestId(tree, 'wb-copy-prompt-btn'), null, '写入当前会话后同样不应弹出二次确认页');
  assert.equal(draftCalls.length, 1);
  assert.equal(draftCalls[0].sid, 'sess-new-direct');
  assert.equal(notifyCalls.length, 0, '当前会话写入不得触发宿主 notify(info) 持久灰条');
  assert.equal(sendCalls, 0);

  // 3. 工作区缺失导致新会话写入失败时，安全回退到二次确认弹窗供复制兜底
  workspaceItems.length = 0;
  findNodeByTestId(tree, 'wb-docgen-step-define').props.onClick();
  tree = rerender();
  const newSessCheckbox2 = (() => {
    const walk = (n) => {
      if (!n || typeof n !== 'object') return null;
      if (Array.isArray(n)) {
        for (const c of n) { const r = walk(c); if (r) return r; }
        return null;
      }
      if (n.type === 'input' && n.props?.type === 'checkbox') return n;
      return n.children ? walk(n.children) : null;
    };
    return walk(findNodeByTestId(tree, 'wb-docgen-panel-define'));
  })();
  newSessCheckbox2.props.onChange({ target: { checked: true } });
  findNodeByTestId(tree, 'wb-docgen-theme-input').props.onChange({ target: { value: '失败回退测试' } });
  tree = rerender();
  await findNodeByTestId(tree, 'wb-docgen-start-btn').props.onClick();
  tree = rerender();

  assert.ok(findNodeByTestId(tree, 'wb-copy-prompt-btn'), '直写失败时应安全回退二次确认弹窗提供复制能力');
  treeHarness.unmountAll();
});

test('新会话自动保持右侧 DOP 工作台开启：+ 新会话跟随、延迟 adopt 重试、尊重同会话主动关闭', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();
  const { plugin } = loadClientModule(source, {
    hooksRuntime: treeHarness.hooksRuntime,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, ready: false, reason: 'UNAUTHORIZED' }) }),
  });

  let mountedSession = 'sess-1';
  let expanded = true;
  let adoptRejectRemaining = 0;
  const mountedListeners = new Set();
  const tabsBySession = new Map([
    ['sess-1', [{ kind: 'forge-devops-workbench' }]],
    ['sess-2', []],
    ['sess-3', []],
    ['sess-history', [{ kind: 'preview-doc' }]],
    ['sess-4', []],
  ]);
  const openTabCalls = [];

  const ctx = createFakeClientContext({ withSidebarRight: false, withDraftFace: false });
  const origInject = ctx.inject;
  ctx.inject = (deps, cb) => {
    if (deps.includes('sidebarRight') && deps.includes('sidebarRightTabs')) {
      return cb({
        ...ctx,
        sidebarRight: {
          mounted: {
            getSnapshot: () => mountedSession,
            subscribe(fn) {
              mountedListeners.add(fn);
              return () => mountedListeners.delete(fn);
            },
          },
          isExpanded: () => expanded,
          tabsIn: (sid) => tabsBySession.get(sid) || [],
          active: () => (tabsBySession.get(mountedSession) || []).find((t) => t.kind === 'forge-devops-workbench') ?? null,
          openTab(kind) {
            if (adoptRejectRemaining > 0) {
              adoptRejectRemaining -= 1;
              throw new Error('store not adopted');
            }
            openTabCalls.push({ sessionId: mountedSession, kind });
            const arr = tabsBySession.get(mountedSession) || [];
            if (!arr.some((t) => t.kind === kind)) {
              arr.push({ kind });
              tabsBySession.set(mountedSession, arr);
            }
          },
        },
        sidebarRightTabs: { register: () => () => {} },
      });
    }
    return origInject(deps, cb);
  };

  const mounted = plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  assert.ok(tabSlot);

  // 先在 sess-1 渲染工作台
  treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-1' }));

  const switchSession = (nextSid) => {
    mountedSession = nextSid;
    for (const fn of [...mountedListeners]) fn();
  };

  // 场景 1：点击 + 新会话切到空白 sess-2 -> 自动保持打开工作台，且不误弹抽屉
  switchSession('sess-2');
  assert.deepEqual(openTabCalls, [{ sessionId: 'sess-2', kind: 'forge-devops-workbench' }]);
  assert.equal(mounted.drawerStore.isOpen(), false);
  treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-2' }));

  // 场景 2：切到 sess-3 时前两次 openTab 抛尚未 adopt 错误 -> 短重试自动成功且不误弹抽屉
  adoptRejectRemaining = 2;
  switchSession('sess-3');
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(openTabCalls, [
    { sessionId: 'sess-2', kind: 'forge-devops-workbench' },
    { sessionId: 'sess-3', kind: 'forge-devops-workbench' },
  ]);
  assert.equal(mounted.drawerStore.isOpen(), false);
  treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-3' }));

  // 场景 3：切到已有其他右侧页签的历史会话 sess-history -> 不强行插入工作台
  switchSession('sess-history');
  assert.equal(openTabCalls.length, 2);

  // 场景 4：回到 sess-3，用户在同会话主动关闭工作台页签（同会话 unmount 且 tabsIn 清空）后再切空白新会话 sess-4 -> 不强弹
  switchSession('sess-3');
  treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-3' }));
  tabsBySession.set('sess-3', []);
  expanded = false;
  treeHarness.unmountAll();
  expanded = true;
  switchSession('sess-4');
  assert.equal(openTabCalls.length, 2, '用户同会话主动关闭工作台后切新会话不应再强制弹出');
  assert.equal(mounted.drawerStore.isOpen(), false);

  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('TopBar 分队选择、进展板悬停收敛、动态 brandStore 与无 URL 静态 KPI 门禁', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();
  const savedPrefs = [];

  const mockBoot = {
    ok: true,
    ready: true,
    isLoopbackEndpoint: false,
    profile: {
      loginCode: '000001',
      name: '示例用户1',
      defaultTeamId: 'team-mock-001',
      teams: [
        { id: 'team-mock-001', name: '示例分队1（研发一组）', parentId: 'grp-1', parentName: '示例研发小组', preferred: true, belongTo: true },
        { id: 'team-mock-002', name: '示例分队2（开发二组）', parentId: 'grp-2', parentName: '示例开发小组', preferred: false, belongTo: false },
      ],
    },
    activeTeam: { id: 'team-mock-001', name: '示例分队1（研发一组）' },
    brand: {
      orgShortName: '动态企业',
      uiLabels: { workbenchTitle: '动态工作台', dopPlatformName: '动态DOP', rdpPlatformName: '动态RDP' },
    },
    preferences: {
      rolePreset: 'req_mgr',
      visibleBoards: ['requirement'],
      boardOrder: ['requirement'],
      visibleDomains: ['requirement'],
      domainOrder: ['requirement'],
      activeTeamId: '',
    },
  };

  const mockSummary = {
    ok: true,
    todos: { totalCount: 1, categories: {} },
    boards: {
      requirement: {
        progress: { total: 10, unAnalyzedCount: 1, notAcceptedCount: 0, notCompleteAcceptanceCount: 0, averageAcceptDays: 2, averageAnalyzeDays: 4 },
        inProgress: { progressTotal: 5, pending: 1, accepted: 2, reviewed: 1, inOperation: 1, released: 0 },
        links: {
          total: '',
          abnormal: '',
          avgAccept: '',
          avgAnalyze: '',
          inProgress: 'https://dop.corp.example/dop/asd/listmode?stageId=inProgress',
          pending: '',
          accepted: 'https://dop.corp.example/dop/asd/listmode?stageId=accepted',
        },
        errors: [],
      },
    },
  };

  const { plugin } = loadClientModule(source, {
    hooksRuntime: treeHarness.hooksRuntime,
    fetchImpl: async (url, init) => {
      if (url.includes('/bootstrap')) {
        return { ok: true, status: 200, json: async () => mockBoot };
      }
      if (url.includes('/summary')) {
        return { ok: true, status: 200, json: async () => mockSummary };
      }
      if (url.includes('/requirements')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, requirements: { items: [] }, stories: { items: [] } }) };
      }
      if (url.includes('/preferences') && init?.method === 'PUT') {
        const body = JSON.parse(init.body);
        savedPrefs.push(body);
        mockBoot.preferences = { ...mockBoot.preferences, ...body };
        if (typeof body.activeTeamId === 'string' && body.activeTeamId) {
          const hit = mockBoot.profile.teams.find((t) => t.id === body.activeTeamId);
          if (hit) mockBoot.activeTeam = { id: hit.id, name: hit.name };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, preferences: mockBoot.preferences }) };
      }
      if (url.includes('/docgen/sessions')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            items: [],
            activeSession: null,
            session: {
              sessionId: 'dg_brand_1',
              revisionSeq: 1,
              docTitle: '动态品牌测试文档',
              templateId: 'business-req-v1.6',
              phase: 'draft',
              analysisReady: true,
              outlineReady: true,
              analysisSections: [{ id: 'a1', level: 1, heading: '1 业务理解', paragraphs: ['说明'] }],
              outline: [{ id: 's1', level: 1, heading: '1 业务理解', guidance: '说明' }],
              chapters: [],
              pendingRevisions: {},
              egmReview: { status: 'idle', outlineStatus: 'idle', findingsSummary: '' },
              progress: {
                phase: 'draft',
                phaseIndex: 4,
                totalPhases: 4,
                activityState: 'idle',
                percent: 50,
                completedChapters: 0,
                totalChapters: 0,
                elapsedMs: 0,
                estimatedRemainingMs: 0,
              },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, items: [] }) };
    },
  });

  // 默认 brandStore 文案检查
  assert.deepEqual({ ...plugin.brandStore.get() }, {
    workbenchTitle: 'DOP 工作台',
    dopPlatformName: 'DOP',
    rdpPlatformName: 'RDP',
  });

  const ctx = createFakeClientContext({ withSidebarRight: true, withDraftFace: false });
  plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-brand-1' }));

  rerender();
  await new Promise((r) => setTimeout(r, 20));
  let tree = rerender();

  // 1. brandStore 动态跟随 bootstrap.brand.uiLabels 更新
  assert.deepEqual({ ...plugin.brandStore.get() }, {
    workbenchTitle: '动态工作台',
    dopPlatformName: '动态DOP',
    rdpPlatformName: '动态RDP',
  });

  // 2. TopBar 分队选择器默认选中 defaultTeamId，展开后展示默认/归属徽标与所属小组，并持久化 activeTeamId
  const teamSelect = findNodeByTestId(tree, 'wb-team-select');
  assert.ok(teamSelect, '存在分队时必须渲染 TopBar 分队下拉框 wb-team-select');
  assert.equal(teamSelect.props['data-value'], 'team-mock-001');
  assert.ok(JSON.stringify(teamSelect).includes('示例分队1（研发一组）'));
  teamSelect.props.onClick();
  tree = rerender();
  const teamDropdown = findNodeByTestId(tree, 'wb-team-dropdown');
  assert.ok(teamDropdown, '点击分队按钮后必须展开自定义分队下拉面板 wb-team-dropdown');
  const opt1 = findNodeByTestId(tree, 'wb-team-option-team-mock-001');
  const opt2 = findNodeByTestId(tree, 'wb-team-option-team-mock-002');
  assert.ok(opt1 && opt2);
  const opt1Text = JSON.stringify(opt1);
  const opt2Text = JSON.stringify(opt2);
  assert.ok(opt1Text.includes('默认'), 'preferred=true 的分队必须渲染「默认」徽标');
  assert.ok(opt1Text.includes('归属'), 'belongTo=true 的分队必须渲染「归属」徽标');
  assert.ok(opt1Text.includes('示例研发小组'), '存在 parentName 时必须展示所属小组');
  assert.equal(opt2Text.includes('默认'), false, '普通分队不得显示「默认」徽标');
  assert.equal(opt2Text.includes('归属'), false, '普通分队不得显示「归属」徽标');
  assert.ok(opt2Text.includes('示例开发小组'));
  opt2.props.onClick();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(savedPrefs, [{ activeTeamId: 'team-mock-002' }]);
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-team-select').props['data-value'], 'team-mock-002');
  assert.equal(findNodeByTestId(tree, 'wb-team-dropdown'), null, '选中分队后下拉面板应收起');

  // 3. 非可点击 KPI 与进行中胶囊均不带 heluo-wb-clickable 且无 title/onClick；5 阶段节点（如已受理）仍带 heluo-wb-clickable 与 onClick
  const totalKpi = findNodeByTestId(tree, 'wb-kpi-req-total');
  assert.ok(totalKpi);
  assert.equal(String(totalKpi.props.className).includes('heluo-wb-clickable'), false);
  assert.equal(totalKpi.props.title, undefined);
  assert.equal(totalKpi.props.onClick, undefined);

  function findByClass(node, cls) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findByClass(item, cls);
        if (hit) return hit;
      }
      return null;
    }
    if (String(node.props?.className ?? '').split(/\s+/u).includes(cls)) return node;
    return node.children ? findByClass(node.children, cls) : null;
  }
  function findByTitlePrefix(node, prefix) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findByTitlePrefix(item, prefix);
        if (hit) return hit;
      }
      return null;
    }
    if (typeof node.props?.title === 'string' && node.props.title.startsWith(prefix)) return node;
    return node.children ? findByTitlePrefix(node.children, prefix) : null;
  }
  const inprogPill = findNodeByTestId(tree, 'wb-kpi-req-inprogress');
  assert.ok(inprogPill);
  assert.equal(inprogPill, findByClass(tree, 'heluo-wb-inprog-pill'));
  assert.equal(String(inprogPill.props.className).includes('heluo-wb-clickable'), false);
  assert.equal(inprogPill.props.title, undefined);
  assert.equal(inprogPill.props.onClick, undefined);
  assert.equal(inprogPill.props.role, undefined);

  const acceptedNode = findByTitlePrefix(tree, '需求进展 · 已受理');
  assert.ok(acceptedNode, '带有效外链的已受理节点应保留可点击属性');
  assert.equal(String(acceptedNode.props.className).includes('heluo-wb-clickable'), true);
  assert.equal(typeof acceptedNode.props.onClick, 'function');

  // 4. 新版 DocgenWorkspace 落库顶栏随 brandStore 动态更新且绝不含禁用词
  findNodeByTestId(tree, 'wb-req-clarify-btn').props.onClick();
  tree = rerender();
  await new Promise((r) => setTimeout(r, 15));
  tree = rerender();
  const wsNode = findNodeByTestId(tree, 'wb-docgen-workspace');
  assert.ok(wsNode);
  findNodeByTestId(tree, 'wb-docgen-theme-input').props.onChange({ target: { value: '测试动态品牌工作区' } });
  tree = rerender();
  await findNodeByTestId(tree, 'wb-docgen-start-btn').props.onClick();
  tree = rerender();
  findNodeByTestId(tree, 'wb-docgen-step-draft').props.onClick();
  tree = rerender();
  const landBar = findNodeByTestId(tree, 'wb-docgen-land-bar');
  assert.ok(landBar);
  const landText = JSON.stringify(landBar);
  assert.ok(landText.includes('动态RDP'));
  assert.equal(landText.includes('原效'), false);

  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('client avoids persistent host notify(info) and auto-dismisses workbench notice banner', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const codeOnly = source.replace(/^\s*\/\/.*$/gmu, '');
  assert.equal(/\.notify\(\s*['"]info['"]/u.test(codeOnly), false, '不得再调用宿主 notify(info) 防止持久灰条残留');
  assert.match(source, /if\s*\(!notice\)\s*return undefined;\s*[\r\n]+\s*const timer = setTimeout\(\(\)\s*=>\s*setNotice\(''\),\s*5000\);/u);
  assert.match(source, /return\s*\(\)\s*=>\s*clearTimeout\(timer\);/u);
});

test('exposes requirement/dev/delivery/insight domain tabs, hides project/test, renders safe phase-2 placeholders, and preserves full 6-domain order in CustomPreferencesModal', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();
  const memoHooksRuntime = {
    ...treeHarness.hooksRuntime,
    useCallback: (fn, deps) => treeHarness.hooksRuntime.useMemo(() => fn, deps),
  };
  const fetchUrls = [];

  const { plugin } = loadClientModule(source, {
    hooksRuntime: memoHooksRuntime,
    fetchImpl: async (url) => {
      fetchUrls.push(url);
      if (url.includes('/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            ready: true,
            isLoopbackEndpoint: false,
            profile: { loginCode: '000001', name: '示例用户1', defaultTeamId: '', teams: [] },
            preferences: {
              rolePreset: 'req_mgr',
              visibleBoards: ['requirement'],
              boardOrder: ['requirement', 'implementation', 'project'],
              // 模拟历史持久化仍含全部 6 域的情况，验证仅露出开放的 4 域
              visibleDomains: ['requirement', 'project', 'dev', 'test', 'delivery', 'insight'],
              domainOrder: ['requirement', 'project', 'dev', 'test', 'delivery', 'insight'],
              activeTeamId: '',
            },
          }),
        };
      }
      if (url.includes('/summary')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, todos: { totalCount: 0, categories: {} }, boards: {} }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, requirements: { items: [] }, stories: { items: [] }, items: [] }) };
    },
  });

  assert.deepEqual([...plugin.IMPLEMENTED_DOMAINS], ['requirement', 'dev']);
  assert.deepEqual([...plugin.EXPOSED_DOMAINS], ['requirement', 'dev', 'delivery', 'insight']);

  const ctx = createFakeClientContext({ withSidebarRight: true, withDraftFace: false });
  plugin.apply(ctx);

  // 绝不向宿主 settings.section 注册多余配置表单
  assert.equal(ctx.registeredSlots.some((s) => s.meta.name === 'settings.section'), false, '不应向宿主 settings.section 注册多余卡片');

  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-757' }));
  rerender();
  await new Promise((r) => setTimeout(r, 20));
  let tree = rerender();

  const findByClass = (node, cls) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findByClass(item, cls);
        if (hit) return hit;
      }
      return null;
    }
    if (String(node.props?.className ?? '').split(/\s+/u).includes(cls)) return node;
    return node.children ? findByClass(node.children, cls) : null;
  };

  // 页签栏应展示且仅展示 需求、研发、交付、洞察 4 域，隐藏项目与测试
  const tabsBar = findByClass(tree, 'heluo-wb-tabs');
  assert.ok(tabsBar, '开放 4 域时必须渲染域页签栏 .heluo-wb-tabs');
  const tabLabels = (tabsBar.children?.flat?.() ?? []).map((btn) => btn.children?.flat?.().join?.('') ?? '');
  assert.deepEqual(tabLabels, ['需求', '研发', '交付', '洞察']);
  assert.equal(findNodeByTestId(tree, 'wb-domain-tab-project'), null, '应继续隐藏未开放的 project 页签');
  assert.equal(findNodeByTestId(tree, 'wb-domain-tab-test'), null, '应继续隐藏未开放的 test 页签');

  assert.equal(findNodeByTestId(tree, 'wb-connection-settings'), null, '正常就绪态保持连接配置静默，不展开表单');
  assert.ok(findNodeByTestId(tree, 'wb-req-clarify-btn'), '默认激活需求域内容');

  // 点击切换 交付 / 洞察 页签应渲染对应二期占位卡片且不触发新的上游查询
  const fetchesBeforeSwitch = fetchUrls.length;
  for (const [key, label] of [['delivery', '交付'], ['insight', '洞察']]) {
    const tabBtn = findNodeByTestId(tree, `wb-domain-tab-${key}`);
    assert.ok(tabBtn, `缺少域页签 wb-domain-tab-${key}`);
    tabBtn.props.onClick();
    tree = rerender();
    const placeholder = findNodeByTestId(tree, 'wb-phase2-placeholder');
    assert.ok(placeholder, `切换到 ${key} 域应渲染 wb-phase2-placeholder`);
    assert.equal(placeholder.props['data-domain-key'], key);
    const placeholderText = JSON.stringify(placeholder);
    assert.ok(placeholderText.includes(label));
    assert.ok(placeholderText.includes('二期待澄清'));
  }
  assert.equal(fetchUrls.length, fetchesBeforeSwitch, '切换未实现域页签不得发起上游请求');

  // 切换到已实现的研发域页签，应渲染 wb-dev-domain 而非占位卡片
  findNodeByTestId(tree, 'wb-domain-tab-dev').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-dev-domain'), '切换到 dev 域应渲染真实研发域组件');
  assert.equal(findNodeByTestId(tree, 'wb-phase2-placeholder'), null, 'dev 域不应再渲染占位卡片');

  // 点回需求页签恢复需求域正文
  findNodeByTestId(tree, 'wb-domain-tab-requirement').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-req-clarify-btn'));

  treeHarness.unmountAll();
  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }

  // 定制弹窗：展示 4 个开放域显隐与排序，隐藏项目/测试，至少保留 1 个开放域且不破坏完整 6 域排序
  const modalHarness = createTreeHooksHarness();
  const savedSnapshots = [];
  const { plugin: modalPlugin } = loadClientModule(source, { hooksRuntime: modalHarness.hooksRuntime });
  const renderModal = () => modalHarness.renderTree({
    type: modalPlugin.CustomPreferencesModal,
    props: {
      initialPrefs: {
        rolePreset: 'req_mgr',
        visibleBoards: ['requirement'],
        boardOrder: ['requirement', 'implementation', 'project'],
        // 刻意混入被隐藏的 project，验证不会导致开放域全部取消勾选
        visibleDomains: ['requirement', 'project', 'dev'],
        domainOrder: ['requirement', 'project', 'dev', 'test', 'delivery', 'insight'],
      },
      onClose: () => {},
      onSave: async (next) => {
        savedSnapshots.push(next);
        return next;
      },
      onConfigUpdated: () => {},
      busy: false,
    },
    children: [],
  });

  let modalTree = renderModal();
  const modalStr = JSON.stringify(modalTree);
  assert.equal(modalStr.includes('领域页签显示与排序'), true);
  for (const label of ['需求', '研发', '交付', '洞察']) {
    assert.equal(modalStr.includes(`"${label}"`), true, `定制弹窗应展示开放域选项: ${label}`);
  }
  for (const hiddenLabel of ['项目', '测试']) {
    assert.equal(modalStr.includes(`"${hiddenLabel}"`), false, `定制弹窗不应展示隐藏域选项: ${hiddenLabel}`);
  }

  // 取消勾选 dev（剩余开放域 requirement），再尝试取消最后 1 个开放域 requirement 应被拒绝
  findNodeByTestId(modalTree, 'wb-cfg-domain-toggle-dev').props.onChange({ target: { checked: false } });
  modalTree = renderModal();
  assert.equal(findNodeByTestId(modalTree, 'wb-cfg-domain-toggle-dev').props.checked, false);

  findNodeByTestId(modalTree, 'wb-cfg-domain-toggle-requirement').props.onChange({ target: { checked: false } });
  modalTree = renderModal();
  assert.equal(findNodeByTestId(modalTree, 'wb-cfg-domain-toggle-requirement').props.checked, true, '至少须保留 1 个开放域');

  // 上移 dev（从开放域第 2 项移到第 1 项），应仅在完整 6 域 domainOrder 中与 requirement 交换，不丢失隐藏域 project/test
  findNodeByTestId(modalTree, 'wb-cfg-domain-up-dev').props.onClick();
  modalTree = renderModal();
  const saveBtn = findByClass(modalTree, 'solid');
  await saveBtn.props.onClick();
  assert.equal(savedSnapshots.length, 1);
  assert.deepEqual([...savedSnapshots[0].domainOrder], ['dev', 'project', 'requirement', 'test', 'delivery', 'insight']);

  modalHarness.unmountAll();
});

test('issue #753: all modals, FallbackDrawer, and TodosPopover support Escape (with busy guard), backdrop mousedown close, Tab focus trap, and focus restoration', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const docListeners = new Map();
  const focusCounts = new Map();
  let triggerFocusCount = 0;
  const triggerBtn = {
    dataset: { testid: 'wb-todos-btn' },
    focus() {
      triggerFocusCount += 1;
      fakeDoc.activeElement = triggerBtn;
    },
    closest: (sel) => (sel === '[data-testid="wb-todos-btn"]' ? triggerBtn : null),
  };

  const fakeDoc = {
    activeElement: triggerBtn,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchKey(key, shiftKey = false) {
      let prevented = false;
      let stopped = false;
      const evt = {
        key,
        shiftKey,
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
      };
      for (const fn of [...(docListeners.get('keydown') || [])]) fn(evt);
      return { prevented, stopped };
    },
    dispatchMouseDown(target) {
      for (const fn of [...(docListeners.get('mousedown') || [])]) fn({ target });
    },
  };

  const makeFocusableEl = (id) => ({
    id,
    hidden: false,
    getAttribute: () => null,
    focus() {
      focusCounts.set(id, (focusCounts.get(id) ?? 0) + 1);
      fakeDoc.activeElement = this;
    },
  });

  function findFirstBackdrop(node) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const it of node) {
        const hit = findFirstBackdrop(it);
        if (hit) return hit;
      }
      return null;
    }
    const cls = String(node.props?.className ?? '');
    if (cls.includes('heluo-wb-modal-backdrop') || cls.includes('heluo-wb-drawer-backdrop')) return node;
    return node.children ? findFirstBackdrop(node.children) : null;
  }

  function findFirstDialogBox(node) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const it of node) {
        const hit = findFirstDialogBox(it);
        if (hit) return hit;
      }
      return null;
    }
    const cls = String(node.props?.className ?? '');
    if (cls === 'heluo-wb-modal' || cls === 'heluo-wb-drawer' || cls === 'heluo-wb-todo-pop') return node;
    return node.children ? findFirstDialogBox(node.children) : null;
  }

  function createRefAwareHarness(mockFocusables = []) {
    const inner = createTreeHooksHarness();
    const containerNode = {
      hidden: false,
      contains: (t) => mockFocusables.includes(t) || t === containerNode,
      focus() {
        focusCounts.set('__container__', (focusCounts.get('__container__') ?? 0) + 1);
        fakeDoc.activeElement = containerNode;
      },
      querySelectorAll: () => mockFocusables,
    };
    const origUseRef = inner.hooksRuntime.useRef;
    let firstContainerRefAssigned = false;
    return {
      hooksRuntime: {
        ...inner.hooksRuntime,
        useRef(init) {
          const r = origUseRef(init);
          if (!firstContainerRefAssigned && init === null) {
            firstContainerRefAssigned = true;
            r.current = containerNode;
          }
          return r;
        },
      },
      renderTree(el) {
        firstContainerRefAssigned = false;
        return inner.renderTree(el);
      },
      unmountAll: inner.unmountAll,
      containerNode,
    };
  }

  const verifyModalA11y = (name, renderFactory, { supportsBusyProp = true } = {}) => {
    const firstBtn = makeFocusableEl(`${name}-first`);
    const lastBtn = makeFocusableEl(`${name}-last`);
    const harness = createRefAwareHarness([firstBtn, lastBtn]);
    const { plugin } = loadClientModule(source, {
      hooksRuntime: harness.hooksRuntime,
      sandboxExtras: { document: fakeDoc },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, items: [] }) }),
    });

    let closeCount = 0;
    const prevTriggerCount = triggerFocusCount;
    fakeDoc.activeElement = triggerBtn;

    // 1. 挂载即聚焦首控件
    const tree = harness.renderTree(renderFactory(plugin, { onClose: () => { closeCount += 1; }, busy: false }));
    assert.strictEqual(fakeDoc.activeElement, firstBtn, `${name} 打开应自动聚焦首个可聚焦控件`);

    // 2. Tab 焦点循环（末尾 Tab -> 首位；首位 Shift+Tab -> 末尾）
    fakeDoc.activeElement = lastBtn;
    const tabRes = fakeDoc.dispatchKey('Tab', false);
    assert.equal(tabRes.prevented, true);
    assert.strictEqual(fakeDoc.activeElement, firstBtn, `${name} 末控件按 Tab 应循环回首控件`);

    const shiftTabRes = fakeDoc.dispatchKey('Tab', true);
    assert.equal(shiftTabRes.prevented, true);
    assert.strictEqual(fakeDoc.activeElement, lastBtn, `${name} 首控件按 Shift+Tab 应循环到末控件`);

    // 3. 点击弹窗主体不关闭；点击遮罩空白处（target === currentTarget）触发关闭
    const backdrop = findFirstBackdrop(tree);
    const dialogBox = findFirstDialogBox(tree);
    assert.ok(backdrop && typeof backdrop.props?.onMouseDown === 'function', `${name} 遮罩必须绑定 onMouseDown`);
    assert.equal(dialogBox?.props?.tabIndex, -1, `${name} 容器必须设置 tabIndex: -1`);
    backdrop.props.onMouseDown({ target: dialogBox, currentTarget: backdrop });
    assert.equal(closeCount, 0, `${name} 点击主体内部不得关闭`);
    backdrop.props.onMouseDown({ target: backdrop, currentTarget: backdrop });
    assert.equal(closeCount, 1, `${name} 点击遮罩空白处应关闭`);

    // 4. Escape 触发关闭并 stopPropagation
    const escRes = fakeDoc.dispatchKey('Escape');
    assert.equal(escRes.prevented, true);
    assert.equal(escRes.stopped, true);
    assert.equal(closeCount, 2, `${name} 按 Escape 应触发关闭`);

    // 5. busy 状态下 Escape 与遮罩点击均应保护忽略
    if (supportsBusyProp) {
      const busyTree = harness.renderTree(renderFactory(plugin, { onClose: () => { closeCount += 1; }, busy: true }));
      const busyBackdrop = findFirstBackdrop(busyTree);
      fakeDoc.dispatchKey('Escape');
      busyBackdrop.props.onMouseDown({ target: busyBackdrop, currentTarget: busyBackdrop });
      assert.equal(closeCount, 2, `${name} 在 busy=true 期间不得被 Escape 或遮罩误关`);
    }

    // 6. 卸载归还焦点至触发元素
    harness.unmountAll();
    assert.ok(triggerFocusCount > prevTriggerCount, `${name} 关闭卸载后应将焦点归还给触发元素`);
    assert.strictEqual(fakeDoc.activeElement, triggerBtn);
  };

  // 逐一验证全部 3 个 Modal：CustomPreferencesModal / PromptConfirmModal / ReqClarifyModal
  verifyModalA11y('CustomPreferencesModal', (plugin, { onClose, busy }) => ({
    type: plugin.CustomPreferencesModal,
    props: {
      initialPrefs: {
        rolePreset: 'req_mgr',
        visibleBoards: ['requirement'],
        boardOrder: ['requirement'],
        visibleDomains: ['requirement'],
        domainOrder: ['requirement'],
      },
      onClose,
      onSave: async (p) => p,
      onConfigUpdated: () => {},
      busy,
    },
    children: [],
  }));

  verifyModalA11y('PromptConfirmModal', (plugin, { onClose }) => ({
    type: plugin.PromptConfirmModal,
    props: {
      result: { prompt: 'hello', meta: { title: 't', sourceSummary: 's', truncated: false, warnings: [] } },
      localFiles: [],
      draftBridge: { canOpenNewSession: false, canWriteDraft: false },
      onClose,
      onDelivered: () => {},
    },
    children: [],
  }), { supportsBusyProp: false });

  // 验证 PromptConfirmModal 内部 delivering=true 提交态时禁止 Escape 与遮罩关闭
  {
    const confirmFirst = makeFocusableEl('confirm-first');
    const confirmHarness = createRefAwareHarness([confirmFirst]);
    const { plugin } = loadClientModule(source, {
      hooksRuntime: confirmHarness.hooksRuntime,
      sandboxExtras: { document: fakeDoc },
    });
    let closeCount = 0;
    let resolveDeliver = null;
    const renderConfirm = () => confirmHarness.renderTree({
      type: plugin.PromptConfirmModal,
      props: {
        result: { prompt: 'hello', meta: { title: 't', sourceSummary: 's', truncated: false, warnings: [] } },
        localFiles: [],
        draftBridge: {
          canOpenNewSession: true,
          canWriteDraft: true,
          writeDraftInNewSession: () => new Promise((r) => { resolveDeliver = r; }),
        },
        onClose: () => { closeCount += 1; },
        onDelivered: () => {},
      },
      children: [],
    });
    const tree1 = renderConfirm();
    const deliverBtn = findNodeByTestId(tree1, 'wb-deliver-new-session-btn');
    const pendingClick = deliverBtn.props.onClick();
    const busyTree = renderConfirm();
    const busyBackdrop = findFirstBackdrop(busyTree);
    fakeDoc.dispatchKey('Escape');
    busyBackdrop.props.onMouseDown({ target: busyBackdrop, currentTarget: busyBackdrop });
    assert.equal(closeCount, 0, 'PromptConfirmModal 提交中 (delivering=true) 不得被 Escape 或遮罩误关');
    resolveDeliver({ ok: true, attachedCount: 0, attachmentWarning: '' });
    void pendingClick;
    confirmHarness.unmountAll();
  }

  verifyModalA11y('ReqClarifyModal', (plugin, { onClose, busy }) => ({
    type: plugin.ReqClarifyModal,
    props: {
      initialRequirements: [],
      canOpenNewSession: true,
      onClose,
      onBuildPrompt: async () => {},
      busy,
    },
    children: [],
  }));

  // 2. 验证 TodosPopover：Escape 关闭 + 外部点击（非触发按钮）关闭 + 焦点归还触发按钮 wb-todos-btn
  {
    const todoFirst = makeFocusableEl('todo-close');
    const harness = createRefAwareHarness([todoFirst]);
    const { plugin } = loadClientModule(source, {
      hooksRuntime: harness.hooksRuntime,
      sandboxExtras: { document: fakeDoc },
    });
    let closeCount = 0;
    const beforeTriggerFocus = triggerFocusCount;
    fakeDoc.activeElement = triggerBtn;

    const popTree = harness.renderTree({
      type: plugin.TodosPopover,
      props: { summary: { todos: { totalCount: 0, categories: {} } }, onClose: () => { closeCount += 1; } },
      children: [],
    });
    const popBox = findFirstDialogBox(popTree);
    assert.equal(popBox?.props?.tabIndex, -1);
    assert.strictEqual(fakeDoc.activeElement, todoFirst, 'TodosPopover 打开应移入焦点');

    fakeDoc.dispatchKey('Escape');
    assert.equal(closeCount, 1, 'TodosPopover 按 Escape 应关闭');

    // 点外部按钮（wb-todos-btn）交由按钮自身 toggle，不重复触发 onClose；点其他空白区域应关闭
    fakeDoc.dispatchMouseDown(triggerBtn);
    assert.equal(closeCount, 1);
    fakeDoc.dispatchMouseDown({ closest: () => null });
    assert.equal(closeCount, 2, 'TodosPopover 点击外部空白区域应关闭');

    harness.unmountAll();
    assert.ok(triggerFocusCount > beforeTriggerFocus, 'TodosPopover 关闭后焦点应归还 wb-todos-btn');
    assert.strictEqual(fakeDoc.activeElement, triggerBtn);
  }

  // 3. 验证 FallbackDrawer（shell.overlay 抽屉）：打开聚焦、Escape 关闭、点击抽屉遮罩关闭、关闭归还焦点
  {
    const drawerFirst = makeFocusableEl('drawer-first');
    const drawerHarness = createRefAwareHarness([drawerFirst]);
    const { plugin } = loadClientModule(source, {
      hooksRuntime: drawerHarness.hooksRuntime,
      sandboxExtras: { document: fakeDoc },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, ready: false, reason: 'UNAUTHORIZED' }) }),
    });
    const ctxB = createFakeClientContext({ withSidebarRight: false, withDraftFace: false });
    const mountedB = plugin.apply(ctxB);
    const overlaySlot = ctxB.registeredSlots.find((s) => s.meta.name === 'shell.overlay');
    assert.ok(overlaySlot);

    fakeDoc.activeElement = triggerBtn;
    const beforeDrawerFocus = triggerFocusCount;
    mountedB.openWorkbench();
    assert.equal(mountedB.drawerStore.isOpen(), true);
    const drawerTree = drawerHarness.renderTree({ type: overlaySlot.component, props: {}, children: [] });
    const drawerBackdrop = findFirstBackdrop(drawerTree);
    assert.ok(drawerBackdrop && typeof drawerBackdrop.props?.onMouseDown === 'function', 'FallbackDrawer 遮罩必须绑定 onMouseDown');
    assert.strictEqual(fakeDoc.activeElement, drawerFirst, 'FallbackDrawer 打开时应聚焦抽屉内部');

    fakeDoc.dispatchKey('Escape');
    assert.equal(mountedB.drawerStore.isOpen(), false, 'FallbackDrawer 按 Escape 应关闭');
    drawerHarness.renderTree({ type: overlaySlot.component, props: {}, children: [] });
    assert.ok(triggerFocusCount > beforeDrawerFocus, 'FallbackDrawer 关闭后应归还焦点');

    // 重新打开后测遮罩点击关闭
    mountedB.openWorkbench();
    const drawerTree2 = drawerHarness.renderTree({ type: overlaySlot.component, props: {}, children: [] });
    const backdrop2 = findFirstBackdrop(drawerTree2);
    backdrop2.props.onMouseDown({ target: backdrop2, currentTarget: backdrop2 });
    assert.equal(mountedB.drawerStore.isOpen(), false, 'FallbackDrawer 点击遮罩应关闭');

    drawerHarness.unmountAll();
    for (const disposer of ctxB.effects) {
      if (typeof disposer === 'function') disposer();
    }
  }
});

test('P2 评审修复回归：appendLocalFiles 批处理下同步设置超限错误，writeDraftInNewSession 未触发回调不得报假成功', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');

  // 1. 模拟 React 18 异步批处理：setLocalFiles(updater) 时不立即执行 updater，验证仍能同步提示超限/超个数错误
  let cursor = 0;
  const slots = [];
  let deferredSetters = [];
  const batchingHooks = {
    useState(init) {
      const idx = cursor++;
      if (!(idx in slots)) slots[idx] = typeof init === 'function' ? init() : init;
      return [
        slots[idx],
        (upd) => {
          if (typeof upd === 'function') deferredSetters.push(() => { slots[idx] = upd(slots[idx]); });
          else slots[idx] = upd;
        },
      ];
    },
    useRef(init) {
      const idx = cursor++;
      if (!(idx in slots)) slots[idx] = { current: init };
      return slots[idx];
    },
    useEffect() {},
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
  };
  const { plugin: batchPlugin } = loadClientModule(source, { hooksRuntime: batchingHooks });
  const renderBatchModal = () => {
    cursor = 0;
    return batchPlugin.ReqClarifyModal({
      initialRequirements: [],
      canOpenNewSession: true,
      onClose: () => {},
      onBuildPrompt: async () => {},
      busy: false,
    });
  };
  const findById = (node, id) => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const it of node) {
        const hit = findById(it, id);
        if (hit) return hit;
      }
      return null;
    }
    if (node.props?.['data-testid'] === id) return node;
    if (typeof node.type === 'function') return findById(node.type(node.props ?? {}), id);
    return node.children ? findById(node.children, id) : null;
  };
  const tree0 = renderBatchModal();
  const dz = findById(tree0, 'wb-clarify-file-dropzone');
  const oversized = { name: 'huge.pdf', size: 25 * 1024 * 1024, lastModified: 1, type: 'application/pdf' };
  const validFiles = Array.from({ length: 11 }, (_, i) => ({
    name: `f${i}.md`,
    size: 1024,
    lastModified: i + 10,
    type: 'text/markdown',
  }));
  dz.props.onDrop({
    preventDefault() {},
    stopPropagation() {},
    dataTransfer: { files: [oversized, ...validFiles] },
  });
  for (const flush of deferredSetters.splice(0)) flush();
  const treeErr = renderBatchModal();
  const errBanner = JSON.stringify(treeErr);
  assert.ok(errBanner.includes('已跳过超限文件：huge.pdf(超过 20 MB)'), '批处理下仍应立即提示超大文件被跳过');
  assert.ok(errBanner.includes('单次最多附加 10 个本地文件'), '批处理下仍应立即提示超过 10 个文件上限');

  // 2. writeDraftInNewSession：当 openWorkspace resolve 但未触发回调时，必须返回失败
  const { plugin } = loadClientModule(source);
  const bridgeMissed = plugin.resolveDraftBridge({
    ctx: {},
    sessionId: 'sess-cur',
    workspaces: {
      list: { getSnapshot: () => ({ phase: 'ready', items: [{ workspaceId: 'ws-1', sessionIds: ['sess-cur'] }] }) },
    },
    sessions: { list: { getSnapshot: () => ({ byId: {} }) }, binding: () => ({}) },
    uiWorkspace: {
      async openWorkspace() {
        // 故意不调用回调
      },
    },
    conversation: {
      input: { requestDraftInitialization() {}, for: () => ({ setDraft() {} }) },
    },
  });
  const missedOut = await bridgeMissed.writeDraftInNewSession('test prompt', []);
  assert.equal(missedOut.ok, false);
  assert.equal(missedOut.target, 'new-session-callback-missed');
});

test('TeamDropdown supports full-list search by team/group name, omits group row when empty, and never mislabels fallback item as 默认', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();

  const manyTeams = [
    { id: 't-fallback', name: '示例兜底分队', parentId: '', parentName: '', preferred: false, belongTo: false },
    { id: 't-belong', name: '示例仅归属分队', parentId: 'g-special', parentName: '示例特色小组', preferred: false, belongTo: true },
    ...Array.from({ length: 10 }, (_, idx) => ({
      id: `t-more-${idx + 1}`,
      name: `示例扩展分队${idx + 1}`,
      parentId: `g-${idx + 1}`,
      parentName: `示例扩展小组${idx + 1}`,
      preferred: false,
      belongTo: false,
    })),
  ];

  const mockBoot = {
    ok: true,
    ready: true,
    isLoopbackEndpoint: false,
    profile: {
      loginCode: '000001',
      name: '示例用户1',
      defaultTeamId: 't-fallback',
      teams: manyTeams,
    },
    activeTeam: manyTeams[0],
    brand: {
      orgShortName: '示例企业',
      uiLabels: { workbenchTitle: 'DOP 工作台', dopPlatformName: 'DOP', rdpPlatformName: 'RDP' },
    },
    preferences: {
      rolePreset: 'req_mgr',
      visibleBoards: ['requirement'],
      boardOrder: ['requirement'],
      visibleDomains: ['requirement'],
      domainOrder: ['requirement'],
      activeTeamId: '',
    },
  };

  const { plugin } = loadClientModule(source, {
    hooksRuntime: treeHarness.hooksRuntime,
    fetchImpl: async (url) => {
      if (url.includes('/bootstrap')) return { ok: true, status: 200, json: async () => mockBoot };
      if (url.includes('/summary')) return { ok: true, status: 200, json: async () => ({ ok: true, todos: { totalCount: 0, categories: {} }, boards: {} }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, requirements: { items: [] }, stories: { items: [] } }) };
    },
  });

  const ctx = createFakeClientContext({ withSidebarRight: true, withDraftFace: false });
  plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-team-search' }));

  rerender();
  await new Promise((r) => setTimeout(r, 20));
  let tree = rerender();

  // 打开下拉面板
  findNodeByTestId(tree, 'wb-team-select').props.onClick();
  tree = rerender();

  // 1. 兜底选中项无 preferred / belongTo 时不得误标「默认」或「归属」，无 parentName 时不渲染小组行
  const fallbackOpt = findNodeByTestId(tree, 'wb-team-option-t-fallback');
  assert.ok(fallbackOpt);
  const fallbackText = JSON.stringify(fallbackOpt);
  assert.equal(fallbackText.includes('默认'), false, '兜底回退项不得误标「默认」');
  assert.equal(fallbackText.includes('归属'), false);
  assert.equal(fallbackText.includes('heluo-wb-team-opt-group'), false, '无 parentName 时不应渲染空白小组行');

  // 2. 仅 belongTo=true 的分队仅标「归属」不标「默认」
  const belongOpt = findNodeByTestId(tree, 'wb-team-option-t-belong');
  assert.ok(belongOpt);
  const belongText = JSON.stringify(belongOpt);
  assert.equal(belongText.includes('默认'), false);
  assert.equal(belongText.includes('归属'), true);
  assert.equal(belongText.includes('示例特色小组'), true);

  // 3. 超过 8 条时展示搜索框，并支持按小组名与分队名过滤
  const searchInput = findNodeByTestId(tree, 'wb-team-search');
  assert.ok(searchInput, '超过 8 条分队时必须展示搜索框 wb-team-search');
  searchInput.props.onChange({ target: { value: '特色小组' } });
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-team-option-t-belong'), '按小组名过滤必须命中所属分队');
  assert.equal(findNodeByTestId(tree, 'wb-team-option-t-fallback'), null);

  findNodeByTestId(tree, 'wb-team-search').props.onChange({ target: { value: '扩展分队9' } });
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-team-option-t-more-9'), '按分队名过滤必须命中目标分队');
  assert.equal(findNodeByTestId(tree, 'wb-team-option-t-belong'), null);

  findNodeByTestId(tree, 'wb-team-search').props.onChange({ target: { value: '不存在的关键字' } });
  tree = rerender();
  assert.ok(JSON.stringify(findNodeByTestId(tree, 'wb-team-dropdown')).includes('未找到匹配的分队或小组'));

  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('RequirementDomain 默认激活最左侧「我的需求文档」子页签，支持三视角、搜索清空、分页加载、外链跳转与空态', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();
  const memoHooksRuntime = {
    ...treeHarness.hooksRuntime,
    useCallback: (fn, deps) => treeHarness.hooksRuntime.useMemo(() => fn, deps),
  };
  const docRequests = [];

  const mockDocsByKey = {
    'mine|1|': {
      ok: true,
      scope: 'mine',
      totalRows: 2,
      totalPages: 1,
      currentPage: 1,
      nextPage: null,
      hasMore: false,
      portalUrl: 'https://dop.corp.example/rdp/#/createRequirement',
      items: [
        {
          docId: 'ID-MOCK-3012',
          code: 'DOC-MOCK-0012',
          name: '示例业务需求说明书-test',
          version: '0.2.1',
          ownerName: '示例用户000001',
          departmentName: '示例部门1',
          statusName: '编写中',
          docType: '业务需求说明书',
          writingTask: true,
          modifiedDate: '2026-12-22',
          portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-3012',
        },
        {
          docId: 'ID-MOCK-3011',
          code: 'DOC-MOCK-0011',
          name: '示例软件需求说明书',
          version: '0.1.1',
          ownerName: '示例用户000001',
          departmentName: '示例部门1',
          statusName: '已发版',
          docType: '软件需求说明书',
          writingTask: false,
          modifiedDate: '2026-12-21',
          portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-3011',
        },
      ],
    },
    'assigned|1|': {
      ok: true,
      scope: 'assigned',
      totalRows: 1,
      totalPages: 1,
      currentPage: 1,
      nextPage: null,
      hasMore: false,
      portalUrl: 'https://dop.corp.example/rdp/#/createRequirement',
      items: [
        {
          docId: 'ID-MOCK-3009',
          code: 'DOC-MOCK-0009',
          name: '示例协同编写需求文档',
          version: '0.4.1',
          ownerName: '示例用户000002',
          departmentName: '示例部门2',
          statusName: '编写中',
          docType: '业务需求说明书',
          writingTask: true,
          modifiedDate: '2026-12-18',
          portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-3009',
        },
      ],
    },
    'all|1|': {
      ok: true,
      scope: 'all',
      totalRows: 3,
      totalPages: 2,
      currentPage: 1,
      nextPage: 2,
      hasMore: true,
      portalUrl: 'https://dop.corp.example/rdp/#/createRequirement',
      items: [
        {
          docId: 'ID-MOCK-3012',
          code: 'DOC-MOCK-0012',
          name: '示例文档第一页项',
          version: '0.2.1',
          ownerName: '示例用户000001',
          departmentName: '示例部门1',
          statusName: '已发版',
          docType: '业务需求说明书',
          writingTask: false,
          modifiedDate: '2026-12-22',
          portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-3012',
        },
      ],
    },
    'all|2|': {
      ok: true,
      scope: 'all',
      totalRows: 3,
      totalPages: 2,
      currentPage: 2,
      nextPage: null,
      hasMore: false,
      portalUrl: 'https://dop.corp.example/rdp/#/createRequirement',
      items: [
        {
          docId: 'ID-MOCK-3001',
          code: 'DOC-MOCK-0001',
          name: '示例文档末页项',
          version: '1.0.0',
          ownerName: '示例用户000004',
          departmentName: '示例部门4',
          statusName: '已入库',
          docType: '业务需求说明书',
          writingTask: false,
          modifiedDate: '2026-12-01',
          portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-3001',
        },
      ],
    },
    'all|1|空结果关键词': {
      ok: true,
      scope: 'all',
      totalRows: 0,
      totalPages: 0,
      currentPage: 1,
      nextPage: null,
      hasMore: false,
      portalUrl: 'https://dop.corp.example/rdp/#/createRequirement',
      items: [],
    },
  };

  const { plugin, openedUrls } = loadClientModule(source, {
    hooksRuntime: memoHooksRuntime,
    fetchImpl: async (url) => {
      if (url.includes('/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            ready: true,
            isLoopbackEndpoint: false,
            profile: { loginCode: '000001', name: '示例用户1', defaultTeamId: '', teams: [] },
            preferences: {
              rolePreset: 'req_mgr',
              visibleBoards: ['requirement'],
              boardOrder: ['requirement'],
              visibleDomains: ['requirement'],
              domainOrder: ['requirement'],
              activeTeamId: '',
            },
          }),
        };
      }
      if (url.includes('/summary')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, todos: { totalCount: 0, categories: {} }, boards: {} }) };
      }
      if (url.includes('/requirements')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, requirements: { items: [], totalItems: 0 }, stories: { items: [], totalItems: 0 } }) };
      }
      if (url.includes('/rmp/my-docs')) {
        const u = new URL(url, 'http://127.0.0.1:48388');
        const scope = u.searchParams.get('scope') || 'mine';
        const page = u.searchParams.get('currentPage') || '1';
        const search = u.searchParams.get('search') || '';
        const key = `${scope}|${page}|${search}`;
        docRequests.push(key);
        const hit = mockDocsByKey[key] ?? mockDocsByKey['all|1|空结果关键词'];
        return { ok: true, status: 200, json: async () => hit };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  const ctx = createFakeClientContext({ withSidebarRight: true, withDraftFace: false });
  plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-mydocs-1' }));

  rerender();
  await new Promise((r) => setTimeout(r, 25));
  let tree = rerender();

  // 1. 子页签顺序为 docs -> reqs -> stories，且默认选中「我的需求文档」
  const docsTab = findNodeByTestId(tree, 'wb-subtab-docs');
  const reqsTab = findNodeByTestId(tree, 'wb-subtab-reqs');
  const storiesTab = findNodeByTestId(tree, 'wb-subtab-stories');
  assert.ok(docsTab && reqsTab && storiesTab);
  assert.equal(docsTab.props['aria-selected'], true);
  assert.equal(reqsTab.props['aria-selected'], false);
  const treeJson = JSON.stringify(tree);
  assert.ok(treeJson.indexOf('wb-subtab-docs') < treeJson.indexOf('wb-subtab-reqs'), '「我的需求文档」必须位于「我的需求」左侧');
  assert.ok(treeJson.indexOf('wb-subtab-reqs') < treeJson.indexOf('wb-subtab-stories'));

  // 2. 默认拉取 mine 第 1 页，仅展示业务需求文档（过滤软件需求说明书）且子页签计数精确对齐
  assert.equal(docRequests[0], 'mine|1|');
  assert.equal(docsTab.children.join(''), '我的需求文档 (1)', '过滤非业务需求文档后子页签计数必须与列表一致');
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-item-ID-MOCK-3011'), null, '软件需求说明书不应出现在我的需求文档列表中');
  const firstCard = findNodeByTestId(tree, 'wb-mydoc-item-ID-MOCK-3012');
  assert.ok(firstCard);
  const firstText = JSON.stringify(firstCard);
  const firstTopText = JSON.stringify(firstCard.children?.[0] ?? null);
  assert.ok(firstText.includes('DOC-MOCK-0012'));
  assert.ok(firstText.includes('v0.2.1'));
  assert.ok(firstText.includes('示例用户000001'));
  assert.ok(firstText.includes('示例部门1'));
  assert.equal(firstTopText.includes('业务需求说明书'), false, '卡片头部标签不再展示冗余文档类型');
  assert.equal(firstText.includes('已入库'), false, '卡片不再展示「已入库」');
  assert.ok(findNodeByTestId(firstCard, 'wb-mydoc-pub-tag-ID-MOCK-3012'), '卡片应展示发版状态标签');

  // 点击文档名打开正确外链，顶部不再渲染冗余「需求平台 ↗」外链
  const docLink = findNodeByTestId(tree, 'wb-mydoc-link-ID-MOCK-3012');
  docLink.props.onClick({ preventDefault() {} });
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-portal-btn'), null, '顶部不再展示「需求平台 ↗」链接');
  assert.deepEqual(
    openedUrls.map((item) => item.url),
    [
      'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-3012',
    ],
  );

  // 3. 切换「分给我的」
  findNodeByTestId(tree, 'wb-mydoc-scope-assigned').props.onClick();
  await new Promise((r) => setTimeout(r, 20));
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-mydoc-item-ID-MOCK-3009'));
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-load-more'), null);

  // 4. 切换「全部」并测试分页加载更多 + 末页隐藏按钮
  findNodeByTestId(tree, 'wb-mydoc-scope-all').props.onClick();
  await new Promise((r) => setTimeout(r, 20));
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-mydoc-item-ID-MOCK-3012'));
  const loadMoreBtn = findNodeByTestId(tree, 'wb-mydoc-load-more');
  assert.ok(loadMoreBtn, '存在下一页时必须展示加载更多按钮');
  loadMoreBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 20));
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-mydoc-item-ID-MOCK-3012'), '加载更多后应保留第 1 页记录');
  assert.ok(findNodeByTestId(tree, 'wb-mydoc-item-ID-MOCK-3001'), '加载更多后应追加第 2 页记录');
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-load-more'), null, '到达 totalPages 末页后必须隐藏加载更多入口');

  // 5. 搜索空态与清空重置
  findNodeByTestId(tree, 'wb-mydoc-search').props.onChange({ target: { value: '空结果关键词' } });
  tree = rerender();
  findNodeByTestId(tree, 'wb-mydoc-search-btn').props.onClick();
  await new Promise((r) => setTimeout(r, 20));
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-mydoc-empty'), '无结果时必须展示空态提示');

  findNodeByTestId(tree, 'wb-mydoc-search-clear').props.onClick();
  await new Promise((r) => setTimeout(r, 20));
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-search').props.value, '');
  assert.ok(findNodeByTestId(tree, 'wb-mydoc-item-ID-MOCK-3012'));

  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('「我的需求文档」OA审批：单卡发起与多选合并发起写入会话草稿箱（不自动发送）', async () => {
  const treeHarness = createTreeHooksHarness();
  const memoHooksRuntime = {
    ...treeHarness.hooksRuntime,
    useCallback: (fn, deps) => treeHarness.hooksRuntime.useMemo(() => fn, deps),
  };
  const promptCalls = [];

  const mockMyDocsResponse = {
    ok: true,
    scope: 'mine',
    search: '',
    totalRows: 3,
    totalPages: 1,
    currentPage: 1,
    nextPage: null,
    hasMore: false,
    oaStatusResolved: true,
    portalUrl: 'https://dop.corp.example/rdp/#/createRequirement',
    items: [
      {
        docId: 'ID-MOCK-4001',
        iid: 'ID-MOCK-4001-ITEM',
        code: 'DOC-MOCK-4001',
        name: '示例已发版文档A',
        version: '1.0.0',
        lastPubVersion: '1.0.0',
        ownerName: '示例用户000001',
        departmentName: '示例部门1',
        statusName: '已发版',
        docType: '业务需求说明书',
        writingTask: false,
        oaProposable: true,
        oaStateLabel: '未提出',
        portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-4001',
      },
      {
        docId: 'ID-MOCK-4002',
        iid: 'ID-MOCK-4002-ITEM',
        code: 'DOC-MOCK-4002',
        name: '示例已发版文档B',
        version: '0.4.1',
        lastPubVersion: '0.4.1',
        ownerName: '示例用户000001',
        departmentName: '示例部门1',
        statusName: '已发版',
        docType: '业务需求说明书',
        writingTask: false,
        oaProposable: true,
        oaStateLabel: '未提出',
        portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-4002',
      },
      {
        docId: 'ID-MOCK-4003',
        iid: 'ID-MOCK-4003-ITEM',
        code: 'DOC-MOCK-4003',
        name: '示例编写中草稿文档',
        version: '0.1.0',
        lastPubVersion: '',
        ownerName: '示例用户000001',
        departmentName: '示例部门1',
        statusName: '编写中',
        docType: '业务需求说明书',
        writingTask: true,
        oaProposable: false,
        oaStateLabel: '',
        portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-4003',
      },
    ],
  };

  const source = readFileSync(CLIENT_PATH, 'utf8');
  const { plugin } = loadClientModule(source, {
    hooksRuntime: memoHooksRuntime,
    fetchImpl: async (url, init) => {
      const u = new URL(url, 'http://127.0.0.1:48388');
      if (u.pathname.endsWith('/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            ready: true,
            endpointKind: 'enterprise',
            isLoopbackEndpoint: false,
            profile: { name: '示例用户000001', loginCode: '000001', defaultTeamId: '', teams: [] },
            preferences: {
              rolePreset: 'req_mgr',
              visibleBoards: ['requirement'],
              boardOrder: ['requirement'],
              visibleDomains: ['requirement'],
              domainOrder: ['requirement'],
              activeTeamId: '',
            },
          }),
        };
      }
      if (u.pathname.endsWith('/summary')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, boards: {}, todos: { totalCount: 0, categories: {} } }) };
      }
      if (u.pathname.endsWith('/requirements')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            requirements: { items: [], totalItems: 0 },
            stories: { items: [], totalItems: 0 },
          }),
        };
      }
      if (u.pathname.endsWith('/rmp/my-docs')) {
        return { ok: true, status: 200, json: async () => mockMyDocsResponse };
      }
      if (u.pathname.endsWith('/prompt/build')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        promptCalls.push(body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            prompt: `[OA审批提示词] 共 ${body.docs?.length ?? 0} 份文档`,
            meta: { promptKind: 'req.oa.propose', docCount: body.docs?.length ?? 0 },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  const ctx = createFakeClientContext({ withSidebarRight: true, withDraftFace: true });
  plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-oa-1' }));

  rerender();
  await new Promise((r) => setTimeout(r, 30));
  rerender();
  await new Promise((r) => setTimeout(r, 30));
  let tree = rerender();

  // 1. 可提文档展示「OA未提出」+「已发版」彩色标签、复选框与「OA审批」按钮；卡片不再展示「发版」按钮、文档类型或「已入库」
  const oaTag1 = findNodeByTestId(tree, 'wb-mydoc-oa-tag-ID-MOCK-4001');
  assert.ok(oaTag1);
  assert.equal(oaTag1.children.join(''), 'OA未提出');
  assert.ok(oaTag1.props.className.includes('heluo-wb-tag-amber'));
  const pubTag1 = findNodeByTestId(tree, 'wb-mydoc-pub-tag-ID-MOCK-4001');
  assert.ok(pubTag1);
  assert.equal(pubTag1.children.join(''), '已发版');
  assert.ok(pubTag1.props.className.includes('heluo-wb-tag-blue'));
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-publish-btn-ID-MOCK-4001'), null, '卡片不再展示「发版」按钮');
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-chk-ID-MOCK-4001'), null, '未点击顶部「批量OA审批」前不应显示卡片复选框');
  const batchToggleBtn = findNodeByTestId(tree, 'wb-mydoc-batch-oa-toggle');
  assert.ok(batchToggleBtn, '顶部应常驻「批量OA审批」按钮');
  assert.equal(batchToggleBtn.children.join(''), '批量OA审批');
  const singleOaBtn = findNodeByTestId(tree, 'wb-mydoc-oa-btn-ID-MOCK-4001');
  assert.ok(singleOaBtn);
  assert.equal(singleOaBtn.children.join(''), 'OA审批');
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-chk-ID-MOCK-4003'), null);
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-oa-btn-ID-MOCK-4003'), null);
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-oa-batch-bar'), null, '未进入批量模式时不应显示批量条');

  // 2. 点击单卡「OA审批」直接写入当前会话左侧对话框（不新开页签/会话、不自动发送），并弹出左侧发送指引
  let openedNewSessionCount = 0;
  ctx.uiWorkspace = {
    openWorkspace: async () => { openedNewSessionCount += 1; },
  };
  await singleOaBtn.props.onClick();
  tree = rerender();
  assert.equal(openedNewSessionCount, 0, 'OA审批不得默认打开新会话/新页签');
  assert.equal(promptCalls.length, 1);
  assert.equal(promptCalls[0].actionKey, 'req.oa.propose');
  assert.equal(promptCalls[0].docs.length, 1);
  assert.equal(promptCalls[0].docs[0].docId, 'ID-MOCK-4001');
  assert.equal(ctx.sessionInput.setDraftCalls.length, 1);
  assert.ok(ctx.sessionInput.setDraftCalls[0].includes('共 1 份文档'));
  const cardCue = findNodeByTestId(findNodeByTestId(tree, 'wb-mydoc-item-ID-MOCK-4001'), 'wb-handoff-banner');
  assert.ok(cardCue, '点击单卡「OA审批」后，浮层提示应紧邻该卡片「OA审批」按钮展示，不占顶部整行');
  assert.equal(cardCue.props['data-floating'], 'true', '按钮旁提示应以浮层方式呈现');

  // 3. 点击顶部常驻「批量OA审批」进入批量模式才展示复选框，勾选 2 份文档后提交打包送入对话并退出批量模式
  batchToggleBtn.props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-mydoc-chk-ID-MOCK-4001'), '进入批量模式后未提出文档应出现复选框');
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-chk-ID-MOCK-4003'), null, '已提出文档不出现复选框');
  findNodeByTestId(tree, 'wb-mydoc-chk-ID-MOCK-4001').props.onChange();
  tree = rerender();
  findNodeByTestId(tree, 'wb-mydoc-chk-ID-MOCK-4002').props.onChange();
  tree = rerender();
  const batchBar = findNodeByTestId(tree, 'wb-mydoc-oa-batch-bar');
  assert.ok(batchBar);
  assert.ok(JSON.stringify(batchBar).includes('已选 2 份文档'));
  const batchSubmitBtn = findNodeByTestId(tree, 'wb-mydoc-oa-batch-submit');
  assert.match(batchSubmitBtn.children.join(''), /提交批量OA审批.*2/u);

  await batchSubmitBtn.props.onClick();
  tree = rerender();
  assert.equal(promptCalls.length, 2);
  assert.equal(promptCalls[1].actionKey, 'req.oa.propose');
  assert.deepEqual(promptCalls[1].docs.map((d) => d.docId), ['ID-MOCK-4001', 'ID-MOCK-4002']);
  assert.equal(ctx.sessionInput.setDraftCalls.length, 2);
  assert.ok(ctx.sessionInput.setDraftCalls[1].includes('共 2 份文档'));
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-oa-batch-bar'), null, '提交后应自动清空勾选并隐藏批量条');

  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('业务需求文档上传 UI：工作台本地上传弹窗与交付卡片上传均默认 /业务需求文档且允许切换 useAuth=2 目录', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();
  const memoHooksRuntime = {
    ...treeHarness.hooksRuntime,
    useCallback: (fn, deps) => treeHarness.hooksRuntime.useMemo(() => fn, deps),
  };

  const mockUploadMeta = {
    ok: true,
    docType: { value: '1', label: '业务需求说明书' },
    allowedExtensions: ['.doc', '.docx', '.wps'],
    maxFileSizeMb: 100,
    maxFileSizeBytes: 100 * 1024 * 1024,
    defaultFolder: { id: 'ID-FOLDER-BIZ-001', name: '业务需求文档', path: '/业务需求文档' },
    folderTree: {
      id: '0',
      name: '/',
      path: '/',
      useAuth: 2,
      selectable: true,
      childFolders: [
        {
          id: 'ID-FOLDER-BIZ-001',
          name: '业务需求文档',
          path: '/业务需求文档',
          useAuth: 2,
          selectable: true,
          childFolders: [
            {
              id: 'ID-FOLDER-BIZ-002',
              name: '示例业务线1',
              path: '/业务需求文档/示例业务线1',
              useAuth: 0,
              selectable: false,
              childFolders: [
                {
                  id: 'ID-FOLDER-BIZ-003',
                  name: '示例部门1',
                  path: '/业务需求文档/示例业务线1/示例部门1',
                  useAuth: 2,
                  selectable: true,
                  childFolders: [],
                },
              ],
            },
          ],
        },
      ],
    },
  };

  let myDocsFetchCount = 0;
  const uploadUrls = [];
  const deliverableUploadCalls = [];

  const { plugin, exports } = loadClientModule(source, {
    hooksRuntime: memoHooksRuntime,
    fetchImpl: async (url, init) => {
      const u = new URL(url, 'http://127.0.0.1:48388');
      if (u.pathname.endsWith('/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            ready: true,
            endpointKind: 'enterprise',
            isLoopbackEndpoint: false,
            profile: { name: '示例用户000001', loginCode: '000001', defaultTeamId: '', teams: [] },
            preferences: {
              rolePreset: 'req_mgr',
              visibleBoards: ['requirement'],
              boardOrder: ['requirement'],
              visibleDomains: ['requirement'],
              domainOrder: ['requirement'],
              activeTeamId: '',
            },
          }),
        };
      }
      if (u.pathname.endsWith('/summary')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, boards: {}, todos: { totalCount: 0, categories: {} } }) };
      }
      if (u.pathname.endsWith('/requirements')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, requirements: { items: [], totalItems: 0 }, stories: { items: [], totalItems: 0 } }),
        };
      }
      if (u.pathname.endsWith('/rmp/my-docs')) {
        myDocsFetchCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            scope: 'mine',
            totalRows: 0,
            totalPages: 0,
            currentPage: 1,
            nextPage: null,
            hasMore: false,
            portalUrl: 'https://dop.corp.example/rdp/#/createRequirement',
            items: [],
          }),
        };
      }
      if (u.pathname.endsWith('/rmp/upload-meta')) {
        return { ok: true, status: 200, json: async () => mockUploadMeta };
      }
      if (u.pathname.endsWith('/rmp/docs/upload')) {
        uploadUrls.push(u.search);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            docId: 'ID-MOCK-UP-1',
            iid: 'ID-MOCK-ITEM-1',
            folder: { id: u.searchParams.get('folderId') || 'ID-FOLDER-BIZ-001', path: '/业务需求文档/示例业务线1/示例部门1' },
            portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-UP-1',
          }),
        };
      }
      if (u.pathname.endsWith('/upload-rdp')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        deliverableUploadCalls.push({ pathname: u.pathname, body });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            docId: 'ID-MOCK-UP-AI-1',
            aiDocFlag: true,
            folder: { id: body.folderId || 'ID-FOLDER-BIZ-001', path: '/业务需求文档/示例业务线1/示例部门1' },
            portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-UP-AI-1',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  // 入口 A：工作台「我的需求文档」→ 点击「上传文档」→ 改选目录并上传
  const ctx = createFakeClientContext({ withSidebarRight: true, withDraftFace: false });
  plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-upload-1' }));

  rerender();
  await new Promise((r) => setTimeout(r, 30));
  let tree = rerender();

  const openUploadBtn = findNodeByTestId(tree, 'wb-mydoc-upload-btn');
  assert.ok(openUploadBtn, '「我的需求文档」必须提供上传文档按钮');
  openUploadBtn.props.onClick();
  tree = rerender();
  await new Promise((r) => setTimeout(r, 25));
  tree = rerender();

  assert.ok(findNodeByTestId(tree, 'wb-rdp-upload-modal'));
  assert.equal(findNodeByTestId(tree, 'wb-rdp-upload-doctype'), null, '上传弹窗不应再展示冗余的固定文档类型栏');
  assert.equal(findNodeByTestId(tree, 'wb-rdp-upload-folder-current').children.join(''), '/业务需求文档');

  // 展开目录树：useAuth=0 节点禁用，useAuth=2 节点可点选切换
  findNodeByTestId(tree, 'wb-rdp-upload-folder-toggle').props.onClick();
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-rdp-upload-folder-node-ID-FOLDER-BIZ-002').props.disabled, true);
  const deptNode = findNodeByTestId(tree, 'wb-rdp-upload-folder-node-ID-FOLDER-BIZ-003');
  assert.equal(deptNode.props.disabled, false);
  deptNode.props.onClick();
  tree = rerender();
  assert.equal(
    findNodeByTestId(tree, 'wb-rdp-upload-folder-current').children.join(''),
    '/业务需求文档/示例业务线1/示例部门1',
  );

  // 非法格式前端前置拒绝
  const fileInput = findNodeByTestId(tree, 'wb-rdp-upload-file-input');
  fileInput.props.onChange({ target: { files: [{ name: 'bad.pdf', size: 1024 }] } });
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-rdp-upload-error'));

  // 合法 .docx 文件提交后自动关闭弹窗并刷新我的需求文档列表
  const beforeUploadListCount = myDocsFetchCount;
  fileInput.props.onChange({ target: { files: [{ name: '示例业务需求.docx', size: 2048 }] } });
  tree = rerender();
  await findNodeByTestId(tree, 'wb-rdp-upload-submit').props.onClick();
  await new Promise((r) => setTimeout(r, 25));
  tree = rerender();
  assert.equal(uploadUrls.length, 1);
  assert.ok(uploadUrls[0].includes('folderId=ID-FOLDER-BIZ-003'));
  assert.equal(findNodeByTestId(tree, 'wb-rdp-upload-modal'), null, '上传完成后弹窗应自动关闭');
  assert.ok(myDocsFetchCount > beforeUploadListCount, '上传成功后必须自动刷新我的需求文档列表');

  // 入口 B：需求澄清 Word 交付卡片（ReqDeliverableTailCard）点击「上传至需求平台」可改选目录并确认上传
  const cardHarness = createTreeHooksHarness();
  const cardHooks = {
    ...cardHarness.hooksRuntime,
    useCallback: (fn, deps) => cardHarness.hooksRuntime.useMemo(() => fn, deps),
  };
  const { plugin: cardPlugin } = loadClientModule(source, {
    hooksRuntime: cardHooks,
    fetchImpl: async (url, init) => {
      const u = new URL(url, 'http://127.0.0.1:48388');
      if (u.pathname.endsWith('/rmp/upload-meta')) {
        return { ok: true, status: 200, json: async () => mockUploadMeta };
      }
      if (u.pathname.endsWith('/upload-rdp')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        deliverableUploadCalls.push({ pathname: u.pathname, body });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            docId: 'ID-MOCK-UP-AI-1',
            aiDocFlag: true,
            folder: { id: body.folderId || 'ID-FOLDER-BIZ-001', path: '/业务需求文档/示例业务线1/示例部门1' },
            portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-MOCK-UP-AI-1',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });
  const fakeTurn = {
    data: new Map([
      [
        'forge-req-deliverables',
        {
          deliveries: [
            {
              deliveryId: 'dlv_0123456789abcdef01234567',
              docTitle: '示例AI需求文档',
              fileName: '示例AI需求文档.docx',
              byteSize: 4096,
              sectionCount: 6,
              templateName: '业务需求说明书V1.6',
              sourceRefs: [],
            },
          ],
        },
      ],
    ]),
  };
  const renderCard = () => cardHarness.renderTree({
    type: cardPlugin.ReqDeliverableTailCard,
    props: { turn: fakeTurn, sessionId: 'sess-card-1' },
    children: [],
  });
  let cardTree = renderCard();
  const dlvUploadBtn = findNodeByTestId(cardTree, 'wb-dlv-upload-rdp-btn');
  assert.ok(dlvUploadBtn);
  dlvUploadBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 25));
  cardTree = renderCard();
  assert.ok(findNodeByTestId(cardTree, 'wb-dlv-rdp-panel'));
  assert.equal(findNodeByTestId(cardTree, 'wb-dlv-folder-current').children.join(''), '/业务需求文档');

  // 交付卡片中同样允许切换目录后确认上传
  findNodeByTestId(cardTree, 'wb-dlv-folder-toggle').props.onClick();
  cardTree = renderCard();
  findNodeByTestId(cardTree, 'wb-dlv-folder-node-ID-FOLDER-BIZ-003').props.onClick();
  cardTree = renderCard();
  findNodeByTestId(cardTree, 'wb-dlv-rdp-confirm-btn').props.onClick();
  await new Promise((r) => setTimeout(r, 25));
  cardTree = renderCard();
  assert.equal(deliverableUploadCalls.length, 1);
  assert.equal(deliverableUploadCalls[0].body.folderId, 'ID-FOLDER-BIZ-003');
  assert.ok(findNodeByTestId(cardTree, 'wb-dlv-rdp-open-link'));

  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('我的需求文档卡片：隐藏「发版」按钮与「已入库」/文档类型，以彩色徽标展示 OA未提出/OA已提出 与 已发版/草稿', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();
  const memoHooksRuntime = {
    ...treeHarness.hooksRuntime,
    useCallback: (fn, deps) => treeHarness.hooksRuntime.useMemo(() => fn, deps),
  };

  const { plugin } = loadClientModule(source, {
    hooksRuntime: memoHooksRuntime,
    fetchImpl: async (url) => {
      const u = new URL(url, 'http://127.0.0.1:48388');
      if (u.pathname.endsWith('/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            ready: true,
            endpointKind: 'enterprise',
            isLoopbackEndpoint: false,
            profile: { name: '示例用户000001', loginCode: '000001', defaultTeamId: '', teams: [] },
            preferences: {
              rolePreset: 'req_mgr',
              visibleBoards: ['requirement'],
              boardOrder: ['requirement'],
              visibleDomains: ['requirement'],
              domainOrder: ['requirement'],
              activeTeamId: '',
            },
          }),
        };
      }
      if (u.pathname.endsWith('/summary')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, boards: {}, todos: { totalCount: 0, categories: {} } }) };
      }
      if (u.pathname.endsWith('/requirements')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, requirements: { items: [], totalItems: 0 }, stories: { items: [], totalItems: 0 } }),
        };
      }
      if (u.pathname.endsWith('/rmp/my-docs')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            scope: 'mine',
            totalRows: 3,
            totalPages: 1,
            currentPage: 1,
            nextPage: null,
            hasMore: false,
            portalUrl: 'https://dop.corp.example/rdp/#/createRequirement',
            items: [
              {
                docId: 'ID-CARD-STOCKED',
                iid: 'IID-1',
                code: 'DOC-001',
                name: '示例已发版已提出文档',
                version: '0.4.0',
                lastPubVersion: '0.2.2',
                ownerName: '示例用户000001',
                departmentName: '示例部门1',
                statusName: '已入库',
                publishStatusLabel: '已发版',
                docType: '业务需求说明书',
                writingTask: false,
                oaProposable: false,
                oaStateLabel: 'OA已提出',
                portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-CARD-STOCKED',
              },
              {
                docId: 'ID-CARD-UNPROPOSED',
                iid: 'IID-2',
                code: 'DOC-002',
                name: '示例已发版未提出文档',
                version: '0.1.1',
                lastPubVersion: '0.1.0',
                ownerName: '示例用户000001',
                departmentName: '示例部门1',
                statusName: '已发版',
                publishStatusLabel: '已发版',
                docType: '业务需求说明书',
                writingTask: false,
                oaProposable: true,
                oaStateLabel: 'OA未提出',
                portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-CARD-UNPROPOSED',
              },
              {
                docId: 'ID-CARD-DRAFT',
                iid: 'IID-3',
                code: 'DOC-003',
                name: '示例草稿文档',
                version: '0.0.1',
                lastPubVersion: '',
                ownerName: '示例用户000001',
                departmentName: '示例部门1',
                statusName: '编写中',
                publishStatusLabel: '草稿',
                docType: '业务需求说明书',
                writingTask: false,
                oaProposable: false,
                oaStateLabel: 'OA未提出',
                portalUrl: 'https://dop.corp.example/rdp/#/createRequirement/detail?docId=ID-CARD-DRAFT',
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  const ctx = createFakeClientContext({ withSidebarRight: true, withDraftFace: false });
  plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-pub-1' }));

  rerender();
  await new Promise((r) => setTimeout(r, 30));
  const tree = rerender();

  // 1. 所有卡片均不展示「发版」按钮、「已入库」与文档类型标签
  for (const id of ['ID-CARD-STOCKED', 'ID-CARD-UNPROPOSED', 'ID-CARD-DRAFT']) {
    assert.equal(findNodeByTestId(tree, `wb-mydoc-publish-btn-${id}`), null, `${id} 不应展示发版按钮`);
    const cardJson = JSON.stringify(findNodeByTestId(tree, `wb-mydoc-item-${id}`));
    assert.equal(cardJson.includes('已入库'), false, `${id} 卡片不得展示「已入库」`);
    assert.equal(cardJson.includes('业务需求说明书'), false, `${id} 卡片不得展示冗余文档类型`);
  }

  // 2. 核对彩色状态徽标：OA已提出(绿) + 已发版(蓝)、OA未提出(琥珀) + 已发版(蓝)、OA未提出(琥珀) + 草稿(紫)
  const oaStocked = findNodeByTestId(tree, 'wb-mydoc-oa-tag-ID-CARD-STOCKED');
  const pubStocked = findNodeByTestId(tree, 'wb-mydoc-pub-tag-ID-CARD-STOCKED');
  assert.equal(oaStocked.children.join(''), 'OA已提出');
  assert.ok(oaStocked.props.className.includes('heluo-wb-tag-green'));
  assert.equal(pubStocked.children.join(''), '已发版');
  assert.ok(pubStocked.props.className.includes('heluo-wb-tag-blue'));
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-oa-btn-ID-CARD-STOCKED'), null);

  const oaUnproposed = findNodeByTestId(tree, 'wb-mydoc-oa-tag-ID-CARD-UNPROPOSED');
  assert.equal(oaUnproposed.children.join(''), 'OA未提出');
  assert.ok(oaUnproposed.props.className.includes('heluo-wb-tag-amber'));
  assert.ok(findNodeByTestId(tree, 'wb-mydoc-oa-btn-ID-CARD-UNPROPOSED'));

  const oaDraft = findNodeByTestId(tree, 'wb-mydoc-oa-tag-ID-CARD-DRAFT');
  const pubDraft = findNodeByTestId(tree, 'wb-mydoc-pub-tag-ID-CARD-DRAFT');
  assert.equal(oaDraft.children.join(''), 'OA未提出');
  assert.ok(oaDraft.props.className.includes('heluo-wb-tag-amber'));
  assert.equal(pubDraft.children.join(''), '草稿');
  assert.ok(pubDraft.props.className.includes('heluo-wb-tag-purple'));
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-oa-btn-ID-CARD-DRAFT'), null);

  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('DocgenWorkspace 4步渐进所见即所得：无编辑按钮直接改表格并保存、重新生成上下双框预览对比与替换', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();
  const memoHooksRuntime = {
    ...treeHarness.hooksRuntime,
    useCallback: (fn, deps) => treeHarness.hooksRuntime.useMemo(() => fn, deps),
  };

  let activeSession = {
    sessionId: 'dg_ui_test_1',
    revisionSeq: 1,
    docTitle: '服务方案变动主动提醒_业务需求说明书',
    templateId: 'business-req-v1.6',
    phase: 'draft',
    analysisReady: true,
    analysisSections: [
      { id: 'ana-1', level: 1, heading: '1 业务理解', paragraphs: ['主动提醒核心价值'], tables: [], images: [] },
    ],
    clarification: { round: 1, understood: ['仅覆盖个人客群'], openQuestions: [], assumptions: [] },
    outline: [
      {
        id: 'c1',
        level: 1,
        heading: '1 业务理解与背景目标',
        guidance: '编写说明：量化目标指标',
        paragraphs: ['编写说明：量化目标指标'],
        tables: [{ caption: '示例表', headers: ['指标', '目标值'], rows: [['触达率', '98%']] }],
        images: [],
      },
    ],
    chapters: [
      {
        id: 'c1',
        level: 1,
        heading: '1 业务理解与背景目标',
        status: 'done',
        wordCount: 50,
        revisionCount: 0,
        updatedAtMs: 1000,
        paragraphs: ['旧正文段落'],
        tables: [{ caption: '表 1-1 量化指标', headers: ['目标指标', '目标值'], rows: [['触发触达率', '≥98%']] }],
        images: [],
      },
      {
        id: 'c2',
        level: 1,
        heading: '2 业务流程',
        guidance: '上一步大纲编写说明-绝不能冒充初稿正文',
        status: 'pending',
        wordCount: 0,
        revisionCount: 0,
        updatedAtMs: 0,
        paragraphs: [],
        tables: [],
        images: [],
      },
      {
        id: 'g4',
        level: 1,
        heading: '4 产品范围',
        status: 'done',
        wordCount: 0,
        revisionCount: 0,
        updatedAtMs: 0,
        paragraphs: [],
        tables: [],
        images: [],
      },
      {
        id: 'g4-1',
        level: 2,
        heading: '4.1 覆盖范围与边界',
        status: 'done',
        wordCount: 20,
        revisionCount: 0,
        updatedAtMs: 1000,
        paragraphs: ['覆盖企业客户与日终业务汇总报表。'],
        tables: [],
        images: [],
      },
    ],
    pendingRevisions: {},
    egmReview: { status: 'idle', outlineStatus: 'idle', findingsSummary: '' },
    progress: {
      phase: 'draft',
      phaseIndex: 4,
      totalPhases: 4,
      activityState: 'idle',
      percent: 80,
      stepLabel: '已完成第 1/1 章',
      completedChapters: 1,
      totalChapters: 1,
      elapsedMs: 5000,
      estimatedRemainingMs: 0,
      startedAtMs: Date.now() - 5000,
    },
  };

  const savedPayloads = [];
  const regenPayloads = [];
  const applyCalls = [];
  let landAttempt = 0;

  const { plugin } = loadClientModule(source, {
    hooksRuntime: memoHooksRuntime,
    fetchImpl: async (url, init) => {
      const u = new URL(url, 'http://127.0.0.1:48388');
      if (u.pathname.endsWith('/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            ready: true,
            profile: { name: '示例用户000001', loginCode: '000001', defaultTeamId: '', teams: [] },
            preferences: {
              rolePreset: 'req_mgr',
              visibleBoards: ['requirement'],
              boardOrder: ['requirement'],
              visibleDomains: ['requirement'],
              domainOrder: ['requirement'],
            },
          }),
        };
      }
      if (u.pathname.endsWith('/summary')) return { ok: true, status: 200, json: async () => ({ ok: true, boards: {}, todos: { totalCount: 0, categories: {} } }) };
      if (u.pathname.endsWith('/requirements')) return { ok: true, status: 200, json: async () => ({ ok: true, requirements: { items: [] }, stories: { items: [] } }) };
      if (u.pathname.endsWith('/rmp/my-docs')) return { ok: true, status: 200, json: async () => ({ ok: true, items: [], totalRows: 0 }) };
      if (u.pathname.endsWith('/rmp/upload-meta')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            defaultFolder: { id: 'F-1', name: '业务需求文档', path: '/业务需求文档' },
            folderTree: { id: 'F-1', name: '业务需求文档', path: '/业务需求文档', useAuth: 2, selectable: true, childFolders: [] },
          }),
        };
      }
      if (u.pathname.endsWith('/docgen/sessions') && (!init?.method || init.method === 'GET')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, activeSession, items: [] }) };
      }
      if (u.pathname.endsWith('/docgen/sessions/dg_ui_test_1/sections/chapter/c1')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        savedPayloads.push(body);
        activeSession = {
          ...activeSession,
          revisionSeq: activeSession.revisionSeq + 1,
          chapters: [{
            ...activeSession.chapters[0],
            heading: body.heading || activeSession.chapters[0].heading,
            blocks: Array.isArray(body.blocks) ? body.blocks : activeSession.chapters[0].blocks,
            paragraphs: Array.isArray(body.paragraphs) ? body.paragraphs : (body.content ? [body.content] : []),
            tables: body.tables || [],
            images: body.images || [],
            updatedAtMs: Date.now(),
          }],
        };
        return { ok: true, status: 200, json: async () => ({ ok: true, session: activeSession }) };
      }
      if (u.pathname.endsWith('/docgen/sessions/dg_ui_test_1/step-transition')) {
        activeSession = {
          ...activeSession,
          revisionSeq: activeSession.revisionSeq + 1,
          phase: 'outline',
          progress: {
            ...activeSession.progress,
            phase: 'outline',
            activityState: 'awaiting_send',
            awaitingSendTip: '「形成大纲文档」提示词已填入左侧对话框，请核对后点击发送。',
          },
        };
        return { ok: true, status: 200, json: async () => ({ ok: true, prompt: '形成大纲提示词', session: activeSession }) };
      }
      if (u.pathname.endsWith('/docgen/sessions/dg_ui_test_1/chapter-action')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        regenPayloads.push(body);
        activeSession = {
          ...activeSession,
          revisionSeq: activeSession.revisionSeq + 1,
          pendingRevisions: {
            'chapter:c1': {
              revisionId: 'rev_ready_1',
              scope: 'chapter',
              sectionId: 'c1',
              heading: '1 业务理解与背景目标',
              status: 'ready',
              paragraphs: ['扩写后的候选新段落'],
              tables: [{ caption: '表 1-1 扩写版', headers: ['指标', '目标'], rows: [['触达率', '≥99%']] }],
              images: [],
              plainText: '扩写后的候选新段落',
            },
          },
        };
        return { ok: true, status: 200, json: async () => ({ ok: true, prompt: '重新生成提示词', session: activeSession }) };
      }
      if (u.pathname.endsWith('/docgen/sessions/dg_ui_test_1/render')) {
        activeSession = {
          ...activeSession,
          revisionSeq: activeSession.revisionSeq + 1,
          delivery: {
            deliveryId: 'dlv_latest_1',
            fileName: '利率提醒.docx',
            docTitle: '利率提醒',
            docxPath: '/remote/work/利率提醒.docx',
          },
        };
        return { ok: true, status: 200, json: async () => ({ ok: true, delivery: activeSession.delivery, session: activeSession }) };
      }
      if (u.pathname.endsWith('/docgen/sessions/dg_ui_test_1/land-rdp')) {
        landAttempt += 1;
        if (landAttempt === 1) {
          return { ok: false, status: 502, json: async () => ({ ok: false, message: '模拟落库临时网络超时' }) };
        }
        activeSession = {
          ...activeSession,
          revisionSeq: activeSession.revisionSeq + 1,
          landing: {
            status: 'done',
            steps: [
              { key: 'upload', label: '上传高保真 Word 至 RDP', status: 'done', percent: 100 },
              { key: 'saveDoc', label: '创建业务需求文档（实体 55）', status: 'done', percent: 100 },
              { key: 'parse', label: 'RDP 服务端文档解析', status: 'done', percent: 100 },
              { key: 'publish', label: '自动发布初始版本（0.1.0）', status: 'done', percent: 100 },
            ],
            result: {
              docId: 'ID-MOCK-LAND-1',
              reqDocId: 'ID-MOCK-ITEM-1',
              version: '0.1.0',
              editorUrl: 'https://rdp.corp.example/rdp/vpword/index.html#/?rid=abc',
              editorLinkMode: 'rid',
            },
          },
        };
        return { ok: true, status: 200, json: async () => ({ ok: true, landing: activeSession.landing, session: activeSession }) };
      }
      if (u.pathname.endsWith('/docgen/sessions/dg_ui_test_1/revisions/chapter/c1/apply')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        applyCalls.push(body);
        activeSession = {
          ...activeSession,
          revisionSeq: activeSession.revisionSeq + 1,
          chapters: [{
            ...activeSession.chapters[0],
            paragraphs: ['扩写后的候选新段落'],
            tables: [{ caption: '表 1-1 扩写版', headers: ['指标', '目标'], rows: [['触达率', '≥99%']] }],
            revisionCount: 1,
            updatedAtMs: Date.now(),
          }],
          pendingRevisions: {},
        };
        return { ok: true, status: 200, json: async () => ({ ok: true, session: activeSession }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  const docgenReadBytesCalls = [];
  const docgenSavedFiles = [];
  const ctx = createFakeClientContext({ withSidebarRight: true, withDraftFace: true });
  const origDocgenInject = ctx.inject;
  ctx.inject = (deps, cb) => {
    if (deps.includes('conversation') && deps.includes('sessions')) {
      return cb({
        conversation: {},
        sessions: {
          binding(sid) {
            assert.equal(sid, 'sess-dg-wysiwyg');
            return {
              session: {
                projections: {
                  faceOf(faceName) {
                    assert.equal(faceName, 'workingDirectoryHost');
                    return { getSnapshot: () => ({ id: 'ssh-docgen-host', cwd: '/remote/work' }) };
                  },
                },
              },
            };
          },
        },
      });
    }
    if (deps.includes('remote:workspaceFiles')) {
      assert.equal(deps.includes('remote'), true, '严格注入：访问 scope.remote 必须同时声明 remote');
      return cb({
        remote: {
          workspaceFiles: {
            readBytes: async (sid, location) => {
              docgenReadBytesCalls.push({ sid, location });
              return { ok: true, value: { data: [80, 75, 3, 4] } };
            },
          },
        },
      });
    }
    if (deps.includes('fileActions')) {
      return cb({
        fileActions: {
          save: async (spec) => {
            docgenSavedFiles.push(spec.name);
            return { status: 'saved', path: `/tmp/${spec.name}` };
          },
        },
      });
    }
    return origDocgenInject(deps, cb);
  };
  plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-dg-wysiwyg' }));

  rerender();
  await new Promise((r) => setTimeout(r, 30));
  let tree = rerender();

  // 进入智能生成业需文档 -> 自动落到 STEP 4 初稿画布
  findNodeByTestId(tree, 'wb-req-clarify-btn').props.onClick();
  tree = rerender();
  await new Promise((r) => setTimeout(r, 30));
  tree = rerender();

  assert.ok(findNodeByTestId(tree, 'wb-docgen-panel-draft'));
  assert.equal(findNodeByTestId(tree, 'wb-docgen-sticky-top')?.props?.className, 'heluo-wb-dg-sticky-top', '顶部标题栏、4 步导航与进度条应固定悬浮');
  assert.equal(findNodeByTestId(tree, 'wb-docgen-role-badge'), null, '未触发金鱼评审时不展示多余的顶部大象徽标');
  // 金鱼终审问号说明：点击可展开通俗中文含义解释
  findNodeByTestId(tree, 'wb-docgen-egm-review-help').props.onClick({ stopPropagation() {} });
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-egm-review-help-pop'), '金鱼终审按钮旁问号点击应展开含义说明');
  // 底部落库按钮文案改为「保存至需求平台」
  assert.ok(JSON.stringify(findNodeByTestId(tree, 'wb-docgen-land-submit')).includes('保存至需求平台'));
  // 进度条支持一键收起为紧凑单行并随时展开
  assert.ok(findNodeByTestId(tree, 'wb-docgen-progress'));
  findNodeByTestId(tree, 'wb-docgen-progress-toggle').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-progress-mini'), '点击收起后进度条应折叠为紧凑单行');
  assert.equal(findNodeByTestId(tree, 'wb-docgen-progress'), null);
  findNodeByTestId(tree, 'wb-docgen-progress-toggle').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-progress'), '再次点击展开后应恢复完整进度条');
  // 1. 无需点击「编辑」按钮：直接可见富文本段落与可编辑表格单元格，且底部操作条为固定悬浮
  assert.equal(findNodeByTestId(tree, 'wb-docgen-edit-ch-c1'), null, '所见即所得画布不再需要多余的编辑按钮');
  assert.equal(findNodeByTestId(tree, 'wb-dg-save-chapter-c1'), null, '未发生修改前不显示保存徽标');
  assert.equal(
    findNodeByTestId(tree, 'wb-docgen-sticky-foot-draft')?.props?.className,
    'heluo-wb-dg-sticky-foot',
    'STEP 4 底部操作条应固定悬浮',
  );
  const draftRightActions = findNodeByTestId(tree, 'wb-docgen-draft-foot-actions');
  assert.ok(draftRightActions, 'STEP 4 右侧操作按钮组应存在');
  assert.ok(findNodeByTestId(draftRightActions, 'wb-docgen-egm-review-btn'), '金鱼终审按钮应靠右归入右侧操作组');
  const docgenDlBtn = findNodeByTestId(draftRightActions, 'wb-docgen-download-docx-btn');
  assert.ok(docgenDlBtn, '下载 Word 按钮应靠右归入右侧操作组');
  await docgenDlBtn.props.onClick();
  tree = rerender();
  assert.equal(docgenReadBytesCalls.length, 1, 'DocgenWorkspace 本地 Word 按钮也应走通道 1 workspaceFiles.readBytes');
  assert.equal(docgenReadBytesCalls[0].sid, 'sess-dg-wysiwyg');
  assert.deepEqual(
    { ...docgenReadBytesCalls[0].location },
    { path: '/remote/work/利率提醒.docx', hostId: 'ssh-docgen-host' },
    'DocgenWorkspace 本地 Word 按钮应透传 workingDirectoryHost.id',
  );
  assert.deepEqual(docgenSavedFiles, ['利率提醒.docx']);
  assert.ok(findNodeByTestId(draftRightActions, 'wb-docgen-land-submit'), '保存至需求平台按钮应位于右侧操作组');
  const bodyBlock = findNodeByTestId(tree, 'wb-dg-body-chapter-c1');
  assert.ok(bodyBlock && bodyBlock.props.contentEditable === true, '正文段落应使用支持加粗与光标定位的富文本块');
  assert.equal(
    'dangerouslySetInnerHTML' in (bodyBlock?.props || {}),
    false,
    'contentEditable 富文本块严禁传 dangerouslySetInnerHTML，否则每次输入重渲染都会重置光标回开头',
  );
  // 模拟真实 DOM 节点挂载、连续打字与中文 IME 组合输入：验证输入期绝不覆写 innerHTML（光标不跳回开头）
  let innerHtmlWriteCount = 0;
  let fakeInnerHtml = '';
  const fakeEditorEl = {
    nodeType: 1,
    childNodes: [],
    get innerHTML() {
      return fakeInnerHtml;
    },
    set innerHTML(val) {
      innerHtmlWriteCount += 1;
      fakeInnerHtml = String(val ?? '');
      this.childNodes = fakeInnerHtml ? [{ nodeType: 3, nodeValue: fakeInnerHtml }] : [];
    },
  };
  bodyBlock.props.ref(fakeEditorEl);
  assert.equal(innerHtmlWriteCount, 1, '首次挂载应写入 1 次初始 HTML');
  // 模拟用户输入第 1 个字符「测」触发 onInput -> onChange -> 重渲染
  fakeEditorEl.childNodes = [{ nodeType: 3, nodeValue: '旧正文段落测' }];
  bodyBlock.props.onInput({ currentTarget: fakeEditorEl });
  tree = rerender();
  assert.equal(innerHtmlWriteCount, 1, '用户输入字符重渲染时严禁重写 innerHTML 导致光标跳回开头');
  // 回调 ref 引用必须跨输入重渲染保持恒等，防止 React 反复执行 ref(null)->ref(el) 重写 innerHTML
  const bodyBlockAfter = findNodeByTestId(tree, 'wb-dg-body-chapter-c1');
  assert.equal(bodyBlockAfter.props.ref, bodyBlock.props.ref, 'contentEditable 回调 ref 引用必须跨渲染保持恒等');
  // 模拟中文输入法组合态（拼音输入期间不提前触发 onChange，上屏后同步完整文字且仍不重写 innerHTML）
  bodyBlockAfter.props.onCompositionStart();
  fakeEditorEl.childNodes = [{ nodeType: 3, nodeValue: '旧正文段落测s' }];
  bodyBlockAfter.props.onInput({ currentTarget: fakeEditorEl });
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-dg-body-chapter-c1')?.props?.['data-value'], '旧正文段落测', 'IME 组合期间不应提前同步半成品拼音');
  fakeEditorEl.childNodes = [{ nodeType: 3, nodeValue: '旧正文段落测试' }];
  bodyBlockAfter.props.onCompositionEnd({ currentTarget: fakeEditorEl });
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-dg-body-chapter-c1')?.props?.['data-value'], '旧正文段落测试', 'IME 上屏后应完整同步中文内容');
  assert.equal(innerHtmlWriteCount, 1, 'IME 上屏后重渲染同样严禁重写 innerHTML');
  // 撤销还原回旧正文，避免影响后续保存断言
  findNodeByTestId(tree, 'wb-dg-discard-chapter-c1').props.onClick();
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-dg-body-chapter-c1')?.props?.['data-value'], '旧正文段落', '撤销后应还原回旧正文');
  assert.equal(innerHtmlWriteCount, 2, '外部触发撤销还原值时应正常刷新 DOM innerHTML');

  // 验证富文本工具栏自带「↶ 撤销」与「↷ 恢复」按钮及 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z 快捷键
  const undoBtn0 = findNodeByTestId(tree, 'wb-dg-editor-chapter-c1-undo-btn');
  const redoBtn0 = findNodeByTestId(tree, 'wb-dg-editor-chapter-c1-redo-btn');
  assert.ok(undoBtn0 && redoBtn0, '富文本工具栏应提供撤销(↶)与恢复(↷)按钮');
  assert.equal(undoBtn0.props.disabled, true, '初始状态撤销按钮应置灰');
  assert.equal(redoBtn0.props.disabled, true, '初始状态恢复按钮应置灰');
  // 模拟一次内容变更（如贴图/改字），再用 Ctrl+Z 撤销、Ctrl+Y 恢复
  const snapBeforeUndoTest = fakeInnerHtml;
  fakeInnerHtml = `${snapBeforeUndoTest}<p><img data-img-id="img_paste_1" src="blob:p1" /></p>`;
  fakeEditorEl.childNodes = [
    { nodeType: 1, tagName: 'P', childNodes: [{ nodeType: 3, nodeValue: '旧正文段落+新图' }] },
  ];
  findNodeByTestId(tree, 'wb-dg-body-chapter-c1').props.onCompositionEnd({ currentTarget: fakeEditorEl });
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-dg-editor-chapter-c1-undo-btn')?.props?.disabled, false, '有修改历史后撤销按钮应亮起');
  let undoPrevented = false;
  findNodeByTestId(tree, 'wb-dg-body-chapter-c1').props.onKeyDown({
    ctrlKey: true,
    key: 'z',
    preventDefault() { undoPrevented = true; },
  });
  tree = rerender();
  assert.equal(undoPrevented, true, 'Ctrl+Z 应触发编辑器自定义撤销栈');
  assert.equal(fakeInnerHtml, snapBeforeUndoTest, 'Ctrl+Z 后应精准撤销回插入图片前的 HTML');
  assert.equal(findNodeByTestId(tree, 'wb-dg-editor-chapter-c1-redo-btn')?.props?.disabled, false, '撤销后恢复按钮应亮起');
  findNodeByTestId(tree, 'wb-dg-editor-chapter-c1-redo-btn').props.onClick();
  tree = rerender();
  assert.ok(fakeInnerHtml.includes('img_paste_1'), '点击恢复按钮(↷)应重新恢复刚才撤销的图片');
  // 再按一次 Ctrl+Z 退回原状，不影响后续断言
  findNodeByTestId(tree, 'wb-dg-body-chapter-c1').props.onKeyDown({
    ctrlKey: true,
    key: 'z',
    preventDefault() {},
  });
  tree = rerender();
  findNodeByTestId(tree, 'wb-dg-discard-chapter-c1')?.props?.onClick?.();
  tree = rerender();
  // 未生成的 pending 章节（c2）默认收起为单行占位条，点击「手工编写」展开后绝不能用上一步大纲 guidance 冒充正文
  assert.ok(findNodeByTestId(tree, 'wb-dg-pending-c2'), '未生成的章节必须展示「待生成」徽标');
  assert.equal(findNodeByTestId(tree, 'wb-docgen-sec-chapter-c2')?.props?.['data-collapsed'], 'true', '未生成的空白章节默认应折叠为紧凑单行条，不展示突兀大空白框');
  assert.equal(findNodeByTestId(tree, 'wb-dg-body-chapter-c2'), null, '折叠态下不渲染空白富文本框');
  const expandPendingBtn = findNodeByTestId(tree, 'wb-dg-expand-chapter-c2');
  assert.ok(expandPendingBtn, '待生成章节折叠态应提供「手工编写」展开按钮');
  expandPendingBtn.props.onClick();
  tree = rerender();
  const pendingBody = findNodeByTestId(tree, 'wb-dg-body-chapter-c2');
  assert.equal(pendingBody?.props?.['data-value'], '', '展开未生成初稿章节后绝不得用上一步大纲编写说明冒充正文');
  const collapsePendingBtn = findNodeByTestId(tree, 'wb-dg-collapse-chapter-c2');
  assert.ok(collapsePendingBtn, '空内容手动展开后应允许点击「收起」还原紧凑态');
  collapsePendingBtn.props.onClick();
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-dg-body-chapter-c2'), null, '点击收起后应还原为紧凑单行态');

  // 无内容的分组父标题（4 产品范围，下挂 4.1 子节）默认折叠为分节标题条，点击「+ 添加正文」可展开编辑并支持收起
  const groupCard = findNodeByTestId(tree, 'wb-docgen-sec-chapter-g4');
  assert.equal(groupCard?.props?.['data-collapsed'], 'true', '无正文内容的分组父标题应默认折叠为紧凑分节条');
  assert.ok(String(groupCard?.props?.className || '').includes('group-heading'), '分组父标题应带分节视觉修饰类名');
  assert.equal(findNodeByTestId(tree, 'wb-dg-body-chapter-g4'), null);
  const addGroupBodyBtn = findNodeByTestId(tree, 'wb-dg-expand-chapter-g4');
  assert.ok(addGroupBodyBtn && JSON.stringify(addGroupBodyBtn).includes('+ 添加正文'), '分组父标题应展示「+ 添加正文」按钮');
  addGroupBodyBtn.props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-dg-body-chapter-g4'), '点击「+ 添加正文」后应原地展开富文本框供用户补充内容');
  findNodeByTestId(tree, 'wb-dg-collapse-chapter-g4').props.onClick();
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-dg-body-chapter-g4'), null, '未写内容时点「收起」应回到分节标题条');

  // 统一连续富文本画布内联渲染表格与正文（不再割裂成多个输入框）
  assert.ok(fakeInnerHtml.includes('<table') && fakeInnerHtml.includes('≥98%'), '表格必须在同一富文本画布内联直接可编辑');
  // 模拟在画布内直接编辑表格单元格（≥98% -> ≥99.5%）并触发 onInput
  const mkMockTextCell = (tag, text) => ({ nodeType: 1, tagName: tag, textContent: text, childNodes: [{ nodeType: 3, nodeValue: text }] });
  const mkMockRow = (cells) => ({
    nodeType: 1,
    tagName: 'TR',
    childNodes: cells,
    querySelectorAll: (sel) => cells.filter((c) => sel.toUpperCase().split(',').map((s) => s.trim()).includes(c.tagName)),
  });
  const editedTableEl = {
    nodeType: 1,
    tagName: 'TABLE',
    getAttribute: (k) => (k === 'data-tbl-caption' ? '核心指标' : ''),
    querySelectorAll: (sel) => (sel === 'tr'
      ? [
        mkMockRow([mkMockTextCell('TH', '指标'), mkMockTextCell('TH', '目标')]),
        mkMockRow([mkMockTextCell('TD', '准确率'), mkMockTextCell('TD', '≥99.5%')]),
      ]
      : []),
  };
  fakeEditorEl.childNodes = [
    { nodeType: 1, tagName: 'P', childNodes: [{ nodeType: 3, nodeValue: '旧正文段落' }] },
    editedTableEl,
  ];
  findNodeByTestId(tree, 'wb-dg-body-chapter-c1').props.onInput({ currentTarget: fakeEditorEl });
  tree = rerender();

  // 点击顶部工具栏「⊞ 插入表格」，验证保存载荷携带完整有序 blocks（新表在原段落之后、原表之前）
  findNodeByTestId(tree, 'wb-dg-add-tbl-chapter-c1').props.onClick();
  tree = rerender();

  const savePill = findNodeByTestId(tree, 'wb-dg-save-chapter-c1');
  assert.ok(savePill, '修改画布内表格单元格后应立即亮出保存徽标');
  await savePill.props.onClick();
  tree = rerender();
  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0].tables.length, 2, '光标处插入的新表格应随有序 blocks 一并保存');
  assert.equal(savedPayloads[0].tables[1].rows[0][1], '≥99.5%', '新表格应精准插入段落之后、原有表格之前，且原表格修改无损保留');
  assert.deepEqual(savedPayloads[0].blocks.map((b) => b.type), ['paragraph', 'table', 'table'], 'blocks 顺序应严格反映插入位置');

  // 2. 点击「重新生成」必须紧贴在目标章节标题/按钮行正下方、正文内容之前展开
  findNodeByTestId(tree, 'wb-dg-regen-chapter-c1').props.onClick();
  tree = rerender();
  const secCardNode = findNodeByTestId(tree, 'wb-docgen-sec-chapter-c1');
  const secChildren = (secCardNode?.children || []).filter(Boolean);
  const regenIdx = secChildren.findIndex((n) => n?.props?.['data-testid'] === 'wb-dg-regen-inline-chapter-c1');
  const blocksIdx = secChildren.findIndex((n) => n?.props?.['data-testid'] === 'wb-dg-blocks-chapter-c1');
  assert.ok(regenIdx > 0 && blocksIdx > regenIdx, '重新生成面板必须紧贴在章节按钮行正下方、正文内容块之前展开');
  assert.ok(findNodeByTestId(secCardNode, 'wb-docgen-regen-panel'), '重新生成双框面板必须位于章节卡片子树内');
  findNodeByTestId(tree, 'wb-regen-input').props.onChange({ target: { value: '扩展写一下' } });
  tree = rerender();
  await findNodeByTestId(tree, 'wb-regen-send').props.onClick();
  tree = rerender();
  assert.equal(regenPayloads.length, 1);
  assert.equal(regenPayloads[0].previewOnly, true);
  assert.ok(findNodeByTestId(tree, 'wb-regen-result-preview'), '收到候选修订后下方生成结果框应渲染预览与表格');
  assert.ok(findNodeByTestId(tree, 'wb-regen-copy'));

  await findNodeByTestId(tree, 'wb-regen-replace').props.onClick();
  tree = rerender();
  assert.equal(applyCalls.length, 1);
  assert.equal(findNodeByTestId(tree, 'wb-docgen-regen-panel'), null, '点击替换后应关闭重新生成面板并更新正文');

  // 3. 切到 STEP 2 需求分析与 STEP 3 构建大纲，确认富文档画布、固定悬浮底部条与金鱼审大纲按钮就绪
  findNodeByTestId(tree, 'wb-docgen-step-analyze').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-analyze-paper'));
  assert.equal(findNodeByTestId(tree, 'wb-docgen-sticky-foot-analyze')?.props?.className, 'heluo-wb-dg-sticky-foot', 'STEP 2 底部操作条应固定悬浮');
  assert.ok(findNodeByTestId(tree, 'wb-docgen-to-outline-btn'));

  // 点击「形成大纲文档 →」后，在用户尚未点击左侧发送前应停留在 STEP 2，并在 STEP 2 底部悬浮条就近渲染待发送提示（不提前跳步）
  await findNodeByTestId(tree, 'wb-docgen-to-outline-btn').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-analyze-paper'), '用户未点击发送前应停留在 STEP 2，不提前跳步');
  const analyzeFoot = findNodeByTestId(tree, 'wb-docgen-sticky-foot-analyze');
  const analyzeCue = findNodeByTestId(analyzeFoot, 'wb-docgen-awaiting-send');
  assert.ok(analyzeCue, '待发送提示气泡应紧贴 STEP 2 底部操作按钮渲染');
  assert.equal(analyzeCue?.props?.['data-floating'], 'true', '需求文档底部提交提示应与故事拆分统一为按钮左侧悬浮气泡样式');
  assert.ok(JSON.stringify(analyzeCue).includes('heluo-wb-handoff-arrows'), '统一 DraftHandoffCue 应包含向左闪烁箭头动效');

  // 切入 STEP 3 验证富大纲画布（统一连续编辑器内联展示参考示例表格）、悬浮底部条与金鱼审大纲入口
  findNodeByTestId(tree, 'wb-docgen-step-outline').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-outline-paper'));
  const outlineFoot = findNodeByTestId(tree, 'wb-docgen-sticky-foot-outline');
  assert.equal(outlineFoot?.props?.className, 'heluo-wb-dg-sticky-foot', 'STEP 3 底部操作条应固定悬浮');
  assert.equal(findNodeByTestId(tree, 'wb-docgen-step-outline')?.props?.disabled, false);
  assert.ok(findNodeByTestId(tree, 'wb-docgen-outline-prev-btn'), 'STEP 3 底部应提供「← 上一步」返回需求分析');
  const outlineBody = findNodeByTestId(tree, 'wb-dg-body-outline-c1');
  assert.ok(outlineBody && outlineBody.props.contentEditable === true, 'STEP 3 大纲应使用同一套连续富文本画布');
  let outlineInitHtml = '';
  outlineBody.props.ref({ nodeType: 1, childNodes: [], set innerHTML(v) { outlineInitHtml = String(v ?? ''); }, get innerHTML() { return outlineInitHtml; } });
  assert.ok(outlineInitHtml.includes('<table') && outlineInitHtml.includes('触达率'), 'STEP 3 大纲画布必须内联渲染参考示例表格');
  assert.ok(findNodeByTestId(tree, 'wb-dg-add-tbl-outline-c1'), 'STEP 3 大纲工具栏应提供插入表格入口');
  assert.ok(findNodeByTestId(tree, 'wb-docgen-egm-outline-btn'), 'STEP 3 应提供金鱼审大纲入口');

  // 4. 切回 STEP 4，验证「← 上一步」按钮、连续画布删空段落不会残留顽固空行，以及「保存至需求平台」居中弹窗
  findNodeByTestId(tree, 'wb-docgen-step-draft').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-draft-prev-btn'), 'STEP 4 底部应提供「← 上一步」返回大纲');
  const step4Body = findNodeByTestId(tree, 'wb-dg-body-chapter-c1');
  fakeEditorEl.childNodes = [
    { nodeType: 1, tagName: 'P', childNodes: [{ nodeType: 3, nodeValue: '   ' }] },
    editedTableEl,
  ];
  step4Body.props.onInput({ currentTarget: fakeEditorEl });
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-dg-body-chapter-c1')?.props?.['data-value'], '', '单一连续画布中清空段落文字后自动剥离空段落，不再产生无法删除的空行');

  // 切到新建会话状态，验证未完成前序步骤时 STEP 2/3/4 Tab 严格置灰禁用
  await findNodeByTestId(tree, 'wb-docgen-land-submit').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-land-modal'), '点击确认落库应立即弹出居中落库进度弹窗');
  assert.ok(findNodeByTestId(tree, 'wb-docgen-land-modal-error'), '首次落库失败应在弹窗内醒目展示错误原因');
  assert.ok(findNodeByTestId(tree, 'wb-docgen-land-modal-retry'), '失败时应提供一键重试落库按钮');

  // 点击弹窗内「重试落库」 -> 成功展示 4 步进度与成功卡片
  await findNodeByTestId(tree, 'wb-docgen-land-modal-retry').props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-land-modal-success'), '重试成功后弹窗应展示成功落库与版本号');
  assert.ok(findNodeByTestId(tree, 'wb-docgen-land-modal-open-editor'), '成功后弹窗应提供打开 RDP 在线编辑按钮');
  assert.ok(findNodeByTestId(tree, 'wb-docgen-land-modal-copy-docid'), '成功后弹窗应提供复制 docId 按钮');
  assert.ok(findNodeByTestId(tree, 'wb-docgen-land-modal-my-docs'), '成功后弹窗应提供返回我的需求文档按钮');

  // 关闭弹窗后底部条保留「✓ 已落库 v0.1.0」查看入口，再次点击可重新打开结果弹窗
  findNodeByTestId(tree, 'wb-docgen-land-modal-close').props.onClick();
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-docgen-land-modal'), null);
  const viewLandBtn = findNodeByTestId(tree, 'wb-docgen-view-land-result-btn');
  assert.ok(viewLandBtn, '落库完成后底部操作条应保留快速查看结果按钮');
  viewLandBtn.props.onClick();
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-land-modal'), '点击底部已落库按钮应重新打开结果弹窗');

  // 5. 模拟用户点开右侧 .md 文件页签导致工作台卸载，再切回工作台重新挂载：必须自动恢复停留在智能生成业需文档及原步骤
  const remountHarness = createTreeHooksHarness();
  const { plugin: remountPlugin } = loadClientModule(source, { hooksRuntime: remountHarness.hooksRuntime });
  void remountPlugin;
  // 在同一插件实例下卸载并重新挂载同 sessionId 的 WorkbenchRoot
  const remountTreeHarness = createTreeHooksHarness();
  const prevSetState = treeHarness.hooksRuntime;
  void prevSetState;
  treeHarness.unmountAll();
  const restoredTree = treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-dg-wysiwyg' }));
  await new Promise((r) => setTimeout(r, 30));
  const restoredTree2 = treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-dg-wysiwyg' }));
  assert.ok(findNodeByTestId(restoredTree2, 'wb-docgen-workspace'), '切换右侧其他页签再切回工作台后必须保持在智能生成业需文档页面');
  assert.ok(findNodeByTestId(restoredTree2, 'wb-docgen-panel-draft'), '重新切回工作台后必须停留在先前的 STEP 4 初稿步骤');
  void restoredTree;
  void remountTreeHarness;

  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('DraftHandoffCue 在用户点击左侧发送（草稿清空或会话进入运行态）后自动消失且切页签不诈尸', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();
  const memoHooksRuntime = {
    ...treeHarness.hooksRuntime,
    useCallback: (fn, deps) => treeHarness.hooksRuntime.useMemo(() => fn, deps),
  };

  let draftText = '';
  const draftListeners = new Set();
  const setHostDraft = (val) => {
    draftText = String(val ?? '');
    for (const fn of [...draftListeners]) fn();
  };

  let sessSnap = { status: 'idle', messages: [] };
  const sessListeners = new Set();
  const updateHostSession = (next) => {
    sessSnap = next;
    for (const fn of [...sessListeners]) fn();
  };

  const activeSession = {
    sessionId: 'dg_auto_dismiss_1',
    revisionSeq: 2,
    docTitle: '服务方案变动主动提醒_业务需求说明书',
    templateId: 'business-req-v1.6',
    phase: 'analyze',
    analysisReady: false,
    analysisSections: [],
    clarification: { round: 0, understood: [], openQuestions: [], assumptions: [] },
    outline: [],
    chapters: [],
    pendingRevisions: {},
    egmReview: { status: 'idle', outlineStatus: 'idle', findingsSummary: '' },
    progress: {
      phase: 'analyze',
      phaseIndex: 2,
      totalPhases: 4,
      activityState: 'awaiting_send',
      awaitingSendTip: '「需求分析」已填入左侧对话框，请点击发送',
      percent: 15,
      stepLabel: '待在左侧发送需求分析提示词',
      completedChapters: 0,
      totalChapters: 0,
      elapsedMs: 0,
      estimatedRemainingMs: 0,
      startedAtMs: Date.now(),
    },
  };

  const { plugin } = loadClientModule(source, {
    hooksRuntime: memoHooksRuntime,
    fetchImpl: async (url) => {
      const u = new URL(url, 'http://127.0.0.1:48388');
      if (u.pathname.endsWith('/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            ready: true,
            profile: { name: '示例用户000001', loginCode: '000001', defaultTeamId: '', teams: [] },
            preferences: {
              rolePreset: 'req_mgr',
              visibleBoards: ['requirement'],
              boardOrder: ['requirement'],
              visibleDomains: ['requirement'],
              domainOrder: ['requirement'],
            },
          }),
        };
      }
      if (u.pathname.endsWith('/summary')) return { ok: true, status: 200, json: async () => ({ ok: true, boards: {}, todos: { totalCount: 0, categories: {} } }) };
      if (u.pathname.endsWith('/requirements')) return { ok: true, status: 200, json: async () => ({ ok: true, requirements: { items: [] }, stories: { items: [] } }) };
      if (u.pathname.endsWith('/rmp/my-docs')) return { ok: true, status: 200, json: async () => ({ ok: true, items: [], totalRows: 0 }) };
      if (u.pathname.endsWith('/docgen/sessions')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, activeSession, items: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  const bindingCtx = { sid: 'sess-auto-dismiss' };
  const fakeFace = {
    setDraft: (text) => setHostDraft(text),
    focus() {},
    state: {
      getSnapshot: () => ({ draft: draftText }),
      subscribe: (fn) => {
        draftListeners.add(fn);
        return () => draftListeners.delete(fn);
      },
    },
  };
  const fakeBinding = {
    ctx: bindingCtx,
    session: {
      getSnapshot: () => sessSnap,
      subscribe: (fn) => {
        sessListeners.add(fn);
        return () => sessListeners.delete(fn);
      },
    },
  };

  const ctx = createFakeClientContext({ withSidebarRight: true, withDraftFace: false });
  ctx.conversation = {
    input: {
      for: () => fakeFace,
    },
  };
  ctx.sessions = {
    binding: (sid) => (sid === 'sess-auto-dismiss' ? fakeBinding : null),
  };
  plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-auto-dismiss' }));

  let tree = rerender();
  await new Promise((r) => setTimeout(r, 30));
  tree = rerender();

  // 进入智能生成工作区（此时草稿尚未初始化完成，为空，绝不能误消提示）
  findNodeByTestId(tree, 'wb-req-clarify-btn').props.onClick();
  tree = rerender();
  await new Promise((r) => setTimeout(r, 30));
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-awaiting-send'), '草稿初始化延迟到达前不得误消待发送提示');

  // 宿主把提示词写入左侧草稿框（由空 -> 非空）：仍应保留提示
  setHostDraft('请帮我分析服务方案变动主动提醒需求');
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-awaiting-send'), '草稿填入后未发送前应继续展示提示');

  // 模拟用户点击左侧发送按钮：宿主立刻清空草稿框（非空 -> 空） -> 提示应瞬间自动消失
  setHostDraft('');
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-docgen-awaiting-send'), null, '用户点击发送清空草稿后应自动隐藏提示');

  // 模拟用户中途切去预览 .md 页签后重挂载工作台（此时后端仍未调工具，还是 awaiting_send）：已关闭提示不得诈尸
  treeHarness.unmountAll();
  rerender();
  await new Promise((r) => setTimeout(r, 30));
  rerender();
  await new Promise((r) => setTimeout(r, 30));
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-workspace'));
  assert.equal(findNodeByTestId(tree, 'wb-docgen-step-analyze')?.props?.disabled, false, '应已完成 DocgenWorkspace 会话拉取');
  assert.equal(findNodeByTestId(tree, 'wb-docgen-awaiting-send'), null, '发送后切走再切回工作台，已消失的提示不得重新弹出');

  // 验证第二路兜底：即便草稿未被清空，只要会话进入 streaming 或消息数增长，提示也能自动消失
  activeSession.revisionSeq = 3;
  activeSession.progress.awaitingSendTip = '「形成大纲文档」已填入左侧对话框，请点击发送';
  treeHarness.unmountAll();
  rerender();
  await new Promise((r) => setTimeout(r, 30));
  rerender();
  await new Promise((r) => setTimeout(r, 30));
  tree = rerender();
  assert.ok(findNodeByTestId(tree, 'wb-docgen-awaiting-send'), '新一轮 awaiting_send 应正常展示提示');
  updateHostSession({ status: 'streaming', messages: [{ role: 'user', content: 'hi' }] });
  tree = rerender();
  assert.equal(findNodeByTestId(tree, 'wb-docgen-awaiting-send'), null, '会话切入流式回复/新增消息时也应自动隐藏提示');

  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('批量 OA 审批弹窗与会话内可编辑 OA 审批表单卡片：不新开会话、原地改字段、支持追加文档与失败复用 busReqId 重试发送', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const treeHarness = createTreeHooksHarness();
  const memoHooksRuntime = {
    ...treeHarness.hooksRuntime,
    useCallback: (fn, deps) => treeHarness.hooksRuntime.useMemo(() => fn, deps),
  };

  const promptCalls = [];
  const oaSubmitPayloads = [];
  let failSyncOnce = true;

  const proposableDocs = [
    {
      docId: 'ID-OA-1',
      iid: 'IID-OA-1',
      code: 'DOC-OA-1',
      name: '示例业务需求A',
      version: '0.1.1',
      docType: '业务需求说明书',
      departmentName: '示例部门1',
      ownerName: '示例用户000001',
      createdDate: '2026-12-25',
      oaProposable: true,
      oaStateLabel: 'OA未提出',
    },
    {
      docId: 'ID-OA-2',
      iid: 'IID-OA-2',
      code: 'DOC-OA-2',
      name: '示例业务需求B',
      version: '0.2.1',
      docType: '业务需求说明书',
      departmentName: '示例部门1',
      ownerName: '示例用户000001',
      createdDate: '2026-12-24',
      oaProposable: true,
      oaStateLabel: 'OA未提出',
    },
  ];

  const { plugin } = loadClientModule(source, {
    hooksRuntime: memoHooksRuntime,
    fetchImpl: async (url, init) => {
      const u = new URL(url, 'http://127.0.0.1:48388');
      if (u.pathname.endsWith('/bootstrap')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            ready: true,
            profile: { name: '示例用户000001', loginCode: '000001', defaultTeamId: '', teams: [] },
            preferences: {
              rolePreset: 'req_mgr',
              visibleBoards: ['requirement'],
              boardOrder: ['requirement'],
              visibleDomains: ['requirement'],
              domainOrder: ['requirement'],
            },
          }),
        };
      }
      if (u.pathname.endsWith('/summary')) return { ok: true, status: 200, json: async () => ({ ok: true, boards: {}, todos: { totalCount: 0, categories: {} } }) };
      if (u.pathname.endsWith('/requirements')) return { ok: true, status: 200, json: async () => ({ ok: true, requirements: { items: [] }, stories: { items: [] } }) };
      if (u.pathname.endsWith('/rmp/my-docs')) return { ok: true, status: 200, json: async () => ({ ok: true, items: proposableDocs, totalRows: 2 }) };
      if (u.pathname.endsWith('/rmp/oa/proposable')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, applicantName: '示例用户000001', total: 2, items: proposableDocs }) };
      }
      if (u.pathname.endsWith('/prompt/build')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        promptCalls.push(body);
        return { ok: true, status: 200, json: async () => ({ ok: true, prompt: `批量OA提示词（${body.docs.length}份）` }) };
      }
      if (u.pathname.endsWith('/rmp/oa/propose')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        oaSubmitPayloads.push(body);
        if (failSyncOnce) {
          failSyncOnce = false;
          return {
            ok: false,
            status: 502,
            json: async () => ({
              ok: false,
              error: {
                code: 'UNAVAILABLE',
                message: '业务需求申请单已创建（busReqId: 9100000888），但同步 OA 失败：网关超时',
              },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            busReqId: body.busReqId || '9100000888',
            requirementName: body.requirementName,
            docCount: body.docs.length,
            assignTime: `${body.assignDate} 00:00:00`,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  // 1. 顶部不再渲染重复的「批量 OA 审批」按钮，统一使用勾选栏中的「批量OA审批」并写入当前会话（绝不新开会话）
  let openedNewSession = 0;
  const ctx = createFakeClientContext({ withSidebarRight: true, withDraftFace: true });
  ctx.uiWorkspace = { openWorkspace: async () => { openedNewSession += 1; } };
  plugin.apply(ctx);
  const tabSlot = ctx.registeredSlots.find((s) => s.meta.name === 'sidebar.right.pane.tab');
  const rerender = () => treeHarness.renderTree(tabSlot.component({ sessionId: 'sess-batch-oa' }));

  rerender();
  await new Promise((r) => setTimeout(r, 30));
  let tree = rerender();

  assert.equal(findNodeByTestId(tree, 'wb-mydoc-portal-btn'), null, '顶部不再展示「需求平台 ↗」链接');
  assert.equal(findNodeByTestId(tree, 'wb-mydoc-chk-ID-OA-1'), null, '未点击顶部「批量OA审批」前不应显示复选框');
  const toggleBtn = findNodeByTestId(tree, 'wb-mydoc-batch-oa-toggle');
  assert.ok(toggleBtn, '顶部应常驻「批量OA审批」切换按钮');
  toggleBtn.props.onClick();
  tree = rerender();
  findNodeByTestId(tree, 'wb-mydoc-chk-ID-OA-1').props.onChange();
  tree = rerender();
  findNodeByTestId(tree, 'wb-mydoc-chk-ID-OA-2').props.onChange();
  tree = rerender();
  const batchSubmit = findNodeByTestId(tree, 'wb-mydoc-oa-batch-submit');
  assert.ok(batchSubmit);
  assert.match(batchSubmit.children.join(''), /提交批量OA审批.*2/u);
  await batchSubmit.props.onClick();
  tree = rerender();

  assert.equal(openedNewSession, 0, '批量OA审批必须写入当前会话草稿箱，绝不新开会话');
  assert.equal(promptCalls.length, 1);
  assert.equal(promptCalls[0].actionKey, 'req.oa.propose');
  assert.equal(promptCalls[0].docs.length, 2);
  assert.equal(ctx.sessionInput.setDraftCalls.length, 1);
  assert.equal(findNodeByTestId(tree, 'wb-handoff-banner')?.props?.['data-floating'], 'true', '批量OA审批后应就近展示浮层提示');

  // 2. 测试会话内可编辑「OA 需求提出审批单」卡片（经 forgeReqDeliverablesDefinition 折叠并由 ReqDeliverableTailCard 渲染）
  const def = plugin.forgeReqDeliverablesDefinition;
  let st = def.start({}, { event: { type: 'turn/start', data: { turn: 9 } } });
  st = def.update({ state: st }, {
    event: {
      type: 'tool/call',
      data: { turn: 9, callId: 'call-oa-1', name: 'forge_workbench_oa_req_propose' },
    },
  });
  st = def.update({ state: st }, {
    event: {
      type: 'tool/result',
      surfaceOp: 'append',
      data: {
        turn: 9,
        message: {
          isError: false,
          source: { callId: 'call-oa-1' },
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              mode: 'draft',
              oaDraft: {
                draftId: 'oa_draft_card_1',
                applicantName: '示例用户000001',
                assignDate: '2026-12-25',
                requirementName: 'AI 生成的初始需求名称',
                demandBackground: 'AI 生成的背景分析',
                description: 'AI 生成的需求概述',
                docs: [proposableDocs[0]],
              },
            }),
          }],
        },
      },
    },
  });
  const loc = def.buildLocationData({ state: st }, 'turn', null);
  assert.equal(loc.value.oaDrafts.length, 1);

  const tailHarness = createTreeHooksHarness();
  const tailHooksRuntime = {
    ...tailHarness.hooksRuntime,
    useCallback: (fn, deps) => tailHarness.hooksRuntime.useMemo(() => fn, deps),
  };
  const { plugin: tailPlugin } = loadClientModule(source, {
    hooksRuntime: tailHooksRuntime,
    fetchImpl: async (url, init) => {
      const u = new URL(url, 'http://127.0.0.1:48388');
      if (u.pathname.endsWith('/rmp/oa/proposable')) {
        return { ok: true, status: 200, json: async () => ({ ok: true, items: proposableDocs }) };
      }
      if (u.pathname.endsWith('/rmp/oa/propose')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        oaSubmitPayloads.push(body);
        if (failSyncOnce) {
          failSyncOnce = false;
          return {
            ok: false,
            status: 502,
            json: async () => ({
              ok: false,
              error: {
                code: 'UNAVAILABLE',
                message: '业务需求申请单已创建（busReqId: 9100000888），但同步 OA 失败：网关超时',
              },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            busReqId: body.busReqId || '9100000888',
            requirementName: body.requirementName,
            docCount: body.docs.length,
            assignTime: `${body.assignDate} 00:00:00`,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  const turnObj = { data: new Map([[loc.key, loc.value]]) };
  const renderCard = () => tailHarness.renderTree(
    tailPlugin.ReqDeliverableTailCard({ turn: turnObj }),
  );
  let cardTree = renderCard();

  assert.ok(findNodeByTestId(cardTree, 'wb-oa-card-oa_draft_card_1'), '会话回复下方应渲染可编辑 OA 审批表单卡片');
  // 原地编辑需求名称、背景、概述
  findNodeByTestId(cardTree, 'wb-oa-card-name-oa_draft_card_1').props.onChange({ target: { value: '用户微调后的需求名称' } });
  findNodeByTestId(cardTree, 'wb-oa-card-bg-oa_draft_card_1').props.onChange({ target: { value: '用户微调后的背景分析' } });
  findNodeByTestId(cardTree, 'wb-oa-card-desc-oa_draft_card_1').props.onChange({ target: { value: '用户微调后的需求概述' } });
  cardTree = renderCard();

  // 首次点击「发送 OA 审批」：遇到第 2 步失败，保留 busReqId 并切换为「重试同步 OA」
  await findNodeByTestId(cardTree, 'wb-oa-card-submit-oa_draft_card_1').props.onClick();
  cardTree = renderCard();
  assert.equal(oaSubmitPayloads.length, 1);
  assert.equal(oaSubmitPayloads[0].confirmed, true);
  assert.equal(oaSubmitPayloads[0].requirementName, '用户微调后的需求名称');
  assert.ok(findNodeByTestId(cardTree, 'wb-oa-card-err-oa_draft_card_1'));
  assert.equal(
    findNodeByTestId(cardTree, 'wb-oa-card-submit-oa_draft_card_1').children.join(''),
    '重试同步 OA',
    '第 2 步失败后应保留 busReqId 并提供一键重试同步 OA',
  );

  // 再次点击「重试同步 OA」：复传 busReqId，成功后原地展示绿色成功态
  await findNodeByTestId(cardTree, 'wb-oa-card-submit-oa_draft_card_1').props.onClick();
  cardTree = renderCard();
  assert.equal(oaSubmitPayloads.length, 2);
  assert.equal(oaSubmitPayloads[1].busReqId, '9100000888', '重试发送必须复用已有 busReqId，绝不重复建单');
  const okBanner = findNodeByTestId(cardTree, 'wb-oa-card-success-oa_draft_card_1');
  assert.ok(okBanner && JSON.stringify(okBanner).includes('9100000888'));

  for (const disposer of ctx.effects) {
    if (typeof disposer === 'function') disposer();
  }
});

test('P13 cross-session handoff guard: preserves storySplitTarget & future subview payloads across openWorkspace and startSession fallback', async () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const { plugin } = loadClientModule(source);

  // 1. 直接验证 registerSessionHandoff -> consumeSessionHandoff 保留 storySplitTarget 与通用扩展路由字段
  plugin.registerSessionHandoff('sess-story-new-1', {
    domain: 'requirement',
    subTab: 'reqs',
    openDocgenWorkspace: false,
    storySplitTarget: {
      requirementId: 'req-1009',
      requirementNo: 'REQ-MOCK-1009',
      requirementName: '示例需求',
      step: 'context',
    },
    customFutureSubView: 'defect-triage',
    collapseProgress: true,
    awaitingSendTip: '「生成故事摘要」已填入左侧对话框，请点击发送',
  });
  const consumed = plugin.consumeSessionHandoff('sess-story-new-1');
  assert.ok(consumed, '新会话挂载时应能消费已登记的来源承接上下文');
  assert.equal(consumed.domain, 'requirement');
  assert.equal(consumed.subTab, 'reqs');
  assert.equal(consumed.openDocgenWorkspace, false);
  assert.deepEqual({ ...consumed.storySplitTarget }, {
    requirementId: 'req-1009',
    requirementNo: 'REQ-MOCK-1009',
    requirementName: '示例需求',
    step: 'context',
  });
  assert.equal(consumed.customFutureSubView, 'defect-triage', '未来新增子页面定位字段不得被白名单静默丢弃');
  assert.equal(consumed.collapseProgress, true);
  assert.equal(consumed.awaitingSendTip, '「生成故事摘要」已填入左侧对话框，请点击发送');

  // 2. 验证 writeDraftInNewSession 在兜底 startSession 分支也登记了 __next__ 承接上下文
  const startedPrompts = [];
  const bridgeFallback = plugin.resolveDraftBridge({
    sessionId: 'sess-origin',
    uiWorkspace: {
      startSession(_ws, opts) {
        startedPrompts.push(opts?.prompt || '');
      },
    },
  });
  const resFallback = await bridgeFallback.writeDraftInNewSession('测试故事拆分提示词', [], {
    domain: 'requirement',
    subTab: 'reqs',
    openDocgenWorkspace: false,
    storySplitTarget: {
      requirementId: 'req-1009',
      requirementNo: 'REQ-MOCK-1009',
      requirementName: '示例需求',
      step: 'context',
    },
    awaitingSendTip: '「生成故事摘要」已填入左侧对话框，请点击发送',
  });
  assert.equal(resFallback.ok, true);
  assert.equal(startedPrompts.length, 1);
  const consumedFallback = plugin.consumeSessionHandoff('sess-brand-new-2');
  assert.ok(consumedFallback?.storySplitTarget, '兜底 startSession 通道新会话也必须能还原 storySplitTarget');
  assert.equal(consumedFallback.storySplitTarget.requirementId, 'req-1009');

  // 3. 验证 writeDraftInNewSession 在 openWorkspace 主通道按新 sessionId 精准绑定 storySplitTarget
  const openedDrafts = [];
  const bridgeMain = plugin.resolveDraftBridge({
    sessionId: 'sess-origin',
    workspaces: {
      list: {
        getSnapshot: () => ({ items: [{ workspaceId: 'ws-1', sessionIds: ['sess-origin'] }] }),
      },
    },
    sessions: {
      binding: () => ({
        ctx: {},
      }),
    },
    conversation: {
      input: {
        for: () => ({
          setDraft(text) {
            openedDrafts.push(text);
          },
          focus() {},
        }),
      },
    },
    uiWorkspace: {
      async openWorkspace(_wsId, cb) {
        cb('sess-openws-3');
      },
    },
  });
  const resMain = await bridgeMain.writeDraftInNewSession('主通道故事拆分提示词', [], {
    domain: 'requirement',
    subTab: 'reqs',
    openDocgenWorkspace: false,
    storySplitTarget: {
      requirementId: 'req-1005',
      requirementNo: 'REQ-MOCK-1005',
      requirementName: '无条目补拆需求',
      step: 'context',
    },
    awaitingSendTip: '「生成故事摘要」已填入左侧对话框，请点击发送',
  });
  assert.equal(resMain.ok, true);
  assert.equal(resMain.sessionId, 'sess-openws-3');
  assert.equal(openedDrafts[0], '主通道故事拆分提示词');
  const consumedMain = plugin.consumeSessionHandoff('sess-openws-3');
  assert.ok(consumedMain?.storySplitTarget, 'openWorkspace 主通道新会话必须按 sessionId 精准还原 storySplitTarget');
  assert.equal(consumedMain.storySplitTarget.requirementId, 'req-1005');
});

test('UnifiedRichEditor 需求文档双向转换：段落(加粗/小标题)+表格+带缩放尺寸图片无损往返', () => {
  const source = readFileSync(CLIENT_PATH, 'utf8');
  const { plugin } = loadClientModule(source);
  assert.equal(typeof plugin.docgenBlocksToRichHtml, 'function');
  assert.equal(typeof plugin.richDomToDocgenBlocks, 'function');

  const inputBlocks = [
    { type: 'paragraph', text: '**背景说明**\n\u3000\u3000覆盖日终对账与预警场景' },
    {
      type: 'table',
      caption: '规则对照表',
      headers: ['字段', '口径'],
      rows: [['回溯天数', '90天'], ['导出格式', 'CSV/Excel']],
    },
    {
      type: 'image',
      assetId: 'asset-001',
      caption: '架构示意图',
      fileName: 'arch.png',
      mimeType: 'image/png',
      widthPx: 640,
      heightPx: 360,
      displayWidthPx: 320,
      widthScale: '50%',
    },
  ];
  const html = plugin.docgenBlocksToRichHtml(inputBlocks, { 'asset-001': 'blob:mock-arch' });
  assert.ok(html.includes('<strong>背景说明</strong>'), '加粗语法应转为 <strong>');
  assert.ok(html.includes('<p>\u3000\u3000覆盖日终对账与预警场景</p>'), '中文全角缩进 2 字符必须在富文本 HTML 内保持原样呈现，所见即所得');
  assert.ok(html.includes('<table data-tbl-caption="规则对照表">'), '表格应保留 data-tbl-caption 与原生 table 结构');
  assert.ok(html.includes('<th>字段</th><th>口径</th>') && html.includes('<td>90天</td>'), '表头与数据单元格应完整渲染');
  assert.ok(
    html.includes('data-img-id="asset-001"')
    && html.includes('data-img-scale="50%"')
    && html.includes('src="blob:mock-arch"')
    && html.includes('style="width:320px;"'),
    '图片应绑定 blobUrl、按真实像素宽度与缩放刻度渲染（而非画布百分比）',
  );

  // 验证图片缩放按图片自身真实尺寸计算：小图绝不拉满画布，超宽图按可见宽缩放
  assert.equal(typeof plugin.computeImageScaleWidthPx, 'function');
  assert.equal(plugin.computeImageScaleWidthPx(240, 530, '100%'), 240, '240px 小图 100% 应保持自身 240px，不得拉满 530px 画布');
  assert.equal(plugin.computeImageScaleWidthPx(240, 530, '50%'), 120, '240px 小图 50% 应缩放到 120px');
  assert.equal(plugin.computeImageScaleWidthPx(240, 530, '30%'), 72, '240px 小图 30% 应缩放到 72px');
  assert.equal(plugin.computeImageScaleWidthPx(1200, 530, '100%'), 530, '1200px 超宽图 100% 应适配 530px 可见宽');
  assert.equal(plugin.computeImageScaleWidthPx(1200, 530, '50%'), 265, '1200px 超宽图 50% 应立竿见影缩小为 265px');
  assert.equal(plugin.computeImageScaleWidthPx(1200, 530, '30%'), 159, '1200px 超宽图 30% 应缩小为 159px');
  assert.equal(plugin.computeImageScaleWidthPx(240, 530, ''), 0, '重置应返回 0 表示清除自定义宽度');

  // 构造模拟 DOM 反向解析回 blocks，验证无损保序与小标题/图片像素缩放保留
  const mkCell = (tag, text) => ({ nodeType: 1, tagName: tag, textContent: text, childNodes: [{ nodeType: 3, nodeValue: text }] });
  const mkTr = (cells) => ({
    nodeType: 1,
    tagName: 'TR',
    childNodes: cells,
    querySelectorAll: (sel) => cells.filter((c) => sel.toUpperCase().split(',').map((s) => s.trim()).includes(c.tagName)),
  });
  const mockRoot = {
    nodeType: 1,
    childNodes: [
      { nodeType: 1, tagName: 'H4', childNodes: [{ nodeType: 3, nodeValue: '背景说明' }] },
      { nodeType: 1, tagName: 'P', childNodes: [{ nodeType: 3, nodeValue: '\u3000\u3000覆盖日终对账与预警场景' }] },
      {
        nodeType: 1,
        tagName: 'TABLE',
        getAttribute: (k) => (k === 'data-tbl-caption' ? '规则对照表' : ''),
        querySelectorAll: (sel) => (sel === 'tr'
          ? [
            mkTr([mkCell('TH', '字段'), mkCell('TH', '口径')]),
            mkTr([mkCell('TD', '回溯天数'), mkCell('TD', '90天')]),
            mkTr([mkCell('TD', '导出格式'), mkCell('TD', 'CSV/Excel')]),
          ]
          : []),
      },
      {
        nodeType: 1,
        tagName: 'P',
        querySelector: (sel) => (sel.includes('img') ? {} : null),
        childNodes: [
          {
            nodeType: 1,
            tagName: 'IMG',
            style: { width: '192px' },
            getAttribute: (k) => ({ 'data-img-id': 'asset-001', 'data-img-scale': '30%', alt: '架构示意图' }[k] || ''),
          },
        ],
      },
    ],
  };

  const parsed = plugin.richDomToDocgenBlocks(mockRoot, [{
    assetId: 'asset-001',
    fileName: 'arch.png',
    mimeType: 'image/png',
    widthPx: 640,
    heightPx: 360,
  }]);
  assert.deepEqual(Array.from(parsed, (b) => b.type), ['paragraph', 'table', 'image'], '解析结果应严格保持 段落→表格→图片 顺序');
  assert.equal(parsed[0].text, '**背景说明**\n\u3000\u3000覆盖日终对账与预警场景', 'H4 小标题与带 2 字符缩进正文应完整保留');
  assert.equal(parsed[1].caption, '规则对照表');
  assert.deepEqual(Array.from(parsed[1].headers), ['字段', '口径']);
  assert.deepEqual(Array.from(parsed[1].rows, (r) => Array.from(r)), [['回溯天数', '90天'], ['导出格式', 'CSV/Excel']]);
  assert.equal(parsed[2].assetId, 'asset-001');
  assert.equal(parsed[2].displayWidthPx, 192, '用户点击 30% 缩放后应无损回写像素宽度 displayWidthPx');
  assert.equal(parsed[2].widthScale, '30%', '用户点击 30% 缩放后应无损回写 widthScale');
});
