# Forge 专家智能体管理插件详细设计

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-023 |
| 文档名称 | Forge 专家智能体管理插件详细设计 |
| 版本 | V1.1.2 |
| 文档状态 | 评审收敛草案（已吸收 2026-12-10 EGM Goldfish 全流程评审意见） |
| 密级 | — |
| 作者 | hrygo |
| 编制 | Agent（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-11-20（V0.5.0 基线）；V1.1.0 待确认 |
| 确认事项 | V0.5.0：在管理页通过按钮手动启用专家。V1.1.0（待确认）：下线 `@` 专家候选、收敛为「企业授权专家目录 + 会话内非阻塞委派选择器」、确立「预选与提交分离」及逐轮外发门禁 |
| 适用范围 | 首次使用与新增调用权限的个人启用规则、三符号分工、企业授权专家目录、会话委派选择器、主机路由契约、风险限制及分阶段实施验收计划 |
| 最后更新 | 2026-12-29 |
| 门禁 | 生产下线 `@` 专家候选须先同步修订 `delegra-experts-prd.md`（`FE-FR-04/17`、`FE-AC-03/04/17`）及 Issue `#243`；真实委派须通过 `#244`、`#246`、`#247` 取证门禁；目标宿主接缝（`#1170`，原 `#245`）已于 2026-12-29 在 DSH `0.3.0-rc.2` + 企业底座 `0.3.0` + Experts `0.3.0` 实测通过 |
| 模块状态 | 已有实现（`packages/forge-plugin-experts/`，Host 模块与单产物 `client.js`），V1.1.0 交互重构中 |

