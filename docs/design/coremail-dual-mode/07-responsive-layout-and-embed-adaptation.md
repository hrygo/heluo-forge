# 子方案 7：前端双态响应式布局、防双侧栏挤压与容器查询适配规范

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-032G |
| 文档名称 | 子方案 7：前端双态响应式布局、防双侧栏挤压与容器查询适配规范 |
| 版本 | V1.1.0 |
| 文档状态 | 已废止 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 门禁 | 已废止归档（双态外挂与 iframe 融合路线已于 PR #1201 撤销）；现行唯一架构真源见 [小原邮件原生集成主设计](../xiaoyuan-mail-native-integration.md)（CORP-DSH-DESIGN-040）与 [整合吸收统筹规划](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（CORP-DSH-PLAN-051） |

> [!NOTE]
> **已废止归档**：双态外挂与 iframe 融合方案已于 PR `#1201` 撤销，本文仅保留历史参考与原始编号，不构成现行实施依据。现行小原邮件唯一架构真源为[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）及[整合吸收统筹规划](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（`CORP-DSH-PLAN-051`）。

> 所属主设计：[Coremail「一壳两用」与双形态端到端闭环架构总方案](../coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032 V1.0.0） · 衔接子方案：[子方案 4：小原 Work 内置融合、前端双态适配与安全隔离闭环](04-workspace-fusion-and-web-security.md)（CORP-DSH-DESIGN-032D）、[子方案 6：双制包流水线、门禁校验与三网全量验收矩阵](06-packaging-ci-and-verification-matrix.md)（CORP-DSH-DESIGN-032F） · 阶段归属：**Phase 1**（核心响应式、Token、容器查询、融合态桥接与 `T-13..T-16` 门禁） + **Phase 2**（独立 APP 桌面壳 `window-chrome.mjs` 平台安全区联调） · 核心改造范围：上游 Coremail 套件 `webui/src/`（`embed-mode.ts`、`main.tsx`、`styles/tokens.css`、`index.css`、`styles/today.css`、`styles/mail-workspace.css`、`styles/search.css`、`App.tsx`、`navigation.ts`、`components/Header.tsx`）与 `HeLuoForge`（`scripts/lib/coremail-host/mail-panel-bridge.mjs`、`services/forge-desktop/src/window-chrome.mjs`）。

---

## 1. 问题背景、视口隔离原理与空间预算模型

### 1.1 同源 `<iframe>` 视口语义与核心结论
在小原 Work 内置融合态（`?embed=dsh`）下，Coremail 前端工作台承载于同源受控 `<iframe>`（`/api/dsh-mail/app/?embed=dsh`）中，宿主 DSH 左侧导航栏（`[data-slot="sidebar"]`，展开态典型宽度约 `240px`，可折叠为图标轨）占据外层 Electron 窗口的左侧固定宽度。

- **浏览器天然隔离语义**：CSS `@media (max-width: ...)` 与 `window.matchMedia()` 在 `<iframe>` 内测量的是 **`iframe` 自身视口净宽**（外层窗口宽度减去 DSH 左侧栏宽度），而非外层 Electron 窗口宽度；因此**无需维护两套独立响应式布局或双分支 React 组件树**。
- **核心痛点（1440px 典型屏的双侧栏挤压）**：在最常见的 `1440px` 笔记本窗口下，扣除 DSH 左侧栏（~240px）后 `iframe` 净宽约 `1200px`，刚好高于现有 `@media (max-width: 1100px)` 折叠断点。若邮件工作台内部侧栏（`--shell-sidebar-width: 190px`）仍保持默认展开，**双侧栏将合计吞噬 ~430px 水平空间**，叠加邮件列表列（`clamp(320px, 28%, 400px)`，在 `1200px` 下为 `336px`）、壳内边距（`20px`）与网格间距（`24px`）后，正文阅读区仅余 `~620px–630px`，显著劣化富文本邮件、表格与审批草稿的阅读体验。

### 1.2 典型窗口宽度空间预算对照表
基于 `HeLuoForge/services/forge-desktop/src/window-chrome.mjs` 已核验的桌面壳窗口下限（`MIN_WINDOW_WIDTH = 960`、`MIN_WINDOW_HEIGHT = 640`）及上游 `webui/src/styles/tokens.css`、`index.css`、`styles/today.css` 现状（`--shell-sidebar-width: 190px`、`--shell-sidebar-collapsed-width: 56px`、`--shell-split-rail: clamp(300px, 30%, 440px)`、断点 `1100px` / `760px` 与今日工作台容器断点 `@container today-page (max-width: 859px)`），按 DSH 左侧栏展开 `240px` 测算：

| 外层窗口宽 | 独立 APP (`?embed=desktop`) 视口宽 | 融合态 (`?embed=dsh`) `iframe` 净宽 | 改造前布局表现与痛点 | 改造后布局表现（融合态 `dsh`） |
| :--- | :--- | :--- | :--- | :--- |
| **1440px** | 1440px（内侧栏 `190px` + 列表 `400px` + 详情 `~810px`） | **~1200px** | 未命中 `1100px`，双侧栏共占 `~430px`，详情区被压至 `~620px–630px` | 默认图标轨 `56px` + 列表 `clamp(260px, 26%, 340px)`（`312px`）+ 详情 **`~800px`**（接近独立 APP 体验） |
| **1280px** | 1280px（内侧栏 `190px` + 列表 `358px` + 详情 `~690px`） | **~1040px** | 命中 `1100px`，内侧栏收起，但列表硬编码 `320px`，详情区仅 `~630px` | 命中 `1100px` 紧凑断点：图标轨 `56px` + 列表 `--workspace-mail-list-compact-width: 260px` + 详情 **`~690px`**；今日工作台 `--shell-split-rail` 同步收窄至 `~280px` |
| **1024px** | 1024px（命中 `1100px`，内侧栏 `56px`） | **~784px** | 略高于 `760px`，列表 `320px` + 内侧栏 `56px` 后详情仅剩 `~370px`，工具栏折行严重 | 图标轨 `56px` + 列表 `260px` + 详情 **`~430px`**，且邮箱/搜索详情工具栏由 `@container mail-detail` 自动收敛；今日工作台由既有 `@container today-page (max-width: 859px)` 自动切单栏 |
| **960px**（最小窗） | 960px（命中 `1100px`，三栏紧凑态） | **~720px** | 命中 `760px` 邮箱进入单栏钻取；今日工作台由既有 `@container today-page (max-width: 859px)` 切单栏，但搜索详情栏与邮件列表行未接入容器查询 | 邮箱命中 `760px` 进入单栏钻取（`.narrow-back`）；今日工作台复用既有 `@container today-page (max-width: 859px)` 单栏切换；邮件/搜索详情与列表行全量受 `@container` 保护零溢出 |

### 1.3 既有布局硬编码与窄屏缺口核验清单
经对上游 `webui/src/` 静态读码核验，存在以下 4 处必须在双态融合前收口的结构性缺口：

1. **主工作区列表列宽未 Token 化**：`index.css` 中 `.workspace-grid` 与 `.workspace-grid--sidebar-collapsed` 直接写死 `clamp(320px, 28%, 400px)`，且 `@media (max-width: 1100px)` 内硬编码 `320px`，融合态无法通过单一 CSS 变量收敛列表宽度。
2. **分态列宽未覆盖今日工作台与搜索详情容器**：`TodayPanel.tsx` 实际消费 `styles/today.css`（`.today-page` / `.today-workspace-body` / `--shell-split-rail: clamp(300px, 30%, 440px)`，且已内置 `@container today-page (max-width: 859px)` 单栏切换），但 `--shell-split-rail` 在融合态下未收窄；`SearchView.tsx` 的 `.search-view__detail-pane`（`styles/search.css`）及 `.detail-pane` 尚未声明 `mail-detail` 容器查询；此外 `index.css` 中残留的无引用旧选择器 `.today-workspace-container` 与 `.today-detail-pane` 需标记为历史死代码清理。
3. **侧栏折叠态未区分 `embed` 形态与持久化**：`App.tsx` 当前 `useState<boolean>(false)` 恒为默认展开且无持久化，融合态每次冷启动均会出现双侧栏。
4. **根容器内联视口单位与 Toast 顶距未感知安全区**：`App.tsx` 外层容器写死内联 `height: "100vh"; width: "100vw"; padding: 10; gap: 8`，且 `.sync-toast-container` 写死 `top: 68px`，既会覆盖 Token 化外边距，也未消费融合态/桌面态安全区偏移变量。

---

## 2. 零分叉四层响应式架构设计

### 2.1 `embed` 运行态解析与 `html[data-embed]` 标记契约
保持单一 `webui/dist` 产物，不新增构建入口或条件编译分支：

1. **运行态枚举**：`webui/src/embed-mode.ts` 从 `window.location.search` 解析 `embed` 参数，规范化为三态枚举：
   - `dsh`：小原 Work 内置 `<iframe>` 融合态（`?embed=dsh`）；
   - `desktop`：公网独立邮件 Electron 桌面态（`?embed=desktop`）；
   - `web`：传统浏览器 / CLI 兜底态（无 `embed` 参数或未知值均安全降级为 `web`）。
2. **首帧防闪烁（FOUC）与 CSP 兼容注入**：**严禁在 `webui/index.html` 中使用内联 `<script>`**（规避严格 CSP `script-src 'self'` 拦截）；统一在打包入口 `webui/src/main.tsx` 的 `createRoot()` 挂载前**同步调用 `initEmbedMode()`** 立即写入 `document.documentElement.dataset.embed = embedMode`，确保首帧样式计算即命中目标 Token，兼顾零 FOUC 与严格 CSP。
3. **导航保活**：与 [子方案 4 §3](04-workspace-fusion-and-web-security.md#3-唯一-webuidist-前端双态适配与-heluo-dsh-mailv1-桥接协议) 对齐，`webui/src/navigation.ts` 的 `saveNavigationState()` 在构造 `URLSearchParams` 并调用 `history.replaceState` 时**强制透传保留 `embed` 参数**；同时 `embedMode` 在会话生命周期内作为不可变初始值缓存，防止意外丢参引发样式退化。

### 2.2 侧栏默认态、分态持久化与宿主联动优先级
改造 `webui/src/App.tsx` 侧栏折叠状态逻辑，状态模型显式拆分为 `manualCollapsed: boolean | null`（初始从存储读取，无手动操作时为 `null`）与纯派生渲染值 `effectiveSidebarCollapsed`：

```ts
const effectiveSidebarCollapsed = compactViewport
  ? true
  : manualCollapsed !== null
    ? manualCollapsed
    : embedMode === "dsh" && hostSidebarCollapsed && isWideHostSync
      ? false
      : embedMode === "dsh";
```

四级优先级语义（高优先级覆盖低优先级）：

1. **P1 — 视口强制收敛（纯派生，严禁回写存储）**：`compactViewport`（`useMediaQuery("(max-width: 1100px)")`）为 `true` 时，`effectiveSidebarCollapsed` 强制派生为 `true`，且**绝不修改或回写 `manualCollapsed` / `localStorage`**；同时在 `compactViewport === true` 期间**禁用（`disabled`）或隐藏**侧栏展开/收起切换按钮，防止无效点击或误写 `manualCollapsed` / `localStorage`。
2. **P2 — 用户手动切换偏好（按 `embed` 形态独立键持久化）**：
   - 使用分态存储键 `coremail_sidebar_collapsed_<embedMode>`（如 `coremail_sidebar_collapsed_dsh` 与 `coremail_sidebar_collapsed_desktop`），避免独立 APP 手动展开后污染小原 Work 融合态；
   - 读写 `localStorage` 必须包裹 `try / catch`，受限环境安全降级为会话内存态；仅用户显式点击折叠按钮时写入 `"true"` / `"false"`；
   - **防双侧栏永久锁定护栏（仅 `embed === "dsh"`，消除过渡动画竞态）**：当 `hostSidebarCollapsed` 由 `true -> false` 翻转时，挂载一个约 `500ms` 的 post-edge settle latch（或配合 `ResizeObserver` 等待宿主 DSH 侧栏 CSS 展开过渡结束）；一旦确认稳定后的 `iframe` 宽度 `< 1320px`，同步置 `manualCollapsed = null` **并执行 `localStorage.removeItem("coremail_sidebar_collapsed_dsh")`**（包裹在 `try / catch` 中），确保回归图标轨且刷新页面后不会读回过期展开态。
3. **P3 — 宿主侧栏联动提示（仅 `embed === "dsh"` 且 `manualCollapsed === null` 时生效）**：
   - 使用 `const isWideHostSync = useMediaQuery("(min-width: 1320px)")` 实时跟踪 `iframe` 宽度；
   - 当 `hostSidebarCollapsed === true` 且 `isWideHostSync === true` 时，自动派生展开邮件内侧栏（`false`）；当窗口缩小至 `< 1320px` 或宿主重新展开 DSH 菜单（`hostSidebarCollapsed === false`）时，自动实时收回至图标轨（`true`）。
4. **P4 — 形态默认基线**：
   - `embed === "dsh"`：默认 **`true`**（图标轨 `56px`，彻底消除 1440px 屏双侧栏挤压）；
   - `embed === "desktop"` / `"web"`：默认 **`false`**（展开态 `190px`，保持独立应用清晰导航层级）。

### 2.3 CSS Token 分态覆写规范与安全区消费绑定
在 `webui/src/styles/tokens.css` 维护语义化列宽与安全区 Token，明确区分既有与新增变量：**所有既有 `:root` Token 默认值保持不变**（确保 `global-tokens.test.ts` 对 `--shell-split-rail` 等既有断言 100% 通过）；所有 `New` Token 均在 `:root` 显式声明下表 `web` 默认值，仅在 `html[data-embed="dsh"]` 与 `html[data-embed="desktop"]` 下做作用域覆写：

| CSS Token | 状态 | `:root`（`web` 默认值） | `html[data-embed="desktop"]` | `html[data-embed="dsh"]` 覆写值 | 消费选择器与作用 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `--shell-sidebar-width` | `Existing` | `190px` | 继承 `190px` | `176px` | `.workspace-grid` 内侧栏手动展开宽度，融合态略收紧 14px |
| `--shell-sidebar-collapsed-width` | `Existing` | `56px` | 继承 `56px` | `56px` | `.workspace-grid--sidebar-collapsed` 图标轨宽度（三态一致） |
| `--workspace-mail-list-width` | `New` | `clamp(320px, 28%, 400px)` | 继承默认 | `clamp(260px, 26%, 340px)` | `.workspace-grid` 与 `.workspace-grid--sidebar-collapsed` 中栏邮件列表宽 |
| `--workspace-mail-list-compact-width` | `New` | `320px` | 继承默认 | `260px` | `@media (max-width: 1100px)` 下的紧凑列表列宽 |
| `--shell-split-rail` | `Existing` | `clamp(300px, 30%, 440px)` | 继承默认 | `clamp(260px, 28%, 350px)` | `styles/today.css` `.today-page--detail .today-workspace-body` 左栏宽（保留 `:root` 默认值，不破坏 `global-tokens.test.ts`） |
| `--mail-workspace-list-width` | `Existing` | `clamp(300px, 30%, 420px)` | 继承默认 | `clamp(260px, 28%, 340px)` | `.mail-drafts-panel`（`styles/mail-workspace.css`）草稿列表宽（同步保留既有 `--mail-workspace-list-min-width: 260px` 不变） |
| `--shell-outer-padding` | `New` | `10px` | 继承 `10px` | `8px` | `.app-shell-root` 外层壳内边距（替代 `App.tsx` 内联 `padding: 10`） |
| `--shell-outer-gap` | `New` | `8px` | 继承 `8px` | `6px` | `.app-shell-root` 外层垂直间距（替代 `App.tsx` 内联 `gap: 8`，不篡改 `today.css` 消费的既有 `--shell-gap`） |
| `--sync-toast-base-offset` | `New` | `68px` | `64px` | `56px` | `.sync-toast-container` 顶部基准偏移，配合 `--embed-top-clearance` 叠加计算 |
| `--embed-top-clearance` | `New` | `0px` | `0px`（macOS 与 Windows 均置 `0px`；独立 APP 精简品牌/顶栏直接贴合 `y = 0` 内联在原生标题栏带内） | 由 `sync.topClearancePx` 动态写入 | `.app-shell-root` 顶部安全区与 `.sync-toast-container` 顶部偏移叠加项 |
| `--desktop-traffic-light-left-clearance` | `New` | `0px` | 由 `window-chrome.mjs` 注入（macOS 窗口化 `78px`、全屏 `0px`；Windows `0px`） | `0px` | `html[data-embed="desktop"][data-platform="darwin"] .brand-banner-silver` 左侧 macOS 红绿灯水平避让（对应原生 `~78px × 38px` 区域） |
| `--desktop-caption-right-clearance` | `New` | `0px` | Windows 由 `window-chrome.mjs`（含 `geometrychange`）注入：仅当 `wco?.visible && rect.width > 0` 时写入 `Math.max(0, Math.min(240, window.innerWidth - rect.right))`；全屏或 WCO 非激活（`visible === false` 或 `rect.width <= 0`）置 `0px`；仅窗口化无 WCO API 时回退 `140px`（CSS 侧封顶 `clamp(0px, calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, calc(100vw - 140px))), 240px)`）；macOS `0px` | `0px` | `html[data-embed="desktop"][data-platform="win32"] .brand-banner-silver` 右侧系统标题栏按钮水平避让 |

- **平台安全区 Token 显式消费绑定（与 §3.3 一致）**：
  - `.app-shell-root { padding-top: calc(var(--shell-outer-padding) + var(--embed-top-clearance, 0px)); }`
  - `html[data-embed="desktop"] .app-shell-root { padding-top: 0; }`（独立 APP 顶栏贴边 `y = 0`，消除 10px 顶部不可拖拽死区）
  - `html[data-embed="desktop"] .brand-banner-silver { margin-inline: calc(-1 * var(--shell-outer-padding)); padding-inline: var(--shell-outer-padding); }`（水平贴边全宽，避免左右外边距与原生安全区重复扣减）
  - `html[data-embed="desktop"][data-platform="darwin"] .brand-banner-silver { min-height: 38px; padding-left: max(var(--shell-outer-padding), var(--desktop-traffic-light-left-clearance, 78px)); }`（对应 `SIDEBAR_CLEARANCE = 38` 标题栏高，不向 `.workspace-sidebar` 追加顶距）
  - `html[data-embed="desktop"][data-platform="win32"] .brand-banner-silver { min-height: 40px; padding-right: max(var(--shell-outer-padding), var(--desktop-caption-right-clearance, 0px)); }`（对应 `OVERLAY_HEIGHT = 40`，标注 `[data-window-drag]`，内部交互控件显式 `no-drag`）
  - `.sync-toast-container { top: calc(var(--embed-top-clearance, 0px) + var(--sync-toast-base-offset, 68px)); }`

### 2.4 容器查询（`@container`）演进与窄屏自愈规则
延续既有 `styles/today.css`（`today-page` / `overview` / `inspector`）与 `.mail-draft-detail` 的容器查询架构，所有新增容器统一声明 **`container-type: inline-size`**（严禁使用 `size` 防止高度塌陷）：

1. **容器定义清单（对齐真实代码库）**：
   - `.detail-pane`（`index.css`）与 `.search-view__detail-pane`（`styles/search.css`）声明 `container-type: inline-size; container-name: mail-detail;`；
   - `.mailbox-pane`（`index.css`）声明 `container-type: inline-size; container-name: mailbox-list;`；
   - `.today-page` / `.today-overview` / `.today-inspector`（`styles/today.css`）**直接复用既有容器定义与 `@container today-page (max-width: 859px)` 单栏切换机制**（不另造第二套 `720px` 断点，彻底避免与 `@media (max-width: 760px)` 产生死区冲突）；`index.css` 中无引用的 `.today-workspace-container` 与 `.today-detail-pane` 标记为历史死代码清理项。
2. **关键容器断点与可执行 CSS 规则**：
   - **`@container mail-detail (max-width: 640px)`**：
     - `.mail-detail__action-bar { flex-wrap: wrap; row-gap: var(--space-1); }`，次要操作按钮隐藏文字标签或归入既有 `.mail-detail__overflow-wrap` 溢出菜单，确保 `<= 640px` 时操作栏零水平溢出；
   - **`@container mailbox-list (max-width: 290px)`**：
     - `.mail-row__signals { flex-wrap: wrap; gap: 4px; }` 并通过 `display: none` 隐藏非核心次要摘要行，保证发件人、主题、时间与未读状态在 `260px` 紧凑列表下完整可读。
3. **浮层定位实况、前向 Portal 护栏与正文防撑破红线**：
   - 经代码库核验，`index.css` 中仅全局 `.sync-toast-container`（位于上述三个容器查询面板之外）使用 `position: fixed`；`.detail-pane`、`.search-view__detail-pane`、`.mailbox-pane` 内部现有的 `.mail-detail__overflow-menu`、`.mail-detail__override-menu`、`.mail-selection-bar__menu` 均使用 `position: absolute`，因此 **Phase 1 保持既有溢出/下拉菜单为 `position: absolute`，无需对既有 TSX 菜单做 Portal 重构**（仅在 `T-15` 校验其不被容器裁剪）；
   - **前向架构护栏**：后续若需在任一 `container-type: inline-size` 面板内**新增** `position: fixed` 浮层或全屏弹窗，必须经 React Portal 挂载至 `document.body`，避免被 CSS Containment 创建的新 Containing Block 裁切；
   - 保留 `.rich-email-body { max-width: 100%; overflow-x: auto; }` 与 `min-width: 0` 链条，严禁宽 HTML 邮件表格反向撑宽 CSS Grid 轨道。

---

## 3. 双态 Chrome、安全区与 `heluo-dsh-mail/v1` 协议扩展

### 3.1 三态顶栏与窗口 Chrome 差异化矩阵

| 外观与交互元素 | 融合态 (`?embed=dsh`) | 独立 APP 态 (`?embed=desktop`) | 传统 Web 态 (`web`) |
| :--- | :--- | :--- | :--- |
| **品牌区（`.brand-banner-silver`）** | **隐藏**（由小原 Work 统一承载品牌与导航身份，释放顶部搜索与操作空间） | **精简保留**（保留独立 APP 品牌标识与名称，仅隐藏旧版 Web 自更新按钮，更新统一交由桌面壳 `shell/update-controller.mjs`；水平贴边全宽位于 `y = 0` 原生标题栏带内） | 完整保留 |
| **窗口拖拽区（`[data-window-drag]`）** | **不启用**（由外层小原 Work 窗口 Chrome 统一接管，防止 `iframe` 内局部拦截拖窗） | **启用**（贴顶全宽的精简品牌区与顶栏空白区标记 `data-window-drag`，CSS 规则 `[data-window-drag] { -webkit-app-region: drag; }`，内部按钮/输入框/链接显式 `-webkit-app-region: no-drag;`） | 不启用 |
| **平台安全区注入契约** | 经 `heluo-dsh-mail/v1` `sync.topClearancePx` 写入 `--embed-top-clearance` | `window-chrome.mjs` 在页面加载阶段同步注入 `html[data-platform="darwin"\|"win32"]` 与 CSS 变量：`macOS` 置 `--embed-top-clearance: 0px`、`--desktop-caption-right-clearance: 0px`，写入 `--desktop-traffic-light-left-clearance: 78px`（全屏切 `0px`）供 `38px` 高精简品牌区避让左上角红绿灯；`Windows` 置 `--embed-top-clearance: 0px`、`--desktop-traffic-light-left-clearance: 0px`，由 `geometrychange` 守卫 `wco?.visible && rect.width > 0` 写入 `--desktop-caption-right-clearance` 补集值（全屏/非激活置 `0px`，窗口化无 WCO API 回退 `140px`，封顶 `240px`），供 `40px` 高（`OVERLAY_HEIGHT = 40`）精简品牌区避让右上角按钮 | 均为 `0px` |
| **浮层通知位置（`.sync-toast-container`）** | 统一 `top: calc(var(--embed-top-clearance, 0px) + var(--sync-toast-base-offset, 68px))`（`dsh` 下 `--sync-toast-base-offset: 56px`） | 统一公式（`desktop` 下 `--sync-toast-base-offset: 64px`，避让 `38px`/`40px` 原生标题栏与右上角按钮） | 统一公式（`:root` 默认 `--sync-toast-base-offset: 68px`） |
| **旧版终端登录命令提示** | 禁用，统一走 `requestRepairLogin` 经宿主拉起壳内隔离认证窗 | 禁用，统一走 preload IPC 拉起壳内隔离认证窗 | 保留兜底引导 |

### 3.2 `heluo-dsh-mail/v1` 协议向后兼容扩展
在 [子方案 4 §3](04-workspace-fusion-and-web-security.md#3-唯一-webuidist-前端双态适配与-heluo-dsh-mailv1-桥接协议) 冻结的 `heluo-dsh-mail/v1` 基础上，仅对宿主下行的 `sync` 消息追加 1 个**可选字段**，严格保持向后兼容：

```ts
// 宿主 -> 子帧（宿主 postMessage 必须指定同源 targetOrigin，严禁 "*"）
type DshMailSyncPayload = {
  protocol: "heluo-dsh-mail/v1";
  type: "sync";
  theme: "light" | "dark";
  locale: string;
  topClearancePx: number;
  /** 可选：宿主 DSH 左侧菜单当前是否处于折叠态；旧宿主缺省或非布尔值时按 false 处理 */
  hostSidebarCollapsed?: boolean;
};
```

- **接收端安全校验与降级**：
  - 仅在 `window.self !== window.top` 时启用跨帧监听（若 `?embed=dsh` 被意外在顶层窗口打开，安全忽略跨帧消息并回退 `topClearancePx = 0`、`hostSidebarCollapsed = false`）；
  - 严格校验 `event.origin === window.location.origin` **且** `event.source === window.parent`，不满足即静默丢弃整条消息；
  - `topClearancePx` 必须为 `[0, 120]` 区间内的有限整数（`Number.isInteger(v) && v >= 0 && v <= 120`），非法或越界值（如 `-1`、`121`、`NaN`、`12.5`）**仅将该字段安全回退为 `0`**，不影响同帧合法 `theme`/`locale` 生效；`hostSidebarCollapsed` 非布尔值时按 `false` 处理，严禁直接拼接未校验字符串至 CSS。
- **DSH 侧栏折叠态检测与边沿去重**：
  - `scripts/lib/coremail-host/mail-panel-bridge.mjs` 优先通过 `MutationObserver` 监听 `[data-slot="sidebar"]` 的 `data-state="collapsed"` 属性变化（辅以 `ResizeObserver` 判定 `width < 120px` 作为无属性兜底）；
  - 对派生出的布尔值 `hostSidebarCollapsed` 执行**边沿触发去重（仅在 `prev !== next` 时推送一次 `sync`）**，杜绝侧栏展开/折叠 CSS 过渡动画期间逐帧高频 `postMessage` 引发的布局抖动。

### 3.3 根容器尺寸、内联样式迁移与安全区消费约束
移除 `webui/src/App.tsx` 最外层容器的内联样式（`height: "100vh"`, `width: "100vw"`, `padding: 10`, `gap: 8`），统一迁移至语义化类 `.app-shell-root`，并显式绑定全部平台安全区与 Toast 消费选择器：

```css
html, body, #root {
  height: 100%;
  width: 100%;
  margin: 0;
  overflow: hidden;
}

.app-shell-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding: var(--shell-outer-padding);
  padding-top: calc(var(--shell-outer-padding) + var(--embed-top-clearance, 0px));
  gap: var(--shell-outer-gap);
}

html[data-embed="desktop"] .app-shell-root {
  padding-top: 0;
}

html[data-embed="desktop"] .brand-banner-silver {
  margin-inline: calc(-1 * var(--shell-outer-padding));
  padding-inline: var(--shell-outer-padding);
}

html[data-embed="desktop"][data-platform="darwin"] .brand-banner-silver {
  min-height: 38px;
  padding-left: max(var(--shell-outer-padding), var(--desktop-traffic-light-left-clearance, 78px));
}

html[data-embed="desktop"][data-platform="win32"] .brand-banner-silver {
  min-height: 40px;
  padding-right: max(var(--shell-outer-padding), var(--desktop-caption-right-clearance, 0px));
}

.sync-toast-container {
  top: calc(var(--embed-top-clearance, 0px) + var(--sync-toast-base-offset, 68px));
}
```

消除 `iframe` 场景下偶发的 1px 亚像素双滚动条，同时确保内联样式不再覆盖 `--shell-outer-padding` 与 `--shell-outer-gap`，且独立 APP 精简品牌区在 macOS（`38px`）与 Windows（`40px`）下均贴顶 `y = 0`、零不可拖拽死区。

---

## 4. 改造文件清单与验收矩阵

### 4.1 双仓文件变更清单（含阶段归属）

| 仓库 | 文件路径 | 动作 | 阶段 | 核心改动内容 |
| :--- | :--- | :--- | :--- | :--- |
| **上游 Coremail 套件** | `webui/src/embed-mode.ts` | `Create` | Phase 1 | 解析 `embed`（`dsh` / `desktop` / `web`）、提供 `initEmbedMode()`、分态侧栏偏好读写（`try/catch` 降级）与 `sync` 安全校验 |
| **上游 Coremail 套件** | `webui/src/main.tsx` | `Modify` | Phase 1 | 在 `createRoot()` 挂载前同步调用 `initEmbedMode()` 写入 `html[data-embed]`（零 FOUC 且兼容严格 CSP） |
| **上游 Coremail 套件** | `webui/src/styles/tokens.css` | `Modify` | Phase 1 | 在 `:root` 显式声明新增 Token 默认值（`--workspace-mail-list-width`、`--workspace-mail-list-compact-width`、`--shell-outer-padding: 10px`、`--shell-outer-gap: 8px`、`--sync-toast-base-offset: 68px`、`--embed-top-clearance: 0px`、`--desktop-traffic-light-left-clearance: 0px`、`--desktop-caption-right-clearance: 0px`）及 `html[data-embed="dsh"]` / `html[data-embed="desktop"]` 覆写块（保持 `:root` 既有 Token 默认值不变） |
| **上游 Coremail 套件** | `webui/src/index.css` | `Modify` | Phase 1 | `.workspace-grid` 切换为 Token 驱动；新增 `.app-shell-root` 及独立 APP `darwin`/`win32` 贴顶全宽 `.brand-banner-silver` 安全区消费规则；为 `.detail-pane` / `.mailbox-pane` 增加 `@container` 规则；`.sync-toast-container` 接入 `--embed-top-clearance` 与 `--sync-toast-base-offset`；清理无引用旧 `.today-workspace-container` / `.today-detail-pane` 死代码 |
| **上游 Coremail 套件** | `webui/src/styles/today.css` | `Modify` | Phase 1 | 核验 `.today-page--detail .today-workspace-body` 消费 `--shell-split-rail` 并在融合态与既有 `@container today-page (max-width: 859px)` 协同无溢出 |
| **上游 Coremail 套件** | `webui/src/styles/mail-workspace.css` | `Modify` | Phase 1 | 确认 `.mail-drafts-panel` 全面消费 `--mail-workspace-list-width`（保留 `--mail-workspace-list-min-width: 260px`） |
| **上游 Coremail 套件** | `webui/src/styles/search.css` | `Modify` | Phase 1 | 为 `.search-view__detail-pane` 声明 `container-type: inline-size; container-name: mail-detail;` 以共享详情容器断点 |
| **上游 Coremail 套件** | `webui/src/App.tsx` | `Modify` | Phase 1 | 接入 `embedMode`、纯派生四级优先级 `effectiveSidebarCollapsed`、P1 按钮禁用/隐藏、P2 过渡 settle latch + `localStorage.removeItem` 防锁定护栏、根容器迁至 `.app-shell-root` 与 `heluo-dsh-mail/v1` `sync` 监听 |
| **上游 Coremail 套件** | `webui/src/navigation.ts` | `Modify` | Phase 1 | `saveNavigationState()` 强制透传保留 `embed` 查询参数（与子方案 4 §3 同步实施） |
| **上游 Coremail 套件** | `webui/src/components/Header.tsx` | `Modify` | Phase 1 | `dsh` 隐藏 `.brand-banner-silver`；`desktop` 精简保留品牌区、隐藏旧版 Web 自更新入口并标记 `data-window-drag`（交互控件 `no-drag`） |
| **HeLuoForge** | `scripts/lib/coremail-host/mail-panel-bridge.mjs` | `Create`（Phase 1 同步新建） | Phase 1 | 监听 `[data-slot="sidebar"]` 折叠态并做边沿去重，同源 `targetOrigin` 推送 `sync`（含 `topClearancePx` 与 `hostSidebarCollapsed`） |
| **HeLuoForge** | `services/forge-desktop/src/window-chrome.mjs` | `Modify` | Phase 2 | 为 `embed=desktop` 独立态注入 `html[data-platform]` 与安全区变量（macOS：`--desktop-traffic-light-left-clearance: 78px`/全屏 `0px`、`--embed-top-clearance: 0px`、`--desktop-caption-right-clearance: 0px`；Windows：`--embed-top-clearance: 0px`、`geometrychange` 守卫 `wco?.visible && rect.width > 0` 写入 `--desktop-caption-right-clearance` 补集值，全屏/非激活置 `0px`，窗口化无 WCO API 回退 `140px`） |

### 4.2 自动化单测与布局验收矩阵（同步登记至子方案 6 `CORP-DSH-DESIGN-032F`）

| 编号 | 阶段 | 测试框架与用例路径 | 视口与验证场景 | 定量可判定通过标准 |
| :--- | :--- | :--- | :--- | :--- |
| **T-13** | Phase 1 | Vitest + 浏览器布局测试：`webui/src/__tests__/embed-responsive.test.tsx` | 在 `1440px`（`dsh` `1200px` / `desktop` `1440px`）与 `1280px`（`dsh` `1040px` / `desktop` `1280px`）双态渲染工作台 | `dsh` 首帧 `html[data-embed="dsh"]` 生效、隐藏 `.brand-banner-silver`、`1200px` 下内侧栏 `56px` + 列表 `312px` + 详情 `>= 780px`、`1040px` 下命中 `1100px` 断点列表 `260px` + 详情 `>= 680px`；`desktop` 精简保留品牌区（无旧更新按钮）、默认内侧栏 `190px`、`global-tokens.test.ts` 全绿 |
| **T-14** | Phase 1 | Vitest：`webui/src/__tests__/embed-sidebar-state.test.tsx` | 独立态手动展开侧栏 + 融合态切换视图/缩窗 `< 1100px` 再恢复 + 宿主侧栏折叠/展开过渡切换 + 刷新页面 | `localStorage` 中 `coremail_sidebar_collapsed_dsh` 与 `coremail_sidebar_collapsed_desktop` 互不污染；`compactViewport` 缩窗时按钮禁用/隐藏且绝不改写 `localStorage`；宿主侧栏重展开过渡稳定后且 `< 1320px` 时同步清空 `manualCollapsed` 与 `localStorage` 中的 `dsh` 键并收回图标轨；每次 `saveNavigationState()` 均保留 `embed=dsh` |
| **T-15** | Phase 1 | Vitest + 浏览器布局测试：`webui/src/__tests__/embed-narrow-containers.test.tsx` | 在 `1024px` 融合态（`784px` 视口）与 `960px` 融合最小窗（`720px` 视口）验证邮箱、今日工作台、搜索详情与草稿箱 | 全视图满足 `document.documentElement.scrollWidth <= clientWidth`（零水平溢出）；`720px` 下邮箱与今日工作台均切单栏钻取且返回按钮可用；`784px` 下邮箱/搜索详情操作栏经 `@container mail-detail (max-width: 640px)` 收敛，既有 `position: absolute` 溢出菜单（如 `.mail-detail__overflow-menu`）不被容器裁剪 |
| **T-16** | Phase 1 / Phase 2 | Vitest：`webui/src/__tests__/dsh-bridge-sync.test.ts` & `services/forge-desktop/test/window-chrome.test.mjs` | 宿主推送合法 `sync`（`topClearancePx: 40`、`hostSidebarCollapsed` 连续同值/翻转）、越界值（`-1`、`121`、`NaN`、`12.5`）、跨源/非父窗消息，以及 `desktop` 态 macOS/Windows 窗口化与全屏（WCO `visible: false` / `rect.width === 0`）`window-chrome.mjs` 注入 | 合法同源 `sync` 正确更新 `--embed-top-clearance` 且连续同值边沿去重不重复派发；越界 `topClearancePx` 仅该字段回退 `0px`；跨源或 `event.source !== window.parent` 静默丢弃；`desktop` 态正确注入 `data-platform`、品牌区贴顶 `y = 0`、macOS 窗口化 `78px` 左侧红绿灯避让（全屏 `0px`）、Windows 窗口化 `--embed-top-clearance: 0px` 与 WCO 补集 `--desktop-caption-right-clearance`（回退 `140px`）及全屏/非激活置 `0px` 防压扁、`[data-window-drag]` 规则生效 |
