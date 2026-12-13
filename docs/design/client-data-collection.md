# 客户端数据采集与 Harness 可观测性技术设计

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-035 |
| 文档名称 | 客户端数据采集与 Harness 可观测性技术设计 |
| 版本 | V0.1.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | Heluo Forge 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-13 |
| 门禁 | 零 PII/业务正文/邮件内容外泄；不阻塞 PR `#942` Wave 3 合入；三网四端离线单测、`packaging-gates` 与 `Sensitive-Scan: v2` 全绿 |

> 编制依据：2026-12-13 核对的 `HeLuoForge` 仓库架构、Coremail 融合总 PR `#942`（[issue #928](https://github.com/hrygo/heluo-forge/issues/928)）、`packages/iam-core/src/header-contract.mjs`、`packages/forge-enterprise-bundle/src/base.mjs`、`packages/forge-plugin-skills-manager/`、`packages/forge-plugin-market/` 与 `services/forge-desktop/src/` 现有实现；按 [issue #949](https://github.com/hrygo/heluo-forge/issues/949) 统筹跟踪。
>
> 关联文档：[客户端标识设计](client-identification.md)（`CORP-DSH-DESIGN-015`）、[Coremail 一壳两用与双形态端到端闭环架构总方案](coremail-dual-mode-architecture.md)（`CORP-DSH-DESIGN-032`）、[AI 网关请求头契约](../contracts/gateway-request-headers.md)、[安装期网络区域判定与消费机制](../architecture/network-zone.md)（`CORP-DSH-ARCH-008`）、[企业配置单一声明实施方案](../plans/2026-12-10-enterprise-config-single-source.md)（`CORP-DSH-PLAN-043`）；Coremail 随包激活与登录融合设计（`CORP-DSH-DESIGN-033` / `034`）随 PR `#942` 一并跟踪。

## 1. 结论与设计边界

本设计确立小原 Work（HeLuoForge）与 Coremail 公网独立桌面端的统一客户端数据采集技术架构，采用 **「网关既有头聚合 + 桌面壳零依赖公共采集内核 + DSH Harness 只读采集器」** 三层解耦方案：

1. **Server-First 复用**：AI 调用量、模型使用分布、会话数与版本占比等约 70% 的基础指标直接由企业 AI 网关消费 `packages/iam-core/src/header-contract.mjs` 既有请求头（`x-heluo-client`、`x-deepseek-harness-session-id`、`x-deepseek-harness-compact`、`x-deepseek-harness-user-id`）聚合，客户端不重复上报。
2. **双形态统一壳内核**：桌面壳公共采集引擎下沉至 `services/forge-desktop/src/telemetry/`，**零 DSH、零 Cordis、零 `@heluo/iam-core` 依赖**，同时服务 `main.mjs`（小原 Work `dev` / `office` 融合端）与 `coremail-main.mjs`（Coremail `public` 公网独立端），按三网配置切换传输通道。
3. **Harness 生态专项可观测**：仅在存在 DSH 宿主的 `dev` / `office` 环境挂载只读 Harness 采集器，系统覆盖**已安装插件清单、已安装 Skills 清单（含来源/范围/Token 分桶）、模型与工具链/MCP 就绪态**以及**实际触发率与策略护栏效能**。
4. **隐私与稳定性硬约束**：全链路采用**强白名单 Schema + 本地 `node:sqlite` 环形缓冲 + 变更哈希去重 + Fail-Local 静默降级**，严禁采集任何业务正文、邮件内容、PII、文件路径或凭据，且绝不阻塞首启、对话、邮件或退出。

### 1.1 项目硬约束与 Coremail PR `#942` 特殊性

| 约束维度 | 仓库已核实事实 | 架构应对 |
| --- | --- | --- |
| **Desktop-Only 与 N7 红线** | 已收敛为仅带壳 Electron 四端交付（`macos-arm64` / `windows-x64` / `linux-x64` / `linux-arm64`），严禁修改官方 DSH 核心 | 采集主引擎置于桌面壳公共层；Harness 采集器只读消费 profile 元数据与 `forgeEnterpriseBase` 装配门 |
| **PR `#942` 三网分态（`cf5c3e9`）** | `dev` 跳过邮件模块；`office` 为小原 Work + `dsh-mail` 同源反代 iframe 融合态；`public` 为 `coremail-main.mjs` 独立端（**零 DSH、零 Cordis、零 `@heluo/iam-core`**，纯 Coremail 登录） | 采集内核零 DSH/零 IAM 强依赖；Harness 采集器与 `public` 包物理隔离；`packaging-gates.mjs` 禁止内网采集 URL 流入 `public` 包 |
| **同机共存与 `ControlServer`** | `office` 融合端与 `public` 独立端可同机共存，通过 `coexistence-lock.mjs` 与 `/control/attach-info` 共享后端与 `AuthBroker` | 基于共存锁区分 `runtimeOwnership`（`owner` vs. `attached`），仅主控方上报 Coremail 后端健康与同步指标，杜绝双计数 |
| **脱敏与隔离红线** | `#877` 禁止员工 PII 进入日志/诊断快照/模型请求；`CORP-DSH-DESIGN-033` 禁止暴露 Coremail 口令、`sid`、`auth` Cookie 与邮件正文；邮件正文位于 `<iframe sandbox>` | 强白名单枚举与数值型字段；官方/目录包名与 Skill 名保留，私有项单向哈希；禁止正文沙箱帧通信 |
| **分支与交付边界** | PR `#942`（`codex/coremail-platform-handoff`）处于 Wave 3 收口期 | 采集代码不塞入 `#942`，在 `#942` 合入 `main` 后独立分波次落地 |

### 1.2 非目标

- 不采集鼠标轨迹、点击热力图、页面逐秒停留或用户操作录屏。
- 不采集对话 Prompt/回复、代码片段、CLI 传参、邮件主题/正文/收发件人、明文工号/姓名/邮箱、本机绝对路径及原始异常堆栈全文。
- 不在客户端引入重型第三方遥测 SDK 或原生 C++ 扩展（完全复用 Node 24 LTS 内置 `node:sqlite`）。

## 2. 方案比选与工程权衡

| 候选方案 | 结论 | 工程与 ROI 依据 |
| --- | --- | --- |
| A. 引入第三方全量遥测 SDK（如全量 OTel Trace / 商业前端埋点） | 淘汰 | 包体膨胀、内/公网合规审计成本高、难防自由文本外泄，且无法兼容 `public` 零 DSH / 零 IAM 独立端 |
| B. 仅在 DSH 插件层采集 | 淘汰 | 无法覆盖首启安装失败（`first-run.mjs`）、渲染进程崩溃（`#789`）、升级漏斗（`#793`）以及全部 `public` 独立 Coremail 终端 |
| **C. 网关零改造聚合 + 桌面壳零依赖公共采集内核 + DSH Harness 只读采集器（选定）** | **最佳方案** | **1）网关复用零成本覆盖约 70% AI 基础指标；2）桌面壳统一内核同时覆盖融合端与公网独立端；3）Harness 采集器精准补齐插件/Skills/工具盘点与使用率闭环，ROI 最高** |

## 3. 总体架构与模块职责

```mermaid
flowchart TB
  subgraph ShellSources["Layer 1：桌面壳事件源（零 DSH / 零 IAM 强依赖）"]
    M1["小原 Work 主壳 main.mjs<br/>首启 / 崩溃 / 更新 / IAM / 网络区"]
    M2["Coremail 独立壳 coremail-main.mjs<br/>零 DSH / 零 IAM / 独立启停与登录"]
  end

  subgraph HarnessSources["Layer 2：Harness 采集器（仅 dev/office 挂载）"]
    H1["资产盘点器（日快照 + 变更哈希去重）<br/>已装插件 / 已装 Skills / 模型 / 工具与 MCP"]
    H2["执行与效能聚合器（内存计数定时刷盘）<br/>Skill 触发 / 工具调用 / 压缩频率 / 策略拦截"]
    H3["Coremail 嵌入桥（heluo-dsh-mail/v1）<br/>面板打开 / 交给 Agent / 附件下载整数计数"]
  end

  subgraph Core["公共采集内核（services/forge-desktop/src/telemetry/）"]
    G["三级开关门禁<br/>enterprise-config > DSH_TELEMETRY_DISABLED > 用户开关"]
    V["Schema 白名单校验 + 私有名称哈希器<br/>官方/目录名明文保留，私有项单向哈希"]
    Q["本地环形队列 telemetry.sqlite<br/>node:sqlite WAL / 上限 5MB / TTL 14d"]
  end

  subgraph Transport["三网分态传输层（TransportAdapter）"]
    T1["dev / office 内网态<br/>HTTPS 批量 gzip 上报企业采集端点"]
    T2["public 公网独立态<br/>有签发公网端点则匿名上报；无则纯本地缓冲"]
    T3["离线与排障兜底（#794）<br/>一键导出脱敏诊断包"]
  end

  M1 --> G
  M2 --> G
  H1 -->|受控本地 IPC/Loopback| G
  H2 -->|受控本地 IPC/Loopback| G
  H3 -->|受控本地 IPC/Loopback| G
  G --> V --> Q
  Q --> T1
  Q --> T2
  Q --> T3
```

### 3.1 模块职责切分

| 模块位置 | 职责 | 依赖边界 |
| --- | --- | --- |
| `services/forge-desktop/src/telemetry/engine.mjs` | 三级开关判定、事件白名单校验、私有标识哈希、内存聚合与批量刷盘 | 仅依赖 Node 24 内置模块（`node:sqlite`、`node:crypto`、`node:zlib`），零 DSH / 零 IAM 依赖 |
| `services/forge-desktop/src/telemetry/store.mjs` | `telemetry.sqlite` 建表、WAL 并发控制、容量/TTL 环形淘汰与批量出队 | 独立存储于 `userData/telemetry/telemetry.sqlite`（权限 `0600`），与 `credentials.sqlite` / `#877` 画像库 / `~/.coremail-local` 物理隔离 |
| `services/forge-desktop/src/telemetry/transport.mjs` | 三网分态批量 gzip 上报、3s 硬超时、指数退避与离线降级 | 消费 `enterprise-config.mjs` 或 `public-profile.json` 受控声明，禁止硬编码内网域名 |
| `packages/forge-enterprise-bundle/src/telemetry-harness.mjs` | 仅在 `dev` / `office` 挂载：只读盘点插件与 Skills、暴露 `forgeEnterpriseBase.reportMetric` 只读钩子 | 依赖 `forgeEnterpriseBase` 装配门，经本机受控通道交付桌面壳引擎；`public` 独立包不包含此模块 |

## 4. 数据契约、存储与配置设计

### 4.1 统一事件包络（Event Envelope）

所有上报与本地落盘事件遵循同一结构，任何不在白名单内的字段在校验层静默丢弃：

```json
{
  "schema": "heluo-telemetry/1",
  "eventId": "01945c8a-...",
  "eventName": "harness.inventory.skills",
  "occurredAt": "2026-12-13T08:00:00.000Z",
  "appMode": "forge",
  "appVersion": "0.1.42",
  "platform": "macos-arm64",
  "networkZone": "office",
  "installId": "uuid-v4-local",
  "accountAnonId": "hmac-sha256-hex-16",
  "payload": {}
}
```

- **身份匿名化**：`installId` 为本机随机 UUID v4（卸载即清除）；`accountAnonId` 仅在企业配置提供月度轮换盐值时生成 `HMAC-SHA256(monthlyTenantSalt, canonicalAccountHash)` 前 16 位十六进制，既支持月活（MAU）与部门聚合去重，又阻断跨月长期追踪。
- **字符串硬约束**：所有字符串字段长度上限 64 字节且匹配 `^[A-Za-z0-9@/_.:-]+$`；不合规则整字段丢弃（Fail-Local）。

### 4.2 本地环形缓冲存储（`telemetry.sqlite`）

```sql
CREATE TABLE IF NOT EXISTS telemetry_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  event_name TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS telemetry_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

- **容量与淘汰**：`PRAGMA journal_mode = WAL;`、`PRAGMA busy_timeout = 1000;`；队列硬上限 **5,000 条**或 **5 MiB**、最大留存 **14 天**，超限时按 `id ASC` 淘汰最旧记录并递增 `telemetry_meta.dropped_count`。
- **快照去重**：`telemetry_meta` 记录各资产盘点事件最近一次 `inventory_hash` 与 `last_sent_day`，仅在**跨自然日首启**或**哈希变化**时入队新快照。
- **刷盘节奏**：应用启动后延迟 30s 首次尝试，之后每 15 分钟或累计满 50 条事件触发一次 gzip 批量上报；单次请求超时 3s，失败指数退避（1m → 5m → 15m → 60m），退出应用时不阻塞等待网络返回。

### 4.3 三级控制开关与企业配置契约

开关按以下优先级生效（高优先级关闭时一票否决）：

1. **企业配置策略（`enterprise-config.mjs` 单一声明，对齐 `CORP-DSH-PLAN-043`）**：
   - `telemetry.enabled`（boolean，默认按构建渠道受控开启/关闭）
   - `telemetry.endpoint`（https origin + path，仅允许受控环境注入）
   - `telemetry.sampleRate`（`0`..`1` 浮点数，默认 `1.0`）
   - `telemetry.saltEpoch` / `telemetry.anonSalt`（可选，用于月度轮换匿名去重）
2. **环境变量门禁**：`DSH_TELEMETRY_DISABLED=1`（仓库测试脚本已约定该环境变量，确保离线单测与 CI 零落盘、零外联）。
3. **用户隐私开关**：桌面设置页提供透明开关与“查看最近本地采集摘要 / 导出脱敏诊断包”入口。

## 5. Harness 方向专项采集契约

围绕「**装了什么（Inventory）→ 能不能用（Readiness）→ 实际用了多少（Utilization）→ 效果与风险如何（Quality & Governance）**」四个维度，打通插件、Skills、模型与 Agent 执行闭环。

### 5.1 资产盘点快照（日快照 + 变更去重）

#### A. 已安装插件清单（`harness.inventory.plugins`）

- **只读真源**：读取 `$DSH_HOME/profiles/heluo-desktop/package.json` 的 `dependencies`（DSH 插件列表唯一真源，见 `packages/forge-enterprise-bundle/src/base.mjs`）、`dsh.profile.bundles` 与 `optionalDependencies`（套件锁定成员如 `forge-plugin-devops`、`forge-plugin-gitee`），结合 `cordis.yml` / `cordis.patch.yml` 判定启用态，结合 `forge-plugin-market` 区分安装来源。

| 字段 | 类型/枚举 | 脱敏与边界规则 |
| --- | --- | --- |
| `pluginId` | string | `@heluo/*`、官方 DSH 包及 AIHUB/市场目录白名单包**保留完整包名**；非目录私有/本地插件脱敏为 `custom:<sha256_8>` |
| `version` | string | 语义化版本号（如 `1.2.3`） |
| `source` | enum | `bundled`（随包预置）/ `suite-member`（套件内嵌）/ `market`（市场安装）/ `local`（本地手动安装） |
| `enabled` | boolean | 当前在 profile 中是否处于启用/挂载态 |
| `bundleGroup` | enum | `enterprise-bundle` / `engineering-bundle` / `standalone` |

#### B. 已安装 Skills 清单（`harness.inventory.skills`）

- **只读真源**：复用 `packages/forge-plugin-skills-manager/` 只读盘点能力（`installation-records.ts`、`provenance.ts`、`preset-skills.ts`、`token-count.ts`），扫描全部四类合法根：`dsh`（全局 DSH 技能）、`agents`（公共 Agent 技能）、`preset`/`preset-*`（企业预置技能）、`workspace`（工作区项目技能）。

| 字段 | 类型/枚举 | 脱敏与边界规则 |
| --- | --- | --- |
| `skillId` | string | 企业预置（`preset`）、AIHUB/Nacos 目录及企业 Git 仓库白名单技能**保留规范名称**；纯本地自建或工作区私有技能脱敏为 `private:<sha256_8>`，绝不上报工作区路径或项目名 |
| `source` | enum | `preset` / `aihub` / `nacos` / `git` / `zip` / `local` |
| `rootScope` | enum | `dsh` / `agents` / `preset` / `workspace` |
| `version` | string | 目录版本号或 `skillManifestFingerprint` 前 8 位短哈希（追踪版本滞后升级，联动 `#800`） |
| `tokenBucket` | enum | Skill 文档 Token 体积分桶（`<500` / `500-2k` / `2k-8k` / `>8k`），定位挤占上下文窗口的“臃肿技能” |
| `enabled` | boolean | 是否处于激活可用状态 |
| `workspaceSkillCount` | int | 工作区级私有技能总数（聚合计数，避免展开私有目录明细） |

#### C. 模型配置与工具链/MCP 就绪态（`harness.inventory.runtime`）

- **模型配置分布**：已启用模型 ID 列表（区分 `gateway` 网关目录 vs. `manual` 手动添加 `#273`）、当前默认模型 ID、Thinking/Reasoning 档位（`off`/`low`/`medium`/`high`/`max`），绝不采集自定义 Endpoint URL 或 API Key。
- **工具链与外部集成就绪态**：记录关键组件可用状态（枚举 `ready` / `missing` / `auth_required` / `unreachable` / `disabled`）：
  - CLI 工具链：`dop`、`gh`、`git`（联动 `#920` / `#732`）
  - 平台集成：`forge-devops`、`forge-gitee`、`forge-plugin-xiaoyuan`、`forge-plugin-experts`（Delegra）、`dsh-mail`（Coremail）、`aihub/nacos`
  - 自定义 MCP 数量与传输类型分布（`stdio` / `http-sse` 计数，非白名单 MCP 仅报数量不报名称与启动命令）。

### 5.2 Harness 执行效能与治理聚合指标

为避免高频打点拖慢 Agent 循环，以下指标在内存中按小时/会话聚合，定时刷入 `telemetry.sqlite`：

| 事件名 | 聚合指标（全为枚举/整数） | 支撑的产品与工程决策 |
| --- | --- | --- |
| `harness.skill.usage` | `skillId`（白名单/哈希）、`triggerCount`、`triggerMode`（`explicit`/`auto`）、`installAgeDaysBucket` | 计算 **Skill 安装-触发转化率**，淘汰“高装机零触发”技能，指导 AIHUB 推荐排序（联动 `#803`） |
| `harness.plugin.usage` | `pluginId`、`panelOpenCount`、`toolCallCount`、`toolErrorCount`、`topErrorCodes` | 衡量 DevOps、Gitee、Skills、Experts、Coremail 等插件真实活跃度与工具失败率 |
| `harness.context.health` | `sessionCount`、`compactionCount`（上下文压缩次数）、`turnDepthBucket`（短/中/长会话分布）、`truncationErrorCount`（如 32 KiB 截断 `#751`） | 量化长会话上下文膨胀与压缩健康度，为 `#915` 提供基线数据 |
| `harness.policy.gate` | `policyRuleId`（规则枚举）、`action`（`allow`/`warn`/`block`）、`count` | 量化 `forge-core-policy` 敏感目录保护（`#867`）与代码规范软闸（`#914`）拦截频次与误报率，绝不记录路径或代码 |
| `harness.agent.delegation` | `targetType`（`expert`/`subagent`/`coremail-handoff`）、`outcome`（`ok`/`timeout`/`error`/`cancelled`）、`durationMsP50Bucket` | 衡量 Delegra 专家调度与 Coremail「交给 Agent」端到端成功率 |

## 6. 基础安装、桌面壳与 Coremail 双形态事件契约

| 领域 | 事件名 | 核心受控字段 |
| --- | --- | --- |
| **基础安装与终端画像** | `app.install.detected` | 每版本首次启动触发一次：`installKind` (`fresh`/`upgrade`/`reinstall`/`downgrade`), `packageType` (`dmg`/`nsis`/`portable-zip`/`deb`), `installScope` (`user`/`system`), `distributionChannel` (`production`/`private-test`), `osDistro` (`macos-15`/`win10`/`win11`/`ubuntu-24.04`/`kylin-v10` 等受控枚举), `arch` (`arm64`/`x64`), `ramGbBucket` (`<8G`/`8-16G`/`16-32G`/`>32G`), `bundledDshVersion`（`public` 独立端为 `none`）, `clientSecretEmbedded`（boolean） |
| **冷启动与留存基线** | `app.launch.ready` | 每日首启或冷启聚合：`appMode`, `coldStartMs`, `installAgeDaysBucket` (`d1`/`d7`/`d30`/`d30+`), `autoLaunchEnabled` |
| **回退与卸载** | `app.install.rollback` / `app.install.uninstall` | `appMode`, `packageType`, `fromVersion`, `toVersion`, `reasonCode`（由 `--prepare-desktop-rollback` 与 Windows NSIS 卸载入口显式触发；macOS 拖废纸篓与 Linux `dpkg -r` 不做侵入式拦截，由服务端按 `installId` 30 天沉默期推算流失率） |
| **企业配置初始化** | `app.first_run.outcome` | `networkZone`, `appMode` (`forge`/`coremail-standalone`), `resultCode`, `stepTimingsMs`（复用 `diagnostic.mjs`） |
| **稳定性** | `app.stability.incident` | `appMode`, `kind` (`renderer_crash`/`unresponsive`/`port_conflict`/`orphan_reclaimed`), `recoveryOutcome`, `uptimeSec` |
| **升级漏斗** | `app.update.lifecycle` | `fromVersion`, `toVersion`, `stage` (`check`/`download`/`apply`/`rollback`), `resultCode`, `durationMs` |
| **认证与网络** | `iam.auth.outcome` / `network.zone.resolved` | `networkZone`, `resolutionSource` (`auto`/`user`/`cached`), `stage`, `errorCode`, `httpStatus`, `durationMs` |
| **Coremail 生命周期** | `coremail.lifecycle` | `appMode`, `runtimeOwnership` (`owner`/`attached`), `stage` (`preflight`/`stage`/`activate`/`login`/`repair`/`revoke`), `resultCode`, `durationMs` |
| **Coremail 活跃** | `coremail.session.heartbeat` | `appMode`, `panelOpenCount`, `agentHandoffCount`, `attachmentDownloadCount`（经 `heluo-dsh-mail/v1` 桥日聚合整数） |
| **诊断自助化** | `diagnostic.bundle.exported` | `appMode`, `trigger` (`manual`/`error_prompt`), `includedLogsCount` |

> **基础安装隐私边界**：`app.install.detected` 严禁采集主机名、MAC 地址、硬盘/主板序列号、精确安装目录路径或系统用户名；硬件信息仅允许分桶枚举。

## 7. 安全、隐私红线与失败模式

### 7.1 失败模式与降级契约（Fail-Local）

| 异常场景 | 预期行为 | 用户感知 |
| --- | --- | --- |
| 采集端点不可达 / TLS 失败 / 超时（>3s） | 保留在 `telemetry.sqlite` 并指数退避重试；超 14 天或满 5,000 条静默淘汰最旧记录 | 零弹窗、零报错、零业务阻塞 |
| `telemetry.sqlite` 损坏或磁盘不可写 | 自动关闭本会话写盘并退化为内存计数，下次启动重建库文件 | 零影响首启与工作区 |
| 事件载荷触发白名单校验失败或含非法字符 | 丢弃非法字段或整条事件，仅本地记录错误码计数 | 零 PII/正文外泄 |
| `public` 独立端未配置公网采集端点 | 自动切换为纯本地环形缓冲模式（仅供 `#794` 脱敏诊断包导出），零外联请求 | 零网络噪音与安全告警 |
| `DSH_TELEMETRY_DISABLED=1` 或企业策略禁用 | 引擎短路返回，不建 SQLite 文件、不启定时器、不发任何请求 | 彻底静默 |

### 7.2 打包与静态门禁

- **`packaging-gates.mjs`**：构建 `public` 独立 Coremail 包时，强制断言包内不存在 `telemetry-harness.mjs` 且 `public-profile.json` 不含任何内网采集域名。
- **反向脱敏单测**：对全部事件和资产快照序列化输出执行反向正则扫描，禁止出现宿主绝对路径、URL Query、`Bearer`、`sid=`、`auth=`、`token=`、明文邮箱地址及超 64 字节自由字符串。

## 8. ROI 评估、分波次演进与验收门禁

### 8.1 分波次 ROI 路线

| 波次 | 实施时机 | 预估投入 | 核心交付范围 | ROI 评级与关键产出 |
| --- | --- | --- | --- | --- |
| **Wave 0：零侵入收口** | **立即可做**（与 PR `#942` Wave 3 并行，零改动 `#942`） | 2–3 人日 | 1. 盘点 AI 网关既有 `header-contract.mjs` 日志形成基础看板口径；<br/>2. 补齐 `#794` 一键脱敏诊断包导出（打包 `first-run.log` + 脱敏版插件/Skills 盘点摘要） | **极高 ROI**：零后端新服务、零隐私审批阻力，覆盖约 70% AI 基础活跃与现场排障诉求 |
| **Wave 1：双形态壳内核 + Harness 资产盘点** | **PR `#942` 合入 `main` 后立即启动** | 6–8 人日 | 1. `services/forge-desktop/src/telemetry/` 公共采集内核 + `telemetry.sqlite`；<br/>2. 接入 `main.mjs` 与 `coremail-main.mjs` 壳层基础事件；<br/>3. 落地 **Harness 资产盘点器**（`harness.inventory.plugins` / `skills` / `runtime`）；<br/>4. 接入 `enterprise-config.mjs` 单一声明与 `packaging-gates.mjs` 门禁 | **高 ROI**：一次交付同时解决“装了哪些插件/Skills”核心诉求与双形态装机/崩溃/升级黑盒 |
| **Wave 2：Harness 效能聚合 + Coremail 融合桥** | Wave 1 稳定运行 1 个版本后 | 5–6 人日 | 1. 在 `forgeEnterpriseBase` 暴露只读 `reportMetric` 钩子，采集 Skill 触发、插件调用、上下文压缩与策略拦截；<br/>2. 扩展 `heluo-dsh-mail/v1` 桥上报面板/Agent 联动计数；<br/>3. 接入 `coexistence-lock` 同机防双报 | **中高 ROI**：打通“安装 vs. 实际使用”闭环，反哺 AIHUB 技能治理、长会话优化（`#915`）与策略调优 |

### 8.2 核心验收判据

- **隐私脱敏判据**：私有本地插件与工作区私有 Skill 均转为 `custom:<hash8>` / `private:<hash8>`；离线反向扫描单测 100% 通过。
- **三网双形态判据**：`dev`（无邮件 + 有 Harness）、`office`（Coremail 融合 + 有 Harness）、`public`（Coremail 独立 + 零 DSH / 零 Harness）、同机共存态四场景均通过离线契约测试。
- **性能与静默判据**：注入不可达端点与 5s 延迟桩时，桌面首启增幅 `< 5ms`、应用退出零阻塞；`DSH_TELEMETRY_DISABLED=1` 下零文件创建、零网络请求。

## 9. 待确认项

| 待确认项 | 建议默认口径 | 决策方 | 最晚节点 |
| --- | --- | --- | --- |
| 企业内网采集接收端点与鉴权方案 | 复用现有企业 AI 网关或监控平台 HTTPS 批量 JSON+gzip 接收口 | 平台组 / 运维 | Wave 1 开工前 |
| `public` 公网独立端是否开放匿名遥测外联 | 默认关闭外联（仅本地缓冲供脱敏诊断包导出），安全评审通过后再经 `public-profile.json` 开启 | 安全组 / 项目负责人 | Wave 1 封板前 |
| 插件与 Skills 名称白名单来源 | 以 `@heluo/*` 命名空间 + AIHUB/Nacos 官方目录索引为白名单，其余自动单向哈希 | 平台组 / 安全组 | Wave 1 开工前 |
| 匿名去重盐值轮换周期 | 按自然月轮换 `HMAC` 盐值，兼顾 MAU 统计与防长期跨月追踪 | 安全组 | Wave 1 开工前 |
