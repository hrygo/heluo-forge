# 小原 Work DSH 0.4 运行时上下文管理、辅助模型接管与状态升级治理设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-047 |
| 文档名称 | 小原 Work DSH 0.4 运行时上下文管理、辅助模型接管与状态升级治理设计 |
| 版本 | V1.0.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-31 |
| 门禁 | 发布前须通过 §10 所列全部单元测试、锁定 `0.4.0-rc.2` 宿主契约探针、`0.3.0-rc.2 ↔ 0.4.0-rc.2` 状态升级与离线恢复演练，并在跨平台安装包与企业生产网关完成联调验收（未决事项见 §11） |

> 编制依据：锁定基线 `@deepseek-ai/dsh@0.4.0-rc.2`（上游 tag `dsh-v0.4.0-rc.2`）、`@deepseek-ai/cordis@4.3.0`、`@deepseek-ai/dsh-compaction-basic@0.4.0-rc.2`、`@deepseek-ai/dsh-auxiliary-model@0.4.0-rc.2` 及 `@earendil-works/pi-ai` 0.4 多模态图片管线接口核验结果（核验日期：2026-12-31）。
>
> 关联文档：[总体架构](../architecture/platform-architecture.md)、[企业配置声明与读取机制](../architecture/enterprise-config.md)、[设计索引](README.md)、[企业底座详细设计](plugins/forge-enterprise.md)、[企业 IAM 详细设计](plugins/forge-iam.md)、[桌面壳详细设计](services/desktop-shell.md)、[DSH 0.4.0-rc.2 升级实施方案](../plans/2026-12-27-dsh-0.4.0-rc.2-upgrade-implementation-plan.md)（`CORP-DSH-PLAN-052`）。

## 1. 结论

**小原 Work** 升级至 DSH `0.4.0-rc.2` 后，围绕企业内网模型网关兼容性、公网旁路封堵与终端本地状态升级安全，建立三项跨模块运行时治理机制：

1. **上下文管理与压缩预算双轨解耦（U2 / D2 & U8 / D3）**：在 `@heluo/forge-enterprise-bundle` 中仅覆写压缩摘要输出上限 `maxTokens: 12000`（防止上游 `65536` 默认值超出内网网关单次输出限制），其余参数对齐 DSH 0.4 `retainTail: false` 模型；在 `@heluo/forge-core-iam` 中解除 `0.3` 时代的 `maxSolvableMaxTokens` 反向钳制，使常规对话单轮最大输出 `maxTokens`（`8K`～`128K`）与压缩预留空间彻底解耦，并统一执行三段式窗口水位门禁、升级脏覆写自动清洗、分模型 `modelPolicies` 自动下限派生及 `2000px` / `768 KiB` 多模态图片体积治理。
2. **辅助模型公网封堵与两阶段企业接管（U9 / D5）**：停用上游 4 条用户级辅助模型设置插槽并清空公网 `candidates`，终端不向用户开放辅助模型配置；`auto-review` 安全审查固定绑定当前会话 `'primary'` 模型不降级；`session-title`、`timeline-report`、`translation` 三类轻量后台任务采用**两阶段路由**——阶段一（当前默认，`plugin.iam.auxiliaryModel` 未配置）动态跟随**用户选定的默认模型**，阶段二（后续企业统一指定 `plugin.iam.auxiliaryModel`）静默切流至企业网关目录内的流式轻量模型，对主对话选择器隐藏且严格按 4 类辅助 `purpose` 最小权限放行。
3. **产品托管入口导入前状态快照门禁与离线原子回滚（U0）**：在产品托管嵌入入口 `services/forge-desktop/src/embedded-cli.mjs` 动态导入 DSH 模块前拦截扫描 `storages/{workspace,schedule}.json`（`scripts/init-enterprise-plugin.mjs` 仅在 `--dsh` 指向该嵌入入口时间接经过同一门禁，并直接提供离线 `--restore-dsh-state` 恢复 CLI）；检出 `unit.version < 3` 时先完成空间核验、原子落盘与 SHA-256 校验快照（在 `workspace=v3 / schedule=v2` 惰性迁移混合态下自动保护并复用升级前纯 `v2` 快照），失败则以 `UPGRADE_STATE_FAILED` 闭合阻断，配套 `--restore-dsh-state` 三步无损离线回滚事务；恢复事务执行中失败时把已恢复文件与挪旁原文件回滚到恢复前活动状态，并以 `failed` 回执记录 `rolledBack` / `rollbackFailures`。

## 2. 目标与非目标

- **目标**：
  - 在不修改 DSH 宿主源码的前提下，保证内网网关长会话自动压缩稳定可解，释放用户单轮大输出（`64K` / `128K`）配置能力；
  - 彻底阻断 DSH 0.4 辅助模型向公网 DeepSeek 账号或 `DEEPSEEK_API_KEY` 回退探测，兼顾当前零运维上线与后续企业统一指定轻量模型的平滑演进；
  - 保证 `0.3.x → 0.4.x` 本地存储格式迁移具备字节级校验备份与零半写风险的离线回退通道。
- **非目标**：
  - 不向终端员工暴露辅助模型任务插槽配置界面；
  - 不在运行时由插件读取构建期 `HELUO_RELEASE_CONFIG` 原始密文（所有企业发行配置均经构建期物化至受控 profile 配置载体）；
  - 不为历史已升至 `v3` 的状态文件编写反向语义降级转换器（回退严格基于升级前保留的纯 `v2` 快照字节还原）。

