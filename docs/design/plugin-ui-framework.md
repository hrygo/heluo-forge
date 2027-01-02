# 小原 Work 插件统一 UI 框架与公共组件规范

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-043 |
| 文档名称 | 小原 Work 插件统一 UI 框架与公共组件规范 |
| 版本 | V1.1.0 |
| 文档状态 | 生效 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-29 |
| 确认事项 | 确立 `@heluo/forge-ui` 三层零耦合架构、4 项核心 ADR、`--fui-*` 双主题语义令牌层、六类原生 UI 载体、公共组件规范与全仓静态 UI 注册表 |
| 适用范围 | 小原 Work 全部新增及演进中的 `@heluo/forge-*` 浏览器侧 UI 插件，以及未来基于 L3 契约上架企业插件市场的独立插件 |
| 最后更新 | 2026-12-30 |
| 门禁 | 新建或迁移前端插件时对照 `@heluo/forge-ui/testing` 8 项自动化门禁与 `scripts/lib/ui-registry.mjs` 全局注册表核验 |

> 编制依据：基于三源只读实证调研——① 小原 Mail（Zy-Mail）功能视图、令牌体系、容器查询、`dsh-mail` 轻交互与 10 份 Vitest 设计守卫；② Heluo Forge 仓内 13 个带 UI 插件包的构建、样式、槽位与无障碍审计；③ DSH 客户端原生运行时 `PLATFORM_MODULES`、`ui-primitives`、`ui-dockkit`、`ui-theme`、`ui-layout` 与 `ui-slots` 源码契约（核验日期：2026-12-29，目标 DSH 基线统一锚定仓库根 [`.dsh-version`](../../.dsh-version)）。本文不修改 DSH 宿主本体，也不将构建期 SDK 变成新的运行时底座依赖。
>
> 关联文档：[产品 UI 设计规范](ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)（`CORP-DSH-ENG-003`）、[平台化拓展指导纲领](../architecture/platform-extensibility-charter.md)（`CORP-DSH-ARCH-011`）、[平台化拓展执行实施方案](../plans/2026-12-18-platform-extensibility-execution-plan.md)（`CORP-DSH-PLAN-048`）、[企业设置菜单统一与 Token 收敛详细设计](enterprise-menu-and-token-unification.md)（`CORP-DSH-DESIGN-018`）、[小原邮件原生集成总方案](xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）、[统一 UI 框架实施方案](../plans/2026-12-29-plugin-ui-framework-implementation-plan.md)（`CORP-DSH-PLAN-054`）。

## 1. 定位、三层架构与关键裁决（ADR）

### 1.1 总目标与吸收边界

本框架用于让小原 Work 的内置插件与未来 L3 市场插件获得**原生级一致体验**：统一设计语言、零耦合复用 DSH 原生基座、沉淀小原 Mail 实战验证过的高阶工作台模式与自动化视觉/对比度守卫，并彻底根治样式泄漏、伪造 Token、浅色表面同白、槽位撞号与焦点缺失。

| 来源 | 吸收项（纳入本框架） | 剔除项（严禁进入原生插件） |
|---|---|---|
| **小原 Mail（Zy-Mail）** | 双布局底座（`Split` / `Canvas`）与命名 `@container` 四级单行精简；`SubToolbar`（含原地互斥批量条）、`FilterPopover`、`SideDrawer`、`UnifiedBannerSlot`、`CountText`（`null` 不伪造 `0`）、`WorkspaceState`（6 态带 `requestId`）；WCAG AA 亮度/Alpha 合成验证与 AST 零裸色守卫；对话分体胶囊 + Pin 穿透浮层 + 三档高度预算；WebKit `backdrop-filter` 字面量降级 | 纯亮色硬编码工作台；自造色板与 RGB 亮度猜主题；向上爬 DOM 探测输入框；注入全局 CSS 篡改宿主插件详情 DOM；自管 `100dvh` 整窗 Chrome；劫持全局 `fetch` / `window.history`；2s–4s 高频后台轮询 |
| **DSH 原生运行时** | `window.__ModuleLoader__` 冻结表共享的 `PLATFORM_MODULES`（React、`react/jsx-runtime`、`@tanstack/react-virtual`、`dsh-client-store`、`dsh-client-ui-slots`、`dsh-client-ui-primitives`、`dsh-client-ui-dockkit`）；真实 `--dsw-*` / `--dsh-frame-*-clearance` / `corner-shape: superellipse(1.5)` / `elevation` / 滚动条与输入模态契约 | —（零修改宿主源码，严禁绕过 `ctx.slots` 改写宿主 DOM） |

### 1.2 三层零耦合架构

```mermaid
flowchart TB
    subgraph L2["L2 插件业务视图层（内置插件 + L3 市场独立插件）"]
        P_MAIL["小原邮件 @heluo/forge-plugin-mail"]
        P_WB["研发工作台 @heluo/forge-plugin-devops-workbench"]
        P_MKT["L3 市场插件 @corp-*/..."]
    end

    subgraph L1["L1 构建期静态 SDK：@heluo/forge-ui（devDependency，esbuild Tree-Shake 内联）"]
        UI_TOK["tokens / tokens.css<br/>双主题 WCAG AA 衍生层 + 1x DPI + 作用域隔离"]
        UI_ADP["primitives<br/>DSH 原语统一类型声明与安全降级适配"]
        UI_PAT["patterns / patterns.css<br/>18 个企业高阶模式组件与完整样式闭合"]
        UI_RT["runtime & jsx-runtime<br/>样式生命周期 / 主题 / 焦点 / 5 层 Esc 退栈 / P13 会话交接 / R7 草稿桥 / 宿主安全 JSX"]
        UI_ENG["build & testing<br/>共享 esbuild 预设 + 8 项 CI 聚合守卫"]
    end

    subgraph L0["L0 DSH 原生运行时基座（Runtime External，零包体成本，零修改宿主）"]
        DSH_MOD["PLATFORM_MODULES 单例表<br/>react / jsx-runtime / react-dom / react-virtual<br/>dsh-client-store / dsh-client-ui-slots<br/>dsh-client-ui-primitives / dsh-client-ui-dockkit"]
        DSH_CSS["ui-theme & ui-layout 运行时契约<br/>--dsw-* / --dsh-frame-*-clearance / corner-shape / scrollbar"]
    end

    L2 -->|"构建期 Tree-Shake 静态编入单 lib/client.js"| L1
    L1 -->|"运行期 external 直接消费宿主单例"| L0
    L2 -->|"仅经 ctx.slots.inject / register 挂载"| L0
```

`@heluo/forge-ui` 仅作为 `devDependencies`（`workspace:*`）在构建期静态内联进各插件自己的单文件 `lib/client.js`，**不发布为运行时独立插件，不写入任何插件的 `dependencies` 或 `peerDependencies`**。由此同时满足：零传递运行时依赖（`CORP-DSH-PLAN-048 §4.3`）、发版与底座解耦（`R3`/`R4`）、插件间不通过 `dsh.client.external` 共享业务代码。

### 1.3 已裁决架构决策（ADR-1 至 ADR-4）

| 编号 | 决策结论 | 核心依据与约束 |
|---|---|---|
| **ADR-1** | 采用构建期静态内联 SDK（`packages/forge-ui`），不新增运行时共享 UI 插件 | 严守 `R3`/`R4` 发版解耦与 `PLAN-048 §4.3` 客户端零传递依赖解析；Tree-Shake 后模式层开销可控，样式按插件作用域隔离 |
| **ADR-2** | 修订 `CORP-DSH-ENG-003 §3.1 P1` 为双轨前端形态 | 浏览器运行态保持单 bundle `window.__ModuleLoader__.load({ id, factory })`；微型插件（<500 行）可保持手写单文件 `client.js`，复合插件统一采用多文件 TSX + `@heluo/forge-ui/build` 确定性打包 `lib/client.js` 并配套 SHA-256 与符号归属守卫 |
| **ADR-3** | 直接 external 消费 DSH `PLATFORM_MODULES` 平台基座 | 含 `react`、`react/jsx-runtime`、`@tanstack/react-virtual`、`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-ui-dockkit`；通过 `@heluo/forge-ui/primitives` 单一类型契约与 `.dsh-version` 联动核验，并在无种子预览/单测环境中提供轻量降级 |
| **ADR-4** | 按 `ARCH-011` 存量平稳棘轮分阶段推进 | Phase 0 建立全局注册表并修复撞号与泄漏；Phase 1 落地 SDK 并以 `@heluo/forge-plugin-mail` 为 1 号标杆验收；Phase 2 定向清偿存量高危 UI 债（对应 #884）；Phase 3 赋能复杂工作台与 `xy-cli` L3 市场脚手架 |

## 2. 统一设计语言与 `--fui-*` 双主题语义令牌层

### 2.1 四大实测 DSH 主题陷阱与根治方案

| DSH 实测陷阱 | 直接使用原生 Token 的后果 | `--fui-*` 统一解法 |
|---|---|---|
| **浅色 4 层表面同白** | `bg-base`、`bg-layer-1`、`bg-layer-2`、`bg-layer-3` 在浅色均等于 `#FFFFFF`，列表、卡片、骨架屏融成一片白 | 以 `--fui-surface-recessed`（`color-mix(in srgb, label-primary 2.5%, bg-base)` / `--dsw-alias-bg-module-platform`）、`--fui-surface-subtle`（`4%`）、`--dsw-alias-bg-skeleton` 拉开可见层次 |
| **暗色 `border-l4` 白晕** | 暗色下 `--dsw-alias-border-l4` 为半透明白色，放入 `box-shadow` 会产生白色发光晕圈 | 阴影与遮罩统一使用 `--dsw-alias-bg-mask-1` 与宿主 `--dsw-elevation-panel\|prominent\|soft` |
| **浅色状态色/三级字对比度不足** | `warn-primary`（2.14:1）、`success-primary`（2.28:1）、`label-tertiary`（3.72:1）直接作浅底文字低于 WCAG AA `4.5:1` | 四态文字与三级可读文字经 `color-mix(in srgb, <state>, var(--dsw-alias-label-primary))` 派生，亮/暗双模式均 ≥ `4.5:1` |
| **沙箱主题脱节** | DSH 通过 `document.body[data-ds-dark-theme]` 切换主题，仅依赖 OS `prefers-color-scheme` 的 `srcdoc` iframe 会与宿主分裂 | 通过 `@heluo/forge-ui/runtime` 的 `useHostTheme()` 以 `MutationObserver` 实时同步 `body[data-ds-dark-theme]` 并回退媒体查询 |

### 2.2 令牌分层与核心映射表

宿主内插件样式**禁止**裸写 Hex、`rgb()`/`rgba()` 与废弃/伪造变量（品牌图形常量块除外，须在守卫中显式白名单剥离）。核心 `--fui-*` 令牌由 `packages/forge-ui/src/tokens.css` 在 `.fui-scope` / `[data-fui-scope]` 下统一提供（与 `@heluo/forge-ui/tokens` 导出的 `FUI_SEMANTIC_TOKENS` 逐项 1:1 校验，且同时导出类型声明供 TypeScript 直接默认导入）：

- **表面层**：`--fui-surface-base`（主画布）、`--fui-surface-recessed`（凹陷工具/侧栏）、`--fui-surface-subtle`（弱强调）、`--fui-surface-card`（内容/设置卡片）、`--fui-surface-hover`、`--fui-surface-active`、`--fui-surface-elevated`（浮层，配 `border: 0` + elevation）、`--fui-surface-glass`（叶级浮层半透明磨砂材质，配 `backdrop-filter: blur(20px) saturate(145%)` 与双主题 `--fui-elevated-rim` 折射高光边）、`--fui-surface-skeleton`。
- **文字层**：`--fui-ink-primary`、`--fui-ink-secondary`、`--fui-ink-tertiary`（`72% secondary + 28% tertiary`，双模式正文元数据达标）、`--fui-ink-muted`（仅大号/禁用/装饰）、`--fui-ink-on-primary`。
- **状态层**：`--fui-ink-{accent,success,warn,danger}`（混色达标文字）与 `--fui-tint-{accent,success,warn,danger}`（`10%` 语义浅底，`warn` 为 `12%`）、`--fui-border-{accent,success,warn,danger}`。
- **头像色板**：`--fui-avatar-{0..5}-{bg,fg}`，由业务/状态 Token 混色派生，确定性哈希绑定实体，零 Hex 双模式自适应。
- **遮罩、阴影与微 2.5D 触感**：`--fui-backdrop`、`--fui-shadow-sm`、`--fui-shadow`、`--fui-elevation-panel`、`--fui-elevation-prominent`、`--fui-elevation-soft`、`--fui-elevated-rim`（浅色混 `--dsw-alias-label-primary-foreground` 亮白、深色混 `--dsw-alias-label-primary` 柔白的双主题毛玻璃折射顶边）、`--fui-bevel-{control,primary,card,kbd}`（控件/主按钮/卡片/键帽微 2.5D 棱边）与 `--fui-inset-well`（输入槽与分段轨道微内凹）。
- **几何与边框**：`--dsw-radius-xs (4px)`、`sm (8px)`、`md (12px)`、`lg (16px)`、`xl (20px)`、`panel (28px)`；扁平中性边框 `0.5px solid var(--dsw-alias-border-l3|l4)`，配合 `@media (max-resolution: 1.5dppx)` 切至 `1px` + `--dsw-alias-border-l2`。

### 2.3 排版、曲线、动效与滚动条铁律

- **字体简写与字重**：一律使用宿主完整 `font` 简写（如 `font: var(--dsw-font-xs-13, 13px/20px sans-serif)`），**禁止**写 `font-size: var(--dsw-font-*)`；功能 UI 字重封顶 **`<= 500`**（正文 `400`、标题/强调 `500`；仅长文 Markdown 正文区允许 `600/700`）；等宽代码/路径/ID 使用 `var(--ds-font-family-code)`（不追加裸 `monospace`，防 Windows 中文回退宋体）；数字、时间戳、计数与倒计时统一 `font-variant-numeric: tabular-nums`。
- **超椭圆防变形**：宿主全局启用 `corner-shape: superellipse(1.5)`；所有 `border-radius: 50%`、`100%` 或 `999px`/`9999px` 规则**必须**同规则配对 `corner-shape: round;`。
- **扁平 vs 浮层互斥**：扁平容器使用 `0.5px` 描边；浮层（Modal、Menu、Popover、Elevated Card）使用 `border: 0` + `box-shadow: var(--dsw-elevation-*)`，**严禁**同时叠中性 `border` 造成双边。
- **嵌套几何**：内缩容器遵循 `R_in = max(0, R_out - inset)`（如 `SegmentedControl` 外 `R12` / 内距 `4px` / 内 `R8`）；拼接按钮由外容器裁切圆角，内接缝 `R0`；独立子卡按自身语义定级。
- **微动效与滚动条**：过渡统一使用 `var(--ds-ease-in-out)`（hover `100ms` / 切换 `160ms` / 列表移动 `200ms`）；`@media (prefers-reduced-motion: reduce)` **必须**限定在插件根作用域或 `[data-fui-scope]`；禁止自绘 `::-webkit-scrollbar`，仅在浮层或卡片上重绑 `--dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2)`。

## 3. 六大原生 UI 载体（Surface Archetypes）

| 载体 | DSH 公开槽位 | 布局契约与断点 | 宿主融合红线 |
|---|---|---|---|
| **S1 全幅主工作台** | `sidebar.panellist` + `main` (keyed) | `SplitWorkbench`：列表 `clamp(276px, 26cqi, 328px)` + 详情 `flex: 1; min-width: 0`，`@container (max-width: 920px)` 切单栏钻取+返回钮；`CanvasWorkbench`：居中最大宽 `760/920/960px`，`@container (min-width: 820px)` 允许内联右侧分诊 | 根容器 `height: 100%; min-height: 0; container-type: inline-size`（禁 `100vw`/`100vh`/`100dvh`）；顶栏消费 `--dsh-frame-top-clearance` 与 `--dsh-frame-leading-clearance` 并声明 `-webkit-app-region: drag`（交互控件 `no-drag`） |
| **S2 右侧多页签停靠面板** | `sidebar.right.pane.tab` + `.title` + `sidebarRightTabs` | 单列高密度适配 `300px` 窄轨；`@container (min-width: 680px)` 展开双栏/工具栏文案；无会话时经 `SideDrawer` 降级 | 复用 `DockKit` 生命周期，不自建第二条右侧栏；切换会话严格隔离状态 |
| **S3 设置分区与插件配置** | `settings.section` + `settings.section.icon` / `settings.general.item` / `plugins.bundle.config` | 单列 `max-width: 720px`；卡片 `R20 + 0.5px` 描边 + `14px 16px` 内距；`@container (max-width: 519px)` 折行 | 必须在 `scripts/lib/ui-registry.mjs` 登记唯一 `order` 与配对图标；通用底座 `forge-iam` 零研发术语；技术明细收进 `<details>` 诊断抽屉 |
| **S4 对话轻交互入口** | `conversation.input.left`/`right` + `shell.overlay` | 分体胶囊（`28px` 高、状态点 + 计数徽标）+ `QuickOverlay` 非阻塞 Pin 浮层（外层 `pointer-events: none`，仅卡片 `auto`）；高度预算 3 档：`normal >= 680px` / `compact 520–679px` / `minimal < 520px` | 零 DOM 爬虫；Prompt 预填**不自动发送（R7）**；仅展开态挂局部热键，禁抢占 `@`/`/`/`⌘K`/`Ctrl+K` |
| **S5 对话流内嵌卡片** | `conversation.chat.turnTail` / `tool.call.toolview` / `conversation.composer` | 紧凑单列 `R16`，零横向溢出；复杂详情跳 S1/S2 | 优先复用 `DisclosureRow`/`DetailDocument`/`MarkdownText`/`CodeBlock`/`DiffBlock`；无富界面时降级结构化摘要+确认卡 |
| **S6 应用级瞬态层与引导** | `shell.overlay` / `settings.onboarding` | 全局 `Toast` 挂在 `shell.overlay`（源面板关闭后仍可见）；Onboarding 支持跳过与断点续接 | 复用 DSH `Toast`；禁止对 pending 态弹 Toast |

## 4. 公共组件规范

### 4.1 第一层：直用 DSH `ui-primitives`（`@heluo/forge-ui/primitives`）

统一 TypeScript 声明与安全降级适配壳，涵盖 18 类高频原语，**禁止**插件各自重造：

- **操作与表单**：`Button`（`primary|outline|ghost|toolbar|danger`，`md: 36px/R12`、`sm: 28px/R8`）、`Input`、`Checkbox`、`Switch`、`InlineEditor`（内建受控编辑草稿与 IME `Enter`/`Escape` 守卫）。每张卡片/弹窗最多 1 个 `primary`；只读值优先 `readOnly` 而非 `disabled`。
- **分类与切换**：`Tag`（只读 11px 胶囊）、`Pill`（24px 可选芯片）、`SegmentedControl`（2–4 互斥模式滑块）、`SegmentedTabs`（顶层内容切换页签）、`StateDot`、`ConnectionIndicator`。四类切换与徽章语义不得混用。
- **浮层与弹窗**：`Modal`（配 `useModalLayer`）、`RiskConfirmation`、`Menu`/`MenuSurface`/`MenuGroup`、`Tooltip`、`HoverCard`/`HoverCardGroup`、`Toast`、`ImageLightbox`、`ZoomControls`。所有菜单须经 `Menu`/`MenuSurface`；弹窗初始聚焦优先 `data-modal-autofocus`（禁 React `autoFocus`）。
- **内容与图标**：`DisclosureRow`、`MarkdownText`、`DetailDocument`、`CodeBlock`、`DiffBlock`、`JsonTree`、`PathLabel`、`FileTypeIcon`、`LinkIconMedium`、`ShortcutKeys`、`icons/*`。

### 4.2 第二层：`@heluo/forge-ui/patterns`（18 个企业级高阶公共组件）

全部模式组件及原语离线降级的 `.fui-*` 类名由 `@heluo/forge-ui/patterns.css` 提供 100% 样式闭合（由单测静态断言零未样式化类名）：

| 组件 | 核心职责与契约 |
|---|---|
| `PluginPageShell` | S1 顶层壳：挂 `data-fui-scope`、`container-type: inline-size`、框体安全区、拖拽顶栏、`UnifiedBannerSlot`、`PluginErrorBoundary` |
| `SplitWorkbench` | 主从双栏工作台：`clamp(276px, 26cqi, 328px)` 列表 + `flex: 1` 详情，`<920px` 自动单栏钻取并保留返回栏与状态 |
| `CanvasWorkbench` | 居中流式画布：`sm (760) / md (920) / lg (960)`，可选 `triagePane`（`>=820px` 内联，`<820px` 自动降级为 `SideDrawer`） |
| `SubToolbar` | 固定 `40px` 次级工具栏，支持 `leading` / `trailing` 及批量选择态 `batchBar` 原地互斥替换不增高 |
| `FilterPopover` | 紧凑筛选浮层触发钮：`activeCount > 0` 高亮显示计数角标与一键清除 `×` 钮，支持外部点击/`Esc` 退栈 |
| `SideDrawer` | 统一右侧滑出抽屉（`default` `340–440px` / `wide` `360–620px`），`z-index: var(--fui-z-drawer)`，内建 `useModalFocus` 与离页 `dirtyGuard` |
| `UnifiedBannerSlot` | 单槽通知仲裁器：`P1 阻断/认证 > P2 失败 > P3 降级 > P4 轻提示`，多条折叠为 `+N` 队列切换，杜绝横幅堆叠 |
| `WorkspaceState` | 6 态统一反馈容器（`loading`/`empty`/`error`/`degraded`/`auth-required`/`unavailable`），`empty` 采用 `0.5px dashed` 克制卡片，报错保留旧数据、`requestId` 收进折叠诊断 |
| `SkeletonList` | 同构行骨架列表（`--dsw-alias-bg-skeleton` + `fui-skeleton-pulse`，`prefers-reduced-motion` 下自动静止），避免全页大旋转圈 |
| `CountText` | 诚实计数原语：`{ scope: 'loaded' \| 'matching' \| 'total', value: number \| null, unit }`，`tabular-nums`，`value == null` 显式显示「数量未知」，绝不伪造 `0` |
| `StatusPill` / `AvatarBadge` | 双主题 AA 达标状态胶囊（`--fui-ink-*` + `--fui-tint-*`）；确定性 6 色圆形联系人头像（`corner-shape: round`） |
| `MetricInlineStrip` | 单行紧凑数值指标条（`tabular-nums` + 语义强调态，`null` 诚实展示 `—`，替代首屏全 `0` 统计大卡） |
| `FloatingBatchBar` | 底部居中悬浮多选动作岛（`border: 0` + `--fui-elevation-prominent`，显示已选计数、动作组与一键清空） |
| `ActionToast` | 应用级瞬态反馈与一步撤销条（对 `'pending'` 态自动静默抑制，严守 S6 红线） |
| `C3ConfirmModal` | C3 高危确认门禁（R7）：结构化呈现动作/影响范围/来源目标/确认人（`confirmer`），可选显式勾选解锁，初始焦点落「取消」，提交锁定防重，`unknown` 诚实待核验 |
| `SettingsCard` / `DiagnosticDrawer` | S3 标准 `R20 + 0.5px` 设置卡；默认折叠 `<details>` 脱敏诊断抽屉 |
| `SandboxedHtmlFrame` | 不可信 HTML `srcdoc` 沙箱阅读器：支持完整文档与 HTML 片段自动包裹、实时同步 `useHostTheme()` 及「跟随主题 / 浅色纸面 / 深色纸面」对称切换 |
| `ComposerCapsule` / `QuickOverlay` | S4 对话分体胶囊 + 非阻塞 Pin 浮层（内置 `resolveQuickOverlayLayout(availableHeight, bannerCount)` 三档高度预算引擎） |

### 4.3 第三层：`@heluo/forge-ui/runtime` 与 `@heluo/forge-ui/jsx-runtime`

| 导出 | 职责 |
|---|---|
| `injectPluginStyles(pluginId, styleKey, cssText)` | 单实例 `<style data-plugin="..." data-plugin-css="...">` 注入，仅创建者返回可调用 `dispose()`（杜绝卸载泄漏与双挂载误删） |
| `detectHostTheme()` / `useHostTheme()` | 观测 `document.body[data-ds-dark-theme]`（`MutationObserver`）+ `prefers-color-scheme` 兜底，零 RGB 亮度猜测 |
| `useModalFocus(active, containerRef, initialFocusRef, onEscape)` | 模态/抽屉焦点圈定（支持 `initialFocusRef` 与 `[data-modal-autofocus]`）、`Escape` 关闭与触发控件焦点归还（兼容无 `HTMLElement` 的 Node 测试沙箱） |
| `useAnimatedPresence` / `useFixedPopoverStyle` / `useInlineConfirm` | 受控进退场生命周期；视口/插件根（`.fui-scope`、`[data-fui-scope]` 或自定义 `boundarySelector`）防裁剪定位；内联二次确认态 |
| `RESERVED_HOST_COMBOS` / `useScopedHotkeys` / `createEscapeStack` / `useEscapeLayer` | 作用域热键绑定：强制 `isComposing`/`keyCode === 229` IME 守卫、放行可编辑控件、拒绝抢占 `@`/`/`/`Mod+K`/`Mod+B`；内建 5 层优先级 `Esc` 退栈协调器 |
| `createSessionHandoffStore(options)` | `ENG-003 P13` 跨新会话来源子页面定位承接存储：通用透传任意子工作区路由载荷与待发送提示，覆盖显式 `sessionId` 与 `__next__` 双通道及 TTL 自动过期 |
| `writeComposerDraft(face, text, options)` | `R7` 仅预填对话输入框草稿辅助：兼容多种宿主输入句柄并在无会话时自动回退剪贴板，绝不自动提交发送 |
| `createSingleErrorReader(errorMap, fallback)` | `ENG-003 P5` 单一错误解包口：映射已知业务错误码，保留 `TypeError`/`ReferenceError` 等真实代码异常可见 |
| `PluginErrorBoundary` | 插件槽位根节点错误边界：崩溃隔离不拖垮宿主，提供自然语言提示、重试与折叠诊断 |
| `@heluo/forge-ui/jsx-runtime`（`Fragment` / `jsx` / `jsxs` / `jsxDEV`） | 宿主安全 JSX 运行时：将编译器静态 `children` 数组变参展开至宿主单例 `React.createElement`，不绑定 React 18/19 私有内部符号 |

## 5. 全局层级（Z-Index）、无障碍与文案规范

| 变量 | 值 | 用途（对齐 DSH `AppFrame` & `ui-primitives`） |
|---|---|---|
| `--fui-z-sticky` | `10` | 局部堆叠上下文内吸顶工具栏/表头 |
| `--fui-z-local-overlay` | `30` | 面板内悬浮写信/局部遮罩（不越出插件根容器） |
| `--fui-z-popover` | `100` | Portaled 下拉菜单/`FilterPopover`/`HoverCard` |
| `--fui-z-drawer` | `500` | 应用级 `SideDrawer`（高于宿主 `sidebarDrawer 71`、低于 `Modal`） |
| `--fui-z-drawer-popover` | `520` | 抽屉内部弹出的菜单/气泡 |
| `--fui-z-modal` | `1000` | `Modal` / `C3ConfirmModal` |
| `--fui-z-toast` | `1100` | 全局 `Toast`（`shell.overlay`） |
| `--fui-z-lightbox` | `1200` | 原图预览 `ImageLightbox` |

- **输入模态与触控**：所有 `:hover` 规则包入 `@media (hover: hover)`；选中、展开、按下与 `:focus-visible` 置于外部；`@media (pointer: coarse)` 下输入框字号 `>= 16px`、触控目标 `>= 44px`。
- **IME 零误触**：所有 `Enter`/`Esc`/单键监听必须检查 `!event.isComposing && event.keyCode !== 229`。
- **禁用原生弹窗**：严禁调用 `window.confirm`/`window.alert`/`window.prompt`。
- **微文案红线**：统一使用「小原 Work」「小原邮件」等正式称谓；主视图不暴露 `OIDC`、`Refresh Token`、`CLI`、`profile` 或原始错误枚举码；不超过两句的中文提示省略句末句号。

## 6. 全局静态注册表、共享构建预设与 8 项 CI 守卫

1. **全局 UI 注册表（`scripts/lib/ui-registry.mjs` + `tests/ui-registry.test.mjs`）**：登记仓库全部 14 个带 UI 的包，校验 `settings.section` 唯一 `id`/`order`（`-10` `forge-iam`、`-5` `forge-my-stats`、`10` `forge-models`、`25` `skills-manager`、`26` `forge-experts`、`29` `devops-readiness`、`30` `forge-engineering`、`50` `gitee`、`55` `xiaoyuan`、`56` `forge-docs`、`58` `forge-mail`、`60` `devops`）、必配 `settings.section.icon`、`sidebar.panellist` 唯一 `id`/`order`（`2/3/20/25/30`）、`cssPrefixes` 基线登记与新增零撞名，以及所有 `document.head` `<style>` 注入必须具备 disposer 清理。
2. **共享构建预设（`@heluo/forge-ui/build`）**：导出 `DSH_PLATFORM_EXTERNALS`、`DEFAULT_JSX_RUNTIME_PATH`（支持 `jsxRuntimePath: true` 直接内联 `@heluo/forge-ui/jsx-runtime`）、`normalizeBuildOutput`（跨工作区软链与独立检出字节一致）、`sanitizeBundledDigitRuns`、`rewriteWebkitBackdropFallback`、`collectThirdPartyNotices`（穿透 `build/esm` 嵌套子清单提取根包许可证并脱敏作者邮箱）、`buildPluginClientBundle`（支持 `minifyWhitespace`）、`publishStagedDir`（原子同级换目录与异常回滚）与 `checkGeneratedArtifacts`，彻底消除各包复制粘贴构建脚本、许可证采集器与自定义 JSX shim 漂移。
3. **8 项可失败自动化守卫与一键聚合运行器（`@heluo/forge-ui/testing`）**：提供 `runForgeUiDesignGuards` 一次性聚合执行以下 8 项校验（亦可按需单调）：
   - `assertLiveDswTokens`：仅允许实测活跃 `--dsw-*` / `--dsh-*` / `--fui-*` / `--dsw-static-*` 及显式声明的插件私有前缀变量；
   - `assertZeroBareColors`：剥离注释与登记品牌白名单后零 Hex、零 `rgb()`/`rgba()`；
   - `assertDualThemeWcagContrast`：隔离 `@media` 覆盖后基于真实 DSH 亮/暗 sRGB 色板与 Alpha 合成校验文字 `>= 4.5:1`、控件 `>= 3:1` 及浅色相邻表面分离；
   - `assertGeometryAndElevation`：校验 `50%`/`100%`/`999px`/`9999px` 配对 `corner-shape: round`、禁止中性 `border` 叠 `--dsw-elevation-*`、禁止 `100vw`/`100vh`/`100dvh`、禁止 `font-size: var(--dsw-font-*)`、可选禁止自绘 `::-webkit-scrollbar` 与功能字重 `> 500`；
   - `assertStyleLifecycleDisposal`：校验 `<style>` 注入具备清理路径；
   - `assertHoverAndReducedMotion`：校验 scoped `prefers-reduced-motion`（拦截无作用域 `*` 通配）与 `@media (hover: hover)`；
   - `assertAccessibilityAndIme`：禁止原生 `confirm`/`alert`/`prompt`，校验键盘 `Enter` 处理器含 IME 保护；
   - `assertNoTechnicalJargon`：校验主视图可见文案零黑名单内部术语。
4. **Agent 协作与工程路由联动**：本规范与 [AGENTS.md §3.2 / §5](../../AGENTS.md#32-专项规范深潜入口) 及项目技能（`plan-forge-change`、`add-forge-plugin`、`implement-forge-integration`、`review-forge-pr`）保持双向静态链接闭环，由 `tests/skills-standard.test.mjs` 守护。

## 7. 已落地标杆插件映射

| 标杆插件 | 对接本框架方式 |
|---|---|
| **小原邮件（`@heluo/forge-plugin-mail`）** | 以 `devDependencies` 引入 `@heluo/forge-ui`，全面复用 `@heluo/forge-ui/build`（`buildPluginClientBundle` + `jsxRuntimePath: true` + `sanitizeBundledDigitRuns` + `collectThirdPartyNotices` + `publishStagedDir` + `checkGeneratedArtifacts`，零私有 JSX shim）、`@heluo/forge-ui/runtime`（`injectPluginStyles` / `useHostTheme` / `useModalFocus` / `PluginErrorBoundary`）、`@heluo/forge-ui/tokens.css`（`data-fui-scope`）、`AvatarBadge`、`CountText` 及 `@heluo/forge-ui/testing` 8 项自动化守卫 |
| **小原会议（`@heluo/forge-plugin-meeting`）** | 以 `devDependencies` 引入 `@heluo/forge-ui`，主面板直接基于 `PluginPageShell`、`@heluo/forge-ui/tokens.css` + `patterns.css` 与 `runtime` 构建；构建期全量收敛至 `@heluo/forge-ui/build`（`minifyWhitespace: true` + `collectThirdPartyNotices` 嵌套 `socket.io-client` 许可证解析 + `publishStagedDir` + `checkGeneratedArtifacts`，零私有许可证脚本）并通过 8 项双主题 WCAG AA 与 P9 变异守卫 |
