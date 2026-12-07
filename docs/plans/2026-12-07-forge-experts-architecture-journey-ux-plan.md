# Forge 专家智能体架构、用户旅程与 UX/UI 综合优化实施方案

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-PLAN-038 |
| 文档名称 | Forge 专家智能体架构、用户旅程与 UX/UI 综合优化实施方案 |
| 版本 | V0.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 项目负责人（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 确认人 | 项目负责人 |
| 确认日期 | 待确认 |
| 适用范围 | `@heluo/forge-experts` 插件整体架构演进、端到端用户旅程闭环、全量 `--dsw-*` UX/UI 升级（关联 `#246`、`#247`、PR #710） |
| 最后更新 | 2026-12-07 |
| 门禁 | 保持 P1–P9 结构守卫零退化；离线全量单测与 `pnpm check` 必过；目标宿主 UI 与 HITL 确认链路按阶段取证准入 |

> 编制依据：2026-12-07 对 `packages/forge-experts/`（Host 10 业务轴 + `client.js` 单 bundle）、PR #710（`dc4fd4b6`）及 [CORP-DSH-DESIGN-023 V0.9.0](../design/plugins/forge-experts.md) 的全面代码与架构审查。
>
> 关联文档：[Forge 专家智能体管理插件详细设计（CORP-DSH-DESIGN-023）](../design/plugins/forge-experts.md) · [专家接入方案](2026-11-18-forge-experts-integration-proposal.md) · [专家 PRD](../requirements/delegra-experts-prd.md) · [运行时策略与 HITL 设计](../design/expert-runtime-policy-hitl.md) · [Issue #246](https://github.com/hrygo/heluo-forge/issues/246) · [Issue #247](https://github.com/hrygo/heluo-forge/issues/247)

## 1. 目标、现状基线与审查结论

### 1.1 现状基线

截至 PR #710（`dc4fd4b6`），`@heluo/forge-experts` 已完成以下基线能力：

- **Host 侧（P2 / P6 / P8）**：`src/index.mjs` 保持纯装配零可变状态；`scope`、`catalog`、`preferences`、`mentions`、`selection`、`dispatch`、`prestep`、`tool`、`delegra-client`、`routes` 10 个业务轴零跨轴导入；无 `prestep` 或 `forgePolicy.decideEgress` 时自动 fail-closed 关闭新委派，无 `selectionToken` 拒绝模型幻觉调用。
- **Client 侧（P1 / P5 / P7）**：单 bundle `client.js` 已具备唯一错误解包口 `resultCode`/`resultNotice`、SM-Picker 状态机、Portal 锚点计算 `computePortalMenuPosition`、键盘导航与中文 IME 保护、`SELECTION_STALE` 一键恢复按钮、`ExpertTaskStatusCard` 3 阶段进度条，以及首批 `--dsw-*` 选择器与任务阶段样式。

### 1.2 全面审查发现（14 项核心缺口）

| 维度 | 优先级 | 问题编号 | 现状代码落点与根因 | 优化目标 |
| --- | --- | --- | --- | --- |
| 架构设计 | P0 | ARC-01 | `client.js` 含 10 余个模块级全局 `Map`/`Set`（如 `boundPickerSessions`、`pendingPickerSubmissions`、`activePickerControllers`），多 `ctx` 实例存在串扰隐患 | 收敛为 per-`ctx` `ClientRuntimeStore`，随 `apply(ctx)` 建、随 `ctx.effect` 销 |
| 架构设计 | P0 | ARC-02 | `ExpertsManagementPanel` 与 `mountMentionsSource` 各自调用 `openEventStream`，打开设置页产生双 SSE 连接；失效广播未按 `sessionId` 过滤 | 引入引用计数单连接 `EventStreamHub`，按 `sessionId` 精准路由失效事件 |
| 架构设计 | P1 | ARC-03 | Composer Picker 与 `@` 候选双入口缺乏联动契约，同时选中时 `@` 静默覆盖 Picker 导致「视觉显示 A、实际发送 B」 | 建立显式双入口协同与从属覆写态，消除视觉与真实目标分裂 |
| 架构设计 | P1 | ARC-04 | 三大槽位组件未包裹本地 React Error Boundary，渲染异常可能触发 DSH 槽位退位（abdication） | 引入 `ForgeExpertsErrorBoundary` 包裹 3 个槽位入口，降级为可重试提示条 |
| 架构设计 | P2 | ARC-05 | `client.js` 超过 2,700 行，手写维护成本高 | 保持 P1 单 bundle 交付前提下，源码拆分为 `client/` 子模块并由零依赖构建脚本汇总 |
| 用户旅程 | P0 | JRN-01 | 首次冷启动因「默认未启用」导致选择器菜单仅显示「暂无可选专家」，未区分无权限与未启用 | `GET /mentions` 返回 `eligibleButDisabledCount`，空态给出「前往启用」主引导 |
| 用户旅程 | P0 | JRN-02 | 服务端已支持 `EXPERT_POLICY_CONFIRMATION_REQUIRED` 与 `confirmationToken`，但前端无 HITL 确认交互闭环 | 补齐内联/弹层 HITL 确认卡片，确认后携一次性 `confirmationToken` 完成提交 |
| 用户旅程 | P1 | JRN-03 | `ExpertsManagementPanel` 未消费 `GET /catalog` 的 `nextCursor`，也未展示能力与工具权限摘要详情 | 补齐分页「加载更多」、状态筛选与能力/工具权限折叠详情 |
| 用户旅程 | P1 | JRN-04 | `ExpertTaskStatusCard` 在非终态缺乏退避轮询，用户须反复手动点击刷新；`sources`/`artifacts` 为纯文本 | 增加退避轮询（3s→6s→12s，后台标签暂停）及产物打开、原文/请求号一键复制 |
| 用户旅程 | P2 | JRN-05 | `LOCKED_BOUND` 仅靠原生 `title` 提示，键盘与触屏用户难以理解锁定原因 | 增加锁定图标、`aria-description` 与可聚焦轻提示 |
| UX / UI | P0 | UX-01 | `FORGE_EXPERTS_CSS` 缺失管理页与任务卡主体样式，宿主中退化为裸 HTML 列表与未对齐按钮 | 补齐管理页、任务卡、原文抽屉与追问区的全量 `--dsw-*` 语义样式 |
| UX / UI | P1 | UX-02 | `SELECTION_STALE` 在输入栏同行渲染长提示与两枚按钮，窄屏（`<= 780px`）挤压模型选择器与发送键 | 收敛为触发器上方悬浮提示条（Anchor Popover），输入栏恒定 `32px` 单行 |
| UX / UI | P1 | UX-03 | `computePortalMenuPosition` 固定向上展开，低视口或高位锚点易裁切；长列表键盘高亮缺少可视滚动 | 上方不足 `180px` 自动向下翻转；活跃项变化时 `scrollIntoView({ block: 'nearest' })` |
| UX / UI | P1 | UX-04 | 候选菜单项缺接单状态点、字体层级与 `:focus-visible` 焦点环；任务运行态缺少微动效反馈 | 补齐 6px 接单绿点、主副标题层级、焦点环与遵循 `prefers-reduced-motion` 的运行态脉冲点 |

## 2. 整体架构优化设计

### 2.1 客户端运行时隔离与单连接 SSE 架构（ARC-01 / ARC-02 / ARC-04）

严格遵守 P1（浏览器侧交付单 bundle `client.js`）、P2（Host 轴独立）与 P7（Host 为单一真源）。将客户端分散的模块级全局状态收敛至 `createClientRuntimeStore(ctx)`，所有视图组件通过 `ForgeExpertsErrorBoundary` 隔离渲染异常，并通过单连接 `EventStreamHub` 共享 `/api/forge-experts/events`。

```mermaid
flowchart TB
    subgraph Host["DSH Host (@heluo/forge-experts/src)"]
        IDX["src/index.mjs (纯装配)"]
        RT["src/routes.mjs (同源 HTTP + SSE)"]
        AX["10 个独立业务轴\nscope / catalog / preferences / mentions\nselection / dispatch / prestep / tool"]
        IDX --> RT
        IDX --> AX
    end

    subgraph Client["DSH Client 单 Bundle (client.js)"]
        STORE["ClientRuntimeStore (per-ctx)\nbound / pending / rejected / controllers"]
        HUB["EventStreamHub\n引用计数单连接 SSE + sessionId 路由"]
        EB1["ForgeExpertsErrorBoundary"]
        EB2["ForgeExpertsErrorBoundary"]
        EB3["ForgeExpertsErrorBoundary"]
        PANEL["ExpertsManagementPanel\n(settings.section)"]
        PICKER["ExpertSessionPicker\n(conversation.input.right)"]
        CARD["ExpertTaskStatusCard\n(chat.taskCard)"]
        MENT["@ Mentions Source\n(inputTriggers)"]

        STORE --- HUB
        HUB -->|catalog / preference| EB1 --> PANEL
        HUB -->|session 过滤失效| EB2 --> PICKER
        HUB -->|task-reconciled| EB3 --> CARD
        HUB -->|mentions / scope| MENT
        STORE --- PICKER
        STORE --- MENT
    end

    RT <==>|"单条 SSE /api/forge-experts/events"| HUB
    PANEL & PICKER & CARD & MENT -->|"同源 Fetch + x-forge-experts-request"| RT
```

**关键设计约束**：

1. **Per-`ctx` 生命周期绑定**：`apply(ctx, options)` 创建独立的 `runtimeStore` 实例并在 `ctx.effect` 清理回调中调用 `runtimeStore.dispose()`（关闭 `EventStreamHub`、清空 `Map`/`Set`、置 `disposed = true`）。保留一个降级默认 store 供脱离 `apply(ctx)` 单独挂载组件的单元测试向后兼容。
2. **引用计数 SSE 复用**：`EventStreamHub.subscribe(listener)` 在订阅数从 `0 → 1` 时打开一条 `EventSource('/api/forge-experts/events')`，从 `1 → 0` 时关闭；重连逻辑（含永久关闭 5s 退避重连）集中在一处维护。
3. **按 `sessionId` 精准失效**：服务端 `mentions-invalidated` 事件已携带 `sessionId`（`null` 表示全局失效）；客户端 `ExpertSessionPicker` 仅当 `payload.sessionId == null || payload.sessionId === sessionRef.current` 时才清空候选并重查，避免多会话互相干扰。
4. **错误边界零退位**：`ForgeExpertsErrorBoundary` 捕获 `componentDidCatch` 后渲染紧凑降级提示（含「重试」按钮重置 `hasError`），不向 DSH Slot 宿主抛出未捕获异常。

### 2.2 Composer 选择器与 `@` 候选双入口协同决策（ARC-03）

将「会话级默认专家（Picker）」与「单轮显式点选（`@`）」的优先级和视觉呈现统一建模，杜绝「视觉显示 A、实际发送 B」：

```mermaid
flowchart TD
    START["用户点击发送 / 按 Enter"] --> HAS_AT{"草稿中是否包含\n有效 @ 专家引用?"}
    HAS_AT -->|"是 (@专家B)"| CHECK_LOCK{"当前会话 Picker\n是否为 LOCKED_BOUND?"}
    CHECK_LOCK -->|"否 (首轮)"| OVERRIDE["Picker 胶囊切换为从属提示:\n本轮由 @专家B 覆盖\n走 @ 专家B 可信提交链路"]
    CHECK_LOCK -->|"是 (已绑定专家A)"| SINGLE_TURN["保持会话级锁定专家A\n本次按单轮临时委派提交 @专家B\n(需通过 #245 绑定与 Policy 核验)"]
    HAS_AT -->|"否 (无 @ 引用)"| CHECK_PICKER{"Picker 当前阶段?"}
    CHECK_PICKER -->|"IDLE_LOCAL"| LOCAL["零阻塞直发本地主会话 (local / main)"]
    CHECK_PICKER -->|"SELECTED_EXPERT"| PREP["调用 POST /selections\n换取单次 selectionToken"]
    CHECK_PICKER -->|"LOCKED_BOUND"| BOUND["延续已绑定专家 (mode: bound)"]
    CHECK_PICKER -->|"SELECTION_STALE"| BLOCK["Fail-Closed 阻断发送\n保留草稿 + 悬浮条引导重选或切回默认"]
```

## 3. 端到端用户旅程闭环设计

### 3.1 六阶段完整用户旅程与异常恢复闭环

```mermaid
flowchart LR
    S1["1. 发现与启停\n管理页分页浏览\n展开能力/权限摘要\n手动启用专家"] --> S2["2. 冷启动引导\n选择器空态识别\neligibleButDisabledCount > 0\n一键直达管理页"]
    S2 --> S3["3. 非阻塞选用\n默认 local/main 直发\n或 Portal 点选/键盘筛选\n草稿与附件全程保留"]
    S3 --> S4["4. 可信绑定与 HITL\nPOST /selections 换票\n触发策略确认时弹 HITL 卡\n携 confirmationToken 二次提交"]
    S4 --> S5["5. 异步执行与追问\n3 阶段进度可视化\n退避轮询 + SSE 对账\nwaiting_user 显式追问"]
    S5 --> S6["6. 异常与跨会话恢复\n失效态悬浮一键恢复\n撤权/404 清理缓存结果\nA→B→A 会话隔离恢复"]
    S6 -.->|"重选或切回默认"| S3
```

### 3.2 冷启动空态引导契约（JRN-01）

- **Host 改动（`packages/forge-experts/src/mentions.mjs`）**：
  - 在 `list({ sessionId, query })` 中，当已确认启用列表为空（`eligibleIds.length === 0`）或交集候选为空时，读取当前作用域目录缓存统计「在当前组织具备调用资格但未启用」的专家数 `eligibleButDisabledCount`（无目录缓存或未获权时返回 `0`，不额外放大远端请求，也不泄露未授权专家信息）。
  - 响应体新增非敏感计数字段：`eligibleButDisabledCount: number`。
- **Client 改动（`packages/forge-experts/client.js`）**：
  - `ExpertSessionPicker` 区分三种空态：
    1. `query.trim().length > 0`：`未找到匹配「{query}」的专家`（附「清空搜索」按钮）。
    2. `eligibleButDisabledCount > 0`：`当前有 {N} 位可用专家尚未启用`（附主引导按钮 `前往启用专家`，点击调用 `props.onOpenSettings?.()`）。
    3. 其余情况：`当前会话暂无可选专家`。

### 3.3 Policy 人工确认（HITL）前端交互时序（JRN-02）

服务端 `dispatch.mjs` / `tool.mjs` 已支持 `EXPERT_POLICY_CONFIRMATION_REQUIRED` 与 `confirmationToken`，本方案补齐浏览器侧确认闭环，确保策略需要人工确认时草稿不丢、确认范围透明、绝不绕过策略门禁：

```mermaid
sequenceDiagram
    actor U as 员工
    participant P as ExpertSessionPicker / TaskCard
    participant H as DSH Host (routes / dispatch)
    participant POL as Forge Policy (decideEgress)

    U->>P: 提交新委派或追问
    P->>H: POST /selections 或 /tasks/{id}/followups
    H->>POL: decideEgress(action, target, content)
    POL-->>H: require_confirmation (confirmationScope, reason)
    H-->>P: 409/403 EXPERT_POLICY_CONFIRMATION_REQUIRED + details(scope, reason, summary)
    P->>U: 渲染 HITL 确认卡（目标专家、外发摘要、策略原因、草稿保留）
    alt 员工点击「取消」
        U->>P: 取消本次外发
        P-->>U: 关闭确认卡，完整保留草稿，零出站
    else 员工点击「确认本次外发」
        U->>P: 显式确认
        P->>H: 请求一次性 confirmationToken（宿主确认接口）
        H-->>P: confirmationToken（单次、绑定草稿摘要）
        P->>H: 携 confirmationToken 重试原请求
        H->>POL: 复验 confirmationToken 与草稿摘要
        POL-->>H: allow
        H-->>P: 201 Accepted（requestId / taskId, completed: false）
        P-->>U: 渲染任务状态卡（1. 云端受理 ✓ / 2. 排队待执行 ●）
    end
```

### 3.4 管理页分页、详情与任务卡退避轮询（JRN-03 / JRN-04）

1. **管理页（`ExpertsManagementPanel`）**：
   - 记录 `nextCursor` 与 `loadingMore` 状态；当 `nextCursor` 非空时底部展示「加载更多专家」按钮，点击以当前 `view`/`query`/`nextCursor` 追加合并条目（按 `expertId` 去重，且校验 `requestSeq` 与 `scopeEpoch` 防止切换视图时污染）。
   - 工具栏增加轻量状态筛选（`全部` / `已启用` / `可接单`），筛选仅作用于已加载视图，不破坏服务端分页游标语义。
   - 每行支持点击「能力与权限详情」展开折叠面板，展示获准披露的 `capabilities`、`toolScope` / `actions` 与 `callRestrictions`，缺失字段如实显示「未披露」。
2. **任务卡（`ExpertTaskStatusCard`）**：
   - 仅当任务处于非终态（`accepted`、`queued`、`running`、`cancelling`）且 `model.canRefresh === true` 时启动退避轮询：初始 `3s`，连续状态未变化逐步退避至 `6s` → `12s`（上限 `15s`），收到新状态或新 `runGeneration` 重置为 `3s`。
   - 监听 `document.visibilitychange`：标签页不可见时暂停定时器，恢复可见时立即执行一次去重刷新。
   - 组件卸载、任务切换、进入终态或收到 `401`/`403`/`404` 权限拒绝时立即停止轮询。
   - 已授权 `artifacts` 若含合法 `http:`/`https:` 或同源相对 `url`，渲染为可点击安全链接（`rel="noopener noreferrer"`）；为 `requestId` 与展开后的 `rawResult` 提供一键复制按钮与「已复制」轻反馈。

## 4. UX / UI 视觉与交互升级规范

### 4.1 全量 `--dsw-*` 设计令牌映射（UX-01）

所有样式统一由幂等函数 `ensureForgeExpertsStyles()` 注入，**严格只消费 `--dsw-*` 语义变量并提供安全回退值**，禁止硬编码深色/浅色互斥主题分支导致与 DSH 宿主割裂：

| 视觉元素 | 消费的 `--dsw-*` 变量（含回退） | 适用组件 |
| --- | --- | --- |
| 卡片与弹层底面 | `--dsw-bg-surface (#ffffff)`、`--dsw-bg-subtle (#f1f4f9)` | 管理页卡片、Picker 菜单、任务卡、HITL 确认卡 |
| 边框与分隔线 | `--dsw-border-default (#cfd6e3)`、`--dsw-border-subtle (#e2e8f0)` | 触发胶囊、列表项、原文抽屉、输入框 |
| 文本层级 | `--dsw-text-primary (#1e293b)`、`--dsw-text-secondary (#4f596b)`、`--dsw-text-muted (#7f8a9e)` | 专家主名、职责副标题、元信息与空态说明 |
| 主色与聚焦态 | `--dsw-accent (#2563eb)`、`--dsw-accent-soft (#eff6ff)`、`--dsw-accent-border (#bfdbfe)` | 选中胶囊、键盘活跃项、`:focus-visible` 焦点环、执行中阶段 |
| 成功与接单态 | `--dsw-success (#059669)`、`--dsw-success-soft (#ecfdf5)`、`--dsw-success-border (#a7f3d0)` | `LOCKED_BOUND` 标签、可接单绿点、已完成阶段 |
| 警示与待对账态 | `--dsw-warning (#d97706)`、`--dsw-warning-soft (#fffbeb)`、`--dsw-warning-border (#fde68a)` | `SELECTION_STALE`、`waiting_user`、`pending_delivery`、HITL 警示 |
| 危险与终止态 | `--dsw-danger (#dc2626)`、`--dsw-danger-soft (#fef2f2)` | `failed` / `cancelled` / `not_found` 顶部色条与错误横幅 |

### 4.2 Portal 自动翻转与长列表键盘滚动（UX-03）

升级 `computePortalMenuPosition(triggerRect, viewport, menuWidth = 340)`：

```text
spaceAbove = triggerRect.top - 16
spaceBelow = viewport.height - (triggerRect.bottom ?? triggerRect.top + 32) - 16
openDownward = spaceAbove < 180 && spaceBelow > spaceAbove

若 openDownward:
  top       = round(clamp((triggerRect.bottom ?? triggerRect.top + 32) + 6, 12, viewport.height - 172))
  maxHeight = round(clamp(spaceBelow - 6, 160, 340))
否则（默认向上展开，保持现有行为）:
  bottom    = round(max(12, viewport.height - triggerRect.top + 6))
  maxHeight = round(clamp(triggerRect.top - 24, 160, 340))
```

同时，在 `ExpertSessionPicker` 中监听 `boundedActiveIndex` 变化：当菜单展开且 `menuRef.current?.querySelector?.('[data-active-option="true"]')` 存在时，调用 `activeEl.scrollIntoView?.({ block: 'nearest' })`，确保长列表键盘上下导航始终可视。

### 4.3 窄屏 `SELECTION_STALE` 悬浮收敛与微反馈（UX-02 / UX-04）

- **失效态悬浮条（Anchor Popover）**：当 `picker.phase === 'SELECTION_STALE'` 时，输入栏内仅渲染 `32px` 警示胶囊；`fexp-picker-notice` 与 `fexp-picker-stale-actions`（`重新选择` / `切回默认助手`）通过 Portal 或相对定位浮层渲染在触发器正上方（`bottom: calc(100% + 6px)`），窄屏下（`<= 780px`）自动收窄至视口宽度减去 `24px`，彻底消除输入栏横向挤压。
- **候选列表视觉升级**：每个专家选项左侧增加 `6px` 接单状态圆点（`accepting` 使用 `--dsw-success`），主名称 `12.5px / font-weight: 500`，职责描述 `11.5px / --dsw-text-muted` 单行省略，所有可交互控件补齐 `:hover`、`:focus-visible`（`2px solid var(--dsw-accent)`）与 `:disabled` 样式。
- **任务卡微动效**：为 `data-stage-state="active"` 增加 `6px` 低幅呼吸指示点，并通过 `@media (prefers-reduced-motion: reduce)` 自动关闭动画；任务卡元信息栏新增最近同步时间（如 `上次同步：12:34:50`）。

## 5. 分阶段实施计划与逐文件变更清单

### 5.1 阶段划分与依赖关系

| 阶段 | 范围 | 目标问题 | 前置依赖 | 交付出口 |
| --- | --- | --- | --- | --- |
| **Phase P0** | 运行时隔离、单连接 SSE、冷启动引导、HITL 确认闭环、管理页与任务卡全量 `--dsw-*` 样式 | ARC-01、ARC-02、JRN-01、JRN-02、UX-01 | PR #710 合入或基于 `main` 开新分支 | `packages/forge-experts` 全量单测通过，SSE 连接数恒为 1，HITL 与冷启动正反向测试全绿 |
| **Phase P1** | Picker/`@` 双入口协同、Error Boundary、管理页分页与摘要抽屉、任务卡退避轮询、失效悬浮收敛、Portal 翻转与 `scrollIntoView` | ARC-03、ARC-04、JRN-03、JRN-04、UX-02、UX-03、UX-04 | Phase P0 验收通过 | 窄屏与长列表回归全绿，Error Boundary 故障注入测试通过，结构守卫 P1–P9 零退化 |
| **Phase P2** | 锁定态可解释提示、运行态微动效、`client/` 源码模块化拆分与构建脚本 | ARC-05、JRN-05 | Phase P1 验收通过 | 单 bundle 产物字节一致性校验通过，文档与验证记录同步归档 |

### 5.2 逐文件变更清单

| 阶段 | 文件路径 | 具体改动 | 对应测试与守卫 |
| --- | --- | --- | --- |
| P0 | `packages/forge-experts/src/mentions.mjs` | `list()` 返回 `eligibleButDisabledCount`（仅基于当前作用域已授权目录统计，不泄露未授权条目） | `test/routes.test.mjs`、`test/scope-catalog.test.mjs` 补充冷启动计数正反向用例 |
| P0 | `packages/forge-experts/client.js` | 新增 `createClientRuntimeStore` 与 `EventStreamHub`；`ExpertSessionPicker` 接入冷启动空态引导与 HITL 确认卡；`FORGE_EXPERTS_CSS` 补全管理页与任务卡全量 `--dsw-*` 样式 | `test/client.test.mjs`、`test/client-ux-polish.test.mjs` 断言单 SSE 连接复用、多 `ctx` 隔离、冷启动引导与 HITL 重试/取消 |
| P1 | `packages/forge-experts/client.js` | 新增 `ForgeExpertsErrorBoundary` 包裹 3 个槽位；实现 Picker/`@` 从属覆写联动；`ExpertsManagementPanel` 补齐 `nextCursor` 分页与能力摘要折叠；`ExpertTaskStatusCard` 补齐退避轮询、`visibilitychange` 暂停与产物/复制交互；升级 `computePortalMenuPosition` 向下翻转、`scrollIntoView` 与失效态悬浮条 | `test/client-ux-polish.test.mjs` 新增 Error Boundary 故障注入、双入口覆写、分页去重、退避轮询清理、向下翻转与悬浮收敛用例 |
| P1 | `packages/forge-experts/test/structure.test.mjs` | 新增守卫断言：禁止 `ExpertsManagementPanel` 绕过 `EventStreamHub` 直连 `EventSource`；确认 3 个槽位入口均经 Error Boundary 包装；保持 P1–P9 变异证明全部有效 | `node --test packages/forge-experts/test/structure.test.mjs` |
| P2 | `packages/forge-experts/client/` + `scripts/build-forge-experts-client.mjs` | 将 `client.js` 拆分为 `styles.js`、`runtime.js`、`panel.js`、`picker.js`、`task-card.js`、`index.js`，构建期输出单 bundle `client.js` 并纳入漂移校验 | `test/package-shape.test.mjs` 增加构建产物一致性校验 |
| 全阶段 | `docs/design/plugins/forge-experts.md`、`docs/design/verification/forge-experts.md` | 同步接口契约与各阶段实测取证记录 | `pnpm check:docs` |

## 6. 验收判据、验证命令与回退策略

### 6.1 验收判据

1. **架构与安全红线**：
   - `structure.test.mjs`（P1–P9 全部结构守卫与变异证明）100% 通过；`client.js` 仍保持单一 `resultCode` 错误解包口与零 `localStorage` 读写。
   - 同一浏览器标签页同时打开管理页、会话选择器与任务卡时，`/api/forge-experts/events` 并发 SSE 连接数严格等于 `1`；`ctx.effect` 卸载后连接数归 `0`。
   - 两个独立 `ctx` 实例在同一进程内并行运行时，会话绑定与待确认提交互不串扰。
2. **用户旅程闭环**：
   - 首次登录拥有可调用专家但未启用时，选择器空态明确显示未启用数量并提供一键直达管理页入口；无权限员工不泄露任何计数。
   - 策略返回 `EXPERT_POLICY_CONFIRMATION_REQUIRED` 时，前端展示确认卡并保留草稿；取消时零出站，确认后携 `confirmationToken` 一次成功。
   - 超过 50 位专家时可通过「加载更多」完整翻页；运行中任务无需手动点击即可按退避节奏自动同步至终态。
3. **UX / UI 质量**：
   - 管理页、选择器、任务卡在 DSH 亮/暗主题下均无裸 HTML 退化；`780px` 窄屏下 `SELECTION_STALE` 不挤压模型选择器与发送按钮。
   - 锚点距顶 `< 180px` 时 Portal 自动向下展开且不溢出视口；长列表键盘导航自动滚动可视。

### 6.2 验证命令

```sh
# 1. 运行 forge-experts 全量单元测试（含结构变异守卫与 UX 回归）
pnpm --filter @heluo/forge-experts test

# 2. 仓库级全量静态与文档校验
pnpm check
pnpm check:docs
git diff --check

# 3. 独立制品打包与目标宿主安装验收（需目标终端环境）
forge_experts_artifacts=$(mktemp -d)
node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-experts "$forge_experts_artifacts"
DSH_BIN=/path/to/dsh FORGE_EXPERTS_TARGET=web FORGE_EXPERTS_ARTIFACT_DIR="$forge_experts_artifacts" \
  node --test packages/forge-experts/test/host-install.test.mjs
```

### 6.3 回退策略

- **P0/P1 客户端视觉或交互回归**：`client.js` 改动全部保持既有 `data-testid`、`data-picker-phase`、`data-task-status` 契约零破坏；若某项 UI 增强（如悬浮提示条或退避轮询）在特定宿主版本出现兼容问题，可按特性开关或单提交回退至 PR #710 基线，不影响 Host 侧权限、偏好存储与可信提交安全门禁。
- **P0 `eligibleButDisabledCount` 兼容性**：前端按可选字段处理（`typeof res.body?.eligibleButDisabledCount === 'number' ? ... : 0`），旧版 Host 未返回该字段时自动平滑降级为既有空态文案。
- **P2 源码拆分回退**：若构建脚本引入发布流水线摩擦，可直接保留生成的单文件 `packages/forge-experts/client.js` 并移除拆分构建步骤，零影响运行时。