## 3. 跨模块职责边界

| 模块 | 代码落点 | 在本设计中的核心职责 |
|---|---|---|
| `@heluo/forge-enterprise-bundle` | `cordis.patch.yml`、`src/compaction-defaults.mjs`、`src/cua-defaults.mjs` | 停用 `ui-settings-models` 与 4 条 `auxiliary-model-*` 插槽，清空 `auxiliary-model.candidates`；通过全局前置 `internal/config` 钩子注入 `compaction-basic` 的 `maxTokens: 12000` 默认值并自动派生 `modelPolicies[].minSummaryTokens`；CUA 默认值由全局非前置 `internal/config` 钩子在内置校验监听之后补入（前置会拿到已填充的 `enabled: true` 而无法默认关闭） |
| `@heluo/forge-core-iam` | `src/model-options.mjs`、`src/managed-models.mjs`、`src/auxiliary-model.mjs`、`src/index.mjs`、`client.js` | 维护 0.4 压缩预算镜像与 `computeCompactionBudget` 可解性门禁、升级期历史覆写清洗、多模态图片 `768 KiB` 预算配置，以及辅助模型两阶段偏好注册与 `request.purpose` 准入守卫 |
| `services/forge-desktop` | `src/dsh-upgrade-state.mjs`、`src/embedded-cli.mjs`、`enterprise-config.mjs` | 在加载嵌入式 DSH 前由 `embedded-cli.mjs` 统一执行 `ensureUpgradeState` 状态扫描、空间检查、原子快照、纯 `v2` 快照保护与 `UPGRADE_STATE_FAILED` 诊断页闭合；提供 `restoreSnapshot` 三步原子回滚内核；声明 `plugin.iam.maxContextWindow` 与 `plugin.iam.auxiliaryModel` 发行配置项 |
| 维护与契约工具 | `scripts/init-enterprise-plugin.mjs`、`scripts/env-contract.mjs` | 保持单文件自包含安装器契约，在停宿主 `--maintenance` 锁保护下暴露 `--restore-dsh-state <snapshot-dir> --profile heluo-desktop --maintenance --json` 离线恢复 CLI；派生并校验 `docs/contracts/release-config.schema.json` |

## 4. 上下文管理与压缩预算解耦设计（U2 / D2 & U8 / D3）

### 4.1 窗口空间切分与 `0.3 → 0.4` 双轨解耦

在 DSH `0.3.0-rc.2` 中，模型单轮回复 `maxTokens`（记为 $O$）与压缩预留空间 `headroomTokens`（`32,000`）在同一窗口预算中耦合扣减，前端与后端不得不通过 `maxSolvableMaxTokens` 反向限制用户的单轮输出档位。

升级至 DSH `0.4.0-rc.2` 后，`@deepseek-ai/dsh-compaction-basic` 默认采用 `retainTail: false`、`thresholdRatio: 0.9`、`headroomTokens: 32768`、`quoteRatio: 0.16`、`quoteTokens: 32768`。企业底座仅通过 `heluo-compaction-defaults` 将压缩摘要单次输出上限 `maxTokens` 从上游默认的 `65536` 收紧为 **`12000`**（不注入顶层 `minSummaryTokens`，由宿主自动对齐为 `min(16384, 12000) = 12000`），从而将“上下文累积与压缩轨道”与“单轮回复输出轨道”彻底解耦：

![DSH 0.3 单轨耦合挤压与 DSH 0.4 双轨解耦窗口空间切分对比](../assets/dsh-04-governance/01-compaction-dual-track-decoupling.svg)

如上图所示，以企业默认上限 `W = 256,000`（`256K`）为例：

- **轨道 A（上下文累积与自动压缩轨）**：
  - `0 → 223,232`（`thresholdTokens`）为常规对话、工具返回与缩放后多模态图片的累积区；
  - 一旦上下文跨过 `223,232` 触发线，右侧 `roomTokens = 32,768` 预留施工区启动自动摘要：先预留 `min(32768, roomTokens / 4) = 8,192` 系统缓冲，剩余 `24,576` 摘要空间经企业 `maxTokens: 12000` 封顶为 `12,000`（余下 `12,576` 作为安全余量），确保摘要请求在任何企业内网模型网关均不会因单次 `max_tokens` 超限而被拒收。
- **轨道 B（单轮回复输出轨）**：
  - 模型的单次回复 `maxTokens` 仅需为合法正整数（预设提供 `8K`、`16K`、`32K`、`64K`、`128K`），不再扣减轨道 A 的 `roomTokens`。

### 4.2 三段式水位公式与 `327,680` 比例拐点

`@heluo/forge-core-iam` 前后端（`model-options.mjs` 与独立打包的 `client.js`）共享同一套 `computeCompactionBudget(W, O, budget)` 纯函数：

```text
thresholdTokens  = floor(min(W * 0.9, W - 32768))
roomTokens       = W - thresholdTokens
summaryCapTokens = min(12000, floor(roomTokens - min(32768, roomTokens / 4)))
solvable         = (W > 32768) && (summaryCapTokens >= 12000)
```

