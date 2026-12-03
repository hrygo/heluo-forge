// 对话入口 → 技能管理页面定位：加载实际客户端包，按真实装配走完「回答下方点入口 → 开面板 → 页签切换、目标行定位或企业库搜索」。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const bundle = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
const KEY = "skills-manager-query";
const tick = () => new Promise(resolve => setImmediate(resolve));
const originalFetch = globalThis.fetch;
const rowMeta = (items, total = items.length) => ({ kind: "search", query: "周报", total, failed: [], items });
const LOCAL_HIT = { name: "weekly-report", label: "DSH", where: "local", source: "dsh", state: "enabled" };
const ENTERPRISE_HIT = { name: "test-ai-skill", where: "enterprise", version: "0.0.1", state: null };
const SKILL = { name: "weekly-report", declaredName: "weekly-report", description: "生成项目周报", enabled: true, loadable: true, modelInvocable: true, userInvocable: true };

/**
 * 一份独立的客户端包实例。定位存储是包内状态，每个场景各启动一次。
 * `location` 是 Host 已保存的入口位置；假 React 不挂载 DOM，副作用按依赖比较收集后由用例显式执行。
 */
function boot({ location = "both" } = {}) {
  let definition, cursor = 0, outerState = [], innerState = [], effects = [];
  let state = outerState;
  const registered = new Map(), selectedPanels = [], fetched = [], definitions = [];
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(child => child != null && typeof child !== "boolean") }),
    useState(initial) {
      // 更新函数绑定钩子调用时的那份存储：页面状态可以在渲染之外（例如定位订阅里）被更新。
      const index = cursor++, store = state;
      if (!(index in store)) store[index] = typeof initial === "function" ? initial() : initial;
      return [store[index], next => { store[index] = typeof next === "function" ? next(store[index]) : next; }];
    },
    useRef(value) { const index = cursor++; return state[index] || (state[index] = { current: value }); },
    useEffect(effect, deps) {
      const index = cursor++, slot = state[index];
      const changed = !slot || !deps || deps.length !== slot.deps?.length || deps.some((item, at) => !Object.is(item, slot.deps[at]));
      if (changed) { state[index] = { deps }; effects.push(effect); }
    },
    useLayoutEffect() { cursor++; },
    useMemo: fn => fn(),
    useCallback: fn => fn,
    useContext: () => ({}),
    useId: () => "id",
    Fragment: Symbol.for("react.fragment"),
  };
  const primitives = {
    Button: props => react.createElement("button", { variant: props.variant, size: props.size, "aria-label": props["aria-label"], disabled: props.disabled, onClick: props.onClick }, props.children),
    Input: props => react.createElement("input", { value: props.value, placeholder: props.placeholder, "aria-label": props["aria-label"], onChange: props.onChange }),
    Modal: () => null,
    SegmentedTabs: props => react.createElement("div", { className: props.className, "data-value": props.value, onChange: props.onChange }, (props.items ?? []).map(item => react.createElement("span", { key: item.value, "data-tab": item.value }, item.label))),
    Menu: props => react.createElement("div", { "data-menu-open": props.open }, props.anchor),
  };
  globalThis.fetch = async url => {
    const path = String(url), prefix = "/api/forge-skills-manager";
    const route = path.slice(path.indexOf(prefix) + prefix.length);
    fetched.push(route);
    const reply = (status, data) => ({ ok: status === 200, status, json: async () => (status === 200 ? { data } : { ok: false, outcome: "rejected", code: "error.proto.rejected", error: "unexpected request: " + route }) });
    if (route === "/sidebar-entry") return reply(200, { ok: true, location, enabled: location !== "settings" });
    if (route === "/state") return reply(200, {
      roots: [
        { key: "dsh", path: "/u/.dsh/skills", label: "DSH", mutable: true, toggleable: true, native: true, rank: 400, scope: "user", exists: true, truncated: false, enabled: true, categories: [], skills: [SKILL] },
        { key: "codex", path: "/u/.codex/skills", label: "Codex", mutable: false, toggleable: true, native: false, rank: 510, scope: "user", exists: true, truncated: false, enabled: true, categories: [], skills: [{ ...SKILL }] },
      ],
      writeDestinations: [], projects: [], summary: { total: 1, enabled: 1, disabled: 0, issues: 0 }, trash: [], warnings: [],
    });
    if (route.startsWith("/nacos/list?")) return reply(200, { configured: true, items: [], page: 1, pageSize: 20, total: 0 });
    return reply(400);
  };
  new Function("window", bundle)({ __ModuleLoader__: { load(value) { definition = value; } } });
  const client = definition.factory(id => {
    if (id === "react") return react;
    if (id === "react/jsx-runtime") return { jsx: react.createElement, jsxs: react.createElement, Fragment: react.Fragment };
    if (id.startsWith("react-dom")) return { createPortal: node => node };
    if (id === "@deepseek-ai/dsh-client-ui-primitives") return primitives;
    throw new Error("unexpected require: " + id);
  });
  const t = (key, params = {}) => String(client.DICT.zh[key] || key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? `{${name}}`));
  client.apply({
    effect(fn) { fn(); },
    inject(deps, callback) {
      if (deps.includes("layout")) callback({ layout: { selectPanel(id) { selectedPanels.push(id); }, panelInfo: { getSnapshot: () => ({ activePanelId: null }) } } });
      if (deps.includes("uiConversation")) callback({ uiConversation: { events: { register(node) { definitions.push(node); return () => {}; } } } });
    },
    locale: { register: () => () => {}, bind: () => t },
    slots: { inject: (name, factory) => { factory(); }, register: (options, component) => { registered.set(`${options.name}:${options.key ?? options.id ?? ""}`, component); return () => {}; } },
  });
  let tree;
  /** 渲染技能管理面板：外层持有页签与筛选，内层是视图自己的状态。 */
  function render() {
    state = outerState; cursor = 0;
    const shell = registered.get("main:skills-manager")?.({});
    if (!shell) { tree = null; return; }
    const section = shell.children.find(node => typeof node?.type === "function");
    state = innerState; cursor = 0;
    const view = section.type(section.props);
    tree = view.type(view.props);
  }
  const runEffects = () => effects.splice(0).forEach(effect => effect());
  /** 渲染并执行到期副作用，直到没有新的副作用；状态更新不会自动重渲染，所以每轮都显式渲染。 */
  async function settle() { for (let round = 0; round < 5; round++) { render(); runEffects(); await tick(); } render(); }
  const nodes = (node = tree, out = []) => {
    if (node == null || typeof node !== "object") return out;
    if (typeof node.type === "function") { let rendered = null; try { rendered = node.type({ ...node.props, children: node.children }); } catch {} nodes(rendered, out); }
    out.push(node);
    (node.children ?? []).forEach(child => nodes(child, out));
    return out;
  };
  const text = node => typeof node === "string" || typeof node === "number" ? String(node) : !node || typeof node !== "object" ? "" : Array.isArray(node) ? node.map(text).join("") : text(node.children);
  /** 像宿主会话引擎那样驱动已登记的节点定义，得到挂在某一轮上的查询结果。 */
  function turnOf(events) {
    let turnState;
    for (const event of events) {
      const match = definitions[0].match(event);
      if (!match) continue;
      turnState = turnState ? definitions[0].update({ state: turnState }, { event, role: match.role }) : definitions[0].start({}, { event, role: match.role });
    }
    const value = definitions[0].buildLocationData({ state: turnState }, "turn", null)?.value;
    return { data: { get: key => (key === KEY ? value : undefined) } };
  }
  const call = (callId, name, args) => ({ type: "tool/call", data: { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) } });
  const result = (callId, meta) => ({ type: "tool/result", data: { turn: 1, step: 1, message: { isError: false, source: { callId } }, meta } });
  const withOwnHooks = fn => { state = []; cursor = 0; return fn(); };
  /** 渲染回答下方的入口并返回其中的按钮。 */
  const entryButtons = turn => withOwnHooks(() => nodes(registered.get(`conversation.chat.turnTail:${KEY}`)({ turn, seq: 12 })).filter(node => node.type === "button"));
  /** 渲染思考过程里的工具行并返回其中的按钮。 */
  const rowButtons = block => withOwnHooks(() => nodes(registered.get("tool.call.toolview:skills_search")({ phase: "result", block })).filter(node => node.type === "button"));
  /** 入口组件本身不使用钩子；求值到它，判断这一轮是否什么都不渲染。 */
  const entryRendersNothing = turn => { const element = registered.get(`conversation.chat.turnTail:${KEY}`)({ turn, seq: 3 }); return element.type(element.props) === null; };
  return {
    registered, selectedPanels, settle, nodes, text, rowButtons, entryButtons, entryRendersNothing, turnOf, call, result,
    lists: () => fetched.filter(route => route.startsWith("/nacos/list?")),
    activeTab: () => nodes().find(node => node.props.className === "dssm-scope-tabs").props["data-value"],
    skillRows: name => nodes().filter(node => node.props["data-skill"] === name),
  };
}