> 编制依据包括 2026-11-20 V0.5.0 独立设计评审、2026-12-10 EGM Goldfish 五阶段评审汇总（[consolidated_review_report.md](../../engineering/reviews/2026-12-10-forge-experts-v1-design-review/consolidated_review_report.md)）及对 `packages/forge-plugin-experts/` 现有实码的核验。`layout.selectPanel` 与 `conversation.input.for(binding.ctx)` 的宿主用法以同仓 `@heluo/forge-plugin-devops-workbench` 作为参考先例，在 `@heluo/forge-plugin-experts` 目标发行物中的实际表现按 §6.2 实测。
>
> 关联文档：[专家 PRD](../../requirements/delegra-experts-prd.md)、[需求与场景基线](../../requirements/requirements-baseline.md)、[专家接入方案](../../plans/2026-11-18-forge-experts-integration-proposal.md)、[PLAN-038](../../plans/2026-12-07-forge-experts-architecture-journey-ux-plan.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[Issue #243](https://github.com/hrygo/heluo-forge/issues/243)、[Issue #246](https://github.com/hrygo/heluo-forge/issues/246)。

## 1. 结论

### 原生委派适配（#247）

目标宿主 DSH `0.3.0-rc.2` 采用 **native adapter 事件路线**：客户端经宿主原生 `@` 来源选择已启用专家并绑定提交，Host 通过 `agent/pre-step` 绑定活动根会话与当前员工身份，经 `tools.register` 注册受限工具，并在委派工具执行前以 `prestep.beforeToolCall` 守卫；会话选择器与无候选提交桥保留为显式配置的兼容路径。目标宿主接缝已在 2026-12-29 内网实测通过（隔离安装、模拟登录、目录查询及原生 `@` 选人提交创建 Delegra 任务，见[实现与验证记录](../verification/forge-experts.md)）。原生适配器核验活动根会话与当前员工身份，委派和追问通过共享策略的 `executeAction` 逐次确认，在外发回调内复核授权。自动历史引用按当前身份、会话、专家和委派范围筛选，最多六轮。索引仅在进程内维护，重启后的历史连续性待验收。

### 1.1 用户问题

员工需要在 DeepSeek Harness（DSH）中发现 Delegra 云端授权给自己的跨领域专家智能体，核对其职责、工具权限与数据外发策略，手动启用常用专家，并在会话中显式指定由 DSH 主助手委派给哪位云端专家处理任务。员工在输入框中高频使用 `@` 引用本地文件、代码片段或历史会话，使用 `/` 调用本地技能与斜杠指令。将云端专家混入 `@` 候选会使同一触发符同时承担上下文引用与专家选择两种语义，造成目标解析混淆，且与会话底部选择器形成双入口覆写冲突（`PLAN-038` `ARC-03`）。

### 1.2 概览

`@heluo/forge-plugin-experts` 确立输入框三符号职责分工：`@` 仅引用上下文（文件、代码、历史会话），`/` 仅调用本地技能与斜杠指令，从 `@` 补全候选列表移除云端专家。插件以「**主助手协调 + 受控云端委派**」为产品定位，提供三个协同入口：

1. **企业授权专家目录（一级目录视图）**：经侧边栏入口打开主视图（面板 ID：`forge-experts-directory`），展示员工在当前组织内获准查看的专家、可披露的职责与外发权限摘要、可选示例提示词，以及「启用 / 停用」个人开关。首次获权与撤权复授的专家默认 `enabled: false`。本视图定位为企业授权目录，不建设插件市场或排行榜。
2. **会话内非阻塞委派选择器（唯一会话内选角入口）**：位于对话框底部工具栏模型选择器左侧（`conversation.input.right`），默认态显示「委派：无（仅本地主助手）」（`local / main`），与模型选择正交分离，明确传达「由主助手委派给云端专家」而非「替换本地模型」。
3. **设置页诊断入口（`settings.section`）**：保留连接状态、组织/项目授权范围核对、偏好回读诊断与「前往专家目录」快捷入口。

在交互流转上，确立**预选与提交分离（Summon ≠ Submit）**：在目录视图点击「选择委派」或「填入示例」仅切回对话并预选委派胶囊（`SELECTED_EXPERT`），浏览与预选阶段不发起出站委派请求、不触发自动发送；员工可继续编辑任务文本并用 `@` 附加本地文件，显式点击发送后才触发可信提交、`forgePolicy.decideEgress` 外发判定与必要的人工确认（HITL）。

本包独立交付，依赖同一 profile 内已挂载的[企业底座](forge-enterprise.md)。底座就绪仅表示宿主加载完成；员工登录态、目录可见性与委派权限须分别由 Forge IAM、组织范围与 Delegra 独立校验。

### 1.3 核心术语、配置开关与外部跟踪边界

| 术语 / 标识 | 定义与本设计中的边界 |
| --- | --- |
| DSH / DSH Host | DeepSeek Harness 桌面/Web 客户端及其本机 Node.js 插件宿主进程，负责同源路由、本地持久化与插件生命周期 |
| Delegra | 部署于云端的企业专家管理与执行服务（Paperclip 运行时），持有专家目录、授权事实、接单状态与任务生命周期 |
| Forge Policy / HITL | 本机外发策略门禁（`forgePolicy.decideEgress`）与本机人工确认（Human-in-the-Loop），触发需求基线 C1–C4 数据出境规则时须先取得一次性 `confirmationToken` |
| `storageDomain` | DSH 宿主提供的版本化本地存储服务（JSON 原子替换后端），本插件通过 `defineDomain` 声明 `forge_experts` v1 域保存个人启停偏好 |
| `managementEnabled` / `dispatchEnabled` | 插件 Host 配置开关，默认值均为 `false`。前者控制目录与偏好路由开放；后者依赖前者及宿主前置轮次守卫接缝就绪，控制真实委派提交开放。DSH `0.3.0-rc.2` 由 native adapter 接入 `agent/pre-step`、`tools.register` 与调用前守卫；宿主事件、agent 注册表或工具注册表缺失且无 `agentHooks.registerPreStep` 时告警并 fail-closed 停用新派发，安装或工具注册异常时回滚并终止装配 |
| P1–P9 守卫 | [DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md) 定义的插件结构约束：P1 单产物 `client.js`、P2 Host 纯装配与业务轴零交叉导入、P5 单一错误码解包入口（`.body?.error?.code` 仅 1 处）、P6 显式状态机、P7 Host 为单一真源、P8 同源与 CSRF 校验、P9 变异证明 |
| `#243`–`#247` | 跟踪议题：`#243` 云端专家实施总览与范围裁决；`#244` Delegra 员工身份与目录授权契约；`#245` DSH 原生提交绑定与草稿恢复接缝；`#246` 本插件目录与选角交付；`#247` 主助手委派与异步结果对账 |

## 2. 目标、非目标与责任边界

### 2.1 设计目标

| 目标 | 可观察结果 |
| --- | --- |
| 清晰发现有权使用的企业专家 | 在企业授权专家目录按组织范围浏览全部可见专家与可调用专家；通过获准披露的职责、工具资源或动作范围及可选示例判断是否适用；按稳定 `expertId` 区分同名项；摘要缺失或目录不完整时如实提示 |
| 落实三符号分工并自主管理常用专家 | 输入框 `@` 仅保留宿主文件与上下文引用，不再出现云端专家候选；每个员工账号按已保存偏好管理个人启用列表；首次获权与撤权复授均默认未启用，暂不接单与个人停用分别呈现 |
| 预选与提交分离及逐轮外发治理 | 目录预选与示例填入不产生出站委派请求、不自动发送、不静默覆写已有草稿；显式发送及绑定会话的后续每一轮追问均经 `forgePolicy.decideEgress` 校验并在命中 C1–C4 规则时触发 HITL 确认 |
| 会话级范围校验与 Fail-Closed 保护 | 目录展示组织级授权，会话选角与提交核对当前会话委派范围；停用、撤权或作用域变更导致预选失效时，阻断发送、保留草稿并提示重选或新建本地会话，不得静默降级至本地发送 |

### 2.2 非目标（Non-Goals）

本版本（V1.1.0）明确**不做**以下内容，防止范围蔓延：

1. **不建设插件市场或个性化推荐**：不引入评分、排行榜、服务端「高频/常用专家」统计接口（`view=frequent`）、个人置顶列表或收藏排序。
2. **不实现二期多专家与主动推荐**：不预埋「专家团（多专家编排）」字段与「主助手主动推荐委派卡片」协议或 UI 占位（与 `delegra-experts-prd.md` §2.3 一致）。
3. **不实现按业务域折叠分组**：会话内选择器采用扁平列表 + 即时搜索（已启用专家 `> 6` 时自动聚焦搜索框），不引入模糊的 `6–8` 分组阈值。
4. **不拆分 `client.js` 懒加载分包**：继续遵守 P1 单产物 `client.js` 约定，待实测遥测证明存在首屏加载瓶颈后再评估分包。
5. **不提供跨会话上下文自动分叉迁移**：当已绑定会话（`LOCKED_BOUND`）中的专家被撤权时，展示只读失效提示并提供标准「新建会话」入口，不自动把受撤权专家生成的历史上下文迁移至另一云端专家。
6. **不建设专家创建后台或独立目录同步服务**：专家配置、权限裁决与运行环境完全归属 Delegra。

### 2.3 责任边界与上游 PRD 对齐门禁

Delegra 持有专家目录、权限、接单状态、共享实例托管与任务生命周期；个人对话与凭据按当前员工严格隔离。插件负责目录呈现、个人启停偏好、会话委派选角、草稿桥接与任务状态展示。已受理任务继续按 Delegra 规则执行。[专家接入方案 §4](../../plans/2026-11-18-forge-experts-integration-proposal.md#4-delegra-权限隔离与数据) · [运行时镜像设计](../delegra-runtime-images.md)

**上游文档同步门禁（生产放量前必须完成）**：
- `delegra-experts-prd.md` 已更新至 V0.11.0 代拟草案，按 V1.1.0 修订 `FE-FR-04`、`FE-FR-17`、`FE-AC-03`、`FE-AC-04`、`FE-AC-17` 的 `@` 专家候选下线口径；该修订、Issue `#243` 验收项以及 DSH `0.3` 原生 `@` 专家选择路径的范围表述仍须项目负责人确认后同步。
- `delegra-experts-prd.md` §3.2 规定「默认不把上一次选择的专家默认为所有未来消息的接收方」；V1.1.0 将该规则口径明确为**跨新建会话默认不继承**（每次新建会话均重置为 `local / main`），而在单次已绑定会话内保持 `LOCKED_BOUND` 以维持云端专家线程一致性，并在锁定胶囊旁提供一键「新建本地会话」退出入口。

### 2.4 关键使用场景

| 情境 | 员工操作 | 预期结果 |
| --- | --- | --- |
| 首次登录后启用专家 | 从侧边栏打开「企业授权专家目录」，查看能力摘要后点击「启用」 | 专家初始为未启用；保存确认后进入当前账号的已启用列表，并在获权且可接单的会话委派选择器中可见 |
| 从目录选择委派并附带 `@文件` | 在目录点击已启用专家的「选择委派」（或「填入示例」），回到对话后键入 `@` 附加本地文件并点击发送 | 预选切回对话、胶囊显示「委派给：{专家名}」，无出站请求、不自动发送；若原输入框非空，「填入示例」弹出「替换 / 追加 / 取消」确认；键入 `@` 仅现文件/上下文源；点击发送后走可信提交与 Policy/HITL |
| 从已绑定专家 A 的会话打开目录并委派专家 B | 在 `LOCKED_BOUND(A)` 会话中打开目录，点击专家 B 的「选择委派」 | 原 `LOCKED_BOUND(A)` 会话不被改写；系统自动开启一个未持久化的新空白会话并预选专家 B，保持跨会话上下文隔离 |
| 预选后专家被停用或撤权 | 另一窗口停用该专家后，点击发送原草稿 | 胶囊进入 `SELECTION_STALE`，阻断发送、保留草稿并提供「重新选择」或「切回仅本地主助手」，服务端新增任务为零，不得静默发往本地模型 |
| 绑定会话的第 2 轮追问包含敏感资料 | 在 `LOCKED_BOUND` 会话中继续用 `@` 附加客户数据文件并发送追问 | 追问入口（`POST /tasks/{taskId}/followups`）同样执行 `forgePolicy.decideEgress`；命中 C1–C4 规则时弹出新的 HITL 确认卡并要求当次一次性 `confirmationToken` |
| 绑定会话中途专家被管理员撤权 | 在 `LOCKED_BOUND` 会话收到撤权事件或 `401/403` | 会话进入 `LOCKED_REVOKED` 只读提示态，清除受限缓存结果并保留未发送追问草稿，提供「新建会话」快捷入口 |
| 新建会话直接提问（不委派专家） | 新建会话并选定工作区，直接输入并回车 | 委派选择器保持「委派：无（仅本地主助手）」，不触发 `/api/forge-experts/selections`，按原生本地主会话处理 |

## 3. 技术方案

### 3.1 宿主装配、插槽拓扑与 `#1170`（原 `#245`）提交接缝约束

`@heluo/forge-plugin-experts` 采用 Host + Client 独立插件形态，浏览器侧保持 P1 单产物 `client.js`（经 `window.__ModuleLoader__.load(...)` 加载并经 `ctx.effect` 回收），注册以下宿主扩展点：

1. **企业授权专家目录（主视图）**：通过 `ctx.inject(['layout'], ...)` 注册 `sidebar.panellist` 与 `main`（`panelId: 'forge-experts-directory'`，经 `layout.selectPanel('forge-experts-directory')` 打开、`layout.selectPanel(null)` 返回对话）。仅当运行时检测到宿主未提供 `layout.selectPanel` 或 `sidebar.panellist` 时，才启用 `sidebar.footer.action` + `shell.overlay` 兼容抽屉。
2. **会话内非阻塞委派选择器**：通过 `ctx.slots.inject('conversation.input.right', ...)` 注册 `id: 'forge-experts-picker'`（`order: 10`，位于 `conversation.input.model` 紧左侧）。不覆写 `conversation.input.model` 与 `conversation.hero.agentPreset`（均为 `single` 槽）。
3. **任务追踪卡片与设置诊断页**：保留 `chat.taskCard`（`id: 'forge-experts-task-card'`，`order: 25`）与 `settings.section`（`id: 'forge-experts'`，`order: 25`，精简为诊断与跳转目录入口）。
4. **原生 `@` 选择与 `#1170`（原 `#245`）宿主接缝路线**：DSH `0.3.0-rc.2` 未提供独立于 `inputTriggers` 的提交拦截 API（Track A 不成立），也未提供 `agentHooks.registerPreStep` 与 `inputTriggers` 的 `prepareSubmit` / `onDraftRecovery`。实际采用 **native adapter 事件路线**：
   - **客户端原生 `@` 选择**：插件经宿主 `inputTriggers` 注册 `@` 来源；在收到已认证 Host 就绪事件且服务端同时开启 `dispatchEnabled` 与 `isolatedMentionsPreviewEnabled`（`ready.nativeMentionsEnabled === true`）后，提供已启用专家候选。选中后通过原生 `CommandClaim.submit` 申请单次 `selectionToken` 并以 `<forge-experts-selection ...>` 用户消息提交，不直接外发任务；显式关闭插件 README 所述 `legacyNativeClaims` 时不自动启用。显式配置会话选择器与无候选提交桥（`forge-experts-submit-bridge`，`query()` 恒返回空数组、`onPick()` 拒绝专家点选）的兼容路径继续保留，并由 `structure.test.mjs` 守卫。
   - **Host native adapter**：`src/index.mjs` 在请求 `dispatchEnabled`、宿主未提供 `agentHooks.registerPreStep` 且存在 `ctx.on`、`agents.get`、`tools.register` 时装配 `src/native-host.mjs` 的 `createNativeHostAdapter`。适配器监听 `agent/pre-step` 绑定活动根会话的专家选择轮次，核验当前员工身份、根会话与委派范围后向该轮注入调用 `forge_experts_delegate` 的指令；通过 `tools.register` 注册受限委派、状态、结果、等待、追问、取消与对账工具；委派工具执行前复核单次选择标记、根会话与 IAM，并调用 `prestep.beforeToolCall` 守卫后再进入外发与策略门禁；监听 `session/event`（`turn/end`）、`agent/error`、`agent/disposed`、`session/disposed` 结算或清理轮次。
   - **Fail-closed 降级**：宿主缺少所需事件、agent 注册表或工具注册表且无 `agentHooks.registerPreStep` 时，插件记录告警并停用新派发（`dispatchEnabled` 按未启用处理），目录、设置与既有任务仍按权限访问；native adapter 工具注册或安装失败时回滚已注册路由与工具并终止装配，不开放新派发。
   - **目标环境实测（2026-12-29）**：在 DSH `0.3.0-rc.2`、企业底座 `0.3.0`、Experts `0.3.0`（页面导入 v3 / CLI 单包）完成隔离安装、模拟登录与目录查询，并在内网以 DSH 原生 `@` 选择专家提交任务，成功进入主助手轮次且经委派工具在 Delegra 创建任务；记录见[实现与验证记录](../verification/forge-experts.md)。

| 接入面 | 核验依据 | 目标发行物验收 |
| --- | --- | --- |
| 专家目录与设置页 | `sidebar.panellist`、`main`、`layout.selectPanel` 已有同仓 `devops-workbench` 先例；DSH `dsh-v0.2.1-rc.3` 的 `ui-settings/src/client/contract/slots.ts` 声明根级设置槽 | 2026-12-29 目标 DSH `0.3.0-rc.2` 隔离安装与目录查询通过；`forge-experts-directory` 装入、切换、返回对话、旧宿主 `sidebar.footer.action` + `shell.overlay` 抽屉降级及卸载回收由 `host-install.test.mjs` 与 `client.test.mjs` 合成宿主/单测覆盖 |
| 草稿桥接与 `@` 隔离 | 同仓 `devops-workbench` 已使用 `ctx.inject(['conversation', 'sessions'])` → `conversation.input.for(binding.ctx)`（`setDraft`、`focus`、`notify`）；会话选择器兼容路径使用无候选提交桥，DSH `0.3` 原生模式经宿主 `@` 来源选择已启用专家 | 验证「选择委派」不改写草稿、「填入示例」非空草稿弹窗确认、`setDraft` 不可用时显式复制按钮；上述桥接与原生 `@` 选择由 `client.test.mjs`、`host-install.test.mjs` 覆盖，目标环境原生 `@` 选人提交已于 2026-12-29 实测通过 |
| 提交拦截接缝（`#1170`，原 `#245`） | `src/index.mjs` 在无 `agentHooks.registerPreStep` 时依宿主事件、agent 注册表与工具注册表装配 `src/native-host.mjs` 的 native adapter；以 `agent/pre-step`、`tools.register` 与委派工具执行前 `prestep.beforeToolCall` 守卫绑定提交，宿主依赖缺失时 fail-closed 停用新派发 | 目标 DSH `0.3.0-rc.2` 实测原生 `@` 选择经主助手轮次与委派工具在 Delegra 创建任务；Track A 独立提交接口不存在；普通文字隔离、失效/重放/取消与轮次结算边界由 `native-host.test.mjs` 等覆盖 |
| Host 存储与路由 | `packages/forge-plugin-experts/src/index.mjs` 已验证 `export const inject = ['webServer', 'connection', 'storageDomain', 'iam']`、`webServer.register({ kind: 'prefix', path, handler })`、`PREFERENCES_DOMAIN_SPEC` 与 `.table(PREFERENCES_TABLE)` | 在目标 profile 验证单 Host 写入、重启回读、失败恢复、CSRF 头校验与 SSE 重连 |
| Delegra 权限 | `deploy/v2026.1106.0-r2` 的 `paperclip_list_agents` 按 `agent:read` 提供目录，任务创建另按上下文校验 `tasks:assign` | 用授权员工账号验证组织内资格、会话范围、接单状态、分页完整性及撤权收敛（`#244`） |

### 3.2 组件架构与 Host 模块状态所有权

```mermaid
flowchart LR
    User["员工"] --> Dir["企业授权专家目录 (main / overlay)"]
    Dir -->|"选择委派 / 填入示例 (DraftBridge, 零出站)"| Picker["会话委派选择器 (conversation.input.right)"]
    User --> Picker
    Dir -->|"目录与个人启停"| Host["DSH Host (routes.mjs)"]
    Picker -->|"会话可选专家"| Host
    IAM["Forge IAM"] -->|"getSession / 凭据交换"| Host
    Host -->|"员工专用通道"| Delegra["Delegra 目录与任务服务"]
    Host -->|"forge_experts v1"| Store["DSH storageDomain"]
    Host -->|"EventStreamHub (单连接 SSE)"| Dir
    Host -->|"EventStreamHub (单连接 SSE)"| Picker
    Picker -->|"显式发送 (ComposerSubmitBridge)"| Submit["Host 选择绑定 + PreStep + Policy/HITL"]
    Submit -->|"逐轮复验与受限受理"| Delegra
```

下表覆盖 `packages/forge-plugin-experts/` 主要 Host 模块与单产物 `client.js`（遵循 P2 业务轴零交叉导入守卫）：

| 模块路径 | 类型 / 轴 | 职责与 V1.1.0 变更说明 |
| --- | --- | --- |
| `src/index.mjs` | 装配入口 | 纯 Cordis 装配点（零可变状态），连接所有业务轴并向 `ctx.effect` 注册释放逻辑；请求委派且宿主无 `agentHooks.registerPreStep` 时装配 native adapter，依赖缺失时告警并按 fail-closed 停用新派发 |
| `src/native-host.mjs` | 适配器 | 创建 native adapter：监听 `agent/pre-step` 与 `session/event` 等宿主事件绑定活动根会话的专家选择轮次，经 `tools.register` 注册受限工具，在委派工具执行前调用 `prestep.beforeToolCall` 守卫；宿主事件、agent 注册表或工具注册表不可用时拒绝装配 |
| `src/scope.mjs` | 业务轴 | 解析 IAM `getSession()`、Delegra 组织作用域与 `scopeEpoch` 代次，执行实时 IAM 复核 |
| `src/catalog.mjs` | 业务轴 | 经员工通道分页拉取 Delegra 目录、缓存短期快照；V1.1.0 透传可选 `domain` 与 `samplePrompts` 展示字段并支持 `domain` 筛选 |
| `src/preferences.mjs` | 业务轴 | `forge_experts` v1 存储域唯一写入者；维护 SHA-256 键、`editToken` 并发写序、撤权复授重置与回读结算 |
| `src/mentions.mjs` | 业务轴 | 原 `@` 候选投影模块；V1.1.0 保留文件名以维持 P2 轴边界，语义复用为**会话可选专家计算服务**（服务 `/session-candidates` 与 `/mentions` 兼容别名） |
| `src/selection.mjs` | 业务轴 | 管理单次 `selectionToken` 签发、服务端载荷摘要绑定（`payloadDigest`）与 TTL 过期清理 |
| `src/dispatch.mjs` | 业务轴 | 执行 `POST /tasks`、追问、取消、对账、待对账索引持久化与**逐轮 `evaluatePolicy` / HITL 门禁** |
| `src/prestep.mjs` | 业务轴 | 每轮单次委派守卫、轮次结算与 `draftRecoveryId` 缓冲；由 native adapter 在 `agent/pre-step` 中通过 `prepareTurn` 绑定并在委派工具执行前以 `beforeToolCall` 守卫，或经 `agentHooks.registerPreStep` 直接注册 |
| `src/tool.mjs` | 业务轴 | 面向主助手注册受限专家工具定义（委派禁用时仅暴露回查/对账/取消工具） |
| `src/delegra-client.mjs` | 业务轴 | 封装 Delegra HTTP 客户端与 IAM audience 凭据交换 |
| `src/routes.mjs` | 业务轴 | 同源路由、连接鉴权、CSRF 头校验、SSE 广播；V1.1.0 新增 `GET /session-candidates` 与 `GET /catalog?domain=` |
| `src/errors.mjs` | 支撑模块 | 统一 `ExpertsError` 与 `serializeError` 错误体序列化 |
| `src/digest.mjs` | 支撑模块 | 规范 JSON 数组 SHA-256 摘要计算（持久键与载荷摘要复用） |
| `client.js` | 单产物客户端 | 按 `ctx` 隔离 `ClientRuntimeStore`（零 `localStorage`），拆分 `EventStreamHub`、`ComposerSubmitBridge`、`DraftBridge`，渲染目录视图、会话委派选择器、任务卡与设置诊断页，所有槽位入口包裹 `ForgeExpertsErrorBoundary` |

### 3.3 交互模型：企业授权专家目录、会话选择器与「预选与提交分离」

#### 3.3.1 企业授权专家目录（`forge-experts-directory`）

目录视图包含三个紧凑区块（不设排行榜或置顶区）：
1. **顶部筛选栏**：搜索框、可选业务域筛选（来源于目录 `domain` 字段，缺失时隐藏该筛选器）、状态筛选（全部可见 / 已启用 / 未启用）以及当前组织作用域与活动会话可用性提示。
2. **专家列表（卡片网格）**：每张卡片展示专家名称、同名区分标识（`disambiguation`）、授权状态（已获调用权 / 仅查看）、一句话职责、获准披露的工具资源或外发策略等级，以及「启用 / 停用」开关与「选择委派」操作；当存在活动会话且该专家在当前会话项目无调用资格时，卡片显式标示「当前会话范围不可调用」。
3. **专家详情抽屉**：展示完整获准披露的能力与外发说明、最多 3 条可选示例提示词（`samplePrompts`，若 Delegra 未返回则不渲染该区块），以及「填入示例」按钮。

#### 3.3.2 预选与提交分离（Summon ≠ Submit）与 `DraftBridge` 规则

从目录视图点击「选择委派」或详情抽屉点击「填入示例」时，严格遵守以下无损规则：
- **未启用专家**：点击「选择委派」前须先显式完成一次带 `editToken` 的启用保存确认（同步更新本地投影，避免与 SSE 竞态），不在发送热路径混入偏好写入。
- **「选择委派」不改写草稿**：仅切换面板回对话、将目标会话选择器置为 `SELECTED_EXPERT` 并调用 `face.focus()`，**严禁调用 `face.setDraft` 覆写已有文本**。
- **「填入示例」保护已有草稿**：写入前检查当前输入框是否为空；若非空，弹出轻量确认（「替换当前草稿 / 追加到末尾 / 取消」），确认后再调用 `face.setDraft` 与 `face.focus()`。若宿主未提供 `setDraft`，不得静默覆盖操作系统剪贴板，而是在提示条中展示可选中文本与显式「复制示例」按钮。
- **零自动发送**：`DraftBridge` 禁止调用任何 `send` / `submit` 方法；输入框上方展示轻提示条（「已选择委派给 {专家名} · 发送时经企业策略校验，可继续编辑或 `@` 添加本地文件」）。

#### 3.3.3 跨会话路由与前端状态机（`SM-Picker`）

选择器按 `sessionId` 维护 8 个确定态（遵循 P6/P7），**SSE 瞬态重连留在 `EventStreamHub` 传输层处理，不作为硬阻断状态**：

| 状态 | 含义 | 关键事件与迁移 | 界面表现 |
| --- | --- | --- | --- |
| `UNBOUND` | 空白首页（无有效 `sessionId`） | 选定工作区创建会话 → `IDLE_LOCAL`；在目录点「选择委派」→ `UNBOUND_SELECTED(E)`（暂存预选，选定工作区创建空白会话时自动落入 `SELECTED_EXPERT(E)`，发送前不落盘服务端会话） | 首页隐藏或弱化提示 |
| `IDLE_LOCAL` | 默认态（`selectedExpertId = null`） | 点胶囊 → `MENU_OPEN`；目录点「选择委派」→ `SELECTED_EXPERT(E)`；直接发送 → 走本地主助手 | 中性胶囊「委派：无（仅本地主助手）」 |
| `MENU_OPEN` | Portal 展开扁平可选列表（已启用 `> 6` 自动聚焦搜索框，底部直达目录） | 选「无」→ `IDLE_LOCAL`；选专家 `E` → `SELECTED_EXPERT(E)`；Esc/点外部 → 恢复原态；SSE 确认失效 → 撤下旧列表并重查 | Portal 浮层（上方空间 `< 180px` 自动向下翻转） |
| `SELECTED_EXPERT` | 已暂存 `{ expertId, scopeEpoch, viewVersion }` | 点 `×` → `IDLE_LOCAL`；显式发送 → `PREPARING_SUBMIT`；收到服务端确认的停用/撤权/范围变更事件 → `SELECTION_STALE` | 高亮胶囊「委派给：{专家名} ×」 |
| `SELECTION_STALE` | 预选专家经服务端确认失效或 `POST /selections` 拒绝 | 重选有效专家 → `SELECTED_EXPERT`；用户显式切回本地 → `IDLE_LOCAL`；尝试发送 → 阻断并保留草稿 | 警示胶囊 + 悬浮提示条（「重新选择 / 切回仅本地」），禁止静默发送 |
| `PREPARING_SUBMIT` | 串行申请 `selectionToken` 并等待原生提交或 HITL 确认（加在途锁） | 原生受理（`NATIVE_ACCEPTED`）→ `LOCKED_BOUND`；HITL 确认中保持草稿；目录触发新委派时禁用或 `AbortController` 中止并丢弃迟到 token；原生拒绝或 Host 拒绝 → `SELECTED_EXPERT` / `SELECTION_STALE` 保留草稿 | 控件禁用，防并发双发 |
| `LOCKED_BOUND` | 会话首轮已绑定专家 `E` | 后续追问走 `POST /tasks/{taskId}/followups`（**每轮均重跑 `decideEgress` + HITL**）；在目录委派**同一**专家 `E` → 仅返回聚焦；在目录委派**不同**专家 `B` → **不改动当前会话**，开启新空白会话并预选 `B`；中途撤权/返回 `401/403` → `LOCKED_REVOKED` | 只读标签「已委派：{专家名}」+「新建本地会话」入口 |
| `LOCKED_REVOKED` | 已绑定会话中的专家中途被撤权或不可访问 | 阻断新追问、清理受限结果缓存、保留未发送追问草稿；用户点击「新建会话」→ 开启独立新会话（`IDLE_LOCAL`） | 只读警示横幅 +「新建会话」按钮 |

**交互与无障碍约束**：
- Portal 浮层与提示条经 `createPortal(..., document.body)` 渲染，避免被 DSH docked composer 的 `will-change: transform` 裁切；样式统一经 `ensureForgeExpertsStyles()` 仅消费 `--dsw-*` 语义变量并遵守 `prefers-reduced-motion`。
- 菜单打开时无条件聚焦（`≤ 6` 项聚焦菜单容器，`> 6` 项聚焦搜索框），容器单点监听 `onKeyDown` 支持 `ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter`/`Escape`、`aria-activedescendant` 与中文 IME 组合输入（`isComposing` / `keyCode === 229`）。

### 3.4 员工授权、目录与个人偏好并发保存

- **身份与目录**：Host 通过 Forge IAM `getSession()` 与 audience 凭据交换访问 Delegra；出站前后均复验 `scopeEpoch` 与 IAM 一致性，浏览器仅接收最小展示字段。目录分页游标绑定 `(employee, orgId, filter, catalogVersion)`。`domain`（`string | null`，缺失时归入未分类或隐藏筛选）与 `samplePrompts`（`Array<{ id: string; title: string; prompt: string }>`，最多 3 条）均为可选展示字段，Delegra 未提供时前端平滑降级，不阻塞 V1.1.0 交付。
- **个人偏好存储（`forge_experts` v1）**：使用 `storageDomain` 的 `preferences` 表，键为 `SHA-256([instanceId, orgId, issuer, subject, expertId])`，单记录 JSON 体积上限 `4 KB`，保存 `{ enabled, revision, authContinuityDigest }`。
- **并发写序与 `editToken` 结算**：
  1. Host 为可管理条目签发绑定 `(expertId, scopeEpoch, authContinuityDigest, revision, ttl)` 的 `editToken`；写入时独立复验当前连接、身份与组织调用资格。
  2. 同一 Host 串行处理启停与撤权收敛；重复提交返回 `202 pending`；基于过期修订或旧授权提交返回 `409`，Client 提示刷新并自动重拉最新 `editToken` 供重试。
  3. **`PUT /preferences/{expertId}` 同步返回最新投影**：保存成功后响应体直接返回最新 `{ enabled, revision, viewVersion }`，Client 同步更新 `ClientRuntimeStore`，避免异步 SSE 到达前的瞬态 `SELECTION_STALE` 闪烁。
  4. 丢回包后通过请求头 `x-forge-experts-edit-token` 调用 `GET /preferences/{expertId}` 回读结算；介质结果不明返回 `EXPERT_PREF_SAVE_UNKNOWN` 并暂停受影响选角。

### 3.5 Client 到 Host 的同源接口契约

所有路由均校验 DSH 连接鉴权与当前员工上下文；所有写路由（`PUT` / `POST`）强制校验三个请求头：`x-forge-experts-request: 1`、`content-type: application/json`、`sec-fetch-site: same-origin | none`。

#### 3.5.1 核心 V1.1.0 接口（共 14 项，与 `src/routes.mjs` 一一对齐）

| 入口 | 方法与输入 | 成功结果与关键契约 |
| --- | --- | --- |
| `/api/forge-experts/catalog` | `GET`：`view=directory\|callable`、`query`、`domain`（新增可选）、`cursor`、`limit`（`1..100`，默认 `50`） | 返回范围、分页游标与专家列表（含可选 `domain`、`samplePrompts`、权限摘要及已确认偏好/`editToken`） |
| `/api/forge-experts/preferences/{expertId}` | `GET`：可选请求头 `x-forge-experts-edit-token` | 返回当前已确认偏好及可用 `editToken`；带头时附结算状态；待确认返回 `202` |
| `/api/forge-experts/preferences/{expertId}` | `PUT`：`{ enabled: boolean, editToken: string }` | 确认保存后返回最新偏好、修订号与 `viewVersion`（同步更新客户端状态）；进行中返回 `202` |
| `/api/forge-experts/session-candidates` | `GET`：`sessionId`、`query` | 返回当前会话 `viewVersion`、授权有效期、可选专家列表（含 `disambiguation`）及冷启动计数 `eligibleButDisabledCount` |
| `/api/forge-experts/selections` | `POST`：`{ sessionId, expertId, taskText, draftVersion, reuseRefs? }` | 校验三条件交集并签发服务端强绑定 `(userId, sessionId, expertId, payloadDigest, policyVersion, TTL <= 60s)` 的单次 `selectionToken`（`201`） |
| `/api/forge-experts/tasks` | `POST`：携单次 `selectionToken` 及可选 `confirmationToken` | 在偏好串行边界执行最终复验与 `decideEgress` / HITL 校验后交付 Delegra（`201`，幂等重放 `200`） |
| `/api/forge-experts/tasks/pending` | `GET` | 返回当前作用域代次的待对账请求索引列表 |
| `/api/forge-experts/tasks/reconcile` | `POST` | 批量对账当前作用域待确认任务并推送权威状态 |
| `/api/forge-experts/tasks/by-request/{requestId}` | `GET` | 按原 `requestId` 授权回查单次请求受理状态 |
| `/api/forge-experts/tasks/{taskId}` | `GET` | 查询任务运行状态投影 |
| `/api/forge-experts/tasks/{taskId}/result` | `GET` | 按当前员工授权读取任务结果投影（原始结果默认折叠） |
| `/api/forge-experts/tasks/{taskId}/followups` | `POST`：`{ requestId, body, confirmationToken? }` | **每轮追问均重跑 `decideEgress` 与 HITL 校验**，校验通过后以当前员工身份提交追问（`201`） |
| `/api/forge-experts/tasks/{taskId}/cancel` | `POST` | 提交取消请求，返回服务端确认的取消态 |
| `/api/forge-experts/events` 与 `/turns/finalized` | `GET`（SSE / JSON） | SSE 推送 `ready`（含 `hostInstanceId`、`scopeEpoch`）、`scope-changed`、`catalog-invalidated`、`preference-updated`、`candidates-invalidated`、`task-reconciled`、`turn-finalized`；`/turns/finalized` 返回当前代次近期轮次元数据 |

#### 3.5.2 兼容与废弃过渡接口

- `GET /api/forge-experts/mentions`：保留为 `GET /api/forge-experts/session-candidates` 的只读完全等价别名（响应体结构 100% 一致），计划在所有客户端升级至 V1.1.0 后的下一个大版本移除。
- SSE 事件 `mentions-invalidated`：与新事件名 `candidates-invalidated` 双发（同一触发点），下个大版本移除 `mentions-invalidated`。

#### 3.5.3 错误码、任务对账与串行安全边界

- **统一错误映射（P5）**：所有错误体返回 `{ error: { code, message, retryable } }`，由 `client.js` 唯一入口解包（`401` 未登录、`403` 无组织权限、`404` 专家或任务不可访问、`409` 范围/令牌/修订冲突、`503` 目录或存储暂不可用、`EXPERT_PREF_SAVE_UNKNOWN` 介质未定、`EXPERT_POLICY_CONFIRMATION_REQUIRED` 需 HITL 确认）。
- **任务卡代次对账**：切换任务或作用域代次变更时废弃旧在途回包；`404 EXPERT_TASK_NOT_FOUND` 或 `401/403` 时清除缓存结果并保留未提交追问草稿；存在交叠回查时首次 404 转为可重试的 `503 EXPERT_ACCEPTANCE_UNKNOWN` 并保留待对账索引，二次权威 404 移出索引。
- **IAM 实时复核**：返回待对账列表、批量结果、近期轮次及发送 SSE 前均复核实时 IAM 与 `scopeEpoch`；并发冲突复核后仍不匹配返回 `409 EXPERT_SCOPE_MISMATCH`。
- **出站串行边界与草稿恢复**：每次选择分配 `draftRecoveryId`；Host 在出站前先登记待对账索引并持久化最小请求关联，再在与偏好更新同一串行边界内完成最终范围、启停、载荷摘要与 `decideEgress` 复验；同作用域内同一追问 `requestId` 严格串行持有，关联记录不可读时返回 `503 EXPERT_STORAGE_UNAVAILABLE` 并阻断外发。

## 4. 备选方案与取舍

| 备选方案 | 做法与收益 | 技术代价与取舍结论 |
| --- | --- | --- |
| 继续使用 `@` 召唤专家或采用 `@expert:` 命名空间 | 沿用聊天群 `@` 成员习惯，或通过前缀区分文件与专家 | 即使加前缀，仍需用户记忆双套触发语法，且窄下拉无法展示企业授权范围与外发提示；同时与底部委派选择器形成双入口竞态（`ARC-03`）。V1.1.0 下线 `@` 专家候选，让 `@` 专职上下文引用 |
| 获权即自动启用进入会话候选 | 省去员工首次手动启用步骤 | 组织批量授权变更会直接污染员工日常委派列表并扩大误外发面；默认 `enabled: false` 落实最小暴露原则，要求员工在核对能力与外发摘要后显式启用（详见 [Issue #243](https://github.com/hrygo/heluo-forge/issues/243) 权限收敛要求） |
| 目录点击「选择委派」直接发送任务 | 减少一次点击确认 | 员工无法在发送前核对外发范围、修改示例文本或用 `@` 附加本地文件，易触发误外发。V1.1.0 坚持「预选与提交分离」，严禁自动发送 |
| 取消 `LOCKED_BOUND`，允许单会话每轮自由切换不同云端专家 | 单会话内可串行调用多位专家 | 破坏 Delegra 线程上下文连续性，且极易将专家 A 返回的受限数据隐式带入专家 B 的上下文（违反 PRD §6.1 隔离约束）。V1.1.0 保留会话级 `LOCKED_BOUND`，并在锁定胶囊旁提供一键「新建本地会话」以及目录跨专家自动开新会话 |
| 独立目录同步服务或写入通用 Client 设置 | 减少远端读取或复用通用设置表单 | 副本在撤权同步窗口内可能返回越权条目；通用设置难以保证逐专家 `editToken` 并发写序与员工/组织隔离。设计沿用 Delegra 实时目录 + Host `storageDomain` 专有偏好表 |
| 覆写 `conversation.input.model` 或 `conversation.hero.agentPreset` | 复用既有位置，不占新增插槽 | 两者均为 `single` 槽，覆写会破坏官方模型选择与 Agent Preset 且强化「替换模型」误解。采用 `conversation.input.right`（`list` 槽，`order: 10`）独立呈现委派目标 |

**提交绑定与宿主降级路径**：目标 DSH `0.3.0-rc.2` 不提供 Track A 独立提交拦截 API，已采用 native adapter 事件路线（`agent/pre-step` + `tools.register` + 委派工具执行前 `prestep.beforeToolCall` 守卫），并于 2026-12-29 目标环境实测通过（`#1170`）。宿主缺少所需事件、agent 注册表或工具注册表时按 fail-closed 停用新派发并告警，不回到未受守卫的发送路径；native adapter 安装或工具注册异常时回滚已注册路由与工具并终止装配。旧会话选择器与 Track B 无候选提交桥仅作为显式配置的兼容路径。

## 5. 风险与限制（Risks & Limits）

| 风险类别 | 具体风险与边界限制 | 缓解与兜底措施 |
| --- | --- | --- |
| 宿主接缝风险（`#1170`，原 `#245`） | DSH `0.3.0-rc.2` 未暴露 `agentHooks.registerPreStep`、独立的 `inputTriggers.prepareSubmit`（Track A 不存在）或 `onDraftRecovery`，接缝依赖 `agent/pre-step`、`tools.register`、`session/event` 等原生事件与注册表 | native adapter 在事件、agent 注册表与工具注册表齐全时启用；依赖缺失时告警并 fail-closed 停用新派发，安装或注册异常时回滚并终止装配，目录与既有任务保持可访问；目标版本 2026-12-29 已实测原生 `@` 选人并创建 Delegra 任务 |
| 安全与合规风险（C1–C4） | 绑定会话第 2 轮追问新增敏感文件或重放旧 `selectionToken` 可能导致绕过 HITL | 每轮追问（`POST /followups`）强制重跑 `decideEgress`；`selectionToken` 与 `confirmationToken` 服务端强绑定 `payloadDigest` 且 TTL `<= 60s` 单次消耗 |
| 网络与 SSE 稳定性风险 | 企业 VPN 切换、休眠或代理 60s 超时引发 SSE 瞬断，若直接置 `SELECTION_STALE` 会阻断正常发送 | 将指数退避 + 抖动重连留在 `EventStreamHub` 传输层；仅服务端权威失效事件或 `POST /selections` 拒绝才触发 `SELECTION_STALE` |
| 上游契约不确定性（`#244`） | Delegra 若暂不提供 `domain` 或 `samplePrompts` 字段，可能阻塞目录 UI | 将两者定义为可选展示字段，缺失时自动隐藏对应 UI 区块，不作为 V1.1.0 交付前置阻塞 |
| 单产物包体与宿主降级风险 | `client.js` 保持 P1 单产物，目录与抽屉代码增长会增加解析体积；旧宿主 `shell.overlay` 存在 z-index 与焦点管理差异 | 通过 §2.2 非目标严格裁剪非必需功能控制体积；为 `shell.overlay` + 详情抽屉单测覆盖 Esc 关闭、z-index 层级与焦点归还 |
| 上游文档漂移风险 | PRD V0.11.0 代拟草案、`#243` 验收项与 DSH `0.3` 原生 `@` 选择路径的范围表述尚待确认 | 将 PRD/`#243` 范围同步列为生产放量硬门禁，避免测试与产品口径分裂 |

## 6. 逐文件实施与验收计划

按 `#243` 范围裁决与三阶段增量推进，每阶段结束后仓库均保持可构建、可测试的绿灯状态。

| 阶段 | 目标与准出条件 |
| --- | --- |
| **Phase 1：解耦 `@` 候选与强化提交安全** | 完成 `#1170`（原 `#245`）接缝核验并采用 native adapter 事件路线（`agent/pre-step` + `tools.register` + 委派工具执行前守卫）；拆分 `mountMentionsSource` 为 `EventStreamHub` 与 `ComposerSubmitBridge`；下线插件自建 `@` 专家候选投影并更新 `structure.test.mjs` 守卫与 P9 变异证明；补齐 `selectionToken` 载荷绑定与 `POST /followups` 逐轮 `decideEgress`；`pnpm --filter @heluo/forge-plugin-experts test` 通过 |
| **Phase 2：企业授权专家目录与预选提交分离** | 接入 `sidebar.panellist` + `main`（`panelId: 'forge-experts-directory'`，旧宿主降级 `shell.overlay`）与 `DraftBridge`（保护非空草稿、零自动发送）；实现 `catalog.mjs` 可选 `domain`/`samplePrompts` 透传、`PUT /preferences` 同步返回版本与 `GET /session-candidates` 路由；精简 `settings.section`；客户端单测与 `host-install.test.mjs` 通过 |
| **Phase 3：上游契约联调与生产放量** | 完成 PRD V0.11.0 与 `#243` 修订确认；完成 `#244`、`#247` 目标环境真实联调与 `LOCKED_REVOKED` / 跨专家开新会话端到端验收；`#1170` 宿主接缝实测结果归档至 `docs/design/verification/forge-experts.md`，其余实测补齐后按配置开放 `managementEnabled` 与 `dispatchEnabled` |

### 6.1 逐文件变更清单（按阶段排序）

| 阶段 | 操作 | 仓库相对路径 | 具体变更与完成条件 |
| --- | --- | --- | --- |
| Phase 1 | `Modify` | `packages/forge-plugin-experts/src/selection.mjs` | 为 `selectionToken` 增加 `payloadDigest`、`policyVersion` 与 `<= 60s` TTL 绑定及原子单次消费 |
| Phase 1 | `Modify` | `packages/forge-plugin-experts/src/dispatch.mjs` | 在 `followupTask` 中强制逐轮执行 `evaluatePolicy`（`decideEgress`）与 `confirmationToken` 校验 |
| Phase 1 | `Modify` | `packages/forge-plugin-experts/client.js` | 拆分 `mountMentionsSource` 为 `EventStreamHub`（含指数退避重连）与 `ComposerSubmitBridge`；接入 DSH `0.3` 原生 `@` 选择与 Track B 无候选提交桥（显式会话选择器兼容路径）；移除 `ARC-03` 覆写态；实现 `LOCKED_REVOKED` 横幅与「新建本地会话」 |
| Phase 1 | `Modify` | `packages/forge-plugin-experts/test/structure.test.mjs` | 移除 `assertIsolatedMentionsGate` 与 `isolatedMentionsPreview` 依赖；新增 `assertNoAtMentionExpertCandidates` 及其 P9 变异证明；更新 `assertComposerPickerSlotGuard`；保留 `assertSingleErrorReaderInClient`（`.body?.error?.code` 仅 1 处）与 `assertNoCrossAxisImports` |
| Phase 1 | `Modify` | `packages/forge-plugin-experts/test/selection.test.mjs` | 新增 `selectionToken` 载荷篡改拒绝、TTL 过期与单次重放拒绝用例 |
| Phase 1 | `Modify` | `packages/forge-plugin-experts/test/dispatch.test.mjs` | 新增 `LOCKED_BOUND` 第 2 轮追问命中 C1–C4 触发 HITL 确认与拒绝用例 |
| Phase 2 | `Modify` | `packages/forge-plugin-experts/src/catalog.mjs` | 透传可选 `domain` 与 `samplePrompts`（上限 3 条），支持按 `domain` 过滤并绑定游标 |
| Phase 2 | `Modify` | `packages/forge-plugin-experts/src/mentions.mjs` | 复用为会话可选专家投影服务，输出标准结构供 `/session-candidates` 与 `/mentions` 共用 |
| Phase 2 | `Modify` | `packages/forge-plugin-experts/src/routes.mjs` | 新增 `GET /api/forge-experts/session-candidates`（保留 `/mentions` 等价别名）；`GET /catalog` 支持可选 `domain`；`PUT /preferences/{expertId}` 同步返回 `viewVersion`；SSE 双发 `candidates-invalidated` 与 `mentions-invalidated` |
| Phase 2 | `Modify` | `packages/forge-plugin-experts/client.js` | 注册 `sidebar.panellist` + `main`（`panelId: 'forge-experts-directory'`，缺 `layout.selectPanel` 时降级 `sidebar.footer.action` + `shell.overlay`）；实现 `DraftBridge`（保护非空草稿、无自动发送、显式复制降级）；支持从 `UNBOUND`/`LOCKED_BOUND` 跨专家委派安全开新会话；精简 `settings.section` |
| Phase 2 | `Modify` | `packages/forge-plugin-experts/locale/en.json` | 增补目录视图、预选提示条、非空草稿替换/追加弹窗、「委派：无（仅本地主助手）」与 `LOCKED_REVOKED` 文案键 |
| Phase 2 | `Modify` | `packages/forge-plugin-experts/locale/zh.json` | 同上中文文案键，统一使用「常用专家」「示例提示词」「选择委派」术语 |
| Phase 2 | `Modify` | `packages/forge-plugin-experts/test/routes.test.mjs` | 覆盖 `/session-candidates` 与 `/mentions` 响应一致性、`GET /catalog?domain=`、`PUT /preferences` 同步返回 `viewVersion` 及 CSRF 头校验 |
| Phase 2 | `Modify` | `packages/forge-plugin-experts/test/client.test.mjs` | 覆盖 `@` 仅现宿主源、`DraftBridge` 非空草稿确认与零自动发送、`UNBOUND`/`LOCKED_BOUND` 跨专家委派、`shell.overlay` 降级与 Esc/焦点归还、可选 `layout`/`conversation` 为 `undefined` 时无崩溃、以及 `ARC-03` 缺席回归测试 |
| Phase 3 | `Modify` | `docs/requirements/delegra-experts-prd.md` | 同步修订 `FE-FR-04/17`、`FE-AC-03/04/17` 及 §3.2 跨会话默认规则口径 |
| Phase 3 | `Modify` | `docs/design/verification/forge-experts.md` | 记录目标终端实测命令、角色矩阵、制品摘要与逐项通过结果 |
| Phase 3 | `Modify` | `packages/forge-plugin-experts/test/host-install.test.mjs` | 补齐独立制品安装后目录视图装入、卸载清理与 `managementEnabled`/`dispatchEnabled` 启停回退验证 |

### 6.2 验收判据与验证命令

| 验收面 | 对应测试与环境 | 通过判据 |
| --- | --- | --- |
| 三符号分工与 `@` 回归 | `test/structure.test.mjs`、`test/client.test.mjs`、目标终端 | 输入框键入 `@` 仅展示宿主文件/上下文源，不出现云端专家项；`structure.test.mjs` 禁止守卫与 P9 变异证明通过 |
| 目录浏览与预选提交分离 | `test/client.test.mjs`、目标终端 | 点击「选择委派」不改写已有草稿；点击「填入示例」在草稿非空时弹出替换/追加/取消确认；预选期间网络面板无 `POST /selections` 与消息发送请求；`LOCKED_BOUND(A)` 下委派 B 自动开新会话且不改动会话 A |
| 逐轮外发与令牌绑定 | `test/selection.test.mjs`、`test/dispatch.test.mjs`、`#1170` | 首轮与第 2+ 轮追问均执行 `decideEgress` 与 HITL；篡改载荷或重放 `selectionToken` 被服务端拒绝；失效态阻断发送、保留草稿且不静默发往本地 |
| 偏好并发与 SSE 稳定性 | `test/preferences.test.mjs`、`test/routes.test.mjs` | `PUT /preferences` 同步更新 `viewVersion` 无瞬态失效闪烁；`editToken` 409 触发刷新重试；SSE 瞬断仅触发传输层重连不误阻断发送；撤权后 `LOCKED_BOUND` 转入 `LOCKED_REVOKED` 并提供新建会话 |
| 接口兼容与目录降级 | `test/routes.test.mjs`、`test/client.test.mjs` | `/mentions` 与 `/session-candidates` 响应完全一致；Delegra 省略 `domain`/`samplePrompts` 时目录无报错并隐藏对应区块；无 `layout.selectPanel` 时自动降级至 `shell.overlay` |
| 独立制品安装与回退 | `test/host-install.test.mjs` | 依次关闭 `dispatchEnabled`、`managementEnabled` 后释放全部插槽、路由与 SSE 连接；偏好文件与未知存储格式字节完整保留 |

离线与独立制品验证命令（运行 `host-install.test.mjs` 前须设置 `DSH_BIN` 指向目标 DSH CLI、`FORGE_EXPERTS_TARGET=web|desktop` 及临时制品目录 `FORGE_EXPERTS_ARTIFACT_DIR`）：

```sh
pnpm --filter @heluo/forge-plugin-experts test
forge_experts_artifacts=$(mktemp -d)
node scripts/build-enterprise-bundle.mjs --entry @heluo/forge-plugin-experts "$forge_experts_artifacts"
DSH_BIN=/path/to/dsh FORGE_EXPERTS_TARGET=web FORGE_EXPERTS_ARTIFACT_DIR="$forge_experts_artifacts" node --test packages/forge-plugin-experts/test/host-install.test.mjs
pnpm check
git diff --check
```