由于 `min(0.9W, W - 32768)` 在 `W = 327,680` 处发生分段切换（`0.1W = 32,768`），整个容量轴划分为三个确定性区间：

![DSH 0.4 三段式上下文窗口水位曲线与 327680 比例拐点](../assets/dsh-04-governance/02-compaction-piecewise-thresholds.svg)

| 有效上下文窗口 `W` 区间 | 压缩触发阈值 `thresholdTokens` | 压缩预留空间 `roomTokens` | 摘要上限 `summaryCapTokens` | 门禁裁决与运行行为 |
|---|---|---|---|---|
| `W <= 32,768`（如 `32K`） | `<= 0` | `32,768` | `0` | **不可解**：低于 `MIN_CONTEXT_WINDOW = 32769`，保存配置报 `IAM_REQUEST_INVALID`，主对话调用报 `ENTERPRISE_MODEL_NOT_ALLOWED`（辅助模型 `purpose` 豁免） |
| `32,769 <= W <= 327,680`（覆盖 `64K` / `128K` / `256K`） | `W - 32,768` | **固定 `32,768`** | **`12,000`** | **全部可解**：`32768 - 8192 = 24576 >= 12000` 恒成立；`64K` 在 `31,232` 触发、`128K` 在 `95,232` 触发、`256K` 在 `223,232` 触发 |
| `W > 327,680`（需调大 `maxContextWindow`，如 `512K` / `1M`） | `floor(0.9 * W)`（`90%` 水位） | **`ceil(0.1 * W)`**（`10%` 比例放大） | **`12,000`** | **全部可解**：`512K` 预留 `51,200`（`460,800` 触发）、`1M` 预留 `100,000`（`900,000` 触发），摘要输出仍安全封顶 `12,000` |

### 4.3 升级脏配置清洗、多模态图片控流与分模型策略自动派生

四条上下文防护链路在客户端启动、参数保存与会话运行期协同闭环：

![历史配置升级清洗、多模态图片预算与分模型策略派生全链路](../assets/dsh-04-governance/03-context-governance-pipeline.svg)

1. **历史容量覆写升级清洗（`restoreModelOption` / `normalizeSelection`）**：
   - 从钥匙串持久化记录恢复旧版 `modelOptions` 时，低于 `MIN_CONTEXT_WINDOW`（`32,769`）或无法通过 `computeCompactionBudget` 可解性校验的旧 `contextWindow` 覆写被自动剥离，回退采用网关 `/models` 目录容量；
   - 高于 `plugin.iam.maxContextWindow`（默认 `256,000`）的历史覆写被自动钳位至 `maxContextWindow`（保留用户已设的 `maxTokens`）；
   - 回退后若模型目录基础窗口仍不满足可解性，则自动从已启用集合剔除（冷启动目录尚未返回时延迟目录级剔除，避免误清有效选择）。
2. **多模态长截图上下文控流（U8 / D3）**：
   - 跟进上游 `@earendil-works/pi-ai` 0.4 默认的 **`2000px` 长边像素缩放上限**（例如 `720×2800` 手机长截图自动等比缩至 `514×2000` JPEG）；
   - 叠加 IAM `PiAiAdapter` profile 预算：单请求图片 Base64 预算 `20 MiB` / `20` 槽位（折算单图原始字节上限 **`768 KiB`**，硬上限 `1 MiB`）、像素预算 `2048×2048`、单请求最多保留 `50` 张图片引用并按 `10` 张粒度（`imageOffloadCountQuantum: 10`）成批卸载历史图片，保障 KV-Cache 命中稳定性并防止网关请求体超限。
3. **分模型 `modelPolicies[]` 最小摘要下限自动派生（`compaction-defaults.mjs`）**：
   - 当运维在 `compaction-basic` 下配置 `modelPolicies[]` 且顶层与该条 policy 均未显式声明 `minSummaryTokens` 时，`internal/config` 钩子按以下规则自动补齐：
     ```text
     derivedMinSummaryTokens = min(min(16384, effectiveMaxTokens), floor(3 * effectiveHeadroom / 4))
     ```
   - 该规则绝不覆盖管理员显式填写的 `minSummaryTokens`；当 `effectiveHeadroom >= 21846` 且沿用 `maxTokens: 12000` 时可自动满足宿主校验，若需将 `headroomTokens` 压低至 `< 21846`，管理员须在对应 policy 内显式同时下调 `maxTokens` 与 `minSummaryTokens`。

## 5. 辅助模型企业接管与两阶段路由设计（U9 / D5）

### 5.1 公网旁路封堵与零用户配置边界

DSH `0.4.0-rc.2` 新增 `@deepseek-ai/dsh-auxiliary-model` 统一调度四类任务：`session-title`（新会话自动标题，默认 `'lowest'` 思考）、`timeline-report`（时间线阶段摘要，默认 `'inherit'` 思考）、`translation`（消息即时翻译，默认 `'lowest'` 思考）及 `auto-review`（Auto 模式工具执行前安全审查，默认 `'primary'` 模型与 `'inherit'` 思考）。上游默认在 `ui-settings-models` 下挂载四条用户设置插槽，并内置公网 DeepSeek 账号与 `DEEPSEEK_API_KEY`（`deepseek-flash`）作为共享 `candidates` 回退。