try {
  // 1. 本地技能：回答下方的入口 → 开面板 → 全局页签，列表不筛选，目标行被标记定位
  {
    const app = boot();
    assert.deepEqual([...app.registered.keys()].filter(key => key.startsWith("tool.call.toolview:")), ["tool.call.toolview:skills_search", "tool.call.toolview:skills_detail"]);
    assert.ok(app.registered.has(`conversation.chat.turnTail:${KEY}`), "回答下方登记了入口");
    await tick();
    await app.settle();
    assert.equal(app.activeTab(), "user");
    assert.equal(app.selectedPanels.length, 0, "没有人点入口时不会自己打开面板");

    const meta = rowMeta([LOCAL_HIT, ENTERPRISE_HIT]);
    const turn = app.turnOf([app.call("c1", "read", { path: "x" }), app.result("c1", { kind: "read" }), app.call("c2", "skills_search", { query: "周报" }), app.result("c2", meta)]);
    assert.deepEqual(app.rowButtons({ kind: "tool-result", call: { argsRaw: "{}" }, isError: false, content: [], meta }), [], "思考过程里的工具行没有按钮");

    const entryTexts = ["打开技能管理", "weekly-reportDSH", "test-ai-skill企业技能库 · 0.0.1"];
    assert.deepEqual(app.entryButtons(turn).map(node => app.text(node)), entryTexts, "技能本身是胶囊，通用入口只有一个且在标题行");
    const byText = label => app.entryButtons(turn).find(node => app.text(node) === label);
    const local = byText("weekly-reportDSH"), open = byText("打开技能管理");
    local.props.onClick();
    assert.deepEqual(app.selectedPanels, ["skills-manager"], "入口打开技能管理面板");
    await app.settle();
    assert.equal(app.activeTab(), "user");
    assert.deepEqual(app.nodes().filter(node => node.type === "input" && node.props.value === "weekly-report"), [], "定位不往搜索框里填技能名");
    assert.deepEqual(app.nodes().filter(node => node.props["data-source-key"]).map(node => [node.props["data-source-key"], node.props.className]), [["dsh", "dssm-source"], ["codex", "dssm-source"]], "两个来源都还在列表里，定位没有筛掉任何来源");
    assert.deepEqual(app.skillRows("weekly-report").map(node => node.props["data-root"]), ["dsh"], "只展开目标所在的来源；另一个来源里同名的技能保持原来的折叠状态，不参与定位");
    const located = app.skillRows("weekly-report")[0];
    assert.equal(located.props["data-located"], "true");
    assert.equal(typeof located.props.ref, "function", "目标行带定位引用，挂载时滚动并高亮");
    assert.deepEqual(app.lists(), [], "本地技能不触碰企业库");
    assert.deepEqual(app.entryButtons(turn).map(node => app.text(node)), entryTexts, "入口在定位之后仍然可用");

    open.props.onClick();
    assert.deepEqual(app.selectedPanels, ["skills-manager", "skills-manager"], "通用入口打开面板");
    await app.settle();
    assert.equal(app.activeTab(), "user", "通用入口不改变页签");
    assert.deepEqual(app.skillRows("weekly-report").map(node => node.props["data-located"] ?? null), [null], "通用入口清掉上一次的定位标记");

    byText("test-ai-skill企业技能库 · 0.0.1").props.onClick();
    await app.settle();
    assert.equal(app.activeTab(), "repositories", "企业库技能的入口把页面带到发现页签");
    assert.deepEqual(app.lists(), ["/nacos/list?q=test-ai-skill&page=1"], "发现页只用技能名称搜索一次，没有作废的空搜索");

    byText("打开技能管理").props.onClick();
    await app.settle();
    assert.equal(app.activeTab(), "repositories", "通用入口保留当前页签");
    assert.deepEqual(app.lists(), ["/nacos/list?q=test-ai-skill&page=1", "/nacos/list?q=&page=1"], "通用入口清掉发现页上的搜索词，回到完整列表");
    assert.deepEqual(app.nodes().filter(node => node.type === "input" && node.props.value), [], "搜索框已清空");
  }

  // 2. 面板尚未挂载时点了入口：先开面板，挂载后补做那次定位
  {
    const app = boot();
    await tick();
    const pill = app.entryButtons(app.turnOf([app.call("c1", "skills_search", { query: "x" }), app.result("c1", rowMeta([LOCAL_HIT]))])).find(node => app.text(node) === "weekly-reportDSH");
    pill.props.onClick();
    assert.deepEqual(app.selectedPanels, ["skills-manager"]);
    await app.settle();
    assert.equal(app.activeTab(), "user");
    assert.equal(app.skillRows("weekly-report")[0]?.props["data-located"], "true", "挂载后补做挂载前登记的定位");
  }

  // 3. 两个来源下有同名技能：按来源键与名称定位到入口指向的那一个；来源不在当前页签时退回按名称
  {
    const app = boot();
    await tick();
    await app.settle();
    const located = () => app.skillRows("weekly-report").filter(node => node.props["data-located"] === "true").map(node => node.props["data-root"]);
    const pillOf = (...events) => app.entryButtons(app.turnOf(events)).find(node => node.props.className === "dssm-qentry-skill");
    pillOf(app.call("c1", "skills_search", { query: "x" }), app.result("c1", rowMeta([LOCAL_HIT]))).props.onClick();
    await app.settle();
    assert.deepEqual(located(), ["dsh"], "入口指向 DSH 来源时只定位那一份副本");
    const foreign = pillOf(app.call("c2", "skills_search", { query: "x" }), app.result("c2", rowMeta([{ ...LOCAL_HIT, source: "claude", label: "Claude Code" }])));
    assert.equal(app.text(foreign), "weekly-reportClaude Code");
    foreign.props.onClick();
    await app.settle();
    assert.deepEqual(located(), ["dsh"], "来源不在这一页时按名称取第一个包含它的来源，只展开并定位那一处");
  }

  // 4. 这一轮没有查询技能：没有入口
  {
    const app = boot();
    await tick();
    assert.equal(app.entryRendersNothing(app.turnOf([app.call("c1", "read", {}), app.result("c1", { kind: "read" })])), true, "没有查询结果的一轮不渲染入口");
    assert.equal(app.entryRendersNothing(undefined), true, "没有轮次数据时也不渲染");
    assert.equal(app.entryRendersNothing(app.turnOf([app.call("c1", "skills_search", {}), app.result("c1", { kind: "search", total: 0, items: [], failed: [] })])), true, "查询过但没有命中也没有失败时同样不渲染");
  }

  // 5. 入口位置为「仅设置」：没有侧边栏面板，入口不放按钮也不打开面板
  {
    const app = boot({ location: "settings" });
    await tick();
    await app.settle();
    assert.equal(app.registered.has("main:skills-manager"), false, "仅设置时不提供侧边栏面板");
    assert.deepEqual(app.entryButtons(app.turnOf([app.call("c1", "skills_search", {}), app.result("c1", rowMeta([LOCAL_HIT]))])), []);
    assert.deepEqual(app.selectedPanels, []);
  }
  console.log("query-row-entry passed");
} finally {
  globalThis.fetch = originalFetch;
}