为防止内网环境发生公网旁路探测、员工误配导致功能不可用或产生 `dsh_session_log` 泄漏告警，**辅助模型能力不向终端用户开放配置**：

- `packages/forge-enterprise-bundle/cordis.patch.yml` 保持 `ui-settings-models` `disabled: true`；
- 显式停用 `auxiliary-model-session-title`、`auxiliary-model-timeline-report`、`auxiliary-model-translation`、`auxiliary-model-auto-review` 全部 4 条 `@deepseek-ai/dsh-auxiliary-model/slot` 插槽（带 `name` 守卫）；
- 将 `auxiliary-model` 的 `candidates` 覆写为空数组 `[]`。

### 5.2 两阶段企业路由架构与 `purpose` 最小权限准入

`@heluo/forge-core-iam`（`src/auxiliary-model.mjs`、`src/index.mjs`、`src/managed-models.mjs`）通过 `auxiliaryModel.registerPreference(task, read)` 接管全部四类任务的模型决策（若任一任务注册冲突则原子回滚已注册项）：

![辅助模型公网旁路封堵与两阶段企业路由架构](../assets/dsh-04-governance/04-auxiliary-model-two-stage-routing.svg)

1. **`auto-review` 安全锁定**：无论是否配置企业辅助模型，`auto-review` 始终返回 `{ model: 'primary' }`，强制使用当前会话正在执行操作的主模型完成风险审查，杜绝因切到轻量小模型导致安全审查能力降级。
2. **阶段一（当前默认态：`plugin.iam.auxiliaryModel` 留空或缺省）—— 动态跟随“用户选定的默认模型”**：
   - `session-title`、`timeline-report`、`translation` 每次调用时实时执行 `resolveUserSelectedDefaultModel()`：
     1. 优先读取宿主 `agentDefaultModel.currentSelection()`（须满足 `provider === config.defaultProvider` 且在 IAM 当前视图中处于已启用可调用状态，自动过滤冷启动未对齐的官方 provider 或已停用模型）；
     2. 若宿主服务尚未完成同步，回退至 IAM 已持久化的 `view.defaultModelId`（同样核验已启用可调用）；
     3. 仅在冷启动尚未就绪任何默认模型时，兜底返回 `'primary'`。
   - **工程收益**：
     - **跨标签页算力保护**：员工将日常默认模型设为通用快模型（如 V3），仅在单个标签页临时切换至重推理模型（如 R1）处理复杂任务时，后台自动起标题、时间线报告与翻译依然走默认快模型 V3，避免重推理 Token 消耗与高延迟；
     - **首轮对话前翻译即刻可用**：规避 DSH 翻译器在 `'primary'` 模式下读取 `session.requestHeader()?.config`（会话首条消息发送前为空）导致的不可用问题；
     - **热切换即时生效**：员工更改默认模型后，下一次后台辅助请求立即切换，无需重启应用；同时偏好返回值省略 `reasoningEffort`，保留宿主对标题与翻译的 `'lowest'` 低思考开销策略。
3. **阶段二（后续企业统一指定态：配置 `plugin.iam.auxiliaryModel`）—— 主列表隐藏与 `purpose` 级准入**：
   - 当运维在 `HELUO_RELEASE_CONFIG` 设置 `plugin.iam.auxiliaryModel: "<轻量模型ID>"` 时，三类轻量任务自动统一切流至 `{ provider: defaultProvider, model: auxiliaryModel }`。
   - **零主列表污染**：首次启动自动挑选默认模型（`pickDefaultModel`）时排除 `configuredAuxiliaryModelId`（除非 `defaultModel` 显式指向同一模型 ID），不自动写入用户 `modelOptions`；当员工未手动启用该模型时，`listModels` 不会将其暴露到主对话模型选择器中。
   - **按 `request.purpose` 严格准入与失败闭合**：`preparableModel` 与 `dispatchableModel` 仅当 `request.purpose` 属于 4 类辅助任务，且该模型存在于企业网关实时目录（`source === 'gateway'`，拒绝未在网关目录出现的纯手动条目）并支持流式（`streaming !== false`）时才允许免用户启用直调，并豁免主对话 `32,769` 压缩窗口门槛以支持小窗口轻量模型；请求全程照常执行 IAM 登录态核验、网关个人凭证归属校验、AT 续期与企业审计头（`X-IAM-Token`、`X-Consumer-Type` 等）注入。任何普通对话（非辅助 `purpose`）尝试直调未启用的辅助模型，或配置的 `auxiliaryModel` 缺失 / 非流式时，一律以 `ENTERPRISE_MODEL_NOT_ALLOWED` 失败闭合，绝不回退公网。

## 6. 桌面壳状态升级前置快照门禁与离线恢复设计（U0）

### 6.1 导入 DSH 前状态门禁与惰性迁移纯 `v2` 快照保护

DSH `0.4.0-rc.2` 将 `$DSH_HOME/storages/workspace.json` 与 `schedule.json` 的存储 schema 升级至 `unit.version = 3`：其中 `workspace.json` 在宿主启动阶段立即迁移写盘至 `v3`，而 `schedule.json` 声明 `compatibleVersions: [1, 2]`，在未发生定时计划变更前保持 `v2` 不写盘。

为防止无备份就地改写，并防止第二次启动时混合态覆盖原始 `v2` 快照，产品托管嵌入入口 `services/forge-desktop/src/embedded-cli.mjs` 在**动态 `import()` DSH 之前**统一调用 `services/forge-desktop/src/dsh-upgrade-state.mjs` 的 `ensureUpgradeState`（桌面壳与随包 CLI 均走该入口；`scripts/init-enterprise-plugin.mjs` 本身不直接动态导入 DSH，仅在 `--dsh` 调用随包嵌入 CLI 时自动命中该门禁）。门禁对任何存在的嵌入式入口默认执行，不因调用方注入 `load` 而跳过；目标 DSH 版本依次取显式 `targetDshVersion`、入口相邻 `package.json` 的 `version`、`services/forge-desktop/runtime-lock.json` 的 `dsh.version`。门禁失败向 stderr 输出 `UPGRADE_STATE_FAILED <subcode>: <detail>`，仅 `UPGRADE_STATE_*` 子码原样保留，文件系统等原始错误码统一归并为 `UPGRADE_STATE_FAILED`。安装器 `verifyFoundationHost` 保留该标记为 `UPGRADE_STATE_FAILED` 并携带受控 `reason`，桌面首启把它映射为顶层 `UPGRADE_STATE_FAILED`（不再包成 `FIRST_RUN_FAILED`），状态页在 `retry-setup` 下继续说明数据尚未迁移并可重试。

![U0 导入 DSH 前状态版本门禁与惰性迁移纯 v2 快照保护流程](../assets/dsh-04-governance/05-u0-pre-import-snapshot-gate.svg)

1. **只读扫描与符号链接防护（`inspectUpgradeState`）**：通过 `lstatSync` 拒绝任何软链接形态的 `$DSH_HOME/storages` 或状态文件，解析 UTF-8 JSON 顶层 `unit.name` 与 `unit.version` 并计算规范化 `sourceDigest`。若存在的文件均满足 `version >= 3`（或全新安装尚无状态文件），直接 `status: 'no-op'` 零开销放行。
2. **惰性迁移混合态纯 `v2` 快照保护（`tryReuseCurrentSnapshot`）**：当检测到任一文件 `version < 3` 时，先检查 `$DSH_HOME/enterprise-archives/dsh-state/current.json` 指向的快照：
   - 若 `sourceDigest` 完全一致且快照字节级校验通过，直接 `status: 'reused'` 复用；
   - 若当前磁盘已有任一单元 `version >= 3`（典型即首次升 `0.4` 后的 `workspace=v3 / schedule=v2` 混合态），且 `current.json` 指向的已校验快照为**纯升级前快照**（所有记录单元均为 `null` 或 `< 3`），则直接保护并复用该纯 `v2` 快照，绝不新建混合 `v3/v2` 快照覆盖 `current.json` 或在滚动清理中误删纯 `v2` 备份。
3. **空间核验、原子落盘与失败闭合**：首次检出旧版状态时，先通过 `statfsSync` 校验可用磁盘空间不低于 `2 * presentBytes + 1 MiB`；在 `.tmp-snap-*` 临时目录以 `0o700` / `0o600` 权限写入原始状态字节与 `manifest.json`（schema `heluo-dsh-state-backup/1`）并逐文件 `fsync`，调用 `verifySnapshot` 二次读回核对字节数与 SHA-256 后，原子 `rename` 发布快照目录与 `current.json`（schema `heluo-dsh-state-current/1`），最后滚动保留最近 `3` 份已校验有效快照。任何环节异常立即清理临时目录并抛出 `UPGRADE_STATE_UNREADABLE` / `UPGRADE_STATE_INVALID_SNAPSHOT` / `UPGRADE_STATE_SNAPSHOT_WRITE_FAILED` 等具名子码（未知文件系统异常统一归入 `UPGRADE_STATE_SNAPSHOT_WRITE_FAILED` 或 `UPGRADE_STATE_UNREADABLE`），外层以 `UPGRADE_STATE_FAILED` 阻止启动 DSH。

### 6.2 `--restore-dsh-state` 三步无损离线回滚事务

当升级异常中断或终端需紧急回退至 `0.3.x` 客户端时，须先完全退出桌面应用与 DSH Host 进程，再在 `--maintenance` 维护锁（`.heluo-desktop.heluo-foundation-lock`，串行化离线维护与安装器事务）保护下执行三步原子置换（桌面壳内核 `restoreSnapshot` 与单文件自包含安装器 `executeDshStateRestore` 保持等价语义与目录级 `fsync`）：

![U0 --restore-dsh-state 三步无损离线回滚事务](../assets/dsh-04-governance/06-u0-atomic-restore-transaction.svg)

1. **只读核验与同目录预暂存复核**：先对传入快照目录执行完整 `verifySnapshot`（核对 `manifest.json` schema、`target.dshVersion`、路径边界、各单元字节长度与 SHA-256）；随后在目标 `$DSH_HOME/storages/` 同目录下将快照中 `present: true` 的文件写入 `.tmp-restore-<unit>-<uuid>.json` 并 `fsync`，再次读回核对长度与 SHA-256。此阶段若失败直接删除 `.tmp-restore-*`，现存生产状态文件完全未动。
2. **现存文件挪旁留底与事务回执**：创建 `enterprise-archives/dsh-state/restore-before-<UTC>/storages/`（`0o700`），先原子落盘 `status: 'in-progress'` 的 `restore-receipt.json`（schema `heluo-dsh-state-restore/1`），再将现存生产 `workspace.json` / `schedule.json` 整体 `rename` 移入 `restore-before-<UTC>/storages/`（对于快照中 `present: false` 的单元，挪旁后生产目录即自然恢复为升级前不存在该文件的状态）。
3. **同文件系统原子切换与完成封存**：将已预写校验通过的 `.tmp-restore-*` 同目录原子 `rename` 为正式 `workspace.json` / `schedule.json` 并刷新目录 `fsync`，最后将 `restore-receipt.json` 原子更新为 `status: 'dsh-state-restored'`。
4. **失败回滚与失败回执**：挪旁开始后任一步失败，先清理 `.tmp-restore-*`，再逆序把 `movedAside` 中的原文件从旁路目录 `rename` 回活动目录；若该活动路径已被本次已恢复的快照文件占用，先把该已恢复文件移到旁路目录的 `.rollback-replaced-*` 再从旁路移回原文件，成功回滚后删除替代文件；恢复前原本不存在的已恢复快照文件则从活动目录删除；即使恢复前没有任何活动文件（`movedAside` 为空）也执行同样的清理。回执更新为 `status: 'failed'` 并记录 `movedAside`、`restored`、`rolledBack`、`rollbackFailures` 与 `error`；抛出的错误在 `details` / `backup` 附旁路目录与 `rollback: 'completed' | 'incomplete'`，回滚不完整时列出 `rollbackFailures` 提示人工核查。文件系统探测、目录创建、读取与预检异常全部包装为具名错误码（模块 `UPGRADE_STATE_UNREADABLE` / `UPGRADE_STATE_INVALID_SNAPSHOT` / `UPGRADE_STATE_SNAPSHOT_WRITE_FAILED` / `UPGRADE_STATE_RESTORE_FAILED`，安装器 `DSH_STATE_SNAPSHOT_INVALID` / `DSH_STATE_RESTORE_FAILED`），不泄漏原始 `EACCES` 等异常。

维护锁建在 `<DSH_HOME>/profiles/<profile>/.heluo-desktop.heluo-foundation-lock`；对尚不存在的 profile 执行恢复时会先创建该 profile 目录与锁目录（锁释放后仅保留空的 profile 目录），以便与安装器使用同一把锁串行化。

## 7. 配置项与运维／用户使用场景（必要时用途）

| 场景与目标角色 | 配置载体与键名 | 默认值 | 生效机制与操作注意事项 |
|---|---|---|---|
| **企业开放 `512K` / `1M` 超长上下文模型**（平台运维） | `HELUO_RELEASE_CONFIG` → `plugin.iam.maxContextWindow` | `256000`（`256K`） | 构建期物化至企业 IAM 配置，前后端同步放宽上下文窗口预设与校验上限；`W > 327,680` 时自动切为 `90%` 水位触发压缩 |
| **员工单次生成超长代码或长篇报告**（终端员工） | 设置 → 企业账号 → 模型参数 → `maxTokens` | 目录声明值或 `min(32000, W - 1)` | 与压缩预算完全解耦，可在 `8K`～`128K` 间自由调整，不再受 `headroomTokens` 钳制 |
| **网关 `/models` 未声明准确窗口需手动修正**（终端员工） | 设置 → 企业账号 → 模型参数 → `contextWindow` | 目录声明值或 `min(256000, maxContextWindow)` | 可在 `[32769, maxContextWindow]` 可解区间内覆写（支持 `64K`、`128K`、`256K` 等格式） |
| **运维针对特殊模型微调压缩水位**（平台运维） | `compaction-basic` → `modelPolicies[]` | 未配置（沿用全局 `headroomTokens: 32768`、`maxTokens: 12000`） | `headroomTokens >= 21846` 时钩子自动派生合法的 `minSummaryTokens`；若需压至 `< 21846`，须在同条 policy 内显式同时下调 `maxTokens` 与 `minSummaryTokens` |
| **企业统一指定后台轻量辅助模型**（平台运维） | `HELUO_RELEASE_CONFIG` → `plugin.iam.auxiliaryModel` | `""`（阶段一：跟随用户所选默认模型） | 阶段二填入企业网关 `/models` 目录内支持流式的轻量模型 ID 后，`session-title`、`timeline-report`、`translation` 全员静默切流，`auto-review` 仍保持 `'primary'` |
| **客户端回退 `0.3.x` 时离线还原本地状态**（运维／技术支持） | `node scripts/init-enterprise-plugin.mjs --restore-dsh-state <snapshot-dir> --profile heluo-desktop --maintenance --json` | 自动读取快照目录 `manifest.json` | 须先退出桌面端进程再执行；恢复前现存 `v3` 文件自动归档在 `enterprise-archives/dsh-state/restore-before-<UTC>/` |

## 8. 失败模式与闭合契约

| 故障场景 | 触发模块 | 确定性闭合行为 | 用户／运维可见诊断 |
|---|---|---|---|
| 用户保存或网关返回主对话模型有效窗口 `W <= 32,768` | `@heluo/forge-core-iam` | 保存请求拒绝（`IAM_REQUEST_INVALID`）；主对话调用在本地流守卫拒绝（`ENTERPRISE_MODEL_NOT_ALLOWED`） | 提示上下文窗口不能小于 `32769`（需大于压缩预留空间 `32768`） |
| 配置的 `plugin.iam.auxiliaryModel` 不在网关目录或 `streaming: false` | `@heluo/forge-core-iam` | 辅助请求在本地守卫直接以 `ENTERPRISE_MODEL_NOT_ALLOWED` 失败闭合；因 `candidates: []` 绝不回退探测公网 | 后台标题／翻译／时间线摘要失败并在宿主日志记录模型失败诊断码，不影响主对话收发 |
| 普通对话（非辅助 `purpose`）尝试调用未启用的 `auxiliaryModel` | `@heluo/forge-core-iam` | `dispatchableModel` 判定未启用且非辅助用途，返回 `ENTERPRISE_MODEL_NOT_ALLOWED` | 提示“该模型在本机未启用，请在设置中启用” |
| 升级启动前状态文件损坏、软链接异常或磁盘可用空间不足 `2x + 1 MiB` | `services/forge-desktop` | DSH 模块不被导入，不触碰原状态文件，抛出 `UPGRADE_STATE_UNREADABLE` / `UPGRADE_STATE_INVALID_SNAPSHOT` / `UPGRADE_STATE_SNAPSHOT_NO_SPACE` / `UPGRADE_STATE_SNAPSHOT_WRITE_FAILED` 等具名子码并汇总为壳层 `UPGRADE_STATE_FAILED`；非 `UPGRADE_STATE_*` 的原始错误码统一归并为 `UPGRADE_STATE_FAILED` | 桌面壳展示 `status.html` 升级状态保护阻断诊断页，附失败原因码 |
| 首启安装器内核验内嵌宿主命中升级门禁失败 | `scripts/init-enterprise-plugin.mjs` / `services/forge-desktop` | `verifyFoundationHost` 识别 stderr 的 `UPGRADE_STATE_FAILED <subcode>:` 并抛 `UPGRADE_STATE_FAILED`（`reason` 仅接受受控 `UPGRADE_STATE_*` 子码），桌面首启保持顶层 `UPGRADE_STATE_FAILED` 不降级为 `HOST_VERSION_UNVERIFIED` 或 `FIRST_RUN_FAILED` | 状态页在 `retry-setup` 动作下显示“数据尚未迁移”与磁盘/权限修复提示，重试会重跑首启 |
| 离线恢复状态快照时清单/哈希校验失败、路径越界、符号链接、absent 不一致、文件不可读或 `target.dshVersion` 不一致 | `services/forge-desktop` / `scripts/init-enterprise-plugin.mjs` | 在步骤 1 预检阶段直接拒绝，现存 `storages/` 零改动：壳层 `verifySnapshot` 抛出 `UPGRADE_STATE_INVALID_SNAPSHOT`；维护 CLI `--restore-dsh-state` 区分返回 `DSH_STATE_SNAPSHOT_INVALID`（清单/摘要/权限/探测错误）或 `DSH_STATE_VERSION_MISMATCH`（目标 DSH 版本不一致）并以非零退出码退出 | JSON 输出包含对应 `error.code`、具体校验失败项与修复提示 |
| 恢复事务在挪旁或逐个切换文件时失败 | `services/forge-desktop` / `scripts/init-enterprise-plugin.mjs` | 清理临时文件并把已恢复文件与挪旁原文件回滚到恢复前活动状态；回执写为 `failed` 并记录 `rolledBack` / `rollbackFailures`，错误附旁路目录与回滚是否完整 | 完整回滚提示检查目录权限后重试；回滚不完整时提示按 `restore-receipt.json` 与旁路目录人工核查 |
| 升级状态检查/恢复过程中的文件系统读取、列举或权限异常 | `services/forge-desktop` / `scripts/init-enterprise-plugin.mjs` | `lstat` / `stat` / 读取 / 目录创建异常统一包装为具名的 `UPGRADE_STATE_*` 或 `DSH_STATE_*` 错误码，仅在 message 中保留外层 errno 码，不向调用方泄漏原始 `EACCES` 异常类型 | JSON 或诊断页显示具名错误码与 errno 提示，便于区分权限/磁盘问题与快照内容损坏 |

## 9. 可观测性与诊断产物

| 产物／事件 | 位置或通道 | 记录内容与脱敏边界 | 保留策略 |
|---|---|---|---|
| 状态升级快照清单 | `$DSH_HOME/enterprise-archives/dsh-state/snap-<UTC>-<digest12>/manifest.json` | schema、创建时间、应用版本、源 `stateVersions`、目标 `dshVersion`、各单元字节数与 SHA-256（不含凭据） | 最多滚动保留最近 `3` 份已校验快照 |
| 当前有效快照指针 | `$DSH_HOME/enterprise-archives/dsh-state/current.json` | 当前生效快照目录路径、`targetDshVersion` 与 `sourceDigest` | 随快照原子覆盖更新 |
| 离线回滚事务回执 | `$DSH_HOME/enterprise-archives/dsh-state/restore-before-<UTC>/restore-receipt.json` | `in-progress` / `dsh-state-restored` / `failed` 状态、源快照路径、`movedAside` 与 `restored` 列表；失败时另有 `rolledBack`、`rollbackFailures` 与 `error` | 随挪旁归档保留供审计与二次排查；当前未设置自动清理上限 |
| IAM 模型视图与失败诊断 | `/api/forge-iam` 视图帧 `compactionBudget`、宿主日志 `forge-iam: model call failure` | 仅输出固定错误码映射与 `DEFAULT_COMPACTION_BUDGET` 参数，绝不打印访问令牌、个人网关凭证或对话正文 | 内存视图实时计算；宿主日志按宿主标准轮转 |

## 10. 验证矩阵与准出准则

| 层级 | 覆盖范围 | 可复跑验证命令 | 准出判定准则 |
|---|---|---|---|
| 单元测试（上下文与辅助模型） | `computeCompactionBudget` 三段式边界、`maxContextWindow >= 32769` 校验、历史覆写恢复清洗、`maxTokens` 解耦、辅助模型两阶段偏好读取（含 `llm` 未挂载前防误信）与 `purpose` 准入、`compaction-defaults` `modelPolicies` 派生 | `node --test packages/forge-core-iam/test/config.test.mjs packages/forge-core-iam/test/auxiliary-model.test.mjs packages/forge-core-iam/test/managed-models.test.mjs packages/forge-core-iam/test/client-managed-models.test.mjs packages/forge-enterprise-bundle/test/*.test.mjs` | 全部断言零失败、零跳过 |
| 单元测试（U0 状态升级与回滚） | `inspectUpgradeState`、软链接与坏 JSON 拒绝、不可读路径归类、磁盘不足闭合、混合 `v3/v2` 纯 `v2` 快照保护、`restoreSnapshot` / `--restore-dsh-state` 三步置换、快照安全边界（摘要篡改/路径越界/符号链接/absent 不一致/不可读）与挪旁后/恢复中故障注入回滚 | `node --test services/forge-desktop/test/*.test.mjs tests/init-enterprise-plugin.test.mjs` | 全部断言零失败，故障注入不遗留半写文件、把活动文件恢复到恢复前字节并保留含 `rolledBack` / `rollbackFailures` 的旁路回执 |
| 单元测试（首启门禁标记与 CUA 默认值） | 安装器保留 `UPGRADE_STATE_FAILED` 标记、桌面首启顶层错误与状态页文案、真实 Cordis 4.3 校验管线下的 CUA 默认关闭与原生 provider 系统输入阻止、devops 注入声明同时含 `remote` | `node --test packages/forge-enterprise-bundle/test/{compaction-defaults,cua-defaults,bundle-patch}.test.mjs packages/forge-plugin-devops-workbench/test/client-structure.test.mjs services/forge-desktop/test/{first-run,status-page,embedded-cli}.test.mjs` | 全部断言零失败；真实宿主探针与打包实机演练另行记录，不以单元测试替代 |
| 真实宿主探针（锁定 `0.4.0-rc.2`） | 真实 `@deepseek-ai/dsh@0.4.0-rc.2` 宿主下双阶段辅助模型调用、公网候选 `0` 次调用、`dsh_session_log` `0` 泄漏、`720×2800 → 514×2000` 长截图缩放与 `<= 768 KiB` 预算、流中断 `agent/request-finish` 重试 | `node scripts/probe/run-iam-managed-models-probe.mjs && node scripts/probe/run-iam-stream-interruption-probe.mjs` | 锁定目标宿主下探针退出码为 `0`，公网旁路与会话日志泄漏计数均为 `0` |
| 双版本升级与离线回滚演练 | 真实 `0.3.0-rc.2 → 0.4.0-rc.2` 启动快照生成、二次重启 `schedule.json` 惰性 `v2` 纯快照保留、`--restore-dsh-state` 字节级 SHA-256 还原与 `0.3.x` 重装打开验证 | `node scripts/init-enterprise-plugin.mjs --restore-dsh-state <snapshot-dir> --profile heluo-desktop --maintenance --json` | 还原后状态文件字节与升级前 `v2` 快照 SHA-256 完全一致，`restore-receipt.json` 状态为 `dsh-state-restored` |
| 跨平台安装包与企业生产网关 | macOS / Windows 真实打包产物启动、原生加载器与 CUA 载荷核验，以及企业内网 AI 网关选定阶段二轻量 `auxiliaryModel` 实机联调 | 跨平台发行构建流水线与企业内网预发环境联调 | 正式发布前双平台制品启动与网关实测通过，并保留上一 `0.3.x` 发行安装包供回滚获取 |

## 11. 未决事项

| 问题 | 需要谁回答 | 截止门禁 | 影响 |
|---|---|---|---|
| 阶段二企业统一指定的轻量辅助模型 ID（`plugin.iam.auxiliaryModel`）选型、网关流式稳定性与配额计费口径 | AI 网关团队 + 平台组 | 阶段二切流发布前（不影响阶段一跟随用户默认模型上线） | 决定何时在 `HELUO_RELEASE_CONFIG` 从空值切换为固定企业轻量模型 ID |
| 企业网关后续若对特定研发人群开放 `512K` / `1M` 长上下文模型，`plugin.iam.maxContextWindow` 的分环境取值 | AI 网关团队 + 平台组 | 对应超长上下文模型上架前 | 仅影响 `HELUO_RELEASE_CONFIG` 参数配置，客户端三段式水位逻辑已就绪 |
